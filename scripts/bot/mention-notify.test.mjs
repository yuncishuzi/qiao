// 群里 @ 到我，Bot 页面这一边（知识库设计稿 2026-12-11「群里 @ 到真人」第一步）：按群主那台给的 mentionLog 算未读和「@我」，
// 只对带 mentions 标记的共享群在后台订群主那台（不主动探），
// 新来的 @ 弹系统通知（2 分钟内合一条、关了通知或夜里不弹、超了「@所有人」次数的不弹），打开群就清，点通知跳到那条。
//
//   node --test scripts/bot/mention-notify.test.mjs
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

const { mentionCounts, mentionAlert, mentionNotice, mentionNight, createMentionWatch, installMentions, phoneMentionNotify, locateItem, chatLocate, MENTION_MERGE_MS } = loadClient().__test;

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
const t = (key, vars = {}) => ({ "mention.title": `${vars.name} 在『${vars.room}』@ 了你`, "mention.titleMany": `${vars.name} 在『${vars.room}』@ 了你 ${vars.n} 次`, "event.someone": "有人" })[key] ?? key;
/** 本地时间某天的几点几分。 */
const at = (hour, minute = 0) => new Date(2026, 11, 11, hour, minute).getTime();

const LOG = [
  { seq: 1, by: "a1" },
  { seq: 2, to: ["a1"], who: "小巧", text: "@沈启明 东华纺织周一调试", time: 100 },
  { seq: 3, user: true },
  { seq: 4, to: ["a3"], who: "小巧", text: "@知足 看下", time: 200 },
];

test("mentionCounts：看到的之后，别人说的算未读、@ 到我的单列；自己写的不算（成员按 by，群主按 user）", () => {
  const member = mentionCounts(LOG, "a1", 0);
  assert.equal(member.unread, 3);
  assert.deepEqual(member.atMe.map((entry) => entry.seq), [2]);
  assert.deepEqual(mentionCounts(LOG, "a1", 2), { unread: 2, atMe: [] });
  const owner = mentionCounts([{ seq: 1, user: true, to: ["o"] }, { seq: 2, by: "a1", to: ["o"], text: "@王总" }], "o", 0, true);
  assert.deepEqual(owner.atMe.map((entry) => entry.seq), [2]);
  assert.equal(owner.unread, 1);
  assert.deepEqual(mentionCounts(undefined, "a1"), { unread: 0, atMe: [] });
});

test("mentionAlert：2 分钟内合成一条（数次数）；关了通知、夜里、正在看、quiet 的都不弹", () => {
  const entry = (seq, extra = {}) => ({ seq, to: ["a1"], who: "小巧", text: `第${seq}条`, ...extra });
  const first = mentionAlert([entry(1)], undefined, { now: at(10) });
  assert.deepEqual(first.notify, { count: 1, entry: entry(1) });
  const second = mentionAlert([entry(2), entry(3)], first.last, { now: at(10, 1) });
  assert.equal(second.notify.count, 3, "合成「@ 了你 3 次」");
  assert.equal(second.notify.entry.seq, 3, "正文是最新那条");
  const later = mentionAlert([entry(4)], second.last, { now: at(10) + MENTION_MERGE_MS + 1 });
  assert.equal(later.notify.count, 1, "过了 2 分钟重新数");
  assert.equal(mentionAlert([entry(5)], undefined, { now: at(10), muted: true }).notify, null);
  assert.equal(mentionAlert([entry(5)], undefined, { now: at(10), viewing: true }).notify, null);
  assert.equal(mentionAlert([entry(5)], undefined, { now: at(22, 30) }).notify, null, "22:00 以后");
  assert.equal(mentionAlert([entry(5)], undefined, { now: at(7, 59) }).notify, null, "8:00 以前");
  assert.equal(mentionAlert([entry(5, { quiet: true })], undefined, { now: at(10) }).notify, null, "超了「@所有人」次数");
  assert.equal(mentionNight(at(8)), false);
  assert.equal(mentionNight(at(21, 59)), false);
  assert.deepEqual(mentionNotice(t, entry(2), "自动化", 1), { title: "小巧 在『自动化』@ 了你", body: "第2条" });
  assert.equal(mentionNotice(t, entry(2), "自动化", 3).title, "小巧 在『自动化』@ 了你 3 次");
});

/** 一个看着的群：notify 记下发了什么。 */
function watching({ clock = at(10) } = {}) {
  const sent = [];
  const saved = [];
  let now = clock;
  const watch = createMentionWatch({ notify: (key, payload) => (sent.push({ key, ...payload }), true), now: () => now, save: (value) => saved.push(value) });
  const push = (log, extra = {}) => watch.update({ viewId: "share:s1", chatId: "r1", title: "自动化", account: "a1", log, t, ...extra });
  return { watch, sent, saved, push, tick: (ms) => (now += ms), setNow: (value) => (now = value) };
}

test("createMentionWatch：第一次读到的只记未读和「@我」不弹；之后新来的弹，点开定位到那条；打开群就清", () => {
  const w = watching();
  w.push(LOG.slice(0, 2));
  assert.deepEqual(w.watch.state.getSnapshot().rooms["share:s1"], { unread: 1, atMe: 1 }, "自己（a1）写的不算未读");
  assert.equal(w.sent.length, 0, "打开 Qiao 前就有的不弹");
  w.push([...LOG.slice(0, 2), { seq: 5, to: ["a1"], who: "沈总", text: "@沈启明 再看下", time: 500 }]);
  assert.equal(w.sent.length, 1);
  assert.deepEqual(w.sent[0], { key: "mention:share:s1", title: "沈总 在『自动化』@ 了你", body: "@沈启明 再看下", target: { kind: "mention", id: "share:s1", chat: "r1", at: { sessionId: "r1", seq: -1, time: 500, text: "@沈启明 再看下" } } });
  assert.deepEqual(w.watch.state.getSnapshot().rooms["share:s1"], { unread: 2, atMe: 2 });
  // 2 分钟内又一条：同一个 id，「2 次」
  w.tick(30_000);
  w.push([...LOG.slice(0, 2), { seq: 5, to: ["a1"], text: "x" }, { seq: 6, to: ["a1"], who: "小巧", text: "第三条" }]);
  assert.equal(w.sent.length, 2);
  assert.equal(w.sent[1].key, "mention:share:s1");
  assert.equal(w.sent[1].title, "小巧 在『自动化』@ 了你 2 次");
  // 打开这个群：看到最后一条，未读和「@我」都清，存进 ui-prefs
  w.push([...LOG.slice(0, 2), { seq: 5, to: ["a1"] }, { seq: 6, to: ["a1"] }], { viewing: true });
  assert.deepEqual(w.watch.state.getSnapshot().rooms["share:s1"], { unread: 0, atMe: 0 });
  assert.deepEqual(w.saved.at(-1), { seen: { "share:s1": 6 }, muted: {} });
  // 开着群、窗口在前台时新来的：不弹，直接算看过
  w.push([{ seq: 7, to: ["a1"], text: "y" }], { viewing: true });
  assert.equal(w.sent.length, 2);
  assert.deepEqual(w.watch.state.getSnapshot().rooms["share:s1"], { unread: 0, atMe: 0 });
});

test("createMentionWatch：关了这个群的通知只记未读和「@我」；夜里不弹；群主那台没有 mentionLog 时什么都不算", () => {
  const w = watching();
  w.push([{ seq: 1 }]);
  w.watch.setMuted("share:s1", true);
  assert.deepEqual(w.saved.at(-1), { seen: {}, muted: { "share:s1": true } });
  w.push([{ seq: 1 }, { seq: 2, to: ["a1"], text: "a" }]);
  assert.equal(w.sent.length, 0);
  assert.deepEqual(w.watch.state.getSnapshot().rooms["share:s1"], { unread: 2, atMe: 1 });
  w.watch.setMuted("share:s1", false);
  w.setNow(at(23));
  w.push([{ seq: 1 }, { seq: 2, to: ["a1"] }, { seq: 3, to: ["a1"], text: "b" }]);
  assert.equal(w.sent.length, 0, "夜里");
  assert.equal(w.watch.state.getSnapshot().rooms["share:s1"].atMe, 2);
  w.push(undefined);
  assert.equal(w.watch.state.getSnapshot().rooms["share:s1"], undefined, "没有 mentionLog：不画");
  // 上次启动存下的看到哪里、关了哪个群
  const again = watching();
  again.watch.adopt({ seen: { "share:s1": 2 }, muted: { "share:s1": true } });
  again.push([{ seq: 1 }, { seq: 2, to: ["a1"] }, { seq: 3 }]);
  assert.deepEqual(again.watch.state.getSnapshot().rooms["share:s1"], { unread: 1, atMe: 0 });
  assert.equal(again.watch.muted("share:s1"), true);
});

/** 本机（群主 o）一个群 r9；别人（老王 d1）共享给本机的群 r1。群主那台的团队：remoteRoster，读它要有人 retain。 */
function installed() {
  const listeners = [];
  globalThis.window = { addEventListener: (name, fn) => listeners.push([name, fn]), removeEventListener: () => {} };
  const roster = source({ ready: true, rooms: [{ id: "r9", name: "运营", mentionLog: [{ seq: 1, by: "a1", to: ["o"], who: "沈启明", text: "@王总 好了", time: 9 }] }] });
  const shareList = [
    { id: "s0", side: "owner", status: "active", roomId: "r9", owner: { account: "o", name: "王总", device: { id: "me" } }, member: { account: "a1" } },
    { id: "s1", side: "member", status: "active", roomId: "r1", title: "自动化", owner: { account: "x", name: "老王", device: { id: "d1", online: true } }, member: { account: "o" } },
  ];
  const shares = { state: source({ list: shareList }), retain: () => () => {} };
  const remoteRoster = source({ ready: false, roomsById: {} });
  const counts = { retained: 0, reads: 0 };
  // 后台读那台只能经 retain（或 peekTeam，这里有人调就记一笔）。
  const devices = { teamOf: () => ({ roster: remoteRoster, retain: () => (counts.retained += 1, () => (counts.retained -= 1)) }), peekTeam: async () => (counts.reads += 1, { value: {} }) };
  const view = source({ id: null });
  const opened = [];
  const env = { shares, devices, view, open: (id) => opened.push(id) };
  const mode = source("agent");
  const sent = [];
  const watch = createMentionWatch({ notify: (key, payload) => (sent.push({ key, ...payload }), true), now: () => at(10) });
  installMentions({ effect: () => {} }, { t, team: { roster }, env, mode, watch, away: () => true });
  return { listeners, shares, shareList, remoteRoster, counts, view, opened, mode, sent, watch };
}
const marked = (log) => ({ ready: true, roomsById: { r1: { id: "r1", share: { role: "member", mentions: true }, mentionLog: log } } });

test("installMentions：本机的群按本机发出的邀请认账号（同事 @ 群主）；共享群带 mentions 标记才在后台订着；点通知打开群、定位到那条", async () => {
  const before = globalThis.window;
  try {
    const w = installed();
    assert.deepEqual(w.watch.state.getSnapshot().rooms.r9, { unread: 0, atMe: 1 }, "群主：同事 @ 了我，未读照旧按 tails");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(w.counts, { retained: 0, reads: 0 }, "没读到过的群不主动去读");
    // 用户打开过群页（页面自己 retain 读到了），那边带着标记：从此后台订着
    w.remoteRoster.set(marked([{ seq: 1 }]));
    assert.equal(w.counts.retained, 1);
    w.remoteRoster.set(marked([{ seq: 1 }, { seq: 2, to: ["o"], who: "小巧", text: "@王总 你看", time: 20 }]));
    assert.equal(w.sent.length, 1);
    assert.equal(w.sent[0].target.id, "share:s1");
    assert.deepEqual(w.watch.state.getSnapshot().rooms["share:s1"], { unread: 2, atMe: 1 });
    const click = w.listeners.find(([name]) => name === "qiao:notification-click")[1];
    click({ detail: w.sent[0].target });
    assert.equal(w.mode.getSnapshot(), "bot");
    assert.deepEqual(w.opened, ["share:s1"]);
    assert.equal(chatLocate.getSnapshot().id, "r1");
    assert.equal(chatLocate.getSnapshot().at.text, "@王总 你看");
    w.view.set({ id: "share:s1" });
    assert.deepEqual(w.watch.state.getSnapshot().rooms["share:s1"], { unread: 0, atMe: 0 }, "打开了就清");
    chatLocate.set(null);
  } finally {
    globalThis.window = before;
  }
});

test("installMentions：群主关了轻框架（标记没了）放开；群删了、不再共享给本机也放开；全程不主动探", async () => {
  const before = globalThis.window;
  try {
    const off = installed();
    off.remoteRoster.set({ ready: true, roomsById: { r1: { id: "r1", share: { role: "member" } } } });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(off.counts, { retained: 0, reads: 0 }, "群主那台轻框架关：零后台请求");
    assert.equal(off.watch.state.getSnapshot().rooms["share:s1"], undefined);

    const w = installed();
    w.remoteRoster.set(marked([{ seq: 1 }]));
    assert.equal(w.counts.retained, 1, "开：订着");
    w.remoteRoster.set({ ready: true, roomsById: { r1: { id: "r1", share: { role: "member" } } } });
    assert.equal(w.counts.retained, 0, "关回去：放开");
    assert.equal(w.watch.state.getSnapshot().rooms["share:s1"], undefined);
    w.remoteRoster.set(marked([{ seq: 1 }]));
    assert.equal(w.counts.retained, 1);
    w.remoteRoster.set({ ready: true, roomsById: {} });
    assert.equal(w.counts.retained, 0, "群在那边没了：放开");
    w.remoteRoster.set(marked([{ seq: 1 }]));
    assert.equal(w.counts.retained, 1);
    w.shares.state.set({ list: w.shareList.filter((share) => share.id !== "s1") });
    assert.equal(w.counts.retained, 0, "不再共享给本机：放开");
    assert.equal(w.watch.state.getSnapshot().rooms["share:s1"], undefined);
    assert.equal(w.counts.reads, 0);
  } finally {
    globalThis.window = before;
  }
});

test("locateItem：按 @ 那条开头的字对上群聊里的那条（群记录的 seq 不是聊天的 seq）", () => {
  const items = [
    { kind: "bot", seq: 10, time: 1000, text: "前一条" },
    { kind: "bot", seq: 11, time: 2000, text: "@沈启明 东华纺织\n周一调试" },
    { kind: "bot", seq: 12, time: 2500, text: "后一条" },
  ];
  const found = locateItem(items, { sessionId: "r1", seq: -1, time: 3000, text: "@沈启明 东华纺织 周一调试" }, { roomId: "r1" });
  assert.equal(found.item.seq, 11);
  // 还没读到：往前读
  assert.deepEqual(locateItem(items.slice(2), { sessionId: "r1", seq: -1, time: 3000, text: "@沈启明 东华纺织" }, { roomId: "r1", more: true }), { item: null, done: false });
});

// ── 第二步：知识库经中转来的「@ 了你」（不带正文）、开关同步到知识库、打开时滚到最新的 @ ──

test("createMentionWatch.relay：没订着的群记「@我」和未读、弹一条；count > 1 是合并后的次数更新，只补数不再弹；订着的群不管（第一步弹过）", () => {
  const sent = [];
  const watch = createMentionWatch({ notify: () => assert.fail("第一步的通知"), notifyRelay: (key, payload) => (sent.push({ key, ...payload }), true), now: () => at(10) });
  const relay = (extra = {}) => watch.relay({ viewId: "share:s1", chatId: "r1", title: "自动化", sender: "小巧", t, ...extra });
  assert.equal(relay(), true);
  assert.deepEqual(watch.state.getSnapshot().rooms["share:s1"], { unread: 1, atMe: 1 });
  assert.deepEqual(sent, [{ key: "mention:share:s1", title: "小巧 在『自动化』@ 了你", body: "", target: { kind: "mention", id: "share:s1", chat: "r1" } }]);
  relay({ count: 2 });
  relay({ count: 3 });
  assert.deepEqual(watch.state.getSnapshot().rooms["share:s1"], { unread: 3, atMe: 3 });
  assert.equal(sent.length, 1, "合并的更新不再弹");
  // 读到群记录（第一步订上了）：以记录为准，中转的不再算，也不再弹
  watch.update({ viewId: "share:s1", chatId: "r1", title: "自动化", account: "a1", log: [{ seq: 1, to: ["a1"], text: "x" }], t });
  assert.deepEqual(watch.state.getSnapshot().rooms["share:s1"], { unread: 1, atMe: 1 });
  assert.equal(relay(), false);
  assert.equal(sent.length, 1);
  // 群主这边（同事 @ 了我、群在本账号别的电脑上）：只算「@我」，点了先切到那台
  relay({ viewId: "r9", chatId: "r9", owner: true, device: "d9" });
  assert.deepEqual(watch.state.getSnapshot().rooms.r9, { unread: 0, atMe: 1 });
  assert.equal(sent.at(-1).target.device, "d9");
  // 关了通知、夜里、正在看：只记
  watch.setMuted("share:s2", true);
  relay({ viewId: "share:s2" });
  relay({ viewId: "share:s3", looking: true });
  assert.equal(sent.length, 2);
  assert.equal(watch.state.getSnapshot().rooms["share:s2"].atMe, 1);
  // 开着这个群（手机群页 hold）：算看过
  const release = watch.hold("share:s2");
  assert.equal(watch.state.getSnapshot().rooms["share:s2"], undefined);
  assert.equal(relay({ viewId: "share:s2" }), false, "开着时来的不记");
  release();
  // drop：订不着了留着中转记下的；不再共享（all）才丢
  relay({ viewId: "share:s4" });
  watch.drop("share:s4");
  assert.equal(watch.state.getSnapshot().rooms["share:s4"].atMe, 1);
  watch.drop("share:s4", { all: true });
  assert.equal(watch.state.getSnapshot().rooms["share:s4"], undefined);
});

/** installed() 加上第二步：shares 能收中转的 mention、能 mute。 */
function installedRelay() {
  const listeners = [];
  globalThis.window = { addEventListener: (name, fn) => listeners.push([name, fn]), removeEventListener: () => {} };
  const roster = source({ ready: true, rooms: [] });
  const shareList = [
    { id: "s1", side: "member", status: "active", roomId: "r1", title: "自动化", owner: { account: "x", name: "老王", device: { id: "d1", online: true } }, member: { account: "o" } },
    { id: "s8", side: "owner", status: "active", roomId: "r8", title: "运营", owner: { account: "o", name: "王总", device: { id: "d8" } }, member: { account: "a1" } },
    { id: "s9", side: "owner", status: "active", roomId: "r9", title: "本机的群", owner: { account: "o", name: "王总", device: { id: "me" } }, member: { account: "a1" } },
  ];
  const mentionFns = new Set();
  const muted = [];
  const shares = { state: source({ device: "me", list: shareList }), retain: () => () => {}, onMention: (fn) => (mentionFns.add(fn), () => mentionFns.delete(fn)), mute: async (id, value) => { muted.push([id, value]); } };
  const remoteRoster = source({ ready: false, roomsById: {} });
  const devices = { teamOf: () => ({ roster: remoteRoster, retain: () => () => {} }), select: (id) => selected.push(id) };
  const selected = [];
  const view = source({ id: null });
  const opened = [];
  const env = { shares, devices, view, open: (id) => opened.push(id) };
  const mode = source("agent");
  const sent = [];
  const watch = createMentionWatch({ notify: (key, payload) => (sent.push({ via: "log", key, ...payload }), true), notifyRelay: (key, payload) => (sent.push({ via: "relay", key, ...payload }), true), now: () => at(10) });
  installMentions({ effect: () => {} }, { t, team: { roster }, env, mode, watch, away: () => true });
  const mention = (data) => { for (const fn of mentionFns) fn(data); };
  return { listeners, shares, remoteRoster, view, opened, selected, mode, sent, watch, mention, muted };
}

test("installMentions 第二步：中转来的 @ 按邀请认群，记未读、弹一条；订着的群不重复弹；本机自己的群不管；点了打开、读到记录后滚到最新的 @", async () => {
  const before = globalThis.window;
  try {
    const w = installedRelay();
    w.mention({ shareId: "s1", room: "自动化", sender: "小巧", count: 1, at: 1 });
    assert.deepEqual(w.watch.state.getSnapshot().rooms["share:s1"], { unread: 1, atMe: 1 });
    assert.equal(w.sent.length, 1);
    assert.equal(w.sent[0].via, "relay");
    w.mention({ shareId: "nope", sender: "小巧" });
    w.mention({ shareId: "s9", sender: "沈启明" });
    assert.equal(w.watch.state.getSnapshot().rooms.r9, undefined, "群在本机：第一步管");
    w.mention({ shareId: "s8", sender: "沈启明" });
    assert.deepEqual(w.watch.state.getSnapshot().rooms.r8, { unread: 0, atMe: 1 });
    // 点通知：打开、等群记录来了定位到最新那条 @ 我
    const click = w.listeners.find(([name]) => name === "qiao:notification-click")[1];
    click({ detail: w.sent[0].target });
    assert.deepEqual(w.opened, ["share:s1"]);
    w.remoteRoster.set(marked([{ seq: 1 }, { seq: 2, to: ["o"], who: "小巧", text: "@王总 周一调试", time: 50 }, { seq: 3, by: "x" }]));
    assert.equal(chatLocate.getSnapshot().id, "r1");
    assert.equal(chatLocate.getSnapshot().at.text, "@王总 周一调试");
    chatLocate.set(null);
    // 现在订着：同一条再经中转来，不再弹（第一步已经按记录算过）
    const count = w.sent.length;
    w.remoteRoster.set(marked([{ seq: 1 }, { seq: 2, to: ["o"], text: "a" }, { seq: 3, by: "x" }, { seq: 4, to: ["o"], who: "小巧", text: "又一条", time: 60 }]));
    w.mention({ shareId: "s1", sender: "小巧", count: 1 });
    assert.equal(w.sent.length, count + 1, "只有第一步那一条");
    assert.equal(w.sent.at(-1).via, "log");
    // 别的电脑上的群：点了先切过去
    click({ detail: w.sent.find((entry) => entry.target.id === "r8").target });
    assert.deepEqual(w.selected, ["d8"]);
  } finally {
    globalThis.window = before;
  }
});

test("installMentions 第二步：「有人 @ 我时通知」同步到知识库；知识库那边的值带回来时只改本机，不回写", async () => {
  const before = globalThis.window;
  try {
    const w = installedRelay();
    w.watch.setMuted("share:s1", true);
    assert.deepEqual(w.muted, [["s1", true]]);
    w.watch.setMuted("r8", true);
    assert.equal(w.muted.length, 1, "本机的群没有知识库开关");
    await new Promise((resolve) => setTimeout(resolve, 0));
    // 别的设备打开了：邀请带 muted: false
    w.shares.state.set((value) => ({ ...value, list: value.list.map((share) => (share.id === "s1" ? { ...share, muted: false } : share)) }));
    assert.equal(w.watch.muted("share:s1"), false);
    assert.equal(w.muted.length, 1, "不回写");
  } finally {
    globalThis.window = before;
  }
});

test("手机上中转来的 @ 的本地通知：点了打开 share:<邀请 id>（群主那边的群也按邀请认电脑，不开错）", async () => {
  const before = globalThis.window;
  const native = globalThis.QiaoNative;
  const shown = [];
  globalThis.QiaoNative = { call: async (method, args) => shown.push([method, args]) };
  try {
    const w = installedRelay();
    const phone = createMentionWatch({ notifyRelay: phoneMentionNotify, now: () => at(10) });
    phone.relay({ viewId: "r8", chatId: "r8", title: "运营", sender: "沈启明", owner: true, device: "d8", open: "share:s8", t });
    phone.relay({ viewId: "share:s1", chatId: "r1", title: "自动化", sender: "小巧", open: "share:s1", t });
    assert.deepEqual(shown.map(([method, args]) => [method, args.target.id]), [["notify.show", "share:s8"], ["notify.show", "share:s1"]]);
    // installMentions 给的 open 就是那条邀请
    w.mention({ shareId: "s8", sender: "沈启明" });
    assert.equal(w.sent.at(-1).target.open, "share:s8");
  } finally {
    globalThis.window = before;
    globalThis.QiaoNative = native;
  }
});
