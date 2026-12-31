package app

// hostPathsJS exposes the native paths available during a WKWebView drag or
// paste. pathFor matches a File by name and returns an empty string for a
// missing or ambiguous match. directoryFor also requires the directory
// marker supplied by the native pasteboard bridge.
//
//
// The paths stay valid while a drag is over the page and for a moment after
// the drop or paste, long enough for the composer to take them. After that
// they expire, so a file picked later through the file dialog, which has no
// path here, cannot pick up the path of an earlier drop with the same name.
var hostPathsJS = `(function(){
  if (window.__DSH_HOST_PATHS__) return;
  var paths = [], until = 0, grace = 1000;
  function nfc(s){ return String(s).normalize("NFC"); }
  window.__qiaoHostPaths = function(list, settled){
    paths = list;
    until = settled ? Date.now() + grace : Infinity;
  };
  window.addEventListener("drop", function(){
    if (until === Infinity) until = Date.now() + grace;
  }, true);
  function pathFor(file, directoryOnly){
    if (!file || Date.now() > until) return "";
    var name = nfc(file.name), found = "";
    for (var i = 0; i < paths.length; i++) {
      var p = paths[i].replace(/\/+$/, "");
      if (nfc(p.slice(p.lastIndexOf("/") + 1)) !== name) continue;
      if (found !== "") return "";
      found = paths[i];
    }
    if (directoryOnly && !found.endsWith("/")) return "";
    return found.replace(/\/+$/, "");
  }
  window.__DSH_HOST_PATHS__ = {
    pathFor: function(file){ return pathFor(file, false); },
    directoryFor: function(file){ return pathFor(file, true); }
  };
})();`
