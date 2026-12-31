//go:build darwin

package app

import (
	"os"
	"testing"
	"time"
)

// By hand: QIAO_OCR_PNG=<a picture> go test -run ReadPNG -v
func TestQuickReadPNG(t *testing.T) {
	path := os.Getenv("QIAO_OCR_PNG")
	if path == "" {
		if got := quickReadPNG("/nowhere.png"); got != nil {
			t.Fatal(got)
		}
		t.Skip("QIAO_OCR_PNG not set")
	}
	at := time.Now()
	quickScreenWarmNow()
	t.Logf("warm: %d ms", time.Since(at).Milliseconds())
	for range 3 {
		at := time.Now()
		got := quickReadPNG(path)
		t.Logf("%d lines, %d ms: %q", len(got), time.Since(at).Milliseconds(), got)
	}
}
