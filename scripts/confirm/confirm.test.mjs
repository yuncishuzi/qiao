// dsh-qiao-confirm: a card in the chat the user answers before a step that needs their OK, also with full access.
//   vendor/dsh/node --test scripts/confirm/confirm.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-confirm");
const { createCards } = await import(join(PLUGIN, "lib/cards.js"));
const plugin = await import(join(PLUGIN, "index.js"));
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("a card answers allow or deny, times out as timeout, and is withdrawn when the turn stops", async () => {
  const cards = createCards();
  const first = cards.ask({ sessionId: "s", topic: "mcp-add", fields: { name: "fs", command: "fs-mcp", args: 1 } });
  const [card] = cards.view().pending;
  assert.deepEqual({ topic: card.topic, fields: card.fields, sessionId: card.sessionId }, { topic: "mcp-add", fields: { name: "fs", command: "fs-mcp", args: "1" }, sessionId: "s" });
  assert.equal("settle" in card, false);
  assert.throws(() => cards.answer(card.id, "run"), (e) => e.code === "confirm/invalid");
  cards.answer(card.id, "allow");
  assert.equal(await first, "allow");
  assert.throws(() => cards.answer(card.id, "allow"), (e) => e.code === "confirm/stale");
  const second = cards.ask({ sessionId: "s" });
  cards.answer(cards.view().pending[0].id, "deny");
  assert.equal(await second, "deny");
  const quick = createCards({ timeoutMs: 20 });
  const keep = setTimeout(() => {}, 1000);
  assert.equal(await quick.ask({ sessionId: "s" }), "timeout");
  clearTimeout(keep);
  const controller = new AbortController();
  const stopped = quick.ask({ sessionId: "s", signal: controller.signal });
  controller.abort();
  assert.equal(await stopped, "cancel");
  assert.equal(await quick.ask({ sessionId: "s", signal: controller.signal }), "cancel", "already stopped");
  assert.deepEqual(quick.view().pending, []);
});

test("wait returns at once when behind, otherwise when the cards change", async () => {
  const cards = createCards();
  assert.equal((await cards.wait(-1)).version, 0);
  let got;
  const waiting = cards.wait(0).then((view) => { got = view; });
  await tick();
  assert.equal(got, undefined);
  const asked = cards.ask({ sessionId: "s" });
  await waiting;
  assert.equal(got.pending.length, 1);
  cards.answer(got.pending[0].id, "deny");
  await asked;
});

test("apply gives other plugins the card, on the session the user sees, and serves the card api", async () => {
  let route;
  const cleanups = [];
  const parent = { session: { id: "a", header: {} } };
  const ctx = {
    logger: { warn() {} },
    effect: (fn) => { const off = fn(); if (typeof off === "function") cleanups.push(off); },
    inject: (names, fn) => {
      if (names[0] === "connection") fn({ effect: (f) => f(), connection: { fetch: { register: (r) => { route = r; return () => {}; } } } });
      if (names[0] === "agents") fn({ agents: { get: (id) => (id === "a" ? parent : undefined) } });
    },
  };
  plugin.apply(ctx, { timeoutMs: 5000 });
  assert.equal(route.path, "/api/qiao-confirm");
  const call = (body) => route.fetch(new Request("http://x/api/qiao-confirm", { method: "POST", body: JSON.stringify(body) })).then((r) => r.json());
  const child = { id: "c", session: { id: "c", header: { origin: "subagent", parentSession: "a" } } };
  const asking = globalThis[plugin.CONFIRM_KEY].ask({ agent: child, topic: "mcp-add", fields: { name: "fs" } });
  const card = (await call({ op: "wait", since: -1 })).value.pending[0];
  assert.equal(card.sessionId, "a", "a subagent's card shows in its parent session");
  assert.equal((await call({ op: "answer", id: card.id, choice: "allow" })).ok, true);
  assert.equal(await asking, "allow");
  assert.equal((await call({ op: "answer", id: "gone", choice: "allow" })).error.code, "confirm/stale");
  assert.equal((await call({ op: "nope" })).error.code, "confirm/invalid");
  for (const off of cleanups) off();
  assert.equal(globalThis[plugin.CONFIRM_KEY], undefined, "taken away when the plugin goes");
});

// The browser half, loaded the way dsh's module loader does.
function loadClient() {
  let factory;
  const sandbox = { window: { __ModuleLoader__: { load: (def) => { factory = def.factory; } } }, setTimeout, Promise };
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), sandbox);
  return factory((name) => (name === "react" ? { createElement: (type, props, ...children) => ({ type, props, children }), useEffect() {}, useState: (v) => [v, () => {}] } : { Button: "Button" }));
}

test("client: a confirm card for adding an MCP server shows the program and arguments, with Don't add and Add", () => {
  const { DICTS, createCard, confirmView } = loadClient().__test;
  const t = (key, params) => DICTS.zh[key].replace("{name}", params?.name ?? "");
  const entry = { id: "c1", topic: "mcp-add", fields: { name: "cqaiot-access", command: "/Apps/a b/cqaiot-access", args: "mcp" } };
  // The client runs in its own vm context: compare plain copies of what it returns.
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(confirmView(t, entry).rows), [["程序", "/Apps/a b/cqaiot-access"], ["参数", "mcp"]]);
  const card = createCard({ t, postImpl: () => Promise.resolve() })({ matched: { entry } });
  const inner = card.children[0];
  assert.equal(inner.props.title, "添加 MCP 服务器「cqaiot-access」？");
  assert.deepEqual(inner.props.footer.children.map((b) => b.children[0]), ["不添加", "添加"]);
  assert.equal(confirmView(t, { ...entry, fields: { ...entry.fields, args: "" } }).rows[1][1], "（无）");
  // A topic this page does not know still gets a card the user can answer.
  assert.deepEqual(plain(confirmView(t, { topic: "later" })), { title: "需要你确认这一步", rows: [], note: "", yes: "确认", no: "不" });
  for (const key of Object.keys(DICTS.zh)) assert.ok(key in DICTS.en, `en has ${key}`);
});

test("client: the feed publishes new cards and withdraws answered ones", async () => {
  const { createFeed, PendingConfirm } = loadClient().__test;
  const views = [{ version: 1, pending: [{ id: "a", sessionId: "s" }, { id: "b", sessionId: "t" }] }, { version: 2, pending: [{ id: "b", sessionId: "t" }] }];
  const published = [];
  const removed = [];
  let feed;
  const postImpl = async (body) => {
    assert.equal(body.op, "wait");
    if (views.length === 0) {
      feed.stop();
      return { version: 3, pending: [] };
    }
    return views.shift();
  };
  feed = createFeed({ publish: (interaction) => { published.push(interaction); return () => removed.push(interaction.key); }, postImpl });
  feed.start();
  for (let i = 0; i < 10 && published.length + removed.length < 4; i++) await tick();
  assert.deepEqual(published.map((p) => [p.key, p.sessionId, p.kind]), [["qiao-confirm:a", "s", "qiao-confirm"], ["qiao-confirm:b", "t", "qiao-confirm"]]);
  assert.ok(published[0] instanceof PendingConfirm);
  assert.deepEqual(removed, ["qiao-confirm:a", "qiao-confirm:b"]);
});
