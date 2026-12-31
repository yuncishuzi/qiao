// dsh-qiao-desktop: the quick box's sessions (lib/quick-sessions.js) and the 「快捷输入」 page (client.js).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/quick-sessions.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { createQuickPlace, hideQuick, hiddenCall, digest, ownWords, quickHistory, quickItems, quickTitle, cleanQuick, createEntryPrefs, quickRoute, sessionEvents, lastEventAt, KEEP_MS, HISTORY_PAGE, CLEAN_MAX, PHONE_PEERS } = await import(join(PLUGIN, "lib/quick-sessions.js"));
const { earlyMessage, finalMessage, progressMessage } = await import(join(PLUGIN, "lib/listen.js"));

const DIR = "/home/u/.dsh/qiao-desktop/quick";
const workspaces = () => [
  { id: "wq", path: DIR, title: "快捷输入", sessionIds: ["q1", "q2", "q3"] },
  { id: "wp", path: "/home/u/proj", title: "项目", sessionIds: ["p1", "q3"] },
];
const placeOf = (list = workspaces(), headers = {}, pinned = []) => createQuickPlace({ registry: () => ({ list: () => list, pinnedSessionIds: pinned }), dir: DIR, headerOf: (id) => headers[id] });

test("place: the quick project, its sessions, and sessions in the quick folder; moved ones are not", () => {
  const place = placeOf(workspaces(), { loose: { cwd: DIR }, sub: { cwd: `${DIR}/` }, other: { cwd: "/tmp" } });
  assert.equal(place.workspace("wq"), true);
  assert.equal(place.workspace("wp"), false);
  assert.equal(place.session("q1"), true);
  // Listed by another project too: the user moved it there.
  assert.equal(place.session("q3"), false);
  assert.equal(place.session("p1"), false);
  // Made by folder alone (the project was deleted): its header says where.
  assert.equal(place.session("loose"), true);
  assert.equal(place.session("sub"), true);
  assert.equal(place.session("other"), false);
  assert.equal(place.session("unknown"), false);
  // A list row gives its own cwd.
  assert.equal(place.session("row", DIR), true);
  assert.equal(place.session("row", "/tmp"), false);
  // No registry yet: only the folder counts.
  const bare = createQuickPlace({ registry: () => null, dir: DIR });
  assert.equal(bare.workspace("wq"), false);
  assert.equal(bare.session("x", DIR), true);
});

/** A dsh service whose method reads `this.ctx.invocation`, as remoteAccess does. */
function fakeAccess() {
  class Access {
    constructor() { this.ctx = { invocation: undefined }; }
    allows() { return true; }
  }
  return new Access();
}
const within = (access, namespace, method, run) => {
  access.ctx.invocation = { request: { namespace, method, args: {} } };
  try { return run(); } finally { access.ctx.invocation = undefined; }
};

test("hide: the sidebar's two lists leave the quick project out; opening, search and the host still see it", () => {
  const access = fakeAccess();
  const sent = [];
  const gateway = { broadcastRemoteEvent(frame) { sent.push(frame.event); return "sent"; } };
  const place = placeOf(workspaces(), { fresh: { cwd: DIR } });
  const undo = hideQuick({ remoteAccess: access, gateway, place });
  assert.equal(within(access, "workspace", "follow", () => access.allows({ kind: "workspace", id: "wq" })), false);
  assert.equal(within(access, "workspace", "follow", () => access.allows({ kind: "workspace", id: "wp" })), true);
  assert.equal(within(access, "session", "list", () => access.allows({ kind: "session", id: "q1" })), false);
  assert.equal(within(access, "session", "list", () => access.allows({ kind: "session", id: "p1" })), true);
  assert.equal(within(access, "session", "list", () => access.allows({ kind: "session", id: "q3" })), true, "moved to another project");
  for (const [ns, m] of [["session", "search"], ["session", "control"], ["session", "follow"], ["session", "page"]]) {
    assert.equal(within(access, ns, m, () => access.allows({ kind: "session", id: "q1" })), true, `${ns}/${m}`);
  }
  assert.equal(access.allows({ kind: "session", id: "q1" }), true, "host calls are no Remote calls");
  assert.equal(hiddenCall({ ctx: { invocation: { request: { namespace: "session", method: "list" } } } }), true);
  assert.equal(hiddenCall({ ctx: {} }), false);
  // A new quick session is not announced to the page (it would show as ungrouped); others are.
  assert.equal(gateway.broadcastRemoteEvent({ event: "api-session/added", args: [{ sessionId: "fresh" }] }), undefined);
  assert.equal(gateway.broadcastRemoteEvent({ event: "api-session/added", args: [{ sessionId: "made", cwd: DIR }] }), undefined);
  assert.equal(gateway.broadcastRemoteEvent({ event: "api-session/added", args: [{ sessionId: "p1", cwd: "/home/u/proj" }] }), "sent");
  assert.equal(gateway.broadcastRemoteEvent({ event: "api-session/status", args: ["fresh", true] }), "sent", "the open session still hears its state");
  undo();
  assert.equal(within(access, "workspace", "follow", () => access.allows({ kind: "workspace", id: "wq" })), true);
  assert.equal(Object.hasOwn(access, "allows"), false, "put back as it was");
  assert.equal(gateway.broadcastRemoteEvent({ event: "api-session/added", args: [{ sessionId: "fresh" }] }), "sent");
});

test("hide: taking it off leaves another plugin's wrapper on top in place", () => {
  const access = fakeAccess();
  const gateway = { broadcastRemoteEvent: () => "sent" };
  const undo = hideQuick({ remoteAccess: access, gateway, place: placeOf() });
  const ours = access.allows;
  let theirs = 0;
  access.allows = function (resource) { theirs += 1; return ours.call(this, resource); };
  undo();
  assert.equal(within(access, "workspace", "follow", () => access.allows({ kind: "workspace", id: "wq" })), true, "ours passes through");
  assert.equal(theirs, 1, "theirs still runs");
  const warned = [];
  hideQuick({ remoteAccess: {}, gateway: {}, place: placeOf(), warn: (m) => warned.push(m) })();
  assert.equal(warned.length, 2);
});

test("hide: a pinned quick session stays in the sidebar; the phone's calls see every quick session", () => {
  const access = fakeAccess();
  const gateway = { broadcastRemoteEvent: () => "sent" };
  const undo = hideQuick({ remoteAccess: access, gateway, place: placeOf(workspaces(), {}, ["q2"]) });
  assert.equal(within(access, "session", "list", () => access.allows({ kind: "session", id: "q1" })), false);
  assert.equal(within(access, "session", "list", () => access.allows({ kind: "session", id: "q2" })), true, "pinned");
  // dsh-qiao-remote registers its Peers; a call through one of them is the phone's.
  const phone = {};
  const desk = {};
  const before = globalThis[PHONE_PEERS];
  globalThis[PHONE_PEERS] = new WeakSet([phone]);
  try {
    const call = (peer) => {
      access.ctx.invocation = { peer, request: { namespace: "session", method: "list", args: {} } };
      try { return access.allows({ kind: "session", id: "q1" }); } finally { access.ctx.invocation = undefined; }
    };
    assert.equal(call(phone), true, "the phone lists it (and can title its notices)");
    assert.equal(call(desk), false, "the desktop sidebar does not");
    assert.equal(hiddenCall({ ctx: { invocation: { peer: phone, request: { namespace: "workspace", method: "follow" } } } }), false);
  } finally {
    globalThis[PHONE_PEERS] = before;
  }
  undo();
});

test("place: one index per run of synchronous code, so a sidebar list does not rebuild it for every row", async () => {
  let lists = 0;
  let current = workspaces();
  const place = createQuickPlace({ registry: () => ({ list: () => { lists += 1; return current; }, pinnedSessionIds: [] }), dir: DIR });
  for (let i = 0; i < 50; i++) place.session("q1");
  place.workspace("wq");
  place.pinned("q1");
  assert.equal(lists, 1);
  // The next run sees changes (a session moved to another project).
  current = [{ id: "wq", path: DIR, sessionIds: [] }, { id: "wp", path: "/home/u/proj", sessionIds: ["q1"] }];
  await Promise.resolve();
  assert.equal(place.session("q1"), false);
  assert.equal(lists, 2);
});

// qiao-bot's Agent-mode separation wraps the same two methods (qiao/agent-separation.js replaceMethod).
const { replaceMethod } = await import(join(ROOT, "internal/app/plugins/qiao-bot/qiao/agent-separation.js"));
test("hide: stacked with qiao-bot's layer, either one comes off first, in either order of putting on, and the other keeps working", () => {
  const hidesBot = (access) => replaceMethod(access, "allows", (allows) => function (resource) {
    if (this.ctx.invocation !== undefined && resource?.id === "bot1") return false;
    return allows.call(this, resource);
  });
  const hidesQuick = (access) => hideQuick({ remoteAccess: access, gateway: { broadcastRemoteEvent: () => "sent" }, place: placeOf() });
  const sees = (access, id) => within(access, "session", "list", () => access.allows({ kind: "session", id }));
  for (const botFirst of [true, false]) {
    for (const botOffFirst of [true, false]) {
      const access = fakeAccess();
      const offs = {};
      if (botFirst) { offs.bot = hidesBot(access); offs.quick = hidesQuick(access); } else { offs.quick = hidesQuick(access); offs.bot = hidesBot(access); }
      const label = `${botFirst ? "bot" : "quick"} on first, ${botOffFirst ? "bot" : "quick"} off first`;
      assert.deepEqual([sees(access, "bot1"), sees(access, "q1"), sees(access, "p1")], [false, false, true], label);
      const [first, second] = botOffFirst ? ["bot", "quick"] : ["quick", "bot"];
      offs[first]();
      assert.equal(sees(access, "bot1"), first === "bot", `${label}: bot1 after ${first} came off`);
      assert.equal(sees(access, "q1"), first === "quick", `${label}: q1 after ${first} came off`);
      offs[second]();
      assert.deepEqual([sees(access, "bot1"), sees(access, "q1")], [true, true], `${label}: both off`);
    }
  }
});

const ev = (type, data, time = 0) => ({ type, time, data });
const user = (text, time = 1) => ev("user/message", { role: "user", source: { kind: "user", rpcId: "r" }, content: [{ type: "text", text }] }, time);
const answer = (text) => ev("assistant/message", { message: { content: [{ type: "reasoning", text: "想" }, { type: "text", text }, { type: "tool-call", name: "desktop" }] } });

test("digest: what the user said and how it ended, without what the host added", () => {
  assert.equal(ownWords("打开飞书\n[Qiao] 「星晨」可能是「星辰」"), "打开飞书");
  assert.equal(ownWords("[Qiao] 刚才已经直接试过"), "");
  const got = digest([
    user(earlyMessage("给张三发", ""), 100),
    user(progressMessage("给张三发明天见", "")),
    user(finalMessage("给张三发明天见吧", false)),
    answer("在发"),
    answer("发好了"),
    ev("turn/end", { reason: { kind: "completed" } }),
    ev("user/message", { source: { kind: "schedule" }, content: [{ type: "text", text: "定时提醒" }] }),
    user("再发一遍\n[Qiao] 备注"),
    ev("command/run", { name: "do", args: "把窗口放左边" }),
    ev("command/done", { kind: "success", text: "放好了" }),
  ]);
  assert.deepEqual(got.asks, ["给张三发明天见吧", "再发一遍", "把窗口放左边"]);
  assert.equal(got.reply, "放好了");
  assert.equal(got.at, 100);
  assert.equal(got.failed, false);
  // 「就是上面这句」: the last words heard; stopped turns read as failed.
  const same = digest([user(earlyMessage("打开飞书", "")), user(finalMessage("打开飞书", true)), ev("turn/end", { reason: { kind: "cancelled" } })]);
  assert.deepEqual(same.asks, ["打开飞书"]);
  assert.equal(same.failed, true);
  // Half a sentence and nothing more (the user stopped talking): still shown.
  assert.deepEqual(digest([user(earlyMessage("打开", ""))]).asks, ["打开"]);
  assert.deepEqual(digest([ev("command/done", { kind: "error", text: "没做成" })]), { asks: [], reply: "没做成", at: 0, failed: true });
  // 宿主做到一半交给大模型：那句「先停下了」不是这件的结局
  const over = [ev("command/run", { name: "do", args: "关掉表格" }), ev("command/done", { kind: "error", text: "你又说了一句，先停下了" }), ev("user/message", { source: { kind: "user", rpcId: "h1" }, content: [{ type: "text", text: "关掉表格" }] })];
  assert.deepEqual([digest(over).reply, digest(over).failed], ["", false]);
  assert.equal(digest([...over, ev("turn/end", { reason: { kind: "aborted" } })]).reply, "");
});

/** Rows as sessionController.list gives them. */
const row = (sessionId, updatedAt, extra = {}) => ({ sessionId, updatedAt, cwd: DIR, running: false, ...extra });

test("history: oldest to newest, a page at a time, without incognito, archived, deleted, sub-agent or moved ones", async () => {
  const items = [
    row("q1", 1_000), row("q2", 3_000, { running: true }), row("ghost", 2_000), row("arch", 2_500), row("gone", 2_600),
    row("child", 2_700, { parentSessionId: "q1", origin: "subagent" }), row("q3", 2_800), row("p1", 2_900, { cwd: "/home/u/proj" }), row("blank", 2_950),
  ];
  const events = { q1: [user("打开飞书", 900), answer("飞书打开了")], q2: [user("搜索一下多维表格", 2_990)], ghost: [user("私事")], blank: [] };
  const read = [];
  const deps = {
    items: async () => items, place: placeOf([{ id: "wq", path: DIR, sessionIds: ["q1", "q2", "ghost", "arch", "gone", "blank"] }, { id: "wp", path: "/home/u/proj", sessionIds: ["p1", "q3"] }]),
    archived: () => new Set(["arch"]), deleted: () => new Set(["gone"]), incognito: (id) => id === "ghost",
    events: async (id) => { read.push(id); return events[id] ?? []; },
  };
  const got = await quickHistory(deps);
  assert.deepEqual(got.items.map((i) => i.sessionId), ["q1", "q2"]);
  assert.deepEqual(got.items[0], { sessionId: "q1", at: 900, updatedAt: 1_000, asks: ["打开飞书"], reply: "飞书打开了", running: false, failed: false });
  assert.equal(got.items[1].running, true);
  assert.equal(got.more, false);
  assert.ok(!read.includes("ghost"), "an incognito session is not even read");

  // Paging: the newest HISTORY_PAGE first, then the ones before the cursor.
  const many = Array.from({ length: HISTORY_PAGE + 5 }, (_, i) => row(`s${i}`, 10_000 + i));
  const pages = { ...deps, items: async () => many, place: placeOf([]), archived: () => new Set(), deleted: () => new Set(), events: async (id) => [user(id)] };
  const first = await quickHistory(pages);
  assert.equal(first.items.length, HISTORY_PAGE);
  assert.equal(first.items.at(-1).sessionId, `s${HISTORY_PAGE + 4}`);
  assert.equal(first.more, true);
  const second = await quickHistory(pages, first.cursor);
  assert.deepEqual(second.items.map((i) => i.sessionId), ["s0", "s1", "s2", "s3", "s4"]);
  assert.equal(second.more, false);
});

test("sessionEvents reads the latest messages without waking the session", async () => {
  const asked = [];
  const controller = { page: async (request) => { asked.push(request); return { records: [{ type: "event", event: user("a") }], hasMore: false }; } };
  const got = await sessionEvents(controller, "q1");
  assert.equal(got[0].type, "user/message");
  assert.deepEqual(asked[0].address, { kind: "session", sessionId: "q1" });
  assert.equal(asked[0].throughSeq, undefined);
});

/** Headers as dsh-qiao-sessions reads them (sessionPersistence.list), from list rows. */
const headersOf = (rows) => rows.map((r) => ({ id: r.sessionId, createdAt: r.createdAt ?? r.updatedAt, ...(r.parentSessionId ? { parentSession: r.parentSessionId } : {}), ...(r.origin ? { origin: r.origin } : {}) }));

test("clean-up: quick sessions idle for 7 days go through archive and delete; busy, moved, pinned, recent and side-talk ones stay", async () => {
  const now = 100 * 24 * 3_600_000;
  const old = now - KEEP_MS - 1;
  const recent = now - KEEP_MS + 60_000;
  const items = [
    row("old", old), row("oldArchived", old), row("recent", recent), row("busy", old), row("asking", old),
    row("running", old, { running: true }), row("movedOut", old), row("copiedAway", old), row("blank", old), row("refused", old),
    row("child", old, { parentSessionId: "old", origin: "subagent" }), row("p1", old, { cwd: "/home/u/proj" }),
    // The whole tree's latest activity counts: a sub-agent used lately keeps its root.
    row("kidRecent", old), row("kidRecentChild", recent, { parentSessionId: "kidRecent", origin: "subagent" }),
    // A side talk would be deleted with its root: the root stays.
    row("withSide", old), row("side", old, { parentSessionId: "withSide", origin: "side" }),
    row("pinned", old),
    // The list's updatedAt is stale (it is the last prompt); the log says it was used lately.
    row("staleList", old),
  ];
  const place = placeOf([
    { id: "wq", path: DIR, sessionIds: items.map((i) => i.sessionId).filter((id) => id !== "movedOut" && id !== "p1") },
    { id: "wp", path: "/home/u/proj", sessionIds: ["p1", "movedOut"] },
  ], {}, ["pinned"]);
  const archivedNow = [];
  const removed = [];
  const forgotten = [];
  const lastRead = [];
  const deps = {
    items: async () => items, place, archived: () => new Set(["oldArchived"]), moved: () => new Set(["copiedAway"]),
    headers: async () => headersOf(items),
    lastEvent: async (id) => { lastRead.push(id); return id === "staleList" ? now - 3_600_000 : old; },
    active: async (id) => id === "busy" || id === "asking",
    archive: async (id) => {
      if (id === "blank") throw Object.assign(new Error("unknown"), { name: "WorkspaceUnknownSessionError" });
      if (id === "refused") throw Object.assign(new Error("active"), { name: "WorkspaceActiveSessionError" });
      archivedNow.push(id);
    },
    remove: async (id) => { removed.push(id); return { deleted: id === "old" ? ["child"] : [] }; },
    forget: (ids) => forgotten.push(...ids),
  };
  const got = await cleanQuick(deps, { now });
  assert.deepEqual(archivedNow.sort(), ["old"]);
  assert.deepEqual(removed.sort(), ["old", "oldArchived"]);
  assert.deepEqual(forgotten.sort(), ["child", "old", "oldArchived"]);
  assert.equal(got.deleted, 2);
  assert.equal(got.failed, 0);
  assert.equal(got.later, 0);
  for (const kept of ["recent", "kidRecent", "withSide", "pinned", "staleList", "running", "busy", "copiedAway", "movedOut"]) assert.ok(!removed.includes(kept), kept);
  assert.ok(lastRead.includes("staleList"), "the log is read before archiving");
  assert.ok(!lastRead.includes("withSide") && !lastRead.includes("pinned"), "kept ones are not even read");
  // dsh-qiao-sessions not loaded, or the headers cannot be read: nothing is touched.
  assert.equal((await cleanQuick({ ...deps, remove: undefined }, { now })).unavailable, true);
  assert.equal((await cleanQuick({ ...deps, headers: async () => { throw new Error("EIO"); }, remove: () => assert.fail("no tree, no delete") }, { now })).unavailable, true);
  // The log cannot be read: kept.
  const unread = await cleanQuick({ ...deps, items: async () => [row("old", old)], headers: async () => headersOf([row("old", old)]), lastEvent: async () => null, remove: () => assert.fail("not confirmed") }, { now });
  assert.equal(unread.deleted, 0);
  // A delete that fails counts as failed and is not forgotten.
  const failing = await cleanQuick({ ...deps, items: async () => [row("old", old)], headers: async () => headersOf([row("old", old)]), remove: async () => { throw new Error("EPERM"); }, forget: () => assert.fail("nothing deleted") }, { now });
  assert.deepEqual([failing.deleted, failing.failed], [0, 1]);
});

test("clean-up: a clock behind the last activity deletes nothing; at most CLEAN_MAX a run, oldest first", async () => {
  const now = 100 * 24 * 3_600_000;
  const old = now - KEEP_MS - 1;
  const base = { place: placeOf([]), archived: () => new Set(), moved: () => new Set(), active: async () => false, archive: async () => {}, lastEvent: async () => old - 10_000 };
  // The clock was put back: some session was used "after" now.
  const clockRows = [row("old", old), row("future", now + 3_600_000)];
  const clock = await cleanQuick({ ...base, items: async () => clockRows, headers: async () => headersOf(clockRows), remove: () => assert.fail("clock behind") }, { now });
  assert.equal(clock.clock, true);
  assert.equal(clock.deleted, 0);
  // Many old ones: the oldest CLEAN_MAX now, the rest next time.
  const many = Array.from({ length: CLEAN_MAX + 5 }, (_, i) => row(`s${String(i).padStart(2, "0")}`, old - (CLEAN_MAX + 5 - i) * 1000));
  const removed = [];
  const got = await cleanQuick({ ...base, items: async () => many, headers: async () => headersOf(many), remove: async (id) => { removed.push(id); return { deleted: [] }; } }, { now });
  assert.equal(got.deleted, CLEAN_MAX);
  assert.equal(got.later, 5);
  assert.deepEqual(removed, many.slice(0, CLEAN_MAX).map((r) => r.sessionId), "oldest first");
});

test("lastEventAt reads the time of the log's last event through a one-message page", async () => {
  const asked = [];
  const controller = { page: async (request) => { asked.push(request); return { records: [{ type: "event", event: user("a", 5) }, { type: "event", event: ev("turn/end", {}, 9) }] }; } };
  assert.equal(await lastEventAt(controller, "q1"), 9);
  assert.deepEqual(asked[0], { address: { kind: "session", sessionId: "q1" }, maxMessages: 1 });
  assert.equal(await lastEventAt({ page: async () => ({ records: [] }) }, "q1"), null);
});

test("route: POST with the page's header only; history, items and title ops", async () => {
  const asked = [];
  const route = quickRoute({
    history: async (before) => { asked.push(before); return { items: [], more: false }; },
    items: async (ids) => ({ items: ids.map((sessionId) => ({ sessionId })) }),
    title: async (id) => (id === "q1" ? "打开飞书" : ""),
    quick: (id) => id === "q1",
  });
  const req = (body, headers = {}) => new Request("http://dsh.internal/api/qiao-quick", { method: "POST", headers: { "content-type": "application/json", "x-qiao-quick": "1", ...headers }, body: JSON.stringify(body) });
  const call = async (body, headers) => (await route.fetch(req(body, headers))).json();
  assert.deepEqual(await call({ op: "history" }), { ok: true, value: { items: [], more: false } });
  assert.equal((await call({ op: "history", before: { at: 5, id: "s" } })).ok, true);
  assert.deepEqual(asked, [null, { at: 5, id: "s" }]);
  assert.deepEqual(await call({ op: "items", ids: ["a", "a", "b", 3] }), { ok: true, value: { items: [{ sessionId: "a" }, { sessionId: "b" }] } });
  assert.equal((await call({ op: "items", ids: [] })).ok, false);
  assert.equal((await call({ op: "items", ids: Array.from({ length: 21 }, (_, i) => `s${i}`) })).ok, false, "at most POLL_IDS");
  assert.deepEqual(await call({ op: "title", sessionId: "q1" }), { ok: true, value: { title: "打开飞书" } });
  assert.equal((await call({ op: "title" })).ok, false);
  assert.deepEqual(await call({ op: "quick", sessionId: "q1" }), { ok: true, value: { quick: true } });
  assert.deepEqual(await call({ op: "quick", sessionId: "s1" }), { ok: true, value: { quick: false } });
  assert.equal((await call({ op: "quick" })).ok, false);
  assert.equal((await call({ op: "entry" })).ok, false, "no entry prefs given");
  assert.equal((await call({ op: "delete" })).ok, false);
  assert.equal((await call({ op: "history" }, { "x-qiao-quick": "0" })).ok, false);
  assert.equal((await call({ op: "history" }, { "sec-fetch-site": "cross-site" })).ok, false);
});

test("items and title: the polled ones in their latest shape; a notice's title is the first words", async () => {
  const items = [row("q1", 1_000, { running: true }), row("q2", 2_000), row("p1", 3_000, { cwd: "/home/u/proj" }), row("ghost", 4_000)];
  const deps = {
    items: async () => items, place: placeOf([{ id: "wq", path: DIR, sessionIds: ["q1", "q2", "ghost"] }, { id: "wp", path: "/home/u/proj", sessionIds: ["p1"] }]),
    archived: () => new Set(), deleted: () => new Set(), incognito: (id) => id === "ghost",
    events: async (id) => ({ q1: [user("打开飞书然后在里面搜一下上周五下午开项目周会时建的那个多维表格看看还有谁没填自己的进度然后提醒他们", 900)], q2: [user("关掉微信")], ghost: [user("私事")] })[id] ?? [],
  };
  const got = await quickItems(deps, ["q2", "q1", "p1", "ghost", "nope"]);
  assert.deepEqual(got.items.map((i) => i.sessionId), ["q1", "q2"], "oldest first; not another project's, not incognito");
  assert.equal(got.items[0].running, true);
  assert.equal(await quickTitle(deps, "q1"), "打开飞书然后在里面搜一下上周五下午开项目周会时建的那个多维表格看看还有谁没填自己的进度然后提醒他们".slice(0, 40) + "…");
  assert.equal(await quickTitle(deps, "q2"), "关掉微信");
  assert.equal(await quickTitle(deps, "p1"), "", "not a quick session");
  assert.equal(await quickTitle(deps, "ghost"), "", "incognito");
});

// ── the page (client.js), with a React stand-in that keeps elements as plain objects ──
const script = readFileSync(join(PLUGIN, "client.js"), "utf8");
const el = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() });
function mount(sandbox = {}) {
  let plugin;
  const window = { __ModuleLoader__: { load(meta) { plugin = meta.factory((id) => (id === "react" ? { createElement: el, Fragment: "f" } : {})); } } };
  const document = { documentElement: { lang: "zh-CN" } };
  vm.runInNewContext(script, Object.assign(sandbox, { window, document, AbortController }));
  return plugin.__test;
}
const page = mount();
const texts = (node) => (node === null || node === undefined || node === false ? [] : typeof node === "string" ? [node] : (node.children ?? []).flatMap(texts));

const byClass = (node, name) => (node === null || typeof node !== "object" ? [] : [...(node.props?.className === name ? [node] : []), ...(node.children ?? []).flatMap((c) => byClass(c, name))]);
const tr = (key, vars = {}) => page.DICTS.zh[key].replace(/\{(\w+)\}/g, (_, k) => vars[k]);

test("page: a timeline, newest first, by day; follow-ups folded; a click shows the whole result, its own buttons do not", () => {
  const now = new Date(2026, 11, 22, 12, 0);
  const at = (day, h, m) => new Date(2026, 11, day, h, m).getTime();
  const one = (sessionId, updatedAt, asks, reply, more = {}) => ({ sessionId, at: updatedAt, updatedAt, asks, reply, running: false, failed: false, ...more });
  const items = [
    one("old", at(20, 14, 8), ["查高铁"], "有 **9** 趟"),
    one("bad", at(21, 9, 5), ["关掉微信"], "没做完", { failed: true }),
    one("a", at(22, 9, 0), ["打开飞书"], "飞书打开了"),
    one("b", at(22, 9, 1), ["搜索一下多维表格。", "第一个"], "", { running: true }),
  ];
  const toggled = [];
  const currentTarget = { toggleAttribute: (name) => toggled.push(name) };
  const said = [];
  const rows = page.quickRows(items, tr, { again: (text) => said.push(text), now });
  assert.deepEqual([...rows.map((r) => r.type)], ["h2", "article", "article", "h2", "article", "h2", "article"]);
  assert.deepEqual([...rows.filter((r) => r.type === "h2").flatMap(texts)], ["今天", "昨天", "12月20日"]);
  const b = rows[1];
  assert.deepEqual([...texts(b)], ["09:01", "搜索一下多维表格。", "后来又说了 1 句", "第一个", "在做…"]);
  assert.deepEqual([...rows.filter((r) => r.type === "article").map((r) => `${r.props["data-state"]}:${r.props["data-last"]}`)], ["running:false", "done:true", "failed:true", "done:true"]);
  assert.equal(byClass(rows[6], "qquick-reply")[0].children[0].props.text, "有 **9** 趟", "drawn as Markdown");
  b.props.onClick({ currentTarget, target: { closest: () => null } });
  b.props.onClick({ currentTarget, target: { closest: () => ({}) } });
  assert.deepEqual(toggled, ["data-full"], "its own buttons and links do not");
  const buttons = byClass(b, "qquick-act")[0].children.filter(Boolean);
  assert.deepEqual([...buttons.map((x) => x.props.label)], ["再说一次"]);
  buttons[0].props.onClick();
  assert.deepEqual(said, ["搜索一下多维表格，第一个"]);
  // Outside Qiao's own window there is no box to put it in.
  assert.equal(byClass(page.quickRows(items, tr, { now })[1], "qquick-act")[0].children.filter(Boolean).length, 0);
  // No words about how it works, nothing but what was said and how it ended.
  const shown = Object.entries(page.DICTS.zh).filter(([k]) => k.startsWith("quick")).map(([, v]) => v).join("");
  for (const word of ["会话", "模型", "决策"]) assert.ok(!shown.includes(word), word);
});

test("page: the tabs and the search", () => {
  const items = [
    { sessionId: "a", asks: ["打开 WPS"], reply: "好了", running: false, failed: false },
    { sessionId: "b", asks: ["整理纪要"], reply: "", running: true, failed: true },
    { sessionId: "c", asks: ["加日程", "周五"], reply: "没有权限", running: false, failed: true },
  ];
  const ids = (...args) => page.quickPick(items, ...args).map((i) => i.sessionId).join("");
  assert.equal(ids(), "abc");
  assert.equal(ids("running"), "b");
  assert.equal(ids("failed"), "c", "one tried again is being worked on, not failed");
  assert.equal(ids("", " wps "), "a");
  assert.equal(ids("", "周五"), "c");
  assert.equal(ids("running", "权限"), "");
});

test("page: several things in one session (the fixed one) are rows of their own — merged, polled, filtered and searched one by one", () => {
  const at = Date.now() - 60_000;
  const raw = (id, more) => ({ id: `s1/${id}`, sessionId: "s1", at, updatedAt: at, asks: [id], reply: "", running: false, failed: false, ...more });
  const view = page.quickView({ items: [raw("a", { reply: "好了" }), raw("b", { updatedAt: at + 1, failed: true }), raw("c", { updatedAt: at + 2, running: true })], more: false });
  const merged = page.quickMerge([...view.items], page.quickView({ items: [raw("b", { updatedAt: at + 1, reply: "再试好了" })] }).items);
  assert.deepEqual([...merged.map((i) => i.asks[0])], ["a", "b", "c"]);
  assert.equal(merged[1].reply, "再试好了");
  assert.deepEqual([...page.quickPick([...view.items], "failed").map((i) => i.asks[0])], ["b"]);
  assert.deepEqual([...page.quickPick([...view.items], "running").map((i) => i.asks[0])], ["c"]);
  assert.deepEqual([...page.quickPick([...view.items], "", "好了").map((i) => i.asks[0])], ["a"]);
  const seen = new Map();
  page.quickNote(seen, view.items, at);
  assert.equal(seen.size, 3);
  assert.deepEqual([...page.quickPollIds(view.items, seen, at)], ["s1/c"]);
  const rows = page.quickRows(view.items, (k) => k).filter((r) => r.props?.className === "qquick-item");
  assert.deepEqual([...rows.map((r) => r.props.key ?? r.key)], ["s1/c", "s1/b", "s1/a"]);
});

test("page: server pages are checked, merged in order, newer copies replace older ones", async () => {
  const view = page.quickView({ items: [{ sessionId: "a", at: 5, asks: ["x", 3, ""], reply: 7 }, { sessionId: "", at: 1 }, { sessionId: "b" }], more: true, cursor: { at: 5, id: "a" } });
  assert.equal(view.items.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(view.items[0])), { sessionId: "a", at: 5, updatedAt: 5, asks: ["x"], reply: "", running: false, failed: false });
  assert.equal(view.more, true);
  assert.equal(page.quickView({ items: [], more: true }).more, false, "no cursor, no more");
  const merged = page.quickMerge([{ sessionId: "a", updatedAt: 1, reply: "old" }, { sessionId: "b", updatedAt: 2 }], [{ sessionId: "a", updatedAt: 3, reply: "new" }]);
  assert.deepEqual([...merged.map((i) => `${i.sessionId}:${i.reply ?? ""}`)], ["b:", "a:new"]);
  const posted = await page.quickPost({ op: "history" }, undefined, async (route, options) => {
    assert.equal(route, "api/qiao-quick");
    assert.equal(options.headers["x-qiao-quick"], "1");
    return { ok: true, json: async () => ({ ok: true, value: { items: [], more: false } }) };
  });
  assert.equal(posted.items.length, 0);
  await assert.rejects(page.quickPost({ op: "history" }, undefined, async () => ({ ok: true, json: async () => ({ ok: false }) })));
});

test("page: the entry and the page are registered", () => {
  const registered = [];
  const ctx = {
    slots: { inject: (name, make) => registered.push(make()), register: (meta, component) => ({ meta, component }) },
    effect: (fn, label) => effects.push({ fn, label }),
  };
  const effects = [];
  page.installQuick(ctx, (k) => k);
  assert.deepEqual([...effects.map((e) => e.label)], ["qiao-quick: in the sidebar's More menu", "qiao-quick: titles for notifications", "qiao-quick: which sessions are quick input's"]);
  assert.deepEqual(registered.map((r) => r.meta.name), ["main", "sidebar.panellist"]);
  assert.equal(registered[0].meta.key, registered[1].meta.id);
});

test("page: the entry starts inside the sidebar's More menu; pinning it outside is kept by the plugin, not the page", async () => {
  // dsh 侧栏的 panel-pins：unpinned 列表 + setPinned，经 sidebar 那一格的 inject 拿到
  const makeSidebar = () => {
    let unpinned = [];
    const listeners = new Set();
    return {
      setPinned: (id, pinned) => {
        if (pinned !== unpinned.includes(id)) return;
        unpinned = pinned ? unpinned.filter((x) => x !== id) : [...unpinned, id];
        for (const l of [...listeners]) l();
      },
      hooks: { entryPins: { getSnapshot: () => unpinned, subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); } } },
    };
  };
  const makeSlots = () => {
    let entries = [];
    const subs = new Set();
    return {
      entries: (name) => (name === "sidebar" ? entries : []),
      subscribe: (name, fn) => { subs.add(fn); return () => subs.delete(fn); },
      put(value) { entries = [{ inject: () => value }]; for (const fn of [...subs]) fn(); },
      subs,
    };
  };
  // 插件后端记的（重启也在）；get 等放行再回
  let saved = false;
  const writes = [];
  const gates = [];
  const prefs = {
    get: () => new Promise((resolve) => gates.push(() => resolve(saved))),
    set: async (pinned) => { saved = pinned; writes.push(pinned); },
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const unpinned = (sidebar) => [...sidebar.hooks.entryPins.getSnapshot()];

  // 侧栏晚于本插件注册；读到记下的之前先收在「更多」里（不在外面露一下再收回去）
  const slots = makeSlots();
  const stop = page.foldQuickEntry(slots, "qiao-quick", prefs);
  const first = makeSidebar();
  slots.put(first);
  await flush();
  assert.deepEqual(unpinned(first), ["qiao-quick"], "inside More before the saved choice is read, never shown outside first");
  await flush();
  gates.shift()();
  await flush();
  assert.deepEqual(unpinned(first), ["qiao-quick"], "default: inside More");
  assert.deepEqual(writes, [], "the default is not written");

  // 用户在「更多」里点固定：交给后端记；侧栏重新注册（新的 pins）也不再收回去
  first.setPinned("qiao-quick", true);
  await flush();
  assert.deepEqual(writes, [true]);
  const second = makeSidebar();
  slots.put(second);
  assert.deepEqual(unpinned(second), []);
  // 别的入口的固定与否不碰
  second.setPinned("kb", false);
  await flush();
  assert.deepEqual(writes, [true]);
  stop();
  assert.equal(slots.subs.size, 0);

  // 「重启」：页面是新的，记下的从后端读回来，照样在外面
  const again = makeSlots();
  const third = makeSidebar();
  again.put(third);
  const stopAgain = page.foldQuickEntry(again, "qiao-quick", prefs);
  await flush();
  assert.deepEqual(unpinned(third), ["qiao-quick"], "inside More until the saved choice is read");
  gates.shift()();
  await flush();
  assert.deepEqual(unpinned(third), [], "kept outside after a restart");
  // 从外面再收回「更多」：记成默认
  third.setPinned("qiao-quick", false);
  await flush();
  assert.deepEqual(writes, [true, false]);
  stopAgain();

  // 读不到：按默认收进去；停掉之后才读到：什么也不动
  const failing = makeSlots();
  const fourth = makeSidebar();
  failing.put(fourth);
  const stopFailing = page.foldQuickEntry(failing, "qiao-quick", { get: async () => { throw new Error("offline"); }, set: async () => {} });
  await flush();
  assert.deepEqual(unpinned(fourth), ["qiao-quick"]);
  stopFailing();
  const late = makeSlots();
  const fifth = makeSidebar();
  late.put(fifth);
  page.foldQuickEntry(late, "qiao-quick", prefs)();
  await flush();
  gates.shift()();
  await flush();
  assert.deepEqual(unpinned(fifth), ["qiao-quick"], "stopped before the read: left as folded, the late answer moves nothing");

  // 没有侧栏或拿不到 pins：什么也不做
  page.foldQuickEntry(makeSlots(), "qiao-quick", { get: async () => false, set: async () => {} })();
  const odd = makeSlots();
  odd.put({});
  page.foldQuickEntry(odd, "qiao-quick", { get: async () => false, set: async () => {} })();
});

test("page: the entry calls go to the plugin route with the page's header", async () => {
  const sent = [];
  const fake = (value) => async (route, options) => { sent.push({ route, headers: options.headers, body: JSON.parse(options.body) }); return { ok: true, json: async () => ({ ok: true, value }) }; };
  assert.equal(await page.quickEntryCall({ op: "entry" }, fake({ pinned: true })), true);
  assert.equal(await page.quickEntryCall({ op: "pin", pinned: false }, fake({ pinned: false })), false);
  assert.deepEqual(sent.map((s) => [s.route, s.headers["x-qiao-quick"], s.body.op]), [["api/qiao-quick", "1", "entry"], ["api/qiao-quick", "1", "pin"]]);
  await assert.rejects(page.quickEntryCall({ op: "entry" }, async () => ({ ok: true, json: async () => ({ ok: false }) })));
});

test("entry prefs: kept in a small file under the plugin's folder; no file means the default", async () => {
  const fs = await import("node:fs/promises");
  const os = await import("node:os");
  const dir = await fs.mkdtemp(join(os.tmpdir(), "qiao-quick-entry-"));
  try {
    const file = join(dir, "qiao-desktop", "quick-entry.json");
    const prefs = createEntryPrefs({ file, fs });
    assert.equal(await prefs.get(), false);
    await prefs.set(true);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), { pinned: true });
    assert.equal(await createEntryPrefs({ file, fs }).get(), true, "a fresh start reads it back");
    await Promise.all([prefs.set(false), prefs.set(true), prefs.set(false)]);
    assert.equal(await prefs.get(), false, "writes land in order");
    await assert.rejects(fs.stat(file));
    await fs.mkdir(dirname(file), { recursive: true });
    await fs.writeFile(file, "{broken");
    assert.equal(await prefs.get(), false);
    assert.deepEqual((await fs.readdir(dirname(file))).filter((n) => n.endsWith(".tmp")), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("route: entry and pin ops read and write the entry prefs; without prefs they are refused", async () => {
  let pinned = false;
  const entry = { get: async () => pinned, set: async (v) => { pinned = v; } };
  const route = quickRoute({ history: async () => ({ items: [], more: false }), entry });
  const call = async (r, body) => (await r.fetch(new Request("http://127.0.0.1/api/qiao-quick", { method: "POST", headers: { "content-type": "application/json", "x-qiao-quick": "1" }, body: JSON.stringify(body) }))).json();
  assert.deepEqual(await call(route, { op: "entry" }), { ok: true, value: { pinned: false } });
  assert.deepEqual(await call(route, { op: "pin", pinned: true }), { ok: true, value: { pinned: true } });
  assert.equal(pinned, true);
  assert.deepEqual(await call(route, { op: "pin", pinned: "yes" }), { ok: false });
  assert.equal(pinned, true);
  const bare = quickRoute({ history: async () => ({ items: [], more: false }) });
  assert.deepEqual(await call(bare, { op: "entry" }), { ok: false });
  const refused = await route.fetch(new Request("http://127.0.0.1/api/qiao-quick", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "pin", pinned: false }) }));
  assert.deepEqual(await refused.json(), { ok: false });
  assert.equal(pinned, true, "a call without the page's header changes nothing");
});

test("page: polling follows every running item, earlier pages too, until it has not changed for 10 minutes", () => {
  const item = (sessionId, running, reply = "") => ({ sessionId, at: 1, updatedAt: 1, asks: ["x"], reply, running, failed: false });
  const seen = new Map();
  let now = 0;
  // b came from 「更早」 (an earlier page): it is followed all the same.
  page.quickNote(seen, [item("b", true), item("a", false), item("c", true)], now);
  assert.deepEqual([...page.quickPollIds([item("b", true), item("a", false), item("c", true)], seen, now)], ["b", "c"]);
  // c changes at 6 min, b never does: at 11 min only c is still followed.
  now = 6 * 60_000;
  page.quickNote(seen, [item("b", true), item("a", false), item("c", true, "在做")], now);
  now = 11 * 60_000;
  page.quickNote(seen, [item("b", true), item("a", false), item("c", true, "在做")], now);
  assert.deepEqual([...page.quickPollIds([item("b", true), item("a", false), item("c", true, "在做")], seen, now)], ["c"]);
  now = 17 * 60_000;
  assert.deepEqual([...page.quickPollIds([item("b", true), item("a", false), item("c", true, "在做")], seen, now)], []);
  // Gone from the page: forgotten.
  page.quickNote(seen, [item("a", false)], now);
  assert.deepEqual([...seen.keys()], ["a"]);
});

test("page: no polling while the window is in the background", () => {
  const listeners = new Map();
  const doc = { visibilityState: "visible", addEventListener: (k, fn) => listeners.set(k, fn), removeEventListener: (k) => listeners.delete(k) };
  const timers = { live: new Map(), n: 0, setInterval(fn) { this.n += 1; this.live.set(this.n, fn); return this.n; }, clearInterval(id) { this.live.delete(id); } };
  let ticks = 0;
  const stop = page.quickPoll(() => { ticks += 1; }, doc, timers);
  assert.equal(timers.live.size, 1);
  [...timers.live.values()][0]();
  assert.equal(ticks, 1);
  doc.visibilityState = "hidden";
  listeners.get("visibilitychange")();
  assert.equal(timers.live.size, 0, "stopped in the background");
  doc.visibilityState = "visible";
  listeners.get("visibilitychange")();
  assert.equal(timers.live.size, 1, "back again");
  stop();
  assert.equal(timers.live.size, 0);
  assert.equal(listeners.size, 0);
  // Opened in the background: nothing until it comes to the front.
  doc.visibilityState = "hidden";
  const later = page.quickPoll(() => { ticks += 1; }, doc, timers);
  assert.equal(timers.live.size, 0);
  later();
});

test("page: notices get a quick session's title from the plugin route", async () => {
  const sent = [];
  const fetchImpl = async (route, options) => { sent.push(JSON.parse(options.body)); return { ok: true, json: async () => ({ ok: true, value: { title: "打开飞书" } }) }; };
  assert.equal(await page.quickTitleOf("q1", fetchImpl), "打开飞书");
  assert.deepEqual(sent, [{ op: "title", sessionId: "q1" }]);
  assert.equal(await page.quickTitleOf("q1", async () => ({ ok: false })), "");
  const sandbox = {};
  const own = mount(sandbox); // the page's globalThis is the sandbox
  const off = own.provideQuickTitle(async () => { throw new Error("offline"); });
  const provided = () => vm.runInContext("globalThis[Symbol.for(\"qiao.quick.title\")]", sandbox);
  assert.equal(typeof provided(), "function");
  assert.equal(await provided()("q1"), "", "a failed read is no title, not an error");
  off();
  assert.equal(provided(), undefined);
});

test("page: whether a session is quick input's comes from the plugin route; a failed read is an error, not a no", async () => {
  const sandbox = {};
  const own = mount(sandbox);
  const sent = [];
  let answer = { ok: true, value: { quick: true } };
  const off = own.provideQuickCheck(async (route, options) => { sent.push(JSON.parse(options.body)); return { ok: true, json: async () => answer }; });
  const check = () => vm.runInContext("globalThis[Symbol.for(\"qiao.quick.check\")]", sandbox);
  assert.equal(await check()("q1"), true);
  assert.deepEqual(sent, [{ op: "quick", sessionId: "q1" }]);
  answer = { ok: true, value: { quick: false } };
  assert.equal(await check()("s1"), false);
  answer = { ok: false };
  await assert.rejects(() => check()("s1"));
  off();
  assert.equal(check(), undefined);
});

test("page: the header's drawing uses qiao-ui's hero classes (its motion), one paper and three badges", () => {
  const art = page.quickArt();
  assert.deepEqual([...art.map((n) => n.props.className)], ["qu-hero-badge qu-hero-b-left", "qu-hero-paper", "qu-hero-badge qu-hero-b-right", "qu-hero-badge qu-hero-b-acc"]);
  for (const n of art) assert.ok(!/undefined|NaN/.test(n.props.dangerouslySetInnerHTML.__html));
  assert.deepEqual(Object.keys(page.DICTS.zh).sort(), Object.keys(page.DICTS.en).sort());
});
