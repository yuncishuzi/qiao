package app

import "strings"

// Boot-fail watch recognizes dsh's official "Failed to load plugins" page.

const (
	bootFailPrefix = "qiao:boot-fail:"
	bootFailEvent  = "qiao:boot-fail"

	harnessReadyMessage = "qiao:harness-ready"
	harnessReadyEvent   = "qiao:harness-ready"
)

// bootFailWatchJS observes the official web boot card. Same injection
// constraints as themeWatchJS: nil-guarded observers, no timers, retry
// once the document exists (WebView2 runs this before HTML is parsed).
//
// It also reports when the card is gone and the app has mounted into #root,
// so the shell swaps the prep window for the harness only once there is
// more to see than Harness's own loading card. It posts as soon as the DOM
// is there rather than after a frame: the harness window is still hidden,
// and WebKit may hold requestAnimationFrame until it is shown.
var bootFailWatchJS = `(function(){
  if (window.__dshGoBootFail) return;
  window.__dshGoBootFail = true;
  var last = "";
  var ready = false;
  function post(msg){
    try {
      if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
        window.chrome.webview.postMessage(msg);
        return;
      }
    } catch (e) {}
    try { window.webkit.messageHandlers.external.postMessage(msg); } catch (e2) {}
    try {
      if (window._wails && typeof window._wails.invoke === "function") {
        window._wails.invoke(msg);
      }
    } catch (e3) {}
  }
  function scan(){
    var boot = document.querySelector("[data-dsh-boot]");
    if (!boot) {
      var root = document.getElementById("root");
      if (ready || !root || !root.firstElementChild) return;
      ready = true;
      post("qiao:harness-ready");
      return;
    }
    var text = boot.innerText || boot.textContent || "";
    if (text.indexOf("Failed to load plugins") < 0) return;
    if (text === last) return;
    last = text;
    post("qiao:boot-fail:" + text);
  }
  function bind(el, opts, fn){
    if (!el || el.__dshGoBootObs) return false;
    el.__dshGoBootObs = true;
    new MutationObserver(fn).observe(el, opts);
    return true;
  }
  function start(){
    bind(document.documentElement, {childList:true, subtree:true}, scan);
    bind(document.body, {childList:true, subtree:true}, scan);
    scan();
    return !!document.body;
  }
  if (!start()) {
    document.addEventListener("readystatechange", start);
    document.addEventListener("DOMContentLoaded", start);
  }
})();`

func parseBootFailMessage(message string) (string, bool) {
	if !strings.HasPrefix(message, bootFailPrefix) {
		return "", false
	}
	text := strings.TrimSpace(strings.TrimPrefix(message, bootFailPrefix))
	if text == "" || !strings.Contains(text, "Failed to load plugins") {
		return "", false
	}
	return text, true
}
