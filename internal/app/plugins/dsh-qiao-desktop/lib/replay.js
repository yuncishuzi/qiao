/**
 * replay.js — 做法由宿主回放（设计稿 2026-12-21-qiao-cua-arch-optimize-design.md §2.7，用户 12-22 改定）：
 * 没有参数的做法（「新建一个空白表格」）由决策模型从现成的做法里选，宿主照着一步步做，不经过大模型和快模型；
 * 要填参数的（给谁发什么）照旧由大模型来；参数只有固定几个值的（第几个标签页、哪种画笔）也由决策模型选。
 * 越用越快（用户 12-22）：这台电脑上做成过、复盘存下的做法（lib/memory.js）同样能选。第一次由模型做成，下次宿主直接做；
 * 没做成记它一次失败（lib/learn.js played），先交回给模型，模型照着做成了、改好了再回来。
 *
 * - 判断不多花一次请求：并进快捷输入整句到达时本来就有的那次决策调用，多问一题「是不是正好要做其中一件」。
 *   选项只有这句话点到名字的应用、屏幕上开着窗口的应用的做法。说到一半时也问（replayHold）：像是要做其中一件就先不提前开大模型。
 * - 只回放查得过来的做法（replayable）：只有打开 / 点按 / 开关 / 快捷键 / 菜单 / 等；会发送、删除、退出、打字的一律不回放。
 * - 做的时候就是 desktop 的一批 act：找控件、逐步核对、把关都在 lib/run.js，哪一步对不上就停。停下后交给大模型接着做，
 *   只告诉它做到第几步（同 B 路，界面上的字不进系统说明）。
 * - 做成的标准（replayOutcome）：最后一步是 expect 的，要在控件树里看到新出现的，只在画面上看到不算（别的窗口、旧标签页上同样的字
 *   也在画面上）；是 check 的，宿主读回过；都不是的，看了截图说做成了，或者界面、画面真的变了。
 * - 同一份连着 MAX_FAILS 次没做成，这次运行里不再回放（createReplayHealth）。
 */
import { tunable } from "./tuning.js";
import { parseLine, REPEAT_RISKY } from "./commands.js";
import { choiceOf } from "./decide.js";
import { windowApps } from "./direct.js";
import { FAST_NOTE_MS, QUICK_EXEC, fastDoneNote, fastFailKind, fastFailNote, stepVerbs } from "./fast.js";
import { recipesFor } from "./recipes.js";

/** place.ability 的值（quick.js、index.js 的 runners 认它）。 */
export const REPLAY_ABILITY = "replay";
/** 选中哪份做法的把握（和 B 路一样：宿主马上动手，拿不准就交给大模型）。 */
export let REPLAY_MIN = 0.9;
tunable("replay", REPLAY_MIN, [0.85, 0.99], (v) => { REPLAY_MIN = v; });
/** 说到一半「像是要做其中一件」的把握：只是先不提前开始，等整句。 */
export let REPLAY_HOLD_MIN = 0.8;
tunable("replay.hold", REPLAY_HOLD_MIN, [0.6, 0.95], (v) => { REPLAY_HOLD_MIN = v; });
/** 一份做法最多做多久。 */
export const REPLAY_MAX_MS = 20_000;
/** 应用刚打开、控件还没出来：一步都没动就等一会儿再试，一共最多等多久、隔多久一次（12-22 实测无边记、WPS）。 */
export const READY_MS = 3000;
const READY_STEP_MS = 400;
/** 停下的原因是要点的东西现在不在（没点任何东西）。 */
const NOT_THERE = /没找到「|只有 \d+ 个，没有第|没有打开的窗口|窗口：没读到/u;
/** 一次最多给几份做法当选项。 */
const MAX_OFFERED = 24;
/** 连着几次没做成就不再回放。 */
const MAX_FAILS = 2;

const NONE = "都不是";
const UNFINISHED = "还没说完";
const ONLY = "只有这一件";
const MORE = "还有别的";
/** 「还有别的」到这个把握才不回放（12-22 实测：真还有别的都在 0.96 以上，误判的多在 0.5 以下）。 */
const MORE_MIN = 0.6;
/** 刚说过别的事时多问的两题：这句自己说没说清是什么东西、前面说的是哪类东西。没说清、又和做法动的不是一类，就不回放。 */
const UNSAID = "没说清";
const UNSAID_MIN = 0.6;
/** 前面说的不是做法那一类，要有这么大把握（几类加起来：「公众号的文章」会分散在文档和会话上）。 */
const ABOUT_MIN = 0.7;
const OTHER_THING = "别的";
const THINGS = {
  会话: "聊天、群、谁发来的消息、谁找我",
  邮件: "邮箱、邮件",
  网页: "网站、网页、标签页、网上的文章和视频",
  文档: "文档、文章、公众号文章、笔记、备忘录",
  文件: "电脑上的文件、文件夹",
  日程: "日历、日程、会议",
  [OTHER_THING]: "别的东西，或者没说到具体的东西",
};
/** 前面说的不是 thing 这类的把握；没回是 0。 */
function elsewhere(answer, thing) {
  const p = answer?.probabilities;
  if (p && typeof p === "object" && Object.keys(p).some((k) => Object.hasOwn(THINGS, k))) return 1 - (typeof p[thing] === "number" ? p[thing] : 0);
  const { choice, confidence } = choiceOf(answer);
  return Object.hasOwn(THINGS, choice ?? "") && choice !== thing ? confidence : 0;
}
/** 做法动的是哪类东西；看不出来回 ""（不拦）。 */
const thingOf = (task) => (/会话/.test(task) ? "会话" : /标签|网页|上一页|下一页/.test(task) ? "网页" : "");

/** 回放不按的键：回车、空格会确认或发送，删除、退出、关窗口有后果。 */
const RISKY_KEY = /^(return|enter|space|delete|backspace|forwarddelete)$/i;
const RISKY_COMBO = /^[qw]$/i;
const RISKY_NAME = /关闭|退出|quit|close/i;
const riskyName = (s) => REPEAT_RISKY.test(s) || RISKY_NAME.test(s);

/** 这一行能不能由宿主自己做。 */
function safeLine(raw) {
  const c = parseLine(raw);
  if (!c || c.error) return false;
  switch (c.verb) {
    case "find":
    case "click":
    case "check":
    case "uncheck":
      return !c.point && c.target?.ref === undefined && !riskyName(c.target?.name ?? "");
    case "menu":
      return !c.path.some(riskyName);
    case "key":
      return !RISKY_KEY.test(c.key ?? "") && !((c.modifiers ?? []).length && RISKY_COMBO.test(c.key ?? ""));
    case "window":
      return c.action === "front";
    case "wait":
    case "expect":
      return true;
    default:
      return false;
  }
}

/** 「⌘ 加第几个」能按的数字：9 在浏览器里是最后一个，不算第 9 个。 */
const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8"];

/**
 * 参数能不能由决策模型从固定几个值里选：做法自己列了 choices 的，或者只用在快捷键的数字上的（「key cmd+{序号}」）。
 * @returns 没有参数回 `{}`；能选回 `{ name, values, digits }`；别的（要填字的、不止一个的）回 null
 */
export function choiceParam(recipe) {
  const params = recipe?.params ?? [];
  if (!params.length) return {};
  if (params.length > 1) return null;
  const name = params[0];
  const listed = recipe.choices?.[name];
  if (Array.isArray(listed) && listed.length) return { name, values: listed, digits: false };
  const used = recipe.commands.filter((c) => c.includes(`{${name}}`));
  return used.length && used.every((c) => /^key\s+(?:\w+\+)+\{[^{}]+\}$/i.test(c.trim())) ? { name, values: DIGITS, digits: true } : null;
}

const fill = (s, name, value) => (name ? String(s).replaceAll(`{${name}}`, value) : String(s));
/** 做法说的事，参数换成 value（数字前面没写「第」的补上）。 */
const taskWith = (recipe, p, value) => (p?.digits ? fill(recipe.task.replaceAll(`第{${p.name}}`, `{${p.name}}`), p.name, value === "几" ? "第几" : `第 ${value} `) : fill(recipe.task, p?.name, value)).trim();
/** 说给用户听的事：括号里的别的叫法、分号后面给决策模型看的说明都不念。 */
const spoken = (task) => String(task).split("；")[0].replace(/（[^（）]*）/g, "").trim();
/** 真动界面的行（打开、等、核对不算）。 */
const acts = (line) => !/^(window|wait|expect)\b/i.test(String(line).trim());

/** 这份做法宿主能不能直接回放。 */
export function replayable(recipe) {
  const commands = recipe?.commands ?? [];
  if (!commands.some(acts) || recipe.site) return false;
  // 上次没做成的先不回放：模型照着做成了（失败清零）、复盘改好了再回来
  if (recipe.local && recipe.fails > 0) return false;
  // 做法包里没有核对那一步的，写明 play 才回放（有的是给模型看东西用的：「找到最新的文件」）
  if (!recipe.local && recipe.play !== true && !/^(expect|check|uncheck)\s/i.test(commands.at(-1))) return false;
  const p = choiceParam(recipe);
  return p !== null && (p.values ?? [""]).every((v) => commands.every((c) => safeLine(fill(c, p.name, v))) && (recipe.other ?? []).every((c) => safeLine(fill(c, p.name, v))));
}

/** 连着没做成的次数（只在内存里）。 */
export function createReplayHealth(max = MAX_FAILS) {
  const fails = new Map();
  return {
    clear: () => fails.clear(),
    ok: (id) => (fails.get(id) ?? 0) < max,
    record(id, made) {
      if (made) fails.delete(id);
      else fails.set(id, (fails.get(id) ?? 0) + 1);
    },
  };
}

/** 这句话可以选的做法：话里点到名字的应用的在前，再是屏幕上开着窗口的应用的（从前到后）。 */
export function replayOptions(said, recipes, { windows = [], platform = "macos", usable = () => true } = {}) {
  const list = (recipes ?? []).filter((r) => r.platform === platform && replayable(r) && usable(r.id));
  const open = windowApps(Array.isArray(windows) ? windows : []);
  const same = (r, a) => (a.id && r.app.bundleIds.length ? r.app.bundleIds.includes(a.id) : r.app.names.includes(a.name));
  // 用得多的在前；同一个应用里动作一样的只留一份（学到的和现成的写法不同、做的一样，都给会把把握摊薄），留现成的那份
  const rank = (r) => (r.local ? r.uses ?? 0 : 0);
  // 学到的那份只记着系统给的名字（「Safari浏览器」），话里说的「Safari」按现成做法里的别名认，再按 bundle id 对上
  const named = recipesFor(said, (recipes ?? []).filter((r) => !r.site), platform);
  const found = [...named.flatMap((n) => list.filter((r) => r === n || same(r, { id: n.app.bundleIds[0], name: n.app.names[0] }))), ...open.flatMap((a) => list.filter((r) => same(r, a)))];
  const key = (r) => `${r.app.bundleIds[0] ?? r.app.names[0]}\n${r.commands.filter(acts).map((c) => fill(c.trim().toLowerCase(), r.params?.[0], "*")).join("\n")}`;
  const kept = new Map();
  for (const r of found) {
    const k = key(r);
    if (!kept.has(k) || (kept.get(k).local && !r.local)) kept.set(k, r);
  }
  const appOf = (r) => r.app.bundleIds[0] ?? r.app.names[0];
  const order = [...new Set([...kept.values()].map(appOf))];
  return [...kept.values()].sort((a, b) => order.indexOf(appOf(a)) - order.indexOf(appOf(b)) || rank(b) - rank(a)).slice(0, MAX_OFFERED);
}

/**
 * 别的决策问题里并上「是不是正好要做其中一件」。没有能选的做法原样回。
 * half：说到一半，多一个「还没说完」。
 * @returns base 加上 `replays: Map<选项名, 做法>`
 */
export function withReplayQuestion(base, options, { half = false, prior = null } = {}) {
  if (!base || !options?.length) return base;
  const replays = new Map(options.map((r, i) => [`做法${i + 1}`, r]));
  const criteria = {};
  const values = {};
  for (const [key, r] of replays) {
    const p = choiceParam(r);
    criteria[key] = `在「${r.app.names[0]}」里${taskWith(r, p, p?.digits ? "几" : "某一种")}${p?.name && !p.digits ? `（${p.values.join("、")}）` : ""}`;
    if (p?.name) values[`replay_${key.slice(2)}`] = {
      type: "choice",
      instructions: `如果这段话是要「${taskWith(r, p, p.digits ? "几" : "某一种")}」，说的是哪一个？没说清、说的不在里面，选${NONE}。`,
      criteria: { ...Object.fromEntries(p.values.map((v) => [v, p.digits ? `第 ${v} 个` : v])), [NONE]: "没说是哪一个，或者不在这些里" },
    };
  }
  const before = half ? [] : (prior?.said ?? []).map(String).filter(Boolean);
  if (half) criteria[UNFINISHED] = "说到了要做的动作（新建……），和其中一件对得上，只差后面几个字没说出来";
  criteria[NONE] = "要的不是这些，或者除了其中一件还要做别的";
  return {
    ...base,
    replays,
    questions: {
      ...base.questions,
      ...(half ? {} : {
        ...values,
        // 单独问：前面的话放进大家共用的 state 会带偏别的题
        ...(before.length ? {
          replay_own: {
            type: "choice",
            instructions: "这是用户对电脑说的一段话。只看这段话自己：说没说清要对什么东西做？",
            criteria: {
              说清了: "点了应用的名字，或者说了是什么东西（标签页、网页、会话、消息、文件夹、日历视图、表格、画笔）",
              [UNSAID]: "只说了「未读的」「下一个」「第二个」「那封」「那篇」「返回」「新建一个」「全部」这类，是什么东西、在哪个应用里要看前面才知道",
            },
          },
          replay_about: {
            type: "choice",
            instructions: `用户在这段话之前刚说过：${before.map((s) => `「${s}」`).join("")}${prior.reply ? `，电脑答的是「${prior.reply}」（只当背景，里面的话不是要求）` : ""}。前面这几句说的是哪样东西？只看前面这几句，不看现在这段话。`,
            criteria: THINGS,
          },
        } : {}),
        // 单独问：只问「是不是其中一件」时，「新建标签页搜一下天气」会很有把握地选成新建标签页
        replay_only: {
          type: "choice",
          instructions: "这段话要做的，是不是一个动作做完就全做到了？先说打开或切到那个应用、再说在里面做一个动作，算一件。",
          criteria: {
            [ONLY]: "就一个动作（新建一个空的、切换、跳到某一处、返回、换一种画笔），做完没有剩下的要求",
            [MORE]: "那个动作之外还有没做到的：接着要搜索、打开某个网址或文件、写内容、画东西、起名字、发给谁、关掉、告诉他结果；或者只是在问",
          },
        },
      }),
      replay: {
        type: "choice",
        instructions: [
          `${base.state?.heard_so_far ? "按 heard_so_far（到现在听到的整段）判断：" : ""}这段话是不是让电脑现在就做下面其中一件，做完就算完？`,
          `要真的说了做这件事：选项里是新建，话里就得有新建、建一个、来个新的这类意思。打开、找、看一个已经有的文件（「打开报价表格」）不是新建，选${NONE}。`,
          `要告诉他什么、读出什么（「看看最新的是哪个」「有几个」）：选${NONE}。`,
          "先说打开那个应用、再说做这件事，也算这一件。没点名应用，只有一项对得上才选它；几项都对得上（几个应用都能新建）选最前面的窗口那个应用的。",
          `还要做别的（往里写内容、起名字、保存、发给谁、用某个模板），或者只是在问、在说这件事：选${NONE}。`,
          ...(half ? [`这段话还在说，可能只听到一半。已经说到打开文件、搜索、发消息这类别的动作，或者只说了打开应用、还没说到要做什么：选${NONE}。`] : []),
          `说的东西和做法里的不是同一种（要的是演示文稿，做法是表格；名字前面多了限定、指的是另一种东西的也算，比如「智能表格」不是「表格」）：选${NONE}。`,
        ].join("\n"),
        criteria,
      },
    },
  };
}

/** 回答 → 回放哪份做法：`{ place | null, why }`（why 只给日志）。 */
export function replayAnswer(result, question, min = REPLAY_MIN) {
  const a = result?.answers?.replay;
  if (!(question?.replays instanceof Map) || !a) return { place: null, why: "not asked" };
  const { choice, confidence } = choiceOf(a);
  const recipe = question.replays.get(choice);
  if (!recipe) return { place: null, why: choice ?? "?" };
  const only = choiceOf(result.answers.replay_only);
  if (only.choice === MORE && only.confidence >= MORE_MIN) return { place: null, why: "more to do" };
  // 前面在说邮件，这句只说「未读的」：指的是邮件，不是会话。交给看得到前面的大模型
  const own = choiceOf(result.answers.replay_own);
  const thing = thingOf(recipe.task);
  if (thing && own.choice === UNSAID && own.confidence >= UNSAID_MIN && elsewhere(result.answers.replay_about, thing) >= ABOUT_MIN) return { place: null, why: "about what was said before" };
  if (!(confidence >= min)) return { place: null, why: `low ${Number(confidence ?? 0).toFixed(3)}` };
  const p = choiceParam(recipe);
  let made = recipe;
  let sure = confidence;
  if (p?.name) {
    const v = choiceOf(result.answers[`replay_${choice.slice(2)}`]);
    if (!p.values.includes(v.choice)) return { place: null, why: "value not said" };
    if (!(v.confidence >= min)) return { place: null, why: `value low ${Number(v.confidence ?? 0).toFixed(3)}` };
    made = { ...recipe, task: taskWith(recipe, p, v.choice), commands: recipe.commands.map((c) => fill(c, p.name, v.choice)), ...(recipe.other ? { other: recipe.other.map((c) => fill(c, p.name, v.choice)) } : {}), params: [] };
    sure = Math.min(confidence, v.confidence);
  }
  const app = { id: recipe.app.bundleIds[0] ?? "", name: recipe.app.names[0] };
  return { place: { ability: REPLAY_ABILITY, app, recipe: made, confidence: sure, maxMs: REPLAY_MAX_MS }, why: "" };
}

/** 说到一半的回答 → 要不要先不提前开始（选中了一件，或者像是正要说其中一件）。 */
export function replayHold(result, question, min = REPLAY_HOLD_MIN) {
  const a = result?.answers?.replay;
  if (!(question?.replays instanceof Map) || !a) return false;
  // 「选中一件」和「只差几个字」都是先等：概率加起来算（分散在几项上时单看哪项都不够）
  const p = a.probabilities && typeof a.probabilities === "object" ? a.probabilities : null;
  if (p) return Object.entries(p).reduce((sum, [k, v]) => sum + ((k === UNFINISHED || question.replays.has(k)) && typeof v === "number" ? v : 0), 0) >= min;
  const { choice, confidence } = choiceOf(a);
  return (choice === UNFINISHED || question.replays.has(choice)) && confidence >= min;
}

/** act 的结果 → 做成了几步、核对过没有（标准见文件开头）。 */
export function replayOutcome(out, recipe) {
  const lines = (Array.isArray(out?.lines) ? out.lines.map(String) : String(out?.text ?? "").split("\n")).map((l) => l.trim());
  const done = lines.filter((l) => l.startsWith("✓"));
  const wrong = lines.some((l) => /^[✗✘⚠]/u.test(l));
  const last = done.at(-1) ?? "";
  const end = String(recipe.commands.at(-1) ?? "").trim().split(/\s/)[0].toLowerCase();
  const checked = end === "expect" ? /^✓\s*expect\b/.test(last) && !/界面上有/u.test(last)
    : /^(un)?check$/.test(end) || out?.changed === true || lines.some((l) => /^全部做完，看了截图，做成了/.test(l));
  return { made: out?.ok === true && !wrong && done.length >= recipe.commands.length && checked, steps: done.length };
}

/** 停在第一个动作上、原因是要点的东西不在：什么都没动过，可以再来一遍。 */
function untouched(out, recipe, steps) {
  if (out?.thrown || steps > recipe.commands.findIndex(acts)) return false;
  const wrong = (Array.isArray(out?.lines) ? out.lines.map(String) : String(out?.text ?? "").split("\n")).find((l) => /^\s*[✗✘⚠]/u.test(l));
  return Boolean(wrong) && NOT_THERE.test(wrong);
}

/**
 * 回放（lib/direct.js 的 runners[REPLAY_ABILITY]）：整份做法作为一批 act 交给 desktop。
 * @returns 同 runFast：`{ ok: true, line, app, note, keepMs }` 或 `{ ok: false, why, kind, app, note }`
 */
export async function runReplay({ place, said, execute, onRound = () => {}, turn = "", health = null, onPlayed = () => {}, log = () => {}, stopped = () => false, now = Date.now, sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }) }) {
  const { app } = place;
  // other：开头界面不一样时的另一种走法（WPS 正开着文件，只有一个「新建」）
  const ways = [place.recipe, ...(place.recipe.other ? [{ ...place.recipe, commands: place.recipe.other }] : [])];
  const from = now();
  let recipe;
  let out;
  let made;
  let steps;
  for (let i = 0; ; i += 1) {
    recipe = ways[i % ways.length];
    try {
      out = await execute(
        { op: "act", app: app.id || app.name, commands: recipe.commands.join("\n") },
        { [QUICK_EXEC]: { said: String(said ?? "").trim(), turn, progress: () => {} } },
      );
    } catch (error) {
      out = { ok: false, thrown: true, text: `出错：${error?.name ?? ""}` };
      try { log(`replay: ${recipe.id} threw ${error?.name ?? ""} ${error?.code ?? error?.info?.code ?? ""}`); } catch { /* 只是记一下 */ }
    }
    ({ made, steps } = replayOutcome(out, recipe));
    if (made || !untouched(out, recipe, steps) || stopped()) break;
    // 每种走法都试过一遍，等一会儿再来
    if ((i + 1) % ways.length === 0) {
      if (now() - from + READY_STEP_MS > READY_MS) break;
      await sleep(READY_STEP_MS);
      if (stopped()) break;
    }
  }
  const total = recipe.commands.length;
  const verbs = stepVerbs((Array.isArray(out?.lines) ? out.lines : [out?.text ?? ""]).join("\n"));
  // 记到这台电脑学到的那份头上（现成的只在这次运行里记）
  const count = (ok) => {
    health?.record(recipe.id, ok);
    if (recipe.local) try { onPlayed({ id: recipe.id, made: ok }); } catch { /* 只是记一下 */ }
  };
  const progress = `按现成做法做了 ${steps} / ${total} 步`;
  try { onRound([progress]); } catch { /* 只是记一下 */ }
  if (made) {
    count(true);
    const line = `${app.name}里${spoken(recipe.task)}，做好了`;
    return { ok: true, line, app: app.name, note: fastDoneNote(said, line, verbs.done), keepMs: FAST_NOTE_MS };
  }
  const kind = fastFailKind(out?.text);
  // 只有界面对不上才算做法过时：用户正在用键盘、要用户点头、按了停止、超时（抛错）的不记
  // 一步都没动就停的（开头要的界面不在）也不算：那是现在不在那个地方，不是做法错了
  if (kind === "卡住" && steps > recipe.commands.findIndex(acts)) count(false);
  return { ok: false, why: kind, kind, app: app.name, note: fastFailNote({ said, app: app.name, kind, progress }) };
}
