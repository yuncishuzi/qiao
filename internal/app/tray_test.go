package app

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestTrayTemplateIconIsPNG(t *testing.T) {
	if !bytes.HasPrefix(trayTemplateIcon, []byte("\x89PNG\r\n\x1a\n")) {
		t.Fatal("tray template icon must be an embedded PNG")
	}
}

// The launch shows "restart to update" for a client downloaded earlier before
// app.Run: that must neither panic nor wait for a main loop that is not running
// yet (0.1.50 crashed there on every launch, 2026-11-16).
func TestTrayUpdateShowsBeforeRun(t *testing.T) {
	app := application.New(application.Options{Name: "tray-test"})
	item := setupTray(app, func() {}, func() {}, func() {})
	done := make(chan struct{})
	go func() {
		item.showAtLaunch("9.9.9")
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("showing the update before app.Run blocked")
	}
	if item.item.Hidden() || !strings.Contains(item.item.Label(), "9.9.9") {
		t.Fatalf("item = %q hidden=%v", item.item.Label(), item.item.Hidden())
	}
}
