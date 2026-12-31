package app

import "strconv"

// cloudGateJS caps the harness page's calls that dsh forwards to the cloud
// at cloudGateSlots in flight; the rest wait in the page, outside the
// WebView's connection pool.
//
// A WebView opens at most 6 HTTP/1.1 connections to dsh, and streams keep
// some of them for good. On a bad network the cloud calls (other devices
// through the relay: api/remote; the knowledge base and account: /qiao-kb/)
// hang for tens of seconds each, and enough of them at once leave nothing
// for dsh's own calls (Agent mode, settings…), which then wait too
// (2026-12-01). The Bot page's local calls take the shell's lane (lane.go)
// and do not need a connection at all.
//
// Each kind has slots of its own (2026-12-07): with another computer open,
// its relay reads filled both slots for tens of seconds each, and the account
// in Settings (/qiao-kb/) waited behind them and never loaded. Those reads
// now take the shell's lane too; the remote kind here only catches what still
// comes over HTTP (no lane, an answer too big for it, file downloads).
//
// A slot frees when the answer's headers arrive (or the call fails): a
// caller that never reads the body cannot hold it. A call still waiting
// after cloudGateHoldMs gives its slot up too (it goes on, outside the cap):
// a relay read may hang for 2 minutes and the /qiao-kb/ proxy for 5, and two
// of those must not stop every other cloud call that long. Streams
// (api/remote/events) and anything else pass through untouched.
const (
	cloudGateSlots  = 2
	cloudGateHoldMs = 15000
)

var cloudGateJS = `(function(){
  if (window.__qiaoCloudGate || typeof window.fetch !== "function") return;
  var native = window.fetch, slots = ` + strconv.Itoa(cloudGateSlots) + `, hold = ` + strconv.Itoa(cloudGateHoldMs) + `;
  var kinds = { remote: { busy: 0, queue: [] }, kb: { busy: 0, queue: [] } };
  function cloudKind(input){
    var raw = typeof input === "string" ? input : input && typeof input.url === "string" ? input.url : String(input);
    var u;
    try { u = new URL(raw, location.href); } catch (e) { return null; }
    if (u.origin !== location.origin) return null;
    var p = u.pathname;
    if (p === "/api/remote/events" || p.indexOf("/api/remote/events/") === 0) return null;
    if (p === "/api/remote" || p.indexOf("/api/remote/") === 0) return kinds.remote;
    return p.indexOf("/qiao-kb/") === 0 ? kinds.kb : null;
  }
  function next(kind){
    while (kind.busy < slots && kind.queue.length > 0) {
      var run = kind.queue.shift();
      if (run) run();
    }
  }
  function gated(kind, input, init){
    var queue = kind.queue;
    var signal = init && init.signal || (input && typeof input === "object" && input.signal) || null;
    return new Promise(function(resolve, reject){
      var started = false, entry;
      function start(){
        started = true;
        kind.busy++;
        var freed = false;
        var timer = setTimeout(function(){ free(); }, hold);
        function free(){ if (freed) return; freed = true; clearTimeout(timer); kind.busy--; next(kind); }
        var p;
        try { p = native.call(window, input, init); } catch (e) { free(); reject(e); return; }
        p.then(function(r){ free(); resolve(r); }, function(e){ free(); reject(e); });
      }
      if (signal && signal.aborted) { reject(signal.reason !== undefined ? signal.reason : new DOMException("Aborted", "AbortError")); return; }
      entry = start;
      queue.push(entry);
      if (signal) signal.addEventListener("abort", function(){
        if (started) return;
        var i = queue.indexOf(entry);
        if (i >= 0) queue.splice(i, 1);
        reject(signal.reason !== undefined ? signal.reason : new DOMException("Aborted", "AbortError"));
      }, { once: true });
      next(kind);
    });
  }
  window.fetch = function(input, init){
    var kind = cloudKind(input);
    return kind ? gated(kind, input, init) : native.call(window, input, init);
  };
  window.__qiaoCloudGate = {
    slots: slots,
    inFlight: function(){ return kinds.remote.busy + kinds.kb.busy; },
    waiting: function(){ return kinds.remote.queue.length + kinds.kb.queue.length; }
  };
})();`
