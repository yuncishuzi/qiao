// 几处接线真走 apply()：只测各自的函数时，index.js 里那一行删了也看不出来。
//   cd /Volumes/Work/<仓库> && vendor/dsh/node --test scripts/desktop/quick-wiring.test.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop");
const home = await mkdtemp(join(tmpdir(), "quick-wiring-"));
process.env.DSH_HOME = home;
// 用户自己的百炼（dsh-qiao-local）：决策模型开着
globalThis[Symbol.for("qiao.own-models")] = { decide: async () => ({ key: "test", base: "https://dm.example/v1" }) };
delete process.env.QIAO_DESKTOP_DM;
delete process.env.QIAO_POINTER_API;
const realFetch = globalThis.fetch;
after(async () => { globalThis.fetch = realFetch; await rm(home, { recursive: true, force: true }); });
const { apply } = await import(join(PLUGIN, "index.js"));
const { createListening } = await import(join(PLUGIN, "lib/listen.js"));
const { CLICK_OPTION } = await import(join(PLUGIN, "lib/preopen.js"));
const QUICK = join(home, "qiao-desktop", "quick");
await mkdir(QUICK, { recursive: true });

const S = "com.example.settings", A = "com.example.about";
const opened = [];
/** 假的 execFile：列应用回两个假的，open 只记下来。 */
const run = (cmd, args, _opts, done) => {
  if (cmd.endsWith("open")) { opened.push(args.at(-1)); return done(null, ""); }
  return done(null, args.some((a) => /LSApplicationCategoryType/.test(a)) ? JSON.stringify([{ id: S, name: "设置", file: "Settings" }, { id: A, name: "关于", file: "About" }]) : "null");
};

const tree = (windowId, title) => ({ appHandle: "h", windowId, focusedWindowId: windowId, snapshotId: "s1", tree: `- [1] AXWindow "${title}"\n  - [2] AXButton "好"`, windows: [{ windowId, title, bounds: { x: 0, y: 0, width: 600, height: 400 } }] });
/** 假的识字小程序：只会列窗口。 */
const seer = { warm() {}, close() {}, windows: async () => [{ id: 2, owner: "设置", bundleId: S, title: "关于", bounds: [0, 0, 600, 400], onScreen: true }], region: async () => null, see: async () => null, live: async () => null };

/** 假的 dsh：钩子记下来；tools、agents 给 desktop 用的那几样，cua 由 onCua 答。 */
function host(onCua, imagePath, more = {}, given = {}) {
  const handlers = new Map();
  let tool = null;
  const on = (name, fn) => { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(fn); };
  const services = { attachments: { imageHostPath: () => imagePath } };
  const scope = {
    on, effect: () => {}, get: (k) => services[k], logger: { warn() {}, info() {}, error() {}, debug() {} },
    tools: {
      register: (t) => { tool = t; }, get: (name) => (name === "cua" ? { name } : undefined), names: () => null,
      execute: async ({ calls }) => {
        const { method, params } = JSON.parse(calls[0].arguments);
        try {
          const value = await onCua(method, params);
          return { results: [{ result: { value, content: value?.attachmentId ? [{ type: "image", attachment: value }] : [] } }] };
        }
        catch (error) { return { results: [{ result: { isError: true, error: { message: error.message, code: error.code } } }] }; }
      },
    },
    agents: { get: () => undefined },
    ...more,
  };
  const ctx = new Proxy(scope, {
    get: (t, k) => {
      if (k === "inject") return (names, fn) => { if (names.includes("tools") || (names.length > 0 && names.every((n) => n in more))) fn(scope); };
      if (k in t) return t[k];
      return k === "then" ? undefined : () => undefined;
    },
  });
  apply(ctx, { states: new WeakMap(), run, seer, ...given });
  const emit = async (name, ...args) => { let out; for (const h of handlers.get(name) ?? []) out = await h(...args); return out; };
  /** 会话里来了一句用户自己的话 */
  const say = async (agent, text, id) => {
    const message = { id, source: { kind: "user" }, content: [{ type: "text", text }] };
    await emit("agent/inbox/claimed", { agent, message });
    await emit("session/event", agent.session, { type: "user/message", surfaceOp: "append", data: message });
  };
  const verdict = async (agent, name, args, extra = {}) => {
    let i = 0;
    const list = handlers.get("tools/pre-execute") ?? [];
    const next = async () => (i < list.length ? list[i++]({ agent, name, arguments: JSON.stringify(args), ...extra }, next) : { kind: "allow" });
    return next();
  };
  const pre = async (...a) => (await verdict(...a)).kind;
  /** dsh 的 waterfall：一个接一个，谁不管就 next()；最后一个的 next 是 dsh 自己的（等用户在 Qiao 里答，不回）。 */
  const ask = async (request) => {
    let i = 0;
    const list = handlers.get("user-questions/request") ?? [];
    const next = () => (i < list.length ? list[i++](request, next) : new Promise(() => {}));
    return next();
  };
  return { say, pre, verdict, emit, ask, tool: () => tool };
}
const agentOf = (id) => ({ id, session: { id, cwd: QUICK, header: { cwd: QUICK } } });

test("a path the user wrote in the quick session is let through by the real hook; one nobody wrote is refused", async () => {
  const h = host(async () => ({}));
  const agent = agentOf("q1");
  const command = "cat ~/Library/Application\\ Support/Foo/a.json";
  assert.equal(await h.pre(agent, "bash", { command }), "deny");
  await h.say(agent, "把 ~/Library/Application Support/Foo/a.json 读一下", "m1");
  assert.equal(await h.pre(agent, "bash", { command }), "allow");
  assert.equal(await h.pre(agentOf("q2"), "bash", { command }), "deny", "only for the session it was said in");
});

test("cua and cua_run_code go through the same gate: one step is checked against a fresh read; a program that types, presses or clicks is turned back while a chat is open", async (t) => {
  // 决策模型照实答：开着的是张三就说是
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async (_url, { body }) => { const { state, questions } = JSON.parse(body); return new Response(JSON.stringify({ answers: Object.fromEntries(Object.keys(questions).map((k) => [k, { choice: state.opened_title === "张三" ? "yes" : "no", confidence: 0.99 }])) })); };
  const states = new WeakMap();
  let title = "李四";
  let reads = 0;
  const view = (name, box = "消息") => ({ appHandle: "h", windowId: "w1", snapshotId: `s${++reads}`, focusedWindowId: "w1", windows: [{ windowId: "w1", title: "聊天" }],
    tree: `- [0] AXWindow "聊天"\n  - [1] AXTable "会话"\n    - [2] AXRow "张三"${name === "张三" ? " selected" : ""}\n    - [4] AXRow "李四"${name === "李四" ? " selected" : ""}\n  - AXStaticText "${name}"\n  - [3] AXTextArea "${box}" = "明天见" focused\n  - [5] AXButton "发送"` });
  const h = host(async (method) => (method === "getState" ? view(title) : {}), undefined, {}, { states });
  const agent = agentOf("q-raw");
  await h.say(agent, "给张三发明天见", "m1");
  const st = { app: "h", appInfo: { name: "聊天" }, windowId: "w1", current: null, stale: true, gate: { nav: { n: 1, app: "h", said: "给张三发明天见", name: "张三", pick: { name: "张三", text: "张三" }, title: "王五" } } };
  states.set(agent, st);
  const enter = { method: "pressKey", params: { appHandle: "h", key: "return" } };
  const saw = async () => { const value = view(title); await h.emit("tools/post-execute", { agent, name: "cua", arguments: "{}" }, { value }, async () => undefined); return value.snapshotId; };
  assert.equal(await h.pre(agent, "cua", enter), "deny");
  assert.equal(await h.pre(agent, "cua", { method: "typeText", params: { appHandle: "h", text: "明天见\n" } }), "deny");
  assert.equal(await h.pre(agent, "cua", { method: "typeText", params: { appHandle: "h", text: "明天见" } }), "allow", "writing is not sending");
  for (const key of ["KP_Enter", "\n", "Return"]) assert.equal(await h.pre(agent, "cua", { method: "sendKeyEvent", params: { appHandle: "h", key, direction: "down" } }), "deny", key);
  assert.equal(await h.pre(agent, "cua", { method: "pressKey", params: { appHandle: "h", key: "s", modifiers: ["option"] } }), "deny");
  assert.equal(await h.pre(agent, "cua", { method: "toggleMouse", params: { appHandle: "h", action: "down", x: 910, y: 910 } }), "deny");
  // 按编号点的：读一次编号就换了，不读，让它用 desktop 点；点列表里的一行照点
  const press = (snapshotId, elementId) => ({ method: "click", params: { appHandle: "h", snapshotId, elementId } });
  for (const [who, elementId, want] of [["李四", "5", "deny"], ["张三", "5", "deny"], ["张三", "4", "allow"]]) {
    title = who;
    const id = await saw();
    const n = reads;
    assert.equal(await h.pre(agent, "cua", press(id, elementId)), want, `${who} ${elementId}`);
    assert.equal(reads, n);
  }
  // 先读到的是张三，用户又点开了李四：按现在的算
  title = "张三";
  await saw();
  title = "李四";
  assert.equal(await h.pre(agent, "cua", enter), "deny");
  // 程序：开着谁都退回，不认代码里写了什么（第一段是这一轮还没用过 desktop 的那次退回）
  title = "张三";
  await h.pre(agent, "cua_run_code", { code: 'await cua.getApp("聊天")' });
  for (const code of ['const app = await cua.getApp("聊天"); await app.typeText("明天见"); await app.pressKey("return");', 'const k = ["Re", "turn"].join(""); await app.pressKey(k);', 'const go = "click"; await app[go]("5");', 'const n = "聊天"; const app = await cua.getApp(n); await app.paste("x");'])
    assert.equal(await h.pre(agent, "cua_run_code", { code }), "deny", code);
  assert.equal(await h.pre(agent, "cua_run_code", { code: "inspect(await app.getAccessibilityTree());" }), "allow", "only looks");
  // 程序里的一步，方法名是拼出来的也拦得住；没读过的应用先读
  for (const appHandle of ["h", "never"]) assert.equal(await h.pre(agent, "cua", { method: "pressKey", params: { appHandle, key: "return" } }, { parent: {} }), "deny", appHandle);
  // 开着的是对的：单步回车放行
  st.gate = { nav: { n: 9, app: "h", said: "给张三发明天见", name: "张三", pick: { name: "张三", text: "张三" }, title: "李四" } };
  assert.equal(await h.pre(agent, "cua", enter), "allow");
});

test("a program working in a window that is not a chat runs as before: the window is looked at once, and not again", async () => {
  const states = new WeakMap();
  const calls = [];
  const sheet = { appHandle: "s", windowId: "w", snapshotId: "1", focusedWindowId: "w", windows: [{ windowId: "w", title: "表" }], tree: '- [0] AXWindow "表"\n  - [1] AXTextField "编辑栏" = "3" focused\n  - [2] AXButton "求和"' };
  const h = host(async (method) => { calls.push(method); return method === "getApp" ? { appHandle: "s", name: "表格" } : method === "getState" ? sheet : {}; }, undefined, {}, { states });
  const agent = agentOf("q-sheet");
  states.set(agent, { app: null, current: null, stale: true });
  const code = 'const app = await cua.getApp("表格"); await app.typeText("5\\n"); await app.click("2");';
  assert.equal(await h.pre(agent, "cua_run_code", { code: "1" }), "allow");
  await h.pre(agent, "cua_run_code", { code }); // 这一轮还没用过 desktop 的那次退回
  calls.length = 0;
  assert.equal(await h.pre(agent, "cua_run_code", { code }), "allow");
  assert.deepEqual(calls, ["getApp", "getState"]);
  assert.equal(await h.pre(agent, "cua_run_code", { code }), "allow");
  assert.equal(await h.pre(agent, "cua", { method: "click", params: { appHandle: "s", elementId: "2", snapshotId: "1" } }, { parent: {} }), "allow");
  assert.equal(await h.pre(agent, "cua", { method: "pressKey", params: { appHandle: "s", key: "return" } }, { parent: {} }), "allow");
  for (const params of [{ x: 10, y: 10 }, { elementId: "2", snapshotId: "1" }]) assert.equal(await h.pre(agent, "cua", { method: "click", params: { appHandle: "s", ...params } }), "allow");
  assert.equal(calls.length, 2, "nothing read again: the ids the model holds stay good");
});

test("a program is turned back when one of its apps cannot be told, and looks afresh before it runs; keys typed where no box was ever seen go to desktop", async (t) => {
  const fetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetch; });
  globalThis.fetch = async () => new Response("{}", { status: 500 });
  const LIST = '- [0] AXWindow "聊天"\n  - [1] AXTable "会话"\n    - [2] AXRow "张三"\n    - [4] AXRow "李四"';
  const trees = {
    note: '- [0] AXWindow "文稿"\n  - [1] AXTextArea "正文" = "x" focused',
    list: LIST, search: `${LIST}\n  - [5] AXTextField "搜索"`,
    chat: `${LIST}\n  - AXStaticText "李四"\n  - [3] AXTextArea "消息" = "" focused\n  - [6] AXButton "发送"`,
    drawn: '- [0] AXWindow "聊天"',
  };
  let on = "note";
  let reads = 0;
  const view = () => ({ appHandle: "h", windowId: "w1", snapshotId: `s${++reads}`, focusedWindowId: "w1", windows: [{ windowId: "w1", title: "甲" }], tree: trees[on] });
  const make = async (id, first) => {
    const states = new WeakMap();
    const h = host(async (method) => (method === "getState" ? view() : method === "getApp" ? { appHandle: "h", name: "甲" } : {}), undefined, {}, { states });
    const agent = agentOf(id);
    const st = { app: null, current: null, stale: true };
    states.set(agent, st);
    await h.say(agent, "给张三发明天见", `m-${id}`);
    await h.pre(agent, "cua_run_code", { code: 'await cua.getApp("甲")' });
    await h.pre(agent, "cua_run_code", { code: 'const a = await cua.getApp("甲"); await a.click("1");' }); // 这一轮还没用过 desktop 的那次退回
    const saw = async (name) => { on = name; await h.emit("tools/post-execute", { agent, name: "cua", arguments: "{}" }, { value: view() }, async () => undefined); reads = 0; };
    if (first) await saw(first);
    return { h, st, saw, run: (code) => h.pre(agent, "cua_run_code", { code }), step: (method, params, extra = { parent: {} }) => h.pre(agent, "cua", { method, params: { appHandle: "h", ...params } }, extra) };
  };
  const A = 'const app = await cua.getApp("甲"); ';
  const TYPE = 'await app.typeText("明天见"); await app.pressKey("return");';
  const p = await make("p1", "note");
  assert.equal(await p.run(A + TYPE), "allow");
  assert.equal(await p.run(`const d = await cua.getApp("甲"); const n = "乙"; const app = await cua.getApp(n); ${TYPE}`), "deny", "one app is a variable");
  // 上次读到的是文稿，这会儿开着聊天：现读才看得出
  await p.saw("note");
  on = "chat";
  assert.equal(await p.run(A + TYPE), "deny");
  assert.equal(reads, 1);
  // 用着编号、刚读过的不读；过了一会儿的照样现读
  await p.saw("note");
  on = "chat";
  assert.equal(await p.run(`${A}await app.click("1"); ${TYPE}`), "allow");
  assert.equal(reads, 0);
  p.st.rawAt.set("h", Date.now() - 60_000);
  assert.equal(await p.run(`${A}await app.click("1"); ${TYPE}`), "deny");
  // 还没开着聊天，点了人就打字、回车：整个程序退回；程序里一步步来的，回车那一步退回
  for (const name of ["list", "search"]) {
    await p.saw(name);
    assert.equal(await p.run(`${A}await app.click("4"); ${TYPE}`), "deny", name);
    await p.saw(name);
    assert.equal(await p.step("click", { elementId: "4" }), "allow");
    assert.equal(await p.step("typeText", { text: "明天见" }), "allow");
    assert.equal(await p.step("pressKey", { key: "return" }), "deny", name);
  }
  // 在搜索框里打字回车（没点过别处）照做；没打字的回车、点击照做
  await p.saw("search");
  assert.equal(await p.run(A + TYPE), "allow");
  await p.saw("list");
  assert.equal(await p.run(`${A}await app.click("4"); await app.pressKey("return");`), "allow");
  assert.equal(await p.step("pressKey", { key: "return" }), "allow");
  // 画出来的：程序、单步都交给 desktop；判过不是聊天的照跑
  await p.saw("drawn");
  assert.equal(await p.run(A + TYPE), "deny");
  assert.equal(await p.step("typeText", { text: "明天见" }, {}), "allow");
  assert.equal(await p.step("pressKey", { key: "return" }, {}), "deny");
  (p.st.gate.plainWins ??= new Set()).add(JSON.stringify(["h", "w1"]));
  assert.equal(await p.run(A + TYPE), "allow");
  assert.equal(await p.step("pressKey", { key: "return" }, {}), "allow");
});

test("ptc sessions: a step into an open chat says it cannot be done here instead of pointing to desktop, which is not there either", async () => {
  const chat = { appHandle: "h", windowId: "w1", snapshotId: "s1", focusedWindowId: "w1", windows: [{ windowId: "w1", title: "聊天" }], tree: '- [0] AXWindow "聊天"\n  - AXStaticText "李四"\n  - [3] AXTextArea "消息" = "" focused\n  - [6] AXButton "发送"' };
  const states = new WeakMap();
  for (const [root, want] of [["run_code", /告诉用户：发消息请换一个普通会话/], ["cua", /用 desktop 做/]]) {
    const h = host(async () => ({}), undefined, { tools: { register() {}, names: () => null, get: (name) => (name === root ? { name } : undefined), execute: async () => ({ results: [] }) } }, { states });
    const agent = agentOf(`q-${root}`);
    states.set(agent, { app: null, current: null, stale: true });
    await h.say(agent, "给张三发明天见", `m-${root}`);
    await h.emit("tools/post-execute", { agent, name: "cua", arguments: "{}" }, { value: chat }, async () => undefined);
    const out = await h.verdict(agent, "cua", { method: "pressKey", params: { appHandle: "h", key: "return" } }, { parent: {} });
    assert.equal(out.kind, "deny", root);
    assert.match(out.reason, want, root);
  }
});

test("a fully transparent shot reaches the real check: no picture, said plainly", async (t) => {
  let sharp;
  try { sharp = createRequire(process.execPath)("sharp"); } catch { return t.skip("no sharp"); }
  const file = join(home, "shot.png");
  const h = host(async (method) => {
    if (method === "getApp") return { appHandle: "h", name: "甲", bundleId: "com.example.a" };
    if (method === "listWindows") return [{ windowId: "w1", title: "甲", bounds: { x: 0, y: 0, width: 600, height: 400 } }];
    if (method === "screenshot") return { attachmentId: "a1", width: 600, height: 400 };
    if (method === "getState") return tree("w1", "甲");
    return {};
  }, file);
  const agent = agentOf("q3");
  for (const [alpha, seen] of [[0, false], [1, true]]) {
    await writeFile(file, await sharp({ create: { width: 600, height: 400, channels: 4, background: { r: 255, g: 255, b: 255, alpha } } }).png().toBuffer());
    const out = await h.tool().execute({ op: "observe", app: "甲", shot: true }, { agent });
    assert.equal(Boolean(out.image), seen, out.text);
    assert.equal(/画面这一次截不到/.test(out.text), !seen, out.text);
  }
});

test("a Bot's session never gets the titles of other windows: reading an app, listing the screen, an app that is not there, no app given", { skip: process.platform !== "darwin" }, async () => {
  const windows = seer.windows;
  seer.windows = async () => [
    { id: 9, owner: "聊天", bundleId: "com.example.chat", title: "某某的私聊", bounds: [100, 100, 300, 300], onScreen: true },
    { id: 1, owner: "甲", bundleId: "com.example.a", title: "甲", bounds: [0, 0, 600, 400], onScreen: true },
  ];
  globalThis[Symbol.for("qiao.bot")] = { isBotSession: (id) => id === "bot" };
  let agents = {};
  try {
    const h = host(async (method, params) => {
      if (method === "getApp") {
        if (params.selector !== "甲") throw Object.assign(new Error("APP_UNAVAILABLE: No running or installed application matches selector"), { code: "APP_UNAVAILABLE" });
        return { appHandle: "h", name: "甲", bundleId: "com.example.a" };
      }
      if (method === "listWindows") return [{ windowId: "1", title: "甲", bounds: { x: 0, y: 0, width: 600, height: 400 } }];
      if (method === "getState") return tree("1", "甲");
      if (method === "listApps") return [];
      return {};
    }, undefined, { get: (k) => (k === "agents" ? { get: (id) => agents[id] } : undefined) });
    // Bot 派出去的子任务（几层都算）和 Bot 自己一样；用户自己的会话派出去的照旧
    const sub = (id, parent) => ({ id, session: { id, cwd: QUICK, header: { cwd: QUICK, origin: "subagent", parentSession: parent } } });
    agents = { "bot-1": sub("bot-1", "bot"), bot: agentOf("bot"), person: agentOf("person") };
    for (const [agent, titles] of [[agentOf("bot"), false], [sub("bot-1", "bot"), false], [sub("bot-2", "bot-1"), false], [agentOf("person"), true], [sub("person-1", "person"), true]]) {
      const sid = agent.id;
      const said = async (args) => { try { return (await h.tool().execute(args, { agent })).text; } catch (error) { return error.message; } };
      const [none, screen, missing, read] = [await said({ op: "act", commands: "click 好" }), await said({ op: "observe", screen: true }), await said({ op: "observe", app: "没有这个应用" }), await said({ op: "observe", app: "甲" })];
      for (const [what, text] of Object.entries({ none, screen, missing, read })) assert.equal(text.includes("某某的私聊"), titles, `${sid} ${what}: ${text}`);
      assert.match(screen, /聊天/, "the app's name is still there");
      assert.match(missing, /聊天/);
      assert.equal(/前面还压着/.test(read), titles, read);
    }
  } finally {
    seer.windows = windows;
    delete globalThis[Symbol.for("qiao.bot")];
  }
});

test("clicking something in the interface that is also an app's name: the answer about this message reaches the tool, the app is not opened", { skip: process.platform !== "darwin" }, async () => {
  for (const [choice, launched] of [[CLICK_OPTION, []], ["none", [A]]]) {
    opened.length = 0;
    globalThis.fetch = async () => new Response(JSON.stringify({ answers: { open: { type: "choice", choice, confidence: 0.99 } } }), { status: 200, headers: { "content-type": "application/json" } });
    const h = host(async (method, params) => {
      if (method === "getApp") {
        if (params.selector === S) return { appHandle: "h-s", name: "设置", bundleId: S };
        if (opened.includes(A)) return { appHandle: "h-a", name: "关于", bundleId: A };
        throw Object.assign(new Error("APP_UNAVAILABLE: No running or installed application matches selector"), { code: "APP_UNAVAILABLE" });
      }
      if (method === "listWindows") return [{ windowId: "w2", title: "关于", bounds: { x: 0, y: 0, width: 600, height: 400 } }];
      if (method === "getState") return tree("w2", "关于");
      return {};
    });
    await new Promise((r) => setTimeout(r, 20)); // 应用列表在后台列
    const agent = agentOf(`q-${choice}`);
    await h.say(agent, "点一下关于", `m-${choice}`);
    const out = await h.tool().execute({ op: "observe", app: "关于" }, { agent });
    assert.deepEqual(opened, launched, `${choice}: ${out.text}`);
  }
});

test("a name found by sound: while the user is still talking the judgement waits for the whole sentence (fullAskFor), and is about that one", async () => {
  const judged = [];
  globalThis.fetch = async (_url, init) => {
    const body = String(init?.body ?? "");
    const known = /only|"look"/.test(body) && body.includes("章叁");
    if (known) judged.push(body);
    const answers = known ? { look: { type: "choice", choice: "look", confidence: 0.99 }, same: { type: "choice", choice: "fits", confidence: 0.99 }, head0: { type: "choice", choice: "head", confidence: 0.99 } } : {};
    return new Response(JSON.stringify({ answers }), { status: 200, headers: { "content-type": "application/json" } });
  };
  /** 一个聊天应用：搜「张三」只有网上的，搜拼音有「章叁」；回车打开它。 */
  const chat = () => {
    const st = { box: "", title: "产品部周会", focus: false };
    const layers = { 张三: ["搜索网络结果", "张三", "张三丰", "张三简历"], zhangsan: ["联系人", "章叁"] };
    const onCua = async (method, params) => {
      if (method === "getApp") return { appHandle: "h", name: "聊天", bundleId: "com.example.chat" };
      const windows = [{ windowId: "w1", title: "聊天", bounds: { x: 0, y: 0, width: 600, height: 400 }, isOnScreen: true }];
      if (method === "listWindows") return windows;
      if (method === "click") { st.focus = true; return {}; }
      if (method === "typeText") { st.box = params.text; return {}; }
      if (method === "setValue") { st.box = params.value; return {}; }
      if (method === "pressKey" && params.key === "return" && st.box === "zhangsan") { st.title = "章叁"; st.box = ""; return {}; }
      if (method === "getState") return { appHandle: "h", windowId: "w1", focusedWindowId: "w1", snapshotId: `s${Math.random()}`, windows,
        tree: [`- [1] AXWindow "聊天"`, `  - [2] AXTextField subrole=AXSearchField "搜索" = "${st.box}"${st.focus ? " focused" : ""}`, `  - AXStaticText "${st.title}"`,
          ...(layers[st.box] ? ["  - AXGroup", ...layers[st.box].map((t) => `    - AXStaticText "${t}"`)] : [])].join("\n") };
      return {};
    };
    return { st, onCua };
  };
  const half = "看一下张三", whole = "看一下张三，说说他讲了什么";
  const go = async (id, { start, finish }) => {
    const listening = createListening();
    const { st, onCua } = chat();
    const h = host(onCua, undefined, {}, { listening });
    const agent = agentOf(id);
    start?.(listening, id);
    await h.say(agent, half, `m-${id}`);
    // 走到「等整句说完」时才让这句说完
    const wait = listening.wait;
    listening.wait = (...a) => { const p = wait(...a); setTimeout(() => finish?.(listening, id, st), 20); return p; };
    const out = await h.tool().execute({ op: "act", app: "聊天", commands: "fill 搜索 = 张三\nwait 0.2s" }, { agent });
    return { out, st };
  };
  // 没在说：就是这一轮的话
  let r = await go("a1", {});
  assert.equal(r.st.title, "章叁", r.out.text);
  assert.equal(judged.length, 1);
  assert.ok(judged[0].includes(half));
  // 还在说：说完之前不问、不打开；问的是整句
  judged.length = 0;
  r = await go("a2", { start: (l, id) => { l.start(id); l.sent(id, half, half); }, finish: (l, id, st) => { assert.equal(judged.length, 0, "not judged before the sentence is over"); assert.equal(st.title, "产品部周会"); l.end(id, whole); } });
  assert.equal(r.st.title, "章叁", r.out.text);
  assert.ok(judged.length === 1 && judged[0].includes(whole));
  // 说完了，但模型看到的还是半句：问的也是整句
  judged.length = 0;
  r = await go("a4", { start: (l, id) => { l.start(id); l.sent(id, half, half); l.saw(id, half); l.end(id, whole); assert.ok(l.late(id)); l.saw = () => {}; } });
  assert.ok(judged.length === 1 && judged[0].includes(whole), r.out.text);
  // 没说完就丢了：不问、不打开
  judged.length = 0;
  r = await go("a3", { start: (l, id) => { l.start(id); }, finish: (l, id) => l.end(id, null) });
  assert.equal(judged.length, 0);
  assert.equal(r.st.title, "产品部周会");
  assert.match(r.out.text, /只有读音一样的「章叁」，是它吗/);
});

/** 真走 apply() 的快捷输入：壳和 dsh 都是假的，decide 是决策模型那头的回答。 */
async function quickHost(decide = () => new Response("{}", { status: 500 }), direct = "0") {
  // 壳那一头：轮询发来的话、收状态；dsh 那一头：建会话、收下这句，这一轮一直没完
  const queue = [], statuses = [], prompts = [], stops = [];
  let wake = () => {};
  const push = (r) => { queue.push(r); wake(); };
  const until = async (check, what) => { for (let i = 0; i < 400; i += 1) { const v = check(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); } assert.fail(`timed out waiting for ${what}`); };
  globalThis.__qiaoQuickEnv = { api: "http://quick.test/agent", token: "tok" };
  process.env.QIAO_QUICK_ONE_SESSION = "0";
  process.env.QIAO_QUICK_DIRECT = direct;
// 连 dsh 用的 Peer 要整个 dsh 才建得出来：换成空的
  const dir = join(home, "runtime", "node_modules", "@deepseek-ai"), pkg = join(dir, "dsh", "package.json"), before = process.env.QIAO_DSH_PACKAGE;
  await mkdir(join(dir, "dsh"), { recursive: true });
  await mkdir(join(dir, "dsh-client-connection"), { recursive: true });
  await writeFile(pkg, "{}");
  await writeFile(join(dir, "dsh-client-connection", "package.json"), '{ "type": "module", "main": "index.js" }');
  await writeFile(join(dir, "dsh-client-connection", "index.js"), "export class Peer { dispose() {} }");
  process.env.QIAO_DSH_PACKAGE = pkg;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url?.url ?? url);
    if (!u.startsWith("http://quick.test/agent")) return decide(init);
    if (u.endsWith("/status")) { statuses.push(JSON.parse(init.body)); return new Response(null, { status: 204 }); }
    const next = u.endsWith("/next"); // 别的（送声音的）一直挂着
    if (!next || !queue.length) await new Promise((resolve, reject) => { if (next) wake = resolve; init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }); });
    return queue.length ? Response.json(queue.shift()) : new Response(null, { status: 204 });
  };
  const h = host(async () => ({}), undefined, {
    effect: (fn) => { const stop = fn(); if (typeof stop === "function") stops.push(stop); },
    cuaEnabled: true,
    connection: {
      allowsRemoteAuthorities: true,
      createSharedFetchHandler: () => ({ fetch: async (request) => {
        const { method, payload } = await request.json();
        if (method === "session/prompt") prompts.push(payload.args.request);
        return Response.json({ result: { ok: true, value: method === "session/create" ? { sessionId: "q-card" } : { accepted: true } } });
      } }),
    },
    typertGateway: { wireStream: { open: async (_endpoint, _args, _empty, _peer, signal) => (async function* () { await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true })); })() } },
  });
  const close = () => {
    for (const stop of stops) { try { stop(); } catch { /* 收尾 */ } }
    delete globalThis.__qiaoQuickEnv;
    delete process.env.QIAO_QUICK_ONE_SESSION;
    delete process.env.QIAO_QUICK_DIRECT;
    if (before === undefined) delete process.env.QIAO_DSH_PACKAGE; else process.env.QIAO_DSH_PACKAGE = before;
  };
  return { h, push, until, statuses, prompts, close };
}

test("words the user writes into the box's question card count as said: the path in them is let through", async () => {
  const { h, push, until, statuses, prompts, close } = await quickHost();
  try {
    push({ id: "a", text: "把那个文件读一下" });
    await until(() => prompts.length, "the prompt");
    await until(() => statuses.some((s) => s.id === "a" && s.phase === "started"), "started");
    const agent = agentOf("q-card");
    const command = "cat ~/Library/Application\\ Support/Foo/a.json";
    assert.equal(await h.pre(agent, "bash", { command }), "deny");
    const answered = h.ask({ agent, questions: [{ id: "q1", question: "哪个文件？", options: [{ label: "桌面上的" }] }], signal: new AbortController().signal });
    const card = await until(() => statuses.find((s) => s.phase === "ask"), "the card in the box");
    push({ id: "a", answer: { ask: card.ask.id, answers: [{ id: "q1", selected: [], custom: "~/Library/Application Support/Foo/a.json" }] } });
    await answered;
    assert.equal(await h.pre(agent, "bash", { command }), "allow");
  } finally {
    close();
  }
});

/** 决策模型总说是弄窗口、最像「设置」。 */
async function aimHost() {
  const asked = [];
  const host = await quickHost(async (init) => {
    const q = JSON.parse(init.body);
    const at = q.questions ? q : q.input ?? q;
    asked.push(at);
    const pick = { t_kind: "弄一个已经开着的窗口", t_window: "设置" };
    return Response.json({ answers: Object.fromEntries(Object.keys(at.questions ?? {}).filter((k) => pick[k]).map((k) => [k, { type: "choice", choice: pick[k], confidence: 0.95 }])) });
  }, "");
  return { ...host, asked };
}

test("an app's name heard wrong: the answer reaches the words handed to the model, with the real app list and windows", { skip: process.platform !== "darwin" }, async () => {
  const { h, asked, push, until, prompts, close } = await aimHost();
  try {
    await new Promise((r) => setTimeout(r, 30)); // 应用列表在后台列
    push({ id: "a", text: "关掉射知。", said: true });
    const sent = await until(() => prompts[0], "the prompt");
    assert.equal(sent.content[0].text, "关掉射知。\n[Qiao] 名字多半听错了：说的应该是「设置」（正开着）。");
    assert.ok(asked.some((q) => q.questions?.t_window), "asked in one call");
    // 附的那句里的应用名不算用户说的：不拿它去问决策模型这句说到哪个应用
    asked.length = 0;
    const message = { id: "m-early", source: { kind: "user" }, content: sent.content };
    await h.emit("session/event", agentOf("q-early").session, { type: "agent/inbox/spliced", data: { target: "next-turn", inserted: [message] } }); // 排进下一轮时
    await h.say(agentOf("q-card"), sent.content[0].text, "m-aim"); // 收下时
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(!JSON.stringify(asked).includes("听错了"), JSON.stringify(asked));
  } finally {
    close();
  }
});

test("the same for a turn begun while talking: asked on its own, with both hearings", { skip: process.platform !== "darwin" }, async () => {
  const { asked, push, until, prompts, close } = await aimHost();
  try {
    // 说到一半就开始了的那一轮：单问，两次听到的都给
    await new Promise((r) => setTimeout(r, 30));
    push({ id: "b", text: "帮我关掉射知的窗口", partial: true });
    await new Promise((r) => setTimeout(r, 30));
    push({ id: "b", text: "帮我关掉射知的窗口", partial: true });
    await until(() => prompts.length, "started while talking");
    push({ id: "b", text: "帮我关掉蛇纸的窗口。", said: true });
    const fin = await until(() => prompts.find((p) => p.requestId === "b~f"), "the whole sentence");
    assert.match(fin.content[0].text, /「帮我关掉射知的窗口」[^]*「帮我关掉蛇纸的窗口。」[^]*\n\[Qiao\] 名字多半听错了：说的应该是「设置」（正开着）。$/);
    assert.equal(asked.find((q) => q.questions?.t_first)?.state.heard_first, "帮我关掉射知的窗口");
    assert.deepEqual(asked.filter((q) => q.questions?.t_window).map((q) => q.state.windows_on_screen), [["设置"], ["设置"]], "once at the start, once more as the name changed; only the apps' names, no titles");
  } finally {
    close();
  }
});

test("asked while talking and the name has not changed since: the whole sentence uses that answer; a sentence that has used up its questions is not asked", { skip: process.platform !== "darwin" }, async () => {
  const { withTurn, turnAsks, TURN_ASKS_MAX, createDecider } = await import(join(PLUGIN, "lib/decide.js"));
  for (const [full, more] of [[false, false], [true, false], [false, true]]) {
    const { asked, push, until, prompts, close } = await aimHost();
    const id = full ? "full" : more ? "more" : "kept";
    try {
      await new Promise((r) => setTimeout(r, 30));
      if (full) { // 这句已经问满了
        const ask = createDecider({ key: async () => "k", env: {}, fetch: async () => Response.json({ answers: {} }) });
        await withTurn(id, async () => { for (let i = 0; i < TURN_ASKS_MAX; i += 1) await ask({}, {}); assert.equal(turnAsks(), TURN_ASKS_MAX); });
        assert.equal(withTurn("another", turnAsks), 0);
      }
      push({ id, text: "帮我关掉射知的窗口", partial: true });
      await new Promise((r) => setTimeout(r, 30));
      push({ id, text: "帮我关掉射知的窗口", partial: true });
      await until(() => prompts.length, "started while talking");
      await new Promise((r) => setTimeout(r, 30));
      push({ id, text: more ? "帮我关掉射知的窗口，不对，是关掉后面那个。" : "帮我关掉射知的窗口。", said: true });
      const fin = await until(() => prompts.find((p) => p.requestId === `${id}~f`), "the whole sentence");
      assert.equal(/应该是「设置」/.test(fin.content[0].text), !full, fin.content[0].text);
      assert.deepEqual(asked.filter((q) => q.questions?.t_window).map((q) => q.state.said), full ? [] : more ? ["帮我关掉射知的窗口", "帮我关掉射知的窗口，不对，是关掉后面那个。"] : ["帮我关掉射知的窗口"], "asked again only when there are more words");
    } finally {
      close();
    }
  }
});

test("a box asking about unsaved work, seen in a cua result: the real hook refuses acting through cua / cua_run_code until it is gone", async () => {
  const h = host(async () => ({}));
  const agent = agentOf("s1");
  await h.say(agent, "关掉它", "m1");
  const saw = (tree) => h.emit("tools/post-execute", { agent, name: "cua", arguments: "{}" }, { value: { tree } }, async () => ({ kind: "allow" }));
  const click = { method: "click", params: { appHandle: "h", elementId: "3" } };
  assert.equal(await h.pre(agent, "cua", click), "allow");
  await saw('- [1] AXWindow "文稿"\n  - [2] AXSheet "提示"\n    - AXStaticText "要保存更改吗？"');
  assert.equal(await h.pre(agent, "cua", click), "deny");
  assert.equal(await h.pre(agent, "cua_run_code", { code: 'await app.click({ elementId: "3" })' }), "deny");
  assert.equal(await h.pre(agent, "cua", { method: "getState", params: {} }), "allow");
  await saw('- [1] AXWindow "文稿"');
  assert.equal(await h.pre(agent, "cua", click), "allow");
});

