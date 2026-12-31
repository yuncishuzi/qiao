// Two dsh settings the Bot page follows like Agent mode does (2026-12-03):
//  - 「繁忙时的发送行为」 (ui-conversation busyEnter: queue / steer): Enter and the Send button
//    send the chosen way, ⌘/Ctrl+Enter the other; the host queues or steers (channel.js send).
//  - 「语言」: the host's language for text it writes comes from ctx.locale's active id, not
//    the browser's, and a language switch tells the host at once.
// Run with the runtime's Node: "$RT/node" --test scripts/bot/busy-enter-locale.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");

function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => {
    if (name === "react") return { createElement: () => null, useRef: () => ({ current: null }), useSyncExternalStore: (_, read) => read() };
    return {};
  };
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  return exported;
}

const client = loadClient();
const { createTeam, createChat, createSource } = client;
const { readBusyEnter, sendModeOf, setBusyEnterPref, readAppLocale, watchAppLocale, setAppLocalePref, indexRoster } = client.__test;

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};
const formsWith = (value) => ({ get: (ns) => (ns === "ui-conversation" ? { getSnapshot: () => ({ value }) } : undefined) });
const ctxWith = (forms) => ({ get: (name) => (name === "configForms" ? forms : undefined) });

test("Qiao's first value for busyEnter is steer (seeded once into the profile patch by settings_seed.go, not in the qiao.patch.yml overlay, which would lock the setting), so a desktop user who never chose gets 插话 in Agent and Bot alike", () => {
  const seed = readFileSync(new URL("../../internal/app/settings_seed.go", import.meta.url), "utf8");
  assert.match(seed, /\{Row: "ui-conversation", Key: "busyEnter", Value: "steer"\}/);
  const patch = readFileSync(new URL("../../internal/app/qiao.patch.yml", import.meta.url), "utf8");
  assert.doesNotMatch(patch, /^- id: ui-conversation$/m);
});

test("busyEnter: the dsh setting when there; Qiao's default steer (settings_seed.go) before it loads, without the service or on error", () => {
  assert.equal(readBusyEnter(ctxWith(formsWith({ busyEnter: "steer" }))), "steer");
  assert.equal(readBusyEnter(ctxWith(formsWith({ busyEnter: "queue" }))), "queue");
  assert.equal(readBusyEnter(ctxWith(formsWith(undefined))), "steer");
  assert.equal(readBusyEnter(ctxWith({ get: () => undefined })), "steer");
  assert.equal(readBusyEnter(ctxWith(undefined)), "steer", "no settings service (phone shell)");
  assert.equal(readBusyEnter({ get: () => { throw new Error("cannot get property"); } }), "steer");
});

test("Enter sends the chosen way, ⌘/Ctrl+Enter the other (dsh resolveSubmitMode)", () => {
  assert.equal(sendModeOf(false, "queue"), "queue");
  assert.equal(sendModeOf(true, "queue"), "steer");
  assert.equal(sendModeOf(false, "steer"), "steer");
  assert.equal(sendModeOf(true, "steer"), "queue");
  setBusyEnterPref(() => "queue");
  try {
    assert.equal(sendModeOf(false), "queue");
    assert.equal(sendModeOf(true), "steer");
  } finally {
    setBusyEnterPref(() => "steer");
  }
});

test("the team sends the mode to the host's send; none when not given", async () => {
  const calls = [];
  const team = createTeam({ call: async (endpoint, payload) => { calls.push([endpoint, payload]); return endpoint === "send" && payload.mode === "queue" ? { queued: true } : true; }, feed: () => () => {}, every: () => () => {} });
  assert.deepEqual(await team.actions.send("b9", "排着", [], undefined, "queue"), { queued: true });
  await team.actions.send("b9", "插话", [], undefined, "steer");
  await team.actions.send("b9", "老样子");
  const sends = calls.filter(([endpoint]) => endpoint === "send").map(([, payload]) => payload);
  assert.deepEqual(sends, [{ sessionId: "b9", text: "排着", mode: "queue" }, { sessionId: "b9", text: "插话", mode: "steer" }, { sessionId: "b9", text: "老样子" }]);
});

test("a queued message shows as waiting for the next turn once the host says it queued; a steered one as delivered; retry keeps the mode", async () => {
  const sent = [];
  let fail = true;
  const team = {
    roster: createSource(indexRoster({ revision: 1, bots: [{ id: "b1", name: "小巧", sessionId: "b1", parts: [] }], rooms: [] })),
    feed: { on: () => () => {} },
    actions: {
      chat: async () => ({ sessionId: "b1", items: [], cursor: null }),
      send: async (botId, text, uploads, onProgress, mode) => {
        sent.push({ text, mode });
        if (text === "失败" && fail) throw new Error("down");
        return mode === "queue" ? { queued: true } : true;
      },
    },
  };
  const chat = createChat({ team, botId: "b1" });
  assert.equal(await chat.send("做完再看", [], { mode: "queue" }), true);
  assert.equal(await chat.send("先停一下", [], { mode: "steer" }), true);
  assert.equal(await chat.send("旧的调用"), true);
  const pending = chat.getSnapshot().pending;
  assert.deepEqual(pending.map(({ text, mode, accepted, nextTurn }) => ({ text, mode, accepted, nextTurn })), [
    { text: "做完再看", mode: "queue", accepted: true, nextTurn: true },
    { text: "先停一下", mode: "steer", accepted: true, nextTurn: undefined },
    { text: "旧的调用", mode: undefined, accepted: true, nextTurn: undefined },
  ]);
  assert.equal(await chat.send("失败", [], { mode: "queue" }), false);
  fail = false;
  const failed = chat.getSnapshot().pending.find((entry) => entry.failed);
  assert.equal(await chat.retry(failed), true);
  assert.deepEqual(sent.map(({ mode }) => mode), ["queue", "steer", undefined, "queue", "queue"]);
});

test("language: the app's active locale (ja too), the browser's when there is none", () => {
  const locale = (active) => ({ getSnapshot: () => ({ active, locales: [], revision: 1 }) });
  assert.equal(readAppLocale(locale("ja")), "ja");
  assert.equal(readAppLocale(locale("en")), "en");
  const browser = globalThis.navigator?.language ?? "zh";
  assert.equal(readAppLocale(undefined), browser);
  assert.equal(readAppLocale(locale("")), browser);
  assert.equal(readAppLocale({ getSnapshot: () => { throw new Error("x"); } }), browser);
});

test("language: the team's state call carries the app language", async () => {
  const calls = [];
  setAppLocalePref(() => "fr");
  try {
    const team = createTeam({ call: async (endpoint, payload) => { calls.push([endpoint, payload]); return { revision: 1, bots: [], rooms: [] }; }, feed: () => () => {}, every: () => () => {} });
    const release = team.retain();
    await settle();
    assert.equal(calls.find(([endpoint]) => endpoint === "state")[1].locale, "fr");
    release();
  } finally {
    setAppLocalePref(() => globalThis.navigator?.language ?? "zh");
  }
});

test("language: a switch tells the host at once while the team is in use; nothing while nobody holds it, or when only dictionaries change", async () => {
  let active = "zh";
  const listeners = new Set();
  const locale = { getSnapshot: () => ({ active, revision: 0 }), subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
  const publish = () => { for (const fn of [...listeners]) fn(); };
  const states = [];
  const team = createTeam({ call: async (endpoint, payload) => { if (endpoint === "state") states.push(payload.locale); return { revision: 1, bots: [], rooms: [] }; }, feed: () => () => {}, every: () => () => {}, locale: () => readAppLocale(locale) });
  const stop = watchAppLocale(locale, () => team.reread());
  active = "en";
  publish();
  await settle();
  assert.deepEqual(states, [], "not in use: no call");
  const release = team.retain();
  await settle();
  assert.deepEqual(states, ["en"]);
  publish();
  await settle();
  assert.deepEqual(states, ["en"], "same language republished (a dictionary registered): no call");
  active = "ja";
  publish();
  await settle();
  assert.deepEqual(states, ["en", "ja"]);
  stop();
  active = "de";
  publish();
  await settle();
  assert.deepEqual(states, ["en", "ja"], "stopped");
  release();
});
