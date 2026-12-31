// dsh-qiao-desktop: host-issued computer-use calls outside a turn leave no program sub-call records in the session log
// (lib/turn-log.js). 12-21: a quick-box /do wrote 30+ tool/ptc-dispatch* events between command/run and command/done,
// the stored session no longer read back ("tool/ptc-dispatch-start is outside an open turn") and New Session, which
// reuses that blank session, failed.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/turn-log.test.mjs
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { createDriver } = await import(join(PLUGIN, "lib/driver.js"));
const { createDirectCommand } = await import(join(PLUGIN, "lib/direct.js"));
const { FAST_ABILITY } = await import(join(PLUGIN, "lib/fast.js"));
const { guardTurnLog, isHostRoot, markHostRoot, onHostDispatch, releaseHostRoot, ROOT_GRACE_MS } = await import(join(PLUGIN, "lib/turn-log.js"));

// dsh's own reader check (the one that rejected the 12-21 sessions), when the runtime is there.
const DSH = join(ROOT, "vendor/dsh/node_modules/@deepseek-ai");
const FORMAT = join(DSH, "dsh-session-format-v3-to-v4/lib/index.js");
const SESSION = join(DSH, "dsh-session/lib/index.js");
const dsh = existsSync(FORMAT) && existsSync(SESSION)
  ? { ...(await import(pathToFileURL(FORMAT).href)), ...(await import(pathToFileURL(SESSION).href)) }
  : null;

/** A session log like dsh's: dense seqs, both append forms, and its turn-boundary projection. */
function fakeSession(id = "session-test") {
  const events = [];
  let openSeq = null;
  const commit = (type, data) => {
    const event = { seq: events.length, time: 0, type, data };
    events.push(event);
    if (type === "turn/start") openSeq = event.seq;
    if (type === "turn/end") openSeq = null;
    return event;
  };
  return {
    id,
    events,
    get openSeq() { return openSeq; },
    append(type, data) {
      if (Array.isArray(type)) return type.map(([t, d]) => commit(t, d));
      return commit(type, data);
    },
  };
}

/**
 * ctx with cua_run_code whose program calls cua `subs` times: like dsh's program tool, every sub-call appends
 * tool/ptc-dispatch-start, and its settle tool/ptc-dispatch, to exec.agent.session whether or not the root call is logged.
 */
function fakeCtx({ subs = 2, between } = {}) {
  return {
    get: (name) => (name === "agents" ? { turnBoundaryOf: (s) => ({ openTurnStartSeq: s.openSeq }) } : undefined),
    tools: {
      get: (name) => (name === "cua_run_code" ? { name } : undefined),
      execute: async ({ agent, calls }) => {
        const call = calls[0];
        for (let n = 1; n <= subs; n += 1) {
          const sub = { rootCallId: call.id, parentCallId: call.id, subCallId: `${call.id}:ptc:${n}`, name: "cua", arguments: { method: "getState" } };
          agent?.session.append("tool/ptc-dispatch-start", sub);
          await between?.(n);
          agent?.session.append("tool/ptc-dispatch", { ...sub, isError: false, content: [{ type: "text", text: "{}" }] });
        }
        return { results: [{ callId: call.id, result: { isError: false, value: { logs: ["{}"] } } }], additionalContexts: [], concluded: false };
      },
    },
  };
}

/** dsh's commands/execute: command/run, the handler, command/done, no turn around them. */
async function runCommand(session, agent, handler, rawInput) {
  const commandId = `cmd-test-${session.events.length}`;
  session.append("command/run", { commandId, name: "do", args: rawInput, source: { kind: "user" } });
  const result = await handler({ commandId, agent, rawInput, attachments: [], signal: new AbortController().signal });
  session.append("command/done", { commandId, kind: result.kind, ...(result.text === undefined ? {} : { text: result.text }) });
  return result;
}

const TURN_ONLY = /^(tool|step|request)\//;
function outsideTurn(events) {
  let open = false;
  const out = [];
  for (const e of events) {
    if (e.type === "turn/start") open = true;
    else if (e.type === "turn/end") open = false;
    else if (!open && TURN_ONLY.test(e.type)) out.push(`${e.seq} ${e.type}`);
  }
  return out;
}

function readable(session) {
  if (!dsh) return;
  dsh.assertReleasedV4Relationships({ header: { id: session.id, version: 4 }, events: session.events, inheritedEventCount: 0 }, dsh.KNOWN_SESSION_EVENT_TYPES);
}

/** The desktop tool, as far as the driver: every call reads the window once. */
const deskFor = (ctx) => ({ execute: async (_args, { agent, signal }) => createDriver(ctx, { agent }).call("getApp", {}, signal) });

test("dsh's reader rejects program sub-calls outside a turn (what broke the 12-21 sessions)", { skip: !dsh && "no dsh runtime under vendor/dsh" }, () => {
  const session = fakeSession();
  session.append("command/run", { commandId: "c1", name: "do", args: " 全屏", source: { kind: "user" } });
  session.append("tool/ptc-dispatch-start", { rootCallId: "r", parentCallId: "r", subCallId: "r:ptc:1", name: "cua", arguments: {} });
  session.append("command/done", { commandId: "c1", kind: "success" });
  assert.throws(() => readable(session), /tool\/ptc-dispatch-start is outside an open turn/,
    "dsh 已修复轮外 ptc 记录的读回校验：可以删除 lib/turn-log.js、driver.js 里的 guardTurnLog（及 markHostRoot/releaseHostRoot）、"
    + "index.js 里的 onHostDispatch 和 scripts/dsh-compat/compat.test.mjs 里对应的 ANCHORS");
});

test("/do typed in a session: the command is logged, its computer-use calls leave nothing outside a turn", async () => {
  const session = fakeSession();
  const agent = { id: session.id, session };
  const ctx = fakeCtx({ subs: 3 });
  const ability = {
    key: "test-full", said: { full: "全屏" },
    typed: () => ({ place: { app: { name: "浏览器" } } }),
    run: async (_place, exec, placed) => {
      await exec({ op: "observe" });
      await exec({ op: "act" });
      placed([{ app: { name: "浏览器" }, how: "full" }]);
      return { ok: true, groups: [{ app: { name: "浏览器" }, how: "full" }] };
    },
  };
  const direct = createDirectCommand({ windows: async () => [], tool: () => deskFor(ctx), abilities: [ability] });
  const result = await runCommand(session, agent, (inv) => direct.handler(inv), " 把浏览器全屏");
  assert.equal(result.kind, "success");
  assert.deepEqual(session.events.map((e) => e.type), ["command/run", "command/done"]);
  assert.deepEqual(outsideTurn(session.events), []);
  readable(session);
});

test("/do from the quick box on the fast path (B 路): same, nothing outside a turn", async () => {
  const session = fakeSession();
  const agent = { id: session.id, session };
  const ctx = fakeCtx({ subs: 4 });
  const said = "把音乐暂停";
  const direct = createDirectCommand({
    windows: async () => [],
    tool: () => deskFor(ctx),
    runners: { [FAST_ABILITY]: async (job) => {
      for (let i = 0; i < 3; i += 1) await job.execute({ op: "observe" });
      return { ok: true, line: "暂停了", app: "音乐" };
    } },
  });
  direct.arm(session.id, { ability: FAST_ABILITY, app: { name: "音乐" } }, said);
  const result = await runCommand(session, agent, (inv) => direct.handler(inv), said);
  assert.equal(result.kind, "success");
  assert.deepEqual(session.events.map((e) => e.type), ["command/run", "command/done"]);
  assert.deepEqual(outsideTurn(session.events), []);
  readable(session);
});

test("inside a turn the host's sub-calls are logged as before", async () => {
  const session = fakeSession();
  const agent = { id: session.id, session };
  session.append("turn/start", { turn: 1 });
  await createDriver(fakeCtx({ subs: 2 }), { agent }).call("getApp", {});
  session.append("turn/end", { turn: 1, reason: { kind: "completed" } });
  assert.deepEqual(session.events.map((e) => e.type), ["turn/start", "tool/ptc-dispatch-start", "tool/ptc-dispatch", "tool/ptc-dispatch-start", "tool/ptc-dispatch", "turn/end"]);
  readable(session);
});

test("a background job's call that straddles a turn boundary keeps start and settle paired or drops them", async () => {
  // Started outside a turn, settled after one opened (a message arrived meanwhile): both dropped (a lone settle has no start).
  const a = fakeSession("session-a");
  await createDriver(fakeCtx({ subs: 1, between: () => { a.append("turn/start", { turn: 1 }); } }), { agent: { id: a.id, session: a } }).call("getApp", {});
  a.append("turn/end", { turn: 1, reason: { kind: "completed" } });
  assert.deepEqual(a.events.map((e) => e.type), ["turn/start", "turn/end"]);
  readable(a);
  // Started inside a turn that ended before it settled (background watch): the start stays, the settle is dropped.
  const b = fakeSession("session-b");
  b.append("turn/start", { turn: 1 });
  await createDriver(fakeCtx({ subs: 1, between: () => { b.append("turn/end", { turn: 1, reason: { kind: "completed" } }); } }), { agent: { id: b.id, session: b } }).call("getApp", {});
  assert.deepEqual(b.events.map((e) => e.type), ["turn/start", "tool/ptc-dispatch-start", "turn/end"]);
  assert.deepEqual(outsideTurn(b.events), []);
  readable(b);
});

test("only the host's own calls are filtered: other records and the model's sub-calls go through untouched", () => {
  const session = fakeSession();
  assert.equal(guardTurnLog(session, () => session.openSeq !== null), true);
  assert.equal(guardTurnLog(session, () => session.openSeq !== null), true, "a second guard only refreshes the turn check");
  markHostRoot("desktop-own");
  session.append("tool/ptc-dispatch-start", { rootCallId: "call_model", parentCallId: "call_model", subCallId: "m:1", name: "cua", arguments: {} });
  // A batch with something to drop: the rest is written, and the returned array lines up with the input.
  const batch = session.append([["tool/ptc-dispatch-start", { rootCallId: "desktop-own", parentCallId: "desktop-own", subCallId: "d:1", name: "cua", arguments: {} }], ["command/run", { commandId: "c", name: "do", source: { kind: "user" } }]]);
  assert.equal(batch.length, 2);
  assert.equal(batch[0], undefined);
  assert.equal(batch[1].type, "command/run");
  assert.deepEqual(session.events.map((e) => `${e.type} ${e.data.subCallId ?? ""}`.trim()), ["tool/ptc-dispatch-start m:1", "command/run"]);
  assert.deepEqual(session.append([["tool/ptc-dispatch", { rootCallId: "desktop-own", parentCallId: "desktop-own", subCallId: "d:1", name: "cua", arguments: {} }]]), [undefined]);
  // A batch with nothing to drop goes through as it is.
  const plain = session.append([["command/done", { commandId: "c", kind: "success" }]]);
  assert.equal(plain[0].type, "command/done");
  assert.equal(session.events.length, 3);
});

test("a running root is never pushed out by later ones; its sub-call's settle stays dropped with its start (复审 1)", () => {
  const session = fakeSession();
  guardTurnLog(session, () => session.openSeq !== null);
  markHostRoot("desktop-long");
  session.append("tool/ptc-dispatch-start", { rootCallId: "desktop-long", parentCallId: "desktop-long", subCallId: "desktop-long:ptc:1", name: "cua", arguments: {} });
  for (let i = 0; i < 3000; i += 1) markHostRoot(`desktop-other-${i}`);
  // Still running: a second sub-call outside a turn is still dropped.
  session.append("tool/ptc-dispatch-start", { rootCallId: "desktop-long", parentCallId: "desktop-long", subCallId: "desktop-long:ptc:2", name: "cua", arguments: {} });
  session.append("turn/start", { turn: 1 });
  // Settles arriving inside a turn: their starts were dropped, so they are too.
  session.append("tool/ptc-dispatch", { rootCallId: "desktop-long", parentCallId: "desktop-long", subCallId: "desktop-long:ptc:1", name: "cua", arguments: {}, isError: false, content: [] });
  session.append("tool/ptc-dispatch", { rootCallId: "desktop-long", parentCallId: "desktop-long", subCallId: "desktop-long:ptc:2", name: "cua", arguments: {}, isError: false, content: [] });
  session.append("turn/end", { turn: 1, reason: { kind: "completed" } });
  assert.deepEqual(session.events.map((e) => e.type), ["turn/start", "turn/end"]);
  readable(session);
});

test("a finished root is still recognised for its grace period, then not", () => {
  const now = Date.now();
  markHostRoot("desktop-done", now);
  releaseHostRoot("desktop-done", 1000, now);
  assert.equal(isHostRoot("desktop-done", now + 999), true);
  assert.equal(isHostRoot("desktop-done", now + 1001), false);
  assert.ok(ROOT_GRACE_MS >= 60_000);
});

test("a dropped start still reaches the quick box: the approval card keeps the call's own words", async () => {
  const { approvalAsk } = await import(join(PLUGIN, "lib/quick.js"));
  const session = fakeSession();
  guardTurnLog(session, () => session.openSeq !== null);
  const noted = new Map();
  const off = onHostDispatch((s, data) => { if (s === session) noted.set(data.subCallId, { name: data.name, args: data.arguments }); });
  try {
    markHostRoot("desktop-ask");
    const args = { method: "pressKey", params: { key: "cmd+q" }, justification: "退出正在播放的音乐" };
    session.append("tool/ptc-dispatch-start", { rootCallId: "desktop-ask", parentCallId: "desktop-ask", subCallId: "desktop-ask:ptc:1", name: "cua", arguments: args });
    assert.deepEqual(session.events, []);
    const { question } = approvalAsk({ toolName: "cua", reason: "needs approval" }, noted.get("desktop-ask:ptc:1"));
    assert.equal(question.question, "退出正在播放的音乐");
  } finally {
    off();
  }
});

test("without a turn-boundary service the host's sub-calls are dropped, never written outside a turn", async () => {
  const session = fakeSession();
  const ctx = { ...fakeCtx({ subs: 2 }), get: () => { throw new Error("not injected"); } };
  await createDriver(ctx, { agent: { id: session.id, session } }).call("getApp", {});
  assert.deepEqual(session.events, []);
});
