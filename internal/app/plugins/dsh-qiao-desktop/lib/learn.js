/**
 * 每个会话一轮一轮地收集过程，一轮做完时决定：记成败、复盘存成做法，还是什么都不做（设计稿 §8.6）。
 * 纯逻辑，存储和复盘模型由调用方给。
 */

import { acted, appsOf, begun, checkRecipe, createTrace, followed, keptLines, newId, sameApp, sitesOf, wasteful } from "./memory.js";
import { userTextOf } from "./intent.js";
import { CORRECT_MS } from "./corrected.js";
import { withoutTargetNote } from "./target.js";

/** 用户自己停下的（停止键）；上层停下、插话打断重来、会话关掉不算（撤回这类由调用方另外排除）。 */
export function userStopped(reason) {
  return reason?.kind === "aborted" && reason?.reason?.kind === "user";
}

/**
 * @param deps.store - createMemoryStore()。
 * @param deps.review - `(trace, existing) → JSON|null`（createReviewer()）；没有就只记成败、不复盘。
 * @param deps.builtinFor - `(app) → 这个应用的内置 / 做法包里的做法`（照着做顺利的不另存；复盘写出一样的也不另存）。
 * @param deps.incognito - `(session) → boolean`。
 * @param deps.corrected - `({ ask, reply, text, minutes }) → Promise<boolean>`：用户的下一句是不是在纠正上一轮
 *   （lib/corrected.js，决策模型判断）；没有就不判断。
 * @param deps.log - `(message) → void`。
 */
export function createLearner({ store, review, builtinFor = () => [], incognito = () => false, corrected = null, log = () => {}, now = () => Date.now() }) {
  const traces = new Map(); // 会话 id → 这一轮的过程
  const calls = new Map(); // 工具调用 id → { name, summary }（没等到结果的，多了丢最早的）
  const pending = new Set();
  // 会话 id → 上一轮做完时用上的本地做法（ids 是 Promise：复盘还在做时先挂着），等下一句话判断是不是纠正。
  const lastTurn = new Map();
  const track = (p) => {
    const q = p.catch((error) => log(`learn: ${error instanceof Error ? error.message : String(error)}`)).finally(() => pending.delete(q));
    pending.add(q);
    return q;
  };

  /**
   * @param opts.stopped - 这一轮是不是用户停下的（调用方知道插话重来这类不算的情况）；不给就按 turn/end 的原因判断。
   */
  function onEvent(session, event, opts = {}) {
    const id = session?.id;
    if (id === undefined || !event) return;
    const text = withoutTargetNote(userTextOf(event)); // 附的「多半听错了」不是用户说的，不能当成在纠正
    if (text !== null) {
      const cur = traces.get(id);
      // 同一轮里插话：接着记在这一轮上；上一轮结束了才开新的。
      if (!cur || cur.ended) {
        const t = createTrace(text, now());
        t.skip = incognito(session);
        traces.set(id, t);
        const prev = lastTurn.get(id);
        lastTurn.delete(id);
        if (prev && !t.skip) track(judgeCorrection(prev, text));
      } else cur.ask = `${cur.ask}\n（中途补充）${text}`;
      return;
    }
    const t = traces.get(id);
    if (!t || t.ended) return;
    switch (event.type) {
      case "step/start":
        t.requests += 1;
        break;
      case "assistant/message": {
        const parts = Array.isArray(event.data?.message?.content) ? event.data.message.content : [];
        const said = parts.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join("").trim();
        if (said) t.reply = said;
        break;
      }
      case "tool/call": {
        const d = event.data ?? {};
        if (d.name && d.name !== "desktop") {
          calls.set(d.callId, { name: d.name, summary: d.name === "cua_run_code" ? summarize(d.arguments) : d.name === "cua" ? rawSummary(d.arguments) : "" });
          if (calls.size > 200) calls.delete(calls.keys().next().value);
        }
        break;
      }
      case "tool/result": {
        const callId = event.data?.message?.toolCallId;
        const c = calls.get(callId);
        if (c) {
          calls.delete(callId);
          t.steps.push({ kind: "tool", ...c });
        }
        break;
      }
      case "turn/end": {
        t.ended = event.data?.reason?.kind ?? "unknown";
        t.endedAt = now();
        lastTurn.delete(id);
        if (t.ended === "completed" && !t.skip) {
          const done = finish(t);
          // 上一轮用上的做法等下一句话（判断是不是纠正）；复盘出错就当没用上。
          lastTurn.set(id, { ask: t.ask, reply: t.reply ?? "", endedAt: t.endedAt, ids: done.then((ids) => ids ?? [], () => []) });
          track(done.finally(() => {
            if (traces.get(id) === t) traces.delete(id); // 做完就不留这一轮的过程
          }));
        } else {
          traces.delete(id);
          // 用户中途停下：照着做的那份做法记一次失败（12-20：坏做法不能一直留着）。
          if (!t.skip && (opts.stopped ?? userStopped(event.data?.reason))) track(stoppedTurn(t));
        }
        break;
      }
      default:
    }
  }

  /** 这一轮送过、而且开始照着做了的本地做法（id）。 */
  async function begunLocal(t) {
    if (!t.delivered.size) return [];
    const list = await store.load();
    return list.filter((m) => t.delivered.has(m.id) && (followed(m, t) || begun(m, t))).map((m) => m.id);
  }

  async function fail(ids, why) {
    const all = await store.load();
    for (const mid of ids) {
      const m = all.find((x) => x.id === mid);
      if (!m) continue;
      const gone = await store.used(mid, false);
      log(`learn: 做法「${m.task}」${why}，记一次失败${gone ? "，连续两次没做成，删掉了" : ""}`);
    }
  }

  async function stoppedTurn(t) {
    const ids = await begunLocal(t);
    if (ids.length) await fail(ids, "用户中途停下了");
  }

  /** 上一轮用上了本地做法，用户接着说的这句不久：问是不是在纠正，是就给那几份记一次失败。 */
  async function judgeCorrection(prev, text) {
    if (!corrected) return;
    const since = now() - prev.endedAt;
    if (!(since >= 0) || since >= CORRECT_MS) return;
    const ids = await prev.ids;
    if (!ids.length) return;
    const yes = await corrected({ ask: prev.ask, reply: prev.reply, text, minutes: since / 60_000 }).catch(() => false);
    if (yes === true) await fail(ids, "做完后用户纠正了");
  }

  /** desktop 每次调用后由工具记一笔。 */
  function onDesktop(sessionId, step) {
    const t = traces.get(sessionId);
    if (t && !t.ended) t.steps.push({ kind: "desktop", ...step });
  }

  /** 这一轮给模型送过哪些做法（上下文里的、附在结果后面的）。 */
  function delivered(sessionId, ids) {
    const t = traces.get(sessionId);
    if (t && !t.ended) for (const id of ids) t.delivered.add(id);
  }

  /**
   * 一轮做完：记成败、复盘。返回这一轮用上的本地做法（照着做了的、刚存下或改进的）的 id，下一句是纠正时给它们记失败。
   */
  async function finish(t) {
    // 送过、开始照着做了的先算上（下面因为几个应用、没动界面这类原因不记成败的，下一句纠正时也要能记失败）。
    const begunIds = await begunLocal(t);
    if (!acted(t)) return begunIds;
    const apps = appsOf(t);
    if (apps.length !== 1) {
      log(`learn: 这一轮用了 ${apps.length} 个应用，先不记`);
      return begunIds;
    }
    const app = apps[0];
    // 浏览器里在哪个网站做的（只看动手做事的那几步）：一个网站就按它取已有的、复盘决定要不要按它存；
    // 在好几个网站上动过手，说不清是哪个的做法，不存新的（同应用不同网站不混用）。日志里不写网站。
    const sites = sitesOf(t, app);
    const site = sites.length === 1 ? sites[0] : undefined;
    const where = app.name;
    const shared = builtinFor(app) ?? [];
    // 只有送过、而且这一轮真照着做了的那份才记成败（同一个应用送了好几份，没用上的不算）。
    // 别的网站的做法这里拿不到；送过又照着做了的也算上（一轮里换了网站）。
    const all = await store.load();
    const usedLocal = all.filter((m) => sameApp(m.app, app) && t.delivered.has(m.id) && followed(m, t));
    const usedShared = shared.some((r) => t.delivered.has(r.id) && followed(r, t));
    const broke = t.steps.some((s) => (s.kind === "desktop" && keptLines(s.text).some((l) => /^[✗⚠]/.test(l))) || (s.kind === "tool" && (s.name === "cua_run_code" || s.name === "cua")));
    // 宿主核对过做成了才算数（12-18 用户：有问题的别学进去）：模型自己说做完了不算。
    const done = verifiedEnd(t);
    const used = new Set([...begunIds, ...usedLocal.map((m) => m.id)]);
    for (const m of usedLocal) {
      if (!broke && !done) continue; // 没出错也没核对上：成败都不记（下一句是纠正时再记）
      const gone = await store.used(m.id, !broke);
      // 这一轮已经因为出错记过失败的：下一句纠正不再记（同一轮只记一次）。
      if (broke) used.delete(m.id);
      if (gone) log(`learn: 做法「${m.task}」连续两次没做成，删掉了`);
    }
    if ((usedLocal.length || usedShared) && !wasteful(t)) return [...used];
    if (!done) {
      log(`learn: ${where} 没记：最后没核对上做成了`);
      return [...used];
    }
    if (!review) return [...used];
    if (sites.length > 1) {
      log(`learn: ${app.name} 没记：这一轮到过 ${sites.length} 个网站`);
      return [...used];
    }
    const left = await store.forApp(app, site);
    t.site = site; // 复盘时告诉模型在哪个网站上做的，由它判断做法是不是只对这个网站有效
    const out = await review(t, left);
    const checked = checkRecipe(out, t);
    if (!checked.recipe) {
      log(`learn: ${where} 没记：${checked.why}`);
      return [...used];
    }
    const r = checked.recipe;
    const sameCommands = (a, b) => a.length === b.length && a.every((c, i) => c.trim() === String(b[i]).trim());
    const twin = shared.find((x) => x.commands?.length && sameCommands(r.commands, x.commands));
    if (twin) {
      log(`learn: ${where}「${r.task}」和已有的做法一样，不另存`);
      return [...used];
    }
    const old = r.sameAs ? left.find((m) => m.id === r.sameAs) : undefined;
    const seconds = Math.round(((t.endedAt ?? now()) - t.started) / 100) / 10;
    // 改进原来那份：指令真改了才清零失败次数（一字不改的「改进」不能让坏做法活下去）。
    const changed = old ? !sameCommands(r.commands, old.commands) : true;
    // 按网站存：复盘模型说只对这个网页有效、而且知道是哪个网站才带 site。
    // 改进的是网站版：留在那个网站。改进的是通用的：不是网页专用就改原来那份（保持通用）；
    // 是网页专用的，另存一份这个网站的，通用那份不动。
    const pageOnly = Boolean(site && r.siteOnly);
    const fields = { app, task: r.task, params: r.params, commands: r.commands, notes: r.notes, source: { requests: t.requests, seconds } };
    if (old && (old.site || !pageOnly)) {
      await store.put({ id: old.id, ...fields, ...(old.site ? { site: old.site } : {}), ...(changed ? { fails: 0 } : {}) });
      used.delete(old.id); // 下一句纠正的是这一轮照着做的旧版本，不算到改进后的头上
      log(`learn: ${where}「${r.task}」改进了（${r.commands.length} 行）`);
      return [...used];
    }
    const savedId = newId(now());
    await store.put({ id: savedId, ...fields, ...(pageOnly ? { site } : {}) });
    // 新存的（包括从通用那份另存的网站版）是从这一轮学来的：下一句纠正时也记它一次失败。
    used.add(savedId);
    log(`learn: ${where}「${r.task}」${old ? "另存了一份网页专用的" : "记下了"}（${r.commands.length} 行）`);
    return [...used];
  }

  /**
   * 快捷输入里快模型直接做的一件事（lib/fast.js，不是会话的一轮，没有事件）：同样收集过程、做成了复盘存下，下次宿主直接做。
   * @returns `end(made)`：做完时叫一次
   */
  function quick(session, said) {
    const id = session?.id;
    const cur = traces.get(id);
    if (id === undefined || (cur && !cur.ended) || incognito(session)) return () => {};
    const t = createTrace(String(said ?? ""), now());
    t.requests = 1;
    traces.set(id, t);
    return (made) => {
      if (traces.get(id) === t) traces.delete(id);
      if (t.ended) return;
      t.ended = made ? "completed" : "failed";
      t.endedAt = now();
      if (!made) return;
      const done = finish(t);
      lastTurn.set(id, { ask: t.ask, reply: "", endedAt: t.endedAt, ids: done.then((ids) => ids ?? [], () => []) });
      track(done);
    };
  }

  /** 宿主回放了学到的一份（lib/replay.js）：记成败；做成的，用户接着说的是纠正时再记一次失败。 */
  function played(session, { id: mid, ask, reply = "", made }) {
    if (made) {
      track(store.used(mid, true));
      if (session?.id !== undefined) lastTurn.set(session.id, { ask, reply, endedAt: now(), ids: Promise.resolve([mid]) });
    } else track(fail([mid], "回放没做成"));
  }

  return {
    onEvent,
    quick,
    played,
    onDesktop,
    delivered,
    /** 测试用：等后台的复盘做完。 */
    settle: () => Promise.all([...pending]),
  };
}

/**
 * 这一轮是不是核对过做成了才结束的：最后一次 desktop 的结果是「全部做完，看了截图，做成了」「全部做完，已核对」或快循环的「✔ 做成了」，
 * 那一次没有 ✗、⚠，之后也没再用 cua、cua_run_code 动界面。用户中途停下的那种根本不到这里（turn/end 不是 completed）。
 */
export function verifiedEnd(t) {
  const lastDesktop = t.steps.map((s) => s.kind).lastIndexOf("desktop");
  if (lastDesktop < 0) return false;
  if (t.steps.slice(lastDesktop + 1).some((s) => s.kind === "tool" && (s.name === "cua_run_code" || s.name === "cua"))) return false;
  const text = String(t.steps[lastDesktop].text ?? "");
  if (keptLines(text).some((l) => /^[✗⚠]/.test(l))) return false;
  return /全部做完，(看了截图，做成了|已核对)|^✔ 做成了/m.test(text);
}

function summarize(args) {
  let a = args;
  if (typeof a === "string") {
    try { a = JSON.parse(a); } catch { /* 留原样 */ }
  }
  const text = typeof a === "object" && a !== null ? (a.code ?? a.command ?? a.cmd ?? JSON.stringify(a)) : String(a ?? "");
  return String(text).replace(/\s+/g, " ").slice(0, 300);
}

export { sameApp };

/** 单步 cua 的一行摘要：方法名加参数（模型直接调的，desktop 的内层调用不记）。 */
function rawSummary(args) {
  try {
    const a = typeof args === "string" ? JSON.parse(args) : args;
    return `${a?.method ?? "?"} ${JSON.stringify(a?.params ?? {})}`.slice(0, 200);
  } catch {
    return "";
  }
}
