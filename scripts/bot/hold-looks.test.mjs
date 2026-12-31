// node --test scripts/bot/hold-looks.test.mjs
// 拖左右栏 / 栏宽过渡时巧仔头像先停（holdLooksWhileResizing 跟着 <html> 上 brand 标的属性走）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const SRC = readFileSync(join(ROOT, "internal/app/plugins/dsh-qiao-bot/client.js"), "utf8");

test("avatars are held while the brand marks a width drag or a panel animation, and let go after", () => {
  const observers = [];
  globalThis.MutationObserver = class { constructor(cb) { this.cb = cb; observers.push(this); } observe(target, opts) { this.target = target; this.opts = opts; } disconnect() { this.off = true; } };
  const attrs = new Set();
  const body = {};
  const doc = { body, documentElement: { hasAttribute: (k) => attrs.has(k) } };
  // 只取出这个函数和它要的 QiaoPFP.holdWithin，避免加载整个插件。
  const start = SRC.indexOf("\t\tfunction holdLooksWhileResizing(");
  const end = SRC.indexOf("\n\t\t}\n", start) + 4;
  const calls = [];
  const fn = new Function("QiaoPFP", `${SRC.slice(start, end)}; return holdLooksWhileResizing;`)({ holdWithin: (el, ms) => calls.push([el, ms]) });
  const stop = fn(doc);
  const mo = observers.at(-1);
  assert.deepEqual(mo.opts.attributeFilter, ["data-qiao-width-drag", "data-qiao-frame-anim"]);
  attrs.add("data-qiao-width-drag"); mo.cb([]);
  attrs.add("data-qiao-frame-anim"); mo.cb([]);
  assert.deepEqual(calls, [[body, Infinity]]);
  attrs.clear(); mo.cb([]);
  assert.deepEqual(calls, [[body, Infinity], [body, 0]]);
  attrs.add("data-qiao-frame-anim"); mo.cb([]);
  stop();
  assert.ok(mo.off);
  assert.deepEqual(calls.at(-1), [body, 0], "unload lets go");
});

test("the hold is wired at apply", () => {
  assert.match(SRC, /ctx\.effect\(\(\) => holdLooksWhileResizing\(document\), "qiao-bot: hold avatars while side panels resize"\)/);
});

test("the Bot composer has its own height (starts automatic, not saved, not the Agent one), bounds borrowed", async () => {
  const start = SRC.indexOf("\t\tconst botHeightsCache = new WeakMap();");
  const end = SRC.indexOf("\n\t\t}\n", SRC.indexOf("function botHeightsOf(", start)) + 4;
  const botHeightsOf = new Function(`${SRC.slice(start, end)}; return botHeightsOf;`)();
  assert.equal(botHeightsOf(null), null, "no composer plugin: no grip");
  const shared = { min: 48, max: () => 900, get: () => 300 };
  const a = botHeightsOf(shared);
  assert.equal(a, botHeightsOf(shared), "one per page load");
  assert.equal(a.get(), null, "default height unchanged even if Agent saved one");
  let seen = 0;
  const off = a.subscribe(() => seen++);
  a.set(200); a.set(200);
  assert.equal(a.get(), 200);
  assert.equal(seen, 1);
  await a.save();
  assert.equal(shared.get(), 300, "Agent's height untouched");
  assert.equal(a.min, 48);
  assert.equal(a.max(), 900);
  off();
  assert.match(SRC, /const heights = PHONE \? null : botHeightsOf\(globalThis\[COMPOSER_HEIGHT\] \?\? null\);/);
});

test("the side panel resizer stops following every frame while the brand hides the chat", () => {
  assert.match(SRC, /root\.getAttribute\("data-qu-resizing"\) === "x" && !root\.hasAttribute\("data-qiao-width-drag"\)\) latest\.current\.drag/);
});
