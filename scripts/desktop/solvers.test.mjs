// 解法包（lib/solvers.js）和 scripts/desktop/solver-packs 里的解法。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const PACKS = join(ROOT, "scripts/desktop/solver-packs");
const { checkSolver, fits, createSolverStore, isSolverSpec } = await import(join(PLUGIN, "lib/solvers.js"));
const run = promisify(execFile);

/** 装到一个临时 qiao-desktop 目录（和以后云端下发落地一样）。 */
async function installed(...names) {
  const home = await mkdtemp(join(tmpdir(), "qiao-solvers-"));
  await run(process.execPath, [join(PACKS, "install.mjs"), home, ...names]);
  return home;
}

/** 照宿主的样子跑一步：局面从标准输入给。 */
async function step(home, name, board, arg) {
  const meta = JSON.parse(await readFile(join(home, "solvers", name, "solver.json"), "utf8"));
  const child = execFile(process.execPath, [join(home, "solvers", name, meta.main), ...(arg ? [String(arg)] : [])]);
  let out = "";
  child.stdout.on("data", (c) => { out += c; });
  child.stdin.end(JSON.stringify(board));
  await new Promise((resolve) => child.on("close", resolve));
  return out.trim();
}

const board = (extra) => ({ round: 1, goal: "", window: "", seen: true, grid: null, blocks: null, tiles: null, slot: null, slotCap: null, stuck: [], ...extra });

test("solver.json checks: name, main, runtime, fingerprint and a match are required", () => {
  const ok = { name: "merge", main: "main.mjs", runtime: "node", sha256: "a".repeat(64), match: { grid: { square: true } } };
  assert.ok(checkSolver(ok));
  assert.equal(checkSolver({ ...ok, name: "../x" }), null);
  assert.equal(checkSolver({ ...ok, main: "../main.mjs" }), null);
  assert.equal(checkSolver({ ...ok, runtime: "bash" }), null);
  assert.equal(checkSolver({ ...ok, sha256: "x" }), null);
  assert.equal(checkSolver({ ...ok, match: {} }), null);
  assert.equal(checkSolver({ ...ok, match: { grid: { values: "words" } } }), null);
});

test("fits looks only at the board's shape: square pow2 grid for merge; not a calculator grid or a 4x3", () => {
  const m = { grid: { square: true, minSide: 3, maxSide: 8, values: "pow2" } };
  assert.equal(fits(m, board({ grid: [[null, 2, null, null], [4, null, null, null], [null, null, null, null], [null, null, 8, 2]] })), true);
  assert.equal(fits(m, board({ grid: [[7, 8, 9], [4, 5, 6], [1, 2, 3]] })), false);
  assert.equal(fits(m, board({ grid: [[2, 4, 8], [2, 4, 8], [2, 4, 8], [2, 4, 8]] })), false);
  assert.equal(fits(m, board({ grid: [[null, null, null], [null, null, null], [null, null, null]] })), false);
  assert.equal(fits(m, board({ seen: false, grid: [[2, 4, 8], [2, 4, 8], [2, 4, 8]] })), false);
  assert.equal(fits({ blocks: true }, board({ blocks: [["A", null], [null, "A"]] })), true);
  assert.equal(fits({ blocks: true }, board({ grid: [[2]] })), false);
});

test("store: installed solvers load; a changed program file is not loaded, and a change after loading stops its use", async () => {
  const home = await installed("merge");
  try {
    const dir = join(home, "solvers");
    const store = createSolverStore({ dir, fs: fsp, node: "/usr/bin/node-x" });
    assert.deepEqual((await store.load()).map((e) => e.name), ["merge"]);
    assert.equal(store.matching(board({ grid: [[2, null, null], [null, 4, null], [null, null, null]] })).length, 1);
    assert.equal(isSolverSpec("solver merge 1024"), true);
    assert.equal(isSolverSpec("python3 /tmp/x.py"), false);
    const c = store.commandFor("solver merge 1024");
    assert.equal(c.command, `'/usr/bin/node-x' '${join(dir, "merge", "main.mjs")}' 1024`);
    assert.equal(await c.check(), true);
    assert.equal(store.commandFor("solver merge 1024; rm -rf ~"), null, "only plain args");
    assert.equal(store.commandFor("solver nothere"), null);
    await writeFile(join(dir, "merge", "main.mjs"), "console.log('key up')\n");
    assert.equal(await c.check(), false);
    assert.deepEqual(await store.load(), []);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("merge: moves on a real board, avoids stuck directions, says done at the target, fails on a misread board", async () => {
  const home = await installed("merge");
  try {
    const g = [[2, 2, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, null]];
    assert.match(await step(home, "merge", board({ grid: g })), /^key (left|right|up|down)$/);
    const only = await step(home, "merge", board({ grid: g, stuck: ["left", "right", "up"] }));
    assert.equal(only, "key down");
    assert.equal(await step(home, "merge", board({ grid: [[1024, 2, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, null]] }), 1024), "done");
    assert.match(await step(home, "merge", board({ grid: [[2, 4, 8], [2, 4, 8], [2, 4, 8], [2, 4, 8]] })), /^fail /);
    // 读不懂的数：多半截在动画半路，先等一下再看（命令行每次新起，都是第一次）。
    assert.equal(await step(home, "merge", board({ grid: [[6, 4, null], [null, null, null], [null, null, null]] })), "wait 0.2s");
    assert.match(await step(home, "merge", board({ seen: false })), /^fail /);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("fits oneEmpty: one empty cell and 1..n²−1 each once; a keypad grid with no empty cell is not a sliding puzzle", () => {
  const m = { grid: { square: true, minSide: 3, maxSide: 5, values: "int", oneEmpty: true } };
  assert.equal(fits(m, board({ grid: [[4, 1, 3], [null, 2, 6], [7, 5, 8]] })), true);
  assert.equal(fits(m, board({ grid: [[7, 8, 9], [4, 5, 6], [1, 2, 3]] })), false);
  assert.equal(fits({ grid: { square: true, minSide: 3, maxSide: 5, values: "int" } }, board({ grid: [[7, 8, 9], [4, 5, 6], [1, 2, 3]] })), true, "without oneEmpty a keypad still fits");
  assert.equal(fits(m, board({ grid: [[7, 8, 9], [4, 5, 6], [1, 2, null]] })), false, "9 is out of range");
  assert.equal(fits(m, board({ grid: [[1, 1, 3], [4, 5, 6], [7, 8, null]] })), false, "repeat");
  assert.equal(fits(m, board({ grid: [[1, 2, 3], [4, null, 6], [7, 8, null]] })), false, "two empty cells");
  const ok = { name: "slide", main: "main.mjs", runtime: "node", sha256: "a".repeat(64), match: m };
  assert.equal(checkSolver(ok).match.grid.oneEmpty, true);
  assert.equal(checkSolver({ ...ok, match: { grid: { oneEmpty: "yes" } } }), null);
});

test("installed packs: which ones a board fits (blocks fit both link and match3; a keypad fits none)", async () => {
  const home = await installed("merge", "link", "match3", "slot", "slide");
  try {
    const store = createSolverStore({ dir: join(home, "solvers"), fs: fsp });
    assert.deepEqual((await store.load()).map((e) => e.name).sort(), ["link", "match3", "merge", "slide", "slot"]);
    const names = (b) => store.matching(b).map((e) => e.name).sort();
    assert.deepEqual(names(board({ grid: [[2, null, null], [null, 4, null], [null, null, null]] })), ["merge"]);
    assert.deepEqual(names(board({ grid: [[4, 1, 3], [null, 2, 6], [7, 5, 8]] })), ["slide"]);
    assert.deepEqual(names(board({ grid: [[7, 8, 9], [4, 5, 6], [1, 2, 3]] })), []);
    assert.deepEqual(names(board({ blocks: [["A", "B"], ["B", "A"]] })), ["link", "match3"]);
    assert.deepEqual(names(board({ tiles: [{ id: "t1", type: "A", top: true }], slot: [] })), ["slot"]);
    assert.deepEqual(names(board({ tiles: [{ id: "t1", type: "A", top: true }] })), []);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

/** 两行 click 块 → [[行, 列], [行, 列]]。 */
const twoBlocks = (out) => {
  const lines = out.split("\n");
  assert.equal(lines.length, 2, out);
  return lines.map((l) => {
    const m = /^click 块 (\d+),(\d+)$/.exec(l);
    assert.ok(m, l);
    return [Number(m[1]), Number(m[2])];
  });
};

test("link: clicks two same blocks that connect (also around the outside), done when cleared, fails when none connect", async () => {
  const home = await installed("link");
  try {
    const g = [["A", "B", "A"], [null, "B", null]];
    const [a, b] = twoBlocks(await step(home, "link", board({ blocks: g })));
    assert.equal(g[a[0] - 1][a[1] - 1], g[b[0] - 1][b[1] - 1]);
    assert.notDeepEqual(a, b);
    // A 绕外圈连得上、D 挨着；先消 D 中间一列空出来，C、E 也连得上了（往后看一步）：选 D
    assert.deepEqual(twoBlocks(await step(home, "link", board({ blocks: [["A", "B", "A"], ["C", "D", "E"], ["E", "D", "C"]] }))), [[2, 2], [3, 2]]);
    assert.deepEqual(twoBlocks(await step(home, "link", board({ blocks: [["A", "B", "A"], ["C", "D", "E"], ["E", "F", "C"]] }))), [[1, 1], [1, 3]], "only around the top");
    // 两个「?」不算一样；对角的两对四段线才连得上
    assert.equal(await step(home, "link", board({ blocks: [["A", "B"], ["B", "A"]] })), "fail 没有能连的了");
    assert.match(await step(home, "link", board({ blocks: [["?", "?"]] })), /^fail /);
    assert.equal(await step(home, "link", board({ blocks: [[null, null], [null, null]] })), "done");
    // 宿主没给 blocks（剩的块太少时读不出来）：fail，不写 done，也说清楚原因（12-19 复审）
    assert.match(await step(home, "link", board({ blocks: null })), /^fail .*剩的块太少/);
    assert.match(await step(home, "link", board({ blocks: [["A", "A"], ["B"]] })), /^fail /);
    assert.match(await step(home, "link", board({ seen: false, blocks: [["A", "A"]] })), /^fail /);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

/** 三消：换一下以后有没有连成三个的。 */
function swapMakesLine(g, a, b) {
  const x = g.map((row) => row.slice());
  [x[a[0] - 1][a[1] - 1], x[b[0] - 1][b[1] - 1]] = [x[b[0] - 1][b[1] - 1], x[a[0] - 1][a[1] - 1]];
  for (let r = 0; r < x.length; r += 1) for (let c = 0; c < x[0].length; c += 1) {
    if (c + 2 < x[0].length && x[r][c] === x[r][c + 1] && x[r][c] === x[r][c + 2]) return true;
    if (r + 2 < x.length && x[r][c] === x[r + 1][c] && x[r][c] === x[r + 2][c]) return true;
  }
  return false;
}

test("match3: swaps two neighbours into a line, takes the bigger clear, fails when nothing clears", async () => {
  const home = await installed("match3");
  try {
    const g = [["B", "C", "D", "C"], ["C", "D", "C", "D"], ["A", "A", "B", "A"]];
    const [a, b] = twoBlocks(await step(home, "match3", board({ blocks: g })));
    assert.equal(Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]), 1);
    assert.ok(swapMakesLine(g, a, b));
    // 横着换只连成三个；把上面的 A 换下来连成五个：选这个
    const five = [["C", "D", "E", "C", "D"], ["D", "E", "A", "D", "E"], ["A", "A", "B", "A", "A"]];
    assert.deepEqual(twoBlocks(await step(home, "match3", board({ blocks: five }))), [[2, 3], [3, 3]]);
    assert.equal(await step(home, "match3", board({ blocks: [["A", "B", "C"], ["D", "E", "F"], ["G", "H", "I"]] })), "fail 没有能消的了");
    assert.match(await step(home, "match3", board({ blocks: [["?", "?", "?"], [null, null, null], ["A", "B", "C"]] })), /^fail /);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("slot: finishes a pair in the slot first, then a triple on top, done with no tiles, fails on a full slot", async () => {
  const home = await installed("slot");
  try {
    const tiles = [{ id: "t1", type: "A", top: true }, { id: "t2", type: "B", top: true }, { id: "t3", type: "A", top: true }, { id: "t4", type: "C", top: false }];
    assert.equal(await step(home, "slot", board({ tiles, slot: ["C", "B", "B"], slotCap: 7 })), "click #t2");
    assert.match(await step(home, "slot", board({ tiles, slot: ["A"], slotCap: 7 })), /^click #t[13]$/);
    assert.equal(await step(home, "slot", board({ tiles: [{ id: "t9", type: "Z", top: false }, { id: "t8", type: "Y", top: true }], slot: [], slotCap: null })), "click #t8");
    // 槽只剩两格：不往里塞凑不齐的单块……没别的可点也照样给一步
    assert.match(await step(home, "slot", board({ tiles: [{ id: "t1", type: "A", top: true }, { id: "t2", type: "D", top: true }], slot: ["B", "C", "E", "F", "?"], slotCap: 7 })), /^click #t[12]$/);
    // 没有块不等于消完了（12-19 复审）：剩的块太少宿主不给 tiles、块排成了网格，都写 fail 不写 done
    assert.match(await step(home, "slot", board({ tiles: null, slot: [] })), /^fail 没读到块/);
    assert.match(await step(home, "slot", board({ tiles: null, blocks: [["A", "A"], [null, "B"]], slot: [] })), /^fail 块排成了网格/);
    assert.match(await step(home, "slot", board({ tiles, slot: ["B", "C", "D", "E", "F", "G", "?"], slotCap: 7 })), /^fail /);
    // 7 格的槽认成 5 格（12-19 实测）：不信，照 7 格走，不当成满了。
    assert.match(await step(home, "slot", board({ tiles: [{ id: "t1", type: "A", top: true }], slot: ["B", "C", "E", "F", "G"], slotCap: 5 })), /^click #t1$/);
    assert.match(await step(home, "slot", board({ tiles: [{ id: "t1", type: "A", top: false }], slot: [] })), /^fail /);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("slot with under/box/z: plans which tile uncovers what, avoids a tile still covered, falls back when the cover data is missing or broken", async () => {
  const home = await installed("slot");
  try {
    // 槽里 B、B，还剩两格：点 C 露出下面的 B 凑齐三个；先点 D 的话再点 C 槽就满了
    const tiles = [
      { id: "t1", type: "C", top: true, under: ["t3"], z: 1 },
      { id: "t2", type: "D", top: true, under: [], z: 1 },
      { id: "t3", type: "B", top: false, under: [], z: 0 },
    ];
    assert.equal(await step(home, "slot", board({ tiles, slot: ["B", "B", "E", "F", "G"], slotCap: 7 })), "click #t1");
    // t1 标着 top，可是 t2 说压着它（认错了）：点 t2
    const mis = [{ id: "t1", type: "A", top: true, under: [], z: 0 }, { id: "t2", type: "B", top: true, under: ["t1"], z: 1 }];
    assert.equal(await step(home, "slot", board({ tiles: mis, slot: [], slotCap: 7 })), "click #t2");
    // under 漏了，外框重叠、t2 叠得更高：一样看得出 t1 被压着
    const boxes = [{ id: "t1", type: "A", top: true, under: [], z: 0, box: [0, 0, 40, 40] }, { id: "t2", type: "B", top: true, under: [], z: 1, box: [20, 20, 40, 40] }];
    assert.equal(await step(home, "slot", board({ tiles: boxes, slot: [], slotCap: 7 })), "click #t2");
    // 没有 under、box，或者是坏的：退回按种类计数，照样给一步
    assert.match(await step(home, "slot", board({ tiles: [{ id: "t1", type: "A", top: true, under: "t2", box: ["x"], z: "1" }, { id: "t2", type: "A", top: true, under: [null, 5, "nope"] }], slot: ["A"], slotCap: 7 })), /^click #t[12]$/);
    assert.match(await step(home, "slot", board({ tiles: [{ id: "t1", type: "?", top: true, under: ["t2"] }, { id: "t2", type: "A", top: false }], slot: [], slotCap: 7 })), /^click #t1$/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

/** 华容道：照输出的几行点，点的必须在空格旁边。 */
function slideApply(g, out) {
  for (const l of out.split("\n")) {
    const m = /^click 格 (\d+),(\d+)$/.exec(l);
    assert.ok(m, l);
    const r = Number(m[1]) - 1;
    const c = Number(m[2]) - 1;
    const z = g.flat().indexOf(null);
    const zr = Math.floor(z / g.length);
    const zc = z % g.length;
    assert.equal(Math.abs(r - zr) + Math.abs(c - zc), 1, `${l} is not next to the empty cell`);
    g[zr][zc] = g[r][c];
    g[r][c] = null;
  }
}

test("slide: one move from solved, done when solved, fails on an unsolvable or misread grid, solves a 3x3 and a 4x4 step by step", async () => {
  const home = await installed("slide");
  try {
    assert.equal(await step(home, "slide", board({ grid: [[1, 2, 3], [4, 5, 6], [7, null, 8]] })), "click 格 3,3");
    assert.equal(await step(home, "slide", board({ grid: [[1, 2, 3], [4, 5, 6], [7, 8, null]] })), "done");
    assert.equal(await step(home, "slide", board({ grid: [[1, 2, 3], [4, 5, 6], [8, 7, null]] })), "fail 这个排列解不开");
    assert.match(await step(home, "slide", board({ grid: [[7, 8, 9], [4, 5, 6], [1, 2, 3]] })), /^fail /);
    assert.match(await step(home, "slide", board({ grid: [[1, 2, 3], [4, 5, 6], [7, 8, null], [9, 10, 11]] })), /^fail /);
    for (const start of [
      [[8, 6, 7], [2, 5, 4], [3, null, 1]],
      [[5, 1, 2, 4], [9, 6, 3, 8], [13, 15, 10, 11], [14, null, 7, 12]],
    ]) {
      const g = start.map((row) => row.slice());
      let out = "";
      for (let k = 0; k < 60 && out !== "done"; k += 1) {
        out = await step(home, "slide", board({ grid: g }));
        assert.doesNotMatch(out, /^fail/, out);
        if (out !== "done") slideApply(g, out);
      }
      assert.equal(out, "done");
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("draft: code comes out of the reply, obvious misfits are refused, the written file runs on a real board with the kit (top-level return and a reused kit name don't break it)", async () => {
  const { codeOf, draftProblems, draftProgram } = await import(join(PLUGIN, "lib/draft.js"));
  assert.equal(codeOf("好的\n```js\nconst board = readBoard();\nsay('key left');\n```\n"), "const board = readBoard();\nsay('key left');");
  assert.equal(codeOf("没有代码"), null);
  assert.match(draftProblems("import fs from 'node:fs';\nconst board = readBoard(); say('x');"), /import/);
  assert.match(draftProblems("const board = readBoard(); require('fs'); say('x');"), /import/);
  assert.match(draftProblems("const board = readBoard(); process.env.X; say('x');"), /文件|上网|进程/);
  assert.match(draftProblems("say('key left');"), /没读局面/);
  assert.equal(draftProblems("const board = readBoard();\nsay('key left');"), null);
  const root = await mkdtemp(join(tmpdir(), "qiao-draft-"));
  try {
    const code = [
      "// 赢：拼出 goalNumber；每步选空格最多的方向",
      "const board = readBoard();",
      "const DIRS = ['left', 'up'];",
      "const target = goalNumber(board);",
      "if (target && board.grid.flat().some((v) => v >= target)) { say('done'); return; }",
      "let best = null;",
      "for (const d of DIRS) { const r = slide(board.grid, d); if (r.moved && (!best || emptyCells(r.grid).length > best.n)) best = { d, n: emptyCells(r.grid).length }; }",
      "say(best ? 'key ' + best.d : 'fail 走不动了');",
    ].join("\n");
    const planner = { text: async () => `\`\`\`js\n${code}\n\`\`\`` };
    const b = board({ goal: "玩 2048 拼到 1024", until: "1024", grid: [[2, 2, null], [null, null, null], [null, null, 4]] });
    const d = await draftProgram({ planner, goal: b.goal, board: b, fs: fsp, root });
    assert.ok(d.file?.startsWith(await fsp.realpath(root)), JSON.stringify(d));
    assert.match(d.trial, /^'.+' --permission '--allow-fs-read=.+main\.mjs' '.+main\.mjs' < '.+board\.json'$/);
    const out = (await run("/bin/sh", ["-c", d.trial])).stdout.trim();
    assert.match(out, /^key (left|up)$/);
    const won = (await run("/bin/sh", ["-c", `printf '%s' '${JSON.stringify({ ...b, grid: [[1024, null, null], [null, null, null], [null, null, 2]] })}' | ${d.command}`])).stdout.trim();
    assert.ok(d.dir && d.file.startsWith(d.dir));
    assert.equal(won, "done");
    const bad = await draftProgram({ planner: { text: async () => "```js\nimport x from 'node:fs';\n```" }, goal: "x", board: b, fs: fsp, root });
    assert.match(bad.why, /不合用/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resident: one process answers many steps; it can only read its own folder; a step past its limit is cut and the next step starts a new process", async () => {
  const { createResident } = await import(join(PLUGIN, "lib/resident.js"));
  const dir = await mkdtemp(join(tmpdir(), "qiao-resident-"));
  try {
    const file = join(dir, "main.mjs");
    await writeFile(file, [
      "import { readFileSync } from 'node:fs';",
      "let n = 0;",
      "export function step(board, arg) {",
      "  n += 1;",
      "  if (board.peek) { try { readFileSync('/etc/hosts'); return 'fail read'; } catch { return 'key up'; } }",
      "  if (board.hang) { const t = Date.now() + 5000; while (Date.now() < t) {} }",
      "  return `key left ${n} ${arg}`;",
      "}",
    ].join("\n"));
    const r = createResident({ file, arg: "7" });
    const a = await r.run(board({}), undefined, 3000);
    const b = await r.run(board({}), undefined, 3000);
    assert.equal(a.stdout.trim(), "key left 1 7");
    assert.equal(b.stdout.trim(), "key left 2 7", "same process keeps going");
    assert.equal((await r.run(board({ peek: true }), undefined, 3000)).stdout.trim(), "key up", "can't read outside its folder");
    const slow = await r.run(board({ hang: true }), undefined, 300);
    assert.equal(slow.ok, false);
    assert.equal(slow.timedOut, true);
    const again = await r.run(board({}), undefined, 3000);
    assert.equal(again.stdout.trim(), "key left 1 7", "a new process after the cut");
    r.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// 12-19 复审：node 的权限限制管不到网络。Mac 上常驻进程套在 sandbox-exec 里不许联网，读自己目录照旧；别的系统照旧（只核起法）。
test("resident: on a Mac the solver process cannot open network connections but still reads its own folder", { skip: process.platform !== "darwin" }, async () => {
  const { createResident } = await import(join(PLUGIN, "lib/resident.js"));
  const net = await import("node:net");
  const server = net.createServer((s) => s.end()).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const dir = await mkdtemp(join(tmpdir(), "qiao-resident-net-"));
  try {
    await writeFile(join(dir, "data.txt"), "ok");
    const file = join(dir, "main.mjs");
    await writeFile(file, [
      "import { readFileSync } from 'node:fs';",
      "import net from 'node:net';",
      "export function step(board) {",
      "  if (board.read) return 'say ' + readFileSync(new URL('./data.txt', import.meta.url), 'utf8');",
      "  return new Promise((done) => {",
      "    const s = net.connect(board.port, '127.0.0.1');",
      "    s.on('connect', () => { s.destroy(); done('say open'); });",
      "    s.on('error', (e) => done('say blocked ' + e.code));",
      "  });",
      "}",
    ].join("\n"));
    const r = createResident({ file });
    assert.equal((await r.run(board({ read: true }), undefined, 3000)).stdout.trim(), "say ok");
    assert.match((await r.run(board({ port: server.address().port }), undefined, 3000)).stdout.trim(), /^say blocked/);
    r.close();
    // 对照（不套沙箱，按别的系统起）：这个检查本身看得到开着的端口。
    const plain = createResident({ file, sandbox: null, platform: "linux" });
    assert.equal((await plain.run(board({ port: server.address().port }), undefined, 3000)).stdout.trim(), "say open", "the check itself can see an open port");
    plain.close();
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("resident: the sandbox wrapper is used where it exists; a Mac without it does not start; the process gets a minimal environment", async () => {
  const { createResident, sandboxProfile, minimalEnv } = await import(join(PLUGIN, "lib/resident.js"));
  const dir = await mkdtemp(join(tmpdir(), "qiao-resident-spawn-"));
  const saved = process.env.QIAO_TEST_SECRET;
  process.env.QIAO_TEST_SECRET = "x";
  try {
    const file = join(dir, "main.mjs");
    await writeFile(file, "export function step() { return 'wait'; }");
    for (const [platform, sandbox, cmd] of [["darwin", "/usr/bin/sandbox-exec", "/usr/bin/sandbox-exec"], ["win32", undefined, "node-bin"], ["darwin", null, null]]) {
      const seen = [];
      const spawnFn = (c, a, o) => { seen.push([c, a, o]); throw new Error("stop"); };
      const r = createResident({ file, node: "node-bin", spawnFn, platform, ...(sandbox !== undefined ? { sandbox } : {}) });
      const out = await r.run(board({}), undefined, 500).catch(() => null);
      r.close();
      if (cmd === null) {
        // Mac 上没有沙箱：不起（不悄悄放开）。
        assert.equal(seen.length, 0, platform);
        assert.equal(out.ok, false);
        assert.match(out.stderr, /没法安全地跑/);
        continue;
      }
      assert.equal(seen[0][0], cmd, platform);
      if (cmd !== "node-bin") assert.deepEqual(seen[0][1].slice(0, 3), ["-p", sandboxProfile(["node-bin"]), "node-bin"]);
      else assert.equal(seen[0][1][0], "--permission");
      // 不继承宿主的环境变量。
      assert.deepEqual(seen[0][2].env, minimalEnv(platform));
      assert.equal("QIAO_TEST_SECRET" in seen[0][2].env, false);
    }
    // 规则：不许联网、执行别的程序（node 本身除外）、fork、写文件（/dev/null 除外）、找打开应用的服务。
    const rules = sandboxProfile(["/opt/node", "/opt/real \"node\""]);
    for (const rule of ["(deny network*)", "(deny process-exec*)", "(deny process-fork)", "(deny file-write*)", '(allow file-write* (literal "/dev/null"))', '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd"))']) assert.ok(rules.includes(rule), rule);
    assert.ok(rules.includes('(allow process-exec (literal "/opt/node") (literal "/opt/real \\"node\\""))'), rules);
    assert.ok(rules.indexOf("(deny process-exec*)") < rules.indexOf("(allow process-exec"), "the allow comes after the deny");
    assert.deepEqual(Object.keys(minimalEnv("darwin", { HOME: "/x", NODE_OPTIONS: "--inspect", PATH: "/a" })).sort(), ["LANG", "PATH"]);
    assert.deepEqual(minimalEnv("win32", { SystemRoot: "C:\\Windows", APPDATA: "x", TEMP: "t" }), { SystemRoot: "C:\\Windows", TEMP: "t" });
  } finally {
    if (saved === undefined) delete process.env.QIAO_TEST_SECRET; else process.env.QIAO_TEST_SECRET = saved;
    await rm(dir, { recursive: true, force: true });
  }
});

// 12-20 第四轮复审：沙箱这一层自己就挡得住起 /bin/sh、写文件、执行 /usr/bin/open（拿掉 node 自己的权限限制来测），
// 读包自己的目录照常。
test("resident: on a Mac the sandbox alone blocks starting programs and writing files; reading its own folder still works", { skip: process.platform !== "darwin" }, async () => {
  const { createResident } = await import(join(PLUGIN, "lib/resident.js"));
  const { spawn } = await import("node:child_process");
  const dir = await mkdtemp(join(tmpdir(), "qiao-resident-sbx-"));
  const out = join(dir, "written.txt");
  try {
    await writeFile(join(dir, "data.txt"), "ok");
    const file = join(dir, "main.mjs");
    await writeFile(file, [
      "import { readFileSync, writeFileSync } from 'node:fs';",
      "import { spawnSync } from 'node:child_process';",
      "const t = (f) => { try { return 'ran ' + f(); } catch (e) { return 'blocked ' + (e.code ?? e.message); } };",
      "const run = (cmd, args) => () => { const r = spawnSync(cmd, args); if (r.error) throw r.error; return r.status; };",
      "export function step(b) {",
      "  if (b.k === 'read') return 'say ' + t(() => readFileSync(new URL('./data.txt', import.meta.url), 'utf8'));",
      "  if (b.k === 'sh') return 'say ' + t(run('/bin/sh', ['-c', 'true']));",
      // open 只给一个不存在的应用名：万一没挡住也不会真的打开东西。
      "  if (b.k === 'open') return 'say ' + t(run('/usr/bin/open', ['-a', 'qiao-no-such-app-for-test']));",
      "  if (b.k === 'write') return 'say ' + t(() => { writeFileSync(b.path, 'x'); return 'wrote'; });",
      "  return 'wait';",
      "}",
    ].join("\n"));
    // 拿掉 node 自己的权限限制：只剩沙箱这一层。
    const spawnFn = (cmd, args, o) => spawn(cmd, args.filter((a) => a !== "--permission" && !a.startsWith("--allow-fs-read=")), o);
    const r = createResident({ file, spawnFn });
    const step = async (k, extra = {}) => (await r.run(board({ k, ...extra }), undefined, 4000)).stdout.trim();
    assert.equal(await step("read"), "say ran ok");
    assert.match(await step("sh"), /^say blocked EPERM/);
    assert.match(await step("open"), /^say blocked EPERM/);
    assert.match(await step("write", { path: out }), /^say blocked EPERM/);
    r.close();
    await assert.rejects(readFile(out), "nothing was written");
    // 对照（不套沙箱、也没有 node 的限制）：同样的检查写得进去、起得了 sh。
    const plain = createResident({ file, spawnFn, sandbox: null, platform: "linux" });
    assert.equal((await plain.run(board({ k: "sh" }), undefined, 4000)).stdout.trim(), "say ran 0");
    assert.equal((await plain.run(board({ k: "write", path: out }), undefined, 4000)).stdout.trim(), "say ran wrote");
    plain.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("draft (12-19 review): a 72-tile board with box/under/z keeps the trial command short (board in a file next to the draft), and once the session ran the trial op policy accepts the command; the saved-program rules still take it", async () => {
  const { draftProgram } = await import(join(PLUGIN, "lib/draft.js"));
  const { policyAllowed, policyCommand } = await import(join(PLUGIN, "lib/policy.js"));
  const { scriptOf } = await import(join(PLUGIN, "lib/programs.js"));
  const root = await mkdtemp(join(tmpdir(), "qiao-draft-"));
  try {
    const tiles = Array.from({ length: 72 }, (_, i) => ({ id: `t${i + 1}`, type: "ABCDEFGHIJKL"[i % 12], top: i >= 36, box: [100 + (i % 9) * 46, 80 + Math.floor(i / 9) * 52, 44, 50], under: i >= 36 ? [`t${i - 35}`] : [], z: i >= 36 ? 1 : 0 }));
    const b = board({ goal: "玩羊了个羊", tiles, slot: [], slotCap: 7 });
    const planner = { text: async () => "```js\nconst board = readBoard();\nconst t = board.tiles.find((x) => x.top);\nsay(t ? 'click #' + t.id : 'fail 没有能点的');\n```" };
    const d = await draftProgram({ planner, goal: b.goal, board: b, fs: fsp, root });
    assert.ok(d.trial.length <= 2000, `trial is ${d.trial.length} chars`);
    assert.equal(JSON.parse(await readFile(/< '([^']+)'$/.exec(d.trial)[1], "utf8")).tiles.length, 72);
    assert.equal((await run("/bin/sh", ["-c", d.trial])).stdout.trim(), "click #t37");
    assert.equal(policyAllowed(d.command, [d.trial]), true, "the ran trial lets op policy take the command");
    assert.equal(policyAllowed(d.command, []), false);
    // 宿主每一步照 policyCommand 跑：局面接在标准输入上
    const step = join(root, "step.json");
    await writeFile(step, JSON.stringify(b));
    assert.equal((await run("/bin/sh", ["-c", policyCommand(d.command, step)])).stdout.trim(), "click #t37");
    assert.equal(scriptOf(d.command)?.path, d.file, "the permission flags don't stop it from being saved");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("draft (12-19 review): the draft runs under node's permission model: its own file and stdin work, reading another file, writing a file and starting a process are refused", async () => {
  const { draftProgram } = await import(join(PLUGIN, "lib/draft.js"));
  const root = await mkdtemp(join(tmpdir(), "qiao-draft-"));
  try {
    const code = [
      "const board = readBoard();",
      "let r = 'read';",
      "try { __read('/etc/hosts', 'utf8'); } catch (e) { r = 'denied'; }",
      // 宿主的静态检查（draftProblems）只挡明写的；这里绕开它，看 node 的权限限制挡不挡得住。
      "const mod = (n) => process.getBuiltinModule(n);",
      "let w = 'wrote';",
      "try { mod('node:' + 'fs')['write' + 'FileSync']('/tmp/qiao-draft-poke', 'x'); } catch (e) { w = 'denied'; }",
      "let c = 'spawned';",
      "try { mod('child' + '_process').execSync('true'); } catch (e) { c = 'denied'; }",
      "say('key ' + board.goal, r + ' ' + w + ' ' + c);",
    ].join("\n");
    const d = await draftProgram({ planner: { text: async () => `\`\`\`js\n${code}\n\`\`\`` }, goal: "left", board: board({ goal: "left", grid: [[2]] }), fs: fsp, root });
    assert.ok(d.file, JSON.stringify(d));
    const out = (await run("/bin/sh", ["-c", d.trial])).stdout.trim().split("\n");
    assert.equal(out[0], "key left", "stdin is read");
    assert.equal(out[1], "denied denied denied");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("saved programs (12-19 review): a draft command with --allow-fs-read for its own file is saved and the copy's command points the flag at the copy", async () => {
  const { createProgramStore } = await import(join(PLUGIN, "lib/programs.js"));
  const dir = await mkdtemp(join(tmpdir(), "qiao-programs-"));
  try {
    const store = createProgramStore({ dir, fs: fsp });
    const file = "/tmp/qiao-policy/x/main.mjs";
    const command = `'node' --permission '--allow-fs-read=${file}' '${file}'`;
    const buf = Buffer.from("console.log('key left');\n");
    const { createHash } = await import("node:crypto");
    const saved = await store.save({ app: "A", window: "W", board: board({ grid: [[2]] }), command, script: { sha: createHash("sha256").update(buf).digest("hex"), buf }, steps: 9 });
    assert.ok(saved, "saved");
    assert.ok(saved.command.replace(/'/g, "").endsWith(`--allow-fs-read=${saved.file} ${saved.file}`), saved.command);
    assert.doesNotMatch(saved.command, /qiao-policy/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("resident (12-19 review): the fingerprint is checked before every start, also the restart after the idle close; a changed file is not started and says so", async () => {
  const { createResident } = await import(join(PLUGIN, "lib/resident.js"));
  const dir = await mkdtemp(join(tmpdir(), "qiao-resident-"));
  try {
    const file = join(dir, "main.mjs");
    await writeFile(file, "export function step() { return 'key left'; }\n");
    let checks = 0;
    let good = true;
    const r = createResident({ file, check: async () => { checks += 1; return good; } });
    assert.equal((await r.run(board({}), undefined, 3000)).stdout.trim(), "key left");
    assert.equal((await r.run(board({}), undefined, 3000)).stdout.trim(), "key left");
    assert.equal(checks, 1, "not every step");
    r.close(); // 闲了关掉
    good = false;
    const again = await r.run(board({}), undefined, 3000);
    assert.equal(again.ok, false);
    assert.match(again.stderr, /被改过/);
    assert.equal(checks, 2);
    r.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tiles (12-19 review): fewer than 6 tiles count while a game is going on in that window (same tile size as last time); not without one, and not buttons of another size", async () => {
  const { tilesFrom } = await import(join(PLUGIN, "lib/tiles.js"));
  const win = { width: 400, height: 400 };
  const res = (n, unit = 80) => ({ ok: true, size: [800, 800], unit: [unit, unit], tiles: Array.from({ length: n }, (_, i) => ({ id: i, b: [100 + i * 90, 100, unit, unit], type: "AB"[i % 2], top: true })) });
  const prev = tilesFrom(res(8), win);
  assert.ok(prev);
  assert.equal(tilesFrom(res(3), win), null, "no game going on");
  assert.equal(tilesFrom(res(3), win, { prev })?.tiles.length, 3);
  assert.equal(tilesFrom(res(2), win, { prev })?.tiles.length, 2);
  assert.equal(tilesFrom(res(1), win, { prev }), null);
  assert.equal(tilesFrom(res(3, 160), win, { prev }), null, "a different size is not the same game");
});

test("merge pack: two keys in one round only when the second move is the same wherever the new tile lands (user 12-19: fewer shots)", async () => {
  const { step } = await import(join(PACKS, "merge", "main.mjs"));
  const out = step({ seen: true, grid: [[2, 4, 2, 4], [4, 2, 4, 2], [2, 4, 2, 4], [4, 2, null, 8]] });
  assert.match(out, /^key \w+(\nkey \w+)?$/);
  // 一步就拼到目标：只走一步（下一轮说 done）。
  assert.equal(step({ seen: true, grid: [[256, 256, null, null], [null, null, null, null], [null, null, null, null], [2, null, null, null]] }, 512).split("\n").length, 1);
});

test("merge pack: while the game animates, the next move for each spot the new tile may land on is worked out ahead; the next board that matches is answered from it", async () => {
  const { step, move, aheadCount } = await import(join(PACKS, "merge", "main.mjs"));
  // 找一个只走一步的局面（连走两步的不预先算）。
  const g = [[2, 4, 8, 16], [null, null, 2, 32], [null, null, null, 64], [null, null, null, 128]];
  const out = step({ seen: true, grid: g });
  assert.equal(out.split("\n").length, 1, out);
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(aheadCount() > 0, "worked out ahead");
  const b = g.flat().map((v) => (v ? Math.log2(v) : 0));
  const m = move(b, 4, out.slice(4));
  const y = m.b.slice();
  y[y.indexOf(0)] = 1;
  const grid = [0, 1, 2, 3].map((r) => y.slice(r * 4, r * 4 + 4).map((v) => (v ? 2 ** v : null)));
  const next = step({ seen: true, grid });
  assert.match(next, /^key \w+/);
});

test("merge pack: an unreadable number waits up to 3 rounds, then gives up; a good board in between resets the count", async () => {
  const { step } = await import(join(PACKS, "merge", "main.mjs"));
  const bad = { seen: true, grid: [[44, 4, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, 2]] };
  const good = { seen: true, grid: [[2, 4, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, 2]] };
  assert.equal(step(bad), "wait 0.2s");
  assert.equal(step(bad), "wait 0.2s");
  assert.match(step(good), /^key /);
  for (let i = 0; i < 3; i += 1) assert.equal(step(bad), "wait 0.2s");
  assert.match(step(bad), /^fail 格子里有读不懂的数：44/);
});

test("slot pack: a slot that can't be read (null) waits up to 3 rounds instead of clicking as if it were empty; a read slot resets the count", async () => {
  const { step } = await import(join(PACKS, "slot", "main.mjs"));
  const tiles = [{ id: "t1", type: "A", top: true, under: [] }, { id: "t2", type: "A", top: true, under: [] }, { id: "t3", type: "B", top: true, under: [] }];
  const blind = { seen: true, tiles, slot: null };
  assert.equal(step(blind), "wait 0.3s");
  assert.equal(step(blind), "wait 0.3s");
  assert.match(step({ seen: true, tiles, slot: [] }), /^click #t/);
  for (let i = 0; i < 3; i += 1) assert.equal(step(blind), "wait 0.3s");
  assert.match(step(blind), /^fail 收集槽读不出来/);
});

test("slot pack: slot size is learned once the slot holds a tile (an empty slot's count is not trusted); a new game forgets it", async () => {
  const { step } = await import(join(PACKS, "slot", "main.mjs"));
  const tiles = [{ id: "t1", type: "A", top: true, under: [] }, { id: "t2", type: "B", top: true, under: [] }, { id: "t3", type: "C", top: true, under: [] }];
  const seven = ["B", "C", "D", "E", "F", "G", "H"];
  // 空槽量出的 9 不记；槽里有块时量出 9 才记。
  assert.match(step({ seen: true, round: 1, tiles, slot: [], slotCap: 9 }), /^click #t/);
  assert.equal(step({ seen: true, round: 2, tiles, slot: seven, slotCap: null }), "fail 收集槽已经满了");
  assert.match(step({ seen: true, round: 3, tiles, slot: ["A"], slotCap: 9 }), /^click #t/);
  // 之后读不到格数也按 9 格：槽里 7 块还能点。
  assert.match(step({ seen: true, round: 4, tiles, slot: seven, slotCap: null }), /^click #t/);
  // 新的一局：忘掉，按 7 格。
  assert.equal(step({ seen: true, round: 1, tiles, slot: seven, slotCap: null }), "fail 收集槽已经满了");
});

test("slot pack: a slot size below 7 is learned once the slot holds tiles (slot length ÷ tile pitch is measured right now)", async () => {
  const { step } = await import(join(PACKS, "slot", "main.mjs"));
  const tiles = [{ id: "t1", type: "A", top: true, under: [] }, { id: "t2", type: "B", top: true, under: [] }, { id: "t3", type: "C", top: true, under: [] }];
  step({ seen: true, round: 1, tiles, slot: ["A", "B"], slotCap: 5 });
  // 学了 5 格：槽里 4 块、都凑不成三个时，只剩一格，不往里放凑不成的块（7 格的话照样会放）。
  const one = [{ id: "t1", type: "X", top: true, under: [] }, { id: "t2", type: "D", top: true, under: [] }];
  assert.equal(step({ seen: true, round: 2, tiles: one, slot: ["D", "D", "E", "F"], slotCap: null }), "click #t2");
});

test("slot pack: with the slot nearly full only a tile that clears goes in (a triple on top that would need three free cells waits)", async () => {
  const { step } = await import(join(PACKS, "slot", "main.mjs"));
  // 槽里 A A B C D，还剩两格：上面露着三个 E，可是放进两个 E 槽就满了；先点 A 消掉，再凑 E。
  const flat = [
    { id: "t1", type: "E", top: true }, { id: "t2", type: "E", top: true }, { id: "t3", type: "E", top: true },
    { id: "t4", type: "A", top: true }, { id: "t5", type: "F", top: true },
  ];
  assert.equal(step({ seen: true, round: 1, tiles: flat, slot: ["A", "A", "B", "C", "D"], slotCap: 7 }), "click #t4");
  // 有 under 时走搜索，一样先点 A；只剩一格时只能点消得掉的那块。
  const stacked = flat.map((x) => ({ ...x, under: [], z: 0 }));
  assert.equal(step({ seen: true, round: 1, tiles: stacked, slot: ["A", "A", "B", "C", "D"], slotCap: 7 }), "click #t4");
  assert.equal(step({ seen: true, round: 1, tiles: stacked, slot: ["A", "A", "B", "C", "D", "F"], slotCap: 7 }), "click #t4");
});

test("slot pack: a type that can't make three with what's in the slot and on the board (covered ones too) stays out of the slot", async () => {
  const { step } = await import(join(PACKS, "slot", "main.mjs"));
  // 槽里一个 X，盘上只剩一个 X：放进去也凑不齐（另一个不知在哪）；Y 盘上有三个（两个被压着）。
  const flat = [{ id: "t1", type: "X", top: true }, { id: "t2", type: "Y", top: true }, { id: "t3", type: "Y", top: false }, { id: "t4", type: "Y", top: false }];
  assert.equal(step({ seen: true, round: 1, tiles: flat, slot: ["X", "B", "C"], slotCap: 7 }), "click #t2");
  // 有 under：点 Y 露出下面两个 Y，三个 Y 消掉；X 还是先不放。
  const stacked = [
    { id: "t1", type: "X", top: true, under: [], z: 0 },
    { id: "t2", type: "Y", top: true, under: ["t3", "t4"], z: 1 },
    { id: "t3", type: "Y", top: false, under: [], z: 0 },
    { id: "t4", type: "Y", top: false, under: [], z: 0 },
  ];
  assert.equal(step({ seen: true, round: 1, tiles: stacked, slot: ["X", "B", "C"], slotCap: 7 }), "click #t2");
  // 没别的可点了，照样给一步。
  assert.equal(step({ seen: true, round: 1, tiles: [stacked[0]], slot: ["X", "B", "C"], slotCap: 7 }), "click #t1");
});

test("slot pack: three of a kind sitting in the slot are being cleared — they don't count as taken cells (user 12-19: shot before the clear animation, the solver thought the slot was nearly full)", async () => {
  const { step } = await import(join(PACKS, "slot", "main.mjs"));
  const tiles = [{ id: "t1", type: "A", top: true }, { id: "t2", type: "B", top: true }];
  // 7 格的槽：C C C 正在消，还有 D E F G：当成 4 格占着，还能点。
  assert.match(step({ seen: true, round: 1, tiles, slot: ["C", "C", "C", "D", "E", "F", "G"], slotCap: 7 }), /^click #t/);
});

test("slot pack: a slot read that can't follow from last round's clicks (3 tiles in, read as empty) is read again, not trusted (user 12-19: the solver kept filling an 'empty' slot)", async () => {
  const { step } = await import(join(PACKS, "slot", "main.mjs"));
  const tiles = [{ id: "t1", type: "D", top: true }, { id: "t2", type: "E", top: true }, { id: "t3", type: "F", top: true }];
  step({ seen: true, round: 1, tiles, slot: ["A", "A", "B"], slotCap: 7 });
  // 点了一块（D/E/F 都不和 A、B 凑成三个）：槽里该有 3 或 4 块，读成空槽不信。
  assert.equal(step({ seen: true, round: 2, tiles, slot: [], slotCap: 7 }), "wait 0.3s");
  // 读对了照常走。
  assert.match(step({ seen: true, round: 3, tiles, slot: ["A", "A", "B", "D"], slotCap: 7 }), /^click #t/);
});

test("slot pack: unknown occupants still count when checking the next view", async () => {
  const { step } = await import(join(PACKS, "slot", "main.mjs"));
  const tiles = ["B", "B", "C"].map((type, i) => ({ id: "t" + i, type, top: true }));
  tiles[0].under = ["t2"];
  tiles[2].top = false;
  const board = { seen: true, tiles, slotCap: 7 };
  assert.equal(step({ ...board, round: 1, slot: ["A", "A", "?", "C", "B"] }), "click #t0\nclick #t1");
  assert.equal(step({ ...board, round: 2, slot: ["D", "D", "?"] }), "wait 0.3s");
  assert.match(step({ ...board, round: 3, slot: ["D", "D", "?", "B"] }), /^click #t[01]/);
});

test("slot pack: no fallback fills the last cell while a tile is moving", async () => {
  const { step } = await import(join(PACKS, "slot", "main.mjs"));
  const tiles = ["B", "B", "?"].map((type, i) => ({ id: "t" + i, type, top: true }));
  const board = { seen: true, tiles, slotCap: 7, slot: ["A", "A", "B", "C", "?", "?"] };
  assert.equal(step({ ...board, round: 1 }), "wait 0.3s");
  assert.match(step({ ...board, round: 2 }), /^fail .*辅助工具/);
  assert.equal(step({ ...board, round: 1, tiles: [...tiles, { id: "clear", top: true, type: "A" }] }), "click #clear");
});

test("accuracy first: bounded retries on stale or inconsistent counts, accept a relabeled clear", async () => {
  const { step } = await import(join(PACKS, "slot", "main.mjs"));
  const tiles = ["A", "B", "C"].map((type, i) => ({ type, id: "t" + i, top: true }));
  const move = (round, slot) => step({ round, seen: true, tiles, slot, slotCap: 7, accuracyFirst: true });
  assert.match(move(1, []), /^click #t\d$/);
  assert.equal(move(2, []), "wait 0.3s");
  assert.equal(move(3, ["C", "C"]), "wait 0.3s");
  assert.match(move(4, ["B"]), /^click #t\d$/);
  for (let i = 5; i < 8; i++) assert.equal(move(i, ["B"]), "wait 0.3s");
  assert.match(move(8, ["B"]), /^fail /);
  assert.match(move(1, ["A", "A", "B"]), /^click #t\d$/);
  assert.match(move(2, ["C"]), /^click #t\d$/);
});

test("accuracy first: finish existing selections first, stop before the last cell and cap batches at three", async () => {
  const { step } = await import(join(PACKS, "slot", "main.mjs"));
  const tiles = ["A","A","A","B","B","D"].map((type, i) => ({ id: "t"+i, type, top: true }));
  const move = (slot, round = 1) => step({ seen: true, round, accuracyFirst: true, slotCap: 7, slot, tiles });
  assert.equal(move(["B"]), "click #t3\nclick #t4");
  assert.equal(move(["B","B"], 2), "click #t3");
  assert.equal(move(["B","D","D"]), "click #t5");
  assert.equal(move(["B","C","F","G","H"]), "click #t3");
  tiles[0].under = ["t5"];
  tiles[5].top = false;
  assert.equal(move([]).split("\n").length, 3);
});

test("a pack with extra module files: every file is fingerprinted, a swapped part is refused", async (t) => {
  const home = await installed("snake");
  t.after(() => rm(home, { recursive: true, force: true }));
  const logs = [];
  const store = createSolverStore({ dir: join(home, "solvers"), fs: fsp, log: (m) => logs.push(m) });
  const [entry] = await store.load();
  assert.equal(entry.name, "snake");
  assert.deepEqual(Object.keys(entry.parts).sort(), ["board.mjs", "lines.mjs", "surface.mjs", "timing.mjs", "track.mjs"]);
  assert.equal(entry.match.live.feed, "stream");
  const cmd = store.commandFor("solver snake");
  assert.equal(await cmd.check(), true);
  await writeFile(join(home, "solvers", "snake", "track.mjs"), "export const choose = () => 'key up';\n");
  assert.equal(await cmd.check(), false);
  assert.deepEqual(await store.load(), []);
  assert.match(logs.join("\n"), /指纹对不上/);
  const meta = { name: "x", main: "main.mjs", runtime: "node", sha256: "a".repeat(64), match: { tiles: true } };
  assert.ok(checkSolver({ ...meta, parts: { "b.mjs": "b".repeat(64) } }));
  assert.equal(checkSolver({ ...meta, parts: { "../b.mjs": "b".repeat(64) } }), null);
  assert.equal(checkSolver({ ...meta, parts: { "b.mjs": "x" } }), null);
  assert.equal(checkSolver({ ...meta, parts: ["b.mjs"] }), null);
  assert.equal(checkSolver({ ...meta, match: { live: "snake" } }), null, "只认声明，不认名字");
});

// 点完交给包核对：装好的 slot 包在常驻进程里（带权限限制）收到 check 局面，用宿主交来的取样回一行 JSON。
test("slot pack checks run in the resident process: look, then a point that would fill the slot is refused", async () => {
  const { createResident } = await import(join(PLUGIN, "lib/resident.js"));
  const home = await installed("slot");
  const dir = join(home, "solvers", "slot");
  try {
    const meta = JSON.parse(await readFile(join(dir, "solver.json"), "utf8"));
    assert.equal(meta.match.check, true);
    assert.ok(meta.parts["check.mjs"]);
    const r = createResident({ file: join(dir, meta.main) });
    const tile = (id, type, x) => ({ id, type, top: true, box: [x, 10, 40, 40], under: [], z: 0 });
    const tiles = { unit: [40, 40], tiles: [tile("t1", "A", 10), tile("t2", "B", 60), tile("t3", "C", 110)],
      slot: { box: [0, 100, 300, 50], boxes: [], types: ["X", "X", "D", "E", "F", "G"], cap: 7 } };
    const ask = async (msg) => JSON.parse((await r.run(msg, undefined, 3000)).stdout);
    const look = await ask({ check: "look", scope: "w", board: tiles, width: 300 });
    assert.equal(look.program.tiles.length, 3);
    assert.equal(look.limit, 1);
    assert.match((await ask({ check: "point", scope: "w", point: [30, 30], count: 1, batch: true })).why, /收集槽会满/);
    assert.equal((await ask({ check: "point", scope: "w", point: [500, 500], count: 1, batch: true })).ok, true, "a point off the blocks is not the pack's business");
    r.close();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

/** 随安装包带的那一份。 */
const BUNDLED = join(PLUGIN, "packs/solvers");

test("随包带的解法和源一致，每个都合规矩、指纹对得上", async () => {
  const { stale, build } = await import(join(PACKS, "build.mjs"));
  assert.deepEqual(stale(), [], "跑一遍 scripts/desktop/solver-packs/build.mjs");
  const names = new Set([...build().keys()].map((f) => f.split("/")[0]));
  const dir = join(PLUGIN, "packs");
  const store = createSolverStore({ dir: join(dir, "solvers"), fs: fsp });
  assert.deepEqual((await store.load()).map((e) => e.name).sort(), [...names].sort());
});

test("第一次启动装上随包带的解法；一样的不重写，本机更新的不动，旧的、坏的换新；带的这份对不上不装", async (t) => {
  const { installBundled } = await import(join(PLUGIN, "lib/solvers.js"));
  const home = await mkdtemp(join(tmpdir(), "qiao-solvers-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, "solvers");
  const logs = [];
  const go = (o = {}) => installBundled({ from: BUNDLED, dir, fs: fsp, log: (m) => logs.push(m), ...o });
  const all = (await fsp.readdir(BUNDLED)).sort();
  assert.deepEqual((await go()).sort(), all);
  const store = createSolverStore({ dir, fs: fsp });
  assert.deepEqual((await store.load()).map((e) => e.name).sort(), all);
  assert.ok(store.commandFor("solver snake"));
  assert.deepEqual(await go(), [], "装过的不再写");
  assert.ok(!(await fsp.readdir(join(dir, "snake"))).some((f) => f.endsWith(".tmp")));

  const metaFile = (n) => join(dir, n, "solver.json");
  const meta = async (n) => JSON.parse(await readFile(metaFile(n), "utf8"));
  const change = async (n, o) => writeFile(metaFile(n), JSON.stringify({ ...(await meta(n)), ...o }));
  const ours = (await meta("merge")).version;
  await change("merge", { version: ours + 1, title: "本机的新版" }); // 更高：不动
  await change("snake", { version: 1 }); // 更低：换
  await writeFile(join(dir, "link", "main.mjs"), "// 写到一半"); // 同版本、指纹对不上：重装
  await writeFile(metaFile("slot"), "{"); // solver.json 坏了：重装
  await change("mines", { version: 99 });
  await writeFile(join(dir, "mines", "align.mjs"), "// 改过"); // 更高的坏了也不动，照旧不用
  assert.deepEqual((await go()).sort(), ["link", "slot", "snake"]);
  assert.equal((await meta("merge")).title, "本机的新版");
  assert.equal((await meta("mines")).version, 99);
  assert.deepEqual((await store.load()).map((e) => e.name).sort(), all.filter((n) => n !== "mines"));

  const from = join(home, "from");
  await fsp.cp(join(BUNDLED, "slide"), join(from, "slide"), { recursive: true });
  await writeFile(join(from, "slide", "main.mjs"), "// 被改过");
  const other = join(home, "other");
  assert.deepEqual(await go({ from, dir: other }), []);
  assert.match(logs.at(-1), /对不上，不装/);
  assert.deepEqual(await go({ from: join(home, "none") }), []);
});

// ── 槽看不到也先玩（用户 12-23）：真机两局，一局牌是按钮，一局空槽没认出来 ──

/** 一局叠层：每块压着谁由位置定；点一块进槽，凑三个消掉，满了就输。 */
function pile({ kinds, sets, seed, cap = 7 }) {
  let x = seed;
  const rnd = () => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return x / 2 ** 32; };
  const types = Array.from({ length: sets * 3 }, (_, i) => Math.floor(i / 3) % kinds).sort(() => rnd() - 0.5);
  const tiles = types.map((k, i) => ({ k, id: i, z: i < Math.ceil(types.length / 2) ? 0 : 1, at: i < Math.ceil(types.length / 2) ? [(i % 4) * 50, Math.floor(i / 4) * 50] : [((i - Math.ceil(types.length / 2)) % 3) * 50 + 25, Math.floor((i - Math.ceil(types.length / 2)) / 3) * 50 + 25] }));
  const over = (a, b) => a.z > b.z && Math.abs(a.at[0] - b.at[0]) < 45 && Math.abs(a.at[1] - b.at[1]) < 45;
  const g = { tiles, slot: [], lost: false, most: 0,
    top: (t) => !g.tiles.some((o) => o !== t && over(o, t)),
    under: (t) => g.tiles.filter((o) => over(t, o)),
    take(t) {
      assert.ok(g.top(t), "only a tile nothing sits on");
      g.tiles = g.tiles.filter((o) => o !== t);
      g.slot.push(t.k);
      if (g.slot.filter((k) => k === t.k).length === 3) g.slot = g.slot.filter((k) => k !== t.k);
      g.most = Math.max(g.most, g.slot.length);
      if (g.slot.length >= cap) g.lost = true;
    } };
  return g;
}
const slotCheck = await import("./solver-packs/slot/check.mjs");
const slotMain = await import("./solver-packs/slot/main.mjs");
const patchLib = await import(join(PLUGIN, "lib/patch.mjs"));

/** 宿主那几步照着走一遍：look → 程序 → verify / point → clicked。board(g) 给这一帧认出的块（ids 对回 g.tiles）。 */
function playPile(g, frame, { scope, prior, rounds = 200, round0 = 1 }) {
  const ask = (m) => JSON.parse(JSON.stringify(slotCheck.check(JSON.parse(JSON.stringify({ ...m, scope, final: true })), patchLib)));
  let keep = null, waits = 0, out = "";
  for (let r = round0; r < round0 + rounds && g.tiles.length && !g.lost; r++) {
    const f = frame(g);
    const look = ask({ check: "look", board: f.board, width: 400, accuracy: true, ...(f.pixels ? { pixels: f.pixels } : {}), ...(prior ? { prior } : {}) });
    keep = look.keep ?? keep;
    const b = look.program;
    out = slotMain.step({ round: r, seen: true, accuracyFirst: true, tiles: b.tiles, slot: b.slot?.types ?? null, slotCap: b.slot?.cap ?? null, ...(b.slot?.counted ? { slotCounted: true } : {}) });
    if (/^wait/.test(out)) { waits++; continue; }
    if (/^fail/.test(out)) break;
    for (const line of out.split("\n").slice(0, look.limit)) {
      const id = line.replace("click #", "");
      const t = f.of.get(id);
      if (!f.board.controls) {
        const now = frame(g);
        const target = look.board.tiles.find((v) => v.id === id);
        const same = now.board.tiles.find((v) => v.box.join() === target.box.join() && v.top);
        const v = ask({ check: "verify", target: { id }, current: same?.id ?? null, present: Boolean(same), fresh: now.board, strict: true, accuracy: true, width: 400, pixels: now.pixels });
        if (!v.ok) break;
      }
      const box = f.board.tiles.find((v) => v.id === id).box;
      if (!ask({ check: "point", point: [box[0] + 20, box[1] + 20], count: 1, batch: true, verified: true, strict: true }).ok) break;
      g.take(t);
      ask({ check: "clicked" });
    }
  }
  return { keep, waits, out };
}

const buttons = (g) => {
  const names = ["五筒", "九索", "六万", "红中", "一条"];
  const rows = [{ role: "AXGroup", parent: -1, name: "牌", flags: new Set() },
    ...g.tiles.map((t) => (g.top(t) ? { role: "AXButton", parent: 0, name: names[t.k], flags: new Set(), bounds: [100 + t.at[0], 100 + t.at[1], 50, 50] } : { role: "AXButton", parent: 0, name: names[t.k], flags: new Set(["disabled"]) })),
    { role: "AXButton", parent: 0, name: "撤回 ×1", flags: new Set(), bounds: [100, 500, 90, 30] }];
  return rows;
};

test("tiles that are buttons are read from their names: covered ones count but are never clicked; other buttons and ordinary button rows are not tiles", async () => {
  const { controlStack } = await import(join(PLUGIN, "lib/tiles.js"));
  const win = { x: 0, y: 0, width: 800, height: 600 };
  const g = pile({ kinds: 3, sets: 6, seed: 3 });
  const s = controlStack(buttons(g), win);
  assert.equal(s.tiles.length, 18);
  assert.equal(s.tiles.filter((t) => t.top).length, g.tiles.filter(g.top).length);
  assert.ok(s.tiles.every((t) => !t.label.includes("撤回")));
  const row = (name, i, disabled) => ({ role: "AXButton", parent: 0, name, flags: new Set(disabled ? ["disabled"] : []), bounds: [10, 10 + i * 40, 60, 30] });
  assert.equal(controlStack([{ role: "AXGroup", parent: -1 }, ...["新建", "打开", "保存", "打印", "撤销", "重做"].map((n, i) => row(n, i, i > 3))], win), null, "toolbar");
  assert.equal(controlStack([{ role: "AXGroup", parent: -1 }, ...Array.from({ length: 8 }, (_, i) => row("删除", i, i % 2))], win), null, "one delete button a row");
});

test("tiles that are buttons, no slot in sight: played to the end, the slot counted from what was clicked", async () => {
  const { controlStack } = await import(join(PLUGIN, "lib/tiles.js"));
  let won = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const g = pile({ kinds: 3, sets: 6, seed });
    let prev = null;
    const r = playPile(g, () => {
      const board = prev = controlStack(buttons(g), { x: 0, y: 0, width: 800, height: 600 }, prev);
      const tops = g.tiles.filter(g.top);
      return { board, of: new Map(board.tiles.filter((t) => t.top).map((t, i) => [t.id, tops[i]])) };
    }, { scope: `b${seed}` });
    assert.equal(g.lost, false, `seed ${seed}`);
    assert.equal(r.waits, 0);
    won += !g.tiles.length;
  }
  assert.ok(won >= 18, `won ${won}/20`);
});

/** 像素认的一帧：类名每帧换着来（真的也会），槽一直没认出来。 */
const pixelFrame = () => {
  let n = 0;
  const look = (k) => Uint8Array.from({ length: 432 }, (_, i) => ((Math.floor(i / 3) * (k + 2) * 7 + k * 53) % 200) + 20);
  return (g) => {
    n++;
    const of = new Map(), tiles = [], pixels = { tiles: {}, crops: [] };
    const ids = new Map(g.tiles.map((t, i) => [t, `t${i + 1}`]));
    for (const t of g.tiles) {
      const id = ids.get(t), top = g.top(t);
      of.set(id, t);
      const tile = { id, type: String.fromCharCode(65 + ((t.k + n) % 5)), top, box: [t.at[0], t.at[1], 50, 50], under: g.under(t).map((o) => ids.get(o)), z: t.z, vis: 1 };
      tiles.push(tile);
      if (top) pixels.tiles[patchLib.boxKey(tile.box)] = patchLib.packPatch(look(t.k));
    }
    return { board: { unit: [50, 50], tiles, slot: null, lattice: null }, of, pixels };
  };
};

test("the slot is never made out: after three looks it plays anyway, and next time (prior) without waiting", async () => {
  let won = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const g = pile({ kinds: 4, sets: 6, seed });
    const r = playPile(g, pixelFrame(), { scope: `p${seed}` });
    assert.equal(g.lost, false, `seed ${seed} ${r.out}`);
    assert.equal(r.waits, 2, `seed ${seed} ${r.out}`);
    won += !g.tiles.length;
    assert.equal(r.keep?.blind, true);
    const again = playPile(pile({ kinds: 4, sets: 6, seed: seed + 50 }), pixelFrame(), { scope: `q${seed}`, prior: r.keep });
    assert.equal(again.waits, 0);
  }
  assert.ok(won >= 16, `won ${won}/20`);
});

test("lost with the slot not full by our count: that is how many it holds, kept for the next game", async () => {
  // 一眼望去全是不一样的：放到第 5 块就输的盘面
  const first = pile({ kinds: 5, sets: 5, seed: 1, cap: 5 });
  first.tiles = Array.from({ length: 15 }, (_, i) => ({ k: i % 5, id: i, z: 0, at: [(i % 5) * 60, Math.floor(i / 5) * 60] })).filter((t) => t.id < 5 || t.id > 12);
  const frame = pixelFrame();
  playPile(first, frame, { scope: "cap", rounds: 30 });
  assert.equal(first.lost, true, "the first game is lost on the way to finding out");
  const next = pile({ kinds: 3, sets: 7, seed: 5, cap: 5 });
  const r = playPile(next, frame, { scope: "cap", round0: 1 });
  assert.equal(r.keep?.size, 5);
  assert.equal(next.lost, false);
});

test("a slot that was read before and can't be read now is still waited for, not played over", () => {
  const ask = (m) => slotCheck.check({ scope: "seen", width: 400, ...m }, patchLib);
  const tile = (id, x) => ({ id, type: "A", top: true, box: [x, 0, 50, 50], under: [], z: 0 });
  const board = { unit: [50, 50], tiles: [tile("t1", 0), tile("t2", 60)], slot: { box: [0, 200, 350, 50], boxes: [[0, 200, 50, 50]], types: ["B"], cap: 7 } };
  ask({ check: "look", board });
  for (let i = 0; i < 5; i++) assert.equal(ask({ check: "look", board: { ...board, slot: null } }).program.slot, null);
  assert.equal(ask({ check: "point", point: [20, 20], count: 1, batch: false, fresh: { ...board, slot: null }, strict: true }).ok, false);
});

test("what was learned about a window is kept across restarts, not in private sessions; a broken file starts over", async () => {
  const { solverPriors } = await import(join(PLUGIN, "lib/solver-priors.js"));
  const dir = await mkdtemp(join(tmpdir(), "qiao-priors-"));
  const file = join(dir, "p.json");
  try {
    const open = (secret = false) => solverPriors(file)("solver slot", "browser", "练习页", () => secret);
    await open(true).save({ blind: true });
    assert.equal(await open().read(), null);
    await open().save({ blind: true, size: 5 });
    assert.deepEqual(await open().read(), { blind: true, size: 5 });
    assert.equal(await open(true).read(), null);
    await open().save({ blind: "text" });
    assert.deepEqual(await open().read(), { blind: true, size: 5 }, "only numbers and yes/no");
    assert.doesNotMatch(await readFile(file, "utf8"), /练习页/);
    await writeFile(file, "{broken");
    assert.equal(await open().read(), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
