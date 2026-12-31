package app

import (
	"bytes"
	"context"
	"encoding/binary"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// sizeof(TASKDIALOGCONFIG) with commctrl.h's 1-byte packing: 160 on 64-bit,
// 96 on 32-bit Windows.
func TestEncodeTaskDialogLayoutSize(t *testing.T) {
	for ptr, want := range map[int]int{8: 160, 4: 96} {
		b := encodeTaskDialogLayout(ptr, taskDialogLayout{})
		if len(b) != want {
			t.Fatalf("ptr %d: %d bytes, want %d", ptr, len(b), want)
		}
		if got := binary.LittleEndian.Uint32(b); int(got) != want {
			t.Fatalf("ptr %d: cbSize %d, want %d", ptr, got, want)
		}
	}
}

func TestEncodeTaskDialogLayoutFields(t *testing.T) {
	c := taskDialogLayout{
		instance:        0x1111,
		flags:           0x0c08,
		title:           0x2222,
		mainIcon:        0xFFFF,
		mainInstruction: 0x3333,
		content:         0x4444,
		buttonCount:     2,
		buttons:         0x5555,
		defaultButton:   100,
		callback:        0x6666,
	}
	b := encodeTaskDialogLayout(8, c)
	u64 := func(off int) uint64 { return binary.LittleEndian.Uint64(b[off:]) }
	u32 := func(off int) uint32 { return binary.LittleEndian.Uint32(b[off:]) }
	// Offsets of the x64 packed struct.
	checks := []struct {
		name string
		got  uint64
		want uint64
	}{
		{"hwndParent", u64(4), 0},
		{"hInstance", u64(12), c.instance},
		{"dwFlags", uint64(u32(20)), uint64(c.flags)},
		{"dwCommonButtons", uint64(u32(24)), 0},
		{"pszWindowTitle", u64(28), c.title},
		{"pszMainIcon", u64(36), c.mainIcon},
		{"pszMainInstruction", u64(44), c.mainInstruction},
		{"pszContent", u64(52), c.content},
		{"cButtons", uint64(u32(60)), 2},
		{"pButtons", u64(64), c.buttons},
		{"nDefaultButton", uint64(u32(72)), 100},
		{"pfCallback", u64(140), c.callback},
		{"lpCallbackData", u64(148), 0},
		{"cxWidth", uint64(u32(156)), 0},
	}
	for _, k := range checks {
		if k.got != k.want {
			t.Errorf("%s = %#x, want %#x", k.name, k.got, k.want)
		}
	}
}

func TestEncodeTaskDialogButtons(t *testing.T) {
	b := encodeTaskDialogButtons(8, []int32{100, 2}, []uint64{0xAA, 0xBB})
	if len(b) != 24 {
		t.Fatalf("x64: %d bytes, want 24", len(b))
	}
	if binary.LittleEndian.Uint32(b[12:]) != 2 || binary.LittleEndian.Uint64(b[16:]) != 0xBB {
		t.Fatalf("second button misplaced: % x", b)
	}
	if b := encodeTaskDialogButtons(4, []int32{100, 2}, []uint64{0xAA, 0xBB}); len(b) != 16 {
		t.Fatalf("x86: %d bytes, want 16", len(b))
	}
}

func fakeSetup(n int) []byte {
	return append([]byte("MZ"), bytes.Repeat([]byte{0}, n-2)...)
}

func TestCheckWebView2Setup(t *testing.T) {
	if err := checkWebView2Setup(fakeSetup(2 << 20)); err != nil {
		t.Fatalf("a 2 MB exe: %v", err)
	}
	for name, b := range map[string][]byte{
		"html page": append([]byte("<html>"), bytes.Repeat([]byte{' '}, 1<<20)...),
		"too small": fakeSetup(1 << 10),
		"too large": fakeSetup(webView2SetupMaxSize + 1),
	} {
		if checkWebView2Setup(b) == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

func TestDownloadWebView2Setup(t *testing.T) {
	setup := fakeSetup(1 << 20)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/setup.exe":
			w.Write(setup)
		case "/portal":
			w.Write([]byte("<html>sign in to the Wi-Fi</html>"))
		case "/gone":
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	plain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(setup)
	}))
	defer plain.Close()
	redirect := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, plain.URL+"/setup.exe", http.StatusMovedPermanently)
	}))
	defer redirect.Close()
	client := srv.Client()
	ctx := context.Background()
	dir := t.TempDir()

	dest := filepath.Join(dir, webView2SetupName)
	if err := downloadWebView2Setup(ctx, client, srv.URL+"/setup.exe", dest); err != nil {
		t.Fatalf("download: %v", err)
	}
	if got, _ := os.ReadFile(dest); !bytes.Equal(got, setup) {
		t.Fatalf("saved %d bytes, want %d", len(got), len(setup))
	}
	for name, url := range map[string]string{
		"captive portal":   srv.URL + "/portal",
		"404":              srv.URL + "/gone",
		"plain http":       plain.URL + "/setup.exe",
		"redirect to http": redirect.URL + "/x",
	} {
		d := filepath.Join(dir, strings.ReplaceAll(name, " ", "-"))
		if err := downloadWebView2Setup(ctx, client, url, d); err == nil {
			t.Errorf("%s: no error", name)
		}
		if _, err := os.Stat(d); err == nil {
			t.Errorf("%s: a file was written", name)
		}
	}
	if !strings.HasPrefix(webView2SetupURL, "https://") {
		t.Fatalf("setup URL is not https: %s", webView2SetupURL)
	}
}

func TestWebView2TextsComplete(t *testing.T) {
	for lang, ui := range map[string]uiText{"zh": uiZH, "en": uiEN} {
		v := reflect.ValueOf(ui)
		for i := 0; i < v.NumField(); i++ {
			f := v.Type().Field(i)
			if strings.HasPrefix(f.Name, "WebView2") && v.Field(i).String() == "" {
				t.Errorf("%s: %s is empty", lang, f.Name)
			}
		}
	}
	// The waiting box names the file the browser saves; the no-browser text
	// takes the address once.
	for _, ui := range []uiText{uiZH, uiEN} {
		if strings.Count(ui.WebView2OpenFailed, "%s") != 1 || strings.Count(ui.WebView2OpenFailed, "%") != 1 {
			t.Errorf("open-failed text needs exactly one %%s: %q", ui.WebView2OpenFailed)
		}
		if !strings.Contains(ui.WebView2WaitBody, webView2SetupName) {
			t.Errorf("wait text does not name %s: %q", webView2SetupName, ui.WebView2WaitBody)
		}
	}
}
