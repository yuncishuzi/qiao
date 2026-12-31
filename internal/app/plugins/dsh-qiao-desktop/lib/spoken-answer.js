/**
 * 快捷输入框上出着 Agent 的提问时，用户说的话是在选哪个选项（用户 12-18：「第一个」「第二个」、说选项的内容都算选；
 * 不是在选，就当用户自己写的答案）。千问决策模型判断（lib/decide.js），拿不准、没 key、出错都当自己写的——和以前一样。
 *
 * 允许 / 不允许（intent approval：操作应用的授权；quick.js 把执行命令的授权也包成这样）：框上只给「允许」「不允许」两个
 * （用户 12-21：允许就是一直允许，不允许只是这一次不允许；见 shownOptions）。也能说着答（「可以」「行」「不行」）：
 * 同一个决策模型、同样的置信度门槛，只是说明换成问同不同意；不是在答同不同意的不算答案（quick.js 照插话交，这句话不丢）。
 * 多选的、看计划（批准就开始做）的不在这里判断：说的话照原话交，批准只能点（复审 b2771d37 后续 4）。
 * 选项和框上显示的一样：空名字的不算，最多 OPTIONS_MAX 个；显示的字见 optionText。
 */
import { choiceOf, yesOf } from "./decide.js";

/** 选中的置信度要到这么多才当成选了这个选项；不到就当用户自己写的（原话交给模型，它看得懂）。 */
export const SPOKEN_PICK_MIN = 0.9;
/** 交给决策模型的话最多几个字；授权题说的话比这长就不判断，直接当插话（quick.js）。 */
export const SPOKEN_MAX_CHARS = 300;
const MAX_SAID = SPOKEN_MAX_CHARS;
const OTHER = "自己的答案";
/** 框上最多显示几个选项（quick.js questionView 也按它）：「第几个」和框上的顺序一致。 */
export const OPTIONS_MAX = 8;
/** 只能点、不按说的话选的提问：看计划（选「批准」就开始做）。多选的另外挡。 */
const NOT_SPOKEN = new Set(["plan-review"]);

/**
 * 允许 / 不允许那种提问（intent approval，带 approve / reject）框上只给两个（用户 12-21），按选项在 intent 里的身份找，不按英文字认：
 * 「允许」= 一直允许（intent.remember.approve；这次没有就退回 intent.approve），「不允许」= 这一次不允许（intent.reject，
 * 不是 remember 的那个）。都找不到回 null（照原样列选项）。
 */
function approvalPair(question) {
  const intent = question?.intent;
  if (intent?.kind !== "approval") return null;
  const options = Array.isArray(question?.options) ? question.options : [];
  const find = (label) => (typeof label === "string" && label.trim() ? options.find((o) => o?.label === label) : undefined);
  const allow = find(intent.remember?.approve) ?? find(intent.approve);
  const deny = find(intent.reject);
  if (!allow && !deny) return null;
  return [allow && { ...allow, shown: "允许" }, deny && { ...deny, shown: "不允许" }].filter(Boolean);
}

/** 框上显示的选项：有名字的，最多 OPTIONS_MAX 个（复审后续 6：两边的「第几个」要对得上）；允许 / 不允许那种只两个（approvalPair）。 */
export function shownOptions(question) {
  const pair = approvalPair(question);
  if (pair) return pair;
  return (Array.isArray(question?.options) ? question.options : []).filter((o) => typeof o?.label === "string" && o.label.trim()).slice(0, OPTIONS_MAX);
}

/** 给人看的字：字符串原样，{ zh, en } 取中文（没有中文取英文）；空的回 undefined。 */
export function zhText(text) {
  const value = typeof text === "string" ? text : text && typeof text === "object" ? (text.zh ?? text.en) : undefined;
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * 选项显示的字（shownOptions 给的选项）：允许 / 不允许那种是「允许」「不允许」；选项自己带了显示的字（display）用它；别的原样。
 * 交回 dsh 的仍是原 label（quick.js boxAnswers 把显示的字认回 label）。
 */
export function optionText(question, option) {
  if (typeof option?.shown === "string") return option.shown;
  return zhText(option?.display) ?? String(option?.label ?? "");
}

const INSTRUCTIONS = [
  "用户在回答助手的提问，是用嘴说的（语音转的字，可能有同音错字）。判断用户是不是在选下面某个选项。",
  "算选了某个选项：说第几个（第一个是最上面那个，最后一个是最下面那个，「1」「选二」「第二种」也算）；说出这个选项的内容或意思（说法不一样、只说一部分、有错字都算）；说「就这个」「可以」这类时只有一个选项明显是肯定的那个才算。",
  `选「${OTHER}」：说的不是在这些选项里挑一个，是自己给的答案、别的要求、补充说明、反问；或者说的和好几个选项都对得上分不清；或者不要所有选项。拿不准选「${OTHER}」。`,
].join("\n");

const APPROVAL_INSTRUCTIONS = [
  "助手要用户同意一件事才往下做。用户是用嘴说的（语音转的字，可能有同音错字），也可能是打的字。判断用户是不是在回答同不同意。",
  "说第几个（第一个是最上面那个）算选那个。表示同意的选「允许」；表示不同意的选「不允许」。",
  `选「${OTHER}」：用户说的不是在回答同不同意——在说别的事、给助手补充或改要求、反问、问这是什么；或者听不出是同意还是不同意。拿不准选「${OTHER}」。`,
].join("\n");

/** 同一次决策调用里的第二题（只有授权问）：这句话除了同意 / 不同意，还说了别的没有——有就答完再把原话照插话交（不丢后半句）。 */
const MORE_INSTRUCTIONS = [
  "用户这句话里，除了表示同意或不同意，还有没有别的内容：别的要求、补充、改口、要换个做法（比如「不行，换到桌面上去」的后半句）。",
  "只是同意或不同意（「可以」「行」「允许」「不行」「不要」「好的，可以」这类，带语气词、重复也算只是）回答否；还有别的内容回答是。",
].join("\n");

/** 给人看的提问：有中文用中文；授权问的是哪个应用（intent.subject.name）没在句子里就补在后面（同 qiao-bot dsh-questions.js cardText）。纯函数。 */
export function questionTitle(question) {
  const ask = String(zhText(question?.intent?.display?.question) ?? question?.question ?? "").trim();
  const name = typeof question?.intent?.subject?.name === "string" ? question.intent.subject.name.trim() : "";
  return name && !ask.includes(name) ? `${ask}（${name}）` : ask;
}

/**
 * 决策模型的问题。键：「第 n 个」；`options` 把键对回选项的 label。授权的同一次还问 more（见 MORE_INSTRUCTIONS）。
 * @returns `{ state, questions, options: Map<键, label> }`；不该问（没有选项、多选、看计划、没说话）回 null。
 */
export function spokenAnswerQuestion(question, said) {
  const text = String(said ?? "").trim();
  const list = shownOptions(question);
  if (!text || list.length === 0 || question?.multiSelect === true || NOT_SPOKEN.has(question?.intent?.kind)) return null;
  const approval = question?.intent?.kind === "approval";
  const criteria = {};
  const options = new Map();
  list.forEach((o, i) => {
    const key = `第 ${i + 1} 个`;
    criteria[key] = `选第 ${i + 1} 个选项「${optionText(question, o)}」${o.description ? `（${String(o.description).slice(0, 120)}）` : ""}`;
    options.set(key, o.label);
  });
  criteria[OTHER] = approval
    ? "不是在回答同不同意：说别的事、补充、改要求、反问，或者听不出同意还是不同意"
    : "不是在选上面哪一个：自己给的答案、别的要求、补充、反问，或者分不清选的是哪个";
  const ask = questionTitle(question);
  const pick = { type: "choice", instructions: approval ? APPROVAL_INSTRUCTIONS : INSTRUCTIONS, criteria };
  return {
    state: {
      task: approval
        ? "助手在电脑上做事时要用户同意一件事，下面是要同意的事、选项（按从上到下的顺序）和用户说的话。"
        : "助手在电脑上做事时问了用户一个问题，下面是问题、选项（按从上到下的顺序）和用户说的话。",
      question: ask.slice(0, 300),
      options: list.map((o, i) => `${i + 1}. ${optionText(question, o)}`),
      user_said: text.slice(0, MAX_SAID),
    },
    questions: approval ? { pick, more: { type: "noul", instructions: MORE_INSTRUCTIONS } } : { pick },
    options,
  };
}

const DENY = /^[\s，,。]*(?:(?:嗯|啊|呃|哎|诶)[\s，,。]*)?(?:不允许|不同意|不可以|不行|不要|拒绝)[啊吧呀的了]?(?=[\s，。,.！!；;、]|$)/;
/**
 * 授权题开头就说了不允许（「不允许，不是这个，我说的是微信的那个」）：直接是「不允许」，不问决策模型——后面接着纠正别的，
 * 它常判成在说别的事，授权就一直等着（用户 12-23）。只管拒绝；允许照旧由决策模型判。
 * @returns `{ label, more }`（more：后面还说了别的，照插话交）；不是回 null。
 */
export function spokenDeny(question, said) {
  if (question?.intent?.kind !== "approval") return null;
  const m = DENY.exec(String(said ?? ""));
  const deny = m && shownOptions(question).find((o) => o.shown === "不允许");
  return deny ? { label: deny.label, more: /[\p{L}\p{N}]/u.test(String(said).slice(m[0].length)) } : null;
}

/** 决策模型的回答 → 选中的 label；选「自己的答案」、置信度不到 min、读不出都回 null。 */
export function spokenAnswerPick(result, options, min = SPOKEN_PICK_MIN) {
  const { choice, confidence } = choiceOf(result?.answers?.pick);
  const label = typeof choice === "string" ? options?.get(choice) : undefined;
  return label !== undefined && confidence >= min ? label : null;
}

/** 授权那题的 more：这句话还说了别的。读不出当说了（宁可多交一次插话，不丢用户的话）。 */
export function spokenAnswerMore(result) {
  const p = yesOf(result?.answers?.more);
  return typeof p !== "number" || p >= 0.5;
}
