// 模拟器的冒烟测试：造的局面每种是 3 的倍数、同一个种子造出同一局，局面格式和宿主一样，一局能跑完。
import test from "node:test";
import assert from "node:assert/strict";
import { generate, Game, play, LEVELS } from "./sim.mjs";

test("slot bench: boards are reproducible, every type comes in threes, views look like the host's, a game runs to the end", () => {
  for (const level of Object.keys(LEVELS)) {
    const a = generate(level, 7);
    assert.deepEqual(a, generate(level, 7));
    const count = new Map();
    for (const t of a) count.set(t.type, (count.get(t.type) ?? 0) + 1);
    for (const n of count.values()) assert.equal(n % 3, 0);
  }
  const g = new Game(generate("easy", 3), { seed: 3, noise: 0 });
  const b = g.view();
  assert.ok(b.tiles.some((x) => x.top) && b.tiles.some((x) => !x.top));
  for (const x of b.tiles) {
    assert.match(x.id, /^t\d+$/);
    assert.equal(x.box.length, 4);
    assert.ok(Array.isArray(x.under) && Number.isInteger(x.z));
    if (x.top) assert.ok(typeof x.type === "string");
  }
  // 被压着的不能点；完全看不到的不给。
  const hidden = b.tiles.find((x) => !x.top);
  assert.equal(g.click(hidden.id), "bad");
  assert.ok(b.tiles.length < g.left());
  // 傻办法（总点第一块露着的）也能一步步走到头：赢或者槽满。
  const r = play((board) => `click #${board.tiles.find((x) => x.top).id}`, "easy", 5);
  assert.ok(r.win || r.why === "槽满", JSON.stringify(r));
  assert.ok(r.steps > 0);
});

test("slot bench: waiting refreshes the view and accuracy mode runs at most three clicks", () => {
  const result = play((board) => {
    assert.equal(board.accuracyFirst, true);
    if (board.round === 1) return "wait 0.3s";
    if (board.round === 2) return [...board.tiles.filter((t) => t.top).slice(0, 3).map((t) => `click #${t.id}`), "click #invalid"].join("\n");
    return "fail end";
  }, "easy", 7, { accuracyFirst: true });
  assert.equal(result.views, 3);
  assert.equal(result.steps, 3);
  assert.equal(result.why, "fail end");
});
