// 12-25 在一台没配过的电脑上测出来的：没有录屏权限、电脑操作的连接断了、board 写成对象。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/fresh-machine.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { createAgentState, createRunner } from "../../internal/app/plugins/dsh-qiao-desktop/lib/run.js";
import { boardText, parseBoard, playLive } from "../../internal/app/plugins/dsh-qiao-desktop/lib/live.js";
import { isShotDenied, shotDenied } from "../../internal/app/plugins/dsh-qiao-desktop/lib/denied.js";
import { createDriver } from "../../internal/app/plugins/dsh-qiao-desktop/lib/driver.js";
import { createDesktopTool } from "../../internal/app/plugins/dsh-qiao-desktop/index.js";

const DENIED = "code run failed (exception): ToolCallError: PERMISSION_DENIED: Screen Recording permission is required for the responsible host/helper";
const denied = () => Object.assign(new Error(DENIED), { code: "CODE_RUN_FAILED" });
const closed = () => Object.assign(new Error("code run failed (exception): ToolCallError: NATIVE_CLOSED: Helper is closed; acquire fresh application handles"), { code: "CODE_RUN_FAILED" });
const access = () => Object.assign(new Error("code run failed (exception): ToolCallError: APP_ACCESS_REQUIRED: Select the application with getApp before reading or controlling it"), { code: "CODE_RUN_FAILED" });

const WINDOWS = ["w1", "w2"].map((windowId) => ({ windowId, title: windowId === "w1" ? "主窗口" : "副窗口", bounds: { x: 0, y: 0, width: 400, height: 300 }, isOnScreen: true }));

/** 一个有「好」按钮的应用。gen 变了就是连接换过：旧句柄报 fail()。焦点窗口是 w1。 */
function app({ fail = closed } = {}) {
  const a = { gen: 1, calls: [], keys: 0, reads: [] };
  a.call = async (method, params) => {
    a.calls.push(method);
    if (method === "getApp") return { appHandle: `app-${a.gen}`, name: "示例", bundleId: "com.example.demo", running: true };
    if (params?.appHandle && params.appHandle !== `app-${a.gen}`) throw fail();
    if (method === "listWindows") return WINDOWS;
    if (method === "getState") {
      a.reads.push(params.windowId ?? null);
      const windowId = params.windowId ?? "w1";
      return { appHandle: params.appHandle, windowId, focusedWindowId: windowId, snapshotId: `s${a.calls.length}`, windows: WINDOWS,
        tree: 'AX scope=application of "示例"\n- [0] AXWindow = "示例"\n  - [1] AXButton "好" actions=["AXPress"]' };
    }
    if (method === "pressKey") a.keys += 1;
    return { dispatched: true };
  };
  return a;
}

test("no screen-recording permission: the first result names the permission and where to turn it on, the system prompt is asked for once", async () => {
  const a = app();
  let asked = 0;
  const r = createRunner({ call: a.call, sleep: async () => {}, screenshot: async () => { throw denied(); }, onShotDenied: () => { asked += 1; } });
  const out = await r.run(createAgentState(), { op: "observe", app: "示例", shot: true });
  assert.match(out.text, /没有录屏权限/, out.text);
  assert.match(out.text, /隐私与安全性/);
  assert.doesNotMatch(out.text, /截图没拿到/);
  assert.equal(out.text.split("没有录屏权限").length, 2, "said once");
  assert.equal(asked, 1);
});

test("a screenshot that fails for another reason still says only that it did not come", async () => {
  const a = app();
  const r = createRunner({ call: a.call, sleep: async () => {}, screenshot: async () => { throw new Error("TIMEOUT"); } });
  const out = await r.run(createAgentState(), { op: "observe", app: "示例", shot: true });
  assert.match(out.text, /截图没拿到/, out.text);
  assert.doesNotMatch(out.text, /录屏权限/);
});

test("a timed task that cannot see for lack of permission is sent back naming the permission, the fast model is not asked", async () => {
  const a = app();
  let planned = 0;
  const plan = async () => { planned += 1; return { text: "done" }; };
  plan.sees = async () => true;
  const r = createRunner({ call: a.call, sleep: async () => {}, plan, screenshot: async () => { throw denied(); }, imageBytes: async () => null, pixels: async () => null });
  const out = await r.run(createAgentState(), { op: "task", app: "示例", goal: "玩一局", seconds: 60, shot: true }).catch((e) => ({ text: e.message }));
  assert.match(out.text, /没有录屏权限/, out.text);
  assert.equal(planned, 0);
});

test("accessibility denials are not taken for screen recording", () => {
  assert.equal(isShotDenied(denied()), true);
  assert.equal(isShotDenied(new Error("PERMISSION_DENIED: Accessibility permission is required")), false);
});

test("the driver reports a denied screenshot whether the program failed or returned the error; other failures stay a missing picture", async () => {
  const driverWith = (result) => createDriver({ tools: { get: (name) => (name === "cua_run_code" ? {} : undefined), execute: async () => ({ results: [{ result }] }) } }, { agent: {} });
  await assert.rejects(driverWith({ isError: true, error: { message: DENIED, code: "CODE_RUN_FAILED" } }).screenshot({}, AbortSignal.timeout(1000)), isShotDenied);
  await assert.rejects(driverWith({ value: { error: { message: DENIED } } }).screenshot({}, AbortSignal.timeout(1000)), isShotDenied);
  assert.equal(await driverWith({ value: { error: { message: "WINDOW_NOT_FOUND" } } }).screenshot({}, AbortSignal.timeout(1000)), null);
});

for (const [name, fail] of [["the helper closed", closed], ["the new helper does not know the handle", access]]) {
  test(`${name}: the host selects the app again and the first call works`, async () => {
    const a = app({ fail });
    const state = createAgentState();
    const r = createRunner({ call: a.call, sleep: async () => {} });
    await r.run(state, { op: "observe", app: "示例" });
    a.gen = 2;
    const out = await r.run(state, { op: "observe", app: "示例" });
    assert.equal(out.ok, true, out.text);
    assert.doesNotMatch(out.text, /NATIVE_CLOSED|APP_ACCESS_REQUIRED|CODE_RUN/);
    assert.equal(state.app, "app-2");
    assert.equal(a.calls.filter((m) => m === "getApp").length, 2);
  });
}

test("reconnecting keeps the window in use instead of moving to the app's focused one", async () => {
  const a = app();
  const state = createAgentState();
  const r = createRunner({ call: a.call, sleep: async () => {} });
  await r.run(state, { op: "observe", app: "示例", window: "副窗口" });
  assert.equal(a.reads.at(-1), "w2");
  a.gen = 2;
  await r.run(state, { op: "observe", app: "示例" });
  assert.equal(a.reads.at(-1), "w2", JSON.stringify(a.reads));
});

test("a key that meets the closed helper is not sent again: the line says it reconnected and to refresh", async () => {
  const a = app();
  const state = createAgentState();
  const call = async (m, p) => { if (m === "pressKey" && a.gen === 1) a.gen = 2; return a.call(m, p); };
  const r = createRunner({ call, sleep: async () => {} });
  await r.run(state, { op: "observe", app: "示例" });
  const out = await r.run(state, { op: "act", app: "示例", commands: "key return" });
  assert.equal(a.keys, 0);
  assert.match(out.text, /连接刚断过[^\n]*没做[^\n]*refresh/, out.text);
  assert.doesNotMatch(out.text, /退出|重开过/);
});

const MINES = { grid: "need", feed: "frames" };
test("board written as an object, an array or JSON text becomes the documented line; strings are untouched", () => {
  const line = "62 451 1503 804 16 30 99";
  for (const b of [
    { x: 62, y: 451, w: 1503, h: 804, "行": 16, "列": 30, "总雷数": 99 },
    { x: 62, y: 451, "宽": 1503, "高": 804, "行": 16, "列": 30, "总雷数": 99 },
    { x: 62, y: 451, w: 1503, h: 804, "宽": 1503, "高": 804, rows: 16, cols: 30, "行": 16, "列": 30, mines: 99, "总雷数": 99 },
    { "总雷数": 99, "列": "30", "行": "16", h: 804, w: 1503, y: 451, x: 62 },
    [62, 451, 1503, 804, 16, 30, 99],
    JSON.stringify({ x: 62, y: 451, w: 1503, h: 804, rows: 16, cols: 30, mines: 99 }),
  ]) assert.equal(boardText(b), line, JSON.stringify(b));
  assert.deepEqual(parseBoard(boardText({ x: 62, y: 451, w: 1503, h: 804, "行": 16, "列": 30, "总雷数": 99 }), MINES), { rect: [62, 451, 1503, 804], rows: 16, cols: 30, extra: "99" });
  for (const s of [line, "auto", " 1 2 3 4 "]) assert.equal(boardText(s), s);
  assert.equal(boardText({ auto: true }), "auto");
});

test("a board object that is incomplete or contradicts itself is not guessed", () => {
  for (const b of [{ x: 1, y: 2, w: 300 }, { x: 1, y: 2, w: 300, "宽": 400, h: 300, rows: 4, cols: 4 }, { x: 1, y: 2, w: 300, h: 300, rows: 4, mines: 9 }, { x: 1, y: 2, w: 300, h: 300, rows: 4, cols: 4, more: { a: 1 } }, {}])
    assert.equal(parseBoard(boardText(b), MINES), null, JSON.stringify(b));
});

test("the tool hands the runner the board as text", async () => {
  const a = app();
  const tool = createDesktopTool({ driverFor: () => ({ call: a.call }) });
  // 存过的实时程序那条路先看有没有 board（只认字符串），再看编号：对象换好了才走得到后一句。
  const args = { op: "task", app: "示例", goal: "玩一局", policy: "live 0123456789abcdef", board: { x: 1, y: 2, w: 30, h: 40 } };
  const said = async (more) => tool.execute({ ...args, ...more }, { agent: {} }).then((o) => o.text, (e) => e.message);
  assert.match(await said({ board: undefined }), /要给 board/);
  assert.doesNotMatch(await said({}), /要给 board/);
  await tool.execute(args, { agent: {} }).catch(() => {});
  assert.equal(typeof args.board, "object", "the model's own arguments are not rewritten");
});

test("live play: a bad board, no live capture and no permission are three different answers", async () => {
  const play = (board, region) => playLive({ policy: { liveSpec: { feed: "frames", grid: "need", keys: [], click: ["left"] }, run: async () => ({ ok: true, stdout: "wait" }) },
    args: { board, seconds: 1 }, state: { app: "app-1", windowId: "w1" }, stats: {}, region,
    initialTree: { rows: [], windows: WINDOWS, focusedWindowId: "w1", readWindowId: "w1" },
    read: async () => ({ rows: [], windows: WINDOWS, focusedWindowId: "w1", readWindowId: "w1" }), call: async () => ({ dispatched: false, foreground: { after: {} } }), front: async () => true });
  const bad = await play("{}", async () => ({ ok: false }));
  assert.match(bad.text, /board 没写对/);
  assert.match((await play("0 0 200 200 4 4", undefined)).text, /不支持实时截屏/);
  const no = await play("0 0 200 200 4 4", async () => ({ ok: false, code: "permission" }));
  assert.ok(no.text.includes(shotDenied()), no.text);
});
