// 读界面很慢的应用（12-21 测试版日志：备忘录 282 条，读一次界面 5–8 秒）：一批里少读几次。
//   cd /Volumes/Work/<仓库> && vendor/dsh/node --test scripts/desktop/slow-reads.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { createRunner, createAgentState, readReuse, slowApp, noteReadCost, SLOW_READ_MS, REUSE_READ_MS, carrySame, flatShot, caretMasks, lookOnly, CARRY_MS } = await import(join(PLUGIN, "lib/run.js"));
const { parseTree, compactTree } = await import(join(PLUGIN, "lib/tree.js"));

/**
 * 一个读得很慢的记事应用：一个窗口，左边几个没名字的图标按钮、一长串笔记，右边正文框。
 * 整窗读一次 readMs（假时钟往前走）；只读开头几个（maxElements）的很快。
 * o.hidden：窗口开始不在屏幕上（要先 show）。o.dialog：按 ⌘N 弹出一个单独的对话框窗口，不新建笔记。
 */
function slowNotes({ readMs = 5000, hidden = false, dialog = false, notes = 300, small = false } = {}) {
  const clock = { t: 0 };
  // 真的备忘录整窗约 50 KB：标题写长一点，树过 1.5 万字（small：短标题、按钮有名字的小树）。
  const pad = small ? "" : " 买菜、开会、读书笔记、旅行清单、要回的邮件、周末安排、家里要修的东西";
  const a = { clock, calls: [], reads: [], hidden, closed: false, body: "旧笔记", notes: Array.from({ length: small ? 40 : notes }, (_, i) => `笔记 ${i + 1}${pad}`), dialogUp: false, keys: [] };
  const tree = (details) => {
    const at = (b) => (details ? ` bounds=[${b.join(",")}]` : "");
    const help = (h) => (details ? ` help="${h}"` : "");
    return [
      `- [1] AXWindow${details ? " subrole=AXStandardWindow" : ""} "iCloud全部" actions=["AXRaise"]${at([0, 0, 1200, 800])}`,
      `  - [2] AXButton subrole=AXCloseButton actions=["AXPress"]${at([8, 4, 14, 16])}`,
      `  - [3] AXButton subrole=AXMinimizeButton actions=["AXPress"]${at([28, 4, 14, 16])}`,
      `  - [4] AXButton${small ? ' "新建备忘录"' : ""}${help("新建备忘录")}${at([300, 10, 20, 20])}`,
      `  - [5] AXButton${small ? ' "删除"' : ""}${help("删除")}${at([330, 10, 20, 20])}`,
      `  - [6] AXButton${small ? ' "共享"' : ""}${help("共享")}${at([360, 10, 20, 20])}`,
      "  - [7] AXOutline",
      ...a.notes.map((n, i) => `    - [${10 + i}] AXRow "${n}"`),
      `  - [8] AXTextArea valueWritable=true${a.sheetUp ? "" : " focused"} = ${JSON.stringify(a.body)}${at([400, 60, 800, 700])}`,
      // a.popover：按 esc 在同一个窗口里弹出的小层（插在正文前面，后面的编号跟着挪）。
      ...(a.popover ? ['  - [80] AXPopover', '    - [81] AXButton "格式"'] : []),
      // a.sheetOnN：⌘N 在同一个窗口里弹出一个确认表单（不是新窗口），回车就确认。
      ...(a.sheetUp ? [`  - [90] AXSheet "确认"${at([400, 200, 400, 200])}`, '    - [91] AXStaticText "要删除全部备忘录吗？"', `    - [93] AXButton "删除"${at([600, 330, 80, 24])}`] : []),
    ].join("\n");
  };
  const windows = () => [
    ...(a.closed ? [] : [{ windowId: "w1", appName: "备忘录", title: "iCloud全部", bounds: { x: 0, y: 0, width: 1200, height: 800 }, isOnScreen: !a.hidden, onCurrentSpace: true }]),
    ...(a.dialogUp ? [{ windowId: "w2", appName: "备忘录", title: "提示", bounds: { x: 400, y: 300, width: 400, height: 200 }, isOnScreen: true, onCurrentSpace: true }] : []),
  ];
  let snap = 0;
  a.call = async (method, params = {}) => {
    a.calls.push(method);
    switch (method) {
      case "getApp": return { appHandle: "notes-1", name: "备忘录", bundleId: "com.apple.Notes", running: true };
      case "listWindows": return windows();
      case "show": a.hidden = false; return { dispatched: true, windowId: "w1" };
      case "activate": return { dispatched: false, foreground: { targetPid: 1, after: { frontPid: 1, focusedWindowId: "w1" } } };
      case "getState": {
        snap += 1;
        const capped = params.maxElements != null;
        const full = !capped && !a.hidden && !a.closed;
        a.reads.push({ details: params.details === true, capped, full, at: clock.t, window: params.windowId ?? null });
        if (full) clock.t += readMs;
        else clock.t += 20;
        if (a.closed || (a.hidden && !params.windowId)) return { appHandle: "notes-1", windowId: params.windowId ?? null, focusedWindowId: null, snapshotId: `s${snap}`, tree: a.closed ? "" : '- [1] AXMenuBar\n  - [2] AXMenuBarItem "文件"', windows: windows(), truncated: false };
        if (params.windowId === "w2") return { appHandle: "notes-1", windowId: "w2", focusedWindowId: "w2", snapshotId: `s${snap}`, tree: '- [1] AXWindow subrole=AXDialog "提示"\n  - [2] AXButton "好"', windows: windows(), truncated: false };
        const raw = capped ? tree(params.details === true).split("\n").slice(0, params.maxElements).join("\n") : tree(params.details === true);
        // a.seqIds：编号是每次读的顺序号（像真的 dsh-cua），这里每次读整体挪一下。
        const t = a.seqIds ? raw.replace(/\[(\d+)\]/g, (_, n) => `[${Number(n) + snap * 1000}]`) : raw;
        if (capped && a.peekNoFocus) return { appHandle: "notes-1", windowId: params.windowId ?? null, focusedWindowId: null, snapshotId: `s${snap}`, tree: t, windows: windows(), truncated: true };
        return { appHandle: "notes-1", windowId: params.windowId ?? "w1", focusedWindowId: a.dialogUp ? "w2" : "w1", snapshotId: `s${snap}`, tree: t, windows: windows(), truncated: false };
      }
      case "performAction": return { dispatched: true };
      case "invoke":
        if (params.elementId === "2") a.closed = true;
        return { dispatched: true };
      case "pressKey":
        a.keys.push(params);
        if (params.key === "return" && a.sheetUp) { a.sheetUp = false; a.confirmed = true; }
        else if (params.key === "return") a.body += "\n";
        if (params.key === "escape") a.popover = true;
        if (params.key === "n" && params.modifiers?.includes("command")) {
          if (a.sheetOnN) a.sheetUp = true;
          else if (dialog) a.dialogUp = true;
          else { a.notes.unshift("新笔记"); a.body = ""; }
        }
        return { dispatched: true };
      // a.lost：打的字哪儿都没进去。
      // a.rewrite：应用改写打进来的字（自动更正、智能标点、限长）。
      case "paste":
      case "typeText": a.typed = (a.typed ?? 0) + 1; if (a.loseFrom && a.typed >= a.loseFrom) a.lost = true; if (!a.lost && !a.sheetUp) a.body = a.rewrite ? a.rewrite(a.body + params.text) : a.body + params.text; return { dispatched: true };
      default: throw new Error(`fake notes: ${method}`);
    }
  };
  a.screen = () => (a.closed || a.hidden ? [] : [{ id: "w1", owner: "备忘录", bundleId: "com.apple.Notes", title: "iCloud全部", bounds: [0, 0, 1200, 800], layer: 0, onScreen: true }]);
  return a;
}

const runnerFor = (a, extra = {}) => createRunner({
  call: a.call,
  now: () => a.clock.t,
  sleep: async (ms) => { a.clock.t += ms; },
  screenWindows: a.screen,
  decide: async () => null,
  ...extra,
});
const fullReads = (a) => a.reads.filter((r) => r.full).length;

test("slow app: the note act (front, ⌘N, wait, type, expect) reads the whole window at most 3 times", async () => {
  const a = slowNotes({ hidden: true });
  const out = await runnerFor(a, { asked: "打开备忘录记一下明天要买的东西" }).run(createAgentState(), { op: "act", app: "备忘录", commands: "window 前台\nkey cmd+n\nwait 1s\ntype 明天要买的东西：麦克风\nexpect 麦克风" });
  assert.equal(out.ok, true, out.text);
  assert.match(a.body, /麦克风/);
  // 12-21 日志里是 6 次（不带的一次、补带位置的一次、调前台核对一次、等之前一次、打字后两次）。
  // 现在：调出窗口后一次、⌘N 之前一次（带修饰键的照旧先看弹框）、expect 一次。
  assert.ok(fullReads(a) <= 3, `full reads ${fullReads(a)}`);
  assert.ok(a.reads.some((r) => r.capped), "front check reads only the head");
  assert.match(out.text, /这个应用读一次界面约 5\.0 秒，少读 \d+ 次/);
});

test("slow app, next batch: reads with details from the start (no plain-then-details), keyboard steps don't read back", async () => {
  const a = slowNotes();
  const st = createAgentState();
  const run = runnerFor(a, { asked: "记一下" });
  await run.run(st, { op: "act", app: "备忘录", commands: "key cmd+n\ntype 第一条" });
  assert.ok(slowApp(st, st.app, "w1"), "marked slow");
  a.reads.length = 0;
  const out = await run.run(st, { op: "act", app: "备忘录", commands: "key cmd+n\nwait 1s\ntype 第二条\nkey down\ntype 第三条" });
  assert.equal(out.ok, true, out.text);
  const full = a.reads.filter((r) => r.full);
  // 批首一次（带位置）、收尾一次（这串最后核对）。
  assert.equal(full.length, 2, JSON.stringify(a.reads));
  assert.ok(full.every((r) => r.details), "one format in the batch");
  assert.match(a.body, /第二条第三条/);
});

test("slow app: a window popping up mid key run is still read before the next keystroke, as before", async () => {
  const a = slowNotes({ dialog: true });
  const st = createAgentState();
  const run = runnerFor(a, { asked: "记一下" });
  await run.run(st, { op: "act", app: "备忘录", commands: "refresh" });
  a.reads.length = 0;
  const out = await run.run(st, { op: "act", app: "备忘录", commands: "key cmd+n\ntype 明天要买的东西" });
  // 多出了「提示」窗口：打字之前照旧整窗读、看弹框（和改之前一样）。
  const before = a.calls.indexOf("typeText");
  assert.ok(a.calls.slice(a.calls.indexOf("pressKey"), before).includes("getState"), a.calls.join(","));
  assert.ok(out.text.length > 0);
});

test("slow app: window 关闭 reads the window once even when the close check takes a while", async () => {
  const a = slowNotes({ readMs: 8000 });
  const st = createAgentState();
  const decide = async (state, questions) => {
    a.clock.t += 1500; // 决策模型要一会儿
    if (questions.close) return { answers: { close: { choice: "yes", confidence: 0.9 } } };
    return null;
  };
  const run = runnerFor(a, { asked: "关闭备忘录", decide, turn: 3 });
  await run.run(st, { op: "act", app: "备忘录", commands: "refresh" });
  a.reads.length = 0;
  const out = await run.run(st, { op: "act", app: "备忘录", commands: "window 关闭" });
  assert.equal(out.ok, true, out.text);
  assert.equal(a.closed, true);
  // 12-21 日志里关之前读了两次（各 8 秒）。
  assert.ok(fullReads(a) <= 1, JSON.stringify(a.reads));
});

test("no app given, frontmost app guessed: a slow first read is returned once with a note (no details re-read); known slow is never read on a guess", async () => {
  const a = slowNotes({ readMs: 6900 });
  const fallbackApp = async () => ({ app: "com.apple.Notes", name: "备忘录", why: "现在在最前面的", front: true });
  const screenWindows = () => [{ id: "w1", owner: "备忘录", bundleId: "com.apple.Notes", title: "iCloud全部", bounds: [0, 0, 1200, 800], layer: 0, onScreen: true }, { id: "x1", owner: "Microsoft Excel", bundleId: "com.microsoft.Excel", title: "工作簿1", bounds: [0, 0, 1200, 800], layer: 0, onScreen: true }];
  const st = createAgentState();
  const run = runnerFor(a, { fallbackApp, screenWindows });
  const out = await run.run(st, { op: "observe" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /没写 app，看的是现在最前面的「备忘录」（它读一次界面要 6\.9 秒）；要的不是它就用 app 写明应用名/);
  assert.match(out.text, /Microsoft Excel/);
  assert.doesNotMatch(out.text, /没写 app，用的是/, "one note, not two");
  assert.equal(fullReads(a), 1, "no second (details) read");
  // 另一个 Agent（同一份读得慢的记录、还没选应用）：不再为猜去读它。
  st.app = null;
  st.selector = null;
  a.reads.length = 0;
  await assert.rejects(run.run(st, { op: "observe" }), (e) => /没替你猜它/.test(e.message) && /第一次要用 app/.test(e.message));
  assert.equal(a.reads.length, 0);
  const named = await run.run(st, { op: "observe", app: "备忘录" });
  assert.equal(named.ok, true, named.text);
  // 只有写明「最前面」的兜底才算：说到的应用（没有 front）照常。
  const b = slowNotes({ readMs: 6900 });
  const said = await runnerFor(b, { fallbackApp: async () => ({ app: "com.apple.Notes", name: "备忘录", why: "现在在最前面的" }) }).run(createAgentState(), { op: "observe" });
  assert.match(said.text, /没写 app，用的是「备忘录」/);
});

test("no app given, frontmost app guessed and fast: observe goes on as before", async () => {
  const a = slowNotes({ readMs: 40 });
  const fallbackApp = async () => ({ app: "com.apple.Notes", name: "备忘录", why: "现在在最前面的", front: true });
  const out = await runnerFor(a, { fallbackApp }).run(createAgentState(), { op: "observe" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /没写 app，用的是「备忘录」/);
});

test("readReuse: a slow read is reused for as long as it took (no input, no wait); fast reads keep 300 ms", () => {
  let t = 0;
  const marks = { pauses: 0, inputs: 0, inputAt: -Infinity };
  const r = readReuse(() => t, marks);
  const p = { appHandle: "a", windowId: "w", details: true };
  let m = r.mark();
  t += 8000;
  r.put(p, { tree: "x" }, m);
  t += 1500;
  assert.ok(r.get(p), "slow read reused 1.5 s later");
  t += 7000;
  assert.equal(r.get(p), null, "not past its own cost");
  m = r.mark();
  t += 50;
  r.put(p, { tree: "y" }, m);
  t += REUSE_READ_MS + 1;
  assert.equal(r.get(p), null);
  m = r.mark();
  t += 8000;
  r.put(p, { tree: "z" }, m);
  marks.inputs += 1;
  assert.equal(r.get(p), null, "input since: read again");
});

test("slow mark: one slow read of a big tree, or two of a small one; per window; cleared by a fast read of a same-size tree", () => {
  const st = createAgentState();
  st.app = "h1";
  st.appInfo = { name: "备忘录", bundleId: "com.apple.Notes" };
  noteReadCost(st, "h1", "w1", SLOW_READ_MS, 50000, 0);
  assert.ok(slowApp(st, "h1", "w1", 1));
  assert.equal(slowApp(st, "h1", "w9", 1), null, "another window of the app is not marked");
  noteReadCost(st, "h1", "w1", 40, 300, 2);
  assert.ok(slowApp(st, "h1", "w1", 3), "a small fast read (window closed) keeps it");
  noteReadCost(st, "h1", "w1", 300, 48000, 4);
  assert.equal(slowApp(st, "h1", "w1", 5), null);
  // 小树：冷启动卡一次不算，慢过两次才算。
  noteReadCost(st, "h1", "w2", 3000, 3000, 10);
  assert.equal(slowApp(st, "h1", "w2", 11), null);
  noteReadCost(st, "h1", "w2", 3000, 3000, 12);
  assert.ok(slowApp(st, "h1", "w2", 13));
});

test("slow app, small tree: one slow read (cold start) doesn't mark it, a second one does", async () => {
  const a = slowNotes({ small: true });
  const st = createAgentState();
  const run = runnerFor(a, { asked: "记一下" });
  await run.run(st, { op: "act", app: "备忘录", commands: "refresh" });
  assert.equal(slowApp(st, st.app, "w1"), null, "one slow read of a small tree is not enough");
  await run.run(st, { op: "act", app: "备忘录", commands: "refresh" });
  assert.ok(slowApp(st, st.app, "w1"), "slow again: now it is");
});

test("slow app: ⌘N then type where the text lands nowhere → ✗ at the read the batch does anyway (no extra read)", async () => {
  const a = slowNotes();
  const st = createAgentState();
  const run = runnerFor(a, { asked: "记一下" });
  await run.run(st, { op: "act", app: "备忘录", commands: "refresh" });
  a.lost = true;
  a.reads.length = 0;
  const out = await run.run(st, { op: "act", app: "备忘录", commands: "key cmd+n\ntype 明天要买的东西" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /✗ type 明天要买的东西：打了字，但焦点所在的框/);
  assert.doesNotMatch(out.text, /全部做完/);
  // 批首一次、收尾一次；没打进去时 typedMissing 隔 250 ms 再确认一次。
  assert.ok(fullReads(a) <= 3, JSON.stringify(a.reads));
  // 打进去了的照常报做完，不多读。
  const b = slowNotes();
  const st2 = createAgentState();
  const run2 = runnerFor(b, { asked: "记一下" });
  await run2.run(st2, { op: "act", app: "备忘录", commands: "refresh" });
  b.reads.length = 0;
  const ok = await run2.run(st2, { op: "act", app: "备忘录", commands: "key cmd+n\ntype 明天要买的东西" });
  assert.equal(ok.ok, true, ok.text);
  assert.equal(fullReads(b), 2, JSON.stringify(b.reads));
});

test("slow app: return / space / modified keys read and look for popups first (a same-window sheet is not confirmed blind)", async () => {
  const a = slowNotes();
  a.sheetOnN = true;
  const st = createAgentState();
  const run = runnerFor(a, { asked: "记一下" });
  await run.run(st, { op: "act", app: "备忘录", commands: "refresh" });
  a.calls.length = 0;
  await run.run(st, { op: "act", app: "备忘录", commands: "key cmd+n\ntype 明天\nkey return" });
  const typed = a.calls.indexOf("typeText");
  const ret = a.calls.lastIndexOf("pressKey");
  assert.ok(typed >= 0 && ret > typed);
  assert.ok(a.calls.slice(typed, ret).includes("getState"), a.calls.join(","));
});

test("slow app: window 前台 falls back to the full read when the head-only read gives no focused window", async () => {
  const a = slowNotes();
  const st = createAgentState();
  const run = runnerFor(a, { asked: "调出来" });
  await run.run(st, { op: "act", app: "备忘录", commands: "refresh" });
  a.peekNoFocus = true;
  a.reads.length = 0;
  const out = await run.run(st, { op: "act", app: "备忘录", commands: "window 前台" });
  assert.equal(out.ok, true, out.text);
  const capped = a.reads.findIndex((r) => r.capped);
  assert.ok(capped >= 0 && a.reads.slice(capped + 1).some((r) => r.full), JSON.stringify(a.reads));
});

/** 读得慢的备忘录里先 refresh 一次（记成慢），再跑 commands；setup 在 refresh 之后改假应用。 */
async function slowBatch(commands, setup = () => {}) {
  const a = slowNotes();
  const st = createAgentState();
  const run = runnerFor(a, { asked: "记一下" });
  await run.run(st, { op: "act", app: "备忘录", commands: "refresh" });
  setup(a);
  a.calls.length = 0;
  a.reads.length = 0;
  return { a, out: await run.run(st, { op: "act", app: "备忘录", commands }) };
}

test("slow app, deferred type check: the app rewriting the text (autocorrect, smart dash, length cap) still counts as typed", async () => {
  const cases = [
    ["teh list", (v) => v.replace("teh", "the")],
    ["a--b", (v) => v.replace("--", "—")],
    ["明天要买的东西", (v) => v.slice(0, 4)],
  ];
  for (const [text, rewrite] of cases) {
    const { a, out } = await slowBatch(`key cmd+n\ntype ${text}`, (x) => { x.rewrite = rewrite; });
    assert.equal(out.ok, true, `${text}: ${out.text}`);
    assert.doesNotMatch(out.text, /✗/);
    // 没有为确认多读一次：和应用不改写时一样多（短的英文字母先读一次看焦点，typeAsKeys，原来就这样）。
    const { a: plain } = await slowBatch(`key cmd+n\ntype ${text}`);
    assert.equal(fullReads(a), fullReads(plain), `${text}: no re-check read: ${JSON.stringify(a.reads)}`);
  }
});

test("slow app, deferred type check: empty after ⌘N, or unchanged after a nav key → ✗", async () => {
  let { out } = await slowBatch("key cmd+n\ntype 明天要买的东西", (a) => { a.lost = true; });
  assert.match(out.text, /✗ type 明天要买的东西：打了字，但焦点所在的框/);
  ({ out } = await slowBatch("key down\ntype 明天要买的东西", (a) => { a.lost = true; }));
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /✗ type 明天要买的东西：.*框里现在是「旧笔记」/);
});

test("slow app: type / paste with a newline is a Return — read and look for popups first", async () => {
  for (const verb of ["type", "paste"]) {
    const { a } = await slowBatch(`key cmd+n\n${verb} 明天\\n`, (x) => { x.sheetOnN = true; });
    const pressed = a.calls.indexOf("pressKey");
    const sent = a.calls.findIndex((m, i) => i > pressed && (m === "typeText" || m === "paste"));
    assert.ok(sent > pressed && a.calls.slice(pressed, sent).includes("getState"), `${verb}: ${a.calls.join(",")}`);
  }
});

test("slow app, deferred type check: similar text lost after a Return, or after a popover shifts the ids → ✗; a long rewritten line → ✓", async () => {
  // 第二段没打进去：框里是「周一：开会\n」，和「周二：开会」很像，也要报。
  let { out } = await slowBatch("key cmd+n\ntype 周一：开会\nkey return\ntype 周二：开会", (a) => { a.loseFrom = 2; });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /✗ type 周二：开会：打了字，但焦点所在的框.*框里现在是「周一：开会」/);
  // esc 弹出小层、编号整体挪了：框里还是原来那句（和要打的很像）。
  ({ out } = await slowBatch("key escape\ntype 明天要买的东西：麦克风", (a) => { a.seqIds = true; a.body = "明天要买的东西：牛奶"; a.lost = true; }));
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /✗ type 明天要买的东西：麦克风/);
  // 很长的一段，只有一处被换成破折号：打进去了。
  const long = `${"明天要买的东西".repeat(170)}a--b`;
  ({ out } = await slowBatch(`key cmd+n\ntype ${long}`, (a) => { a.rewrite = (v) => v.replace("--", "—"); }));
  assert.equal(out.ok, true, out.text.slice(0, 300));
});

// ── 跨调用沿用读得慢的窗口（定稿方案 §7：没有动作就不重读；12-22 复审：只用于纯看，宁可多读一次）──

/**
 * 能截图的假备忘录：截一张 300 ms，图按窗口的点宽（1x）出，内容按界面现在的样子算（一样的界面、一样的图）。
 * a.blinkOn：每截一张翻一次，翻的是正文框里的几个点（像光标闪，在抠掉的框里）。
 * o.flat：截到纯黑；o.slowShot：截图要 1.5 秒才回。a.shots：截了几张。
 */
function withShots(a, { shots = true, flat = false, slowShot = false, narrow = false } = {}) {
  a.shots ??= 0;
  a.look = () => JSON.stringify([a.body, a.notes.length, a.popover, a.dialogUp, a.sheetUp, a.closed, a.userTyped ?? ""]);
  const pic = (look, blink, w) => {
    const h = Math.round((w * 2) / 3);
    let seed = 2166136261;
    for (const ch of look) seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619) >>> 0;
    const data = new Uint8Array(w * h);
    if (!flat) for (let i = 0; i < data.length; i += 1) data[i] = Math.imul(seed ^ i, 2654435761) >>> 24;
    // 光标：正文框（窗口里 400,60 起）里的一竖
    if (blink && !flat) for (let y = 100; y < 115; y += 1) data[y * w + 450] ^= 0xff;
    return { width: w, height: h, channels: 1, data };
  };
  return shots ? {
    screenshot: async () => { a.clock.t += slowShot ? 1500 : 300; a.shots += 1; if (/carryShot/.test(new Error().stack)) a.carryShots = (a.carryShots ?? 0) + 1; a.blinkOn = !a.blinkOn; return { attachmentId: `${a.blinkOn ? 1 : 0}|${a.look()}` }; },
    imageBytes: async (ref) => Buffer.from(ref.attachmentId),
    pixels: async (bytes, { thumb } = {}) => { const [blink, ...rest] = bytes.toString().split("|"); return pic(rest.join("|"), blink === "1", narrow ? Math.round((thumb ?? 160) / 2) : thumb ?? 160); },
    carry: true,
  } : { carry: true };
}

/** 读两遍（第一遍记下读得慢，第二遍读前读后各截一张、记下这棵树），回 runner 和状态。 */
async function carried(a, extra = {}) {
  const st = createAgentState();
  const run = runnerFor(a, { asked: "记一下", ...withShots(a), ...extra });
  await run.run(st, { op: "observe", app: "备忘录" });
  await run.run(st, { op: "observe", app: "备忘录" });
  assert.ok(st.carry, "kept after the second read");
  a.reads.length = 0;
  return { st, run };
}

test("slow app, next call: a pure look (observe, act with only refresh / wait) uses the kept tree when nothing changed; the caret blinking in the focused box does not count", async () => {
  const a = slowNotes();
  const { st, run } = await carried(a);
  const again = await run.run(st, { op: "observe", app: "备忘录" });
  assert.equal(again.ok, true, again.text);
  assert.equal(fullReads(a), 0, JSON.stringify(a.reads));
  assert.match(again.text, /TextArea/);
  const look = await run.run(st, { op: "act", app: "备忘录", commands: "wait 1s\nrefresh" });
  assert.equal(look.ok, true, look.text);
  assert.equal(fullReads(a), 0, JSON.stringify(a.reads));
});

test("slow app, next call: anything that changes things (key, type, click, fill, paste, drag…) reads afresh, never the kept tree", async () => {
  for (const commands of ["key cmd+n\ntype 第一条", "type 第一条", 'click "新建备忘录"', "refresh\nkey down", 'paste 你好']) {
    const a = slowNotes();
    const { st, run } = await carried(a);
    await run.run(st, { op: "act", app: "备忘录", commands });
    assert.ok(fullReads(a) >= 1, `${commands}: ${JSON.stringify(a.reads)}`);
    assert.ok(a.reads[0].full, `${commands}: the first read is a real read`);
  }
  assert.equal(lookOnly("refresh\nwait 1s"), true);
  assert.equal(lookOnly("wait 1s\ncheck 同意"), false);
  assert.equal(lookOnly(""), false);
});

test("slow app, next call: a pure look still reads when the host or cua sent input since, the user changed the window, the window list changed, it is too old, or the picture is flat, slow or missing", async () => {
  const cases = [
    ["input since", async (a, st) => { st.inputSeq = (st.inputSeq ?? 0) + 1; }],
    ["cua cleared it", async (a, st) => { st.carry = null; }],
    ["user typed", async (a) => { a.userTyped = "1"; }],
    ["window moved", async (a) => { const call = a.call; a.call = async (m, p) => { const v = await call(m, p); return m === "listWindows" ? v.map((w) => ({ ...w, bounds: { ...w.bounds, x: 600 } })) : v; }; }],
    ["another window came", async (a) => { a.dialogUp = true; }],
    ["focus moved to another window (one-node read)", async (a) => { const call = a.call; a.call = async (m, p) => { const v = await call(m, p); return m === "getState" && p.maxElements === 1 ? { ...v, focusedWindowId: "w9" } : v; }; }],
    ["title changed", async (a) => { const call = a.call; a.call = async (m, p) => { const v = await call(m, p); return m === "listWindows" ? v.map((w) => ({ ...w, title: "别的文件夹" })) : v; }; }],
    ["too old", async (a) => { a.clock.t += CARRY_MS + 1; }],
  ];
  for (const [name, change] of cases) {
    const a = slowNotes();
    const { st } = await carried(a);
    await change(a, st);
    const out = await runnerFor(a, { asked: "记一下", ...withShots(a) }).run(st, { op: "observe", app: "备忘录" });
    assert.equal(out.ok, true, `${name}: ${out.text}`);
    assert.equal(fullReads(a), 1, name);
  }
  for (const [name, opts] of [["no pictures", { shots: false }], ["flat black", { flat: true }], ["slow picture", { slowShot: true }], ["picture narrower than the window", { narrow: true }]]) {
    const a = slowNotes();
    const st = createAgentState();
    const run = runnerFor(a, { asked: "记一下", ...withShots(a, opts) });
    for (let k = 0; k < 3; k += 1) await run.run(st, { op: "observe", app: "备忘录" });
    assert.equal(st.carry ?? null, null, name);
    assert.equal(fullReads(a), 3, name);
  }
});

test("slow app: a tree read while the window was changing (the pictures before and after the read differ) is not kept", async () => {
  const a = slowNotes();
  const st = createAgentState();
  const call = a.call;
  let n = 0;
  a.call = async (m, p) => { if (m === "getState") { n += 1; a.userTyped = String(n); } return call(m, p); };
  const run = runnerFor(a, { asked: "记一下", ...withShots(a) });
  for (let k = 0; k < 3; k += 1) await run.run(st, { op: "observe", app: "备忘录" });
  assert.equal(st.carry ?? null, null);
  assert.equal(fullReads(a), 3);
});

test("slow app: fast apps take no pictures and keep nothing", async () => {
  const a = slowNotes({ readMs: 40 });
  const st = createAgentState();
  const run = runnerFor(a, { asked: "记一下", ...withShots(a) });
  for (let k = 0; k < 3; k += 1) await run.run(st, { op: "observe", app: "备忘录" });
  assert.equal(a.shots, 0);
  assert.equal(fullReads(a), 3);
});

/** sharp 画一张窗口图（1x），回原始像素。 */
async function drawn(sharp, texts, { caret = null } = {}) {
  const w = 360;
  const h = 120;
  const body = texts.map(([x, y, t, size = 14]) => `<text x="${x}" y="${y}" font-family="Helvetica" font-size="${size}" fill="#222">${t}</text>`).join("");
  const bar = caret ? `<rect x="${caret[0]}" y="${caret[1]}" width="1" height="16" fill="#000"/>` : "";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#fff"/><rect x="200" y="60" width="140" height="40" fill="#f4f4f4"/>${body}${bar}</svg>`;
  const { data, info } = await sharp(Buffer.from(svg)).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

test("carrySame on real pixels (sharp): one half-width character, one digit, 10:41 → 10:42 and a badge 2 → 3 are changes; the same picture, or a caret blinking inside the focused box, is not", async () => {
  let sharp = null;
  try { sharp = createRequire(process.execPath)("sharp"); } catch { /* 运行时没带 sharp */ }
  if (!sharp) return;
  const base = [[10, 30, "Meeting notes abc"], [10, 60, "Total 7 items"], [280, 20, "10:41"], [10, 100, "Inbox"], [60, 100, "2", 10]];
  const a = await drawn(sharp, base);
  const masks = caretMasks(parseTree('- [1] AXWindow "w"\n  - [2] AXTextArea focused = "" bounds=[1200,560,140,40]'), { x: 1000, y: 500, width: 360, height: 120 }, a);
  assert.deepEqual(masks, [[198, 58, 144, 44]]);
  assert.equal(carrySame(a, await drawn(sharp, base), masks), true, "same picture");
  assert.equal(carrySame(a, await drawn(sharp, base, { caret: [260, 70] }), masks), true, "caret inside the focused box");
  assert.equal(carrySame(a, await drawn(sharp, base, { caret: [150, 70] }), masks), false, "caret-sized mark outside the box");
  assert.equal(carrySame(a, await drawn(sharp, [...base, [210, 85, "hello"]]), masks), false, "typing in the focused text area");
  // 打一个很窄的字母：光标跟着往后挪，差的地方连着原来的光标和新的字，宽过 3 个点
  assert.equal(carrySame(await drawn(sharp, base, { caret: [210, 70] }), await drawn(sharp, [...base, [210, 85, "i"]], { caret: [216, 70] }), masks), false, "one narrow letter typed in the focused box, the caret moved on");
  const swap = (i, t) => base.map((x, k) => (k === i ? [x[0], x[1], t, x[3]] : x));
  for (const [name, texts] of [["half-width character", swap(0, "Meeting notes abd")], ["digit", swap(1, "Total 8 items")], ["time", swap(2, "10:42")], ["badge", swap(4, "3")]]) {
    assert.equal(carrySame(a, await drawn(sharp, texts), masks), false, name);
  }
  assert.equal(flatShot(a), false);
  assert.equal(flatShot({ width: 2, height: 2, channels: 3, data: new Uint8Array(12) }), true, "all black");
  assert.equal(flatShot({ width: 2, height: 1, channels: 4, data: Uint8Array.from([9, 9, 9, 255, 9, 9, 9, 0]) }), true, "one color (alpha aside)");
});

test("carry switch off (the default): no pictures, no window lists, no extra reads — the same calls as with no picture tools at all", async () => {
  const counts = async (opts, steps) => {
    const a = slowNotes();
    const st = createAgentState();
    const run = runnerFor(a, { asked: "记一下", ...opts(a) });
    for (const args of steps) await run.run(st, args);
    return { shots: a.shots ?? 0, carryShots: a.carryShots ?? 0, lists: a.calls.filter((m) => m === "listWindows").length, calls: a.calls.join(","), carry: st.carry ?? null };
  };
  const looks = [{ op: "observe", app: "备忘录" }, { op: "observe", app: "备忘录" }, { op: "act", app: "备忘录", commands: "refresh" }, { op: "observe", app: "备忘录" }];
  const off = await counts((a) => ({ ...withShots(a), carry: false }), looks);
  assert.equal(off.shots, 0);
  assert.equal(off.lists, 0);
  assert.equal(off.carry, null);
  assert.equal(off.calls, (await counts(() => ({}), looks)).calls);
  // 动了手的那批：截图、列窗口只剩原来就有的（动完截一张给模型看、按 cmd+n 后看有没有新窗口），沿用一张不截
  const mixed = [...looks, { op: "act", app: "备忘录", commands: "key cmd+n\ntype 第一条" }, { op: "observe", app: "备忘录" }];
  const offMixed = await counts((a) => ({ ...withShots(a), carry: false }), mixed);
  assert.equal(offMixed.carryShots, 0);
  assert.equal(offMixed.lists, 1);
  const onMixed = await counts((a) => withShots(a), mixed);
  assert.ok(onMixed.carryShots > 0, "the switch on does take pictures (the counter works)");
  // 环境变量没开、也没给 deps.carry：同样什么都不做
  assert.equal(process.env.QIAO_DESKTOP_CARRY ?? "", "");
  const unset = await counts((a) => { const d = withShots(a); delete d.carry; return d; }, looks);
  assert.equal(unset.shots, 0);
  assert.equal(unset.lists, 0);
});

test("carry on: the first read of an act takes no pictures before or after it", async () => {
  const a = slowNotes();
  const { st, run } = await carried(a);
  const seen = [];
  const call = a.call;
  a.call = async (m, p) => { if (m === "getState" && p.maxElements == null) seen.push(a.shots); return call(m, p); };
  const before = a.shots;
  await runnerFor(a, { asked: "记一下", ...withShots(a) }).run(st, { op: "act", app: "备忘录", commands: "key cmd+n\ntype 第一条" });
  a.call = call;
  assert.equal(seen[0], before, "no picture before the first read");
  assert.ok(seen.length >= 1);
  void run;
});

// ── 树太大时，长列表只收屏幕外的部分（foldLists）──

/** 一个聊天窗口：n 条消息，每条隔 85 点，最后 onScreen 条在屏幕上（消息区 700 点高），别的在上面滚出去了。 */
function chat(n, onScreen, { selected = -1 } = {}) {
  const top = 700 - onScreen * 85;
  return parseTree([
    '- [1] AXWindow "聊天" bounds=[0,0,1000,800]',
    '  - [2] AXButton "发送" bounds=[900,760,80,30]',
    "  - [3] AXScrollArea bounds=[0,0,1000,700]",
    "    - [4] AXList bounds=[0,0,1000,700]",
    ...Array.from({ length: n }, (_, i) => `      - [${10 + i}] AXStaticText "消息 ${i + 1}：明天上午十点在三楼会议室开会，记得带上周报和上个月的数据"${i === selected ? " selected" : ""} bounds=[0,${top + (i - (n - onScreen)) * 85},1000,70]`),
    '  - [5] AXTextArea focused = "" bounds=[0,710,880,80]',
  ].join("\n"));
}

test("foldLists: 400 chat messages with the last 8 on screen — all 8 are listed, the rest is one line saying query finds them by name; a selected one off screen is kept with its neighbours", () => {
  const view = compactTree(chat(400, 7), { screen: true, fold: true });
  for (let i = 394; i <= 400; i += 1) assert.ok(view.text.includes(`消息 ${i}：`), `${i}\n${view.text}`);
  const v8 = compactTree(chat(400, 8), { screen: true, fold: true });
  for (let i = 393; i <= 400; i += 1) assert.ok(v8.text.includes(`消息 ${i}：`), `${i}`);
  assert.ok(!v8.text.includes("消息 392："));
  assert.match(v8.text, /这一栏共 400 条，其中 392 条在屏幕外没列出；要找哪一条用 query 按名字筛/);
  assert.ok(v8.text.length < 3000, `${v8.text.length}`);
  const picked = compactTree(chat(400, 8, { selected: 100 }), { screen: true, fold: true }).text;
  for (const i of [99, 100, 101, 102, 103]) assert.ok(picked.includes(`消息 ${i}：`), `${i}`);
  assert.ok(!picked.includes("消息 98："));
  // 没带位置（不知道在不在屏幕上）、小树、筛 query：不收
  const plain = parseTree(["- [1] AXWindow \"聊天\"", "  - [4] AXList", ...Array.from({ length: 400 }, (_, i) => `    - [${10 + i}] AXStaticText "消息 ${i + 1}：明天上午十点在三楼会议室开会，记得带上周报和上个月的数据"`)].join("\n"));
  assert.ok(!compactTree(plain, { screen: true, fold: true }).text.includes("屏幕外没列出"), "no bounds: nothing folded");
  assert.ok(!compactTree(chat(30, 8), { screen: true, fold: true }).text.includes("屏幕外没列出"));
  assert.match(compactTree(chat(400, 8), { screen: true, fold: true, query: "消息 12：" }).text, /消息 12：/);
});
