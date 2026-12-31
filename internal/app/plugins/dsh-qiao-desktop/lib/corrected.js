/**
 * 上一轮照着做法做完以后，用户的下一句是不是在纠正它（做错了、不是这个、没成、重来）：是就给那份做法记一次失败（lib/learn.js）。
 *
 * 只问决策模型（lib/decide.js，约 0.2 秒），不按词猜；问不到（没 key、超时、出错）就当不是纠正，什么都不记。
 * 只在上一轮用上了、或刚存下本地做法，而且这句话离上一轮做完不久时才问：平常的话一句都不问。
 */

/** 上一轮做完超过这么久，新的一句不当作对它的纠正，不问。 */
export const CORRECT_MS = 10 * 60_000;
/**
 * 决策模型给「在纠正」的概率到这个才算：判错成纠正会冤枉一份好做法（连着两次就删），所以要得高一些。
 * 还没有离线对照，先按偏保守定。
 */
export const CORRECT_MIN = 0.7;

const clip = (s, n) => {
  const v = String(s ?? "").replace(/\s+/g, " ").trim();
  return [...v].length > n ? `${[...v].slice(0, n).join("")}…` : v;
};

/** 发给决策模型的问题。ask：上一轮用户的要求；reply：上一轮最后的回复（可选）；text：新的一句。 */
export function correctionQuestion({ ask = "", reply = "", text = "", minutes = 0 }) {
  const state = {
    task: "电脑操作 Agent 刚替用户在电脑上做完一件事，用户接着说了一句。",
    previous_request: clip(ask, 400),
    ...(reply ? { previous_result: clip(reply, 400) } : {}),
    minutes_since_previous: Math.max(0, Math.round(minutes)),
    new_message: clip(text, 400),
  };
  const instructions = [
    "新的这句是不是在说上一件事没做对？",
    "是：说结果不对、做错了、没做成、不是要的那个、弄错了对象或位置、要撤销重来，或者指出哪一步做得不对。",
    "不是：道谢、确认、夸、接着往下做下一步、补充新的要求、问别的、和上一件事无关的新事。",
    "只是想再改一改、换个说法（上一件本身做对了），不算。拿不准选不是。",
  ].join("\n");
  return {
    state,
    questions: {
      corrected: {
        type: "noul",
        instructions,
        criteria: { true: "在纠正上一件事做错了", false: "不是纠正" },
      },
    },
  };
}

/**
 * @param decide - lib/decide.js 的 ask；没有就一律当不是纠正。
 * @param yesOf - lib/decide.js 的 yesOf。
 * @returns `judge({ ask, reply, text, minutes, signal }) → boolean`。
 */
export function createCorrectionJudge({ decide, yesOf, min = CORRECT_MIN }) {
  return async function judge({ ask, reply, text, minutes = 0, signal }) {
    if (!decide || !String(text ?? "").trim()) return false;
    const q = correctionQuestion({ ask, reply, text, minutes });
    const got = await decide(q.state, q.questions, signal).catch(() => null);
    const p = got ? yesOf(got.answers?.corrected) : undefined;
    return typeof p === "number" && p >= min;
  };
}
