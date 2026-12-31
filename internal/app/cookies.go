package app

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// webKitBundleIDs are the bundle ids WKWebView files this app's cookies
// under: the release and dev builds (build/darwin/Info*.plist). An unbundled
// binary (go run) is filed under its executable name instead. A test build
// (flavor.go) clears only its own jar: the release app may be running.
var webKitBundleIDs = flavorWebKitBundleIDs(Flavor)

func flavorWebKitBundleIDs(f string) []string {
	if flavorIsTest(f) {
		return []string{flavorBundleID(f)}
	}
	return []string{"app.qiao.community", "app.qiao.community.dev"}
}

func webviewUserDataPath() string {
	return userDataDir("webview")
}

// purgeStartupCookies drops the WebView's cookies before the window opens.
// dsh names its sign-in cookie after host:port and Qiao starts it on a new
// port each time (--port 0), while browsers keep cookies per host, not per
// port: left alone, one cookie per launch piles up on 127.0.0.1 until the
// Cookie header passes Node's 16 KB limit and every request gets 431.
// The page signs in again from the launch URL's token, so nothing is lost.
func purgeStartupCookies() {
	purgeWebViewCookies(webviewUserDataPath())
	if home, err := os.UserHomeDir(); err == nil {
		ids := webKitBundleIDs
		if exe, err := os.Executable(); err == nil {
			ids = append(ids[:len(ids):len(ids)], filepath.Base(exe))
		}
		for _, path := range webKitCookieJars(home, ids) {
			_ = os.Remove(path)
		}
	}
}

// webKitCookieJars are the files WKWebView keeps an app's cookies in on
// macOS: <id>.binarycookies under ~/Library/HTTPStorages (macOS 11 and
// later) or ~/Library/Cookies (earlier). Elsewhere the paths do not exist.
func webKitCookieJars(home string, ids []string) []string {
	var out []string
	for _, id := range ids {
		if id == "" {
			continue
		}
		out = append(out,
			filepath.Join(home, "Library", "HTTPStorages", id+".binarycookies"),
			filepath.Join(home, "Library", "Cookies", id+".binarycookies"),
		)
	}
	return out
}

// purgeWebViewCookies removes WebView2's cookie stores (Windows) under roots.
func purgeWebViewCookies(roots ...string) {
	for _, root := range roots {
		root = filepath.Clean(strings.TrimSpace(root))
		if root == "" || root == "." {
			continue
		}
		_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			base := d.Name()
			if base == "Cookies" || strings.HasPrefix(base, "Cookies-") {
				_ = os.Remove(path)
			}
			return nil
		})
	}
}
