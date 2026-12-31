package app

import (
	"log"
	"net/url"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const openExternalPrefix = "qiao:open:"

// copyTextPrefix is posted by the sidebar account menu's "share Qiao" item
// (dsh-qiao-account). The WebView's own clipboard APIs are unreliable, so the
// shell writes the text to the system clipboard.
const copyTextPrefix = "qiao:copy:"

const (
	// applyUpdateMessage comes from the sidebar account menu's "restart to
	// update" (dsh-qiao-account).
	applyUpdateMessage = "qiao:apply-update"
	// checkUpdatePrefix comes from the About page's "check for updates"
	// button, followed by the id it polls for (updatecheck.go).
	checkUpdatePrefix = "qiao:check-update:"
	// restoreMessage comes from Settings → Backup & restore once a backup is
	// staged: dsh restarts and the restore is swapped in before it starts.
	restoreMessage = "qiao:restore"
	// officeRetryMessage comes from the 扩展页 Office card's 「重试」 button
	// (dsh-qiao-extensions): install the Office component again for the launch
	// that is running. The outcome lands in the status file the card polls.
	officeRetryMessage = "qiao:office-retry"
	// officeEnableMessage is the card's 「立即启用」: the component is
	// installed but the running dsh started without it; restart dsh now
	// (unless a session runs: then when it ends). office_enable.go.
	officeEnableMessage = "qiao:office-enable"
	// userActiveMessage: input in the window (the extensions page posts it,
	// throttled, while an Office restart may be pending), so that restart
	// waits until the user has paused.
	userActiveMessage = "qiao:user-active"
	applyUpdateEvent     = "qiao:apply-update"
	checkUpdateEvent     = "qiao:check-update"
	restoreEvent         = "qiao:restore"
)

// externalLinkJS sends http(s)/mailto clicks and window.open to the shell so
// they open in the system browser instead of a new WebView. Same-origin
// in-app navigation is left alone.
var externalLinkJS = `(function(){
  if (window.__dshGoExtLinks) return;
  window.__dshGoExtLinks = true;
  function post(url){
    var msg = "qiao:open:" + url;
    try {
      if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
        window.chrome.webview.postMessage(msg);
        return;
      }
    } catch (e) {}
    // On macOS _wails.invoke posts to this same handler, so falling through
    // would send the URL twice (Chrome then opens two tabs).
    try {
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.external) {
        window.webkit.messageHandlers.external.postMessage(msg);
        return;
      }
    } catch (e2) {}
    try {
      if (window._wails && typeof window._wails.invoke === "function") {
        window._wails.invoke(msg);
      }
    } catch (e3) {}
  }
  function resolve(href){
    try { return new URL(href, location.href).href; } catch (e) { return ""; }
  }
  function isExternal(href){
    try {
      var u = new URL(href, location.href);
      if (u.protocol === "mailto:") return true;
      if (u.protocol !== "http:" && u.protocol !== "https:") return false;
      return u.host !== location.host;
    } catch (e) { return false; }
  }
  function openExt(href){
    var url = resolve(href);
    if (!url) return false;
    post(url);
    return true;
  }
  document.addEventListener("click", function(ev){
    var a = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
    if (!a) return;
    var href = a.getAttribute("href") || "";
    if (!href || href.charAt(0) === "#") return;
    var blank = (a.target || "").toLowerCase() === "_blank";
    var modified = ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey;
    if (blank || modified || isExternal(href)) {
      if (openExt(href)) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    }
  }, true);
  document.addEventListener("auxclick", function(ev){
    if (ev.button !== 1) return;
    var a = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
    if (!a) return;
    if (openExt(a.getAttribute("href") || "")) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }, true);
  var nativeOpen = window.open;
  window.open = function(url){
    if (url && openExt(String(url))) return null;
    if (typeof nativeOpen === "function") return nativeOpen.apply(this, arguments);
    return null;
  };
})();`

func parseOpenExternalMessage(message string) (string, bool) {
	if !strings.HasPrefix(message, openExternalPrefix) {
		return "", false
	}
	raw := strings.TrimSpace(strings.TrimPrefix(message, openExternalPrefix))
	if !shouldOpenExternally(raw) {
		return "", false
	}
	return raw, true
}

func shouldOpenExternally(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" {
		return false
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https", "mailto":
		return true
	default:
		return false
	}
}

func handleOpenExternalMessage(app *application.App, message string) {
	raw, ok := parseOpenExternalMessage(message)
	if !ok || app == nil {
		return
	}
	if err := app.Browser.OpenURL(raw); err != nil {
		log.Printf("open external: %v", err)
	}
}

func parseCopyMessage(message string) (string, bool) {
	if !strings.HasPrefix(message, copyTextPrefix) {
		return "", false
	}
	text := strings.TrimPrefix(message, copyTextPrefix)
	if text == "" {
		return "", false
	}
	return text, true
}

func handleRawWebviewMessage(app *application.App, message string) {
	if handleDownloadMessage(message) {
		return
	}
	if text, ok := parseCopyMessage(message); ok {
		if app != nil {
			app.Clipboard.SetText(text)
		}
		return
	}
	// 设置 → 关于 Qiao 「诊断信息」: the same text as the prep page's 「复制诊断信息」.
	if message == copyDiagnosticsMessage {
		if app != nil {
			app.Clipboard.SetText(currentDiagnostics(PrepProgress{Stage: diagnosticsRunningStage}))
			log.Printf("diagnostics copied (about page)")
		}
		return
	}
	if message == harnessReadyMessage {
		if app != nil {
			app.Event.Emit(harnessReadyEvent, true)
		}
		return
	}
	if message == applyUpdateMessage {
		if app != nil {
			app.Event.Emit(applyUpdateEvent, true)
		}
		return
	}
	if id, ok := strings.CutPrefix(message, checkUpdatePrefix); ok {
		if app != nil && id != "" && len(id) <= 64 {
			app.Event.Emit(checkUpdateEvent, id)
		}
		return
	}
	if message == restoreMessage {
		if app != nil {
			app.Event.Emit(restoreEvent, true)
		}
		return
	}
	if message == officeRetryMessage {
		retryOfficeInstall()
		return
	}
	if message == officeEnableMessage {
		officeEnable.poke(true)
		return
	}
	if message == userActiveMessage {
		officeEnable.noteActive(time.Now())
		return
	}
	// The 扩展 page's 外置浏览器 switch (extbrowser.go).
	if message == externalBrowserOnMessage || message == externalBrowserOffMessage {
		go setExternalBrowser(message == externalBrowserOnMessage)
		return
	}
	// 设置 → 通用 「开机时在后台启动」 (autostart.go).
	if on, ok := parseAutostartMessage(message); ok {
		go setAutostart(on)
		return
	}
	// The account row's 「快捷输入」 button (quick.go).
	if message == quickOpenMessage {
		go openQuickBox("")
		return
	}
	// The 「快捷输入」 page's 「再说一次」: the words go in the box, not sent.
	if text, ok := strings.CutPrefix(message, quickFillPrefix); ok {
		go openQuickBox(quickFillText(text))
		return
	}
	// 设置 → 快捷键 「快捷输入」 (quick_key.go).
	if v, ok := parseQuickKeyMessage(message); ok {
		queueQuickKey(v)
		return
	}
	if strings.HasPrefix(message, quickKeyMessagePrefix) {
		return // not a key
	}
	if req, ok := parseNotifyMessage(message); ok {
		if app != nil && req.Title != "" {
			app.Event.Emit(notifyEvent, req)
		}
		return
	}
	// Dock badge and bounce (attention.go).
	if n, ok := parseAttentionMessage(message); ok {
		if app != nil && n >= 0 {
			app.Event.Emit(attentionEvent, n)
		}
		return
	}
	if text, ok := parseBootFailMessage(message); ok {
		if app != nil {
			app.Event.Emit(bootFailEvent, text)
		}
		return
	}
	handleOpenExternalMessage(app, message)
}

func harnessInitJS() string {
	js := themeWatchJS + "\n" + externalLinkJS + "\n" + clipboardJS + "\n" + downloadJS + "\n" + bootFailWatchJS + "\n" + brandJS + "\n" + contextMenuJS + "\n" + laneJS + "\n" + cloudGateJS
	// Windows only (window_caption.go); empty elsewhere, so macOS gets the
	// same script as before.
	if captionInitJS != "" {
		js += "\n" + captionInitJS
	}
	// Windows 11 with a backdrop only (backdrop.go).
	if b := harnessBackdropJS(); b != "" {
		js += "\n" + b
	}
	return js
}
