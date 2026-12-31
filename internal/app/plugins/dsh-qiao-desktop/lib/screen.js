/**
 * 屏幕上都有哪些窗口、谁挡着谁（observe 写 screen: true；读一个应用时附一句前面压着什么）。
 *
 * 12-22 实测：用户说「另外一个弹窗」，模型只能按应用看，看不到别的应用的窗口，只好去截全屏、跑命令行，都没成。
 * 列表来自小程序（lib/seer.js windows，从前到后），不截图。只说位置关系：前面的窗口是不是透明的看不出来，
 * 所以写「压着」，点不点得到仍由 run.js 动手前另查。纯函数。
 */
import { selfApp } from "./preopen.js";

/** 一次最多列几个。 */
export const SCREEN_MAX = 20;
const TITLE_MAX = 40;
/** 压住不到一成不提（阴影、边角擦到一点）。 */
const COVER_MIN = 0.1;
/** 一行最多写几个压着它的。 */
const BY_MAX = 3;
/** 整段最多多少字（窗口多、标题长时）。 */
export const SCREEN_CHARS = 1500;
/** 量压住多少：窗口里取这么多乘这么多个点。几个窗口一起压着，面积不能直接相加。 */
const GRID = 20;

const boxOf = (w) => (Array.isArray(w?.bounds) && w.bounds.length === 4 && w.bounds.every(Number.isFinite) && w.bounds[2] > 0 && w.bounds[3] > 0 ? w.bounds : null);
const clip = (s, n) => ([...s].length > n ? `${[...s].slice(0, n).join("")}…` : s);
const own = (w) => selfApp(w.bundleId, w.owner) || /^qiao/i.test(w.owner.trim());
const named = (w) => w && typeof w.owner === "string" && w.owner.trim() !== "";

/** titles: false 只写应用名：Bot 的会话里别的窗口的标题（聊天对象、文件名）会跟着回复给同事看到。 */
export function windowName(w, { titles = true } = {}) {
  const title = !titles ? "" : typeof w.title === "string" ? w.title.replace(/\s+/g, " ").trim() : "";
  return `${w.owner.trim()}${title ? `「${clip(title, TITLE_MAX)}」` : ""}`;
}

/** 这个窗口被前面那些压住了多少（0–1），by：压着它的，从前到后。 */
export function coveredBy(target, above) {
  const t = boxOf(target);
  if (!t) return { share: 0, by: [] };
  const boxes = above.map((w) => ({ w, b: boxOf(w), n: 0 })).filter((x) => x.b);
  let hit = 0;
  for (let i = 0; i < GRID; i += 1) for (let j = 0; j < GRID; j += 1) {
    const x = t[0] + ((i + 0.5) * t[2]) / GRID;
    const y = t[1] + ((j + 0.5) * t[3]) / GRID;
    let any = false;
    for (const o of boxes) if (x >= o.b[0] && x < o.b[0] + o.b[2] && y >= o.b[1] && y < o.b[1] + o.b[3]) { o.n += 1; any = true; }
    if (any) hit += 1;
  }
  const all = GRID * GRID;
  return { share: hit / all, by: boxes.filter((o) => o.n / all >= COVER_MIN).map((o) => o.w) };
}

const amount = (share) => (share >= 0.98 ? "全部" : share >= 0.5 ? "大半" : "一部分");

const holds = (a, b) => a[0] <= b[0] && a[1] <= b[1] && a[0] + a[2] >= b[0] + b[2] && a[1] + a[3] >= b[1] + b[3];
const touches = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
/**
 * 浮在普通窗口上面的（浮动面板、系统的框）。程序坞那一层铺满整个屏幕、看不见，不算；别的应用铺满屏幕的一层（取色、批注、
 * 录屏这类，多半是透明的）也不算：列表里没有透不透明，按「和一块屏幕差不多大，碰到的普通窗口都整个在它里面」认。
 */
const floating = (list) => (Array.isArray(list.raised) ? list.raised : []).filter((w) => {
  if (!named(w) || w.bundleId === "com.apple.dock" || own(w)) return false;
  const b = boxOf(w);
  if (!b || b[2] < 1200 || b[3] < 700) return true;
  return !list.map(boxOf).filter((x) => x && touches(b, x)).every((x) => holds(b, x));
});

/** 压着它的几个：最多写 BY_MAX 个，一样的只写一次。 */
function names(by, opts) {
  const all = [...new Set(by.map((w) => windowName(w, opts)))];
  return `${all.slice(0, BY_MAX).join("、")}${all.length > BY_MAX ? ` 等 ${all.length} 个` : ""}`;
}

/** 整个屏幕：一行一个，从前到后。list 不是数组（没拿到）回 null。titles 见 windowName。 */
export function screenText(list, { titles = true } = {}) {
  if (!Array.isArray(list)) return null;
  const opts = { titles };
  const wins = list.filter((w) => named(w) && !own(w));
  const raised = floating(list);
  if (!wins.length && !raised.length) return "屏幕上没有开着的窗口（最小化、隐藏的不在这里）。";
  const lines = [
    ...raised.map((w) => `${windowName(w, opts)}（浮在所有窗口上面）`),
    ...wins.map((w, i) => {
      const c = coveredBy(w, wins.slice(0, i));
      const notes = [i === 0 ? "最前面" : "", c.by.length ? `被${names(c.by, opts)}压着${amount(c.share)}` : ""].filter(Boolean);
      return `${windowName(w, opts)}${notes.length ? `（${notes.join("，")}）` : ""}`;
    }),
  ];
  const shown = [];
  let used = 0;
  for (const l of lines.slice(0, SCREEN_MAX)) {
    const line = `${shown.length + 1}. ${l}`;
    if (shown.length && used + line.length > SCREEN_CHARS) break;
    shown.push(line);
    used += line.length + 1;
  }
  const more = lines.length - shown.length;
  return `屏幕上的窗口，从前到后（最小化、隐藏的不在这里）：\n${shown.join("\n")}${more > 0 ? `\n还有 ${more} 个在更后面` : ""}\n要看哪一个：observe 写 app（应用名）${titles ? "，同一个应用有几个窗口时加 window（标题里的几个字）" : ""}。`;
}

/** 读一个窗口时附的一句：别的应用的窗口压着它，或者有浮在上面的。没有、找不到这个窗口回 ""。同一个应用自己的（小窗、弹层）不算。 */
export function aboveText(list, windowId) {
  if (!Array.isArray(list) || windowId == null) return "";
  const wins = list.filter((w) => named(w) && !own(w));
  const at = wins.findIndex((w) => String(w.id) === String(windowId));
  if (at < 0) return "";
  const me = wins[at];
  const same = (w) => (me.bundleId && w.bundleId ? me.bundleId === w.bundleId : me.owner.trim() === w.owner.trim());
  const { by } = coveredBy(me, [...floating(list), ...wins.slice(0, at)].filter((w) => !same(w)));
  return by.length ? `前面还压着别的窗口：${names(by)}。` : "";
}
