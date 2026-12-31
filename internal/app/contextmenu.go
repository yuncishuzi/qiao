package app

// contextMenuJS keeps the WebView's own right-click menu (Reload, Look Up,
// Copy, Inspect Element in dev builds) out of the harness page everywhere,
// text and fields included; copy and paste stay on the keyboard. It backs up
// the native switches (disableNativeContextMenus on macOS, WebView2's
// DefaultContextMenuDisabled, which Wails ignores in dev builds). Menus the
// web UI draws itself are untouched: it handles contextmenu first, and the
// last listener, on window in the bubble phase, only calls preventDefault.
// A handler that stops the event on its way (React's stopPropagation stops
// the native event at the root) would keep that listener from running, so
// stopping a contextmenu event also prevents its default.
var contextMenuJS = `(function(){
  if (window.__qiaoContextMenu) return;
  window.__qiaoContextMenu = true;
  window.addEventListener("contextmenu", function(ev){
    ["stopPropagation", "stopImmediatePropagation"].forEach(function(name){
      var stop = ev[name];
      ev[name] = function(){ ev.preventDefault(); return stop.call(ev); };
    });
  }, true);
  window.addEventListener("contextmenu", function(ev){ ev.preventDefault(); });
})();`
