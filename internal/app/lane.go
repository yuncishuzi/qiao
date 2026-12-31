package app

// The local lane: the harness page's own Bot calls (api/bot: reading a chat,
// sending, the sidebar previews…) and its calls to other devices (api/remote:
// another computer's team through the relay) go through the shell instead of
// the WebView's HTTP stack.
//
// Why: a WebView opens at most 6 HTTP/1.1 connections to one host, and the
// page keeps several of them busy for good (the Bot feed, api/remote/events,
// dsh's own streams). The rest carry everything else, including calls dsh
// forwards to the cloud (other devices' chats through the relay, team sync,
// the user's memory). On a bad network those sit for tens of seconds, and a
// purely local read, such as opening a Bot's chat, queues behind them inside
// the WebView: the page stays on 「正在读取聊天记录…」 although dsh would answer
// in milliseconds (2026-12-01).
//
// Here the page posts "qiao:lane:" + {id, path, body}; the shell POSTs the body
// to dsh itself (its own connections, no per-host cap) and hands the answer
// back as window.__qiaoLaneReply(id, status, text, code). laneJS is the page
// half. The shell signs in to dsh on its own with the launch URL's token, the
// way the window does, and keeps the cookie for that dsh process.
//
// Only the harness page's main frame, at dsh's own origin, may use it, and only
// for the paths in lanePaths: a page in a Browser tab or an iframe cannot reach
// dsh through the shell.

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	lanePrefix       = "qiao:lane:"
	laneCancelPrefix = "qiao:lane-cancel:"

	// laneTimeout bounds one call, waiting for a slot included. Above the
	// slowest api/bot call: an image edit waits up to 3 minutes for the
	// knowledge base (dsh-qiao-kb/lib/image-edit.js).
	laneTimeout = 5 * time.Minute
	// laneMaxReply is the largest answer handed back through the page's
	// script runner; a bigger one (an attachment's bytes, say) is refused
	// with laneTooLarge and the page asks over HTTP instead.
	laneMaxReply = 8 << 20
	// laneMaxBody caps what the page may post (a message's text, not
	// uploads: those go over HTTP with progress).
	laneMaxBody = 8 << 20
	// laneSlots bounds the api/bot calls in flight at once.
	laneSlots = 32
	// laneRemoteSlots bounds the api/remote calls in flight at once, in a
	// pool of their own: a relay read may hang for 2 minutes, and a pile of
	// those must not hold up the page's local calls. Not tighter than the
	// local pool: dsh-qiao-remote already orders each device's frames, and a
	// small cap would leave a chat just opened waiting behind hung sidebar
	// reads, with the wait counted against laneTimeout.
	laneRemoteSlots = 32
)

// Reply codes besides an HTTP status. laneUnavailable means dsh never got the
// call (no dsh yet, sign-in failed), so the page may send it over HTTP;
// laneTooLarge means dsh answered but the answer is too big for the lane;
// laneFailed means the call may have reached dsh, so it is not repeated.
const (
	laneUnavailable = "unavailable"
	laneTooLarge    = "too-large"
	laneFailed      = "failed"
)

// lanePaths are the routes the lane carries, relative to dsh's page, and how
// many calls of each may be in flight.
//
// api/remote joined on 2026-12-07: with another computer open, its reads went
// over the WebView's HTTP and through the page's cloud gate (cloudgate.go),
// two at a time, each up to tens of seconds over a slow relay. Everything else
// the gate covers (the account in Settings, the knowledge base) queued behind
// them and never loaded.
var lanePaths = map[string]int{"api/bot": laneSlots, "api/remote": laneRemoteSlots}

type laneRequest struct {
	ID   string `json:"id"`
	Path string `json:"path"`
	Body string `json:"body"`
}

type laneReply struct {
	status int
	text   string
	code   string
}

// laneCall is one call in flight, by its page id.
type laneCall struct{ cancel context.CancelFunc }

type localLane struct {
	mu      sync.Mutex
	page    *url.URL // dsh's page, without the token
	signIn  string   // the launch URL: the page with ?token=
	client  *http.Client
	signed  bool
	cancels map[string]*laneCall
	slots   map[string]chan struct{} // by path (lanePaths)
	// streamSlots bounds the streams open at once (lane_stream.go).
	streamSlots chan struct{}
	// streams are the open streams by id, and streamPage the page (the id's
	// prefix) that opened them: a reloaded page's first stream closes the old
	// page's, which a quiet feed would otherwise keep open for good.
	streams    map[string]*laneCall
	streamPage string
	eval       func(win application.Window, js string)
}

func newLocalLane() *localLane {
	slots := map[string]chan struct{}{}
	for path, n := range lanePaths {
		slots[path] = make(chan struct{}, n)
	}
	return &localLane{
		cancels:     map[string]*laneCall{},
		slots:       slots,
		streamSlots: make(chan struct{}, laneStreamSlots),
		streams:     map[string]*laneCall{},
		eval: func(win application.Window, js string) {
			if browserNativeImpl != nil && win != nil {
				browserNativeImpl.evalHost(win, js)
			}
		},
	}
}

// hostLane serves the harness window; app.go points it at each dsh it starts.
var hostLane = newLocalLane()

// setURL takes dsh's launch URL (the authenticated one the window opens). A new
// dsh (restart, update) gets a fresh sign-in.
func (l *localLane) setURL(launch string) {
	u, err := url.Parse(launch)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return
	}
	page := *u
	page.RawQuery = ""
	page.Fragment = ""
	jar, _ := cookiejar.New(nil)
	l.mu.Lock()
	defer l.mu.Unlock()
	l.page = &page
	l.signIn = launch
	l.signed = false
	// A new dsh: the old one's streams are dead or about to be.
	for id, call := range l.streams {
		call.cancel()
		delete(l.streams, id)
	}
	l.client = &http.Client{
		Jar: jar,
		// The sign-in answers 303 with the cookie; following it is not needed.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		// Straight to dsh on loopback, never through a proxy from the
		// environment.
		Transport: &http.Transport{Proxy: nil, MaxIdleConnsPerHost: laneSlots + laneRemoteSlots, IdleConnTimeout: time.Minute},
	}
}

// handle takes a lane message from a window. It reports whether the message
// was one, handled or refused.
func (l *localLane) handle(win application.Window, origin *application.OriginInfo, message string) bool {
	if id, ok := strings.CutPrefix(message, laneCancelPrefix); ok {
		if !l.fromPage(origin) {
			return true
		}
		l.mu.Lock()
		call := l.cancels[id]
		l.mu.Unlock()
		if call != nil {
			call.cancel()
		}
		return true
	}
	if raw, ok := strings.CutPrefix(message, laneStreamPrefix); ok {
		if !l.fromPage(origin) {
			log.Printf("lane: refused a stream from %q", originText(origin))
			return true
		}
		l.handleStream(win, raw)
		return true
	}
	raw, ok := strings.CutPrefix(message, lanePrefix)
	if !ok {
		return false
	}
	var req laneRequest
	if err := json.Unmarshal([]byte(raw), &req); err != nil || !validLaneID(req.ID) {
		log.Printf("lane: ignored a malformed request")
		return true
	}
	// Another sender gets no answer: the reply would run in the main frame
	// and could settle (or send over HTTP again) a call of the page's own.
	if !l.fromPage(origin) {
		log.Printf("lane: refused a request from %q", originText(origin))
		return true
	}
	slots := l.slots[req.Path]
	if slots == nil {
		l.reply(win, req.ID, laneReply{code: laneUnavailable, text: "not a lane path"})
		return true
	}
	if len(req.Body) > laneMaxBody {
		l.reply(win, req.ID, laneReply{code: laneUnavailable, text: "body too large for the lane"})
		return true
	}
	ctx, cancel := context.WithTimeout(context.Background(), laneTimeout)
	call := &laneCall{cancel: cancel}
	l.mu.Lock()
	if old := l.cancels[req.ID]; old != nil {
		old.cancel()
	}
	l.cancels[req.ID] = call
	l.mu.Unlock()
	go func() {
		defer func() {
			l.mu.Lock()
			if l.cancels[req.ID] == call {
				delete(l.cancels, req.ID)
			}
			l.mu.Unlock()
			cancel()
		}()
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			// Never reached dsh: the page may send it over HTTP.
			if ctx.Err() == context.DeadlineExceeded {
				l.reply(win, req.ID, laneReply{code: laneUnavailable, text: "lane busy"})
			}
			return
		}
		defer func() { <-slots }()
		r := l.do(ctx, req.Path, req.Body)
		if ctx.Err() == context.Canceled {
			return // the page stopped waiting
		}
		l.reply(win, req.ID, r)
	}()
	return true
}

// fromPage reports whether a message came from dsh's page in the main frame.
// WebKit tells which frame posted; WebView2 only delivers main-frame messages
// to the window's handler, and gives both the sender's and the top page's URL.
func (l *localLane) fromPage(origin *application.OriginInfo) bool {
	if origin == nil {
		return false
	}
	l.mu.Lock()
	page := l.page
	l.mu.Unlock()
	if page == nil {
		return false
	}
	same := func(raw string) bool {
		u, err := url.Parse(raw)
		return err == nil && u.Scheme == page.Scheme && u.Host == page.Host
	}
	if !same(origin.Origin) {
		return false
	}
	if runtime.GOOS == "windows" {
		return origin.TopOrigin == "" || same(origin.TopOrigin)
	}
	return origin.IsMainFrame
}

func originText(origin *application.OriginInfo) string {
	if origin == nil {
		return ""
	}
	if u, err := url.Parse(origin.Origin); err == nil {
		return u.Scheme + "://" + u.Host
	}
	return ""
}

// do POSTs body to dsh's path, signing in first (and once more when dsh no
// longer takes the cookie).
func (l *localLane) do(ctx context.Context, path, body string) laneReply {
	l.mu.Lock()
	page, client := l.page, l.client
	l.mu.Unlock()
	if page == nil || client == nil {
		return laneReply{code: laneUnavailable, text: "dsh is not running"}
	}
	target := page.ResolveReference(&url.URL{Path: path})
	for attempt := 0; ; attempt++ {
		if err := l.ensureSignedIn(ctx, client); err != nil {
			return laneReply{code: laneUnavailable, text: err.Error()}
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, target.String(), strings.NewReader(body))
		if err != nil {
			return laneReply{code: laneUnavailable, text: err.Error()}
		}
		req.Header.Set("content-type", "application/json")
		resp, err := client.Do(req)
		if err != nil {
			// Not knowing whether dsh got it, the page does not send it again.
			return laneReply{code: laneFailed, text: err.Error()}
		}
		if resp.StatusCode == http.StatusUnauthorized && attempt == 0 {
			// dsh refused the cookie before reading the call: sign in again.
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
			resp.Body.Close()
			l.mu.Lock()
			if l.client == client {
				l.signed = false
			}
			l.mu.Unlock()
			continue
		}
		data, err := io.ReadAll(io.LimitReader(resp.Body, laneMaxReply+1))
		resp.Body.Close()
		if err != nil {
			return laneReply{code: laneFailed, text: err.Error()}
		}
		if len(data) > laneMaxReply {
			return laneReply{code: laneTooLarge, text: "answer too large for the lane"}
		}
		return laneReply{status: resp.StatusCode, text: string(data)}
	}
}

func (l *localLane) ensureSignedIn(ctx context.Context, client *http.Client) error {
	l.mu.Lock()
	signed, signIn := l.signed, l.signIn
	l.mu.Unlock()
	if signed {
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, signIn, nil)
	if err != nil {
		return err
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("sign in to dsh: %w", err)
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	resp.Body.Close()
	if resp.StatusCode != http.StatusSeeOther {
		return fmt.Errorf("sign in to dsh: HTTP %d", resp.StatusCode)
	}
	l.mu.Lock()
	if l.client == client {
		l.signed = true
	}
	l.mu.Unlock()
	return nil
}

func (l *localLane) reply(win application.Window, id string, r laneReply) {
	idJSON, _ := json.Marshal(id)
	textJSON, _ := json.Marshal(r.text)
	codeJSON, _ := json.Marshal(r.code)
	l.eval(win, fmt.Sprintf("window.__qiaoLaneReply&&window.__qiaoLaneReply(%s,%d,%s,%s)", idJSON, r.status, textJSON, codeJSON))
}

// validLaneID keeps ids short and plain: they go back into a script.
func validLaneID(id string) bool {
	if id == "" || len(id) > 64 {
		return false
	}
	for _, c := range id {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_' || c == '.') {
			return false
		}
	}
	return true
}

// laneJS is the page half: window.__qiaoLane.request(path, body, signal)
// resolves to {status, text}, or rejects with an Error whose code is the
// lane's (unavailable, too-large, failed) or an AbortError.
// window.__qiaoLane.stream(path, signal) (lane_stream.go) resolves, once dsh
// answers, to {status, body} where body is a ReadableStream of the bytes; it
// rejects with code unavailable when the shell could not open it, and the body
// errors when the stream breaks. A chunk for an id this page does not know
// (a stream left over from before a reload) is cancelled. Ids carry a
// per-page prefix, so a late answer meant for the page before a reload
// cannot settle a call of this one.
var laneJS = `(function(){
  if (window.__qiaoLane) return;
  var post = null, windows = false;
  try {
    if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
      post = function(m){ window.chrome.webview.postMessage(m); };
      windows = true;
    } else if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.external) {
      post = function(m){ window.webkit.messageHandlers.external.postMessage(m); };
    }
  } catch (e) {}
  if (!post) return;
  var page = Math.random().toString(36).slice(2, 10), seq = 0, waiting = {}, ready = false, streams = {};
  function hello(){ if (windows && !ready) { ready = true; try { post("wails:runtime:ready"); } catch (e0) {} } }
  function forget(id){ try { post("qiao:lane-cancel:" + id); } catch (e) {} }
  window.__qiaoLaneHead = function(id, status){ var s = streams[id]; if (!s) { forget(id); return; } s.head(status); };
  window.__qiaoLaneChunk = function(id, text){ var s = streams[id]; if (!s) { forget(id); return; } s.chunk(text); };
  window.__qiaoLaneEnd = function(id, code, text){ var s = streams[id]; if (!s) return; delete streams[id]; s.end(code, text); };
  window.__qiaoLaneReply = function(id, status, text, code){
    var settle = waiting[id];
    if (!settle) return;
    delete waiting[id];
    settle(status, text, code);
  };
  window.__qiaoLane = {
    request: function(path, body, signal){
      return new Promise(function(resolve, reject){
        if (signal && signal.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
        var id = page + "-" + (++seq);
        waiting[id] = function(status, text, code){
          if (code) { var e = new Error(text || code); e.code = code; reject(e); return; }
          resolve({ status: status, text: text });
        };
        // WebView2: the shell's answers wait for this (Wails' ExecJS).
        hello();
        try { post("qiao:lane:" + JSON.stringify({ id: id, path: path, body: body })); }
        catch (e1) { delete waiting[id]; var e2 = new Error("lane unavailable"); e2.code = "unavailable"; reject(e2); return; }
        if (signal) signal.addEventListener("abort", function(){
          if (!waiting[id]) return;
          delete waiting[id];
          try { post("qiao:lane-cancel:" + id); } catch (e3) {}
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    },
    stream: function(path, signal){
      return new Promise(function(resolve, reject){
        if (signal && signal.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
        if (typeof ReadableStream !== "function" || typeof TextEncoder !== "function") { var u = new Error("lane unavailable"); u.code = "unavailable"; reject(u); return; }
        var id = page + "-s" + (++seq), controller = null, opened = false, encoder = new TextEncoder();
        var body = new ReadableStream({
          start: function(c){ controller = c; },
          cancel: function(){ if (streams[id]) { delete streams[id]; forget(id); } }
        });
        streams[id] = {
          head: function(status){ if (opened) return; opened = true; resolve({ status: status, body: body }); },
          chunk: function(text){ if (opened && text) { try { controller.enqueue(encoder.encode(text)); } catch (e) {} } },
          end: function(code, text){
            var e = null;
            if (code) { e = new Error(text || code); e.code = code; }
            if (!opened) { opened = true; if (!e) { e = new Error("lane stream ended"); e.code = "unavailable"; } reject(e); return; }
            try { if (e) controller.error(e); else controller.close(); } catch (e2) {}
          }
        };
        hello();
        try { post("qiao:lane-stream:" + JSON.stringify({ id: id, path: path })); }
        catch (e1) { delete streams[id]; var e3 = new Error("lane unavailable"); e3.code = "unavailable"; reject(e3); return; }
        if (signal) signal.addEventListener("abort", function(){
          if (!streams[id]) return;
          delete streams[id];
          forget(id);
          var a = new DOMException("Aborted", "AbortError");
          if (!opened) { opened = true; reject(a); } else { try { controller.error(a); } catch (e4) {} }
        }, { once: true });
      });
    }
  };
})();`
