// node --test scripts/custom-models/custom-models.test.mjs
// dsh-qiao-custom-models (Settings → Custom models): the host store only ever touches the user's own declared routes in
// llm-pi-ai's user layer (never pi-ai's catalog, never Qiao's gateway), keys go to the credential store and are never
// read back to the page, input checks, ids, deleting; and the page's copy and request body.
// The real dsh path (save → Agent turn → delete) is in scripts/dsh-compat/boot.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-custom-models");
const host = await import(pathToFileURL(join(PLUGIN, "index.js")).href);

/** Fake dsh seams: llm-pi-ai's settings section (base / user layers), the credential store, the provider directory. */
function fakeDsh({ catalog = ["openai", "anthropic", "deepseek"], user = {}, base = {}, keys = {}, removed = () => {}, known = () => undefined, listed } = {}) {
  const state = { user: structuredClone(user), base: structuredClone(base), revision: 1, keys: { ...keys }, mutations: [], discovered: [] };
  const value = () => ({ providers: { ...state.base.providers, ...state.user.providers } });
  const settings = {
    describe: () => [{ ns: "llm-pi-ai", revision: state.revision, value: value(), user: state.user, base: state.base }],
    async mutate(ns, ops, revision) {
      assert.equal(ns, "llm-pi-ai");
      assert.equal(revision, state.revision, "writes carry the revision they read");
      state.mutations.push(ops);
      for (const op of ops) {
        state.user.providers ??= {};
        if (op.op === "set") state.user.providers[op.path[1]] = op.value;
        else delete state.user.providers[op.path[1]];
      }
      state.revision++;
    },
  };
  const credentials = {
    describe: async (ref) => ({ configured: ref in state.keys, writable: true }),
    set: async (ref, v) => { state.keys[ref] = v; },
    unset: async (ref) => { delete state.keys[ref]; },
    resolve: async (ref) => (ref in state.keys ? { value: state.keys[ref], source: "file" } : undefined),
  };
  const llm = {
    listConfigurableProviders: () => [
      ...catalog.map((provider) => ({ provider, settingsNs: "llm-pi-ai", declared: false })),
      ...Object.keys(state.user.providers ?? {}).filter((id) => !catalog.includes(id)).map((provider) => ({ provider, settingsNs: "llm-pi-ai", declared: true })),
    ],
    async discoverModels(ns, request) {
      state.discovered.push(request);
      return listed ?? [{ id: "m-1", contextWindow: 200000, maxTokens: 64000 }, { id: "m-2" }];
    },
  };
  return { state, store: host.createStore({ settings, credentials, llm, removed, known }) };
}

const SERVICE = { name: "My Relay", api: "openai-completions", baseURL: "https://relay.example/v1/", key: "sk-abc", models: [{ id: "m-1" }, { id: "m-2" }, { id: "m-1" }, { id: " " }] };

test("save: a new route my-<name> in the user layer, key in the credential store, conservative defaults, nothing of pi-ai's catalog", async () => {
  const { state, store } = fakeDsh();
  const { id, services } = await store.save(SERVICE);
  assert.equal(id, "my-my-relay");
  assert.deepEqual(state.user.providers[id], { displayName: "My Relay", api: "openai-completions", baseURL: "https://relay.example/v1", apiKeyEnv: "MY_MY_RELAY_API_KEY", defaultContextWindow: 128000, defaultMaxTokens: 8192, models: [{ id: "m-1", input: ["text"] }, { id: "m-2", input: ["text"] }] });
  assert.equal(state.keys.MY_MY_RELAY_API_KEY, "sk-abc");
  assert.deepEqual(services, [{ id, name: "My Relay", api: "openai-completions", baseURL: "https://relay.example/v1", models: [{ id: "m-1", input: ["text"] }, { id: "m-2", input: ["text"] }], key: true }]);
  // The list never carries a key, and never pi-ai's catalog.
  assert.ok(!JSON.stringify(await store.list()).includes("sk-abc"));
  assert.ok(!JSON.stringify(await store.list()).includes("openai\""));
});

test("per-model fields like dsh's catalog: name, context window, max output (≤ window), images, reasoning levels", async () => {
  const { state, store } = fakeDsh();
  const { id } = await store.save({ ...SERVICE, models: [
    { id: "big", name: "Big one", contextWindow: "200000", maxTokens: 64000, input: ["text", "image"], reasoningEfforts: { off: null, low: "low", high: " high " } },
    { id: "small", name: "small", contextWindow: 1000, maxTokens: 64000, reasoningEfforts: {} },
  ] });
  assert.deepEqual(state.user.providers[id].models, [
    { id: "big", name: "Big one", contextWindow: 200000, maxTokens: 64000, input: ["text", "image"], reasoningEfforts: { off: null, low: "low", high: "high" } },
    { id: "small", contextWindow: 1000, maxTokens: 1000, input: ["text"] },
  ]);
  // Round trip through list.
  assert.deepEqual((await store.list()).services[0].models[0], state.user.providers[id].models[0]);
});

test("reasoning levels follow llm-pi-ai's rules", () => {
  assert.equal(host.checkEfforts(undefined, "m"), undefined);
  assert.deepEqual(host.checkEfforts({ off: "", high: "x" }, "m"), { off: null, high: "x" });
  assert.throws(() => host.checkEfforts({ low: "" }, "m"), { code: "custom/efforts" });
  assert.throws(() => host.checkEfforts({ off: null }, "m"), { code: "custom/efforts" });
  assert.throws(() => host.checkEfforts({ turbo: "t" }, "m"), { code: "custom/efforts" });
});

test("list: only the user's own declared routes (not catalog providers they configured elsewhere, not base-layer ones); old image flag kept", async () => {
  const { store } = fakeDsh({
    user: { providers: { openai: { apiKeyEnv: "OPENAI_API_KEY" }, "my-a": { displayName: "A", api: "anthropic-messages", baseURL: "https://a.example", apiKeyEnv: "MY_A_API_KEY", models: [{ id: "x" }], defaultInput: ["text", "image"] } } },
    base: { providers: { qiao: { api: "openai-completions" } } },
  });
  assert.deepEqual((await store.list()).services.map((s) => [s.id, s.models[0].input, s.key]), [["my-a", ["text", "image"], false]]);
});

test("edit: blank key keeps the key; a gone or catalog service is refused", async () => {
  const { state, store } = fakeDsh();
  const { id } = await store.save(SERVICE);
  await store.save({ id, name: "Renamed", api: "anthropic-messages", baseURL: "http://10.0.0.2:8000", key: "", models: [{ id: "only" }] });
  assert.equal(state.keys.MY_MY_RELAY_API_KEY, "sk-abc");
  assert.equal(state.user.providers[id].displayName, "Renamed");
  await assert.rejects(store.save({ ...SERVICE, id: "my-nope" }), { code: "custom/missing" });
  await assert.rejects(store.save({ ...SERVICE, id: "openai" }), { code: "custom/missing" }, "cannot edit a catalog provider through this page");
});

test("checks: protocol, address, models, name, key, levels; a new service needs a key", async () => {
  const { store } = fakeDsh();
  await assert.rejects(store.save({ ...SERVICE, api: "bedrock" }), { code: "custom/protocol" });
  await assert.rejects(store.save({ ...SERVICE, baseURL: "ftp://x" }), { code: "custom/url" });
  await assert.rejects(store.save({ ...SERVICE, models: [{ id: " " }] }), { code: "custom/models" });
  await assert.rejects(store.save({ ...SERVICE, name: "  " }), { code: "custom/name" });
  await assert.rejects(store.save({ ...SERVICE, key: "OPENAI_API_KEY=sk-1" }), { code: "custom/key" });
  await assert.rejects(store.save({ ...SERVICE, key: "" }), { code: "custom/key" });
  await assert.rejects(store.save({ ...SERVICE, models: [{ id: "m", reasoningEfforts: { high: "" } }] }), { code: "custom/efforts" });
});

test("ids never collide with pi-ai's catalog or each other; non-ASCII names get my-1, my-2", () => {
  const taken = new Set(["openai", "my-relay"]);
  assert.equal(host.newId("Relay", taken), "my-relay-2");
  assert.equal(host.newId("中转站", new Set()), "my-1");
  assert.equal(host.newId("中转站", new Set(["my-1"])), "my-2");
  assert.equal(host.newId("OpenAI", new Set()), "my-openai");
  assert.match(host.newId("x".repeat(80), new Set()), /^my-x{1,32}$/);
});

test("discover: typed key, or the stored one only for the saved address; models come back with what the endpoint reports", async () => {
  const { state, store } = fakeDsh();
  assert.deepEqual((await store.discover({ api: "openai-completions", baseURL: "https://relay.example/v1", key: "sk-typed" })).models, [{ id: "m-1", contextWindow: 200000, maxTokens: 64000, input: ["text"] }, { id: "m-2", input: ["text"] }]);
  assert.equal(state.discovered.at(-1).apiKey, "sk-typed");
  const { id } = await store.save(SERVICE);
  await store.discover({ api: "openai-completions", baseURL: "https://relay.example/v1", key: "", id });
  assert.equal(state.discovered.at(-1).apiKey, "sk-abc");
  await store.discover({ api: "openai-completions", baseURL: "https://elsewhere.example/v1", key: "", id });
  assert.equal(state.discovered.at(-1).apiKey, undefined);
});

test("remove: the route and the key this page made go; a gone id is refused", async () => {
  const { state, store } = fakeDsh();
  const { id } = await store.save(SERVICE);
  assert.deepEqual((await store.remove({ id })).services, []);
  assert.equal(state.user.providers[id], undefined);
  assert.equal(state.keys.MY_MY_RELAY_API_KEY, undefined);
  await assert.rejects(store.remove({ id }), { code: "custom/missing" });
});

test("remove tells dsh-qiao-model which service went (the default may point at it); a failure there does not fail the delete", async () => {
  const gone = [];
  const { store } = fakeDsh({ removed: (id) => gone.push(id) });
  const { id } = await store.save(SERVICE);
  await store.remove({ id });
  assert.deepEqual(gone, [id]);
  const broken = fakeDsh({ removed: () => Promise.reject(new Error("no")) });
  const made = await broken.store.save(SERVICE);
  assert.deepEqual((await broken.store.remove({ id: made.id })).services, []);
});

// ── the page ────────────────────────────────────────────────────────────────

function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? { useEffect() {}, useState: (v) => [v, () => {}] } : name === "react/jsx-runtime" ? { jsx() {}, jsxs() {} } : {})); } } };
  new Function("window", readFileSync(join(PLUGIN, "client.js"), "utf8"))(window);
  return exported.__test;
}

test("page: same copy keys in both languages, the three protocols, no provider names besides DeepSeek (one key, its own row)", () => {
  const T = loadClient();
  assert.deepEqual(Object.keys(T.DICTS.en).sort(), Object.keys(T.DICTS.zh).sort());
  assert.deepEqual(T.PROTOCOLS, host.PROTOCOLS);
  const source = readFileSync(join(PLUGIN, "client.js"), "utf8");
  for (const name of ["kimi", "moonshot", "zhipu", "glm", "qwen", "dashscope", "volc", "siliconflow", "openrouter", "api.openai.com", "claude"]) {
    assert.ok(!source.toLowerCase().includes(name), name);
  }
});

test("page: rows round-trip the host's models; discovered ones merge in after the ones already there", () => {
  const T = loadClient();
  const model = { id: "big", name: "Big", contextWindow: 200000, maxTokens: 64000, input: ["text", "image"], reasoningEfforts: { off: null, low: "low", high: "high" } };
  assert.deepEqual(T.modelOf(T.rowOf(model)), model);
  assert.deepEqual(T.modelOf(T.rowOf({ id: "p" })), { id: "p", input: ["text"] });
  const row = { ...T.rowOf({ id: "x" }), reasoning: true, levels: [{ level: "off", value: "" }, { level: "high", value: " hi " }] };
  assert.deepEqual(T.modelOf(row).reasoningEfforts, { off: null, high: "hi" });
  assert.equal(T.modelOf({ ...row, reasoning: false }).reasoningEfforts, undefined, "switched off: no levels sent");
  const merged = T.mergeDiscovered([T.rowOf({ id: "a", name: "mine" }), T.rowOf()], [{ id: "a", name: "theirs" }, { id: "b" }]);
  assert.deepEqual(merged.map((r) => [r.id, r.name]), [["a", "mine"], ["b", ""]]);
  const body = T.draftBody({ ...T.emptyDraft(), name: " A ", baseURL: " https://a/v1 ", models: [T.rowOf({ id: " x " }), T.rowOf()] });
  assert.deepEqual(body, { name: "A", api: "openai-completions", baseURL: "https://a/v1", models: [{ id: "x", input: ["text"] }] });
  assert.equal(T.draftBody({ ...T.draftOf({ id: "my-a", name: "A", api: "anthropic-messages", baseURL: "u", models: [{ id: "m" }] }), key: "k" }).id, "my-a");
  assert.equal(T.DEFAULT_CONTEXT_WINDOW, host.DEFAULT_CONTEXT_WINDOW);
  assert.equal(T.DEFAULT_MAX_TOKENS, host.DEFAULT_MAX_TOKENS);
  assert.deepEqual(T.LEVELS, host.THINKING_LEVELS);  // The picker's filter: ID or display name, any case.
  assert.equal(T.matches({ id: "gpt-x", name: "Big" }, "BIG"), true);
  assert.equal(T.matches({ id: "gpt-x" }, "x"), true);
  assert.equal(T.matches({ id: "gpt-x" }, "zzz"), false);
  assert.equal(T.matches({ id: "gpt-x" }, "  "), true);
});

// 图片发给只能看文字的自定义模型（images.js）：发之前把图换成一行字；Qiao 网关、能看图的模型、Bot 会话里还没读的图都不碰。
const images = await import(pathToFileURL(join(PLUGIN, "images.js")).href);

function fakeLlm({ input = { "my-x/text": ["text"], "my-x/vision": ["text", "image"] } } = {}) {
  const calls = [];
  let listener = null;
  const ctx = {
    on(event, fn) {
      assert.equal(event, "llm/stream");
      listener = fn;
      return () => {};
    },
    llm: {
      async resolveModelInfo(provider, model) {
        const modalities = input[`${provider}/${model}`];
        if (modalities === null) throw new Error("unknown model");
        return modalities === undefined ? {} : { inputModalities: modalities };
      },
      // 换好的请求从头再走一遍：再经过 listener，没有图就到 adapter
      stream: (options) => run(options),
    },
  };
  function run(options) {
    return listener(options, () => (async function* adapter() {
      calls.push(options);
      yield { type: "finish" };
    })());
  }
  return { ctx, calls, run };
}

const image = (extra = {}) => ({ type: "image", attachment: { attachmentId: "sha256:0123456789abcdef", name: "shot.png" }, ...extra });
const drain = async (iterable) => {
  for await (const _ of iterable);
};

test("images to a text-only custom model become text before sending: this turn's tell the user, older ones just mark the spot", async () => {
  const fake = fakeLlm();
  images.installImageGuard(fake.ctx, { isBotSession: () => false });
  const messages = [
    { role: "user", content: [{ type: "text", text: "look" }, image({ offloaded: true })] },
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
    { role: "user", content: [image(), { type: "text", text: "and this" }] },
  ];
  await drain(fake.run({ provider: "my-x", model: "text", sessionId: "s1", messages }));
  assert.equal(fake.calls.length, 1);
  const sent = fake.calls[0].messages;
  assert.ok(!images.hasImages(sent), "no image block left (llm-pi-ai counts offloaded ones too)");
  assert.match(sent[0].content[1].text, /^\[Image "shot\.png" was here; the current model cannot see images\.\]$/);
  assert.match(sent[2].content[0].text, /cannot see images, so it was not sent\. Tell the user/);
  assert.equal(sent[2].content[1].text, "and this");
  assert.equal(messages[2].content[0].type, "image", "the session's own messages are not changed");
});

test("Qiao's gateway, image-capable or unknown models, and requests without images pass through untouched", async () => {
  const fake = fakeLlm({ input: { "my-x/text": ["text"], "my-x/vision": ["text", "image"], "my-x/broken": null } });
  images.installImageGuard(fake.ctx, { isBotSession: () => false });
  const withImage = [{ role: "user", content: [image()] }];
  for (const [provider, model] of [["qiao", "flash"], ["deepseek-account", "text"], ["my-x", "vision"], ["my-x", "unlisted"], ["my-x", "broken"]]) {
    await drain(fake.run({ provider, model, messages: withImage }));
    assert.equal(fake.calls.at(-1).messages, withImage, `${provider}/${model}`);
  }
  const plain = [{ role: "user", content: [{ type: "text", text: "hi" }] }];
  await drain(fake.run({ provider: "my-x", model: "text", messages: plain }));
  assert.equal(fake.calls.at(-1).messages, plain);
});

test("in a Bot session, live images are left for qiao-bot to read as text; offloaded ones are still replaced", async () => {
  const fake = fakeLlm();
  images.installImageGuard(fake.ctx, { isBotSession: (id) => id === "bot-1" });
  const live = [{ role: "user", content: [image()] }];
  await drain(fake.run({ provider: "my-x", model: "text", sessionId: "bot-1", messages: live }));
  assert.equal(fake.calls.at(-1).messages, live, "qiao-bot's own llm/stream listener reads these");
  const old = [{ role: "user", content: [image({ offloaded: true }), { type: "text", text: "[Image read by X]" }] }];
  await drain(fake.run({ provider: "my-x", model: "text", sessionId: "bot-1", messages: old }));
  assert.ok(!images.hasImages(fake.calls.at(-1).messages));
});

test("a screenshot in a tool result after the last reply is not 'this turn's image': no tell-the-user note on every step", () => {
  const sent = images.withoutImages([
    { role: "user", content: [{ type: "text", text: "open the page" }] },
    { role: "assistant", content: [{ type: "tool-call", id: "t1" }] },
    { role: "tool", content: [image()] },
  ]);
  assert.match(sent[2].content[0].text, /was here; the current model cannot see images/);
});

test("page: the small-task model list and the Bailian group: every string is there in both languages; routes keep slashes and colons", () => {
  const source = readFileSync(join(PLUGIN, "client.js"), "utf8");
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? { createElement: () => null } : {})); } } };
  new Function("window", source)(window);
  const { DICTS, routeValue, smallOptions } = exported.__test;
  const body = source.slice(source.indexOf("function OwnModels("), source.indexOf("function CustomModels("));
  const keys = [...body.matchAll(/\bt\(([^()]*)\)/g)].flatMap(([, args]) => [...args.matchAll(/"([\w./]+)"/g)].map((m) => m[1]));
  assert.ok(keys.length > 20, String(keys.length));
  for (const lang of ["zh", "en"]) for (const key of [...keys, "error.bailian/key", "error.bailian/space", "error.bailian/plan", "error.models/gone"]) assert.ok(DICTS[lang][key], `${lang} ${key}`);
  const t = (key, values = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
  const state = { auto: { name: "Flash", light: true }, models: [{ provider: "my-relay", providerName: "中转", id: "org/m:1", name: "M1" }] };
  assert.deepEqual(smallOptions(state, t), [{ value: "", label: "自动（Flash）" }, { value: '["my-relay","org/m:1"]', label: "M1", group: "中转" }]);
  assert.equal(smallOptions({ auto: null, models: [] }, t)[0].label, "自动");
  assert.deepEqual(JSON.parse(routeValue({ provider: "my-relay", model: "org/m:1" })), ["my-relay", "org/m:1"]);
  assert.equal(routeValue(null), "");
});

const { buildIndex, knownModel } = await import(pathToFileURL(join(PLUGIN, "known.js")).href);

test("a listing that gives only ids: images, context and max output come from the runtime's catalogue; what the service says wins", async () => {
  const known = (id) => ({ "see-1": { input: ["text", "image"], contextWindow: 256000, maxTokens: 32000 }, "both": { input: ["text", "image"], contextWindow: 9, maxTokens: 9 } })[id];
  const { store } = fakeDsh({ known, listed: [{ id: "see-1" }, { id: "both", contextWindow: 1000, maxTokens: 100, inputModalities: ["text"] }, { id: "nobody-knows" }] });
  assert.deepEqual((await store.discover({ api: "openai-completions", baseURL: "https://r.example/v1", key: "sk-a" })).models, [
    { id: "see-1", contextWindow: 256000, maxTokens: 32000, input: ["text", "image"] },
    { id: "both", contextWindow: 1000, maxTokens: 100, input: ["text"] },
    { id: "nobody-knows", input: ["text"] },
  ]);
  assert.deepEqual(store.lookup({ ids: ["see-1", "nobody-knows", "", 3] }).models, { "see-1": known("see-1") });
});

test("the catalogue index: most hosts decide images, the smallest limits win, prefixes, dates and tags match the same model", () => {
  const map = buildIndex([
    { id: "Maker/Eye-2", type: "chat", input: ["text", "image"], contextWindow: 1000, maxTokens: 500 },
    { id: "eye-2:free", type: "chat", input: ["text", "image"], contextWindow: 900, maxTokens: 600 },
    { id: "eye-2", type: "chat", input: ["text"], contextWindow: 1000, maxTokens: 600 },
    { id: "painter", type: "image", input: ["text", "image"] },
  ]);
  const eye = { input: ["text", "image"], contextWindow: 900, maxTokens: 500 };
  for (const id of ["eye-2", "maker/eye-2", "EYE-2", "eye-2-20260101", "eye-2-2026-01-01", "eye-2-latest"]) assert.deepEqual(knownModel(id, map), eye, id);
  assert.equal(knownModel("eye-20", map), undefined);
  assert.equal(knownModel("painter", map), undefined, "not a chat model");
});

test("the runtime's own catalogue is found and knows models that see images", { skip: !process.env.QIAO_DSH_PACKAGE && !process.execPath.includes("vendor") }, () => {
  assert.deepEqual(knownModel("qwen3.8-flash")?.input, ["text", "image"]);
  assert.deepEqual(knownModel("deepseek-v4-flash")?.input, ["text"]);
});

test("a typed model id gets the same fields once; what the user filled in or ticked stays", async () => {
  const { fillKnown, fillRows, rowOf, pickNote } = loadClient();
  const see = { input: ["text", "image"], contextWindow: 256000, maxTokens: 32000 };
  const typed = { ...rowOf(), id: " see-1 ", maxTokens: "10" };
  const ask = async (op, { ids }) => (assert.deepEqual([op, ids], ["known", ["see-1"]]), { models: { "see-1": see } });
  const [row] = await fillKnown([typed], ask);
  assert.deepEqual([row.image, row.contextWindow, row.maxTokens, row.fresh], [true, "256000", "10", false]);
  assert.deepEqual(fillRows([{ ...typed, fresh: false }], { "see-1": see })[0].image, false, "ticked off by the user");
  assert.equal(rowOf({ id: "saved" }).fresh, false, "a saved or listed model is not filled again");
  assert.deepEqual(await fillKnown([typed], async () => { throw new Error("offline"); }), [typed]);
  const t = (key) => key;
  assert.deepEqual([pickNote(t, { id: "a", name: "A", input: ["text", "image"] }), pickNote(t, { id: "a", input: ["text"] })], [" · A · sees", ""]);
});

test("page: 「模型名前显示服务商」 applies at once, and goes back when it can't be saved", async () => {
  let exported;
  const events = [], cells = [];
  let at = 0;
  const jsx = (type, props) => ({ type, props });
  const window = {
    dispatchEvent: (event) => events.push(event.type),
    __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? {
      useEffect() {},
      useState: (v) => { const i = at++; if (!(i in cells)) cells[i] = typeof v === "function" ? v() : v; return [cells[i], (next) => { cells[i] = next; }]; },
    } : name === "react/jsx-runtime" ? { jsx, jsxs: jsx } : name === "dsh-qiao-ui" ? { SettingsGroup: "group", SettingsRow: "row", Switch: "switch" } : {})); } },
  };
  new Function("window", readFileSync(join(PLUGIN, "client.js"), "utf8"))(window);
  const { ProviderRow, sendProvider } = exported.__test;
  const sent = [];
  let fail = false;
  const row = () => { at = 0; return ProviderRow({ t: (key) => key, send: async (value) => { sent.push(value); if (fail) throw new Error("no"); } }).props.children.props; };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const before = globalThis.__QIAO_SETTINGS__;
  try {
    globalThis.__QIAO_SETTINGS__ = {};
    assert.equal(row().control.props.checked, true, "on until turned off");
    row().control.props.onChange(false);
    assert.equal(globalThis.__QIAO_SETTINGS__.modelProvider, "off");
    await settle();
    assert.equal(row().control.props.checked, false);
    fail = true;
    row().control.props.onChange(true);
    await settle();
    assert.deepEqual([row().control.props.checked, row().error, globalThis.__QIAO_SETTINGS__.modelProvider], [false, "provider.error", "off"]);
    assert.deepEqual(sent, ["off", "on"]);
    assert.deepEqual([...new Set(events)], ["qiao:model-provider"]);
  } finally {
    globalThis.__QIAO_SETTINGS__ = before;
  }
  const calls = [];
  await sendProvider("on", async (url, init) => (calls.push([url, JSON.parse(init.body)]), { ok: true, status: 200, json: async () => ({ ok: true }) }));
  assert.deepEqual(calls, [["api/qiao-settings", { op: "model-provider", value: "on" }]]);
});
