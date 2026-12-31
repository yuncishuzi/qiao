import { NOT_PRESSED, releaseButton } from "./driver.js";
import { selfApp } from "./preopen.js";
import { boxAt, isButton } from "./save-box.js";

/** 松鼠标键（不跟着中止走，没发成再发一次不带窗口编号的）：画画那条路也用，从这里接着导出。 */
export { releaseButton };

/**
 * desktop 的 `window` 指令：摆放当前窗口（贴左半、右半、铺满、居中、最小化、全屏、移到某处、改大小）。
 *
 * 12-20 起因：用户让把一个聊天窗口拖到屏幕右边分屏，desktop 只有窗口里的点击和画布拖动（坐标夹在窗口里，拖不出去），
 * 快模型回「只能点击、按菜单或按键」；大模型按 fn+ctrl+右，合成的 Fn 打开了系统听写，窗口没动。
 *
 * Mac 上实测（12-20，系统自带的文本编辑器开的测试窗口）能用的路，按这个顺序试：
 * 1. 系统菜单：macOS 15 起每个应用的「窗口」菜单里都有「填充」「居中」「移动与调整大小 › 左侧 / 右侧 / 顶部 / 底部」，
 *    后台按菜单项就行（约 0.5 秒），系统按屏幕可用区域（扣掉菜单栏、程序坞）摆，多屏、带鱼屏都对。
 * 2. 窗口的可写属性：窗口这个控件可以直接写位置（AXPosition）、大小（AXSize）、最小化（AXMinimized）、全屏（AXFullScreen），
 *    不动鼠标。左半、右半这类要知道屏幕可用区域：先把窗口顶到最上、拉到最大，系统会夹在屏幕里，量出上、右、下边
 *    （左边按那块屏幕的菜单栏窗口），再缩一半、往屏幕里挪一点重拉一次核对（右、下边不动才是屏幕夹的），再写目标位置和大小。
 *    每次现量，不记。中途出错（含中止）先把窗口放回原样。
 * 3. 真实鼠标拖标题栏：按下、移动、松开。坐标是窗口里的点，窗口跟着鼠标走，下一次移动还是按窗口现在的位置算，
 *    所以一段段挪就能挪到窗口外（往上每段最多挪抓的那一点到顶边的距离）。只用来移动位置。
 * Windows：系统快捷键 Win+左 / 右 / 上 / 下的写法留着，还没在 Windows 真机上验证过，现在先不摆（后面统一实机测试再开）。
 * 每条路做完都读回窗口位置核对，没变就换下一条，都不成就说清楚。
 *
 * 只动 desktop 当前选中的那个窗口：读的窗口换了（焦点被别的窗口抢走、弹出了对话框）就停下，不往别的窗口上写。
 */

/** 指令名 → 动作。写法照这些词，不猜意思。 */
const NAMES = new Map([
  ...["left", "左半", "左半屏", "左侧", "左边"].map((n) => [n, "left"]),
  ...["right", "右半", "右半屏", "右侧", "右边"].map((n) => [n, "right"]),
  ...["top", "上半", "上半屏", "顶部"].map((n) => [n, "top"]),
  ...["bottom", "下半", "下半屏", "底部"].map((n) => [n, "bottom"]),
  ...["fill", "max", "maximize", "铺满", "填充", "最大化"].map((n) => [n, "fill"]),
  ...["center", "centre", "居中"].map((n) => [n, "center"]),
  ...["min", "minimize", "最小化"].map((n) => [n, "min"]),
  ...["full", "fullscreen", "全屏"].map((n) => [n, "full"]),
  ...["exitfull", "unfull", "退出全屏"].map((n) => [n, "unfull"]),
  ...["move", "移到", "移动"].map((n) => [n, "move"]),
  // 靠左、靠右：挪到屏幕那一边，大小不变、上下位置不变（12-21 用户：「把微信拖到左边来」「不用放大，拖过来就可以」）。
  ...["toleft", "靠左", "左移"].map((n) => [n, "toLeft"]),
  ...["toright", "靠右", "右移"].map((n) => [n, "toRight"]),
  ...["size", "resize", "大小", "改成", "尺寸"].map((n) => [n, "size"]),
  ...["front", "raise", "前台", "调到前台", "置前"].map((n) => [n, "front"]),
  ...["close", "关闭", "关掉"].map((n) => [n, "close"]),
  ...["hide", "隐藏"].map((n) => [n, "hide"]),
  ...["quit", "退出"].map((n) => [n, "quit"]),
  ...["avoid", "让开", "挪开"].map((n) => [n, "avoid"]),
  // 挪一段、拉大、缩小（12-21 用户：「没办法移动一段距离吗」「拖拽窗口边缘调整大小能做到吗」）：写位置、大小就是拖边的效果。
  ...["nudge", "挪"].map((n) => [n, "nudge"]),
  ...["grow", "拉大", "放大"].map((n) => [n, "grow"]),
  ...["shrink", "缩小", "收小"].map((n) => [n, "shrink"]),
  // 摆到给定的位置和大小（撤回刚才的摆放用）。
  ...["frame", "摆到"].map((n) => [n, "frame"]),
]);

/** 挪一段、拉大、缩小的方向 / 哪一边：left right top bottom 是一边（挪的方向），h 左右两边、v 上下两边、all 四边一起。 */
const SIDES = new Map([
  ...["left", "左", "左边"].map((n) => [n, "left"]),
  ...["right", "右", "右边"].map((n) => [n, "right"]),
  ...["top", "up", "上", "上边"].map((n) => [n, "top"]),
  ...["bottom", "down", "下", "下边"].map((n) => [n, "bottom"]),
  ...["h", "左右", "横向"].map((n) => [n, "h"]),
  ...["v", "上下", "竖向"].map((n) => [n, "v"]),
  ...["all", "整体", "四边"].map((n) => [n, "all"]),
]);
/** 幅度分档：占屏幕可用区域（去掉菜单栏、程序坞）那一向的百分之几。 */
export const NUDGE_STEPS = { 一点: 5, 一些: 15, 很多: 30 };
/** 缩小时不小于这么大（应用自己的最小尺寸更大时按应用的，读回核对）。本来就比它小的窗口不再缩。 */
export const NUDGE_MIN = { width: 240, height: 160 };
/** 一次挪、拉最多这么多点（写错了数不把窗口甩出去，结果反正夹在屏幕里）。 */
const NUDGE_MAX_PT = 10_000;

/** 挪一段、拉大、缩小后面的幅度：「5%」→ 百分之几，「80」→ 点数，「一点 / 一些 / 很多」→ 分档；没写是「一点」。认不出回 null。 */
function nudgeAmount(word) {
  if (word === undefined) return { pct: NUDGE_STEPS.一点 };
  if (Object.hasOwn(NUDGE_STEPS, word)) return { pct: NUDGE_STEPS[word] };
  const pct = /^(\d+(?:\.\d+)?)[%％]$/.exec(word);
  if (pct && Number(pct[1]) > 0 && Number(pct[1]) <= 100) return { pct: Number(pct[1]) };
  if (/^\d+(?:\.\d+)?$/.test(word) && Number(word) > 0 && Number(word) <= NUDGE_MAX_PT) return { pt: Math.round(Number(word)) };
  return null;
}

/** 给用户看的说法（结果里「窗口……了」）。 */
export const WINDOW_LABEL = {
  left: "贴左半屏", right: "贴右半屏", top: "贴上半屏", bottom: "贴下半屏", fill: "铺满屏幕", center: "居中",
  min: "最小化", full: "全屏", unfull: "退出全屏", move: "移动", size: "改大小", toLeft: "靠左（大小不变）", toRight: "靠右（大小不变）",
  front: "调到前台", close: "关闭", hide: "隐藏", quit: "退出", avoid: "让开", nudge: "调位置大小", frame: "摆回原样",
};

/** 挪一段、拉大、缩小做好了的说法（结果里「窗口……了」）。 */
function nudgeLabel(spec) {
  if (spec.action !== "nudge") return WINDOW_LABEL[spec.action];
  const side = { left: "左", right: "右", top: "上", bottom: "下" }[spec.side];
  if (spec.kind === "move") return `往${side}挪了一段`;
  const way = spec.kind === "grow" ? "拉大" : "缩小";
  return side ? `${side}边${spec.kind === "grow" ? "往外拉" : "往里收"}` : spec.side === "h" ? `左右${way}` : spec.side === "v" ? `上下${way}` : way;
}

/** 指针旁边的短说法。 */
export function windowNarration(action) {
  const own = { front: "调到前台", close: "关闭窗口", hide: "隐藏", quit: "退出", avoid: "让开" };
  return own[action] ?? (WINDOW_LABEL[action] ? `窗口${WINDOW_LABEL[action]}` : "");
}

export const WINDOW_USAGE = "window 要写成「window 右半」「window 铺满」「window 靠左」「window 移到 100 80」「window 大小 1200 800」「window 挪 左 一点」「window 拉大 右 10%」「window 缩小 整体 80」「window 摆到 100 80 1200 800」「window 让开 应用名」；能用的有：左半 右半 上半 下半 铺满 居中 最小化 全屏 退出全屏 靠左 靠右 移到 大小 挪 拉大 缩小 摆到 前台 关闭 隐藏 退出 让开";
const NUDGE_USAGE = "挪、拉大、缩小后面写哪一边（左 右 上 下；拉大、缩小还能写 左右 上下 整体，不写是整体）和幅度（一点 一些 很多、10% 这样的屏幕百分比、或者点数），比如「window 挪 左 一点」「window 拉大 右 10%」「window 缩小 整体 80」";

/**
 * `window 右半`、`window 移到 100 80`、`window size 1200x800`、`window 让开 应用名` → `{ action, x?, y?, other? }`；
 * `window 挪 左 一点`、`window 拉大 右 10%`、`window 缩小 整体 80` → `{ action: "nudge", kind: move | grow | shrink, side, pct | pt }`；
 * `window 摆到 x y 宽 高` → `{ action: "frame", x, y, width, height }`。
 * 认不出 → `{ error }`。让开后面写挡着的那个应用名（或它窗口标题里的几个字）。
 */
export function parseWindow(rest) {
  const words = String(rest ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return { error: WINDOW_USAGE };
  const action = NAMES.get(words[0].toLowerCase());
  if (!action) return { error: `不认识「${words[0]}」。${WINDOW_USAGE}` };
  if (action === "nudge" || action === "grow" || action === "shrink") {
    const kind = action === "nudge" ? "move" : action;
    let side = SIDES.get(String(words[1] ?? "").toLowerCase());
    let at = 2;
    // 拉大、缩小没写哪一边：整体
    if (!side && kind !== "move") { side = "all"; at = 1; }
    if (!side || (kind === "move" && !["left", "right", "top", "bottom"].includes(side)) || words.length > at + 1) return { error: NUDGE_USAGE };
    const amount = nudgeAmount(words[at]);
    if (!amount) return { error: NUDGE_USAGE };
    return { action: "nudge", kind, side, ...amount };
  }
  if (action === "frame") {
    const nums = words.slice(1).join(" ").split(/[\s,，x×*]+/i).filter(Boolean).map(Number);
    if (nums.length !== 4 || !nums.every(Number.isFinite)) return { error: "window 摆到 要写四个数：左上角的位置和宽、高（点），比如「window 摆到 100 80 1200 800」" };
    if (!(nums[2] >= 100 && nums[3] >= 60)) return { error: "窗口宽至少 100、高至少 60" };
    const [x, y, width, height] = nums.map(Math.round);
    return { action, x, y, width, height };
  }
  if (action === "avoid") {
    const other = words.slice(1).join(" ").trim();
    return other ? { action, other } : { error: "window 让开 后面写被挡住的应用名或它窗口标题里的几个字，比如「window 让开 应用名」" };
  }
  if (action !== "move" && action !== "size") return words.length === 1 ? { action } : { error: `window ${words[0]} 后面不用再写别的。${WINDOW_USAGE}` };
  const nums = words.slice(1).join(" ").split(/[\s,，x×*]+/i).filter(Boolean).map(Number);
  if (nums.length !== 2 || !nums.every(Number.isFinite)) return { error: action === "move" ? "window 移到 要写两个数：左上角在屏幕上的位置（点），比如「window 移到 100 80」" : "window 大小 要写宽和高（点），比如「window 大小 1200 800」" };
  if (action === "size" && !(nums[0] >= 100 && nums[1] >= 60)) return { error: "窗口宽至少 100、高至少 60" };
  return { action, x: Math.round(nums[0]), y: Math.round(nums[1]) };
}

/** macOS 系统菜单里的项（系统自己的名字，中文、英文界面）。 */
export const MAC_MENUS = {
  left: [["窗口", "移动与调整大小", "左侧"], ["Window", "Move & Resize", "Left"]],
  right: [["窗口", "移动与调整大小", "右侧"], ["Window", "Move & Resize", "Right"]],
  top: [["窗口", "移动与调整大小", "顶部"], ["Window", "Move & Resize", "Top"]],
  bottom: [["窗口", "移动与调整大小", "底部"], ["Window", "Move & Resize", "Bottom"]],
  fill: [["窗口", "填充"], ["Window", "Fill"]],
  center: [["窗口", "居中"], ["Window", "Center"]],
  min: [["窗口", "最小化"], ["Window", "Minimize"]],
};
/** 「填充」「居中」这种名字应用自己的菜单里也可能有：同一层还有系统的「移动与调整大小」才认是系统的摆放项。 */
const MAC_MOVE_RESIZE = new Set(["移动与调整大小", "Move & Resize"]);
/**
 * 全屏状态：窗口的 AXFullScreen 属性读不到（电脑操作给的控件树里没有，只能写），按系统菜单看：
 * 有「退出全屏幕」就是全屏，有「进入全屏幕」就不是，都没有算看不出。
 */
const FULL_ON = new Set(["退出全屏幕", "Exit Full Screen"]);
const FULL_OFF = new Set(["进入全屏幕", "Enter Full Screen"]);

/** Windows 的系统快捷键。 */
const WIN_KEYS = { left: "left", right: "right", fill: "up", min: "down" };

/** 读回位置时差几个点以内算到了（应用把大小取整到字符格、留边框）。 */
export const NEAR_PT = 6;
/** 写完位置、大小后等窗口停稳：每隔多久读一次、最多等多久。全屏有动画，等久一点。 */
const POLL_MS = 80;
const SETTLE_MS = 1500;
const FULL_SETTLE_MS = 3500;
/** 进、出全屏时换桌面的动画：位置跳到了以后再等这么久。 */
const FULL_ANIMATION_MS = 900;
/** 量屏幕时等窗口顶到最上：本来就在最上面时不会变，不等满 SETTLE_MS。 */
const PROBE_MS = 600;
/** 量屏幕时把窗口拉到的大小（系统会夹到屏幕里）。 */
const HUGE = 100_000;
/** 量到的屏幕可用区域像样的宽高范围（超出就当量错了）。 */
const AREA_MIN = { width: 300, height: 200 };
const AREA_MAX = { width: 20_000, height: 10_000 };
/** 量屏幕时核对用：拉大以后缩一半、往右下挪这么多再拉一次，右边、下边不动才是屏幕夹的。 */
const PROBE_SHIFT_PT = 40;
/** 真实鼠标拖标题栏：一段最多挪多少点、最多挪几段、最多拖几遍、一共最多拖多久。 */
const DRAG_STEP_PT = 60;
const DRAG_MAX_STEPS = 240;
const DRAG_PASSES = 3;
export const DRAG_TOTAL_MS = 10_000;
/** 拖的时候每一段之间停多久（等窗口跟上鼠标）。 */
const DRAG_PAUSE_MS = 90;
/** 拖第一段以后最多等多久看窗口跟没跟上。 */
const FOLLOW_MS = 300;

const near = (a, b, tol = NEAR_PT) => Math.abs(a - b) <= tol;
const sameBox = (a, b, tol = 1) => Boolean(a && b) && near(a.x, b.x, tol) && near(a.y, b.y, tol) && near(a.width, b.width, tol) && near(a.height, b.height, tol);
const sameSize = (a, b) => near(a.width, b.width, 1) && near(a.height, b.height, 1);
const boxText = (b) => `${Math.round(b.x)},${Math.round(b.y)} 起 ${Math.round(b.width)}×${Math.round(b.height)}`;
/** 窗口编号：有的地方是数、有的是字，按字比。 */
const same = (a, b) => String(a) === String(b);
const errText = (error) => `${error?.code ?? ""} ${error?.message ?? error ?? ""}`;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 屏幕可用区域里的目标位置和大小（左半、右半……）。center 保留现在的大小。 */
export function targetIn(area, action, now) {
  const { x, y, width: w, height: h } = area;
  const half = (n) => Math.floor(n / 2);
  switch (action) {
    case "left": return { x, y, width: half(w), height: h };
    case "right": return { x: x + w - half(w), y, width: half(w), height: h };
    case "top": return { x, y, width: w, height: half(h) };
    case "bottom": return { x, y: y + h - half(h), width: w, height: half(h) };
    case "fill": return { x, y, width: w, height: h };
    case "center": {
      const width = Math.min(now.width, w);
      const height = Math.min(now.height, h);
      return { x: x + Math.round((w - width) / 2), y: y + Math.round((h - height) / 2), width, height };
    }
    default: return null;
  }
}

/**
 * 挪一段、拉大、缩小的目标位置和大小（spec 是 parseWindow 的 nudge）：幅度按屏幕可用区域 area 那一向换成点（横向按宽、竖向按高），
 * 结果夹在 area 里（本来就伸到外面的那一边不往回拉），缩小不小于 min（窗口本来比它小就按本来的）。
 * 一边往外拉碰到屏幕边就停在边上；两边、整体拉大超出屏幕的部分推到另一边，最大和屏幕一样大。
 * 缩小一边：对面那一边不动；两边、整体缩小：中心不动。
 */
export function nudgeTarget(area, now, spec, min = NUDGE_MIN) {
  const dx = spec.pt ?? (area.width * spec.pct) / 100;
  const dy = spec.pt ?? (area.height * spec.pct) / 100;
  const right = area.x + area.width;
  const bottom = area.y + area.height;
  let { x, y, width: w, height: h } = now;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(Math.max(lo, hi), v));
  if (spec.kind === "move") {
    if (spec.side === "left") x -= dx;
    if (spec.side === "right") x += dx;
    if (spec.side === "top") y -= dy;
    if (spec.side === "bottom") y += dy;
    // 挪的那个方向上夹到屏幕边（另一向不动；本来就伸出去的不往回拉）
    if (spec.side === "left") x = Math.max(x, Math.min(now.x, area.x));
    if (spec.side === "right") x = Math.min(x, Math.max(now.x, right - w));
    if (spec.side === "top") y = Math.max(y, Math.min(now.y, area.y));
    if (spec.side === "bottom") y = Math.min(y, Math.max(now.y, bottom - h));
    return roundBox({ x, y, width: w, height: h });
  }
  const s = spec.kind === "grow" ? 1 : -1;
  const minW = Math.min(now.width, min.width);
  const minH = Math.min(now.height, min.height);
  const horizontal = spec.side === "h" || spec.side === "all";
  const vertical = spec.side === "v" || spec.side === "all";
  // 一边：那一边动，对面不动
  if (spec.side === "left") {
    const edge = now.x + now.width;
    const l = s > 0 ? Math.max(now.x - dx, Math.min(now.x, area.x)) : Math.min(now.x + dx, edge - minW);
    x = l; w = edge - l;
  }
  if (spec.side === "right") {
    const r = s > 0 ? Math.min(now.x + now.width + dx, Math.max(now.x + now.width, right)) : Math.max(now.x + now.width - dx, now.x + minW);
    w = r - now.x;
  }
  if (spec.side === "top") {
    const edge = now.y + now.height;
    const t = s > 0 ? Math.max(now.y - dy, Math.min(now.y, area.y)) : Math.min(now.y + dy, edge - minH);
    y = t; h = edge - t;
  }
  if (spec.side === "bottom") {
    const b = s > 0 ? Math.min(now.y + now.height + dy, Math.max(now.y + now.height, bottom)) : Math.max(now.y + now.height - dy, now.y + minH);
    h = b - now.y;
  }
  // 两边、整体：中心不动，大小最大和屏幕一样，超出的推回屏幕里
  if (horizontal) {
    const cx = now.x + now.width / 2;
    w = s > 0 ? Math.min(now.width + dx, Math.max(now.width, area.width)) : Math.max(now.width - dx, minW);
    x = s > 0 ? clamp(cx - w / 2, Math.min(now.x, area.x), Math.max(now.x + now.width, right) - w) : cx - w / 2;
  }
  if (vertical) {
    const cy = now.y + now.height / 2;
    h = s > 0 ? Math.min(now.height + dy, Math.max(now.height, area.height)) : Math.max(now.height - dy, minH);
    y = s > 0 ? clamp(cy - h / 2, Math.min(now.y, area.y), Math.max(now.y + now.height, bottom) - h) : cy - h / 2;
  }
  return roundBox({ x, y, width: w, height: h });
}

const roundBox = (b) => ({ x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) });

/**
 * 各块屏幕和它的可用区域（去掉菜单栏、程序坞），osascript -l JavaScript 跑，约 0.05 秒，不要授权。
 * 系统给的坐标原点在主屏左下、往上是正；这里换成和窗口位置一样的：原点在主屏左上、往下是正。
 */
export const SCREENS_SCRIPT = `ObjC.import("AppKit");
function run() {
  const all = $.NSScreen.screens;
  if (!all.count) return "[]";
  const top = all.objectAtIndex(0).frame.size.height;
  const box = (r) => ({ x: r.origin.x, y: top - r.origin.y - r.size.height, width: r.size.width, height: r.size.height });
  const out = [];
  for (let i = 0; i < all.count; i++) out.push({ frame: box(all.objectAtIndex(i).frame), visible: box(all.objectAtIndex(i).visibleFrame) });
  return JSON.stringify(out);
}`;

/** SCREENS_SCRIPT 的输出 → `[{ frame, visible }]`；读不出回 null。 */
export function parseScreens(text) {
  try {
    const list = JSON.parse(String(text ?? "").trim() || "null");
    if (!Array.isArray(list)) return null;
    const ok = (b) => b && ["x", "y", "width", "height"].every((k) => Number.isFinite(b[k])) && b.width > 0 && b.height > 0;
    const out = list.filter((s) => ok(s?.frame) && ok(s?.visible)).map((s) => ({ frame: roundBox(s.frame), visible: roundBox(s.visible) }));
    return out.length ? out : null;
  } catch {
    return null;
  }
}

/** 窗口 b 在哪块屏幕上（中心落在的那块；都不在就挑重叠最多的），回那块的可用区域；没有回 null。 */
export function visibleFor(screens, b) {
  const list = (Array.isArray(screens) ? screens : []).filter((s) => s?.frame && s?.visible);
  if (!list.length || !b) return null;
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const inside = list.find((s) => cx >= s.frame.x && cx < s.frame.x + s.frame.width && cy >= s.frame.y && cy < s.frame.y + s.frame.height);
  if (inside) return inside.visible;
  const over = (s) => Math.max(0, Math.min(b.x + b.width, s.frame.x + s.frame.width) - Math.max(b.x, s.frame.x)) * Math.max(0, Math.min(b.y + b.height, s.frame.y + s.frame.height) - Math.max(b.y, s.frame.y));
  const best = list.slice().sort((p, q) => over(q) - over(p))[0];
  return over(best) > 0 ? best.visible : null;
}

/** 位置、大小都对上了（差 NEAR_PT 以内）。只比 want 里有的。 */
export function reached(got, want) {
  if (!got || !want) return false;
  return ["x", "y", "width", "height"].every((k) => want[k] === undefined || near(got[k], want[k]));
}

/** 应用的菜单栏窗口：每块屏幕顶上一条（高不过 40、宽 400 以上），x 和宽就是那块屏幕的。 */
function menuBars(windows) {
  return (windows ?? []).map((w) => w?.bounds).filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.height > 0 && b.height <= 40 && b.width >= 400);
}

/** 横向盖住 cx、在窗口上面的那条菜单栏（窗口所在那块屏幕的）。 */
function menuBarOver(windows, cx, cy) {
  return menuBars(windows).filter((b) => cx >= b.x && cx < b.x + b.width && b.y <= cy).sort((a, b) => b.y - a.y)[0] ?? null;
}

/** 树里这个窗口那一行（按标题对；树里只有一个窗口、读的就是它时直接用）。没有回 -1。 */
function windowRowIndex(tree, w) {
  const rows = tree?.rows ?? [];
  const wins = rows.map((r, i) => (r.role === "AXWindow" ? i : -1)).filter((i) => i >= 0);
  if (wins.length === 1 && same(tree.readWindowId, w.windowId)) return wins[0];
  const named = wins.filter((i) => (rows[i].name ?? "") === (w.title ?? ""));
  return named.length === 1 ? named[0] : -1;
}

/**
 * 窗口自己的关闭按钮那一行，没有回 null：Mac 左上角的红色按钮（直接挂在窗口那一行下面的；标签页、面板里的关闭按钮挂得更深，
 * 不是关窗口的）；Windows 右上角的 ×（窗口那一行下面的标题栏里最靠右的按钮；还没在真机上核对过）。
 */
export function ownCloseButton(tree, w, platform = "macos") {
  const rows = tree?.rows ?? [];
  const own = w ? windowRowIndex(tree, w) : -1;
  const at = own >= 0 ? own : rows.findIndex((r) => r.role === "AXWindow" && r.id !== null);
  if (at < 0) return null;
  const red = rows.find((r) => r.subrole === "AXCloseButton" && r.id !== null && r.parent === at);
  if (red || platform !== "windows") return red ?? null;
  const bar = rows.findIndex((r) => r.parent === at && /TitleBar$/.test(r.role ?? ""));
  if (bar < 0) return null;
  const buttons = rows.filter((r) => r.parent === bar && r.id !== null && /Button$/.test(r.role ?? ""));
  const right = (r) => (Array.isArray(r.bounds) ? r.bounds[0] : -Infinity);
  return buttons.reduce((best, r) => (best && right(best) > right(r) ? best : r), null);
}

/**
 * 不是应用的普通窗口（盖在上面的水印层、小提示条这类）：回为什么，是普通窗口回 null。只用结构判断，不认名字：
 * 面积极小；窗口里一个能点的东西都没有（透明、不接鼠标的浮层）；没有标题、正好盖满一整块屏幕，又不是真全屏
 * （在当前桌面上、也不是应用的焦点窗口：真全屏的主窗口、播放器多半就是焦点窗口）。浮动面板、对话框照旧算普通窗口。
 */
export function oddWindow(tree, w) {
  const b = w?.bounds;
  if (b && (b.width < 100 || b.height < 60)) return "太小";
  if (b && !(w.title ?? "").trim() && w.onCurrentSpace !== false && !same(w.windowId, tree?.focusedWindowId)
    && menuBars(tree?.windows).some((bar) => near(bar.x, b.x, 1) && near(bar.y, b.y, 1) && near(bar.width, b.width, 1))) return "没有标题、盖满整块屏幕";
  const i = windowRowIndex(tree, w);
  if (i < 0) return null;
  const rows = tree.rows;
  let any = false;
  for (let j = i + 1; j < rows.length && rows[j].depth > rows[i].depth; j += 1) {
    if (rows[j].id !== null && !/^AX(MenuBar|MenuBarItem|Menu|MenuItem)$/.test(rows[j].role)) { any = true; break; }
  }
  return any ? null : "里面没有能点的东西";
}

/**
 * 要摆、要调到前面的窗口是盖在上面的非普通窗口时，换成应用的主窗口：先看焦点窗口，再挑屏幕上有标题、最大的普通窗口。
 * 回换成的窗口编号；不用换、没得换回 null。
 */
export function mainWindowFor(tree, id) {
  const windows = (tree?.windows ?? []).filter((w) => w?.bounds && !menuBars([w]).length);
  const cur = windows.find((w) => same(w.windowId, id));
  if (!cur || !oddWindow(tree, cur)) return null;
  const ok = windows.filter((w) => !same(w.windowId, id) && w.isOnScreen !== false && !oddWindow(tree, w));
  // 正好盖着哪个窗口（位置、大小一样），主窗口就是它
  const focused = ok.find((w) => same(w.windowId, tree.focusedWindowId));
  const under = ok.filter((w) => sameBox(w.bounds, cur.bounds));
  if (under.length && !under.includes(focused)) return under[0].windowId;
  if (focused) return focused.windowId;
  const area = (w) => w.bounds.width * w.bounds.height;
  return ok.sort((a, b) => Number(Boolean(b.title)) - Number(Boolean(a.title)) || area(b) - area(a))[0]?.windowId ?? null;
}

/** 屏幕横向的范围（各屏菜单栏合起来）；没有回 null。 */
function screenSpan(windows) {
  const spans = menuBars(windows);
  if (!spans.length) return null;
  return { left: Math.min(...spans.map((b) => b.x)), right: Math.max(...spans.map((b) => b.x + b.width)) };
}

/** 系统菜单里看全屏状态：true / false / null（看不出）。 */
export function fullState(tree) {
  const names = (tree?.rows ?? []).filter((r) => /MenuItem/.test(r.role)).map((r) => r.name);
  if (names.some((n) => FULL_ON.has(n))) return true;
  if (names.some((n) => FULL_OFF.has(n))) return false;
  return null;
}

/** 结构化错误码 / 文字里看出「这一条路走不通」（属性不可写、动作不支持）：换下一条路。 */
function unsupported(error) {
  return /NOT_WRITABLE|not writable|UNSUPPORTED|INVALID_ARGUMENT|not an attribute|cannot ?complete|ELEMENT_NOT_FOUND|no element/i.test(errText(error));
}

/** 读的窗口换了：停下，不往别的窗口上写。 */
class WindowSwitched extends Error {}

/** 屏幕上从前到后的窗口列表里，最上面是这个应用自己弹出来的小窗口、跳过它们以后第一个就是 target。中间夹着别的窗口就不算。 */
export function underPopup(list, target, popup) {
  if (target == null) return false;
  const wins = (list ?? []).filter((w) => w && (w.layer ?? 0) === 0 && w.onScreen !== false);
  const i = wins.findIndex((w) => !popup(w.id));
  return i > 0 && same(wins[i].id, target);
}

/**
 * 摆窗口。
 * @param spec - parseWindow 的结果 `{ action, x?, y? }`
 * @param io - `{ call(method, params), release(params) 松鼠标键、restore(method, params) 量屏出错后放回窗口（这两样不跟着中止，一定发出去）,
 *   read({ menus?, details? }) → 树（rows、windows、focusedWindowId、readWindowId、snapshotId）,
 *   target(row) → 控件参数（按最近一次读的快照）, findMenu(tree, path) → { row } | { error }, front(), busy() 用户在忙,
 *   busyError() → 用户在忙的错, isBusy(error), frontNow() → 调到最前，调不过去回 false（Windows 按键前确认）,
 *   sleep(ms), now(), appHandle, windowId, platform: "macos" | "windows", signal, tree? 刚读过的界面（不再读）,
 *   skip? 跳过的非普通窗口编号（调前台核对时不算）, popup?(窗口号) 是不是它自己弹出来的小窗口（"drawn" / "shown" / null）, popMain? 那个小窗口是从哪个窗口弹出来的 }`
 * @returns `{ ok: true, note }`，没做成 `{ ok: false, note }`（note 说清楚为什么、窗口现在在哪）。
 */
export async function placeWindow(spec, io) {
  const { call, sleep, now } = io;
  const platform = io.platform ?? "macos";
  // io.tree：宿主刚读过的这个窗口（换窗口时读的），有就不再读。
  let tree = io.tree ?? await io.read();
  // 要摆的窗口：读完以后读的那个（宿主按焦点、按 window 参数选好的）。之后每次读都核对还是它。
  // 退出全屏以后窗口编号可能变（leaveFull 重新取），所以是 let。
  let id = tree.readWindowId ?? io.windowId ?? tree.focusedWindowId ?? null;
  const listed = (t) => (t?.windows ?? []).find((w) => same(w.windowId, id)) ?? null;
  const first = listed(tree);
  if (!id || !first?.bounds) return { ok: false, note: "读不到这个窗口的位置（窗口关了、或者在别的桌面），先 refresh 看看" };
  // 原来的位置、大小（放回原样、核对用）；先退出了全屏就换成退出后的样子。
  let before = { ...first.bounds };
  const tried = [];

  /** 重读界面（之后的编号、快照按它）。读的窗口换了就停下。 */
  const load = async (opts) => {
    const t = await io.read(opts);
    tree = t;
    if (t.readWindowId != null && !same(t.readWindowId, id)) throw new WindowSwitched();
    return t;
  };
  /** 现在的窗口（位置、在不在屏幕上）。读不到回 null。 */
  const look = async () => {
    const list = await call("listWindows", { appHandle: io.appHandle }).catch(() => null);
    const arr = Array.isArray(list) ? list : list?.windows ?? [];
    return arr.find((w) => same(w.windowId, id)) ?? null;
  };
  /**
   * 等窗口停下：连着两次读到的一样（有的应用改大小、挪位置带动画，中途读到的是半路上的），而且 done(w) 成立或者和 from
   * 不一样了；最多 ms。回最后一次读到的。
   */
  const settle = async (done, ms = SETTLE_MS, from = before) => {
    const end = now() + ms;
    let last = null;
    let prev = null;
    for (let polls = Math.ceil(ms / POLL_MS) + 1; polls > 0; polls -= 1) {
      await sleep(POLL_MS, io.signal);
      last = await look();
      const still = (!last && !prev) || (last?.bounds && prev?.bounds && sameBox(last.bounds, prev.bounds) && last.isOnScreen === prev.isOnScreen);
      // 读不到窗口（关了、最小化后不列出来）只有「等它不见」的那种 done 认。
      const hit = last ? done(last) : done.none === true;
      if (still && (hit || (last?.bounds && !sameBox(last.bounds, from) && last.isOnScreen !== false))) return last;
      prev = last;
      if (now() >= end) break;
    }
    return last;
  };
  /** 最近一次读的树里，要摆的那个窗口那一行。读的不是它就停下。 */
  const windowRow = () => {
    if (tree.readWindowId != null && !same(tree.readWindowId, id)) throw new WindowSwitched();
    return tree.rows.find((r) => r.role === "AXWindow" && r.id !== null) ?? null;
  };
  /** 给窗口写一个属性（AXWindow.AXPosition.Set 这类）。走不通回 false，别的错照抛。 */
  const setAttr = async (attr, argument) => {
    const row = windowRow();
    if (!row) return false;
    try {
      const r = await call("performAction", { ...io.target(row), action: `AXWindow.${attr}.Set`, argument });
      return r?.dispatched !== false;
    } catch (error) {
      if (io.signal?.aborted || !unsupported(error)) throw error;
      tried.push(`窗口不让直接改${attr === "AXPosition" ? "位置" : attr === "AXSize" ? "大小" : "状态"}`);
      return false;
    }
  };
  // 做好了说现在在哪，也说原来在哪（撤回刚才的摆放按它放回去，lib/direct.js）
  const done = (w, why = "") => ({ ok: true, note: `窗口${nudgeLabel(spec)}了：现在 ${boxText(w.bounds)}（原来 ${boxText(before)}）${why}` });
  const failed = (w, why) => ({ ok: false, note: `窗口没能${nudgeLabel(spec)}${why ? `：${why}` : ""}${w?.bounds ? `（现在 ${boxText(w.bounds)}）` : ""}` });

  // 先退出了全屏（leaveFull）：做成了也说一声。fullChecked：读过菜单核对过全不全屏。
  let unfulled = false;
  let fullChecked = false;
  try {
    let r = await place();
    // 看着不像全屏、直接做了没做成：回头读菜单查一次全屏，是就退出全屏再做一遍。
    if (!r.ok && !fullChecked && UNFULL_FIRST.has(spec.action) && platform !== "windows") {
      const left = await leaveFull();
      if (left) return left;
      if (unfulled) {
        tried.length = 0;
        r = await place();
      }
    }
    return unfulled && r.ok ? { ...r, note: `先退出了全屏，${r.note}` } : r;
  } catch (error) {
    if (!(error instanceof WindowSwitched)) throw error;
    return failed(await look(), "要摆的窗口变了（焦点到了另一个窗口，可能弹出了对话框），没再动它；先 refresh 看看");
  }

  async function place() {
    // Windows 后面统一实机测试：现在先不摆。windowsKeys（Win+方向键）写好了但没有接上，这里不调用它。
    // 关窗口只点右上角的 ×（ownCloseButton，还没在真机上核对过）：找不到就照旧说不能，不按快捷键。
    if (platform === "windows") return spec.action === "close" && ownCloseButton(tree, first, platform) ? closeWindow() : { ok: false, note: "Windows 上暂时还不能摆窗口" };

    // ── 调到前台、关窗口、隐藏、退出、让开 ──
    if (spec.action === "front") return toFront();
    if (spec.action === "close") return closeWindow();
    if (spec.action === "hide") return hideApp();
    if (spec.action === "quit") return quitApp();
    // 全屏的窗口系统不让最小化、贴边、铺满、居中、挪位置（菜单项是灰的，写位置大小没用）：先退出全屏、等动画完，再做。
    // 只在看着像全屏时才读菜单核对（不像的直接做，没做成再回头查，见上面 placeWindow 的重试），平常摆窗口不多读一次。
    if (UNFULL_FIRST.has(spec.action) && !fullChecked && looksFull()) {
      const left = await leaveFull();
      if (left) return left;
    }
    if (spec.action === "avoid") return avoidOther();

    // ── 最小化 ──
    if (spec.action === "min") {
      const gone = Object.assign((w) => !w || w.isOnScreen === false, { none: true });
      // 先提到最前（菜单是焦点窗口的）。
      const menus = await raised();
      if (fullState(menus) === true) return failed(first, "窗口还是全屏的，系统不让最小化");
      if (await menuRoute(menus)) { const w = await settle(gone); if (gone(w)) return { ok: true, note: "窗口最小化了" }; }
      await load();
      if (await setAttr("AXMinimized", true)) { const w = await settle(gone); if (gone(w)) return { ok: true, note: "窗口最小化了" }; }
      await load();
      const button = tree.rows.find((r) => r.subrole === "AXMinimizeButton" && r.id !== null);
      if (button) {
        windowRow();
        await call("invoke", io.target(button));
        const w = await settle(gone);
        if (gone(w)) return { ok: true, note: "窗口最小化了" };
      }
      return failed(await look(), tried.join("；") || "这个窗口没有最小化的办法");
    }

    // ── 全屏 / 退出全屏 ──
    if (spec.action === "full" || spec.action === "unfull") {
      const on = spec.action === "full";
      if (fullState(await load({ menus: true })) === on) return { ok: true, note: `窗口本来就${on ? "是全屏" : "不是全屏"}（现在 ${boxText(before)}）` };
      if (!await setAttr("AXFullScreen", on)) return failed(await look(), tried.join("；") || "这个窗口不能全屏");
      const w = await settle((x) => !sameBox(x.bounds, before), FULL_SETTLE_MS);
      if (w && !sameBox(w.bounds, before)) {
        // 位置一下就跳到了，换桌面的动画还要一会儿：动画没完就接着做（退出全屏、最小化）会被系统忽略（12-20 实测）。
        await sleep(FULL_ANIMATION_MS, io.signal);
        return done(await look() ?? w);
      }
      const now2 = fullState(await load({ menus: true }));
      if (now2 === on) return { ok: true, note: `窗口${on ? "是全屏" : "不是全屏"}了（现在 ${boxText(w?.bounds ?? before)}）` };
      return failed(w ?? first, now2 === null ? "写了，窗口没变，看不出现在是不是全屏" : on ? "写了全屏，窗口没变" : "写了退出全屏，窗口还是全屏");
    }

    // ── 贴边、铺满、居中：先走系统菜单 ──
    if (MAC_MENUS[spec.action] && await menuRoute()) {
      const w = await settle(() => false);
      if (w && !sameBox(w.bounds, before)) {
        return done(w);
      }
      // 系统按了菜单、窗口没动：本来就是这样（已经铺满的再铺满、已经居中的再居中）。再用别的路去摆，会和系统的动画打架
      //（12-20 实测：铺满后再居中，接着写位置大小，窗口停在半路）。
      if (w?.bounds && sameBox(w.bounds, before)) return { ok: true, note: `窗口本来就${WINDOW_LABEL[spec.action]}（现在 ${boxText(w.bounds)}）` };
    }

    // ── 窗口属性：直接写位置、大小 ──
    await load();
    // 拉大、缩小、摆回原样：写位置和大小（等于拖窗口的边）
    if (spec.action === "frame" || (spec.action === "nudge" && spec.kind !== "move")) return resize();
    let edgeTo = null;
    // 挪一段：按屏幕可用区域换算、夹在屏幕里，然后照「移到」做（写位置，不让写就拖标题栏）
    if (spec.action === "nudge") {
      const area = await visibleArea();
      if (!area) return failed(first, [...tried, "量不出屏幕的大小"].join("；"));
      const want = nudgeTarget(area, before, spec);
      if (near(want.x, before.x, 1) && near(want.y, before.y, 1)) return atEdge();
      edgeTo = { x: want.x, y: want.y };
    }
    // 靠左、靠右：按窗口所在那块屏幕的菜单栏（x 和宽就是那块屏幕的）算横向位置，大小、上下位置不变，然后照「移到」做
    // （写位置，不让写就拖标题栏）。不量屏幕可用区域：量要改窗口大小，有的窗口不让改（12-21 飞书）。
    if (spec.action === "toLeft" || spec.action === "toRight") {
      const bar = menuBarOver(tree.windows, before.x + before.width / 2, before.y + before.height / 2);
      if (!bar) return failed(first, "找不到窗口所在那块屏幕的菜单栏，不知道屏幕边在哪");
      const x = spec.action === "toLeft" ? bar.x : bar.x + bar.width - before.width;
      if (spec.action === "toRight" && before.width >= bar.width) return failed(first, "窗口和屏幕一样宽，挪不了；要先改小（window 大小）");
      edgeTo = { x: Math.round(x), y: Math.round(before.y) };
    }
    if (spec.action === "move" || spec.action === "size" || edgeTo) {
      const moving = spec.action !== "size";
      const want = moving
        ? { x: edgeTo?.x ?? spec.x, y: edgeTo?.y ?? spec.y, width: before.width, height: before.height }
        : { x: before.x, y: before.y, width: spec.x, height: spec.y };
      if (reached(before, want)) return { ok: true, note: `窗口本来就在这儿（${boxText(before)}）` };
      const wrote = moving ? await setAttr("AXPosition", { x: want.x, y: want.y }) : await setAttr("AXSize", { width: want.width, height: want.height });
      if (wrote) {
        const w = await settle((x) => reached(x.bounds, want));
        if (w && reached(w.bounds, want)) return done(w);
        // 写位置没报错、窗口却一点没动（12-21 飞书：靠右、移到都原地不动）：应用不认写位置，下面改拖标题栏。
        const stuck = moving && Boolean(w?.bounds) && near(w.bounds.x, before.x, 1) && near(w.bounds.y, before.y, 1);
        if (stuck) tried.push("写了位置，窗口没动");
        // 系统、应用不让到那儿：位置出了屏幕会被拉回来，大小有最小、最大限制。
        const why = moving ? "系统把窗口留在了屏幕里" : "窗口大小被限制了（要留在屏幕里，或应用有最小、最大尺寸）";
        if (!stuck) return failed(w, `${why}，没到 ${boxText(want)}`);
      }
      // ── 真实鼠标拖标题栏：窗口不让直接改位置时，只挪位置 ──
      if (moving) {
        const w = await dragTo(want);
        if (w && reached(w.bounds, { x: want.x, y: want.y })) return done(w);
        return failed(w ?? await look(), [...tried, "拖标题栏也没挪到"].join("；"));
      }
      return failed(await look(), tried.join("；") || "窗口没动");
    }

    // 左半、右半、铺满、居中：要知道屏幕可用区域，每次现量（不记给别的窗口用：屏幕会变，别的窗口会在别的屏幕上）。
    // 量屏、写位置大小中途出错（含中止）：先把窗口放回原样再抛（不然窗口留在拉到最大的样子）。
    const row = windowRow();
    if (!row) return failed(first, "读不到这个窗口");
    const handle = io.target(row);
    try {
      const area = await measure();
      if (!area) return failed(await look(), [...tried, "量不出屏幕的大小"].join("；"));
      const want = targetIn(area, spec.action, before);
      const w = await writeBox(want);
      if (w === null) return failed(await look(), tried.join("；") || "窗口没动");
      if (reached(w.bounds, want)) return done(w, areaNote(area));
      return failed(w, `窗口大小被限制了（要留在屏幕里，或应用有最小、最大尺寸），没到 ${boxText(want)}${areaNote(area)}`);
    } catch (error) {
      await putBack(handle, error);
      throw error;
    }
  }

  /**
   * 屏幕可用区域（去掉菜单栏、程序坞）：有 io.screens（系统给的各块屏幕）就按窗口在哪块屏幕上取，不动窗口；
   * 没有、取不到再现量（measure：要改窗口大小，量完放回原位置、原大小，后面照原来的样子算）。量不出回 null。
   */
  async function visibleArea() {
    if (io.screens) {
      const list = await Promise.resolve().then(io.screens).catch(() => null);
      const area = visibleFor(list, before);
      if (area && area.width >= AREA_MIN.width && area.height >= AREA_MIN.height) return area;
    }
    const row = windowRow();
    if (!row) return null;
    const handle = io.target(row);
    let area;
    try {
      area = await measure();
    } catch (error) {
      await putBack(handle, error);
      throw error;
    }
    if (!area) return null;
    await setAttr("AXPosition", { x: before.x, y: before.y });
    await settle((x) => near(x.bounds.x, before.x, 1) && near(x.bounds.y, before.y, 1));
    await setAttr("AXSize", { width: before.width, height: before.height });
    const w = await settle((x) => sameBox(x.bounds, before));
    if (w?.bounds && !sameBox(w.bounds, before)) {
      await setAttr("AXPosition", { x: before.x, y: before.y });
      await settle((x) => sameBox(x.bounds, before));
    }
    return area;
  }

  /** 挪不过去、拉不动（已经贴着屏幕边，或者缩到了最小）：不动窗口，说清楚。 */
  function atEdge() {
    const why = spec.kind === "shrink" ? "已经缩到最小了" : "已经贴着屏幕边了";
    return { ok: true, edge: true, note: `窗口${why}，没再动（现在 ${boxText(before)}）` };
  }

  /**
   * 拉大、缩小、摆回原样：算出目标位置和大小，写进去，读回核对。
   * 变小的先写大小再挪位置、变大的先挪位置再写大小（不让窗口中途伸出屏幕被系统推开）。
   * 应用有最小尺寸、缩不到目标：对面那一边（整体缩小是中心）挪回原来的地方，结果照实说。中途出错（含中止）放回原样。
   */
  async function resize() {
    const row = windowRow();
    if (!row) return failed(first, "读不到这个窗口");
    const handle = io.target(row);
    try {
      let area = null;
      if (spec.action === "nudge") {
        area = await visibleArea();
        if (!area) return failed(await look(), [...tried, "量不出屏幕的大小"].join("；"));
      }
      const want = spec.action === "frame" ? { x: spec.x, y: spec.y, width: spec.width, height: spec.height } : nudgeTarget(area, before, spec);
      if (sameBox(want, before, 1)) return spec.action === "frame" ? { ok: true, note: `窗口本来就在这儿（${boxText(before)}）` } : atEdge();
      const smaller = want.width <= before.width && want.height <= before.height;
      const writePos = async () => {
        if (!await setAttr("AXPosition", { x: want.x, y: want.y })) return false;
        await settle((x) => near(x.bounds.x, want.x) && near(x.bounds.y, want.y));
        return true;
      };
      const writeSize = async () => {
        if (!await setAttr("AXSize", { width: want.width, height: want.height })) return false;
        await settle((x) => sameSize(x.bounds, want));
        return true;
      };
      const moves = !near(want.x, before.x, 1) || !near(want.y, before.y, 1);
      const sizes = !sameSize(want, before);
      let wrote = false;
      for (const step of smaller ? [writeSize, writePos] : [writePos, writeSize]) {
        if ((step === writePos && !moves) || (step === writeSize && !sizes)) continue;
        if (await step()) { wrote = true; continue; }
        const why = tried.join("；") || "窗口不让改位置、大小";
        if (!wrote) return failed(await look(), why);
        // 写了一半（位置写进去了、大小不让改，或者反过来）：放回原样；放不回去就照实说改了哪一样
        await putBack(handle, null);
        const now1 = await look();
        if (now1?.bounds && sameBox(now1.bounds, before)) return failed(now1, `${why}，已放回原样`);
        return failed(now1, `${why}；${step === writeSize ? "位置挪了，大小没改" : "大小改了，位置没挪"}，没能放回原样（原来 ${boxText(before)}）`);
      }
      let w = await settle((x) => reached(x.bounds, want));
      // 改了大小以后系统可能把窗口推了：位置没到就再写一次
      if (w?.bounds && moves && !reached(w.bounds, { x: want.x, y: want.y }) && sameSize(w.bounds, want)) {
        await setAttr("AXPosition", { x: want.x, y: want.y });
        w = await settle((x) => reached(x.bounds, want));
      }
      if (!w?.bounds) return failed(await look(), "读不回窗口的位置");
      if (reached(w.bounds, want)) return done(w);
      if (spec.action === "frame") return sameBox(w.bounds, before) ? failed(w, `窗口没动，没到 ${boxText(want)}`) : failed(w, `没完全摆回去，没到 ${boxText(want)}（应用或屏幕限制了大小）`);
      // 大小没到目标（应用有最小、最大尺寸）：该不动的那条边放回目标里的位置（拉左边时右边不动，整体时中心不动）
      if (!sameSize(w.bounds, want)) {
        const fix = { x: w.bounds.x, y: w.bounds.y };
        if (spec.side === "left") fix.x = want.x + want.width - w.bounds.width;
        if (spec.side === "right") fix.x = want.x;
        if (spec.side === "top") fix.y = want.y + want.height - w.bounds.height;
        if (spec.side === "bottom") fix.y = want.y;
        if (spec.side === "h" || spec.side === "all") fix.x = Math.round(want.x + (want.width - w.bounds.width) / 2);
        if (spec.side === "v" || spec.side === "all") fix.y = Math.round(want.y + (want.height - w.bounds.height) / 2);
        if (!reached(w.bounds, fix)) {
          await setAttr("AXPosition", fix);
          w = (await settle((x) => reached(x.bounds, fix))) ?? w;
        }
      }
      if (sameSize(w.bounds, before)) return failed(w, spec.kind === "shrink" ? "应用不让窗口再小了" : "应用不让窗口再大了");
      // 只到了一部分：结果里说只拉到 / 缩到多大（给用户的话照这个说）
      const size = `${Math.round(w.bounds.width)}×${Math.round(w.bounds.height)}`;
      return { ...done(w, `；只${spec.kind === "shrink" ? "缩" : "拉"}到 ${size}，没到 ${Math.round(want.width)}×${Math.round(want.height)}（应用或屏幕限制了大小）`), limited: true };
    } catch (error) {
      await putBack(handle, error);
      throw error;
    }
  }

  /**
   * 出错、中止以后把窗口放回原位置、原大小：不跟着中止走（io.restore）。先放位置再放大小（窗口在别处时写大小会被屏幕夹住），
   * 大小改完系统可能又推了位置，再放一次。放完读一次，对不上就在错误里说原来、现在在哪。
   */
  async function putBack(handle, error) {
    const send = io.restore ?? call;
    const put = (attr, argument) => send("performAction", { ...handle, action: `AXWindow.${attr}.Set`, argument }).catch(() => null);
    await put("AXPosition", { x: before.x, y: before.y });
    await sleep(300);
    await put("AXSize", { width: before.width, height: before.height });
    await sleep(300);
    await put("AXPosition", { x: before.x, y: before.y });
    await sleep(300);
    const list = await send("listWindows", { appHandle: io.appHandle }).catch(() => null);
    const now1 = (Array.isArray(list) ? list : list?.windows ?? []).find((w) => same(w.windowId, id));
    if (now1?.bounds && !sameBox(now1.bounds, before) && error instanceof Error) {
      try { error.message = `${error.message}（窗口没能放回原样：原来 ${boxText(before)}，现在 ${boxText(now1.bounds)}）`; } catch { /* 只读的 */ }
    }
  }

  /**
   * 写位置和大小：一次写一样，等窗口停下再写下一样（有的应用挪位置、改大小带动画，动画没完又写，前一样会停在半路；
   * 12-20 实测：位置、大小、位置连着写，宽停在 2093，没到 1720）。写不进回 null，不然回停下后的窗口。
   */
  async function writeBox(want) {
    const p = await setAttr("AXPosition", { x: want.x, y: want.y });
    if (!p) return null;
    await settle((x) => near(x.bounds.x, want.x) && near(x.bounds.y, want.y));
    if (await setAttr("AXSize", { width: want.width, height: want.height })) {
      const w = await settle((x) => reached(x.bounds, want));
      // 改了大小以后，系统可能把窗口推回屏幕里：没在该在的位置就再写一次。
      if (w?.bounds && !reached(w.bounds, { x: want.x, y: want.y })) await setAttr("AXPosition", { x: want.x, y: want.y });
    }
    return (await settle((x) => reached(x.bounds, want))) ?? null;
  }

  /**
   * 看着像全屏（不读菜单的便宜判断）：窗口不在现在这个桌面上，或者窗口正好盖住它所在那块屏幕的整块（左上角就是那块屏幕的
   * 左上角、宽就是屏幕宽，屏幕按应用的菜单栏窗口认：全屏时没有菜单栏和程序坞让位）。读不到菜单栏窗口时不算像。
   */
  function looksFull() {
    const w = listed(tree) ?? first;
    if (w.onCurrentSpace === false) return true;
    const b = w.bounds ?? before;
    return menuBars(tree.windows).some((bar) => near(bar.x, b.x, 1) && near(bar.y, b.y, 1) && near(bar.width, b.width, 1));
  }

  /**
   * 窗口是全屏的就先退出全屏：写退出全屏，等位置变了、再等换桌面的动画，读菜单核对不再是全屏（最多再等两次）。
   * 退出后要摆的窗口编号、位置大小重新取（before 换成退出后的样子）。不是全屏、看不出全不全屏回 null 接着做；没退出来回失败结果。
   */
  async function leaveFull() {
    fullChecked = true;
    // 菜单里的全屏项说的是应用的焦点窗口：先把这个窗口提到最前再读；焦点还在别的窗口上（同一应用另一个窗口全屏）就不判全屏、直接做。
    const menus = await raised();
    if (menus.focusedWindowId != null && !same(menus.focusedWindowId, id)) return null;
    if (fullState(menus) !== true) return null;
    if (!await setAttr("AXFullScreen", false)) return failed(first, [...tried, "窗口是全屏的，退出全屏没成，没接着做"].join("；"));
    const from = before;
    await settle((x) => !sameBox(x.bounds, from), FULL_SETTLE_MS);
    await sleep(FULL_ANIMATION_MS, io.signal);
    let t = null;
    for (let round = 0; round < 3; round += 1) {
      t = await io.read({ menus: true }).catch(() => null);
      if (t && fullState(t) !== true) break;
      await sleep(FULL_ANIMATION_MS, io.signal);
    }
    if (!t || fullState(t) === true) return failed(await look(), "窗口是全屏的，写了退出全屏还是全屏，没接着做");
    let w = await look();
    if (w?.bounds && w.isOnScreen !== false) await load();
    else {
      // 退出全屏后换了窗口编号：按这次读到的窗口重新取。
      const nid = t.readWindowId ?? t.focusedWindowId ?? null;
      w = nid == null ? null : (t.windows ?? []).find((x) => same(x.windowId, nid)) ?? null;
      if (!w?.bounds) return failed(null, "退出全屏以后找不到这个窗口了，先 refresh 看看");
      id = nid;
      tree = t;
    }
    before = { ...w.bounds };
    unfulled = true;
    return null;
  }

  /** 调到前台、把要摆的窗口提到最前（应用有几个窗口时），再读一次带菜单的界面。 */
  async function raised() {
    await io.front();
    const row = windowRow();
    if (row?.actions?.some((a) => /^(AX)?Raise$/.test(a))) await call("performAction", { ...io.target(row), action: "AXRaise" }).catch(() => null);
    return load({ menus: true });
  }

  /**
   * 系统菜单「窗口 › …」：找到就按，回 true；没有这一项（旧系统、应用没有窗口菜单）、焦点不在这个窗口上回 false。
   * menus：已经 raised() 读过的界面（不再读）。
   */
  async function menuRoute(menus = null) {
    const paths = MAC_MENUS[spec.action];
    if (!paths) return false;
    // 菜单作用在应用的焦点窗口上：确认焦点在要摆的窗口上。
    menus ??= await raised();
    if (menus.focusedWindowId != null && !same(menus.focusedWindowId, id)) {
      tried.push("焦点在应用的另一个窗口上，没按菜单");
      return false;
    }
    for (const path of paths) {
      const hit = io.findMenu(menus, path);
      if (!hit.row) {
        // 有这一项但是灰的（窗口现在不能这么摆）：说出来，不说成「没有这一项」。
        if (/灰/.test(hit.error ?? "")) { tried.push(`菜单「${path.join(" › ")}」现在是灰的`); return false; }
        continue;
      }
      if (path.length === 2 && path[1] !== "最小化" && path[1] !== "Minimize") {
        const siblings = menus.rows.filter((r) => r !== hit.row && r.parent === hit.row.parent);
        if (!siblings.some((r) => MAC_MOVE_RESIZE.has(r.name))) continue;
      }
      const r = await call("invoke", io.target(hit.row));
      if (r?.dispatched === false) { tried.push(`菜单「${path.join(" › ")}」没有响应`); continue; }
      return true;
    }
    tried.push("应用的窗口菜单里没有这一项");
    return false;
  }

  /**
   * 量窗口所在屏幕的可用区域（每次现量）：把窗口顶到最上（系统夹在菜单栏下面）、拉到最大（夹在屏幕右边、下边），量出上、右、下，
   * 左边按那块屏幕的菜单栏。再核对一次：缩小一半、往屏幕里（右下）挪一点、再拉到最大，右边、下边不动才是屏幕夹的；
   * 跟着挪了说明是应用的最大尺寸，不可信。量不出把窗口放回原样，回 null（出错由调用的地方放回）。
   */
  async function measure() {
    const cx = before.x + before.width / 2;
    const cy = before.y + before.height / 2;
    const bar = menuBarOver(tree.windows, cx, cy);
    if (!bar) { tried.push("找不到窗口所在那块屏幕的菜单栏"); return null; }
    // 量不出时把窗口放回原处、原大小；放完对不上说原来、现在在哪。
    const undo = async (why) => {
      tried.push(why);
      await setAttr("AXPosition", { x: before.x, y: before.y });
      await settle((x) => near(x.bounds.x, before.x, 1) && near(x.bounds.y, before.y, 1));
      await setAttr("AXSize", { width: before.width, height: before.height });
      let w = await settle((x) => sameBox(x.bounds, before));
      if (w?.bounds && !sameBox(w.bounds, before)) {
        await setAttr("AXPosition", { x: before.x, y: before.y });
        w = await settle((x) => sameBox(x.bounds, before));
      }
      if (w?.bounds && !sameBox(w.bounds, before)) tried.push(`窗口没能放回原样：原来 ${boxText(before)}，现在 ${boxText(w.bounds)}`);
      return null;
    };
    if (!await setAttr("AXPosition", { x: before.x, y: before.y - HUGE })) return null;
    // 本来就在最上面时位置不变：不等满。
    const topped = await settle((w) => w.bounds.y !== before.y, PROBE_MS);
    if (!topped?.bounds) return undo("读不到窗口位置");
    if (!await setAttr("AXSize", { width: HUGE, height: HUGE })) return undo("窗口不让改大小");
    const big = await settle((w) => !sameSize(w.bounds, topped.bounds), PROBE_MS, topped.bounds);
    if (!big?.bounds) return undo("读不到窗口位置");
    const right = big.bounds.x + big.bounds.width;
    const bottom = big.bounds.y + big.bounds.height;
    // 核对：缩一半、往右下挪一点（还在屏幕里），再拉到最大。
    if (await setAttr("AXSize", { width: Math.max(AREA_MIN.width, Math.floor(big.bounds.width / 2)), height: Math.max(AREA_MIN.height, Math.floor(big.bounds.height / 2)) })) {
      await settle((w) => !sameSize(w.bounds, big.bounds), PROBE_MS, big.bounds);
    }
    const to = { x: big.bounds.x + PROBE_SHIFT_PT, y: big.bounds.y + PROBE_SHIFT_PT };
    if (!await setAttr("AXPosition", to)) return undo("窗口不让改位置");
    const moved = await settle((w) => near(w.bounds.x, to.x, 1) && near(w.bounds.y, to.y, 1), PROBE_MS, big.bounds);
    if (!moved?.bounds || Math.abs(moved.bounds.x - big.bounds.x) < PROBE_SHIFT_PT / 2 || Math.abs(moved.bounds.y - big.bounds.y) < PROBE_SHIFT_PT / 2) return undo("窗口挪不动，核对不了屏幕大小");
    if (!await setAttr("AXSize", { width: HUGE, height: HUGE })) return undo("窗口不让改大小");
    const again = await settle((w) => !sameSize(w.bounds, moved.bounds), PROBE_MS, moved.bounds);
    if (!again?.bounds) return undo("读不到窗口位置");
    // 右边、下边跟着挪了：是应用限制的最大尺寸，不是屏幕边。
    if (!near(again.bounds.x + again.bounds.width, right, 2) || !near(again.bounds.y + again.bounds.height, bottom, 2)) return undo("窗口有最大尺寸，量不出屏幕");
    const a = { x: bar.x, y: topped.bounds.y, width: right - bar.x, height: bottom - topped.bounds.y };
    const sane = a.y >= bar.y + bar.height - 1 && a.width >= AREA_MIN.width && a.width <= AREA_MAX.width && a.height >= AREA_MIN.height && a.height <= AREA_MAX.height
      && a.x + a.width <= bar.x + bar.width + 1 && cx >= a.x && cx < a.x + a.width;
    if (!sane) return undo("量出来的屏幕大小不对");
    return a;
  }

  /**
   * 真实鼠标拖标题栏挪到 to（左上角，屏幕上的点）：按下、一段段移、松开。最多拖 DRAG_PASSES 遍、一共 DRAG_TOTAL_MS，
   * 每遍读回再补。对话框、表单不拖；用户正在用键盘鼠标不拖；第一段移完窗口没跟着动就松开停下。
   */
  async function dragTo(to) {
    const row = windowRow();
    if (/AX(Dialog|Sheet|SystemDialog)/.test(`${row?.subrole ?? ""} ${row?.role ?? ""}`)) { tried.push("对话框不拖"); return look(); }
    await io.front();
    if (io.busy?.()) throw io.busyError();
    // 借真鼠标的开发日志（lib/mouse-log.js）：走到这里是系统菜单、写窗口位置都没挪成。
    io.mouseWhy?.("window-move", { kind: "move", tried: ["window-menu", "ax-position"], whyNot: "ax-refused" });
    const started = now();
    let w = await look();
    for (let pass = 0; pass < DRAG_PASSES && w?.bounds; pass += 1) {
      const b = w.bounds;
      const dx = to.x - b.x;
      const dy = to.y - b.y;
      if (near(dx, 0) && near(dy, 0)) return w;
      if (now() - started > DRAG_TOTAL_MS) { tried.push("拖得太久，停下了"); return w; }
      const t = await load({ details: true });
      const grab = titleGrab(t, b, screenSpan(t.windows));
      if (!grab) { tried.push("找不到能拖的标题栏"); return w; }
      const capX = Math.min(DRAG_STEP_PT, dx > 0 ? b.width - 1 - grab.x : grab.x);
      const capY = Math.min(DRAG_STEP_PT, dy > 0 ? b.height - 1 - grab.y : grab.y);
      if ((dx && capX < 1) || (dy && capY < 1)) { tried.push("标题栏太靠边，拖不动"); return w; }
      const n = Math.max(1, Math.ceil(Math.max(dx ? Math.abs(dx) / capX : 0, dy ? Math.abs(dy) / capY : 0)));
      if (n > DRAG_MAX_STEPS) { tried.push("要挪的距离太远"); return w; }
      const rel = (px, py) => ({ x: Math.max(0, Math.min(999, Math.round((px / b.width) * 1000))), y: Math.max(0, Math.min(999, Math.round((py / b.height) * 1000))) });
      const base = { appHandle: io.appHandle, windowId: id, useSystemInput: true };
      let held = false;
      let stuck = false;
      try {
        await call("mouseMove", { ...base, relative: true, ...rel(grab.x, grab.y) });
        // 先记上再按：按下发出去以后才出错（中止、超时、回不来）也要松。明确没发出去（发之前就中止了、应用不在前台、
        // 用户正在用、窗口被挡）不算按着。
        io.signal?.throwIfAborted();
        held = true;
        try {
          await call("toggleMouse", { ...base, mouseButton: "left", direction: "down" });
        } catch (error) {
          if (NOT_PRESSED.test(errText(error))) held = false;
          throw error;
        }
        // 窗口跟着鼠标走：每一段都移到「抓的那一点再偏一段」，窗口就再挪一段。每段之间停一下：窗口还没跟上时
        // 系统读到的位置前后对不上，下一段会被拒（12-20 实测：连着移，第二段起报窗口位置不一致）。
        for (let k = 0; k < n; k += 1) {
          if (now() - started > DRAG_TOTAL_MS) { tried.push("拖得太久，停下了"); stuck = true; break; }
          await sleep(DRAG_PAUSE_MS, io.signal);
          for (let tries = 0; ; tries += 1) {
            try {
              await call("mouseMove", { ...base, relative: true, ...rel(grab.x + dx / n, grab.y + dy / n) });
              break;
            } catch (error) {
              if (tries >= 3 || !/WINDOW_CHANGED|bounds disagree/i.test(errText(error))) throw error;
              await sleep(DRAG_PAUSE_MS, io.signal);
            }
          }
          // 第一段移完窗口没跟着走：按住的不是能拖的地方（或者系统不让拖），别按着鼠标再往下拖。
          // 窗口跟得慢时第一次读还是原位：300 毫秒内多读几次，都没动才停。
          if (k === 0) {
            let followed = false;
            for (let waited = 0; waited < FOLLOW_MS && !followed; waited += POLL_MS) {
              await sleep(POLL_MS, io.signal);
              const now1 = await look();
              followed = !now1?.bounds || !sameBox(now1.bounds, b);
            }
            if (!followed) { tried.push("按住标题栏移了一段，窗口没跟着动"); stuck = true; break; }
          }
        }
      } catch (error) {
        if (io.signal?.aborted) throw error;
        if (io.isBusy?.(error)) throw io.busyError();
        // 标题栏被别的窗口盖着、窗口没到最前面：真实鼠标按下去落不到它上面。
        if (/WINDOW_OBSCURED|FOREGROUND_REQUIRED/i.test(errText(error))) { tried.push("标题栏被别的窗口挡着或窗口不在最前面，拖不了"); stuck = true; }
        else throw error;
      } finally {
        // 正常做完、出错、中止都松开鼠标键：不跟着中止走（中止了的请求发不出去），左键不能一直按着。
        if (held) await releaseButton(io.release, { ...base, mouseButton: "left", direction: "up" }, (ms) => sleep(ms));
      }
      if (stuck) return look();
      w = await settle((x) => reached(x.bounds, { x: to.x, y: to.y }));
    }
    return w;
  }


  /**
   * 调到前台：激活应用、把这个窗口提到最前，读回核对焦点窗口是它、屏幕上最前面的是它。用户正在用键盘鼠标时照忙碌规则停下。
   */
  async function toFront() {
    if (io.busy?.()) throw io.busyError();
    const fr = io.frontNow ? await io.frontNow() : (await io.front(), true);
    if (io.busy?.()) throw io.busyError();
    if (fr === false) return failed(first, "系统没让切到这个应用（可能有别的窗口占着前台）");
    // 跳过的盖在上面的非普通窗口（水印层这类，io.skip）：焦点、最前面落在它上面不算。
    const skipped = (wid) => [...(io.skip ?? [])].some((s) => same(s, wid));
    const normal = async () => ((await screenList()) ?? []).filter((w) => w && (w.layer ?? 0) === 0 && w.onScreen !== false && !skipped(w.id));
    const drawn = (wid) => io.popup?.(wid) === "drawn";
    // 小窗口下面紧挨着的得是目标窗口（读的就是小窗口时：它是从哪个窗口弹出来的）：中间夹着别的应用、另一份文稿的不算。
    const under = (list) => underPopup(list, drawn(id) ? io.popMain : id, io.popup);
    // 最上面就是它自己弹出来、读不出内容的小窗口（色板、菜单）：应用已经在最前面。不去提主窗口，一提小窗口可能就关了。
    if (io.popup) {
      if (fr === "moved") await sleep(POLL_MS, io.signal);
      const list = await normal();
      if (list.length && drawn(list[0].id) && under(list)) return { ok: true, note: `窗口调到前台了（${boxText((await look())?.bounds ?? before)}）` };
    }
    const row = windowRow();
    if (row) {
      if (row.actions?.some((a) => /^(AX)?Raise$/.test(a))) await call("performAction", { ...io.target(row), action: "AXRaise" }).catch(() => null);
      await call("performAction", { ...io.target(row), action: "AXWindow.AXMain.Set", argument: true }).catch(() => null);
    }
    await sleep(POLL_MS, io.signal);
    // 只看焦点在哪个窗口：读得慢的应用由宿主给一个只读开头的（io.peek），不整窗读。
    const t = io.peek ? await io.peek() : await io.read();
    if (t.focusedWindowId != null && !same(t.focusedWindowId, id) && !skipped(t.focusedWindowId)) return failed(await look(), "应用到了前台，但焦点在它的另一个窗口上（可能弹出了对话框）");
    const list = await normal();
    const top = list[0] ?? null;
    if (!top) return failed(await look(), "拿不到屏幕上的窗口列表，确认不了它在最前面");
    // 焦点在它上面、最上面的是它自己弹出来的小窗口，下面紧挨着就是它：也算。
    const onTop = drawn(id) ? under(list) : same(top.id, id) || (io.popup && t.focusedWindowId != null && same(t.focusedWindowId, id) && under(list));
    if (!onTop) {
      const between = list.find((w) => !same(w.id, id) && !io.popup?.(w.id)) ?? top;
      return failed(await look(), `${io.popup?.(top.id) ? "它的小窗口下面还夹着" : "最前面还是"}「${between.owner}」的窗口`);
    }
    return { ok: true, note: `窗口调到前台了（${boxText((await look())?.bounds ?? before)}）` };
  }

  /** 屏幕上从前到后的窗口列表（现拿）；拿不到回 null。 */
  async function screenList() {
    const list = io.screenWindows ? await Promise.resolve().then(io.screenWindows).catch(() => null) : null;
    return Array.isArray(list) ? list : null;
  }

  /** 屏幕上最前面那个普通窗口（从前到后的窗口列表里第一个看得见的）；拿不到回 null。 */
  async function topWindow() {
    return (await screenList())?.find((w) => w && (w.layer ?? 0) === 0 && w.onScreen !== false) ?? null;
  }

  /**
   * 按 ⌘W 之前现拿证据（键盘跟着前台应用走，按错了关的是别的应用的窗口）：屏幕上最前面的普通窗口就是要关的这个，
   * 属于这个应用（bundle id / 进程号 / 名字对得上，也在这个应用列出来的窗口里），而且不是 Qiao 自己。
   * 先读应用的窗口，屏幕窗口列表放到最后现取（取完由调用的地方再看一次用户忙不忙，立刻按）。证据齐了回 null，不然回为什么不按。
   */
  async function keyEvidence() {
    const list = await call("listWindows", { appHandle: io.appHandle }).catch(() => null);
    const mine = Array.isArray(list) ? list : list?.windows ?? [];
    const top = await topWindow();
    if (!top) return "拿不到屏幕上的窗口列表，确认不了它在最前面";
    if (selfApp(top.bundleId, top.owner)) return "最前面是 Qiao 自己的窗口";
    if (!same(top.id, id)) return `最前面是「${top.owner || top.title || "别的"}」的窗口`;
    const info = io.appInfo ?? {};
    const owned = info.bundleId && top.bundleId ? top.bundleId === info.bundleId
      : info.pid != null && top.pid != null ? top.pid === info.pid
        : Boolean(info.name && top.owner && String(top.owner).trim() === String(info.name).trim());
    if (!owned) return `最前面的窗口不是这个应用的（是「${top.owner || "别的"}」）`;
    if (!mine.some((w) => same(w.windowId, top.id))) return "最前面的窗口不在这个应用的窗口里";
    return null;
  }

  /**
   * 关了、退出以后弹出的对话框（问要不要保存这类）：这个窗口上的表单、读到的是对话框窗口（宿主读界面跟着焦点走），
   * 或者应用单独弹出的对话框窗口（模态框）：先看焦点窗口，再看关之前没有、新出现的窗口，最多读 DIALOG_PEEK 个。
   * known（knownWindows）：按之前应用已有的窗口、已经弹着的框，都不算；窗口自己就是对话框样子的也不算。
   * 回 `{ windowId, sig, text }`（框在哪个窗口、是哪个框、框里的字）、"gone"（读这个窗口时报窗口没了）、
   * "busy"（新弹的框里没有能点的按钮，只有进度条和字，比如「正在同步」：它自己会没，接着等）或 null。
   */
  async function dialogUp(known) {
    let busy = false;
    const boxOf = (t2, wid) => {
      const found = dialogsIn(t2, wid, known);
      const ask = found.find((b) => b.asks);
      if (!ask && found.length) busy = true;
      return ask ? { windowId: wid, sig: ask.sig, text: ask.text } : null;
    };
    const t = await io.read().catch((error) => error);
    let focus = null;
    if (t instanceof Error) {
      if (/WINDOW_UNAVAILABLE|WINDOW_NOT_FOUND|APP_UNAVAILABLE/i.test(errText(t))) return "gone";
    } else if (t) {
      const box = boxOf(t, t.readWindowId ?? id);
      if (box) return box;
      focus = t.focusedWindowId ?? null;
    }
    if (!io.readWindow) return busy ? "busy" : null;
    const list = await call("listWindows", { appHandle: io.appHandle }).catch(() => null);
    const fresh = (Array.isArray(list) ? list : list?.windows ?? [])
      .filter((w) => !known.ids.has(String(w.windowId)) && w.isOnScreen !== false && w.bounds?.height > 40)
      .map((w) => w.windowId);
    const look2 = [...(focus != null && !same(focus, id) ? [focus] : []), ...fresh]
      .filter((w, i, all) => all.findIndex((x) => same(x, w)) === i)
      .slice(0, DIALOG_PEEK);
    for (const wid of look2) {
      const other = await io.readWindow(wid).catch(() => null);
      const box = other && boxOf(other, wid);
      if (box) return box;
    }
    return busy ? "busy" : null;
  }

  /** 按下关、退出之前应用已有的窗口编号，和已经弹着的框（dialogUp 只看之后新出现的）。 */
  function knownWindows() {
    const ids = new Set([...(tree.windows ?? []).map((w) => String(w.windowId)), String(id)]);
    return { ids, boxes: new Set(boxRows(tree).map((row) => boxPrint(tree, row))) };
  }

  /**
   * 只关这个窗口：点窗口自己的关闭按钮（Mac 左上角的红色按钮、Windows 右上角的 ×，ownCloseButton）；没有的走菜单「文件 › 关闭」、⌘W。
   * 关完核对窗口没了；弹出要不要保存就停下。点了按钮窗口还好好的在（CLOSE_LOOKS_MS 等完没关、没弹框）：再按一次 ⌘W（用户 12-22）。
   */
  async function closeWindow() {
    // 关掉的窗口有的过一会儿才从列表里消失（关闭动画、先自动存盘）：多等一会儿；读这个窗口时报窗口没了也算关掉了。
    // 等够了、窗口还在屏幕上、又没弹框才换 ⌘W，按之前核对最前面的就是这个窗口（keyEvidence）：窗口正在关的时候再按，
    // 关掉的会是应用的下一个窗口（12-20 实测）。
    const title = String(first.title ?? "").trim();
    const named = title ? `窗口「${clip(title, 40)}」` : "窗口";
    const closed = { ok: true, note: `${named}关掉了` };
    const known = knownWindows();
    // 关之前就在屏幕上的别的窗口：之后又出现的「同标题新窗口」不算它们。
    const shownBefore = new Set((tree.windows ?? []).filter((w) => w.isOnScreen !== false && !same(w.windowId, id)).map((w) => String(w.windowId)));
    let unread = false;
    /**
     * 按窗口编号核对：要关的这个窗口不在应用的窗口列表里了、或者不在屏幕上了是 "gone"，还在是 "there"；
     * 读窗口列表出错（不是应用没了）回 null：看不出来，不当成关掉了（12-21 实测：读不到也报了「关掉了」）。
     */
    const probe = async () => {
      let list;
      try {
        list = await call("listWindows", { appHandle: io.appHandle });
      } catch (error) {
        if (io.signal?.aborted) throw error;
        if (/APP_UNAVAILABLE|STALE_APP/i.test(errText(error))) return "gone";
        unread = true;
        return null;
      }
      const arr = Array.isArray(list) ? list : list?.windows ?? [];
      const w = arr.find((x) => same(x.windowId, id));
      return !w || w.isOnScreen === false ? "gone" : "there";
    };
    let still = false; // 最后一次读到它还在屏幕上
    /** 等窗口关掉：连着两次读到它没了才算（关闭动画中途可能闪一下）；最多 ms。 */
    const waitGone = async (ms) => {
      const end = now() + ms;
      let prev = null;
      for (let polls = Math.ceil(ms / POLL_MS) + 1; polls > 0; polls -= 1) {
        await sleep(POLL_MS, io.signal);
        const s = await probe();
        still = s === "there";
        if (s === "gone" && prev === "gone") return true;
        prev = s;
        if (now() >= end) break;
      }
      return false;
    };
    /**
     * 关掉以后再看一小会儿：应用自己又把窗口放回来了（同一个编号回到屏幕上，或者新出现一个同标题的窗口）。
     * 这期间宿主不激活、不调出这个应用（run.js 关过的应用读界面不 show / activate）：回来了就是应用自己放回来的。
     */
    const reopened = async () => {
      if (io.sure) return null; // 快捷输入宿主直接关的（用户点名要关）：关掉了就回，不再等着看
      const end = now() + REOPEN_WATCH_MS;
      for (let polls = Math.ceil(REOPEN_WATCH_MS / POLL_MS) + 1; polls > 0 && now() < end; polls -= 1) {
        await sleep(POLL_MS, io.signal);
        const list = await call("listWindows", { appHandle: io.appHandle }).catch((error) => { if (io.signal?.aborted) throw error; return null; });
        const arr = Array.isArray(list) ? list : list?.windows ?? [];
        const back = arr.find((w) => w.isOnScreen !== false && w.bounds?.height > 40 && (same(w.windowId, id)
          || (title && String(w.title ?? "").trim() === title && !shownBefore.has(String(w.windowId)))));
        if (back) return { ok: true, reopened: true, note: `${named}关掉了，但应用自己又把窗口打开了（不是 Qiao 调出来的）。别再重试关闭：告诉用户窗口被应用自己重新打开了，由用户决定怎么办（用户说了退出才用 window 退出）` };
      }
      return null;
    };
    // key：没关掉（窗口还在、没弹框）时换 ⌘W 再试一次。问要不要保存的框多半马上就弹：先等一小会儿就看一眼，不等满。
    let waiting = false; // 弹着一个没有按钮的框（正在存盘、同步）：窗口还在关，接着等，不按 ⌘W
    const after = async (how, key = false) => {
      for (const ms of key ? CLOSE_LOOKS_MS : CLOSE_LAST_MS) {
        if (await waitGone(ms)) return (await reopened()) ?? closed;
        const seen = await dialogUp(known);
        if (seen === "gone") return (await reopened()) ?? closed;
        waiting = seen === "busy";
        if (seen && !waiting) return { ok: false, dialog: seen, note: `窗口没关：${DIALOG_NOTE}` };
      }
      if (key && still && platform !== "windows") {
        const menus = await raised().catch((error) => { if (io.signal?.aborted) throw error; return null; });
        const why = waiting ? "它还在处理（弹着进度）" : tabbed(tree) ? TABBED : menus?.focusedWindowId != null && !same(menus.focusedWindowId, id) ? "焦点在应用的另一个窗口上" : await keyEvidence();
        if (!why) {
          if (io.busy?.()) throw io.busyError();
          await call("pressKey", { appHandle: io.appHandle, key: "w", modifiers: ["command"] });
          return after(`${how}、⌘W`);
        }
        // 不能按：再等一段（关得慢的）
        if (await waitGone(CLOSE_WAIT_MS)) return (await reopened()) ?? closed;
        const late = await dialogUp(known);
        if (late === "gone") return (await reopened()) ?? closed;
        if (late && late !== "busy") return { ok: false, dialog: late, note: `窗口没关：${DIALOG_NOTE}` };
        return failed(await look(), `${how}，窗口还在；${why}，没按快捷键`);
      }
      return failed(await look(), unread ? `${how}，读不到应用的窗口列表，看不出关没关` : `${how}，窗口还在`);
    };
    windowRow(); // 读的不是它就停下
    const button = ownCloseButton(tree, first, platform);
    if (button) {
      await call("invoke", io.target(button));
      return after("按了窗口的关闭按钮", true);
    }
    const menus = await raised();
    if (menus.focusedWindowId != null && !same(menus.focusedWindowId, id)) return failed(first, "这个窗口没有关闭按钮，焦点又在应用的另一个窗口上，没按菜单和快捷键");
    // 有标签页的窗口：「关闭」、⌘W 关的是当前标签页，不是窗口，只按写明了关窗口的那一项
    const tabs = tabbed(tree) || tabbed(menus);
    for (const path of tabs ? [["文件", "关闭窗口"], ["File", "Close Window"]] : [["文件", "关闭"], ["File", "Close"]]) {
      const hit = io.findMenu(menus, path);
      if (!hit.row) continue;
      await call("invoke", io.target(hit.row));
      return after(`按了菜单「${path.join(" › ")}」`);
    }
    // ⌘W：按之前现拿证据，最前面的就是这个窗口才按；拿完再看一次用户忙不忙，紧接着按。
    const why = tabs ? TABBED : await keyEvidence();
    if (why) return failed(first, `这个窗口没有关闭按钮、菜单里也没有关闭；${why}，没按快捷键`);
    if (io.busy?.()) throw io.busyError();
    await call("pressKey", { appHandle: io.appHandle, key: "w", modifiers: ["command"] });
    return after("按了 ⌘W");
  }

  /** 隐藏整个应用：只按应用菜单「隐藏 X」（不按 ⌘H：前台换了就隐藏了别的应用），核对应用的窗口都看不见了。 */
  async function hideApp() {
    let unread = false;
    const hidden = async () => {
      const end = now() + SETTLE_MS;
      while (now() < end) {
        await sleep(POLL_MS, io.signal);
        const list = await call("listWindows", { appHandle: io.appHandle }).catch(() => null);
        // 读不到窗口：看不出隐藏了没有，不算成。
        unread = list === null;
        if (unread) continue;
        const arr = (Array.isArray(list) ? list : list?.windows ?? []).filter((w) => w.bounds?.height > 40);
        if (arr.every((w) => w.isOnScreen === false)) return true;
      }
      return false;
    };
    const menus = await raised();
    const item = appMenuItem(menus, "隐藏", "Hide", HIDE_SYSTEM_ITEMS);
    if (!item) return failed(first, "应用菜单里没有隐藏这一项（没按快捷键）");
    await call("invoke", io.target(item));
    if (await hidden()) return { ok: true, note: "应用隐藏了（窗口都还在，切回这个应用就出来）" };
    return failed(await look(), unread ? "按了隐藏，读不到应用的窗口，看不出隐藏了没有" : "按了隐藏，窗口还看得见");
  }

  /** 完全退出应用：只按应用菜单「退出 X」（不按 ⌘Q），核对应用不在运行；弹出要不要保存就停下。不强制结束；Qiao 自己、访达、系统界面进程不退。 */
  async function quitApp() {
    const info = io.appInfo ?? {};
    if (keepRunning(info)) return failed(first, "这个应用不能退出（系统要用它，或者是 Qiao 自己）");
    const stopped = (ms) => appStopped(io, ms);
    const known = knownWindows();
    const menus = await raised();
    const item = appMenuItem(menus, "退出", "Quit", QUIT_SYSTEM_ITEMS);
    if (!item) return failed(first, "应用菜单里没有退出这一项（没按快捷键）");
    await call("invoke", io.target(item));
    // 要确认、要不要保存的框多半马上就弹：先等一小会儿就看一眼，不等满（12-22：每次白等 5 秒）
    // 弹着「正在同步」这种没有按钮的框：还在退，多等一会儿，它没了再看有没有别的框
    const looks = [...QUIT_LOOKS_MS];
    let seen = null;
    for (let i = 0; i < looks.length; i += 1) {
      if (await stopped(looks[i])) return { ok: true, note: "应用退出了" };
      seen = await dialogUp(known);
      if (seen && seen !== "gone" && seen !== "busy") return { ok: false, dialog: seen, note: `应用没退出：${DIALOG_NOTE}` };
      if (seen === "busy" && i === looks.length - 1 && looks.length < QUIT_LOOKS_MS.length + QUIT_BUSY_LOOKS) looks.push(QUIT_BUSY_MS);
    }
    const now2 = await look();
    if (seen === "busy") return failed(now2, "按了退出，它还在处理（弹着进度），没等到退完（没有强制结束）");
    return failed(now2, `按了退出，应用还在运行（没有强制结束）${known.boxes.size ? "；它原来就弹着一个对话框，可能要先答那个" : ""}`);
  }

  /**
   * 让开：读被挡住的那个窗口（other：应用名或标题里的几个字）在屏幕上的位置，在同一块屏幕的可用区域里挑它左、右、上、下
   * 空出来最大的一边，把这个窗口挪过去（放不下就缩小，不小于 AVOID_MIN）；哪边都放不下就最小化。做完核对两个不重叠。
   */
  async function avoidOther() {
    const other = await findOther(spec.other);
    if (!other) return failed(first, `屏幕上没找到「${spec.other}」的窗口`);
    if (other.apps) return failed(first, `「${spec.other}」对上了好几个应用：${other.apps.map((a) => `「${a}」`).join("、")}，写清楚是哪一个再试`);
    const ob = other.bounds;
    if (!overlaps(before, ob)) return { ok: true, note: `本来就没挡着「${other.name}」（这个窗口 ${boxText(before)}，它 ${boxText(ob)}）` };
    const row = windowRow();
    if (!row) return failed(first, "读不到这个窗口");
    const handle = io.target(row);
    /** 放回原样再最小化（旁边放不下、挪过去还压着时）：不把窗口留在半路上。 */
    const backThenMin = async (why) => {
      await setAttr("AXPosition", { x: before.x, y: before.y });
      await settle((x) => near(x.bounds.x, before.x, 1) && near(x.bounds.y, before.y, 1));
      await setAttr("AXSize", { width: before.width, height: before.height });
      await settle((x) => sameBox(x.bounds, before));
      const m = await placeWindow({ action: "min" }, { ...io, windowId: id });
      if (m.ok) return { ok: true, note: `${why}，放回原处并最小化了` };
      const now1 = await look();
      return failed(now1, `${why}，最小化也没成（${m.note}）${now1?.bounds && !sameBox(now1.bounds, before) ? `；原来在 ${boxText(before)}` : "；已放回原处"}`);
    };
    try {
      const area = await measure();
      if (!area) return failed(await look(), [...tried, "量不出屏幕的大小"].join("；"));
      const want = spot(area, ob);
      if (!want) return backThenMin(`「${other.name}」旁边放不下这个窗口`);
      const w = await writeBox(want);
      if (w === null) return failed(await look(), tried.join("；") || "窗口没动");
      if (!overlaps(w.bounds, ob)) return { ok: true, note: `窗口让开了「${other.name}」：现在 ${boxText(w.bounds)}（原来 ${boxText(before)}），它在 ${boxText(ob)}` };
      return backThenMin(`窗口有最小尺寸，挪过去还压着「${other.name}」`);
    } catch (error) {
      await putBack(handle, error);
      throw error;
    }
  }

  /**
   * 被挡住的窗口：屏幕上从前到后的窗口列表里按应用名（一样 → 包含）、标题找；没有列表时按应用名找它的窗口。
   * 对上的窗口里先挑和这个窗口重叠、又在它后面的（真被它挡着的），再挑重叠的，再按前后。
   * 回 `{ name, bounds }`；按名字对上了几个不同的应用回 `{ apps: [名字…] }` 让模型挑；没有回 null。
   */
  async function findOther(text) {
    const want = String(text).trim().toLowerCase();
    const box = (b) => (Array.isArray(b) ? { x: b[0], y: b[1], width: b[2], height: b[3] } : b);
    const list = await screenList();
    if (list) {
      const mineAt = list.findIndex((w) => w && same(w.id, id));
      const shown = list.map((w, at) => ({ w, at })).filter(({ w }) => w && (w.layer ?? 0) === 0 && w.onScreen !== false && !same(w.id, id) && box(w.bounds)?.height > 40);
      const owner = (w) => String(w.owner ?? "").trim().toLowerCase();
      const tiers = [
        shown.filter(({ w }) => owner(w) === want),
        shown.filter(({ w }) => owner(w).includes(want)),
        shown.filter(({ w }) => String(w.title ?? "").toLowerCase().includes(want)),
      ];
      const hits = tiers.find((t) => t.length);
      if (hits) {
        const appOf = (w) => w.bundleId || (w.pid != null ? `pid:${w.pid}` : owner(w));
        const apps = new Map();
        for (const { w } of hits) if (!apps.has(appOf(w))) apps.set(appOf(w), w.owner || w.title || "?");
        if (apps.size > 1) return { apps: [...apps.values()] };
        const rank = ({ w, at }) => {
          const over = overlaps(before, box(w.bounds));
          return over && (mineAt < 0 || at > mineAt) ? 0 : over ? 1 : 2;
        };
        const hit = hits.slice().sort((a, b) => rank(a) - rank(b) || a.at - b.at)[0].w;
        return { name: hit.owner || hit.title, bounds: box(hit.bounds) };
      }
    }
    // 同一个应用的另一个窗口（按标题）。
    const mine = (tree.windows ?? []).find((w) => !same(w.windowId, id) && w.isOnScreen !== false && w.bounds?.height > 40 && String(w.title ?? "").toLowerCase().includes(want));
    if (mine) return { name: mine.title, bounds: mine.bounds };
    if (Array.isArray(list)) return null;
    const app = await call("getApp", { selector: text }).catch(() => null);
    if (!app?.appHandle || app.running === false) return null;
    const wins = await call("listWindows", { appHandle: app.appHandle }).catch(() => null);
    const w = (Array.isArray(wins) ? wins : []).find((x) => !same(x.windowId, id) && x.isOnScreen !== false && x.bounds?.height > 40);
    return w ? { name: app.name ?? text, bounds: w.bounds } : null;
  }

  /** 在 area 里避开 ob 的位置：不用缩小就放得下的几边里挪得最少的一边（12-22：挪得太多）；都要缩小就用空出来最大的一边；放不下回 null。 */
  function spot(area, ob) {
    const right = area.x + area.width;
    const bottom = area.y + area.height;
    const sides = [
      { x: area.x, y: area.y, width: ob.x - area.x, height: area.height },
      { x: ob.x + ob.width, y: area.y, width: right - (ob.x + ob.width), height: area.height },
      { x: area.x, y: area.y, width: area.width, height: ob.y - area.y },
      { x: area.x, y: ob.y + ob.height, width: area.width, height: bottom - (ob.y + ob.height) },
    ].filter((s) => s.width >= AVOID_MIN.width && s.height >= AVOID_MIN.height);
    if (!sides.length) return null;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const far = (s) => Math.abs(clamp(before.x, s.x, s.x + s.width - before.width) - before.x) + Math.abs(clamp(before.y, s.y, s.y + s.height - before.height) - before.y);
    const whole = sides.filter((s) => s.width >= before.width && s.height >= before.height).sort((a, b) => far(a) - far(b));
    const s = whole[0] ?? sides.sort((a, b) => b.width * b.height - a.width * a.height)[0];
    const width = Math.min(before.width, s.width);
    const height = Math.min(before.height, s.height);
    return { x: Math.round(clamp(before.x, s.x, s.x + s.width - width)), y: Math.round(clamp(before.y, s.y, s.y + s.height - height)), width: Math.floor(width), height: Math.floor(height) };
  }
  /**
   * 现在没有地方调用（place() 在 Windows 上直接回「暂时还不能摆窗口」）：留给 Windows 统一实机测试时接上。
   * Windows：系统快捷键 Win+左 / 右 / 上 / 下。还没在 Windows 真机上验证过，先保守：快捷键作用在前台窗口上，
   * 按之前现读一次，确认系统焦点窗口就是要摆的那个才按，确认不了不按、说原因。贴左右以后系统会弹出选另一半窗口的界面
   * 占着前台：不替用户按 Esc（可能关掉别的东西），再把目标窗口调到前台一次。按完核对贴到了对应那一边。
   */
  async function windowsKeys() {
    const key = WIN_KEYS[spec.action];
    if (!key) return failed(first, "这台电脑上只能贴左、贴右、铺满、最小化");
    const fr = io.frontNow ? await io.frontNow() : (await io.front(), true);
    if (io.busy?.()) throw io.busyError();
    if (!fr) return failed(first, "窗口没能调到最前面，没按快捷键");
    const t = await io.read();
    if (t.focusedWindowId == null || !same(t.focusedWindowId, id)) return failed(first, "确认不了这个窗口在最前面，没按快捷键");
    await call("pressKey", { appHandle: io.appHandle, key, modifiers: ["win"] });
    if (spec.action === "left" || spec.action === "right") {
      await sleep(300, io.signal);
      const after = await io.read().catch(() => null);
      if (after?.focusedWindowId != null && !same(after.focusedWindowId, id)) {
        await call("activate", { appHandle: io.appHandle }).catch(() => null);
        await call("show", { appHandle: io.appHandle, windowId: id }).catch(() => null);
      }
    }
    if (spec.action === "min") {
      const gone = Object.assign((w) => !w || w.isOnScreen === false, { none: true });
      const w = await settle(gone);
      return gone(w) ? { ok: true, note: "窗口最小化了" } : failed(w, "按了系统快捷键，窗口还在");
    }
    const w = await settle(() => false);
    if (!w?.bounds || sameBox(w.bounds, before)) return failed(w, "按了系统快捷键，窗口没动");
    const mid = (b) => b.x + b.width / 2;
    const ok = spec.action === "left" ? mid(w.bounds) < mid(before) - NEAR_PT || w.bounds.x < before.x - NEAR_PT
      : spec.action === "right" ? mid(w.bounds) > mid(before) + NEAR_PT || w.bounds.x + w.bounds.width > before.x + before.width + NEAR_PT
        : w.bounds.width >= before.width - 1 && w.bounds.height >= before.height - 1;
    return ok ? done(w) : failed(w, "按了系统快捷键，窗口没到对应的位置");
  }
}

/**
 * 退出前看：Qiao 自己（preopen.js selfApp）、访达、程序坞这类系统进程，系统弹的界面（授权框、通知、系统提示），输入法，都不退。
 */
const KEEP_RUNNING = /^com\.apple\.(finder|dock|systemuiserver|controlcenter|loginwindow|notificationcenterui|Spotlight|WindowManager|SecurityAgent|UserNotificationCenter|coreservices\.uiagent|TextInputMenuAgent|TextInputSwitcher)(\.|$)|inputmethod/i;
const KEEP_NAMES = new Set(["Finder", "访达", "Dock", "程序坞", "SystemUIServer", "loginwindow", "WindowServer", "SecurityAgent", "UserNotificationCenter", "CoreServicesUIAgent", "TextInputMenuAgent", "TextInputSwitcher"]);
function keepRunning(info) {
  const name = String(info.name ?? "").trim();
  return selfApp(info.bundleId, name) || KEEP_RUNNING.test(info.bundleId ?? "") || KEEP_NAMES.has(name);
}
/** 应用菜单里和「退出 X」「隐藏 X」同样开头、但不是要的系统项（按前缀找时跳过）。 */
const QUIT_SYSTEM_ITEMS = ["退出登录", "注销", "Log Out", "Sign Out", "退出并保留窗口", "Quit and Keep Windows"];
const HIDE_SYSTEM_ITEMS = ["隐藏其他", "Hide Others"];

/** 这些动作在全屏的窗口上做不成：先退出全屏再做（leaveFull）。 */
const UNFULL_FIRST = new Set(["min", "left", "right", "top", "bottom", "fill", "center", "avoid", "move", "size", "toLeft", "toRight", "nudge", "frame"]);

/** 关、退出之后最多读几个别的窗口找存盘框（dialogUp）。 */
const DIALOG_PEEK = 3;

/**
 * 应用菜单（苹果菜单后面那一个）里「隐藏 X」「退出 X」这一项，按顺序找、找到就停：
 * ① 去掉空白后正好是「退出」/「Quit 」加菜单栏上应用菜单的标题；
 * ② 以「退出」/「Quit 」开头的，跳过 skip 里的系统项（退出登录、退出并保留窗口、隐藏其他这类）。
 * （界面树里不带菜单的快捷键，认不出哪一项是 ⌘Q，不按快捷键找。）
 */
export function appMenuItem(menus, zh, en, skip = []) {
  const rows = menus?.rows ?? [];
  const bar = rows.findIndex((r) => r.role === "AXMenuBar");
  if (bar < 0) return null;
  const tops = [];
  rows.forEach((r, i) => { if (r.parent === bar && /MenuBarItem/.test(r.role)) tops.push(i); });
  const app = tops[1];
  if (app === undefined) return null;
  const under = (i) => {
    for (let p = rows[i].parent; p >= 0; p = rows[p].parent) if (p === app) return true;
    return false;
  };
  const tight = (s) => String(s ?? "").replace(/\s+/g, "");
  const items = rows.filter((r, i) => /MenuItem/.test(r.role) && r.id !== null && !r.flags?.has?.("disabled") && under(i));
  const title = tight(rows[app].name);
  const exact = title ? items.find((r) => tight(r.name) === `${zh}${title}` || tight(r.name) === tight(`${en} ${title}`)) : null;
  if (exact) return exact;
  const skips = skip.map(tight);
  return items.find((r) => {
    const t = tight(r.name);
    if (skips.some((s) => t.startsWith(s))) return false;
    return t.startsWith(zh) || String(r.name ?? "").trim().startsWith(`${en} `);
  }) ?? null;
}

/**
 * 退出类菜单项的系统标识（AXIdentifier，带 details 读时才有，不随语言变）：苹果菜单里的「强制退出“X”」
 * （「强制退出…」只是开面板，标识不同，不算）、应用菜单里按住 Option 才出来的「退出并保留窗口」、标识就是退出选择器的。
 */
const QUIT_IDENTS = new Set(["_forceQuitRequested:", "NSAlternateQuitMenuItem", "terminate:"]);
/** 苹果菜单里让整台电脑关机、重启、退出登录的菜单项（系统标识，带不带「…」确认的两种）。 */
const SYSTEM_IDENTS = new Set(["_restartRequested:", "_restartNowRequested:", "_shutDownRequested:", "_shutDownNowRequested:", "_logOutRequested:", "_logOutNowRequested:"]);

/**
 * 这一行是苹果菜单、应用菜单（菜单栏前两项）下面的菜单项，但读的时候没带 details（没有标识）：要认它是不是退出类，
 * 得带 details 再读一次菜单、按同一条路径找回这一项（lib/run.js 的 menu 指令）。
 */
export function menuIdentMissing(tree, row) {
  if (!row || !/MenuItem/.test(row.role ?? "") || row.ident) return false;
  const rows = tree?.rows ?? [];
  const i = rows.indexOf(row) >= 0 ? rows.indexOf(row) : rows.findIndex((r) => r.id !== null && r.id === row.id && /MenuItem/.test(r.role ?? ""));
  if (i < 0) return false;
  const bar = rows.findIndex((r) => r.role === "AXMenuBar");
  const tops = [];
  rows.forEach((r, j) => { if (r.parent === bar && /MenuBarItem/.test(r.role)) tops.push(j); });
  for (let p = rows[i].parent; p >= 0; p = rows[p].parent) if (p === tops[0] || p === tops[1]) return true;
  return false;
}

/**
 * 点这一行是不是在关窗口、退出应用（宿主先核对是用户让做的，lib/run.js closeAsked）：按结构认，不看写的字像不像——
 * 直接挂在窗口那一行下面的关闭按钮是 "close"；应用菜单里的「退出 X」（appMenuItem 认出的那一项）、系统标识是退出类的
 * 菜单项（QUIT_IDENTS）是 "quit"；都不是回 null。
 */
export function closeKind(tree, row) {
  if (!row) return null;
  const rows = tree?.rows ?? [];
  if (row.subrole === "AXCloseButton") {
    const parent = rows[row.parent];
    if (parent?.role === "AXWindow") return "close";
  }
  // 系统给菜单项的标识（带 details 读时才有）：强制退出这个应用、「退出并保留窗口」。
  if (/MenuItem/.test(row.role ?? "") && SYSTEM_IDENTS.has(row.ident)) return "system";
  if (/MenuItem/.test(row.role ?? "") && QUIT_IDENTS.has(row.ident)) return "quit";
  if (/MenuItem/.test(row.role ?? "")) {
    const quit = appMenuItem(tree, "退出", "Quit", QUIT_SYSTEM_ITEMS);
    if (quit && (quit === row || (quit.id !== null && quit.id === row.id))) return "quit";
  }
  return null;
}

/** 树里的框：表单（AXSheet）、对话框样子的窗口。 */
const boxRows = (tree) => (tree?.rows ?? []).filter((r) => r.role === "AXSheet" || /^AX(Dialog|SystemDialog)$/.test(r.subrole ?? ""));
/** 认是不是同一个框：窗口只看样子（里面的字会变），表单连字一起看（表单多半没有标题）。 */
const boxPrint = (tree, row) => (row.role === "AXWindow" ? dialogSig(row) : `${dialogSig(row)}|${boxAt(tree, tree.rows.indexOf(row)).text}`);

/**
 * 关窗口、退出以后新弹出来的框（要不要保存这类）：`[{ sig, text, asks }]`（样子 dialogSig、框里的字、有没有能点的按钮）。
 * windowId 是读的哪个窗口；动手前就有的窗口自己是对话框样子（设置、登录窗口）、动手前就弹着的框（known）不算。
 */
function dialogsIn(tree, windowId, known) {
  const old = known.ids.has(String(windowId));
  const wins = (tree?.rows ?? []).filter((r) => r.role === "AXWindow").length;
  return boxRows(tree).filter((row) => !old || !(known.boxes.has(boxPrint(tree, row)) || (row.role === "AXWindow" && wins === 1))).map((row) => {
    const box = boxAt(tree, tree.rows.indexOf(row));
    return { sig: box.sig, text: box.text, asks: box.rows.some((r) => isButton(r) && r.id !== null && !r.flags?.has?.("disabled")) };
  });
}

/** 窗口里有没有一排标签页（浏览器、多标签的编辑器）：⌘W 关的是标签页。 */
function tabbed(tree) {
  return (tree?.rows ?? []).some((r) => /^AX(TabGroup|Tab)$/.test(r.role ?? "") || r.subrole === "AXTabButton");
}
const TABBED = "窗口里有标签页，快捷键关的是标签页";

/** 框的样子：角色、子角色、标题。框换了（不是原来那个）样子就不一样。 */
export function dialogSig(row) {
  return `${row.role}|${row.subrole ?? ""}|${String(row.name ?? "").trim()}`;
}

/** 关窗口、退出时弹出了对话框：停下，不替用户选。 */
const DIALOG_NOTE = "弹出了对话框（可能在问要不要保存），没替用户选；看一下对话框，用户说过保存还是不保存就照做，没说就先问用户";
/** 关窗口后最多等多久看窗口没了。 */
const CLOSE_WAIT_MS = 3000;
/** 点了关闭按钮以后分几段等，每段完了看一眼有没有弹框；都等完还在就换 ⌘W。 */
const CLOSE_LOOKS_MS = [500, 1000, 1500];
/** 菜单、⌘W 关的（后面没有别的办法了）：多等一段。 */
const CLOSE_LAST_MS = [500, 1000, 1500, CLOSE_WAIT_MS];
/** 关掉以后再看多久，应用有没有自己把窗口放回来。 */
const REOPEN_WATCH_MS = 600;
/** 退出后最多等多久看应用不在运行。 */
const QUIT_WAIT_MS = 5000;
/** 按了退出以后先等这么久就看一眼有没有弹框。 */
const QUIT_LOOKS_MS = [1000, 1000, 1500, 2500];
/** 退出时弹着进度（没有能点的按钮）：每次再等这么久，最多多等这么多次。 */
const QUIT_BUSY_MS = 2500;
const QUIT_BUSY_LOOKS = 4;

/**
 * 按了退出以后，等应用不在运行（window 退出、按键退出、菜单里的退出项共用）。最多等 QUIT_WAIT_MS。
 * 应用列表里对得上的（bundle id 或名字）有一份还在运行就是还活着；一份都对不上不下结论，读它的窗口报应用不在了才算退出。
 * @param io - `{ call, sleep, now, appHandle, appInfo: { bundleId, name }, signal }`
 * @param ms - 最多等多久。
 */
export async function appStopped(io, ms = QUIT_WAIT_MS) {
  const { call, sleep, now } = io;
  const info = io.appInfo ?? {};
  const end = now() + ms;
  while (now() < end) {
    await sleep(POLL_MS * 2, io.signal);
    const apps = await call("listApps", {}).catch(() => null);
    if (Array.isArray(apps)) {
      const mine = apps.filter((a) => (info.bundleId && (a.bundleId === info.bundleId || a.identity === info.bundleId)) || (info.name && (a.displayName ?? a.name) === info.name));
      if (mine.some((a) => a.isRunning !== false)) continue;
      if (mine.length) return true;
    }
    const gone = await call("listWindows", { appHandle: io.appHandle }).then(() => false, (error) => /APP_UNAVAILABLE|STALE_APP/i.test(errText(error)));
    if (gone) return true;
  }
  return false;
}
/** 让开时窗口最小缩到多大。 */
const AVOID_MIN = { width: 320, height: 240 };

/** 两个框重叠（差几点的贴边不算）。 */
function overlaps(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 2 && h > 2;
}

function areaNote(area) {
  return area ? `；屏幕可用区域 ${boxText(area)}` : "";
}

/**
 * 标题栏上能按住拖的一点（窗口里的点）：顶上一条（10 点高处），横向挑一个不压着按钮、输入框的位置。
 * 控件位置要读界面时带 details（全局坐标）。span：屏幕横向的范围（screenSpan），只在看得见的那段里挑。找不到回 null。
 */
export function titleGrab(tree, win, span = null) {
  const y = Math.min(10, Math.max(2, Math.floor(win.height / 4)));
  const boxes = (tree?.rows ?? []).filter((r) => r.bounds && r.id !== null && !/^AX(Window|StaticText|Group|Toolbar|Image|Unknown)$/.test(r.role)).map((r) => r.bounds);
  // 只在屏幕上看得见的那段标题栏里挑（窗口一部分在屏幕外时，按在屏幕外的点没有窗口接）。
  const lo = Math.max(win.x, (span?.left ?? -Infinity) + 20);
  const hi = Math.min(win.x + win.width, (span?.right ?? Infinity) - 20);
  if (!(hi - lo > 40)) return null;
  for (const f of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
    const gx = Math.round(lo + (hi - lo) * f);
    const gy = win.y + y;
    if (!boxes.some(([bx, by, bw, bh]) => gx >= bx && gx < bx + bw && gy >= by && gy < by + bh)) return { x: gx - win.x, y };
  }
  return null;
}
