package app

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestQuickKeyParse(t *testing.T) {
	for in, want := range map[string]string{
		"Option+Space":       "Option+Space",
		"alt+space":          "Option+Space",
		"Cmd+Shift+k":        "Shift+Cmd+K",
		"command+ctrl+2":     "Ctrl+Cmd+2",
		"CmdOrCtrl+Option+.": "Option+Cmd+.",
		"F5":                 "F5",
		"shift+f12":          "Shift+F12",
		"Ctrl+Page Up":       "Ctrl+Page Up",
		"option+return":      "Option+Return",
		"off":                "off",
		" OFF ":              "off",
		"RightOption":        quickSoloRightOption,
		"right option":       quickSoloRightOption,
		"rightcommand":       quickSoloRightCommand,
		"Fn":                 quickSoloFn,
		"globe":              quickSoloFn,
		"Ctrl+Option+E":      "Ctrl+Option+E",
		"Option+Cmd+E":       "Option+Cmd+E",
		"Option+Shift+Space": "Option+Shift+Space",
		"Option+F3":          "Option+F3",
	} {
		k, ok := parseQuickKey(in)
		if !ok || k.String() != want {
			t.Errorf("%q: %q %v, want %q", in, k.String(), ok, want)
		}
	}
	// A bare or shifted letter would be taken from all typing; Escape, unknown
	// keys and modifiers are not keys.
	for _, in := range []string{"", "K", "Shift+K", "Space", "Option+Escape", "Option+F21", "Hyper+K", "Option+", "Option+Space+K", "default"} {
		if k, ok := parseQuickKey(in); ok {
			t.Errorf("%q: took %q", in, k.String())
		}
	}
	// Option (and Shift) with a key that types: a special character, not a shortcut.
	for _, in := range []string{"Option+E", "Option+Shift+E", "alt+2", "Option+-", "Option+Shift+/", "Option+`"} {
		if k, ok := parseQuickKey(in); ok {
			t.Errorf("%q: took %q (a special character)", in, k.String())
		}
	}
}

func TestQuickKeyOrderEnvThenSettingsThenDefault(t *testing.T) {
	cases := []struct{ env, pref, key, source string }{
		{"", "", "RightOption", "default"},
		{"", quickKeyDefault, "RightOption", "default"},
		{"", "Option+Space", "Option+Space", "user"}, // the old default, picked by hand, stays
		{"", "Shift+Cmd+K", "Shift+Cmd+K", "user"},
		{"", "RightOption", "RightOption", "user"},
		{"", "off", "off", "user"},
		{"Ctrl+Option+J", "Shift+Cmd+K", "Ctrl+Option+J", "env"},
		{"off", "Shift+Cmd+K", "off", "env"},
		{"not a key", "Fn", "Fn", "user"}, // a bad env value is passed over
		{"", "not a key", "RightOption", "default"},
	}
	for _, c := range cases {
		k, src := resolveQuickKey(c.env, c.pref)
		if k.String() != c.key || src != c.source {
			t.Errorf("env %q pref %q: %q from %s, want %q from %s", c.env, c.pref, k.String(), src, c.key, c.source)
		}
	}
}

func TestQuickKeyMessage(t *testing.T) {
	for in, want := range map[string]string{
		"qiao:quick-key:Cmd+Shift+K": "Shift+Cmd+K",
		"qiao:quick-key:default":     "default",
		"qiao:quick-key:off":         "off",
		"qiao:quick-key:check":       "check",
		"qiao:quick-key:pause":       "pause",
		"qiao:quick-key:resume":      "resume",
		"qiao:quick-key:Fn":          "Fn",
	} {
		if v, ok := parseQuickKeyMessage(in); !ok || v != want {
			t.Errorf("%q: %q %v", in, v, ok)
		}
	}
	for _, in := range []string{"qiao:quick-key:", "qiao:quick-key:K", "qiao:quick-key:Hyper+K", "qiao:autostart:on"} {
		if v, ok := parseQuickKeyMessage(in); ok {
			t.Errorf("%q: took %q", in, v)
		}
	}
}

func TestQuickKeyStoredAndStatusWritten(t *testing.T) {
	dir := t.TempDir()
	oldPrefs, oldStatus, oldBox := shellPrefsFile, quickKeyStatusFile, quickBox
	shellPrefsFile = filepath.Join(dir, "shell-prefs.json")
	quickKeyStatusFile = filepath.Join(dir, "local", "quick-key.json")
	quickBox = nil // no box in tests: only the setting and the status
	t.Cleanup(func() { shellPrefsFile, quickKeyStatusFile, quickBox = oldPrefs, oldStatus, oldBox })
	t.Setenv("QIAO_QUICK_KEY", "")
	read := func() quickKeyStatus {
		t.Helper()
		b, err := os.ReadFile(quickKeyStatusFile)
		if err != nil {
			t.Fatal(err)
		}
		var st quickKeyStatus
		if err := json.Unmarshal(b, &st); err != nil {
			t.Fatal(err)
		}
		return st
	}
	setQuickKey(quickKeyCheck)
	if st := read(); st.Key != "RightOption" || st.Source != "default" || st.Default != "RightOption" {
		t.Fatalf("at first: %+v", st)
	}
	setQuickKey("Shift+Cmd+K")
	if st := read(); st.Key != "Shift+Cmd+K" || st.Source != "user" {
		t.Fatalf("picked: %+v", st)
	}
	if got := cachedShellPref(shellPrefQuickKey); got != "Shift+Cmd+K" {
		t.Fatalf("stored %q", got)
	}
	setQuickKey("RightCommand")
	if st := read(); st.Key != "RightCommand" {
		t.Fatalf("a modifier: %+v", st)
	}
	// The env value wins over the stored one; the stored one stays for later.
	t.Setenv("QIAO_QUICK_KEY", "Ctrl+Option+J")
	setQuickKey("off")
	if st := read(); st.Key != "Ctrl+Option+J" || st.Source != "env" {
		t.Fatalf("env: %+v", st)
	}
	t.Setenv("QIAO_QUICK_KEY", "")
	setQuickKey(quickKeyCheck)
	if st := read(); st.Key != "off" || st.Source != "user" {
		t.Fatalf("off: %+v", st)
	}
	setQuickKey(quickKeyDefault)
	if st := read(); st.Key != "RightOption" || st.Source != "default" {
		t.Fatalf("back to the default: %+v", st)
	}
}

// ── one modifier on its own ──

type fakeSoloPanel struct {
	mu    sync.Mutex
	calls []string
	take  bool // soloDown takes the press (a hands-free recording ends)
}

func (f *fakeSoloPanel) add(s string) { f.mu.Lock(); f.calls = append(f.calls, s); f.mu.Unlock() }
func (f *fakeSoloPanel) soloDown(time.Time) bool {
	f.add("down")
	return f.take
}
func (f *fakeSoloPanel) soloHold(time.Time) { f.add("hold") }
func (f *fakeSoloPanel) soloRelease()       { f.add("release") }
func (f *fakeSoloPanel) soloTap(time.Time)  { f.add("tap") }
func (f *fakeSoloPanel) soloVoid()          { f.add("void") }
func (f *fakeSoloPanel) soloNothing()       { f.add("nothing") }
func (f *fakeSoloPanel) got() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

// soloRig: a quickSolo on a hand-moved clock; timers run as the clock passes them.
type soloRig struct {
	s      *quickSolo
	panel  *fakeSoloPanel
	now    time.Time
	timers []soloTimer
	keys   int64 // the system's count of key presses, clicks and scrolls
	lost   bool  // the key reads up on the keyboard (its key-up never came)
}

type soloTimer struct {
	at time.Time
	f  func()
}

func newSoloRig() *soloRig {
	r := &soloRig{panel: &fakeSoloPanel{}, now: time.Unix(1000, 0)}
	r.s = &quickSolo{panel: r.panel, now: func() time.Time { return r.now }, keyDowns: func() int64 { return r.keys },
		isDown: func() bool { return !r.lost },
		after:  func(d time.Duration, f func()) { r.timers = append(r.timers, soloTimer{r.now.Add(d), f}) }}
	return r
}

func (r *soloRig) wait(d time.Duration) {
	end := r.now.Add(d)
	for {
		sort.SliceStable(r.timers, func(i, j int) bool { return r.timers[i].at.Before(r.timers[j].at) })
		if len(r.timers) == 0 || r.timers[0].at.After(end) {
			break
		}
		next := r.timers[0]
		r.timers = r.timers[1:]
		r.now = next.at
		next.f()
	}
	r.now = end
}

func sameCalls(t *testing.T, got []string, want ...string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("calls %v, want %v", got, want)
	}
	for i := range got {
		if got[i] != want[i] {
			t.Fatalf("calls %v, want %v", got, want)
		}
	}
}

func TestQuickSoloTap(t *testing.T) {
	r := newSoloRig()
	r.s.key(true, false)
	r.wait(120 * time.Millisecond)
	r.s.key(false, false)
	r.wait(time.Second)
	sameCalls(t, r.panel.got(), "down", "tap")
}

func TestQuickSoloHoldAndRelease(t *testing.T) {
	r := newSoloRig()
	r.s.key(true, false)
	r.wait(quickSoloHoldAfter - time.Millisecond)
	sameCalls(t, r.panel.got(), "down")
	r.wait(2 * time.Millisecond)
	sameCalls(t, r.panel.got(), "down", "hold")
	r.wait(2 * time.Second)
	r.s.key(false, false)
	sameCalls(t, r.panel.got(), "down", "hold", "release")
}

func TestQuickSoloBetweenATapAndAHoldIsNothing(t *testing.T) {
	// A modifier held a moment and let go (no tap, and too short for a hold):
	// nothing shows, nothing listens.
	for _, d := range []time.Duration{quickSoloTapMax + time.Millisecond, 400 * time.Millisecond, quickSoloHoldAfter - time.Millisecond} {
		r := newSoloRig()
		r.s.key(true, false)
		r.wait(d)
		r.s.key(false, false)
		r.wait(time.Second)
		sameCalls(t, r.panel.got(), "down", "nothing")
	}
	// Up at quickSoloTapMax: still a tap.
	r := newSoloRig()
	r.s.key(true, false)
	r.wait(quickSoloTapMax)
	r.s.key(false, false)
	sameCalls(t, r.panel.got(), "down", "tap")
}

func TestQuickSoloKeyGoneDuringAHoldVoidsIt(t *testing.T) {
	// The keyboard's state reads up before the key-up comes (it is on its way):
	// a watch in between is no void; the key-up is the release.
	r := newSoloRig()
	r.s.key(true, false)
	r.wait(time.Second)
	r.lost = true
	r.wait(quickSoloWatchEvery * 2)
	sameCalls(t, r.panel.got(), "down", "hold")
	r.s.key(false, false)
	r.wait(time.Second)
	sameCalls(t, r.panel.got(), "down", "hold", "release")
	// Read up for quickReleaseFirst and no key-up (lost): void.
	r = newSoloRig()
	r.s.key(true, false)
	r.wait(time.Second)
	r.lost = true
	r.wait(quickReleaseFirst + 2*quickSoloWatchEvery)
	sameCalls(t, r.panel.got(), "down", "hold", "void")
	// Read up once, then down again (a misread): the hold goes on.
	r = newSoloRig()
	r.s.key(true, false)
	r.wait(time.Second)
	r.lost = true
	r.wait(quickSoloWatchEvery)
	r.lost = false
	r.wait(time.Second)
	r.s.key(false, false)
	sameCalls(t, r.panel.got(), "down", "hold", "release")
	// Already up when the hold would start: nothing, no microphone.
	r = newSoloRig()
	r.s.key(true, false)
	r.lost = true
	r.wait(time.Second)
	r.s.key(false, false)
	sameCalls(t, r.panel.got(), "down", "nothing")
	// The key no longer watched (changed, paused) during a hold: void.
	r = newSoloRig()
	r.s.key(true, false)
	r.wait(time.Second)
	r.s.stop()
	r.wait(time.Second)
	r.s.key(false, false)
	sameCalls(t, r.panel.got(), "down", "hold", "void")
	// Not a hold yet: the press comes to nothing (the microphone it opened closes).
	r = newSoloRig()
	r.s.key(true, false)
	r.wait(100 * time.Millisecond)
	r.s.stop()
	r.wait(time.Second)
	sameCalls(t, r.panel.got(), "down", "nothing")
}

func TestQuickSoloAnotherKeyVoidsThePress(t *testing.T) {
	// Option and a letter (a special character): a tap that is no tap.
	r := newSoloRig()
	r.s.key(true, false)
	r.wait(80 * time.Millisecond)
	r.keys++
	r.wait(60 * time.Millisecond)
	r.s.key(false, false)
	r.wait(time.Second)
	sameCalls(t, r.panel.got(), "down", "nothing")

	// Held a while, the letter before quickSoloHoldAfter: no hold, no tap.
	r = newSoloRig()
	r.s.key(true, false)
	r.wait(200 * time.Millisecond)
	r.keys++
	r.wait(time.Second)
	r.s.key(false, false)
	sameCalls(t, r.panel.got(), "down", "nothing")

	// A click or a scroll with it (the count moves with them too): the same.
	r = newSoloRig()
	r.s.key(true, false)
	r.wait(time.Second)
	r.keys += 2 // a mouse down, a scroll
	r.wait(100 * time.Millisecond)
	sameCalls(t, r.panel.got(), "down", "hold", "void")

	// A key during a hold: the recording is thrown away at once, the release is nothing.
	r = newSoloRig()
	r.s.key(true, false)
	r.wait(time.Second)
	r.keys++
	r.wait(100 * time.Millisecond)
	sameCalls(t, r.panel.got(), "down", "hold", "void")
	r.s.key(false, false)
	sameCalls(t, r.panel.got(), "down", "hold", "void")

	// Another modifier with it (Shift + right Command), before or during the press.
	r = newSoloRig()
	r.s.key(true, true)
	r.wait(time.Second)
	r.s.key(false, false)
	sameCalls(t, r.panel.got())
	r = newSoloRig()
	r.s.key(true, false)
	r.wait(50 * time.Millisecond)
	r.s.other()
	r.s.key(false, false)
	r.wait(time.Second)
	sameCalls(t, r.panel.got(), "down", "nothing")
}

func TestQuickSoloPressThatEndsAHandsFreeRecording(t *testing.T) {
	r := newSoloRig()
	r.panel.take = true
	r.s.key(true, false)
	r.wait(time.Second)
	r.s.key(false, false)
	sameCalls(t, r.panel.got(), "down")
}

func TestQuickSoloSpecReadsLeftAndRight(t *testing.T) {
	ro, _ := quickSoloSpecOf(quickSoloRightOption)
	if ours, down, others := ro.read(61, quickFlagOption|quickDevRightAlt); !ours || !down || others {
		t.Errorf("right option down: %v %v %v", ours, down, others)
	}
	if ours, down, _ := ro.read(61, 0); !ours || down {
		t.Errorf("right option up: %v %v", ours, down)
	}
	if ours, _, _ := ro.read(58, quickFlagOption|quickDevLeftAlt); ours {
		t.Error("left option is not ours")
	}
	if _, down, others := ro.read(61, quickFlagOption|quickDevRightAlt|quickDevLeftAlt); !down || !others {
		t.Error("both options: the left one is another modifier")
	}
	if _, _, others := ro.read(61, quickFlagOption|quickDevRightAlt|quickFlagShift); !others {
		t.Error("with shift")
	}
	rc, _ := quickSoloSpecOf(quickSoloRightCommand)
	if ours, down, others := rc.read(54, quickFlagCommand|quickDevRightCmd); !ours || !down || others {
		t.Errorf("right command: %v %v %v", ours, down, others)
	}
	fn, _ := quickSoloSpecOf(quickSoloFn)
	if ours, down, others := fn.read(63, quickFlagFn); !ours || !down || others {
		t.Errorf("fn: %v %v %v", ours, down, others)
	}
	if _, ok := quickSoloSpecOf("LeftOption"); ok {
		t.Error("only the three")
	}
}

// ── double tap ──

func TestQuickDoubleTapStartsHandsFreeAndTheKeyEndsIt(t *testing.T) {
	hub := newQuickHub()
	events, cancel := hub.subscribe()
	defer cancel()
	now := time.Unix(2000, 0)
	q := &quickPanel{hub: hub, clock: func() time.Time { return now }}
	q.opMu.Lock()
	defer q.opMu.Unlock()

	// First tap (from closed): its release starts the window for the second.
	if ended, second := q.pressLocked(now); ended || second {
		t.Fatal("a first press")
	}
	now = now.Add(90 * time.Millisecond)
	q.tappedLocked(false, false)
	nextKind(t, events, "tap")
	// Second press 250 ms after the release: the second tap → hands-free.
	now = now.Add(250 * time.Millisecond)
	ended, second := q.pressLocked(now)
	if ended || !second {
		t.Fatalf("second press: ended %v second %v", ended, second)
	}
	now = now.Add(80 * time.Millisecond)
	q.tappedLocked(true, second)
	nextKind(t, events, "talk")
	// The key again while hands-free: ends it (talk-end), nothing else.
	now = now.Add(3 * time.Second)
	if ended, _ := q.pressLocked(now); !ended {
		t.Fatal("the press during hands-free ends it")
	}
	nextKind(t, events, "talk-end")
	// The next one is a plain press again.
	now = now.Add(time.Second)
	if ended, second := q.pressLocked(now); ended || second {
		t.Fatal("after the end: a plain press")
	}
}

func TestQuickDoubleTapWindow(t *testing.T) {
	hub := newQuickHub()
	now := time.Unix(2000, 0)
	q := &quickPanel{hub: hub, clock: func() time.Time { return now }}
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.tappedLocked(false, false)
	now = now.Add(quickDoubleTap + time.Millisecond)
	if _, second := q.pressLocked(now); second {
		t.Error("past 300 ms: a first tap again")
	}
	q.tappedLocked(false, false)
	now = now.Add(quickDoubleTap)
	if _, second := q.pressLocked(now); !second {
		t.Error("at 300 ms: the second")
	}
	// A hold in between (push-to-talk) is no first tap.
	now = now.Add(time.Second)
	if _, second := q.pressLocked(now.Add(100 * time.Millisecond)); second {
		t.Error("after a hold")
	}
	// The page said hands-free ended by itself: the next press is a press.
	q.tappedLocked(false, true)
	q.talkedLocked(strconv.FormatInt(q.talkID.Load(), 10))
	if ended, _ := q.pressLocked(now.Add(2 * time.Second)); ended {
		t.Error("talked: over")
	}
}

func TestQuickTalkedOnlyEndsItsOwnRecording(t *testing.T) {
	hub := newQuickHub()
	events, cancel := hub.subscribe()
	defer cancel()
	now := time.Unix(2000, 0)
	q := &quickPanel{hub: hub, clock: func() time.Time { return now }}
	q.opMu.Lock()
	defer q.opMu.Unlock()
	q.tappedLocked(false, true)
	first := (<-events).ID
	q.talkedLocked(first)
	q.tappedLocked(false, true)
	second := (<-events).ID
	if first == "" || first == second {
		t.Fatalf("ids %q %q", first, second)
	}
	// A late word about the first: the second goes on (the next press ends it).
	q.talkedLocked(first)
	if ended, _ := q.pressLocked(now.Add(time.Second)); !ended {
		t.Fatal("an old id ended the recording going on")
	}
	nextKind(t, events, "talk-end")
	// "" (the page connected afresh): whichever.
	q.tappedLocked(false, true)
	<-events
	q.talkedLocked("")
	if ended, _ := q.pressLocked(now.Add(2 * time.Second)); ended {
		t.Fatal("a page connecting afresh ends it")
	}
}

func TestQuickSoloNothingClosesWhatATapWasClosing(t *testing.T) {
	// The box open for input, tapped (it closes quickDoubleTap later); within
	// that the key goes down again for ⌥ and a letter: the press comes to
	// nothing, and the box closes after all.
	hub := newQuickHub()
	events, cancel := hub.subscribe()
	defer cancel()
	win := &application.WebviewWindow{}
	q := &quickPanel{hub: hub, win: win}
	q.state.Store(quickOpen)
	q.opMu.Lock()
	q.tappedLocked(true, false)
	q.opMu.Unlock()
	nextKind(t, events, "tap")
	q.soloDown(time.Now())
	if q.closePending {
		t.Fatal("the press puts the close off")
	}
	gone, stop := context.WithCancel(context.Background())
	stop()
	hub.next(gone, time.Second) // the plugin has polled
	q.soloNothing()
	if q.state.Load() != quickClosed {
		t.Fatal("nothing came of the press: the box closes")
	}
	if r, ok := hub.next(context.Background(), time.Second); !ok || !r.Closed {
		t.Fatalf("the plugin is told the box closed: %+v, %v", r, ok)
	}
	// A press with nothing put off: soloNothing leaves the box alone.
	q.state.Store(quickOpen)
	q.soloDown(time.Now())
	q.soloNothing()
	if q.state.Load() != quickOpen {
		t.Fatal("closed a box nothing was closing")
	}
}

func TestQuickDoubleTapThroughTheHoldWatch(t *testing.T) {
	// The shortcut: down and straight up again, as the second tap → talk.
	hub := newQuickHub()
	events, cancel := hub.subscribe()
	defer cancel()
	down := &atomic.Bool{}
	q := &quickPanel{hub: hub, keyHeld: down.Load, releases: func() int64 { return -1 }}
	q.holding.Store(true)
	q.watchHold(true, true, false)
	nextKind(t, events, "talk")
	// A quiet watch (the press that ended hands-free) says nothing.
	q.holding.Store(true)
	q.watchHold(true, false, true)
	select {
	case e := <-events:
		t.Fatalf("quiet watch said %q", e.Kind)
	case <-time.After(100 * time.Millisecond):
	}
}

func TestQuickHandlerTalked(t *testing.T) {
	_, ctl, srv := newQuickTest(t)
	if code := quickPost(t, srv.URL+"/quick/talked?t=page", "", `{"id":"3"}`); code != 204 {
		t.Fatalf("talked: %d", code)
	}
	if code := quickPost(t, srv.URL+"/quick/talked", "", "{}"); code != 403 {
		t.Fatalf("no token: %d", code)
	}
	ctl.mu.Lock()
	defer ctl.mu.Unlock()
	if len(ctl.talks) != 1 || ctl.talks[0] != "3" {
		t.Fatalf("talks %q", ctl.talks)
	}
}

func TestQuickMicButtonListensUntilTheKey(t *testing.T) {
	// The mic button starts hands-free listening in the page and tells the
	// shell (talk): the key pressed then ends it (talk-end), not a new press.
	hub := newQuickHub()
	events, cancel := hub.subscribe()
	defer cancel()
	// The clock is read by the Esc watch's goroutine too.
	var clock atomic.Int64
	clock.Store(time.Unix(2000, 0).UnixNano())
	esc := &atomic.Bool{}
	q := &quickPanel{hub: hub, clock: func() time.Time { return time.Unix(0, clock.Load()) }, escHeld: esc.Load, escEvery: 5 * time.Millisecond}
	id := q.talk()
	if id == "" || !q.talking() {
		t.Fatalf("talk: %q, talking %v", id, q.talking())
	}
	// Minutes on, sentence after sentence: still listening (a single sentence's 60 s is no limit).
	clock.Add(int64(5 * time.Minute))
	q.opMu.Lock()
	ended, second := q.pressLocked(q.now())
	q.opMu.Unlock()
	if !ended || second {
		t.Fatalf("the key during listening: ended %v second %v", ended, second)
	}
	nextKind(t, events, "talk-end")
	if q.talking() {
		t.Fatal("still listening after the key")
	}
	// Each start a new number: a late word about the last does not end the next.
	next := q.talk()
	if next == id {
		t.Fatalf("same id %q", id)
	}
	q.talked(id)
	if !q.talking() {
		t.Fatal("an old id ended the listening going on")
	}
	q.talked(next)
	if q.talking() {
		t.Fatal("its own id: over")
	}
	// Past quickTalkMax: the key is a press again.
	q.talk()
	clock.Add(int64(quickTalkMax + time.Second))
	q.opMu.Lock()
	ended, _ = q.pressLocked(q.now())
	q.opMu.Unlock()
	if ended {
		t.Fatal("past the limit the key still ended it")
	}
}

func TestQuickEscWatchedWhileListeningWithNothingRunning(t *testing.T) {
	// No request runs (the first sentence not sent yet), the box shows
	// without the keyboard: Esc anywhere ends the listening.
	hub := newQuickHub()
	events, cancel := hub.subscribe()
	defer cancel()
	esc := &atomic.Bool{}
	q := &quickPanel{hub: hub, escHeld: esc.Load, escEvery: 5 * time.Millisecond}
	q.state.Store(quickResult)
	q.talk()
	time.Sleep(20 * time.Millisecond) // the watch has read the key up
	if !q.escWatching.Load() {
		t.Fatal("no Esc watch while listening")
	}
	pressEsc(esc)
	nextKind(t, events, "talk-drop")
	// Still in sight without the keyboard: Esc again closes it (the page does, with nothing to stop); closed, the watch goes.
	time.Sleep(20 * time.Millisecond)
	pressEsc(esc)
	nextKind(t, events, "stop")
	q.state.Store(quickClosed)
	deadline := time.Now().Add(time.Second)
	for q.escWatching.Load() && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if q.escWatching.Load() {
		t.Fatal("the watch stays after the box closed")
	}
}

func TestQuickHandlerTalk(t *testing.T) {
	_, ctl, srv := newQuickTest(t)
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/quick/talk?t=page", strings.NewReader("{}"))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var out struct {
		ID string `json:"id"`
	}
	_ = json.NewDecoder(res.Body).Decode(&out)
	res.Body.Close()
	if res.StatusCode != 200 || out.ID != "7" {
		t.Fatalf("talk: %d %q", res.StatusCode, out.ID)
	}
	if code := quickPost(t, srv.URL+"/quick/talk", "", "{}"); code != 403 {
		t.Fatalf("no token: %d", code)
	}
	req, _ = http.NewRequest(http.MethodGet, srv.URL+"/quick/talk?t=page", nil)
	if res, err = http.DefaultClient.Do(req); err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("GET: %d", res.StatusCode)
	}
	ctl.mu.Lock()
	defer ctl.mu.Unlock()
	if ctl.talkOns != 1 {
		t.Fatalf("talk calls %d", ctl.talkOns)
	}
}

// ── Esc anywhere while a request runs ──

// escRig: a box showing a running request (the keyboard given back), and a
// fake keyboard Esc.
func escRig(t *testing.T) (*quickPanel, *quickHub, chan quickEvent, *atomic.Bool) {
	t.Helper()
	hub := newQuickHub()
	events, cancel := hub.subscribe()
	t.Cleanup(cancel)
	esc := &atomic.Bool{}
	q := &quickPanel{hub: hub, escHeld: esc.Load, escEvery: 5 * time.Millisecond}
	q.state.Store(quickResult)
	hub.mu.Lock()
	hub.polled = time.Now() // the plugin is there
	hub.mu.Unlock()
	hub.publish(quickEvent{Kind: "status", Phase: "started", ID: "q1"})
	<-events
	return q, hub, events, esc
}

func TestQuickEscWatchEndsWhenThePluginIsGone(t *testing.T) {
	// dsh went away mid-request: no done will come; the watch goes with the plugin.
	q, hub, events, esc := escRig(t)
	q.watchEsc(true)
	time.Sleep(20 * time.Millisecond)
	hub.mu.Lock()
	hub.polled = time.Now().Add(-quickPluginFresh - time.Second)
	hub.mu.Unlock()
	q.state.Store(quickClosed) // in sight, it is watched for closing the box
	deadline := time.Now().Add(time.Second)
	for q.escWatching.Load() && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if q.escWatching.Load() {
		t.Fatal("the watch stays with the plugin gone")
	}
	pressEsc(esc)
	noEvent(t, events, "plugin gone")
}

func TestQuickEscJustAfterLettingGoBeforeTheRequestStarts(t *testing.T) {
	// A hold let go: the request it sends has not started yet; Esc anywhere in
	// the next quickEscBack goes to the page (which takes it back).
	hub := newQuickHub()
	events, cancel := hub.subscribe()
	defer cancel()
	esc := &atomic.Bool{}
	q := &quickPanel{hub: hub, escHeld: esc.Load, escEvery: 5 * time.Millisecond}
	q.state.Store(quickResult)
	q.soloRelease()
	nextKind(t, events, "release")
	time.Sleep(20 * time.Millisecond)
	pressEsc(esc)
	nextKind(t, events, "stop")
	// Past the window, with nothing running: the watch is gone.
	q.escBackUntil.Store(time.Now().UnixNano())
	q.state.Store(quickClosed) // in sight, it is watched for closing the box
	deadline := time.Now().Add(time.Second)
	for q.escWatching.Load() && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if q.escWatching.Load() {
		t.Fatal("the watch stays past the window")
	}
	pressEsc(esc)
	noEvent(t, events, "past the window")
}

func noEvent(t *testing.T, events chan quickEvent, why string) {
	t.Helper()
	select {
	case e := <-events:
		t.Fatalf("%s: event %q", why, e.Kind)
	case <-time.After(80 * time.Millisecond):
	}
}

func pressEsc(esc *atomic.Bool) {
	esc.Store(true)
	time.Sleep(30 * time.Millisecond)
	esc.Store(false)
	time.Sleep(20 * time.Millisecond)
}

func TestQuickEscAnywhereStopsTheRunningRequest(t *testing.T) {
	q, hub, events, esc := escRig(t)
	q.watchEsc(true)
	time.Sleep(20 * time.Millisecond) // the watch has read the key up
	pressEsc(esc)
	nextKind(t, events, "stop")
	// Held down: one stop, not one a poll.
	noEvent(t, events, "after the press")
	// The request ends: the watch goes.
	hub.publish(quickEvent{Kind: "status", Phase: "done", ID: "q1"})
	<-events
	q.state.Store(quickClosed) // in sight, it is watched for closing the box
	deadline := time.Now().Add(time.Second)
	for q.escWatching.Load() && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if q.escWatching.Load() {
		t.Fatal("the watch stays after the end")
	}
	pressEsc(esc)
	noEvent(t, events, "nothing runs")
}

func TestQuickEscOnlyWhileARequestRuns(t *testing.T) {
	hub := newQuickHub()
	q := &quickPanel{hub: hub, escHeld: func() bool { return true }, escEvery: 5 * time.Millisecond}
	q.watchEsc(false)
	q.watchEsc(true) // nothing runs: the watch ends at once
	time.Sleep(30 * time.Millisecond)
	if q.escWatching.Load() {
		t.Fatal("watching with nothing running")
	}
	// The handler starts and ends the watch with the plugin's statuses.
	_, ctl, srv := newQuickTest(t)
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q1","phase":"started"}`)
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q1","phase":"done"}`)
	if len(ctl.escs) != 2 || !ctl.escs[0] || ctl.escs[1] {
		t.Fatalf("watchEsc calls %v", ctl.escs)
	}
}

func TestQuickEscLeftToThePageOrTheRecording(t *testing.T) {
	// The box has the keyboard: the page takes Esc itself (once, not twice).
	q, _, events, esc := escRig(t)
	q.state.Store(quickOpen)
	q.watchEsc(true)
	time.Sleep(20 * time.Millisecond)
	pressEsc(esc)
	noEvent(t, events, "the box has the keyboard")
	// Recording (a hold of the key, hands-free): Esc is about the recording.
	q.state.Store(quickResult)
	q.hub.publish(quickEvent{Kind: "hold"})
	<-events
	pressEsc(esc)
	noEvent(t, events, "holding")
	q.hub.publish(quickEvent{Kind: "release"})
	<-events
	// Hands-free listening: Esc ends the listening (talk-drop), it stops nothing else.
	q.talkUntil.Store(time.Now().Add(time.Minute).UnixNano())
	pressEsc(esc)
	nextKind(t, events, "talk-drop")
	if q.talking() {
		t.Fatal("still listening after Esc")
	}
	noEvent(t, events, "hands-free: no stop too")
	// Closed: nothing in sight to stop from.
	q.state.Store(quickClosed)
	pressEsc(esc)
	noEvent(t, events, "closed")
	q.state.Store(quickResult)
	pressEsc(esc)
	nextKind(t, events, "stop")
}

func TestQuickEscTheDriverSendsDoesNotStop(t *testing.T) {
	// The desktop driver's Esc is posted to the app's process: the keyboard's
	// own state never shows it down (quickEscHeld reads that state only), so
	// to the watch it is no press. An Esc already down when the watch starts
	// is no press either.
	q, _, events, esc := escRig(t)
	esc.Store(true)
	q.watchEsc(true)
	time.Sleep(40 * time.Millisecond)
	noEvent(t, events, "down before the watch")
	esc.Store(false)
	time.Sleep(20 * time.Millisecond)
	noEvent(t, events, "a driver key leaves the keyboard's state")
}

func TestQuickEscWhileASystemPromptIsUpStopsNothing(t *testing.T) {
	// A system prompt waits for the user (user 12-21): Esc closes that prompt,
	// the request waits on; the prompt gone, Esc stops it again.
	q, _, events, esc := escRig(t)
	q.promptUp(true)
	q.watchEsc(true)
	time.Sleep(20 * time.Millisecond)
	pressEsc(esc)
	noEvent(t, events, "prompt up")
	q.promptUp(false)
	pressEsc(esc)
	nextKind(t, events, "stop")
}

func TestQuickPromptHoldsEscAtMostQuickPromptMax(t *testing.T) {
	// No word of the prompt's end came: after quickPromptMax Esc stops again.
	q, _, events, esc := escRig(t)
	var clock atomic.Int64
	clock.Store(time.Now().UnixNano())
	q.clock = func() time.Time { return time.Unix(0, clock.Load()) }
	q.promptUp(true)
	q.watchEsc(true)
	time.Sleep(20 * time.Millisecond)
	pressEsc(esc)
	noEvent(t, events, "prompt up")
	clock.Add(int64(quickPromptMax + time.Second))
	pressEsc(esc)
	nextKind(t, events, "stop")
}

func TestQuickHandlerPromptEndsWithTheRequestsOtherTurns(t *testing.T) {
	for _, phase := range []string{"steered", "dropped", "filled", "background-end", "done", "failed", "started"} {
		hub, ctl, srv := newQuickTest(t)
		hub.mu.Lock()
		hub.polled = time.Now()
		hub.mu.Unlock()
		for _, body := range []string{`{"id":"q1","phase":"notice","text":"需要你在弹窗里点一下「允许」"}`, `{"id":"q1","phase":"` + phase + `"}`} {
			if code := quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", body); code != http.StatusNoContent {
				t.Fatalf("%s: %d", body, code)
			}
		}
		ctl.mu.Lock()
		got := append([]bool(nil), ctl.prompts...)
		ctl.mu.Unlock()
		if len(got) != 2 || !got[0] || got[1] {
			t.Fatalf("%s: prompts %v", phase, got)
		}
	}
}

func TestQuickHandlerWaitNoticeLeavesEscAStop(t *testing.T) {
	// 「稍等」 (wait: the new request waits for the last one's batch): no system prompt — the box is not
	// brought up, Esc is not held; a stop still stops it.
	hub, ctl, srv := newQuickTest(t)
	hub.mu.Lock()
	hub.polled = time.Now()
	hub.mu.Unlock()
	events, cancel := hub.subscribe()
	defer cancel()
	for _, body := range []string{`{"id":"q1","phase":"started","text":"把字体调大"}`, `{"id":"q1","phase":"notice","text":"稍等","wait":true}`} {
		if code := quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", body); code != http.StatusNoContent {
			t.Fatalf("status %s: %d", body, code)
		}
		<-events
	}
	ctl.mu.Lock()
	reveals, prompts := ctl.reveals, append([]bool(nil), ctl.prompts...)
	ctl.mu.Unlock()
	for _, on := range prompts {
		if on {
			t.Fatalf("稍等 held Esc: prompts %v", prompts)
		}
	}
	if reveals != 0 || !hub.isRunning() {
		t.Fatalf("稍等: reveals %d running %v", reveals, hub.isRunning())
	}
	// The same on the panel: with no prompt up, Esc while it runs is a stop.
	q, _, pevents, esc := escRig(t)
	q.watchEsc(true)
	time.Sleep(20 * time.Millisecond)
	pressEsc(esc)
	nextKind(t, pevents, "stop")
}

func TestQuickHandlerNoticeShowsTheBoxAndHoldsEsc(t *testing.T) {
	hub, ctl, srv := newQuickTest(t)
	hub.mu.Lock()
	hub.polled = time.Now()
	hub.mu.Unlock()
	_, cancel := hub.subscribe() // a page listening
	defer cancel()
	post := func(body string) {
		t.Helper()
		if code := quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", body); code != http.StatusNoContent {
			t.Fatalf("status %s: %d", body, code)
		}
	}
	post(`{"id":"q1","phase":"started"}`)
	post(`{"id":"q1","phase":"notice","text":"需要你在弹窗里点一下「允许」"}`)
	ctl.mu.Lock()
	reveals, prompts := ctl.reveals, append([]bool(nil), ctl.prompts...)
	ctl.mu.Unlock()
	if reveals != 1 || len(prompts) != 2 || prompts[0] || !prompts[1] {
		t.Fatalf("notice: reveals %d prompts %v", reveals, prompts)
	}
	post(`{"id":"q1","phase":"notice"}`)
	ctl.mu.Lock()
	defer ctl.mu.Unlock()
	if ctl.reveals != 1 || len(ctl.prompts) != 3 || ctl.prompts[2] {
		t.Fatalf("notice cleared: reveals %d prompts %v", ctl.reveals, ctl.prompts)
	}
}

// The account row's button calls off a close a tap left waiting: the box it
// opens (or finds open) stays.
func TestQuickOpenFromAppCallsOffPendingClose(t *testing.T) {
	q := &quickPanel{hub: newQuickHub()}
	q.state.Store(quickOpen)
	q.opMu.Lock()
	q.lastTap = time.Now()
	q.closeLaterLocked()
	q.callOffCloseLocked()
	q.opMu.Unlock()
	time.Sleep(quickDoubleTap + 150*time.Millisecond)
	q.opMu.Lock()
	defer q.opMu.Unlock()
	if q.state.Load() != quickOpen || q.closePending || !q.lastTap.IsZero() {
		t.Fatalf("state %d, pending %v, lastTap %v", q.state.Load(), q.closePending, q.lastTap)
	}
}

// While held, the double-tap line shows a few times, and never again once a
// double tap was made.
func TestQuickTalkTipStops(t *testing.T) {
	old := shellPrefsFile
	shellPrefsFile = filepath.Join(t.TempDir(), "shell-prefs.json")
	t.Cleanup(func() { shellPrefsFile = old })
	for i := 0; i < quickTalkTipMax; i++ {
		if quickTalkTip() != quickTalkTipText {
			t.Fatalf("hold %d: no line", i+1)
		}
	}
	if got := quickTalkTip(); got != "" {
		t.Fatalf("still shown: %q", got)
	}
	storeShellPref(shellPrefQuickTalkTip, "1")
	q := &quickPanel{hub: newQuickHub(), talkTip: quickTalkTip, talkLearned: quickTalkTipLearned}
	if q.holdEvent().Text == "" {
		t.Fatal("a hold carries the line")
	}
	q.opMu.Lock()
	q.tappedLocked(true, true)
	q.opMu.Unlock()
	if got := q.holdEvent().Text; got != "" {
		t.Fatalf("after a double tap: %q", got)
	}
}

// The first time the box opens for input its key is explained, once; not when
// a hold opens it, and not while the key is off.
func TestQuickGuideOnce(t *testing.T) {
	old := shellPrefsFile
	shellPrefsFile = filepath.Join(t.TempDir(), "shell-prefs.json")
	t.Cleanup(func() { shellPrefsFile = old })
	t.Setenv("QIAO_QUICK_KEY", "off")
	if got := quickGuide(); got != "" {
		t.Fatalf("key off: %q", got)
	}
	t.Setenv("QIAO_QUICK_KEY", "")
	if got := quickGuide(); got != "右侧 ⌥ Option" {
		t.Fatalf("first time: %q", got)
	}
	if got := quickGuide(); got != "" {
		t.Fatalf("again: %q", got)
	}
	for in, want := range map[string]string{"Option+Space": "⌥ Space", "Ctrl+Shift+K": "⌃ ⇧ K", "Fn": "Fn"} {
		k, ok := parseQuickKey(in)
		if got := quickKeyLabel(k); !ok || got != want {
			t.Fatalf("%s: %q", in, got)
		}
	}
}

func TestQuickFillText(t *testing.T) {
	if got := quickFillText(" 打开微信\n 发一句 "); got != "打开微信 发一句" {
		t.Fatalf("%q", got)
	}
	if n := len([]rune(quickFillText(strings.Repeat("字", quickMaxText+5)))); n != quickMaxText {
		t.Fatalf("%d", n)
	}
}

// A hold let go and the key again within quickDoubleTap: hands-free from that
// press; a second press of the same gesture (a double tap) does not end it, a
// later one does. Past the time, or with the box closed: a plain press.
func TestQuickHoldThenPressListensOn(t *testing.T) {
	hub := newQuickHub()
	events, cancel := hub.subscribe()
	defer cancel()
	now := time.Unix(3000, 0)
	q := &quickPanel{hub: hub, clock: func() time.Time { return now }}
	q.state.Store(quickResult)
	press := func(after time.Duration) bool {
		now = now.Add(after)
		q.opMu.Lock()
		defer q.opMu.Unlock()
		ended, second := q.pressLocked(now)
		if second {
			t.Fatal("no second tap here")
		}
		return ended
	}
	q.soloRelease()
	nextKind(t, events, "release")
	if !press(quickDoubleTap) {
		t.Fatal("the press is taken by the listening")
	}
	nextKind(t, events, "talk")
	if !press(250*time.Millisecond) || !q.talking() {
		t.Fatal("the rest of a double tap: listening goes on")
	}
	if !press(2*time.Second) || q.talking() {
		t.Fatal("a later press ends it")
	}
	nextKind(t, events, "talk-end")
	q.soloRelease()
	nextKind(t, events, "release")
	if press(quickDoubleTap + time.Millisecond) {
		t.Fatal("too late: a plain press")
	}
	q.soloRelease()
	q.state.Store(quickClosed)
	if press(100 * time.Millisecond) {
		t.Fatal("the box closed: a plain press")
	}
}

func TestQuickSoloOpensTheMicrophoneAtThePress(t *testing.T) {
	// Not once it is a hold (half a second later: the first words would be lost); a press that is no hold throws it away.
	hub := newQuickHub()
	events, cancel := hub.subscribe()
	defer cancel()
	allowed := true
	q := &quickPanel{hub: hub, micEarly: func() bool { return allowed }}
	at := time.Now()
	if q.soloDown(at) {
		t.Fatal("taken")
	}
	if e := <-events; e.Kind != "listen" || e.At != at.UnixMilli() {
		t.Fatalf("got %+v", e)
	}
	q.soloNothing()
	nextKind(t, events, "unlisten")
	// Not allowed yet (it would ask), or a Bluetooth one: once it is a hold, as before.
	allowed = false
	q.soloDown(time.Now())
	q.soloNothing()
	nextKind(t, events, "unlisten")
	allowed = true
	// A press that ends hands-free listening opens nothing.
	q.opMu.Lock()
	q.talkOnLocked()
	q.opMu.Unlock()
	if !q.soloDown(time.Now()) {
		t.Fatal("ends the listening")
	}
	nextKind(t, events, "talk-end")
	select {
	case e := <-events:
		t.Fatalf("then %+v", e)
	default:
	}
}

func TestQuickSoloSaysNothingAtOnceWhileTheKeyStaysDown(t *testing.T) {
	// A letter, a click, another modifier with it, or the key no longer watched: said within a watch, not when the key
	// comes up (the microphone is open meanwhile), and once.
	for name, spoil := range map[string]func(*soloRig){
		"a key or a click": func(r *soloRig) { r.keys++ },
		"a modifier":       func(r *soloRig) { r.s.other() },
		"stopped":          func(r *soloRig) { r.s.stop() },
	} {
		r := newSoloRig()
		r.s.key(true, false)
		r.wait(100 * time.Millisecond)
		spoil(r)
		r.wait(quickSoloWatchEvery)
		if got := r.panel.got(); len(got) != 2 || got[1] != "nothing" {
			t.Fatalf("%s: %v", name, got)
		}
		r.wait(2 * time.Second)
		r.s.key(false, false)
		r.wait(time.Second)
		sameCalls(t, r.panel.got(), "down", "nothing")
	}
}
