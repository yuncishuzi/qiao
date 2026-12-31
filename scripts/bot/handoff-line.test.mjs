// One piece of work handed on is one bubble in the lead's own chat (user 12-16: interact like Claude; design D).
// The host marks the words of a hand-off turn (qiao-bot qiao/handoff-note.js); the page puts them, the step's line
// and the result into one bubble that grows.
//
//   node --test scripts/bot/handoff-line.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");
function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => name === "react" ? { createElement: () => null, useRef: () => ({ current: null }), useSyncExternalStore: (_, read) => read() } : {}); } } };
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  return exported;
}
const { chatRows, privateRowLines, notifyBody } = loadClient().__test;

const board = [{
  id: "t1", kind: "request", origin: { botId: "lead" }, at: 1000,
  steps: [
    { id: "lead", kind: "lead", botId: "lead", at: 1000, state: "done" },
    { id: "w1", kind: "work", botId: "m1", name: "映川", duty: "写三亚行程方案", part: "映川，请你写一份……", state: "working", at: 2000, startedAt: 2000 },
  ],
}, {
  id: "t2", kind: "request", origin: { botId: "other" }, at: 1000,
  steps: [{ id: "w9", kind: "work", botId: "m1", name: "映川", state: "working", at: 2000 }],
}];

test("privateRowLines: a line per step this Bot handed on from its own chat, nothing of other Bots' tasks", () => {
  const lines = privateRowLines(board, "lead");
  assert.equal(lines.length, 1);
  assert.deepEqual([lines[0].kind, lines[0].botId, lines[0].state, lines[0].duty, lines[0].part, lines[0].time], ["rowline", "m1", "working", "写三亚行程方案", undefined, 2000]);
  // Done again after a stop (the host sent it once more): only the latest line of that part.
  const again = [{ ...board[0], steps: [board[0].steps[0], { ...board[0].steps[1], row: "failed", endedAt: 2500 }, { ...board[0].steps[1], id: "w2", at: 3000, startedAt: 3000, state: "done", endedAt: 9000 }] }];
  assert.deepEqual(privateRowLines(again, "lead").map((line) => [line.row, line.state]), [["w2", "done"]]);
  assert.deepEqual(privateRowLines(board, "m1"), []);
  assert.equal(privateRowLines([{ ...board[0], steps: [{ ...board[0].steps[1], state: "done", endedAt: 9000 }] }], "lead")[0].state, "done");
});

const items = [
  { kind: "user", text: "王女士想去三亚玩，帮我出一份行程方案。", time: 1000, turn: 1 },
  { kind: "bot", text: "我已经把三亚行程方案交给映川去做，做好后告诉你。", time: 3000, turn: 1, handoff: true },
  { kind: "event", role: "reply", botId: "m1", name: "映川", time: 89000, turn: 2 },
  { kind: "bot", text: "方案做好了，在「方案」文件夹里。", time: 90000, turn: 2 },
];

test("chatRows: hand-off words, the step's line and the result grow one bubble; before the result it is no reply; groups are left alone", () => {
  const lines = privateRowLines(board, "lead");
  // Still working: one row, not a reply.
  const working = chatRows(items.slice(0, 2), [], { fold: true, extras: lines });
  const grow = working.filter((row) => row.type === "handoff");
  assert.equal(grow.length, 1);
  assert.equal(grow[0].lines.length, 1);
  assert.match(grow[0].lead[0].text, /交给映川/);
  assert.ok(!working.some((row) => row.type === "rowline" || row.type === "message" && row.side === "bot"));
  // Done: the same key, now a message with the result, the words and the line on top; nothing else for the bot.
  for (const extras of [lines, []]) {
    const rows = chatRows(items, [], { fold: true, extras });
    const bot = rows.filter((row) => row.type !== "time" && row.side === "bot" || row.type === "handoff" || row.type === "rowline");
    assert.equal(bot.length, 1);
    assert.equal(bot[0].type, "message");
    if (extras.length > 0) assert.equal(bot[0].key, grow[0].key);
    assert.match(bot[0].item.text, /方案做好了/);
    assert.match(bot[0].lead[0].text, /交给映川/);
    assert.equal(bot[0].lines.length, extras.length);
  }
  // The hand-off tool comes before the words: the line alone is already the bubble, and the words join it in place;
  // 「发消息给 映川」 and 「映川 回复了」 are what the line says, so they do not show beside it.
  const early = chatRows([items[0], { kind: "action", action: "message", name: "映川", botId: "m1", text: "写三亚行程", time: 1500 }], [], { fold: true, extras: lines });
  const alone = early.filter((row) => row.side === "bot" || row.type === "handoff" || row.type === "rowline" || row.type === "action");
  assert.deepEqual(alone.map((row) => row.type), ["handoff"]);
  assert.equal(alone[0].lead.length, 0);
  const joined = chatRows([...items.slice(0, 2), { kind: "event", role: "reply", botId: "m1", name: "映川", time: 80000 }], [], { fold: true, extras: lines });
  const grown = joined.filter((row) => row.type !== "time" && row.type !== "message" || row.side === "bot");
  assert.deepEqual(grown.map((row) => row.type), ["handoff"]);
  assert.equal(grown[0].key, alone[0].key);
  assert.equal(grown[0].lead.length, 1);
  // A new request starts a new bubble: the next hand-off does not reach back over the user's message.
  const next = chatRows([...items, { kind: "user", text: "再做一份", time: 100000, turn: 3 }, { kind: "bot", text: "又交给映川了", time: 101000, turn: 3, handoff: true }], [], { fold: true, extras: lines });
  assert.equal(next.filter((row) => row.type === "handoff").length, 1);
  assert.equal(next.filter((row) => row.type === "message" && row.side === "bot").length, 1);
  // A message before the work is back (a scheduled task's report, the answer to a question asked meanwhile) is not its
  // result: its own bubble (review 12-16). The result then stays a bubble of its own after it too: grown into the hand-off
  // bubble it would show before that message, out of order (user 12-16).
  const unrelated = { kind: "bot", text: "今天的日报：昨天新增 3 个客户。", time: 50000, turn: 2 };
  const mixed = chatRows([...items.slice(0, 2), unrelated, { ...items[2], turn: 3 }, { ...items[3], turn: 3 }], [], { fold: true, extras: lines });
  const shown = mixed.filter((row) => row.type === "message" && row.side === "bot" || row.type === "handoff");
  assert.deepEqual(shown.map((row) => row.type === "handoff" ? "handoff" : /日报/.test(row.item.text) ? "日报" : /方案做好了/.test(row.item.text) ? "result" : "?"), ["handoff", "日报", "result"]);
  assert.ok(!Array.isArray(shown[2].lead));
  // 极简模式藏了「映川 回复了」：交回之后的那条回复照样收进气泡（复审 12-16）。
  const brief = chatRows(items, [], { fold: true, extras: lines, brief: {} });
  const briefBot = brief.filter((row) => row.type === "message" && row.side === "bot" || row.type === "handoff");
  assert.equal(briefBot.length, 1);
  assert.match(briefBot[0].item.text, /方案做好了/);
  assert.ok(Array.isArray(briefBot[0].lead));
  // 极简模式下接着又派了一次：上一件的「回复了」不让中间插进来的无关消息当成这一件的结果。
  const chain = chatRows([...items.slice(0, 3), { kind: "bot", text: "接着交给映川排版。", time: 89500, turn: 2, handoff: true }, { kind: "bot", text: "今天的日报：昨天新增 3 个客户。", time: 89600, turn: 3 }, { kind: "event", role: "reply", botId: "m1", name: "映川", time: 95000, turn: 4 }, { kind: "bot", text: "排版好了。", time: 96000, turn: 4 }], [], { fold: true, extras: [], brief: {} });
  const grownText = chain.filter((row) => Array.isArray(row.lead)).map((row) => row.item.text);
  assert.ok(!grownText.some((text) => /日报/.test(text)), JSON.stringify(grownText));
  assert.ok(chain.some((row) => row.type === "message" && !Array.isArray(row.lead) && /日报/.test(row.item.text)));
  const group = chatRows(items, [], { fold: false });
  assert.ok(group.some((row) => row.type === "message" && /交给映川/.test(row.item?.text ?? "")));
});

test("notifyBody: the hand-off words notify nobody", () => {
  assert.equal(notifyBody(items[1], {}), null);
  assert.ok(notifyBody(items[3], {}));
});

test("chatRows + notifyBody: a Bot's answer to another Bot folds into one row, no unread line, no notice (user 12-16)", () => {
  const answer = [
    { kind: "user", text: "你好", time: 1000, turn: 1 },
    { kind: "answerTo", text: "第一段", to: "小巧", time: 5000, turn: 2 },
    { kind: "answerTo", text: "第二段", to: "小巧", time: 5001, turn: 2 },
  ];
  const rows = chatRows(answer, [], { fold: true, unreadAfter: 0 }).filter((row) => row.type !== "time");
  assert.deepEqual(rows.map((row) => row.type).slice(1), ["answerTo"]);
  assert.equal(rows.at(-1).to, "小巧");
  assert.equal(rows.at(-1).items.length, 2);
  assert.equal(notifyBody(answer[1], {}), null);
});
