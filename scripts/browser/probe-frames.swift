// Can Qiao reach a sign-in form inside a cross-origin frame (browserhub frames.go)? Checks the
// three things the password card relies on, in a WKWebView set up like a Browser tab's:
//   1. a script in the agent's content world, injected into every frame, reports a frame the top
//      page cannot read, with its WKFrameInfo; a page script cannot post as it;
//   2. callAsyncJavaScript inFrame: that WKFrameInfo runs code inside the frame;
//   3. a virtual click at "frame offset + box centre" focuses the box (a trusted click) and
//      insertText types into it.
// Serves the top page and the frame from two origins (127.0.0.1 and localhost) itself:
//
//   swift scripts/browser/probe-frames.swift
//
// Good: every line ends in "ok".
import AppKit
import Network
import WebKit

let top = """
<!doctype html><html><body style="margin:0">
<div style="height:40px">App Store Connect (top)</div>
<iframe src="http://localhost:PORT/login.html" style="width:400px;height:300px;border:2px solid #000;margin-left:30px"></iframe>
</body></html>
"""
let login = """
<!doctype html><html><body style="margin:0">
<input id="user" placeholder="Apple ID" style="position:absolute;left:20px;top:30px;width:200px;height:30px">
<input id="pw" type="password" style="position:absolute;left:20px;top:100px;width:200px;height:30px">
<script>
const pw = document.getElementById("pw");
pw.addEventListener("click", (e) => { pw.dataset.clicked = String(e.isTrusted); });
document.body.dataset.spoof = typeof (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.qiaoFrame);
</script>
</body></html>
"""

// A tiny HTTP server: /top.html and /login.html.
let listener = try! NWListener(using: .tcp, on: .any)
listener.newConnectionHandler = { conn in
	conn.start(queue: .main)
	conn.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, _, _ in
		let req = String(data: data ?? Data(), encoding: .utf8) ?? ""
		let port = listener.port!.rawValue
		let body = (req.hasPrefix("GET /login.html") ? login : top.replacingOccurrences(of: "PORT", with: String(port))).data(using: .utf8)!
		let head = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
		conn.send(content: head.data(using: .utf8)! + body, completion: .contentProcessed { _ in conn.cancel() })
	}
}
listener.start(queue: .main)

let frameScript = """
(() => {
if (window === window.top) return;
try { void window.top.document.title; return; } catch (e) {}
const id = Math.random().toString(36).slice(2);
try { window.webkit.messageHandlers.qiaoFrame.postMessage({ id, href: location.href, gone: false }); } catch (e) {}
})();
"""

final class Probe: NSObject, WKScriptMessageHandler {
	var frame: WKFrameInfo?
	var href = ""
	func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
		if frame == nil, !m.frameInfo.isMainFrame {
			frame = m.frameInfo
			href = ((m.body as? [String: Any])?["href"] as? String) ?? ""
		}
	}
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let world = WKContentWorld.world(name: "qiao-agent")
let probe = Probe()
let config = WKWebViewConfiguration()
config.userContentController.addUserScript(WKUserScript(source: frameScript, injectionTime: .atDocumentEnd, forMainFrameOnly: false, in: world))
config.userContentController.add(probe, contentWorld: world, name: "qiaoFrame")
let window = NSWindow(contentRect: NSRect(x: -3000, y: 0, width: 800, height: 600), styleMask: [.borderless], backing: .buffered, defer: false)
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: config)
window.contentView = view
window.orderFrontRegardless()

func report(_ name: String, _ good: Bool, _ detail: Any = "") {
	print("\(name): \(detail) \(good ? "ok" : "FAILED")")
}
func js(_ code: String, in frame: WKFrameInfo?, _ done: @escaping (Any?) -> Void) {
	view.callAsyncJavaScript(code, arguments: [:], in: frame, in: world) { result in
		switch result {
		case .success(let v): done(v)
		case .failure(let e): print("js error: \(e)"); done(nil)
		}
	}
}
func after(_ s: Double, _ fn: @escaping () -> Void) { DispatchQueue.main.asyncAfter(deadline: .now() + s, execute: fn) }
var eventNumber = 0
func mouse(_ type: NSEvent.EventType, _ css: NSPoint) -> NSEvent {
	let local = view.isFlipped ? css : NSPoint(x: css.x, y: view.bounds.height - css.y)
	eventNumber += 1
	return NSEvent.mouseEvent(with: type, location: view.convert(local, to: nil), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, eventNumber: eventNumber, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0)!
}

after(0.3) {
	view.load(URLRequest(url: URL(string: "http://127.0.0.1:\(listener.port!.rawValue)/top.html")!))
}
after(4) {
	guard let frame = probe.frame else {
		report("1 frame reported itself", false, "no report")
		exit(1)
	}
	report("1 frame reported itself", probe.href.contains("localhost"), probe.href)
	js("const r = document.getElementById('pw').getBoundingClientRect(); return { href: location.href, x: r.left + r.width / 2, y: r.top + r.height / 2, spoof: document.body.dataset.spoof };", in: frame) { v in
		let inFrame = v as? [String: Any] ?? [:]
		report("2 script runs inside the frame", (inFrame["href"] as? String ?? "").contains("localhost"), inFrame["href"] ?? "nil")
		report("1b page script cannot post as the agent", (inFrame["spoof"] as? String) == "undefined", inFrame["spoof"] ?? "nil")
		js("const f = document.querySelector('iframe'); const r = f.getBoundingClientRect(); const s = getComputedStyle(f); return { x: r.left + parseFloat(s.borderLeftWidth), y: r.top + parseFloat(s.borderTopWidth) };", in: nil) { v in
			let box = v as? [String: Any] ?? [:]
			let p = NSPoint(x: (box["x"] as? Double ?? 0) + (inFrame["x"] as? Double ?? 0), y: (box["y"] as? Double ?? 0) + (inFrame["y"] as? Double ?? 0))
			window.makeFirstResponder(view)
			view.mouseDown(with: mouse(.leftMouseDown, p))
			view.mouseUp(with: mouse(.leftMouseUp, p))
			after(0.4) {
				(view as AnyObject as! NSTextInputClient).insertText("s3cret", replacementRange: NSRange(location: NSNotFound, length: 0))
				after(0.4) {
					js("const pw = document.getElementById('pw'); return { value: pw.value, focused: document.activeElement === pw, clicked: pw.dataset.clicked ?? '' };", in: frame) { v in
						let got = v as? [String: Any] ?? [:]
						report("3a virtual click focuses the box (trusted)", (got["focused"] as? Bool) == true && (got["clicked"] as? String) == "true", "point \(p) focused=\(got["focused"] ?? "nil") clicked=\(got["clicked"] ?? "nil")")
						report("3b typing lands in the box", (got["value"] as? String) == "s3cret", got["value"] ?? "nil")
						exit(0)
					}
				}
			}
		}
	}
}
app.run()
