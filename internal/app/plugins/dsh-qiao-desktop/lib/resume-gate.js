/**
 * 用户说的这句是不是要接着做刚才暂停的那件（用户 12-22：输入框上不列出来，用说的）。
 * 一件做到一半，用户插进来另一件，前一件就暂停；之后说「继续刚才那个」「接着弄 WPS」就回到它那里做。
 * 拿不准都算不是（当新的一件或接着上一件，照原来的走）。
 */
import { tunable } from "./tuning.js";
import { choiceOf } from "./decide.js";

/** 要的置信度。 */
export let RESUME_MIN = 0.8;
tunable("resume", RESUME_MIN, [0.7, 0.95], (v) => { RESUME_MIN = v; });
export const NOT_RESUME = "都不是";
const MAX = 200;
const nth = (i) => `接着做第 ${i + 1} 件`;

const INSTRUCTIONS = [
  "用户用说话让助手操作电脑。paused 是前面说过、做到一半被别的事打断、还没做完的事；just_done 是打断它的、刚做完的那件；said 是用户现在说的一句（语音转的字，可能有同音错字）。",
  "判断 said 是不是要助手接着去做 paused 里的某一件。",
  "接着做：明说要继续、回去做没做完的那件（继续刚才那个、接着弄、回到前面那件、把没做完的做完、刚才那个文档接着写），或者点名说了那件再接着做。只说「继续」、分不出是哪件的，选最近的第 1 件。",
  "都不是：一件新的事（哪怕用的是同一个应用）；对刚做完的 just_done 补充、改口、追问；说不用做了、关掉、取消、别管它了；发给别人的内容里带「继续」这类字；让视频、音乐、游戏继续放。",
].join("\n");

/**
 * 决策模型的问题；没说话、没有暂停的回 null。
 * @param paused - 暂停了的几件，用户当时说的话，最近的在前。
 * @param after - 刚做完的那件，用户当时说的话。
 */
export function resumeQuestion(said, paused, { after = "" } = {}) {
  const text = String(said ?? "").trim();
  if (!text || !paused?.length) return null;
  const criteria = { [NOT_RESUME]: "新的事、对刚做完的那件说的、不要做了，或者拿不准" };
  paused.forEach((p, i) => { criteria[nth(i)] = `要接着做：${String(p).slice(0, MAX)}`; });
  return {
    state: { paused: paused.map((p, i) => `第 ${i + 1} 件：${String(p).slice(0, MAX)}`), ...(String(after).trim() ? { just_done: String(after).slice(0, MAX) } : {}), said: text.slice(0, MAX) },
    questions: { resume: { type: "choice", instructions: INSTRUCTIONS, criteria } },
  };
}

/** 决策模型的回答 → 第几件（从 0 数），不是、读不出、拿不准回 null。 */
export function resumeVerdict(result, count) {
  const { choice, confidence } = choiceOf(result?.answers?.resume);
  if (!(typeof confidence === "number" && confidence >= RESUME_MIN)) return null;
  for (let i = 0; i < count; i++) if (choice === nth(i)) return i;
  return null;
}
