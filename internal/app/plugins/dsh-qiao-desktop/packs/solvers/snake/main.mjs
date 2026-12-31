// 贪吃蛇解法（实时盘面，stream 喂法，宿主协议见插件的 lib/live.js）。
// 宿主只管截图、照这里回的键去按、核对焦点；下面这些都在包里：
// - 设置：board 给了行列和配色就照着认（手动），没给就从截图里量出格子、链和目标（surface.mjs），量两次一致才用；
//   盘面被方向键提示盖着时先只认没盖住的部分，试按一次，提示消失后再截两张确认目标。
//   一种底色、靠细线分格的（lines.mjs）：格子在开局之前就量好（setup 带 waiting，回 wait），开局后看一眼格子里有什么就交出认法。
//   只给范围和行列、没给颜色的，颜色也从截图里量。
// - 开局：自己处理（solver.json 的 live.start 是 self）。宿主已经开过局（setup 带 started）时不按静止的画面核对路径、不再试探，看到移动再接手。
// - 每帧：跟住链的移动、核对按键生效了没有、估计按键要晚几帧生效（timing.mjs），再定方向（track.mjs）。
//   宿主没按出去的键（想的时候画面又往前走了）下一帧就重定，不等头换格；要撞了不等在路上的键生效。
// - 收尾：动得够多才算做成，并把这次量出的行列交给宿主记住，下次先按它比对。
import { directionBetween, adjacentCells, hintLayer, initialInput } from "./board.mjs";
import { frameAge, flight, displacement } from "./timing.mjs";
import { motionTracker, polyline, revealedPoint, spatialModel } from "./surface.mjs";
import { lineGrid, readLines, targetKeeper } from "./lines.mjs";
import { choose, backup, blocked } from "./track.mjs";

export { chainTracker, steer, choose } from "./track.mjs";

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const pixelsOf = (shot) => shot && { width: shot.width, height: shot.height, channels: 3, data: Buffer.from(shot.data, "base64") };
const json = (o) => JSON.stringify(o);

/**
 * 手动配色：行列之后依次是底色、链色、目标色、可选的头色（同色写 -）和墙色，六位 RGB，同类多色用逗号分开。
 * 回 { rows, cols, classes } 或 null。
 */
export function calibration(rows, cols, extra) {
  const colors = String(extra ?? "").trim().split(/\s+/).filter(Boolean);
  if (colors.length < 3 || colors.length > 5 || ![rows, cols].every((v) => Number.isInteger(v) && v >= 2 && v <= 64)) return null;
  const classes = [];
  for (const [i, group] of colors.entries()) {
    if (i === 3 && group === "-") continue;
    for (const hex of group.split(",")) {
      if (!/^[a-f\d]{6}$/i.test(hex)) return null;
      classes.push({ k: ".SFH#"[i], rgb: hex.match(/../g).map((v) => parseInt(v, 16)) });
    }
  }
  if (classes.length > 16 || new Set(classes.map((c) => c.rgb.join())).size !== classes.length) return null;
  return { rows, cols, classes };
}

// 头尾同色时要靠移动才分得出哪头是头。静止的一条直线段：两头都能安全转的垂直方向才先试一下；
// 弯的、被挡的、不完整的不猜。
function firstTurn(rows, wrapRows, partial) {
  const cells = rows.join("");
  if (!/^[.SF#]+$/.test(cells) || cells.split("F").length !== (partial ? 1 : 2)) return;
  const width = rows[0].length;
  const path = polyline([...cells.matchAll(/S/g)].map((m) => m.index), width, wrapRows);
  if (!path) return;
  const vertical = path.every((i) => i % width === path[0] % width);
  if (!vertical && !path.every((i) => Math.floor(i / width) === Math.floor(path[0] / width))) return;
  const dirs = vertical ? ["left", "right"] : ["up", "down"];
  const space = (dir) => Math.min(...[path[0], path.at(-1)].map((p) => {
    let d = 0;
    while (d < cells.length) {
      p = adjacentCells(p, width, wrapRows)[dir];
      if (!/^[.F]$/.test(cells[p])) break;
      d++;
    }
    return d;
  }));
  const best = dirs.sort((a, b) => space(b) - space(a))[0];
  return space(best) >= (partial ? 4 : 2) ? best : undefined;
}

/** 第一帧里头在哪端：照设置那一眼看出的头，算上这期间可能走了几格。看不出来回 null（等看到移动再定）。 */
function headNow(rows) {
  const { path, head } = s.lines ?? {};
  if (head == null) return null;
  const cols = s.cfg.cols, now = polyline([...rows.join("").matchAll(/S/g)].map((m) => m.index), cols, s.wrapRows);
  if (!now) return null;
  const tail = path[0] === head ? path.at(-1) : path[0];
  const gap = (a, b) => {
    const dy = Math.abs(Math.floor(a / cols) - Math.floor(b / cols)), dx = Math.abs((a % cols) - (b % cols));
    return s.wrapRows ? Math.min(dx, cols - dx) + Math.min(dy, s.wrapRows - dy) : dx + dy;
  };
  const lean = (p) => gap(p, head) - gap(p, tail);
  const [a, z] = [now[0], now.at(-1)];
  return lean(a) === lean(z) ? null : lean(a) < lean(z) ? a : z;
}

let s = null;
/** 开局之前量好的格子（setup 带 waiting）：下一次 setup 直接用。 */
let prepared = null;

/** 手动给的颜色差什么。 */
function colorFault(extra) {
  const groups = String(extra ?? "").trim().split(/\s+/).filter(Boolean);
  const bad = groups.find((g, i) => !(i === 3 && g === "-") && !g.split(",").every((h) => /^[a-f\d]{6}$/i.test(h)));
  const how = "颜色可以不写（会自己量）；要写就在行列后依次接 底色 链色 目标色 [头色] [墙色]，都是六位 RGB";
  if (bad) return `「${bad.slice(0, 20)}」不是六位 RGB。${how}`;
  if (groups.length < 3) return `只写了 ${groups.length} 组颜色，至少要 3 组。${how}`;
  if (groups.length > 5) return `写了 ${groups.length} 组颜色，最多 5 组。${how}`;
  return `颜色有重复的，或者行列不在 2 到 64。${how}`;
}

/** 新的一趟：所有状态从头来。 */
function fresh(msg) {
  return {
    // started：宿主交出去之前已经开过局、画面在动（setup 带 started）。静止时量的路径对不上现在的画面，不按它核对，
    // 也不再试探开局；方向等看到移动再定（motionTracker）。
    wrap: msg.wrap === true, prior: msg.prior ?? null, phase: "measure",
    started: msg.started === true,
    levels: [...new Set([msg.prior?.threshold, 7, 5, 10].filter((n) => [5, 7, 10].includes(n)))],
    tries: 0, prev: null, model: null, cfg: null, layer: null, partial: false,
    round: 0, moves: 0, confirmedInputs: 0, ready: false, trial: null, verified: false, waiting: false, again: false,
    // n：数到第几步（照宿主 clock.n，加上这次回复里报的 tick）；lastTick：上一次报 tick 的帧；leads：最近几个键各先走定了几步才生效
    n: null, lastTick: null, leads: [],
    last: undefined, movedAt: undefined, initialBody: undefined, changed: false, revealed: undefined,
    decision: null, reveal: null, geo: null, lines: null, why: "",
  };
}

/** 认法定了：按行列、颜色和提示层准备每帧要用的东西，回 start。 */
function begin(cfg, layer) {
  const wrapRows = s.wrap ? cfg.rows : 0;
  Object.assign(s, {
    cfg, layer, phase: "play", hasHead: cfg.classes.some((c) => c.k === "H"), wrapRows,
    clock: s.clock ?? frameAge(), pending: [], heading: s.heading ?? null, probeT: s.probeT ?? null, directionOf: s.directionOf ?? displacement(cfg.cols, wrapRows),
    startup: s.startup ?? initialInput(), motion: s.motion ?? motionTracker(cfg.cols, wrapRows),
  });
  return "start " + json({ rect: cfg.rect, rows: cfg.rows, cols: cfg.cols, classes: cfg.classes, areas: layer?.areas ?? null });
}

/** 细线分格的盘面：格子（量好的，或这一张里量）加这一眼看到的内容，认全了就回 start；认不全记下差什么。 */
function fromLines(px, want) {
  if (!px) { s.why ||= "没截到画面"; return null; }
  s.geo ??= lineGrid(px, want);
  if (!s.geo) { s.why = want ? `范围里没量出 ${want.rows} 行 ${want.cols} 列的格子` : "没量出格子"; return null; }
  const seen = readLines(px, s.geo, s.wrap);
  if (seen.why) { s.why = seen.why; return null; }
  if (seen.point < 0 && !want && !s.started) { s.why = "没看到目标"; return null; }
  s.model = null;
  s.lines = { path: seen.path, head: seen.head, keep: targetKeeper(s.geo.cols, s.wrap ? s.geo.rows : 0) };
  return begin({ rect: s.geo.rect.slice(), rows: s.geo.rows, cols: s.geo.cols, classes: seen.classes }, null);
}

function setup(msg) {
  const px = pixelsOf(msg.shot);
  const { w, h } = msg.board;
  const want = msg.rows && msg.cols ? { rows: msg.rows, cols: msg.cols } : null;
  if (msg.waiting) {
    // 还没开局：只量格子，不按键、不下结论。量不出来也不要紧，开局后再量。
    const geo = px ? lineGrid(px, want) : null;
    prepared = geo && { w, h, geo };
    return "note " + json({ grid: !!geo, rows: geo?.rows ?? 0, cols: geo?.cols ?? 0 });
  }
  if (msg.n === 1 || !s) {
    s = fresh(msg);
    if (prepared?.w === w && prepared.h === h && (!want || (prepared.geo.rows === want.rows && prepared.geo.cols === want.cols))) s.geo = prepared.geo;
    prepared = null;
  }
  if (s.phase === "reveal") return reveal(px);
  if (s.phase === "probe") {
    // 量出来的范围再截一张：看有没有方向键提示盖着。
    const layer = px ? hintLayer(px, 1, 1) : null;
    if (s.partial && !layer) return "stuck 提示层发生变化，暂时无法确认安全的起步位置";
    return begin(s.cfg, layer);
  }
  const colors = String(msg.extra ?? "").trim() !== "";
  if (want && colors) {
    const c = calibration(msg.rows, msg.cols, msg.extra);
    if (!c) return "fail " + colorFault(msg.extra);
    s.model = null;
    return begin({ ...c, rect: [0, 0, w, h] }, px ? hintLayer(px, 1, 1) : null);
  }
  // 开局之前量好了格子：这一眼只看格子里有什么。
  if (s.geo) {
    const go = fromLines(px, want);
    if (go) return go;
  }
  // 自动量：每次换一个灵敏度，连着两次量得一样才用；第三次之前告诉用户再确认一下。
  const says = msg.n === 1 ? ["确认操作范围"] : [];
  const level = s.levels[s.tries];
  const found = px ? spatialModel(px, level ?? 7, s.prior, s.wrap) : null;
  const m = found && (!want || (found.rows === want.rows && found.cols === want.cols)) ? found : null;
  s.tries++;
  if (!m) {
    const go = fromLines(px, want);
    if (go) return [...says.map((t) => "say " + t), go].join("\n");
    // 只给了范围和行列、画面上又没有线：照范围均分。
    if (want && !s.geo && px) {
      const even = { rect: [0, 0, w, h], ...want };
      const seen = readLines(px, even, s.wrap);
      if (!seen.why) { s.geo = even; return [...says.map((t) => "say " + t), fromLines(px, want)].join("\n"); }
      s.why = `${s.why}；按范围均分成 ${want.rows}×${want.cols} 也没认出来：${seen.why}`;
    }
  }
  const p = s.prev;
  if (m && p && m.rows === p.rows && m.cols === p.cols && m.rect.every((v, j) => Math.abs(v - p.rect[j]) <= 2) &&
      distance(m.stroke, p.stroke) < 36 && ((!m.target && !p.target) || (m.target && p.target && distance(m.target, p.target) < 36)) &&
      m.point === p.point && (s.started ? Math.abs(m.path.length - p.path.length) <= 1 : m.path.join() === p.path.join())) {
    s.model = { ...m, threshold: p.threshold };
    const { rows, cols, base, stroke, target } = s.model;
    s.partial = s.model.point === -1;
    s.cfg = { rect: s.model.rect.slice(), rows, cols, classes: [...base.map((rgb) => ({ k: ".", rgb })), { k: "S", rgb: stroke }, ...(target ? [{ k: "F", rgb: target }] : [])] };
    s.phase = "probe";
    const [x, y, rw, rh] = s.cfg.rect;
    return [...says.map((t) => "say " + t), `look ${x} ${y} ${rw} ${rh} ${Math.min(rw, 640)}`].join("\n");
  }
  if (m) s.prev = { ...m, threshold: level };
  // 刚开过局：盖着的层可能还在淡出，多看几眼。
  if (s.tries >= (s.started ? 7 : 3)) return `stuck 无法稳定确认范围、路径和目标，未按键${s.why ? `：${s.why}` : ""}。请查看当前窗口；知道范围时 board 写 x y 宽 高 行 列`;
  if (s.tries === 2) says.push("再确认一下");
  return [...says.map((t) => "say " + t), "look"].join("\n");
}

// 提示消失后：在原来盖着的地方要连着两次看到同一个新目标，才把目标色加进认法接着来。
function reveal(px) {
  const got = px ? revealedPoint(px, s.model) : null;
  const r = s.reveal;
  r.tries++;
  const [x, y, w, h] = s.cfg.rect, again = `look ${x} ${y} ${w} ${h} ${Math.min(w, 640)}`;
  if (!r.a) {
    if (got) { r.a = got; return again; }
    return r.tries < 2 ? again : "stuck 提示消失后未能确认唯一目标，已停止";
  }
  if (!got || got.point !== r.a.point || got.rgb.some((v, i) => Math.abs(v - r.a.rgb[i]) > 32)) return "stuck 提示消失后未能确认唯一目标，已停止";
  s.revealed = got.point;
  s.partial = false;
  return begin({ ...s.cfg, classes: [...s.cfg.classes, { k: "F", rgb: got.rgb }] }, null);
}

/** 上一次回的键宿主按了没有。没按的试探键重新等时机。 */
function outcome(sent) {
  const d = s.decision;
  s.decision = null;
  if (!sent || !d || d.key !== sent.key) return;
  if (sent.ok) {
    if (d.start) { s.trial = d.key; s.probeT = sent.t; s.forget = d.key; }
  } else if (d.start) s.startup = initialInput();
  // 宿主没按出去（想的时候画面又往前走了，它要拿新的一帧再问）：下一帧哪怕头没换格也照它重定一次，不等下一格
  else s.again = true;
}

/** 看一帧：核对移动、按键反馈和起步。回 { stop }、{ look } 或 { frame（拿它定方向）, tells }。 */
function observe(f, latest) {
  const tells = [];
  const frameGap = s.prevT == null ? 0 : f.t - s.prevT; // 和上一帧隔了多久（帧断过才可能漏看了几步）
  s.prevT = f.t;
  s.movedAt ??= f.t;
  if (f.t - s.movedAt > 2000) {
    const why = !s.initialBody?.includes("S") ? "请核对盘面范围、行列和配色" :
      !s.changed ? "位置未变化，请核对是否需要开始、继续或已结束，不要擅自重开" : "位置有变化但未能持续确认方向，请核对当前画面和参数";
    return { stop: "操作策略已启动，连续两秒未确认移动。" + why + "。无需查找本机文件" };
  }
  if (s.partial && s.trial) return f.areas?.hint?.d >= 0.08 ? { look: true } : {};
  let rows = s.lines ? s.lines.keep(f.rows) : f.rows;
  if (s.layer) rows = s.layer.apply(f, rows, "#");
  const received = f.now, age = s.clock.capture(f, received);
  const key = rows.join("");
  const body = key.replace(/[^SH]/g, ".");
  if (s.revealed != null) {
    if (key.indexOf("F") !== s.revealed || key.lastIndexOf("F") !== s.revealed) return { stop: "目标位置未能复核，已停止" };
    s.revealed = undefined;
  }
  const cols = s.cfg.cols, model = s.model;
  const cells = key !== s.last ? [...body.matchAll(/[SH]/g)].map((m) => m.index) : null;
  const head = key.indexOf("H");
  // 链走了一步回 tick；转到按过、还没生效的方向回 seen（宿主拿来算延迟，lib/live-clock.js）
  const moved = cells && !key.includes("?") ? s.directionOf(cells, head < 0 ? undefined : head) : undefined;
  let ack = false;
  if (moved) {
    tells.push("tick " + f.t);
    // 和宿主一样数步：一下隔了一步半以上（掉帧）按时间补上
    const P = s.periodMs;
    // 隔了一步半以上、而且帧断过（和宿主 live-clock 的 tick 一样）：中间几步没看到
    const stalled = s.lastTick != null && P && f.t - s.lastTick > 1.5 * P && frameGap > P;
    if (s.n != null) s.n += stalled ? Math.round((f.t - s.lastTick) / P) : 1;
    s.lastTick = f.t;
    if (moved !== s.heading) {
      const i = s.pending.findIndex((p) => p.key === moved && p.t < f.t);
      if (i >= 0) {
        // 这一键按下以后先走定了几步才生效（flight 拿最近几个里最晚的当提前量）。掉帧以后才看到的不算：
        // 它可能早在没看到的那几步里就生效了，算出来偏大（模拟：偶尔卡一下，提前量就被拉到 3，转早撞墙）
        const p = s.pending[i];
        if (p.n != null && s.n != null && !stalled) {
          s.leads.push(Math.min(4, Math.max(0, s.n - p.n - 1)));
          if (s.leads.length > 4) s.leads.shift();
        }
        s.pending.splice(0, i + 1);
        tells.push(`seen ${moved} ${f.t}`);
        s.confirmedInputs++;
        ack = true;
      }
    }
    s.heading = moved;
  }
  if (model && !s.ready && key !== s.last) {
    if (!s.initialBody && !s.started && (cells.length !== model.path.length || !model.path.every((p) => cells.includes(p)) ||
        key.indexOf("F") !== model.point || key.lastIndexOf("F") !== model.point)) return { stop: "目标在校准后发生变化，已停止" };
    const update = s.motion(cells, key.indexOf("F"), f.t);
    if (update && !s.verified) {
      if (s.trial && directionBetween(update.path[1], update.head, cols, s.wrapRows) !== s.trial) return { stop: "方向与预期不符，已停止并放弃本次校准" };
      s.verified = true;
    }
  }
  s.initialBody ??= body;
  if (body !== s.initialBody) s.changed = true;
  const start = s.startup(key, f.t, latest && !s.changed && !s.moves && s.waiting && !s.hasHead && !s.trial && !s.started ? () => firstTurn(rows, s.wrapRows, s.partial) : null);
  if (s.last === key && !start && !s.again) return { tells };
  s.last = key;
  return { tells, frame: { rows, t: f.t, start, verified: s.verified, ack, age } };
}

function frame(msg) {
  if (!s || s.phase !== "play") return "fail 还没有设置盘面";
  // 宿主从移动认出了四边相通（开关没看到、或者弹层关了）：这一局起按环绕算，先于看这几帧，穿过去的那一步也接得上。
  if (msg.wrap === true && !s.wrap) {
    s.wrap = true;
    s.wrapRows = s.cfg.rows;
    s.directionOf.wrap?.(s.wrapRows);
    s.motion.wrap?.(s.wrapRows);
    s.lines?.keep.wrap(s.wrapRows);
  }
  outcome(msg.sent);
  // 起步试探的那一键不算（游戏可能是被它开起来的，量不出延迟）
  s.pending = (msg.clock?.pending ?? []).filter((p) => s.probeT == null || p.t > s.probeT);
  s.n = msg.clock?.n ?? null;
  s.periodMs = msg.clock?.periodMs ?? null;
  const out = [];
  if (s.forget) { out.push("forget " + s.forget); s.forget = null; } // 起步试探那一键宿主也不计时
  const list = [...(msg.frames ?? []), msg];
  let seen = {};
  for (const [i, f] of list.entries()) {
    seen = observe(f, i === list.length - 1);
    out.push(...(seen.tells ?? []));
    if (seen.stop) return [...out, "stuck " + seen.stop].join("\n");
    if (seen.look) {
      s.phase = "reveal";
      s.reveal = { tries: 0, a: null };
      const [x, y, w, h] = s.cfg.rect;
      return [...out, `look ${x} ${y} ${w} ${h} ${Math.min(w, 640)}`].join("\n");
    }
  }
  const fr = seen.frame;
  if (!fr) return [...out, "wait"].join("\n");
  // 宿主给的步数还没算这次回复里报的 tick（宿主收到回复才算），加上才是这一帧的步数
  const steps = out.filter((l) => l.startsWith("tick ")).length;
  const prediction = flight(msg.clock, s.pending, fr.t, steps, s.leads);
  const again = s.again && !fr.start;
  const line = fr.start ? "key " + fr.start : choose({ round: ++s.round, first: s.lines && !s.moves ? headNow(fr.rows) : null, grid: fr.rows, hasHead: s.hasHead, wrap: s.wrap, again, ...prediction });
  out.push("note " + json({ frameAgeMs: fr.age, lead: prediction.lead, cautious: prediction.cautious, ack: !!fr.ack, ...(again ? { again: true } : {}) }));
  s.waiting = line === "wait";
  if (s.waiting) return [...out, "wait"].join("\n"); // 这一帧认不准（半格、拿不准）：重定留到下一帧
  s.again = false;
  if (line !== "straight" && !/^key (up|down|left|right)$/.test(line))
    return [...out, line === "fail 无路可走" ? "fail 已无路可走" : "fail 操作策略返回了无效方向"].join("\n");
  // 推断出的认法要先看到位移才接手；试探的那一键除外。
  if (!fr.start && s.model && !fr.verified) return [...out, "wait"].join("\n");
  if (!fr.start && !again) s.moves++;
  s.movedAt = fr.t;
  if (!fr.start && !s.ready && (!s.trial || s.changed)) {
    s.ready = true;
    out.push("say 准备好了");
  }
  // 备用键：下一帧没按时来（掉帧、慢），宿主照它在下一格按。每次换格定了方向都回（没有就 then -，作废旧的）；
  // 这一键发不出去时不给（备用键是按这一键生效推出来的）。同一格的中间帧回 wait，宿主不动备用键。
  const key = line === "straight" ? null : line.slice(4);
  // 还有键在路上、本来不该再按（等它生效）：照现在的走法再走几步就要撞了，照样按避让的键，不干等
  const sendable = fr.start || !key || prediction.canSend(key) || blocked({ grid: fr.rows, wrap: s.wrap, ...prediction });
  if (msg.then && !fr.start) {
    const then = sendable ? backup({ grid: fr.rows, wrap: s.wrap, ...prediction }, line, msg.then) : [];
    if (then.length) for (const k of then) out.push("then " + (k ?? "."));
    else out.push("then -");
  }
  if (!key || !sendable) return [...out, "wait"].join("\n");
  if (fr.start) out.push("say 先试一下");
  s.decision = { key, start: !!fr.start };
  return [...out, line].join("\n");
}

function end(msg) {
  if (!s) return "wait";
  if (s.phase === "play") outcome(msg.sent);
  const out = ["note " + json({ frameAgeMs: s.clock?.median?.() ?? null, moves: s.moves, confirmedInputs: s.confirmedInputs })];
  if (s.moves > 1) {
    if (s.ready && s.verified && s.model) out.push("keep " + json({ rows: s.model.rows, cols: s.model.cols, threshold: s.model.threshold }));
    out.push(`done 本次观察结束，得分请看画面（认到 ${s.moves} 个位置）`);
  } else out.push("stuck 没认到连续移动");
  return out.join("\n");
}

/** 常驻进程每收到一行宿主的消息调一次（setup、frame、end）。 */
export function step(msg) {
  if (msg?.live === "setup") return setup(msg);
  if (msg?.live === "frame") return frame(msg);
  if (msg?.live === "end") return end(msg);
  return "wait";
}
