package app

import (
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"
)

// The Harness darwin layout is drawn around traffic lights at its Electron
// shell's trafficLightPosition {x: 16, y: 18}: a 52px sidebar strip, 48px
// top clearance and the collapsed-sidebar seat at left: 88px. Qiao gets close
// to that without moving the buttons itself: the window has a hidden title
// bar over an empty unified toolbar (macChrome), so AppKit lays out a 52pt
// title bar and centres the buttons in it, a few points right of x 16 and
// about one point lower. Moving them by hand meant fighting AppKit, which
// lays the title bar out again on every frame of a live resize, and the
// buttons jumped between its place and Qiao's.

// immersiveJS lets the official web UI lay itself out under a hidden macOS
// title bar. Harness ships that layout behind html[data-platform=darwin],
// which its Electron preload sets: chrome rows keep clear of the traffic
// lights, and a collapsed sidebar hides the whole column while the reopen
// and new-session buttons move to the right of the lights instead of
// leaving a 56px rail under them. The layout reads the attribute while it
// renders, so this runs at document start (see loadHarness), not through
// Options.JS, which macOS only evaluates after the page has loaded.
//
// The shortcuts plugin's detectEnvironment also reads the attribute, once
// at boot, and takes it to mean the Electron desktop runtime: it then
// requires the preload's window.dshDesktop.keyboard and fails the whole
// boot without it. Qiao has no such bridge (and must not fake one, since
// other plugins key Electron-only features off its presence), so
// dataset.platform reads as unset from inside detectEnvironment. Shortcuts
// stays in its web runtime and detects macOS from navigator.platform. If a
// dsh update renames that function, boot fails with "Desktop keyboard
// bridge unavailable" and this guard needs the new name.
//
// Harness declares drag regions with -webkit-app-region, which only
// Chromium honours. WKWebView ignores it, so the same rule is applied here
// by hand: a press on a [data-window-drag] row inside #root, but not on a
// control, asks Wails to drag the window once the pointer moves. noDrag
// mirrors the darwin no-drag rules in the web UI's stylesheets; classes are
// matched by their CSS-module suffix, which survives the per-build hash.
//
// A whole-window page portaled outside #root (dsh-qiao-settings' settings
// page) opts in with [data-window-drag-page] on its root: its drag rows count
// too. That root is itself a dialog (and focusable), so there only no-drag
// elements inside the drag row stop the drag. Plain dialogs and menus outside
// #root carry no such marker and never drag the window.
// A docked pane is itself focusable ([data-dockkit-pane][tabindex]); it wraps
// its tab strip, so it must not count as a control or the strip never drags.
var immersiveJS = `(function(){
  if (window.__qiaoImmersive) return;
  window.__qiaoImmersive = true;
  var html = document.documentElement;
  html.setAttribute("data-platform", "darwin");
  var datasetGetter = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "dataset").get;
  Object.defineProperty(html, "dataset", {
    configurable: true,
    get: function(){
      var real = datasetGetter.call(this);
      return new Proxy(real, {
        get: function(target, key){
          if (key === "platform" && /detectEnvironment/.test(new Error().stack || "")) return undefined;
          return target[key];
        },
        set: function(target, key, value){ target[key] = value; return true; }
      });
    }
  });
  var noDrag = "button,a,input,select,textarea,summary,[contenteditable=true],[tabindex]:not([data-dockkit-pane])," +
    "[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[role=tooltip],[role=button]," +
    "[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio]," +
    "[role=option],[role=checkbox],[role=radio],[role=switch],[role=slider],[role=combobox]," +
    "[role=textbox],[data-window-drag-recall]," +
    "[class*='_headerLeading'],[class*='_headerActions'],[class*='_headerUtilities'],[class*='_headerCorner']," +
    "[class*='_leadingSeat'],[class*='_stripTabs'],[class*='_stripChrome'],[class*='_paneBody']," +
    "[class*='_float_'],[class*='_divider_'],.qu-input";
  function post(msg){
    try { window.webkit.messageHandlers.external.postMessage(msg); } catch (e) {}
  }
  function draggable(el){
    if (!el || !el.closest) return false;
    var row = el.closest("[data-window-drag]");
    if (!row) return false;
    var block = el.closest(noDrag);
    var root = document.getElementById("root");
    if (root && root.contains(row)) return !block;
    var page = row.closest("[data-window-drag-page]");
    return !!page && !(block && row.contains(block));
  }
  var armed = false;
  window.addEventListener("mousedown", function(ev){
    armed = false;
    if (ev.button !== 0 || !draggable(ev.target)) return;
    if (ev.detail === 2) {
      post("wails:drag:doubleclick");
      return;
    }
    armed = ev.detail === 1;
  }, true);
  window.addEventListener("mousemove", function(ev){
    if (!armed) return;
    armed = false;
    if (ev.buttons & 1) post("wails:drag");
  }, true);
  window.addEventListener("mouseup", function(){ armed = false; }, true);
})();`

func fullscreenFlagJS(on bool) string {
	if on {
		return `document.documentElement.setAttribute("data-fullscreen", "")`
	}
	return `document.documentElement.removeAttribute("data-fullscreen")`
}

// floatPanelGap is the gap dsh-qiao-brand's FLOAT_PANEL_CSS leaves between the
// window edge and the floating main panel.
const floatPanelGap = 6

// macWindowRadius is the window's corner radius as AppKit reports it, or, when
// that cannot be read, what that macOS version is known to use for a window
// with a unified toolbar. QIAO_WINDOW_RADIUS overrides it, to check another
// version's look on this Mac.
func macWindowRadius(reported float64, major int) float64 {
	if v, err := strconv.ParseFloat(strings.TrimSpace(os.Getenv("QIAO_WINDOW_RADIUS")), 64); err == nil && v >= 0 {
		return v
	}
	if reported > 0 {
		return reported
	}
	if major == 26 {
		return 26
	}
	return 16
}

// panelRadiusJS hands the floating panel a radius concentric with the window
// corner (window radius minus the gap) as --qiao-panel-radius, so its corner
// runs parallel to the window's on every macOS (12px fixed looked off on 26,
// whose windows are much rounder).
func panelRadiusJS(window float64) string {
	r := math.Round(window - floatPanelGap)
	r = math.Max(6, math.Min(r, 24))
	return fmt.Sprintf(`document.documentElement.style.setProperty("--qiao-panel-radius", "%dpx")`, int(r))
}
