// 手机离线推送，Bot 页面这一边（知识库主动推送设计稿 2026-11-29 §4.5）：installNotifications 按手机本地通知同一套规则、
// 同样的 id，把事交给本机 dsh-qiao-remote 的 push-notify；不看电脑窗口在不在前台；群聊 30 秒一条；启动时已经在等的不算。
//
//   node --test scripts/bot/offline-push.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");

function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => (name === "react" ? { createElement: () => null, useRef: () => ({ current: null }), useSyncExternalStore: (_, read) => read() } : {});
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  return exported;
}

const { createOfflinePush, installNotifications } = loadClient().__test;

function source(value) {
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    set(next) {
      value = next;
      for (const fn of [...listeners]) fn();
    },
  };
}

test("createOfflinePush：交给 api/remote 的 push-notify（id、标题、正文、target.id），gap 内同一个 key 只交一次，出错不抛", async () => {
  const calls = [];
  let clock = 0;
  const offline = createOfflinePush({ remote: async (endpoint, payload) => void calls.push([endpoint, payload]), now: () => clock });
  assert.equal(offline("room:r1", { title: "群", body: "一", target: { kind: "bot", id: "r1" } }, 30_000), true);
  assert.equal(offline("room:r1", { title: "群", body: "二", target: { kind: "bot", id: "r1" } }, 30_000), false);
  clock += 31_000;
  assert.equal(offline("room:r1", { title: "群", body: "三", target: { kind: "bot", id: "r1" } }, 30_000), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [
    ["push-notify", { id: "room:r1", title: "群", body: "一", target: { id: "r1" } }],
    ["push-notify", { id: "room:r1", title: "群", body: "三", target: { id: "r1" } }],
  ]);
  // 主动推送：卡 id 跟着 target.push 交过去，target.id 照旧是助手。
  calls.length = 0;
  assert.equal(offline("push:p9", { title: "小巧", body: "卡", target: { kind: "bot", id: "b1", push: "p9" } }), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [["push-notify", { id: "push:p9", title: "小巧", body: "卡", target: { id: "b1", push: "p9" } }]]);
  const failing = createOfflinePush({ remote: async () => { throw new Error("old plugin"); } });
  assert.equal(failing("bot:b1:1", { title: "x", body: "y", target: { id: "b1" } }), true);
  await new Promise((resolve) => setImmediate(resolve));
});

test("installNotifications：新回复、群聊发言、开始等你都交离线推送，id 同本地通知；电脑窗口在前台、正在看也照交；启动时已在等的不交", async () => {
  const saved = globalThis.document;
  // 电脑窗口在前台、正在看小巧的聊天。
  globalThis.document = { visibilityState: "visible", hasFocus: () => true };
  try {
    const offered = [];
    const targets = [];
    const offline = (key, payload, gap = 0) => {
      offered.push([key, payload.title, payload.body, payload.target.id, gap]);
      targets.push(payload.target);
    };
    const bot = { id: "b1", name: "小巧", model: "m" };
    const roster = source({ ready: true, bots: [bot], byId: { b1: bot }, roomsById: { r1: { id: "r1", name: "周报" } }, prefs: {}, questions: {}, views: {}, secretRequests: {}, mainBotIds: [] });
    const live = source({ work: { approvals: [{ botId: "b1" }], rooms: {} } });
    const handlers = new Set();
    const team = { roster, live, retain: () => () => {}, feed: { on: (fn) => (handlers.add(fn), () => handlers.delete(fn)) } };
    const effects = [];
    const ctx = { inject: () => {}, effect: (fn) => void effects.push(fn) };
    const t = (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key);
    installNotifications(ctx, { t, team, hide: source({ workspaceId: "w1", sessionIds: [] }), mode: source("bot"), env: { view: source({ id: "b1" }), open: () => {} }, offline });
    assert.equal(offered.length, 0, "already waiting at start: not new");
    for (const fn of handlers) fn("message", { botId: "b1", item: { kind: "bot", text: "写好了", seq: 7 } });
    for (const fn of handlers) fn("room", { roomId: "r1", item: { kind: "bot", name: "小林", text: "好了" } });
    for (const fn of handlers) fn("message", { botId: "b1", item: { kind: "user", text: "嗯", seq: 8 } });
    live.set({ work: { approvals: [], rooms: {} } });
    live.set({ work: { approvals: [{ botId: "b1" }], rooms: {} } });
    assert.deepEqual(offered, [
      ["bot:b1:7", "小巧", "写好了", "b1", 0],
      ["room:r1", `notify.room:${JSON.stringify({ room: "周报", name: "小林" })}`, "好了", "r1", 30_000],
      ["wait:b1:approval", "小巧", "notify.botWait.other", "b1", 0],
    ]);
    // 主动推送的新卡：点开进手机「小巧」页的推送会话（§4.6），卡 id 在 target.push；target.id 照旧是助手
    // （老的手机页面点开进小巧的聊天，iOS 按它归组）。
    live.set({ work: { approvals: [{ botId: "b1" }], rooms: {} }, push: { items: { b1: [{ kind: "push", id: "p9", at: Date.now(), title: "漳州水箱询价", body: "漳州有个询价。" }] } } });
    assert.deepEqual(offered.at(-1).slice(0, 4), ["push:p9", "小巧", "漳州水箱询价 · 漳州有个询价。", "b1"]);
    assert.deepEqual(targets.at(-1), { kind: "bot", id: "b1", push: "p9" });
    for (const fn of effects) fn()?.();
  } finally {
    globalThis.document = saved;
  }
});
