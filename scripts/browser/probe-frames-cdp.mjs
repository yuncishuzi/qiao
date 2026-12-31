// The Windows side of the password card in a cross-origin frame (browser_windows_frames.go), on
// Chrome's DevTools protocol, which WebView2 speaks: the page auto-attaches the frame's target as a
// flat session; an isolated world made in that session runs code in the frame; a mouse event on
// the page at "frame offset + box centre" focuses the box and Input.insertText types into it.
// Serves the top page and the frame from two origins (127.0.0.1 and localhost) itself.
//
//   node scripts/browser/probe-frames-cdp.mjs        (CHROME=path to pick the browser)
//
// Good: every line ends in "ok".
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = [process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/chromium"].filter(Boolean).find(existsSync);
const server = createServer((req, res) => {
  res.setHeader("content-type", "text/html; charset=utf-8");
  if (req.url.startsWith("/login.html")) {
    res.end(`<!doctype html><body style="margin:0"><input id="user" style="position:absolute;left:20px;top:30px;width:200px;height:30px"><input id="pw" type="password" style="position:absolute;left:20px;top:100px;width:200px;height:30px"><script>pw.addEventListener("click", (e) => { pw.dataset.clicked = String(e.isTrusted); });</script>`);
    return;
  }
  res.end(`<!doctype html><body style="margin:0"><div style="height:40px">top</div><iframe src="http://localhost:${server.address().port}/login.html" style="width:400px;height:300px;border:2px solid #000;margin-left:30px"></iframe>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

const profile = mkdtempSync(join(tmpdir(), "qiao-frames-"));
const chrome = spawn(CHROME, ["--headless=new", "--no-sandbox", "--site-per-process", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--window-size=800,600", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const endpoint = await new Promise((resolve) => {
  let err = "";
  chrome.stderr.on("data", (c) => {
    err += c;
    const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) resolve(m[1]);
  });
});
const base = endpoint.replace(/^ws:/, "http:").replace(/\/devtools\/.*$/, "");
const target = (await (await fetch(`${base}/json`)).json()).find((t) => t.type === "page");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let next = 1;
const waiting = new Map();
const events = [];
ws.addEventListener("message", (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && waiting.has(msg.id)) {
    waiting.get(msg.id)(msg);
    waiting.delete(msg.id);
  } else if (msg.method) events.push(msg);
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = next++;
  waiting.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = (name, good, detail = "") => console.log(`${name}: ${detail} ${good ? "ok" : "FAILED"}`);
const evalIn = async (ctx, expression, sessionId) => (await send("Runtime.evaluate", { expression, contextId: ctx, returnByValue: true, awaitPromise: true }, sessionId)).result.value;

try {
  await send("Page.enable");
  await send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await send("Page.navigate", { url: `http://127.0.0.1:${port}/top.html` });
  await sleep(2000);
  const attached = events.find((e) => e.method === "Target.attachedToTarget" && e.params.targetInfo.type === "iframe");
  report("1 the frame's target attached as a session", Boolean(attached), attached?.params.targetInfo.url ?? "none");
  const session = attached.params.sessionId;
  const frameWorld = (await send("Page.createIsolatedWorld", { frameId: attached.params.targetInfo.targetId, worldName: "qiao-agent" }, session)).executionContextId;
  const inFrame = await evalIn(frameWorld, `(() => { const r = document.getElementById("pw").getBoundingClientRect(); return { href: location.href, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, session);
  report("2 script runs inside the frame", inFrame.href.includes("localhost"), inFrame.href);
  // The same world again by name: refs kept between calls.
  await evalIn(frameWorld, "globalThis.__mark = 7", session);
  const again = (await send("Page.createIsolatedWorld", { frameId: attached.params.targetInfo.targetId, worldName: "qiao-agent" }, session)).executionContextId;
  report("2b the world is kept between calls", (await evalIn(frameWorld, "globalThis.__mark", session)) === 7, `contexts ${frameWorld}/${again}`);
  const tree = await send("Page.getFrameTree");
  const topWorld = (await send("Page.createIsolatedWorld", { frameId: tree.frameTree.frame.id, worldName: "qiao-agent" })).executionContextId;
  const box = await evalIn(topWorld, `(() => { const f = document.querySelector("iframe"); const r = f.getBoundingClientRect(); const s = getComputedStyle(f); return { x: r.left + parseFloat(s.borderLeftWidth), y: r.top + parseFloat(s.borderTopWidth) }; })()`);
  const x = box.x + inFrame.x, y = box.y + inFrame.y;
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  await sleep(200);
  await send("Input.insertText", { text: "s3cret" });
  await sleep(200);
  const got = await evalIn(frameWorld, `(() => { const pw = document.getElementById("pw"); return { value: pw.value, focused: document.activeElement === pw, clicked: pw.dataset.clicked ?? "" }; })()`, session);
  report("3a a click on the page lands in the frame's box (trusted)", got.focused && got.clicked === "true", `point (${x}, ${y}) focused=${got.focused} clicked=${got.clicked}`);
  report("3b typing lands in the box", got.value === "s3cret", got.value);
  // The frame goes: detached.
  await send("Page.navigate", { url: "about:blank" });
  await sleep(800);
  report("4 leaving the page detaches the frame", events.some((e) => e.method === "Target.detachedFromTarget" && e.params.sessionId === session));
} finally {
  ws.close();
  chrome.kill();
  server.close();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
