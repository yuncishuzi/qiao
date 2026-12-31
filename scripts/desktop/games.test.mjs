import assert from "node:assert/strict";
import { test } from "node:test";
// 每帧截一张像素交给解法的几个包（frames 喂法），和宿主的通用实时盘面（lib/live.js）。
import { solve, decide as mines, step as minesLive } from "./solver-packs/mines/main.mjs";
import { decide as memory } from "./solver-packs/memory/main.mjs";
import { decide as falling, keysFor } from "./solver-packs/falling/main.mjs";
import { decide as breakout, reflect, track } from "./solver-packs/breakout/main.mjs";
import { alignGrid } from "./solver-packs/mines/align.mjs";
import { parseBoard, parseReply, playLive } from "../../internal/app/plugins/dsh-qiao-desktop/lib/live.js";
import { checkLive } from "../../internal/app/plugins/dsh-qiao-desktop/lib/solvers.js";
import { readFileSync } from "node:fs";

const declared = (name) => checkLive(JSON.parse(readFileSync(new URL(`./solver-packs/${name}/solver.json`, import.meta.url))).match.live);
/** 在本进程里跑包的 step，当常驻进程用。 */
const packed = (name, step) => ({ liveSpec: declared(name), run: async (m) => ({ ok: true, stdout: String(step(m) ?? "") }) });

test("mines: deduce a subset, stop when a guess is needed, reject conflicting numbers", () => {
  assert.ok(
    solve(
      [
        [1, 1, -1],
        [-1, -1, -1],
      ],
      1,
    ).safe.includes(5),
  );
  const b = { grid: [[-1, 1, -1]], total: 1 };
  assert.match(mines(b), /^fail/);
  assert.match(mines(b, "guess"), /^guess /);
  assert.equal(mines({ grid: [[1, -1]], total: 1 }), "flag 1");
  assert.equal(mines({ grid: [[1, -2]], total: 1 }), "done");
  assert.equal(mines({ grid: [[1, null]], total: 1 }), "wait");
  assert.throws(() => solve([[2, -1]], 1));
});

test("mines: all certain moves on small partially revealed boards are actually safe", () => {
  for (let mask = 1; mask < 511; mask++) {
    const mines = Array.from({ length: 9 }, (_, i) => Boolean(mask & (1 << i)));
    const total = mines.filter(Boolean).length;
    for (let seed = 0; seed < 8; seed++) {
      const g = Array.from({ length: 3 }, (_, r) =>
        Array.from({ length: 3 }, (_, c) => {
          const index = r * 3 + c;
          if (mines[index] || (seed + index * 3) % 8 < 4) return -1;
          return mines.filter((v, i) => v && Math.abs((i % 3) - c) <= 1 && Math.abs(Math.floor(i / 3) - r) <= 1).length;
        }),
      );
      const result = solve(g, total);
      for (const i of result.safe ?? []) assert.equal(mines[i], false);
      for (const i of result.flags ?? []) assert.equal(mines[i], true);
      if (result.done) assert.equal(g.flat().filter((v) => v === -1).length, total);
    }
  }
});

test("memory: remember a miss, match later, reset on the next game", () => {
  let round = 0;
  const show = (values) => memory({ round: ++round, cards: values.map((v) => Buffer.alloc(8, v).toString("base64")) });
  assert.equal(show([0, 0, 0, 0]), "open 0");
  assert.equal(show([50, 0, 0, 0]), "open 1");
  assert.equal(show([50, 80, 0, 0]), "wait");
  assert.equal(show([0, 0, 0, 0]), "wait");
  assert.equal(show([0, 0, 0, 0]), "open 2");
  assert.equal(show([0, 0, 50, 0]), "open 0");
  assert.equal(show([50, 0, 50, 0]), "wait");
  assert.equal(show([200, 0, 200, 0]), "wait");
  assert.equal(show([200, 0, 200, 0]), "open 3");
  assert.equal(show([200, 0, 200, 80]), "open 1");
  assert.equal(show([200, 80, 200, 80]), "wait");
  assert.equal(show([200, 200, 200, 200]), "done");
  round = 0;
  assert.equal(show([0, 0]), "open 0");
});

test("falling: rotate into a four-row well, ignore malformed or missing shapes", () => {
  const grid = Array.from({ length: 12 }, () => Array(10).fill(0));
  grid[0].fill(1, 3, 7);
  for (const row of grid.slice(-4)) row.fill(1, 0, 9);
  assert.equal(falling({ grid }), "drop 1 6");
  grid[0][2] = 1;
  assert.equal(falling({ grid }), "wait");
  assert.equal(falling({ grid: [[0, 0]] }), "wait");
});

test("breakout: with input delay, an ascending ball is followed where it will be when the key lands", () => {
  // 球往上、往右每 50 ms 走 10：此刻在挡板正上方，按下去 300 ms 才动，那时球已经往右 60
  const go = (delayMs) => {
    breakout({ round: 1, t: 0, width: 600, ball: { x: 250, y: 400, r: 8 }, paddle: { x: 260, y: 640, w: 110 } });
    return breakout({ round: 2, t: 50, width: 600, ball: { x: 260, y: 390, r: 8 }, paddle: { x: 260, y: 640, w: 110 }, delayMs });
  };
  assert.equal(go(0), "wait");
  assert.equal(go(300), "key right");
});

test("breakout: reflect off side walls and anticipate a descending ball", () => {
  assert.equal(reflect(-30, 20, 480), 70);
  assert.equal(reflect(550, 20, 480), 410);
  const frame = (round, x, y) =>
    breakout({ round, t: round * 50, width: 500, ball: { x, y, r: 8 }, paddle: { x: 260, y: 640, w: 110 } });
  assert.equal(frame(1, 250, 420), "wait");
  assert.equal(frame(2, 260, 430), "key right");
  assert.equal(breakout({ round: 3 }), "wait");
});

test("board parameter, generic actions and their limits", () => {
  assert.deepEqual(keysFor("drop 1 -2", 10), ["up", "left", "left", "space"]);
  assert.equal(keysFor("drop 1 10", 10), null);
  const spec = declared("mines");
  const board = parseBoard("10 20 200 400 20 10 30", spec);
  assert.deepEqual(board, { rect: [10, 20, 200, 400], rows: 20, cols: 10, extra: "30" });
  const ctx = { mode: "frames", spec, rect: board.rect, outer: board.rect, rows: 20, cols: 10 };
  assert.equal(parseReply("click 200", ctx), null);
  assert.deepEqual(parseReply("click 0 199", ctx).acts, [{ x: 20, y: 30, button: "left" }, { x: 200, y: 410, button: "left" }]);
  assert.deepEqual(parseReply("rclick @5,6", ctx).acts, [{ x: 15, y: 26, button: "right" }]);
  assert.equal(parseReply("click @200,0", ctx), null, "点不能落到盘面外");
  assert.equal(parseReply("key left", ctx), null, "没声明的键不按");
  assert.equal(parseReply("rect 0 0 500 500", ctx), null, "不能扩大范围");
  assert.deepEqual(parseReply("rect 12 22 190 390", ctx).rect, [12, 22, 190, 390]);
  const keys = { ...ctx, spec: declared("breakout") };
  assert.equal(parseReply("key left\nkey enter", keys), null);
  assert.equal(parseReply("click 1", keys), null);
  assert.equal(parseReply("done\nkey left", keys), null);
  assert.equal(parseBoard("-1 0 300 300 4 4", spec), null);
  assert.equal(parseBoard("0 0 300 300", spec), null, "要行列的包不给行列不行");
  assert.equal(parseBoard("auto", spec), null);
  assert.deepEqual(parseBoard("0 0 300 300 9 9", declared("breakout")).extra, "9 9");
  assert.match(minesLive({ live: "frame", round: 1, rows: 9, cols: 9, extra: "100", pixels: { width: 1, height: 1, data: "" } }), /^fail /);
});

test("live declarations: only generic feeds, safe keys and mouse buttons", () => {
  assert.ok(checkLive({ feed: "frames", click: ["left"] }));
  assert.equal(checkLive("mines"), null);
  assert.equal(checkLive({ feed: "frames" }), null, "什么都不许做的不收");
  assert.equal(checkLive({ feed: "frames", keys: ["return"] }), null);
  assert.equal(checkLive({ feed: "frames", keys: ["cmd+q"] }), null);
  assert.equal(checkLive({ feed: "stream", click: ["left"] }), null);
  assert.equal(checkLive({ feed: "frames", click: ["middle"] }), null);
  assert.equal(checkLive({ feed: "frames", keys: ["up"], tick: 1 }), null);
});

test("screen reader locates paddle and ball without game state", () => {
  const width = 500,
    height = 720,
    data = Buffer.alloc(width * height * 3);
  const draw = (x, y, w, h) => {
    for (let j = y; j < y + h; j++) data.fill(255, (j * width + x) * 3, (j * width + x + w) * 3);
  };
  draw(200, 650, 100, 12);
  draw(145, 360, 16, 16);
  const out = track({ width, height, data });
  assert.equal(out.ball.x, 153);
  assert.equal(out.paddle.x, 250);
});

test("stop the rest of a drop when focus changes", async () => {
  let reads = 0;
  const keys = [];
  const out = await playLive({
    args: { board: "0 0 100 200 20 10" },
    state: { app: "test" },
    stats: {},
    read: async () => ({
      focusedWindowId: ++reads < 3 ? 1 : 2,
      windows: [{ windowId: 1, bounds: { width: 100, height: 200 } }],
    }),
    region: async () => ({
      ok: true,
      rect: [0, 0, 100, 200],
      pixels: { width: 100, height: 200, data: Buffer.alloc(60000) },
      scale: 1,
    }),
    front: async () => true,
    guard: () => {},
    call: async (_, p) => keys.push(p.key),
    policy: { ...packed("falling", () => ""), run: async (m) => ({ ok: true, stdout: m.live === "frame" ? "key up left left space" : "wait" }) },
  });
  assert.deepEqual(keys, ["up"]);
  assert.match(out.text, /焦点/);
});

test("mines: one right click, require a visible flag and stop on focus loss", async () => {
  for (const mode of ["flag", "ambiguous", "focus"]) {
    const clicks = [];
    const out = await playLive({
      args: { board: "100 50 80 80 2 2 1", seconds: 2 },
      state: { app: "test", windowId: 1 },
      read: async () => ({ focusedWindowId: mode === "focus" ? 2 : 1, windows: [{ windowId: 1, bounds: { width: 800, height: 400 } }] }),
      front: async () => true, guard: () => {},
      call: async (method, params) => { assert.equal(method, "click"); clicks.push(params); },
      policy: packed("mines", minesLive), stats: {},
      region: async (_, { rect }) => {
        const data = Buffer.alloc(80 * 80 * 3);
        for (let y = 0; y < 80; y++) for (let x = 0; x < 80; x++) {
          const hidden = x >= 40 && y < 40;
          const center = Math.abs(x % 40 - 20) < 4 && Math.abs(y % 40 - 20) < 4;
          let color = hidden ? [198,198,198] : center ? [31,95,209] : [236,235,230];
          if (hidden && center && clicks.length) color = mode === "flag" && y > 20 ? [0,0,0] : [225,0,0];
          data.set(color, 3 * (y * 80 + x));
        }
        return { ok: true, rect, pixels: { width: 80, height: 80, data } };
      },
    });
    assert.equal(out.ok, mode === "flag", out.text);
    assert.equal(clicks.length, mode === "focus" ? 0 : 1);
    if (clicks.length) {
      const { mouseButton, x, y } = clicks[0];
      assert.deepEqual([mouseButton, x, y], ["right", 200, 175]);
    }
    if (mode === "ambiguous") assert.match(out.text, /未确认/);
  }
});

test("grid alignment needs repeated boundaries in both directions, never extends the original region", async () => {
  const data = Buffer.alloc(84 * 64 * 3);
  const spec = { rect: [10, 20, 84, 64], rows: 3, cols: 4 };
  const align = () => alignGrid({ data, width: 84, height: 64 }, spec);
  assert.equal(align(), null);
  for (let y = 2; y < 62; y++) for (let x = 2; x < 82; x++) {
    const k = 3 * (y * 84 + x);
    data.fill(100, k, k + 3);
  }
  assert.equal(align(), null);
  for (let y = 2; y < 62; y++) for (let x = 2; x < 82; x++) {
    const k = 3 * (y * 84 + x);
    if ((Math.floor((x-2)/20) + Math.floor((y-2)/20)) % 2) data.fill(180, k, k + 3);
  }
  assert.deepEqual(align(), [12, 22, 80, 60]);
});

test("grid calibration: require two identical measurements and stop when known cells disagree", async () => {
  for (const conflict of [true, false]) {
    const rects = [], clicks = [];
    const out = await playLive({
      args: { board: "100 50 98 98 3 3 1", seconds: 3 }, stats: {},
      state: { app: "test", windowId: 1 }, front: async () => true, guard: () => {},
      read: async () => ({ focusedWindowId: 1, windows: [{ windowId: 1, bounds: { width: 800, height: 400 } }] }),
      policy: packed("mines", minesLive),
      call: async (_, params) => clicks.push(params),
      region: async (_, { rect }) => {
        if (clicks.length) return null;
        rects.push([...rect]);
        const w = rect[2], data = Buffer.alloc(w * w * 3);
        for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
          const i = x + rect[0] - 102, j = y + rect[1] - 52;
          if (i < 0 || i >= 90 || j < 0 || j >= 90) continue;
          const hidden = Math.floor(i / 30) === 1 && Math.floor(j / 30) === 1;
          const center = Math.abs(i % 30 - 15) < 4 && Math.abs(j % 30 - 15) < 4;
          let color = hidden ? [198,198,198] : center ? [31,95,209] : [236,235,230];
          if ((i > 0 && i % 30 === 0) || (j > 0 && j % 30 === 0)) color = [120,120,120];
          if (conflict && w === 90 && i < 30 && j < 30 && center) color = [42,138,58];
          data.set(color, 3 * (y * w + x));
        }
        return { ok: true, rect, pixels: { width: w, height: w, data } };
      },
    });
    assert.deepEqual(rects.slice(0, 3), [[100,50,98,98],[100,50,98,98],[102,52,90,90]], out.text);
    assert.equal(clicks.length, conflict ? 0 : 1, out.text);
    if (conflict) assert.match(out.text, /不一致/);
    else assert.equal(clicks[0].mouseButton, "right");
  }
});

// 12-19 复审：实时盘面每点一下之前也查广告和弹层（宿主给的 pointCheck），有问题不点、停下来问用户。
test("live clicks go through the host's ad and popup check before each click", async () => {
  const spec = checkLive({ feed: "frames", click: ["left"] });
  for (const blocked of [false, true]) {
    const clicks = [], checked = [];
    const out = await playLive({
      args: { board: "100 50 80 80", seconds: 1 },
      state: { app: "test", windowId: 1 },
      stats: {},
      read: async () => ({ focusedWindowId: 1, windows: [{ windowId: 1, bounds: { width: 800, height: 400 } }] }),
      front: async () => true, guard: () => {},
      pointCheck: (tree, id, win, x, y) => { checked.push([id, x, y]); return blocked ? "旁边写着看视频，没点" : null; },
      call: async (method, params) => { clicks.push(params); },
      policy: { liveSpec: spec, run: async (m) => ({ ok: true, stdout: m.live === "frame" ? (m.round === 1 ? "click @10,20" : "done 好了") : "" }) },
      region: async (_, { rect }) => ({ ok: true, rect, pixels: { width: 80, height: 80, data: Buffer.alloc(80 * 80 * 3) } }),
    });
    assert.deepEqual(checked, [[1, 110, 70]]);
    assert.equal(clicks.length, blocked ? 0 : 1, out.text);
    if (blocked) {
      assert.equal(out.ok, false);
      assert.match(out.text, /看视频，没点/);
    }
  }
});

// 12-19 复审：逐帧盘面按键前也查键盘能不能收（对话框、正在输入的框），不能就停。
test("frames key presses check that the window can take keys first", async () => {
  const spec = checkLive({ feed: "frames", keys: ["left"] });
  for (const sheet of [false, true]) {
    const keys = [];
    const out = await playLive({
      args: { board: "100 50 80 80", seconds: 1 },
      state: { app: "test", windowId: 1 },
      stats: {},
      read: async () => ({ focusedWindowId: 1, windows: [{ windowId: 1, title: "盘", bounds: { width: 800, height: 400 } }], rows: sheet ? [{ role: "AXSheet" }] : [] }),
      front: async () => true, guard: () => {},
      call: async (method, params) => { if (method === "pressKey") keys.push(params.key); },
      policy: { liveSpec: spec, run: async (m) => ({ ok: true, stdout: m.live === "frame" ? (m.round === 1 ? "key left" : "done 好了") : "" }) },
      region: async (_, { rect, pixels }) => ({ ok: true, rect, pixels: { width: pixels, height: pixels, data: Buffer.alloc(pixels * pixels * 3) } }),
    });
    assert.deepEqual(keys, sheet ? [] : ["left"], out.text);
    if (sheet) assert.match(out.text, /窗口内容变了/);
  }
});

// 12-19 复审：逐帧交给包的像素有上限：包声明了 pixels 按最长边缩，没声明按 50 万点缩；缩了的带 scale。
test("frames: the frame handed to a pack is downscaled to its declared size or about 500k points", async () => {
  const { frameWidth, LIVE_FRAME_POINTS } = await import("../../internal/app/plugins/dsh-qiao-desktop/lib/live.js");
  assert.equal(frameWidth([0, 0, 400, 300], { pixels: null }), 400);
  const w = frameWidth([0, 0, 2000, 1500], {});
  assert.ok(w * Math.round(1500 * w / 2000) <= LIVE_FRAME_POINTS, String(w));
  assert.equal(frameWidth([0, 0, 2000, 1500], { pixels: 1000 }), 1000);
  assert.equal(frameWidth([0, 0, 1500, 2000], { pixels: 1000 }), 750);
  assert.equal(checkLive({ feed: "frames", click: ["left"], pixels: 4000 }), null);
  assert.equal(checkLive({ feed: "stream", keys: ["left"], pixels: 500 }), null);
  assert.equal(parseBoard("0 0 2048 2048", { feed: "frames", grid: "none" }), null, "frames boards above 4M points are refused");
  const spec = checkLive({ feed: "frames", click: ["left"] });
  const sent = [];
  await playLive({
    args: { board: "0 0 1600 1200", seconds: 1 },
    state: { app: "test", windowId: 1 },
    stats: {},
    read: async () => ({ focusedWindowId: 1, windows: [{ windowId: 1, title: "盘", bounds: { width: 1700, height: 1300 } }] }),
    front: async () => true, guard: () => {},
    call: async () => {},
    policy: { liveSpec: spec, run: async (m) => { if (m.live === "frame") sent.push(m); return { ok: true, stdout: "done 好了" }; } },
    region: async (_, { rect, pixels }) => ({ ok: true, rect, pixels: { width: pixels, height: Math.round(rect[3] * pixels / rect[2]), data: Buffer.alloc(pixels * Math.round(rect[3] * pixels / rect[2]) * 3) } }),
  });
  assert.equal(sent.length, 1);
  assert.ok(sent[0].pixels.width * sent[0].pixels.height <= LIVE_FRAME_POINTS);
  assert.ok(Math.abs(sent[0].scale - sent[0].pixels.width / 1600) < 1e-9);
});

// 12-20 实测：开发版实时通道（frames 喂法，当场写的程序也走这里）跑了 78 帧，一帧也没记下。
// 有动作、说话、结论、出错的帧都记，其余每 LIVE_LOG_EVERY 帧记一帧；盘面截图最多每 LIVE_SHOT_MS 存一张；收尾记一行 end。
test("frames: dev log records the board, reply and actions per frame, saves frame shots sparingly, and nothing without the loggers", async () => {
  const { LIVE_LOG_EVERY } = await import("../../internal/app/plugins/dsh-qiao-desktop/lib/live.js");
  const spec = checkLive({ feed: "frames", keys: ["left"], tick: 10 });
  const play = async (logs) => {
    let n = 0;
    return playLive({
      args: { board: "0 0 40 30", seconds: 1 },
      state: { app: "test", windowId: 1 },
      stats: {},
      read: async () => ({ focusedWindowId: 1, windows: [{ windowId: 1, title: "盘", bounds: { width: 100, height: 100 } }], rows: [] }),
      front: async () => true, guard: () => {},
      call: async () => {},
      // 第 3 帧按一下左键，第 25 帧做完，别的帧 wait。
      policy: { liveSpec: spec, run: async (m) => {
        if (m.live !== "frame") return { ok: true, stdout: "wait" };
        n += 1;
        return { ok: true, stdout: n === 3 ? "key left" : n === 25 ? "done 好了" : "wait" };
      } },
      region: async (_, { rect, pixels }) => ({ ok: true, rect, pixels: { width: pixels, height: Math.round(rect[3] * pixels / rect[2]), data: Buffer.alloc(pixels * Math.round(rect[3] * pixels / rect[2]) * 3, 7) } }),
      ...logs,
    });
  };
  const rows = [], shots = [];
  const out = await play({ liveLog: (r) => rows.push(r), frameLog: (f) => shots.push(f) });
  assert.equal(out.ok, true, out.text);
  const frames = rows.filter((r) => r.kind === "frame");
  const rounds = frames.map((r) => r.round);
  assert.ok(rounds.includes(1), "the first frame is logged");
  assert.ok(rounds.includes(3), "the frame with an action is logged");
  assert.ok(rounds.includes(LIVE_LOG_EVERY) && rounds.includes(2 * LIVE_LOG_EVERY), "quiet frames are sampled");
  assert.ok(rounds.includes(25), "the verdict frame is logged");
  assert.ok(!rounds.includes(2) && !rounds.includes(4), "other quiet frames are not");
  const act = frames.find((r) => r.round === 3);
  assert.deepEqual(act.rect, [0, 0, 40, 30]);
  assert.match(act.out, /key left/);
  assert.equal(act.acts.length, 1);
  assert.equal(frames.find((r) => r.round === 25).verdict.ok, true);
  const end = rows.find((r) => r.kind === "end");
  assert.equal(end.feed, "frames");
  assert.equal(end.rounds, 25);
  // 截图：第一帧一张，之后一秒内不再存，结论那帧一定存。
  assert.ok(shots.length >= 2 && shots.length < frames.length, String(shots.length));
  assert.equal(shots[0].round, 1);
  assert.equal(shots.at(-1).round, 25);
  assert.equal(shots[0].raw.channels, 3);
  assert.equal(shots[0].raw.data.length, shots[0].raw.width * shots[0].raw.height * 3);
  // 生产、无痕：不给记录器，什么都不记，照常做完。
  const quiet = await play({});
  assert.equal(quiet.ok, true, quiet.text);
});
