/**
 * 边说边做（用户 12-18：「说一半就开始做」只到打开应用，后面说的模型要等整句说完才知道）。
 *
 * 一条流程（用户 12-18：提前打开和边说边做功能重复，合成一个）：快捷输入按住说话时，lib/quick.js 每段转出来的字
 *   1. 先猜要用哪个应用，猜中就马上打开（lib/preopen.js，决策模型，不等大模型）；
 *   2. 用户停顿（连着两段转出来的字一样）时把听到的半句交给 Agent，开始这一轮，告诉它刚开好的应用（不再自己去开、去等）；
 *      不停顿时每来一段新的字问决策模型第一步定了没有（readyQuestion，12-20），定了也开始，哪个先到按哪个；
 *   3. 之后每次停顿把听到的整句插话（steer）进去；说完再插一句「说完了，整句是……」。
 * 一个开关管这整条（下面的 EARLY_ON / QIAO_QUICK_EARLY）；关了照旧说完再交，提前打开只在消息到了时做（index.js）。
 * 用户还在说的时候（这个会话「在听」），宿主只放行看、找、点开这类操作（readOnlyCall）；打字、按键、发送、提交、
 * 跑命令、问用户……都先挂着（不执行也不回），说完了再定：
 *   - 模型写这一步时看到的就是整句（sameWords）：照做；
 *   - 用户只是在后面接着说（前面的字没变，addsOn），这一步又不会发出、提交、删掉什么（goesAhead：找、点开、往有名字的
 *     框里填、不是回车删除的按键）：照做（12-18：在搜索框里找「文件传输助手」挂着，说完多了「发你好」就退回重写，白等一步）；
 *   - 整句变了（改了口），或者这一步会发出东西：不做，把整句告诉模型，让它重写这一步（heldReason）；
 *   - 说一半不说了（Esc、没听清）：不做。
 * 话是输入法的语音写进输入框的（用户 12-21）：放行的看、找、点开里，会调前台、用键盘、动真实鼠标的驱动调用也先等
 * （holdingCalls），这句话交出去或丢了再做，不把输入框的键盘抢走。
 * 这一轮要结束时（agent/turn-stopping）还在听：等用户说完，说完那句插话进来，这一轮接着做（不是先回「要发什么？」就停）。
 *
 * 纯逻辑：dsh 的事件、工具拦截在 index.js 接上，发话在 quick.js。
 */
import { tunable } from "./tuning.js";
import { choiceOf } from "./decide.js";
import { parseScript, REPEAT_RISKY } from "./commands.js";
import { actsOnScreen } from "./gate.js";
import { directTools } from "./quick-tools.js";

/**
 * 总开关（用户 12-18：先合到 cua 分支试，不要了可以关）。改成 false 整个关掉，照旧说完再交：开发版插件热更新，保存就生效。
 * 环境变量 QIAO_QUICK_EARLY 优先：=0 关、=1 开（启动 App 时 open --env 给）。每段录音都重新看一次。
 */
export const EARLY_ON = true;

/** 现在开不开边说边做（env 默认 process.env）。 */
export function earlyEnabled(env = process.env) {
  const v = String(env?.QIAO_QUICK_EARLY ?? "").trim().toLowerCase();
  if (["0", "off", "false", "no"].includes(v)) return false;
  if (["1", "on", "true", "yes"].includes(v)) return true;
  return EARLY_ON;
}

/** 在听最多多久（快捷输入一句最多录 60 秒左右）：过了自动当「没说完」放开，挂着的操作不做，这一轮能结束。 */
export const LISTEN_MAX_MS = 90_000;
/** 半句至少几个字才开始这一轮（「嗯」「那个」不值得叫大模型）。 */
export const EARLY_MIN_CHARS = 4;

/**
 * 不等停顿就开始（12-20：一口气说完中间不停，停顿那条规则要等到快说完才开始，打开应用以后真正要做的事干等）：
 * 每来一段新的字就问决策模型「第一步要做的事说清了吗」（readyQuestion），能开始、置信度够就像停顿那样开始这一轮。
 * 停顿时开始的老规则照旧，哪个先到按哪个。开始以后照旧只放行看、找、点开（readOnlyCall），说完再做别的。
 * 单独的开关：改成 false 只关这一条（停顿时开始照旧）；环境变量 QIAO_QUICK_EARLY_READY=0 / 1 优先。总开关关了它也关。
 */
export const EARLY_READY_ON = true;

/** 现在开不开「不等停顿就开始」（总开关 earlyEnabled 也要开）。 */
export function earlyReadyEnabled(env = process.env) {
  if (!earlyEnabled(env)) return false;
  const v = String(env?.QIAO_QUICK_EARLY_READY ?? "").trim().toLowerCase();
  if (["0", "off", "false", "no"].includes(v)) return false;
  if (["1", "on", "true", "yes"].includes(v)) return true;
  return EARLY_READY_ON;
}

/** 两次问「能开始了吗」至少隔多久（输入框每 0.45 秒发一段，每段都问太密；同时只问一个）。 */
export const READY_GAP_MS = 400;

const READY_INSTRUCTIONS = [
  "用户正在用语音给电脑上的助手说一件事，还没说完。heard 是到现在听到的半句（语音转的字，可能有同音错字，最后几个字可能刚说了一半）。",
  "宿主可以现在就把这半句交给助手先做起来，用户后面说的话会再告诉助手（补充、改口都行）。先做的只是看、找、点开，不会发送、提交。",
  "只判断：除了打开哪个应用以外，助手要做的第一步是不是已经说清楚、可以先动手了？",
  "能开始：已经说了打开应用以后先做的具体一步，而且这一步要的东西说全了——找哪个人或群、搜什么词、看哪一块、点开哪个、算什么、新建什么。后面的话只是接着往下说，不会推翻这一步。",
  "名字要看是不是说完了：人名、群名、文件名、要搜的词停在半截（「找到产品」后面可能是「产品部的群」，「找到星岑数字」后面可能还有「工作群」），或者最后几个字不像一个完整的名字、像是识别还没认准，都算没说全。",
  "继续听：只说了应用的名字，或者只说了打开、启动、切到某个应用（打开应用宿主已经在做，不算第一步）；第一步要找的人、群、文件、词还没说完（名字说到一半、最后几个字像被截断）；只说了「帮我」「那个」「给」「搜一下」「找到」这种还没说对什么的开头；在想、在犹豫、刚说了「不对」像要改口；在提问、闲聊、讲经过，不是让助手做事。拿不准选继续听。",
].join("\n");

/**
 * 决策模型的问题：这半句里第一步要做的事确定了没有。opened：说到一半已经打开（或正要打开）的应用的名字。
 * @returns `{ state, questions }`；没字回 null。
 */
export function readyQuestion(heard, opened = [], { talk = false } = {}) {
  const text = String(heard ?? "").trim();
  if (!text) return null;
  const apps = (Array.isArray(opened) ? opened : []).filter(Boolean).map(String);
  return {
    state: {
      task: talk ? "麦克风一直开着，heard 是刚听到的半句，后面可能还有；可能是用户对电脑上的助手说的，也可能是旁边的人在说话。" : "用户按住说话键在说一件要电脑上的助手做的事，还没松开。",
      heard: text.slice(0, 300),
      ...(apps.length ? { opened: `宿主已经在打开：${apps.join("、")}` } : {}),
    },
    questions: { ready: { type: "choice", instructions: READY_INSTRUCTIONS, criteria: {
      能开始: "打开应用以外的第一步已经说清、说全了（找谁、搜什么、看哪里、点开什么、算什么），可以先动手",
      继续听: "只有应用名字或「打开某个应用」，第一步要的东西没说完，只是个开头，在犹豫、改口，或者不是让助手做事",
    } } },
  };
}

/**
 * 能开始的置信度要到这么多。12-20 在这一版决策模型上量的（造的半句 100 条，每条问 2 遍：
 * 先写的 60 条定问法和门槛，后写的 40 条留出，含 12-20 那句话实际的几段）：
 *   「继续听」的半句里最高的是说到一半的名字（「找到星岑书」0.84、「找到我」0.66），只有应用名、「打开 XX」的都是 0.00；
 *   0.93 时先写的 60 条开始对 54/60、开错 0；留出的 40 条开始对 32/40、开错 2（都是「打开邮件，找到张总」，这句其实能开始）；
 *   0.95 起开始对的往下掉（51/60、26/40），开错的不再少；一次约 0.17 秒（p90 0.19 秒，最慢 0.33 秒）。
 * 开早了代价不大（开始以后照旧只放行看、找、点开，说完再按整句定；答案回来时识别又改了那半句也不开始），
 * 开晚了就是原来的样子（等停顿或说完）。决策模型换了版本、问法改了，都要重跑再定。
 */
export let READY_MIN = 0.93;
tunable("ready", READY_MIN, [0.9, 0.99], (v) => { READY_MIN = v; });

/** 决策模型的回答 → `{ go, confidence }`：go 是能开始、置信度到 min；继续听、不到 min、读不出都是 false。confidence 是「能开始」的。 */
export function readyAnswer(result, min = READY_MIN) {
  const { choice, confidence } = choiceOf(result?.answers?.ready);
  const p = choice === "能开始" ? confidence : choice === "继续听" ? 1 - confidence : 0;
  return { go: choice === "能开始" && confidence >= min, confidence: Number.isFinite(p) ? p : 0 };
}

/** 决策模型的回答 → true 能开始（readyAnswer 的 go）。 */
export function readyGoes(result, min = READY_MIN) {
  return readyAnswer(result, min).go;
}

/** 说到一半已经替用户打开的应用（app：名字）：模型不用再开、再等。 */
/** app：一个应用的名字，或按打开先后的几个（最后一个在最前面）。 */
function openedNote(app) {
  const names = (Array.isArray(app) ? app : [app]).filter(Boolean).map(String);
  if (names.length === 0) return "";
  if (names.length === 1) return `「${names[0]}」已经打开到最前面了，不用再打开，也不用等它。`;
  return `${names.map((n) => `「${n}」`).join("")}都已经打开了，最前面的是「${names.at(-1)}」，不用再打开，也不用等它们。`;
}

/** 交给 Agent 的第一句（用户还在说）。app：说到一半已经打开的应用的名字（几个的话按打开先后）。 */
export function earlyMessage(text, app = "") {
  return `${text}${EARLY_TAIL}，上面是说到一半听到的，后面还会接着说（补充或改口）。${openedNote(app)}现在可以先看界面、找到要用的地方（找联系人、搜东西这类可以先写，用户说完就接着做）；发送、提交、跑命令、问用户这些等用户说完再做，也别先问用户要说什么。`;
}

/** 用户停顿时插话进去：目前听到的整句（app：这之后才打开的应用）。 */
export function progressMessage(text, app = "") {
  const note = openedNote(app);
  return `${PROGRESS_HEAD}${text}${note ? `${OPENED_HEAD}${note}` : ""}`;
}

/**
 * 说完了。same：和上一次告诉模型的一样。heard：上一次告诉模型的（目前听到的）。
 * app：说的应用名对不上（lib/target.js 附了一句）。这时前后听到的又对不上（不是在后面接着说）：两次都是转写，哪次都可能听错，不说以整句为准（用户 12-22：「关掉 Safari」
 * 整句转成「关掉 Siri」，写着以整句为准，模型就放心照字面做了）。人名、内容前后不一样的照旧以整句为准，不用问用户。
 */
export function finalMessage(text, same, heard = null, { app = false } = {}) {
  if (same) return "[Qiao] 用户说完了，就是上面这句。现在可以打字、发送、提交了。";
  if (app && heard && !addsOn(heard, text)) return `[Qiao] 用户说完了。${TWICE_HEAD}${heard}${TWICE_MID}${text}${TWICE_TAIL}说的到底是什么，对着屏幕上开着的窗口和前面说过的来定，对不上就先问用户一句。`;
  return `[Qiao] 用户说完了，整句是：${text}\n按这句做；和前面听到的不一样的，以这句为准。`;
}

const TWICE_HEAD = "同一句话前后听到的不一样：说到一半听到「";
const TWICE_MID = "」，说完听到「";
const TWICE_TAIL = "」。两次都是语音转的，都可能听错；";

const EARLY_TAIL = "\n\n[Qiao] 用户正在用语音说这句话";
const PROGRESS_HEAD = "[Qiao] 用户还在说，目前听到的整句：";
const OPENED_HEAD = "\n[Qiao] ";
const FINAL_HEAD = "[Qiao] 用户说完了";

/**
 * 会话里的一条用户消息是不是边说边做发的：`{ kind: "early"|"progress"|"final", heard }`（heard：里面用户说的话，
 * 「就是上面这句」那种没有，是 null）；不是回 null。index.js 拿它把用户的话和我们加的说明分开。
 */
export function listenText(message) {
  const s = String(message ?? "");
  const tail = s.indexOf(EARLY_TAIL);
  if (tail > 0) return { kind: "early", heard: s.slice(0, tail) };
  if (s.startsWith(PROGRESS_HEAD)) {
    const rest = s.slice(PROGRESS_HEAD.length);
    const note = rest.indexOf(OPENED_HEAD);
    return { kind: "progress", heard: note >= 0 ? rest.slice(0, note) : rest };
  }
  if (s.startsWith(FINAL_HEAD)) {
    const twice = s.startsWith(`${FINAL_HEAD}。${TWICE_HEAD}`) ? s.indexOf(TWICE_MID) : -1;
    if (twice >= 0) return { kind: "final", heard: s.slice(twice + TWICE_MID.length, s.lastIndexOf(TWICE_TAIL)) };
    const m = /^\[Qiao\] 用户说完了，整句是：([\s\S]*)\n按这句做；/.exec(s);
    return { kind: "final", heard: m ? m[1] : null };
  }
  return null;
}

/**
 * 比字用的：全角半角统一（NFKC）以后，只去掉句子里的标点和空白——逗号、句号、顿号、叹号、问号、分号、省略号、引号、括号；
 * 冒号只在不是两边都是数字时去掉（「3:30」留着），英文句点只在后面是空白或句尾、前面是空白时去掉（「1.5」「a.com」留着）。
 * 别的符号（- / % + @ # 等）都留着，大小写不变（12-21 复审：「15万」和「1.5万」、「-5度」和「5度」、「ABC」和「abc」不是一句话）。
 */
// 「\.{2,}」：NFKC 把「…」变成「...」，连着的英文句点当省略号去掉（单个的「1.5」「a.com」不动）
const LOOSE_MARKS = /[\s,，!！?？;；、。…"'“”‘’「」『』（）()[\]【】《》〈〉]|\.{2,}|(?<!\d):|:(?!\d)|\.(?=\s|$)|(?<=\s|^)\./gu;
export function looseWords(s) {
  return String(s ?? "").normalize("NFKC").replace(LOOSE_MARKS, "");
}

/**
 * 两句话是不是一样：句子里的标点、空白、全角半角不算（12-21 复审：说完后再识别一遍的整句常只差几个逗号、句号，
 * 以前只不算句末的标点，中间多个逗号就当改了口，拒掉已经写好的一步、又插一遍）。数字里的符号、大小写算（looseWords）。
 */
export function sameWords(a, b) {
  return a !== null && b !== null && looseWords(a) !== "" && looseWords(a) === looseWords(b);
}

/** 整句只是在模型看到的那句后面接着说（前面的字一个没变，后面多了话）。 */
export function addsOn(seen, final) {
  const norm = (s) => String(s ?? "").replace(/[。．.!！?？，,、；;：:…\s]+$/u, "").replace(/\s+/g, " ").trim();
  const a = norm(seen);
  const b = norm(final);
  return seen !== null && final !== null && a !== "" && b.length > a.length && b.startsWith(a);
}

// 挂着的这一步还照不照做（决策模型，用户 12-18：「正则总会有遗漏」）：只看前面的字没变（addsOn）会把后面的改口
// （「给张三，不对，给李四」）当成接着说，把搜张三放出去；转写把前面几个字改对了（张散 → 张三）又会退回重写。
const HELD_INSTRUCTIONS = [
  "这一步只是做整件事路上的一步（打开、找到、搜出、点开要用的地方），本来就不用把整句要的事做完，做完以后助手会接着往下做。",
  "只判断：用户说完的整句，有没有推翻这一步？",
  "没推翻（照做）：整句是在后面接着说下去、补充要做什么、要发什么内容；或者语音转写改了前面几个字但这一步用的名字和词没变。整句里这一步找的人、搜的词、点的地方还是要用的，就是没推翻，哪怕整句后面还要做别的事、内容改了几个字。",
  "推翻了（重写）：用户改口换了这一步用的东西（不对、不是…是…、换成、改成别的人或地方或应用），说算了、不要了、先做别的；或者这一步搜的、填的名字和整句里的不一样（错字、半截、换了人）。",
].join("\n");

/** 决策模型的问题：挂着的这一步（commands：desktop act 的那几行）照不照做。 */
export function heldQuestion(seenThen, final, commands) {
  return {
    state: {
      task: "用户在用语音给电脑上的助手说一件事。用户还没说完时，助手按当时听到的半句写好了下一步操作，先挂着没做。现在用户说完了。",
      heard_then: String(seenThen ?? "").slice(0, 300),
      step: String(commands ?? "").slice(0, 400),
      final: String(final ?? "").slice(0, 300),
    },
    questions: { held: { type: "choice", instructions: HELD_INSTRUCTIONS, criteria: { 照做: "整句没推翻这一步：这一步找的、搜的、点的，整句里还是要用的", 重写: "整句推翻了这一步：改口换了它用的东西、不要了、先做别的，或者它用的名字和整句里的不一样" } } },
  };
}

/** 插进来的话判成和正在做的无关的另一件事（addOnQuestion 的一个选项）。 */
export const ADD_ON_OTHER = "另一件";
/** 插进来的话只是问问正在做的这件（怎么这么慢、现在什么情况、找到了吗、后天呢）。 */
export const ADD_ON_ASK = "问问这件事";

// 助手正在做时用户又说了一句（另按了一次说话键、一直听时的下一句、或者打的字）：补充的话不打断它，等这一步做完、下一步开始前交给它；
// 问问这件事的也不打断，照样交给它（12-17 私聊实测，真实插话里约 28% 是这种）；改口的话照旧插进这件事（模型在想就打断重想）；
// 说的是和这件无关的另一件事（用户 12-21：新说的事插进前一件，前一件没停、新的也没好好做），先停下正在做的，新的另起一件（lib/quick.js）。
// 一律问决策模型，前面的字没变也要问（「给张三发你好，不对，发给李四」开头没变，却是改口）。
// latest 是助手最近说的一句：「后天呢」这种省略的说法要对着它才知道是在接着问。
const ADD_ON_INSTRUCTIONS = [
  "助手正在电脑上做用户交代的事（doing 是用户之前说的话，latest 是助手最近说的一句，可能没有）。用户这时又说了一句 said（语音转的字，可能有同音错字）。",
  "只判断：这句对正在做的这件事来说是补充、改口、问问这件事，还是另一件事？",
  "补充：没改前面说的，只是加上做完以后接着要做的事（然后、再、顺便、最后、对了、另外）、补充细节或要发的内容、多一个要求；告诉助手一个情况、一句客气话（辛苦了、谢谢、不急）也算这一项。",
  "改口：还是前面那件事，但改掉或推翻了其中说的——不对、不是…是…、换成别的人或应用或内容、不要了、算了、先别、停、换个做法；或者指出助手正在做的错了。",
  `${ADD_ON_ASK}：问正在做的这件事本身——做到哪了、怎么这么慢、找到了吗、结果是什么、为什么这样做、这件事该怎么办，或者顺着助手刚说的接着问（省略的说法，比如问完明天再问「后天呢」）。`,
  `${ADD_ON_OTHER}：和前面那件事、助手刚说的都无关的新的一件——问不相干的问题、要做不相干的事；没有接在前面那件后面，也不是在改它、问它、跟它说情况。只要和前面那件或助手刚说的沾得上边，就不是这一项。`,
  "拿不准选改口。",
].join("\n");

/** 决策模型的问题：插进来的这句（said）是补充、改口、问问这件事，还是另一件事。doing：这件事里用户前面说的话；latest：助手最近说的一句。 */
export function addOnQuestion(doing, said, latest = "") {
  const last = String(latest ?? "").trim();
  return {
    state: {
      task: "用户在用快捷输入给电脑上的助手交代事情，助手正在做。",
      doing: String(doing ?? "").slice(-300),
      ...(last ? { latest: last.slice(-120) } : {}),
      said: String(said ?? "").slice(0, 300),
    },
    questions: { addon: { type: "choice", instructions: ADD_ON_INSTRUCTIONS, criteria: {
      补充: "没改前面说的，只是加上接着要做的事、补充细节或内容、多一个要求",
      改口: "还是前面那件事，改了或推翻前面说的（不对、换成、不要了、先别、停），或者说助手做错了",
      [ADD_ON_ASK]: "问正在做的这件事（进度、结果、为什么），或者顺着助手刚说的接着问",
      [ADD_ON_OTHER]: "和前面那件事、助手刚说的都无关的另一件事：问不相干的、做不相干的",
    } } },
  };
}

/**
 * 补充、问问这件事的置信度要到这么多才不打断；不到、改口、读不出都照旧打断重想（打断只是慢一点，该打断的没打断是照错的做下去）。
 * 12-20 造的 30 句（补充 15、改口 15）各问 2 遍：补充最低 0.997，改口最高 0.19（「先去飞书看看有没有新消息」），一次约 0.17 秒。
 * 12-21 四选一的问法在插话对照集（12-17 私聊真实插话 104 句 + 合成 116 句，按「补充 / 纠正 / 叫停 / 问问 / 新事」标过）上各问 2 遍：
 * 叫停 28 句判成补充、问问的最高 0.126，一句都不到 0.9；0.7～0.9 之间判成补充的有「不要用今天的」「只翻译前 8 条就行」这种改口，
 * 所以还是 0.9。到 0.9 不打断的：补充、纠正 110 句里 41～42 句（纠正本来就该打断），问问 50 句里 28～29 句。一次 p50 约 0.16 秒。
 */
export const ADD_ON_MIN = 0.9;

/**
 * 判成另一件事的置信度要到这么多才停下正在做的那件、另起（停错了正在做的事要重说，拿不准照旧插进去）。
 * 12-21 同一个对照集按快捷输入的意思重标：该停的 8 句（没接在前面那件后面的新事：查天气、查汇率、让人做别的事）、
 * 不相干的顺口一问 10 句（今天几号、2 的 20 次方），其余 199 句不能停（补充、改口、叫停、问这件事、客气话、用然后 / 顺便 / 另外
 * 接在后面的新事）。各问 2 遍，不能停的判成另一件、置信度最高 0.988（「我怎么访问 debian gui」，本来就标拿不准）、
 * 拿得准的最高 0.877（「有使用 ffmpeg 吗」）。门槛 0.99：不能停的 0 句停下，该停的抓 4/8，顺口一问抓 9/10；
 * 0.9：拿得准的不能停 0 句、拿不准的 2 句会停，该停的抓 5/8。宁可漏停（照旧插进去，最多慢一点）不误停，取 0.99。
 * 没加「问问这件事」那版（三选一）：不能停的到 0.99 还有 5 句会停（问这件事的 40 句里 32 句判成另一件）。
 * 12-21 定稿 §5：判成另一件不再停掉正在做的那件——不碰同一个应用就两件一起做，碰同一个应用只是先暂停、新的做完能「继续」
 * （lib/quick.js makeWay）。误判的代价只剩多开一件或者暂停一下，门槛改回 0.9（重跑的数在 quick.js makeWay 的说明里）。
 */
export const ADD_ON_OTHER_MIN = 0.9;

/**
 * 决策模型的回答 → `{ addOn, ask, other, confidence, choice, chosen }`：addOn 是补充、ask 是问问这件事，置信度到 min；
 * other 是另一件事且置信度到 otherMin。confidence 是「补充」的；choice 是选中的那一项，chosen 是它的置信度（日志用）。
 */
export function addOnAnswer(result, min = ADD_ON_MIN, otherMin = ADD_ON_OTHER_MIN) {
  const { choice, confidence } = choiceOf(result?.answers?.addon);
  const probs = result?.answers?.addon?.probabilities;
  const p = choice === "补充" ? confidence : typeof probs?.补充 === "number" ? probs.补充 : choice === "改口" ? 1 - confidence : 0;
  return {
    addOn: choice === "补充" && confidence >= min,
    ask: choice === ADD_ON_ASK && confidence >= min,
    other: choice === ADD_ON_OTHER && confidence >= otherMin,
    confidence: Number.isFinite(p) ? p : 0,
    choice: typeof choice === "string" ? choice : "",
    chosen: Number.isFinite(confidence) ? confidence : 0,
  };
}

// 宿主正在直接做上一句（几秒的事）、用户又说了一句（12-22：「关掉 WPS」「不用保存」把前一句打断了）：前一句还照做就让它做完，
// 不照做才马上停。和 addOnQuestion 不是一回事：那一题问要不要打断大模型重想，「不用保存」在那里算改口。
const STILL_INSTRUCTIONS = [
  "用户在连着给电脑上的助手下指令。助手正在做 doing 这一句，还没做完，用户又说了 said（语音转的字，可能有同音错字）。",
  "只判断：doing 这一句让做的动作，还要不要照样做完？",
  "照样做完：said 是接着要做的下一件（前一句做完再做这件，说不说「然后」都算）、和前一句无关的另一件、补充前一句怎么做（关掉、退出时说「不用保存」「直接关」，是还要关）、催一下、问一句。",
  "马上停：said 说前一句不做了、先别做、停一下、说错了；或者把前一句的动作、对象、内容、方向换成了别的（不对、改成、换成别的人或应用；放到右边 → 放左边），照原样做完就做错了。",
].join("\n");

/** 决策模型的问题：正在做的这句（doing）还要不要照样做完。 */
export function stillQuestion(doing, said) {
  return {
    state: { doing: String(doing ?? "").slice(-300), said: String(said ?? "").slice(0, 300) },
    questions: { still: { type: "choice", instructions: STILL_INSTRUCTIONS, criteria: {
      照样做完: "said 是下一件、另一件、补充前一句怎么做、催、问：前一句照做",
      马上停: "said 不要前一句了，或者把它的动作、对象、内容、方向改了",
    } } },
  };
}

/** 照样做完的置信度要到这么多；不到、没回都马上停。12-22 编的 27 组各问 5 遍：该做完的最低 0.94，该停的误判最高 0.83。 */
export const STILL_MIN = 0.9;
export function stillGoes(result, min = STILL_MIN) {
  const { choice, confidence } = choiceOf(result?.answers?.still);
  return choice === "照样做完" && confidence >= min;
}

/** 照做的置信度要到这么多才放行。 */
export const HELD_GO_MIN = 0.95;

/** 决策模型的回答 → true 照做；重写、不到 HELD_GO_MIN、读不出都是 false。 */
export function heldGoes(result, min = HELD_GO_MIN) {
  const { choice, confidence } = choiceOf(result?.answers?.held);
  return choice === "照做" && confidence >= min;
}

/**
 * 挂着的这一步说完以后怎么办：null 照做；否则是不做的理由（给模型看）。
 * ahead：这一步不会发出、提交、删掉什么（goesAhead）：用户只是接着说了下去（addsOn）时照做。
 */
export function heldReason(seenThen, final, ahead = false) {
  if (final === null) return "用户没说完就不说了（取消了、没听清、等太久），这一步没有执行。别再做这件事，等用户重新说。";
  if (sameWords(final, seenThen)) return null;
  if (ahead && addsOn(seenThen, final)) return null;
  return `这一步是用户还没说完时写的，没有执行。用户说完了，整句是：「${final}」。按整句重新决定这一步（前面听到的和整句不一样的，以整句为准）。`;
}

/** 用户还在说时照样放行的工具（只读：看文件、搜、读网页、查记录）。其他没列的一律等说完。 */
const READ_TOOLS = /^(read|read_image|glob|grep|web_search|web_fetch|skill|todo\w*|get_goal|job_list|job_output|schedule_list|schedule_view|terminal_read|terminal_list|list_\w+|session_(search|event_search|trace|event_trace|event_read)|cordis_inspect)$/;
/** act 里说完前也能做的行：找、点开（不像发送、提交、删除的）、等、核对。 */
const LOOK_VERBS = new Set(["find", "click", "doubleclick", "wait", "expect"]);
/** 单步 cua 里只读的方法。 */
const RAW_READS = /^(getState|getApp|listApps|listWindows|screenshot|getAccessibilityTree|capabilities)$/;
/** 像发送、提交、删除、付款的按钮（找、点这些也等说完）。 */
const RISKY = new RegExp(`${REPEAT_RISKY.source}|发出|保存|确定|好的|\\bok\\b|\\bdone\\b|完成`, "i");

/**
 * act 里 `skip N if 会话 = X`（也写 `chat =`）这种行：宿主只读界面，当前会话已经是 X 就跳过下面 N 行，本身不动界面、
 * 不发出东西，和 wait、expect 一样放行。只认行首是 `skip `；被跳过的那几行照旧逐行判断，不因为前面有 skip 就放宽。
 * @returns `{ script: 去掉 skip 行的指令, skips: 去掉了几行 }`
 */
function withoutSkips(commands) {
  const lines = String(commands ?? "").split(/\r?\n/);
  const rest = lines.filter((line) => !/^\s*skip\s/i.test(line));
  return { script: rest.join("\n"), skips: lines.length - rest.length };
}

/**
 * 用户还在说的时候，这次调用能不能照常做。
 * @param name - 工具名
 * @param args - 解析过的参数
 * @param nameOf - `(ref) => 控件名|null`：按编号点的，查这个编号在界面上叫什么（查不到就当不能点）
 */
export function readOnlyCall(name, args, nameOf = () => null) {
  // 工作台的工具会写东西（todo_add_item 也配得上下面的 todo\w*）：半句话不能先写进去
  if (directTools().includes(name)) return false;
  if (READ_TOOLS.test(name)) return true;
  if (name === "cua_run_code") return typeof args?.code === "string" && !actsOnScreen(args.code);
  if (name === "cua") return RAW_READS.test(String(args?.method ?? ""));
  if (name !== "desktop") return false;
  const op = typeof args?.op === "string" && args.op.trim() ? args.op.trim() : args?.goal ? "task" : args?.commands ? "act" : "observe";
  if (op === "observe" || op === "watch" || op === "table") return true;
  if (op !== "act" || String(args?.goal ?? "").trim()) return false; // task、apply、带目标的 act：快模型会自己往下做
  const { script, skips } = withoutSkips(args?.commands);
  const { commands, errors } = parseScript(script);
  if (errors.length) return false;
  if (!commands.length) return skips > 0;
  return commands.every((c) => {
    if (c.verb === "wait" || c.verb === "expect" || c.verb === "skip" || c.verb === "table") return true;
    if (!LOOK_VERBS.has(c.verb)) return false;
    if (c.point) return false; // 点坐标：不知道点的是什么
    const label = c.target?.ref !== undefined ? nameOf(c.target.ref) : c.target?.name;
    return typeof label === "string" && label.trim() !== "" && !RISKY.test(label);
  });
}

/** 会发出、删掉东西的键（回车常是发送；commands.js 把 enter 认成 return、backspace 认成 delete）。 */
const SENDING_KEYS = /^(return|enter|kpenter|keypadenter|delete|backspace|forwarddelete)$/i;

/**
 * 挂着的这一步在用户只是接着说下去时能不能照做：desktop 不带目标的 act，每一行都是找、点开、等、核对、往有名字的框里填
 * （点的、填的都不像发送、提交、删除），或者不是回车、删除的按键（切到聊天列表的 cmd+1 这种）。打字（type）、粘贴、
 * 提交、菜单都不算：用户后面的话可能改了要打的字。
 */
export function goesAhead(name, args, nameOf = () => null) {
  if (name !== "desktop") return false;
  const op = typeof args?.op === "string" && args.op.trim() ? args.op.trim() : args?.goal ? "task" : args?.commands ? "act" : "observe";
  if (op !== "act" || String(args?.goal ?? "").trim()) return false;
  const { script, skips } = withoutSkips(args?.commands);
  const { commands, errors } = parseScript(script);
  if (errors.length) return false;
  if (!commands.length) return skips > 0;
  const named = (c) => {
    if (c.point) return false;
    const label = c.target?.ref !== undefined ? nameOf(c.target.ref) : c.target?.name;
    return typeof label === "string" && label.trim() !== "" && !RISKY.test(label);
  };
  return commands.every((c) => {
    if (c.verb === "wait" || c.verb === "expect" || c.verb === "skip" || c.verb === "table") return true;
    // 不带修饰的单个字符、空格是在打字（空格还会按下按钮）
    if (c.verb === "key") return !SENDING_KEYS.test(String(c.key ?? "")) && !(!(c.modifiers ?? []).length && (String(c.key ?? "").length === 1 || c.key === "space"));
    if (LOOK_VERBS.has(c.verb) || c.verb === "fill") return named(c);
    return false;
  });
}

/** 单步 cua 里打字、按键、粘贴、填值、拖动这类方法（做到一半停下会留下半截字、发出一半）。 */
const RAW_WEIGHTY = /^(typeText|pressKey|paste|setValue|drag)$/;
/** act 里自己就有后果的行：打字、按键、填值、提交、粘贴，还有菜单、勾选、拖动、连按。 */
const WEIGHTY_VERBS = new Set(["type", "key", "fill", "submit", "paste", "menu", "check", "uncheck", "drag", "draw", "canvas", "repeat"]);
/** 点开一类的行：单独一行只是点开，后面接着还有改东西的行就是一串操作（点输入框再打字、点联系人再点发送）。 */
const CLICK_VERBS = new Set(["click", "doubleclick", "rightclick"]);
/** 不改东西的行：找、等、核对、摆窗口、读表、跳过、重新看。 */
const STILL_VERBS = new Set(["find", "wait", "expect", "window", "table", "skip", "refresh"]);

/**
 * 这次调用是不是「有后果的一步」（12-21 定稿 §5：另一件要暂停前一件时，前一件正在打字、发送就等这一批做完再停，不在半截停下）。
 * 只看结构，不看控件叫什么：
 *   - desktop：task（快循环自己会打字、发送）；act 里有打字、按键、填值、提交、粘贴、菜单、勾选、拖动、连按的行，
 *     或者先点了一下、后面还有别的改东西的行；读不懂的 act 也算（宁可多等这一批）。只看、找、单独点一下、摆窗口、等、核对不算；
 *   - cua：打字、按键、粘贴、填值、拖动，或者用真实键盘鼠标（useSystemInput）的；
 *   - cua_run_code：代码里动界面的（gate.js actsOnScreen，和 readOnlyCall 同一个判断）。
 * index.js 的 desktop 包装只记 desktop（cua、cua_run_code 不经过它），这两项留着给以后包它们时用。
 */
export function weightyCall(name, args) {
  if (name === "cua_run_code") return typeof args?.code !== "string" || actsOnScreen(args.code);
  if (name === "cua") return RAW_WEIGHTY.test(String(args?.method ?? "")) || args?.params?.useSystemInput === true;
  if (name !== "desktop") return false;
  const op = typeof args?.op === "string" && args.op.trim() ? args.op.trim() : args?.goal ? "task" : args?.commands ? "act" : "observe";
  if (op === "observe" || op === "watch" || op === "table") return false;
  if (op !== "act") return true;
  const { script } = withoutSkips(args?.commands);
  const { commands, errors } = parseScript(script);
  if (errors.length) return true;
  if (commands.some((c) => WEIGHTY_VERBS.has(c.verb))) return true;
  const first = commands.findIndex((c) => CLICK_VERBS.has(c.verb));
  return first >= 0 && commands.slice(first + 1).some((c) => !STILL_VERBS.has(c.verb));
}

/**
 * tools/pre-execute 里用：这个会话在听、这次调用不是只读的，就挂到说完再定。
 * judgeHeld(seenThen, final, commands, signal) → true 照做 / false 重写 / null 没问到：整句和那时听到的不一样、这一步
 * 不会发出东西（goesAhead）时问决策模型（heldQuestion）；没问到照旧按 addsOn。
 * @returns null（照常往下）；`{ kind: "deny", reason, info }`（不做，理由给模型）；`{ kind: "cancel" }`（这一轮停了）。
 */
export async function gateListening(listening, { sessionId, name, args, nameOf, signal, judgeHeld, log = () => {} }) {
  if (sessionId === undefined) return null;
  // 已经说完了、模型写这一步时看到的还是说到一半的那句（「说完了」还没送到它那）：不用等，照样核对
  const late = listening.on(sessionId) ? null : listening.late?.(sessionId) ?? null;
  if (!late && !listening.on(sessionId)) return null;
  let free = false;
  try { free = readOnlyCall(String(name ?? ""), args, nameOf); } catch { free = false; }
  if (free) return null;
  const seenThen = late ? late.seen : listening.seen(sessionId);
  // 现在就看（按编号点的，编号的名字按模型写这一步时的界面查）
  let ahead = false;
  try { ahead = goesAhead(String(name ?? ""), args, nameOf); } catch { ahead = false; }
  log(late ? `listen: ${name} was written before the whole sentence reached the model, checked against it` : `listen: holding ${name} until the user finishes talking`);
  const { final } = late ?? await listening.wait(sessionId, signal);
  if (signal?.aborted) return { kind: "cancel" };
  let reason = heldReason(seenThen, final, ahead);
  if (ahead && final !== null && !sameWords(final, seenThen) && typeof judgeHeld === "function") {
    let goes = null;
    try { goes = await judgeHeld(seenThen, final, String(args?.commands ?? ""), signal); } catch { goes = null; }
    if (signal?.aborted) return { kind: "cancel" };
    if (goes === true) {
      log(`listen: the held ${name} goes ahead (the decision model: the whole sentence still wants it)`);
      return null;
    }
    if (goes === false) {
      log(`listen: refused the held ${name} (the decision model: the whole sentence overturned it)`);
      return { kind: "deny", reason: heldReason(seenThen, final, false), info: { code: "qiao-desktop/listening" } };
    }
  }
  if (!reason) {
    log(`listen: the held ${name} goes ahead (${sameWords(final, seenThen) ? "the sentence did not change" : "the user only went on"})`);
    return null;
  }
  log(`listen: refused the held ${name} (${final === null ? "not finished" : "the sentence changed"})`);
  return { kind: "deny", reason, info: { code: "qiao-desktop/listening" } };
}

/** 整句交出去（或丢了）以后，输入框最多再占着键盘多久：过了就放开等着调前台、按键的（这一轮的「说完了」还没发完也不再等）。 */
export const KEYBOARD_GRACE_MS = 1000;

/**
 * 会调到前台、用键盘、动真实鼠标的驱动调用（真实鼠标点到别的应用的窗口也会把它调到前面）。
 * 读界面、截图、直接发给窗口的点击（不带 useSystemInput）、AX 的动作、填值都不抢键盘。
 */
const FRONT_METHODS = /^(activate|show|pressKey|typeText|paste|drag|mouseMove|toggleMouse)$/;
export function takesKeyboard(method, params) {
  return FRONT_METHODS.test(String(method ?? "")) || params?.useSystemInput === true;
}

/**
 * 输入框正被输入法的语音写字（用户 12-21：应用一到前面，输入框就没了键盘，后面说的字写不进来）：说到一半就开始的这一轮里，
 * 会调前台、按键、打字的驱动调用先等（waitFree，listening.keyboardFree），这句话交出去或丢了再做；别的照常。
 * batch（一串键、画画一次送完）都算。
 * @param driver - `{ call(method, params, signal), batch?(requests, release, signal) }`
 * @returns 同样子的 `{ call, batch }`
 */
export function holdingCalls(driver, waitFree) {
  return {
    call: async (method, params, signal) => {
      if (takesKeyboard(method, params)) await waitFree(signal);
      return driver.call(method, params, signal);
    },
    batch: typeof driver.batch === "function"
      ? async (requests, release, signal) => {
        await waitFree(signal);
        return driver.batch(requests, release, signal);
      }
      : driver.batch,
  };
}

/**
 * 每个会话在不在听。quick.js 开始、插话、说完时调；index.js 拦工具、挡这一轮结束、记模型看到了哪句时调。
 * keyboard：用户的话是输入法的语音写进输入框的（start 时给）：输入框要留着键盘，keyboardFree 等它放开
 * （说完、丢了，或者 handed 之后最多 KEYBOARD_GRACE_MS）。
 * @returns {{ start, sent, saw, on, seen, wait, end, keyboard, keyboardFree, handed }}
 */
export function createListening({ maxMs = LISTEN_MAX_MS, graceMs = KEYBOARD_GRACE_MS, timers = globalThis, log = () => {} } = {}) {
  /** 会话 id → { seen（模型看到的最新一句）, sent（发出去的话 → 听到的整句）, waiters, timer, keyboard, keyWaiters, grace } */
  const sessions = new Map();
  /** 会话 id → 输入框放开键盘时这句话算不算数（false：丢了、Esc、停下、没说完；最近 32 个）：keyboardFree 晚到时看。 */
  const outcomes = new Map();
  /** 会话 id → { seen, final, sent }：说完了、整句和模型看到的不一样、它还没看到整句（最近 32 个）。看到了、重新开始听、这一轮完了就去掉。 */
  const behind = new Map();

  // 放开键盘：先等 handed 给的 after（快捷输入把后台开的应用调到前面），最多再等 graceMs，挂着的按键才落到前面的应用上。
  // kept：这句话交出去了（true），还是丢了、停了（false）：等着的拿到它，丢了的不把后台开的应用调到前面。
  function freeKeys(s, kept = true) {
    timers.clearTimeout(s.grace);
    s.grace = null;
    if (s.kept === undefined || !kept) s.kept = kept;
    const go = () => {
      s.keyboard = false;
      for (const resolve of [...s.keyWaiters]) resolve(s.kept);
      s.keyWaiters.clear();
    };
    if (!s.after) return go();
    void s.after.then(go); // handed 时就封了顶（graceMs）
  }

  function end(sessionId, final) {
    const s = sessions.get(sessionId);
    if (!s) return;
    sessions.delete(sessionId);
    timers.clearTimeout(s.timer);
    freeKeys(s, final !== null && final !== undefined);
    outcomes.delete(sessionId);
    outcomes.set(sessionId, s.kept);
    while (outcomes.size > 32) outcomes.delete(outcomes.keys().next().value);
    if (final !== null && final !== undefined && s.seen !== null && !sameWords(final, s.seen)) {
      behind.set(sessionId, { seen: s.seen, final, sent: s.sent });
      while (behind.size > 32) behind.delete(behind.keys().next().value);
    }
    for (const resolve of s.waiters) resolve({ final });
  }

  return {
    /** 开始听这个会话（发第一句之前）。keyboard：话是输入法写进输入框的。 */
    start(sessionId, { keyboard = false } = {}) {
      end(sessionId, null);
      behind.delete(sessionId);
      const s = { seen: null, sent: new Map(), waiters: new Set(), timer: null, keyboard: keyboard === true, keyWaiters: new Set(), grace: null };
      s.timer = timers.setTimeout(() => {
        log(`listen: ${sessionId} still not finished after ${Math.round(maxMs / 1000)} s, let go`);
        end(sessionId, null);
      }, maxMs);
      s.timer?.unref?.();
      sessions.set(sessionId, s);
    },
    /** 发了一句（message 是发出去的原文，heard 是那时听到的整句）。 */
    sent(sessionId, message, heard) {
      sessions.get(sessionId)?.sent.set(message, heard);
    },
    /** 会话里出现了一条用户消息（dsh 在模型这一步真的拿到它时才记）：是我们发的，模型就看到了这句。 */
    saw(sessionId, message) {
      const s = sessions.get(sessionId);
      if (s?.sent.has(message)) s.seen = s.sent.get(message);
      const b = s ? null : behind.get(sessionId);
      if (!b) return;
      // 「还在说」那几句按发出去的认；别的用户消息（「说完了」、下一句话）：模型已经看到整句
      if (b.sent.has(message)) b.seen = b.sent.get(message);
      if (!b.sent.has(message) || sameWords(b.seen, b.final)) behind.delete(sessionId);
    },
    /** 说完了但模型看到的还是半句：`{ seen, final }`；没有回 null。 */
    late: (sessionId) => {
      const b = behind.get(sessionId);
      return b ? { seen: b.seen, final: b.final } : null;
    },
    /** 这一轮完了：不再核对。 */
    settled: (sessionId) => { behind.delete(sessionId); },
    on: (sessionId) => sessions.has(sessionId),
    seen: (sessionId) => sessions.get(sessionId)?.seen ?? null,
    /** 等说完：`{ final }`（整句；没说完、取消是 null）。signal 停了也回（final: null）。 */
    wait(sessionId, signal) {
      const s = sessions.get(sessionId);
      if (!s) return Promise.resolve({ final: null });
      return new Promise((resolve) => {
        const done = (value) => {
          s.waiters.delete(done);
          signal?.removeEventListener?.("abort", onAbort);
          resolve(value);
        };
        const onAbort = () => done({ final: null });
        if (signal?.aborted) return onAbort();
        signal?.addEventListener?.("abort", onAbort, { once: true });
        s.waiters.add(done);
      });
    },
    /** 输入框正被输入法写字、要留着键盘（这一轮调前台、按键的先等）。 */
    keyboard: (sessionId) => sessions.get(sessionId)?.keyboard === true,
    /**
     * 等输入框放开键盘（不用等的马上回）：回这句话算不算数（true 交出去了、不用等；false 丢了、Esc、停下、没说完，
     * signal 停了也是 false）。已经结束了的会话回结束时的结局。
     */
    keyboardFree(sessionId, signal) {
      if (signal?.aborted) return Promise.resolve(false);
      const s = sessions.get(sessionId);
      if (!s) return Promise.resolve(outcomes.get(sessionId) ?? true);
      if (!s.keyboard) return Promise.resolve(s.kept ?? true);
      return new Promise((resolve) => {
        const done = (kept) => {
          s.keyWaiters.delete(done);
          signal?.removeEventListener?.("abort", onAbort);
          resolve(kept !== false);
        };
        const onAbort = () => done(false);
        signal?.addEventListener?.("abort", onAbort, { once: true });
        s.keyWaiters.add(done);
      });
    },
    /**
     * 整句交出去了（或丢了）：输入框不再要键盘，最多再等 graceMs（end 来了马上放开）。
     * after：放开之前先等它（快捷输入把后台开的应用调到前面，quick.js frontBehind；也最多等 graceMs）。
     */
    handed(sessionId, after = null) {
      const s = sessions.get(sessionId);
      if (!s?.keyboard || s.grace) return;
      if (after) {
        // 从交出去那一刻算，最多等 graceMs（open 卡住要 8 秒才超时）
        let cap = null;
        const capped = new Promise((r) => { cap = timers.setTimeout(r, graceMs); cap?.unref?.(); });
        s.after = Promise.race([Promise.resolve(after).catch(() => {}), capped]).then(() => timers.clearTimeout(cap));
      }
      s.grace = timers.setTimeout(() => freeKeys(s), graceMs);
      s.grace?.unref?.();
    },
    /** 说完了（final 是整句；说一半不说了是 null）：挂着的都放开。 */
    end,
  };
}

/** 判成「已经做完了」要到这个把握：判错了就是把没做完的藏起来，宁可多列一条「继续」。 */
const PAUSED_DONE_MIN = 0.9;

/**
 * 给新的一件让路暂停了的那件，是不是其实已经做完了（12-22：WPS 已经挪开、宿主说全部做完，模型只是在截图复查，
 * 这时来了新的一句，它被列成「还没做完」）。asks：用户说的几句；did：已经做成的操作（desktop 的指令，按先后）。
 */
export function pausedDoneQuestion(asks, did) {
  return {
    state: { user_asked: (asks ?? []).map((s) => String(s).slice(0, 200)).slice(-6), done_steps: (did ?? []).map((s) => String(s).slice(0, 300)).slice(-8) },
    questions: {
      paused_done: {
        type: "choice",
        instructions: [
          "user_asked 是用户先后说的话，done_steps 是电脑上已经做成的操作（按先后）。用户要的事是不是已经全做到了，一步都不剩？",
          "每样要求都能在 done_steps 里找到做成它的那一步，才选做完了。只是打开、搜索、点进去，还没写、没发、没填、没改的，是没做完。",
          "用户要的是看内容、查东西、回答问题、总结：还没告诉他，选没做完。看不出来也选没做完。",
        ].join("\n"),
        criteria: { 做完了: "要做的操作都做成了，只剩看一眼确认", 没做完: "还有没做的，或者看不出来" },
      },
    },
  };
}

export function pausedDoneAnswer(result) {
  const { choice, confidence } = choiceOf(result?.answers?.paused_done);
  const sure = typeof confidence === "number" ? confidence : 0;
  return { done: choice === "做完了" && sure >= PAUSED_DONE_MIN, confidence: sure };
}
