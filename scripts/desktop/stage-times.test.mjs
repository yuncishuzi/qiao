// 快捷输入的分段耗时（lib/stage-times.js）和统计脚本（scripts/desktop/stage-times.mjs）。
//   cd /Volumes/Work/<仓库> && vendor/dsh/node --test scripts/desktop/stage-times.test.mjs
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { createStageTimes, stageFileWriter, STAGE_FILE } = await import(join(PLUGIN, "lib/stage-times.js"));
const { watchDecisions, createDecider, withTurn } = await import(join(PLUGIN, "lib/decide.js"));
const { appCode } = await import(join(PLUGIN, "lib/stage-apps.js"));
const { quantile, summarize, report, readRows, filesOf, defaultDirs } = await import(join(ROOT, "scripts/desktop/stage-times.mjs"));

function clocked(privateFor = () => false) {
  let t = 1000;
  const rows = [];
  const s = createStageTimes({ write: (r) => rows.push(r), privateFor, now: () => t, rowId: () => "r1" });
  return { s, rows, at: (v) => { t = v; } };
}

test("stage times: the four spans, wait and total from one sentence's moments", () => {
  const { s, rows, at } = clocked();
  s.said("a", 1000);
  at(1400); s.handed("a");
  at(1700); s.routed("a", "L3", "s1");
  at(3500); s.mark("a", "action");
  s.mark("a", "action", 9999); // 只记第一次
  at(6000); s.end("a", "done");
  assert.deepEqual(rows, [{ v: 2, id: "r1", at: 6000, layer: "L3", end: "done", ms: { hand: 400, route: 300, step: 1800, done: 2500 }, wait: 2500, total: 5000,
    t: { said: 0, handed: 400, routed: 700, step: 2500, done: 5000 } }]);
});

test("stage times: a host try that falls to the model keeps the first route time and says where it came from", () => {
  const { s, rows } = clocked();
  s.said("a", 0); s.handed("a", 100); s.routed("a", "L0", "s1", 200); s.step("a", 210);
  s.routed("a", "L3", "s1", 900);
  s.end("a", "done", 3000);
  assert.equal(rows[0].layer, "L3");
  assert.equal(rows[0].via, "L0");
  assert.equal(rows[0].ms.route, 100);
  assert.equal(rows[0].ms.step, 10);
});

test("stage times: started while still talking — hand and route are not counted, the wait is 0 when the first step came before the end of the sentence", () => {
  const { s, rows } = clocked();
  s.routed("a", "L3", "s1", 500); s.step("a", 900);
  s.said("a", 1200); s.handed("a", 1300);
  s.end("a", "done", 4000);
  assert.equal(rows[0].early, true);
  assert.equal(rows[0].ms.hand, null);
  assert.equal(rows[0].ms.route, null);
  assert.equal(rows[0].wait, 0);
  assert.equal(rows[0].total, 2800);
});

test("stage times: half sentences that were dropped, incognito, and unknown privacy write nothing; steers and sentences not handed over do", () => {
  const throws = () => { throw new Error("x"); };
  for (const [privateFor, steps] of [
    [() => false, (s) => { s.asr("a", { first: 1 }); s.end("a", "dropped", 5); }],
    [(sid) => sid === "", (s) => { s.said("a", 0); s.end("a", "failed", 5); }],
    [() => true, (s) => { s.routed("a", "L0", "s1", 1); s.end("a", "done", 5); }],
    [() => undefined, (s) => { s.routed("a", "L0", "s1", 1); s.end("a", "done", 5); }],
    [throws, (s) => { s.routed("a", "L0", "s1", 1); s.end("a", "done", 5); }],
  ]) {
    const { s, rows } = clocked(privateFor);
    steps(s);
    assert.deepEqual(rows, []);
  }
  // 会话号后补（L3 发话之后才知道）
  const { s, rows } = clocked();
  s.routed("a", "L3", "", 1); s.session("a", "s2"); s.end("a", "done", 5);
  assert.equal(rows.length, 1);
  const c = clocked();
  c.s.said("a", 0); c.s.handed("a", 1); c.s.end("a", "steered", 5);
  c.s.said("b", 0); c.s.end("b", "failed", 5, "没听清，再说一次");
  c.s.said("d", 0); c.s.because("d", "not_for_qiao"); c.s.end("d", "dropped", 5);
  assert.deepEqual(c.rows.map((x) => [x.layer, x.end, x.why]), [[undefined, "steered", undefined], [undefined, "failed", "unheard"], [undefined, "dropped", "not_for_qiao"]]);
  // 不认得的层不记
  const b = clocked();
  b.s.routed("a", "L2", "s1", 1); b.s.end("a", "done", 5);
  assert.deepEqual(b.rows, []);
});

test("stage times: the file writer appends one JSON line each and moves a big file aside once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "stage-"));
  try {
    const file = join(dir, "sub", STAGE_FILE);
    const write = stageFileWriter(file, { maxBytes: 60 });
    await write({ layer: "L0", ms: { hand: 1 } });
    await write({ layer: "L1", ms: { hand: 2 } });
    await write({ layer: "L3", ms: { hand: 3 } });
    const now = (await readFile(file, "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    const old = (await readFile(join(dir, "sub", "stage-times.1.jsonl"), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual([...old, ...now].map((r) => r.layer), ["L0", "L1", "L3"]);
    assert.ok(now.length >= 1 && old.length >= 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("stats script: p50 / p90 per span, all and per layer; bad lines skipped", async () => {
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([5, 1, 3], 0.5), 3);
  assert.equal(quantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9);
  const dir = await mkdtemp(join(tmpdir(), "stage-"));
  try {
    const lines = [];
    for (let i = 1; i <= 10; i += 1) lines.push(JSON.stringify({ at: i, layer: i <= 4 ? "L0" : "L3", end: "done", ms: { hand: i * 100, route: 50, step: i <= 4 ? 10 : 2000 + i, done: 300 }, wait: 1000 + i, total: 2000 }));
    lines.push("not json", JSON.stringify({ nope: 1 }));
    await writeFile(join(dir, STAGE_FILE), lines.join("\n"));
    const files = filesOf([dir]);
    assert.deepEqual(files, [join(dir, STAGE_FILE)]);
    const rows = readRows(files);
    assert.equal(rows.length, 10);
    const s = summarize(rows);
    assert.deepEqual(s.hand, { n: 10, p50: 500, p90: 900 });
    assert.equal(summarize(rows.filter((r) => r.layer === "L0")).step.p90, 10);
    const text = report(rows);
    assert.match(text, /全部：10 句/);
    assert.match(text, /L0：4 句/);
    assert.match(text, /L3：6 句/);
    assert.match(text, /说完 → 交出.*p50 +500 ms.*p90 +900 ms/);
    assert.doesNotMatch(text, /L1：/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  assert.ok(defaultDirs({ DSH_HOME: "/x/h" }, "/nowhere").includes(join("/x/h", "qiao-desktop")));
});

test("stage times: a failed rename still appends the line (and tries again next time); a failed mkdir is tried again", async () => {
  const lines = [];
  let renames = 0;
  let mkdirs = 0;
  const fs = {
    mkdir: async () => { mkdirs += 1; if (mkdirs === 1) throw new Error("EACCES"); },
    stat: async () => ({ size: 10_000 }),
    rename: async () => { renames += 1; throw new Error("EBUSY"); },
    appendFile: async (_f, line) => { lines.push(line); },
  };
  const write = stageFileWriter("/x/qiao-desktop/stage-times.jsonl", { maxBytes: 100, fs });
  await write({ n: 1 }); // mkdir 没成：这一行丢了
  await write({ n: 2 });
  await write({ n: 3 });
  assert.equal(mkdirs, 2, "mkdir tried again, then remembered");
  assert.equal(renames, 2, "rename tried for each line");
  assert.deepEqual(lines.map((l) => JSON.parse(l).n), [2, 3]);
});

test("stats script: finds logs under accounts/<account>/<org>/qiao-desktop too", async () => {
  const { mkdir } = await import("node:fs/promises");
  const home = await mkdtemp(join(tmpdir(), "stage-home-"));
  try {
    const base = join(home, "Library", "Application Support", "Qiao");
    await mkdir(join(base, "accounts", "acc1", "org1", "qiao-desktop"), { recursive: true });
    await mkdir(join(base, "workspaces", "org2", "qiao-desktop"), { recursive: true });
    const dirs = defaultDirs({}, home);
    assert.ok(dirs.includes(join(base, "accounts", "acc1", "org1", "qiao-desktop")), dirs.join("\n"));
    assert.ok(dirs.includes(join(base, "workspaces", "org2", "qiao-desktop")));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("stage times: the whole line from speaking to done — hearing, decisions, model steps, tool calls, planner rounds — numbers and codes only", async () => {
  const { s, rows, at } = clocked();
  // 识别：连续听几分钟前就开始了，开头按开口算
  s.asr("a.1", { listen: -90_000, speech: 1000, first: 1400, words: 2300, quiet: 2400, final: 2900, src: "stream", via: "kb", conn: 350, key: 120, updates: 6, named: true, secret: "张三" });
  s.input("a.1", { from: "talk", chars: 11 });
  s.said("a.1", 2910); s.handed("a.1", 2950);
  s.routed("a.1", "L0", "s1", 3000); s.step("a.1", 3010);
  s.desktop("s1", { callId: "h", args: { op: "act", app: "微信", commands: ["open 微信", { verb: "click", target: "张三" }, "张三"] }, started: 3020, ended: 3400, app: "com.tencent.xinWeChat",
    result: { ok: false, lines: ["✗ 没找到 张三"], stats: { reads: 2, readMs: 210.4, actions: 1, actMs: 90, typed: ["你好"] } } });
  s.tried("a.1", "L0", 400, "没做成");
  s.routed("a.1", "L3", "s1", 3500);
  s.event("s1", { type: "step/start", time: 3600, data: { turn: 1, step: 1 } });
  s.event("s1", { type: "assistant/message", time: 5000, data: { message: { source: { model: "qwen3.6-flash" }, content: [{ type: "text", text: "我来打开微信" }, { type: "tool-call" }] }, usage: { inputTokens: 1200, cacheReadTokens: 48000, outputTokens: 80 }, stream: [{ time: 4100 }] } });
  s.event("s1", { type: "tool/call", time: 5010, data: { callId: "c1", name: "desktop", arguments: "{\"app\":\"微信\"}" } });
  s.planned("s1", { at: 5100, first: 300, ms: 700, model: "qwen3.6-flash", effort: "minimal", image: true, thought: 0 });
  s.desktop("s1", { callId: "c1", args: { op: "task", goal: "发给张三" }, started: 5020, ended: 6900, app: "com.acme.internal", result: { ok: true, stats: { reads: 3, readMs: 400, plans: 1 } } });
  s.event("s1", { type: "tool/result", time: 6910, data: { message: { toolCallId: "c1", isError: false, content: [{ type: "text", text: "✓ 张三" }] } } });
  at(7000); s.end("a.1", "done");
  const [row] = rows;
  assert.deepEqual(row.t, { listen: -91_000, speech: 0, first: 400, words: 1300, quiet: 1400, final: 1900, said: 1910, handed: 1950, routed: 2000, step: 2010, done: 6000 });
  assert.deepEqual(row.asr, { key: 120, conn: 350, updates: 6, src: "stream", via: "kb", named: true });
  assert.deepEqual(row.tries, [{ layer: "L0", ms: 400, why: "failed" }]);
  assert.deepEqual(row.steps, [{ t: 2600, first: 500, ms: 1400, model: "qwen3.6-flash", in: 1200, cached: 48000, out: 80, calls: 1 }]);
  assert.deepEqual(row.plans, [{ t: 4100, first: 300, ms: 700, model: "qwen3.6-flash", effort: "minimal", img: true, think: 0 }]);
  assert.deepEqual(row.calls.map((c) => [c.t, c.ms, c.tool, c.op, c.ok, c.readMs, c.app]), [[2020, 380, "desktop", "act", false, 210, "wechat"], [4010, 1880, "desktop", "task", true, 400, "other"]]);
  assert.deepEqual(row.calls[0].verbs, ["open", "click"]);
  assert.deepEqual(row.apps, ["wechat", "other"]);
  assert.deepEqual([row.from, row.chars, row.via], ["talk", 11, "L0"]);
  assert.doesNotMatch(JSON.stringify(row), /[\u4e00-\u9fff]|acme|s1|c1/u, "no words, no app names, no ids");
});

test("stage times: the model's first step may arrive before the session id is known; another session's events are not counted", () => {
  const { s, rows } = clocked();
  s.said("a", 0); s.routed("a", "L3", "", 100);
  s.event("s2", { type: "step/start", time: 50, data: {} }); // 上一轮留下的
  s.event("s2", { type: "step/start", time: 150, data: {} });
  s.event("s9", { type: "step/start", time: 160, data: {} });
  s.session("a", "s2");
  s.event("s2", { type: "step/start", time: 300, data: {} });
  s.end("a", "done", 500);
  assert.deepEqual(rows[0].steps.map((x) => x.t), [150, 300]);
});

test("stage times: a broken call never throws into the caller", () => {
  const s = createStageTimes({ write: () => { throw new Error("disk"); }, privateFor: () => false, now: () => 1 });
  s.said("a"); s.routed("a", "L3", "s1");
  s.event("s1", { type: "assistant/message", data: { message: { content: 3 } } });
  s.event("s1", null); s.desktop("s1", { args: "x", result: 3 }); s.decided(null); s.asr("a", null); s.input("a", null); s.planned("s1", null); s.mark(null, "app"); s.app("a", {}); s.tried("a", "L0", NaN, null);
  s.end("a", "done", undefined, { odd: 1 });
});

test("stage times: lists are capped and the rest counted; why it fell back to local hearing never carries the error text", () => {
  const { s, rows } = clocked();
  s.said("a", 0); s.routed("a", "L3", "s1", 1);
  for (let i = 0; i < 70; i++) s.event("s1", { type: "tool/call", time: 10 + i, data: { callId: `c${i}`, name: "bash" } });
  s.asr("a", { src: "none", why: "connect: https://user:key@host/张三", cloudWhy: "http-429" });
  s.end("a", "done", 500);
  assert.equal(rows[0].calls.length, 60);
  assert.deepEqual(rows[0].more, { calls: 10 });
  assert.deepEqual(rows[0].asr, { src: "none", why: "connect", cloudWhy: "http_429" });
  assert.equal(appCode("C:\\Program Files\\Tencent\\WeChat.exe"), "wechat");
});

test("stage times: each decision asked while a sentence is handled is timed under it — asked outside, not", async () => {
  const { s, rows } = clocked();
  const off = watchDecisions((d) => s.decided(d));
  try {
    const answers = { talk: { choice: "x", confidence: 1 } };
    const ask = createDecider({ key: async () => "dev", env: {}, fetch: async () => ({ ok: true, status: 200, json: async () => ({ answers }) }), kbState: new Map() });
    const bad = createDecider({ key: async () => "dev", env: {}, fetch: async () => ({ ok: false, status: 500 }), kbState: new Map() });
    s.said("t.1", 0);
    await withTurn("t.1", () => ask({ said: "打开微信" }, { talk: {}, mine: {}, 选哪个: {} }));
    await withTurn("t.1", () => bad({}, { how: {} }, undefined, { image: { data_base64: "x" } }));
    await ask({}, { talk: {} });
  } finally { off(); }
  s.routed("t.1", "L3", "s1", 5); s.end("t.1", "done", 9);
  assert.deepEqual(rows[0].dm.map((d) => [d.end, d.via, d.q, d.img]), [["ok", "direct", ["talk", "mine", "other"], undefined], ["http", "direct", ["how"], true]]);
});

test("stats script: spans from speaking come from the moments, lines without them are skipped", () => {
  const got = summarize([{ ms: {}, t: { speech: 0, first: 400, quiet: 1400, final: 1900, step: 2950, done: 4950 } }, { ms: {} }]);
  assert.deepEqual(["hear", "cut", "act", "whole"].map((k) => [got[k].n, got[k].p50]), [[1, 400], [1, 500], [1, 1550], [1, 3550]]);
});
