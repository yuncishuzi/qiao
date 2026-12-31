import { createHash } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createWatchCenter } from "../../internal/app/plugins/dsh-qiao-desktop/lib/watch-center.js";
import { createEventCenter } from "../../internal/app/plugins/dsh-qiao-desktop/lib/event-center.js";

async function until(read, has) {
  for (let i = 0; i < 200; i++) {
    const value = await read();
    if (has(value)) return value;
    await delay(5);
  }
  assert.fail("Expected watch state to appear");
}

function setup(file) {
  const hub = createWatchCenter({ file });
  const view = sessionId => hub.control({ op: "view", sessionId });
  const kept = async () => JSON.parse(await readFile(file, "utf8")).watchRecords.map(record => record.kind);
  async function start(sessionId, { isPrivate, expires = Date.now() + 30 * 60_000, ...more } = {}) {
    const ac = new AbortController();
    const sub = await hub.open({ sessionId, persistent: true, isPrivate, expires,
      signal: ac.signal, stop: () => ac.abort(), area: "10,20,30,40", ...more });
    sub.begin("secret-window-title");
    sub.health("listening", { at: Date.now() });
    const [row] = await view(sessionId);
    return {
      sub, id: row.id, signal: ac.signal,
      change(sequence) { return sub.capture({ kind: "change", sequence, at: Date.now(), getText: () => "请确认业务。第 " + sequence + " 条" }); },
      gap(sequence) { return sub.capture({ kind: "gap", sequence, at: Date.now() }); },
    };
  }
  return { hub, view, kept, start };
}
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), "watch-ledger-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "events.json");
}

test("what is kept has no titles, words or session ids; only the session's own page can stop and clear it", async t => {
  const file = await folder(t);
  const { hub, view, start } = setup(file);
  t.after(() => hub.close());
  const a = await start("private-session-identifier", { goal: "secret instruction" });
  const b = await start("unrelated");
  await a.gap(1);
  await a.change(2);
  assert.ok((await view("private-session-identifier"))[0].gapSince);
  await assert.rejects(hub.control({ op: "stop", sessionId: "unrelated", id: a.id }));
  await hub.control({ op: "stop", sessionId: "private-session-identifier", id: a.id });
  assert.ok(a.signal.aborted);
  assert.equal(b.signal.aborted, false);
  await hub.close();
  assert.doesNotMatch(await readFile(file, "utf8"), /确认业务|secret-window-title|secret instruction|private-session-identifier/);
});

test("the ops of the page that is gone are refused", async t => {
  const { hub, start } = setup();
  t.after(() => hub.close());
  const a = await start("s");
  for (const body of [{ op: "center" }, { op: "attentionCount" }, { op: "timeline", id: a.id }, { op: "manage", action: "stopAll" }, { op: "manage", action: "stop", id: a.id }])
    await assert.rejects(hub.control(body), JSON.stringify(body));
  assert.equal(a.signal.aborted, false);
});

test("a session turned private stops its watch and leaves nothing on disk", async t => {
  const file = await folder(t);
  const { hub, view, start } = setup(file);
  t.after(() => hub.close());
  let nowPrivate = false;
  const turning = await start("turning", { isPrivate: () => nowPrivate });
  const always = await start("always", { isPrivate: () => true });
  await turning.gap(1);
  await always.gap(1);
  nowPrivate = true;
  await view("turning");
  assert.ok(turning.signal.aborted);
  await hub.close();
  const text = await readFile(file, "utf8");
  for (const { id } of [turning, always]) assert.equal(text.includes(id), false);
});

test("a watch still running when Qiao quit unexpectedly comes back as interrupted, once, and is not revived", async t => {
  const file = await folder(t);
  const workspace = createHash("sha256").update("s1").digest("hex");
  await writeFile(file, JSON.stringify({
    version: 1, stopped: false, events: {}, tasks: {}, operations: {}, paused: {},
    sources: { [JSON.stringify([workspace, "legacy", "unverified"])]: { source: "legacy", account: "unverified", workspace, status: "listening" } },
  }));
  for (let i = 0; i < 2; i++) {
    const { hub, view, kept } = setup(file);
    const [row] = await view("s1");
    assert.deepEqual([row.id, row.status, row.expires], ["legacy", "interrupted", 0]);
    await hub.close();
    assert.deepEqual(await kept(), ["interrupted"]);
  }
});

test("an expired watch is distinct from a voluntary stop", async t => {
  const file = await folder(t);
  const { hub, kept, start } = setup(file);
  t.after(() => hub.close());
  const mockTime = Date.now();
  t.mock.method(Date, "now", () => mockTime);
  const active = await start("limited", { expires: mockTime + 60_000 });
  t.mock.method(Date, "now", () => mockTime + 60_001);
  active.sub.finish();
  await hub.close();
  const kinds = await kept();
  assert.ok(kinds.includes("expired"), kinds.join());
  assert.ok(!kinds.includes("stopped"), kinds.join());
});

test("a watch counts each change and one grouped notification, and the counts survive a restart", async t => {
  const file = await folder(t);
  const { hub, view, start } = setup(file);
  t.after(() => hub.close());
  let busy = true;
  const a = await start("busy", { mode: "each", notice: { idle: () => !busy, send: () => true } });
  for (let sequence = 1; sequence <= 3; sequence++) await a.change(sequence);
  assert.equal((await view("busy"))[0].notices, 0);
  busy = false;
  a.sub.health("listening", { at: Date.now() });
  const [row] = await until(() => view("busy"), rows => rows[0].notices === 1);
  assert.deepEqual([row.changes, row.notices], [3, 1]);
  await hub.close();
  const next = setup(file);
  t.after(() => next.hub.close());
  const [restored] = await next.view("busy");
  assert.deepEqual([restored.changes, restored.notices, restored.mode, restored.startedAt], [3, 1, "each", row.startedAt]);
  assert.ok(restored.endedAt >= restored.startedAt);
});

test("failed work and expired drafts are distinguishable from approval and get one record each", async t => {
  let now = 12345;
  const center = await createEventCenter({ now: () => now, watchHistory: true,
    process: ({ scope }) => scope.source === "failing" ? null : { action: "draft", text: "Draft" } });
  t.after(() => center.close());
  const draft = { workspace: "work", source: "draft", account: "unverified", object: "area" };
  const failing = { ...draft, source: "failing" };
  await center.ingest({ ...draft, id: "1", kind: "change" });
  await center.ingest({ ...failing, id: "2", kind: "change" });
  await until(() => center.watchAlert(draft), alert => alert?.kind === "draft");
  const failed = await until(() => center.watchAlert(failing), alert => alert?.kind === "failed");
  now += 16 * 60_000;
  await center.expireWatchDrafts();
  await center.expireWatchDrafts();
  const expired = center.watchAlert(draft);
  assert.equal(expired.kind, "draft-expired");
  assert.ok(!center.trusted.review(expired.taskId));
  assert.equal(await center.trusted.resolveWatchAlert(draft, expired.id), true);
  assert.equal(await center.trusted.resolveWatchAlert(failing, failed.id), true);
  assert.equal(center.watchAlert(draft), null);
  assert.equal(center.watchAlert(failing), null);
  assert.deepEqual(center.watchRecords().map(record => record.kind), ["failed", "draft-expired"]);
});

test("checking expiration never writes the store while no draft changes", async t => {
  const dir = await mkdtemp(join(tmpdir(), "watch-ledger-clock-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "events.json");
  let now = 1000, writes = 0;
  const center = await createEventCenter({ file, now: () => now, watchHistory: true,
    fs: { ...fs, async rename(...args) { writes++; return fs.rename(...args); } },
    process: () => ({ action: "draft", text: "Draft" }) });
  t.after(() => center.close());
  const scope = { workspace: "work", source: "draft", account: "unverified", object: "area" };
  await center.ingest({ ...scope, id: "1", kind: "change" });
  await until(() => center.watchAlert(scope), alert => alert?.kind === "draft");
  await center.flush();
  const committed = writes;
  await center.expireWatchDrafts();
  await center.expireWatchDrafts();
  assert.equal(writes, committed);
  now += 16 * 60_000;
  await center.expireWatchDrafts();
  await center.expireWatchDrafts();
  assert.equal(writes, committed + 1);
});

test("an expired draft is not handled: what it answered stays with the next draft", async t => {
  let now = 12345;
  const center = await createEventCenter({ now: () => now, watchHistory: true, process: () => ({ action: "draft", text: "Draft" }) });
  t.after(() => center.close());
  const scope = { workspace: "work", source: "draft", account: "unverified", object: "area" };
  await center.ingest({ ...scope, id: "1", kind: "change" });
  await until(() => center.watchAlert(scope), alert => alert?.kind === "draft");
  now += 16 * 60_000;
  await center.expireWatchDrafts();
  await center.ingest({ ...scope, id: "2", kind: "change" });
  assert.equal(center.summary(scope).task.count, 2);
});
