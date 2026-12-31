// The Stop button of a Bot's own chat (2026-12-07): the team action calls the host's
// stop-chat (qiao-bot qiao/stop-words.js); a host from before it (a paired computer not yet
// updated) gets "停" sent instead, which it stops on without a model call (§39.10).
// Run with the runtime's Node: "$RT/node" --test scripts/bot/chat-stop.test.mjs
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

const { createTeam } = loadClient();
const teamWith = (answer) => {
  const calls = [];
  const team = createTeam({ call: async (endpoint, payload) => { calls.push([endpoint, payload]); return answer(endpoint, payload); }, feed: () => () => {}, every: () => () => {} });
  return { team, calls: () => calls.filter(([endpoint]) => endpoint !== "state") };
};

test("stopChat calls the host's stop-chat for that Bot", async () => {
  const { team, calls } = teamWith((endpoint) => endpoint === "stop-chat" ? true : {});
  assert.equal(await team.actions.stopChat("b1"), true);
  assert.deepEqual(calls(), [["stop-chat", { botId: "b1" }]]);
});

test("a host without stop-chat gets \"停\" sent to that chat; other errors are not hidden", async () => {
  const old = teamWith((endpoint) => {
    if (endpoint === "stop-chat") throw new Error("Unknown endpoint stop-chat");
    return endpoint === "send" ? true : {};
  });
  await old.team.actions.stopChat("b1");
  assert.deepEqual(old.calls(), [["stop-chat", { botId: "b1" }], ["send", { sessionId: "b1", text: "停" }]]);
  const down = teamWith((endpoint) => {
    if (endpoint === "stop-chat") throw new Error("offline");
    return {};
  });
  await assert.rejects(down.team.actions.stopChat("b1"), /offline/);
  assert.deepEqual(down.calls().map(([endpoint]) => endpoint), ["stop-chat"]);
});

test("the button's words in both languages", () => {
  const source = readFileSync(CLIENT, "utf8");
  assert.match(source, /"composer\.stop": "停止"/);
  assert.match(source, /"composer\.stop": "Stop"/);
});
