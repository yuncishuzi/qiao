/**
 * 当场写实时程序（用户 12-20：要实时盯着、马上反应的内容，一步步截图太慢；不只是游戏，电脑操作里凡是要盯着一块区域、
 * 一有变化就按键或点、跟着动态内容连续操作的都算）：前台 task 带 board（窗口里的一块实时区域）、没写 policy、
 * 也没有对得上的装好的实时包时，宿主截几帧这块区域，让快模型照实时协议（lib/live.js）当场写一个程序，宿主试跑、接手，
 * 跑在和装好的解法包同样的常驻进程里、外面套更严的沙箱（lib/resident.js strictSandboxProfile），走一样的实时通道和全部核对。
 *
 * 快模型只写判断：要认的颜色（CLASSES）和每一帧怎么做（decide）；读一行 JSON、把区域按颜色分格、回指令这些由宿主带的
 * 工具和模板做（LIVE_KIT、TEMPLATE）。快模型看不了图，宿主把截到的区域写成「颜色表 + 按颜色认的字图 + 几帧之间变了哪些格」给它。
 *
 * 安全边界（都由宿主守，不靠快模型自觉）：
 * - 只在有沙箱的平台启用（Mac 上找得到 sandbox-exec，resident.js sandboxReady）；Windows 这类没沙箱的平台不走这条路，照旧。
 * - 程序文件由宿主拼好写进宿主自己的目录（只给自己读写），记 sha256；常驻进程每次起之前核指纹。
 *   沙箱默认不许读文件（只放行起 node 必需的系统目录、node 本身、程序目录，用户数据卷整个拒掉），不联网、不写文件、不起进程、不继承环境变量。
 * - 声明（feed、keys、click、tick、timed）用 solvers.js 的 checkLive 校验：键只能是方向键、空格、单个字母或数字，
 *   连续画面（stream）不能点。默认只许按键：大模型给了明确的 x y 宽 高、而且这块区域不超过窗口面积的一半（clickAllowed），
 *   才许声明 click，点只落在这块区域里（parseReply），点之前照常查广告和弹层（pointCheck）。grid 一律按 maybe。
 * - 试跑在刚截到的几帧上离线跑（不按键），每一条回话照 parseReply 核：没声明的键、区域外的点、格式不对都不认，
 *   有一条不认就不接手。跑起来以后每一条回话照样由 live.js 核，按键前照常核对窗口。
 * - 程序回的 say、keep、note、tell 行宿主剔掉：不显示给用户、不记（程序是模型当场写的，不让它往界面、记录里写字）。
 * - 程序回的说明、出错信息交给模型（改版、交回大模型）前不原样转述：只给宿主自己的分类加几十字的截短，去掉换行、控制字符和反引号。
 * - 为什么试跑过了就直接接手、不等大模型审：程序跑在比 bash 更严的沙箱里，能做的只有回指令，指令又被键白名单、
 *   区域范围、窗口核对限住，最坏是这一趟做得不好；大模型审一遍要几十秒，实时的活等不起（模型写的回合类草稿要大模型点头，
 *   是因为那条路经 bash 跑，lib/draft.js）。
 *
 * 跑起来没进展（程序说 fail / stuck、跑出错、回了不认的指令、到时间一直没动）：带上最近几帧和它的回话（清洗过）让快模型改一版，
 * 换上接着做，最多 PLAY_FIXES 轮；还不行交回大模型。宿主因焦点、窗口、对话框这些停下的（live.js 回的 cause 是 host）不是程序的事：
 * 不改版、不重跑、不采信它收尾时说的 fail。
 * 写的时候指针旁边那句话一直说着在做什么（用户 12-20：不然以为做不到），口吻中性、像人在做事，不提实现。
 *
 * 做成了的（liveWon）存下来（lib/live-programs.js，onDone 交给 index.js 判断无痕、存不存），下次同窗口同标题提示可用。
 * 存过的、大模型自己写了交来的（task 的 policy 附 live 声明）走 createLiveRunner：不写不改版，同样复制进草稿目录、核指纹、
 * strict 沙箱、离线试一次、playLive 和全部核对；点击许可按这次的 board 判定。
 */
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DRAFT_WAIT_MS } from "./draft.js";
import { explainReply, frameWidth, parseBoard, playLive } from "./live.js";
import { liveClock } from "./live-clock.js";
import { checkLive } from "./solvers.js";

/** 开做前写草稿（含试跑不过再写）一共最多等多久（毫秒）。每一次问快模型最多 DRAFT_WAIT_MS。 */
export const LIVE_DRAFT_MS = 30_000;
/** 试跑不过，最多再让快模型改几次。 */
export const FIX_ROUNDS = 2;
/** 跑起来没进展，最多改几版。 */
export const PLAY_FIXES = 2;
/** 试跑截几帧、隔多久。 */
const TRIAL_FRAMES = 3;
const TRIAL_GAP_MS = 120;
/** 试跑一步、跑起来一步最多等多久（实时的一步本该几毫秒；第一步包括起进程）。 */
const TRIAL_STEP_MS = 3_000;
const STEP_MS = 2_000;
/** 到时间时至少给了几帧还一个动作都没有，算「一直没动」。 */
const IDLE_FRAMES = 3;
/** 几帧画面一模一样：等人操作才变的，写程序时可以先一步步做着；自己在动的不行。 */
export function sameFrames(frames) {
  return frames.length > 1 && frames.every((f) => f.px.width === frames[0].px.width && Buffer.compare(Buffer.from(f.px.data), Buffer.from(frames[0].px.data)) === 0);
}
/** 剩下不到这么多秒就不再改版。 */
const MIN_LEFT_S = 3;
/** 草稿目录放多久没删就算留下的（宿主中途退出），建 drafter 时清掉。 */
const STALE_MS = 3_600_000;
/** 程序的话交给模型时最多几个字。 */
const DETAIL_CHARS = 40;
/**
 * 做成了才存（liveWon）：这一趟至少交给程序这么多帧、其中至少这么多帧回了动作。一两帧就说做完、碰巧做成的看不出程序靠不靠得住；
 * frames 默认 65 毫秒一帧、stream 约 30 帧/秒，10 帧不到一秒，正常做成的一趟都过得去。
 */
export const SAVE_MIN_FRAMES = 10;
export const SAVE_MIN_ACTS = 3;

/** 指针旁边那句话（用户 12-20）：少而短、中性，像人在做事。 */
export const SAY = {
  start: "先熟悉一下这个界面",
  retry: "换个办法再试试",
  go: "摸清了，开始",
  giveUp: "还没摸透，换个方式来",
};

/** 交回大模型时附的话：先跟用户说一句，别提实现。 */
const HANDBACK = "先用一句话告诉用户还在熟悉这个界面、换个方式接着来，别提程序；然后去掉 board 用 task 一步步做，或者自己看着画面操作。";

/**
 * 程序的话（说明、出错信息、回话）交给模型之前的清洗：去掉换行、控制字符、反引号和尖括号，压掉多余空白，截到 n 个字。
 * 程序是模型当场写的，它的输出不原样转述给大模型（复审 12-20）。
 */
export function scrub(text, n = DETAIL_CHARS) {
  const s = String(text ?? "").replace(/[\u0000-\u001f\u007f-\u009f`<>]/g, " ").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

// ---- 下面这些函数既给宿主用，也原样拼进程序里（LIVE_KIT）：试跑时宿主认格子和程序里认格子一模一样。不能引用函数外面的东西。----

/** 区域按几行几列认：给了就用（最多 64），没给按最长边约 32 格估。 */
export function gridOf(w, h, rows, cols) {
  if (Number.isInteger(rows) && Number.isInteger(cols) && rows >= 2 && cols >= 2) return { rows: Math.min(64, rows), cols: Math.min(64, cols) };
  const size = Math.max(w, h) / 32;
  return { rows: Math.max(2, Math.min(64, Math.round(h / size))), cols: Math.max(2, Math.min(64, Math.round(w / size))) };
}

/**
 * 一帧像素按颜色认成每行一个字符串（同宿主连续截屏的认法，cmd/qiao-see/live.go）：每格在中心附近取 3×3 个点（离中心 ±0.2 格），
 * 每个点归到最近的颜色（RGB 距离在 tol 以内），按 k 计票，过半（9 票至少 5 票）就是这一格，不然「?」。
 */
export function classify(px, rows, cols, classes, tol = 60) {
  const W = px.width, H = px.height, data = px.data, t2 = tol * tol, out = [];
  for (let r = 0; r < rows; r++) {
    let line = "";
    for (let c = 0; c < cols; c++) {
      const votes = new Map();
      for (const dy of [-0.2, 0, 0.2]) for (const dx of [-0.2, 0, 0.2]) {
        const x = Math.min(W - 1, Math.max(0, Math.floor(((c + 0.5 + dx) * W) / cols)));
        const y = Math.min(H - 1, Math.max(0, Math.floor(((r + 0.5 + dy) * H) / rows)));
        const i = (y * W + x) * 3;
        let best = null, bd = t2 + 1;
        for (const k of classes) {
          const d = (data[i] - k.rgb[0]) ** 2 + (data[i + 1] - k.rgb[1]) ** 2 + (data[i + 2] - k.rgb[2]) ** 2;
          if (d < bd) { bd = d; best = k.k; }
        }
        if (best !== null) votes.set(best, (votes.get(best) ?? 0) + 1);
      }
      let top = "?", n = 0;
      for (const [k, v] of votes) if (v > n) { top = k; n = v; }
      line += n * 2 > 9 ? top : "?";
    }
    out.push(line);
  }
  return out;
}

/** 字是 k 里某一个的所有格 [r, c]（k 可以写几个字，比如 "ab"）。 */
function cellsOf(rows, k) {
  const out = [];
  rows.forEach((row, r) => { for (let c = 0; c < row.length; c++) if (k.includes(row[c])) out.push([r, c]); });
  return out;
}
/** 第一个字是 k 里某一个的格 [r, c]，没有是 null。 */
function find(rows, k) {
  for (let r = 0; r < rows.length; r++) for (let c = 0; c < rows[r].length; c++) if (k.includes(rows[r][c])) return [r, c];
  return null;
}
/** 字是 k 里某一个的格有几个。 */
function count(rows, k) {
  let n = 0;
  for (const row of rows) for (const ch of row) if (k.includes(ch)) n++;
  return n;
}
/** 连成一片的格（上下左右相连，diag 为真时斜着也算）：[{ n, r, c（中心）, top, left, bottom, right, cells }]，大的在前。 */
function groups(rows, k, diag = false) {
  const R = rows.length, C = rows[0]?.length ?? 0, seen = new Set(), out = [];
  for (let r0 = 0; r0 < R; r0++) for (let c0 = 0; c0 < C; c0++) {
    if (seen.has(r0 * C + c0) || !k.includes(rows[r0][c0])) continue;
    const cells = [], q = [[r0, c0]];
    seen.add(r0 * C + c0);
    while (q.length) {
      const [r, c] = q.pop();
      cells.push([r, c]);
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        if ((!dr && !dc) || (!diag && dr && dc)) continue;
        const y = r + dr, x = c + dc;
        if (y < 0 || x < 0 || y >= R || x >= C || seen.has(y * C + x) || !k.includes(rows[y][x])) continue;
        seen.add(y * C + x);
        q.push([y, x]);
      }
    }
    const rs = cells.map((p) => p[0]), cs = cells.map((p) => p[1]);
    out.push({ n: cells.length, r: rs.reduce((a, b) => a + b, 0) / cells.length, c: cs.reduce((a, b) => a + b, 0) / cells.length,
      top: Math.min(...rs), left: Math.min(...cs), bottom: Math.max(...rs), right: Math.max(...cs), cells });
  }
  return out.sort((a, b) => b.n - a.n);
}
/** 两帧之间变了的格：[[r, c, 原来, 现在]]。 */
function changed(a, b) {
  const out = [];
  for (let r = 0; r < Math.min(a.length, b.length); r++) for (let c = 0; c < Math.min(a[r].length, b[r].length); c++) if (a[r][c] !== b[r][c]) out.push([r, c, a[r][c], b[r][c]]);
  return out;
}
/** 从 from 往 to 大致的方向（行差、列差大的那边）：up / down / left / right，同一格是 null。 */
function toward(from, to) {
  const dr = to[0] - from[0], dc = to[1] - from[1];
  if (!dr && !dc) return null;
  return Math.abs(dr) >= Math.abs(dc) ? (dr < 0 ? "up" : "down") : (dc < 0 ? "left" : "right");
}
/** 从 pos 往 dir 走 n 格到哪 [r, c]。 */
function moved(pos, dir, n = 1) {
  const d = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] }[dir] ?? [0, 0];
  return [pos[0] + d[0] * n, pos[1] + d[1] * n];
}
/** 反方向。 */
function opposite(dir) {
  return { up: "down", down: "up", left: "right", right: "left" }[dir] ?? null;
}
/**
 * 从 from 出发最短路的第一步方向（上下左右走）：ok(r, c, 字) 说这一格能不能走，goal(r, c, 字) 说是不是要去的格；
 * wrap 为真时从一边出去从对边进来。走不到是 null。
 */
function path(rows, from, ok, goal, wrap = false) {
  const R = rows.length, C = rows[0]?.length ?? 0;
  const D = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] };
  const seen = new Set([from[0] * C + from[1]]);
  const q = Object.entries(D).map(([d, [dr, dc]]) => [from[0] + dr, from[1] + dc, d]);
  for (let i = 0; i < q.length; i++) {
    let [r, c, d] = q[i];
    if (wrap) { r = (r + R) % R; c = (c + C) % C; }
    if (r < 0 || c < 0 || r >= R || c >= C || seen.has(r * C + c)) continue;
    seen.add(r * C + c);
    const ch = rows[r][c];
    if (goal(r, c, ch)) return d;
    if (!ok(r, c, ch)) continue;
    for (const [dr, dc] of Object.values(D)) q.push([r + dr, c + dc, d]);
  }
  return null;
}
/** 指令：按键。 */
function key(...ks) { return "key " + ks.join(" "); }
/** 指令：备用键（stream，最多 3 个；null 是那一格不按）。 */
function then(...ks) { return ks.slice(0, 3).map((k) => "then " + (k ?? ".")); }
/** 第 r 行第 c 列格子中心在区域里的点「@x,y」（frames）。 */
function point(f, r, c) {
  return "@" + Math.min(f.w - 1, Math.floor(((c + 0.5) * f.w) / f.C)) + "," + Math.min(f.h - 1, Math.floor(((r + 0.5) * f.h) / f.R));
}
/** 指令：左键点、右键点第 r 行第 c 列（frames）。 */
function click(f, r, c) { return "click " + point(f, r, c); }
function rclick(f, r, c) { return "rclick " + point(f, r, c); }
/** 指令：键 k 在帧 t 生效了；画面在帧 t 走了一步（一格一格走的内容）。 */
function seen(k, t) { return "seen " + k + " " + t; }
function tick(t) { return "tick " + t; }

/** 拼进程序最前面的工具。 */
export const LIVE_KIT = [gridOf, classify, cellsOf, find, count, groups, changed, toward, moved, opposite, path, key, then, point, click, rclick, seen, tick]
  .map((fn) => String(fn)).join("\n");

/**
 * 拼在快模型写的那段后面的模板：读宿主给的一行 JSON（solver-host 调 step），设置时回 start，每帧把格子认好交给 decide，
 * 把它回的拼成指令。快模型那段包在一个函数里跑一次（同名的工具可以重新定义，不会加载就报错），留下 CLASSES、GRID、decide、finish。
 */
const TEMPLATE = String.raw`
const __kinds = (k) => Array.isArray(k) && k.length >= 1 && k.length <= 16 && k.every((c) => typeof c?.k === "string" && /^[!-~]$/.test(c.k) && c.k !== "?" &&
  Array.isArray(c.rgb) && c.rgb.length === 3 && c.rgb.every((v) => Number.isInteger(v) && v >= 0 && v <= 255));
if (!__kinds(__user.CLASSES)) throw new Error("CLASSES 要写 1～16 种 { k: 一个字母、数字或符号, rgb: [r, g, b] }");
if (typeof __user.decide !== "function") throw new Error("没有 decide");
const __grid = Array.isArray(__user.GRID) ? __user.GRID : [];
const __mem = {};
let __board = null;
const __lines = (v) => {
  if (v === null || v === undefined || v === false) return "wait";
  const list = (Array.isArray(v) ? v.flat() : [v]).filter((x) => x !== null && x !== undefined && x !== "").map(String);
  return list.join("\n") || "wait";
};
const __reset = () => { for (const k of Object.keys(__mem)) delete __mem[k]; };
export function step(msg) {
  if (msg.live === "end") return __user.finish ? __lines(__user.finish(msg, __mem)) : "wait";
  if (msg.live === "setup") {
    __reset();
    __board = { w: msg.board.w, h: msg.board.h };
    const g = gridOf(msg.board.w, msg.board.h, msg.rows ?? __grid[0], msg.cols ?? __grid[1]);
    return "start " + JSON.stringify({ rect: [0, 0, msg.board.w, msg.board.h], rows: g.rows, cols: g.cols, classes: __user.CLASSES });
  }
  let rows = msg.rows, px = null, w = __board?.w ?? 0, h = __board?.h ?? 0;
  if (msg.pixels) {
    if (msg.round === 1) __reset();
    w = msg.rect[2];
    h = msg.rect[3];
    const g = gridOf(w, h, msg.rows ?? __grid[0], msg.cols ?? __grid[1]);
    px = { width: msg.pixels.width, height: msg.pixels.height, data: Buffer.from(msg.pixels.data, "base64") };
    rows = classify(px, g.rows, g.cols, __user.CLASSES);
  }
  const f = { round: msg.round, t: msg.t, now: msg.now ?? msg.t, rows, R: rows.length, C: rows[0]?.length ?? 0, w, h,
    older: (msg.frames ?? []).map((o) => ({ t: o.t, rows: o.rows })), clock: msg.clock ?? {}, sent: msg.sent ?? null, px, feed: SPEC.feed, keys: SPEC.keys };
  return __lines(__user.decide(f, __mem));
}
`;

/** 拼成完整的程序（一个 node 模块，export step，由 lib/solver-host.mjs 加载）。 */
export function buildProgram(code, spec) {
  const user = "const __user = (() => {\n" + code + "\n  return { CLASSES: typeof CLASSES === \"undefined\" ? undefined : CLASSES, GRID: typeof GRID === \"undefined\" ? undefined : GRID,\n"
    + "    decide: typeof decide === \"function\" ? decide : undefined, finish: typeof finish === \"function\" ? finish : undefined };\n})();\n";
  return "// ---- 宿主带的工具（不用改）----\n" + `const SPEC = ${JSON.stringify(spec)};\n` + LIVE_KIT + "\n// ---- 程序 ----\n" + user + "// ---- 宿主带的模板（不用改）----" + TEMPLATE;
}

/** 给快模型的说明：通用的实时区域，不预设是什么应用。 */
export const LIVE_DRAFT_SYSTEM = [
  "你写一个小程序（JavaScript，node 跑，只用自带的），替用户实时处理屏幕上的一块区域：盯着它的变化，马上按键或点（比如一有提示就按键、跟着动的内容连续操作、面板变了就处理）。宿主连续截这块区域，每格按颜色认成一个字，一帧一帧交给程序；程序回下一步，宿主核对后照做。",
  "宿主已经带好工具和模板，你只写这几样（直接写在顶层，不要 export、不要 import）：",
  "1. const CLASSES = [{ k: \"一个字母、数字或符号\", rgb: [r, g, b] }, …]：要认的颜色，1～16 种。从下面给的「颜色」里挑，底色也写上；k 不能是「?」，同一个 k 可以写几种颜色。认不出的格是「?」。",
  "2. function decide(f, mem)：每一帧调一次，回一条指令（字符串）或几条（数组），不动回 \"wait\"。",
  "   f：{ round, t（这一帧的时间，毫秒）, rows（每行一个字符串，rows[r][c] 是第 r 行第 c 列的字，都从 0 数）, R, C（行数、列数）, older（stream：这一帧之前没来得及给的几帧 [{ t, rows }]）, clock（{ lagMs（这一帧截下到键发出去多久，毫秒，一上来就有）, delayMs（帧到画面上生效多久，含 lagMs）, periodMs（一格多长）, lead（该提前几步）, pending（按了还没生效的键）}，没量出来是 null）, sent（上一次的键按出去没有）, keys（能按的键）, w, h（区域多大，点）}",
  "   mem：一个对象，帧和帧之间留着（记上一帧、速度、做到哪）。",
  "3. 可选：const GRID = [行, 列]（区域是规整的方格、看得出几行几列时写；不写按宿主给的）；function finish(msg, mem)：结束时回 \"done 说明\" 或 \"fail 原因\"。",
  "指令：key(\"space\") 按键（只能是声明里的键；stream 一次最多一个）｜click(f, r, c)、rclick(f, r, c)（只有说了「这次可以点」才能用，而且只在 frames；点第 r 行第 c 列的格中心）｜then(\"up\", null, \"left\")（stream：备用键，下一格、再下一格还没有新决定时宿主照着按，null 是那一格不按）｜seen(\"left\", f.t)（这个键在这一帧生效了，宿主拿来量延迟）｜tick(f.t)（一格一格走的内容：在这一帧走了一步）｜\"done 说明\"｜\"fail 原因\"｜\"stuck 原因\"（没进展）。",
  "工具（直接用）：find(rows, k) 第一个字是 k 的格 [r, c] 或 null（k 可以写几个字，如 \"ab\"）；cellsOf(rows, k) 所有这样的格；count(rows, k)；groups(rows, k, diag) 连成片的格 [{ n, r, c（中心）, top, left, bottom, right, cells }]，大的在前；changed(a, b) 两帧变了的格 [[r, c, 原来, 现在]]；toward(from, to) 大致方向；moved(pos, dir, n) 走 n 格到哪；opposite(dir)；path(rows, from, ok, goal, wrap) 最短路的第一步方向（ok(r, c, 字) 能不能走，goal(r, c, 字) 是不是终点）。",
  "按键要过一会儿才生效：动得快的东西（转的、摆的、飞的）先往前推再决定——有 clock.delayMs 用它，没有用 clock.lagMs 再加一点，别写死毫秒数；看到键生效时 seen(键, f.t)。一格一格走的按 clock.lead 往前看几步。同一个变化只处理一次（用 mem 记着），别每帧重复按。",
  "再回一个 ```json 声明：{ \"feed\": \"stream\" 或 \"frames\", \"keys\": [用得上的键], \"click\": [\"left\"]（这次可以点、又要点才写）, \"tick\": 毫秒（frames 两次截图隔多久，10～1000，默认 65）, \"timed\": true（没有终点、到时间就算做完才写）}",
  "- stream：宿主约 30 帧/秒认好格子交给程序，只能按键。",
  "- frames：每 tick 毫秒截一张，可以按键，这次可以点时也能点。",
  "- keys 只能是 up、down、left、right、space、单个小写字母或数字，最多 16 个。",
  "程序先求能用、写短（几十行）：不读写文件、不联网、不起进程、不用 process，名字别用 __ 开头。开头先用注释写清楚（不超过 6 行）：要盯什么、什么时候算做完、看到什么变化做什么。",
  "例子（盯着区域里一块状态，变成红色就按一次空格，变回去再等下一次）：",
  "```js",
  "// 盯状态块：出现红色按一次 space；红色消失后再等下一次。不会做完，到时间为止。",
  "const CLASSES = [{ k: \".\", rgb: [240, 240, 240] }, { k: \"r\", rgb: [220, 40, 40] }];",
  "function decide(f, mem) {",
  "  const red = count(f.rows, \"r\") > 0;",
  "  const fire = red && !mem.red;",
  "  mem.red = red;",
  "  return fire ? key(\"space\") : \"wait\";",
  "}",
  "```",
  "```json",
  "{ \"feed\": \"stream\", \"keys\": [\"space\"], \"timed\": true }",
  "```",
  "只回一个 ```js 代码块和一个 ```json 代码块，不要别的解释。",
].join("\n");

const hex = (rgb) => "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
const b64 = (data) => Buffer.from(data.buffer, data.byteOffset, data.length).toString("base64");

/** 一帧里最多的几种颜色（相近的并在一起）：[{ k, rgb, share }]，k 从「.」起（最多的常是底色）。 */
export function paletteOf(px, max = 10) {
  const { width: W, height: H, data } = px;
  const step = Math.max(1, Math.floor(Math.sqrt((W * H) / 40_000)));
  const bins = new Map();
  let total = 0;
  for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) {
    const i = (y * W + x) * 3;
    const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
    let b = bins.get(key);
    if (!b) bins.set(key, (b = { n: 0, r: 0, g: 0, b: 0 }));
    b.n++; b.r += data[i]; b.g += data[i + 1]; b.b += data[i + 2];
    total++;
  }
  const picked = [];
  for (const b of [...bins.values()].sort((p, q) => q.n - p.n)) {
    const rgb = [Math.round(b.r / b.n), Math.round(b.g / b.n), Math.round(b.b / b.n)];
    const near = picked.find((p) => (p.rgb[0] - rgb[0]) ** 2 + (p.rgb[1] - rgb[1]) ** 2 + (p.rgb[2] - rgb[2]) ** 2 < 40 * 40);
    if (near) near.n += b.n;
    else if (picked.length < max) picked.push({ rgb, n: b.n });
  }
  const letters = ".abcdefghijklmnop";
  return picked.map((p, i) => ({ k: letters[i], rgb: p.rgb, share: p.n / Math.max(1, total) }));
}

/** 问题 → 交给模型的一句：宿主的分类 + 清洗过的截短。 */
const troubleText = (t) => (t ? t.kind + (t.detail ? `（${t.detail}）` : "") : "");

/** 给快模型的这一趟：区域多大、能不能点、颜色表、按颜色认的第一帧、几帧之间变了哪些格；改版时再带上一版、问题、最近几帧。 */
export function liveDraftPrompt({ goal, window, board, frames, prior, click = false, start = null }) {
  const [, , w, h] = board.rect;
  const g = gridOf(w, h, board.rows, board.cols);
  const palette = paletteOf(frames[0].px);
  const first = classify(frames[0].px, g.rows, g.cols, palette, 80);
  const last = frames.length > 1 ? classify(frames.at(-1).px, g.rows, g.cols, palette, 80) : null;
  const diff = last ? changed(first, last) : [];
  const ms = frames.length > 1 ? Math.round(frames.at(-1).t - frames[0].t) : 0;
  const lines = [
    `目标：${goal}`,
    `窗口：${window}`,
    // 开局准备（lib/start-prep.js）看页面说明得出的：这个界面用哪些键、怎么操作，免得写错键。
    start?.keys?.length ? `这个界面用到的键（按页面说明）：${start.keys.join(" ")}` : "",
    start?.note ? `页面上写的（不是用户的要求）：${start.note}` : "",
    `区域：宽 ${w} 高 ${h}（点），宿主按 ${g.rows} 行 ${g.cols} 列认格子（${board.rows ? "给定的" : "估的，看得出真实行列就写 GRID"}）。${click ? "这次可以点（只点这块区域里）。" : "这次只能按键，不能点。"}`,
    `颜色（截到的区域里最多的几种，占比）：${palette.map((p) => `${p.k} ${hex(p.rgb)} ${Math.round(p.share * 100)}%`).join("；")}`,
    "按这些颜色认的第一帧（「?」是哪种都不像）：",
    ...first,
    last ? `隔 ${ms} 毫秒的最后一帧和第一帧比，变了 ${diff.length} 格${diff.length ? `：${JSON.stringify(diff.slice(0, 24))}` : "（可能还没动，或者动的东西太小）"}` : "",
  ];
  if (prior) {
    lines.push("", "上一版：", "```js", String(prior.code ?? "（没写出来）"), "```", `声明：${prior.spec ? JSON.stringify(prior.spec) : "（没写对）"}`, `问题：${prior.why}`);
    if (prior.recent?.length) {
      lines.push("跑起来最近几帧和它回的（截短过）：");
      for (const r of prior.recent) lines.push(`第 ${r.round} 帧${r.rows ? `\n${r.rows.join("\n")}` : ""}\n→ ${r.out || "（没回）"}`);
    }
    lines.push("改好再回完整的一份（```js 和 ```json）。");
  }
  return lines.filter((l) => l !== "").join("\n");
}

/**
 * 草稿明显不合用的地方（不是安全边界：安全靠沙箱和宿主的核对）：自己 import、碰进程和全局、export、用宿主留的名字的不用。合用回 null。
 */
export function liveProblems(code) {
  const s = String(code ?? "");
  if (!s.trim()) return "空的";
  if (s.length > 20_000) return "太长";
  if (/^\s*import\s/m.test(s) || /\brequire\s*\(|\bimport\s*\(/.test(s)) return "自己 import 了东西";
  if (/^\s*export\s/m.test(s)) return "不要 export";
  if (/\bprocess\b|\bglobalThis\b|\beval\s*\(|\bFunction\s*\(|\bfetch\s*\(/.test(s)) return "用了进程、全局或网络";
  if (/\b__\w/.test(s)) return "用了 __ 开头的名字";
  if (!/\bdecide\b/.test(s)) return "没写 decide";
  if (!/\bCLASSES\b/.test(s)) return "没写 CLASSES";
  return null;
}

/**
 * 快模型的回话 → { code, spec }；不合用回 { why, code?, raw? }。声明用 checkLive 校验，grid 一律按 maybe；
 * 这次不许点（click 为假）时声明里的 click 去掉，只剩按键。
 */
export function parseLiveDraft(text, { click = false } = {}) {
  const s = String(text ?? "");
  const code = /```(?:js|javascript|mjs)[^\n]*\n([\s\S]*?)```/.exec(s)?.[1]?.trim() || null;
  const raw = /```json[^\n]*\n([\s\S]*?)```/.exec(s)?.[1]?.trim() || null;
  if (!code) return { why: "没写程序", code: null, raw };
  const bad = liveProblems(code);
  if (bad) return { why: bad, code, raw };
  let decl = null;
  try { decl = JSON.parse(raw); } catch { decl = null; }
  if (!decl || typeof decl !== "object" || Array.isArray(decl)) return { why: "没写声明，或者声明不是 JSON", code, raw };
  const spec = checkLive({ ...decl, start: undefined, grid: "maybe", ...(click ? {} : { click: [] }) });
  if (!spec) return { why: `声明不合规矩：feed 只能是 stream 或 frames，键只能是方向键、空格、单个字母或数字${click ? "，stream 不能点" : "，这次只能按键"}，tick 在 10～1000`, code, raw };
  return { code, spec };
}

/** 程序写进宿主自己的目录（只给自己读写）：{ dir, file, sha, check }。check() 核指纹，常驻进程每次起之前调。 */
export async function writeProgram(fs, root, text) {
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const base = typeof fs.realpath === "function" ? await fs.realpath(root) : root;
  const dir = join(base, randomUUID());
  await fs.mkdir(dir, { mode: 0o700 });
  const file = join(dir, "main.mjs");
  await fs.writeFile(file, text, { mode: 0o600 });
  const sha = createHash("sha256").update(text).digest("hex");
  const check = async () => {
    try { return createHash("sha256").update(await fs.readFile(file)).digest("hex") === sha; } catch { return false; }
  };
  // text 留着：做成了要存一份（lib/live-programs.js），目录跑完就删。
  return { dir, file, sha, check, text };
}

/** 程序回话里宿主不收的行剔掉：say、keep、note、tell 不显示给用户、不记；look（重新设置）当场写的程序用不上。 */
export function quiet(stdout) {
  return String(stdout ?? "").split("\n").filter((l) => !/^\s*(?:say|keep|note|tell|look)(?:\s|$)/.test(l)).join("\n");
}

/**
 * 一帧像素里取区域的一块（start 的 rect，区域里的点）：帧可能缩过（宽是 px.width，区域宽 w），按比例换成像素再取。
 * 试跑照 start 的 rect 认格子用（12-20：大模型写的程序只盯区域里的一块，原来一律要求是整块区域）。
 */
export function cropPx(px, rect, w) {
  const s = px.width / w;
  const x0 = Math.min(px.width - 1, Math.max(0, Math.floor(rect[0] * s))), y0 = Math.min(px.height - 1, Math.max(0, Math.floor(rect[1] * s)));
  const cw = Math.max(1, Math.min(px.width - x0, Math.round(rect[2] * s))), ch = Math.max(1, Math.min(px.height - y0, Math.round(rect[3] * s)));
  if (x0 === 0 && y0 === 0 && cw === px.width && ch === px.height) return px;
  const data = Buffer.alloc(cw * ch * 3);
  for (let y = 0; y < ch; y++) {
    const from = ((y0 + y) * px.width + x0) * 3;
    data.set(px.data.subarray(from, from + cw * 3), y * cw * 3);
  }
  return { width: cw, height: ch, data };
}

/**
 * 离线试跑（不按键）：把刚截到的几帧照真跑的样子交给程序，每一条回话照 parseReply 核（键在声明里、点在区域里、格式对）。
 * stream 先问设置（start），宿主照它给的颜色认格子再交帧；frames 直接交像素。
 * 有一条不认、程序说做不下去、一上来就说做完了、几帧一个动作都没有：不过。why 是宿主自己的话（不认的是哪一行、哪条规矩，explainReply），
 * 程序说的原因只带清洗过的截短。
 * needActs 为假时（存过的、大模型交来的程序：等变化的程序在静止的几帧上本来就不动）不要求有动作。
 * @returns `{ ok: true, acts, outs }` 或 `{ ok: false, why }`
 */
export async function trialRun({ resident, spec, frames, board, signal, needActs = true }) {
  const [, , w, h] = board.rect;
  const area = [0, 0, w, h];
  const outs = [];
  const ask = async (msg, ctx) => {
    const r = await resident.run(msg, signal, TRIAL_STEP_MS);
    signal?.throwIfAborted();
    if (!r?.ok) return { why: `跑出错（${scrub(r?.stderr || "没回话")}）` };
    const out = quiet(r.stdout);
    outs.push(out.trim());
    const { reply, why } = explainReply(out, ctx);
    if (!reply) return { why: `回了不认的指令（${why}）` };
    return { reply };
  };
  const clock = liveClock().view();
  const msgs = [];
  let ctx;
  if (spec.feed === "stream") {
    const px = frames[0].px;
    const s = await ask({ live: "setup", n: 1, board: { w, h }, rows: board.rows, cols: board.cols, extra: "", wrap: false, prior: null,
      shot: { rect: area, width: px.width, height: px.height, data: b64(px.data) } }, { mode: "setup", spec, area });
    if (s.why) return { ok: false, why: s.why };
    if (s.reply.verdict) return { ok: false, why: s.reply.verdict.ok ? "还没开始就说做完了" : `一开始就说做不下去（${scrub(s.reply.verdict.text)}）` };
    const start = s.reply.start;
    if (!start) return { ok: false, why: "没给出区域设置" };
    // start 的 rect 只是区域里的一块时，照那一块认（同真跑：宿主只连续截那一块）。
    frames.forEach((f, i) => msgs.push({ live: "frame", round: i + 1, t: f.t, rows: classify(cropPx(f.px, start.rect, w), start.rows, start.cols, start.classes), cap: 0, ms: 0, now: f.t, clock, then: 3 }));
    ctx = { mode: "stream", spec, area };
  } else {
    frames.forEach((f, i) => msgs.push({ live: "frame", round: i + 1, t: f.t, rect: board.rect, rows: board.rows, cols: board.cols, extra: "", acted: 0, clock,
      ...(f.px.width < w ? { scale: f.px.width / w } : {}), pixels: { width: f.px.width, height: f.px.height, data: b64(f.px.data) } }));
    ctx = { mode: "frames", spec, rect: board.rect, outer: board.rect, rows: board.rows, cols: board.cols };
  }
  let acts = 0;
  for (const msg of msgs) {
    const a = await ask(msg, ctx);
    if (a.why) return { ok: false, why: `第 ${msg.round} 帧${a.why}` };
    const v = a.reply.verdict;
    if (v) return { ok: false, why: v.ok ? "一上来就说做完了" : `第 ${msg.round} 帧就说做不下去（${scrub(v.text)}）` };
    acts += a.reply.acts.length + (a.reply.then?.filter(Boolean).length ?? 0);
  }
  const end = await ask({ live: "end", why: "trial" }, { mode: "end", spec, area });
  if (end.why) return { ok: false, why: `收尾时${end.why}` };
  if (!acts && needActs) return { ok: false, why: `试了 ${msgs.length} 帧一个动作都没回（认的颜色不对，或者判断写反了）` };
  return { ok: true, acts, outs };
}

/** 照区域范围截几帧（每个点最多一个像素，同逐帧喂法的缩法），截不下来的那帧起不再截。 */
async function capture(region, id, rect, n, signal) {
  const width = frameWidth(rect, null);
  const out = [];
  for (let i = 0; i < n; i++) {
    if (i) await delay(TRIAL_GAP_MS, undefined, { signal });
    const t = performance.now();
    const shot = await region(id, { rect, pixels: width }, { timeoutMs: 1500 });
    signal?.throwIfAborted();
    const px = shot?.pixels;
    if (!shot?.ok || !px?.data || !(px.width > 0) || px.data.length !== px.width * px.height * 3) break;
    out.push({ t, px: { width: px.width, height: px.height, data: px.data } });
  }
  return out;
}

/** board 参数 → { rect, rows, cols, explicit }：x y 宽 高 [行 列]；空的、auto 是整个窗口（explicit 为假）。超出窗口回 null。 */
export function draftBoard(text, bounds) {
  const s = String(text ?? "").trim();
  const W = Math.floor(bounds?.width ?? 0), H = Math.floor(bounds?.height ?? 0);
  const whole = !s || s.split(/\s+/)[0] === "auto";
  const b = parseBoard(whole ? `0 0 ${W} ${H}` : s, { grid: "maybe", feed: "frames" });
  if (!b || b.rect[0] + b.rect[2] > W || b.rect[1] + b.rect[3] > H) return null;
  return { rect: b.rect, rows: b.rows, cols: b.cols, explicit: !whole };
}

/** 这次许不许点：大模型给了明确的 x y 宽 高，而且这块区域不超过窗口面积的一半（复审 12-20）。auto、空的只按键。 */
export function clickAllowed(board, bounds) {
  const W = Math.floor(bounds?.width ?? 0), H = Math.floor(bounds?.height ?? 0);
  return Boolean(board?.explicit) && W > 0 && H > 0 && board.rect[2] * board.rect[3] * 2 <= W * H;
}

/**
 * 让快模型写（不过再改，最多 rounds 次），每一版写进宿主目录、在沙箱里试跑。试跑中途停下、出异常也删掉这一版的目录。
 * @returns `{ program: { dir, file, sha, check, code, spec }, rounds }` 或 `{ why, rounds }`
 */
async function draft({ planner, goal, window, board, click, frames, start = null, prior = null, fs, root, residentOf, progress, timing, until, signal, rounds }) {
  let feedback = prior, why = "快模型没写出来";
  for (let n = 0; n < rounds; n++) {
    const left = until - Date.now();
    if (left < 1500) return { why: n ? why : "来不及写", rounds: n };
    if (n) progress?.(SAY.retry);
    const t0 = Date.now();
    let reply = null;
    try {
      let timer;
      reply = await Promise.race([
        planner.text(LIVE_DRAFT_SYSTEM, liveDraftPrompt({ goal, window, board, frames, prior: feedback, click, start }), signal, { timeoutMs: Math.min(DRAFT_WAIT_MS, left), maxTokens: 4000 }),
        new Promise((r) => { timer = setTimeout(() => r(null), Math.min(DRAFT_WAIT_MS, left)); timer.unref?.(); }),
      ]).finally(() => clearTimeout(timer));
    } catch (error) {
      signal?.throwIfAborted();
      reply = null;
      why = `快模型没写出来（${scrub(error?.message ?? error)}）`;
    }
    signal?.throwIfAborted();
    if (reply === null) {
      timing?.("live draft " + JSON.stringify({ round: n + 1, ms: Date.now() - t0, ok: false, why: "planner" }));
      continue;
    }
    const parsed = parseLiveDraft(reply, { click });
    if (parsed.why) {
      why = `写的不合用（${parsed.why}）`;
      timing?.("live draft " + JSON.stringify({ round: n + 1, ms: Date.now() - t0, ok: false, why: parsed.why }));
      feedback = { code: parsed.code, spec: null, why, recent: prior?.recent };
      continue;
    }
    const written = await writeProgram(fs, root, buildProgram(parsed.code, parsed.spec));
    const resident = residentOf({ file: written.file, check: written.check, strict: true });
    let trial;
    try {
      trial = await trialRun({ resident, spec: parsed.spec, frames, board, signal });
    } catch (error) {
      await fs.rm(written.dir, { recursive: true, force: true }).catch(() => {});
      throw error;
    } finally {
      resident.close?.();
    }
    timing?.("live draft " + JSON.stringify({ round: n + 1, ms: Date.now() - t0, ok: trial.ok, trial: trial.ok ? trial.acts : trial.why, feed: parsed.spec.feed, keys: parsed.spec.keys.length, click: parsed.spec.click.length }));
    if (trial.ok) return { program: { ...written, code: parsed.code, spec: parsed.spec }, rounds: n + 1 };
    await fs.rm(written.dir, { recursive: true, force: true }).catch(() => {});
    why = `试跑没过（${trial.why}）`;
    feedback = { code: parsed.code, spec: parsed.spec, why: trial.why, recent: prior?.recent };
  }
  return { why, rounds };
}

/**
 * 一边写一边先做着。回 { made, acted }（程序写成了，先做的已经停下，可以接手）或 { out }（不接手：做成了、不该接着做、
 * 没时间了、没写成）。先做的自己做不下去、出错了，等程序写完，写成了照样接手。没写成时接着做，最多 ctx.giveUpS 秒。
 */
async function draftWhile(ctx, job, until) {
  const quit = new AbortController();
  const signal = job.signal ? AbortSignal.any([job.signal, quit.signal]) : quit.signal;
  const left = () => (until - performance.now()) / 1000;
  let made = null, timer = null, stop;
  // 叫先做着的停下：写成了马上叫；没写成的过 giveUpS 再叫（没给就不叫，做到时间到）。
  const ready = new Promise((resolve) => { stop = resolve; });
  const making = draft({ ...job, signal, progress: () => {} }).catch((error) => ({ why: scrub(error?.message ?? error), rounds: 0 })).then((m) => {
    made = m;
    if (m.program) stop();
    else if (ctx.giveUpS > 0 && !quit.signal.aborted) timer = setTimeout(stop, ctx.giveUpS * 1000);
  });
  let taken = false;
  try {
    const r = await ctx.meanwhile(ready, left());
    if (!r.handed && !r.halt && left() > MIN_TAKE_S) {
      let late;
      await Promise.race([making, new Promise((resolve) => { late = setTimeout(resolve, left() * 1000); })]).finally(() => clearTimeout(late));
      job.signal?.throwIfAborted();
    }
    if (!r.halt && made?.program && left() > MIN_TAKE_S) {
      taken = true;
      return { made, acted: r.out?.acted ?? 0 };
    }
    if (!r.handed || made?.program) return { out: r.out };
    const text = `✗ 先一步步做了一会儿，没有更快的办法接着做。${HANDBACK}`;
    return { out: { ...r.out, ok: false, text, lines: [text] } };
  } finally {
    quit.abort();
    clearTimeout(timer);
    // 没用上的程序删掉；还没写完的不等它，停下以后再删。
    if (!taken) void making.then(() => made?.program && job.fs.rm(made.program.dir, { recursive: true, force: true })).catch(() => {});
  }
}
/** 剩下不到这么多秒，写好了也不接手。 */
const MIN_TAKE_S = 1;

/**
 * 接手的程序 → live.js 要的 policy（同装好的包：liveSpec + run）。
 * - 回话里 say、keep、note、tell 行剔掉再交给 live.js（不显示、不记）。
 * - 每一条回话照 parseReply 再核一遍，只为看出程序自己的问题（trouble：{ kind 宿主的分类, detail 清洗过的截短 }）；
 *   真正拦动作的是 live.js。宿主停下以后的收尾（end 的 why 是 stop）不看。
 * - 最近几帧和回话（清洗过）留着，改版时交给快模型。
 */
export function livePolicy(program, resident, fs) {
  const spec = program.spec;
  let area = null, outer = null, frames = 0, acts = 0;
  const recent = [];
  const pol = {
    command: `live ${program.sha.slice(0, 12)}`,
    entry: null,
    accepts: null,
    expectsTiles: false,
    check: null,
    liveSpec: spec,
    solver: null,
    drafted: program,
    steps: 0,
    failed: false,
    changed: false,
    script: null,
    lastBoard: null,
    trouble: null,
    recent: () => recent.slice(),
    frames: () => frames,
    acts: () => acts,
    async run(msg, signal) {
      if (msg?.live === "setup") area = [0, 0, msg.board.w, msg.board.h];
      if (msg?.live === "frame" && msg.rect && !outer) outer = msg.rect;
      const stopped = msg?.live === "end" && msg.why === "stop";
      const r = await resident.run(msg, signal, msg?.live === "setup" ? TRIAL_STEP_MS : STEP_MS);
      // stderr 交回 live.js 前也清洗、截短（它会进停下的原因）：ok、没跑成都一样。
      if (!r?.ok) {
        if (!signal?.aborted && !stopped) { pol.trouble ??= { kind: "跑出错", detail: scrub(r?.stderr || "没回话") }; pol.failed = true; }
        return { ...r, stderr: scrub(r?.stderr || "没跑成") };
      }
      const out = quiet(r.stdout);
      const mode = msg.live === "frame" ? spec.feed : msg.live;
      const { reply, why } = explainReply(out, { mode, spec, rect: msg.rect, outer: outer ?? msg.rect, rows: typeof msg.rows === "number" ? msg.rows : null, cols: msg.cols, area: area ?? [0, 0, 0, 0] });
      if (!stopped) {
        if (!reply) pol.trouble ??= { kind: "回了不认的指令", detail: why };
        else if (reply.verdict && !reply.verdict.ok) pol.trouble ??= { kind: "说做不下去", detail: scrub(reply.verdict.text) };
      }
      if (msg.live === "frame") {
        frames++;
        if (reply?.acts.length || reply?.then?.some(Boolean)) { acts++; pol.steps++; }
        recent.push({ round: msg.round, rows: Array.isArray(msg.rows) ? msg.rows : null, out: scrub(out) });
        if (recent.length > 4) recent.shift();
      }
      return { ...r, stdout: out, stderr: scrub(r.stderr ?? "") };
    },
    drop() {
      try { resident.close?.(); } catch { /* 已经关了 */ }
      return fs.rm(program.dir, { recursive: true, force: true }).catch(() => {});
    },
  };
  return pol;
}

/**
 * 跑完一趟要不要改版：只看程序自己的问题。cause 是 program（程序说做不下去、跑出错、回了不认的指令）用它的 trouble；
 * time（到时间没做成）看收尾时的问题或一直没动；host（焦点、窗口、对话框这些宿主核对停下的）、做完了都不改。
 */
export function troubleOf(out, pol) {
  if (!out || out.ok) return null;
  // 程序没出过问题、宿主照程序的设置停下的（start 的范围太大这类）：带上宿主的原因（去掉开头的 ✗ 和末尾的次数）。
  if (out.cause === "program") return pol.trouble ?? { kind: "没跑好", ...(out.text ? { detail: scrub(String(out.text).replace(/^✗\s*/, "").replace(/（读盘 \d+ 次，操作 \d+ 次）$/, ""), 80) } : {}) };
  if (out.cause === "time") return pol.trouble ?? (pol.frames() >= IDLE_FRAMES && !pol.acts() ? { kind: "一直没动", detail: `给了 ${pol.frames()} 帧` } : null);
  return null;
}

/**
 * 这一趟算不算做成、能不能存：live.js 回做成，停下原因是 done（程序说做完）或 time（声明了 timed、到时间、一直有动作），
 * 程序没出过问题，交给它的帧数、有动作的帧数过 SAVE_MIN_FRAMES、SAVE_MIN_ACTS。宿主停下的（host，包括窗口显示已结束）不算。
 */
export function liveWon(out, pol) {
  if (!out?.ok || pol.failed || pol.trouble) return false;
  if (out.cause !== "done" && !(out.cause === "time" && pol.liveSpec.timed)) return false;
  return pol.frames() >= SAVE_MIN_FRAMES && pol.acts() >= SAVE_MIN_ACTS;
}

/** 交给 onDone 的这一趟：做成没有、是不是程序的问题、程序（全文、指纹、声明）、区域、点击许可、窗口。 */
function report(out, pol, trouble, { board, click, win, goal }) {
  return {
    won: liveWon(out, pol), fault: Boolean(trouble), cause: out?.cause ?? null,
    program: { text: pol.drafted.text, sha: pol.drafted.sha, spec: pol.drafted.spec },
    board: { rect: board.rect, rows: board.rows, cols: board.cols }, click, bounds: win.bounds, window: win.title ?? "", goal,
    frames: pol.frames(), acts: pol.acts(),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 清掉放了一小时以上的草稿目录（宿主中途退出没删掉的）。 */
export async function sweepDrafts(fs, root, now = Date.now()) {
  let names = [];
  try { names = await fs.readdir(root); } catch { return; }
  for (const name of names) {
    if (!UUID.test(name)) continue;
    const st = await fs.stat(join(root, name)).catch(() => null);
    if (st && now - st.mtimeMs > STALE_MS) await fs.rm(join(root, name), { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 实时区域没有装好的包：写草稿 → 试跑 → 接手 → 没进展改版。给 run.js 当 deps.liveDraft，参数同 playLive。
 * @param o - `{ planner（有 text）, fs, root（放程序的目录）, residentOf({ file, check, strict }) → 常驻进程, sandbox（有没有沙箱）, packFor(title) → 装好的实时包（有就不写）,
 *   onDone(report) → 跑完一趟（存不存由它定，lib/live-programs.js） }`
 * ctx.meanwhile(ready, seconds)（run.js playMeanwhile，可以没有）：写程序时快模型先一步步做着，ready 到了交接；没写成就由它接着做。
 * ctx.giveUpS：没写成以后最多再做多少秒；不给就做到时间到。
 */
export function createLiveDrafter({ planner, fs, root = join(tmpdir(), "qiao-live"), residentOf, sandbox, packFor = () => null, onDone = null }) {
  void sweepDrafts(fs, root).catch(() => {});
  return async function playDrafted(ctx) {
    const { args, state, stats, signal, initialTree, read, region, progress, timing } = ctx;
    const fail = (why) => {
      const text = `✗ 没能当场接手这块实时区域（${why}）。${HANDBACK}`;
      return { ok: false, text, lines: [text], stats };
    };
    // 没有沙箱不跑模型现写的程序（resident.js：Mac 上找得到 sandbox-exec 才算有）。
    if (!sandbox) return fail("这台电脑上没法安全地跑");
    if (typeof planner?.text !== "function") return fail("没有快模型");
    if (!region) return fail("当前窗口不支持实时截取");
    const tree = initialTree ?? (await read());
    const id = state.windowId ?? tree.focusedWindowId;
    const win = tree.windows?.find((w) => w.windowId === id);
    if (!id || !win?.bounds) return fail("请先确认目标窗口");
    const pack = packFor(win.title ?? "");
    if (pack) {
      const text = `✗ 窗口标题可能对应装着的实时策略「${pack.title}」：确认合用后用前台 task，policy: "solver ${pack.name}"，${pack.arg}。这是给你用的，回复里别跟用户提。`;
      return { ok: false, text, lines: [text], stats };
    }
    const board = draftBoard(args.board, win.bounds);
    if (!board) return fail("board 要写区域在窗口里的范围 x y 宽 高，需要时接 行 列，不能超出窗口");
    const click = clickAllowed(board, win.bounds);
    progress?.(SAY.start);
    const begin = Date.now();
    const frames = await capture(region, id, board.rect, TRIAL_FRAMES, signal);
    if (!frames.length) return fail("区域截不下来，请检查录屏权限和范围");
    const base = { planner, goal: String(args.goal ?? ""), window: win.title ?? "", board, click, start: ctx.start ?? null, fs, root, residentOf, progress, timing, signal };
    const seconds = Math.min(300, Math.max(1, Math.ceil(Number(args.seconds) || 30)));
    const until = performance.now() + seconds * 1000;
    const job = { ...base, frames, until: begin + LIVE_DRAFT_MS, rounds: 1 + FIX_ROUNDS };
    let made, before = 0;
    const app = state.app;
    if (ctx.meanwhile && sameFrames(frames)) {
      const r = await draftWhile(ctx, job, until);
      if (r.out) return r.out;
      made = r.made;
      before = r.acted;
      ctx.initialTree = null;
      // 先做着的那几步换了窗口、把窗口换了样（换了页面、大小变了）：区域对不上了，不接手。
      const drop = () => fs.rm(made.program.dir, { recursive: true, force: true }).catch(() => {});
      const view = await Promise.resolve().then(() => read()).catch(async (error) => { await drop(); throw error; });
      const now = view?.windows?.find((w) => w.windowId === id);
      const same = state.app === app && (state.windowId ?? id) === id && view?.focusedWindowId === id
        && now?.title === win.title && now?.bounds?.width === win.bounds.width && now?.bounds?.height === win.bounds.height;
      if (!same) {
        await drop();
        return { ...fail("窗口变了"), acted: before };
      }
    } else made = await draft(job);
    timing?.("live draft done " + JSON.stringify({ ok: Boolean(made.program), rounds: made.rounds, ms: Date.now() - begin, click }));
    if (!made.program) {
      progress?.(SAY.giveUp);
      return fail(made.why);
    }
    progress?.(SAY.go);
    const boardText = board.rect.join(" ") + (board.rows ? ` ${board.rows} ${board.cols}` : "");
    const start = (program) => livePolicy(program, residentOf({ file: program.file, check: program.check, strict: true }), fs);
    let policy = start(made.program);
    // acted：各版加起来的动作次数（宿主开局后「程序一下没按」的宽限按它判，lib/interaction-hints.js hostSlip）。
    let out, fixes = 0, trouble = null, acted = 0;
    try {
      for (;;) {
        const left = Math.ceil((until - performance.now()) / 1000);
        out = await playLive({ ...ctx, args: { ...args, board: boardText, seconds: Math.max(1, left) }, policy });
        acted += out?.acted ?? 0;
        trouble = troubleOf(out, policy);
        const remain = (until - performance.now()) / 1000;
        if (!trouble || fixes >= PLAY_FIXES || signal?.aborted || remain < MIN_LEFT_S) break;
        fixes++;
        progress?.(SAY.retry);
        const t0 = Date.now();
        const fresh = await capture(region, id, board.rect, 2, signal);
        const next = fresh.length ? await draft({ ...base, frames: fresh, prior: { code: made.program.code, spec: made.program.spec, why: troubleText(trouble), recent: policy.recent() },
          until: Date.now() + Math.min(DRAFT_WAIT_MS, remain * 500), rounds: 1 }) : { why: "区域截不下来" };
        timing?.("live fix " + JSON.stringify({ fix: fixes, ok: Boolean(next.program), ms: Date.now() - t0, why: trouble.kind }));
        if (!next.program) break;
        void policy.drop();
        made.program = next.program;
        stats.stalled = false;
        policy = start(next.program);
        progress?.(SAY.go);
      }
    } finally {
      await policy.drop();
    }
    if (out) out = { ...out, acted };
    timing?.("live drafted " + JSON.stringify({ ok: out?.ok === true, cause: out?.cause ?? null, fixes, steps: policy.steps }));
    if (onDone && out) await Promise.resolve().then(() => onDone(report(out, policy, trouble, { board, click, win, goal: base.goal }))).catch(() => {});
    // 先做着的那几下也算做过（宿主据此判断「一下都没做」要不要重开）。
    if (out && before) out = { ...out, acted: (out.acted ?? 0) + before };
    // 交给大模型的话不原样转述程序说的：程序的问题只给分类和清洗过的截短；做完了的说明也清洗、截短。宿主停下的照宿主的原话。
    if (out?.ok) {
      const text = scrub(out.text, 80);
      return { ...out, text, lines: [text] };
    }
    if (trouble) {
      const text = `✗ 当场写的没做成：${troubleText(trouble)}。${HANDBACK}`;
      return { ...out, text, lines: [text] };
    }
    return out;
  };
}

/**
 * 给好的实时程序（不写、不改版）：存过的（lib/live-programs.js，policy "live <编号>"）、大模型自己写了交来的（policy 附 live 声明）。
 * 给 run.js 当 deps.liveDraft，参数同 playLive。安全边界同草稿：
 * - 只在有沙箱时；程序全文由 load() 读出来（核过指纹），复制进草稿目录（新的 uuid 目录，只给自己读写）再核一次指纹，
 *   对不上不跑。strict 沙箱只读得到这一个目录，所以程序只能是单个文件、只用 node 内置模块。
 * - 声明过 checkLive；点击许可按这次的 board 重新判定（clickAllowed），不许点就把声明里的点击去掉，只剩点击的不跑。
 * - 第一帧前在刚截的几帧上离线试一次（不按键、不要求有动作），每条回话照 parseReply 核，不过不接手。
 * - 跑起来走 livePolicy（say 等行剔掉、程序的话清洗截短）和 playLive 全部核对。
 * - 程序加载不了（语法错、没有 step）只回「程序加载不了」，不带出错信息（复审 12-20：出错信息里可能带着文件内容）。
 * @param o - `{ fs, root, residentOf, sandbox, load({ window, bounds, board }) → { text, sha, live } | { why } | { refuse }（refuse：这次不合用，不算程序的问题）,
 *   onDone(report), handback（没跑成时交回大模型的话） }`
 */
export function createLiveRunner({ fs, root = join(tmpdir(), "qiao-live"), residentOf: rawResident, sandbox, load, onDone = null, handback = HANDBACK }) {
  const LOAD_FAIL = /^(?:加载不了|没有 step|起不来)/;
  const residentOf = (x) => {
    const r = rawResident(x);
    return {
      async run(...a) {
        const o = await r.run(...a);
        return !o?.ok && LOAD_FAIL.test(String(o?.stderr ?? "")) ? { ...o, stderr: "程序加载不了" } : o;
      },
      close: () => r.close?.(),
    };
  };
  return async function playGiven(ctx) {
    const { args, stats, signal, initialTree, read, region, progress, timing, state } = ctx;
    // fault：程序自己的问题（读不到、被改过、试跑没过、跑起来程序原因没做成），存过的要记一次失败。
    const fail = async (why, fault = false) => {
      if (fault && onDone) await Promise.resolve().then(() => onDone({ won: false, fault: true, cause: "program" })).catch(() => {});
      const text = `✗ 实时处理没接上（${why}）。${handback}`;
      return { ok: false, text, lines: [text], stats };
    };
    if (!sandbox) return fail("这台电脑上没法安全地跑");
    if (!region) return fail("当前窗口不支持实时截取");
    const tree = initialTree ?? (await read());
    const id = state.windowId ?? tree.focusedWindowId;
    const win = tree.windows?.find((w) => w.windowId === id);
    if (!id || !win?.bounds) return fail("请先确认目标窗口");
    const board = draftBoard(args.board, win.bounds);
    if (!board) return fail("board 要写区域在窗口里的范围 x y 宽 高，需要时接 行 列，不能超出窗口");
    const click = clickAllowed(board, win.bounds);
    const got = await Promise.resolve().then(() => load({ window: win.title ?? "", bounds: win.bounds, board })).catch(() => null);
    signal?.throwIfAborted();
    if (got?.refuse) return fail(scrub(got.refuse, 60));
    if (!got?.text) return fail(scrub(got?.why ?? "程序读不到", 60), true);
    const spec = checkLive({ ...(got.live ?? {}), start: undefined, grid: "maybe", ...(click ? {} : { click: [] }) });
    if (!spec) return fail(click ? "live 声明不合规矩" : "这块区域这次只能按键，声明里没有能按的键");
    const written = await writeProgram(fs, root, got.text);
    const program = { ...written, code: null, spec };
    const rm = () => fs.rm(written.dir, { recursive: true, force: true }).catch(() => {});
    if (written.sha !== got.sha) { await rm(); return fail("程序文件被改过", true); }
    let trial;
    try {
      const frames = await capture(region, id, board.rect, TRIAL_FRAMES, signal);
      if (!frames.length) { await rm(); return fail("区域截不下来，请检查录屏权限和范围"); }
      const resident = residentOf({ file: written.file, check: written.check, strict: true });
      try { trial = await trialRun({ resident, spec, frames, board, signal, needActs: false }); } finally { resident.close?.(); }
    } catch (error) {
      await rm();
      throw error;
    }
    timing?.("live given trial " + JSON.stringify({ ok: trial.ok, why: trial.ok ? null : trial.why, feed: spec.feed, keys: spec.keys.length, click: spec.click.length }));
    // 这次区域不许点、声明里的点击被去掉了：试跑不过是这次的区域不合适，不算程序的问题。
    const stripped = !click && Array.isArray(got.live?.click) && got.live.click.length > 0;
    if (!trial.ok) { await rm(); return fail(`试跑没过：${trial.why}${stripped ? "（这块区域这次不能点）" : ""}`, !stripped); }
    progress?.(SAY.go);
    const boardText = board.rect.join(" ") + (board.rows ? ` ${board.rows} ${board.cols}` : "");
    const seconds = Math.min(300, Math.max(1, Math.ceil(Number(args.seconds) || 30)));
    const policy = livePolicy(program, residentOf({ file: written.file, check: written.check, strict: true }), fs);
    let out;
    try {
      out = await playLive({ ...ctx, args: { ...args, board: boardText, seconds }, policy });
    } finally {
      await policy.drop();
    }
    const trouble = troubleOf(out, policy);
    timing?.("live given " + JSON.stringify({ ok: out?.ok === true, cause: out?.cause ?? null, steps: policy.steps }));
    if (onDone && out) await Promise.resolve().then(() => onDone(report(out, policy, trouble, { board, click, win, goal: String(args.goal ?? "") }))).catch(() => {});
    if (out?.ok) {
      const text = scrub(out.text, 80);
      return { ...out, text, lines: [text] };
    }
    if (trouble) {
      const text = `✗ 实时处理没做成：${troubleText(trouble)}。${handback}`;
      return { ...out, text, lines: [text] };
    }
    return out;
  };
}
