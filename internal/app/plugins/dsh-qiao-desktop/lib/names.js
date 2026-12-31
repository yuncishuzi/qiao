/**
 * names.js — 语音转出来的字里，读音和已知名字一样、字却不一样的片段。
 *
 * 12-20 实测：说「星辰数字工作群」，转出来「星晨数字工作群」，模型先拿「星晨」搜，没搜到再改成「星辰」，多走一轮约 4 秒。
 *
 * 名字有两种来源，处理不一样（复审 r5 2：用户说「王建国」，转对了，屏幕上只有「汪建国」，不能悄悄改成汪建国，消息会发错人）：
 *   - 装了的应用的名字：直接换（fixNames）。拿来开应用，换错了也只是开错应用，看得见、能撤；
 *   - 屏幕上读到的名字（多是人名、群名）：不改原话，只给模型附一句「可能是」（maybeNames → hintOf），模型自己找、自己定。
 *
 *   const r = fixNames("打开无边际画个流程图", ["无边记"]);                 // → { text: "打开无边记画个流程图", changed: 1, spans: 1 }
 *   const m = maybeNames("找到星晨数字工作群", ["星辰数字日常工作群"]);     // → [{ heard: "星晨数字", names: ["星辰数字日常工作群"] }]
 *   hearing = withNames(createHearing(), { names: () => 应用名, screen: () => 屏幕上的名字, log }); // 只包语音转字
 *
 * 已知名字：整个名字（至少 2 个汉字），名字长的再拆出 4 个字以上的连续片段（说的常常是名字的一段：「星辰数字工作群」对「星辰数字日常工作群」）。
 *
 * 只在把握大时才算像：
 *   - 每个不一样的字读音完全一样；或者整段里只有一处是常见的口音混淆（平翘舌 z/zh、c/ch、s/sh，前后鼻音 an/ang、en/eng、in/ing，n/l），
 *     而且有口音混淆的段至少 4 个字；
 *   - 不一样的字不多：2～5 个字的段只差 1 个字，再长的最多差三分之一；转出来是虚词、代词（的、了、我……）的字不算；
 *     2 个字的名字不拿来比（常用词撞上的比真听错的多），3 个字的只比每个字最常用的读音；
 *   - 同一处有两个名字给出不同的字：都不算。
 *
 * 原话不动的地方（换也不换，「可能是」也不附）：
 *   - 转出来的字本身就是一个已知名字（或名字的一段），应用名、屏幕上的名字都算；
 *   - 看得出来是一个完整人名：3 个字、第一个字是常见的姓（「王建国」）。人名同音的多，听对了被换掉就是发错人；
 *   - 要发出去的内容（bodyFrom）：「发」「说」「回」「写」「告诉」这类动作后面的字，冒号、引号后面的字。动作后面紧跟「到」「给」这类
 *     方向的（「发到某某群」「说给某某听」）后面还是对象，不算内容。只认这几个结构记号，拿不准的地方当内容（宁可不换）。
 *
 * 纯函数（屏幕名字的那份小缓存除外），不碰 dsh。
 */

import { PINYIN } from "./pinyin-table.js";
import { appCode } from "./stage-apps.js";

/** 字 → 读音（不带声调，可能不止一个）。 */
const READINGS = new Map();
for (const line of PINYIN.split("\n")) {
  const sp = line.indexOf(" ");
  if (sp <= 0) continue;
  const syl = line.slice(0, sp);
  for (const ch of line.slice(sp + 1)) {
    const list = READINGS.get(ch);
    if (list) { if (!list.includes(syl)) list.push(syl); } else READINGS.set(ch, [syl]);
  }
}

const HAN = /^\p{Script=Han}$/u;
const MIN_PART = 4; // 名字拆出的片段至少几个字
const MAX_NAME = 40; // 再长的不当名字（多半是一段话）
const MAX_COMBOS = 16; // 多音字组合太多时只取前几种
const MAX_HINTS = 3; // 一句话最多附几处「可能是」
// 虚词、代词这些说话里到处都是的字：转出来是它们时不换（「十种水果的图片」不能因为有「地图」就换成「地图片」）
const PLAIN = new Set("的地得了着过是在和与跟就也都还又把被给让吗呢吧啊呀么个这那哪我你他她它们".split(""));
// 常见的姓（只用来认「3 个字、像个完整人名」的那段，不护别的）
const SURNAMES = new Set("王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范石廖贾夏韦付傅方白邹孟熊秦邱江尹薛闫段雷侯史陶黎贺顾毛郝龚邵钱严覃武戴莫孔汤欧温柳".split(""));
// 要发出去的内容从哪里开始：说、发这类动作（长的在前），冒号、引号；动作后面紧跟方向（发到、说给）的还不是内容
const SAY = ["告诉", "回复", "发", "说", "回", "写"];
const TOWARD = new Set("到给去往进至在".split(""));
const OPEN_QUOTE = new Set("：:“\"「『‘'".split(""));

/** 一个字的读音；不认识的汉字、不是汉字：null。 */
export function readingsOf(ch) {
  return READINGS.get(ch) ?? null;
}

/** 口音混淆归一：zh→z、ch→c、sh→s，开头的 n→l，ang/eng/ing→an/en/in。两个读音归一后一样就算「接近」。 */
export function loose(syl) {
  return syl.replace(/^([zcs])h/, "$1").replace(/^n(?=[aeiouv])/, "l").replace(/([aei])ng$/, "$1n");
}

/** 一个字在索引里用的写法：汉字给归一后的读音（可能几个），别的字给小写的字本身。 */
function keysOf(ch) {
  const r = READINGS.get(ch);
  if (r) return [...new Set(r.map(loose))];
  if (HAN.test(ch)) return null; // 不认识的汉字：比不了
  return [ch.toLowerCase()];
}

/** 一串字的所有归一读音组合（最多 MAX_COMBOS 个）；有比不了的字：[]。 */
function comboKeys(chars) {
  let out = [""];
  for (const ch of chars) {
    const ks = keysOf(ch);
    if (!ks) return [];
    const next = [];
    for (const head of out) for (const k of ks) if (next.length < MAX_COMBOS) next.push(head ? `${head} ${k}` : k);
    out = next;
  }
  return out;
}

const hanCount = (s) => [...s].filter((c) => HAN.test(c)).length;

/**
 * 要发出去的内容从第几个字开始（见文件头「原话不动的地方」）；没有：字数。
 * 「给张三发明天见」→ 4（「明天见」）；「发到星辰数字工作群」→ 没有；「打开飞书找到星辰数字」→ 没有。
 */
export function bodyFrom(chars) {
  const list = typeof chars === "string" ? [...chars] : chars;
  const s = list.join("");
  for (let i = 0; i < list.length; i += 1) {
    if (OPEN_QUOTE.has(list[i])) return i + 1;
    const verb = SAY.find((v) => s.startsWith(v, i)) ?? null;
    if (!verb) continue;
    const after = i + verb.length;
    if (TOWARD.has(list[after])) { i = after; continue; } // 发到、说给：后面还是对象
    return after;
  }
  return list.length;
}

/** 这段（从第 i 个字起 3 个字）像不像一个完整人名：第一个字是常见的姓，三个都是汉字。 */
function personAt(chars, i, L) {
  return L === 3 && SURNAMES.has(chars[i]) && chars.slice(i, i + L).every((c) => HAN.test(c));
}

/** 已知名字 → 索引（归一读音 → [{ chars: 片段, name: 整个名字 }]）。同一份名字表反复用时缓存。 */
export function nameIndex(names) {
  const byKey = new Map();
  const exact = new Set();
  const lengths = new Set();
  const seen = new Set();
  const pairs = new Set(); // 同一段字出自几个名字时各记一份（「可能是」把几个名字都列上）
  for (const raw of names ?? []) {
    const name = String(raw ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const chars = [...name];
    if (chars.length < 2 || chars.length > MAX_NAME || hanCount(name) < 2) continue;
    const parts = [chars];
    for (let len = MIN_PART; len < chars.length; len += 1) {
      for (let i = 0; i + len <= chars.length; i += 1) parts.push(chars.slice(i, i + len));
    }
    for (const part of parts) {
      if (hanCount(part.join("")) < 2) continue;
      const text = part.join("");
      if (pairs.has(`${text}\n${name}`)) continue;
      pairs.add(`${text}\n${name}`);
      exact.add(text);
      lengths.add(part.length);
      for (const key of comboKeys(part)) {
        const list = byKey.get(key);
        const item = { chars: part, name };
        if (list) list.push(item); else byKey.set(key, [item]);
      }
    }
  }
  return { byKey, exact, lengths: [...lengths].sort((a, b) => a - b) };
}

const asIndex = (names) => (Array.isArray(names) ? nameIndex(names) : names ?? null);

/** 这段（window）照这个片段（part）换：换哪几个字；不该换回 null。 */
function edits(window, part) {
  const L = part.length;
  let changed = 0;
  let fuzzy = 0;
  const out = [];
  for (let k = 0; k < L; k += 1) {
    const a = window[k];
    const b = part[k];
    if (a === b || a.toLowerCase() === b.toLowerCase()) continue;
    if (PLAIN.has(a)) return null;
    // 3 个字的名字只比每个字最常用的读音（多音字的另一个读音太容易撞上）
    const ra = L < MIN_PART ? READINGS.get(a)?.slice(0, 1) : READINGS.get(a);
    const rb = L < MIN_PART ? READINGS.get(b)?.slice(0, 1) : READINGS.get(b);
    if (!ra || !rb) return null;
    changed += 1;
    if (!ra.some((s) => rb.includes(s))) {
      const la = ra.map(loose);
      if (!rb.some((s) => la.includes(loose(s)))) return null;
      fuzzy += 1;
    }
    out.push([k, b]);
  }
  if (!changed) return null;
  // 2 个字的名字不拿来换（「日立的股价」不能换成「日历」）：两个字的常用词太多，撞上的比真听错的多；只当已知的字护住不动
  if (L < 3) return null;
  if (changed > Math.max(1, Math.floor(L / 3))) return null;
  if (fuzzy > 1 || (fuzzy && L < MIN_PART)) return null;
  return out;
}

/** 原话里本身就是已知名字（或一段）的字的位置（这些字不动）。 */
function knownAt(chars, indexes) {
  const protect = new Set();
  for (const index of indexes) {
    if (!index?.lengths?.length) continue;
    for (const L of index.lengths) {
      for (let i = 0; i + L <= chars.length; i += 1) {
        if (index.exact.has(chars.slice(i, i + L).join(""))) for (let k = 0; k < L; k += 1) protect.add(i + k);
      }
    }
  }
  return protect;
}

/**
 * 原话里读音像这份名字、字不一样的几段（文件头的规则都在这里管）：`[{ from, to, edits: [[位置, 字]], name }]`。
 * also：别的名字表，原话里本身是它们的字也不动。
 */
function similar(chars, index, also) {
  if (!index?.lengths?.length) return [];
  const end = bodyFrom(chars);
  const protect = knownAt(chars, [index, ...also]);
  const matches = [];
  for (const L of index.lengths) {
    for (let i = 0; i + L <= end; i += 1) {
      if (personAt(chars, i, L)) continue;
      const window = chars.slice(i, i + L);
      if (index.exact.has(window.join(""))) continue;
      const tried = new Set();
      for (const key of comboKeys(window)) {
        for (const { chars: part, name } of index.byKey.get(key) ?? []) {
          const p = `${part.join("")}\n${name}`;
          if (tried.has(p)) continue;
          tried.add(p);
          const e = edits(window, part);
          if (e) matches.push({ from: i, to: i + L, edits: e.map(([k, ch]) => [i + k, ch]), name });
        }
      }
    }
  }
  if (!matches.length) return [];
  // 同一个字有两个名字给出不同的换法：拿不准，这几处都不算；本身是已知名字的字也不动
  const want = new Map();
  for (const m of matches) for (const [pos, ch] of m.edits) {
    const set = want.get(pos) ?? new Set();
    set.add(ch);
    want.set(pos, set);
  }
  const bad = new Set([...want].filter(([pos, set]) => set.size > 1 || protect.has(pos)).map(([pos]) => pos));
  return matches.filter((m) => !m.edits.some(([pos]) => bad.has(pos)));
}

/**
 * 换掉读音像已知名字、字不一样的片段（只拿装了的应用的名字来换）。
 * @param {string} text 语音转出来的字
 * @param {string[]|object} names 已知名字（或 nameIndex 的结果）
 * @param {{ also?: Array<string[]|object> }} [o] also：别的名字表（屏幕上的名字），原话里本身是它们的字不动
 * @returns {{ text: string, changed: number, spans: number }} changed：换了几个字；spans：换了几处
 */
export function fixNames(text, names, { also = [] } = {}) {
  const src = String(text ?? "");
  const index = asIndex(names);
  if (!src || !index?.lengths?.length) return { text: src, changed: 0, spans: 0 };
  const chars = [...src];
  const kept = similar(chars, index, also.map(asIndex));
  if (!kept.length) return { text: src, changed: 0, spans: 0 };
  const out = chars.slice();
  const done = new Set();
  for (const m of kept) for (const [pos, ch] of m.edits) { out[pos] = ch; done.add(pos); }
  // 几处：相邻的换掉的字算一处
  const sorted = [...done].sort((a, b) => a - b);
  const spans = sorted.filter((p, j) => j === 0 || sorted[j - 1] < p - 3).length;
  return { text: out.join(""), changed: done.size, spans };
}

/**
 * 读音像这份名字（屏幕上的名字）的几段，原话不动：`[{ heard: 原话里的那段, names: [像的名字…] }]`，最多 MAX_HINTS 处。
 * 重叠的几段并成一处。规则和 fixNames 一样（本身是已知名字、像个完整人名、要发出去的内容都不算）。
 */
export function maybeNames(text, names, { also = [] } = {}) {
  const src = String(text ?? "");
  const index = asIndex(names);
  if (!src || !index?.lengths?.length) return [];
  const chars = [...src];
  const kept = similar(chars, index, also.map(asIndex)).sort((a, b) => a.from - b.from || b.to - a.to);
  const out = [];
  for (const m of kept) {
    const cur = out.at(-1);
    if (cur && m.from < cur.to) {
      cur.to = Math.max(cur.to, m.to);
      cur.names.add(m.name);
    } else out.push({ from: m.from, to: m.to, names: new Set([m.name]) });
  }
  return out.slice(0, MAX_HINTS).map((h) => ({ heard: chars.slice(h.from, h.to).join(""), names: [...h.names].slice(0, MAX_HINTS) }));
}

/** 给模型的一句参考（不给用户看）；没有：""。 */
export function hintOf(maybe) {
  if (!maybe?.length) return "";
  const items = maybe.map((m) => `「${m.heard}」可能是屏幕上的${m.names.map((n) => `「${n}」`).join("或")}`);
  return `语音转写可能写错同音字：${items.join("；")}。以用户的原话为准，原话里的名字找不到时再看这几个。`;
}

// ---- 屏幕上读到的名字：最近一次读界面的列表行、按钮标题 ----

const SCREEN_ROLES = /^AX(Button|RadioButton|CheckBox|PopUpButton|MenuButton|MenuItem|Link|Cell|Row|Tab|TabGroup|StaticText|Outline|DisclosureTriangle)$/;
// 最多留这么多（12-21 复审：400 太多，热词里塞满屏幕上的字）
const SCREEN_MAX = 100;
// 控件（列表行、按钮这类）的名字：热词只用这些，不用 AXStaticText 的字（正文、消息内容可能在里面）
const CONTROL_ROLES = /^AX(Button|RadioButton|CheckBox|PopUpButton|MenuButton|MenuItem|Link|Cell|Row|Tab|TabGroup|Outline|DisclosureTriangle)$/;
export const SCREEN_TTL_MS = 10 * 60_000;
let screen = { at: -Infinity, names: [], controls: [] };

/** 读界面后调：留下这次界面上像名字的短字（列表行、按钮标题），上一次的不要了。 */
export function noteScreen(rows, at = Date.now()) {
  const names = new Set();
  const controls = new Set();
  for (const row of rows ?? []) {
    if (names.size >= SCREEN_MAX) break;
    if (!row || !SCREEN_ROLES.test(row.role ?? "")) continue;
    const t = String(row.name || (row.role === "AXStaticText" && typeof row.value === "string" ? row.value : "") || "").trim();
    if (t.length < 2 || t.length > 20 || hanCount(t) < 2 || /[，。！？；,!?;\n]/.test(t)) continue;
    names.add(t);
    if (CONTROL_ROLES.test(row.role)) controls.add(t);
  }
  screen = { at, names: [...names], controls: [...controls] };
}

/** 最近一次读界面留下的名字；太久以前的不算。controls：只要控件的名字（热词用）。 */
export function screenNames(now = Date.now(), ttlMs = SCREEN_TTL_MS, { controls = false } = {}) {
  if (now - screen.at > ttlMs) return [];
  return controls ? screen.controls : screen.names;
}

// ---- 会话列表里的人名、群名：给语音识别当热词 ----

// 会话列表的一行：名字、最近一条消息、时间连在一条字里（「青禾读书会 晚上见 16:51 消息免打扰」），或者一行里分成几段。
// 只取行首的名字，消息不要。这些名字要传给云端识别，所以认得很严，认不准一个也不取（12-22 复审：带时间的聊天记录、邮件标题、
// 文件名、账单都会长得像）：聊天软件里、列表自己的名字就叫「会话」这类、里面多数行带时间，三样都要。
const CHAT_APPS = new Set(["wechat", "wecom", "feishu", "dingtalk", "qq"]);
const CHAT_LIST = /^AX(List|Table|Outline)$/;
const CHAT_LIST_NAME = /^(会话|聊天|会话列表|聊天列表|chats|chat list|conversations|conversation list)$/i;
const UNREAD = /^[\[(（【]?\d+\+?\s*(?:条|条未读|条新消息|unread)?[\])）】]?$/i; // 名字前面的未读数字
const WHEN = "(?:(?:昨天|前天|今天|星期[一二三四五六日天]|周[一二三四五六日天])(?:\\s*\\d{1,2}:\\d{2})?|(?:[上下]午|凌晨|早上|晚上|中午)?\\s*\\d{1,2}:\\d{2}|(?:\\d{2,4}[/.年-])?\\d{1,2}[/.月-]\\d{1,2}日?)";
const WHEN_END = new RegExp(`\\s${WHEN}(?:\\s+\\S{2,6}){0,2}\\s*$`, "u");
const WHEN_ALL = new RegExp(`^\\s*${WHEN}\\s*$`, "u");
const CHAT_ROWS = 3; // 挨着的几行都带时间才算会话列表
const CHAT_MAX = 200; // 最多记着几个名字（新看到的在前）
const CHAT_TTL_MS = 12 * 3600_000;
const PART_MAX = 15; // 热词一个最多几个字（lib/realtime.js WORD_MAX_CHARS）
// 拆人名时多认的姓（SURNAMES 别处用来判「是完整人名就不改」，不动它）
const MORE_SURNAMES = new Set("申葛管鲍骆倪施殷祝翁".split(""));
const PART_SPLIT = /[\s\-_—–~～·|｜/\\()（）【】[\]「」<>《》&+,，、:：]+/u;
let chats = new Map(); // 名字 → 最近看到的时间
let onChats = null;

/** 一次读界面里会话列表各行的名字。app：这个界面的应用（bundle id、进程名）。 */
export function chatNames(rows, app) {
  if (!CHAT_APPS.has(appCode(app))) return [];
  const list = rows ?? [];
  const isList = (i) => CHAT_LIST.test(list[i]?.role ?? "") && CHAT_LIST_NAME.test(String(list[i].name || list[i].description || "").trim());
  const nameOf = (texts) => texts.find((t) => !UNREAD.test(t) && !WHEN_ALL.test(t)) ?? "";
  const groups = new Map(); // 同一个上级的各行：{ n: 几行, names }
  const add = (parent, name) => {
    const g = groups.get(parent) ?? { n: 0, names: [] };
    g.n += 1;
    if (name) g.names.push(name);
    groups.set(parent, g);
  };
  const inside = new Map(); // 行、格 → 里面的字
  const textOf = (r) => String(r?.name || (typeof r?.value === "string" ? r.value : "") || "").trim();
  list.forEach((r) => {
    if (r?.role !== "AXStaticText") return;
    const t = textOf(r);
    if (!t) return;
    for (let p = r.parent, k = 0; p >= 0 && k < 6; p = list[p]?.parent ?? -1, k += 1) {
      if (!/^AX(Row|Cell)$/.test(list[p]?.role ?? "")) continue;
      if (!inside.has(p)) inside.set(p, []);
      inside.get(p).push(t);
      return;
    }
    if (isList(r.parent)) add(r.parent, WHEN_END.test(t) ? nameOf(t.split(/\s+/)) : "");
  });
  for (const [i, texts] of inside) {
    // 行（格在行里的，往上找）就在会话列表里
    let up = list[i].parent ?? -1;
    while (/^AX(Row|Cell)$/.test(list[up]?.role ?? "")) up = list[up].parent;
    if (isList(up)) add(up, texts.length > 1 && texts.some((t) => WHEN_ALL.test(t)) ? nameOf(texts) : "");
  }
  const out = new Set();
  for (const g of groups.values()) {
    if (g.names.length < CHAT_ROWS || g.names.length * 2 < g.n) continue;
    for (const n of g.names) if ([...n].length >= 2 && [...n].length <= MAX_NAME) out.add(n);
  }
  return [...out];
}

/**
 * 名字拆成人会说的短叫法：「青禾-华东读书会」→ 青禾、华东读书会；几个名字开头一样的（公司名），剩下的像人名就单独一个。
 * 整个名字当热词，识别不会因此认得里面的一段（12-22 实测），所以要拆。
 */
export function spokenParts(names) {
  const out = new Set();
  const heads = new Map(); // 开头几个字 → 有几个名字这样开头
  const parts = [];
  for (const name of names ?? []) {
    const mine = String(name).split(PART_SPLIT).map((p) => p.replace(/^\d+|\d+$/g, "")).filter(Boolean);
    const seen = new Set();
    for (const p of mine) {
      parts.push(p);
      const chars = [...p];
      for (let n = 2; n <= Math.min(8, chars.length); n += 1) seen.add(chars.slice(0, n).join(""));
    }
    for (const h of seen) heads.set(h, (heads.get(h) ?? 0) + 1);
  }
  for (const p of parts) {
    const chars = [...p];
    const han = hanCount(p);
    if (chars.length > PART_MAX || (han < 2 && !/[A-Za-z]{3}/.test(p))) continue;
    out.add(p);
    if (han !== chars.length) continue;
    for (const n of [chars.length - 2, chars.length - 3]) {
      if (n < 2 || !(SURNAMES.has(chars[n]) || MORE_SURNAMES.has(chars[n])) || (heads.get(chars.slice(0, n).join("")) ?? 0) < 2) continue;
      out.add(chars.slice(n).join(""));
    }
  }
  return [...out];
}

/** 读界面后调：记下会话列表里的名字（只在内存里，不写盘、不进日志）。有没见过的就告诉 onChatNames 的人。 */
export function noteChats(rows, app, at = Date.now()) {
  const found = chatNames(rows, app);
  if (!found.length) return;
  let fresh = false;
  for (const n of found.reverse()) {
    if (!(at - (chats.get(n) ?? -Infinity) <= CHAT_TTL_MS)) fresh = true;
    chats.delete(n);
    chats.set(n, at);
  }
  while (chats.size > CHAT_MAX) chats.delete(chats.keys().next().value);
  if (fresh) onChats?.();
}

/** 语音识别用的热词：最近看到的会话名拆出来的短叫法，新的在前。 */
export function chatWords(now = Date.now()) {
  return spokenParts([...chats].filter(([, at]) => now - at <= CHAT_TTL_MS).map(([n]) => n).reverse());
}

/** 看到新名字时叫一声（只留一个；null 不叫了）。 */
export function onChatNames(fn) {
  onChats = fn;
}

/**
 * 下一句话进的会话是不是无痕：可能进的几个会话（最近那个、固定的那个）都确定不是才算不是；一个都没有、认不出的按无痕算。
 * 是的话，屏幕上读到的字（screenNames）不传给识别、也不附给模型。
 */
export function privateNext(sids, incognito) {
  const known = (sids ?? []).filter(Boolean);
  try {
    return !known.length || known.some((sid) => incognito(sid) !== false);
  } catch {
    return true;
  }
}

// ---- 接到语音转字上 ----

/**
 * 包一层语音转字：转出来的字里像应用名的直接换（fixNames）；像屏幕上名字的不改，结果上多一个 hint（给模型的一句参考，
 * lib/quick.js 发给模型时附上，输入框上不显示）。只包 hear()，打字输入的字不经过这里；整句的另一路识别回来的字由 quick.js
 * 调返回的 named() 同样修。
 * 名字表不变时索引不重建。日志只记字数、换没换、附没附、用时，不记内容。
 * @param hearing hear.js 的 createHearing()
 * @param {object} o
 * @param {() => string[]} o.names 装了的应用的名字（直接换）
 * @param {() => string[]} [o.screen] 屏幕上读到的名字（只附「可能是」）
 * @param {(m: string) => void} [o.log] 只在开发版给
 */
export function withNames(hearing, { names, screen: onScreen = () => [], log, now = () => performance.now() } = {}) {
  if (!hearing || typeof names !== "function") return hearing;
  const cached = () => {
    let cache = { sig: null, index: null };
    return (list) => {
      const sig = list.join("\n");
      if (sig !== cache.sig) cache = { sig, index: nameIndex(list) };
      return cache.index;
    };
  };
  const appIndex = cached();
  const screenIndex = cached();
  const listOf = (fn) => {
    try { return (fn?.() ?? []).filter((n) => typeof n === "string"); } catch { return []; }
  };
  // 转出来的一句（{ text, … }）按名字修过、附上「可能是」：本机转的（hear）和另一路整句识别回来的（quick.js 调 named）都走这里
  const named = (heard) => {
    const text = String(heard?.text ?? "");
    if (!text) return heard;
    const t0 = now();
    try {
      const apps = appIndex((names() ?? []).filter((n) => typeof n === "string"));
      const seen = screenIndex(listOf(onScreen));
      const r = fixNames(text, apps, { also: [seen] });
      const maybe = maybeNames(r.text, seen, { also: [apps] });
      const hint = hintOf(maybe);
      try { log?.(`names: ${[...text].length} 字，${r.changed ? `换了 ${r.spans} 处` : "没换"}${maybe.length ? `，附了 ${maybe.length} 处可能是` : ""}，${(now() - t0).toFixed(1)} ms`); } catch { /* 日志出错不影响 */ }
      if (!r.changed && !hint) return heard;
      return { ...heard, ...(r.changed ? { text: r.text } : {}), ...(hint ? { hint } : {}) };
    } catch {
      return heard; // 出错就用原来转出来的字
    }
  };
  return {
    ...hearing,
    async hear(wav) {
      return named(await hearing.hear(wav));
    },
    named,
    dispose: () => hearing.dispose?.(),
  };
}
