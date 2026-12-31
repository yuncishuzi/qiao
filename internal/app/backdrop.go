package app

import (
	"fmt"
	"log"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Windows 11 backdrop for the main window: DWM paints acrylic (or Mica)
// behind a transparent WebView2, and dsh-qiao-brand turns the sidebar, the
// caption row and the gaps around the floating main panel into a translucent
// tint over it, like the macOS window over NSVisualEffectView. The main panel,
// dialogs and menus keep their own opaque fills.
//
// The page knows by html[data-qiao-backdrop] (acrylic or mica): the WebView2
// init script below sets it at document start, and the shell clears it
// whenever the effect is not on screen (transparency effects off in Windows
// settings), so the page then paints today's solid colours. No attribute means
// opaque, so a page the shell cannot reach stays as before.
//
// The acrylic costs GPU time in DWM and in WebView2's GPU process (a weak
// laptop measured ~10% for the latter), so the window falls back to the
// plain solid one whenever the effect is not worth it (backdropPageState):
// the window is inactive (as Windows' own Mica and Acrylic do), the machine
// runs on battery or battery saver, Windows' Transparency effects is off, or
// the user turned off 设置 → 通用 「透明效果」 (shell-prefs.json "win-backdrop").
//
// The switch never flashes. Going solid: the page first fades its tint to
// the opaque solid colour (html[data-qiao-solid], same colour as the solid
// layout), then drops data-qiao-backdrop, which changes nothing on screen;
// only after that (backdropSolidDelay) does the shell set
// DWMWA_SYSTEMBACKDROP_TYPE to none behind the opaque page. Going back: the
// shell turns the acrylic on first, behind the still-opaque page, and the
// page fades its tint back. While the acrylic is on, the shell keeps the
// non-client area drawn active (backdropWndProc, backdrop_windows.go):
// otherwise DWM would swap the acrylic for its flat inactive colour the
// moment the window loses focus, before the page has faded.
// QIAO_WIN_BACKDROP_INACTIVE=keep keeps the acrylic while inactive instead
// (the page gets html[data-qiao-inactive] and a thicker tint), as before.
//
// A new document starts solid and the shell turns the effect on once its
// navigation completes, so a page never shows through to a backdrop the
// shell has already turned off.
//
// The window style is fixed at creation: Windows 10 and Windows 11 builds
// before 22621 (no DWMWA_SYSTEMBACKDROP_TYPE) keep the solid window they had,
// since Wails' fallback there is the Windows 10 blur-behind accent, which lags
// on resize.

// backdropEnv picks the backdrop for comparing: acrylic (default), mica, or
// none (the solid window from before).
const backdropEnv = "QIAO_WIN_BACKDROP"

// backdropTintEnv overrides the tint's opacity to tune it on a real machine:
// "all", "light,dark", "light,dark,inactive" or
// "light,dark,inactiveLight,inactiveDark", each 0..1.
const backdropTintEnv = "QIAO_WIN_TINT"

// backdropInactiveEnv: keep keeps the backdrop while the window is inactive;
// anything else (the default) goes solid.
const backdropInactiveEnv = "QIAO_WIN_BACKDROP_INACTIVE"

// keepBackdropInactive reads QIAO_WIN_BACKDROP_INACTIVE.
func keepBackdropInactive(env string) bool {
	return strings.ToLower(strings.TrimSpace(env)) == "keep"
}

// backdropInputs is what decides whether the main window shows the backdrop.
type backdropInputs struct {
	enabled      bool // 设置 → 通用 「透明效果」
	transparency bool // Windows' Transparency effects
	battery      bool // on battery, or battery saver on (batteryPower)
	active       bool // the window is the foreground one
	keepInactive bool // QIAO_WIN_BACKDROP_INACTIVE=keep
}

// backdropPageState is what the window shows: on (acrylic behind the
// translucent layout) and inactive (the thicker tint of an inactive window,
// keep mode only). Anything else is the solid window.
func backdropPageState(in backdropInputs) (on, inactive bool) {
	if !in.enabled || !in.transparency || in.battery {
		return false, false
	}
	if !in.active {
		return in.keepInactive, in.keepInactive
	}
	return true, false
}

// backdropPage is what the page was told: backdropStateJS(on, inactive).
type backdropPage struct{ on, inactive bool }

// backdropSequencer applies backdropPageState to the window in order. Each
// step reads the inputs as they are now (read: the real foreground window,
// the stored setting, the power status), not as a stream of events: Wails
// runs every event listener in its own goroutine, so an Active and an
// Inactive from a quick Alt-Tab can arrive in either order. The whole step,
// including the page script, runs under mu, so two steps never interleave
// their system-backdrop switch and page script. Nothing on the UI thread may
// take mu (sendPage waits for the UI thread).
type backdropSequencer struct {
	mu       sync.Mutex
	page     backdropPage
	systemOn bool // DWM backdrop on (the window is made with it on)
	turn     int  // bumped to cancel a pending switch to none

	read       func() backdropInputs
	setSystem  func(on bool)               // DWMWA_SYSTEMBACKDROP_TYPE, async
	sendPage   func(backdropPage)          // the page script, may wait for the UI thread
	keepActive func(bool)                  // hold the non-client area active (backdropKeep)
	after      func(time.Duration, func()) // time.AfterFunc
	solidDelay time.Duration
}

// step brings the window and page to the current state. newDocument: the
// page has just navigated and starts solid.
func (q *backdropSequencer) step(newDocument bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	in := q.read()
	if newDocument {
		q.page = backdropPage{}
	}
	var want backdropPage
	want.on, want.inactive = backdropPageState(in)
	if want.on {
		q.turn++
		if !q.systemOn {
			// Behind the page, which is still opaque: it fades its tint in
			// only after this.
			q.systemOn = true
			q.setSystem(true)
		}
	} else if q.systemOn {
		q.turn++
		turn := q.turn
		q.after(q.solidDelay, func() { q.toNone(turn) })
	}
	if q.systemOn {
		// While DWM draws the backdrop, keep it from swapping to its flat
		// inactive colour before the page has faded.
		q.keepActive(in.transparency)
	}
	if want != q.page {
		q.page = want
		q.sendPage(want)
	}
}

// toNone turns the system backdrop off once the page has faded to solid,
// unless a later step wanted it back.
func (q *backdropSequencer) toNone(turn int) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if turn != q.turn || !q.systemOn {
		return
	}
	q.systemOn = false
	q.keepActive(false)
	q.setSystem(false)
}

// batteryPower reads GetSystemPowerStatus: ACLineStatus 0 is on battery (255,
// unknown, counts as mains: desktops without a battery report 1 or 255) and
// SystemStatusFlag 1 is battery saver on.
func batteryPower(acLineStatus, systemStatusFlag uint8) bool {
	return acLineStatus == 0 || systemStatusFlag == 1
}

// 设置 → 通用 「透明效果」: shell-prefs.json "win-backdrop" (on/off, default
// on; localStorage is wiped every launch). dsh-qiao-brand reads it through
// dsh-qiao-account (GET /qiao-account/v1/backdrop) and changes it with the
// message qiao:backdrop:on|off. The row is only there when the main window has
// a backdrop (window.__qiaoBackdrop, Windows 11) or runs on macOS, where the
// shell only stores the value and the page paints its sidebar solid itself
// (html[data-qiao-mac-solid]); the window's vibrancy stays underneath.
const (
	shellPrefBackdrop     = "win-backdrop"
	backdropMessagePrefix = "qiao:backdrop:"
)

// backdropEnabledFrom reads the stored setting: only "off" turns it off.
func backdropEnabledFrom(pref string) bool {
	return strings.TrimSpace(pref) != "off"
}

// backdropSettingEnabled is the stored 「透明效果」.
func backdropSettingEnabled() bool {
	return backdropEnabledFrom(cachedShellPref(shellPrefBackdrop))
}

// parseBackdropMessage reads qiao:backdrop:on|off. matched is true for any
// message with the prefix, so a bad value is dropped, not passed on.
func parseBackdropMessage(message string) (enabled, ok, matched bool) {
	rest, found := strings.CutPrefix(message, backdropMessagePrefix)
	if !found {
		return false, false, false
	}
	switch rest {
	case "on":
		return true, true, true
	case "off":
		return false, true, true
	}
	return false, false, true
}

var (
	backdropSettingMu       sync.Mutex
	backdropSettingListener func(bool) // watchBackdrop (Windows)
)

// onBackdropSetting calls fn when the user flips 「透明效果」. Two quick
// flips can call it out of order: a listener reads backdropSettingEnabled
// again rather than trusting the value.
func onBackdropSetting(fn func(bool)) {
	backdropSettingMu.Lock()
	backdropSettingListener = fn
	backdropSettingMu.Unlock()
}

// handleBackdropMessage stores 「透明效果」 and tells the main window.
func handleBackdropMessage(message string) bool {
	enabled, ok, matched := parseBackdropMessage(message)
	if !matched {
		return false
	}
	if !ok {
		return true
	}
	value := "on"
	if !enabled {
		value = "off"
	}
	storeShellPref(shellPrefBackdrop, value)
	log.Printf("window: backdrop setting: %s", value)
	backdropSettingMu.Lock()
	fn := backdropSettingListener
	backdropSettingMu.Unlock()
	if fn != nil {
		go fn(enabled)
	}
	return true
}

// backdropMinBuild is the first Windows 11 build (22H2) with
// DWMWA_SYSTEMBACKDROP_TYPE.
const backdropMinBuild = 22621

type backdropKind string

const (
	backdropNone    backdropKind = ""
	backdropAcrylic backdropKind = "acrylic"
	backdropMica    backdropKind = "mica"
)

// chooseBackdrop decides the main window's backdrop from QIAO_WIN_BACKDROP and
// the Windows build number; reason is for the log.
func chooseBackdrop(env string, build int) (kind backdropKind, reason string) {
	want := backdropAcrylic
	switch v := strings.ToLower(strings.TrimSpace(env)); v {
	case "", "acrylic":
	case "mica":
		want = backdropMica
	case "none", "off", "solid", "0":
		return backdropNone, backdropEnv + "=" + v
	default:
		reason = fmt.Sprintf("%s=%q not understood (acrylic, mica or none); ", backdropEnv, env)
	}
	if build < backdropMinBuild {
		return backdropNone, reason + fmt.Sprintf("Windows build %d has no system backdrop (needs %d)", build, backdropMinBuild)
	}
	return want, reason + fmt.Sprintf("Windows build %d", build)
}

// backdropTint is QIAO_WIN_TINT; zero inactive values mean "not given" (the
// stylesheet's defaults apply).
type backdropTint struct {
	light, dark                 float64
	inactiveLight, inactiveDark float64
	hasInactive                 bool
}

// parseBackdropTint reads QIAO_WIN_TINT; ok is false when it is unset or
// not one to four numbers in 0..1.
func parseBackdropTint(v string) (t backdropTint, ok bool) {
	v = strings.TrimSpace(v)
	if v == "" {
		return t, false
	}
	parts := strings.Split(v, ",")
	if len(parts) > 4 {
		return t, false
	}
	vals := make([]float64, len(parts))
	for i, p := range parts {
		f, err := strconv.ParseFloat(strings.TrimSpace(p), 64)
		if err != nil || f < 0 || f > 1 {
			return t, false
		}
		vals[i] = f
	}
	switch len(vals) {
	case 1:
		t.light, t.dark = vals[0], vals[0]
	default:
		t.light, t.dark = vals[0], vals[1]
	}
	switch len(vals) {
	case 3:
		t.inactiveLight, t.inactiveDark, t.hasInactive = vals[2], vals[2], true
	case 4:
		t.inactiveLight, t.inactiveDark, t.hasInactive = vals[2], vals[3], true
	}
	return t, true
}

// backdropInitJS marks the document for the translucent layout at document
// start (on: the effect is showing right now; the shell passes false, see
// above) and installs window.__qiaoBackdrop(on, inactive), which
// backdropStateJS calls when that changes. Turning on or off goes through
// html[data-qiao-solid] (the tint at the opaque solid colour) so the tint
// fades both ways: on, it is set with data-qiao-backdrop and removed two
// frames later; off, it is set first and data-qiao-backdrop goes after the
// fade (backdropPageFadeMs). html[data-qiao-glass] stays on: this window can
// show the backdrop, so its solid layout matches the translucent one. A tint from QIAO_WIN_TINT goes onto html as
// --qiao-backdrop-alpha-light / -dark (and -light-inactive / -dark-inactive).
// Main frame only: WebView2 runs init scripts in iframes too.
func backdropInitJS(kind backdropKind, on bool, tint string) string {
	if kind == backdropNone {
		return ""
	}
	vars := ""
	if t, ok := parseBackdropTint(tint); ok {
		set := func(name string, v float64) string {
			return fmt.Sprintf(`html.style.setProperty("%s", "%s");`, name, strconv.FormatFloat(v, 'f', -1, 64))
		}
		vars = set("--qiao-backdrop-alpha-light", t.light) + set("--qiao-backdrop-alpha-dark", t.dark)
		if t.hasInactive {
			vars += set("--qiao-backdrop-alpha-light-inactive", t.inactiveLight) + set("--qiao-backdrop-alpha-dark-inactive", t.inactiveDark)
		}
	}
	return `(function(){
  if (window.top !== window || window.__qiaoBackdrop) return;
  var KIND = "` + string(kind) + `", on = ` + strconv.FormatBool(on) + `, inactive = false, solid = false, seq = 0, timer = 0;
  function apply(){
    var html = document.documentElement;
    if (!html) return false;
    ` + vars + `
    html.setAttribute("data-qiao-glass", "");
    if (on) html.setAttribute("data-qiao-backdrop", KIND);
    else html.removeAttribute("data-qiao-backdrop");
    if (on && inactive) html.setAttribute("data-qiao-inactive", "");
    else html.removeAttribute("data-qiao-inactive");
    if (on && solid) html.setAttribute("data-qiao-solid", "");
    else html.removeAttribute("data-qiao-solid");
    return true;
  }
  window.__qiaoBackdrop = function(next, idle){
    next = !!next; idle = !!idle;
    var my = ++seq;
    if (timer) { clearTimeout(timer); timer = 0; }
    if (next && !on) {
      on = true; inactive = idle; solid = true; apply();
      requestAnimationFrame(function(){ requestAnimationFrame(function(){
        if (my === seq) { solid = false; apply(); }
      }); });
      return;
    }
    if (!next && on) {
      inactive = false; solid = true; apply();
      timer = setTimeout(function(){
        timer = 0;
        if (my === seq) { on = false; solid = false; apply(); }
      }, ` + strconv.Itoa(backdropPageFadeMs) + `);
      return;
    }
    on = next; inactive = idle; solid = false; apply();
  };
  if (!apply()) {
    new MutationObserver(function(_, observer){
      if (apply()) observer.disconnect();
    }).observe(document, {childList: true});
  }
})();`
}

// backdropPageFadeMs is how long the page waits, tint at the opaque colour,
// before dropping the translucent layout: the tint's transition is .25s
// (dsh-qiao-brand WIN_FLOAT_CSS).
const backdropPageFadeMs = 300

// backdropStateJS tells the page whether the backdrop is showing and whether
// the window is inactive.
func backdropStateJS(on, inactive bool) string {
	return "window.__qiaoBackdrop&&window.__qiaoBackdrop(" + strconv.FormatBool(on) + "," + strconv.FormatBool(inactive) + ")"
}

// backdropWndProc is set on Windows (backdrop_windows.go).
var backdropWndProc func(hwnd uintptr, msg uint32, wParam, lParam uintptr) (uintptr, bool)

// appIconWndProc is set on Windows (appicon_windows.go).
var appIconWndProc func(hwnd uintptr, msg uint32, wParam, lParam uintptr) (uintptr, bool)

// hostWndProc is Wails' WndProcInterceptor: the app icon's show hook (never
// consumes a message), the backdrop's activation hook, then the Browser tabs'
// size/DPI tracking. Only Windows calls it.
func hostWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) (uintptr, bool) {
	if appIconWndProc != nil {
		appIconWndProc(hwnd, msg, wParam, lParam)
	}
	if backdropWndProc != nil {
		if r, ok := backdropWndProc(hwnd, msg, wParam, lParam); ok {
			return r, true
		}
	}
	if browserWndProc != nil {
		return browserWndProc(hwnd, msg, wParam, lParam)
	}
	return 0, false
}
