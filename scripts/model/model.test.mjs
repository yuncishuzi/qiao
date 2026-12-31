// dsh-qiao-model: the default model of new sessions (node half) and the model panel (browser half).
//   vendor/dsh/node --test scripts/model/model.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const { MODEL_GLOBAL, addedFix, apply: applyHost, goneFix } = await import("../../internal/app/plugins/dsh-qiao-model/index.js");

test("the first service the user adds becomes the default; a default they already have stays", () => {
  const added = { provider: "my-relay", model: "m-1" };
  assert.deepEqual(addedFix(undefined, "my-relay", "m-1"), added);
  assert.deepEqual(addedFix({ provider: "deepseek-official", model: "x" }, "my-relay", "m-1"), added);
  assert.equal(addedFix({ provider: "deepseek-official", model: "x" }, "my-relay", "m-1", true), null, "DeepSeek with a key is a real default");
  assert.equal(addedFix({ provider: "my-other", model: "x" }, "my-relay", "m-1"), null);
  assert.equal(addedFix(undefined, "my-relay", undefined), null);
});

test("a deleted service the default still points at: the next one; anything else stays", () => {
  const next = { provider: "my-other", model: "x" };
  assert.deepEqual(goneFix({ provider: "my-relay", model: "m-1" }, next, "my-relay"), next);
  assert.equal(goneFix({ provider: "my-other", model: "m-1" }, next, "my-relay"), null);
  assert.equal(goneFix({ provider: "my-relay", model: "m-1" }, undefined, "my-relay"), null, "no other service");
});

test("node half: the hooks save the new default, and go away with the plugin", async () => {
  let now = { provider: "deepseek-official", model: "x" };
  const offs = [];
  const scope = { agentDefaultModel: { currentSelection: () => now, saveSelection: async (next) => { now = next; } }, effect: (fn) => offs.push(fn()) };
  applyHost({ inject: (_names, fn) => fn(scope) });
  await globalThis[MODEL_GLOBAL].providerAdded("my-relay", "m-1");
  assert.deepEqual(now, { provider: "my-relay", model: "m-1" });
  await globalThis[MODEL_GLOBAL].providerGone("my-relay", { provider: "my-other", model: "y" });
  assert.deepEqual(now, { provider: "my-other", model: "y" });
  offs.forEach((off) => off());
  assert.equal(globalThis[MODEL_GLOBAL], undefined);
});

// The browser half is one ModuleLoader factory: load it with a stub loader and stub React.
function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? { createElement: () => null } : {})); } } };
  new Function("window", readFileSync(new URL("../../internal/app/plugins/dsh-qiao-model/client.js", import.meta.url), "utf8"))(window);
  return exported;
}

test("provider order: the user's providers in catalog order, 调试剧本 (qiao-debug) last; agents on this computer left out", () => {
  const { orderProviders } = loadClient();
  const ids = (groups) => orderProviders(groups.map((id) => ({ id, models: [] }))).map((group) => group.id);
  assert.deepEqual(ids(["qiao-debug", "openai", "local-agent", "kimi"]), ["openai", "kimi", "qiao-debug"]);
});

test("a provider's model reads「服务商 · 模型」on the trigger; 调试 keeps the bare name", () => {
  const { isCustomProvider, modelTitle } = loadClient();
  assert.deepEqual([isCustomProvider("qiao-debug"), isCustomProvider("my-kimi")], [false, true]);
  const model = { id: "kimi-k3", name: "Kimi K3" };
  assert.equal(modelTitle({ id: "my-kimi", name: "月之暗面" }, model), "月之暗面 · Kimi K3");
  assert.equal(modelTitle({ id: "my-kimi", name: "" }, model), "Kimi K3", "no provider name: just the model");
  assert.equal(modelTitle(undefined, model), "Kimi K3");
  assert.equal(modelTitle({ id: "my-kimi", name: "月之暗面" }, model, false), "Kimi K3", "switched off in settings");
});

test("the model seat does not re-declare ModelSelect's child slot, and draws the team toggle through remote.agentTeams", async () => {
  // conversation.input.model.options is declared by dsh's ModelSelect; a second declarer throws "already declared"
  // and the team toggle never mounted. The seat now calls the same service as dsh's toggle instead.
  const { apply } = loadClient();
  // installCss only needs a document that already has the style (so it adds nothing).
  globalThis.document = { querySelector: () => ({}) };
  const injected = [];
  let spec = null;
  const slots = {
    inject: (_name, fn) => fn(),
    register: (s) => { spec = s; return () => {}; },
  };
  const ctx = {
    locale: { register: () => () => {}, bind: (ns) => (key) => `${ns}:${key}` },
    effect: (fn) => fn(),
    inject: (names, fn) => injected.push({ names, fn }),
  };
  apply(ctx);
  const seat = injected.find((i) => i.names.includes("modelDirectories"));
  seat.fn({ slots, modelDirectories: { directoryFor: () => ({ store: {}, load: async () => {}, select: async () => {} }) }, sessions: { subagentAddress: () => undefined } });
  assert.equal(spec.name, "conversation.input.model");
  assert.equal(spec.priority, -1);
  assert.equal(spec.children, undefined, "must not declare conversation.input.model.options again");
  const props = spec.inject("s1");
  assert.equal(await props.setTeam(true), "unavailable", "no agent-team service yet");
  const calls = [];
  const team = injected.find((i) => i.names.includes("remote.agentTeams"));
  team.fn({ remote: { agentTeams: { setEnabled: async (sessionId, enabled) => { calls.push([sessionId, enabled]); return enabled ? { ok: true } : { ok: false, error: { message: "busy" } }; } } } });
  assert.equal(await props.setTeam(true), null);
  assert.equal(await props.setTeam(false), "busy");
  assert.deepEqual(calls, [["s1", true], ["s1", false]]);
  delete globalThis.document;
});
