/**
 * 读表格、在本地算数（desktop op table、table 指令）：只读，不动界面。
 *
 * 报表、订单、账单这类界面，模型自己数行、加数容易错。宿主把窗口（或给定的一块）里的表格读成表头 + 行，
 * 按结构化的条件筛选、排序、求和、计数、求平均、取最大最小、两列相减、取最新一行，只把算出的数和前几行交给模型。
 * 条件全是结构化的（列名或列号、比较符、值），模型不写表达式代码。
 *
 * 原则：宁可说不确定，也不给看起来很肯定的错数。读不准的格子、放不准的行不算进去，结果里写一句；
 * 像合计、小计的行照算，同时给出不算它们的数，由模型判断。
 *
 * 表格从哪儿来，按先后：
 *  1. 控件树里的表格结构：表格、大纲、网格下面的行和格子（表头取表头行、列、行外的表头格，没有就看第一行像不像表头）；
 *     列表里每一项有几段字、段数对得上的，也当成表格。
 *  2. 控件里的整段文字按制表符、竖线、逗号分开的（多行文本框里贴的表）。
 *  3. 带位置的控件和画面上读到的字：按 y 归成行、按 x 对成列。
 * 每行分成：数据行、分组标题（只有一格）、放不准的行（格子数和表头对不上又没法按位置放，合并的格子、空格子）。
 * 只有数据行参与计算，主答案永远是这些行照算；像合计、小计的行（每列单独看）只附一句「不算它是 X」。
 *
 * 纯函数，不碰 dsh。
 */
import { norm } from "./tree.js";

/** 不写 rows 时附几行：算了数的少附几行，只是读表的多附几行。最多能要几行。 */
export const TABLE_SHOW = 5;
export const TABLE_SHOW_PLAIN = 10;
export const TABLE_SHOW_MAX = 50;
/** 给模型的整段最多这么多字，超了少附几行。 */
export const TABLE_TEXT_MAX = 3000;
const CELL_MAX = 30;
const HEAD_MAX = 20;

const plain = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const clip = (s, n) => {
  const chars = Array.from(String(s));
  return chars.length > n ? `${chars.slice(0, n - 1).join("")}…` : chars.join("");
};

// ───────────────────────── 数字 ─────────────────────────

const CUR_HEAD = /^(?:US\$|HK\$|NT\$|RMB|CNY|USD|EUR|HKD|JPY|GBP|[$¥€£₩₹₽฿₫₱])/i;
const CUR_TAIL = /(?:元|圆|円|RMB|CNY|USD|EUR|HKD|JPY|GBP|[$¥€£₩₹₽฿₫₱])$/i;
/** 同一种钱的几种写法记成一个。 */
const CUR_SAME = new Map([["¥", "¥"], ["元", "¥"], ["圆", "¥"], ["rmb", "¥"], ["cny", "¥"], ["$", "$"], ["us$", "$"], ["usd", "$"], ["hk$", "HK$"], ["hkd", "HK$"], ["nt$", "NT$"], ["€", "€"], ["eur", "€"], ["£", "£"], ["gbp", "£"], ["円", "JPY"], ["jpy", "JPY"]]);
const curOf = (s) => CUR_SAME.get(s.toLowerCase()) ?? s;
/** 认识的三字母币种代码（别的写在数后面的三个大写字母也当币种，但提示时说「币种或单位」）。 */
const KNOWN_CODES = new Set(["CNY", "USD", "EUR", "HKD", "JPY", "GBP", "TWD", "SGD", "AUD", "CAD", "CHF", "KRW", "INR", "RUB", "THB", "VND", "PHP", "MYR", "NZD", "SEK", "NOK", "DKK", "MOP", "IDR", "AED", "SAR", "BRL", "MXN", "ZAR", "TRY", "PLN"]);
const UNIT_TAIL = /[\p{Script=Han}a-zA-Z]{1,3}$/u;

function num(t, style) {
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  const p = t.indexOf(".");
  return { n, decimals: p >= 0 ? t.length - p - 1 : 0, style };
}

/**
 * 去掉符号、单位后的数字本身。style：这一格自己看得出的写法（"dot" 点是小数点、"comma" 逗号是小数点、null 看不出）。
 * 1,234 / 1.234 这种两种读法都通的按 habit 读；habit 是 "unsure"（整列两种写法都有）时回 `{ ambiguous: true }`。
 * 空格只认千分位（1 234 567、12 345）；200 150 这种当成两个数，不是数。
 */
function readCore(s, habit) {
  if (/\s/.test(s)) {
    if (!/^(?:\d{1,2}(?: \d{3})+|\d{3}(?: \d{3}){2,})(?:[.,]\d+)?$/.test(s)) return null;
    return num(s.replace(/ /g, "").replace(",", "."), null);
  }
  if (!/^(?:\d[\d,.']*|\.\d+)$/.test(s)) return null;
  if (s.includes("'")) return /^\d{1,3}(?:'\d{3})+(?:\.\d+)?$/.test(s) ? num(s.replace(/'/g, ""), "dot") : null;
  const comma = s.lastIndexOf(",");
  const dot = s.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    if (dot > comma && /^\d{1,3}(?:,\d{3})+\.\d+$/.test(s)) return num(s.replace(/,/g, ""), "dot");
    if (comma > dot && /^\d{1,3}(?:\.\d{3})+,\d+$/.test(s)) return num(s.replace(/\./g, "").replace(",", "."), "comma");
    return null;
  }
  if (comma >= 0) {
    if (/^[1-9]\d{0,2}(?:,\d{3}){2,}$/.test(s)) return num(s.replace(/,/g, ""), "dot");
    if (/^[1-9]\d{0,2},\d{3}$/.test(s)) return habit === "comma" ? num(s.replace(",", "."), null) : habit === "unsure" ? { ambiguous: true } : num(s.replace(",", ""), null);
    if (/^\d+,\d+$/.test(s)) return num(s.replace(",", "."), "comma");
    return null;
  }
  if (dot >= 0) {
    if (/^[1-9]\d{0,2}(?:\.\d{3}){2,}$/.test(s)) return num(s.replace(/\./g, ""), "comma");
    if (/^[1-9]\d{0,2}\.\d{3}$/.test(s)) return habit === "comma" ? num(s.replace(".", ""), null) : habit === "unsure" ? { ambiguous: true } : num(s, null);
    if (/^\d*\.\d+$/.test(s)) return num(s, "dot");
    return null;
  }
  return num(s, null);
}

/**
 * 格子里的字 → 数：千分位（1,234.5、1.234,5、1'234、1 234 567）、货币符号和代码（¥ $ € 元 CNY，记在 cur）、
 * 负数括号 (12.5)、正负号（含全角和减号 −）、百分号（12.5% 记成 12.5，unit 是 %）、万 / 亿、末尾短单位（12 件、3 KB，记在 unit）。
 * 日期、时间、版本号、编号里夹字母的不算数。
 * @param habit - 这一列的写法（habitOf）："dot"（默认）、"comma"、"unsure"
 * @returns `{ value, decimals, unit, cur, style }`；两种读法都通、按 habit 定不了的回 `{ ambiguous: true }`；不是数回 null
 */
export function scanNumber(raw, habit = "dot") {
  const r0 = String(raw ?? "");
  if (/^\d{1,15}$/.test(r0)) return { value: Number(r0), decimals: 0, unit: "", cur: "", style: null };
  if (!/[\d０-９]/.test(r0)) return null;
  let s = (/[^\x00-\x7f]/.test(r0) ? r0.normalize("NFKC") : r0).replace(/[\u2212\u2012\u2013\uFE63]/g, "-").replace(/\s+/g, " ").trim();
  if (!s || s.length > 40) return null;
  let neg = false;
  let cur = "";
  const paren = /^\((.*)\)$/.exec(s);
  if (paren) {
    neg = true;
    s = paren[1].trim();
  }
  const sign = () => {
    if (s[0] === "-" || s[0] === "+") {
      if (s[0] === "-") neg = !neg;
      s = s.slice(1).trim();
    }
  };
  sign();
  let m = CUR_HEAD.exec(s);
  if (m) {
    cur = curOf(m[0]);
    s = s.slice(m[0].length).trim();
    sign();
  }
  m = CUR_TAIL.exec(s);
  if (m && /\d\s*$/.test(s.slice(0, -m[0].length))) {
    cur ||= curOf(m[0]);
    s = s.slice(0, -m[0].length).trim();
  }
  // 末尾三个大写字母一律当币种（SGD、CHF 这类没列出的也是）。
  m = /(?<![A-Za-z])[A-Z]{3}$/.exec(s);
  if (!cur && m && /\d\s*$/.test(s.slice(0, -3))) {
    cur = curOf(m[0]);
    s = s.slice(0, -3).trim();
  }
  let unit = "";
  let scale = 1;
  let extra = 0;
  if (s.endsWith("%")) {
    unit = "%";
    s = s.slice(0, -1).trim();
  } else if (s.endsWith("‰")) {
    unit = "%";
    scale = 0.1;
    extra = 1;
    s = s.slice(0, -1).trim();
  } else if (/\d\s*[万亿]$/.test(s)) {
    scale = s.endsWith("亿") ? 1e8 : 1e4;
    s = s.slice(0, -1).trim();
  } else {
    const u = UNIT_TAIL.exec(s);
    if (u && /\d\s*$/.test(s.slice(0, -u[0].length))) {
      unit = u[0];
      s = s.slice(0, -u[0].length).trim();
    }
  }
  const core = readCore(s, habit);
  if (!core || core.ambiguous) return core;
  let decimals = core.decimals + extra;
  if (scale >= 1e4) decimals = Math.max(0, decimals - Math.round(Math.log10(scale)));
  const value = (neg ? -core.n : core.n) * scale;
  return { value: value === 0 ? 0 : value, decimals: Math.min(6, decimals), unit, cur, style: core.style };
}

/** 读得准的数（`{ value, decimals, unit, cur }`）；不是数、读不准回 null。 */
export function readNumber(raw, habit = "dot") {
  const r = scanNumber(raw, habit);
  return r && !r.ambiguous ? r : null;
}

/** readNumber 的数；不是数回 null。 */
export function parseNumber(raw, habit = "dot") {
  return readNumber(raw, habit)?.value ?? null;
}

/** 数按算出来的小数位写；百分数带 %，单位一样的带单位，钱一样的带符号。 */
export function formatNumber(n, { decimals = 0, unit = "", cur = "" } = {}) {
  const d = Math.max(0, Math.min(6, decimals));
  let s = (Math.round(n * 10 ** d) / 10 ** d).toFixed(d);
  if (/^-0(?:\.0*)?$/.test(s)) s = s.slice(1);
  if (/^[A-Z]{3}$/.test(cur)) s = `${s} ${cur}`;
  else if (cur) s = s.startsWith("-") ? `-${cur}${s.slice(1)}` : `${cur}${s}`;
  return s + unit;
}

// ───────────────────────── 日期 ─────────────────────────

const TIME = "(?:[\\sT]*(\\d{1,2}):(\\d{2})(?::(\\d{2}))?)?";
const RE_YMD = new RegExp(`^(\\d{4})[-/.年](\\d{1,2})[-/.月](\\d{1,2})日?${TIME}$`);
const RE_SLASH_Y = new RegExp(`^(\\d{1,2})/(\\d{1,2})/(\\d{4})${TIME}$`);
const RE_MD = new RegExp(`^(\\d{1,2})([-/月])(\\d{1,2})日?${TIME}$`);
const RE_TIME = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/**
 * 格子里的字 → 日期的几部分 `{ y, mo, d, h, mi, se, style }`（没写的年、月日是 null）：2026-12-20、2026/12/20 14:30、
 * 2026年12月20日、12/20/2026、12-20、12月20日、14:30。斜杠两边谁是月：一边大于 12 就定了（style 记下 "md" / "dm"），
 * 都不大于 12 按 habit；habit 是 "unsure" 回 `{ ambiguous: true }`。认不出回 null（「昨天」「刚刚」这类也是）。
 */
export function dateParts(raw, habit = "md") {
  const r0 = String(raw ?? "");
  const s = (/[^\x00-\x7f]/.test(r0) ? r0.normalize("NFKC") : r0).trim();
  if (!s || s.length > 40 || !/^\d/.test(s)) return null;
  const at = (m, i) => ({ h: +(m[i] ?? 0), mi: +(m[i + 1] ?? 0), se: +(m[i + 2] ?? 0) });
  const slash = (a, b) => {
    if (a > 12 && b <= 12) return [b, a, "dm"];
    if (b > 12 && a <= 12) return [a, b, "md"];
    if (a === b) return [a, b, null];
    if (habit === "unsure") return null;
    return habit === "dm" ? [b, a, null] : [a, b, null];
  };
  const ok = (p) => ((p.mo == null || (p.mo >= 1 && p.mo <= 12 && p.d >= 1 && p.d <= 31)) && p.h <= 23 && p.mi <= 59 && p.se <= 59 ? p : null);
  let m = RE_YMD.exec(s);
  if (m) return ok({ y: +m[1], mo: +m[2], d: +m[3], ...at(m, 4), style: null });
  m = RE_SLASH_Y.exec(s);
  if (m) {
    const p = slash(+m[1], +m[2]);
    return p ? ok({ y: +m[3], mo: p[0], d: p[1], ...at(m, 4), style: p[2] }) : { ambiguous: true };
  }
  m = RE_MD.exec(s);
  if (m) {
    let mo = +m[1];
    let d = +m[3];
    let style = null;
    if (m[2] === "/") {
      const p = slash(mo, d);
      if (!p) return { ambiguous: true };
      [mo, d, style] = p;
    }
    return ok({ y: null, mo, d, ...at(m, 4), style });
  }
  m = RE_TIME.exec(s);
  if (m) return ok({ y: null, mo: null, d: null, ...at(m, 1), style: null });
  return null;
}

/**
 * 日期的几部分 → 毫秒（按 UTC 排，只用来比先后）。没写年的用 fill 的年，再没有用今年；只有时间的用 fill 的那天，再没有用今天。
 * @param fill - 补的来源（条件值不带年时用格子的年）
 */
export function dateMs(p, now = Date.now(), fill = null) {
  if (!p || p.ambiguous) return null;
  const n = new Date(now);
  let y;
  let mo;
  let d;
  if (p.mo == null) {
    if (fill?.mo != null) [y, mo, d] = [fill.y ?? n.getFullYear(), fill.mo, fill.d];
    else [y, mo, d] = [n.getFullYear(), n.getMonth() + 1, n.getDate()];
  } else [y, mo, d] = [p.y ?? fill?.y ?? n.getFullYear(), p.mo, p.d];
  return Date.UTC(y, mo - 1, d, p.h, p.mi, p.se);
}

/** 格子里的字 → 可比先后的毫秒数；认不出、读不准回 null。 */
export function parseDate(raw, { now = Date.now(), habit = "md" } = {}) {
  return dateMs(dateParts(raw, habit), now);
}

/**
 * 一列的写法习惯：有格子写成 1,234.5 / 12.5（点是小数点）又有格子写成 1.234,5 / 12,5（逗号是小数点）就是 "unsure"；
 * 日期同理（13/05 是日在前，05/13 是月在前）。都看不出按常见的（点是小数点、月在前）。
 */
export function habitOf(cells) {
  let dot = 0;
  let comma = 0;
  let md = 0;
  let dm = 0;
  for (const c of cells) {
    if (!plain(c)) continue;
    const n = scanNumber(c, "dot");
    if (n?.style === "dot") dot += 1;
    else if (n?.style === "comma") comma += 1;
    const d = dateParts(c, "md");
    if (d?.style === "md") md += 1;
    else if (d?.style === "dm") dm += 1;
  }
  return { num: dot && comma ? "unsure" : comma ? "comma" : "dot", date: md && dm ? "unsure" : dm ? "dm" : "md" };
}

const isValue = (s) => scanNumber(s, "dot") !== null || dateParts(s, "md") !== null;

/** 一串格子按什么比：过半有字的格子是日期就按日期，是数就按数，不然按字。读不准的也算它那一类。 */
function kindOfCells(cells) {
  const vals = cells.filter((v) => plain(v));
  if (!vals.length) return "text";
  const dates = vals.filter((v) => dateParts(v, "md") !== null).length;
  const nums = vals.filter((v) => scanNumber(v, "dot") !== null).length;
  if (dates >= vals.length / 2 && dates >= nums) return "date";
  if (nums >= vals.length / 2) return "number";
  return "text";
}

// ───────────────────────── 表的样子 ─────────────────────────

const isYear = (n) => Boolean(n) && !n.ambiguous && Number.isInteger(n.value) && n.value >= 1900 && n.value <= 2100 && !n.unit && !n.cur;

/**
 * 第一行像不像表头：每格都有字；下面是数或日期的列，头上是字、或者写法不一样的数（「1月」上面、下面是金额）、
 * 或者年份（下面不是年份）。头上的数和下面的数写法一样（像数据）就不是。整张表都是字时，第一行各格不重复、至少三行也算。
 * 透视表的左上角可以空着（第一列下面是字时）。只看前 200 行。
 */
export function headerLike(rows) {
  if (rows.length < 2) return false;
  const [first, ...rest] = rows;
  const body = rest.slice(0, 200);
  const blank = first.map((c, k) => (plain(c) ? -1 : k)).filter((k) => k >= 0);
  if (!first.length || blank.length > 1 || (blank.length === 1 && (blank[0] !== 0 || first.length < 2))) return false;
  let strong = false;
  for (let k = 0; k < first.length; k += 1) {
    const h = first[k];
    const cells = body.map((r) => r[k]).filter((c) => plain(c));
    const kind = kindOfCells(cells);
    if (!plain(h)) {
      if (kind !== "text" || !cells.length) return false;
      continue;
    }
    const hn = scanNumber(h, "dot");
    const hv = hn !== null || dateParts(h, "md") !== null;
    if (!hv) {
      if (kind !== "text") strong = true;
      continue;
    }
    if (kind === "text") continue;
    if (kind === "number" && hn && !hn.ambiguous) {
      const below = cells.map((c) => scanNumber(c, "dot")).filter((x) => x && !x.ambiguous);
      if (below.filter((x) => x.unit === hn.unit && x.cur === hn.cur).length < below.length / 2) {
        strong = true;
        continue;
      }
      if (isYear(hn) && !below.some(isYear)) {
        strong = true;
        continue;
      }
    }
    return false;
  }
  if (strong) return true;
  const allText = [first, ...body].every((r) => r.every((c) => !plain(c) || !isValue(c)));
  return allText && new Set(first.map(norm)).size === first.length && rows.length >= 3;
}

const union = (boxes) => {
  const bs = boxes.filter(Boolean);
  if (!bs.length) return null;
  const x0 = Math.min(...bs.map((b) => b[0]));
  const y0 = Math.min(...bs.map((b) => b[1]));
  return [x0, y0, Math.max(...bs.map((b) => b[0] + b[2])) - x0, Math.max(...bs.map((b) => b[1] + b[3])) - y0];
};

/** 出现最多的格子数（两格以上的行里；一样多取大的）。 */
function modalWidth(lengths) {
  const counts = new Map();
  for (const n of lengths) if (n >= 2) counts.set(n, (counts.get(n) ?? 0) + 1);
  if (!counts.size) return Math.max(1, ...lengths);
  return [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
}

/** 表有几列：至少两行有的最多格子数（后面几列空着的行格子少，不能按它们算）；没有就按出现最多的。 */
function fullWidth(lengths) {
  const counts = new Map();
  for (const n of lengths) if (n >= 2) counts.set(n, (counts.get(n) ?? 0) + 1);
  const repeated = [...counts].filter(([, c]) => c >= 2).map(([n]) => n);
  return repeated.length ? Math.max(...repeated) : modalWidth(lengths);
}

/**
 * 一行的格子 → 数据行、分组标题、放不准的行。
 * @param cells - `[{ text, box }]`（box 是窗口里的点，可能没有）
 * @param ranges - 表头各格的左右范围（窗口里的点），没有就只按格子数
 */
function placeRow(cells, width, ranges) {
  const filled = cells.filter((c) => c.text);
  // 只有一格有字、是字不是数（「华东」这种分组标题）：不算数据行。只有一个数的（小计）还是数据行。
  if (filled.length === 1 && width > 1 && (cells.length !== width || !isValue(filled[0].text))) return { kind: "group", cells: [filled[0].text] };
  if (cells.length === width) return { kind: "data", cells: cells.map((c) => c.text) };
  if (ranges && filled.every((c) => c.box)) {
    const out = Array(width).fill("");
    for (const c of filled) {
      const over = ranges.map(([a, b]) => Math.max(0, Math.min(b, c.box[0] + c.box[2]) - Math.max(a, c.box[0])));
      const k = over.indexOf(Math.max(...over));
      const wide = over.filter((o, j) => o > 0.5 * (ranges[j][1] - ranges[j][0])).length >= 2;
      if (wide || !(over[k] > 0) || out[k]) return { kind: "loose", cells: cells.map((x) => x.text) };
      out[k] = c.text;
    }
    return { kind: "data", cells: out };
  }
  return { kind: "loose", cells: cells.map((c) => c.text) };
}

/** 表头各格的左右范围：都有位置、从左到右不重叠才用。 */
function rangesOf(boxes) {
  if (!boxes?.length || boxes.some((b) => !b)) return null;
  const r = boxes.map((b) => [b[0], b[0] + b[2]]);
  return r.every((x, i) => i === 0 || x[0] >= r[i - 1][1] - 2) ? r : null;
}

/**
 * 补齐成表：数据行每行一样多格，表头没有的写「列 n」。
 * @returns `{ header, rows: [{ cells, kind }], source, notes, box, outside }`
 */
export function makeTable({ header = null, width = null, rows, source, notes = [], box = null, outside = 0 }) {
  const w = width ?? Math.max(header?.length ?? 0, ...rows.filter((r) => r.kind === "data").map((r) => r.cells.length), 1);
  const fit = (r) => {
    const out = r.slice(0, w).map(plain);
    if (r.length > w) out[w - 1] = [out[w - 1], ...r.slice(w).map(plain)].filter(Boolean).join(" ");
    while (out.length < w) out.push("");
    return out;
  };
  const head = fit(header ?? []).map((h, i) => h || `列${i + 1}`);
  // 没有表头（列名都是补的「列 n」）：第 1 行可能其实是表头，算数时提一句。
  const headless = !header || header.every((h) => !plain(h));
  return { header: head, rows: rows.map((r) => (r.kind === "data" ? { ...r, cells: fit(r.cells) } : { ...r, cells: r.cells.map(plain) })), source, notes, box, outside, headless };
}

/** 没有现成表头的一串行：第一行像表头就当表头，写一句怎么认的。 */
function guessHeader(rows, width) {
  const full = rows.filter((r) => r.kind === "data").map((r) => r.cells);
  if (rows[0]?.kind === "data" && headerLike(full)) return { header: rows[0].cells, rows: rows.slice(1), note: "第 1 行当作表头", first: rows[0] };
  return { header: Array(width).fill(""), rows, note: "没认出表头，第 1 行按数据算" };
}

// ───────────────────────── 1. 控件树里的表格 ─────────────────────────

const roleOf = (r) => String(r?.role ?? "").replace(/^AX/, "");
const TABLE_ROLE = /^(Table|Outline|Grid|DataGrid|TreeGrid)$/;
const LIST_ROLE = /^List$/;
const ROW_ROLE = /^(Row|OutlineRow|DataItem)$/;
const CELL_ROLE = /^(Cell|GridCell|ColumnHeader|RowHeader|HeaderItem)$/;
const HEAD_CELL = /^(ColumnHeader|HeaderItem)$/;
const COLUMN_ROLE = /^Column$/;

/** 一个控件自己的字：有值用值（格子里的输入框、文字），没有用名字。 */
function ownText(r) {
  const v = typeof r?.value === "string" ? plain(r.value) : "";
  return v || plain(r?.name) || plain(r?.description);
}

function childrenOf(rows) {
  const kids = rows.map(() => []);
  rows.forEach((r, i) => {
    if (r.parent >= 0 && kids[r.parent]) kids[r.parent].push(i);
  });
  return kids;
}

/** 控件在窗口里的位置 `[x, y, w, h]`（窗口里的点）；没有回 null。 */
function boxOf(r, win) {
  const b = r?.bounds;
  if (!win || !Array.isArray(b) || !(b[2] > 0) || !(b[3] > 0)) return null;
  return [b[0] - win.x, b[1] - win.y, b[2], b[3]];
}

/** 一个节点下面看得到的字：叶子的字按顺序连起来；下面一个字都没有才用它自己的。 */
function textUnder(i, rows, kids) {
  const out = [];
  const walk = (j) => {
    const before = out.length;
    for (const c of kids[j]) walk(c);
    if (out.length === before) {
      const t = ownText(rows[j]);
      if (t && out[out.length - 1] !== t) out.push(t);
    }
  };
  walk(i);
  return out.join(" ");
}

/** 一个节点下面每段字（叶子）各算一格。 */
function leavesUnder(i, rows, kids) {
  const out = [];
  const walk = (j) => {
    const before = out.length;
    for (const c of kids[j]) walk(c);
    if (out.length === before) {
      const t = ownText(rows[j]);
      if (t) out.push(t);
    }
  };
  walk(i);
  return out;
}

/** 窗口里的一块（[x, y, w, h]，窗口里的点）里有没有这个控件（中心在里面）；没位置的算在里面。 */
function inRect(r, rect, win) {
  if (!rect || !win) return true;
  const b = boxOf(r, win);
  if (!b) return true;
  const cx = b[0] + b[2] / 2;
  const cy = b[1] + b[3] / 2;
  return cx >= rect[0] && cx <= rect[0] + rect[2] && cy >= rect[1] && cy <= rect[1] + rect[3];
}

function overlapsRect(r, rect, win) {
  if (!rect || !win) return true;
  const b = boxOf(r, win);
  if (!b) return true;
  return b[0] < rect[0] + rect[2] && b[0] + b[2] > rect[0] && b[1] < rect[1] + rect[3] && b[1] + b[3] > rect[1];
}

/**
 * 一行的格子 `[{ text, box }]`：有格子角色的按格子（空格子也留着）；没有就按下面有字的子节点；网页里行和格子中间多包的一层跳过。
 */
function cellsOfRow(ri, rows, kids, win) {
  let ch = kids[ri];
  while (ch.length === 1 && !CELL_ROLE.test(roleOf(rows[ch[0]])) && kids[ch[0]].length > 1) ch = kids[ch[0]];
  const cells = ch.filter((j) => CELL_ROLE.test(roleOf(rows[j])));
  if (cells.length) return { cells: cells.map((j) => ({ text: textUnder(j, rows, kids), box: boxOf(rows[j], win) })), head: cells.every((j) => HEAD_CELL.test(roleOf(rows[j]))) };
  const texts = ch.map((j) => ({ text: textUnder(j, rows, kids), box: boxOf(rows[j], win) })).filter((c) => c.text);
  if (texts.length) return { cells: texts, head: false };
  const own = ownText(rows[ri]);
  return { cells: own ? [{ text: own, box: boxOf(rows[ri], win) }] : [], head: false };
}

/** 控件树里的一个表格（表格、大纲、网格）：行、格子、表头。 */
function treeTable(ti, rows, kids, { rect, win }) {
  const nearestTable = (j) => {
    for (let p = rows[j].parent; p >= 0; p = rows[p].parent) if (TABLE_ROLE.test(roleOf(rows[p]))) return p;
    return -1;
  };
  const underRow = (j) => {
    for (let p = rows[j].parent; p >= 0 && p !== ti; p = rows[p].parent) if (ROW_ROLE.test(roleOf(rows[p]))) return true;
    return false;
  };
  const inside = [];
  const stack = [...kids[ti]];
  while (stack.length) {
    const j = stack.pop();
    inside.push(j);
    stack.push(...kids[j]);
  }
  inside.sort((a, b) => a - b);
  const rowIdx = inside.filter((j) => ROW_ROLE.test(roleOf(rows[j])) && nearestTable(j) === ti && !underRow(j));
  if (!rowIdx.length) return null;
  let headCells = null;
  const body = [];
  for (const j of rowIdx) {
    if (!inRect(rows[j], rect, win)) continue;
    const { cells, head } = cellsOfRow(j, rows, kids, win);
    if (!cells.some((c) => c.text)) continue;
    if (head && !headCells && !body.length) {
      headCells = cells;
      continue;
    }
    const b = boxOf(rows[j], win);
    body.push({ cells, box: b, out: Boolean(b && win && (b[1] + b[3] / 2 < 0 || b[1] + b[3] / 2 > win.height)) });
  }
  if (!body.length) return null;
  const notes = [];
  const dataWidth = fullWidth(body.map((r) => r.cells.length));
  // 表头：表头行，或表格下面的列（名字），或行外面的表头格（排序按钮）。和数据的列数对不上就不用它的列名。
  let header = null;
  let ranges = null;
  let width = dataWidth;
  const cols = kids[ti].filter((j) => COLUMN_ROLE.test(roleOf(rows[j])));
  const heads = inside.filter((j) => !kids[j].length && !(() => {
    for (let p = j; p >= 0 && p !== ti; p = rows[p].parent) if (ROW_ROLE.test(roleOf(rows[p])) || COLUMN_ROLE.test(roleOf(rows[p]))) return true;
    return false;
  })() && ownText(rows[j]));
  const given = headCells ? { names: headCells.map((c) => c.text), boxes: headCells.map((c) => c.box) }
    : cols.some((j) => ownText(rows[j])) ? { names: cols.map((j) => ownText(rows[j])), boxes: cols.map((j) => boxOf(rows[j], win)) }
      : heads.length === dataWidth ? { names: heads.map((j) => ownText(rows[j])), boxes: heads.map((j) => boxOf(rows[j], win)) } : null;
  if (given) {
    // 有位置的表头：比数据行多的列（空着的列、合并的格子）按位置放；没位置又对不上就不用它的列名。
    ranges = rangesOf(given.boxes);
    if (given.names.length === dataWidth || ranges) {
      header = given.names;
      width = given.names.length;
    } else notes.push(`表头有 ${given.names.length} 列，数据是 ${dataWidth} 列，对不上，没用表头的列名`);
  }
  let lines = body;
  if (!header && !notes.length) {
    const first = body[0];
    const guess = guessHeader(body.map((r) => ({ kind: r.cells.length === width ? "data" : "other", cells: r.cells.map((c) => c.text) })), width);
    if (guess.first) {
      header = guess.header;
      ranges = rangesOf(first.cells.map((c) => c.box));
      lines = body.slice(1);
    }
    notes.push(guess.note);
  }
  const placed = lines.map((r) => ({ ...placeRow(r.cells, width, ranges), out: r.out }));
  return makeTable({ header, width, rows: placed, source: "tree", notes, box: boxOf(rows[ti], win) ?? union(body.map((r) => r.box)), outside: placed.filter((r) => r.out && r.kind === "data").length });
}

/** 列表：每项几段字，段数对得上的（六成以上的项一样多段、至少两段）当成一行行；段数不一样的放不准。 */
function listTable(li, rows, kids, { rect, win }) {
  const items = kids[li].filter((j) => inRect(rows[j], rect, win)).map((j) => ({ cells: leavesUnder(j, rows, kids), box: boxOf(rows[j], win) })).filter((r) => r.cells.length);
  if (items.length < 2) return null;
  const n = modalWidth(items.map((r) => r.cells.length));
  const hits = items.filter((r) => r.cells.length === n).length;
  if (n < 2 || hits < items.length * 0.6) return null;
  const placed = items.map((r) => ({ kind: r.cells.length === n ? "data" : "loose", cells: r.cells, out: Boolean(r.box && win && (r.box[1] + r.box[3] / 2 < 0 || r.box[1] + r.box[3] / 2 > win.height)) }));
  return makeTable({ width: n, rows: placed, source: "tree", notes: ["列表没有表头，列按每项里字的先后排"], box: boxOf(rows[li], win) ?? union(items.map((r) => r.box)), outside: placed.filter((r) => r.out && r.kind === "data").length });
}

/** 控件里成段的文字按制表符、竖线、逗号分开的表。 */
function textTables(rows, { rect, win }) {
  const out = [];
  for (const r of rows) {
    const t = typeof r.value === "string" && r.value.includes("\n") ? r.value : "";
    if (!t || !overlapsRect(r, rect, win)) continue;
    const tb = delimitedTable(t);
    if (tb) out.push({ ...tb, box: boxOf(r, win) });
  }
  return out;
}

function splitCsv(line) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quoted) {
      if (c === "\"" && line[i + 1] === "\"") {
        cur += "\"";
        i += 1;
      } else if (c === "\"") quoted = false;
      else cur += c;
    } else if (c === "\"" && !cur.trim()) quoted = true;
    else if (c === ",") {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

/**
 * 一段文字 → 表格：按制表符、竖线（markdown 表格的分隔行跳过）、逗号（每行一样多段才算，带引号的照 CSV）分。
 * 至少两行、每行至少两段；段数和多数行不一样的行放不准。认不出回 null。
 */
export function delimitedTable(text) {
  // 行首行尾的制表符是空格子，不去掉。
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/^ +| +$/g, "")).filter((l) => l.trim());
  if (lines.length < 2) return null;
  for (const sep of ["\t", "|", ","]) {
    const split = [];
    for (const l of lines) {
      if (sep === "|" && /^\|?[\s:|-]+\|?$/.test(l) && l.includes("-")) continue;
      if (!l.includes(sep)) continue;
      const cells = sep === "," ? splitCsv(l) : l.split(sep).map((c) => c.trim());
      if (sep === "|") {
        if (cells[0] === "") cells.shift();
        if (cells[cells.length - 1] === "") cells.pop();
      }
      if (cells.length >= 2) split.push(cells);
    }
    if (split.length < 2) continue;
    const n = modalWidth(split.map((r) => r.length));
    const same = split.filter((r) => r.length === n).length;
    if (sep === "," ? same !== split.length || split.length < lines.length * 0.8 : same < split.length * 0.6) continue;
    const rows = split.map((r) => placeRow(r.map((text) => ({ text, box: null })), n, null));
    const g = guessHeader(rows, n);
    return makeTable({ header: g.header, width: n, rows: g.rows, source: "text", notes: [g.note] });
  }
  return null;
}

/**
 * 控件树里的表格（1、2 两种来源）：在给定的一块里挑数据格最多的那个。没有回 null。
 * @param o.rect - 窗口里的一块 `[x, y, w, h]`（窗口里的点），不给是整个窗口
 * @param o.win - 窗口在屏幕上的位置 `{ x, y, width, height }`（控件位置按它换成窗口里的点）
 * @param o.truncated - 树没读全（太大被截断）
 */
export function structuredTable(rows, { rect = null, win = null, truncated = false } = {}) {
  const list = rows ?? [];
  const kids = childrenOf(list);
  const found = [];
  list.forEach((r, i) => {
    if (!overlapsRect(r, rect, win)) return;
    const t = TABLE_ROLE.test(roleOf(r)) ? treeTable(i, list, kids, { rect, win }) : LIST_ROLE.test(roleOf(r)) ? listTable(i, list, kids, { rect, win }) : null;
    if (t) found.push(t);
  });
  if (!found.length) found.push(...textTables(list, { rect, win }));
  if (!found.length) return null;
  found.sort((a, b) => tableSize(b) - tableSize(a));
  const best = found[0];
  const others = found.filter((t) => t !== best && t.rows.length >= 2).length;
  if (others) best.notes = [...best.notes, `窗口里还有 ${others} 个表格，读的是最大的那个；要别的用 area 指定那一块`];
  if (truncated) best.notes = [...best.notes, "窗口太大，界面只读到一部分，表格可能不全"];
  return best;
}

/** 表的大小：数据行 × 列数。 */
export function tableSize(t) {
  return t ? t.rows.filter((r) => r.kind === "data").length * t.header.length : 0;
}

/** 两个框明显重叠：重叠的部分占小的那个一半以上。哪个没有位置都算不重叠。 */
function overlapMuch(a, b) {
  if (!a || !b) return false;
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 && w * h >= 0.5 * Math.min(a[2] * a[3], b[2] * b[3]);
}

/**
 * 控件树里的表和按位置排出的表挑一个：树里没有表、或者只有一列而位置表有两列以上，就用位置表；
 * 位置表更大、两个框又明显重叠（读的是同一张表）才换成位置表；
 * 不重叠就留着树里的表。回 `{ table, other }`，other 是没挑的那个（没有是 null），结果里说一句。
 */
export function pickTable(tree, aligned) {
  if (!aligned) return { table: tree, other: null };
  if (!tree) return { table: aligned, other: null };
  // 树里的「表」只有一列、位置表有好几列：树里那个算不上表。
  if (tree.header.length < 2 && aligned.header.length >= 2) return { table: aligned, other: overlapMuch(tree.box, aligned.box) ? null : tree };
  if (tableSize(aligned) > tableSize(tree) && overlapMuch(tree.box, aligned.box)) return { table: aligned, other: tree };
  return { table: tree, other: aligned };
}

// ───────────────────────── 3. 按位置对齐 ─────────────────────────

/**
 * 控件树里带位置的叶子（有字的）→ `[{ text, box }]`，box 是窗口里的点 `[x, y, w, h]`。和画面上读到的字放在一起对齐。
 */
export function treeItems(rows, win) {
  if (!win) return [];
  const list = rows ?? [];
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const r = list[i];
    if (list[i + 1] && list[i + 1].depth > r.depth) continue;
    const box = boxOf(r, win);
    const t = ownText(r);
    if (!box || !t) continue;
    const cx = box[0] + box[2] / 2;
    const cy = box[1] + box[3] / 2;
    if (cx < 0 || cy < 0 || cx > win.width || cy > win.height) continue;
    out.push({ text: t, box });
  }
  return out;
}

const median = (a) => {
  const s = a.filter(Number.isFinite).sort((x, y) => x - y);
  return s.length ? s[s.length >> 1] : 0;
};

/**
 * 带位置的字（`[{ text, box }]`，窗口里的点）→ 表格：中心的 y 差不到半个字高（至少 6 点）的归一行；
 * 连着的多段行（中间最多夹一行单段的，算分组标题）是表格；最常见段数的那些行定各列的左右范围，每段放进重叠最多的那一列，
 * 同一列的几段连起来；横跨几列的那行放不准。至少两行多段才算。认不出回 null。
 */
export function alignedTable(items, { rect = null } = {}) {
  let its = (items ?? [])
    .filter((it) => Array.isArray(it?.box) && it.box[2] > 0 && it.box[3] > 0 && plain(it.text))
    .map((it) => ({ text: plain(it.text), x0: it.box[0], x1: it.box[0] + it.box[2], y0: it.box[1], y1: it.box[1] + it.box[3], cy: it.box[1] + it.box[3] / 2, h: it.box[3] }));
  if (rect) its = its.filter((it) => {
    const cx = (it.x0 + it.x1) / 2;
    return cx >= rect[0] && cx <= rect[0] + rect[2] && it.cy >= rect[1] && it.cy <= rect[1] + rect[3];
  });
  if (its.length < 4) return null;
  its.sort((a, b) => a.cy - b.cy || a.x0 - b.x0);
  const lines = [];
  let cur = null;
  for (const it of its) {
    if (!cur || it.cy - cur.cy > Math.max(6, Math.min(cur.h, it.h) / 2)) {
      cur = { cy: it.cy, h: it.h, items: [] };
      lines.push(cur);
    }
    cur.items.push(it);
  }
  // 一行里挨得很近的几段（不到三分之一个字高）是同一格。
  for (const l of lines) {
    l.items.sort((a, b) => a.x0 - b.x0);
    const merged = [];
    for (const it of l.items) {
      const last = merged[merged.length - 1];
      if (last && it.x0 - last.x1 < Math.min(last.h, it.h) / 3) {
        last.text = `${last.text} ${it.text}`;
        last.x1 = Math.max(last.x1, it.x1);
        last.joined = true;
      } else merged.push({ ...it });
    }
    l.items = merged;
  }
  // 连着的多段行成一块；行距突然变大（隔了一大段）就断开。
  const pitch = median(lines.slice(1).map((l, i) => l.cy - lines[i].cy)) || 20;
  const blocks = [];
  let block = null;
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    const multi = l.items.length >= 2;
    const prev = block?.lines[block.lines.length - 1];
    const far = prev && l.cy - prev.cy > Math.max(3 * pitch, 3 * l.h);
    if (block && !far && (multi || (lines[i + 1]?.items.length >= 2 && prev.items.length >= 2))) block.lines.push(l);
    else if (multi) {
      block = { lines: [l] };
      blocks.push(block);
    } else block = null;
  }
  const scored = blocks.map((b) => ({ b, multi: b.lines.filter((l) => l.items.length >= 2).length, n: b.lines.reduce((s, l) => s + l.items.length, 0) }))
    .filter((x) => x.multi >= 2)
    .sort((a, b) => b.multi - a.multi || b.n - a.n);
  if (!scored.length) return null;
  const chosen = scored[0].b.lines;
  const n = fullWidth(chosen.map((l) => l.items.length));
  let bands = [];
  for (const l of chosen.filter((x) => x.items.length === n)) {
    l.items.forEach((it, k) => {
      bands[k] = bands[k] ? [Math.min(bands[k][0], it.x0), Math.max(bands[k][1], it.x1)] : [it.x0, it.x1];
    });
  }
  if (bands.some((b, k) => k > 0 && b[0] < bands[k - 1][1] - 2)) {
    const spans = chosen.filter((l) => l.items.length >= 2).flatMap((l) => l.items.map((it) => [it.x0, it.x1])).sort((a, b) => a[0] - b[0]);
    bands = [];
    for (const s of spans) {
      const last = bands[bands.length - 1];
      if (last && s[0] < last[1]) last[1] = Math.max(last[1], s[1]);
      else bands.push([...s]);
    }
  }
  const bandOf = (it) => {
    const over = bands.map((b) => Math.max(0, Math.min(b[1], it.x1) - Math.max(b[0], it.x0)));
    let k = over.indexOf(Math.max(...over));
    if (!(over[k] > 0)) {
      const cx = (it.x0 + it.x1) / 2;
      const dist = bands.map((b) => (cx < b[0] ? b[0] - cx : cx > b[1] ? cx - b[1] : 0));
      k = dist.indexOf(Math.min(...dist));
    }
    return k;
  };
  // 数字列：多段行里落在这一列的字过半是数（日期不算）。
  const isNum = (t) => scanNumber(t, "dot") !== null && dateParts(t, "md") === null;
  const numBand = bands.map((_, k) => {
    const texts = chosen.filter((l) => l.items.length >= 2).flatMap((l) => l.items.filter((it) => bandOf(it) === k).map((it) => it.text));
    return texts.length > 0 && texts.filter(isNum).length * 2 > texts.length;
  });
  const rows = chosen.map((l) => {
    // 只有一段字的是分组标题；只有单独一个数（不是日期）、落在数字列、又不在第一列的（小计、合计）才按位置放进它那一列。
    if (l.items.length === 1 && bands.length > 1) {
      const k = bandOf(l.items[0]);
      if (!(isNum(l.items[0].text) && k > 0 && numBand[k])) return { kind: "group", cells: [l.items[0].text] };
    }
    const cells = bands.map(() => []);
    for (const it of l.items) {
      const over = bands.map((b) => Math.max(0, Math.min(b[1], it.x1) - Math.max(b[0], it.x0)));
      if (over.filter((o, j) => o > 0.5 * (bands[j][1] - bands[j][0])).length >= 2) return { kind: "loose", cells: l.items.map((x) => x.text) };
      cells[bandOf(it)].push(it);
    }
    // 拼起来的格子记下来：两段字中间的空格不当千分位（「200」「150」不是 200150）。
    const joined = cells.map((c, k) => (c.length > 1 || c[0]?.joined ? k : -1)).filter((k) => k >= 0);
    return { kind: "data", cells: cells.map((c) => c.map((x) => x.text).join(" ")), ...(joined.length ? { joined } : {}) };
  });
  const g = guessHeader(rows, bands.length);
  const all = chosen.flatMap((l) => l.items);
  const box = [Math.min(...all.map((i) => i.x0)), Math.min(...all.map((i) => i.y0))];
  box.push(Math.max(...all.map((i) => i.x1)) - box[0], Math.max(...all.map((i) => i.y1)) - box[1]);
  return makeTable({ header: g.header, width: bands.length, rows: g.rows, source: "layout", notes: ["按位置排出来的，列和数字都可能读错：先核对列名、行数和数", g.note], box: box.map(Math.round) });
}

// ───────────────────────── 条件 ─────────────────────────

const OP_NAMES = new Map([
  ["=", "="], ["==", "="], ["eq", "="], ["等于", "="],
  ["!=", "!="], ["<>", "!="], ["≠", "!="], ["ne", "!="], ["不等于", "!="],
  [">", ">"], ["gt", ">"], ["大于", ">"],
  [">=", ">="], ["≥", ">="], ["ge", ">="], ["gte", ">="], ["不小于", ">="],
  ["<", "<"], ["lt", "<"], ["小于", "<"],
  ["<=", "<="], ["≤", "<="], ["le", "<="], ["lte", "<="], ["不大于", "<="],
  ["contains", "contains"], ["包含", "contains"], ["含", "contains"],
  ["notcontains", "notcontains"], ["not contains", "notcontains"], ["!contains", "notcontains"], ["不含", "notcontains"], ["不包含", "notcontains"],
  ["empty", "empty"], ["为空", "empty"], ["空", "empty"],
  ["notempty", "notempty"], ["not empty", "notempty"], ["非空", "notempty"], ["不为空", "notempty"],
]);
const FN_NAMES = new Map([
  ["sum", "sum"], ["合计", "sum"], ["求和", "sum"], ["总和", "sum"],
  ["avg", "avg"], ["average", "avg"], ["mean", "avg"], ["平均", "avg"],
  ["max", "max"], ["最大", "max"],
  ["min", "min"], ["最小", "min"],
  ["count", "count"], ["计数", "count"], ["个数", "count"],
]);
const FN_SAY = { sum: "合计", avg: "平均", max: "最大", min: "最小", count: "计数" };

function opOf(raw) {
  const k = String(raw ?? "=").trim().toLowerCase().replace(/\s+/g, " ");
  const op = OP_NAMES.get(k);
  if (!op) throw new Error(`比较符「${clip(String(raw), 12)}」不认识：用 = != > >= < <= contains notcontains empty notempty`);
  return op;
}

/**
 * op table 的 table 参数（结构化）→ 规整的条件。写错了抛 Error（说明怎么写）。
 * 认：where [{col, op, value}] ｜ query（任一个词出现在这一行）｜ diff {a, b, as} ｜ latest true | 列 | {col, by}
 *   ｜ sort {col, desc} | 列 ｜ calc [{fn, col}]（也认 sum / avg / max / min / count 直接写列）｜ rows 附几行 ｜ area。
 */
export function tableSpec(raw = {}, { query = "" } = {}) {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const spec = { where: [], calc: [], query: String(o.query ?? query ?? "").trim(), sort: null, diff: null, latest: null, rows: null, area: String(o.area ?? "").trim() };
  const whereList = Array.isArray(o.where) ? o.where : o.where && typeof o.where === "object" ? Object.entries(o.where).map(([col, value]) => ({ col, value })) : [];
  for (const w of whereList) {
    const [col, op, value] = Array.isArray(w) ? (w.length === 2 ? [w[0], "=", w[1]] : w) : [w?.col ?? w?.column, w?.op ?? "=", w?.value];
    if (col == null || String(col).trim() === "") throw new Error("where 每条要写 col（列名或列号）");
    const o2 = opOf(op);
    if (!["empty", "notempty"].includes(o2) && (value == null || String(value).trim() === "")) throw new Error(`where「${col}」要写 value`);
    spec.where.push({ col, op: o2, value: value == null ? "" : String(value) });
  }
  const calcList = Array.isArray(o.calc) ? o.calc : o.calc ? [o.calc] : [];
  for (const c of calcList) {
    const fn = FN_NAMES.get(String(c?.fn ?? "").trim().toLowerCase());
    if (!fn) throw new Error(`calc 的 fn 写 sum / avg / max / min / count，不认识「${clip(String(c?.fn ?? ""), 12)}」`);
    if (fn !== "count" && (c?.col == null || String(c.col).trim() === "")) throw new Error(`calc ${fn} 要写 col`);
    spec.calc.push({ fn, col: c?.col ?? null });
  }
  for (const fn of ["sum", "avg", "max", "min", "count"]) {
    const v = o[fn];
    if (v == null || v === false) continue;
    const cols = Array.isArray(v) ? v : [v];
    for (const col of cols) spec.calc.push({ fn, col: fn === "count" && (col === true || col === "") ? null : col });
  }
  if (o.sort != null) {
    const s = o.sort;
    const [col, desc] = Array.isArray(s) ? [s[0], /desc|降/i.test(String(s[1] ?? ""))] : typeof s === "object" ? [s.col ?? s.column, s.desc === true || /desc|降/i.test(String(s.order ?? s.dir ?? ""))] : [s, false];
    if (col == null || String(col).trim() === "") throw new Error("sort 要写 col");
    spec.sort = { col, desc: Boolean(desc) };
  }
  if (o.diff != null) {
    const d = o.diff;
    const [a, b, as] = Array.isArray(d) ? d : [d?.a, d?.b, d?.as ?? d?.name];
    if (a == null || b == null) throw new Error("diff 写 {a: 列, b: 列}，算 a − b");
    spec.diff = { a, b, as: as == null || String(as).trim() === "" ? null : String(as).trim() };
  }
  if (o.latest != null && o.latest !== false) {
    const l = o.latest;
    spec.latest = l === true ? { col: null, by: null } : typeof l === "object" ? { col: l.col ?? l.column ?? null, by: l.by ?? null } : { col: l, by: null };
  }
  if (o.rows != null) {
    const n = Number(o.rows);
    if (!Number.isFinite(n) || n < 0) throw new Error("rows 写要附几行（0～50）");
    spec.rows = Math.min(TABLE_SHOW_MAX, Math.floor(n));
  }
  return spec;
}

const CLAUSE = new Map([
  ["where", "where"], ["筛选", "where"], ["筛", "where"],
  ["sort", "sort"], ["排序", "sort"],
  ["diff", "diff"], ["相减", "diff"],
  ["latest", "latest"], ["最新", "latest"],
  ["rows", "rows"],
  ["find", "query"], ["query", "query"], ["查找", "query"],
  ["area", "area"], ["区域", "area"],
  ...[...FN_NAMES].map(([k, v]) => [k, `fn:${v}`]),
]);
const SYM_OPS = [">=", "<=", "!=", "<>", "==", "≥", "≤", "≠", "=", ">", "<"];
const WORD_OPS = ["not contains", "notcontains", "!contains", "不包含", "contains", "不含", "包含"];
const TAIL_OPS = ["not empty", "notempty", "不为空", "非空", "is empty", "empty", "为空"];
const QUOTES = { "\"": "\"", "“": "”", "「": "」", "'": "'" };

/**
 * text[i] 是开引号就回配对的闭引号的位置，不是回 -1。没有闭合的引号按普通字符。
 * ' 只在值的开头（前面是开头、空白或比较符）才算开引号，闭合的 ' 后面要是结尾、空白或分号（O'Brien 里的不算）。
 */
function quoteEnd(text, i) {
  const close = QUOTES[text[i]];
  if (!close) return -1;
  if (close === "'" && i > 0 && !/[\s=<>!≥≤≠]/.test(text[i - 1])) return -1;
  for (let j = i + 1; j < text.length; j += 1) {
    if (text[j] !== close) continue;
    if (close !== "'" || j + 1 === text.length || /[\s;；]/.test(text[j + 1])) return j;
  }
  return -1;
}

/** 按分号分几条；引号里的分号不拆。 */
function splitClauses(text) {
  const out = [];
  let cur = "";
  const t = String(text ?? "");
  for (let i = 0; i < t.length; i += 1) {
    const ch = t[i];
    const end = quoteEnd(t, i);
    if (end >= 0) {
      cur += t.slice(i, end + 1);
      i = end;
    } else if (ch === ";" || ch === "；") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

const unquote = (s) => {
  const t = String(s ?? "").trim();
  const m = /^(["“「'])([\s\S]*)(["”」'])$/.exec(t);
  return m && QUOTES[m[1]] === m[3] ? m[2] : t;
};

/** 一条比较「金额 >= 100」「状态 包含 "已付;待付"」「备注 为空」→ `{col, op, value}`；认不出回 null。比较符只在引号前面找。 */
function condOf(text) {
  const t = text.trim();
  const lowered = t.toLowerCase();
  for (const w of TAIL_OPS) {
    if (lowered.endsWith(` ${w}`)) return { col: unquote(t.slice(0, -w.length - 1)), op: opOf(w.replace(/^is /, "")), value: "" };
  }
  let q = -1;
  for (let i = 0; i < t.length && q < 0; i += 1) if (quoteEnd(t, i) >= 0) q = i;
  const head = (q < 0 ? t : t.slice(0, q)).toLowerCase();
  for (const w of WORD_OPS) {
    const at = head.indexOf(` ${w} `) >= 0 ? head.indexOf(` ${w} `) : head.endsWith(` ${w}`) && q >= 0 ? head.length - w.length - 1 : -1;
    if (at > 0) return { col: unquote(t.slice(0, at)), op: opOf(w), value: unquote(t.slice(at + w.length + 2)) };
  }
  let best = null;
  for (const s of SYM_OPS) {
    const at = head.indexOf(s);
    if (at > 0 && (!best || at < best.at || (at === best.at && s.length > best.s.length))) best = { at, s };
  }
  if (!best) return null;
  return { col: unquote(t.slice(0, best.at)), op: opOf(best.s), value: unquote(t.slice(best.at + best.s.length)) };
}

/**
 * table 指令后面那一串（act、快模型用）→ 同 tableSpec 的条件。几条用分号隔开（引号里的分号不拆），例：
 *   `table 状态 = 已付款; 金额 > 100; sum 金额; sort 日期 desc`
 *   `table area 0,120,800,400; latest 日期 by 客户`  ｜ `table diff 收入 - 支出 as 结余; sum 结余`
 * 列号写 #2。写错了抛 Error。
 */
export function parseTableLine(rest) {
  const raw = { where: [], calc: [] };
  for (const part of splitClauses(rest)) {
    const [head] = part.split(/\s+/);
    let kind = CLAUSE.get(head.toLowerCase());
    let body = kind ? part.slice(head.length).trim() : part;
    // 列名正好是关键字（一列叫「合计」）：后面紧跟比较符的是条件。
    if (kind && kind !== "where" && /^(?:>=|<=|!=|<>|==|=|>|<|≥|≤|≠)/.test(body)) {
      kind = "where";
      body = part;
    }
    if (!kind || kind === "where") {
      const c = condOf(body);
      if (!c || !c.col) throw new Error(`table「${clip(part, 30)}」认不出：条件写「列 比较符 值」（比如 金额 > 100），几条用分号隔开`);
      raw.where.push(c);
    } else if (kind.startsWith("fn:")) {
      const fn = kind.slice(3);
      if (!body && fn !== "count") throw new Error(`table ${head} 后面写列名`);
      raw.calc.push({ fn, col: body ? unquote(body) : null });
    } else if (kind === "sort") {
      const m = /^(.*?)(?:\s+(desc|asc|降序|升序|倒序|降|升))?$/i.exec(body);
      if (!m[1]) throw new Error("table sort 后面写列名，倒序加 desc");
      raw.sort = { col: unquote(m[1]), desc: /desc|降|倒/i.test(m[2] ?? "") };
    } else if (kind === "diff") {
      const m = /^(.+?)\s+(?:-|−|减)\s+(.+?)(?:\s+(?:as|记作|叫)\s+(.+))?$/i.exec(body);
      if (!m) throw new Error("table diff 写「diff 列A - 列B」（减号两边空格），可加 as 新列名");
      raw.diff = { a: unquote(m[1]), b: unquote(m[2]), as: m[3] ? unquote(m[3]) : null };
    } else if (kind === "latest") {
      const m = /^(.*?)(?:\s+by\s+(.+))?$/i.exec(body);
      raw.latest = { col: m[1] ? unquote(m[1]) : null, by: m[2] ? unquote(m[2]) : null };
    } else if (kind === "rows") {
      if (!/^\d+$/.test(body)) throw new Error("table rows 后面写要附几行（数字）");
      raw.rows = Number(body);
    } else if (kind === "query") raw.query = unquote(body);
    else if (kind === "area") raw.area = body;
  }
  return tableSpec(raw);
}

// ───────────────────────── 计算 ─────────────────────────

/** 列名或列号（1 起，或 #2）→ 下标。找不到、有歧义抛 Error（列出有哪些列）。 */
export function columnIndex(header, ref) {
  const list = () => header.map((h, i) => `${i + 1} ${clip(h, HEAD_MAX)}`).join("、");
  if (typeof ref === "number") {
    if (Number.isInteger(ref) && ref >= 1 && ref <= header.length) return ref - 1;
    throw new Error(`没有第 ${ref} 列；列有：${list()}`);
  }
  const s = String(ref ?? "").trim();
  const n = /^#?(\d+)$/.exec(s);
  const exact = header.findIndex((h) => norm(h) === norm(s) && norm(s) !== "");
  if (n && (s.startsWith("#") || exact < 0)) {
    const k = Number(n[1]);
    if (k >= 1 && k <= header.length) return k - 1;
    throw new Error(`没有第 ${k} 列；列有：${list()}`);
  }
  if (exact >= 0) return exact;
  const want = norm(s);
  const part = want ? header.map((h, i) => [norm(h), i]).filter(([h]) => h && (h.includes(want) || want.includes(h))) : [];
  if (part.length === 1) return part[0][1];
  if (part.length > 1) throw new Error(`「${clip(s, 20)}」对得上好几列（${part.map(([, i]) => `${i + 1} ${clip(header[i], HEAD_MAX)}`).join("、")}），写列号 #n`);
  throw new Error(`没有「${clip(s, 20)}」这一列；列有：${list()}`);
}

const lower = (s) => plain(s).normalize("NFKC").toLowerCase();

const DAY = 86400000;

/**
 * 不带年的日期（格子和条件值）补哪一年，不看别的格子带不带年：
 *   "this"（主答案）：今年；
 *   "near"（只写提示）：今年、去年、明年里离今天最近的那年。
 * @returns 年份
 */
function yearFor(p, now, years) {
  const n = new Date(now);
  const Y = n.getFullYear();
  if (years !== "near") return Y;
  const today = Date.UTC(Y, n.getMonth(), n.getDate());
  const gap = (y) => Math.abs(Date.UTC(y, p.mo - 1, p.d) - today);
  return [Y - 1, Y + 1].reduce((best, y) => (gap(y) < gap(best) ? y : best), Y);
}

/**
 * 一列怎么读：写法习惯（habitOf）、按什么比（kind）。每个不同的字只读一次（缓存），小数位、编号列、补年用到才算。
 * number / parts / ambiguous / key 都按行取（r.cells[k]），读不准的记 ambiguous：
 * 两种读法都通的（1.234 / 1,234 整列两种写法都有）、按位置拼进一格的两段字被读成空格千分位的（「200」「150」）。
 * @param years - 不带年的日期怎么补（yearFor）
 */
function columnOf(rows, k, now, years = "this") {
  const first = new Map();
  let dot = 0;
  let comma = 0;
  let md = 0;
  let dm = 0;
  let nums = 0;
  let dates = 0;
  let filled = 0;
  for (const r of rows) {
    const t = r.cells[k];
    if (!t) continue;
    filled += 1;
    let e = first.get(t);
    if (!e) {
      e = { n: scanNumber(t, "dot"), d: dateParts(t, "md") };
      first.set(t, e);
    }
    if (e.n) {
      nums += 1;
      if (e.n.style === "dot") dot += 1;
      else if (e.n.style === "comma") comma += 1;
    }
    if (e.d) {
      dates += 1;
      if (e.d.style === "md") md += 1;
      else if (e.d.style === "dm") dm += 1;
    }
  }
  const habit = { num: dot && comma ? "unsure" : comma ? "comma" : "dot", date: md && dm ? "unsure" : dm ? "dm" : "md" };
  const kind = !filled ? "text" : dates >= filled / 2 && dates >= nums ? "date" : nums >= filled / 2 ? "number" : "text";
  const numCache = new Map();
  const dateCache = new Map();
  const scan = (t) => {
    if (habit.num === "dot" && first.has(t)) return first.get(t).n;
    if (!numCache.has(t)) numCache.set(t, scanNumber(t, habit.num));
    return numCache.get(t);
  };
  const rawDate = (t) => {
    if (habit.date === "md" && first.has(t)) return first.get(t).d;
    if (!dateCache.has(t)) dateCache.set(t, dateParts(t, habit.date));
    return dateCache.get(t);
  };
  const split = (r, t) => Boolean(r.joined?.includes(k) && /\d\s+\d/.test(t));
  const number = (r) => {
    const t = r.cells[k];
    if (!t) return null;
    const n = scan(t);
    return n && !n.ambiguous && !split(r, t) ? n : null;
  };
  const ambiguous = (r) => {
    const t = r.cells[k];
    if (!t) return false;
    const n = scan(t);
    return n?.ambiguous === true || (Boolean(n) && split(r, t)) || rawDate(t)?.ambiguous === true;
  };
  const datePart = (r) => {
    const t = r.cells[k];
    const p = t ? rawDate(t) : null;
    return p && !p.ambiguous ? p : null;
  };
  let decimals = null;
  let serial = null;
  const open = (p) => p && p.y == null && p.mo != null;
  const fillYear = (p) => (open(p) ? { ...p, y: yearFor(p, now, years) } : p);
  // 用到过的不带年的日期：格子（用到一格就整列算一次）和条件值。
  let usedCells = false;
  const values = [];
  let hint = null;
  const col = {
    habit,
    kind,
    number,
    ambiguous,
    /**
     * 要不要写「按离今天最近的年份算」的提示（tableAnswer 换一种补法再算一遍）：
     * 用到的不带年的日期里有按今年补会晚于今天一天以上的，而且按离今天最近补完，最早和最晚相差不超过 183 天
     * （年底、年初跨年的一小段；一整年的账单、今年不写年往年写年的列表都不提示）。
     */
    get yearUse() {
      if (hint !== null || (!usedCells && !values.length)) return hint ?? false;
      const n = new Date(now);
      const Y = n.getFullYear();
      const today = Date.UTC(Y, n.getMonth(), n.getDate());
      const all = [...(usedCells ? rows.map(datePart).filter(open) : []), ...values];
      const late = all.some((p) => Date.UTC(Y, p.mo - 1, p.d) > today + DAY);
      let lo = Infinity;
      let hi = -Infinity;
      for (const p of late ? all : []) {
        const t = Date.UTC(yearFor(p, now, "near"), p.mo - 1, p.d);
        lo = Math.min(lo, t);
        hi = Math.max(hi, t);
      }
      hint = late && hi - lo <= 183 * DAY;
      return hint;
    },
    /** 日期的几部分，不带年的补上年。 */
    parts(r) {
      const p = datePart(r);
      if (open(p)) usedCells = true;
      return fillYear(p);
    },
    /** 条件值不带年：和格子一样补。 */
    valueParts(p) {
      // 筛选时每行都会补一次同一个条件值：只记一次。
      if (open(p) && !values.some((v) => v.mo === p.mo && v.d === p.d)) {
        values.push(p);
        hint = null;
      }
      return fillYear(p);
    },
    key(r) {
      if (kind === "date") return dateMs(col.parts(r), now);
      if (kind === "number") return number(r)?.value ?? null;
      return plain(r.cells[k]) || null;
    },
    get decimals() {
      decimals ??= Math.max(0, ...rows.map((r) => number(r)?.decimals ?? 0));
      return decimals;
    },
    /** 编号列：每行加 1（或减 1）的整数，不带单位。不拿它比合计。 */
    get serial() {
      if (serial === null) {
        const v = rows.map(number).filter(Boolean);
        const step = (d) => v.every((x, i) => i === 0 || x.value - v[i - 1].value === d);
        serial = v.length >= 2 && v.every((x) => Number.isInteger(x.value) && !x.unit && !x.cur) && (step(1) || step(-1));
      }
      return serial;
    },
    /** 这一列第一个有字的行。 */
    firstRow: rows.find((r) => r.cells[k]) ?? null,
  };
  return col;
}

/** 一行这一格满不满足条件：回 true / false，比不了（要比大小、这格不是数也不是日期、读不准）回 null。 */
function test(r, k, op, value, col, now) {
  const cell = r.cells[k];
  if (op === "empty") return !plain(cell);
  if (op === "notempty") return Boolean(plain(cell));
  if (op === "contains") return lower(cell).includes(lower(value));
  if (op === "notcontains") return !lower(cell).includes(lower(value));
  let cmp = null;
  const a = col.number(r);
  const b = readNumber(value, col.habit.num);
  if (a && b) cmp = Math.abs(a.value - b.value) < 1e-9 ? 0 : a.value < b.value ? -1 : 1;
  else {
    const pa = col.parts(r);
    const pb = dateParts(value, col.habit.date);
    // 条件值没写年：整列按同一种补法补；只写了时间：用这一格的那天补。
    if (pa && pb && !pb.ambiguous) {
      const x = dateMs(pa, now);
      const y = dateMs(col.valueParts(pb), now, pa);
      cmp = x === y ? 0 : x < y ? -1 : 1;
    }
  }
  if (cmp === null && col.ambiguous(r)) return null;
  if (op === "=" || op === "!=") {
    const eq = cmp !== null ? cmp === 0 : lower(cell) === lower(value);
    return op === "=" ? eq : !eq;
  }
  if (cmp === null) return null;
  return op === ">" ? cmp > 0 : op === ">=" ? cmp >= 0 : op === "<" ? cmp < 0 : cmp <= 0;
}

/**
 * 一列的数：读得准的、不是数的、读不准的各几格；钱、单位各有几种。
 * mixed：加不到一起的原因（几种钱、几种单位、有的是钱有的带单位、只有这一列第一行带单位），没有是 null。
 */
function numbersOf(rows, col, k, name) {
  const got = [];
  let skipped = 0;
  let unsure = 0;
  for (const r of rows) {
    if (!r.cells[k]) continue;
    const n = col.number(r);
    if (n) got.push({ n, r });
    else if (col.ambiguous(r)) unsure += 1;
    else skipped += 1;
  }
  const curs = [...new Set(got.map((g) => g.n.cur).filter(Boolean))];
  const units = [...new Set(got.map((g) => g.n.unit).filter(Boolean))];
  const withUnit = got.filter((g) => g.n.unit);
  let mixed = null;
  // 不认识的三字母码（15 PCS）可能是币种也可能是单位。
  const odd = curs.some((c) => /^[A-Z]{3}$/.test(c) && !KNOWN_CODES.has(c));
  if (curs.length > 1) mixed = `这一列有 ${curs.join("、")} ${curs.length} 种${odd ? "币种或单位" : "钱"}，没加；先按${odd ? "它" : "币种"}筛（比如 ${name} 包含 ${curs[0]}）`;
  else if (units.length > 1) mixed = `这一列有 ${units.join("、")} ${units.length} 种单位，没算；先筛成一种`;
  else if (got.some((g) => g.n.cur && !g.n.unit) && got.some((g) => g.n.unit && !g.n.cur)) mixed = `这一列有的格子是钱（${curs[0]}）、有的带单位（${units[0]}），没算；先筛成一种`;
  else if (withUnit.length === 1 && got.length > 1 && withUnit[0].r === col.firstRow) mixed = `只有第 ${withUnit[0].r.at} 行带单位（${units[0]}），下面的都不带，没算在一起；它可能是表头，不是的话先筛掉它再算`;
  return { got, skipped, unsure, decimals: Math.max(0, ...got.map((g) => g.n.decimals)), curs, units, mixed };
}

/** 这一行的简称（最大、最小、最新是哪一行）：第几行 + 头两格（跳过算的那一列）。 */
function rowLabel(r, skip) {
  const bits = r.cells.map((c, i) => (i === skip ? "" : plain(c))).filter(Boolean).slice(0, 2).map((c) => clip(c, 16));
  return `第 ${r.at} 行${bits.length ? `：${bits.join("｜")}` : ""}`;
}

/** 一段小计最多加几行（有负数时才用得上；全是正数的，加过了最大的数就停）。 */
const SUB_RUN = 500;

/**
 * 小计把整列切成连续几段：每段从段首（表头、分组标题、上一个小计之后）加到一行，这一行正好等于前面的和（至少 2 个非 0 加数；
 * 前面是分组标题、后面是分组标题、表尾或最后的合计的，1 个也行，但同一列还要有一段 2 个以上、或者有最后一行合计）。
 * 切到表尾，或者最后只剩一行合计（等于明细之和，也就是其余所有数的一半）。切得成回 `{ subs, tail }`，切不成回 null。
 * 几种切法都行时每段取最短的。
 * @param seq - `[{ r, v } | { group: true }]`，按表里的先后（倒排写法传倒过来的）
 */
function cutBySubtotals(seq, near, S, count) {
  const n = seq.length;
  const nz = (e) => !e.group && e.v !== 0;
  const nums = seq.filter(nz);
  const maxAbs = Math.max(0, ...nums.map((e) => Math.abs(e.v)));
  const anyNeg = nums.some((e) => e.v < 0);
  const left = Array(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i -= 1) left[i] = left[i + 1] + (nz(seq[i]) ? 1 : 0);
  // 一段只有一个加数的（一组只有一笔），前面要紧挨着分组标题、后面紧挨着分组标题、表尾或最后一行合计才算；
  // 没有分组标题的表不这样切（3 行一样的数不当成「一笔 + 小计 + 合计」）。
  const openBefore = Array(n).fill(false);
  for (let i = 1; i < n; i += 1) openBefore[i] = seq[i - 1].group ? true : nz(seq[i - 1]) ? false : openBefore[i - 1];
  const closedAfter = Array(n).fill(true);
  for (let i = n - 2; i >= 0; i -= 1) closedAfter[i] = seq[i + 1].group ? true : nz(seq[i + 1]) ? left[i + 1] === 1 : closedAfter[i + 1];
  const cut = (allowOne) => {
    const good = Array(n + 1).fill(false);
    const pick = Array(n + 1).fill(null);
    const size = Array(n + 1).fill(0);
    good[n] = true;
    for (let p = n - 1; p >= 0; p -= 1) {
      if (!nz(seq[p])) {
        good[p] = good[p + 1];
        pick[p] = "skip";
        continue;
      }
      let s = 0;
      let k = 0;
      for (let i = p; i < n && i - p <= SUB_RUN; i += 1) {
        const e = seq[i];
        if (e.group) break;
        if (e.v === 0) continue;
        // 几种切法都行时取最短的：第一个能切通的就是。
        const enough = k >= 2 || (allowOne && k === 1 && openBefore[p] && closedAfter[i]);
        if (enough && near(e.v, s, k) && good[i + 1]) {
          pick[p] = i;
          size[p] = k;
          break;
        }
        s += e.v;
        k += 1;
        if (!anyNeg && s > maxAbs) break;
      }
      if (pick[p] !== null) good[p] = true;
      else if (left[p] === 1 && near(2 * seq[p].v, S - seq[p].v, 2 * (count - 1))) {
        good[p] = true;
        pick[p] = "tail";
      }
    }
    if (!good[0]) return null;
    const subs = [];
    let tail = null;
    let two = false;
    for (let p = 0; p < n;) {
      if (pick[p] === "skip") p += 1;
      else if (pick[p] === "tail") {
        tail = seq[p].r;
        p = n;
      } else {
        subs.push(seq[pick[p]].r);
        if (size[p] >= 2) two = true;
        p = pick[p] + 1;
      }
    }
    return { subs, tail, two };
  };
  // 只有一笔的段，要同一列还有一段两笔以上、或者有最后一行合计才认；不然不让一笔成段再切一次。
  const got = cut(true);
  if (got && !got.two && !got.tail) return cut(false);
  return got;
}

/**
 * 一列里像合计、小计的行（整张表、筛选之前判断）。只是附带提示，主答案照样算所有行。只看数，不看写的什么字。
 * 是 0 的格子不算加数，非 0 的至少 3 个才看。
 *   小计：小计正好把整列切成连续几段（cutBySubtotals，正着切不成再倒着切），至少两个小计、或者一个小计加最后一行合计；
 *         切不成就一个都不报。
 *   合计：没有小计时，等于其余所有非 0 数之和的那一行（其余至少 2 个）。
 * 有小数的允许差「末位一半 × 加了几个数」的四舍五入误差；整数要正好相等。
 * @param seq - 这一列 `[{ r, v } | { group: true }]`，按表里的先后；v 按小数位放大成整数
 * @returns Map：行 → "total" | "sub"
 */
function totalsIn(seq, decimals) {
  const out = new Map();
  const items = seq.filter((e) => !e.group && e.v !== 0);
  if (items.length < 3) return out;
  const near = (a, b, k) => (decimals > 0 ? Math.abs(a - b) * 2 <= k : a === b);
  const S = items.reduce((s, x) => s + x.v, 0);
  for (const order of [seq, [...seq].reverse()]) {
    const cut = cutBySubtotals(order, near, S, items.length);
    if (cut && (cut.subs.length >= 2 || (cut.subs.length && cut.tail))) {
      for (const r of cut.subs) out.set(r, "sub");
      if (cut.tail) out.set(cut.tail, "total");
      return out;
    }
  }
  for (const x of items) if (near(x.v, S - x.v, items.length - 1)) out.set(x.r, "total");
  return out;
}

const atList = (rows) => `第 ${rows.slice(0, 6).map((r) => r.at).join("、")}${rows.length > 6 ? " 等" : ""} 行`;
const LIKE_SAY = { total: "像合计", sub: "像小计", head: "可能是表头" };
/** 提示最多写几句。 */
const LIKE_MAX = 3;

/**
 * 按条件算：两列相减（加一列）→ 筛选 → 按词找 → 取最新 → 排序 → 求和、计数这些。只用数据行；分组标题、放不准的行不算，各说一句。
 * 主答案永远是所有数据行照算；像合计、小计的行（每列单独看）只附一句「不算它是 X」，不改主答案。
 * 不带年的日期（格子和条件值）主答案一律按今年补；按离今天最近的年份算会改年份时再算一遍，
 * 行数、筛出的行、排序、最新一条、算出的数有不同就写一句「如果不带年的日期按离今天最近的年份算，结果是 …」。
 * @param o.now - 现在（毫秒）：只有时间的按今天、不带年的按今年
 * @param o.place - 表在窗口里的位置 → 写给模型的字（"x,y,宽,高"）；不给不写
 * @returns `{ ok, text }`：给模型的短结果（行数、列名、算出的数、前几行），最多 TABLE_TEXT_MAX 字，超长截掉并说明。条件写错 ok 为 false。
 */
export function tableAnswer(table, spec = tableSpec(), { now = Date.now(), place = null } = {}) {
  if (!table || !table.header?.length) return { ok: false, text: "没认出表格：这一块里没有排成行列的字。表格在别处就用 area 指定那一块；要先翻页、展开的先做那一步" };
  try {
    const a = answer(table, spec, now, place, "this");
    if (!a.years) return { ok: true, text: a.text };
    let b = null;
    try {
      b = answer(table, spec, now, place, "near");
    } catch {
      b = null;
    }
    if (!b) return { ok: true, text: a.text };
    // 一行行对着比（筛出的行数、是哪几行、排序、算出的数）。
    const diff = b.lines.filter((l, i) => l !== a.lines[i]).slice(0, 4).map((l) => clip(l, 160));
    if (!diff.length) return { ok: true, text: a.text };
    const note = `（如果不带年的日期按离今天最近的年份算，结果是：${diff.join("；")}）`;
    return { ok: true, text: answer(table, spec, now, place, "this", note).text };
  } catch (error) {
    return { ok: false, text: `${error.message}` };
  }
}

/** 算一遍：回 `{ text, lines, years }`（lines 要比的结果；years 按离今天最近的年份补会改年份时为 true）。note 写在开头几行后面。 */
function answer(table, spec, now, place, years, note = null) {
  let header = [...table.header];
  // 每行带着它在表里是第几行（1 起，不算表头），结果里按它说。
  const all = table.rows.map((r, i) => ({ ...r, cells: [...r.cells], at: i + 1 }));
  const base = all.filter((r) => r.kind === "data");
  let data = base;
  // 每列用到才读；都按整张表的数据行读（写法习惯、补年不随筛选变）。
  const cols = [];
  const colAt = (k) => {
    cols[k] ??= columnOf(base, k, now, years);
    return cols[k];
  };
  const groups = all.filter((r) => r.kind === "group");
  const loose = all.filter((r) => r.kind === "loose");
  const where = place && table.box ? place(table.box) : null;
  const out = [
    `表格：${data.length} 行 × ${header.length} 列${table.outside ? `（含窗口外的 ${table.outside} 行）` : ""}${where ? `，在窗口里 ${where}` : ""}`,
    `列：${header.map((h, i) => `${i + 1} ${clip(h, HEAD_MAX)}`).join("｜")}`,
  ];
  for (const n of table.notes ?? []) out.push(`（${n}）`);
  if (note) out.push(note);
  if (groups.length) out.push(`（另有 ${groups.length} 行只有一格，当作分组标题（${atList(groups)}），不算在行数和计算里）`);
  if (loose.length) out.push(`（${atList(loose)}的格子和表头对不上（合并的格子或空格），放不准，没参与计算）`);
  // 两列相减先做：加出来的那一列后面能筛、能排、能算。
  if (spec.diff) {
    const a = columnIndex(header, spec.diff.a);
    const b = columnIndex(header, spec.diff.b);
    const name = spec.diff.as ?? `${header[a]}-${header[b]}`;
    const ca = colAt(a);
    const cb = colAt(b);
    const decimals = Math.max(ca.decimals, cb.decimals);
    let missing = 0;
    for (const r of data) {
      const x = ca.number(r);
      const y = cb.number(r);
      const same = x && y && (!x.cur || !y.cur || x.cur === y.cur) && (!x.unit || !y.unit || x.unit === y.unit);
      if (same) r.cells.push(formatNumber(x.value - y.value, { decimals, unit: x.unit === "%" && y.unit === "%" ? "%" : "" }));
      else {
        r.cells.push("");
        missing += 1;
      }
    }
    header = [...header, name];
    out.push(`加了一列 ${header.length} ${clip(name, HEAD_MAX)} = ${clip(header[a], HEAD_MAX)} − ${clip(header[b], HEAD_MAX)}${missing ? `（${missing} 行有一边不是数、读不准或币种不同，空着）` : ""}`);
  }
  // 从这里起到附行之前是筛选、取最新、排序、计算的结果（两种补年各算一遍时只比这些）。
  const keyStart = out.length;
  const steps = [];
  // 「06-01 按 2026 年算」两种补法一定不同，比结果时去掉。
  const yearSays = [];
  for (const w of spec.where) {
    const k = columnIndex(header, w.col);
    const col = colAt(k);
    let unsure = 0;
    data = data.filter((r) => {
      const t = test(r, k, w.op, w.value, col, now);
      if (t === null) unsure += 1;
      return t === true;
    });
    // 条件值是不带年的日期：写明按哪年算。
    const vp = col.kind === "date" ? dateParts(w.value, col.habit.date) : null;
    const asYear = vp && !vp.ambiguous && vp.y == null && vp.mo != null ? `（${clip(w.value, 20)} 按 ${yearFor(vp, now, years)} 年算）` : "";
    if (asYear) yearSays.push(asYear);
    steps.push(`${header[k]} ${w.op}${w.value ? ` ${clip(w.value, 20)}` : ""}${asYear}${unsure ? `（${unsure} 行这一列不是数或日期、或读不准，没算进去）` : ""}`);
  }
  if (spec.query) {
    const words = spec.query.split(/\s+/).map(norm).filter(Boolean);
    data = data.filter((r) => words.some((w) => norm(r.cells.join(" ")).includes(w)));
    steps.push(`含「${clip(spec.query, 20)}」`);
  }
  if (spec.where.length || spec.query) out.push(`筛选 ${steps.join("，")}：剩 ${data.length} 行`);
  if (spec.latest) {
    let k;
    if (spec.latest.col != null) k = columnIndex(header, spec.latest.col);
    else {
      k = header.findIndex((_, i) => colAt(i).kind === "date");
      if (k < 0) throw new Error("没看出哪一列是日期：latest 写按哪一列算最新（日期、时间或编号那一列）");
    }
    const col = colAt(k);
    if (col.kind === "text") throw new Error(`「${header[k]}」这一列不是日期也不是数，按它分不出最新`);
    const by = spec.latest.by != null ? columnIndex(header, spec.latest.by) : null;
    const best = new Map();
    let unknown = 0;
    for (const r of data) {
      const v = col.key(r);
      if (v === null) {
        if (plain(r.cells[k])) unknown += 1;
        continue;
      }
      const g = by === null ? "" : lower(r.cells[by]);
      const old = best.get(g);
      if (!old || v > old.v) best.set(g, { v, r });
    }
    data = [...best.values()].map((x) => x.r).sort((x, y) => x.at - y.at);
    out.push(by === null
      ? data.length ? `最新一行（按 ${header[k]}）：${rowLabel(data[0], -1)}` : `「${header[k]}」一格都认不出，没取到最新`
      : `每个「${header[by]}」最新的一行（按 ${header[k]}）：${data.length} 行`);
    if (unknown) out.push(`（${unknown} 行的时间认不出，最新一行可能不对）`);
  }
  if (spec.sort) {
    const k = columnIndex(header, spec.sort.col);
    const col = colAt(k);
    const sign = spec.sort.desc ? -1 : 1;
    const keyed = data.map((r) => ({ r, key: col.key(r) }));
    const unknown = keyed.filter((x) => x.key === null && plain(x.r.cells[k])).length;
    keyed.sort((x, y) => {
      if (x.key === null || y.key === null) return x.key === null && y.key === null ? x.r.at - y.r.at : x.key === null ? 1 : -1;
      const c = col.kind === "text" ? String(x.key).localeCompare(String(y.key), "zh") : x.key - y.key;
      return c * sign || x.r.at - y.r.at;
    });
    data = keyed.map((x) => x.r);
    out.push(`按 ${header[k]} ${spec.sort.desc ? "从大到小" : "从小到大"}排${unknown ? `（${unknown} 行这一列认不出，排在最后）` : ""}`);
  }
  // 像合计、小计的行：按整张表（相减之后、筛选之前）每列判断，只用来附提示，只列还在结果里的行。
  const sumCols = () => header.map((_, k) => k).filter((k) => colAt(k).kind === "number" && !colAt(k).serial);
  const marksAt = new Map();
  const rawMarks = (k) => {
    if (!marksAt.has(k)) {
      const col = colAt(k);
      let m = new Map();
      if (col.kind === "number" && !col.serial) {
        const d = col.decimals;
        const seq = [];
        for (const r of all) {
          if (r.kind === "group") seq.push({ group: true });
          else if (r.kind === "data") {
            const n = col.number(r);
            if (n) seq.push({ r, v: Math.round(n.value * 10 ** d) });
          }
        }
        m = totalsIn(seq, d);
      }
      marksAt.set(k, m);
    }
    return marksAt.get(k);
  };
  // 能判断的列：非 0 数至少 3 个。百分比的列（税率、出勤率、占比）合计行多半写平均或照抄，
  // 这一行在普通列上有非 0 数时就不看它；没有（合计行只写了 100%）才看百分比列（各列是哪种，整张表定一次）。
  let judgeCols = null;
  const judged = () => {
    if (!judgeCols) {
      const kinds = sumCols().map((j) => {
        const nums = base.map((r) => colAt(j).number(r)).filter((x) => x && x.value !== 0);
        return { j, kind: nums.length < 3 ? null : nums.every((x) => x.unit === "%") ? "rate" : "plain" };
      });
      judgeCols = { plain: kinds.filter((x) => x.kind === "plain").map((x) => x.j), rate: kinds.filter((x) => x.kind === "rate").map((x) => x.j) };
    }
    return judgeCols;
  };
  // 一行在它有非 0 数、又能判断的列里，被标上的列要多于没标上的（只一列碰巧对上的，比如单价、余额，不算；
  // 合计行里写均价、期末余额的那一列对不上没关系）。
  const vote = (r, cols) => {
    let yes = 0;
    let no = 0;
    for (const j of cols) {
      const v = colAt(j).number(r);
      if (!v || v.value === 0) continue;
      if (rawMarks(j).has(r)) yes += 1;
      else no += 1;
    }
    return { yes, no };
  };
  const whole = new Map();
  const consistent = (r) => {
    if (!whole.has(r)) {
      let t = vote(r, judged().plain);
      if (!t.yes && !t.no) t = vote(r, judged().rate);
      whole.set(r, t.yes > t.no);
    }
    return whole.get(r);
  };
  const marksOf = (k) => {
    const m = new Map();
    for (const [r, kind] of rawMarks(k)) if (consistent(r)) m.set(r, kind);
    return m;
  };
  let anyMarks = null;
  const marksAny = () => {
    if (!anyMarks) {
      anyMarks = new Map();
      for (const k of sumCols()) for (const [r, kind] of marksOf(k)) if (anyMarks.get(r) !== "total") anyMarks.set(r, kind);
    }
    return anyMarks;
  };
  // 提示里带上那一行写的字（第一格不是数的字），让模型看字判断。
  const tagOf = (r) => {
    const t = r.cells.find((c) => plain(c) && !isValue(c));
    return t ? `（${clip(plain(t), 12)}）` : "";
  };
  const likeLine = (r, kind, rest) => `第 ${r.at} 行${tagOf(r)}${LIKE_SAY[kind]}；不算它${rest}`;
  // 没认出表头时，第 1 行在数字列里都是年份（1900～2100 的整数）、下面不是：它可能是表头。
  const headRow = (k, got) => {
    if (!table.headless) return null;
    const g = got.find((x) => x.r.at === 1);
    if (!g || !isYear(g.n)) return null;
    for (let j = 0; j < table.header.length; j += 1) {
      const v = colAt(j).kind === "number" ? colAt(j).number(g.r) : null;
      if (v && !isYear(v)) return null;
    }
    const below = got.filter((x) => x !== g);
    return below.length && below.filter((x) => isYear(x.n)).length * 2 < below.length ? g : null;
  };
  for (const c of spec.calc) {
    if (c.fn === "count") {
      const k = c.col == null ? null : columnIndex(header, c.col);
      const rows = k === null ? data : data.filter((r) => plain(r.cells[k]));
      const marks = k !== null && colAt(k).kind === "number" ? marksOf(k) : marksAny();
      const cands = rows.filter((r) => marks.has(r));
      const hints = cands.slice(0, LIKE_MAX).map((r) => likeLine(r, marks.get(r), `是 ${rows.length - 1} ${k === null ? "行" : "格"}`));
      if (cands.length > LIKE_MAX) hints.push(`还有 ${cands.length - LIKE_MAX} 行也像`);
      const tail = hints.length ? `；${hints.join("；")}` : "";
      out.push(k === null
        ? `计数：${data.length} 行${groups.length ? `（分组标题 ${groups.length} 行没算）` : ""}${tail}`
        : `计数 ${header[k]}：${rows.length} 格有字（共 ${data.length} 行）${tail}`);
      continue;
    }
    const k = columnIndex(header, c.col);
    const nums = numbersOf(data, colAt(k), k, header[k]);
    const skip = `${nums.skipped ? `，${nums.skipped} 格不是数没算` : ""}${nums.unsure ? `，${nums.unsure} 格读不准（像 1.234 / 1,234 有两种读法）没算` : ""}`;
    if (nums.mixed) {
      out.push(`${FN_SAY[c.fn]} ${header[k]}：${nums.mixed}`);
      continue;
    }
    if (!nums.got.length) {
      out.push(`${FN_SAY[c.fn]} ${header[k]}：这一列没有读得准的数${skip}`);
      continue;
    }
    const fmt = (v, extra = 0) => formatNumber(v, { decimals: nums.decimals + extra, unit: nums.units[0] ?? "", cur: nums.curs[0] ?? "" });
    const marks = marksOf(k);
    const cands = nums.got.filter((g) => marks.has(g.r)).map((g) => ({ g, kind: marks.get(g.r) }));
    const hg = headRow(k, nums.got);
    if (hg && !marks.has(hg.r)) cands.unshift({ g: hg, kind: "head" });
    const n = nums.got.length;
    const hints = [];
    const more = () => {
      if (cands.length > LIKE_MAX) hints.push(`还有 ${cands.length - LIKE_MAX} 行也像`);
    };
    if (c.fn === "sum" || c.fn === "avg") {
      const scale = 10 ** nums.decimals;
      const iv = (g) => Math.round(g.n.value * scale);
      const total = nums.got.reduce((s, g) => s + iv(g), 0);
      const show = (s, count) => (c.fn === "sum" ? fmt(s / scale) : fmt(s / scale / count, nums.decimals < 2 ? 2 - nums.decimals : 0));
      if (n > 1) for (const x of cands.slice(0, LIKE_MAX)) hints.push(likeLine(x.g.r, x.kind, `${c.fn === "avg" ? "平均" : ""}是 ${show(total - iv(x.g), n - 1)}`));
      more();
      // 两个以上小计（整列能切成几段）：再给不算这些小计的数；还有一行合计时，再给只算明细的数。
      const tots = cands.filter((x) => x.kind === "total");
      const subs = cands.filter((x) => x.kind === "sub");
      const subSum = subs.reduce((s, x) => s + iv(x.g), 0);
      if (c.fn === "sum" && subs.length >= 2) hints.push(`不算${atList(subs.map((x) => x.g.r))}是 ${show(total - subSum, 1)}`);
      if (c.fn === "sum" && tots.length === 1 && subs.length) hints.push(`只算明细 = ${show(total - iv(tots[0].g) - subSum, 1)}`);
      out.push(`${FN_SAY[c.fn]} ${header[k]} = ${show(total, n)}（${n} 个数${skip}）${hints.length ? `；${hints.join("；")}` : ""}`);
      continue;
    }
    const pickOf = (list) => list.reduce((best, g) => ((c.fn === "max" ? g.n.value > best.n.value : g.n.value < best.n.value) ? g : best));
    const pick = pickOf(nums.got);
    const hit = cands.find((x) => x.g === pick);
    if (hit && n > 1) {
      const other = pickOf(nums.got.filter((g) => g !== pick));
      hints.push(likeLine(pick.r, hit.kind, `${FN_SAY[c.fn]}是 ${fmt(other.n.value)}（${rowLabel(other.r, k)}）`));
    }
    out.push(`${FN_SAY[c.fn]} ${header[k]} = ${fmt(pick.n.value)}（${rowLabel(pick.r, k)}${skip}）${hints.length ? `；${hints.join("；")}` : ""}`);
  }
  if (!spec.calc.length) {
    const ls = data.filter((r) => marksAny().has(r));
    if (ls.length) out.push(`（${atList(ls)}像合计或小计，行数里算了它）`);
  }
  const keys = out.slice(keyStart).filter((l) => !l.startsWith("（")).map((l) => yearSays.reduce((s, y) => s.split(y).join(""), l));
  if ((spec.where.length || spec.query || spec.latest?.by != null) && !spec.sort) keys.push(data.length ? `筛出的是第 ${data.slice(0, 200).map((r) => r.at).join("、")}${data.length > 200 ? " 等" : ""} 行` : "一行都没筛出");
  if (spec.sort && data.length) keys.push(`排序后在前的是${atList(data.slice(0, 5))}`);
  // 附前几行：算了数的少附，只读表的多附；rows 写了按它。
  const want = spec.rows ?? (spec.calc.length || spec.latest ? TABLE_SHOW : TABLE_SHOW_PLAIN);
  const shown = data.slice(0, want);
  if (shown.length) {
    const lines = [`${shown.length < data.length ? `前 ${shown.length} 行` : `${shown.length} 行`}（行首是表里第几行）：`, `#｜${header.map((h) => clip(h, HEAD_MAX)).join("｜")}`];
    const marks = marksAny();
    for (const r of shown) lines.push(`${r.at}${marks.has(r) ? `（${LIKE_SAY[marks.get(r)]}）` : ""}｜${r.cells.map((c) => clip(plain(c), CELL_MAX)).join("｜")}`);
    // 超长：从后往前去掉附的行，说明还剩几行没写（给最后那句留出地方）。
    let cut = 0;
    const size = () => [...out, ...lines].join("\n").length + 60;
    while (lines.length > 3 && size() > TABLE_TEXT_MAX) {
      lines.pop();
      cut += 1;
    }
    out.push(...lines);
    const rest = data.length - shown.length + cut;
    if (rest > 0) out.push(`…还有 ${rest} 行没列出（要看别的行加条件筛选，或写 rows）`);
  } else if (data.length && want === 0) out.push(`（${data.length} 行没列出）`);
  const joined = out.join("\n");
  const cutSay = "\n…（太长，截掉了：加条件筛选）";
  const text = joined.length > TABLE_TEXT_MAX ? `${joined.slice(0, TABLE_TEXT_MAX - cutSay.length)}${cutSay}` : joined;
  return { text, lines: keys, years: cols.some((c) => c?.yearUse) };
}
