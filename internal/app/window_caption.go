package app

import (
	"os"
	"strconv"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Windows caption: the same split as Harness's Electron shell on Windows
// (apps/desktop: titleBarStyle hidden + titleBarOverlay, preload-windows.ts).
// The window is frameless (framelessWindow), the web UI draws the 40px
// caption row and WebView2's non-client region support turns its
// -webkit-app-region: drag strip into the native caption, so dragging,
// double-click to maximise and Snap stay the system's. The web UI ships that
// row behind html[data-windows-titlebar], which Electron's preload sets; the
// script below sets it instead. Electron also draws the three window buttons
// natively (titleBarOverlay); Wails has no such overlay, so the script draws
// them and they ask the shell over postMessage.
//
// It never sets data-platform: the shortcuts plugin reads any value there as
// the Electron desktop runtime and then fails the boot without
// window.dshDesktop.keyboard (see immersive.go).
const (
	captionMinimiseMessage       = "qiao:window:minimise"
	captionToggleMaximiseMessage = "qiao:window:toggle-maximise"
	captionCloseMessage          = "qiao:window:close"
	// captionStateMessage asks whether the window is maximised; the answer is
	// captionMaximisedJS, which the shell also sends when that changes
	// (mirrorMaximised).
	captionStateMessage = "qiao:window:state"
)

// windowsCaptionHeight is 32px like Windows 11's own apps (Harness's
// WINDOWS_TITLEBAR_HEIGHT in apps/desktop/src/windows-layout.ts is 40).
// QIAO_WIN_CAPTION_HEIGHT (24–48) overrides it to compare on a real machine.
var windowsCaptionHeight = captionHeightFrom(os.Getenv("QIAO_WIN_CAPTION_HEIGHT"))

func captionHeightFrom(v string) int {
	if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil && n >= 24 && n <= 48 {
		return n
	}
	return 32
}

type captionAction int

const (
	captionMinimise captionAction = iota + 1
	captionToggleMaximise
	captionClose
	captionState
)

func parseWindowCaptionMessage(message string) (captionAction, bool) {
	switch message {
	case captionMinimiseMessage:
		return captionMinimise, true
	case captionToggleMaximiseMessage:
		return captionToggleMaximise, true
	case captionCloseMessage:
		return captionClose, true
	case captionStateMessage:
		return captionState, true
	default:
		return 0, false
	}
}

// captionWindow is the part of application.Window the caption buttons drive.
type captionWindow interface {
	Minimise() application.Window
	ToggleMaximise()
	Close()
	IsMaximised() bool
	ExecJS(js string)
}

// captionMaximisedJS tells the page's caption whether the window is
// maximised. The page used to guess from its size (outer size at least the
// work area), and a window larger than the screen but not maximised then lost
// its resize edges and showed 还原 that did nothing (fbk_4rUrNQ7).
func captionMaximisedJS(on bool) string {
	return "window.__qiaoCaptionMaximised&&window.__qiaoCaptionMaximised(" + strconv.FormatBool(on) + ")"
}

// handleWindowCaptionMessage reports whether message was a caption button.
// Close goes through WindowClosing like the system close button, so
// hideOnClose still hides the window instead of quitting.
func handleWindowCaptionMessage(win captionWindow, message string) bool {
	action, ok := parseWindowCaptionMessage(message)
	if !ok {
		return false
	}
	if win == nil {
		return true
	}
	switch action {
	case captionMinimise:
		win.Minimise()
	case captionToggleMaximise:
		win.ToggleMaximise()
	case captionClose:
		win.Close()
	case captionState:
		win.ExecJS(captionMaximisedJS(win.IsMaximised()))
	}
	return true
}

// windowCaptionScript returns windowCaptionJS for one window. edgeResize is
// for pages without the Wails runtime (the harness page): a frameless Wails
// window resizes only when the page asks for it, which the runtime does on
// the prep page and this script does on the harness page, with the
// runtime's edge sizes (5px, corners 10px more).
func windowCaptionScript(edgeResize bool) string {
	js := strings.Replace(windowCaptionJS, "__QIAO_EDGE_RESIZE__", strconv.FormatBool(edgeResize), 1)
	return strings.Replace(js, "__QIAO_CAPTION_HEIGHT__", strconv.Itoa(windowsCaptionHeight), 1)
}

// windowCaptionJS marks the document for the web UI's Windows caption layout
// and draws the minimise / maximise / close buttons at its top right, 46px
// wide like the system ones. Colours come from the theme tokens the buttons
// inherit (body carries them, so a theme switch repaints without a
// listener); before the stylesheet loads, and on the prep page, they fall back
// to the page's own colour or Harness Desktop's caption symbol colours. The
// background stays transparent over the caption row the web UI paints.
// Buttons are no-drag for both WebView2 (app-region) and the Wails runtime
// (--wails-draggable). Main frame only: WebView2 runs init scripts in
// iframes too.
var windowCaptionJS = `(function(){
  if (window.top !== window || window.__qiaoCaption) return;
  window.__qiaoCaption = true;
  var EDGE_RESIZE = __QIAO_EDGE_RESIZE__;
  var HEIGHT = __QIAO_CAPTION_HEIGHT__;
  function mark(){
    var html = document.documentElement;
    if (!html) return false;
    html.setAttribute("data-windows-titlebar", "");
    html.style.setProperty("--dsh-windows-titlebar-height", HEIGHT + "px");
    return true;
  }
  if (!mark()) {
    new MutationObserver(function(_, observer){
      if (mark()) observer.disconnect();
    }).observe(document, {childList: true});
  }
  function post(msg){
    try {
      if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
        window.chrome.webview.postMessage(msg);
        return;
      }
    } catch (e) {}
    try {
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.external) {
        window.webkit.messageHandlers.external.postMessage(msg);
        return;
      }
    } catch (e2) {}
    try {
      if (window._wails && typeof window._wails.invoke === "function") window._wails.invoke(msg);
    } catch (e3) {}
  }
  var zh = /^zh/i.test((document.documentElement && document.documentElement.lang) || navigator.language || "");
  var labels = zh
    ? {min: "最小化", max: "最大化", restore: "向下还原", close: "关闭"}
    : {min: "Minimize", max: "Maximize", restore: "Restore Down", close: "Close"};
  var SVG = "http://www.w3.org/2000/svg";
  function glyph(shapes){
    var svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("width", "10");
    svg.setAttribute("height", "10");
    svg.setAttribute("viewBox", "0 0 10 10");
    svg.setAttribute("aria-hidden", "true");
    shapes.forEach(function(s){
      var el = document.createElementNS(SVG, s[0]);
      for (var k in s[1]) el.setAttribute(k, s[1][k]);
      el.setAttribute("fill", "none");
      el.setAttribute("stroke", "currentColor");
      el.setAttribute("stroke-width", "1");
      svg.appendChild(el);
    });
    return svg;
  }
  var host = document.createElement("div");
  host.setAttribute("data-qiao-window-caption", "");
  var shadow = host.attachShadow({mode: "open"});
  var style = document.createElement("style");
  style.textContent =
    ":host{--qiao-caption-fallback:var(--qu-fg,#0f1115);position:fixed;top:0;right:0;z-index:2147483000;display:flex;" +
    "height:" + HEIGHT + "px;-webkit-app-region:no-drag;app-region:no-drag;--wails-draggable:no-drag;" +
    "color:var(--dsw-alias-label-primary,var(--fill,var(--qiao-caption-fallback)));user-select:none}" +
    "@media (prefers-color-scheme: dark){:host{--qiao-caption-fallback:var(--qu-fg,#f9fafb)}}" +
    ":host([hidden]){display:none}" +
    "button{all:unset;box-sizing:border-box;width:46px;height:100%;display:flex;align-items:center;" +
    "justify-content:center;color:inherit;background:transparent;cursor:default;" +
    "-webkit-app-region:no-drag;app-region:no-drag;--wails-draggable:no-drag}" +
    ":host([data-inactive]) button:not(:hover) svg{opacity:.45}" +
    "button:hover{background:var(--qu-hover,rgba(127,127,127,.16))}" +
    "button:active{background:var(--qu-press,rgba(127,127,127,.24))}" +
    "button.close:hover{background:var(--qu-win-close,#c42b1c);color:var(--qu-win-close-on,#fff)}" +
    "button.close:active{background:color-mix(in srgb,var(--qu-win-close,#c42b1c) 80%,transparent);color:var(--qu-win-close-on,#fff)}" +
    ":host-context(html[data-qiao-resize=ns]) button{cursor:ns-resize}" +
    ":host-context(html[data-qiao-resize=ew]) button{cursor:ew-resize}" +
    ":host-context(html[data-qiao-resize=nesw]) button{cursor:nesw-resize}" +
    ":host-context(html[data-qiao-resize=nwse]) button{cursor:nwse-resize}";
  shadow.appendChild(style);
  var maxGlyph = glyph([["rect", {x: "0.5", y: "0.5", width: "9", height: "9"}]]);
  var restoreGlyph = glyph([["path", {d: "M2.5 2.5V0.5H9.5V7.5H7.5"}], ["rect", {x: "0.5", y: "2.5", width: "7", height: "7"}]]);
  function button(cls, label, svg, msg){
    var b = document.createElement("button");
    b.className = cls;
    b.tabIndex = -1;
    b.setAttribute("aria-label", label);
    b.title = label;
    b.appendChild(svg);
    // Keep focus (and the caret) where it was, like the system buttons.
    b.addEventListener("mousedown", function(ev){ ev.preventDefault(); ev.stopPropagation(); });
    b.addEventListener("click", function(ev){ ev.preventDefault(); ev.stopPropagation(); post(msg); });
    shadow.appendChild(b);
    return b;
  }
  button("min", labels.min, glyph([["path", {d: "M0 5.5H10"}]]), "` + captionMinimiseMessage + `");
  var maxButton = button("max", labels.max, maxGlyph, "` + captionToggleMaximiseMessage + `");
  button("close", labels.close, glyph([["path", {d: "M0.5 0.5L9.5 9.5M9.5 0.5L0.5 9.5"}]]), "` + captionCloseMessage + `");
  function fullscreen(){
    return !!(document.fullscreenElement || document.webkitFullscreenElement) ||
      document.documentElement.hasAttribute("data-fullscreen");
  }
  // The shell answers qiao:window:state and reports every change; until it
  // has, the glyph guesses from the size. Resize edges wait for the answer
  // only when it says maximised: a window larger than the screen is not.
  var hostMaximised = null;
  window.__qiaoCaptionMaximised = function(on){ hostMaximised = !!on; sync(); };
  function maximised(){
    if (hostMaximised !== null) return hostMaximised;
    return window.outerWidth >= screen.availWidth && window.outerHeight >= screen.availHeight;
  }
  function sync(){
    host.hidden = fullscreen();
    var max = maximised();
    if (maxButton.getAttribute("data-max") !== String(max)) {
      maxButton.setAttribute("data-max", String(max));
      maxButton.replaceChild(max ? restoreGlyph : maxGlyph, maxButton.firstChild);
      maxButton.setAttribute("aria-label", max ? labels.restore : labels.max);
      maxButton.title = max ? labels.restore : labels.max;
    }
  }
  function mount(){
    if (!document.body) return;
    if (host.parentNode !== document.body) document.body.appendChild(host);
    sync();
    post("` + captionStateMessage + `");
  }
  if (document.body) mount();
  else document.addEventListener("DOMContentLoaded", mount, {once: true});
  window.addEventListener("resize", sync);
  document.addEventListener("fullscreenchange", sync);
  window.addEventListener("blur", function(){ host.setAttribute("data-inactive", ""); });
  window.addEventListener("focus", function(){ host.removeAttribute("data-inactive"); });
  if (document.documentElement) {
    new MutationObserver(sync).observe(document.documentElement, {attributes: true, attributeFilter: ["data-fullscreen"]});
  }
  if (!EDGE_RESIZE) return;
  var BORDER = 5, CORNER = 10;
  var CURSOR = {"n-resize": "ns", "s-resize": "ns", "e-resize": "ew", "w-resize": "ew",
    "ne-resize": "nesw", "sw-resize": "nesw", "nw-resize": "nwse", "se-resize": "nwse"};
  var cursorStyle = document.createElement("style");
  cursorStyle.textContent =
    "html[data-qiao-resize=ns],html[data-qiao-resize=ns] *{cursor:ns-resize!important}" +
    "html[data-qiao-resize=ew],html[data-qiao-resize=ew] *{cursor:ew-resize!important}" +
    "html[data-qiao-resize=nesw],html[data-qiao-resize=nesw] *{cursor:nesw-resize!important}" +
    "html[data-qiao-resize=nwse],html[data-qiao-resize=nwse] *{cursor:nwse-resize!important}";
  var edge = "", armed = false;
  function edgeAt(ev){
    if (fullscreen() || hostMaximised === true) return "";
    var w = window.innerWidth, h = window.innerHeight, x = ev.clientX, y = ev.clientY;
    // Over the buttons only the bare border resizes, so the close button's
    // corner stays clickable.
    var path = ev.composedPath ? ev.composedPath() : [];
    var extra = path.indexOf(host) >= 0 ? 0 : CORNER;
    var l = x < BORDER + extra, r = w - x <= BORDER + extra, t = y < BORDER + extra, b = h - y <= BORDER + extra;
    if (r && b) return "se-resize";
    if (l && b) return "sw-resize";
    if (l && t) return "nw-resize";
    if (t && r) return "ne-resize";
    if (x < BORDER) return "w-resize";
    if (y < BORDER) return "n-resize";
    if (h - y <= BORDER) return "s-resize";
    if (w - x <= BORDER) return "e-resize";
    return "";
  }
  function setEdge(next){
    if (next === edge) return;
    edge = next;
    var html = document.documentElement;
    if (!html) return;
    if (edge) {
      if (!cursorStyle.parentNode && document.head) document.head.appendChild(cursorStyle);
      html.setAttribute("data-qiao-resize", CURSOR[edge]);
    } else {
      html.removeAttribute("data-qiao-resize");
    }
  }
  window.addEventListener("mousemove", function(ev){
    if (armed) {
      armed = false;
      if (ev.buttons & 1) {
        ev.stopPropagation();
        post("wails:resize:" + edge);
      }
      return;
    }
    if (ev.buttons === 0) setEdge(edgeAt(ev));
  }, true);
  window.addEventListener("mousedown", function(ev){
    armed = false;
    if (ev.button !== 0 || !edge) return;
    armed = true;
    ev.preventDefault();
    ev.stopPropagation();
  }, true);
  window.addEventListener("mouseup", function(){ armed = false; }, true);
  document.addEventListener("mouseleave", function(){ if (!armed) setEdge(""); });
})();`
