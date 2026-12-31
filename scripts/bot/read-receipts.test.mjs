// 已读回执，Bot 页面这一边（知识库设计稿 2026-12-11「群里 @ 到真人」第三步）：
// 同事那边打开共享群、最新的帖子在眼前时经中转报「读到第几条」（2 秒合一次、只报增长、关了回执只报一次 off）；
// 群主这边 @ 到同事的帖子下标「已读 / 未读 / 已送达」。
//
//   vendor/dsh/node --test scripts/bot/read-receipts.test.mjs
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

const { createReadReporter, READ_REPORT_MS, createMentionWatch, installMentions, chatFar, readMarksOf } = loadClient().__test;

function source(value) {
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    set(next) {
      value = typeof next === "function" ? next(value) : next;
      for (const fn of [...listeners]) fn();
    },
  };
}
const t = (key, vars = {}) => `${key}:${vars.name ?? ""}`;

/** 手动的定时器：run() 把到点的都跑掉。 */
function timers() {
  const queue = [];
  return {
    later: (fn, ms) => {
      const entry = { fn, ms, live: true };
      queue.push(entry);
      return () => (entry.live = false);
    },
    async run() {
      const due = queue.splice(0);
      for (const entry of due) if (entry.live) entry.fn();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    get pending() {
      return queue.filter((entry) => entry.live).length;
    },
  };
}

test("createReadReporter：2 秒里的合成一次、只报增长；关了回执只报一次 off，开回来补报；没报出去的下次再报", async () => {
  const clock = timers();
  const sent = [];
  let failing = false;
  const reporter = createReadReporter({ send: async (target, payload) => {
    if (failing) throw new Error("offline");
    sent.push({ ...target, ...payload });
  }, later: clock.later });
  const target = { device: "d1", roomId: "r1" };
  reporter.receipts("v", target, true);
  assert.equal(clock.pending, 0, "没读到什么：不报");
  reporter.read("v", target, 3);
  reporter.read("v", target, 5);
  reporter.read("v", target, 4);
  assert.equal(clock.pending, 1, "合成一次");
  await clock.run();
  assert.deepEqual(sent, [{ device: "d1", roomId: "r1", seq: 5 }]);
  reporter.read("v", target, 5);
  reporter.read("v", target, 2);
  assert.equal(clock.pending, 0, "不比报过的大：不报");
  // 关了回执：只报一次 off；关着时读到的只在本机
  reporter.receipts("v", target, false);
  reporter.receipts("v", target, false);
  await clock.run();
  reporter.read("v", target, 9);
  assert.equal(clock.pending, 0);
  assert.deepEqual(sent.slice(1), [{ device: "d1", roomId: "r1", off: true }]);
  // 开回来：把读到的补报（群主那边清掉「已送达」）
  reporter.receipts("v", target, true);
  await clock.run();
  assert.deepEqual(sent.at(-1), { device: "d1", roomId: "r1", seq: 9 });
  assert.equal(READ_REPORT_MS, 2000);
});

test("createReadReporter：群主那台离线时没报出去的不自己重排，几轮过去也不再调；有新帖子或 retry（打开群、回到窗口前）才再报", async () => {
  const clock = timers();
  let calls = 0;
  let failing = true;
  const sent = [];
  const reporter = createReadReporter({ send: async (_target, payload) => {
    calls += 1;
    if (failing) throw new Error("offline");
    sent.push(payload);
  }, later: clock.later });
  const target = { device: "d1", roomId: "r1" };
  reporter.receipts("v", target, true);
  reporter.read("v", target, 3);
  await clock.run();
  assert.equal(calls, 1);
  // 群页开着、轮询带来的同一条、回执开关没变：都不算动静
  for (let i = 0; i < 5; i += 1) {
    reporter.read("v", target, 3);
    reporter.receipts("v", target, true);
    await clock.run();
  }
  assert.equal(calls, 1, "不每 2 秒打一次");
  assert.equal(clock.pending, 0);
  // 新帖子算动静：再试；连着失败到上限后新帖子也不再触发
  reporter.read("v", target, 4);
  await clock.run();
  reporter.read("v", target, 5);
  await clock.run();
  assert.equal(calls, 3);
  reporter.read("v", target, 6);
  await clock.run();
  assert.equal(calls, 3, "连着失败 3 次：等 retry");
  // 那台回来了，但没有动静：不报；打开群（retry）才报，报的是读到的最后一条
  failing = false;
  await clock.run();
  assert.equal(calls, 3);
  reporter.retry("v");
  await clock.run();
  assert.deepEqual(sent, [{ seq: 6 }]);
  reporter.read("v", target, 7);
  await clock.run();
  assert.deepEqual(sent.at(-1), { seq: 7 }, "恢复后照常报");
});

/** 别人（老王 d1）共享给本机（账号 o）的群 r1，群主那台开着轻框架（mentions）。 */
function installed({ mentions = true } = {}) {
  globalThis.window = { addEventListener: () => {}, removeEventListener: () => {} };
  const roster = source({ ready: true, rooms: [] });
  const shares = { state: source({ list: [{ id: "s1", side: "member", status: "active", roomId: "r1", title: "自动化", owner: { account: "x", name: "老王", device: { id: "d1" } }, member: { account: "o" } }] }), retain: () => () => {} };
  const log = [{ seq: 1 }, { seq: 2, to: ["o"], who: "小巧", text: "@王总 看下", time: 20 }];
  const remoteRoster = source({ ready: true, roomsById: { r1: { id: "r1", share: { role: "member", ...(mentions ? { mentions: true } : {}) }, mentionLog: log } } });
  const devices = { teamOf: () => ({ roster: remoteRoster, retain: () => () => {} }) };
  const view = source({ id: null });
  const env = { shares, devices, view, open: () => {} };
  const mode = source("bot");
  const calls = [];
  const reporter = { read: (key, target, seq) => calls.push(["read", key, target.roomId, seq]), receipts: (key, target, on) => calls.push(["receipts", key, on]), drop: (key) => calls.push(["drop", key]) };
  const watch = createMentionWatch({ now: () => 0 });
  let away = false;
  const far = source({});
  installMentions({ effect: () => {} }, { t, team: { roster }, env, mode, watch, away: () => away, far, reporter });
  return { calls, view, watch, far, remoteRoster, setAway: (value) => (away = value) };
}
const reads = (calls) => calls.filter(([kind]) => kind === "read");

test("installMentions：群页开着、窗口在前台、没往上翻时报读到的最后一条；翻上去、窗口在后台不报；关了回执只告诉 off", () => {
  const before = globalThis.window;
  try {
    const w = installed();
    assert.deepEqual(reads(w.calls), [], "没打开群：不报");
    w.setAway(true);
    w.view.set({ id: "share:s1" });
    assert.deepEqual(reads(w.calls), [], "窗口在后台：不报");
    w.setAway(false);
    w.far.set({ r1: true });
    assert.deepEqual(reads(w.calls), [], "往上翻着看：不报");
    w.far.set({});
    assert.deepEqual(reads(w.calls).at(-1), ["read", "share:s1", "r1", 2]);
    // 关了回执：告诉 reporter（它只报一次 off），设置存在本机
    w.watch.setReceipts("share:s1", false);
    assert.deepEqual(w.calls.filter(([kind]) => kind === "receipts").at(-1), ["receipts", "share:s1", false]);
    assert.equal(w.watch.receiptsOn("share:s1"), false);
    w.watch.setReceipts("share:s1", true);
    assert.deepEqual(w.calls.filter(([kind]) => kind === "receipts").at(-1), ["receipts", "share:s1", true]);
  } finally {
    globalThis.window = before;
  }
});

test("installMentions：群主那台没开轻框架（没有 mentions 标记）：什么都不报", () => {
  const before = globalThis.window;
  try {
    const w = installed({ mentions: false });
    w.view.set({ id: "share:s1" });
    assert.deepEqual(w.calls.filter(([kind]) => kind !== "drop"), []);
  } finally {
    globalThis.window = before;
  }
});

test("createMentionWatch：关了回执的群存进 ui-prefs，下次启动还是关的；全开着时不多存一个键", () => {
  const saved = [];
  const watch = createMentionWatch({ save: (value) => saved.push(value) });
  watch.setReceipts("share:s1", false);
  assert.deepEqual(saved.at(-1), { seen: {}, muted: {}, receiptsOff: { "share:s1": true } });
  watch.setReceipts("share:s1", true);
  assert.deepEqual(saved.at(-1), { seen: {}, muted: {} });
  const again = createMentionWatch();
  again.adopt({ receiptsOff: { "share:s1": true, bad: "x" } });
  assert.equal(again.receiptsOn("share:s1"), false);
  assert.equal(again.receiptsOn("bad"), true);
});

test("readMarksOf：群主这边按开头和时间对上 @ 到同事的那条，三种状态原样给；没 @ 人的、对不上的不标", () => {
  const room = {
    mentionLog: [{ seq: 1 }, { seq: 2, to: ["a1"], who: "小巧", text: "@沈启明 东华纺织周一调试", time: 1_000_000 }, { seq: 3, to: ["a1", "a3"], who: "小巧", text: "@沈启明 @知足 合同发邮箱了", time: 2_000_000 }],
    mentionReads: { 2: [{ name: "沈启明", state: "read" }], 3: [{ name: "沈启明", state: "unread" }, { name: "知足", state: "delivered" }] },
  };
  assert.deepEqual(readMarksOf({ kind: "bot", text: "@沈启明 东华纺织周一调试", time: 1_000_500 }, room), [{ name: "沈启明", state: "read" }]);
  assert.deepEqual(readMarksOf({ kind: "user", text: "@沈启明 @知足 合同发邮箱了", time: 2_000_100 }, room).map((mark) => mark.state), ["unread", "delivered"]);
  assert.equal(readMarksOf({ kind: "bot", text: "大家好", time: 1_000_000 }, room), null, "没 @ 人的");
  assert.equal(readMarksOf({ kind: "bot", text: "@沈启明 东华纺织周一调试", time: 1_000_000 + 3_600_000 }, room), null, "同样的话、隔了很久的另一条：不对上");
  assert.equal(readMarksOf({ kind: "bot", text: "@沈启明 东华纺织周一调试", time: 1_000_000 }, { mentionLog: room.mentionLog }), null, "成员那份没有 mentionReads：不标");
  // 同样的话发了两遍：各对各的（按时间最近）
  const twice = { mentionLog: [{ seq: 2, to: ["a1"], text: "@沈启明 看下", time: 1000 }, { seq: 4, to: ["a1"], text: "@沈启明 看下", time: 200_000 }], mentionReads: { 2: [{ name: "沈启明", state: "read" }], 4: [{ name: "沈启明", state: "unread" }] } };
  assert.equal(readMarksOf({ text: "@沈启明 看下", time: 1500 }, twice)[0].state, "read");
  assert.equal(readMarksOf({ text: "@沈启明 看下", time: 199_000 }, twice)[0].state, "unread");
  assert.equal(typeof chatFar.getSnapshot(), "object");
});
