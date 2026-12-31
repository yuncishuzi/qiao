//go:build !windows

package app

// Only Windows windows need the WebView2 Runtime (webview2.go).
func ensureWebView2() (ok, prompted bool) { return true, false }
