// 模型用 cua、cua_run_code 以后，desktop 记着的读得慢的树不再沿用（index.js 的 tools/post-execute）。真走插件的钩子。
//   cd /Volumes/Work/<仓库> && vendor/dsh/node --test scripts/desktop/carry-hook.test.mjs
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const home = await mkdtemp(join(tmpdir(), "carry-hook-"));
process.env.DSH_HOME = home;
after(() => rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
const { apply } = await import(join(PLUGIN, "index.js"));

/** 只记下 ctx.on 注册的钩子，别的接口都当成空的。 */
function fakeCtx() {
  const handlers = new Map();
  const noop = () => {};
  const ctx = new Proxy({}, {
    get: (_, k) => {
      if (k === "on") return (name, fn) => { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(fn); };
      if (k === "logger") return { warn: noop, info: noop, error: noop, debug: noop };
      if (k === "then") return undefined;
      return () => undefined;
    },
  });
  return { ctx, handlers };
}

test("post-execute: after cua or cua_run_code the kept tree is dropped; after desktop or another tool it stays", async () => {
  const { ctx, handlers } = fakeCtx();
  const states = new WeakMap();
  apply(ctx, { states });
  const hooks = handlers.get("tools/post-execute") ?? [];
  assert.ok(hooks.length >= 1);
  const run = async (name, agent) => { for (const h of hooks) await h({ name, agent, arguments: "{}" }, { content: [{ type: "text", text: "ok" }] }, async () => ({ kind: "allow" })); };
  for (const name of ["cua", "cua_run_code"]) {
    const agent = { session: { id: `s-${name}` } };
    states.set(agent, { carry: { key: "k" } });
    await run(name, agent);
    assert.equal(states.get(agent).carry, null, name);
  }
  for (const name of ["bash", "read"]) {
    const agent = { session: { id: `s-${name}` } };
    const carry = { key: "k" };
    states.set(agent, { carry });
    await run(name, agent);
    assert.equal(states.get(agent).carry, carry, name);
  }
});

test("execute: a model's own cua step that changes the screen waits its turn; a read, and desktop's own inner calls, do not", async () => {
  const { ctx, handlers } = fakeCtx();
  apply(ctx, { states: new WeakMap() });
  const hooks = handlers.get("tools/execute") ?? [];
  const run = (exec, body) => hooks.reduceRight((next, h) => () => h(exec, next), body)();
  const call = (id, name, args) => ({ name, callId: `c-${id}-${name}`, arguments: JSON.stringify(args), agent: { session: { id } }, signal: new AbortController().signal });
  const log = [];
  let open;
  const press = { method: "pressKey", params: { appHandle: "h", key: "a" } };
  const one = run(call("s1", "cua", press), async () => { log.push("s1"); await new Promise((r) => { open = r; }); return "ok"; });
  await new Promise((r) => setTimeout(r, 5));
  const two = run(call("s2", "cua_run_code", { code: "await app.click(1)" }), async () => { log.push("s2"); throw new Error("no"); }).catch(() => {});
  assert.equal(await run(call("s3", "cua", { method: "getState", params: {} }), async () => "read"), "read");
  // 程序里再调的那一下：同一个会话，不等自己。
  assert.equal(await run({ ...call("s1", "cua", press), parent: {} }, async () => "inner"), "inner");
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(log, ["s1"]);
  open();
  assert.equal(await one, "ok");
  await two;
  assert.deepEqual(log, ["s1", "s2"]);
  assert.equal(await run(call("s4", "cua", press), async () => "free"), "free", "an error puts it back");
});
