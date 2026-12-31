import test from "node:test";
import assert from "node:assert/strict";
import { createDesktopTool } from "../../internal/app/plugins/dsh-qiao-desktop/index.js";
import { choiceSet, pickChoice, stalledShell } from "../../internal/app/plugins/dsh-qiao-desktop/lib/choices.js";
import { parseTree } from "../../internal/app/plugins/dsh-qiao-desktop/lib/tree.js";

const goal = "按规则连续选择同组项目，直到完成";
const decision = (intent = "compute", rule = "same2") => async () => ({ answers: {
  intent: { choice: intent, confidence: 0.99 }, rule: { choice: rule, confidence: 0.96 },
} });
function tree(items) {
  return ['- AXWindow "列表"', '  - AXGroup "项目列表"', ...items.map(({ id, label, available, selected }) =>
    '    - [' + id + '] AXCheckBox subrole="AXToggle" ' + JSON.stringify(label + (available ? "，可点" : "，被挡住")) + ' value="' + (selected ? "1" : "0") + '"')].join("\n");
}
const example = () => Array.from({ length: 8 }, (_, i) => ({ id: String(100 + i), label: "item " + (i % 4), available: i % 4 < 2 }));

function harness(items, decide = decision(), options = {}) {
  let number = 0, turn = 1;
  const hits = [], states = new WeakMap(), agent = { session: { id: "test" } };
  const win = { windowId: "w1", title: "列表", isOnScreen: true, bounds: { x: 0, y: 0, width: 600, height: 600 } };
  const driver = { call: async (method, params) => {
    if (method === "getApp") return { appHandle: "app", name: "测试", running: true };
    if (method === "listWindows") return [win];
    if (method === "getState") return { appHandle: "app", windowId: "w1", focusedWindowId: "w1", snapshotId: "s" + (++number),
      windows: [win], tree: tree(items) };
    if (method === "show" || method === "activate") return { dispatched: true, windowId: "w1" };
    if (["click", "invoke"].includes(method)) {
      const item = items.find(i => i.id === params.elementId);
      assert.ok(item?.available && !item.selected);
      hits.push(item);
      if (!options.frozen) {
        item.selected = true;
        if (hits.length === 1) items.forEach((i, index) => { i.id = String(500 + index); });
        if (hits.length === 2) items.splice(0);
      }
      return { dispatched: true };
    }
    throw new Error(method);
  } };
  const tool = createDesktopTool({ states, decide, askedFor: () => goal, turnFor: () => turn, driverFor: () => driver });
  const call = args => tool.execute({ app: "测试", ...args }, { agent });
  return { hits, win, trace: () => states.get(agent).selection, nextTurn: () => ++turn,
    observe: () => call({ op: "observe" }), perform: () => call({ op: "task", policy: "selection", goal, seconds: 10 }) };
}

test("repeated choices retain the full sibling group, selected flags and optional geometry without exporting labels", () => {
  const items = Array.from({ length: 144 }, (_, i) => ({ id: String(i + 1), label: "private" + i % 30, available: i < 35 }));
  const parsed = parseTree(tree(items));
  parsed.rows[2].bounds = [10, 20, 30, 40];
  parsed.rows[2].flags.add("disabled");
  const result = choiceSet(parsed);
  assert.equal(result.items.length, 144);
  assert.equal(result.items.filter(i => i.available).length, 34);
  assert.deepEqual(result.items[0].box, [10, 20, 30, 40]);
  assert.doesNotMatch(JSON.stringify(result.items), /private/);
  assert.equal(choiceSet({ ...parsed, cut: true }), null);
  assert.equal(choiceSet(parseTree(tree(example()).replaceAll("，可点", ""))), null);
  assert.equal(choiceSet(parseTree(tree(example()) + "\n" + tree(example()))), null);
  assert.equal(pickChoice(result.items, 3), null);
});

test("observe generates a scoped plan but never acts, task rechecks the selected item after renumbering", async () => {
  const h = harness(example());
  const observation = await h.observe();
  assert.match(observation.text, /policy:"selection"/);
  assert.equal(h.hits.length, 0);
  const out = await h.perform();
  assert.equal(h.hits.length, 2, out.text);
  assert.equal(h.hits[0].label, h.hits[1].label);
  assert.notEqual(h.hits[0], h.hits[1]);
  assert.equal(out.ok, false, "a missing group does not prove success");
});

test("no-progress checks ignore changing ids, stop duplicate inputs and redirect session mining", async () => {
  const items = example(), h = harness(items, decision(), { frozen: true });
  await h.observe();
  await h.observe();
  items.forEach(i => { i.id = String(+i.id + 100); });
  assert.match((await h.observe()).text, /连续查询没有进展/);
  assert.match(stalledShell(h.trace(), 1, { command: "cat session.v4.jsonl.zstd" }), /最新控件/);
  assert.equal(stalledShell(h.trace(), 2, { command: "cat session.v4.jsonl.zstd" }), null);
  assert.equal(stalledShell(h.trace(), 1, { command: "node trial.js" }), null);
  const out = await h.perform();
  assert.equal(h.hits.length, 1, out.text);
  assert.doesNotMatch((await h.observe()).text, /policy:"selection"/);
  assert.equal((await h.perform()).ok, false);
  assert.equal(h.hits.length, 1);
});

test("read-only or uncertain requests never get a runnable rule, changed window and turn invalidate it", async () => {
  for (const model of [decision("other"), decision("compute", "other"), async () => null]) {
    const h = harness(example(), model);
    assert.doesNotMatch((await h.observe()).text, /policy:"selection"/);
    assert.equal((await h.perform()).ok, false);
    assert.equal(h.hits.length, 0);
  }
  for (const change of [h => h.nextTurn(), h => { h.win.title = "另一个窗口"; }]) {
    const h = harness(example());
    await h.observe();
    change(h);
    assert.equal((await h.perform()).ok, false);
    assert.equal(h.hits.length, 0);
  }
});

if (process.env.QIAO_CHOICES_REPLAY) test("local filtered session replay with a controlled decision response", async () => {
  const items = JSON.parse(process.env.QIAO_CHOICES_REPLAY);
  const h = harness(items);
  const observed = await h.observe();
  assert.match(observed.text, /同组 144 项，明确可用 35 项/);
  assert.equal(h.hits.length, 0);
  const out = await h.perform();
  assert.equal(h.hits.length, 2, out.text.slice(0, 200));
  assert.ok(h.hits.every(i => i.available && i.label === h.hits[0].label));
  assert.notEqual(h.hits[0], h.hits[1]);
});
