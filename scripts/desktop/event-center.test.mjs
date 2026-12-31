import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createEventCenter } from "../../internal/app/plugins/dsh-qiao-desktop/lib/event-center.js";

const scope = (source = "app", object = "contact") => ({ workspace: "workspace", source, account: "account", object });
const event = (id, options = {}) => ({ ...scope(), id, content: "original private item", ...options });
const eventually = async (fn) => {
  for (let i = 0; i < 100; i++) {
    const found = fn();
    if (found) return found;
    await sleep(5);
  }
  assert.fail("expected state did not settle");
};
function gate() {
  let release;
  const until = new Promise(resolve => { release = resolve; });
  return { until, release };
}

test("twenty events during a busy interval remain individually recorded and deduplicated across restart", async t => {
  const folder = await mkdtemp(join(tmpdir(), "qiao-events-"));
  t.after(() => rm(folder, { recursive: true }));
  const file = join(folder, "events.json");
  let now = 0;
  const wait = gate();
  const seen = [];
  const center = await createEventCenter({ file, now: () => now, process: async (task, signal) => {
    seen.push([task, signal]);
    await wait.until;
    return { action: "draft", text: "private draft" };
  } });
  for (let i = 0; i < 20; i++) {
    now = i * 8000;
    assert.equal((await center.ingest(event("event-" + i, { sequence: i }))).inserted, true);
    if (i === 0) await eventually(() => seen.length === 1);
  }
  assert.equal(center.snapshot().events.length, 20);
  assert.equal(center.progress(scope()).sequence, 19);
  now = 157_000;
  for (let i = 0; i < 20; i++) assert.equal((await center.ingest(event("event-" + i))).inserted, false);
  assert.equal(center.snapshot().events.length, 20);
  assert.equal(seen[0][1].aborted, true);
  wait.release();
  await eventually(() => center.snapshot().tasks[0]?.status === "draft");
  assert.doesNotMatch(await readFile(file, "utf8"), /original private item|private draft/);
  await center.close();
  const loaded = await createEventCenter({ file });
  assert.equal(loaded.snapshot().tasks[0].status, "needsResync");
  assert.equal(loaded.snapshot().events.length, 20);
  assert.equal(loaded.snapshot().sources[0].needsResync, true);
  assert.equal(loaded.snapshot().tasks[0].text, undefined);
  assert.equal((await loaded.ingest(event("event-0"))).inserted, false);
  await loaded.close();
});

test("different apps share the worker pool fairly and only one worker handles an object", async () => {
  const held = new Map(), order = [];
  let active = 0, peak = 0;
  const center = await createEventCenter({ concurrency: 2, process: async ({ scope }, signal) => {
    const key = scope.source + ":" + scope.object;
    assert(!held.has(key));
    active++;
    peak = Math.max(peak, active);
    order.push(key);
    const wait = gate();
    held.set(key, wait);
    await wait.until;
    held.delete(key);
    active--;
    return { action: "draft", text: signal.aborted ? "stale" : "fresh" };
  } });
  await center.ingest(event("a1", scope("a", "1")));
  await center.ingest(event("a1b", scope("a", "1")));
  await center.ingest(event("a2", scope("a", "2")));
  await center.ingest(event("a3", scope("a", "3")));
  await center.ingest(event("b1", scope("b", "1")));
  await center.ingest(event("c1", scope("c", "1")));
  await eventually(() => order.length >= 2);
  held.get(order[0]).release();
  await eventually(() => order.length >= 3);
  held.get(order[1]).release();
  await eventually(() => order.length >= 4);
  assert(order.slice(0, 4).some(k => k.startsWith("b:")));
  assert(order.slice(0, 4).some(k => k.startsWith("c:")));
  assert.equal(peak, 2);
  await center.close();
  held.forEach(w => w.release());
});

test("draft approval binds exact text, event revision and the trusted UI token", async () => {
  let calls = 0;
  const center = await createEventCenter({
    process: async () => ({ action: "draft", text: "draft" }),
    execute: async (op, _, { check }) => {
      assert(check());
      assert.equal(op.scope.object, "contact");
      assert.equal(op.text, "edited text");
      assert.equal(op.action, "sendText");
      calls++;
      return { status: "confirmed" };
    },
  });
  const first = await center.ingest(event("first"));
  const review = async () => eventually(() => center.trusted.review(first.taskId, { text: "edited text" }));
  let approval = await review();
  assert.equal(await center.trusted.approve({ ...approval, text: "changed" }), null);
  await center.ingest(event("new"));
  assert.equal(await center.trusted.approve(approval), null);
  approval = await review();
  assert.equal((await center.trusted.approve(approval)).status, "ready");
  assert.equal(await center.trusted.approve(approval), null);
  await eventually(() => center.snapshot().operations[0]?.status === "complete");
  assert.equal(calls, 1);
  await center.close();
});

test("reject model-supplied authority and keep screen changes in draft-only mode", async () => {
  const center = await createEventCenter({
    process: async ({ events }) => events[0].kind === "event"
      ? { action: "draft", text: "okay", approve: "yes", target: "someone else" }
      : { action: "draft", text: "okay" },
    execute: async () => assert.fail("no execution capability for a visual change"),
  });
  const bad = await center.ingest(event("bad"));
  await eventually(() => center.snapshot().tasks[0]?.status === "failed");
  assert.equal(center.trusted.review(bad.taskId), null);
  const image = await center.ingest(event("image", { object: "screen", kind: "change" }));
  const approval = await eventually(() => center.trusted.review(image.taskId));
  assert.equal(await center.trusted.approve(approval), null);
  const { text, ...reject } = approval;
  assert.equal((await center.trusted.reject(reject)).status, "rejected");
  await center.close();
});

test("takeover cancels queued drafts and a lost execution receipt blocks a resend", async () => {
  const started = gate(), stop = gate();
  let calls = 0;
  const center = await createEventCenter({
    process: async () => ({ action: "draft", text: "draft" }),
    execute: async (_, signal, { check }) => {
      assert(check());
      calls++;
      started.release();
      await stop.until;
      assert(signal.aborted);
      assert.equal(check(), false);
      throw new Error("response lost");
    },
  });
  const { taskId } = await center.ingest(event("one"));
  const approval = await eventually(() => center.trusted.review(taskId));
  await center.trusted.approve(approval);
  await started.until;
  await center.trusted.takeover(scope());
  await center.ingest(event("two"));
  assert.equal(await center.trusted.approve(approval), null);
  stop.release();
  await eventually(() => center.snapshot().operations[0]?.status === "unknown");
  assert.equal(center.snapshot().tasks[0].status, "needsReview");
  assert.equal(calls, 1);
  assert.equal(await center.trusted.resume(scope()), true);
  assert.equal(center.trusted.review(taskId), null);
  await center.trusted.stop();
  await assert.rejects(center.ingest(event("three")), /已停止/);
  await center.close();
});

test("state storage failure does not commit cursor progress", async t => {
  const folder = await mkdtemp(join(tmpdir(), "qiao-events-"));
  t.after(() => rm(folder, { recursive: true }));
  const center = await createEventCenter({ file: join(folder, "events.json"),
    fs: { ...(await import("node:fs/promises")), rename: async () => { throw new Error("disk full"); } } });
  await assert.rejects(center.ingest(event("fail", { sequence: 10 })), /disk full/);
  assert.equal(center.progress(scope()), null);
  assert.equal(center.snapshot().storageError, true);
  assert.equal(center.snapshot().events.length, 0);
  await center.close();
});

test("a paused object releases its draft and resumes only after its source content is checked again", async () => {
  const center = await createEventCenter({ process: async ({ events }) => ({
    action: "draft", text: events.map(event => event.content).join(" "),
  }) });
  const { taskId } = await center.ingest(event("object-event"));
  await eventually(() => center.trusted.review(taskId));
  await center.trusted.takeover(scope());
  assert.equal(center.snapshot().tasks[0].text, undefined);
  await center.trusted.resume(scope());
  assert.equal(center.snapshot().tasks[0].status, "needsResync");
  assert.equal(center.trusted.review(taskId), null);
  const rechecked = await center.ingest(event("object-event", { content: "checked content" }));
  assert.equal(rechecked.restored, true);
  const draft = await eventually(() => center.trusted.review(taskId, { text: "edited draft" }));
  await center.trusted.approve(draft);
  assert.equal(center.snapshot().tasks[0].text, "edited draft");
  await center.trusted.forget(scope());
  assert.equal(center.snapshot().tasks.length, 0);
  assert.equal(center.snapshot().events.length, 0);
  await center.close();
});

test("forgetting a source retains records of a pending or unconfirmed write", async () => {
  const started = gate(), finish = gate();
  const center = await createEventCenter({
    process: async () => ({ action: "draft", text: "draft" }),
    execute: async () => {
      started.release();
      await finish.until;
      return { status: "no-receipt" };
    },
  });
  const { taskId } = await center.ingest(event("first"));
  const approval = await eventually(() => center.trusted.review(taskId));
  const { operationId } = await center.trusted.approve(approval);
  await started.until;
  assert.equal(await center.trusted.forget(scope()), null);
  finish.release();
  await eventually(() => center.snapshot().operations[0]?.status === "unknown");
  assert.equal(await center.trusted.forget(scope()), null);
  assert.equal(await center.trusted.reconcile(operationId, "complete"), true);
  assert.equal(await center.trusted.forget(scope()), true);
  await center.close();
});

test("window changes and gaps are recorded without advancing a source cursor", async () => {
  const center = await createEventCenter();
  await center.ingest(event("record", { sequence: 10 }));
  await center.ingest(event("frame", { kind: "change", sequence: 11 }));
  await center.ingest(event("missing", { kind: "gap", sequence: 12 }));
  const progress = center.progress(scope());
  assert.equal(progress.sequence, 10);
  assert.equal(progress.lastEventId, "record");
  assert.equal(progress.needsResync, true);
  assert.equal(center.snapshot().events.length, 3);
  await center.close();
});

test("approved and unapproved drafts clear on scoped takeover, expiry and stop", async () => {
  let now = 1;
  const center = await createEventCenter({ now: () => now, process: async ({ events }) => ({
    action: "draft", text: events[0].content,
  }) });
  const { taskId } = await center.ingest(event("approved"));
  const reviewed = await eventually(() => center.trusted.review(taskId));
  await center.trusted.approve(reviewed);
  assert.equal(center.snapshot().tasks[0].text, "original private item");
  await center.trusted.pauseSource(scopeOfSource());
  assert.equal(center.snapshot().tasks[0].text, undefined);
  await center.trusted.resume(scopeOfSource());

  const next = await center.ingest(event("unapproved"));
  await eventually(() => center.trusted.review(next.taskId));
  now += 15 * 60_000;
  assert.equal(center.trusted.review(next.taskId), null);
  assert.equal(center.snapshot().tasks[0].text, undefined);

  const recent = await center.ingest(event("recent", { object: "different contact" }));
  await eventually(() => center.trusted.review(recent.taskId));
  await center.trusted.stop();
  assert.ok(center.snapshot().tasks.every(task => task.text === undefined));
  await center.close();

  function scopeOfSource() {
    const { object, ...source } = scope();
    return source;
  }
});

test("a worker that ignores cancellation releases its lease and cannot publish later", async () => {
  const first = gate(), started = gate();
  const center = await createEventCenter({
    concurrency: 1, taskTimeoutMs: 40,
    process: async ({ scope }) => {
      if (scope.object === "slow") {
        started.release();
        await first.until;
        return { action: "draft", text: "late draft" };
      }
      return { action: "draft", text: "next draft" };
    },
  });
  const slow = await center.ingest(event("first", { object: "slow" }));
  await started.until;
  const fast = await center.ingest(event("second"));
  await eventually(() => center.trusted.review(fast.taskId));
  const current = () => center.snapshot().tasks.find(task => task.id === slow.taskId);
  assert.equal(current().status, "failed");
  first.release();
  await sleep(5);
  assert.equal(current().status, "failed");
  assert.equal(current().text, undefined);
  await center.close();
});

test("unfinished events are never rolled off; anonymous changes fold into a count", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "event-owed-")), "events.json");
  const center = await createEventCenter({ file, watchHistory: true });
  const scope = { workspace: "w", source: "chat", account: "unverified" };
  await center.markSource(scope, { status: "listening", record: "started", mode: "continuous" });
  await center.ingest({ ...scope, object: "甲", id: "first", kind: "event", at: 1000 });
  await Promise.all(Array.from({ length: 700 }, (_, i) => center.ingest({ ...scope, object: i % 2 ? "乙" : "甲", id: `e${i}`, kind: i < 80 ? "event" : "change" })));
  const state = JSON.parse(await readFile(file, "utf8"));
  const task = Object.values(state.tasks).find(row => row.scope.object === "甲");
  assert.ok(task.eventIds.some(id => state.events[id]?.id === "first"));
  assert.equal(task.eventIds.filter(id => state.events[id]?.kind === "event").length, 41);
  assert.equal(task.eventIds.length + task.folded, 351);
  assert.equal(task.since, 1000);
  await center.close();
});
