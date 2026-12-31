// dsh-qiao-desktop: every quick-input sentence goes into one session, older pieces are put away
// (lib/one-session.js, its use in lib/quick.js, the 「快捷输入」 page and clean-up in lib/quick-sessions.js).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/one-session.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop");
const { briefLines, createOneSession, newerNote, piecesOf, sizeOf, planTrim, oneSessionOn, STALE_MS, ROLL_AGE_MS, IDLE_MS, LINES_MAX } = await import(join(PLUGIN, "lib/one-session.js"));
const { createQuick, notMineNote, resumeOneNote, RESUME_SAID_MS } = await import(join(PLUGIN, "lib/quick.js"));
const { createListening, earlyMessage, progressMessage } = await import(join(PLUGIN, "lib/listen.js"));
const { TO_ME } = await import(join(PLUGIN, "lib/talk-gate.js"));
const { idParts, quickPieces, quickHistory, quickItems, quickTitle, cleanQuick, createQuickPlace, KEEP_MS, HISTORY_PAGE } = await import(join(PLUGIN, "lib/quick-sessions.js"));

const MIN = 60_000;
/** A dsh Session: an append-only log and the surface the model sees. Every node costs its text length in tokens. */
function fakeSession(id = "s1", clock = { at: 1_800_000_000_000 }) {
  const log = [];
  const surface = { nodes: [] };
  let turn = 0;
  let calls = 0;
  const put = (type, data, shown = false) => {
    log.push({ seq: log.length, type, data, time: clock.at, ...(shown ? { surfaceOp: "append" } : {}) });
    if (shown) surface.nodes.push(log.length - 1);
    return log.length - 1;
  };
  const text = (t) => [{ type: "text", text: t }];
  const s = {
    id, log, surface, clock, header: { createdAt: clock.at },
    get seq() { return log.length; },
    eventAt: (seq) => log[seq],
    append(type, data, options) {
      if (options?.surfaceOp === "append") return { seq: put(type, data, true) };
      const seq = put(type, data);
      const op = options?.surfaceOp;
      if (op?.op === "replace") {
        assert.equal(log[seq - 1].type, "compaction/prune", "the prune record comes right before");
        const from = surface.nodes.indexOf(op.startSeq);
        const to = surface.nodes.indexOf(op.endSeq);
        assert.ok(from >= 0 && to >= from, "a run still on the surface");
        assert.deepEqual(surface.nodes.slice(from, to + 1), log[seq - 1].data.shadowedSeqs);
        surface.nodes.splice(from, to - from + 1, seq);
      }
      return { seq };
    },
    start: () => put("turn/start", { turn: ++turn }),
    user: (rid, t) => put("user/message", { content: text(t), source: { kind: "user", rpcId: rid } }, true),
    context: (t) => put("user/message", { content: text(t), source: { kind: "runtime-context" } }, true),
    reply: (t) => put("assistant/message", { message: { content: text(t) } }, true),
    tool(args, result) {
      const call = `c${++calls}`;
      put("assistant/message", { message: { content: [{ type: "tool-call", id: call, name: "desktop", arguments: JSON.stringify(args) }] } }, true);
      put("tool/result", { message: { toolCallId: call, content: text(result) } }, true);
    },
    end: (kind = "completed", reason) => put("turn/end", { turn, reason: { kind, ...(reason ? { reason: { kind: reason } } : {}) } }),
    say(rid, t, { args = { app: "备忘录" }, result = "✓", reply = "写好了" } = {}) {
      s.start();
      s.user(rid, t);
      s.tool(args, result);
      s.reply(reply);
      s.end();
    },
    direct(t, line, kind = "success") {
      const commandId = `d${log.length}`;
      put("command/run", { commandId, name: "do", args: t });
      put("command/done", { commandId, kind, text: line });
    },
    /** What the next request carries. */
    seen: () => surface.nodes.map((seq) => JSON.stringify(log[seq].data)).join("\n"),
    /** Every tool result on the surface still has its call, and the other way round. */
    paired() {
      const made = new Set();
      const answered = new Set();
      for (const seq of surface.nodes) {
        for (const part of log[seq].data.message?.content ?? []) if (part.type === "tool-call") made.add(part.id);
        if (log[seq].type === "tool/result") answered.add(log[seq].data.message.toolCallId);
      }
      assert.deepEqual([...made], [...answered]);
    },
  };
  return s;
}
const meter = { measure: (s) => ({ nodes: s.surface.nodes.map((seq) => ({ seq, heuristicTokens: JSON.stringify(s.log[seq].data).length })) }) };
const totalOf = (s) => meter.measure(s).nodes.reduce((sum, n) => sum + n.heuristicTokens, 0);
const agentFor = (session) => ({ session, status: "idle", maintained: 0, async runMaintenance(job) { if (this.status !== "idle") throw new Error("busy"); this.maintained += 1; return job(); } });

/** The controller over fake sessions; timers are run by hand. */
function setup({ sessions = [], saved = null, limits = {}, ...more } = {}) {
  const agents = new Map(sessions.map((s) => [s.id, agentFor(s)]));
  const disk = { text: saved ? JSON.stringify(saved) : null, writes: 0 };
  const clock = sessions[0]?.clock ?? { at: 1_800_000_000_000 };
  const waits = [];
  const logs = [];
  let free = true;
  const one = createOneSession({
    file: "/x/quick-session.json",
    read: () => { if (disk.text === null) throw new Error("none"); return disk.text; },
    write: (_f, text) => { disk.text = text; disk.writes += 1; },
    agentOf: (sid) => agents.get(sid), meter: () => meter, free: () => free, now: () => clock.at, log: (m) => logs.push(m),
    timers: { setTimeout: (fn, ms) => { waits.push(ms); return { fn }; }, clearTimeout() {} },
    limits: { start: 4000, keep: 1500, hard: 9000, ...limits }, ...more,
  });
  return { one, agents, disk, clock, waits, logs, setFree: (v) => { free = v; } };
}

test("pieces: one spoken thing with its tool calls, steers and context; resumed and half sentences belong to theirs", () => {
  const s = fakeSession();
  s.append("system/message", {}, { surfaceOp: "append" });
  s.say("a", "写周报");
  s.start(); s.user("b", "打开微信"); s.context("环境"); s.tool({}, "x"); s.user("c", "找张三"); s.reply("好"); s.end();
  s.start(); s.user("a~r1", "[Qiao] 接着做"); s.reply("好"); s.end();
  const pieces = piecesOf(s, () => 1);
  assert.deepEqual(pieces.map((p) => [p.rid, p.tokens, Boolean(p.fixed)]), [["", 1, true], ["a", 4, false], ["b", 6, false], ["a", 2, false]]);
});

test("plan: back from the newest up to the limit, no skipping; the newest and the open ones stay; a lone note is left alone", () => {
  const p = (rid, tokens, more = {}) => ({ rid, tokens, seqs: [], ...more });
  const rids = (runs) => runs.map((run) => run.map((x) => x.rid || "note"));
  assert.deepEqual(rids(planTrim([p("a", 5), p("b", 50), p("c", 5), p("d", 5)], { keep: 20 })), [["a", "b"]]);
  assert.deepEqual(rids(planTrim([p("a", 5), p("b", 500)], { keep: 20 })), [["a"]], "the newest stays however long");
  assert.deepEqual(rids(planTrim([p("a", 5), p("b", 5), p("c", 5), p("d", 50)], { keep: 20, open: new Set(["b"]) })), [["a"], ["c"]]);
  assert.deepEqual(rids(planTrim([p("", 5, { brief: true }), p("a", 5)], { keep: 20 })), []);
  assert.deepEqual(rids(planTrim([p("", 5, { brief: true }), p("a", 50), p("b", 5)], { keep: 20 })), [["note", "a"]]);
  assert.deepEqual(rids(planTrim([p("", 5, { fixed: true }), p("a", 5), p("b", 5)], { all: true })), [["a", "b"]]);
  // Put aside and gone on with later: both halves stay or go together.
  assert.deepEqual(rids(planTrim([p("a", 5), p("b", 50), p("a", 5)], { keep: 20 })), [["b"]]);
});

test("idle: past the limit the oldest go in one batch into a short note, the latest stay word for word; below it nothing changes", async () => {
  const s = fakeSession();
  s.append("system/message", { text: "说明".repeat(2000) }, { surfaceOp: "append" });
  const { one, agents, clock, setFree } = setup({ sessions: [s] });
  one.adopt("s1");
  s.say("r1", "把合同存一下", { args: { app: "WPS", act: [], path: "/桌面/合同.docx" }, result: "界面".repeat(100), reply: "存到桌面了" });
  clock.at += IDLE_MS;
  await one.tick();
  assert.equal(s.log.some((e) => e.type === "compaction/prune"), false, "the system text does not count");
  for (let i = 2; i <= 9; i += 1) s.say(`r${i}`, `第 ${i} 件`, { result: "界面".repeat(200), reply: `做好第 ${i} 件` });
  const before = totalOf(s);
  assert.ok(before > 4000);
  // Someone is talking, or it is too soon: not now.
  setFree(false);
  clock.at += IDLE_MS;
  await one.tick();
  setFree(true);
  agents.get("s1").status = "running";
  await one.tick();
  agents.get("s1").status = "idle";
  clock.at -= 5000;
  await one.tick();
  assert.equal(s.log.some((e) => e.type === "compaction/prune"), false);
  clock.at += 5000;
  await one.tick();
  assert.equal(s.log.filter((e) => e.type === "compaction/prune").length, 1, "one batch, the prefix changes once");
  const system = JSON.stringify(s.log[0].data).length;
  assert.ok(totalOf(s) - system < 2600, `short now: ${totalOf(s) - system}`);
  s.paired();
  assert.equal(s.surface.nodes[0], 0, "the system text stays");
  const note = s.log[s.surface.nodes[1]];
  assert.equal(note.data.source.quick, "brief");
  assert.match(note.data.content[0].text, /「把合同存一下」→ 存到桌面了（应用：WPS；文件：\/桌面\/合同\.docx）/);
  assert.match(s.seen(), /第 9 件/);
  assert.match(s.seen(), /界面界面/, "the latest keep their results");
  const nodes = [...s.surface.nodes];
  clock.at += IDLE_MS;
  await one.tick();
  assert.deepEqual(s.surface.nodes, nodes, "not again at every pause");
});

test("a while later only the note is left, but what is not done yet stays word for word; notes are merged, not nested", async () => {
  const s = fakeSession();
  const { one, clock } = setup({ sessions: [s] });
  one.adopt("s1");
  for (let i = 1; i <= 15; i += 1) s.say(`r${i}`, `第 ${i} 件`);
  s.start(); s.user("p", "把报价表填完"); s.tool({ app: "WPS" }, "填了三行"); s.end("aborted", "user");
  s.say("q", "打开计算器");
  one.setOpen([{ id: "p", prompt: "p" }]);
  clock.at += STALE_MS - 1000;
  await one.tick();
  assert.match(s.seen(), /"text":"打开计算器"/, "not yet");
  clock.at += 1000;
  await one.tick();
  assert.match(s.seen(), /"text":"把报价表填完"/);
  assert.match(s.seen(), /填了三行/);
  assert.doesNotMatch(s.seen(), /"text":"打开计算器"/);
  s.paired();
  // Done later on: it goes too, and there is one note again with the last LINES_MAX things in it.
  one.setOpen([]);
  s.start(); s.user("p~r1", "[Qiao] 接着做"); s.reply("报价表填好了"); s.end();
  clock.at += STALE_MS;
  await one.tick();
  assert.equal(s.surface.nodes.length, 1);
  const text = s.log[s.surface.nodes[0]].data.content[0].text;
  const lines = text.split("\n").filter((l) => l.startsWith("- "));
  assert.equal(lines.length, LINES_MAX);
  assert.equal(lines.filter((l) => l.includes("把报价表填完")).length, 1);
  assert.match(text, /「把报价表填完」→ 报价表填好了/);
  assert.doesNotMatch(text, /第 1 件/);
});

test("before the first step: restarted after a while, the old ones go then; a piece grown too long mid-way only drops the ones before it", () => {
  const s = fakeSession();
  const { one, clock } = setup({ sessions: [s] });
  one.adopt("s1");
  s.say("a", "写周报");
  clock.at += STALE_MS;
  assert.equal(one.stale(s), true);
  s.start();
  one.beforeStep(s, 1, []);
  assert.equal(s.surface.nodes.length, 1);
  s.user("b", "填一个大表"); s.tool({ app: "WPS" }, "大".repeat(5000));
  assert.equal(one.stale(s), true, "this turn does not count as the last activity");
  const before = [...s.surface.nodes];
  one.beforeStep(s, 2, []);
  assert.deepEqual(s.surface.nodes, before, "only the note before it: nothing to gain");
  s.reply("好"); s.end();
  s.start(); s.user("c", "再填一个"); s.tool({}, "表".repeat(9000));
  one.beforeStep(s, 2, []);
  assert.doesNotMatch(s.seen(), /大大大/);
  assert.match(s.seen(), /表表表/);
  assert.match(s.seen(), /再填一个/);
  s.paired();
  // Another session's steps are none of ours.
  const other = fakeSession("s2");
  other.say("x", "别的");
  assert.equal(one.beforeStep(other, 1, []), null);
});

test("what the host did by itself since the last turn is told once at the next one; the sentence it handed over is not", () => {
  const s = fakeSession();
  const { one } = setup({ sessions: [s] });
  one.adopt("s1");
  s.direct("更早的", "做好了");
  s.say("a", "写周报");
  s.direct("音量大一点", "音量 60%");
  s.direct("打开设置", "停下了", "error");
  s.direct("写一段内容", "没做成，交给助手接着做", "error");
  s.start();
  const said = { source: { kind: "user", rpcId: "b" }, content: [{ type: "text", text: "写一段内容\n[Qiao] 可能是…" }] };
  const note = one.beforeStep(s, 1, [said]);
  const text = note.content[0].text;
  assert.match(text, /「音量大一点」→ 音量 60%/);
  assert.match(text, /写着没做完的除外[\s\S]*「打开设置」→ 没做完，已经停下/);
  assert.doesNotMatch(text, /更早的|写一段内容/);
  s.append("user/message", note, { surfaceOp: "append" });
  s.user("b", "写一段内容"); s.reply("写好了"); s.end();
  s.start();
  assert.equal(one.beforeStep(s, 1, []), null);
});

test("a name said before a change of mind is not found: the newer words are told; not for what the newer words name, for another piece, or for half a sentence", () => {
  const s = fakeSession();
  s.start(); s.user("a", "找一下周晓梅。");
  assert.equal(newerNote(s, "周晓梅"), "", "nothing newer");
  s.end("aborted", "user");
  s.start(); s.user("a~c~b", "琳小琳。"); s.context("上下文");
  assert.match(newerNote(s, "周晓梅"), /「周晓梅」的时候又说了「琳小琳。」/);
  assert.equal(newerNote(s, "琳小琳"), "", "that is the newer one");
  assert.equal(newerNote(s, "林小林"), "", "its corrected spelling: not said before");
  s.user("a~o1~c", "周晓"); s.user("a~x~c", "不算");
  assert.match(newerNote(s, "周晓梅"), /「琳小琳。」/, "half sentences do not count");
  s.user("a~a~d", "就是周晓梅，不是别人");
  assert.equal(newerNote(s, "周晓梅"), "", "said again");
  s.end();
  s.start(); s.user("e", "打开日历");
  assert.equal(newerNote(s, "周晓梅"), "", "another piece");
  assert.equal(newerNote(undefined, "周晓梅"), "");
});

test("stopped before it was done, then something else: said right after it, once; not when the next one goes on with it, not when it was done or taken back", () => {
  const s = fakeSession();
  const { one } = setup({ sessions: [s] });
  one.adopt("s1");
  const next = (rpcId, text) => {
    s.start();
    const note = one.beforeStep(s, 1, [{ source: { kind: "user", rpcId }, content: [{ type: "text", text }] }]);
    if (note) s.append("user/message", note, { surfaceOp: "append" });
    s.user(rpcId, text);
    return note?.content[0].text ?? "";
  };
  assert.equal(next("a", "给张三发消息"), "");
  s.end("aborted", "user");
  // A turn with nothing left to do in between does not hide it.
  s.start(); s.end();
  const said = next("b", "打开音乐");
  assert.match(said, /「给张三发消息」这件没做完就停下了/);
  s.end("aborted", "user");
  assert.match(next("c", "打开日历"), /「打开音乐」/);
  assert.equal(s.seen().match(/没做完就停下了/g).length, 2, "each once");
  s.reply("开了"); s.end();
  assert.equal(next("d", "写周报"), "", "the last one was done");
  s.end("aborted", "user");
  assert.equal(next("d~c~e", "改成写月报"), "", "a change of mind goes on with it");
  s.end("aborted", "user");
  s.direct("音量大一点", "音量 60%");
  const both = next("f", "打开计算器");
  assert.match(both, /「改成写月报」这件没做完[\s\S]*「音量大一点」→ 音量 60%/);
  s.end("aborted", "user");
  one.disown("f");
  assert.equal(next("g", "打开地图"), "", "taken back: already marked as off");
});

test("the file keeps ids only, survives a restart; an archived, moved or missing session is given up, a held one is waited for", async () => {
  const s = fakeSession();
  const a = setup({ sessions: [s] });
  a.one.adopt("s1");
  s.say("p", "给王总写封很私密的信");
  a.one.setOpen([{ id: "p", prompt: "p~r1", asks: ["给王总写封很私密的信"] }]);
  assert.doesNotMatch(a.disk.text, /私密|王总/);
  const saved = JSON.parse(a.disk.text);
  assert.equal(saved.current, "s1");
  // Restarted.
  let usable = true;
  const b = setup({ sessions: [s], saved, usable: () => usable });
  assert.equal(await b.one.ready(), "s1");
  assert.deepEqual(b.one.open().map((o) => [o.id, o.prompt]), [["p", "p~r1"]]);
  assert.deepEqual(b.one.asksOf("p"), ["给王总写封很私密的信"]);
  usable = false;
  assert.equal(b.one.current(), "");
  assert.deepEqual(b.one.open(), []);
  assert.equal(b.one.mine("s1"), true, "still told apart sentence by sentence on the page");
  assert.equal(JSON.parse(b.disk.text).current, "");
  // Not in memory: read in; gone → another one; held by the process that is just leaving → tried again.
  const gone = setup({ saved, wake: async () => { throw Object.assign(new Error("no"), { code: "session/not-found" }); } });
  assert.equal(await gone.one.ready(), "");
  let tries = 0;
  const held = setup({ saved, wake: async () => { tries += 1; if (tries < 6) throw Object.assign(new Error("held"), { code: "session/writer-held" }); return agentFor(s); }, timers: { setTimeout: (fn) => { queueMicrotask(fn); return {}; }, clearTimeout() {} } });
  assert.equal(await held.one.ready(), "s1");
  assert.equal(tries, 6);
  // A broken file is a first run.
  assert.equal(setup({ saved: { current: 5, open: "x" } }).one.current(), "");
});

test("too old: at a quiet moment it moves on to a new session that starts with the note; not while something is unfinished", async () => {
  const s = fakeSession();
  const fresh = fakeSession("s2", s.clock);
  let joins = 0;
  const t = setup({ sessions: [s, fresh], roll: async (join) => { joins += 1; return join("s2"); } });
  t.one.adopt("s1");
  s.say("first", "最早的一句");
  s.clock.at += ROLL_AGE_MS + 1;
  s.say("a", "写周报");
  s.direct("音量大一点", "音量 60%");
  t.one.setOpen([{ id: "a", prompt: "a" }]);
  s.clock.at += 10 * MIN;
  await t.one.tick();
  assert.equal(joins, 0, "unfinished");
  t.one.setOpen([]);
  s.clock.at -= 9 * MIN;
  await t.one.tick();
  assert.equal(joins, 0, "too soon after the last thing");
  s.clock.at += 9 * MIN;
  await t.one.tick();
  assert.equal(joins, 1);
  assert.equal(t.one.current(), "s2");
  assert.equal(t.one.mine("s1"), true);
  // Nothing is written before dsh's own system text, which has to come first: the note goes in with the first sentence.
  assert.equal(fresh.surface.nodes.length, 0);
  fresh.direct("静音", "已静音");
  const first = (one) => one.beforeStep(fresh, 1, [])?.content[0].text ?? "";
  assert.match(first(t.one), /「写周报」→ 写好了[\s\S]*「音量大一点」→ 音量 60%[\s\S]*「静音」→ 已静音/);
  // Restarted before anything was said in the new one: taken from the old one again.
  const again = setup({ sessions: [s, fresh], saved: JSON.parse(t.disk.text) });
  assert.equal(await again.one.ready(), "s2");
  assert.match(first(again.one), /「写周报」→ 写好了/);
  const gone = setup({ sessions: [s, fresh], saved: JSON.parse(t.disk.text), usable: (id) => id !== "s1" });
  await gone.one.ready();
  assert.doesNotMatch(first(gone.one), /写周报/, "not from one the user put away");
  // Once something was said there, not again; and an unused one is not moved on from.
  s.clock.at += ROLL_AGE_MS + 1;
  await t.one.tick();
  assert.equal(joins, 1);
  fresh.append("system/message", {}, { surfaceOp: "append" });
  fresh.say("b", "看日历");
  assert.doesNotMatch(first(t.one), /写周报/);
  assert.equal(s.log.length > 0, true, "the old one is left as it is");
  assert.equal(oneSessionOn({}), true);
  assert.equal(oneSessionOn({ QIAO_QUICK_ONE_SESSION: "0" }), false);
});

test("interrupted while putting away: what was unfinished is still there", async () => {
  const s = fakeSession();
  const { one, clock, agents, logs } = setup({ sessions: [s] });
  one.adopt("s1");
  for (let i = 0; i < 9; i += 1) s.say(`r${i}`, "一件", { result: "界面".repeat(300) });
  s.start(); s.user("p", "没做完的"); s.tool({}, "一半"); s.end("aborted", "user");
  one.setOpen([{ id: "p", prompt: "p" }]);
  s.say("z", "最后一件");
  clock.at += IDLE_MS;
  const append = s.append;
  s.append = (type, ...rest) => { if (type === "user/message") throw new Error("stopped here"); return append.call(s, type, ...rest); };
  await one.tick();
  assert.ok(logs.some((l) => /not put away/.test(l)));
  s.append = append;
  assert.match(s.seen(), /没做完的/);
  agents.get("s1").status = "idle";
  await one.tick();
  assert.match(s.seen(), /没做完的/);
  assert.match(s.seen(), /一半/);
  assert.match(s.seen(), /最后一件/);
  s.paired();
});

// ---- lib/quick.js

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  for (let i = 0; i < 300; i += 1) {
    if (check()) return;
    await tick();
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** The box, dsh with the fixed session, and a saved list of what is unfinished. */
/**
 * The box over a fake dsh that queues the way the real one does: a stopped turn leaves what it has not read in the queue,
 * a turn stopped before its first step puts its words back at the head, and the next sentence takes them all along.
 * real: the actual lib/one-session.js over a fake session; prepMs: how long a turn takes from being opened to its first step.
 */
function boxed({ requests = [], one: given = {}, onStatus = null, real = false, prepMs = 0, saved: kept = null, before = null, ...options } = {}) {
  const statuses = [];
  const queue = [...requests];
  let waiters = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith("/status")) { statuses.push(JSON.parse(init.body)); await onStatus?.(statuses.at(-1)); return { ok: true, status: 204 }; }
    if (queue.length) { const req = queue.shift(); return { ok: true, status: 200, json: async () => req }; }
    return new Promise((resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      waiters.push(() => resolve({ ok: true, status: 204 }));
    });
  };
  const calls = [];
  const follows = [];
  const pushTo = (sid, event) => { for (const f of follows) if (f.sid === sid) f.push({ event }); };
  let made = 0;
  let turn = 0;
  let current = null; // the turn the fake session is in
  const session = fakeSession("s1", { get at() { return Date.now(); } });
  const queued = { turn: [], step: [] };
  const asked = []; // what the model was asked, turn by turn: the request ids it read
  let messages = 0;
  const emit = (sid, type, data, shown = false) => {
    session.append(type, data, shown ? { surfaceOp: "append" } : undefined);
    pushTo(sid, { ...session.log.at(-1) });
  };
  const read = (sid, list) => {
    for (const m of list) emit(sid, "user/message", m, true);
    asked.at(-1)?.push(...list.map((m) => m.source.rpcId));
  };
  const begin = () => {
    if (current || !(queued.turn.length || queued.step.length)) return;
    const claimed = [...queued.step.splice(0), ...queued.turn.splice(0, 1)];
    const mine = current = { rid: claimed.at(-1).source.rpcId, sid: claimed.at(-1).sid, turn: ++turn, claimed };
    emit(mine.sid, "turn/start", { turn });
    const enter = () => {
      if (current !== mine) return;
      const kept = one.keep(session, claimed);
      mine.claimed = null;
      if (!kept.length) return over({ kind: "completed" });
      mine.rid = kept.at(-1).source.rpcId;
      one.beforeStep?.(session, 1, kept);
      emit(mine.sid, "step/start", { turn: mine.turn });
      asked.push([]);
      read(mine.sid, kept);
      pushTo(mine.sid, { type: "session/title", data: { title: "快捷输入" } });
    };
    if (prepMs) setTimeout(enter, prepMs);
    else enter();
  };
  const over = (reason, reply) => {
    const was = current;
    if (!was) return;
    const stopped = reason.kind === "aborted";
    if (!stopped && !was.claimed) read(was.sid, queued.step.splice(0));
    if (stopped && was.claimed) queued.turn.unshift(...was.claimed);
    if (reply) emit(was.sid, "assistant/message", { message: { content: [{ type: "text", text: reply }] } }, true);
    current = null;
    emit(was.sid, "turn/end", { turn: was.turn, reason });
    if (!stopped || was.woken) setTimeout(begin, 0); // stopped: it waits for the next sentence
  };
  const missing = new Set();
  const dsh = {
    calls,
    async peer() { return {}; },
    dispose() {},
    async call(_peer, endpoint, args) {
      const req = args.request ?? args;
      calls.push({ endpoint, ...req });
      if (missing.has(req.sessionId ?? req.agentId)) throw Object.assign(new Error("gone"), { dsh: "session/not-found" });
      if (endpoint === "session/create") return { sessionId: `s${++made}` };
      if (endpoint === "session/prompt") {
        const message = { id: `m${++messages}`, role: "user", content: req.content, source: { kind: "user", rpcId: req.requestId }, sid: req.sessionId };
        (req.mode === "steer" && current && !current.stopping ? queued.step : queued.turn).push(message);
        session.append("agent/inbox/spliced", { target: "next-turn", inserted: [message] });
        if (current?.stopping) current.woken = true;
        setTimeout(begin, 0);
      }
      if (endpoint === "session/cancel" && current) {
        current.stopping = true;
        const was = current;
        setTimeout(() => { if (current === was) over({ kind: "aborted", reason: { kind: "user" } }); }, 15);
      }
      if (endpoint === "commands/execute") {
        assert.equal(current, null, "the host acts only when the session is free");
        return { result: { kind: "success", text: "音量 60%" } };
      }
      return { accepted: true };
    },
    async open(_peer, _endpoint, args, signal) {
      const f = { sid: args.request.address.sessionId, items: [], wake: null, push(x) { f.items.push(x); f.wake?.(); } };
      follows.push(f);
      if (current?.sid === f.sid && !current.claimed) f.push({ event: { type: "user/message", data: { source: { kind: "user", rpcId: current.rid } } } });
      return (async function* frames() {
        while (!signal.aborted) {
          if (f.items.length) yield f.items.shift();
          else await new Promise((resolve) => { f.wake = resolve; signal.addEventListener("abort", resolve, { once: true }); });
        }
      })();
    },
  };
  const state = { sid: "", open: [], ended: [], model: "", asks: {}, running: null, readies: 0, ...given };
  const agent = {
    session, get status() { return current ? "running" : "idle"; },
    async runMaintenance(job) { if (current) throw new Error("busy"); return job(); },
    inbox: {
      get nextTurn() { return queued.turn; }, get nextStep() { return queued.step; },
      remove(id) { for (const list of [queued.turn, queued.step]) { const i = list.findIndex((m) => m.id === id); if (i >= 0) { list.splice(i, 1); return true; } } return false; },
    },
  };
  if (kept !== null) kept = JSON.stringify(kept);
  // what dsh had when it came back: its log, what it put back into the queue, the turn still going on
  before?.({
    session,
    waiting(rpcId, text) {
      const message = { id: `m${++messages}`, role: "user", content: [{ type: "text", text }], source: { kind: "user", rpcId }, sid: "s1" };
      session.append("agent/inbox/spliced", { target: "next-turn", inserted: [message] });
      queued.turn.push(message);
    },
    going(rid) { turn = 1; current = { rid, sid: "s1", turn, claimed: null }; },
  });
  const seenIds = () => session.log.filter((e) => e.type === "user/message").map((e) => e.data.source?.rpcId);
  const one = real ? createOneSession({
    file: "/x", read: () => { if (!kept) throw new Error("none"); return kept; }, write: (_f, text) => { kept = text; },
    agentOf: (sid) => (sid === "s1" ? agent : undefined), meter: () => meter, free: () => false, timers: { setTimeout: (fn, ms) => (ms <= 1000 ? setTimeout(fn, ms) : null), clearTimeout },
  }) : {
    state,
    refuse(ids) { state.gone = [...(state.gone ?? []), ...ids.filter((id) => !seenIds().includes(id))]; for (const m of [...queued.turn, ...queued.step]) if (state.gone.includes(m.source.rpcId)) agent.inbox.remove(m.id); },
    queued: () => [...queued.step, ...queued.turn].map((m) => m.source.rpcId),
    keep: (_s, list) => list.filter((m) => !state.gone?.includes(m.source.rpcId)),
    read: (id) => seenIds().includes(id),
    begun: (rid) => rid in state.asks || seenIds().some((id) => String(id).split("~")[0] === rid),
    async settled() { await until(() => !current, "settled"); this.refuse([]); },
    current: () => state.sid,
    async ready() { state.readies += 1; if (missing.has(state.sid)) state.sid = ""; return state.sid; },
    adopt(sid) { state.sid = sid; },
    gone(sid) { if (sid === state.sid) state.sid = ""; },
    setOpen(list) { state.open = list; },
    open: () => state.open,
    asksOf: (rid) => state.asks[rid] ?? [],
    running: (prompt) => state.running === prompt,
    ended(sid) { state.ended.push(sid); },
    disown(prompt) { (state.away ??= []).push(prompt); },
  };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, fetchImpl, one, judge: async () => assert.fail("not asked whether it goes on with the last one"), ...options });
  const phases = (id) => statuses.filter((s) => s.id === id).map((s) => s.phase);
  return {
    box, one, dsh, calls, statuses, phases, missing,
    say(id, text, more = {}) { queue.push({ id, text, ...more }); const w = waiters; waiters = []; w.forEach((go) => go()); },
    stop() { queue.push({ stop: true }); const w = waiters; waiters = []; w.forEach((go) => go()); },
    resume(id) { queue.push({ id, answer: { resume: true } }); const w = waiters; waiters = []; w.forEach((go) => go()); },
    finish: (reply = "做好了") => over({ kind: "completed" }, reply),
    cut: (kind) => over({ kind: "aborted", reason: { kind } }),
    push: (event) => pushTo(current?.sid ?? state.sid, event),
    /** The running turn's model takes its next step: it reads what was put in. */
    step: () => read(current.sid, queued.step.splice(0)),
    asked, session, saved: () => JSON.parse(kept), queued: () => [...queued.turn, ...queued.step].map((m) => m.source.rpcId),
    esc(id) { queue.push({ id, stop: true, back: true }); const w = waiters; waiters = []; w.forEach((go) => go()); },
    inTurn: () => current?.rid ?? null,
    prompts: () => calls.filter((c) => c.endpoint === "session/prompt"),
    of: (endpoint) => calls.filter((c) => c.endpoint === endpoint),
    seen: (id, phase) => until(() => phases(id).includes(phase), `${id} ${phase}`),
  };
}

test("quick: the 11:25 run of sentences all goes into one session, in order; nothing is asked, renamed per sentence or archived", async () => {
  const words = ["打开WPS", "WPS再建一个表格", "写一段内容，随便写", "让你在WPS表格里写", "字体大一点", "保存一下", "关掉它"];
  const discarded = [];
  const t = boxed({ direct: { discard: (sid) => discarded.push(sid) } });
  try {
    for (const [i, w] of words.entries()) {
      t.say(`w${i}`, w);
      await t.seen(`w${i}`, "started");
      await until(() => t.inTurn() === `w${i}`, `turn w${i}`);
      t.finish(`好了 ${i}`);
      await t.seen(`w${i}`, "done");
    }
    assert.equal(t.of("session/create").length, 1);
    assert.deepEqual(t.of("session/rename").map((c) => c.title), ["快捷输入"]);
    assert.deepEqual(new Set(t.prompts().map((c) => c.sessionId)), new Set(["s1"]));
    assert.deepEqual(t.prompts().map((c) => c.content[0].text), words);
    assert.deepEqual(discarded, []);
    assert.equal(t.statuses.find((s) => s.id === "w2" && s.phase === "done").title, undefined, "the session's name is not this thing's");
    assert.deepEqual(t.one.state.open, []);
    assert.equal(t.one.state.ended.at(-1), "s1");
    assert.equal(t.box.idle(), false, "just now someone spoke");
  } finally { t.box.stop(); }
});

test("quick: said fast one after another, nothing is lost and the order holds; a session deleted meanwhile is made again", async () => {
  const t = boxed();
  try {
    t.say("a", "第一句"); t.say("b", "第二句"); t.say("c", "第三句");
    await t.seen("c", "steered");
    assert.deepEqual(t.prompts().map((c) => [c.requestId, c.mode, c.sessionId]), [["a", "queue", "s1"], ["a~a~b", "steer", "s1"], ["a~a~c", "steer", "s1"]]);
    t.finish();
    await t.seen("a", "done");
    // Deleted between the check and the hand-over.
    t.one.ready = async () => t.one.state.sid;
    t.missing.add("s1");
    t.say("d", "第四句");
    await t.seen("d", "started");
    assert.equal(t.statuses.find((s) => s.id === "d" && s.phase === "started").session, "s2");
    assert.equal(t.of("session/create").length, 2);
    assert.equal(t.one.state.sid, "s2");
  } finally { t.box.stop(); }
});

const place = { ability: "volume", front: false, groups: [], confidence: 0.99 };
const other = { addOnGate: async () => "other", kindGate: async () => ({ early: true, choice: "", place: null, fast: null }) };

test("quick: the host acts in the fixed session; stopped before it began, the session is neither archived nor renamed", async () => {
  const discarded = [];
  const t = boxed({
    direct: { windows: async () => [], usable: () => true, discard: (sid) => discarded.push(sid), arm() {} },
    kindGate: async () => ({ early: true, choice: "", place, fast: null }),
  });
  try {
    t.say("a", "音量大一点");
    await t.seen("a", "done");
    t.say("b", "再大一点");
    await t.seen("b", "done");
    assert.deepEqual(t.of("commands/execute").map((c) => c.agentId), ["s1", "s1"]);
    assert.equal(t.of("session/create").length, 1);
    assert.equal(t.of("session/rename").length, 1);
    assert.deepEqual(discarded, []);
  } finally { t.box.stop(); }
});

test("quick: something else while one runs — that one stops, the new one goes; the first is listed and never goes on by itself", async () => {
  const t = boxed(other);
  try {
    t.say("a", "把报价表填完");
    await until(() => t.inTurn() === "a", "a runs");
    t.say("b", "打开计算器");
    await t.seen("b", "started");
    await until(() => t.inTurn() === "b", "b runs");
    assert.equal(t.of("session/create").length, 1);
    assert.deepEqual(t.one.state.open.map((o) => o.id).sort(), ["a", "b"], "both are kept");
    t.finish("计算器开了");
    await t.seen("b", "done");
    await t.seen("a", "resumable");
    await tick(60);
    assert.equal(t.inTurn(), null);
    assert.deepEqual(t.asked, [["a"], ["b"]]);
    // Several listed: each still goes on when asked for, and stopped again it stays where it is.
    t.say("c", "打开日历看看"); await until(() => t.inTurn() === "c", "c");
    t.say("d", "打开微信看看"); await until(() => t.inTurn() === "d", "d");
    t.stop();
    await t.seen("c", "resumable");
    await tick(60);
    assert.equal(t.inTurn(), null);
    t.resume("a");
    await until(() => t.inTurn() === "a~r1", "a goes on");
    assert.equal(t.prompts().at(-1).content[0].text, resumeOneNote(["把报价表填完"]));
    assert.match(resumeOneNote(["把报价表填完"]), /把报价表填完.*先看一眼现在的界面/u);
    t.finish("报价表填好了");
    await t.seen("a", "done");
    assert.deepEqual(t.one.state.open.map((o) => o.id), ["c"]);
    await tick(20);
    assert.equal(t.prompts().length, 5);
    assert.equal(t.of("session/create").length, 1);
  } finally { t.box.stop(); }
});

test("quick: the new one is something the host does itself — it waits for the stopped turn to be over, then acts in the same session", async () => {
  const t = boxed({
    ...other,
    direct: { windows: async () => [], usable: () => true, arm() {} },
    kindGate: async (text) => ({ early: true, choice: "", place: /音量/.test(text) ? place : null, fast: null }),
  });
  try {
    t.say("a", "把报价表填完"); await until(() => t.inTurn() === "a", "a");
    t.say("b", "音量大一点");
    await t.seen("b", "done");
    assert.equal(t.of("commands/execute").length, 1, "done by the host, not by the model");
    await t.seen("a", "resumable");
    await tick(30);
    assert.equal(t.inTurn(), null);
  } finally { t.box.stop(); }
});

test("quick: a sentence still being judged when the other one ends goes next, the stopped one waits to be asked for", async () => {
  let answer = null;
  const t = boxed({ ...other, addOnGate: (_doing, text) => (/丙/.test(text) ? new Promise((resolve) => { answer = () => resolve("other"); }) : "other") });
  try {
    t.say("a", "做甲这件事情"); await until(() => t.inTurn() === "a", "a");
    t.say("b", "做乙这件事情"); await until(() => t.inTurn() === "b", "b");
    t.say("c", "做丙这件事情"); await until(() => answer, "c is being judged");
    t.finish();
    await t.seen("b", "done");
    answer();
    await until(() => t.inTurn() === "c", "c");
    await tick(30);
    assert.deepEqual(t.prompts().map((c) => c.requestId), ["a", "b", "c"], "the stopped one is not pushed into c");
    assert.equal(t.phases("c").includes("paused"), false);
    t.finish();
    await t.seen("c", "done");
    await tick(30);
    assert.equal(t.inTurn(), null);
  } finally { t.box.stop(); }
});

test("quick: 「继续刚才那个」 goes on with that one in the fixed session — named, under its own number; its words are not put away until it can no longer be taken up", async () => {
  const clock = { at: 1_000_000 };
  const asked = [];
  const t = boxed({ ...other, now: () => clock.at, resumeGate: async (said, paused, after) => { asked.push([said, paused, after]); return said.includes("继续") ? paused.findIndex((p) => p.includes("乙")) : null; } });
  try {
    t.say("a", "做甲这件事情"); await until(() => t.inTurn() === "a", "a");
    t.say("b", "做乙这件事情"); await until(() => t.inTurn() === "b", "b");
    t.say("c", "做丙这件事情"); await until(() => t.inTurn() === "c", "c");
    t.finish("丙好了");
    await t.seen("b", "resumable"); await t.seen("a", "resumable");
    assert.deepEqual(t.one.state.open.find((o) => o.id === "b"), { id: "b", prompt: "b", until: clock.at + RESUME_SAID_MS }, "b is kept word for word for as long as it can go on");
    t.say("d", "继续刚才那个");
    await until(() => t.inTurn() === "b~r1", "b goes on");
    assert.deepEqual(asked.at(-1), ["继续刚才那个", ["做乙这件事情", "做甲这件事情"], "做丙这件事情"]);
    const sent = t.prompts().at(-1);
    assert.equal(sent.sessionId, "s1");
    assert.equal(sent.content[0].text, `继续刚才那个\n${resumeOneNote(["做乙这件事情"])}`);
    assert.doesNotMatch(sent.content[0].text, /上面这件/);
    assert.deepEqual(t.one.state.open.find((o) => o.id === "b"), { id: "b", prompt: "b~r1", resumes: 1 });
    // Put aside again and taken up again: another number, still b's.
    t.say("e", "做丁这件事情"); await until(() => t.inTurn() === "e", "e");
    t.stop();
    await until(() => t.one.state.open.some((o) => o.id === "b" && o.until), "b waits again");
    t.say("f", "继续做刚才那件");
    await until(() => t.inTurn() === "b~r2", "b goes on again");
    t.finish("乙好了");
    await t.seen("f", "done");
    assert.deepEqual(t.one.state.open.map((o) => o.id), ["a"]);
    assert.equal(t.of("session/create").length, 1);
  } finally { t.box.stop(); }
});

test("quick: 「继续刚才那个」 said just as the other one ends — taken up once, not twice", async () => {
  const t = boxed({ ...other, resumeGate: async (said) => (said.includes("继续") ? 0 : null), onStatus: async (s) => { if (s.id === "b" && s.phase === "done") { t.say("c", "继续刚才那个"); await tick(40); } } });
  try {
    t.say("a", "做甲这件事情"); await until(() => t.inTurn() === "a", "a");
    t.say("b", "做乙这件事情"); await until(() => t.inTurn() === "b", "b");
    t.finish();
    await until(() => t.inTurn() === "a~r1", "a goes on");
    await t.seen("c", "started");
    t.finish();
    await tick(40);
    assert.equal(t.prompts().filter((c) => c.requestId.startsWith("a~r")).length, 1);
  } finally { t.box.stop(); }
});

test("what can still go on is not put away; once its time is over it is", async () => {
  const s = fakeSession();
  const { one, clock, disk } = setup({ sessions: [s] });
  one.adopt("s1");
  s.start(); s.user("p", "把报价表填完"); s.tool({ app: "WPS" }, "填了三行"); s.end("aborted", "user");
  for (let i = 0; i < 9; i += 1) s.say(`r${i}`, "一件", { result: "界面".repeat(300) });
  one.setOpen([{ id: "p", prompt: "p", until: clock.at + RESUME_SAID_MS }]);
  clock.at += IDLE_MS;
  await one.tick();
  assert.match(s.seen(), /填了三行/);
  s.paired();
  assert.equal(setup({ sessions: [s], saved: JSON.parse(disk.text) }).one.open().length, 1);
  clock.at += RESUME_SAID_MS;
  assert.equal(one.open().length, 0);
  assert.equal(setup({ sessions: [s], saved: JSON.parse(disk.text) }).one.open().length, 0);
  clock.at += STALE_MS;
  await one.tick();
  assert.doesNotMatch(s.seen(), /填了三行/);
  assert.match(s.seen(), /「把报价表填完」→ 没做完/);
});

test("quick: after a restart the unfinished are listed again and can go on; one still running (hot reload) is followed to its end", async () => {
  const t = boxed({ one: { sid: "s1", open: [{ id: "a", prompt: "a" }, { id: "x", prompt: "x" }], asks: { a: ["把报价表填完"] } } });
  try {
    await t.seen("a", "resumable");
    assert.equal(t.statuses.find((s) => s.id === "a").text, "把报价表填完");
    assert.deepEqual(t.one.state.open.map((o) => o.id), ["a"], "one whose words are gone is dropped");
    t.resume("a");
    await until(() => t.inTurn() === "a~r1", "a goes on");
    assert.equal(t.of("session/create").length, 0);
    // The plugin is reloaded: the turn goes on in dsh.
    const saved = t.one.state.open;
    assert.deepEqual(saved, [{ id: "a", prompt: "a~r1", resumes: 1 }]);
    t.box.stop();
    await tick();
    assert.deepEqual(t.one.state.open, saved, "stopping does not forget it");
  } finally { t.box.stop(); }
  // Restarted once more in the middle: the next time gets a number of its own.
  const v = boxed({ one: { sid: "s1", open: [{ id: "a", prompt: "a~c~b", resumes: 1 }], asks: { a: ["把报价表填完"] } } });
  try {
    await v.seen("a", "resumable");
    v.resume("a");
    await until(() => v.inTurn() === "a~r2", "a~r2");
  } finally { v.box.stop(); }
  const u = boxed({ one: { sid: "s1", open: [{ id: "a", prompt: "a~r1" }], asks: { a: ["把报价表填完"] }, running: "a~r1" } });
  try {
    await u.seen("a", "started");
    assert.equal(u.box.idle(), false);
    u.say("b", "再加一行");
    await u.seen("b", "steered");
  } finally { u.box.stop(); }
});

test("quick: cut off by something other than the user, it stays listed", async () => {
  const t = boxed();
  try {
    t.say("a", "把报价表填完"); await until(() => t.inTurn() === "a", "a");
    t.cut("disposed");
    await t.seen("a", "resumable");
    assert.deepEqual(t.one.state.open.map((o) => o.id), ["a"]);
  } finally { t.box.stop(); }
});

// ---- lib/quick-sessions.js

test("page: one row per sentence, steers and a resumed task in theirs, a hand-over is one row", () => {
  const s = fakeSession();
  s.direct("音量大一点", "音量 60%");
  s.direct("写一段内容", "没做成，交给助手接着做", "error");
  s.say("a", "写一段内容", { reply: "写好了" });
  s.start(); s.user("b", "填报价表"); s.end("aborted", "user");
  s.start(); s.user("c", "打开计算器"); s.user("d", "算一下 3 加 5"); s.reply("8"); s.end();
  s.start(); s.user("b~r1", "继续刚才那个\n[Qiao] 接着做"); s.reply("填好了"); s.end();
  s.start(); s.user("e", "最后一句");
  const rows = quickPieces("s1", s.log, true);
  assert.deepEqual(rows.map((r) => [r.id, r.asks, r.reply, r.running, r.failed]), [
    ["s1/d0", ["音量大一点"], "音量 60%", false, false],
    ["s1/d2", ["写一段内容"], "写好了", false, false],
    ["s1/b", ["填报价表", "继续刚才那个"], "填好了", false, false],
    ["s1/c", ["打开计算器", "算一下 3 加 5"], "8", false, false],
    ["s1/e", ["最后一句"], "", true, false],
  ]);
});

test("page: the fixed session pages by sentence together with the old ones, nothing past seven days, title is the latest sentence", async () => {
  const clock = { at: 1_800_000_000_000 };
  const start = clock.at;
  const s = fakeSession("one", clock);
  s.say("old", "八天前的");
  clock.at += 8 * 24 * 60 * MIN;
  for (let i = 0; i < 30; i += 1) { s.say(`r${i}`, `第 ${i} 句`); clock.at += MIN; }
  const loose = fakeSession("loose", { at: clock.at - 10.5 * MIN });
  loose.say("x", "以前的一件");
  const dir = "/q";
  const items = [{ sessionId: "one", updatedAt: clock.at, cwd: dir }, { sessionId: "loose", updatedAt: loose.clock.at, cwd: dir }];
  const deps = {
    items: async () => items, incognito: () => false, now: () => clock.at,
    place: createQuickPlace({ registry: () => null, dir }),
    mine: (id) => id === "one",
    events: async (id) => (id === "one" ? s : loose).log,
    page: async (_id, before = s.log.length) => { const from = Math.max(0, before - 35); return { events: s.log.slice(from, before), more: from > 0 }; },
  };
  const first = await quickHistory(deps);
  assert.equal(first.items.length, HISTORY_PAGE);
  assert.equal(first.items.at(-1).asks[0], "第 29 句");
  assert.ok(first.items.some((i) => i.sessionId === "loose" && i.id === undefined));
  assert.equal(new Set(first.items.map((i) => i.id ?? i.sessionId)).size, HISTORY_PAGE);
  assert.equal(first.more, true);
  const second = await quickHistory(deps, first.cursor);
  assert.deepEqual(second.items.map((i) => i.asks[0]), Array.from({ length: 11 }, (_, i) => `第 ${i} 句`));
  assert.equal(second.more, false, "the one from eight days ago is not shown");
  const polled = await quickItems(deps, ["one/r3", "loose", "one/none"]);
  assert.deepEqual(polled.items.map((i) => i.asks[0]).sort(), ["以前的一件", "第 3 句"].sort());
  assert.equal(await quickTitle({ ...deps, place: { session: () => true } }, "one"), "第 29 句");
  assert.ok(start < clock.at);
});

test("clean-up: the fixed session in use is never archived or deleted however old; moved-on and scattered ones follow the seven days", async () => {
  const now = 1_800_000_000_000;
  const old = now - KEEP_MS - MIN;
  const items = [["one", old], ["past", old], ["loose", old], ["new", now - MIN]].map(([sessionId, updatedAt]) => ({ sessionId, updatedAt, cwd: "/q" }));
  const touched = [];
  const got = await cleanQuick({
    items: async () => items, headers: async () => items.map((i) => ({ id: i.sessionId })), lastEvent: async () => old,
    place: createQuickPlace({ registry: () => null, dir: "/q" }), active: async () => false, keep: (id) => id === "one",
    archive: async (id) => touched.push(`archive ${id}`), remove: async (id) => { touched.push(`remove ${id}`); return { deleted: [] }; },
  }, { now });
  assert.equal(got.deleted, 2);
  assert.deepEqual(touched.sort(), ["archive loose", "archive past", "remove loose", "remove past"]);
});

test("place: a folder dsh registered by its resolved path is still ours; one listed by another project has moved away", () => {
  const list = [{ id: "wq", path: "/private/tmp/q", sessionIds: ["a", "b"] }, { id: "wp", path: "/p", sessionIds: ["b"] }];
  const place = createQuickPlace({ registry: () => ({ list: () => list }), dir: "/tmp/q", dirs: () => ["/tmp/q", "/private/tmp/q"] });
  assert.equal(place.session("a"), true);
  assert.equal(place.elsewhere("a"), false);
  assert.equal(place.elsewhere("b"), true);
});

test("quick: a sentence started while still being said goes into the fixed session too, and what is said right after it keeps its place", async () => {
  const listen = createListening();
  const t = boxed({ listen });
  try {
    t.say("a", "写一份周报");
    await until(() => t.inTurn() === "a", "a");
    t.finish();
    await t.seen("a", "done");
    t.say("v", "打开微信给张三", { partial: true });
    await tick(20);
    t.say("v", "打开微信给张三", { partial: true });
    await until(() => t.inTurn() === "v", "started while talking");
    assert.equal(t.prompts().at(-1).sessionId, "s1");
    assert.deepEqual(t.one.state.open.map((o) => o.prompt), ["v"], "kept from the start");
    t.say("v", "打开微信给张三发明天开会");
    await t.seen("v", "started");
    t.finish("发好了");
    await t.seen("v", "done");
    t.say("b", "音量大一点"); t.say("c", "再大一点");
    await until(() => t.inTurn() === "b" || t.phases("b").includes("started"), "b");
    t.finish();
    await until(() => t.prompts().some((p) => JSON.stringify(p.content).includes("再大一点")), "c");
    const sent = t.prompts().map((p) => p.requestId.split("~")[2] ?? p.requestId.split("~")[0]);
    assert.deepEqual([...new Set(sent)], ["a", "v", "b", "c"]);
    assert.deepEqual([...new Set(t.prompts().map((p) => p.sessionId))], ["s1"]);
    assert.equal(t.of("session/create").length, 1);
  } finally { t.box.stop(); }
});

test("what does not count (someone else's words, a half taken back): its turn becomes one line as soon as it has stopped — the words are neither seen by the model nor listed; the rest stays", async () => {
  const s = fakeSession();
  s.append("system/message", {}, { surfaceOp: "append" });
  const { one, disk, agents } = setup({ sessions: [s] });
  one.adopt("s1");
  s.say("a", "写周报");
  s.start(); s.user("v", earlyMessage("晚上去哪吃饭")); s.tool({}, "看了一眼");
  agents.get("s1").status = "running";
  one.disown("v");
  await one.tick();
  assert.match(s.seen(), /晚上去哪吃饭/, "still stopping");
  s.end("aborted", "user");
  agents.get("s1").status = "idle";
  // Restarted before it was done: still known.
  assert.deepEqual(JSON.parse(disk.text).away, ["v"]);
  const again = setup({ sessions: [s], saved: JSON.parse(disk.text) }).one;
  s.start();
  assert.equal(again.beforeStep(s, 1, []), null);
  s.user("b", "发给张三"); s.reply("发了"); s.end();
  assert.doesNotMatch(s.seen(), /晚上去哪吃饭|看了一眼/);
  assert.match(s.seen(), /写周报[\s\S]*不算[\s\S]*发给张三/);
  s.paired();
  await one.tick();
  assert.equal(s.log.filter((e) => e.data?.source?.quick === "away").length, 1, "found already gone: nothing more is put away");
  assert.deepEqual(quickPieces("s1", s.log).map((i) => i.asks), [["写周报"], ["发给张三"]]);
  // The same number handed over for real afterwards is another thing.
  s.start(); s.user("v", "打开日历"); s.reply("好"); s.end();
  assert.deepEqual(quickPieces("s1", s.log).at(-1).asks, ["打开日历"]);
});

test("what someone else said and was put into the running thing is not among the user's words, on the page or in the note", () => {
  const s = fakeSession();
  s.start(); s.user("a", "写周报"); s.user("v~o1", progressMessage("晚上去哪吃饭", [])); s.user("v~x", notMineNote("晚上去哪吃饭")); s.user("c", "加上本周数据"); s.reply("好了"); s.end();
  assert.deepEqual(quickPieces("s1", s.log)[0].asks, ["写周报", "加上本周数据"]);
  assert.match(briefLines(s, piecesOf(s))[0], /「写周报；加上本周数据」/);
});

test("quick: a half that turns out not to be for Qiao — only its turn is dropped; the fixed session stays, and the thing before it is the last one again", async () => {
  const discarded = [];
  const asked = [];
  const awayGate = async (said, ctx) => { asked.push(ctx); return said.includes("吃饭") ? { verdict: "away", choice: "", confidence: 0.95, ms: 1 } : { verdict: "go", choice: TO_ME, confidence: 0.95, ms: 1 }; };
  const t = boxed({ listen: createListening(), awayGate, direct: { discard: (sid) => discarded.push(sid) } });
  try {
    t.say("a", "写一份周报");
    await until(() => t.inTurn() === "a", "a");
    t.finish("写好了");
    await t.seen("a", "done");
    t.say("v", "晚上去哪吃饭", { partial: true });
    await tick(20);
    t.say("v", "晚上去哪吃饭", { partial: true });
    await until(() => t.inTurn() === "v", "started while talking");
    t.say("v", "晚上去哪吃饭啊", { said: true, talk: true });
    await t.seen("v", "dropped");
    assert.deepEqual(discarded, []);
    assert.deepEqual(t.one.state.away, ["v"]);
    assert.deepEqual(t.one.state.open, [], "not waiting to be gone on with");
    assert.equal(t.one.state.sid, "s1");
    await until(() => t.inTurn() === null, "stopped");
    t.say("b", "再加上本周数据", { said: true, talk: true });
    await until(() => t.inTurn() === "b", "b");
    assert.equal(t.prompts().at(-1).sessionId, "s1");
    assert.deepEqual(asked.at(-1).prev, { asks: ["写一份周报"], reply: "写好了" }, "what came before is still told");
    assert.equal(t.of("session/create").length, 1);
  } finally { t.box.stop(); }
});

test("size: Chinese counts for what it is — dsh's own guess is a quarter token a character; pictures keep dsh's", () => {
  const event = (value) => ({ data: { content: [{ type: "text", text: value }] } });
  assert.equal(sizeOf(event("界".repeat(1000)), 250), 600);
  assert.equal(sizeOf(event("a".repeat(1000)), 250), 300);
  assert.equal(sizeOf({ data: { message: { content: [{ type: "tool-call", arguments: JSON.stringify({ app: "备忘录" }) }] } } }, 0) > 0, true);
  assert.equal(sizeOf({ data: { message: { content: [{ type: "image", data: "x".repeat(90_000) }] } } }, 1200), 1200);
});

test("quick: the one put aside turns out to have been done already — it is not listed", async () => {
  for (const already of [true, false]) {
    const t = boxed({ ...other, pausedDone: async () => already });
    try {
      t.say("a", "把表格放右边"); await until(() => t.inTurn() === "a", "a"); await t.seen("a", "started");
      t.push({ type: "tool/call", data: { callId: "c1", name: "desktop", arguments: JSON.stringify({ app: "表格", op: "act", commands: "window 靠右" }) } });
      t.push({ type: "tool/result", data: { message: { toolCallId: "c1", content: [{ type: "text", text: "全部做完。" }] }, meta: {} } });
      t.push({ type: "step/start", data: {} });
      t.push({ type: "tool/call", data: { callId: "c2", name: "desktop", arguments: JSON.stringify({ app: "表格", op: "observe" }) } });
      await tick(20);
      t.say("b", "做乙这件事情"); await until(() => t.inTurn() === "b", "b");
      t.finish();
      if (already) {
        await t.seen("b", "done");
        await until(() => t.one.state.open.length === 0, "nothing left");
        await tick(30);
        assert.equal(t.inTurn(), null);
        assert.equal(t.phases("a").includes("resumable"), false);
      } else await t.seen("a", "resumable");
    } finally { t.box.stop(); }
  }
});

// ---- 收回、停下、让路的话不跟着下一句一起做（假的 dsh 停下时把没读到的留在待办里）

const aboutIt = (rules) => ({ addOnGate: async (_doing, text) => rules(text), kindGate: other.kindGate });

test("queue: put in while it was working, then stopped — the next sentence is only itself", async () => {
  const t = boxed({ real: true, ...aboutIt(() => true) });
  try {
    t.say("a", "给张三写周报"); await until(() => t.inTurn() === "a", "a"); await t.seen("a", "started");
    t.say("b", "写完发给王总"); await t.seen("b", "steered");
    assert.deepEqual(t.queued(), ["a~a~b"], "waiting to be read");
    t.stop(); await t.seen("a", "failed");
    t.say("c", "音量大一点"); await until(() => t.inTurn() === "c", "c");
    assert.deepEqual(t.asked, [["a"], ["c"]]);
    // What was read stays; the stopped words stay out after a restart too (dsh puts back what it was cut off with).
    assert.deepEqual(t.saved().gone, ["a~a~b"]);
  } finally { t.box.stop(); }
});

test("queue: put in, then something else — the new one is only itself; going on later still knows what was put in", async () => {
  const t = boxed({ real: true, ...aboutIt((text) => (/周三/.test(text) ? true : "other")) });
  try {
    t.say("a", "给张三写周报"); await until(() => t.inTurn() === "a", "a"); await t.seen("a", "started");
    t.say("b", "加上周三的会"); await t.seen("b", "steered");
    t.say("c", "打开音乐"); await until(() => t.inTurn() === "c", "c");
    assert.deepEqual(t.asked, [["a"], ["c"]]);
    assert.deepEqual(t.one.asksOf("a"), ["给张三写周报", "加上周三的会"], "after a restart as well");
    t.finish(); await t.seen("a", "resumable");
    t.resume("a"); await until(() => t.inTurn() === "a~r1", "a goes on");
    assert.match(t.prompts().at(-1).content[0].text, /给张三写周报；加上周三的会/);
  } finally { t.box.stop(); }
});

test("queue: two said at once, the second is something else — the first is not done before it, nor twice; going on hands over its own words", async () => {
  const t = boxed({ real: true, prepMs: 60, ...aboutIt(() => "other") });
  try {
    t.say("a", "给张三发消息"); t.say("b", "打开音乐");
    await until(() => t.asked.length, "asked"); // a was stopped before its first step
    assert.deepEqual(t.asked, [["b"]]);
    t.finish(); await t.seen("a", "resumable");
    t.resume("a"); await until(() => t.asked.length === 2, "a goes on");
    assert.deepEqual(t.asked, [["b"], ["a~r1"]]);
    assert.equal(t.prompts().at(-1).content[0].text, "给张三发消息");
    assert.deepEqual(quickPieces("s1", t.session.log, true).map((p) => [p.asks, p.running]), [[["打开音乐"], false], [["给张三发消息"], true]]);
  } finally { t.box.stop(); }
});

test("queue: Esc right after it was handed over, changed and said again — only the new words, whether or not the first had been read", async () => {
  for (const prepMs of [0, 80]) {
    const t = boxed({ real: true, prepMs });
    try {
      t.say("a", "给张三发消息"); await t.seen("a", "started");
      if (!prepMs) await until(() => t.asked.length, "read");
      t.esc("a"); await t.seen("a", "filled");
      t.say("b", "给李四发消息"); await until(() => t.asked.flat().includes("b"), "b");
      assert.deepEqual(t.asked, prepMs ? [["b"]] : [["a"], ["b"]]);
      assert.equal(t.session.surface.nodes.some((seq) => JSON.stringify(t.session.log[seq].data).includes("张三")), false, "the model no longer sees it");
      assert.deepEqual(quickPieces("s1", t.session.log).map((p) => p.asks), [["给李四发消息"]]);
    } finally { t.box.stop(); }
  }
});

test("queue: Esc while it is still being judged — it is never handed over", async () => {
  let answer;
  const t = boxed({ real: true, direct: { windows: async () => [], usable: () => true, arm() {} }, kindGate: () => new Promise((resolve) => { answer = () => resolve({ early: true, choice: "", place: null, fast: null }); }) });
  try {
    t.say("a", "给张三发消息"); await until(() => answer, "judged");
    t.esc("a"); await tick(10); answer();
    await t.seen("a", "filled");
    assert.equal(t.prompts().length, 0);
  } finally { t.box.stop(); }
});

test("queue: a half started while still being said, then taken back — neither it nor what was added to it is done later", async () => {
  for (const prepMs of [0, 200]) {
    const t = boxed({ real: true, prepMs, listen: createListening() });
    try {
      const half = async (text) => { t.say("v", text, { partial: true }); await tick(20); t.say("v", text, { partial: true }); await tick(20); };
      await half("打开微信给张三");
      await until(() => t.prompts().length, "started while talking");
      if (!prepMs) await until(() => t.asked.length, "read");
      await half("打开微信给张三发消息说晚上不去了");
      await until(() => t.prompts().length === 2, "told what was added");
      t.say("v", "", { partial: true, drop: true });
      await until(() => t.of("session/cancel").length, "stopped");
      t.say("b", "音量大一点"); await until(() => t.asked.flat().includes("b"), "b");
      assert.deepEqual(t.asked, prepMs ? [["b"]] : [["v"], ["b"]]);
      assert.equal(t.session.surface.nodes.some((seq) => JSON.stringify(t.session.log[seq].data).includes("张三")), false);
    } finally { t.box.stop(); }
  }
});

test("queue: stopped before the model read it — the box is told, and the next one goes", async () => {
  const t = boxed({ real: true, prepMs: 150 });
  try {
    t.say("a", "写周报"); await t.seen("a", "started");
    t.stop(); await t.seen("a", "failed");
    t.say("b", "音量大一点"); await until(() => t.asked.length, "b");
    assert.deepEqual(t.asked, [["b"]]);
  } finally { t.box.stop(); }
});

test("the list of what does not count: exact numbers, kept when not found yet and over a restart; what was read, and going on (~r), are left alone", () => {
  const s = fakeSession();
  s.start(); s.user("a", "写周报"); s.end("aborted", "user");
  const { one, disk } = setup({ sessions: [s] });
  one.adopt("s1");
  one.refuse(["a", "b", "b~1"]);
  assert.deepEqual(JSON.parse(disk.text).gone, ["b", "b~1"]);
  const m = (rpcId) => ({ id: rpcId, source: { kind: "user", rpcId } });
  const note = { id: "n", source: { kind: "tool-jobs" } };
  const again = setup({ sessions: [s], saved: JSON.parse(disk.text) }).one;
  for (let i = 0; i < 2; i += 1) assert.deepEqual(again.keep(s, [m("b"), m("b~1"), m("b~r1"), m("c"), note]).map((x) => x.id), ["b~r1", "c", "n"]);
  const all = [m("c")];
  assert.equal(again.keep(s, all), all);
  assert.equal(again.keep(fakeSession("s2"), [m("b")]).length, 1, "only in the fixed session");
});

// ---- 改口、后台

test("changed while the model was still thinking — one thing: one row, one piece, kept and gone on with together", async () => {
  const t = boxed({ real: true, ...aboutIt((text) => (/不对/.test(text) ? false : "other")) });
  try {
    t.say("a", "给张三发消息"); await until(() => t.inTurn() === "a", "a"); await t.seen("a", "started"); await tick(20);
    t.say("b", "不对，发给李四"); await until(() => t.inTurn() === "a~c~b", "it starts over with the new words");
    assert.deepEqual(quickPieces("s1", t.session.log, true).map((p) => [p.asks, p.running, p.failed]), [[["给张三发消息", "不对，发给李四"], true, false]]);
    assert.deepEqual(piecesOf(t.session).map((p) => p.rid), ["a"]);
    assert.deepEqual(t.saved().open.map((o) => [o.id, o.prompt]), [["a", "a~c~b"]], "a hot reload finds the turn that is running");
    assert.equal(t.one.running("a~c~b"), true);
    assert.deepEqual(t.one.asksOf("a"), ["给张三发消息", "不对，发给李四"]);
    t.say("c", "打开音乐"); await until(() => t.inTurn() === "c", "c");
    t.finish("开了"); await t.seen("a", "resumable");
    t.resume("a"); await until(() => t.inTurn() === "a~r1", "goes on");
    assert.match(t.prompts().at(-1).content[0].text, /给张三发消息；不对，发给李四/);
    assert.deepEqual(quickPieces("s1", t.session.log, true).map((p) => [p.asks[0], p.running, p.failed]), [["给张三发消息", true, false], ["打开音乐", false, false]], "the one gone on with is shown as going on");
    t.finish("发了"); await t.seen("a", "done");
    assert.deepEqual(quickPieces("s1", t.session.log).map((p) => [p.asks[0], p.running, p.failed]), [["给张三发消息", false, false], ["打开音乐", false, false]]);
  } finally { t.box.stop(); }
});

test("page: a turn left with nothing to do does not change how the thing before it ended", () => {
  const s = fakeSession();
  s.start(); s.user("a", "写周报"); s.end("aborted", "user");
  s.start(); s.end();
  assert.deepEqual(quickPieces("s1", s.log).map((p) => p.failed), [true]);
});

test("background: making way only stops what that sentence started; 「继续刚才那个」 ends what still runs first; the stop button reaches it", async () => {
  const bg = { on: false, turn: undefined, stops: 0, slow: 0 };
  const t = boxed({
    ...aboutIt(() => "other"), resumeGate: async (said) => (said.includes("继续") ? 0 : null),
    hasBackground: () => bg.on, backgroundTurn: () => bg.turn,
    stopBackground: () => { bg.stops += 1; setTimeout(() => { bg.on = false; }, bg.slow); },
  });
  try {
    t.say("g", "玩一局数独吧"); await until(() => t.inTurn() === "g", "g"); await t.seen("g", "started");
    bg.on = true; bg.turn = 1; // g's turn started it, and is over
    t.finish("在玩了"); await t.seen("g", "done"); await t.seen("g", "background");
    t.say("a", "把报价表填完"); await until(() => t.inTurn() === "a", "a"); await t.seen("a", "started");
    t.say("b", "打开计算器"); await until(() => t.inTurn() === "b", "b"); await t.seen("b", "started");
    assert.equal(bg.stops, 0, "a made way; g's goes on");
    t.stop(); await t.seen("b", "failed");
    assert.equal(bg.stops, 0, "only b was stopped");
    await t.seen("b", "background"); // still a stop button for it
    bg.slow = 60;
    t.say("c", "继续刚才那个"); await until(() => t.inTurn() === "a~r1", "a goes on");
    assert.deepEqual([bg.stops, bg.on], [1, false], "stopped, and over, before it goes on");
    // a's own goes with it when it makes way.
    bg.on = true; bg.turn = 4; bg.slow = 0;
    t.push({ type: "step/start", data: { turn: 4 } }); await t.seen("c", "started"); await tick(10);
    t.say("d", "打开日历"); await until(() => t.inTurn() === "d", "d");
    assert.equal(bg.stops, 2);
    t.finish(); await t.seen("d", "done");
    bg.on = true; bg.turn = 1;
    t.stop(); await until(() => bg.stops === 3, "the stop button ends it");
  } finally { t.box.stop(); }
});

// ---- 收旧内容

test("put away in the order the model sees: an older result shortened meanwhile goes with its turn, no result is left without its call; how a thing ended is still known", () => {
  const redo = (s, seq, t) => {
    s.append("compaction/prune", { shadowedSeqs: [seq] });
    return s.append("tool/result", { message: { ...s.log[seq].data.message, content: [{ type: "text", text: t }] } }, { surfaceOp: { op: "replace", startSeq: seq, endSeq: seq } }).seq;
  };
  const s = fakeSession();
  s.start(); s.user("v", "晚上吃什么"); s.tool({}, "图一"); const first = s.log.length - 1; s.tool({}, "图二"); s.end("aborted", "user");
  const { one } = setup({ sessions: [s] });
  one.adopt("s1"); one.disown("v");
  s.start(); redo(s, first, "略");
  one.beforeStep(s, 1, []);
  assert.equal(s.surface.nodes.length, 1);
  s.paired();
  const u = fakeSession();
  u.start(); u.user("a", "给张三发消息"); u.tool({}, "界面很长"); const last = u.log.length - 1; u.end("aborted", "user");
  u.start(); redo(u, last, "略"); u.user("b", "打开音乐"); u.reply("开了"); u.end();
  assert.match(briefLines(u, piecesOf(u))[0], /「给张三发消息」→ 没做完/);
});

test("moving on: lines older than seven days are left behind; a session that cannot be read once is tried again before another is made", async () => {
  const s = fakeSession();
  const next = fakeSession("s2", s.clock);
  let join = null;
  const { one, agents, clock } = setup({ sessions: [s], roll: async (go) => { join = go; } });
  one.adopt("s1");
  s.say("a", "很久以前的事"); clock.at += 8 * 24 * 3600_000; s.say("b", "昨天的事"); clock.at += 24 * 3600_000;
  await one.tick();
  agents.set("s2", agentFor(next));
  assert.equal(await join("s2"), true);
  next.start();
  const note = JSON.stringify(one.beforeStep(next, 1, []));
  assert.match(note, /昨天的事/);
  assert.doesNotMatch(note, /很久以前/);
  let fails = 2;
  let woken = 0;
  const odd = () => setup({ sessions: [], saved: { current: "s1" }, limits: { wakeMs: 0 }, timers: { setTimeout, clearTimeout }, wake: async () => { woken += 1; if (fails-- > 0) throw new Error("read"); return agentFor(s); } }).one;
  assert.equal(await odd().ready(), "s1");
  assert.equal(woken, 3);
  fails = 99;
  assert.equal(await odd().ready(), "", "given up at last");
});

test("queue: 「继续刚才那个，…」 for one never read — its own words and what was said now both reach the model", async () => {
  const t = boxed({ real: true, prepMs: 60, ...aboutIt(() => "other"), resumeGate: async (said) => (said.includes("继续") ? 0 : null) });
  try {
    t.say("a", "写一份文档"); t.say("b", "打开音乐");
    await until(() => t.asked.length, "asked");
    t.finish(); await t.seen("a", "resumable");
    t.say("c", "继续刚才那个，标题改成周报"); await until(() => t.asked.length === 2, "a goes on");
    assert.deepEqual(t.asked, [["b"], ["a~r1"]]);
    assert.equal(t.prompts().at(-1).content[0].text, "写一份文档；继续刚才那个，标题改成周报");
  } finally { t.box.stop(); }
});

test("numbers: which thing and which sentence a request belongs to — what is put in counts for its own sentence", () => {
  const of = (id) => [idParts(id).root, idParts(id).own];
  for (const id of ["a", "a~1", "a~f", "a~r1"]) assert.deepEqual(of(id), ["a", "a"], id);
  for (const id of ["a~a~b", "a~c~b", "a~o1~b", "a~x~b"]) assert.deepEqual(of(id), ["a", "b"], id);
  assert.deepEqual(of(undefined), ["", ""]);
});

test("page: the whole sentence takes the place of its half, however it was put in; another sentence, and what was said to go on, do not", () => {
  const asks = (list) => {
    const s = fakeSession();
    s.start(); s.user("a", "写周报");
    for (const [rid, text] of list) s.user(rid, text);
    s.end();
    assert.match(briefLines(s, piecesOf(s))[0], new RegExp(`「${quickPieces("s1", s.log)[0].asks.join("；")}」`, "u"));
    return quickPieces("s1", s.log)[0].asks;
  };
  const half = (id, text) => [`a~${id}`, progressMessage(text, [])];
  assert.deepEqual(asks([half("o1~b", "写短一"), ["a~a~b", "写短一点"]]), ["写周报", "写短一点"]);
  assert.deepEqual(asks([half("o1~b", "写短一"), half("o2~b", "写短一点吧"), ["a~c~b", "写短一点吧谢谢"]]), ["写周报", "写短一点吧谢谢"]);
  assert.deepEqual(asks([half("o1~b", "写短一"), ["a~a~c", "用宋体"], ["a~a~b", "写短一点"]]), ["写周报", "用宋体", "写短一点"]);
  assert.deepEqual(asks([half("o1~b", "写短一点")]), ["写周报", "写短一点"], "said again word for word: not sent twice, the half is it");
  assert.deepEqual(asks([half("o1~b", "写短一"), ["a~a~c", "用宋体"]]), ["写周报", "写短一", "用宋体"]);
  assert.deepEqual(asks([half("o1~b", "晚上吃啥"), ["a~a~c", "用宋体"], ["a~x~b", notMineNote("晚上吃啥")]]), ["写周报", "用宋体"], "not for Qiao: gone even after something else was said");
  const s = fakeSession();
  s.start(); s.user("v", earlyMessage("打开微信给张三")); s.end("aborted", "disposed");
  s.start(); s.user("v~r1", `继续刚才那个\n${resumeOneNote(["打开微信给张三"])}`); s.end();
  assert.deepEqual(quickPieces("s1", s.log)[0].asks, ["打开微信给张三", "继续刚才那个"]);
});

test("queue: a sentence judged to be calling a halt stops the running thing, which stays on the page; only a thing taken back as a whole goes", async () => {
  let drop = false;
  const t = boxed({ real: true, ...aboutIt(() => true), dropGate: async () => drop });
  try {
    t.say("a", "给张三写周报"); await until(() => t.inTurn() === "a", "a"); await t.seen("a", "started");
    t.say("b", "加上周三的会"); await t.seen("b", "steered"); t.step();
    drop = true;
    t.say("c", "算了别写了", { said: true }); await t.seen("c", "dropped"); await until(() => t.inTurn() === null, "stopped");
    await tick(300);
    assert.deepEqual(t.saved().away, []);
    assert.deepEqual(quickPieces("s1", t.session.log).map((p) => [p.asks, p.failed]), [[["给张三写周报", "加上周三的会"], true]]);
  } finally { t.box.stop(); }
});

// ---- 说停就停、重启、撤回继续

/** 有一件暂停着、后台的连续操作还在做，说「停」；more：这句带的，drop：撤回判断多久回。 */
async function sayStop(more, { paused = true, wait = 0, verdict = "go", drop = true, running = false } = {}) {
  const bg = { on: false, stops: 0 };
  const asked = [];
  const t = boxed({
    ...aboutIt(() => "other"), hasBackground: () => bg.on, backgroundTurn: () => 1, stopBackground: () => { bg.stops += 1; bg.on = false; },
    resumeGate: async (said) => { asked.push(said); await tick(30); return null; },
    dropGate: async (said) => { if (said !== "停") return false; await tick(wait); return drop; },
    awayGate: async (said) => ({ verdict: said === "停" ? verdict : "go", choice: verdict === "go" ? TO_ME : "", confidence: 0.95, ms: 1 }),
  });
  try {
    if (paused) { t.say("a", "给张三写信"); await until(() => t.inTurn() === "a", "a"); await t.seen("a", "started"); }
    t.say("g", "玩数独"); await until(() => t.inTurn() === "g", "g"); await t.seen("g", "started");
    bg.on = true;
    t.finish("在玩了"); await t.seen("g", "done"); await t.seen("g", "background");
    if (running) { t.say("m", "打开日历"); await until(() => t.inTurn() === "m", "m"); await t.seen("m", "started"); }
    const before = t.prompts().length;
    t.say("s", "停", { said: true, ...more });
    await until(() => ["dropped", "failed", "started", "done"].some((p) => t.phases("s").includes(p)), "s", 6000);
    await tick(wait > 1200 ? wait - 1000 : 60);
    return { bg, stops: bg.stops, asked, text: t.statuses.filter((s) => s.id === "s").at(-1)?.text, sent: t.prompts().length - before, open: t.one.state.open.map((o) => o.id), phases: t.phases("a") };
  } finally { t.box.stop(); }
}

test("stop: said while only the background runs and something else is paused — the background stops, whichever way it was said; the paused one stays", async () => {
  for (const more of [{}, { talk: true }]) for (const paused of [true, false]) {
    const got = await sayStop(more, { paused });
    assert.deepEqual([got.stops, got.text, got.sent, got.asked], [1, "停下了", 0, []], JSON.stringify({ more, paused }));
    assert.deepEqual(got.open, paused ? ["a"] : [], "can still go on");
  }
  // Judged not to be the user's while listening on: a halt is a halt, as when the model itself is working.
  assert.deepEqual((({ stops, text }) => [stops, text])(await sayStop({ talk: true }, { verdict: "away" })), [1, "停下了"]);
  // Not a halt: it goes on as before.
  const no = await sayStop({}, { drop: false });
  assert.deepEqual([no.stops, no.sent, no.asked], [0, 1, ["停"]]);
});

test("stop: judged too late, or while another one runs beside the background — the background stops as well", async () => {
  const late = await sayStop({}, { wait: 1500 });
  assert.equal(late.stops, 1);
  const both = await sayStop({}, { running: true });
  assert.deepEqual([both.stops, both.text, both.sent], [1, "停下了", 0]);
});

test("stop: said in the middle of talking — what runs in the background stops with it", async () => {
  const bg = { on: false, stops: 0 };
  const t = boxed({ listen: createListening(), hasBackground: () => bg.on, stopBackground: () => { bg.stops += 1; bg.on = false; }, talkGate: async () => "stop" });
  try {
    t.say("g", "玩数独"); await until(() => t.inTurn() === "g", "g"); await t.seen("g", "started");
    bg.on = true;
    t.finish("在玩了"); await t.seen("g", "background");
    t.say("s", "停停停别玩了", { partial: true }); await tick(20); t.say("s", "停停停别玩了", { partial: true }); await t.seen("s", "dropped");
    assert.deepEqual([bg.stops, t.statuses.at(-1).text], [1, "停下了"]);
  } finally { t.box.stop(); }
});

test("restart: what was waiting to be read when it was killed is not done along with the next sentence; going on still knows it", async () => {
  const at = Date.now();
  const t = boxed({
    real: true, saved: { current: "s1", open: [{ id: "a", prompt: "a", at }] }, resumeGate: async (said) => (said.includes("继续") ? 0 : null),
    before: ({ session, waiting }) => { session.start(); session.user("a", "给张三写周报"); session.end("interrupted"); waiting("a~a~b", "加上周三的会"); },
  });
  try {
    t.say("c", "音量大一点"); await until(() => t.inTurn() === "c", "c");
    assert.deepEqual(t.asked, [["c"]]);
    assert.deepEqual([t.queued(), t.saved().gone], [[], ["a~a~b"]]);
    t.finish(); await t.seen("c", "done");
    t.say("d", "继续刚才那个"); await until(() => t.inTurn() === "a~r1", "a goes on");
    assert.match(t.prompts().at(-1).content[0].text, /给张三写周报；加上周三的会/);
  } finally { t.box.stop(); }
  // Reloaded while it was working (the turn goes on in dsh): its own words stay in the queue.
  const u = boxed({
    real: true, saved: { current: "s1", open: [{ id: "a", prompt: "a", at }] },
    before: ({ session, waiting, going }) => { session.start(); session.user("a", "给张三写周报"); going("a"); waiting("a~a~b", "加上周三的会"); },
  });
  try {
    await u.seen("a", "started"); await tick(30);
    assert.deepEqual([u.queued(), u.saved().gone ?? []], [["a~a~b"], []]);
  } finally { u.box.stop(); }
});

test("taken back: 「继续刚才那个」 — only that turn goes from the page, the thing itself stays as it was and can still go on", async () => {
  const t = boxed({ real: true, ...aboutIt(() => "other"), resumeGate: async (said) => (said.includes("继续") ? 0 : null) });
  try {
    t.say("a", "给张三写周报"); await until(() => t.inTurn() === "a", "a"); await t.seen("a", "started");
    t.say("m", "打开日历"); await until(() => t.inTurn() === "m", "m"); await t.seen("m", "started"); t.finish("开了"); await t.seen("m", "done");
    const was = quickPieces("s1", t.session.log);
    t.say("r", "继续刚才那个"); await until(() => t.inTurn() === "a~r1", "a goes on"); await t.seen("r", "started");
    t.esc("r"); await t.seen("r", "filled"); await until(() => t.inTurn() === null, "over");
    await until(() => !t.saved().away.includes("a~r1"), "put away", 6000);
    assert.deepEqual(quickPieces("s1", t.session.log), was);
    t.say("s", "继续刚才那个"); await until(() => t.inTurn() === "a~r2", "a goes on after all");
  } finally { t.box.stop(); }
});

test("half a sentence heard as 停 by mistake: it stays stopped, 「继续刚才那个」 takes it up — also what the host was doing itself, whose words are not handed over again as new", async () => {
  for (const host of [false, true]) {
    const t = boxed({ real: true, listen: createListening(), direct: { windows: async () => [], usable: () => true, arm() {}, name: "do" },
      kindGate: async (said) => ({ early: true, choice: "", place: host && said.startsWith("给张三") ? { ability: "swap", confidence: 0.95, groups: [] } : null, fast: null }),
      talkGate: async (said) => (said === "别" ? "stop" : "hold"), dropGate: async (said) => (said.includes("算了") ? "back" : false), addOnGate: async () => "fix",
      resumeGate: async (said) => (said.includes("继续") ? 0 : null) });
    const { call } = t.dsh;
    t.dsh.call = (peer, endpoint, args, signal) => {
      if (endpoint !== "commands/execute") return call(peer, endpoint, args, signal);
      t.calls.push({ endpoint });
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    };
    try {
      t.say("a", "给张三发明天开会");
      await until(() => (host ? t.of("commands/execute").length === 1 : t.inTurn() === "a"), "a");
      await t.seen("a", "started");
      for (let i = 0; i < 3; i += 1) { t.say("b", "别", { partial: true, said: true }); await tick(30); }
      await t.seen("b", "dropped"); await t.seen("a", "failed");
      t.say("b", "别的地方也加一句，算了别加了", { said: true });
      await tick(150);
      assert.deepEqual([t.statuses.filter((s) => s.id === "b").at(-1).text, t.prompts().length, t.of("commands/execute").length], ["停下了", host ? 0 : 1, host ? 1 : 0]);
      t.say("c", "继续刚才那个"); await until(() => t.inTurn() === "a~r1", "a goes on"); await t.seen("c", "started");
      assert.equal(t.prompts().at(-1).content[0].text, `继续刚才那个\n${resumeOneNote(["给张三发明天开会"])}`);
    } finally { t.box.stop(); }
  }
});

test("page: a round taken back (going on, a change of mind) goes by itself; the thing it belonged to is as it was before", () => {
  for (const id of ["a~r1", "a~c~b"]) {
    const s = fakeSession();
    s.start(); s.user("a", "给张三写周报"); s.reply("写了一半"); s.end("aborted", "user");
    const was = quickPieces("s1", s.log);
    s.start(); s.user(id, "不对，发给李四"); s.reply("接着写"); s.end("aborted", "user");
    s.append("user/message", { content: [{ type: "text", text: "不算" }], source: { kind: "qiao-desktop", quick: "away", of: id } }, { surfaceOp: "append" });
    assert.deepEqual(quickPieces("s1", s.log), was, id);
    s.start(); s.user("a~r2", "继续"); s.reply("写完了"); s.end();
    const [now, ...more] = quickPieces("s1", s.log);
    assert.deepEqual([now.asks, now.reply, now.failed, more.length], [["给张三写周报", "继续"], "写完了", false, 0]);
    // The whole thing taken back still goes as a whole.
    s.append("user/message", { content: [], source: { kind: "qiao-desktop", quick: "away", of: "a" } }, { surfaceOp: "append" });
    assert.deepEqual(quickPieces("s1", s.log), []);
  }
});

test("stopped only because half a sentence was heard as 「停」: the next one says it goes on, not that it is left", () => {
  const s = fakeSession();
  const { one } = setup({ sessions: [s] });
  one.adopt("s1");
  s.start(); s.user("d", "写周报"); s.end("aborted", "user");
  one.misheard("d");
  s.start();
  const on = one.beforeStep(s, 1, [{ source: { kind: "user", rpcId: "e" }, content: [{ type: "text", text: "给李四发你好" }] }]).content[0].text;
  assert.match(on, /「写周报」这件是宿主听错、误停的[\s\S]*接着做/);
  assert.doesNotMatch(on, /不用再做/);
});

// ---- 上一句还在判断时说「停」

/** b 要判断 slow 毫秒，中途说一句 c（half：先说到一半听成的）；a：手上正在做的。回各句的结局、交出去的。 */
async function stopWhilePending({ a = false, half = "", whole = "停", drop = (said) => /^停/.test(said), slow = 250, at = 120, next = "", act = null, more = {}, req = {}, who = "go", wait = 500, wholeAt = 60, then = 0 } = {}) {
  const t = boxed({
    listen: createListening(), talkGate: async (said) => (said === half ? "stop" : "hold"), addOnGate: async () => "fix",
    awayGate: async (said) => { if (said === "别的群也发一份") await tick(slow); return { verdict: said === whole ? who : "go", choice: TO_ME, confidence: 0.95 }; },
    dropGate: async (said, _signal, doing) => { await tick(20); return said === whole && drop(said, doing); }, ...more,
  });
  try {
    if (a) { t.say("a", "给张三发你好"); await t.seen("a", "started"); await until(() => t.inTurn() === "a", "a"); }
    t.say("b", "别的群也发一份", { talk: true, said: true });
    await tick(at);
    if (act) act(t);
    if (half) { for (let i = 0; i < 2; i += 1) { t.say("c", half, { partial: true, talk: true, said: true }); await tick(20); } await tick(wholeAt); }
    if (whole) t.say("c", whole, { talk: true, said: true, ...req });
    if (next) { await tick(10); t.say("d", next, { talk: true, said: true }); }
    await tick(wait + then);
    const ids = t.prompts().map((p) => p.requestId.split("~").at(-1));
    return { t, sent: ids, texts: t.prompts().map((p) => p.content[0].text), cancels: t.of("session/cancel").length, told: (id) => t.statuses.filter((s) => s.id === id && (s.text === "停下了" || s.error === "停下了")).length, phases: t.phases };
  } finally { t.finish(); t.box.stop(); }
}

test("停 while the sentence before is still being judged: that one is not done, what is worked on stops, 停下了 is told for the one that said it", async () => {
  for (const a of [false, true]) for (const half of ["", "停"]) for (const who of ["go", "away"]) {
    const got = await stopWhilePending({ a, half, who });
    const which = JSON.stringify({ a, half, who });
    assert.deepEqual(got.sent, a ? ["a"] : [], which);
    assert.equal(got.cancels, a ? 1 : 0, which);
    assert.equal(got.told("b"), 0, which);
    assert.equal(got.phases("b").at(-1), "dropped", which);
    assert.equal(got.told("c"), half ? 2 : 1, which); // half：说到一半一次、整句一次，一直是这样
  }
});

test("停 not judged yet, or not a stop after all: the sentence before is still done, once", async () => {
  for (const a of [false, true]) for (const [half, whole] of [["", "停一下音乐"], ["停", "停一下音乐"], ["关掉", "关掉飞书"]]) {
    const got = await stopWhilePending({ a, half, whole, drop: () => false, wait: 700 });
    const which = JSON.stringify({ a, half, whole });
    assert.deepEqual([got.sent.filter((id) => id === "b").length, got.sent.filter((id) => id === "c").length], [1, 1], which + got.sent);
    assert.equal(got.told("b"), 0, which);
    assert.equal(got.sent.indexOf("b") < got.sent.indexOf("c"), true, which);
  }
  // 整句的判断比上一句的慢：上一句等它，不先交
  const slow = await stopWhilePending({ drop: async () => { await tick(400); return true; }, wait: 800 });
  assert.deepEqual(slow.sent, []);
  // 说到一半听成停，上一句判完了整句还没来：等着；来了说不是，照交
  const late = await stopWhilePending({ half: "停", whole: "停一下音乐", wholeAt: 400, drop: () => false });
  assert.deepEqual(late.sent, ["b", "c"]);
  // 等着这一句判的时候又说了真的停：也算
  const twice = await stopWhilePending({ whole: "停一下音乐", next: "停", drop: () => false, more: { dropGate: async (said) => { await tick(said === "停" ? 300 : 200); return said === "停"; } }, wait: 900 });
  assert.equal(twice.sent.includes("b"), false);
});

test("停 while the sentence before is still being judged: what is said right after it is done", async () => {
  for (const a of [false, true]) for (const half of ["", "停"]) {
    const got = await stopWhilePending({ a, half, next: "打开日历", wait: 700 });
    assert.deepEqual(got.sent, a ? ["a", "d"] : ["d"], JSON.stringify({ a, half }));
  }
});

test("不用听了 only ends the listening: the sentence still being judged is done", async () => {
  for (const half of ["", "不用"]) {
    const got = await stopWhilePending({ half, whole: "不用听了", drop: () => "end" });
    assert.deepEqual(got.sent, ["b"], half);
    assert.equal(got.t.statuses.filter((s) => s.id === "c").at(-1).stopped, "end", half);
  }
});

test("half heard as 停, the whole is 停止听、再做一件: that answer is used, asked once — a second one that differs does not keep the microphone open", async () => {
  let asked = 0;
  const got = await stopWhilePending({ a: true, half: "停", whole: "停止听我说话，打开日历", drop: () => (asked++ ? false : "end-do"), wait: 700 });
  assert.deepEqual([got.phases("c").filter((p) => p === "talk-end").length, got.sent.filter((id) => id === "c").length, asked], [1, 1, 1]);
  assert.equal(got.t.statuses.find((s) => s.id === "c" && s.phase === "talk-end").text, "停止听我说话，打开日历");
});

test("the host would do it by itself: 停 while it is still being judged, it does nothing", async () => {
  const direct = { windows: async () => [], usable: () => true, arm() {}, name: "do" };
  const kindGate = async () => ({ early: true, choice: "", place: { ability: "swap", confidence: 0.95, groups: [] }, fast: null });
  const did = (got) => got.t.of("commands/execute").length;
  assert.equal(did(await stopWhilePending({ more: { direct, kindGate }, whole: "", wait: 400 })), 1);
  for (const half of ["", "停"]) {
    const got = await stopWhilePending({ half, more: { direct, kindGate } });
    assert.deepEqual([did(got), got.sent], [0, []], half);
  }
});

test("the stop button and Esc while it is being judged: as before", async () => {
  const button = await stopWhilePending({ whole: "", act: (t) => t.stop() });
  assert.deepEqual([button.sent, button.told("b"), button.phases("b").at(-1)], [[], 1, "failed"]);
  const esc = await stopWhilePending({ whole: "", act: (t) => t.esc("b") });
  assert.deepEqual([esc.sent, esc.phases("b").at(-1)], [[], "filled"]);
});

test("half a sentence heard as 停, its recording thrown away: the one before is let go at once, what is said next is not held up; 停下了 is not told again", async () => {
  for (const a of [false, true]) for (const gone of [{ partial: true, drop: true }, { fill: true }]) {
    const got = await stopWhilePending({ a, half: "停", whole: "", wholeAt: 0, wait: 10, act: (t) => {
      setTimeout(() => { t.say("c", undefined, gone); t.say("d", "打开日历", { talk: true, said: true }); }, 100);
    }, then: 700 });
    const which = String(a);
    assert.deepEqual(got.sent, a ? ["a", "d"] : ["d"], which);
    assert.deepEqual([got.told("c"), got.cancels, got.phases("b").at(-1)], [gone.drop ? 1 : 2, a ? 1 : 0, "dropped"], which);
  }
});

test("停 judged only after DROP_WAIT_MS: the sentence before was handed over by then, it still stops it", async () => {
  const got = await stopWhilePending({ drop: async () => { await tick(1350); return true; }, wait: 2200 });
  assert.deepEqual([got.sent, got.cancels, got.told("c")], [["b"], 1, 1]);
});

test("the stop button and Esc while it waits for what was said after it: at once", async () => {
  const slow = async () => { await tick(1000); return false; };
  for (const [half, whole] of [["", "大声一点"], ["停", ""]]) for (const how of ["stop", "esc"]) for (const a of [false, true]) {
    let at = 0;
    const took = {};
    const got = await stopWhilePending({ a, half, whole, drop: slow, wait: 1500, slow: 200, act: (t) => {
      setTimeout(() => { at = Date.now(); if (how === "stop") t.stop(); else t.esc("b"); }, 400);
      const push = t.statuses.push.bind(t.statuses);
      t.statuses.push = (s) => { if (s.id === "b") took[s.phase] ??= Date.now() - at; return push(s); };
    } });
    const which = JSON.stringify({ half, how, a, took });
    assert.ok(took[how === "stop" ? "failed" : "filled"] < 150, which);
    assert.equal(got.sent.includes("b"), false, which);
  }
});
