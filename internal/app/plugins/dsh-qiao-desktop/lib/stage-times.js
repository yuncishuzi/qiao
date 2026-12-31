/**
 * stage-times.js — 快捷输入每句话从开始听到做完的全部用时（12-21 先记分段；12-22 用户：从语音识别开始的都要，够详细，能拿来优化）。
 *
 * 一句话一行，写在本机 `<DSH_HOME>/qiao-desktop/stage-times.jsonl`（超过 STAGE_MAX_BYTES 换成 stage-times.1.jsonl，只留一份旧的）。
 * 只有毫秒数、次数和固定的代号，**不记任何字**：说的话、模型写的、界面上的、文件和联系人的名字、会话号都不记；应用只认
 * stage-apps.js 里的常见应用，别的一律 other；代号不像代号的（safe）丢掉。无痕会话不记；不进备份（dsh-qiao-backup SKIP_PATHS）。
 * 社区版只留在本机，不上传。
 * 本机统计：`node scripts/desktop/stage-times.mjs`（各段的 p50、p90）。
 *
 * 各段（都从同一句话的几个时刻算，单位毫秒；缺了哪个时刻，那一段写 null）：
 * - said 说完：整句到了宿主（松开说话键、持续听切出一句、打完字交出）；
 * - handed 交出：字定了（本机、后台识别都回了），开始判断走哪一层；
 * - routed 路由定了：L0 宿主直接做、L1 快模型（B 路）开始做的时候；L3 交给大模型那一刻（建会话、发话之前）；
 * - step 第一步开始：L0、L1 发出那条命令；L3 模型第一次调工具；
 * - done 做完：这句话有了结局（做完、没做成、停下）。
 *
 * 一行（ROW_VERSION = 2）：
 *   { v, id（随机，和会话无关）, at, layer?, via?, early?, end, why?, ms: { hand, route, step, done }, wait, total,
 *     from: talk 连续听 / hold 按住说话 / clip 整段录音 / text 打字, chars（字数）,
 *     t: 各时刻离这句话开头（开口；没有就取最早的）多少毫秒：listen speech first words quiet final said heard handed routed app start step shown done,
 *     asr: 识别（src、连接、第一个字、断句、本机和后台各多久……，ASR_NUMBERS / ASR_CODES）,
 *     dm: 每次问决策模型 [{ t, ms, end, via, q: [问题代号], img? }],
 *     steps: 大模型每一步 [{ t, first 第一个字, ms, model, in, cached, out, calls }],
 *     calls: 每次工具调用 [{ t, ms, tool, op?, verbs?, ok, code?, reads, readMs, actions, actMs, decides, decideMs, plans, app? }],
 *     plans: 快模型每一轮 [{ t, first, ms, model, effort?, img?, think }],
 *     tries: 先走的那几层 [{ layer, ms, why }], apps: [应用], more: { dm, steps, calls, plans }（超出上限没列的个数） }
 *   ms：hand = handed − said，route = routed − handed，step = step − routed，done = done − step；
 *   wait = 说完到第一步开始（方案里「2 s / 3 s 内开始第一步」量的就是它），total = 说完到做完；
 *   via：先走的那一层没做成、交给了下一层（比如 L0 没成交给 L3，layer 是 L3、via 是 L0）；
 *   early：说到一半就开始了（第一步可能在说完之前，wait 记 0），这时 hand、route 不算。
 * 插话（交进正在做的那一件）、没听清、判成不是对助手说的也记一行（没有 layer），好看识别和判断花了多久。
 * Windows 上一样写在 DSH_HOME 下；写不了就算了，不影响快捷输入。
 */
import { randomBytes } from "node:crypto";
import { mkdir, appendFile, rename, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { appCode } from "./stage-apps.js";
import { turnId } from "./decide.js";

/** 日志文件名（在 qiao-desktop 目录下）。 */
export const STAGE_FILE = "stage-times.jsonl";
/** 文件超过这么大换新（一行一般 1～3 KB，几千句）。 */
export const STAGE_MAX_BYTES = 8 * 1024 * 1024;
export const ROW_VERSION = 2;
/** 一句话里各种明细最多列几条（多的只记个数，row.more）。 */
export const LIST_MAX = { dm: 40, steps: 40, calls: 60, plans: 40 };
/** 同时记着的句子最多这么多（没等到结局的丢掉最早的）。 */
const OPEN_MAX = 32;
/** 认得的层。 */
const LAYERS = new Set(["L0", "L1", "L3"]);

/**
 * 写一行到文件（排队写，出错不管）：超过 maxBytes 先把旧的挪成 `<名字>.1.jsonl`。
 * @param file - 日志文件的完整路径。
 */
export function stageFileWriter(file, { maxBytes = STAGE_MAX_BYTES, fs = { mkdir, appendFile, rename, stat } } = {}) {
  let chain = Promise.resolve();
  let made = false;
  const old = file.replace(/\.jsonl$/, "") + ".1.jsonl";
  return (row) => {
    chain = chain.then(async () => {
      // 建目录没成不记着：下一行再试
      if (!made) {
        await fs.mkdir(dirname(file), { recursive: true, mode: 0o700 });
        made = true;
      }
      const st = await fs.stat(file).catch(() => null);
      // 换份没成（文件被占着之类）：这一行照常追加，下一行再试着换
      if (st && st.size > maxBytes) await fs.rename(file, old).catch(() => {});
      await fs.appendFile(file, `${JSON.stringify(row)}\n`, { mode: 0o600 });
    }).catch(() => {});
    return chain;
  };
}

/** `<desktopHome>/stage-times.jsonl` 的写入器。 */
export function stageLog(desktopHome) {
  return stageFileWriter(join(desktopHome, STAGE_FILE));
}

/** 像代号的才记（字母开头，字母数字和 . _ : / -）：带空格、中文的多半是内容，丢掉。 */
const CODE = /^[A-Za-z][A-Za-z0-9._:/-]{0,59}$/;
export const safe = (v) => (typeof v === "string" && CODE.test(v) ? v : undefined);
const ms = (v) => (Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 86_400_000) : undefined);
/** 去掉没有值的键。 */
const lean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null));

/** 识别那一段的数（毫秒、次数）。 */
export const ASR_NUMBERS = [
  "key", // 要临时 key
  "conn", // 开始连 → 能送声音（含要 key）
  "waiting", // 连上时攒着的声音有多长
  "audio", // 这句（这段录音）多长
  "updates", // 字变了几次
  "hot", // 热词几个
  "retries", // 断线重连几次
  "local", // 本机识别
  "cloud", // 整段交后台识别
  "mic", // 按下 → 开始录
];
/** 识别那一段的代号。 */
export const ASR_CODES = ["src", "via", "why", "cloudWhy"];
/** 识别那一段的「是不是」。 */
const ASR_FLAGS = ["reused", "named", "others", "cloudUsed"];
/** 识别那边直接给的时刻（毫秒时间戳）。 */
const ASR_MARKS = ["listen", "speech", "first", "words", "quiet", "final"];
/** quick.js 的 mark 里要的几个。 */
const MARKS = new Set(["app", "start", "shown", "heard"]);

/** 回报里的错误话 → 固定的代号（话本身不记）。 */
export function whyCode(error) {
  const s = String(error ?? "");
  if (!s) return undefined;
  if (/^停下了/u.test(s)) return "stopped";
  if (/没听清/u.test(s)) return "unheard";
  if (/电脑操作还没打开/u.test(s)) return "cua_off";
  if (/没交给 Qiao/u.test(s)) return "not_sent";
  if (/中断/u.test(s)) return "cut";
  if (/没做完/u.test(s)) return "unfinished";
  return "other";
}
/** 识别退回、没用上的原因（realtime.js local 的 why、cloud-hear.js 的 why）→ 代号：里面可能带报错原文，只认这些开头的。 */
const HEAR_WHY = [
  [/^(?:http-|token )(\d{3})/, (m) => `http_${m[1]}`], [/timeout|timed out/, () => "timeout"], [/no answer/, () => "no_answer"], [/nothing came back/, () => "no_answer"],
  [/^token/, () => "token"], [/^no-key/, () => "no_key"], [/rate limited|throttl/i, () => "rate_limited"], [/^reconnect failed/, () => "reconnect"],
  [/^dropped|^closed/, () => "dropped"], [/^connect/, () => "connect"],
  [/^(off|paused|denied|down|format|short|quiet|too-large|empty|bad-reply|network|aborted|error|nothing|same|length|held|streamed)$/, (m) => m[1].replace("-", "_")],
];
export function hearWhy(why) {
  const s = String(why ?? "");
  if (!s) return undefined;
  for (const [re, to] of HEAR_WHY) { const m = re.exec(s); if (m) return to(m); }
  return "other";
}
/** 前面几层没做成的原因（quick.js 的 more.kind，中文）→ 代号。 */
const TRY_WHY = { 插话: "new_words", 超时: "timeout", 要同意: "consent", 要确认: "consent", 要用户决定: "consent", 出错: "error", 没做成: "failed", 没动手: "untouched", 用户在操作: "user_busy", 卡住: "stuck" };

/** desktop 一次调用里几条指令的动词（固定的一小组词；对象、打的字都不要）。 */
function verbsOf(args) {
  const list = Array.isArray(args?.commands) ? args.commands : [];
  const out = [];
  for (const c of list) {
    const v = typeof c === "string" ? c.trim().split(/\s+/)[0] : c?.verb;
    if (typeof v === "string" && /^[a-z][a-z_-]{0,15}$/.test(v)) out.push(v);
    if (out.length >= 12) break;
  }
  return out.length ? out : undefined;
}

/**
 * 每句话的几个时刻，有了结局写一行。quick.js、realtime.js、index.js 在几处打点（每处一行调用），这里不看话的内容。
 * 打点出错都不外抛（只是日志）。
 * @param write - 写一行（stageFileWriter）。
 * @param packs - 用着哪一版下发的包 `{ recipes, tuning }`（lib/cloud-packs.js），比较发布前后。
 * @param words - 收原话的那边（社区版没有）：这里只告诉它哪一句调了 desktop、有了结局，不看话。
 * @param privateFor - 会话 id → 是不是无痕（true 不记；出错、不知道也不记）。没有会话的句子（没听清、不是对助手说的）给 ""。
 */
export function createStageTimes({ write, privateFor = () => true, now = Date.now, packs = () => null, words = null, rowId = () => randomBytes(8).toString("hex") } = {}) {
  const open = new Map();
  /** 会话 id → 正在这个会话里做的那句（模型的步、工具调用按会话找是哪一句）。 */
  const bySession = new Map();
  /** 还不知道是哪一句的会话事件（L3 发话之后会话 id 才回来，第一步可能先到）：会话 id → 最近几条。 */
  const ahead = new Map();
  const rec = (id) => {
    const key = String(id ?? "");
    if (!key) return null;
    let r = open.get(key);
    if (!r) {
      r = { key, turn: turnId(key), t: {}, asr: {}, dm: [], steps: [], calls: [], plans: [], tries: [], apps: new Set(), more: {} };
      open.set(key, r);
      while (open.size > OPEN_MAX) forget(open.keys().next().value);
    }
    return r;
  };
  function forget(key) {
    const r = open.get(key);
    open.delete(key);
    if (r?.session && bySession.get(r.session) === key) bySession.delete(r.session);
  }
  const at = (t) => (Number.isFinite(t) ? t : now());
  const span = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round(b - a) : null);
  const push = (r, name, item) => {
    if (r[name].length < LIST_MAX[name]) r[name].push(item);
    else r.more[name] = (r.more[name] ?? 0) + 1;
  };
  const inSession = (sid) => open.get(bySession.get(String(sid ?? "")) ?? "");
  function join_(r, sessionId) {
    if (!sessionId) return;
    const sid = String(sessionId);
    r.session = sid;
    bySession.delete(sid);
    bySession.set(sid, r.key);
    const early = ahead.get(sid);
    ahead.delete(sid);
    for (const e of early ?? []) if (!Number.isFinite(r.routed) || e.time >= r.routed) onEvent(r, e);
  }
  /** 一条会话事件里要的几个数（不留事件本身：里面有字）。 */
  function brief(event) {
    const d = event?.data ?? {};
    const time = at(event?.time);
    switch (event?.type) {
      case "step/start": return { type: "start", time };
      case "step/end": return { type: "stop", time };
      case "assistant/message": {
        const u = d.usage ?? {};
        const first = Array.isArray(d.stream) ? d.stream.find((x) => Number.isFinite(x?.time))?.time : undefined;
        const calls = (d.message?.content ?? []).filter?.((p) => p?.type === "tool-call").length || undefined;
        return { type: "message", time, first, model: safe(d.message?.source?.model), in: ms(u.inputTokens), cached: ms(u.cacheReadTokens), out: ms(u.outputTokens), calls };
      }
      case "tool/call": return { type: "call", time, callId: String(d.callId ?? ""), tool: safe(d.name) ?? "other" };
      case "tool/result": return { type: "result", time, callId: String(d.message?.toolCallId ?? d.message?.source?.callId ?? ""), bad: d.message?.isError === true };
      default: return null;
    }
  }
  function onEvent(r, e) {
    const step = r.steps.at(-1);
    if (e.type === "start") push(r, "steps", { at: e.time });
    else if (e.type === "message" && step && step.ms === undefined) {
      Object.assign(step, lean({ first: Number.isFinite(e.first) ? span(step.at, e.first) : undefined, ms: span(step.at, e.time), model: e.model, in: e.in, cached: e.cached, out: e.out, calls: e.calls }));
    } else if (e.type === "call") push(r, "calls", { at: e.time, callId: e.callId, tool: e.tool });
    else if (e.type === "result") {
      const c = r.calls.find((x) => x.callId && x.callId === e.callId);
      if (c && c.ms === undefined) c.ms = span(c.at, e.time) ?? undefined;
      if (c && c.ok === undefined) c.ok = !e.bad;
    }
  }
  const quietly = (fn) => (...args) => {
    try { return fn(...args); } catch { return undefined; /* 只是日志 */ }
  };
  const api = {
    /** 整句到了宿主（说完）。 */
    said(id, t) { const r = rec(id); if (r && r.said === undefined) r.said = at(t); },
    /** 字定了、开始判断（交出）。 */
    handed(id, t) { const r = rec(id); if (r && r.handed === undefined) r.handed = at(t); },
    /** 这句话怎么来的（talk / hold / clip / text）、几个字。 */
    input: ((id, { from, chars } = {}) => {
      const r = rec(id);
      if (!r) return;
      if (safe(from)) r.from = from;
      if (Number.isFinite(chars)) r.chars = Math.min(Math.max(0, Math.round(chars)), 100_000);
    }),
    /** 识别这一段：时刻（ASR_MARKS，时间戳）、数、代号；后给的盖掉先给的，时刻只留第一次的。 */
    asr: ((id, info = {}) => {
      const r = rec(id);
      if (!r) return;
      for (const k of ASR_MARKS) if (Number.isFinite(info[k]) && r.t[k] === undefined) r.t[k] = info[k];
      for (const k of ASR_NUMBERS) if (ms(info[k]) !== undefined) r.asr[k] = ms(info[k]);
      for (const k of ASR_CODES) { const v = k.endsWith("hy") ? hearWhy(info[k]) : safe(info[k]); if (v) r.asr[k] = v; }
      for (const k of ASR_FLAGS) if (typeof info[k] === "boolean") r.asr[k] = info[k];
    }),
    /**
     * 定了走哪一层（L0 / L1 / L3），带上会话 id（只拿来查是不是无痕、认会话事件，不写进日志）。
     * 同一句又走到下一层：时刻留第一次的，层换成新的，先走的记成 via。
     */
    routed(id, layer, sessionId, t) {
      const r = rec(id);
      if (!r || !LAYERS.has(layer)) return;
      if (r.routed === undefined) r.routed = at(t);
      if (r.layer && r.layer !== layer) r.via ??= r.layer;
      r.layer = layer;
      join_(r, sessionId);
    },
    /** 只补上会话 id（L3 发话之后才知道新会话的 id）。 */
    session(id, sessionId) { const r = open.get(String(id ?? "")); if (r) join_(r, sessionId); },
    /** 先走的那一层没做成：花了多久、为什么（quick.js 的 kind）。 */
    tried: ((id, layer, took, kind) => {
      const r = open.get(String(id ?? ""));
      if (r && LAYERS.has(layer) && r.tries.length < 5) r.tries.push(lean({ layer, ms: ms(took), why: TRY_WHY[kind] ?? "failed" }));
    }),
    /** 为什么没交、没做（代号；比回报里的话准，只记第一次）。 */
    because(id, code) { const r = rec(id); if (r && safe(code)) r.why ??= code; },
    /** 第一步开始（只记第一次）。 */
    step(id, t) { const r = open.get(String(id ?? "")); if (r && r.layer && r.step === undefined) r.step = at(t); },
    /** quick.js 原有的打点（mark）：模型第一次调工具（action）就是第一步开始；app 开了应用、shown 先出了结果。 */
    mark(id, key, t) {
      if (key === "action") return api.step(id, t);
      if (!MARKS.has(key)) return undefined;
      const r = rec(id);
      if (r && r.t[key] === undefined) r.t[key] = at(t);
      return undefined;
    },
    /** 开了、用了哪个应用（bundle id 或进程名）：只记认得的。 */
    app: ((id, app) => { const r = open.get(String(id ?? "")); if (r && app && r.apps.size < 8) r.apps.add(appCode(app)); }),
    /** 问了一次决策模型（decide.js watchDecisions）：按 turn 找是哪一句。 */
    decided: (({ turn, at: t, ms: took, end, via, ids = [], image = false } = {}) => {
      if (!turn) return;
      const r = [...open.values()].find((x) => x.turn === turn);
      if (r) push(r, "dm", { at: at(t), ...lean({ ms: ms(took), end: safe(end), via: safe(via), q: ids.map((q) => (/^[a-z][A-Za-z0-9_]{0,23}$/.test(q) ? q : "other")).slice(0, 12), img: image ? true : undefined }) });
    }),
    /** 会话里的事件（大模型每一步、每次工具调用）。 */
    event: ((sessionId, event) => {
      const e = brief(event);
      const sid = String(sessionId ?? "");
      if (!e || !sid) return;
      const r = inSession(sid);
      if (r) return onEvent(r, e);
      const list = ahead.get(sid) ?? [];
      list.push(e);
      if (list.length > 12) list.shift();
      ahead.delete(sid);
      ahead.set(sid, list);
      while (ahead.size > 16) ahead.delete(ahead.keys().next().value);
      return undefined;
    }),
    /** desktop 跑完一次（宿主直接做的也经过这里）：读界面、动手、问模型各花多久。 */
    desktop: ((sessionId, { callId, args, started, ended, result, error, app } = {}) => {
      const r = inSession(sessionId);
      if (!r) return;
      let c = r.calls.find((x) => callId && x.callId === String(callId));
      if (!c) {
        c = { at: at(started), callId: callId ? String(callId) : undefined, tool: "desktop" };
        push(r, "calls", c);
      }
      words?.used(r.key, args);
      const s = result?.stats ?? {};
      const code = app ? appCode(app) : undefined;
      if (code && r.apps.size < 8) r.apps.add(code);
      Object.assign(c, lean({
        ms: span(started, at(ended)) ?? undefined, op: safe(args?.op), verbs: verbsOf(args), ok: error ? false : result?.ok !== false, code: safe(error?.code),
        reads: ms(s.reads), readMs: ms(s.readMs), actions: ms(s.actions), actMs: ms(s.actMs), decides: ms(s.decides), decideMs: ms(s.decideMs), plans: ms(s.plans), app: code,
      }));
    }),
    /** 快模型写了一轮（plan.js）。 */
    planned: ((sessionId, { at: t, first, ms: took, model, effort, image, thought } = {}) => {
      const r = inSession(sessionId);
      if (r) push(r, "plans", { at: at(t), ...lean({ first: ms(first), ms: ms(took), model: safe(model), effort: safe(effort), img: image ? true : undefined, think: ms(thought) }) });
    }),
    /** 有了结局：写一行，这句话不再记着。into：插进了哪个会话（steered 的没有自己的会话），只用来看是不是无痕。无痕的不写；说到一半就作废的（没说完、没定层）不写。 */
    end(id, phase, t, error, into) {
      const key = String(id ?? "");
      const r = open.get(key);
      if (!r) return;
      forget(key);
      const done = at(t);
      if (!r.layer && r.said === undefined) return words?.ended(key, null);
      let secret = true;
      try { secret = privateFor(r.session ?? into ?? "") !== false; } catch { secret = true; }
      if (secret) return words?.ended(key, null);
      const early = Number.isFinite(r.said) && Number.isFinite(r.routed) && r.routed < r.said;
      const marks = { ...r.t, said: r.said, handed: r.handed, routed: r.routed, step: r.step, done };
      const known = Object.entries(marks).filter(([, v]) => Number.isFinite(v));
      // 开头：开口的时候（连续听的 listen 可能在几分钟前，不拿它当开头）；不知道就取最早的一个
      const zero = Number.isFinite(marks.speech) ? marks.speech : Math.min(...known.filter(([k]) => k !== "listen" || r.from !== "talk").map(([, v]) => v));
      const rel = (v) => Math.max(-86_400_000, Math.min(86_400_000, Math.round(v - zero)));
      const list = (items) => items.map(({ at: a, callId: _, ...rest }) => ({ t: rel(a), ...rest }));
      const row = {
        v: ROW_VERSION,
        id: rowId(),
        at: Math.round(done),
        ...(r.layer ? { layer: r.layer } : {}),
        ...(r.via ? { via: r.via } : {}),
        ...(early ? { early: true } : {}),
        end: safe(phase) ?? "",
        ...lean({ why: r.why ?? (phase === "failed" || phase === "dropped" ? whyCode(error) : undefined) }),
        ms: {
          hand: early ? null : span(r.said, r.handed),
          route: early ? null : span(r.handed, r.routed),
          step: span(r.routed, r.step),
          done: span(r.step, done),
        },
        wait: Number.isFinite(r.said) && Number.isFinite(r.step) ? Math.max(0, Math.round(r.step - r.said)) : null,
        total: span(r.said, done),
        ...lean({ from: r.from, chars: r.chars }),
        t: Object.fromEntries(known.map(([k, v]) => [k, rel(v)])),
      };
      if (Object.keys(r.asr).length) row.asr = r.asr;
      for (const k of ["dm", "steps", "calls", "plans"]) if (r[k].length) row[k] = list(r[k]);
      if (r.tries.length) row.tries = r.tries;
      if (r.apps.size) row.apps = [...r.apps];
      if (Object.keys(r.more).length) row.more = r.more;
      const using = packs();
      if (using) row.packs = using;
      try { void write?.(row); } catch { /* 只是日志 */ }
      // 没进过会话的看不出是不是无痕：话不收
      words?.ended(key, (r.session ?? into) ? row : null);
    },
  };
  // 每个打点都不外抛：记不下来不能影响说话、做事
  return Object.fromEntries(Object.entries(api).map(([name, fn]) => [name, quietly(fn)]));
}
