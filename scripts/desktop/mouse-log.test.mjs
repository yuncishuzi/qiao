// Tests for dsh-qiao-desktop's lib/mouse-log.js: one dev-log row each time the host borrows the
// user's real pointer (12-21: find out when the tool moves the user's mouse, then remove the cases
// one by one). Only in the dev build, never for incognito sessions, structured fields only.
import assert from "node:assert/strict";
import { promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop");
const M = await import(join(PLUGIN, "lib/mouse-log.js"));

const FIELDS = ["at", "reason", "app", "kind", "tried", "whyNot", "ms", "calls", "ok", "error", "userActive"].sort();

/** 假时钟、手动触发的定时器：flush 由测试决定。 */
function harness(opts = {}) {
  const rows = [];
  let t = 1_000;
  const timers = [];
  const log = M.createMouseLog({
    write: (row) => rows.push(row),
    dev: true,
    incognito: false,
    appOf: (h) => (h === 7 ? "com.example.sheet" : null),
    now: () => t,
    timer: (fn) => { timers.push(fn); return { unref() {} }; },
    clear: () => {},
    ...opts,
  });
  const driver = {
    calls: [],
    call: async (method, params) => {
      driver.calls.push(method);
      t += params?.cost ?? 20;
      if (params?.fail) throw Object.assign(new Error(params.fail), { code: "CODE_RUN_FAILED" });
      return { dispatched: true };
    },
    batch: async (requests) => { t += 50 * requests.length; return requests.length; },
  };
  const io = log ? log.wrap(driver) : driver;
  return { rows, log, io, driver, tick: (ms) => { t += ms; }, flush: () => log?.flush() };
}

test("not the dev build: nothing is logged and calls pass straight through", async () => {
  const rows = [];
  const log = M.createMouseLog({ write: (r) => rows.push(r), dev: false, incognito: false });
  assert.equal(log, null);
  const driver = { call: async () => "ok" };
  assert.equal(M.mouseCalls(log, driver), driver);
  // 默认看 QIAO_DEV_PLUGINS
  const saved = process.env.QIAO_DEV_PLUGINS;
  delete process.env.QIAO_DEV_PLUGINS;
  try {
    assert.equal(M.createMouseLog({ write: (r) => rows.push(r), incognito: false }), null);
  } finally {
    if (saved !== undefined) process.env.QIAO_DEV_PLUGINS = saved;
  }
  assert.equal(rows.length, 0);
});

test("incognito sessions (or not known to be normal) are never logged", () => {
  assert.equal(M.createMouseLog({ write: () => {}, dev: true, incognito: true }), null);
  assert.equal(M.createMouseLog({ write: () => {}, dev: true, incognito: undefined }), null);
  assert.equal(M.createMouseLog({ write: () => {}, dev: true }), null);
  assert.notEqual(M.createMouseLog({ write: () => {}, dev: true, incognito: false }), null);
});

test("only real-pointer calls are logged; background clicks, AX actions and keys are not", async () => {
  const h = harness();
  await h.io.call("click", { appHandle: 7, elementId: "3" });
  await h.io.call("invoke", { appHandle: 7, elementId: "3" });
  await h.io.call("pressKey", { appHandle: 7, key: "a", useSystemInput: true });
  await h.io.call("drag", { appHandle: 7, fromX: 1, fromY: 1, toX: 9, toY: 9 });
  h.flush();
  assert.equal(h.rows.length, 0);
  await h.io.call("click", { appHandle: 7, x: 10, y: 10, useSystemInput: true });
  h.flush();
  assert.equal(h.rows.length, 1);
});

test("a call site's reason, tried and why-not go into the row with app, kind and time", async () => {
  const h = harness();
  h.log.because("menu-fallback", { tried: ["ax-press"], whyNot: "menu-still-open" });
  await h.io.call("click", { appHandle: 7, elementId: "12", useSystemInput: true, cost: 140 });
  h.flush();
  assert.deepEqual(h.rows, [{ at: 1000, reason: "menu-fallback", app: "com.example.sheet", kind: "click", tried: ["ax-press"], whyNot: "menu-still-open", ms: 140, calls: 1, ok: true, error: null, userActive: false }]);
});

test("one drag (move, press, moves, release) is one row; a new reason starts the next", async () => {
  const h = harness();
  h.log.because("drag", { kind: "drag", whyNot: "real-drag" });
  const base = { appHandle: 7, windowId: 1, useSystemInput: true };
  await h.io.call("mouseMove", { ...base, x: 1, y: 1 });
  await h.io.call("toggleMouse", { ...base, direction: "down" });
  await h.io.call("mouseMove", { ...base, x: 5, y: 5 });
  await h.io.call("toggleMouse", { appHandle: 7, windowId: 1, direction: "up" }); // 松开不带 useSystemInput 也算
  h.log.because("right-click", { kind: "rightclick", whyNot: "right-button" });
  await h.io.call("click", { ...base, mouseButton: "right" });
  h.flush();
  assert.equal(h.rows.length, 2);
  assert.equal(h.rows[0].reason, "drag");
  assert.equal(h.rows[0].calls, 4);
  assert.equal(h.rows[0].ms, 80);
  assert.equal(h.rows[1].reason, "right-click");
  assert.equal(h.rows[1].kind, "rightclick");
});

test("a batch with real-pointer requests is one row; without a reason it says unlabeled", async () => {
  const h = harness();
  const base = { appHandle: 7, windowId: 1, useSystemInput: true };
  await h.io.batch([{ method: "mouseMove", params: base }, { method: "toggleMouse", params: { ...base, direction: "down" } }, { method: "toggleMouse", params: { ...base, direction: "up" } }]);
  await h.io.batch([{ method: "pressKey", params: { appHandle: 7, key: "a" } }]);
  h.flush();
  assert.equal(h.rows.length, 1);
  assert.equal(h.rows[0].reason, "unlabeled");
  assert.equal(h.rows[0].kind, "drag");
  assert.equal(h.rows[0].ms, 150);
});

test("errors keep only the code; USER_ACTIVE means the user was moving", async () => {
  const h = harness();
  h.log.because("coord-click", { whyNot: "non-web" });
  await assert.rejects(h.io.call("click", { appHandle: 7, useSystemInput: true, fail: "USER_ACTIVE: input within 500 ms near 「工资表.xlsx」" }));
  h.flush();
  h.log.because("coord-click", { whyNot: "non-web" });
  await assert.rejects(h.io.call("click", { appHandle: 7, useSystemInput: true, fail: "点不到「付款给张三」" }));
  h.flush();
  assert.equal(h.rows[0].error, "USER_ACTIVE");
  assert.equal(h.rows[0].userActive, true);
  assert.equal(h.rows[0].ok, false);
  assert.equal(h.rows[1].error, "CODE_RUN_FAILED");
  assert.equal(h.rows[1].userActive, null);
  assert.ok(!JSON.stringify(h.rows).includes("工资表"));
  assert.ok(!JSON.stringify(h.rows).includes("张三"));
});

test("rows carry no text fields: unknown values and extra keys are dropped", async () => {
  const h = harness({ appOf: () => "聊天窗口：明天见" });
  h.log.because("帮我把工资表发给张三", { kind: "点「发送」", tried: ["ax-press", "按了「发送」"], whyNot: "界面写着：余额不足", text: "明天见", shot: "data:image/png;base64,xx" });
  await h.io.call("click", { appHandle: 3, useSystemInput: true, name: "发送" });
  h.flush();
  const [row] = h.rows;
  assert.deepEqual(Object.keys(row).sort(), FIELDS);
  assert.equal(row.reason, "unlabeled");
  assert.equal(row.kind, null);
  assert.deepEqual(row.tried, ["ax-press"]);
  assert.equal(row.whyNot, null);
  assert.equal(row.app, null);
  for (const v of Object.values(row)) {
    for (const s of [v].flat()) if (typeof s === "string") assert.match(s, /^[A-Za-z0-9.\-_]+$/);
  }
});

test("a reason nobody used expires; sticky ones stay until cleared", async () => {
  const h = harness();
  h.log.because("press-fallback", { tried: ["bg-click"], whyNot: "no-change" });
  h.tick(M.WHY_TTL_MS + 1);
  await h.io.call("click", { appHandle: 7, useSystemInput: true });
  h.flush();
  assert.equal(h.rows[0].reason, "unlabeled");
  h.log.because("live-program", { whyNot: "live-program", sticky: true });
  h.tick(M.WHY_TTL_MS * 4);
  await h.io.call("click", { appHandle: 7, useSystemInput: true });
  h.flush();
  assert.equal(h.rows[1].reason, "live-program");
  h.log.because(null);
  await h.io.call("click", { appHandle: 7, useSystemInput: true });
  h.flush();
  assert.equal(h.rows[2].reason, "unlabeled");
});

test("dayWriter: one file a day, 0600, stops at the size cap, drops old days", async () => {
  const dir = await fsp.mkdtemp(join(tmpdir(), "mouse-log-"));
  try {
    const now = new Date(2026, 11, 21, 10).getTime();
    await fsp.writeFile(join(dir, "mouse-2026-10-01.jsonl"), "{}\n");
    await fsp.writeFile(join(dir, "mouse-2026-12-01.jsonl"), "{}\n");
    await fsp.writeFile(join(dir, "mouse-2026-11-21.jsonl"), "{}\n"); // 连今天第 31 天：删
    await fsp.writeFile(join(dir, "mouse-2026-11-22.jsonl"), "{}\n"); // 连今天第 30 天：留
    const write = M.dayWriter(dir, { maxBytes: 200, now: () => now });
    for (let i = 0; i < 10; i += 1) write(M.cleanRow({ at: now + i, reason: "drag" }));
    write(M.cleanRow({ at: new Date(2026, 11, 22, 1).getTime(), reason: "drag" }));
    await write.idle();
    const files = (await fsp.readdir(dir)).sort();
    assert.deepEqual(files, ["mouse-2026-11-22.jsonl", "mouse-2026-12-01.jsonl", "mouse-2026-12-21.jsonl", "mouse-2026-12-22.jsonl"]);
    const st = await fsp.stat(join(dir, "mouse-2026-12-21.jsonl"));
    assert.equal(st.mode & 0o777, 0o600);
    const lines = (await fsp.readFile(join(dir, "mouse-2026-12-21.jsonl"), "utf8")).trim().split("\n");
    assert.ok(lines.length >= 1 && lines.length < 10);
    assert.ok(st.size < 200 + lines[0].length + 1);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test("whatever the driver throws comes back unchanged, even if logging it fails", async () => {
  const odd = Object.create(null);
  const h = harness({ appOf: () => { throw new Error("app lookup broke"); }, write: () => { throw new Error("disk full"); } });
  const io = h.log.wrap({ call: async () => { throw odd; }, batch: async () => { throw odd; } });
  await assert.rejects(io.call("click", { appHandle: 7, useSystemInput: true }), (e) => e === odd);
  await assert.rejects(io.batch([{ method: "mouseMove", params: { useSystemInput: true } }]), (e) => e === odd);
  h.flush();
  assert.equal(M.errorCode(odd), "ERROR");
  // 记日志的那几步自己出错（时钟坏了）：驱动的结果照样回来
  let broken = false;
  const log = M.createMouseLog({ write: () => {}, dev: true, incognito: false, now: () => { if (broken) throw new Error("clock"); return 0; } });
  broken = true;
  const io2 = log.wrap({ call: async () => "done" });
  assert.equal(await io2.call("click", { useSystemInput: true }), "done");
  await assert.rejects(log.wrap({ call: async () => { throw odd; } }).call("click", { useSystemInput: true }), (e) => e === odd);
});

test("the reason is taken when the click starts: a click that waits 20 s for the user keeps it", async () => {
  const h = harness();
  h.log.because("coord-click", { whyNot: "non-web" });
  await h.io.call("click", { appHandle: 7, useSystemInput: true, cost: 20_000 });
  h.flush();
  assert.equal(h.rows[0].reason, "coord-click");
  assert.equal(h.rows[0].ms, 20_000);
});

test("a reason is used once: a later call without its own reason is unlabeled", async () => {
  const h = harness();
  h.log.because("drag", { kind: "drag", whyNot: "real-drag" });
  await h.io.call("mouseMove", { appHandle: 7, useSystemInput: true });
  await h.io.call("toggleMouse", { appHandle: 7, direction: "up" });
  h.flush(); // 这一次借用记完
  h.tick(1_000);
  await h.io.call("click", { appHandle: 7, useSystemInput: true });
  h.flush();
  assert.deepEqual(h.rows.map((r) => [r.reason, r.calls]), [["drag", 2], ["unlabeled", 1]]);
});
