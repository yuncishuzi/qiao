import { test } from "node:test";
import assert from "node:assert/strict";
// solver-packs/snake 对着真机记录和闭环模型回归（12-20 一次真机运行：只发出 3 个键，转弯晚两格，最后撞墙）。
// 那次的画面：一格一格走、每格 200 ms，画面是平滑动画——尾巴那格先消失、约 70 ms 后头那格才出现，
// 链长在 2、3 格之间来回跳；宿主每次按键前读一遍界面，读得慢（约 100 ms）时新的一帧已经到了，这个决定作废、拿新帧再问。
import { step } from "./solver-packs/snake/main.mjs";
import { choose, steer } from "./solver-packs/snake/track.mjs";
import { liveClock } from "../../internal/app/plugins/dsh-qiao-desktop/lib/live-clock.js";
import { parseReply } from "../../internal/app/plugins/dsh-qiao-desktop/lib/live.js";
import { edgeWrapWatch } from "../../internal/app/plugins/dsh-qiao-desktop/lib/grid-boundary.js";

const W = 15, H = 16, SPEC = { keys: ["up", "down", "left", "right"] };
const setup = () => step({ live: "setup", n: 1, board: { w: 300, h: 320 }, rows: H, cols: W, extra: "101010 00ff00 ff0000", started: true, shot: null });
const gridOf = (cells, food) => {
  const g = Array(W * H).fill(".");
  for (const p of cells) g[p] = "S";
  if (food >= 0 && g[food] === ".") g[food] = "F";
  return g.join("").match(new RegExp(`.{${W}}`, "g"));
};
const at = (p) => `${Math.floor(p / W)},${p % W}`;

// 真机记录的第一局，只留画面有变化的帧：[帧时间（ms，相对开头）, 链格, 这一帧的决定宿主真按出去了的键]。点一直在 151（第 10 行第 1 列）。
// 开局准备按过 up，链在第 7 列往上走时交给包；最后一帧之后头出了第 0 列。
const RECORD = [
  [0, "172,187"], [68, "157,172,187"], [201, "157,172"], [268, "142,157,172"], [400, "142,157"], [468, "127,142,157"],
  [601, "127,142"], [668, "112,127,142", "left"], [801, "112,127"], [868, "97,112,127"], [1000, "97,112"], [1068, "96,97,112"],
  [1200, "96,97"], [1268, "95,96,97"], [1400, "95,96"], [1467, "94,95,96"], [1601, "94,95"], [1668, "93,94,95"],
  [1800, "93,94"], [1868, "92,93,94", "down"], [2001, "92,93"], [2067, "92,93,107"], [2201, "92,107"], [2268, "92,107,122"],
  [2434, "107,122"], [2468, "107,122,137"], [2634, "122,137"], [2667, "122,137,152"], [2834, "137,152"], [2868, "137,152,167", "left"],
  [3034, "152,167"], [3068, "152,167,182"], [3212, "167,182"], [3268, "167,181,182"], [3434, "181,182"], [3468, "180,181,182"],
  [3601, "180,181"],
];

test("recorded run: a key the host did not press is asked again on the next frame, the lead covers the slower turns, and the last turn is never given up", () => {
  // 照记录开环重放：只有记录里真按出去的键算按了（游戏照记录那样走），别的回 sent ok:false（宿主作废了）
  setup();
  const clock = liveClock();
  let outcome = null;
  const rows = [];
  for (const [i, [dt, cells, pressed]] of RECORD.entries()) {
    const t = 10000 + dt;
    clock.frame(t);
    const msg = { live: "frame", round: i + 1, t, rows: gridOf(cells.split(",").map(Number), 151), cap: 9, ms: 0.1, now: t + 12, ...(outcome ? { sent: outcome } : {}), clock: clock.view(), then: 3 };
    outcome = null;
    const out = step(msg);
    const reply = parseReply(out, { mode: "stream", spec: SPEC });
    assert.ok(reply, out);
    for (const m of reply.marks) m.tick != null ? clock.tick(m.tick) : clock.seen(m.seen, m.t);
    clock.expire(t);
    const key = reply.acts[0]?.key ?? null;
    if (key && key === pressed) { clock.sent(key, t); outcome = { key, ok: true, t, at: t + 15 }; }
    else if (key) outcome = { key, ok: false, t };
    rows.push({ dt, head: cells.split(",").map(Number), key, dropped: !!key && key !== pressed, lead: reply.note.lead, hostLead: clock.view().lead });
  }
  // 作废的决定：下一帧照样回键，不等头换格（原来要等下一格，记录里 10 个决定只按出去 3 个，每次晚一格）
  for (let i = 0; i + 1 < rows.length; i++) if (rows[i].dropped) assert.ok(rows[i + 1].key, `${rows[i].dt} 作废后下一帧没有再要键`);
  // 两次转弯一次晚 1 步、一次晚 2 步生效：宿主的估计掉回 0，包按晚的那次提前 1 步
  const afterDown = rows.find((r) => r.dt === 2268);
  assert.equal(afterDown.hostLead, 0);
  assert.equal(afterDown.lead, 1);
  // 头到第 9 行（点在第 10 行左边一格）就要往左：提前一步按（记录里这一帧没按，第 11 行才按出去）
  assert.equal(rows.find((r) => r.dt === 2468).key, "left");
  // 转到第 12 行往左走、离墙一格：每一帧都要往上（记录里两次都被作废，之后一个键都没有，出了第 0 列）
  const last = rows.filter((r) => r.dt >= 3268);
  assert.ok(last.every((r) => r.key === "up"), JSON.stringify(last));
});

/**
 * 闭环模型：游戏一格 200 ms，按键在换格那一刻之前到才算这一格（同一格里只认最后一个、掉头不认），
 * 画面平滑——换格后 80 ms 尾巴那格才消失、147 ms 头那格才出现（每 5 格有一帧头先是认不准的 ?）；吃到点马上换地方。
 * 宿主照 lib/live.js：一次处理一帧，忙时新帧留最新的、旧的捎上；回了键先读界面再按，读的时候来了格子不一样的新帧就作废、拿新帧再问（一样的照按）；
 * 读界面平时约 100 ms，最后一次按键之后读过、300 ms 内直接用上一次的（lib/run.js 的 readReuse；读是按键不到 100 ms 就开始的只用 60 ms）；
 * 按键 45～65 ms，按的过程中某一刻游戏收到。不模拟备用键（then）。
 */
function simulate({ seed, food, seconds = 20 }) {
  let rand = seed;
  const rnd = () => (rand = (1664525 * rand + 1013904223) >>> 0) / 2 ** 32;
  const delta = { up: -W, down: W, left: -1, right: 1 }, P = 200, FRAME = 1000 / 30;
  let body = [172, 187, 202], before = body, dir = -W, last = rnd() * P - P, dead = null, ate = 0, firstAte = null, steps = 0;
  const inbox = [];
  const move = (L) => {
    let want = dir;
    while (inbox.length && inbox[0].at <= L) { const d = delta[inbox.shift().key]; if (d !== -dir) want = d; }
    dir = want;
    const head = body[0] + dir;
    if (head < 0 || head >= W * H || (Math.abs(dir) === 1 && Math.floor(head / W) !== Math.floor(body[0] / W)) || body.slice(0, -1).includes(head)) return void (dead = { at: L, body: [head, ...body].map(at) });
    before = body;
    body = [head, ...body];
    if (head === food) {
      ate++;
      firstAte ??= L;
      do food = Math.floor(rnd() * W * H); while (body.includes(food));
    } else body.pop();
    last = L;
    steps++;
  };
  const render = (t) => {
    const age = t - last;
    const shown = age < 80 ? before : age < 147 ? body.slice(1) : body;
    const g = gridOf(shown, food).join("").split("");
    if (age >= 147 && age < 147 + FRAME && steps % 5 === 0) g[body[0]] = "?";
    return g.join("").match(new RegExp(`.{${W}}`, "g"));
  };
  setup();
  const clock = liveClock();
  const times = [];
  for (let t = FRAME * rnd(); t < seconds * 1000; t += FRAME) times.push(t);
  let fi = 0, pending = null, backlog = [], now = 0, round = 0, outcome = null, lastInput = -Infinity, cache = null, acted = 0;
  const advance = (until) => {
    while (fi < times.length && times[fi] <= until && !dead) {
      const t = times[fi++];
      while (last + P <= t && !dead) move(last + P);
      if (dead) return;
      if (pending) { backlog.push(pending); if (backlog.length > 8) backlog.shift(); }
      pending = { t, rows: render(t) };
    }
    while (last + P <= until && !dead) move(last + P);
  };
  const read = () => {
    if (cache && cache.input === lastInput && now - cache.at <= (cache.started - lastInput < 100 ? 60 : 300)) return 0;
    const cost = 90 + rnd() * 20;
    cache = { at: now + cost, started: now, input: lastInput };
    return cost;
  };
  const pick = (f) => ({ t: f.t, rows: f.rows, cap: 9, ms: 0.1, now: f.t + 12 });
  while (!dead && now < seconds * 1000) {
    advance(now);
    if (dead) break;
    if (!pending) { now = fi < times.length ? times[fi] : seconds * 1000; continue; }
    const frame = pending, older = backlog;
    pending = null;
    backlog = [];
    for (const f of older) clock.frame(f.t);
    clock.frame(frame.t);
    const out = step({ live: "frame", round: ++round, ...pick(frame), ...(older.length ? { frames: older.map(pick) } : {}), ...(outcome ? { sent: outcome } : {}), clock: clock.view(), then: 3 });
    outcome = null;
    const reply = parseReply(out, { mode: "stream", spec: SPEC });
    assert.ok(reply && !reply.verdict, out);
    for (const m of reply.marks) m.tick != null ? clock.tick(m.tick) : m.forget ? clock.forget(m.forget) : clock.seen(m.seen, m.t);
    clock.expire(frame.t);
    now = Math.max(now, frame.t + 12) + 1;
    const key = reply.acts[0]?.key;
    if (!key) continue;
    now += read();
    advance(now);
    if (dead) break;
    if ([...backlog, pending].some((f) => f && f.rows.join() !== frame.rows.join())) { outcome = { key, ok: false, t: frame.t }; continue; }
    lastInput = now;
    acted++;
    outcome = { key, ok: true, t: frame.t, at: now };
    const dispatch = 45 + rnd() * 20;
    inbox.push({ at: now + dispatch * rnd(), key });
    clock.sent(key, frame.t);
    now += dispatch;
  }
  return { dead, ate, firstAte, acted };
}

test("closed loop like the recorded run: tail-first animation, slow host reads, 1-or-2-step key latency — no crash, food reached", (t) => {
  // 两个开局都照记录：第 7 列往上走；点在第 10 行第 1 列（第一局）或第 4 行第 5 列（第二局）
  for (const food of [151, 65]) for (let seed = 1; seed <= 6; seed++) {
    const r = simulate({ seed, food });
    const name = `点 ${at(food)} 种子 ${seed}`;
    assert.equal(r.dead, null, `${name} 撞了：${JSON.stringify(r)}`);
    assert.ok(r.firstAte != null && r.firstAte < 3000, `${name} 3 秒内没吃到第一个：${JSON.stringify(r)}`);
    assert.ok(r.ate >= 5, `${name} 20 秒只吃到 ${r.ate} 个`);
    t.diagnostic(`${name}：吃 ${r.ate}，按键 ${r.acted}`);
  }
});

// 真机第二次运行（v9）两局的最后一段：[轮次, 点, 链格]，只留画面有变化、没有 ? 的帧。
// 第一局：头沿第 11 行往右走，右边一大片空地，包却按 up 往第 10 行钻（那格是尾巴下一步才让开的），撞了。
// 第二局：点出在身子围出的一格宽口袋里（第 10 行第 5 列），往下拐的键晚了一格，进了口袋另一头，吃完被困。
const LONG_RUNS = {
  tail: [
    [2862, 169, "0,1,2,15,17,30,32,45,47,60,62,75,77,84,90,92,99,105,107,114,120,121,122,129,135,136,142,143,144,150,151,152,153,154,155,156,157,165,180"],
    [2867, 169, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,99,105,107,114,120,121,122,129,135,136,142,143,144,150,151,152,153,154,155,156,157,165,180"],
    [2868, 169, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,99,105,107,114,120,121,122,129,135,136,142,143,144,150,151,152,153,154,155,156,157,165,180,181"],
    [2873, 169, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,105,107,114,120,121,122,129,135,136,142,143,144,150,151,152,153,154,155,156,157,165,180,181"],
    [2874, 169, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,105,107,114,120,121,122,129,135,136,142,143,144,150,151,152,153,154,155,156,157,165,180,181,182"],
    [2879, 169, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,105,107,120,121,122,129,135,136,142,143,144,150,151,152,153,154,155,156,157,165,180,181,182"],
    [2880, 169, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,105,107,120,121,122,129,135,136,142,143,144,150,151,152,153,154,155,156,157,165,180,181,182,183"],
    [2882, 169, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,105,107,120,121,122,135,136,142,143,144,150,151,152,153,154,155,156,157,165,180,181,182,183"],
    [2883, 169, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,105,107,120,121,122,135,136,142,143,144,150,151,152,153,154,155,156,157,165,180,181,182,183,184"],
    [2884, -1, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,105,107,120,121,122,135,136,142,143,144,150,151,152,153,154,155,156,157,165,180,181,182,183,184"],
    [2890, 5, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,105,107,120,121,122,135,136,142,143,144,150,151,152,153,154,155,156,157,165,169,180,181,182,183,184"],
    [2891, 5, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,105,107,120,121,122,135,136,142,143,150,151,152,153,154,155,156,157,165,169,180,181,182,183,184"],
    [2892, 5, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,105,107,120,121,122,135,136,142,143,150,151,152,153,154,155,156,157,165,169,170,180,181,182,183,184"],
    [2897, 5, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,105,107,120,121,122,135,136,142,150,151,152,153,154,155,156,157,165,169,170,180,181,182,183,184"],
    [2898, 5, "0,1,2,15,17,30,32,45,47,60,62,75,77,90,92,105,107,120,121,122,135,136,142,150,151,152,153,154,155,156,157,165,169,170,171,180,181,182,183,184"]
  ],
  pocket: [
    [1418, 141, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,58,63,73,78,88,93,103,108,118,123,133,138,153"],
    [1421, 141, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,58,63,73,78,88,93,103,108,118,123,138,153"],
    [1422, 141, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,58,63,73,78,88,93,103,108,118,123,138,153,168"],
    [1428, 141, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,58,63,73,78,88,93,103,108,123,138,153,168"],
    [1429, 141, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,58,63,73,78,88,93,103,108,123,138,153,168,169"],
    [1433, 141, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,58,63,73,78,88,93,108,123,138,153,168,169"],
    [1435, 141, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,58,63,73,78,88,93,108,123,138,153,168,169,170"],
    [1438, 141, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,58,63,73,78,93,108,123,138,153,168,169,170"],
    [1439, 141, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,58,63,73,78,93,108,123,138,153,168,169,170,171"],
    [1443, 141, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,58,63,78,93,108,123,138,153,168,169,170,171"],
    [1448, -1, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,58,63,78,93,108,123,138,153,156,168,169,170,171"],
    [1450, 155, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,58,63,78,93,108,123,138,141,153,156,168,169,170,171"],
    [1454, 155, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,63,78,93,108,123,138,141,153,156,168,169,170,171"],
    [1455, 155, "18,19,20,21,22,23,24,25,26,27,28,33,43,48,63,78,93,108,123,138,140,141,153,156,168,169,170,171"]
  ],
};
// 把一段记录按帧喂给 choose（头另标成 H：链长了以后第一帧串法太多，标出头才跟得上），回每一帧的决定
function replayLong(frames, lead) {
  const sets = frames.map(([, , s]) => s.split(",").map(Number));
  const adj = (a, b) => Math.abs(a - b) === W || (Math.abs(a - b) === 1 && Math.floor(a / W) === Math.floor(b / W));
  let head = null;
  for (let i = 1; i < sets.length && head == null; i++) {
    const added = sets[i].filter((c) => !sets[i - 1].includes(c));
    if (added.length === 1) head = sets[0].find((c) => adj(c, added[0]));
  }
  return frames.map(([round, food], i) => {
    const added = i ? sets[i].filter((c) => !sets[i - 1].includes(c)) : [];
    if (added.length === 1) head = added[0];
    const g = gridOf(sets[i], food).join("").split("");
    g[head] = "H";
    return { round, head, line: choose({ round: i + 1, grid: g.join("").match(new RegExp(`.{${W}}`, "g")), hasHead: true, lead }) };
  });
}

test("long snake, recorded deaths: no stepping into the cell the tail is only just leaving while open space is beside it", () => {
  for (const lead of [0, 1]) {
    const lines = replayLong(LONG_RUNS.tail, lead);
    const last = lines.at(-1);
    assert.equal(at(last.head), "11,6");
    assert.notEqual(last.line, "key up", `lead ${lead}: ${JSON.stringify(lines)}`);
  }
  // 追尾踩点本身：头右边是空地，点在尾巴那格上面，不从尾巴那格走
  const rows = ["..F...", ".SS...", ".SH...", "......", "......", "......"];
  assert.equal(steer(rows, [14, 13, 7, 8]).key, "right");
});

test("long snake, recorded deaths: a turn into a one-wide pocket that traps the snake if the key lands a cell late is not taken", () => {
  for (const lead of [0, 1, 2]) {
    const lines = replayLong(LONG_RUNS.pocket, lead);
    const last = lines.at(-1);
    assert.equal(at(last.head), "9,5");
    assert.notEqual(last.line, "key down", `lead ${lead}: ${JSON.stringify(lines)}`);
  }
});

test("boxed in on every side: the pack keeps steering (toward the body cell that clears first) instead of giving up", () => {
  // 头在 (1,1)：右边是脖子，上 (0,1)、左 (1,0)、下 (2,1) 都是身子，下面那格离尾巴最近（尾巴在 (2,2)）
  const rows = ["SSS.", "SSS.", "SSS.", "...."];
  const mv = steer(rows, [5, 6, 2, 1, 0, 4, 8, 9, 10]);
  assert.ok(mv && mv.last, JSON.stringify(mv));
  assert.equal(mv.key, "down");
});

// 12-21 真机：四边相通的盘面，模型开了开关、关掉设置弹层才交实时盘面，宿主当成有墙。链在第 12 行往右走到最右一格，
// 从同一行最左一格进来再往上走；包串不成一条链，两秒没定下方向就停了。只留画面有变化的帧：[帧时间, 格子]。
// 格子写法：逗号分开，默认是链（S），前面带 F 是点、? 是认不准；a-b 是同一行连着的几格。
const cellsOf = (text) => {
  const g = Array(W * H).fill(".");
  for (const tok of text.split(",")) {
    const k = /^[F?]/.test(tok) ? tok[0] : "S";
    const [a, b = a] = tok.replace(/^[F?]/, "").split("-").map(Number);
    for (let p = a; p <= b; p++) g[p] = k;
  }
  return g.join("").match(new RegExp(`.{${W}}`, "g"));
};
const up = (from, to) => Array.from({ length: (to - from) / W + 1 }, (_, i) => from + i * W).join(",");
const WRAP_RECORD = [
  [0, "180-189,F194"], [165, "181-189,F194"], [200, "181-190,F194"], [365, "182-190,F194"], [399, "182-191,F194"],
  [500, "182-190,?191,F194"], [532, "182-191,F194"], [566, "183-191,F194"], [599, "183-191,?192,F194"], [733, "183-192,F194"],
  [766, "184-192,F194"], [800, "184-192,?193,F194"], [866, "184-192,?193"], [899, "184-193"], [965, "?64,184-193,?194"],
  [1000, "F64,184-193,?194"], [1033, "F64,184-194"], [1166, "F64,185-194"], [1199, "F64,180,185-194"], [1365, "F64,180,186-194"],
  [1399, `F64,${up(165, 180)},186-194`], [1566, `F64,${up(165, 180)},187-194`], [1600, `F64,${up(150, 180)},187-194`],
  [1766, `F64,${up(150, 180)},188-194`], [1800, `F64,${up(135, 180)},188-194`], [1966, `F64,${up(135, 180)},189-194`],
  [1999, `F64,${up(120, 180)},189-194`], [2166, `F64,${up(120, 180)},190-194`], [2200, `F64,${up(105, 180)},190-194`],
  [2366, `F64,${up(105, 180)},191-194`], [2400, `F64,${up(90, 180)},191-194`], [2566, `F64,${up(90, 180)},192-194`],
  [2600, `F64,${up(75, 180)},192-194`], [2765, `F64,${up(75, 180)},193-194`], [2800, `60,F64,${up(75, 180)},193-194`],
  [2966, `60,F64,${up(75, 180)},194`], [3000, `45,60,F64,${up(75, 180)},194`],
  // 真机到这里就停了；下面照同样的走法往上续两步
  [3166, `45,60,F64,${up(75, 180)}`], [3200, `30,45,60,F64,${up(75, 180)}`], [3366, `30,45,60,F64,${up(75, 165)}`], [3400, `15,30,45,60,F64,${up(75, 165)}`],
];

/** 照记录开环重放：宿主的 edgeWrapWatch 看每一帧，watch 为真时认出环绕后的帧带 wrap: true。回每帧包的回话和宿主认定的那一下。 */
function replayWrap(watch) {
  setup();
  const clock = liveClock();
  const seen = watch ? edgeWrapWatch(H, W) : null;
  let wrap = false, hit = null, outcome = null;
  const out = [];
  for (const [i, [dt, text]] of WRAP_RECORD.entries()) {
    const t = 20000 + dt, rows = cellsOf(text);
    const found = seen?.(rows);
    if (found) { hit = { dt, ...found }; wrap = true; }
    clock.frame(t);
    const msg = { live: "frame", round: i + 1, t, rows, cap: 9, ms: 0.1, now: t + 10, ...(outcome ? { sent: outcome } : {}), ...(wrap ? { wrap: true } : {}), clock: clock.view(), then: 3 };
    const text2 = step(msg);
    const reply = parseReply(text2, { mode: "stream", spec: SPEC });
    assert.ok(reply, text2);
    for (const m of reply.marks) m.tick != null ? clock.tick(m.tick) : m.seen ? clock.seen(m.seen, m.t) : clock.forget(m.forget);
    clock.expire(t);
    const key = reply.acts[0]?.key ?? null;
    // 开环：键照常算按出去了（画面照记录走，不跟着键变）
    if (key) { clock.sent(key, t); outcome = { key, ok: true, t, at: t + 15 }; } else outcome = null;
    out.push({ dt, key, tick: reply.marks.some((m) => m.tick != null), stuck: reply.verdict?.stuck ? reply.verdict.text : null, decided: !!key || /straight/.test(text2) || reply.then != null });
    if (reply.verdict) break;
  }
  return { out, hit };
}

test("recorded wrap-around run: the host infers the periodic edge from the crossing, the pack keeps confirming moves and does not stop", () => {
  // 不认环绕（原来那样）：穿过去以后一直串不成链，两秒后停下
  const before = replayWrap(false);
  assert.ok(before.out.some((r) => r.stuck && /连续两秒未确认移动/.test(r.stuck)), JSON.stringify(before.out.slice(-3)));
  // 宿主认出环绕：从第 12 行最右一格往右出去、同一行最左一格进来，再往上走一步接上，这一帧起带 wrap
  const after = replayWrap(true);
  assert.deepEqual(after.hit, { dt: 1399, dir: "right", from: 194, to: 180, at: 165 });
  assert.ok(!after.out.some((r) => r.stuck), JSON.stringify(after.out.filter((r) => r.stuck)));
  // 认定之后链每走一步都确认到了（tick），而且照常定方向
  const later = after.out.filter((r) => r.dt >= 1399);
  const steps = WRAP_RECORD.filter(([dt, text], i) => dt >= 1399 && i && cellsOf(text).join("").replace(/[^S]/g, "").length > cellsOf(WRAP_RECORD[i - 1][1]).join("").replace(/[^S]/g, "").length);
  assert.equal(later.filter((r) => r.tick).length, steps.length);
  assert.ok(later.some((r) => r.decided));
});

test("edge wrap from motion: turning at the edge, a one-frame blip on the far edge, a restart and a vertical crossing", () => {
  const board = (cells, rows = 5, cols = 5) => {
    const g = Array(rows * cols).fill(".");
    for (const p of cells) if (typeof p === "string") g[Number(p.slice(1))] = "F"; else g[p] = "S"; // "F10"：点
    return g.join("").match(new RegExp(`.{${cols}}`, "g"));
  };
  const run = (frames, rows = 5, cols = 5) => {
    const watch = edgeWrapWatch(rows, cols);
    return frames.map((f) => watch(board(f, rows, cols))).filter(Boolean);
  };
  // 第 2 行往右走到最右一格，接着往上转：不是环绕
  assert.deepEqual(run([[10, 11], [10, 11, 12], [11, 12, 13], [12, 13, 14], [13, 14, 9], [14, 9, 4]]), []);
  // 走到最右一格时对边同一行冒出一格、下一步却在原地往下转（那一格是噪声）：不认
  assert.deepEqual(run([[10, 11], [10, 11, 12], [11, 12, 13], [12, 13, 14], [13, 14, 10], [14, 19, 10]]), []);
  // 穿过去了，但只出现了一下、没再接着走：不认
  assert.deepEqual(run([[10, 11], [10, 11, 12], [11, 12, 13], [12, 13, 14], [13, 14, 10], [13, 14], [13, 14], [13, 14], [13, 14]]), []);
  // 一下冒出一堆格子（重开）：从头看
  assert.deepEqual(run([[10, 11], [10, 11, 12], [11, 12, 13], [12, 13, 14], [0, 1, 2, 3, 10, 20]]), []);
  // 有墙：在最右一格吃到点，新点刷在对边同一行，蛇往上转——不认
  assert.deepEqual(run([[10, 11, "F14"], [10, 11, 12, "F14"], [11, 12, 13, "F14"], [11, 12, 13, 14, "F10"], [12, 13, 14, 9, "F10"], [13, 14, 9, 4, "F10"]]), []);
  // 有墙：头刚到最右一格，点刚好刷在对边同一行（同一帧、晚一帧各一次），蛇往下转——不认
  assert.deepEqual(run([[10, 11], [10, 11, 12], [11, 12, 13], [12, 13, 14, "F10"], [13, 14, 19, "F10"], [14, 19, 24, "F10"]]), []);
  assert.deepEqual(run([[10, 11], [10, 11, 12], [11, 12, 13], [12, 13, 14], [12, 13, 14, "F10"], [13, 14, 19, "F10"], [14, 19, 18, "F10"]]), []);
  // 有墙：点刷在对边后蛇撞墙没了，重开的短蛇正好挨着那个点——不认
  assert.deepEqual(run([[10, 11], [10, 11, 12], [11, 12, 13], [12, 13, 14], [12, 13, 14, "F10"], ["F10", 5, 0], ["F10", 5, 0, 1]]), []);
  // 往右穿过去再接着走：认
  assert.deepEqual(run([[10, 11], [10, 11, 12], [11, 12, 13], [12, 13, 14], [13, 14, 10], [14, 10, 11]]), [{ dir: "right", from: 14, to: 10, at: 11 }]);
  // 往下穿过最下一行，从最上一行同一列进来
  assert.deepEqual(run([[2, 7], [2, 7, 12], [7, 12, 17], [12, 17, 22], [17, 22, 2], [22, 2, 7]]), [{ dir: "down", from: 22, to: 2, at: 7 }]);
});
