// dsh-qiao-desktop: 边说边做（lib/listen.js）——说完之前放行什么、挂着的说完以后照做还是退回。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/listen.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { addsOn, createListening, EARLY_ON, earlyEnabled, earlyMessage, finalMessage, gateListening, goesAhead, heldGoes, heldQuestion, HELD_GO_MIN, heldReason, listenText, progressMessage, readOnlyCall, sameWords } = await import(join(PLUGIN, "lib/listen.js"));

test("sameWords: the end punctuation speech recognition adds does not count", () => {
  assert.equal(sameWords("打开微信给张三。", "打开微信给张三"), true);
  assert.equal(sameWords("打开微信给张三", "打开微信给李四"), false);
  // 句中的标点、空白、全角半角也不算（12-21：整句再识别一遍常只差这些）
  assert.equal(sameWords("给张三，发消息。", "给张三发消息"), true);
  assert.equal(sameWords("打开微信，给张三发 Hello。", "打开微信给张三发Ｈｅｌｌｏ"), true);
  assert.equal(sameWords("打开QQ", "打开 ＱＱ！"), true);
  assert.equal(sameWords("「下午」3：30开会", "下午3:30开会"), true);
  // NFKC 把「…」变成「...」：连着的句点当省略号
  assert.equal(sameWords("打开微信…给张三", "打开微信给张三"), true);
  assert.equal(sameWords("打开微信...给张三", "打开微信给张三"), true);
  assert.equal(sameWords("发到a.com", "发到acom"), false);
  // 数字里的符号、别的符号、大小写算
  assert.equal(sameWords("15万", "1.5万"), false);
  assert.equal(sameWords("-5度", "5度"), false);
  assert.equal(sameWords("50%", "50"), false);
  assert.equal(sameWords("3:30", "330"), false);
  assert.equal(sameWords("发到a.b@c.com", "发到ab@ccom"), false);
  assert.equal(sameWords("ABC", "abc"), false);
  assert.equal(sameWords("", ""), false);
  assert.equal(sameWords(null, "x"), false);
});

test("listenText tells our notes apart and takes out what the user said", () => {
  assert.deepEqual(listenText(earlyMessage("打开微信给张三")), { kind: "early", heard: "打开微信给张三" });
  assert.deepEqual(listenText(progressMessage("打开微信给张三发明天开会")), { kind: "progress", heard: "打开微信给张三发明天开会" });
  assert.deepEqual(listenText(finalMessage("打开微信给李四\n发明天开会", false)), { kind: "final", heard: "打开微信给李四\n发明天开会" });
  // 应用名对不上、前后听到的又不一样：两次都给，不说以整句为准；接着往下说的、别的地方（人名、内容）不一样的照旧
  const twice = finalMessage("关掉 Siri。", false, "关掉 Safari", { app: true });
  assert.equal(finalMessage("给李四发你好", false, "给张三发你好"), finalMessage("给李四发你好", false));
  assert.ok(twice.includes("「关掉 Safari」") && twice.includes("「关掉 Siri。」") && !twice.includes("以这句为准"), twice);
  assert.deepEqual(listenText(`${twice}\n[Qiao] 名字多半听错了：说的应该是「Safari」（正开着）。`), { kind: "final", heard: "关掉 Siri。" });
  assert.equal(finalMessage("打开微信发你好", false, "打开微信", { app: true }), finalMessage("打开微信发你好", false));
  assert.deepEqual(listenText(finalMessage("打开微信", true)), { kind: "final", heard: null });
  assert.equal(listenText("打开微信给张三"), null);
  assert.equal(listenText("[Qiao] 别的说明"), null);
});

test("readOnlyCall: looking, finding and opening go ahead while the user talks; typing, keys, sending, commands and questions wait", () => {
  const act = (commands, extra = {}) => ["desktop", { op: "act", commands, ...extra }];
  const yes = [
    ["read", { path: "/a" }], ["grep", {}], ["web_search", { query: "x" }], ["web_fetch", {}],
    ["desktop", { op: "observe", app: "微信" }], ["desktop", { op: "watch", text: "x" }], ["desktop", { app: "微信" }],
    act("find 张三\nwait 1s"), act("doubleclick 项目.key\nexpect 项目"),
    ["cua_run_code", { code: "const t = await app.getAccessibilityTree(); inspect(t)" }],
    ["cua", { method: "getState", params: {} }],
  ];
  const no = [
    ["bash", { command: "ls" }], ["write", {}], ["edit", {}], ["ask_user_question", {}], ["some_new_tool", {}],
    ["desktop", { op: "task", goal: "给张三发明天开会" }], ["desktop", { goal: "给张三发" }], act("find 张三", { goal: "发消息" }),
    act("type 明天开会"), act("find 张三\ntype 明天开会"), act("key enter"), act("fill 名称 = 王芳"), act("find 发送"), act("click 提交订单"),
    act("click 150,150"), act("find 删除"), act("click 确定"), act("repeat key down 3s"), act("这不是指令"), act(""),
    ["cua_run_code", { code: "await app.click({ x: 1 })" }], ["cua", { method: "click", params: {} }],
  ];
  for (const [name, args] of yes) assert.equal(readOnlyCall(name, args), true, `${name} ${JSON.stringify(args)}`);
  for (const [name, args] of no) assert.equal(readOnlyCall(name, args), false, `${name} ${JSON.stringify(args)}`);
  // 按编号点的：看这个编号在界面上叫什么；查不到的不点
  const names = { 12: "张三", 13: "发送", 14: "" };
  const nameOf = (ref) => names[ref] ?? null;
  assert.equal(readOnlyCall(...act("click #12"), nameOf), true);
  assert.equal(readOnlyCall(...act("click #13"), nameOf), false);
  assert.equal(readOnlyCall(...act("click #14"), nameOf), false);
  assert.equal(readOnlyCall(...act("click #99"), nameOf), false);
});

test("heldReason: same sentence goes ahead; a changed one is sent back with the whole sentence; not finished is refused", () => {
  assert.equal(heldReason("打开微信给张三发明天开会", "打开微信给张三发明天开会。"), null);
  assert.match(heldReason("打开微信给张三", "打开微信给张三发明天开会"), /没有执行[\s\S]*「打开微信给张三发明天开会」/);
  assert.match(heldReason(null, "打开微信"), /没有执行/, "the model never saw any of it");
  assert.match(heldReason("打开微信", null), /没说完/);
});

test("gateListening: a held find/fill step whose sentence changed asks the decision model — 照做 lets it go, 重写 refuses it even when the words only went on (a correction at the end), no answer falls back to addsOn; send-like steps and unchanged sentences never ask", async () => {
  const search = { op: "act", app: "微信", commands: "key cmd+1\nfill 搜索 = 张三" };
  const run = async (final, answer, args = search) => {
    const listen = createListening();
    listen.start("s");
    const early = earlyMessage("打开微信给张三");
    listen.sent("s", early, "打开微信给张三");
    listen.saw("s", early);
    const asked = [];
    const judgeHeld = async (seen, whole, commands) => { asked.push([seen, whole, commands]); return answer; };
    const pending = gateListening(listen, { sessionId: "s", name: "desktop", args, judgeHeld });
    listen.end("s", final);
    return { out: await pending, asked };
  };
  // the words only went on, the model says the sentence overturned the step (「…，不对，给李四」)
  const corrected = await run("打开微信给张三，不对，给李四发", false);
  assert.equal(corrected.out.kind, "deny");
  assert.deepEqual(corrected.asked, [["打开微信给张三", "打开微信给张三，不对，给李四发", "key cmd+1\nfill 搜索 = 张三"]]);
  // the transcript changed a few words, the step still holds
  assert.equal((await run("打开为信，给张三发个你好", true)).out, null);
  // no answer: addsOn as before
  assert.equal((await run("打开微信给张三发明天开会", null)).out, null);
  assert.equal((await run("打开微信，给张三发明天开会", null)).out.kind, "deny");
  // same sentence: no question
  assert.deepEqual((await run("打开微信给张三。", false)).asked, []);
  // a send-like step: never asked, refused when the sentence changed
  const send = await run("打开微信给张三发明天开会", true, { op: "act", app: "微信", commands: "type 明天开会\nkey return" });
  assert.deepEqual(send.asked, []);
  assert.equal(send.out.kind, "deny");
});

test("heldQuestion / heldGoes: the step, what was heard then and the whole sentence go to the decision model; 照做 needs 0.95", () => {
  const q = heldQuestion("打开微信给张三", "打开微信给张三发明天开会", "fill 搜索 = 张三");
  assert.deepEqual(Object.keys(q.questions.held.criteria), ["照做", "重写"]);
  assert.equal(q.state.heard_then, "打开微信给张三");
  assert.equal(q.state.step, "fill 搜索 = 张三");
  assert.equal(HELD_GO_MIN, 0.95);
  const ans = (choice, confidence) => ({ answers: { held: { choice, confidence } } });
  assert.equal(heldGoes(ans("照做", 0.97)), true);
  assert.equal(heldGoes(ans("照做", 0.9)), false);
  assert.equal(heldGoes(ans("重写", 1)), false);
  assert.equal(heldGoes(null), false);
});

test("gateListening: not listening goes on; read-only goes on; the rest waits and is decided by what the model had seen", async () => {
  const listen = createListening();
  const write = { op: "act", commands: "type 明天开会\nkey enter" };
  assert.equal(await gateListening(listen, { sessionId: "s1", name: "desktop", args: write }), null, "not listening");

  listen.start("s1");
  const early = earlyMessage("打开微信给张三");
  listen.sent("s1", early, "打开微信给张三");
  assert.equal(listen.seen("s1"), null);
  listen.saw("s1", early);
  listen.saw("s1", "别的消息");
  assert.equal(listen.seen("s1"), "打开微信给张三");
  assert.equal(await gateListening(listen, { sessionId: "s1", name: "desktop", args: { op: "observe" } }), null, "read-only goes ahead");

  // 写的时候只听到前半句：说完整句变了，退回
  const early1 = gateListening(listen, { sessionId: "s1", name: "desktop", args: write });
  const more = progressMessage("打开微信给张三发明天开会");
  listen.sent("s1", more, "打开微信给张三发明天开会");
  listen.saw("s1", more);
  // 写的时候已经听到整句：说完一样，照做
  const late = gateListening(listen, { sessionId: "s1", name: "desktop", args: write });
  let settled = false;
  void late.then(() => { settled = true; });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(settled, false, "held until the user finishes");
  listen.end("s1", "打开微信给张三发明天开会。");
  const refused = await early1;
  assert.equal(refused.kind, "deny");
  assert.equal(refused.info.code, "qiao-desktop/listening");
  assert.match(refused.reason, /打开微信给张三发明天开会/);
  assert.equal(await late, null);
  assert.equal(listen.on("s1"), false);

  // 说一半不说了：挂着的都不做
  listen.start("s2");
  const dropped = gateListening(listen, { sessionId: "s2", name: "bash", args: { command: "ls" } });
  listen.end("s2", null);
  assert.match((await dropped).reason, /没说完/);

  // 这一轮停了（signal）：cancel
  listen.start("s3");
  const stop = new AbortController();
  const cancelled = gateListening(listen, { sessionId: "s3", name: "bash", args: {}, signal: stop.signal });
  stop.abort();
  assert.deepEqual(await cancelled, { kind: "cancel" });
  listen.end("s3", null);
});

test("createListening: lets go by itself after maxMs; starting again lets go of the old waiters", async () => {
  const fired = [];
  const timers = { setTimeout: (fn) => { fired.push(fn); return fired.length; }, clearTimeout: () => {} };
  const listen = createListening({ maxMs: 1000, timers });
  listen.start("s1");
  const w = listen.wait("s1");
  fired[0]();
  assert.deepEqual(await w, { final: null });
  assert.equal(listen.on("s1"), false);
  listen.start("s2");
  const old = listen.wait("s2");
  listen.start("s2");
  assert.deepEqual(await old, { final: null });
  assert.equal(listen.on("s2"), true);
  assert.deepEqual(await listen.wait("nobody"), { final: null });
});

test("createListening keyboard: words written into the box by an input method hold the keyboard until the sentence ends, or graceMs after it was handed in; a signal or a plain session does not wait", async () => {
  const { KEYBOARD_GRACE_MS } = await import(join(PLUGIN, "lib/listen.js"));
  assert.equal(KEYBOARD_GRACE_MS, 1000);
  const timers = { list: [], setTimeout(fn, ms) { this.list.push({ fn, ms }); return this.list.length; }, clearTimeout(id) { if (this.list[id - 1]) this.list[id - 1].fn = () => {}; } };
  const listen = createListening({ timers });
  const settled = (p) => Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), 10))]);
  // Qiao's own listening: nothing held
  listen.start("mic");
  assert.equal(listen.keyboard("mic"), false);
  assert.equal(await settled(listen.keyboardFree("mic")), true);
  assert.equal(await settled(listen.keyboardFree("nobody")), true);
  // the sentence ends: let go
  listen.start("s1", { keyboard: true });
  assert.equal(listen.keyboard("s1"), true);
  const w1 = listen.keyboardFree("s1");
  assert.equal(await settled(w1), false, "held while the words are being written");
  listen.end("s1", "打开微信给张三");
  assert.equal(await settled(w1), true);
  // handed in, the end late: at most graceMs more
  listen.start("s2", { keyboard: true });
  const w2 = listen.keyboardFree("s2");
  listen.handed("s2");
  const grace = timers.list.at(-1);
  assert.equal(grace.ms, 1000);
  assert.equal(await settled(w2), false);
  grace.fn();
  assert.equal(await settled(w2), true);
  assert.equal(listen.keyboard("s2"), false);
  assert.equal(listen.on("s2"), true, "still listening (the last words not told yet): only the keyboard is let go");
  // handed with something to wait for first (apps brought to the front): let go only after it
  const real = createListening({ graceMs: 200 });
  real.start("s4", { keyboard: true });
  let fronted;
  const fronting = new Promise((r) => { fronted = r; });
  const w4 = real.keyboardFree("s4");
  real.handed("s4", fronting);
  real.end("s4", "整句");
  assert.equal(await settled(w4), false, "the sentence ended, the apps not in front yet");
  fronted();
  assert.equal(await settled(w4), true);
  // ...but not forever
  real.start("s5", { keyboard: true });
  const w5 = real.keyboardFree("s5");
  real.handed("s5", new Promise(() => {}));
  real.end("s5", "整句");
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(await settled(w5), true, "graceMs at most");
  // what the waiters get: whether the sentence counts (dropped, Esc, stopped: false); asked after the end, the end's
  real.start("k1", { keyboard: true });
  const kept = real.keyboardFree("k1");
  real.end("k1", "整句");
  assert.equal(await kept, true);
  real.start("k2", { keyboard: true });
  const dropped = real.keyboardFree("k2");
  real.end("k2", null);
  assert.equal(await dropped, false, "dropped: the apps opened behind stay there");
  assert.equal(await real.keyboardFree("k2"), false, "asked after the end: the end's");
  assert.equal(await real.keyboardFree("k1"), true);
  assert.equal(await real.keyboardFree("never"), true, "nothing heard of it: nothing to hold back");
  const gone = new AbortController();
  real.start("k3", { keyboard: true });
  const aborted = real.keyboardFree("k3", gone.signal);
  gone.abort();
  assert.equal(await aborted, false);
  real.end("k3", null);
  // a stopped call stops waiting
  listen.start("s3", { keyboard: true });
  const stop = new AbortController();
  const w3 = listen.keyboardFree("s3", stop.signal);
  stop.abort();
  assert.equal(await settled(w3), true);
  listen.end("s2", null);
  listen.end("s3", null);
});

test("holdingCalls: activating, keys, typing, pasting, real-mouse clicks and batches wait for the box to let go of the keyboard; reads, clicks sent to the window and AX actions do not", async () => {
  const { holdingCalls, takesKeyboard } = await import(join(PLUGIN, "lib/listen.js"));
  for (const m of ["activate", "show", "pressKey", "typeText", "paste", "drag", "mouseMove", "toggleMouse"]) assert.equal(takesKeyboard(m, {}), true, m);
  for (const m of ["getState", "listWindows", "screenshot", "click", "performAction", "invoke", "setValue", "getApp"]) assert.equal(takesKeyboard(m, {}), false, m);
  assert.equal(takesKeyboard("click", { useSystemInput: true }), true);
  const order = [];
  let free;
  const gate = new Promise((r) => { free = r; });
  const driver = { call: async (m) => { order.push(m); return m; }, batch: async (reqs) => { order.push(`batch ${reqs.length}`); return "b"; } };
  const held = holdingCalls(driver, async () => { await gate; });
  const act = held.call("activate", { appHandle: 1 });
  const keys = held.batch([1, 2], null);
  assert.equal(await held.call("getState", {}), "getState");
  assert.equal(await held.call("click", { elementId: 3 }), "click");
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(order, ["getState", "click"], "nothing that takes the keyboard yet");
  free();
  assert.equal(await act, "activate");
  assert.equal(await keys, "b");
  assert.deepEqual(order, ["getState", "click", "activate", "batch 2"]);
  assert.equal(holdingCalls({ call: async () => 1 }, async () => {}).batch, undefined);
});

test("addsOn: the whole sentence only goes on after what the model saw", () => {
  assert.equal(addsOn("打开微信给文件传输助手。", "打开微信给文件传输助手发你好。"), true);
  assert.equal(addsOn("打开微信给张三", "打开微信给李四发你好"), false, "changed in the middle");
  assert.equal(addsOn("打开微信给张三", "打开微信给张三。"), false, "the same is not going on");
  assert.equal(addsOn(null, "打开微信"), false);
  assert.equal(addsOn("", "打开微信"), false);
});

test("goesAhead: finding, opening and filling a named field go ahead when the user only went on; typing, sending keys and sending buttons do not", () => {
  const yes = (commands, nameOf) => goesAhead("desktop", { op: "act", commands }, nameOf);
  assert.equal(yes("key cmd+1\nfill 搜索 = 文件传输助手\nwait 1s"), true);
  assert.equal(yes("find 文件传输助手\nclick 文件传输助手\nexpect 文件传输助手"), true);
  assert.equal(yes("type 你好"), false, "typing: the rest of the sentence may change the words");
  assert.equal(yes("fill 搜索 = x\nkey return"), false, "return often sends");
  assert.equal(yes("key backspace"), false);
  assert.equal(yes("key a"), false, "a bare letter is typing");
  assert.equal(yes("click 发送"), false);
  assert.equal(yes("fill 消息 = 你好\nclick 发送"), false);
  assert.equal(yes("click #4", () => "提交"), false);
  assert.equal(yes("click #4", () => "联系人"), true);
  assert.equal(yes("click 100,200"), false, "a point: no knowing what it is");
  assert.equal(goesAhead("desktop", { op: "act", goal: "发你好", commands: "find 张三" }), false, "a goal: the fast model goes on by itself");
  assert.equal(goesAhead("desktop", { op: "task", goal: "找张三" }), false);
  assert.equal(goesAhead("cua_run_code", { code: "x" }), false);
});

test("heldReason: a step that goes ahead runs when the user only went on, not when they changed what they said", () => {
  assert.equal(heldReason("打开微信给张三", "打开微信给张三发你好", true), null);
  assert.match(heldReason("打开微信给张三", "打开微信给张三发你好", false), /整句是/);
  assert.match(heldReason("打开微信给张三", "打开微信给李四发你好", true), /整句是/);
  assert.match(heldReason("打开微信给张三", null, true), /没说完/);
});

test("earlyMessage / progressMessage tell the model the app already opened, and listenText keeps only what the user said", () => {
  assert.match(earlyMessage("打开微信给张三", "微信"), /「微信」已经打开到最前面了，不用再打开，也不用等它。/);
  assert.doesNotMatch(earlyMessage("打开微信给张三"), /已经打开/);
  assert.deepEqual(listenText(earlyMessage("打开微信给张三", "微信")), { kind: "early", heard: "打开微信给张三" });
  assert.deepEqual(listenText(progressMessage("打开微信给张三发你好", "微信")), { kind: "progress", heard: "打开微信给张三发你好" });
  // several opened in one sentence (「打开微信，打开QQ」): all named, the last in front
  assert.match(earlyMessage("打开微信，打开QQ", ["微信", "QQ"]), /「微信」「QQ」都已经打开了，最前面的是「QQ」/);
  assert.equal(earlyMessage("打开微信", ["微信"]), earlyMessage("打开微信", "微信"));
  assert.equal(progressMessage("打开微信", []), progressMessage("打开微信"));
  assert.deepEqual(listenText(progressMessage("打开微信，打开QQ，打开备忘录", ["备忘录"])), { kind: "progress", heard: "打开微信，打开QQ，打开备忘录" });
  assert.equal(progressMessage("x"), listenText(progressMessage("x")) && progressMessage("x"));
});

test("the switch: EARLY_ON unless QIAO_QUICK_EARLY says otherwise", () => {
  assert.equal(earlyEnabled({}), EARLY_ON);
  for (const v of ["0", "off", "false", " OFF "]) assert.equal(earlyEnabled({ QIAO_QUICK_EARLY: v }), false, v);
  for (const v of ["1", "on", "true"]) assert.equal(earlyEnabled({ QIAO_QUICK_EARLY: v }), true, v);
  assert.equal(earlyEnabled({ QIAO_QUICK_EARLY: "maybe" }), EARLY_ON);
});

test("不等停顿就开始: its own switch (env first, off with the main switch); the question carries the half sentence and the opened apps; only 能开始 at READY_MIN or more starts", async () => {
  const { EARLY_READY_ON, earlyReadyEnabled, readyQuestion, readyGoes, readyAnswer, READY_MIN } = await import(join(PLUGIN, "lib/listen.js"));
  assert.equal(earlyReadyEnabled({}), EARLY_ON && EARLY_READY_ON);
  assert.equal(earlyReadyEnabled({ QIAO_QUICK_EARLY_READY: "0" }), false);
  assert.equal(earlyReadyEnabled({ QIAO_QUICK_EARLY_READY: "1" }), EARLY_ON, "on as far as the main switch lets it");
  assert.equal(earlyReadyEnabled({ QIAO_QUICK_EARLY: "0", QIAO_QUICK_EARLY_READY: "1" }), false, "the main switch off turns it off too");

  assert.equal(readyQuestion("  "), null);
  const q = readyQuestion("打开飞书，找到星辰数字工作群", ["飞书"]);
  assert.equal(q.state.heard, "打开飞书，找到星辰数字工作群");
  assert.match(q.state.opened, /飞书/);
  assert.deepEqual(Object.keys(q.questions.ready.criteria), ["能开始", "继续听"]);
  assert.equal(readyQuestion("打开飞书").state.opened, undefined);

  const ans = (choice, confidence) => ({ answers: { ready: { choice, confidence } } });
  assert.equal(readyGoes(ans("能开始", READY_MIN)), true);
  assert.equal(readyGoes(ans("能开始", READY_MIN - 0.01)), false);
  assert.equal(readyGoes(ans("继续听", 0.99)), false);
  assert.equal(readyGoes(null), false);
  assert.ok(Math.abs(readyAnswer(ans("继续听", 0.8)).confidence - 0.2) < 1e-9, "confidence is for 能开始");
});

test("skip lines (`skip N if 会话 = X`, also `chat =`) only read the screen: let through like wait; the lines they skip are still judged one by one", () => {
  const act = (commands) => ({ op: "act", commands });
  assert.equal(readOnlyCall("desktop", act("skip 2 if 会话 = 星辰数字工作群\nfind 搜索\nclick 星辰数字工作群")), true);
  assert.equal(readOnlyCall("desktop", act("skip 1 if chat = 张三")), true, "a skip line alone");
  assert.equal(readOnlyCall("desktop", act("skip 1 if 会话 = 张三\ntype 你好")), false, "a skipped typing line is still held");
  assert.equal(readOnlyCall("desktop", act("skip 1 if 会话 = 张三\nclick 发送")), false, "a skipped send is still held");
  assert.equal(goesAhead("desktop", act("skip 2 if 会话 = 张三\nkey cmd+f\nfill 搜索 = 张三")), true);
  assert.equal(goesAhead("desktop", act("skip 1 if chat = 张三\ntype 明天开会")), false, "typing is not let ahead because of a skip before it");
  assert.equal(goesAhead("desktop", act("skip 1 if 会话 = 张三\nkey enter")), false);
});

test("补充还是改口: the question carries what was said before and the new words; only 补充 at ADD_ON_MIN or more keeps the step going", async () => {
  const { addOnQuestion, addOnAnswer, ADD_ON_MIN } = await import(join(PLUGIN, "lib/listen.js"));
  const q = addOnQuestion("画完之后把图片保存下来", "然后发到工作群里");
  assert.equal(q.state.doing, "画完之后把图片保存下来");
  assert.equal(q.state.said, "然后发到工作群里");
  assert.deepEqual(Object.keys(q.questions.addon.criteria), ["补充", "改口", "问问这件事", "另一件"]);
  assert.equal(q.state.latest, undefined, "no last words from the assistant: not in the question");
  assert.equal(addOnQuestion("查明天的天气", "后天呢", "明天北京晴，3 到 12 度。").state.latest, "明天北京晴，3 到 12 度。");
  const ans = (choice, confidence) => ({ answers: { addon: { choice, confidence } } });
  assert.equal(addOnAnswer(ans("补充", ADD_ON_MIN)).addOn, true);
  assert.equal(addOnAnswer(ans("补充", ADD_ON_MIN - 0.01)).addOn, false);
  assert.equal(addOnAnswer(ans("改口", 0.99)).addOn, false);
  assert.equal(addOnAnswer(null).addOn, false);
});

test("另一件 (user 12-21: something new said while one runs): only at ADD_ON_OTHER_MIN (0.9 since 定稿 §5) or more goes as a new one; a correction or an unsure answer never does; chosen is the picked option's confidence (for the log)", async () => {
  const { addOnAnswer, ADD_ON_OTHER, ADD_ON_OTHER_MIN } = await import(join(PLUGIN, "lib/listen.js"));
  assert.equal(ADD_ON_OTHER_MIN, 0.9);
  const ans = (choice, confidence) => ({ answers: { addon: { choice, confidence } } });
  assert.deepEqual(addOnAnswer(ans(ADD_ON_OTHER, ADD_ON_OTHER_MIN)), { addOn: false, ask: false, other: true, confidence: 0, choice: ADD_ON_OTHER, chosen: ADD_ON_OTHER_MIN });
  assert.equal(addOnAnswer(ans(ADD_ON_OTHER, 0.95)).chosen, 0.95, "the log shows 另一件's own confidence, not 补充's 0");
  // 问问这件事: never 另一件; at ADD_ON_MIN it does not start the step over either
  const { ADD_ON_ASK, ADD_ON_MIN } = await import(join(PLUGIN, "lib/listen.js"));
  assert.deepEqual(addOnAnswer(ans(ADD_ON_ASK, ADD_ON_MIN)), { addOn: false, ask: true, other: false, confidence: 0, choice: ADD_ON_ASK, chosen: ADD_ON_MIN });
  assert.equal(addOnAnswer(ans(ADD_ON_ASK, ADD_ON_MIN - 0.01)).ask, false);
  assert.equal(addOnAnswer(ans(ADD_ON_OTHER, ADD_ON_OTHER_MIN - 0.01)).other, false);
  assert.equal(addOnAnswer(ans("改口", 0.99)).other, false);
  assert.equal(addOnAnswer(ans("补充", 0.99)).other, false);
  assert.equal(addOnAnswer(null).other, false);
  assert.equal(addOnAnswer({ answers: { addon: { probabilities: { 补充: 0.1, 改口: 0.05, 另一件: 0.85 } } } }).confidence, 0.1);
});

test("weightyCall (定稿 §5, structure only): type/key/fill/submit/paste lines, a click followed by another changing line, a task, raw typing and screen code wait for the batch; looking, a lone click, windows, waits do not", async () => {
  const { weightyCall } = await import(join(PLUGIN, "lib/listen.js"));
  const act = (commands, extra = {}) => ["desktop", { op: "act", commands, ...extra }];
  const yes = [
    act("click 输入框\ntype 晚上见"), act("type 你好\nkey return"), act("paste"), act("fill 名称 = 王芳"), act("submit 搜索"),
    act("key a"), act("key cmd+1"), act("menu 文件 > 删除"), act("check 同意"), act("drag 1 到 2"), act("这不是指令"),
    act("click 张三\nclick 发送"), act("click #12\nrightclick #13"), act("doubleclick 文件\nclick 删除"),
    ["desktop", { op: "task", goal: "给张三发明天开会" }], ["desktop", { goal: "给张三发" }],
    ["cua", { method: "typeText", params: {} }], ["cua", { method: "pressKey", params: {} }], ["cua", { method: "click", params: { useSystemInput: true } }],
    ["cua_run_code", { code: "await app.click({ x: 1 })" }], ["cua_run_code", {}],
  ];
  const no = [
    act("find 张三\nwait 1s"), act("click 张三\nexpect 张三"), act("click 发送"), act("click #12"), act("click 150,150\nwait 1s"), act("window 右半"),
    act("skip 2 if 会话 = 张三\nfind 张三"),
    ["desktop", { op: "observe", app: "微信" }], ["desktop", { app: "微信" }], ["desktop", { op: "table" }],
    ["cua", { method: "getState", params: {} }], ["cua", { method: "click", params: {} }], ["bash", { command: "ls" }],
  ];
  for (const [name, args] of yes) assert.equal(weightyCall(name, args), true, `${name} ${JSON.stringify(args)}`);
  for (const [name, args] of no) assert.equal(weightyCall(name, args), false, `${name} ${JSON.stringify(args)}`);
  assert.equal(weightyCall.length, 2, "no control names: structure only");
});

test("gateListening: the user finished, but the step was written from half the sentence (a name heard differently): checked all the same, until the model has seen the whole", async () => {
  const search = { op: "act", app: "微信", commands: "fill 搜索 = 张珊" };
  const listen = createListening();
  const begin = () => {
    listen.start("s");
    const early = earlyMessage("给张珊发你好");
    listen.sent("s", early, "给张珊发你好");
    listen.saw("s", early);
  };
  const asked = [];
  const gate = (answer, args = search) => gateListening(listen, { sessionId: "s", name: "desktop", args, judgeHeld: async (...a) => { asked.push(a); return answer; } });
  begin();
  const progress = progressMessage("给章衫发你好");
  listen.sent("s", progress, "给章衫发你好");
  listen.end("s", "给章衫发你好。");
  const out = await gate(false);
  assert.equal(out.kind, "deny");
  assert.match(out.reason, /「给章衫发你好。」/);
  assert.equal(await gate(true), null, "the decision model: still wanted");
  assert.equal(await gate(false, { op: "observe" }), null, "looking is free");
  // the model got the words as they are now: nothing to check any more
  listen.saw("s", progress);
  assert.equal(listen.late("s"), null);
  const n = asked.length;
  assert.equal(await gate(false), null);
  assert.equal(asked.length, n);
  // 「说完了」 seen, the turn over, taken back, the same words: nothing kept
  begin(); listen.end("s", "给章衫发你好"); listen.saw("s", finalMessage("给章衫发你好", false)); assert.equal(listen.late("s"), null);
  begin(); listen.end("s", "给章衫发你好"); listen.settled("s"); assert.equal(listen.late("s"), null);
  begin(); listen.end("s", null); assert.equal(listen.late("s"), null);
  begin(); listen.end("s", "给张珊发你好。"); assert.equal(listen.late("s"), null);
});
