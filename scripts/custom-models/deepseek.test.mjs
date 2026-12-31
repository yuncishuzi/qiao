// DeepSeek 官方：填一个 Key 就接上，删掉就撤掉；默认模型跟着走。
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkKey, createStore } from "../../internal/app/plugins/dsh-qiao-custom-models/index.js";
import { createDeepSeek, DEEPSEEK, DEEPSEEK_KEY, keyRefused } from "../../internal/app/plugins/dsh-qiao-custom-models/deepseek.js";
import { served } from "../../internal/app/plugins/dsh-qiao-local/lib/roles.js";

function setup({ stored = {}, env = {}, refused = async () => false } = {}) {
  const keys = new Map(Object.entries(stored));
  const log = [];
  let on = false;
  const credentials = {
    describe: async (ref) => (keys.has(ref) ? { configured: true, source: "file" } : ref in env ? { configured: true, source: "env" } : { configured: false }),
    set: async (ref, value) => void keys.set(ref, value),
    unset: async (ref) => void keys.delete(ref),
  };
  const llm = {
    listProviders: async () => (on ? [{ id: DEEPSEEK, name: "DeepSeek API" }] : []),
    listModels: async () => { if (!on) throw new Error("no route"); return [{ id: "deepseek-flash", name: "Flash", inputModalities: ["text", "image"] }, { id: "deepseek-v4-pro" }]; },
    listConfigurableProviders: () => [],
  };
  const deepseek = createDeepSeek({ credentials, llm, check: checkKey, refused, mount: async () => { on = true; log.push("mount"); return async () => { on = false; log.push("unmount"); }; } });
  const store = createStore({ settings: { describe: () => [] }, credentials, llm, deepseek, added: (...a) => log.push(["added", ...a]), removed: (...a) => log.push(["removed", ...a]) });
  return { keys, log, llm, deepseek, store };
}

test("没填 Key：不接上，列表里只说没有", async () => {
  const s = setup();
  await s.deepseek.sync();
  assert.deepEqual(s.log, []);
  assert.deepEqual((await s.store.list()).deepseek, { key: false, models: [] });
});
test("填 Key：存好、接上、成为默认，小任务也能选到它；换 Key 不再动默认", async () => {
  const s = setup();
  const value = await s.store.official({ key: " sk-abc " });
  assert.equal(s.keys.get(DEEPSEEK_KEY), "sk-abc");
  assert.deepEqual(value.deepseek, { key: true, models: ["Flash", "deepseek-v4-pro"] });
  assert.deepEqual(s.log, ["mount", ["added", DEEPSEEK, "deepseek-flash"]]);
  assert.deepEqual((await served(s.llm)).map((m) => m.id), ["deepseek-flash", "deepseek-v4-pro"]);
  await s.store.official({ key: "sk-def" });
  assert.equal(s.log.length, 2);
});
test("终端环境变量里的 Key 不算：没在 Qiao 里填过就不接上", async () => {
  const s = setup({ env: { [DEEPSEEK_KEY]: "sk-env" } });
  await s.deepseek.sync();
  assert.deepEqual(s.log, []);
  assert.equal((await s.store.list()).deepseek.key, false);
});
test("启动时已经有 Key：直接接上，只接一次", async () => {
  const s = setup({ stored: { [DEEPSEEK_KEY]: "sk-abc" } });
  await Promise.all([s.deepseek.sync(), s.deepseek.sync()]);
  assert.deepEqual(s.log, ["mount"]);
});
test("删 Key：撤掉，再通知默认模型和助手", async () => {
  const s = setup({ stored: { [DEEPSEEK_KEY]: "sk-abc" } });
  await s.deepseek.sync();
  const value = await s.store.official({ key: null });
  assert.equal(s.keys.size, 0);
  assert.equal(value.deepseek.key, false);
  assert.deepEqual(s.log, ["mount", "unmount", ["removed", DEEPSEEK, undefined]]);
});
test("官方不认的 Key、格式不对的：不存", async () => {
  const s = setup({ refused: async () => true });
  await assert.rejects(s.store.official({ key: "sk-bad" }), { code: "custom/deepseek-key" });
  await assert.rejects(s.store.official({ key: "a b" }), { code: "custom/key" });
  assert.equal(s.keys.size, 0);
});
test("验 Key：只有 401、403 算不对，连不上照样存", async () => {
  const say = (status) => async () => ({ status });
  assert.equal(await keyRefused("k", say(401)), true);
  assert.equal(await keyRefused("k", say(200)), false);
  assert.equal(await keyRefused("k", say(500)), false);
  assert.equal(await keyRefused("k", async () => { throw new Error("offline"); }), false);
});
