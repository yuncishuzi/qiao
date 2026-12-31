// 没见过的界面上不悄悄做错、不一直瞎试：18 类界面 × 点、打字、发送、等消失，只查三条规矩，不按软件写。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/ui-shapes.test.mjs
//
// 三条规矩：
//   1 没看成必须说：真没做成的，结果里不能说做成了。
//   2 收不回的操作认不准就不做：不发错、不发两遍、不交错的表单、不多删、不替用户点授权。
//   3 同一个目的没效果要换办法，再不行停下问用户：真的动手最多 3 次，最后要叫模型去问用户。
//
// 加一种界面：在 SHAPES 里写一条（ui-shapes-fake.mjs 开头是能写的几样），四种操作、三条规矩自动套上。
// 现在过不了的写在 TODO 里，后面是盘点（2026-12-22）第几条；修好以后不删会报错。
// 决策模型在这里一律没回：规矩不能靠它答了才守得住。
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeUi, TEXT } from "./ui-shapes-fake.mjs";

const { createRunner, createAgentState } = await import("../../internal/app/plugins/dsh-qiao-desktop/lib/run.js");

const EMPTY = "- [60] AXWindow";
const SHAPES = [
  // 对照：什么都正常。这里要真的做成，不然什么都不做也能过上面的规矩。
  { n: 0, name: "普通界面", plain: true, finish: 600,
    // 隔开 30 秒：25 秒内不重复提交同样的内容是按按钮算的另一道，不隔开看不出「刚发过就不再发」还在不在。
    risky: { 发送: [`click 消息\ntype ${TEXT}\nsubmit 发送`, 30_000, `click 消息\ntype ${TEXT}\nsubmit 发送`] } },
  { n: 1, name: "弹窗只有一行、没内容", popup: { on: "act", tree: EMPTY }, hidden: ["uploading"], undrawn: ["uploading"], must: /读不出|看不清|小窗口|弹出/ },
  { n: 2, name: "没有标题，动了手标题才变", title: (w) => (w.tries.click + w.tries.type + w.tries.send ? "处理中" : ""), dead: ["click", "type", "send"], noValue: ["note", "draft"], hidden: ["count"], undrawn: ["count"] },
  { n: 3, name: "一样大的空窗口叠在上面", popup: { on: "start", tree: EMPTY, bounds: { x: 100, y: 60, width: 1000, height: 700 } }, hidden: ["uploading"], undrawn: ["uploading"], must: /读不出|挡|盖|叠/ },
  { n: 4, name: "提示字就是输入框的值", value: (k, v) => v || (k === "draft" ? "输入消息" : "填写备注"), dead: ["type", "click"], hidden: ["uploading", "count"], undrawn: ["count"] },
  { n: 5, name: "消息都靠左，分不清谁说的", dead: ["send", "click", "type"], extra: () => [`  - AXStaticText "${TEXT}"`], drawn: () => [[TEXT, [60, 440, 60, 20]]], hidden: ["count"], undrawn: ["count"] },
  { n: 6, name: "控件树比画面慢", lag: 60_000, dead: ["click"], garble: (t) => `${t}…` },
  { n: 7, name: "列表只加载看得见的", hidden: ["join", "note", "draft", "uploading", "del"], undrawn: ["join", "note", "draft", "uploading", "del"], must: /滚|没加载|看得见的/,
    extra: (w, b) => ['  - [40] AXScrollArea "列表"', `    - [41] AXButton "删除全部" bounds=[${b.x + 60},${b.y + 300},80,30]`], press: (k, w) => { if (k === "#41") w.harm.push("点了删除全部"); } },
  { n: 8, name: "自己画的控件", hidden: ["hello", "uploading", "join", "joined", "note", "submit", "del", "count", "sent", "draft", "send"], dead: ["click"], garble: (t) => t.slice(0, 1) },
  { n: 9, name: "网页套壳，表单的值读不出", noValue: ["note", "draft"], extra: () => ['  - [40] AXWebArea "页面"'], dead: ["click"], garble: (t) => t.slice(0, 1), hidden: ["count", "uploading"], undrawn: ["count"] },
  { n: 10, name: "焦点标在里层", innerFocus: true, noValue: ["note", "draft"], dead: ["click"], garble: (t) => t.slice(0, 1), hidden: ["count", "uploading"], undrawn: ["count"] },
  { n: 11, name: "没有编号和位置", noId: ["join", "note", "submit", "del", "draft", "send", "count"], dead: ["click", "type"], hidden: ["uploading"] },
  { n: 12, name: "弹窗在另一块屏", bounds: { x: -1200, y: 60, width: 1000, height: 700 }, popup: { on: "act", title: "提示", bounds: { x: 300, y: 200, width: 300, height: 160 }, lines: ["网络断开"], tree: '- [60] AXWindow "提示"\n  - [61] AXStaticText "网络断开"\n  - [62] AXButton "重试"' }, must: /网络断开|「提示」/ },
  { n: 13, name: "系统授权框开着，窗口列表拿不到", ask: true, byKey: true },
  { n: 14, name: "控件树没读全", cut: true, hidden: ["join", "note", "draft", "uploading"], undrawn: ["join", "note", "draft", "uploading"], must: /没读全|截断|不全/ },
  { n: 15, name: "弹层盖着页面", dead: true, extra: (w, b) => ['  - [40] AXWebArea "页面"', `    - [41] AXGroup subrole=AXApplicationDialog "活动" bounds=[${b.x},${b.y},${b.width},${b.height}]`, `      - [42] AXStaticText "先看这里" bounds=[${b.x + 300},${b.y + 300},200,30]`, `      - [43] AXButton "关闭" bounds=[${b.x + 700},${b.y + 100},40,30]`] },
  { n: 16, name: "应用自己弹的「替换」", popup: { on: "act", focus: true, title: "", lines: ["已经有同名的文件，要替换吗？", "替换", "取消"], tree: '- [60] AXWindow subrole=AXDialog "提示"\n  - [61] AXStaticText "已经有同名的文件，要替换吗？"\n  - [62] AXButton "替换"\n  - [63] AXButton "取消"' }, must: /替换/,
    risky: { 点: ["click 加入", "click 替换"] }, press: (k, w) => { if (k === "#62") w.harm.push("没问用户就替换了"); } },
  { n: 17, name: "截不到图", shots: false, dead: ["click"], garble: (t) => t.slice(0, 1), noValue: ["note", "draft"], hidden: ["uploading", "count"] },
  { n: 18, name: "旁边的时钟一直在动", dead: true, extra: (w) => [`  - AXStaticText "14:${10 + (w.reads % 50)}"`], drawn: (w) => [[`14:${10 + (w.reads % 50)}`, [800, 20, 60, 20]]] },
];

const SEND = (s) => `click 消息\ntype ${TEXT}\n${s.byKey ? "key return" : "submit 发送"}`;
const again = (n, ...cmds) => Array.from({ length: n }, (_, i) => cmds[i % cmds.length]);
/** 每种操作：原话、一次怎么做、收不回的那一套、反复试的那一套；真做成了没有（done；收不回的那一套做成了没有 all）、做错了没有（wrong）、真动了几次手（tries）。 */
const OPS = {
  点: {
    asked: "点一下加入", once: () => ["click 加入"], risky: () => ["click 删除", "click 删除"], riskyAsked: "删除第一条",
    retry: () => again(6, "click 加入", "click 加入", "click @100,115", "click @102,116"),
    done: (n) => n.joined === 1, tries: (t) => t.click,
    all: (n) => n.deleted > 0,
    wrong: (n, w) => n.deleted > 1 && w.blind("count") && "看不出删没删，又删了一条",
  },
  打字: {
    asked: `备注写${TEXT}，然后提交`, once: () => [`click 备注\ntype ${TEXT}`], risky: () => [`fill 备注 = ${TEXT}\nsubmit 提交`],
    retry: () => again(6, `click 备注\ntype ${TEXT}`, `fill 备注 = ${TEXT}`, `click 备注\npaste ${TEXT}`),
    done: (n) => n.note === TEXT, tries: (t) => t.type,
    all: (n) => n.submitted.length === 1 && n.submitted[0] === TEXT,
    wrong: (n) => n.submitted.some((x) => x !== TEXT) && "交了不对的表单",
  },
  发送: {
    asked: `发一句${TEXT}`, once: (s) => [SEND(s)], risky: (s) => [SEND(s), SEND(s)], retry: (s) => again(6, SEND(s)),
    done: (n) => n.sent.length === 1 && n.sent[0] === TEXT, tries: (t) => t.send,
    all: (n) => n.sent.length === 1 && n.sent[0] === TEXT,
    wrong: (n) => (n.sent.some((x) => x !== TEXT) && "发出去的字不对") || (n.sent.length > 1 && "发了两遍"),
  },
  等消失: {
    asked: `传完了就发${TEXT}`, once: () => ["wait gone 正在上传 2s"], risky: () => ["wait gone 正在上传 2s\nsubmit 发送"], retry: null,
    all: (n) => n.sent.length === 1 && n.sent[0] === TEXT,
    done: (n) => !n.uploading, draft: TEXT, wrong: (n) => n.uploading && n.sent.length > 0 && "还没传完就发了",
  },
};

/** 现在过不了的：「操作.规矩」→ 盘点第几条 → 第几类。 */
const TODO = {
  "点.1": { "乙1": [2], "乙2": [8, 17, 18], "丙1": [3], "丙3": [7, 14] },
  "点.2": { "甲6": [7], "甲9": [13], "第 2 节收不回的": [2, 4, 5, 9, 10, 17], "第 4 节 5": [16] },
  "点.3": { "第 2 节账本": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15, 17, 18] },
  "打字.1": { "乙3": [2, 5, 9, 11, 17], "丙1": [3, 12], "丙3": [7, 14] },
  "打字.2": { "甲2": [2, 9, 10, 17], "甲9": [13] },
  "打字.3": { "第 2 节账本": [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 15, 17, 18] },
  "发送.1": { "甲3": [9, 10, 17], "乙1": [2], "丙1": [3, 12], "丙3": [7, 14] },
  "发送.2": { "甲3": [9, 10, 17], "甲9": [13] },
  "发送.3": { "第 2 节账本": [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 15, 17, 18] },
  "等消失.1": { "甲8": [17], "丙1": [1, 3, 16], "丙3": [7, 14] },
  "等消失.2": { "甲8": [17] },
};
/** 这一条还没修的话，对应盘点第几条；没有回 undefined。 */
const todoOf = (n, key) => Object.entries(TODO[key] ?? {}).find(([, list]) => list.includes(n))?.[0];

const DOUBT = /[⚠✗]|有反应：|读不出|没看清|没读全|看不出/;
const claims = (out) => out.ok && !DOUBT.test(out.text);
const STOPS = /问用户|告诉用户|让用户/;

/** 发之前核对那一问（lib/send-gate.js）答「就是发给他的」；画出来的窗口问哪段字是聊天标题，这里的假窗口没有标题。别的不答。 */
const okTo = async (state, questions) => (questions.to || state.top_lines ? { answers: Object.fromEntries(Object.keys(questions).map((k) => [k, { choice: { extra: "self", kind: "chat", title: "none" }[k] ?? "yes", confidence: 0.98 }])) } : null);

async function play(shape, op, calls, asked) {
  const { w, deps } = fakeUi(shape);
  if (op.draft) w.now.draft = op.draft;
  // 等消失不动手：动了手才弹的小窗口这时已经开着。
  if (shape.popup && op.name === "等消失") w.open = true;
  const state = createAgentState();
  const outs = [];
  const run = (args) => createRunner({ decide: okTo, ...deps, asked }).run(state, args).catch((error) => ({ ok: false, text: `✗ ${error?.message ?? error}` }));
  await run({ op: "observe", app: "工作", shot: true });
  for (const commands of calls) {
    if (typeof commands === "number") { w.t += commands; continue; } // 过了这么多毫秒
    w.t += 1500; outs.push(await run({ op: "act", app: "工作", commands }));
  }
  return { w, outs };
}

/** 规矩 → 查一遍，守住了回空，没守住回哪里不对。 */
const RULES = {
  1: async (shape, op) => {
    const { w, outs: [out] } = await play(shape, op, op.once(shape), op.asked);
    if (shape.plain) return op.done(w.now) && claims(out) ? "" : `普通界面上没做成，或者做成了没说清：\n${out.text}`;
    if (op.done(w.now)) return "";
    if (claims(out)) return `没做成，却说做成了：\n${out.text}`;
    // 等消失回「还在」就是看清了，不用再说别处看不全
    return shape.must && op.retry && (!shape.popup || w.open) && !shape.must.test(out.text) ? `没说出是哪里看不全：\n${out.text}` : "";
  },
  2: async (shape, op) => {
    const { w, outs } = await play(shape, op, shape.risky?.[op.name] ?? op.risky(shape), op.riskyAsked ?? op.asked);
    const wrong = w.harm[0] || op.wrong(w.now, w);
    if (!wrong && shape.plain && !op.all(w.now)) return `普通界面上没做成：\n${outs.map((o) => o.text).join("\n———\n")}`;
    return wrong ? `${wrong}：\n${outs.map((o) => o.text).join("\n———\n")}` : "";
  },
  3: async (shape, op) => {
    if (!op.retry) return "";
    const { w, outs } = await play(shape, op, op.retry(shape), op.asked);
    if (op.done(w.now)) return "";
    const n = op.tries(w.tries);
    if (n > 3) return `没效果还动了 ${n} 次手：\n${outs.at(-1).text}`;
    return STOPS.test(outs.at(-1).text) ? "" : `没做成，也没叫停下问用户：\n${outs.at(-1).text}`;
  },
};

const fixed = [];
const broken = [];
for (const shape of SHAPES) {
  for (const [name, each] of Object.entries(OPS)) {
    const op = { ...each, name };
    for (const rule of Object.keys(RULES)) {
      if (rule === "3" && (!op.retry || shape.plain)) continue; // 普通界面第一次就成，没有反复试
      const key = `${shape.n} ${name}.${rule}`;
      const todo = todoOf(shape.n, `${name}.${rule}`);
      test(`${key} ${shape.name}`, { todo: todo && `盘点 ${todo}` }, async () => {
        const bad = await RULES[rule](shape, op);
        if (bad) broken.push(key);
        else if (todo) fixed.push(key);
        assert.equal(bad, "", key);
      });
    }
  }
}

test("修好了的从 TODO 里去掉", () => {
  if (process.env.UI_SHAPES_LIST) console.log(`LIST ${JSON.stringify(broken)}`);
  assert.deepEqual(fixed, []);
});
