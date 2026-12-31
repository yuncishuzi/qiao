package app

import (
	"image/color"
	"testing"
)

func TestWinPointerImage(t *testing.T) {
	img := winPointerImage(2, -1)
	if img.Bounds().Dx() != 96 {
		t.Fatalf("size %v", img.Bounds())
	}
	// Inside the arrow, near its top-left: opaque and blue-ish.
	in := img.RGBAAt(48+4, 48+12)
	if in.A < 250 || in.B < in.R {
		t.Fatalf("arrow body %v", in)
	}
	// The tip is at the centre; far corners are clear.
	if img.RGBAAt(2, 2).A != 0 || img.RGBAAt(93, 93).A != 0 {
		t.Fatal("corners not clear")
	}
	// Premultiplied: no channel above alpha.
	for _, p := range []color.RGBA{in, img.RGBAAt(48, 48), img.RGBAAt(50, 60)} {
		if p.R > p.A || p.G > p.A || p.B > p.A {
			t.Fatalf("not premultiplied: %v", p)
		}
	}
	// A ripple draws around the tip, away from the arrow.
	if winPointerImage(2, 0.5).RGBAAt(48-20, 48).A == 0 {
		t.Fatal("no ripple")
	}
}

func TestWinTouchedByUser(t *testing.T) {
	if winTouchedByUser(0, 0, 0, false) || winTouchedByUser(900, 1000, 0, false) {
		t.Fatal("no touch or one before the agent started counts")
	}
	if winTouchedByUser(5200, 1000, 5000, false) {
		t.Fatal("the agent's own press counts as the user's")
	}
	if !winTouchedByUser(6000, 1000, 5000, false) {
		t.Fatal("a later press is the user's")
	}
	// A busy page handled the agent's press 3 s after it was sent: while the
	// press is on its way nothing counts, and once the page has handled it
	// (injected moves to then) the touch it noted is the agent's.
	if winTouchedByUser(8000, 1000, 5000, true) {
		t.Fatal("a touch while the agent's press is on its way counts as the user's")
	}
	if winTouchedByUser(8000, 1000, 8050, false) {
		t.Fatal("the agent's own late-handled press counts as the user's")
	}
}

func TestWinJoinOCRWords(t *testing.T) {
	// matchBox ignores spaces (normText); no space at a CJK boundary.
	cases := map[string][]string{
		"发布笔记":     {"发", "布", "笔", "记"},
		"Sign in":  {"Sign", "in"},
		"登录Qiao账号": {"登", "录", "Qiao", "账", "号"},
		"共12条":     {"共", "12", "条"},
		"价格：¥99":   {"价", "格", "：", "¥99"},
		"":         {" ", ""},
		"Hello,世界": {"Hello,", "世", "界"},
	}
	for want, words := range cases {
		if got := winJoinOCRWords(words); got != want {
			t.Errorf("%q = %q, want %q", words, got, want)
		}
	}
}
