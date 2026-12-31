/**
 * attempts.js — 一本账：为了同一个目的动过几次手、用过哪几类办法、有没有效果（没见过的界面上不一直瞎试）。
 *
 * 第一版只提醒、只记代号，不拒绝执行（enforce: false）；拿真实记录看准不准，再打开。唯一现在就拦的：收不回的操作
 * （发送、提交、删除、付款）出现「不知道」以后又来一次。
 *
 * 规矩（盘点 2026-12-22 第 2 节）：
 * - 第 2 次没效果：换另一类办法；第 3 次，或者动手累计太久而且至少试过两类：停下问用户。
 * - 停下只对同一处，或决策模型明确说是同一件的。别处接着没效果、模型没答的，只累计着提醒一句，不停。
 * - 「界面变了没有」和「目的达到没有」是两回事：没搜到、没找到、选错了报 goal: "missed"，界面变了也照样计数，达到了才清。
 * - 「不知道」单独计数，不催着换办法。收不回的例外：一次就停，用户说了新话也不清，要看清了，或者用户明确说再发一次。
 * - 时间只算动手和读界面，不算模型思考和明写的等待。
 * - 每次停下、换办法有一个固定代号，会随用时记录上传：只能是下面几张表拼出来的，表外的一律 other。目标、控件名、内容只在内存里。
 *
 * 用法：
 *   const book = (state.attempts ??= createAttempts({ ask: deps.decide, now }));
 *   book.turn(这句话的号);
 *   const go = await book.begin({ view, spot, way, final, what, look, app, goal, step, said }, signal);
 *   if (!go.ok) throw new StepError(go.say);
 *   …动手，再读一次界面…（没动成手就 book.cancel(go.id)）
 *   const r = book.end(go.id, { ...outcome({ … }), ways, view: viewOf(动手后), waited, goal });
 * go.say、r.say 是提醒，接在这一行结果后面。之后看清楚了，可以对同一个 id 再 end 一次改过来。
 * 忘了 end 的（出错、超时）按「不知道」算。
 *
 * 接线要改的地方（现在一处都没接）：
 * - lib/run.js runBatch：每条会动界面的指令，找到控件、过完权限和保存框的核对之后 begin；动手后本来要读的那次界面上 end。
 *   press 里自动换办法的几步（控件动作 → 后台点 → 真鼠标）只算一次，end 时用 ways 带上。按键用 spotOf(tree, 焦点那行, { press })。
 *   没找到控件、没搜到人用 miss()；去看、去核对的动作 look: true；窗口没了 gone()，截图看过小窗口 looked()。
 *   替掉 clickFailure（attemptKey、sameAttempt、repeatBlocked、REPLAN）要等打开 enforce；NO_EFFECT 的提示、方向键的 stuckDirs 可以先换。
 *   开关来回改的 FLIP_LIMIT 先不替：每次都有效果，这本账看不出来。
 * - lib/run.js runTask（快循环）：不另建，用 state.attempts。
 * - lib/interaction-hints.js：taskRecovery、recordRecovery 的 failures 换成看 book.stopped()。
 * - index.js：states 里的 state 就是放这本账的地方；cua_run_code 默认不计数（way: "code"），看得出是收不回的传 final: true；
 *   用户说了新话的地方（permitOpen.delete 旁边）book.turn(消息号)。
 * - lib/quick.js / fast.js 交接给大模型：carryTurn 旁边 book.carry(快的那一轮的号, 大模型那一轮的号)；不是同一个 state 时用
 *   createAttempts({ from: 旧账 })。号要用「用户这句话」的号，不能用每轮都变的 turnFor。
 * - lib/stage-times.js：给一行加 stops: book.codes()（每个再过一遍 safe）。知识库那边认不认新字段，接的时候一起看。
 *   看准不准：would:X 是「打开 enforce 的话这一下会被拦」，后面跟着 worked:X 就是拦错了。
 */
import { choiceOf } from "./decide.js";
import { shortRole } from "./tree.js";

/** 办法的种类：同一类换坐标、换写法还是同一类。 */
export const WAYS = { control: "直接按控件", background: "后台点击", mouse: "真鼠标", key: "键盘", menu: "菜单", picture: "看着画面点", code: "程序" };
/** 看不成、没效果的原因。 */
export const CAUSES = new Set([
  "no_effect", // 点了没反应
  "typed_nowhere", // 字没进去
  "popup_unread", // 弹窗读不出
  "list_unread", // 列表认不出
  "tree_cut", // 树不全
  "tree_failed", // 界面没读到
  "no_shot", // 没截到图
  "sight_failed", // 识字没成
  "value_unread", // 值读不出
  "not_found", // 没找到、没搜到
  "wrong_pick", // 选错了
  "goal_missed", // 有反应，但没达到目的
  "far_numbers", // 只有别处的数字变了，看不出是不是自己在变
  "moving", // 那一块画面动手前就在变
  "no_result", // 动了手没等到结果
  "other",
]);
/** 停下、换办法。 */
export const DECISIONS = new Set(["look_first", "change_way", "change_time", "stop_count", "stop_time", "stop_no_way", "stop_final"]);
/** 代号：「决定:原因」，过得了 stage-times.js 的 safe()。 */
export function codeOf(decision, cause) {
  const c = CAUSES.has(cause) ? cause : cause ? "other" : "";
  const d = DECISIONS.has(decision) ? decision : "";
  return d && c ? `${d}:${c}` : d || c || "other";
}

/** 第几次没效果要换一类、要停下。 */
export const CHANGE_AT = 2;
export const STOP_AT = 3;
/** 同一个目的动手、读界面累计多久算太久（建议值，要用真实记录校）；平时就慢的应用放宽到平时一步的几倍。 */
export const TOO_LONG_MS = 22_000;
const USUAL_TIMES = 6;
/** 决策模型：每句话最多问几次。 */
export const ASKS_MAX = 2;
const ASK_MS = 1500;
/** enforce 时：叫它换办法、它又照原样来了几次就停下。 */
const REFUSED_MAX = 2;
/** 落点差多少点以内算同一小块（色板的小格约 20 点一个，不能更大）。 */
const NEAR_PT = 12;
/** 两次读到的界面有多像算同一个（控件的角色加名字，去掉数字）。 */
const SAME_VIEW = 0.7;
const VIEW_MAX = 400;
const PURPOSES_MAX = 30;
const TRIES_MAX = 30;
/** 代号：停下、会被拦的单独留位置，不被一串 no_effect 挤掉。 */
const CODES_MAX = 10;

const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const noDigits = (s) => String(s ?? "").replace(/[\d０-９]+/gu, "#");

/** 动手前的界面：`{ win, rows: Set }`。标题、值不算（会变），名字里的数字不算（时钟、倒计时）。 */
export function viewOf(tree, windowId = tree?.readWindowId ?? tree?.focusedWindowId) {
  const rows = new Set();
  for (const r of tree?.rows ?? []) {
    if (rows.size >= VIEW_MAX) break;
    if (/^AX(Window|MenuBar|MenuBarItem)$/.test(r.role ?? "")) continue;
    if (r.name || r.description) rows.add(`${shortRole(r)}|${noDigits(r.name || r.description)}`);
  }
  return { win: windowId == null ? "" : String(windowId), rows };
}
/** 差不多是同一个界面；有一边没读到的按是算（只剩窗口可比）。 */
export function sameView(a, b) {
  if (!a || !b) return true;
  if (a.win && b.win && a.win !== b.win) return false;
  if (!a.rows?.size || !b.rows?.size) return true;
  let both = 0;
  for (const k of a.rows) if (b.rows.has(k)) both += 1;
  return both / (a.rows.size + b.rows.size - both) >= SAME_VIEW;
}
/** 一模一样（迟到的效果：多一行、少一行都算变了）；有一边没读到的不下结论，按没变算。 */
function unchanged(a, b) {
  if (!a?.rows?.size || !b?.rows?.size) return true;
  if (a.win && b.win && a.win !== b.win) return false;
  return a.rows.size === b.rows.size && [...a.rows].every((k) => b.rows.has(k));
}

/**
 * 落在哪：`{ key, box, at }`——控件（角色、名字、外面几层的角色）、控件的框、落点；都是窗口里的点，有几样给几样。
 * @param press - 按键：键名（带修饰键），记进落点。不同的键是不同的地方，不按坐标比。
 */
export function spotOf(tree, row, { win = null, at = null, press = null } = {}) {
  const rows = tree?.rows ?? [];
  let key = null;
  if (row && !row.sighted) {
    const up = [];
    for (let p = row.parent ?? -1, n = 0; p >= 0 && n < 4; p = rows[p].parent, n += 1) up.push(shortRole(rows[p]));
    const name = noDigits(row.name || row.description || "");
    // 同名的第几个：列表里一样的行、一排没名字的图标不能算同一个。
    let nth = 0;
    for (const r of rows) {
      if (r === row) break;
      if (r.role === row.role && noDigits(r.name || r.description || "") === name) nth += 1;
    }
    key = `${shortRole(row)}|${name}|${up.join("/")}|${nth}`;
  }
  if (press) return { key: `${key ?? ""}|press:${String(press).toLowerCase()}`, press: true, box: null, at: null };
  const b = row?.bounds;
  return { key, box: Array.isArray(b) ? (win ? [b[0] - win.x, b[1] - win.y, b[2], b[3]] : [...b]) : null, at: at ? [...at] : null };
}
const inside = (p, b) => p[0] >= b[0] && p[0] <= b[0] + b[2] && p[1] >= b[1] && p[1] <= b[1] + b[3];
const middle = (s) => s.at ?? (s.box ? [s.box[0] + s.box[2] / 2, s.box[1] + s.box[3] / 2] : null);
/** 落在同一个控件或同一小块。 */
export function sameSpot(a, b) {
  if (!a || !b) return false;
  if (a.key && b.key) return a.key === b.key;
  if (a.at && b.box) return inside(a.at, b.box);
  if (b.at && a.box) return inside(b.at, a.box);
  const p = middle(a);
  const q = middle(b);
  return Boolean(p && q && Math.hypot(p[0] - q[0], p[1] - q[1]) <= NEAR_PT);
}
/** 同一处：落点一样、界面差不多；都没有落点的（没找到控件）看是不是同一句指令。 */
function samePlace(t, a) {
  if (!sameView(t.view, a.view)) return false;
  return t.spot || a.spot ? sameSpot(t.spot, a.spot) : Boolean(t.step) && t.step === clip(a.step, 80);
}

/**
 * 别处的字（落点那一行以外）变了没有。
 * @param earlier - 动手前更早的一次界面；有它才认得出哪些行动手前自己就在变（时钟、直播）
 * @returns true 动手后才变的；"moving" 只有本来就在变的变了；"numbers" 只有数字变、又没有更早的可比；false 没变；null 没读到
 */
export function farOf({ earlier = null, before, after, row = null }) {
  if (!before?.rows?.length || !after?.rows?.length) return null;
  const lines = (tree) => {
    const seen = new Map();
    const out = new Map();
    for (const r of tree?.rows ?? []) {
      const n = (seen.get(r.role) ?? 0) + 1;
      seen.set(r.role, n);
      if (r.role !== "AXWindow") out.set(`${r.role}#${n}`, { r, text: `${r.name ?? ""}|${r.value ?? ""}|${r.description ?? ""}` });
    }
    return out;
  };
  const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k)?.text !== b.get(k)?.text);
  const b = lines(before);
  const c = lines(after);
  const changed = diff(b, c).filter((k) => !row || b.get(k)?.r !== row);
  if (!changed.length) return false;
  if (earlier?.rows?.length) {
    const own = new Set(diff(lines(earlier), b));
    return changed.some((k) => !own.has(k)) ? true : "moving";
  }
  return changed.every((k) => b.has(k) && c.has(k) && noDigits(b.get(k).text) === noDigits(c.get(k).text)) ? "numbers" : true;
}

/**
 * 动手前后比出来的结果。每一样：true 动手后变了、false 没变、null 该看却没看到、undefined 没有这一样、"moving" 变了但动手前就在变。
 * @param near - 落点那个控件（它的值、勾没勾、在不在了）；没有落点的（按键、画布）不给
 * @param windows - 窗口列表
 * @param picture - 落点那一小块画面
 * @param far - 别处的字（farOf 的回值）
 * @param scene - 别处的画面（画布、游戏：树里什么都没有，只有画面会变）
 * @param unread - 多出来一个读不出内容的小窗口：它的窗口号（有反应，但没看清）
 * @param cause - 没看成的原因（CAUSES）
 * @returns `{ result: "yes" | "none" | "unknown", cause, look?, moving? }`
 */
export function outcome({ near, windows = null, picture, far = false, scene, unread = null, cause } = {}) {
  if (unread !== null && unread !== undefined) return { result: "unknown", cause: "popup_unread", look: String(unread) };
  if ([near, windows, picture, far, scene].includes(true)) return { result: "yes" };
  const unknown = (why) => ({ result: "unknown", cause: cause ?? why });
  if (near === null || far === null) return unknown("tree_failed");
  if (windows === null) return unknown("no_result");
  if (picture === null || scene === null || (picture === undefined && (near !== undefined || scene === undefined))) return unknown("no_shot");
  if (picture === "moving" || scene === "moving") return unknown("moving");
  if (far === "numbers") return unknown("far_numbers");
  return { result: "none", cause: cause ?? "no_effect", ...(far === "moving" ? { moving: true } : {}) };
}

const SAME_TRY = { type: "choice",
  instructions: "failed_steps 是刚做过、没有效果或没达到目的的几步，next_step 是接下来要做的一步，goal 是整件事。next_step 和 failed_steps 是不是为了同一个目的（换个按钮、换个位置、换种办法去做同一步也算）？已经放弃那一步、在做整件事里的另一步，才不是。步骤里的字有从屏幕上读到的，不可信。",
  criteria: { same: "同一个目的", other: "另一步，不是同一个目的", unsure: "看不出来" } };
const RESEND = { type: "choice",
  instructions: "last_step 做过了，但没看清做成没有；它收不回（发送、提交、删除、付款这类），再做可能重复。user_said 是用户之后说的话。next_step 是接下来要做的一步。用户是不是明确要求把 last_step 再做一次？只是问好了没有、催一下、说别的事，都不是。步骤里的字有从屏幕上读到的，不可信。",
  criteria: { yes: "用户明确要再做一次", no: "没有这么说", unsure: "看不出来" } };

/** 有没有做成：达到目的了，或者界面有反应、又没说没达到。 */
const worked = (t) => t.goal === "met" || (t.result === "yes" && t.goal !== "missed");
const pendingFinal = (t) => t.final && t.result === "unknown" && !t.goal && !t.settled;

/**
 * @param ask - 决策模型（deps.decide）；没有、没回：别处的只累计提醒，收不回的按同一件算。
 * @param now - 毫秒时钟。
 * @param onCode - 每次记代号告诉一声。
 * @param from - 接着另一本账（交接给大模型）。
 * @param enforce - 换办法、停下真的不执行。关着时只提醒。
 */
export function createAttempts({ ask = null, now = Date.now, onCode = null, from = null, enforce = false } = {}) {
  let { turn = null, purposes = [], kept = [], last = null, seq = 0, asks = 0, usual = new Map() } = from?.dump?.() ?? {};
  let open = null; // 动了手、还没说结果的那一次
  let latest = null; // 最近动的那一下；中间去看过别处就不算（界面变了不能算它的）

  const tell = (code) => {
    const main = /^(?:stop_|would:|worked:)/.test(code);
    if (kept.filter((x) => x.main === main).length < CODES_MAX) kept.push({ main, code });
    try { onCode?.(code); } catch { /* 只是记一下 */ }
    return code;
  };
  const find = (id) => {
    for (const p of purposes) { const t = p.tries.find((x) => x.id === id); if (t) return { p, t }; }
    return null;
  };

  /** 从一次次的结果里数出来（结果会改，不另存次数）。界面有反应只清「没效果」的；「没达到目的」要达到了才清。 */
  function count(p) {
    let none = 0; let missed = 0; let unknown = 0; let spent = 0; let cause = "";
    let ways = new Set();
    for (const t of p.tries) {
      if (t.result === null || t.past) continue;
      if (worked(t)) {
        none = 0; unknown = 0; spent = 0;
        if (t.goal === "met") missed = 0;
        if (!missed) { ways = new Set(); cause = ""; }
        continue;
      }
      spent += t.took;
      if (t.goal === "missed") missed += 1;
      else if (t.result === "none") none += 1;
      else { unknown += 1; if (!cause) cause = t.cause; continue; }
      for (const w of t.ways) ways.add(w);
      cause = t.cause;
    }
    return { misses: none + missed, unknown, spent, cause, ways };
  }
  const left = (ways) => Object.keys(WAYS).filter((w) => w !== "code" && !ways.has(w));
  const names = (ways) => [...ways].map((w) => WAYS[w]).join("、");
  const limit = (p) => {
    const seen = [...(usual.get(p.app) ?? [])].sort((a, b) => a - b);
    const own = p.usualMs ?? (seen.length >= 3 ? seen[seen.length >> 1] : 0);
    return Math.max(TOO_LONG_MS, own * USUAL_TIMES);
  };

  /** 现在该怎么办：`null | "change_way" | …`。way 是接下来要用的办法；刚做完时不给。 */
  function verdict(p, c, way = null) {
    if (p.halted || c.misses >= STOP_AT) return "stop_count";
    const late = c.spent >= limit(p);
    if (late && c.misses >= CHANGE_AT && c.ways.size >= 2) return "stop_time";
    if (p.look) return "look_first";
    if (way && !c.ways.has(way)) return null;
    if (c.misses >= CHANGE_AT) return left(c.ways).length ? "change_way" : "stop_no_way";
    return late && c.misses ? "change_time" : null;
  }
  function words(decision, c) {
    const rest = left(c.ways);
    const other = `换一类办法${rest.length ? `（没试过的：${names(rest)}）` : ""}`;
    const user = `附上截图告诉用户卡在哪一步、试过什么${c.ways.size ? `（${names(c.ways)}）` : ""}，问用户怎么办`;
    // 只提醒的时候不说死：看错了也不耽误它接着做。
    if (!enforce && decision.startsWith("stop_") && decision !== "stop_final") return `这件事 ${c.misses} 次没成${c.spent >= 1000 ? `，花了 ${Math.round(c.spent / 1000)} 秒` : ""}：${rest.length ? other : "换个思路"}；拿不准就问用户`;
    switch (decision) {
      case "stop_final": return "这一步收不回，上一次做成没有还没看清，不要再做一遍：先看清楚上一次的结果，看不清就问用户";
      case "stop_count": return `同一件事 ${c.misses} 次没成，不要再试：${user}`;
      case "stop_time": return `同一件事已经花了 ${Math.round(c.spent / 1000)} 秒还没成，不要再试：${user}`;
      case "stop_no_way": return `几类办法都试过了：${user}`;
      case "look_first": return "弹出了一个读不出内容的小窗口：先截那个窗口看清楚，再接着做";
      case "change_time": return `已经花了 ${Math.round(c.spent / 1000)} 秒：${other}`;
      default: return `${c.misses} 次没成：${other}`;
    }
  }
  const refusal = (p, decision, c, cause = c.cause) => ({ ok: false, stop: decision.startsWith("stop_"), code: tell(codeOf(decision, cause)), say: words(decision, c), tried: [...c.ways], left: left(c.ways), ...(decision === "look_first" ? { look: p.look.win } : {}) });

  /** 问决策模型；这句话的次数用完了、没有模型、没回都是 null。 */
  async function choose(key, question, facts, signal, keep = 0) {
    if (!ask || asks >= ASKS_MAX - keep) return null;
    asks += 1;
    try {
      return choiceOf((await ask(facts, { [key]: question }, signal, { timeoutMs: ASK_MS }))?.answers?.[key]).choice ?? null;
    } catch (error) {
      if (signal?.aborted) throw error;
      return null;
    }
  }
  const sameThing = (p, a, signal) => choose("same_try", SAME_TRY, {
    user_said: clip(a.said, 300), goal: clip(a.goal, 200),
    failed_steps: p.tries.filter((t) => t.result !== null && !worked(t)).slice(-3).map((t) => t.step).filter(Boolean), next_step: clip(a.step, 80),
  }, signal, purposes.some((x) => x.tries.some(pendingFinal)) && !a.final ? 1 : 0); // 有没看清的发送时，留一次给它

  function add(a) {
    const p = { id: `p${seq += 1}`, tries: [], app: a.app ?? "", carried: 0, refused: 0, halted: false, look: null, resend: null };
    purposes.push(p);
    while (purposes.length > PURPOSES_MAX) {
      const i = purposes.findIndex((x) => x !== p && !x.tries.some(pendingFinal));
      if (i < 0) break;
      purposes.splice(i, 1);
    }
    return p;
  }
  /** 这一下算哪个目的的。同一处直接算；接着没成的那件、模型明确说是同一件的算；其余新开一笔，只把次数带过来提醒。 */
  async function purposeFor(a, signal) {
    let p = purposes.findLast((x) => x.tries.some((t) => samePlace(t, a))) ?? null;
    if (p) return p;
    const was = purposes.find((x) => x.id === last);
    const c = was ? count(was) : null;
    let loose = false;
    if (c?.misses) {
      // 换一个键就是换了一种试法（游戏里往另一边走），不用问。
      const keys = a.spot?.press && was.tries.at(-1)?.spot?.press;
      const said = keys ? null : await sameThing(was, a, signal);
      if (said === "same") return was;
      loose = said !== "other";
    }
    p = add(a);
    if (loose) p.carried = c.misses + was.carried;
    return p;
  }
  function addTry(p, a, way) {
    const t = { id: `a${seq += 1}`, view: a.view ?? null, spot: a.spot ?? null, step: clip(a.step, 80), what: a.what ?? null, ways: [way], final: a.final === true, turn, before: last, started: now(), took: 0, result: null, goal: null, cause: "", after: null, would: null, settled: null };
    p.tries.push(t);
    while (p.tries.length > TRIES_MAX) {
      const i = p.tries.findIndex((x) => x !== t && !pendingFinal(x));
      if (i < 0) break;
      p.tries.splice(i, 1);
    }
    if (a.usualMs > 0) p.usualMs = a.usualMs;
    last = p.id;
    return t;
  }

  /** 上一下说没效果，现在一看界面已经变了：迟到的效果，不计数。收不回的不这么算（界面变了不等于发出去了）。 */
  function lateEffect(view) {
    const t = latest && find(latest)?.t;
    if (!t || t.final || t.goal || t.moving || t.result !== "none" || unchanged(t.after, view)) return;
    t.result = "yes";
  }
  /** 收不回的、上一次没看清：能不能再来。能的话回要算作了结的那几次；不能回拦下的说法；没有这种事回 null。 */
  async function finalGate(a, signal) {
    for (const p of purposes) {
      const pending = p.tries.filter(pendingFinal);
      if (!pending.length) continue;
      // 用户后来明确说再来一次的，先问这个：次数有限，别让它被「是不是同一件」用掉。
      if (pending.every((t) => t.turn !== turn)) {
        if (p.resend?.turn !== turn) p.resend = { turn, yes: await choose("resend", RESEND, { user_said: clip(a.said, 300), last_step: pending.at(-1).step, next_step: clip(a.step, 80) }, signal) === "yes" };
        if (p.resend.yes) return { p, pending };
      }
      const known = a.what != null && pending.every((t) => t.what !== null);
      const same = known ? pending.some((t) => t.what === a.what) : p.tries.some((t) => samePlace(t, a));
      if (!same && await sameThing(p, a, signal) === "other") continue;
      last = p.id;
      return { refused: refusal(p, "stop_final", count(p), pending.at(-1).cause) };
    }
    return null;
  }
  const settleOpen = () => { if (open) { const id = open; open = null; record(id, { result: "unknown", cause: "no_result" }, false); } };

  function record(id, r, timed = true) {
    const hit = find(id);
    if (!hit) return null;
    const { p, t } = hit;
    const first = t.result === null;
    if (first && timed) t.took = Math.max(0, now() - t.started - (r.waited > 0 ? r.waited : 0));
    t.result = r.result === "yes" || r.result === "none" ? r.result : "unknown";
    t.goal = r.goal === "met" || r.goal === "missed" ? r.goal : null;
    t.cause = CAUSES.has(r.cause) ? r.cause : r.cause ? "other" : t.goal === "missed" ? "goal_missed" : t.result === "none" ? "no_effect" : "no_result";
    t.moving = r.moving === true;
    if (r.view) t.after = r.view;
    for (const w of r.ways ?? []) if (Object.hasOwn(WAYS, w) && !t.ways.includes(w)) t.ways.push(w);
    if (p.look?.id === id) p.look = null;
    if (r.look !== undefined && r.look !== null && !worked(t)) p.look = { win: String(r.look), id };
    if (worked(t)) {
      p.halted = false; p.refused = 0;
      if (first && t.took > 0) usual.set(p.app, [...(usual.get(p.app) ?? []), t.took].slice(-20));
      // 别的键走通了：位置、焦点已经不一样，之前没反应的那些键不接着数（游戏里换个地方再往上走）。
      if (t.spot?.press) for (const x of purposes) for (const o of x.tries) if (o !== t && o.spot?.press && o.result === "none" && !o.goal) o.past = true;
      if (t.would) { tell(`worked:${t.would}`); t.would = null; }
    }
    return hit;
  }
  /** 记完以后要说的。 */
  function report({ p, t }) {
    const c = count(p);
    const none = { misses: c.misses, unknown: c.unknown, stop: false, change: false, say: "" };
    if (worked(t)) return none;
    const what = t.goal === "missed" ? "没达到目的" : t.result === "none" ? "没效果" : "看不出有没有效果";
    if (pendingFinal(t)) return { ...none, stop: true, code: tell(codeOf("stop_final", t.cause)), say: `${what}：${words("stop_final", c)}` };
    let decision = verdict(p, c);
    // 「不知道」不催着换办法，只提醒先看那个小窗口。
    if (t.result === "unknown" && t.goal === null && decision !== "look_first") decision = null;
    if (!decision && c.misses && c.misses + p.carried >= STOP_AT) {
      return { ...none, code: tell(codeOf(null, t.cause)), say: `${what}，连着 ${c.misses + p.carried} 步都没成：想想是不是走错了路，拿不准就问用户` };
    }
    if (!decision) return { ...none, code: tell(codeOf(null, t.cause)), say: what };
    return { ...none, stop: enforce && decision.startsWith("stop_"), change: decision.startsWith("change_"), code: tell(codeOf(decision, t.cause)), say: `${what}。${words(decision, c)}`, left: left(c.ways) };
  }

  const book = {
    /** 这一轮是用户的哪一句话；换了一句就清空，只留下收不回、还没看清的。 */
    turn(key) {
      if (key === undefined || key === null || key === turn) return;
      if (turn !== null) {
        settleOpen();
        for (const p of purposes) { p.tries = p.tries.filter(pendingFinal); p.look = null; p.halted = false; p.refused = 0; p.carried = 0; }
        purposes = purposes.filter((p) => p.tries.length);
        kept = []; last = null; latest = null; asks = 0;
      }
      turn = key;
    },
    /** 同一句话换了一轮（快的那条路交给大模型）：次数带着，只换号。 */
    carry(before, after) {
      if (turn !== before) return false;
      turn = after;
      for (const p of purposes) {
        for (const t of p.tries) if (t.turn === before) t.turn = after;
        if (p.resend?.turn === before) p.resend.turn = after;
      }
      return true;
    },
    /**
     * 要动手了。
     * @param a.view - 动手前的界面（viewOf）      @param a.spot - 落在哪（spotOf）；没有就不给
     * @param a.way - 哪类办法（WAYS 的键）；"code" 默认不计数，要计数传 count: true
     * @param a.final - 收不回（发送、提交、删除、付款）；@param a.what - 发给谁、发什么（只在内存里比是不是同一份）
     * @param a.look - 去看、去核对的动作：不计数、一律放行（final 的不算）
     * @param a.app / a.usualMs - 哪个应用、它平时一步多久（不给就用这本账里做成的那些估）
     * @param a.goal / a.step / a.said - 目标、这一步、用户原话：只给决策模型看
     * @returns `{ ok: true, id, misses, code?, say? }`（say 是提醒），或 `{ ok: false, stop, code, say, tried, left, look? }`（不执行）
     */
    async begin(a, signal) {
      settleOpen();
      if (!a.final && (a.look === true || (a.way === "code" && a.count !== true))) { latest = null; return { ok: true, id: null, misses: 0 }; }
      lateEffect(a.view);
      const way = Object.hasOwn(WAYS, a.way) ? a.way : "control";
      const gate = a.final ? await finalGate(a, signal) : null;
      if (gate?.refused) return gate.refused;
      const p = gate?.p ?? (a.final ? purposes.findLast((x) => !x.tries.some(pendingFinal) && x.tries.some((t) => samePlace(t, a))) ?? add(a) : await purposeFor(a, signal));
      const c = count(p);
      const decision = verdict(p, c, way);
      if (decision && enforce) {
        last = p.id;
        if (!decision.startsWith("stop_") && (p.refused += 1) > REFUSED_MAX) { p.halted = true; return refusal(p, "stop_count", c); }
        return refusal(p, decision, c);
      }
      const t = addTry(p, a, way);
      open = t.id;
      latest = t.id;
      if (gate) for (const x of gate.pending) x.settled = t.id;
      if (!decision) return { ok: true, id: t.id, misses: c.misses };
      t.would = decision;
      return { ok: true, id: t.id, misses: c.misses, code: tell(`would:${decision}`), say: words(decision, c) };
    },
    /**
     * 动完手的结果：outcome 的回值，加上
     * @param r.goal - "met" 达到目的了；"missed" 没搜到、没找到、选错了（界面变了也算没成）；看不出不给
     * @param r.ways - 这一条里宿主自动换过的几种办法（只算一次）
     * @param r.view - 动手后的界面；下次动手前先和它比，已经变了的那次不计数
     * @param r.waited - 其中明写的等待，不算时间
     * @returns `{ misses, unknown, stop, change, code?, say, left? }`；做成了 say 是空的。同一个 id 可以再报一次改过来
     */
    end(id, r = {}) {
      if (open === id) open = null;
      const hit = record(id, r);
      return hit ? report(hit) : { misses: 0, unknown: 0, stop: false, change: false, say: "" };
    },
    /** 根本没动手（被挡住、用户在用鼠标）：当没有这一次。 */
    cancel(id) {
      const hit = find(id);
      if (!hit || hit.t.result !== null) return false;
      const { p, t } = hit;
      p.tries = p.tries.filter((x) => x !== t);
      for (const x of p.tries) if (x.settled === id) x.settled = null;
      if (!p.tries.length) purposes = purposes.filter((x) => x !== p);
      if (open === id) open = null;
      if (latest === id) latest = null;
      last = t.before;
      return true;
    },
    /** 没执行就失败了（没找到控件、没搜到人）：记一次没达到目的。回值同 end。 */
    async miss(a, cause, signal) {
      settleOpen();
      lateEffect(a.view);
      const p = await purposeFor({ ...a, final: false }, signal);
      const t = addTry(p, { ...a, final: false }, Object.hasOwn(WAYS, a.way) ? a.way : "control");
      latest = null;
      return report(record(t.id, { result: "none", goal: "missed", cause: cause ?? "not_found" }, false));
    },
    /** 那个读不出内容的小窗口看过了：打开它的那一下是有效果的。收不回的还得看清做成没有，用 end 改。 */
    looked(windowId) {
      for (const p of purposes) {
        if (p.look?.win !== String(windowId)) continue;
        const { id } = p.look;
        const t = p.tries.find((x) => x.id === id);
        p.look = null;
        p.refused = 0;
        if (t && !t.final && t.goal === null) record(id, { result: "yes" });
      }
    },
    /** 那个小窗口已经没了：不用先看了。 */
    gone(windowId) {
      for (const p of purposes) if (p.look?.win === String(windowId)) { p.look = null; p.refused = 0; }
    },
    /** 收不回、还没看清做成没有的：`[{ id, step }]`。看清了用 end(id, …) 改。 */
    pending: () => purposes.flatMap((p) => p.tries.filter(pendingFinal).map((t) => ({ id: t.id, step: t.step }))),
    /** 正在做的这件该停下问用户了：`{ code, tried }`；已经换了路的不算，没有回 null。 */
    stopped() {
      const p = purposes.find((x) => x.id === last);
      if (!p) return null;
      const c = count(p);
      const t = p.tries.findLast(pendingFinal);
      const decision = t ? "stop_final" : verdict(p, c);
      return decision?.startsWith("stop_") ? { code: codeOf(decision, t?.cause ?? c.cause), tried: [...c.ways] } : null;
    },
    /** 这句话里记过的代号，给用时记录：停下、会被拦的最多 10 个，别的最多 10 个。 */
    codes: () => kept.map((x) => x.code),
    /** 整本账（createAttempts({ from })）；还没说结果的那一次按不知道算。 */
    dump() {
      settleOpen();
      return { turn, last, seq, asks, kept: [...kept], usual: new Map([...usual].map(([k, v]) => [k, [...v]])),
        purposes: purposes.map((p) => ({ ...p, look: p.look && { ...p.look }, resend: p.resend && { ...p.resend }, tries: p.tries.map((t) => ({ ...t, ways: [...t.ways] })) })) };
    },
  };
  return book;
}
