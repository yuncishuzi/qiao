/**
 * quick.js — 快捷输入（用户 12-18：独立的输入框，Qiao 最小化了也能用快捷键叫出来）的 dsh 这一半。
 *
 * 壳（quick.go）管快捷键和输入框；输入框发出的话排在壳里，这里长轮询 `<api>/next` 一条条取来：
 *   1. 录音先用本地 SenseVoice 转成字（hear.js）；整句的录音同时交给后台再识别一遍（lib/cloud-hear.js，用户 12-21：
 *      边说用本机、说完用后台的），限时内回了字就用它，不然用本机的（hearWhole）；
 *   2. 交给 Agent 会话：
 *      - 上一条快捷输入的会话还在做 → 插话（session/prompt mode steer），算对那件事的补充或改口；正在做的一批在下一个会改东西的
 *        动作前停下（onNewWords → index.js → lib/run.js，12-21 N2）；
 *        那件事其实已经做完了（这一批全做完了、宿主核对过做成了或者模型已经在写收尾的字、没调工具、决策模型判它只做一件事，
 *        doneFor，定稿 §4）：可以接新话——这句不当插话，照下面整句走（宿主直接做、快模型、大模型），它的收尾话照常写完；
 *        是接着它说的、它在写收尾的字：替它收尾（宿主的那句），这句接着在它的会话里走（12-21 N1）；
 *        判成和它无关的另一件（决策模型）：也照整句走；只有新的一件是宿主直接做、声明了不碰前台应用的（音量这类，
 *        lib/direct.js front: false）才两件一起做，别的一律先暂停它（打字、发送的一批等做完再停），新的做完输入框上一直列着
 *        「还没做完」的那些，每件用户说「继续刚才那个」就接着做（makeWay，定稿 §5；输入框上不列，用户 12-22）；做完了的那件不能一起做时替它收尾；
 *      - 上一条做完了：follow.js 判断新的这句是不是接着上一件说的（决策模型，问不到时看指代、接续的词）→ 接着发在
 *        同一个会话里（「再发一遍」「换 Safari 重做」这种话有上下文）；不相干的新事新开，不带上一件的记录和截图；
 *      - 都不是 → 新建一个会话，放在内置的「快捷输入」项目里（用户 12-18）：文件夹是 DSH_HOME 下的 qiao-desktop/quick，
 *        第一次用时登记成项目（PROJECT_TITLE），记在 projectFile 里；用户改了名不改回，删了项目不再登记（会话照样建在这个文件夹）；
 *        侧栏不列这个项目和它的会话，在「快捷输入」页按时间排成一条看，7 天没动的自动删掉（lib/quick-sessions.js，用户 12-21）；
 *   3. 跟着这个会话（session/follow），这一轮结束时把最后一段回复送回输入框（done / failed）。
 *      是问题的（要读回，或者没动电脑）done 带 answer：输入框把这段回复当答案显示，不说「做完了」（用户 12-21）。
 *      只做一件事的（决策模型判）：宿主核对过做成了、模型只剩收尾的话，先用宿主的话回 done（early），话到了原地换（earlyCard）。
 *      宿主自己就能做的（12-20：一句话只是摆窗口，lib/direct.js；同一次决策调用判断）：不开大模型这一轮，宿主在会话里用 dsh 的命令做，
 *      做成了用宿主的话回 done；没成照常交给大模型，附上原因（placeDirect）。
 *      B 路（12-21，lib/fast.js）：一个应用里照字面就能做完的界面操作（同一次决策调用判断），交给 task 快循环直接做，
 *      同样走会话里的 /do 命令；做不下去（卡住、超时、要用户决定、出错）在同一个会话里交给大模型，做过的步骤和现在的界面进上下文；
 *      做的时候又说了一句（插话）：停下，把已经做的和新的话一起交给大模型。
 *      做的时候输入框不收起来，带一个停止按钮（用户 12-18）：按了壳发来 stop，这里不排队、马上叫 dsh 停下这一轮
 *      （session/cancel），这一轮结束照常回报「停下了」。
 *   4. 这件事里 Agent 问用户（ask_user_question、权限问题，dsh 的 user-questions/request）：除了 Qiao 里照常出的提问卡，
 *      输入框上也出（用户 12-18：不用打开 Qiao 也能答）。index.js 把这个 waterfall 交给 ask()：两边谁先答算谁的，
 *      输入框答了就把 Qiao 里那张收回（换掉交给下一家的 signal，答完 abort 它）。输入框里点选项、或者直接说 / 打一句
 *      （只有一个问题时，这句就是「其他答案」，不再当插话）。允许 / 不允许那种：只给「允许」（= 一直允许）「不允许」（= 这一次不允许）
 *      两个（spoken-answer.js shownOptions，用户 12-21）；说的话决策模型判成选了哪个才算答，判不出照插话交。
 *      执行命令要同意（dsh 的 approval/request，Qiao 里那张「等你确认」卡）同样出在输入框上（approve()，用户 12-21）：
 *      包成同样的一个提问（中文说明、命令前两行、允许 / 不允许），答案换回 dsh 的结果（allowed-once / rejected）。
 * 说到一半（用户 12-18：「打开微信……」还没说完，微信已经开好了）：录音时输入框每 0.45 秒把已经录到的（前 30 秒）
 * 发来（partial），这里不排队、马上转成字交给 preopen（lib/preopen.js，决策模型猜要用哪个应用，置信度够就开）。
 * 和消息一到时一样，指针先出「正在打开 X」、停一下，再把 X 开到前面（用户 12-18）；指针先出在输入框上方（用户正看着它，
 * 壳把输入框在哪随请求带来：box），没有输入框才在最前面的窗口里；用户接着说（壳判断说话键有没有松开时
 * 也看键盘本身，应用到前面不再算松开，quick_darwin.go）。只开应用，不打字不发送（话没说完常会改口）；一句话里开过就不再猜；
 * 整句到了以后还没回来的猜测作废；答案回来时用户接着往下说了、前面的字没变的，照样算数（goesOn）；后面的字被识别改了，但到选中的应用名字为止的字没变，也算数（keepsApp，12-20）。一句话同时只问一个，问着时来的段只留最新的，问完接着问。转字时又来的那段不丢，只留最新的一段、转完接着转；决策模型没回（超时、出错）的同一句，
 * 下一段再问一次。整句一转成字就按整句判断一次（不等建会话、发消息；Agent 收到这句话时 index.js 还会再判断一次）：
 * 说到一半没开成的这时开；开过的选的还是它就不动；改了口要开别的就开别的；说不用开了、录音丢了、成了插话、没交出去：
 * endOpen 把说到一半出的指针收起来。
 * 上一件快捷输入还在做时不提前开：这句话是插话，提前开的应用会把正在操作的那个挤到后面（按键打进别的应用）。
 * 边说边做（用户 12-18：后面说的模型要等整句说完才知道；lib/listen.js，给了 listen 才做）：和上面的提前打开是一条流程
 * （用户 12-18：两个功能重复，合成一个；一个开关 earlyOn 管两样）。用户停顿（连着两段转出来的字一样）、
 * 听到的有 EARLY_MIN_CHARS 个字以上，就把半句交给 Agent 开始这一轮（不等整句），告诉它说到一半已经打开的应用
 * （12-18：模型不知道微信已经开好，第一步白等了 2 秒）；之后每次停顿、字变了，插话告诉它目前听到的整句（这之间又开了应用也说）；
 * 整句到了插一句「说完了」。用户说完之前，index.js 只放行看、找、点开，打字、发送这些挂着等说完。说一半不说了：停下这一轮。
 * 不等停顿（12-20，readyGate，给了才做，readyOn 是它自己的开关）：每来一段新的字（至少隔 READY_GAP_MS，同时只问一个）
 * 问决策模型「第一步要做的事说清了吗」，能开始就和停顿时一样开始这一轮；答案回来时识别又改了那半句的不算。哪个先到按哪个。
 * 开始以后这一轮先不回报给输入框（用户还在说）；整句到了才回 started，做完照常回 done。
 * 每一步都 POST `<api>/status` 告诉输入框（hearing、heard、started、steered、done、failed、preparing）。
 *
 * 要用户确认、回答的卡片和平常一样出在 Qiao 的窗口里；窗口不在前面时 dsh-qiao-bot 会发系统通知（点了打开那个会话）。
 */

import { tunable } from "./tuning.js";
import { basename } from "node:path";
import { MUTATING, parseLine } from "./commands.js";
import { errorNote } from "./cloud-hear.js";
import { HearOff } from "./hear.js";
import { choiceOf, withTurn } from "./decide.js";
import { createFollowJudge, RELATE_MS } from "./follow.js";
import { EARLY_MIN_CHARS, KEYBOARD_GRACE_MS, READY_GAP_MS, earlyMessage, finalMessage, looseWords, progressMessage, sameWords } from "./listen.js";
import { keepsApp } from "./preopen.js";
import { ownSpots } from "./own-name.js";
import { HEARD_KEEP, HEARD_MS, HELD_MS, MIC_OFF_NOTE, TO_ME } from "./talk-gate.js";
import { idParts } from "./quick-sessions.js";
import { SPOKEN_MAX_CHARS, optionText, questionTitle, shownOptions, zhText } from "./spoken-answer.js";
import { redact } from "../../dsh-qiao-guard/lib/redact.js";

/** 内置项目的名字（用户在侧栏改了名就用用户的）。 */
export const PROJECT_TITLE = "快捷输入";

export const TURN_MAX_MS = 30 * 60_000;
const REPLY_CHARS = 2000;
/** 这句话有了结局的状态（记时间的那一行在这时写）。 */
const END_PHASES = new Set(["done", "failed", "steered", "answered", "dropped", "filled"]);

/**
 * 开发版记时间的一行（只在 timing 开着时写）：各步在按下以后第几毫秒，没有的写「-」。不记说的内容，只记字数。
 * text 第一段字回来、app 说到一半或刚听完就开好了应用、start 这一轮开始（how：ready 不等停顿、pause 停顿、whole 说完才交）、
 * action 模型第一次调工具、said 说完（整句的录音到了）、done 有了结局。
 * held：说到一半判成宿主能直接做、没提前开始（how 是 direct 就是直通成了，别的是没成、交给了大模型）。
 * cloud：整句交给后台再识别的那一路（hearWhole）：`{ ms, used, why }`，传了多久、用没用上、没用上的原因；没走这一路不写。
 */
export function timeLine(id, { press, marks = {}, how = "", chars = 0, held = false, cloud = null }) {
  const at = (k) => (Number.isFinite(marks[k]) ? String(Math.max(0, Math.round(marks[k] - press))) : "-");
  const up = cloud ? `; cloud ${Number.isFinite(cloud.ms) && cloud.ms > 0 ? `${Math.round(cloud.ms)} ms` : "-"} (${cloud.used ? "used" : cloud.why || "not used"})` : "";
  return `quick: timing ${id} (${chars} chars${how ? `, started ${how}` : ""}${held ? ", held" : ""}): press 0, text ${at("text")}, app ${at("app")}, start ${at("start")}, action ${at("action")}, said ${at("said")}, done ${at("done")} ms${up}`;
}
const RETRY_MS = 2000;
/**
 * 免按住说话（双击快捷键，用户 12-21）：说到一半转出来的字（不算标点、空白）连着这么久的录音都没变，就当说完了，
 * 告诉输入框（状态 over）收尾交出去。按录音的长度算，不按转字花的时间；音乐、风扇盖住停顿、按音量等不到时靠它。
 */
export const OVER_MS = 1600;
/** overCheck 记着这句话里见过的几句字（识别来回跳时退回的那句算没变）。 */
const OVER_SEEN = 8;
/** 一句话里说到一半最多先开几个应用（再多的交给 Agent 自己开）。 */
const MAX_OPENS = 4;
/** 正在做的这件里记着的工具调用（执行授权出在输入框上时拿命令）：最近几个。 */
const CALLS_KEPT = 16;
/** 记着动过电脑的请求 id 最多几个（status 的 acted）。 */
const ACTED_KEPT = 32;
/** 另一件要暂停正在做的那件、它正在打字发送时，等这一批做完多久以后新的一件那一行显示「稍等」（测试版日志里一批最长 37 秒）；照样等到这一批结束。 */
export const PAUSE_WAIT_MS = 45_000;
/** 那一批一直不返回（卡死了）最多等多久，过了照旧停下它、暂停（和 index.js 跨会话锁的上限一样）。 */
export const PAUSE_MAX_MS = 120_000;
/** 等那一批做完时多久看一次。 */
const PAUSE_POLL_MS = 100;
/** 暂停了、还能「继续」的最多记几件。 */
const PAUSED_KEPT = 8;
/** 用户说了要接着做暂停的那件时，附在这句话后面的一句（给大模型看）。 */
export const RESUME_SAID_NOTE = "[Qiao] 上面这件刚才因为用户插进来另一件事暂停了，另一件已经做完，用户现在要接着做它：先看一眼现在的界面，把没做完的做完。";
/** 暂停了的这么久以内，说「继续刚才那个」还问是不是要接着做它（输入框上不列出来，用户 12-22）。 */
export const RESUME_SAID_MS = 10 * 60_000;
/** 一次最多拿几件暂停了的去问。 */
const RESUME_ASKED = 3;
/** 「继续」时排进那个会话的一句（给大模型看）。 */
export const RESUME_NOTE = "[Qiao] 刚才用户插进来另一件事，这件先暂停了一下；另一件已经做完，用户点了继续：先看一眼现在的界面，接着把上面这件做完。";
/** 固定会话（one）里接着做停下的那件：会话里不止一件事，要说清是哪件（asks：那件事用户说过的话）。 */
export const resumeOneNote = (asks) => `[Qiao] 接着做前面停下的这件：「${clip((asks ?? []).join("；").replace(/\s+/gu, " "), 300)}」。做到哪了看前面这件的记录，不是刚做完的那件。先看一眼现在的界面，把没做完的接着做完，已经做好的不要重做；别的事不用管。`;
/** 最近这么久里有人在说（收到过半句、整句）就不算空闲。 */
const LISTEN_QUIET_MS = 5000;
/** 停下正在做的那件以后，等它那一轮真的结束最多这么久（同一个会话空出来，新的一件宿主才能直接做）。 */
export const PAUSE_END_MS = 3000;
/** 操作电脑的工具（和 index.js 的 MONITOR_DENIED 一致）：调过就算动过电脑。 */
const ACTING_TOOLS = new Set(["desktop", "cua", "cua_run_code", "run_code"]);
/** 有一件在做时说的话不超过这么多字（不算标点、空白）：插话之前先等撤回判断，判成叫停就停下那一件（用户 12-21）。 */
export const STOP_SAID_MAX = 8;
/** 「退出」「关掉」没说是谁：这么久以内刚说过的上一句说的是哪个软件，就是说它（用户 12-22）。 */
export const JUST_SAID_MS = 60_000;
/** 刚停下、刚做完这么久以内说的「停」：说的还是那件事（连说两遍停、说停时正好做完），不是不用听了。 */
export const JUST_OVER_MS = 8000;
/** 撤回判断的结果是不是停（true 叫停、"end" 不用听了）。 */
const saysStop = (drop) => drop === true || drop === "end";
/** 撤回判断的结果："back" 只是这句不算（说了要加、要改的又收回，手上的照做），"paused" 暂停的那件不要了，"end-do" 不用听了但这句照做（endListening）。认不出的算照做。 */
const dropOf = (v) => (v === "end" || v === "back" || v === "paused" || v === "end-do" ? v : v === true);
/** 等那次撤回判断最多这么久（平常约 260 ms）；没回照旧插话。 */
export const DROP_WAIT_MS = 1200;
/** 交给大模型之前等「应用名是不是听错了」最多这么久（一次约 230 毫秒，多半和别的判断一起回来）；过了照旧交。 */
export const TARGET_WAIT_MS = 500;
/** 插话之前问「补充 / 改口 / 问问 / 另一件」最多等这么久（平常 p50 约 0.16 秒）；没回照旧插话。 */
export const ADD_ON_WAIT_MS = 600;
/** 上一件做完这么久以内说的，算可能接着调它（workSeen 的 before）。 */
export const WORK_STEP_MS = 2 * 60_000;
/** 等「说的是小巧做过的哪件」最多这么久；没回照操作电脑走。 */
export const WORK_WAIT_MS = 700;
/** 用户刚说过话这么久以内，不出小巧那边做完了的卡片。 */
const DESK_QUIET_MS = 2500;
/** 判断结果的代号：声音认出是别人说的。 */
const STRANGER = "别人的声音";
/** 连续听的整句等「是不是对助手说的」（awayGate）最多这么久（平常 p50 约 0.17 秒，声音一停就先问了，多半不用等）；没回照旧交。 */
export const AWAY_WAIT_MS = 1000;
/** 宿主正在直接做、连续听又来了一句：判断最多等这么久，还没结果就先停下它（误停代价小，那件交给大模型接着做）。 */
export const HOST_CUT_MS = 300;
/**
 * 宿主正在直接做、又来的一句只是补充、问问、另一件事（连着说几句，用户 12-22：「关掉 WPS」「不用保存」把前一句打断了）：
 * 让手上这件做完再说，最多再等这么久；过了还没做完（多半卡在确认框上）照旧停下，两句一起交给大模型。改口、叫停、没问到的马上停。
 */
export const HOST_FINISH_MS = 1500;
/** 连续听时说的话答「允许 / 不允许」：判成对助手说的、置信度到这么多才算（没回、拿不准都不算，提问留着）。 */
export const APPROVE_MINE_MIN = 0.8;
/** 半句（words）已经插进正在做的那件、整句判成旁人说的：告诉大模型哪一句不算（之后用户自己可能又补了话，那些照做）。 */
export const notMineNote = (words) => `[Qiao] 前面插进来的「${String(words ?? "").trim()}」是旁边的人说的，不是对你说的，这一句不算；用户说的其余的话照做。`;
/** 「不用听了」已经插进正在做的那件：告诉大模型和手上的事无关。 */
export const notWorkNote = (words) => `[Qiao] 前面插进来的「${String(words ?? "").trim()}」只是让 Qiao 不用再听他说话，和手上的事无关：手上的照做，不要停，也不用回这句。`;
/** 插进正在做的那件以后用户又收回了的那句。 */
export const tookBackNote = (words) => `[Qiao] 前面插进来的「${String(words ?? "").trim()}」用户收回了，这一句不算；手上的其余照做，不要停，也不用回这句。`;
/** 攒着的整句最多留几句。 */
const HELD_KEEP = 4;
/** 「是不是在说 Qiao 自己」最多等这么久。 */
export const OWN_WAIT_MS = 500;
/** 撤回判断先回来、说是叫停：那一题最多再等这么久，还没回就当是用户叫停（停下不能慢）。 */
export const AWAY_AFTER_DROP_MS = 150;
/** 说着时同一句话问过一次以后，又多说了这么多字（不算标点、空白）才再问一次「是不是另一件」；没多说这么多就用上次的。 */
export const ADD_ON_GROW_CHARS = 6;
/**
 * 声音一停就先判断（定稿 12-21 §2）：连续听、按住说话时流式识别那边报声音停了这么久（lib/realtime.js silence），
 * 目前听到的字和上一次看到的一样（只不算句末的标点、空白），就拿这段字先问一次整句的那次决策调用（sentenceGate），结果先存着；
 * 整句到了字一样（只差句末的标点、空白）就直接用，不一样作废重问。只判断、做看不见的准备（列屏幕上的窗口），不动手。
 * 每句最多先判断一次：作废了就等整句。
 */
export const PREJUDGE_QUIET_MS = 150;
/**
 * 先判断的字和整句比的时候用的：全角半角统一（NFKC）、去掉空白（识别在中英文之间加不加空格不定）和句末的标点，
 * 句中的标点都算字（复审：「不要关」和「不，要关。」意思正相反）。
 */
export function sentenceStem(s) {
  return String(s ?? "").normalize("NFKC").replace(/\s+/gu, "").replace(/[。．.!！?？，,、；;：:…"'”’」』）)]+$/u, "");
}
/** 两句只差空白、句末的标点（sentenceStem）。 */
export function sameSentence(a, b) {
  const x = sentenceStem(a);
  return x !== "" && x === sentenceStem(b);
}
/** 合并的那次决策调用（多问了几题、先列窗口）：插话之前等「补充 / 改口 / 问问 / 另一件」最多这么久；没回照旧插话。 */
export const SENTENCE_WAIT_MS = 1000;


function clip(text, max) {
  const value = String(text ?? "").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** 一条 assistant/message 里的正文（不含思考、工具调用）。 */
export function assistantText(event) {
  if (event?.type !== "assistant/message") return "";
  const parts = Array.isArray(event.data?.message?.content) ? event.data.message.content : [];
  return parts.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("").trim();
}

/**
 * 读 session/follow 的帧，等 requestId 那句之后的第一个 turn/end。
 * opts.ids：这件事的别的请求号（插话时打断重来的那句，见 work）；opts.carryOn(ended)：这个 turn/end 是自己打断的，
 * 接着等下一轮（真 → 不算结束，等 ids 里那句开的下一轮）；opts.onEvent：每个事件（看模型这会儿在想还是在动手）。
 * @returns {{ ended: object|null, reply: string, title: string }}（流断了 ended 是 null）
 */
export async function waitTurn(frames, requestId, { ids = () => [], carryOn = () => false, onEvent = () => {}, onStream = () => {} } = {}) {
  const mineOf = (event) => event?.type === "user/message" && (event.data?.source?.rpcId === requestId || (event.data?.source?.rpcId !== undefined && ids().includes(event.data.source.rpcId)));
  let mine = false;
  let reply = "";
  let title = "";
  // dsh 先开这一步（step/start）再认领排着的话（user/message）：认出是自己的那句时，把它前面那个 step/start 也交给 onEvent
  // （复审 53bd89b6 后续 3：第一步里插话看不出模型在想）
  let started = null;
  const see = (event) => {
    if (!event) return null;
    if (event.type === "session/title" && typeof event.data?.title === "string") title = event.data.title;
    if (mineOf(event)) {
      if (!mine && started) {
        try { onEvent(started); } catch { /* 只是看看 */ }
      }
      mine = true;
      return null;
    }
    if (!mine) {
      if (event.type === "step/start") started = event;
      return null;
    }
    if (!mine) return null;
    try { onEvent(event); } catch { /* 只是看看 */ }
    const text = assistantText(event);
    if (text) reply = text;
    if (event.type === "turn/end" && carryOn(event)) {
      mine = false; // 自己打断的：等插话那句开的下一轮
      return null;
    }
    return event.type === "turn/end" ? event : null;
  };
  for await (const frame of frames) {
    // 模型正在写的字（follow 带 assistantStream）：只看自己那句之后的（先出结果时看它在写字还是在调工具）
    if (frame?.type === "assistant-stream") {
      if (mine) {
        try { onStream(frame.frame ?? {}); } catch { /* 只是看看 */ }
      }
      continue;
    }
    if (frame?.type === "snapshot") {
      title = frame.projections?.values?.title || title;
      for (const record of Array.isArray(frame.records) ? frame.records : []) {
        const ended = see(record?.type === "event" ? record.event : null);
        if (ended) return { ended, reply, title };
      }
      continue;
    }
    const ended = see(frame?.event);
    if (ended) return { ended, reply, title };
  }
  return { ended: null, reply, title };
}

/** turn/end → 给输入框的状态。 */
export function endStatus(ended, reply, title) {
  const reason = ended?.data?.reason ?? {};
  if (reason.kind === "completed") return { phase: "done", reply: clip(reply, REPLY_CHARS), ...(title ? { title: clip(title, 80) } : {}) };
  // 用户停的（输入框的停止、Qiao 里的停止）才是「停下了」；dsh 的 aborted 也可能是登出、插件卸下这类（复审后续 9）
  if (reason.kind === "cancelled" || reason.kind === "interrupted" || (reason.kind === "aborted" && (reason.reason?.kind ?? "user") === "user")) return { phase: "failed", error: "停下了", reply: clip(reply, REPLY_CHARS) };
  if (reason.kind === "aborted") return { phase: "failed", error: "没做完，被中断了", reply: clip(reply, REPLY_CHARS) };
  const message = typeof reason.message === "string" ? reason.message : typeof reason.error === "string" ? reason.error : typeof reason.error?.message === "string" ? reason.error.message : "";
  return { phase: "failed", error: message ? `没做完：${clip(message, 200)}` : "没做完，出了点问题", reply: clip(reply, REPLY_CHARS) };
}

/**
 * 先出结果（12-20：最后只回话的那一轮中位数要 1.7～2.4 秒，宿主这之前已经核对过做成了，用户却要等模型把收尾那句写完）：
 * desktop 一次调用宿主核对过做成了（run.js stats.verified：看了截图、读回核对过、until 新出现），这件事又是只做一件、
 * 不用读回内容的（决策模型判，kindQuestion），模型接下来开始写字、HOLD 这么久还没调工具，结果卡片就先用宿主的话长出来；
 * 模型的话到了再原地换成它写的。
 */
export const EARLY_HOLD_MS = 300;

/**
 * desktop 结果的 meta（index.js output.presentationMeta）：宿主核对过做成了、结果里没有 ✗ / ⚠ 的行才有 done。纯函数。
 * 只读的一批（expect、wait、find，changed 不是 true）、只打了字还没发的（did type，多半还要回车、点发送）不给：后面还有步骤。
 */
export function doneMeta(value) {
  const verified = value?.stats?.verified;
  if (value?.ok !== true || !verified || typeof verified !== "object") return {};
  if (verified.changed !== true || verified.did === "type") return {};
  if ((Array.isArray(value.lines) ? value.lines : []).some((line) => /^\s*[✗✘⚠]/u.test(String(line)))) return {};
  const app = typeof verified.app === "string" ? verified.app.trim() : "";
  return { done: { did: ["send", "set", "type"].includes(verified.did) ? verified.did : "do", ...(app ? { app: clip(app, 40) } : {}) } };
}

/** 宿主的结论 → 卡片上的一句（短、像人说的；不提怎么核对的）。纯函数。 */
export function doneLine(done) {
  const app = clip(done?.app ?? "", 20);
  switch (done?.did) {
    case "send": return app ? `已在${app}发出` : "已发出";
    case "set": return app ? `${app}里设置好了` : "设置好了";
    case "type": return app ? `已在${app}写好` : "写好了";
    default: return app ? `${app}里做好了` : "做好了";
  }
}

/**
 * 一个 tool/result 事件 → 宿主核对过做成了就回 { line }，不然 null：出错的、被拦下的（isError、error）、没有 done 的、
 * 结果里有一行以 ✗ / ⚠ 开头的（别的插件在结果后面补了话）都不算。纯函数。
 */
export function doneOf(event) {
  if (event?.type !== "tool/result") return null;
  const data = event.data ?? {};
  const message = data.message ?? {};
  const done = data.meta?.done;
  if (message.isError === true || data.error || !done || typeof done !== "object" || done.did === "type") return null;
  const text = (Array.isArray(message.content) ? message.content : []).filter((part) => part?.type === "text").map((part) => String(part.text ?? "")).join("\n");
  if (/^\s*[✗✘⚠]/mu.test(text)) return null;
  return { line: doneLine(done) };
}

/**
 * 一个 desktop 的 tool/result → 这一批全做完了就回 { line }（卡片上宿主的一句），不然 null（12-21 收尾判断用，N1）。
 * 都要：结果里有「全部做完」（或宿主核对过做成了）、没有 ✗ / ⚠ 行、不是出错；是 act 批（task、apply 看不出最后做了什么，不算）；
 * 这一批真改了东西（只有 find、expect、wait 这类不算）；最后一个改东西的不是 type / paste / fill（只写了字、还没发）。
 * 宿主核对过的只用来给卡片上那句话：核对过「发出去了」也可能是搜索框里的回车、发完一条还有下一条，一律还要模型已经在写字
 * （wrapsUp；12-21 复审四轮后取最简单的）。call：这次调用（noteCall 记的 { name, args }）。纯函数。
 */
export function allDoneOf(event, call) {
  if (event?.type !== "tool/result" || call?.name !== "desktop") return null;
  const checked = doneOf(event);
  const data = event.data ?? {};
  const message = data.message ?? {};
  if (message.isError === true || data.error) return null;
  const text = (Array.isArray(message.content) ? message.content : []).filter((part) => part?.type === "text").map((part) => String(part.text ?? "")).join("\n");
  if (!checked && (!/^全部做完/mu.test(text) || /^\s*[✗✘⚠]/mu.test(text))) return null;
  const args = argsOf(call.args);
  const op = String(args.op ?? "").trim() || (String(args.commands ?? "").trim() ? "act" : "");
  if (op !== "act" || typeof args.commands !== "string") return null;
  const acts = args.commands.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => parseLine(line)).filter((c) => MUTATING.has(c?.verb));
  const last = acts.at(-1);
  if (!acts.some((c) => c.verb !== "find") || ["type", "paste", "fill"].includes(last.verb)) return null;
  const app = typeof args.app === "string" ? args.app : "";
  return { line: checked?.line ?? doneLine({ did: "do", app }) };
}

/**
 * 上一件只剩收尾的话时，新的一句不当插话（N1）：停下上一轮以后最多等它结束这么久（会话空出来，新的一句才好接着在里面做）；
 * 到时还没结束照样往下走（新开会话）。
 */
export const WRAP_WAIT_MS = 1_500;
/**
 * 没核对过的「全部做完」：模型下一步写字写了这么久还没调工具才算收尾（N1，复审：先写一句再调工具常常过了 300 毫秒，
 * 比先出结果的 EARLY_HOLD_MS 长——那边判错了只是卡片换一下，这边会把这一轮停掉）。
 */
export const WRAP_HOLD_MS = 1_000;
/** 插话以后问「这件事要哪种结果」时带几个字（kindQuestion 只看前 300 个）。 */
const KIND_SAID_CHARS = 300;

/** B 路交给会话命令时 place.ability 的值（同 lib/fast.js FAST_ABILITY；这里不 import fast.js，免得互相引用）。 */
const FAST_KIND = "fast";
/** 宿主回放做法时 place.ability 的值（同 lib/replay.js REPLAY_ABILITY）。 */
const REPLAY_KIND = "replay";

export const KIND_ONE = "做一件事";
export const KIND_READ = "要读回";
export const KIND_MANY = "好几件事";
/** 「做一件事」要到这个置信度才先出结果（没量过，拿不准就不提前；先出错了只是一两秒后换成模型的话）。 */
export let KIND_MIN = 0.8;
tunable("kind", KIND_MIN, [0.7, 0.95], (v) => { KIND_MIN = v; });

const KIND_INSTRUCTIONS = [
  "用户对电脑上的助手说了一句话（可能是语音转的字，有同音错字），助手会去操作电脑。判断这句话要的是哪一种结果。",
  "做一件事：只让电脑做成一件事（发一条消息、打开、关掉、设置一个开关、点一下、写进一段字、删掉），做成了说一声就够，用户不等着听什么内容。",
  "要读回：要从屏幕、文件、网页、消息里读出内容告诉用户（叫什么、有几个、写了什么、有没有、什么状态、多少钱），或者做完还要把看到的告诉用户；问句一般是这一种。",
  "好几件事：要先后做两件以上的事（给 A 发了再给 B 发、先查再发、做完再通知谁），或者要一直做下去（玩一局、一直盯着、每隔一会儿看看）。发给好几个人、发好几条消息都算好几件事。",
].join("\n");

/** 决策模型的问题（这句要的是哪种结果）；没说话回 null。 */
export function kindQuestion(said) {
  const text = String(said ?? "").trim();
  if (!text) return null;
  return {
    state: { said: text.slice(0, 300) },
    questions: { kind: { type: "choice", instructions: KIND_INSTRUCTIONS, criteria: {
      [KIND_ONE]: "只做成一件事，做完说一声就够，不用读回内容",
      [KIND_READ]: "要读出内容告诉用户，或者做完还要说看到了什么",
      [KIND_MANY]: "要先后做两件以上的事（发给好几个人、发好几条也算），或者一直做下去",
    } } },
  };
}

/**
 * 宿主直接做（lib/direct.js，12-20：一句话只是摆窗口时宿主直接摆，不经过大模型）：整句的那次决策调用（kindQuestion）
 * 同时问能不能直接做，交给大模型之前最多等它这么久；没回就照常交（答案晚到了照样拿来定能不能先出结果）。
 * 决策模型 p50 约 0.2 秒，问的多了几题，超时是 1 秒。
 */
export const DIRECT_WAIT_MS = 700;
/** B 路走之前查授权（fastGate：读存下的应用授权）最多等多久：没回就交给大模型。 */
export const FAST_GATE_MS = 1_000;
/** 说到一半的判断最多等列窗口这么久：还没列好这次就不带直通题（不让每段判断都慢下来）。 */
export const HALF_WINDOWS_MS = 100;
/** 宿主直接做最多做多久（两个窗口、拖标题栏最慢的那条路各 10 秒）：过了就停下，交给大模型。 */
export const DIRECT_MAX_MS = 25_000;

/** 宿主直接做没成：附给大模型的一行（会话里宿主那条命令它看不到），别再原样走同一路。 */
export function directFailNote(why) {
  return `[Qiao] 刚才已经直接试过做这件事，没成${why ? `：${clip(why, 300)}` : ""}。别原样重试同一个做法：先看看现在什么样，换个办法，或者告诉用户为什么做不了。`;
}

/** 宿主直接做的时候用户又说了一句（插话）：停下了，交给大模型时附这行，新说的话紧接着到。 */
export function directCutNote(doneSoFar) {
  return `[Qiao] 刚才已经按这句话直接动手做，用户接着又说了话，先停下了；${doneSoFar ? `已经${clip(doneSoFar, 600)}` : "还什么都没做好"}。用户新说的话紧接着就到：两句一起看，从现在的界面接着做，做成了的别再做一遍。`;
}

/** B 路做着做着要用户点头（应用授权、键盘鼠标授权、执行授权、确认）：没替用户答，停下交给大模型，正常流程里再问。 */
export function directAskNote(doneSoFar) {
  return `[Qiao] 刚才已经按这句话直接动手做，做到一半要用户同意或确认，先停下了，没有替用户答；${doneSoFar ? `已经${clip(doneSoFar, 600)}` : "还什么都没做好"}。从现在的界面接着做完，要同意、确认的照常问用户，做成了的别再做一遍。`;
}

/**
 * 收回一次提问（dsh user-questions 认的「取消」：name UserQuestionError、code ASK_CANCELLED）。dsh-cua 收到取消
 * 当作这次没授权、不记下任何决定（应用授权不存拒绝，键盘鼠标授权下次照问）。
 */
export function askWithdrawn() {
  return Object.assign(new Error("the question was withdrawn: the host stopped and handed the work over"), { name: "UserQuestionError", code: "ASK_CANCELLED" });
}

/** 接着宿主直接做完的那件说的话：大模型看不到那条记录，附一行。 */
export function directDoneNote(asked, line) {
  return `[Qiao] 上一句「${clip(asked, 60)}」已经直接做完：${clip(line, 80)}`;
}

/** 决策模型的回答 → `{ early, choice, confidence }`：early 是「做一件事」、置信度到 KIND_MIN；读不出 early 是 null。 */
export function kindAnswer(result) {
  const { choice, confidence } = choiceOf(result?.answers?.kind);
  if (typeof choice !== "string" || typeof confidence !== "number") return { early: null, choice: "", confidence: 0 };
  return { early: choice === KIND_ONE && confidence >= KIND_MIN, choice, confidence };
}

/**
 * 说到一半听到的话接着往下说、前面的字没变：先前那段的判断还算数（12-18：「帮我打开微信。」的答案回来时已经听到「帮我打开微信给小」，
 * 要一字不差就作废了，晚开 1.3 秒）。前面的字变了（识别改了字、改了口）不算。识别给半句加的句末标点不算字。
 */
export function goesOn(now, then) {
  const stem = String(then ?? "").replace(/[。．.!！?？，,、；;：:\s]+$/u, "");
  return stem !== "" && String(now ?? "").startsWith(stem);
}

const MARKS = /[\s。．.!！?？，,、；;：:…'"“”‘’「」（）()]/gu;
/** 和 goesOn 一样，但中间的标点、空白也不算（识别边说边在「打开飞书找到」里补逗号）。 */
export function goesOnLoosely(now, then) {
  const strip = (s) => String(s ?? "").replace(MARKS, "");
  const stem = strip(then);
  return stem !== "" && strip(now).startsWith(stem);
}

/** 按下说话键以后多久才开始录（壳的输入框量的，录到之前说的字丢了）：记进日志，看得出开头丢字是不是这个原因。 */
function micNote(req) {
  const ms = Number(req?.micMs);
  return Number.isFinite(ms) && ms > 0 ? `, mic on ${Math.round(ms)} ms after the press` : "";
}

/**
 * @param {object} o
 * @param {string} o.api      壳给的地址（QIAO_QUICK_API，…/quick/agent）
 * @param {string} o.token    壳给的钥匙（QIAO_QUICK_TOKEN）
 * @param {object} o.dsh      dsh-qiao-remote 的 createAgentDsh：peer() / call() / open() / dispose()
 * @param {object} o.hearing  hear.js 的 createHearing()（names.js withNames 包过的还有 named(heard)：另一路回来的字也按名字修）
 * @param {Function} [o.cloudHear] 整句交给后台再识别（lib/cloud-hear.js 的 createCloudHearing()）：`(wav, signal) → { text, ms, seconds, why }`，
 *   从不抛错、自己限时；`cloudHear.ready()` 假（关了、没登录、后台停着）就不走这一路。不给只用本机的。
 * @param {string} o.cwd      新会话的目录
 * @param {Function} o.mkdir  建目录（fs.promises.mkdir）
 */
/** dsh 的一个提问 → 输入框看的（问题、选项；有中文的显示用中文）。纯函数。 */
export function questionView(question) {
  const display = question?.intent?.display ?? {};
  // 授权问的是哪个应用补在后面（「允许」就是一直允许，要看得出允许的是哪个，复审 低 2）
  const ask = questionTitle(question);
  const detail = String(zhText(display.detail) ?? question?.detail ?? "");
  return {
    id: String(question?.id ?? ""),
    question: clip(ask, 600),
    ...(question?.header ? { header: clip(String(question.header), 60) } : {}),
    ...(detail ? { detail: clip(detail, 600) } : {}),
    // 有名字的、最多 8 个：说「第几个」时和决策模型那边的顺序一样（spoken-answer.js，复审后续 6）。
    // 显示的字（允许 / 不允许那种是中文）；框上点了交回来的是它，boxAnswers 认回原 label
    options: shownOptions(question).map((option) => ({
      label: optionText(question, option),
      ...(option?.description ? { description: clip(String(option.description), 200) } : {}),
    })),
    ...(question?.multiSelect === true ? { multiSelect: true } : {}),
  };
}

/**
 * 输入框交来的答案 → dsh 的 { answers }：每个问题都要有答（选了、或者写了），选的只认这个问题的选项（显示的字认回原 label）。
 * 不成回 null。纯函数。
 */
export function boxAnswers(questions, value) {
  const given = Array.isArray(value?.answers) ? value.answers : [];
  const answers = [];
  for (const question of questions) {
    const id = String(question?.id ?? "");
    const item = given.find((a) => String(a?.id ?? "") === id);
    const labels = new Map();
    for (const o of Array.isArray(question?.options) ? question.options : []) labels.set(String(o?.label ?? ""), String(o?.label ?? ""));
    for (const o of shownOptions(question)) {
      const shown = optionText(question, o);
      if (!labels.has(shown)) labels.set(shown, String(o.label));
    }
    const selected = (Array.isArray(item?.selected) ? item.selected : []).map(String).filter((label) => labels.has(label)).map((label) => labels.get(label));
    const custom = typeof item?.custom === "string" ? item.custom.trim().slice(0, 2000) : "";
    if (selected.length === 0 && !custom) return null;
    if (selected.length > 1 && question?.multiSelect !== true) return null;
    answers.push({ id, selected, ...(custom ? { custom } : {}) });
  }
  return answers.length > 0 ? { answers } : null;
}

/** 执行授权的选项：显示的字 → dsh 的结果。和应用授权一样只两个（用户 12-21）。 */
const APPROVAL_OUTCOMES = [["允许", "allowed-once"], ["不允许", "rejected"]];
/** 权限档位的内部名字：说明里带着它的，不给人看（只看结构上的这几个名字，不猜用户的意思）。 */
const MODE_NAMES = ["danger-full-access", "workspace-write", "read-only"];
/** 命令最多给人看几行、每行几个字。 */
const COMMAND_LINES = 2;
const COMMAND_LINE_CHARS = 120;

/** 一个工具调用的参数（字符串的先解开）；解不开回 {}。 */
function argsOf(raw) {
  if (raw && typeof raw === "object") return raw;
  try {
    const value = JSON.parse(String(raw ?? "{}"));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/** 给人看的命令：密钥藏掉，只留前 COMMAND_LINES 行、每行截短；没有回 ""。纯函数。 */
export function commandShown(args) {
  const a = argsOf(args);
  const raw = Array.isArray(a.command) ? a.command.map(String).join(" ") : [a.command, a.cmd].find((v) => typeof v === "string" && v.trim() !== "");
  if (typeof raw !== "string" || raw.trim() === "") return "";
  const lines = String(redact(raw.trim())).split("\n");
  const shown = lines.slice(0, COMMAND_LINES).map((line) => (line.length > COMMAND_LINE_CHARS ? `${line.slice(0, COMMAND_LINE_CHARS)}…` : line));
  return lines.length > COMMAND_LINES ? `${shown.join("\n")}\n…` : shown.join("\n");
}

/**
 * dsh 的 approval/request（执行命令要同意）→ 输入框上的一个提问（和 user-questions 的一样交给页面），
 * 外加 outcome(label)：选的字换回 dsh 的结果。纯函数。
 * 标题：调用自己写的中文说明（justification / description），没有用请求的说明（displayReason 的中文）；
 * 说明里带着权限档位内部名字的，只留冒号后面那句，什么都不剩就用一句通用的话。说明下面是命令的前两行。
 */
export function approvalAsk(request, call) {
  const args = argsOf(call?.args);
  const own = [args.justification, args.description].find((v) => typeof v === "string" && v.trim() !== "");
  let title = own ?? zhText(request?.displayReason) ?? String(request?.reason ?? "");
  if (MODE_NAMES.some((name) => title.includes(name))) {
    const at = Math.max(title.indexOf("："), title.indexOf(":"));
    title = at >= 0 ? title.slice(at + 1) : "";
  }
  title = String(redact(title.trim()));
  // 不显示内部工具名（复审 低 4）
  if (!title) title = commandShown(args) ? "要执行一条命令，先等你同意" : "要做一个操作，先等你同意";
  const choices = APPROVAL_OUTCOMES;
  const outcomes = new Map(choices);
  const detail = commandShown(args);
  return {
    question: {
      id: "approve",
      question: title,
      ...(detail ? { detail } : {}),
      options: choices.map(([label]) => ({ label })),
      // 允许 / 不允许：说的话按授权判断（spoken-answer.js）
      intent: { kind: "approval" },
    },
    outcome: (label) => outcomes.get(label),
  };
}

/**
 * listen：lib/listen.js 的 createListening()（给了才边说边做）；earlyOn：现在开不开（开关，每段问一次）。
 * readyGate：`(半句, { opened: 已经在打开的应用名 }, signal) → true 能开始 / false 继续听 / null 没问到`（不等停顿就开始，
 * lib/listen.js readyQuestion）；readyOn：它自己的开关（每段问一次）。
 *   给了 windows（屏幕上的窗口，direct.windows）时同一次还问这半句是不是宿主能直接做完的一件事（lib/direct.js 登记表），
 *   回 `{ go, direct: 那一项的 key | null }`；talkGate 同样：context 里有 windows（和 heard 目前听到的整段）时回 `{ verdict, direct }`。
 *   direct 有就不提前开始，等整句走直通判断。
 * addOnGate：`(这件事里前面说的话, 插进来的这句, signal, 助手最近说的一句) → true 补充 / "ask" 问问这件事 / false 改口 /
 * "other" 无关的另一件事 / null 没问到`（lib/listen.js addOnQuestion）：有一件在做时插进来的话都先问，最多等 ADD_ON_WAIT_MS。
 * 补充、问问的不打断，等这一步做完再交；改口的插进去（模型在想就打断重想）；另一件事：这句当新的一件交，新开会话（不问接不接着
 * 上一件，用户 12-21），照样走宿主直接做、快模型；新的一件是不碰前台应用的宿主直接做才一起做，别的一律先暂停正在做的那件（makeWay，定稿 §5）。说着时插半句之前也问（同一句话多说了
 * ADD_ON_GROW_CHARS 个字才再问），另一件事的不插。
 * onWithdraw：`(会话 id, on)`：要停一轮是因为撤回这一句或说一半不说了（不是嫌做得不对），停之前 on=true，没停成 on=false。
 * onFinish：`(会话 id, on)`：要停一轮是因为它只剩收尾的话、宿主替它收了尾（finishWrap），停之前 on=true，没停成 on=false。
 * toolBusy：`(会话 id) → 这个会话里有 desktop 调用在跑没有`（index.js 给）：在跑就不替它收尾（N1）。
 * weighty：`(会话 id) → 正在跑的是不是打字、发送这类有后果的一步`（lib/listen.js weightyCall）：另一件要暂停它时等这一批做完，
 *   等满 pauseWaitMs（默认 PAUSE_WAIT_MS）新的一件显示「稍等」（notice 带 wait），接着等这一批结束再暂停，不在半截停下；
 *   一直不返回的等满 pauseMaxMs（默认 PAUSE_MAX_MS）照旧停下、暂停。
 * appsOf：`(会话 id) → [{ name, id }]` 它正在操作的应用（不知道回 []）：不碰前台的那件对的窗口和它的撞了也不一起做（makeWay，定稿 §5）。
 * onYield：`(会话 id)`：另一件在等它停下：程序在一步步做的（玩游戏）在下一步之前停下交回；打字、发送的照旧做完这一批。
 * onNewWords：`(会话 id)`：用户的一句话插进了这个会话正在做的那一轮（N2：正在做的一批在下一个会改东西的动作前停下）。
 *   说到一半的「用户还在说」不算。
 * kindGate：`(这句话, signal, { windows }?) → true 只做一件事、不用读回 / false 不是 / null 没问到`（kindQuestion）：true 的才先出结果（EARLY_HOLD_MS）。
 *   也可以回 `{ early, choice }`：choice 是判成的哪种（KIND_ONE / KIND_READ / KIND_MANY），做完时定 done 带不带 answer（answerOf）。
 *   给了 windows（屏幕上的窗口）时同一次调用还问能不能宿主直接做（lib/direct.js wholeQuestion），回 `{ early, place }`：
 *   place 是宿主能直接做的（lib/direct.js directAnswer：登记表里的哪一项、对哪个窗口、怎么做），null 是不能、拿不准、没问到。
 * direct：宿主直接做（给了才做）：`{ windows() → 屏幕上的窗口（数组，空的也算）| null（关着、列不出）,
 *   usable(windows) → 这些窗口下登记表里还有能用的项吗, arm(sessionId, place, 原话) 交给会话里的命令之前记下,
 *   reason(sessionId) 没成时给大模型的 `{ why, tried }`（会话里只写短话；tried false = 宿主没动手，不附「试过没成」）,
 *   progress(sessionId) 已经做好了的（超时用）, expired(sessionId) 超时、马上中止（中止之前调）, discard(sessionId) 收掉还没动手就停下的新会话,
 *   note(sessionId, 一行) 交给大模型那一轮的上下文里带上这行（不拼进用户的话）, name 命令名, maxMs? 最多做多久（默认 DIRECT_MAX_MS） }`。
 *   整句到了、上一件没在做（不是插话）、没在说到一半就开始：等决策的同时先建会话（或接着上一件的会话），kindGate 回了 place
 *   就用 dsh 的命令（commands/execute `/<name> 原话`）在会话里做，不开大模型这一轮：会话里留着原话和宿主的结果。
 *   做成了用命令回的话回 done；没成、出错交给大模型（同一个会话），没成的原因（directFailNote）经 note 进上下文。
 * timing：开发版（QIAO_DEV_PLUGINS）给 true：每句话说完做完记一行各步在按下以后第几毫秒（timeLine），不记说的内容，只记字数。
 * words：开发版给 true：听到的那一行、说到一半问过决策模型的那一行带上用户说的话（前几十个字）；正式版只记字数。
 * fastOn()：B 路开着没有（开关、快模型可用、会话里的 /do 在；index.js 给）。开着、给了 direct、这句不是插话、没有附件时，
 *   整句那次决策调用（kindGate 第三个参数带 `fast: { windows }`）同时问能不能 B 路做；回 `{ fast: place | null }`
 *   （place：`{ ability, app, confidence, maxMs }`，lib/fast.js fastAnswer）。接着上一件说的（追问、纠正）不走。
 *   走的时候和宿主直接做是同一条路（placeDirect：/do 命令，arm 的 place.ability 是 B 路那一项）。
 * fastGate(place, sessionId) → true 才走 B 路（index.js 给：应用用户一直允许过、这个会话这时能操作电脑）；false、出错、没给、
 *   FAST_GATE_MS 内没回都交给大模型。B 路做的时候这个会话来了提问或执行授权（ask / approve）：不出、不替用户答，
 *   收回（提问回取消、执行授权回 cancelled），B 路停下交给大模型，正常流程里再问（复审 1）。
 * front(bundle id) → Promise：把应用调到前面。输入法的语音说进输入框的字（不是 Qiao 自己听的）说到一半开的应用在后台开
 *   （preopen 带 background：应用一到前面输入框就没了键盘，后面的字写不进来，用户 12-21），这句话交出去时按开的先后调到前面。
 * inUse(会话 id) → bundle id：说到一半就开始的这一轮要用的应用（index.js 给：消息到时认出的那个），调到前面时放到最后。
 * pickModel(会话 id) → 换成的模型名 | null：新建的会话交话之前换模型（index.js 给：运营后台标「快速」的那个，用户 12-21）。
 *   出错、回 null 照旧用默认模型；接着说进已有会话的不再换。
 * trace(会话 id, 一行)：开发日志（index.js 只在 QIAO_DEV_PLUGINS 下给，无痕会话不写）：每句话走了哪条路、B 路用时、交给大模型的原因。
 *   不记用户说的话。
 * hasBackground(会话 id) → 这个会话有没有后台在做的 desktop 连续操作；stopBackground(会话 id)：停下它（index.js 的 backgrounds）；
 * backgroundTurn(会话 id) → 它是第几轮开的（固定会话里按哪一句开的来停，ownBackground）。
 *   模型那一轮结束了、后台还在做时说的短句判成撤回，用它停下（用户 12-21）。
 * sentenceGate（给了就用，定稿 12-21 §2 合并调用）：`(这句话, signal, { kind?: false, windows?, fast?, follow?, drop?, addOn? }) →
 *   { kind: { early, choice, place, fast }, follow, drop, addOn } | null`（lib/sentence.js）：一句话要的几个判断（哪类事、宿主能不能做、
 *   B 路，接不接着上一件，有一件在做时是不是撤回、对它是补充、改口、问问还是另一件）一次问完（没在做时撤回单问；有一件在做时
 *   带 kind: false，哪类事那几题不并、要用时单问）。哪一项回答里缺了（undefined）
 *   单独再问那一题（原来的 kindGate / judge / dropGate / addOnGate）；整次没回（null）当都没问到（照做、照旧插话、按词判接不接着）。
 *   每句最多先判断一次（silence），整句的字只差空白、句末的标点才用；Esc 放回、说「停」、没听出字都取消。
 *   没给就照原来分开问。
 * voiceOf：`(录音 wav 的 base64) → "me" | "other" | "unsure" | null`，本机切句的那段是谁说的（lib/voice-owner.js）；流式识别的整句自己带着 req.voice。
 * awayGate：`(整句, { doing, asking, before, prev }, signal) → { verdict: "go" | "hold" | "away", choice, confidence, ms } | null 没问到`
 *   （lib/talk-gate.js awayQuestion，用户 12-22：旁边同事说的话也被当成要求做了）：只管连续听（req.talk）的整句，按住说话、打字不问。
 *   和整句的那次决策调用同时问（声音一停先判断时也一起问）。away：安静丢掉；hold：记着，HELD_MS 内有用的下一句带上；
 *   这句的开应用、插话、停下或暂停别的都等它回来才做。没回、出错、拿不准照旧交；说到一半就开始了的、插过半句的照旧收完。
 * prejudgeOn()：声音一停就先判断（silence，PREJUDGE_QUIET_MS）开着没有（要给了 sentenceGate）。
 */
/** 经知识库的那一路回的「为什么没有字」里，表示根本没有识别手段的（lib/cloud-hear.js）。 */
const NO_WAY = new Set(["off", "no-key", "http-401", "http-403", "denied"]);

export function createQuick({ ownGate = null, saidInBox = null, api, token, dsh, hearing, cloudHear = null, heldWords = null, voiceCap = () => 0, cwd, mkdir, projectFile, readText, writeText, judge = createFollowJudge({}), preopen, endOpen = () => {}, front = null, inUse = () => null, onRestart = () => {}, onWithdraw = () => {}, pickAnswer = async () => null, talkGate = null, awayGate = null, voiceOf = null, dropGate = null, pausedDone = null, resumeGate = null, workGate = null, answerGate = null, desk: makeDesk = null, guessOn = () => true, listen = null, earlyOn = () => true, readyGate = null, readyOn = () => true, cuaOn = () => true, stillGate = null, addOnGate = null, kindGate = null, sentenceGate = null, targetGate = null, prejudgeOn = () => true, onFinish = () => {}, onYield = () => {}, onNewWords = () => {}, toolBusy = () => false, weighty = () => false, appsOf = () => [], pauseWaitMs = PAUSE_WAIT_MS, pauseMaxMs = PAUSE_MAX_MS, direct = null, fastOn = () => false, fastGate = null, pickModel = null, hasBackground = () => false, stopBackground = () => {}, backgroundTurn = () => undefined, trace = null, timing = false, stages = null, says = null, one = null, log = () => {}, fetchImpl = fetch, now = Date.now, timers = globalThis }) {
  const life = new AbortController();
  const auth = { authorization: `Bearer ${token}` };
  /** 输入框发进会话的请求 id（最近 64 个）：index.js 认出一轮是从快捷输入来的（fromBox）。 */
  const sentIds = new Set();
  /** 固定会话（one）：交进去的话的号 [{ id, at }]，最近 64 个；停下时里面还没被模型读到的不算了（refuseUnread）。 */
  let handedIn = [];
  const call = (peer, endpoint, args, signal) => {
    const rid = args?.request?.requestId;
    if (endpoint === "session/prompt" && rid !== undefined) {
      if (one !== null) handedIn = [...handedIn, { id: String(rid), at: Date.now() }].slice(-64);
      sentIds.add(String(rid));
      while (sentIds.size > 64) sentIds.delete(sentIds.values().next().value);
    }
    return dsh.call(peer, endpoint, args, signal);
  };
  /** 最近一条快捷输入的会话：{ sessionId, running, endedAt, asks（这个会话里说过的话）, reply（最后的回复） } */
  let last = null;
  /** 和最新的这件一起在做的（定稿 §5：新的一件是不碰前台的宿主直接做）：停止按钮一起停（只剩收尾话的 freed 除外）。 */
  const side = new Set();
  /** 暂停了、还能「继续」的：它在输入框上的号 → 那件（setAside paused）。listed：已经列在输入框上了。 */
  const pausedOf = new Map();
  /** 新的一件的号 → 给它让路暂停了的那几件（连着暂停的跟着挪过来）：新的这件有了结局，输入框上列出它们、各带「继续」。 */
  const resumeAfter = new Map();
  /** 输入框上正出着的提问：id → { id, requestId, sessionId, questions, answer(value) } */
  const asks = new Map();
  let askSeq = 0;
  let chain = Promise.resolve();
  /** 收到的要交的整句一共几句（loop 记、每句带上自己的号 req.wholeSeq）。 */
  let wholeSeq = 0;
  /** 最近一次收到说的、打的（说着的半句也算）：idle 看这会儿有没有人在说。 */
  let heardAt = 0;
  /** 要交出去的整句里最新的号（B 路动手前看后面来没来新的一句）：连续听的那句等判断回来、不是旁人的话才算。 */
  let newestSeq = 0;
  /** 页面自己切句的连续听（上一段整句录音带 talk）：它的半句不带标记，按连续听的半句从严 */
  let talkAudio = false;
  /** 每句的号（请求 id → wholeSeq，最近 64 句）：后来的一句只停号比自己小的那件。 */
  const seqOf = new Map();
  /** 连续听时判成还没有能用的信息、先攒着的整句：[{ text, at }]，HELD_MS 内有用的下一句带上。 */
  let heldSaid = [];
  /** 上一次清掉攒着的（forgetHeld）是什么时候：那之前来的半句，判断晚到了也不攒。 */
  let heldFrom = 0;
  /** 连续听时刚听到的整句（不管判成什么）：[{ id, text, at }]，判后面的话时一起给模型看（lib/talk-gate.js SCENE）。只在内存里。 */
  let heardSaid = [];
  /** 上一句判完时是在跟别人聊（时间）：半句不提前动手，没问到也不交；说了对助手说的、打字、按住说话就不算了。 */
  let chatAt = 0;
  /** 用户说了「不是跟你说的」的那几句：[{ text, at }]，之后要明确是对助手说的才交，说了一句这样的就清掉。 */
  let notMine = [];
  /** 连续听时最近当成要求交出去的一句：{ id, text, at }，「不是跟你说的」说的是它。 */
  let handedTalk = null;
  /** 上一句是哪一次连续听的（流式识别的号 `<连续听>.<n>`）：换了一次就从头记。 */
  let heardOf = "";
  /** 交出去了的最新一句的号（sentOn）。 */
  let sentSeq = 0;
  /** 上一次说「停」停下是什么时候（justOver）。 */
  let stopSaidAt = 0;
  /** 正在 work 的这一句还没动手时的「待做」（handle 立、stopRunning 记停）。 */
  let pending = null;
  /** 前面还有没交出去的时候说的「停」：{ upTo（号到它为止的那几句，后面新说的不管）, p（true 真的叫停） }；那几句交之前等它（saidHalt）。 */
  const halts = [];
  /** 模型那一轮结束了、后台的连续操作还在做的会话 → 输入框上显示着它的那句（停止按钮停它；结束时告诉输入框）。 */
  const bgBoxes = new Map();
  /** 手上还没回过结局的请求：插件停下（热更新、dsh 重启）时补一句，输入框不会一直转圈 */
  const inflight = new Set();
  /**
   * 说到一半的猜测：请求 id → { text（最新听到的）, opened（说到一半开了的应用）, judged（整句判断过了）,
   * final（整句已经到了）, retried（决策模型没回、已经再问过的那句） }；只留最近几句
   */
  const guesses = new Map();
  /** 正在处理的整句（请求 id）手上的那次合并调用（askSentence 的 spec）：处理完了还没用上就取消（handle）。 */
  const specsIn = new Map();
  let hearingPartial = false;
  // 识别模型还在下载：按着说话的那一刻就说（不等说完才说，12-21 用户：第一次用语音没有提醒）；下好了叫起输入框说一声。
  let waitedModel = false;
  hearing?.onReady?.(() => {
    if (!waitedModel || life.signal.aborted) return;
    waitedModel = false;
    void status("", "ready", { text: "语音识别模型下好了，现在可以说话了" });
  });
  /** dsh 的「自动电脑操作」没开（扩展 → 插件，默认关）：快捷输入就是操控电脑，交给模型只会乱试，在输入框上说清楚（用户 12-21）。 */
  const CUA_OFF = "电脑操作还没打开：到 Qiao 的「扩展 → 插件」里打开「自动电脑操作」，再试一次";
  const cuaOff = () => {
    try { return cuaOn() === false; } catch { return false; }
  };
  const modelWait = async (id, error) => {
    waitedModel = true;
    await status(id, "preparing", { text: error.message });
  };
  /**
   * 语音转出来的字 → 给模型的一句参考（lib/names.js withNames 的 hint：读音像屏幕上的人名、群名，「可能是」哪个）。
   * 原话不改；发给模型的那条消息后面附一行 [Qiao]（hinted），输入框、回报里都是原话。只留最近几句。
   */
  const hints = new Map();
  function keepHint(heard) {
    const text = String(heard?.text ?? "").trim();
    if (!text || typeof heard?.hint !== "string" || !heard.hint) return;
    hints.delete(text);
    hints.set(text, heard.hint);
    while (hints.size > 16) hints.delete(hints.keys().next().value);
  }
  /** 发给模型的消息：这句话（text）有「可能是」就附在后面（progressMessage 的说明也是这样另起一行 [Qiao]，lib/listen.js listenText 认得）。 */
  function hinted(message, text) {
    const hint = hints.get(String(text ?? "").trim());
    return hint ? `${message}\n[Qiao] ${hint}` : message;
  }
  /** 应用名多半听错了的那句（lib/target.js，决策模型对过的；没有是 ""）附在最后。 */
  const aimed = (message, note) => (typeof note === "string" && note ? `${message}\n[Qiao] ${note}` : message);
  /** 这句还让 Qiao 别再听了（endListening）：交出去的话里说一声；判断还没回来就不说，不为它等。 */
  const micOff = (id, message) => aimed(message, guesses.get(id)?.micOff ? MIC_OFF_NOTE : "");
  /** 单问说的是哪个应用（targetGate）：`{ note, … }`，没给、出错是 null。 */
  const askTarget = (text, o) => (typeof targetGate === "function"
    ? Promise.resolve().then(() => targetGate(text, o, life.signal)).then((v) => (v && typeof v === "object" ? v : null), () => null)
    : null);
  /** 同一个会话里刚说过的几句（对名字用：前面说「打开哔哩哔哩」，这句听成了别的）。entry：这句之前的那一件。 */
  /** 没在做事时，用户刚说过的上一句（JUST_SAID_MS 以内；没有是空）：「退出」没说是谁时看它说的是哪个软件。 */
  const justSaid = (id) => {
    const cur = atHand(id);
    return cur && cur.requestId !== id && cur.running !== true && now() - (cur.endedAt || 0) < JUST_SAID_MS ? String((cur.asks ?? []).at(-1) ?? "") : "";
  };
  /** 说这句时手上的那件（没有是 null）：这句说到一半自己先开始的那一轮不算，看它之前的。 */
  const atHand = (id) => {
    const own = guesses.get(id)?.entry;
    return (last && last === own ? own.prev : last) ?? null;
  };
  /** 手上没事、那件刚停下或刚做完（JUST_OVER_MS）：它用户说过的话；不是回空。 */
  const justOver = (id) => {
    const cur = atHand(id);
    if (!cur || cur.requestId === id || cur.running === true || !(cur.endedAt > 0)) return "";
    return now() - Math.max(cur.endedAt, stopSaidAt) < JUST_OVER_MS ? (cur.asks ?? []).join("；") : "";
  };
  /**
   * 单问撤回那一题。parked：手上没事时列着暂停的那件，说不要它了回 "paused"。刚停下、刚做完的那件（over）也交给它：单独的「停」
   * 只算停那件，不关话筒，也不动暂停的——连说两遍停，第二遍说的还是刚停下的那件。
   */
  const askDrop = (id, said, doing, parked, signal) => {
    // 电脑上没在做、小巧正做着当前这件：短短一句停说的是她那件，不是不用听了（也不是暂停着的）
    const hers = !doing && desk?.fronted() && [...String(said ?? "").replace(MARKS, "")].length <= STOP_SAID_MAX ? desk.frontAsk() : "";
    if (hers) {
      doing = hers;
      parked = null;
    }
    // 刚做完一件（没说过停）、还列着暂停的：「不用了」只会是暂停的那件，照只有它那样问
    const over = doing || (parked && now() - stopSaidAt >= JUST_OVER_MS) ? "" : justOver(id);
    const paused = parked ? (parked.asks ?? []).join("；") : "";
    return Promise.resolve().then(() => dropGate(said, signal, doing || over || paused, justSaid(id), Boolean(over), { idle: !doing, ...(over && paused ? { paused } : {}), ...(paused && !over && !doing ? { listed: true } : {}) }))
      .then((drop) => (parked && !over && drop === true ? "paused" : drop));
  };
  const saidBefore = (entry) => (entry && (entry.running === true || now() - (entry.endedAt || 0) < RELATE_MS) ? (entry.asks ?? []).slice(-3) : []);
  /**
   * 转字的时候又来的那段（只留最新的一段）：这段转完马上接着转它（12-18：「开微信」说到一半只猜到「微信」没开，
   * 以前转字时来的段直接丢，转完要等下一段；话说得短，下一段到之前整句就先到了）。
   */
  let nextPartial = null;
  /**
   * 每句话各步的时间（timing 开着才记）：请求 id → { press（按下的时候，估的）, marks: { text, app, start, action, said, done }, how, chars }。
   * 按下的时候壳没带来：拿收到录音的时候减去录音长度、减去按下到开始录的那一下（micMs）估，取最早的一段。
   */
  const times = new Map();
  function timeOf(id) {
    let t = times.get(id);
    if (!t) {
      t = { press: Infinity, marks: {}, how: "", chars: 0 };
      times.set(id, t);
      while (times.size > 16) times.delete(times.keys().next().value);
    }
    return t;
  }
  /** 记一步（只记第一次）。 */
  function mark(id, key, at = now()) {
    stages?.mark(id, key, at); // 发布版的分段耗时（lib/stage-times.js）
    if (!timing || !id) return;
    const t = timeOf(id);
    if (t.marks[key] === undefined) t.marks[key] = at;
  }
  /** 一段录音收到了（arrivedAt）、听出来有多长（seconds）：估按下的时候。 */
  function pressFrom(id, req, seconds) {
    if (!timing || !Number.isFinite(seconds) || !Number.isFinite(req?.arrivedAt)) return;
    const t = timeOf(id);
    const mic = Number(req.micMs);
    t.press = Math.min(t.press, req.arrivedAt - seconds * 1000 - (Number.isFinite(mic) && mic > 0 ? mic : 0));
  }
  /** 这句话有了结局（做完、没做成、插进别的事、丢了）：写一行（timeLine）。 */
  function timeEnd(id) {
    if (!timing) return;
    const t = times.get(id);
    times.delete(id);
    if (!t || !Number.isFinite(t.press)) return;
    t.marks.done ??= now();
    log(timeLine(id, t));
  }

  /** 开发日志的一行（trace；没给不写，出错不管）：不带用户说的话。 */
  function route(sessionId, line) {
    if (typeof trace !== "function" || !sessionId) return;
    try { trace(String(sessionId), line); } catch { /* 只是日志 */ }
  }

  /** 上一件快捷输入还在做（这句是插话）。这句自己说到一半就开始的那一轮不算。 */
  function otherRunning(g) {
    return last?.running === true && last !== g.entry && !doneFor(last);
  }

  /**
   * 这件事交出去了（整句）：问决策模型是不是只做一件事、不用读回（kindGate），和模型干活同时问，不等。
   * entry.kindOk：true 能先出结果；false、null（没问到、还没回）都不提前。再问一次时，晚回来的旧答案不算。
   */
  function judgeKind(entry, text, pending = null) {
    entry.kindOk = null;
    entry.kind = "";
    if (typeof kindGate !== "function") return;
    const n = (entry.kindAsks = (entry.kindAsks ?? 0) + 1);
    // pending：整句到了时已经问着的那次（askWhole，同一次调用还问了能不能直接做），不再另问
    void Promise.resolve()
      .then(() => pending ?? kindGate(text, life.signal))
      .then((got) => {
        const ok = got && typeof got === "object" ? got.early : got;
        if (entry.kindAsks !== n) return;
        entry.kindOk = ok === true ? true : ok === false ? false : null;
        // 哪种结果（KIND_ONE / KIND_READ / KIND_MANY）：做完时定输入框显示答案还是只说做完了（answerOf）
        entry.kind = got && typeof got === "object" && typeof got.choice === "string" ? got.choice : "";
      })
      .catch(() => {});
  }

  /** 这件事里说过的几句连起来（问决策模型要哪种结果用）：只留最后 KIND_SAID_CHARS 个字（问题里只放得下这么多，最新的那句要在）。 */
  function asksSaid(entry) {
    const all = (entry.asks ?? []).join("；");
    return all.length > KIND_SAID_CHARS ? all.slice(-KIND_SAID_CHARS) : all;
  }

  /**
   * 列出来的窗口（数组，空的也算）下，登记表里还有能用的项吗（direct.usable；没给就看有没有窗口）。null = 直通关着或列不出。
   */
  function directUsable(windows) {
    if (!Array.isArray(windows)) return false;
    try {
      return typeof direct?.usable === "function" ? direct.usable(windows) === true : windows.length > 0;
    } catch {
      return false;
    }
  }

  /**
   * 整句到了（不是插话）：问一次决策模型（kindGate）——这句要哪种结果；给了 direct 还带上屏幕上的窗口，同一次问能不能宿主直接做；
   * fast（B 路开着、结构上能走）同一次还问能不能 B 路做（第三个参数带 `fast: { windows }`，窗口列不出是空数组）。
   * 回 Promise<{ early, place, fast }>，从不 reject；没给 kindGate 回 null。它的 .direct：Promise<true>（问了能不能宿主做：
   * 列出了窗口、表里还有能用的项，或者问了 B 路）/ false（都没问）——没问的不用等这次回答再交给大模型。
   */
  function askWhole(text, fast = false, signal = life.signal, listing = null) {
    if (typeof kindGate !== "function") return null;
    // listing：别处已经在列的屏幕上的窗口（askSentence 的），不再列一遍
    const raw = listing ?? (direct
      ? Promise.resolve().then(() => direct.windows?.()).then((w) => (Array.isArray(w) ? w : null), () => null)
      : Promise.resolve(null));
    const listed = raw.then((w) => (directUsable(w) ? w : null));
    const result = raw
      .then(async (all) => {
        const windows = directUsable(all) ? all : null;
        const extra = { ...(windows ? { windows } : {}), ...(fast ? { fast: { windows: all ?? [], ...(leansBack() ? { prior: priorOf() } : {}) } } : {}) };
        const got = await kindGate(text, signal, Object.keys(extra).length ? extra : undefined);
        const early = got && typeof got === "object" ? got.early : got;
        const obj = got && typeof got === "object" ? got : {};
        return { early: early === true ? true : early === false ? false : null, choice: typeof obj.choice === "string" ? obj.choice : "", place: obj.place ?? null, fast: fast ? obj.fast ?? null : null };
      })
      .catch(() => ({ early: null, choice: "", place: null, fast: null }));
    result.direct = listed.then((w) => Boolean(w) || fast);
    return result;
  }

  /** 按词判接不接着上一件（合并的那次调用整次没回时用，和单问时决策模型没回一样）。 */
  const wordsJudge = createFollowJudge({});

  /**
   * 固定会话（one）里不问「接着上一件吗」，刚做过别的事时这句可能离了前面就看不懂（「再来一个」）：问 B 路时说一声（prior），
   * 这种交给看得到前面的大模型。
   */
  function leansBack() {
    return one !== null && last !== null && (last.running === true || (last.endedAt > 0 && now() - last.endedAt < RELATE_MS));
  }

  /** 刚做的那件：用户说的（最多三句）、答了什么。现成做法那题要知道这句省掉的是什么（「未读的点掉」前面说的是邮件）。 */
  function priorOf() {
    return { said: saidBefore(last).map((s) => clip(String(s).replace(/\s+/gu, " "), 80)), reply: clip(String(last.reply || last.latest || "").replace(/\s+/gu, " "), 120) };
  }

  /** B 路开着没有（结构上：给了 direct、开关开着）。附件、插话另看。 */
  function fastNow() {
    if (!direct) return false;
    try { return fastOn() === true; } catch { return false; }
  }

  /**
   * 一句话要的几个判断并成一次决策调用（sentenceGate，定稿 §2）：问的时候上一件是什么样，就问哪几题——
   * 上一件做完了（或只剩收尾的话）问接不接着它；有一件在做问补充、改口、问问还是另一件，说的话（spoken）同一次还问撤回；
   * 没在做时的撤回（说的话、列着暂停的那件）单问、和合并的那次同时发（并进来变差了，见 dropAlone）；
   * 哪类事、宿主能不能做（列得出窗口时）、B 路（fastOk）总问（插话判成另一件时要用）；有一件在做时这几题单问、同时发（见 kindApart）。
   * id：这句的号。说着话时已经对着同一件问过这些字是不是补充（aboutSaid，work 照用它）就不再问补充那题。
   * 回 spec：`{ text, last, ..., whole, judged, drop, about, cancel() }`，各项的 Promise 和原来分开问时一样的意思（work 照用）：
   * whole 同 askWhole（带 .direct）；judged 同 judge；drop 同 dropGate（true 撤回、叫停，"end" 不用听了）；about 同 addOnOf（"add" / "ask" / "fix" / "other" / null）。
   * 没问的那项是 null。合并的回答里缺了哪项，那项单独再问原来那一题；整次没回当都没问到。cancel()：不要了（用户接着说、字变了）。
   */
  function askSentence(text, { spoken = false, fastOk = fastNow(), pre = false, id = "", alone = text } = {}) {
    if (desk) void askWork(alone);
    const before = last;
    const running = before?.running === true;
    const freed = running && doneFor(before);
    const busy = running || Boolean(before?.sessionId && backgroundIn(before.sessionId));
    // alone：这句自己的字（text 可能带着前面攒着的几句）：撤回、短不短只看它；带着攒着的时撤回单问
    const parked = !busy && [...alone.replace(MARKS, "")].length <= STOP_SAID_MAX ? listedPaused() : null;
    const doing = busy ? (before.asks ?? []).join("；") : "";
    const at = now();
    const since = before ? at - (before.endedAt || at) : Infinity;
    // 固定会话（one）：每句都进同一个会话，不问
    const followFor = one === null && before !== null && (before.endedAt > 0 || freed) && since < RELATE_MS
      ? { asks: before.asks ?? [], reply: before.reply || (freed ? String(before.latest ?? "") : ""), minutes: since / 60_000 }
      : null;
    const steerable = running && !freed && !before.directStop && typeof addOnGate === "function";
    const seen = id ? guesses.get(id)?.aboutSaid : null;
    const addOnKnown = Boolean(seen) && seen.doing === before && sameWords(text, seen.text);
    const addOnFor = steerable && !addOnKnown ? { doing: (before.asks ?? []).join("；"), latest: String(before.latest ?? "") } : null;
    // 撤回那题只在有一件在做（和补充那题一起，都对着 doing 问）时并进来；没在做时单问（对照集上并进来以后，没在做时
    // 「撤回」「可以了」这类接着上一件说的话被判成不做了：458 条里误撤 2 → 8），和合并调用同时发
    // 先判断（pre）时不单问：没在做时撤回不挡着交出去（判成撤回再收回），整句到了再问；先判断作废时少白问一次
    const dropAlone = (spoken || parked) && typeof dropGate === "function" && (!steerable || alone !== text) && !pre;
    const dropFor = (spoken || parked) && typeof dropGate === "function" && steerable && alone === text ? { doing } : null;
    const ctl = new AbortController();
    const signal = AbortSignal.any([life.signal, ctl.signal]);
    const raw = direct
      ? Promise.resolve().then(() => direct.windows?.()).then((w) => (Array.isArray(w) ? w : null), () => null)
      : Promise.resolve(null);
    const listed = raw.then((w) => (directUsable(w) ? w : null));
    // 有一件在做（问补充那题）时「要哪种结果」那次（哪类事、宿主能不能做、B 路）不并进来，要用时（判成另一件、不插话，work 读
    // spec.whole）才单问，和合并之前一样：对照集（插话 220 句 × 2）两边判的不一样的 49 次逐条人工看，分开问对 21、合并对 11、
    // 说不清 17——并进来时它会把正在做的那件算进这句（「写短一点」判成好几件事）。不和合并的那次同时发：插话（多数）用不上它，
    // 同时发打字插话每句要多一次（补充 + 哪类事 + 插话后整件的哪类事）。上一件做完了（接着上一件那题）时并着问不比分开差，照旧并
    // （在做、没做完的都这样，不管问不问补充：没有补充那题时这句一定插话，用不上它）
    const kindApart = running && !freed && typeof kindGate === "function";
    // 单问了那几题、别的也都不用问（补充那题说着话时问过了、不问撤回）：不发合并的那次
    const none = kindApart && !followFor && !dropFor && !addOnFor;
    const all = (kindApart ? Promise.resolve(null) : raw)
      .then((w) => {
        if (none) return {};
        const windows = directUsable(w) ? w : null;
        return sentenceGate(text, signal, {
          ...(kindApart ? { kind: false } : {}),
          ...(windows && !kindApart ? { windows } : {}),
          ...(fastOk && !kindApart ? { fast: { windows: w ?? [], ...(leansBack() ? { prior: priorOf() } : {}) } } : {}),
          ...(followFor ? { follow: followFor } : {}),
          ...(dropFor ? { drop: dropFor } : {}),
          ...(addOnFor ? { addOn: addOnFor } : {}),
          // 说的应用名是不是听错了（打的字不问）
          ...(windows && !kindApart && spoken ? { target: { before: saidBefore(before) } } : {}),
        });
      })
      // 取消了以后才回来的（决策那边没理会取消）：不算，当没回
      .then((r) => (r && typeof r === "object" && !ctl.signal.aborted ? r : null), () => null);
    // 回答里缺了哪项单问那一题：用这一次的 signal（取消了一起停），不用整个插件的
    // 没给 kindGate（不问这句要哪种结果）：和 askWhole 一样是 null
    let apart = null;
    const whole = typeof kindGate !== "function" || kindApart ? null : all.then((r) => {
      const k = r?.kind && typeof r.kind === "object" ? r.kind : null;
      if (r && !k) return askWhole(text, fastOk, signal, raw) ?? null; // 缺了这一项：单问（窗口已列过）
      const early = k ? k.early : null;
      return { early: early === true ? true : early === false ? false : null, choice: typeof k?.choice === "string" ? k.choice : "", place: k?.place ?? null, fast: fastOk ? k?.fast ?? null : null };
    }).catch(() => ({ early: null, choice: "", place: null, fast: null }));
    if (whole) whole.direct = listed.then((w) => Boolean(w) || fastOk);
    const followArgs = () => ({ asks: before.asks, reply: followFor.reply, text, endedAt: before.endedAt || at, now: at, signal });
    const judged = followFor
      ? all.then((r) => (r === null ? wordsJudge(followArgs()) : r.follow && typeof r.follow === "object" ? r.follow : judge(followArgs())))
      : null;
    judged?.catch(() => {});
    const drop = dropFor
      ? all.then((r) => (r === null ? false : r.drop !== undefined ? dropOf(r.drop) : Promise.resolve(dropGate(text, signal, doing)).then(dropOf, () => false)))
      : dropAlone
        ? askDrop(id, alone, doing, parked, signal)
        : null;
    drop?.catch(() => {});
    const about = addOnFor
      // addOn 是 null：问了、没问到（和单问没回一样，照旧插话）；undefined、读不出：单问
      ? all.then((r) => (r === null || r.addOn === null ? null : ["add", "ask", "fix", "other"].includes(r.addOn) ? r.addOn : addOnOf(before, text, signal)))
      : null;
    about?.catch(() => {});
    // 要附给大模型的那句：没问（打的字、列不出窗口）马上是 ""，不让大模型那一轮等；问了从问出去算起最多等 TARGET_WAIT_MS
    const note = kindApart || !spoken ? Promise.resolve("") : listed.then((w) => (w ? all.then((r) => (typeof r?.target === "string" ? r.target : "")) : ""));
    const target = () => within(note, Math.max(0, TARGET_WAIT_MS - (now() - at)));
    const spec = {
      target,
      text, last: before, running, freed, busy, parkedId: parked?.requestId ?? null, asked: (before?.asks ?? []).length, spoken: Boolean(spoken), fastOk,
      pre, used: false, cancelled: false, judged, drop, about, all,
      // kindApart：第一次要时才问（窗口用这次列好的）
      get whole() {
        if (!kindApart) return whole;
        return (apart ??= askWhole(text, fastOk, signal, raw));
      },
      cancel: () => {
        spec.cancelled = true;
        ctl.abort();
      },
    };
    return spec;
  }

  /**
   * 先问的（spec）还能不能用在这句上：字一样（只差句末的标点、空白，sentenceStem；句中的逗号算字：「不要关」和「不，要关」
   * 不是一句话），上一件还是那样（在不在做、做没做完、说过几句），B 路开关没变。
   */
  function specFits(spec, text, { spoken = false, fastOk = fastNow(), alone = text } = {}) {
    if (!spec || spec.cancelled || !sameSentence(spec.text, text)) return false;
    const running = last?.running === true;
    const busy = running || Boolean(last?.sessionId && backgroundIn(last.sessionId));
    const parked = !busy && [...alone.replace(MARKS, "")].length <= STOP_SAID_MAX ? listedPaused() : null;
    return spec.last === last && spec.running === running && spec.freed === (running && doneFor(last)) && spec.busy === busy
      && spec.parkedId === (parked?.requestId ?? null) && spec.asked === (last?.asks ?? []).length && spec.spoken === Boolean(spoken) && spec.fastOk === fastOk;
  }

  /** 小巧在她聊天里做的活（lib/work-desk.js）。 */
  const desk = typeof makeDesk === "function" && typeof workGate === "function" ? makeDesk({
    tell: (id, phase, extra) => (life.signal.aborted ? Promise.resolve() : status(id, phase, extra)),
    busy: () => last?.running === true || asks.size > 0 || pending !== null || now() - heardAt < DESK_QUIET_MS,
    // 说的是电脑上的那份：同一句照操作电脑走，不再判一次
    again: (id, text, note = "") => { const g = guesses.get(id); if (g) { g.handed = null; g.undone = false; } return take({ id, text, deskOver: true, ...(note ? { deskNote: note } : {}) }); },
  }) : null;
  /** 最近问过的那句（声音一停就问，整句到了用同一次）。 */
  let workAsked = null;
  /** 说的是小巧做过的哪件：`{ verdict, works, front }`；不问、没回是 null。从不 reject。 */
  function askWork(said) {
    if (workAsked && now() - workAsked.at < 10_000 && sameSentence(workAsked.said, said)) return workAsked.p;
    // 正在做、刚做完的那一句：接着它说的（「再大一点」）是电脑上的
    const was = last?.listening ? last.prev : last;
    const before = was && (was.running || (was.endedAt > 0 && now() - was.endedAt < WORK_STEP_MS)) ? String((was.asks ?? []).at(-1) ?? "") : "";
    const p = Promise.resolve().then(() => workGate(said, { before, order: (works) => desk.order(works) }, life.signal)).then((r) => r ?? null, () => null);
    workAsked = { said, at: now(), p };
    return p;
  }
  /** 对着小巧那边的提问说的：答了回 true。 */
  async function deskAnswer(id, req, said, dropSaid = null) {
    const open = desk.openAsk();
    if (!open || open !== String(req.ask ?? "") || req.deskOver) return false;
    const picked = await Promise.resolve().then(() => pickAnswer(desk.question(), said, life.signal)).catch(() => null);
    const label = typeof picked === "string" ? picked : picked?.label;
    // 没选中哪一项：叫停的、说别的事的都不当回答；判成是在答她的才当自己写的
    let own = false;
    if (typeof label !== "string" && desk.question()?.free) {
      const drop = dropSaid ? await within(dropSaid, DROP_WAIT_MS) : undefined;
      if (drop && drop !== "end-do") return false; // 「十页，不用听了」：话筒关，回答照交
      own = typeof answerGate === "function" && (await within(Promise.resolve().then(() => answerGate(desk.question()?.question ?? "", said, life.signal)).catch(() => false), WORK_WAIT_MS)) === true;
    }
    if (life.signal.aborted || (await wasTakenBack(id, said, true))) return true;
    if (desk.openAsk() !== open || !(await desk.said(label, said, own))) return false;
    closeOpen(id);
    await dropEarly(guesses.get(id), "it answered a question about her work");
    await desk.touch(id);
    return true;
  }
  /**
   * 归小巧那边的就交过去，回 true；照操作电脑走回 false，或者给大模型带上的一句。
   * 宿主能直接做的（打开、摆窗口）不等这次判断：不能变慢（用户 12-23）。
   */
  /** 说的停、撤回是不是真有小巧那边的一件可做；手上正操作着电脑时，没点名是哪件的都是在说电脑。 */
  function deskPlan(id, said, got, busyNow) {
    const v = got?.verdict;
    if (!v || (busyNow && ["stop", "undo"].includes(v.op) && (v.why || v.at === undefined))) return null;
    return desk.plan({ id, text: said, ...got });
  }
  async function deskEnds(id, said, busyNow) {
    if (!desk.has() && !desk.undoable()) return false;
    const got = await askWork(said);
    return ["stop", "undo"].includes(got?.verdict?.op) && Boolean(deskPlan(id, said, got, busyNow)?.run);
  }
  async function deskRoute(id, spec, { alone, text, stops, busyNow, dropped = () => undefined }) {
    // 单说「停」：前面这件是她在做的，停它
    if (stops && (await within(stops, DROP_WAIT_MS)) === true) {
      if (life.signal.aborted || !(await desk.stopFront(id))) return false;
      closeOpen(id);
      await dropEarly(guesses.get(id), "her work was stopped");
      return true;
    }
    const asked = askWork(alone);
    let settled = null;
    void asked.then((r) => { settled = r; });
    const whole = spec && spec.used && !(spec.running && !spec.freed) ? spec.whole : null;
    const hosted = whole ? whole.then((w) => (w?.place ? "host" : asked), () => asked) : asked;
    const first = await within(Promise.race([asked, hosted]), WORK_WAIT_MS);
    const got = first === "host" ? settled : first;
    if (life.signal.aborted) return false;
    const v = got?.verdict;
    const plan = deskPlan(id, alone, got, busyNow);
    // 电脑正忙着时短短一句叫停，没点名是她的哪件：说的是电脑
    if (busyNow && dropped() === true && !(plan?.run && ["stop", "undo"].includes(v.op)) && [...alone.replace(MARKS, "")].length <= STOP_SAID_MAX) return false;
    if (plan?.run) {
      if (dropped() === true && !["stop", "undo"].includes(v.op)) guessOf(id).takenBack ??= { fill: false };
      const back = guesses.get(id)?.takenBack;
      if (back && (back.fill || !["stop", "undo"].includes(v.op)) && (await wasTakenBack(id, text))) return true;
      // 还没交过去时又说了「停」、按了停止：不交，下面照常收尾
      if ((await saidHalt(id)) === true || pendingStopped(id)) return false;
      spec?.cancel();
      closeOpen(id);
      await dropEarly(guesses.get(id), "it is about her work");
      stages?.because?.(id, "her_work");
      log(`quick: ${id}: goes to her chat (${v.to}${v.op ? ` ${v.op}` : ""})`);
      // 从这里起按 Esc、说「算了」：收回交过去的（undoHanded）
      const g = guessOf(id);
      sentOn(id);
      g.handed = { entry: null, text, steered: null, long: false, since: 0, desk: true, ends: ["stop", "undo"].includes(v.op) };
      await plan.run();
      if (g.takenBack) await undoHanded(id, g);
      return true;
    }
    if (first === "host" || (v && v.to !== "unsure")) desk.aside();
    return plan?.note ?? false;
  }

  /** 攒着的整句里还没过期的。 */
  function heldNow() {
    heldSaid = heldSaid.filter((h) => now() - h.at < HELD_MS);
    return heldSaid.map((h) => h.text);
  }
  /** 问过「是不是在说 Qiao 自己」的那一句：声音一停先问，整句到时用（不算句末的标点）。 */
  let ownAsked = null;

  /**
   * 说的句子里读 qiao 的字是在说 Qiao 自己的换过来（ownGate，lib/own-name.js）。没有这样的字马上回原来的，不问；
   * 最多等 OWN_WAIT_MS，没回、出错都是原来的。从不 reject。
   */
  async function ownName(text) {
    const said = String(text ?? "");
    if (typeof ownGate !== "function" || !ownSpots(said).length) return said;
    const stem = sentenceStem(said);
    if (ownAsked?.stem !== stem) ownAsked = { stem, said, p: Promise.resolve().then(() => ownGate(said, life.signal)).then((t) => (typeof t === "string" && t ? t : said), () => said) };
    const asked = ownAsked;
    const got = await within(asked.p, OWN_WAIT_MS);
    if (got === undefined || got === asked.said) return said;
    // 先问的那次句末标点可能不一样：换好的字接上这一次的标点
    const tail = (t) => /[\s。．.!！?？，,、；;：:…]*$/u.exec(t)[0];
    return got.slice(0, got.length - tail(got).length) + tail(said);
  }

  /** 转出来的整句（{ text, … }）也这样换。 */
  async function ownHeard(heard) {
    if (typeof heard?.text !== "string") return heard;
    const text = await ownName(heard.text);
    return text === heard.text ? heard : { ...heard, text };
  }

  /** 这一句之前听到的几句原话（HEARD_MS 内）。 */
  function heardBefore(id) {
    heardSaid = heardSaid.filter((h) => now() - h.at < HEARD_MS);
    const at = heardSaid.findIndex((h) => h.id === id);
    return (at < 0 ? heardSaid : heardSaid.slice(0, at)).slice(-HEARD_KEEP);
  }

  /** 是不是在跟别人聊。 */
  const chatting = () => chatAt > 0 && now() - chatAt < HEARD_MS;

  /** 刚才听到的、在不在聊都不算了（新开了一次连续听，用户打字、按住说话）。 */
  function forgetChat() {
    heardSaid = [];
    chatAt = 0;
    notMine = [];
  }

  /** HEARD_MS 内用户说了不是对助手说的几句（原话）。 */
  function notMineNow() {
    notMine = notMine.filter((h) => now() - h.at < HEARD_MS);
    return notMine.map((h) => h.text);
  }

  /** 刚交出去的那句还能说「不是跟你说的」：刚交不久，或者还在做。 */
  const canMistake = () => handedTalk !== null && (now() - handedTalk.at < HEARD_MS || (last?.requestId === handedTalk.id && last.running === true));

  /**
   * 用户说「不是跟你说的」：最近当成要求交出去的那句（handedTalk）收回——是它开始的就停下，插进别的事里的只收回那一句，
   * 已经做完的不动；之后拿不准的不交。一句只收一次，不抛错。
   */
  async function mistook() {
    const h = handedTalk;
    if (h === null) return;
    handedTalk = null;
    says?.forget(h.id);
    notMine = [...notMine, { text: h.text, at: now() }].slice(-3);
    chatAt = now();
    log(`quick: ${h.id}: the user said it was not for Qiao`);
    const entry = last?.requestId === h.id ? last : null;
    try {
      if (entry === null) await undoPut(h.id, notMineNote);
      else {
        const behind = entry.sessionId && backgroundIn(entry.sessionId) && ownBackground(entry);
        if (entry.running === true) await takeBack(h.id, false);
        if (behind) stopBackground(entry.sessionId);
      }
    } catch (error) {
      log(`quick: ${h.id}: take back: ${error?.message ?? error}`);
    }
  }

  /** 流式识别的号换了一次连续听：从头记。 */
  function heardIn(id) {
    const dot = id.lastIndexOf(".");
    const of = dot > 0 ? id.slice(0, dot) : "";
    if (of && of !== heardOf) forgetChat();
    if (of) heardOf = of;
  }

  /** 听到了一整句：记下原话（一句只记一次）。 */
  function heardOne(id, text) {
    if (!text || heardSaid.some((h) => h.id === id)) return;
    heardSaid = [...heardSaid, { id, text, at: now() }].slice(-HEARD_KEEP - 1);
  }

  /** 连续听的这句带上前面攒着的几句（原话，去掉它们句末的标点连起来）。 */
  function withHeld(text, ask = "") {
    // 对着输入框上的提问说的：是回答，不带（攒着的留给后面的话）
    if (ask && asks.get(String(ask))?.sessionId === last?.sessionId) return text;
    const before = heldNow().map((t) => t.replace(/[\s。．.!！?？，,、；;：:…]+$/u, "")).filter(Boolean);
    return before.length ? `${before.join("，")}，${text}` : text;
  }

  /**
   * 连续听的整句是不是对助手说的（awayGate）：问一次，记在 g.away（`{ text, p, ... }`，p 从不 reject，没问到是 null）。
   * 声音一停先问过、字一样（sameSentence）、还是同一件事在做、同一个提问开着的，用那次的，不再问。没给 awayGate 回 null。
   * voice（lib/voice-owner.js）："other" 是别人说的，不问、不交；"unsure" 认不准是谁，说得明确是对助手说的才交。
   */
  function askAway(id, said, voice = null) {
    if (!said || (typeof awayGate !== "function" && voice !== "other")) return null;
    const g = guessOf(id);
    if (voice === "other") {
      g.away?.ctl.abort();
      g.away = { text: said, voice, p: Promise.resolve({ verdict: "away", choice: STRANGER, confidence: 1 }), ctl: new AbortController() };
      return g.away;
    }
    const unsure = voice === "unsure";
    // 这句说到一半就开始了的那一轮不算「正在做的」：看它之前的
    const cur = last && last === g.entry ? last.prev ?? null : last;
    const running = cur?.running === true;
    const freed = running && doneFor(cur);
    const busy = (running && !freed) || (!running && Boolean(cur?.sessionId && backgroundIn(cur.sessionId)));
    const open = running ? [...asks.values()].filter((a) => a.sessionId === cur.sessionId).at(-1) : undefined;
    const was = g.away;
    heardIn(id);
    const heard = heardBefore(id);
    const heardLast = heard.at(-1)?.id;
    if (was && sameSentence(was.text, said) && was.heardLast === heardLast && was.last === cur && was.busy === busy && was.open === open && Boolean(was.unsure) === unsure) return was;
    was?.ctl.abort();
    const parked = !running && !busy ? listedPaused() : null;
    // 前一句正在交出去、那一件还没立起来（pending.text）：也算正在做的
    const doing = busy ? (cur.asks ?? []).join("；") : parked ? (parked.asks ?? []).join("；") : pending && pending.id !== id ? pending.text ?? "" : desk?.frontAsk() ?? "";
    const recent = cur && !busy && (freed || (cur.endedAt > 0 && now() - cur.endedAt < RELATE_MS));
    const not = notMineNow();
    const asksBefore = recent ? (cur.asks ?? []).filter((a) => !not.includes(a)) : [];
    const view = open?.questions?.[0] ? questionView(open.questions[0]) : desk?.question() || null; // 小巧那边问着的也算
    const options = (view?.options ?? []).map((o) => o.label).join("、");
    const ctl = new AbortController();
    const p = Promise.resolve()
      .then(() => awayGate(said, {
        doing,
        asking: view ? `${view.question}${options ? ` 选项：${options}` : ""}` : "",
        before: heldNow(),
        heard: heard.map((h) => h.text),
        notMine: not,
        mistake: canMistake(),
        ...(unsure ? { unsure } : {}),
        prev: asksBefore.length ? { asks: asksBefore, reply: String((freed ? cur.latest : cur.reply) ?? "") } : null,
      }, AbortSignal.any([life.signal, ctl.signal])))
      .then((v) => (v && typeof v === "object" && ["go", "hold", "away"].includes(v.verdict) ? v : null), () => null);
    g.away = { text: said, last: cur, busy, open, heardLast, unsure, p, ctl };
    return g.away;
  }

  /** 先判断的那次不要了（用户接着说、字变了、这句没了）：取消，不再用。 */
  function dropPre(g, why) {
    const pre = g?.pre;
    if (!pre) return;
    g.away?.ctl.abort();
    g.away = null;
    g.pre = null;
    pre.cancel();
    log(`quick: prejudged answers dropped (${why})`);
  }

  /**
   * 流式识别那边报声音停了 ms 毫秒（lib/realtime.js silence），text 是说着的这句目前听到的字：停了 PREJUDGE_QUIET_MS、
   * 字和上一次看到的一样（连着两次一样才算定了，只不算句末的标点、空白），就先问一次整句的那次决策调用（askSentence，带这句的号），
   * 结果存在 g.pre。只判断、列窗口，不动手；字变了（用户接着说）作废。上一件快捷输入的情况在整句到时再对一遍（specFits）。
   * talk：连续听的一句（不是按住说话）：同时问是不是对助手说的（askAway），攒着的几句也带上（和整句到时一样）。
   * 每句最多先判断一次（g.prejudged）：作废了这句就不再先判断，等整句到了再问（每句最多多问一次，知识库按句计数）。
   */
  function silence(id, ms, text, talk = false) {
    if (typeof sentenceGate !== "function" || !id || life.signal.aborted) return;
    let heard = { text: String(text ?? "") };
    try {
      if (typeof hearing?.named === "function") heard = hearing.named(heard) ?? heard; // 整句交来前也按名字修过
    } catch {
      heard = { text: String(text ?? "") };
    }
    const said = String(heard.text ?? "").trim();
    const g = guessOf(id);
    if (g.final || g.ended || g.voiceStopped) return;
    const words = sentenceStem(said);
    if (!words) return;
    const steady = words === g.heardWords;
    g.heardWords = words;
    if (g.pre && sentenceStem(g.pre.raw) !== words) dropPre(g, "the words changed");
    if (ms >= PREJUDGE_QUIET_MS && steady) void ownName(said); // 先问好，整句到时不多等
    if (!(ms >= PREJUDGE_QUIET_MS) || !steady || g.pre || g.prejudged) return;
    let on = false;
    try { on = prejudgeOn() !== false; } catch { on = false; }
    if (!on) return;
    const away = talk && typeof awayGate === "function";
    if (g.entry) {
      // 说到一半就开始了的：别的不用先判断，只先问是不是对助手说的（不是的话整句到了停下它）
      if (!away || !g.entry.listening) return;
      g.prejudged = true;
      withTurn(id, () => askAway(id, said));
      return;
    }
    g.prejudged = true;
    g.pre = withTurn(id, () => {
      if (away) askAway(id, said);
      const open = last?.running === true ? [...asks.values()].filter((a) => a.sessionId === last.sessionId).at(-1)?.id : "";
      return askSentence(away ? withHeld(said, open) : said, { spoken: true, pre: true, id, alone: said });
    });
    g.pre.raw = said; // 目前听到的字（不带攒着的）：看字变没变用
    log(`quick: ${id}: prejudging after ${Math.round(ms)} ms of quiet (${[...said].length} chars)`);
  }

  /** 这个会话有后台在做的连续操作（hasBackground 出错算没有）。 */
  function backgroundIn(sessionId) {
    try { return hasBackground(sessionId) === true; } catch { return false; }
  }

  /** p 最多等 ms：到时没回、出错都回 undefined。 */
  function within(p, ms) {
    return new Promise((resolve) => {
      const timer = timers.setTimeout(() => resolve(undefined), ms);
      timer?.unref?.();
      p.then((v) => { timers.clearTimeout(timer); resolve(v); }, () => { timers.clearTimeout(timer); resolve(undefined); });
    });
  }

  /**
   * 宿主直接做（direct）：建会话（follow 就用上一件的），用 dsh 的命令在会话里做，不开大模型这一轮。
   * 做的时候算「在做」（last 是它，running）：停止按钮停得了它，这时说的话排在后面。
   * @returns `{ done: true }`（做成了、停下了，已经回报输入框）或 `{ done: false, why, sessionId, follow }`（交给大模型：
   *   在 sessionId 这个会话里接着，why 是没成的原因）。
   */
  async function placeDirect(id, text, place, follow, sessionId) {
    const prev = last;
    const stop = new AbortController();
    // newWords：做的时候整句又来了一句（插话，loop 里中止它）：停下，交给大模型，新的话紧接着插进那一轮
    const newWords = new AbortController();
    const fast = place?.ability === FAST_KIND;
    const replay = place?.ability === REPLAY_KIND;
    // needsYou：B 路做着时这个会话来了提问或执行授权（ask / approve 收回它、中止这个）：停下，交给大模型，正常流程里再问
    const needsYou = fast || replay ? new AbortController() : null;
    const entry = { requestId: id, sessionId, running: true, endedAt: 0, asks: [...(follow ? prev.asks : []), text], reply: "", directStop: stop, newWords, needsYou, stopped: false, prev: before(prev) };
    last = entry;
    mark(id, "start");
    if (timing) timeOf(id).how = fast ? "fast" : replay ? "replay" : "direct";
    stages?.routed(id, fast ? "L1" : "L0", sessionId);
    const t0 = now();
    const way = fast ? "fast" : replay ? "replay" : "host";
    const fail = (why, sid = entry.sessionId, more = {}) => {
      if (last === entry) last = prev; // 交给大模型那一轮另起记录
      stages?.tried?.(id, fast ? "L1" : "L0", now() - t0, more.kind);
      route(sid, `quick: route ${id}: ${way} → model after ${Math.round(now() - t0)} ms (${more.kind ?? "not done"})`);
      return { done: false, why, sessionId: sid, follow: follow && sid === prev?.sessionId, ...more };
    };
    // 停下、超时、插件重新加载都用中文的原因中止（dsh 把它写进会话里那条命令的结果，复审 9）
    const ctl = new AbortController();
    let timedOut = false;
    const maxMs = direct.maxMs ?? place?.maxMs ?? DIRECT_MAX_MS;
    const took = `做了 ${Math.max(1, Math.round(maxMs / 1000))} 秒还没做完`;
    const onLife = () => ctl.abort(new Error("Qiao 重新加载了，停下了"));
    const onStop = () => ctl.abort(new Error("停下了"));
    // 插话、要用户点头停下的和超时一样：指针不说「停下了」（那是用户按停止才说的，复审 L1），会话里写交给助手接着做
    const quiet = (text) => {
      try { direct.expired?.(sessionId, text); } catch { /* 只是指针 */ }
    };
    const onWords = () => { quiet("又说了一句，交给助手接着做"); ctl.abort(new Error("你又说了一句，先停下了")); };
    const onNeeds = () => { quiet("要你同意，交给助手接着做"); ctl.abort(new Error("要你同意，先停下了")); };
    life.signal.addEventListener("abort", onLife, { once: true });
    stop.signal.addEventListener("abort", onStop, { once: true });
    newWords.signal.addEventListener("abort", onWords, { once: true });
    needsYou?.signal.addEventListener("abort", onNeeds, { once: true });
    // 要用户点头而停下的（不是超时、插话、停止）
    const asked = () => Boolean(needsYou?.signal.aborted) && !timedOut && !newWords.signal.aborted && !stop.signal.aborted;
    const timer = timers.setTimeout(() => {
      timedOut = true;
      // 先告诉命令那边是超时（指针不说「停下了」，那是用户按停止才说的）
      try { direct.expired?.(sessionId); } catch { /* 只是指针 */ }
      ctl.abort(new Error(`${took}，停下了`));
    }, maxMs);
    timer?.unref?.();
    let value;
    let sent = false;
    // 超时（复审 8）：写明超时了、已经做好了哪些；插话：停下，做到哪交给大模型，新的话紧接着插进去
    const cutOrLate = async (cut) => {
      const doneSoFar = String((await Promise.resolve().then(() => direct.progress?.(sessionId)).catch(() => "")) || "");
      if (cut === "asked") return fail(`做到一半要用户同意，先停下了；${doneSoFar ? `已经${doneSoFar}` : "还什么都没做好"}`, entry.sessionId, { kind: "要同意", note: directAskNote(doneSoFar) });
      if (cut) return fail(`用户又说了话，先停下了；${doneSoFar ? `已经${doneSoFar}` : "还什么都没做好"}`, entry.sessionId, { kind: "插话", note: directCutNote(doneSoFar) });
      return fail(`${took}，停下了；${doneSoFar ? `已经${doneSoFar}` : "还什么都没做好"}`, entry.sessionId, { kind: "超时" });
    };
    try {
      await status(id, "started", { text, session: sessionId, ...(follow ? { follow: true } : {}) });
      if (stop.signal.aborted) throw stop.signal.reason ?? new Error("停下了");
      if (newWords.signal.aborted) throw newWords.signal.reason ?? new Error("你又说了一句");
      // 预先记下的做法带上这句原话：/do 收到的原话对得上才用（复审 7）
      direct.arm?.(sessionId, place, text);
      sent = true;
      stages?.step(id);
      value = await withPeer((peer) => call(peer, "commands/execute", { agentId: sessionId, line: `/${direct.name ?? "do"} ${text}`, submittedAttachments: [] }, ctl.signal));
    } catch (error) {
      if (life.signal.aborted) return { done: true };
      if (!stop.signal.aborted) {
        if (asked()) {
          log(`quick: ${id}: the host stopped: it needs the user's consent, handing it to the model`);
          return await cutOrLate("asked");
        }
        const cut = newWords.signal.aborted && !timedOut;
        log(`quick: ${id}: the host could not do it directly (${timedOut ? "took too long" : cut ? "new words came" : error?.message ?? error}), handing it to the model`);
        if (timedOut || cut) return await cutOrLate(cut);
        // 上一件的会话被用户删了：交给大模型时新开
        if (error?.dsh === "session/not-found") one?.gone(sessionId);
        return error?.dsh === "session/not-found" ? fail("", "", { kind: "出错" }) : fail("", entry.sessionId, { kind: "出错" });
      }
    } finally {
      timers.clearTimeout(timer);
      life.signal.removeEventListener("abort", onLife);
      stop.signal.removeEventListener("abort", onStop);
      newWords.signal.removeEventListener("abort", onWords);
      needsYou?.signal.removeEventListener("abort", onNeeds);
    }
    if (stop.signal.aborted) {
      entry.running = false;
      entry.endedAt = now();
      closeOpen(id);
      log(`quick: ${id}: stopped while the host was doing it${sent ? "" : " (before it started)"}`);
      route(entry.sessionId || sessionId, `quick: route ${id}: ${way} stopped after ${Math.round(now() - t0)} ms`);
      // 固定会话（one）不收、不改名
      if (!follow && one === null) {
        // 这件新开的会话：还没动手就停下的收掉（空会话不留）；动过手的用原话起名（没有大模型那一轮，不会自己起名）
        if (!sent) {
          entry.sessionId = "";
          await Promise.resolve().then(() => direct.discard?.(sessionId)).catch(() => {});
        } else await withPeer((peer) => call(peer, "session/rename", { request: { sessionId, title: clip(text, 40) } }, life.signal)).catch(() => {});
      }
      // Esc 撤回这一句（takeBack）：话放回输入框或者不做了，不说「停下了」
      const back = entry.takenBack && typeof entry.takenBack === "object" ? entry.takenBack : null;
      if (back) {
        guessOf(id).undone = true;
        await status(id, back.fill ? "filled" : "dropped", backSaid(back, text));
        return { done: true };
      }
      await status(id, "failed", { error: "停下了", ...(entry.sessionId ? { session: entry.sessionId } : {}) });
      return { done: true };
    }
    const result = value?.result;
    if (result?.kind !== "success") {
      if (asked()) {
        log(`quick: ${id}: the host stopped: it needs the user's consent, handing it to the model`);
        return await cutOrLate("asked");
      }
      // 插话、超时中止时命令自己先回了「停下了」：照插话、超时交
      if (newWords.signal.aborted || timedOut) {
        log(`quick: ${id}: the host stopped (${timedOut ? "took too long" : "new words came"}), handing it to the model`);
        return await cutOrLate(newWords.signal.aborted && !timedOut);
      }
      log(`quick: ${id}: the host did not get it done directly, handing it to the model`);
      // 会话里写的是给用户看的短话；给大模型的原因（direct.reason：{ why, tried, note?, kind? }）另记着；tried false 是宿主没动手
      const got = await Promise.resolve().then(() => direct.reason?.(entry.sessionId)).catch(() => null);
      const why = (typeof got === "string" ? got : got?.why) || (typeof result?.text === "string" ? result.text : "");
      const tried = !(got && typeof got === "object" && got.tried === false);
      const more = { kind: got?.kind || (tried ? "没做成" : "没动手"), ...(typeof got?.note === "string" && got.note ? { note: got.note } : {}) };
      return { ...fail(why, entry.sessionId, more), tried };
    }
    const line = clip(result.text || "做好了", 200);
    entry.running = false;
    entry.endedAt = now();
    entry.reply = line;
    entry.direct = true;
    closeOpen(id);
    log(`quick: ${id}: done by the host, no model turn`);
    route(entry.sessionId, `quick: route ${id}: ${way} done in ${Math.round(now() - t0)} ms`);
    // 新建的会话没有大模型那一轮，不会自己起名：用这句话
    if (!follow && one === null) await withPeer((peer) => call(peer, "session/rename", { request: { sessionId: entry.sessionId, title: clip(text, 40) } }, life.signal)).catch(() => {});
    one?.ended(entry.sessionId);
    noteActed(id); // 宿主直接动了电脑
    await status(id, "done", { reply: line, session: entry.sessionId });
    await handedTo(id, null, text); // 做完了：再撤回也收不回
    return { done: true };
  }

  /**
   * 往这件事里插了话：要的可能变了，不再先出结果；已经先出了的，这一轮结束照常回报（more），
   * 插话那一轮只回了话、没调工具，也要把结局交给输入框（不然框一直停在「在做」）。
   */
  function steeredIn(entry) {
    entry.putIn = (entry.putIn ?? 0) + 1;
    entry.noEarly = true;
    if (entry.early) entry.early.more = true;
  }

  /** 现在能不能先出结果：只做一件事（决策模型说的）、没插过话、说完了、没停、没撤回、还是最新的这件、没在问用户、没在打断重来。 */
  function earlyFree(entry) {
    return entry.kindOk === true && !entry.noEarly && !entry.listening && !entry.stopped && !entry.takenBack && !entry.dropped
      && entry.running === true && last === entry && !(entry.cut?.size > 0) && !life.signal.aborted
      && ![...asks.values()].some((a) => a.sessionId === entry.sessionId);
  }

  /**
   * 跟着这一轮的事件和模型正在写的字，判断能不能先出结果（watch 里用）：
   *   - desktop 的结果宿主核对过做成了（doneOf）：记下宿主的那句（armed）；之后又调了工具、用户插了话、换了一个没核对上的结果：作废；
   *   - 模型接着开始写字（text-delta），EARLY_HOLD_MS 里没出现工具调用（tool-call-delta）：结果卡片先用宿主的话出来（status done，early）；
   *     写着写着出现了工具调用（还有下一步）：作废，等下一次核对过的结果。
   * 拿不准都不提前：只做一件事没问到、在问用户、在打断重来、模型这一步不写字直接调工具，都照旧等这一轮结束。
   */
  function earlyCard(entry, boxId, sessionId) {
    let armed = null;
    let timer = null;
    const clear = () => {
      if (timer) timers.clearTimeout(timer);
      timer = null;
    };
    const disarm = () => {
      armed = null;
      clear();
    };
    const fire = () => {
      timer = null;
      if (!armed || entry.early || !earlyFree(entry)) return;
      entry.early = { line: armed.line, at: now(), more: false };
      armed = null;
      log(`quick: ${boxId}: the card is out before the model's last words`);
      void status(boxId, "done", { reply: entry.early.line, early: true, session: sessionId });
    };
    return {
      event(event) {
        if (entry.early) {
          // 先出了结果模型却还在调工具（判断错了）：这一轮结束时照常回报，卡片原地换成真正的结局
          if (event?.type === "tool/call") entry.early.more = true;
          return;
        }
        if (event?.type === "tool/result") {
          clear();
          armed = doneOf(event);
        } else if (event?.type === "tool/call" || (event?.type === "user/message" && event.data?.source?.kind === "user")) disarm();
        else if (event?.type === "assistant/message" && (event.data?.message?.content ?? []).some?.((part) => part?.type === "tool-call")) disarm();
      },
      stream(frame) {
        if (!armed || entry.early) return;
        if (frame.type === "start") {
          clear(); // 重试的另一次：重新等它写字
          return;
        }
        if (frame.type !== "chunk") return;
        const chunk = frame.chunk ?? {};
        if (chunk.type === "tool-call-delta") disarm();
        else if (chunk.type === "text-delta" && /\S/u.test(String(chunk.text ?? "")) && !timer) {
          timer = timers.setTimeout(fire, EARLY_HOLD_MS);
          timer?.unref?.();
        }
      },
      stop: clear,
    };
  }

  function guessOf(id) {
    let g = guesses.get(id);
    if (!g) {
      // prev：上一段转出来的字（这段一样就是停顿了）；entry：说到一半就开始的这一轮（边说边做）
      // opened：最后开的那个；apps：这句话里开了的（按先后，[{ id, name }]；用户连着说「打开 A，打开 B」会有几个）；
      // asked：上次问决策模型时已经开了几个（同一段字、又开了一个，再问还要不要开下一个）；
      // picks：决策模型选中、要开（或开了）的应用的名字（按先后）；asking：正问着决策模型的有几个；told：告诉过模型前几个
      // guessing：正在问要不要开应用；guessNext：问着的时候又来的最新一段（{ text, heard }），问完接着问
      // readying：正在问「能开始了吗」；readyAt：上次问的时候；readyText：上次问的那句；readyTimer：节流等着的
      // written：字是输入法的语音写进输入框的（说到一半开的应用在后台开）；behind：在后台开了、还没调到前面的（bundle id，按先后）；
      // sentIn：整句来了、要交（后台开的调到前面；handed 是 work 交给了哪一轮，不是这个）；fronting：调到前面这一串（整句判断要开别的，等它调完再开）
      // over：告诉过输入框说完了；overSeen：见过的字（不算标点）；overAt、overAudio：字最近一次真变的时候（overCheck）
      g = { written: false, behind: [], sentIn: false, fronting: null, text: "", shown: "", opened: null, apps: [], asked: 0, judged: false, final: false, ended: false, retried: "", box: null, prev: "", entry: null, starting: false, picks: [], asking: 0, told: 0, guessing: false, guessNext: null, readying: false, readyAt: -Infinity, readyText: "", readyTimer: null, over: false, overSeen: [], overAt: 0, overAudio: false };
      guesses.set(id, g);
      while (guesses.size > 8) guesses.delete(guesses.keys().next().value);
    }
    return g;
  }

  /**
   * 一段说到一半的录音：转成字，送回输入框边说边显示（用户 12-18），再猜应用、先打开。从不抛错，也不挡整句。
   * 插话、已经开过、关了提前打开时照样转字显示，只是不猜。
   */
  /** 说到一半的这句话：里面问决策模型都带这句的号（decide.js withTurn，知识库按句计数）。 */
  function guess(req) {
    return withTurn(String(req?.id ?? ""), () => guessIn(req));
  }
  async function guessIn(req) {
    const id = String(req?.id ?? "");
    if (!id) return;
    const g = guessOf(id); // 先记上：这段不转也要占位，整句、丢弃来了能作废它
    if (req.drop === true) {
      g.halt?.(true); // 没有整句了：照听到的停
      g.final = true; // 录音被丢了（Esc、关掉）：还没回来的猜测作废，出了的指针收起来
      dropPre(g, "dropped");
      closeOpen(id);
      // 说到一半开始了的这一轮：停下（排在开始的后面，开始还没做完也能停到）
      chain = chain.then(() => dropEarly(g, "dropped"));
      return;
    }
    if (req.box) g.box = req.box;
    if (req.talk === true || (req.audio && talkAudio)) g.talk = true; // 连续听的半句：动手、开应用之前都要先判出是对助手说的
    // 电脑操作没开：按着说话的这一刻就说（说一次），不转、不猜、不提前开应用
    if (cuaOff()) {
      if (!g.cuaTold && !g.final) { g.cuaTold = true; await status(id, "preparing", { text: CUA_OFF }); }
      return;
    }
    // written：用户用输入法的语音说进输入框的字（页面认出来的，用户 12-21）：已经是字，不用转，也不回显（字就在输入框里）
    // streamed：连续听时边说边转出来的半句（lib/realtime.js，req.said）：已经是字，不用转；是说的（应用照常开到前面），
    // 和本机识别一样按名字修；输入框上的字那边自己送（talk-words），这里不回显；说完没说完由那边断句，这里不看字停没停
    const streamed = typeof req.text === "string" && !req.audio && req.said === true;
    const written = typeof req.text === "string" && !req.audio && !streamed;
    if (life.signal.aborted || (!hearing && !written && !streamed) || g.final) return;
    if (written) g.written = true;
    // 第一段半句一到就开始列屏幕上的窗口（停顿判断、不等停顿判断要用；边说边做才要，插话不要）
    if (listen && earlyOn() && !g.entry && !otherRunning(g)) void listHalf(g);
    let heard = written ? { text: req.text } : null;
    if (streamed) {
      heard = { text: req.text };
      try {
        if (typeof hearing?.named === "function") heard = hearing.named(heard) ?? heard;
      } catch {
        heard = { text: req.text };
      }
      keepHint(heard);
    } else if (!written) {
      if (hearingPartial) {
        nextPartial = req; // 上一段还在转：记下这段（只留最新的），转完接着转
        return;
      }
      hearingPartial = true;
      try {
        heard = await hearing.hear(String(req.audio ?? ""));
        keepHint(heard);
      } catch (error) {
        heard = null; // 模型还在下载、转不了：不猜；还在按着就告诉用户
        if (error?.name === "HearPreparing" && !g.final) await modelWait(id, error);
      } finally {
        hearingPartial = false;
        const queued = nextPartial;
        nextPartial = null;
        // 停下了（热更新、dsh 重连）：排着的那段不转（hearing 已经 dispose，再转会另起一个识别进程，12-18 复审）
        if (queued && !life.signal.aborted) void guess(queued);
      }
    }
    const text = String(heard?.text ?? "").trim();
    pressFrom(id, req, heard?.seconds);
    if (!text || g.final || life.signal.aborted) return;
    // 声音一停先判断用的（silence）：最近看到的字；用户接着说、字变了，先问的那次作废
    if (streamed) {
      g.heardWords = sentenceStem(text);
      if (g.pre && sentenceStem(g.pre.raw) !== g.heardWords) dropPre(g, "more words came");
    }
    mark(id, "text");
    if (text !== g.shown) {
      g.shown = text;
      if (!written && !streamed) await status(id, "partial", { text }); // 边说边显示
    }
    if (!written && !streamed) overCheck(id, g, text, heard?.seconds);
    // 连着两段转出来一样：用户停顿了。边说边做：开始这一轮，或者把目前听到的整句插进去。
    // 没停顿：还没开始就问决策模型第一步定了没有，定了不等停顿就开始（readyCheck）。
    const paused = text === g.prev;
    g.prev = text;
    // 在跟别人聊：半句不提前动手、不开应用、不插话，等整句判了再说
    if (g.talk) heardIn(id);
    if (g.talk && chatting()) return;
    if (paused && !g.final) talkOn(id, g, text);
    else if (!g.final) readyCheck(id, g);
    if (typeof preopen !== "function" || !guessOn() || !earlyOn()) return;
    await guessApp(id, g, text, heard);
  }

  /**
   * 转出来的字（不算标点、全角半角、大小写）连着 OVER_MS 的录音没变：说完了，告诉输入框（只说一次；按住说话时输入框不理它）。
   * 只有识别来回跳才算没变：退回见过的那句，或者又出现见过的那句（overSeen，这句话里见过的，最近 OVER_SEEN 个）。
   * 没见过的字（多出来的、慢慢说出来的一个字）都是真变了：从它重新算。
   * seconds：这段录音多长（转字给的）；没有就按收到的时间。
   */
  function overCheck(id, g, text, seconds) {
    if (g.over || g.final || life.signal.aborted) return;
    const words = text.normalize("NFKC").replace(MARKS, "").toLowerCase();
    if (!words) return;
    const audio = Number.isFinite(seconds);
    const at = audio ? seconds * 1000 : now();
    if (audio !== g.overAudio) g.overSeen = [];
    if (!g.overSeen.includes(words)) {
      g.overSeen.push(words);
      if (g.overSeen.length > OVER_SEEN) g.overSeen.shift();
      g.overAudio = audio;
      g.overAt = at;
      return;
    }
    if (at - g.overAt < OVER_MS) return;
    g.over = true;
    log(`quick: ${id}: words unchanged for ${((at - g.overAt) / 1000).toFixed(1)} s`);
    void status(id, "over");
  }

  /**
   * 说到一半的字：问决策模型要不要先开应用（guess 里调）。一句话同时只问一个：正问着的时候又来了新的一段，
   * 只记最新的一段（guessNext），这个问完马上问它（12-20：以前每段都另问一个，几个答案一起回来、一起比字）。
   */
  async function guessApp(id, g, text, heard) {
    if (g.guessing) {
      g.guessNext = { text, heard };
      return;
    }
    g.guessing = true;
    try {
      await guessAppNow(id, g, text, heard);
    } finally {
      g.guessing = false;
      const next = g.guessNext;
      g.guessNext = null;
      if (next && !g.final && !g.ended && !life.signal.aborted) await guessApp(id, g, next.text, next.heard);
    }
  }

  /** 问一次（guessApp 排着调；开了一个、同一段还点名了别的，接着再问）。 */
  async function guessAppNow(id, g, text, heard) {
    // 上一件还在做：这句是插话，不提前开。开了一个以后接着听：用户连着说「打开 A，打开 B，打开 C」、改口「不对，用 B」，
    // 再问决策模型还要不要再开一个（开过的不再是选项），按说的先后开，最后说的那个在最前面（用户 12-18）。
    // 答案回来时又开了一个的，那个答案不算（still 看开了几个）。
    if ((text === g.text && g.apps.length === g.asked) || g.final || g.ended || g.apps.length >= MAX_OPENS || life.signal.aborted || otherRunning(g)) return;
    g.text = text;
    g.asked = g.apps.length;
    const n = g.apps.length;
    let asked = false;
    let answered = false;
    let app = null;
    // 输入法的语音写进输入框的字：在后台开，输入框留着键盘（应用调到前面，输入框没了键盘，后面的字就写不进来了，用户 12-21）
    const background = g.written;
    g.asking++;
    try {
      // 答案回来时整句还没到、最新听到的（g.prev）前面还是这些字，或者至少到选中的应用名字为止的字没变（keepsApp：
      // 后面那截识别边说边改，不影响要开哪个，12-20），才开（晚到的答案不开：用户说着说着改了口、换了应用）
      app = await preopen(text, {
        key: id,
        box: g.box,
        already: g.opened,
        opened: g.apps.slice(),
        ...(background ? { background: true } : {}),
        ...(g.talk ? { talk: true } : {}),
        still: (picked) => !g.final && g.apps.length === n && !g.ended && (goesOn(g.prev, text) || (picked != null && keepsApp(g.prev, text, picked))) && !life.signal.aborted && !otherRunning(g),
        answered: (yes) => { asked = true; answered = yes; },
        // 选中了、要开了：边说边做开始这一轮时告诉模型（开之前指针先停一下，不等它开完）
        picked: (name) => { if (name && !g.final && !g.ended && !g.picks.includes(String(name))) g.picks.push(String(name)); },
      });
    } catch {
      app = null; // 猜不了就算了
    } finally {
      g.asking--;
    }
    if (app && g.apps.some((a) => a.id === app)) app = null; // 开过的不算又开了一个
    if (app) {
      g.opened = app;
      g.apps.push({ id: app, name: g.picks.at(-1) ?? app });
      mark(id, "app");
      stages?.app?.(id, app);
      log(`quick: opened ${app}${background ? " behind the box" : ""} while still talking${g.apps.length > 1 ? ` (${g.apps.length} in this sentence)` : ""}`);
      if (background) {
        g.behind.push(app);
        if (g.sentIn) frontBehind(g); // 开好时整句已经交出去了：接着调到前面
      }
      // 同一段里还点名了别的：马上再问下一个（不等下一段；排着的新一段在这之后问）
      if (g.text === text) await guessAppNow(id, g, text, heard);
    } else if (asked && !answered && g.text === text && g.retried !== text) {
      // 决策模型没回（超时、出错）：同一句下一段再问，只再问一次（没 key 时每段都问、每段记一行，12-18 复审）
      g.retried = text;
      g.text = "";
    }
    // 问过决策模型的半句记一行（开发版的日志，整句本来就记）：只记字数，不记说的字
    if (asked) log(`quick: partial ${Number.isFinite(heard?.seconds) ? heard.seconds.toFixed(1) : "?"} s: ${[...text].length} chars → ${app ? "开了" : answered ? "没开" : "决策模型没回"}`);
  }

  /**
   * 整句的录音转成字了：马上按整句判断要不要开（12-18：「开微信」说到一半只听到「微信」没开，整句要等判断「接着上一件还是新开」、
   * 建会话、发消息以后 index.js 才判断，又晚 0.5～1 秒）。说到一半开过的（already）：选的还是它不再出指针、不再停；
   * 改了口要开别的就开别的；说不用开了：说到一半出的指针收起来。上一件还在做（这句是插话）不开。
   * 不等、不抛错；Agent 收到这句时 index.js 照旧再判断一次（开过的不再出「正在打开」）。
   */
  function openWhenHeard(id, text, box) {
    const g = guessOf(id);
    if (box) g.box = box;
    if (typeof preopen !== "function" || !guessOn() || g.judged) return;
    if (otherRunning(g)) {
      if (g.opened) closeOpen(id); // 成了插话：说到一半出的指针收起来
      return;
    }
    g.judged = true;
    // 第几次按整句判断（heardAgain 按另一路识别回来的字重判时加一）：旧的那次答案回来时不再开、不再收
    const gen = (g.judgeGen = (g.judgeGen ?? 0) + 1);
    let answered = false;
    const still = () => !life.signal.aborted && !g.ended && gen === g.judgeGen;
    const was = g.apps.length;
    let name = "";
    void Promise.resolve(g.fronting) // 整句一到就在调后台开的到前面（frontBehind）：调完再开别的，别的才在最前面
      .catch(() => {})
      // 只在问之前看上一件在不在做：答案回来时 last 可能已经是这句自己刚建的会话（running），那不算插话。
      // 这句已经收了（没交出去、没听清）：答案晚到也不开。说到一半开过的不再开（skip）：不然整句选的第一个
      // 会把后来开的挡到后面。
      .then(() => preopen(text, { key: id, already: g.opened, box: g.box, still, skip: (app) => g.apps.some((a) => a.id === app?.id), answered: (yes) => { answered = yes; }, picked: (n) => { name = String(n ?? ""); } }))
      .then(async (app) => {
        if (app && !g.apps.some((a) => a.id === app)) {
          log(`quick: opened ${app} right after hearing`);
          mark(id, "app");
          stages?.app?.(id, app);
          g.opened = app;
          g.apps.push({ id: app, name: name || app });
        }
        if (gen !== g.judgeGen) return; // 字变了、按新的字重判了：这次的「不用开了」「还点名了别的」不算
        if (!app && g.opened && answered) {
          closeOpen(id);
          return;
        }
        await Promise.resolve(g.fronting).catch(() => {});
        // 说到一半开过的：整句里还点名了没开的（说得快，最后那个没赶上），按先后再开
        if (was === 0) return;
        for (let k = 0; k < MAX_OPENS && still() && g.apps.length < MAX_OPENS; k++) {
          name = "";
          const more = await preopen(text, { key: id, already: g.opened, box: g.box, still, opened: g.apps.slice(), picked: (n) => { name = String(n ?? ""); } });
          if (!more || g.apps.some((a) => a.id === more)) return;
          log(`quick: opened ${more} right after hearing (${g.apps.length + 1} in this sentence)`);
          g.opened = more;
          stages?.app?.(id, more);
          g.apps.push({ id: more, name: name || more });
        }
      })
      .catch(() => {});
  }

  /**
   * 整句先按本机转的字（before）判断过要不要开应用，另一路识别回来的字（text）不一样：照「字变了」的办法——新的字接着旧的
   * 往下说（goesOn），或者到开了的应用名字为止没变（keepsApp），先前的判断还算数；不然按新的字再判断一次（openWhenHeard：
   * 选的还是它不动、改了口开别的、不用开了收起指针），还没回来的那次作废。
   */
  function heardAgain(id, before, text, box) {
    const g = guessOf(id);
    if (!g.judged) {
      openWhenHeard(id, text, box);
      return;
    }
    const holds = goesOn(text, before) || (g.apps.length > 0 && g.apps.every((a) => keepsApp(text, before, a)));
    if (holds || g.ended) return;
    g.judged = false;
    openWhenHeard(id, text, box);
  }

  /**
   * 当天的语音识别用完了、开关点说这时不能说（lib/realtime.js DAY_CAP_POLICY，voiceCap 回剩下的毫秒）：本机有模型（localOk）
   * 回 true，只用本机的；没有就抛 HearOff（带 ms 和要显示的 say），不退回经知识库的整句识别。没用完回 false。
   */
  function capCheck(localOk = false) {
    // voiceCap 回毫秒，或 { ms, say }（say：要给用户看的那句，开关点是 notice 时）
    let ms = 0;
    let say = "";
    try {
      const got = voiceCap();
      ms = Number(typeof got === "object" && got ? got.ms : got) || 0;
      say = typeof got === "object" && got && typeof got.say === "string" ? got.say : "";
    } catch {
      ms = 0;
    }
    if (!(ms > 0)) return false;
    // 只拦经服务端的那几路：本机有模型的照用本机（回 true：只用本机的）
    if (localOk) return true;
    throw Object.assign(new HearOff("today's voice used up"), { ms, say });
  }

  /** 按住说话流式识别听出来的整次（lib/realtime.js holdText；只对页面带 held 的）：{ text }（按名字修过、带「可能是」），没听成、没有这一路回 null。 */
  async function heldOf(id, req) {
    // 只有页面说这段是边说边听过的（held）才等：本机切出来的句子、流式没开起来的按住，不白等
    if (req?.held !== true || typeof heldWords !== "function") return null;
    let text = null;
    try {
      text = await heldWords(id);
    } catch {
      text = null;
    }
    if (typeof text !== "string") return null;
    if (timing) timeOf(id).cloud = { ms: 0, used: false, why: "streamed" };
    stages?.asr?.(id, { src: "stream" });
    log(`quick: ${id}: whole sentence streamed — ${[...text].length} chars`);
    const heard = { text };
    try {
      return typeof hearing?.named === "function" ? (hearing.named(heard) ?? heard) : heard;
    } catch {
      return heard;
    }
  }

  /**
   * 整句的录音转成字（用户 12-21：边说用本机，说完那一整句再交给后台识别一遍，lib/cloud-hear.js）：两路同时开始，不排队。
   * 本机的先回来就先按它走（ahead(heard)：判断要不要开应用、在输入框上显示，不等另一路）；另一路限时内回了字（不是空的）
   * 用它，超时、出错、429、空的用本机的。本机转不了（模型还在下载）而另一路有字，照样用；都没有字抛本机的错。
   * 另一路的字也按名字修（hearing.named，lib/names.js）。日志只记字数、耗时、用的哪一路、没用上的原因，不记字。
   * cloudHear 没给、ready() 假（关了、没登录、后台停着）：只用本机的，和原来一样。
   * 前面两条：按住说话流式识别听成了的用它（heldOf）；本机没有模型（正式版不下）只等经知识库的那一路（alone），它也没有抛 HearOff。
   */
  const hearOwn = async (id, req, ahead) => ownHeard(await hearWhole(id, req, ahead));

  async function hearWhole(id, req, ahead = null) {
    // 按住说话时流式识别已经边说边听了（lib/realtime.js holdText）：用它的字，不再识别；它没听成（null）才照下面的办法
    const streamed = await heldOf(id, req);
    if (streamed) return streamed;
    const wav = String(req.audio);
    let on = false;
    try { on = typeof cloudHear === "function" && cloudHear.ready?.() !== false; } catch { on = false; }
    // 本机没有模型（正式版不下，lib/hear.js）：只有经知识库的那一路，等它（alone）；它也没有就安静地不能用（HearOff）
    let localOk = true;
    try { localOk = typeof hearing.usable === "function" ? (await hearing.usable()) !== false : true; } catch { localOk = true; }
    // 当天的用完了：本机有模型就只用本机的（不传知识库）
    if (capCheck(localOk)) return await hearing.hear(wav);
    if (!localOk) {
      // 没开着也问一声：它回为什么没传（关了、没登录才是真的没有识别手段；退避、后台停着只是这次不行）
      if (typeof cloudHear !== "function") throw new HearOff();
      let got;
      try {
        got = await cloudHear(wav, life.signal, { alone: true });
      } catch (error) {
        log(`quick: ${id}: cloud hearing threw (${errorNote(error)})`);
        got = { text: "", why: "error" };
      }
      const theirs = String(got?.text ?? "").trim();
      if (timing) timeOf(id).cloud = { ms: got?.ms ?? 0, used: Boolean(theirs), why: got?.why || (theirs ? "" : "nothing") };
      stages?.asr?.(id, { src: "cloud", cloud: got?.ms, cloudUsed: Boolean(theirs), cloudWhy: got?.why || (theirs ? "" : "nothing") });
      log(`quick: ${id}: whole sentence cloud only — ${theirs ? `${[...theirs].length} chars` : got?.why || "nothing"} in ${Math.round(got?.ms ?? 0)} ms`);
      // 真的没有识别手段（关了、没登录、账号被拒 401 / 403）：安静地不能用（HearOff，页面锁一会儿麦）。
      // 超时、断网、5xx、429、退避中、太大、空的：只是这次没听清（下面按没有字处理），不锁
      if (!theirs && NO_WAY.has(got?.why)) throw new HearOff();
      const heard = { text: theirs, seconds: got?.seconds };
      try {
        return typeof hearing.named === "function" ? (hearing.named(heard) ?? heard) : heard;
      } catch {
        return heard;
      }
    }
    if (!on) {
      const only = await hearing.hear(wav);
      stages?.asr?.(id, { src: "local", local: (only?.inferenceSeconds ?? NaN) * 1000 });
      return only;
    }
    let early = null; // 另一路比本机先回来、有字：不先显示本机的（免得输入框上的字马上又换）
    const drop = new AbortController(); // 不等另一路了（半句已经判成宿主做的那句）：撤下上传
    const up = Promise.resolve()
      .then(() => cloudHear(wav, AbortSignal.any([life.signal, drop.signal])))
      .catch((error) => {
        // cloudHear 本该从不抛错；万一抛了（或 AbortSignal.any 抛了）记下种类，以后看得出原因（不记字、不记 key）
        log(`quick: ${id}: cloud hearing threw (${errorNote(error)})`);
        return { text: "", ms: 0, why: "error" };
      })
      .then((got) => {
        early = String(got?.text ?? "").trim() !== "";
        return got;
      });
    let local = null;
    let failed = null;
    try {
      local = await hearing.hear(wav);
    } catch (error) {
      failed = error;
    }
    const mine = String(local?.text ?? "").trim();
    // 说到一半已经判成宿主直接做、B 路或只做一件、先不开始的那段（heldText），本机的整句和它一样：不等另一路
    // （12-21 复审：最快的几条路不能为再识别一遍慢下来）
    const held = guesses.get(id)?.heldText;
    if (mine && !early && held && sameWords(mine, held)) {
      drop.abort();
      if (timing) timeOf(id).cloud = { ms: 0, used: false, why: "held" };
      stages?.asr?.(id, { src: "local", local: (local?.inferenceSeconds ?? NaN) * 1000, cloudUsed: false, cloudWhy: "held" });
      log(`quick: ${id}: whole sentence local — ${[...mine].length} chars, the held words, cloud not waited for`);
      return local;
    }
    if (mine && !early && typeof ahead === "function") {
      try { await ahead(local); } catch { /* 先走一步而已 */ }
    }
    const got = (await up) ?? { text: "", ms: 0, why: "error" };
    let theirs = String(got.text ?? "").trim();
    let why = got.why || (theirs ? "" : "nothing");
    // 只差标点、空白、全角半角、大小写（sameWords）：用本机的字，不换（12-21 复审：换了会当成改了口——说的时候已经交给模型的
    // 拒掉写好的一步、再插一遍）。长短差太多（不到本机的一半、超过两倍）多半是另一路听错了：也用本机的。
    if (theirs && mine) {
      const a = [...looseWords(mine)].length;
      const b = [...looseWords(theirs)].length;
      if (sameWords(theirs, mine)) { theirs = ""; why = "same"; }
      else if (a > 0 && (b * 2 < a || b > a * 2)) { theirs = ""; why = "length"; }
    }
    if (timing) timeOf(id).cloud = { ms: got.ms, used: Boolean(theirs), why };
    stages?.asr?.(id, { src: theirs ? "cloud" : "local", local: (local?.inferenceSeconds ?? NaN) * 1000, cloud: got.ms, cloudUsed: Boolean(theirs), cloudWhy: why });
    const seconds = local?.seconds ?? got.seconds;
    log(`quick: ${id}: whole sentence ${theirs ? "cloud" : "local"} — local ${failed ? "failed" : `${[...mine].length} chars in ${local?.inferenceSeconds?.toFixed?.(2) ?? "?"} s`}, cloud ${got.text ? `${[...String(got.text).trim()].length} chars` : why} in ${Math.round(got.ms ?? 0)} ms${theirs ? ", differs" : why === "same" || why === "length" ? `, ${why}` : ""}`);
    if (!theirs) {
      if (failed) throw failed;
      return local;
    }
    const heard = { ...(local ?? {}), text: theirs, seconds };
    delete heard.hint; // 「可能是」是按本机的字找的
    try {
      return typeof hearing.named === "function" ? (hearing.named(heard) ?? heard) : heard;
    } catch {
      return heard;
    }
  }

  /**
   * 后台开了的（输入法语音说着话时开的）按开的先后调到前面，说到一半就开始的这一轮要用的那个（inUse）放到最后：它在最前面。
   * 排成一串（g.fronting），不抛错。整句一到就调（输入框交了这句就不再要键盘）；输入框放开键盘（listen.handed、finishEarly 的
   * listen.end）等它调完，这一轮挂着的按键才不会落到还没到前面的应用上。
   */
  function frontBehind(g) {
    const list = g.behind.splice(0);
    if (!list.length || typeof front !== "function") return g.fronting ?? Promise.resolve();
    let use = null;
    try { use = g.entry?.sessionId ? inUse(g.entry.sessionId) ?? null : null; } catch { use = null; }
    list.sort((a, b) => Number(a === use) - Number(b === use));
    g.fronting = list.reduce((p, app) => p.then(() => front(app)).catch(() => {}), Promise.resolve(g.fronting));
    return g.fronting;
  }

  /**
   * 收起这句说到一半、听完以后出的指针（壳那边是 quick:<请求 id> 的；会话自己的提前打开接过去了的，收也不动它）。
   * 收了以后这句不再提前开（12-18 复审：没交出去以后才回来的整句判断又开了一次）。不抛错。
   */
  function closeOpen(id) {
    const g = guessOf(id);
    g.ended = true;
    g.behind = []; // 没交出去：后台开的留在后面，不调到前面
    try {
      endOpen(id);
    } catch {
      // 收不了就算了：指针自己会超时收起
    }
  }

  /**
   * 用户停顿了（连着两段转出来一样）：还没开始就开始这一轮；开始了、字变了就插话告诉它目前听到的整句。
   * 都排在 chain 上：整句到了排在它们后面，说完那句不会被晚到的「还在说」插到后面去。
   */
  function talkOn(id, g, text) {
    if (life.signal.aborted) return;
    // 停顿下来的新话先让决策模型判断（lib/talk-gate.js，用户 12-18：等有用的信息再交给大模型）
    if (typeof talkGate === "function") {
      if (g.gating) {
        g.gateNext = text; // 判断着上一段：只留最新的
        return;
      }
      void gateTalk(id, g, text);
      return;
    }
    talkOnNow(id, g, text);
  }

  /**
   * 判断停顿下来的这一段（和上次判断过的比，新说的那些）：交给助手 → 照旧边说边做（开始这一轮、插话告诉它）或插进正在做的那件；
   * 先攒着 → 记下，跟下一段一起判断；不是对助手说的 → 不交（整句到了照旧原样交，大模型自己分）；停下 → 停下正在做的、这段录音不交。
   */
  async function gateTalk(id, g, text) {
    g.gating = true;
    try {
      const before = g.judgedText ?? "";
      const piece = (before && text.startsWith(before) ? text.slice(before.length) : text).replace(/^[\s。．.!！?？，,、；;：:…]+/u, "").trim();
      if (!piece || g.final) return;
      const other = otherRunning(g) ? last : null;
      const entry = g.entry?.listening && g.entry.running === true ? g.entry : other;
      const asking = entry ? [...asks.values()].find((a) => a.sessionId === entry.sessionId)?.questions?.[0] : null;
      let verdict = "hold";
      let hit = null;
      let asked = false;
      try {
        // 还没开始、也没在做别的：同一次还问到目前听到的整段（不是新说的那一截）是不是只要做表里的一件
        const windows = entry ? null : await halfDirect(g);
        asked = Boolean(windows);
        const got = await talkGate(piece, { doing: entry ? entry.asks.join("；") : "", asking: asking ? String(questionView(asking).question) : "", before: g.held ?? [], ...(g.talk ? { talk: true } : {}), ...(windows ? { windows, heard: text } : {}) }, life.signal);
        verdict = got && typeof got === "object" ? got.verdict : got;
        hit = got && typeof got === "object" ? got.direct ?? null : null;
      } catch {
        // 连续听时没问到：不知道是不是对助手说的，先攒着，等整句
        verdict = entry || g.talk ? "hold" : "go";
      }
      if (g.final || life.signal.aborted) return;
      // 判断回来晚了、已经判过更新的话（不等停顿那边用更长的一段开始了）：不往回改，下次停顿只判断那之后新说的
      if (!extendsQueued(text, g.judgedText)) g.judgedText = text;
      // 判成只做表里的一件、还没开始：先不开始，等整句（判断回来时已经提前开始了的照常走）
      if (verdict === "go" && hit && !entry && !g.entry && !g.starting) {
        holdForDirect(id, g, text, hit);
        return;
      }
      if (!hit) releaseHeld(g, text, asked);
      // 问的还是先不开始的那段（不等停顿那边先判成了只做表里的一件）：不开始，等整句
      // （新来的一段不用这里接着问：没停顿的每一段到时 guess 都会 readyCheck）
      if (verdict === "go" && !entry && !g.entry && heldCovers(g, text)) return;
      if (verdict === "hold") {
        (g.held ??= []).push(piece);
        return;
      }
      if (verdict === "away") return;
      if (verdict === "stop") {
        await voiceStop(id, g, other, text);
        return;
      }
      g.held = [];
      if (other) {
        chain = chain.then(() => steerOther(id, g, other, text));
        return;
      }
      talkOnNow(id, g, text);
    } finally {
      g.gating = false;
      const next = g.gateNext;
      g.gateNext = null;
      if (next && next !== text && !g.final && !life.signal.aborted) void gateTalk(id, g, next);
    }
  }

  /**
   * 撤回这一句（用户 12-18）：松开后马上按 Esc（fill：话放回输入框改了再发），或者整句最后说了「算了」「先别做」（决策模型判的）。
   * 这句开始做的那一轮停下、不回报；还没交出去的不再交。插进别的事里的、回答了提问的收不回（只记一行）；
   * 插进去的短句（等撤回判断等超时了才插的）判成撤回是叫停，停下那一件（saidStop）。不抛错。
   * only：只是这句不算（说了要加、要改的又收回）：插进去了的收回来，手上的照做。
   * end：说的是不用听了（或者没在做事时单独说停）：这句不交，输入框收起（stopped: "end"）；手上正在做的不动。
   */
  async function takeBack(id, fill, { end = false, only = false } = {}) {
    const g = guessOf(id);
    // 判成旁人的话、刚安静丢掉了，用户马上按了 Esc：他要改这句，字照样放回输入框
    if (fill && g.awayText) {
      const text = g.awayText;
      g.awayText = "";
      heldSaid = heldSaid.filter((h) => h.id !== id); // 拿回去改了：下一句不再带上它
      await status(id, "filled", { text });
      return;
    }
    if (g.takenBack) return;
    g.takenBack = { fill, ...(end ? { end } : {}), ...(only ? { only } : {}) };
    if (fill && pending?.id === id) pending.wake();
    if (only) holdAgain(id);
    // 宿主正在直接做这一句（placeDirect，还没交出去）：停下它，结局报撤回（不报「停下了」）
    if (last?.requestId === id && last.running === true && last.directStop && !g.handed) {
      last.takenBack = g.takenBack;
      last.stopped = true;
      log(`quick: ${id}: taken back while the host was doing it`);
      last.directStop.abort();
      return;
    }
    if (g.handed) await undoHanded(id, g);
    // 还没交出去：work 听完、交之前看到 takenBack 就不交
  }

  /**
   * 还没交出去时撤回了（松开后马上按了 Esc、说了「算了」；也包括等决策模型判答案的那一会儿）：按撤回收尾（话放回输入框或「不做了」），
   * 回 true，调用的不再交、不再答。没撤回回 false。
   */
  async function wasTakenBack(id, text, answering = false) {
    const back = guesses.get(id)?.takenBack;
    if (!back) return false;
    // 在答正问着的提问：说的撤回判断（不是 Esc）不吞掉回答，回答照交（交出去以后 undoHanded 只记一行）
    if (answering && !back.fill) return false;
    closeOpen(id);
    await dropEarly(guesses.get(id), "taken back");
    guesses.get(id).undone = true;
    log(`quick: ${id}: taken back before it was handed over`);
    await status(id, back.fill ? "filled" : "dropped", backSaid(back, text));
    return true;
  }

  /** 撤回了的这一句回报输入框时带什么：话放回去、「不做了」，或者不用听了（输入框收起来）。 */
  const backSaid = (back, text) => (back.fill ? { text } : back.end ? { text: last?.running === true ? "不听了" : "停下了", stopped: "end" } : { text: "不做了" });

  /**
   * work 交出去以后记下交给了哪一轮（entry；插话、回答是 null），撤回得这时已经到了就马上撤。
   * steered：插进去的那一件（没在问用户时的插话）；说的这句后来判成撤回，停下那一件（saidStop）。
   */
  async function handedTo(id, entry, text, steered = null, long = false) {
    const g = guessOf(id);
    sentOn(id);
    // since：后面又有话插进那一件没有（putIn 变多了），long：晚到的叫停是不是长句（undoHanded）
    g.handed = { entry, text, steered, long, since: steered?.putIn ?? 0 };
    if (g.takenBack) await undoHanded(id, g);
  }

  async function undoHanded(id, g) {
    if (g.undone) return;
    g.undone = true;
    const { entry, text, steered, long, since } = g.handed;
    const fill = g.takenBack.fill;
    if (g.handed.desk) {
      if (g.handed.ends && !fill) return; // 说的就是停、撤回，已经照做了：晚到的「算了」判断说的是同一件
      log(`quick: ${id}: taken back from her chat (${fill ? "Esc, into the box" : "said to drop it"})`);
      const late = g.takenBack.end ? "" : await desk.withdraw(id);
      if (late) {
        await status(id, "dropped", { text: late });
        return;
      }
      await status(id, fill ? "filled" : "dropped", backSaid(g.takenBack, text));
      return;
    }
    // 不用听了：手上那件不停，只是不再听（插进去的 saidEnd 收回来）
    if (!entry && g.takenBack.end) {
      await saidEnd(id);
      return;
    }
    if (!entry && g.takenBack.only) {
      await saidBack(id);
      return;
    }
    // 长句的叫停晚到了、后面又有话插进那一件：停了会把新的话也停掉，这句已经插进去了，交给模型看着办
    if (!entry && steered && !fill && long && (steered.putIn ?? 0) > since) {
      log(`quick: ${id}: called a stop too late, newer words went in after it; left to the model`);
      return;
    }
    // 插进正在做的那件的话判成了撤回、叫停（说的，不是 Esc）：插话收不回，那一件停下（和停止按钮一样，用户 12-21）
    if (!entry && steered && !fill && (steered.running === true || backgroundIn(steered.sessionId)) && last === steered) {
      await saidStop(id, steered);
      return;
    }
    if (!entry) {
      log(`quick: ${id}: taken back too late (it went into the running task or answered a question)`);
      return;
    }
    entry.takenBack = true;
    entry.stopped = true;
    entry.cut?.clear();
    closeOpen(id);
    if (last === entry) last = entry.prev ?? null; // 下一句判断「接着上一件」时不算这句
    if (one !== null) {
      for (const rid of new Set([id, entry.promptId ?? id])) one.disown(rid); // 已经在固定会话里了：不算，改了再发时不两句都做
      // 撤回的是「继续刚才那个」：原来那件还停着，之后还能再说继续（号接着往后数，不和撤回的这一次重）
      if (entry.from) pausedOf.set(entry.from.requestId, Object.assign(entry.from, { listed: true, endedAt: now(), resumes: entry.resumes }));
      saveOpen();
    }
    log(`quick: ${id}: taken back (${fill ? "Esc, into the box" : "said to drop it"})`);
    if (entry.running === true) {
      onWithdraw(entry.sessionId, true); // 这一轮的停下是撤回，不是嫌做得不对
      try {
        await halt(entry);
      } catch (error) {
        onWithdraw(entry.sessionId, false);
        if (!life.signal.aborted) log(`quick: stop ${entry.sessionId}: ${error?.message ?? error}`);
      }
    }
    await status(id, fill ? "filled" : "dropped", backSaid(g.takenBack, text));
  }

  /** 固定会话里交进去了、模型还没读到的不算了：dsh 停下时把它们留在待办里，下一句会一起做（lib/one-session.js refuse）。before：只管这时候以前交的。 */
  function refuseUnread(before = Infinity) {
    if (one === null) return;
    const ids = handedIn.filter((h) => h.at <= before).map((h) => h.id);
    handedIn = handedIn.filter((h) => h.at > before);
    if (ids.length) one.refuse(ids);
  }

  /** 停下这一件在跑的那一轮（session/cancel），连同还没读到的话。它自己那句还没读到就停了的：没有那一轮的结束可等，watch 就此收。 */
  async function halt(entry) {
    refuseUnread();
    await withPeer((peer) => call(peer, "session/cancel", { request: { sessionId: entry.sessionId } }, life.signal));
    if (one === null) return;
    void one.settled(PAUSE_END_MS).then(() => {
      if (!life.signal.aborted && entry.promptId && !one.read(entry.promptId)) entry.release?.({ type: "turn/end", data: { reason: { kind: "aborted", reason: { kind: "user" } } } });
    });
  }

  /** 这个会话后台在做的是不是这一件开的（固定会话里几件事共用一个会话；说不清哪一轮开的算是）。 */
  function ownBackground(entry) {
    if (one === null) return true;
    let turn;
    try { turn = backgroundTurn(entry.sessionId); } catch { turn = undefined; }
    return turn === undefined || entry.turns?.has(turn) === true;
  }

  /** 插进正在做的那件（entry）的一句交进去用的号：固定会话里跟着那件（记录、收旧内容时认得是同一件），后面带这句自己的号。 */
  const joinId = (entry, kind, id) => `${entry.root ?? entry.requestId}~${kind}~${id}`;

  /**
   * 有一件在做时说的整句判成撤回、叫停（决策模型的撤回判断，不按词表）：和停止按钮走同一条路（stopRunning：
   * session/cancel，宿主正在跑的那批、后台的连续操作跟着停），这句回报「停下了」，它的指针收起。不抛错。
   * 只停手上的事：连续听着的接着听（用户 12-22：说「停下 2048」，话筒也关了）。
   */
  async function saidStop(id, entry) {
    closeOpen(id);
    stopSaidAt = now();
    log(`quick: ${id}: said to stop the running task`);
    // 只停这一件（没在跑了就不叫 stopRunning：它会把别的还没动手的那句记成停了）
    if (last === entry && entry?.running === true) await stopRunning();
    // 等判断的这一会儿那一轮刚好结束了、后台的连续操作还在做：一起停（复审 12-21）
    try {
      if (entry?.sessionId && backgroundIn(entry.sessionId)) stopBackground(entry.sessionId);
    } catch (error) {
      log(`quick: stop background ${entry.sessionId}: ${error?.message ?? error}`);
    }
    await status(id, "dropped", { text: "停下了", stopped: "said" });
  }

  /**
   * 说的是不用再听了（退出快捷输入）：这句不交，输入框不再听；手上正在做的照做——说到一半、或者判断回来之前已经插进去的收回来（takeOut）。不抛错。
   */
  async function saidEnd(id, text = "不听了") {
    closeOpen(id);
    forgetHeld();
    log(`quick: ${id}: said to stop listening`);
    await Promise.all([status(id, "dropped", { text, stopped: "end" }), undoPut(id, notWorkNote)]);
  }

  /** 不用听了，但这句还说了要做的事：只关话筒，这句照常往下交，手上的不动。不抛错。 */
  async function endListening(id, text) {
    guessOf(id).micOff = true;
    forgetHeld();
    log(`quick: ${id}: said to stop listening, and something to do: handed on`);
    await status(id, "talk-end", { text });
  }

  /** 不听了、输入框收起来了：前面攒着的半句都不要了，下次打开不带上。 */
  function forgetHeld() {
    heldSaid = [];
    heldFrom = now();
    for (const g of guesses.values()) g.carried = null;
  }

  /** 记下这句交出去了（后面的话交出去以后，前面收回的那句带的半句不再放回去）。 */
  const sentOn = (id) => { sentSeq = Math.max(sentSeq, seqOf.get(id) ?? 0); };

  /** 只是这句不算：它带上了的、前面攒着的半句放回去，等下一句带。这会儿后面已经有话交出去了：不放回，再带上就接错了。 */
  function holdAgain(id) {
    const g = guesses.get(id);
    if (!g?.carried) return;
    if (!(sentSeq > (seqOf.get(id) ?? Infinity))) heldSaid = [...g.carried, ...heldSaid].slice(-HELD_KEEP);
    g.carried = null;
  }

  /** 说了要加、要改的又收回了：这句不算，手上的照做。不抛错。 */
  async function saidBack(id) {
    closeOpen(id);
    holdAgain(id);
    log(`quick: ${id}: took back this sentence only`);
    await Promise.all([status(id, "dropped", { text: "不做了" }), undoPut(id, tookBackNote)]);
  }

  /** 这句已经插进手上那件的（说到一半的、整句的）收回来；note(话)：读到了的补的那一句。 */
  async function undoPut(id, note) {
    const g = guesses.get(id);
    const put = g?.put ?? null;
    if (put && put.entry.asks?.at(-1) === put.text) put.entry.asks = put.entry.asks.slice(0, -1);
    const ids = [...(g?.otherIds ?? []), ...(put?.ids ?? [])];
    if (ids.length) await takeOut(id, { entry: put?.entry ?? g.otherEntry, ids, cut: put?.cut === true }, note(put?.text ?? g.otherTold));
  }

  /** 插话之前撤回判断回来了：叫停的停下 doing，不用听了、只收回这句的不动它；这句都不交。回 true 是到此为止。 */
  async function saidInstead(id, drop, doing) {
    if (drop !== true && drop !== "end" && drop !== "back") return false;
    const g = guessOf(id);
    g.takenBack ??= { fill: false, ...(drop === "end" ? { end: true } : drop === "back" ? { only: true } : {}) };
    g.undone = true; // 晚到的 takeBack 不再收尾
    if (drop === true) await saidStop(id, doing);
    else await (drop === "end" ? saidEnd : saidBack)(id);
    return true;
  }

  /**
   * 插进来的这句对正在做的那件（entry）来说是什么（addOnGate，决策模型）：「add」补充、「fix」改口、「other」无关的另一件事、
   * null 没问到（没给、出错、读不出）。从不 reject。
   */
  function addOnOf(entry, text, signal = life.signal) {
    if (typeof addOnGate !== "function") return Promise.resolve(null);
    const asked = Promise.resolve()
      .then(() => addOnGate((entry.asks ?? []).join("；"), text, signal, String(entry.latest ?? "")))
      .then((v) => (v === true ? "add" : v === "ask" ? "ask" : v === false ? "fix" : v === "other" ? "other" : null));
    // 最多等 ADD_ON_WAIT_MS：没回照旧插话（不让插话等着决策模型）
    return within(asked, ADD_ON_WAIT_MS).then((v) => v ?? null);
  }

  /** 正在做的那件给新的一件让了路（setAside）就不算它的上一件：新的一件的 prev 接着往前找。 */
  function before(entry) {
    let e = entry;
    while (e?.replaced) e = e.prev ?? null;
    return e ?? null;
  }

  /**
   * 新说的是另一件事：停下正在做的那件（entry），给新的一件让路。和停止按钮一样叫 dsh 停下这一轮（session/cancel），
   * 后台的连续操作一起停；那一件不再回报「停下了」（输入框接着显示新的这件），指针也不说（onWithdraw：不是嫌做得不对）。不抛错。
   */
  async function setAside(id, entry, { paused = false } = {}) {
    entry.replaced = true;
    entry.stopped = true;
    // 不再算在做（停止按钮、下一句的插话都不再对着它）；它这一轮的结束不回报（watch 看 replaced）
    entry.running = false;
    entry.endedAt = now();
    entry.cut?.clear();
    side.delete(entry);
    if (paused) {
      // 暂停（定稿 §5）：新的一件结束时输入框上列出它、带「继续」（status 里 resumeAfter），点了接着在它的会话里做（resumePaused）。
      // 它自己也是给它让路暂停了别的那件（连着暂停）：那几件跟着挪到新的一件上，一起等新的这件结束
      entry.paused = true;
      entry.listed = false;
      pausedOf.delete(entry.requestId);
      pausedOf.set(entry.requestId, entry);
      while (pausedOf.size > PAUSED_KEPT) forgetPaused(pausedOf.values().next().value);
      const carried = resumeAfter.get(entry.requestId) ?? [];
      resumeAfter.delete(entry.requestId);
      resumeAfter.set(id, [...(resumeAfter.get(id) ?? []), ...carried, entry]);
      while (resumeAfter.size > PAUSED_KEPT) resumeAfter.delete(resumeAfter.keys().next().value);
      // 已经先出了「做完了」卡片（宿主核对过、模型才写了几个字）：卡片改成「还没做完」，不和列表两样说法（复审 6c3ab104e 3）
      if (entry.early) {
        entry.shownLine = entry.early.line;
        entry.early = null;
        void status(entry.requestId, "paused", { text: clip((entry.asks ?? []).join("；"), 60), session: entry.sessionId });
      }
      saveOpen();
    }
    route(entry.sessionId, `quick: route ${id}: something else, ${entry.requestId} ${paused ? "paused" : "stopped"} first`);
    onWithdraw(entry.sessionId, true);
    try {
      await halt(entry);
    } catch (error) {
      onWithdraw(entry.sessionId, false);
      if (!life.signal.aborted) log(`quick: stop ${entry.sessionId}: ${error?.message ?? error}`);
    }
    try {
      if (backgroundIn(entry.sessionId) && ownBackground(entry)) stopBackground(entry.sessionId);
    } catch (error) {
      log(`quick: stop background ${entry.sessionId}: ${error?.message ?? error}`);
    }
    // 同一个会话：等它那一轮真的结束，新的一件宿主才能在里面直接做（没结束时 /do 不动手，交给大模型排在后面）
    if (one !== null && entry.over) await within(entry.over, PAUSE_END_MS);
  }

  /** 没做完的（在做的大模型那一轮、暂停着的）记进固定会话的文件：上下文里它们的原话和结果不收，重启后还能「继续」。只记号，不记话。 */
  function saveOpen() {
    if (one === null || life.signal.aborted) return;
    const list = [...pausedOf.values()];
    if (last?.running === true && last.promptId && !last.takenBack && !last.dropped && !list.includes(last)) list.push(last);
    // until：等用户说「继续」的，过了 RESUME_SAID_MS 就接不回来了，不用再留着
    one.setOpen(list.filter((e) => e.promptId).map((e) => ({ id: e.root ?? e.requestId, prompt: e.promptId, ...(e.resumes ? { resumes: e.resumes } : {}), ...(e.listed ? { until: e.endedAt + RESUME_SAID_MS } : {}) })));
  }

  /**
   * 这一件和新的一件一起做（定稿 §5）：它不再是「最新的这件」（新的一件建起来就换成新的），但照样做完、照样回报；
   * 停止按钮一起停它（stopRunning）。
   */
  function alongside(entry) {
    entry.parallel = true;
    side.add(entry);
  }

  /**
   * 做完了的上一件（doneFor）和新的一件一起走（定稿 §4，只在新的一件能一起做时，alongOk）：不停下它，收尾话照常写完。
   * 结果卡片先用宿主核对过的那句出来（和先出结果一样，earlyCard；输入框接着显示新的这件，它的收尾话到了只在卡片还在时原地换）。
   * 放行以后它又调了工具（其实没做完）：watch 清掉 freed，停止按钮照样停得到它。
   */
  function letGo(id, entry) {
    entry.freed = true;
    alongside(entry);
    const line = entry.wrap?.line;
    if (line) {
      if (!entry.early) {
        entry.early = { line, at: now(), more: false };
        void status(entry.requestId, "done", { reply: line, early: true, session: entry.sessionId });
      } else if (entry.early.line !== line) {
        entry.early.line = line;
        void status(entry.requestId, "done", { reply: line, again: true, session: entry.sessionId });
      }
    }
    log(`quick: ${id}: the last task is done (its closing words go on); the new words go as a new one`);
    route(entry.sessionId, `quick: route ${id}: ${entry.requestId} done, its closing words go on`);
  }

  /** 两个应用是不是同一个：名字或 bundle id 有一个对得上（大小写、空白不算）。 */
  function sameApp(a, b) {
    const keys = (x) => [x?.name, x?.id].filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim().toLowerCase());
    const ka = keys(a);
    return keys(b).some((k) => ka.includes(k));
  }

  /** 宿主直接做的那几个窗口（结构信号）：place 的每一组对的应用。 */
  function placeApps(place) {
    return (Array.isArray(place?.groups) ? place.groups : []).map((g) => g?.app).filter((a) => a && typeof a === "object");
  }

  /**
   * 新的一件能不能和正在做的那件（entry）一起做（定稿 §5，用户 12-21 定）：只有一种情况能——整句那次决策调用判成宿主直接做、
   * 那一项在登记表里声明了不碰前台应用（lib/direct.js `front: false`，directAnswer 带在 place 上，音量这类），而且它对的窗口
   * （有的话）不是那件正在操作的应用（appsOf）。没声明的一律算碰前台（摆窗口、翻页、缩放都算）；要交给快模型、大模型的，
   * 判断不出来、没及时回的都不能。
   */
  async function alongOk(got, entry) {
    if (!got?.place || got.place.front !== false) return false;
    const targets = placeApps(got.place);
    if (!targets.length) return true;
    let using = [];
    try { using = (await appsOf(entry.sessionId)) ?? []; } catch { return false; }
    if (!Array.isArray(using) || !using.length) return false;
    return !targets.some((t) => using.some((u) => sameApp(t, u)));
  }

  /**
   * 判成另一件、正在做的那件（entry）还在做（定稿 §5）：不直接停掉它。
   *   - 新的一件能一起做（alongOk：不碰前台的宿主直接做）：两件一起做；
   *   - 其余一律先暂停它（pauseFor），新的做完输入框上列出它、带「继续」。
   * 12-21 在插话对照集上重跑（220 句各问 2 遍）：门槛 0.9 时该停的 8 句抓 6、
   * 拿不准该不该停的 3 句抓 3、顺口一问 10 句抓 10，不能停的 199 句有 2 句判成另一件（都是问这件事的话，最高 0.988）——
   * 这 2 句现在的后果是把它暂停一下（能继续）。0.99 时不能停的 0 句，该停的只抓 4/8、顺口一问 9/10。
   */
  async function makeWay(id, entry, whole, text) {
    // 固定会话（one）：同一个会话里不能两件一起做，一律先停下它，用户说「继续刚才那个」再接着做
    if (one !== null) return pauseFor(id, entry, text);
    const got = whole ? await within(whole, DIRECT_WAIT_MS) : undefined;
    if (life.signal.aborted || entry.running !== true || entry.stopped) return;
    if (await alongOk(got, entry)) {
      alongside(entry);
      log(`quick: ${id}: something else that leaves the front app alone; both go on`);
      route(entry.sessionId, `quick: route ${id}: something else, ${entry.requestId} goes on alongside`);
      return;
    }
    await pauseFor(id, entry, text);
  }

  /**
   * 做完了的上一件（freed，doneFor）、新的一句不是接着它说的（定稿 §4 + §5）：新的一件能一起做（alongOk）就放行它，收尾话照常写完；
   * 不能一起做：模型已经在写收尾的话（wrapsUp）才替它收尾（停下这一轮、卡片用宿主核对过的那句，finishWrap）；
   * 只是宿主核对过、模型还没写字的（它可能还要接着做：cmd+f 搜完要点进去、换行后接着打字、点开会话后要发），
   * 一律暂停（复审 f7ad31bed）：列在输入框上带「继续」，不出「做完了」卡片。收不了尾的也暂停。
   */
  async function makeWayDone(id, entry, whole, text) {
    const got = whole ? await within(whole, DIRECT_WAIT_MS) : undefined;
    if (life.signal.aborted || entry.running !== true || entry.stopped) return;
    if (one === null && doneFor(entry) && (await alongOk(got, entry))) {
      letGo(id, entry);
      return;
    }
    if (wrapsUp(entry) && (await finishWrap(entry, id))) return;
    if (life.signal.aborted || entry.running !== true || entry.stopped) return;
    // 固定会话（one）：它的动作核对过了、可能还差一两步，这句又要大模型做——插进去，做完它顺着做这句，不停下来再接一遍
    if (one !== null && !got?.place) return "steer";
    await pauseFor(id, entry, text);
  }

  /** 这个会话正在跑有后果的一步（weighty 出错算不是）。 */
  function weightyIn(sessionId) {
    try { return weighty(sessionId) === true; } catch { return false; }
  }

  function nap(ms) {
    return new Promise((resolve) => {
      const timer = timers.setTimeout(resolve, ms);
      timer?.unref?.();
    });
  }

  /** 这句的待做记了停（等前一件做完有后果的那一步时按了停止）。 */
  function pendingStopped(id) {
    return pending?.id === id && pending.stopped === true;
  }

  /**
   * 先暂停正在做的那件（setAside paused），给新的一件让路。它正在打字、发送这类有后果的一步（weighty）：
   * 等这一批做完再停，不在半截停下（打字和回车之间、长拖动的半中间都不停）；只是看、找、点开的一批当场停。
   * 等的时候它自己做完了就不用停了。要等的时候新的一件先回 started（输入框上显示它）；这期间按停止两件都停
   * （stopRunning 记在 pending 上）。等满 pauseWaitMs 也不硬停：新的一件那一行换成「稍等」（notice，在做的样式），
   * 接着等这一批结束再暂停（一轮结束时 deskBusy 也会清掉，不会一直等）。
   */
  async function pauseFor(id, entry, text = "") {
    const sid = entry.sessionId;
    if (weightyIn(sid)) {
      log(`quick: ${id}: ${entry.requestId} is in the middle of typing or sending; pausing it once this batch is done`);
      if (pending?.id === id) pending.waiting = true;
      if (text) await status(id, "started", { text });
      // 程序在接着玩的（格子、消除、实时盘面）每一步之间都能停：让它在下一步之前停下（12-23：一局 2048 被当成一批，等了 42 秒）
      try { onYield(sid); } catch (error) { log(`quick: yield: ${error?.message ?? error}`); }
      const t0 = now();
      const asked = new Set();
      let told = false;
      while (weightyIn(sid) && !life.signal.aborted && entry.running === true && !entry.stopped && !pendingStopped(id)) {
        // 卡死了（这一批一直不返回）：等满 pauseMaxMs（和跨会话锁一样 120 秒）照旧停下它、暂停，列在框上带「继续」
        if (now() - t0 >= pauseMaxMs) {
          log(`quick: ${id}: ${entry.requestId} still busy after ${Math.round(pauseMaxMs / 1000)} s; pausing it anyway`);
          break;
        }
        if (!told && now() - t0 >= pauseWaitMs) {
          told = true;
          log(`quick: ${id}: ${entry.requestId} still busy after ${Math.round(pauseWaitMs / 1000)} s; waiting for that batch to end`);
          // wait：只是「稍等」，不是系统弹窗——壳不把 Esc 让给弹窗，Esc 照样是停止
          await status(id, "notice", { text: "稍等", wait: true });
        }
        // 等着的时候又说了「停」（askHalt 已经在问，它自己排在后面）：两件都停，和按停止一样，不等这一批
        for (const h of halts) {
          if (asked.has(h) || !(seqOf.get(id) <= h.upTo)) continue;
          asked.add(h);
          void h.p.then((yes) => {
            if (yes !== true || pending?.id !== id || !pending.waiting || pending.stopped || entry.running !== true || entry.stopped) return;
            log(`quick: ${id}: told to stop while it waited`);
            return stopRunning();
          }).catch((error) => log(`quick: stop while waiting: ${error?.message ?? error}`));
        }
        await nap(PAUSE_POLL_MS);
      }
    }
    if (life.signal.aborted || entry.running !== true || entry.stopped || pendingStopped(id)) return;
    log(`quick: ${id}: something else; paused ${entry.requestId}`);
    await setAside(id, entry, { paused: true });
  }

  /** 列在输入框上、还没做完的那几件里最近的一件（「不用了」对着它）。 */
  function listedPaused() {
    return [...pausedOf.values()].filter((p) => p.listed && !p.mistaken).at(-1) ?? null;
  }

  /** 不再记着这件暂停了的（点了继续、说了不用了、记不下了）；列在输入框上的从列表里拿掉（resume-gone）。 */
  function forgetPaused(paused, { tell = true } = {}) {
    if (!paused) return;
    if (pausedOf.get(paused.requestId) === paused) pausedOf.delete(paused.requestId);
    for (const [k, list] of resumeAfter) {
      const rest = list.filter((p) => p !== paused);
      if (!rest.length) resumeAfter.delete(k);
      else if (rest.length !== list.length) resumeAfter.set(k, rest);
    }
    if (tell && paused.listed) void status(paused.requestId, "resume-gone");
    paused.listed = false;
    saveOpen();
  }

  /** 重启、热更新以后：没做完的记回来，能说「继续刚才那个」（还在做的接着跟它的结局）。固定会话顺便先读进来，第一句不用等。 */
  async function restore() {
    const sessionId = await one.ready();
    if (!sessionId || life.signal.aborted) return;
    one.ended(sessionId);
    // 上次关掉时排着、模型还没读到的话不跟着别的事做：没有接着在做的那件就先拿掉（记录里还有，说「继续」时照样带上原话）
    if (!one.open().some(({ prompt }) => one.running(prompt))) one.refuse(one.queued());
    for (const { id, prompt, until, resumes } of one.open()) {
      const asks = one.asksOf(id);
      if (pausedOf.has(id) || last?.requestId === id) continue;
      if (!asks.length) continue;
      const entry = { requestId: id, promptId: prompt, resumes: resumes ?? ((idParts(prompt).part.startsWith("r") && Number(idParts(prompt).part.slice(1))) || 0), sessionId, running: false, endedAt: until ? until - RESUME_SAID_MS : now(), asks, reply: "", latest: "", ids: [], cut: new Set(), thinking: false, turn: undefined, stopped: false, prev: null, kindOk: null, kind: "" };
      if (one.running(prompt)) {
        entry.running = true;
        entry.endedAt = 0;
        last = entry;
        await status(id, "started", { text: clip(asks.join("；"), 200), session: sessionId });
        entry.deep = true;
        watch(sessionId, prompt, entry, id);
        continue;
      }
      entry.paused = true;
      entry.listed = true;
      pausedOf.set(id, entry);
      await status(id, "resumable", { text: clip(asks.join("；"), 60), session: sessionId });
    }
    saveOpen();
  }

  /**
   * 这句进哪个会话：固定会话（one），还没有、没了就建一个接上（起好名字，不跟着某一句话变）；没给 one 就新建。
   * 固定会话的模型跟着设置走（设置没变不动它，用户在会话里自己换的留着）。
   */
  async function sessionFor(peer) {
    if (one === null) return newSession(peer);
    const had = await one.ready();
    if (had) {
      void withModel(had, true); // 不等：设置没变时什么都不做
      return had;
    }
    const sessionId = await newSession(peer);
    await adoptNew(peer, sessionId);
    return sessionId;
  }
  async function adoptNew(peer, sessionId) {
    if (!sessionId) return;
    one.adopt(sessionId);
    await call(peer, "session/rename", { request: { sessionId, title: PROJECT_TITLE } }, life.signal).catch(() => {});
  }

  /**
   * 输入框上点了「继续」（暂停了的那件，rid 是它在输入框上的号）：接着在它的会话里做（排一句「接着做」进去），
   * 输入框照常显示它在做、做完回报。号不变（输入框认得的号只有字母数字这几样）；只有交给会话的那句带 `~r<n>`。
   * 已经继续过、不认得的不管。这时还有一件在做：照一句新的另一件，先暂停那件（它做完再给「继续」）。
   */
  async function resumePaused(from, said = null) {
    const paused = pausedOf.get(from);
    if (!paused || life.signal.aborted) return;
    forgetPaused(paused, { tell: false });
    const n = (paused.resumes ?? 0) + 1;
    // 用户说的（said，lib/resume-gate.js 判的）：用这句自己的号，话也交进去
    const rid = said?.id ?? from;
    // 固定会话（one）：交进去的号跟着原来那件（`原来的号~r<n>`），会话记录、「快捷输入」页、收旧内容时都认得是同一件；
    // 附的那句写明是哪件（「上面这件」会指到刚做完的那件）
    const root = paused.root ?? paused.requestId;
    const promptId = one !== null ? `${root}~r${n}` : said?.id ?? `${rid}~r${n}`;
    // 还没读到就停下了的（两句几乎同时说的）：记录里没有它，原话照新的一句交
    // 宿主直接做到一半停下的不算：记录里本来就没有它的原话，照新的一句交会从头再做一遍（消息发两次）
    const unread = one !== null && !paused.directStop && !one.begun(root) && paused.asks?.length > 0;
    const note = one !== null ? resumeOneNote(paused.asks) : said ? RESUME_SAID_NOTE : RESUME_NOTE;
    const prompt = unread ? [...paused.asks, ...(said?.text ? [said.text] : [])].join("；") : said ? `${said.text}\n${note}` : note;
    const sessionId = paused.sessionId;
    if (one !== null && last?.running !== true && backgroundIn(sessionId)) await clearBackground(sessionId);
    if (last?.running === true && last !== paused && !last.stopped) await pauseFor(rid, last, said?.text ?? clip((paused.asks ?? []).join("；"), 200));
    if (life.signal.aborted) return;
    const entry = { requestId: rid, sessionId, running: true, endedAt: 0, asks: [...(paused.asks ?? []), ...(said ? [said.text] : [])], reply: "", latest: String(paused.latest ?? ""), ids: [], cut: new Set(), thinking: false, turn: undefined, stopped: false, prev: before(last), kindOk: paused.kindOk ?? null, kind: paused.kind ?? "", resumes: n, promptId, root, from: paused };
    try {
      await withPeer((peer) => call(peer, "session/prompt", { request: { requestId: promptId, sessionId, mode: "queue", content: [{ type: "text", text: prompt }] } }, life.signal));
    } catch (error) {
      if (life.signal.aborted) return;
      log(`quick: ${rid}: could not go on with the paused task (${error?.message ?? error})`);
      await status(rid, "failed", { error: "接不上刚才那件，到 Qiao 里看", session: sessionId });
      return;
    }
    last = entry;
    saveOpen();
    log(`quick: ${rid}: the paused task goes on`);
    route(sessionId, `quick: route ${rid}: paused task goes on`);
    await status(rid, "started", { text: clip(entry.asks.join("；"), 200), session: sessionId, follow: true });
    watch(sessionId, promptId, entry, rid);
  }

  /**
   * 固定会话里接着做前面那件之前：后台还在做的连续操作先停下（两件抢同一个会话、同一套键盘鼠标，不停接不上）。
   * 是最近那件开的，它记成暂停，说「继续刚才那个」还能接回来。
   */
  async function clearBackground(sessionId) {
    const owner = last?.sessionId === sessionId && !last.stopped && ownBackground(last) ? last : null;
    log(`quick: ${sessionId}: what runs in the background stops, an earlier task goes on`);
    try { stopBackground(sessionId); } catch (error) { log(`quick: stop background ${sessionId}: ${error?.message ?? error}`); }
    for (const t0 = Date.now(); backgroundIn(sessionId) && Date.now() - t0 < PAUSE_END_MS && !life.signal.aborted;) await nap(PAUSE_POLL_MS);
    if (!owner || life.signal.aborted) return;
    Object.assign(owner, { paused: true, listed: true, endedAt: now() });
    pausedOf.set(owner.requestId, owner);
    saveOpen();
  }

  /**
   * 半句时已经动手了、整句判成不是对助手说的：开始了的那一轮停下、不算数（新开的会话收掉，上一件恢复成之前那件）；
   * 插进正在做的那件的收不回，补一句告诉大模型不算。不抛错。
   */
  async function undoHalf(id, g) {
    const entry = g.entry;
    if (entry?.listening) {
      await dropEarly(g, "not said to Qiao");
      // 固定会话（one）不收，只去掉这半句（dropEarly 里 one.disown）
      if (!entry.follow && one === null) await Promise.resolve().then(() => direct?.discard?.(entry.sessionId)).catch(() => {});
      return;
    }
    await takeOut(id, { entry: g.otherEntry, ids: g.otherIds ?? [] }, notMineNote(g.otherTold));
  }

  /**
   * 插进正在做的那件（put：`{ entry, ids, cut }`）的话不算了：还排着没读到的拿掉；读到了的收不回，补一句告诉大模型（note）。不抛错。
   * cut：为了这句打断重想的那一轮靠它接着做，拿掉就整件停了：只补一句。
   */
  async function takeOut(id, { entry: other, ids, cut = false }, note) {
    if (!other || other.running !== true || other.stopped || last !== other) return;
    if (one !== null && !cut) {
      one.refuse(ids);
      if (!ids.some((rid) => one.read(rid))) return;
    }
    try {
      await withPeer((peer) => call(peer, "session/prompt", { request: { requestId: one !== null ? joinId(other, "x", id) : `${id}~x`, sessionId: other.sessionId, mode: "steer", content: [{ type: "text", text: note }] } }, life.signal));
      log(`quick: ${id}: told the running task that what was put in is not for it`);
    } catch (error) {
      if (!life.signal.aborted) log(`quick: ${id}: undo what was put in: ${error?.message ?? error}`);
    }
  }

  /**
   * 等「是不是对助手说的」回来（asked：askAway 的）；最多 AWAY_WAIT_MS，没回是 null（照旧交）。
   * 撤回判断（dropSaid）先回来、说是叫停：最多再等 AWAY_AFTER_DROP_MS，停下不能慢。说的是不用听了的要看是谁说的，照常等。
   */
  async function awayAnswer(asked, dropSaid) {
    const got = within(asked.p, AWAY_WAIT_MS);
    if (!dropSaid) return (await got) ?? null;
    const stopped = dropSaid.then((drop) => (drop === true ? within(asked.p, AWAY_AFTER_DROP_MS) : got), () => got);
    return (await Promise.race([got, stopped])) ?? null;
  }

  /** 说这句时可以接着做的（暂停了、给它让路的那件已经结束、没过 RESUME_SAID_MS），最近的在前。 */
  function resumables() {
    // 固定会话里刚停下、还没列出来的也算（新的那件刚做完就说「继续刚才那个」）
    return [...pausedOf.values()].filter((p) => (p.listed || one !== null) && now() - p.endedAt < RESUME_SAID_MS).reverse().slice(0, RESUME_ASKED);
  }

  /** 等撤回判断的这一会儿按了停止（那一件记了 stopped，或者这句的待做记了停）。 */
  function stoppedWhile(id, doing) {
    return doing?.stopped === true || (pending?.id === id && pending.stopped === true);
  }

  /** 这一件的模型那一轮结束了、会话里只剩后台的连续操作在做：回这一件，不是回 null。 */
  function behindOf(entry) {
    return entry && entry.running !== true && entry.sessionId && backgroundIn(entry.sessionId) ? entry : null;
  }

  /**
   * 只剩后台的连续操作（玩游戏这类）还在做时说的短句（用户 12-21：这时最常说「停」）：等撤回判断，判成叫停就停下后台
   * （index.js 的 backgrounds，和用户停下会话时那条路一样；是更早哪一句开的都停），暂停着的那件不动。回 true：这句到此为止；
   * 判成照做、没回、出错回 false，照原样往下交。
   */
  async function saidStopBehind(id, doing, dropSaid) {
    const { sessionId } = doing;
    const was = stoppedWhile(id, doing); // 等之前就停了的不算（先按停止、紧接着说的这句照常往下走）
    const drop = await within(dropSaid, DROP_WAIT_MS);
    if (life.signal.aborted) return true;
    const pressed = !was && stoppedWhile(id, doing);
    if (drop === "end" && !pressed) {
      const g = guessOf(id);
      g.takenBack ??= { fill: false, end: true };
      g.undone = true;
      await dropEarly(g, "said to stop listening");
      await saidEnd(id);
      return true;
    }
    // 只是这句不算：后台的照做，这句不交
    if (drop === "back" && !pressed) {
      const g = guessOf(id);
      g.takenBack ??= { fill: false, only: true };
      g.undone = true;
      await dropEarly(g, "took back this sentence");
      await saidBack(id);
      return true;
    }
    if (drop !== true && !pressed) {
      if (drop === undefined) log(`quick: ${id}: no answer from the take-back check in time; handing it on as usual`);
      return false;
    }
    // 等判断的这一会儿按了停止也一样：用户要的就是停，后台一起停，这句不交（复审 12-21）
    try {
      if (backgroundIn(sessionId)) stopBackground(sessionId);
    } catch (error) {
      log(`quick: stop background ${sessionId}: ${error?.message ?? error}`);
    }
    if (pressed) return stoppedNote(id);
    const g = guessOf(id);
    g.takenBack ??= { fill: false };
    g.undone = true;
    closeOpen(id);
    await dropEarly(g, "said to stop");
    log(`quick: ${id}: said to stop what runs in the background of ${sessionId}`);
    await status(id, "dropped", { text: "停下了", stopped: "said" });
    return true;
  }

  /** 按了停止、说了「停」，这句不再交：收起指针，回报「停下了」（说的由说「停」的那句报）。回 true 是到此为止。 */
  async function stoppedNote(id) {
    // 手上那件是说到一半听成「停」停的：等整句；不是叫停，这句照常（按了 Esc 的后面收尾）。按停止停的不等
    const half = last?.halfStop === true;
    const said = half ? await saidHalt(id) : undefined;
    if (half && !said && !pendingStopped(id)) return false;
    closeOpen(id);
    log(`quick: ${id}: stopped while the take-back check was awaited; not handed over`);
    await (said ? status(id, "dropped") : status(id, "failed", { error: "停下了" }));
    return true;
  }

  /** 这句还没交出去时又说的「停」：等它判完。true 真的叫停，false 不是（手上那件听错停下的，等它停完），undefined 没说过、这句按了停止或 Esc（马上回，不等）。 */
  async function saidHalt(id) {
    let said;
    const ticket = pending;
    const off = () => ticket?.stopped === true || guesses.get(id)?.takenBack?.fill === true;
    for (const h of halts) { // 等的时候又说的也算
      if (off() || said) break;
      if (!(seqOf.get(id) <= h.upTo)) continue;
      const was = ticket.waiting;
      ticket.waiting = true; // 这会儿按停止：手上那件和这句一起停（stopRunning）
      said = await Promise.race([h.p, ticket.woken]);
      ticket.waiting = was;
    }
    if (off()) return undefined;
    if (said === false && last?.stopped && last.over) await within(last.over, PAUSE_END_MS);
    return said;
  }

  /** 又来了一整句（take，不等排队），前一句还没交出去：马上问是不是叫停（只问短句）；说到一半已经听成「停」的，字多了才再问（saidMore 用同一次）；录音还没有字，前一句先照常，真是叫停 work 再停它。 */
  function askHalt(id, req, g) {
    halts.splice(0, halts.length - 16);
    const text = String(req.text ?? "").trim();
    if (g.voiceStopped) {
      if (text && looseWords(text).length > looseWords(g.stopHeard).length) g.wholeAsked = withTurn(id, () => askMore(g, text));
      g.halt?.(text ? g.wholeAsked?.then((drop) => drop === true) ?? true : false);
    } else if (pending?.said && pending.id !== id && last?.requestId !== pending.id && text && (req.said === true || req.talk === true) && typeof dropGate === "function" && [...text.replace(MARKS, "")].length <= STOP_SAID_MAX) {
      const doing = [...((last?.running && last.asks) || []), pending.said].join("；");
      req.haltOf = pending.id;
      req.dropAsked = withTurn(id, () => Promise.resolve().then(() => dropGate(text, life.signal, doing))); // 没截断的：晚到了 work 照样停
      req.hostStop = within(req.dropAsked, DROP_WAIT_MS);
      halts.push({ upTo: req.wholeSeq - 1, p: req.hostStop.then((drop) => drop === true) });
    }
  }
  const askMore = (g, text) => within(Promise.resolve().then(() => dropGate?.(text, life.signal, (g.stopOf?.asks ?? []).join("；"))), DROP_WAIT_MS);

  /**
   * 说到一半判成「停」停下了，整句到了比那时听到的多（只听到「别」，说完是「别的群也发一份」；12-22 用户整句给人发消息的话就这样丢了）：
   * 按整句再问一次撤回。还是叫停回 false（照旧不交）；整句说的是不用听了、只收回这一句的（记在 g.whole）也不交，手上那件已经停下了，
   * 留着等用户说继续（keepMistaken）；都不是就当没判过停，这句照常交，被停错的那件告诉模型接着做。
   */
  async function saidMore(id, g, text) {
    if (!text || typeof dropGate !== "function" || looseWords(text).length <= looseWords(g.stopHeard).length) return false;
    const was = g.stopOf;
    const drop = await (g.wholeAsked ?? askMore(g, text));
    g.whole = drop;
    if (saysStop(drop) || drop === "back" || life.signal.aborted) return false;
    log(`quick: ${id}: the whole sentence is not a stop after all (${[...text].length} chars), handing it on`);
    if (was) one?.misheard?.(was.promptId ?? was.requestId);
    guesses.delete(id);
    return true;
  }

  /**
   * 说到一半听成「停」停下了的那件（was），整句没说要停：不自己接着做（用户定的：说了继续才接），留着，说「继续刚才那个」接得上；
   * 已经做完了的不留。不列在输入框上。不抛错。
   */
  async function keepMistaken(was) {
    if (!was?.sessionId || was.early || was.finished || life.signal.aborted) return;
    Object.assign(was, { paused: true, listed: true, mistaken: true, endedAt: was.endedAt || now() });
    pausedOf.set(was.requestId, was);
    while (pausedOf.size > PAUSED_KEPT) forgetPaused(pausedOf.values().next().value);
    saveOpen();
    if (await endedAlready(was)) forgetPaused(was, { tell: false });
  }

  /** 说「停」（决策模型判的）：停下正在做的（说到一半开始的这一轮，或者上一件），这段录音不再交；输入框收起录音。前面没交出去的等整句再定（askHalt；JUST_OVER_MS 还没来就算停）。 */
  async function voiceStop(id, g, other, heard) {
    g.final = true;
    g.voiceStopped = true;
    stopSaidAt = now();
    g.stopHeard = heard; // 判成停的是这几个字：整句比它多，再判一次（saidMore）
    g.stopOf = g.entry?.listening ? null : other ?? null;
    if (pending && pending.id !== id) halts.push({ upTo: g.haltTo = wholeSeq, p: within(new Promise((resolve) => { g.halt = resolve; }), JUST_OVER_MS).then((yes) => yes !== false) });
    dropPre(g, "said stop");
    closeOpen(id);
    log(`quick: ${id}: the user said stop while talking`);
    if (g.entry?.listening) await dropEarly(g, "said stop");
    else if (other) await stopRunning("", true);
    // 后台的连续操作也一起停（只剩它在做，或者是更早一句开的）：回报「停下了」就不能还在动键盘鼠标
    try {
      if (last?.sessionId && backgroundIn(last.sessionId)) stopBackground(last.sessionId);
    } catch (error) {
      log(`quick: stop background ${last.sessionId}: ${error?.message ?? error}`);
    }
    // half：话还没说完，整句到了再判一次（saidMore）；连续听着的接着听
    await status(id, "dropped", { text: "停下了", stopped: "half" });
  }

  /**
   * 上一件还在做、用户又长按说话（一直听）：停顿下来的有用的话马上插进那一件（不等说完），模型下一步就看到；
   * 整句到了（work）和插过的一样就不再插。
   */
  async function steerOther(id, g, entry, text) {
    if (g.final || entry.running !== true || last !== entry || life.signal.aborted || sameWords(text, g.otherTold ?? "")) return;
    // 宿主正在直接做（没有大模型那一轮，插不进去）：等整句到了再停下它、一起交给大模型（loop）
    if (entry.directStop) return;
    // 那一件做完了、只剩收尾的话：不插，整句到了照整句走（定稿 §4）
    if (doneFor(entry)) return;
    // 说的是和那一件无关的另一件事（决策模型）：不插进去，整句到了先停下那一件、另起（work）。补充、改口、拿不准照插
    // 同一句话只问一次，字多出 ADD_ON_GROW_CHARS 个以上（或者前面的字变了）才再问
    if (typeof addOnGate === "function") {
      const was = g.aboutSaid;
      const fresh = !was || was.doing !== entry || !looseWords(text).startsWith(looseWords(was.text)) || looseWords(text).length - looseWords(was.text).length >= ADD_ON_GROW_CHARS;
      const about = fresh ? await addOnOf(entry, text) : was.about;
      if (fresh) g.aboutSaid = { text, doing: entry, about };
      if (g.final || entry.running !== true || last !== entry || life.signal.aborted) return;
      if (about === "other") return;
    }
    steeredIn(entry);
    const nth = (g.otherSteers = (g.otherSteers ?? 0) + 1);
    const requestId = one !== null ? joinId(entry, `o${nth}`, id) : `${id}~o${nth}`;
    (g.otherIds ??= []).push(requestId);
    try {
      await withPeer((peer) => call(peer, "session/prompt", { request: { requestId, sessionId: entry.sessionId, mode: "steer", content: [{ type: "text", text: hinted(progressMessage(text, []), text) }] } }, life.signal));
      g.otherTold = text;
      g.otherEntry = entry;
      log(`quick: ${id}: steered the running task while still talking (${text.length} chars)`);
    } catch (error) {
      if (!life.signal.aborted) log(`quick: ${id}: steer while talking: ${error?.message ?? error}`);
    }
  }

  /**
   * 列屏幕上的窗口（这句话收到第一段半句时就开始列，停顿判断、不等停顿判断要用时多半已经列好）：列出来了（空的也算）就留着；
   * 出错、超时、关着（null）不留，下次再列，一句话最多再列一次。
   */
  function listHalf(g) {
    if (!direct || typeof direct.windows !== "function") return null;
    if (g.windowsP) return g.windowsP;
    if ((g.windowsTries ?? 0) >= 2) return Promise.resolve(null);
    g.windowsTries = (g.windowsTries ?? 0) + 1;
    const p = Promise.resolve().then(() => direct.windows()).then((w) => (Array.isArray(w) ? w : null), () => null).then((w) => {
      if (!w && g.windowsP === p) g.windowsP = null;
      return w;
    });
    g.windowsP = p;
    return p;
  }

  /**
   * 说到一半时要不要一起问「是不是只要做表里的一件」：要就回屏幕上的窗口（问题里要用）；没给 direct、上一件还在做（插话不走直通）、
   * 已经开始了、列不出、表里没有能用的项回 null（不问）。最多等 HALF_WINDOWS_MS：还没列好这次就不带（接着在后台列，下次用）。
   */
  async function halfDirect(g) {
    if (!direct || typeof direct.windows !== "function" || otherRunning(g) || g.entry) return null;
    const listing = listHalf(g);
    if (!listing) return null;
    let timer = null;
    const late = new Promise((resolve) => {
      timer = timers.setTimeout(() => resolve(null), HALF_WINDOWS_MS);
      timer?.unref?.();
    });
    try {
      const w = await Promise.race([listing, late]);
      return directUsable(w) ? w : null;
    } finally {
      timers.clearTimeout(timer);
    }
  }

  /**
   * 半句就判成了只要做表里的一件（key 是那一项；复审 t15-1：边说边做提前开始的，直通根本没问）：这次不提前交给大模型，
   * 等整句到了走直通判断（work）。记下这段字（heldText）：之后的判断问的还是这段（或它的前半段）就不提前开始（晚回来的旧判断
   * 不能把它放开）；接着说了别的、更新的话判成不是，才放开、照常提前开始。已经记着更长的那段（晚回来的是前半段）就不换短的。
   */
  function holdForDirect(id, g, text, key) {
    g.held = [];
    if (!heldCovers(g, text)) g.heldText = text;
    if (timing) timeOf(id).held = true;
    log(`quick: ${id}: host does it, half: ${key}, waiting for the whole sentence (${text.length} chars)`);
  }

  /** 问的这段字是不是先不开始的那段（或它的前半段；标点、空白不算，同 MARKS）：是就不能凭这次判断提前开始。 */
  function heldCovers(g, text) {
    const held = String(g.heldText ?? "").replace(MARKS, "");
    return held !== "" && held.startsWith(String(text ?? "").replace(MARKS, ""));
  }

  /**
   * 已经交过（排着）、判过的那段（queued）比 text 更新：text 是它的前半段，标点、空白不算。晚回来的旧话不再盖住它
   * （talkOnNow 不再交、gateTalk 不往回改 judgedText）。
   */
  function extendsQueued(text, queued) {
    const now = String(text ?? "").replace(MARKS, "");
    const then = String(queued ?? "").replace(MARKS, "");
    return now !== "" && then.length > now.length && then.startsWith(now);
  }

  /** 两段话除了标点、空白一样（识别在句中补了个逗号）：不用再交一次。 */
  function sameLoosely(a, b) {
    return String(a ?? "").replace(MARKS, "") === String(b ?? "").replace(MARKS, "");
  }

  /** 判断回来（问过直通题、这段不是只做表里的一件）：问的是比先不开始的那段更新的话，就放开。 */
  function releaseHeld(g, text, asked) {
    if (asked && g.heldText && !heldCovers(g, text)) g.heldText = null;
  }

  /** 现在能不能问「能开始了吗」：给了 readyGate、开关都开着、这句还没开始、没说完、不是插进上一件的话。 */
  function readyFree(g) {
    return typeof readyGate === "function" && Boolean(listen) && earlyOn() && readyOn() && !g.entry && !g.starting && !g.final && !g.ended && !g.voiceStopped && !life.signal.aborted && !otherRunning(g);
  }

  /** 新的一段字来了（没停顿）：问着的、刚问过不到 READY_GAP_MS 的，到时候问最新的一段。 */
  function readyCheck(id, g) {
    if (!readyFree(g) || g.readying || g.readyTimer) return;
    const wait = READY_GAP_MS - (now() - g.readyAt);
    if (wait > 0) {
      g.readyTimer = timers.setTimeout(() => {
        g.readyTimer = null;
        void readyAsk(id, g);
      }, wait);
      g.readyTimer?.unref?.();
      return;
    }
    void readyAsk(id, g);
  }

  /**
   * 问一次最新听到的半句：能开始、而且答案回来时最新听到的前面还是这半句（识别没改掉它，标点不算），就用最新听到的开始这一轮
   * （和停顿时一样，talkOnNow）；继续听、拿不准、没回、出错都不动，等下一段、停顿或者说完。问的时候又来了新的一段，接着问它。
   */
  async function readyAsk(id, g) {
    const text = g.prev;
    if (!readyFree(g) || !text || text === g.readyText || text.replace(/[\s。．.!！?？，,、；;：:…]/gu, "").length < EARLY_MIN_CHARS) return;
    g.readying = true;
    g.readyAt = now();
    g.readyText = text;
    let go = null;
    let hit = null;
    let asked = false;
    try {
      const windows = await halfDirect(g);
      asked = Boolean(windows);
      const got = await readyGate(text, { opened: g.picks.slice(), ...(g.talk ? { talk: true } : {}), ...(windows ? { windows } : {}) }, life.signal);
      go = got && typeof got === "object" ? got.go : got;
      hit = got && typeof got === "object" ? got.direct ?? null : null;
    } catch {
      go = null;
    } finally {
      g.readying = false;
    }
    if (go === true && hit && readyFree(g)) {
      holdForDirect(id, g, text, hit);
      return;
    }
    if (!hit) releaseHeld(g, text, asked);
    // 问的还是先不开始的那段（停顿判断先判成了只做表里的一件，这次判断晚回来）：不开始
    if (go === true && heldCovers(g, text)) {
      // 问着的时候来的新一段，guess 那时因为 readying 没问上；本来靠下面最后那行接着问，这里提前 return 了，补上
      readyCheck(id, g);
      return;
    }
    if (go === true && readyFree(g) && goesOnLoosely(g.prev, text)) {
      log(`quick: ${id}: the first step is clear, starting without waiting for a pause`);
      g.judgedText = g.prev; // 之后停顿时只判断这之后新说的
      g.startHow = "ready";
      talkOnNow(id, g, g.prev);
      return;
    }
    if (g.prev !== text) readyCheck(id, g);
  }

  /** talkOn 判断过以后：边说边做（开始这一轮，或者插话告诉它目前听到的整句）。 */
  function talkOnNow(id, g, text) {
    if (!listen || life.signal.aborted || !earlyOn()) return;
    const entry = g.entry;
    if (!entry) {
      if (g.starting || text.replace(/[\s。．.!！?？，,、；;：:…]/gu, "").length < EARLY_MIN_CHARS) return;
      if (otherRunning(g)) return; // 上一件还在做：这句是插话，照旧说完再插
      g.starting = true;
      chain = chain.then(() => startEarly(id, g, text));
      return;
    }
    if (!entry.listening || entry.running !== true || sameLoosely(text, entry.queued) || extendsQueued(text, entry.queued)) return;
    entry.queued = text;
    chain = chain.then(() => steerHeard(id, g, entry, text));
  }

  /** 说到一半开始这一轮：建会话（或接着上一件）、交半句，会话「在听」。开不了就算了，整句到了照旧交。 */
  async function startEarly(id, g, text) {
    if (g.final || life.signal.aborted || last?.running === true) return;
    let listened = "";
    try {
      let follow = false;
      if (one === null && last !== null && last.endedAt > 0) {
        const judged = await judge({ asks: last.asks, reply: last.reply, text, endedAt: last.endedAt, now: now(), signal: life.signal });
        follow = judged.follow;
      }
      if (g.final || life.signal.aborted) return; // 判断的时候整句到了：照旧按整句交
      // 同一段字正问着决策模型要开哪个应用：等一下它（约 0.2 秒，最多 0.5 秒），好告诉模型应用开了
      for (let waited = 0; g.asking > 0 && g.picks.length === 0 && waited < 500; waited += 50) await new Promise((r) => timers.setTimeout(r, 50));
      if (g.final || life.signal.aborted) return;
      g.told = g.picks.length;
      const message = hinted(earlyMessage(text, g.picks.slice()), text);
      await withPeer(async (peer) => {
        const opened = await openTurn(peer, id, [{ type: "text", text: message }], follow, (sessionId) => {
          // 先「在听」再发：模型第一步就受管
          if (listened) listen.end(listened, null);
          listened = sessionId;
          // 输入法的语音写进输入框的：输入框要留着键盘，这一轮调前台、按键的先等（lib/listen.js holdingCalls）
          listen.start(sessionId, { keyboard: g.written });
          listen.sent(sessionId, message, text);
        });
        const entry = {
          requestId: id, sessionId: opened.sessionId, running: true, endedAt: 0, asks: [...(opened.follow ? last.asks : []), text], reply: "",
          // listening：还在听；heard：告诉了模型的最新整句；queued：排着要告诉的；prev：这一轮之前的 last（说一半不说了还原）
          listening: true, heard: text, queued: text, follow: opened.follow, prev: before(last), earlyEnd: null, dropped: false, steers: 0, promptId: id,
        };
        last = entry;
        saveOpen();
        g.entry = entry;
        // 说的应用名对不对，先问一次：整句到了多半不用再等
        entry.aim = askTarget(text, { before: saidBefore(entry.prev) });
        log(`quick: ${id}: started while still talking (${text.length} chars, ${opened.follow ? "same session" : "new session"})`);
        mark(id, "start");
        if (timing) timeOf(id).how = g.startHow === "ready" ? "ready" : "pause";
        stages?.routed(id, "L3", opened.sessionId);
        watch(opened.sessionId, id, entry);
      });
    } catch (error) {
      if (listened && g.entry === null) listen.end(listened, null);
      if (!life.signal.aborted) log(`quick: ${id}: start while talking: ${error?.message ?? error}`);
    }
  }

  /** 用户停顿、字变了：插话告诉模型目前听到的整句（不打断它正在想的这一步，下一步看到）。 */
  async function steerHeard(id, g, entry, text) {
    if (g.final || !entry.listening || entry.running !== true || life.signal.aborted) return;
    const fresh = g.picks.slice(g.told); // 开始以后才开的应用
    const message = hinted(progressMessage(text, fresh), text);
    g.told = g.picks.length;
    listen.sent(entry.sessionId, message, text);
    try {
      await withPeer((peer) => call(peer, "session/prompt", { request: { requestId: `${id}~${++entry.steers}`, sessionId: entry.sessionId, mode: "steer", content: [{ type: "text", text: message }] } }, life.signal));
      entry.heard = text;
    } catch (error) {
      if (!life.signal.aborted) log(`quick: ${id}: steer while talking: ${error?.message ?? error}`);
    }
  }

  /** 说一半不说了（Esc、没听清、出错）：停下说到一半开始的这一轮，挂着的操作都不做。不抛错。 */
  async function dropEarly(g, why) {
    const entry = g?.entry;
    if (!entry?.listening) return;
    entry.listening = false;
    entry.dropped = true;
    listen.end(entry.sessionId, null);
    if (last === entry) last = entry.prev; // 下一句判断「接着上一件」时不算这半句
    if (one !== null) {
      one.disown(entry.promptId); // 这半句还在固定会话里：标明不算
      saveOpen();
    }
    log(`quick: ${entry.requestId}: dropped the turn started while talking (${why})`);
    if (entry.running !== true) return;
    entry.running = false;
    onWithdraw(entry.sessionId, true); // 说一半不说了：这一轮的停下不是嫌做得不对
    try {
      await halt(entry);
    } catch (error) {
      onWithdraw(entry.sessionId, false);
      if (!life.signal.aborted) log(`quick: stop ${entry.sessionId}: ${error?.message ?? error}`);
    }
  }

  /**
   * 整句到了，这一轮说到一半就开始了：插一句「说完了」（这一轮还在做），或者这一轮已经停了、整句又变了就接着发一条。
   * 然后放开挂着的操作（index.js 按模型写那一步时看到的是不是整句，照做或退回）。
   */
  async function finishEarly(id, entry, text, note = "") {
    entry.listening = false;
    entry.asks = [...entry.asks.slice(0, -1), text];
    judgeKind(entry, text); // 整句到了才问是不是只做一件事（先出结果用）
    const heard = entry.heard;
    const same = sameWords(text, heard);
    const ended = entry.earlyEnd;
    try {
      if (entry.stopped) {
        // 用户按了停止停下的这一轮：不再插「说完了」、不再接着发
      } else if (!ended) {
        await withPeer((peer) => call(peer, "session/prompt", { request: { requestId: `${id}~f`, sessionId: entry.sessionId, mode: "steer", content: [{ type: "text", text: aimed(micOff(id, hinted(finalMessage(text, same, heard, { app: Boolean(note) }), text)), note) }] } }, life.signal));
      } else if (!same) {
        // 这一轮已经停了（出错、等太久）：整句接着发在同一个会话里，跟着它。用户按了停止停下的不再接着发
        entry.earlyEnd = null;
        entry.running = true;
        entry.endedAt = 0;
        await withPeer((peer) => call(peer, "session/prompt", { request: { requestId: `${id}~f`, sessionId: entry.sessionId, mode: "queue", content: [{ type: "text", text: aimed(micOff(id, hinted(text, text)), note) }] } }, life.signal));
        last = entry;
        entry.promptId = `${id}~f`;
        saveOpen();
        watch(entry.sessionId, `${id}~f`, entry, id);
      }
    } finally {
      // 后台开的先调到前面，再放开挂着的（按键才落到前面的应用上）；open 卡住最多等 KEYBOARD_GRACE_MS（open 自己要 8 秒才超时）
      const fronting = guesses.get(id)?.fronting;
      if (fronting && !entry.stopped) {
        let cap = null;
        await Promise.race([Promise.resolve(fronting).catch(() => {}), new Promise((r) => { cap = timers.setTimeout(r, KEYBOARD_GRACE_MS); })]);
        timers.clearTimeout(cap);
      }
      // 等的这一会儿（或之前）按了停止：这句不算数（keyboardFree 回 false，挂着的不做，后台开的不调到前面）
      listen.end(entry.sessionId, entry.stopped ? null : text);
    }
    if (entry.stopped) {
      closeOpen(id);
      log(`quick: ${id}: finished talking, but the turn was stopped`);
      await status(id, "failed", { error: "停下了" });
      return;
    }
    log(`quick: ${id}: finished talking (${same ? "same as heard" : "more than heard"})`);
    await status(id, "started", { text, session: entry.sessionId, ...(entry.follow ? { follow: true } : {}) });
    // 已经停了、整句也没变：直接回报那一轮的结局
    if (ended && same) {
      closeOpen(id);
      await report(id, entry.sessionId, ended, entry);
    }
  }

  /** 这一轮的结局回报给输入框。 */
  async function report(boxId, sessionId, result, entry = null) {
    if (result?.ended) {
      const end = endStatus(result.ended, result.reply, one === null ? result.title : ""); // 固定会话的名字不是这件事的
      await status(boxId, "", { ...end, ...(end.phase === "done" && end.reply && answerOf(entry, boxId) ? { answer: true } : {}), session: sessionId });
    }
    else await status(boxId, "failed", { error: "跟丢了这件事的进度，到 Qiao 里看", session: sessionId });
  }

  /**
   * 这件事要的是回答（用户问的问题：天气、明天什么日子）：输入框把模型最后的话当答案显示，不说「做完了」（用户 12-21）。
   * 按结构判：整句那次决策判成「要读回」的是；判成做一件事的不是（收尾话只是「好了」）；好几件事、没判出来的，
   * 看这一轮动没动电脑（ACTING_TOOLS）：没动就是回答。
   */
  function answerOf(entry, boxId) {
    const kind = entry?.kind ?? "";
    if (kind === KIND_READ) return true;
    if (kind === KIND_ONE) return false;
    return !actedIds.has(String(boxId));
  }

  /**
   * 动过电脑的请求（这一轮调过 desktop，或者宿主直接做的）：done 带上 acted。输入框连续听时只把没动电脑的回答
   * （纯问答）显示出来，动过电脑的收尾话不显示（用户 12-21）。只记最近 ACTED_KEPT 个。
   */
  const actedIds = new Set();
  function noteActed(id) {
    if (!id) return;
    actedIds.add(String(id));
    while (actedIds.size > ACTED_KEPT) actedIds.delete(actedIds.values().next().value);
  }

  async function status(id, phase, extra = {}) {
    if (timing && END_PHASES.has(extra.phase ?? phase)) timeEnd(id);
    if (END_PHASES.has(extra.phase ?? phase)) {
      if (extra.early) stages?.mark(id, "shown"); // 先出了结果（卡片），模型那一轮还没结束
      stages?.end(id, extra.phase ?? phase, undefined, extra.error, extra.session);
    }
    const acted = (extra.phase ?? phase) === "done" && actedIds.has(String(id));
    try {
      await fetchImpl(`${api}/status`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ id, phase, ...extra, ...(acted ? { acted: true } : {}) }), signal: life.signal });
    } catch {
      // 输入框收不到就算了
    }
    // 给它让路暂停了几件（定稿 §5）：这件有了结局（不是先出的卡片），输入框上列出那几件，各带「继续」，
    // 一直列着，点了继续、说了「不用了」才拿掉（forgetPaused）
    const end = extra.phase ?? phase;
    const paused = resumeAfter.get(String(id));
    if (paused && ["done", "failed", "dropped", "filled"].includes(end) && !extra.early) {
      resumeAfter.delete(String(id));

      for (const p of paused) {
        if (pausedOf.get(p.requestId) !== p || life.signal.aborted) continue;
        if (await endedAlready(p)) {
          log(`quick: ${id}: the paused ${p.requestId} was already done, not listed`);
          forgetPaused(p);
          // 卡片刚改成「还没做完」的：改回做完了
          if (p.shownLine) void status(p.requestId, "done", { reply: p.shownLine, again: true, session: p.sessionId });
          continue;
        }
        if (pausedOf.get(p.requestId) !== p || life.signal.aborted) continue;
        p.listed = true;
        saveOpen();
        await status(p.requestId, "resumable", { text: clip((p.asks ?? []).join("；"), 60), session: p.sessionId });
      }

    }
  }

  /** 暂停了的那件其实已经做完了（pausedDone，决策模型）：动手的每一批都全做成了才问；没问到、出错、超时算没做完。 */
  async function endedAlready(p) {
    if (typeof pausedDone !== "function" || p.didUnsure || !p.did?.length) return false;
    const asked = Promise.resolve().then(() => pausedDone(p.asks ?? [], p.did, life.signal)).catch(() => false);
    return (await within(asked, ADD_ON_WAIT_MS)) === true;
  }

  /** 内置项目的 id：undefined 还没查；null 不用项目（没配、用户删了、登记不了）。 */
  let project;
  async function projectId(peer) {
    if (project !== undefined) return project;
    if (!projectFile || !readText || !writeText) return (project = null);
    let saved = null;
    try {
      saved = JSON.parse(await readText(projectFile));
    } catch {
      saved = null; // 还没登记过
    }
    if (saved?.off === true) return (project = null);
    if (typeof saved?.workspaceId === "string" && saved.workspaceId) return (project = saved.workspaceId);
    try {
      const created = await call(peer, "workspace/create", { request: { path: cwd } }, life.signal);
      const workspace = created?.workspace;
      if (!workspace?.workspaceId) return (project = null);
      // 刚登记的叫文件夹名（quick）；已经是项目、用户起过名的不动
      if (workspace.title === basename(cwd)) await call(peer, "workspace/rename", { request: { workspaceId: workspace.workspaceId, title: PROJECT_TITLE } }, life.signal).catch(() => {});
      await writeText(projectFile, JSON.stringify({ workspaceId: workspace.workspaceId }));
      return (project = workspace.workspaceId);
    } catch (error) {
      if (life.signal.aborted) throw error;
      log(`quick: project: ${error?.message ?? error}`);
      return (project = null); // 这次进程里不再试，会话照样建在文件夹里
    }
  }

  async function newSession(peer) {
    await mkdir(cwd, { recursive: true });
    const workspaceId = await projectId(peer);
    if (workspaceId) {
      try {
        const created = await call(peer, "session/create", { request: { workspaceId } }, life.signal);
        return await withModel(String(created?.sessionId ?? ""));
      } catch (error) {
        if (error?.dsh !== "workspace/not-found") throw error;
        // 用户把项目删了：以后不再登记，会话建在文件夹里
        project = null;
        await writeText(projectFile, JSON.stringify({ off: true })).catch(() => {});
      }
    }
    const created = await call(peer, "session/create", { request: { cwd } }, life.signal);
    return await withModel(String(created?.sessionId ?? ""));
  }

  // 新建的会话先换成快速模型再交话（pickModel，index.js；用户 12-21）。只在新建时换一次：
  // 接着说的话进同一个会话，用户自己在会话里换过的模型不动。换不了照旧用默认模型。
  // again：固定会话的下一句（index.js 看设置变了没有，没变不动）。
  async function withModel(sessionId, again = false) {
    if (!sessionId || typeof pickModel !== "function") return sessionId;
    try {
      const picked = await (again ? pickModel(sessionId, { again }) : pickModel(sessionId));
      if (picked) log(`quick: ${sessionId}: model ${picked}`);
    } catch (error) {
      log(`quick: ${sessionId}: model not switched (${error?.message ?? error}), using the default`);
    }
    return sessionId;
  }

  /**
   * 新开一轮：接着上一件（follow，发在它的会话里）或者新建会话，交 content（排队）。上一件的会话被用户删了：新建。
   * beforePrompt(sessionId)：每次发之前（边说边做先让会话「在听」）。@returns { sessionId, follow }
   */
  async function openTurn(peer, id, content, follow, beforePrompt = () => {}, known = "") {
    // known：宿主直接做时已经建好的会话（没做成，接着在里面交给大模型）
    let sessionId = known || (follow ? last.sessionId : "");
    if (!sessionId) {
      sessionId = await sessionFor(peer);
      if (!sessionId) throw new Error("建不了会话");
    }
    try {
      beforePrompt(sessionId);
      await call(peer, "session/prompt", { request: { requestId: id, sessionId, mode: "queue", content } }, life.signal);
    } catch (error) {
      // 上一件的会话被用户删了：这句新开，不再往那个会话里接
      if ((!follow && one === null) || error?.dsh !== "session/not-found") throw error;
      log("quick: last session is gone, new session");
      follow = false;
      one?.gone(sessionId);
      sessionId = await sessionFor(peer);
      if (!sessionId) throw new Error("建不了会话");
      beforePrompt(sessionId);
      await call(peer, "session/prompt", { request: { requestId: id, sessionId, mode: "queue", content } }, life.signal);
    }
    return { sessionId, follow };
  }

  async function withPeer(run) {
    const peer = await dsh.peer();
    try {
      return await run(peer);
    } finally {
      await Promise.resolve(dsh.dispose(peer)).catch(() => {});
    }
  }

  /**
   * 这一轮是不是只剩收尾的话（N1，12-21 测试版日志：新的一句到的时候，上一轮的动作多半早做完了，大模型还在写收尾那句，
   * 4–6 秒；这时的话一律当插话，宿主直接做、B 路一条都没走上）。跟着这一轮的事件记 entry.wrap：
   *   - desktop 的结果这一批全做完了（allDoneOf）：记下宿主的那句（line）；不是全做完的结果：作废；
   *   - 之后又调了工具（tool/call、写着写着出现 tool-call-delta）、用户又插了话：作废；
   *   - 模型开始下一步（step/start）：stepped，这时它在想还是在写字都看得到；写了字记 text。
   */
  function wrapSeen(entry, event) {
    const type = event?.type;
    if (type === "tool/result") {
      const id = event.data?.message?.toolCallId ?? event.data?.message?.source?.callId;
      const made = id === undefined ? null : entry.calls?.get(String(id));
      const got = allDoneOf(event, made);
      // 做成了哪几批（暂停时问它是不是其实做完了，pausedDone）；动了手却没全做成的：说不准做到哪，不问
      if (got) (entry.did ??= []).push(`${clip(argsOf(made?.args).app ?? "", 20)}：${clip(String(argsOf(made?.args).commands ?? "").replace(/\n/g, "；"), 260)}`);
      else if (!(made?.name === "desktop" && argsOf(made.args).op === "observe")) entry.didUnsure = true;
      // checked：宿主核对过做成了（结果的 meta.done，doneOf）——做完判定（定稿 §4）不再等模型写收尾的话
      entry.wrap = got ? { line: got.line, checked: Boolean(doneOf(event)), stepped: false, text: false, textAt: 0 } : null;
    } else if (type === "tool/call" || type === "tool/ptc-dispatch-start" || (type === "user/message" && event.data?.source?.kind === "user")) entry.wrap = null;
    else if (type === "assistant/message" && (event.data?.message?.content ?? []).some?.((part) => part?.type === "tool-call")) entry.wrap = null;
    else if (type === "step/start" && entry.wrap) entry.wrap.stepped = true;
  }

  function wrapStream(entry, frame) {
    if (!entry.wrap || frame?.type !== "chunk") return;
    const chunk = frame.chunk ?? {};
    if (chunk.type === "tool-call-delta") entry.wrap = null;
    else if (chunk.type === "text-delta" && /\S/u.test(String(chunk.text ?? "")) && !entry.wrap.text) {
      entry.wrap.text = true;
      entry.wrap.textAt = now();
    }
  }

  /**
   * 上一件（entry）还在跑，但只剩收尾的话：这一批全做完了以后模型开了下一步、还没调工具（wrapSeen），
   * 用户最近说的那句决策模型判成只做一件事（kindOk，插话进来的那句也问）。拿不准的都不算：没问到、在问用户、
   * 在打断重来、用户按过停止、撤回了、说到一半开始的这一轮还在听、宿主自己在做（没有大模型那一轮）。
   */
  function wrapsUp(entry) {
    // 这一批全做完了（allDoneOf）以后，模型下一步已经在写字了才算（12-21 复审：
    // 模型想「接着按回车」的那 4–6 秒不能当成收尾）。这个会话里有 desktop 调用在跑（toolBusy，事件可能比开跑晚到）不算。
    const wrap = entry?.wrap;
    // 已经替它收过尾（在等它结束）：不再收第二次
    if (entry?.wrapped) return false;
    // 写了字也要写了一会儿（WRAP_HOLD_MS）还没出现工具调用：先写一句「好的，现在按回车」再调工具的那种在这之内多半看得出来
    if (!wrap?.stepped || !wrap.text || now() - wrap.textAt < WRAP_HOLD_MS) return false;
    return settled(entry);
  }

  /** wrapsUp、doneFor 共用的：没有 desktop 调用在跑、只做一件事、还是最新的这件、拿不准的情形都不算。 */
  function settled(entry) {
    let busy = true;
    try { busy = toolBusy(entry.sessionId) === true; } catch { busy = true; }
    if (busy) return false;
    return entry === last && entry.running === true && entry.kindOk === true
      && Boolean(entry.sessionId) && !entry.listening && !entry.directStop && !entry.stopped && !entry.takenBack && !entry.dropped
      && !(entry.cut?.size > 0) && !life.signal.aborted && ![...asks.values()].some((a) => a.sessionId === entry.sessionId);
  }

  /**
   * 做完判定（定稿 §4，12-21 测试版 26 句全走了大模型：后一句到时前一件多半只剩收尾的话）：上一件（entry）可以接新话了——
   * 新的一句不再插进它，按「新的一件」走完整路由（哪类事 → 宿主直接做 → 快模型 → 大模型），它的收尾话照常写完、不停下。
   * 要的是结构信号：这一批全做完了（allDoneOf），而且宿主核对过做成了（结果的 meta.done）就不等模型写字；没核对过的照
   * wrapsUp 的老规矩（模型已经在写收尾的字、写了 WRAP_HOLD_MS 还没调工具）。其余拿不准的情形同 wrapsUp（settled）。
   * 判错了（模型其实还要接着做）：它照样往下做，新的一件另开（不碰同一个应用时本来就能一起做），先出的卡片在它结束时原地换。
   */
  function doneFor(entry) {
    const wrap = entry?.wrap;
    if (!wrap || entry.wrapped || entry.freed) return false;
    if (!wrap.checked && (!wrap.stepped || !wrap.text || now() - wrap.textAt < WRAP_HOLD_MS)) return false;
    return settled(entry);
  }

  /**
   * 上一件只剩收尾的话、又来了新的一句（N1）：上一轮停在这儿，结果卡片用宿主的那句（和先出结果一样，earlyCard；已经先出了就不再出），
   * 指针照做完收（onFinish），然后等这一轮结束（最多 WRAP_WAIT_MS），新的一句照整句走（直通、B 路、大模型）。
   * 停不下来（session/cancel 出错）回 false：照旧当插话，卡片在这一轮结束时照常换成真正的结局。
   */
  async function finishWrap(entry, id, { done = false } = {}) {
    let cancelled = false;
    try {
      cancelled = await withPeer(async (peer) => {
        // 拿到连接的这一会儿可能又调了工具：停之前再看一次（复审），不成就照旧插话。
        // done：做完判定（doneFor，宿主核对过就算）替它收尾——新的另一件不能和它一起做时（makeWayDone）
        if (!(done ? doneFor(entry) : wrapsUp(entry))) return false;
        const line = entry.wrap.line;
        entry.wrapped = true;
        // 卡片先出（同步记上 early，再发停下）：停下的这一轮结束得再快，回报也看得到它（复审）
        if (!entry.early) {
          entry.early = { line, at: now(), more: false };
          void status(entry.requestId, "done", { reply: line, early: true, session: entry.sessionId });
        } else {
          // 先出过的卡片是更早那一步的话：换成这一批的（again：同一个号的第二个 done，壳不再把框叫出来）
          entry.early.more = false;
          if (entry.early.line !== line) {
            entry.early.line = line;
            void status(entry.requestId, "done", { reply: line, again: true, session: entry.sessionId });
          }
        }
        onFinish(entry.sessionId, true);
        try {
          await call(peer, "session/cancel", { request: { sessionId: entry.sessionId } }, life.signal);
        } catch (error) {
          // 没停成：照旧插话，这一轮结束时照常回报，卡片原地换成真正的结局
          onFinish(entry.sessionId, false);
          entry.wrapped = false;
          entry.early.more = true;
          throw error;
        }
        return true;
      });
    } catch (error) {
      if (!life.signal.aborted) log(`quick: ${id}: could not end the closing words (${error?.message ?? error}); steering as usual`);
      return false;
    }
    if (!cancelled) {
      log(`quick: ${id}: the last task went on just before it was ended; steering as usual`);
      return false;
    }
    log(`quick: ${id}: the last task only had its closing words left; ended it with the host's line, the new words go as a whole sentence`);
    route(entry.sessionId, `quick: route ${id}: ended ${entry.requestId}'s closing words`);
    await within(entry.over ?? Promise.resolve(), WRAP_WAIT_MS);
    return true;
  }

  /**
   * 跟着会话等这一轮结束，回报给输入框（boxId：输入框那边这句的号，默认就是 requestId）；会话这时就不算「还在做」了。
   * 说到一半开始的这一轮：用户还在说时就停了（出错、等太久），先记下（earlyEnd），整句到了再定（finishEarly）；说一半不说了的不回报。
   */
  function watch(sessionId, requestId, entry, boxId = requestId) {
    void (async () => {
      const stop = new AbortController();
      const onLife = () => stop.abort();
      life.signal.addEventListener("abort", onLife, { once: true });
      const timer = timers.setTimeout(() => stop.abort(), TURN_MAX_MS);
      timer?.unref?.();
      let result = null;
      let peer = null;
      // 插话打断了这一轮、那一轮的 turn/end 已经放过去（carryOn），插话那句却没交上（undo）：拿放过去的那个结束（复审 b2771d37 阻断 2）
      let releaseNow = () => {};
      const releasedP = new Promise((resolve) => { releaseNow = resolve; });
      entry.release = (ended) => {
        entry.released = ended;
        releaseNow(null);
        stop.abort();
      };
      // 这一轮结束了（finishWrap 等它：会话空出来新的一句才接着在里面做）
      let overNow = () => {};
      entry.over = new Promise((resolve) => { overNow = resolve; });
      // 宿主核对过做成了就先出结果（earlyCard）：要看模型正在写的字（assistantStream）
      const early = earlyCard(entry, boxId, sessionId);
      try {
        peer = await dsh.peer();
        const frames = await dsh.open(peer, "session/follow", { request: { address: { kind: "session", sessionId }, maxMessages: entry.deep ? 400 : 8, assistantStream: true } }, stop.signal);
        // 不等流自己断：放过去的那一轮一结束就收（复审 b2771d37 阻断 2）
        result = await Promise.race([releasedP, waitTurn(frames, requestId, {
          ids: () => entry.ids ?? [],
          // 插话打断的那一轮（work 里记在 cut：打断的是第几轮）：不算结束，接着等插话那句开的下一轮。
          // 只放过那一轮、用户停的那种 aborted；用户按了停止（stopped）以后一律算结束（复审后续 4）。
          carryOn: (ended) => {
            const turn = ended?.data?.turn;
            const reason = ended?.data?.reason;
            if (entry.stopped || !entry.cut?.has(turn) || reason?.kind !== "aborted" || (reason.reason?.kind ?? "user") !== "user") return false;
            entry.cut.delete(turn);
            entry.carried = { turn, ended };
            return true;
          },
          // 模型这会儿在想（这一步还没调工具）还是在动手：插话时想着的就打断重来；记下这是第几轮（打断哪一轮）
          onEvent: (event) => {
            if (event.type === "tool/call") mark(boxId, "action");
            if (event.type === "tool/call" || event.type === "tool/ptc-dispatch-start") {
              noteCall(sessionId, event);
              if (ACTING_TOOLS.has(event.data?.name)) noteActed(boxId);
              // 放行了的（letGo）又调了工具：其实没做完，不再当只剩收尾话的，停止按钮照样停它（复审阻断 1）
              if (entry.freed) {
                entry.freed = false;
                log(`quick: ${boxId}: it was let go as done but went on acting; the stop button reaches it again`);
              }
            }
            // 助手最近说的一句（插话判断对着它看「后天呢」这种省略的问法）
            const said = assistantText(event);
            if (said) entry.latest = said;
            if (event.type === "step/start") {
              entry.thinking = true;
              if (event.data?.turn !== undefined) {
                entry.turn = event.data.turn;
                (entry.turns ??= new Set()).add(event.data.turn);
              }
            } else if (event.type === "tool/call" || event.type === "step/end" || event.type === "turn/end") entry.thinking = false;
            wrapSeen(entry, event);
            early.event(event);
          },
          onStream: (frame) => {
            wrapStream(entry, frame);
            early.stream(frame);
          },
        })]);
      } catch (error) {
        if (!life.signal.aborted && !entry.released) log(`quick: follow ${sessionId}: ${error?.message ?? error}`);
      } finally {
        early.stop();
        entry.release = null;
        timers.clearTimeout(timer);
        life.signal.removeEventListener("abort", onLife);
        stop.abort();
        if (peer) await Promise.resolve(dsh.dispose(peer)).catch(() => {});
      }
      if (entry.released && !result?.ended) result = { ended: entry.released, reply: result?.reply ?? "", title: result?.title ?? "" };
      entry.wrap = null;
      // 和新的一件一起做着的（parallel）：不是最新的这件了，照样算结束
      if (last === entry || entry.listening || entry.parallel) {
        entry.running = false;
        entry.endedAt = now();
        entry.reply = result?.reply ?? "";
      }
      // 不是用户停下的中断（退出登录、插件换了）：固定会话里记成没做完，结局回报以后列出来、能「继续」
      const cut = result?.ended?.data?.reason;
      // 叫停之前其实已经做完了：误停留着的（keepMistaken）不留
      entry.finished = Boolean(cut) && cut.kind !== "aborted";
      if (entry.finished && entry.mistaken) forgetPaused(entry, { tell: false });
      if (one !== null && !life.signal.aborted && cut?.kind === "aborted" && (cut.reason?.kind ?? "user") !== "user" && !entry.replaced && !entry.stopped && !entry.takenBack && !entry.dropped && !entry.listening) {
        Object.assign(entry, { paused: true, listed: false });
        pausedOf.set(entry.requestId, entry);
        resumeAfter.set(boxId, [...(resumeAfter.get(boxId) ?? []), entry]);
      }
      // 在 Qiao 里按的停止：还没读到的补充一样不算
      if (cut?.kind === "aborted" && (cut.reason?.kind ?? "user") === "user" && Number.isFinite(result.ended.time) && !entry.stopped && !entry.replaced && !entry.takenBack && !entry.dropped && !entry.wrapped) refuseUnread(result.ended.time);
      saveOpen();
      one?.ended(sessionId);
      side.delete(entry);
      overNow();
      if (life.signal.aborted || entry.dropped) return;
      if (entry.takenBack) {
        closeOpen(boxId);
        return;
      }
      // 给新说的另一件事让了路（setAside）：输入框已经在显示新的那件，这一件不再回报
      if (entry.replaced) {
        closeOpen(boxId);
        return;
      }
      if (entry.listening) {
        entry.earlyEnd = result ?? { ended: null, reply: "", title: "" };
        return;
      }
      // 这一轮完了：说到一半、听完以后出的指针还没被会话接过去的（会话没提前打开），收起来，不挂到超时（12-18 复审）
      closeOpen(boxId);
      if (entry.early) await reportAfterEarly(boxId, sessionId, result, entry.early);
      else await report(boxId, sessionId, result, entry);
      // 这一轮结束了、它开的后台连续操作（玩游戏这类）还在做：输入框留着停止按钮（Esc 也停），后台结束时收（用户 12-21）
      // 用户停下的这一轮不算（后台跟着在停）；停下的是后来的一句、前面那句的后台还在做的，停止按钮照留
      if (last === entry && (!entry.stopped || !ownBackground(entry)) && backgroundIn(sessionId)) {
        // 同一个会话里前面那句的后台还没收：那句的停止按钮先收起来，换成这句
        const was = bgBoxes.get(sessionId);
        if (was !== undefined && was !== boxId) await status(was, "background-end", { session: sessionId });
        bgBoxes.set(sessionId, boxId);
        await status(boxId, "background", { session: sessionId });
        // 告诉输入框的这一会儿后台刚好结束了（backgroundEnded 先到、那时还没记上）：马上收
        if (!backgroundIn(sessionId)) backgroundEnded(sessionId);
      }
    })();
  }

  /** 这个会话后台的连续操作结束了（index.js）：输入框上那句的停止按钮收起来。不抛错。 */
  function backgroundEnded(sessionId) {
    const sid = String(sessionId ?? "");
    const boxId = bgBoxes.get(sid);
    if (boxId === undefined) return;
    bgBoxes.delete(sid);
    void status(boxId, "background-end", { session: sid });
  }

  /**
   * 先出了结果的这一轮结束了：一定回一句收尾（输入框先出卡片时没清「在做」和停止按钮，等它才清）。
   * 模型的话到了：卡片原地换成它写的（again：输入框认得同一个号的第二个 done，壳不为它再把框叫出来）。
   * 没写话、出错、被停下的：宿主已经核对过做成了，again 带回宿主的那句，卡片不变。
   * 先出结果以后模型又调了工具（判断错了）、用户又插了话：照常回报（框收起了也叫出来），做完、没做成都原地换。
   * 开发版记一行卡片提前了多少毫秒。
   */
  async function reportAfterEarly(boxId, sessionId, result, early) {
    if (timing) log(`quick: timing ${boxId}: card ${Math.max(0, Math.round(now() - early.at))} ms early${early.more ? " (the model went on after it)" : ""}`);
    const end = result?.ended ? endStatus(result.ended, result.reply, result.title) : null;
    if (early.more) await report(boxId, sessionId, result);
    else if (end?.phase === "done" && end.reply) await status(boxId, "", { ...end, again: true, session: sessionId });
    else await status(boxId, "done", { reply: early.line, again: true, session: sessionId });
  }

  /**
   * 输入框的停止按钮：上一件快捷输入还在做，就叫 dsh 停下它这一轮；这一轮结束照常回报（endStatus：「停下了」）。
   * 不抛错。没在做的什么都不做（按晚了，这一轮刚好做完）。half：说到一半听成「停」的，没交出去的那句等整句再定（halts）。
   */
  async function stopRunning(boxId = "", half = false) {
    const entry = last;
    // 和最新的这件一起在做的（定稿 §5）：一起停。做完了只在写收尾话的（freed）不用停
    for (const other of [...side]) {
      if (other === entry || other.freed || other.running !== true || !other.sessionId || other.stopped) continue;
      other.stopped = true;
      other.cut?.clear();
      log(`quick: stop ${other.sessionId} too (it runs alongside)`);
      void withPeer((peer) => call(peer, "session/cancel", { request: { sessionId: other.sessionId } }, life.signal)).catch((error) => {
        if (!life.signal.aborted) log(`quick: stop ${other.sessionId}: ${error?.message ?? error}`);
      });
    }
    // 新的一件在等前一件做完有后果的那一步（pauseFor，定稿 §5）：输入框显示着它，停止按钮两件一起停（复审 5）
    if (entry) entry.halfStop = half;
    if (pending?.waiting && !half) {
      pending.stopped = true;
      pending.wake();
      log(`quick: ${pending.id}: stopped while it waited for the last task's step`);
    }
    // 这一句还在判断、查授权（没有在跑的）：记下停了，B 路不再动手（复审 M1）
    if (pending && entry?.running !== true) {
      pending.stopped = true;
      log(`quick: ${pending.id}: stopped before anything started`);
    }
    // 宿主直接在做（placeDirect）：停下它（会话还没建好时也停得了），不叫 dsh 停一轮（没有那一轮）
    if (entry?.running === true && entry.directStop) {
      entry.stopped = true;
      log("quick: stop the host's own doing (the box's stop button)");
      entry.directStop.abort();
      return;
    }
    // 模型那一轮结束了、只剩后台的连续操作在做（玩游戏这类，用户 12-21：这时最常按停止）：停下后台，回报「停下了」
    if (entry?.running !== true && entry?.sessionId && backgroundIn(entry.sessionId)) {
      const sid = entry.sessionId;
      const shown = bgBoxes.get(sid) ?? boxId;
      bgBoxes.delete(sid);
      log(`quick: stop what runs in the background of ${sid} (the box's stop button)`);
      try { stopBackground(sid); } catch (error) { log(`quick: stop background ${sid}: ${error?.message ?? error}`); }
      if (shown) await status(shown, "dropped", { text: "停下了" });
      return;
    }
    if (entry?.running !== true || !entry.sessionId) return;
    // 停下以后的 aborted 一律算结束，插话不再打断重来（复审后续 4）
    entry.stopped = true;
    entry.cut?.clear();
    log(`quick: stop ${entry.sessionId} (the box's stop button)`);
    try {
      await halt(entry);
    } catch (error) {
      if (!life.signal.aborted) log(`quick: stop ${entry.sessionId}: ${error?.message ?? error}`);
    }
  }

  /**
   * B 路正在做的这件（entry.needsYou）来了提问、授权：不出也不替用户答，中止 B 路交给大模型（placeDirect 的 asked），
   * 大模型接着做时正常流程里再问（应用授权、键盘鼠标授权、确认都一样）。回 true = 调用方收回这次提问。
   */
  function heldForYou(entry, what) {
    if (!entry?.needsYou) return false;
    log(`quick: ask ${entry.sessionId}: ${what} came while the host was doing it directly; not shown, handing it to the model`);
    entry.needsYou.abort();
    return true;
  }

  /**
   * dsh 的 user-questions/request（index.js 交来，next 是 Qiao 里的提问卡那一家）。问的是正在做的这件快捷输入：
   * 输入框上也出，两边谁先答算谁的；别的会话的提问原样交下去。
   */
  async function ask(request, next) {
    const sessionId = String(request?.agent?.session?.id ?? request?.agent?.id ?? "");
    const entry = last;
    const questions = Array.isArray(request?.questions) ? request.questions : [];
    const outer = request?.signal;
    if (!sessionId || entry?.running !== true || entry.sessionId !== sessionId || questions.length === 0 || life.signal.aborted || outer?.aborted) return next();
    if (heldForYou(entry, "a question")) throw askWithdrawn();
    return share(request, next, entry, sessionId, questions, (value) => value);
  }

  /**
   * dsh 的 approval/request（执行命令要同意；index.js 交来，next 是 Qiao 里「等你确认」那张卡那一家）。
   * 正在做的这件快捷输入的：包成一个提问出在输入框上（approvalAsk），两边谁先答算谁的；输入框答的换回 rejected / allowed-once。
   * 别的会话的原样交下去。
   */
  async function approve(request, next) {
    const sessionId = String(request?.agent?.session?.id ?? request?.agent?.id ?? "");
    const entry = last;
    const outer = request?.signal;
    if (!sessionId || entry?.running !== true || entry.sessionId !== sessionId || life.signal.aborted || outer?.aborted) return next();
    if (heldForYou(entry, "an approval")) return "cancelled";
    const callId = request?.callId;
    const { question, outcome } = approvalAsk(request, callId === undefined ? undefined : entry.calls?.get(String(callId)));
    return share(request, next, entry, sessionId, [question], (value) => outcome(value?.answers?.[0]?.selected?.[0]) ?? "rejected", (value) => value === "unavailable");
  }

  /** 这件快捷输入里调的工具（index.js 的 session/event 交来）：执行授权出在输入框上时拿命令给人看。只记正在做的这件的、最近 CALLS_KEPT 个。 */
  function noteCall(sessionId, event) {
    const entry = last;
    if (entry?.running !== true || !sessionId || entry.sessionId !== String(sessionId)) return;
    const id = event?.type === "tool/ptc-dispatch-start" ? event.data?.subCallId : event?.data?.callId;
    if (typeof id !== "string") return;
    const calls = (entry.calls ??= new Map());
    calls.set(id, { name: String(event.data?.name ?? ""), args: event.data?.arguments });
    while (calls.size > CALLS_KEPT) calls.delete(calls.keys().next().value);
  }

  /** ask / approve 共用：输入框上也出这些提问，两边谁先答算谁的；toAnswer 把输入框的答案换成这个 waterfall 要回的。 */
  async function share(request, next, entry, sessionId, questions, toAnswer, unanswered = () => false) {
    const outer = request?.signal;
    const id = `a${++askSeq}`;
    // 交给 Qiao 那家的换成自己的 signal：输入框答了就收回那张卡
    const inApp = new AbortController();
    const onOuter = () => inApp.abort(outer.reason);
    outer?.addEventListener("abort", onOuter, { once: true });
    request.signal = inApp.signal;
    let answer;
    const fromBox = new Promise((resolve) => { answer = resolve; });
    asks.set(id, { id, requestId: entry.requestId, sessionId, questions, answer });
    log(`quick: ask ${sessionId}: in the box too (${questions.length})`);
    void status(entry.requestId, "ask", { ask: { id, questions: questions.map(questionView) } });
    let boxed = false;
    const hold = new Promise(() => {});
    const app = Promise.resolve()
      .then(() => next())
      // Qiao 那边回了「没人接」（unanswered，执行授权的 unavailable）：等输入框（复审 低 3）
      .then((value) => (unanswered(value) ? hold : value))
      // 输入框答了（收回了这边）、或者 Qiao 里没有提问卡这一家：等输入框
      .catch((error) => (boxed || (!outer?.aborted && error?.code === "NO_PROVIDER") ? hold : Promise.reject(error)));
    const gone = new Promise((_, reject) => outer?.addEventListener("abort", () => reject(outer.reason ?? new Error("the question was withdrawn")), { once: true }));
    gone.catch(() => {});
    try {
      return await Promise.race([
        app,
        fromBox.then((value) => {
          boxed = true;
          // 在输入框上自己填、自己说的字是用户的话（选项是模型写的，不算）；Qiao 里那张卡分不出谁答的，不走这里
          for (const a of value?.answers ?? []) if (typeof a?.custom === "string" && a.custom.trim()) { try { saidInBox?.(sessionId, a.custom); } catch { /* 只是记一下 */ } }
          inApp.abort(new Error("answered in the quick box"));
          return toAnswer(value);
        }),
        gone,
      ]);
    } finally {
      outer?.removeEventListener("abort", onOuter);
      asks.delete(id);
      void status(entry.requestId, "ask-gone", { ask: id });
    }
  }

  /** 输入框上点的答案：对得上还在问的、每个问题都答了才交。 */
  function answerFromBox(req) {
    const value = req.answer;
    if (desk?.clicked(value, String(req.id ?? ""))) return;
    const item = asks.get(String(value?.ask ?? ""));
    if (!item) {
      // 已经答过（Qiao 里答了、这一轮完了）：让输入框收起它
      void status(String(req.id ?? ""), "ask-gone", { ask: String(value?.ask ?? "") });
      return;
    }
    const answers = boxAnswers(item.questions, value);
    if (!answers) {
      log(`quick: ask ${item.sessionId}: an answer from the box did not fit the question`);
      return;
    }
    log(`quick: ask ${item.sessionId}: answered in the box`);
    item.answer(answers);
  }

  async function handle(req) {
    const id = String(req?.id ?? "");
    if (!id) return;
    inflight.add(id);
    // 待做（复审 M1）：从这里到真的动手（placeDirect 立起 entry、或交给大模型）之间按了停止，stopRunning 记在这上面
    const ticket = { id, stopped: false, said: String(req.text ?? "").trim() };
    ticket.woken = new Promise((resolve) => { ticket.wake = resolve; }); // 按了停止、Esc：saidHalt 不再等
    pending = ticket;
    try {
      // 这一句里问决策模型都带它的号（decide.js withTurn）：说到一半时问的和整句的是同一个
      await withTurn(id, () => work(req, id));
    } finally {
      // 先问了却没用上的（Esc 放回输入框、说「停」停下的、没听出字、交出去之前就收回了）：取消；还在 g.pre 上没拿走的一样
      const s = specsIn.get(id);
      specsIn.delete(id);
      if (s && s.used !== true && typeof s.cancel === "function") s.cancel();
      dropPre(guesses.get(id), "the sentence is over");
      req.over = true;
      inflight.delete(id);
      if (pending === ticket) pending = null;
    }
  }

  async function work(req, id) {
    let text = String(req.text ?? "").trim();
    // 说的（不是打的）：发给模型时才附「可能是」。连续听时流式识别听出来交来的整句（lib/realtime.js：talk + said）也算说的
    const spoken = (!text && Boolean(req.audio)) || (req.talk === true && req.said === true);
    // 说「停」停下过的这段录音：晚到的整句不再交
    const stoppedHalf = guesses.get(id);
    if (stoppedHalf?.voiceStopped && !(await saidMore(id, stoppedHalf, text))) {
      // 整句也是叫停：只停手上的事，接着听；整句说的是不用听了才收起输入框（用户 12-22）
      const theirs = stoppedHalf.whole === "end" && req.talk === true ? await within(Promise.resolve((req.awayAsked ?? askAway(id, text, req.voice))?.p), AWAY_WAIT_MS) : null;
      if (life.signal.aborted) return;
      const was = stoppedHalf.stopOf;
      if (stoppedHalf.whole === "end" && (theirs?.verdict ?? "go") === "go") await saidEnd(id, was ? "停下了" : undefined);
      else if (stoppedHalf.whole === "back" && !was) await saidBack(id);
      else {
        if (stoppedHalf.whole === "back") holdAgain(id);
        else if (req.audio && last?.running === true && !last.stopped && seqOf.get(last.requestId) <= stoppedHalf.haltTo) await stopRunning();
        await status(id, "dropped", { text: "停下了", stopped: "said" });
      }
      if (stoppedHalf.whole === "end" || stoppedHalf.whole === "back") await keepMistaken(was);
      return;
    }
    // 电脑操作没开：不交（Esc 填进输入框的照常转字）
    if (req.fill !== true && cuaOff()) {
      closeOpen(id);
      await dropEarly(guesses.get(id), "computer use is off");
      await status(id, "failed", { error: CUA_OFF });
      return;
    }
    // B 路结构上的条件（lib/fast.js）：开着、能交给会话命令、不是插话、没有附件。快捷输入的话都是用户自己说的、打的
    // （Bot、群聊的消息不经过这里）。接着上一件说的（追问、纠正）判断完再排除。
    // 前一件是听错误停的（saidMore）：要和这句一起接着做，交给大模型
    const attached = Boolean(stoppedHalf?.stopOf) || [req.attachments, req.files, req.images].some((a) => Array.isArray(a) ? a.length > 0 : Boolean(a));
    const fastFor = (steer) => {
      if (steer || !direct || attached) return false;
      try { return fastOn() === true; } catch { return false; }
    };
    /** 本机的整句先到时提前问的（hearWhole 的 ahead）：{ text, last, fastOk, whole, judged }；不是要新交给大模型的一件回 null。 */
    let spec = null;
    // 合并调用（sentenceGate）：一句话的几个判断（哪类事、接不接着上一件、撤回、补充还是另一件）一次问完，插话也一样先问
    const merged = typeof sentenceGate === "function";
    // 说的（录音、流式识别交来的）才问撤回（和原来 dropGate 一样）；列着暂停那件时打的短句 askSentence 自己加
    const dropAsked = Boolean(req.audio) || req.said === true;
    // 连续听的整句先判是不是对助手说的（askAway）：开应用、插话、停下别的都等它。说到一半就开始了的（begun）也判：不是的停下那一轮
    const away = req.talk === true && typeof awayGate === "function";
    const begun = Boolean(guesses.get(id)?.entry?.listening || guesses.get(id)?.otherTold);
    let alone = text; // 这句自己的字（不带前面攒着的）
    // 声音一停先判断过的（silence）：交给这句，下面字和情况都对得上才用（specFits）
    const g0 = guesses.get(id);
    if (merged && g0?.pre) {
      spec = g0.pre;
      g0.pre = null;
      specsIn.set(id, spec);
    }
    const wholeAhead = (said, own = said) => {
      if (merged) {
        if (!said || guesses.get(id)?.entry?.listening) return spec;
        if (specFits(spec, said, { spoken: dropAsked, fastOk: fastFor(false), alone: own })) return spec;
        spec?.cancel();
        return askSentence(said, { spoken: dropAsked, fastOk: fastFor(false), id, alone: own });
      }
      // 上一件做完了、只剩收尾的话（doneFor，定稿 §4）：这句会照整句走，同样提前问
      if (!said || (last?.running === true && !doneFor(last)) || guesses.get(id)?.entry?.listening) return null;
      const before = last;
      const fastOk = fastFor(false);
      const freedNow = before?.running === true;
      const judged = before !== null && (before.endedAt > 0 || freedNow)
        ? Promise.resolve().then(() => judge({ asks: before.asks, reply: before.reply || (freedNow ? String(before.latest ?? "") : ""), text: said, endedAt: before.endedAt || now(), now: now(), signal: life.signal }))
        : null;
      judged?.catch(() => {});
      return { text: said, last: before, fastOk, whole: askWhole(said, fastOk), judged };
    };
    try {
      // Esc：录的话转成字填进输入框，不交（用户 12-18：允许改了再发）；说到一半开始了的这一轮停下
      if (req.fill === true && req.audio) {
        await status(id, "hearing");
        // 放回输入框的：用户等着改，不等另一路识别（12-21 复审）。按住说话流式听成了的用它；本机没有模型时只有经知识库的那一路
        const early = await heldOf(id, req);
        let localOk = true;
        try { localOk = typeof hearing.usable === "function" ? (await hearing.usable()) !== false : true; } catch { localOk = true; }
        if (!early) capCheck(localOk);
        const heard = early ?? (localOk ? await hearing.hear(String(req.audio)) : await hearWhole(id, req));
        closeOpen(id);
        await dropEarly(guesses.get(id), "filled into the box");
        log(`quick: ${id}: heard ${heard.seconds?.toFixed?.(1) ?? "?"} s for the box, not sent`);
        await status(id, "filled", { text: String(heard.text ?? "") });
        return;
      }
      if (!text && req.audio) {
        await status(id, "hearing");
        // 本机的字先到（另一路还在识别）：先按它判断要不要开应用、在输入框上显示（hearWhole 的 ahead）；
        // 要交给大模型的新一件（不是插话、不是说到一半开始了的）同时就问整句的那次决策调用、「接着上一件吗」（spec），
        // 等另一路的这一会儿不白等；后面的字和它一样就用这些结果，不一样再问（12-21 复审）
        let shown = "";
        const heard = await hearOwn(id, req, async (first) => {
          shown = String(first.text ?? "").trim();
          if (!away) openWhenHeard(id, shown, req.box);
          else if (shown.replace(MARKS, "")) askAway(id, shown);
          spec = wholeAhead(away && shown && !begun ? withHeld(shown, req.ask) : shown, shown);
          if (merged && spec) specsIn.set(id, spec);
          await status(id, "heard", { text: shown });
        });
        // 等另一路的这一会儿按了停止：这句不交（12-21 复审）。说到一半开始了的这一轮，停止按钮停的是它（entry.stopped）
        const stoppedEarly = guesses.get(id)?.entry?.stopped === true ? guesses.get(id).entry : null;
        if ((pending?.id === id && pending.stopped) || stoppedEarly) {
          closeOpen(id);
          if (stoppedEarly?.listening) {
            // 停止按钮已经叫 dsh 停下了这一轮：只收尾（挂着的操作放开、不做），不再当「说一半不说了」撤一次
            stoppedEarly.listening = false;
            listen?.end(stoppedEarly.sessionId, null);
          } else await dropEarly(guesses.get(id), "stopped");
          log(`quick: ${id}: stopped while the words were being heard`);
          await status(id, "failed", { error: "停下了" });
          return;
        }
        text = String(heard?.text ?? "").trim();
        if (pending?.id === id) pending.said = text;
        keepHint(heard);
        pressFrom(id, req, heard?.seconds);
        if (timing) timeOf(id).chars = text.length;
        stages?.mark(id, "heard");
        stages?.input?.(id, { chars: [...text].length });
        // 连续听的先不收：明确判成对助手说的才收（下面 mayApprove），旁边的人说的一句都不留
        if (req.talk !== true) says?.said(id, text);
        if (Number.isFinite(heard?.seconds)) stages?.asr?.(id, { audio: heard.seconds * 1000 });
        // 不记说的字（只记字数）
        log(`quick: heard ${heard?.seconds?.toFixed?.(1) ?? "?"} s in ${heard?.inferenceSeconds?.toFixed?.(2) ?? "?"} s${micNote(req)}: ${[...text].length} chars`);
        // 去掉标点没有字（只转出来一个「。」）：也是没听清
        if (!text.replace(MARKS, "")) {
          closeOpen(id);
          await dropEarly(guesses.get(id), "heard nothing");
          // 连续听时页面在停顿处切出来的一段（req.talk，不是用户松手交的）：没有字就是一段杂音，只把这一段撤掉（dropped、不带字），
          // 不报「没听清」，也不算正在做的那件结束了
          stages?.because?.(id, "unheard");
          if (req.talk === true) await status(id, "dropped");
          else await status(id, "failed", { error: "没听清，再说一次" });
          return;
        }
        if (text !== shown) {
          // 另一路识别回来的字和先显示的不一样（或者本机没转出来）：照「字变了」再判断一次，输入框上换成这句
          if (away) { /* 判断回来再开 */ } else if (shown) heardAgain(id, shown, text, req.box);
          else openWhenHeard(id, text, req.box);
          await status(id, "heard", { text });
        }
      } else if (text && req.said === true && !away) openWhenHeard(id, text, req.box); // 输入法语音说进输入框的整句（req.said）：和自带语音一样
      // 判是不是对助手说的、算是不是短句、答提问、撤回、找「可能是」都用 alone
      alone = text;
      // 本机切句的录音：到这里才认是谁说的
      if (away && text && req.audio && typeof voiceOf === "function") req.voice ??= await Promise.resolve().then(() => voiceOf(String(req.audio))).catch(() => null);
      const awayAsked = away && text ? req.awayAsked ?? askAway(id, alone, req.voice) : null;
      if (awayAsked && req.voice !== "other") heardOne(id, alone); // 本机听的：到这里才有字
      // 说到一半就开始了的那一轮：整句那次合并的调用不问，应用名单问，和上面那题同时发
      const started = begun ? guesses.get(id)?.entry : null;
      const aim = started?.listening && text && dropAsked ? askTarget(text, { half: started.heard ?? "", before: saidBefore(started.prev), prior: started.aim }) : null;
      const aimAt = now();
      if (awayAsked && !begun) text = withHeld(text, req.ask);
      const carried = text !== alone;
      // 说的整句最后说了「算了」「先别做」：决策模型判（和交出去同时，不多等）；判了不做就撤回（用户 12-18）。打的不判。
      // 有一件在做时说的短句，插话之前等它（dropSaid，下面插话那条路）
      let dropSaid = null;
      /** 判成旁人、又选中了提问里的选项的那次（pickAnswer 的结果）：下面答提问时不再问 */
      let prePicked = null;
      /** 连续听的这句能不能答授权：明确判成对助手说的才行（APPROVE_MINE_MIN） */
      let mayApprove = !awayAsked;
      // 没有在做的、输入框上列着暂停了还没做完的（定稿 §5）：短短一句判成撤回（「不用了」）就是不要最近那件了（下面 gone）
      // 这句自己说到一半先开始的那一轮不算手上的事
      const hand = atHand(id);
      const busyNow = hand?.running === true || Boolean(hand?.sessionId && backgroundIn(hand.sessionId));
      const parked = !busyNow && text && [...alone.replace(MARKS, "")].length <= STOP_SAID_MAX ? listedPaused() : null;
      // 合并调用：先问过的（声音一停先判断的、本机的字先到时问的）字和情况都对得上就用它，不然作废、按整句再问一次（每句最多多问一次）。
      // 说到一半就开始了的那一轮不问（只插一句说完了）
      if (merged && text && !guesses.get(id)?.entry?.listening) {
        if (!specFits(spec, text, { spoken: dropAsked, fastOk: fastFor(false), alone })) {
          if (spec) log(`quick: ${id}: ${spec.pre ? "prejudged answers not used, asked again" : "the whole sentence is asked again"} (${spec.cancelled ? "cancelled" : sameSentence(spec.text, text) ? "things changed meanwhile" : "the words changed"})`);
          spec?.cancel();
          spec = askSentence(text, { spoken: dropAsked, fastOk: fastFor(false), id, alone });
        } else if (spec.pre) log(`quick: ${id}: prejudged answers used`);
        spec.used = true;
        specsIn.set(id, spec);
      }
      if (text && (req.audio || req.said === true || parked) && typeof dropGate === "function") {
        const said = alone;
        // 有一件在做（或模型那一轮结束了、后台还在做）：那件事一起交给判断，只撤掉一部分、改要求的不算叫停（复审 12-21）
        const doing = busyNow ? (hand.asks ?? []).join("；") : "";
        // 宿主正在直接做时来的短句，收到那一刻就问过了（take 的 hostStop）
        // 说到一半误停、整句问过了是 "end-do"（saidMore）：用那次的，再问一次可能答得不一样，话筒就不关了
        dropSaid = stoppedHalf?.voiceStopped && stoppedHalf.whole === "end-do" ? Promise.resolve("end-do") : req.hostStop ? req.dropAsked ?? req.hostStop : merged && spec?.used && spec.drop ? spec.drop : askDrop(id, said, doing, parked, life.signal);
        dropSaid.catch(() => {});
      }
      // 是不是对助手说的：等它回来才往下做（撤回也是：旁人说的「算了」「不用了」什么都不撤）
      if (awayAsked) {
        const t0 = now();
        const stoppedBefore = stoppedWhile(id, last);
        const doing = last;
        const got = await awayAnswer(awayAsked, dropSaid);
        // 没问到：照旧交；正在跟别人聊的时候、认不准是谁说的不交
        let verdict = got?.verdict ?? (chatting() || req.voice === "unsure" ? "away" : "go");
        // 说到一半就开始了的：整句像没说完也照旧收完，只有判成旁人的才停下
        if (begun && verdict === "hold") verdict = "go";
        // 宿主正在做时的短句，撤回判断说是叫停：照停（判成旁人的也停，用户定的说「停」马上停）。
        // 只认叫停手上的事：「先不说了」这种（不用听了）旁人、打电话也说，要听是谁说的，不然话筒就关了
        // 说的是「不是跟你说的」：收回的是刚才那句，不当叫停、不当回答
        if (got?.mistook === true) await mistook();
        else if (verdict !== "go" && req.hostStop && (await req.hostStop) === true) verdict = "go";
        // 大模型在做时也一样：短句、撤回判断（对着正在做的那件问的）说是叫停，就停，不管判成谁说的
        else if (verdict !== "go" && !begun && dropSaid && (last?.running === true || behindOf(last)) && [...alone.replace(MARKS, "")].length <= STOP_SAID_MAX && (await within(dropSaid, HOST_CUT_MS)) === true) verdict = "go";
        // 对着普通提问说的短句：先看是不是选了哪个选项，选中了就是回答；授权的不放宽（旁人一句「可以」不能算同意）
        if (verdict === "away" && req.voice !== "other" && got?.mistook !== true && last?.running === true && [...alone.replace(MARKS, "")].length <= STOP_SAID_MAX) {
          const open = [...asks.values()].filter((a) => a.sessionId === last.sessionId);
          const question = open.length === 1 && open[0].id === String(req.ask ?? "") && open[0].questions.length === 1 ? open[0].questions[0] : null;
          if (question && question.intent?.kind !== "approval") {
            const picked = await Promise.resolve().then(() => pickAnswer(question, alone, life.signal)).catch(() => null);
            const label = typeof picked === "string" ? picked : picked?.label;
            if (typeof label === "string" && shownOptions(question).some((o) => String(o.label) === label)) {
              verdict = "go";
              prePicked = { ask: open[0], picked };
            }
          }
        }
        if (life.signal.aborted) return;
        mayApprove = (req.voice ?? "me") === "me" && got?.verdict === "go" && got.choice === TO_ME && got.confidence >= APPROVE_MINE_MIN;
        if (mayApprove && req.talk === true) says?.said(id, alone);
        // 只记字数、判断结果、置信度，不记说的字
        log(`quick: ${id}: whole sentence ${got ? `${verdict} (${got.choice || "?"} ${Number(got.confidence ?? 0).toFixed(2)})` : "go (no answer whether it is for Qiao)"}, ${[...alone].length} chars, waited ${Math.round(now() - t0)} ms`);
        if (verdict === "go") {
          chatAt = 0;
          notMine = [];
          handedTalk = { id, text: alone, at: now() };
        }
        else if (got?.chatting === true) chatAt = now();
        if (verdict !== "go") {
          spec?.cancel();
          // 判断的这一会儿按了 Esc：字放回输入框，不管判成什么
          if (guesses.get(id)?.takenBack?.fill) {
            await wasTakenBack(id, alone);
            return;
          }
          closeOpen(id);
          const g = guessOf(id);
          if (verdict === "hold" && !(req.arrivedAt < heldFrom)) heldSaid = [...heldSaid, { id, text: alone, at: now() }].slice(-HELD_KEEP);
          g.awayText = alone;
          if (begun) await undoHalf(id, g);
          stages?.because?.(id, verdict === "hold" ? "unfinished_words" : "not_for_qiao");
          // 不带字：页面安静地撤掉这一句，不算正在做的那件结束。chat：在跟别人聊，页面过一会儿关话筒
          await status(id, "dropped", verdict === "away" && got?.chatting === true ? { chat: true } : {});
          return;
        }
        // 等的这一会儿按了停止：这句不交（说到一半开始了的那一轮，下面 early.stopped 收尾）
        if (!begun && !stoppedBefore && stoppedWhile(id, doing) && (await stoppedNote(id))) return;
        if (carried || !req.ask) {
          if (carried) guessOf(id).carried = heldSaid;
          heldSaid = [];
        }
        if (pending?.id === id) pending.text = text;
        openWhenHeard(id, text, req.box);
      }
      // 只剩后台的连续操作在做（玩游戏这类）时说的短句：先等撤回判断，再问是不是要接着做暂停的那件、交给谁——叫停的马上停下后台
      const half = guesses.get(id)?.entry ?? null;
      const deskFront = Boolean(desk?.fronted()) && !busyNow && !req.deskOver && [...alone.replace(MARKS, "")].length <= STOP_SAID_MAX;
      const behind = dropSaid && [...alone.replace(MARKS, "")].length <= STOP_SAID_MAX ? behindOf(half && last === half ? half.prev : last) : null;
      if (behind && (await saidStopBehind(id, behind, dropSaid))) return;
      // 手上没有在做的，说「停」停的是前面还没交出去的那句（askHalt）：到此为止
      // 那句说停的时候已经在交给小巧了：停她那件（deskRoute），不能只说一句停下了
      if (req.hostStop && last?.running !== true && !(desk && req.haltOf && desk.frontOf(req.haltOf)) && (await saidInstead(id, (await req.hostStop) === true, null))) return;
      let dropNow; // 撤回判断已经回来了的话是什么
      let routed = () => {};
      // 手上正操作着电脑：等这句的去向定了（deskRoute）再收回，不然抢在前面、单说的「停」成了「这句不做了」，电脑反而没停
      const route1 = desk && !req.deskOver && busyNow ? new Promise((r) => { routed = () => setTimeout(r, 0); }) : null;
      if (dropSaid) {
        void dropSaid
          .then(async (drop) => {
            dropNow = drop;
            if (!drop || life.signal.aborted) return null;
            await route1;
            if (life.signal.aborted) return null;
            // 说的停是小巧在做的那件（当前这件、点了名的）、是撤回她刚改的：deskRoute 去做
            if (drop === true && desk && (deskFront || (await deskEnds(id, alone, busyNow)))) return null;
            // 不用听了：手上的事、后台、列着暂停的都不动
            if (drop === "end") return takeBack(id, false, { end: true });
            if (drop === "end-do") return endListening(id, alone);
            if (drop === "back") return takeBack(id, false, { only: true });
            // 判断回来晚了、这句已经往下交了：说的还是停，后台照样停
            if (behind && backgroundIn(behind.sessionId)) {
              log(`quick: ${id}: said to stop what runs in the background of ${behind.sessionId} (judged late)`);
              try { stopBackground(behind.sessionId); } catch (error) { log(`quick: stop background ${behind.sessionId}: ${error?.message ?? error}`); }
            }
            // 对着列着的暂停那件问的、晚于 DROP_WAIT_MS 才回来（这句已经交出去了）：那件也从列表里拿掉（复审 f7ad31bed 3）
            if (drop === "paused" && parked && pausedOf.get(parked.requestId) === parked) {
              log(`quick: ${id}: the paused task ${parked.requestId} is not wanted any more (judged late)`);
              forgetPaused(parked);
            }
            return takeBack(id, false);
          })
          .catch(() => {});
      }
      if (!text) return;
      const own = guesses.get(id)?.entry ?? null;
      const before0 = own && last === own ? own.prev : last;
      const goOn = typeof resumeGate === "function" && !(before0?.running === true) ? resumables() : [];
      const resumed = goOn.length ? Promise.resolve().then(() => resumeGate(alone, goOn.map((p) => (p.asks ?? []).join("；")), (before0?.asks ?? []).join("；"), life.signal)) : null;
      resumed?.catch(() => {});
      // 输入框上正问着小巧那边的事（改哪一份、她做到一半要问的）：说的是回答就答它，不是就当新的说
      if (desk && (await deskAnswer(id, req, alone, dropSaid))) return routed();
      // 说的是不是小巧做过的哪件（lib/work-gate.js，用户 12-23）：是就交进她的聊天（lib/work-desk.js），不去点屏幕
      let deskNote = String(req.deskNote ?? "");
      if (desk && !req.deskOver) {
        const got = await deskRoute(id, spec, { alone, text, busyNow, stops: deskFront ? dropSaid : null, dropped: () => dropNow }).finally(routed);
        if (got === true || life.signal.aborted) return;
        if (got) deskNote = got;
      }
      // 说的（或打的）是要接着做刚才暂停的那件吗（「继续刚才那个」）：是就回到它的会话里做，这句不当新的一件。
      // 有别的在做时不问（这句说到一半自己开始的那一轮不算）
      if (goOn.length) {
        const n = await within(resumed, DROP_WAIT_MS);
        if (life.signal.aborted) return;
        const wanted = Number.isInteger(n) ? goOn[n] : undefined;
        if (wanted && (await saidHalt(id)) !== true && pausedOf.get(wanted.requestId) === wanted && !pendingStopped(id) && !guesses.get(id)?.takenBack) {
          spec?.cancel();
          await dropEarly(guesses.get(id), "the paused task goes on instead");
          closeOpen(id);
          log(`quick: ${id}: the user wants the paused task ${wanted.requestId} to go on`);
          await resumePaused(wanted.requestId, { id, text });
          await handedTo(id, last?.requestId === id ? last : null, text);
          return;
        }
      }
      // 列着的暂停了的那件，用户说（或打）了「不用了」（撤回判断对着那件问的）：从列表里拿掉，这句不交（复审 3）
      // 刚说停停下的这一会儿不等：新说的短句马上交，判断晚到了再收回（上面 dropSaid 那里）
      if (parked && dropSaid && now() - stopSaidAt >= JUST_OVER_MS) {
        const drop = await within(dropSaid, DROP_WAIT_MS);
        if (life.signal.aborted) return;
        if (drop === "paused") {
          const g = guessOf(id);
          g.takenBack ??= { fill: false };
          g.undone = true;
          closeOpen(id);
          await dropEarly(g, "the paused task is not wanted");
          log(`quick: ${id}: the paused task ${parked.requestId} is not wanted any more`);
          forgetPaused(parked);
          await status(id, "dropped", { text: "不做了" });
          return;
        }
      }
      // 这句是在答输入框上正问着的那个提问（开始说时框上就是它）：说的撤回判断不吞掉回答（复审 12-21），Esc 照样撤回
      const answering = last?.running === true && [...asks.values()].some((a) => a.sessionId === last.sessionId && a.id === String(req.ask ?? ""));
      // 说的应用名对过了没有：在这里等（这时还算「在听」，挂着的操作不放、出错的先记下），等的时候按的 Esc、停止下面都看得到
      const aimed0 = aim && started.listening && !started.stopped && !guesses.get(id)?.takenBack ? await within(aim, Math.max(0, TARGET_WAIT_MS - (now() - aimAt))) : null;
      // 交出去之前就撤回了（松开后马上按了 Esc、说了「算了」）：不交
      if (await wasTakenBack(id, text, answering)) return;
      // 说到一半就开始了这一轮：插一句说完了，不再另交
      const early = guesses.get(id)?.entry;
      // 撤回判断那一会儿（上面的 await）按了停止：这一轮已经停了，不再插「说完了」，也不当新的一件交
      if (early?.listening && early.stopped) {
        early.listening = false;
        listen?.end(early.sessionId, null);
        closeOpen(id);
        log(`quick: ${id}: stopped before the whole sentence was handed over`);
        await status(id, "failed", { error: "停下了" });
        return;
      }
      if (early?.listening && !early.stopped) {
        route(early.sessionId, `quick: route ${id}: model (started while talking)`);
        await finishEarly(id, early, text, typeof aimed0?.note === "string" ? aimed0.note : "");
        await handedTo(id, early, text);
        return;
      }
      // 输入框上正问着用户（只一个问题）：这句就是答案（「其他答案」），不当插话。
      // 允许 / 不允许那种（用户 12-21）：决策模型判成选了哪个才算答，判不出（说的是别的、插话）照插话往下交，不当答案；
      // 答了但这句话还说了别的（「不行，换到桌面上去」），答完原话再照插话交一次。
      // 这里的 text 只有输入框交来的、用户自己说的或打的字。
      // 这个会话同时开着不止一个提问（复审：气泡上显示的是最新的那个，说的话对不上是哪个）：说的不当答案，只能点
      const opens = last?.running === true ? [...asks.values()].filter((a) => a.sessionId === last.sessionId) : [];
      // 只有对着这个提问开始说 / 打的才算答它（req.ask：页面记下的开始那一刻框上的提问 id，复核）：说的时候还没出、
      // 说着说着换了一个的，都照插话交
      const open = opens.length === 1 && opens[0].id === String(req.ask ?? "") ? opens[0] : undefined;
      // 正问着用户、这句答了提问：说的不当叫停（下面插话那条路不等撤回判断，撤回晚到的也只记一行）
      const answered = opens.length > 0;
      if (opens.length > 1) log(`quick: ask ${last.sessionId}: ${opens.length} questions open; what was said is not taken as an answer`);
      else if (opens.length === 1 && !open) log(`quick: ask ${last.sessionId}: the words were not begun at the question in the box; handing them on as usual`);
      // 这句先答了正等着的授权、还说了别的（「可以，另外把窗口放左边」）：照插话交，但不让刚允许的那一批停下（N2，复审）
      let answeredFirst = false;
      answer: if (open && open.questions.length === 1) {
        // 说的是在选哪个选项（「第一个」「第二个」、说了选项的内容）就按选了它交；不是、拿不准，当用户自己写的（用户 12-18）
        const question = open.questions[0];
        const approval = question?.intent?.kind === "approval";
        // 授权：太长的话不判断（决策模型只看得到前面一段），当插话
        if (approval && alone.length > SPOKEN_MAX_CHARS) {
          log(`quick: ask ${open.sessionId}: too long to judge as an answer to the approval (${text.length} chars); handing it on as usual`);
          break answer;
        }
        if (approval && !mayApprove) {
          log(`quick: ask ${open.sessionId}: not sure the user said it to Qiao; not taken as an answer to the approval`);
          break answer;
        }
        let label = null;
        let more = false;
        try {
          const got = prePicked?.ask === open ? prePicked.picked : await pickAnswer(question, alone, life.signal);
          label = typeof got === "string" ? got : typeof got?.label === "string" ? got.label : null;
          more = got !== null && typeof got === "object" && got.more === true;
        } catch {
          label = null;
        }
        // 等决策模型的这一会儿用户按了 Esc：不作答（复审 中 1）。说的撤回判断不吞掉回答（复审 12-21）
        if (await wasTakenBack(id, text, true)) return;
        // 等决策模型的这一会儿，提问可能已经没了（在 Qiao 里答了、这一轮停了）：这句话照常往下交（插话或新的一件），不丢（复审 b2771d37 阻断 3）
        if (asks.get(open.id) !== open || last?.running !== true || last.sessionId !== open.sessionId) {
          log(`quick: ask ${open.sessionId}: the question went away while the answer was being judged; handing the words on as usual`);
          break answer;
        }
        // 判的这一会儿又来了一个提问：气泡上显示的是新的那个，说的话不知道是答哪个，不作答
        if ([...asks.values()].some((a) => a !== open && a.sessionId === open.sessionId)) {
          log(`quick: ask ${open.sessionId}: another question came while the answer was being judged; handing the words on as usual`);
          break answer;
        }
        const picked = shownOptions(question).find((o) => String(o.label) === label);
        if (typeof label !== "string" || !picked) label = null;
        if (approval) {
          if (!label) {
            log(`quick: ask ${open.sessionId}: what was said is not an answer to the approval; handing it on as usual`);
            break answer;
          }
          log(`quick: ask ${open.sessionId}: approval answered by what was said or typed${more ? ", and it said more: steering it in too" : ""}`);
          open.answer({ answers: [{ id: String(question.id ?? ""), selected: [label] }] });
          // 还说了别的：原话照插话往下交（下面的插话那条路回报 steered）
          if (more) {
            answeredFirst = true;
            break answer;
          }
          route(open.sessionId, `quick: route ${id}: answer`);
          await status(id, "answered", { text: optionText(question, picked) });
          await handedTo(id, null, text);
          return;
        }
        log(`quick: ask ${open.sessionId}: answered by what was said or typed${label ? " (picked an option)" : ""}`);
        // 选中了也带上原话（「第一个，不过先别发」的后半句不丢；复审后续 5）
        const said = alone.slice(0, 2000);
        open.answer({ answers: [label ? { id: String(question.id ?? ""), selected: [label], custom: said } : { id: String(question.id ?? ""), selected: [], custom: said }] });
        route(open.sessionId, `quick: route ${id}: answer`);
        await status(id, "answered", { text: label ?? text });
        await handedTo(id, null, text);
        return;
      }
      const content = [{ type: "text", text: `${spoken ? hinted(text, alone) : text}${deskNote ? `\n\n（${deskNote}）` : ""}` }];
      let steer = last?.running === true;
      // 有一件在做时说的短句：先等撤回判断（决策模型，约 260 ms）再定是插话还是叫停（用户 12-21：说「停」先插进去、
      // 判成撤回时已经收不回，2048 接着玩到按停止）。判成撤回或叫停，和输入框的停止按钮一样停下那一件。
      // 正问着用户时不等（说的是回答）；判断超时、出错照旧插话，判断晚到了判成撤回照样停（undoHanded）。
      // 长句最多等 HOST_CUT_MS（下面，和「是不是另一件」同时问的，多半不多等）：叫停的直接停，只是收回这句补充的
      // （「再加一句谢谢，算了别加了」）不插进去、不停那一件
      const asking = Boolean(last?.sessionId) && [...asks.values()].some((a) => a.sessionId === last.sessionId);
      const short = [...alone.replace(MARKS, "")].length <= STOP_SAID_MAX;
      const stopCheck = steer && dropSaid !== null && !answered && !asking && short;
      // 插进正在做的那件之前问：补充、改口，还是和它无关的另一件（决策模型，和撤回判断同时问，不多等一轮）。
      // 正问着用户（说的多半是回答）、宿主正在直接做（另有一条路停下它）不问
      // 合并调用里问过的（对着同一件）：用它，最多等 SENTENCE_WAIT_MS（那次先列窗口、多问了几题）
      const sayAbout = (doing) => {
        if (!doing || answered || asking || doing.directStop) return null;
        if (merged && spec?.used && spec.about && spec.last === doing) return within(spec.about, SENTENCE_WAIT_MS).then((v) => v ?? null);
        return addOnOf(doing, text);
      };
      // 说的时候问过、字一样的（steerOther）：用那次的
      const askedThen = guesses.get(id)?.aboutSaid;
      const reused = askedThen && askedThen.doing === last && sameWords(text, askedThen.text) && !answered && !asking ? Promise.resolve(askedThen.about) : null;
      let about = steer ? { doing: last, p: reused ?? sayAbout(last) } : null;
      // 上面那几问的这一会儿，正在做的那件刚好结束、只剩后台在做：同样先等撤回判断（上面问过的不再等）
      if (!steer && !behind && dropSaid !== null && !asking && short && behindOf(last)) {
        if (await saidStopBehind(id, last, dropSaid)) return;
        steer = last?.running === true;
      }
      let dropUnknown = false;
      if (stopCheck) {
        const doing = last;
        const was = stoppedWhile(id, doing); // 等之前就停了的不算（先按停止、紧接着说的这句照常往下走）
        const drop = await within(dropSaid, DROP_WAIT_MS);
        if (life.signal.aborted) return;
        // 等判断的这一会儿按了停止：那一件已经停了，这句不插也不当新的一件交（复审 12-21）
        if (!was && stoppedWhile(id, doing) && (await stoppedNote(id))) return;
        if (await saidInstead(id, drop, doing)) return;
        if (drop === undefined) {
          dropUnknown = true;
          // 可能是「停」：不带攒着的话
          text = alone;
          content[0].text = spoken ? hinted(alone, alone) : alone;
          log(`quick: ${id}: no answer from the take-back check in time; steering as usual`);
        }
        steer = last?.running === true; // 等的这一会儿那件做完了：当新的一件交
      }
      // 做完判定（定稿 §4）：上一件的动作做完了、宿主核对过（或只剩收尾的话），可以接新话——这句不插进它，按新的一件走完整路由
      // （哪类事 → 宿主直接做 → 快模型 → 大模型），它的收尾话照常写完。是接着它说的（follow）下面再定。
      // 叫停的短句在上面已经按撤回判断停下、返回了，不会走到这里（不会两条路都走）
      // 撤回判断没及时回来的（可能是「停」）：照旧插话，交给晚到的判断去停（复审）
      let freed = null;
      if (steer && !dropUnknown && doneFor(last)) {
        freed = last;
        steer = false;
      }
      // 说的是和正在做的那件无关的另一件事（用户 12-21：新说的事插进去，前一件没停、新的也没好好做）：这句当新的一件交（新开会话），
      // 照样走完整路由；正在做的那件不直接停掉（定稿 §5，makeWay：不碰同一个应用就一起做，碰同一个应用先暂停、新的做完能继续）。
      // 补充、改口、拿不准、没回照旧插话。撤回判断没及时回来的不动它（交给晚到的判断）
      let verdict = null;
      let judgedAbout = false;
      // 这句是另一件事：不接回正在做的那个会话（不问「接着上一件吗」）
      let setAsideNow = false;
      /** 判成另一件时正在做的那件（等这句的整句决策回来再定一起做还是先暂停它） */
      let aside = null;
      if (steer && !dropUnknown) {
        if (about?.doing !== last) about = { doing: last, p: sayAbout(last) };
        judgedAbout = about.p !== null;
        // 长一点的话上面没等撤回判断：叫停（「好了先停下别再往下弄了」）、不用听了、只收回这句的，都不插进去。
        // 没及时回来的照旧往下，晚到了再停、再收回来（undoHanded）
        if (!stopCheck && dropSaid !== null && !answered && !asking) {
          const doing = last;
          const was = stoppedWhile(id, doing);
          const drop = await within(dropSaid, HOST_CUT_MS);
          if (life.signal.aborted) return;
          if (!was && stoppedWhile(id, doing) && (await stoppedNote(id))) return;
          // 长句判成叫停、另一题却说是补充的（「我说完了你继续往下做就行了」）：两题对不上，不停，照插话交
          if (drop === true && about.p && (await within(about.p, HOST_CUT_MS)) === "add") {
            if (life.signal.aborted) return;
            guessOf(id).takenBack = null;
            log(`quick: ${id}: called a stop, but it adds to the running task; steering it in`);
          } else if (await saidInstead(id, drop, doing)) return;
        }
        verdict = about.p ? await about.p : null;
        if (life.signal.aborted) return;
        if (verdict === "other" && last === about.doing && last.running === true && !last.stopped && !last.wrapped) {
          aside = last;
          steer = false;
          setAsideNow = true;
        } else steer = last?.running === true && !last.wrapped;
      }
      // 撤回判断晚到了判成叫停，插进去了也停：短句、长句都是，另一题说是补充的不停
      const stops = stopCheck || (steer && judgedAbout && dropSaid !== null && !answered && !asking && verdict !== "add");
      // 说的时候已经插进正在做的那件、和整句一样：不再插一遍
      const toldOther = guesses.get(id)?.otherTold;
      if (steer && toldOther && sameWords(text, toldOther)) {
        last.asks = [...last.asks, text];
        guessOf(id).put = { entry: last, ids: [], text };
        steeredIn(last);
        judgeKind(last, asksSaid(last));
        if (!answeredFirst) onNewWords(last.sessionId);
        route(last.sessionId, `quick: route ${id}: steer`);
        await status(id, "steered", { text, session: last.sessionId });
        await handedTo(id, null, text, stops ? last : null, !stopCheck);
        return;
      }
      let follow = false;
      stages?.handed(id);
      sentOn(id);
      const fastOk = fastFor(steer);
      // 本机的整句先到时已经问着的（spec）：字一样（另一路没换字）、还是同一件、B 路开关没变，就用它的结果，不再问
      // 合并调用：字和情况在上面对过（specFits）；判成另一件（setAsideNow）、上一件做完了（freed）也用同一次的回答
      const reuse = merged
        ? !steer && spec?.used === true && spec.last === last && spec.fastOk === fastOk
        : !steer && !setAsideNow && spec !== null && spec.text === text && spec.last === last && spec.fastOk === fastOk;
      if (spec && !reuse && !merged) log(`quick: ${id}: the whole sentence is asked again (${spec.text === text ? "things changed meanwhile" : "the words changed"})`);
      // 整句的那次决策调用（这句要哪种结果；给了 direct 同时问能不能宿主直接做、能不能 B 路做）：和「接着上一件吗」同时问。插话不问
      const whole = steer ? null : reuse ? spec.whole : askWhole(text, fastOk);
      // 做完了的上一件（freed）还在写收尾的话：同样问「接着它说的吗」，按现在算它结束
      if (one === null && !steer && !setAsideNow && last !== null && (last.endedAt > 0 || (freed !== null && last === freed))) {
        const judged = await (reuse && spec.judged ? spec.judged : judge({ asks: last.asks, reply: last.reply || (last === freed ? String(freed.latest ?? "") : ""), text, endedAt: last.endedAt || now(), now: now(), signal: life.signal }));
        follow = judged.follow;
        log(`quick: ${follow ? "same session" : "new session"} (${judged.by}${typeof judged.p === "number" ? ` ${judged.p.toFixed(2)}` : ""})`);
      }
      // 给新的一件让路（定稿 §5）的这一会儿按了停止：两件都停（stopRunning 看 pending.waiting）
      if (pending?.id === id && (aside || freed)) pending.waiting = true;
      if (freed && freed.running === true && last === freed) {
        if (follow) {
          // 接着它说的（要在它的会话里做）：它只剩收尾的话（模型在写字）就替它收尾（N1，停下这一轮、卡片用宿主的话），
          // 这句接着在那个会话里走完整路由；还没写字（核对过就算做完了，模型可能还要接着做）照旧插进去
          if (!(wrapsUp(freed) && (await finishWrap(freed, id)))) steer = freed.running === true && !freed.wrapped;
        } else if (doneFor(freed)) {
          // 不是接着它说的：能一起做就放行，不能就替它收尾或暂停（复审阻断 1：先判断再放行）
          if ((await makeWayDone(id, freed, whole, text)) === "steer") steer = freed.running === true && !freed.wrapped;
        } else if (!life.signal.aborted && freed.running === true) {
          // 等判断的这一会儿它又调了工具（其实没做完）：当正在做的另一件
          aside = freed;
        }
      }
      if (aside && !steer) await makeWay(id, aside, whole, text);
      if (pending?.id === id) pending.waiting = false;

      if (!steer && (aside || freed) && pendingStopped(id)) {
        closeOpen(id);
        log(`quick: ${id}: stopped while making way for it; not handed over`);
        await status(id, "failed", { error: "停下了" });
        return;
      }
      // 宿主直接做（lib/direct.js）：决策模型说能（place），就不开大模型这一轮；没成交给大模型，原因经 direct.note 进这一轮的上下文。
      // 等决策的同时先建会话（复审 1）：两条路都要它，等的这一会儿不白等。
      let known = "";
      let startedIn = "";
      let handOver = "";
      const t0 = Date.now();
      if (whole && !steer && direct && !deskNote && (await within(whole.direct, DIRECT_WAIT_MS))) {
        const sessionP = follow ? Promise.resolve(last.sessionId) : withPeer((peer) => sessionFor(peer));
        sessionP.catch(() => {});
        const got = await within(whole, Math.max(0, DIRECT_WAIT_MS - (Date.now() - t0)));
        let made = "";
        try {
          made = String((await sessionP) ?? "");
        } catch (error) {
          if (life.signal.aborted) throw error;
          log(`quick: ${id}: no session made ahead (${error?.message ?? error})`);
        }
        known = made;
        const back = guesses.get(id)?.takenBack;
        // 宿主直接做（A）优先；不是的话 B 路：判成能做、还开着、不是接着上一件说的
        // 回放做法（lib/replay.js）自己就说全了要做什么，接着上一件说的（「打开某应用」→「新建表格」）也走
        const fastPlace = !got?.place && fastOk && got?.fast && (!follow || got.fast.ability === REPLAY_KIND) ? got.fast : null;
        let stillOn = Boolean(fastPlace);
        if (fastPlace) {
          try { stillOn = fastOn() === true; } catch { stillOn = false; }
        }
        // 授权（复审 1）：应用一直允许过、这个会话这时能操作电脑才走；查不到、没回都交给大模型（正常流程里会问的照常问）
        if (fastPlace && stillOn && made) {
          let granted = false;
          if (typeof fastGate === "function") {
            granted = (await within(Promise.resolve().then(() => fastGate(fastPlace, made)), FAST_GATE_MS)) === true;
          }
          if (!granted) {
            stillOn = false;
            route(made, `quick: route ${id}: fast → model (not allowed ahead)`);
          }
        }
        // 判断、查授权的这一会儿（复审 M1）：按了停止就不做了（不走 B 路，也不交出去）；后面又来了一整句，
        // B 路不动手，这句照常交给大模型，新的一句接着按插话交
        if (fastPlace && stillOn) {
          if (pending?.id === id && pending.stopped) {
            closeOpen(id);
            route(made, `quick: route ${id}: stopped before it started`);
            if (!follow && made && one === null) await Promise.resolve().then(() => direct.discard?.(made)).catch(() => {});
            await status(id, "failed", { error: "停下了" });
            return;
          }
          if (newestSeq > (req.wholeSeq ?? newestSeq)) {
            stillOn = false;
            route(made, `quick: route ${id}: fast → model (newer words came)`);
          }
        }
        const place = got?.place ?? (stillOn ? fastPlace : null);
        if (made && place && (await saidHalt(id)) !== true && !pendingStopped(id) && !back && !guesses.get(id)?.takenBack && !life.signal.aborted) {
          const res = await placeDirect(id, text, place, follow, made);
          if (res.done) return;
          known = res.sessionId;
          follow = res.follow;
          startedIn = res.sessionId;
          handOver = res.kind ?? "not done";
          // 宿主没动手（会话正忙这类，tried false）：不说「试过没成、别重试」。B 路、插话带着自己的整段（做过的步骤、现在的界面）
          if (res.sessionId && res.tried !== false) {
            try { direct.note?.(res.sessionId, res.note || directFailNote(res.why)); } catch { /* 只是给模型的参考 */ }
          }
        }
      }
      // 说的应用名多半听错了：交出去的话里说一声（合并的那次调用里问过的）。在看撤回、停止之前等
      const targetNote = !steer && reuse && spec?.target ? await spec.target() : "";
      const halted = await saidHalt(id);
      if (halted === false && last?.running !== true) steer = false;
      if (halted || pendingStopped(id)) {
        closeOpen(id);
        if (known && !follow && !startedIn && one === null) await Promise.resolve().then(() => direct?.discard?.(known)).catch(() => {});
        log(`quick: ${id}: stopped before it was handed over`);
        await (halted ? status(id, "dropped") : status(id, "failed", { error: "停下了" }));
        return;
      }
      // 等直通、快路判断的这一会儿撤回了：不交（插话只认 Esc，说的长句模型读得到，见上）
      if ((!steer || guesses.get(id)?.takenBack?.fill) && (await wasTakenBack(id, alone))) {
        if (known && !follow && !startedIn && one === null) await Promise.resolve().then(() => direct?.discard?.(known)).catch(() => {});
        return;
      }
      content[0].text = aimed(micOff(id, content[0].text), targetNote);
      await withPeer(async (peer) => {
        if (steer) {
          const sessionId = last.sessionId;
          // 插话（用户 12-18：补充说明上一步已经可以了，马上交给模型，不用等）：模型还在想这一步（没在动手）就打断它，
          // 带上这句马上重来；在点、在打字的那一步不打断，做完下一步就带上（dsh 的 steer）。打断用 session/cancel，
          // 紧接着把这句排进去：dsh 在停下的这一轮结束后马上开下一轮（停下时到的消息排到下一轮并叫醒）。
          // 打断的是哪一轮（cut）：那一轮的 turn/end 不算这件事结束；不知道第几轮、用户按过停止的不打断。
          // 只是补充（12-20：「然后跟他说一句……」也把想了一半的那一步打断重来，白等）：不打断，用 steer 交，这一步想完、做完，
          // 下一步开始前模型就看到。是补充还是改口一律问决策模型（addOnGate），改口、拿不准、没回照旧打断重想。
          // 说的时候插过的半句是整句的开头也要问：「给张三发你好，不对，发给李四」前面的字一个没变，后面推翻了（复审 r5 1）。
          const entry = last;
          steeredIn(entry); // 发出去之前就记上
          const turn = entry.turn;
          let restart = entry.thinking === true && turn !== undefined && !entry.stopped;
          if (restart) {
            // 上面插话之前已经问过（verdict）；没问的（撤回判断没及时回来）这时问
            const addOn = judgedAbout ? verdict : await addOnOf(entry, text);
            if ((addOn === "add" || addOn === "ask") && !entry.stopped && last === entry && entry.running === true) {
              restart = false;
              log(`quick: steer ${sessionId}: the new words only add on, handed over before the next step`);
            } else restart = entry.thinking === true && entry.turn === turn && !entry.stopped;
          }
          const requestId = one === null ? id : joinId(entry, restart ? "c" : "a", id);
          guessOf(id).put = { entry, ids: [requestId], text, cut: restart };
          const undo = () => {
            entry.cut?.delete(turn);
            entry.ids = (entry.ids ?? []).filter((x) => x !== requestId);
            onRestart(sessionId, false);
            // 被打断的那一轮已经结束、放过去了：这件事就到这儿结束，不再等一轮不会来的（复审 b2771d37 阻断 2）
            if (entry.carried?.turn === turn) entry.release?.(entry.carried.ended);
          };
          if (restart) {
            entry.ids = [...(entry.ids ?? []), requestId];
            entry.cut = entry.cut ?? new Set();
            entry.cut.add(turn);
            onRestart(sessionId, true); // 指针不在被打断的那一轮结束时说「停下了」
            log(`quick: steer ${sessionId}: the model was still thinking, so it starts over with the new words`);
            try {
              await call(peer, "session/cancel", { request: { sessionId } }, life.signal);
            } catch (error) {
              undo();
              restart = false;
              guessOf(id).put.cut = false;
              log(`quick: steer ${sessionId}: could not stop the step (${error?.message ?? error}), steering as usual`);
            }
          }
          // 打断的这一会儿用户按了停止：插话那句不再排进去，不然停下了又开一轮（复审 b2771d37 后续 7）
          if (restart && entry.stopped) {
            undo();
            log(`quick: steer ${sessionId}: stopped while the step was being cut; the new words are not sent`);
            await status(id, "failed", { error: "停下了" });
            return;
          }
          try {
            await call(peer, "session/prompt", { request: { requestId, sessionId, mode: restart ? "queue" : "steer", content } }, life.signal);
            if (restart && one !== null) {
              entry.promptId = requestId; // 现在跑着的是这句开的那一轮（重启、停下时按它认）
              saveOpen();
            }
          } catch (error) {
            // 打断了却没交上：那一轮照常结束（报「停下了」），框不会一直等一轮不会来的（复审后续 4）
            if (restart) undo();
            throw error;
          }
          last.asks = [...last.asks, text];
          // 加上插进来的这句，这件事要哪种结果（只剩收尾时新的一句能不能不当插话看它，wrapsUp）
          judgeKind(entry, asksSaid(entry));
          // 正在做的一批在下一个会改东西的动作前停下，模型马上看到这句（N2，index.js 记着、lib/run.js 每步前看）
          if (!answeredFirst) onNewWords(sessionId);
          route(sessionId, `quick: route ${id}: steer`);
          await status(id, "steered", { text, session: sessionId });
          await handedTo(id, null, text, stops ? entry : null, !stopCheck);
          return;
        }
        stages?.routed(id, "L3", known);
        // 问过「改哪一份」又回到电脑上的：说着话时这个号已经交过一次，dsh 会当重复的不做，换一个
        const rid = req.deskOver ? `${id}~d` : id;
        const opened = await openTurn(peer, rid, content, follow, undefined, known);
        stages?.session(id, opened.sessionId);
        route(opened.sessionId, `quick: route ${id}: model${handOver ? ` (handed over: ${handOver})` : ""}`);
        mark(id, "start");
        if (timing && !timeOf(id).how) timeOf(id).how = "whole";
        const sessionId = opened.sessionId;
        follow = opened.follow;
        const entry = { requestId: id, sessionId, running: true, endedAt: 0, asks: [...(follow ? last.asks : []), text], reply: "", latest: follow ? last.reply ?? "" : "", ids: [], cut: new Set(), thinking: false, turn: undefined, stopped: false, prev: before(last), promptId: rid };
        last = entry;
        saveOpen();
        judgeKind(entry, text, whole);
        // 宿主直接做时已经回过 started（同一个会话）：不再回
        if (!startedIn || startedIn !== sessionId) await status(id, "started", { text, session: sessionId, ...(follow ? { follow: true } : {}) });
        watch(sessionId, rid, entry, id);
        await handedTo(id, entry, text);
      });
    } catch (error) {
      closeOpen(id); // 没交出去：说到一半出的指针收起来
      await dropEarly(guesses.get(id), "not handed over");
      if (life.signal.aborted) return;
      if (error?.name === "HearPreparing") {
        waitedModel = true;
        await status(id, "failed", { error: error.message });
        return;
      }
      // 语音哪一路都用不了（拿不到流式识别的 key、经知识库的那一路也没有、本机没有模型）：输入框安静地收起，
      // 不出解释（voiceOff：一阵子不再录音）
      if (error?.name === "HearOff") {
        log(`quick: ${id}: no way to hear it`);
        await status(id, "failed", { error: error.say || "", voiceOff: true, ...(error.ms > 0 ? { voiceOffMs: Math.round(error.ms) } : {}) });
        return;
      }
      log(`quick: ${id}: ${error?.message ?? error}`);
      await status(id, "failed", { error: `没交给 Qiao：${clip(error?.message ?? error, 200)}` });
    }
  }

  async function loop() {
    while (!life.signal.aborted) {
      try {
        const response = await fetchImpl(`${api}/next`, { headers: auth, signal: life.signal });
        if (response.status === 204) continue;
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        take(await response.json());
      } catch (error) {
        if (life.signal.aborted) return;
        log(`quick: poll: ${error?.message ?? error}`);
        await new Promise((resolve) => timers.setTimeout(resolve, RETRY_MS));
      }
    }
  }

  /** 壳交来的一条（或连续听时 lib/realtime.js 交来的一整句）：停止、提问答案、半句马上办，整句排队。 */
  function take(req) {
    if (!req || typeof req !== "object") return;
    req.arrivedAt = now(); // 收到的时候（估按下的时候用）
    // 输入框收起来了
    if (req.closed === true) {
      forgetHeld();
      return;
    }
    // 说到一半的：不排队，马上猜（排在整句后面就没用了）
    // 停止按钮：不排队，马上停（排在别的后面就晚了）
    if (req?.stop === true) {
      // back：松开后马上按的 Esc，撤回这一句（放回输入框）；不然是停止按钮
      if (req.back === true && req.id) {
        forgetHeld();
        void takeBack(String(req.id), true);
      }
      else void stopRunning(String(req.id ?? ""));
      return;
    }
    // 输入框上点的提问答案：不排队
    if (req?.answer && typeof req.answer === "object") {
      // 输入框上点了「继续」（暂停了的那件，定稿 §5）：排在别的后面接着做
      if (req.answer.resume === true && req.id) {
        const rid = String(req.id);
        chain = chain.then(() => resumePaused(rid)).catch(() => {});
        return;
      }
      answerFromBox(req);
      return;
    }
    heardAt = now();
    if (req?.partial === true) {
      void guess(req);
      return;
    }
    // 整句：作废还没回来的猜测（排队之前就记上；还没有记录也记一条：它的 partial 可能排在整句后面才到）
    if (req?.id) {
      const g = guessOf(String(req.id));
      g.final = true;
      if (req.fill === true || !(req.text || req.audio)) g.halt?.(true); // 没有整句了：照听到的停
      // Esc 放回输入框、没有字也没有录音：先判断的那次不用了，马上取消（不等排队）
      if (req.fill === true || !(req.text || req.audio)) dropPre(g, req.fill === true ? "put back in the box" : "nothing to hand over");
      // 交出去了（Esc 放回输入框的不算）：输入法语音说着话时在后台开的马上调到前面（不等整句判断：判断要开别的，
      // 等这些调完再开，开的在最前面）
      if (req.fill !== true && (req.text || req.audio)) {
        g.sentIn = true;
        void frontBehind(g);
      }
      // 整句来了（交出去、Esc 放回都算）：输入框不再要键盘，说到一半开始的这一轮等着调前台、按键的等调完前台，最多再等一会儿
      if (g.entry?.listening && (req.fill === true || req.text || req.audio)) listen?.handed?.(g.entry.sessionId, g.fronting);
    }
    // 要交的整句一句一个号（B 路动手前看后面来没来新的一句，复审 M1）；Esc 放回输入框的不算
    if (req?.id && req.fill !== true && (req.text || req.audio)) {
      req.wholeSeq = ++wholeSeq;
      if (req.audio) talkAudio = req.talk === true;
      seqOf.set(String(req.id), req.wholeSeq);
      askHalt(String(req.id), req, guessOf(String(req.id)));
      while (seqOf.size > 64) seqOf.delete(seqOf.keys().next().value);
    }
    // 连续听的整句：先问是不是对助手说的（排队之前就问），判成旁人的话、还没说出要什么的，不停下宿主正在做的、不算新的一句。
    // 说着的字还没转出来的（audio）不知道说了什么，照旧马上停
    const asked = req?.talk === true && req.id && req.fill !== true && typeof req.text === "string" && req.text.trim()
      ? withTurn(String(req.id), () => askAway(String(req.id), req.text.trim(), req.voice))
      : null;
    if (req?.talk !== true && req?.id && req.fill !== true && (req.text || req.audio)) forgetChat(); // 打字、按住说话：就是在用 Qiao
    if (asked) {
      if (req.voice !== "other") heardOne(String(req.id), req.text.trim());
      req.awayAsked = asked; // 排队的这一会儿上一件变了也用这次的（说的时候就是这个情况）
      const id = String(req.id);
      const words = req.text.trim();
      const host = last;
      if (host?.running === true && host.newWords && !host.stopped && host.requestId !== id) req.still = withTurn(id, () => Promise.resolve().then(() => stillGate?.((host.asks ?? []).at(-1) ?? "", words, life.signal)).catch(() => null));
      // 宿主正在直接做、这句很短：同时问是不是叫停，说是就马上停下（不等上面那一题，判成旁人的也停）；结果给 work 用
      if (host?.running === true && host.newWords && !host.stopped && host.requestId !== id && typeof dropGate === "function" && [...words.replace(MARKS, "")].length <= STOP_SAID_MAX) {
        req.hostStop ??= within(withTurn(id, () => Promise.resolve().then(() => dropGate(words, life.signal, (host.asks ?? []).join("；")))), DROP_WAIT_MS);
        void req.hostStop.then((drop) => { if (drop === true) newWordsIn(req, true); });
      }
      const ends = req.hostStop ? within(req.hostStop, HOST_CUT_MS) : null; // 和下面那一问一起到点，不多等
      void within(asked.p, HOST_CUT_MS).then(async (v) => {
        if (v?.mistook === true) void mistook(); // 宿主正在直接做的，不等排队，马上停
        if ((v?.verdict ?? "go") !== "go") return;
        // 说的是不用听了、只收回这句：手上这件照做
        if (ends && ["end", "back"].includes(await ends)) return;
        newWordsIn(req);
      });
    } else newWordsIn(req);
    // 说完了（整句的录音到了）
    if (req?.id && req.audio) mark(String(req.id), "said", req.arrivedAt);
    if (req?.id && req.fill !== true && (req.text || req.audio)) {
      const id = String(req.id);
      stages?.said(id, req.arrivedAt);
      // 怎么来的、几个字；录音的字数等识别完再补（work）。micMs：按下 → 开始录
      stages?.input?.(id, { from: req.talk === true ? "talk" : req.held === true ? "hold" : req.audio ? "clip" : "text", chars: req.audio ? undefined : [...String(req.text)].length });
      if (!req.audio && req.talk !== true) says?.said(id, String(req.text));
      if (Number.isFinite(Number(req.micMs)) && Number(req.micMs) > 0) stages?.asr?.(id, { mic: Number(req.micMs) });
    }
    // 一条条来：后一句要看前一句开没开会话（插话还是新建）
    chain = chain.then(() => handle(req));
  }

  /**
   * 要交的一整句真的来了（连续听的：判过是对助手说的）：记下它是最新的一句，停下宿主正在直接做的上一句
   * （只是接着往下说的，先让它做完，HOST_FINISH_MS）。stop：判成叫停，马上停。
   */
  function newWordsIn(req, stop = false) {
    if (life.signal.aborted || req?.over) return; // 这句已经处理完了：迟到的判断不再停别的
    if (req?.wholeSeq) newestSeq = Math.max(newestSeq, req.wholeSeq);
    // 宿主正在直接做上一句（B 路、直通）、又来了一句要交的话（插话）：马上停下它（不排在它后面等），
    // 上一句连同做到哪交给大模型，这句排在后面照插话交（placeDirect）。Esc 放回输入框的不算。
    const doing = last;
    if (doing?.running === true && doing.newWords && !doing.stopped && req?.fill !== true && (req?.text || req?.audio) && String(req?.id ?? "") !== doing.requestId && !(seqOf.get(doing.requestId) > (req?.wholeSeq ?? Infinity))) {
      const cut = () => {
        if (doing.running !== true || doing.stopped || last !== doing || doing.newWords.signal.aborted || life.signal.aborted) return;
        log(`quick: ${req.id}: new words while the host is doing ${doing.requestId}, stopping it to hand both to the model`);
        doing.newWords.abort();
      };
      if (stop || !req.still) return cut();
      void within(req.still, HOST_CUT_MS).then((still) => {
        if (still !== true) return cut();
        log(`quick: ${req.id}: new words while the host is doing ${doing.requestId}, still wanted: letting it finish`);
        timers.setTimeout(cut, HOST_FINISH_MS)?.unref?.();
      });
    }
  }

  // 刚起来（Qiao 换账号、重新登录后会带着新的环境变量重启 dsh）：输入框先前因为没有识别手段锁着的麦克风放开
  void status("", "voice-on");
  if (one !== null) chain = chain.then(restore).catch((error) => { if (!life.signal.aborted) log(`quick: restore: ${error?.message ?? error}`); });
  void loop();
  void desk?.restore();
  return {
    /**
     * 连续听时流式识别听出来的（lib/realtime.js），和壳交来的一样处理：说完的一整句 `{ id, text, said: true, talk: true, ask? }`
     * （说「停」也是这样交，撤回判断照常）；说着的半句 `{ id, partial: true, said: true, talk: true, text }`、作废 `{ id, partial: true, drop: true }`。
     */
    hand(req) {
      if (!life.signal.aborted) take(req);
    },
    /** 流式识别那边报声音停了多久（lib/realtime.js silence）：停够了、字定了就先判断这句（见 silence）。talk：连续听的一句，不是按住说话。 */
    silence(id, ms, text, { talk = false } = {}) {
      if (!life.signal.aborted) silence(String(id ?? ""), Number(ms), text, talk);
    },
    /** 回报给输入框（连续听时听到的字、交出去的那句、退回本机听）。 */
    tell: (id, phase, extra = {}) => (life.signal.aborted ? Promise.resolve() : status(id, phase, extra)),
    /**
     * 输入框上现在正问着的提问 id（最近那件快捷输入在做、它的提问里最新的那个，气泡上显示的就是它；没有回 ""）：
     * 连续听流式识别听出来的一句话开始说时记下，交的时候当 req.ask 带上（和本机切句时页面记的 micAsk 一样）。
     */
    openAsk() {
      const open = last?.running === true ? [...asks.values()].filter((a) => a.sessionId === last.sessionId) : [];
      return open.at(-1)?.id ?? (desk?.openAsk() || "");
    },
    /** 别的路听出来的字（lib/realtime.js）：和本机识别一样按名字修（hearing.named），「可能是」记下，交的时候附上。回修过的字。 */
    nameHeard(text) {
      let heard = { text: String(text ?? "") };
      try {
        if (typeof hearing?.named === "function") heard = hearing.named(heard) ?? heard;
      } catch {
        // 修不了用原来的
      }
      keepHint(heard);
      return String(heard.text ?? text);
    },
    /** 说的是 Qiao 自己的换成 Qiao（见 ownName）。 */
    ownName,
    /** 没在做、没在听、没有排着的（固定会话趁这时收旧的）。 */
    idle() {
      if (last?.running === true || pending || inflight.size > 0 || asks.size > 0 || hearingPartial || now() - heardAt < LISTEN_QUIET_MS) return false;
      return !(last?.sessionId && backgroundIn(last.sessionId));
    },
    /** 换一个固定会话：排在已经说了的话后面，建一个新的交给 join（回 false 是不换了，新建的收掉）。 */
    swap(join) {
      const run = chain.then(() => withPeer(async (peer) => {
        if (life.signal.aborted) return;
        const sessionId = await newSession(peer);
        if (!sessionId) return;
        if (await join(sessionId)) await call(peer, "session/rename", { request: { sessionId, title: PROJECT_TITLE } }, life.signal).catch(() => {});
        else await Promise.resolve().then(() => direct?.discard?.(sessionId)).catch(() => {});
      }));
      chain = run.catch(() => {});
      return run;
    },
    /** 最近一条快捷输入的会话 id（开发日志看它是不是无痕）。 */
    lastSession: () => last?.sessionId ?? null,
    /** 这个请求 id 是不是输入框发的（dsh 事件里用户消息的 source.rpcId）。 */
    fromBox(rpcId) {
      return rpcId !== undefined && rpcId !== null && sentIds.has(String(rpcId));
    },
    stop() {
      desk?.dispose();
      life.abort();
      nextPartial = null;
      // 还在听的：放开挂着的操作（不做），这一轮能结束
      for (const g of guesses.values()) if (g.entry?.listening) { g.entry.listening = false; listen?.end(g.entry.sessionId, null); }
      hearing?.dispose?.();
      // 尽力而为：不等，也不带已经取消的 signal
      // 后台还在做、输入框留着停止按钮的：收起来（插件没了，按了也没人停，不让它卡着）
      for (const [sid, id] of bgBoxes) {
        void Promise.resolve()
          .then(() => fetchImpl(`${api}/status`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ id, phase: "background-end", session: sid }) }))
          .catch(() => {});
      }
      bgBoxes.clear();
      for (const id of inflight) {
        void Promise.resolve()
          .then(() => fetchImpl(`${api}/status`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ id, phase: "failed", error: "Qiao 刚重新加载，再说一次" }) }))
          .catch(() => {});
      }
    },
    /** dsh 的 user-questions/request waterfall：这件快捷输入的提问也出在输入框上（见 ask） */
    ask,
    /** dsh 的 approval/request waterfall：这件快捷输入里执行命令要同意的，也出在输入框上（见 approve） */
    approve,
    /** index.js 的 session/event 里的工具调用（见 noteCall） */
    noteCall,
    /**
     * desktop 做到一半要用户自己动一下手（系统确认框要用户点「允许」）：输入框上显示一句，只给正在做的这件。
     * text 空：用户动完了、接着做，输入框换回原来那句（壳也不再把 Esc 当成停下，见 quick.go）。
     */
    notice(sessionId, text) {
      const entry = last;
      if (entry?.running !== true || !sessionId || entry.sessionId !== String(sessionId)) return;
      void status(entry.requestId, "notice", text ? { text: clip(String(text), 120) } : {});
    },
    /** index.js：这个会话后台在做的连续操作结束了（做完、停下都算；见 backgroundEnded） */
    backgroundEnded,
    /** 测试用：等手上的都处理完 */
    settled: () => chain,
  };
}
