//go:build !darwin

package app

// quickSay: only macOS has a system voice wired up; WebView2 speaks in the page.
func quickSay(string) {}
