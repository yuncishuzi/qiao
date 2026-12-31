// Does the Browser tab's drag (browser_agent.go drag → dragFrom: in
// browser_darwin.go) work, and does it set off HTML5 drag and drop? Loads a
// local page into a WKWebView and drives it with the same shape of events
// the virtual mouse sends, handed straight to the view (no window routing,
// no focus taken): mouseMoved to the start, mouseDown, mouseDragged × N
// (NSEventTypeLeftMouseDragged, buttonNumber 0, pressure 1) along the way,
// mouseUp at the end.
//
// Two drags, one after the other:
//   1. an <input type=range> from 20 % to 80 % of its width (value 20 at
//      the start): sliderAfter near 80 means the drag works; still 20 means
//      the page only saw the press;
//   2. a draggable=true box onto a drop zone: dragstartFired / dropFired say
//      whether HTML5 drag and drop starts and lands from these events.
// Prints one JSON object with both and the page's event counts, then quits
// (about 5 seconds).
//
//   swiftc -O scripts/browser/probe-drag.swift -o /tmp/probe-drag && /tmp/probe-drag
import AppKit
import WebKit

let page = """
<!doctype html><html><head><style>
body { margin: 0; font: 14px -apple-system; -webkit-user-select: none; user-select: none }
#r { position: absolute; left: 40px; top: 40px; width: 400px; margin: 0 }
#box { position: absolute; left: 40px; top: 150px; width: 80px; height: 80px; background: #4a8 }
#zone { position: absolute; left: 300px; top: 140px; width: 180px; height: 120px; border: 2px dashed #888 }
</style></head><body>
<input type="range" id="r" min="0" max="100" value="20">
<div id="box" draggable="true">drag me</div>
<div id="zone">drop here</div>
<script>
let counts = {}, trusted = {};
const bump = (k) => { counts[k] = (counts[k] || 0) + 1; };
for (const type of ["mousedown", "mousemove", "mouseup", "pointerdown", "pointermove", "pointerup", "click"]) {
  addEventListener(type, (e) => {
    bump(type);
    if (type === "mousemove" && (e.buttons & 1)) bump("mousemoveWithButton");
    trusted[type] = e.isTrusted;
  }, true);
}
const r = document.getElementById("r");
r.addEventListener("input", () => bump("sliderInput"));
r.addEventListener("change", () => bump("sliderChange"));
const box = document.getElementById("box"), zone = document.getElementById("zone");
let dragstartFired = false, dropFired = false;
box.addEventListener("dragstart", (e) => { dragstartFired = true; bump("dragstart"); e.dataTransfer.setData("text/plain", "box"); });
box.addEventListener("dragend", () => bump("dragend"));
zone.addEventListener("dragenter", (e) => { e.preventDefault(); bump("dragenter"); });
zone.addEventListener("dragover", (e) => { e.preventDefault(); bump("dragover"); });
zone.addEventListener("drop", (e) => { e.preventDefault(); dropFired = true; bump("drop"); });
window.__rects = () => {
  const g = (el) => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; };
  return JSON.stringify({ r: g(r), box: g(box), zone: g(zone) });
};
window.__take = () => {
  const out = JSON.stringify({ slider: Number(r.value), dragstartFired, dropFired, counts, trusted });
  counts = {}; trusted = {};
  return out;
};
</script></body></html>
"""

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 560, height: 320), configuration: WKWebViewConfiguration())
let window = NSWindow(contentRect: NSRect(x: 120, y: 120, width: 560, height: 320), styleMask: [.titled], backing: .buffered, defer: false)
window.isReleasedWhenClosed = false
window.title = "probe-drag"
window.contentView = web
window.orderFront(nil)

var result: [String: Any] = ["macOS": ProcessInfo.processInfo.operatingSystemVersionString, "sliderBefore": 20]
var eventNumber = 0

func finish() {
    let data = try! JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
    print(String(data: data, encoding: .utf8)!)
    exit(0)
}

func after(_ seconds: Double, _ block: @escaping () -> Void) {
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: block)
}

// CSS pixels from the view's top-left → the window's coordinates (what
// windowPoint: does in browser_darwin.go).
func windowPoint(_ css: NSPoint) -> NSPoint {
    web.convert(NSPoint(x: css.x, y: web.isFlipped ? css.y : web.bounds.height - css.y), to: nil)
}

func send(_ type: NSEvent.EventType, _ css: NSPoint, clicks: Int, pressure: Float) {
    eventNumber += 1
    guard let e = NSEvent.mouseEvent(with: type, location: windowPoint(css), modifierFlags: [],
                                     timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                                     context: nil, eventNumber: eventNumber, clickCount: clicks, pressure: pressure) else { return }
    switch type {
    case .mouseMoved: web.mouseMoved(with: e)
    case .leftMouseDown: web.mouseDown(with: e)
    case .leftMouseDragged:
        result["draggedButtonNumber"] = e.buttonNumber
        web.mouseDragged(with: e)
    case .leftMouseUp: web.mouseUp(with: e)
    default: break
    }
}

func lerp(_ a: NSPoint, _ b: NSPoint, _ s: Double) -> NSPoint {
    NSPoint(x: a.x + (b.x - a.x) * s, y: a.y + (b.y - a.y) * s)
}

// The virtual mouse's drag: travel to from, press, hold a moment, steps
// dragged moves over duration with a slow start and end (minimum-jerk, as
// qiaoMousePath times its samples), release at to.
func drag(from a: NSPoint, to b: NSPoint, steps: Int = 12, duration: Double = 0.5, done: @escaping () -> Void) {
    let start = NSPoint(x: a.x + 60, y: a.y + 50)
    for k in 1...6 {
        let s = Double(k) / 6
        after(s * 0.15) { send(.mouseMoved, lerp(start, a, s), clicks: 0, pressure: 0) }
    }
    var t = 0.15 + 0.06
    after(t) { send(.leftMouseDown, a, clicks: 1, pressure: 1) }
    t += 0.08
    for k in 1...steps {
        let s = Double(k) / Double(steps)
        let eased = s * s * s * (10 - 15 * s + 6 * s * s)
        let p = k == steps ? b : lerp(a, b, eased)
        after(t + s * duration) { send(.leftMouseDragged, p, clicks: 1, pressure: 1) }
    }
    t += duration + 0.06
    after(t) { send(.leftMouseUp, b, clicks: 1, pressure: 0) }
    after(t + 0.5, done)
}

func take(_ key: String, then: @escaping ([String: Any]) -> Void) {
    web.evaluateJavaScript("__take()") { value, _ in
        let parsed = (value as? String).flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [String: Any] ?? [:]
        result[key] = parsed
        then(parsed)
    }
}

final class Loaded: NSObject, WKNavigationDelegate {
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        web.evaluateJavaScript("__rects()") { value, _ in
            guard let text = value as? String,
                  let rects = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: [Double]],
                  let r = rects["r"], let box = rects["box"], let zone = rects["zone"] else {
                result["error"] = "page did not report its layout"
                finish()
                return
            }
            let y = r[1] + r[3] / 2
            let sliderFrom = NSPoint(x: r[0] + r[2] * 0.2, y: y)
            let sliderTo = NSPoint(x: r[0] + r[2] * 0.8, y: y)
            drag(from: sliderFrom, to: sliderTo) {
                take("sliderEvents") { got in
                    result["sliderAfter"] = got["slider"] ?? NSNull()
                    let boxAt = NSPoint(x: box[0] + box[2] / 2, y: box[1] + box[3] / 2)
                    let zoneAt = NSPoint(x: zone[0] + zone[2] / 2, y: zone[1] + zone[3] / 2)
                    drag(from: boxAt, to: zoneAt) {
                        // HTML5 drag and drop may still be settling; give it a moment.
                        after(0.8) {
                            take("html5Events") { got in
                                result["dragstartFired"] = got["dragstartFired"] ?? false
                                result["dropFired"] = got["dropFired"] ?? false
                                finish()
                            }
                        }
                    }
                }
            }
        }
    }
}

let loaded = Loaded()
web.navigationDelegate = loaded
web.loadHTMLString(page, baseURL: URL(string: "https://probe.example/"))
// However it goes, report and quit.
after(15) {
    result["error"] = result["error"] ?? "timed out"
    finish()
}
app.run()
