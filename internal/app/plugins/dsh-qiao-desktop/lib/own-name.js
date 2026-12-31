/**
 * own-name.js — 说到 Qiao 自己的名字时把字写对（用户 12-23：自己软件的名字自己听不出来）。
 *
 * 语音识别只会出中文字：「打开 Qiao」出来是「打开桥」「打开巧」，放进热词也没用（12-23 用合成语音试过，0/21）。
 * 读 qiao 的字平常也说（巧克力、赵州桥、给乔丹发消息），看读音分不出来，所以句子里有这样的字时才问一次决策模型：
 * 这个字是不是在说 Qiao 这个软件。够把握才换，没回、拿不准都不动。
 */
import { readingsOf } from "./names.js";
import { choiceOf } from "./decide.js";

export const OWN = "Qiao";
export const IS_OWN = "说的是 Qiao 这个软件";
export const PERSON = "是一个人";
export const NOT_OWN = "是别的意思";
export const OWN_MIN = 0.8;
/** 一句里最多问几处。 */
const SPOTS_MAX = 2;

/** 句子里读 qiao 的字在第几个字：没有回 []。「小巧」是助手的名字，不算；
 * 「乔」也不算：多半真是个人，换错了会把话发错人（对照集里决策模型分不清「告诉乔会议取消了」）。 */
export function ownSpots(text) {
  const chars = [...String(text ?? "")];
  return chars.flatMap((c, i) => (c !== "乔" && readingsOf(c)?.includes("qiao") && !(c === "巧" && chars[i - 1] === "小") ? [i] : [])).slice(0, SPOTS_MAX);
}

/** 决策模型的问题；没有这样的字回 null。 */
export function ownQuestion(text) {
  const spots = ownSpots(text);
  if (!spots.length) return null;
  const chars = [...String(text)];
  const mark = (at) => chars.map((c, i) => (i === at ? `【${c}】` : c)).join("").slice(0, 300);
  return {
    state: { software: "Qiao（中文读作「桥」，是用户正在对着说话的这个电脑软件，也是电脑上的 AI 助手）" },
    questions: Object.fromEntries(spots.map((at, n) => [`own${n}`, {
      type: "choice",
      instructions: `用户对电脑说了一句话，语音转成的字是：「${mark(at)}」。软件名 Qiao 会被转成同音的桥、巧、乔、敲这些字。判断【】里的这个字说的是什么。
${IS_OWN}：单独拿来当软件、窗口、助手的名字——对它做的是对软件才会做的事（打开、关掉、退出、切换、最小化、摆窗口、用它搜、它的设置、版本、快捷键、卡不卡），或者先叫它一声再说要做什么。
${PERSON}：对它做的是对人才会做的事——跟它说、问它、回复它、催它、约它、给它发消息、转钱、把它拉进群、看它发了什么、它发的文件、它找我没有、它去不去。Qiao 这个软件不会给用户发消息、发文件，也不进群、不收钱。
${NOT_OWN}：和前后的字连成一个词、地名、作品名、店名（巧克力、大桥、敲回车），或者就是这个字本来的意思（那座桥、好巧、太巧了）。`,
      criteria: { [IS_OWN]: "一个软件、窗口、助手的名字", [PERSON]: "一个叫乔的人", [NOT_OWN]: "一个词、地名、作品名的一部分，或者这个字本来的意思" },
    }])),
  };
}

/** 回答 → 换好的句子；一处都不换回原来的。 */
export function ownNamed(text, result) {
  const spots = ownSpots(text);
  const chars = [...String(text ?? "")];
  spots.forEach((at, n) => {
    const { choice, confidence } = choiceOf(result?.answers?.[`own${n}`]);
    if (choice === IS_OWN && confidence >= OWN_MIN) chars[at] = OWN;
  });
  return chars.join("");
}
