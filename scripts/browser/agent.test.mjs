// Tests for the agent script the shell runs inside Browser tab pages
// (internal/browserhub/browser_agent.js): reading a page into refs, then clicking,
// filling, selecting and waiting through them. The script is plain DOM code,
// so it runs here in a headless Chromium over the DevTools protocol; Qiao
// runs it in WKWebView. Skipped when no Chromium is found (set CHROME).
// Run with the runtime's Node: "$RT/node" --test scripts/browser/agent.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const AGENT = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../internal/browserhub/browser_agent.js"), "utf8");

const CANDIDATES = [
  process.env.CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
].filter(Boolean);
const CHROME = CANDIDATES.find((path) => existsSync(path));

const PAGE = `<!doctype html><html><head><title>Agent fixture</title>
<style>.pointer{cursor:pointer}.gone{display:none}</style></head><body>
<h1>订单</h1>
<p>请填写收货信息。<img src="x.png" alt="logo"></p>
<form id="f" onsubmit="event.preventDefault(); document.getElementById('out').textContent = '已提交 ' + new FormData(this).get('name')">
  <label for="name">姓名</label><input id="name" name="name" placeholder="你的名字">
  <input type="password" id="pw" value="secret">
  <label><input type="checkbox" id="agree"> 同意条款</label>
  <select id="city" name="city"><option value="bj">北京</option><option value="sh">上海</option></select>
  <textarea id="note" aria-label="备注"></textarea>
  <button type="submit">提交</button>
</form>
<div id="out"></div>
<div class="pointer" id="card">打开详情</div>
<div class="gone"><button>看不见的按钮</button></div>
<a href="https://example.com/help">帮助</a>
<div id="ce" contenteditable="true"></div>
<div id="react-like"></div>
<script>
  // A React-style controlled input: tracks value through the input event only.
  const box = document.createElement("input");
  box.id = "ctl";
  box.setAttribute("aria-label", "受控输入");
  let seen = "";
  box.addEventListener("input", (e) => { seen = e.target.value; document.getElementById("react-like").dataset.seen = seen; });
  document.getElementById("react-like").appendChild(box);
  document.getElementById("card").addEventListener("click", () => { document.getElementById("out").textContent = "详情已打开"; });
  setTimeout(() => { const p = document.createElement("p"); p.textContent = "稍后出现的文字"; document.body.appendChild(p); }, 600);
</script>
</body></html>`;

let chrome;
let profile;
let ws;
let next = 1;
const waiting = new Map();

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
}

/** Runs the agent the way the shell does: script, then `return await __qiaoAgent(op, args)`. */
async function agent(op, args = {}) {
  const body = `${AGENT}\nreturn await __qiaoAgent(${JSON.stringify(op)}, ${JSON.stringify(args)});`;
  const out = await send("Runtime.evaluate", { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true });
  if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text);
  return out.result.value;
}

async function page(expression) {
  const out = await send("Runtime.evaluate", { expression, returnByValue: true });
  return out.result.value;
}

function refOf(text, pattern) {
  const line = text.split("\n").find((l) => pattern.test(l));
  assert.ok(line, `no line matching ${pattern} in:\n${text}`);
  return line.match(/\[@(e\d+)\]/)[1];
}

before(async () => {
  if (!CHROME) return;
  profile = mkdtempSync(join(tmpdir(), "qiao-agent-test-"));
  chrome = spawn(CHROME, ["--headless=new", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const endpoint = await new Promise((resolve, reject) => {
    let err = "";
    chrome.stderr.on("data", (chunk) => {
      err += chunk;
      const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) resolve(m[1]);
    });
    chrome.on("exit", () => reject(new Error(`chromium exited: ${err}`)));
  });
  const base = endpoint.replace(/^ws:/, "http:").replace(/\/devtools\/.*$/, "");
  const targets = await (await fetch(`${base}/json`)).json();
  ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && waiting.has(msg.id)) {
      waiting.get(msg.id)(msg);
      waiting.delete(msg.id);
    }
  });
  await send("Page.enable");
  const loaded = new Promise((resolve) => {
    const on = (e) => {
      if (JSON.parse(e.data).method === "Page.loadEventFired") {
        ws.removeEventListener("message", on);
        resolve();
      }
    };
    ws.addEventListener("message", on);
  });
  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(PAGE) });
  await loaded;
});

after(async () => {
  ws?.close();
  // Chrome on macOS keeps writing into the profile while it shuts down, so
  // removing it right after kill() fails with ENOTEMPTY: wait for the exit.
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
  }
  if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const run = CHROME ? test : (name) => test(name, { skip: "no Chromium (set CHROME)" }, () => {});

run("observe lists headings, text and interactive elements with refs", async () => {
  const { text, title, truncated } = await agent("observe");
  assert.equal(title, "Agent fixture");
  assert.equal(truncated, false);
  assert.match(text, /^url: data:text\/html/m);
  assert.match(text, /^heading1 订单$/m);
  assert.match(text, /^text: 请填写收货信息。 \[图片: logo\]$/m);
  assert.match(text, /^textbox "姓名" \[@e\d+\]$/m);
  assert.match(text, /^checkbox "同意条款" \[@e\d+\] \(unchecked\)$/m);
  assert.match(text, /^combobox "city" \[@e\d+\] value="北京" options: bj=北京 \| sh=上海$/m);
  assert.match(text, /^textbox "备注" \[@e\d+\]$/m);
  assert.match(text, /^button "提交" \[@e\d+\]$/m);
  assert.match(text, /^clickable "打开详情" \[@e\d+\]$/m);
  assert.match(text, /^link "帮助" \[@e\d+\] → https:\/\/example.com\/help$/m);
  assert.doesNotMatch(text, /看不见的按钮/);
  const body = text.slice(text.indexOf("\n\n"));
  assert.doesNotMatch(body, /secret/, "password values never reach the model");
  assert.match(text, /value=\(已填，不显示\)/);
});

run("refs stay the same across observes of the same document", async () => {
  const a = refOf((await agent("observe")).text, /^textbox "姓名"/);
  const b = refOf((await agent("observe")).text, /^textbox "姓名"/);
  assert.equal(a, b);
});

run("fill types into inputs, controlled inputs and contenteditable", async () => {
  const { text } = await agent("observe");
  assert.deepEqual(await agent("fill", { ref: refOf(text, /^textbox "姓名"/), value: "张三" }), { ok: true, value: "张三" });
  await agent("fill", { ref: refOf(text, /^textbox "受控输入"/), value: "abc" });
  assert.equal(await page(`document.getElementById("react-like").dataset.seen`), "abc");
  await agent("fill", { ref: refOf(text, /^textbox "备注"/), value: "放门口" });
  assert.equal(await page(`document.getElementById("note").value`), "放门口");
  await assert.rejects(agent("fill", { ref: refOf(text, /^checkbox/), value: "x" }), /不能填文字/);
});

run("select picks by value or label and reports the choice", async () => {
  const ref = refOf((await agent("observe")).text, /^combobox "city"/);
  assert.deepEqual(await agent("select", { ref, value: "上海" }), { ok: true, value: ["sh"] });
  await assert.rejects(agent("select", { ref, value: "广州" }), /没有 广州/);
});

run("click toggles checkboxes and runs script handlers", async () => {
  const { text } = await agent("observe");
  await agent("click", { ref: refOf(text, /^checkbox "同意条款"/) });
  assert.equal(await page(`document.getElementById("agree").checked`), true);
  await agent("click", { ref: refOf(text, /^clickable "打开详情"/) });
  assert.equal(await page(`document.getElementById("out").textContent`), "详情已打开");
});

run("resolve scrolls a ref into view and reports a hit-tested centre", async () => {
  const ref = refOf((await agent("observe")).text, /^button "提交"/);
  const at = await agent("resolve", { ref });
  assert.equal(at.hit, true);
  assert.equal(at.disabled, false);
  assert.ok(at.x > 0 && at.y > 0);
});

run("resolve with stay leaves the page where it is and reports the viewport (drag)", async () => {
  const ref = refOf((await agent("observe")).text, /^button "提交"/);
  await page(`document.body.style.paddingBottom = "3000px"; scrollTo(0, 2000)`);
  const before = await page(`scrollY`);
  const at = await agent("resolve", { ref, stay: true });
  assert.equal(await page(`scrollY`), before);
  assert.equal(at.vw, await page(`innerWidth`));
  assert.equal(at.vh, await page(`innerHeight`));
  assert.ok(at.y < 0, "the button is above the viewport, so drag refuses it");
  await page(`document.body.style.paddingBottom = ""; scrollTo(0, 0)`);
});

run("press Enter in a form input submits the form", async () => {
  const ref = refOf((await agent("observe")).text, /^textbox "姓名"/);
  await agent("press", { ref, key: "Enter" });
  assert.equal(await page(`document.getElementById("out").textContent`), "已提交 张三");
});

run("waitText waits for text to appear and times out otherwise", async () => {
  assert.deepEqual(await agent("waitText", { text: "稍后出现的文字", timeoutMs: 3000 }), { found: true });
  assert.deepEqual(await agent("waitText", { text: "永远不会出现", timeoutMs: 300 }), { found: false });
});

run("refs survive JS wrapper collection between calls (WebKit)", async () => {
  // JavaScriptCore drops a DOM node's wrapper between calls when JS holds it
  // only weakly; a WeakRef then comes back empty although the node is still
  // there. Every call here sees a WeakRef that is always empty: the ref table
  // must not depend on it (Qiao's report 2026-11-02: every ref "stale").
  const collected = "globalThis.WeakRef = class { constructor() {} deref() { return undefined; } };\n";
  const run = async (op, args) => {
    const body = `${collected}${AGENT}\nreturn await __qiaoAgent(${JSON.stringify(op)}, ${JSON.stringify(args)});`;
    const out = await send("Runtime.evaluate", { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true });
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text);
    return out.result.value;
  };
  const ref = refOf((await run("observe", {})).text, /^clickable "打开详情"/);
  await page(`document.getElementById("out").textContent = ""`);
  assert.deepEqual(await run("click", { ref }), { ok: true });
  assert.equal(await page(`document.getElementById("out").textContent`), "详情已打开");
  const at = await run("resolve", { ref, arm: true });
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
  }
  assert.deepEqual(await run("clicked", {}), { down: true, clicked: true });
});

run("a bad ref says which kind of bad it is", async () => {
  await assert.rejects(agent("click", { ref: "e9999" }), /这个页面没有发过 @e9999/);
  await assert.rejects(agent("click", { ref: "提交" }), /不是引用号/);
  const ref = refOf((await agent("observe")).text, /^link "帮助"/);
  await page(`document.querySelector("a").remove()`);
  await assert.rejects(agent("click", { ref }), /已经不在页面上了/);
});

run("observe truncates long pages and says how to read on", async () => {
  await page(`for (let i = 0; i < 400; i++) { const p = document.createElement("p"); p.textContent = "第" + i + "段：" + "很长的文字".repeat(10); document.body.appendChild(p); }`);
  const { text, truncated } = await agent("observe", { maxChars: 3000 });
  assert.equal(truncated, true);
  assert.ok(text.length < 3400);
  assert.match(text, /屏幕外还有 \d+ 项没列出/);
  assert.match(text, /^button "提交" \[@e\d+\]$/m, "what is on screen stays");
  assert.doesNotMatch(text, /第399段/, "what is far off screen goes first");
});

run("an armed element tells a trusted click from a script click", async () => {
  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(PAGE) });
  await new Promise((r) => setTimeout(r, 300));
  const ref = refOf((await agent("observe")).text, /^clickable "打开详情"/);
  const at = await agent("resolve", { ref, arm: true });
  assert.equal(at.hit, true);
  // A real input event, as the virtual mouse produces in WebKit.
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 });
  }
  assert.deepEqual(await agent("clicked"), { down: true, clicked: true });
  assert.equal(await page(`document.getElementById("out").textContent`), "详情已打开");

  await agent("resolve", { ref, arm: true });
  await page(`document.getElementById("card").click()`);
  assert.deepEqual(await agent("clicked"), { down: false, clicked: false }, "a script click is not trusted");
});

run("prepareType selects a field so typed text replaces it, and matches checks it", async () => {
  const ref = refOf((await agent("observe")).text, /^textbox "姓名"/);
  await page(`document.getElementById("name").value = "旧内容"`);
  assert.deepEqual(await agent("prepareType", { ref }), { ok: true });
  await send("Input.insertText", { text: "新内容" });
  assert.deepEqual(await agent("matches", { ref, value: "新内容" }), { match: true });
  assert.deepEqual(await agent("matches", { ref, value: "旧内容" }), { match: false });
  await assert.rejects(agent("prepareType", { ref: refOf((await agent("observe")).text, /^checkbox/) }), /不能逐字输入/);
});

run("refs still work when every call gets a fresh content world", async () => {
  // WebKit drops a content world with its last WKContentWorld object; the
  // shell keeps one now, but if the world's globals are ever lost again a
  // ref the agent read must still resolve (Qiao's report, round two: "this
  // page never issued @e1" right after observe issued it).
  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(PAGE) });
  await new Promise((r) => setTimeout(r, 300));
  const fresh = "delete globalThis.__qiaoAgentState;\n";
  const call = async (op, args) => {
    const body = `${fresh}${AGENT}\nreturn await __qiaoAgent(${JSON.stringify(op)}, ${JSON.stringify(args)});`;
    const out = await send("Runtime.evaluate", { expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true });
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text);
    return out.result.value;
  };
  const { text } = await call("observe", {});
  const card = refOf(text, /^clickable "打开详情"/);
  const name = refOf(text, /^textbox "姓名"/);
  assert.deepEqual(await call("click", { ref: card }), { ok: true });
  assert.equal(await page(`document.getElementById("out").textContent`), "详情已打开");
  await call("fill", { ref: name, value: "李四" });
  assert.equal(await page(`document.getElementById("name").value`), "李四");
  // A click armed in a lost world cannot be confirmed: say unknown, not "missed".
  assert.deepEqual(await call("clicked", {}), { unknown: true });
  await assert.rejects(call("click", { ref: "e999" }), /这个页面没有发过 @e999/);
});

run("findText finds an element by what it says", async () => {
  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(PAGE) });
  await new Promise((r) => setTimeout(r, 300));
  const { text } = await agent("observe");
  const { ref } = await agent("findText", { text: "提 交" });
  assert.equal(ref, refOf(text, /^button "提交"/), "spaces do not matter, buttons by name");
  const card = await agent("findText", { text: "打开详情" });
  assert.equal(card.ref, refOf(text, /^clickable "打开详情"/));
  assert.deepEqual(await agent("findText", { text: "没有这段字" }), { ref: null });
});

run("observe flags what the DOM cannot read", async () => {
  const drawn = `<!doctype html><body style="margin:0"><canvas width="600" height="300"></canvas>
    <iframe sandbox srcdoc="<p>别的源</p>" style="width:400px;height:200px"></iframe></body>`;
  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(drawn) });
  await new Promise((r) => setTimeout(r, 500));
  const page = await agent("observe");
  const kinds = page.blind.map((s) => s.kind).sort();
  assert.deepEqual(kinds, ["canvas", "iframe"]);
  const canvas = page.blind.find((s) => s.kind === "canvas");
  assert.deepEqual([canvas.x, canvas.y, canvas.w, canvas.h], [0, 0, 600, 300]);
  assert.equal(page.sparse, true, "nothing to read in the DOM");

  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(PAGE) });
  await new Promise((r) => setTimeout(r, 300));
  const plain = await agent("observe");
  assert.deepEqual(plain.blind, []);
  assert.equal(plain.sparse, false);
});

const GROUPS = `<!doctype html><body>
<style>.p{cursor:pointer}</style>
<div class="p" id="upload"><div>上传图片，或写文字生成图片</div><button id="up">上传图片</button><div id="gen">文字配图</div></div>
<nav class="p" id="side"><div>首页</div><div id="notes">笔记管理</div><div>创作百科</div></nav>
<div class="p" id="one"><span>只有一段字</span></div>
<script>
  document.getElementById("gen").addEventListener("click", () => document.title = "gen");
  document.getElementById("notes").addEventListener("click", () => document.title = "notes");
</script></body>`;

run("a pointer group is split into its items", async () => {
  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(GROUPS) });
  await new Promise((r) => setTimeout(r, 300));
  const { text, refs } = await agent("observe");
  assert.match(text, /^clickable "文字配图" \[@e\d+\]$/m);
  assert.match(text, /^button "上传图片" \[@e\d+\]$/m);
  assert.match(text, /^clickable "笔记管理" \[@e\d+\]$/m);
  assert.match(text, /^clickable "只有一段字" \[@e\d+\]$/m, "a single-text wrapper stays one target");
  assert.doesNotMatch(text, /clickable "首页 笔记管理/, "the menu is not one target");
  const gen = refOf(text, /^clickable "文字配图"/);
  assert.deepEqual(refs[gen].role, "clickable");
  assert.equal(refs[gen].name, "文字配图");
  assert.match(refs[gen].path, /^body > div:nth-of-type\(\d+\) > div:nth-of-type\(2\)$/);
});

run("findText picks the smallest element that says it", async () => {
  const { text } = await agent("observe");
  assert.equal((await agent("findText", { text: "文字配图" })).ref, refOf(text, /^clickable "文字配图"/));
  assert.equal((await agent("findText", { text: "笔记管理" })).ref, refOf(text, /^clickable "笔记管理"/));
  await agent("click", { ref: (await agent("findText", { text: "笔记管理" })).ref });
  assert.equal(await page("document.title"), "notes");
});

run("a ref is found again by what it was after the page re-renders it", async () => {
  const { text, refs } = await agent("observe");
  const gen = refOf(text, /^clickable "文字配图"/);
  // A framework re-render: same element, new node, listener re-attached.
  await page(`(() => { const old = document.getElementById("gen"); const fresh = old.cloneNode(true); fresh.addEventListener("click", () => document.title = "gen again"); old.replaceWith(fresh); })()`);
  await assert.rejects(agent("click", { ref: gen }), /\[ref-gone\]/);
  assert.deepEqual(await agent("relocate", { ref: gen, ...refs[gen] }), { ok: true });
  await agent("click", { ref: gen });
  assert.equal(await page("document.title"), "gen again");
  assert.deepEqual(await agent("relocate", { ref: "e77", role: "button", name: "没有的按钮", path: null }), { ok: false });
});

run("marks are the on-screen targets with their boxes", async () => {
  const marks = await agent("marks");
  const gen = marks.find((m) => m.ref && m.w > 0);
  assert.ok(marks.length >= 4);
  for (const m of marks) {
    assert.match(m.ref, /^e\d+$/);
    assert.ok(m.x >= -m.w && m.y >= -m.h && m.w >= 4 && m.h >= 4);
  }
  assert.ok(gen);
});

run("observe flags risk-control prompts and says what a target is", async () => {
  const risky = `<!doctype html><body><h2>请完成安全验证</h2><p>拖动下方滑块完成拼图</p><button id="b">发布</button></body>`;
  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(risky) });
  await new Promise((r) => setTimeout(r, 300));
  const page1 = await agent("observe");
  assert.match(page1.risk, /安全验证|滑块/);
  const ref = refOf(page1.text, /^button "发布"/);
  assert.deepEqual(await agent("describe", { ref }), { name: "发布", role: "button" });
  const at = await agent("resolve", { ref });
  assert.equal(at.name, "发布");
  assert.deepEqual(await agent("nameAt", { x: at.x, y: at.y }), { name: "发布" });

  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(PAGE) });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await agent("observe")).risk, "", "an ordinary form is not a risk prompt");
});

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

run("clipping never splits an emoji, so the reply stays encodable", async () => {
  for (const tail of ["😮‍💨 想听听", "🙋", "1️⃣ 第一", "👨‍👩‍👧"]) {
    for (let pad = 190; pad <= 202; pad++) {
      const out = await agent("clip", { text: "字".repeat(pad) + tail + "后面还有很多字".repeat(5), max: 200 });
      assert.ok(!LONE.test(out), `pad ${pad} + ${tail}: ${JSON.stringify(out.slice(-4))}`);
      assert.ok(out.length <= 200);
    }
  }
  // A long post in an editor, with an emoji right at the cut (Qiao's case).
  const body = "顺手".repeat(99) + "😮‍💨 想听听大家的" + "。".repeat(120);
  await page(`(() => { const d = document.createElement("div"); d.contentEditable = "true"; d.id = "post"; d.textContent = ${JSON.stringify(body)}; document.body.appendChild(d); })()`);
  const { text } = await agent("observe");
  assert.ok(!LONE.test(text), "observe text has a lone surrogate");
  assert.match(text, /^textbox "" \[@e\d+\] value="顺手顺手/m);
});

run("fill into an editor reports whether the text landed", async () => {
  const { text } = await agent("observe");
  const ref = refOf(text, /^textbox "" \[@e\d+\] value="顺手/);
  const res = await agent("fill", { ref, value: "第一行\n第二行 🙋" });
  assert.equal(res.ok, true);
});

run("observe marks pages with a password field or a publish button, and says which has a password box", async () => {
  const login = `<!doctype html><body><input type="password" aria-label="密码"><button>登录</button></body>`;
  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(login) });
  await new Promise((r) => setTimeout(r, 300));
  const loginPage = await agent("observe");
  assert.equal(loginPage.sensitive, true);
  assert.equal(loginPage.password, true, "a password box: the Bot plugin puts the password card up");
  const post = `<!doctype html><body><textarea aria-label="正文"></textarea><button>发布笔记</button></body>`;
  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(post) });
  await new Promise((r) => setTimeout(r, 300));
  const postPage = await agent("observe");
  assert.equal(postPage.sensitive, true);
  assert.equal(postPage.password, false, "a publish button is sensitive but no sign-in page");
  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent("<!doctype html><body><a href='/x'>帮助</a><p>说明</p></body>") });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await agent("observe")).sensitive, false);
});

run("extract reads rows by selectors, read-only, never a password value", async () => {
  const list = `<!doctype html><head><base href="https://example.com/"></head><body><ul>
    <li class="item"><h3>第一篇</h3><a href="/p/1">看</a><span class="tag">新</span><span class="tag">热</span><b class="price">12</b></li>
    <li class="item"><h3>第二篇</h3><a href="/p/2">看</a><b class="price">30</b></li>
    <li class="item" style="display:none"><h3>模板</h3></li>
  </ul><form id="f" onsubmit="document.title='submitted';return false"><input type="password" value="secret"><input name="q" value="书"></form>
  <script>document.addEventListener("click", () => { document.title = "clicked"; });</script></body>`;
  await send("Page.navigate", { url: "data:text/html;charset=utf-8," + encodeURIComponent(list) });
  await new Promise((r) => setTimeout(r, 300));
  const out = await agent("extract", { list: "li.item", fields: { 标题: "h3", 链接: "a@href", 标签: ".tag *", 价格: ".price", 类: "@class" } });
  assert.equal(out.found, 2, "hidden rows are left out");
  assert.equal(out.truncated, false);
  assert.deepEqual(out.rows[0], { 标题: "第一篇", 链接: "https://example.com/p/1", 标签: "新 | 热", 价格: "12", 类: "item" });
  assert.deepEqual(out.rows[1].标签, "");
  // No fields: each row's text. No list: one row, the page.
  assert.match((await agent("extract", { list: "li.item" })).rows[1].text, /第二篇/);
  const whole = await agent("extract", { fields: { 密码: "input[type=password]@value", 搜索: "input[name=q]@value" } });
  assert.deepEqual(whole.rows, [{ 密码: "", 搜索: "书" }]);
  assert.equal((await agent("extract", { list: "li.item", maxRows: 1 })).truncated, true);
  await assert.rejects(agent("extract", { list: "li[" }), /选择器写错了/);
  assert.equal(await page("document.title"), "", "extract clicked or submitted nothing");
});

// Keep last: it replaces the page. The password card's fields (browser_credentials.go):
// the shown password box, the account box before it, a one-time-code box; not a search box.
run("credFields finds the account, password and code boxes", async () => {
  await page(`document.body.innerHTML = '<input id="q" type="search" placeholder="搜索"><form><input id="acct" placeholder="手机号/邮箱"><input id="hidden" style="display:none"><input id="pw" type="password"><input id="sms" placeholder="短信验证码"></form>'; true`);
  const fields = await agent("credFields");
  const idOf = (ref) => page(`globalThis.__qiaoAgentState.byId.get(${JSON.stringify(ref)})?.id ?? ""`);
  assert.equal(await idOf(fields.user), "acct");
  assert.equal(await idOf(fields.pass), "pw");
  assert.equal(await idOf(fields.code), "sms");
  // First page of a two-step sign-in: the account box alone; nothing on a page without one.
  await page(`document.body.innerHTML = '<input id="q" placeholder="搜索"><input id="u" name="username"><button>下一步</button>'; true`);
  const step = await agent("credFields");
  assert.equal(await idOf(step.user), "u");
  assert.equal(step.pass, "");
  await page(`document.body.innerHTML = '<input id="q" placeholder="搜索"><p>hi</p>'; true`);
  assert.deepEqual(await agent("credFields"), { user: "", pass: "", code: "" });
});

// A code split into one box per digit (华为「需要验证您的身份」: six unlabeled boxes under the
// sign-in form): the first box stands for the code, boxes says how many; fillBoxes puts one
// character in each when typing into the first did not move along.
run("credFields finds a code split into boxes; fillBoxes and boxesValue work the group", async () => {
  await page(`document.body.innerHTML = '<form><input id="acct" placeholder="手机号"><input id="pw" type="password"></form><div id="g">' + [0,1,2,3,4,5].map((i) => '<span><input id="b' + i + '" maxlength="1" style="width:40px"></span>').join('') + '</div>'; true`);
  const idOf = (ref) => page(`globalThis.__qiaoAgentState.byId.get(${JSON.stringify(ref)})?.id ?? ""`);
  const fields = await agent("credFields");
  assert.equal(await idOf(fields.code), "b0");
  assert.equal(fields.boxes, 6);
  assert.equal(await idOf(fields.pass), "pw");
  assert.equal(await idOf(fields.user), "acct");
  assert.deepEqual(await agent("fillBoxes", { ref: fields.code, value: "599006" }), { ok: true });
  assert.equal(await page(`[0,1,2,3,4,5].map((i) => document.getElementById('b' + i).value).join('')`), "599006");
  assert.deepEqual(await agent("boxesValue", { ref: fields.code }), { value: "599006" });
  // Three narrow boxes are not a code.
  await page(`document.body.innerHTML = '<input id="x0" maxlength="1"><input id="x1" maxlength="1"><input id="x2" maxlength="1">'; true`);
  assert.equal((await agent("credFields")).code, "");
});

// upload's hint when no file chooser opens: the page's short lines, hints and errors marked.
run("notes lists short visible lines and marks hints and errors", async () => {
  await page(`document.body.innerHTML = '<h3>上传包</h3><p style="color:rgb(230,20,20)">请先选择使用场景</p><div class="el-form-item__error">文件格式不对</div><p style="display:none">藏着的提示</p><p>' + 'x'.repeat(80) + '</p>'; true`);
  const notes = await agent("notes");
  const by = Object.fromEntries(notes.map((n) => [n.text, n.alert]));
  assert.equal(by["上传包"], false);
  assert.equal(by["请先选择使用场景"], true);
  assert.equal(by["文件格式不对"], true);
  assert.equal("藏着的提示" in by, false);
  assert.ok(!notes.some((n) => n.text.length > 60));
});

// The password card in a cross-origin frame (frames.go): the top document says where the frame's
// viewport sits, so the virtual mouse can click a point inside it.
run("frameBox finds a cross-origin frame by its address and viewport", async () => {
  const src = "data:text/html,<input>";
  await page(`document.body.style.margin = '0'; document.body.innerHTML = '<div style="height:40px"></div><iframe id="fr" src="${src}" style="width:400px;height:300px;border:2px solid #000;margin-left:30px"></iframe>'; true`);
  await new Promise((r) => setTimeout(r, 200));
  const box = await agent("frameBox", { href: src, vw: 400, vh: 300 });
  assert.equal(box.found, true);
  assert.equal(box.x, 32);
  assert.equal(box.y, 42);
  assert.equal(box.scale, 1);
  assert.equal((await agent("frameBox", { href: "https://other.example/", vw: 123, vh: 45 })).found, false);
  const where = await agent("where");
  assert.ok(where.vw > 0 && where.vh > 0 && typeof where.href === "string");
});
