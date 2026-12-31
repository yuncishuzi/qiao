package app

// clipboardJS routes the page's clipboard writes to the shell (copyTextPrefix):
// the WebView's own clipboard is unreliable — a code block's copy button
// calls navigator.clipboard.writeText after an await, the user gesture is
// gone by then and WebKit refuses it, so nothing is copied. The shell writes
// the text to the system clipboard instead, for every copy button at once.
// Non-text writes (images) still go to the WebView's own clipboard.
var clipboardJS = `(function(){
  if (window.__qiaoClipboard) return;
  window.__qiaoClipboard = true;
  function post(msg){
    try {
      if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
        window.chrome.webview.postMessage(msg);
        return true;
      }
    } catch (e) {}
    try {
      if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.external) {
        window.webkit.messageHandlers.external.postMessage(msg);
        return true;
      }
    } catch (e2) {}
    return false;
  }
  function copy(text){
    text = text == null ? "" : String(text);
    if (!text) return true;
    return post("qiao:copy:" + text);
  }
  var clip = navigator.clipboard;
  if (!clip) {
    clip = {};
    try { Object.defineProperty(navigator, "clipboard", { value: clip, configurable: true }); } catch (e) {}
  }
  var nativeWriteText = clip.writeText ? clip.writeText.bind(clip) : null;
  var nativeWrite = clip.write ? clip.write.bind(clip) : null;
  clip.writeText = function(text){
    if (copy(text)) return Promise.resolve();
    return nativeWriteText ? nativeWriteText(text) : Promise.reject(new Error("clipboard unavailable"));
  };
  clip.write = function(items){
    var list = Array.prototype.slice.call(items || []);
    var item = list.length === 1 ? list[0] : null;
    var types = item && item.types ? Array.prototype.slice.call(item.types) : [];
    var textOnly = item && types.length > 0 && types.every(function(t){ return t === "text/plain" || t === "text/html"; });
    if (!textOnly || types.indexOf("text/plain") < 0) {
      return nativeWrite ? nativeWrite(items) : Promise.reject(new Error("clipboard unavailable"));
    }
    return Promise.resolve(item.getType("text/plain")).then(function(blob){
      return typeof blob === "string" ? blob : blob.text();
    }).then(function(text){
      if (!copy(text)) throw new Error("clipboard unavailable");
    });
  };
  // Older copy helpers select a hidden textarea and call execCommand("copy");
  // when WebKit refuses that too, hand the selection to the shell.
  var nativeExec = document.execCommand;
  document.execCommand = function(cmd){
    var ok = false;
    try { ok = nativeExec.apply(document, arguments); } catch (e) {}
    if (!ok && String(cmd).toLowerCase() === "copy") {
      var el = document.activeElement, text = "";
      if (el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT") && typeof el.selectionStart === "number") {
        text = el.value.slice(el.selectionStart, el.selectionEnd);
      }
      if (!text) {
        try { text = String(window.getSelection()); } catch (e2) {}
      }
      ok = text ? copy(text) : false;
    }
    return ok;
  };
})();`
