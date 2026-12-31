// 开局和交接（lib/start-prep.js、lib/live.js 的 waiting、solver-packs/snake/lines.mjs）：照 12-22 一次真机没玩成的样子造的假盘。
// 遮罩开局、第一步就开了局按钮没了、死了重开（点完还停在开始画面上）、只给范围和行列。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { checkLive } from "../../internal/app/plugins/dsh-qiao-desktop/lib/solvers.js";
import { afterStep, RESTART_MAX } from "../../internal/app/plugins/dsh-qiao-desktop/lib/start-prep.js";
import { step as snake } from "./solver-packs/snake/main.mjs";
import { lineGrid, readLines, targetKeeper } from "./solver-packs/snake/lines.mjs";

const PLUGIN = join(import.meta.dirname, "../../internal/app/plugins/dsh-qiao-desktop");
const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
const STREAM = checkLive(JSON.parse(await readFile(new URL("./solver-packs/snake/solver.json", import.meta.url), "utf8")).match.live);

const W = 600, H = 520, X = 100, Y = 60, P = 20, N = 20;
const BASE = [7, 8, 12], LINE = [22, 23, 27], FRAME = [33, 35, 39], PAGE = [10, 12, 16];
const HEAD = [34, 197, 94];
/** 一种底色、细线分格的盘，外面一圈框；snake 头在前、越往尾越淡；food 是一块杂色图案。cover："start" | "over" 盖着半透明的层、字和按钮。 */
function picture({ body, food, cover = null, lines = true }) {
  const data = Buffer.alloc(W * H * 3);
  const fill = (x, y, w, h, rgb) => { for (let j = Math.max(0, y); j < Math.min(H, y + h); j++) for (let i = Math.max(0, x); i < Math.min(W, x + w); i++) data.set(rgb, (j * W + i) * 3); };
  fill(0, 0, W, H, PAGE);
  fill(X - 11, Y - 11, N * P + 22, N * P + 31, FRAME);
  fill(X, Y, N * P, N * P, BASE);
  if (lines) for (let k = 1; k < N; k++) { fill(X + k * P - 1, Y, 2, N * P, LINE); fill(X, Y + k * P - 1, N * P, 2, LINE); }
  body.forEach((c, i) => {
    const f = 1 - (0.4 * i) / Math.max(1, body.length - 1);
    fill(X + (c % N) * P + 2, Y + Math.floor(c / N) * P + 2, P - 4, P - 4, HEAD.map((v, k) => Math.round(BASE[k] + (v - BASE[k]) * f)));
  });
  const fx = X + (food % N) * P, fy = Y + Math.floor(food / N) * P;
  fill(fx + 3, fy + 3, 7, 14, [240, 120, 190]);
  fill(fx + 10, fy + 3, 7, 14, [90, 190, 235]);
  if (cover) {
    for (let y = Y; y < Y + N * P; y++) for (let x = X; x < X + N * P; x++) { const i = (y * W + x) * 3; for (let k = 0; k < 3; k++) data[i + k] = Math.round(data[i + k] * 0.4); }
    for (let i = 0; i < 6; i++) fill(X + 150 + i * 17, Y + 160, 12, 14, [240, 240, 240]);
    fill(X + 142, Y + 196, 116, 48, HEAD);
    for (let i = 0; i < 4; i++) fill(X + 170 + i * 15, Y + 212, 11, 13, [250, 250, 250]);
  }
  return { width: W, height: H, channels: 3, data };
}
const BODY = [185, 184, 183];

test("line grid: measured under the dimmed start layer; the frame and its padding are not a row; what's in the cells is read only when nothing covers them", () => {
  for (const cover of ["start", null]) {
    const geo = lineGrid(picture({ body: BODY, food: 66, cover }));
    assert.deepEqual([geo?.rows, geo?.cols], [N, N], String(cover));
    geo.rect.forEach((v, i) => assert.ok(Math.abs(v - [X, Y, N * P, N * P][i]) <= 2, geo.rect.join()));
    const seen = readLines(picture({ body: BODY, food: 66, cover }), geo);
    if (cover) assert.match(seen.why, /盖着/);
    else {
      assert.deepEqual([...seen.path].sort(), [...BODY].sort());
      assert.equal(seen.head, 185);
      assert.equal(seen.point, 66);
    }
  }
  assert.equal(lineGrid({ width: W, height: H, channels: 3, data: Buffer.alloc(W * H * 3, 30) }), null);
});

test("the target keeps being the target when its picture changes: a lone odd cell counts, one the chain has reached does not", () => {
  const keep = targetKeeper(5);
  assert.deepEqual(keep(["SSS..", "....?"]), ["SSS..", "....F"]);
  assert.deepEqual(keep(["SSS..", "....F"]), ["SSS..", "....F"]);
  // 链旁边一格认不准、别处没有：不当目标。
  assert.deepEqual(keep(["SSS?.", "....."]), ["SSS?.", "....."]);
  // 新的目标正好和链一个颜色：单独一格照样是目标。
  assert.deepEqual(keep(["SSS..", "....S"]), ["SSS..", "....F"]);
});

test("after a start step: the button is gone → started; another start screen → look again", () => {
  const mat = (...b) => ({ buttons: b, controls: new Map(b.map((x) => [x, {}])) });
  assert.equal(afterStep({ before: mat("开始", "设置"), after: mat("设置"), next: { click: "开始" } }), "started");
  assert.equal(afterStep({ before: mat("开始"), after: mat("开始"), next: { click: "开始" } }), "next");
  assert.equal(afterStep({ before: mat("再来"), after: mat("开始"), next: null }), "again");
  assert.equal(afterStep({ before: mat("再来"), after: mat("开始"), next: { key: "space" } }), "next");
  assert.equal(afterStep({ before: mat("开始"), after: mat(), next: { key: "up" } }), "started");
  assert.equal(afterStep({ before: mat("开始"), after: mat(), next: null }), "next");
});

/**
 * 网页里的小游戏：over（结束了，「再来」）→ ready（盖着，空格或「开始」）→ play（自己走，每 tick 毫秒一格，撞墙就回 over）。
 * 读界面、截图、问模型都按真机的量级花时间。
 */
function game({ phase = "ready", reply, tick = 130, body = BODY, dieAt = Infinity, board = "auto", prepare = true, readMs = 40 } = {}) {
  const g = { phase, body: body.slice(), food: 66, dir: 1, want: null, keys: [], clicks: [], asked: 0, logs: [], setups: [], startedAt: null, firstKeyMs: null, eaten: 0, steps: 0, deaths: 0, orders: [] };
  let last = 0;
  const advance = () => {
    if (g.phase !== "play") return;
    while (performance.now() - last >= tick) {
      last += tick;
      if (g.want != null && g.want !== -g.dir) g.dir = g.want;
      const h = g.body[0], c = h % N, r = Math.floor(h / N);
      const next = g.dir === 1 ? (c + 1 < N ? h + 1 : -1) : g.dir === -1 ? (c ? h - 1 : -1) : g.dir === N ? (r + 1 < N ? h + N : -1) : (r ? h - N : -1);
      g.steps += 1;
      if (next < 0 || g.body.slice(0, -1).includes(next) || g.steps >= dieAt) { g.phase = "over"; g.deaths += 1; return; }
      g.body.unshift(next);
      if (next === g.food) { g.eaten += 1; g.food = [350, 25, 205, 390, 130][g.eaten % 5]; } else g.body.pop();
    }
  };
  const reset = () => { g.body = body.slice(); g.dir = 1; g.want = null; g.steps = 0; };
  const play = () => { g.phase = "play"; last = performance.now(); g.startedAt = last; };
  const bounds = { x: 0, y: 0, width: W, height: H };
  const tree = () => ['- AXWindow "练习页"', '  - AXGroup subrole=AXLandmarkMain', '    - AXStaticText "方向键移动" bounds=[250,485,100,16]',
    ...(g.phase === "over" ? ['    - AXStaticText "这一局没了" bounds=[260,200,80,20]', '    - [21] AXButton "再来" bounds=[242,256,116,48]', '    - [22] AXButton "发给朋友" bounds=[370,256,80,48]'] : []),
    ...(g.phase === "ready" ? ['    - AXStaticText "按空格或点一下" bounds=[250,220,100,20]', '    - [29] AXButton "开始" bounds=[242,256,116,48]'] : [])].join("\n");
  let snap = 0;
  const call = async (method, p) => {
    if (method === "getApp") return { appHandle: "demo", name: "demo", running: true };
    if (method === "activate" || method === "show") return { dispatched: true, windowId: "w", foregroundChanged: false };
    if (method === "getState") { await sleep(readMs); advance(); return { appHandle: "demo", focusedWindowId: "w", snapshotId: "s" + ++snap, windows: [{ windowId: "w", title: "练习页", bounds }], tree: tree() }; }
    if (method === "pressKey") {
      await sleep(5);
      advance();
      g.keys.push(p.key);
      if (g.phase === "ready" && p.key === "space") { g.orders.push("start"); play(); }
      else if (g.phase === "play") {
        if (g.firstKeyMs == null) g.firstKeyMs = performance.now() - g.startedAt;
        g.want = { up: -N, down: N, left: -1, right: 1 }[p.key] ?? g.want;
      }
      return { dispatched: true };
    }
    if (method === "click" || method === "invoke") {
      advance();
      g.clicks.push(String(p.elementId));
      if (g.phase === "over" && String(p.elementId) === "21") { reset(); g.phase = "ready"; }
      else if (g.phase === "ready" && String(p.elementId) === "29") play();
      return { dispatched: true };
    }
    throw Error(method);
  };
  const shotOf = ([x, y, w, h]) => {
    advance();
    const all = picture({ body: g.body, food: g.food, cover: g.phase === "play" ? null : "start" });
    const data = Buffer.alloc(w * h * 3);
    for (let j = 0; j < h; j++) all.data.copy(data, j * w * 3, ((y + j) * W + x) * 3, ((y + j) * W + x + w) * 3);
    return { width: w, height: h, channels: 3, data };
  };
  g.deps = {
    turn: 5, call, planSees: () => false, sleep: (ms) => sleep(ms),
    plan: { async text() { g.asked += 1; await sleep(20); return JSON.stringify(typeof reply === "function" ? reply(g) : reply); }, async *lines() {} },
    timing: (l) => g.logs.push(l),
    region: async (_, { rect, pixels }) => { await sleep(15); return { ok: true, rect, scale: 1, pixels: pixels === rect[2] ? shotOf(rect) : null }; },
    live: async (_, req, feed, signal) => {
      await sleep(25);
      const { b, rows, cols, classes } = req.grid;
      const until = performance.now() + req.seconds * 1000;
      while (performance.now() < until && !signal.aborted) {
        const px = shotOf(req.rect);
        const out = [];
        for (let r = 0; r < rows; r++) {
          let s = "";
          for (let c = 0; c < cols; c++) {
            const votes = {};
            for (const oy of [-0.2, 0, 0.2]) for (const ox of [-0.2, 0, 0.2]) {
              const i = (Math.floor(b[1] + ((r + 0.5 + oy) * b[3]) / rows) * px.width + Math.floor(b[0] + ((c + 0.5 + ox) * b[2]) / cols)) * 3;
              let best = null, bd = 3601;
              for (const k of classes) { const d = [0, 1, 2].reduce((a, n) => a + (px.data[i + n] - k.rgb[n]) ** 2, 0); if (d < bd) { bd = d; best = k.k; } }
              if (best) votes[best] = (votes[best] ?? 0) + 1;
            }
            const top = Object.entries(votes).sort((a, z) => z[1] - a[1])[0];
            s += top && top[1] >= 5 ? top[0] : "?";
          }
          out.push(s);
        }
        if (feed({ t: performance.now(), grid: { rows: out }, cap: 8, ms: 1 })) break;
        await sleep(25);
      }
      return { ok: true, done: "seconds" };
    },
    policy: { liveSpec: prepare ? STREAM : { ...STREAM, prepare: undefined }, run: async (m) => {
      if (m.live === "setup") { g.setups.push(m.waiting ? "waiting" : "started"); g.orders.push(m.waiting ? "measure" : "look"); }
      return { ok: true, stdout: snake(m) };
    } },
  };
  g.run = (state = createAgentState(), extra = {}) => createRunner(g.deps).run(state, { op: "task", app: "demo", goal: "玩一局", policy: "solver x", board, seconds: 3, ...extra });
  return g;
}
const READY = { state: "未开局", realtime: true, start: [{ key: "space" }, { click: "开始" }], keys: ["up", "down", "left", "right"], note: "按空格或点一下" };

test("start layer: the board is measured first, then the start key; the button the next step names being gone means started, not failed; the first key lands quickly", async (t) => {
  const g = game({ reply: READY });
  const out = await g.run();
  assert.equal(out.ok, true, out.text + "\n" + g.logs.join("\n"));
  assert.deepEqual(g.clicks, [], "the second step is not needed any more");
  assert.equal(g.keys.filter((k) => k === "space").length, 1);
  assert.deepEqual(g.orders.slice(0, 3), ["measure", "start", "look"], g.orders.join());
  assert.ok(g.keys.length >= 3 && g.eaten >= 1, `按键 ${g.keys.join()} 吃到 ${g.eaten}`);
  const line = g.logs.find((l) => /^live start /.test(l));
  assert.ok(line, g.logs.join("\n"));
  const ms = JSON.parse(line.slice("live start ".length));
  t.diagnostic(line);
  assert.ok(ms.firstKeyMs <= 600, line);
  assert.equal(g.deaths, 0, out.text);
});

test("ended before the program ever did anything: the host restarts by itself (the restart lands on another start screen first)", async () => {
  const reply = (g) => (g.phase === "over" ? { state: "已结束", realtime: true, start: [{ click: "再来" }], keys: ["up"], note: "点再来" } : READY);
  const g = game({ phase: "over", reply });
  const out = await g.run();
  assert.equal(out.ok, true, out.text + "\n" + g.logs.join("\n"));
  assert.deepEqual(g.clicks, ["21"]);
  assert.equal(g.asked, 2);
  assert.ok(g.keys.length >= 3, g.keys.join());
});

test("the program really played a game and it ended: not restarted; asked explicitly for another one, it is", async () => {
  let again = false;
  const reply = (g) => (g.phase === "over" ? { state: "已结束", start: [{ click: "再来" }, { key: "space" }], again, note: "点再来" } : READY);
  const g = game({ reply, dieAt: 9 });
  const state = createAgentState();
  const first = await g.run(state);
  assert.ok(g.keys.length >= 2, g.keys.join());
  assert.match(first.text, /已经结束了，还是还在进行[\s\S]*不要自行重开/);
  assert.equal(g.clicks.length, 0);
  state.recovery = null;
  const second = await g.run(state);
  assert.match(second.text, /已经结束，没有重新开始/);
  assert.equal(g.clicks.length, 0);
  again = true;
  await g.run(state);
  assert.deepEqual(g.clicks, ["21"]);
});

test("it keeps ending before the program can act: restarted a few times at most, then reported", async () => {
  const reply = (g) => (g.phase === "over" ? { state: "已结束", start: [{ click: "再来" }, { key: "space" }], note: "点再来" } : READY);
  const g = game({ reply, dieAt: 1, tick: 30 });
  const out = await g.run();
  assert.equal(out.ok, false);
  assert.ok(g.clicks.length >= 1 && g.clicks.length <= RESTART_MAX, g.clicks.join());
});

test("only the area and rows × columns, a bit off the real board: colors are measured; what's missing is said when it can't be", async () => {
  const g = game({ reply: READY, board: `${X - 8} ${Y - 7} 415 415 20 20` });
  const out = await g.run();
  assert.equal(out.ok, true, out.text + "\n" + g.logs.join("\n"));
  assert.ok(g.keys.length >= 3, g.keys.join());
  // 直接问解法：颜色写了一半、写错了、行列对不上，各说各的。
  const shot = (o) => { const p = picture({ body: BODY, food: 66, ...o }); return { rect: [0, 0, W, H], width: W, height: H, data: p.data.toString("base64") }; };
  const ask = (m) => { let out = ""; for (let n = 1; n <= 7 && !/^(start|stuck|fail)/m.test(out); n++) out = snake({ live: "setup", n, board: { w: W, h: H }, extra: "", ...m }); return out; };
  assert.match(ask({ rows: 20, cols: 20, extra: "101010 00ff00", shot: shot({}) }), /只写了 2 组颜色/);
  assert.match(ask({ rows: 20, cols: 20, extra: "101010 绿 ff0000", shot: shot({}) }), /「绿」不是六位 RGB/);
  assert.match(ask({ rows: 13, cols: 9, shot: shot({}) }), /没量出 13 行 9 列/);
  assert.match(ask({ shot: shot({ cover: "start" }) }), /盖着/);
  assert.match(ask({ shot: shot({}) }), /^start /m);
});

test("a pack that can't measure ahead: the host starts first and hands over, same as before", async () => {
  const g = game({ reply: READY, prepare: false });
  const out = await g.run();
  assert.equal(out.ok, true, out.text + "\n" + g.logs.join("\n"));
  assert.ok(!g.setups.includes("waiting"));
  assert.deepEqual(g.clicks, []);
  assert.ok(g.keys.length >= 3, g.keys.join());
});

/** 只有字和按钮的界面：buttons、texts 按 g.phase 给，onClick 改 phase；sheet 为真时窗口上弹出对话框。程序那边一直认不出盘面。 */
function ui({ reply, buttons, texts = () => [], onClick, turn = 5, prog = null, sheet = () => false, group = "AXGroup" }) {
  const g = { clicked: [], keys: [], asked: 0, logs: [], phase: "a" }; const bounds = { x: 0, y: 0, width: W, height: H }; let snap = 0, ids = new Map();
  const idOf = (n) => { if (!ids.has(n)) ids.set(n, 20 + ids.size); return ids.get(n); };
  const tree = () => ['- AXWindow "页面"', '  - AXGroup subrole=AXLandmarkMain', ...texts(g).map((t, i) => `    - AXStaticText "${t}" bounds=[60,${40 + i * 24},120,16]`), ...buttons(g).map((b, i) => `    - [${idOf(b)}] AXButton "${b}" bounds=[${250 + (i % 3) * 110},${200 + Math.floor(i / 3) * 60},100,40]`), ...(sheet(g) ? ['  - [90] AXSheet "提示"', '    - [91] AXButton "登录" bounds=[260,300,80,30]'] : [])].join("\n");
  const px = { width: W, height: H, channels: 3, data: Buffer.alloc(W * H * 3, 30) };
  const call = async (m, p) => {
    if (m === "getApp") return { appHandle: "demo", name: "demo", running: true };
    if (m === "activate" || m === "show") return { dispatched: true, windowId: "w", foregroundChanged: false };
    if (m === "getState") return { appHandle: "demo", focusedWindowId: "w", snapshotId: "s" + ++snap, windows: [{ windowId: "w", title: "页面", bounds }], tree: tree() };
    if (m === "pressKey") { g.keys.push(p.key); onClick?.(g, "key:" + p.key); return { dispatched: true }; }
    if (m === "click" || m === "invoke") { const n = [...ids].find(([, v]) => String(v) === String(p.elementId))?.[0] ?? `#${p.elementId ?? "位置"}`; g.clicked.push(n); onClick?.(g, n); return { dispatched: true }; }
    return { dispatched: true };
  };
  g.deps = { turn, call, planSees: () => false, sleep: (ms) => sleep(Math.min(ms, 5)), plan: { async text() { g.asked += 1; return JSON.stringify(reply(g)); }, async *lines() {} }, timing: (l) => g.logs.push(l),
    region: async (_, { rect }) => ({ ok: true, rect, scale: 1, pixels: rect.join() === [0, 0, W, H].join() ? px : { width: rect[2], height: rect[3], channels: 3, data: Buffer.alloc(rect[2] * rect[3] * 3, 30) } }), live: async () => ({ ok: true, done: "seconds" }),
    policy: { liveSpec: STREAM, run: async (m) => ({ ok: true, stdout: prog ? prog(m, g) : m.waiting ? "note {}" : "stuck 没看到盘面" }) } };
  g.run = (state, extra = {}) => createRunner(g.deps).run(state, { op: "task", app: "demo", goal: "玩一局", policy: "solver x", board: "auto", seconds: 1, ...extra });
  return g;
}
const PAUSED = { texts: () => ["已暂停", "分数 860"], buttons: () => ["继续", "重新开始"] };

test("a paused game is never thrown away: with a way to continue on screen, the host won't take the step that starts over, whatever the model says", async () => {
  for (const [name, reply, opt] of [
    ["说已结束", { state: "已结束", start: [{ click: "重新开始" }] }, PAUSED],
    ["说未开局", { state: "未开局", start: [{ click: "重新开始" }] }, PAUSED],
    ["说未开局，按 r", { state: "未开局", start: [{ key: "r" }] }, PAUSED],
    ["把重开标成继续", { state: "进行中", start: [{ click: "重新开始" }], resume: "重新开始" }, PAUSED],
    ["主菜单只有继续和开始", { state: "未开局", start: [{ click: "开始游戏" }] }, { buttons: () => ["继续游戏", "开始游戏"] }],
    ["名字认不出，快模型标了", { state: "已结束", start: [{ click: "新的挑战" }], resume: "回到刚才" }, { buttons: () => ["回到刚才", "新的挑战"] }],
  ]) {
    const g = ui({ reply: () => ({ realtime: true, note: "", ...reply }), ...opt });
    const out = await g.run(createAgentState());
    assert.deepEqual([...g.clicked, ...g.keys], [], name);
    if (reply.state !== "进行中") assert.match(out.text, /还能接着玩[\s\S]*问用户/, name);
  }
});

test("a paused game: only the continue button is pressed; a toolbar that always shows start, continue and restart still starts", async () => {
  const paused = ui({ reply: () => ({ state: "进行中", realtime: true, start: [{ click: "继续" }], resume: "继续", note: "" }), texts: () => ["已暂停"], buttons: (g) => (g.phase === "a" ? ["继续", "重新开始"] : ["暂停"]), onClick: (g) => { g.phase = "b"; } });
  await paused.run(createAgentState());
  assert.deepEqual(paused.clicked, ["继续"]);
  const bar = ui({ reply: (g) => (g.phase === "a" ? { state: "未开局", realtime: true, start: [{ click: "开始" }], note: "" } : { state: "进行中", realtime: true, start: [], note: "" }), texts: (g) => [g.phase === "a" ? "准备好了" : "分数 0"], buttons: (g) => (g.phase === "a" ? ["开始", "继续", "重来"] : ["继续", "重来"]), onClick: (g) => { g.phase = "b"; } });
  await bar.run(createAgentState());
  assert.equal(bar.clicked[0], "开始", bar.logs.join("\n"));
});

test("the start prompt: paused counts as in progress, and sign-in, top-up, download, share, authorize buttons are not ways to start", async () => {
  const { START_SYSTEM } = await import(join(PLUGIN, "lib/start-prep.js"));
  assert.match(START_SYSTEM, /暂停着的算 进行中/);
  for (const w of ["登录", "充值", "会员", "下载", "领取", "分享", "授权"]) assert.ok(START_SYSTEM.includes(w), w);
});

test("every step is checked on the screen just read: a dialog or an ad that shows up after the first step stops the second", async () => {
  for (const second of [{ click: "开始" }, { key: "space" }]) {
    const g = ui({ reply: () => ({ state: "已结束", realtime: true, start: [{ click: "再来" }, second], note: "" }), buttons: () => ["再来", "x", "开始"], sheet: (g) => g.phase === "b", onClick: (g) => { g.phase = "b"; } });
    const out = await g.run(createAgentState());
    assert.deepEqual([...g.clicked, ...g.keys], ["再来"], out.text);
    assert.match(out.text, /对话框/);
  }
  const g = ui({ reply: () => ({ state: "已结束", realtime: true, start: [{ click: "再来" }, { click: "开始" }], note: "" }), buttons: (g) => ["再来", g.phase === "b" ? "看广告翻倍" : "x", "开始"], onClick: (g) => { g.phase = "b"; } });
  const out = await g.run(createAgentState());
  assert.deepEqual(g.clicked, ["再来"], out.text);
  assert.match(out.text, /像是广告/);
});

test("a pause button that shows up while playing is not reported as the end of the game", async () => {
  const g = game({ reply: READY });
  const call = g.deps.call;
  g.deps.call = async (m, p) => { const r = await call(m, p); if (m === "getState" && g.phase === "play" && performance.now() - g.startedAt > 600) r.tree += '\n    - [40] AXButton "暂停" bounds=[520,70,60,30]'; return r; };
  const out = await g.run();
  assert.equal(g.deaths, 0);
  assert.match(out.text, /已经结束了，还是还在进行/);
  assert.doesNotMatch(out.text, /可能已经结束/);
});

test("the program never acts: opened by the host RESTART_MAX times at most in one request, however often it is handed over", async () => {
  for (const state of ["已结束", "未开局"]) for (const swap of [false, true]) {
    const name = (g) => (g.phase === "a" ? "下一页" : "上一页");
    const g = ui({ reply: (g) => ({ state, realtime: true, start: [{ click: name(g) }], note: "" }), buttons: (g) => (swap ? [name(g)] : ["下一页", "上一页"]), onClick: (g) => { g.phase = g.phase === "a" ? "b" : "a"; } });
    const s = createAgentState();
    let out = null;
    for (let i = 0; i < 5; i++) { s.recovery = null; out = await g.run(s); }
    // 按钮一直不变的，没认出盘面两次就由失败后的锁拦下了；每次都变的才走到次数上限。
    assert.ok(g.clicked.length >= 1 && g.clicked.length <= RESTART_MAX, `${state} ${swap} ${g.clicked.join()}`);
    if (swap) assert.equal(g.clicked.length, RESTART_MAX);
    if (swap) assert.match(out.text, /已经自动开过 3 次/);
    const n = g.clicked.length;
    g.deps.turn = 6;
    s.recovery = null;
    await g.run(s);
    assert.ok(g.clicked.length > n && g.clicked.length <= n + RESTART_MAX, "新的请求从头记");
  }
});
