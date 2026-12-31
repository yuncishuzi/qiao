import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { createWatchCenter, watchRoute } from "../../internal/app/plugins/dsh-qiao-desktop/lib/watch-center.js";
import { createEventCenter } from "../../internal/app/plugins/dsh-qiao-desktop/lib/event-center.js";

async function setup(t, options) {
  const hub = createWatchCenter(options);
  t.after(() => hub.close());
  const view = (sessionId = "one") => hub.control({ op: "view", sessionId });
  async function start({ sessionId = "one", area = "10,20,30,40", notice, ...options } = {}) {
    const ac = new AbortController();
    const sub = await hub.open({ sessionId, area, notice, expires: Date.now() + 60000, signal: ac.signal,
      stop: () => ac.abort(), ...options });
    sub.begin("test-only");
    sub.health("listening", { lastSeenAt: Date.now(), at: Date.now() });
    const { id } = (await view(sessionId)).at(-1);
    const current = async () => (await view(sessionId)).find(row => row.id === id);
    const change = (sequence, getText) => sub.capture({ kind: "change", sequence, at: Date.now(), getText });
    const control = (op, extra) => hub.control({ sessionId, op, id, ...extra });
    return { sub, ac, current, id, change, control };
  }
  return { hub, view, start };
}

async function waitFor(get) {
  for (let i = 0; i < 200; i++) {
    const result = await get();
    if (result) return result;
    await delay(5);
  }
  assert.fail("timed out waiting for state");
}
test("continuous subscriptions collect while busy, notify with counts only and scope emergency stop", async t => {
  const { start, hub } = await setup(t);
  let busy = true, reads = 0;
  const notices = [];
  const a = await start({ notice: { idle: () => !busy, send: text => { notices.push(text); return true; } } });
  const b = await start(), c = await start({ sessionId: "two" });
  for (let i = 1; i <= 20; i++) assert.equal(await a.change(i, () => ++reads), true);
  assert.equal((await a.current()).count, 20);
  assert.equal(notices.length, 0);
  busy = false;
  a.sub.health("listening", { lastSeenAt: Date.now(), at: Date.now() });
  assert.equal(notices.length, 1);
  assert.match(notices[0], /20 次/);
  assert.doesNotMatch(notices[0], /test-only/);
  assert.equal(reads, 0);
  await assert.rejects(hub.control({ op: "stop", sessionId: "two", id: a.id }));
  await a.control("stopAll");
  assert.ok(a.ac.signal.aborted && b.ac.signal.aborted && !c.ac.signal.aborted);
  assert.equal(await a.change(21), false);
  assert.equal(await c.change(1), true);
  await a.control("dismiss");
  assert.equal(await a.current(), undefined);
});

test("restart is read-only: an ended run keeps its counts, and nothing that was on screen is on disk", async t => {
  const dir = await mkdtemp(join(tmpdir(), "watch-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "events.json");
  const { hub, start } = await setup(t, { file });
  const a = await start({ persistent: true });
  await a.change(1, () => assert.fail("the words on screen are never read"));
  await a.change(2);
  await a.sub.capture({ kind: "gap", sequence: 3, at: Date.now(), gapSince: 111 });
  assert.equal((await a.current()).gapSince, 111);
  await hub.close();
  assert.doesNotMatch(await readFile(file, "utf8"), /test-only|"one"/);
  const next = await setup(t, { file });
  const [row] = await next.view();
  // 结束了的运行只留统计：明细删了，次数还在。
  assert.equal(row.count, 0);
  assert.equal(row.changes, 2);
  await next.hub.control({ op: "dismiss", sessionId: "one", id: row.id });
  assert.equal((await next.view()).length, 0);
});

test("only looking, stopping and clearing: drafts, approvals and taking over are refused", async t => {
  const { start } = await setup(t);
  const a = await start();
  await a.change(1);
  for (const op of ["draft", "monitor", "takeover", "resume", "approve", "reject", "dismiss"]) await assert.rejects(a.control(op), op);
  assert.equal((await a.current()).status, "listening");
  assert.equal(await a.change(2), true);
});

test("watch route rejects cross-site and unmarked requests and never accepts a send op", async t => {
  const { hub, start } = await setup(t);
  const a = await start();
  const route = watchRoute(hub);
  assert.equal(route.path, "/api/qiao-watch");
  const post = async (headers = {}, op = "view", host = "localhost") => {
    const response = await route.fetch(new Request("http://" + host + route.path, { method: "POST",
      headers: { "content-type": "application/json", "x-qiao-watch": "1", ...headers },
      body: JSON.stringify({ op, id: a.id, sessionId: "one" }) }));
    return (await response.json()).ok;
  };
  assert.ok(await post());
  assert.equal(await post({ "sec-fetch-site": "cross-site" }), false);
  assert.equal(await post({ "x-qiao-watch": "" }), false);
  // Host 不再自己查（dsh 会改写成 dsh.internal），靠 dsh 自己的 Host、Origin 和鉴权。
  assert.equal(await post({}, "view", "dsh.internal"), true);
  assert.equal(await post({}, "send"), false);
});

test("a run keeps watching past 4096 events: old details roll off per run and ended runs keep only stats", async () => {
  const center = await createEventCenter({ watchHistory: true });
  const scope = { workspace: "w", source: "long", account: "unverified", object: "area" };
  await center.markSource(scope, { status: "listening", record: "started", mode: "continuous" });
  for (let i = 1; i <= 4300; i++) {
    const result = await center.ingest({ ...scope, id: String(i), kind: "change", sequence: i });
    assert.equal(result.inserted, true, "event " + i);
  }
  const summary = center.summary(scope);
  assert.ok(summary.count <= 512, "per-run details are capped");
  assert.ok(summary.task.count <= 64, "a task carries only recent events");
  assert.equal(summary.run.changes, 4300);
  // 另一个监听照样能开始。
  const other = { ...scope, source: "next" };
  assert.equal((await center.ingest({ ...other, id: "1", kind: "change", sequence: 1 })).inserted, true);
  // 结束了：明细和待处理对象里的事件删掉，统计留着。
  await center.markSource(scope, { status: "stopped", record: "stopped" });
  const ended = center.summary(scope);
  assert.equal(ended.count, 0);
  assert.equal(ended.task.count, 0);
  assert.equal(ended.run.changes, 4300);
  assert.equal(center.summary(other).count, 1);
  await center.close();
});

test("writes coalesce: a burst of changes is written in a few batches, not once per change", async t => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const fs = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "watch-batch-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let writes = 0;
  const center = await createEventCenter({ file: join(dir, "events.json"), watchHistory: true,
    fs: { ...fs, async rename(...args) { writes++; return fs.rename(...args); } } });
  const scope = { workspace: "w", source: "burst", account: "unverified", object: "area" };
  await Promise.all(Array.from({ length: 50 }, (_, i) => center.ingest({ ...scope, id: String(i), kind: "change", sequence: i })));
  assert.ok(writes <= 3, "50 changes, " + writes + " writes");
  await center.close();
  const loaded = await createEventCenter({ file: join(dir, "events.json"), watchHistory: true });
  assert.equal(loaded.summary(scope).count, 50);
  await loaded.close();
});

// 12-20 第四轮复审：对齐漏掉新内容的几种情况。
// 12-20 第四轮复审：用户处理旧草稿时，新一轮起草已经发出去的那部分内容不能消掉（按每次起草的版本号）。
// 12-20 第四轮复审：接管期间不读屏；恢复时读一下当前这一屏只记下来，接管期间的内容不再起草。
test("activity: what one Bot's sessions are watching, plus what the host says it is doing", async t => {
  const asked = [];
  const { start, hub } = await setup(t, { doing: ids => { asked.push(ids); return { operating: [{ app: "飞书" }], background: [] }; } });
  const mine = await start({ sessionId: "bot-s2" });
  await start({ sessionId: "other" });
  const value = await hub.control({ op: "activity", sessionIds: ["bot-s2", "bot-s1"] });
  assert.deepEqual(value.watching.map(row => row.id), [mine.id]);
  assert.equal(value.watching[0].label, "test-only");
  assert.deepEqual(value.operating, [{ app: "飞书" }]);
  assert.deepEqual(asked, [["bot-s2", "bot-s1"]]);
  // Ended watches are not "doing" anything.
  mine.ac.abort();
  mine.sub.stop?.();
  await hub.control({ sessionId: "bot-s2", op: "stop", id: mine.id }).catch(() => {});
  await waitFor(async () => (await hub.control({ op: "activity", sessionIds: ["bot-s2"] })).watching.length === 0);
  await assert.rejects(hub.control({ op: "activity", sessionIds: "bot-s2" }));
  await assert.rejects(hub.control({ op: "activity", sessionIds: Array.from({ length: 51 }, (_, i) => `s${i}`) }));
  // A broken host hook still answers the watches.
  const broken = await setup(t, { doing: () => { throw new Error("x"); } });
  assert.deepEqual((await broken.hub.control({ op: "activity", sessionIds: ["x"] })).operating, []);
});
