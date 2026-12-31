/**
 * work-gate.js — 说的是小巧做过的哪一件，还是电脑上的东西（用户 12-23：昨天让她做的 PPT，今天说要改，不能去动屏幕上开着的另一份）。
 *
 * 小巧最近做过、正在做的几件由 qiao-bot 列（qiao/recent-work.js）。决策模型一次答几道小题，撞车这类由程序定：
 *   - 接着调刚在电脑上做完的那一步（「小一点」）：电脑上的；
 *   - 要改内容、没说清是哪份，屏幕上开着同类的另一份：问一句；
 *   - 要发出去、有几版、没说哪一版：问一句；
 *   - 其余看「说的是哪一件」，不到 WORK_MIN 算拿不准（交给大模型定）。
 * 判出来的由 lib/work-desk.js 去做。对照句子在 Mac 的 tmp/quick-chat-bench（hard-cases.mjs）。
 */
import { choiceOf } from "./decide.js";

export const WORK_MIN = 0.7;
/** 「没说清是哪份」「有几版」要的把握：多问一句只是轻错，比定下来的低。 */
const UNCLEAR_MIN = 0.5;
/** 「要做很久」要的把握。 */
export const LONG_MIN = 0.85;

const SCREEN = "电脑上的东西";
const NEW = "新的事";
const UNCLEAR = "说不清是哪个";
const MANY = "不止一件工作";
const SAID_BOT = "说清了是小巧做的";
const SAID_SCREEN = "说清了是屏幕上的";
const NOT_SAID = "没说清";
const NO_FILE = "没说到文件";
const EDIT = "改内容";
const SEND = "发出去";
const OTHER = "其他";
const OP = { 打开文件: "open", 问做到哪了: "list", 整件不做了: "stop", 撤回改动: "undo", [EDIT]: "edit", [SEND]: "send" };
const SAME_STEP = "接着刚才那一步";
const LONG = "很久";

/** 文件名、窗口标题说的是哪类文件；认不出回 ""。WPS 三类都开，只看扩展名。 */
export function fileKind(text) {
  const s = String(text ?? "");
  if (/\.(pptx?|key|dps)\b|PowerPoint|Keynote/i.test(s)) return "PPT";
  if (/\.(xlsx?|csv|numbers|et)\b|Excel|Numbers/i.test(s)) return "表格";
  if (/\.(docx?|pages|pdf|md|wps)\b|Microsoft Word/i.test(s)) return "文档";
  return "";
}

/** 文件名去掉扩展名和版本号：「新品介绍v2.pptx」「新品介绍-终稿.pptx」是同一样东西。 */
export function fileStem(name) {
  return String(name ?? "").replace(/\.[^.]+$/, "").replace(/[\s_-]*(v\d+|第?\d+版|\(\d+\)|（\d+）|终稿|最终版|修改版)$/i, "").trim();
}

/** 说到了这个名字：整个，或者其中连着四个字（「新品介绍发给小周」说的是「秋季新品介绍」）。 */
function saysName(said, stem) {
  const s = String(said), n = [...stem];
  if (n.length < 2) return false;
  return s.includes(stem) || n.some((_, i) => i + 4 <= n.length && s.includes(n.slice(i, i + 4).join("")));
}

/** 什么时候的事，照用户会说的写：刚才、今天上午、昨天、前天、周三、12月3日。 */
export function whenText(at, now = Date.now()) {
  const t = new Date(at), n = new Date(now);
  if (now - at < 30 * 60_000) return "刚才";
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(n) - day(t)) / 86_400_000);
  const part = t.getHours() < 12 ? "上午" : t.getHours() < 18 ? "下午" : "晚上";
  if (days <= 0) return `今天${part}`;
  if (days === 1) return `昨天${part}`;
  if (days === 2) return "前天";
  if (days < 7) return `周${"日一二三四五六"[t.getDay()]}`;
  return `${t.getMonth() + 1}月${t.getDate()}日`;
}

/** 每件是不是同一样东西的几版之一：新的一版、以前的一版，只有一份回 ""。works 新的在前。 */
function versionOf(works, i) {
  if (!works[i].name) return "";
  const stem = fileStem(works[i].name);
  const same = works.map((w, k) => (w.name && fileStem(w.name) === stem && fileKind(w.name) === fileKind(works[i].name) ? k : -1)).filter((k) => k >= 0);
  return same.length < 2 ? "" : i === same[0] ? "最新的一版（改之后的）" : "以前的一版（改之前的，旧版、原来那版）";
}

const label = (w, i) => `第${i + 1}件：${w.what}`;
const statusOf = (w, now) => (w.state === "doing" ? "正在做" : now - w.at < 30 * 60_000 ? "刚做完" : "做完了");

/**
 * 决策模型的问题；没说话、没有做过的事回 null。
 * @param works - qiaoRecentWork() 的几行（正在做的在前，新的在前）。
 * @param front - 屏幕最前面的窗口：「PowerPoint — 部门培训.pptx」。
 * @param before - 刚在电脑上做完的上一句。
 */
export function workQuestion(said, works, { front = "", before = "", now = Date.now() } = {}) {
  const text = String(said ?? "").trim().slice(0, 300);
  if (!text || !works?.length) return null;
  const step = String(before ?? "").trim().slice(0, 200);
  const choice = (instructions, criteria) => ({ type: "choice", instructions, criteria });
  const criteria = Object.fromEntries(works.map((w, i) => {
    const v = versionOf(works, i);
    return [label(w, i), `${whenText(w.at, now)}，${w.name ? `文件「${w.name}」，` : w.title ? `叫「${w.title}」，` : ""}${v ? `${v}，` : ""}${statusOf(w, now)}`];
  }));
  return {
    state: {
      said: text,
      ...(step ? { just_said: step } : {}),
      front_window: String(front).slice(0, 200),
      works: works.map((w, i) => ({ n: `第${i + 1}件`, when: whenText(w.at, now), what: w.what, ...(w.name ? { file: w.name } : w.title ? { title: w.title } : {}), ...(versionOf(works, i) ? { version: versionOf(works, i) } : {}), status: statusOf(w, now) })),
    },
    questions: {
      ref: choice(`用户按快捷键对电脑上的助手小巧说了一句话（said，语音转的字，可能有同音错字）。works 是小巧最近替用户做过、正在做的工作；front_window 是屏幕最前面的窗口；just_said 是用户上一句说的。判断 said 说的是什么。
第几件：要改、要发、要打开、要问、要停的是小巧做的这件工作。内容、时间、版本、文件名对得上，或者说「你做的」「让你做的」「昨天那个」，就是它，不管屏幕上开着什么。没说对象的半截话（再短一点、语气客气点、好了没、别做了、做到哪了）说的是正在做或刚做完的那件，看哪件说得通；但 just_said 刚让它操作电脑（调音量、放大窗口、翻页），接着说的（再大一点、再来一下、换回去）是接着操作电脑。纠正上一句的（不是这个，是某某）说的是纠正以后的那件。照某件再做一份的也算那件。一句话里说了两件事、其中有一件是动小巧做的工作的（先打开某个应用，再把那份发给谁），算那件工作。同一样东西有几个版本，说了第几版、改之前、最新的，就是那一版，不用再问；没说哪一版的算最新的那版。
${MANY}：明说了两件以上都要动。
${SCREEN}：直接操作屏幕上的软件、窗口、网页、开着的文件（打开应用、翻页、放映、关窗口、「这一页」「第三行」），给人发消息、回消息（「给谁说」「告诉谁」「回他」「问他」后面的话只是要发出去的内容，里面提到报告、PPT 也不是要动那件工作），别人做的、别人发来的、用户自己的文件。
${NEW}：和上面都没关系的问题、提醒、要做的新东西。
${UNCLEAR}：有两种以上说得通，动错了会改错文件。比如说「PPT」「这个PPT」要改内容，front_window 开着一份别的 PPT，works 里也有小巧做的 PPT，又没说是哪份（没说「这一页」「第几页」，也没说是昨天的、小巧做的），不管是改颜色、改字、放大都一样；works 里有两件都对得上，没说是哪件；只说「改一下」「加一段」，好几件都可能；说的是以前做的某样东西，works 里没有。`,
      { ...criteria, [MANY]: "两件以上工作都要动", [SCREEN]: "操作电脑、给人发消息、别人的或用户自己的文件", [NEW]: "新的事、随口问的", [UNCLEAR]: "两种以上都说得通，要问用户一句" }),
      object: choice("只看 said 这句话本身：它说没说要动的是什么东西、要做的是什么事？说了：有对象（PPT、报告、微信、窗口、合同），或者是一件完整的事、完整的问题。没说：只有意见或者动作，不知道说的是什么（太长了、换个开头、再短一点、好了没、重新来、再大一点、不行）。",
        { 说了: "知道是什么事、什么东西", 没说: "单听这句不知道说的是什么" }),
      size: choice("said 这件事要做多少。马上：几下就做完或马上有答案（操作电脑、新建或打开一个空白的 PPT、文档、表格，发消息、提醒、查一个东西、写一两句话）。很久：整块的大活（写整篇报告方案手册、做整份 PPT 或表格、调研很多家、处理一大批文件）。",
        { 马上: "几下做完", [LONG]: "一整块大活，做完再告诉用户" }),
      which: choice("said 说到了某份文件（PPT、文档、报告、表格）的话，单看这句话，说清楚是哪一份了吗？works 是助手小巧做过的，front_window 是屏幕上开着的。只说「PPT」「这个PPT」「文档」「报告」「表格」是没说清；前面带了「你做的」「让你做的」「你给我的」「昨天」「今天上午」就是说清了，不用再说标题；带了「谁发来的」「谁给我的」是说清了，是屏幕上的或者用户自己的。",
        { [SAID_BOT]: "说了你做的、你给我的、昨天、上次、第几版、改之前，或者说了只有 works 里那份才有的名字、主题", [SAID_SCREEN]: "说了这一页、第几页、第几行、选中的、现在开着的，别人发来的、别人给的，或者说了 front_window 那份文件的名字、主题", [NOT_SAID]: "只说了是 PPT、文档、报告、表格，没说是哪一份", [NO_FILE]: "说的不是文件" }),
      act: choice("said 要做的是哪一种？", { [EDIT]: "改文件里面的字、图、颜色、排版、页数，或者对内容提意见", [SEND]: "把文件发给别人、发到群里", [OTHER]: "打开、关掉、翻页、放映、放大窗口、问问题、发一句话、叫停、别的事" }),
      op: choice("只看 said 的动词和意思：用户想要的是哪一种？说到「太小、太长、加上、删掉、换成、不要某一段、标红」这些具体改法的，都是改内容。", {
        [EDIT]: "提出具体要改哪里、加什么、删什么、换什么，或者对内容不满意", [SEND]: "发给某人、发到群里", 打开文件: "打开、给我看看文件本身", 问做到哪了: "问句：做到哪了、好了没、怎么样了、都到哪了；把正在做的调出来",
        整件不做了: "整件工作不用做了、停下、先别写了", 撤回改动: "把已经改过的恢复成改之前的：改回去、撤回、恢复成原来的、还是要改之前的", [OTHER]: "新的事、操作电脑、随口问的" }),
      kind: choice("said 说到的文件是哪一类？", { PPT: "PPT、幻灯片、演示", 文档: "文档、报告、方案、合同、信", 表格: "表格、报表、Excel", 没说: "没说到文件，或者听不出是哪类" }),
      ver: choice("said 说没说要的是文件的哪一版？", { 说了: "说了第几版、最新的、改过的、原来的、旧的、改之前的", 没说: "没提是哪一版" }),
      ...(step ? { cont: choice("just_said 是用户刚说完、电脑上刚做完的上一句，said 是接着说的。said 是不是接着调刚才那一步？",
        { [SAME_STEP]: "同一个动作再来一点、反过来、换个方向、换一个、撤回（刚调了字号、音量、窗口位置、翻页、放歌，接着说小一点、再来、下一个、放回去）", 另外的事: "说的是别的东西、别的事，或者在纠正弄错了对象" }) } : {}),
    },
  };
}

/**
 * 决策模型的回答 → `{ to, at?, why, confidence }`：
 * to："work" 是做过的那件（at 从 0 数）；"many" 不止一件；"ask" 要问一句（why: clash 撞车、versions 几版要发、unclear）；
 * file 话里说到了文件；"list" 问都到哪了；op 要拿它怎么样（edit / send / open / list / stop / undo，没定是 ""）；"long" 新的大活；"screen" 电脑上的、小事；"unsure" 拿不准。没回 null。
 */
export function workVerdict(res, works, { front = "", before = "", now = Date.now(), said = "" } = {}) {
  if (!res?.answers) return null;
  const of = (k) => choiceOf(res.answers[k]);
  const ref = of("ref"), which = of("which"), act = of("act"), kind = of("kind"), size = of("size"), object = of("object"), cont = of("cont"), ver = of("ver");
  const op = of("op");
  const sure = op.confidence >= WORK_MIN ? OP[op.choice] ?? "" : "";
  const aim = sure || (act.choice === SEND ? "send" : act.choice === EDIT ? "edit" : "");
  // 话里有没有说到文件：没说到的（「关掉吧」「往下滑」）不给大模型带她做过的文件
  const file = aim === "edit" || aim === "send" || which.choice === SAID_BOT || (which.choice !== NO_FILE && ["PPT", "文档", "表格"].includes(kind.choice));
  const out = (to, more = {}) => ({ to, confidence: ref.confidence, op: aim, file, ...more });
  // 撤回刚改的：不用说是哪份（最近改的那份）
  if (sure === "undo" && ref.choice !== SCREEN && !(cont.choice === SAME_STEP && cont.confidence >= WORK_MIN)) { const n = works.findIndex((w, i) => label(w, i) === ref.choice); return out("work", n >= 0 ? { at: n } : {}); }
  if (cont.choice === SAME_STEP && cont.confidence >= WORK_MIN) return out("screen", { why: "same step" });
  const open = fileKind(front);
  const mine = works.some((w) => w.name && String(front).includes(w.name));
  if (open && !mine && works.some((w) => fileKind(w.name) === open) && act.choice === EDIT
    && which.choice === NOT_SAID && which.confidence >= UNCLEAR_MIN && (kind.choice === open || kind.choice === "没说")) return out("ask", { why: "clash" });
  const at = works.findIndex((w, i) => label(w, i) === ref.choice);
  if (act.choice === SEND && (at >= 0 || ref.confidence < WORK_MIN) && !(ver.choice === "说了" && ver.confidence >= WORK_MIN)
    && works.some((_, i) => (at < 0 || i === at) && versionOf(works, i))) return out("ask", { why: "versions" });
  // 说了名字、那份有几版、要发出去：不管判成什么都问
  const named = act.choice === SEND && ver.choice !== "说了" ? works.findIndex((w, i) => w.name && saysName(said, fileStem(w.name)) && versionOf(works, i)) : -1;
  if (named >= 0) return out("ask", { why: "versions", at: named });
  // 「都到哪了」：列出全部
  if (sure === "list" && at < 0 && act.choice === OTHER && ![SCREEN, NEW].includes(ref.choice) && works.some((w) => w.state === "doing")) return out("list");
  // 刚在电脑上做完一步，手边又没有她正在做、刚做完的：没说对象、没说到文件的半截话（「不对」「点个赞」）是接着说电脑
  const hot = works.flatMap((w, i) => (w.state === "doing" || now - w.at < 30 * 60_000 ? [i] : []));
  const onScreen = Boolean(String(before ?? "").trim()) && !hot.length && object.choice === "没说" && object.confidence >= WORK_MIN && which.choice === NO_FILE;
  // 没说对象的半截话，又不是在说屏幕上的：正在做、刚做完的只有一件就是它，不然问一句
  if (object.choice === "没说" && object.confidence >= WORK_MIN && (ref.choice === NEW || (ref.choice !== SCREEN && ref.confidence < UNCLEAR_MIN))) {
    if (onScreen) return out("screen", { why: "going on" });
    return hot.length === 1 ? out("work", { at: hot[0], why: "the only one at hand" }) : out("ask", { why: "unclear" });
  }
  // 拿不准、又是要改内容的：问一句，不去碰屏幕上那份
  const unsure = (more) => (act.choice === EDIT && act.confidence >= WORK_MIN && which.choice !== SAID_SCREEN && size.choice !== LONG && works.some((w) => w.name) ? out("ask", { why: "unsure" }) : out("unsure", more));
  if (!(ref.confidence >= WORK_MIN)) return unsure();
  // 小题之间对不上：要改、要发小巧做的那份，却说是电脑上的；要改已经有的，却说是新的大活。不硬定
  const touches = act.choice === EDIT || act.choice === SEND;
  if (touches && act.confidence >= WORK_MIN && ((ref.choice === SCREEN && which.choice === SAID_BOT && which.confidence >= WORK_MIN) || (ref.choice === NEW && size.choice === LONG && which.choice !== NO_FILE))) return unsure({ why: "answers disagree" });
  if (ref.choice === UNCLEAR) return onScreen ? out("screen", { why: "going on" }) : out("ask", { why: "unclear" });
  if (at >= 0) return out("work", { at });
  if (ref.choice === MANY) return out("many");
  return ref.choice === NEW && size.choice === LONG && size.confidence >= LONG_MIN ? out("long") : out("screen");
}

/** 屏幕最前面的窗口（seer.windows() 的列表，前面的在前；Qiao 自己的不算）：「应用 — 标题」，没有回 ""。 */
export function frontText(windows, own = () => false) {
  const w = (windows ?? []).find((x) => x?.onScreen !== false && x?.owner && !own(x));
  return w ? `${w.owner}${w.title ? ` — ${w.title}` : ""}` : "";
}

/**
 * 小巧最近做过的事，留在手边：说话时不等着列。take() 马上回手上这份，过了 freshMs 就在后面重列一次。
 * read 出错、列不出来当没有。
 */
export function createWorkShelf({ read, now = Date.now, freshMs = 20_000, log = () => {} }) {
  let rows = [], at = -Infinity, busy = null;
  const refresh = () => {
    busy ??= Promise.resolve().then(read).then((r) => { rows = Array.isArray(r) ? r : []; }, (error) => { rows = []; log(`quick: recent work not read: ${error?.code ?? error?.name ?? "error"}`); })
      .finally(() => { at = now(); busy = null; });
    return busy;
  };
  return {
    refresh,
    take() { if (now() - at > freshMs) void refresh(); return rows; },
    /** 旧了就先重列，最多等 waitMs。 */
    async fresh(waitMs = 150) {
      if (now() - at > 2000) await Promise.race([refresh(), new Promise((r) => setTimeout(r, waitMs))]);
      return rows;
    },
  };
}
