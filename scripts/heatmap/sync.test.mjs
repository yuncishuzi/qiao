// node --test scripts/heatmap/sync.test.mjs
// dsh-qiao-heatmap cloud sync (sync.js + the handler): what goes up (hashes and days only, in
// batches), what is remembered per account, and how cloud and local counts add up. A fake fetch
// stands in for the knowledge base.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-heatmap");
const host = await import(join(PLUGIN, "index.js"));

const at = (y, m, d, hh = 12) => new Date(y, m - 1, d, hh).getTime();
const NOW = new Date(2026, 10, 30, 9);
const hash = (id) => createHash("sha256").update(id).digest("hex");
const tmp = () => mkdtempSync(join(tmpdir(), "qiao-heatmap-sync-"));

/** A fake knowledge base: keeps (account key → sid → day), answers like the spec says. */
function fakeKb({ fail = () => null } = {}) {
  const rows = new Map();
  const calls = [];
  const fetch = async (url, init) => {
    const u = new URL(url);
    const key = init.headers.authorization.replace(/^Bearer /, "");
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    calls.push({ method: init.method, path: u.pathname, since: u.searchParams.get("since"), key, body });
    const failure = fail(init.method, calls.length);
    if (failure === "offline") throw new TypeError("fetch failed");
    if (typeof failure === "number") return new Response("{}", { status: failure });
    assert.equal(u.pathname, "/v1/client/workspace-session-days", "per-workspace endpoint, never the account-wide one");
    const mine = rows.get(key) ?? new Map();
    rows.set(key, mine);
    if (init.method === "POST") {
      assert.ok(body.sessions.length <= 1000, "at most 1000 per batch");
      for (const s of body.sessions) {
        assert.deepEqual(Object.keys(s).sort(), ["day", "id"], "only the hash and the day");
        assert.match(s.id, /^[0-9a-f]{64}$/);
        assert.match(s.day, /^\d{4}-\d{2}-\d{2}$/);
        if (!mine.has(s.id)) mine.set(s.id, s.day);
      }
      return new Response(null, { status: 204 });
    }
    const days = {};
    for (const day of mine.values()) if (day >= u.searchParams.get("since")) days[day] = (days[day] ?? 0) + 1;
    return Response.json({ days });
  };
  return { rows, calls, fetch };
}

function make({ kb, headers, file = null, syncFile = null, apiKey = "kb_live_a", now = () => NOW, cloudNow } = {}) {
  const cloud = kb === undefined ? null : host.createCloud({ baseUrl: "https://kb.test/", apiKey, file: syncFile, fetch: kb.fetch, now: cloudNow ?? (() => now().getTime()) });
  return host.createHandler({ file, cloud, listHeaders: async () => headers(), now, syncDelayMs: 5 });
}

test("countedSessions keeps the id beside createdAt, same rule as countedTimes", () => {
  const headers = [
    { id: "a", createdAt: at(2026, 11, 1) },
    { id: "sub", createdAt: at(2026, 11, 2), origin: "subagent" },
    { createdAt: at(2026, 11, 3) },
    { id: "bad", createdAt: "x" },
  ];
  assert.deepEqual(host.countedSessions(headers), [{ id: "a", createdAt: at(2026, 11, 1) }, { id: null, createdAt: at(2026, 11, 3) }]);
  assert.deepEqual(host.countedTimes(headers), [at(2026, 11, 1), at(2026, 11, 3)]);
});

test("not signed in: no cloud, counts exactly as before", async () => {
  const handler = make({ headers: () => [{ id: "a", createdAt: at(2026, 11, 30, 8) }] });
  assert.equal(await handler.sync(), false);
  assert.deepEqual(await handler.handle({ op: "counts" }), { enabled: true, expanded: false, today: "2026-11-30", days: { "2026-11-30": 1 } });
});

test("upload: hashes and local days in batches of 1000, subagents and old sessions left out, state persisted", async () => {
  const kb = fakeKb();
  const dir = tmp();
  const syncFile = join(dir, "qiao-heatmap-sync.json");
  const headers = [];
  for (let i = 0; i < 2300; i++) headers.push({ id: `s${i}`, createdAt: at(2026, 11, 1 + (i % 29)) });
  headers.push({ id: "sub", createdAt: at(2026, 11, 30, 8), origin: "subagent" });
  headers.push({ id: "old", createdAt: at(2025, 11, 1) }); // outside the 53 weeks
  headers.push({ id: "later", createdAt: at(2026, 11, 30, 10) }); // after now (clock skew)
  const handler = make({ kb, headers: () => headers, syncFile });
  assert.equal(await handler.sync(), true);
  const posts = kb.calls.filter((c) => c.method === "POST");
  assert.deepEqual(posts.map((c) => c.body.sessions.length), [1000, 1000, 300]);
  const sent = posts.flatMap((c) => c.body.sessions);
  assert.ok(!sent.some((s) => [hash("sub"), hash("old"), hash("later")].includes(s.id)));
  assert.deepEqual(sent[0], { id: hash("s0"), day: "2026-11-01" });
  assert.ok(!JSON.stringify(sent).includes("s0\""), "no raw ids");

  const state = JSON.parse(readFileSync(syncFile, "utf8"));
  const accounts = Object.values(state.accounts);
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].sids.length, 2300);
  assert.ok(!readFileSync(syncFile, "utf8").includes("kb_live_a"), "the key itself is not stored");

  // Nothing new: nothing sent, also after a restart (state read back).
  assert.equal(await handler.sync(), false);
  assert.equal(await make({ kb, headers: () => headers, syncFile }).sync(), false);
  assert.equal(kb.calls.filter((c) => c.method === "POST").length, 3);

  // One new session: only that one goes up.
  headers.push({ id: "new", createdAt: at(2026, 11, 30, 8) });
  handler.sessionCreated();
  assert.equal(await handler.sync(), true);
  assert.deepEqual(kb.calls.at(-1).body.sessions, [{ id: hash("new"), day: "2026-11-30" }]);
});

test("upload failure: batches that went through are kept, the rest retried next time, no error", async () => {
  let down = true;
  const kb = fakeKb({ fail: (method, n) => (down && method === "POST" && n === 2 ? 500 : null) });
  const headers = [];
  for (let i = 0; i < 1500; i++) headers.push({ id: `s${i}`, createdAt: at(2026, 11, 2) });
  let clock = NOW.getTime();
  const handler = make({ kb, headers: () => headers, cloudNow: () => clock });
  assert.equal(await handler.sync(), true, "first batch went through");
  assert.equal(kb.rows.get("kb_live_a").size, 1000);
  down = false;
  assert.equal(await handler.sync(), false, "not retried within a minute");
  clock += 60 * 1000;
  assert.equal(await handler.sync(), true);
  assert.deepEqual(kb.calls.filter((c) => c.method === "POST").map((c) => c.body.sessions.length), [1000, 500, 500]);
  assert.equal(kb.rows.get("kb_live_a").size, 1500);

  const offline = fakeKb({ fail: () => "offline" });
  const h2 = make({ kb: offline, headers: () => headers });
  assert.equal(await h2.sync(), false);
});

test("account switch: another key uploads everything again; both kept in the state file", async () => {
  const kb = fakeKb();
  const syncFile = join(tmp(), "qiao-heatmap-sync.json");
  const headers = [{ id: "a", createdAt: at(2026, 11, 29) }, { id: "b", createdAt: at(2026, 11, 30, 8) }];
  assert.equal(await make({ kb, headers: () => headers, syncFile, apiKey: "kb_live_a" }).sync(), true);
  assert.equal(await make({ kb, headers: () => headers, syncFile, apiKey: "kb_live_b" }).sync(), true);
  assert.equal(kb.rows.get("kb_live_b").size, 2);
  assert.equal(Object.keys(JSON.parse(readFileSync(syncFile, "utf8")).accounts).length, 2);
  assert.equal(await make({ kb, headers: () => headers, syncFile, apiKey: "kb_live_a" }).sync(), false, "back to a: already done");
});

test("merge: cloud total plus local sessions not confirmed, nothing counted twice", async () => {
  const kb = fakeKb();
  // Another computer of the same account uploaded two sessions on the 29th and one shared one.
  kb.rows.set("kb_live_a", new Map([[hash("other1"), "2026-11-29"], [hash("other2"), "2026-11-29"], [hash("shared"), "2026-11-28"], [hash("ancient"), "2024-01-01"]]));
  const headers = [
    { id: "a", createdAt: at(2026, 11, 30, 8) },
    { id: "shared", createdAt: at(2026, 11, 28) }, // restored from a backup: already in the cloud
    { createdAt: at(2026, 11, 30, 7) }, // no id: local only, never uploaded
  ];
  const handler = make({ kb, headers: () => headers });

  // counts uploads what is pending before reading, so "shared" is confirmed and not added again.
  const after = await handler.handle({ op: "counts" });
  assert.deepEqual(kb.calls.map((c) => c.method), ["POST", "GET"]);
  assert.deepEqual(after, { enabled: true, expanded: false, today: "2026-11-30", days: { "2026-11-30": 2, "2026-11-29": 2, "2026-11-28": 1 } });
  assert.equal(kb.calls.find((c) => c.method === "GET").since, "2025-11-25", "since = first day of the window");

  // A new session: counted locally right away, then through the cloud after it uploads.
  headers.push({ id: "c", createdAt: at(2026, 11, 30, 8) });
  handler.sessionCreated();
  const gets = kb.calls.filter((c) => c.method === "GET").length;
  assert.equal((await handler.handle({ op: "counts" })).days["2026-11-30"], 3, "uploaded, then read again");
  assert.equal(kb.calls.filter((c) => c.method === "GET").length, gets + 1, "cache dropped after an upload");
  assert.equal((await handler.handle({ op: "counts" })).days["2026-11-30"], 3);
  assert.equal(kb.calls.filter((c) => c.method === "GET").length, gets + 1, "cached again");
  handler.dispose();
});

test("merge while the upload fails: the cloud total plus every local session, still once each", async () => {
  const kb = fakeKb({ fail: (method) => (method === "POST" ? 500 : null) });
  kb.rows.set("kb_live_a", new Map([[hash("other"), "2026-11-30"]]));
  const handler = make({ kb, headers: () => [{ id: "a", createdAt: at(2026, 11, 30, 8) }] });
  assert.deepEqual((await handler.handle({ op: "counts" })).days, { "2026-11-30": 2 });
});

test("merge before the upload went through counts each session once", () => {
  const time = NOW;
  const sessions = [{ createdAt: at(2026, 11, 30, 8), hash: "h1" }, { createdAt: at(2026, 11, 30, 8), hash: "h2" }];
  const cloud = { days: { "2026-11-30": 5, "2026-12-01": 4, "2025-01-01": 9 }, confirmed: new Set(["h1"]) };
  assert.deepEqual(host.mergeDays(sessions, cloud, time), { today: "2026-11-30", days: { "2026-11-30": 6 } }, "future and out-of-window days dropped");
  assert.deepEqual(host.mergeDays(sessions, null, time), { today: "2026-11-30", days: { "2026-11-30": 2 } });
});

test("read: cached for 5 minutes; offline or 500 falls back to local only, retried after a minute", async () => {
  let clock = NOW.getTime();
  let mode = null;
  const kb = fakeKb({ fail: (method) => (method === "GET" ? mode : null) });
  kb.rows.set("kb_live_a", new Map([[hash("x"), "2026-11-29"]]));
  const headers = [{ id: "a", createdAt: at(2026, 11, 30, 8) }];
  const handler = make({ kb, headers: () => headers, cloudNow: () => clock });
  const local = { enabled: true, expanded: false, today: "2026-11-30", days: { "2026-11-30": 1 } };
  const merged = { ...local, days: { "2026-11-30": 1, "2026-11-29": 1 } };
  const gets = () => kb.calls.filter((c) => c.method === "GET").length;

  assert.deepEqual(await handler.handle({ op: "counts" }), merged);
  assert.deepEqual(await handler.handle({ op: "counts" }), merged);
  assert.equal(gets(), 1, "cached");
  clock += 5 * 60 * 1000;
  mode = 500;
  assert.deepEqual(await handler.handle({ op: "counts" }), local, "kb error: local only");
  assert.equal(gets(), 2);
  mode = "offline";
  clock += 30 * 1000;
  assert.deepEqual(await handler.handle({ op: "counts" }), local);
  assert.equal(gets(), 2, "no retry within a minute");
  clock += 31 * 1000;
  assert.deepEqual(await handler.handle({ op: "counts" }), local, "offline: local only");
  assert.equal(gets(), 3);
  mode = null;
  clock += 61 * 1000;
  assert.deepEqual(await handler.handle({ op: "counts" }), merged, "back online");

  // A malformed answer is a failure too.
  const bad = host.createCloud({ baseUrl: "https://kb.test", apiKey: "k", file: null, fetch: async () => Response.json({ nope: 1 }) });
  assert.equal(await bad.snapshot("2025-11-25"), null);
});

test("disabled: no upload, no read; switching on schedules an upload", async () => {
  const kb = fakeKb();
  const file = join(tmp(), "qiao-heatmap.json");
  writeFileSync(file, JSON.stringify({ enabled: false }));
  const headers = [{ id: "a", createdAt: at(2026, 11, 30, 8) }];
  const handler = make({ kb, headers: () => headers, file });
  assert.equal(await handler.sync(), false);
  handler.sessionCreated();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(await handler.handle({ op: "counts" }), { enabled: false, expanded: false, today: null, days: {} });
  assert.equal(kb.calls.length, 0);

  await handler.handle({ op: "settings", enabled: true });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(kb.calls.filter((c) => c.method === "POST").length, 1, "debounced upload after switching on");
  handler.dispose();
});

test("debounce: several new sessions in a row upload once", async () => {
  const kb = fakeKb();
  const headers = [{ id: "a", createdAt: at(2026, 11, 30, 8) }];
  const handler = make({ kb, headers: () => headers });
  handler.sessionCreated();
  handler.sessionCreated();
  handler.sessionCreated();
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(kb.calls.filter((c) => c.method === "POST").length, 1);
  handler.dispose();
});

test("black-hole network: counts answers local within the budget, the work goes on and the next counts merges", async () => {
  let held = [];
  let hold = true;
  const kb = fakeKb();
  const real = kb.fetch;
  kb.fetch = (url, init) => (hold ? new Promise((resolve) => held.push(() => resolve(real(url, init)))) : real(url, init));
  kb.rows.set("kb_live_a", new Map([[hash("shared"), "2026-11-28"], [hash("other"), "2026-11-29"]]));
  const headers = [{ id: "a", createdAt: at(2026, 11, 30, 8) }, { id: "shared", createdAt: at(2026, 11, 28) }];
  const cloud = host.createCloud({ baseUrl: "https://kb.test", apiKey: "kb_live_a", file: null, fetch: (url, init) => kb.fetch(url, init), now: () => NOW.getTime() });
  const handler = host.createHandler({ file: null, cloud, listHeaders: async () => headers, now: () => NOW, syncDelayMs: 5, cloudBudgetMs: 30 });

  const started = Date.now();
  const local = { enabled: true, expanded: false, today: "2026-11-30", days: { "2026-11-30": 1, "2026-11-28": 1 } };
  assert.deepEqual(await handler.handle({ op: "counts" }), local, "local only, restored session once");
  assert.deepEqual(await handler.handle({ op: "counts" }), local);
  handler.sessionCreated();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(Date.now() - started < 1000, "answered within the budget");
  assert.equal(held.length, 1, "one upload in flight, no second one started");

  hold = false;
  for (const release of held) release();
  held = [];
  await handler.sync();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual((await handler.handle({ op: "counts" })).days, { "2026-11-30": 1, "2026-11-29": 1, "2026-11-28": 1 }, "merged, nothing twice");
  assert.equal(kb.calls.filter((c) => c.method === "POST").length, 1, "the rerun found nothing left to send");
  handler.dispose();
});

test("a batch answered 400 is given up (kept, counted locally once) and later batches still go", async () => {
  const kb = fakeKb({ fail: (method, n) => (method === "POST" && n === 1 ? 400 : null) });
  const syncFile = join(tmp(), "qiao-heatmap-sync.json");
  const headers = [];
  for (let i = 0; i < 1500; i++) headers.push({ id: `s${i}`, createdAt: at(2026, 11, 30, 8) });
  const handler = make({ kb, headers: () => headers, syncFile });
  assert.equal(await handler.sync(), true);
  assert.deepEqual(kb.calls.filter((c) => c.method === "POST").map((c) => c.body.sessions.length), [1000, 500]);
  assert.equal(kb.rows.get("kb_live_a").size, 500);
  const account = Object.values(JSON.parse(readFileSync(syncFile, "utf8")).accounts)[0];
  assert.equal(account.gaveUp.length, 1000);
  assert.equal(account.sids.length, 500);

  // Restart: nothing retried; 500 from the cloud + 1000 given up locally = 1500.
  const again = make({ kb, headers: () => headers, syncFile });
  assert.deepEqual((await again.handle({ op: "counts" })).days, { "2026-11-30": 1500 });
  assert.equal(kb.calls.filter((c) => c.method === "POST").length, 2);
});

test("401 / 403 / 429 are retried later, not given up; days kb would refuse are not sent", async () => {
  let clock = NOW.getTime();
  const kb = fakeKb({ fail: (method, n) => (method === "POST" && n === 1 ? 401 : null) });
  const cloud = host.createCloud({ baseUrl: "https://kb.test", apiKey: "kb_live_a", file: null, fetch: kb.fetch, now: () => clock });
  const sessions = [{ id: hash("a"), day: "2026-11-30" }, { id: hash("old"), day: "2020-01-01" }, { id: hash("ahead"), day: "2026-12-05" }];
  assert.equal(await cloud.upload(sessions), false);
  clock += 60 * 1000;
  assert.equal(await cloud.upload(sessions), true);
  assert.deepEqual(kb.calls.map((c) => c.body.sessions.map((s) => s.id)), [[hash("a")], [hash("a")]]);
});

test("404 / 405 / 410 (kb without this endpoint yet) and 5xx are retried later, never given up", async () => {
  for (const status of [404, 405, 410, 500]) {
    let clock = NOW.getTime();
    const kb = fakeKb({ fail: (method, n) => (method === "POST" && n === 1 ? status : null) });
    const cloud = host.createCloud({ baseUrl: "https://kb.test", apiKey: "kb_live_a", file: null, fetch: kb.fetch, now: () => clock });
    const sessions = [{ id: hash("a"), day: "2026-11-30" }];
    assert.equal(await cloud.upload(sessions), false, `${status} is a failure`);
    clock += status === 500 ? 60 * 1000 : 30 * 60 * 1000;
    assert.equal(await cloud.upload(sessions), true, `${status} retried and sent later`);
    assert.equal(kb.rows.get("kb_live_a").size, 1, `${status} not given up`);
  }
});

test("workspaces count apart: the team key's cloud days never show in the personal workspace", async () => {
  // kb keeps rows per key's workspace (fakeKb: per key). Team and personal are two homes, two keys.
  const kb = fakeKb();
  const team = [];
  for (let i = 0; i < 40; i++) team.push({ id: `t${i}`, createdAt: at(2026, 11, 20 + (i % 10)) });
  const personal = [{ id: "p1", createdAt: at(2026, 11, 30, 8) }];
  assert.equal(Object.values((await make({ kb, headers: () => team, apiKey: "kb_live_team" }).handle({ op: "counts" })).days).reduce((a, b) => a + b, 0), 40);
  const mine = await make({ kb, headers: () => personal, apiKey: "kb_live_personal" }).handle({ op: "counts" });
  assert.deepEqual(mine.days, { "2026-11-30": 1 });
});

test("a version 1 sync state (the old account-wide endpoint) is not trusted: everything goes up again", async () => {
  const kb = fakeKb();
  const syncFile = join(tmp(), "qiao-heatmap-sync.json");
  const headers = [{ id: "a", createdAt: at(2026, 11, 29) }, { id: "b", createdAt: at(2026, 11, 30, 8) }];
  const old = host.createCloud({ baseUrl: "https://kb.test", apiKey: "kb_live_a", file: null, fetch: kb.fetch });
  writeFileSync(syncFile, JSON.stringify({ version: 1, accounts: { [old.account]: { at: 1, sids: [hash("a"), hash("b")], gaveUp: [] } } }));
  assert.equal(await make({ kb, headers: () => headers, syncFile }).sync(), true);
  assert.deepEqual(kb.calls.filter((c) => c.method === "POST").flatMap((c) => c.body.sessions.map((x) => x.id)).sort(), [hash("a"), hash("b")].sort());
  assert.equal(JSON.parse(readFileSync(syncFile, "utf8")).version, 2);
});

test("kb without the per-workspace endpoint yet (404): local only, nothing sent again for half an hour, nothing given up", async () => {
  let clock = NOW.getTime();
  let missing = true;
  const kb = fakeKb({ fail: () => (missing ? 404 : null) });
  const headers = [{ id: "a", createdAt: at(2026, 11, 30, 8) }];
  const handler = make({ kb, headers: () => headers, cloudNow: () => clock });
  assert.deepEqual((await handler.handle({ op: "counts" })).days, { "2026-11-30": 1 });
  const sent = kb.calls.length;
  assert.equal(sent, 1, "the POST got 404; no GET after it");
  clock += 5 * 60 * 1000;
  handler.sessionCreated();
  assert.deepEqual((await handler.handle({ op: "counts" })).days, { "2026-11-30": 1 });
  assert.equal(kb.calls.length, sent, "neither upload nor read within half an hour");
  missing = false;
  clock += 30 * 60 * 1000;
  assert.deepEqual((await handler.handle({ op: "counts" })).days, { "2026-11-30": 1 }, "uploaded, then counted once through the cloud");
  assert.equal(kb.rows.get("kb_live_a").size, 1);
});
