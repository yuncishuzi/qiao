// node --test scripts/heatmap/heatmap.test.mjs
// dsh-qiao-heatmap (session heatmap on the new-session page): which sessions count, the per-day
// counts and the switch on the node half; the grid layout and the store on the browser half. The
// browser half is one ModuleLoader factory, loaded with a stub loader and stub React; nothing here
// touches the DOM.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-heatmap");
const host = await import(join(PLUGIN, "index.js"));

function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => (name === "react" ? { createElement: () => null } : {});
  new Function("window", readFileSync(join(PLUGIN, "client.js"), "utf8"))(window);
  return exported;
}
const client = loadClient().__test;

const at = (y, m, d, hh = 12) => new Date(y, m - 1, d, hh).getTime();

test("Agent and Bot sessions count, subagents and broken headers do not", () => {
  const times = host.countedTimes([
    { id: "a", createdAt: at(2026, 11, 1) },
    { id: "bot", createdAt: at(2026, 11, 2) },
    { id: "sub", createdAt: at(2026, 11, 2), origin: "subagent", parentSession: "a" },
    { id: "fork", createdAt: at(2026, 11, 3), parentSession: "a" },
    { id: "bad", createdAt: "yesterday" },
    null,
  ]);
  assert.deepEqual(times, [at(2026, 11, 1), at(2026, 11, 2), at(2026, 11, 3)]);
});

test("counts by local day over the last 53 weeks, today included", () => {
  const now = new Date(2026, 10, 30, 9);
  const { today, days } = host.countByDay([
    at(2026, 11, 30, 0), at(2026, 11, 30, 8), at(2026, 11, 29, 23),
    at(2026, 11, 30, 10), // later today than now: not yet
    at(2025, 11, 25, 0), // the first of the 371 days
    at(2025, 11, 24, 23), // the day before
  ], now);
  assert.equal(today, "2026-11-30");
  assert.deepEqual(days, { "2026-11-30": 2, "2026-11-29": 1, "2025-11-25": 1 });
});

test("handler: counts, cache until invalidated, switch persisted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qiao-heatmap-"));
  const file = join(dir, "qiao-heatmap.json");
  let lists = 0;
  let headers = [{ id: "a", createdAt: at(2026, 11, 30, 8) }];
  const make = () => host.createHandler({
    file,
    listHeaders: async () => {
      lists++;
      return headers;
    },
    now: () => new Date(2026, 10, 30, 9),
  });
  const handler = make();
  assert.deepEqual(await handler.handle({ op: "counts" }), { enabled: true, expanded: false, today: "2026-11-30", days: { "2026-11-30": 1 } });
  headers = [...headers, { id: "b", createdAt: at(2026, 11, 30, 8, 30) }];
  assert.equal((await handler.handle({ op: "counts" })).days["2026-11-30"], 1, "cached");
  assert.equal(lists, 1);
  handler.invalidate();
  assert.equal((await handler.handle({ op: "counts" })).days["2026-11-30"], 2);

  assert.deepEqual(await handler.handle({ op: "settings", enabled: false }), { enabled: false, expanded: false });
  assert.deepEqual(await handler.handle({ op: "counts" }), { enabled: false, expanded: false, today: null, days: {} });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { enabled: false, expanded: false });
  assert.deepEqual(await make().handle({ op: "settings" }), { enabled: false, expanded: false }, "read back after a restart");

  // 展开和开关分开存，改一个不动另一个。
  assert.deepEqual(await handler.handle({ op: "settings", expanded: true }), { enabled: false, expanded: true });
  assert.deepEqual(await handler.handle({ op: "settings", enabled: true }), { enabled: true, expanded: true });
  assert.equal((await handler.handle({ op: "counts" })).expanded, true);
  assert.deepEqual(await make().handle({ op: "settings" }), { enabled: true, expanded: true }, "expanded read back after a restart");

  await assert.rejects(handler.handle({ op: "settings", enabled: "no" }), { code: "heatmap/invalid" });
  await assert.rejects(handler.handle({ op: "settings", expanded: 1 }), { code: "heatmap/invalid" });
  await assert.rejects(handler.handle({ op: "nope" }), { code: "heatmap/invalid" });
});

test("handler: a failed listing is retried next time", async () => {
  let fail = true;
  const handler = host.createHandler({
    file: null,
    listHeaders: async () => {
      if (fail) throw new Error("disk");
      return [];
    },
    now: () => new Date(2026, 10, 30, 9),
  });
  await assert.rejects(handler.handle({ op: "counts" }), /disk/);
  fail = false;
  assert.deepEqual(await handler.handle({ op: "counts" }), { enabled: true, expanded: false, today: "2026-11-30", days: {} });
});

test("layout: one column a week, Monday on top, today in the last column, later days hidden", () => {
  // 2026-11-30 is a Monday.
  const { cells, total, scale } = client.layout("2026-11-30", 2, { "2026-11-30": 3, "2026-11-25": 1, "2026-11-01": 9 });
  assert.equal(cells.length, 14);
  assert.equal(cells[0].key, "2026-11-23");
  assert.equal(cells[7].key, "2026-11-30");
  assert.equal(cells[7].count, 3);
  assert.ok(cells.slice(8).every((cell) => cell.future));
  assert.equal(cells[2].count, 1);
  assert.equal(total, 4, "only the drawn days");
  assert.deepEqual(scale, [1, 3]);

  const sunday = client.layout("2026-11-29", 1, {});
  assert.equal(sunday.cells[0].key, "2026-11-23");
  assert.equal(sunday.cells[6].key, "2026-11-29");
  assert.ok(sunday.cells.every((cell) => !cell.future));
});

test("layout: month labels under the column holding the 1st, none crowded together", () => {
  const { months } = client.layout("2026-11-30", 53, {});
  assert.equal(months.at(-1).month, 10, "November last");
  for (let i = 1; i < months.length; i++) assert.ok(months[i].column - months[i - 1].column >= 3);
  const short = client.layout("2026-11-30", 2, {});
  assert.deepEqual(short.months, [{ column: 0, month: 10 }]);
});

test("level: four shades by rank among active days, one huge day doesn't flatten the rest", () => {
  const scale = client.scaleOf([1, 2, 3, 4, 5, 6, 7, 8].map((count) => ({ count })).concat({ count: 0 }));
  assert.deepEqual(scale, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => client.level(n, scale)), [0, 1, 1, 2, 2, 3, 3, 4, 4]);
  // 一天 263 个、其余 5–60 个：其余天仍然分出几档，不全是最浅。
  const spiky = client.scaleOf([5, 10, 20, 30, 40, 50, 60, 263].map((count) => ({ count })));
  assert.deepEqual(new Set([5, 10, 20, 30, 40, 50, 60].map((n) => client.level(n, spiky))), new Set([1, 2, 3, 4]));
  assert.equal(client.level(263, spiky), 4);
  // 每天都一样多：都算最深。
  assert.equal(client.level(3, [3, 3, 3]), 4);
  assert.equal(client.level(5, []), 0);
});

test("stats: streak back from today (or yesterday), this month vs last, busiest day", () => {
  const days = { "2026-11-30": 2, "2026-11-29": 1, "2026-11-28": 4, "2026-11-26": 9, "2026-10-31": 3, "2026-10-02": 9, "2026-12-01": 50 };
  assert.deepEqual(client.stats("2026-11-30", days), { streak: 3, month: 16, monthUp: true, busiest: { key: "2026-11-26", count: 9 } });
  const noToday = client.stats("2026-12-01", { "2026-11-30": 1, "2026-11-29": 1 });
  assert.equal(noToday.streak, 2, "today has none yet: count from yesterday");
  assert.equal(noToday.month, 0);
  assert.equal(noToday.monthUp, false);
  assert.equal(client.stats("2026-12-03", { "2026-12-01": 1 }).streak, 0, "yesterday had none either");
  assert.deepEqual(client.stats("2026-11-30", {}), { streak: 0, month: 0, monthUp: false, busiest: null });
  assert.equal(client.stats("2026-11-30", { "2026-11-02": 1 }).monthUp, false, "no sessions last month: no arrow");
});

test("weeksFor: a full year unless cells would drop under 8px", () => {
  assert.equal(client.weeksFor(640), 53);
  assert.equal(client.weeksFor(300), 24);
  assert.equal(client.weeksFor(50), 8);
});

test("store: refresh reads counts once at a time; switching on reads them again", async () => {
  const calls = [];
  let release;
  const store = client.createStore(async (body) => {
    calls.push(body);
    if (body.op === "settings") return { enabled: body.enabled };
    await new Promise((resolve) => (release = resolve));
    return { enabled: true, today: "2026-11-30", days: { "2026-11-30": 2 } };
  });
  const first = store.refresh();
  assert.equal(store.refresh(), first);
  release();
  await first;
  assert.deepEqual(store.getSnapshot(), { enabled: true, expanded: false, today: "2026-11-30", days: { "2026-11-30": 2 } });
  await store.setEnabled(false);
  assert.equal(store.getSnapshot().enabled, false);
  const again = store.setEnabled(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  release();
  await again;
  assert.deepEqual(calls.map((call) => call.op), ["counts", "settings", "settings", "counts"]);
});

test("recent: the last 30 days up to today, oldest first", () => {
  const { cells, total, scale } = client.recent("2026-11-30", { "2026-11-30": 3, "2026-11-01": 2, "2026-10-31": 9 });
  assert.equal(cells.length, 30);
  assert.equal(cells[0].key, "2026-11-01");
  assert.equal(cells.at(-1).key, "2026-11-30");
  assert.equal(total, 5, "Oct 31 is outside the 30 days");
  assert.deepEqual(scale, [2, 3]);
});

test("store: setExpanded flips at once and flips back when saving fails", async () => {
  let fail = false;
  const store = client.createStore(async (body) => {
    if (fail) throw new Error("offline");
    return { enabled: true, expanded: body.expanded };
  });
  await store.setExpanded(true);
  assert.equal(store.getSnapshot().expanded, true);
  fail = true;
  const pending = store.setExpanded(false);
  assert.equal(store.getSnapshot().expanded, false, "flipped before the host answers");
  await pending;
  assert.equal(store.getSnapshot().expanded, true, "flipped back");
});

test("zh and en have the same keys", () => {
  assert.deepEqual(Object.keys(client.DICTS.zh).sort(), Object.keys(client.DICTS.en).sort());
});

test("collapsed stats show only the streak (本月 would repeat 近 30 天, and its ↑ sits next to the expand arrow)", () => {
  let exported;
  const element = (type, props, ...children) => ({ type, props, children });
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? { createElement: element } : {})); } } };
  new Function("window", readFileSync(join(PLUGIN, "client.js"), "utf8"))(window);
  const { Stats } = exported.__test;
  const text = (node) => (node == null ? "" : typeof node === "string" ? node : Array.isArray(node) ? node.map(text).join("") : text(node.children));
  const t = (key, vars = {}) => `${key}:${Object.values(vars).join(",")}`;
  const days = { "2026-11-30": 2, "2026-11-29": 1, "2026-10-02": 1 };
  assert.equal(text(Stats({ t, today: "2026-11-30", days, compact: true })), "streak:2");
  assert.match(text(Stats({ t, today: "2026-11-30", days })), /streak:2.*thisMonth:3.*busiest:2/);
  assert.equal(Stats({ t, today: "2026-11-30", days: { "2026-11-01": 1 }, compact: true }), null, "no streak: nothing on the right but the arrow");
});
