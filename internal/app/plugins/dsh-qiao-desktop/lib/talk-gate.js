/**
 * 快捷输入框开着一直在听（用户 12-18：打开快捷输入以后不用一直按着）：听到的每一段话先由决策模型（lib/decide.js）判断怎么处理，
 * 有用的才交给大模型（用户 12-18：语气词、和别人说的话不交）。只删不改：交出去的是原话，前面攒着的几段一起带上。
 *
 * - 交给助手：对助手说的、带着能用的信息（新的要求、补充、改口、回答提问）；
 * - 先攒着：像是对助手说、但还没有能用的信息（语气词、半句、想一想）：等下一段有用的一起交；
 * - 不是对助手说的：和旁边的人说话、打电话、视频和电视的声音、自言自语：丢掉；
 * - 停下：让正在做的停下（只在助手做事时问）。
 * 拿不准都不交（先攒着）；决策模型没回：没在做事时照旧交（和按住说话一样），在做事时攒着。
 */
import { tunable } from "./tuning.js";
import { choiceOf } from "./decide.js";

export const GO = "交给助手";
export const HOLD = "先攒着";
export const AWAY = "不是对助手说的";
export const STOP = "停下";

/** 交出去要的置信度：低于它先攒着（等下一段）。 */
export let TALK_GO_MIN = 0.6;
tunable("talk.go", TALK_GO_MIN, [0.5, 0.9], (v) => { TALK_GO_MIN = v; });
/** 停下要的置信度：停错了要用户重说一遍，宁可不停。 */
export const TALK_STOP_MIN = 0.85;
/** 丢掉要的置信度：不到就先攒着（下一段有用时一起交，大模型自己分得清）。 */
export let TALK_AWAY_MIN = 0.7;
tunable("talk.away", TALK_AWAY_MIN, [0.6, 0.95], (v) => { TALK_AWAY_MIN = v; });
/** 攒着的话多久以内的才跟着下一段交。 */
export const HELD_MS = 30_000;

const MAX = 300;

const INSTRUCTIONS = [
  "Qiao 的快捷输入框开着，麦克风一直在听，用户不用按键就能对电脑上的助手说话。下面 said 是刚听到的一段（语音转的字，可能有同音错字），before 是前面听到、还没交给助手的几段。",
  "判断这一段怎么处理：交给助手、先攒着、不是对助手说的，或者（助手在做事时）停下。",
  "交给助手：是对助手说的，而且带着能用的信息——要做的事、要找的人或内容、补充、改口、纠正，或者回答助手正在问的问题（问题在 asking 里；「好」「对」「第一个」「发吧」回答了提问也算）。和前面攒着的连起来才完整的，也交。",
  "先攒着：像是对助手说的，但还没有能用的信息——语气词（嗯、啊、那个）、刚开个头的半句（只说了「打开」「搜一下」「给」，还没说对什么、给谁）、在想（让我想想、等我看看）、没有提问时的附和（对、好的、嗯嗯）。",
  "不是对助手说的：和旁边的人说话、打电话、跟家人同事搭话、视频电视里的声音、念别处的文字、和助手要做的事无关的自言自语（比如抱怨、感叹）。说到电脑上的事但明显是在跟别人说（「你帮我看一下」「待会儿发你」），也算。",
  "关闭、关掉、退出、最小化某个软件、窗口、标签页，停止播放、停止录屏，都是新的一件事，不算停下，算交给助手，哪怕正在做的就是这个软件里的事。让助手别再听了（不用听了、别听了）说的是话筒，不是手上的事，也算交给助手；算了、不用了还是停下。",
  "停下：让助手正在做的这件事停下或取消（停、停一下、别弄了、算了不用了、先别动）。只是改要求、改发给谁的，不算停下，算交给助手。只听到一个还没说完的开头（「别」「不」「不要」「退」「关」「关掉」，后面多半还有要说的东西），也不算停下，先攒着。",
].join("\n");

/** 「没说完」要的把握。判错了只是多等一小会儿再交，不丢话，门槛可以低。 */
export let UNFINISHED_MIN = 0.35;
tunable("talk.unfinished", UNFINISHED_MIN, [0.2, 0.95], (v) => { UNFINISHED_MIN = v; });
const CUT = "没说完";
/** 用户停顿了一下、被切下来的这句说完了没有（用户 12-23：一句话被切成两半）。没有字回 null。 */
export function finishedQuestion(said) {
  const text = String(said ?? "").trim();
  if (!text) return null;
  return {
    state: { said: text.slice(-MAX) },
    questions: { finished: {
      type: "choice",
      instructions: "said 是用户对电脑说的一段话（语音转的字，句末的标点是自动加的，不算数）。用户停顿了一下，这段话就被切下来了，后面可能还有。只看话说到哪：这句话说完整了没有？话短、省掉了东西（「下一个」「那个关了」「要第二个」）但意思成句的，是说完了。",
      criteria: { 说完了: "是完整的一句，可以照着做、照着答", [CUT]: "话断在半中间：停在「一个」「那个」「把」「给」「到」「的」「写」这类后面，明显还缺要说的东西" },
    } },
  };
}
/** 回答 → 是不是没说完；没回、读不出当说完了。 */
export function unfinishedVerdict(result) {
  const a = result?.answers?.finished;
  const p = a?.probabilities?.[CUT];
  if (typeof p === "number") return p >= UNFINISHED_MIN;
  const { choice, confidence } = choiceOf(a);
  return choice === CUT && confidence >= UNFINISHED_MIN;
}


/**
 * 决策模型的问题。
 * @param said - 刚听到的一段。
 * @param context - `{ doing: 助手在做的事（用户之前说的话，没在做事时空）, asking: 助手正在问的问题, before: 攒着的几段 }`。
 * @returns `{ state, questions }`；没说话回 null。
 */
export function talkQuestion(said, { doing = "", asking = "", before = [] } = {}) {
  const text = String(said ?? "").trim();
  if (!text) return null;
  const running = Boolean(String(doing ?? "").trim());
  const criteria = {
    [GO]: "对助手说的，带着能用的信息（要求、补充、改口、回答提问）",
    [HOLD]: "像是对助手说，但还没有能用的信息（语气词、只说了「打开」「搜一下」还没说对什么、在想、没有提问时的附和）",
    [AWAY]: "不是对助手说的（和别人说话、打电话、视频电视的声音、无关的自言自语）",
  };
  if (running) criteria[STOP] = "让助手正在做的事停下或取消";
  return {
    state: {
      task: running ? "助手正在电脑上做用户交代的事，用户这时又说了一段话。" : "快捷输入框刚打开（或刚做完上一件事），助手还没在做事；用户这时说了一段话。",
      ...(running ? { doing: String(doing).slice(0, MAX) } : {}),
      ...(String(asking ?? "").trim() ? { asking: String(asking).slice(0, MAX) } : {}),
      ...(before.length ? { before: before.map((b) => String(b).slice(0, 120)).slice(-4) } : {}),
      said: text.slice(0, MAX),
    },
    questions: { talk: { type: "choice", instructions: INSTRUCTIONS, criteria } },
  };
}

/**
 * 决策模型的回答 → "go" | "hold" | "away" | "stop"。
 * 读不出（没回、出错）：没在做事时 "go"（和按住说话一样交出去），在做事时 "hold"。
 */
export function talkVerdict(result, { running = false } = {}) {
  const { choice, confidence } = choiceOf(result?.answers?.talk);
  if (typeof choice !== "string" || typeof confidence !== "number") return running ? "hold" : "go";
  if (choice === GO) return confidence >= TALK_GO_MIN ? "go" : "hold";
  if (choice === STOP) return running && confidence >= TALK_STOP_MIN ? "stop" : "hold";
  if (choice === AWAY) return confidence >= TALK_AWAY_MIN ? "away" : "hold";
  return "hold";
}

/**
 * 说完的整句最后是不是又说了不用做（用户 12-18：按住快捷键时按 Esc 不顺手，说「算了」「先别做」整句就不交）。
 * 只看整句：发出去的内容里本来就有「算了」「不要了」（「给他回：算了没关系」）的照做；说了「算了」又改成别的（「算了还是发后天吧」）照做。
 * 拿不准都照做（不做了要用户重说一遍，宁可不撤）。
 */
export const KEEP = "照做";
export const DROP = "不做了";
/** 撤回要的置信度。 */
export const DROP_MIN = 0.85;
/** 叫停不够 DROP_MIN 时，别的哪样到这么多才算它；都没有就还是叫停。 */
const ELSE_MIN = 0.1;
/** 手上没事时，「不用听了」自己到这么多才关话筒。 */
export const END_MIN = 0.7;
/** 刚停下一件、输入框上还列着更早暂停的那件：说的是暂停的那件不要了。 */
export const DROP_PAUSED = "暂停的那件不要了";
/** 这时单说停的：说的还是刚停下的那件，暂停的留着。 */
export const STOP_ONLY = "只是叫停";
/** 只收回这一句（手上有事时才有）：说了要加、要改的又说算了，正在做的接着做。 */
export const TAKE = "这句不算";
/** 不用再听了（收起快捷输入）。用户 12-22：连着听时说「停下 2048」只停手上的事，话筒不关。 */
export const END = "不用听了";
/** 一句话说了两样：不用再听了，又有事要做（「不用听了，打开音乐放首歌」）：话筒关，整句照常交出去。 */
export const END_DO = "不用听了，但有事要做";
/** 这样的整句交出去时附的一句：不用听了那半宿主已经办了。 */
export const MIC_OFF_NOTE = "话里让 Qiao 不用再听他说话的那部分已经办好，麦克风关了，不用管；只做这句里其余的事。";
/** 关掉、退出、最小化某个软件或窗口：是一条新的操作，不是叫停（用户 12-22：说关闭、退出飞书，快捷输入自己退了）。 */
export const OPERATE = "对软件或窗口的新操作";

const OPERATE_TEXT = `${OPERATE}：让电脑对软件、窗口、标签页、正在放或正在录的东西做一下（关闭、关掉、退出、最小化某个软件或窗口，关掉这个视频、关掉这个标签页，停止播放、停止录屏）。说的是电脑上的东西就是这个。`;
/** 手上有事时不说这一句：「把那个也发过去，算了不用了」收回的是刚说的，不是手上那件（TAKE）。 */
const DROP_LAST = "前面不管说的是什么事（发消息、打开软件、关掉窗口），整句最后落在算了、不用了、不要了上，就是这个。";
const dropInstructions = (running) => [
  "用户按住快捷键对电脑上的助手说了一句话（语音转的字，可能有同音错字），松开就交给助手去做。判断这句话属于哪一种。",
  "不做了：说完要做的事以后，又取消了整件事（算了、不用了、先别做、不要了、等会儿再说、我自己来、没事了），后面没有再说要改成做什么。" + (running ? "" : DROP_LAST),
  OPERATE_TEXT,
  "照做：其余都是。要发出去、写进去的内容里本来就带着「算了」「不要了」「先别急」这类字的（给他回：算了没关系）照做；说了「算了」「不对」又改成别的做法的（算了还是发后天吧）照做；只取消其中一部分、别的还要做的，照做。",
].join("\n");

/** 助手正在做事时（doing）补的一条：这句话是对正在做的那件说的（用户 12-21：说「停」要马上停）。 */
const DROP_DOING = `助手正在做 doing 里的事，这句是做着的时候说的。叫停、取消正在做的整件事（停、停一下、别弄了、算了不用了、先别动、别玩了，或者停下加上这件事的名字），算不做了；只撤掉其中一部分、改要求、改发给谁的，照做；停下之后还说了要做什么（停一下，先做另一件），也是照做。${TAKE}：这句先说了要加上、要改什么，紧接着又把刚说的收回（再加一个什么，算了不用了），正在做的那件没说不做；收回以后换成了别的（算了，还是另一样吧），是要改，照做。说关闭、关掉、退出、最小化某个软件、窗口，是${OPERATE}，哪怕手上正在做的就是这个软件里的事。`;
const END_DOING = [
  `${END}：说的就是让助手别再听他说话了、退出快捷输入（不用听了、别听了、先不说了、关掉话筒、麦克风，退出快捷输入）。不说了、不听了、拜拜说的是说话这件事，不是手上的事。`,
  `不做了和${END}怎么分：看这句让停下的是哪一样。让助手停下「听」（不再听他说话、不再收音），手上的事没说不做，是${END}；让助手停下「做」（手上的事不往下做了），才是不做了。前面有没有先说一句说完了、没有别的事了，都不影响，只看让停下的是听还是做。`,
].join("\n");
const END_BOTH = `${END}：说的就是让助手别再听他说话了、退出快捷输入（不用听了、别听了、先不说了、关掉话筒、麦克风，退出快捷输入）。`;
/** 没在做事时：单独说「停」也是不用听了。 */
const END_IDLE = `${END}：让助手别再听他说话了、退出快捷输入（不用听了、别听了、先不说了、关掉话筒、退出快捷输入）；或者整句只有一个停（停、停下、停一下），别的什么都没说。停后面跟着要做的事（停一下，先做另一件），是照做，不是这个。别玩了、别弄了说的是事情，不是这个。`;
/** 哪种情形都带的一条：和 END、照做怎么分。 */
const END_AND_DO = `${END_DO}：这句里两样都说了——让助手别再听他说话，又说了一件要助手做的事（不用听了，打开计算器；算一下这几个数，然后就别听了），先说哪样都算；要做的可以是新的事，也可以是给手上的事补充、改要求；要做的是关掉、退出某个软件的，也算这一项。少一样就不是：只说别再听，前后带的是说完了、没别的事了、我去忙了、你接着做这类话，还是${END}；没有明说别再听他说话、关话筒、退出快捷输入的，不是这个，开头一个停、后面跟着要做的事（停一下，先做另一件）是照做。不听的是正在放的东西（这一集不听了，放下一集），说的不是助手听他说话，和${END}、${END_DO}都没关系，是照做。`;
/** 手上那件刚停下、刚做完（over）：连说两遍停、说停时正好做完，说的还是它。 */
const DROP_OVER = "助手刚停下或刚做完 just_ended 里的事，用户紧接着说了这句。整句只是叫停（停、停停停、停一下、停下、别弄了，或者停下加上这件事的名字），说的还是那件事，算不做了。停的后面还说了要做什么（停一下，先做另一件），要做的是新说的那件，是照做，不算不做了。";
/** 刚停下的那件之外，还列着一件暂停的（paused）。 */
const DROP_BOTH = [
  "用户按住快捷键对电脑上的助手说了一句短话（语音转的字，可能有同音错字）。助手刚停下 just_ended 里的事，它已经不做了；paused 是更早暂停下来、还没做完的事，还列在输入框上。判断这句话属于哪一种。",
  `${STOP_ONLY}：整句只有叫停的字（停、停停停、停一下、停下、别弄了、别动了，或者停下加上 just_ended 的名字），没有说不用、不要、取消，后面也没有说要做什么。`,
  `${DROP_PAUSED}：说不用了、算了、不要了、不做了、取消，单说这几个字，或者说刚才那个、前面那件、那个不用做了、取消，点名说 paused 的也是。just_ended 早就停了，用不着再取消，说的是还列着的 paused。`,
  OPERATE_TEXT,
  "照做：其余都是，包括说继续、说一件要做的事、停的后面还说了要做什么（停一下，先做另一件）。",
].join("\n");
const DROP_BEFORE = `before 是用户刚说过的上一句，只用来看「退出」「关掉」说的是谁：这句只说退出、关掉，没说是谁，上一句说的是某个软件，就是对那个软件说的，算${OPERATE}。别的时候不看它。`;


/**
 * 决策模型的问题；没说话回 null。
 * @param doing - 助手正在做的事（用户之前说的话）；没在做事时空。
 * @param before - 用户刚说过的上一句（没在做事时才用）：「退出」没说是谁时看它。
 * @param over - doing 那件刚停下或刚做完，不是还在做。
 * @param paused - over 时才用：输入框上还列着的、更早暂停的那件（用户说过的话）。
 */
export function dropQuestion(said, { doing = "", before = "", over = false, paused = "" } = {}) {
  const text = String(said ?? "").trim();
  if (!text) return null;
  const about = Boolean(String(doing ?? "").trim());
  const running = about && !over;
  const prev = running ? "" : String(before ?? "").trim();
  const both = about && over ? String(paused ?? "").trim() : "";
  return {
    state: { ...(about ? { [running ? "doing" : "just_ended"]: String(doing).slice(0, MAX) } : {}), ...(both ? { paused: both.slice(0, MAX) } : {}), ...(prev ? { before: prev.slice(-MAX) } : {}), said: text.slice(0, MAX) },
    questions: {
      drop: {
        type: "choice",
        instructions: [both ? DROP_BOTH : dropInstructions(running), ...(running ? [DROP_DOING, END_DOING] : [...(both ? [END_BOTH] : about ? [DROP_OVER, END_DOING] : [END_IDLE]), ...(prev ? [DROP_BEFORE] : [])]), END_AND_DO].join("\n"),
        criteria: {
          [KEEP]: `照这句去做（包括内容里本来就带「算了」这类字、取消后又改成别的做法）`,
          ...(running ? { [TAKE]: "这句里刚说的要加、要改的又不要了，也没换成别的，正在做的事照旧做" } : {}),
          ...(both ? { [STOP_ONLY]: "只有停、停下、别弄了这类字" } : { [DROP]: running ? "把正在做的整件事停下、取消，后面没说要做别的" : about ? "整句只是叫停，或者最后把整件事取消了" : "最后把整件事取消了，不用做" }),
          ...(both ? { [DROP_PAUSED]: "不用了、算了、不要了、取消" } : {}),
          [END]: about ? "让停下的是听：不用再听他说话了、关话筒、退出快捷输入，没说手上的事不做" : "不用再听他说话了、退出快捷输入，或者整句只有一个停",
          [END_DO]: "既让助手别再听他说话，又说了要它做的事",
          [OPERATE]: "关掉、退出、最小化某个软件、窗口、标签页，停止播放、停止录屏",
        },
      },
    },
  };
}

/**
 * 决策模型的回答 → true（撤回、叫停，不做）/ "back"（只是这句不算，手上的照做）/ "end"（不用听了：手上的事不动，听完这句就不听了）
 * / "end-do"（不用听了，还说了要做的事：话筒关，这句照常交）/ false（照做：读不出、拿不准都是）。
 * "end-do" 要 END_DO 和 END 加起来到 END_MIN：两样都是关话筒，分不清后面有没有事时照交，不把要做的事吞掉。
 * 叫停自己要够 DROP_MIN（真说停的几乎都是 1）：和别的加起来才够的，按「不用听了」「这句不算」里大的那样，手上的事不停——
 * 停错了要重来，话筒关错了再按一下就行。
 * idle：手上没事（刚停下、刚做完、只列着暂停的也是）：没有要护着的事，话筒却不能关错，「不用听了」自己到 END_MIN 才算；
 * 分不清的只是这句不做。回 "paused"：暂停的那件不要了（DROP_PAUSED）。
 * 列着的暂停那件拿掉了就找不回来：DROP_PAUSED、只列着它（listed）时的 DROP 自己够 DROP_MIN 才算，不够只是这句不算。
 */
export function dropVerdict(result, { idle = false, listed = false } = {}) {
  const { choice, confidence } = choiceOf(result?.answers?.drop);
  if (typeof choice !== "string" || typeof confidence !== "number") return false;
  const p = result.answers.drop.probabilities ?? { [choice]: confidence };
  const [take, end, endDo] = [TAKE, END, END_DO].map((k) => Number(p[k]) || 0);
  // 几样「不往下做」合起来够才算
  if (![DROP, STOP_ONLY, END, TAKE, DROP_PAUSED].includes(choice) || [DROP, STOP_ONLY, END, TAKE, DROP_PAUSED].reduce((n, k) => n + (Number(p[k]) || 0), 0) < DROP_MIN) return endDo > 0 && endDo + end >= END_MIN ? "end-do" : false;
  if (choice === DROP_PAUSED) return confidence >= DROP_MIN ? "paused" : "back";
  if (listed && choice === DROP && confidence < DROP_MIN) return "back";
  if (idle) return choice === DROP || choice === STOP_ONLY ? true : choice === END && confidence >= END_MIN ? "end" : "back";
  if (choice === DROP && (confidence >= DROP_MIN || Math.max(take, end) < ELSE_MIN)) return true;
  return take > end ? "back" : "end";
}

/**
 * 连续听的整句是不是对助手说的（用户 12-22：旁边同事说的话也被当成要求做了）。半句阶段那一题（talkQuestion）只管要不要提前动手，
 * 拿不准先攒着；整句到了还要再判一次，方向相反：拿不准都照旧交（宁可偶尔多做一句，不能把用户的话吞掉）。
 */
export const TO_ME = "对助手说的";
export const EMPTY = "没有能用的信息";
/**
 * 丢掉、攒着要的置信度：不到就照旧交。对照集（12-22，自己写的 389 句 × 3）：0.8 时照着改过题目的那几份用户的话没丢、旁人的话拦住 86%；
 * 题目定了才跑的那份（80 句）用户的话丢 2.5%（只说「恭喜老周升职」「谢谢王姐」这种，看字分不清）、旁人的话拦住 85%。
 * 0.7 多拦几个点，但那份里用户的话丢到 4.9%。
 */
export let WHOLE_AWAY_MIN = 0.8;
tunable("whole.away", WHOLE_AWAY_MIN, [0.7, 0.95], (v) => { WHOLE_AWAY_MIN = v; });
export let WHOLE_HOLD_MIN = 0.7;
tunable("whole.hold", WHOLE_HOLD_MIN, [0.6, 0.95], (v) => { WHOLE_HOLD_MIN = v; });

const WHOLE_INSTRUCTIONS = [
  "电脑上的助手开着麦克风一直在听，用户不用按键就能对它说话；旁边的人说话、用户和旁边的人说话、打电话、视频的声音也会被听进来。said 是刚听到的一整句（语音转的字，可能有同音错字）。判断它是不是对助手说的。",
  "对助手说的：要助手做的事（开应用、找东西、写东西、买东西、调电脑）；让助手去联系别人（助手会替用户发消息：告诉谁什么、问谁什么、催谁、约谁、祝谁、谢谁、叫谁做什么，话里提到的那个人不在旁边）；问助手的问题（天气、时间、消息、百科知识、怎么做、推荐什么、比较两样东西、问屏幕上或文件里的内容），有没有人找我、谁发了消息、快递到了没这类查得到的；跟助手打招呼；一句完整、别人不用知道前因后果就能回答的问题多半是问助手的；说电脑的屏幕、声音、字、正在放的歌哪里不合适，是要助手去调；对刚做完或正在做的事补充、改口、提要求、追问、叫停。",
  "不是对助手说的：和人聊天、寒暄、开玩笑、吐槽、讲别人的事或自己的经历；问对方本人的事（吃了没、几点走、要不要一起）；问只有在场的人才答得上来的事（我该点几号、谁来了没有）；叫旁边的人做助手做不了的事（过来、带杯水、看一下我这边）；跟店员点餐；打电话；会议上的讨论；广播、视频里的声音；拿字面逗乐的怪问题：「有甲、有乙，怎么没有丙」「为什么要上班呢」这类，说的人不是真想查答案。",
  "没有能用的信息：只有语气词（嗯、啊、呃）、在想、刚开了个头还没说要什么的半句，而且没有在回答提问。",
];
/** 有 asking / doing / previous_requests 时各加一行；没有的不写（对照集：写了用不上的反而多放过旁人的话）。 */
const WHOLE_ASKING = "有 asking 时助手正等用户回答：能当作对 asking 的回答的（同意、不同意、选哪个、都可以），再短也是对助手说的。";
const WHOLE_DOING = "有 doing 时助手正在做 doing 里的事：短短的同意、催促、方向、叫停、挑剔、改要求，给这件事补一点情况的（那个人叫什么、时间地点、尺码、哪些不用管），都是对助手说的；和 doing 说到同一样东西、但明显是在跟旁边的人聊的（说「你」指的是旁边的人、讲自己的经历），不是。";
const WHOLE_PREV = "有 previous_requests 时那是用户刚让助手做完的事、previous_result 是助手的回复：接着它追问、回答它、换一个的，是对助手说的。";
/**
 * 在跟别人聊（用户 12-22：跟人说话时忘了还在听，也当成指令做了）：单看一句分不清（「那你改亮一点」），头一句判错了后面跟着错，
 * 所以把刚才听到的几句原话（不管当时判成什么）一起给模型，同一次再问一题「这一段是在跟人聊还是在用电脑」。
 */
export const SCENE_CHAT = "在和人说话";
export const SCENE_USE = "在让电脑做事";
export const SCENE_UNSURE = "听不出来";
/** 算在跟别人聊要的置信度。 */
export let SCENE_MIN = 0.5;
tunable("scene", SCENE_MIN, [0.4, 0.9], (v) => { SCENE_MIN = v; });
/** 在跟别人聊时，判成对助手说的要这么高才交（对照集里用户在聊天当中说的要求最低 0.82）。 */
export let CHAT_GO_MIN = 0.75;
tunable("chat.go", CHAT_GO_MIN, [0.6, 0.95], (v) => { CHAT_GO_MIN = v; });
/** 刚才听到的：多久以内的、最多几句。 */
export const HEARD_MS = 60_000;
export const HEARD_KEEP = 5;
const WHOLE_HEARD = "heard 是 said 之前刚听到的几句（旧的在前），可能是用户对助手说的，也可能是用户在和旁边的人聊。先看 heard 连起来像哪一种：像人和人在聊（有问有答、说你我他、讲彼此的事），said 又接得上那段聊天的（答对方、接着问、叫对方做什么、说到同一件事），就不是对助手说的，哪怕单看像一句要求；said 和那段聊天无关、单独一听就是要电脑做的事（开哪个应用、搜什么、给谁发消息），还是对助手说的。heard 都是在让电脑做事的，said 接着往下说，是对助手说的。";
/** 用户说了不是对它说的那几句（not_for_me）。 */
const WHOLE_NOT_ME = "not_for_me 是刚才被助手误当成指令、用户说了不是对它说的话，是用户在和旁边的人说：said 接得上它们的，也不是对助手说的；和它们无关、单独一听就是要电脑做的事，还是对助手说的。";
/** 用户说助手听错了：刚才那句不是对它说的。 */
export const MISTOOK = "说助手听错了";
export const NOT_MISTOOK = "别的话";
export const MISTOOK_MIN = 0.85;
const MISTAKE = {
  type: "choice",
  instructions: `said 是不是用户在告诉助手：刚才那句话不是对助手说的、助手不该接（「不是跟你说的」「没跟你说话」「我在跟别人讲话呢」「我没叫你」）。只有说「话不是对你说的」才是${MISTOOK}。说做得不对、找错了、不要这个、换一个、停下、算了、发错人了，或者让助手去跟别人说这样一句（「你跟他说不是我说的」），都是${NOT_MISTOOK}。`,
  criteria: { [MISTOOK]: "告诉助手刚才的话不是对它说的", [NOT_MISTOOK]: "其余都是，包括嫌做错了、叫停、改要求" },
};
const SCENE = {
  type: "choice",
  instructions: "把 heard 和 said 按先后连起来看（麦克风一直开着，语音转的字）：最近这一段，用户主要是在和旁边的人（或者电话里的人）说话，还是在一句一句地让电脑上的助手做事？看的是整段，不是只看最后一句。叫人做的事（改稿子、关门、写作业、发我邮箱）和有问有答的闲聊，是和人说话；开应用、翻页、搜索、发消息、放歌这类一件接一件的操作，是在让电脑做事。",
  criteria: { [SCENE_CHAT]: "整段像人和人的对话", [SCENE_USE]: "整段像在对电脑上的助手下指令、问助手问题", [SCENE_UNSURE]: "两种混着，或者字太少" },
};
/**
 * 正在做事时听到的附和（12-23 真机：旁边几个人说话，「嗯，Okay」「这个也挺好」都交了进去，手上的事被打断重来）：不管谁说的，
 * 没有要改、要加的就不交，手上的接着做。正问着用户时不问（「好」就是回答）。
 * 两种问法一起问（同一次请求），都说只是附和才不交：对照集里单用一种都会吞掉用户的话，吞的不是同一批——按字面问的吞「慢点」「下午三点」，
 * 按意思问的吞「好，保存」「嗯，提交」。
 */
export const NOD = "只是附和";
export const ORDER = "叫它做什么";
export const TOLD = "说了情况或在问";
export let NOD_MIN = 0.8;
tunable("nod", NOD_MIN, [0.6, 0.95], (v) => { NOD_MIN = v; });
const NODDING = {
  type: "choice",
  instructions: `只看 said 这一句的字面，不管它前后的事。去掉开头的应声（嗯、好、对、行、可以、没问题、谢谢、OK）以后还剩什么：还剩一个动作（发、发送、去、做、弄、保存、提交、确认、开始、继续、关、停、不用做了、按这个来、就这样办），哪怕只有一两个字，是${ORDER}；还剩人、东西、时间、数目、哪一个、对错、问话，是${TOLD}；什么都不剩，或者只剩夸奖、感叹、笑，是${NOD}。`,
  criteria: { [NOD]: "嗯嗯、好的好的、OK收到、厉害、哈哈、挺好的、谢谢啊", [ORDER]: "好，保存、嗯，发吧、行，你弄、谢谢，不用了、停、确认", [TOLD]: "对，那个红的、不是他、三份、好了没" },
};
export const NOT_NOD = "有内容";
const NODDING_SENSE = {
  type: "choice",
  instructions: `助手正在做 doing 里的事，没有在问问题。said 是刚听到的一句。整句从头到尾只有应声（嗯、好、好的、行、可以、对、OK、收到、知道了、没问题）、夸奖、感叹、笑、道谢，几个连着说也算，是${NOD}。除了这些还说了别的，就是${NOT_NOD}，哪怕只多两三个字、哪怕前面带着「嗯」「好」「可以」：叫它动手的（发、发送、去、做、弄、开始、继续、就这么办），哪怕它本来就要这么做；要加、要改、要停、要快要慢、要换；不对、不要、不是；选哪个、在哪边、是谁、什么时候、几个、什么内容；问问题。拿不准算${NOT_NOD}。`,
  criteria: { [NOD]: "只有应声、夸奖、感叹、道谢，没有任何新的要求或信息", [NOT_NOD]: "其余都是" },
};
const WHOLE_BEFORE = "before 是紧接在前面、还没说完整的话：和 said 连起来看。";
const WHOLE_EXAMPLES = "例子——对助手说的：「跟妈妈说我晚点到」「问下老张在不在」「他叫李雷，木子李」（正在给他发消息）「为什么天会黑」「好吵」；不是对助手说的：「嗯嗯，我选几号」「你去哪儿玩啊」「有牛肉面怎么没有牛奶面」「我上次买的那个老坏，你别买」「你说我买哪个牌子好」（和旁边的人聊）「好，知道了，拜拜」。";

/**
 * 整句那一题。
 * @param said - 听到的整句。
 * @param context - `{ doing: 正在做的那件里用户说过的话, asking: 正问着用户的问题, before: 攒着的几句, prev: 刚做完的那件 { asks, reply } }`，没有的不给。
 *   heard：刚才听到的几句原话（HEARD_MS、HEARD_KEEP）；notMine：用户说了不是对助手说的几句；mistake：刚做过事，同一次再问这句是不是在说「不是跟你说的」。
 * @returns `{ state, questions }`；没说话回 null。
 */
export function awayQuestion(said, { doing = "", asking = "", before = [], prev = null, heard = [], notMine = [], mistake = false } = {}) {
  const text = String(said ?? "").trim();
  if (!text) return null;
  const on = String(doing ?? "").trim();
  const ask = String(asking ?? "").trim();
  const last = !on && prev?.asks?.length > 0;
  return {
    state: {
      ...(on ? { doing: on.slice(-MAX) } : {}),
      ...(ask ? { asking: ask.slice(0, MAX) } : {}),
      ...(last ? { previous_requests: prev.asks.slice(-3).map((a) => String(a).slice(0, 120)), previous_result: String(prev.reply ?? "").slice(-MAX) } : {}),
      ...(before.length ? { before: before.map((b) => String(b).slice(0, 120)).slice(-4) } : {}),
      ...(heard.length ? { heard: heard.map((b) => String(b).slice(0, 120)).slice(-HEARD_KEEP) } : {}),
      ...(notMine.length ? { not_for_me: notMine.map((b) => String(b).slice(0, 120)).slice(-3) } : {}),
      said: text.slice(0, MAX),
    },
    questions: {
      away: {
        type: "choice",
        instructions: [...WHOLE_INSTRUCTIONS, ...(ask ? [WHOLE_ASKING] : []), ...(on ? [WHOLE_DOING] : []), ...(last ? [WHOLE_PREV] : []), ...(before.length ? [WHOLE_BEFORE] : []), ...(heard.length ? [WHOLE_HEARD] : []), ...(notMine.length ? [WHOLE_NOT_ME] : []), WHOLE_EXAMPLES].join("\n"),
        criteria: {
          [TO_ME]: "要助手做事（包括替用户联系别人）、问助手问题、回答助手、对正在做或刚做完的事说的",
          [AWAY]: "和别人说话、打电话、点餐、会议讨论、闲聊、逗乐的怪问题、视频广播的声音",
          [EMPTY]: "只有语气词、在想、没说出要什么的半句",
        },
      },
      ...(heard.length > 1 ? { scene: SCENE } : {}),
      ...(on && !ask ? { nod: NODDING, nod_sense: NODDING_SENSE } : {}),
      ...(mistake ? { mistake: MISTAKE } : {}),
    },
  };
}

/** 回答 → `{ verdict: "go" | "hold" | "away", choice, confidence }`；没回、读不出、置信度不够都是 go（照旧交）。asking：正问着用户时短短一声「嗯」也是回答，不攒着。
 * 在跟别人聊（scene）时反过来：明确是对助手说的才交，拿不准的算跟别人说的；chatting 带在结果里。
 * wary：用户刚说过有一句不是对它说的：也是明确的才交。mistook：用户说刚才那句不是对它说的。 */
export function awayVerdict(result, { asking = false, wary = false } = {}) {
  const mistake = choiceOf(result?.answers?.mistake);
  if (mistake.choice === MISTOOK && mistake.confidence >= MISTOOK_MIN) return { verdict: "away", choice: AWAY, confidence: mistake.confidence, mistook: true };
  const nod = choiceOf(result?.answers?.nod);
  const sense = choiceOf(result?.answers?.nod_sense);
  if (!asking && [nod, sense].every((a) => a.choice === NOD && a.confidence >= NOD_MIN)) return { verdict: "away", choice: NOD, confidence: Math.min(nod.confidence, sense.confidence) };
  const { choice, confidence } = choiceOf(result?.answers?.away);
  const sure = typeof confidence === "number" ? confidence : 0;
  const scene = choiceOf(result?.answers?.scene);
  if (scene.choice === SCENE_CHAT && scene.confidence >= SCENE_MIN && !asking) {
    return { verdict: choice === TO_ME && sure >= CHAT_GO_MIN ? "go" : "away", choice: typeof choice === "string" ? choice : "", confidence: sure, chatting: true };
  }
  if (wary && !asking) return { verdict: choice === TO_ME && sure >= CHAT_GO_MIN ? "go" : "away", choice: typeof choice === "string" ? choice : "", confidence: sure };
  // 这一段不像在用电脑、这句又判成跟别人说的：不用很有把握也不交
  if (typeof scene.choice === "string" && scene.choice !== SCENE_USE && choice === AWAY && !asking) return { verdict: "away", choice, confidence: sure };
  const verdict = choice === AWAY && sure >= WHOLE_AWAY_MIN ? "away" : choice === EMPTY && sure >= WHOLE_HOLD_MIN && !asking ? "hold" : "go";
  return { verdict, choice: typeof choice === "string" ? choice : "", confidence: sure };
}

/**
 * 连续听的半句是不是对助手说的（用户 12-22）：和半句时本来就问的那一次（能不能开始、要不要开应用、停顿时怎么处理）并在一起问，
 * 不多问一次、不多等。判出是对助手说的才动手；听不出、没回都不动，等整句。
 */
export const UNSURE = "还听不出来";
export let MINE_MIN = 0.7;
tunable("mine", MINE_MIN, [0.6, 0.95], (v) => { MINE_MIN = v; });

/** 题里带上「是不是对助手说的」；key：那句话在 state 里叫什么。 */
export function withMine(q, key) {
  if (!q) return q;
  const instructions = [
    `这一题只看 ${key}（听到的半句，可能没说完），判断它是不是对电脑上的助手说的。麦克风一直开着，旁边的人说话、用户和同事说话、打电话也会被听进来。`,
    ...WHOLE_INSTRUCTIONS.slice(1, 3),
    "同样是「帮我看一下」「拿一下」：要看的、要动的是电脑里的东西（页面、文件、消息、表格）才是对助手说的；是身边的实物、人（杯子、门、孩子），不是。",
    `${UNSURE}：只有开头几个字，两边都可能（「帮我看一下」「那个」「你把」「给他」），还没说到是什么事。`,
  ].join("\n");
  return { ...q, questions: { ...q.questions, mine: { type: "choice", instructions, criteria: { [TO_ME]: "已经听得出是要助手做事、问助手问题", [AWAY]: "和旁边的人说话、打电话、点餐、开会、闲聊", [UNSURE]: "字太少，两边都可能" } } } };
}

/** 回答 → 是不是已经听得出是对助手说的；没回、读不出、拿不准都是 false。 */
export function mineAnswer(result) {
  const { choice, confidence } = choiceOf(result?.answers?.mine);
  return choice === TO_ME && typeof confidence === "number" && confidence >= MINE_MIN;
}
