// Tests for dsh-qiao-desktop's lib/stale-shots.js: a screenshot in an earlier desktop result is
// dropped once a newer one came, or once the assistant has answered after it (12-21: every
// screenshot left in the conversation slowed each later step by seconds).
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop");
const { SHOT_GONE, TREE_GONE, TREE_MIN, brief, dropShots, install, plan } = await import(join(PLUGIN, "lib/stale-shots.js"));

const IMAGE = { type: "image", attachment: { attachmentId: "sha256:x", mediaType: "image/webp", width: 3161, height: 1326, bytes: 6624 } };

test("plan: the newest screenshot stays while its turn goes on; older ones and ones answered after go", () => {
  const n = (kind) => ({ kind });
  assert.deepEqual(plan([n("other"), n("shot"), n("other")]), []);
  assert.deepEqual(plan([n("other"), n("shot"), n("other"), n("shot")]), [1]);
  assert.deepEqual(plan([n("shot"), n("reply"), n("other")]), [0]);
  assert.deepEqual(plan([n("shot"), n("reply"), n("shot")]), [0]);
  assert.deepEqual(plan([n("other"), n("reply")]), []);
});

test("dropShots: images become one line, the text stays", () => {
  assert.deepEqual(dropShots([{ type: "text", text: "窗口：「微信」" }, IMAGE, IMAGE]), [{ type: "text", text: "窗口：「微信」" }, { type: "text", text: SHOT_GONE }]);
});

function fakeSession() {
  const log = [];
  const surface = { nodes: [] };
  const add = (type, data, shown = true) => {
    log.push({ type, data, time: 1 });
    if (shown) surface.nodes.push(log.length - 1);
    return log.length - 1;
  };
  let calls = 0;
  return {
    id: "s1",
    surface,
    log,
    eventAt: (seq) => log[seq],
    deriveEventMessage: (event) => event.data.message ?? { role: "user", content: event.data.content },
    append(type, data, options) {
      const seq = add(type, data, false);
      const op = options?.surfaceOp;
      if (op?.op === "replace") surface.nodes.splice(surface.nodes.indexOf(op.startSeq), 1, seq);
      return { seq };
    },
    user: (text) => add("user/message", { content: [{ type: "text", text }] }),
    reply: (text) => add("assistant/message", { message: { role: "assistant", content: [{ type: "text", text }] } }),
    tool(name, text, { shot = false } = {}) {
      const id = `call-${++calls}`;
      add("assistant/message", { message: { role: "assistant", content: [{ type: "tool-call", id, name, arguments: "{}" }] } });
      return add("tool/result", { callId: id, message: { role: "tool", toolCallId: id, content: [{ type: "text", text }, ...(shot ? [IMAGE] : [])] } });
    },
    shown: () => surface.nodes.map((seq) => log[seq]).filter((e) => e.type === "tool/result").map((e) => e.data.message.content.map((c) => c.type).join("+")),
  };
}

test("in a Session: an older desktop screenshot is replaced on the surface once, other tools' images are left", () => {
  const session = fakeSession();
  const listeners = [];
  const ctx = { on: (name, fn) => listeners.push([name, fn]), get: (name) => (name === "tokenMeter" ? { estimateMessage: () => 1000 } : undefined), logger: { warn: (m) => assert.fail(m), info() {} } };
  const { prune } = install(ctx);
  assert.equal(listeners[0][0], "agent/pre-step");
  session.user("把微信拖到左边来");
  const first = session.tool("desktop", "窗口：「微信」", { shot: true });
  session.tool("read_image", "图", { shot: true });
  assert.deepEqual(prune(session), []);
  session.tool("desktop", "✓ window 铺满");
  assert.deepEqual(prune(session), [], "the newest screenshot stays while the turn goes on");
  session.tool("desktop", "窗口：「微信」", { shot: true });
  assert.deepEqual(prune(session), [first]);
  assert.deepEqual(session.shown(), ["text+text", "text+image", "text", "text+image"]);
  assert.equal(session.log[first].data.message.content[1].type, "image", "the original event stays in the log");
  assert.deepEqual(prune(session), []);
  // The turn is answered: the last screenshot goes too before the next step.
  session.reply("微信放到左边了");
  session.user("最小化微信");
  assert.equal(prune(session).length, 1);
  assert.deepEqual(session.shown(), ["text+text", "text+image", "text", "text+text"]);
});

test("plan: a long desktop result goes only once its turn is answered", () => {
  assert.deepEqual(plan([{ kind: "other", long: true }, { kind: "other" }]), []);
  assert.deepEqual(plan([{ kind: "other", long: true }, { kind: "reply" }, { kind: "other" }]), [0]);
  assert.deepEqual(plan([{ kind: "reply" }, { kind: "other", long: true }]), []);
});

const TREE = Array.from({ length: 150 }, (_, i) => `  #${i} 按钮 "第${i}项"`).join("\n");
const briefOf = (text, extra = []) => brief([{ type: "text", text }, ...extra])[0].text;

test("brief: everything before the window description stays, the description goes, a screenshot becomes one line", () => {
  const out = brief([{ type: "text", text: `✓ 点了 #3\n✗ 输入 #5：没找到\n窗口：「备忘录」\n${TREE}` }, IMAGE]);
  assert.deepEqual(out, [{ type: "text", text: `✓ 点了 #3\n✗ 输入 #5：没找到\n${TREE_GONE}` }, { type: "text", text: SHOT_GONE }]);
  assert.equal(briefOf(`窗口：「备忘录」\n${TREE}`), TREE_GONE, "an observe result keeps nothing of the tree");
});

test("brief: task conclusions ✔ / ✘ and the rounds before the window stay", () => {
  const done = briefOf(`✔ 做成了：给张三发了「明天见」。直接回复用户。\n第 1 轮：\n✓ click #12\n✓ fill #30 = 明天见\n窗口：「微信」\n现在的窗口：\n${TREE}`);
  assert.equal(done, `✔ 做成了：给张三发了「明天见」。直接回复用户。\n第 1 轮：\n✓ click #12\n✓ fill #30 = 明天见\n${TREE_GONE}`);
  const failed = briefOf(`✘ 没做成：找不到联系人「张三」。下面是现在的界面。\n窗口：「微信」\n${TREE}`);
  assert.equal(failed, `✘ 没做成：找不到联系人「张三」。下面是现在的界面。\n${TREE_GONE}`);
});

test("brief: 没做： lines stay", () => {
  assert.equal(briefOf(`✓ click #3\n✗ click #7：没找到\n没做：fill #9 = 你好 ｜ key return\n窗口：「飞书」\n${TREE}`), `✓ click #3\n✗ click #7：没找到\n没做：fill #9 = 你好 ｜ key return\n${TREE_GONE}`);
});

test("brief: 全部做完，已核对 stays", () => {
  assert.equal(briefOf(`全部做完，已核对。\n界面变化：\n${TREE}`), `全部做完，已核对。\n${TREE_GONE}`);
});

test("brief: an interruption by the user stays", () => {
  const line = "用户又说了话，先停下了：fill #9 = 明天见 ｜ key return 没做。先看用户新说的话，再定接着做不做";
  assert.equal(briefOf(`✓ click #3\n${line}\n窗口：「微信」\n${TREE}`), `✓ click #3\n${line}\n${TREE_GONE}`);
});

test("brief: ↳ lines under a step stay", () => {
  assert.equal(briefOf(`✓ fill #4 = 1、2、3\n  ↳ 有一行没成：第 3 格没填上\n界面变化较大，现在的窗口：\n${TREE}`), `✓ fill #4 = 1、2、3\n↳ 有一行没成：第 3 格没填上\n${TREE_GONE}`);
});

test("brief: a timeout stop stays", () => {
  assert.equal(briefOf(`⚠ 到了 60 秒还没出现「已发送」，先停下了\n窗口：「微信」\n${TREE}`), `⚠ 到了 60 秒还没出现「已发送」，先停下了\n${TREE_GONE}`);
});

test("brief: what a query read back at the end stays, the view in between goes", () => {
  const text = `全部做完，已核对。\n窗口：「天气」\n${TREE}\n（2.10 秒：读界面 2 次、动作 1 次）\n按「最高 最低」找到的行：\n  #4 文本 "北京 今天 最高 3℃ 最低 -6℃"\n  #9 文本 "明天 最高 5℃"`;
  assert.equal(briefOf(text), `全部做完，已核对。\n按「最高 最低」找到的行：\n#4 文本 "北京 今天 最高 3℃ 最低 -6℃"\n#9 文本 "明天 最高 5℃"\n${TREE_GONE}`);
  assert.equal(briefOf(`✓ click #2\n窗口：「天气」\n${TREE}\n「湿度」在现在的窗口里一行都没找到（界面可能是英文，或者要往下滚）。`), `✓ click #2\n「湿度」在现在的窗口里一行都没找到（界面可能是英文，或者要往下滚）。\n${TREE_GONE}`);
  assert.ok(briefOf(`✔ 做成了\n窗口：「表格」\n${TREE}\n读表格算出的：\nsum 金额 = 1200`).includes("读表格算出的：\nsum 金额 = 1200"));
});

test("brief: a long ✓ line keeps up to 400 characters; what is left is never long enough to be shortened again", () => {
  const answer = `✓ copy #5（读到：${"订单号 A2026122100".repeat(40)}）`;
  const first = briefOf(`${answer}\n${TREE}`).split("\n")[0];
  assert.equal(first.length, 401);
  assert.ok(first.endsWith("…"));
  const worst = brief([{ type: "text", text: `${Array.from({ length: 40 }, () => `✓ ${"字".repeat(500)}`).join("\n")}\n窗口：「x」\n${TREE}\n按「x」找到的行：\n${Array.from({ length: 40 }, () => "字".repeat(500)).join("\n")}` }, IMAGE]);
  const left = worst.map((b) => b.text).join("\n");
  assert.ok(left.length < TREE_MIN, `${left.length} left`);
  assert.ok(left.includes("…"));
});

function quickRun({ quick = true } = {}) {
  const session = fakeSession();
  const ctx = { on() {}, get: (name) => (name === "tokenMeter" ? { estimateMessage: () => 1000 } : undefined), logger: { warn: (m) => assert.fail(m), info() {} } };
  const { prune } = install(ctx, { slimTrees: () => quick });
  return { session, prune };
}
const LONG = `✓ 打开 备忘录\n窗口：「备忘录」\n${TREE}`;

test("in a quick session: answered long desktop results shrink at the next turn's first step, once; other sessions stay", () => {
  const { session, prune } = quickRun();
  session.user("打开备忘录");
  const read = session.tool("desktop", LONG);
  assert.deepEqual(prune(session, { step: 2 }), [], "the turn is still going: its tree stays");
  session.reply("打开了");
  session.user("再新建一条");
  assert.deepEqual(prune(session, { step: 1 }), [read]);
  assert.deepEqual(session.eventAt(session.surface.nodes[2]).data.message.content, [{ type: "text", text: `✓ 打开 备忘录\n${TREE_GONE}` }]);
  assert.deepEqual(prune(session, { step: 1 }), [], "shortened once");
  assert.ok(session.log[read].data.message.content[0].text.length > TREE_MIN, "the original event stays in the log");
  const other = quickRun({ quick: false });
  other.session.user("打开备忘录");
  other.session.tool("desktop", LONG);
  other.session.reply("打开了");
  assert.deepEqual(other.prune(other.session, { step: 1 }), [], "other sessions keep their results");
});

test("in a quick session: after a reply, later steps of the same turn keep the tree just read", () => {
  const { session, prune } = quickRun();
  session.user("给张三发消息");
  session.tool("desktop", `✓ find 张三\n窗口：「微信」\n${TREE}`);
  session.reply("要发什么？"); // the turn goes on: an interruption, a correction or a steer comes in as the next step
  assert.deepEqual(prune(session, { step: 2 }), []);
  assert.deepEqual(prune(session, { step: 3 }), []);
  assert.deepEqual(prune(session), [], "no step given: no tree shortened");
});

test("slimTrees throwing leaves results as they are", () => {
  const session = fakeSession();
  const ctx = { on() {}, get: (name) => (name === "tokenMeter" ? { estimateMessage: () => 1000 } : undefined), logger: { warn() {}, info() {} } };
  const { prune } = install(ctx, { slimTrees: () => { throw new Error("not yet"); } });
  session.user("打开备忘录");
  session.tool("desktop", "x".repeat(TREE_MIN + 1));
  session.reply("好了");
  assert.deepEqual(prune(session, { step: 1 }), []);
});

test("the pre-step listener passes the step on", async () => {
  const listeners = [];
  const ctx = { on: (name, fn) => listeners.push([name, fn]), get: (name) => (name === "tokenMeter" ? { estimateMessage: () => 1000 } : undefined), logger: { warn: (m) => assert.fail(m), info() {} } };
  const logged = [];
  install(ctx, { slimTrees: () => true, log: (s, n) => logged.push(n) });
  const session = fakeSession();
  session.user("打开备忘录");
  session.tool("desktop", LONG);
  session.reply("打开了");
  const [, onPreStep] = listeners.find(([name]) => name === "agent/pre-step");
  await onPreStep({ agent: { session }, turn: 1, step: 2 }, async () => "next");
  assert.deepEqual(logged, []);
  assert.equal(await onPreStep({ agent: { session }, turn: 2, step: 1 }, async () => "next"), "next");
  assert.deepEqual(logged, [1]);
});
