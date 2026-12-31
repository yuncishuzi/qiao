package app

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// The quick box (快捷输入, user 2026-12-18): a small input that comes up over
// whatever app is in front when the user presses a global shortcut, also
// while Qiao's own window is minimised or hidden. Typed or said, the words go
// to an Agent session that dsh-qiao-desktop makes (or continues) in the
// background, and the Agent works on the screen with the desktop tool while
// the pointer shows what it does. The box never activates Qiao: it is a
// non-activating panel, so the app the user was in stays the active one.
//
// Press the shortcut and let go: the box opens for typing. Hold it: the box
// listens while the key is down and sends what was said when it comes up
// (local SenseVoice in dsh-qiao-desktop, lib/quick.js). Press it while the
// box is open and idle: the box closes. Tap it twice: the box listens
// hands-free until the user pauses (or taps again).
//
// The page is served from a loopback endpoint here, not from the window's
// HTML option: a page Wails loads from a string has no origin, so it is not
// a secure context and gets no microphone; 127.0.0.1 is. The same endpoint
// has the plugin's half: it long-polls /quick/agent/next for what the user
// sent and posts back how it went (heard, started, done …), which the page
// receives as server-sent events. Two tokens: the page's (in its URL) and
// the plugin's (an env var dsh-qiao-desktop removes once read).
//
// macOS only, and only where the desktop tool it drives is on
// (desktopToolsOn: dev builds, and release builds on macOS).

// quickShortcut is the default key: right Option on its own (user 12-21; it
// was Option-Space). 设置 → 快捷键 picks another one, QIAO_QUICK_KEY overrides
// both (quick_key.go; "off" there turns the box off).
const quickShortcut = quickSoloRightOption

// quickHoldAfter: the shortcut held this long is push-to-talk; let go sooner,
// it only opened (or closed) the box.
const quickHoldAfter = 280 * time.Millisecond

// quickHoldMax ends a recording that never saw the key come up.
const quickHoldMax = 120 * time.Second

// The key's state can read up while it is still held: an app that comes to
// the front (the pre-open, while the user is still talking) made both the
// session's and the keyboard's state read up, and recordings ended there
// (12-18, three times). The shortcut's own release (the hot key's released
// event) comes when the key really goes up: once its events are known to
// come (a press or a release of it was seen), a key that reads up waits for
// it, quickReleaseWait at most (a lost event ends the recording that much
// later). Before that, quickReleaseFirst catches the first one.
const (
	quickReleaseWait  = 6 * time.Second
	quickReleaseFirst = 250 * time.Millisecond
)

// quickReleaseSeen: a release event of the shortcut has come.
var quickReleaseSeen atomic.Bool

const (
	quickMaxText  = 4000
	quickMaxAudio = 6 << 20 // base64 chars: about 2 minutes of 16 kHz PCM16
	// A partial: what was said so far while still talking, so the plugin can
	// guess the app and open it before the sentence ends. The page sends only
	// the first seconds (the app is named early); base64 chars, about 10 s.
	quickMaxPartial = 1400 << 10 // 30 s of what was said so far (the page stops sending after that)
	quickMaxQueue   = 8
	// A partial older than this is no use for a guess any more.
	quickPartialTTL = 3 * time.Second
	quickQueueTTL   = 2 * time.Minute
	// quickPluginFresh: the plugin counts as there while it polled this
	// recently (a poll is held 25 s, then made again at once).
	quickPluginFresh = 40 * time.Second
	quickPollHold    = 25 * time.Second
	// The box is a pill at the bottom middle of the screen, the window just
	// around it (the page asks for its size as the pill and the reply above
	// it grow). quickBottomGap: from the visible frame's bottom (the Dock) to
	// the window's; the pill is 28 px (the page's bottom padding) above that.
	quickPanelWidth  = 320
	quickPanelHeight = 82
	quickPanelMinW   = 200
	quickPanelMaxW   = 640
	quickPanelMaxH   = 616 // a question with its options above the pill
	quickBottomGap   = 14
)

// quickRequest is one thing the user sent from the box.
type quickRequest struct {
	ID      string `json:"id"`
	Text    string `json:"text,omitempty"`
	Audio   string `json:"audio,omitempty"`   // base64 16 kHz mono PCM16 WAV
	Partial bool   `json:"partial,omitempty"` // still talking: audio so far, only for a guess
	Drop    bool   `json:"drop,omitempty"`    // partial: the recording was thrown away, void its guess
	Stop    bool   `json:"stop,omitempty"`    // the box's stop button: end the running request's turn
	Fill    bool   `json:"fill,omitempty"`    // Esc while recording: hear it into the input, do not send it
	Back    bool   `json:"back,omitempty"`    // with Stop: Esc just after the release takes that request back into the input
	// Closed: the box was put away (nothing else set): half sentences the
	// plugin still keeps are not carried into the next time it opens.
	Closed bool `json:"closed,omitempty"`
	// Answer: the user's answer to a question shown in the box ({ask,
	// answers}), handed to the plugin as it is (it checks it).
	Answer json.RawMessage `json:"answer,omitempty"`
	// Ask: the question shown in the box when the user began to say or
	// type this ("" none); only words begun at a question may answer it.
	Ask string `json:"ask,omitempty"`
	// Said: Text was said into the input through an input method's own
	// voice typing (the page tells it from typing).
	Said bool `json:"said,omitempty"`
	// Talk: a sentence cut from hands-free listening (the page sent it at a
	// pause, not the user): nothing heard in it is no failure, only dropped.
	Talk bool `json:"talk,omitempty"`
	// Held: a recording held down that was heard as it was said too (the
	// streaming line took all of it): the plugin waits for those words first.
	Held bool `json:"held,omitempty"`
	// MicMs: how long after the key went down the microphone took the first
	// sound (the start of what was said is lost for that long).
	MicMs int `json:"micMs,omitempty"`
	// Box: where the box is, added when the plugin takes the request (an
	// app opened for it starts its pointer above the box).
	Box *quickSpot `json:"box,omitempty"`
	at  time.Time
}

// quickSpot is the box on screen: its window (as the pointer looks windows
// up) and size in points.
type quickSpot struct {
	Window int `json:"window"`
	W      int `json:"w"`
	H      int `json:"h"`
}

// quickMicMs keeps a page's microphone delay in range (0: not measured).
func quickMicMs(ms int) int { return min(max(ms, 0), 60000) }

// quickEvent goes to the page: from the shell (press, hold, release, tap,
// talk, talk-end, void, stop, open, hide) or from the plugin (status). stop:
// Esc pressed elsewhere while a request runs (watchEsc). talk: a
// double tap, listen hands-free, each sentence sent at its pause, until
// ended; talk-end: the key pressed during it, send the sentence being said
// and stop listening; talk-drop: Esc pressed elsewhere during it, throw that
// sentence away and stop listening; void: another key came during a hold of
// a solo key, throw the recording away.
type quickEvent struct {
	Kind    string `json:"kind"`
	ID      string `json:"id,omitempty"`
	Phase   string `json:"phase,omitempty"` // status: hearing, heard, started, steered, done, failed, preparing, ready, partial, over (the words heard stopped changing), talk-end (stop listening, the sentence that said so goes on), background / background-end (the turn is over, its background run goes on / ended), notice (a line for the user while it is worked on: a system prompt only the user may answer)
	Text    string `json:"text,omitempty"`  // status: what was heard / sent; hold: a line to show meanwhile (quickTalkTip); fill: words for the input
	Reply   string `json:"reply,omitempty"` // status done: the Agent's last words
	Session string `json:"session,omitempty"`
	Title   string `json:"title,omitempty"`
	Error   string `json:"error,omitempty"`
	Running bool   `json:"running,omitempty"` // open: a quick session is still working
	Follow  bool   `json:"follow,omitempty"`  // status started: carried on in the last request's session
	Early   bool   `json:"early,omitempty"`   // status done: before the Agent's last words, in the host's (the work was checked done)
	Again   bool   `json:"again,omitempty"`   // status done: the Agent's words for an end shown early (same card; the box is not brought back for it)
	Wait    bool   `json:"wait,omitempty"`    // status notice: only 「稍等」 (waiting for the last request's batch), not a system prompt; Esc still stops
	Acted   bool   `json:"acted,omitempty"`   // status done: the computer was worked (desktop calls, or the host did it); otherwise only words were the answer
	Answer  bool   `json:"answer,omitempty"`  // status done: a question the user asked; the reply is the answer, shown without 「做完了」
	At      int64  `json:"at,omitempty"`      // press: when the key went down (Unix ms; the page measures its microphone from it)
	// Stopped: status dropped, the user said to stop (user 12-22). "said": what is worked on, by the whole sentence;
	// "half": the same, heard while they still talk; hands-free, listening goes on after both. "end": to stop listening
	// (or 「停」 alone with nothing worked on): the box goes, what is worked on goes on.
	Stopped string `json:"stopped,omitempty"`
	// Chat: status dropped, hands-free: the user is talking with someone else (user 12-22). The page stops
	// listening after a while of it.
	Chat bool `json:"chat,omitempty"`
	// VoiceOff: status failed, no way to hear what was said (no key for the
	// streaming one, no server one, no local model): the box goes quiet, says
	// nothing, and stops listening for a while.
	// With Error set (today's voice used up) it is said, as a failure is.
	VoiceOff bool `json:"voiceOff,omitempty"`
	// VoiceOffMs: with VoiceOff, how long (0: the page's own while).
	VoiceOffMs int64 `json:"voiceOffMs,omitempty"`
	// Ms: status talk-local (hands-free heard as it is said, quick_audio.go): the last
	// ms of sound nobody has taken up yet, which the page hands over its own way.
	Ms int64 `json:"ms,omitempty"`
	// Ask: status ask, the Agent's question shown in the box ({id,
	// questions}); status ask-gone: its id (answered anywhere, or over).
	Ask json.RawMessage `json:"ask,omitempty"`
	// Work: status work / work-end, what the Main Bot does in her own chat for the quick box ({front, jobs}, who does
	// what with their pictures; work-end: card, how one ended), dsh-qiao-desktop lib/work-desk.js.
	Work json.RawMessage `json:"work,omitempty"`
	// Guide: open, the first time ever: the key as people read it; the page shows once how it is used (quickGuide).
	Guide string `json:"guide,omitempty"`
	// Top: shown, side: the box is in the upper half of the screen: it grows downward, the page puts the pill on top.
	Top bool `json:"top,omitempty"`
	// Palette: 设置 → 外观 「主题色」 (palette.go), put on what may show the box
	// (open and status events, as they go out to the page) so a palette
	// picked since the page loaded is the one it shows.
	Palette string `json:"palette,omitempty"`
}

// quickHub holds what the page sent until the plugin takes it, and fans the
// plugin's statuses out to the page.
type quickHub struct {
	mu        sync.Mutex
	queue     []quickRequest
	partial   *quickRequest // the latest partial only; the queue goes first
	wake      chan struct{} // closed when the queue (or partial) gets something
	subs      map[chan quickEvent]struct{}
	polled    time.Time // the plugin's last poll
	running   bool      // the last status said a quick session is working
	runningID string
	runningOf string // the request runningID (a steer) went into, if any: its end ends the work too
	held      bool   // a push-to-talk recording is going on (hold until release)
	// audio: hands-free listening's sound for the plugin (quick_audio.go); nil
	// with the switch off (its two endpoints are not there then).
	audio *quickAudio
	// screen: the words on the screen, read as the user speaks (quick_screen.go); nil: off.
	screen *quickScreen
	now    func() time.Time
	// stopSaid: when the user last said to stop (quickEvent.Stopped).
	stopSaid time.Time
}

func newQuickHub() *quickHub {
	return &quickHub{wake: make(chan struct{}), subs: map[chan quickEvent]struct{}{}, now: time.Now}
}

var errQuickNoAgent = errors.New("Qiao 还在启动，稍等一下再试")

// submit queues a request for the plugin. It fails while no plugin has
// polled lately (dsh not up, or a build without the desktop tool).
func (h *quickHub) submit(r quickRequest) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	if h.polled.IsZero() || now.Sub(h.polled) > quickPluginFresh {
		return errQuickNoAgent
	}
	r.at = now
	if !r.Stop && r.Answer == nil && h.partial != nil && h.partial.ID == r.ID {
		h.partial = nil // the whole sentence is here: its partial is no use any more
	}
	kept := h.queue[:0]
	for _, q := range h.queue {
		if now.Sub(q.at) < quickQueueTTL {
			kept = append(kept, q)
		}
	}
	h.queue = kept
	if len(h.queue) >= quickMaxQueue {
		h.queue = h.queue[1:]
	}
	h.queue = append(h.queue, r)
	close(h.wake)
	h.wake = make(chan struct{})
	return nil
}

// submitPartial keeps what was said so far (replacing an older one): only
// the latest matters for the guess.
func (h *quickHub) submitPartial(r quickRequest) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	if h.polled.IsZero() || now.Sub(h.polled) > quickPluginFresh {
		return errQuickNoAgent
	}
	r.at, r.Partial = now, true
	if p := h.partial; p != nil && p.Drop && p.ID == r.ID && !r.Drop {
		return nil // a piece still on its way after the recording was thrown away: the drop stays
	}
	h.partial = &r
	close(h.wake)
	h.wake = make(chan struct{})
	return nil
}

// next waits up to hold for a request. ok is false when none came.
func (h *quickHub) next(ctx context.Context, hold time.Duration) (quickRequest, bool) {
	timer := time.NewTimer(hold)
	defer timer.Stop()
	for {
		h.mu.Lock()
		h.polled = h.now()
		now := h.polled
		for len(h.queue) > 0 {
			r := h.queue[0]
			h.queue = h.queue[1:]
			if now.Sub(r.at) < quickQueueTTL {
				h.mu.Unlock()
				return r, true
			}
		}
		if p := h.partial; p != nil {
			h.partial = nil
			if now.Sub(p.at) < quickPartialTTL {
				h.mu.Unlock()
				return *p, true
			}
		}
		wake := h.wake
		h.mu.Unlock()
		select {
		case <-wake:
		case <-ctx.Done():
			return quickRequest{}, false
		case <-timer.C:
			h.mu.Lock()
			h.polled = h.now()
			h.mu.Unlock()
			return quickRequest{}, false
		}
	}
}

// publish sends an event to every open page. A page that is behind loses
// the event rather than holding the plugin up.
func (h *quickHub) publish(e quickEvent) {
	h.mu.Lock()
	defer h.mu.Unlock()
	switch e.Kind {
	case "hold":
		h.held = true
	case "release", "void", "tap", "hide":
		h.held = false
	}
	if e.Kind == "status" {
		if e.Stopped != "" {
			h.stopSaid = h.now()
		}
		switch e.Phase {
		case "steered":
			// A steer goes into the request being worked on: an end for that one covers it too (the page's partOf).
			if h.running && h.runningID != "" && h.runningID != e.ID && h.runningOf == "" {
				h.runningOf = h.runningID
			}
			h.running, h.runningID = true, e.ID
		case "started", "background":
			// background: the Agent's turn is over but what it started in the
			// background (a game played on, user 12-21) still runs: the stop button stays.
			h.running, h.runningID, h.runningOf = true, e.ID, ""
		case "done", "failed":
			// An end shown early (Early) is not over yet: the Agent is still writing
			// its last words and can still be stopped, until the next done comes.
			// Only an end for what is worked on ends it: another request's (a
			// sentence of hands-free listening that came to nothing) does not.
			if !e.Early && h.ownsLocked(e.ID) {
				h.running, h.runningID, h.runningOf = false, "", ""
			}
		case "filled", "dropped", "background-end":
			// Taken back after it started, or its background run ended: nothing is
			// worked on for it any more.
			if h.runningID == e.ID {
				h.running, h.runningID, h.runningOf = false, "", ""
			}
		}
	}
	h.screen.event(e)
	for ch := range h.subs {
		select {
		case ch <- e:
		default:
		}
	}
}

// ownsLocked: an end for id is an end for what is worked on (or nothing is
// known to be: whichever ends it).
func (h *quickHub) ownsLocked(id string) bool {
	return h.runningID == "" || id == h.runningID || id == h.runningOf
}

// quickStopEnd: an end this soon after the user said to stop is that stop's.
const quickStopEnd = 6 * time.Second

// stopEnd: e is only the end of what the user just said to stop: the box went (or is going) for it and is not
// brought back to say so.
func (h *quickHub) stopEnd(e quickEvent) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return e.Phase == "failed" && e.Error == "停下了" && !h.stopSaid.IsZero() && h.now().Sub(h.stopSaid) < quickStopEnd
}

func (h *quickHub) isRunning() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.running
}

// runningLive: a request runs and the plugin that runs it is still there (a
// plugin gone with dsh never says done).
func (h *quickHub) runningLive() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.running && !h.polled.IsZero() && h.now().Sub(h.polled) <= quickPluginFresh
}

func (h *quickHub) isHeld() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.held
}

// listening reports whether a page has its event stream open.
func (h *quickHub) listening() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.subs) > 0
}

func (h *quickHub) subscribe() (chan quickEvent, func()) {
	ch := make(chan quickEvent, 32)
	h.mu.Lock()
	h.subs[ch] = struct{}{}
	h.mu.Unlock()
	return ch, func() {
		h.mu.Lock()
		delete(h.subs, ch)
		h.mu.Unlock()
	}
}

// quickControl is what the page and the plugin may ask of the shell (a fake
// in tests).
type quickControl interface {
	// hide closes the box. auto: the page's timer after a result, which
	// closes only a box that came up by itself to show it (reveal), never
	// one the user opened with the shortcut and may be typing in.
	hide(auto bool)
	resize(width, height int)
	openSession(id string)
	// micAccess: the page could not use the microphone. Asks macOS for it
	// if it never asked, otherwise opens Privacy & Security → Microphone.
	micAccess()
	// reveal shows a closed box without taking the keyboard: a request that
	// ended (done, failed) while the box was closed shows how it went.
	reveal()
	// spot is where the box is while it is on screen.
	spot() (quickSpot, bool)
	// letGo gives the keyboard back while the box stays up: a request it
	// sent is being worked on, and the box shows how it goes.
	letGo()
	// clickedAway: the user left just now, by a click or by keys with ⌘ or
	// ⌃ (the box lost the keyboard to that, not to an app that came to the
	// front).
	clickedAway() bool
	// refocus takes the keyboard back for the box (open for input).
	refocus()
	// drag moves the box with the mouse until its button goes up (the page
	// saw it pressed on the box and moved).
	drag()
	// talked: hands-free recording id ended in the page (the next press is
	// not its end any more); "": any (the page connected afresh).
	talked(id string)
	// talk: the page's mic button started hands-free listening: its id, as a
	// double tap's (the next press of the key ends it).
	talk() string
	// watchEsc: a quick request runs (on) or not: Esc pressed anywhere stops
	// it (quickPanel.watchEsc).
	watchEsc(on bool)
	// promptUp: a system prompt for the user is up (or gone): Esc pressed
	// meanwhile answers it and stops nothing.
	promptUp(on bool)
}

// quickHandler serves the page, its calls, and the plugin's two calls.
func quickHandler(h *quickHub, pageToken, agentToken string, page func() string, ctl quickControl) http.Handler {
	wantAgent := []byte("Bearer " + agentToken)
	pageOK := func(r *http.Request) bool {
		return subtle.ConstantTimeCompare([]byte(r.URL.Query().Get("t")), []byte(pageToken)) == 1
	}
	readJSON := func(w http.ResponseWriter, r *http.Request, max int64, v any) bool {
		if r.Method != http.MethodPost {
			http.Error(w, "POST only", http.StatusMethodNotAllowed)
			return false
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, max+1))
		if err != nil || int64(len(body)) > max {
			http.Error(w, "body too large", http.StatusRequestEntityTooLarge)
			return false
		}
		if err := json.Unmarshal(body, v); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return false
		}
		return true
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/quick/agent/next", "/quick/agent/status", "/quick/agent/audio":
			if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), wantAgent) != 1 {
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			if r.URL.Path == "/quick/agent/audio" {
				if h.audio == nil {
					http.NotFound(w, r)
					return
				}
				h.audio.serveAudio(w, r)
				return
			}
			if r.URL.Path == "/quick/agent/next" {
				if r.Method != http.MethodGet {
					http.Error(w, "GET only", http.StatusMethodNotAllowed)
					return
				}
				req, ok := h.next(r.Context(), quickPollHold)
				if !ok {
					w.WriteHeader(http.StatusNoContent)
					return
				}
				if s, on := ctl.spot(); on && !req.Drop {
					req.Box = &s
				}
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(req)
				return
			}
			var e quickEvent
			if !readJSON(w, r, 1<<20, &e) { // (work carries small pictures)
				return
			}
			e.Kind = "status"
			h.publish(e)
			// While a quick request runs, Esc stops it wherever the keyboard is.
			ctl.watchEsc(h.isRunning())
			// Only a page that is listening can show the result and close
			// the box again; without one it would stay up, empty.
			// A question for the user comes up where they are, too. The Agent's
			// words for an end already shown early only fill the card in place.
			// The voice model finished downloading after the user was told to wait: they hear it where they are.
			if (e.Phase == "done" || e.Phase == "failed" && (!e.VoiceOff || e.Error != "") || e.Phase == "ask" || e.Phase == "ready" || e.Phase == "work-end") && !e.Again && !h.stopEnd(e) && h.listening() {
				ctl.reveal()
			}
			// A system prompt only the user may answer (notice with words): the box comes up to say so, and
			// meanwhile Esc is the user's answer to that prompt, not a stop (user 12-21). An empty notice (the
			// prompt is gone) or the request's end ends that.
			// A wait notice (「稍等」: the new request waits for the last one's batch to end) is no system
			// prompt: Esc still stops, the box is not brought up, a prompt already up stays as it is.
			switch {
			case e.Phase == "notice" && e.Wait:
			case e.Phase == "notice" && e.Text != "":
				ctl.promptUp(true)
				if h.listening() {
					ctl.reveal()
				}
			case e.Phase == "notice", e.Phase == "done", e.Phase == "failed", e.Phase == "started", e.Phase == "steered",
				e.Phase == "dropped", e.Phase == "filled", e.Phase == "background-end":
				ctl.promptUp(false)
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if !strings.HasPrefix(r.URL.Path, "/quick/") || !pageOK(r) {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		switch r.URL.Path {
		case "/quick/":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:")
			_, _ = io.WriteString(w, page())
		case "/quick/events":
			flusher, ok := w.(http.Flusher)
			if !ok {
				http.Error(w, "no streaming", http.StatusInternalServerError)
				return
			}
			ch, cancel := h.subscribe()
			defer cancel()
			// A page (re)connecting has no hands-free recording going on.
			ctl.talked("")
			w.Header().Set("Content-Type", "text/event-stream")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, ": hi\n\n")
			flusher.Flush()
			ping := time.NewTicker(20 * time.Second)
			defer ping.Stop()
			for {
				select {
				case <-r.Context().Done():
					return
				case <-ping.C:
					_, _ = io.WriteString(w, ": ping\n\n")
				case e := <-ch:
					if e.Kind == "open" || e.Kind == "status" && e.Phase != "partial" {
						e.Palette = quickPalette()
					}
					raw, err := json.Marshal(e)
					if err != nil {
						continue
					}
					_, _ = io.WriteString(w, "data: "+string(raw)+"\n\n")
				}
				flusher.Flush()
			}
		case "/quick/submit":
			var in struct {
				ID    string `json:"id"`
				Text  string `json:"text"`
				Audio string `json:"audio"`
				MicMs int    `json:"micMs"`
				Fill  bool   `json:"fill"`
				Ask   string `json:"ask"`
				// Said: the text was said into the input through an input
				// method's own voice typing (not typed).
				Said bool `json:"said"`
				// Talk: cut from hands-free listening at a pause (audio only).
				Talk bool `json:"talk"`
				// Held: a recording held down that was heard as it was said too
				// (audio only): the plugin waits for those words first.
				Held bool `json:"held"`
			}
			if !readJSON(w, r, quickMaxAudio+16<<10, &in) {
				return
			}
			in.Text = strings.TrimSpace(in.Text)
			if (in.Text == "") == (in.Audio == "") || utf8.RuneCountInString(in.Text) > quickMaxText || len(in.Audio) > quickMaxAudio || !quickIDOK(in.ID) {
				http.Error(w, "bad request", http.StatusBadRequest)
				return
			}
			if in.Fill && in.Audio == "" || in.Said && in.Text == "" || in.Talk && (in.Audio == "" || in.Fill) {
				http.Error(w, "bad request", http.StatusBadRequest)
				return
			}
			// Ask is the plugin's own question id ("a1"…): passed on as it is, cut short.
			if len(in.Ask) > 64 {
				in.Ask = ""
			}
			if err := h.submit(quickRequest{ID: in.ID, Text: in.Text, Audio: in.Audio, MicMs: quickMicMs(in.MicMs), Fill: in.Fill, Ask: in.Ask, Said: in.Said, Talk: in.Talk, Held: in.Held && in.Audio != ""}); err != nil {
				http.Error(w, err.Error(), http.StatusServiceUnavailable)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		case "/quick/partial":
			var in struct {
				ID    string `json:"id"`
				Audio string `json:"audio"`
				// Text: words said into the input through an input method's
				// own voice typing, the whole input so far (in place of audio).
				Text  string `json:"text"`
				Drop  bool   `json:"drop"` // the recording was thrown away (Esc, closed): void its guess
				MicMs int    `json:"micMs"`
			}
			if !readJSON(w, r, quickMaxPartial+1<<10, &in) {
				return
			}
			in.Text = strings.TrimSpace(in.Text)
			kinds := 0
			for _, on := range []bool{in.Audio != "", in.Text != "", in.Drop} {
				if on {
					kinds++
				}
			}
			if kinds != 1 || len(in.Audio) > quickMaxPartial || utf8.RuneCountInString(in.Text) > quickMaxText || !quickIDOK(in.ID) {
				http.Error(w, "bad request", http.StatusBadRequest)
				return
			}
			if err := h.submitPartial(quickRequest{ID: in.ID, Audio: in.Audio, Text: in.Text, Drop: in.Drop, MicMs: quickMicMs(in.MicMs)}); err != nil {
				http.Error(w, err.Error(), http.StatusServiceUnavailable)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		case "/quick/hide":
			if r.Method != http.MethodPost {
				http.Error(w, "POST only", http.StatusMethodNotAllowed)
				return
			}
			ctl.hide(r.URL.Query().Get("auto") == "1")
			w.WriteHeader(http.StatusNoContent)
		case "/quick/letgo":
			if r.Method != http.MethodPost {
				http.Error(w, "POST only", http.StatusMethodNotAllowed)
				return
			}
			ctl.letGo()
			w.WriteHeader(http.StatusNoContent)
		case "/quick/away":
			// The box lost the keyboard while words were being said into it
			// (user 12-21): the page closes it only if the user left it (a
			// click, ⌘Tab); otherwise the shell takes the keyboard back.
			if r.Method != http.MethodPost {
				http.Error(w, "POST only", http.StatusMethodNotAllowed)
				return
			}
			clicked := ctl.clickedAway()
			if !clicked {
				ctl.refocus()
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]bool{"clicked": clicked})
		case "/quick/drag":
			if r.Method != http.MethodPost {
				http.Error(w, "POST only", http.StatusMethodNotAllowed)
				return
			}
			go ctl.drag()
			w.WriteHeader(http.StatusNoContent)
		case "/quick/talked":
			var in struct {
				ID string `json:"id"`
			}
			if !readJSON(w, r, 1<<10, &in) {
				return
			}
			ctl.talked(in.ID)
			w.WriteHeader(http.StatusNoContent)
		case "/quick/talk":
			if r.Method != http.MethodPost {
				http.Error(w, "POST only", http.StatusMethodNotAllowed)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{"id": ctl.talk()})
		case "/quick/answer":
			// An answer to the Agent's question, picked or typed in the box
			// (user 12-18: no need to go to the app for it).
			var in struct {
				ID     string          `json:"id"`
				Answer json.RawMessage `json:"answer"`
			}
			if !readJSON(w, r, 16<<10, &in) {
				return
			}
			if !quickIDOK(in.ID) || len(in.Answer) < 2 || in.Answer[0] != '{' {
				http.Error(w, "bad request", http.StatusBadRequest)
				return
			}
			if err := h.submit(quickRequest{ID: in.ID, Answer: in.Answer}); err != nil {
				http.Error(w, err.Error(), http.StatusServiceUnavailable)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		case "/quick/stop":
			// The stop button (user 12-18): the plugin ends the running
			// request's turn; the turn's end reports 「停下了」 as usual.
			// back (user 12-18): Esc just after letting go of the shortcut
			// takes what was said back into the input instead.
			var in struct {
				ID   string `json:"id"`
				Back bool   `json:"back"`
			}
			if !readJSON(w, r, 1<<10, &in) {
				return
			}
			if !quickIDOK(in.ID) {
				http.Error(w, "bad request", http.StatusBadRequest)
				return
			}
			if err := h.submit(quickRequest{ID: in.ID, Stop: true, Back: in.Back}); err != nil {
				http.Error(w, err.Error(), http.StatusServiceUnavailable)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		case "/quick/size":
			var in struct {
				Width  int `json:"width"`
				Height int `json:"height"`
			}
			if !readJSON(w, r, 1<<10, &in) {
				return
			}
			ctl.resize(in.Width, in.Height)
			w.WriteHeader(http.StatusNoContent)
		case "/quick/open":
			var in struct {
				Session string `json:"session"`
			}
			if !readJSON(w, r, 1<<10, &in) {
				return
			}
			if !quickIDOK(in.Session) {
				http.Error(w, "bad request", http.StatusBadRequest)
				return
			}
			ctl.openSession(in.Session)
			w.WriteHeader(http.StatusNoContent)
		case "/quick/say":
			// The page has no speech of its own: the system's voice says it
			// (an empty text stops what it is saying).
			var in struct {
				Text string `json:"text"`
			}
			if !readJSON(w, r, 4<<10, &in) {
				return
			}
			quickSay(strings.TrimSpace(in.Text))
			w.WriteHeader(http.StatusNoContent)
		case "/quick/mic":
			ctl.micAccess()
			w.WriteHeader(http.StatusNoContent)
		case "/quick/micnote":
			// The page's microphone, for the log (quick_page.go micFree / micWatch):
			// how long the one with the computer's own sound taken out took to give
			// sound, that it could not be opened, or that the one heard ended.
			var in struct {
				What  string `json:"what"`
				MS    int    `json:"ms"`
				Why   string `json:"why"`
				Zeros int    `json:"zeros"`
			}
			if !readJSON(w, r, 1<<10, &in) {
				return
			}
			if line := quickMicNote(in.What, in.MS, in.Why, in.Zeros); line != "" {
				log.Print(line)
			}
			w.WriteHeader(http.StatusNoContent)
		case "/quick/pcm":
			if h.audio == nil {
				http.NotFound(w, r)
				return
			}
			h.audio.servePCM(w, r)
		default:
			http.NotFound(w, r)
		}
	})
}

// quickIDOK: request and session ids are short plain tokens.
func quickIDOK(id string) bool {
	if id == "" || len(id) > 80 {
		return false
	}
	for _, c := range id {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == ':' || c == '.') {
			return false
		}
	}
	return true
}

// ── the shell's half ──────────────────────────────────────────────────────

var (
	quickOnce       sync.Once
	quickEnv        []string
	quickAgentToken string
	quickBox        *quickPanel
)

func quickOn() bool {
	return desktopToolsOn && quickSupported && strings.TrimSpace(strings.ToLower(os.Getenv("QIAO_QUICK_KEY"))) != "off"
}

// startQuickServer serves the endpoint once per shell. Called from
// quickAgentEnv (dsh's launch) and wireQuickBox, whichever comes first.
func startQuickServer() {
	quickOnce.Do(func() {
		if !quickOn() {
			return
		}
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			log.Printf("quick: listen: %v", err)
			return
		}
		pageToken, err1 := quickToken()
		agentToken, err2 := quickToken()
		if err1 != nil || err2 != nil {
			log.Printf("quick: token: %v %v", err1, err2)
			_ = ln.Close()
			return
		}
		hub := newQuickHub()
		if quickRealtimeOn() {
			hub.audio = newQuickAudio()
			hub.screen = newQuickScreen(hub.audio.push)
		}
		box := &quickPanel{hub: hub, url: "http://" + ln.Addr().String() + "/quick/?t=" + pageToken, talkTip: quickTalkTip, talkLearned: quickTalkTipLearned, guide: quickGuide}
		srv := &http.Server{Handler: quickHandler(hub, pageToken, agentToken, quickPage, box), ReadHeaderTimeout: 10 * time.Second}
		go func() {
			if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("quick: serve: %v", err)
			}
		}()
		quickBox = box
		listening := box.talking
		pointerListening.Store(&listening)
		quickAgentToken = agentToken
		quickEnv = []string{"QIAO_QUICK_API=http://" + ln.Addr().String() + "/quick/agent"}
	})
}

func quickToken() (string, error) {
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// quickAgentEnv tells dsh-qiao-desktop where to take the box's requests.
// The plugin's token goes in a 0600 file, not in the environment: dsh's
// environment at launch stays readable (ps -E) after the plugin removes the
// variable, and the Agent runs commands as the same user. The plugin reads
// the file once and deletes it; each dsh launch gets a fresh copy.
func quickAgentEnv() []string {
	startQuickServer()
	if quickEnv == nil {
		return nil
	}
	file, err := writeQuickTokenFile(quickAgentToken)
	if err != nil {
		log.Printf("quick: token file: %v", err)
		return nil
	}
	return append(append([]string{}, quickEnv...), "QIAO_QUICK_TOKEN_FILE="+file)
}

var quickTokenDir string

func writeQuickTokenFile(token string) (string, error) {
	return writeTokenFile(&quickTokenDir, "qiao-quick-", token)
}

// writeTokenFile puts token in a 0600 file in a folder of its own. last is
// the last one's folder: removed when the next dsh launch gets a new one (a
// dsh that died before reading it leaves it).
func writeTokenFile(last *string, prefix, token string) (string, error) {
	if *last != "" {
		_ = os.RemoveAll(*last)
		*last = ""
	}
	dir, err := os.MkdirTemp("", prefix)
	if err != nil {
		return "", err
	}
	file := filepath.Join(dir, "token")
	if err := os.WriteFile(file, []byte(token), 0o600); err != nil {
		_ = os.RemoveAll(dir)
		return "", err
	}
	*last = dir
	return file, nil
}

// wireQuickBox binds the box's key (quick_key.go) once the app runs: a
// shortcut registered then says at once whether macOS took it, and a
// modifier key is watched from the main thread.
func wireQuickBox(app *application.App) {
	startQuickServer()
	if quickBox == nil {
		applyQuickKey() // the settings row: not here, or turned off by QIAO_QUICK_KEY
		return
	}
	quickBinding.mu.Lock()
	quickBinding.app = app
	quickBinding.mu.Unlock()
	// Make the (hidden) box once the app runs: its page is then loaded and
	// listening when the key is first pressed, so a first hold is heard.
	app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		quickBox.ensure()
		go func() {
			watchQuickRelease()
			applyQuickKey()
		}()
	})
}

// The box's states: closed, showing a result without the keyboard, open
// for input (the shortcut opened it).
const (
	quickClosed int32 = iota
	quickResult
	quickOpen
)

// quickPanel owns the box's window.
type quickPanel struct {
	hub *quickHub
	url string

	mu     sync.Mutex
	win    *application.WebviewWindow
	width  int
	height int
	// at: where the box holds on to, set where it was last placed or dragged
	// to; a resize keeps it there.
	at       quickAnchor
	area     pointerRect // the visible part of the screen it is on
	anchored bool
	dragging atomic.Bool
	// opMu orders the state changes with their Show/Hide and events, so the
	// window and state never disagree (a box on screen that state calls
	// closed could not be closed). Only goroutines take it, never the UI
	// thread, so holding it across a window call cannot deadlock.
	opMu    sync.Mutex
	state   atomic.Int32
	holding atomic.Bool // a push-to-talk watch is running
	kept    atomic.Bool // the native window outlives a close (keep)
	// keyHeld and releases read the shortcut's key (tests set them):
	// quickKeyHeld and quickReleases when nil.
	keyHeld  func() bool
	releases func() int64
	// clock: time.Now when nil (tests set it).
	clock func() time.Time

	// Double tap (user 12-21): a press within quickDoubleTap of the last
	// tap's release is the second tap; tapped, it starts a hands-free
	// recording (talk) instead of closing the box. Under opMu.
	lastTap time.Time
	// A hold let go, and the key again within quickDoubleTap (user 12-22: a long press that turns out longer): it
	// listens on hands-free from that press (goOn), the page's microphone not closed in between. onUntil: a press
	// before then is the rest of that gesture (a double tap made there), not the end of the listening.
	holdUp     time.Time
	onUntil    time.Time
	soloSecond bool        // the solo key's press now is a second tap
	micEarly   func() bool // quickMicEarly (tests put their own)
	soloOpened bool        // the solo key's hold now opened the box (a void closes it again)
	// closeGen: a tap of the open box closes it quickDoubleTap later, unless a
	// press came meanwhile (each press counts it up). closePending: such a
	// close is waiting; soloHadClose: the solo key's press now put one off (a
	// press that comes to nothing, ⌥ and a letter, closes the box after all).
	closeGen     atomic.Int64
	closePending bool
	soloHadClose bool
	// talkUntil: a hands-free recording is going on until then (Unix ns; 0:
	// none): the next press ends it. The page says when it ended by itself,
	// with the recording's number (talkID) so a late word about an older one
	// does not end the one going on.
	talkUntil atomic.Int64
	talkID    atomic.Int64
	// The Esc watch while a request runs (watchEsc); escHeld and escEvery
	// for tests (quickEscHeld, quickEscEvery when unset).
	escWatching atomic.Bool
	// promptUntil: a system prompt is up for the user to answer (promptUp),
	// until then (Unix ns; 0 none): Esc meanwhile answers that prompt, it
	// stops nothing. Ends by itself after quickPromptMax should no word of
	// its end come.
	promptUntil atomic.Int64
	// escBackUntil: a recording was just let go (Unix ns): until then Esc
	// pressed anywhere takes it back (the page's take-back), before the
	// request it sent has started.
	escBackUntil atomic.Int64
	escHeld      func() bool
	escEvery     time.Duration
	// talkTip is the line a hold shows (quickTalkTip); talkLearned: a double
	// tap was made, the line is not needed any more. Nil in tests.
	talkTip     func() string
	talkLearned func()
	// guide: the key to explain, the first time the box opens for input ("": not now). Nil in tests.
	guide func() string
}

// While the key is held, the box says that the key again after it listens on (user
// 12-22), quickTalkTipMax times at most and never again once a double tap was
// made. Kept in shell-prefs.json: the page's own storage goes with its port.
const (
	shellPrefQuickTalkTip = "quick-talk-tip"
	quickTalkTipText      = "松手后再按一下，可以持续录音"
	quickTalkTipMax       = 5
	quickTalkTipDone      = "done"
)

func quickTalkTip() string {
	v := cachedShellPref(shellPrefQuickTalkTip)
	n, _ := strconv.Atoi(v) // unset or unreadable: 0
	if v == quickTalkTipDone || n >= quickTalkTipMax {
		return ""
	}
	storeShellPref(shellPrefQuickTalkTip, strconv.Itoa(n+1))
	return quickTalkTipText
}

// The first time the box opens for input it says how its key is used, once
// (user 12-30). Not while the key is off (opened with the button): there is
// nothing to explain then, and it is kept for when there is.
const shellPrefQuickGuide = "quick-guide"

func quickGuide() string {
	if cachedShellPref(shellPrefQuickGuide) != "" {
		return ""
	}
	key, _ := currentQuickKey()
	label := quickKeyLabel(key)
	if label != "" {
		storeShellPref(shellPrefQuickGuide, "done")
	}
	return label
}

func quickTalkTipLearned() { storeShellPref(shellPrefQuickTalkTip, quickTalkTipDone) }

// holdEvent: the key is held, listen.
func (q *quickPanel) holdEvent() quickEvent {
	e := quickEvent{Kind: "hold"}
	if q.talkTip != nil {
		e.Text = q.talkTip()
	}
	return e
}

func (q *quickPanel) now() time.Time {
	if q.clock != nil {
		return q.clock()
	}
	return time.Now()
}

// pressLocked: the key went down. ended: it ended a hands-free recording
// (talk-end), or began one right after a hold (holdUp): nothing more comes of
// this press. second: it is the second tap
// of a double tap (if it turns out a tap).
func (q *quickPanel) pressLocked(at time.Time) (ended, second bool) {
	q.closeGen.Add(1)
	q.closePending = false
	up := q.holdUp
	q.holdUp = time.Time{}
	if at.Before(q.onUntil) && q.talkUntil.Load() > at.UnixNano() {
		q.onUntil = time.Time{}
		return true, false
	}
	if !up.IsZero() && at.Sub(up) <= quickDoubleTap && q.state.Load() != quickClosed && !q.talking() {
		if q.talkLearned != nil {
			q.talkLearned()
		}
		q.hub.publish(quickEvent{Kind: "talk", ID: q.talkOnLocked()})
		q.onUntil = at.Add(2 * quickDoubleTap)
		return true, false
	}
	if until := q.talkUntil.Swap(0); until != 0 && at.UnixNano() < until {
		q.lastTap = time.Time{}
		q.hub.publish(quickEvent{Kind: "talk-end"})
		return true, false
	}
	second = !q.lastTap.IsZero() && at.Sub(q.lastTap) <= quickDoubleTap
	q.lastTap = time.Time{}
	return false, second
}

// tappedLocked: a press ended as a tap. The second tap of a double tap
// starts a hands-free recording; a tap of the box open for input closes it,
// quickDoubleTap later unless a press comes first (it may be a double tap's
// first: no flash of the box closing and opening again).
func (q *quickPanel) tappedLocked(wasOpen, second bool) {
	if second {
		if q.talkLearned != nil {
			q.talkLearned()
		}
		q.hub.publish(quickEvent{Kind: "talk", ID: q.talkOnLocked()})
		return
	}
	q.hub.publish(quickEvent{Kind: "tap"})
	q.lastTap = q.now()
	if !wasOpen {
		return
	}
	q.closeLaterLocked()
}

// closeLaterLocked closes the box quickDoubleTap from now, unless a press
// comes first.
func (q *quickPanel) closeLaterLocked() {
	gen := q.closeGen.Load()
	q.closePending = true
	time.AfterFunc(quickDoubleTap, func() {
		q.opMu.Lock()
		defer q.opMu.Unlock()
		if q.closeGen.Load() == gen {
			q.closePending = false
			q.hideLocked(false)
		}
	})
}

// talkOnLocked: hands-free listening begins (a double tap, the mic button):
// it goes on, sentence after sentence, until the page says it ended
// (talked), the key is pressed (talk-end), Esc (talk-drop), the box closes,
// or quickTalkMax. Its number, for talked. Esc anywhere is watched meanwhile:
// the keyboard goes back to the app the work is in once a sentence starts.
func (q *quickPanel) talkOnLocked() string {
	id := q.talkID.Add(1)
	q.talkUntil.Store(q.now().Add(quickTalkMax).UnixNano())
	q.hub.screen.talking(true)
	q.lastTap = time.Time{}
	q.watchEsc(true)
	return strconv.FormatInt(id, 10)
}

// talk: the page's mic button started hands-free listening (the page
// listens already; this only tells the shell, so the key ends it).
func (q *quickPanel) talk() string {
	q.opMu.Lock()
	defer q.opMu.Unlock()
	return q.talkOnLocked()
}

// talking: hands-free listening is going on.
func (q *quickPanel) talking() bool { return q.talkUntil.Load() > q.now().UnixNano() }

// talked: the page's hands-free recording id ended by itself (a pause, Esc,
// nothing said, the time limit). "": whichever (the page started over).
func (q *quickPanel) talked(id string) {
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.talkedLocked(id)
}

// talkedLocked: talked, under opMu (ordered with a press that ends the
// listening, and with a new one starting).
func (q *quickPanel) talkedLocked(id string) {
	if id == "" || id == strconv.FormatInt(q.talkID.Load(), 10) {
		q.talkUntil.Store(0)
		q.hub.screen.talking(false)
	}
}

// Esc anywhere while a quick request runs (user 12-21): once the request
// starts the keyboard goes back to the app the user was in, so the page's
// own Esc no longer reaches it. While a request runs and the box shows, the
// shell watches the Esc key: pressed, the page is told to stop (the stop
// button's way, /quick/stop). Passive: Esc still reaches the app in front.
//
// The key is read from the keyboard's own (HID) state, polled, not from
// events: that state moves only with the physical keys, so the Esc the
// desktop driver sends (posted to the app's process, or into the session)
// does not count, and no permission is needed. Not while the box has the
// keyboard (the page takes its Esc itself) or while the key is held (there
// Esc is about the recording); hands-free listening is ended by it
// (escPressed), and watched for it even with no request running.
//
// The watch goes when the request ends, when the plugin stops polling, and
// at the latest after quickEscWatchMax (the next status starts it again).
const (
	quickEscEvery    = 30 * time.Millisecond
	quickEscWatchMax = 30 * time.Minute
)

func (q *quickPanel) watchEsc(on bool) {
	if !on || !q.escWatching.CompareAndSwap(false, true) {
		return
	}
	go func() {
		start := time.Now()
		capped := false
		defer func() {
			q.escWatching.Store(false)
			if !capped && q.escWanted() { // a request started as this watch ended
				q.watchEsc(true)
			}
		}()
		held := q.escHeld
		if held == nil {
			held = quickEscHeld
		}
		every := q.escEvery
		if every == 0 {
			every = quickEscEvery
		}
		was := held() // a key already down when the watch starts is no press
		for q.escWanted() {
			if time.Since(start) > quickEscWatchMax {
				capped = true
				break
			}
			time.Sleep(every)
			down := held()
			if down && !was {
				q.escPressed()
			}
			was = down
		}
	}()
}

// promptUp: the plugin said a system prompt waits for the user (a notice
// with words), or that it is gone (an empty notice, the request's end).
func (q *quickPanel) promptUp(on bool) {
	if !on {
		q.promptUntil.Store(0)
		return
	}
	q.promptUntil.Store(q.now().Add(quickPromptMax).UnixNano())
}

// quickPromptMax: the longest a system prompt holds Esc (the plugin waits
// 60 s for it at most).
const quickPromptMax = 70 * time.Second

// quickEscBack: as long as the page takes back a recording just let go (its BACK_MS).
const quickEscBack = 2 * time.Second

// escWanted: the Esc watch is for something: a request runs, a recording
// was just let go, hands-free listening goes on, or the box shows without
// the keyboard (a hold opened it, a result came up): Esc closes it then
// (user 12-22: it stayed, whatever was pressed).
func (q *quickPanel) escWanted() bool {
	now := time.Now().UnixNano()
	return q.state.Load() == quickResult || q.hub.runningLive() || now < q.escBackUntil.Load() || now < q.talkUntil.Load()
}

// letGoRecording: a hold ended in a release (the recording is sent): Esc
// anywhere in the next quickEscBack takes it back.
func (q *quickPanel) letGoRecording() {
	q.escBackUntil.Store(time.Now().Add(quickEscBack).UnixNano())
	q.watchEsc(true)
}

// escPressed: the physical Esc went down while a request runs (or just
// after a recording was let go: the page takes it back then). During
// hands-free listening it ends the listening, the sentence being said thrown
// away (talk-drop, the page's own Esc), and stops nothing else.
func (q *quickPanel) escPressed() {
	q.opMu.Lock()
	defer q.opMu.Unlock()
	switch {
	case q.state.Load() != quickResult: // closed (nothing in sight), or open for input (the page has the key)
	case q.hub.isHeld(): // a hold of the key: Esc is about the recording
	case q.now().UnixNano() < q.promptUntil.Load(): // a system prompt is up for the user: Esc closes that prompt, the request waits on
		log.Printf("quick: Esc while a system prompt is up: not a stop")
	case q.talkUntil.Swap(0) > q.now().UnixNano():
		log.Printf("quick: Esc while listening hands-free: listening ends")
		q.hub.publish(quickEvent{Kind: "talk-drop"})
	default:
		// The page stops the request, takes the recording back, or, with
		// neither, closes the box.
		log.Printf("quick: Esc (a request runs: %v)", q.hub.isRunning())
		q.hub.publish(quickEvent{Kind: "stop"})
	}
}

// openLocked shows the box for input (from closed or from showing a result)
// and says so to the page. focus: it takes the keyboard.
func (q *quickPanel) openLocked(win *application.WebviewWindow, focus bool) int32 {
	next := quickOpen
	if !focus {
		next = quickResult
	}
	was := q.state.Load()
	if was == quickOpen {
		return was
	}
	if was == quickResult && !focus {
		return was
	}
	q.state.Store(next)
	q.watchEsc(next == quickResult)
	if was == quickClosed {
		q.place(win)
		quickShow(win)
		q.hub.publish(quickEvent{Kind: "shown", Top: q.onTop()})
	}
	if focus {
		win.Focus()
	}
	e := quickEvent{Kind: "open", Running: q.hub.isRunning()}
	if focus && !e.Running && q.guide != nil {
		e.Guide = q.guide()
	}
	q.hub.publish(e)
	return was
}

// ── the solo key (quickSolo) ──

func (q *quickPanel) soloDown(at time.Time) bool {
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.soloHadClose = q.closePending
	ended, second := q.pressLocked(at)
	q.soloSecond = second
	// The microphone opens now, not once it is a hold (quickSoloHoldAfter later: the first words would be lost).
	// Nothing shows and nothing heard leaves the page until it is one; a press that is not is thrown away (unlisten).
	early := q.micEarly
	if early == nil {
		early = quickMicEarly
	}
	if !ended && early() {
		q.peekLocked(true)
		q.hub.publish(quickEvent{Kind: "listen", At: at.UnixMilli()})
	}
	return ended
}

// peekLocked: a closed box is put on screen unseen while a press of the solo
// key may become a hold (quickPeek), and taken off when it does not.
func (q *quickPanel) peekLocked(on bool) {
	q.mu.Lock()
	win := q.win
	q.mu.Unlock()
	if win == nil || q.state.Load() != quickClosed {
		return
	}
	if on {
		quickPeek(win)
	} else {
		quickUnpeek(win)
	}
}

// soloNothing: the press was not for the box (⌥ and a letter, held a moment):
// a close it put off happens now.
func (q *quickPanel) soloNothing() {
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.soloSecond = false
	q.hub.publish(quickEvent{Kind: "unlisten"})
	q.peekLocked(false)
	if q.soloHadClose {
		q.soloHadClose = false
		q.hideLocked(false)
	}
}

// soloHold: listen, in a box that does not take the keyboard (what the user
// types goes on going where it went; a key pressed now voids the hold).
func (q *quickPanel) soloHold(at time.Time) {
	win := q.ensure()
	if win == nil {
		return
	}
	q.keep(win)
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.soloOpened = q.openLocked(win, false) == quickClosed
	q.hub.publish(quickEvent{Kind: "press", At: at.UnixMilli()})
	q.hub.publish(q.holdEvent())
}

func (q *quickPanel) soloRelease() {
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.soloOpened, q.soloHadClose = false, false
	q.letGoRecording()
	q.hub.publish(quickEvent{Kind: "release"})
	q.holdUp = q.now()
}

// soloVoid: another key came during a hold (or the key went away): the
// recording is thrown away, and a box the hold opened, or that a tap was
// closing, closes again.
func (q *quickPanel) soloVoid() {
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.hub.publish(quickEvent{Kind: "void"})
	if q.soloOpened || q.soloHadClose {
		q.soloOpened, q.soloHadClose = false, false
		q.hideLocked(false)
	}
}

func (q *quickPanel) soloTap(at time.Time) {
	win := q.ensure()
	if win == nil {
		return
	}
	q.keep(win)
	q.opMu.Lock()
	defer q.opMu.Unlock()
	was := q.openLocked(win, true)
	q.tappedLocked(was == quickOpen, q.soloSecond)
	q.soloSecond, q.soloHadClose = false, false
}

// quickOpenMessage: the button in Qiao's account row opens the box, as the
// key would (it teaches the key: its tooltip has it).
const quickOpenMessage = "qiao:quick-open"

// quickFillPrefix + words: the box opens with the words in its input, for the
// user to look over and send.
const quickFillPrefix = "qiao:quick-fill:"

// quickFillText is one line of what may be put in the input, cut to quickMaxText.
func quickFillText(s string) string {
	r := []rune(strings.Join(strings.Fields(s), " "))
	if len(r) > quickMaxText {
		r = r[:quickMaxText]
	}
	return string(r)
}

// openQuickBox is those messages (text: words for the input, or ""). Not on
// the main thread.
func openQuickBox(text string) {
	if quickBox != nil {
		quickBox.openFromApp(text)
	}
}

// openFromApp opens the box for input, with the keyboard. Open already, it
// stays open (a close a tap left waiting is called off).
func (q *quickPanel) openFromApp(text string) {
	win := q.ensure()
	if win == nil {
		return
	}
	q.keep(win)
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.callOffCloseLocked()
	if q.openLocked(win, true) == quickOpen {
		win.Focus()
	}
	if text != "" {
		q.hub.publish(quickEvent{Kind: "fill", Text: text})
	}
}

// callOffCloseLocked: a close waiting (closeLaterLocked) does not happen, and
// the tap that asked for it is no first tap of a double tap any more.
func (q *quickPanel) callOffCloseLocked() {
	q.closeGen.Add(1)
	q.closePending, q.soloHadClose = false, false
	q.lastTap = time.Time{}
}

func (q *quickPanel) ensure() *application.WebviewWindow {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.win != nil {
		return q.win
	}
	app := application.Get()
	if app == nil {
		return nil
	}
	q.width, q.height = quickPanelWidth, quickPanelHeight
	win := app.Window.NewWithOptions(quickWindowOptions(q.url))
	// The box is never closed, only hidden: a close destroys the window while
	// q.win still points at it, and the next Hide or Show crashes the shell
	// (12-18, twice: the box was gone, the shortcut's tap hid it). A close
	// asked of the window (Cmd+W, a panel's Escape) hides it instead...
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		e.Cancel()
		go q.hide(false)
	})
	// ...and one AppKit makes without asking leaves it kept (keep), closed.
	win.OnWindowEvent(events.Mac.WindowWillClose, func(*application.WindowEvent) {
		q.closedBySystem()
	})
	q.win = win
	return win
}

// keep makes the native window survive a close AppKit makes by itself (not
// released when closed): shown again on the next press. Before the box is
// first shown, off the main thread.
func (q *quickPanel) keep(win *application.WebviewWindow) {
	if !q.kept.Load() && quickKeepWindow(win) {
		q.kept.Store(true)
	}
}

// letGo: a request the box sent is being worked on (user 12-18: the box
// stays up meanwhile, with a stop button). It keeps showing, but the
// keyboard goes back to the app the user was in (the Agent's keys must not
// land in the box): open for input → showing without the keyboard, so the
// box's own timer can close it once the request is done.
func (q *quickPanel) letGo() {
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.mu.Lock()
	win := q.win
	q.mu.Unlock()
	if win == nil || q.state.Load() == quickClosed {
		return
	}
	q.state.Store(quickResult)
	q.watchEsc(true)
	quickDropKey(win)
}

// quickClickAway: a mouse button pressed this recently took the keyboard
// from the box (the blur comes right after the click).
const quickClickAway = time.Second

// clickedAway: the user left the box just now: a mouse button went down, or
// a key with ⌘ or ⌃ (⌘Tab and the like), in any app. Unknown counts as left
// (the box closes, as it always did).
func (q *quickPanel) clickedAway() bool {
	d := quickSinceClick()
	return d < 0 || d < quickClickAway || quickKeyedAway()
}

// refocus takes the keyboard back for the box, still open for input: it
// lost it to something that came to the front, not to the user, while an
// input method writes into it. The turn started early does not fight it
// for the keyboard: its keys wait until the sentence is in (holdingCalls).
func (q *quickPanel) refocus() {
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.mu.Lock()
	win := q.win
	q.mu.Unlock()
	if win == nil || q.state.Load() != quickOpen {
		return
	}
	win.Focus()
}

// spot is where the box is while it is on screen: its window and size.
func (q *quickPanel) spot() (quickSpot, bool) {
	if q.state.Load() == quickClosed {
		return quickSpot{}, false
	}
	q.mu.Lock()
	win, w, h := q.win, q.width, q.height
	q.mu.Unlock()
	if win == nil {
		return quickSpot{}, false
	}
	n := quickWindowNumber(win)
	if n <= 0 {
		return quickSpot{}, false
	}
	return quickSpot{Window: n, W: w, H: h}, true
}

// closedBySystem: AppKit closed the box (kept): it is closed now, and the
// next press opens it again.
func (q *quickPanel) closedBySystem() {
	q.opMu.Lock()
	defer q.opMu.Unlock()
	if q.state.Swap(quickClosed) != quickClosed {
		log.Printf("quick: the box was closed by the system; it opens again on the next press")
		q.hub.publish(quickEvent{Kind: "hide"})
		_ = q.hub.submit(quickRequest{Closed: true})
	}
}

// onShortcut runs on its own goroutine for each press.
func (q *quickPanel) onShortcut() {
	win := q.ensure()
	if win == nil {
		return
	}
	q.keep(win)
	if !q.holding.CompareAndSwap(false, true) {
		return // the key repeats while held: one watch per press
	}
	q.opMu.Lock()
	ended, second := q.pressLocked(q.now())
	if ended {
		// It ended a hands-free recording: the rest of this press is nothing.
		q.opMu.Unlock()
		go q.watchHold(false, false, true)
		return
	}
	was := q.openLocked(win, true)
	if !quickKeyHeldSupported {
		if was == quickOpen {
			q.hideLocked(false)
		}
		q.opMu.Unlock()
		q.holding.Store(false)
		return
	}
	// Start the microphone at once (the first word is not lost to the
	// wait); a short press throws it away again.
	q.hub.publish(quickEvent{Kind: "press", At: time.Now().UnixMilli()})
	q.opMu.Unlock()
	go q.watchHold(was == quickOpen, second, false)
}

// watchHold follows the shortcut's key: held past quickHoldAfter it is
// push-to-talk until it comes up (its release event, or its state when there
// is none, see quickReleaseWait); a short press opened the box (or closed
// it, if it was open for input), or, the second of a double tap, starts a
// hands-free recording (tappedLocked). quiet: the press ended a hands-free
// recording; it is only waited out.
func (q *quickPanel) watchHold(wasOpen, second, quiet bool) {
	defer q.holding.Store(false)
	keyHeld, releases := q.keyHeld, q.releases
	if keyHeld == nil {
		keyHeld = quickKeyHeld
	}
	if releases == nil {
		releases = quickReleases
	}
	start := time.Now()
	released := releases()
	held := false
	var upAt time.Time // when the key started to read up
	why := "the time limit"
	for {
		time.Sleep(20 * time.Millisecond)
		elapsed := time.Since(start)
		if released >= 0 && releases() > released {
			quickReleaseSeen.Store(true)
			why = "the shortcut's release"
			break
		}
		down := keyHeld()
		if !held && down && elapsed >= quickHoldAfter && !quiet {
			held = true
			q.hub.publish(q.holdEvent())
		}
		if down {
			upAt = time.Time{}
		} else {
			if upAt.IsZero() {
				upAt = time.Now()
			}
			wait := time.Duration(0) // a tap: the state is enough
			if held && released >= 0 {
				wait = quickReleaseFirst
				if quickReleaseSeen.Load() || (q.releases == nil && quickReleasesCome()) {
					wait = quickReleaseWait
				}
			}
			if time.Since(upAt) >= wait {
				why = "the key reading up"
				break
			}
		}
		if elapsed > quickHoldMax {
			break
		}
	}
	if held {
		// One line a recording: what ended it, and whether the key read up
		// before it really went up (an app came to the front).
		if early := time.Since(upAt); !upAt.IsZero() && why == "the shortcut's release" && early > 100*time.Millisecond {
			log.Printf("quick: hold: ended after %.1f s by %s; the key had read up %.1f s before", time.Since(start).Seconds(), why, early.Seconds())
		} else {
			log.Printf("quick: hold: ended after %.1f s by %s (releases %d→%d, waited for one: %v)", time.Since(start).Seconds(), why, released, releases(), quickReleaseSeen.Load() || (q.releases == nil && quickReleasesCome()))
		}
		q.opMu.Lock()
		defer q.opMu.Unlock()
		q.letGoRecording()
		q.hub.publish(quickEvent{Kind: "release"})
		// Really let go (read up only: the key may still be down, its next press no new one).
		if released < 0 && why != "the time limit" || why == "the shortcut's release" {
			q.holdUp = q.now()
		}
		return
	}
	if quiet {
		return
	}
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.tappedLocked(wasOpen, second)
}

// place puts the box on the screen the mouse is on: where the user last
// dragged it to (quick_spot.go), else the bottom middle, above the Dock.
func (q *quickPanel) place(win *application.WebviewWindow) {
	cx, cy, ok := quickCursor()
	if !ok {
		return
	}
	area, ok := quickWorkArea(cx, cy)
	if !ok {
		if area, ok = pointerScreenAt(cx, cy); !ok {
			return
		}
	}
	q.mu.Lock()
	q.at, q.area, q.anchored = quickAnchorIn(area, cachedShellPref(shellPrefQuickSpot)), area, true
	w, h := q.width, q.height
	x, y := q.at.origin(area, w, h)
	q.mu.Unlock()
	quickSetBounds(win, x, y, w, h)
	// Light or dark as Qiao's own 外观 setting has it, not the system's.
	quickTheme(win, knownThemeDark())
}

// quickTheme gives the box Qiao's appearance: its page's dark mode follows
// the window's (prefers-color-scheme), the palette comes with the events.
func quickTheme(win *application.WebviewWindow, dark bool) {
	if win == nil {
		return
	}
	application.InvokeAsync(func() { applyNativeChrome(win, dark) })
}

// syncQuickTheme follows a change of Qiao's appearance while the box exists.
func syncQuickTheme(dark bool) {
	box := quickBox
	if box == nil {
		return
	}
	box.mu.Lock()
	win := box.win
	box.mu.Unlock()
	quickTheme(win, dark)
}

func (q *quickPanel) hide(auto bool) {
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.hideLocked(auto)
}

func (q *quickPanel) hideLocked(auto bool) {
	if !auto {
		q.closePending = false
	}
	q.mu.Lock()
	win := q.win
	q.mu.Unlock()
	if win == nil {
		return
	}
	if auto {
		if !q.state.CompareAndSwap(quickResult, quickClosed) {
			return
		}
	} else if q.state.Swap(quickClosed) == quickClosed {
		return
	}
	q.talkUntil.Store(0) // the page throws a recording away as it closes
	win.Hide()
	q.hub.publish(quickEvent{Kind: "hide"})
	_ = q.hub.submit(quickRequest{Closed: true}) // no plugin listening: nothing is kept there
}

func (q *quickPanel) reveal() {
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.mu.Lock()
	win := q.win
	q.mu.Unlock()
	if win == nil || !q.state.CompareAndSwap(quickClosed, quickResult) {
		return
	}
	q.keep(win)
	q.place(win)
	// A non-activating panel's Show only orders it front: the keyboard stays
	// where the user is typing.
	quickShow(win)
	q.watchEsc(true)
	q.hub.publish(quickEvent{Kind: "shown", Top: q.onTop()})
}

// resize follows the page's size (the pill widens with the text, a reply
// grows above it), keeping its anchor where it is, and all of it on screen.
func (q *quickPanel) resize(width, height int) {
	// After place's anchor, never between (the box would land on the screen
	// it was on before).
	q.opMu.Lock()
	defer q.opMu.Unlock()
	width = min(max(width, quickPanelMinW), quickPanelMaxW)
	height = min(max(height, 48), quickPanelMaxH)
	q.mu.Lock()
	win := q.win
	same := q.width == width && q.height == height
	q.width, q.height = width, height
	anchored := q.anchored
	x, y := q.at.origin(q.area, width, height)
	if q.dragging.Load() {
		x, y = q.at.free(width, height) // drag has it
	}
	q.mu.Unlock()
	if win == nil || same {
		return
	}
	if anchored {
		quickSetBounds(win, x, y, width, height)
		return
	}
	win.SetSize(width, height)
}

// quickMicSettings is Privacy & Security → Microphone.
const quickMicSettings = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"

func (q *quickPanel) micAccess() {
	q.hide(false)
	if quickMicAsk() {
		return
	}
	if err := exec.Command("open", quickMicSettings).Run(); err != nil {
		log.Printf("quick: open microphone settings: %v", err)
	}
}

// openSession shows Qiao's window on that session, the way a notification
// click does (dsh-qiao-bot listens for qiao:notification-click).
func (q *quickPanel) openSession(id string) {
	q.hide(false)
	app := application.Get()
	if app == nil {
		return
	}
	target, err := json.Marshal(map[string]string{"kind": "session", "id": id})
	if err != nil {
		return
	}
	app.Event.Emit(notificationClickEvent, string(target))
}

func quickWindowOptions(url string) application.WebviewWindowOptions {
	return application.WebviewWindowOptions{
		Name:             "qiao-quick",
		Title:            "Qiao",
		Width:            quickPanelWidth,
		Height:           quickPanelHeight,
		Frameless:        true,
		DisableResize:    true,
		Hidden:           true,
		AlwaysOnTop:      true,
		BackgroundType:   application.BackgroundTypeTransparent,
		BackgroundColour: application.NewRGBA(0, 0, 0, 0),
		URL:              url,
		Permissions: map[application.PermissionType]application.Permission{
			application.PermissionMicrophone: application.PermissionAllow,
		},
		Mac: application.MacWindow{
			Backdrop:      application.MacBackdropTransparent,
			DisableShadow: true,
			WindowClass:   application.MacWindowClassPanel,
			PanelPreferences: application.MacPanelPreferences{
				// Typing goes to the box, but the app the user was in stays
				// active: the Agent then works in it, and closing the box
				// gives it the keyboard back.
				NonActivating: true,
			},
			WindowLevel: application.MacWindowLevelModalPanel,
			CollectionBehavior: application.MacWindowCollectionBehaviorCanJoinAllSpaces |
				application.MacWindowCollectionBehaviorIgnoresCycle |
				application.MacWindowCollectionBehaviorFullScreenAuxiliary,
		},
	}
}

// quickPalette is the palette picked in 设置 → 外观, "" for none (the page
// then shows qiao-ui's default).
func quickPalette() string {
	if v := cachedShellPref(shellPrefPalette); validPalette(v) {
		return v
	}
	return ""
}

// quickPageBuilt is the quick page with qiao-ui's tokens.css and
// components.css put in (the copy the client ships for standalone pages,
// dsh-qiao-ui/standalone): the page has no other way to them (its CSP
// allows only inline styles) and so looks like the rest of Qiao.
var quickPageBuilt = sync.OnceValue(func() string {
	var css strings.Builder
	for _, name := range []string{"tokens.css", "components.css"} {
		b, err := plugins.ReadFile("plugins/dsh-qiao-ui/standalone/" + name)
		if err != nil {
			log.Printf("quick: qiao-ui %s: %v", name, err)
			continue
		}
		css.Write(b)
		css.WriteByte('\n')
	}
	return strings.Replace(quickPageHTML, "/*qiao-ui*/", css.String(), 1)
})

// quickPage is the page as served: in the palette picked now (later changes
// come with the events, quickEvent.Palette).
func quickPage() string {
	page := quickPageBuilt()
	if quickRealtimeOn() {
		page = strings.Replace(page, quickRealtimeMark+"false", quickRealtimeMark+"true", 1)
	}
	if p := quickPalette(); p != "" {
		page = strings.Replace(page, `<html lang="zh-CN">`, `<html lang="zh-CN" data-qu-palette="`+p+`">`, 1)
	}
	return page
}
