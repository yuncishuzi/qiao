// dsh-qiao-desktop: 说的是小巧做过的哪一件（lib/work-gate.js，用户 12-23）；qiao-bot 列的最近做过的事（qiao/recent-work.js）。
import assert from "node:assert/strict";
import { test } from "node:test";

const P = "../../internal/app/plugins/";
const { createWorkShelf, fileKind, fileStem, frontText, whenText, workQuestion, workVerdict } = await import(`${P}dsh-qiao-desktop/lib/work-gate.js`);
const { WORK_KEPT, WORK_MS, install, workRows } = await import(`${P}qiao-bot/qiao/recent-work.js`);

const NOW = new Date(2026, 11, 23, 15, 0).getTime(), H = 3_600_000, DAY = 24 * H;
const deck = { id: "file:/a/新品介绍.pptx", what: "做一个介绍新品的 PPT", at: NOW - DAY, state: "done", path: "/a/新品介绍.pptx", name: "新品介绍.pptx" };
const doing = { id: "task:t1", what: "分析销售数据", at: NOW - 5 * 60_000, state: "doing" };
const v2 = { ...deck, name: "新品介绍v2.pptx", what: "改新品介绍" }, v1 = { ...deck, name: "新品介绍v1.pptx", at: NOW - 3 * DAY };
const res = (o) => ({ ms: 1, answers: Object.fromEntries(Object.entries(o).map(([k, [choice, confidence = 0.95]]) => [k, { choice, confidence }])) });
const OTHER = "PowerPoint — 部门培训.pptx";
const at = (works, i) => `第${i + 1}件：${works[i].what}`;

test("words for a file, a version, a time", () => {
  assert.deepEqual(["a.pptx", "x — 季度.key", "WPS — 合同.docx", "b.xlsx", "微信"].map(fileKind), ["PPT", "PPT", "文档", "表格", ""]);
  assert.deepEqual(["新品介绍v2.pptx", "新品介绍-终稿.pptx", "新品介绍.pptx", "报告2026.docx"].map(fileStem), ["新品介绍", "新品介绍", "新品介绍", "报告2026"]);
  assert.deepEqual([5 * 60_000, 4 * H, DAY, 2 * DAY, 4 * DAY, 30 * DAY].map((d) => whenText(NOW - d, NOW)), ["刚才", "今天上午", "昨天下午", "前天", "周六", "11月23日"]);
});

test("nothing said, nothing made: not asked; the last version is marked, a single file is not", () => {
  assert.equal(workQuestion("", [deck]), null);
  assert.equal(workQuestion("改一下", []), null);
  const q = workQuestion("发给王总", [v2, v1], { now: NOW });
  assert.match(q.state.works[0].version, /^最新/);
  assert.match(q.state.works[1].version, /^以前/);
  assert.equal(workQuestion("x", [deck], { now: NOW }).state.works[0].version, undefined);
  assert.equal(q.questions.cont, undefined);
  assert.ok(workQuestion("小一点", [deck], { before: "把字调大", now: NOW }).questions.cont);
});

test("another file of that kind open and not said which: asked, whatever the model picked; said which, it is that one", () => {
  const w = [deck], a = (which) => res({ ref: ["电脑上的东西"], which: [which], act: ["改内容"], kind: ["PPT"] });
  assert.deepEqual([workVerdict(a("没说清"), w, { front: OTHER }).to, workVerdict(a("没说清"), w, { front: OTHER }).why], ["ask", "clash"]);
  assert.equal(workVerdict(a("说清了是屏幕上的"), w, { front: OTHER }).to, "screen");
  // Her own file open: no clash. Another kind open, or nothing: none either.
  const mine = res({ ref: [at(w, 0)], which: ["没说清"], act: ["改内容"], kind: ["PPT"] });
  for (const front of ["PowerPoint — 新品介绍.pptx", "微信 — 文件传输助手", ""]) assert.deepEqual([workVerdict(mine, w, { front }).to, workVerdict(mine, w, { front }).at], ["work", 0], front);
});

test("going on with the step just made on the computer is the computer's; sent with several versions and none named: asked", () => {
  assert.equal(workVerdict(res({ ref: [at([deck], 0)], cont: ["接着刚才那一步"] }), [deck]).to, "screen");
  const w = [v2, v1], send = (ver) => res({ ref: [at(w, 0)], act: ["发出去"], ver: [ver] });
  assert.equal(workVerdict(send("没说"), w).why, "versions");
  assert.equal(workVerdict(send("说了"), w).at, 0);
  assert.equal(workVerdict(res({ ref: [at([deck], 0)], act: ["发出去"], ver: ["没说"] }), [deck]).to, "work");
});

test("half a sentence goes to the only thing at hand, with two it is asked; not sure is not sure; no answer is null", () => {
  const bare = res({ ref: ["新的事"], object: ["没说"] });
  assert.deepEqual([workVerdict(bare, [doing, deck], { now: NOW }).to, workVerdict(bare, [doing, deck], { now: NOW }).at], ["work", 0]);
  assert.equal(workVerdict(bare, [doing, { ...doing, what: "写方案" }], { now: NOW }).to, "ask");
  assert.equal(workVerdict(res({ ref: [at([deck], 0), 0.6] }), [deck]).to, "unsure");
  assert.equal(workVerdict(res({ ref: ["新的事"], size: ["很久"] }), [deck]).to, "long");
  assert.equal(workVerdict(res({ ref: ["新的事"], size: ["很久", 0.6] }), [deck]).to, "screen");
  assert.equal(workVerdict(null, [deck]), null);
  // The answers do not go together: not settled either way.
  assert.equal(workVerdict(res({ ref: ["电脑上的东西"], which: ["说清了是小巧做的"], act: ["发出去"], ver: ["说了"] }), [deck]).to, "unsure");
  assert.equal(workVerdict(res({ ref: ["新的事"], size: ["很久"], which: ["没说清"], act: ["改内容"] }), [deck]).to, "unsure");
  assert.equal(workVerdict(res({ ref: ["新的事"], size: ["很久"], which: ["没说到文件"], act: ["改内容"] }), [deck]).to, "long");
});

test("half a sentence right after a step on the computer, nothing of hers at hand: the computer's; said a file, or something at hand: as before", () => {
  const half = (more = {}) => res({ ref: ["说不清是哪个"], object: ["没说"], which: ["没说到文件"], act: ["改内容"], ...more });
  assert.equal(workVerdict(half(), [deck], { before: "往下滑", now: NOW }).to, "screen");
  assert.equal(workVerdict(half({ ref: ["新的事"] }), [deck], { before: "往下滑", now: NOW }).to, "screen");
  assert.equal(workVerdict(half(), [deck], { now: NOW }).to, "ask");
  assert.equal(workVerdict(half({ which: ["没说清"] }), [deck], { before: "往下滑", now: NOW }).to, "ask");
  assert.equal(workVerdict(half(), [doing], { before: "往下滑", now: NOW }).to, "ask");
});

test("whether a file was spoken of", () => {
  const file = (o) => workVerdict(res({ ref: [at([deck], 0), 0.5], act: ["其他"], ...o }), [deck], { now: NOW }).file;
  assert.equal(file({ which: ["没说到文件"], kind: ["没说"] }), false);
  assert.equal(file({ which: ["没说清"], kind: ["没说"] }), false);
  assert.equal(file({ which: ["没说清"], kind: ["PPT"] }), true);
  assert.equal(file({ which: ["说清了是小巧做的"], kind: ["没说"] }), true);
});

test("the front window: Qiao's own and those not on screen are passed over", () => {
  assert.equal(frontText([{ owner: "Qiao", title: "" }, { owner: "X", title: "y", onScreen: false }, { owner: "WPS", title: "合同.docx" }], (w) => w.owner === "Qiao"), "WPS — 合同.docx");
  assert.equal(frontText(null), "");
});

test("the shelf: handed at once, read again behind; an error is an empty one", async () => {
  let t = 0, n = 0, bad = false;
  const shelf = createWorkShelf({ now: () => t, freshMs: 10, read: async () => { n += 1; if (bad) throw new Error("x"); return [deck]; } });
  assert.deepEqual(shelf.take(), []);
  await shelf.refresh();
  assert.deepEqual(shelf.take(), [deck]);
  assert.equal(n, 1);
  t = 11; bad = true;
  assert.deepEqual(shelf.take(), [deck], "what there is, not waited for");
  await shelf.refresh();
  t = 12;
  assert.deepEqual(shelf.take(), []);
});

test("recent work: the Main Bot's own chat only, at work first, new first; stopped, gone, old and others' left out", () => {
  const files = [
    { path: "/a/旧.docx", name: "旧.docx", time: NOW - WORK_MS - 1, ask: "写旧的" }, { path: "/a/没了.docx", name: "没了.docx", time: NOW, ask: "x", missing: true },
    { path: "/a/周报.docx", name: "周报.docx", time: NOW - 2 * H, ask: "写  周报\n要短", sessionId: "s" }, { path: "/a/新品介绍.pptx", name: "新品介绍.pptx", time: NOW - H, ask: "做 PPT", sessionId: "s" },
  ];
  const board = [
    { id: "1", origin: { botId: "main" }, ask: "分析销售数据", title: "销售分析", at: NOW - 60_000, members: [{ state: "working" }] },
    { id: "2", origin: { botId: "main" }, title: "新品 PPT", files: [{ path: "/a/新品介绍.pptx" }], done: true, members: [{ state: "done" }] },
    { id: "3", origin: { botId: "main" }, ask: "停了的", stopped: true }, { id: "4", origin: { botId: "other" }, ask: "别人的", members: [] }, { id: "5", origin: { roomId: "r" }, ask: "群里的", members: [] },
  ];
  const rows = workRows({ files, board, botId: "main", now: NOW });
  assert.deepEqual(rows.map((r) => [r.what, r.state, r.name]), [["分析销售数据", "doing", undefined], ["新品 PPT", "done", "新品介绍.pptx"], ["写 周报 要短", "done", "周报.docx"]]);
  assert.equal(rows[0].title, "销售分析");
  assert.match(workQuestion("x", rows, { now: NOW }).questions.ref.criteria[at(rows, 0)], /叫「销售分析」/);
  assert.equal(workRows({ files: Array.from({ length: 20 }, (_, i) => ({ path: `/${i}`, name: `${i}`, time: NOW - i, ask: "x" })), botId: "main", now: NOW }).length, WORK_KEPT);
});

test("no team yet: nothing is loaded", async () => {
  const rt = { statePath: "/nowhere/state.json", load: async () => assert.fail("loaded") };
  install(rt);
  assert.deepEqual(await rt.qiaoRecentWork(), []);
});
