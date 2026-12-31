/**
 * target.js — 语音把应用名听错了（用户 12-22：「关掉 Safari」转成「关掉 Siri」，大模型照字面去关 Siri）：
 * 整句交给大模型之前，决策模型先对一遍说的是哪个应用、哪个窗口，对上了附一句「多半听错了，说的应该是「X」（正开着）」。
 *
 * 问三题（同一次调用）：要做的是哪种动作、开着的窗口里哪个的名字读起来最像、说的名字是不是装了的（或前面说过的）哪个转错的。
 * 宿主自己先看字面：写的就是开着的应用、写的字对得上某个窗口的标题，不问。读音相近的装了的应用只用来当选项，对不对由决策模型定；没有词表。
 * 写的是真有的应用、只是没开着（「退出 Xcode」、开着 Zed）：只在有读起来真的近的开着时才问，不然会把别的应用关掉。
 * 要弄的是开着的窗口、拿不准是哪个：不猜，只说「X」没有开着、开着的有哪些，大模型自己看（「关掉 Siri」只听到一次的，多半靠这句）。
 * 说的本来就对的不能弄到别的应用上：装了的应用还没列出来不问；写的那个应用在不在运行没问到，什么都不附；只有说到一半听到的像，不算。
 * 对照集是 12-22 的听错句子那一份。并进整句那次多约 15 毫秒。决策模型换了版本、问法改了，都要重跑再定。
 */
import { choiceOf } from "./decide.js";
import { readingsOf } from "./names.js";
import { MIC_OFF_NOTE } from "./talk-gate.js";

export const TARGET_MIN = 0.7;
const KIND_MIN = 0.6;
/** 名字读起来差到几成以内的装了的应用才当选项、最多几个。 */
const NEAR_MIN = 0.5;
const NEAR_MAX = 5;
/** 找读音相近的只看这么多字（名字多半在前面；长句整段比太慢）。 */
const NEAR_CHARS = 60;
const BEFORE_MAX = 3;

const TO_WINDOW = "弄一个已经开着的窗口";
const TO_OPEN = "打开或使用一个应用";
const TO_SET = "改设置里的一项";
const TO_OTHER = "别的";
const NO_NAME = "没说名字";
const REAL = "本来就有";

const TASK = "用户对电脑上的助手说了一句话，said 是语音转出来的字，应用的名字常被转成读音相近的别的词。";

const flat = (s) => String(s ?? "").toLowerCase().replace(/[\s。．.!！?？，,]/g, "");
const soundOf = (s) => [...String(s ?? "").toLowerCase()].map((c) => readingsOf(c)?.[0] ?? (/[a-z0-9]/.test(c) ? c : "")).join("");

/** 差几个字母。inside：b 里随便哪一段和 a 差得最少的（一遍算完，不用一段段试）。 */
function distance(a, b, inside = false) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => (inside ? 0 : i));
  for (let i = 1; i <= a.length; i += 1) {
    const row = new Array(b.length + 1);
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return inside ? Math.min(...prev) : prev[b.length];
}

const namesOf = (a) => [...new Set([a?.name, ...(Array.isArray(a?.names) ? a.names : [])].filter((n) => typeof n === "string" && n))];

/** 句子里有一段读起来像哪几个应用的名字，像的在前。 */
export function soundsLike(text, apps, max = NEAR_MAX) {
  const said = soundOf([...String(text ?? "")].slice(0, NEAR_CHARS).join(""));
  const found = [];
  for (const app of apps) {
    let best = Infinity;
    for (const name of namesOf(app)) {
      const want = soundOf(name);
      if (want.length < 3) continue;
      best = Math.min(best, distance(want, said, true) / want.length);
    }
    if (best <= NEAR_MIN) found.push([best, app.name]);
  }
  return [...new Set(found.sort((x, y) => x[0] - y[0]).map(([, name]) => name))].slice(0, max);
}

/** 两个名字读起来像不像（整个名字比，不是找一段）。一个名字包含另一个的（微信、企业微信）是两个应用，不算转错。 */
function alike(a, b) {
  const xs = namesOf(a), ys = namesOf(b);
  if (xs.some((x) => ys.some((y) => { const p = flat(x), q = flat(y); return p.length > 1 && q.length > 1 && (p.includes(q) || q.includes(p)); }))) return false;
  return xs.some((x) => ys.some((y) => { const p = soundOf(x), q = soundOf(y); return p && q && distance(p, q) / Math.max(p.length, q.length) <= NEAR_MIN; }));
}

/** 说的字和窗口标题有一段一模一样：汉字连着两个、字母数字连着四个（「关掉预算表」、标题「2026 预算表.xlsx」）。 */
function writesTitle(text, title) {
  const said = flat(text), t = flat(title);
  for (let i = 0; i < said.length - 1; i += 1) {
    const two = said.slice(i, i + 2);
    if (/^\p{Script=Han}{2}$/u.test(two) ? t.includes(two) : /^[a-z0-9]{4}$/.test(said.slice(i, i + 4)) && t.includes(said.slice(i, i + 4))) return true;
  }
  return false;
}

/** 字面上写了这个应用（它的随便哪个叫法）。 */
const writes = (text, app) => { const t = flat(text); return namesOf(app).some((n) => flat(n).length > 1 && t.includes(flat(n))); };
/** 开着的窗口的应用名和装了的应用对不上一字不差（「Safari浏览器」和「Safari」）：开头一样就算。 */
const writesOpen = (text, owner, apps) => writes(text, { name: owner }) || apps.some((a) => typeof a?.name === "string" && a.name.length > 1 && owner.startsWith(a.name) && writes(text, a));

const windowQuestion = (field, criteria) => ({
  type: "choice",
  instructions: `用户要弄的是一个已经开着的窗口，${field} 里写的名字却不是任何一个开着的窗口，多半是转错了。下面开着的窗口里，哪一个的名字读起来最像 ${field}${field === "heard_first" ? "（同一句话说到一半时听到的）" : ""}里写的那个${field === "said" ? "（不看 heard_first）" : "（不看 said）"}？比读音，不比意思；英文名按英文读音比，也可能被转成汉字。要弄的一定是开着的窗口，所以写的名字哪怕真有其物、只要没开着就不算数，挑读音（声母、音节的样子）最接近的那个。`,
  criteria: { ...criteria, [NO_NAME]: "说的是这个、它、后面那个，没有名字" },
});

/**
 * @param o.said - 整句
 * @param o.half - 同一句说到一半时听到的，和整句不一样才给
 * @param o.windows - 屏幕上的窗口（从前到后）；不是数组（没列出来）不问。标题只在这里看，不发给决策模型
 * @param o.apps - 装了的应用（lib/preopen.js 的索引：`{ name, names }`）；还没列出来不问（不知道写的是不是真应用）
 * @param o.before - 同一个会话里前面说过的几句
 * @returns `{ state, questions, ... }`（targetAnswer 用）；字面写的就是开着的应用或窗口、没有字、没列出窗口：null，不用问
 */
export function targetQuestion({ said, half = "", windows, apps, before = [] } = {}) {
  const text = String(said ?? "").trim().slice(0, 300);
  if (!text || !Array.isArray(windows) || !Array.isArray(apps) || !apps.length) return null;
  const first = flat(half) && flat(half) !== flat(text) ? String(half).trim().slice(0, 300) : "";
  const wins = windows.filter((w) => typeof w?.owner === "string" && w.owner.trim() && !/^qiao/i.test(w.owner.trim()));
  const open = [...new Set(wins.map((w) => w.owner.trim()))].slice(0, 12);
  if (!open.length || open.some((o) => writesOpen(text, o, apps)) || wins.some((w) => writesTitle(text, w.title))) return null;
  const closedApps = apps.filter((a) => writes(text, a) && !open.includes(a.name));
  const closed = [...new Set(closedApps.map((a) => a.name))].slice(0, 5);
  const appOf = (o) => apps.find((a) => typeof a?.name === "string" && a.name.length > 1 && o.startsWith(a.name)) ?? { name: o };
  // 写的是没开着的真应用时，只有名字读起来近的开着的才可能是它转错的；一个都没有就是说得对，不问也不提
  // （告诉模型「没有开着」，它会去关别的：「退出 Xcode」关了 Zed）
  const likely = closed.length ? open.filter((o) => closedApps.some((a) => alike(a, appOf(o)))) : open;
  if (!likely.length) return null;
  const near = soundsLike(`${first} ${text}`, apps).filter((n) => !open.includes(n) && !closed.includes(n));
  const toWindow = {};
  for (const o of open) toWindow[o] = `名字和「${o}」（或它的常用叫法、英文名）读起来像`;
  const picks = new Map();
  const toName = {};
  for (const n of [...open, ...near]) {
    toName[n] = `名字和「${n}」（或它的常用叫法、英文名）读音相近、是它转错的样子`;
    picks.set(n, { name: n, open: open.includes(n) });
  }
  for (const b of before.slice(-BEFORE_MAX).map((x) => String(x ?? "").trim().slice(0, 60)).filter(Boolean)) {
    const key = `「${b}」里说的`;
    toName[key] = "名字和这句里的那个名字读音相近";
    picks.set(key, { name: b, before: true });
  }
  return {
    open, picks, closed, near,
    closedIds: closedApps.map((a) => a.id).filter(Boolean),
    likely,
    early: first ? open.find((o) => writesOpen(first, o, apps)) ?? "" : "",
    state: {
      ...(first ? { heard_first: first } : {}),
      said: text,
      windows_on_screen: open,
      ...(closed.length ? { written_but_not_open: closed } : {}),
    },
    questions: {
      t_kind: {
        type: "choice",
        instructions: `${TASK}\n这句话要做的是哪一种？只看动作，不管名字写得对不对。`,
        criteria: {
          [TO_WINDOW]: "关掉、退出、切到、放到一边、挪动、最小化一个应用或窗口（它得已经开着才说得通）",
          [TO_OPEN]: "打开、启动，或者在某个应用里做事",
          [TO_SET]: "开关某个功能、改系统设置里的一项（话里说了设置、建议、听写、别老弹出来、以后不用它这类）",
          [TO_OTHER]: "提问、调声音、发消息、没说到应用",
        },
      },
      t_window: withTask(windowQuestion("said", toWindow)),
      ...(first ? { t_first: withTask(windowQuestion("heard_first", toWindow)) } : {}),
      t_name: withTask({
        type: "choice",
        instructions: "said 里要打开、要用的那个名字，电脑上没有哪个应用叫这个，可能是转错了。先看它是不是本来就有的东西（网站、小程序、文件、人、没装的软件），是就选「本来就有」；不是，或者放在这句话里说不通，再看读起来最像下面哪一个。比读音，不比意思；英文名按英文读音比，也可能转成汉字。",
        criteria: { ...toName, [REAL]: "一个真有的网站、软件、文件、人，或者没说名字" },
      }),
    },
  };
}

function withTask(question) {
  return { ...question, instructions: `${TASK}\n${question.instructions}` };
}

/** 整句那次决策调用里并上这几题。同名的字段（said、windows_on_screen）用原来的。 */
export function withTargetQuestions(base, target) {
  if (!target) return base;
  return { ...base, state: { ...target.state, ...(base.state ?? {}) }, questions: { ...(base.questions ?? {}), ...target.questions }, target };
}

/**
 * 回答 → `{ name, open?, before?, confidence }`（说的应该是它）/ `{ missing, open: [开着的应用] }`（没开着，missing 是写的那个应用，
 * 写的不是哪个应用就是 ""）；没回、字面就是对的、没说名字：null。
 * @param o.running - 在运行的应用的 bundle id：写的那个在运行、只是没有窗口（最小化、隐藏），就是它，不提。
 *   null（没问到在不在运行）：写的是真应用就什么都不附，它可能正开着
 */
export function targetAnswer(result, target, { min = TARGET_MIN, running = null } = {}) {
  if (!result?.answers || !target) return null;
  const kind = choiceOf(result.answers.t_kind);
  if (kind.choice === TO_WINDOW && kind.confidence >= KIND_MIN) {
    if (target.closed.length && (!Array.isArray(running) || target.closedIds.some((id) => running.includes(id)))) return null;
    const whole = choiceOf(result.answers.t_window);
    const isOpen = (c) => target.likely.includes(c.choice);
    // 说到一半时听到的（那时写的就是开着的应用，不用问也知道）只帮整句那题定得更准：选的不是同一个就不下结论
    const first = target.early ? { choice: target.early, confidence: 1 } : result.answers.t_first ? choiceOf(result.answers.t_first) : null;
    const agrees = first?.choice === whole.choice;
    const against = first && !agrees && isOpen(first) && first.confidence >= min;
    const sure = Math.max(whole.confidence, agrees ? first.confidence : 0);
    if (isOpen(whole) && !against && sure >= min) return { name: whole.choice, open: true, confidence: sure };
    if (!target.closed.length && whole.choice === NO_NAME) return null;
    return { missing: target.closed[0] ?? "", open: target.open };
  }
  if (kind.choice === TO_OPEN && !target.closed.length) {
    const name = choiceOf(result.answers.t_name);
    const pick = target.picks.get(name.choice);
    if (pick && name.confidence >= min) return { ...pick, confidence: name.confidence };
  }
  return null;
}

/**
 * 说到一半问过的（prior）还能不能用在整句（target）上：一字不差（标点不算）、开着的和装了的也没变才用。
 * 多了字就再问：后面可能改口（「……不对，是关掉后面那个」）、补全（「关掉 Siri」「的听写」），看字分不出来。
 */
export function targetKept(prior, target) {
  if (!prior?.res?.answers || !prior.q || !target) return false;
  const key = (t) => JSON.stringify([bare(t.state.said), t.open, t.closed, t.likely, t.near]);
  return key(prior.q) === key(target);
}
const bare = (s) => String(s ?? "").toLowerCase().replace(/[\p{P}\s]/gu, "");

const MISHEARD_HEAD = "名字多半听错了：说的应该是";
const MISSING_TAIL = "语音转的字，名字可能写错。";
// 写的不是哪个装了的应用：可能是窗口里的东西（「关掉微博」是后台标签页、「关掉侧边栏」），也可能就是没装的（「关掉 QQ」）。
// 只说「可能写错」，大模型会去退微信；不提标签页、弹窗，它看都不看就回「没开着」
const UNKNOWN_TAIL = "说的可能是哪个窗口里的东西（标签页、弹窗这类），先看有没有；名字读起来像其中一个应用的，就是那个应用。都不是就告诉用户没开着，别关别的应用。";

/** 附在交给大模型的那条消息后面的一句（另起一行 [Qiao]）；没有回 ""。 */
export function targetNote(hit) {
  if (!hit) return "";
  if (typeof hit.missing === "string") return `${hit.missing ? `「${hit.missing}」现在没有开着` : "没有开着叫这个名字的窗口或应用"}，屏幕上开着的有：${hit.open.join("、")}。${hit.missing ? MISSING_TAIL : UNKNOWN_TAIL}`;
  if (!hit.name) return "";
  return hit.before ? `${MISHEARD_HEAD}前面「${hit.name}」里的那个。` : `${MISHEARD_HEAD}「${hit.name}」${hit.open ? "（正开着）" : ""}。`;
}

/** 去掉上面附的那一句（和它前面的 MIC_OFF_NOTE），只留原来的：里面的应用名是宿主写的，不能当成用户说到的（提前打开、按意思找、放行都看用户的话）。 */
export function withoutTargetNote(text) {
  if (typeof text !== "string") return text;
  const at = text.lastIndexOf("\n[Qiao] ");
  if (at < 0) return text;
  if (text.endsWith(`\n[Qiao] ${MIC_OFF_NOTE}`)) return text.slice(0, at);
  const last = text.slice(at + "\n[Qiao] ".length);
  return !last.includes("\n") && (last.startsWith(MISHEARD_HEAD) || last.endsWith(MISSING_TAIL) || last.endsWith(UNKNOWN_TAIL)) ? withoutTargetNote(text.slice(0, at)) : text;
}
