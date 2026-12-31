package app

import (
	"log"
	"os"
	"strings"
	"sync"
	"time"
)

// The words on the screen, for the recognizer (user 12-22): while the user speaks to the box they mostly say what they
// see — a chat's name, a file, a button. As the key goes down the screen the pointer is on is captured and read here
// (Vision, on the Mac); the picture never leaves this process, only the words go to the plugin, which hands them to the
// speech recognizer with the sound (dsh-qiao-desktop lib/screen-words.js picks what goes). Kept in memory only, never
// logged. No screen recording permission: nothing is read, nothing is asked.

const (
	// quickScreenDelay: a press that is ⌥ and a letter shows itself by then; read still in time for the hold.
	quickScreenDelay = 120 * time.Millisecond
	// quickScreenSettle: listening hands-free, after a sentence or something done: what it changed is drawn by then.
	quickScreenSettle = 600 * time.Millisecond
	// quickScreenFresh: read for this press already (listen, then press or talk).
	quickScreenFresh = 2 * time.Second
	quickScreenLines = 3000
	// quickScreenWarmAfter: once Qiao's own start is over.
	quickScreenWarmAfter = 8 * time.Second
)

// quickScreenOn: QIAO_QUICK_SCREEN_WORDS=1 / 0, else dev builds only (release: once the privacy policy says so).
func quickScreenOn(v string, dev bool) bool {
	switch strings.TrimSpace(v) {
	case "0":
		return false
	case "1":
		return true
	}
	return dev
}

type quickScreen struct {
	read func() []string
	send func(quickAudioFrame) bool

	mu    sync.Mutex
	gen   int // a newer ask, or a press that came to nothing: an older one is dropped
	busy  bool
	again bool
	talk  bool
	asked time.Time
}

func newQuickScreen(send func(quickAudioFrame) bool) *quickScreen {
	if !quickScreenOn(os.Getenv("QIAO_QUICK_SCREEN_WORDS"), devPluginsDir() != "") {
		return nil
	}
	time.AfterFunc(quickScreenWarmAfter, quickScreenWarm)
	return &quickScreen{read: quickScreenText, send: send}
}

// event: what the box says to its page tells when to read (quickHub.publish). Never blocks.
func (s *quickScreen) event(e quickEvent) {
	if s == nil {
		return
	}
	switch e.Kind {
	case "listen":
		s.ask(quickScreenDelay, true)
	case "press":
		s.ask(0, false)
	case "unlisten", "void", "tap":
		s.drop()
	case "talk-end", "talk-drop", "hide":
		s.talking(false)
	case "status":
		if e.Phase == "talk-said" || e.Phase == "done" || e.Phase == "failed" {
			s.mu.Lock()
			on := s.talk
			s.mu.Unlock()
			if on {
				s.ask(quickScreenSettle, true)
			}
		}
	}
}

// talking: hands-free listening began or ended.
func (s *quickScreen) talking(on bool) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.talk = on
	s.mu.Unlock()
	if on {
		s.ask(0, false)
	}
}

func (s *quickScreen) drop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.gen++
	s.again = false
	s.asked = time.Time{}
}

// ask reads the screen d from now; anew false: not when it was asked for a moment ago.
func (s *quickScreen) ask(d time.Duration, anew bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !anew && time.Since(s.asked) < quickScreenFresh {
		return
	}
	s.asked = time.Now()
	s.gen++
	g := s.gen
	time.AfterFunc(d, func() { s.run(g) })
}

func (s *quickScreen) run(g int) {
	s.mu.Lock()
	if g != s.gen {
		s.mu.Unlock()
		return
	}
	if s.busy {
		s.again = true
		s.mu.Unlock()
		return
	}
	s.busy = true
	s.mu.Unlock()
	if s.send(quickAudioFrame{ID: "screen", Op: "reading"}) { // the plugin is there
		at := time.Now()
		words := s.read()
		s.mu.Lock()
		if g != s.gen && !s.again {
			words = nil // the press came to nothing
		}
		s.mu.Unlock()
		if len(words) > quickScreenLines {
			words = words[:quickScreenLines]
		}
		s.send(quickAudioFrame{ID: "screen", Op: "screen", Words: words})
		log.Printf("quick: screen: %d lines read in %d ms", len(words), time.Since(at).Milliseconds())
	}
	s.mu.Lock()
	s.busy = false
	more, g := s.again, s.gen
	s.again = false
	s.mu.Unlock()
	if more {
		s.run(g)
	}
}
