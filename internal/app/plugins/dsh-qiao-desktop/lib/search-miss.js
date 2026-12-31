/**
 * search-miss.js — 往搜索框里填了一个名称（人、群、公司、频道、文件夹、文件、项目……都一样），结果里有没有对得上的一行；
 * 证据很强地没有时停下问用户是哪一个，读音、字形相近的给几个候选（用户 12-21：语音把名字听错了，搜不到，还接着去点了网上搜索）。
 *
 * 12-21 真实例子：fill 搜索 = 某名字，结果弹层里只有「搜索网络结果」和一串网上搜索的联想（这个名字、它的同音字、同音字加词），
 * 宿主只读回了框里的字就报 ✓，同一批里接着回车、打字、回车——回车落在了联想上，后面的字差点发到别处。
 *
 * 总原则：拿不准就放行（unsure）。只看结构，不按名称的类型、不靠词表：
 *   - 结果：填之前的界面上没有的「一项」（列表的一行 / 一格 / 按钮，里面的几段字合成一段；按「祖先的角色 + 字」比，
 *     同样的字换了个地方也算新的）。填的那个搜索框本身不算，别的输入框（访达里的文件名）照常算。
 *   - 对得上（match）：一项的字里含有这个名称，名称没被引号包着（「远山 张三」「【远山】张三」「昵称：张三」都算）。
 *   - 带进来的输入（echo）：名称被引号包着（在网上搜索“张三”）。
 *   - 联想串：同一个容器里连着 RUN 项以上都是这个名称的变体，而且其中至少 SOUND_ROWS 项读音相近、却不含这几个字
 *     （陈生杰、陈圣杰、陈圣杰加词……）。整串都以名称开头的（王伟、王伟（销售）、王伟华；报价单 1、报价单 2）不算联想。
 *     串里有一项和名称一模一样时，还要有「同音字加词」的项（陈圣杰三峡）才算联想；一串同音的人名（张伟、张卫、张维……）不算。
 *   - 输入补全串（12-21 第二个真实例子）：一行小标题下面一串平铺的、没编号没位置的字，第一项就是名称，其余都是名称直接加
 *     1～4 个字母、数字或字（李小萍、李小萍吖、李小萍2088……），至少 COMPLETE_ROWS 项。带分隔符的（王伟（研发部））、带图像按钮行结构的不算。
 *     只有这一种证据时是 missing 带 soft：选之前只附 ⚠、不拦，拦在选完以后的核对（selectOutcome）。
 *   判定：
 *   - found：联想串以外有一项对得上；或者列表是原地筛的（有项不见了、没有新的）而留下的项里有对得上的；
 *   - missing：没有对得上的，而且有联想串或者引号 echo（证据强的两种形态）；
 *   - unsure：其余一律（什么都没变、新出来的只有图标没有字、填的是拼音字母、结果里有别的字但看不出是联想……）。
 *
 * 候选（只在 missing 时算一次）：结果里（不算联想串、echo）和填之前界面上（前 POOL_ROWS 项、不超过 POOL_LEN 个字）出现的名字，
 * 跟填的名称逐字比：字一样不算差，读音一样或口音相近（names.js loose）算小差，别的字、多一个少一个字算大差；名称短的只容小差。
 *
 * 什么时候看、没找到时拦什么在 run.js（runBatch 的 searchStep / searchLook / missGuard）。
 *
 * 纯函数（读音的小缓存除外），不碰 dsh。
 */

import { loose, readingsOf } from "./names.js";
import { textOf } from "./tree.js";

const INPUT = /TextField|TextArea|SearchField|ComboBox/;
export const UNIT = /^(AX)?(Row|Cell|MenuItem|Link|Button)$/; // 一项：最外层的行 / 格 / 菜单项 / 链接 / 按钮
const UNIT_UP = 4; // 往上最多找几层
const RUN = 5; // 连着几项都是变体
const SOUND_ROWS = 2; // 其中至少几项读音相近、不含这几个字
const MAX_CANDIDATES = 4;
const MAX_QUERY = 40;
const POOL_ROWS = 300;
const POOL_LEN = 40;
const GROWN_MAX = 4; // 输入补全：名称后面接几个字以内
const COMPLETE_ROWS = 5; // 输入补全串至少几项（名称本身加四项以上）
const SPLIT = /[\s:：,，、;；|/\\[\]【】()（）"“”'‘’<>《》·•]+/u;
const QUOTES = new Map([["“", "”"], ["「", "」"], ["『", "』"], ['"', '"'], ["'", "'"], ["‘", "’"], ["《", "》"]]);

export const flat = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, "");

/** 一行显示的字（名字、说明、占位、值）。 */
export function rowText(row) {
  return String(textOf(row ?? {}) ?? "").trim();
}

/** 填的字能不能拿来比：有字、不太长、不是几行。是不是「名称」不在这里猜，看结果的形态。 */
export function nameLike(query) {
  const q = String(query ?? "").trim();
  return q.length >= 1 && q.length <= MAX_QUERY && !/\n/.test(q) && [...flat(q)].length >= 2;
}

/** 一段字和名称的关系：「match」含有名称（没被引号包着）；「echo」名称被引号包着；null 不含名称。 */
export function rowKind(text, query) {
  const q = flat(query);
  if (!q || !flat(text).includes(q)) return null;
  const raw = String(text).toLowerCase();
  const word = String(query).trim().toLowerCase();
  let at = raw.indexOf(word);
  if (at < 0) return "match"; // 名称带空格、行里的空格不一样：按含有算
  for (; at >= 0; at = raw.indexOf(word, at + 1)) {
    const close = QUOTES.get(raw[at - 1]);
    if (!close || raw[at + word.length] !== close) return "match";
  }
  return "echo";
}

// 读音（口音归一后）按字缓存
const SOUNDS = new Map();
function sounds(ch) {
  if (!SOUNDS.has(ch)) {
    const r = readingsOf(ch);
    SOUNDS.set(ch, r ? new Set(r.map(loose)) : null);
  }
  return SOUNDS.get(ch);
}
function soundAlike(a, b) {
  const sa = sounds(a);
  const sb = sounds(b);
  if (!sa || !sb) return false;
  for (const x of sa) if (sb.has(x)) return true;
  return false;
}

const SOFT = 1; // 读音相近的一个字
const HARD = 3; // 别的字、多一个少一个字

/** 两段字差多少：逐字编辑距离，读音相近的替换算 SOFT，别的算 HARD。 */
export function nameDistance(a, b) {
  const x = [...flat(a)];
  const y = [...flat(b)];
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j * HARD);
  for (let i = 1; i <= x.length; i += 1) {
    const cur = [i * HARD];
    for (let j = 1; j <= y.length; j += 1) {
      const sub = x[i - 1] === y[j - 1] ? 0 : soundAlike(x[i - 1], y[j - 1]) ? SOFT : HARD;
      cur[j] = Math.min(prev[j] + HARD, cur[j - 1] + HARD, prev[j - 1] + sub);
    }
    prev = cur;
  }
  return prev[y.length];
}

/** 名称有多长，容多少差：两个字以内只容读音相近，三个字起每三个字容一个大差。 */
function allowed(query) {
  const n = [...flat(query)].length;
  return n <= 2 ? n * SOFT : HARD * Math.floor(n / 3);
}

/** 开头和名称一样长的一段读音相近（每个不一样的字都同音或口音相近）、却不含名称：联想里的同音字。 */
function soundsLike(text, query) {
  const f = flat(text);
  const q = [...flat(query)];
  if (f.includes(q.join(""))) return false;
  const head = [...f].slice(0, q.length);
  if (head.length !== q.length) return false;
  let diff = 0;
  for (let i = 0; i < q.length; i += 1) {
    if (head[i] === q[i]) continue;
    if (!soundAlike(head[i], q[i])) return false;
    diff += 1;
  }
  return diff > 0;
}

/** 开头和名称一样长的一段差得不多（联想串里的一员，不算同音的证据）。 */
function headNear(text, query) {
  const q = [...flat(query)];
  const head = [...flat(text)].slice(0, q.length);
  return head.length === q.length && nameDistance(head.join(""), q.join("")) <= allowed(query);
}

/** 一段字和名称有多近（不近：Infinity）。名称三个字起也看长一点的字里有没有一段近的（「某公司张三」对「张珊」）。 */
function closeness(token, query) {
  const q = [...flat(query)];
  const t = [...flat(token)];
  const limit = allowed(query);
  let best = Math.abs(t.length - q.length) <= 1 ? nameDistance(token, query) : Infinity;
  if (q.length >= 3 && t.length > q.length && t.length <= 16 && !/\s/.test(String(token).trim())) {
    for (let i = 0; i + q.length <= t.length; i += 1) best = Math.min(best, nameDistance(t.slice(i, i + q.length).join(""), query) + SOFT);
  }
  return best <= limit ? best : Infinity;
}

/**
 * 一棵树 → 一项一项：[{ text, container, key }]。一项是最外层的行 / 格 / 菜单项 / 链接 / 按钮（没有就是这一行自己），
 * 里面几段字用空格连起来；key = 祖先角色链 + 字。skip(row) 为真的行（填的那个搜索框）不算。
 */
export function units(tree, skip, limit = Infinity) {
  const rows = tree?.rows ?? [];
  const paths = new Array(rows.length);
  const byUnit = new Map();
  const n = Math.min(rows.length, limit);
  for (let i = 0; i < n; i += 1) {
    const r = rows[i];
    const up = r.parent >= 0 ? paths[r.parent] ?? "" : "";
    paths[i] = `${up}>${r.role ?? ""}${r.ident ? `#${r.ident}` : ""}`;
    if (INPUT.test(`${r.role ?? ""} ${r.subrole ?? ""}`) && skip(r)) continue;
    let u = UNIT.test(r.role ?? "") ? i : -1;
    for (let p = r.parent, k = 0; p >= 0 && k < UNIT_UP; p = rows[p].parent, k += 1) if (UNIT.test(rows[p].role ?? "")) u = p;
    if (u < 0) u = i;
    let it = byUnit.get(u);
    if (!it) {
      // bare：这一项就是一段平铺的字，没有编号、没有位置，不在行 / 格 / 按钮里，里面也没挂别的（输入补全的样子）
      it = { texts: [], container: rows[u].parent ?? -1, path: paths[u] ?? paths[i], bare: u === i && /StaticText/.test(r.role ?? "") && r.id === null && !r.bounds, members: [], selected: false };
      byUnit.set(u, it);
    } else it.bare = false;
    it.members.push(i);
    if (r.flags?.has?.("selected")) it.selected = true;
    const t = rowText(r);
    if (t && !it.texts.includes(t)) it.texts.push(t);
  }
  return [...byUnit.values()].map((it) => {
    const text = it.texts.join(" ");
    return { text, texts: it.texts, container: it.container, bare: it.bare, members: it.members, selected: it.selected, key: `${it.path}|${text}` };
  });
}

/** 填的那个搜索框：同样的角色、名字、占位字；或者有光标、值就是填的字的输入框。 */
function boxOf(field, query) {
  const q = flat(query);
  return (r) => (field && (r.role ?? "") === (field.role ?? "") && (r.name ?? "") === (field.name ?? "") && (r.placeholder ?? "") === (field.placeholder ?? ""))
    || r.flags?.has?.("focused") || (typeof r.value === "string" && flat(r.value) === q);
}

/**
 * 选了结果以后（selectOutcome）认填的那个搜索框：只按同样的角色、名字、占位字，或者值还是填的字。
 * 不按有光标认：选完以后光标常在聊天的输入框里，它的名字就是进到的会话，要拿来看。
 */
export function searchBoxOf(field, query) {
  const q = flat(query);
  return (r) => (field && (r.role ?? "") === (field.role ?? "") && (r.name ?? "") === (field.name ?? "") && (r.placeholder ?? "") === (field.placeholder ?? ""))
    || (typeof r.value === "string" && flat(r.value) === q);
}

/** 新出来的项、留下的项、有没有项不见了。skip：哪些输入框不算（默认填的那个搜索框，boxOf）。 */
export function split(before, after, query, field, skip = boxOf(field, query)) {
  const left = new Map();
  for (const x of units(before, skip)) left.set(x.key, (left.get(x.key) ?? 0) + 1);
  const fresh = [];
  const kept = [];
  for (const x of units(after, skip)) {
    const n = left.get(x.key) ?? 0;
    if (n > 0) { left.set(x.key, n - 1); kept.push(x); } else fresh.push(x);
  }
  const gone = [...left.values()].some((n) => n > 0);
  return { fresh, kept, gone };
}

/** 联想串：同一个容器里连着 RUN 项以上都是变体，其中至少 SOUND_ROWS 项读音相近、不含这几个字。 */
function suggestionRuns(list, query) {
  const out = new Set();
  let run = [];
  const q = flat(query);
  // 串里有一项就是这个名称：只有串里还有「同音字加词」的项（陈圣杰三峡，只有按输入联想才会这样）才算联想；
  // 一串同音的人名（张伟、张卫、张维……每项只有名字）里那个一模一样的就是要找的。
  const close = () => {
    const sounds = run.filter((x) => x.sounds);
    const exact = run.some((x) => flat(x.item.text) === q);
    const grown = sounds.some((x) => [...flat(x.item.text)].length > [...q].length);
    if (run.length >= RUN && sounds.length >= SOUND_ROWS && (!exact || grown)) for (const x of run) out.add(x.item);
    run = [];
  };
  for (const x of list) {
    if (run.length && run[0].item.container !== x.container) close();
    const sounds = soundsLike(x.text, query);
    if (sounds || rowKind(x.text, query) || headNear(x.text, query)) run.push({ item: x, sounds });
    else close();
  }
  close();
  return out;
}

/** 名称后面直接接了 1～GROWN_MAX 个字母、数字或字（中间没有括号、空格、横线这类分隔）：李小萍吖、李小萍2088。 */
function grownBy(text, query) {
  const t = String(text).trim().toLowerCase();
  const q = String(query).trim().toLowerCase();
  if (!q || !t.startsWith(q)) return false;
  const rest = [...t.slice(q.length)];
  return rest.length >= 1 && rest.length <= GROWN_MAX && rest.every((ch) => /[\p{L}\p{N}]/u.test(ch));
}

/**
 * 输入补全串（12-21 真实例子：「搜索网络结果」下面平铺着 李小萍、李小萍吖、李小萍2088、李小萍子、李小萍呀）：
 * 同一个容器里，一行不含名称的小标题，下面一直到这个容器新出来的项的最后，都是平铺的字（bare），第一项就是名称，
 * 其余 COMPLETE_ROWS - 1 项以上都是「名称直接加 1～4 个字母、数字或字」。
 * 带分隔符的（王伟（研发部）、王伟 - 华为）、夹着图像 / 按钮 / 行的，都不算（照旧当真结果看）。
 */
function completionRuns(list, query) {
  const out = new Set();
  const q = flat(query);
  const byBox = new Map();
  for (const x of list) {
    if (!byBox.has(x.container)) byBox.set(x.container, []);
    byBox.get(x.container).push(x);
  }
  for (const items of byBox.values()) {
    const at = items.findIndex((x, k) => k > 0 && x.bare && flat(x.text) === q);
    if (at < 0) continue;
    const head = items[at - 1];
    if (!head.bare || !head.text || rowKind(head.text, query)) continue;
    const rest = items.slice(at + 1);
    if (rest.length + 1 < COMPLETE_ROWS || !rest.every((x) => x.bare && grownBy(x.text, query))) continue;
    for (const x of items.slice(at)) out.add(x);
  }
  return out;
}

/** 「去网上搜」那一段的小标题：它下面的都是网上搜索的联想，不是这个应用里的人、群、文件。 */
const WEB_HEAD = /^(搜索网络结果|网络(搜索)?结果|网页(搜索)?结果|搜一搜|(search the web|web (search )?results?))$/i;

/**
 * 小标题写明是网上搜索的一段（12-22 微信：「搜索网络结果」下面第一条就和名字一模一样，后面是一串同姓、近音的，
 * 同音的只有一项，上面两种联想串都不算，回车进了网上搜索）：标题下面一直连着的、这个名称的变体（含名称、同音、开头差不多、姓一样）。
 */
export function webRuns(list, query) {
  const out = new Set();
  let box = null; // 正在看的是哪个容器里的网上搜索那一段
  for (const x of list) {
    if (WEB_HEAD.test(x.text.trim())) { box = x.container; continue; }
    if (box === null) continue;
    if (x.container === box && x.text && (rowKind(x.text, query) || soundsLike(x.text, query) || headNear(x.text, query) || flat(x.text)[0] === flat(query)[0])) out.add(x);
    else box = null;
  }
  return out;
}

/** 「查看全部 (8)」「更多」这类：这一段没列全，后面可能还有同音的。 */
const MORE_ROW = /^(查看全部|查看更多|显示更多|展开更多|更多|show (all|more)|see (all|more)|more)\s*([(（]?\d*[)）]?)?$/i;

/** 去掉「去网上搜」那一段的（同一个容器里标题下面的都算）。 */
function outsideWeb(items) {
  const webs = new Set();
  return items.filter((x) => {
    if (!x.text) return false;
    if (WEB_HEAD.test(x.text.trim())) webs.add(x.container);
    return !webs.has(x.container);
  });
}

/** 名称 → 拼音和首字母（搜同音字用）：2～6 个字、全是认得的汉字才有；多音字取最常用的那个读音。没有回 null。 */
export function pinyinOf(name) {
  const chars = [...flat(name)];
  if (chars.length < 2 || chars.length > 6) return null;
  const syl = chars.map((ch) => readingsOf(ch)?.[0] ?? null);
  if (syl.some((s) => !s)) return null;
  return { full: syl.join(""), initials: syl.map((s) => s[0]).join("") };
}

/** 名称的全拼是不是以 typed 开头、只在最后一个字多出几个字母（hua → huang）：搜索框按拼音前缀找，听短了的名称是这样搜出来的。 */
function readsOn(name, typed) {
  const chars = [...flat(name)];
  if (chars.length < 2) return false;
  let heads = [""];
  for (const [i, ch] of chars.entries()) {
    const next = [];
    for (const h of heads) for (const r of readingsOf(ch) ?? []) {
      const s = h + r;
      if (i < chars.length - 1 ? typed.startsWith(s) && s.length < typed.length : s.startsWith(typed)) next.push(s);
    }
    if (!next.length) return false;
    heads = next;
  }
  return true;
}

/** 一段字里有没有读起来就是这个名称、字不一样的一截（每个字都同音或口音相近），回差了几个字；没有回 null。 */
function soundIn(text, query) {
  const t = [...flat(text)];
  const q = [...flat(query)];
  if (t.join("").includes(q.join(""))) return null;
  let best = null;
  for (let i = 0; i + q.length <= t.length; i += 1) {
    let diff = 0;
    let k = 0;
    for (; k < q.length; k += 1) {
      if (t[i + k] === q[k]) continue;
      if (!soundAlike(t[i + k], q[k])) break;
      diff += 1;
    }
    if (k === q.length && (best === null || diff < best)) best = diff;
  }
  return best;
}

/**
 * 搜索框里换成拼音 / 首字母以后，结果里读起来是这个名称的（每个字都同音或口音相近，字数一样；最后一个字的读音只是更长（hua / huang）也算；
 * 名称只是它的一截也算：说的是「新澳」，群叫「鑫澳-海外沟通群」，12-22；near：首字母搜的，字形、读音差一点的也算）。
 * 网上搜索那一段下面的不算。近的在前，最多 MAX_CANDIDATES 个。
 * @returns {{ names: string[], sure: null | { name: string, click: boolean, list: string[], heads: string[] } }}
 *   list：它所在的那一段结果（带小标题），给决策模型看是人、群还是公众号
 *   sure：只有这一个、按全拼搜到的、整项就是以它开头的、结果列全了（后面没有「查看全部」），可能可以直接打开：click 能按名字点；
 *   不能点的只有排在结果最前面才算（回车打开的是它）。heads：这几行得是分类小标题才真的能打开（问决策模型，soundQuestion）：
 *   排在它前面的那一行（不是小标题，回车打开的就是那一项）；同一个名字列了几次时每一次前面的那一行（分属不同的小标题才不是重名）。
 */
export function soundSearched({ before, after, query, typed, field = null, near = false, old = null }) {
  if (!after) return { names: [], sure: null };
  const { fresh, kept, gone } = split(before, after, typed, field);
  // 换字以前的那几项还没刷新掉：不是按读音搜到的（old：按原来的字搜完时的界面）。按位置加字比：别处（当前会话的标题）有同样的字不算
  const was = old ? split(before, old, query, field) : null;
  const stale = new Set(was ? outsideWeb([...was.fresh, ...(was.gone ? was.kept : [])]).map((x) => x.key) : []);
  const shown = outsideWeb([...fresh, ...(gone ? kept : [])]);
  const isNew = new Set(fresh);
  const n = [...flat(query)].length;
  const seen = new Map();
  shown.forEach((x, order) => {
    if (stale.has(x.key)) return;
    const found = [];
    for (const t of tokens(x.text)) {
      const len = [...flat(t)].length;
      const on = !near && len === n && readsOn(t, typed);
      const d = near ? closeness(t, query) : len === n ? nameDistance(t, query) : Infinity;
      if (!on && (!Number.isFinite(d) || (!near && d > n * SOFT) || (!near && d >= HARD && !soundsLike(t, query)))) continue;
      if (flat(t) === flat(query)) continue; // 就是原来的字：真有的话第一次就搜到了
      found.push({ text: t.trim(), d });
    }
    if (!found.length && isNew.has(x)) {
      for (const t of x.texts.flatMap((v) => v.split(SPLIT))) { // 「包含：某某」只算冒号后面的，不是这一项自己的名字
        const d = t.length <= POOL_LEN ? soundIn(t, query) : null;
        if (d !== null) { found.push({ text: t.trim(), d: d * SOFT + SOFT }); break; }
      }
    }
    for (const f of found) {
      // 一项里的一段字就是以它开头的：名字写全（「鑫澳 华东群」「鑫澳 华南群」是两个，不能都叫「鑫澳」）
      const whole = x.texts.find((t) => t.length <= POOL_LEN && flat(t).startsWith(flat(f.text)));
      const text = whole ? whole.trim() : f.text;
      const had = seen.get(flat(text));
      const at = { order, text: x.text, container: x.container };
      if (had) { had.at.push(at); had.d = Math.min(had.d, f.d); continue; }
      const click = x.members.some((i) => after.rows[i].id != null || after.rows[i].pick === true);
      seen.set(flat(text), { text, d: f.d, order, click, lead: flat(x.text).startsWith(flat(text)), at: [at] });
    }
  });
  const hits = [...seen.values()].sort((a, b) => a.d - b.d || a.order - b.order);
  const one = hits.length === 1 ? hits[0] : null;
  const prev = (p) => shown.filter((y, k) => k < p.order && y.container === p.container);
  // 同一个名字有几项：每一项前面都有一行、几行各不一样的，才可能是分属不同小标题的同一个；别的当重名
  const above = one ? one.at.map((p) => prev(p).at(-1)?.text ?? "") : [];
  const same = one && (one.at.length === 1 || (one.at.length <= 3 && one.at.every((p) => p.text === one.at[0].text)
    && above.every(Boolean) && new Set(above).size === above.length && !above.includes(one.at[0].text)));
  const ahead = one ? prev(one.at[0]).length : 0;
  const heads = one && (one.at.length > 1 || (!one.click && ahead > 0)) ? above.filter(Boolean) : [];
  const cut = one && shown.some((x, k) => k > one.order && x.container === one.at[0].container && MORE_ROW.test(x.text.trim()));
  const sure = one && !near && same && !cut && one.lead && (one.click || ahead <= 1) ? { name: one.text, click: one.click, heads, list: shown.filter((x) => x.container === one.at[0].container).slice(0, 12).map((x) => x.text) } : null;
  return { names: hits.slice(0, MAX_CANDIDATES).map((c) => c.text), sure };
}

/**
 * 按读音只搜到一个时问决策模型：能不能不问用户就打开它（用户 12-22：能确定就直接点开；复查：还要发东西的打开错了就发错人，先问）。
 * look：用户这句话是不是只要打开、看一看；same：它是不是用户说的那种对象（说的是人，搜到的是群、公众号就不是）；
 * headN：heads 那几行是不是小标题。goal：交给快模型做的目标（没有就不给）。
 */
export function soundQuestion({ asked, heard, found, list, heads = [], goal = "" }) {
  return {
    state: { asked, heard, found, results: list, ...(goal ? { goal } : {}) },
    questions: {
      look: {
        type: "choice",
        instructions: "asked 是用户说的整句话。用户要的是不是只打开、看一看这个聊天（或者搜一下它），除此以外什么都不做？",
        criteria: {
          look: "只要打开、切过去、看一看、搜一下、找出来，或者看完告诉用户里面说了什么",
          more: "还要做别的：发消息、回复、转发、打电话、发文件、删除、改设置、拉人，或者后面还有别的要在里面做的事",
          unclear: "从这句话看不出要做什么（比如只说「继续刚才那个」「就那个」）",
        },
      },
      same: {
        type: "choice",
        instructions: "asked 是用户说的话（语音识别，名称常写成同音的别的字，这不算不对），heard 是里面听到的名称。results 是应用里按读音搜到的列表，前面的可能是分类小标题（联系人、群聊、公众号这类），found 是里面唯一读音对得上的。只判断种类：found 是不是用户说的那种对象？",
        criteria: {
          fits: "种类对得上；或者用户只说了名称，没说要找的是人还是群",
          other: "种类明显不对：用户要找的是一个人（给他发消息、和他的聊天），found 却是群、公众号或小程序；或者用户说的是群，found 是一个人",
        },
      },
      ...Object.fromEntries(heads.map((h, i) => [`head${i}`, {
        type: "choice",
        instructions: `results 里的「${h}」这一行是什么？`,
        criteria: {
          head: "分类小标题：一类东西的统称，不是哪一个的名字，下面几项都属于这一类",
          item: "搜到的一项：某个具体的人、群、公众号、文件的名字",
          detail: "排在它上面那一项的说明：那一项的微信号、手机号、部门、备注、最近一条消息、时间这类",
        },
      }])),
    },
  };
}
/** soundQuestion 的回答：能直接打开了没有。没问到、有一条拿不准都不打开。 */
export function soundFit(reply, heads, choiceOf) {
  if (!reply?.answers?.same) return false;
  const is = (key, want, sure) => { const { choice, confidence } = choiceOf(reply.answers[key]); return choice === want && confidence >= sure; };
  return is("look", "look", 0.6) && !is("same", "other", 0.6) && heads.every((_, i) => is(`head${i}`, "head", 0.5));
}

/** 只要名字的（soundSearched）。 */
export function soundHits(o) {
  return soundSearched(o).names;
}

/** 按读音搜到了、没有直接打开时给模型的话。 */
export function soundNote(query, names) {
  const q = String(query).trim();
  const list = names.map((c) => `「${c}」`).join("");
  const head = `没有「${q}」，按读音搜到了${list}（多半是语音听错了字；搜索框里现在是拼音，结果开着）`;
  if (names.length > 1) return `${head}。没打开：先用 ask_user_question 问用户是哪一个，选项给${list}；答了就 fill 搜索框 = 选的那个名字，再从结果里选它`;
  return `${head}。没打开：先用 ask_user_question 问用户「没搜到「${q}」，只有读音一样的「${names[0]}」，是它吗？」（选项给「是」「不是」）；答了是就 fill 搜索框 = ${names[0]}，再从结果里选它，接着做`;
}

/** 按读音只搜到一个、用户只是要看，宿主已经打开了它。 */
export function soundOpenedNote(query, name) {
  return `没有「${String(query).trim()}」，打开的是读音一样的「${name}」（按读音只搜到这一个，多半是语音听错了字），不用再搜、再点；回答时说一句打开的是「${name}」`;
}

/** 下一轮开头的一句：现在开着的是按读音打开的。 */
export function soundOpenNote({ query, name }) {
  return `现在开着的是「${name}」，不是用户说的「${query}」：没搜到「${query}」，按读音打开的它。`;
}

/** 按读音打开过（state.soundOpened）、最近读到的界面上还开着它：下一轮带的那句；已经换到别处了回 ""，也不再记着。 */
export function soundStillOpen(state) {
  const o = state?.soundOpened;
  if (!o) return "";
  if (openTitles(state.current).some((t) => flat(t).includes(flat(o.name)))) return soundOpenNote(o);
  state.soundOpened = null;
  return "";
}

export const searchLike = (r) => /SearchField/.test(`${r?.role ?? ""} ${r?.subrole ?? ""}`) || /搜索|查找|search/i.test(`${r?.name ?? ""} ${r?.placeholder ?? ""} ${r?.description ?? ""} ${r?.ident ?? ""}`);
/** 列表、消息列表里的字不是「现在开着的是谁」（和 recipes.js 的 LISTED 一样）。 */
const LISTED = /^(AX)?(Row|Cell|OutlineRow|List|Outline|Table|ScrollArea|Browser|MenuItem|Menu|MenuBarItem)$/;
const TITLE = /^(AX)?(StaticText|Heading)$/;
/** 说明「现在开着的是谁」的字：窗口标题、输入框的名字和提示字、不在列表里的一行字。 */
export function openTitles(tree) {
  const rows = tree?.rows ?? [];
  const out = [];
  const id = tree?.readWindowId ?? tree?.focusedWindowId ?? null;
  const win = (tree?.windows ?? []).find((w) => w && String(w.windowId) === String(id));
  if (win?.title) out.push(String(win.title));
  for (const r of rows) {
    const input = INPUT.test(`${r.role ?? ""} ${r.subrole ?? ""}`);
    if (input ? searchLike(r) : !TITLE.test(r.role ?? "")) continue;
    let listed = false;
    for (let p = r.parent, k = 0; p >= 0 && k < 64 && !listed; p = rows[p].parent, k += 1) {
      if (/WebArea/.test(rows[p].role ?? "")) break;
      listed = LISTED.test(rows[p].role ?? "");
    }
    if (listed) continue;
    // 输入框只看名字、提示字，不看里面写的字
    for (const t of input ? [r.name, r.placeholder] : [rowText(r)]) if (String(t ?? "").trim()) out.push(String(t).trim());
  }
  return [...new Set(out)];
}

/** 这一步以后新开着的是谁（最短的那个标题）；看不出回 null。 */
export function openedNow(before, after) {
  const had = new Set(openTitles(before));
  const fresh = openTitles(after).filter((t) => !had.has(t) && t.length <= 60);
  return fresh.sort((a, b) => a.length - b.length)[0] ?? null;
}

/**
 * 填完以后结果里有没有这个名称。
 * @param {{ before: object, after: object, query: string, field?: { role, name, placeholder } }} o 填之前、现在的树（parseTree 的结果）
 * @returns {null | { state: "found" | "missing" | "unsure", changed: boolean, results: string[], bad: string[], candidates: () => string[] }}
 *   changed：界面有没有变（什么都没变的 unsure 值得再等等）；results：新出来的项的字（看稳没稳）；
 *   bad：missing 时联想串和 echo 的项的字（整项和里面每一段，点它们要拦）；candidates()：missing 时的候选（用到才算）。
 */
export function searchOutcome({ before, after, query, field = null }) {
  if (!nameLike(query) || !after) return null;
  const { fresh, kept, gone } = split(before, after, query, field);
  const texted = fresh.filter((x) => x.text);
  const results = texted.map((x) => x.text);
  const out = (state, extra = {}) => ({ state, changed: fresh.length > 0 || gone, results, bad: [], candidates: () => [], ...extra });
  if (!fresh.length && !gone) return out("unsure");
  if (fresh.length && !texted.length) return out("unsure"); // 新出来的只有图标、按钮，没有字
  const runs = suggestionRuns(texted, query);
  const sounded = runs.size > 0;
  const web = webRuns(texted, query);
  for (const x of [...completionRuns(fresh, query), ...web]) runs.add(x);
  const hit = (x) => !runs.has(x) && rowKind(x.text, query) === "match";
  if (texted.some(hit) || (gone && kept.some(hit))) return out("found");
  // 填的是拼音、首字母（结果是汉字名）：对不上也说不准
  if (/^[\x20-\x7e]+$/.test(String(query).trim())) return out("unsure");
  const echoes = texted.filter((x) => rowKind(x.text, query) === "echo");
  if (!runs.size && !echoes.length) return out("unsure");
  // 点的常常是一项里的一段字：整项的字和里面每一段都记上
  const bad = [...new Set([...texted.filter((x) => runs.has(x)), ...echoes].flatMap((x) => [x.text, ...x.texts]))];
  let memo = null;
  const candidates = () => (memo ??= pick(query, [...texted.filter((x) => !runs.has(x) && !echoes.includes(x)), ...poolOf(before, field, query)]));
  // soft：只有输入补全串这一种证据（没有同音联想串、没有引号 echo）：选之前只附 ⚠ 不拦，真正拦的是选完以后的核对（selectOutcome）
  return out("missing", { bad, candidates, soft: !sounded && !echoes.length && !web.size, web: web.size > 0 });
}

/** 填之前界面上的项（前 POOL_ROWS 行、不超过 POOL_LEN 个字的）：最近的会话、列表。 */
function poolOf(before, field, query) {
  // 会话列表的一行常是「名字 最近一条消息 时间」连成一段：太长的只取最前面那一段（名字）
  return units(before, boxOf(field, query), POOL_ROWS).filter((x) => x.text)
    .map((x) => (x.text.length <= POOL_LEN ? x : { ...x, text: x.text.split(/\s+/)[0] })).filter((x) => x.text.length <= POOL_LEN);
}

/** 结果区里新冒出来、对得上这个名称的项有几项（没找到以后又多出来了，就是这回搜到了）。 */
export function freshMatches({ before, after, query, field = null }) {
  if (!after) return 0;
  return split(before, after, query, field).fresh.filter((x) => rowKind(x.text, query) === "match").length;
}

/** 一段字拆成可能是名字的几段（整段不太长也算一段）。 */
export function tokens(text) {
  const parts = String(text).split(SPLIT).filter((p) => p && p.length <= POOL_LEN);
  if (text.length <= POOL_LEN && !parts.includes(text)) parts.unshift(text);
  return parts;
}

/** 候选：读音、字形相近的名字，近的在前，结果里的在前（list 已经按这个顺序），最多 MAX_CANDIDATES 个。 */
function pick(query, list) {
  const q = flat(query);
  const seen = new Map();
  list.forEach((x, order) => {
    for (const t of tokens(x.text)) {
      const f = flat(t);
      if (!f || f === q || /^\d+$/.test(f)) continue;
      let d = closeness(t, query);
      // 名称只是它开头的一截（「新澳」对「鑫澳-海外沟通群」）
      if (d === Infinity && !/\s/.test(t.trim()) && soundsLike(t, query)) d = nameDistance([...f].slice(0, [...q].length).join(""), query) + SOFT;
      if (d === Infinity) continue;
      const had = seen.get(f);
      if (!had || d < had.d) seen.set(f, { text: t.trim(), d, order: had?.order ?? order });
    }
  });
  return [...seen.values()].sort((a, b) => a.d - b.d || a.order - b.order || a.text.length - b.text.length).slice(0, MAX_CANDIDATES).map((c) => c.text);
}

/** 屏幕上看得见、不是一条细边的窗口（和 run.js windowsChange 的认法一样）。 */
function shownWindows(t) {
  return (t?.windows ?? []).filter((w) => w && w.isOnScreen !== false && !(w.bounds && w.bounds.height <= 40));
}

/**
 * 按名称搜完、选了结果（回车、点一项）以后，进没进到这个名称（12-21 真实例子：名字听错，回车打开的是网上搜索的新窗口）。
 * 只看结构位置：新开 / 焦点所在窗口的标题，没新开窗口时这一步之后新出现或变了的项。
 * 名称在那里、或者有读音字形相近的写法、或者有选中那一项里的某一段字（row：点的那一行；回车时按选中的 / 第一个含名称的结果）：ok。没有，并且——
 *   - 新开了有标题的窗口（焦点在不在它上面都算）：missed；
 *   - 窗口没换，这一步之后界面有变化（结果层关了），但和填之前比没有任何新的项，界面上也没有这个名称（还是原来那个）：missed；
 *     界面上本来就有这个名称（要找的聊天本来就开着）：unsure；
 * 其余（新窗口没标题、焦点换到原有的别的窗口、出了别的新内容、这一步之后还什么都没变）：unsure，拿不准不拦。
 * @param {{ searchBefore: object, stepBefore: object, after: object, query: string, field?: object }} o
 *   searchBefore：填之前的界面；stepBefore：选之前的界面；after：选之后的界面。
 * @returns {{ state: "ok" | "missed" | "unsure", waiting?: boolean, why?: string, opened: string[], candidates: () => string[] }}
 *   waiting：这一步之后什么都还没变（可能还在加载，值得再等等）；opened：这一步新开的窗口 id。
 */
export function selectOutcome({ searchBefore, stepBefore, after, query, field = null, row = null }) {
  const out = (state, extra = {}) => ({ state, opened: [], candidates: () => [], ...extra });
  if (!nameLike(query) || !after || !stepBefore || after.broken || stepBefore.broken) return out("unsure");
  const skip = searchBoxOf(field, query);
  // 选中的那一项（点的那一行所在的项；回车时是选中的、没有就是第一个含这个名称的结果）里的几段字也算：
  // 搜「张三」选了「老张 昵称：张三」，打开的是「老张」的聊天，也是进到了。
  const segs = pickedSegments(searchBefore, stepBefore, query, field, skip, row);
  const picked = (text) => segs.some((s) => flat(text).includes(s));
  const near = (text) => Boolean(text) && (rowKind(text, query) === "match" || picked(text) || tokens(String(text)).some((t) => closeness(t, query) !== Infinity));
  let memo = null;
  const candidates = () => (memo ??= pick(query, searchBefore ? poolOf(searchBefore, field, query) : []));
  const had = new Set(shownWindows(stepBefore).map((w) => String(w.windowId)));
  const opened = (stepBefore.windows ?? []).length ? shownWindows(after).filter((w) => !had.has(String(w.windowId))) : [];
  const ids = opened.map((w) => String(w.windowId));
  const focus = after.focusedWindowId != null ? String(after.focusedWindowId) : null;
  const title = (w) => String(w?.title ?? "").trim();
  if (opened.length) {
    if (opened.some((w) => near(title(w)))) return out("ok", { opened: ids });
    const titled = opened.filter((w) => title(w));
    if (!titled.length) return out("unsure", { opened: ids });
    const w = titled.find((x) => String(x.windowId) === focus) ?? titled[0];
    const here = String(w.windowId) === focus;
    return out("missed", { opened: ids, why: `新开了窗口「${clipText(title(w), 30)}」${here ? "，焦点在它上面" : ""}，标题里没有这个名称`, candidates });
  }
  const was = stepBefore.focusedWindowId != null ? String(stepBefore.focusedWindowId) : null;
  if (focus && was && focus !== was) {
    const w = (after.windows ?? []).find((x) => String(x.windowId) === focus);
    return out(near(title(w)) ? "ok" : "unsure");
  }
  const step = split(stepBefore, after, query, field, skip);
  if (step.fresh.some((x) => near(x.text))) return out("ok");
  if (!step.fresh.length && !step.gone) return out("unsure", { waiting: true });
  if (!searchBefore) return out("unsure");
  // 和填之前比没有新的项：结果层关了，界面回到了原样
  if (split(searchBefore, after, query, field, skip).fresh.some((x) => x.text)) return out("unsure");
  // 界面上本来就有这个名称（要找的聊天本来就开着）：看不出这一步进没进，说不准
  // （只认名称本身和选中那一项的字，读音字形相近的不算：那正是听错了的那个。）
  if (units(after, skip).some((x) => rowKind(x.text, query) === "match" || picked(x.text))) return out("unsure");
  return out("missed", { why: "界面还是原来的样子，没有这个名称", candidates });
}

/** 选中的那一项拆成的几段字（两个字以上，压平）：点的那一行所在的项；回车时是选中的结果，没有就是第一个含名称的结果。 */
function pickedSegments(searchBefore, stepBefore, query, field, skip, row) {
  let unit = null;
  if (row) {
    const list = units(stepBefore, skip);
    const at = stepBefore.rows?.indexOf(row) ?? -1;
    unit = (at >= 0 ? list.find((x) => x.members.includes(at)) : null) ?? list.find((x) => x.texts.includes(rowText(row))) ?? null;
  } else if (searchBefore) {
    const fresh = split(searchBefore, stepBefore, query, field, skip).fresh.filter((x) => x.text);
    unit = fresh.find((x) => x.selected) ?? fresh.find((x) => rowKind(x.text, query) === "match") ?? null;
  }
  if (!unit) return [];
  return [...new Set(unit.texts.flatMap((t) => tokens(t)).map(flat))].filter((s) => [...s].length >= 2);
}

export const clipText = (s, n) => ([...s].length > n ? `${[...s].slice(0, n).join("")}…` : s);

/**
 * 选了结果却没进到这个名称时给模型的话：先问用户是哪一个，再关掉刚才误开的窗口。
 * soft：没停下、只附一句（后面没有要打字发送的，可能只是搜内容），按要做的事分开说。
 */
export function enteredNote(query, why, list = [], { opened = false, soft = false } = {}) {
  const q = String(query).trim();
  const opts = list.length ? `选项给${list.map((c) => `「${c}」`).join("")}，` : "";
  const ask = `先用 ask_user_question 问用户「没找到「${q}」，是哪一个？」，${opts}用户也可以直接说或打出正确的名称`
    + `${opened ? "；问完再关掉刚才误开的窗口（window 关闭）" : ""}；答了以后用新的名称重新搜`;
  const head = `没进到「${q}」：${why}`;
  if (soft) return `${head}。要找的是叫这个名称的对象（要打开它、发给它）时：${ask}。只是按这几个字搜内容就照常往下做`;
  return `${head}，这一批后面的没做（可能是语音听错了字，选到了别的结果或网上搜索）。${ask}`;
}

/** 停下时给模型的话：没找到、别点别的、问用户是哪一个（附候选）。 */
export function missNote(query, list = []) {
  const q = String(query).trim();
  return `没找到「${q}」：结果里没有对得上这个名称的一项（可能是语音听错了字）。${askNote(q, list)}`;
}

/** 填完只等了等就收尾、没找到时附的一句：这一批没拦什么，按要做的事分开说。 */
export function endNote(query, list = []) {
  const q = String(query).trim();
  return `结果里没有名称是「${q}」的一项（可能是语音听错了字）。要找的是叫这个名称的对象（要打开它、发给它）时：${askNote(q, list)}。`
    + "只是按这几个字搜内容就照常往下做";
}

/** 该怎么做的那半句：别点别的，问用户（附候选），答了用新名称重新搜。 */
export function askNote(query, list = []) {
  const q = String(query).trim();
  const opts = list.length ? `选项给${list.map((c) => `「${c}」`).join("")}，` : "";
  return `不要点别的入口或名字对不上的结果，用 ask_user_question 问用户「没找到「${q}」，是哪一个？」，${opts}`
    + "用户也可以直接说或打出正确的名称；答了以后用新的名称重新搜";
}
