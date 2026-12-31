//go:build !darwin

package app

// installHostPaths is darwin-only; WebView2 does not report the paths of
// dropped files to the page, so Windows keeps the browser behaviour.
func installHostPaths() {}
