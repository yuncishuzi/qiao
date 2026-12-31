package app

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Hands-free listening's sound, streamed (quickRealtimeSwitch; user 12-21): while the box listens hands-free the page sends the
// microphone as 16 kHz mono PCM16 — only while someone speaks, with a little
// before and after — and the plugin (dsh-qiao-desktop lib/realtime.js) hands
// it to a streaming speech recognizer that cuts the sentences and writes
// them down as they are said. The plugin holds the recognizer's connection;
// the shell only passes the sound on.
//
// The page posts what it has (/quick/pcm, one post on the way at a time,
// what came meanwhile goes in the next one); the plugin keeps one response
// open (/quick/agent/audio), a JSON line a frame, written as the posts come.
// No reader (the plugin is not there, or runs without it): the page's post
// fails and it listens the local way, as without the switch.

// quickRealtimeOn: the switch, read once (the page and the hub agree); the
// plugin reads the same variable (lib/realtime.js realtimeOn).
var quickRealtimeOn = sync.OnceValue(func() bool {
	return quickRealtimeSwitch(os.Getenv("QIAO_QUICK_REALTIME"), devPluginsDir() != "", quickRealtimeDefault)
})

// quickRealtimeDefault: on without QIAO_QUICK_REALTIME (release builds too).
// Release builds use it by default (12-21); QIAO_QUICK_REALTIME=0 turns it off.
const quickRealtimeDefault = true

// quickRealtimeSwitch: 0 is off; with the default on, anything else is on;
// with it off, only 1 in a dev build.
func quickRealtimeSwitch(v string, dev, def bool) bool {
	v = strings.TrimSpace(v)
	if v == "0" {
		return false
	}
	return def || dev && v == "1"
}

const (
	quickAudioMaxBody  = 64 << 10 // a post: 2 s of sound
	quickAudioMaxQueue = 256      // frames not read yet (the oldest sound goes first)
	quickAudioPing     = 20 * time.Second
)

// quickAudioFrame is a line of the plugin's stream. Op: start (listening
// began), audio (PCM, base64 in JSON), end (listening ended; Flush: the user
// ended it while speaking, the last sentence is still to come).
type quickAudioFrame struct {
	ID    string `json:"id"`
	Op    string `json:"op"`
	PCM   []byte `json:"pcm,omitempty"`
	Flush bool   `json:"flush,omitempty"`
	// Hold: start of a recording held down (按住说话), not hands-free: its words
	// make one request under its id, handed over at the release.
	Hold bool `json:"hold,omitempty"`
	// V: how many ms of an audio post the page heard someone speak in (0:
	// the quiet before or after); the plugin watches the service hears those.
	V int `json:"v,omitempty"`
	// Others: while this speech came, another process had sound output open
	// to the default output, not headphones (a video, music, the other side
	// of a call): what is heard may be that, not the user; the plugin marks
	// the sentence so. The page has the microphone with the computer's own
	// sound taken out of it already (quick_page.go micFree); this is for what
	// is left of it. Hands-free only (a key held down is said to the box).
	//
	// It says an output is open, not that sound is heard: a paused player
	// that keeps its output open, a USB headset or a virtual device (not
	// told from speakers) are marked too. A hint for judging the sentence,
	// never a reason on its own to drop it.
	Others bool `json:"others,omitempty"`
	// Words: op "screen", the lines on the screen now (quick_screen.go); op "reading" says they are on their way.
	Words []string `json:"words,omitempty"`
}

type quickAudio struct {
	mu      sync.Mutex
	frames  []quickAudioFrame
	wake    chan struct{}
	gen     uint64 // the reader now; an older one stops
	reading bool
	others  quickOthers
	holds   map[string]bool // ids of recordings held down going on: their sound is not asked about
}

// quickAudioMaxHolds: held-down recordings remembered at most (an end lost
// on the way does not keep one for ever).
const quickAudioMaxHolds = 16

// held notes a start or an end, and says whether f's recording is held down.
func (a *quickAudio) held(f quickAudioFrame) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	switch f.Op {
	case "start":
		if !f.Hold {
			delete(a.holds, f.ID)
			return false
		}
		if a.holds == nil || len(a.holds) >= quickAudioMaxHolds {
			a.holds = map[string]bool{}
		}
		a.holds[f.ID] = true
		return true
	case "end":
		h := a.holds[f.ID]
		delete(a.holds, f.ID)
		return h
	}
	return a.holds[f.ID]
}

// quickMicNote: the log line for what the page says of its microphone
// ("" for what it does not say). zeros: buffers of nothing the microphone
// as it is gave while the other one was waited for (quiet: how loud it got).
func quickMicNote(what string, ms int, why string, zeros int) string {
	ms = min(max(ms, 0), 600000)
	zeros = min(max(zeros, 0), 100000)
	why = strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' {
			return r
		}
		return -1
	}, why)
	if len(why) > 40 {
		why = why[:40]
	}
	meanwhile := "; " + strconv.Itoa(zeros) + " silent buffers as it is meanwhile"
	switch what {
	case "free":
		return "quick: mic: the computer's own sound taken out, " + strconv.Itoa(ms) + " ms from asking to its first sound" + meanwhile
	case "free-failed":
		return "quick: mic: could not take the computer's own sound out (" + why + ") after " + strconv.Itoa(ms) + " ms; listening as it is" + meanwhile
	case "free-timeout":
		return "quick: mic: the microphone without the computer's own sound gave no sound in " + strconv.Itoa(ms) + " ms; closed, listening as it is" + meanwhile
	case "free-ended":
		return "quick: mic: the microphone without the computer's own sound ended before giving sound; listening as it is" + meanwhile
	case "quiet":
		// zeros here: the loudest of it, in ten-thousandths (under 150 it is taken as nothing said).
		return "quick: mic: nothing heard in " + strconv.Itoa(ms) + " ms, loudest " + strconv.Itoa(zeros) + "/10000"
	case "ended":
		return "quick: mic: the microphone ended; listening stopped"
	}
	return ""
}

func newQuickAudio() *quickAudio {
	return &quickAudio{wake: make(chan struct{}), others: quickOthers{probe: quickOthersPlayingNow}}
}

// quickOthersTTL: how long an answer of quickOthersPlayingNow is used (asked
// at most this often while someone speaks; a post comes about every 85 ms).
const quickOthersTTL = 300 * time.Millisecond

// quickOthers asks whether other apps play sound, now and then.
type quickOthers struct {
	mu    sync.Mutex
	probe func() bool
	at    time.Time
	on    bool
}

func (o *quickOthers) playing(now time.Time) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.probe == nil {
		return false
	}
	if o.at.IsZero() || now.Sub(o.at) >= quickOthersTTL || now.Before(o.at) {
		o.on, o.at = o.probe(), now
	}
	return o.on
}

// push queues a frame for the reader; false with none.
func (a *quickAudio) push(f quickAudioFrame) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.reading {
		return false
	}
	if len(a.frames) >= quickAudioMaxQueue {
		// Drop the oldest sound, never a start or an end.
		for i, old := range a.frames {
			if old.Op == "audio" {
				a.frames = append(a.frames[:i], a.frames[i+1:]...)
				break
			}
		}
		if len(a.frames) >= quickAudioMaxQueue {
			a.frames = a.frames[1:]
		}
	}
	a.frames = append(a.frames, f)
	close(a.wake)
	a.wake = make(chan struct{})
	return true
}

// attach makes a new reader the one frames go to (a reloaded plugin's
// replaces the old one's).
func (a *quickAudio) attach() uint64 {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.gen++
	a.reading = true
	close(a.wake) // the old reader looks and goes
	a.wake = make(chan struct{})
	return a.gen
}

func (a *quickAudio) detach(gen uint64) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.gen == gen {
		a.reading = false
		a.frames = nil
	}
}

// take waits up to wait for frames. ok false: this reader was replaced or
// its request ended.
func (a *quickAudio) take(ctx context.Context, gen uint64, wait time.Duration) (frames []quickAudioFrame, ok bool) {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		a.mu.Lock()
		if a.gen != gen {
			a.mu.Unlock()
			return nil, false
		}
		if len(a.frames) > 0 {
			frames, a.frames = a.frames, nil
			a.mu.Unlock()
			return frames, true
		}
		wake := a.wake
		a.mu.Unlock()
		select {
		case <-wake:
		case <-ctx.Done():
			return nil, false
		case <-timer.C:
			return nil, true
		}
	}
}

// serveAudio is the plugin's /quick/agent/audio: one JSON line a frame,
// an empty line now and then to find a reader gone.
func (a *quickAudio) serveAudio(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "GET only", http.StatusMethodNotAllowed)
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "no streaming", http.StatusInternalServerError)
		return
	}
	gen := a.attach()
	defer a.detach(gen)
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, "\n")
	flusher.Flush()
	enc := json.NewEncoder(w)
	for {
		frames, ok := a.take(r.Context(), gen, quickAudioPing)
		if !ok {
			return
		}
		if len(frames) == 0 {
			if _, err := io.WriteString(w, "\n"); err != nil {
				return
			}
		}
		for _, f := range frames {
			if err := enc.Encode(f); err != nil {
				return
			}
		}
		flusher.Flush()
	}
}

// servePCM is the page's /quick/pcm?id=…&op=start|audio|end[&flush=1]; an
// audio post's body is the PCM itself.
func (a *quickAudio) servePCM(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	q := r.URL.Query()
	f := quickAudioFrame{ID: q.Get("id"), Op: q.Get("op"), Flush: q.Get("flush") == "1"}
	f.Hold = f.Op == "start" && q.Get("hold") == "1"
	if v, err := strconv.Atoi(q.Get("v")); err == nil && f.Op == "audio" {
		f.V = min(max(v, 0), 2000)
	}
	if !quickIDOK(f.ID) || f.Op != "start" && f.Op != "audio" && f.Op != "end" {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, quickAudioMaxBody+1))
	if err != nil || len(body) > quickAudioMaxBody {
		http.Error(w, "body too large", http.StatusRequestEntityTooLarge)
		return
	}
	if f.Op == "audio" {
		if len(body) == 0 || len(body)%2 != 0 {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		f.PCM = body
	}
	held := a.held(f)
	switch {
	case f.Op == "start" && !held:
		// Hands-free begins: the first ask (the slowest) made now, before anyone speaks.
		go a.others.playing(time.Now())
	case f.Op == "audio" && !held:
		// Asked for speech only (the quiet around it is not heard as words).
		f.Others = f.V > 0 && a.others.playing(time.Now())
	}
	if !a.push(f) {
		http.Error(w, "no listener", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// quickRealtimeMark is where the page's switch is (quick_page.go): served
// as true with the switch on.
const quickRealtimeMark = "/*quick-rt*/"
