// Unit tests for the dsh-qiao-bot plugin (client.js): the api/bot call, the
// api/bot/feed reader, the team and chat sources, the Agent/Bot mode switch,
// the rules the pages draw by (team order, status line, chat rows), and how
// apply() swaps the sidebar and main panel on a mode change. Everything runs
// against fakes; no dsh, no DS-Bot host, no DOM.
// Run with the runtime's Node: "$RT/node" --test scripts/bot/bot.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");

function loadClient(react = {}, animationFrame) {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => {
    if (name === "react") return { createElement: () => null, useRef: () => ({ current: null }), useSyncExternalStore: (_, read) => read(), ...react };
    return {};
  };
  const source = readFileSync(CLIENT, "utf8");
  if (animationFrame === undefined) new Function("window", source)(window);
  else new Function("window", "requestAnimationFrame", source)(window, animationFrame);
  return exported;
}

const client = loadClient();
const { createSeen, createTails, createCall, openFeed, createTeam, createChat, createRoomChat, createModeStore, createSource, useSelect, BotError } = client;
const { memoryTidyText, createNotifier, agentAlerts, agentTitle, botWaitAlerts, botWaitText, createAttention, createQuickSkip, agentAttention, botAttention, creditShare, usageRows, actionText, uploadsPayload, sizeText, hiddenOf, unreadOf, scheduleWhen, memoryGroups, whenText, scopeText, levelName, errorText, COLOR_IDS, noticeText, mentionSpans, boldMentions, roomOrder, roomStatus, roomQuestions, memberStateOf, groupPartView, pendingCards, pendingCardsOf, viewT, VIEW_SLOT, parseEvent, indexRoster, CATCH_UP_MS, MODE_KEY, DICTS, teamOrder, waitingFor, modelGone, doingText, botStatus, modelChoices, chatRows, answerText, timeLabel, colorSlot, initialOf, quotaHitOf, foldedOf, placeSides } = client.__test;

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await tick();
};

/** A promise with its resolve and reject handed out. */
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const json = (value, status = 200) => ({ ok: status === 200, status, json: async () => value });

test("the plugin exports apply and asks for locale, slots, layout and connection", () => {
  assert.equal(typeof client.apply, "function");
  assert.deepEqual(client.inject, ["locale", "slots", "layout", "connection"]);
});

// dsh's cordis throws on reading a service the plugin did not inject ("cannot get property … without
// inject"), even through ?., and one such read at apply time keeps the whole plugin from booting.
test("every ctx service the client reads is injected", () => {
  const core = new Set(["effect", "inject", "on", "emit", "plugin", "provide", "set", "get"]);
  for (const name of ["dsh-qiao-bot"]) {
    const file = join(dirname(fileURLToPath(import.meta.url)), `../../internal/app/plugins/${name}/client.js`);
    const source = readFileSync(file, "utf8");
    const declared = /const inject = (\[[^\]]*\]);/.exec(source);
    assert.ok(declared, `${name}: no inject list`);
    const injected = new Set(JSON.parse(declared[1]));
    const used = new Set([...source.matchAll(/\bctx\.([A-Za-z_]+)/g)].map((match) => match[1]));
    for (const service of used) {
      assert.ok(core.has(service) || injected.has(service), `${name} reads ctx.${service} without injecting it`);
    }
  }
});

test("the English dictionary has every Chinese key", () => {
  assert.deepEqual(Object.keys(DICTS.en).sort(), Object.keys(DICTS.zh).sort());
  for (const [key, text] of Object.entries(DICTS.zh)) {
    const names = (value) => [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
    assert.deepEqual(names(DICTS.en[key]), names(text), key);
    // onb.model.*: the first-run step asks for the user's own DeepSeek key, so it names the service.
    assert.doesNotMatch(text + DICTS.en[key], key.startsWith("onb.model.") ? /DS Bot|Harness|DSH|Chief/ : /DS Bot|DeepSeek|Harness|DSH|Chief/, key);
  }
});

test("useSelect keeps the selected value while the snapshot is the same", () => {
  const source = createSource({ a: 1, b: { c: 2 } });
  const pick = (state) => state.b;
  const first = useSelect(source, pick);
  assert.equal(first, source.getSnapshot().b);
  assert.equal(useSelect(source), source.getSnapshot());
});

test("call posts { endpoint, payload } to api/bot and returns the value", async () => {
  const requests = [];
  const call = createCall(async (url, init) => {
    requests.push({ url, init });
    return json({ ok: true, value: { revision: 3 } });
  });
  assert.deepEqual(await call("state", { since: -1 }), { revision: 3 });
  assert.equal(requests[0].url, "api/bot");
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.credentials, "same-origin");
  assert.deepEqual(JSON.parse(requests[0].init.body), { endpoint: "state", payload: { since: -1 } });
  await call("schedules");
  assert.deepEqual(JSON.parse(requests[1].init.body), { endpoint: "schedules", payload: null });
});

test("local calls go through the shell's lane when there is one, and over HTTP otherwise", async () => {
  const { createLaneFetch } = client.__test;
  const fetched = [];
  const http = async (route, init) => { fetched.push(JSON.parse(init.body).endpoint); return json({ ok: true, value: "http" }); };
  const sent = [];
  const lane = { request: async (route, body) => { sent.push({ route, endpoint: JSON.parse(body).endpoint }); return { status: 200, text: JSON.stringify({ ok: true, value: "lane" }) }; } };
  const call = createCall(createLaneFetch(() => lane, http));
  assert.equal(await call("chat", { botId: "b" }), "lane");
  assert.deepEqual(sent, [{ route: "api/bot", endpoint: "chat" }]);
  // Attachments are big: straight over HTTP.
  assert.equal(await call("attachment", { id: "x" }), "http");
  assert.deepEqual(fetched, ["attachment"]);
  // No shell (a browser, the phone): HTTP.
  assert.equal(await createCall(createLaneFetch(() => undefined, http))("chat"), "http");
  // The shell never sent it, or the answer was too big: asked again over HTTP.
  for (const code of ["unavailable", "too-large"]) {
    const refusing = { request: async () => { throw Object.assign(new Error(code), { code }); } };
    assert.equal(await createCall(createLaneFetch(() => refusing, http))("chat"), "http");
  }
  // It may have reached dsh: not sent twice, reported like a dropped connection.
  const before = fetched.length;
  const broken = { request: async () => { throw Object.assign(new Error("reset"), { code: "failed" }); } };
  await assert.rejects(createCall(createLaneFetch(() => broken, http))("send", { text: "hi" }), (error) => error.code === "bot/network");
  assert.equal(fetched.length, before);
  // Aborts stay aborts; host errors and HTTP statuses read the same as over fetch.
  const aborting = { request: async () => { throw Object.assign(new Error("Aborted"), { name: "AbortError" }); } };
  await assert.rejects(createCall(createLaneFetch(() => aborting, http))("chat"), (error) => error.name === "AbortError");
  const refusedLane = { request: async () => ({ status: 200, text: JSON.stringify({ ok: false, error: { code: "bot/not-found", message: "Unknown Bot" } }) }) };
  await assert.rejects(createCall(createLaneFetch(() => refusedLane, http))("chat"), (error) => error.code === "bot/not-found");
  const downLane = { request: async () => ({ status: 502, text: "" }) };
  await assert.rejects(createCall(createLaneFetch(() => downLane, http))("chat"), (error) => error.code === "bot/http" && error.status === 502);
});

test("other devices' calls take the shell's lane too (2026-12-07), remote attachments stay on HTTP", async () => {
  const { createLaneFetch } = client.__test;
  const fetched = [];
  const http = async (route, init) => { fetched.push({ route, body: JSON.parse(init.body) }); return json({ ok: true, value: "http" }); };
  const sent = [];
  const lane = { request: async (route, body) => { sent.push({ route, body: JSON.parse(body) }); return { status: 200, text: JSON.stringify({ ok: true, value: "lane" }) }; } };
  const api = client.createRemoteApi(createLaneFetch(() => lane, http));
  assert.equal(await api("bot", { device: "d", endpoint: "chat", payload: null }), "lane");
  assert.equal(await api("devices", {}), "lane");
  assert.deepEqual(sent.map((s) => [s.route, s.body.endpoint]), [["api/remote", "bot"], ["api/remote", "devices"]]);
  assert.equal(await api("bot", { device: "d", endpoint: "attachment", payload: { id: "x" } }), "http");
  assert.deepEqual(fetched.map((f) => [f.route, f.body.payload.endpoint]), [["api/remote", "attachment"]]);
});

test("feeds open over the shell's lane when there is one, else over HTTP (2026-12-07)", async () => {
  const { createLaneFeedFetch } = client.__test;
  const fetched = [];
  const http = async (route) => { fetched.push(route); return new Response("data: {}\n\n", { status: 200 }); };
  const opened = [];
  const lane = { stream: async (route) => { opened.push(route); return { status: 200, body: new Response("event: hello\ndata: {}\n\n").body }; } };
  const feedFetch = createLaneFeedFetch(() => lane, http);
  assert.equal(await (await feedFetch("api/remote/feed?device=d1", {})).text(), "event: hello\ndata: {}\n\n");
  await feedFetch("api/bot/feed", {});
  await feedFetch("api/remote/events", {});
  assert.deepEqual(opened, ["api/remote/feed?device=d1", "api/bot/feed", "api/remote/events"]);
  // Not a feed the lane carries, no lane, or the shell could not open it: HTTP.
  await feedFetch("api/other/feed", {});
  await createLaneFeedFetch(() => undefined, http)("api/bot/feed", {});
  await createLaneFeedFetch(() => ({ stream: async () => { throw Object.assign(new Error("busy"), { code: "unavailable" }); } }), http)("api/bot/feed", {});
  assert.deepEqual(fetched, ["api/other/feed", "api/bot/feed", "api/bot/feed"]);
  // Aborts stay aborts.
  await assert.rejects(createLaneFeedFetch(() => ({ stream: async () => { throw Object.assign(new Error("x"), { name: "AbortError" }); } }), http)("api/bot/feed", {}), (error) => error.name === "AbortError");
  // In the Qiao shell the lane may show up after the page loaded (Mac): wait for it instead of taking a WebView connection.
  let late;
  setTimeout(() => { late = lane; }, 80);
  const before = opened.length;
  await createLaneFeedFetch(() => late, http, { shell: () => true, waitMs: 2000 })("api/bot/feed", {});
  assert.equal(opened.length, before + 1);
  // Outside the shell (browser, phone) no wait.
  const t0 = Date.now();
  await createLaneFeedFetch(() => undefined, http, { shell: () => false })("api/bot/feed", {});
  assert.ok(Date.now() - t0 < 40);
  // openFeed reads events from the lane's stream.
  const events = [];
  const close = client.openFeed((event) => events.push(event), { fetchImpl: createLaneFeedFetch(() => lane, http), wait: () => new Promise(() => {}) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  close();
  assert.ok(events.includes("hello"), JSON.stringify(events));
});

test("call turns failures into BotError with the host's code", async () => {
  const refused = createCall(async () => json({ ok: false, error: { code: "bot/invalid", message: "Nothing to send" } }));
  await assert.rejects(refused("send", {}), (error) => error instanceof BotError && error.code === "bot/invalid" && error.refusal && error.message === "Nothing to send");
  const internal = createCall(async () => json({ ok: false, error: { code: "bot/internal", message: "ENOENT" } }));
  await assert.rejects(internal("state"), (error) => error.code === "bot/internal" && !error.refusal);
  const http = createCall(async () => json(null, 502));
  await assert.rejects(http("state"), (error) => error.code === "bot/http" && error.status === 502);
  const offline = createCall(async () => { throw new TypeError("Failed to fetch"); });
  await assert.rejects(offline("state"), (error) => error.code === "bot/network" && error.cause instanceof TypeError);
  const aborted = createCall(async () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); });
  await assert.rejects(aborted("state"), (error) => error.name === "AbortError");
});

test("parseEvent reads one SSE block", () => {
  assert.deepEqual(parseEvent("event: revision\ndata: {\"revision\":4}"), { event: "revision", data: { revision: 4 } });
  assert.deepEqual(parseEvent("data: {\"a\":1}"), { event: "message", data: { a: 1 } });
  assert.equal(parseEvent(": keepalive"), undefined);
  assert.equal(parseEvent("event: x\ndata: not json"), undefined);
});

/** A fetch Response whose body yields `chunks` and then ends. */
function streamResponse(chunks) {
  const encoder = new TextEncoder();
  return {
    ok: true,
    status: 200,
    body: new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
  };
}

test("openFeed delivers events split across chunks, reports a lost feed and reconnects", async () => {
  const events = [];
  const fetches = [];
  let close;
  const reconnected = deferred();
  close = openFeed((event, data) => events.push([event, data]), {
    fetchImpl: async (url, init) => {
      fetches.push({ url, init });
      if (fetches.length === 1) return streamResponse(["event: hello\ndata: {\"revision\":1}\n\n: keep", "alive\n\nevent: stream\ndata: {\"text\":\"你", "好\"}\n\n"]);
      reconnected.resolve();
      return streamResponse(["event: hello\ndata: {\"revision\":2}\n\n"]);
    },
    // A real wait yields to timers; one that resolves at once would spin the loop.
    wait: tick,
  });
  await reconnected.promise;
  await settle();
  close();
  assert.equal(fetches[0].url, "api/bot/feed");
  assert.equal(fetches[0].init.credentials, "same-origin");
  assert.deepEqual(events.slice(0, 4), [
    ["hello", { revision: 1 }],
    ["stream", { text: "你好" }],
    ["lost", {}],
    ["hello", { revision: 2 }],
  ]);
});

test("openFeed waits longer after each failed connect", async () => {
  const waits = [];
  let close;
  let attempts = 0;
  const done = deferred();
  close = openFeed(() => {}, {
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 6) done.resolve();
      throw new TypeError("Failed to fetch");
    },
    wait: (ms) => {
      waits.push(ms);
      return tick();
    },
  });
  await done.promise;
  close();
  assert.deepEqual(waits.slice(0, 5), [500, 1000, 2000, 5000, 5000]);
});

const ROSTER = {
  revision: 2,
  modelsKey: "gw/flash",
  mainBotIds: ["b1"],
  mainBotId: "b1",
  bots: [{ id: "b1", name: "小巧", sessionId: "b1-p2", parts: ["b1"] }, { id: "b2", name: "写手", sessionId: "b2", parts: [] }],
  rooms: [{ id: "r1", name: "周报", members: ["b1", "b2"] }],
  work: { bots: { b2: { tool: "bash" } } },
  activity: { b2: "busy" },
};

/** A fake DS-Bot host: answers `state` from `state`, records every call. */
function fakeHost(state = ROSTER) {
  const calls = [];
  const host = {
    calls,
    state,
    call: async (endpoint, payload) => {
      calls.push([endpoint, payload]);
      if (endpoint === "state") return payload?.since === host.state.revision && payload?.models === host.state.modelsKey ? { revision: host.state.revision, unchanged: true } : host.state;
      return { endpoint };
    },
  };
  return host;
}

/** A feed the test pushes events into. */
function fakeFeed() {
  const feed = { listener: null, opened: 0, closed: 0 };
  feed.open = (listener) => {
    feed.opened += 1;
    feed.listener = listener;
    return () => { feed.closed += 1; feed.listener = null; };
  };
  feed.push = (event, data = {}) => feed.listener?.(event, data);
  return feed;
}

function fakeTimer() {
  const timer = { fn: null, ms: null, stopped: 0 };
  timer.every = (fn, ms) => {
    timer.fn = fn;
    timer.ms = ms;
    return () => { timer.stopped += 1; };
  };
  return timer;
}

test("indexRoster finds a Bot by any part of its chat and rooms by id", () => {
  const roster = indexRoster(ROSTER);
  assert.equal(roster.byId.b1.name, "小巧");
  assert.equal(roster.byId["b1-p2"].name, "小巧");
  assert.equal(roster.roomsById.r1.name, "周报");
  assert.equal(roster.ready, true);
  assert.deepEqual(roster.secrets, []);
});

test("the team reads nothing until retained, then reads and follows the feed", async () => {
  const host = fakeHost();
  const feed = fakeFeed();
  const timer = fakeTimer();
  const team = createTeam({ call: host.call, feed: feed.open, locale: () => "zh-CN", every: timer.every });
  await settle();
  assert.equal(host.calls.length, 0, "reading state creates the team, so nothing reads before Bot mode");
  assert.equal(team.status.getSnapshot().phase, "idle");

  const release = team.retain();
  assert.equal(team.status.getSnapshot().phase, "loading");
  await settle();
  assert.deepEqual(host.calls[0], ["state", { since: -1, models: "", locale: "zh-CN" }]);
  assert.equal(team.status.getSnapshot().phase, "ready");
  assert.equal(team.roster.getSnapshot().byId.b2.name, "写手");
  assert.deepEqual(team.live.getSnapshot().work.bots, { b2: { tool: "bash" } });
  assert.equal(timer.ms, CATCH_UP_MS);

  feed.push("hello", { revision: 2 });
  assert.equal(team.status.getSnapshot().connected, true);
  const before = team.roster.getSnapshot();
  await settle();
  assert.deepEqual(host.calls[1], ["state", { since: 2, models: "gw/flash", locale: "zh-CN" }]);
  assert.equal(team.roster.getSnapshot(), before, "an unchanged answer keeps the roster object");

  host.state = { ...ROSTER, revision: 3, bots: [...ROSTER.bots, { id: "b3", name: "审校", parts: [] }] };
  feed.push("revision", { revision: 3 });
  await settle();
  assert.equal(team.roster.getSnapshot().byId.b3.name, "审校");

  const seen = [];
  team.feed.on((event) => seen.push(event));
  feed.push("message", { botId: "b1" });
  feed.push("lost");
  assert.deepEqual(seen, ["message", "lost"]);
  assert.equal(team.status.getSnapshot().connected, false);

  timer.fn();
  await settle();
  assert.equal(host.calls.filter(([endpoint]) => endpoint === "state").length, 4);

  release();
  release();
  assert.equal(feed.closed, 1);
  assert.equal(timer.stopped, 1);
});

test("the catch-up read waits while the window is hidden and makes up for it when shown", async () => {
  const host = fakeHost();
  const timer = fakeTimer();
  const handlers = {};
  const saved = Object.getOwnPropertyDescriptor(globalThis, "document");
  const document = {
    hidden: false,
    addEventListener: (type, fn) => { handlers[type] = fn; },
    removeEventListener: (type, fn) => { if (handlers[type] === fn) delete handlers[type]; },
  };
  Object.defineProperty(globalThis, "document", { value: document, configurable: true, writable: true });
  try {
    const team = createTeam({ call: host.call, feed: fakeFeed().open, every: timer.every });
    const release = team.retain();
    await settle();
    const reads = () => host.calls.filter(([endpoint]) => endpoint === "state").length;
    assert.equal(reads(), 1);
    timer.fn(); await settle();
    assert.equal(reads(), 2, "shown: reads on the timer");
    document.hidden = true;
    timer.fn(); timer.fn(); await settle();
    assert.equal(reads(), 2, "hidden: no catch-up reads");
    handlers.visibilitychange(); await settle();
    assert.equal(reads(), 2, "still hidden");
    document.hidden = false;
    handlers.visibilitychange(); await settle();
    assert.equal(reads(), 3, "shown again: the missed read, once");
    handlers.visibilitychange(); await settle();
    assert.equal(reads(), 3, "nothing missed since");
    release();
    assert.equal(handlers.visibilitychange, undefined);
  } finally {
    if (saved) Object.defineProperty(globalThis, "document", saved);
    else delete globalThis.document;
  }
});

test("the team stays connected while any holder retains it", async () => {
  const feed = fakeFeed();
  const team = createTeam({ call: fakeHost().call, feed: feed.open, every: fakeTimer().every });
  const a = team.retain();
  const b = team.retain();
  assert.equal(feed.opened, 1);
  a();
  assert.equal(feed.closed, 0);
  b();
  assert.equal(feed.closed, 1);
  team.retain();
  assert.equal(feed.opened, 2);
});

test("state reads never overlap: a burst is one in flight plus one trailing, and a refresh sees a read started after it (2026-12-07)", async () => {
  const answers = [];
  const call = (endpoint) => {
    const wait = deferred();
    answers.push(wait);
    return wait.promise;
  };
  const feed = fakeFeed();
  const team = createTeam({ call, feed: feed.open, every: fakeTimer().every });
  team.retain();
  assert.equal(answers.length, 1);
  // live pushes while the first read is out: no new read yet.
  for (let i = 0; i < 5; i++) feed.push("live", {});
  const refreshed = team.actions.refresh();
  await settle();
  assert.equal(answers.length, 1);
  answers[0].resolve({ ...ROSTER, revision: 4 });
  await settle();
  // One trailing read for all of them, sent after the first answered.
  assert.equal(answers.length, 2);
  answers[1].resolve({ ...ROSTER, revision: 5 });
  await refreshed;
  assert.equal(team.roster.getSnapshot().revision, 5);
  await settle();
  assert.equal(answers.length, 2);
});

test("a failed first read marks the team failed; a later read recovers", async () => {
  let fail = true;
  const call = async () => {
    if (fail) throw new BotError("offline", "bot/network");
    return ROSTER;
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    const team = createTeam({ call, feed: fakeFeed().open, every: fakeTimer().every });
    team.retain();
    await settle();
    assert.equal(team.status.getSnapshot().phase, "failed");
    assert.equal(team.status.getSnapshot().error.code, "bot/network");
    fail = false;
    await team.actions.refresh();
    assert.equal(team.status.getSnapshot().phase, "ready");
    assert.equal(team.status.getSnapshot().error, null);
  } finally {
    console.warn = warn;
  }
});

test("actions send to a Bot's current part and read the team again", async () => {
  const host = fakeHost();
  const team = createTeam({ call: host.call, feed: fakeFeed().open, every: fakeTimer().every });
  team.retain();
  await settle();
  host.calls.length = 0;
  assert.deepEqual(await team.actions.send("b1", "你好"), { endpoint: "send" });
  assert.deepEqual(host.calls, [["send", { sessionId: "b1-p2", text: "你好" }], ["state", { since: 2, models: "gw/flash", locale: host.calls[1][1].locale }]]);
  host.calls.length = 0;
  await team.actions.send("r1", "大家好");
  assert.deepEqual(host.calls[0], ["send", { sessionId: "r1", text: "大家好" }]);
  host.calls.length = 0;
  await team.actions.answerQuestion("b1", "q1", { choice: "A" });
  assert.deepEqual(host.calls[0], ["answer-question", { sessionId: "b1-p2", questionId: "q1", answer: { choice: "A" }, byUser: true }]);
  host.calls.length = 0;
  await team.actions.memoryView("r1");
  await team.actions.memoryView("b2", { summarize: true });
  assert.deepEqual(host.calls, [["memory-view", { roomId: "r1" }], ["memory-view", { botId: "b2", summarize: true }]]);
  host.calls.length = 0;
  await team.actions.createBot({ name: "审校", model: "gw/flash" });
  assert.deepEqual(host.calls.map(([endpoint]) => endpoint), ["create-bot", "state"]);
  assert.equal(team.isMain("b1"), true);
  assert.equal(team.isMain("b2"), false);
});

/** A team stand-in for chat tests: a roster source, a feed bus and a scripted `chat` endpoint. */
function chatTeam(pages) {
  const roster = createSource(indexRoster(ROSTER));
  const listeners = new Set();
  const calls = [];
  const team = {
    roster,
    feed: { on(listener) { listeners.add(listener); return () => listeners.delete(listener); } },
    push: (event, data) => { for (const listener of [...listeners]) listener(event, data); },
    calls,
    actions: {
      chat: (botId, cursor) => {
        calls.push(["chat", botId, cursor]);
        return pages.shift()();
      },
      send: async (botId, text) => {
        calls.push(["send", botId, text]);
        if (text === "失败") throw new BotError("Nothing to send", "bot/invalid");
      },
    },
  };
  return team;
}

const item = (kind, text, time) => ({ kind, text, time });

test("a chat loads its first page and merges entries that came in meanwhile", async () => {
  const first = deferred();
  const team = chatTeam([() => first.promise]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  assert.equal(chat.getSnapshot().loading, true);
  // Arrives before the page: held, then added once, without a duplicate of what the page has.
  team.push("message", { botId: "b1", sessionId: "b1-p2", item: item("user", "早", 1) });
  team.push("message", { botId: "b1", sessionId: "b1-p2", item: item("bot", "早上好", 2) });
  team.push("message", { botId: "b2", sessionId: "b2", item: item("bot", "别人的", 3) });
  first.resolve({ sessionId: "b1-p2", items: [item("user", "早", 1)], cursor: { part: 0 } });
  await settle();
  const state = chat.getSnapshot();
  assert.equal(state.loading, false);
  assert.equal(state.sessionId, "b1-p2");
  assert.deepEqual(state.items.map((entry) => entry.text), ["早", "早上好"]);
  assert.deepEqual(state.cursor, { part: 0 });
  stop();
});

test("a remote chat shows the saved first page while the fresh one is on its way, then swaps it", async () => {
  const fresh = deferred();
  const team = chatTeam([() => fresh.promise]);
  team.actions.chatCached = async (botId) => (botId === "b1" ? { sessionId: "b1-p2", items: [item("user", "存的", 1)], cursor: { part: 0 } } : null);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  let state = chat.getSnapshot();
  assert.equal(state.loading, true);
  assert.equal(state.saved, true);
  assert.deepEqual(state.items.map((entry) => entry.text), ["存的"]);
  assert.equal(state.cursor, null, "no earlier pages from the saved copy");
  // 存的那份显示着时推过来的：先攒着，新的一页到了一起并进去。
  team.push("message", { botId: "b1", sessionId: "b1-p2", item: item("bot", "新回复", 3) });
  fresh.resolve({ sessionId: "b1-p2", items: [item("user", "存的", 1), item("user", "新的", 2)], cursor: { part: 0 } });
  await settle();
  state = chat.getSnapshot();
  assert.equal(state.loading, false);
  assert.equal(state.saved, false);
  assert.deepEqual(state.items.map((entry) => entry.text), ["存的", "新的", "新回复"]);
  assert.deepEqual(state.cursor, { part: 0 });
  stop();
});

test("a saved page that arrives after the fresh one is ignored; a failed fresh read drops the saved page", async () => {
  const late = deferred();
  const team = chatTeam([async () => ({ sessionId: "b1-p2", items: [item("user", "新的", 2)], cursor: null })]);
  team.actions.chatCached = () => late.promise;
  const chat = createChat({ team, botId: "b1" });
  chat.start();
  await settle();
  late.resolve({ sessionId: "b1-p2", items: [item("user", "存的", 1)], cursor: null });
  await settle();
  assert.deepEqual(chat.getSnapshot().items.map((entry) => entry.text), ["新的"]);
  assert.notEqual(chat.getSnapshot().saved, true);

  const broken = chatTeam([async () => { throw new BotError("gone", "remote/failed"); }]);
  broken.actions.chatCached = async () => ({ sessionId: "b1-p2", items: [item("user", "存的", 1)], cursor: null });
  const failing = createChat({ team: broken, botId: "b1" });
  const order = deferred();
  broken.actions.chat = async () => { await order.promise; throw new BotError("gone", "remote/failed"); };
  failing.start();
  await settle();
  assert.equal(failing.getSnapshot().saved, true);
  order.resolve();
  await settle();
  const state = failing.getSnapshot();
  assert.equal(state.failed, true);
  assert.equal(state.saved, false);
  assert.deepEqual(state.items, []);
});

test("a chat opened again shows the messages still queued on the host, and drops them once read", async () => {
  // 第一次打开：自己发的一条，宿主收下后排在收件箱里。
  let queued = [{ id: "q1", text: "再加一项" }];
  const page = async () => ({ sessionId: "b1-p2", items: [item("user", "早", 1)], cursor: null, queued });
  const team = chatTeam([page, page, page]);
  const chat = createChat({ team, botId: "b1" });
  chat.start();
  await settle();
  // 切走再回来（新的 chat，内存里的待发列表是空的）：排队的照样显示成已送达。
  const again = createChat({ team, botId: "b1" });
  again.start();
  await settle();
  assert.deepEqual(again.getSnapshot().pending.map(({ text, accepted, queuedId }) => ({ text, accepted, queuedId })), [{ text: "再加一项", accepted: true, queuedId: "q1" }]);
  // 读进记录时推送回来，从待发里拿掉。
  team.push("message", { botId: "b1", sessionId: "b1-p2", item: item("user", "再加一项", 9) });
  assert.deepEqual(again.getSnapshot().pending, []);
});

test("mergeQueued claims the page's own send, adds the rest and drops what the host no longer holds", () => {
  const { mergeQueued } = client.__test;
  const mine = { kind: "user", text: "改标题", time: 5 };
  const sent = mergeQueued([mine], [{ id: "a", text: "改标题" }, { id: "b", text: "从 IM 发的", turn: true }], 100);
  assert.deepEqual(sent, [{ ...mine, accepted: true, queuedId: "a" }, { kind: "user", text: "从 IM 发的", time: 101, accepted: true, queuedId: "b", nextTurn: true }]);
  assert.equal(mergeQueued(sent, [{ id: "a", text: "改标题" }, { id: "b", text: "从 IM 发的", turn: true }]), sent, "nothing new: the same list");
  assert.deepEqual(mergeQueued(sent, [{ id: "b", text: "从 IM 发的", turn: true }]).map((entry) => entry.queuedId), ["b"]);
  const failed = { kind: "user", text: "改标题", time: 6, failed: true };
  assert.deepEqual(mergeQueued([failed], undefined), [failed], "an older host sends no list");
});

test("a chat streams the reply being written and drops it when the reply lands", async () => {
  const team = chatTeam([async () => ({ sessionId: "b1-p2", items: [], cursor: null })]);
  const chat = createChat({ team, botId: "b1" });
  chat.start();
  await settle();
  team.push("stream", { botId: "b1", sessionId: "b1-p2", attemptId: "a1", phase: "start" });
  team.push("stream", { botId: "b1", sessionId: "b1-p2", attemptId: "a1", text: "正在" });
  team.push("stream", { botId: "b1", sessionId: "b1-p2", attemptId: "a1", text: "写" });
  team.push("stream", { botId: "b1", sessionId: "b1-p2", attemptId: "other", text: "无关" });
  assert.deepEqual(chat.getSnapshot().stream, { attemptId: "a1", text: "正在写" });
  team.push("message", { botId: "b1", sessionId: "b1-p2", item: item("bot", "正在写好了", 5) });
  assert.equal(chat.getSnapshot().stream, null);
  team.push("stream", { botId: "b1", sessionId: "b1-p2", attemptId: "a2", phase: "start" });
  team.push("stream", { botId: "b1", sessionId: "b1-p2", attemptId: "a2", phase: "end" });
  assert.equal(chat.getSnapshot().stream, null);
});

test("the chat view a page subscribes to stays the same object while only the stream text grows", () => {
  const view = client.__test.chatViewOf();
  const base = { sessionId: "s", items: [], cursor: null, loading: false, failed: false, stream: null, pending: [], progress: {} };
  const idle = view(base);
  assert.equal(idle.stream, null);
  assert.equal(view({ ...base }), idle, "nothing changed");
  const started = view({ ...base, stream: { attemptId: "a1", text: "" } });
  assert.notEqual(started, idle);
  assert.deepEqual(started.stream, { attemptId: "a1", started: false });
  const first = view({ ...base, stream: { attemptId: "a1", text: "正" } });
  assert.deepEqual(first.stream, { attemptId: "a1", started: true });
  assert.equal(view({ ...base, stream: { attemptId: "a1", text: "正在写" } }), first, "only the text grew");
  const items = [{ kind: "bot" }];
  const more = view({ ...base, items, stream: { attemptId: "a1", text: "正在写" } });
  assert.notEqual(more, first, "anything else changing gives a new view");
  assert.equal(more.items, items);
  assert.notEqual(view({ ...base, items, stream: { attemptId: "a2", text: "正在写" } }), more, "another attempt");
  assert.equal(view({ ...base, items, stream: null }).stream, null);
});

test("stream pacing: cheap renders go out every frame; a slow render spaces the next ones out to cost × factor, capped", () => {
  const { STREAM_PACE, streamPaceWait, streamPaceCost } = client.__test;
  assert.equal(streamPaceWait(0, 0), 0);
  assert.equal(streamPaceWait(STREAM_PACE.freeMs - 0.1, 0), 0, "under freeMs never waits");
  assert.equal(streamPaceWait(20, 10), 20 * STREAM_PACE.factor - 10);
  assert.ok(streamPaceWait(20, 60) <= 0);
  assert.equal(streamPaceWait(500, 0), STREAM_PACE.maxMs, "capped");
  assert.equal(streamPaceCost(0, 30), 30, "first sample taken as is");
  assert.ok(streamPaceCost(30, 0) < 30 && streamPaceCost(30, 0) > 0, "one cheap render lowers it, does not zero it");
  assert.equal(streamPaceCost(0, 1e6), STREAM_PACE.sampleMaxMs, "one sample counts at most sampleMaxMs");
});

test("StreamBubble holds the text while a slow frame's gap runs (style and layout counted), then shows the latest text; new replies and cheap frames are not held", () => {
  let clock = 1000;
  const timers = [];
  const had = { now: Object.getOwnPropertyDescriptor(performance, "now"), setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, document: Object.getOwnPropertyDescriptor(globalThis, "document") };
  // 浏览器的样式和排版：StreamBubble 读 document.body.offsetHeight 时算，这里按 layout 拨钟。
  let layout = 0;
  Object.defineProperty(globalThis, "document", { configurable: true, value: { body: { get offsetHeight() { clock += layout; return 0; } } } });
  Object.defineProperty(performance, "now", { configurable: true, value: () => clock });
  globalThis.setTimeout = (fn, ms) => timers.push({ fn, at: clock + ms, live: true });
  globalThis.clearTimeout = (id) => { if (timers[id - 1]) timers[id - 1].live = false; };
  try {
    const slots = [];
    let index = 0;
    let effects = [];
    const same = (a, b) => a !== undefined && b !== undefined && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
    const { StreamBubble, STREAM_PACE } = loadClient({
      createElement: (type, props, ...children) => ({ type, props, children }),
      useSyncExternalStore: (_, read) => read(),
      useState: (initial) => {
        const slot = index++;
        if (!(slot in slots)) slots[slot] = { value: initial };
        return [slots[slot].value, (update) => { slots[slot].value = typeof update === "function" ? update(slots[slot].value) : update; }];
      },
      useRef: (initial) => { const slot = index++; slots[slot] ??= { current: initial }; return slots[slot]; },
      useMemo: (make, deps) => { const slot = index++; if (!slots[slot] || !same(slots[slot].deps, deps)) slots[slot] = { value: make(), deps }; return slots[slot].value; },
      useLayoutEffect: (run, deps) => { const slot = index++; if (!slots[slot] || deps === undefined || !same(slots[slot].deps, deps)) { slots[slot] = { deps }; effects.push(() => { slots[slot].cleanup?.(); slots[slot].cleanup = run(); }); } },
      useEffect: (run, deps) => { const slot = index++; if (!slots[slot] || deps === undefined || !same(slots[slot].deps, deps)) { slots[slot] = { deps }; effects.push(() => { slots[slot].cleanup?.(); slots[slot].cleanup = run(); }); } },
      useCallback: (callback) => callback
    }).__test;
    let text = "";
    let follows = 0;
    const chat = { getSnapshot: () => ({ stream: { text } }), subscribe: () => () => {} };
    const labels = {};
    const t = (key) => key;
    const bot = { id: "b", name: "B" };
    const follow = () => { follows += 1; };
    // 画一帧：cost 是 React 渲染加提交的毫秒，然后跑 effect；styles 是浏览器算样式和排版的毫秒（effect 里强制算的时候拨钟）。
    const render = (cost = 1, styles = 0) => {
      index = 0;
      effects = [];
      layout = styles;
      const view = StreamBubble({ t, chat, bot, labels, follow });
      clock += cost;
      effects.splice(0).forEach((run) => run());
      layout = 0;
      return view;
    };
    const shownText = (view) => {
      const find = (node) => node && typeof node === "object" ? (node.props?.streaming ? node.props.text : [node.children].flat().map(find).find((x) => x !== undefined)) : undefined;
      return find(view);
    };
    const fire = () => {
      const due = timers.filter((timer) => timer.live).sort((a, b) => a.at - b.at)[0];
      clock = Math.max(clock, due.at);
      due.live = false;
      due.fn();
    };
    assert.equal(render(), null, "nothing written yet");
    text = "第一";
    assert.equal(shownText(render(30)), "第一", "the first text (and the mount) is never held or measured");
    // 便宜的画：每帧都换字
    for (const more of ["第一段", "第一段内容", "第一段内容很长"]) {
      clock += 16;
      text = more;
      assert.equal(shownText(render(2)), more);
    }
    // 一次慢的帧（React 只用 2 ms，浏览器样式和排版 60 ms）以后，下一帧来的字先不画，气泡还是同一个对象
    clock += 16;
    text += "，慢";
    const slow = render(2, 60);
    assert.equal(shownText(slow), text);
    clock += 16;
    const held = text;
    text += "的表格";
    const follows0 = follows;
    const next = render(0);
    assert.equal(next, slow, "held: same element, nothing re-renders below");
    assert.equal(follows, follows0, "no follow while held");
    clock += 16;
    text += "继续";
    assert.equal(render(0), slow, "still inside the gap");
    assert.ok(timers.some((timer) => timer.live), "a wake-up is scheduled");
    fire();
    const woke = render(2);
    assert.equal(shownText(woke), text, "the wake-up shows the latest text, nothing lost");
    assert.notEqual(text, held);
    assert.equal(follows, follows0 + 1);
    // 慢不会一直跟着：几次便宜的画以后又是每帧都换
    for (let i = 0; i < 12; i += 1) {
      clock += STREAM_PACE.maxMs;
      text += "字";
      assert.equal(shownText(render(1)), text);
    }
    clock += 16;
    text += "又一帧";
    assert.equal(shownText(render(1)), text, "back to every frame");
    // 新的一次回复（不是接着写）马上画，上一次量到的慢也不带过去：接着写的下一帧照样画
    clock += 16;
    text += "慢";
    render(1, 80);
    clock += 1;
    text = "全新的回复";
    assert.equal(shownText(render(1)), "全新的回复");
    clock += 16;
    text += "接着写";
    assert.equal(shownText(render(1)), text, "the slow frame of the last reply does not hold the new one");
    // 一次量到的用时有上限：卡住几秒（窗口切走之类）也只按 sampleMaxMs 算
    clock += 16;
    text += "卡";
    render(1, 5000);
    clock += STREAM_PACE.maxMs;
    text += "恢复";
    assert.equal(shownText(render(1)), text, "a capped sample waits at most maxMs");
    text = "";
    assert.equal(render(), null);
  } finally {
    if (had.now) Object.defineProperty(performance, "now", had.now);
    else delete performance.now;
    globalThis.setTimeout = had.setTimeout;
    globalThis.clearTimeout = had.clearTimeout;
    if (had.document) Object.defineProperty(globalThis, "document", had.document);
    else delete globalThis.document;
  }
});

test("with animation frames, stream text lands at most once a frame and nothing is lost or misfiled", async () => {
  const frames = [];
  const had = { raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame };
  globalThis.requestAnimationFrame = (fn) => frames.push(fn);
  globalThis.cancelAnimationFrame = (id) => { frames[id - 1] = null; };
  const frame = () => frames.splice(0).forEach((fn) => fn?.());
  try {
    const team = chatTeam([async () => ({ sessionId: "b1-p2", items: [], cursor: null })]);
    const chat = createChat({ team, botId: "b1" });
    const stop = chat.start();
    await settle();
    let changes = 0;
    chat.subscribe(() => { changes += 1; });
    const push = (data) => team.push("stream", { botId: "b1", sessionId: "b1-p2", ...data });
    push({ attemptId: "a1", phase: "start" });
    push({ attemptId: "a1", text: "正" });
    push({ attemptId: "a1", text: "在" });
    push({ attemptId: "other", text: "无关" });
    push({ attemptId: "a1", text: "写" });
    assert.deepEqual(chat.getSnapshot().stream, { attemptId: "a1", text: "" }, "held until the frame");
    assert.equal(changes, 1);
    frame();
    assert.deepEqual(chat.getSnapshot().stream, { attemptId: "a1", text: "正在写" });
    assert.equal(changes, 2, "three deltas, one change");
    // 结束、新的一次开始：攒着没写进去的那点不带到下一次
    push({ attemptId: "a1", text: "尾" });
    push({ attemptId: "a2", phase: "start" });
    frame();
    assert.deepEqual(chat.getSnapshot().stream, { attemptId: "a2", text: "" });
    push({ attemptId: "a2", text: "新的" });
    push({ attemptId: "a2", phase: "end" });
    frame();
    // 结束时攒着的写上，留着等那条落进记录（下一次开始时换掉）。
    assert.deepEqual(chat.getSnapshot().stream, { attemptId: "a2", text: "新的", ended: true });
    // 回复落进记录：攒着的不会把正在写的那条变回来
    push({ attemptId: "a3", phase: "start" });
    push({ attemptId: "a3", text: "写好了" });
    team.push("message", { botId: "b1", sessionId: "b1-p2", item: item("bot", "写好了", 6) });
    frame();
    assert.equal(chat.getSnapshot().stream, null);
    // 离开聊天时攒着的先写进去
    push({ attemptId: "a4", phase: "start" });
    push({ attemptId: "a4", text: "半句" });
    stop();
    assert.deepEqual(chat.getSnapshot().stream, { attemptId: "a4", text: "半句" });
  } finally {
    globalThis.requestAnimationFrame = had.raf;
    globalThis.cancelAnimationFrame = had.caf;
  }
});

test("a sent message shows at once, goes when it comes back, and stays marked when it fails", async () => {
  const team = chatTeam([async () => ({ sessionId: "b1-p2", items: [], cursor: null })]);
  const chat = createChat({ team, botId: "b1" });
  chat.start();
  await settle();
  const sending = chat.send("帮我写周报");
  assert.deepEqual(chat.getSnapshot().pending.map((entry) => entry.text), ["帮我写周报"]);
  await sending;
  team.push("message", { botId: "b1", sessionId: "b1-p2", item: item("user", "帮我写周报", 9) });
  assert.deepEqual(chat.getSnapshot().pending, []);
  assert.deepEqual(chat.getSnapshot().items.map((entry) => entry.text), ["帮我写周报"]);
  assert.equal(await chat.send("失败"), false);
  const [failed] = chat.getSnapshot().pending;
  assert.equal(failed.text, "失败");
  assert.equal(failed.failed, true);
  assert.equal(failed.error.code, "bot/invalid");
  // A resend goes out again in place of the failed one; delete drops it.
  assert.equal(await chat.retry(failed), false);
  assert.equal(chat.getSnapshot().pending.length, 1);
  chat.discard(chat.getSnapshot().pending[0]);
  assert.deepEqual(chat.getSnapshot().pending, []);
  assert.deepEqual(team.calls.filter(([kind]) => kind === "send"), [["send", "b1", "帮我写周报"], ["send", "b1", "失败"], ["send", "b1", "失败"]]);
});

test("a chat pages back, and starts over on a new part or a reconnected feed", async () => {
  const team = chatTeam([
    async () => ({ sessionId: "b1-p2", items: [item("bot", "新", 10)], cursor: { part: 0 } }),
    async () => ({ items: [item("divider", undefined, 1), item("bot", "旧", 2)], cursor: null }),
    async () => ({ sessionId: "b1-p3", items: [item("bot", "第三段", 20)], cursor: { part: 1 } }),
    async () => ({ sessionId: "b1-p3", items: [item("bot", "第三段", 20), item("bot", "重连后", 21)], cursor: { part: 1 } }),
  ]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  await chat.loadEarlier();
  assert.deepEqual(chat.getSnapshot().items.map((entry) => entry.kind), ["divider", "bot", "bot"]);
  assert.equal(chat.getSnapshot().cursor, null);
  await chat.loadEarlier();
  assert.equal(team.calls.filter(([kind]) => kind === "chat").length, 2, "no more pages once the cursor is null");

  team.roster.set(indexRoster({ ...ROSTER, revision: 3, bots: [{ ...ROSTER.bots[0], sessionId: "b1-p3", parts: ["b1", "b1-p2"] }, ROSTER.bots[1]] }));
  await settle();
  assert.equal(chat.getSnapshot().sessionId, "b1-p3");
  assert.deepEqual(chat.getSnapshot().items.map((entry) => entry.text), ["第三段"]);
  // A message for the old part no longer belongs here.
  team.push("message", { botId: "b1", sessionId: "b1-p2", item: item("bot", "旧段", 22) });
  assert.equal(chat.getSnapshot().items.length, 1);

  team.push("hello", { revision: 3 });
  await settle();
  assert.deepEqual(chat.getSnapshot().items.map((entry) => entry.text), ["第三段", "重连后"]);
  assert.deepEqual(team.calls.map(([kind, , cursor]) => [kind, cursor]), [["chat", undefined], ["chat", { part: 0 }], ["chat", undefined], ["chat", undefined]]);
  stop();
  team.push("message", { botId: "b1", sessionId: "b1-p3", item: item("bot", "停了以后", 30) });
  assert.equal(chat.getSnapshot().items.length, 2);
});

test("a failed chat read is marked and can be retried", async () => {
  const team = chatTeam([async () => { throw new BotError("Unknown Bot", "bot/not-found"); }, async () => ({ sessionId: "b1-p2", items: [], cursor: null })]);
  const chat = createChat({ team, botId: "b1" });
  chat.start();
  await settle();
  assert.equal(chat.getSnapshot().failed, true);
  assert.equal(chat.getSnapshot().error.code, "bot/not-found");
  await chat.reload();
  assert.equal(chat.getSnapshot().failed, false);
  assert.equal(chat.getSnapshot().error, null);
  assert.equal(chat.getSnapshot().sessionId, "b1-p2");
});

/** An in-memory localStorage and a window that can fire storage events. */
function fakeBrowser(initial = {}) {
  const items = new Map(Object.entries(initial));
  const listeners = [];
  return {
    storage: {
      getItem: (key) => (items.has(key) ? items.get(key) : null),
      setItem: (key, value) => items.set(key, String(value)),
    },
    target: { addEventListener: (type, listener) => { if (type === "storage") listeners.push(listener); } },
    items,
    fire: (event) => { for (const listener of listeners) listener(event); },
  };
}

test("the mode starts on Agent, remembers Bot, and follows other windows", () => {
  const browser = fakeBrowser();
  const mode = createModeStore(browser);
  assert.equal(mode.getSnapshot(), "agent");
  let changes = 0;
  mode.subscribe(() => { changes += 1; });
  mode.set("bot");
  assert.equal(mode.getSnapshot(), "bot");
  assert.equal(browser.items.get(MODE_KEY), "bot");
  mode.set("other");
  assert.equal(mode.getSnapshot(), "bot");
  browser.items.set(MODE_KEY, "agent");
  browser.fire({ key: MODE_KEY });
  assert.equal(mode.getSnapshot(), "agent");
  assert.equal(changes, 2);
  assert.equal(createModeStore(fakeBrowser({ [MODE_KEY]: "bot" })).getSnapshot(), "bot");
  assert.equal(createModeStore(fakeBrowser({ [MODE_KEY]: "nonsense" })).getSnapshot(), "agent");
});

test("the mode falls back to Agent when storage is blocked", () => {
  const blocked = { getItem() { throw new Error("SecurityError"); }, setItem() { throw new Error("SecurityError"); } };
  const mode = createModeStore({ storage: blocked, target: null });
  assert.equal(mode.getSnapshot(), "agent");
  mode.set("bot");
  assert.equal(mode.getSnapshot(), "bot");
});

//#region the rules the pages draw by

const t = (key, params = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
const TEAM = indexRoster({
  revision: 1,
  mainBotIds: ["main"],
  mainBotId: "main",
  bots: [
    { id: "later", name: "陆离", model: "qiao/flash", createdAt: 3 },
    { id: "pinned", name: "阿岚", model: "qiao/flash", createdAt: 4, pinned: true },
    { id: "main", name: "小巧", role: "团队负责人", model: "qiao/flash", createdAt: 1, sessionId: "main-p2" },
    { id: "gone", name: "隐身", model: "qiao/flash", createdAt: 2, hidden: true },
    { id: "early", name: "小满", model: "qiao/flash", createdAt: 2 },
  ],
  models: [
    { ref: "qiao/flash", provider: "qiao", id: "flash", name: "Flash" },
    { ref: "other/pro", provider: "other", id: "pro", name: "Pro" },
    { ref: "nokey/x", provider: "nokey", id: "x", name: "X", needsKey: true },
  ],
});
const LIVE = (patch = {}) => ({ activity: {}, ...patch, work: { bots: {}, rooms: {}, approvals: [], waiting: {}, turns: {}, steered: {}, ...patch.work } });

test("the team lists main assistants first, then pinned, then by creation; hidden ones are left out", () => {
  const { main, others } = teamOrder(TEAM);
  assert.deepEqual(main.map((bot) => bot.id), ["main"]);
  assert.deepEqual(others.map((bot) => bot.id), ["pinned", "early", "later"]);
});

test("an assistant waits for a model, an approval, an answer or a secret, in that order", () => {
  const bot = TEAM.byId.main;
  assert.equal(waitingFor(TEAM, LIVE(), bot), null);
  assert.equal(waitingFor(TEAM, LIVE(), { ...bot, model: undefined }), "model");
  assert.equal(waitingFor(TEAM, LIVE(), { ...bot, waiting: true }), "model");
  assert.equal(waitingFor({ ...TEAM, questions: { "main-p2": {} } }, LIVE(), bot), "question");
  assert.equal(waitingFor({ ...TEAM, questions: { main: {} } }, LIVE(), bot), null, "questions sit on the current part, not the first");
  assert.equal(waitingFor({ ...TEAM, views: { "main-p2": {} } }, LIVE(), bot), "question");
  assert.equal(waitingFor({ ...TEAM, secretRequests: { main: [{ id: "s1", status: "pending" }] } }, LIVE(), bot), "secret");
  assert.equal(waitingFor({ ...TEAM, secretRequests: { main: [{ id: "s0", status: "saved" }] } }, LIVE(), bot), null, "settled requests stay in the list but wait for nothing");
  assert.equal(waitingFor({ ...TEAM, questions: { "main-p2": {} } }, LIVE({ work: { approvals: [{ botId: "main" }] } }), bot), "approval");
});

test("the cards a chat waits on: its current part's question and view, pending secrets, its own-chat approvals", () => {
  const bot = TEAM.byId.main;
  const roster = {
    ...TEAM,
    questions: { "main-p2": { id: "q1" }, main: { id: "old" } },
    views: { "main-p2": { id: "v1" } },
    secretRequests: { main: [{ id: "s0", status: "saved" }, { id: "s1", status: "pending" }] },
  };
  const live = LIVE({ work: { approvals: [{ id: "a1", botId: "main" }, { id: "a2", botId: "main", roomId: "r1" }, { id: "a3", botId: "early" }] } });
  const cards = pendingCards(roster, live, bot);
  assert.equal(cards.question.id, "q1");
  assert.equal(cards.view.id, "v1");
  assert.deepEqual(cards.secrets.map((request) => request.id), ["s1"]);
  assert.deepEqual(cards.approvals.map((approval) => approval.id), ["a1"], "a group's approvals belong to the group chat");
  assert.deepEqual(pendingCards(TEAM, LIVE(), bot), { question: undefined, view: undefined, secrets: [], approvals: [], relayedQuestions: [], remote: [], learning: [], lead: [] });
});

test("deep-view's labels read in Chinese with their parameters, and stay English otherwise", () => {
  assert.equal(viewT(true)("Chart {n}", { n: 2 }), "图表 2");
  assert.equal(viewT(true)("Send"), "发送");
  assert.equal(viewT(true)("Something new"), "Something new");
  assert.equal(viewT(false)("Chart {n}", { n: 2 }), "Chart 2");
});

test("a model counts as gone only when the catalog is known and lacks it", () => {
  assert.equal(modelGone(TEAM, TEAM.byId.main), false);
  assert.equal(modelGone(TEAM, { ...TEAM.byId.main, model: "old/model" }), true);
  assert.equal(modelGone({ ...TEAM, models: [] }, { ...TEAM.byId.main, model: "old/model" }), false);
});

test("the working line prefers the model's own note, then the target, never a tool name", () => {
  assert.equal(doingText(t, undefined, undefined), null);
  assert.equal(doingText(t, undefined, "thinking"), "在想");
  assert.equal(doingText(t, { tool: "read_file", target: "周报.docx" }, "searching"), "正在查看 周报.docx");
  assert.equal(doingText(t, { tool: "glob", target: "session-9e303f39-b767-413b-b8b5-0b53e4635805" }, "searching"), "正在翻看之前的记录", "a session folder: no id shown");
  assert.equal(doingText(t, { tool: "web_search" }, "searching"), "正在查资料");
  assert.equal(doingText(t, { tool: "bash", note: "统计本周数据" }, "working"), "统计本周数据");
  assert.equal(doingText(t, { tool: "bash" }, "working"), "正在工作");
  assert.equal(doingText(t, { tool: "write", target: "a.md" }, "working"), "正在处理 a.md");
  assert.equal(doingText(t, { tool: "message_bot" }, "sending"), "正在给其他助手发消息");
  assert.equal(doingText(t, { switching: true }, "thinking"), "正在整理对话");
  assert.equal(doingText(t, undefined, "waiting"), "在等其他助手交回工作");
  assert.equal(doingText(t, { tool: "bash" }, "alert"), "等你确认");
});

test("the status line says waiting, busy or idle (the role is a tag after the name)", () => {
  const bot = TEAM.byId.main;
  assert.deepEqual(botStatus(t, TEAM, LIVE(), bot), { state: "idle", text: "空闲" });
  assert.deepEqual(botStatus(t, TEAM, LIVE(), TEAM.byId.early), { state: "idle", text: "空闲" });
  assert.deepEqual(botStatus(t, TEAM, LIVE({ activity: { main: "thinking" } }), bot), { state: "busy", text: "在想" });
  assert.deepEqual(botStatus(t, { ...TEAM, questions: { "main-p2": {} } }, LIVE({ activity: { main: "thinking" } }), bot), { state: "waiting", text: "等你回答" });
});

test("the model card lists the gateway's models, then the user's own providers that have a key", () => {
  assert.deepEqual(modelChoices(TEAM).map((entry) => entry.ref), ["qiao/flash", "other/pro"]);
  const noGateway = { ...TEAM, models: TEAM.models.filter((entry) => entry.provider !== "qiao") };
  assert.deepEqual(modelChoices(noGateway).map((entry) => entry.ref), ["other/pro"]);
});

test("the model dropdown groups like the Agent model panel: gateway by category, own providers by name, debug last", () => {
  const { modelGroups, modelOptions } = client.__test;
  const models = [
    { ref: "qiao/a", provider: "qiao", id: "a", name: "A" },
    { ref: "qiao/b", provider: "qiao", id: "b", name: "B" },
    { ref: "qiao/c", provider: "qiao", id: "c", name: "C" },
    { ref: "qiao/d", provider: "qiao", id: "d", name: "D" },
    { ref: "mine/x", provider: "mine", providerName: "我的服务商", id: "x", name: "X" },
    { ref: "qiao-debug/script", provider: "qiao-debug", id: "script", name: "调试剧本" },
  ];
  const rows = (pairs) => modelGroups(t, modelChoices({ ...TEAM, models }), pairs).map(({ entry, group }) => `${entry.ref}:${group ?? ""}`);
  assert.deepEqual(rows([["b", "专家"], ["a", "快速"], ["c", "专家"]]), ["qiao/b:专家", "qiao/c:专家", "qiao/a:快速", "qiao/d:其他", "mine/x:我的服务商", "qiao-debug/script:调试"]);
  assert.deepEqual(rows(undefined), ["qiao/a:", "qiao/b:", "qiao/c:", "qiao/d:", "mine/x:我的服务商", "qiao-debug/script:调试"]);
  const options = modelOptions(t, { ...TEAM, models }, "qiao/a");
  assert.equal(options.at(-1).group, "调试");
});

test("the gateway's hidden models (知识库 hidden, e.g. the quick box's own) are never offered to a Bot; nothing hidden lists everything", () => {
  const models = [
    { ref: "qiao/flash", provider: "qiao", id: "flash", name: "Flash" },
    { ref: "qiao/quick", provider: "qiao", id: "quick", name: "快捷操控" },
    { ref: "mine/quick", provider: "mine", providerName: "我的", id: "quick", name: "Quick" },
  ];
  const roster = { ...TEAM, models };
  assert.deepEqual(modelChoices(roster, ["quick"]).map((entry) => entry.ref), ["qiao/flash", "mine/quick"]);
  assert.deepEqual(modelChoices(roster, null).map((entry) => entry.ref), ["qiao/flash", "qiao/quick", "mine/quick"]);
  const saved = globalThis.__QIAO_MODEL_HIDDEN__;
  try {
    globalThis.__QIAO_MODEL_HIDDEN__ = ["quick"];
    const { modelOptions } = client.__test;
    assert.deepEqual(modelOptions(t, roster, "qiao/flash").map((option) => option.value), ["qiao/flash", "mine/quick"]);
    // A Bot already on it still shows its model as the current value.
    assert.equal(modelOptions(t, roster, "qiao/quick")[0].value, "qiao/quick");
  } finally {
    globalThis.__QIAO_MODEL_HIDDEN__ = saved;
  }
});

test("local agents (qiao-bot qiao/local-agents.js): their own group, left out where they cannot be used, plain failures", () => {
  const { modelGroups, modelOptions, localAgentError } = client.__test;
  const models = [
    { ref: "qiao/a", provider: "qiao", id: "a", name: "A" },
    { ref: "local-agent/claude-code", provider: "local-agent", providerName: "Local agents", id: "claude-code", name: "Claude Code" },
  ];
  const roster = { ...TEAM, models };
  assert.deepEqual(modelGroups(t, modelChoices(roster)).map(({ entry, group }) => `${entry.ref}:${group ?? ""}`), ["qiao/a:", "local-agent/claude-code:本机 Agent"]);
  assert.deepEqual(modelOptions(t, roster, "qiao/a", true).map((option) => option.value).filter((value) => value.startsWith("local-agent/")), ["local-agent/claude-code"]);
  assert.deepEqual(modelOptions(t, roster, "qiao/a", false, false).map((option) => option.value), ["qiao/a"]);
  // A Bot already on one still shows it.
  assert.ok(modelOptions(t, roster, "local-agent/claude-code", false, false).some((option) => option.value === "local-agent/claude-code"));
  const nameOf = () => "Coder";
  assert.equal(noticeText(t, { reason: "failed", code: "LOCAL_AGENT_SIGN_IN", botId: "b", text: "Authentication required" }, nameOf), "Coder 没能回复：本机 Agent 还没登录，先在终端里登录");
  assert.equal(errorText(t, new Error("The Main Bot cannot run on an agent on this computer")), "助理不能用本机 Agent");
  const agent = { id: "codex", name: "Codex" };
  assert.equal(localAgentError(t, agent, new BotError("Codex is not installed", "bot/local-agent-missing")), "没找到 Codex，装好后再打开");
  assert.equal(localAgentError(t, agent, new BotError("Codex did not start: boom. More text", "bot/local-agent-start")), "Codex 没能启动：boom.");
  for (const key of Object.keys(DICTS.zh).filter((name) => name.startsWith("localAgents.") || name.startsWith("err.localAgent"))) assert.ok(DICTS.en[key], key);
});

test("the dev-only 调试剧本 (qiao-debug) comes last, with or without the gateway", () => {
  const debug = { ref: "qiao-debug/script", provider: "qiao-debug", id: "script", name: "调试剧本" };
  assert.deepEqual(modelChoices({ ...TEAM, models: [debug, ...TEAM.models] }).map((entry) => entry.ref), ["qiao/flash", "other/pro", "qiao-debug/script"]);
  const noGateway = { ...TEAM, models: [debug, ...TEAM.models.filter((entry) => entry.provider !== "qiao")] };
  assert.deepEqual(modelChoices(noGateway).map((entry) => entry.ref), ["other/pro", "qiao-debug/script"]);
});

test("chat rows group a speaker's messages, add time and segment lines (no time line right under a segment line), and keep unsent ones last", () => {
  const min = 60e3;
  const at = Date.UTC(2026, 9, 30, 1, 0);
  const rows = chatRows([
    { kind: "user", text: "早", time: at },
    { kind: "bot", text: "早上好", time: at + min },
    { kind: "bot", text: "今天做什么？", time: at + 2 * min },
    { kind: "bot", text: "还在吗", time: at + 6 * min },
    { kind: "event", role: "report", name: "写手", time: at + 7 * min },
    { kind: "bot", text: "写手交回来了", time: at + 7 * min },
    { kind: "divider", time: at + 8 * min },
    { kind: "view", title: "本周数据", time: at + 30 * min },
    { kind: "answer", text: "确认", time: new Date(at + 31 * min).toISOString() },
  ], [{ kind: "user", text: "在", time: at + 32 * min, failed: true }]);
  assert.deepEqual(rows.map((row) => row.type + (row.head === false ? "+" : "")), [
    "time", "message", "message", "message+", "message", "event", "message", "segment", "view", "answer", "message+",
  ]);
  assert.equal(rows.at(-1).pending, true);
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);
});

test("an answer reads as its text, or as the answers joined", () => {
  assert.equal(answerText({ text: "允许" }), "允许");
  assert.equal(answerText({ questions: [{}, {}], answers: [["A", "B"], "自由填写"] }), "A、B\n自由填写");
  assert.equal(answerText({ questions: [{}], answers: [{ id: "q1", selected: ["周一"], custom: "下午" }] }), "周一、下午");
});

test("time lines say today, yesterday or the date", () => {
  const now = new Date(2026, 9, 30, 15, 0).getTime();
  assert.equal(timeLabel(t, new Date(2026, 9, 30, 9, 5).getTime(), now), "今天 09:05");
  assert.equal(timeLabel(t, new Date(2026, 9, 29, 18, 0).getTime(), now), "昨天 18:00");
  assert.equal(timeLabel(t, new Date(2026, 9, 3, 8, 30).getTime(), now), "10月3日 08:30");
});

test("message times show only the clock today and add the date otherwise", () => {
  const { msgTime } = client.__test;
  const now = new Date(2026, 9, 30, 15, 0).getTime();
  assert.equal(msgTime(t, new Date(2026, 9, 30, 9, 5).getTime(), now), "09:05");
  assert.equal(msgTime(t, new Date(2026, 9, 29, 18, 0).getTime(), now), "昨天 18:00");
  assert.equal(msgTime(t, new Date(2026, 9, 3, 8, 30).getTime(), now), "10月3日 08:30");
  assert.equal(msgTime(t, new Date(2025, 11, 31, 23, 10).getTime(), now), "2025年12月31日 23:10");
  assert.equal(msgTime(t, NaN, now), "");
});

test("avatars take the name's first character and a stable color", () => {
  assert.equal(initialOf("小巧"), "巧", "common name prefixes like 小 and 阿 are skipped");
  assert.equal(initialOf("阿岚"), "岚");
  assert.equal(initialOf("陆离"), "陆");
  assert.equal(initialOf("小"), "小");
  assert.equal(initialOf("writer"), "W");
  assert.equal(initialOf(""), "?");
  assert.equal(colorSlot({ id: "x", color: "deepseek" }), 0);
  assert.equal(colorSlot({ id: "abc" }), colorSlot({ id: "abc" }));
  for (const id of ["a", "b", "c", "long-id-123"]) assert.ok(colorSlot({ id }) >= 0 && colorSlot({ id }) < 12);
});

//#endregion
//#region apply(): the mode decides who owns the sidebar list and the main panel

/** Just enough of the client host for apply(): slots, layout, locale and effects. */
function fakeHost2() {
  const entries = new Map();
  const listeners = new Map();
  const notify = (name) => { for (const listener of listeners.get(name) ?? []) listener(); };
  const panel = createSource({ activePanelId: null });
  const effects = [];
  // dsh's workspace and session lists: the team workspace w-team holds s1 and s9; s3 is a Bot with its own folder.
  const workspaces = { list: createSource({ phase: "ready", items: [{ workspaceId: "w-team", sessionIds: ["s1", "s9"] }, { workspaceId: "w-mine", sessionIds: ["s2"] }] }) };
  const sessions = { list: createSource({ ids: ["s1", "s2", "s3", "s9"], byId: { s1: { id: "s1" }, s2: { id: "s2" }, s3: { id: "s3" }, s9: { id: "s9" } } }) };
  const ctx = {
    effect: (fn) => { effects.push(fn()); },
    inject: (names, fn) => fn({ sessions, workspaces, effect: (make) => { effects.push(make()); } }),
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: {
      entries: (name) => entries.get(name) ?? [],
      register: (options, component) => ({ options, component }),
      inject(name, make) {
        const entry = make();
        entries.set(name, [...(entries.get(name) ?? []), entry]);
        notify(name);
        return () => { entries.set(name, (entries.get(name) ?? []).filter((item) => item !== entry)); notify(name); };
      },
      subscribe(name, listener) {
        listeners.set(name, [...(listeners.get(name) ?? []), listener]);
        return () => listeners.set(name, (listeners.get(name) ?? []).filter((item) => item !== listener));
      },
    },
    layout: {
      panelInfo: { getSnapshot: panel.getSnapshot, subscribe: panel.subscribe },
      selectPanel(id) {
        if (id !== null && !(entries.get("main") ?? []).some((entry) => entry.options.key === id)) throw new Error("not registered");
        panel.set({ activePanelId: id });
      },
    },
  };
  return { ctx, entries, panel, workspaces, sessions, dispose: () => { for (const cleanup of effects) cleanup?.(); } };
}

test("Agent mode leaves dsh's session and workspace lists as they are: the host keeps the Bots' sessions out", () => {
  const items = new Map([["qiao.bot.hide", JSON.stringify({ workspaceId: "w-team", sessionIds: ["s1", "s3", "s9"] })]]);
  const saved = { localStorage: globalThis.localStorage, document: globalThis.document, window: globalThis.window };
  globalThis.localStorage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
  globalThis.document = { documentElement: { dataset: {} }, head: { appendChild() {} }, createElement: () => ({ dataset: {} }), querySelector: () => ({}) };
  globalThis.window = { addEventListener() {} };
  try {
    const host = fakeHost2();
    const before = { workspaces: host.workspaces.list.getSnapshot, sessions: host.sessions.list.getSnapshot };
    client.apply(host.ctx);
    assert.equal(host.workspaces.list.getSnapshot, before.workspaces, "the workspace list is dsh's own");
    assert.equal(host.sessions.list.getSnapshot, before.sessions, "the session list is dsh's own");
    host.dispose();
  } finally {
    Object.assign(globalThis, saved);
  }
});

test("pictures and files from the composer go to send as images and files", () => {
  const uploads = [
    { key: "u1", kind: "image", name: "图.png", mediaType: "image/png", data: "AAA=", url: "blob:x", size: 2 },
    { key: "u2", kind: "file", name: "报价.xlsx", mediaType: "application/vnd.ms-excel", data: "BBB=", size: 2 },
  ];
  assert.deepEqual(uploadsPayload(uploads), { images: [{ data: "AAA=", mediaType: "image/png", name: "图.png" }], files: [{ data: "BBB=", name: "报价.xlsx" }] });
  assert.deepEqual(uploadsPayload([]), {}, "a text message sends no empty lists");
  assert.equal(sizeText(512), "512 B");
  assert.equal(sizeText(2048), "2 KB");
  assert.equal(sizeText(3.5 * 1024 * 1024), "3.5 MB");
});

test("each chat keeps its unsent text, attachments, quote and references; an empty draft is dropped", () => {
  const { createDrafts } = client.__test;
  const drafts = createDrafts();
  const none = { text: "", uploads: [], quote: null, refs: [] };
  const picture = { key: "u1", kind: "image", name: "图.png", size: 2 };
  assert.deepEqual(drafts.get("bot:b1"), none, "nothing typed is an empty draft");
  drafts.set("bot:b1", { text: "帮我看看", uploads: [picture] });
  drafts.set("room:r1", { text: "大家好", uploads: [] });
  assert.deepEqual(drafts.get("bot:b1"), { text: "帮我看看", uploads: [picture], quote: null, refs: [] });
  assert.deepEqual(drafts.get("room:r1"), { text: "大家好", uploads: [], quote: null, refs: [] }, "drafts do not mix between chats");
  const file = { key: "u2", kind: "file", name: "报价.xlsx", size: 2 };
  drafts.addUploads("bot:b1", [file]);
  assert.deepEqual(drafts.get("bot:b1").uploads, [picture, file], "files read after leaving the chat still land in it");
  drafts.addUploads("bot:b2", [file]);
  assert.deepEqual(drafts.get("bot:b2"), { text: "", uploads: [file], quote: null, refs: [] });
  drafts.set("bot:b1", { text: "", uploads: [] });
  assert.deepEqual(drafts.get("bot:b1"), none, "sending clears the draft");
  assert.deepEqual(drafts.get(undefined), none);
  // A quote picked in the chat waits with the rest, and on its own it is a draft too.
  drafts.set("bot:b3", { text: "", uploads: [], quote: "周五前交" });
  assert.deepEqual(drafts.get("bot:b3"), { text: "", uploads: [], quote: "周五前交", refs: [] });
  drafts.addUploads("bot:b3", [file]);
  assert.deepEqual(drafts.get("bot:b3"), { text: "", uploads: [file], quote: "周五前交", refs: [] }, "a file read late keeps the quote");
  drafts.set("bot:b3", { text: "", uploads: [], quote: null, refs: [] });
  assert.deepEqual(drafts.get("bot:b3"), none);
  // 引用卡片（qiao.refs）也跟着草稿走，光有引用也算草稿。
  const clip = { kind: "video.clip", label: "shot1", text: "clip shot1" };
  drafts.set("bot:b4", { text: "", uploads: [], refs: [clip] });
  assert.deepEqual(drafts.get("bot:b4"), { text: "", uploads: [], quote: null, refs: [clip] });
});

test("a quote goes out as leading \"> \" lines and reads back as the quote and what was said", () => {
  const { splitQuote, withQuote, quoteOf } = client.__test;
  // What the chat hands over: trimmed, runs of blank lines folded, a long one cut.
  assert.equal(quoteOf("  周五前交\r\n\r\n\r\n\r\n两份  \n"), "周五前交\n\n两份");
  assert.equal(quoteOf("  \n "), null);
  assert.equal(quoteOf(undefined), null);
  const long = quoteOf("字".repeat(5000));
  assert.equal(long.length, 2001);
  assert.ok(long.endsWith("…"));
  // The same writing as DSH's Agent mode: a Markdown quote, a blank line, then the message.
  assert.equal(withQuote(null, "好的"), "好的");
  assert.equal(withQuote("周五前交", "这个改到周四"), "> 周五前交\n\n这个改到周四");
  assert.equal(withQuote("第一行\n\n第三行", "看这里"), "> 第一行\n>\n> 第三行\n\n看这里");
  assert.equal(withQuote("只引用", ""), "> 只引用");
  for (const [quote, body] of [["周五前交", "这个改到周四"], ["第一行\n\n第三行", "看这里"], ["只引用", ""], ["带 > 号的", "正文\n> 这行是正文里的"]]) {
    assert.deepEqual(splitQuote(withQuote(quote, body)), { quote, body });
  }
  assert.deepEqual(splitQuote("没有引用"), { quote: null, body: "没有引用" });
  assert.deepEqual(splitQuote("先说话\n> 后面才引用"), { quote: null, body: "先说话\n> 后面才引用" }, "only a quote that opens the message");
  assert.deepEqual(splitQuote(">\n> \n正文"), { quote: null, body: ">\n> \n正文" }, "empty quote lines are not a quote");
  assert.deepEqual(splitQuote(undefined), { quote: null, body: "" });
});

test("an @ inside the opening quote is not drawn as a call", () => {
  const { boldMentions } = client.__test;
  assert.equal(boldMentions("> @阿岚 周五前交\n\n@小巧 这个改到周四", ["阿岚", "小巧"]), "> @阿岚 周五前交\n\n**@小巧** 这个改到周四");
  assert.equal(boldMentions("@阿岚 看下\n> @小巧 说的", ["阿岚", "小巧"]), "**@阿岚** 看下\n> **@小巧** 说的", "a quote further down is ordinary text");
});

test("Bot mode's folder lists leave out Agent mode's default workspace", () => {
  const { isAgentDefaultFolder } = client.__test;
  assert.equal(isAgentDefaultFolder({ path: "/Users/a/Documents/deepseek-harness/default-workspace", title: "default-workspace" }), true);
  assert.equal(isAgentDefaultFolder({ path: "/Users/a/Documents/deepseek-harness/default-workspace", title: "我的默认" }), true, "renamed, still the same folder");
  assert.equal(isAgentDefaultFolder({ path: "C:\\Users\\a\\Documents\\deepseek-harness\\default-workspace", title: "x" }), true);
  assert.equal(isAgentDefaultFolder({ path: "/Users/a/code/qiao", title: "qiao" }), false);
});

test("ui prefs load once and save patches together after a pause, or at once when asked", async () => {
  const calls = [];
  const prefs = client.createUiPrefs({ call: async (endpoint, payload) => { calls.push([endpoint, payload]); return endpoint === "ui-prefs" ? { mode: "bot" } : true; }, delay: 5 });
  assert.deepEqual(await prefs.load(), { mode: "bot" });
  prefs.save({ seen: { b1: 1 } });
  prefs.save({ seen: { b1: 2 } });
  prefs.save({ hide: { workspaceId: "w", sessionIds: [] } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(calls.slice(1), [["set-ui-prefs", { patch: { seen: { b1: 2 }, hide: { workspaceId: "w", sessionIds: [] } } }]], "one write with the latest of each");
  prefs.save({ mode: "agent" }, { soon: true });
  assert.deepEqual(calls.at(-1), ["set-ui-prefs", { patch: { mode: "agent" } }]);
  const failing = client.createUiPrefs({ call: async () => { throw new Error("offline"); } });
  assert.deepEqual(await failing.load(), {}, "no saved prefs is no prefs");
});

test("the mode and the read marks take what the last launch saved", () => {
  const items = new Map();
  const storage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
  const saved = [];
  const mode = createModeStore({ storage, target: null, onSet: (value) => saved.push(value) });
  mode.adopt("bot");
  assert.equal(mode.getSnapshot(), "bot");
  assert.deepEqual(saved, [], "adopting does not write back");
  mode.set("agent");
  assert.deepEqual(saved, ["agent"]);
  const seen = createSeen({ storage });
  seen.mark("b1", 10);
  seen.adopt({ b1: 5, b2: 7, bad: "x" });
  assert.deepEqual(seen.getSnapshot(), { b1: 10, b2: 7 }, "each chat keeps the later mark");
});

test("the notifications' list of the team's sessions comes from the roster: every part of every Bot and group chat", () => {
  const roster = indexRoster({ workspaceId: "w-team", bots: [{ id: "b1", sessionId: "s1b", parts: ["s1a"] }], rooms: [{ id: "r1", parts: ["r0"] }] });
  assert.deepEqual(hiddenOf(roster), { workspaceId: "w-team", sessionIds: ["b1", "r0", "r1", "s1a", "s1b"] });
});

test("apply puts the switch by the wordmark and swaps the sidebar list and main panel with the mode", async () => {
  const items = new Map();
  const saved = { localStorage: globalThis.localStorage, document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch };
  const fetched = [];
  globalThis.localStorage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
  const styles = [];
  globalThis.document = { documentElement: { dataset: {} }, head: { appendChild: (tag) => styles.push(tag) }, createElement: () => ({ dataset: {} }), querySelector: () => (styles.length > 0 ? styles[0] : null) };
  globalThis.window = { addEventListener() {} };
  // The team reads state and opens the feed once Bot mode starts; neither answers here.
  globalThis.fetch = (url, init) => { fetched.push(url === "api/bot" ? JSON.parse(init.body).endpoint : url); return new Promise(() => {}); };
  try {
    const host = fakeHost2();
    client.apply(host.ctx);
    assert.equal(styles.length, 1);
    assert.equal(host.entries.get("sidebar.brand.name").length, 1);
    assert.equal(host.entries.get("main")[0].options.key, "qiao-bot");
    assert.deepEqual(host.entries.get("main")[0].options.children, { [VIEW_SLOT]: { kind: "single", scope: "root" }, "qiao.kb.citations": { kind: "single", scope: "root" }, "qiao.quota.banner": { kind: "single", scope: "root" }, "qiao.kb.scope": { kind: "single", scope: "root" }, "qiao.kb.scope.button": { kind: "single", scope: "root" }, "qiao.bot.side": { kind: "single", scope: "root" }, "qiao.bot.head.tool": { kind: "single", scope: "root" }, "qiao.bot.head.tools": { kind: "list", scope: "root" }, "qiao.bot.sides": { kind: "keyed", scope: "root" }, "qiao.bot.panel.tabs": { kind: "keyed", scope: "root" }, "qiao.bot.composer.tools": { kind: "list", scope: "root" }, "qiao.bot.message.actions": { kind: "list", scope: "root" }, "qiao.bot.banners": { kind: "list", scope: "root" }, "qiao.bot.settings.sections": { kind: "list", scope: "root" } }, "the Bot page declares the slots dsh-qiao-deep-view, dsh-qiao-kb, dsh-qiao-account and dsh-qiao-browser fill, and the plugin slots (SLOTS.md)");
    assert.equal(VIEW_SLOT, "qiao.bot.view");
    assert.equal(host.entries.get("sidebar.workspaces"), undefined, "Agent mode leaves dsh's session list alone");
    assert.equal(globalThis.document.documentElement.dataset.qiaoMode, "agent");
    assert.deepEqual(fetched, ["ui-prefs"], "Agent mode reads only what the last launch remembered, never the team, so none is created");

    // Switching goes through the switch's own store; reach it via the registration.
    const { mode } = host.entries.get("sidebar.brand.name")[0].options.inject();
    mode.set("bot");
    assert.equal(host.entries.get("sidebar.workspaces").length, 1);
    assert.ok(host.entries.get("sidebar.workspaces")[0].options.priority < 0);
    assert.equal(host.entries.get("sidebar.footer.action")[0].options.id, "qiao-bot-team", "Team settings sits above the account row");
    assert.equal(host.panel.getSnapshot().activePanelId, "qiao-bot");
    assert.equal(globalThis.document.documentElement.dataset.qiaoMode, "bot");
    assert.deepEqual(fetched.sort(), ["api/bot/feed", "set-ui-prefs", "state", "ui-prefs"], "the mode is saved for the next launch");

    // Settings opened from a team settings tab go back there; from a chat, back to the chat.
    const env = host.entries.get("main")[0].options.inject().bot;
    env.open("team", "rooms");
    env.open("r1", "settings");
    assert.deepEqual(env.view.getSnapshot(), { id: "r1", page: "settings", back: { id: "team", page: "rooms" } });
    env.open("b1");
    env.open("b1", "settings");
    assert.equal(env.view.getSnapshot().back, null);

    mode.set("agent");
    assert.equal(host.entries.get("sidebar.workspaces").length, 0);
    assert.equal(host.entries.get("sidebar.footer.action").length, 0);
    assert.equal(host.panel.getSnapshot().activePanelId, null);

    // Another panel (the knowledge base) open while leaving Bot mode stays open.
    mode.set("bot");
    host.panel.set({ activePanelId: "kb" });
    mode.set("agent");
    assert.equal(host.panel.getSnapshot().activePanelId, "kb");

    // An Agent session taking over the main area (the new-session shortcut) takes the mode with it.
    mode.set("bot");
    assert.equal(host.panel.getSnapshot().activePanelId, "qiao-bot");
    host.panel.set({ activePanelId: null });
    assert.equal(mode.getSnapshot(), "agent", "the switch follows the page");
    assert.equal(host.entries.get("sidebar.workspaces").length, 0);
    host.dispose();
    assert.equal(globalThis.document.documentElement.dataset.qiaoMode, undefined);
  } finally {
    Object.assign(globalThis, saved);
  }
});

//#endregion

//#region group chats

test("files a Bot presented sit on its side and join its group of messages", () => {
  const rows = chatRows([
    { kind: "bot", text: "周报写好了", time: 1000 },
    { kind: "files", files: [{ path: "/w/周报.md", name: "周报.md", sessionId: "s1" }], time: 2000 },
  ]);
  const files = rows.find((row) => row.type === "files");
  assert.equal(files.side, "bot");
  assert.equal(files.head, false, "same speaker, moments later");
});

// bot lab 2026-11-07: a report, the files presented with it, then the same report again.
test("a Bot that says the same words again shows them once, until the user speaks", () => {
  const report = "三份都齐了，测试 34 条全过，页面和说明都在 todo 目录里。";
  const rows = chatRows([
    { kind: "user", text: "做个待办网页", time: 1000 },
    { kind: "bot", text: report, time: 2000 },
    { kind: "files", files: [{ path: "/w/index.html", name: "index.html", sessionId: "s1" }], time: 2100 },
    { kind: "bot", text: report, time: 5000 },
    { kind: "bot", text: "好", time: 5100 },
    { kind: "bot", text: "好", time: 5200 },
    { kind: "user", text: "再说一遍结果", time: 9000 },
    { kind: "bot", text: report, time: 10000 },
  ]);
  const said = rows.filter((row) => row.type === "message").map((row) => row.item.text);
  assert.deepEqual(said, ["做个待办网页", report, "好", "好", "再说一遍结果", report], "short lines are left alone; after the user speaks it may say it again");
});

test("knowledge base citations go under the first answer after the search and take no row of their own", () => {
  const ref = (documentId) => ({ libraryId: "lib", documentId, name: `${documentId}.pdf`, libraryName: "制度", fileType: "pdf", ordinal: 1, location: null });
  const rows = chatRows([
    { kind: "user", text: "年假几天？", time: 1000, turn: 1 },
    { kind: "bot", text: "我查一下", time: 2000, turn: 1 },
    { kind: "cite", refs: [ref("d1")], time: 3000 },
    { kind: "cite", refs: [ref("d2")], time: 3500, turn: 1 },
    { kind: "bot", text: "入职满一年 5 天", time: 4000, turn: 1 },
    { kind: "user", text: "谢谢", time: 5000, turn: 2 },
    { kind: "bot", text: "不客气", time: 6000, turn: 2 },
  ]);
  const messages = rows.filter((row) => row.type === "message");
  assert.deepEqual(messages.map((row) => row.item.text), ["年假几天？", "我查一下", "入职满一年 5 天", "谢谢", "不客气"]);
  assert.deepEqual(messages.map((row) => (row.cites ?? []).map((cite) => cite.documentId)), [[], [], ["d1", "d2"], [], []]);
  assert.equal(messages[2].head, false, "citations do not break the group of answers");
});

test("citations stay under the first answer after the search while the Bot goes on talking", () => {
  const ref = (documentId) => ({ libraryId: "lib", documentId, name: `${documentId}.pdf`, libraryName: "产品", fileType: "pdf", ordinal: 1, location: null });
  const before = [
    { kind: "user", text: "准备培训", time: 1000 },
    { kind: "bot", text: "我先查一下", time: 2000 },
    { kind: "cite", refs: [ref("d1")], time: 3000 },
  ];
  // Still working, nothing said since the search: not shown yet, so it does not jump later.
  assert.deepEqual(chatRows(before).filter((row) => row.type === "message").map((row) => (row.cites ?? []).length), [0, 0]);
  const later = [
    ...before,
    { kind: "bot", text: "演示一跑通了", time: 4000 },
    { kind: "bot", text: "讲稿写好了", time: 5000 },
    { kind: "event", role: "reply", botId: "b1", name: "陆离", time: 6000 },
    { kind: "bot", text: "陆离交付了", time: 7000 },
  ];
  assert.deepEqual(chatRows(later).filter((row) => row.type === "message").map((row) => [row.item.text, (row.cites ?? []).map((cite) => cite.documentId)]), [
    ["准备培训", []], ["我先查一下", []], ["演示一跑通了", ["d1"]], ["讲稿写好了", []], ["陆离交付了", []],
  ]);
});

test("citations with nothing said after them before another Bot's message go under the answer before them", () => {
  const rows = chatRows([
    { kind: "user", text: "查一下", time: 1000 },
    { kind: "bot", text: "查到了，见下面", time: 2000 },
    { kind: "cite", refs: [{ libraryId: "lib", documentId: "d1", name: "a.pdf", libraryName: null, fileType: "pdf", ordinal: null, location: null }], time: 3000 },
    { kind: "event", role: "reply", botId: "b1", name: "陆离", time: 4000 },
    { kind: "bot", text: "陆离交付了", time: 5000 },
  ]);
  assert.deepEqual(rows.filter((row) => row.type === "message").map((row) => (row.cites ?? []).length), [0, 1, 0]);
});

test("citations with no answer after them before the user speaks go under the answer before them", () => {
  const rows = chatRows([
    { kind: "user", text: "查一下", time: 1000 },
    { kind: "bot", text: "查到了，见下面", time: 2000 },
    { kind: "cite", refs: [{ libraryId: "lib", documentId: "d1", name: "a.pdf", libraryName: null, fileType: "pdf", ordinal: null, location: null }], time: 3000 },
    { kind: "user", text: "好", time: 4000 },
  ]);
  assert.deepEqual(rows.filter((row) => row.type === "message").map((row) => (row.cites ?? []).length), [0, 1, 0]);
});

test("notifyBody follows the work-process level: concise and minimal skip mid-work words, minimal also Bot-to-Bot talk", () => {
  const { notifyBody } = client.__test;
  const step = { kind: "bot", text: "我先查一下", step: true };
  const bots = { kind: "bot", text: "@小周 你来", aud: "bots", plain: "派给小周" };
  const reply = { kind: "bot", text: "写好了", plain: "大白话" };
  assert.equal(notifyBody(step, {}), "我先查一下");
  assert.equal(notifyBody(bots, { process: "detail" }), "@小周 你来");
  assert.equal(notifyBody(step, { process: "concise" }), null);
  assert.equal(notifyBody(bots, { process: "concise" }), "@小周 你来");
  assert.equal(notifyBody(reply, { process: "concise" }), "写好了");
  assert.equal(notifyBody(step, { process: "minimal", brief: true }), null);
  assert.equal(notifyBody(step, { brief: true }), null);
  assert.equal(notifyBody(bots, { process: "minimal", brief: true }), null);
  assert.equal(notifyBody(reply, { process: "minimal", brief: true }), "大白话");
  assert.equal(notifyBody({ kind: "user", text: "好" }, {}), null);
  assert.equal(notifyBody(undefined, {}), null);
  // The host's own lines: only those the user must hear away from the computer (a scheduled task not done, paused).
  assert.equal(notifyBody({ kind: "host", reason: "schedule-group-failed", text: "「自媒体」群里定时任务「每天发小红书」这次没做成：登录过期。" }, { process: "minimal", brief: true }), "「自媒体」群里定时任务「每天发小红书」这次没做成：登录过期。");
  assert.equal(notifyBody({ kind: "host", reason: "schedule-repeat", text: "「抓价」这次还是同一个原因没成" }, {}), "「抓价」这次还是同一个原因没成");
  assert.equal(notifyBody({ kind: "host", reason: "stuck", text: "x" }, {}), null);
  assert.equal(notifyBody({ kind: "host", reason: "schedule-group-failed" }, {}), null);
});

test("system notifications go out only while the window is away, once per key within the gap", () => {
  const posted = [];
  let away = false;
  let now = 0;
  const notify = createNotifier({ post: (msg) => posted.push(msg), away: () => away, now: () => now });
  assert.equal(notify("a", { title: "小巧", body: "回复了" }), false, "the window is in front");
  away = true;
  assert.equal(notify("a", { title: "小巧", body: "回复了", target: { kind: "bot", id: "b1" } }), true);
  assert.deepEqual(JSON.parse(posted[0].slice("qiao:notify:".length)), { id: "a", title: "小巧", body: "回复了", target: { kind: "bot", id: "b1" } });
  assert.equal(notify("room:r1", { title: "群" }, 30000), true);
  now = 10000;
  assert.equal(notify("room:r1", { title: "群" }, 30000), false, "the same group within 30 s");
  now = 40000;
  assert.equal(notify("room:r1", { title: "群" }, 30000), true);
  assert.equal(posted.length, 3);
});

test("the Dock count posts only when the total of Agent sessions and assistants changes, and once at the start", () => {
  const posted = [];
  const attention = createAttention({ post: (msg) => posted.push(msg) });
  assert.equal(attention("agent", 0), true, "the first count goes out even at 0: it replaces what the last page left");
  assert.equal(attention("bot", 0), false);
  assert.equal(attention("bot", 2), true);
  assert.equal(attention("agent", 1), true);
  assert.equal(attention("agent", 1), false);
  assert.equal(attention("bot", 0), true);
  assert.equal(attention("agent", 0), true);
  assert.deepEqual(posted, ["qiao:attention:0", "qiao:attention:2", "qiao:attention:3", "qiao:attention:1", "qiao:attention:0"]);
});

test("the Dock counts Agent sessions waiting for the user, without the Bot ones", () => {
  const status = new Map([
    ["s1", { running: true }],
    ["s2", { pendingInteraction: "approval" }],
    ["s3", { pendingInteraction: "plan-review" }],
    ["s4", { running: false, completionUnread: true }],
    ["bot", { pendingInteraction: "question" }],
  ]);
  assert.equal(agentAttention(status, (id) => id === "bot"), 2);
  assert.equal(agentAttention(new Map(), () => false), 0);
});

test("the Dock does not count quick input's sessions (their question is on the box); others count once told apart, and when nobody can tell", async () => {
  const status = new Map([["q1", { pendingInteraction: "question" }], ["s1", { pendingInteraction: "approval" }]]);
  const run = (check) => {
    const counts = [];
    const count = () => counts.push(agentAttention(status, skip));
    const skip = createQuickSkip(count, { check: () => check });
    count();
    return { counts, count };
  };
  const asked = [];
  const ok = run(async (id) => { asked.push(id); return id === "q1"; });
  await settle();
  assert.deepEqual(ok.counts, [0, 1], "nothing until told; then only the other one");
  ok.count();
  assert.equal(ok.counts.at(-1), 1);
  assert.deepEqual(asked, ["q1", "s1"], "each asked once");
  assert.deepEqual(run(undefined).counts, [2], "no quick input here");
  const down = run(async () => { throw new Error("offline"); });
  await settle();
  assert.equal(down.counts.at(-1), 2);
});

test("the Dock counts the assistants' cards that hold up work, not proposals or failed checks", () => {
  const bots = [{ id: "a", name: "文书", model: "m" }, { id: "b", name: "法务", model: "m", sessionId: "b-s2" }];
  const roster = {
    ready: true,
    readOnly: null,
    bots,
    byId: Object.fromEntries(bots.map((bot) => [bot.id, bot])),
    rooms: [{ id: "r1", name: "合同组" }],
    roomsById: { r1: { id: "r1", name: "合同组" } },
    mainBotIds: ["a"],
    questions: {
      "b-s2": { id: "q1", question: "按哪个版本？", askedAt: 30 },
      "seat-1": { id: "q2", question: "登录一下", handoff: { reason: "login" }, botId: "a", roomId: "r1", askedAt: 10 },
    },
    views: {},
    secretRequests: { a: [{ id: "s1", name: "API_KEY", kind: "allow", status: "pending", at: 40 }, { id: "s0", name: "OLD", status: "allowed" }] },
  };
  const live = {
    work: {
      approvals: [{ id: "ap1", botId: "a", reason: "发邮件", at: 20 }, { id: "ap2", botId: "b", roomId: "r1", waitsForOwner: true, at: 5 }],
      board: [{ id: "t2", title: "周报", origin: { botId: "b" }, members: [], done: true, closedAt: 50, accept: { verdict: "fail" } }],
    },
    learning: { b: [{ id: "l1", kind: "skill", name: "合同模板", why: "常用", at: 45 }] },
    leadCards: [],
    remoteCards: [{ id: "rc1", for: "a", kind: "question", question: { question: "用哪个账号？", askedAt: 55 } }],
  };
  // The login hand-off, the approval on you (not the one waiting for the owner), the question, the pending secret, the card from another computer.
  assert.equal(botAttention((key) => key, roster, live), 5);
  assert.equal(botAttention((key) => key, { ...roster, questions: {}, secretRequests: {} }, { ...live, work: { approvals: [], board: live.work.board }, remoteCards: [] }), 0);
});

test("Agent sessions alert when they start waiting for the user or finish unseen; Bot sessions are left out", () => {
  const prev = new Map([["s1", { running: true }], ["s2", { running: true }], ["s3", { pendingInteraction: "approval" }], ["bot", { running: true }]]);
  const next = new Map([
    ["s1", { running: true, pendingInteraction: "question" }],
    ["s2", { running: false, completionUnread: true }],
    ["s3", { pendingInteraction: "approval" }],
    ["s4", { pendingInteraction: "plan-review" }],
    ["bot", { pendingInteraction: "approval" }],
  ]);
  assert.deepEqual(agentAlerts(prev, next, (id) => id === "bot"), [{ id: "s1", kind: "question" }, { id: "s2", kind: "done" }, { id: "s4", kind: "plan-review" }]);
  assert.deepEqual(agentAlerts(next, next, () => false), [], "no change, no alert");
});

test("assistants alert when they start waiting on the user, not for a missing model", () => {
  const prev = new Map([["b1", null], ["b2", "question"], ["b3", null]]);
  const next = new Map([["b1", "approval"], ["b2", "question"], ["b3", "model"], ["b4", "secret"]]);
  assert.deepEqual(botWaitAlerts(prev, next), [{ id: "b1", reason: "approval" }, { id: "b4", reason: "secret" }]);
});

test("every reason waitingFor can return has notification text; an unknown one says 等你处理, never the raw key", () => {
  const t = (key) => DICTS.zh[key] ?? key;
  for (const reason of ["question", "approval", "secret", "learning"]) {
    assert.notEqual(botWaitText(t, reason), `notify.botWait.${reason}`, reason);
    assert.ok(DICTS.en[`notify.botWait.${reason}`], `en ${reason}`);
  }
  assert.equal(botWaitText(t, "learning"), "有提议等你看");
  assert.equal(botWaitText(t, "something-new"), "等你处理");
});

test("usage shares use the account's denominator: the allowance, or all usage when there is no limit", () => {
  const limited = { limit: 1000, used: 400, me: 250, rest: 100, others: 150, rows: [{ kind: "bot", id: "b2", name: "阿岚", credits: 60 }, { kind: "room", id: "r1", name: "周报群", credits: 4, deleted: true }] };
  assert.equal(creditShare(limited, 60), "6%");
  assert.equal(creditShare(limited, 4), "<1%");
  assert.equal(creditShare(limited, 0), "0%");
  assert.equal(creditShare({ ...limited, limit: null }, 60), "15%");
  assert.equal(creditShare({ limit: null, used: 0 }, 0), "0%");
  const t = (key) => DICTS.zh[key] ?? key;
  assert.deepEqual(usageRows(t, limited).map((row) => [row.kind, row.name, row.credits, row.deleted ?? false]), [
    ["bot", "阿岚", 60, false], ["deleted", "已删除的助手和群聊", 4, true], ["rest", "Agent 模式及其他", 100, false], ["others", "工作区其他成员", 150, false],
  ]);
  assert.deepEqual(usageRows(t, { ...limited, others: 0 }).map((row) => row.kind), ["bot", "deleted", "rest"], "no other-members row in a personal workspace");
  // 用量一分钟内不重读：刚删的助手在读回来的用量里还没标 deleted，按现在的团队也算进「已删除」那一行。
  const team = { ready: true, byId: {}, roomsById: {} };
  assert.deepEqual(usageRows(t, limited, team).map((row) => [row.kind, row.credits]), [["deleted", 64], ["rest", 100], ["others", 150]]);
  assert.deepEqual(usageRows(t, limited, { ...team, ready: false }).map((row) => row.kind), ["bot", "deleted", "rest", "others"], "a roster not read yet deletes nothing");
});

test("what a Bot did with the team is a one-line record, worded by action", () => {
  const t = (key, vars = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? "");
  assert.equal(actionText(t, { action: "message", name: "阿岚", text: "补市场数据" }), "发消息给 阿岚：补市场数据");
  assert.equal(actionText(t, { action: "message", name: "阿岚", text: "" }), "发消息给 阿岚");
  const long = "帮我把本周市场侧的数据补进周报，周五下午三点前发我。竞品那块重点看云栖和远帆";
  assert.equal(actionText(t, { action: "message", name: "阿岚", text: long }), `发消息给 阿岚：${long.slice(0, 24)}…`);
  assert.equal(actionText(t, { action: "stopGroup", roomId: "r1", room: "开发组" }), "叫停了「开发组」里的全部工作");
  assert.equal(actionText(t, { action: "dropQueued", botId: "b2", name: "阿岚" }), "撤下了 阿岚 排队的活");
  assert.equal(actionText(t, { action: "dropQueued", botId: "b2", name: "阿岚", stop: true }), "叫停并撤下了 阿岚 手上和排队的活");
  assert.equal(actionText(t, { action: "dropQueued", roomId: "r1", room: "开发组" }), "撤下了「开发组」里排队等发言的");
  assert.equal(actionText(t, { action: "dropQueued", botId: null, name: null, everyone: true, stop: true }), "叫停并撤下了全队的活");
  assert.equal(actionText(t, { action: "message", name: "阿岚", text: long }, true), `发消息给 阿岚：${long}`);
  assert.equal(actionText(t, { action: "createGroup", room: "周报群", names: ["阿岚", "小满"] }), "建了群聊「周报群」，成员 阿岚、小满");
  assert.equal(actionText(t, { action: "addMembers", room: "周报群", names: ["小满"] }), "把 小满 拉进了「周报群」");
  assert.equal(actionText(t, { action: "updateBot", self: true, changes: ["model"] }), "调整了自己的设置");
  for (const action of ["message", "createBot", "createGroup", "addMembers", "removeMembers", "updateGroup", "post", "stop", "updateBot", "updateSelf", "deleteBot", "deleteGroup"]) assert.ok(DICTS.en[`action.${action}`], action);
  assert.equal(memoryTidyText([{ op: "merge", items: [{ id: "a", text: "喜欢简洁" }, { id: "b", text: "偏好简洁风格" }], text: "喜欢简洁的风格", why: "两条说的是一回事" }]), "− 喜欢简洁\n− 偏好简洁风格\n+ 喜欢简洁的风格\n  两条说的是一回事");
  for (const key of ["learn.memoryTitle", "learn.memorySub", "learn.memoryNote"]) assert.ok(DICTS.en[key] && DICTS.zh[key], key);
  const rows = chatRows([
    { kind: "bot", text: "我来安排", time: 1000 },
    { kind: "action", action: "message", botId: "b2", name: "阿岚", text: "补数据", time: 1100 },
    { kind: "bot", text: "已经交给阿岚了", time: 1200 },
  ]);
  assert.deepEqual(rows.filter((row) => row.type !== "time").map((row) => row.type), ["message", "action", "message"]);
  assert.equal(rows.at(-1).head, true, "the answer after a record starts a new group");
});

test("settled secret requests slot into the chat by the time they were settled", () => {
  const items = [
    { kind: "user", text: "查人流", time: 1000 },
    { kind: "bot", text: "我需要地图密钥", time: 2000 },
    { kind: "bot", text: "拿到了，开始查", time: 9000 },
  ];
  const request = { id: "r1", name: "MAP_API_KEY", status: "saved", settledAt: 5000, scope: "all" };
  const rows = chatRows(items, [], { extras: [{ kind: "secret", time: 5000, request }] });
  assert.deepEqual(rows.filter((row) => row.type !== "time").map((row) => row.type === "secret" ? `secret:${row.item.request.name}` : row.item.text), ["查人流", "我需要地图密钥", "secret:MAP_API_KEY", "拿到了，开始查"]);
  const next = rows[rows.findIndex((row) => row.type === "secret") + 1];
  assert.equal(next.head, true, "the message after a card starts a new group");
});

test("chat rows start a new group when another member speaks", () => {
  const rows = chatRows([
    { kind: "bot", botId: "b2", name: "阿岚", text: "我先说", time: 1 },
    { kind: "bot", botId: "b2", name: "阿岚", text: "还有一点", time: 2 },
    { kind: "bot", botId: "b3", name: "小满", text: "我补充", time: 3 },
    { kind: "notice", reason: "missed", botId: "b4", time: 4 },
    { kind: "bot", botId: "b3", name: "小满", text: "接着说", time: 5 },
  ]);
  assert.deepEqual(rows.map((row) => row.type + (row.head === false ? "+" : "")), ["time", "message", "message+", "message", "notice", "message"]);
});

test("notices read as sentences, with the count when the group paused", () => {
  const nameOf = (id) => ({ b4: "陆离" })[id];
  assert.equal(noticeText(t, { reason: "missed", botId: "b4" }, nameOf), "陆离 超时没有回复");
  assert.equal(noticeText(t, { reason: "paused", names: ["小满"], count: 6 }, nameOf), "成员之间已经来回 6 次，群聊先停下了");
  assert.equal(noticeText(t, { reason: "admin-passed", name: "小巧" }, nameOf), "小巧（管理员）没有接这条消息");
  assert.equal(noticeText(t, { reason: "failed", name: "阿岚", text: "model not found" }, nameOf), "阿岚 没能回复：model not found");
  // 限流（429）不给原文那段 JSON，只说服务器繁忙：按 status、code 或原文认。
  assert.equal(noticeText(t, { reason: "failed", name: "阿岚", text: "rate limited" }, nameOf), "阿岚 没能回复：服务器繁忙，请稍后再试");
  assert.equal(noticeText(t, { reason: "failed", name: "小巧", code: "UNKNOWN", text: '429: {"code":"rate_limited","message":"Too many requests","details":{"retry_after":19,"limit":30}}' }, nameOf), "小巧 没能回复：服务器繁忙，请稍后再试");
  assert.equal(noticeText(t, { reason: "failed", name: "小巧", code: "PROVIDER", status: 429 }, nameOf), "小巧 没能回复：服务器繁忙，请稍后再试");
  assert.equal(errorText(t, Object.assign(new Error("429 Too Many Requests"), { status: 429 })), "服务器繁忙，请稍后再试");
  assert.equal(noticeText(t, { reason: "failed", code: "QUOTA", botId: "b4", text: "Quota exceeded." }, nameOf), "陆离 没能回复：本周期 AI 用量已用完");
  assert.equal(noticeText(t, { reason: "continued" }, nameOf), "你让群聊继续");
  assert.equal(noticeText(t, { reason: "brand-new", name: "阿岚" }, nameOf), "阿岚：brand-new");
});

test("the sidebar's folded sections read only true as folded", () => {
  assert.deepEqual(foldedOf(null), { bots: false, rooms: false, hiddenBots: false });
  assert.deepEqual(foldedOf({ bots: true, rooms: "yes", hiddenBots: true, other: true }), { bots: true, rooms: false, hiddenBots: true });
});

test("the line above the composer shows what was asked in that chat and drops done tasks after ten seconds", () => {
  const { shownTasks, TASK_DONE_SHOWN_MS } = client.__test;
  assert.equal(TASK_DONE_SHOWN_MS, 10 * 1000);
  const now = 1_000_000;
  const board = [
    { id: "r1", origin: { botId: "b1" }, members: [] },
    { id: "r2", origin: { botId: "b1" }, done: true, closedAt: now - 9_000, members: [] },
    { id: "r3", origin: { botId: "b1" }, done: true, closedAt: now - 11_000, members: [] },
    { id: "r4", origin: { botId: "b2" }, members: [] },
    { id: "r5", origin: { roomId: "g1" }, members: [] }
  ];
  assert.deepEqual(shownTasks(board, "b1", now).map((item) => item.id), ["r1", "r2"]);
  assert.deepEqual(shownTasks(undefined, "b1", now), []);
});

test("that line lists each Bot and group once, at its most pressing state, without the lead of shared work", () => {
  const { taskPeople } = client.__test;
  const people = taskPeople([
    { id: "r1", members: [
      { botId: "b1", name: "小巧", lead: true, state: "waiting" },
      { botId: "b2", name: "阿岚", state: "queued" },
      { group: true, roomId: "g1", name: "周报", state: "idle" },
      { botId: "b3", name: "陆离", state: "after", after: "阿岚" }
    ] },
    { id: "r2", members: [{ botId: "b1", name: "小巧", lead: true, state: "waiting" }, { botId: "b2", name: "阿岚", state: "working", roomId: "g1" }, { botId: "b4", name: "小满", state: "done" }] },
    { id: "s1", members: [{ botId: "b5", name: "知夏", lead: true, state: "working" }] }
  ]);
  assert.deepEqual(people.map((part) => [part.name, part.state]), [["阿岚", "working"], ["周报", "idle"], ["陆离", "after"], ["小满", "done"], ["知夏", "working"]]);
});

test("a task is named by its title, else by the head of what the user wrote", () => {
  const { taskName } = client.__test;
  assert.equal(taskName({ title: "发版 0.1.55", ask: "把 0.1.55 发了" }), "发版 0.1.55");
  assert.equal(taskName({ ask: "把 0.1.55 发了，Mac 和 Windows 都要，更新说明也写一下" }), "把 0.1.55 发了，Mac 和 Wi…");
  assert.equal(taskName({ ask: "查价格" }), "查价格");
  assert.equal(taskName({ ask: "" }, "群「发版」"), "群「发版」");
});

test("the board groups tasks: waiting for the user first, then open, then what was done today", () => {
  const { boardGroups, boardOf } = client.__test;
  const now = new Date(2026, 10, 17, 11, 0).getTime();
  const board = [
    { id: "a", members: [{ botId: "b1", state: "working" }] },
    { id: "b", members: [{ botId: "b2", state: "waiting-user" }] },
    { id: "stuck", stuck: true, members: [{ botId: "b1", state: "waiting-user" }] },
    { id: "c", done: true, closedAt: now - 3600e3, members: [{ botId: "b2", state: "waiting-user" }] },
    { id: "d", done: true, closedAt: new Date(2026, 10, 16, 23, 50).getTime(), members: [] }
  ];
  const groups = boardGroups(board, now);
  assert.deepEqual([groups.need.map((item) => item.id), groups.open.map((item) => item.id), groups.done.map((item) => item.id)], [["b"], ["a", "stuck"], ["c"]]);
  assert.deepEqual(boardOf({ work: {} }), [], "an older host sends no board");
  assert.deepEqual(boardOf(undefined), []);
});

test("an older host's task list still shows on the board, as requests without names or parts", () => {
  const { boardOf, taskName, canStopTask } = client.__test;
  const live = { work: { tasks: [
    { id: "r1", botId: "b1", ask: "做一份竞品分析", at: 5, children: [{ id: "w1", botId: "b2", name: "阿岚", state: "working" }, { roomId: "g1", name: "周报", state: "idle" }] },
    { id: "r2", botId: "b1", ask: "写周报", at: 1, done: true, closedAt: 9, children: ["陆离"] }
  ] } };
  const board = boardOf(live);
  assert.deepEqual(board.map((item) => [item.id, item.kind, item.origin.botId, item.done === true]), [["r1", "request", "b1", false], ["r2", "request", "b1", true]]);
  assert.deepEqual(board[0].members.map((member) => [member.name, member.state, member.group === true]), [["阿岚", "working", false], ["周报", "idle", true]]);
  assert.deepEqual(board[1].members, [{ name: "陆离", state: "done" }]);
  assert.equal(taskName(board[0]), "做一份竞品分析");
  assert.equal(canStopTask(live), false);
  assert.equal(canStopTask({ work: { board: [] } }), true);
});

test("a Bot's sidebar line names the task it is on", () => {
  const { boardLine, confirmTarget } = client.__test;
  const board = [
    { id: "a", title: "发版 0.1.55", members: [{ botId: "b1", lead: true, state: "waiting" }, { botId: "b2", state: "background", roomId: "g1" }, { botId: "b3", state: "done" }] },
    { id: "b", title: "优惠券二期方案", members: [{ botId: "b1", lead: true, state: "waiting" }, { botId: "b4", state: "waiting-user", detail: "bash: git push" }] },
    { id: "c", title: "昨天的事", done: true, closedAt: 1, members: [{ botId: "b5", state: "done" }] },
    { id: "d", ask: "", origin: { roomId: "g1" }, members: [{ botId: "b6", state: "working", roomId: "g1" }] }
  ];
  assert.deepEqual(boardLine(t, board, "b1"), { text: "发版 0.1.55 等 2 件", need: false });
  assert.deepEqual(boardLine(t, board, "b2"), { text: "发版 0.1.55", need: false });
  assert.equal(boardLine(t, board, "b3"), null, "it handed its part back");
  assert.deepEqual(boardLine(t, board, "b4"), { text: "优惠券二期方案", need: true });
  assert.equal(boardLine(t, board, "b5"), null);
  assert.equal(boardLine(t, board, "b6"), null, "no name to show");
  assert.deepEqual(boardLine(t, board, "b6", () => "发版"), { text: "发版", need: false });
  assert.equal(confirmTarget(board[1]), "b4");
  assert.equal(confirmTarget({ origin: { roomId: "g1" }, members: [{ botId: "b2", roomId: "g1", state: "waiting-user" }] }), "g1");
});

test("a task's steps are laid out in columns, side by side when handed out together", () => {
  const { flowLayout, stepTone, flowProgress, flowLog, stepStateText, spanText, tookText, toolText, canFlow, STEP_QUIET_MS } = client.__test;
  const now = 100 * 60e3;
  const min = (n) => now - n * 60e3;
  const steps = [
    { id: "lead", kind: "lead", botId: "a", name: "小巧", lead: true, state: "done", after: [], at: min(31), startedAt: min(31), endedAt: min(30) },
    { id: "w1", kind: "work", botId: "b", name: "若溪", part: "查三家竞品的定价", state: "done", after: ["lead"], at: min(30), startedAt: min(30), endedAt: min(24) },
    { id: "w2", kind: "work", botId: "c", name: "阿澈", part: "拉近三个月销量", state: "done", after: ["lead"], at: min(30), startedAt: min(30), endedAt: min(26) },
    { id: "w3", kind: "work", botId: "d", name: "文文", part: "写调研报告初稿", state: "working", after: ["w1", "w2"], at: min(21), startedAt: min(21), lastAt: now - STEP_QUIET_MS - 2 * 60e3 },
    { id: "w4", kind: "work", botId: "e", name: "小审", part: "核对报告里的数字", state: "after", detail: "文文", after: ["w3"], at: min(21) },
    { id: "report", kind: "report", botId: "a", name: "小巧", lead: true, state: "waiting", after: ["w4"], at: min(31) }
  ];
  assert.deepEqual(flowLayout(steps).map((col) => col.map((step) => step.id)), [["lead"], ["w1", "w2"], ["w3"], ["w4"], ["report"]]);
  assert.deepEqual(flowLayout([{ id: "x", after: ["y"] }, { id: "y", after: ["x"] }]).flat().length, 2, "a loop still lays out");
  assert.deepEqual(steps.map((step) => stepTone(step, now)), ["done", "done", "done", "quiet", "wait", "wait"]);
  assert.equal(stepTone({ state: "working", lastAt: now - 60e3 }, now), "work");
  assert.equal(stepTone({ state: "waiting-user" }, now), "need");
  assert.equal(stepTone({ state: "working", lastAt: now - STEP_QUIET_MS - 60e3, doing: { tool: "bash", target: "npm run build" } }, now), "work", "a long command that still runs is not quiet");
  assert.equal(stepTone({ state: "working", lastAt: now - STEP_QUIET_MS - 60e3, doing: { thinking: true } }, now), "quiet");
  assert.deepEqual(flowProgress(t, steps, now), { tones: ["done", "done", "done", "quiet", "wait", "wait"], total: 6, at: 4, tone: "quiet", text: "文文 7 分钟没动静", stepId: "w3" });
  assert.equal(flowProgress(t, [{ ...steps[3], lastAt: now }], now).text, "文文在做「写调研报告初稿」");
  assert.equal(flowProgress(t, steps.map((step) => ({ ...step, state: "done" })), now).tone, "done");
  assert.deepEqual(steps.map((step) => stepStateText(t, step, now)), ["做完 · 1 分钟", "做完 · 6 分钟", "做完 · 4 分钟", "7 分钟没动静", "等文文", "等别人交回"]);
  assert.equal(stepStateText(t, { state: "waiting-user", detail: "bash: git push" }, now), "等你确认 · bash: git push");
  assert.deepEqual(flowLog(t, steps, now).map((row) => [row.id, row.text, row.tone]), [
    ["lead", "小巧 接下这件事", undefined],
    ["w1", "交给 若溪：查三家竞品的定价", undefined],
    ["w2", "交给 阿澈：拉近三个月销量", undefined],
    ["w2", "阿澈 交回", "done"],
    ["w1", "若溪 交回", "done"],
    ["w3", "交给 文文：写调研报告初稿", undefined],
    ["w4", "交给 小审：核对报告里的数字", undefined],
    ["w3", "文文 最后一次有动静，之后 7 分钟没有新的输出和工具调用", "quiet"]
  ]);
  assert.deepEqual([spanText(t, 20e3), spanText(t, 125 * 60e3), spanText(t, 120 * 60e3)], ["不到 1 分钟", "2 小时 5 分钟", "2 小时 0 分钟"]);
  assert.deepEqual([tookText(t, 400), tookText(t, 41e3), tookText(t, 125e3)], ["", "41 秒", "2 分 05 秒"]);
  assert.deepEqual([toolText(t, "read"), toolText(t, "browser_tab_open"), toolText(t, "feishu_cli")], ["读文件", "浏览器", "feishu_cli"]);
  const { doingLine } = client.__test;
  assert.equal(doingLine(t, { state: "working", doing: { tool: "read", target: "定价对比.md" } }), "读文件 定价对比.md");
  assert.equal(doingLine(t, { state: "working", doing: { said: "三家都查到了" } }), "在写：三家都查到了");
  assert.equal(doingLine(t, { state: "working", doing: { thinking: true } }), "在想下一步…");
  assert.equal(doingLine(t, { state: "done", doing: { tool: "read" } }), "", "only while it works");
  assert.ok(flowLog(t, steps, now).every((row) => typeof row.botId === "string"), "each line on the timeline has its Bot's face");
  const working = [{ ...steps[3], lastAt: now, doing: { tool: "read", target: "定价对比.md" } }];
  assert.deepEqual(flowLog(t, working, now).at(-1), { at: now, id: "w3", botId: "d", live: true, tone: "live", text: "文文 正在：读文件 定价对比.md" }, "what each Bot at work does now ends the timeline");
  const { stepPart } = client.__test;
  assert.equal(stepPart(t, { duty: "写报告初稿", part: "根据定价对比和销量表写调研报告初稿" }), "写报告初稿", "the short name of its part comes first");
  const { plainLine, stuckText } = client.__test;
  assert.equal(plainLine("三家：\n\n| 家 | 价格 |\n|---|---|\n| A | **99** |"), "三家： 家 价格 A 99");
  assert.equal(stuckText(t, { kind: "errors", tool: "browser_tab_open", target: "a.example.com", n: 2, error: "超时" }), "浏览器 a.example.com 连续出错 2 次：超时");
  assert.equal(stuckText(t, { kind: "slow", tool: "bash", target: "npm run build", ms: 3 * 60e3 }), "运行命令 npm run build 已经跑了 3 分钟，还没返回");
  assert.equal(stuckText(t, { kind: "approval", what: "git push" }), "要你确认：git push");
  assert.equal(canFlow({ steps }), true);
  assert.equal(canFlow({ members: [] }), false, "a host that sends no steps keeps the member rows");
});

test("every flow string exists in both languages", () => {
  const keys = Object.keys(DICTS.zh).filter((key) => key.startsWith("flow."));
  assert.ok(keys.length > 60);
  for (const key of keys) assert.equal(typeof DICTS.en[key], "string", key);
  const used = new Set([...readFileSync(CLIENT, "utf8").matchAll(/t\("(flow\.[A-Za-z.%-]+)"/g)].map((match) => match[1]));
  for (const key of used) assert.equal(typeof DICTS.zh[key], "string", key);
});

test("the quota banner's mark is the last QUOTA failure, cleared by a later answer", () => {
  const quota = (seq) => ({ kind: "notice", reason: "failed", code: "QUOTA", seq, time: seq });
  assert.equal(quotaHitOf("b1", []), null);
  assert.equal(quotaHitOf("b1", [{ kind: "user", text: "hi" }, quota(3)]), "b1:3");
  assert.equal(quotaHitOf("b1", [quota(3), { kind: "user", text: "again" }, quota(5)]), "b1:5");
  assert.equal(quotaHitOf("b1", [quota(3), { kind: "bot", text: "ok" }]), null);
  assert.equal(quotaHitOf("b1", [{ kind: "notice", reason: "failed", code: "HTTP_500", seq: 4 }]), null);
  // A group's running round: a member's QUOTA failure marks it, a later member's answer clears it.
  assert.equal(quotaHitOf("r1", [], [{ replies: [{ kind: "failed", code: "QUOTA", time: 9 }] }]), "r1:live:9");
  assert.equal(quotaHitOf("r1", [quota(3)], [{ replies: [{ botId: "b2", text: "done", time: 10 }] }]), null);
});

test("@ mentions match whole member names, the longest first, and everyone words", () => {
  const names = ["小满", "小满满"];
  const text = "@小满满 和 @小满 还有 @所有人，邮件 a@b.com";
  assert.deepEqual(mentionSpans(text, names).map(({ start, end }) => text.slice(start, end)), ["@小满满", "@小满", "@所有人"]);
  assert.equal(boldMentions("请 @小满 看看 `@小满 的输出` 这段", names), "请 **@小满** 看看 `@小满 的输出` 这段");
  // 行内代码只装着一个 @成员名，后端当作叫人，这里也照样加粗（shared/mentions.js 的 onlyCall）。
  assert.equal(boldMentions("`@小满` 可以起全量了", names), "**@小满** 可以起全量了");
  assert.equal(boldMentions("```\n@小满\n```", names), "```\n@小满\n```");
  assert.equal(boldMentions("没有提到谁", names), "没有提到谁");
});

test("groups list pinned first, hide hidden ones, and say who speaks or waits", () => {
  const roster = indexRoster({
    ...TEAM,
    bots: TEAM.bots,
    rooms: [
      { id: "r1", name: "周报群", members: ["main", "early"], createdAt: 1, preview: "小满：好的" },
      { id: "r2", name: "发布群", members: ["main", "later"], createdAt: 2, pinned: true },
      { id: "r3", name: "隐藏", members: [], createdAt: 3, hidden: true },
    ],
  });
  assert.deepEqual(roomOrder(roster).map((room) => room.id), ["r2", "r1"]);
  const r1 = roster.roomsById.r1;
  assert.deepEqual(roomStatus(t, roster, LIVE(), r1), { state: "idle", text: "小满：好的" });
  assert.deepEqual(roomStatus(t, roster, LIVE(), roster.roomsById.r2), { state: "idle", text: "2 位成员" });
  assert.deepEqual(roomStatus(t, roster, LIVE({ work: { rooms: { r1: [{ botId: "early" }, { botId: "main", speaking: true }] } } }), r1), { state: "busy", text: "小巧 正在发言" });
  assert.deepEqual(roomStatus(t, roster, LIVE({ work: { rooms: { r1: [{ botId: "early" }] } } }), r1), { state: "busy", text: "1 位成员在工作" });
  assert.deepEqual(roomStatus(t, roster, LIVE({ work: { approvals: [{ id: "a", botId: "early", roomId: "r1" }] } }), r1), { state: "waiting", text: "小满 在等你确认" });
  // A shared group's card that waits for the owner, not for this member.
  const ownerWaits = LIVE({ work: { approvals: [{ id: "a", botId: "early", roomId: "r1", answerable: false, waitsForOwner: true }] } });
  assert.deepEqual(roomStatus(t, roster, ownerWaits, r1, "江文涛"), { state: "waiting", text: "小满 在等江文涛确认" });
  assert.deepEqual(roomStatus(t, roster, ownerWaits, r1), { state: "waiting", text: "小满 在等确认" });
  assert.equal(waitingFor(roster, ownerWaits, roster.byId.early), null);
  // Members whose turn ended while a command runs for the group's work (Bot spec §26).
  assert.deepEqual(roomStatus(t, roster, LIVE({ work: { rooms: { r1: [{ botId: "early", background: true, note: "npm test" }] } } }), r1), { state: "busy", text: "小满 后台在跑：npm test" });
  assert.deepEqual(roomStatus(t, roster, LIVE({ work: { rooms: { r1: [{ botId: "early", background: true }] } } }), r1), { state: "busy", text: "小满 后台有命令在跑" });
  assert.deepEqual(roomStatus(t, roster, LIVE({ work: { rooms: { r1: [{ botId: "early", background: true }, { botId: "main", background: true }] } } }), r1), { state: "busy", text: "2 位成员在后台跑命令" });
  assert.deepEqual(roomStatus(t, roster, LIVE({ work: { rooms: { r1: [{ botId: "early", background: true }, { botId: "main" }] } } }), r1), { state: "busy", text: "2 位成员在工作" }, "one still in its turn: at work");
  // A member's question card in the group (ask_user in a seat, Bot spec §26).
  const asking = indexRoster({ ...TEAM, bots: TEAM.bots, rooms: [{ id: "r1", name: "周报群", members: ["main", "early"], createdAt: 1 }], questions: { "early-r1": { id: "q1", roomId: "r1", botId: "early", question: "发给谁？", options: [{ label: "全员" }], askedAt: 2 }, "early-chat": { id: "q0", question: "私聊里的", options: [] } } });
  assert.deepEqual(roomStatus(t, asking, LIVE(), asking.roomsById.r1), { state: "waiting", text: "小满 在问你" });
  assert.deepEqual(roomQuestions(asking, asking.roomsById.r1).map((entry) => [entry.sessionId, entry.question.id]), [["early-r1", "q1"]], "only the group's, by the seat that asked");
  // Work the Main Bot posted waits for you and it told you: the group's cards show in its chat too.
  const main = asking.byId.main;
  const groupApproval = { id: "a1", botId: "early", roomId: "r1", sessionId: "early-r1", tool: "bash" };
  const quiet = pendingCardsOf(asking, LIVE({ work: { approvals: [groupApproval] } }), main);
  assert.deepEqual([quiet.approvals.length, quiet.relayedQuestions.length], [0, 0], "not before it is told");
  const told = pendingCardsOf(asking, LIVE({ work: { approvals: [groupApproval], relayed: { main: ["r1"] } } }), main);
  assert.deepEqual(told.approvals.map((entry) => entry.id), ["a1"]);
  assert.deepEqual(told.relayedQuestions.map((entry) => [entry.sessionId, entry.question.id]), [["early-r1", "q1"]]);
  assert.equal(pendingCardsOf(asking, LIVE({ work: { approvals: [groupApproval], relayed: { main: ["r1"] } } }), asking.byId.early).approvals.length, 0, "only in that Main Bot's chat");
});

test("a group member shows speaking, working, in the background or idle; a group on the task card shows what it is at", () => {
  const work = [{ botId: "a", speaking: true }, { botId: "b" }, { botId: "c", background: true, note: "make release" }, { botId: "d", background: true }];
  assert.deepEqual(memberStateOf(work, "a", "a"), { state: "speaking" });
  assert.deepEqual(memberStateOf(work, "b", "a"), { state: "working" });
  assert.deepEqual(memberStateOf(work, "c", "a"), { state: "background", note: "make release" });
  assert.deepEqual(memberStateOf(work, "d", "a"), { state: "background" });
  assert.deepEqual(memberStateOf(work, "e", "a"), { state: "idle" });
  assert.deepEqual(memberStateOf([...work, { botId: "c" }], "c", "a"), { state: "working" }, "a turn there counts over a job");
  assert.deepEqual(memberStateOf(work, "e", "a", new Set(["e"])), { state: "asking" }, "its question card waits for you");
  assert.equal(DICTS.zh["member.asking"], "在问你");
  assert.deepEqual(groupPartView(t, { roomId: "r1", state: "working" }), { state: "working", text: "在做", dot: "ongoing" });
  assert.deepEqual(groupPartView(t, { roomId: "r1", state: "background", detail: "claude -p 实现周报" }), { state: "background", text: "后台在跑", dot: "ongoing", title: "claude -p 实现周报" });
  assert.deepEqual(groupPartView(t, { roomId: "r1", state: "waiting-user", detail: "bash: git push" }), { state: "waiting-user", text: "等你确认", dot: "waiting", title: "bash: git push" });
  assert.deepEqual(groupPartView(t, { roomId: "r1", state: "idle" }), { state: "idle", text: "停了", dot: "idle" });
  assert.deepEqual(groupPartView(t, { roomId: "r1", state: "something-new" }), { state: "idle", text: "停了", dot: "idle" }, "an unknown state reads as quiet");
  assert.equal(DICTS.en["tasks.state.waiting-user"], "Waits for you");
  assert.equal(DICTS.en["member.background"], "In the background");
});

/** A team stand-in for room tests: a feed bus and scripted room-chat / room-live / send. */
function roomTeam({ pages, live = [] }) {
  const listeners = new Set();
  const calls = [];
  const team = {
    feed: { on(listener) { listeners.add(listener); return () => listeners.delete(listener); } },
    push: (event, data) => { for (const listener of [...listeners]) listener(event, data); },
    calls,
    live,
    actions: {
      roomChat: (roomId, cursor) => { calls.push(["room-chat", roomId, cursor]); return pages.shift()(); },
      roomLive: async (roomId) => { calls.push(["room-live", roomId]); return { roomId, running: team.live }; },
      send: async (id, text) => { calls.push(["send", id, text]); if (text === "失败") throw new BotError("Nothing to send", "bot/invalid"); },
    },
  };
  return team;
}
const noTimer = () => () => {};

test("a group chat loads its transcript, adds pushed items once, and ignores other groups", async () => {
  const first = deferred();
  const team = roomTeam({ pages: [() => first.promise] });
  const chat = createRoomChat({ team, roomId: "r1", every: noTimer });
  chat.start();
  team.push("room", { roomId: "r1", item: { seq: 3, kind: "bot", botId: "b2", text: "早到的", time: 3 } });
  team.push("room", { roomId: "r2", item: { seq: 9, kind: "user", text: "别的群", time: 9 } });
  first.resolve({ roomId: "r1", items: [{ seq: 2, kind: "user", text: "大家好", time: 2 }], cursor: { beforeSeq: 2 } });
  await settle();
  team.push("room", { roomId: "r1", item: { seq: 3, kind: "bot", botId: "b2", text: "早到的", time: 3 } });
  const state = chat.getSnapshot();
  assert.deepEqual(state.items.map((item) => item.text), ["大家好", "早到的"]);
  assert.deepEqual(state.cursor, { beforeSeq: 2 });
  assert.deepEqual(team.calls.filter(([kind]) => kind === "room-live"), [["room-live", "r1"]]);
});

test("a running round shows until its result lands in the transcript", async () => {
  const team = roomTeam({ pages: [async () => ({ roomId: "r1", items: [], cursor: null })] });
  team.live = [{ callId: "c1", speaking: "b3", items: [{ callId: "c1", kind: "bot", botId: "b2", text: "我先说", time: 5 }] }];
  const chat = createRoomChat({ team, roomId: "r1", every: noTimer });
  chat.start();
  await settle();
  assert.equal(chat.getSnapshot().running[0].speaking, "b3");
  // The feed says work changed: the round is read again.
  team.live = [{ callId: "c1", speaking: null, items: [{ callId: "c1", kind: "bot", botId: "b2", text: "我先说", time: 5 }, { callId: "c1", kind: "bot", botId: "b3", text: "我补充", time: 6 }] }];
  team.push("live", {});
  await settle();
  assert.equal(chat.getSnapshot().running[0].items.length, 2);
  // The round ends: its replies arrive as transcript items with the same callId.
  team.live = [];
  team.push("room", { roomId: "r1", item: { seq: 7, callId: "c1", kind: "bot", botId: "b2", text: "我先说", time: 5 } });
  assert.deepEqual(chat.getSnapshot().running, []);
});

test("极简模式: a Bot's group message shows the plain rewrite kept from before, else itself; no placeholder any more", async () => {
  const { plainItems, plainRoomState, withPlain } = client.__test;
  const items = [
    { kind: "user", text: "读 src/a.js", plain: "不该用" },
    { kind: "bot", text: "读了 src/a.js 第 3 行", pk: "k1", plain: "我看了一下代码" },
    { kind: "bot", text: "跑 npm test", pk: "k2", plainPending: true },
    { kind: "bot", text: "好的" },
  ];
  // An older host's pending mark (2026-11-25: 「正在整理…」 is gone) shows the message as written.
  assert.deepEqual(plainItems(items).map((item) => item.text), ["读 src/a.js", "我看了一下代码", "跑 npm test", "好的"]);
  assert.deepEqual(plainItems(items).map((item) => item.tidying === true), [false, false, false, false]);
  // Nothing to change: the same array, so the page does not redraw.
  const same = [{ kind: "bot", text: "好的" }];
  assert.equal(plainItems(same), same);
  const state = { items: same, running: [{ callId: "c1", items }], pending: [] };
  assert.equal(plainRoomState(state).running[0].items[1].text, "我看了一下代码");
  assert.equal(plainRoomState({ items: same, running: [] }).items, same);
  // A rewrite an older host pushes lands on the item with its pk; null means the message stays as written.
  assert.deepEqual(withPlain(items[2], { pk: "k2", text: "我跑了一遍测试" }), { kind: "bot", text: "跑 npm test", pk: "k2", plain: "我跑了一遍测试" });
  assert.deepEqual(withPlain(items[2], { pk: "k2", text: null }), { kind: "bot", text: "跑 npm test", pk: "k2" });
  assert.equal(withPlain(items[1], { pk: "k2", text: "x" }), items[1]);
  assert.equal(DICTS.zh["brief.tidying"], undefined);
});

test("极简模式: the sidebar's last line of a group is the message as written while an older host rewrites it, then the rewrite", async () => {
  const listeners = new Set();
  const team = {
    roster: { getSnapshot: () => ({ ready: true, bots: [], rooms: [{ id: "r1" }, { id: "r2" }], byId: {}, roomsById: {}, prefs: { brief: true } }), subscribe: () => () => {} },
    feed: { on(listener) { listeners.add(listener); return () => listeners.delete(listener); } },
    actions: { chat: async () => ({ items: [] }), roomChat: async () => ({ items: [] }) },
  };
  const push = (event, data) => { for (const listener of [...listeners]) listener(event, data); };
  const tails = createTails({ team, seen: { getSnapshot: () => ({}), subscribe: () => () => {} } });
  const stop = tails.start();
  await settle();
  push("room", { roomId: "r1", item: { kind: "bot", name: "若溪", text: "跑了 npm test，exit 0", pk: "k1", plainPending: true, time: 10 } });
  assert.equal(tails.getSnapshot().r1.last.text, "跑了 npm test，exit 0");
  push("room", { roomId: "r1", plain: { pk: "k1", text: "测试都过了" } });
  assert.equal(tails.getSnapshot().r1.last.text, "测试都过了");
  // 工作过程极简: a line between Bots is not the group's last line.
  push("room", { roomId: "r2", item: { kind: "bot", name: "小巧", text: "我让若溪去查", aud: "user", time: 11 } });
  push("room", { roomId: "r2", item: { kind: "bot", name: "若溪", text: "@小巧 查完了", aud: "bots", row: "g-1", time: 12 } });
  assert.equal(tails.getSnapshot().r2.last.text, "我让若溪去查");
  stop?.();
});

test("a message sent to a group shows at once, goes when it comes back, and stays marked when it fails", async () => {
  const team = roomTeam({ pages: [async () => ({ roomId: "r1", items: [], cursor: null })] });
  const chat = createRoomChat({ team, roomId: "r1", every: noTimer });
  chat.start();
  await settle();
  assert.equal(await chat.send("@阿岚 看一下"), true);
  assert.deepEqual(chat.getSnapshot().pending.map((entry) => entry.text), ["@阿岚 看一下"]);
  team.push("room", { roomId: "r1", item: { seq: 4, kind: "user", text: "@阿岚 看一下", time: 4 } });
  assert.deepEqual(chat.getSnapshot().pending, []);
  assert.equal(await chat.send("失败"), false);
  assert.equal(chat.getSnapshot().pending[0].failed, true);
  assert.deepEqual(team.calls.filter(([kind]) => kind === "send"), [["send", "r1", "@阿岚 看一下"], ["send", "r1", "失败"]]);
});

test("a group chat pages back and, after the feed reconnects, joins the latest page onto what it shows", async () => {
  const team = roomTeam({
    pages: [
      async () => ({ roomId: "r1", items: [{ seq: 10, kind: "user", text: "新", time: 10 }], cursor: { beforeSeq: 10 } }),
      async () => ({ roomId: "r1", items: [{ seq: 5, kind: "user", text: "旧", time: 5 }], cursor: null }),
      async () => ({ roomId: "r1", items: [{ seq: 10, kind: "user", text: "新", time: 10 }, { seq: 11, kind: "bot", botId: "b2", text: "断开时说的", time: 11 }], cursor: { beforeSeq: 10 } }),
    ],
  });
  const chat = createRoomChat({ team, roomId: "r1", every: noTimer });
  chat.start();
  await settle();
  await chat.loadEarlier();
  assert.deepEqual(chat.getSnapshot().items.map((item) => item.text), ["旧", "新"]);
  assert.equal(chat.getSnapshot().cursor, null);
  team.push("hello", {});
  await settle();
  // 读回的最新一页从「新」起，和显示着的接得上：往上读进来的「旧」留着，cursor 不动（2026-12-03 布局跳动审计第 5 项）。
  assert.deepEqual(chat.getSnapshot().items.map((item) => item.text), ["旧", "新", "断开时说的"]);
  assert.equal(chat.getSnapshot().cursor, null);
  assert.deepEqual(team.calls.filter(([kind]) => kind === "room-chat").map(([, , cursor]) => cursor), [undefined, { beforeSeq: 10 }, undefined]);
});

test("a group chat whose latest page does not reach what it shows after a reconnect reads everything again", async () => {
  const team = roomTeam({
    pages: [
      async () => ({ roomId: "r1", items: [{ seq: 10, kind: "user", text: "新", time: 10 }], cursor: { beforeSeq: 10 } }),
      async () => ({ roomId: "r1", items: [{ seq: 5, kind: "user", text: "旧", time: 5 }], cursor: null }),
      async () => ({ roomId: "r1", items: [{ seq: 90, kind: "bot", botId: "b2", text: "断开时说了很多", time: 90 }], cursor: { beforeSeq: 90 } }),
    ],
  });
  const chat = createRoomChat({ team, roomId: "r1", every: noTimer });
  chat.start();
  await settle();
  await chat.loadEarlier();
  team.push("hello", {});
  await settle();
  assert.deepEqual(chat.getSnapshot().items.map((item) => item.text), ["断开时说了很多"]);
  assert.deepEqual(chat.getSnapshot().cursor, { beforeSeq: 90 });
});

//#endregion

//#region create and settings

test("each avatar swatch writes back a color the backend keeps, and reads as the same swatch", () => {
  assert.equal(COLOR_IDS.length, 12);
  COLOR_IDS.forEach((id, index) => assert.equal(colorSlot({ id: "x", color: id }), index, id));
});

test("common refusals read in the interface language; others pass through", () => {
  assert.equal(errorText(t, new Error("A Bot named 写手 already exists")), "已经有叫「写手」的助手了");
  assert.equal(errorText(t, new Error("A group chat needs at least two Bots")), "群聊至少要两个助手");
  assert.equal(errorText(t, new Error("A Main Bot cannot be deleted; remove its Main Bot role first")), "助理不能删除，先取消它的助理身份");
  assert.equal(errorText(t, new Error("The team needs at least one Main Bot")), "团队至少要有一位助理");
  assert.equal(errorText(t, new Error("Something else")), "Something else");
});

//#endregion

test("thinking levels read like the Agent mode model panel", () => {
  assert.equal(levelName(t, { id: "high", name: "High" }), "高");
  assert.equal(levelName(t, { id: "xhigh", name: "xhigh" }), "很高");
  assert.equal(levelName(t, { id: "turbo", name: "Turbo" }), "Turbo");
  const en = (key) => DICTS.en[key];
  assert.equal(levelName(en, { id: "max" }), "Max");
});

//#region memory and team settings

test("memory entries of one layer group by topic, the untitled ones first", () => {
  const entries = [
    { scope: "own", topic: "客户", text: "华东客户周三回访" },
    { scope: "own", topic: null, text: "用户喜欢简洁的周报" },
    { scope: "team", topic: null, text: "团队统一用标准模型" },
    { scope: "own", topic: "客户", text: "大客户要先审批" },
    { scope: "own", topic: "工具", text: "表格用飞书" },
  ];
  assert.deepEqual(memoryGroups(entries, "own").map(([topic, list]) => [topic, list.length]), [["", 1], ["客户", 2], ["工具", 1]].sort((a, b) => a[0] === "" ? -1 : b[0] === "" ? 1 : a[0].localeCompare(b[0])));
  assert.deepEqual(memoryGroups(entries, "team").map(([topic]) => topic), [""]);
  assert.deepEqual(memoryGroups(entries, "group"), []);
});

test("the 'Remembered' line in a chat finds its memory entry in whichever layer holds it", () => {
  const { memoryFocus, memoryKey } = client.mobile;
  const long = "客户".repeat(100);
  const entries = [
    { scope: "own", topic: "客户", text: "华东客户周三回访" },
    { scope: "team", topic: "preference", text: "用户喜欢  简洁的周报" },
    { scope: "own", topic: null, text: long },
  ];
  assert.equal(memoryFocus(entries, { op: "add", text: "华东客户周三回访" }), entries[0]);
  assert.equal(memoryFocus(entries, { op: "replace", text: "用户喜欢 简洁的周报" }), entries[1], "whitespace does not matter");
  assert.equal(memoryFocus(entries, { op: "add", text: long.slice(0, 160) }), entries[2], "the chat keeps only the first 160 characters");
  assert.equal(memoryFocus(entries, { op: "remove", text: "华东客户周三回访" }), null, "a forgotten entry is not there to jump to");
  assert.equal(memoryFocus(entries, { op: "add", text: "没有这条" }), null);
  assert.equal(memoryFocus(entries, null), null);
  assert.equal(memoryKey(entries[0]), "own:客户:华东客户周三回访");
});

test("a scheduled task's timing reads as one line", () => {
  assert.equal(whenText(t, { kind: "daily", time: "09:00:00" }), "每天 09:00");
  assert.equal(whenText(t, { kind: "weekly", time: "17:30:00", weekdays: [1, 5] }), "每周一、五 17:30");
  assert.equal(whenText(t, { kind: "every", everySeconds: 3600 }), "每隔 60 分钟");
  assert.equal(whenText(t, { kind: "cron", expression: "0 9 * * 1" }), "按规则 0 9 * * 1");
  assert.match(whenText(t, { kind: "at", scheduledAt: "2026-11-01T01:00:00.000Z" }), / 一次$/);
});

test("a secret's scope reads as the whole team, some assistants, or nobody", () => {
  assert.equal(scopeText(t, TEAM, "all"), "全队可用");
  assert.equal(scopeText(t, TEAM, ["main", "early", "deleted"]), "只给：小巧、小满");
  assert.equal(scopeText(t, TEAM, []), "谁都不能用");
});

//#endregion

test("the schedule form's timing becomes the backend's `when` and the same preview line as the list", () => {
  const base = { time: "17:30", date: "2026-11-02", weekdays: [5, 1], every: "2", unit: "hours" };
  const weekly = scheduleWhen({ ...base, kind: "weekly" }, "Asia/Shanghai");
  assert.deepEqual(weekly.when, { kind: "weekly", time: "17:30", timeZone: "Asia/Shanghai", weekdays: [1, 5] });
  assert.equal(whenText(t, weekly.preview), "每周一、五 17:30");
  assert.deepEqual(scheduleWhen({ ...base, kind: "daily" }, "UTC").when, { kind: "daily", time: "17:30", timeZone: "UTC" });
  const every = scheduleWhen({ ...base, kind: "every" }, "UTC");
  assert.deepEqual(every.when, { kind: "every", minutes: 120 });
  assert.equal(whenText(t, every.preview), "每隔 120 分钟");
  assert.deepEqual(scheduleWhen({ ...base, kind: "every", every: "15", unit: "minutes" }, "UTC").when, { kind: "every", minutes: 15 });
  const once = scheduleWhen({ ...base, kind: "at" }, "UTC");
  assert.equal(once.when.at, "2026-11-02T17:30");
  assert.equal(once.preview.scheduledAt, new Date("2026-11-02T17:30").toISOString());
});

//#region unread and last lines

test("chat rows mark where new messages start and slot the latest memory change in by time", () => {
  const rows = chatRows([
    { kind: "user", text: "早", time: 1000 },
    { kind: "bot", text: "早上好", time: 2000 },
    { kind: "bot", text: "新的一条", time: 5000 },
    { kind: "bot", text: "又一条", time: 6000 },
  ], [], { unreadAfter: 3000, memory: { at: 5500, op: "add", text: "报价以第二版为准" } });
  const kinds = rows.filter((row) => row.type !== "time").map((row) => row.type === "message" ? row.item.text : row.type);
  assert.deepEqual(kinds, ["早", "早上好", "unread", "新的一条", "memory", "又一条"]);
  assert.equal(rows.find((row) => row.type === "memory").item.text, "报价以第二版为准");
  // Messages between Bots do not start the new part; the next thing said to the user does.
  const relayed = chatRows([
    { kind: "bot", text: "收到", time: 1000 },
    { kind: "event", role: "request", botId: "m1", name: "小巧", time: 4000 },
    { kind: "bot", text: "做完了", time: 5000 },
  ], [], { unreadAfter: 3000 }).filter((row) => row.type !== "time").map((row) => row.type === "message" ? row.item.text : row.type);
  assert.deepEqual(relayed, ["收到", "event", "unread", "做完了"]);
  // Nothing unread when everything is older, and never above the very first item.
  assert.equal(chatRows([{ kind: "bot", text: "a", time: 1 }], [], { unreadAfter: 0 }).some((row) => row.type === "unread"), false);
  // The last message of a run carries `last`, for the time under user messages.
  const run = chatRows([{ kind: "user", text: "1", time: 1 }, { kind: "user", text: "2", time: 2 }]).filter((row) => row.type === "message");
  assert.deepEqual(run.map((row) => row.last), [false, true]);
});

test("messages not yet read in sit after the Bot's live reply, with the time line before them", () => {
  const { splitWaiting } = client.__test;
  const rows = chatRows([
    { kind: "user", text: "做方案", time: 1000 },
    { kind: "bot", text: "好的", time: 2000 },
  ], [{ kind: "user", text: "价格别写", time: 3 * 60 * 60 * 1000, accepted: true }]);
  const [settled, waiting] = splitWaiting(rows);
  assert.deepEqual(settled.filter((row) => row.type === "message").map((row) => row.item.text), ["做方案", "好的"]);
  assert.deepEqual(waiting.map((row) => row.type), ["time", "message"]);
  assert.equal(waiting[1].item.accepted, true);
  assert.deepEqual(splitWaiting(rows.slice(0, 3)), [rows.slice(0, 3), []]);
});

test("a message sent while the Bot was idle stays above its thinking line; one sent while it was busy goes below", () => {
  const { splitWaiting } = client.__test;
  const rows = chatRows([{ kind: "bot", text: "好的", time: 2000 }], [
    { kind: "user", text: "做方案", time: 3000 },
    { kind: "user", text: "价格别写", time: 4000 },
  ]);
  const idle = splitWaiting(rows, () => false);
  assert.deepEqual(idle[0], rows);
  assert.deepEqual(idle[1], []);
  const [settled, waiting] = splitWaiting(rows, (item) => item.time === 4000);
  assert.deepEqual(settled.filter((row) => row.type === "message").map((row) => row.item.text), ["好的", "做方案"]);
  assert.deepEqual(waiting.filter((row) => row.type === "message").map((row) => row.item.text), ["价格别写"]);
});

test("an answer card shows each question with the options picked and what the user typed", () => {
  const { answerRows } = client.__test;
  const questions = [{ id: "q1", question: "客户主要是哪类场景？" }, { id: "q2", question: "还要什么？" }];
  assert.deepEqual(answerRows({ questions, answers: [{ id: "q2", selected: [], custom: "加一页案例" }, { id: "q1", selected: ["光储一体"] }] }), [
    { question: "还要什么？", picks: [], custom: "加一页案例" },
    { question: "客户主要是哪类场景？", picks: ["光储一体"], custom: "" },
  ]);
  // Older shapes: options as an array, or only text.
  assert.deepEqual(answerRows({ questions, answers: [["工商业", "备电"]] }), [{ question: "客户主要是哪类场景？", picks: ["工商业", "备电"], custom: "" }]);
  assert.deepEqual(answerRows({ questions, text: "存量改造" }), [{ question: "客户主要是哪类场景？", picks: [], custom: "存量改造" }]);
  assert.deepEqual(answerRows({ answers: [{ selected: [], custom: "  " }] }), []);
});

test("a message pill opens its own exchange; without one, the last twelve", () => {
  const { exchangeShown } = client.__test;
  const list = Array.from({ length: 20 }, (_, n) => ({ id: `e${n}`, ...(n % 2 ? { replyTo: `e${n - 1}` } : {}) }));
  assert.deepEqual(exchangeShown(list, "e4").map((entry) => entry.id), ["e4", "e5"]);
  assert.deepEqual(exchangeShown(list, null).map((entry) => entry.id), list.slice(-12).map((entry) => entry.id));
  assert.deepEqual(exchangeShown(list, "gone").length, 12);
  assert.deepEqual(exchangeShown(undefined, "e4"), []);
});

test("a 「发消息给」 pill without an exchange id finds its round by time, sender and opening words (user 12-16)", () => {
  const { exchangeShown } = client.__test;
  const at = Date.parse("2026-12-16T12:00:00Z");
  const list = [
    { id: "r1", from: "m", to: "s", time: at - 3600e3, text: "苏木，请你看下设置页" },
    { id: "r1a", from: "s", to: "m", replyTo: "r1", time: at - 3500e3, text: "看完了" },
    { id: "r2", from: "m", to: "s", time: at + 800, text: "苏木，请你用两三句话   说说任务面板" },
    { id: "r2a", from: "s", to: "m", replyTo: "r2", time: at + 40e3, text: "任务面板最该先改……" },
    { id: "r3", from: "m", to: "s", time: at + 5e3, text: "另外一件事" },
  ];
  const near = { from: "m", to: "s", time: at, text: "苏木，请你用两三句话 说说任务面板" };
  assert.deepEqual(exchangeShown(list, null, near).map((entry) => entry.id), ["r2", "r2a"]);
  assert.deepEqual(exchangeShown(list, null, { ...near, time: at + 3 * 3600e3 }).length, 5, "too far off: the latest ones as before");
  assert.deepEqual(exchangeShown(list, "r1", near).map((entry) => entry.id), ["r1", "r1a"], "an exchange id wins");
});

test("a request and the answer to it make one card; the next request starts a new one; the last open card takes the live answer (user 12-16)", () => {
  const { phoneExchangeRows } = client.__test;
  const request = (seq, exchange, name = "小巧") => ({ kind: "event", role: "request", seq, time: seq * 1000, botId: name === "小巧" ? "m" : "x", name, exchange });
  const answer = (seq, text, to = "小巧") => ({ kind: "answerTo", seq, time: seq * 1000, text, to });
  const rows = phoneExchangeRows(chatRows([request(1, "e1"), answer(2, "第一段"), answer(3, "第二段"), request(4, "e2"), answer(5, "又一件"), request(6, "e3"), answer(7, "不是回她的", "映川")]));
  const cards = rows.filter((row) => row.type === "phoneExchange");
  assert.deepEqual(cards.map((row) => row.answer?.items.map((item) => item.text)), [["第一段", "第二段"], ["又一件"], undefined]);
  assert.equal(rows.at(-1).type, "answerTo", "an answer to someone else stays its own row");
  assert.equal(cards[2].open, void 0, "the last row is no open card");
  const open = phoneExchangeRows(chatRows([request(1, "e1"), answer(2, "答了"), request(4, "e2")]));
  assert.equal(open.filter((row) => row.type === "phoneExchange").at(-1).open, true);
});

test("phone private chats group consecutive requests and only show their matching exchange text", () => {
  const { phoneExchangeRows, phoneExchangeDetails } = client.__test;
  // 只隔着「新的一段对话」也合成一条（苏木那页三条原来各一条，用户 12-05）；隔了回复、换了助手就分开
  const request = (seq, exchange, botId = "a") => ({ kind: "event", role: "request", seq, time: seq, botId, exchange });
  const rows = phoneExchangeRows(chatRows([
    request(1, "first"), request(2, null), request(3, "last"),
    { kind: "divider", time: 4 }, request(5, "after"), request(6, "other", "c"),
    { kind: "bot", text: "答复", time: 7 },
    { kind: "divider", time: 8 }, request(9, "tail"),
  ]));
  assert.deepEqual(rows.map((row) => row.type), ["time", "phoneExchange", "phoneExchange", "message", "phoneExchange"]);
  assert.deepEqual(rows.filter((row) => row.events).map((row) => row.events.length), [4, 1, 1]);
  // 复查 12-05：隔着分隔线但不是同一天的不合
  const day = 864e5;
  const apart = phoneExchangeRows(chatRows([request(1, "x"), { kind: "divider", time: 2 }, request(3 * day, "y")]));
  assert.deepEqual(apart.filter((row) => row.events).map((row) => row.events.length), [1, 1]);
  const events = rows[1].events;
  const list = [
    { id: "last", from: "a", to: "b", text: "最后" },
    { id: "first", from: "a", to: "b", text: "最早" },
    { id: "unrelated", from: "a", to: "b", text: "无关" },
  ];
  assert.deepEqual(phoneExchangeDetails(list, events, "a", "b").map(({ text, time }) => [text, time]), [["最早", 1], ["最后", 3]]);
  assert.deepEqual(phoneExchangeDetails(list, events, "b", "a"), []);
  assert.deepEqual(phoneExchangeDetails(list, [events[1]], "a", "b"), []);
});

test("phone task line: first sentence, no markdown, paths shortened to the file name", () => {
  const { phoneTaskLine } = client.__test;
  assert.equal(phoneTaskLine("排队的两件我已经清掉了，你现在只做这一件，别的都不要管：\n\n把蓝底那张猫图抠成透明"), "排队的两件我已经清掉了，你现在只做这一件，别的都不要管");
  assert.equal(phoneTaskLine("分析一个疑点，仓库 /Volumes/Work/qiao（main），只查不改代码。【背景】……"), "分析一个疑点，仓库 qiao（main），只查不改代码");
  assert.equal(phoneTaskLine("## 任务\n**只读**查 `kb` 库"), "任务");
  assert.equal(phoneTaskLine("\n\n- 看一下 [文档](https://x.y/z)\n"), "看一下 文档");
  assert.equal(phoneTaskLine("打开 https://cnb.cool/a/b 看看"), "打开 https://cnb.cool/a/b 看看");
  assert.equal(phoneTaskLine("存成 ~/Library/x/cat.png"), "存成 cat.png");
  assert.equal(phoneTaskLine(""), "");
  // 复查 12-05：单个 _ * ~ 不是记号，留着
  assert.equal(phoneTaskLine("读 my_file_name.txt，算 2*3*4，把 ~ 当作家"), "读 my_file_name.txt，算 2*3*4，把 ~ 当作家");
  assert.equal(phoneTaskLine("**只读** 查 *kb* 和 ~~旧库~~"), "只读 查 kb 和 旧库");
  const { phoneTaskText } = client.__test;
  assert.equal(phoneTaskText("源图（只读）：/Users/me/Library/Application Support/Qiao/生成的图片/2026-11-27/200250-猫-1.png\n存成 /Users/me/x/cat-transparent.png。"), "源图（只读）：`200250-猫-1.png`\n存成 `cat-transparent.png`。");
  assert.equal(phoneTaskText("看 https://cnb.cool/a/b.png 和 /Volumes/Work/qiao 目录"), "看 https://cnb.cool/a/b.png 和 /Volumes/Work/qiao 目录");
  // 复查 12-05：两条路径之间的字不吃掉；代码里的原样留着
  assert.equal(phoneTaskText("命令 cp /tmp/a.txt /tmp/b.txt"), "命令 cp `a.txt` `b.txt`");
  assert.equal(phoneTaskText("先读 /Users/a/report.pdf 和 notes/a.md"), "先读 `report.pdf` 和 notes/a.md");
  assert.equal(phoneTaskText("```\ncat /Users/a/b/c.json\n```\n跑 `ls /tmp/x.log` 后看 /tmp/x.log"), "```\ncat /Users/a/b/c.json\n```\n跑 `ls /tmp/x.log` 后看 `x.log`");
});

test("an export is saved under the name of what it holds and when, not the ASCII fallback", () => {
  const { exportFileName } = client.__test;
  const at = new Date(2026, 10, 1, 9, 5, 7);
  assert.equal(exportFileName("阿岚", at), "阿岚-20261101-090507.zip");
  assert.equal(exportFileName("团队", at), "团队-20261101-090507.zip");
  assert.equal(exportFileName("周报/群: A?", at), "周报_群_ A_-20261101-090507.zip");
  assert.equal(exportFileName("", at), "export-20261101-090507.zip");
});

test("unread counts what came in after the last look; a chat never opened has no count", () => {
  const tails = { b1: { incoming: [1, 5, 9] } };
  assert.equal(unreadOf(tails, { b1: 4 }, "b1"), 2);
  assert.equal(unreadOf(tails, {}, "b1"), 0);
  assert.equal(unreadOf(tails, { b1: 4 }, "b2"), 0);
});

test("seen only moves forward and survives in storage", () => {
  const items = new Map();
  const storage = { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
  const seen = createSeen({ storage });
  seen.mark("b1", 10);
  seen.mark("b1", 5);
  assert.equal(seen.getSnapshot().b1, 10);
  assert.equal(createSeen({ storage }).getSnapshot().b1, 10);
});

test("tails read each assistant and group once, follow the feed, and count old history as seen", async () => {
  const roster = createSource(indexRoster({ ...ROSTER, bots: [{ id: "b1", name: "小巧" }], rooms: [{ id: "r1", name: "周报", members: [] }] }));
  const listeners = new Set();
  const calls = [];
  const team = {
    roster,
    feed: { on(listener) { listeners.add(listener); return () => listeners.delete(listener); } },
    actions: {
      chat: async (id) => { calls.push(["chat", id]); return { items: [{ kind: "user", text: "早", time: 1 }, { kind: "bot", text: "早上好", time: 2 }] }; },
      roomChat: async (id) => { calls.push(["room", id]); return { items: [{ kind: "bot", botId: "b2", name: "阿岚", text: "收到", time: 3 }] }; },
    },
  };
  const items = new Map();
  const seen = createSeen({ storage: { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) } });
  const tails = createTails({ team, seen });
  const stop = tails.start();
  await settle();
  assert.deepEqual(calls, [["chat", "b1"], ["room", "r1"]]);
  assert.deepEqual(tails.getSnapshot().b1.last, { text: "早上好", time: 2, side: "bot", name: null });
  assert.equal(tails.getSnapshot().r1.last.name, "阿岚");
  assert.equal(unreadOf(tails.getSnapshot(), seen.getSnapshot(), "b1"), 0, "history from before counts as seen");
  const later = Date.now() + 60000;
  for (const listener of listeners) listener("message", { botId: "b1", item: { kind: "bot", text: "新消息", time: later } });
  assert.equal(tails.getSnapshot().b1.last.text, "新消息");
  assert.equal(unreadOf(tails.getSnapshot(), seen.getSnapshot(), "b1"), 1);
  // Another Bot's message to this one ("小巧 发来消息") is not for the user: no count.
  for (const listener of listeners) listener("message", { botId: "b1", item: { kind: "event", role: "request", botId: "m1", name: "小巧", time: later + 1000 } });
  assert.equal(unreadOf(tails.getSnapshot(), seen.getSnapshot(), "b1"), 1);
  // ...nor is its answer in the turn that message opened (Bot lab, 2026-11-02: every member's chat showed unread after a round of hand-offs).
  const send = (item) => { for (const listener of listeners) listener("message", { botId: "b1", item }); };
  send({ kind: "bot", text: "排期表做好了，交回给你", time: later + 2000, turn: 4 });
  send({ kind: "bot", text: "补一句：周一不排", time: later + 2500 });
  assert.equal(unreadOf(tails.getSnapshot(), seen.getSnapshot(), "b1"), 1);
  // The user writes to it: what it says next is for the user.
  send({ kind: "user", text: "排期给我看看", time: later + 3000, turn: 5 });
  send({ kind: "bot", text: "在这", time: later + 3500, turn: 5 });
  assert.equal(unreadOf(tails.getSnapshot(), seen.getSnapshot(), "b1"), 2);
  // A turn a reply opens (to work the user gave it) counts too; so does a new turn after an asked one.
  send({ kind: "event", role: "request", time: later + 4000, turn: 6 });
  send({ kind: "bot", text: "答复", time: later + 4500, turn: 6 });
  send({ kind: "bot", text: "定时任务开的一轮", time: later + 5000, turn: 7 });
  assert.equal(unreadOf(tails.getSnapshot(), seen.getSnapshot(), "b1"), 3);
  roster.set(indexRoster({ ...ROSTER, bots: [{ id: "b1", name: "小巧" }], rooms: [{ id: "r1", name: "周报", members: [] }] }));
  await settle();
  assert.equal(calls.length, 2, "a roster change does not read again");
  stop();
});

test("tails read every conversation again after the feed drops and comes back", async () => {
  const roster = createSource(indexRoster({ ...ROSTER, bots: [{ id: "b1", name: "小巧" }], rooms: [{ id: "r1", name: "周报", members: [] }] }));
  const listeners = new Set();
  const emit = (event, data = {}) => { for (const listener of listeners) listener(event, data); };
  const calls = [];
  let said = "早上好";
  const team = {
    roster,
    feed: { on(listener) { listeners.add(listener); return () => listeners.delete(listener); } },
    actions: {
      chat: async (id) => { calls.push(["chat", id]); return { items: [{ kind: "bot", text: said, time: calls.length }] }; },
      roomChat: async (id) => { calls.push(["room", id]); return { items: [] }; },
    },
  };
  const tails = createTails({ team, seen: createSeen({ storage: null }) });
  const stop = tails.start();
  // A remote feed reports connecting, then connected: the first connection is not a reconnect.
  emit("remote", { status: "connecting" });
  emit("remote", { status: "connected" });
  emit("hello");
  await settle();
  assert.equal(calls.length, 2);
  // The phone went to the background; meanwhile someone talked to 小巧 on another device.
  emit("lost");
  said = "在电脑上说的";
  emit("hello");
  await settle();
  assert.deepEqual(calls.slice(2), [["chat", "b1"], ["room", "r1"]]);
  assert.equal(tails.getSnapshot().b1.last.text, "在电脑上说的");
  // Same through the relay: remote offline, then connected again.
  emit("remote", { status: "offline" });
  emit("remote", { status: "connected" });
  await settle();
  assert.equal(calls.length, 6);
  // Pull to refresh reads again too; two at once coalesce.
  tails.reload();
  tails.reload();
  await settle();
  assert.equal(calls.length, 8);
  stop();
});

//#endregion

test("the IM api calls qiao-im over the /api connection and keeps its error codes", async () => {
  const { createImApi } = client.__test;
  const calls = [];
  const replies = [{ ok: true, value: { imBots: [] } }, { ok: true, value: true }, { ok: false, error: { code: "ds-bot-binding-conflict", message: "taken" } }];
  const im = createImApi(() => ({ rpc: { call: async (...args) => { calls.push(args); return replies.shift(); } } }));
  assert.deepEqual(await im.links(), { imBots: [] });
  assert.equal(await im.bind("wx1", "weixin:dm:me", "b1"), true);
  await assert.rejects(im.unbind("wx1", "weixin:dm:me"), (error) => error.code === "ds-bot-binding-conflict");
  assert.deepEqual(calls, [
    ["/api", "dsh-im/dsh-im-ds-bot-links", { method: "links.list", payload: {} }],
    ["/api", "dsh-im/dsh-im-delivery", { method: "ds-bot.bind", payload: { botId: "wx1", conversationKey: "weixin:dm:me", dsBotId: "b1" } }],
    ["/api", "dsh-im/dsh-im-delivery", { method: "ds-bot.unbind", payload: { botId: "wx1", conversationKey: "weixin:dm:me" } }],
  ]);
  await assert.rejects(createImApi(() => undefined).links(), (error) => error.code === "im-unavailable");
  await assert.rejects(createImApi(() => { throw new Error('cannot get property "connection" without inject'); }).links(), (error) => error.code === "im-unavailable");
});

test("deleting an assistant unlinks its IM chats, and a broken IM plugin does not stop the delete", async () => {
  const { unlinkImChats } = client.__test;
  const unbound = [];
  const links = { imBots: [
    { botId: "fs1", conversations: [{ conversationKey: "p2p:ou_a", dsBotId: "b1" }, { conversationKey: "p2p:ou_b", dsBotId: "b2" }] },
    { botId: "wx1", conversations: [{ conversationKey: "p2p:me", dsBotId: "b1" }, { conversationKey: "p2p:you" }] },
  ] };
  await unlinkImChats({ im: { links: async () => links, unbind: async (...args) => void unbound.push(args) } }, "b1");
  assert.deepEqual(unbound, [["fs1", "p2p:ou_a"], ["wx1", "p2p:me"]]);
  // A whole IM bot that belongs to the assistant is let go too.
  unbound.length = 0;
  const whole = { imBots: [{ botId: "fs2", whole: "b1", conversations: [] }, { botId: "fs3", whole: "b2", conversations: [] }] };
  await unlinkImChats({ im: { links: async () => whole, unbind: async (...args) => void unbound.push(args) } }, "b1");
  assert.deepEqual(unbound, [["fs2", client.__test.IM_WHOLE_KEY]]);
  assert.equal(client.__test.IM_WHOLE_KEY, "*");
  const warn = console.warn;
  console.warn = () => {};
  try {
    await unlinkImChats({ im: { links: async () => { throw Object.assign(new Error("x"), { code: "im-unavailable" }); } } }, "b1");
  } finally {
    console.warn = warn;
  }
  assert.equal(client.__test.DICTS.zh["im.wholeStale"].includes("{bot}"), true);
  assert.equal(client.__test.DICTS.en["im.wholeStale"].includes("{bot}"), true);
});

test("an IM chat is named by channel and the end of the address, with the bot when a channel has two", () => {
  const { imChatName, DICTS } = client.__test;
  const t = (key, vars = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => vars[name]);
  const wx = { botId: "wx-bot-111111", channel: "weixin" };
  const chat = { address: "o9cq80abcdef@im.wechat" };
  assert.equal(imChatName(t, [wx], wx, chat), "微信 · 私聊 …abcdef");
  const wx2 = { botId: "wx-bot-222222", channel: "weixin" };
  assert.equal(imChatName(t, [wx, wx2], wx2, { address: "me" }), "微信（…222222） · 私聊 me");
  const odd = { botId: "x", channel: "telegram" };
  assert.equal(imChatName(t, [odd], odd, { address: "me" }), "telegram · 私聊 me");
});

test("an IM bot is named as on the IM page, with its channel, and told apart by its masked app id", () => {
  const { imBotName, DICTS } = client.__test;
  const zh = (key, vars = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => vars[name]);
  const en = (key, vars = {}) => DICTS.en[key].replace(/\{(\w+)\}/g, (_, name) => vars[name]);
  const app = { botId: "fs-bot-111111", channel: "feishu", name: "报销助手", idMasked: "cli_a1b2••••c3d4" };
  const other = { botId: "fs-bot-222222", channel: "feishu", name: "小巧的 Qiao AI 助手" };
  assert.equal(imBotName(zh, [app, other], app), "报销助手（飞书）");
  assert.equal(imBotName(en, [app, other], app), "报销助手 (Feishu)");
  // A channel's own name already says the channel.
  const dt = { botId: "dt1", channel: "dingtalk", name: "钉钉机器人", idMasked: "ding••••9x" };
  assert.equal(imBotName(zh, [dt], dt), "钉钉机器人");
  // No name read: the channel's bot; the same name twice: the masked id, else the end of the id.
  const bare = { botId: "fs-bot-333333", channel: "feishu" };
  assert.equal(imBotName(zh, [bare], bare), "飞书机器人");
  const twin = { ...app, botId: "fs-bot-444444", idMasked: "cli_ffff••••0000" };
  assert.equal(imBotName(zh, [app, twin], twin), "报销助手（飞书） · cli_ffff••••0000");
  const bare2 = { botId: "fs-bot-555555", channel: "feishu" };
  assert.equal(imBotName(zh, [bare, bare2], bare2), "飞书机器人 · …555555");
});

test("an IM group is named by its group name, or the end of its id; only earlier links outside the assistant's whole IM bots are listed", () => {
  const { imChatName, imEntries, DICTS } = client.__test;
  const t = (key, vars = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => vars[name]);
  const fs = { botId: "fs1", channel: "feishu", state: "ready" };
  assert.equal(imChatName(t, [fs], fs, { kind: "group", address: "oc_123456789", title: "报销群" }), "飞书 · 群聊「报销群」");
  assert.equal(imChatName(t, [fs], fs, { kind: "group", address: "oc_123456789" }), "飞书 · 群聊「…456789」");
  const imBots = [
    // b1 owns this whole IM bot: the private chat it recorded is part of that, not listed.
    { ...fs, whole: "b1", conversations: [
      { conversationKey: "p2p:ou_me", address: "ou_me", dsBotId: "b1" },
      { conversationKey: "group:oc_c", address: "oc_c", kind: "group", title: "别人的群", dsBotId: "b2" },
    ] },
    { botId: "dt1", channel: "dingtalk", state: "ready", conversations: [
      { conversationKey: "group:cid", address: "cid", kind: "group", title: "钉钉报销群", dsBotId: "b1" },
      { conversationKey: "p2p:me", address: "me" },
      { conversationKey: "p2p:gone", address: "gone", dsBotId: "b1", stale: true },
    ] },
    { botId: "off", channel: "qq", state: "unavailable", conversations: [{ conversationKey: "c2c:x", address: "x", dsBotId: "b1" }] },
  ];
  assert.deepEqual(imEntries(t, imBots, "b1").map((entry) => `${entry.imBot.botId}/${entry.chat.conversationKey}`), ["dt1/group:cid"]);
  assert.deepEqual(imEntries(t, imBots, "b2").map((entry) => entry.chat.conversationKey), ["group:oc_c"]);
  assert.equal(DICTS.zh["im.wholeTaken"].length > 0 && DICTS.en["im.wholeTaken"].length > 0, true);
  for (const key of Object.keys(DICTS.zh).filter((key) => key.startsWith("im."))) assert.equal(typeof DICTS.en[key], "string", key);
});

test("a message from an IM group shows who wrote it in which group; its notice folds onto the message", () => {
  const { viaText, chatRows, DICTS } = client.__test;
  const zh = (key, vars = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => vars[name]);
  const en = (key, vars = {}) => DICTS.en[key].replace(/\{(\w+)\}/g, (_, name) => vars[name]);
  assert.equal(viaText(zh, { channel: "feishu", title: "报销群", sender: "张三" }), "飞书群「报销群」 · 张三");
  assert.equal(viaText(zh, { channel: "dingtalk", title: null, sender: null }), "钉钉群");
  assert.equal(viaText(en, { channel: "feishu", title: "Expenses", sender: "Ann" }), "Feishu group “Expenses” · Ann");
  const via = { channel: "feishu", title: "报销群", sender: "张三" };
  const rows = chatRows([
    { kind: "user", text: "一张发票", time: 1000, seq: 1 },
    { kind: "via", via, time: 1000, seq: 2 },
    { kind: "bot", text: "录好了", time: 2000, seq: 3 },
  ]);
  const messages = rows.filter((row) => row.type === "message");
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[0].item.via, via);
});

test("assistant templates come in both languages, in labeled parts, and never send for the user", () => {
  const { BOT_TEMPLATES, TOOL_LABELS } = client.__test;
  assert.ok(BOT_TEMPLATES.length >= 4);
  assert.equal(new Set(BOT_TEMPLATES.map((template) => template.id)).size, BOT_TEMPLATES.length);
  for (const template of BOT_TEMPLATES) {
    for (const lang of ["zh", "en"]) {
      const { label, role, instructions } = template[lang];
      assert.ok(label && role && instructions, `${template.id}.${lang}`);
      assert.ok(role.length <= 12, `${template.id}.${lang} role fits the 12-character field`);
      const parts = lang === "zh" ? ["职责：", "什么时候做：", "步骤：", "交付：", "规则："] : ["Job:", "When:", "Steps:", "Deliver:", "Rules:"];
      for (const part of parts) assert.ok(instructions.includes(part), `${template.id}.${lang} has ${part}`);
      const rules = instructions.slice(instructions.indexOf(parts[4]));
      assert.match(rules, lang === "zh" ? /不替我|不转发|只读不改|只起草/ : /never|draft only|read the source data/i, `${template.id}.${lang} rules keep it from acting for the user`);
    }
  }
  assert.equal(TOOL_LABELS.feishu_cli.zh, "飞书");
  assert.equal(TOOL_LABELS.dingtalk_cli.en, "DingTalk");
  assert.equal(client.__test.DICTS.zh["template.label"], "从模板开始");
  assert.ok(client.__test.DICTS.en["approval.titleExternal"].includes("{tool}"));
});

// Bot lab, 2026-11-02: a turn the group's pause notice opened wrote six lines into the
// Main Bot's own chat while the user was away; a turn the user did not open now shows
// its last line, and the ones before fold into one "steps" row.
test("in a Bot's own chat, a turn the user did not open folds its earlier lines into steps", () => {
  const { foldedSteps } = client.__test;
  const items = [
    { kind: "user", text: "做份竞品分析，做完告诉我", time: 1000, turn: 5 },
    { kind: "bot", text: "我先看材料", time: 2000, turn: 5 },
    { kind: "bot", text: "安排好了", time: 3000, turn: 5 },
    // Opened by a notice, no user line: only the last line shows.
    { kind: "bot", text: "两边说的对不上，我自己核对", time: 4000, turn: 6 },
    { kind: "bot", text: "我再精确核对一遍", time: 5000, turn: 6 },
    { kind: "action", text: "@纪衡 你核错了版本", time: 5500, turn: 6 },
    { kind: "bot", text: "文件其实已经改好了，是纪衡核错了版本", time: 6000, turn: 6 },
    // A reply that opens a turn: one line, nothing to fold.
    { kind: "event", role: "reply", time: 7000, turn: 7 },
    { kind: "bot", text: "做完了", time: 8000, turn: 7 },
    // Pushed live, without turn: belongs to the turn before.
    { kind: "bot", text: "补一句", time: 8500 },
  ];
  assert.deepEqual([...foldedSteps(items)].map((item) => item.text), ["两边说的对不上，我自己核对", "我再精确核对一遍", "做完了"]);

  const rows = chatRows(items, [], { fold: true });
  const shown = rows.filter((row) => row.type === "message").map((row) => row.item.text);
  assert.deepEqual(shown, ["做份竞品分析，做完告诉我", "我先看材料", "安排好了", "文件其实已经改好了，是纪衡核错了版本", "补一句"]);
  const steps = rows.filter((row) => row.type === "steps");
  assert.deepEqual(steps.map((row) => row.items.map((item) => item.text)), [["两边说的对不上，我自己核对", "我再精确核对一遍"], ["做完了"]]);
  // The steps row sits before the line it leads to, the action between them stays.
  const at = rows.findIndex((row) => row.type === "steps");
  assert.equal(rows[at + 1].type, "action");

  // The user writing into such a turn makes it theirs: nothing folds.
  const steered = [
    { kind: "bot", text: "我先核对", time: 1000, turn: 3 },
    { kind: "user", text: "快点", time: 1500, turn: 3 },
    { kind: "bot", text: "好", time: 2000, turn: 3 },
  ];
  assert.equal(foldedSteps(steered).size, 0);
  // A new part starts the count over.
  assert.equal(foldedSteps([{ kind: "bot", text: "a", time: 1, turn: 1 }, { kind: "divider", time: 2 }, { kind: "bot", text: "b", time: 3, turn: 1 }]).size, 0);
  // Group chats do not fold: each line there is the group's conversation.
  assert.equal(chatRows(items).filter((row) => row.type === "steps").length, 0);
  assert.equal(client.__test.DICTS.zh["chat.steps"], "过程 · {n} 条");
  assert.equal(client.__test.DICTS.en["chat.steps"], "Steps · {n}");
});

// ── 其他电脑（dsh-qiao-remote，知识库 Bot 设计稿 §20）──────────────────────────────

test("remote call: goes through api/remote bot, unwraps DS-Bot's answer, reports cached reads, throws on refusals", async () => {
  const sent = [];
  const answers = [
    { ok: true, value: { revision: 4 } },
    { ok: true, value: { items: [] }, cached: { at: "2026-11-04T06:20:00.000Z" } },
    { ok: false, error: { code: "remote/offline", message: "offline" } },
  ];
  const api = async (endpoint, payload) => {
    sent.push([endpoint, payload]);
    return answers.shift();
  };
  const cached = [];
  const call = client.createRemoteCall(api, "dev_home", (endpoint, at) => cached.push([endpoint, at]));
  assert.deepEqual(await call("state", { since: 3 }), { revision: 4 });
  assert.deepEqual(await call("chat", { botId: "b1" }), { items: [] });
  await assert.rejects(call("send", { text: "hi" }), (error) => error instanceof BotError && error.code === "remote/offline");
  assert.deepEqual(sent, [
    ["bot", { device: "dev_home", endpoint: "state", payload: { since: 3 } }],
    ["bot", { device: "dev_home", endpoint: "chat", payload: { botId: "b1" } }],
    ["bot", { device: "dev_home", endpoint: "send", payload: { text: "hi" } }],
  ]);
  assert.deepEqual(cached, [["state", null], ["chat", "2026-11-04T06:20:00.000Z"]]);
});

test("remote api: posts { endpoint, payload } to api/remote and throws the plugin's error code", async () => {
  const requests = [];
  const api = client.createRemoteApi(async (url, init) => {
    requests.push([url, JSON.parse(init.body)]);
    return json(requests.length === 1 ? { ok: true, value: { status: "online" } } : { ok: false, error: { code: "remote/no-request", message: "no" } });
  });
  assert.deepEqual(await api("status"), { status: "online" });
  await assert.rejects(api("approve", { device: "d" }), (error) => error.code === "remote/no-request");
  assert.deepEqual(requests, [["api/remote", { endpoint: "status", payload: {} }], ["api/remote", { endpoint: "approve", payload: { device: "d" } }]]);
});

test("a device the list shows online but not linked yet says connecting, then offline once the grace is over", () => {
  const { offlineRoster, REMOTE_OFFLINE, REMOTE_CONNECTING, REMOTE_CONNECT_GRACE_MS, botStatus, roomStatus, readOnlyText, DICTS } = client.__test;
  const value = { ready: true, readOnly: null, bots: [] };
  const listeners = new Set();
  const store = (initial) => {
    let state = initial;
    return { getSnapshot: () => state, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); }, set: (next) => { state = next; for (const fn of [...listeners]) fn(); } };
  };
  const roster = store(value);
  const link = store({ online: null, cachedAt: null });
  let present = true;
  let clock = 1000;
  const timers = [];
  const shown = offlineRoster(roster, link, { get: () => present, subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } }, { now: () => clock, later: (fn, ms) => { timers.push({ fn, ms }); return () => { timers.splice(0); }; } });
  let draws = 0;
  const off = shown.subscribe(() => { draws += 1; });
  // Not known yet: as it is.
  assert.equal(shown.getSnapshot(), value);
  // The first read came from the cache while the link is still coming up.
  link.set({ online: false, cachedAt: "2026-11-20T01:00:00.000Z", downAt: clock });
  assert.equal(shown.getSnapshot().readOnly, REMOTE_CONNECTING);
  assert.equal(shown.getSnapshot(), shown.getSnapshot());
  assert.equal(timers.length, 1, "a timer redraws when the grace ends");
  const t = (key, vars) => (DICTS.zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => vars?.[name] ?? "");
  assert.deepEqual(botStatus(t, shown.getSnapshot(), { work: { bots: {} }, activity: {} }, { id: "b1" }), { state: "offline", text: "正在连接…" });
  assert.equal(roomStatus(t, shown.getSnapshot(), {}, { id: "r1" }).text, "正在连接…");
  assert.match(readOnlyText(t, { remote: { link }, remoteName: "家里", team: { roster: shown } }), /^正在连接「家里」/);
  // Linked: writable again.
  link.set({ online: true, cachedAt: null });
  assert.equal(shown.getSnapshot().readOnly, null);
  // Dropped, and still not back after the grace: offline.
  link.set({ online: false, cachedAt: null, downAt: clock });
  assert.equal(shown.getSnapshot().readOnly, REMOTE_CONNECTING);
  clock += REMOTE_CONNECT_GRACE_MS + 1;
  const before = draws;
  timers.at(-1).fn();
  assert.equal(draws, before + 1);
  assert.equal(shown.getSnapshot().readOnly, REMOTE_OFFLINE);
  assert.deepEqual(botStatus(t, shown.getSnapshot(), { work: { bots: {} }, activity: {} }, { id: "b1" }), { state: "offline", text: "离线" });
  // The list says it is gone: offline at once; back on the list: connecting again.
  link.set({ online: false, cachedAt: null, downAt: clock });
  present = false;
  assert.equal(shown.getSnapshot().readOnly, REMOTE_OFFLINE);
  clock += 60_000;
  present = true;
  assert.equal(shown.getSnapshot().readOnly, REMOTE_CONNECTING);
  off();
  // Without a device list (older callers): offline, as before.
  assert.equal(offlineRoster(roster, link).getSnapshot().readOnly, REMOTE_OFFLINE);
});

test("remote team: its feed is api/remote/feed for that device; offline (cached state or remote offline) makes the roster read-only", async () => {
  const { REMOTE_OFFLINE } = client.__test;
  let onEvent;
  const routes = [];
  const feed = (handler, options) => {
    onEvent = handler;
    routes.push(options.route);
    return () => {};
  };
  let cachedAt = null;
  let readOnly = null;
  const api = async (endpoint, payload) => {
    assert.equal(endpoint, "bot");
    if (payload.endpoint === "state") return { ok: true, value: { revision: cachedAt ? 2 : 1, mainBotId: "b1", mainBotIds: ["b1"], bots: [{ id: "b1", name: "小巧" }], rooms: [], readOnly }, ...(cachedAt ? { cached: { at: cachedAt } } : {}) };
    return { ok: true, value: { items: [] } };
  };
  const team = client.createRemoteTeam(api, "dev_home", { feed });
  const release = team.retain();
  await settle();
  assert.deepEqual(routes, ["api/remote/feed?device=dev_home"]);
  assert.equal(team.roster.getSnapshot().ready, true);
  assert.equal(team.roster.getSnapshot().readOnly, null);
  assert.equal(team.link.getSnapshot().online, true);
  // 同一个快照读两次是同一个对象（useSyncExternalStore 要的）。
  assert.equal(team.roster.getSnapshot(), team.roster.getSnapshot());

  onEvent("remote", { status: "offline", code: "remote/offline" });
  assert.equal(team.link.getSnapshot().online, false);
  assert.equal(team.roster.getSnapshot().readOnly, REMOTE_OFFLINE);
  onEvent("remote", { status: "connected" });
  assert.equal(team.roster.getSnapshot().readOnly, null);

  cachedAt = "2026-11-04T06:20:00.000Z";
  // The cached state was saved while another Qiao held the team: offline still says offline, not "another window" (2026-11-08).
  readOnly = "The Bot team is open in another dsh";
  await team.actions.refresh();
  assert.equal(team.link.getSnapshot().online, false);
  assert.equal(team.link.getSnapshot().cachedAt, cachedAt);
  assert.equal(typeof team.link.getSnapshot().downAt, "number");
  assert.equal(team.roster.getSnapshot().readOnly, REMOTE_OFFLINE);
  // 侧栏的已读和最后一条是这台设备自己的，不和这台电脑的混。
  assert.notEqual(team.seen, undefined);
  assert.equal(typeof team.tails.start, "function");
  release();
});

test("read-only banner names the offline computer and when its content is from", () => {
  const { readOnlyText, REMOTE_OFFLINE } = client.__test;
  const t = (key, params) => `${key}${params ? JSON.stringify(params) : ""}`;
  const local = { team: { roster: { getSnapshot: () => ({ readOnly: "another window" }) } } };
  assert.equal(readOnlyText(t, local), "banner.readOnly");
  const remote = (at) => ({ remote: { link: { getSnapshot: () => ({ online: false, cachedAt: at }) } }, remoteName: "家里", team: { roster: { getSnapshot: () => ({ readOnly: REMOTE_OFFLINE }) } } });
  assert.match(readOnlyText(t, remote("2026-11-04T06:20:00.000Z")), /^remote\.offlineBanner\{"name":"家里","time":".+"\}$/);
  assert.equal(readOnlyText(t, remote(null)), 'remote.offlineBannerNoTime{"name":"家里"}');
});

test("devices: refresh merges status and the list; actions re-read; forget leaves that computer; retain reads api/remote/events until released", async () => {
  const calls = [];
  let paired = false;
  const api = async (endpoint, payload) => {
    calls.push(endpoint);
    if (endpoint === "status") return { status: "online", device: { id: "dev_me", name: "公司" }, allowIncoming: true, trustMode: "confirm", requests: [{ device: "dev_lap", name: "笔记本", code: "123 456" }] };
    if (endpoint === "devices") return { stale: false, devices: [{ id: "dev_home", name: "家里", online: true, trust: paired ? "trusted" : "none" }] };
    if (endpoint === "pair") {
      paired = true;
      return { status: "trusted" };
    }
    return { ok: true, payload };
  };
  let closed = 0;
  const routes = [];
  const feed = (handler, options) => {
    routes.push(options?.route);
    return () => {
      closed += 1;
    };
  };
  let timers = 0;
  const devices = client.createDevices({ api, feed, every: () => {
    timers += 1;
    return () => {
      timers -= 1;
    };
  } });
  const release = devices.retain();
  await settle();
  const state = devices.state.getSnapshot();
  assert.equal(state.ready, true);
  assert.equal(state.device.name, "公司");
  assert.deepEqual(state.requests.map((request) => request.code), ["123 456"]);
  assert.deepEqual(state.devices.map((device) => [device.name, device.trust]), [["家里", "none"]]);
  assert.deepEqual(routes, ["api/remote/events"]);
  assert.equal(timers, 1);

  assert.deepEqual(await devices.pair("dev_home"), { status: "trusted" });
  assert.equal(devices.state.getSnapshot().devices[0].trust, "trusted");
  devices.select("dev_home");
  assert.equal(devices.teamOf("dev_home"), devices.teamOf("dev_home"));
  await devices.forget("dev_home");
  assert.equal(devices.current.getSnapshot(), null);
  await devices.setTrustMode("account");
  assert.ok(calls.includes("set-trust-mode"));

  release();
  assert.equal(closed, 1);
  assert.equal(timers, 0);
});

test("also on (§32.11.1): the same Bot on the user's other computers, by cloud id; working, idle, offline, not connected yet", () => {
  const { alsoOnRows, sameBotThere } = client.__test;
  const bot = { id: "s1", name: "阿岚" };
  // 那台的阿岚改过名也认得出（云端 id 一样）；没有云端 id 的旧版本按名字。
  assert.equal(sameBotThere({ bots: [{ id: "x1", name: "阿岚" }, { id: "x2", name: "岚岚" }], cloudIds: { x1: "g_other", x2: "g_lan" } }, bot, "g_lan").id, "x2");
  assert.equal(sameBotThere({ bots: [{ id: "x1", name: "阿岚" }], cloudIds: { x1: "g_other" } }, bot, "g_lan"), undefined);
  assert.equal(sameBotThere({ bots: [{ id: "x1", name: "阿岚" }] }, bot, "g_lan").id, "x1");
  const devices = [
    { id: "air", name: "MacBook Air", online: true, trust: "trusted" },
    { id: "imac", name: "公司 iMac", online: false, trust: "trusted", lastSeenAt: "2026-11-14T10:40:00.000Z" },
    { id: "home", name: "家里的 iMac", online: true, trust: "none" },
    { id: "gone", name: "旧电脑", online: false, trust: "none" },
    { id: "phone", name: "iPhone", online: true, trust: "trusted", phone: true },
    { id: "empty", name: "测试机", online: true, trust: "trusted" },
  ];
  const teams = {
    air: { value: { bots: [{ id: "a1", name: "阿岚", workDir: "/Users/me/合同" }], cloudIds: { a1: "g_lan" }, work: { bots: { a1: { note: "整理 10 月合同清单" } } }, activity: { a1: "busy" } }, cachedAt: null },
    imac: { value: { bots: [{ id: "i1", name: "阿岚" }], cloudIds: { i1: "g_lan" } }, cachedAt: "2026-11-14T10:40:00.000Z" },
    empty: { value: { bots: [{ id: "e1", name: "老周" }], cloudIds: { e1: "g_zhou" } }, cachedAt: null },
  };
  const rows = alsoOnRows(devices, teams, bot, "g_lan");
  assert.deepEqual(rows.map((row) => [row.device.id, row.kind]), [["air", "online"], ["imac", "offline"], ["home", "unpaired"]]);
  assert.equal(rows[0].bot.workDir, "/Users/me/合同");
  assert.equal(rows[0].work.note, "整理 10 月合同清单");
  // 离线的不带它离线前的工作状态。
  assert.equal(rows[1].work, undefined);
  assert.equal(rows[1].cachedAt, "2026-11-14T10:40:00.000Z");
  // 还没读到团队的已连接电脑先不列。
  assert.deepEqual(alsoOnRows(devices, {}, bot, "g_lan").map((row) => row.device.id), ["home"]);
});

test("devices: peekTeam reads that computer's state once through api/remote bot, with the cached time when offline", async () => {
  const calls = [];
  let cached = null;
  const devices = client.createDevices({
    api: async (endpoint, payload) => {
      calls.push([endpoint, payload]);
      if (endpoint === "bot") return { ok: true, value: { bots: [{ id: "a1", name: "阿岚" }] }, ...(cached ? { cached: { at: cached } } : {}) };
      return { ok: true };
    },
    feed: () => () => {},
    every: () => () => {},
  });
  assert.deepEqual(await devices.peekTeam("air"), { value: { bots: [{ id: "a1", name: "阿岚" }] }, cachedAt: null });
  assert.deepEqual(calls.map(([endpoint, { device, endpoint: inner }]) => [endpoint, device, inner]), [["bot", "air", "state"]]);
  assert.equal(calls[0][1].payload.since, undefined);
  cached = "2026-11-14T10:40:00.000Z";
  assert.equal((await devices.peekTeam("air")).cachedAt, cached);
  const refusing = client.createDevices({ api: async () => ({ ok: false, error: { code: "remote/not-paired", message: "no" } }), feed: () => () => {}, every: () => () => {} });
  await assert.rejects(refusing.peekTeam("air"), (error) => error.code === "remote/not-paired");
});

test("devices: peekTeam asks with the revision it has and merges an unchanged answer; one read per computer at a time (2026-12-07)", async () => {
  const calls = [];
  const gates = [];
  const devices = client.createDevices({
    api: (endpoint, payload) => {
      calls.push(payload.payload);
      const gate = deferred();
      gates.push(gate);
      return gate.promise;
    },
    feed: () => () => {},
    every: () => () => {},
  });
  const first = devices.peekTeam("air");
  const same = devices.peekTeam("air");
  assert.equal(calls.length, 1);
  gates[0].resolve({ ok: true, value: { revision: 3, modelsKey: "m", bots: [{ id: "a1" }], busy: [] } });
  assert.deepEqual(await first, await same);
  const next = devices.peekTeam("air");
  assert.equal(calls[1].since, 3);
  assert.equal(calls[1].models, "m");
  gates[1].resolve({ ok: true, value: { revision: 3, unchanged: true, busy: ["a1"] } });
  assert.deepEqual((await next).value, { revision: 3, modelsKey: "m", bots: [{ id: "a1" }], busy: ["a1"] });
  // A failed read keeps what it had.
  const failing = devices.peekTeam("air");
  gates[2].resolve({ ok: false, error: { code: "remote/timeout", message: "slow" } });
  await assert.rejects(failing);
  devices.peekTeam("air");
  assert.equal(calls[3].since, 3);
});

test("devices: a burst of refreshes (events while connecting) reads at most twice — one in flight plus one trailing; awaiting gets a read started after the call", async () => {
  const gates = [];
  let reads = 0;
  const devices = client.createDevices({
    api: (endpoint) => {
      if (endpoint === "status") return Promise.resolve({ device: { name: "公司" } });
      reads += 1;
      const n = reads;
      return new Promise((resolve) => gates.push(() => resolve({ devices: [{ id: `d${n}`, name: `第 ${n} 次` }] })));
    },
    feed: () => () => {},
    every: () => () => {},
  });
  const first = devices.refresh();
  const burst = [devices.refresh(), devices.refresh(), devices.refresh()];
  await settle();
  assert.equal(reads, 1, "在读时不再发");
  gates.shift()();
  await first;
  await settle();
  assert.equal(reads, 2, "读完补读一遍（只一遍）");
  gates.shift()();
  await Promise.all(burst);
  assert.equal(devices.state.getSnapshot().devices[0].id, "d2", "等到的是调用之后开始的那一遍");
  assert.equal(reads, 2);
  const later = devices.refresh();
  await settle();
  assert.equal(reads, 3, "空闲时照常马上读");
  gates.shift()();
  await later;
});

test("devices: remote events within REMOTE_EVENT_SETTLE_MS refresh once; release cancels a pending one", async () => {
  let reads = 0;
  let handler = null;
  const timers = [];
  const devices = client.createDevices({
    api: async (endpoint) => {
      if (endpoint === "devices") reads += 1;
      return endpoint === "devices" ? { devices: [] } : {};
    },
    feed: (fn) => {
      handler = fn;
      return () => {};
    },
    every: () => () => {},
    later: (fn, ms) => {
      const timer = { fn, ms, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  const release = devices.retain();
  await settle();
  assert.equal(reads, 1);
  handler();
  handler();
  handler();
  assert.equal(timers.length, 1, "一串推送只排一次");
  assert.equal(timers[0].ms, 250);
  timers[0].fn();
  await settle();
  assert.equal(reads, 2);
  handler();
  assert.equal(timers.length, 2, "读过以后再来的推送重新排");
  release();
  assert.equal(timers[1].cancelled, true);
});

test("devices: without dsh-qiao-remote (api/remote fails) the state carries the error and the switch draws nothing", async () => {
  const devices = client.createDevices({ api: async () => {
    throw new BotError("HTTP 404", "bot/http", { status: 404 });
  }, feed: () => () => {}, every: () => () => {} });
  await devices.refresh();
  assert.equal(devices.state.getSnapshot().ready, true);
  assert.equal(devices.state.getSnapshot().error.code, "bot/http");
});

test("device line: asking shows the code, offline the last time online, online whether connected", () => {
  const { deviceLine, remoteErrorText } = client.__test;
  const t = (key, params) => `${key}${params ? JSON.stringify(params) : ""}`;
  assert.equal(deviceLine(t, { trust: "asking", code: "482 913", online: true }), 'remote.asking{"code":"482 913"}');
  assert.equal(deviceLine(t, { trust: "trusted", online: true }), "remote.online");
  assert.equal(deviceLine(t, { trust: "none", online: true }), "remote.online");
  assert.equal(deviceLine(t, { trust: "trusted", online: false, lastSeenAt: null }), "remote.offline");
  assert.match(deviceLine(t, { trust: "trusted", online: false, lastSeenAt: "2026-11-04T06:20:00.000Z" }), /^remote\.lastSeen/);
  assert.equal(remoteErrorText(t, new BotError("x", "remote/not-allowed")), "remote.err.notAllowed");
  assert.equal(remoteErrorText(t, new BotError("plain", "bot/http")), "plain");
});

test("device link: direct or local network next to the green dot, nothing over the relay or when not usable", () => {
  const { deviceLink } = client.__test;
  const t = (key) => ({ "remote.direct": "直连", "remote.directLan": "局域网" })[key] ?? key;
  assert.equal(deviceLink(t, { trust: "trusted", online: true, direct: true }), "直连");
  assert.equal(deviceLink(t, { trust: "trusted", online: true, direct: true, lan: true }), "局域网");
  assert.equal(deviceLink(t, { trust: "trusted", online: true }), "", "relay: dot only");
  assert.equal(deviceLink(t, { trust: "trusted", online: false, direct: true, lan: true }), "", "offline");
  assert.equal(deviceLink(t, { trust: "none", online: true, direct: true }), "", "not paired");
  assert.equal(deviceLink(t, { trust: "asking", online: true, direct: true, lan: true }), "", "pairing");
});

test("remote cards (§20.13): live state carries them, and each shows on the chat of the Bot that asked", () => {
  const { liveOf } = client.__test;
  const cards = [
    { id: "devB:question:q1", kind: "question", for: "a", device: "devB", deviceName: "家里的 iMac", botId: "b", botName: "陆离", question: { id: "q1", question: "哪种格式？", options: [{ label: "PPT" }] } },
    { id: "devB:secret:s1", kind: "secret", for: "c", device: "devB", deviceName: "家里的 iMac", botId: "b", botName: "陆离", request: { id: "s1", name: "MAP_API_KEY", status: "pending" } },
  ];
  const live = liveOf({ remoteCards: cards });
  assert.equal(live.remoteCards.length, 2);
  assert.deepEqual(liveOf({}).remoteCards, []);
  const { pendingCardsOf, indexRoster } = client.__test;
  const roster = indexRoster({ bots: [{ id: "a", name: "小巧" }, { id: "c", name: "阿岚" }], rooms: [], questions: {}, views: {}, secretRequests: {} });
  const full = { ...client.__test.EMPTY_LIVE, ...live, work: { ...client.__test.EMPTY_LIVE?.work, approvals: [] } };
  assert.deepEqual(pendingCardsOf(roster, full, roster.byId.a).remote.map((card) => card.kind), ["question"]);
  assert.deepEqual(pendingCardsOf(roster, full, roster.byId.c).remote.map((card) => card.kind), ["secret"]);
});

test("files a Bot hands over: PDF, HTML, Markdown, text and code preview in Qiao; Office and the rest open in their app", () => {
  const { previewKind } = client.__test;
  assert.equal(previewKind("周报.PDF"), "pdf");
  assert.equal(previewKind("落地页.html"), "html");
  assert.equal(previewKind("说明.md"), "markdown");
  assert.equal(previewKind("logo.svg"), "image");
  for (const name of ["config.yaml", "main.py", "run.log", "a/Dockerfile"]) assert.equal(previewKind(name), "text", name);
  for (const name of ["报价.xlsx", "旧表.XLS", "数据.csv", "导出.tsv"]) assert.equal(previewKind(name), "excel", name);
  for (const name of ["周报.docx", "旧稿.doc", "汇报.pptx", "老版.PPT"]) assert.equal(previewKind(name), "office", name);
  for (const name of ["素材.zip", "片子.mp4", "设计.key", undefined]) assert.equal(previewKind(name), null, String(name));
});

test("dsh's renderers: copy with {name} filled, a spreadsheet's format by its suffix, Office files as a PDF from their computer", () => {
  const { dshT, excelFormatOf, presentedPdfHref } = client.__test;
  const t = dshT({ zh: { failed: "无法显示 PDF：{message}" }, en: { failed: "Cannot display PDF: {message}" } }, true);
  assert.equal(t("failed", { message: "坏了" }), "无法显示 PDF：坏了");
  assert.equal(t("failed"), "无法显示 PDF：{message}");
  assert.equal(t("missing"), "missing");
  assert.equal(dshT({ zh: {}, en: { retry: "Retry" } }, false)("retry"), "Retry");
  assert.deepEqual(["a.xlsx", "b.XLS", "c.csv", "d.tsv", "e"].map(excelFormatOf), ["xlsx", "xls", "csv", "tsv", "xlsx"]);
  assert.equal(presentedPdfHref({ sessionId: "s1", path: "/w/周报.docx" }), "api/bot/presented/pdf?sessionId=s1&path=%2Fw%2F%E5%91%A8%E6%8A%A5.docx");
  assert.equal(presentedPdfHref({ sessionId: "s1", path: "a.pptx", at: 5 }, "dev_b"), "api/remote/file?device=dev_b&route=presented%2Fpdf&sessionId=s1&path=a.pptx&at=5");
});

test("file links (§20.15): this computer's go to api/bot, another computer's through api/remote/file", () => {
  const { botFileHref } = client.__test;
  assert.equal(botFileHref(null, "presented", { sessionId: "s1", path: "交付/周报.pptx" }), "api/bot/presented?sessionId=s1&path=%E4%BA%A4%E4%BB%98%2F%E5%91%A8%E6%8A%A5.pptx");
  assert.equal(botFileHref("dev_b", "file", { sessionId: "s1", id: "f1" }), "api/remote/file?device=dev_b&route=file&sessionId=s1&id=f1");
  assert.equal(botFileHref("dev_b", "export", { team: "1" }), "api/remote/file?device=dev_b&route=export&team=1");
});


test("learning proposals come through the Main Bot; a Bot's own chat shows its own, and the sidebar says one waits", () => {
  const { learningFor, waitingFor } = client.__test;
  const roster = { mainBotIds: ["m1"], bots: [{ id: "m1", name: "小巧", model: "x" }, { id: "b1", name: "阿岚", model: "x" }], questions: {}, views: {}, secretRequests: {} };
  const live = { work: { approvals: [] }, learning: { b1: [{ id: "p1", botId: "b1", kind: "skill", name: "weekly-report", at: 2 }], gone: [{ id: "p9", botId: "gone", at: 1 }] } };
  assert.deepEqual(learningFor(roster, live, roster.bots[0]).map((entry) => entry.id), ["p1"], "the Main Bot brings every Bot's proposal, not one of a Bot that is gone");
  assert.deepEqual(learningFor(roster, live, roster.bots[1]).map((entry) => entry.id), ["p1"]);
  assert.equal(waitingFor(roster, live, roster.bots[0]), "learning");
  assert.equal(waitingFor(roster, { work: { approvals: [] } }, roster.bots[1]), null);
});

test("a quiet skill update (§40) is a status line in its own Bot's chat, not a proposal; memory tidy cards are not shown", () => {
  const { learningFor, waitingFor, skillUpdatesOf, skillDiffText, chatRows } = client.__test;
  const roster = { mainBotIds: ["m1"], bots: [{ id: "m1", name: "小巧", model: "x" }, { id: "b1", name: "阿岚", model: "x" }], questions: {}, views: {}, secretRequests: {} };
  const update = { id: "u1", kind: "skill-update", botId: "b1", name: "release-checks", at: 5000, before: { description: "Check a release.", content: "Run the checks." }, after: { description: "Check any release.", content: "Run the checks.\nTag it." } };
  const live = { work: { approvals: [] }, learning: { b1: [update], m1: [{ id: "memory-1", kind: "memory", botId: "m1", at: 1, changes: [] }] }, skillUpdates: { b1: [update] } };
  assert.deepEqual(learningFor(roster, live, roster.bots[0]), []);
  assert.deepEqual(learningFor(roster, live, roster.bots[1]), []);
  assert.equal(waitingFor(roster, live, roster.bots[0]), null);
  assert.equal(waitingFor(roster, live, roster.bots[1]), null);
  const loaded = { cursor: null, items: [] };
  const extras = skillUpdatesOf(live, roster.bots[1], loaded);
  assert.deepEqual(extras.map((entry) => [entry.kind, entry.time, entry.update.id]), [["skillupdate", 5000, "u1"]]);
  assert.equal(skillUpdatesOf(live, roster.bots[1], loaded), extras, "the same lines keep their array, so the chat rows are not rebuilt");
  assert.deepEqual(skillUpdatesOf(live, roster.bots[0], loaded), [], "only in the Bot's own chat");
  const undone = { ...live, skillUpdates: { b1: [{ ...update, undone: true }] } };
  // A status line only comes from skillUpdates: the same entry under learning (a host before the fix) is neither a card nor a line.
  assert.deepEqual(skillUpdatesOf({ ...live, skillUpdates: {} }, roster.bots[1], loaded), []);
  assert.notEqual(skillUpdatesOf(undone, roster.bots[1], loaded), extras);
  // Older than the earliest loaded line of a longer history: not put at its top.
  assert.deepEqual(skillUpdatesOf(live, roster.bots[1], { cursor: 9, items: [{ kind: "user", time: 9000 }] }), []);
  const rows = chatRows([{ kind: "user", text: "hi", time: 1000 }, { kind: "bot", text: "done", time: 9000 }], [], { extras });
  assert.deepEqual(rows.filter((row) => row.type !== "time").map((row) => row.type), ["message", "skillupdate", "message"]);
  assert.equal(skillDiffText(update.before, update.after), ["− Check a release.", "+ Check any release.", "  ", "  Run the checks.", "+ Tag it."].join("\n"));
});

test("the idle prep shows nothing in a chat (2026-11-28): no line, and here no switch (it needs a platform)", () => {
  const { chatRows, DICTS } = client.__test;
  assert.equal(client.__test.idlePrepOf, undefined);
  assert.equal(client.__test.IdlePrepLine, undefined);
  const rows = chatRows([{ kind: "user", text: "hi", time: 1000 }, { kind: "bot", text: "done", time: 9000 }], [], { extras: [] });
  assert.deepEqual(rows.filter((row) => row.type !== "time").map((row) => row.type), ["message", "message"]);
  for (const lang of ["zh", "en"]) {
    assert.equal(DICTS[lang]["idlePrep.switch"], undefined, `${lang} idlePrep.switch`);
    assert.equal(DICTS[lang]["idlePrep.line"], undefined, `${lang} idlePrep.line`);
  }
});

test("a Bot whose only work is a background command says so, and what runs", () => {
  const { doingText, DICTS } = client.__test;
  const t = (key, values = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
  assert.equal(doingText(t, { background: true, tool: "bash", note: "npm test" }, "working"), "后台在跑：npm test");
  assert.equal(doingText(t, { background: true, tool: "bash" }, "working"), "后台有命令在跑");
});

test("输入预测：聊天里只有用户和助手说的话交给预测，群聊带名字；最后一条话变了才算新的", () => {
  const { suggestTranscript, lastLineKey, DICTS } = client.__test;
  const items = [
    { kind: "user", text: "整理一下周报", time: 1 },
    { kind: "event", text: "小巧 在读文件", time: 2 },
    { kind: "files", files: [], time: 3 },
    { kind: "bot", botId: "b1", text: "整理好了，要拆成三段吗？", time: 4 },
    { kind: "bot", name: "小周", text: "我补了数据", time: 5 },
    { kind: "bot", text: "  ", time: 6 },
  ];
  assert.deepEqual(suggestTranscript(items, (id) => (id === "b1" ? "小巧" : undefined)), [
    { role: "user", text: "整理一下周报" },
    { role: "assistant", name: "小巧", text: "整理好了，要拆成三段吗？" },
    { role: "assistant", name: "小周", text: "我补了数据" },
  ]);
  assert.deepEqual(suggestTranscript([{ kind: "bot", text: "好" }]), [{ role: "assistant", text: "好" }], "私聊里助手的条目不带名字");
  assert.equal(suggestTranscript(Array.from({ length: 30 }, (_, i) => ({ kind: "user", text: `${i}` }))).length, 20);
  assert.equal(lastLineKey(items), "bot:5:5", "空白的那条不算");
  assert.equal(lastLineKey([...items, { kind: "user", text: "好", time: 7 }]), "user:7:1");
  assert.equal(lastLineKey([]), "");
  assert.ok(DICTS.zh["chat.suggestHint"] && DICTS.en["chat.suggestHint"]);
});

test("输入预测：打开聊天以前说的话（之后才读进来的记录）不算新回复，不花积分去猜", () => {
  const { isFreshReply } = client.__test;
  const opened = Date.parse("2026-11-05T10:00:00Z");
  assert.equal(isFreshReply([{ kind: "bot", text: "早", time: "2026-11-05T09:00:00Z" }], opened), false);
  assert.equal(isFreshReply([{ kind: "bot", text: "早", time: "2026-11-05T10:00:05Z" }], opened), true);
  assert.equal(isFreshReply([{ kind: "bot", text: "早", time: opened - 1000 }], opened), true, "差一两秒算同时");
  assert.equal(isFreshReply([{ kind: "bot", text: "早" }], opened), false, "没有时间的不算");
  assert.equal(isFreshReply([], opened), false);
});

test("整理对话时（换段），已送达的消息下面换成轻松的说法；同一条一直是同一句；私聊看助手、群聊看任一成员", () => {
  const t = (key) => key;
  const a = client.__test.wakingText(t, "q1");
  assert.match(a, /^chat\.waking\.[0-4]$/);
  assert.equal(client.__test.wakingText(t, "q1"), a);
  const lines = new Set(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].map((key) => client.__test.wakingText(t, key)));
  assert.ok(lines.size > 1);
  const live = { work: { bots: { b1: { switching: true }, b2: { note: "x" } }, rooms: { r1: [{ botId: "b2" }, { botId: "b3", switching: true }], r2: [{ botId: "b2" }] } } };
  assert.equal(client.__test.switchingIn(live, { id: "b1" }), true);
  assert.equal(client.__test.switchingIn(live, { id: "b2" }), false);
  assert.equal(client.__test.switchingIn(live, { id: "b2" }, { id: "r1" }), true);
  assert.equal(client.__test.switchingIn(live, { id: "b2" }, { id: "r2" }), false);
  assert.equal(client.__test.switchingIn({}, { id: "b1" }), false);
});

test("待发的消息进了记录就拿掉：同样文字、时间不早于发出（留钟差）；一条记录只抵一条", () => {
  const { settledPending } = client.__test;
  const now = 1_000_000;
  const sent = { kind: "user", text: "继续", time: now, accepted: true };
  const again = { kind: "user", text: "继续", time: now + 10, accepted: true };
  const failed = { kind: "user", text: "继续", time: now, failed: true };
  // 记录里的时间比手机早一点（钟差）也算；只有一条记录时只拿掉一条。
  assert.deepEqual(settledPending([sent, again], [item("user", "继续", now - 30_000)]), [again]);
  // 早就有的同样一句（几小时前）不算。
  assert.deepEqual(settledPending([sent], [item("user", "继续", now - 3 * 3600_000)]), [sent]);
  // 发失败的留着（要重发或删掉）；别的种类、别的文字不算。
  assert.deepEqual(settledPending([failed], [item("user", "继续", now)]), [failed]);
  assert.deepEqual(settledPending([sent], [item("bot", "继续", now), item("user", "别的", now)]), [sent]);
});

test("助手整理对话（换到新的一段）时插的话，进了新一段的记录后只显示一条", async () => {
  const now = Date.now();
  const pages = [
    async () => ({ sessionId: "b1-p2", items: [item("user", "早", now - 60_000)], cursor: null, queued: [] }),
    // 新的一段：插话已经写进来了，宿主收件箱里也没有了。
    async () => ({ sessionId: "b1-p3", items: [item("user", "继续", now + 2_000)], cursor: null, queued: [] }),
  ];
  const team = chatTeam(pages);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  await chat.send("继续");
  assert.equal(chat.getSnapshot().pending.length, 1);
  // 那条推送带的是新一段的 sessionId（这边还在旧的一段）：以前被整个略过，待发的那条一直留着。
  team.push("message", { botId: "b1", sessionId: "b1-p3", item: item("user", "继续", now + 2_000) });
  assert.equal(chat.getSnapshot().pending.length, 0);
  // 换段：重读新的一段，记录里一条「继续」，待发列表空。
  team.roster.set(indexRoster({ ...ROSTER, bots: ROSTER.bots.map((bot) => (bot.id === "b1" ? { ...bot, sessionId: "b1-p3", parts: ["b1", "b1-p2"] } : bot)) }));
  await settle();
  const state = chat.getSnapshot();
  assert.equal(state.sessionId, "b1-p3");
  assert.deepEqual(state.items.map((entry) => entry.text), ["继续"]);
  assert.deepEqual(state.pending, []);
  stop();
});

test("没收到推送也一样：换段后重读的记录里有那句插话，待发的拿掉", async () => {
  const now = Date.now();
  const pages = [
    async () => ({ sessionId: "b1-p2", items: [], cursor: null, queued: [] }),
    async () => ({ sessionId: "b1-p3", items: [item("user", "继续", now + 1_000)], cursor: null, queued: [] }),
  ];
  const team = chatTeam(pages);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  await chat.send("继续");
  team.roster.set(indexRoster({ ...ROSTER, bots: ROSTER.bots.map((bot) => (bot.id === "b1" ? { ...bot, sessionId: "b1-p3" } : bot)) }));
  await settle();
  assert.deepEqual(chat.getSnapshot().items.map((entry) => entry.text), ["继续"]);
  assert.deepEqual(chat.getSnapshot().pending, []);
  stop();
});

// 2026-12-03 用户：发消息时出现「新的一段对话」，聊天页整页跳——换段后原来的内容被新一段的第一页（只有分隔行和刚发的那句）整个换掉。
test("换到紧接着的下一段：原来显示的留着，新一段从分隔行起接在后面，往前翻的位置不变", async () => {
  const now = Date.now();
  const reload = deferred();
  const team = chatTeam([
    async () => ({ sessionId: "b1-p2", items: [item("user", "早", now - 60_000), item("bot", "早上好", now - 59_000)], cursor: { part: 0 }, queued: [] }),
    () => reload.promise,
  ]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  const shown = chat.getSnapshot().items;
  await chat.send("继续");
  team.roster.set(indexRoster({ ...ROSTER, bots: ROSTER.bots.map((bot) => (bot.id === "b1" ? { ...bot, sessionId: "b1-p3", parts: ["b1", "b1-p2"] } : bot)) }));
  // 读新一段的路上：原来的照样显示，刚发的还在待发里。
  assert.equal(chat.getSnapshot().items, shown);
  assert.equal(chat.getSnapshot().pending.length, 1);
  reload.resolve({ sessionId: "b1-p3", items: [item("divider", undefined, now - 1_000)], cursor: { part: 1 }, queued: [] });
  await settle();
  let state = chat.getSnapshot();
  assert.equal(state.sessionId, "b1-p3");
  assert.deepEqual(state.items.map((entry) => entry.kind), ["user", "bot", "divider"]);
  assert.equal(state.items[0], shown[0], "the same objects: rows keep their keys");
  assert.deepEqual(state.cursor, { part: 0 }, "paging back goes on where the old part stood");
  assert.equal(state.pending.length, 1);
  // 分隔行在待发那句上面，两条都在最下面。
  const rowsNow = chatRows(state.items, state.pending);
  assert.deepEqual(rowsNow.slice(-2).map((row) => [row.type, row.pending === true]), [["segment", false], ["message", true]]);
  const keysBefore = rowsNow.filter((row) => row.type !== "segment" && !row.pending).map((row) => row.key);
  team.push("message", { botId: "b1", sessionId: "b1-p3", item: item("user", "继续", now + 1_000) });
  state = chat.getSnapshot();
  assert.deepEqual(state.items.map((entry) => entry.kind), ["user", "bot", "divider", "user"]);
  assert.deepEqual(state.pending, []);
  const rowsAfter = chatRows(state.items, state.pending);
  assert.deepEqual(rowsAfter.slice(-2).map((row) => row.type), ["segment", "message"]);
  assert.deepEqual(rowsAfter.filter((row) => row.type !== "segment").slice(0, keysBefore.length).map((row) => row.key), keysBefore, "rows above keep their keys");
  stop();
});

// c9918e78 复查：推送断开期间定时补读先拿到换段后的 roster，接续读在路上时 hello 到了（ready 为 false，onFeed 不重读）。
test("接续读在路上时来了 hello：落地时整页换，不接在断线前的条目后面", async () => {
  const link = deferred();
  const team = chatTeam([
    async () => ({ sessionId: "b1-p2", items: [item("user", "早", 1)], cursor: { part: 0 }, queued: [] }),
    () => link.promise,
    // 落地后因为途中来过 hello 再读一次最新的一页（复查第 11 项）。
    async () => ({ sessionId: "b1-p3", items: [item("divider", undefined, 5), item("bot", "断线时说的", 6)], cursor: { part: 1 }, queued: [] }),
  ]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  team.roster.set(indexRoster({ ...ROSTER, bots: ROSTER.bots.map((bot) => (bot.id === "b1" ? { ...bot, sessionId: "b1-p3", parts: ["b1", "b1-p2"] } : bot)) }));
  team.push("hello", {});
  link.resolve({ sessionId: "b1-p3", items: [item("divider", undefined, 5)], cursor: { part: 1 }, queued: [] });
  await settle();
  const state = chat.getSnapshot();
  assert.deepEqual(state.items.map((entry) => entry.kind), ["divider", "bot"]);
  assert.deepEqual(state.cursor, { part: 1 });
  assert.equal(team.calls.filter(([kind]) => kind === "chat").length, 3);
  stop();
});

test("整页读在路上时又来了 hello：落地后再读一次最新的一页，第二次断线期间的话不丢（私聊、群聊）", async () => {
  const first = deferred();
  const team = chatTeam([
    () => first.promise,
    async () => ({ sessionId: "b1-p2", items: [item("user", "早", 1), item("bot", "早上好", 2), item("bot", "断线时说的", 3)], cursor: null, queued: [] }),
  ]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  team.push("hello", {});
  first.resolve({ sessionId: "b1-p2", items: [item("user", "早", 1), item("bot", "早上好", 2)], cursor: null, queued: [] });
  await settle();
  assert.deepEqual(chat.getSnapshot().items.map((entry) => entry.text), ["早", "早上好", "断线时说的"]);
  stop();

  const room = deferred();
  const roomTeamOf = roomTeam({ pages: [() => room.promise, async () => ({ roomId: "r1", items: [{ seq: 1, kind: "user", text: "早", time: 1 }, { seq: 2, kind: "bot", botId: "b2", text: "断线时说的", time: 2 }], cursor: null })] });
  const group = createRoomChat({ team: roomTeamOf, roomId: "r1", every: noTimer });
  group.start();
  roomTeamOf.push("hello", {});
  room.resolve({ roomId: "r1", items: [{ seq: 1, kind: "user", text: "早", time: 1 }], cursor: null });
  await settle();
  assert.deepEqual(group.getSnapshot().items.map((entry) => entry.text), ["早", "断线时说的"]);
});

test("改消息分叉、新一段已经很长、显示的是存的那份：换段照旧整页换", async () => {
  const { nextPartLink, joinNextPart } = client.__test;
  assert.deepEqual(nextPartLink(["b1"], "b1-p2", ["b1", "b1-p2"], "b1-p3"), { from: "b1-p2", to: "b1-p3" });
  assert.deepEqual(nextPartLink(undefined, "b1", ["b1"], "b1-p2"), { from: "b1", to: "b1-p2" }, "the first part had no earlier ones");
  assert.equal(nextPartLink(["b1", "b1-p2"], "b1-p3", ["b1"], "fork"), null, "a fork drops parts");
  assert.equal(nextPartLink(["b1"], "b1-p2", ["b1", "x", "b1-p2"], "b1-p3"), null);
  assert.equal(nextPartLink(["b1"], "b1-p2", undefined, "b1-p3"), null, "an older host sends no parts");
  const old = { sessionId: "b1-p2", items: [item("user", "早", 1)], cursor: { part: 0 }, saved: false };
  const link = { from: "b1-p2", to: "b1-p3" };
  const page = { sessionId: "b1-p3", items: [item("divider", undefined, 5), item("user", "继续", 6)], cursor: { part: 1 } };
  assert.deepEqual(joinNextPart(old, page, link), { items: [old.items[0], ...page.items], cursor: { part: 0 } });
  assert.equal(joinNextPart(old, { ...page, items: [item("bot", "很长的一段", 6)] }, link), null, "the page does not reach the divider");
  // 宿主把前一段也读进了这一页（qiao/page-fill.js）：只接最后一条分隔行起的那截。
  const filled = { ...page, items: [item("divider", undefined, 0), item("user", "早", 1), ...page.items], cursor: { part: 0 } };
  assert.deepEqual(joinNextPart(old, filled, link), { items: [old.items[0], ...page.items], cursor: { part: 0 } });
  assert.equal(joinNextPart({ ...old, saved: true }, page, link), null);
  assert.equal(joinNextPart({ ...old, sessionId: "other" }, page, link), null);
  assert.equal(joinNextPart(old, page, null), null);

  // 分叉（改了消息）：roster 里的段少了，整页换。
  const team = chatTeam([
    async () => ({ sessionId: "b1-p2", items: [item("user", "早", 1)], cursor: { part: 0 } }),
    async () => ({ sessionId: "fork", items: [item("divider", undefined, 2), item("user", "改过的", 3)], cursor: { part: 0 } }),
  ]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  team.roster.set(indexRoster({ ...ROSTER, bots: ROSTER.bots.map((bot) => (bot.id === "b1" ? { ...bot, sessionId: "fork", parts: ["b1"] } : bot)) }));
  await settle();
  assert.deepEqual(chat.getSnapshot().items.map((entry) => entry.text), [undefined, "改过的"]);
  stop();
});

// 2026-12-03 用户：最上面「加载更早的消息」紧接着分隔行，上面什么都没有、滚不动，只能点按钮。
test("内容不满一屏或停在顶上一屏内就自动读更早的；分隔行上面读不到东西时不写「往上滚动可以继续看」", () => {
  const { readsEarlier, loneSegment } = client.__test;
  const base = { cursor: { part: 0 }, loading: false, failed: false, saved: false };
  // 不满一屏：没有滚动条，scrollTop 是 0。
  assert.equal(readsEarlier({ scrollTop: 0, clientHeight: 600 }, base), true);
  assert.equal(readsEarlier({ scrollTop: 2000, clientHeight: 600 }, base), false, "reading at the bottom of a long chat");
  assert.equal(readsEarlier({ scrollTop: 0, clientHeight: 600 }, { ...base, cursor: null }), false);
  assert.equal(readsEarlier({ scrollTop: 0, clientHeight: 600 }, { ...base, loading: true }), false);
  assert.equal(readsEarlier({ scrollTop: 0, clientHeight: 600 }, { ...base, failed: true }), false, "a failed read waits for the retry link");
  assert.equal(readsEarlier({ scrollTop: 0, clientHeight: 600 }, { ...base, saved: true }), false);
  const rows = chatRows([item("divider", undefined, 1), item("user", "继续", 2)]);
  assert.equal(rows[0].type, "segment");
  assert.equal(loneSegment(rows, true), rows, "more to read above: unchanged");
  const lone = loneSegment(rows, false);
  assert.equal(lone[0].alone, true);
  assert.equal(lone[0].key, rows[0].key);
  assert.equal(lone[1], rows[1]);
  const below = chatRows([item("user", "早", 1), item("divider", undefined, 2), item("user", "晚", 3)]);
  assert.equal(loneSegment(below, false), below, "something above the divider");
  // 最后一行是分隔行（刚换了一段，还没发话）：先不画。
  const trailing = chatRows([item("user", "早", 1), item("divider", undefined, 2)]);
  assert.equal(trailing.at(-1).type, "segment");
  const shown = loneSegment(trailing, true);
  assert.equal(shown.length, trailing.length - 1);
  assert.equal(shown.some((row) => row.type === "segment"), false);
});

// 复查 a39cea59：断线重连的整页重读还没落地就换了段，不能接在断线前的条目后面（断线期间旧段里的话会丢）。
test("hello 后马上换段：整页重读，不接在断线前显示的后面", async () => {
  const hello = deferred();
  const moved = deferred();
  const team = chatTeam([
    async () => ({ sessionId: "b1-p2", items: [item("user", "早", 1)], cursor: { part: 0 }, queued: [] }),
    () => hello.promise,
    () => moved.promise,
  ]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  team.push("hello", {});
  team.roster.set(indexRoster({ ...ROSTER, bots: ROSTER.bots.map((bot) => (bot.id === "b1" ? { ...bot, sessionId: "b1-p3", parts: ["b1", "b1-p2"] } : bot)) }));
  hello.resolve({ sessionId: "b1-p3", items: [item("divider", undefined, 5)], cursor: { part: 1 }, queued: [] });
  moved.resolve({ sessionId: "b1-p3", items: [item("divider", undefined, 5)], cursor: { part: 1 }, queued: [] });
  await settle();
  const state = chat.getSnapshot();
  assert.deepEqual(state.items.map((entry) => entry.kind), ["divider"], "replaced, not joined to what was shown before the drop");
  assert.deepEqual(state.cursor, { part: 1 }, "paging back reads the old part again, with what was said meanwhile");
  stop();
});

test("整页重读落地以后，下一次换段照常接上", async () => {
  const team = chatTeam([
    async () => ({ sessionId: "b1-p2", items: [item("user", "早", 1)], cursor: { part: 0 }, queued: [] }),
    async () => ({ sessionId: "b1-p2", items: [item("user", "早", 1), item("bot", "断线时说的", 2)], cursor: { part: 0 }, queued: [] }),
    async () => ({ sessionId: "b1-p3", items: [item("divider", undefined, 5)], cursor: { part: 1 }, queued: [] }),
  ]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  team.push("hello", {});
  await settle();
  team.roster.set(indexRoster({ ...ROSTER, bots: ROSTER.bots.map((bot) => (bot.id === "b1" ? { ...bot, sessionId: "b1-p3", parts: ["b1", "b1-p2"] } : bot)) }));
  await settle();
  assert.deepEqual(chat.getSnapshot().items.map((entry) => entry.text ?? entry.kind), ["早", "断线时说的", "divider"]);
  assert.deepEqual(chat.getSnapshot().cursor, { part: 0 });
  stop();
});

test("只剩一行分隔行时照画，不落到空列表（私聊会显示欢迎页）", () => {
  const { loneSegment } = client.__test;
  const only = chatRows([item("divider", undefined, 1)]);
  assert.equal(only.length, 1);
  const rows = loneSegment(only, false);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].type, "segment");
  assert.equal(rows[0].alone, true);
  assert.equal(loneSegment(only, true).length, 1);
});

// §27: the Bot's browser worked from a phone or another computer.
test("the remote browser maps taps to the computer's view, paces frames and reads the keyboard box", () => {
  const { rbViewPoint, rbNextDelay, rbKeysOut, remoteBrowserError } = client.__test;
  const frame = { viewWidth: 1000, viewHeight: 800 };
  const rect = { left: 0, top: 100, width: 390, height: 312 };
  assert.deepEqual(rbViewPoint(rect, frame, 195, 256), { x: 500, y: 400, px: 50, py: 50 });
  assert.equal(rbViewPoint(rect, frame, 195, 50), null, "a tap above the picture goes nowhere");
  assert.equal(rbViewPoint(rect, null, 1, 101), null);
  const { RB_LINKS, rbLinkOf } = client.__test;
  const { direct, relay } = RB_LINKS;
  assert.deepEqual([3, 2, 1].map((fast) => rbNextDelay(40, fast, direct)), [0, 120, 250], "direct, right after input: now, then catch up");
  assert.deepEqual([3, 2, 1].map((fast) => rbNextDelay(40, fast, relay)), [0, 400, 800], "relayed: fewer catch-up frames");
  assert.equal(rbNextDelay(40, 0, direct), 100, "direct: up to 10 frames a second");
  assert.equal(rbNextDelay(40, 0, relay), 600, "relayed: saves traffic");
  assert.equal(rbNextDelay(5000, 0, relay), 1500);
  assert.equal(rbNextDelay(600, 0, relay, 2), 1200, "nothing changes: slower");
  assert.equal(rbNextDelay(1000, 0, relay, 6), 3000, "nothing changes for a while: at most every 3 s");
  assert.ok(relay.width < direct.width && relay.quality < direct.quality, "relayed frames are smaller");
  const devices = (direct_) => ({ remote: { device: "pc" }, devices: { state: { getSnapshot: () => ({ devices: [{ id: "pc", ...(direct_ ? { direct: true } : {}) }] }) } } });
  assert.equal(rbLinkOf(devices(true)), direct);
  assert.equal(rbLinkOf(devices(false)), relay);
  assert.equal(rbLinkOf({}), direct, "this computer's own browser");
  assert.deepEqual(rbKeysOut(""), { op: "key", args: { key: "Backspace" } }, "the zero-width sentinel deleted is a backspace");
  assert.deepEqual(rbKeysOut("​验证码"), { op: "text", args: { text: "验证码" } });
  assert.equal(rbKeysOut("​"), null);
  const t = (key, params) => `${key}${params ? JSON.stringify(params) : ""}`;
  assert.equal(remoteBrowserError(t, { name: "阿岚" }, { code: "bot/browser-no-tab", message: "x" }), 'rb.noTab{"name":"阿岚"}');
  assert.equal(remoteBrowserError(t, { name: "阿岚" }, { code: "remote/offline", message: "offline" }), "offline");
});

test("the remote browser asks the computer through api/bot browser-remote", async () => {
  const sent = [];
  const call = async (endpoint, payload) => {
    sent.push([endpoint, payload]);
    return { state: {} };
  };
  const team = createTeam({ call, feed: () => () => {} });
  await team.actions.browserRemote("b1", "s1", "tap", { x: 1, y: 2 });
  assert.deepEqual(sent.at(-1), ["browser-remote", { botId: "b1", sessionId: "s1", op: "tap", x: 1, y: 2 }]);
});

test("the phone's browser picture fits the screen either way up and pinches around the fingers", () => {
  const { rbFitWidth, rbPinch } = client.__test;
  assert.equal(rbFitWidth(390, 600, 16 / 9), 390, "upright: full width");
  assert.equal(Math.round(rbFitWidth(844, 300, 16 / 9)), 533, "sideways: as wide as the height allows");
  assert.equal(rbFitWidth(390, 0, 16 / 9), 390);
  const start = { d0: 100, s0: 1, fx: 100, fy: 50, sl: 0, st: 0 };
  assert.deepEqual(rbPinch(start, 200), { scale: 2, left: 100, top: 50 }, "the point between the fingers stays put");
  assert.equal(rbPinch(start, 50).scale, 1, "not smaller than the fit");
  assert.equal(rbPinch(start, 1000).scale, 4, "at most 4×");
});

test("on a desktop the far computer's browser is a 16:9 bubble under the top-bar globe and never spills off the window", () => {
  const { rbPopoverPlace, RB_POP_HEAD } = client.__test;
  assert.equal(RB_POP_HEAD, 52);
  const globe = { left: 1240, right: 1268, bottom: 44 };
  const fits = (place, view) => place.top + RB_POP_HEAD + place.width * 9 / 16 <= view.height - 12 && place.width <= view.width - 8 - 12 && place.width > 0;
  const wide = { width: 1440, height: 900 };
  const big = rbPopoverPlace(globe, wide, 720);
  assert.deepEqual(big, { top: 54, right: 8, width: 720, arrow: 1440 - 8 - 1254 }, "full size, arrow at the globe");
  assert.ok(fits(big, wide));
  // Dragged wider or narrower (its left edge): the bubble takes that width while the window allows it.
  assert.equal(rbPopoverPlace(globe, wide, 1000).width, 1000, "dragged wider");
  assert.equal(rbPopoverPlace(globe, wide, 400).width, 400, "dragged narrower");
  assert.equal(rbPopoverPlace(globe, wide, 2000).width, Math.floor((900 - 54 - 12 - RB_POP_HEAD) * 16 / 9), "no wider than the window's height allows at 16:9");
  const narrow = { width: 600, height: 900 };
  const slim = rbPopoverPlace({ left: 540, right: 568, bottom: 44 }, narrow, 720);
  assert.equal(slim.width, 580, "narrow window: as wide as it allows");
  assert.ok(fits(slim, narrow));
  const low = { width: 1440, height: 420 };
  const short = rbPopoverPlace(globe, low, 720);
  assert.equal(short.width, 536, "low window: narrowed by the height");
  assert.ok(short.top + RB_POP_HEAD + short.width * 9 / 16 <= 420 - 12);
  const tiny = { width: 420, height: 320 };
  const small = rbPopoverPlace({ left: 380, right: 408, bottom: 44 }, tiny, 720);
  assert.ok(small.width > 0);
  assert.ok(small.top + RB_POP_HEAD + small.width * 9 / 16 <= 320 - 12, "tiny window: smaller rather than off the screen");
  assert.ok(small.width <= 420 - 8 - 12);
  for (const place of [big, slim, short, small, rbPopoverPlace({ left: 0, right: 28, bottom: 44 }, wide, 720), rbPopoverPlace({ left: 1420, right: 1440, bottom: 44 }, wide, 720)]) {
    assert.ok(place.arrow >= 0 && place.arrow <= place.width, `arrow ${place.arrow} inside ${place.width}`);
  }
});

test("the far computer's page lays out at the bubble's picture size, sent once per size and dropped by an older computer", async () => {
  const { rbPageSize, createRbSizer } = client.__test;
  assert.deepEqual(rbPageSize(718.4, 404.6), { w: 718, h: 405 }, "the picture area as measured, rounded");
  assert.deepEqual(rbPageSize(1000, 0), { w: 1000, h: 563 }, "no height yet: 16:9");
  assert.deepEqual(rbPageSize(100, 50), { w: 240, h: 135 }, "not below what the shell takes");
  assert.deepEqual(rbPageSize(9000, 5000), { w: 4000, h: 4000 });
  assert.equal(rbPageSize(0, 400), null, "not drawn yet");
  const sent = [];
  const sizer = createRbSizer(async (size) => {
    sent.push(size);
  });
  assert.equal(await sizer.report({ w: 718, h: 404 }), true);
  assert.equal(sizer.report({ w: 718, h: 404 }), null, "the same size again: not sent");
  assert.equal(await sizer.report({ w: 1000, h: 562 }), true, "dragged: the new size");
  sizer.reset();
  assert.equal(await sizer.report({ w: 1000, h: 562 }), true, "taken again: sent again (the computer put its own size back)");
  assert.deepEqual(sent, [{ w: 718, h: 404 }, { w: 1000, h: 562 }, { w: 1000, h: 562 }]);
  assert.equal(sizer.report(null), null);
  // A computer from before size turns the op down: nothing shown, nothing sent again in this opening.
  let tries = 0;
  const old = createRbSizer(async () => {
    tries += 1;
    throw Object.assign(new Error("Unknown browser op size"), { code: "bot/invalid" });
  });
  assert.equal(await old.report({ w: 718, h: 404 }), false);
  assert.equal(old.unsupported, true);
  old.reset();
  assert.equal(old.report({ w: 1000, h: 562 }), null);
  assert.equal(tries, 1);
  // Other failures stay quiet too, and the next size goes out.
  const flaky = createRbSizer(async (size) => {
    if (size.w === 718) throw Object.assign(new Error("offline"), { code: "bot/refused" });
  });
  assert.equal(await flaky.report({ w: 718, h: 404 }), false);
  assert.equal(flaky.unsupported, false);
  assert.equal(await flaky.report({ w: 800, h: 450 }), true);
});

test("a handoff card low in a group chat opens its bubble above the button instead of off the window", () => {
  const { rbPopoverPlace, RB_POP_HEAD } = client.__test;
  const view = { width: 1440, height: 900 };
  const card = rbPopoverPlace({ left: 700, right: 860, top: 800, bottom: 830 }, view, 720);
  assert.equal(card.flip, true);
  assert.ok(card.width > 0);
  assert.ok(card.top >= 12);
  assert.ok(card.top + RB_POP_HEAD + card.width * 9 / 16 <= 900 - 12);
  assert.ok(card.top + RB_POP_HEAD + card.width * 9 / 16 <= 800, "above the button");
  assert.ok(card.arrow >= 0 && card.arrow <= card.width);
  // 顶栏地球带着 top 也照旧往下放，和没有 top 时一样。
  assert.deepEqual(rbPopoverPlace({ left: 1240, right: 1268, top: 16, bottom: 44 }, view, 720), rbPopoverPlace({ left: 1240, right: 1268, bottom: 44 }, view, 720));
  // 卡片在上半屏、下方放得下：不翻。
  assert.equal(rbPopoverPlace({ left: 700, right: 860, top: 120, bottom: 150 }, view, 720).flip, undefined);
  // 窗口很矮、上下都不宽裕：哪边都不出界。
  const low = { width: 900, height: 420 };
  const mid = rbPopoverPlace({ left: 400, right: 520, top: 200, bottom: 230 }, low, 720);
  assert.ok(mid.top >= 12 && mid.width > 0 && mid.width <= 900 - 20);
  assert.ok(mid.top + RB_POP_HEAD + mid.width * 9 / 16 <= 420 - 12);
});

test("the phone shows the browser globe only while the Bot uses its browser, and a while after", () => {
  const { browserInUse, BROWSER_SHOWN_MS } = client.__test;
  assert.equal(browserInUse("browser_tab_open", 0, 1000), true);
  assert.equal(browserInUse("bash", 0, 1000), false, "never used: hidden");
  assert.equal(browserInUse(null, 1000, 1000 + BROWSER_SHOWN_MS - 1), true, "between two browser steps it stays");
  assert.equal(browserInUse(null, 1000, 1000 + BROWSER_SHOWN_MS), false, "gone a while after");
});

test('"@" in a group also marks the names its members had before a rename, unless another Bot goes by one now', () => {
  const { callNamesOf, boldMentions } = client.__test
  const renamed = { id: 'a', name: '阿巧', formerNames: ['小巧', 'Q'] }
  const other = { id: 'b', name: 'Q' }
  const roster = { byId: { a: renamed, b: other } }
  const names = callNamesOf([renamed], roster)
  assert.deepEqual(names, ['阿巧', '小巧'], 'Q is the other Bot\'s name now')
  assert.equal(boldMentions('@小巧 看一下', names), '**@小巧** 看一下')
})

test("first run: a model comes before the industry question; a wrong key says so and stays", async () => {
  const cells = [];
  let at = 0;
  const { ModelStep, hasModel, DICTS } = loadClient({
    Fragment: "fragment", createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useEffect() {}, useRef: () => ({ current: null }),
    useState: (initial) => { const i = at++; if (!(i in cells)) cells[i] = initial; return [cells[i], (value) => { cells[i] = value; }]; },
  }).__test;
  assert.equal(hasModel({ deepseek: { key: false }, services: [] }), false);
  assert.equal(hasModel({ deepseek: { key: true }, services: [] }), true);
  assert.equal(hasModel({ services: [{ id: "my-a" }] }), true);
  const asked = [], done = [];
  let answer = () => Promise.reject(Object.assign(new Error("no"), { code: "custom/deepseek-key" }));
  const t = (key) => DICTS.zh[key];
  const render = () => { at = 0; return ModelStep({ t, onDone: () => done.push("done"), onOther: () => done.push("other"), onSkip: () => done.push("skip"), ask: (body) => { asked.push(body); return answer(); } }); };
  const walk = (node, out = []) => { if (Array.isArray(node)) node.forEach((one) => walk(one, out)); else if (node && typeof node === "object") { out.push(node); walk(node.children, out); } return out; };
  const buttons = () => walk(render()).filter((node) => node.props.onClick);
  assert.equal(buttons()[0].props.disabled, true, "nothing typed yet");
  walk(render()).find((node) => node.props.type === "password").props.onValueChange(" sk-wrong ");
  buttons()[0].props.onClick();
  await tick();
  assert.deepEqual(asked, [{ op: "deepseek", key: "sk-wrong" }]);
  assert.equal(walk(render()).find((node) => node.props.role === "alert").children[0], DICTS.zh["onb.model.refused"]);
  assert.deepEqual(done, []);
  answer = () => Promise.resolve({});
  buttons()[0].props.onClick();
  await tick();
  assert.deepEqual(done, ["done"]);
  for (const key of Object.keys(DICTS.zh).filter((one) => one.startsWith("onb.model."))) assert.ok(DICTS.en[key], key);
});

test("onboarding by industry: Agent for software, no starter cards while the team is set up, examples, the test switch", () => {
  const { starterCards, onboardingMode, onboardingAsk, setupIndustry, SETUP_EXAMPLES, ONB_INDUSTRIES, nextSlot } = client.__test;
  assert.deepEqual(ONB_INDUSTRIES.map((item) => item.id), ["ecom", "media", "mfg", "sales", "code", "other"]);
  assert.equal(onboardingMode([], "code"), "agent");
  for (const id of ["ecom", "media", "mfg", "edu", "sales", "other"]) {
    assert.equal(onboardingMode([], id), "bot");
    assert.equal(setupIndustry({ uses: [], industry: id }), true);
    for (const text of [...SETUP_EXAMPLES[id].zh, ...SETUP_EXAMPLES[id].en]) assert.ok(nextSlot(text) !== null, text);
  }
  assert.equal(setupIndustry({ uses: [], industry: "code" }), false);
  assert.equal(setupIndustry({ uses: ["doc"] }), false);
  assert.equal(setupIndustry(null), false);
  // Software development gets the coding starter cards.
  assert.match(starterCards({ uses: [], industry: "code", who: null })[0].zh[0], /代码习惯/);
  // QIAO_ONBOARDING_ALWAYS: asked again even after Bot mode was used.
  assert.equal(onboardingAsk({ seen: { b1: 5 }, onboarding: null, onboardingAlways: true }), true);
});

test("onboarding: a tapped setup example is kept once for the ops page, bot then team as SETUP_EXAMPLES lists them", () => {
  const { exampleTapped, SETUP_EXAMPLES, SETUP_EXAMPLE_IDS } = client.__test;
  for (const examples of Object.values(SETUP_EXAMPLES)) {
    assert.equal(examples.zh.length, SETUP_EXAMPLE_IDS.length);
    assert.match(examples.zh[0], /助手/);
    assert.match(examples.zh[1], /团队/);
  }
  const answer = { uses: [], who: null, industry: "ecom", at: 1, teamAt: 2 };
  assert.deepEqual(exampleTapped(answer, 1), { ...answer, examples: ["team"] });
  assert.deepEqual(exampleTapped({ ...answer, examples: ["team"] }, 0), { ...answer, examples: ["team", "bot"] });
  assert.equal(exampleTapped({ ...answer, examples: ["team"] }, 1), undefined, "each example once");
  assert.equal(exampleTapped(null, 0), undefined, "no answer, nothing to keep it in");
  assert.equal(exampleTapped(answer, 2), undefined);
});

test("onboarding: starter cards, default mode, who gets asked, 【】 slots", () => {
  const { starterCards, onboardingMode, onboardingAsk, nextSlot, createOnboarding } = client.__test;
  // One card per thing a Bot can do; each from the first chosen use that has it.
  const doc = starterCards({ uses: ["doc", "sheet"], who: null });
  assert.deepEqual(doc.map((card) => card.cap), ["memory", "schedule", "team"]);
  assert.match(doc[1].zh[0], /周报/);
  // With a team (or team picked first) the team card leads.
  assert.equal(starterCards({ uses: ["doc"], who: "team" })[0].cap, "team");
  assert.equal(starterCards({ uses: ["team", "doc"], who: null })[0].cap, "team");
  // Skipped or unknown: the generic set.
  assert.match(starterCards(null)[0].zh[0], /丢个文件/);
  for (const card of [...starterCards({ uses: ["code"] }), ...starterCards({ uses: ["content"] })]) {
    assert.ok(nextSlot(card.zh[2]) !== null && nextSlot(card.en[2]) !== null, card.zh[0]);
  }
  assert.equal(onboardingMode(["code"]), "agent");
  assert.equal(onboardingMode(["code", "doc"]), "bot");
  assert.equal(onboardingMode([]), "bot");
  assert.equal(onboardingAsk({}), true);
  assert.equal(onboardingAsk({ seen: {} , mode: "agent" }), true);
  assert.equal(onboardingAsk({ seen: { b1: 5 } }), false, "people who already used Bot mode are not asked");
  assert.equal(onboardingAsk({ onboarding: { uses: [], who: null, skipped: true } }), false);
  assert.deepEqual(nextSlot("每天【早上 9 点】看【文件夹】"), [2, 10]);
  assert.deepEqual(nextSlot("每天【早上 9 点】看【文件夹】", 10), [11, 16]);
  assert.deepEqual(nextSlot("每天【早上 9 点】看【文件夹】", 16), [2, 10], "wraps to the first one");
  assert.equal(nextSlot("没有空"), null);
  const saved = [];
  const onboarding = createOnboarding({ prefs: { save: (patch, options) => saved.push([patch, options]) } });
  assert.equal(onboarding.getSnapshot().loaded, false);
  onboarding.adopt({});
  assert.deepEqual(onboarding.getSnapshot(), { loaded: true, value: null, ask: true });
  onboarding.save({ uses: ["doc"], who: null, at: 1 });
  assert.deepEqual(onboarding.getSnapshot(), { loaded: true, value: { uses: ["doc"], who: null, at: 1 }, ask: false });
  assert.deepEqual(saved, [[{ onboarding: { uses: ["doc"], who: null, at: 1 } }, { soon: true }]]);
});

test("can-chat before the first message: the reason, when more opens, and ok for anything else", () => {
  const { creditsState } = client.__test;
  assert.deepEqual(creditsState({ ok: true }), { state: "ok" });
  assert.deepEqual(creditsState({ ok: false, reason: "none", retry_at: null }), { state: "none", retryAt: null });
  const paced = creditsState({ ok: false, reason: "paced", retry_at: "2026-11-11T00:00:00.000Z" });
  assert.equal(paced.state, "paced");
  assert.equal(paced.retryAt.toISOString(), "2026-11-11T00:00:00.000Z");
  assert.equal(creditsState({ ok: false, reason: "odd" }).state, "used_up");
  assert.deepEqual(creditsState(undefined), { state: "ok" });
});

// ── 把同事拉进群（§31）──────────────────────────────────────────────────────

const shareFns = client.__test;

test("共享群：群主这边成员的消息画在左边、写名字；成员这边自己的是「你」，群主的写群主的名字", () => {
  const items = [
    { kind: "user", text: "我自己说", time: 1 },
    { kind: "user", text: "王总说", time: 2, by: { account: "acc_hu", name: "王总" } },
    { kind: "user", text: "老李说", time: 3, by: { account: "acc_li", name: "老李" } },
    { kind: "bot", botId: "b1", name: "阿账", text: "好", time: 4 },
  ];
  const owner = shareFns.humanItems(items, null);
  assert.deepEqual(owner.map((item) => [item.kind, item.name ?? null]), [["user", null], ["bot", "王总"], ["bot", "老李"], ["bot", "阿账"]]);
  assert.equal(owner[1].human, "acc_hu");
  assert.equal(owner[1].botId, undefined);
  const share = { member: { account: "acc_hu", name: "王总" }, owner: { name: "小王" } };
  const member = shareFns.humanItems(items, share);
  assert.deepEqual(member.map((item) => [item.kind, item.name ?? null]), [["bot", "小王"], ["user", null], ["bot", "老李"], ["bot", "阿账"]]);
  // 没有同事说话的群原样返回同一个数组。
  const plain = [{ kind: "user", text: "x" }];
  assert.equal(shareFns.humanItems(plain, null), plain);
});

test("共享群的列表：加入的、等答的、本机某个群开放给了谁", () => {
  const list = [
    { id: "a", side: "member", status: "active", roomId: "r9" },
    { id: "b", side: "member", status: "pending", roomId: "r8" },
    { id: "c", side: "owner", status: "active", roomId: "r1" },
    { id: "d", side: "owner", status: "pending", roomId: "r1" },
    { id: "e", side: "owner", status: "active", roomId: "r2" },
  ];
  assert.deepEqual(shareFns.joinedShares(list).map((s) => s.id), ["a"]);
  assert.deepEqual(shareFns.shareInvites(list).map((s) => s.id), ["b"]);
  assert.deepEqual(shareFns.sharesOfRoom(list, "r1").map((s) => s.id), ["c", "d"]);
  assert.equal(shareFns.shareViewId({ id: "a" }), "share:a");
});

test("群里的真人（§31.3）：群主这边是已加入的同事；成员这边是群主那台带来的、去掉自己；看自己另一台电脑时没有", () => {
  const room = { id: "r1", name: "月度对账", members: ["b1"] };
  const list = [
    { id: "c", side: "owner", status: "active", roomId: "r1", role: "member", member: { account: "acc_hu", name: "王总" } },
    { id: "d", side: "owner", status: "pending", roomId: "r1", role: "viewer", member: { account: "acc_li", name: "李姐" } },
    { id: "e", side: "owner", status: "active", roomId: "r2", role: "member", member: { account: "acc_zhao", name: "老赵" } },
  ];
  assert.deepEqual(shareFns.roomPeople({}, room, list), [{ account: "acc_hu", name: "王总", role: "member" }]);
  assert.deepEqual(shareFns.roomPeople({ remote: { device: "dev_other" } }, room, list), []);
  const share = { id: "s1", roomId: "r1", role: "member", owner: { account: "acc_wang", name: "小王", device: { id: "dev_wang" } }, member: { account: "acc_hu", name: "王总" } };
  const people = [{ account: "acc_wang", name: "小王", role: "owner" }, { account: "acc_hu", name: "王总", role: "member", self: true }, { account: "acc_li", name: "李姐", role: "viewer" }];
  assert.deepEqual(shareFns.roomPeople({ share }, { ...room, people }, []).map((p) => p.name), ["小王", "李姐"]);
  // 群主那台还没升级（没带 people）：至少有群主。
  assert.deepEqual(shareFns.roomPeople({ share }, room, []), [{ account: "acc_wang", name: "小王", role: "owner" }]);
  const t = (key, vars) => `${key}:${JSON.stringify(vars)}`;
  const roster = { byId: { b1: { id: "b1", name: "助理" } } };
  assert.equal(shareFns.roomCountText(t, room, roster, [{}], []), 'room.members:{"n":1}');
  assert.equal(shareFns.roomCountText(t, room, roster, [{}], [{}, {}]), 'room.membersPeople:{"n":1,"m":2}');
  assert.equal(shareFns.roomCountText(t, { ...room, mode: "admin", admin: "b1" }, roster, [{}], [{}]), 'room.adminFirstPeople:{"n":1,"m":1,"name":"助理"}');
});

test("createShares：retain 时读一次，本机插件推 shares 时重读；操作后重读；全部释放后不再听", async () => {
  const calls = [];
  let listener = null;
  let closed = 0;
  let list = [{ id: "s1", side: "member", status: "pending" }];
  const api = async (endpoint, payload) => {
    calls.push([endpoint, payload ?? null]);
    if (endpoint === "shares") return { device: "dev_me", shares: list };
    if (endpoint === "share-members") return { members: [{ id: "m1", name: "王总", self: false }] };
    return {};
  };
  const feed = (onEvent, { route }) => {
    assert.equal(route, "api/remote/events");
    listener = onEvent;
    return () => {
      closed += 1;
    };
  };
  const shares = shareFns.createShares({ api, feed });
  const release = shares.retain();
  await settle();
  assert.equal(shares.state.getSnapshot().ready, true);
  assert.equal(shares.state.getSnapshot().device, "dev_me");
  assert.equal(shares.state.getSnapshot().enabled, true, "a kb without the flag counts as on");
  list = [{ id: "s1", side: "member", status: "active" }];
  listener("shares", {});
  await settle();
  assert.equal(shares.state.getSnapshot().list[0].status, "active");
  listener("message", {});
  await settle();
  const reads = calls.filter(([endpoint]) => endpoint === "shares").length;
  assert.equal(reads, 2, "only shares / presence / status events reread");
  await shares.answer("s1", true);
  assert.deepEqual(calls.at(-2), ["share-answer", { id: "s1", accept: true }]);
  assert.deepEqual(calls.at(-1), ["shares", null]);
  await shares.invite("r1", "月度对账", "m1", "viewer");
  assert.deepEqual(calls.at(-2), ["share-invite", { roomId: "r1", title: "月度对账", member: "m1", role: "viewer" }]);
  assert.deepEqual(await shares.members(), [{ id: "m1", name: "王总", self: false }]);
  release();
  release();
  assert.equal(closed, 1);
});

test("shareEnvOf：主区的 view 把 share:<id> 换成群主那台上的群 id，open 反过来；只看的叠上只读", () => {
  const view = createSource({ id: "share:s1", page: null, back: null });
  const opened = [];
  const roster = createSource({ ready: true, readOnly: null, rooms: [], byId: { bot_xq: { id: "bot_xq", name: "小巧" } } });
  const remote = { roster, tails: {}, seen: {}, device: "dev_wang" };
  const env = { view, open: (id, page) => opened.push([id, page]), devices: { teamOf: (id) => (assert.equal(id, "dev_wang"), remote) } };
  const share = { id: "s1", roomId: "room_1", role: "viewer", owner: { name: "小王", device: { id: "dev_wang", name: "财务电脑" } }, member: { account: "acc_hu" } };
  const shared = shareFns.shareEnvOf(env, share);
  assert.equal(shared.view.getSnapshot().id, "room_1");
  assert.equal(shared.view.getSnapshot(), shared.view.getSnapshot(), "same snapshot object while the view stays");
  shared.open("room_1", "settings");
  shared.open(null);
  // 群里的助手在群主那台上：成员点了不跳（本机没有它，会落到自己的小巧）
  shared.open("bot_xq");
  assert.deepEqual(opened, [["share:s1", "settings"], [null, null]]);
  assert.equal(shared.remoteName, "财务电脑");
  assert.equal(shared.team.roster.getSnapshot().readOnly, shareFns.SHARE_VIEWER);
  assert.equal(shared.share, share);
  const talker = shareFns.shareEnvOf(env, { ...share, role: "member" });
  assert.equal(talker.team.roster.getSnapshot().readOnly, null);
  // readOnlyText 对只看的成员说「只能查看」。
  const t = (key) => key;
  assert.equal(client.__test.readOnlyText(t, shared), "share.viewerBanner");
});

test("api/remote/events 全页共用一条：几处订阅只开一条连接，都收到事件；全退订后关掉；别的地址照旧各开各的", () => {
  const opened = [];
  const feed = (onEvent, { route }) => {
    const entry = { route, onEvent, closed: false };
    opened.push(entry);
    return () => {
      entry.closed = true;
    };
  };
  const shared = shareFns.sharedEventsFeed(feed);
  const a = [];
  const b = [];
  const offA = shared((event) => a.push(event), { route: "api/remote/events" });
  const offB = shared((event) => b.push(event), { route: "api/remote/events" });
  const offTeam = shared(() => {}, { route: "api/remote/feed?device=d1" });
  assert.deepEqual(opened.map((entry) => entry.route), ["api/remote/events", "api/remote/feed?device=d1"]);
  opened[0].onEvent("shares", {});
  assert.deepEqual([a, b], [["shares"], ["shares"]]);
  offA();
  offA();
  assert.equal(opened[0].closed, false);
  offB();
  assert.equal(opened[0].closed, true);
  offTeam();
  assert.equal(opened[1].closed, true);
  // 再订阅时重新开一条。
  shared(() => {}, { route: "api/remote/events" });
  assert.equal(opened.length, 3);
});

test("team names in a Bot's reply: current and unused former names, longest first, not the speaker", () => {
  const { teamNames, nameSpans, dutyOf } = client.__test;
  const roster = { byId: {
    a: { id: "a", name: "小巧" },
    b: { id: "b", name: "若溪", role: "调研", formerNames: ["小满", "阿岚"] },
    c: { id: "c", name: "小满满", role: "周报" },
    d: { id: "d", name: "Leo", role: "Review" },
    e: { id: "e", name: "小满" },
  } };
  const targets = teamNames(roster, "a");
  assert.deepEqual(targets.map((entry) => `${entry.name}:${entry.bot.id}`).sort(), ["Leo:d", "小满:e", "小满满:c", "若溪:b", "阿岚:b"], "the speaker is left out; a former name someone now uses goes to them");
  assert.equal(targets[0].name, "小满满", "longest first");
  const text = "交给若溪，再让小满满和 Leo 看看，Leopard 不算，若溪会回你";
  assert.deepEqual(nameSpans(text, targets).map((span) => `${text.slice(span.start, span.end)}:${span.bot.id}`), ["若溪:b", "小满满:c", "Leo:d", "若溪:b"]);
  assert.equal(dutyOf({ instructions: "职责：查资料、比方案。\n步骤：\n1. 查" }), "查资料、比方案。");
  assert.equal(dutyOf({}), "");
});

test("a mentioned Bot's name color: from its avatar, readable on both themes, the same every time", () => {
  const { mentionColor, mentionSource, mentionTone, contrastRatio, oklchOf, MENTION_THEMES } = client.__test;
  const grounds = (theme) => MENTION_THEMES[theme].grounds;
  for (let hue = 0; hue < 360; hue += 5) {
    for (const chroma of [0.02, 0.1, 0.3]) {
      for (const theme of ["light", "dark"]) {
        const hex = mentionTone(hue, chroma, theme);
        for (const ground of grounds(theme)) assert.ok(contrastRatio(hex, ground) >= 4.5, `${theme} hue ${hue} chroma ${chroma}: ${hex} on ${ground} = ${contrastRatio(hex, ground).toFixed(2)}`);
      }
    }
  }
  // 色相留着：绿底的头像名字还是绿的。
  const green = { id: "g", avatar: { pfp: "bg=solid&bgColor=mint&outfitColor=white&hairColor=ink" } };
  assert.equal(mentionSource(green), "#c3e6d2");
  const hueOf = (hex) => oklchOf(hex).h;
  const near = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b)) < 12;
  assert.ok(near(hueOf(mentionColor(green).light), hueOf("#c3e6d2")) && near(hueOf(mentionColor(green).dark), hueOf("#c3e6d2")));
  // 奶油底就看衣服，衣服也是白的看头发。
  assert.equal(mentionSource({ id: "c", avatar: { pfp: "bg=solid&bgColor=cream&outfitColor=red&hairColor=ink" } }), "#d9504a");
  assert.equal(mentionSource({ id: "c", avatar: { pfp: "bg=solid&bgColor=cream&outfitColor=white&hairColor=sky" } }), "#7db6ea");
  // 首字头像用它的头像色；上传的照片没选过颜色、灰色头像就按 id 定一个，同一个 id 每次一样，不同 id 会分开。
  assert.equal(mentionSource({ id: "x", color: "violet" }), "#9d76f5");
  assert.equal(mentionSource({ id: "x", color: "gray" }), null);
  assert.equal(mentionSource({ id: "x", avatar: { image: "data:image/png;base64,AA" } }), null);
  const photo = (id) => ({ id, avatar: { image: "data:image/png;base64,AA" } });
  assert.deepEqual(mentionColor(photo("p1")), mentionColor(photo("p1")));
  assert.equal(mentionColor(photo("p1")), mentionColor(photo("p1")), "memoized");
  const many = new Set(["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"].map((id) => mentionColor(photo(id)).light));
  assert.ok(many.size >= 4, "photos spread over the palette");
  for (const id of ["p1", "p2", "p3"]) {
    const color = mentionColor(photo(id));
    assert.match(color.light, /^#[0-9a-f]{6}$/);
    assert.notEqual(color.light, color.dark);
  }
});

/** markTeamNames 用到的那一点 DOM：文字节点拆开、换成元素，TreeWalker 只走文字。 */
function fakeDom() {
  class Node {
    constructor() { this.parentNode = null; this.childNodes = []; }
    get parentElement() { return this.parentNode; }
    appendChild(child) { child.parentNode?.childNodes.splice(child.parentNode.childNodes.indexOf(child), 1); child.parentNode = this; this.childNodes.push(child); return child; }
    replaceWith(other) { const list = this.parentNode.childNodes; const at = list.indexOf(this); other.parentNode?.childNodes.splice(other.parentNode.childNodes.indexOf(other), 1); list[at] = other; other.parentNode = this.parentNode; this.parentNode = null; }
  }
  class Text extends Node {
    constructor(value) { super(); this.nodeValue = value; }
    get textContent() { return this.nodeValue; }
    splitText(at) { const rest = new Text(this.nodeValue.slice(at)); this.nodeValue = this.nodeValue.slice(0, at); const list = this.parentNode.childNodes; list.splice(list.indexOf(this) + 1, 0, rest); rest.parentNode = this.parentNode; return rest; }
  }
  class Element extends Node {
    constructor(tag) { super(); this.tagName = tag.toUpperCase(); this.className = ""; this.dataset = {}; this.attrs = {}; this.props = {}; this.style = { setProperty: (name, value) => { this.props[name] = value; } }; }
    setAttribute(name, value) { this.attrs[name] = value; }
    set textContent(value) { this.childNodes = [new Text(value)]; this.childNodes[0].parentNode = this; }
    get textContent() { return this.childNodes.map((child) => child.textContent).join(""); }
    set innerHTML(value) { this.html = value; }
    matches(selector) { return selector.split(",").map((part) => part.trim()).some((part) => part.startsWith(".") ? this.className.split(" ").includes(part.slice(1)) : this.tagName === part.toUpperCase()); }
    closest(selector) { for (let el = this; el; el = el.parentNode) if (el.matches?.(selector)) return el; return null; }
    querySelectorAll(selector) { const out = []; const walk = (el) => { for (const child of el.childNodes) if (child instanceof Element) { if (child.matches(selector)) out.push(child); walk(child); } }; walk(this); return out; }
  }
  const document = {
    createElement: (tag) => new Element(tag),
    createTreeWalker(root, _show, { acceptNode }) {
      const texts = [];
      const walk = (el) => { for (const child of el.childNodes) if (child instanceof Text) { if (acceptNode(child) === 1) texts.push(child); } else walk(child); };
      walk(root);
      let at = 0;
      return { nextNode: () => texts[at++] ?? null };
    },
  };
  const el = (tag, ...children) => { const node = new Element(tag); for (const child of children) node.appendChild(typeof child === "string" ? new Text(child) : child); return node; };
  return { document, el };
}

test("every mention in a reply gets the Bot's avatar and color; only the first one carries the role tag", () => {
  const { markTeamNames, mentionColor } = client.__test;
  const { document, el } = fakeDom();
  const saved = { document: globalThis.document, NodeFilter: globalThis.NodeFilter };
  globalThis.document = document;
  globalThis.NodeFilter = { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 };
  try {
    const man = { id: "m", name: "小满", role: "开发", avatar: { pfp: "bg=solid&bgColor=lilac" } };
    const lu = { id: "l", name: "陆离", role: "复核", avatar: { image: "data:image/png;base64,AA" } };
    const lan = { id: "n", name: "阿岚", role: "发版", color: "green" };
    const targets = [man, lu, lan].map((bot) => ({ name: bot.name, bot }));
    const root = el("div", el("ol", el("li", "小满先修好"), el("li", "陆离只审这次")), el("p", "然后阿岚打包，小满和陆离等着；", el("code", "小满"), el("a", "陆离")));
    markTeamNames(root, targets, (bot) => bot.role);
    const marks = root.querySelectorAll(".qbt-name");
    assert.deepEqual(marks.map((mark) => mark.dataset.qbtBot), ["m", "l", "n", "m", "l"], "code and links left alone");
    for (const mark of marks) {
      const bot = { m: man, l: lu, n: lan }[mark.dataset.qbtBot];
      assert.equal(mark.props["--qbt-who-light"], mentionColor(bot).light);
      assert.equal(mark.props["--qbt-who-dark"], mentionColor(bot).dark);
      const av = mark.childNodes[0];
      assert.equal(av.className, "qbt-av qbt-name-av");
      assert.equal(av.props["--qbt-av-size"], "16px");
      assert.equal(mark.childNodes[1].nodeValue, bot.name);
    }
    assert.match(marks[0].childNodes[0].childNodes[0].html, /^<svg/, "a still pfp face");
    assert.equal(marks[1].childNodes[0].childNodes[0].tagName, "IMG");
    assert.equal(marks[2].childNodes[0].textContent, "岚");
    const tags = marks.map((mark) => mark.querySelectorAll(".qbt-tag").map((tag) => tag.textContent).join());
    assert.deepEqual(tags, ["开发", "复核", "发版", "", ""]);
  } finally {
    globalThis.document = saved.document;
    globalThis.NodeFilter = saved.NodeFilter;
  }
});

test("names in a reply are only the members the turn dealt with", () => {
  const { turnBots, teamNames } = client.__test;
  const rows = [
    { type: "message", side: "user", key: "u1", item: { kind: "user", text: "帮我做周报" } },
    { type: "action", key: "a1", item: { kind: "action", action: "message", botId: "b", name: "若溪" } },
    { type: "steps", key: "s1", items: [{ kind: "action", action: "addMembers", names: ["小满"] }] },
    { type: "message", side: "bot", key: "r1", item: { kind: "bot", text: "交给若溪和小满了" } },
    { type: "event", key: "e1", item: { kind: "event", role: "reply", botId: "c" } },
    { type: "message", side: "bot", key: "r2", item: { kind: "bot", text: "陆离回复了" } },
    { type: "message", side: "user", key: "u2", item: { kind: "user", text: "好" } },
    { type: "message", side: "bot", key: "r3", item: { kind: "bot", text: "周报做好了" } },
  ];
  const scopes = turnBots(rows);
  assert.deepEqual(scopes.get("r1"), { ids: ["b", "c"], names: ["若溪", "小满"] }, "the whole turn, also what came after the reply");
  assert.equal(scopes.get("r2"), scopes.get("r1"));
  assert.deepEqual(scopes.get("r3"), { ids: [], names: [] });
  const roster = { byId: { b: { id: "b", name: "若溪" }, m: { id: "m", name: "小满", formerNames: [] }, w: { id: "w", name: "周报" } } };
  assert.deepEqual(teamNames(roster, "a", scopes.get("r1")).map((entry) => entry.bot.id).sort(), ["b", "m"], "a Bot named 周报 the turn never dealt with is not looked for");
  assert.deepEqual(teamNames(roster, "a", scopes.get("r3")), []);
});

test("a remote group shows the saved first page while the fresh one is on its way, and drops it if the read fails", async () => {
  const fresh = deferred();
  const team = roomTeam({ pages: [() => fresh.promise] });
  team.actions.roomChatCached = async (roomId) => (roomId === "r1" ? { roomId, items: [{ seq: 1, kind: "user", text: "存的", time: 1 }], cursor: { beforeSeq: 1 } } : null);
  const chat = createRoomChat({ team, roomId: "r1", every: noTimer });
  chat.start();
  await settle();
  let state = chat.getSnapshot();
  assert.equal(state.loading, true);
  assert.equal(state.saved, true);
  assert.deepEqual(state.items.map((item) => item.text), ["存的"]);
  assert.equal(state.cursor, null, "no earlier pages from the saved copy");
  fresh.resolve({ roomId: "r1", items: [{ seq: 1, kind: "user", text: "存的", time: 1 }, { seq: 2, kind: "bot", botId: "b2", text: "新的", time: 2 }], cursor: { beforeSeq: 1 } });
  await settle();
  state = chat.getSnapshot();
  assert.equal(state.saved, false);
  assert.deepEqual(state.items.map((item) => item.text), ["存的", "新的"]);
  assert.deepEqual(state.cursor, { beforeSeq: 1 });

  const order = deferred();
  const broken = roomTeam({ pages: [async () => { await order.promise; throw new BotError("gone", "remote/failed"); }] });
  broken.actions.roomChatCached = async () => ({ roomId: "r1", items: [{ seq: 1, kind: "user", text: "存的", time: 1 }], cursor: null });
  const failing = createRoomChat({ team: broken, roomId: "r1", every: noTimer });
  failing.start();
  await settle();
  assert.equal(failing.getSnapshot().saved, true);
  order.resolve();
  await settle();
  state = failing.getSnapshot();
  assert.equal(state.failed, true);
  assert.equal(state.saved, false);
  assert.deepEqual(state.items, []);
});

test("sidebar previews wait while a chat being opened reads its first page", async () => {
  const roster = createSource(indexRoster({ ...ROSTER, bots: [{ id: "b1", name: "小巧" }], rooms: [{ id: "r1", name: "周报", members: [] }, { id: "r2", name: "大群", members: [] }] }));
  const calls = [];
  const opening = deferred();
  const team = roomTeam({ pages: [() => opening.promise] });
  team.roster = roster;
  team.actions.chat = async (id) => { calls.push(["chat", id]); return { items: [] }; };
  const roomChat = team.actions.roomChat;
  team.actions.roomChat = (id, cursor) => {
    if (id === "r2") { calls.push(["open", id]); return roomChat(id, cursor); }
    calls.push(["room", id]);
    return Promise.resolve({ items: [] });
  };
  // The user opens 大群 before the previews start.
  const chat = createRoomChat({ team, roomId: "r2", every: noTimer });
  chat.start();
  const tails = createTails({ team, seen: createSeen({ storage: null }) });
  const stop = tails.start();
  await settle();
  assert.deepEqual(calls, [["open", "r2"]], "previews hold back while the group loads");
  opening.resolve({ roomId: "r2", items: [], cursor: null });
  await settle();
  assert.deepEqual(calls.slice(0, 3), [["open", "r2"], ["chat", "b1"], ["room", "r1"]]);
  stop();
});

test("tails: one read for every chat and group; one that did not come back is read on its own; an old backend falls back to page reads", async () => {
  const roster = createSource(indexRoster({ ...ROSTER, bots: [{ id: "b1", name: "小巧" }, { id: "b2", name: "阿岚" }], rooms: [{ id: "r1", name: "周报", members: [] }] }));
  const calls = [];
  const team = {
    roster,
    feed: { on() { return () => {}; } },
    actions: {
      tails: async (ids) => { calls.push(["tails", ids]); return { b1: [{ kind: "bot", text: "早上好", time: 2 }], r1: [{ kind: "bot", botId: "b2", name: "阿岚", text: "收到", time: 3 }] }; },
      chat: async (id) => { calls.push(["chat", id]); return { items: [{ kind: "bot", text: "单独读的", time: 4 }] }; },
      roomChat: async (id) => { calls.push(["room", id]); return { items: [] }; },
    },
  };
  const tails = createTails({ team, seen: createSeen({ storage: null }) });
  const stop = tails.start();
  await settle();
  assert.deepEqual(calls, [["tails", { bots: ["b1", "b2"], rooms: ["r1"] }], ["chat", "b2"]]);
  assert.equal(tails.getSnapshot().b1.last.text, "早上好");
  assert.equal(tails.getSnapshot().b2.last.text, "单独读的");
  assert.equal(tails.getSnapshot().r1.last.name, "阿岚");
  stop();

  const old = [];
  const oldTeam = {
    roster,
    feed: { on() { return () => {}; } },
    actions: {
      tails: async () => { old.push("tails"); throw new BotError("Unknown endpoint tails", "bot/not-found"); },
      chat: async (id) => { old.push(`chat ${id}`); return { items: [] }; },
      roomChat: async (id) => { old.push(`room ${id}`); return { items: [] }; },
    },
  };
  const oldTails = createTails({ team: oldTeam, seen: createSeen({ storage: null }) });
  const stopOld = oldTails.start();
  await settle();
  assert.deepEqual(old, ["tails", "chat b1", "chat b2", "room r1"]);
  oldTails.reload();
  await settle();
  assert.deepEqual(old.slice(4), ["chat b1", "chat b2", "room r1"], "no second try of tails");
  stopOld();
});

test("an earlier page saved on this device shows at once, and is swapped for the fresh one when that differs", async () => {
  const fresh = deferred();
  const team = chatTeam([async () => ({ sessionId: "b1-p2", items: [item("user", "新的", 10)], cursor: { part: 1, beforeSeq: 10 } }), () => fresh.promise]);
  const saved = { sessionId: "b1-p2", items: [item("user", "早的", 1), item("bot", "没答的卡", 2)], cursor: null };
  team.actions.chatCached = async (botId, cursor) => (cursor ? saved : null);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  await chat.loadEarlier();
  let state = chat.getSnapshot();
  assert.deepEqual(state.items.map((entry) => entry.text), ["早的", "没答的卡", "新的"], "the saved page shows before the computer answers");
  assert.equal(state.cursor, null);
  fresh.resolve({ sessionId: "b1-p2", items: [item("user", "早的", 1), item("bot", "答过的卡", 2)], cursor: { part: 0 } });
  await settle();
  state = chat.getSnapshot();
  assert.deepEqual(state.items.map((entry) => entry.text), ["早的", "答过的卡", "新的"]);
  assert.deepEqual(state.cursor, { part: 0 }, "the fresh page's position for the next page up");
  assert.deepEqual(team.calls.filter(([kind]) => kind === "chat").map(([, , cursor]) => cursor), [undefined, { part: 1, beforeSeq: 10 }]);
  stop();
});

// 审查 e3bf4156：手机存着旧宿主的 { part } 页（一段），新宿主同一位置回的是补满的几段；上面又已接着读进更早的一块时，
// 换进来会和那块重叠（消息出两遍）。位置不同、又不是最上面那块：留着存的。
test("a fresh earlier page that ends somewhere else than the saved one is not swapped in below a page read after it", () => {
  const { replaceEarlier } = client.__test;
  const above = item("user", "更早", 1);
  const saved = { items: [item("user", "存的", 5)], cursor: { part: 3 } };
  const newest = item("user", "新的", 9);
  const state = { items: [above, ...saved.items, newest], cursor: { part: 2 } };
  const fresh = { items: [item("user", "更早", 1), item("user", "存的", 5)], cursor: { part: 0, fill: 1 } };
  assert.equal(replaceEarlier(state, saved, fresh), state, "left as it is: no doubles");
  const same = { items: [item("user", "答过的", 5)], cursor: { part: 3 } };
  assert.deepEqual(replaceEarlier(state, saved, same).items.map((entry) => entry.text), ["更早", "答过的", "新的"], "same position: swapped in place");
  const top = { items: [...saved.items, newest], cursor: { part: 3 } };
  assert.deepEqual(replaceEarlier(top, saved, fresh).cursor, { part: 0, fill: 1 }, "the top page takes the fresh position");
});

// 复审 e748ae9f：存页先显示、再往上读一页的途中，最上面那块换成了到的位置不一样的新读页；按旧位置读回的那页不接上去。
test("an earlier page read from a position the top block no longer ends at is dropped, and the next read goes from the new one", async () => {
  const fresh = deferred();
  const above = deferred();
  const team = chatTeam([
    async () => ({ sessionId: "b1-p3", items: [item("user", "新的", 10)], cursor: { part: 2, fill: 1 } }),
    () => fresh.promise,
    () => above.promise,
  ]);
  const saved = { sessionId: "b1-p3", items: [item("user", "存的", 5)], cursor: { part: 1 } };
  team.actions.chatCached = async (botId, cursor) => (cursor?.part === 2 ? saved : null);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  await chat.loadEarlier();
  assert.deepEqual(chat.getSnapshot().cursor, { part: 1 }, "the saved page shows first");
  const reading = chat.loadEarlier();
  // 新读的那页补得更远：最上面那块换掉，位置跟着换。
  fresh.resolve({ sessionId: "b1-p3", items: [item("user", "更早", 2), item("user", "存的", 5)], cursor: { part: 0, fill: 1 } });
  await settle();
  assert.deepEqual(chat.getSnapshot().cursor, { part: 0, fill: 1 });
  above.resolve({ sessionId: "b1-p3", items: [item("user", "更早", 2)], cursor: { part: 0 } });
  await reading;
  await settle();
  const state = chat.getSnapshot();
  assert.deepEqual(state.items.map((entry) => entry.text), ["更早", "存的", "新的"], "no doubles");
  assert.deepEqual(state.cursor, { part: 0, fill: 1 });
  assert.equal(state.loading, false);
  stop();
});

import { tailItems } from "../../internal/app/plugins/qiao-bot/qiao/tails.js";

test("the sidebar works out the same last line, unread and asked turn from tails as from whole pages", async () => {
  const later = Date.now() + 60000;
  const page = [
    { kind: "user", text: "排期给我看看", time: 1, turn: 1 },
    { kind: "tool", time: 2, turn: 1, name: "bash" },
    { kind: "bot", text: "早上好".repeat(200), time: 3, turn: 1, attachments: [{ name: "a.png" }] },
    { kind: "event", role: "request", botId: "m1", name: "小巧", time: later, turn: 2 },
    { kind: "bot", text: "交回给你", time: later + 1, turn: 2 },
    { kind: "view", time: later + 2, turn: 3 },
  ];
  const roster = createSource(indexRoster({ ...ROSTER, bots: [{ id: "b1", name: "小巧" }], rooms: [{ id: "r1", name: "周报", members: [] }] }));
  const teamOf = (actions) => ({ roster, feed: { on() { return () => {}; } }, actions });
  const pages = createTails({ team: teamOf({ chat: async () => ({ items: page }), roomChat: async () => ({ items: page }) }), seen: createSeen({ storage: null }) });
  const batched = createTails({ team: teamOf({ tails: async () => ({ b1: tailItems(page), r1: tailItems(page) }), chat: async () => { throw new Error("not read"); }, roomChat: async () => { throw new Error("not read"); } }), seen: createSeen({ storage: null }) });
  pages.start();
  batched.start();
  await settle();
  const one = pages.getSnapshot();
  const two = batched.getSnapshot();
  assert.deepEqual(two.b1.incoming, one.b1.incoming);
  assert.deepEqual(two.b1.asked, one.b1.asked);
  assert.deepEqual(two.r1, one.r1);
  assert.deepEqual({ ...two.b1.last, text: undefined }, { ...one.b1.last, text: undefined });
  assert.equal(one.b1.last.text, "交回给你");
  assert.equal(two.b1.last.text, "交回给你");
});

test("tails go in batches; a member of a shared group (remote/not-allowed) falls back to page reads; recent chats not saved yet get their first page read once", async () => {
  const bots = Array.from({ length: 13 }, (_, i) => ({ id: `b${i}`, name: `助手${i}` }));
  const roster = createSource(indexRoster({ ...ROSTER, bots, rooms: [] }));
  const calls = [];
  const team = {
    roster,
    feed: { on() { return () => {}; } },
    actions: {
      tails: async (ids) => { calls.push(["tails", ids.bots.length]); return Object.fromEntries(ids.bots.map((id) => [id, [{ kind: "bot", text: id, time: Number(id.slice(1)) + 1 }]])); },
      chat: async (id) => { calls.push(["chat", id]); return { items: [] }; },
      roomChat: async (id) => { calls.push(["room", id]); return { items: [] }; },
      chatCached: async (id) => (id === "b12" ? { items: [{ kind: "bot", text: "存的", time: 1 }] } : null),
      roomChatCached: async () => null,
    },
  };
  const tails = createTails({ team, seen: createSeen({ storage: null }) });
  tails.start();
  await settle();
  assert.deepEqual(calls.filter(([kind]) => kind === "tails"), [["tails", 12], ["tails", 1]]);
  // The 8 most recent, less the one already saved (b12): b11 … b4.
  assert.deepEqual(calls.filter(([kind]) => kind === "chat").map(([, id]) => id), ["b11", "b10", "b9", "b8", "b7", "b6", "b5"]);
  tails.reload();
  await settle();
  assert.equal(calls.filter(([kind]) => kind === "chat").length, 7, "warmed once only");

  const member = [];
  const memberTeam = {
    roster: createSource(indexRoster({ ...ROSTER, bots: [], rooms: [{ id: "share:r1", name: "共享群", members: [] }] })),
    feed: { on() { return () => {}; } },
    actions: {
      tails: async () => { member.push("tails"); throw new BotError("A member of a shared group cannot do this.", "remote/not-allowed"); },
      roomChat: async (id) => { member.push(`room ${id}`); return { items: [] }; },
    },
  };
  const memberTails = createTails({ team: memberTeam, seen: createSeen({ storage: null }) });
  memberTails.start();
  await settle();
  memberTails.reload();
  await settle();
  assert.deepEqual(member, ["tails", "room share:r1", "room share:r1"]);
});

//#region brief mode (§35)

test("brief mode hides what a Bot says while it works, keeping each turn's last words", () => {
  const items = [
    { kind: "user", text: "帮我做周报，顺便问下上周销量", time: 1000, turn: 1 },
    { kind: "bot", text: "上周销量 320 单。", time: 1500, turn: 1 },
    { kind: "bot", text: "好，我先看看上周的数据", time: 2000, turn: 1, step: true },
    { kind: "action", tool: "message_bot", name: "阿岚", time: 2500, turn: 1 },
    { kind: "bot", text: "周报好了，见附件。", time: 4000, turn: 1, step: true },
    { kind: "files", files: [{ path: "/w/周报.md", name: "周报.md", sessionId: "s1" }], time: 4100, turn: 1 },
    { kind: "user", text: "谢谢", time: 5000, turn: 2 },
    { kind: "bot", text: "我查一下", time: 6000, turn: 2, step: true },
  ];
  const shown = (rows) => rows.filter((row) => row.type !== "time").map((row) => row.type === "message" ? row.item.text : row.type);
  assert.deepEqual(shown(chatRows(items, [], { fold: true, brief: {} })), ["帮我做周报，顺便问下上周销量", "上周销量 320 单。", "周报好了，见附件。", "files", "谢谢", "我查一下"], "an answer written without a tool call stays; the report written with present stays as the turn's last");
  assert.deepEqual(shown(chatRows(items, [], { fold: true, brief: { since: 5500 } })), ["帮我做周报，顺便问下上周销量", "上周销量 320 单。", "周报好了，见附件。", "files", "谢谢"], "the turn still running shows nothing yet");
  assert.deepEqual(shown(chatRows(items, [], { fold: true, brief: { since: 9000 } })).slice(-1), ["我查一下"], "a turn that began later (in a group, or unseen) hides nothing here");
  assert.ok(shown(chatRows(items, [], { fold: true })).includes("action"), "off: as before");
});

test("brief mode shows the first reply to what the user wrote into a running turn, at once and after the turn (2026-11-24)", () => {
  // 小满's own chat: 小巧's request opened the turn at 21:37:34; the user wrote 「怎么这么慢」 at 21:41:28; the Bot
  // answered 8 s later in a step with a tool call, and the turn ended 21:43:23. The page showed nothing for 116 s.
  const items = [
    { kind: "event", role: "request", name: "小巧", time: 1000, turn: 2 },
    { kind: "bot", text: "先确认容器在跑", time: 2000, turn: 2, step: true },
    { kind: "user", text: "怎么这么慢", time: 5000, turn: 2 },
    { kind: "bot", text: "现在画面已经能用了，慢在最后一步：正在配 noVNC。", time: 5800, turn: 2, step: true },
    { kind: "bot", text: "再起一下隧道", time: 6500, turn: 2, step: true },
  ];
  const shown = (rows) => rows.filter((row) => row.type === "message").map((row) => row.item.text);
  assert.deepEqual(shown(chatRows(items, [], { fold: true, brief: { since: 1000 } })), ["怎么这么慢", "现在画面已经能用了，慢在最后一步：正在配 noVNC。"], "while the turn runs: the answer shows, the rest of the work stays hidden");
  const done = [...items, { kind: "bot", text: "做完了：打开 127.0.0.1:6080 就能看。", time: 9000, turn: 2 }];
  assert.deepEqual(shown(chatRows(done, [], { fold: true, brief: {} })), ["怎么这么慢", "现在画面已经能用了，慢在最后一步：正在配 noVNC。", "做完了：打开 127.0.0.1:6080 就能看。"], "after the turn: the answer stays, with the turn's last words");
  // A turn the user opened and wrote into again before the Bot said anything.
  const quiet = [
    { kind: "user", text: "帮我打开 debian 里的浏览器", time: 1000, turn: 3 },
    { kind: "user", text: "用 Chromium", time: 30000, turn: 3 },
    { kind: "bot", text: "好，用 Chromium。", time: 31000, turn: 3, step: true },
    { kind: "bot", text: "在装依赖", time: 32000, turn: 3, step: true },
  ];
  assert.deepEqual(shown(chatRows(quiet, [], { fold: true, brief: { since: 1000 } })), ["帮我打开 debian 里的浏览器", "用 Chromium", "好，用 Chromium。"]);
  // Messages that opened the turn together are not written into it: nothing shows before the end.
  const batch = [
    { kind: "user", text: "做周报", time: 1000, turn: 4 },
    { kind: "user", text: "顺便问下销量", time: 1200, turn: 4 },
    { kind: "bot", text: "我先看看数据", time: 3000, turn: 4, step: true },
  ];
  assert.deepEqual(shown(chatRows(batch, [], { fold: true, brief: { since: 1000 } })), ["做周报", "顺便问下销量"]);
  // An earlier turn's items do not make the running turn's opening message count as written into it.
  const next = [
    { kind: "user", text: "做周报", time: 1000, turn: 5 },
    { kind: "bot", text: "周报好了", time: 2000, turn: 5 },
    { kind: "user", text: "再做个月报", time: 9000 },
    { kind: "bot", text: "我先看看", time: 9500, step: true },
  ];
  assert.deepEqual(shown(chatRows(next, [], { fold: true, brief: { since: 8900 } })), ["做周报", "周报好了", "再做个月报"]);
});

test("brief mode's running turn leaves out work in a group, background jobs and condensing", () => {
  const { briefSinceOf } = client.__test;
  assert.equal(briefSinceOf({ since: 10 }), 10);
  assert.equal(briefSinceOf({ since: 10, roomId: "r" }), undefined);
  assert.equal(briefSinceOf({ since: 10, background: true }), undefined);
  assert.equal(briefSinceOf({ since: 10, switching: true }), undefined);
  assert.equal(briefSinceOf(undefined), undefined);
});

test("brief mode's sidebar badge skips words said while working but counts delivered files", async () => {
  const roster = createSource(indexRoster({ ...ROSTER, prefs: { brief: true }, bots: [{ id: "b1", name: "小巧" }], rooms: [] }));
  const listeners = new Set();
  const team = {
    roster,
    feed: { on(listener) { listeners.add(listener); return () => listeners.delete(listener); } },
    actions: { chat: async () => ({ items: [] }), roomChat: async () => ({ items: [] }) },
  };
  const seen = createSeen({ storage: null });
  const tails = createTails({ team, seen });
  const stop = tails.start();
  await settle();
  seen.mark("b1", 0);
  const send = (item) => { for (const listener of listeners) listener("message", { botId: "b1", item }); };
  const later = Date.now() + 60000;
  send({ kind: "user", text: "做周报", time: later, turn: 1 });
  send({ kind: "bot", text: "我先看看数据", time: later + 1000, turn: 1, step: true });
  assert.equal(unreadOf(tails.getSnapshot(), seen.getSnapshot(), "b1"), 0);
  send({ kind: "files", files: [], time: later + 2000, turn: 1 });
  assert.equal(unreadOf(tails.getSnapshot(), seen.getSnapshot(), "b1"), 1);
  stop();
});

test("brief mode in a group keeps what members post and drops the team's actions", () => {
  const rows = chatRows([
    { kind: "user", text: "@阿岚 做个海报", time: 1000 },
    { kind: "action", tool: "message_bot", name: "陆离", time: 1500, botId: "a" },
    { kind: "bot", text: "海报好了", time: 2000, botId: "a" },
  ], [], { fold: false, brief: { running: false } });
  assert.deepEqual(rows.filter((row) => row.type !== "time").map((row) => row.type), ["message", "message"]);
});

test("brief mode's status line names the kind of work, not the file or the model's own note", () => {
  const t = (key, vars) => `${key}${vars ? JSON.stringify(vars) : ""}`;
  assert.equal(doingText(t, { target: "src/app.js" }, "working", true), "doing.working");
  assert.equal(doingText(t, { note: "跑 npm test" }, "working", true), "doing.working");
  assert.equal(doingText(t, { target: "src/app.js" }, "working"), 'doing.workingOn{"target":"src/app.js"}');
});

//#endregion

test("brief mode keeps a report that is said again after the step it was hidden in", () => {
  const rows = chatRows([
    { kind: "user", text: "做个周报", time: 1000, turn: 1 },
    { kind: "bot", text: "周报写好了，本周销量多一成，请看附件。", time: 2000, turn: 1, step: true },
    { kind: "files", files: [{ path: "/w/周报.md", name: "周报.md", sessionId: "s1" }], time: 2100, turn: 1 },
    { kind: "bot", text: "周报写好了，本周销量多一成，请看附件。", time: 3000, turn: 1 },
  ], [], { fold: true, brief: {} });
  assert.deepEqual(rows.filter((row) => row.type === "message" || row.type === "files").map((row) => row.type === "files" ? "files" : row.item.text), ["做个周报", "files", "周报写好了，本周销量多一成，请看附件。"]);
});

// 宿主旁答 (Bot spec §39.10): Qiao's answer for a Bot at work is recorded before the user's
// message reaches the log (the Bot reads it at its next step); it shows right after it.
test("a side answer shows after the message it answers: queued, then in the log; brief mode shows it and hides the Bot's chatter", () => {
  const before = [
    { kind: "user", text: "插件页一直加载，查一下", time: 1000, turn: 4 },
    { kind: "bot", text: "先跑一遍测试。", time: 2000, turn: 4, step: true },
    { kind: "bot", text: "在跑客户端的测试，跑完就告诉你。", time: 9000, turn: 4, side: true, asks: ["怎么这么慢"] },
  ];
  const queued = [{ kind: "user", text: "怎么这么慢", time: 8000, accepted: true }];
  const texts = (rows) => rows.filter((row) => row.type === "message").map((row) => `${row.pending ? "…" : ""}${row.item.text}`);
  assert.deepEqual(texts(chatRows(before, queued, { fold: true })), ["插件页一直加载，查一下", "先跑一遍测试。", "…怎么这么慢", "在跑客户端的测试，跑完就告诉你。"]);
  // The message reaches the log at the Bot's next step, after the side answer.
  const after = [...before, { kind: "user", text: "怎么这么慢", time: 30000, turn: 4 }, { kind: "bot", text: "接着看日志。", time: 31000, turn: 4, step: true }];
  assert.deepEqual(texts(chatRows(after, [], { fold: true })), ["插件页一直加载，查一下", "先跑一遍测试。", "怎么这么慢", "在跑客户端的测试，跑完就告诉你。", "接着看日志。"]);
  // 极简模式 while the turn runs: the side answer is the line after the user's message; the Bot's own words stay hidden.
  assert.deepEqual(texts(chatRows(after, [], { fold: true, brief: { since: 500 } })), ["插件页一直加载，查一下", "怎么这么慢", "在跑客户端的测试，跑完就告诉你。"]);
  // A side answer whose message is nowhere stays where it is; an old page without asks is a plain reply.
  assert.deepEqual(placeSides([{ kind: "bot", text: "a", side: true, asks: ["x"] }, { kind: "user", text: "y" }]).items.map((item) => item.text), ["a", "y"]);
});

test("the host's stop notices: one Bot, or everything", () => {
  const t = (key, vars) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => vars?.[name] ?? "");
  assert.equal(noticeText(t, { reason: "stopped", botId: "b" }, () => "小满"), "小满 的工作被停下了");
  assert.equal(noticeText(t, { reason: "stopped", all: true }, () => undefined), "全部停下了");
  assert.equal(noticeText(t, { reason: "stopped", all: true, name: "小满、苏木" }, () => undefined), "全部停下了：小满、苏木");
  assert.ok(DICTS.en["notice.stoppedAll"] && DICTS.en["notice.stoppedAllNames"]);
});

test("a line of the host's own (a task stuck, Bot spec §39.4) shows as a notice; one of a reason the page does not know shows its text", () => {
  const t = (key, vars) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => vars?.[name] ?? "");
  const rows = chatRows([
    { kind: "user", text: "插件页一直加载", time: 1 },
    { kind: "host", reason: "stuck", title: "插件页加载", botId: "b", time: 2 },
    { kind: "bot", text: "我看看", time: 3 },
  ]);
  assert.deepEqual(rows.filter((row) => row.type !== "time").map((row) => row.type), ["message", "notice", "message"]);
  assert.equal(noticeText(t, rows.find((row) => row.type === "notice").item, () => "小巧"), "「插件页加载」卡住了：没有人在做，等你决定接着做还是停下");
  assert.equal(noticeText(t, { kind: "host", reason: "stuck" }, () => undefined), "这件事卡住了：没有人在做，等你决定接着做还是停下");
  assert.equal(noticeText(t, { kind: "host", reason: "later", text: "宿主说的" }, () => undefined), "宿主说的");
  assert.ok(DICTS.en["notice.stuck"] && DICTS.en["notice.stuckTitle"]);
});

test("acceptance (Bot spec §39.8): a row's verdict, the task's chip, and the host's line when it was not checked or did not pass", () => {
  const { acceptRowText, acceptChipOf } = client.__test;
  const t = (key, vars) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => vars?.[name] ?? "");
  assert.equal(acceptRowText(t, { verdict: "met" }), "满足");
  assert.equal(acceptRowText(t, { verdict: "missing", missing: "说的是电脑上的" }), "还缺：说的是电脑上的");
  assert.equal(acceptRowText(t, { verdict: "unclear", missing: "没有测试结果" }), "证据不够：没有测试结果");
  assert.deepEqual(acceptChipOf(t, { verdict: "pass", rounds: 1 }), ["done", "验收通过"]);
  assert.deepEqual(acceptChipOf(t, { verdict: "fail", rounds: 3 }), ["need", "验收没过"]);
  assert.deepEqual(acceptChipOf(t, { verdict: "unavailable" }), ["idle", "没做验收"]);
  // An old host, or a task nobody handed work out on: no chip.
  assert.equal(acceptChipOf(t, undefined), null);
  assert.equal(acceptChipOf(t, { verdict: "none" }), null);
  assert.equal(noticeText(t, { kind: "host", reason: "accept", verdict: "unavailable", title: "知识库看不到", text: "x" }, () => undefined), "「知识库看不到」没做验收：核对没能完成，结果没有核实");
  assert.equal(noticeText(t, { kind: "host", reason: "accept", verdict: "fail", missing: ["Dev：说的是电脑上的", "Review：没跑测试"] }, () => undefined), "这件事验收没过：Dev：说的是电脑上的；Review：没跑测试");
  // The finished list (7 days, desktop and phone) carries the task's verdict on its row; a stopped task none.
  const { doneAcceptChip, AcceptChip } = client.__test;
  assert.equal(typeof AcceptChip, "function");
  assert.deepEqual(doneAcceptChip(t, { id: "x", done: true, accept: { verdict: "pass", rounds: 1 } }), ["done", "验收通过"]);
  assert.deepEqual(doneAcceptChip(t, { id: "x", done: true, accept: { verdict: "fail", rounds: 3, missing: ["Dev：说的是电脑上的"] } }), ["need", "验收没过"]);
  assert.equal(doneAcceptChip(t, { id: "x", done: true, stopped: true, accept: { verdict: "fail" } }), null);
  assert.equal(doneAcceptChip(t, { id: "x", done: true }), null);
  for (const key of ["flow.doneWhen", "flow.accept.title", "flow.accept.met", "flow.accept.missing", "flow.accept.unclear", "flow.accept.pass", "flow.accept.fail", "flow.accept.unavailable", "notice.acceptNone", "notice.acceptNoneTitle", "notice.acceptFail", "notice.acceptFailTitle"]) assert.ok(DICTS.zh[key] && DICTS.en[key], key);
});

test("做事方式: the team's 快速 / 严格 row reads prefs.taskSheet, with one short line per level, on the desktop and the phone (2026-11-25)", () => {
  const { SHEET_LEVELS, sheetLevel } = client.__test;
  assert.deepEqual(SHEET_LEVELS, ["fast", "strict"]);
  assert.equal(sheetLevel({ taskSheet: true }), "strict");
  assert.equal(sheetLevel({}), "fast");
  assert.equal(sheetLevel(undefined), "fast");
  assert.equal(sheetLevel({ taskSheet: false }), "fast");
  assert.equal(client.mobile.sheetLevel, sheetLevel);
  assert.equal(client.mobile.SHEET_LEVELS, SHEET_LEVELS);
  assert.equal(DICTS.zh["sheet.label"], "做事方式");
  assert.equal(DICTS.zh["sheet.fast"], "快速");
  assert.equal(DICTS.zh["sheet.strict"], "严格");
  assert.equal(DICTS.en["sheet.fast"], "Fast");
  assert.equal(DICTS.en["sheet.strict"], "Strict");
  for (const level of SHEET_LEVELS) {
    for (const lang of ["zh", "en"]) {
      const line = DICTS[lang][`sheet.how.${level}`];
      assert.ok(line && !line.includes("\n") && line.length <= (lang === "zh" ? 20 : 70), `${lang} ${level}`);
    }
  }
  assert.equal(DICTS.zh["sheet.how.fast"], "随叫随做，先给结果");
  assert.equal(DICTS.zh["sheet.how.strict"], "派活写清标准，做完先验收再汇报");
});

// ---------------------------------------------------------------------------
// 工作过程：详细 / 简洁 / 极简 (Bot spec §35, 2026-11-25).

test("工作过程: the level the page reads; 极简模式 on from an older host is 极简", () => {
  const { processLevel, PROCESS_LEVELS } = client.__test;
  assert.deepEqual(PROCESS_LEVELS, ["detail", "concise", "minimal"]);
  assert.equal(processLevel(undefined), "detail");
  assert.equal(processLevel({ brief: true }), "minimal");
  assert.equal(processLevel({ process: "minimal", brief: true }), "minimal");
  assert.equal(processLevel({ process: "concise" }), "concise");
  assert.equal(DICTS.zh["process.label"], "工作过程");
  assert.deepEqual(PROCESS_LEVELS.map((level) => DICTS.zh[`process.${level}`]), ["详细", "简洁", "极简"]);
  for (const level of PROCESS_LEVELS) assert.ok(DICTS.en[`process.how.${level}`], level);
  assert.equal(DICTS.zh["brief.card"], "工作过程改成极简？");
});

// A Bot's own chat: the user opens a turn; the Bot writes while it works (step), the user writes in
// the middle, the Bot answers that, works on, and ends with its answer; a side answer and a
// tell_user line along the way.
const PRIVATE = [
  { kind: "user", text: "查一下插件页为什么慢", turn: 1, time: 1000 },
  { kind: "bot", text: "我先看日志", step: true, turn: 1, time: 2000 },
  { kind: "bot", text: "日志里有一堆超时", step: true, turn: 1, time: 3000 },
  { kind: "user", text: "先别动生产库", turn: 1, time: 10000 },
  { kind: "bot", text: "好的，不动生产库", step: true, turn: 1, time: 11000 },
  { kind: "bot", text: "在查缓存", step: true, turn: 1, time: 12000 },
  { kind: "bot", text: "Qiao 替它回的一句", side: true, turn: 1, time: 12500 },
  { kind: "bot", text: "能发，我让 Dev 去提交", side: true, tellUser: true, turn: 1, time: 13000 },
  { kind: "bot", text: "是缓存的问题，清掉就好了。", step: true, turn: 1, time: 14000 },
];
const zhT = (key, vars = {}) => String(DICTS.zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ""));
const shownTexts = (rows) => rows.filter((row) => row.type === "message" && row.side === "bot").map((row) => row.item.text);
const foldedTexts = (rows) => rows.filter((row) => row.type === "steps").map((row) => row.items.map((item) => item.text));

test("工作过程 in a Bot's own chat: 详细 shows it all, 简洁 folds the working lines of the user's turn too, 极简 hides them", () => {
  // 详细: a turn the user opened shows as written.
  const detail = chatRows(PRIVATE, [], { fold: true });
  assert.deepEqual(shownTexts(detail), PRIVATE.filter((item) => item.kind === "bot").map((item) => item.text));
  assert.deepEqual(foldedTexts(detail), []);
  // 简洁: the lines it wrote while working go into a fold; the answer to the mid-turn message,
  // the side answer, tell_user and the turn's answer stay.
  const concise = chatRows(PRIVATE, [], { fold: true, concise: true });
  assert.deepEqual(shownTexts(concise), ["好的，不动生产库", "Qiao 替它回的一句", "能发，我让 Dev 去提交", "是缓存的问题，清掉就好了。"]);
  assert.deepEqual(foldedTexts(concise), [["我先看日志", "日志里有一堆超时"], ["在查缓存"]]);
  // 极简: the working lines are not shown at all (the turn is over: since is before it).
  const minimal = chatRows(PRIVATE, [], { fold: true, brief: { since: undefined } });
  assert.deepEqual(shownTexts(minimal), ["好的，不动生产库", "Qiao 替它回的一句", "能发，我让 Dev 去提交", "是缓存的问题，清掉就好了。"]);
  assert.deepEqual(foldedTexts(minimal), []);
  // A turn the user did not open folds as before under every level.
  const others = [{ kind: "bot", text: "a", turn: 2, time: 1 }, { kind: "bot", text: "b", turn: 2, time: 2 }];
  assert.deepEqual(foldedTexts(chatRows(others, [], { fold: true })), [["a"]]);
  assert.deepEqual(foldedTexts(chatRows(others, [], { fold: true, concise: true })), [["a"]]);
});

// 2026-12-03 调试剧本录屏：正在跑的这一轮里，中途的话先成气泡、下一句一来又被收进「过程」，页面跳；重开后「过程」
// 跑到名字头上面成了孤行。2026-12-06：跑着的这一轮整轮不收，长活（发版助手点了 14 分钟网页）28 句全摊着；
// 改成一说就收，连最新那句也收，不先成气泡。
test("简洁: the running turn folds its working lines as they come, the latest too; the steps row carries the Bot's name head", () => {
  // Running since 1500: every working line goes into a fold at once, the latest one included; the answer
  // to the mid-turn message, the side answer and tell_user stay bubbles.
  const live = chatRows(PRIVATE, [], { fold: true, concise: true, liveSince: 1500 });
  assert.deepEqual(foldedTexts(live), [["我先看日志", "日志里有一堆超时"], ["在查缓存"], ["是缓存的问题，清掉就好了。"]]);
  assert.deepEqual(shownTexts(live), ["好的，不动生产库", "Qiao 替它回的一句", "能发，我让 Dev 去提交"]);
  // Each new working line joins the fold it follows: the row keeps its key (no remount, open state stays).
  const before = chatRows(PRIVATE.slice(0, 2), [], { fold: true, concise: true, liveSince: 1500 }).find((row) => row.type === "steps");
  const after = chatRows(PRIVATE.slice(0, 3), [], { fold: true, concise: true, liveSince: 1500 }).find((row) => row.type === "steps");
  assert.equal(before.key, after.key);
  assert.deepEqual(after.items.map((item) => item.text), ["我先看日志", "日志里有一堆超时"]);
  // A line written without a tool call is not a working line: it shows while the turn runs.
  assert.deepEqual(shownTexts(chatRows([PRIVATE[0], { kind: "bot", text: "两件事：先答第一件。", turn: 1, time: 2000 }], [], { fold: true, concise: true, liveSince: 1500 })), ["两件事：先答第一件。"]);
  // A turn that ended before since keeps its last line.
  const earlier = [{ kind: "user", text: "早", turn: 0, time: 100 }, { kind: "bot", text: "看一下", step: true, turn: 0, time: 200 }, { kind: "bot", text: "好了", step: true, turn: 0, time: 300 }];
  const mixed = chatRows([...earlier, ...PRIVATE], [], { fold: true, concise: true, liveSince: 1500 });
  assert.deepEqual(foldedTexts(mixed)[0], ["看一下"]);
  assert.ok(shownTexts(mixed).includes("好了"));
  // 详细: the running turn still folds nothing until it ends (a turn the user did not open).
  const others = [{ kind: "bot", text: "a", turn: 2, time: 1 }, { kind: "bot", text: "b", turn: 2, time: 2 }];
  assert.deepEqual(foldedTexts(chatRows(others, [], { fold: true, liveSince: 0 })), []);
  // 简洁, a turn the user did not open: lines without a tool call wait for the end too; working lines fold at once.
  assert.deepEqual(foldedTexts(chatRows(others, [], { fold: true, concise: true, liveSince: 0 })), []);
  assert.deepEqual(foldedTexts(chatRows(others.map((item) => ({ ...item, step: true })), [], { fold: true, concise: true, liveSince: 0 })), [["a", "b"]]);
  // Ended: the steps row opens the Bot's group (head, with its time); the line after it continues the group.
  const rows = chatRows(PRIVATE, [], { fold: true, concise: true });
  const at = rows.findIndex((row) => row.type === "steps");
  assert.equal(rows[at].head, true);
  assert.equal(rows[at].time, 2000);
  assert.equal(rows[at - 1].type, "message");
  assert.equal(rows[at - 1].side, "user");
  const next = rows.slice(at + 1).find((row) => row.type === "message" && row.side === "bot");
  assert.equal(next.item.text, "好的，不动生产库");
  // The second fold follows a bubble of the same Bot: no new head, and the answer after it none either.
  const second = rows.findLastIndex((row) => row.type === "steps");
  assert.equal(rows[second].head, false);
  assert.equal(rows.find((row) => row.item?.text === "Qiao 替它回的一句").head, false);
});

test("a steps row follows the time-gap rules: no extra time line or name head between it and the reply after it", () => {
  const min = 60e3;
  const items = [
    { kind: "user", text: "查一下", turn: 1, time: 0 },
    { kind: "bot", text: "我先看日志", step: true, turn: 1, time: 1 * min },
    { kind: "bot", text: "在查缓存", step: true, turn: 1, time: 5 * min },
    { kind: "bot", text: "是缓存的问题。", turn: 1, time: 15 * min },
  ];
  const shape = (rows) => rows.map((row) => row.type === "message" ? `${row.side}${row.head ? "+" : ""}` : row.type === "steps" ? `steps${row.head ? "+" : ""}` : row.type);
  // History: the last step (5 min) counts as the latest line, so the reply 10 min later gets no time line; it starts a new name group (> GROUP_MS).
  assert.deepEqual(shape(chatRows(items, [], { fold: true, concise: true })), ["time", "user+", "steps+", "bot+"]);
  // A gap before the steps row puts the time line above it, not after it.
  const late = items.map((item, at) => at === 0 ? item : { ...item, time: item.time + 30 * min });
  assert.deepEqual(shape(chatRows(late, [], { fold: true, concise: true })), ["time", "user+", "time", "steps+", "bot+"]);
  // Live (liveSince): this round's working lines fold as they come, same shape as history.
  assert.deepEqual(shape(chatRows(items, [], { fold: true, concise: true, liveSince: 0 })), ["time", "user+", "steps+", "bot+"]);
  // Steps close together, reply right after: one group under the steps row's head.
  const close = [items[0], { ...items[1], time: 10e3 }, { ...items[2], time: 20e3 }, { ...items[3], time: 30e3 }];
  assert.deepEqual(shape(chatRows(close, [], { fold: true, concise: true })), ["time", "user+", "steps+", "bot"]);
});

test("streaming markdown: a very long blank last line is checked in linear time", () => {
  const { streamingShown } = client.__test;
  const text = "要点如下：\n" + " ".repeat(20000) + "x";
  const started = performance.now();
  assert.equal(streamingShown(text), text);
  assert.equal(streamingShown("要点如下：\n" + " ".repeat(20000)), "要点如下：\n");
  assert.equal(streamingShown("要点如下：\n- " + " ".repeat(20000)), "要点如下：\n");
  assert.ok(performance.now() - started < 50, `took ${performance.now() - started} ms`);
});

test("the reply being written continues the Bot's group: no second name head while it streams", () => {
  const { continuesGroup } = client.__test;
  const now = 1_000_000;
  assert.equal(continuesGroup({ type: "message", side: "bot", item: { time: now - 60e3 } }, now), true);
  assert.equal(continuesGroup({ type: "steps", items: [{ time: now - 1e3 }] }, now), true);
  assert.equal(continuesGroup({ type: "files", item: { time: now - 1e3 } }, now), true);
  assert.equal(continuesGroup({ type: "message", side: "user", item: { time: now - 1e3 } }, now), false);
  assert.equal(continuesGroup({ type: "message", side: "bot", item: { time: now - 10 * 60e3 } }, now), false);
  assert.equal(continuesGroup({ type: "time", time: now }, now), false);
  assert.equal(continuesGroup(undefined, now), false);
});

test("streaming markdown: a last line with only a block marker waits until it has content", () => {
  const { streamingShown } = client.__test;
  const intro = "要点如下：\n\n";
  // Lone list numbers and bullets, headings, quotes, setext/hr runs: hidden while they are the line being written.
  for (const tail of ["1", "3.", "12)", "-", "* ", "  - ", "#", "## ", ">", "> 2.", "--", "==", "---"]) assert.equal(streamingShown(intro + tail), intro, JSON.stringify(tail));
  // Fences: one or two backticks, or an opening fence line not finished yet.
  for (const tail of ["`", "``", "```", "```py", "~~~"]) assert.equal(streamingShown(intro + tail), intro, JSON.stringify(tail));
  // With content, or once the line is done, it shows.
  for (const text of [intro + "1. 第一", intro + "- a", intro + "## 标题", intro + "`code` 一下", intro + "```py\n", intro + "2024 年", "3.\n"]) assert.equal(streamingShown(text), text, JSON.stringify(text));
  // A table: hidden until its separator line is done; then rows show as they are written.
  assert.equal(streamingShown(intro + "| a | b |"), intro);
  assert.equal(streamingShown(intro + "| a | b |\n"), intro);
  assert.equal(streamingShown(intro + "| a | b |\n| --- | -"), intro);
  assert.equal(streamingShown(intro + "| a | b |\n| --- | --- |\n"), intro + "| a | b |\n| --- | --- |\n");
  assert.equal(streamingShown(intro + "| a | b |\n| --- | --- |\n| 1 | 2"), intro + "| a | b |\n| --- | --- |\n| 1 | 2");
  assert.equal(streamingShown("| a"), "");
  assert.equal(streamingShown(""), "");
});

test("a reply with a heading, a table or a code block takes the full width from its first line", () => {
  const { richText } = client.__test;
  for (const text of ["## 标题\n正文", "说明：\n\n| a | b |\n| --- | --- |", "| a | b |\n|:-:|---|\n| 1 | 2 |", "看这段：\n```js\nx\n```", "~~~\ncode", "   # 缩进的标题"]) assert.equal(richText(text), true, text);
  for (const text of ["好的，演示到此结束。", "#话题 不是标题", "1. 一\n2. 二", "a | b", "    # 代码缩进", "| 备注：明天再说", "说明：\n\n| a | b |", "| a | b |\n下一行不是分隔行", "| a |\n---", undefined]) assert.equal(richText(text), false, String(text));
  // While streaming, a header line being written (the last line, separator not yet there) already counts.
  for (const text of ["说明：\n\n| a | b |", "说明：\n\n| a | b |\n", "| a | b |\n| --- | -"]) assert.equal(richText(text, true), true, text);
  assert.equal(richText("| 备注\n后面还有话", true), false);
});

// A group: the user asks the lead; the lead hands Dev the work (between Bots); Dev works (mid-work
// lines) and hands back its result to the lead (between Bots, on its row); the user @ Review, which
// answers them (its row was handed out by the user); the lead reports (for the user). The host's row
// record of Dev's row is in the transcript too.
const GROUP = [
  { kind: "user", text: "@小巧 查一下插件页", time: 1000 },
  { kind: "bot", botId: "m1", name: "小巧", text: "@Dev 查插件页一直加载", aud: "bots", time: 2000 },
  { kind: "bot", botId: "dev", name: "Dev", text: "我先看日志", aud: "bots", row: "g-dev", step: true, time: 3000 },
  { kind: "bot", botId: "dev", name: "Dev", text: "日志里有一堆超时", aud: "bots", row: "g-dev", step: true, time: 4000 },
  { kind: "user", text: "@Review 你那边呢", time: 4500 },
  { kind: "bot", botId: "rev", name: "Review", text: "我这边没问题", aud: "user", row: "g-rev", time: 4800 },
  { kind: "bot", botId: "dev", name: "Dev", text: "@小巧 是缓存，清掉就好", aud: "bots", row: "g-dev", time: 5000 },
  { kind: "rowline", row: "g-dev", task: "t1", botId: "dev", state: "done", duty: "查插件页为什么一直加载", startedAt: 2100, endedAt: 5000, at: 2000, line: "找到原因：缓存", time: 5100 },
  { kind: "files", botId: "dev", files: [{ path: "/tmp/log.txt" }], time: 5200 },
  { kind: "bot", botId: "m1", name: "小巧", text: "查完了：是缓存的问题，清掉就好。", aud: "user", time: 6000 },
];

test("工作过程 in a group: 详细 shows every line; 简洁 folds each member's mid-work lines into one line; 极简 shows the rows as status lines", () => {
  const { roomRowLines, rowLineText } = client.__test;
  const texts = (rows) => rows.filter((row) => row.type === "message" && row.side === "bot").map((row) => row.item.text);
  // 详细: all of them; the host's row record never shows on its own.
  const detail = chatRows(GROUP, [], {});
  assert.deepEqual(texts(detail), GROUP.filter((item) => item.kind === "bot").map((item) => item.text));
  assert.ok(!detail.some((row) => row.type === "rowline"));
  // 简洁: Dev's two lines while it works are one fold where it began; its result shows.
  const concise = chatRows(GROUP, [], { concise: true });
  assert.deepEqual(texts(concise), ["@Dev 查插件页一直加载", "我这边没问题", "@小巧 是缓存，清掉就好", "查完了：是缓存的问题，清掉就好。"]);
  const fold = concise.filter((row) => row.type === "steps");
  assert.deepEqual(fold.map((row) => [row.botId, row.items.map((item) => item.text)]), [["dev", ["我先看日志", "日志里有一堆超时"]]]);
  assert.equal(concise.indexOf(fold[0]), concise.findIndex((row) => row.item?.text === "@Dev 查插件页一直加载") + 1, "under the hand-off that started it");
  // 极简: no line between Bots; Dev's row is one status line (where it opened), the board's step
  // when the task is on the board, else the record; the answer to the user's @, the report and the file show.
  const board = [{ id: "t1", steps: [
    { id: "g-dev", kind: "group", roomId: "r1", botId: "dev", name: "Dev", row: "passed", by: "m1", duty: "查插件页一直加载", at: 2000, startedAt: 2100, endedAt: 5000, accept: { verdict: "met", line: "原因找到了：缓存" } },
    { id: "g-rev", kind: "group", roomId: "r1", botId: "rev", name: "Review", row: "returned", by: "user", at: 4500 },
    { id: "g-other", kind: "group", roomId: "r2", botId: "dev", row: "working", by: "m1", at: 100 },
  ] }];
  for (const [what, source] of [["the board", board], ["the record", []]]) {
    const lines = roomRowLines(source, GROUP, "r1");
    assert.deepEqual(lines.map((line) => [line.row, line.state]), [["g-dev", "done"]], what);
    const minimal = chatRows(GROUP, [], { brief: {}, rowLines: lines });
    assert.deepEqual(texts(minimal), ["我这边没问题", "查完了：是缓存的问题，清掉就好。"], what);
    const status = minimal.filter((row) => row.type === "rowline");
    assert.equal(status.length, 1, what);
    assert.ok(minimal.indexOf(status[0]) < minimal.findIndex((row) => row.item?.text === "我这边没问题"), `${what}: placed where the row opened`);
    assert.ok(minimal.some((row) => row.type === "files"), `${what}: delivered files show`);
    const t = zhT;
    assert.equal(rowLineText(t, status[0].item, "Dev", 10000), what === "the board" ? "Dev · 查插件页一直加载 · 做完 · 不到 1 分钟" : "Dev · 查插件页为什么一直加载 · 做完 · 不到 1 分钟");
    assert.equal(status[0].item.line, what === "the board" ? "原因找到了：缓存" : "找到原因：缓存");
  }
  // A row at work counts its time and says 在做; one that did not get done says so.
  const t = zhT;
  assert.equal(rowLineText(t, { state: "working", duty: "查日志", startedAt: 0, time: 0 }, "Dev", 5 * 60000), "Dev · 查日志 · 在做 · 5 分钟");
  assert.equal(rowLineText(t, { state: "failed", part: "查日志", startedAt: 0, endedAt: 60000, time: 0 }, "Dev", 0), "Dev · 查日志 · 没做成 · 1 分钟");
  // The duty name is 12 characters at most (§38.4); a longer part is cut.
  assert.equal(rowLineText(t, { state: "done", part: "查插件页为什么一直在加载中呢", startedAt: 0, endedAt: 0, time: 0 }, "Dev", 0), "Dev · 查插件页为什么一直在加载… · 做完 · 不到 1 分钟");
  // Lines from before (no aud) show as written under 极简, with a rewrite kept from before.
  const old = [{ kind: "bot", botId: "dev", name: "Dev", text: "跑了 npm test", time: 1 }];
  assert.deepEqual(texts(chatRows(old, [], { brief: {}, rowLines: [] })), ["跑了 npm test"]);
});

test("工作过程: a row's status line opens that step in the task flow; the desktop board and the phone read the same page", () => {
  const { flowFocusOf } = client.__test;
  assert.deepEqual(flowFocusOf("flow:t1:g-dev"), { taskId: "t1", stepId: "g-dev" });
  assert.equal(flowFocusOf(null), null);
  assert.equal(flowFocusOf("settings"), null);
  assert.equal(typeof client.mobile.flowFocusOf, "function");
  assert.deepEqual(client.mobile.PROCESS_LEVELS, ["detail", "concise", "minimal"]);
});

test("工作方式: the settings row shows the level the host says the Main Bot holds — 少干活 when none was set (2026-11-27), on the desktop and the phone", () => {
  const { botLeadLevel, leadPlace, leadLevel, leadHowKey } = client.__test;
  const roster = (bots, prefs = {}, known = ["lead", "leadStrict", "leadPerBot"]) => ({ mainBotIds: ["m1", "m2"], bots, prefs, prefsKnown: known });
  // A host from now gives every Main Bot the level it holds: none set is 'dispatch'.
  const fresh = roster([{ id: "m1", lead: "dispatch" }, { id: "m2", lead: "auto" }, { id: "b3" }], { lead: "dispatch" });
  assert.equal(leadPlace(fresh), "bot");
  assert.equal(botLeadLevel(fresh, fresh.bots[0]), "dispatch");
  assert.equal(DICTS.zh[`lead.${botLeadLevel(fresh, fresh.bots[0])}`], "少干活");
  assert.equal(leadHowKey(botLeadLevel(fresh, fresh.bots[0])), "lead.how");
  assert.equal(botLeadLevel(fresh, fresh.bots[1]), "auto", "也能干活 the user picked stays");
  assert.equal(DICTS.zh[`lead.${botLeadLevel(fresh, fresh.bots[1])}`], "也能干活");
  assert.equal(botLeadLevel(fresh, fresh.bots[2]), null, "no row on a Bot that is not a Main Bot");
  // The phone draws the same row with the same function.
  assert.equal(client.mobile.botLeadLevel, botLeadLevel);
  // An older host still keeps it per team, where no value is 也能干活: the team row says so.
  const older = roster([{ id: "m1" }], {}, ["lead", "leadStrict"]);
  assert.equal(leadPlace(older), "team");
  assert.equal(leadLevel(older.prefs.lead), "auto");
  assert.equal(botLeadLevel(older, older.bots[0]), null);
});

// ---- 助手的技能（规格 2026-11-27-qiao-bot-skills-view-design.md）：分组、团队页的行、筛选、文案 ----
{
  const { botSkillGroups, teamSkillRows, filterSkillRows, skillGroupsByBot, skillUsersText, generalSkillsText, openSkillUpdates, skillDayText, liveOf, indexRoster, DICTS: dicts, TEAM_VIEW: teamView } = client.__test;
  const tz = (key, vars = {}) => String(dicts.zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ""));
  const skill = (name) => ({ name, kind: "skill", description: `${name} 的说明`, content: `${name} 的正文` });
  const roster = indexRoster({
    bots: [
      { id: "zhou", name: "小周", capabilities: ["weekly-report", "invoice-check", "brand-style", "office-pack", "fs"] },
      { id: "lin", name: "小林", capabilities: ["weekly-report", "office-pack"] },
      { id: "chen", name: "小陈", capabilities: ["brand-style", "ppt-outline"] },
    ],
    capabilities: [
      skill("weekly-report"), skill("invoice-check"), skill("brand-style"), skill("ppt-outline"), skill("crm-export"),
      { name: "office-pack", kind: "pack", items: ["ppt-outline", "fs"] },
      { name: "fs", kind: "mcp" },
    ],
  });
  const live = liveOf({ learnedSkills: { zhou: ["weekly-report", "invoice-check", "gone"], lin: [] } });

  test("技能分组：自己学会的、单独给它的（含能力包带来的）互不重复，MCP 和别的助手学会的不算进来", () => {
    const zhou = botSkillGroups(roster, live, roster.byId.zhou);
    assert.deepEqual(zhou.learned.map((item) => item.name), ["weekly-report", "invoice-check"]);
    assert.deepEqual(zhou.given.map(({ item, pack }) => [item.name, pack]), [["brand-style", null], ["ppt-outline", "office-pack"]]);
    // 小林也有 weekly-report，但不是它学会的：在它的「单独给它的」里。
    const lin = botSkillGroups(roster, live, roster.byId.lin);
    assert.deepEqual(lin.learned, []);
    assert.deepEqual(lin.given.map(({ item, pack }) => [item.name, pack]), [["weekly-report", null], ["ppt-outline", "office-pack"]]);
    // 直接给的和能力包里的同一个技能：算直接给的（能去掉）。
    const chen = botSkillGroups(roster, live, { id: "chen", capabilities: ["office-pack", "ppt-outline"] });
    assert.deepEqual(chen.given.map(({ item, pack }) => [item.name, pack]), [["ppt-outline", null]]);
    // 老宿主没有 learnedSkills：都算单独给的。
    assert.deepEqual(botSkillGroups(roster, liveOf({}), roster.byId.zhou).learned, []);
    // 学会的名单里有、但已经不在它 capabilities 里的不算。
    assert.deepEqual(botSkillGroups(roster, liveOf({ learnedSkills: { chen: ["weekly-report"] } }), roster.byId.chen).learned, []);
  });

  test("团队页的技能行：只列 kind=skill，谁在用、怎么来的；筛选按分段和助手", () => {
    const rows = teamSkillRows(roster, live);
    assert.deepEqual(rows.map((row) => row.item.name), ["brand-style", "invoice-check", "ppt-outline", "weekly-report", "crm-export"]);
    const users = Object.fromEntries(rows.map((row) => [row.item.name, row.users.map((user) => `${user.bot.id}:${user.how}${user.pack ? `:${user.pack}` : ""}`)]));
    assert.deepEqual(users, {
      "brand-style": ["zhou:given", "chen:given"],
      "invoice-check": ["zhou:learned"],
      "ppt-outline": ["zhou:given:office-pack", "lin:given:office-pack", "chen:given"],
      "weekly-report": ["zhou:learned", "lin:given"],
      "crm-export": [],
    });
    const names = (list) => list.map((row) => row.item.name);
    assert.deepEqual(names(filterSkillRows(rows, "all", "")), names(rows));
    assert.deepEqual(names(filterSkillRows(rows, "learned", "")), ["invoice-check", "weekly-report"]);
    assert.deepEqual(names(filterSkillRows(rows, "given", "")), ["brand-style", "ppt-outline", "weekly-report"]);
    assert.deepEqual(names(filterSkillRows(rows, "all", "lin")), ["ppt-outline", "weekly-report"]);
    assert.deepEqual(names(filterSkillRows(rows, "learned", "lin")), []);
    assert.deepEqual(names(filterSkillRows(rows, "given", "zhou")), ["brand-style", "ppt-outline"]);
  });

  test("手机技能页按助手分组：每个助手一组它在用的技能，分段只算那种来路；没人用的放最后", () => {
    const rows = teamSkillRows(roster, live);
    const view = (kind, botId) => skillGroupsByBot(roster, filterSkillRows(rows, kind, botId), kind, botId).map((group) => [group.bot?.id ?? null, group.rows.map((row) => row.item.name)]);
    assert.deepEqual(view("all", ""), [
      ["zhou", ["brand-style", "invoice-check", "ppt-outline", "weekly-report"]],
      ["lin", ["ppt-outline", "weekly-report"]],
      ["chen", ["brand-style", "ppt-outline"]],
      [null, ["crm-export"]],
    ].sort((a, b) => (a[0] === null) - (b[0] === null) || roster.bots.findIndex((bot) => bot.id === a[0]) - roster.bots.findIndex((bot) => bot.id === b[0])));
    assert.deepEqual(view("learned", ""), [["zhou", ["invoice-check", "weekly-report"]]]);
    assert.deepEqual(view("given", "lin"), [["lin", ["ppt-outline", "weekly-report"]]]);
    assert.deepEqual(view("learned", "lin"), []);
  });

  test("技能的文案：谁在用、通用技能那一行、哪天更新；只认没撤销的最近一次更新", () => {
    const rows = teamSkillRows(roster, live);
    const usersOf = (name) => rows.find((row) => row.item.name === name).users;
    assert.equal(skillUsersText(tz, usersOf("crm-export")), "没有助手在用");
    assert.equal(skillUsersText(tz, usersOf("weekly-report")), "小周、小林");
    assert.equal(skillUsersText(tz, usersOf("ppt-outline")), "3 个助手");
    assert.equal(generalSkillsText(tz, { personal: [skill("a"), skill("b")], team: [], builtin: [skill("office")] }), "个人 2 · 自带 1");
    assert.equal(generalSkillsText(tz, { personal: [], team: [], builtin: [] }), "");
    const now = new Date(2026, 10, 27, 15).getTime();
    assert.equal(skillDayText(tz, now - 3600e3, now), "今天");
    assert.equal(skillDayText(tz, now - 864e5, now), "昨天");
    assert.equal(skillDayText(tz, new Date(2026, 10, 20, 9).getTime(), now), "11月20日");
    const updates = openSkillUpdates(liveOf({ skillUpdates: { zhou: [
      { id: "u1", kind: "skill-update", name: "weekly-report", at: 1 },
      { id: "u2", kind: "skill-update", name: "weekly-report", at: 5 },
      { id: "u3", kind: "skill-update", name: "invoice-check", at: 9, undone: true },
    ] } }), "zhou");
    assert.deepEqual([...updates].map(([name, entry]) => [name, entry.id]), [["weekly-report", "u2"]]);
  });

  test("「助手和设置」的技能标签在群聊后面，中英文都有技能的文案", () => {
    const source = readFileSync(CLIENT, "utf8");
    assert.match(source, /const TEAM_TABS = \["bots", "rooms", "skills", "schedules"/);
    assert.equal(teamView, "team");
    for (const key of Object.keys(dicts.zh).filter((key) => key.startsWith("skills."))) assert.equal(typeof dicts.en[key], "string", key);
    assert.equal(dicts.en["team.tab.skills"], "Skills");
  });

  test("技能的写操作走宿主的 skill-* 接口，做完重读团队", async () => {
    const calls = [];
    const team = createTeam({ call: async (endpoint, payload) => { calls.push([endpoint, payload]); return endpoint === "state" ? { revision: 1, bots: [] } : { ok: true }; }, feed: () => () => {}, every: () => () => {} });
    await team.actions.skillAttach("zhou", "brand-style", false);
    await team.actions.skillCreate({ name: "x", description: "d", content: "c" });
    await team.actions.skillDelete("x");
    await team.actions.skillsGeneral();
    assert.deepEqual(calls.filter(([endpoint]) => endpoint !== "state"), [
      ["skill-attach", { botId: "zhou", name: "brand-style", attached: false }],
      ["skill-create", { name: "x", description: "d", content: "c" }],
      ["skill-delete", { name: "x" }],
      ["skills-general", undefined],
    ]);
    assert.ok(calls.filter(([endpoint]) => endpoint === "state").length >= 3, "each change reads the team again");
  });
}

test("composer undo restores the exact draft before submission and keeps chats independent", () => {
  const { createComposerSends } = client.__test;
  const timers = new Map();
  let serial = 0;
  const sends = createComposerSends((run, delay) => {
    assert.equal(delay, 1500);
    timers.set(++serial, run);
    return serial;
  }, (id) => timers.delete(id));
  const delivered = [];
  const draft = { text: "   原文  ", quote: "引用", uploads: [{ name: "photo.png" }] };
  const other = { text: "群聊", quote: null, uploads: [] };

  assert.equal(sends.queue("bot:a", draft, () => delivered.push("private")), true);
  assert.equal(sends.queue("bot:a", other, () => delivered.push("duplicate")), false);
  assert.equal(sends.queue("room:b", other, () => delivered.push("group")), true);
  assert.deepEqual(delivered, []);
  const preview = sends.preview("bot:a");
  assert.equal(preview.text, "> 引用\n\n原文");
  assert.equal(preview.uploads, draft.uploads);
  assert.equal(preview.undoableSend, true);
  assert.equal(sends.preview("bot:a"), preview);
  const row = client.__test.chatRows([], [preview]).find((row) => row.type === "message");
  assert.equal(row.pending, true);
  assert.equal(row.item, preview);
  assert.equal(sends.undo("bot:a"), draft);
  assert.equal(sends.preview("bot:a"), null);
  assert.equal(sends.get("bot:a"), null);
  assert.equal(timers.has(1), false);
  assert.equal(sends.get("room:b"), other);
  timers.get(2)();
  assert.deepEqual(delivered, ["group"]);
  assert.equal(sends.undo("room:b"), null);
});

test("composer drop references folders and keeps regular files on the upload path", () => {
  const { composerDrop } = client.__test;
  const folder = { name: "云栖 空港" };
  const file = { name: "notes.txt" };
  const item = { webkitGetAsEntry: () => ({ isDirectory: true, name: folder.name }) };
  const path = "/Users/me/云栖 空港";
  const bridge = {
    pathFor: ({ name }) => name === folder.name ? path : "",
    directoryFor: ({ name }) => name === folder.name ? path : "",
  };
  assert.deepEqual(composerDrop({ files: [folder, file], items: [item] }, bridge), { files: [file], paths: [path], error: null });
  assert.deepEqual(composerDrop({ files: [folder, file] }, bridge), { files: [file], paths: [path], error: null });
  assert.deepEqual(composerDrop({ files: [file], items: [item] }, bridge), { files: [file], paths: [path], error: null });
  assert.deepEqual(composerDrop({ files: [folder, file], items: [item] }), {
    files: [file], paths: [], error: { key: "composer.folderUnavailable", params: { name: folder.name } },
  });
});

test("composer folder chips are sent as quoted paths after the text, other uploads unchanged", () => {
  const { folderText } = client.__test;
  const file = { key: "u2", kind: "file", name: "a.txt" };
  const uploads = [{ key: "u1", kind: "folder", path: "/Users/me/项目 A", name: "项目 A" }, file];
  assert.deepEqual(folderText("看看这个", uploads), { text: '看看这个\n"/Users/me/项目 A"', uploads: [file] });
  assert.deepEqual(folderText("", uploads.slice(0, 1)), { text: '"/Users/me/项目 A"', uploads: [] });
  assert.deepEqual(folderText("hi", [file]), { text: "hi", uploads: [file] });
});

test("editing a user bubble opens an inline editor and sends edited text as a new message", async () => {
  const state = [];
  let cursor = 0;
  const { EditUserMessage } = loadClient({
    useState: (initial) => {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => { state[index] = value; }];
    },
    createElement: (type, props, ...children) => ({ type, props, children })
  }).__test;
  const sent = [];
  const props = { t: (key) => key, item: { time: 1, text: "> 原引用\n\n原消息" }, chat: { send: (...args) => sent.push(args) } };
  const render = () => { cursor = 0; return EditUserMessage(props); };
  const bubble = render();
  const [edit, time] = bubble.children[1].children;
  // 编辑按钮是 qiao-ui 的小号 IconButton：名字在 label 上（组件转成 aria-label 和提示）。
  assert.equal(edit.props.label, "chat.editAsNew");
  assert.equal(time.props.className, "qbt-sent");
  edit.props.onClick();
  const editor = render();
  assert.equal(editor.type, "form");
  assert.equal(editor.children[0].props.value, props.item.text);
  editor.children[0].props.onChange({ target: { value: "> 原引用\n\n改过的消息" } });
  await render().props.onSubmit({ preventDefault() {} });
  assert.deepEqual(sent, [["> 原引用\n\n改过的消息", []]]);
  assert.equal(render().type, "div");
});

test("the send button shows the undoable bubble even while chat history is loading, and Escape removes it", () => {
  const states = new Map();
  let key, index;
  const { Composer, ChatScroll } = loadClient({
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => {
      const list = states.get(key) ?? [];
      states.set(key, list);
      const slot = index++;
      if (!(slot in list)) list[slot] = typeof initial === "function" ? initial() : initial;
      return [list[slot], (update) => { list[slot] = typeof update === "function" ? update(list[slot]) : update; }];
    },
    useRef: (initial) => ({ current: initial }),
    useMemo: (calculate) => calculate(),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useCallback: (callback) => callback
  }, () => {}).__test;
  const sent = [];
  const t = (value) => value;
  const draftKey = "bot:send-preview";
  const roster = { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} };
  const bot = { id: "send-preview", name: "Bot" };
  const composer = () => {
    key = "composer";
    index = 0;
    return Composer({ t, name: bot.name, draftKey, onSend: (...args) => sent.push(args) });
  };
  const transcript = () => {
    key = "transcript";
    index = 0;
    return ChatScroll({
      t, bot, quoting: { draftKey }, chat: {},
      env: { markdownLabels: () => ({}), team: { roster } },
      state: { items: [], pending: [], loading: true, sessionId: null, cursor: null }
    });
  };
  function find(node, match) {
    if (Array.isArray(node)) return node.map((child) => find(child, match)).find(Boolean);
    if (node === null || typeof node !== "object") return undefined;
    return match(node) ? node : find(node.children, match);
  }
  const textarea = (view) => find(view, (node) => node.type === "textarea");
  const bubble = (view) => find(view, (node) => node.props?.row?.item?.undoableSend);
  textarea(composer()).props.onChange({ target: { value: "待撤回", selectionStart: 3 } });
  find(composer(), (node) => node.props?.className === "qbt-send").props.onClick();
  try {
    assert.equal(bubble(transcript())?.props.row.item.text, "待撤回");
    assert.deepEqual(sent, []);
  } finally {
    textarea(composer()).props.onKeyDown({ key: "Escape", nativeEvent: {}, preventDefault() {}, stopPropagation() {} });
  }
  assert.equal(bubble(transcript()), undefined);
  assert.equal(textarea(composer()).props.value, "待撤回");
  assert.deepEqual(sent, []);
});

// 助手侧栏（2026-11-28，kb design/qiao-bot-detail-panel）：「任务」标签按天分组、「当天整理」那一行、预定任务。
test("panelDays: this Bot's tasks by day, running first today, the day's tidy first in a past day, a week only", () => {
  const { panelDays, tidyDayStart } = client.__test;
  const at = (day, hour) => new Date(2026, 10, day, hour, 0).getTime();
  const now = at(28, 15);
  const board = [
    { id: "r1", ask: "回邮件", origin: { botId: "b1" }, at: at(28, 9), members: [{ botId: "b1", state: "working" }] },
    { id: "r2", ask: "别人的", origin: { botId: "b2" }, at: at(28, 10), members: [{ botId: "b2", state: "working" }] },
    { id: "r3", ask: "后来的", origin: { botId: "m1" }, at: at(28, 11), members: [{ botId: "m1", state: "done" }, { botId: "b1", state: "working" }] },
  ];
  const done = [
    { id: "d1", done: true, ask: "看邮件", origin: { botId: "b1" }, closedAt: at(28, 9), members: [] },
    { id: "d2", done: true, ask: "截图", origin: { botId: "m1" }, closedAt: at(27, 21), members: [{ botId: "b1", state: "done" }] },
    { id: "d3", done: true, ask: "发消息", origin: { botId: "b1" }, closedAt: at(27, 22), members: [] },
    { id: "d3", done: true, ask: "发消息（推送里那份）", origin: { botId: "b1" }, closedAt: at(27, 22), members: [] },
    { id: "d4", done: true, ask: "别人的", origin: { botId: "b2" }, closedAt: at(27, 20), members: [{ botId: "b2" }] },
    { id: "d5", done: true, ask: "太早", origin: { botId: "b1" }, closedAt: at(18, 9), members: [] },
  ];
  const tidies = [{ day: "2026-11-27", at: at(28, 1), files: [] }, { day: "2026-11-25", at: at(26, 2), files: [] }, { day: "2026-11-10", at: at(11, 1), files: [] }, { day: "nonsense" }];
  const days = panelDays({ board, done, tidies, botId: "b1", now });
  assert.deepEqual(days.map((entry) => entry.day), [at(28, 0), at(27, 0), at(25, 0)]);
  const ids = (entry) => entry.items.map((item) => item.kind === "tidy" ? `tidy:${item.tidy.day}` : `${item.running ? "run" : "done"}:${item.item.id}`);
  assert.deepEqual(ids(days[0]), ["run:r3", "run:r1", "done:d1"]);
  assert.deepEqual(ids(days[1]), ["tidy:2026-11-27", "done:d3", "done:d2"], "the tidy first; one row per task id");
  assert.deepEqual(ids(days[2]), ["tidy:2026-11-25"], "a day with only a tidy still shows");
  assert.equal(tidyDayStart("2026-11-27"), at(27, 0));
  assert.ok(Number.isNaN(tidyDayStart("../x")));
  assert.deepEqual(panelDays({ board: [], done: [], tidies: [], botId: "b1", now }), []);
});

test("panelRowState: the panel spins only while this Bot itself works on the task (card says 空闲 otherwise)", () => {
  const { panelRowState } = client.__test;
  const row = (members, botId = "b1") => panelRowState({ id: "r", origin: { botId: "b1" }, members }, botId).tone;
  assert.equal(row([{ botId: "b1", lead: true, state: "working" }]), "run");
  assert.equal(row([{ botId: "b1", lead: true, state: "background" }]), "run");
  assert.equal(row([{ botId: "b1", lead: true, state: "waiting", jobs: 2 }]), "run", "a background job counts as at work");
  assert.equal(row([{ botId: "b1", lead: true, state: "waiting" }, { botId: "b2", state: "working" }]), "wait", "handed out, waiting on b2");
  assert.equal(row([{ botId: "m1", lead: true, state: "working" }, { botId: "b1", state: "done" }]), "wait", "its part is handed back");
  assert.equal(row([{ botId: "b2", lead: true, state: "working" }]), "wait", "only started in its chat");
  assert.equal(row([{ botId: "b1", lead: true, state: "waiting" }, { botId: "b2", state: "waiting-user" }]), "need");
  assert.equal(panelRowState({ members: [{ botId: "b1", state: "done" }] }, "b1").own.state, "done");
});

test("the day tidy line, the day titles and the scheduled tasks of the panel", () => {
  const { tidySummary, panelDayLabel, botSchedules, scheduleLine } = client.__test;
  const t = (key, params = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  const en = (key, params = {}) => DICTS.en[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  assert.equal(tidySummary(t, { done: 4, left: 2, files: [{}, {}] }), "做完 4 件，停在半路 2 件；准备了 2 份材料");
  assert.equal(tidySummary(t, { done: 3, left: 0, files: [] }), "做完 3 件");
  assert.equal(tidySummary(t, { files: [{}] }), "准备了 1 份材料");
  assert.equal(tidySummary(t, { files: [] }), "整理了这天做过的事");
  assert.equal(tidySummary(en, { done: 1, left: 1, files: [{}] }), "1 done, 1 left half-way; 1 materials prepared");
  const now = new Date(2026, 10, 28, 15).getTime();
  assert.equal(panelDayLabel(t, new Date(2026, 10, 28).getTime(), now), "今天");
  assert.equal(panelDayLabel(t, new Date(2026, 10, 27).getTime(), now), "11月27日");
  const iso = (day, hour) => new Date(2026, 10, day, hour).toISOString();
  const tasks = [
    { id: "a", botId: "b1", title: "周报", kind: "weekly", weekdays: [1], time: "10:00", status: "active", scheduledAt: iso(30, 10) },
    { id: "b", botId: "b1", title: "看邮件", kind: "daily", time: "09:00", status: "active", scheduledAt: iso(29, 9) },
    { id: "c", botId: "b1", title: "停了的", kind: "daily", time: "08:00", status: "paused", scheduledAt: iso(29, 8) },
    { id: "d", botId: "b2", title: "别人的", kind: "daily", time: "07:00", status: "active", scheduledAt: iso(29, 7) },
    { id: "e", botId: "b1", title: "日报", kind: "at", status: "active", scheduledAt: iso(28, 18) },
  ];
  assert.deepEqual(botSchedules(tasks, "b1", now).map((task) => task.id), ["e", "b", "a", "c"]);
  assert.equal(scheduleLine(t, tasks[4], now), "今天 18:00");
  assert.equal(scheduleLine(t, tasks[1], now), whenText(t, tasks[1]));
  assert.match(scheduleLine(t, tasks[2], now), /已停用$/);
});

// 侧栏默认开着，关过就记住（所有助手一个偏好，ui-prefs 的 botPanel），第一次关上时提示怎么重新打开（用户 2026-11-28）。
test("the Bot panel preference: open by default, remembered when closed, the reopen hint only the first time, narrow pages not auto-opened", () => {
  const { panelPrefOf, panelAutoOpen, panelPrefAfter, createPanelPref, PANEL_AUTO_MIN_WIDTH, PANEL_HINT_MS } = client.__test;
  assert.deepEqual(panelPrefOf(undefined), { open: true, hinted: false });
  assert.deepEqual(panelPrefOf({ open: false }), { open: false, hinted: false });
  assert.equal(panelAutoOpen(undefined, 1100), true);
  assert.equal(panelAutoOpen({ open: false }, 1100), false);
  assert.equal(panelAutoOpen({ open: true }, PANEL_AUTO_MIN_WIDTH - 1), false, "too narrow: not opened");
  assert.equal(panelAutoOpen({ open: true }, PANEL_AUTO_MIN_WIDTH), true);
  assert.equal(PANEL_HINT_MS, 4000);
  // First close: closed, hinted, show the bubble; the next close shows none; opening flips back to open.
  const first = panelPrefAfter({ open: true, hinted: false }, false);
  assert.deepEqual(first, { pref: { open: false, hinted: true }, hint: true });
  assert.deepEqual(panelPrefAfter(first.pref, true), { pref: { open: true, hinted: true }, hint: false });
  assert.deepEqual(panelPrefAfter({ open: true, hinted: true }, false), { pref: { open: false, hinted: true }, hint: false });

  // The store: localStorage caches it within a launch, ui-prefs holds it across launches.
  const map = new Map();
  const storage = { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) };
  const saved = [];
  const pref = createPanelPref({ storage, onSet: (value) => saved.push(value) });
  assert.deepEqual(pref.getSnapshot(), { open: true, hinted: false }, "a new launch: empty localStorage, open");
  pref.adopt({ open: false, hinted: true });
  assert.deepEqual(pref.getSnapshot(), { open: false, hinted: true }, "the saved choice wins at launch");
  assert.deepEqual(saved, [], "adopting does not write back");
  pref.set({ open: true, hinted: true });
  assert.deepEqual(saved, [{ open: true, hinted: true }]);
  assert.deepEqual(JSON.parse(map.get("qiao.bot.panel")), { open: true, hinted: true });
  pref.set({ open: true, hinted: true });
  assert.equal(saved.length, 1, "no write when nothing changed");
  pref.adopt({ open: false, hinted: true });
  assert.equal(pref.getSnapshot().open, true, "a late load does not undo what the user just did");
  assert.deepEqual(createPanelPref({ storage }).getSnapshot(), { open: true, hinted: true }, "the same launch reads the cache");
  assert.deepEqual(createPanelPref({ storage: { getItem: () => "{bad" } }).getSnapshot(), { open: true, hinted: false });
  assert.equal(DICTS.zh["panel.reopenHint"], "点这里可以重新打开");
  assert.equal(DICTS.en["panel.reopenHint"], "Click here to open it again");
});

// 新用户（2026-11-28）：「任务」标签里什么都没有时不自动开侧栏，免得一个空侧栏挤着开场说明。
test("panelAutoDecision: auto-open only with something in the 任务 tab; wait while loading; never when closed or narrow", () => {
  const { panelAutoDecision, PANEL_AUTO_MIN_WIDTH } = client.__test;
  const now = new Date(2026, 10, 28, 15).getTime();
  const empty = { schedules: [], done: [], tidies: [] };
  const base = { pref: { open: true, hinted: false }, width: 1160, board: [], botId: "b1", now };
  assert.equal(panelAutoDecision({ ...base, content: empty }), "closed", "a new user: nothing to show");
  assert.equal(panelAutoDecision({ ...base, content: null }), "wait", "still loading: neither open nor close");
  assert.equal(panelAutoDecision({ ...base, content: { ...empty, schedules: [{ id: "s", botId: "b1", status: "active", kind: "daily", scheduledAt: new Date(now + 36e5).toISOString() }] } }), "open");
  assert.equal(panelAutoDecision({ ...base, content: { ...empty, schedules: [{ id: "s", botId: "b2" }] } }), "closed", "another Bot's schedule does not count");
  assert.equal(panelAutoDecision({ ...base, content: { ...empty, done: [{ id: "d", done: true, origin: { botId: "b1" }, closedAt: now - 2 * 864e5, members: [] }] } }), "open");
  assert.equal(panelAutoDecision({ ...base, content: { ...empty, done: [{ id: "d", done: true, origin: { botId: "b1" }, closedAt: now - 20 * 864e5, members: [] }] } }), "closed", "older than the week shown");
  assert.equal(panelAutoDecision({ ...base, content: empty, board: [{ id: "r", origin: { botId: "b1" }, at: now, members: [{ botId: "b1", state: "working" }] }] }), "open", "running now");
  assert.equal(panelAutoDecision({ ...base, content: empty, board: [{ id: "d", done: true, origin: { botId: "b1" }, closedAt: now - 6e5, members: [] }] }), "open", "done, still in the live board");
  assert.equal(panelAutoDecision({ ...base, content: { ...empty, tidies: [{ day: "2026-11-27", files: [] }] } }), "open");
  const full = { ...empty, tidies: [{ day: "2026-11-27", files: [] }] };
  assert.equal(panelAutoDecision({ ...base, pref: { open: false, hinted: true }, content: full }), "closed", "the user closed it: never");
  assert.equal(panelAutoDecision({ ...base, pref: { open: false }, content: null }), "closed", "closed needs no loading");
  assert.equal(panelAutoDecision({ ...base, width: PANEL_AUTO_MIN_WIDTH - 1, content: full }), "closed");
});

// 侧栏宽度可以拖（用户 2026-11-28）：存在 botPanel.width，按窗口夹；自动打开按存的宽度看聊天还剩多宽。
test("the panel width: clamped to 320..480 and to leave the chat 360px; saved with the preference; auto-open by the saved width", () => {
  const { panelWidthClamp, panelSavedWidth, panelPrefOf, panelPrefAfter, panelAutoOpen, createPanelPref, PANEL_WIDTH, PANEL_CHAT_MIN } = client.__test;
  assert.deepEqual(PANEL_WIDTH, { initial: 360, min: 320, max: 480 });
  assert.equal(PANEL_CHAT_MIN, 360);
  assert.equal(panelWidthClamp(undefined, 1400), 360);
  assert.equal(panelWidthClamp(420, 1400), 420);
  assert.equal(panelWidthClamp(1100, 1600), 480, "never above 480 (user 12-03)");
  assert.equal(panelWidthClamp(460, 780), 420, "the chat keeps 360");
  assert.equal(panelWidthClamp(700, 900), 480, "a mid-size page: the whole range (320–480)");
  const { panelOverlays } = client.__test;
  assert.equal(panelOverlays(360, 1200), false, "wide: side by side");
  assert.equal(panelOverlays(320, 680), false, "exactly 360 left for the chat");
  assert.equal(panelOverlays(320, 640), true, "minimum window: the panel floats over the chat");
  assert.equal(panelOverlays(320, 0), false, "not measured yet");
  assert.equal(panelWidthClamp(200, 1400), 320);
  assert.equal(panelWidthClamp(700, 600), 320, "too narrow: the minimum still");
  assert.equal(panelWidthClamp(1100, 0), 480, "page not measured yet: only the fixed bounds");
  // 拖动上限（原来误用 panelWidthClamp(Infinity) 得到 360，拖不动）。
  const { panelWidthMax } = client.__test;
  assert.equal(panelWidthMax(1176), 480);
  assert.equal(panelWidthMax(780), 420);
  assert.equal(panelWidthMax(1600), 480);
  assert.equal(panelWidthMax(600), 320);
  assert.equal(panelWidthMax(0), 480);
  assert.equal(panelSavedWidth(400), 400);
  for (const bad of [279, 1201, 400.5, "400", null]) assert.equal(panelSavedWidth(bad), null);
  assert.deepEqual(panelPrefOf({ open: true, width: 480 }), { open: true, hinted: false, width: 480 });
  assert.deepEqual(panelPrefOf({ open: true, width: 5000 }), { open: true, hinted: false });
  // Closing and opening keep the width.
  assert.deepEqual(panelPrefAfter({ open: true, hinted: false, width: 480 }, false).pref, { open: false, hinted: true, width: 480 });
  assert.deepEqual(panelPrefAfter({ open: false, hinted: true, width: 480 }, true).pref, { open: true, hinted: true, width: 480 });
  // Auto-open: the default width keeps the old 860; a wider panel needs a wider page.
  assert.equal(panelAutoOpen({ open: true }, 860), true);
  assert.equal(panelAutoOpen({ open: true }, 859), false);
  assert.equal(panelAutoOpen({ open: true, width: 480 }, 979), false, "480 + 500 > 979");
  assert.equal(panelAutoOpen({ open: true, width: 480 }, 980), true);
  assert.equal(panelAutoOpen({ open: true, width: 600 }, 980), true, "a width saved before the 480 cap counts as 480");
  // The store keeps and saves the width, and a width-only change is a change.
  const map = new Map();
  const saved = [];
  const pref = createPanelPref({ storage: { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) }, onSet: (value) => saved.push(value) });
  pref.set({ open: true, hinted: false, width: 512 });
  assert.deepEqual(saved, [{ open: true, hinted: false, width: 512 }]);
  pref.set({ open: true, hinted: false });
  assert.deepEqual(saved.at(-1), { open: true, hinted: false }, "back to the default width drops it");
  assert.equal(typeof DICTS.en["panel.resize"], "string");
});

// ── 主动推送（qiao-bot 的 qiao/push.js，规格 2026-11-29 §4）────────────────

test("push: cards go into 小巧's chat by time, from the first message read on; new ones are told once, the ones there at open are not", () => {
  const { pushItemsOf, pushAlerts, pushNotifyText, chatRows } = client.__test;
  const live = { push: { items: { m1: [
    { kind: "push", id: "a", at: 100, body: "早的" },
    { kind: "push-consent", id: "c", at: 250, provider: "feishu" },
    { kind: "push", id: "b", at: 300, title: "报价税费口径", body: "之前那版报价里，税费还留着待确认。建议按 13% 算。" },
    { kind: "other", id: "x", at: 300 },
  ] } } };
  const bot = { id: "m1" };
  assert.deepEqual(pushItemsOf(live, bot, { cursor: "x", items: [{ time: 200 }] }).map((row) => [row.kind, row.push.id]), [["pushconsent", "c"], ["push", "b"]]);
  assert.deepEqual(pushItemsOf(live, { id: "b2" }, { cursor: null, items: [] }), []);
  const rows = chatRows([{ kind: "user", time: 200, text: "hi" }], [], { extras: pushItemsOf(live, bot, { cursor: null, items: [] }) });
  assert.deepEqual(rows.filter((row) => row.type === "push" || row.type === "pushconsent").map((row) => row.item.push.id), ["a", "c", "b"]);
  // Notifications: none for what was there when the page opened.
  const first = pushAlerts(null, live.push);
  assert.deepEqual(first.alerts, []);
  const next = pushAlerts(first.known, { items: { m1: [...live.push.items.m1, { kind: "push", id: "d", at: 400, title: "飞书待办过期", body: "9/28 的待办还没关。建议今天切换。" }, { kind: "push", id: "e", at: -2e6 }] } }, 500);
  assert.deepEqual(next.alerts.map((alert) => [alert.botId, alert.item.id]), [["m1", "d"]], "an old card read late is no news");
  assert.equal(pushNotifyText(live.push.items.m1[2]), "报价税费口径 · 之前那版报价里，税费还留着待确认。");
});

test("push: the card has its kicker, body, sources, chips (grey once one is tapped), 有用 / 没用 and, after 没用, the reasons", async () => {
  const state = [];
  let cursor = 0;
  const { PushCard, PushConsentCard } = loadClient({
    useState: (initial) => {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => { state[index] = typeof value === "function" ? value(state[index]) : value; }];
    },
    useRef: (value) => ({ current: value }),
    useEffect: () => {},
    createElement: (type, props, ...children) => ({ type, props, children })
  }).__test;
  const calls = [];
  const env = {
    team: {
      roster: { getSnapshot: () => ({ readOnly: null }), subscribe: () => () => {} },
      actions: {
        pushFeedback: async (...args) => { calls.push(["feedback", ...args]); },
        pushAct: async (...args) => { calls.push(["act", ...args]); },
        pushConsent: async (...args) => { calls.push(["consent", ...args]); },
      },
    },
    markdownLabels: () => ({}),
  };
  const item = { kind: "push", id: "p1", at: 1, body: "事实。建议。", sources: [{ label: "询价公告", url: "https://gov.example/n" }, { label: "坏的", url: "javascript:alert(1)" }], actions: ["帮我拉报价框架", "先看下资质"] };
  const flat = (node) => (node === null || typeof node !== "object" ? [node] : [node, ...(node.children ?? []).flat(Infinity).flatMap(flat)]);
  const find = (tree, test) => flat(tree).filter((node) => node && typeof node === "object" && test(node));
  const render = (value) => { cursor = 0; return PushCard({ t: (key) => key, env, item: value }); };
  let tree = render(item);
  assert.equal(find(tree, (node) => node.props?.className === "qbt-push-kicker").length, 1);
  const links = find(tree, (node) => node.type === "a");
  assert.deepEqual(links.map((node) => node.props.href), ["https://gov.example/n"], "only http(s) links");
  const chips = find(tree, (node) => node.props?.className === "qbt-push-act");
  assert.deepEqual(chips.map((node) => node.children[0]), ["帮我拉报价框架", "先看下资质"]);
  assert.equal(chips[0].props.disabled, false);
  chips[1].props.onClick();
  await settle();
  assert.deepEqual(calls.at(-1), ["act", "p1", 1]);
  // Tapped: the whole group goes grey, the tapped one marked.
  tree = render({ ...item, acted: 1 });
  const grey = find(tree, (node) => node.props?.className === "qbt-push-act");
  assert.ok(grey.every((node) => node.props.disabled === true));
  assert.equal(grey[1].props["data-picked"], "");
  // 没用: the reasons open in place.
  const [, useless] = find(tree, (node) => node.props?.className === "qbt-push-fbb");
  useless.props.onClick();
  await settle();
  assert.deepEqual(calls.at(-1), ["feedback", "p1", "useless"]);
  tree = render({ ...item, feedback: "useless" });
  const reasons = find(tree, (node) => node.props?.className === "qbt-push-reason");
  assert.deepEqual(reasons.map((node) => node.children[0]), ["push.reason.irrelevant", "push.reason.handled", "push.reason.wrong", "push.reason.mute"]);
  reasons[3].props.onClick();
  await settle();
  assert.deepEqual(calls.at(-1), ["feedback", "p1", "reason", "mute"]);
  // Answered: the chips fold away (a tapped one stays), only the picked verdict and reason are left.
  assert.equal(find(tree, (node) => node.props?.className === "qbt-push-act").length, 0);
  tree = render({ ...item, acted: 1, feedback: "useful" });
  assert.deepEqual(find(tree, (node) => node.props?.className === "qbt-push-act").map((node) => node.children[0]), ["先看下资质"]);
  assert.deepEqual(find(tree, (node) => node.props?.className === "qbt-push-fbb").map((node) => node.children[0]), ["push.useful"]);
  tree = render({ ...item, feedback: "useless", reason: "irrelevant" });
  assert.deepEqual(find(tree, (node) => node.props?.className === "qbt-push-fbb").map((node) => node.children[0]), ["push.useless"]);
  assert.deepEqual(find(tree, (node) => node.props?.className === "qbt-push-reason").map((node) => node.children[0]), ["push.reason.irrelevant"]);
  assert.equal(find(tree, (node) => node.props?.className === "qbt-push-reasons").length, 0, "the picked reason sits in the 没用 row");
  assert.equal(find(find(tree, (node) => node.props?.className === "qbt-push-fb")[0], (node) => node.props?.className === "qbt-push-reason").length, 1);
  // The consent card: 好 / 先不.
  cursor = 0;
  const ask = PushConsentCard({ t: (key) => key, env, item: { kind: "push-consent", id: "c1", provider: "feishu", at: 1 } });
  assert.ok(find(ask, (node) => node.props?.className === "qbt-push-ask-btns").length === 1);
});

test("push: on the phone's 小巧 tab the same card takes handlers (chips, feedback) and a kicker with the computer; no team needed", async () => {
  const state = [];
  let cursor = 0;
  const { PushCard } = loadClient({
    useState: (initial) => {
      const index = cursor++;
      if (!(index in state)) state[index] = initial;
      return [state[index], (value) => { state[index] = typeof value === "function" ? value(state[index]) : value; }];
    },
    useRef: (value) => ({ current: value }),
    useEffect: () => {},
    createElement: (type, props, ...children) => ({ type, props, children })
  }).__test;
  const calls = [];
  const handlers = { act: async (index) => { calls.push(["act", index]); }, feedback: async (...args) => { calls.push(["feedback", ...args]); } };
  const item = { id: "p1", body: "事实。", sources: [], actions: ["帮我拉报价框架"], seen: true };
  const flat = (node) => (node === null || typeof node !== "object" ? [node] : [node, ...(node.children ?? []).flat(Infinity).flatMap(flat)]);
  const find = (tree, test) => flat(tree).filter((node) => node && typeof node === "object" && test(node));
  const render = (value) => { cursor = 0; return PushCard({ t: (key) => key, env: {}, item: value, kicker: "主动推送 · 办公室 Mac", handlers }); };
  const tree = render(item);
  const kicker = find(tree, (node) => node.props?.className === "qbt-push-kicker")[0];
  assert.ok(flat(kicker).includes("主动推送 · 办公室 Mac"));
  find(tree, (node) => node.props?.className === "qbt-push-act")[0].props.onClick();
  await settle();
  assert.deepEqual(calls.at(-1), ["act", 0]);
  find(tree, (node) => node.props?.className === "qbt-push-fbb")[1].props.onClick();
  await settle();
  assert.deepEqual(calls.at(-1), ["feedback", "useless"]);
  const reasons = find(render({ ...item, feedback: "useless" }), (node) => node.props?.className === "qbt-push-reason");
  reasons[1].props.onClick();
  await settle();
  assert.deepEqual(calls.at(-1), ["feedback", "reason", "handled"]);
});

test("push: the strings are there in both languages", () => {
  for (const key of ["push.kicker", "push.useful", "push.useless", "push.reason.mute", "push.consent", "push.yes", "push.notNow", "push.title", "push.src.open", "push.src.oa", "push.src.web", "push.connect", "push.focus", "push.focusAdd", "corr.pushOff", "corr.pushLess"]) {
    assert.equal(typeof DICTS.zh[key], "string", key);
    assert.equal(typeof DICTS.en[key], "string", key);
  }
});

test("team settings: the bots are cards; the lead has no hide button, hidden bots sit in the 已隐藏 fold", () => {
  const state = [];
  let cursor = 0;
  const { TeamBots, TeamBotCard, indexRoster: index, liveOf: liveFrom } = loadClient({
    useState: (initial) => {
      const at = cursor++;
      if (!(at in state)) state[at] = typeof initial === "function" ? initial() : initial;
      return [state[at], (value) => { state[at] = typeof value === "function" ? value(state[at]) : value; }];
    },
    useRef: (value) => ({ current: value }),
    useEffect: () => {},
    createElement: (type, props, ...children) => ({ type, props, children })
  }).__test;
  const source = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} });
  const bots = [
    { id: "m1", name: "小巧", instructions: "职责：拆任务、派给大家", model: "qiao/flash", capabilities: ["s1"] },
    { id: "b2", name: "小满", role: "开发", instructions: "改代码、跑测试", createdAt: 1 },
    { id: "b3", name: "云舒", role: "生图", hidden: true, createdAt: 2 }
  ];
  const roster = { ...index({ revision: 1, mainBotIds: ["m1"], bots, rooms: [], models: [{ ref: "qiao/flash", name: "Flash", provider: "qiao" }], capabilities: [{ name: "s1", kind: "skill" }] }), readOnly: null };
  const live = liveFrom({});
  const opened = [];
  let folds = { bots: false, rooms: false, hiddenBots: false };
  const sidebar = { getSnapshot: () => folds, subscribe: () => () => {}, set: (next) => { folds = typeof next === "function" ? next(folds) : next; } };
  const env = { team: { roster: source(roster), live: source(live), actions: {} }, dialog: { set() {} }, sidebar, open: (...args) => opened.push(args) };
  const flat = (node) => (node === null || typeof node !== "object" ? [node] : [node, ...(node.children ?? []).flat(Infinity).flatMap(flat)]);
  const find = (tree, test) => flat(tree).filter((node) => node && typeof node === "object" && test(node));
  const render = () => { cursor = 0; return TeamBots({ t: (key) => key, env }); };
  let tree = render();
  const grids = find(tree, (node) => node.props?.className === "qbt-bot-cards");
  assert.equal(grids.length, 1, "hidden bots stay folded");
  const cards = find(grids[0], (node) => node.type === TeamBotCard);
  assert.deepEqual(cards.map((node) => node.props.bot.id), ["m1", "b2"], "the lead first, hidden bots out of the grid");
  const lead = TeamBotCard(cards[0].props);
  assert.equal(find(lead, (node) => String(node.props?.className).includes("qbt-bot-card-hide")).length, 0, "no hide button on the lead");
  assert.ok(flat(lead).includes("拆任务、派给大家"), "duty is the first line of the instructions");
  assert.equal(find(lead, (node) => node.props?.className === "qbt-bot-card-meta").length, 1);
  const member = TeamBotCard(cards[1].props);
  assert.equal(find(member, (node) => String(node.props?.className).includes("qbt-bot-card-hide")).length, 1);
  assert.equal(find(member, (node) => node.props?.className === "qbt-bot-card-meta").length, 0, "no skills, no model: no footer");
  const describedBy = member.props["aria-describedby"].split(" ");
  assert.equal(describedBy.length, 2, "status and duty described");
  for (const id of describedBy) assert.equal(find(member, (node) => node.props?.id === id).length, 1, id);
  const hides = [];
  const busyCard = TeamBotCard({ ...cards[1].props, busy: true, onHide: (value) => hides.push(value) });
  const busyHide = find(busyCard, (node) => String(node.props?.className).includes("qbt-bot-card-hide"))[0];
  assert.equal(busyHide.props.disabled, undefined, "stays focusable while busy");
  assert.equal(busyHide.props["aria-disabled"], true);
  busyHide.props.onClick({ stopPropagation() {} });
  assert.deepEqual(hides, [], "no second save while one runs");
  member.props.onKeyDown({ key: "Enter", target: 1, currentTarget: 1, preventDefault() {} });
  assert.deepEqual(opened.at(-1), ["b2", "settings"]);
  const fold = find(tree, (node) => node.props?.className === "qbt-bot-cards-fold")[0];
  assert.equal(fold.props["aria-expanded"], false);
  fold.props.onClick();
  assert.equal(folds.hiddenBots, true, "the fold is remembered with the sidebar folds");
  tree = render();
  const hidden = find(tree, (node) => node.props?.className === "qbt-bot-cards" && node.props["data-hidden"] === "")[0];
  assert.deepEqual(find(hidden, (node) => node.type === TeamBotCard).map((node) => node.props.bot.id), ["b3"]);
  // Read-only (another computer, phone): no hide buttons at all.
  const ro = TeamBotCard({ ...find(hidden, (node) => node.type === TeamBotCard)[0].props, canHide: false });
  assert.equal(find(ro, (node) => String(node.props?.className).includes("qbt-bot-card-hide")).length, 0);
});

// 2026-12-03 布局跳动审计第 1 项：单张图读完前先占它读完后的大小。
test("单张图还在取的时候按宽高先占位，不知道大小时照旧用 CSS 的框", () => {
  const { imageBox } = client.__test;
  assert.equal(imageBox({}, 280, 280, true), undefined);
  assert.equal(imageBox({ width: 0, height: 10 }, 280, 280, true), undefined);
  // 小图：原大。
  assert.deepEqual(imageBox({ width: 200, height: 100 }, 280, 280, true), { width: "200px", maxWidth: "100%", aspectRatio: "200 / 100" });
  // 宽图缩到 280 宽。
  assert.deepEqual(imageBox({ width: 1120, height: 560 }, 280, 280, true), { width: "280px", maxWidth: "100%", aspectRatio: "280 / 140" });
  // 竖图：用户发的裁成 280 高，助手交的整张缩进 360 高以内。
  assert.deepEqual(imageBox({ width: 1000, height: 2000 }, 280, 280, true), { width: "280px", maxWidth: "100%", aspectRatio: "280 / 280" });
  assert.deepEqual(imageBox({ width: 1000, height: 2000 }, 280, 360, false), { width: "180px", maxWidth: "100%", aspectRatio: "180 / 360" });
});

// 2026-12-03 布局跳动审计第 2 项：行 key 不带下标。
test("行 key 和位置无关：上面读进更早的一页、插进「已记住」，下面的行 key 不变；待发的落进记录沿用它的 key", () => {
  const { settledPending } = client.__test;
  const at = Date.UTC(2026, 11, 3, 1, 0);
  const min = 60e3;
  const later = [
    { kind: "user", text: "做周报", seq: 3, time: at + 10 * min },
    { kind: "bot", text: "好", seq: 4, time: at + 11 * min },
    { kind: "bot", text: "做好了", seq: 5, time: at + 30 * min, step: true },
    { kind: "bot", text: "发你了", seq: 6, time: at + 31 * min },
  ];
  const earlier = [{ kind: "user", text: "早", seq: 1, time: at }, { kind: "bot", text: "早上好", seq: 2, time: at + min }];
  const keysOf = (rows, items) => new Map(rows.filter((row) => row.item && items.includes(row.item)).map((row) => [row.item, row.key]));
  const before = keysOf(chatRows(later), later);
  const paged = chatRows([...earlier, ...later], [], { memory: { at: at + 5 * min, text: "用户叫小王" } });
  assert.deepEqual(keysOf(paged, later), before, "rows below keep their keys");
  assert.equal(paged.find((row) => row.type === "memory").key, `memory:${at + 5 * min}`);
  // 每一段 seq 从头数：同一个 seq 在两段里 key 也不同。
  const parts = chatRows([{ kind: "user", text: "旧", seq: 3, time: 100 }, { kind: "divider", time: 150 }, { kind: "user", text: "新", seq: 3, time: 200 }]);
  assert.equal(new Set(parts.map((row) => row.key)).size, parts.length);
  // 没有 seq 和时间、一模一样的两条：加后缀，仍然唯一。
  const same = chatRows([{ kind: "event", role: "x" }, { kind: "event", role: "x" }]);
  assert.equal(new Set(same.map((row) => row.key)).size, same.length);
  // 待发 → 进了记录：同一个 key。
  const entry = { kind: "user", text: "再改改", time: at + 40 * min };
  const pendingKey = chatRows(later, [entry]).at(-1).key;
  const sent = { kind: "user", text: "再改改", seq: 7, time: at + 40 * min + 900 };
  assert.deepEqual(settledPending([entry], [sent]), []);
  const landed = chatRows([...later, sent]);
  assert.equal(landed.find((row) => row.item === sent).key, pendingKey);
  // 过程那一行（steps）也不带下标。
  const steps = chatRows(later, [], { fold: true, concise: true });
  const stepKey = steps.find((row) => row.type === "steps")?.key;
  assert.ok(stepKey);
  assert.equal(chatRows([...earlier, ...later], [], { fold: true, concise: true }).find((row) => row.type === "steps").key, stepKey);
});

// 2026-12-03 布局跳动审计第 3 项：不贴底时按看着的那一行放回原处。
test("锚点选可见区里第一条整个在里面的行，没有就选跨着顶边的；放回去要补的量", () => {
  const { anchorPick, anchorShift } = client.__test;
  const rows = [{ top: -300, bottom: -100 }, { top: -100, bottom: 40 }, { top: 40, bottom: 200 }, { top: 200, bottom: 900 }];
  const at = (list) => (i) => list[i];
  assert.equal(anchorPick(rows.length, at(rows), 0, 600), 2, "the first row starting in view, not the one crossing the top edge");
  // 一行比一屏还高、下一行在可见区下面：用跨着顶边的那行。
  const tall = [{ top: -500, bottom: 900 }, { top: 900, bottom: 1000 }];
  assert.equal(anchorPick(tall.length, at(tall), 0, 600), 0);
  // 不算的行（「加载更早的消息」）和高 0 的跳过；被标题栏盖住的那截不算可见。
  const skip = [null, { top: 10, bottom: 10 }, { top: 20, bottom: 80 }, { top: 80, bottom: 300 }];
  assert.equal(anchorPick(skip.length, at(skip), 0, 600), 2);
  assert.equal(anchorPick(skip.length, at(skip), 50, 600), 3);
  assert.equal(anchorPick(0, at([]), 0, 600), -1);
  // 上面读进了一页（行往下挪了 800）：scrollTop 加 800。
  assert.equal(anchorShift(40, 840, 0), 800);
  // 上面的横幅出来，滚动区顶边下来 36、行跟着下来 36（离页面顶边多了 36）：补 36，内容在屏幕上不动。
  assert.equal(anchorShift(40 + 0, 76, 0), 36);
  // 读的途中底部又多了内容：不影响（只看锚点那行）。用户在记下以后又滚了 120（行上去了 120）：不往回拉。
  assert.equal(anchorShift(40, -80, 0, 120), 0);
  assert.equal(anchorShift(40, 720, 0, 120), 800);
});

// 2026-12-03 布局跳动审计第 4 项：「已记住」行和流式去重。
test("「已记住」这次打开期间见过的都留着；新的一来旧的那行不消失", () => {
  const { memoryNewsSeen } = client.__test;
  const first = { at: 1000, text: "用户叫小王" };
  const second = { at: 5000, text: "周报每周五交" };
  let list = memoryNewsSeen([], first);
  assert.equal(memoryNewsSeen(list, first), list, "the same news: unchanged");
  assert.equal(memoryNewsSeen(list, undefined), list);
  list = memoryNewsSeen(list, second);
  assert.deepEqual(list, [first, second]);
  const fixed = { at: 5000, text: "周报每周五下午交" };
  assert.deepEqual(memoryNewsSeen(list, fixed), [first, fixed]);
  const rows = chatRows([{ kind: "user", text: "早", time: 500 }, { kind: "bot", text: "早上好", time: 2000 }, { kind: "user", text: "周报", time: 6000 }], [], { memory: list });
  assert.deepEqual(rows.filter((row) => row.type === "memory").map((row) => row.key), ["memory:1000", "memory:5000"]);
  // 单个对象照旧能用。
  assert.equal(chatRows([], [], { memory: first }).filter((row) => row.type === "memory").length, 1);
});

test("正在写的回复和上一条用户消息以来说过的话一样时不显示，落进记录那一下不会整条消失", () => {
  const { repliesSince, streamRepeats } = client.__test;
  const report = "周报已经整理好了，放在工作文件夹里的周报.docx，请查收。";
  const items = [
    { kind: "user", text: "整理周报", time: 1 },
    { kind: "bot", text: report, time: 2 },
    { kind: "files", files: [], time: 3 },
  ];
  const said = repliesSince(items);
  assert.deepEqual(said, [report]);
  assert.equal(streamRepeats(said, "周报已经"), true, "the start of a line already said waits");
  assert.equal(streamRepeats(said, report), true);
  assert.equal(streamRepeats(said, "周报已经发你了"), false, "different words show");
  assert.equal(streamRepeats(said, "  "), false);
  // 用户说了话就重新算；不到 20 字的不算。
  assert.deepEqual(repliesSince([...items, { kind: "user", text: "再改改", time: 4 }]), []);
  assert.deepEqual(repliesSince([{ kind: "user", text: "x" }, { kind: "bot", text: "好的" }]), []);
  // 复查小 1：和 saidBy 一样只比这个助手的上一句；别的助手说的、更早的那句不算；用户还有待发的消息时不比。
  const other = "我先看一下文件夹里有哪些文件，然后再开始整理周报。";
  assert.deepEqual(repliesSince([{ kind: "user", text: "x" }, { kind: "bot", text: other }, { kind: "bot", text: report }], "b1"), [report]);
  assert.deepEqual(repliesSince([{ kind: "user", text: "x" }, { kind: "bot", text: other, botId: "b2" }], "b1"), []);
  assert.deepEqual(repliesSince([{ kind: "user", text: "x" }, { kind: "bot", text: other, botId: "b1" }], "b1"), [other]);
  assert.equal(streamRepeats(repliesSince([{ kind: "user", text: "x" }, { kind: "bot", text: other }, { kind: "bot", text: report }], "b1"), "我"), false, "an earlier line does not hide a new reply");
  // 复查第 14 项：还在排队的待发消息不算「用户说了话」，和 chatRows 的 saidBy 同一个时点：落进记录的重复那句照样被去掉。
  const queued = [{ kind: "user", text: "再改改", time: 9 }];
  assert.deepEqual(repliesSince(items, null), [report]);
  assert.equal(chatRows([...items, { kind: "bot", text: report, time: 5 }], queued).filter((row) => row.type === "message" && row.item.text === report).length, 1);
  // chatRows 落库后也只显示第一遍：和流式时的规则一致。
  const rows = chatRows([...items, { kind: "bot", text: report, time: 4 }]);
  assert.equal(rows.filter((row) => row.type === "message" && row.item.text === report).length, 1);
});

// 2026-12-03 用户：Bot 干活时，流式气泡换成正式消息那一下还会抖（审计第 13 条）。
test("写完和那条回复落进记录分两次推送到：中间不出现两边都没有的一帧，最多留一秒", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const team = chatTeam([async () => ({ sessionId: "b1-p2", items: [], cursor: null })]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  return settle().then(() => {
    const push = (data) => team.push("stream", { botId: "b1", sessionId: "b1-p2", ...data });
    const frames = [];
    chat.subscribe(() => frames.push(chat.getSnapshot()));
    push({ attemptId: "a1", phase: "start" });
    push({ attemptId: "a1", text: "周报写好了" });
    push({ attemptId: "a1", phase: "end" });
    team.push("message", { botId: "b1", sessionId: "b1-p2", item: item("bot", "周报写好了", 5) });
    const after = frames.slice(frames.findIndex((state) => state.stream?.text === "周报写好了"));
    assert.ok(after.length > 0);
    for (const state of after) assert.ok(state.stream !== null || state.items.some((entry) => entry.text === "周报写好了"), "the reply is on the page in every frame");
    assert.equal(chat.getSnapshot().stream, null);
    // 那条一直没来（比如只说了一句 [PASS]）：一秒后拿掉。没写出字的结束马上拿掉。
    push({ attemptId: "a2", phase: "start" });
    push({ attemptId: "a2", text: "嗯" });
    push({ attemptId: "a2", phase: "end" });
    assert.equal(chat.getSnapshot().stream.ended, true);
    t.mock.timers.tick(999);
    assert.notEqual(chat.getSnapshot().stream, null);
    t.mock.timers.tick(1);
    assert.equal(chat.getSnapshot().stream, null);
    push({ attemptId: "a3", phase: "start" });
    push({ attemptId: "a3", phase: "end" });
    assert.equal(chat.getSnapshot().stream, null);
    stop();
  });
});

// 2026-12-03 布局跳动审计第 5 项：重连 hello 后不再整页换掉往上读进来的历史。
test("私聊重连：最新一页接得上就接上，留着更早的页和 cursor；有缺口或换了段就整页换", async () => {
  const { mergeLatest } = client.__test;
  const same = (a, b) => a.kind === b.kind && a.time === b.time && a.text === b.text;
  const a = item("user", "早", 1), b = item("bot", "早上好", 2), c = item("user", "做周报", 3), d = item("bot", "好", 4);
  assert.deepEqual(mergeLatest([a, b, c, d], [item("user", "做周报", 3), item("bot", "好", 4), item("bot", "做好了", 5)], same).map((x) => x.text), ["早", "早上好", "做周报", "好", "做好了"]);
  assert.equal(mergeLatest([a, b, c, d], [item("bot", "做好了", 5)], same), null, "a gap: replace");
  assert.equal(mergeLatest([a, b, c, d], [item("user", "做周报", 3), item("bot", "改过的", 4)], same), null, "the record changed: replace");
  assert.equal(mergeLatest([], [a], same), null);
  // 同一句出现两次：从最早能整段对上的地方接，不重复。
  const again = [item("user", "继续", 1), item("bot", "好", 2), item("user", "继续", 3)];
  assert.deepEqual(mergeLatest([item("user", "x", 0), ...again], [...again, item("bot", "好的", 4)], same).map((x) => x.time), [0, 1, 2, 3, 4]);

  const team = chatTeam([
    async () => ({ sessionId: "b1-p2", items: [c, d], cursor: { part: 0, before: 3 }, queued: [] }),
    async () => ({ sessionId: "b1-p2", items: [a, b], cursor: null }),
    async () => ({ sessionId: "b1-p2", items: [item("user", "做周报", 3), item("bot", "好", 4), item("bot", "断线时说的", 5)], cursor: { part: 0, before: 3 }, queued: [] }),
    async () => ({ sessionId: "b1-p2", items: [item("bot", "断线时说了很多", 99)], cursor: { part: 0, before: 99 }, queued: [] }),
    async () => ({ sessionId: "b1-p3", items: [item("divider", undefined, 120)], cursor: { part: 1 }, queued: [] }),
  ]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  await chat.loadEarlier();
  await settle();
  assert.deepEqual(chat.getSnapshot().items.map((x) => x.text), ["早", "早上好", "做周报", "好"]);
  const keysBefore = chatRows(chat.getSnapshot().items).map((row) => row.key);
  team.push("hello", {});
  await settle();
  let state = chat.getSnapshot();
  assert.deepEqual(state.items.map((x) => x.text), ["早", "早上好", "做周报", "好", "断线时说的"]);
  assert.equal(state.cursor, null, "earlier pages and their cursor stay");
  assert.deepEqual(chatRows(state.items).map((row) => row.key).slice(0, keysBefore.length), keysBefore, "rows keep their keys");
  // 断线期间说的多过一页：接不上，整页换，不丢。
  team.push("hello", {});
  await settle();
  state = chat.getSnapshot();
  assert.deepEqual(state.items.map((x) => x.text), ["断线时说了很多"]);
  assert.deepEqual(state.cursor, { part: 0, before: 99 });
  // 断线期间换了段：整页换。
  team.push("hello", {});
  await settle();
  assert.equal(chat.getSnapshot().sessionId, "b1-p3");
  assert.deepEqual(chat.getSnapshot().items.map((x) => x.kind), ["divider"]);
  stop();
});

// 2026-12-03 复查 D-1：往上自动读时锚点落在顶上那行时间，读进更早的一页后它没了，scrollTop 停在 0、一页接一页读到头。
test("时间行、未读线、分隔行和「加载更早」不当锚点；锚点那行没了用后面的，都没了又停在最顶上时按多出来的高度补", () => {
  const { anchorFix, anchorSkips, anchorShift } = client.__test;
  const min = 60e3;
  const later = [{ kind: "user", text: "做周报", seq: 3, time: 10 * min }, { kind: "bot", text: "好", seq: 4, time: 11 * min }];
  const earlier = [{ kind: "user", text: "早", seq: 1, time: 8 * min }, { kind: "bot", text: "早上好", seq: 2, time: 9 * min }];
  // 列表顶上第一条消息带的时间行，读进相隔不到 TIME_GAP_MS 的更早一页后就没了：这就是不能拿它当锚点的原因。
  const top = chatRows(later)[0];
  assert.equal(top.type, "time");
  assert.equal(chatRows([...earlier, ...later]).some((row) => row.key === top.key), false);
  const classes = (...names) => ({ contains: (name) => names.includes(name) });
  for (const name of ["qbt-earlier", "qbt-time", "qbt-unread-line", "qbt-part-line"]) assert.equal(anchorSkips(classes(name)), true, name);
  assert.equal(anchorSkips(classes("qbt-msg")), false);
  // 锚点那行还在：照旧按它补。
  assert.equal(anchorFix([{ top: 840, offset: 40 }], { pageTop: 0, scrollTop: 0, grew: 800 }), anchorShift(40, 840, 0));
  // 锚点那行没了：用下一条还在的。
  assert.equal(anchorFix([{ top: null, offset: 40 }, { top: 900, offset: 100 }], { pageTop: 0, scrollTop: 0, grew: 800 }), 800);
  // 复查第 15 项：都没了时的退路只在确实往前读进了一页时走；整页换掉（key 全换）时不补。
  // 都没了、停在最顶上（浏览器不锚定）：按内容多出来的高度补；不在最顶上、或内容没变高，不动。
  assert.equal(anchorFix([{ top: null, offset: 40 }], { pageTop: 0, scrollTop: 0, grew: 800, paged: true }), 800);
  assert.equal(anchorFix([{ top: null, offset: 40 }], { pageTop: 0, scrollTop: 0, grew: 800 }), 0, "replaced, not paged back");
  assert.equal(anchorFix([{ top: null, offset: 40 }], { pageTop: 0, scrollTop: 300, grew: 800, paged: true }), 0);
  assert.equal(anchorFix([], { pageTop: 0, scrollTop: 0, grew: -50, paged: true }), 0);
});

// 2026-12-03 用户：输入框上方的任务指示出现、消失时消息跳一下。滚动事件晚一帧派发，量到的是任务卡已经冒出来、
// 滚动区已经变矮的样子：离底多出来的那截不能当成用户往上翻了，不然 ResizeObserver 不再贴底。
test("贴底时滚动区变矮（任务卡、额度条、等你回答、输入框变高）还算在底部；只有往上翻才离开底部", () => {
  const { stillAtBottom, BOTTOM_SLACK_PX } = client.__test;
  assert.equal(BOTTOM_SLACK_PX, 40);
  // 离底不到 40：在底部，原来在不在都一样。
  assert.equal(stillAtBottom(false, { gap: 10, top: 500, lastTop: 900 }), true);
  assert.equal(stillAtBottom(true, { gap: 0, top: 900, lastTop: 900 }), true);
  // 贴底时上面冒出一条 46px 的「在等你回答」：scrollTop 没变，离底 46——还在底部，等 ResizeObserver 贴回去。
  assert.equal(stillAtBottom(true, { gap: 46, top: 900, lastTop: 900 }), true);
  // 任务卡和「正在…」一起出来（离底更远），也一样。
  assert.equal(stillAtBottom(true, { gap: 120, top: 900, lastTop: 900 }), true);
  // 贴底写 scrollTop 后的那条滚动事件（scrollTop 变大）。
  assert.equal(stillAtBottom(true, { gap: 60, top: 960, lastTop: 900 }), true);
  // 用户往上翻：scrollTop 变小、离底超过 40，离开底部。
  assert.equal(stillAtBottom(true, { gap: 80, top: 820, lastTop: 900 }), false);
  // 原来就不在底部：离底远就还是不在，不管 scrollTop 往哪走。
  assert.equal(stillAtBottom(false, { gap: 80, top: 960, lastTop: 900 }), false);
});

// 2026-12-03 用户选定：任务卡浮在消息上面、不占列表高度，列表底部固定留一块正好容下单行任务卡的空，出现、消失时消息不动。
test("电脑上输入框上方的 dock 浮着：列表底部固定留 DOCK_ROOM_PX，单行任务卡放得下，更高才按超出的补；手机不包这一层", () => {
  const { DOCK_ROOM_PX, dockRoom, dockFloats } = client.__test;
  // 单行任务卡高 38、底边压进输入卡 3，露出 35；群里「在等你」那条露出 34：都在留白里。
  assert.equal(DOCK_ROOM_PX, 36);
  for (const height of [0, 34, 35, 35.4, 36]) assert.equal(dockRoom(height), DOCK_ROOM_PX, String(height));
  assert.equal(dockRoom(Number.NaN), DOCK_ROOM_PX);
  // 展开成两行、叠了额度条：按实际高补（贴底时 useKeepPlace 的 ResizeObserver 贴回去）。
  assert.equal(dockRoom(67), 67);
  assert.equal(dockRoom(80.2), 80);
  assert.equal(dockRoom(80.6), 81);
  assert.equal(dockFloats(false), true);
  assert.equal(dockFloats(true), false);
  const source = readFileSync(CLIENT, "utf8");
  // 浮层只认电脑上的输入卡（.qu-composer，手机没有），绝对定位贴着输入卡上沿，空处透给消息。
  assert.match(source, /"\.qbt-scroll\+\.qbt-composer:has\(>\.qu-composer\)>\.qbt-composer-dock\{position:absolute;[^"]*bottom:calc\(100% - 8px\);pointer-events:none\}"/);
  // 留白用 .qbt-stream 的伪元素占高（算内容高，ResizeObserver 才报），「回到最新消息」跟着让出同样的高。
  assert.match(source, /\.qbt-stream::after\{content:"";flex:none;height:var\(--qbt-dock-room,\$\{DOCK_ROOM_PX\}px\)\}/);
  assert.match(source, /\.qbt-jump-dock\{bottom:calc\(44px \+ var\(--qbt-dock-room,\$\{DOCK_ROOM_PX\}px\)\)\}/);
  // 不再有固定 44px、不管 dock 的那条。
  assert.doesNotMatch(source, /\.qbt-jump-dock\{bottom:44px\}/);
});

// 2026-12-03 用户：自己发的那条，气泡下那行从「撤回 Esc」变成「✎ 21:10 ✓」时高度抖一下。落进记录前那行是 .qbt-msg-body
// 的直接子元素（gap 4px），落进来后包在 .qbt-edit-message 里：这里的两层间距必须和 msg-body 一样，整条高度才不变。
test("气泡下那行落进记录（换成带笔的 .qbt-edit-message）时，间距同 .qbt-msg-body，整条不变高", () => {
  const source = readFileSync(CLIENT, "utf8");
  const gapOf = (selector) => {
    const rule = source.match(new RegExp(`"${selector.replace(/[.[\]]/g, "\\$&")}\\{([^}]*)\\}"`));
    assert.ok(rule, selector);
    return /(?:^|;)gap:([^;]+)/.exec(rule[1])?.[1];
  };
  const body = gapOf(".qbt-msg-body");
  assert.equal(body, "4px");
  // 气泡 ↔ 笔和时间那行（原来 0，落进来矮 4px）；附件 ↔ 气泡（原来 6px，带附件的气泡往下挪 2px）。
  assert.equal(gapOf(".qbt-edit-message"), body);
  assert.equal(gapOf(".qbt-edit-message-content"), body);
  // 落进记录前有笔的那条按笔那行（IconButton xxs，20px）占位。
  assert.match(source, /\.qbt-sent\[data-slot\]\{min-height:20px\}/);
});

// 2026-12-03 用户：发出去的消息只要「可撤回」和「发送成功」两个状态，中间的「发送中」不要了。
test("待发的那条不写「发送中」：撤回窗口里气泡下是「撤回 Esc」，窗口过了还没收下只占位，收下了才显出时间和勾；失败照旧", () => {
  const { pendingMeta } = client.__test;
  const source = readFileSync(CLIENT, "utf8");
  assert.doesNotMatch(source, /chat\.sending/, "no 发送中 anywhere: bubble meta, composer hint or dictionaries");
  for (const dict of Object.values(DICTS)) assert.equal(dict["chat.sending"], undefined);
  // 撤回窗口里（输入框给的预览）和窗口过了、宿主还没收下：都是 wait。
  assert.equal(pendingMeta({ kind: "user", text: "hi", time: 1, undoableSend: true }), "wait");
  assert.equal(pendingMeta({ kind: "user", text: "hi", time: 1 }), "wait");
  assert.equal(pendingMeta({ kind: "user", text: "hi", time: 1 }, true), "wait");
  // 收下了：时间和勾；助手在整理对话时换成那句轻松的话。
  assert.equal(pendingMeta({ kind: "user", text: "hi", time: 1, accepted: true }), "sent");
  assert.equal(pendingMeta({ kind: "user", text: "hi", time: 1, accepted: true, nextTurn: true }), "sent");
  assert.equal(pendingMeta({ kind: "user", text: "hi", time: 1, accepted: true }, true), "waking");
  // 发送失败（重发 · 丢弃）照旧，收下过的再失败也是失败。
  assert.equal(pendingMeta({ kind: "user", text: "hi", time: 1, failed: true }), "failed");
  assert.equal(pendingMeta({ kind: "user", text: "hi", time: 1, failed: true, accepted: true }), "failed");
  // 撤回窗口里，电脑上「撤回 Esc」在气泡下面（点了发 qiao:undo-send，输入框接着撤），输入框下面不再写一遍；等着的那行占位但看不见。
  assert.match(source, /const undoable = meta === "wait" && row\.item\.undoableSend === true && !PHONE;/);
  // 带上这条聊天的 draftKey，输入框只撤自己那条：两边都在撤回窗口里时，点 A 的不撤 B 的（2026-12-03 复查）。
  assert.match(source, /new CustomEvent\("qiao:undo-send", \{ detail: \{ draftKey: quoting\?\.draftKey \} \}\)/);
  assert.match(source, /if \(event\.detail\?\.draftKey === draftKey\) undoSend\(\);/);
  assert.match(source, /window\.addEventListener\("qiao:undo-send", onUndo\)/);
  assert.match(source, /const status = pendingSend !== null \? null :/);
  assert.match(source, /\.qbt-sent\[data-wait\]\{visibility:hidden\}/);
});

// 2026-12-03 复查小 2：写完留着的气泡和已经读进来的那条不同时显示。
test("写完留着的气泡：那条已经由整页重读读进来、随后又推来一遍时拿掉；重读读进来时也拿掉", async () => {
  const reread = deferred();
  const team = chatTeam([
    async () => ({ sessionId: "b1-p2", items: [], cursor: null }),
    () => reread.promise,
    async () => ({ sessionId: "b1-p2", items: [item("bot", "周报写好了", 5)], cursor: null }),
  ]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  const push = (data) => team.push("stream", { botId: "b1", sessionId: "b1-p2", ...data });
  push({ attemptId: "a1", phase: "start" });
  push({ attemptId: "a1", text: "周报写好了" });
  push({ attemptId: "a1", phase: "end" });
  assert.equal(chat.getSnapshot().stream.ended, true);
  // 整页重读落地，那条已经在里面：留着的气泡拿掉。
  team.push("hello", {});
  reread.resolve({ sessionId: "b1-p2", items: [item("bot", "周报写好了", 5)], cursor: null });
  await settle();
  assert.equal(chat.getSnapshot().stream, null);
  // 再来一次：这回重读没带上它，推来的那条和已有的一样（sameItem）时也拿掉。
  push({ attemptId: "a2", phase: "start" });
  push({ attemptId: "a2", text: "周报写好了" });
  push({ attemptId: "a2", phase: "end" });
  team.push("message", { botId: "b1", sessionId: "b1-p2", item: item("bot", "周报写好了", 5) });
  assert.equal(chat.getSnapshot().stream, null);
  assert.equal(chat.getSnapshot().items.length, 1);
  stop();
});

// 2026-12-03 复查：群里落进记录时沿用待发 key，不挂到早先说过的同一句上。
test("群聊：待发的 key 只挂到发出之后落进记录的那条，不挂到同文字的旧消息上", async () => {
  const old = { seq: 2, kind: "user", text: "好", time: 1 };
  const team = roomTeam({ pages: [async () => ({ roomId: "r1", items: [], cursor: null }), async () => ({ roomId: "r1", items: [old], cursor: null })] });
  const chat = createRoomChat({ team, roomId: "r1", every: noTimer });
  chat.start();
  await settle();
  await chat.send("好");
  const pendingKey = chatRows(chat.getSnapshot().items, chat.getSnapshot().pending).at(-1).key;
  assert.match(pendingKey, /^p:/);
  team.push("hello", {});
  await settle();
  assert.notEqual(chatRows([old]).at(-1).key, pendingKey, "the old line keeps its own key");
  const fresh = { seq: 9, kind: "user", text: "好", time: Date.now() };
  const team2 = roomTeam({ pages: [async () => ({ roomId: "r1", items: [], cursor: null })] });
  const chat2 = createRoomChat({ team: team2, roomId: "r1", every: noTimer });
  chat2.start();
  await settle();
  await chat2.send("好");
  const key2 = chatRows([], chat2.getSnapshot().pending).at(-1).key;
  team2.push("room", { roomId: "r1", item: fresh });
  assert.equal(chatRows(chat2.getSnapshot().items).at(-1).key, key2, "the one that landed after the send keeps the pending key");
});

// 2026-12-03 复查：找锚点不再每次从第 0 行逐行量。
test("锚点从二分找到的那一行开始找，结果和从头逐行找一样，量的行少得多", () => {
  const { anchorPick, anchorStart } = client.__test;
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let round = 0; round < 300; round++) {
    const rows = [];
    let y = -5000 + Math.floor(rand() * 4000);
    const count = 1 + Math.floor(rand() * 400);
    for (let i = 0; i < count; i++) {
      const height = rand() < 0.1 ? 0 : Math.floor(rand() * 300);
      // 偶尔有一点负外边距（和上一行交错几像素）。
      const overlap = rand() < 0.05 ? Math.floor(rand() * 6) : 0;
      rows.push({ top: y - overlap, bottom: y - overlap + height, skip: rand() < 0.15 });
      y += height - overlap + Math.floor(rand() * 12);
    }
    const rectAt = (i) => (rows[i].skip ? null : rows[i]);
    const top = Math.floor(rand() * 200);
    let measured = 0;
    const from = anchorStart(rows.length, (i) => { measured += 1; return rows[i].bottom; }, top);
    assert.equal(anchorPick(rows.length, rectAt, top, top + 600, from), anchorPick(rows.length, rectAt, top, top + 600), `round ${round}`);
    if (count > 200) assert.ok(measured < 40, `binary search measured ${measured} of ${count}`);
  }
});

// 2026-12-03 复查：iPhone / 触控板把列表拉过顶回弹时不写 scrollTop。
test("顶上回弹时不补；读进更早一页、横幅出来时照常补", () => {
  const { anchorFix } = client.__test;
  const row = [{ top: 120, offset: 40 }];
  // scrollTop 是负的：正在回弹。
  assert.equal(anchorFix(row, { pageTop: 0, scrollTop: -30, grew: 0 }), 0);
  // 夹在 0、行往下走了 80，内容没变高、顶边没挪：回弹在拉，不写。
  assert.equal(anchorFix(row, { pageTop: 0, scrollTop: 0, grew: 0, boxMoved: 0 }), 0);
  // 同样停在 0：上面读进了一页（内容变高），照常补。
  assert.equal(anchorFix(row, { pageTop: 0, scrollTop: 0, grew: 800, boxMoved: 0 }), 80);
  // 停在 0：上面的横幅出来，滚动区顶边下来了，照常补。
  assert.equal(anchorFix(row, { pageTop: 0, scrollTop: 0, grew: 0, boxMoved: 36 }), 80);
  // 不在顶上：照常。
  assert.equal(anchorFix(row, { pageTop: 0, scrollTop: 300, grew: 0 }), 80);
  // 行往上走了（不是回弹的方向）：照常。
  assert.equal(anchorFix([{ top: 10, offset: 40 }], { pageTop: 0, scrollTop: 0, grew: 0 }), -30);
});

// 2026-12-03 复查：分隔行的正则不再平方级回溯。
test("表格分隔行的判断是线性的：2 万个 - 加一个 x 在 50ms 以内", () => {
  const { richText } = client.__test;
  const text = `| a | b |\n${"-".repeat(20000)}x`;
  const start = performance.now();
  assert.equal(richText(text), false);
  assert.ok(performance.now() - start < 50, `took ${performance.now() - start}ms`);
  assert.equal(richText("| a | b |\n| :-: | --- |"), true);
  assert.equal(richText("| a | b |\n| : | |"), false, "a delimiter needs a dash");
});

// 2026-12-03 复查：单独一行「| 备注」写的时候和写完以后宽窄一样。
test("正在写的最后一行只有一个 | 时不先算表头，写完不会从整行宽变窄", () => {
  const { richText } = client.__test;
  for (const text of ["好的\n| 备注：明天再说", "| 备注"]) assert.equal(richText(text, true), richText(text), text);
  assert.equal(richText("说明：\n\n| 名称 |", true), true, "a header being written still counts once it has two pipes");
});

// 2026-12-03：写了几分钟的回复落进记录时名字头不变（按开始出字的时间分组，同正在写时）。
test("助手回复按开始出字的时间分组，没有 startedAt 的老记录照旧按 time", () => {
  const min = 60e3;
  const base = [{ kind: "user", text: "写周报", time: 0 }, { kind: "bot", text: "好的", time: min }];
  const long = { kind: "bot", text: "周报写好了", time: 10 * min, startedAt: 2 * min };
  const rows = chatRows([...base, long]);
  const row = rows.find((entry) => entry.item === long);
  assert.equal(row.head, false, "began within the group: no new name line");
  assert.equal(rows.filter((entry) => entry.type === "time").length, 1, "no time line before it");
  const old = { kind: "bot", text: "周报写好了", time: 10 * min };
  assert.equal(chatRows([...base, old]).find((entry) => entry.item === old).head, true);
});

// 2026-12-03 复查后续 1：名字头、时间行显示的也是开始出字的时间，落进记录那一下数字不变。
test("助手回复的名字头和时间行显示开始出字的时间，老记录照旧显示 time", () => {
  const { replyShownAt } = client.__test;
  const min = 60e3;
  assert.equal(replyShownAt({ kind: "bot", time: 10 * min, startedAt: 2 * min }), 2 * min);
  assert.equal(replyShownAt({ kind: "bot", time: 10 * min }), 10 * min);
  assert.equal(replyShownAt({ kind: "bot", time: 2 * min, startedAt: 10 * min }), 2 * min, "a start after the end is ignored");
  const rows = chatRows([{ kind: "user", text: "写周报", time: 0 }, { kind: "bot", text: "周报写好了", time: 30 * min, startedAt: 20 * min }]);
  const times = rows.filter((entry) => entry.type === "time").map((entry) => entry.time);
  assert.deepEqual(times, [0, 20 * min]);
});

// 2026-12-03：正在写的回复按宿主那边开始出字的时间分组（feed 的 at），和落进记录后的 startedAt 一样。
test("第一段字带的开始时间记在 stream 上，页面订阅的那份里也有", async () => {
  const team = chatTeam([async () => ({ sessionId: "b1-p2", items: [], cursor: null })]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  const push = (data) => team.push("stream", { botId: "b1", sessionId: "b1-p2", ...data });
  push({ attemptId: "a1", phase: "start" });
  push({ attemptId: "a1", text: "周报", at: 1234 });
  push({ attemptId: "a1", text: "写好了", at: 9999 });
  assert.deepEqual(chat.getSnapshot().stream, { attemptId: "a1", text: "周报写好了", firstAt: 1234 });
  const view = client.__test.chatViewOf()(chat.getSnapshot());
  assert.deepEqual(view.stream, { attemptId: "a1", started: true, firstAt: 1234 });
  // 老宿主不带 at：照旧没有。
  push({ attemptId: "a2", phase: "start" });
  push({ attemptId: "a2", text: "好" });
  assert.equal(chat.getSnapshot().stream.firstAt, undefined);
  stop();
});

// 复查第 12 项：整页重读落地时，只有上一条用户消息之后同样的话才算留着的那份已经落进记录。
test("写完留着的气泡：以前说过的同一句短话不算已经落进记录", () => {
  const { landedSince } = client.__test;
  const items = [item("bot", "好的。", 1), item("user", "再改改", 2)];
  assert.equal(landedSince(items, "好的。"), false);
  assert.equal(landedSince([...items, item("bot", "好的。", 3)], " 好的。 "), true);
  assert.equal(landedSince([...items, item("bot", "别的", 3)], "好的。"), false);
  assert.equal(landedSince(items, ""), false);
});

// 复查第 13 项：换段的重读还没落地时，新段推来的那条不会加进来，留着的气泡也不拿掉。
test("写完留着的气泡：别的段推来的条目不拿掉它", async () => {
  const team = chatTeam([async () => ({ sessionId: "b1-p2", items: [], cursor: null })]);
  const chat = createChat({ team, botId: "b1" });
  const stop = chat.start();
  await settle();
  const push = (data) => team.push("stream", { botId: "b1", sessionId: "b1-p2", ...data });
  push({ attemptId: "a1", phase: "start" });
  push({ attemptId: "a1", text: "周报写好了" });
  push({ attemptId: "a1", phase: "end" });
  team.push("message", { botId: "b1", sessionId: "b1-p3", item: item("bot", "周报写好了", 5) });
  assert.equal(chat.getSnapshot().stream?.ended, true);
  assert.deepEqual(chat.getSnapshot().items, []);
  stop();
});

// 调试剧本 Bot 的「/」菜单（Composer 的 slash）：只在用调试剧本时出现，列表和 dsh-qiao-devchat/bot.js 的关键词一致。
const DEVCHAT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-devchat");

test("调试命令：和 devchat 的 BOT_KEYWORDS 同样的词、同样的顺序，后面是「继续」「快速」", async () => {
  const { DEBUG_COMMANDS } = client.__test;
  const { pathToFileURL } = await import("node:url");
  const bot = await import(pathToFileURL(join(DEVCHAT, "bot.js")).href);
  const script = await import(pathToFileURL(join(DEVCHAT, "script.js")).href);
  const words = DEBUG_COMMANDS.map((entry) => entry.word);
  assert.deepEqual(DEBUG_COMMANDS.slice(0, -2).map((entry) => [entry.word, entry.id]), bot.BOT_KEYWORDS);
  assert.deepEqual(words.slice(-2), ["继续", script.FAST_WORD]);
  assert.match(readFileSync(join(DEVCHAT, "script.js"), "utf8"), /\^\\s\*继续/);
  for (const entry of DEBUG_COMMANDS) {
    assert.ok(DICTS.zh[`slash.${entry.id}`], entry.id);
    assert.ok(DICTS.en[`slash.${entry.id}`], entry.id);
  }
});

test("调试命令：只有模型是调试剧本（qiao-debug）时才有，私聊不列「点名」，群里只要有一个成员用就列", () => {
  const { debugCommandsFor, usesDebugModel } = client.__test;
  const roster = { models: [{ ref: "qiao/flash", provider: "qiao" }, { ref: "qiao-debug/script", provider: "qiao-debug" }] };
  const debug = { id: "b1", model: "qiao-debug/script" };
  const plain = { id: "b2", model: "qiao/flash" };
  assert.equal(usesDebugModel(roster, debug), true);
  assert.equal(usesDebugModel(roster, plain), false);
  assert.equal(usesDebugModel(roster, { id: "b3" }), false);
  assert.equal(usesDebugModel({ models: [{ ref: "qiao/flash", provider: "qiao" }] }, { model: "qiao-debug/script" }), false);
  assert.equal(debugCommandsFor(roster, [plain], false), undefined);
  assert.equal(debugCommandsFor({}, [debug], false), undefined);
  const solo = debugCommandsFor(roster, [debug], false).map((entry) => entry.word);
  assert.ok(!solo.includes("点名"));
  assert.ok(solo.includes("快速") && solo.includes("继续"));
  assert.equal(debugCommandsFor(roster, [plain, plain], true), undefined);
  assert.ok(debugCommandsFor(roster, [plain, debug], true).some((entry) => entry.word === "点名"));
});

test("调试命令：开头或空白后面的「/」才算，按关键词过滤", () => {
  const { slashQuery, slashChoices, DEBUG_COMMANDS } = client.__test;
  assert.deepEqual(slashQuery("/", 1), { start: 0, query: "" });
  assert.deepEqual(slashQuery("看看 /文", 5), { start: 3, query: "文" });
  assert.equal(slashQuery("a/b", 3), null);
  assert.equal(slashQuery("/文件 ", 4), null);
  assert.equal(slashQuery("http://x", 8), null);
  const words = (query, before) => slashChoices(DEBUG_COMMANDS, query, before).map((entry) => entry.word);
  assert.deepEqual(words("文"), ["文件", "长文"]);
  assert.equal(words("").length, DEBUG_COMMANDS.length);
  assert.deepEqual(words("file"), ["文件"]);
  assert.deepEqual(words("没有"), []);
  assert.ok(!words("", "快速 ").includes("快速"));
});

test("调试命令：选中后换成关键词本身，不带斜杠；「快速」接着选", () => {
  const { slashQuery, slashInsert, DEBUG_COMMANDS } = client.__test;
  const fast = DEBUG_COMMANDS.find((entry) => entry.word === "快速");
  const file = DEBUG_COMMANDS.find((entry) => entry.word === "文件");
  const at = slashQuery("请 /快", 4);
  const first = slashInsert("请 /快", at.start, 4, fast);
  assert.deepEqual(first, { text: "请 快速 ", caret: 5, follow: true });
  const second = slashInsert(first.text, first.caret, first.caret, file);
  assert.deepEqual(second, { text: "请 快速 文件 ", caret: 8, follow: false });
  assert.deepEqual(slashInsert("/文 后面", 0, 2, file), { text: "文件  后面", caret: 3, follow: false });
});

// 2026-12-03：没网时群里「X 没能回复」不再贴一长串原始错误。
test("没能回复：网络类错误写成「网络连不上」，别的原话只留第一句、最多 40 字", () => {
  const { isNetworkFailure, shortError, noticeText } = client.__test;
  const raw = "Request timed out.: Connect Timeout Error (attempted address: qiao.iyunci.cn:443, timeout: 10000ms) (UND_ERR_CONNECT_TIMEOUT)";
  assert.equal(isNetworkFailure(undefined, raw), true);
  assert.equal(isNetworkFailure("ECONNRESET", ""), true);
  assert.equal(isNetworkFailure(undefined, "模型不支持图片"), false);
  const text = noticeText((key, vars) => key === "err.network" ? "网络连不上" : `${vars?.name} 没能回复：${vars?.text}`, { reason: "failed", name: "小巧", text: raw }, () => undefined);
  assert.equal(text, "小巧 没能回复：网络连不上");
  assert.equal(shortError("Model refused. Please retry later with a smaller input"), "Model refused.");
  assert.equal(shortError("x".repeat(60)), `${"x".repeat(40)}…`);
  assert.equal(shortError(""), "");
});

// 2026-12-03：没带时间的视图卡跟着上一句走，不另起名字头。
test("没带时间的条目跟着同一个发言人的上一句，不另起名字头", () => {
  const rows = chatRows([
    { kind: "user", text: "视图", time: 0 },
    { kind: "bot", text: "这是一张视图卡：", time: 1000 },
    { kind: "view", title: "视图卡", view: {} },
    { kind: "bot", text: "看完了", time: 2000 },
  ]);
  const view = rows.find((row) => row.type === "view");
  assert.equal(view.head, false);
  assert.equal(rows.filter((row) => row.type === "message" && row.side === "bot" && row.head).length, 1);
});

// 打开聊天分批画（用户 12-04）：先骨架（头像、名字、空气泡），内容从底下往上补；打开后底下新来的直接画全。
test("fillRows: first page and earlier pages start as shells filled bottom-up; rows arriving at the bottom draw in full", () => {
  const { newFill, fillRows, fillBatch, fillAll, fillPace } = client.__test;
  const row = (key, type = "message", extra = {}) => ({ key, type, side: "bot", item: { text: "hi" }, ...extra });
  const fill = newFill("b1");
  // 还在读、什么都没有：不算打开过。
  fillRows(fill, [], false);
  assert.equal(fill.primed, false);
  const page = [row("seg", "segment"), row("a"), row("b", "message", { side: "user" }), row("c", "files"), row("d", "steps")];
  fillRows(fill, page, true);
  assert.deepEqual([...fill.shell], ["c", "b", "a"]);
  fillBatch(fill, 2);
  assert.deepEqual([...fill.shell], ["a"]);
  // 新来的一条在最底下、还没落进记录的：直接画全。
  fillRows(fill, [...page, row("e"), row("p", "message", { pending: true })], true);
  assert.deepEqual([...fill.shell], ["a"]);
  // 往前读进一页：插在上面的排进去，挨着看的地方（这一页的最后一条）先补。
  fillRows(fill, [row("x"), row("y"), ...page, row("e")], true);
  assert.deepEqual(fill.queue, ["a", "y", "x"]);
  fillBatch(fill, 2);
  assert.deepEqual([...fill.shell], ["x"]);
  // 插话：待发那条排在最后，新落进记录的回复插在它前面——夹在中间的直接画全。
  fillRows(fill, [row("x"), row("y"), ...page, row("e"), row("r"), row("p2", "message", { pending: true })], true);
  assert.deepEqual([...fill.shell], ["x"]);
  fillAll(fill);
  assert.equal(fill.shell.size, 0);
  // 未读停靠：线上面那条起都画全。
  const { fillFrom } = client.__test;
  const landing = newFill("b3");
  const unreadPage = [row("o1"), row("o2"), row("u", "unread"), row("n1"), row("n2")];
  fillRows(landing, unreadPage, true);
  fillFrom(landing, unreadPage, 2 - 1);
  assert.deepEqual([...landing.shell], ["o1"]);
  // 空聊天读完以后第一条进来：直接画全。
  const empty = newFill("b2");
  fillRows(empty, [], true);
  fillRows(empty, [row("n")], true);
  assert.equal(empty.shell.size, 0);
  assert.equal(fillPace(3, 2), 6);
  assert.equal(fillPace(24, 1), 24);
  assert.equal(fillPace(8, 30), 4);
  assert.equal(fillPace(1, 30), 1);
  assert.equal(fillPace(5, 12), 5);
});

test("rowShell keeps the avatar row and name head and draws an empty bubble sized by the text", () => {
  const { rowShell, shellSize } = loadClient({ createElement: (type, props, ...children) => ({ type, props, children }) }).__test;
  const short = shellSize({ type: "message", side: "bot", item: { text: "好的" } });
  const long = shellSize({ type: "message", side: "bot", item: { text: "很长".repeat(400) } });
  assert.equal(short.h, 42);
  assert.ok(long.w <= 620 && long.h === 12 * 22 + 20);
  const out = rowShell((key) => key, { key: "a", type: "message", side: "bot", head: true, item: { text: "好的", time: Date.now() } }, { id: "b1", name: "小巧" });
  assert.equal(out.props.head, true);
  assert.equal(out.props.side, "bot");
  assert.match(out.props.time, /^\d{1,2}:\d{2}$/);
  const bubble = out.children[0];
  assert.equal(bubble.props.className, "qbt-bubble qbt-shell");
  assert.equal(bubble.props.style["--qbt-shell-w"], `${short.w}px`);
  const user = rowShell((key) => key, { key: "u", type: "message", side: "user", head: true, item: { text: "嗯" } }, { id: "b1", name: "小巧" });
  assert.equal(user.props.side, "user");
  assert.equal(user.props.time, undefined);
});

// 群里回「收到」，Bot 在气泡下面时间那一行点 👍（qiao-bot qiao/group-ack.js，设计稿 design/qiao-group-ack）。
test("the 👍 chip names the Bot that gave it, pops only when just given and first shown, and stays quiet otherwise", () => {
  const roster = { byId: { m1: { id: "m1", name: "小巧" } }, mainBotIds: [] };
  const { AckChip, ACK_FRESH_MS, ThumbsUpIcon } = loadClient({
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useEffect: () => {},
    useContext: () => roster,
    createContext: () => ({}),
    createElement: (type, props, ...children) => ({ type, props, children }),
  }).__test;
  const t = (key, params) => (key === "chat.ackBy" ? `${params.name} 收到了` : key);
  const fresh = AckChip({ t, ack: { botId: "m1", at: Date.now() }, rowKey: "r1" });
  assert.equal(fresh.type, "button");
  assert.equal(fresh.props.className, "qbt-ack");
  assert.equal(fresh.props["aria-label"], "小巧 收到了");
  assert.equal(typeof fresh.props.onClick, "function", "a click plays it again");
  assert.equal(fresh.props["data-fresh"], "");
  // An icon, not the 👍 emoji: every system draws that one differently.
  const [em, burst] = fresh.children[1].children;
  assert.equal(em.children[0].type, ThumbsUpIcon);
  // The burst sits in the icon's own box, so it spreads from the thumb, not from the chip's middle.
  assert.equal(burst.props.className, "qbt-ack-burst");
  // The same row shown again (a re-render after a scroll, a reopen) does not pop again.
  assert.equal(AckChip({ t, ack: { botId: "m1", at: Date.now() }, rowKey: "r1" }).props["data-fresh"], undefined);
  // An old one (history) is still from the start.
  assert.equal(AckChip({ t, ack: { botId: "m1", at: Date.now() - ACK_FRESH_MS - 1 }, rowKey: "r2" }).props["data-fresh"], undefined);
  // Given for a moment later (the host writes the time it is due): nothing until then.
  assert.equal(AckChip({ t, ack: { botId: "m1", at: Date.now() + 5000 }, rowKey: "r4" }), null);
  // A Bot no longer on the team: nothing.
  assert.equal(AckChip({ t, ack: { botId: "gone", at: Date.now() }, rowKey: "r3" }), null);
  const source = readFileSync(CLIENT, "utf8");
  assert.match(source, /@media \(prefers-reduced-motion:reduce\)\{\.qbt-ack\[data-fresh\]/);
  assert.match(source, /\.qbt-msg\[data-side=user\] \.qbt-ack-row\{flex-direction:row-reverse\}/);
});

test("a 👍 given after the message is in the open group chat is patched onto it by rid", async () => {
  const { roomChatAckFix } = client.__test;
  const items = [{ kind: "user", text: "收到", rid: "rq-1", seq: 3 }, { kind: "user", text: "别的", rid: "rq-2", seq: 4 }, { kind: "bot", text: "好", rid: "rq-1" }];
  const fixed = items.map(roomChatAckFix({ rid: "rq-1", botId: "m1", at: 5 }));
  assert.deepEqual(fixed[0].ack, { botId: "m1", at: 5 });
  assert.equal(fixed[1].ack, undefined);
  assert.equal(fixed[2].ack, undefined);
});

test("the invite dialog knows who is in the group already: by membership id, else by name", () => {
  const { inviteStatusOf } = client.__test;
  const shares = [{ status: "active", member: { name: "方志远", membershipId: "m-kang" } }, { status: "pending", member: { name: "李海" } }];
  assert.equal(inviteStatusOf(shares, { id: "m-kang", name: "别的名字" }), "active");
  assert.equal(inviteStatusOf(shares, { id: "m-li", name: "李海" }), "pending");
  assert.equal(inviteStatusOf(shares, { id: "m-shen", name: "沈启明" }), null);
});

test("the desktop debug menu's 👍 demo pushes a line, a reply, then the ack, through an open group chat's feed", async () => {
  const { roomAckActions, roomChatDebugFeeds } = client.__test;
  const env = {
    team: { roster: { getSnapshot: () => ({ roomsById: { r1: { id: "r1", members: ["b1"] } }, byId: { b1: { id: "b1", name: "小巧" } } }) } },
    view: { getSnapshot: () => ({ id: "r1" }) },
  };
  const got = [];
  roomChatDebugFeeds.set("r1", new Set([(event, data) => got.push([event, data])]));
  const actions = roomAckActions(env, {});
  assert.deepEqual(actions.map((action) => action.label), ["同事回「1」→ 点赞", "我回「收到」→ 点赞"]);
  actions[0].run();
  for (let tries = 0; tries < 100 && got.length < 3; tries += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  const [line, reply, ack] = got.map(([, data]) => data);
  assert.equal(line.item.kind, "bot");
  assert.deepEqual([reply.item.kind, reply.item.text, reply.item.by.name], ["user", "1", "方志远"]);
  assert.deepEqual([ack.ack.rid, ack.ack.botId], [reply.item.rid, "b1"]);
  roomChatDebugFeeds.delete("r1");
});

test("a Bot's ack in the chat items is folded onto the message it points at, with its pick, and makes no row of its own", () => {
  const { foldAcks, ACK_PATHS, acksOf } = client.__test;
  const items = [
    { kind: "user", text: "谢谢", seq: 8 },
    { kind: "bot", text: "不客气", seq: 9 },
    { kind: "user", text: "好的", seq: 11 },
    { kind: "ack", botId: "b1", of: 8, at: 5, reaction: "thanks" },
    { kind: "ack", botId: "b1" },
    // Its message is not in this list (an earlier page, taken back): not put on another one.
    { kind: "ack", botId: "b2", of: 99, reaction: "fire" },
  ];
  const folded = foldAcks(items);
  assert.deepEqual(folded.map((item) => item.kind), ["user", "bot", "user"]);
  assert.deepEqual(acksOf(folded[0]), [{ botId: "b1", at: 5, kind: "thanks" }]);
  // No seq to point at: the latest message.
  assert.deepEqual(acksOf(folded[2]), [{ botId: "b1" }]);
  assert.ok(!folded.some((item) => acksOf(item).some((ack) => ack.kind === "fire")));
  // Nothing to fold: the same list back.
  const plain = items.slice(0, 3);
  assert.equal(foldAcks(plain), plain);
  assert.deepEqual(Object.keys(ACK_PATHS), ["like", "thanks", "celebrate", "agree", "fire", "smile", "bye"]);
});

test("in a group, members' reactions fold onto the line that called them and group into one chip per icon", () => {
  const { foldAcks, acksOf } = client.__test;
  const items = [
    { kind: "user", text: "开始吧", seq: 1 },
    { kind: "bot", botId: "lead", text: "@A @B @C 各写一段", seq: 2 },
    { kind: "bot", botId: "A", text: "我先看看", seq: 3 },
    { kind: "ack", botId: "A", on: { botId: "lead" }, time: 10 },
    { kind: "ack", botId: "B", on: { botId: "lead" }, time: 11 },
    { kind: "ack", botId: "C", on: { botId: "lead" }, reaction: "fire", time: 12 },
    { kind: "ack", botId: "B", on: { botId: "lead" }, time: 13 },
    { kind: "ack", botId: "lead", on: { user: true }, time: 14 },
  ];
  const folded = foldAcks(items);
  assert.deepEqual(folded.map((item) => item.kind), ["user", "bot", "bot"]);
  // On the lead's line, not on A's own later line; B's second reaction of the same kind is one.
  assert.deepEqual(acksOf(folded[1]).map((ack) => [ack.botId, ack.kind ?? "like"]), [["A", "like"], ["B", "like"], ["C", "fire"]]);
  assert.deepEqual(acksOf(folded[0]).map((ack) => ack.botId), ["lead"]);
  assert.deepEqual(acksOf(folded[2]), []);
});

test("AckChips puts reactions of one icon into one chip, newest first, the rest stacked", () => {
  const made = [];
  const { AckChips, AckChip } = loadClient({
    createElement: (type, props, ...children) => {
      const node = { type, props, children };
      made.push(node);
      return node;
    },
  }).__test;
  const out = AckChips({ t: (key) => key, acks: [{ botId: "A" }, { botId: "B" }, { botId: "C", kind: "fire" }], rowKey: "r1" });
  const chips = out.children.flat();
  assert.deepEqual(chips.map((chip) => [chip.type, chip.props.key, chip.props.ack.botId, chip.props.more.map((ack) => ack.botId)]), [[AckChip, "like", "B", ["A"]], [AckChip, "fire", "C", []]]);
  assert.deepEqual(chips.map((chip) => chip.props.rowKey), ["r1:like", "r1:fire"]);
});

// 12-08: 群设置白屏（Can't find variable: roles）——「共享给同事」那一节有人时整页崩了，原来没有测试画过它。
test("the group settings' sharing section renders with someone already shared, each with a role picker", () => {
  const { RoomShares } = loadClient({
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useContext: () => ({ byId: {}, mainBotIds: [] }),
    createContext: () => ({}),
    useSyncExternalStore: (_, read) => read(),
    createElement: (type, props, ...children) => ({ type, props, children }),
  }).__test;
  const share = { id: "s1", side: "owner", roomId: "r1", role: "member", status: "active", member: { account: "acc_kang", name: "方志远" } };
  const source = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} });
  const env = {
    shares: { state: source({ ready: true, enabled: true, list: [share], error: null }), retain: () => () => {}, update: async () => {} },
    team: { actions: {}, roster: source({ readOnly: null }) },
  };
  const out = RoomShares({ t: (key) => key, env, room: { id: "r1", name: "迭代小组" } });
  assert.ok(out, "renders");
  assert.match(JSON.stringify(out, (key, value) => (typeof value === "function" ? undefined : value)), /方志远/);
});

test("the invite dialog offers 撤回 on an invite still waiting, nothing on one already joined", async () => {
  const members = [{ id: "m1", name: "傲娇宝" }, { id: "m2", name: "江文涛" }, { id: "m3", name: "张文萱" }];
  let calls = 0;
  const { InviteDialog } = loadClient({
    // The dialog's first useState holds the members (loaded in an effect in the app).
    useState: (initial) => [calls++ === 0 ? members : typeof initial === "function" ? initial() : initial, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useSyncExternalStore: (_, read) => read(),
    createElement: (type, props, ...children) => ({ type, props, children }),
  }).__test;
  const ended = [];
  const source = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} });
  const shares = [
    { id: "s1", side: "owner", roomId: "r1", status: "pending", member: { name: "傲娇宝", membershipId: "m1" } },
    { id: "s2", side: "owner", roomId: "r1", status: "active", member: { name: "江文涛", membershipId: "m2" } },
  ];
  const env = { shares: { state: source({ ready: true, enabled: true, list: shares }), members: async () => members, end: async (id) => ended.push(id) } };
  const tree = InviteDialog({ t: (key) => key, env, room: { id: "r1", name: "组" }, onClose: () => {} });
  const found = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.props?.className === "qbt-inv-withdraw") found.push(node);
    walk(node.children);
    walk(node.props?.children);
  };
  walk(tree);
  assert.equal(found.length, 1, "one 撤回, on the invite still waiting");
  found[0].props.onClick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(ended, ["s1"]);
});

test("the 👍 chip's tip says what the icon means, not 收到了 for every one", () => {
  const roster = { byId: { m1: { id: "m1", name: "小巧" } }, mainBotIds: [] };
  const { AckChip } = loadClient({
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useEffect: () => {},
    useContext: () => roster,
    createContext: () => ({}),
    createElement: (type, props, ...children) => ({ type, props, children }),
  }).__test;
  const dict = { "chat.ackBy": "{name} 收到了", "chat.ack.thanks": "{name} 比了个心", "chat.ack.celebrate": "{name} 为你庆祝", "chat.ackSep": "、" };
  const t = (key, params) => (dict[key] ?? key).replace("{name}", params?.name ?? "");
  const tip = (kind) => AckChip({ t, ack: { botId: "m1", ...(kind ? { kind } : {}) }, rowKey: `tip-${kind}` }).props["aria-label"];
  assert.equal(tip(), "小巧 收到了");
  assert.equal(tip("thanks"), "小巧 比了个心");
  assert.equal(tip("celebrate"), "小巧 为你庆祝");
});

test("the task board line in the sidebar says what is being done and what waits", () => {
  const { tasksLine } = client.__test;
  const none = { need: [], open: [], done: [] };
  const doing = { need: [], open: [{}, {}], done: [] };
  const t = (key, vars = {}) => client.__test.DICTS.zh[key].replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
  assert.equal(tasksLine(t, none), "没有进行中的任务");
  assert.equal(tasksLine(t, doing), "2 件在做");
  assert.equal(tasksLine(t, { need: [{}], open: [{}, {}], done: [] }), "2 件在做 · 1 件等你");
  for (const key of ["board.doing", "board.idleLine"]) assert.ok(client.__test.DICTS.en[key], key);
});

test("notify: an Agent session's title from the list; a quick-input session (not listed) asks the desktop plugin; else the fallback", async () => {
  assert.equal(await agentTitle("周报", "s1", "会话", async () => assert.fail("listed")), "周报");
  assert.equal(await agentTitle(undefined, "q1", "会话", async (id) => (id === "q1" ? " 打开飞书 " : "")), "打开飞书");
  assert.equal(await agentTitle(undefined, "x", "会话", async () => ""), "会话");
  assert.equal(await agentTitle(undefined, "x", "会话", async () => { throw new Error("offline"); }), "会话");
  assert.equal(await agentTitle(undefined, "x", "会话", undefined), "会话");
});
