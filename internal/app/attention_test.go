package app

import "testing"

func TestParseAttentionMessage(t *testing.T) {
	cases := []struct {
		message string
		n       int
		ok      bool
	}{
		{"qiao:attention:3", 3, true},
		{"qiao:attention:0", 0, true},
		{"qiao:attention:-1", -1, true},
		{"qiao:attention:x", -1, true},
		{"qiao:attention:", -1, true},
		{"qiao:notify:{}", 0, false},
	}
	for _, c := range cases {
		n, ok := parseAttentionMessage(c.message)
		if n != c.n || ok != c.ok {
			t.Errorf("parseAttentionMessage(%q) = %d, %v; want %d, %v", c.message, n, ok, c.n, c.ok)
		}
	}
}

func TestAttentionBadge(t *testing.T) {
	for n, want := range map[int]string{0: "", -2: "", 1: "1", 99: "99", 100: "99+"} {
		if got := attentionBadge(n); got != want {
			t.Errorf("attentionBadge(%d) = %q, want %q", n, got, want)
		}
	}
}

// More waiting than before asks for the user; nothing left stops it; fewer
// but not none, or the same again, does neither.
func TestAttentionSteps(t *testing.T) {
	a := &attention{}
	want := []struct {
		n    int
		step attentionStep
	}{
		{1, attentionStep{badge: "1", start: true}},
		{1, attentionStep{badge: "1"}},
		{3, attentionStep{badge: "3", start: true}},
		{2, attentionStep{badge: "2"}},
		{0, attentionStep{stop: true}},
		{0, attentionStep{}},
		{2, attentionStep{badge: "2", start: true}},
	}
	for i, w := range want {
		if got := a.next(w.n); got != w.step {
			t.Errorf("step %d (n=%d) = %+v, want %+v", i, w.n, got, w.step)
		}
	}
}
