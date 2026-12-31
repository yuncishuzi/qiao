// Tests for dsh-qiao-calendar's node half: the calendar_list / calendar_create /
// calendar_update / calendar_delete tools check their arguments locally, post { op, args } with the token to the
// shell's calendar endpoint (QIAO_CALENDAR_API), turn its answers into text
// the model can repeat, and turn its error codes into one plain sentence.
// The shell side (EventKit) lives in Go and is tested there.
// Run with the runtime's Node: "$RT/node" --test scripts/calendar/calendar.test.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-calendar");
const { apply, createTools, createRoutes, listText, eventLine, spanText, TOOL_NAMES, PREFIX } = await import(join(PLUGIN, "index.js"));

/** A fake shell: records each request, answers with `answer(body)`. */
let server;
let api;
let answer = () => ({ ok: true, value: {} });
const seen = [];
before(async () => {
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    seen.push({ method: req.method, path: req.url, auth: req.headers.authorization, type: req.headers["content-type"], body });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(answer(body)));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  api = `http://127.0.0.1:${server.address().port}/calendar`;
});
after(() => server.close());

function tools() {
  seen.length = 0;
  return Object.fromEntries(createTools({ api, token: "tok" }).map((t) => [t.name, t]));
}

const CALENDARS = [
  { id: "C1", title: "工作", source: "iCloud", writable: true },
  { id: "C2", title: "中国节假日", source: "订阅", writable: false },
];

test("tool names and parameter schemas", () => {
  const t = tools();
  assert.deepEqual(Object.keys(t), TOOL_NAMES);
  assert.deepEqual(TOOL_NAMES, ["calendar_list", "calendar_create", "calendar_update", "calendar_delete"]);
  for (const tool of Object.values(t)) {
    assert.equal(tool.parameters.type, "object");
    assert.equal(tool.parameters.additionalProperties, false);
    assert.equal(typeof tool.execute, "function");
    assert.equal(typeof tool.output.render, "function");
    for (const key of Object.keys(tool.parameters.properties)) assert.doesNotMatch(key, /route|path|url|endpoint|api/i, `${tool.name}.${key}`);
  }
  assert.deepEqual(Object.keys(t.calendar_list.parameters.properties).sort(), ["calendar", "from", "limit", "to"]);
  assert.equal(t.calendar_list.parameters.required, undefined);
  assert.deepEqual(t.calendar_create.parameters.required, ["title", "start"]);
  assert.deepEqual(
    Object.keys(t.calendar_create.parameters.properties).sort(),
    ["alarmMinutesBefore", "allDay", "calendar", "end", "location", "notes", "recurrence", "start", "timezone", "title"],
  );
  assert.deepEqual(t.calendar_create.parameters.properties.recurrence.properties.frequency.enum, ["daily", "weekly", "monthly", "yearly"]);
  assert.match(t.calendar_list.description, /系统日历/);
  assert.match(t.calendar_list.description, /calendar_create/);
  assert.match(t.calendar_create.description, /只在用户明确要建日程时调用/);
  assert.deepEqual(t.calendar_update.parameters.required, ["eventId"]);
  assert.deepEqual(Object.keys(t.calendar_update.parameters.properties).sort(), ["allDay", "end", "eventId", "location", "notes", "occurrenceStart", "start", "timezone", "title"]);
  assert.deepEqual(t.calendar_delete.parameters.required, ["eventId"]);
  assert.deepEqual(Object.keys(t.calendar_delete.parameters.properties).sort(), ["confirm", "eventId", "occurrenceStart"]);
});

test("a call posts {op,args} with the Bearer token", async () => {
  const t = tools();
  answer = () => ({ ok: true, value: { calendars: [], events: [], truncated: false } });
  await t.calendar_list.execute({ from: "2026-11-05T00:00:00+08:00", to: "2026-11-06T00:00:00+08:00", calendar: "工作" }, {});
  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, "POST");
  assert.equal(seen[0].path, "/calendar");
  assert.equal(seen[0].auth, "Bearer tok");
  assert.equal(seen[0].type, "application/json");
  assert.deepEqual(seen[0].body, { op: "list", args: { from: "2026-11-05T00:00:00+08:00", to: "2026-11-06T00:00:00+08:00", calendar: "工作", limit: 50 } });

  answer = () => ({ ok: true, value: { created: true, calendar: { id: "C1", title: "工作", source: "iCloud" }, start: "2026-11-05T14:00:00+08:00", end: "2026-11-05T14:30:00+08:00", allDay: false, eventId: "E9" } });
  await t.calendar_create.execute({ title: " 周会 ", start: "2026-11-05T14:00:00+08:00", recurrence: { frequency: "weekly", interval: 2 }, alarmMinutesBefore: 10 }, {});
  assert.deepEqual(seen[1].body, {
    op: "create",
    args: { title: "周会", start: "2026-11-05T14:00:00+08:00", end: "2026-11-05T14:30:00+08:00", allDay: false, recurrence: { frequency: "weekly", interval: 2 }, alarmMinutesBefore: 10 },
  });
});

test("list renders sentences the model can repeat", async () => {
  const t = tools();
  const value = {
    calendars: CALENDARS,
    events: [
      { id: "E1", title: "周会", start: "2026-11-05T14:00:00+08:00", end: "2026-11-05T15:00:00+08:00", allDay: false, location: "3 楼会议室", calendar: "C1" },
      { id: "E2", title: "立冬", start: "2026-11-07T00:00:00+08:00", end: "2026-11-07T23:59:59+08:00", allDay: true, calendar: "C2" },
    ],
    truncated: true,
  };
  answer = () => ({ ok: true, value });
  const got = await t.calendar_list.execute({ limit: 2 }, {});
  assert.deepEqual(got, value);
  const [{ type, text }] = t.calendar_list.output.render({ limit: 2 }, got);
  assert.equal(type, "text");
  assert.match(text, /11月5日 14:00–15:00 周会（工作 · iCloud）· 地点：3 楼会议室 \[id: E1\]/);
  assert.match(text, /11月7日 全天 立冬（中国节假日 · 订阅）/);
  assert.match(text, /中国节假日 · 订阅（只读，不能建日程） \[id: C2\]/);
  assert.match(text, /工作 · iCloud \[id: C1\]/);
  assert.match(text, /只列了前 2 条/);

  assert.equal(eventLine({ title: "出差", start: "2026-11-05", end: "2026-11-08T00:00:00+08:00", allDay: true, calendar: { title: "工作", source: "iCloud" } }, [], 2026), "11月5日–11月7日 全天 出差（工作 · iCloud）");
  assert.equal(spanText("2026-12-31T23:00:00+08:00", "2027-01-01T01:00:00+08:00", false, 2026), "12月31日 23:00–2027年1月1日 01:00");
  assert.match(listText({ calendars: CALENDARS, events: [] }, { from: "2026-11-05T00:00:00+08:00" }), /没有日程/);
});

test("list rejects a limit out of range without a request", async () => {
  const t = tools();
  for (const limit of [0, 201, -1, 1.5, "10"]) {
    await assert.rejects(t.calendar_list.execute({ limit }, {}), (err) => err.code === "invalid_argument" && /1 到 200/.test(err.message), `limit ${limit}`);
  }
  await assert.rejects(t.calendar_list.execute({ from: "明天" }, {}), { code: "invalid_argument" });
  await assert.rejects(t.calendar_list.execute({ from: "2026-11-06T00:00:00+08:00", to: "2026-11-05T00:00:00+08:00" }, {}), { code: "invalid_argument" });
  assert.equal(seen.length, 0);
  answer = () => ({ ok: true, value: { calendars: [], events: [] } });
  await t.calendar_list.execute({ limit: 200 }, {});
  await t.calendar_list.execute({ limit: 1 }, {});
  assert.equal(seen.length, 2);
});

test("create rejects missing title / start and an end before start locally", async () => {
  const t = tools();
  const start = "2026-11-05T14:00:00+08:00";
  await assert.rejects(t.calendar_create.execute({ start }, {}), (err) => err.code === "invalid_argument" && /title/.test(err.message));
  await assert.rejects(t.calendar_create.execute({ title: "   ", start }, {}), { code: "invalid_argument" });
  await assert.rejects(t.calendar_create.execute({ title: "周会" }, {}), (err) => err.code === "invalid_argument" && /start/.test(err.message));
  await assert.rejects(t.calendar_create.execute({ title: "周会", start: "2026-11-05 下午两点" }, {}), { code: "invalid_argument" });
  await assert.rejects(t.calendar_create.execute({ title: "周会", start: "2026-11-05T14:00:00" }, {}), { code: "invalid_argument" }, "no offset");
  await assert.rejects(t.calendar_create.execute({ title: "周会", start: "2026-02-30T14:00:00+08:00" }, {}), { code: "invalid_argument" });
  await assert.rejects(t.calendar_create.execute({ title: "周会", start, end: "2026-11-05T13:00:00+08:00" }, {}), (err) => err.code === "invalid_argument" && /早于/.test(err.message));
  // Same instant in another offset is not earlier.
  await assert.rejects(t.calendar_create.execute({ title: "周会", start, end: "2026-11-05T05:59:00Z" }, {}), { code: "invalid_argument" });
  await assert.rejects(t.calendar_create.execute({ title: "周会", start, timezone: "Mars/Olympus" }, {}), { code: "invalid_argument" });
  await assert.rejects(t.calendar_create.execute({ title: "周会", start, alarmMinutesBefore: -5 }, {}), { code: "invalid_argument" });
  assert.equal(seen.length, 0, "nothing reached the shell");
});

test("create fills end, accepts all-day dates", async () => {
  const t = tools();
  answer = () => ({ ok: true, value: { created: true, calendar: { id: "C1", title: "工作", source: "iCloud" }, start: "2026-11-05", end: "2026-11-05", allDay: true, eventId: "E2" } });
  await t.calendar_create.execute({ title: "跨夜", start: "2026-11-05T23:45:00-05:30" }, {});
  assert.equal(seen[0].body.args.end, "2026-11-06T00:15:00-05:30");
  await t.calendar_create.execute({ title: "年假", start: "2026-11-05", allDay: true, timezone: "Asia/Shanghai" }, {});
  assert.deepEqual(seen[1].body.args, { title: "年假", start: "2026-11-05", allDay: true, timezone: "Asia/Shanghai" });
  const [{ text }] = t.calendar_create.output.render({ title: "年假", start: "2026-11-05", allDay: true }, { calendar: { title: "工作", source: "iCloud" }, start: "2026-11-05", end: "2026-11-05", allDay: true, eventId: "E2" });
  assert.match(text, /已在「工作 · iCloud」建好日程：11月5日 全天 年假/);
});

test("an invalid recurrence frequency is rejected", async () => {
  const t = tools();
  const base = { title: "晨会", start: "2026-11-05T09:00:00+08:00" };
  for (const recurrence of [{ frequency: "hourly" }, {}, { frequency: "WEEKLY" }, "weekly", { frequency: "daily", interval: 0 }, { frequency: "daily", until: "下周" }, { frequency: "daily", until: "2026-10-01" }]) {
    await assert.rejects(t.calendar_create.execute({ ...base, recurrence }, {}), { code: "invalid_argument" }, JSON.stringify(recurrence));
  }
  assert.equal(seen.length, 0);
  answer = () => ({ ok: true, value: { created: true } });
  await t.calendar_create.execute({ ...base, recurrence: { frequency: "daily", until: "2026-12-31" } }, {});
  assert.deepEqual(seen[0].body.args.recurrence, { frequency: "daily", until: "2026-12-31" });
});

test("shell errors become an Error with the original code and a plain sentence", async () => {
  const t = tools();
  const cases = [
    ["permission_denied", {}, "Qiao 还没有日历权限。请在 系统设置 → 隐私与安全性 → 日历 里打开 Qiao，然后重试。"],
    ["permission_restricted", {}, "这台电脑的日历访问被系统限制（家长控制或描述文件），Qiao 用不了。"],
    ["calendar_read_only", { calendar: "中国节假日" }, "「中国节假日」是只读日历（订阅或共享），不能往里建日程。"],
    ["calendar_not_found", {}, "系统里没有可写的日历，请在系统日历里至少保留一个可写日历。"],
    ["too_many_occurrences", { recurrence: { frequency: "daily" } }, "重复次数超过 100 次上限，请在 until 里给个结束日期。"],
  ];
  for (const [code, extra, message] of cases) {
    answer = () => ({ ok: false, error: { code, message: "EventKit said no" } });
    await assert.rejects(t.calendar_create.execute({ title: "周会", start: "2026-11-05T14:00:00+08:00", ...extra }, {}), (err) => {
      assert.ok(err instanceof Error);
      assert.equal(err.code, code);
      assert.equal(err.message, message);
      return true;
    });
  }
  // The shell may name the read-only calendar itself.
  answer = () => ({ ok: false, error: { code: "calendar_read_only", message: "read only", calendar: "家人共享" } });
  await assert.rejects(t.calendar_create.execute({ title: "a", start: "2026-11-05T14:00:00+08:00" }, {}), { code: "calendar_read_only", message: "「家人共享」是只读日历（订阅或共享），不能往里建日程。" });
  // list errors are not swallowed either.
  answer = () => ({ ok: false, error: { code: "permission_denied", message: "denied" } });
  await assert.rejects(t.calendar_list.execute({}, {}), { code: "permission_denied" });
  answer = () => ({ ok: false, error: { code: "invalid_argument", message: "bad calendar id" } });
  await assert.rejects(t.calendar_list.execute({}, {}), { code: "invalid_argument", message: "日历参数不对：bad calendar id。改正后再试。" });
  answer = () => ({ ok: false, error: { code: "unsupported", message: "op" } });
  await assert.rejects(t.calendar_list.execute({}, {}), (err) => err.code === "unsupported" && /不支持/.test(err.message));
});

test("an unreachable shell is a plain error, not a crash", async () => {
  const [list] = createTools({ api: "http://127.0.0.1:1/calendar", token: "tok" });
  await assert.rejects(list.execute({}, {}), (err) => err.code === "unavailable" && /连不上/.test(err.message));
});

function fakeCtx() {
  const registered = [];
  const routes = [];
  const injects = [];
  const ctx = {
    on: () => {},
    inject(names, fn) {
      injects.push(names);
      fn({
        effect: (f) => f(),
        tools: { register: (tool) => registered.push(tool.name) },
        webServer: { register: (route) => routes.push(route.path) },
        connection: { requestRejection: () => undefined },
      });
    },
  };
  return { ctx, registered, routes, injects };
}

test("no tools without QIAO_CALENDAR_API (or its token)", () => {
  for (const env of [{}, { QIAO_CALENDAR_TOKEN: "tok" }, { QIAO_CALENDAR_API: api }]) {
    const { ctx, registered, injects } = fakeCtx();
    apply(ctx, env);
    assert.deepEqual(registered, [], JSON.stringify(env));
    assert.ok(!injects.some((names) => names.includes("tools")));
  }
  const { ctx, registered, routes } = fakeCtx();
  apply(ctx, { QIAO_CALENDAR_API: api, QIAO_CALENDAR_TOKEN: "tok", QIAO_CALENDAR_ENABLED: "1" });
  assert.deepEqual(registered, TOOL_NAMES);
  assert.deepEqual(routes, [PREFIX]);
});

// The shell always serves its endpoint so the card can switch the calendar on;
// the switch only decides whether the model gets the tools.
test("the endpoint exists while the calendar is off, but registers no tools", () => {
  const { ctx, registered, routes, injects } = fakeCtx();
  apply(ctx, { QIAO_CALENDAR_API: api, QIAO_CALENDAR_TOKEN: "tok", QIAO_CALENDAR_ENABLED: "0" });
  assert.deepEqual(registered, []);
  assert.ok(!injects.some((names) => names.includes("tools")), "no tools inject while off");
  assert.deepEqual(routes, [PREFIX], "the card still reaches the switch");
});

test("the card's settings route forwards only op=settings", async () => {
  const handler = createRoutes({ reject: () => undefined, service: { api, token: "tok" } });
  async function call(body, headers = { "x-qiao-calendar": "1" }) {
    const req = Object.assign((async function* () { yield JSON.stringify(body); })(), { method: "POST", url: `${PREFIX}/settings`, headers });
    let status = 0;
    let out = "";
    await handler(req, { writeHead: (s) => (status = s), end: (b) => (out = b ?? "") });
    return { status, body: out ? JSON.parse(out) : null };
  }
  seen.length = 0;
  answer = (b) => ({ ok: true, value: { enabled: b.args.enabled ?? true } });
  assert.deepEqual((await call({})).body, { ok: true, value: { enabled: true } });
  assert.deepEqual((await call({ enabled: false, op: "create" })).body, { ok: true, value: { enabled: false } });
  assert.deepEqual(seen.map((s) => s.body), [{ op: "settings", args: {} }, { op: "settings", args: { enabled: false } }]);
  assert.equal((await call({}, {})).status, 403);
  const off = createRoutes({ reject: () => undefined, service: null });
  const req = Object.assign((async function* () {})(), { method: "POST", url: `${PREFIX}/settings`, headers: { "x-qiao-calendar": "1" } });
  let out = "";
  await off(req, { writeHead: () => {}, end: (b) => (out = b) });
  assert.equal(JSON.parse(out).ok, false);
});

// ── calendar_update / calendar_delete ─────────────────────────────────────
// A fake shell injected as fetch: answers op=get with `old`, records every op.

const Y = new Date().getFullYear();
const at = (day, time) => `${Y}-11-${day}T${time}:00.000+08:00`;
const EXEC = { agent: { session: "s1" }, callId: "call-1" };

function oldEvent(extra = {}) {
  return {
    eventId: "E1",
    title: "周会",
    start: at("05", "14:00"),
    end: at("05", "15:00"),
    allDay: false,
    location: "3楼",
    notes: "带电脑",
    calendar: { id: "C1", title: "工作", source: "iCloud", writable: true },
    recurring: false,
    seriesId: "S1",
    timezone: "Asia/Shanghai",
    ...extra,
  };
}

/**
 * @param opts.old - op=get 的回答（`null` → event_not_found）；也可以是按 get 的 args 回答的函数。
 * @param opts.outcome - 审批结果；`null` 时不给 approval 服务。
 * @param opts.reply - op=update / op=delete 的回答。
 */
function shell({ old = oldEvent(), outcome = "allowed-once", reply } = {}) {
  const ops = [];
  const cards = [];
  const fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    ops.push(body);
    let out;
    const current = typeof old === "function" ? old(body.args) : old;
    if (body.op === "get") out = current === null ? { ok: false, error: { code: "event_not_found", message: "gone" } } : { ok: true, value: current };
    else out = reply ? reply(body) : { ok: true, value: body.op === "update" ? { updated: true, title: current?.title, calendar: current?.calendar, changes: [] } : { deleted: true, title: current?.title, start: current?.start, end: current?.end, calendar: current?.calendar } };
    return { status: 200, json: async () => out };
  };
  const approval = outcome === null ? undefined : { request: async (req) => (cards.push(req), outcome) };
  const t = Object.fromEntries(createTools({ api: "http://shell/calendar", token: "tok", fetch, approval: () => approval }).map((tool) => [tool.name, tool]));
  return { t, ops, cards, sent: (op) => ops.filter((o) => o.op === op) };
}

test("update sends only the fields that changed, after the user allows it", async () => {
  const s = shell();
  await s.t.calendar_update.execute({ eventId: "E1", title: "周会", start: at("05", "16:00"), location: "5楼", notes: "带电脑" }, EXEC);
  assert.deepEqual(s.ops.map((o) => o.op), ["get", "update"]);
  assert.deepEqual(s.ops[0].args, { eventId: "E1" });
  assert.deepEqual(s.sent("update")[0].args, { eventId: "E1", start: at("05", "16:00"), location: "5楼" });
  assert.equal(s.cards.length, 1);
  const card = s.cards[0];
  assert.equal(card.toolName, "calendar_update");
  assert.equal(card.agent, EXEC.agent);
  assert.equal(card.callId, "call-1");
  assert.match(card.displayReason.zh, /修改日程「周会」（工作 · iCloud）/);
  assert.match(card.displayReason.zh, /时间：11月5日 14:00–15:00 → 11月5日 16:00–17:00/);
  assert.match(card.displayReason.zh, /地点：3楼 → 5楼/);
  assert.doesNotMatch(card.displayReason.zh, /标题|备注|重复/);

  // Only end: the start is not sent. Start moved but end given as the old end: end must go too.
  const e = shell();
  await e.t.calendar_update.execute({ eventId: "E1", end: at("05", "15:30") }, EXEC);
  assert.deepEqual(e.sent("update")[0].args, { eventId: "E1", end: at("05", "15:30") });
  assert.match(e.cards[0].displayReason.zh, /11月5日 14:00–15:00 → 11月5日 14:00–15:30/);
  const both = shell();
  await both.t.calendar_update.execute({ eventId: "E1", start: at("05", "14:30"), end: at("05", "15:00") }, EXEC);
  assert.deepEqual(both.sent("update")[0].args, { eventId: "E1", start: at("05", "14:30"), end: at("05", "15:00") });
  // Same instant in another offset is not a change; an end the shell would derive anyway is not sent.
  const same = shell();
  await same.t.calendar_update.execute({ eventId: "E1", start: `${Y}-11-05T08:00:00Z`, end: `${Y}-11-05T09:00:00Z`, location: "5楼" }, EXEC);
  assert.deepEqual(same.sent("update")[0].args, { eventId: "E1", start: `${Y}-11-05T08:00:00Z`, location: "5楼" });
  // Clearing a field is a change.
  const clear = shell();
  await clear.t.calendar_update.execute({ eventId: "E1", notes: "" }, EXEC);
  assert.deepEqual(clear.sent("update")[0].args, { eventId: "E1", notes: "" });
  assert.match(clear.cards[0].displayReason.zh, /备注：带电脑 → （清空）/);
});

test("update with nothing really changed asks nobody and writes nothing", async () => {
  const s = shell();
  const value = await s.t.calendar_update.execute({ eventId: "E1", title: "周会", location: "3楼", start: at("05", "14:00") }, EXEC);
  assert.deepEqual(s.ops.map((o) => o.op), ["get"]);
  assert.equal(s.cards.length, 0);
  assert.equal(value.updated, false);
  assert.match(s.t.calendar_update.output.render({}, value)[0].text, /没有要改的/);
});

test("update renders the shell's changes and conflicts", () => {
  const { t } = shell();
  const [{ text }] = t.calendar_update.output.render({}, {
    updated: true,
    title: "周会",
    calendar: { id: "C1", title: "工作", source: "iCloud" },
    changes: [{ field: "start", from: at("05", "14:00"), to: at("05", "16:00") }, { field: "location", from: "3楼", to: "5楼" }],
    conflicts: [{ title: "面试", start: at("05", "16:30"), end: at("05", "17:30") }],
  });
  assert.match(text, /已修改「周会」（工作 · iCloud）/);
  assert.match(text, /开始：11月5日 14:00 → 11月5日 16:00/);
  assert.match(text, /地点：3楼 → 5楼/);
  assert.match(text, /重叠[\s\S]*11月5日 16:30–17:30 面试/);
});

test("full access (approval policy never) changes and deletes without a card", async () => {
  const s = shell({ outcome: "rejected" });
  const approval = { effectivePolicy: () => "never", request: async () => assert.fail("no card under full access") };
  const t = Object.fromEntries(createTools({ api: "http://shell/calendar", token: "tok", fetch: async (_u, init) => {
    const body = JSON.parse(init.body);
    s.ops.push(body);
    return { status: 200, json: async () => ({ ok: true, value: body.op === "get" ? oldEvent() : body.op === "update" ? { updated: true, title: "周会", changes: [] } : { deleted: true, title: "周会" } }) };
  }, approval: () => approval }).map((tool) => [tool.name, tool]));
  await t.calendar_update.execute({ eventId: "E1", title: "周例会" }, EXEC);
  await t.calendar_delete.execute({ eventId: "E1", confirm: true }, EXEC);
  assert.equal(s.sent("update").length, 1);
  assert.equal(s.sent("delete").length, 1);
});

test("a rejected or cancelled approval writes nothing", async () => {
  for (const [outcome, code] of [["rejected", "rejected"], ["cancelled", "cancelled"], ["timed-out", "approval_unavailable"]]) {
    const u = shell({ outcome });
    await assert.rejects(u.t.calendar_update.execute({ eventId: "E1", title: "周例会" }, EXEC), (err) => err.code === code && /没有改动|没有确认通道/.test(err.message), outcome);
    assert.equal(u.cards.length, 1);
    assert.deepEqual(u.sent("update"), [], `${outcome}: no op=update`);
    const d = shell({ outcome });
    await assert.rejects(d.t.calendar_delete.execute({ eventId: "E1", confirm: true }, EXEC), { code }, outcome);
    assert.equal(d.cards.length, 1);
    assert.deepEqual(d.sent("delete"), [], `${outcome}: no op=delete`);
  }
});

test("delete asks in words first, and only confirm: true brings the approval card", async () => {
  const s = shell();
  const first = await s.t.calendar_delete.execute({ eventId: "E1" }, EXEC);
  assert.equal(s.cards.length, 0, "no approval on the first call");
  assert.deepEqual(s.ops.map((o) => o.op), ["get"], "nothing deleted");
  const [{ text }] = s.t.calendar_delete.output.render({ eventId: "E1" }, first);
  assert.equal(text, "确认要删除「周会」（11月5日 14:00–15:00，工作 · iCloud）吗？删除后无法恢复。确定就再调用一次，带 confirm: true。");

  const done = await s.t.calendar_delete.execute({ eventId: "E1", confirm: true }, EXEC);
  assert.equal(s.cards.length, 1);
  const card = s.cards[0];
  assert.equal(card.toolName, "calendar_delete");
  assert.equal(card.displayReason.zh, "删除日程「周会」\n时间：11月5日 14:00–15:00\n日历：工作 · iCloud\n删除后无法恢复。");
  assert.deepEqual(s.sent("delete").map((o) => o.args), [{ eventId: "E1" }]);
  assert.equal(s.t.calendar_delete.output.render({}, done)[0].text, "已删除「周会」（11月5日 14:00–15:00，工作 · iCloud）。");
  await assert.rejects(s.t.calendar_delete.execute({ eventId: "E1", confirm: "yes" }, EXEC), { code: "invalid_argument" });
  await assert.rejects(s.t.calendar_delete.execute({}, EXEC), { code: "invalid_argument" });
});

test("a repeating event says every repeat changes", async () => {
  const old = oldEvent({ recurring: true });
  const u = shell({ old });
  await u.t.calendar_update.execute({ eventId: "E1", location: "5楼" }, EXEC);
  assert.match(u.cards[0].displayReason.zh, /这是一条重复日程，将修改全部重复。/);
  const d = shell({ old });
  const first = await d.t.calendar_delete.execute({ eventId: "E1" }, EXEC);
  assert.match(first.message, /重复日程/);
  await d.t.calendar_delete.execute({ eventId: "E1", confirm: true }, EXEC);
  assert.match(d.cards[0].displayReason.zh, /这是一条重复日程，将删除全部重复。/);
  assert.match(d.cards[0].displayReason.zh, /删除后无法恢复/);
});

test("event_not_found and calendar_read_only: codes and sentences", async () => {
  const gone = "这条日程已经不在了（可能被改过或删掉），请重新列一次日历。";
  for (const call of [(t) => t.calendar_update.execute({ eventId: "E9", title: "x" }, EXEC), (t) => t.calendar_delete.execute({ eventId: "E9" }, EXEC), (t) => t.calendar_delete.execute({ eventId: "E9", confirm: true }, EXEC)]) {
    const s = shell({ old: null });
    await assert.rejects(call(s.t), { code: "event_not_found", message: gone });
    assert.equal(s.cards.length, 0);
    assert.deepEqual(s.ops.map((o) => o.op), ["get"]);
  }
  // Read-only per op=get: refused before any card.
  const ro = oldEvent({ calendar: { id: "C2", title: "中国节假日", source: "订阅", writable: false } });
  const u = shell({ old: ro });
  await assert.rejects(u.t.calendar_update.execute({ eventId: "E1", title: "x" }, EXEC), { code: "calendar_read_only", message: "「中国节假日」是只读日历（订阅或共享），里面的日程不能修改。" });
  const d = shell({ old: ro });
  await assert.rejects(d.t.calendar_delete.execute({ eventId: "E1", confirm: true }, EXEC), { code: "calendar_read_only", message: "「中国节假日」是只读日历（订阅或共享），里面的日程不能删除。" });
  assert.equal(u.cards.length + d.cards.length, 0);
  // Read-only per the shell at write time: the calendar's name comes from op=get.
  const late = shell({ reply: () => ({ ok: false, error: { code: "calendar_read_only", message: "read only" } }) });
  await assert.rejects(late.t.calendar_update.execute({ eventId: "E1", title: "x" }, EXEC), { code: "calendar_read_only", message: "「工作」是只读日历（订阅或共享），里面的日程不能修改。" });
  const lateDelete = shell({ reply: () => ({ ok: false, error: { code: "event_not_found", message: "gone" } }) });
  await assert.rejects(lateDelete.t.calendar_delete.execute({ eventId: "E1", confirm: true }, EXEC), { code: "event_not_found", message: gone });
});

test("update and delete do nothing without an approval channel", async () => {
  for (const [s, exec] of [[shell({ outcome: null }), EXEC], [shell(), {}]]) {
    await assert.rejects(s.t.calendar_update.execute({ eventId: "E1", title: "x" }, exec), (err) => err.code === "approval_unavailable" && /没有确认通道/.test(err.message));
    await assert.rejects(s.t.calendar_delete.execute({ eventId: "E1", confirm: true }, exec), { code: "approval_unavailable" });
    assert.deepEqual(s.ops, [], "nothing reached the shell");
    assert.equal(s.cards.length, 0);
  }
});

test("delete's first step needs no approval channel and still answers", async () => {
  for (const [s, exec] of [[shell({ outcome: null }), EXEC], [shell(), {}]]) {
    const first = await s.t.calendar_delete.execute({ eventId: "E1" }, exec);
    assert.equal(first.confirmRequired, true);
    assert.match(first.message, /确认要删除「周会」（11月5日 14:00–15:00，工作 · iCloud）吗？删除后无法恢复。/);
    assert.deepEqual(s.ops.map((o) => o.op), ["get"], "only read, nothing deleted");
    assert.equal(s.cards.length, 0);
  }
});

test("update checks its arguments locally", async () => {
  const s = shell();
  for (const args of [{}, { eventId: "" }, { eventId: "E1", title: "  " }, { eventId: "E1", start: "明天" }, { eventId: "E1", timezone: "Mars/Olympus" }, { eventId: "E1", allDay: "yes" }, { eventId: "E1", start: at("05", "16:00"), end: at("05", "15:00") }]) {
    await assert.rejects(s.t.calendar_update.execute(args, EXEC), { code: "invalid_argument" }, JSON.stringify(args));
  }
  assert.deepEqual(s.ops, []);
  // Only end, but before the event's start: caught after op=get, before any card.
  await assert.rejects(s.t.calendar_update.execute({ eventId: "E1", end: at("05", "13:00") }, EXEC), { code: "invalid_argument" });
  assert.equal(s.cards.length, 0);
  // A changed time zone is sent and shown.
  const z = shell();
  await z.t.calendar_update.execute({ eventId: "E1", timezone: "Asia/Tokyo" }, EXEC);
  assert.deepEqual(z.sent("update")[0].args, { eventId: "E1", timezone: "Asia/Tokyo" });
  assert.match(z.cards[0].displayReason.zh, /时区：Asia\/Shanghai → Asia\/Tokyo/);
});

// ── one series, three repeats ─────────────────────────────────────────────
// Every repeat has id R1; occurrenceStart picks which one. The fake shell
// answers op=get the way calendar_darwin.go does: the occurrence sitting at
// occurrenceStart, else the master plus seriesStart.

const SERIES = ["05", "12", "19"].map((day) => oldEvent({ eventId: "R1", title: "晨会", start: at(day, "14:00"), end: at(day, "15:00"), recurring: true, seriesId: "S-R1" }));
const MASTER = SERIES[0];

function seriesGet(args) {
  const want = args.occurrenceStart === undefined ? null : Date.parse(args.occurrenceStart);
  const hit = SERIES.find((o) => Date.parse(o.start) === want);
  return hit ?? { ...MASTER, seriesStart: MASTER.start, seriesEnd: MASTER.end };
}

/** What the shell does with op=update: measure against the base, put the same shift on the master, list what changed. */
function seriesUpdate(body) {
  const base = seriesGet(body.args);
  const shift = body.args.start === undefined ? 0 : Date.parse(body.args.start) - Date.parse(base.start);
  const changes = [];
  if (shift !== 0) changes.push({ field: "start", from: base.start, to: body.args.start });
  if (body.args.timezone !== undefined && body.args.timezone !== base.timezone) changes.push({ field: "timezone", from: base.timezone, to: body.args.timezone });
  return {
    ok: true,
    value: {
      updated: changes.length > 0,
      title: base.title,
      calendar: base.calendar,
      changes,
      masterStart: new Date(Date.parse(MASTER.start) + shift).toISOString(),
      ...(base.seriesStart ? { seriesStart: base.seriesStart, seriesEnd: base.seriesEnd } : {}),
    },
  };
}

test("calendar_list marks repeats with their occurrenceStart", () => {
  const text = listText({ calendars: CALENDARS, events: SERIES.map((o) => ({ id: o.eventId, title: o.title, start: o.start, end: o.end, allDay: false, calendar: "C1", recurring: true })) });
  assert.match(text, new RegExp(`11月19日 14:00–15:00 晨会（工作 · iCloud） \\[id: R1\\] \\[occurrenceStart: ${at("19", "14:00").replace(/[.+]/g, "\\$&")}\\]`));
  assert.doesNotMatch(listText({ calendars: CALENDARS, events: [{ id: "E1", title: "周会", start: at("05", "14:00"), end: at("05", "15:00"), calendar: "C1" }] }), /occurrenceStart/);
});

test("moving the third repeat shifts by two hours from that repeat, not by two weeks", async () => {
  const s = shell({ old: seriesGet, reply: seriesUpdate });
  const value = await s.t.calendar_update.execute({ eventId: "R1", occurrenceStart: at("19", "14:00"), start: at("19", "16:00") }, EXEC);
  assert.deepEqual(s.ops[0], { op: "get", args: { eventId: "R1", occurrenceStart: at("19", "14:00") } });
  const [update] = s.sent("update");
  assert.deepEqual(update.args, { eventId: "R1", occurrenceStart: at("19", "14:00"), start: at("19", "16:00") });
  const shift = Date.parse(update.args.start) - Date.parse(update.args.occurrenceStart);
  assert.equal(shift, 2 * 3600_000, "+2 hours against 11/19");
  assert.notEqual(Date.parse(update.args.start) - Date.parse(MASTER.start), shift, "not measured from the master (that would be +14 days)");
  assert.equal(Date.parse(value.masterStart), Date.parse(at("05", "16:00")), "the master moves to 16:00 on its own day");
  const card = s.cards[0].displayReason.zh;
  assert.match(card, /时间：11月19日 14:00–15:00 → 11月19日 16:00–17:00/);
  assert.match(card, /这是一条重复日程，将修改全部重复。/);
  assert.doesNotMatch(card, /整条序列从/);
});

test("delete with the third repeat's occurrenceStart speaks of 11/19", async () => {
  const s = shell({ old: seriesGet });
  const first = await s.t.calendar_delete.execute({ eventId: "R1", occurrenceStart: at("19", "14:00") }, EXEC);
  assert.match(first.message, /确认要删除「晨会」（11月19日 14:00–15:00，工作 · iCloud）吗？删除后无法恢复。这是一条重复日程，将删除全部重复。/);
  assert.doesNotMatch(first.message, /整条序列从/);
  await s.t.calendar_delete.execute({ eventId: "R1", occurrenceStart: at("19", "14:00"), confirm: true }, EXEC);
  assert.match(s.cards[0].displayReason.zh, /时间：11月19日 14:00–15:00/);
  assert.deepEqual(s.sent("delete").map((o) => o.args), [{ eventId: "R1", occurrenceStart: at("19", "14:00") }]);
});

test("without occurrenceStart the whole series is named by where it starts", async () => {
  const d = shell({ old: seriesGet });
  const first = await d.t.calendar_delete.execute({ eventId: "R1" }, EXEC);
  assert.match(first.message, /这是一条重复日程，整条序列从 11月5日 14:00 开始，将删除全部重复。/);
  await d.t.calendar_delete.execute({ eventId: "R1", confirm: true }, EXEC);
  assert.match(d.cards[0].displayReason.zh, /整条序列从 11月5日 14:00 开始，将删除全部重复。/);
  const u = shell({ old: seriesGet, reply: seriesUpdate });
  const value = await u.t.calendar_update.execute({ eventId: "R1", location: "5楼" }, EXEC);
  assert.match(u.cards[0].displayReason.zh, /整条序列从 11月5日 14:00 开始，将修改全部重复。/);
  assert.equal(value.seriesStart, MASTER.start);
  // A bad occurrenceStart is refused locally.
  await assert.rejects(u.t.calendar_update.execute({ eventId: "R1", occurrenceStart: "第三次", title: "x" }, EXEC), { code: "invalid_argument" });
  await assert.rejects(u.t.calendar_delete.execute({ eventId: "R1", occurrenceStart: "第三次" }, EXEC), { code: "invalid_argument" });
});

test("changing only the time zone leaves one row in changes", async () => {
  const s = shell({ old: seriesGet, reply: seriesUpdate });
  const value = await s.t.calendar_update.execute({ eventId: "R1", occurrenceStart: at("12", "14:00"), timezone: "Asia/Tokyo" }, EXEC);
  assert.deepEqual(s.sent("update")[0].args, { eventId: "R1", occurrenceStart: at("12", "14:00"), timezone: "Asia/Tokyo" });
  assert.equal(value.updated, true);
  assert.deepEqual(value.changes, [{ field: "timezone", from: "Asia/Shanghai", to: "Asia/Tokyo" }]);
  const [{ text }] = s.t.calendar_update.output.render({}, value);
  assert.match(text, /已修改「晨会」[\s\S]*- 时区：Asia\/Shanghai → Asia\/Tokyo/);
});
