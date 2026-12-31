package app

import (
	"reflect"
	"sync"
	"testing"
	"time"
)

type screenRig struct {
	mu     sync.Mutex
	frames []quickAudioFrame
	reads  int
	hold   chan struct{} // not nil: a read waits for it
}

func (r *screenRig) screen() *quickScreen {
	return &quickScreen{
		read: func() []string {
			r.mu.Lock()
			r.reads++
			hold := r.hold
			r.mu.Unlock()
			if hold != nil {
				<-hold
			}
			return []string{"青禾读书会"}
		},
		send: func(f quickAudioFrame) bool {
			r.mu.Lock()
			defer r.mu.Unlock()
			r.frames = append(r.frames, f)
			return true
		},
	}
}

func (r *screenRig) got() (reads int, ops []string, last []string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, f := range r.frames {
		ops, last = append(ops, f.Op), f.Words
	}
	return r.reads, ops, last
}

func TestQuickScreenReadOnceAPress(t *testing.T) {
	r := &screenRig{}
	s := r.screen()
	s.event(quickEvent{Kind: "listen"})
	time.Sleep(quickScreenDelay + 80*time.Millisecond)
	s.event(quickEvent{Kind: "press"}) // the same press, a hold now
	time.Sleep(50 * time.Millisecond)
	n, ops, last := r.got()
	if n != 1 || !reflect.DeepEqual(ops, []string{"reading", "screen"}) || len(last) != 1 {
		t.Fatalf("%d %v %v", n, ops, last)
	}
}

func TestQuickScreenAPressThatIsNoHoldReadsNothing(t *testing.T) {
	r := &screenRig{}
	s := r.screen()
	s.event(quickEvent{Kind: "listen"})
	time.Sleep(40 * time.Millisecond) // ⌥ and a letter
	s.event(quickEvent{Kind: "unlisten"})
	time.Sleep(quickScreenDelay + 50*time.Millisecond)
	if n, ops, _ := r.got(); n != 0 || len(ops) != 0 {
		t.Fatalf("%d %v", n, ops)
	}
	// Being read as it comes to nothing: what was read is not handed over.
	r.hold = make(chan struct{})
	s.event(quickEvent{Kind: "listen"})
	time.Sleep(quickScreenDelay + 50*time.Millisecond)
	s.event(quickEvent{Kind: "tap"})
	close(r.hold)
	time.Sleep(50 * time.Millisecond)
	if n, ops, last := r.got(); n != 1 || len(ops) != 2 || len(last) != 0 {
		t.Fatalf("%d %v %v", n, ops, last)
	}
}

func TestQuickScreenReadAgainWhileListeningHandsFree(t *testing.T) {
	r := &screenRig{}
	s := r.screen()
	s.event(quickEvent{Kind: "status", Phase: "done"}) // not listening: nothing
	s.talking(true)
	time.Sleep(50 * time.Millisecond)
	s.event(quickEvent{Kind: "status", Phase: "done"})
	time.Sleep(quickScreenSettle + 80*time.Millisecond)
	if n, _, _ := r.got(); n != 2 {
		t.Fatalf("%d reads", n)
	}
	s.event(quickEvent{Kind: "talk-end"})
	s.event(quickEvent{Kind: "status", Phase: "done"})
	time.Sleep(quickScreenSettle + 80*time.Millisecond)
	if n, _, _ := r.got(); n != 2 {
		t.Fatalf("%d reads", n)
	}
	// The plugin is not there: the screen is not read.
	s.send = func(quickAudioFrame) bool { return false }
	s.talking(true)
	time.Sleep(50 * time.Millisecond)
	if n, _, _ := r.got(); n != 2 {
		t.Fatalf("%d reads", n)
	}
	var off *quickScreen
	off.event(quickEvent{Kind: "listen"})
	off.talking(true)
}

func TestQuickScreenSwitch(t *testing.T) {
	for _, c := range []struct {
		v    string
		dev  bool
		want bool
	}{{"", false, false}, {"", true, true}, {"0", true, false}, {"1", false, true}} {
		if got := quickScreenOn(c.v, c.dev); got != c.want {
			t.Fatalf("%+v: %v", c, got)
		}
	}
}
