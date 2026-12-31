/**
 * desktop 工具的逐行指令（设计稿 kb 2026-12-17-qiao-cua-fast-design.md §5）。一行一条，控件名照界面上的原文写。
 *
 *   find 保存               找到叫「保存」的控件，执行它的默认动作（后台，不动鼠标）
 *   find 保存 [2]           同名的第 2 个（从上往下数）
 *   find #37                最近一次观察里的 #37
 *   doubleclick 看板 / doubleclick @48,97  双击（打开看板、文件这类）
 *   click @48,97            点这个位置：截图上的像素（lib/coords.js；开关关着时是窗口里的点），observe where: true 给的「@x,y」
 *                           也是；控件树里没有的按钮，网页画布画出来的工具栏
 *   click @48,97 放大图      放大图（observe zoom）上量的位置，宿主换回窗口里
 *   fill 名称 = 北京         填值，读回核对
 *   check 提醒 / uncheck 提醒  勾选到想要的状态，已经是了就不动
 *   menu 文件 > 导出…        走菜单栏
 *   key cmd+s               按键（cmd/ctrl/option/shift 加 + 号；不按 Fn）
 *   type 文字               在当前焦点处打字
 *   paste 文字              经粘贴送一段文字
 *   submit 发送             提交类按钮：同一个按钮一次调用里只提交一回，10 秒内不重复提交（框里的值和上次提交时一样的
 *                           25 秒内不重复）；点之前把这一批填过、勾过的框再读一遍，有一项对不上就不点
 *   expect 已保存           界面上要出现这段文字（默认等 3 秒）
 *   wait 加载完成 8s         等这段文字出现；`wait gone 正在加载 8s` 等它消失；`wait 1s` / `wait 500ms` 只停一会儿（最多 5 秒）；时长写 s、ms、秒、毫秒都行
 *   refresh                 重新读一遍窗口，停在这里，把界面发回来
 *   canvas / canvas #12     选画布（不写编号就自动找）；之后这个应用里的点击用真实鼠标（网页画板不认后台点击）
 *   drag @10,20 to @80,20   用真实鼠标从这一点按住拖到那一点再松开（拖列宽分隔线、滑块；坐标和 click 一样）
 *   draw line 10,10 90,10    在画布上画（坐标和 click 一样是截图上的像素；开关关着时按画布左上角算的点，见 draw.js），用真实鼠标
 *   repeat key down|left|right|up until 游戏结束 120s
 *                           宿主自己反复做：几个动作按顺序试，哪个让界面变了就算一步；出现 until 的字、
 *                           哪个都不让界面变了、或到时间就停（默认 30 秒，最多 480）。只能反复按键、点，不反复打字、提交、
 *                           回车、删除、组合键，不点发送、提交、支付、删除这类按钮，不点位置
 *   window 右半 / window 铺满 / window 移到 100 80 / window 大小 1200 800
 *                           摆放当前窗口（贴左半、右半、上半、下半、铺满、居中、最小化、全屏、退出全屏、移动、改大小），
 *                           做完读回位置核对（lib/window.js）
 *   window 前台 / window 关闭 / window 隐藏 / window 退出 / window 让开 应用名
 *                           调到前台；只关这个窗口；隐藏整个应用；完全退出应用（弹出要不要保存就停下）；
 *                           挪开这个窗口、不再挡住那个应用的窗口
 *   table 金额 > 100; sum 金额  读窗口里的表格，按条件筛、排、算（只读，lib/table.js parseTableLine）
 *   skip 5 if 会话 = 张三   当前打开的会话（窗口标题、聊天区顶部的会话名、「发送给 张三」输入框）和「张三」完全一样，
 *                           就跳过下面 5 行（搜索、进会话那几行），直接往下打字发送；名字只是相近（「张三丰」）照旧搜。
 *                           宿主读界面判断（lib/recipes.js inChat），不让模型自己判断。聊天类做法用它
 *
 * 纯函数。被截断的最后半行（流式时）由调用方先丢掉，这里只认完整的行。
 */

import { parseDraw } from "./draw.js";
import { parseWindow } from "./window.js";
import { parseTableLine } from "./table.js";

export const VERBS = ["find", "click", "rightclick", "doubleclick", "fill", "check", "uncheck", "menu", "key", "type", "paste", "submit", "expect", "wait", "refresh", "canvas", "draw", "drag", "scroll", "repeat", "skip", "window", "table"];

/** 改界面的指令（执行后界面要重新读）。 */
/** repeat 最多做几秒：比工具的 600 秒超时短。 */
export const REPEAT_MAX_S = 480;
/** scroll：「一点」是几屏、一行最多几屏、中文方向。 */
export const SCROLL_LITTLE = 0.3;
export const SCROLL_MAX = 10;
const SCROLL_DIR = { 上: "up", 下: "down", 左: "left", 右: "right", 到顶: "top", 到底: "bottom" };
/** repeat 不反复点的按钮：发出去、交出去、删东西的。 */
export const REPEAT_RISKY = /发送|提交|确认|支付|付款|下单|发布|删除|移除|清空|卸载|注销|退出登录|send|submit|post|pay|delete|remove|erase|uninstall|sign ?out|log ?out/i;
export const MUTATING = new Set(["find", "click", "rightclick", "doubleclick", "fill", "check", "uncheck", "menu", "key", "type", "paste", "submit", "repeat", "window", "drag", "scroll"]);

const NTH = /\s*\[(\d{1,3})\]\s*$/;
// 时长：「8s」「0.5s」「500ms」「500毫秒」「2秒」（12-21：模型写「wait 500ms」被当成等「500ms」这几个字，白等 10 秒还报 ✗）。
const DURATION = "(\\d{1,5}(?:\\.\\d+)?)\\s*(ms|毫秒|s|秒)";
const SECONDS = new RegExp(`\\s+${DURATION}$`, "i");
const ONLY_DURATION = new RegExp(`^${DURATION}$`, "i");
/** 时长写法换成秒。 */
const toSeconds = (n, unit) => Number(n) / (/^(?:ms|毫秒)$/i.test(unit) ? 1000 : 1);

/** 控件目标：`#37`、`保存`、`保存 [2]`。 */
export function parseTarget(text) {
  let t = String(text ?? "").trim();
  if (!t) return null;
  const ref = /^#(\S+)$/.exec(t);
  if (ref) return { ref: ref[1] };
  let nth = null; // 没写 [n] 时是 null；写了 [1] 就是明确要第一个
  const m = NTH.exec(t);
  if (m) {
    nth = Number(m[1]);
    t = t.slice(0, m.index).trim();
  }
  // 「保存」这样带书名号/引号的，去掉外层。
  const quoted = /^[「“"'『](.+)[」”"'』]$/.exec(t);
  if (quoted) t = quoted[1];
  return t ? { name: t, nth } : null;
}

/** 一行 → 指令；认不出 → `{ error }`。空行、`//` 开头的注释 → null。 */
export function parseLine(line) {
  const raw = String(line ?? "").trim();
  if (!raw || raw.startsWith("//")) return null;
  const sp = raw.search(/\s/);
  const verb = (sp < 0 ? raw : raw.slice(0, sp)).toLowerCase();
  const rest = sp < 0 ? "" : raw.slice(sp + 1).trim();
  const bad = (why) => ({ raw, error: why });
  switch (verb) {
    // 双击：当成 click 加 double（打开无边记的看板、访达里的文件；12-17 模型为了双击转去 cua 试了 50 秒）。
    case "rightclick":
    case "doubleclick":
    case "dblclick": {
      const one = parseLine(`click ${rest}`);
      return one.error ? { ...one, raw, error: one.error.replace(/^click/, verb) } : { ...one, raw, ...(verb === "rightclick" ? { right: true } : { double: true }) };
    }
    case "find":
    case "click":
    case "submit": {
      let again = false;
      let r = rest;
      if (verb === "submit" && /^again\s+/i.test(r)) {
        again = true;
        r = r.replace(/^again\s+/i, "");
      }
      // 点一个位置（截图上的像素，左上角 0,0；开关关着时是窗口里的点）：Photopea 这类网页工具栏是画在画布里的，控件树里没有
      // （12-17 r38：模型写了 click 47,97，被当成名字找不到，转去用 cua 点）。
      // 不带 @ 的「1,000」可能是控件名（千分位）：只给 click，而且先按名字找（run.js），find 要写 @。
      // 后面写「放大图」：位置是在放大图上量的，宿主换回去（12-18，模型不用自己除倍数、加起点）；写「截图」「整张截图」：
      // 就是整张截图上的（放大过以后被问是哪张时，模型会这么补一句，12-18 对照实验）。
      const at = /^(@)?\s*(\d+(?:\.\d+)?)\s*[,，]\s*(\d+(?:\.\d+)?)(?:\s*[（(]?\s*(?:在)?(放大图|整张截图|截图)(?:上|里)?\s*[)）]?)?$/.exec(r);
      if (at && (at[1] || verb === "click") && verb !== "submit") {
        return { raw, verb: "click", point: [Number(at[2]), Number(at[3])], ...(at[4] === "放大图" ? { onZoom: true } : at[4] ? { onShot: true } : {}), target: at[1] ? { name: `@${at[2]},${at[3]}` } : parseTarget(r), ...(at[1] ? {} : { bare: true }) };
      }
      const target = parseTarget(r);
      if (!target) return bad(`${verb} 后面要写控件名`);
      return { raw, verb, target, ...(again ? { again } : {}) };
    }
    case "fill": {
      const eq = rest.indexOf("=");
      if (eq < 0) return bad("fill 要写成「fill 名称 = 值」");
      const target = parseTarget(rest.slice(0, eq));
      if (!target) return bad("fill 的等号前要写控件名");
      let value = rest.slice(eq + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      return { raw, verb, target, value: unescapeValue(value) };
    }
    case "check":
    case "uncheck": {
      const target = parseTarget(rest);
      if (!target) return bad(`${verb} 后面要写控件名`);
      return { raw, verb, target };
    }
    case "menu": {
      const path = rest.split(/\s*(?:>|›|→)\s*/).map((s) => s.trim()).filter(Boolean);
      if (path.length < 2) return bad("menu 要写成「menu 文件 > 导出」，至少两级");
      return { raw, verb, path };
    }
    case "key": {
      // 「key left down right」：一行写了几个键，以前当成一个叫这名字的键交给系统，到执行时才报错（12-18 格子盘面）。
      if (/\s/.test(rest.replace(/\s*\+\s*/g, "+"))) return bad("key 一行写一个键或一个组合键（key cmd+s）：要依次按几个键就写几行 key；反复按几个键用 repeat key down|left|right|up 30s");
      const combo = parseKey(rest);
      if (!combo) return bad("key 要写成「key cmd+s」「key return」这样");
      // fn+delete、fn+方向换成键盘上对应的键；别的 Fn 组合不按。
      const plain = fnMapped(combo);
      if (!plain) return bad(FN_REASON);
      return { raw, verb, ...plain };
    }
    case "window": {
      const w = parseWindow(rest);
      if (w.error) return bad(w.error);
      return { raw, verb, ...w };
    }
    case "table": {
      try {
        return { raw, verb, spec: parseTableLine(rest) };
      } catch (error) {
        return bad(error.message);
      }
    }
    case "type":
    case "paste": {
      if (!rest) return bad(`${verb} 后面要写文字`);
      return { raw, verb, text: unescapeValue(rest) };
    }
    case "expect":
    case "wait": {
      let r = rest;
      let gone = false;
      if (/^gone\s+/i.test(r)) {
        gone = true;
        r = r.replace(/^gone\s+/i, "");
      }
      let seconds = verb === "expect" ? 3 : 10;
      // 「wait 1s」「wait 500ms」：只停一会儿（等搜索结果出来这类），最多 5 秒。
      const only = ONLY_DURATION.exec(r.trim());
      if (only && verb === "wait" && !gone) return { raw, verb, text: "", gone: false, seconds: Math.min(5, toSeconds(only[1], only[2])), pause: true };
      if (only) return bad(`${verb}${gone ? " gone" : ""} 后面要先写界面上的一段文字，再写时长，比如「${verb}${gone ? " gone 正在加载" : " 已保存"} ${r.trim()}」；要等的字本身是时长时加引号，比如「${verb}${gone ? " gone" : ""} 「${r.trim()}」」`);
      const s = SECONDS.exec(r);
      if (s) {
        seconds = Math.min(60, toSeconds(s[1], s[2]));
        r = r.slice(0, s.index);
      }
      r = r.trim().replace(/^[「“"]|[」”"]$/g, "");
      if (!r) return bad(`${verb} 后面要写界面上的一段文字`);
      return { raw, verb, text: r, gone, seconds };
    }
    case "refresh":
    case "observe":
    case "look":
      return { raw, verb: "refresh" };
    case "canvas": {
      if (!rest) return { raw, verb, target: null };
      if (/^window$/i.test(rest)) return { raw, verb, target: null, window: true };
      const target = parseTarget(rest);
      if (!target) return bad("canvas 后面写 #编号、名字或 window，不写就自动找");
      return { raw, verb, target };
    }
    case "repeat": {
      // 玩游戏一直按方向键、翻页找东西（12-18：格子盘面每一步都回大模型，约 9.5 秒一步）：宿主自己循环，不问模型。
      let r = rest;
      let seconds = 30;
      const s = /(?:^|\s+)(\d{1,3}(?:\.\d+)?)s$/i.exec(r);
      if (s) {
        // 比工具的 600 秒超时短：到时间也能把结果交回去。
        seconds = Math.max(1, Math.min(REPEAT_MAX_S, Number(s[1])));
        r = r.slice(0, s.index);
      }
      let until = "";
      const u = /(?:^|\s+)until\s+(.+)$/i.exec(r);
      if (u) {
        until = u[1].trim().replace(/^[「“"]|[」”"]$/g, "");
        r = r.slice(0, u.index);
      }
      r = r.trim();
      if (!r) return bad("repeat 后面写要反复做的动作，比如「repeat key down|left|right|up until 游戏结束 120s」");
      if (/(?:^|\s)until$/i.test(r)) return bad("repeat 的 until 后面写要等出现的字，比如「repeat key down until 没有更多了 120s」");
      // 「key down|left|right」：几个键按顺序试；别的动作用「 | 」隔开：「repeat find 下一页 until 订单 60s」。
      // 用空格隔开也算（「repeat key left down right」，12-18 格子盘面上模型这样写，以前当成一个键，按不出来）：每个都得是认得的键。
      const keys = /^key\s+(\S+(?:\|\S+)+)$/i.exec(r);
      const spaced = !keys && /^key\s+\S+(?:\s+\S+)+$/i.test(r) ? r.split(/\s+/).slice(1) : null;
      const alts = keys ? keys[1].split("|").map((k) => `key ${k}`)
        : spaced?.every(isKeyName) ? spaced.map((k) => `key ${k}`) : r.split(/\s+\|\s+/);
      const steps = [];
      for (const a of alts) {
        const one = parseLine(a);
        if (!one || one.error) return bad(`repeat 里的「${a}」：${one?.error ?? "是空的"}`);
        if (!/^(key|find|click)$/.test(one.verb)) return bad("repeat 只能反复按键、点（key、find、click、doubleclick），不反复打字、填写、提交");
        // 反复做的东西不能发出去、删东西（12-18 审查）：回车、删除键、组合键不反复按；发送、提交、支付、删除这类按钮不反复点。
        if (one.verb === "key" && (/^(return|delete|forwarddelete)$/.test(one.key) || one.modifiers.some((m) => m !== "shift"))) {
          return bad("repeat 不反复按回车、删除键，也不按带 cmd / ctrl / option 的组合键（会发出去、删东西）：要按就一次一次用 act 写");
        }
        if (one.verb !== "key" && one.point) return bad("repeat 不反复点位置（@x,y）：看不出点的是什么，用控件的名字或编号");
        if (one.verb !== "key" && REPEAT_RISKY.test(one.target?.name ?? "")) return bad("repeat 不反复点发送、提交、支付、删除这类按钮：要点就一次一次用 act 写");
        steps.push(one);
      }
      return { raw, verb, steps, until, seconds };
    }
    case "skip": {
      // 已经在要找的会话里就不再搜一遍（12-20 用户：当前会话就是目标，还是先搜索再进来，白多一步）。
      const m = /^(\d{1,2})\s+if\s+(?:会话|chat)\s*=\s*(.+)$/i.exec(rest);
      if (!m) return bad("skip 要写成「skip 5 if 会话 = 张三」：当前会话已经是张三，就跳过下面 5 行");
      const count = Number(m[1]);
      const chat = m[2].trim().replace(/^[「“"]|[」”"]$/g, "").trim();
      if (count < 1 || !chat) return bad("skip 要跳过至少 1 行，等号后面写会话名");
      return { raw, verb, count, chat };
    }
    case "drag": {
      // 拖动（12-21 Excel 调列宽想拖列边，写了 drag 被当成不认识）：两点都和 click @x,y 一样。
      // 模型也会写成 from {"x":82,"y":176} to {"x":140,"y":176}：先换成 @82,176。
      const r = rest.replace(/\{\s*"?x"?\s*:\s*(\d+(?:\.\d+)?)\s*,\s*"?y"?\s*:\s*(\d+(?:\.\d+)?)\s*\}/gi, "@$1,$2");
      const m = /^(?:from\s+)?@?\s*(\d+(?:\.\d+)?)\s*[,，]\s*(\d+(?:\.\d+)?)\s*(?:to|到|->|→)\s*@?\s*(\d+(?:\.\d+)?)\s*[,，]\s*(\d+(?:\.\d+)?)(?:\s*[（(]?\s*(?:在)?(放大图|整张截图|截图)(?:上|里)?\s*[)）]?)?$/i.exec(r.trim());
      if (!m) return bad("drag 要写成「drag @x1,y1 to @x2,y2」：从这一点按住拖到那一点再松开，位置和 click @x,y 一样");
      const [x1, y1, x2, y2] = [m[1], m[2], m[3], m[4]].map(Number);
      return { raw, verb, from: [x1, y1], to: [x2, y2], ...(m[5] === "放大图" ? { onZoom: true } : m[5] ? { onShot: true } : {}) };
    }
    case "scroll": {
      // 滚轮（用户 12-22：「滚轮不能用吗」）：方向、多少屏（一点 = SCROLL_LITTLE 屏，不写是一屏），@x,y 是滚哪一块（不写是窗口中间）。
      const m = /^(up|down|left|right|top|bottom|上|下|左|右|到顶|到底)(?:\s+(一点|little|\d{1,2}(?:\.\d+)?))?(?:\s+@\s*(\d+(?:\.\d+)?)\s*[,，]\s*(\d+(?:\.\d+)?))?$/i.exec(rest);
      if (!m) return bad("scroll 要写成「scroll down」「scroll up 一点」「scroll down 3」（3 屏）「scroll bottom」，要滚窗口里的某一块在后面加 @x,y");
      const dir = SCROLL_DIR[m[1].toLowerCase()] ?? m[1].toLowerCase();
      const screens = !m[2] ? 1 : /^\d/.test(m[2]) ? Number(m[2]) : SCROLL_LITTLE;
      if (!(screens > 0 && screens <= SCROLL_MAX)) return bad(`scroll 后面的屏数要大于 0、最多 ${SCROLL_MAX}；一直翻到头写 scroll bottom 或 scroll top`);
      return { raw, verb, dir, screens, ...(m[3] ? { point: [Number(m[3]), Number(m[4])] } : {}) };
    }
    case "draw": {
      const out = parseDraw(rest);
      if (out.error) return bad(out.error);
      return { raw, verb, shape: out.shape, strokes: out.strokes };
    }
    default:
      return bad(`不认识「${verb}」；能用的有：${VERBS.join(" ")}`);
  }
}

/** 多行 → 指令数组；有认不出的行就整批不执行（返回 errors），免得只做一半。 */
export function parseScript(text) {
  const commands = [];
  const errors = [];
  String(text ?? "").split(/\r?\n/).forEach((line, i) => {
    // 「key left left down」：一行写了几个认得的键，就依次按（省得退回去重写一次）。
    const several = /^\s*key\s+(\S+(?:\s+\S+)+)\s*$/i.exec(line)?.[1].split(/\s+/);
    if (several?.every(isKeyName)) {
      for (const k of several) commands.push(parseLine(`key ${k}`));
      return;
    }
    const c = parseLine(line);
    if (c === null) return;
    if (c.error) errors.push(`第 ${i + 1} 行「${c.raw}」：${c.error}`);
    else commands.push(c);
  });
  return { commands, errors };
}

/** `\n` `\t` 在值里写成转义（一行一条指令，值里不能真的换行）。 */
function unescapeValue(s) {
  return s.replace(/\\(n|t|\\)/g, (_m, c) => (c === "n" ? "\n" : c === "t" ? "\t" : "\\"));
}

const MOD = {
  cmd: "command", command: "command", "⌘": "command",
  ctrl: "control", control: "control", "⌃": "control",
  opt: "option", option: "option", alt: "option", "⌥": "option",
  shift: "shift", "⇧": "shift",
  fn: "fn",
  globe: "fn",
  win: "win",
};

/**
 * 不合成 Fn（地球键）：Mac 上单独的 Fn、带 Fn 的组合会触发听写、表情、输入法这类系统功能（12-20：fn+ctrl+右 想贴边分屏，
 * 打开的是听写的「开始说话」）。键盘上本来就有对应键的几个（fn+delete 是向后删除，fn+方向是 Home/End/翻页）宿主换成那个键；
 * 其余不按，摆窗口有 window 指令。
 */
export const FN_REASON = "不按 Fn（地球键）组合：会打开听写等系统功能。摆窗口用 window 指令";

/** fn+这个键 = 键盘上的哪个键。 */
const FN_KEYS = { delete: "forwarddelete", left: "home", right: "end", up: "pageup", down: "pagedown" };

/** 这个按键带 Fn（或者就是 Fn 本身）。 */
export function fnKey(combo) {
  return Boolean(combo) && ((combo.modifiers ?? []).some((m) => String(m).toLowerCase() === "fn") || /^(fn|globe|function)$/i.test(String(combo.key ?? "")));
}

/** fn+delete、fn+方向：换成对应的键（去掉 fn）。不带 Fn 的原样回；换不了回 null。 */
export function fnMapped(combo) {
  if (!fnKey(combo)) return combo;
  const key = FN_KEYS[String(combo.key ?? "").toLowerCase()];
  const rest = (combo.modifiers ?? []).filter((m) => String(m).toLowerCase() !== "fn");
  // 只换 fn+键、fn+shift+键（选到行首、行尾）：再带 ctrl、cmd 的多半是想用系统功能（fn+ctrl+方向是贴边分屏），不猜。
  if (!key || rest.some((m) => m !== "shift")) return null;
  return { key, modifiers: rest };
}

const KEY_ALIAS = {
  enter: "return", esc: "escape", del: "delete", backspace: "delete", pgup: "pageup", pgdn: "pagedown", "空格": "space", "回车": "return",
  page_up: "pageup", page_down: "pagedown", arrowleft: "left", arrowright: "right", arrowup: "up", arrowdown: "down",
  // 标点键的名字（12-21 实测：模型写 cmd+bracketleft 想返回上一页，驱动只认 [ 这样的符号）：换成键盘上那个符号。
  bracketleft: "[", leftbracket: "[", openbracket: "[", lbracket: "[", "【": "[",
  bracketright: "]", rightbracket: "]", closebracket: "]", rbracket: "]", "】": "]",
  comma: ",", "，": ",", period: ".", dot: ".", fullstop: ".", "。": ".", slash: "/", backslash: "\\",
  minus: "-", hyphen: "-", dash: "-", equal: "=", equals: "=", semicolon: ";", "；": ";",
  quote: "'", apostrophe: "'", singlequote: "'", grave: "`", backquote: "`", backtick: "`",
};

const NAMED_KEYS = new Set(["return", "tab", "space", "delete", "forwarddelete", "escape", "left", "right", "up", "down", "home", "end", "pageup", "pagedown"]);

/** 驱动认的有名字的键（写错时报相近的写法用；单个字母、数字、标点直接写那个字）。 */
const KEY_NAMES = [...NAMED_KEYS, ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`), ...Object.keys(KEY_ALIAS).filter((k) => /^[a-z_]+$/.test(k))];

/** 两个短字符串差几个字（编辑距离）。 */
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/**
 * 键名认不出（驱动报 Unknown key name）时给模型的话：不带驱动原话，列几个相近的写法。
 */
export function unknownKeyNote(name) {
  const n = String(name ?? "").toLowerCase().replace(/[^a-z0-9_]/g, "");
  const near = n ? KEY_NAMES.map((k) => [k, k.startsWith(n) || n.startsWith(k) ? 0 : editDistance(n, k)]).filter(([, d]) => d <= Math.max(2, Math.floor(n.length / 3))).sort((a, b) => a[1] - b[1]).map(([k]) => k) : [];
  const shown = [...new Set(near.map((k) => KEY_ALIAS[k] ?? k))].slice(0, 4);
  return `不认识「${name}」这个键名，没按${shown.length ? `。相近的写法：${shown.map((k) => `key ${k}`).join("、")}` : ""}。有名字的键写 return、tab、escape、delete、left、f5 这样；字母、数字、标点直接写那个字（key cmd+[、key cmd+,）`;
}

/**
 * 一行写了几个键时，每个都得是这种才拆开按：return、left、f5 这类有名字的键，或者带修饰的组合（cmd+c）。
 * 不带修饰的单个字符不算（12-18 复审：「key backspace 3」是想按 3 次，拆开会多打一个 3；「repeat key left 2」会反复打 2）。
 */
export function isKeyName(text) {
  const c = parseKey(text);
  if (!c) return false;
  return NAMED_KEYS.has(c.key) || /^f([1-9]|1\d|20)$/.test(c.key) || (c.modifiers.length > 0 && Array.from(c.key).length === 1);
}

/** `cmd+shift+s` → { key: "s", modifiers: ["command","shift"] }。 */
export function parseKey(text) {
  const parts = String(text ?? "").trim().split("+").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const last = parts.pop();
  const modifiers = [];
  for (const p of parts) {
    const m = MOD[p.toLowerCase()];
    if (!m) return null;
    if (!modifiers.includes(m)) modifiers.push(m);
  }
  const lower = last.toLowerCase();
  const key = KEY_ALIAS[lower] ?? (last.length === 1 ? lower : lower);
  return { key, modifiers };
}

/**
 * apply 的结构化参数 → 指令（设计稿 §5）：菜单 → 字段 → 勾选 → 提交 → 回执。
 * @param spec - { menu?: "文件 > 导出", fields?: { 名称: 值 }, checks?: { 提醒: true }, submit?: "保存", expect?: "已保存" }
 */
export function compileApply(spec = {}) {
  const lines = [];
  if (spec.menu) lines.push(`menu ${spec.menu}`);
  for (const [name, value] of Object.entries(spec.fields ?? {})) {
    lines.push(`fill ${name} = ${String(value).replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\t/g, "\\t")}`);
  }
  for (const [name, on] of Object.entries(spec.checks ?? {})) lines.push(`${on ? "check" : "uncheck"} ${name}`);
  if (spec.submit) lines.push(`submit ${spec.submit}`);
  if (spec.expect) lines.push(`expect ${spec.expect}`);
  return lines.join("\n");
}
