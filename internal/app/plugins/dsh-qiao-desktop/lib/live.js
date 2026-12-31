/**
 * 实时盘面（前台 task + 声明了 match.live 的解法包，lib/solvers.js）：宿主只管截图、交给解法、照解法回的通用动作做，
 * 全程守住安全边界；盘面怎么从像素里读、参数怎么写、怎么量盘面、给用户的提示，都在解法包里。
 *
 * 两种喂法（solver.json 的 live.feed）：
 * - frames：每轮按盘面范围截一张（每个点一个像素），RGB 按 base64 交给解法；解法回动作，宿主做完隔 tick 毫秒再截。
 * - stream：先「设置」——宿主截盘面交给解法，解法可以要求再截某一块（look），最后回 start：盘面在哪、几行几列、
 *   每类格子的颜色（classes）、要盯的区域（areas）。宿主照这个连续截屏，每格认成一个字，每帧交给解法；
 *   解法忙时只留最新一帧去问，中间的帧一起捎上（frames），解法自己核对动没动。解法也可以中途回 look 重新设置。
 *
 * 宿主 → 解法（常驻进程，一行 JSON，lib/resident.js）：
 *   { live: "setup", n, board: { w, h }, rows, cols, extra, wrap, prior, started?, shot: { rect, width, height, data(base64) } | null }
 *   { live: "frame", round, t, rows | pixels, areas?, cap?, ms?, now?, frames?, rect?, extra?, acted?, sent?, started?, wrap?, clock }
 *   waiting（setup，n 是 0，声明了 live.prepare 的才有）：还没开局，盖着开始画面也照样截给解法：能先量的（盘面在哪、几行几列）先量好记着，
 *   回 wait 或 note，别按键、别下结论。之后宿主按开局键，马上重新从 n 1 开始 setup（带 started），解法只看一眼盘面里有什么就回 start。
 *   wrap（setup）：边缘环绕。看当前窗口里的开关；开关不在树里（设置弹层关了）时沿用这个窗口 2 分钟内看到的值，过了按有墙。
 *   wrap（stream 的帧）：宿主从运动认出了环绕（动点从一边最外一格走出去、从对边同一行或同一列进来，又接着走了一步，
 *   lib/grid-boundary.js edgeWrapWatch），从那一帧起每帧带 wrap: true；解法收到就把这一局按环绕算（路径、移动确认）。
 *   started：宿主交出去之前已经按页面上写的开过局、画面动了（开局准备，lib/start-prep.js）。只在 setup 和逐帧喂法的第一帧带；
 *   解法见到它就别再自己按开局键（不认这一项的解法：画面在动时本来也不会按）。
 *   clock：截帧到键发出去多久（lagMs，一上来就有）、按键要多久生效、游戏多快、该提前几步、哪些键按了还没生效（lib/live-clock.js 的 view）。
 *   then（stream）：宿主收几个备用键（见下面的 then）；没有这一项的宿主不认 then，别回。
 *   { live: "end", why, sent? }
 *   sent：上一次回的键宿主做没做（{ key, ok, t, at }；ok 为 false 是画面已经往前走了或没核对过，没按）。
 *   核对时来的新帧格子和区域都和做决定那帧一样，不算往前走，照按（新帧下一轮再问）；按键后交来的帧可能是按之前截的，别当成键没生效再按。
 *   宿主的时间（t、now、at）都是宿主 performance.now() 那一套，解法要比时间就用这些，不用自己的钟。
 * 解法 → 宿主（一段文字，一行一条）：
 *   wait｜done [说明]｜fail 原因｜stuck 原因（没进展，宿主按卡住处理）｜unread 原因（一下都没做、盘面认不出来：宿主换别的办法接着做，frames）
 *   key 键…（只能是声明过的键）｜click 目标…｜rclick 目标…（目标：格子序号 i，或 @x,y 盘面里的点）
 *   rect x y 宽 高（frames：以后只截这一块，不能超出原来的范围）｜look [x y 宽 高 [像素宽]]（stream：再截一块看）
 *   start {…}（stream 的设置）｜say 提示（给用户看的一句话）｜note {…}（记进耗时记录）｜tell 名字 {…}（单独一行耗时记录）
 *   keep {rows, cols, threshold}（只在 end 里：记住这个窗口的盘面行列，下次 setup 的 prior 带上）
 *   seen 键 帧时间（这个键在这一帧生效了）｜tick 帧时间（游戏在这一帧走了一步）｜forget 键（这个键不计时）：宿主拿来算 clock（lib/live-clock.js）
 *   then 键｜then .（这一格不按）｜then -（作废）（stream，键和 . 最多 3 行，第 i 行管决定之后第 i 格）：备用键。这一帧之后 1.25 格、2.25 格…（clock 的每格时长）还没有新的决定（掉了帧、解法慢），
 *   宿主照它们一格一格按（按前照常核对窗口）。一格一格走、转弯要卡在那一格的玩法用它，掉一帧不至于错过。
 *   - 只有带 then、then -（作废）或带按键的回复才换掉备用键；同一格里的中间帧回 wait 不动它。
 *   - 这一条的按键没按出去（画面已经往前走了）时备用键也不要；回 look 时作废。
 *   - 赶不上那一格的不按（回得太晚）；离上一次按键不到半格的不按（游戏一格常只认最后一个键）。
 *   - 解法新决定的键要是刚被宿主按过备用键（帧之后按的，同一个键），不再按一次。
 */
import { shotDenied } from "./denied.js";
import { setTimeout as delay } from "node:timers/promises";
import { edgeToggle, edgeWrapWatch, rememberedEdges } from "./grid-boundary.js";
import { keyboardReady } from "./interaction-hints.js";
import { liveClock } from "./live-clock.js";

/** 一次回话最多几个动作。 */
const MAX_ACTS = 12;
/** 一次回话最多几个备用键（then）。 */
const MAX_THEN = 3;
/** 一次设置最多截几张。 */
const MAX_LOOKS = 6;
/** 刚开过局：盖着的开始画面可能还在淡出，多看几眼，每眼隔这么久。 */
const OPEN_LOOKS = 7;
const OPEN_LOOK_MS = 35;
/** 开发版记录（frames 喂法）：没动作、没说话的帧每隔这么多帧记一帧。 */
export const LIVE_LOG_EVERY = 10;
/** 开发版记录：盘面截图最多隔这么久存一张（数量上限在 index.js 的 frameLogger）。 */
export const LIVE_SHOT_MS = 1000;

/** board 参数怎么写（给模型看的错误提示）。 */
export const BOARD_HELP = "board 填盘面在窗口里的范围：x y 宽 高（和 click @x,y 一样的写法），需要时接 行 列，策略要的其余参数接在后面（写法见 op solvers）";

/** 模型把 board 写成对象时各项的叫法（12-25：说明写的是「x y 宽 高 行 列 总雷数」一串，模型交来 {"x":…,"w":…,"行":…}，4 次都没认出）。 */
const BOARD_KEYS = [["x", "left"], ["y", "top"], ["w", "width", "宽", "宽度"], ["h", "height", "高", "高度"], ["rows", "row", "行", "行数"], ["cols", "col", "columns", "列", "列数"]];
/** 同一个意思写了几遍的只留一个。 */
const BOARD_SAME = [["总雷数", "雷数", "mines", "mineCount", "totalMines"]];

/**
 * 模型写的 board → 说明里的那一串「x y 宽 高 [行 列] [其余参数]」。字符串原样回；对象按名字排好，其余参数照写的先后接在后面；
 * 数组按顺序接起来；对象、数组写成 JSON 字符串的也认。缺了范围、值不是数或字的认不出，回 JSON 原文（后面照旧报没写对）。
 */
export function boardText(board) {
  let v = board;
  if (typeof v === "string") {
    if (!/^\s*[{[]/.test(v)) return v;
    try { v = JSON.parse(v); } catch { return board; }
  }
  if (v == null || typeof v !== "object") return v;
  const raw = JSON.stringify(v);
  const plain = (x) => (typeof x === "number" && Number.isFinite(x)) || (typeof x === "string" && x.trim() !== "");
  const say = (x) => (typeof x === "number" ? String(Math.round(x)) : x.trim());
  if (Array.isArray(v)) return v.length && v.every(plain) ? v.map(say).join(" ") : raw;
  if (v.auto === true) return "auto";
  const left = new Map(Object.entries(v).filter(([, x]) => x != null));
  const take = (names) => {
    const hits = names.filter((n) => left.has(n)).map((n) => left.get(n));
    for (const n of names) left.delete(n);
    // 同一项写了两遍、数还不一样：不猜。
    return new Set(hits.map(String)).size > 1 ? NaN : hits[0];
  };
  const [x, y, w, h, rows, cols] = BOARD_KEYS.map(take);
  const num = (n) => plain(n) && Number.isFinite(Number(n));
  if (![x, y, w, h].every(num) || (rows === undefined) !== (cols === undefined) || (rows !== undefined && ![rows, cols].every(num))) return raw;
  for (const names of BOARD_SAME) {
    const first = names.find((n) => left.has(n));
    if (!first) continue;
    const value = take(names);
    if (!plain(value)) return raw;
    left.set(first, value);
  }
  const rest = [...left.values()];
  if (!rest.every(plain)) return raw;
  return [x, y, w, h, ...(rows === undefined ? [] : [rows, cols])].map((n) => Math.round(Number(n))).concat(rest.map(say)).join(" ");
}

/**
 * board 参数 → { rect, rows, cols, extra } 或 { auto: true, … }；不合规矩回 null。
 * 范围后面紧跟两个整数当行列（声明 grid 为 none 的除外），再往后原样交给解法。
 */
export function parseBoard(text, spec) {
  const s = String(text ?? "").trim() || (spec?.grid === "maybe" ? "auto" : "");
  const parts = s.split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  if (parts[0] === "auto") return spec.grid === "maybe" && spec.feed === "stream" ? { auto: true, rows: null, cols: null, extra: parts.slice(1).join(" ").slice(0, 200) } : null;
  const nums = parts.slice(0, 4).map(Number);
  if (nums.length < 4 || !nums.every(Number.isSafeInteger)) return null;
  const [x, y, w, h] = nums;
  let rest = parts.slice(4), rows = null, cols = null;
  if (spec.grid !== "none" && rest.length >= 2 && /^\d{1,3}$/.test(rest[0]) && /^\d{1,3}$/.test(rest[1])) {
    rows = Number(rest[0]);
    cols = Number(rest[1]);
    rest = rest.slice(2);
  }
  // 盘面范围（窗口里的点）：逐帧最长 2048、最多 400 万点，连续画面最长 4096、最多 800 万点（逐帧交给包前还会按 frameWidth 缩）。
  const maxSide = spec.feed === "frames" ? 2048 : 4096;
  const maxArea = spec.feed === "frames" ? 4_000_000 : 8_000_000;
  if (x < 0 || y < 0 || Math.min(w, h) < 16 || Math.max(w, h) > maxSide || w * h > maxArea) return null;
  if (spec.grid === "need" && !rows) return null;
  if (rows && (Math.min(rows, cols) < 2 || Math.max(rows, cols) > 64 || w < cols * 3 || h < rows * 3)) return null;
  return { rect: [x, y, w, h], rows, cols, extra: rest.join(" ").slice(0, 200) };
}

const inside = ([x, y, w, h], [X, Y, W, H]) => x >= X && y >= Y && x + w <= X + W && y + h <= Y + H && w > 0 && h > 0;
const ints = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isSafeInteger);
const json = (s) => {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch { return null; }
};
/** note 只收数、真假和短字。 */
const flat = (o) => Object.fromEntries(Object.entries(o ?? {}).filter(([k, v]) => /^[A-Za-z]{1,24}$/.test(k) && (typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 24))).slice(0, 16));

/** stream 设置的 start 里 rows、cols 的上限（同连续截屏认格子那边的上限，cmd/qiao-see/live.go liveMaxRows）。 */
export const LIVE_GRID_MAX = 128;
/** 类名：单个可见 ASCII 字符（同 cmd/qiao-see/live.go 按一个字节认）。 */
const VISIBLE = /^[!-~]$/;

/** 认得的回话动词（说不认的原因时列给程序作者看）。 */
const VERBS = ["wait", "say", "note", "tell", "done", "fail", "stuck", "unread", "then", "forget", "seen", "tick", "keep", "start", "look", "rect", "key", "click", "rclick"];
/** 每个动词在哪些阶段能用（setup 设置、frames / stream 每帧、end 收尾）；没列的阶段都能用。 */
const VERB_MODES = { unread: ["frames"], tell: ["frames", "stream", "end"], then: ["stream"], forget: ["frames", "stream"], seen: ["frames", "stream"], tick: ["frames", "stream"],
  keep: ["end"], start: ["setup"], look: ["setup", "stream"], rect: ["frames"], key: ["frames", "stream"], click: ["frames"], rclick: ["frames"] };
const MODE_NAME = { setup: "设置（setup）", frames: "逐帧（frames）", stream: "连续画面（stream）", end: "收尾（end）" };

/**
 * stream 设置的 start：合规矩回 `{ start }`（整理好的），不合回 `{ why }`（宿主自己的话，不带程序原文）。rect 是盘面范围里的点。
 */
function checkStart(o, area) {
  if (!o) return { why: "start 后面要接一个 JSON 对象" };
  if (!ints(o.rect, 4)) return { why: "start 的 rect 要是 4 个整数 [x, y, 宽, 高]（区域里的点）" };
  if (!inside(o.rect, [0, 0, area[2], area[3]])) return { why: `start 的 rect 超出了区域（区域是 0 0 ${area[2]} ${area[3]}）` };
  const { rows, cols, classes, areas } = o;
  if (![rows, cols].every((v) => Number.isInteger(v) && v >= 2 && v <= LIVE_GRID_MAX)) {
    const show = (v) => (Number.isFinite(v) ? String(v) : "没写或不是整数");
    return { why: `start 的 rows、cols 要是 2～${LIVE_GRID_MAX} 的整数（这次 rows ${show(rows)}、cols ${show(cols)}）：每格认成一个字，格子不用和像素一样细` };
  }
  if (!Array.isArray(classes) || !classes.length || classes.length > 16) return { why: "start 的 classes 要有 1～16 项" };
  if (!classes.every((c) => typeof c?.k === "string" && VISIBLE.test(c.k) && c.k !== "?" && ints(c.rgb, 3) && c.rgb.every((v) => v >= 0 && v <= 255)))
    return { why: "start 的 classes 每项要是 {\"k\": 一个字母、数字或符号（不能是 ?）, \"rgb\": [三个 0～255 的整数]}" };
  if (areas !== undefined && areas !== null && (!Array.isArray(areas) || areas.length > 4 ||
      !areas.every((a) => /^[a-z]{1,12}$/.test(a?.name) && Array.isArray(a.b) && a.b.length === 4 && a.b.every((v) => typeof v === "number" && v >= 0 && v <= 1))))
    return { why: "start 的 areas 最多 4 块，每块 {\"name\": 小写字母, \"b\": [四个 0～1 的数]}" };
  return { start: { rect: o.rect, rows, cols, classes: classes.map((c) => ({ k: c.k, rgb: [...c.rgb] })), areas: areas?.length ? areas.map((a) => ({ name: a.name, b: [...a.b] })) : null } };
}

/**
 * 解法回的一段文字 → { acts, says, notes, tells, verdict, rect, look, start, keep }；有一行不认识、不合规矩回 null。
 * @param ctx - `{ mode: "setup"|"stream"|"frames"|"end", spec, rect（frames：现在截的范围）, outer（frames：原来的范围）, rows, cols, area（stream：盘面范围）}`
 */
export function parseReply(text, ctx) {
  return explainReply(text, ctx).reply;
}

/**
 * 同 parseReply，不认时说清楚为什么：回 `{ reply }` 或 `{ reply: null, why }`。
 * why 只用宿主自己的话（哪个动词、哪条规矩），不带程序输出的原文（12-20：只说「不认」，大模型去翻源码找原因）。
 */
export function explainReply(text, { mode, spec, rect, outer, rows, cols, area }) {
  const out = { acts: [], says: [], note: {}, tells: [], verdict: null, rect: null, look: null, start: null, keep: null, marks: [], then: null };
  const lines = String(text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  const keyList = () => (spec.keys.length ? spec.keys.join(" ") : "没有");
  // 不写行号：程序回的空行宿主跳过了，数出来的和程序自己的对不上（复审 12-20）。
  const bad = (why) => ({ reply: null, why });
  for (const line of lines) {
    const sp = line.indexOf(" ");
    const verb = sp < 0 ? line : line.slice(0, sp);
    const rest = sp < 0 ? "" : line.slice(sp + 1).trim();
    const words = rest ? rest.split(/\s+/) : [];
    if (!VERBS.includes(verb)) return bad(`有一行不是认得的指令（${MODE_NAME[mode] ?? mode}的回话能用：${VERBS.filter((v) => !VERB_MODES[v] || VERB_MODES[v].includes(mode)).join("、")}）`);
    if (VERB_MODES[verb] && !VERB_MODES[verb].includes(mode)) return bad(`${verb} 不能用在${MODE_NAME[mode] ?? mode}的回话里`);
    if (verb === "wait") { if (rest) return bad("wait 后面不接东西"); continue; }
    if (verb === "say") { if (!rest) return bad("say 后面要写一句话"); out.says.push(rest.slice(0, 40)); continue; }
    if (verb === "note") { const o = json(rest); if (!o) return bad("note 后面要接一个 JSON 对象"); Object.assign(out.note, flat(o)); continue; }
    if (verb === "tell") {
      const name = words[0], o = json(rest.slice((name ?? "").length).trim());
      if (!/^[a-z]{1,16}$/.test(name ?? "") || !o) return bad("tell 要写 名字（1～16 个小写字母）加一个 JSON 对象");
      out.tells.push([name, flat(o)]);
      continue;
    }
    if (verb === "done" || verb === "fail" || verb === "stuck" || verb === "unread") {
      if (out.verdict) return bad("done、fail、stuck 一次回话只能有一个");
      if (verb !== "done" && !rest) return bad(`${verb} 后面要写原因`);
      out.verdict = { ok: verb === "done", stuck: verb === "stuck", ...(verb === "unread" ? { unread: true } : {}), text: rest.slice(0, 120) || "操作策略判断已完成，请核对画面" };
      continue;
    }
    if (verb === "then") {
      if (words.length !== 1) return bad("then 一行只写一个键、.（这一格不按）或 -（作废）");
      if (out.then?.length >= MAX_THEN) return bad(`then 最多 ${MAX_THEN} 行`);
      if (words[0] === "-") { if (out.then?.length) return bad("then - 要单独写，不和别的 then 一起"); out.then = []; continue; }
      if (out.then && !out.then.length) return bad("then - 要单独写，不和别的 then 一起");
      if (words[0] !== "." && !spec.keys.includes(words[0])) return bad(`then 的键不在声明里（声明的键：${keyList()}）`);
      (out.then ??= []).push(words[0] === "." ? null : words[0]);
      continue;
    }
    if (verb === "forget") {
      if (words.length !== 1 || !spec.keys.includes(words[0])) return bad(`forget 后面写一个声明过的键（声明的键：${keyList()}）`);
      if (out.marks.length >= 64) return bad("seen、tick、forget 一次最多 64 行");
      out.marks.push({ forget: words[0] });
      continue;
    }
    if (verb === "seen" || verb === "tick") {
      const key = verb === "seen" ? words[0] : null, t = Number(words[verb === "seen" ? 1 : 0]);
      if (words.length !== (verb === "seen" ? 2 : 1) || !Number.isFinite(t)) return bad(verb === "seen" ? "seen 要写 键 帧时间" : "tick 要写 帧时间");
      if (key && !spec.keys.includes(key)) return bad(`seen 的键不在声明里（声明的键：${keyList()}）`);
      if (out.marks.length >= 64) return bad("seen、tick、forget 一次最多 64 行");
      out.marks.push(key ? { seen: key, t } : { tick: t });
      continue;
    }
    if (verb === "keep") { const o = json(rest); if (!o) return bad("keep 后面要接一个 JSON 对象"); out.keep = o; continue; }
    if (verb === "start") {
      if (out.start) return bad("一次回话只能有一个 start");
      const r = rest ? checkStart(json(rest), area) : { why: "start 后面要接一个 JSON 对象" };
      if (!r.start) return bad(json(rest) || !rest ? r.why : "start 后面的 JSON 读不了（要一行写完的 JSON 对象）");
      out.start = r.start;
      continue;
    }
    if (verb === "look") {
      const v = words.map(Number);
      if (out.look) return bad("一次回话只能有一个 look");
      if (!(v.length === 0 || v.length === 4 || v.length === 5) || !v.every(Number.isSafeInteger)) return bad("look 要写空的、x y 宽 高，或 x y 宽 高 像素宽（整数）");
      const r = v.length ? v.slice(0, 4) : [0, 0, area[2], area[3]];
      const width = v[4] ?? r[2];
      if (!inside(r, [0, 0, area[2], area[3]])) return bad(`look 的范围超出了区域（区域是 0 0 ${area[2]} ${area[3]}）`);
      if (width < 16 || width > 4096 || width * Math.round((r[3] * width) / r[2]) > 5_000_000) return bad("look 的像素宽要在 16～4096，整张不超过 500 万像素");
      out.look = { rect: r, width };
      continue;
    }
    if (verb === "rect") {
      const r = words.map(Number);
      if (out.rect) return bad("一次回话只能有一个 rect");
      if (!ints(r, 4)) return bad("rect 要写 x y 宽 高（整数）");
      if (!inside(r, outer)) return bad("rect 不能超出原来的范围");
      if (Math.min(r[2], r[3]) < 16) return bad("rect 的宽、高至少 16");
      if (rows && (r[2] < cols * 3 || r[3] < rows * 3)) return bad("rect 太小，每格至少 3 个点");
      out.rect = r;
      continue;
    }
    if (verb === "key") {
      if (!words.length) return bad("key 后面要写键");
      if (!words.every((k) => spec.keys.includes(k))) return bad(`key 的键不在声明里（声明的键：${keyList()}）`);
      for (const key of words) out.acts.push({ key });
      continue;
    }
    // click / rclick（只有 frames）
    const button = verb === "click" ? "left" : "right";
    if (!words.length) return bad(`${verb} 后面要写目标`);
    if (!spec.click.includes(button)) return bad(`这次不能${verb === "click" ? "点" : "右键点"}（声明里没有，或这块区域这次只许按键）`);
    const [x, y, w, h] = out.rect ?? rect;
    for (const target of words) {
      let px, py;
      const at = /^@(\d{1,4}),(\d{1,4})$/.exec(target);
      if (at) {
        px = Number(at[1]); py = Number(at[2]);
        if (px >= w || py >= h) return bad(`点在区域外（区域里的点：x 0～${w - 1}，y 0～${h - 1}）`);
        px += x; py += y;
      } else if (/^\d{1,4}$/.test(target) && rows && Number(target) < rows * cols) {
        const i = Number(target);
        px = Math.floor(x + (((i % cols) + 0.5) * w) / cols);
        py = Math.floor(y + ((Math.floor(i / cols) + 0.5) * h) / rows);
      } else return bad(`${verb} 的目标要写 @x,y（区域里的点）${rows ? `或格子序号 0～${rows * cols - 1}` : ""}`);
      out.acts.push({ x: px, y: py, button });
    }
  }

  if (out.acts.length > MAX_ACTS) return { reply: null, why: `一次回话最多 ${MAX_ACTS} 个动作` };
  if (mode === "stream" && out.acts.length > 1) return { reply: null, why: "连续画面（stream）一次回话最多按一个键（后面的用 then）" };
  if (out.verdict && (out.acts.length || out.look || out.start)) return { reply: null, why: "done、fail、stuck 不能和动作、look、start 写在同一次回话里" };
  if (out.look && out.then?.length) return { reply: null, why: "look 不能和 then 写在同一次回话里" };
  return { reply: out };
}

/**
 * 实时程序的协议要点（大模型自己写的实时程序被拒时附上，也是 op solvers query live 的回答）。
 * 照这里写就能交，不用去本机找实现（12-20：被拒后去翻安装目录、源码）。
 */
/** 连续截屏的钟偏移一次最多往小改多少（ms）。 */
const SKEW_JUMP_MS = 150;

export const LIVE_PROTOCOL = [
  "实时程序协议要点：程序是单个 ES 模块文件，export function step(msg)，宿主每条消息调一次，回一段文字（一行一条）。",
  "- frames：每帧 {live:\"frame\", round, t, rect, pixels:{width, height, data（RGB base64）}, clock}。",
  "- 时机：帧里的 clock.lagMs 是这一帧截下到键发出去的实测毫秒，键大约在 t + lagMs 之后才到应用（画面上再过一会儿才看得出）；预测要用它，别写死。看到键生效时回 seen 键 帧时间，宿主据此给出 clock.delayMs（帧到画面上生效，含 lagMs），有了就用它。",
  `- stream：先 {live:"setup", n, board:{w, h}, shot:{rect, width, height, data}}，回 start {"rect":[x, y, 宽, 高]（区域里的点，不超出 0 0 w h；最长边乘屏幕缩放不超过 2048 像素）, "rows":2～${LIVE_GRID_MAX}, "cols":2～${LIVE_GRID_MAX}, "classes":[{"k":一个字母、数字或符号（不是 ?）, "rgb":[r, g, b]}]（1～16 项，同一个 k 可以有几种颜色）}；之后每帧 {live:"frame", round, t, rows（每格认成的字，认不出是 ?）, now, clock}。`,
  "- 边缘环绕：setup 的 wrap 为真时盘面四边相通（从一边出去、从对边同一行或同一列进来）；stream 里宿主从移动认出环绕后，之后每帧带 wrap: true，收到就按环绕算路径和移动。",
  "- 结束 {live:\"end\", why}：可回 done 说明 或 fail 原因，或不回。",
  "- 回话：wait｜key 键（只能是 live 声明里的键；stream 一次最多一个）｜click @x,y（只有 frames，区域里的点）｜done 说明｜fail 原因｜stuck 原因。",
  "- stream 按键：想的时候来了格子和区域都一样的新帧，不算往前走，照按；按键后交来的帧可能是按之前截的，别当成键没生效再按。",
  "- 限制：只用 node 内置模块，不读写文件、不联网、不起进程；每步 2 秒内回；交之前宿主先在刚截的几帧上试跑，每条回话都要合上面的写法。",
  "- 被拒时结果里写了哪条没过，照着改；不要去搜本机的安装目录或源码。",
].join("\n");

/** 解法自己的问题（没跑成、回了无效指令、没给设置）：抛出去时带上标记，停下的原因记成 program。 */
function programError(message) {
  const error = new Error(message);
  error.program = true;
  return error;
}

/** 两帧交给解法的那部分一样（格子、盯的区域）：解法看到的就是同一个画面。 */
function sameBoard(a, b) {
  return a.rows.length === b.rows.length && a.rows.every((r, i) => r === b.rows[i]) && JSON.stringify(a.areas ?? null) === JSON.stringify(b.areas ?? null);
}

/** 解法回报的 seen / tick 交给计时；生效的键记一行耗时。 */
function applyMarks(clock, marks, timing, round, t) {
  for (const m of marks) {
    if (m.tick != null) clock.tick(m.tick);
    else if (m.forget) clock.forget(m.forget);
    else {
      const ack = clock.seen(m.seen, m.t);
      if (ack) timing?.("live feedback " + JSON.stringify({ round, t: m.t, ...ack }));
    }
  }
  clock.expire(t);
}

/** 用户又说了话（快捷输入）：实时程序停下时的说法。这一批停下交回，让模型先看新的话（同 lib/run.js 逐条做的那条路）。 */
export const LIVE_INTERRUPTED = "用户又说了话，先停下了，先看用户新说的话再定接着做不做";

const b64 = (data) => Buffer.from(data.buffer, data.byteOffset, data.length).toString("base64");

/** 实时盘面：按解法声明的喂法分开做。参数同 lib/run.js 给的那些。 */
export function playLive(ctx) {
  return ctx.policy.liveSpec.feed === "stream" ? streamBoard(ctx) : frameBoard(ctx);
}

/** 目标窗口：编号、尺寸、标题。 */
async function target(state, initialTree, read) {
  const tree = initialTree ?? (await read());
  const id = state.windowId ?? tree.focusedWindowId;
  const win = tree.windows?.find((w) => w.windowId === id);
  return { tree, id, bounds: win?.bounds, title: win?.title };
}

/** 逐帧交给包的盘面不写包声明的清晰度时，最多这么多像素（宽×高）。 */
export const LIVE_FRAME_POINTS = 500_000;

/** 逐帧截图交给包的宽（像素）：不超过盘面的宽；包声明了 pixels 按最长边缩，没声明按 LIVE_FRAME_POINTS 总点数缩。 */
export function frameWidth(rect, spec) {
  const [, , w, h] = rect;
  const scale = spec?.pixels ? Math.min(1, spec.pixels / Math.max(w, h)) : Math.min(1, Math.sqrt(LIVE_FRAME_POINTS / (w * h)));
  return Math.max(16, Math.floor(w * scale));
}

async function frameBoard({ args, state, stats, signal, initialTree, read, progress, liveLog, frameLog, front, guard, pointCheck, call, region, policy, start, interrupted }) {
  const spec = policy.liveSpec;
  let rounds = 0, acted = 0;
  // cause：为什么停（program 解法自己说的、跑出错、回了无效指令；host 宿主核对窗口、截图这些；time 到时间；done 做完了）。
  // acted：程序的动作宿主做了几次（宿主开局后程序一下没按就停了，不记大模型的失败，lib/interaction-hints.js hostSlip）。
  // 当场写的程序（lib/live-draft.js）只在 program、time 时改版。
  const finish = (ok, msg, cause = "host") => {
    const text = (ok ? "" : "✗ ") + msg + "（读盘 " + rounds + " 次，操作 " + acted + " 次）";
    liveLog?.({ at: Date.now(), kind: "end", feed: "frames", ok, cause, rounds, acted, text: String(msg).slice(0, 200) });
    return { ok, text, lines: [text], stats, cause, acted };
  };
  // 开发版记录（liveLog、frameLog 只在开发版、不是无痕时才给，index.js）：事后按局面重放，看是认错了还是走错了。
  // 有动作、说了话、下了结论、出错的帧都记，其余每 LIVE_LOG_EVERY 帧记一帧；记下的帧最多每 LIVE_SHOT_MS 存一张盘面截图。
  let shotAt = -Infinity;
  const note = (rect, row, px) => {
    if (!liveLog && !frameLog) return;
    const eventful = row.err || row.verdict || row.acts?.length || row.says?.length;
    if (!eventful && rounds !== 1 && rounds % LIVE_LOG_EVERY) return;
    liveLog?.({ at: Date.now(), kind: "frame", round: rounds, rect, ...row, out: row.out == null ? null : String(row.out).trim().slice(0, 300) });
    const at = Date.now();
    if (frameLog && px && (row.err || row.verdict || at - shotAt >= LIVE_SHOT_MS)) {
      shotAt = at;
      frameLog({ round: rounds, rect, raw: { data: Buffer.from(px.data), width: px.width, height: px.height, channels: 3 } });
    }
  };
  const board = parseBoard(args.board, spec);
  // 两件事分开说（12-25：合成一句，board 写错了模型却去查录屏权限）。
  if (!region) return finish(false, "这台电脑不支持实时截屏，这个策略用不了：去掉 board、policy 照常一步步做");
  if (!board || board.auto) return finish(false, `board 没写对（收到的是「${String(args.board ?? "").trim().slice(0, 80) || "空的"}」），和录屏权限没关系。${BOARD_HELP}`);
  const outer = board.rect.slice();
  let rect = board.rect.slice();
  const { rows, cols, extra } = board;
  const app = state.app;
  const { tree, id, bounds, title } = await target(state, initialTree, read);
  if (!id || !bounds || rect[0] + rect[2] > bounds.width || rect[1] + rect[3] > bounds.height)
    return finish(false, "请先聚焦目标窗口并核对盘面范围");
  signal?.throwIfAborted();
  if (!(await front())) return finish(false, "目标窗口不能接收操作");
  const deadline = performance.now() + 1000 * Math.min(300, Math.max(1, Number(args.seconds) || 30));
  let lastActed = 0;
  const clock = liveClock();
  // 每一轮、每一下动作之前都问：一轮可能连着点很多下，只在一轮开头问要等它点完。
  const heard = () => {
    if (!interrupted?.()) return null;
    stats.interrupted = true;
    return finish(false, LIVE_INTERRUPTED);
  };
  while (performance.now() < deadline) {
    signal?.throwIfAborted();
    const cut = heard();
    if (cut) return cut;
    const t = performance.now();
    // 截图按 frameWidth 缩过才交给包；缩了的带上 scale（像素 / 点），包按它把像素换回盘面里的点。
    const width = frameWidth(rect, spec);
    const shot = await region(id, { rect, pixels: width }, { timeoutMs: 1500 });
    signal?.throwIfAborted();
    if (shot?.code === "permission") return finish(false, shotDenied());
    const px = shot?.pixels;
    const height = Math.round((rect[3] * width) / rect[2]);
    if (!shot?.ok || !px?.data || shot.rect?.join() !== rect.join() || px.width !== width || Math.abs(px.height - height) > 1 ||
      px.data.length !== px.width * px.height * 3)
      return finish(false, "盘面截取失败");
    clock.frame(t);
    const r = await policy.run({ live: "frame", round: ++rounds, t, rect, rows, cols, extra, acted: lastActed, clock: clock.view(), ...(start?.started && rounds === 1 ? { started: true } : {}),
      ...(width < rect[2] ? { scale: width / rect[2] } : {}),
      pixels: { width: px.width, height: px.height, data: b64(px.data) } }, signal);
    signal?.throwIfAborted();
    if (!r?.ok) {
      note(rect, { out: r?.stdout ?? null, err: String(r?.stderr || "操作策略运行失败").slice(0, 300) }, px);
      return finish(false, r?.stderr || "操作策略运行失败", "program");
    }
    const { reply, why } = explainReply(r.stdout, { mode: "frames", spec, rect, outer, rows, cols });
    if (!reply) {
      note(rect, { out: r.stdout, err: "指令无效" }, px);
      return finish(false, `操作策略指令无效（${why}）`, "program");
    }
    note(rect, { out: r.stdout, acts: reply.acts, says: reply.says, ...(reply.verdict ? { verdict: reply.verdict } : {}) }, px);
    applyMarks(clock, reply.marks, null, rounds, t);
    const replied = performance.now();
    clock.decided(t, replied);
    for (const s of reply.says) progress?.(s);
    if (reply.verdict) {
      if (reply.verdict.stuck) stats.stalled = true;
      const out = finish(reply.verdict.ok, reply.verdict.text, reply.verdict.ok ? "done" : "program");
      return reply.verdict.unread && !acted ? { ...out, unread: true } : out;
    }
    if (reply.rect) rect = reply.rect;
    lastActed = 0;
    for (const action of reply.acts) {
      signal?.throwIfAborted();
      const current = await read();
      signal?.throwIfAborted();
      const cut = heard();
      if (cut) return cut;
      if (performance.now() >= deadline) break;
      if (current.ended) return finish(true, "本次操作已结束");
      if (current.cut || current.broken) return finish(false, "无法核对当前窗口，已停止");
      if (state.app !== app || current.focusedWindowId !== id || current.windows.find((w) => w.windowId === id)?.title !== title) return finish(false, "焦点窗口变了");
      const win = current.windows.find((w) => w.windowId === id);
      if (win?.bounds?.width !== bounds.width || win?.bounds?.height !== bounds.height) return finish(false, "窗口尺寸变了");
      guard();
      if (action.key) {
        // 按键前同连续画面：焦点在这个窗口、标题没变、没有对话框和正在输入的框。
        if (!keyboardReady(current, id, title)) return finish(false, "窗口内容变了");
        await call("pressKey", { appHandle: app, key: action.key }, "act");
        clock.sent(action.key, t);
        if (!lastActed) clock.pressed(performance.now() - replied); // 一次回话几个键：只记第一个（后面的还算上了前面的键）
      } else {
        // 点之前查广告和弹层（同 clickAt）：点的位置旁边写着广告、看视频，或窗口上弹出了对话框，不点，停下来问用户。
        const stop = await pointCheck?.(current, id, win.bounds, action.x, action.y);
        if (stop) return finish(false, stop);
        const x = Math.min(999, Math.round((action.x * 1000) / bounds.width));
        const y = Math.min(999, Math.round((action.y * 1000) / bounds.height));
        await call("click", { appHandle: app, windowId: id, relative: true, x, y, ...(action.button === "right" ? { mouseButton: "right" } : {}), useSystemInput: true }, "act", { direct: false });
      }
      state.stale = true;
      acted++;
      lastActed++;
    }
    await delay(spec.tick, undefined, { signal });
  }
  const fin = await policy.run({ live: "end", why: "seconds", acted: lastActed }, signal).catch(() => null);
  signal?.throwIfAborted();
  const v = fin?.ok ? parseReply(fin.stdout, { mode: "end", spec })?.verdict : null;
  if (v) {
    if (v.stuck) stats.stalled = true;
    return finish(v.ok, v.text, v.ok ? "done" : "program");
  }
  return finish(spec.timed && acted > 0, "到达时间上限，结果以画面为准", "time");
}

async function streamBoard({ args, state, stats, signal, initialTree, read, progress, timing, liveLog, layoutFor, front, guard, call, live, region, policy, start, interrupted }) {
  const spec = policy.liveSpec;
  let acted = 0, rounds = 0;
  // cause 同 frameBoard。
  const result = (ok, reason, cause = "host") => {
    const text = (ok ? "" : "✗ ") + reason + "（读盘 " + rounds + " 次，操作 " + acted + " 次）";
    liveLog?.({ at: Date.now(), kind: "end", feed: "stream", ok, cause, rounds, acted, text: String(reason).slice(0, 200) });
    return { ok, text, lines: [text], stats, cause, acted };
  };
  if (!live || !region) return result(false, "当前窗口不支持实时操作");
  const board = parseBoard(args.board, spec);
  if (!board) return result(false, BOARD_HELP + (spec.grid === "maybe" ? "；也可以写 auto" : ""));
  const app = state.app;
  const { tree, id, bounds, title: initialTitle } = await target(state, initialTree, read);
  if (!id || !bounds) return result(false, "请先确认目标窗口");
  const area = board.auto ? [0, 0, Math.floor(bounds.width), Math.floor(bounds.height)] : board.rect;
  if (area[0] + area[2] > bounds.width || area[1] + area[3] > bounds.height || Math.min(area[2], area[3]) < 16 || area[2] * area[3] > 5_000_000)
    return result(false, "操作范围超出了窗口，请核对范围");
  // 边缘环绕：开关在树里看当前值，不在（设置弹层关了）沿用这个窗口刚看到的（2 分钟内，过了按有墙：用户可能关了开关、换了游戏，
  // 按环绕规划会一出边就撞墙）；跑起来后还可以从运动认出来（见 onFrame，只管这一局）。
  // wrapSet 是开关上的状态，按键前核对它变没变；wrap 是交给解法的，从运动认出来后变成 true。
  const wrapSet = edgeToggle(tree) ?? rememberedEdges(state, id, initialTitle) ?? false;
  let wrap = wrapSet, wrapWatch = null, wrapSeen = false;
  const memory = layoutFor?.(state.appInfo?.bundleId || state.selector || app, initialTitle);
  const prior = (await memory?.read().catch(() => undefined)) ?? null;

  let failure = null, stalled = false, verdict = null, outcome = null, failCause = "host";
  const clock = liveClock();
  const ask = async (msg, mode) => {
    const r = await policy.run(msg, signal);
    signal?.throwIfAborted();
    if (!r?.ok) throw programError(r?.stderr || "操作策略运行失败");
    const { reply, why } = explainReply(r.stdout, { mode, spec, area });
    if (!reply) throw programError(`操作策略返回了无效指令（${why}）`);
    for (const s of reply.says) progress?.(s);
    return reply;
  };
  // 设置：截盘面（或解法要的那一块）交给解法，直到它回 start、fail 或截够了。
  let lastShot = null, setups = 0;
  let started = Boolean(start?.started), openedAt = start?.at ?? null;
  const setup = async (want, looks = started ? OPEN_LOOKS : MAX_LOOKS) => {
    for (let n = 0; n < looks; n++) {
      if (n && started) await delay(OPEN_LOOK_MS, undefined, { signal });
      const abs = [area[0] + want.rect[0], area[1] + want.rect[1], want.rect[2], want.rect[3]];
      const shot = await region(id, { rect: abs, pixels: want.width }, { timeoutMs: 2000 });
      signal?.throwIfAborted();
      const px = shot?.pixels;
      const good = shot?.ok && px?.data && shot.rect?.join() === abs.join() && px.width === want.width &&
        Math.abs(px.height - Math.round((want.rect[3] * want.width) / want.rect[2])) <= 1;
      if (shot?.ok && shot.rect?.join() === abs.join() && shot.scale > 0) lastShot = { rect: want.rect.join(), scale: shot.scale };
      const reply = await ask({ live: "setup", n: ++setups, board: { w: area[2], h: area[3] }, rows: board.rows, cols: board.cols, extra: board.extra, wrap, prior, ...(started ? { started: true } : {}),
        shot: good ? { rect: want.rect, width: px.width, height: px.height, data: b64(px.data) } : null }, "setup");
      if (reply.verdict || reply.start) return reply;
      if (!reply.look) throw programError("操作策略没有给出盘面设置");
      want = reply.look;
    }
    return { verdict: { ok: false, stuck: true, text: "无法稳定确认范围，未按键。请查看当前窗口并缩小操作范围" } };
  };
  // start → 连续截屏的请求。比例用设置时截同一块拿到的，没有就单截一张。
  let tooBig = null;
  const streamOf = async (cfg) => {
    tooBig = null;
    const rect = [area[0] + cfg.rect[0], area[1] + cfg.rect[1], cfg.rect[2], cfg.rect[3]];
    let scale = lastShot?.rect === cfg.rect.join() ? lastShot.scale : null;
    if (!scale) {
      const probe = await region(id, { rect, pixels: Math.min(rect[2], 640) }, { timeoutMs: 2000 });
      signal?.throwIfAborted();
      scale = probe?.ok && probe.rect?.join() === rect.join() ? probe.scale : null;
    }
    // 太大的（最长边乘屏幕缩放超过 2048 像素）记下能写多大，停下时说清楚（12-20：整窗区域在高清屏上过不了，只说截不了）。
    if (scale > 0 && Math.max(rect[2], rect[3]) * scale > 2048) { tooBig = Math.floor(2048 / scale); return null; }
    if (!(scale > 0)) return null;
    const b = [0, 0, Math.round(rect[2] * scale), Math.round(rect[3] * scale)];
    return { rect, scale, rows: cfg.rows, cols: cfg.cols, grid: { b, rows: cfg.rows, cols: cfg.cols, classes: cfg.classes },
      areas: cfg.areas?.map((a) => ({ name: a.name, b: a.b.map((v, i) => v * (i % 2 ? b[3] : b[2])) })) ?? null };
  };
  // 开局留到最后一步：先让解法把盘面量好，再按开局键，按完马上看盘面里有什么。
  const whole = { rect: [0, 0, area[2], area[3]], width: area[2] };
  const lap = { at: performance.now() };
  const since = (name) => { const t = performance.now(); lap[name] = Math.round(t - lap.at); lap.at = t; };
  /** 看不清盘面、而且开局后又停在一个开始画面上：接着开（start.begin 回的 more）。 */
  let more = null;
  const opened = (r) => {
    if (!r.ok) return result(false, String(r.text ?? "没有开起来").replace(/^✗\s*/, ""));
    started = Boolean(r.started);
    openedAt = r.at ?? performance.now();
    more = r.more ?? null;
    return null;
  };
  if (start?.begin) {
    try {
      const shot = await region(id, { rect: area, pixels: area[2] }, { timeoutMs: 2000 });
      const px = shot?.ok && shot.rect?.join() === area.join() ? shot.pixels : null;
      if (px?.data && px.width === area[2]) await ask({ live: "setup", n: 0, waiting: true, board: { w: area[2], h: area[3] }, rows: board.rows, cols: board.cols, extra: board.extra, wrap, prior,
        shot: { rect: whole.rect, width: px.width, height: px.height, data: b64(px.data) } }, "setup");
    } catch (error) {
      if (signal?.aborted) throw error; // 先量没量成不要紧：开局后再量
    }
    signal?.throwIfAborted();
    since("prepareMs");
    const bad = opened(await start.begin());
    if (bad) return bad;
    signal?.throwIfAborted();
    since("beginMs");
  }
  let cur;
  try {
    let first = await setup(whole, more ? 3 : undefined);
    while (first.verdict && !first.verdict.ok && more) {
      setups = 0;
      const bad = opened(await more());
      if (bad) return bad;
      signal?.throwIfAborted();
      first = await setup(whole, more ? 3 : undefined);
    }
    if (first.verdict) {
      if (first.verdict.stuck) stats.stalled = true;
      return result(first.verdict.ok, first.verdict.text, first.verdict.ok ? "done" : "program");
    }
    cur = await streamOf(first.start);
  } catch (error) {
    if (signal?.aborted) throw error;
    return result(false, error.message, error.program ? "program" : "host");
  }
  if (!cur) return tooBig ? result(false, `start 的范围太大：最长边不超过 ${tooBig} 点（这块屏幕每点不止一个像素）`, "program") : result(false, "无法按指定范围截取盘面，请检查录屏权限、范围或缩小窗口");
  signal?.throwIfAborted();
  if (!(await front())) return result(false, "目标窗口不能接收按键");
  signal?.throwIfAborted();
  since("setupMs");

  const seconds = Math.min(300, Math.max(1, Math.ceil(Number(args.seconds) || 30)));
  const controller = new AbortController();
  const stop = (reason, stuck = false, cause = "host") => {
    if (!failure) { failure = reason; stalled = stuck; failCause = cause; }
    controller.abort();
  };
  const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const deadline = performance.now() + seconds * 1000;
  let finished = false, reseat = null;
  const expired = () => finished || active.aborted || performance.now() >= deadline;
  let pending = null, backlog = [], worker = null;
  // 正在问的那一帧（deciding）之后来的帧里格子或区域变过没有（boardMoved）：onFrame 每来一帧就比，不靠留着的旧帧（最多留 8 帧）
  let deciding = null, boardMoved = false;
  // 连续截屏的钟到宿主钟的偏移（onFrame 取最小的：送到得最快的那帧最接近真偏移）；lastT：帧时间不回退
  let skew = null, lastT = -Infinity;
  const pick = (f) => ({ t: f.t, rows: f.rows, ...(f.areas ? { areas: f.areas } : {}), cap: f.cap, ms: f.ms, now: f.received });

  // 按键前核对窗口：不对回原因（宿主照它停下），对了回 null。
  const unfit = (current) => {
    if (state.app !== app || current.focusedWindowId !== id) return "焦点窗口变了";
    if (current.ended) return "本次操作已结束";
    // 开关从树里消失（弹层关了）不算变化；还在树里、值和开始时不一样才算。
    const toggle = edgeToggle(current);
    if (toggle != null && toggle !== wrapSet) return "边界设置发生变化，请重新确认";
    if (!keyboardReady(current, id, initialTitle)) return "窗口内容变了";
    const nowBounds = current.windows.find((w) => w.windowId === id)?.bounds;
    if (bounds.width !== nowBounds?.width || bounds.height !== nowBounds?.height) return "窗口尺寸变了";
    return null;
  };
  // 备用键（then）：plan 换了或结束就作废；一格一格按，每次按前重新核对窗口。
  let plan = null, planTimer = null, firing = null, lastPress = -Infinity, lastBackup = null;
  function arm(keys, t, n0) {
    clearTimeout(planTimer);
    planTimer = null;
    plan = null;
    const P = clock.view().periodMs;
    while (keys?.length && keys.at(-1) == null) keys = keys.slice(0, -1);
    if (!keys?.length || !(P > 0)) return;
    const mine = plan = { keys, t, P };
    // 第 i 个：落在决定之后第 i+1 格里。最早 1.25 格（下一帧该到了还没新决定），也不早于上一次按键后半格；
    // 过了 1.75 格就赶不上那一格了，不按（后面的照算）。
    const window = (i) => [Math.max(t + (i + 1.25) * P, lastPress + P / 2), t + (i + 1.75) * P];
    const next = (i) => {
      while (i < keys.length && (keys[i] == null || performance.now() > window(i)[1])) i++;
      if (i >= keys.length) return;
      planTimer = setTimeout(() => { firing = fire(i).catch((e) => stop(e.message)); }, Math.max(0, window(i)[0] - performance.now()));
    };
    const fire = async (i) => {
      if (plan !== mine || expired()) return;
      const current = await read();
      if (plan !== mine || expired()) return;
      const why = unfit(current);
      if (why) return stop(why);
      guard?.();
      const [from, to] = window(i);
      const key = keys[i], at = performance.now();
      if (at < from - 1) return void next(i); // 期间刚按过别的键：等到离它半格
      // 比这份备用键新的帧已经到了（在等着问、或正在问）：让那一帧的决定来，不抢；它问完没换掉备用键（中间帧）再按。
      // 备用键只补「新帧迟迟不来」的空档，帧来了只是慢一点时由正常决定按（不然两个键可能落进同一格，后一个被当成掉头丢掉）
      if ((pending && pending.t > t) || (worker && deciding && deciding.t > t)) {
        if (at <= to) planTimer = setTimeout(() => { firing = fire(i).catch((e) => stop(e.message)); }, 10);
        return;
      }
      if (at <= to) {
        lastPress = at;
        lastBackup = { key, at };
        await call("pressKey", { appHandle: app, key }, "act");
        clock.sent(key, t + (i + 1) * P, n0 + i + 1); // 当作下一帧该来时决定的
        const input = { round: rounds, t, backup: i + 1, dispatchMs: performance.now() - at };
        timing?.("live backup " + JSON.stringify(input));
        liveLog?.({ at: Date.now(), kind: "input", key, ...input });
        acted++;
        state.stale = true;
      }
      if (plan === mine) next(i + 1);
    };
    next(0);
  }

  async function drain() {
    // 刚核对过的窗口只给紧接着来的那一帧用；隔了按键、空闲或慢的决定都重新核对。
    let handoff;
    while (pending && !expired()) {
      const check = handoff;
      handoff = undefined;
      const frame = pending, older = backlog;
      pending = null;
      deciding = frame;
      boardMoved = false;
      backlog = [];
      const begin = performance.now();
      for (const f of older) clock.frame(f.t);
      clock.frame(frame.t);
      const msg = { live: "frame", round: ++rounds, ...pick(frame), ...(older.length ? { frames: older.map(pick) } : {}), ...(outcome ? { sent: outcome } : {}), ...(wrapSeen ? { wrap: true } : {}), clock: clock.view(), then: MAX_THEN };
      outcome = null;
      const answer = await policy.run(msg, active);
      if (expired()) return;
      if (!answer?.ok) return stop(answer?.stderr || "操作策略运行失败", false, "program");
      const { reply, why: bad } = explainReply(answer.stdout, { mode: "stream", spec, area });
      if (!reply) return stop(`操作策略返回了无效指令（${bad}）`, false, "program");
      applyMarks(clock, reply.marks, timing, rounds, frame.t);
      clock.decided(frame.t, performance.now());
      const n0 = clock.view().n;
      const decided = performance.now();
      const metrics = { round: rounds, t: frame.t, capMs: frame.cap, analysisMs: frame.ms, decisionMs: decided - begin, waitMs: begin - frame.received, ...reply.note };
      timing?.("live step " + JSON.stringify(metrics));
      liveLog?.({ at: Date.now(), kind: "motion", wrap, grid: frame.rows, ...metrics, out: answer.stdout.trim().slice(0, 200) });
      for (const s of reply.says) progress?.(s);
      for (const [tag, o] of reply.tells) timing?.("live " + tag + " " + JSON.stringify(o));
      if (reply.verdict) {
        if (!reply.verdict.ok) return stop(reply.verdict.text, reply.verdict.stuck, "program");
        verdict = reply.verdict;
        finished = true;
        return;
      }
      if (reply.look) { arm(null); reseat = reply.look; return; }
      const act = reply.acts[0];
      if (!act) {
        if (reply.then) arm(reply.then, frame.t, n0); // 没按键（直走）：then 换备用键，then - 作废；都没有（中间帧）不动
        continue;
      }
      const dropped = { key: act.key, ok: false, t: frame.t };
      // 想的时候画面又往前走了：这个决定作废，拿最新的再问。认出来交给解法的那部分（格子、区域）和做决定那帧一样的新帧
      // 不算往前走（12-20 真机：读界面约 100 ms 里必来新帧，同一格里的帧也作废，800 ms 才按出去一个键）；照按，新帧留着下一轮问。
      if (boardMoved) { arm(null); outcome = dropped; continue; }
      const reused = !!check && decided - check.at <= 8;
      const current = reused ? check.tree : await read();
      const checkedAt = performance.now();
      if (expired()) return;
      if (state.app !== app || current.focusedWindowId !== id) return stop("焦点窗口变了");
      if (current.ended) return stop("本次操作已结束");
      if (boardMoved) {
        if (!reused && pending.received >= decided && checkedAt - decided <= 150) handoff = { tree: current, at: checkedAt };
        arm(null);
        outcome = dropped;
        continue;
      }
      const why = unfit(current);
      if (why) return stop(why);
      guard?.();
      arm(reply.then, frame.t, n0); // 先换掉旧的备用键，免得它在下面按键的同时又按
      // 这一帧之后宿主刚替它按过同一个键（备用键）：不再按一次
      if (lastBackup && lastBackup.at > frame.t && lastBackup.key === act.key) {
        outcome = { key: act.key, ok: true, t: frame.t, at: lastBackup.at };
        lastBackup = null;
        continue;
      }
      const sent = performance.now();
      if (!acted && openedAt != null) timing?.("live start " + JSON.stringify({ prepareMs: lap.prepareMs ?? 0, beginMs: lap.beginMs ?? 0, setupMs: lap.setupMs ?? 0, firstFrameMs: Math.round(frame.t - openedAt), firstKeyMs: Math.round(sent - openedAt) }));
      lastPress = sent;
      outcome = { key: act.key, ok: true, t: frame.t, at: sent };
      const same = backlog.length + (pending ? 1 : 0); // 核对时来了、但画面一样的帧
      const input = { round: rounds, t: frame.t, reused, checkMs: sent - decided, captureToInputMs: sent - frame.t, ...(same ? { same } : {}) };
      timing?.("live dispatch " + JSON.stringify(input));
      await call("pressKey", { appHandle: app, key: act.key }, "act");
      clock.sent(act.key, frame.t);
      clock.pressed(performance.now() - decided);
      input.dispatchMs = performance.now() - sent;
      timing?.("live input " + JSON.stringify(input));
      liveLog?.({ at: Date.now(), kind: "input", key: act.key, ...input });
      acted++;
      state.stale = true;
    }
  }
  function onFrame(f) {
    if (expired() || reseat) return true;
    if (interrupted?.()) { stats.interrupted = true; stop(LIVE_INTERRUPTED); return true; }
    if (f.scale != null && f.scale !== cur.scale) { stop("窗口比例变了"); return true; }
    const rows = f.grid?.rows;
    if (!Array.isArray(rows) || rows.length !== cur.rows || rows.some((r) => typeof r !== "string" || r.length !== cur.cols)) {
      stop("盘面大小不符");
      return true;
    }
    if (pending) {
      backlog.push(pending);
      if (backlog.length > 8) backlog.shift();
    }
    if (deciding && !boardMoved && !sameBoard({ rows, areas: f.areas ?? null }, deciding)) boardMoved = true;
    // 帧时间换成宿主的钟：连续截屏进程报的 t 是它自己的钟（从它起来算），宿主这边都用 performance.now()。
    // 偏移 = 收到的时刻 − 截屏、认格子用的时间 − t，取这次连续截屏里最小的（多出来的是送过来路上耽搁的）；两边的钟走得一样快。
    // 偏移变小时前面的帧算晚了一点，新帧时间至少比上一帧晚一点，不回退。
    const received = performance.now(), cost = (Number(f.cap) || 0) + (Number(f.ms) || 0);
    // 一下小了 SKEW_JUMP_MS 以上不是路上耽搁（送帧不会慢这么多），是对方的钟跳了（重启、模拟时间），不跟。
    if (Number.isFinite(f.t)) { const off = received - cost - f.t; if (skew == null || (off < skew && skew - off <= SKEW_JUMP_MS)) skew = off; }
    const t = lastT = Math.max(Number.isFinite(f.t) ? f.t + skew : received - cost, lastT + 0.001);
    // 开关上没开环绕：看动点有没有从一边出去、从对边进来（同一行或同一列，再走一步还接得上）。认定了这一局就按环绕算，
    // 从这一帧起每帧带 wrap: true 交给解法，记一行。只管这一局，不记进窗口状态（下一局开关可能关了，还能从移动重新认）。
    // 放在记下收到时刻之后：不把认格子的这点时间算进帧的路上耽搁。
    if (!wrap) {
      wrapWatch ??= edgeWrapWatch(cur.rows, cur.cols);
      const hit = wrapWatch(rows);
      if (hit) {
        wrap = wrapSeen = true;
        const line = { dir: hit.dir, from: hit.from, to: hit.to, at: hit.at };
        timing?.("live wrap " + JSON.stringify(line));
        liveLog?.({ at: Date.now(), kind: "wrap", ...line });
      }
    }
    pending = { t, rows, areas: f.areas ?? null, cap: f.cap, ms: f.ms, received };
    if (!worker) worker = drain().catch((e) => stop(e.message)).finally(() => { worker = null; });
    return false;
  }
  let end;
  try {
    for (;;) {
      skew = null; // 每次连续截屏重新对一次钟
      end = await live(id, { rect: cur.rect, grid: cur.grid, ...(cur.areas ? { areas: cur.areas } : {}), fps: 30, seconds: Math.max(0.001, (deadline - performance.now()) / 1000) }, onFrame, active);
      await worker;
      if (!reseat || expired() || !end?.ok || end.done === "lost") break;
      // 解法要重新设置（比如盖着的提示消失了）：停下连续截屏，再截给它看，按新的设置接着来。
      const want = reseat;
      reseat = null;
      deciding = null;
      pending = null;
      backlog = [];
      wrapWatch = null; // 新的设置可能换了行列：从头看
      const again = await setup(want);
      if (again.verdict) {
        if (!again.verdict.ok) stop(again.verdict.text, again.verdict.stuck, "program");
        else { verdict = again.verdict; finished = true; }
        break;
      }
      const next = await streamOf(again.start);
      if (!next) { stop("无法按指定范围截取盘面，请检查录屏权限、范围或缩小窗口"); break; }
      cur = next;
      if (expired()) break;
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    stop(error.message, false, error.program ? "program" : "host");
  } finally {
    finished = true;
    clearTimeout(planTimer);
    plan = null;
    controller.abort();
    await worker;
    await firing;
  }
  signal?.throwIfAborted();
  // 收尾：问解法这一趟算不算做成、要不要记住盘面；它的汇总记进耗时记录。
  const fin = await policy.run({ live: "end", why: failure ? "stop" : (end?.done ?? null), ...(outcome ? { sent: outcome } : {}) }, signal).catch(() => null);
  signal?.throwIfAborted();
  const closing = fin?.ok ? parseReply(fin.stdout, { mode: "end", spec, area }) : null;
  timing?.("live timing " + JSON.stringify({ ...(closing?.note ?? {}), ...clock.summary(), rounds, acted }));
  if (failure) {
    if (stalled) stats.stalled = true;
    return result(false, failure, failCause);
  }
  if (verdict) return result(true, verdict.text, "done");
  if (!end?.ok || end.done === "lost") return result(false, end?.error || "实时画面中断");
  const v = closing?.verdict;
  if (v) {
    if (v.stuck) stats.stalled = true;
    if (v.ok && closing.keep && memory) await memory.save(closing.keep).catch(() => {});
    return result(v.ok, v.text, v.ok ? "done" : "program");
  }
  if (!acted) stats.stalled = true;
  return result(spec.timed && acted > 0, "到达时间上限，结果以画面为准", "time");
}
