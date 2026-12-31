package app

import (
	"os"
	"strings"
	"testing"
)

// Wails runs Options.JS on macOS only after WebViewDidFinishNavigation, so dsh's
// own whale shows until the page has fully loaded (slow loads, reloads). brandJS
// must also be a document-start script there (immersive_darwin.go loadHarness);
// Windows gets it from WebView2's Init script already.
func TestBrandJSIsDocumentStartOnMac(t *testing.T) {
	src, err := os.ReadFile("immersive_darwin.go")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(src), "[]string{brandJS, immersiveJS") {
		t.Fatal("loadHarness must register brandJS as a document-start script")
	}
	if !strings.Contains(brandJS, "if (window.__qiaoBrand) return;") {
		t.Fatal("brandJS must stay idempotent: Wails runs it again after the page loads")
	}
}
