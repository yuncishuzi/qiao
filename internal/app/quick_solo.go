package app

import (
	"sync"
	"time"
)

// One modifier on its own as the quick box's key (right Option, right
// Command, Fn): quick_darwin.go passes every modifier change here
// (quickSoloFeed), quickSolo turns them into the box's tap and hold.
//
// The rules: the key goes down and comes up within quickSoloTapMax with
// nothing else pressed in between: a tap. Still down after quickSoloHoldAfter
// with nothing else pressed: a hold (push-to-talk) until it comes up. Up in
// between: nothing (a modifier held a moment and let go, as one does). Any
// other key, mouse button or scroll while it is down (Option and a letter for
// a special character, Command and a click …), or another modifier down with
// it: that press is void — nothing happens, and a recording it started is
// thrown away. Nothing shows before the press is known to be one of ours, so
// the modifier keeps working as one.
//
// Other input is seen through the system's counts of key presses, clicks and
// scrolls (quickKeyDowns): the counts are open to every app, the input
// itself is not.

// quickSoloPanel is what a press of the key does (quickPanel; a fake in tests).
type quickSoloPanel interface {
	// soloDown: the key went down. True takes the press: it ended a
	// hands-free recording, nothing more comes of it.
	soloDown(at time.Time) bool
	soloHold(at time.Time) // held past quickSoloHoldAfter: listen
	soloRelease()          // up after a hold: send what was said
	soloTap(at time.Time)  // a tap
	soloVoid()             // a hold voided (other input, the key gone): throw the recording away
	soloNothing()          // the press came to nothing (voided before a hold, or up between a tap and a hold)
}

const (
	// quickSoloWatchEvery: how often a hold looks for other input.
	quickSoloWatchEvery = 40 * time.Millisecond
	// A modifier is held for many reasons: a hold of it alone listens only
	// after quickSoloHoldAfter (longer than a shortcut's quickHoldAfter), and
	// a tap is up within quickSoloTapMax.
	quickSoloHoldAfter = 500 * time.Millisecond
	quickSoloTapMax    = 300 * time.Millisecond
)

type quickSolo struct {
	panel    quickSoloPanel
	now      func() time.Time
	after    func(time.Duration, func()) // runs f after d (on its own goroutine)
	keyDowns func() int64
	// isDown reads the key's real state (nil: not read): a hold whose key is
	// up without its change coming (the change lost, secure input) is void.
	isDown func() bool

	mu      sync.Mutex
	down    bool
	downAt  time.Time
	keys0   int64     // the key-press count when it went down
	spoiled bool      // another key came with it: this press is void
	held    bool      // a hold started (and was not voided)
	taken   bool      // the press is done with: soloDown took it, or it came with another modifier
	gen     int       // each change of the key; the timers of an older one do nothing
	upAt    time.Time // during a hold: when the key first read up with no key-up come (zero: it reads down)
}

func newQuickSolo(panel quickSoloPanel, keyDowns func() int64, isDown func() bool) *quickSolo {
	return &quickSolo{panel: panel, now: time.Now, keyDowns: keyDowns, isDown: isDown, after: func(d time.Duration, f func()) { time.AfterFunc(d, f) }}
}

// stop: the key is no longer watched (changed, paused): a hold going on is
// void (its key-up will not come here any more), a press not one yet nothing.
func (s *quickSolo) stop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.gen++
	pressed := s.down && !s.taken
	s.down = false
	if s.held {
		s.held = false
		s.panel.soloVoid()
	} else if pressed {
		s.nothing()
	}
}

// key: the solo key went down or up. others: another modifier is down too.
func (s *quickSolo) key(down, others bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if down == s.down {
		return
	}
	s.down = down
	s.gen++
	if down {
		s.downAt, s.keys0 = s.now(), s.keyDowns()
		s.spoiled, s.held, s.taken, s.upAt = others, false, false, time.Time{}
		if s.spoiled {
			s.taken = true // never the box's: its key-up is nothing to it either
			return
		}
		if s.panel.soloDown(s.downAt) {
			s.taken = true
			return
		}
		g := s.gen
		s.after(quickSoloHoldAfter, func() { s.holdDue(g) })
		s.after(quickSoloWatchEvery, func() { s.early(g) })
		return
	}
	if s.taken {
		return
	}
	if s.keyDowns() != s.keys0 {
		s.spoiled = true
	}
	switch {
	case s.held && s.spoiled:
		s.held = false
		s.panel.soloVoid()
	case s.held:
		s.held = false
		s.panel.soloRelease()
	case !s.spoiled && s.now().Sub(s.downAt) <= quickSoloTapMax:
		s.panel.soloTap(s.downAt)
	default:
		s.panel.soloNothing()
	}
}

// other: another modifier changed while ours may be down.
func (s *quickSolo) other() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.down || s.taken {
		return
	}
	s.spoiled = true
	if s.held {
		s.held, s.taken = false, true
		s.panel.soloVoid()
		return
	}
	s.nothing()
}

// nothing: the press is no hold and no tap, said at once (not only when the
// key comes up): the microphone it opened closes.
func (s *quickSolo) nothing() {
	s.spoiled, s.taken = true, true
	s.panel.soloNothing()
}

// early: until it is a hold, another key, a click or a scroll with it ends
// the press.
func (s *quickSolo) early(g int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if g != s.gen || !s.down || s.held || s.taken {
		return
	}
	if s.keyDowns() != s.keys0 {
		s.nothing()
		return
	}
	s.after(quickSoloWatchEvery, func() { s.early(g) })
}

func (s *quickSolo) holdDue(g int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if g != s.gen || !s.down || s.spoiled || s.taken {
		return
	}
	// Another key with it, or already up (its key-up on the way): no hold.
	if s.keyDowns() != s.keys0 || s.isDown != nil && !s.isDown() {
		s.nothing()
		return
	}
	s.held = true
	s.panel.soloHold(s.downAt)
	s.after(quickSoloWatchEvery, func() { s.watch(g) })
}

// watch: while held, another key voids the recording at once (not only when
// the key comes up); held too long, it ends as if let go. The key reading up
// with no key-up come: the key-up may be on its way (the keyboard's state
// moves first), so it gets quickReleaseFirst; still up and no key-up by then,
// it was lost, and the recording is void.
func (s *quickSolo) watch(g int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if g != s.gen || !s.held {
		return
	}
	if s.keyDowns() != s.keys0 {
		s.spoiled, s.held, s.taken = true, false, true
		s.panel.soloVoid()
		return
	}
	if s.isDown != nil && !s.isDown() {
		if s.upAt.IsZero() {
			s.upAt = s.now()
		} else if s.now().Sub(s.upAt) >= quickReleaseFirst {
			s.spoiled, s.held, s.taken = true, false, true
			s.panel.soloVoid()
			return
		}
	} else {
		s.upAt = time.Time{}
	}
	if s.now().Sub(s.downAt) > quickHoldMax {
		s.held, s.taken = false, true
		s.panel.soloRelease()
		return
	}
	s.after(quickSoloWatchEvery, func() { s.watch(g) })
}

// quickSoloSpec is how a modifier change names the solo key.
type quickSoloSpec struct {
	codes   []int  // its key codes
	downBit uint64 // the bit that is set while it is down
	ownBit  uint64 // its own bit among the modifier bits (others are other modifiers)
	pairBit uint64 // the same modifier on the other side, down (another modifier)
}

// Modifier bits (NSEventModifierFlags) and the device bits for left and right.
const (
	quickFlagShift   = 1 << 17
	quickFlagControl = 1 << 18
	quickFlagOption  = 1 << 19
	quickFlagCommand = 1 << 20
	quickFlagFn      = 1 << 23
	quickFlagsAny    = quickFlagShift | quickFlagControl | quickFlagOption | quickFlagCommand | quickFlagFn
	quickDevLeftCmd  = 0x08
	quickDevRightCmd = 0x10
	quickDevLeftAlt  = 0x20
	quickDevRightAlt = 0x40
)

func quickSoloSpecOf(name string) (quickSoloSpec, bool) {
	switch name {
	case quickSoloRightOption:
		return quickSoloSpec{codes: []int{61}, downBit: quickDevRightAlt, ownBit: quickFlagOption, pairBit: quickDevLeftAlt}, true
	case quickSoloRightCommand:
		return quickSoloSpec{codes: []int{54}, downBit: quickDevRightCmd, ownBit: quickFlagCommand, pairBit: quickDevLeftCmd}, true
	case quickSoloFn:
		return quickSoloSpec{codes: []int{63, 179}, downBit: quickFlagFn, ownBit: quickFlagFn}, true
	}
	return quickSoloSpec{}, false
}

// read: a modifier change (its key code, the flags after it): whether it is
// ours, ours is down, and another modifier is down.
func (s quickSoloSpec) read(code int, flags uint64) (ours, down, others bool) {
	for _, c := range s.codes {
		if c == code {
			ours = true
		}
	}
	return ours, flags&s.downBit != 0, flags&quickFlagsAny&^s.ownBit != 0 || flags&s.pairBit != 0
}

// The solo key being watched: its spec and machine; changes come in order
// through one goroutine (the monitor runs on the main thread and must not
// wait for the box).
var quickSoloOn struct {
	mu   sync.Mutex
	spec quickSoloSpec
	m    *quickSolo
	ch   chan quickSoloChange
}

type quickSoloChange struct {
	code  int
	flags uint64
}

// useQuickSolo starts following a solo key (nil m: none).
func useQuickSolo(spec quickSoloSpec, m *quickSolo) {
	quickSoloOn.mu.Lock()
	defer quickSoloOn.mu.Unlock()
	if quickSoloOn.ch == nil {
		quickSoloOn.ch = make(chan quickSoloChange, 64)
		go func(ch chan quickSoloChange) {
			for c := range ch {
				quickSoloOn.mu.Lock()
				spec, m := quickSoloOn.spec, quickSoloOn.m
				quickSoloOn.mu.Unlock()
				if m == nil {
					continue
				}
				if ours, down, others := spec.read(c.code, c.flags); ours {
					m.key(down, others)
				} else {
					m.other()
				}
			}
		}(quickSoloOn.ch)
	}
	if old := quickSoloOn.m; old != nil && old != m {
		go old.stop() // a hold of the old key would never see its key-up
	}
	quickSoloOn.spec, quickSoloOn.m = spec, m
}

// quickSoloFeed takes one modifier change from the monitor. Never waits.
func quickSoloFeed(code int, flags uint64) {
	quickSoloOn.mu.Lock()
	ch, on := quickSoloOn.ch, quickSoloOn.m != nil
	quickSoloOn.mu.Unlock()
	if !on {
		return
	}
	select {
	case ch <- quickSoloChange{code, flags}:
	default:
	}
}
