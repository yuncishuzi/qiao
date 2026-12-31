/**
 * 快捷输入的固定会话（用户 12-22：所有快捷输入钉在一个会话里，上下文只留最近的，早的可以丢）。
 *
 * 说的、打的、连续听的每一句都进同一个会话（lib/quick.js 的 one），不再逐句判「接不接着上一件」。会话记在
 * 插件目录的 quick-session.json 里（只有会话 id 和请求号，不记用户说的话），重启、热更新以后还是它；
 * 被删了、归档了、移走了、打不开了就另建一个。
 *
 * 上下文怎么保持短：一句话开的一轮（连同插话、工具调用和结果）是一件；旧的整件整件地换成一小段「之前做过的事」
 * （哪几件、结果、在哪个应用、哪些文件，照会话记录拼，不调模型）。换法是 dsh 公开的那一条（和 lib/stale-shots.js、
 * dsh 自己的工具结果裁剪一样）：先记 compaction/prune，再追加一条替换那几个节点的消息；原来的记录还在会话文件里。
 *   - 平时等空闲（没在做、没在听）IDLE_MS 才动手，一次收一批：超过 START_TOKENS 收到 KEEP_TOKENS 左右，不是每句都改开头，
 *     改一次缓存只断一次；
 *   - 隔了 STALE_MS（和 RELATE_MS 一样 30 分钟）：之前的全收成那一小段；这期间没机会收的（重启过），下一句第一步之前收；
 *   - 一件做得太长、超过 HARD_TOKENS：在两步之间收前面的，不动正在做的这件。
 * 没做完的、暂停着还能「继续」的（open）一直留着原话和结果。系统说明不动。
 *
 * 会话文件越用越大、旧内容也要清：建了 ROLL_AGE_MS 以上，或者事件超过 ROLL_EVENTS 条，空闲时换一个新会话，把那一小段带过去接着用；
 * 换下来的旧会话（past）照 lib/quick-sessions.js 的 7 天规则清掉。QIAO_QUICK_ONE_SESSION=0 整个关掉，回到一件事一个会话。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { RELATE_MS } from "./follow.js";
import { DIRECT_COMMANDS, digest, idParts, ownWords } from "./quick-sessions.js";

/** 系统说明以外的上下文超过这么多 token 就趁空闲收一批；收到这么多左右。 */
export const START_TOKENS = 20_000;
export const KEEP_TOKENS = 8_000;
/** 一件事做到一半，超过这么多才在两步之间收前面的。 */
export const HARD_TOKENS = 60_000;
/** 做完、没人说话这么久才动手收。 */
export const IDLE_MS = 20_000;
/** 隔了这么久再说：之前的只留那一小段。 */
export const STALE_MS = RELATE_MS;
/** 会话建了这么久、或者有这么多条事件，空闲 ROLL_IDLE_MS 以后换一个新的。 */
export const ROLL_AGE_MS = 24 * 60 * 60_000;
/** 重启后从上一个会话再取那几行，只取最后一次有动静在这么久以内的。 */
const CARRY_MS = 7 * 24 * 60 * 60_000;
export const ROLL_EVENTS = 5000;
export const ROLL_IDLE_MS = 5 * 60_000;
/** 那一小段最多说几件事；每件的原话、结果最多多少字。 */
export const LINES_MAX = 12;
const ASK_CHARS = 60;
const REPLY_CHARS = 80;
/** 换下来的旧会话最多记几个；没做完的最多记几件、多久以内的。 */
const PAST_KEPT = 16;
const OPEN_KEPT = 8;
export const OPEN_MS = 7 * 24 * 60 * 60_000;
/** 重启后固定会话一时读不进来（上一个进程还没放手）最多再试几次。 */
const WAKE_TRIES = 8;
/** 不算的那一轮停下以后，过这么一会儿换掉。 */
const AWAY_MS = 200;
/** 收回、停下、让路时还没被模型读到的那几句（完整的请求号）最多记这么多个。 */
const VOID_KEPT = 200;
/** 读固定会话出错，再试这么几次才换新的。 */
const ODD_TRIES = 2;

/** 宿主写的那两种消息的来源标记（source.quick）：brief 之前做过的事；did 这句之前宿主直接做的。 */
const BRIEF_HEAD = "[Qiao] 之前做过的事（只当背景，不用接着做）：";
const DID_HEAD = "[Qiao] 这句话之前，这几件已经直接做了，写着没做完的除外（只当背景，不用再做）：";

/** 开着没有（QIAO_QUICK_ONE_SESSION=0 回到一件事一个会话）。 */
export const oneSessionOn = (env = process.env) => env.QIAO_QUICK_ONE_SESSION !== "0";

const clip = (text, max) => {
  const value = String(text ?? "").replace(/\s+/gu, " ").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
};
const pad = (n) => String(n).padStart(2, "0");
const clock = (at) => {
  if (!Number.isFinite(at)) return "";
  const d = new Date(at);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())} `;
};
/** 这个号算哪一件的（idParts）：插进正在做的那件的算那件的。 */
export const ridOf = (rpcId) => idParts(rpcId).root;

/** 换掉不算的那一句的说明（旁边的人说的、说到一半收回的）：of 是那一轮的号，「快捷输入」页上照它不列那一句。 */
const awayMessage = (of) => ({
  id: randomUUID(), role: "user",
  content: [{ type: "text", text: "[Qiao] 这里有一句不是对你说的，或者没说完就收回了，不算，不用管。" }],
  source: { kind: "qiao-desktop", form: "notice", summary: "不算的一句", quick: "away", of },
});

/**
 * 一个节点大约多少 token。dsh 的估算（heuristic）按 4 个字符一个，中文会少算一半多，只拿它记账；要不要收按这里算的：
 * 中文一个字约 0.6，别的一个字符约 0.3。图片这类没有字的用 dsh 的。
 */
export function sizeOf(event, heuristic = 0) {
  let wide = 0;
  let all = 0;
  const walk = (value) => {
    if (typeof value === "string") {
      all += value.length;
      for (let i = 0; i < value.length; i += 1) if (value.charCodeAt(i) >= 0x2e80) wide += 1;
    } else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") for (const key of ["text", "content", "arguments", "input", "args"]) walk(value[key]);
  };
  walk(event?.data?.message?.content ?? event?.data?.content);
  return Math.max(heuristic, Math.round(wide * 0.6 + (all - wide) * 0.3));
}

/** 宿主写的一条背景消息。off：这句之前没做完就停了的那件的原话（beforeStep），写在最前面。 */
function hostMessage(quick, lines, off = "", misheard = false) {
  const did = quick === "did";
  const texts = off ? [misheard ? `[Qiao] 上面「${off}」这件是宿主听错、误停的，用户没有让停：没做完的接着做，做成了的别再做一遍，再做接下来的话。` : `[Qiao] 上面「${off}」这件没做完就停下了，不用再做。接下来的话是另一件事；除非说的就是要接着做它、改它。`] : [];
  if (lines.length) texts.push([did ? DID_HEAD : BRIEF_HEAD, ...lines].join("\n"));
  return {
    id: randomUUID(), role: "user",
    content: [{ type: "text", text: texts.join("\n") || "[Qiao] 更早说过的已省略。" }],
    source: { kind: "qiao-desktop", form: "notice", summary: !did ? "之前做过的事" : lines.length ? "刚才直接做好的事" : "前面一件停下了", quick },
  };
}

const textOf = (content) => (Array.isArray(content) ? content : []).filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("");

/** 这条用户消息是不是开了一轮（往前先碰到 turn/start）；插进正在做的那一轮的不是。 */
function opensTurn(session, seq) {
  for (let i = seq - 1; i >= 0 && i > seq - 200; i -= 1) {
    const event = session.eventAt(i);
    if (event?.type === "turn/start") return true;
    if (event?.type === "step/end" || (event?.type === "user/message" && event.data?.source?.kind === "user")) return false;
  }
  return false;
}

/**
 * 会话里模型看得到的节点 → 一件一件。系统说明自成一块（fixed，不动，也把两边隔开）；宿主写的「之前做过的事」自成一块（brief）。
 * 一件从开了一轮的那句用户的话开始，到下一件之前（插话、工具调用和结果、这一轮附带的都在里面），所以整件去掉不会拆开一对调用和结果。
 * @param tokensOf - (seq) => 这个节点多少 token。
 * @returns `[{ rid, seqs, tokens, brief?, fixed? }]`，旧 → 新。
 */
export function piecesOf(session, tokensOf = () => 0) {
  const pieces = [];
  let current = null;
  const open = (piece) => {
    current = { rid: "", seqs: [], tokens: 0, ...piece };
    pieces.push(current);
  };
  for (const seq of [...(session?.surface?.nodes ?? [])]) {
    const event = session.eventAt(seq);
    const source = event?.data?.source;
    if (event?.type === "system/message" || event?.type === "developer/message") open({ fixed: true });
    else if (event?.type === "user/message" && source?.quick === "brief") open({ brief: true });
    else if (event?.type === "user/message" && source?.kind === "user" && opensTurn(session, seq)) {
      const rid = ridOf(source.rpcId);
      if (!(current && !current.fixed && !current.brief && rid && current.rid === rid)) open({ rid });
    } else if (!current || current.fixed) open({});
    current.seqs.push(seq);
    current.tokens += tokensOf(seq);
  }
  return pieces;
}

/**
 * 要换掉哪几段。纯函数。从最新的往回留，留到 keep 为止（最新一件总留，all 时除外）；open 里的、和留下来的同一句的都留。
 * 只剩那一小段（brief）没有别的可收的不动，免得一遍遍重写。
 * @returns `[[piece, ...], ...]`：每一段是连着的几件，旧 → 新。
 */
export function planTrim(pieces, { keep = KEEP_TOKENS, open = new Set(), all = false } = {}) {
  const kept = new Set();
  const rids = new Set(open);
  let size = 0;
  let newest = !all;
  let full = all;
  for (let i = pieces.length - 1; i >= 0; i -= 1) {
    const piece = pieces[i];
    if (piece.fixed) {
      kept.add(piece);
      continue;
    }
    if (!newest && size + piece.tokens > keep) full = true; // 再往前的都不留（不跳着留）
    if (piece.rid && rids.has(piece.rid)) kept.add(piece);
    else if (!full && !piece.brief) {
      kept.add(piece);
      if (piece.rid) rids.add(piece.rid);
    }
    newest = false;
    size += piece.tokens;
  }
  const runs = [];
  let run = null;
  for (const piece of pieces) {
    if (kept.has(piece)) run = null;
    else {
      if (!run) runs.push((run = []));
      run.push(piece);
    }
  }
  return runs.filter((r) => r.some((piece) => !piece.brief));
}

/** 工具调用里写的应用、文件（结构：参数名），给那一小段用。 */
function touched(events) {
  const apps = new Set();
  const files = new Set();
  for (const event of events) {
    if (event?.type !== "assistant/message") continue;
    for (const part of event.data?.message?.content ?? []) {
      if (part?.type !== "tool-call") continue;
      let args = part.arguments ?? part.input ?? part.args;
      if (typeof args === "string") {
        try { args = JSON.parse(args); } catch { args = null; }
      }
      if (!args || typeof args !== "object") continue;
      const app = typeof args.app === "string" ? args.app : args.app?.name;
      if (typeof app === "string" && app.trim()) apps.add(clip(app, 30));
      for (const key of ["path", "file", "file_path", "filePath", "save_to"]) if (typeof args[key] === "string" && args[key].trim()) files.add(clip(args[key], 120));
    }
  }
  return { apps: [...apps].slice(0, 3), files: [...files].slice(0, 3) };
}

/** 一件事 → 那一小段里的一行（没有用户的话回 null）。 */
function lineOf(session, piece) {
  const events = piece.seqs.map((seq) => session.eventAt(seq));
  // 这一轮怎么结束的：从最后开了一轮的那句往后找（后面的结果可能被缩短、换到更晚的位置，不从它们找）
  const opener = piece.seqs.findLast((seq) => session.eventAt(seq)?.data?.source?.kind === "user" && opensTurn(session, seq));
  for (let i = (opener ?? piece.seqs.at(-1) ?? 0) + 1; ; i += 1) {
    const event = session.eventAt(i);
    if (!event || event.type === "turn/start") break;
    if (event.type === "turn/end") {
      events.push(event);
      break;
    }
  }
  const got = digest(events);
  if (!got.asks.length) return null;
  const ended = events.some((event) => event?.type === "turn/end");
  const { apps, files } = touched(events);
  const where = [apps.length ? `应用：${apps.join("、")}` : "", files.length ? `文件：${files.join("、")}` : ""].filter(Boolean).join("；");
  return `- ${clock(got.at)}「${clip(got.asks.join("；"), ASK_CHARS)}」→ ${got.failed || !ended ? "没做完" : ""}${got.failed || !ended ? (got.reply ? "：" : "") : ""}${clip(got.reply, REPLY_CHARS) || (got.failed || !ended ? "" : "做完了")}${where ? `（${where}）` : ""}`;
}

/** 几件（连同更早的那一小段、宿主直接做的）→ 一行一件，最近的 LINES_MAX 件。停下又接着做的（同一句的两段）合成一行，记在后一段。 */
export function briefLines(session, pieces) {
  const out = [];
  const parts = new Map();
  for (const piece of pieces) if (piece.rid) parts.set(piece.rid, [...(parts.get(piece.rid) ?? []), piece]);
  for (const piece of pieces) {
    const after = [];
    for (const seq of piece.seqs) {
      const data = session.eventAt(seq)?.data;
      if (!data?.source?.quick) continue;
      const lines = textOf(data.content).split("\n").filter((line) => line.startsWith("- "));
      (piece.brief ? out : after).push(...lines);
    }
    const same = parts.get(piece.rid) ?? [piece];
    const own = piece.brief || piece.fixed || same.at(-1) !== piece ? null : lineOf(session, { seqs: same.flatMap((p) => p.seqs) });
    if (own) out.push(own);
    out.push(...after); // 下一句之前宿主直接做的，记在这一件后面
  }
  return out.slice(-LINES_MAX);
}

const bare = (text) => String(text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * 按改口以前的名称没搜到时，在 desktop 的结果末尾加的一句：用户后来又说了什么（12-22 真实例子：找「周晓梅」时改口说了林小林、
 * 转写成「琳小琳」，模型当成杂音，接着搜原来的，还回头问用户）。模型一旦这么想过，后面几步都照着自己前面想的走，写在那句话前面
 * 的说明拉不回来；写在没搜到的结果里才行（那次的上下文重发：不写 5/40 改过来，写了 31/40；后来那句是补充时做法不变）。
 * 只在搜的这个名称是用户前面说的、后来那句里没有时才写。纯函数。
 */
export function newerNote(session, query) {
  const q = bare(query);
  if (!q || !session) return "";
  let now = null;
  const before = [];
  for (let i = (session.seq ?? 0) - 1; i >= 0; i -= 1) {
    const event = session.eventAt(i);
    if (event?.type !== "user/message" || event.data?.source?.kind !== "user") continue;
    const { root, part } = idParts(event.data.source.rpcId);
    const text = ownWords(textOf(event.data.content)).trim();
    if (now === null) {
      if (part === "x" || /^o/.test(part)) continue; // 半句、不算的半句
      if (part !== "c" && part !== "a") return ""; // 最新的就是开头那句：没有后来的
      now = { root, text };
    } else if (root !== now.root) break;
    else before.push(text);
  }
  if (!now?.text || bare(now.text).includes(q) || !before.some((text) => bare(text).includes(q))) return "";
  return `用户在你找「${clip(query, 30)}」的时候又说了「${clip(now.text, ASK_CHARS)}」，这是对你说的、比前面的新：先看是不是换成了找它（语音转的字，可能有同音错字），是就照它重新搜，不用问。`;
}

/**
 * 上一轮以后宿主直接做的（/do 命令，模型看不到）→ 一行一件。said：正要交给模型的这句（宿主没做成、交过来的就是它，不算）。
 */
export function directLines(session, said = "", from = undefined) {
  const found = [];
  const done = new Map();
  for (let i = (from ?? session.seq ?? 0) - 1, n = 0; i >= 0 && n < 400; i -= 1, n += 1) {
    const event = session.eventAt(i);
    if (event?.type === "turn/end") break;
    if (event?.type === "command/done") done.set(event.data?.commandId, event.data);
    else if (event?.type === "command/run" && DIRECT_COMMANDS.has(event.data?.name)) {
      const end = done.get(event.data.commandId);
      const text = String(event.data.args ?? "").trim();
      if (!end || !text || (end.kind === "error" && text === said)) continue;
      found.unshift(`- ${clock(event.time)}「${clip(text, ASK_CHARS)}」→ ${end.kind === "error" && end.text === "停下了" ? "没做完，已经停下" : clip(end.text, REPLY_CHARS) || (end.kind === "error" ? "没做成" : "做好了")}`);
    }
  }
  return found.slice(-LINES_MAX);
}

/**
 * from（这一轮开始的位置）以前最近的一轮没做完就停了（按了停止、让了路、断了）：开那一轮的那句；做完了的、不在模型眼前了的回 null。
 * 里面没有用户的话的几轮（收回了的、后台做完的通知）跳过。
 */
export function haltedBefore(session, from) {
  let ended = null;
  for (let i = from - 1; i >= 0; i -= 1) {
    const event = session.eventAt(i);
    if (event?.type === "turn/end") ended = event.data?.reason?.kind ?? "completed";
    else if (ended !== null && event?.type === "user/message" && event.data?.source?.kind === "user" && opensTurn(session, i))
      return ended !== "completed" && session.surface.nodes.includes(i) ? event : null;
  }
  return null;
}

/** 会话里最后一次有动静（一轮结束、宿主直接做完）的时间；before：只看这个位置以前的。没有回 0。 */
export function lastActive(session, before = undefined) {
  for (let i = (before ?? session?.seq ?? 0) - 1; i >= 0; i -= 1) {
    const event = session.eventAt(i);
    if (event?.type === "turn/end" || event?.type === "command/done") return event.time ?? 0;
  }
  return 0;
}

/** 正要开始的这一轮从哪开始（没有回会话末尾）。 */
function turnStart(session) {
  const end = session?.seq ?? 0;
  for (let i = end - 1; i >= 0; i -= 1) {
    const type = session.eventAt(i)?.type;
    if (type === "turn/start") return i;
    if (type === "turn/end") break;
  }
  return end;
}

/**
 * @param o.file - 记着固定会话的小文件。
 * @param o.agentOf - (会话 id) => 在内存里的 Agent（没有回 undefined）。
 * @param o.wake - (会话 id) => Promise<Agent>：读进来（重启以后第一次用）；没有这个会话、读不了抛错。
 * @param o.usable - (会话 id) => false：归档了、删了、移到别的项目了、是无痕的。认不出来当能用（不要每次都新建）。
 * @param o.meter - () => dsh 的 tokenMeter。o.flush(session)：落盘。
 * @param o.free - () => 现在没在做、没在听（lib/quick.js idle）。
 * @param o.roll - (接上去(新会话 id)) => Promise：排进快捷输入的队里建一个新会话、接上（lib/quick.js swap）。
 * @param o.limits - 测试、对比时换掉上面那几个数。
 */
export function createOneSession({
  file, agentOf = () => undefined, wake = async (sid) => agentOf(sid), usable = () => true, meter = () => undefined, flush = async () => {},
  free = () => true, roll = null, log = () => {}, now = Date.now, timers = globalThis, limits = {},
  read = (path) => readFileSync(path, "utf8"),
  write = (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.${process.pid}.tmp`, text, { mode: 0o600 });
    renameSync(`${path}.${process.pid}.tmp`, path);
  },
}) {
  const L = { start: START_TOKENS, keep: KEEP_TOKENS, hard: HARD_TOKENS, idleMs: IDLE_MS, staleMs: STALE_MS, rollAgeMs: ROLL_AGE_MS, rollEvents: ROLL_EVENTS, rollIdleMs: ROLL_IDLE_MS, wakeMs: 1000, ...limits };
  let state = { current: "", past: [], open: [], away: [], gone: [], model: "" };
  try {
    const saved = JSON.parse(read(file));
    const ids = (list) => (Array.isArray(list) ? list : []).filter((id) => typeof id === "string" && id !== "");
    state = {
      current: typeof saved?.current === "string" ? saved.current : "",
      past: ids(saved?.past).slice(-PAST_KEPT),
      open: (Array.isArray(saved?.open) ? saved.open : []).filter((o) => typeof o?.id === "string" && typeof o?.prompt === "string" && now() - o.at < OPEN_MS && !(o.until <= now())).slice(-OPEN_KEPT),
      away: ids(saved?.away).slice(-OPEN_KEPT),
      gone: ids(saved?.gone).slice(-VOID_KEPT),
      model: typeof saved?.model === "string" ? saved.model : "",
    };
  } catch {
    // 还没有
  }
  const save = () => {
    try { write(file, JSON.stringify(state)); } catch (error) { log(`one session: not saved (${error?.code ?? error?.name ?? "error"})`); }
  };
  let timer = null;
  let picked = null;
  let carry = null; // { sid, lines }：换会话带过来、还没写进去的几行
  let stopped = false;
  const wrongStops = new Set(); // 误停的那几件的号（misheard）
  const fits = (sid) => {
    try { return usable(sid) !== false; } catch { return true; }
  };
  /** 不再用现在这个（没了、归档了）：下一句另建。没做完的跟着它没了。 */
  function drop(why) {
    if (!state.current) return;
    log(`one session: ${state.current} is ${why}, the next sentence starts another`);
    state = { ...state, current: "", past: [...state.past.filter((id) => id !== state.current), state.current].slice(-PAST_KEPT), open: [], away: [], gone: [], model: "" };
    save();
  }
  function current() {
    if (state.current && !fits(state.current)) drop("not usable any more");
    return state.current;
  }
  /** 还没做完、还能接着做的（until 过了的不算）。 */
  const openNow = () => state.open.filter((o) => !(o.until <= now()));
  const openRids = () => new Set(openNow().map((o) => o.id));
  const sizes = (session) => {
    const m = meter();
    if (!m || typeof session?.eventAt !== "function" || !session.surface) return null;
    return new Map((m.measure(session)?.nodes ?? []).map((n) => [n.seq, n.heuristicTokens ?? n.tokens ?? 0]));
  };

  /** 连着的几个节点换成一条消息（同步）：一条 prune 紧接着一条替换的消息，原来的还在会话文件里。 */
  function swapIn(session, seqs, tokens, message) {
    session.append("compaction/prune", { shadowedRange: { start: seqs[0], end: seqs.at(-1) }, shadowedSeqs: seqs, shadowedTokenCount: seqs.reduce((sum, seq) => sum + (tokens.get(seq) ?? 0), 0) });
    session.append("user/message", message, { surfaceOp: { op: "replace", startSeq: seqs[0], endSeq: seqs.at(-1) }, sourceEventSeqs: seqs });
  }

  /**
   * 不算的那几句（disown）：整轮换成一句说明，字和它做的都不留在模型眼前。按节点在上下文里的顺序看（旧的结果缩短过的，
   * 位置没变、号更大）；中间夹着系统说明的分几段换。还没找到的（没开始就取消了、还没写进来）接着记着，下次再看。
   */
  function disowned(session) {
    if (!state.away.length) return 0;
    const tokens = sizes(session);
    if (!tokens) return 0;
    const done = [];
    for (const of of state.away) {
      const runs = [];
      let inside = false;
      let run = null;
      for (const seq of [...session.surface.nodes]) {
        const event = session.eventAt(seq);
        const source = event?.type === "user/message" ? event.data?.source : null;
        const opens = source?.kind === "user" && opensTurn(session, seq);
        if (opens) inside = source.rpcId === of;
        else if (source?.quick) inside = false;
        if (!inside || event?.type === "system/message" || event?.type === "developer/message") {
          run = null;
          continue;
        }
        if (!run) runs.push((run = []));
        run.push(seq);
      }
      for (const seqs of runs) swapIn(session, seqs, tokens, awayMessage(of));
      if (runs.length) done.push(of);
    }
    if (done.length) {
      state = { ...state, away: state.away.filter((of) => !done.includes(of)) };
      save();
    }
    return done.length;
  }

  /** 会话里模型读到过的那几句的号（写进了上下文的，包括后来收掉的）。 */
  function readIds(session) {
    const ids = new Set();
    for (let i = (session?.seq ?? 0) - 1; i >= 0; i -= 1) {
      const event = session.eventAt(i);
      if (event?.type === "user/message" && event.data?.source?.rpcId !== undefined) ids.add(String(event.data.source.rpcId));
    }
    return ids;
  }
  const isGone = (message) => message?.source?.rpcId !== undefined && state.gone.includes(String(message.source.rpcId));
  /** 不算的那几句（refuse）还在 dsh 的待办里排着的拿掉。 */
  function sweep() {
    const inbox = agentNow()?.inbox;
    if (!inbox || !state.gone.length) return;
    try {
      for (const message of [...(inbox.nextTurn ?? []), ...(inbox.nextStep ?? [])]) if (isGone(message)) inbox.remove(message.id);
    } catch (error) {
      log(`one session: what is off could not be taken out of the queue (${error?.message ?? error})`);
    }
  }

  /** 收一遍（同步）：换掉的几段各记一条 prune、追加一条替换的消息。回收掉了几件。 */
  function trim(session, { all = false, over = L.start } = {}) {
    const tokens = sizes(session);
    if (!tokens) return 0;
    const pieces = piecesOf(session, (seq) => sizeOf(session.eventAt(seq), tokens.get(seq)));
    const total = pieces.reduce((sum, p) => sum + (p.fixed ? 0 : p.tokens), 0);
    if (!all && total <= over) return 0;
    let count = 0;
    for (const run of planTrim(pieces, { keep: L.keep, open: openRids(), all })) {
      const seqs = run.flatMap((p) => p.seqs);
      swapIn(session, seqs, tokens, hostMessage("brief", briefLines(session, run)));
      count += run.length;
    }
    if (count) log(`one session: ${count} earlier piece(s) put away${all ? " (a while ago)" : ""}, was ${Math.round(total)} tokens`);
    return count;
  }

  const agentNow = () => (state.current ? agentOf(state.current) : undefined);
  const blank = (session) => !session?.surface?.nodes?.length;
  const due = (session) => !blank(session) && ((session.seq ?? 0) > L.rollEvents || now() - (session.eventAt(0)?.time ?? session.header?.createdAt ?? now()) > L.rollAgeMs);
  /** 换会话时从旧会话带过来的几行。 */
  const linesOf = (session) => [...(carry?.sid === session.id && blank(session) ? carry.lines : []), ...briefLines(session, piecesOf(session)), ...directLines(session)].filter(recent).slice(-LINES_MAX);
  /** 一行开头的「几月几日 几点」是不是在 CARRY_MS 以内（没写时间的留着）。 */
  function recent(line) {
    const [month, day] = line.slice(2).split("日")[0].split("月").map(Number);
    if (!(month >= 1 && month <= 12 && day >= 1)) return true;
    const t = new Date(now());
    // 没写年份：比现在晚的是去年的
    let at = new Date(t.getFullYear(), month - 1, day + 1).getTime();
    if (new Date(t.getFullYear(), month - 1, day).getTime() > t.getTime()) at = new Date(t.getFullYear() - 1, month - 1, day + 1).getTime();
    return now() - at < CARRY_MS;
  }
  /** 刚换了会话、还没说过话就重启了：带过来的几行从上一个会话再取一次（取不到就不带）。 */
  async function regain(sid) {
    const session = agentOf(sid)?.session;
    const before = state.past.at(-1);
    if (carry?.sid === sid || !session || !blank(session) || !before) return;
    carry = { sid, lines: [] };
    if (!fits(before)) return;
    try {
      const old = (await wake(before))?.session;
      if (old && now() - lastActive(old) < CARRY_MS) carry = { sid, lines: linesOf(old) };
    } catch {
      // 上一个读不了了
    }
  }

  function later(ms) {
    if (stopped) return;
    timers.clearTimeout(timer);
    timer = timers.setTimeout(() => { void tick(); }, ms);
    timer?.unref?.();
  }

  /** 空闲时看一次：该收的收，太大太旧的换一个。占着 dsh 的空闲位子做（runMaintenance：这时来的话排着，做完马上开）。 */
  async function tick() {
    if (stopped || !current()) return;
    const agent = agentNow();
    const session = agent?.session;
    if (!session) return; // 没读进来的不为了收它去读：下一句的第一步之前收
    const quiet = now() - lastActive(session);
    let calm = false;
    try { calm = free() === true && agent.status === "idle"; } catch { calm = false; }
    if (state.away.length && agent.status === "idle") {
      try {
        await agent.runMaintenance(async () => { if (disowned(session)) await flush(session); });
      } catch (error) {
        log(`one session: not put away this time (${error?.message ?? error})`);
      }
      if (stopped) return;
    }
    if (state.away.length && agent.status !== "idle") return later(1000);
    if (!calm || quiet < L.idleMs) return later(Math.max(1000, L.idleMs - Math.max(0, quiet)));
    const stale = quiet >= L.staleMs;
    try {
      await agent.runMaintenance(async () => {
        if (trim(session, { all: stale })) await flush(session);
      });
    } catch (error) {
      log(`one session: not put away this time (${error?.message ?? error})`);
      return later(L.idleMs);
    }
    if (stopped) return;
    if (typeof roll === "function" && !openNow().length && due(session)) {
      if (quiet < L.rollIdleMs) return later(L.rollIdleMs - quiet);
      await swap(session);
      return;
    }
    if (!stale) later(L.staleMs - quiet);
  }

  /**
   * 换一个新会话接着用，之前的那一小段带过去。先记着，新会话的第一句开始时才写（beforeStep）：
   * dsh 的系统说明要排在会话最前面，先写别的它就排到后面、不再是系统说明了。没换成照旧用原来的。
   */
  async function swap(session) {
    const old = state.current;
    try {
      await roll(async (sid) => {
        const next = agentOf(sid);
        // 排队的这一会儿又说了话、换过了：不换
        if (!next || state.current !== old || openNow().length || free() !== true || now() - lastActive(session) < L.rollIdleMs) return false;
        const lines = linesOf(session);
        adopt(sid);
        carry = { sid, lines };
        return true;
      });
    } catch (error) {
      log(`one session: could not move on to a new one (${error?.message ?? error})`);
      later(L.staleMs);
    }
  }

  function adopt(sid, model = "") {
    if (!sid || sid === state.current) return;
    if (picked?.sid === sid) model = picked.key;
    picked = null;
    state = { ...state, current: sid, past: state.current ? [...state.past, state.current].slice(-PAST_KEPT) : state.past, open: [], away: [], gone: [], model };
    save();
  }

  return {
    current,
    /** 固定会话，能用才回（重启后第一次读进来）；没有、不能用了回 ""（调用方建一个、adopt）。 */
    async ready() {
      const sid = current();
      if (!sid) return "";
      if (agentOf(sid)) {
        await regain(sid);
        return state.current === sid ? sid : current();
      }
      let odd = 0;
      for (let tries = 1; !stopped; tries += 1) {
        try {
          if (await wake(sid)) {
            await regain(sid);
            return state.current === sid ? sid : current();
          }
          drop("gone");
          return "";
        } catch (error) {
          const code = String(error?.dsh ?? error?.code ?? error?.name ?? "error");
          // 刚重启：上一个进程还没放手（writer-held）、dsh 的会话服务还没起来（not-ready），等一下再读，不另建
          // 别的错（读盘一时出错这类）也先再读一两次；说没有这个会话的不用试
          if (code !== "session/writer-held" && code !== "not-ready") odd = code === "session/not-found" ? Infinity : odd + 1;
          if (odd > ODD_TRIES || tries > WAKE_TRIES) {
            drop(`not readable (${code})`);
            return "";
          }
          await new Promise((resolve) => timers.setTimeout(resolve, L.wakeMs));
        }
      }
      return "";
    },
    /** 这一轮（prompt：开它的那句的号）还在做（热更新只换了插件，dsh 那边接着做）。 */
    running(prompt) {
      const agent = agentNow();
      if (agent?.status !== "running") return false;
      const session = agent.session;
      for (let i = (session.seq ?? 0) - 1; i >= 0; i -= 1) {
        const event = session.eventAt(i);
        if (event?.type === "turn/end") return false;
        if (event?.type === "user/message" && event.data?.source?.rpcId === prompt) return true;
      }
      return false;
    },
    adopt,
    /** 会话没了（发话时 dsh 说找不到）。 */
    gone(sid) {
      if (sid && sid === state.current) drop("gone");
    },
    /** 是不是固定会话，或者换下来的旧的（「快捷输入」页一句一条）。 */
    mine: (sid) => Boolean(sid) && (sid === state.current || state.past.includes(sid)),
    /** 没做完的几件（请求号、这一轮的号）：它们的原话和结果不收，重启以后还能「继续」。until：过了这时候就接不回来了，照旧收。 */
    open: () => openNow().map((o) => ({ ...o })),
    setOpen(list) {
      const open = list.slice(-OPEN_KEPT).map(({ id, prompt, until, resumes }) => ({ id, prompt, at: state.open.find((o) => o.id === id)?.at ?? now(), ...(resumes ? { resumes } : {}), ...(until ? { until } : {}) }));
      if (JSON.stringify(open) === JSON.stringify(state.open)) return;
      state = { ...state, open };
      save();
    },
    /** 新会话用的模型是按哪个设置选的（设置改了、默认模型改了才再换）。 */
    model: () => state.model,
    setModel(key, sid = state.current) {
      if (sid !== state.current) picked = { sid, key }; // 刚建、还没接上的：接上时用
      if (sid !== state.current || key === state.model) return;
      state = { ...state, model: key };
      save();
    },
    /**
     * 这件事用户说过的话（会话记录里取，重启后「继续」用）。交进来了、模型还没读到就停下的（只在排队的记录里）也算；
     * 插进来的半句（`~o`）不算，整句另有一条。读不出回 []。
     */
    asksOf(rid) {
      const session = agentNow()?.session;
      if (!session) return [];
      const events = piecesOf(session).filter((p) => p.rid === rid).flatMap((p) => p.seqs.map((seq) => session.eventAt(seq)));
      const read = readIds(session);
      for (let i = 0; i < (session.seq ?? 0); i += 1) {
        const event = session.eventAt(i);
        if (event?.type !== "agent/inbox/spliced") continue;
        for (const message of event.data?.inserted ?? []) {
          const id = String(message?.source?.rpcId ?? "");
          if (message?.source?.kind !== "user" || ridOf(id) !== rid || read.has(id) || idParts(id).part.startsWith("o")) continue;
          read.add(id);
          events.push({ ...event, type: "user/message", data: message });
        }
      }
      return digest(events.sort((a, b) => a.seq - b.seq)).asks;
    },
    /** 这一件（原来那句的号）里有没有哪句模型读到过。 */
    begun: (rid) => [...readIds(agentNow()?.session)].some((id) => ridOf(id) === rid),
    /** 这句（完整的请求号）模型读到了没有。 */
    read: (id) => readIds(agentNow()?.session).has(String(id)),
    /** 待办里排着、模型还没读到的用户的话的号。 */
    queued() {
      const inbox = agentNow()?.inbox;
      return [...(inbox?.nextStep ?? []), ...(inbox?.nextTurn ?? [])].filter((message) => message?.source?.kind === "user" && message.source.rpcId !== undefined).map((message) => String(message.source.rpcId));
    },
    /**
     * 收回、停下、让路：这几句（完整的请求号，`~r<n>` 只有写明了才算）里模型还没读到的不算了。dsh 停下时没读到的留在待办里、
     * 没开始的退回队首，下一句会一起做：在排着的马上拿掉，正退回来的停稳了再拿（sweep），还漏的在那一步开始前去掉（keep）。
     * 名单一直记着（重启后 dsh 会把打断的再放回来），不因为一次没找到就清。
     */
    refuse(ids) {
      if (!state.current) return;
      const session = agentNow()?.session;
      const read = session ? readIds(session) : new Set();
      const more = [...new Set(ids.map(String))].filter((id) => !read.has(id) && !state.gone.includes(id));
      if (more.length) {
        state = { ...state, gone: [...state.gone, ...more].slice(-VOID_KEPT) };
        save();
      }
      sweep();
    },
    /** 一步开始前：排着的话里去掉不算的（refuse）。一句不少时回原来那个数组。 */
    keep(session, messages) {
      if (!session || session.id !== state.current || !state.gone.length || !messages?.some(isGone)) return messages;
      return messages.filter((message) => !isGone(message));
    },
    /** 等固定会话停稳（那一轮真的结束、没读到的退回来了），最多 ms；停稳了把不算的拿掉。 */
    async settled(ms) {
      const until = Date.now() + ms;
      while (!stopped && agentNow()?.status !== undefined && agentNow().status !== "idle" && Date.now() < until) await new Promise((resolve) => { setTimeout(resolve, 15); });
      sweep();
    },
    /** 一轮结束、宿主直接做完：空闲 idleMs 以后看要不要收。 */
    ended(sid) {
      if (!sid || sid !== state.current) return;
      if (state.gone.length) queueMicrotask(sweep); // 这一轮里取走、没开始就退回来的
      later(state.away.length ? AWAY_MS : L.idleMs);
    },
    /** 这一轮不算（prompt：开它的号；旁边的人说的、说到一半收回的）：它停下以后换成一句说明，不留在模型眼前，也不列在记录里。 */
    disown(prompt) {
      if (!state.current || !prompt || state.away.includes(prompt)) return;
      state = { ...state, away: [...state.away, prompt].slice(-OPEN_KEPT) };
      save();
      later(AWAY_MS);
    },
    /** 这一轮（prompt：开它的号）是把说到一半的话听成「停」误停的：下一句前面写明接着做，不写「不用再做」。 */
    misheard(prompt) {
      if (!prompt) return;
      wrongStops.add(ridOf(prompt));
      if (wrongStops.size > OPEN_KEPT) wrongStops.delete(wrongStops.values().next().value);
    },
    /** 离上一次有动静太久了（上一轮在哪个应用里做的不再带）。 */
    stale(session) {
      return session?.id === state.current && now() - lastActive(session, turnStart(session)) >= L.staleMs;
    },
    /**
     * 模型每一步之前（agent/pre-step，同步）：隔了很久、还没收过的，这一轮第一步之前全收成一小段；一件做得太长的，两步之间收前面的。
     * 第一步还回要带上的一条消息：上一轮以后宿主直接做了的（没有回 null）。
     */
    beforeStep(session, step, messages = []) {
      if (!session || session.id !== state.current) return null;
      const from = turnStart(session);
      if (step === 1) {
        disowned(session);
        if (now() - lastActive(session, from) >= L.staleMs) trim(session, { all: true });
        else trim(session, { over: L.hard });
        const said = messages.find((m) => m?.source?.kind === "user");
        const lines = directLines(session, ownWords(textOf(said?.content)), from);
        if (carry?.sid === session.id && blank(session) && carry.lines.length) return hostMessage("brief", [...carry.lines, ...lines].slice(-LINES_MAX));
        // 前一件没做完就停了（常常一个字还没写）、这句是另一件：两句挨着，不写明模型会两件都做（真模型测过）
        const halted = said ? haltedBefore(session, from) : null;
        const off = halted && ridOf(halted.data.source.rpcId) !== ridOf(said.source.rpcId) ? clip(ownWords(textOf(halted.data.content)), ASK_CHARS) : "";
        return lines.length || off ? hostMessage("did", lines, off, off !== "" && wrongStops.has(ridOf(halted.data.source.rpcId))) : null;
      }
      trim(session, { over: L.hard });
      return null;
    },
    tick,
    stop() {
      stopped = true;
      timers.clearTimeout(timer);
    },
  };
}
