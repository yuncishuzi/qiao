package app

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func resetThemeState(t *testing.T) {
	t.Helper()
	themeMu.Lock()
	themeKnown = false
	themeDark = false
	themeMu.Unlock()
	t.Cleanup(func() {
		themeMu.Lock()
		themeKnown = false
		themeDark = false
		themeMu.Unlock()
	})
}

// TestMain keeps every test's shell-prefs.json (theme.go) out of the real
// config dir: dshPreference copies whatever it reads there.
func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "qiao-shell-prefs-")
	if err != nil {
		panic(err)
	}
	shellPrefsFile = filepath.Join(dir, "shell-prefs.json")
	// Tests that want the startup pack turn it on with their own directories
	// (startuppack_test.go).
	startupPackEnabled = false
	// Discarded trees are deleted at once (install_discard.go), not after a
	// dsh start; tests that look wait with waitDiscards.
	releaseDiscards("tests")
	// The external browser's status file and the first-use check stay off the
	// machine's own Qiao folder and browser profiles (extbrowser.go).
	externalBrowserFile = filepath.Join(dir, "external-browser.json")
	browserProfileRoots = func() []string { return nil }
	root := isolateUserDirs()
	code := m.Run()
	_ = os.RemoveAll(dir)
	_ = os.RemoveAll(root)
	os.Exit(code)
}

// isolateShellPrefs gives one test a fresh shell-prefs.json.
func isolateShellPrefs(t *testing.T) {
	t.Helper()
	// Keep the machine's own account.json (Qiao's config dir) out of reach: a
	// signed-in Mac otherwise lends its real workspace settings to the test.
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_CONFIG_HOME", t.TempDir())
	old := shellPrefsFile
	shellPrefsFile = filepath.Join(t.TempDir(), "shell-prefs.json")
	t.Cleanup(func() { shellPrefsFile = old })
}

func writeThemePreference(t *testing.T, pref string) {
	t.Helper()
	isolateShellPrefs(t)
	home := t.TempDir()
	t.Setenv("DSH_HOME", home)
	if pref == "" {
		return
	}
	if err := os.WriteFile(settingsYAMLPath(), []byte("ui-theme:\n  preference: "+pref+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestParseUIThemePreference(t *testing.T) {
	raw := "ui-onboarding:\n  other: x\nui-theme:\n  preference: dark\n"
	if got := parseUIThemePreference(raw); got != "dark" {
		t.Fatalf("got %q", got)
	}
	if got := parseUIThemePreference("ui-theme:\n  preference: system\n"); got != "system" {
		t.Fatalf("got %q", got)
	}
	if got := parseUIThemePreference("other: 1\n"); got != "" {
		t.Fatalf("got %q", got)
	}
}

func TestLockedThemePreferenceDefaultsToSystem(t *testing.T) {
	writeThemePreference(t, "")
	if got := lockedThemePreference(); got != "system" {
		t.Fatalf("got %q", got)
	}
}

func TestLockedThemePreferenceReadsSettings(t *testing.T) {
	writeThemePreference(t, "dark")
	if got := lockedThemePreference(); got != "dark" {
		t.Fatalf("got %q", got)
	}
	writeThemePreference(t, "system")
	if got := lockedThemePreference(); got != "system" {
		t.Fatalf("got %q", got)
	}
}

func TestWindowsThemeFollowsLock(t *testing.T) {
	writeThemePreference(t, "light")
	if got := windowsTheme(); got != application.Light {
		t.Fatalf("locked light = %v", got)
	}
	writeThemePreference(t, "dark")
	if got := windowsTheme(); got != application.Dark {
		t.Fatalf("locked dark = %v", got)
	}
	writeThemePreference(t, "")
	if got := windowsTheme(); got != application.SystemDefault {
		t.Fatalf("unlocked = %v", got)
	}
}

func TestCurrentThemeDarkFollowsLock(t *testing.T) {
	writeThemePreference(t, "light")
	if currentThemeDark() {
		t.Fatal("locked light")
	}
	writeThemePreference(t, "dark")
	if !currentThemeDark() {
		t.Fatal("locked dark")
	}
	writeThemePreference(t, "system")
	if currentThemeDark() != systemDark() {
		t.Fatal("system should follow the OS")
	}
}

func TestKnownThemeFollowsLockOrSystem(t *testing.T) {
	resetThemeState(t)
	writeThemePreference(t, "light")
	if knownThemeDark() {
		t.Fatal("locked light should not be dark")
	}

	resetThemeState(t)
	writeThemePreference(t, "")
	if knownThemeDark() != systemDark() {
		t.Fatal("unlocked theme should follow the OS")
	}
}

func TestPrepPageShowsInitAndFollowsSystem(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "frontend", "index.html"))
	if err != nil {
		t.Fatal(err)
	}
	page := string(b)
	if !strings.Contains(page, `<div class="step" id="step"></div>`) {
		t.Fatal("prep page must start with the bar and an empty step line")
	}
	if !strings.Contains(page, "\u6b63\u5728\u51c6\u5907") || !strings.Contains(page, "\u6b63\u5728\u5b89\u88c5") {
		t.Fatal("prep page must show 正在准备, and the install percent under the progress bar")
	}
	if !strings.Contains(page, "\u6b63\u5728\u521d\u59cb\u5316") {
		t.Fatal("prep page must fall back to init copy when progress is unknown")
	}
	if !strings.Contains(page, `data-theme="system"`) {
		t.Fatal("prep page must default to system theme")
	}
	css, err := os.ReadFile(filepath.Join("..", "..", "frontend", "welcome.css"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(page, `href="/welcome.css"`) || !strings.Contains(string(css), "var(--qu-bg)") {
		t.Fatal("prep page must take its colors from the qiao-ui tokens")
	}
	if !strings.Contains(page, `href="/tokens.css"`) || strings.Index(page, `href="/tokens.css"`) > strings.Index(page, `href="/welcome.css"`) {
		t.Fatal("prep page must load qiao-ui tokens.css before welcome.css")
	}
	js, err := os.ReadFile(filepath.Join("..", "..", "frontend", "welcome.js"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(js), `matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncMode)`) || !strings.Contains(string(js), "dataset.quMode") {
		t.Fatal("prep page must follow OS colors until locked (data-theme=system -> data-qu-mode)")
	}
	mainGo, err := os.ReadFile(filepath.Join("..", "..", "main.go"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(mainGo), "//go:embed frontend/tokens.css") {
		t.Fatal("main.go must embed frontend/tokens.css (the welcome pages link it)")
	}
	if !strings.Contains(string(mainGo), "//go:embed frontend/qiao-ui.css") {
		t.Fatal("main.go must embed frontend/qiao-ui.css (the welcome pages use the qiao-ui components)")
	}
}

// The welcome, install and uninstall windows use qiao-ui's components in the
// default cocoa palette: tokens.css, then qiao-ui.css, then welcome.css (so
// the small windows' own layout rules win), and the native window colour is
// cocoa's --qu-bg, so nothing flashes another colour before the page paints.
func TestWelcomePagesUseQiaoUI(t *testing.T) {
	for _, name := range []string{"index.html", "install.html", "uninstall.html"} {
		b, err := os.ReadFile(filepath.Join("..", "..", "frontend", name))
		if err != nil {
			t.Fatal(err)
		}
		page := string(b)
		if !strings.Contains(page, `data-qu-palette="cocoa"`) {
			t.Errorf("%s must use the cocoa palette", name)
		}
		tok, ui, own := strings.Index(page, `href="/tokens.css"`), strings.Index(page, `href="/qiao-ui.css"`), strings.Index(page, `href="/welcome.css"`)
		if tok < 0 || ui < 0 || own < 0 || !(tok < ui && ui < own) {
			t.Errorf("%s must link tokens.css, qiao-ui.css, welcome.css in that order", name)
		}
		if !strings.Contains(page, `class="qu-btn"`) {
			t.Errorf("%s must use qiao-ui buttons", name)
		}
	}
	tokens, err := os.ReadFile(filepath.Join("..", "..", "frontend", "tokens.css"))
	if err != nil {
		t.Fatal(err)
	}
	css := string(tokens)
	bg := func(selector string) string {
		i := strings.Index(css, selector)
		if i < 0 {
			t.Fatalf("tokens.css has no %s block", selector)
		}
		j := strings.Index(css[i:], "--qu-bg:")
		if j < 0 {
			t.Fatalf("tokens.css %s has no --qu-bg", selector)
		}
		v := css[i+j+len("--qu-bg:"):]
		return strings.TrimSpace(v[:strings.Index(v, ";")])
	}
	hex := func(c application.RGBA) string { return fmt.Sprintf("#%02x%02x%02x", c.Red, c.Green, c.Blue) }
	if got, want := hex(welcomeBackground(false)), bg(`[data-qu-palette="cocoa"]:not([data-qu-mode="dark"])`); got != want {
		t.Errorf("light welcome background %s, cocoa --qu-bg %s", got, want)
	}
	if got, want := hex(welcomeBackground(true)), bg(`[data-qu-palette="cocoa"][data-qu-mode="dark"]`); got != want {
		t.Errorf("dark welcome background %s, cocoa --qu-bg %s", got, want)
	}
}

func TestThemeWatchJSSkipsNullBody(t *testing.T) {
	if !strings.Contains(themeWatchJS, `if (theme === null || theme === last) return`) {
		t.Fatal("must not emit before body exists")
	}
	if !strings.Contains(themeWatchJS, `chrome.webview.postMessage`) {
		t.Fatal("must emit via WebView2 postMessage on Windows")
	}
	if !strings.Contains(themeWatchJS, `webkit.messageHandlers.external.postMessage`) {
		t.Fatal("must emit via WKWebView messageHandlers on macOS")
	}
	if strings.Contains(themeWatchJS, `setInterval`) || strings.Contains(themeWatchJS, `setTimeout`) {
		t.Fatal("theme watch must be event-driven, not polled")
	}
	host, err := os.ReadFile("theme.go")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(host), "NewTicker") || strings.Contains(string(host), "time.Tick") {
		t.Fatal("host must not poll theme settings")
	}
}

// Windows runs Options.JS as a document-created script, before the HTML is
// parsed. observe(null) there throws and silently kills the watcher, so the
// title bar never hears about a theme change.
func TestThemeWatchJSSurvivesEmptyDocument(t *testing.T) {
	if strings.Contains(themeWatchJS, `.observe(document.documentElement`) {
		t.Fatal("must not observe documentElement unguarded; it is null in a document-created script")
	}
	if !strings.Contains(themeWatchJS, `if (!el || el[key]) return false`) {
		t.Fatal("observe targets must be nil-guarded")
	}
	for _, retry := range []string{"readystatechange", "DOMContentLoaded"} {
		if !strings.Contains(themeWatchJS, retry) {
			t.Fatalf("setup must retry on %s once the document exists", retry)
		}
	}
}

// The blank init page and dsh's boot card have a body without
// data-ds-dark-theme. Reporting that as light pinned the macOS window to Aqua,
// and a "system" preference then resolved light from the pinned window.
func TestThemeWatchJSWaitsForThemePresenter(t *testing.T) {
	for _, want := range []string{
		`root.getAttribute("data-ds-theme-source")`,
		`if (!source) return null`,
		`if (source === "system") return "system"`,
		`attributeFilter:["data-ds-theme-source"]`,
		`"wails:event:emit:qiao:theme-" + theme`,
	} {
		if !strings.Contains(themeWatchJS, want) {
			t.Fatalf("theme watch must contain %s", want)
		}
	}
	if themeSystemEvent != "qiao:theme-system" {
		t.Fatalf("themeSystemEvent = %q", themeSystemEvent)
	}
}

func TestHarnessInitHTMLHasNoRedirect(t *testing.T) {
	if strings.Contains(harnessInitHTML, "location.") {
		t.Fatal("init HTML must not navigate; the shell SetURL's the token URL")
	}
}

func TestParsePatchPreference(t *testing.T) {
	raw := "# Your patch layer\n- id: ui-theme\n  name: \"@deepseek-ai/dsh-client-ui-theme\"\n  config:\n    preference: light\n    fontSizes:\n      preference: big\n- id: locale\n  name: \"@deepseek-ai/dsh-client-locale\"\n  config:\n    preference: en\n"
	if got := parsePatchPreference(raw, "ui-theme"); got != "light" {
		t.Fatalf("ui-theme = %q", got)
	}
	if got := parsePatchPreference(raw, "locale"); got != "en" {
		t.Fatalf("locale = %q", got)
	}
	if got := parsePatchPreference("[]\n", "ui-theme"); got != "" {
		t.Fatalf("empty = %q", got)
	}
	if got := parsePatchPreference("- name: x\n  id: 'ui-theme'\n  config: {preference: dark}\n", "ui-theme"); got != "dark" {
		t.Fatalf("inline = %q", got)
	}
	// The last entry for an id wins.
	if got := parsePatchPreference("- id: ui-theme\n  config:\n    preference: dark\n- id: ui-theme\n  config:\n    preference: light\n", "ui-theme"); got != "light" {
		t.Fatalf("last = %q", got)
	}
}

func TestLockedThemePreferenceReadsProfilePatch(t *testing.T) {
	isolateShellPrefs(t)
	home := t.TempDir()
	t.Setenv("DSH_HOME", home)
	// dsh 0.2.1 renamed the old document; a stale one must not win over the patch.
	if err := os.WriteFile(filepath.Join(home, "settings.yaml"), []byte("ui-theme:\n  preference: dark\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := lockedThemePreference(); got != "dark" {
		t.Fatalf("legacy = %q", got)
	}
	if err := os.MkdirAll(webProfileDir(home), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(profilePatchPath(), []byte("- id: ui-theme\n  config:\n    preference: light\n- id: locale\n  config:\n    preference: en\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := lockedThemePreference(); got != "light" {
		t.Fatalf("patch = %q", got)
	}
	if got := readLocalePreference(); got != localeEN {
		t.Fatalf("locale = %q", got)
	}
}

// Sign-out deletes account.json, so a restart on the sign-in page has no
// workspace to read settings from: the shell's own copy keeps the theme.
func TestThemeSurvivesSignedOutRestart(t *testing.T) {
	isolateShellPrefs(t)
	t.Setenv("DSH_HOME", "")
	t.Cleanup(func() {
		harnessThemeMu.Lock()
		harnessTheme = ""
		harnessThemeMu.Unlock()
	})
	if got := lockedThemePreference(); got != "system" {
		t.Fatalf("nothing stored = %q", got)
	}
	rememberHarnessTheme("light")
	harnessThemeMu.Lock()
	harnessTheme = "" // a new process has not heard from the harness yet
	harnessThemeMu.Unlock()
	if got := lockedThemePreference(); got != "light" {
		t.Fatalf("after restart = %q, want light", got)
	}
	if got := prepThemePreference(); got != "light" {
		t.Fatalf("prep page = %q, want light", got)
	}

	// A value read from a workspace is copied too (language works the same way).
	home := t.TempDir()
	t.Setenv("DSH_HOME", home)
	if err := os.WriteFile(filepath.Join(home, "settings.yaml"), []byte("locale:\n  preference: en\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := readLocalePreference(); got != localeEN {
		t.Fatalf("locale = %q", got)
	}
	t.Setenv("DSH_HOME", "")
	if got := readLocalePreference(); got != localeEN {
		t.Fatalf("locale after sign-out = %q", got)
	}
}

// The login / install pages draw「Qiao」in their headlines with the same Exo 2
// outlines brandJS paints into dsh (welcome.css .qiao-word): one wordmark, so a
// change to it in brand.go must reach welcome.css too.
func TestWelcomeWordmarkMatchesBrand(t *testing.T) {
	start := strings.Index(brandJS, "var word = paint('")
	if start < 0 {
		t.Fatal("brandJS has no word wordmark")
	}
	svg := brandJS[start+len("var word = paint('"):]
	svg = svg[:strings.Index(svg, "');")]
	css, err := os.ReadFile(filepath.Join("..", "..", "frontend", "welcome.css"))
	if err != nil {
		t.Fatal(err)
	}
	// welcome.css carries it as a data URI, encoded like encodeURIComponent.
	enc := url.PathEscape(svg)
	for _, r := range []string{"+", "&", "=", ":", "@", "$", ",", ";"} {
		enc = strings.ReplaceAll(enc, r, url.QueryEscape(r))
	}
	enc = strings.ReplaceAll(enc, "%27", "'")
	if !strings.Contains(string(css), `.qiao-word`) || !strings.Contains(string(css), enc) {
		t.Fatal("frontend/welcome.css .qiao-word is not brand.go's Exo 2 wordmark; copy it over (encodeURIComponent of the svg)")
	}
}
