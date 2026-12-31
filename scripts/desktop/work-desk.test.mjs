// dsh-qiao-desktop: 小巧在她聊天里做的活（lib/work-desk.js、lib/work-keep.js），和快捷输入接在一起（lib/quick.js deskRoute）。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/work-desk.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop");
const { createWorkKeep, KEEP_COPIES, KEEP_MS } = await import(join(PLUGIN, "lib/work-keep.js"));
const { createWorkDesk, plainSaid } = await import(join(PLUGIN, "lib/work-desk.js"));
const { createQuick } = await import(join(PLUGIN, "lib/quick.js"));

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
async function until(check, what) { for (let i = 0; i < 300; i++) { if (check()) return; await tick(); } assert.fail(`timed out: ${what}`); }

function setup(t, { titles = [], busy = () => false, send } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "work-desk-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "新品介绍.pptx");
  const original = Buffer.from([0, 1, 2, 255, 10, 13, 7]);
  writeFileSync(path, original);
  const told = [], sent = [], status = new Map(), answers = [], opened = [], again = [], stopped = [], logs = [];
  const unsaid = [], refuse = { on: false };
  let n = 0, saved = [];
  const quickWork = {
    send: send ?? (async (m) => { sent.push(m); if (m.into) return { id: m.into, sessionId: "chat", add: `a${sent.length}` }; const id = `r${++n}`; status.set(id, { state: "working", handed: true, files: [], members: [] }); return { id, sessionId: "chat" }; }),
    status: async (id) => ({ id, handed: true, ...(status.get(id) ?? { state: "lost" }) }), answer: async (id, a) => { answers.push([id, a]); status.set(id, { state: "working" }); return true; },
    stop: async (id) => { stopped.push(id); return !refuse.on; }, unsay: async (id, add) => { unsaid.push([id, add]); return !refuse.on; },
  };
  const keep = createWorkKeep({ dir: join(dir, "keep") });
  const make = () => createWorkDesk({ bot: () => ({ quickWork, avatar: async () => null }), keep, tell: async (id, phase, extra) => { told.push({ id, phase, ...extra }); }, busy, titles: async () => titles, open: async (p) => { opened.push(p); },
    again: (...a) => again.push(a), store: { read: () => saved, write: (l) => { saved = JSON.parse(JSON.stringify(l)); } }, log: (m) => logs.push(m), timers: { setTimeout: () => ({}), clearTimeout() {} } });
  const desk = make();
  // One look, for what is handed on already.
  desk.learn = async () => { if ([...status.values()].every((v) => v.state === "working")) await desk.look(); };
  const deck = { id: `file:${path}`, what: "做一份新品介绍 PPT", at: Date.now() - 86_400_000, state: "done", path, name: "新品介绍.pptx", sessionId: "old" };
  const run = async (verdict, text = "标题太长了", works = [deck], front = "") => { const p = desk.plan({ id: "q1", text, verdict, works, front }); assert.ok(p?.run, "hers"); await p.run(); await tick(); await desk.learn(); };
  const lastWork = () => told.filter((x) => x.phase === "work" || x.phase === "work-end").at(-1).work;
  const card = () => told.filter((x) => x.phase === "work-end").at(-1)?.work.card;
  return { quickWork, unsaid, refuse, dir, path, original, told, sent, status, answers, opened, again, stopped, logs, desk, make, deck, run, lastWork, card, saved: () => saved, keep };
}
const EDIT = { to: "work", at: 0, op: "edit" };

test("edited in her chat: the words as they are, the file as a note; done, and taken back byte for byte", async (t) => {
  const s = setup(t);
  await s.run(EDIT);
  assert.equal(s.sent[0].text, "标题太长了");
  assert.ok(s.sent[0].note.includes(s.path));
  assert.equal(s.lastWork().front.line, "我来改昨天" + (new Date(s.deck.at).getHours() < 12 ? "上午" : new Date(s.deck.at).getHours() < 18 ? "下午" : "晚上") + "的《新品介绍》");
  writeFileSync(s.path, "changed");
  s.status.set("r1", { state: "done", said: "## 好了\n标题都**改短**了", files: [{ path: s.path, name: "新品介绍.pptx" }], members: [] });
  await s.desk.look();
  assert.deepEqual([s.card().ok, s.card().text, s.card().open, s.card().undo], [true, "标题都改短了", true, true]);
  assert.equal(s.lastWork().front, null);
  s.desk.clicked({ work: "undo", job: s.card().job }, "q2");
  await until(() => /撤回/.test(s.card().text), "undone");
  assert.deepEqual(readFileSync(s.path), s.original);
  assert.deepEqual(readdirSync(s.dir).filter((n) => n.endsWith(".tmp")), []);
  assert.ok(!s.logs.join("\n").includes("新品") && !s.logs.join("\n").includes("标题"), "no words or names in the log");
});

test("changed again by the user since: asked before it is taken back, and what was there is kept", async (t) => {
  const s = setup(t);
  await s.run(EDIT);
  writeFileSync(s.path, "hers");
  s.status.set("r1", { state: "done", files: [] });
  await s.desk.look();
  writeFileSync(s.path, "mine");
  await s.run({ to: "work", op: "undo" }, "改回去");
  assert.equal(readFileSync(s.path, "utf8"), "mine");
  assert.ok(s.desk.openAsk());
  assert.equal(await s.desk.said("撤回", "撤回"), true);
  assert.deepEqual(readFileSync(s.path), s.original);
  const kept = readdirSync(join(s.dir, "keep")).flatMap((d) => readdirSync(join(s.dir, "keep", d)).map((f) => readFileSync(join(s.dir, "keep", d, f), "utf8")));
  assert.ok(kept.includes("mine"));
});

test("open in a program: asked first; 先不改 leaves everything as it is", async (t) => {
  const s = setup(t, { titles: ["新品介绍.pptx — 已编辑"] });
  await s.run(EDIT);
  assert.equal(s.sent.length, 0);
  await s.desk.said("先不改", "先不改");
  assert.equal(s.sent.length, 0);
  await s.run(EDIT);
  await s.desk.said("已经存好了，改吧", "存好了");
  assert.equal(s.sent.length, 1);
  writeFileSync(s.path, "x"); s.status.set("r1", { state: "done", said: "好了" }); await s.desk.look();
  assert.match(s.card().text, /关掉再打开/);
});

test("the file is gone, she cannot be reached: said so, nothing left at work", async (t) => {
  const s = setup(t);
  rmSync(s.path);
  await s.run(EDIT);
  assert.match(s.card().text, /不在原来的地方/);
  assert.equal(s.desk.has(), false);
  const b = setup(t, { send: async () => { throw new Error("x"); } });
  await b.run(EDIT);
  assert.equal(b.card().ok, false);
  assert.equal(b.desk.has(), false);
});

test("which one: hers goes to her chat, the one on screen goes the computer's way with the same words", async (t) => {
  const s = setup(t);
  await s.run({ to: "ask", why: "clash" }, "这个 PPT 改一下", [s.deck], "PowerPoint — 部门培训.pptx");
  const q = s.told.find((x) => x.phase === "ask").ask.questions[0];
  assert.deepEqual(q.options.map((o) => o.label), ["新品介绍", "部门培训"]);
  await s.desk.said("部门培训", "现在开着的");
  assert.deepEqual([s.again[0].slice(0, 2), s.sent.length], [["q1", "这个 PPT 改一下"], 0]);
  await s.run({ to: "ask", why: "clash" }, "这个 PPT 改一下", [s.deck], "PowerPoint — 部门培训.pptx");
  assert.equal(await s.desk.said(null, "打开微信"), false, "said something else: goes on as a new sentence");
  assert.equal(s.desk.openAsk(), "");
});

test("not clear which, and not an edit: no question; her files go along only when a file was spoken of", async (t) => {
  const s = setup(t);
  const plan = (v) => s.desk.plan({ id: "q1", text: "点个赞", verdict: v, works: [s.deck], front: "" });
  assert.equal(plan({ to: "ask", why: "unclear", op: "", file: false }), null);
  assert.equal(plan({ to: "unsure", op: "", file: false }), null);
  for (const v of [{ to: "unsure", op: "", file: true }, { to: "ask", why: "unclear", op: "send", file: true }]) {
    assert.equal(plan(v).run, undefined);
    assert.ok(plan(v).note.includes(s.path));
  }
  assert.ok(plan({ to: "ask", why: "unclear", op: "edit", file: true }).run);
});

test("several versions to send: which; the path goes with the words", async (t) => {
  const s = setup(t);
  const old = { ...s.deck, id: "file:/v1", path: "/v1", name: "新品介绍v1.pptx", at: s.deck.at - 1e8 };
  await s.run({ to: "ask", why: "versions", at: 0 }, "新品介绍发给小周", [s.deck, old]);
  await s.desk.said("新品介绍v1.pptx", "第一版");
  assert.match(s.again[0][2], /\/v1$/);
  assert.match(s.desk.plan({ id: "q", text: "x", verdict: { to: "work", at: 0, op: "send" }, works: [s.deck] }).note, /新品介绍\.pptx/);
});

test("behind and in front: other words put it behind, asked for it comes back; stop is for the one in front", async (t) => {
  const s = setup(t);
  await s.run({ to: "long" }, "写一份发布会方案");
  await s.run({ to: "long" }, "统计上半年开支");
  assert.deepEqual([s.lastWork().front.title, s.lastWork().jobs.length], ["统计上半年开支", 1]);
  s.desk.aside(); await tick();
  assert.deepEqual([s.lastWork().front, s.lastWork().jobs.length], [null, 2]);
  assert.equal(await s.desk.stopFront("q9"), false, "nothing in front: 停 is not for what is behind");
  s.status.set("r1", { state: "working", task: "T1", title: "发布会方案", members: [{ botId: "b", lead: true, state: "waiting" }, { botId: "c", name: "甲", part: "文案", state: "working", since: Date.now() - 480_000 }, { botId: "d", name: "乙", state: "done" }] });
  await s.desk.look();
  const row = { id: "task:T1", what: "写一份发布会方案", title: "发布会方案", state: "doing", at: Date.now() };
  await s.run({ to: "work", at: 0, op: "list" }, "方案做到哪了", [row]);
  assert.equal(s.lastWork().front.title, "发布会方案");
  assert.equal(s.lastWork().front.line, "在做，交回 1 份");
  assert.deepEqual(s.lastWork().front.rows.map((r) => r.text), ["等他们", "8 分钟", "交回了"]);
  await s.run(EDIT, "预算十万以内", [row]);
  assert.deepEqual([s.sent.at(-1).into, s.sent.at(-1).text], ["r1", "预算十万以内"]);
  assert.equal(await s.desk.stopFront("q9"), true);
  assert.equal(s.lastWork().jobs.length + Number(Boolean(s.lastWork().front)), 1);
  assert.equal(s.stopped.length, 1);
});

test("done or asking while the box is busy: one at a time once it is free; the answer reaches her", async (t) => {
  let busy = true;
  const s = setup(t, { busy: () => busy });
  await s.run({ to: "long" }, "写方案");
  await s.run({ to: "long" }, "查资料");
  s.status.set("r1", { state: "waiting", question: { id: "k", question: "加媒体吗？", options: [{ label: "加上" }, { label: "不加" }] } });
  s.status.set("r2", { state: "done", said: "查好了" });
  await s.desk.look();
  assert.equal(s.told.filter((x) => ["ask", "work-end"].includes(x.phase)).length, 0);
  busy = false;
  await s.desk.look();
  assert.equal(s.told.filter((x) => x.phase === "ask").length, 1);
  assert.equal(s.card(), undefined);
  assert.equal(s.desk.clicked({ ask: s.desk.openAsk(), answers: [{ id: "q", selected: ["加上"] }] }), true);
  await until(() => s.answers.length === 1, "answered");
  assert.deepEqual(s.answers[0], ["r1", { selected: ["加上"] }]);
  await s.desk.look();
  assert.equal(s.card().text, "查好了");
});

test("no more than three at once, the fourth waits; a restart goes on with them; taking back still works after it", async (t) => {
  const s = setup(t);
  for (const x of ["一", "二", "三", "四"]) await s.run({ to: "long" }, `写${x}`);
  assert.equal(s.sent.length, 3);
  assert.match(s.lastWork().front.line, /排着$/);
  s.status.set("r1", { state: "done", said: "好" });
  await s.desk.look(); await s.desk.look();
  assert.equal(s.sent.length, 4);
  s.desk.dispose();
  const next = s.make();
  await next.restore();
  assert.equal(next.has(), true);
  assert.equal(s.lastWork().jobs.length, 3);
  next.dispose();
});

test("originals: five a file, seven days, too big ones not at all", async (t) => {
  const s = setup(t);
  let time = Date.now();
  const keep = createWorkKeep({ dir: join(s.dir, "k2"), now: () => time, maxBytes: 100 });
  for (let i = 0; i < 8; i++) { time += 10; writeFileSync(s.path, String(i)); await keep.take(s.path); }
  const folder = join(s.dir, "k2", readdirSync(join(s.dir, "k2"))[0]);
  assert.equal(readdirSync(folder).length, KEEP_COPIES);
  assert.equal(statSync(folder).mode & 0o077, 0);
  time += KEEP_MS + 1; await keep.sweep();
  assert.deepEqual(readdirSync(join(s.dir, "k2")), []);
  writeFileSync(s.path, "x".repeat(101));
  assert.deepEqual(await keep.take(s.path), { path: s.path, big: true });
});

test("her last words on a card: no headings, tables, marks", () => {
  assert.equal(plainSaid("# 完成\n\n| a | b |\n|---|---|\n改好了 **三处**，见 [文件](/a/b)。"), "改好了 三处，见 文件。");
});

/** 接在一起：说一句，看它去了哪边。 */
function boxWith(t, { verdicts = {}, delay = false, place = () => null, drop = (text) => text === "停", hold = null, gateMs = 0 } = {}) {
  const s = setup(t);
  const posts = [], calls = [], direct = [];
  let desk;
  const off = (signal) => new Promise((_r, reject) => signal?.addEventListener("abort", () => reject(Object.assign(new Error("off"), { name: "AbortError" }))));
  const box = createQuick({
    api: "http://x/quick/agent", token: "t", hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {},
    desk: (on) => { desk = createWorkDesk({ ...on, bot: () => ({ quickWork: { send: async (m) => { s.sent.push(m); await hold; return { id: "r1", sessionId: "chat" }; }, status: async () => ({ state: "working", handed: true, members: [] }), stop: async () => { s.stopped.push(1); return true; } } }), keep: s.keep }); return desk; },
    workGate: async (said) => { if (gateMs) await tick(gateMs); if (delay) await new Promise(() => {}); return verdicts[said] ? { verdict: { confidence: 0.9, op: "", ...verdicts[said] }, works: [s.deck], front: "" } : { verdict: { to: "screen", op: "", confidence: 0.9 }, works: [s.deck], front: "" }; },
    sentenceGate: async (text, _s, parts) => ({ kind: { early: true, choice: "做一件事", place: place(text), fast: null }, ...(parts.drop ? { drop: false } : {}) }),
    kindGate: async () => true, dropGate: async (text, _s, doing, _b, over, more) => drop(text, { doing, over, ...more }), judge: async () => ({ follow: false, by: "test" }),
    fetchImpl: async (u, o) => { if (String(u).endsWith("/status")) { posts.push(JSON.parse(o.body)); return { ok: true, status: 204 }; } return off(o?.signal); },
    dsh: { peer: async () => ({}), dispose() {}, call: async (_p, endpoint, a) => { calls.push({ endpoint, at: Date.now(), ...a.request }); return endpoint === "session/create" ? { sessionId: "s1" } : { accepted: true }; }, open: async (_p, _e, _a, signal) => off(signal) },
  });
  t.after(() => box.stop());
  return { ...s, desk: () => desk, box, posts, calls, direct, prompts: () => calls.filter((c) => c.endpoint === "session/prompt") };
}

test("wired: hers goes to her chat and no turn of the box's; anything else goes on as before and puts hers behind", async (t) => {
  const s = boxWith(t, { verdicts: { 昨天那个PPT标题太长了: EDIT } });
  s.box.hand({ id: "a", text: "昨天那个PPT标题太长了" });
  await until(() => s.sent.length === 1, "handed to her");
  await tick(30);
  assert.equal(s.prompts().length, 0);
  assert.equal(s.desk().fronted(), true);
  s.box.hand({ id: "b", text: "打开微信看看" });
  await until(() => s.prompts().length === 1, "the box's own turn");
  assert.equal(s.desk().fronted(), false);
  assert.equal(s.desk().has(), true);
  assert.equal(s.stopped.length, 0);
});

test("wired: 停 said alone stops the one in front, not taken for a new request", async (t) => {
  const s = boxWith(t, { verdicts: { 昨天那个PPT标题太长了: EDIT } });
  s.box.hand({ id: "a", text: "昨天那个PPT标题太长了" });
  await until(() => s.desk().fronted(), "in front");
  s.box.hand({ id: "b", text: "停", said: true });
  await until(() => s.stopped.length === 1, "stopped");
  await tick(30);
  assert.equal(s.prompts().length, 0);
  assert.ok(!s.posts.some((p) => p.id === "b" && p.phase === "dropped"));
});

test("wired: the verdict never comes: the sentence goes on after a moment", async (t) => {
  const s = boxWith(t, { delay: true });
  const t0 = Date.now();
  s.box.hand({ id: "a", text: "昨天那个PPT标题太长了" });
  await until(() => s.prompts().length === 1, "went on");
  assert.ok(Date.now() - t0 < 1400);
});

// ── from the review of the first version ──
test("handed over once, however often the poll looks meanwhile; stopped on the way: taken back out", async (t) => {
  let go; const sent = [], held = new Promise((r) => { go = r; });
  const s = setup(t, { send: async (m) => { sent.push(m); if (sent.length > 1) await held; return { id: `r${sent.length}`, sessionId: "chat" }; } });
  await s.run({ to: "long" }, "写方案");
  s.status.set("r1", { state: "working", members: [] });
  await s.desk.look();
  const p = s.desk.plan({ id: "q2", text: "标题太长了", verdict: EDIT, works: [s.deck] }).run();
  await until(() => sent.length === 2, "on its way");
  await s.desk.look(); await s.desk.look();
  assert.equal(sent.length, 2);
  assert.equal(await s.desk.stopFront("q3"), true);
  go(); await p;
  assert.deepEqual(s.stopped, ["r2"]);
  assert.equal(s.lastWork().front, null);
});

test("one that cannot be handed over fails by itself; the others' cards still come", async (t) => {
  const s = setup(t);
  for (const x of ["一", "二", "三"]) await s.run({ to: "long" }, `写${x}`);
  await s.run(EDIT);
  rmSync(s.path);
  s.status.set("r1", { state: "done", said: "写好了" });
  await s.desk.look(); await s.desk.look(); await s.desk.look();
  const cards = s.told.filter((x) => x.phase === "work-end").map((x) => x.work.card.text);
  assert.ok(cards.includes("写好了"));
  assert.ok(cards.some((c) => /不在原来的地方/.test(c)));
  assert.equal(s.desk.has(), true);
});

test("the original is the file as it is when she starts, not when the words were said", async (t) => {
  const s = setup(t);
  await s.run(EDIT);
  writeFileSync(s.path, "the user's own, while it waited");
  s.sent[0].began(); await tick(40);
  writeFileSync(s.path, "hers");
  s.status.set("r1", { state: "done" });
  await s.desk.look();
  await s.run({ to: "work", op: "undo" }, "改回去");
  assert.equal(readFileSync(s.path, "utf8"), "the user's own, while it waited");
});

test("改回去: the one finished last; one still being edited is stopped and put back first", async (t) => {
  const s = setup(t);
  const b = join(s.dir, "乙.pptx"); writeFileSync(b, "b0");
  const other = { ...s.deck, id: `file:${b}`, path: b, name: "乙.pptx" };
  await s.run(EDIT);
  await s.run(EDIT, "换个颜色", [other]);
  writeFileSync(b, "b1"); s.status.set("r2", { state: "done" }); await s.desk.look();
  await tick(5);
  writeFileSync(s.path, "a1"); s.status.set("r1", { state: "done" }); await s.desk.look();
  await s.run({ to: "work", op: "undo" }, "改回去");
  assert.deepEqual([readFileSync(s.path).equals(s.original), readFileSync(b, "utf8")], [true, "b1"]);
  await s.run(EDIT, "再改", [s.deck]);
  writeFileSync(s.path, "half");
  await s.run({ to: "work", op: "undo" }, "改回去");
  assert.deepEqual([s.stopped, readFileSync(s.path).equals(s.original), readFileSync(b, "utf8")], [["r3"], true, "b1"]);
});

test("she renamed the file: 撤回改动 is there, 打开 is not for a path that is gone", async (t) => {
  const s = setup(t);
  await s.run(EDIT);
  rmSync(s.path);
  s.status.set("r1", { state: "done", said: "改名了" });
  await s.desk.look();
  assert.deepEqual([s.card().open, s.card().undo], [false, true]);
  await s.run({ to: "work", op: "undo" }, "改回去");
  assert.deepEqual(readFileSync(s.path), s.original);
});

test("lost after a restart: the edit can still be taken back, and it is said once", async (t) => {
  const s = setup(t);
  await s.run(EDIT);
  writeFileSync(s.path, "hers");
  s.status.clear();
  for (let i = 0; i < 6; i++) await s.desk.look();
  assert.deepEqual([s.card().ok, s.card().undo], [false, true]);
  s.desk.dispose();
  const cards = () => s.told.filter((x) => x.phase === "work-end").length, before = cards();
  const again = s.make(); await again.restore();
  for (let i = 0; i < 6; i++) await again.look();
  assert.equal(cards(), before);
  assert.equal(again.undoable(), true);
  again.dispose();
});

test("her question: something else said leaves it there; asked over by the box, it comes back", async (t) => {
  const s = setup(t);
  await s.run({ to: "long" }, "写方案");
  s.status.set("r1", { state: "waiting", question: { id: "k", question: "加媒体吗？", options: [{ label: "加上" }] } });
  await s.desk.look();
  assert.equal(await s.desk.said(null, "打开微信", false), false);
  assert.ok(s.desk.openAsk());
  assert.equal(s.answers.length, 0);
  await s.run({ to: "ask", why: "clash" }, "这个 PPT 改一下", [s.deck], "PowerPoint — 部门培训.pptx");
  await s.desk.said("部门培训", "开着的");
  await s.desk.look();
  assert.equal(s.desk.question().question, "加媒体吗？");
  assert.equal(await s.desk.said(null, "加两家就行", true), true);
  assert.deepEqual(s.answers, [["r1", { selected: [], custom: "加两家就行" }]]);
});

test("wired: Esc while it is handed over, and after: her work is stopped, the words go back in the box", async (t) => {
  for (const early of [true, false]) {
    let go; const hold = early ? new Promise((r) => { go = r; }) : null;
    const s = boxWith(t, { verdicts: { 昨天那个PPT标题太长了: EDIT }, hold });
    s.box.hand({ id: "a", text: "昨天那个PPT标题太长了" });
    await until(() => (early ? s.sent.length === 1 : s.posts.some((p) => p.phase === "work" && p.work.front)), "hers");
    s.box.hand({ id: "a", stop: true, back: true });
    await tick(20); go?.();
    await until(() => s.posts.some((p) => p.id === "a" && p.phase === "filled"), "back in the box");
    await until(() => s.stopped.length === 1, "stopped");
    assert.equal(s.desk().has(), false);
    assert.equal(s.prompts().length, 0);
  }
});

test("wired: words that end in 算了 judged late: her work is stopped", async (t) => {
  const text = "昨天那个PPT标题改短一点吧算了先别改了";
  const s = boxWith(t, { verdicts: { [text]: EDIT }, drop: () => new Promise((r) => setTimeout(() => r(true), 900)) });
  s.box.hand({ id: "a", text, said: true });
  await until(() => s.sent.length === 1, "handed over");
  await until(() => s.posts.some((p) => p.id === "a" && p.phase === "dropped"), "taken back");
  assert.deepEqual([s.stopped.length, s.desk().has(), s.prompts().length], [1, false, 0]);
});

test("wired: 停 while the computer is at work is the computer's; hers behind goes on", async (t) => {
  const stop = { to: "work", at: 0, op: "stop", why: "only" };
  const s = boxWith(t, { verdicts: { 昨天那个PPT标题太长了: EDIT, 停: stop } });
  s.box.hand({ id: "a", text: "昨天那个PPT标题太长了" });
  await until(() => s.desk().fronted(), "hers");
  s.box.hand({ id: "b", text: "打开微信看看" });
  await until(() => s.prompts().length === 1, "the computer's");
  await tick(30);
  s.box.hand({ id: "c", text: "停", said: true });
  await until(() => s.calls.some((c) => c.endpoint === "session/cancel"), "the computer's stopped");
  await tick(20);
  assert.ok(s.posts.some((p) => p.id === "c" && p.text === "停下了"));
  assert.equal(s.stopped.length, 0);
  assert.equal(s.desk().has(), true);
});

test("wired: words taken back that only look like a stop for her are not carried out on the computer", async (t) => {
  const text = "帮我打开微信找一下小周算了不用了";
  const s = boxWith(t, { verdicts: { 昨天那个PPT标题太长了: EDIT, [text]: { to: "work", op: "stop" } }, drop: (x) => x === text });
  s.box.hand({ id: "a", text: "昨天那个PPT标题太长了" });
  await until(() => s.desk().fronted(), "hers");
  s.box.hand({ id: "b", text, said: true });
  await until(() => s.posts.some((p) => p.id === "b" && p.phase === "dropped"), "dropped");
  await tick(50);
  assert.deepEqual([s.prompts().length, s.stopped.length], [0, 0]);
});

test("wired: about her work and taken back in one breath, the computer busy: not handed over, the computer goes on", async (t) => {
  const text = "把昨天那个PPT标题改短一点吧算了先别改了";
  const s = boxWith(t, { verdicts: { [text]: EDIT }, drop: (x) => x === text });
  s.box.hand({ id: "a", text: "打开微信看看" });
  await until(() => s.prompts().length === 1, "the computer's");
  await tick(30);
  s.box.hand({ id: "b", text, said: true });
  await until(() => s.posts.some((p) => p.id === "b" && p.phase === "dropped"), "dropped");
  await tick(50);
  assert.deepEqual([s.sent.length, s.calls.filter((c) => c.endpoint === "session/cancel").length], [0, 0]);
});

// ── from the second review ──
test("one at a time in her chat: the next waits until she is done or has handed it on", async (t) => {
  const s = setup(t);
  await s.run({ to: "long" }, "写方案");
  s.status.set("r1", { state: "waiting", question: { id: "k", question: "几页？", options: [{ label: "6" }] } });
  await s.desk.look();
  await s.run({ to: "long" }, "查资料");
  await s.desk.look();
  assert.equal(s.sent.length, 1, "her question is not pushed away");
  s.status.set("r1", { state: "working", handed: false }); await s.desk.look();
  assert.equal(s.sent.length, 1);
  s.status.set("r1", { state: "done", said: "好" }); await s.desk.look();
  assert.equal(s.sent.length, 2);
});

test("a stop refused, an addition she has read: said so, not 不做了; one she has not read is taken out", async (t) => {
  const s = setup(t);
  await s.run({ to: "long" }, "写方案");
  s.status.set("r1", { state: "working", task: "T1", handed: true }); await s.desk.look();
  const row = { id: "task:T1", what: "写方案", state: "doing", at: Date.now() };
  await s.desk.plan({ id: "q5", text: "预算十万以内", verdict: EDIT, works: [row] }).run();
  assert.equal(await s.desk.withdraw("q5"), "");
  assert.deepEqual([s.unsaid, s.stopped], [[["r1", "a2"]], []]);
  await s.desk.plan({ id: "q6", text: "再加媒体", verdict: EDIT, works: [row] }).run();
  s.refuse.on = true;
  assert.match(await s.desk.withdraw("q6"), /收不回来/);
  assert.match(await s.desk.withdraw("q1"), /没停下来/);
  assert.equal(s.desk.has(), true);
});

test("改回去 said of work with no file: nothing else is undone", async (t) => {
  const s = setup(t);
  await s.run(EDIT);
  writeFileSync(s.path, "hers"); s.status.set("r1", { state: "done" }); await s.desk.look();
  assert.equal(s.desk.plan({ id: "q", text: "方案改回去", verdict: { to: "work", at: 0, op: "undo" }, works: [{ id: "task:T9", what: "写方案", state: "done", at: 1 }] }), null);
});

test("wired: her work named and called off while the computer is at work: hers stops, the computer goes on", async (t) => {
  const off = { to: "work", at: 0, op: "stop" };
  const s = boxWith(t, { verdicts: { 昨天那个PPT标题太长了: EDIT, 新品PPT不用改了: off }, drop: (x) => x === "新品PPT不用改了" });
  s.box.hand({ id: "a", text: "昨天那个PPT标题太长了" });
  await until(() => s.desk().fronted(), "hers");
  s.box.hand({ id: "b", text: "打开微信看看" });
  await until(() => s.prompts().length === 1, "the computer's");
  await tick(30);
  s.box.hand({ id: "c", text: "新品PPT不用改了", said: true });
  await until(() => s.stopped.length === 1, "hers stopped");
  await tick(50);
  assert.equal(s.calls.filter((c) => c.endpoint === "session/cancel").length, 0);
});

test("wired: 停 said while the sentence before is still being placed: it does not go to her either", async (t) => {
  const s = boxWith(t, { verdicts: { 昨天那个PPT标题太长了: EDIT }, gateMs: 200 });
  s.box.hand({ id: "a", text: "昨天那个PPT标题太长了", said: true });
  await tick(40);
  s.box.hand({ id: "b", text: "停", said: true });
  await until(() => s.posts.some((p) => p.text === "停下了"), "stopped");
  await tick(300);
  assert.deepEqual([s.sent.length, s.prompts().length], [0, 0]);
});

test("wired: 停 said while the words are on their way to her: she is stopped, not only said to be", async (t) => {
  let go; const hold = new Promise((r) => { go = r; });
  const s = boxWith(t, { verdicts: { 昨天那个PPT标题太长了: EDIT }, hold });
  s.box.hand({ id: "a", text: "昨天那个PPT标题太长了", said: true });
  await until(() => s.sent.length === 1, "on their way");
  s.box.hand({ id: "b", text: "停", said: true });
  await tick(30); go();
  await until(() => s.stopped.length === 1, "stopped");
  await until(() => !s.desk().has(), "nothing left");
  assert.equal(s.prompts().length, 0);
});

test("wired: 停 with only her work in front: judged against her work, not as 不用听了", async (t) => {
  let seen;
  const s = boxWith(t, { verdicts: { 昨天那个PPT标题太长了: EDIT }, drop: (x, about) => { if (x !== "停") return false; seen = about; return about.idle ? "end" : true; } });
  s.box.hand({ id: "a", text: "昨天那个PPT标题太长了" });
  await until(() => s.desk().fronted(), "in front");
  await tick(30);
  s.box.hand({ id: "b", text: "停", said: true });
  await until(() => s.stopped.length === 1, "stopped");
  assert.deepEqual([seen.doing, seen.idle], ["昨天那个PPT标题太长了", false]);
  assert.ok(!s.posts.some((p) => p.stopped === "end"), "the microphone stays");
});

test("a stop still on its way: new work waits in the box, nothing is held up", async (t) => {
  const s = setup(t);
  const w = s.quickWork; let landing = true; w.landing = () => landing;
  await s.run({ to: "long" }, "写方案");
  assert.equal(s.sent.length, 0);
  landing = false; await s.desk.look();
  assert.equal(s.sent.length, 1);
});
