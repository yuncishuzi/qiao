/**
 * drawn-title.js — 整个窗口画出来的聊天，从截图认出的字里找开着的那个聊天的标题。只看位置和颜色，不看字的意思。
 *
 * 12-22 真模型考过：顶上几段字全交给模型挑，搜索框里留着的名字、弹出来的通知会被当成标题（把握 0.82，和认对的 0.84 分不开）。
 * 所以先把位置、外框就看得出不是标题的去掉（titleLines），剩下的再问模型；会话栏里选中的那一行（pickedRow）是第二个证据（settleTitle）。
 * 标题没认出来、只剩搜索框里留着的名字时，模型照样有九成把握：看不出选中哪一行的，还得在标题该在的位置上（spotOf）；没有像素的一律不定。
 */
import { flat } from "./search-miss.js";
import { titleCore } from "./send-gate.js";

/** 顶上多高算标题那一条（点）。 */
export const STRIP_PT = 100;
/** 只有标题一个证据时，模型至少要这么有把握；选中的那一行也是它时，这么有把握就够。 */
const ALONE_SURE = 0.9;
const BACKED_SURE = 0.5;
/** 两种底色差多少算不一样（三个通道加起来）。框和分栏线常常很浅。 */
const TINT = 12;
const FAINT = 5;

const letters = (x) => /\p{L}/u.test(x.text);
const mid = (x) => x.box[1] + x.box[3] / 2;
const right = (x) => x.box[0] + x.box[2];

/** 一小片的底色：每个通道的中位数。img 是整窗的像素，坐标是窗口里的点。出了窗口回 null。 */
function tint(img, width, [x, y, w, h]) {
  const k = img.width / width;
  const x0 = Math.max(0, Math.round(x * k)), x1 = Math.min(img.width, Math.round((x + w) * k));
  const y0 = Math.max(0, Math.round(y * k)), y1 = Math.min(img.height, Math.max(Math.round(y * k) + 1, Math.round((y + h) * k)));
  if (y < 0 || x1 <= x0 || y1 <= y0) return null;
  const n = img.channels ?? 3;
  const step = Math.max(1, Math.floor((x1 - x0) / 60));
  const all = [[], [], []];
  for (let j = y0; j < y1; j += 1) for (let i = x0; i < x1; i += step) for (let c = 0; c < 3; c += 1) all[c].push(img.data[(j * img.width + i) * n + c]);
  return all.map((a) => a.sort((p, q) => p - q)[a.length >> 1]);
}
const apart = (a, b, by = TINT) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) > by;

/** 这行字在一个小框里（搜索框、按钮、页签）：紧挨着的上面和下面底色都变了。标题栏比字高得多，不算。 */
function boxed(img, width, x) {
  const [left, top, w, h] = x.box;
  const own = tint(img, width, [left, top - 2, w, 2]);
  if (!own) return false;
  const reach = Math.max(6, h * 0.65);
  const edge = (at) => { for (let d = 2; d <= reach; d += 1) { const c = tint(img, width, [left, at(d), w, 1]); if (c && apart(own, c, FAINT)) return true; } return false; };
  return edge((d) => top - d - 1) && edge((d) => top + h + d);
}

/** 只留字母、数字、汉字：表情、标点常常认不出、认成别的。 */
const plain = (t) => flat(String(t ?? "").normalize("NFKC")).replace(/[^\p{L}\p{N}]/gu, "");
/** part 和 whole 里最像的那一段差几个字。 */
function gap(part, whole) {
  let row = new Array(whole.length + 1).fill(0);
  for (let i = 1; i <= part.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= whole.length; j += 1) next.push(Math.min(row[j - 1] + (part[i - 1] === whole[j - 1] ? 0 : 1), row[j] + 1, next[j - 1] + 1));
    row = next;
  }
  return Math.min(...row);
}
const slack = (n) => (n < 3 ? 0 : n < 10 ? 1 : 2);
/** 这行字是不是刚打的（或者折行、滚走以后剩下的一段）：对得上几个字，不是回 0。认错一两个字的也算；短的一字不差，后面只许粘着光标认成的一两个字母。 */
function typedIn(text, typed) {
  const a = [...plain(text)], b = [...plain(typed)];
  if (!b.length) return flat(typed) && flat(text) === flat(typed) ? 1 : 0;
  if (!a.length) return 0;
  if (a.length <= b.length) return gap(a, b) <= slack(a.length) ? a.length : 0;
  if (b.length < 3) return /^[a-z0-9]{1,2}$/i.test(a.slice(b.length).join("")) && a.slice(0, b.length).join("") === b.join("") ? b.length : 0;
  return a.length <= b.length * 2 + 4 && gap(b, a) <= slack(b.length) ? b.length : 0;
}
/** 和它左边对齐的还有好几行、上下拉得很开：会话栏里的一行，不是写消息的地方。 */
function stacked(x, items, height, far = 0.3) {
  const col = items.filter((y) => y !== x && Math.abs(y.box[0] - x.box[0]) <= 4);
  return col.length >= 4 && Math.max(...col.map(mid)) - Math.min(...col.map(mid)) > height * far;
}
/** 写消息的地方从哪里开始（离左边多少点），定不下来回 null。 */
export const paneLeft = (items, look) => typedLine(items, look)?.box[0] ?? null;
/**
 * 写消息的框里刚打的那一行：窗口下半截里刚打的那几个字。会话栏的预览、右边自己刚发过的常常就是「好」「收到」，不能算。
 * point 是打字前点的位置：几处对得上的取离它最近的；没点过、点的是别处的，对得上的只有一处才算。定不下来回 null。
 */
function typedLine(items, { typed, width, height, point = null }) {
  let got = items.filter((x) => x.box[1] > height * 0.5 && x.box[0] < width * 0.6).map((x) => ({ x, n: typedIn(x.text, typed) })).filter((l) => l.n > 0 && !stacked(l.x, items, height));
  const most = Math.max(0, ...got.map((l) => l.n));
  got = got.filter((l) => l.n * 2 >= most);
  if (!got.length) return null;
  // 点在写消息的框里：框里的字从上面开始写，框可能很高
  const p = point && point[1] > height * 0.5 ? point : null;
  if (p) {
    const off = (x) => Math.abs(mid(x) - p[1]);
    const near = got.filter(({ x }) => off(x) < 130 && p[0] > x.box[0] - 40).sort((a, b) => off(a.x) - off(b.x) || Math.abs(a.x.box[0] - p[0]) - Math.abs(b.x.box[0] - p[0]))[0];
    if (near) return near.x;
    if (got.some(({ x }) => p[0] > x.box[0])) return null; // 点的地方在它右边、又离得远：点的那个框里的字没认出来
  }
  const left = got[0].x.box[0];
  return got.every(({ x }) => Math.abs(x.box[0] - left) <= 8) ? got[0].x : null;
}

/**
 * 顶上那一条里可能是标题的几行（从上到下、从左到右）。去掉的：
 *   - 在写消息的地方左边（会话栏上面的搜索框、软件名字）；
 *   - 偏在聊天那一块右边的（弹出来的通知、「视频」这些按钮）：标题靠左或者居中；
 *   - 就在刚才搜人打字的那一格里的（search：那一格的位置）；
 *   - 外面有小框的（有像素才看得出）；
 *   - 紧跟在另一行下面、字更小的（「在线」、人数）。
 */
export function titleLines(items, { width, height, typed = "", point = null, search = null, img = null }) {
  const strip = Math.min(STRIP_PT, height * 0.15);
  const left = paneLeft(items, { typed, width, height, point });
  const center = ((left ?? 0) + width) / 2;
  const inSearch = (x) => search && search.width === width && search.height === height && Math.abs(mid(x) - search.y) < 14 && x.box[0] > search.x - 30 && x.box[0] < search.x + 30;
  const kept = items.filter((x) => x.box[1] < strip && letters(x))
    .filter((x) => !(left !== null && (right(x) < left - 40 || x.box[0] < left - 80)) && x.box[0] + x.box[2] / 2 < center + width * 0.05 && !inSearch(x) && !(img && boxed(img, width, x)))
    .sort((p, q) => p.box[1] - q.box[1] || p.box[0] - q.box[0]);
  return kept.filter((x) => !kept.some((y) => y !== x && Math.abs(y.box[0] - x.box[0]) <= 12 && x.box[1] > y.box[1] && x.box[1] - (y.box[1] + y.box[3]) < y.box[3] && x.box[3] < y.box[3] * 0.9));
}

/**
 * 会话栏和聊天那一块从哪里分开（离左边多少点）。左边没有会话栏回 0；有却看不出在哪分的回 null。
 * 每隔一段取一行像素，在会话栏的字和写消息的地方之间找颜色变了的一列，大多数行都在同一列变的才算。
 */
function paneEdge(items, { width, height, left, img }) {
  const side = items.filter((x) => x.box[1] > height * 0.15 && x.box[0] < left - 80);
  if (!side.length) return 0;
  const from = Math.max(...side.map((x) => Math.min(right(x), left - 10)));
  const rows = Array.from({ length: 15 }, (_, i) => height * (0.2 + i * 0.05));
  const votes = new Map();
  for (const y of rows) for (const at of changes(img, width, y, from - 4, left)) votes.set(at, (votes.get(at) ?? 0) + 1);
  const near = (at) => [-1, 0, 1].reduce((n, d) => n + (votes.get(at + d) ?? 0), 0);
  const best = [...votes.keys()].sort((p, q) => near(q) - near(p) || p - q)[0];
  return best !== undefined && near(best) >= rows.length * 0.7 ? best : null;
}
/** 这一行像素在 [from, to] 里颜色变了的列（点）。 */
function changes(img, width, y, from, to) {
  const out = [];
  let was = null;
  for (let x = Math.max(0, Math.round(from)); x <= to; x += 1) {
    const c = tint(img, width, [x, Math.round(y), 1, 1]);
    if (was && c && apart(was, c, FAINT)) out.push(x);
    was = c;
  }
  return out;
}
/**
 * 顶上这一行在什么位置：left 聊天那一块的左上角（标题该在的地方），bar 横跨整个窗口的顶栏里（会话栏和聊天在这一行上没有分开），
 * other 在聊天那一块里、不靠左，list 在会话栏里，"" 看不出（没有像素、分不清会话栏在哪）。
 */
export function spotOf(line, items, { width, height, typed = "", point = null, img = null }) {
  const left = paneLeft(items, { typed, width, height, point });
  if (!img || left === null) return "";
  const edge = paneEdge(items, { width, height, left, img });
  if (edge === null) return "";
  const [x, y, , h] = line.box;
  if (edge > 0) {
    const rows = [y - 4, y - 2, y + h + 2, y + h + 4].filter((v) => v >= 0);
    if (rows.filter((v) => changes(img, width, v, edge - 4, edge + 3).length).length * 2 < rows.length) return "bar";
    if (x < edge - 2) return "list";
  }
  return x >= edge - 2 && x - edge <= 100 ? "left" : "other";
}

/** 底色是选中的那种：带颜色，或者和别的行差得多。只深了一点点的灰，也可能是鼠标停在那里。 */
const spread = (c) => Math.max(...c) - Math.min(...c);
const picked = (c, base) => Math.abs(spread(c) - spread(base)) > TINT || apart(c, base, 60);
/** 会话栏那一列字从哪里开始：左边一样齐的几列里字最多的。最左边一排图标下面的字、右边的时间都比它短。 */
function rowsFrom(items) {
  const sum = (x) => items.filter((y) => Math.abs(y.box[0] - x.box[0]) <= 4).reduce((n, y) => n + y.box[2], 0);
  return [...items].sort((p, q) => sum(q) - sum(p) || p.box[0] - q.box[0])[0]?.box[0] ?? 0;
}

/**
 * 会话栏里底色和别的行都不一样的几行：row 是选中的那一行的名字，看不准（没有、好几处、可能只是鼠标停着）是 ""；
 * maybe 只有一行深了一点点，选中的、鼠标停着的都可能；lit 亮着的全部，看它变没变用。
 */
export function litRows(items, { width, height, typed = "", point = null, img = null }) {
  const none = { row: "", maybe: "", lit: "", at: null };
  const left = paneLeft(items, { typed, width, height, point });
  if (!img || left === null) return none;
  const side = items.filter((x) => x.box[1] >= Math.min(STRIP_PT, height * 0.15) * 0.6 && right(x) < left && x.box[1] > 40);
  const from = rowsFrom(side);
  const lines = side.filter((x) => x.box[0] >= from - 10)
    .map((x) => ({ x, c: tint(img, width, [x.box[0], x.box[1] - 3, x.box[2], 2]) })).filter((l) => l.c).sort((p, q) => mid(p.x) - mid(q.x) || p.x.box[0] - q.x.box[0]);
  const groups = [];
  for (const l of lines) {
    const g = groups.at(-1);
    if (g && !apart(g[0].c, l.c)) g.push(l); else groups.push([l]);
  }
  const base = groups.map((g) => ({ c: g[0].c, n: groups.filter((o) => !apart(o[0].c, g[0].c)).reduce((n, o) => n + o.length, 0) })).sort((p, q) => q.n - p.n)[0]?.c;
  const alone = groups.filter((g) => mid(g.at(-1).x) - mid(g[0].x) < 60 && !groups.some((o) => o !== g && !apart(o[0].c, g[0].c)));
  // 别的行得多出不少，不然说不清亮着的是哪种
  if (!alone.length || lines.length - Math.max(...alone.map((g) => g.length)) < 5) return none;
  const nameAt = (g) => {
    const first = g.filter((l) => letters(l.x));
    const top = Math.min(...first.map((l) => mid(l.x)));
    return first.filter((l) => mid(l.x) - top < 8).sort((p, q) => p.x.box[0] - q.x.box[0])[0]?.x;
  };
  const nameOf = (g) => nameAt(g)?.text.trim() ?? "";
  const strong = alone.filter((g) => picked(g[0].c, base));
  return { row: strong.length === 1 ? nameOf(strong[0]) : "", maybe: !strong.length && alone.length === 1 ? nameOf(alone[0]) : "", lit: alone.map(nameOf).join("\n"),
    at: nameAt(strong.length === 1 ? strong[0] : !strong.length && alone.length === 1 ? alone[0] : [])?.box ?? null };
}
/** 会话栏里选中的那一行的名字，看不准回 ""。 */
export const pickedRow = (items, look) => litRows(items, look).row;

/** 会话栏里的名字和标题是同一个：一样，或者栏里太窄、后面省略了。 */
export function sameRow(row, title) {
  const a = titleCore(row), b = titleCore(title);
  if (!a || !b) return false;
  if (a === b) return true;
  const cut = String(row).trim().match(/^(.+?)\s*(?:…|\.{2,})$/u)?.[1];
  return Boolean(cut) && [...flat(cut)].length >= 2 && b.startsWith(flat(cut));
}

/**
 * 标题定不定得下来：回标题，定不下来回 ""（问用户）。spots 是每一段的位置（spotOf），searched 刚才在哪一格搜过人是知道的。
 *   - 没有像素：看不出位置、外框，一律不定；
 *   - 选中的那一行也是它：只剩这一段的不用问模型（pick 给 null），剩几段的模型有一半把握就够。在整窗的顶栏里、又不知道搜索框是哪一格的，
 *     可能是搜索框里的名字和亮着的搜索结果，不算；
 *     左上角另有一段、它却不在左上角的，也可能是，不算；
 *   - 看不出选中的是哪一行：在标题该在的位置上、模型很有把握；选中的是别人，不算。
 */
export function settleTitle({ tops, spots = [], row = "", searched = false }, pick = null) {
  const at = pick ? tops.findIndex((_, i) => pick.choice === `t${i}`) : tops.length === 1 ? 0 : -1;
  if (at < 0 || !spots[at]) return "";
  if (row) return sameRow(row, tops[at]) && (spots[at] !== "bar" || searched) && !(spots[at] === "other" && spots.includes("left")) && (!pick || pick.confidence >= BACKED_SURE) ? tops[at] : "";
  return pick && spots[at] === "left" && pick.confidence >= ALONE_SURE ? tops[at] : "";
}
/** 顶上剩下的几段字，一样的合成一段；look.row 是亮着的那一行；at 是哪一行，spots 是它在什么位置（一样的字有几处的，取最像标题的那处）。 */
export function topsOf(lines, items, look, name = (x) => x.text.trim()) {
  const rank = ["left", "other", "bar", ""];
  let all = lines.map((x) => ({ x, name: name(x), spot: spotOf(x, items, look) })).filter((l) => l.spot !== "list");
  // 有在标题该在的位置上的：顶栏里的不算；看不出亮着哪行的，别处的也不算（反正定不了，留着只会让模型拿不准）
  if (all.some((l) => l.spot === "left")) all = all.filter((l) => l.spot === "left" || (l.spot === "other" && look.row));
  const tops = [...new Set(all.map((l) => l.name))].slice(0, 8);
  const best = tops.map((t) => all.filter((l) => l.name === t).sort((p, q) => rank.indexOf(p.spot) - rank.indexOf(q.spot))[0]);
  return { tops, at: best.map((l) => l.x), spots: best.map((l) => l.spot) };
}

/** 聊天那一块里的字：top 顶上那一条的，talk 顶上和写消息的地方之间的消息。分不清会话栏在哪的，全都算。 */
export function paneText(items, { width, height, typed = "", point = null, img = null }) {
  const left = paneLeft(items, { typed, width, height, point });
  const edge = left === null || !img ? null : paneEdge(items, { width, height, left, img });
  const from = edge ?? (left === null ? 0 : left - 80);
  const strip = Math.min(STRIP_PT, height * 0.15);
  const mine = items.filter((x) => x.box[0] >= from - 2 && letters(x));
  const text = (l) => l.map((x) => x.text).join("\n");
  return { top: text(mine.filter((x) => x.box[1] < strip)), talk: text(mine.filter((x) => x.box[1] >= strip && x.box[1] < height * 0.75 && !typedIn(x.text, typed))) };
}
/** 左边有没有一列会话：好几行左边对齐，右边另有几行字（消息）。终端也是一列对齐的字，右边没有别的。 */
export const hasList = (items, { width, height }) => items.some((x) => x.box[0] < width * 0.35 && stacked(x, items, height, 0.15)
  && items.filter((y) => letters(y) && y.box[1] > height * 0.15 && y.box[0] > x.box[0] + 120).length >= 2);

/** 画面上半截的样子：分成小格，每格的平均颜色。认不出字的时候拿它比。 */
export function pictureOf(img) {
  if (!img) return null;
  const n = img.channels ?? 3, cols = 48, rows = 24, high = img.height * 0.5, out = [];
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) {
    const x0 = Math.floor((c * img.width) / cols), x1 = Math.floor(((c + 1) * img.width) / cols), y0 = Math.floor((r * high) / rows), y1 = Math.floor(((r + 1) * high) / rows);
    let sum = 0, k = 0;
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) { const p = (y * img.width + x) * n; sum += img.data[p] + img.data[p + 1] + img.data[p + 2]; k += 1; }
    out.push(k ? sum / k : 0);
  }
  return out;
}
export const samePicture = (a, b) => Boolean(a && b) && a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 6);

/** 搜出来的结果里正好叫这个名字的几行（左边对齐的才是一列结果）：[{ box, name, under 紧跟在下面的那行字, head 上面那行字 }]。field 搜索框那一格。 */
export function namedRows(items, field, same) {
  const hit = items.filter((x) => x !== field && mid(x) > mid(field) + 8 && same(x.text));
  const cols = hit.map((x) => hit.filter((y) => Math.abs(y.box[0] - x.box[0]) <= 6)).sort((p, q) => q.length - p.length)[0] ?? [];
  const near = (x) => items.filter((y) => y !== x && Math.abs(y.box[0] - x.box[0]) <= 12);
  return cols.sort((p, q) => p.box[1] - q.box[1]).map((x) => {
    const under = near(x).filter((y) => y.box[1] > mid(x) && y.box[1] - (x.box[1] + x.box[3]) < x.box[3] * 1.5 && !hit.includes(y)).sort((p, q) => p.box[1] - q.box[1])[0];
    const head = items.filter((y) => y !== field && y.box[1] + y.box[3] <= mid(x) && y.box[0] <= x.box[0] + 12 && y.box[1] > field.box[1] + field.box[3]).sort((p, q) => q.box[1] - p.box[1])[0];
    return { box: x.box, name: x.text.trim(), under: under?.text.trim() ?? "", head: head?.text.trim() ?? "" };
  });
}

// ── 核对完到真按下去之间：不认字，只比三小块画面 ──────────────────────

/** 哪几块：标题（没有就是顶上可能是标题的几段，再没有就是聊天那一块的顶上）、会话栏里亮着的那个名字、刚打的字。 */
export function marksOf(items, look, { tops = [], row = null } = {}) {
  const { width, height, img } = look;
  if (!img) return null;
  const typed = typedLine(items, look)?.box ?? null;
  const from = typed ? Math.max(0, typed[0] - 40) : 0;
  // 名字后面空着的一小段也比（换成了名字更长的），不碰右边的时间
  const next = row ? Math.min(...items.filter((x) => Math.abs(mid(x) - row[1] - row[3] / 2) < 10 && x.box[0] > row[0] + 2).map((x) => x.box[0] - 6), row[0] + row[2] + row[3] * 3) : 0;
  return { img, width, height, tops, row: row && [row[0], row[1], Math.max(row[2], next - row[0]), row[3]], typed, bar: [from, 4, width - from, Math.min(STRIP_PT, height * 0.15) - 8] };
}
const EDGE = 90; // 一个点三个通道加起来差多少算不一样：压缩的杂色、窗口颜色微微变都没这么多
/** a 图里 box 这一块挪 [dx, dy] 以后和 b 图比：每一列有几个点不一样。出了窗口回 null。 */
function columns(a, b, [x, y, w, h], dy = 0) {
  const x0 = Math.max(0, Math.round(x)), x1 = Math.min(a.width, Math.round(x + w)), y0 = Math.max(0, Math.round(y)), y1 = Math.min(a.height, Math.round(y + h));
  if (y0 + dy < 0 || y1 + dy > b.height) return null;
  const n = a.channels ?? 3, m = b.channels ?? 3, out = [];
  for (let i = x0; i < x1; i += 1) {
    let k = 0;
    for (let j = y0; j < y1; j += 1) {
      const p = (j * a.width + i) * n, q = ((j + dy) * b.width + i) * m;
      if (Math.abs(a.data[p] - b.data[q]) + Math.abs(a.data[p + 1] - b.data[q + 1]) + Math.abs(a.data[p + 2] - b.data[q + 2]) > EDGE) k += 1;
    }
    out.push(k);
  }
  return out;
}
/** 一样：不一样的点不到百分之一。 */
const alike = (cols) => Boolean(cols) && cols.reduce((n, k) => n + k, 0) <= Math.max(2, cols.length * 0.16);
/**
 * 按下去之前又截的一张（img）里，开着的还是不是核对过的那个。标题后面多看一点（同名的群多个人数）；
 * 亮着的那一行会因为来了新消息上下挪，整列里找得到就算；刚打的字后面有光标在闪，差一两列不算。
 */
export function sameMarks(was, img, title = -1) {
  if (img.width !== was.img.width || img.height !== was.img.height) return false;
  const boxes = title >= 0 && was.tops[title] ? [was.tops[title]] : was.tops.length ? was.tops : [was.bar];
  const wide = (b) => (b === was.bar ? b : [b[0] - 2, b[1], b[2] + 2 + b[3] * 3, b[3]]);
  if (!boxes.every((b) => alike(columns(was.img, img, wide(b))))) return false;
  if (was.typed) {
    const off = columns(was.img, img, was.typed);
    if (off.filter((k) => k >= 3).length > 3) return false;
  }
  if (!was.row) return true;
  const at = [0];
  for (let d = 1; d < was.height; d += 1) at.push(d, -d);
  // 名字上面那一小条的底色也一样（还亮着）：选中的底色和别的行常常差得很少，和字一起比看不出
  const over = ([x, y, w], d) => [x, y - 3 + d, w, 2];
  const base = tint(was.img, was.width, over(was.row, 0));
  return at.some((d) => { const c = tint(img, was.width, over(was.row, d)); return Boolean(base && c) && !apart(base, c) && alike(columns(was.img, img, was.row, d)); });
}
