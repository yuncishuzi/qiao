// Tests for dsh-qiao-browser's lib/stale-pages.js: page content the model read earlier is
// made smaller once the page has been read again, and only when that pays.
// Run with the runtime's Node: "$RT/node" --test scripts/browser/stale-pages.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-browser");
const { COLD_MS, STUBBED, TRIMMED, install, pageLines, pageState, plan, stubPage, trimPage } = await import(join(PLUGIN, "lib/stale-pages.js"));

const page = (url, lines, title = "订单后台") => `url: ${url}\ntitle: ${title}\nscroll: 0/900px\n\n${lines.join("\n")}\n`;
const filler = (label, count) => Array.from({ length: count }, (_, i) => `text: ${label}第 ${i + 1} 段，这里是一段正文，讲的是这个页面上的内容，凑够一行的长度。`);
const controls = (count, from = 1) => Array.from({ length: count }, (_, i) => `button "操作 ${i + 1}" [@e${from + i}]`);

test("a page is told from other text, and from one already made smaller", () => {
  assert.equal(pageState(page("https://a.com/", ["text: 你好"])), "live");
  assert.equal(pageState("total 12\ndrwxr-xr-x 2 root root"), null);
  assert.equal(pageState("url: https://a.com/ 是个网址"), null);
  assert.equal(pageState(undefined), null);
  const trimmed = trimPage(page("https://a.com/", ["text: 你好"]), new Set());
  assert.equal(pageState(trimmed), "trimmed");
  assert.equal(pageState(stubPage(trimmed)), "stub");
});

test("a page that changed keeps what the later page does not have, without the refs", () => {
  const before = `profile: 默认\n${page("https://shop.com/cart", [
    "heading1 购物车",
    "text: 共 3 件商品",
    'link "首页" [@e1] → /',
    'link "蓝色水杯" [@e2] → /item/88',
    'textbox "优惠码" [@e3] value="SAVE10"',
    'select "配送方式" [@e4] value="标准" options: std=标准 | fast=加急',
    'button "去结算" [@e5]',
    "…（页面太长：屏幕外还有 4 项没列出，滚动后再 observe，或用 maxChars 调大）",
  ])}`;
  const after = page("https://shop.com/checkout", ["heading1 结算", "text: 共 3 件商品", 'link "首页" [@e9] → /', 'button "提交订单" [@e10]']);
  const out = trimPage(before, pageLines(after));
  assert.deepEqual(out.split("\n").slice(0, 7), ["profile: 默认", "url: https://shop.com/cart", "title: 订单后台", "scroll: 0/900px", "", "heading1 购物车", 'link "蓝色水杯" → /item/88']);
  assert.match(out.split("\n").at(-1), /^（页面后来变了：.*相同的 2 行、3 个按钮和输入框已省略/);
  assert.doesNotMatch(out, /@e\d/);
  assert.doesNotMatch(out, /优惠码|去结算|屏幕外/);
});

test("a page answered about long ago keeps its address, its title and how it began", () => {
  const out = stubPage(`1. click：已点击 @e3。\n\n${page("https://news.com/a/1", ["heading1 今日要闻", ...filler("要闻", 20), ...controls(5)], "要闻")}`);
  const lines = out.split("\n");
  assert.deepEqual(lines.slice(0, 4), ["1. click：已点击 @e3。", "", "url: https://news.com/a/1", "title: 要闻"]);
  assert.ok(lines[4].startsWith(`${STUBBED}；开头是：今日要闻 要闻第 1 段`));
  assert.ok(lines[4].endsWith("…。要用就重新打开这个网址）"));
  assert.equal(lines.length, 5);
  assert.ok(out.length < 400);
});

// One step's nodes: the call is small, the page is what counts.
const node = (kind, text, sent = true) => ({ kind, text, chars: text.length, sent });
const call = (sent = true) => node("other", '{"action":"click"}', sent);

test("filling a form step by step: the page before is trimmed as the next one arrives", () => {
  const form = step => page("https://crm.com/new", [...filler("说明", 30), ...controls(40), `textbox "第 ${step} 项" [@e99] value="${step}"`]);
  const nodes = [node("other", "帮我把表单填了"), call(), node("page", form(1)), call(false), node("page", form(2), false)];
  const changes = plan(nodes);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].index, 2);
  assert.equal(pageState(changes[0].text), "trimmed");
  // All but the address and the note was on the next page too.
  assert.ok(changes[0].text.length < 300, String(changes[0].text.length));
  assert.equal(changes[0].saved, nodes[2].chars - changes[0].text.length);

  // Trimmed once, it is left alone while the turn goes on.
  nodes[2] = node("page", changes[0].text);
  nodes[4].sent = true;
  nodes.push(call(false), node("page", form(3), false));
  assert.deepEqual(plan(nodes).map(change => change.index), [4]);
});

test("reading one article after another in a turn: nothing is taken while the cache is warm", () => {
  const nodes = [node("other", "比较这三篇"), call(), node("page", page("https://a.com/1", filler("甲", 60))), call(), node("page", page("https://a.com/2", filler("乙", 60))), call(false), node("page", page("https://a.com/3", filler("丙", 60)), false)];
  assert.deepEqual(plan(nodes), []);
  // With the cache gone the shared lines may go, but here there are none worth it.
  assert.deepEqual(plan(nodes, { cold: true }), []);
});

test("once the assistant has answered, the pages before the last one become stubs", () => {
  const nodes = [
    node("other", "查一下这三家的报价"), call(), node("page", page("https://a.com/1", filler("甲", 60))), call(), node("page", page("https://a.com/2", filler("乙", 60))), call(), node("page", page("https://a.com/3", filler("丙", 60))),
    node("reply", "三家的报价分别是……"),
    node("other", "好，再帮我看看售后政策", false),
  ];
  const changes = plan(nodes);
  assert.deepEqual(changes.map(change => change.index), [2, 4]);
  assert.ok(changes.every(change => pageState(change.text) === "stub"));
  // The last page read stays whole: the tab may still be on it.
  assert.ok(!changes.some(change => change.index === 6));
});

test("a page far back is not rewritten for what it would cost to read everything after it again", () => {
  const old = page("https://a.com/old", filler("旧", 40));
  const nodes = [node("other", "看一下这个页面"), call(), node("page", old), node("reply", "看过了"), node("other", "x".repeat(60_000)), node("reply", "y".repeat(30_000)), call(), node("page", page("https://a.com/new", filler("新", 40)), false)];
  assert.deepEqual(plan(nodes), []);
  assert.deepEqual(plan(nodes, { cold: true }).map(change => change.index), [2]);
  // A later page that pays is still done, though the earlier one is not.
  nodes.push(node("reply", "好了", false), call(false), node("page", page("https://a.com/last", filler("末", 40)), false));
  nodes[7].sent = true;
  assert.deepEqual(plan(nodes).map(change => change.index), [7]);
});

// A Session as lib/stale-pages.js uses it: a log, the nodes on the surface, and appends
// that replace a node.
function fakeSession() {
  const log = [];
  const surface = { nodes: [] };
  let clock = 1_000;
  const add = (type, data, shown = true) => {
    log.push({ type, data, time: clock });
    if (shown) surface.nodes.push(log.length - 1);
    return log.length - 1;
  };
  let calls = 0;
  const session = {
    id: "s1",
    surface,
    log,
    eventAt: seq => log[seq],
    deriveEventMessage: event => event.data.message ?? { role: "user", content: event.data.content },
    append(type, data, options) {
      const seq = add(type, data, false);
      const op = options?.surfaceOp;
      if (op?.op === "replace") surface.nodes.splice(surface.nodes.indexOf(op.startSeq), 1, seq);
      return { seq };
    },
    user: text => add("user/message", { content: [{ type: "text", text }] }),
    reply: text => add("assistant/message", { message: { role: "assistant", content: [{ type: "text", text }] } }),
    tool(name, text, { isError = false } = {}) {
      const id = `call-${++calls}`;
      add("assistant/message", { message: { role: "assistant", content: [{ type: "tool-call", id, name, arguments: "{}" }] } });
      return add("tool/result", { callId: id, message: { role: "tool", source: { kind: "tool", callId: id }, toolCallId: id, content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) } });
    },
    tick: (ms) => { clock += ms; },
    now: () => clock,
    texts: () => surface.nodes.map(seq => log[seq]).filter(event => event.type === "tool/result").map(event => event.data.message.content[0].text),
  };
  return session;
}

function setup() {
  const listeners = [];
  const session = fakeSession();
  const ctx = { on: (name, listener) => listeners.push([name, listener]), get: name => (name === "tokenMeter" ? { estimateMessage: message => Math.ceil(message.content[0].text.length / 2) } : undefined), logger: { warn: message => assert.fail(message), info() {} } };
  const { prune } = install(ctx, { now: session.now });
  return { session, prune, listeners, ctx };
}

test("in a Session the earlier page is replaced on the surface, priced, and only once", () => {
  const { session, prune } = setup();
  const form = step => page("https://crm.com/new", [...filler("说明", 30), ...controls(40), `textbox "第 ${step} 项" [@e99] value="${step}"`]);
  session.user("帮我把表单填了");
  const first = session.tool("browser_tab_open", form(1));
  assert.deepEqual(prune(session), []);
  session.tool("browser_tab_act", "已输入（虚拟键鼠）");
  session.tool("browser_tab_observe", form(2));
  const done = prune(session);
  assert.deepEqual(done.map(item => item.seq), [first]);

  const [shadow, replacement] = session.log.slice(-2);
  assert.equal(shadow.type, "compaction/prune");
  assert.deepEqual(shadow.data.shadowedSeqs, [first]);
  assert.equal(shadow.data.shadowedTokenCount, Math.ceil(form(1).length / 2));
  assert.equal(replacement.type, "tool/result");
  assert.equal(replacement.data.callId, session.log[first].data.callId);
  assert.equal(replacement.data.message.toolCallId, session.log[first].data.message.toolCallId);
  assert.ok(Object.isFrozen(replacement.data.message.content[0]));
  // The original event is still in the log, as it was.
  assert.equal(session.log[first].data.message.content[0].text, form(1));

  const [was, now] = session.texts().filter(text => pageState(text) !== null);
  assert.ok(was.includes(TRIMMED));
  assert.equal(now, form(2));
  assert.deepEqual(prune(session), []);
});

test("only the browser's own page results count, and a failed one is left alone", () => {
  const { session, prune } = setup();
  const text = page("https://a.com/", [...filler("甲", 30), ...controls(40)]);
  session.user("看看");
  session.tool("read", text);
  session.tool("browser_tab_open", text, { isError: true });
  session.tool("browser_tab_extract", text);
  session.tool("browser_tab_observe", text);
  session.reply("看完了");
  session.user("继续");
  assert.deepEqual(prune(session), []);
  // With a second page read by the browser, the first of the browser's is the only one that goes.
  session.tool("browser_tab_observe", text);
  session.tick(COLD_MS + 1);
  assert.equal(prune(session).length, 1);
  assert.equal(session.texts().filter(item => item.includes(STUBBED)).length, 1);
  assert.equal(session.texts().filter(item => item === text).length, 4);
});

test("after a long pause everything due is done, however far back", () => {
  const { session, prune } = setup();
  session.user("看一下这个页面");
  session.tool("browser_tab_open", page("https://a.com/old", filler("旧", 40)));
  session.reply("看过了");
  session.user("x".repeat(60_000));
  session.reply("y".repeat(30_000));
  session.tool("browser_tab_open", page("https://a.com/new", filler("新", 40)));
  assert.deepEqual(prune(session), []);
  session.tick(COLD_MS + 1);
  assert.equal(prune(session).length, 1);
  assert.ok(session.texts()[0].includes(STUBBED));
});

test("the plugin looks at every step, and a Session it cannot read stops nothing", async () => {
  const { session, listeners, ctx } = setup();
  assert.deepEqual(listeners.map(([name]) => name), ["agent/pre-step"]);
  const next = { kind: "continue" };
  assert.equal(await listeners[0][1]({ agent: { session } }, () => next), next);
  ctx.logger.warn = () => {};
  assert.equal(await listeners[0][1]({ agent: { session: { id: "broken", surface: { nodes: [0] }, eventAt() { throw new Error("gone"); } } } }, () => next), next);
  assert.equal(await listeners[0][1]({ agent: {} }, () => next), next);
});
