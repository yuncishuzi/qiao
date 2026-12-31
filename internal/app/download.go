package app

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// WKWebView has no download manager: a click on <a download> (dsh's "Download
// session log" clicks one it never attaches to the page) does nothing, while
// the page has already reported success. downloadJS takes those clicks over:
// the page fetches the file itself, so dsh's own credentials apply, and posts
// it to the shell, which saves it in Downloads and shows it in Finder.
// WebView2 saves downloads itself, so the script stays out of its way.
const (
	downloadPrefix       = "qiao:download:"
	downloadFailedPrefix = "qiao:download-failed:"
)

var downloadJS = `(function(){
  if (window.__qiaoDownloads) return;
  window.__qiaoDownloads = true;
  if (window.chrome && window.chrome.webview) return;
  if (!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.external)) return;
  function post(msg){
    try { window.webkit.messageHandlers.external.postMessage(msg); } catch (e) {}
  }
  // Same-origin, blob: and data: links only: a cross-origin download goes to the
  // system browser like any other external link.
  function wanted(a){
    if (!a || !a.hasAttribute || !a.hasAttribute("download") || !a.href) return false;
    try {
      var u = new URL(a.href, location.href);
      if (u.protocol === "blob:" || u.protocol === "data:") return true;
      return (u.protocol === "http:" || u.protocol === "https:") && u.host === location.host;
    } catch (e) { return false; }
  }
  function nameOf(a, res){
    var name = a.getAttribute("download") || "";
    if (!name && res) {
      var m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(res.headers.get("Content-Disposition") || "");
      if (m) { try { name = decodeURIComponent(m[1]); } catch (e) { name = m[1]; } }
    }
    if (!name) {
      try { name = decodeURIComponent(new URL(a.href, location.href).pathname.split("/").pop() || ""); } catch (e) {}
    }
    return name || "download";
  }
  function save(a){
    var href = a.href, name = "";
    fetch(href, { credentials: "include" }).then(function(res){
      if (!res.ok) throw new Error("HTTP " + res.status);
      name = nameOf(a, res);
      return res.blob();
    }).then(function(blob){
      return new Promise(function(resolve, reject){
        var reader = new FileReader();
        reader.onload = function(){ resolve(String(reader.result)); };
        reader.onerror = function(){ reject(reader.error); };
        reader.readAsDataURL(blob);
      });
    }).then(function(dataURL){
      post("qiao:download:" + JSON.stringify({ name: name, data: dataURL.slice(dataURL.indexOf(",") + 1) }));
    }).catch(function(err){
      post("qiao:download-failed:" + String((err && err.message) || err));
    });
  }
  var nativeClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function(){
    if (wanted(this)) { save(this); return; }
    return nativeClick.apply(this, arguments);
  };
  document.addEventListener("click", function(ev){
    var a = ev.target && ev.target.closest ? ev.target.closest("a[download]") : null;
    if (!wanted(a)) return;
    ev.preventDefault();
    ev.stopPropagation();
    save(a);
  }, true);
})();`

type downloadMessage struct {
	Name string `json:"name"`
	Data string `json:"data"`
}

// handleDownloadMessage saves a file posted by downloadJS into the Downloads
// folder and shows it, or logs why the page could not fetch it. It reports
// whether message was one of downloadJS's.
func handleDownloadMessage(message string) bool {
	if text, ok := strings.CutPrefix(message, downloadFailedPrefix); ok {
		log.Printf("download: page could not fetch the file: %s", text)
		return true
	}
	raw, ok := strings.CutPrefix(message, downloadPrefix)
	if !ok {
		return false
	}
	// A large archive takes a moment to decode and write; keep it off the
	// thread that delivers WebView messages.
	go func() {
		path, err := saveDownloadMessage(downloadsDir(), raw)
		if err != nil {
			log.Printf("download: %v", err)
			return
		}
		log.Printf("download: saved %s", path)
		revealInFolder(path)
	}()
	return true
}

func saveDownloadMessage(dir, raw string) (string, error) {
	var msg downloadMessage
	if err := json.Unmarshal([]byte(raw), &msg); err != nil {
		return "", fmt.Errorf("bad message: %w", err)
	}
	data, err := base64.StdEncoding.DecodeString(msg.Data)
	if err != nil {
		return "", fmt.Errorf("bad file data: %w", err)
	}
	return saveDownload(dir, msg.Name, data)
}

func downloadsDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return os.TempDir()
	}
	return filepath.Join(home, "Downloads")
}

// saveDownload writes data into dir under name, made safe and unique like a
// browser does: "a.zip", then "a (1).zip", "a (2).zip", …
func saveDownload(dir, name string, data []byte) (string, error) {
	name = safeDownloadName(name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	for i := 0; i < 1000; i++ {
		candidate := name
		if i > 0 {
			candidate = fmt.Sprintf("%s (%d)%s", stem, i, ext)
		}
		path := filepath.Join(dir, candidate)
		f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		_, werr := f.Write(data)
		cerr := f.Close()
		if err := errors.Join(werr, cerr); err != nil {
			_ = os.Remove(path)
			return "", err
		}
		return path, nil
	}
	return "", fmt.Errorf("no free name for %s in %s", name, dir)
}

// safeDownloadName keeps the base name only, without path separators or
// characters Windows and Finder refuse, and never empty or hidden.
func safeDownloadName(name string) string {
	name = strings.ReplaceAll(name, "\\", "/")
	name = name[strings.LastIndex(name, "/")+1:]
	name = strings.Map(func(r rune) rune {
		if r < 0x20 || strings.ContainsRune(`<>:"|?*`, r) {
			return '_'
		}
		return r
	}, name)
	name = strings.TrimLeft(strings.TrimSpace(name), ".")
	if name == "" {
		return "download"
	}
	return name
}

// revealInFolder shows path selected in Finder or Explorer.
func revealInFolder(path string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", "-R", path)
	case "windows":
		cmd = exec.Command("explorer", "/select,", path)
	default:
		return
	}
	if err := cmd.Start(); err != nil {
		log.Printf("download: reveal %s: %v", path, err)
	}
}
