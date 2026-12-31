package app

import (
	"log"
	"net/url"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Native messages (RawMessageHandler: sign-out, apply update, qiao:open:,
// clipboard, settings, …) come only from a window's own page, never from a
// frame inside it. Pages in frames are not ours to trust: a workbench's UI
// (some load without a trust click), OpenFilm Studio, previews. On macOS
// WKWebView gives every frame window.webkit.messageHandlers.external, sandboxed
// ones included, and Wails reports which frame posted (IsMainFrame). On
// Windows Wails listens to CoreWebView2.WebMessageReceived, which only the top
// document reaches (frames post to CoreWebView2Frame, which nobody hears), and
// leaves IsMainFrame unset; there the posting document must still be the top
// one (Origin is the sender's URL, TopOrigin the top document's), as lane.go's
// fromPage checks. Not covered: a same-origin, unsandboxed frame can call
// top.webkit and be credited to the main frame, so untrusted frames must stay
// sandboxed (no allow-same-origin) or on another origin.
func fromMainFrame(origin *application.OriginInfo, goos string) bool {
	if goos == "darwin" {
		return origin != nil && origin.IsMainFrame
	}
	if origin == nil || origin.TopOrigin == "" {
		return true
	}
	return sameOrigin(origin.Origin, origin.TopOrigin)
}

func sameOrigin(a, b string) bool {
	ua, errA := url.Parse(a)
	ub, errB := url.Parse(b)
	if errA != nil || errB != nil {
		return a == b
	}
	return ua.Scheme == ub.Scheme && ua.Host == ub.Host
}

var frameDrops struct {
	sync.Mutex
	n int
}

// logFrameDrop notes a refused frame message: only its kind (the part before
// the payload, e.g. "qiao:copy"), never the payload, and only the first few.
func logFrameDrop(message string, origin *application.OriginInfo) {
	frameDrops.Lock()
	frameDrops.n++
	n := frameDrops.n
	frameDrops.Unlock()
	if n > 20 {
		return
	}
	// "qiao:copy:<text>" → "qiao:copy"; anything shorter keeps only its first part
	// (the frame chose the rest).
	parts := strings.SplitN(message, ":", 3)
	kind := parts[0]
	if len(parts) == 3 {
		kind += ":" + parts[1]
	}
	if len(kind) > 40 {
		kind = kind[:40]
	}
	from := ""
	if origin != nil {
		from = origin.Origin
		if u, err := url.Parse(origin.Origin); err == nil && u.Scheme != "" && u.Host != "" {
			from = u.Scheme + "://" + u.Host
		}
		if len(from) > 60 {
			from = from[:60]
		}
	}
	log.Printf("native message from a frame refused: %q from %q", kind, from)
}
