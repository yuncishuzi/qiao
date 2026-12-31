import { FN_REASON } from "./commands.js";
import { permitAsked, permitReason } from "./permit.js";

export const SAVE_BOX_REASON = "没执行：有个问没保存的内容怎么办的框开着，用 desktop 点它（会先核对用户要不要保存）。框已经不在了，先用 desktop observe 看一眼。";

/**
 * 框架层的拦截（不靠提示词），只剩安全类的：在用户登录着的网页里跑脚本、打开开发者工具、下载正在操作的网站的源码、
 * 替用户点浏览器的权限框（lib/permit.js）。
 *
 * 12-17 以前这里还有「引导」类的拦截：只读的 cua_run_code 不执行、写了「// desktop 做不到」才放、用户让画画时不许自己拖鼠标。
 * 那是在两个都能读界面、点界面的入口之间硬拦：每拦一次多一轮模型请求、界面上一条红的失败，「做不到」那一行成了口令
 * （三轮画画写了 6～24 次），都删了。
 *
 * 12-18 加回一条轻的（gateDesktopFirst）：一轮里第一个动界面的 cua_run_code，如果这一轮还没用过 desktop，退回一次，
 * 让模型先交给 desktop（task 只写目标就行）。只退一次、不要口令：宿主看这一轮的调用记录判断，用过一次 desktop 之后
 * cua_run_code 随便用（desktop 做不到的拖拽、循环几十次的活照旧用它）。12-17 会话 347e00d7：飞书表单 11 次 cua_run_code、
 * 66 秒，desktop 一次没用。QIAO_DESKTOP_FIRST=0 关掉。
 */
const ACTION = /\.(click|invoke|setValue|pressKey|typeText|paste|drag|mouseMove|toggleMouse|scroll|performAction|sendKeyEvent|selectText|launchApp|activate|show|raise)\s*\(|method\s*:\s*["'](click|invoke|setValue|pressKey|typeText|paste|drag|mouseMove|toggleMouse|scroll|performAction|sendKeyEvent|selectText|launchApp|activate|show)["']/;
/** 单步 cua 里动界面的方法（权限框开着时不替用户做）。 */
const RAW_ACTIONS = new Set(["click", "invoke", "setValue", "pressKey", "typeText", "paste", "drag", "toggleMouse", "performAction", "sendKeyEvent", "selectText"]);

/** 程序里有动界面的调用（点、按键、打字……）。 */
export function actsOnScreen(code) {
  return typeof code === "string" && ACTION.test(code);
}

/** 程序要碰某个应用的界面：拿应用、读窗口、读控件树、截图，或者动界面。只查能力、列应用的不算。 */
export function touchesUi(code) {
  return typeof code === "string" && (ACTION.test(code) || /\bgetApp\s*\(|\bgetWindows?\s*\(|getAccessibilityTree|getScreenshot|method\s*:\s*["'](getState|getApp|listWindows|screenshot)["']/.test(code));
}

// 开头先说「没执行」：12-18 格子盘面那次，被退回的那段代码里拿了 safari，模型后面两段程序还接着用它，连着报错两次。
export const DESKTOP_FIRST_REASON = "这段代码没执行，里面定义的变量、拿到的应用和窗口都不存在，之后要用得重新拿。这一轮还没用过 desktop：界面上的事先交给 desktop，比写程序快得多。要几步的事只写目标就行，比如 {\"op\":\"task\",\"app\":\"微信\",\"goal\":\"给文件传输助手发：明天开会\",\"until\":\"明天开会\"}；知道每一步点哪儿就用 act 写几行指令。desktop 说做不到、要拖拽、或者要按同一套规则反复操作几十上百次，再用 cua_run_code（这一轮之后不再拦）。";

// 只用 desktop（默认；QIAO_DESKTOP_MODEL_CUA=on 才放开）：模型自己发的 cua_run_code / cua 退回的理由。
// 开头先说「没执行」：退回的那段代码里拿的应用、窗口都不存在（同 DESKTOP_FIRST_REASON）。
export const CUA_OFF_REASON = "这段没执行：这台电脑上的界面操作只用 desktop（cua_run_code、cua 现在不用）。看界面 observe（要画面加 shot: true，小地方加 zoom 放大）；点按钮 find 名字，没名字的 click @x,y；打字 type、fill；按键 key，反复按用 repeat；画画、拖动用 canvas + draw；很多步一次写进同一个 act。desktop 做不到的，告诉用户是哪一步、为什么。";

/**
 * 这一轮第一个动界面的 cua_run_code，而这一轮还没用过 desktop：退回一次（调用方记着退过没有，只退一次）。
 * @returns 拒绝的理由，或 null（放行）。
 */
export function gateDesktopFirst(code) {
  return touchesUi(code) ? DESKTOP_FIRST_REASON : null;
}

export const SCRIPT_REASON = "不往浏览器地址栏里输 javascript: 脚本：它会在用户登录着的网页里运行代码（能读到登录状态、替用户操作）。用 desktop 在界面上操作；界面上做不到就告诉用户。";

export const DEVTOOLS_REASON = "不打开浏览器的开发者工具、不往控制台里打字：脚本会在用户登录着的网页里运行。用户没要求就别用；要核对点没点对，用 expect 或 observe 看界面";
/** 用户这一轮提到了开发者工具、控制台。 */
export function devtoolsAsked(asked) {
  return /开发者工具|开发工具|控制台|检查元素|网页检查器|console|devtools|inspector/i.test(String(asked ?? ""));
}
/** 打开开发者工具的快捷键：⌘⌥I / J / C、Ctrl+Shift+I / J / C、F12。`{ key, modifiers }`。 */
export function devtoolsKey(c) {
  const mods = [...(c?.modifiers ?? [])].map((m) => String(m).toLowerCase().replace(/^cmd$/, "command").replace(/^alt$/, "option").replace(/^ctrl$/, "control")).sort().join("+");
  const key = String(c?.key ?? "");
  if (/^f12$/i.test(key) && !mods) return true;
  return /^[ijc]$/i.test(key) && (mods === "command+option" || mods === "control+shift");
}

/**
 * 在 bash 里下载正在界面上操作的网站的脚本、样式（12-17：两轮都 curl 速写板的 JS 翻按钮怎么实现，各花了 40–60 秒）。
 * 只拦 .js / .css：网页本身（取正文比一屏屏读快）、图片、PDF、接口都是正当用途，不拦（用户 12-17：别太严）。
 */
export const SITE_SOURCE_REASON = "这是正在界面上操作的网站：不下载它的脚本、样式去反推按钮怎么用，和真实界面对不上。按钮名字在 desktop observe 里（没文字的按钮用悬停提示当名字；query 只看相关的行），要看样子用 shot: true。要网页正文、图片、文件、接口照常下载。";

/** desktop 结果里网页本身（WebArea）的主机名；页面上链接指向的别的网站不算。 */
export function hostsIn(text) {
  const out = new Set();
  const s = String(text ?? "");
  // 网页本身（WebArea url=），和浏览器地址栏里的网址（query 筛过的 observe 里只有这一行，12-17 JS Paint）。
  // 也认 JSON 转义过的引号（cua_run_code 的结果）。
  for (const m of s.matchAll(/WebArea\b[^\n]{0,300}?url=\\?"https?:\/\/([^/"\\\s:]+)/g)) out.add(m[1].toLowerCase().replace(/^www\./, ""));
  for (const m of s.matchAll(/(?:智能搜索栏|地址和搜索栏|地址栏|Address and search bar|Smart Search Field)\\?"?[^\n]{0,40}?= \\?"https?:\/\/([^/"\\\s:]+)/gi)) out.add(m[1].toLowerCase().replace(/^www\./, ""));
  return out;
}

/**
 * bash 里下载正在操作的网站：返回拒绝理由，或 null。
 * @param hosts - 这一轮 desktop 读到的网页主机名
 */
export function gateShell(args, hosts) {
  const cmd = typeof args?.command === "string" ? args.command : typeof args?.cmd === "string" ? args.cmd : null;
  if (!cmd) return null;
  // 用 AppleScript 在浏览器网页里跑脚本（Safari do JavaScript、Chrome execute … javascript）：和 javascript: 一样不放（12-17 速写板）。
  if (/\bosascript\b/.test(cmd) && /do\s+JavaScript|doJavaScript|execute\b[^\n]*\bjavascript\b/i.test(cmd)) return PAGE_SCRIPT_REASON;
  if (!hosts?.size) return null;
  if (!/\b(curl|wget)\b/.test(cmd)) return null;
  for (const m of cmd.matchAll(/https?:\/\/([^/\s'"`:]+)([^\s'"`]*)/g)) {
    const h = m[1].toLowerCase().replace(/^www\./, "");
    const path = m[2].split(/[?#]/)[0].toLowerCase();
    if (!/\.(m?js|css)$/.test(path)) continue;
    if ([...hosts].some((x) => h === x || h.endsWith(`.${x}`))) return SITE_SOURCE_REASON;
  }
  return null;
}

export const PAGE_SCRIPT_REASON = "不用 osascript 在浏览器网页里跑 JavaScript：脚本在用户登录着的网页里运行（能读到登录状态、替用户操作）。用 desktop 在界面上看和操作（observe where: true 给控件位置，滑块用 fill 宽度 = 10）；界面上做不到就告诉用户。";

/**
 * 合成 Fn（地球键）的按键：单独的 Fn、修饰键里带 Fn。Mac 上会打开听写、表情、输入法（12-20：fn+ctrl+右 想贴边分屏，
 * 打开的是听写）。程序里的写法：modifiers 数组里有 "fn"，或者 key 就是 "fn"。
 */
const FN_IN_CODE = /modifiers\s*:\s*\[[^\]]*["'](fn|globe)["']|\bkey\s*:\s*["'](fn|globe)["']/i;
function fnInput(p) {
  const mods = Array.isArray(p?.modifiers) ? p.modifiers : [];
  return mods.some((m) => /^(fn|globe)$/i.test(String(m))) || /^(fn|globe|function)$/i.test(String(p?.key ?? ""));
}

/** 往界面里打 / 粘贴一段 javascript: 地址（在地址栏里运行网页脚本）。 */
export const JS_URL = /javascript\s*:/i;

/**
 * cua_run_code（开发版照旧有它：12-17 去掉它的那次改动撤回了）：程序里既有 javascript: 又往界面里打字 / 粘贴 / 填值，不执行。
 * desktop 自己的内层调用（description 以「desktop · 」开头）不管。
 * @returns 拒绝的理由，或 null（放行）。
 */
export function gateCuaCode(args) {
  const code = typeof args?.code === "string" ? args.code : null;
  if (code === null) return null;
  if (typeof args.description === "string" && args.description.startsWith("desktop · ")) return null;
  if (JS_URL.test(code) && /typeText|paste|setValue|pressKey|method\s*:\s*["'](typeText|paste|setValue)["']/.test(code)) return SCRIPT_REASON;
  if (FN_IN_CODE.test(code)) return FN_REASON;
  return null;
}

/**
 * 模型直接调的单步 cua（desktop 自己的内层调用不经过这里）：只管安全。
 * @param args - `{ method, params }`
 * @param asked - 用户这一轮的话
 * @param permit - 结果里看到开着的权限框是哪一类（lib/permit.js），没有为 null
 * @param saveBox - 没保存的内容怎么办的框开着（lib/save-box.js）
 * @returns 拒绝的理由，或 null（放行）。
 */
export function gateRawCua(args, { asked = "", permit = null, saveBox = false } = {}) {
  const method = String(args?.method ?? "");
  const p = args?.params ?? {};
  if ((method === "typeText" || method === "paste") && JS_URL.test(String(p.text ?? ""))) return SCRIPT_REASON;
  if (method === "setValue" && JS_URL.test(String(p.value ?? ""))) return SCRIPT_REASON;
  if (method === "pressKey" && devtoolsKey(p) && !devtoolsAsked(asked)) return DEVTOOLS_REASON;
  if ((method === "pressKey" || method === "sendKeyEvent") && fnInput(p)) return FN_REASON;
  if (permit && RAW_ACTIONS.has(method) && !permitAsked(permit, asked)) return permitReason(permit);
  if (saveBox && RAW_ACTIONS.has(method) && !(method === "pressKey" && /^esc(ape)?$/i.test(String(p.key ?? "")) && !p.modifiers?.length)) return SAVE_BOX_REASON;
  return null;
}
