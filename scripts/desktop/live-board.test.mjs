// 实时盘面的三件事（12-23 一次真机：窗口比截图宽，盘面截偏了，装好的程序认不出，准备了两分钟才动手）：
// board 照截图量、宿主换成窗口里的点；立体格子的盘面认得出；程序没准备好时快模型先做着，好了再接手。
import assert from "node:assert/strict";
import { promises as fs, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { playLive } from "../../internal/app/plugins/dsh-qiao-desktop/lib/live.js";
import { boardToShot, boardToWindow } from "../../internal/app/plugins/dsh-qiao-desktop/lib/coords.js";
import { createLiveDrafter, sameFrames } from "../../internal/app/plugins/dsh-qiao-desktop/lib/live-draft.js";
import { createAgentState, createRunner, patchChanged } from "../../internal/app/plugins/dsh-qiao-desktop/lib/run.js";
import { checkLive } from "../../internal/app/plugins/dsh-qiao-desktop/lib/solvers.js";
import { readMines, step } from "./solver-packs/mines/main.mjs";

const SPEC = checkLive(JSON.parse(readFileSync(new URL("./solver-packs/mines/solver.json", import.meta.url), "utf8")).match.live);

test("board: screenshot pixels → window points and back; rows, cols and the rest stay; outside the screenshot is refused", () => {
  const bounds = { width: 3361, height: 1410 }, frame = { w: 3161, h: 1326, bw: 3361, bh: 1410 };
  assert.equal(boardToWindow(frame, "1130 210 881 470 16 30 99", bounds), "1201 223 937 500 16 30 99");
  assert.equal(boardToShot(frame, "1201 223 937 500 16 30 99"), "1130 210 881 470 16 30 99");
  assert.equal(boardToWindow(frame, "auto", bounds), "auto");
  assert.equal(boardToWindow(frame, "3000 0 300 100", bounds), null);
  assert.equal(boardToWindow(frame, "0 0 3161 1326", bounds), "0 0 3361 1410");
});

/** 立体格子的假盘：cell(i) 给 -1 未开、-2 已标记、0～8、"mine" 雷。盘从 (ox, oy) 起，每格 size（可以带小数）。 */
const INK = [null, [0, 0, 249], [48, 116, 24], [235, 51, 36], [0, 0, 122], [117, 20, 12], [55, 125, 126], [0, 0, 0], [117, 117, 117]];
const GLYPH = ["", "..#...##....#....#....#...###.", ".###.#...#...#...#...#...#####", "####.....#.###.....#....#####.", "#...##...######....#....#....#", "######....####.....#....#####.", ".###.#....####.#...##...#.###.", "#####....#...#...#...#...#....", ".###.#...#.###.#...##...#.###."];
function draw({ rect, rows, cols, size, ox, oy, cell, face = 184 }) {
  const [x0, y0, W, H] = rect, data = Buffer.alloc(W * H * 3, 244);
  const put = (x, y, p) => { if (x >= 0 && y >= 0 && x < W && y < H) data.set(p, 3 * (y * W + x)); };
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const X = Math.round(ox + c * size) - x0, Y = Math.round(oy + r * size) - y0;
    const w = Math.round(ox + (c + 1) * size) - x0 - X, h = Math.round(oy + (r + 1) * size) - y0 - Y, v = cell(r * cols + c);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      let p = [face, face, face];
      if (v === -1 || v === -2) {
        if (i < 3 || j < 3) p = [255, 255, 255];
        if (i >= w - 3 || j >= h - 3) p = i + j < w ? p : [117, 117, 117];
        if (v === -2 && Math.abs(i - w / 2) < 4 && j > h * 0.25 && j < h * 0.5) p = [235, 51, 36];
        if (v === -2 && Math.abs(i - w / 2) < 4 && j >= h * 0.55 && j < h * 0.7) p = [0, 0, 0];
      } else {
        if (!i || !j) p = [117, 117, 117];
        const gx = Math.floor((i - w * 0.28) / (w * 0.09)), gy = Math.floor((j - h * 0.2) / (h * 0.1));
        if (v === "mine") { const d = Math.hypot(i - w / 2, j - h / 2); if (d < w * 0.3) p = d < 2 ? [255, 255, 255] : [0, 0, 0]; }
        else if (v && i && j && gx >= 0 && gx < 5 && gy >= 0 && gy < 6 && GLYPH[v][gy * 5 + gx] === "#") p = INK[v];
      }
      put(X + i, Y + j, p);
    }
  }
  return { width: W, height: H, data };
}

test("raised cells: open and closed share one face colour, told apart by the edges; a few pixels off is still read; no cell is ever read wrong", () => {
  const values = Array.from({ length: 16 * 30 }, (_, i) => (i % 7 === 3 ? -2 : i % 3 === 0 ? -1 : i % 9));
  for (const [dx, dy] of [[0, 0], [4, -4], [-5, 3], [6, 6], [-6, -6]]) for (const size of [25, 31.25]) {
    const rect = [100 + dx, 80 + dy, Math.round(size * 30), Math.round(size * 16)];
    const got = readMines(draw({ rect, rows: 16, cols: 30, size, ox: 100, oy: 80, cell: (i) => values[i] }), 16, 30).grid.flat();
    assert.deepEqual(got.filter((v, i) => v !== null && v !== values[i]), [], `wrong at ${dx},${dy} size ${size}`);
    // 范围切掉盘边四分之一格时，边上几格不认是对的（不认就不点），其余要全认出。
    if (Math.max(Math.abs(dx), Math.abs(dy)) * 5 < size) assert.ok(got.filter((v) => v === null).length === 0, `unread ${got.filter((v) => v === null).length} at ${dx},${dy} size ${size}`);
  }
  const lost = draw({ rect: [0, 0, 225, 225], rows: 9, cols: 9, size: 25, ox: 0, oy: 0, cell: (i) => (i === 40 ? "mine" : i % 2 ? -1 : 1) });
  assert.equal(readMines(lost, 9, 9).lost, true);
});

/** 一局真的玩得下去的扫雷：点开、连片翻开、右键标记。 */
function game({ rows, cols, mines, open }) {
  const near = (i) => { const o = []; for (let r = -1; r <= 1; r++) for (let c = -1; c <= 1; c++) { const x = (i % cols) + c, y = Math.floor(i / cols) + r; if ((r || c) && x >= 0 && x < cols && y >= 0 && y < rows) o.push(y * cols + x); } return o; };
  const count = (i) => near(i).filter((j) => mines.has(j)).length;
  const seen = new Set(), flags = new Set();
  let dead = false;
  const dig = (i) => { if (flags.has(i) || seen.has(i)) return; seen.add(i); if (mines.has(i)) { dead = true; return; } if (!count(i)) near(i).forEach(dig); };
  dig(open);
  return { dig, flag: (i) => flags.add(i), dead: () => dead, won: () => seen.size === rows * cols - mines.size, cell: (i) => (flags.has(i) ? -2 : !seen.has(i) ? -1 : mines.has(i) ? "mine" : count(i)) };
}

test("a whole board of raised cells is played through the live channel without a wrong click, the range a few pixels off", async () => {
  const rows = 9, cols = 9, size = 25, ox = 300, oy = 120;
  const mines = new Set([4, 17, 30, 33, 52, 60, 66, 71, 74, 80]);
  const g = game({ rows, cols, mines, open: 0 });
  const bounds = { width: 1000, height: 600 };
  let clicks = 0;
  const out = await playLive({
    args: { board: "304 117 222 228 9 9 10", seconds: 30 }, state: { app: "a", windowId: 1 }, stats: {}, front: async () => true, guard: () => {},
    read: async () => ({ focusedWindowId: 1, windows: [{ windowId: 1, title: "t", bounds }] }),
    policy: { liveSpec: { ...SPEC, tick: 10 }, run: async (m) => ({ ok: true, stdout: step(m) }) },
    call: async (_, p) => {
      clicks++;
      const i = Math.floor((p.y * bounds.height / 1000 - oy) / size) * cols + Math.floor((p.x * bounds.width / 1000 - ox) / size);
      if (p.mouseButton === "right") g.flag(i); else g.dig(i);
    },
    region: async (_, { rect }) => ({ ok: true, rect, pixels: draw({ rect, rows, cols, size, ox, oy, cell: g.cell }) }),
  });
  assert.equal(g.dead(), false, out.text);
  assert.ok(g.won() || /需要猜测/.test(out.text), out.text);
  assert.ok(clicks > 5, out.text);
});

test("unread: the pack cannot read the board and did nothing → marked, so the host goes on another way; later failures are not", async () => {
  const run = (stdout) => playLive({ args: { board: "0 0 90 90 9 9 10", seconds: 5 }, state: { app: "a", windowId: 1 }, stats: {}, front: async () => true, guard: () => {},
    read: async () => ({ focusedWindowId: 1, windows: [{ windowId: 1, title: "t", bounds: { width: 200, height: 200 } }] }),
    policy: { liveSpec: SPEC, run: async (m) => ({ ok: true, stdout: stdout(m) }) }, call: async () => {},
    region: async (_, { rect }) => ({ ok: true, rect, pixels: { width: 90, height: 90, data: Buffer.alloc(90 * 90 * 3, m90++) } }) });
  let m90 = 7;
  assert.equal((await run(step)).unread, true);
  assert.equal((await run((m) => (m.round === 1 ? "click 3" : "unread 认不出"))).unread, undefined);
  assert.equal((await run(() => "fail 踩雷了")).unread, undefined);
});

test("small changes inside the range count as a change (a few cells in a very large window)", () => {
  const a = { width: 60, height: 60, data: Buffer.alloc(60 * 60 * 3, 200) }, b = { ...a, data: Buffer.from(a.data) };
  assert.equal(patchChanged(a, b), false);
  for (let i = 0; i < 40; i++) b.data.set([20, 20, 20], 3 * (300 + i));
  assert.equal(patchChanged(a, b), true);
  assert.equal(patchChanged(a, null), false);
});

// ── 接手 ──

/** 一个等人点才变的窗口（截图比窗口小）。快模型每轮点一下；draft 决定程序什么时候写好。 */
const TREE = '- AXWindow "练习页"\n  - AXWebArea "练习页"\n    - AXStaticText "翻开所有格子"\n    - [3] AXButton "帮助" bounds=[60,1200,60,24]';
function scene({ moving = false } = {}) {
  const clicks = [], regions = [], plans = [], win = { windowId: "w", title: "练习页", bounds: { x: 0, y: 0, width: 2000, height: 1300 } };
  let n = 0;
  const deps = {
    turn: 1, pixelCoords: true, sleep: async () => {}, planSees: () => true,
    call: async (method, p) => {
      if (method === "getApp") return { appHandle: "demo", name: "demo", running: true };
      if (method === "activate" || method === "show") return { dispatched: true, windowId: "w", foregroundChanged: false };
      if (method === "getState") return { appHandle: "demo", focusedWindowId: "w", snapshotId: `s${clicks.length}`, windows: [win], tree: TREE + `\n    - AXStaticText "已翻开 ${clicks.length} 格"` };
      if (method === "click") { clicks.push(p); return { dispatched: true }; }
      return { dispatched: true };
    },
    plan: {
      sees: async () => true,
      async text() { return '{"state":"进行中","realtime":false,"start":[]}'; },
      async *lines(system, user) { plans.push(JSON.stringify([system, user])); await new Promise((r) => setTimeout(r, 5)); yield "click @300,200"; },
    },
    screenshot: async () => ({ attachmentId: `shot-${clicks.length}`, width: 1000, height: 650 }),
    imageBytes: async (ref) => Buffer.from(ref.attachmentId),
    pixels: async (bytes) => ({ data: Buffer.alloc(160, (Number(String(bytes).split("-")[1]) * 60) % 256), width: 16, height: 10, channels: 1 }),
    region: async (_, { rect, pixels }) => { regions.push(rect); n++; const h = Math.round((rect[3] * pixels) / rect[2]); return { ok: true, rect, pixels: { width: pixels, height: h, data: Buffer.alloc(pixels * h * 3, moving ? n * 9 % 250 : 90) } }; },
  };
  return { deps, clicks, regions, plans };
}
const ARGS = { op: "task", app: "demo", goal: "翻完", board: "100 60 200 100 5 10", seconds: 20 };

test("the board is measured on the screenshot: what is captured is the same place in the window", async () => {
  const s = scene();
  const seen = [];
  await createRunner({ ...s.deps, liveDraft: async (ctx) => { seen.push(ctx.args.board); return { ok: true, text: "好了", lines: ["好了"], stats: ctx.stats }; } }).run(createAgentState(), ARGS);
  assert.deepEqual(seen, ["200 120 400 200 5 10"]);
  await assert.rejects(createRunner({ ...s.deps, liveDraft: async () => assert.fail("not handed over") }).run(createAgentState(), { ...ARGS, board: "900 60 300 100" }), /不在截图里/);
});

const PROGRAM = '```js\nconst CLASSES = [{ k: ".", rgb: [90, 90, 90] }];\nfunction decide(f, mem) { return f.round >= 6 ? "done 接手做完了" : key("left"); }\n```\n```json\n{"feed":"frames","keys":["left"]}\n```';
const inProcess = ({ file }) => {
  let mod;
  return { run: async (msg) => { mod ??= await import(`${file}?${Math.random()}`); try { return { ok: true, stdout: String((await mod.step(msg)) ?? "") }; } catch (e) { return { ok: false, stderr: String(e) }; } }, close() {} };
};
const drafterWith = async (t, text, more = {}) => {
  const root = await fs.mkdtemp(join(tmpdir(), "qiao-live-board-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return createLiveDrafter({ planner: { text }, fs, root, residentOf: inProcess, sandbox: true, ...more });
};

test("while the program is being written the fast model already works; once it is ready the program takes over between two steps", async (t) => {
  const s = scene(), order = [];
  const draft = await drafterWith(t, async () => { while (s.clicks.length < 2) await new Promise((r) => setTimeout(r, 5)); order.push(`written after ${s.clicks.length} clicks`); return PROGRAM; });
  const press = s.deps.call;
  s.deps.call = async (m, p) => { if (m === "pressKey") order.push(`key ${p.key}`); return press(m, p); };
  const out = await createRunner({ ...s.deps, liveDraft: draft }).run(createAgentState(), ARGS);
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /接手做完了/);
  assert.ok(s.clicks.length >= 2);
  assert.match(order[0], /^written after 2/);
  assert.equal(order[1], "key left");
  assert.match(String(s.plans[0]), /看得准/, "told to take only sure steps");
});

test("a picture that moves by itself is left alone until the program is ready", async (t) => {
  const s = scene({ moving: true });
  const draft = await drafterWith(t, async () => { await new Promise((r) => setTimeout(r, 60)); return PROGRAM; });
  await createRunner({ ...s.deps, liveDraft: draft }).run(createAgentState(), ARGS);
  assert.equal(s.clicks.length, 0);
  assert.equal(s.plans.length, 0);
  assert.equal(sameFrames([{ px: { width: 1, data: Buffer.from([1, 2, 3]) } }, { px: { width: 1, data: Buffer.from([1, 2, 3]) } }]), true);
});

test("the installed pack cannot read the board: the fast model goes on at once, the drafted program takes over; without a drafter it just goes on", async (t) => {
  const pack = { liveSpec: SPEC, command: "solver x", run: async (m) => ({ ok: true, stdout: m.round >= 2 ? "unread 认不出" : "wait" }) };
  const s = scene();
  const draft = await drafterWith(t, async () => { while (s.clicks.length < 1) await new Promise((r) => setTimeout(r, 5)); return PROGRAM; });
  const out = await createRunner({ ...s.deps, policy: pack, liveFallback: draft }).run(createAgentState(), ARGS);
  assert.equal(out.ok, true, out.text);
  assert.ok(s.clicks.length >= 1);

  const s2 = scene();
  let left = 3;
  s2.deps.plan.lines = async function* () { yield left-- > 0 ? "click @300,200" : "fail 做不下去"; };
  const alone = await createRunner({ ...s2.deps, policy: pack }).run(createAgentState(), ARGS);
  assert.equal(s2.clicks.length, 3, alone.text);
  assert.match(alone.text, /认不出[\s\S]*重新量一遍范围/);
});

test("the user speaks up while the fast model is filling in: it stops there, the program does not take over", async (t) => {
  const s = scene();
  const draft = await drafterWith(t, async () => { while (s.clicks.length < 1) await new Promise((r) => setTimeout(r, 5)); return PROGRAM; });
  const keys = [], press = s.deps.call;
  s.deps.call = async (m, p) => { if (m === "pressKey") keys.push(p.key); return press(m, p); };
  const out = await createRunner({ ...s.deps, liveDraft: draft, interrupted: () => s.clicks.length >= 1 }).run(createAgentState(), ARGS);
  assert.match(out.text, /用户又说了话/);
  assert.deepEqual(keys, []);
});

// ── 审查时复现过的几种（12-23）──

test("the range one whole row or column off, over a margin of the same grey: not read as opened cells, nothing is clicked", async () => {
  const rows = 9, cols = 9, size = 25, ox = 300, oy = 120, bounds = { width: 1000, height: 600 };
  for (const [dx, dy] of [[0, -25], [-25, 0]]) {
    const g = game({ rows, cols, mines: new Set([4, 17, 30, 33, 52, 60, 66, 71, 74, 80]), open: 0 });
    let clicks = 0;
    const out = await playLive({
      args: { board: `${ox + dx} ${oy + dy} 225 225 9 9 10`, seconds: 10 }, state: { app: "a", windowId: 1 }, stats: {}, front: async () => true, guard: () => {},
      read: async () => ({ focusedWindowId: 1, windows: [{ windowId: 1, title: "t", bounds }] }),
      policy: { liveSpec: { ...SPEC, tick: 10 }, run: async (m) => ({ ok: true, stdout: step(m) }) }, call: async () => { clicks++; },
      region: async (_, { rect }) => {
        const pixels = draw({ rect, rows, cols, size, ox, oy, cell: g.cell });
        for (let y = 0; y < rect[3]; y++) for (let x = 0; x < rect[2]; x++) if (x + rect[0] < ox || y + rect[1] < oy) pixels.data.fill(184, 3 * (y * rect[2] + x), 3 * (y * rect[2] + x) + 3);
        return { ok: true, rect, pixels };
      },
    });
    assert.equal(clicks, 0, out.text);
    assert.equal(out.unread, true, out.text);
  }
});

test("clicks go to the measured cells, not to equal parts of a range that is off", () => {
  const cells = Array.from({ length: 81 }, (_, i) => (i < 9 ? 0 : i < 18 ? 1 : -1)), rect = [307, 127, 232, 232];
  // 上面两行翻开：第一行 0，第二行每格下面的未开。只看点在哪一格。
  const px = draw({ rect, rows: 9, cols: 9, size: 25, ox: 300, oy: 120, cell: (i) => cells[i] });
  const frame = (round) => ({ live: "frame", round, t: round * 100, rect, rows: 9, cols: 9, extra: "10", acted: 0, pixels: { ...px, data: px.data.toString("base64") } });
  const lines = [1, 2, 3].map((n) => step(frame(n), "guess"));
  const m = /^(?:r?click) @(\d+),(\d+)$/.exec(lines.find((l) => l.includes("@")) ?? "");
  assert.ok(m, lines.join(" | "));
  const inCell = (v, from) => (((v + from) % 25) + 25) % 25;
  assert.ok(Math.abs(inCell(Number(m[1]), 7) - 12.5) < 4 && Math.abs(inCell(Number(m[2]), 7) - 12.5) < 4, lines.join(" | "));
});

test("the fast model only waits: the program still takes over as soon as it is ready", async (t) => {
  const s = scene();
  s.deps.plan.lines = async function* () { yield "wait 1s"; };
  const draft = await drafterWith(t, async () => PROGRAM);
  const t0 = performance.now();
  const out = await createRunner({ ...s.deps, liveDraft: draft }).run(createAgentState(), ARGS);
  assert.equal(out.ok, true, out.text);
  assert.ok(performance.now() - t0 < 6000);
});

test("the fast model gives up or breaks before the program is ready: the program is still waited for and takes over", async (t) => {
  for (const lines of [async function* () { yield "fail 看不出下一步"; }, async function* () { throw new Error("网关 502"); }]) {
    const s = scene();
    s.deps.plan.lines = lines;
    const draft = await drafterWith(t, async () => { await new Promise((r) => setTimeout(r, 300)); return PROGRAM; });
    const out = await createRunner({ ...s.deps, liveDraft: draft }).run(createAgentState(), ARGS);
    assert.match(out.text, /接手做完了/);
  }
});

test("another window came to the front meanwhile: the program is not let loose on it", async (t) => {
  const s = scene(), keys = [], base = s.deps.call;
  s.deps.call = async (m, p) => {
    if (m === "pressKey") keys.push(p.key);
    const r = await base(m, p);
    return m === "getState" && s.clicks.length ? { ...r, focusedWindowId: "w2", windows: [...r.windows, { ...r.windows[0], windowId: "w2" }] } : r;
  };
  const draft = await drafterWith(t, async () => { while (s.clicks.length < 1) await new Promise((r) => setTimeout(r, 5)); return PROGRAM; });
  const out = await createRunner({ ...s.deps, liveDraft: draft }).run(createAgentState(), ARGS);
  assert.equal(out.ok, false);
  assert.deepEqual(keys, []);
});

test("start prep did not say whether the picture moves by itself: the fast model does not start on its own", async (t) => {
  const s = scene();
  s.deps.plan.text = async () => "";
  const draft = await drafterWith(t, async () => { await new Promise((r) => setTimeout(r, 60)); return PROGRAM; });
  await createRunner({ ...s.deps, liveDraft: draft }).run(createAgentState(), ARGS);
  assert.equal(s.clicks.length, 0);
});

test("the last picture the model got was a zoomed one: board is not guessed, a whole screenshot is asked for", async () => {
  const s = scene(), st = createAgentState();
  const r = createRunner({ ...s.deps, liveDraft: async () => assert.fail("not handed over") });
  await r.run(st, { op: "observe", app: "demo", shot: true });
  for (const c of st.coords.values()) c.zoomLast = true;
  await assert.rejects(r.run(st, ARGS), /不是这个窗口的整张截图/);
});

test("the user speaks up while an installed program is clicking: it stops before the next click, even mid-round (user 12-23: 65 more clicks went in)", async () => {
  const s = scene();
  let frames = 0;
  const pack = { liveSpec: { ...SPEC, tick: 1 }, command: "solver x", run: async (m) => { if (m.live !== "frame") return { ok: true, stdout: "" }; frames++; return { ok: true, stdout: "click 0 1 2 3 4 5" }; } };
  const out = await createRunner({ ...s.deps, policy: pack, interrupted: () => s.clicks.length >= 2 }).run(createAgentState(), ARGS);
  assert.equal(s.clicks.length, 2, out.text);
  assert.equal(frames, 1);
  assert.match(out.text, /用户又说了话/);
  assert.equal(out.ok, false);
});
