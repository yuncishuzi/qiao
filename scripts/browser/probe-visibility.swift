// Can a Browser tab run unattended, out of sight, and still look to the
// page like a page someone is looking at? Loads one test page into
// WKWebViews placed in different "not on screen" ways and prints what each
// page reports: visibilityState, requestAnimationFrame per second, the
// longest gap of a 100 ms timer, focus events, and whether a click handed
// straight to the view (Qiao's virtual mouse) arrives as a trusted click.
//
// Runs as a background (accessory) app that never comes to the front, as
// Qiao would during a scheduled run. Takes about 10 seconds; give a number
// of seconds to run longer and print every 5 s, so you can switch Spaces,
// put another app in full screen, or lock the screen while it runs:
//
//   swift scripts/browser/probe-visibility.swift
//   swift scripts/browser/probe-visibility.swift 40
//
// Good for unattended work: visibility "visible", rAF near 60, timer gap
// near 100 ms, trustedClicks [true].
import AppKit
import WebKit

let page = """
<!doctype html><html><body style="margin:0;height:2000px">
<button id="b" style="position:absolute;left:20px;top:20px;width:200px;height:60px">click me</button>
<script>
let frames = 0; const clicks = []; const events = [];
(function tick() { frames++; requestAnimationFrame(tick); })();
document.getElementById("b").addEventListener("click", (e) => clicks.push(e.isTrusted));
addEventListener("focus", () => events.push("focus"));
addEventListener("blur", () => events.push("blur"));
document.addEventListener("visibilitychange", () => events.push("vis:" + document.visibilityState));
let last = performance.now(); let gap = 0;
setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; }, 100);
setInterval(() => {
  webkit.messageHandlers.probe.postMessage(JSON.stringify({
    visibility: document.visibilityState, hasFocus: document.hasFocus(),
    rafPerSec: frames, timerMaxGapMs: Math.round(gap), trustedClicks: clicks.slice(), events: events.slice(),
  }));
  frames = 0; gap = 0;
}, 1000);
</script></body></html>
"""

final class Probe: NSObject, WKScriptMessageHandler {
    let name: String
    var last = "(no report)"
    init(_ name: String) { self.name = name }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if let body = message.body as? String { last = body }
    }
}

struct Case {
    let probe: Probe
    let window: NSWindow
    let web: WKWebView
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
var cases: [Case] = []

func make(_ name: String, _ place: (NSWindow, WKWebView) -> Void) {
    let probe = Probe(name)
    let config = WKWebViewConfiguration()
    config.userContentController.add(probe, name: "probe")
    let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 400, height: 300), configuration: config)
    let window = NSWindow(contentRect: NSRect(x: 80 + CGFloat(cases.count) * 30, y: 80, width: 400, height: 300),
                          styleMask: [.titled], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.title = name
    window.contentView = web
    web.loadHTMLString(page, baseURL: URL(string: "https://probe.example/"))
    place(window, web)
    cases.append(Case(probe: probe, window: window, web: web))
}

let offscreen = NSPoint(x: -20000, y: -20000)

func occlusion(_ v: WKWebView, _ on: Bool) -> Bool {
    guard v.responds(to: Selector(("_setWindowOcclusionDetectionEnabled:"))) else { return false }
    v.setValue(on, forKey: "windowOcclusionDetectionEnabled")
    return true
}

// The parking window's settings, one by one: G0 is what 9b65bb1 shipped
// (hidden from the start in the 2026-11-02 run); H is what Qiao uses now.
func parking(_ w: NSWindow, borderless: Bool = true, flags: Bool = true, front: Bool = true) {
    if borderless { w.styleMask = [.borderless] }
    if flags { w.collectionBehavior = [.canJoinAllSpaces, .transient, .ignoresCycle] }
    w.canHide = false
    w.ignoresMouseEvents = true
    w.setFrameOrigin(offscreen)
    if front { w.orderFront(nil) } else { w.orderBack(nil) }
}

make("A 正常可见窗口（对照组）") { w, _ in w.orderFront(nil) }
make("B 窗口挪到屏幕外") { w, _ in w.setFrameOrigin(offscreen); w.orderFront(nil) }
make("F 屏幕外 + 关掉遮挡检测（私有开关）") { w, v in
    if !occlusion(v, false) { w.title = "F（没有该私有开关）" }
    w.setFrameOrigin(offscreen)
    w.orderFront(nil)
}
make("G0 上一版停车窗口（无边框、所有桌面、orderBack）") { w, _ in parking(w, front: false) }
make("G1 同 G0，但 orderFront") { w, _ in parking(w) }
make("G2 同 G1，去掉所有桌面 / transient 标志") { w, _ in parking(w, flags: false) }
make("G3 同 G1，但用带标题栏的窗口") { w, _ in parking(w, borderless: false) }
make("H 现在的停车窗口（G1 + 关掉遮挡检测）") { w, v in _ = occlusion(v, false); parking(w) }
make("H0 G0 + 关掉遮挡检测") { w, v in _ = occlusion(v, false); parking(w, front: false) }

// After 4 s: a click handed straight to each view, as Qiao's virtual mouse
// does (no window routing, no focus taken), at the button's centre.
DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
    for c in cases {
        let web = c.web
        let inView = NSPoint(x: 120, y: web.isFlipped ? 50 : web.bounds.height - 50)
        let at = web.convert(inView, to: nil)
        let now = ProcessInfo.processInfo.systemUptime
        if let down = NSEvent.mouseEvent(with: .leftMouseDown, location: at, modifierFlags: [], timestamp: now,
                                         windowNumber: c.window.windowNumber, context: nil, eventNumber: 1,
                                         clickCount: 1, pressure: 1),
           let up = NSEvent.mouseEvent(with: .leftMouseUp, location: at, modifierFlags: [], timestamp: now + 0.05,
                                       windowNumber: c.window.windowNumber, context: nil, eventNumber: 2,
                                       clickCount: 1, pressure: 0) {
            web.mouseDown(with: down)
            web.mouseUp(with: up)
        }
    }
}

func report() {
    print("app active: \(NSApp.isActive)  macOS \(ProcessInfo.processInfo.operatingSystemVersionString)")
    for c in cases {
        print("\(c.probe.name)\n    \(c.probe.last)")
    }
}

let seconds = CommandLine.arguments.count > 1 ? Double(CommandLine.arguments[1]) ?? 9 : 9
if seconds > 10 {
    var at = 5.0
    while at < seconds {
        let t = at
        DispatchQueue.main.asyncAfter(deadline: .now() + t) { print("--- \(Int(t)) s"); report() }
        at += 5
    }
}
// At the end: print the last report of each and quit.
DispatchQueue.main.asyncAfter(deadline: .now() + seconds) {
    print("--- end")
    report()
    exit(0)
}

app.run()
