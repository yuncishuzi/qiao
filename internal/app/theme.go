package app

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

const (
	themeDarkEvent   = "qiao:theme-dark"
	themeLightEvent  = "qiao:theme-light"
	themeSystemEvent = "qiao:theme-system"
	themePrefEvent   = "qiao:theme-pref"
)

// themeWatchJS reports the harness theme to the shell as bare-name events. No
// host-side polling.
//
// It waits for ui-layout's theme presenter: root[data-ds-theme-source] (light,
// dark or system, the attribute dsh publishes for host shells) appears only
// once the theme is applied. Reading body[data-ds-dark-theme] alone would call
// the blank init page and dsh's boot card "light"; on macOS the shell then pins
// the window to Aqua, WKWebView's prefers-color-scheme follows the window, and
// a "system" preference resolves to light for good. For "system" it reports
// just that, and the shell follows the OS instead of the page.
//
// Emit goes through chrome.webview / webkit messageHandlers directly so it
// works before window._wails.invoke is wired on remote pages.
//
// Windows registers this as a WebView2 document-created script, which runs
// before the HTML is parsed: documentElement and body are both null, and
// MutationObserver.observe(null) throws and would kill the whole watcher.
// So every observe target is guarded and setup retries as the document
// becomes available.
var themeWatchJS = `(function(){
  if (window.__dshGoThemeWatch) return;
  window.__dshGoThemeWatch = true;
  function state(){
    var root = document.documentElement;
    var body = document.body;
    if (!root || !body) return null;
    var source = root.getAttribute("data-ds-theme-source");
    if (!source) return null;
    if (source === "system") return "system";
    return body.hasAttribute("data-ds-dark-theme") ? "dark" : "light";
  }
  function emit(theme){
    var msg = "wails:event:emit:qiao:theme-" + theme;
    try {
      if (window._wails && typeof window._wails.invoke === "function") {
        window._wails.invoke(msg);
        return;
      }
    } catch (e) {}
    try {
      if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
        window.chrome.webview.postMessage(msg);
        return;
      }
    } catch (e2) {}
    try { window.webkit.messageHandlers.external.postMessage(msg); } catch (e3) {}
  }
  var last;
  function report(){
    var theme = state();
    if (theme === null || theme === last) return;
    last = theme;
    emit(theme);
  }
  function bind(el, key, opts, fn){
    if (!el || el[key]) return false;
    el[key] = true;
    new MutationObserver(fn).observe(el, opts);
    return true;
  }
  function bindBody(){
    return bind(document.body, "__dshGoThemeObs", {attributes:true, attributeFilter:["data-ds-dark-theme"]}, report);
  }
  function bindSource(){
    return bind(document.documentElement, "__dshGoThemeSourceObs", {attributes:true, attributeFilter:["data-ds-theme-source"]}, report);
  }
  function start(){
    bind(document.documentElement, "__dshGoThemeObs", {childList:true, subtree:true}, function(){
      bindBody();
      report();
    });
    bindSource();
    bindBody();
    report();
    return !!document.body;
  }
  if (!start()) {
    document.addEventListener("readystatechange", start);
    document.addEventListener("DOMContentLoaded", start);
  }
})();`

var (
	themeListenerMu sync.Mutex
	themeListener   func(bool)
	themeTargetFn   func() *application.WebviewWindow
	themeEventsOnce sync.Once
)

func registerThemeEvents(app *application.App) {
	themeEventsOnce.Do(func() {
		app.Event.On(themeDarkEvent, func(*application.CustomEvent) {
			rememberHarnessTheme("dark")
			onThemeDetected(true)
		})
		app.Event.On(themeLightEvent, func(*application.CustomEvent) {
			rememberHarnessTheme("light")
			onThemeDetected(false)
		})
		// "system": follow the OS, not what the page resolved — on macOS the page
		// reads prefers-color-scheme from the window the shell pinned.
		app.Event.On(themeSystemEvent, func(*application.CustomEvent) {
			rememberHarnessTheme("system")
			onThemeDetected(systemDark())
		})
		app.Event.OnApplicationEvent(events.Common.ThemeChanged, func(*application.ApplicationEvent) {
			syncChromeFromSettings()
		})
	})
}

// harnessTheme is the theme the harness page last reported (light, dark or
// system), "" before it has. It is what the user picked in Settings right now,
// so the prep page (sign-out, switching workspace) prefers it over reading the
// settings file, which may not hold the choice yet or at all.
var (
	harnessThemeMu sync.Mutex
	harnessTheme   string
)

func rememberHarnessTheme(theme string) {
	harnessThemeMu.Lock()
	harnessTheme = theme
	harnessThemeMu.Unlock()
	// The next launch may start signed out, without a workspace to read from.
	storeShellPref("ui-theme", theme)
}

// prepThemePreference is what the prep page should use: the harness's last
// report, else the settings file's lock.
func prepThemePreference() string {
	harnessThemeMu.Lock()
	theme := harnessTheme
	harnessThemeMu.Unlock()
	if theme != "" {
		return theme
	}
	return lockedThemePreference()
}

func setThemeListener(fn func(bool)) {
	themeListenerMu.Lock()
	themeListener = fn
	themeListenerMu.Unlock()
}

func setThemeTarget(fn func() *application.WebviewWindow) {
	themeListenerMu.Lock()
	themeTargetFn = fn
	themeListenerMu.Unlock()
}

func themeTarget() *application.WebviewWindow {
	themeListenerMu.Lock()
	fn := themeTargetFn
	themeListenerMu.Unlock()
	if fn == nil {
		return nil
	}
	return fn()
}

func onThemeDetected(dark bool) {
	themeListenerMu.Lock()
	fn := themeListener
	themeListenerMu.Unlock()
	if fn != nil {
		fn(dark)
	}
}

var (
	themeMu    sync.Mutex
	themeDark  bool
	themeKnown bool
)

// settingsHome is the dsh home the shell reads its theme and language from:
// the signed-in workspace's, or before that the last one's, so the prep window
// matches the harness. "" after sign-out: the shell follows the OS.
func settingsHome() string {
	home := session.home()
	if home == "" {
		home = lastWorkspaceHome()
	}
	return home
}

// settingsYAMLPath is the settings document of dsh before 0.2.1. dsh 0.2.1
// imports it into the web profile's patch on first start and renames it to
// settings.yaml.imported; see profilePatchPath.
func settingsYAMLPath() string {
	home := settingsHome()
	if home == "" {
		return ""
	}
	return filepath.Join(home, "settings.yaml")
}

// profilePatchPath is where dsh 0.2.1+ keeps user settings: the web profile's
// patch layer, a YAML list of entries such as `- id: ui-theme` whose
// `config:` block holds `preference: light`.
func profilePatchPath() string {
	home := settingsHome()
	if home == "" {
		return ""
	}
	return filepath.Join(webProfileDir(home), "cordis.patch.yml")
}

// dshPreference reads <entry>.preference from the profile patch, falling back
// to the pre-0.2.1 settings.yaml, then to the shell's own copy
// (shellPrefsPath). A value found in the workspace is copied there.
func dshPreference(entry string) string {
	if pref := workspacePreference(entry); pref != "" {
		storeShellPref(entry, pref)
		return pref
	}
	return cachedShellPref(entry)
}

func workspacePreference(entry string) string {
	if path := profilePatchPath(); path != "" {
		if b, err := os.ReadFile(path); err == nil {
			if pref := parsePatchPreference(string(b), entry); pref != "" {
				return pref
			}
		}
	}
	if path := settingsYAMLPath(); path != "" {
		if b, err := os.ReadFile(path); err == nil {
			return parseYAMLPreference(string(b), entry)
		}
	}
	return ""
}

// The shell's own copy of the UI preferences it needs before dsh runs (theme,
// language), kept in Qiao's config dir. The settings live in each workspace's
// dsh home and the shell finds that home through account.json, which sign-out
// deletes: without this copy a restart on the sign-in page fell back to the OS
// theme and the default language.
var shellPrefsMu sync.Mutex

// shellPrefsFile overrides the location (tests point it at a temp dir).
var shellPrefsFile string

func shellPrefsPath() string {
	if shellPrefsFile != "" {
		return shellPrefsFile
	}
	return filepath.Join(roamingDir(), "shell-prefs.json")
}

func readShellPrefs() map[string]string {
	prefs := map[string]string{}
	if b, err := os.ReadFile(shellPrefsPath()); err == nil {
		_ = json.Unmarshal(b, &prefs)
	}
	return prefs
}

func cachedShellPref(entry string) string {
	shellPrefsMu.Lock()
	defer shellPrefsMu.Unlock()
	return readShellPrefs()[entry]
}

func storeShellPref(entry, value string) {
	if value == "" {
		return
	}
	shellPrefsMu.Lock()
	defer shellPrefsMu.Unlock()
	prefs := readShellPrefs()
	if prefs[entry] == value {
		return
	}
	prefs[entry] = value
	b, err := json.Marshal(prefs)
	if err == nil {
		err = os.MkdirAll(filepath.Dir(shellPrefsPath()), 0o755)
	}
	if err == nil {
		err = writeFileAtomic(shellPrefsPath(), string(b), 0o600)
	}
	if err != nil {
		log.Printf("shell prefs: %v", err)
	}
}

// clearShellPrefs removes entries from the shell's own prefs file.
func clearShellPrefs(entries ...string) {
	shellPrefsMu.Lock()
	defer shellPrefsMu.Unlock()
	prefs := readShellPrefs()
	changed := false
	for _, e := range entries {
		if _, ok := prefs[e]; ok {
			delete(prefs, e)
			changed = true
		}
	}
	if !changed {
		return
	}
	b, err := json.Marshal(prefs)
	if err == nil {
		err = writeFileAtomic(shellPrefsPath(), string(b), 0o600)
	}
	if err != nil {
		log.Printf("shell prefs: %v", err)
	}
}

// parsePatchPreference finds config.preference of the last top-level list item
// whose id is entry. Line-based like parseYAMLPreference: the file is written
// by dsh in block style; an inline `config: {preference: x}` is read too.
func parsePatchPreference(raw, entry string) string {
	found := ""
	var id, pref string
	inConfig := false
	childIndent := -1
	flush := func() {
		if id == entry && pref != "" {
			found = pref
		}
		id, pref, inConfig, childIndent = "", "", false, -1
	}
	unquote := func(v string) string { return strings.Trim(strings.TrimSpace(v), `"'`) }
	for _, line := range strings.Split(raw, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		indent := len(line) - len(strings.TrimLeft(line, " \t"))
		body := trimmed
		if indent == 0 {
			flush()
			if !strings.HasPrefix(trimmed, "- ") {
				continue
			}
			body = strings.TrimSpace(trimmed[2:])
			indent = 2
		}
		key, val, ok := strings.Cut(body, ":")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		if inConfig && indent > 2 {
			if childIndent < 0 {
				childIndent = indent
			}
			if indent == childIndent && key == "preference" {
				pref = unquote(val)
			}
			continue
		}
		inConfig = false
		switch key {
		case "id":
			id = unquote(val)
		case "config":
			v := strings.TrimSpace(val)
			if v == "" {
				inConfig, childIndent = true, -1
			} else if strings.HasPrefix(v, "{") {
				for _, part := range strings.Split(strings.Trim(v, "{}"), ",") {
					if k, pv, ok := strings.Cut(part, ":"); ok && strings.TrimSpace(k) == "preference" {
						pref = unquote(pv)
					}
				}
			}
		}
	}
	flush()
	return found
}

func parseYAMLPreference(raw, section string) string {
	in := false
	header := section + ":"
	for _, line := range strings.Split(raw, "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == header {
			in = true
			continue
		}
		if !in {
			continue
		}
		indented := strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t")
		if !indented && trimmed != "" && !strings.HasPrefix(trimmed, "#") {
			in = false
			continue
		}
		key, val, ok := strings.Cut(trimmed, ":")
		if !ok || strings.TrimSpace(key) != "preference" {
			continue
		}
		return strings.Trim(strings.TrimSpace(val), `"'`)
	}
	return ""
}

func parseUIThemePreference(raw string) string {
	return validTheme(parseYAMLPreference(raw, "ui-theme"))
}

func validTheme(pref string) string {
	switch pref {
	case "light", "dark", "system":
		return pref
	default:
		return ""
	}
}

// lockedThemePreference is the user's explicit ui-theme lock.
// Missing, empty, or "system" means follow the OS — not the last-seen chrome.
func lockedThemePreference() string {
	switch validTheme(dshPreference("ui-theme")) {
	case "dark":
		return "dark"
	case "light":
		return "light"
	default:
		return "system"
	}
}

func currentThemeDark() bool {
	switch lockedThemePreference() {
	case "dark":
		return true
	case "light":
		return false
	default:
		return systemDark()
	}
}

func syncChromeFromSettings() {
	dark := currentThemeDark()
	rememberTheme(dark)
	applyChrome(themeTarget(), dark)
}

func knownThemeDark() bool {
	themeMu.Lock()
	defer themeMu.Unlock()
	if themeKnown {
		return themeDark
	}
	switch lockedThemePreference() {
	case "dark":
		themeDark = true
	case "light":
		themeDark = false
	default:
		themeDark = systemDark()
	}
	themeKnown = true
	return themeDark
}

func rememberTheme(dark bool) {
	themeMu.Lock()
	themeDark = dark
	themeKnown = true
	themeMu.Unlock()
	syncQuickTheme(dark)
}

func themeBackground(dark bool) application.RGBA {
	if dark {
		return application.NewRGB(6, 7, 15)
	}
	return application.NewRGB(255, 255, 255)
}

func macChrome(dark bool) application.MacWindow {
	appearance := application.NSAppearanceNameAqua
	if dark {
		appearance = application.NSAppearanceNameDarkAqua
	}
	// Hidden title bar over an empty unified toolbar: content runs under the
	// traffic lights, and the toolbar makes AppKit inset them about where the
	// web UI keeps clear of them (see immersive.go).
	return application.MacWindow{
		TitleBar:   application.MacTitleBarHiddenInsetUnified,
		Appearance: appearance,
	}
}

func windowsTheme() application.Theme {
	switch lockedThemePreference() {
	case "dark":
		return application.Dark
	case "light":
		return application.Light
	default:
		return application.SystemDefault
	}
}

func windowsCaptionColors(dark bool) (caption, text uint32) {
	if dark {
		return 0x000F0706, 0x00EEEEEE
	}
	return 0x00FFFFFF, 0x00111111
}

func windowsBarTheme(dark bool) *application.WindowTheme {
	caption, text := windowsCaptionColors(dark)
	return &application.WindowTheme{
		TitleBarColour:  &caption,
		TitleTextColour: &text,
		BorderColour:    &caption,
	}
}

func windowsCustomTheme() application.ThemeSettings {
	return application.ThemeSettings{
		DarkModeActive:    windowsBarTheme(true),
		DarkModeInactive:  windowsBarTheme(true),
		LightModeActive:   windowsBarTheme(false),
		LightModeInactive: windowsBarTheme(false),
	}
}

func applyChrome(win *application.WebviewWindow, dark bool) {
	if win == nil {
		return
	}
	// Deferred until the WebView is ready and recovered; see
	// window_background.go for why the runtime colour waits for the WebView.
	setWindowBackground(win, chromeBackground(win, dark))
	// DWM title-bar attributes must be set on the UI thread; a direct call
	// from an event goroutine leaves the caption stuck on the OS theme.
	application.InvokeAsync(func() {
		applyNativeChrome(win, dark)
	})
}

// harnessInitHTML exists so Windows registers Options.JS as a WebView2 Init
// script. The shell then SetURL's the harness address (host-initiated), which
// keeps dsh's SameSite=Strict launch cookie working. Do not location.replace
// from this page — that is a cross-site hop and gets a 401.
const harnessInitHTML = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body></body></html>`
