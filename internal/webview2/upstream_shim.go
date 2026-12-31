//go:build windows

package webview2

// Not from upstream: helpers the copied files expect from Wails'
// chromium.go, which is deliberately not copied (see NOTICE.md), and two
// handler names the pkg/webview2 copies use. boolToInt is
// upstream's own body. Chromium is only a name for the two copied files that
// mention it (ICoreWebView2_3.go, ICoreWebView2ContainsFullScreenElementChangedEventHandler.go);
// Qiao never makes one.

func boolToInt(input bool) int {
	if input {
		return 1
	}
	return 0
}

// The names the files copied from upstream's pkg/webview2
// (ICoreWebView2Environment10.go) give the completed handlers: pkg/edge,
// where the rest comes from, calls the same types by unexported names.
type (
	ICoreWebView2CreateCoreWebView2ControllerCompletedHandler            = iCoreWebView2CreateCoreWebView2ControllerCompletedHandler
	ICoreWebView2CreateCoreWebView2CompositionControllerCompletedHandler = iCoreWebView2CreateCoreWebView2CompositionControllerCompletedHandler
)

// Chromium stands in for upstream's wrapper type. Nothing constructs it.
type Chromium struct {
	webview *ICoreWebView2
}

func (e *Chromium) QueryInterface(_, _ uintptr) uintptr { return 0 }
func (e *Chromium) AddRef() uintptr                     { return 1 }
func (e *Chromium) Release() uintptr                    { return 1 }

func (e *Chromium) ContainsFullScreenElementChanged(*ICoreWebView2, *ICoreWebView2ContainsFullScreenElementChangedEventArgs) uintptr {
	return 0
}
