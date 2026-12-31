/**
 * 决策题的字和把握门槛可以由云端改，不用发版（用户 2026-12-23；云端：知识库 src/services/quick-packs.ts，拉取：lib/cloud-packs.js）。
 *
 * - 门槛：各模块自己登记（tunable）能调的，连同上下限；云端给的超出上下限、没登记的不用。
 * - 题目的字：在原题里把 from 换成 to；原题里没有 from（版本不同、已经改过）就不动。只有 TUNED_QUESTIONS 里的题能改，
 *   只改说明和各选项的解释，选项的名字不动。只有交了 `tune` 的决策模型（lib/decide.js）才改：发送、删除、授权、弹窗那几处不交。
 *
 * 不许放进来的：停下、不做了、改口、接着做暂停的那件、挂着的一步照不照做、关窗口和选哪个窗口、发送、同意授权、是不是对助手说的（授权也看它）、丢弃没保存的内容。
 * 调松了会误做、停不下来，只能跟着版本改。直接关窗口另有最低把握（lib/direct.js CLOSE_MIN），云端放低 direct 不影响它。
 */

/** 能改字的题（问题代号）。 */
export const TUNED_QUESTIONS = new Set([
  "kind", "direct", "how", "how2", "side", "amount", "move_what", "screens",
  "fast", "fast_app", "replay", "ready", "mine",
]);
/** 能改的题里不许改的：直接做那题的说明（「微信怎么关掉」是在问，不是让做，全靠它）和这几个选项；别的能力的解释可以改。 */
const LOCKED = { direct: new Set(["instructions", "close", "都不是", "还有别的事"]) };
const MAX_TEXTS = 60;
const MAX_TEXT = 3000;

const numbers = new Map();

/** 登记一个能调的门槛：set 把它写回模块里的变量。 */
export function tunable(name, def, [min, max], set) {
  numbers.set(name, { def, min, max, set });
}

/** 登记了哪些（检查脚本、测试用）。 */
export function tunables() {
  return Object.fromEntries([...numbers].map(([name, { def, min, max }]) => [name, { def, min, max }]));
}

let texts = new Map();

/** 一份 tuning 包哪里用不上：`[话]`。空的就是全用得上。 */
export function tuningProblems(body) {
  if (!body || typeof body !== "object" || body.format !== 1) return ["不是这个版本的格式"];
  const out = [];
  for (const [name, v] of Object.entries(body.numbers ?? {})) {
    const n = numbers.get(name);
    if (!n) out.push(`没有门槛 ${name}`);
    else if (typeof v !== "number" || !(v >= n.min && v <= n.max)) out.push(`门槛 ${name} 要在 ${n.min}～${n.max}`);
  }
  const list = body.texts ?? [];
  if (!Array.isArray(list) || list.length > MAX_TEXTS) return [...out, "texts 不合格"];
  for (const t of list) if (!goodText(t)) out.push(`改不了的题或字：${String(t?.q ?? "?").slice(0, 24)}`);
  return out;
}

const goodText = (t) => TUNED_QUESTIONS.has(t?.q) && typeof t.from === "string" && t.from.length >= 6 && t.from.length <= MAX_TEXT
  && typeof t.to === "string" && t.to.length <= MAX_TEXT;

/** 换上一份（null：全部回到自带的）。用不上的那几条跳过，其余照用。 */
export function applyTuning(body) {
  const ok = body && typeof body === "object" && body.format === 1 ? body : {};
  for (const [name, n] of numbers) {
    const v = Object.hasOwn(ok.numbers ?? {}, name) ? ok.numbers[name] : undefined;
    n.set(typeof v === "number" && v >= n.min && v <= n.max ? v : n.def);
  }
  const next = new Map();
  for (const t of Array.isArray(ok.texts) ? ok.texts.slice(0, MAX_TEXTS) : []) {
    if (goodText(t)) next.set(t.q, [...(next.get(t.q) ?? []), { from: t.from, to: t.to }]);
  }
  texts = next;
}

/** 问之前按现在的包改一遍题目的字；没有要改的原样回（同一个对象）。 */
export function tuneQuestions(questions) {
  if (!texts.size || !questions) return questions;
  let out = questions;
  for (const [id, list] of texts) {
    const q = Object.hasOwn(questions, id) ? questions[id] : null;
    if (!q) continue;
    // 函数形式的替换：to 里的 $& 不当成特殊写法
    const put = (s) => (typeof s === "string" ? list.reduce((now, { from, to }) => now.replace(from, () => to), s) : s);
    const next = { ...q, instructions: LOCKED[id]?.has("instructions") ? q.instructions : put(q.instructions) };
    if (q.criteria && typeof q.criteria === "object") next.criteria = Object.fromEntries(Object.entries(q.criteria).map(([k, v]) => [k, LOCKED[id]?.has(k) ? v : put(v)]));
    if (out === questions) out = { ...questions };
    out[id] = next;
  }
  return out;
}
