/**
 * sentence.js — 一句话要的几个判断并成一次决策调用（定稿 12-21 §2「决策模型合并调用」）。
 *
 * 整句到了（或声音一停先判断那半句，lib/quick.js prejudge）要问的：
 * - 哪类事、宿主能不能直接做、能不能 B 路做（kindQuestion / wholeQuestion / withFastQuestions，原来就是一次调用）；
 * - 接不接着上一件（lib/follow.js followQuestion，上一件做完了、或只剩收尾的话时）；
 * - 最后是不是说了不用做（lib/talk-gate.js dropQuestion，说的话）：只在有一件在做时并进来（lib/quick.js 定；对照集上没在做时
 *   并进来，「撤回」「可以了」这类接着上一件说的话被判成不做了，458 条误撤 2 → 8，所以没在做时单问）；
 * - 对正在做的那件是补充、改口、问问还是另一件（lib/listen.js addOnQuestion，有一件在做时）。
 * 原来各问各的（每次 0.2～0.6 秒，知识库按句计数，每句最多 10 次），这里并进同一次调用，一次回几个字段。
 * 问法照原来那几题：题目、选项、门槛都不改，只把各题自己的 state 并在一起——同名的字段（said、doing）是同一句话；
 * 各题自己的「task」（背景说明，几题之间不一样）挪到那一题的说明前面；接着上一件那题的 new_request 就是 said，不另带。
 *
 * 回答里缺了哪一题（读不出），那一项是 undefined：调用的地方单独再问那一题（原来的那条路）。整次没回（超时、出错）是 null。
 */
import { choiceOf, yesOf } from "./decide.js";
import { FOLLOW_MIN, followQuestion } from "./follow.js";
import { addOnAnswer, addOnQuestion } from "./listen.js";
import { dropQuestion, dropVerdict } from "./talk-gate.js";

/** 一题的说明前面加上它自己的背景（原来放在 state.task 里的）。 */
function withTask(question, task) {
  if (!task) return question;
  return { ...question, instructions: `${task}\n${question.instructions}` };
}

/**
 * base（`{ state, questions, ... }`：kindQuestion / wholeQuestion / withFastQuestions 的）里并上这句话要的别的几题。
 * @param said - 这句话（和 base 里的 said 是同一句）。
 * @param parts.follow - `{ asks, reply, minutes }`：问接不接着上一件；不给不问。
 * @param parts.drop - `{ doing }`：问最后是不是说了不用做（doing：正在做的那件里用户说过的话，没在做是 ""）；不给不问。
 * @param parts.addOn - `{ doing, latest }`：问对正在做的那件是补充、改口、问问还是另一件；不给不问。
 * @returns base 加上并进去的题，`parts` 记着问了哪几题（sentenceAnswers 用）。
 */
export function withSentenceQuestions(base, said, { follow = null, drop = null, addOn = null } = {}) {
  const text = String(said ?? "").trim();
  const state = { ...(base?.state ?? {}) };
  const questions = { ...(base?.questions ?? {}) };
  const parts = { follow: false, drop: false, addOn: false };
  if (!text) return { ...base, state, questions, parts };
  if (addOn) {
    const q = addOnQuestion(addOn.doing, text, addOn.latest);
    const { task, ...rest } = q.state;
    Object.assign(state, rest);
    questions.addon = withTask(q.questions.addon, task);
    parts.addOn = true;
  }
  if (drop) {
    const q = dropQuestion(text, { doing: drop.doing });
    if (q) {
      // doing：补充那题带着时用它的（同一件事里说过的话，留最后的 300 字）
      for (const [k, v] of Object.entries(q.state)) if (!(k in state)) state[k] = v;
      questions.drop = q.questions.drop;
      parts.drop = true;
    }
  }
  if (follow) {
    const q = followQuestion({ asks: follow.asks ?? [], reply: follow.reply ?? "", text, minutes: follow.minutes ?? 0 });
    const { task, new_request: _same, ...rest } = q.state;
    Object.assign(state, rest);
    questions.follow = withTask(q.questions.follow, `${task}新的这句就是 said。`);
    parts.follow = true;
  }
  if (!("said" in state)) state.said = text.slice(0, 300);
  // 各题只看自己那几项（对照集上：整句那几题看到上一件的话会改判，撤回那题看到上一件会把「可以了」当成不做了）：
  // 原来各题单问时看不到的字段，每题写明不看哪几项（整句那几题照旧看 said、windows_on_screen、apps_named 这些它们自己的）
  const added = Object.keys(state).filter((k) => !(k in (base?.state ?? {})));
  if (added.length) {
    const own = { addon: ["doing", "latest"], drop: [...(drop?.doing ? ["doing"] : [])], follow: ["previous_requests", "previous_result", "minutes_since_previous"] };
    const baseKeys = new Set(Object.keys(base?.questions ?? {}));
    for (const k of Object.keys(questions)) {
      const skip = added.filter((f) => !(own[k] ?? []).includes(f));
      if (!skip.length) continue;
      // 整句那几题：看不到 doing 时它们只按这句本身判（对照集：只写「不看」时会把正在做的那件算进来，「写短一点」判成好几件事）
      const alone = baseKeys.has(k) ? "只看用户这一句本身要什么，正在做的、上一件做过的都不算进来；" : "";
      questions[k] = withTask(questions[k], `这一题${alone}不看 ${skip.join("、")}（那是别的题用的）。`);
    }
  }
  return { ...base, state, questions, parts };
}

/**
 * 合并调用的回答 → 并进去的那几题各自的结果（和原来单问时一样的意思）：
 * - follow：`{ follow, by: "dm", p }`（p 到 FOLLOW_MIN 就接着做）；
 * - drop：true 撤回（DROP_MIN）/ "back" 只是这句不算 / "end" 不用听了 / "end-do" 不用听了、这句照做 / false 照做；
 * - addOn："add" 补充 / "ask" 问问这件事 / "other" 另一件 / "fix" 改口或拿不准（门槛同 addOnAnswer）。
 * 没问的、回答里没有或读不出的那一项是 undefined（调用的地方单独再问那一题）。result 是 null（整次没回）时都是 undefined。
 */
export function sentenceAnswers(result, parts = {}) {
  const answers = result?.answers ?? null;
  const out = { follow: undefined, drop: undefined, addOn: undefined };
  if (!answers) return out;
  if (parts.follow) {
    const p = yesOf(answers.follow);
    if (typeof p === "number" && Number.isFinite(p)) out.follow = { follow: p >= FOLLOW_MIN, by: "dm", p };
  }
  if (parts.drop && typeof choiceOf(answers.drop).choice === "string") out.drop = dropVerdict(result);
  if (parts.addOn && typeof choiceOf(answers.addon).choice === "string") {
    const a = addOnAnswer(result);
    out.addOn = a.addOn ? "add" : a.ask ? "ask" : a.other ? "other" : "fix";
  }
  return out;
}
