/**
 * 经 dsh 自己的工具管道调 dsh-cua（不改 dsh，dsh-hands-off）：dsh-cua 的同意弹窗、系统键鼠审批、「用户正在操作」
 * 检测都照常生效。
 *
 * - 会话里能直接调 `cua`（dsh-cua 配成 agentPreset: false 时）：原样调。
 * - 标准预设（程序模式）：调 `cua_run_code`，程序里只有一句 `await tools.cua(请求)`。读窗口的结果可能比程序输出
 *   上限（约 64KB）大，写到临时文件再读回来；其余结果小，直接 inspect 回来。
 * - ptc 预设：会话只有 run_code，`cua` 只在程序里能用，这里调不到 → 报错让模型照旧用 tools.cua（P1 不支持）。
 *   为什么调不到：ctx.tools.execute 走的是会话的根注册表，ptc 的根只认 run_code，`cua` 是它给程序的绑定，按名字查不到（UNKNOWN_TOOL）；
 *   desktop 在那里自己也是程序里的一次调用，再起一个 run_code 会撞上正在跑的（persistent PTC 不接受并发）。dsh 没有给插件调绑定的口子。
 *
 * 这些内层调用不记进会话（不带 log）。程序里的 cua 子调用 dsh 照样记，一轮之外的（/do、后台 task、后台盯）
 * 由 lib/turn-log.js 拦下，免得会话读不回来。
 */
import { isShotDenied } from "./denied.js";
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardTurnLog, markHostRoot, releaseHostRoot, turnOpenFor } from "./turn-log.js";

/** 把值写成 JS 源码里的字面量：一层 JSON 字符串再 JSON.parse，值里的任何字符都改变不了程序结构。 */
export function literal(value) {
  return `JSON.parse(${JSON.stringify(JSON.stringify(value))})`;
}

/** 一棵树的指纹：元素编号每读一次都会变，不算在内。 */
export function treePrint(tree) {
  const s = String(tree ?? "").replace(/^(\s*- )\[[^\]]*\] /gm, "$1");
  let [a, b] = [0xdeadbeef, 0x41c6ce57];
  for (let i = 0; i < s.length; i += 1) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  return `${s.length}.${a >>> 0}.${b >>> 0}`;
}

/**
 * 读一次界面，和刚核对过的一模一样才做这一下：整段在驱动的程序里跑，中间不回宿主，换了聊天、多了字的空档最短。
 * 这个函数会原样写进程序里，除了 print 不能用外面的东西。
 * @param spec - `{ read: getState 的参数, print, focused: 焦点窗口, line: 要动的控件在树里第几行（不动控件的是 -1）, within: 读了超过这么多毫秒就不做（可不给）, request: { method, params } }`
 * @returns `{ same: false }` 不一样，没做；`{ same: true, value, ms }` 做了，ms 是从开始读到动手
 */
export async function guardedStep(spec, cua, print, now = Date.now) {
  const at = now();
  let v;
  try { v = await cua({ method: "getState", params: spec.read }); } catch { return { same: false }; }
  if (!v || v.truncated || print(v.tree) !== spec.print || String(v.focusedWindowId) !== String(spec.focused)) return { same: false };
  const params = { ...spec.request.params };
  if (spec.line >= 0) {
    const id = /^\s*- \[([^\]]*)\]/.exec(v.tree.split("\n")[spec.line] ?? "");
    if (!id) return { same: false };
    Object.assign(params, { snapshotId: v.snapshotId, elementId: id[1] });
  }
  const ms = now() - at;
  // 读得太慢，看到的已经旧了。
  if (spec.within && ms > spec.within) return { same: false };
  return { same: true, ms, value: await cua({ method: spec.request.method, params }) };
}
export const guardedProgram = (spec) => `${treePrint}\n${guardedStep}\ninspect(JSON.stringify(await guardedStep(${literal(spec)}, (r) => tools.cua(r), treePrint)));`;

/** cua_run_code 的程序：调一次 tools.cua，结果写文件（file 给了）或 inspect。 */
export function programFor(request, file = null) {
  const call = `await tools.cua(${literal(request)})`;
  if (!file) return `inspect(JSON.stringify(${call}));`;
  return [
    `const __r = ${call};`,
    `const { writeFile } = await import("node:fs/promises");`,
    `await writeFile(${literal(file)}, JSON.stringify(__r));`,
    `inspect("ok");`,
  ].join("\n");
}

/**
 * desktop 自己发出去的内层调用的 callId（宿主内，模型造不出来）：tools/pre-execute 按它放行自己的调用，
 * 不再看 callId 前缀（12-20 第四轮复审：模型能造一个 desktop- 开头的 callId 绕过监听那一轮的拦截）。
 * 发出前记上，跑完删掉；最多记 OWN_CALLS_MAX 个，满了先丢最早的（卡住没回的不至于越积越多）。
 */
const ownCalls = new Set();
const OWN_CALLS_MAX = 512;

/** 正在跑的 guarded 程序（根调用的 callId）→ 它已经送到驱动门口的那几下：`{ method, error }`。 */
const strikes = new Map(); // 值是 `{ calls, last, signal, refused }`
let heard = false; // 见过自己的程序里的调用从 watchStrike 过：没见过的话，strikes 里没有也说明不了什么
/**
 * 程序里每一下真要交给驱动之前（tools/execute）都从这里过一次。叫停的时候靠它说得准：动手的那一下没来过，就一定没做。
 * @returns next() 的结果，原样
 */
export async function watchStrike(exec, next) {
  if (exec?.parent === undefined || !ownCalls.has(exec.rootCallId)) return next();
  heard = true;
  const seen = strikes.get(exec.rootCallId);
  if (!seen) return next();
  let method = null;
  try { method = (typeof exec.arguments === "string" ? JSON.parse(exec.arguments) : exec.arguments)?.method ?? null; } catch { /* 认不出是哪一下：下面当成动过手 */ }
  const one = { method, error: "" };
  // 真要动手的那一下，出门之前再问最后一次：不行就不交给驱动，说得准没做。
  if (method !== "getState") {
    const why = seen.signal?.aborted ? "stopped" : seen.last ? await Promise.resolve().then(seen.last).catch(() => "error") : null;
    if (why || seen.signal?.aborted) { seen.refused = why || "stopped"; throw new Error("界面刚变了，这一下没做"); }
  }
  seen.calls.push(one);
  const r = await next();
  if (r?.isError) one.error = String(r.error?.message ?? "");
  return r;
}

/** 发一个自己的调用：起一个 callId 记进 ownCalls。用完要 releaseCallId。 */
export function ownCallId() {
  const id = `desktop-${randomUUID()}`;
  ownCalls.add(id);
  // 程序子调用的记录按它认（lib/turn-log.js：一轮之外的不写进会话）
  markHostRoot(id);
  while (ownCalls.size > OWN_CALLS_MAX) ownCalls.delete(ownCalls.values().next().value);
  return id;
}

/** 自己的调用跑完了：从 ownCalls 里删掉（程序子调用的记录再认一阵，lib/turn-log.js ROOT_GRACE_MS）。 */
export function releaseCallId(id) {
  ownCalls.delete(id);
  releaseHostRoot(id);
}

/**
 * 这次工具调用是不是宿主自己发的（不是模型发的）：desktop 的内层调用（ownCalls 里有），
 * 或者电脑操作 MCP 服务自己的 Agent 发的程序调用（callId 是 cua-mcp-数字，会话也是它建的 cua-mcp- 会话；
 * 会话 id 模型改不了）。
 */
export function isOwnCall(exec) {
  const id = exec?.callId;
  if (typeof id !== "string" || !id) return false;
  if (ownCalls.has(id)) return true;
  // 内层调用发起的程序里再调的工具（PTC 子调用，比如 cua_run_code 里的 cua）：dsh 给它带上根调用的 callId（rootCallId），
  // 根是自己发的就算自己的（12-20：只认 callId 时，desktop 程序里的 cua 子调用全被当成模型的、整个 desktop 用不了）。
  // 模型自己发的根调用 id 不在 ownCalls 里，它程序里的子调用照样不算。
  const root = exec?.rootCallId;
  if (exec?.parent !== undefined && typeof root === "string" && ownCalls.has(root)) return true;
  const sid = exec?.agent?.session?.id ?? exec?.agent?.id;
  return /^cua-mcp-\d+$/.test(id) && typeof sid === "string" && sid.startsWith("cua-mcp-");
}

export class DriverError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

/**
 * @param ctx - 插件的 ctx（要有 ctx.tools.get / execute）。
 * @param exec - 本次工具执行（agent、toolStep、deferContext、concludeTurn）。
 * @returns {{ transport, call(method, params, signal) }}
 */
/** Agent → 它最后一次电脑操作调用（跑完才发下一次；见 createDriver 里的 dispatch）。 */
const lanes = new WeakMap();
/** 排队等前一次电脑操作最多等多久（毫秒）。 */
const LANE_WAIT_MS = 15_000;

/** 这个会话里 desktop 用不用得了（ptc 会话用不了）。 */
export function canDrive(ctx, exec) {
  try { createDriver(ctx, exec); return true; } catch { return false; }
}

export function createDriver(ctx, exec) {
  const { agent, toolStep } = exec;
  // 一轮之外发的（会话里的 /do、后台做的 task 和盯着的）：程序子调用的记录不写进会话（lib/turn-log.js）
  try { guardTurnLog(agent?.session, turnOpenFor(ctx, agent?.session)); } catch { /* 加不上照旧 */ }
  const reachable = (name) => {
    let entry;
    try {
      entry = ctx.tools.get(name, agent);
    } catch {
      return false;
    }
    return entry !== undefined && (!toolStep || toolStep.declares(entry));
  };
  const transport = reachable("cua") ? "cua" : reachable("cua_run_code") ? "cua_run_code" : null;
  if (transport === null) {
    throw new DriverError(
      reachable("run_code")
        ? "这个会话是 ptc 预设，desktop 暂时用不了；请在 run_code 里照旧用 tools.cua。"
        : "这个会话没有电脑操作（dsh-cua 没开，或者是只读的聊天模式）。",
      "DESKTOP_UNAVAILABLE",
    );
  }

  // 同一个 Agent 的电脑操作一个接一个发：读界面、截图等不及（within 2 秒）就先往下走了，那次调用其实还在跑，
  // 紧接着的下一次会撞上「persistent PTC does not accept concurrent runs」（12-19 叠层的块：click 后的 wait 400ms 报错，后面几步都没做）。
  // 排在它后面等它跑完再发。
  function dispatch(args, signal, seen) {
    const key = agent ?? lanes;
    const prev = lanes.get(key) ?? Promise.resolve();
    // 前一次一直不回（卡死）也不永远等：最多等 LANE_WAIT_MS 就照发（撞上了照旧报错）。
    let timer;
    const waited = Promise.race([prev, new Promise((r) => { timer = setTimeout(r, LANE_WAIT_MS); })]).finally(() => clearTimeout(timer));
    const run = waited.then(() => send(args, signal, seen));
    lanes.set(key, run.catch(() => {}));
    return run;
  }

  async function send(args, signal, seen = null) {
    signal?.throwIfAborted();
    const callId = ownCallId();
    if (seen) { seen.sent = true; strikes.set(callId, seen); }
    let batch;
    try {
      batch = await ctx.tools.execute({
        agent,
        toolStep,
        // dsh 的 execute 一定要 signal（读 signal.aborted）。没给的是收尾的调用（画到一半出错后松开鼠标键）：
        // 给一个自己的、有时限的，不能跟着已经中止的那个一起不发（12-17 审查：松键请求从没发出去，左键一直按着）。
        signal: signal ?? AbortSignal.timeout(10_000),
        calls: [{ type: "tool-call", name: transport, id: callId, arguments: JSON.stringify(args) }],
      });
    } finally {
      // dsh 等程序里开了头的都有了结果才回来：这以后不会再有了。
      strikes.delete(callId);
      releaseCallId(callId);
    }
    // dsh 的「重复调用提醒」把这些内层调用当成模型自己调的（ctx.tools.execute 带不了 parent）：滑块一格格加、
    // 读界面连着读同样的参数，就给模型塞「You are repeating the exact same tool call」（12-17 r37 一轮 4 条）。不转给模型。
    for (const message of batch.additionalContexts ?? []) {
      if (message?.source?.kind === "repeat-tool-reminder") continue;
      // 后台做的 task（index.js background）：工具调用早就返回了，这时再补上下文、结束这一轮会出错，不管它。
      try { exec.deferContext?.(message); } catch { /* 调用已经结束 */ }
    }
    if (batch.concluded) { try { exec.concludeTurn?.(); } catch { /* 调用已经结束 */ } }
    signal?.throwIfAborted();
    const result = batch.results?.[0]?.result;
    if (!result) throw new DriverError("电脑操作没有回应", "NO_RESULT");
    if (result.isError) {
      const e = result.error ?? {};
      throw new DriverError(firstLines(e.message ?? "电脑操作出错"), e.code ?? e.info?.code);
    }
    return result;
  }

  async function call(method, params, signal) {
    const request = { method, params };
    if (transport === "cua") return (await dispatch(request, signal)).value;
    const big = method === "getState";
    const file = big ? join(tmpdir(), `qiao-desktop-${randomUUID()}.json`) : null;
    try {
      const { value } = await dispatch({ code: programFor(request, file), description: `desktop · ${method}` }, signal);
      if (value?.error) throw new DriverError(errorText(value.error), value.error?.code);
      if (big) {
        try {
          return JSON.parse(await readFile(file, "utf8"));
        } catch {
          // 程序里写不了文件（沙箱）：退回 inspect，大窗口可能被截断。
          const again = await dispatch({ code: programFor(request), description: `desktop · ${method}` }, signal);
          return parseLogs(again.value);
        }
      }
      return parseLogs(value);
    } finally {
      if (file) await rm(file, { force: true }).catch(() => {});
    }
  }

  /**
   * 一串动作一次送完（画画：移动、按下、移动……、松开）。程序模式下是一个程序，按下的键最后一定松开；
   * 直接调 cua 时一条条送，同样保证松开。画得多要等久，程序的时限放到 10 分钟。
   * 中途出错时错误带 `done`：做完了前几个动作（画画据此算出画到第几笔）；不知道就没有。
   */
  async function batch(requests, release, signal) {
    // 按下先记上再发（发出去以后才出错也要松）；按下明确没发出去（NOT_PRESSED）就不算按着。
    // 松键不跟着中止走，没发成隔一会儿再发一次不带窗口编号的（releaseButton）。
    const isDown = (r) => r.method === "toggleMouse" && r.params?.direction === "down";
    const letGo = () => releaseButton((p) => call(release.method, p), release.params ?? {}, (ms) => new Promise((r) => setTimeout(r, ms)));
    if (transport === "cua") {
      let held = false;
      let done = 0;
      try {
        for (const r of requests) {
          signal?.throwIfAborted();
          if (isDown(r)) held = true;
          try {
            await dispatch(r, signal);
          } catch (error) {
            if (isDown(r) && NOT_PRESSED.test(errCode(error))) held = false;
            throw error;
          }
          done += 1;
          if (r.method === "toggleMouse" && r.params?.direction === "up") held = false;
        }
      } catch (error) {
        if (error && typeof error === "object") error.done = done;
        throw error;
      } finally {
        if (held && release) await letGo();
      }
      return;
    }
    const { windowId: _drop, ...plainUp } = release?.params ?? {};
    // 程序里数做到第几个，出错时把数写在错误信息最前面（[[done:n]]），这边取出来。
    const code = [
      `const __q = ${literal(requests)};`,
      `const __up = ${literal(release)};`,
      `const __up2 = ${literal({ ...release, params: plainUp })};`,
      `const __notPressed = ${NOT_PRESSED};`,
      "const __code = (e) => `${e?.code ?? \"\"} ${e?.message ?? e ?? \"\"}`;",
      "let __held = false;",
      "let __done = 0;",
      "try {",
      "  for (const r of __q) {",
      "    const __down = r.method === \"toggleMouse\" && r.params.direction === \"down\";",
      "    if (__down) __held = true;",
      "    try { await tools.cua(r); } catch (__x) { if (__down && __notPressed.test(__code(__x))) __held = false; throw __x; }",
      "    __done += 1;",
      "    if (r.method === \"toggleMouse\" && r.params.direction === \"up\") __held = false;",
      "  }",
      "} catch (__e) {",
      "  try { __e.message = `[[done:${__done}]] ${__e?.message ?? \"\"}`; } catch {}",
      "  throw __e;",
      "} finally {",
      "  if (__held && __up) {",
      "    try { await tools.cua(__up); } catch (__x) {",
      "      if (!/USER_ACTIVE/.test(__code(__x))) {",
      "        try { await new Promise((r) => setTimeout(r, 200)); } catch {}",
      "        try { await tools.cua(__up2); } catch {}",
      "      }",
      "    }",
      "  }",
      "}",
      "inspect(\"ok\");",
    ].join("\n");
    // 说明按这一串是什么写：type 按成的一串键不是画画（第三次复审：写成「画 0 笔」）。
    const strokes = requests.filter((r) => r.method === "toggleMouse" && r.params.direction === "down").length;
    const keys = requests.filter((r) => r.method === "pressKey").length;
    const description = strokes ? `desktop · 画 ${strokes} 笔` : keys ? `desktop · 按 ${keys} 个键` : `desktop · ${requests.length} 步`;
    let value;
    try {
      ({ value } = await dispatch({ code, description, timeoutMs: 600_000 }, signal));
    } catch (error) {
      // 程序本身没跑完就断了（中止、超时、回不来）：程序里的松键不一定跑到了，宿主这边再松一次。
      if (strokes && release) await letGo();
      throw error;
    }
    if (value?.error) {
      const text = errorText(value.error);
      const mark = /\[\[done:(\d+)\]\]\s*/.exec(text);
      const error = new DriverError(mark ? text.replace(mark[0], "") : text, value.error?.code);
      if (mark) error.done = Number(mark[1]);
      throw error;
    }
  }

  /**
   * 读一次、对得上才做（guardedStep）。只能一步步调的（transport "cua"）没有它：中间要回宿主。
   * 出错、叫停时，动手的那一下说得准没做的，抛出的错带 undone: true；驱动自己说了为什么的，照它说的抛。没有这一项就是说不准。
   * spec.last（不进程序，在宿主里跑）：动手的那一下交给驱动之前最后问一次，回了理由就不做，也算说得准没做。
   */
  async function guarded({ last = null, ...spec }, signal) {
    const seen = { sent: false, calls: [], last, signal, refused: null };
    const held = () => Object.assign(new DriverError("界面刚变了，这一下没做"), { undone: true });
    let value;
    try {
      ({ value } = await dispatch({ code: guardedProgram(spec), description: `desktop · ${spec.request.method}` }, signal, seen));
    } catch (error) {
      if (seen.refused) throw held();
      const did = seen.calls.find((c) => c.method !== "getState");
      if (did ? !did.error : seen.sent && !heard) throw error;
      const e = new DriverError(did?.error || String(error?.message ?? error), error?.code);
      if (!did) e.undone = true;
      throw e;
    }
    if (seen.refused) throw held();
    if (value?.error) throw new DriverError(errorText(value.error), value.error?.code);
    return parseLogs(value);
  }

  /** 窗口截图 → dsh 的图片附件（模型能看的那种）；拿不到回 null。 */
  async function screenshot(params, signal) {
    const result = transport === "cua"
      ? await dispatch({ method: "screenshot", params }, signal)
      : await dispatch({ code: `inspect(await tools.cua(${literal({ method: "screenshot", params })}));`, description: "desktop · 截图" }, signal);
    const image = findImage(result);
    // 程序里抛的错在 value.error 里：没有录屏权限要让上面知道（lib/denied.js），别的照旧当没截到。
    const failed = image ? null : result.value?.error;
    if (failed) {
      const error = new DriverError(errorText(failed), failed.code);
      if (isShotDenied(error)) throw error;
    }
    return image;
  }

  /**
   * 经 dsh 的 bash 工具跑一条命令（沙箱、审批、qiao-desktop 的 gate 照旧）：task 的 policy 程序每一步用（lib/policy.js）。
   * bash 的 description 是必填的（12-18 实测：没给，每一步都报 invalid arguments）。
   * 时限自己掐：bash 超时不杀进程，转成后台 job 一直跑、跑完还会叫醒会话（12-18 复审）。给 bash 的时限多 5 秒，
   * 自己的先到，中止时 dsh 会杀掉它。
   * @returns `{ ok, stdout, stderr, exitCode, timedOut }`；这个会话没有 bash、跑出错、超时的 ok 为 false。用户点了停止就抛出。
   */
  async function shell(command, signal, timeoutMs = 10_000) {
    signal?.throwIfAborted();
    if (!reachable("bash")) return { ok: false, stdout: "", stderr: "这个会话没有 bash", exitCode: null, timedOut: false };
    const timer = new AbortController();
    const clock = setTimeout(() => timer.abort(new Error("policy step timed out")), timeoutMs);
    const late = { ok: false, stdout: "", stderr: `超过 ${Math.round(timeoutMs / 1000)} 秒没算出下一步`, exitCode: null, timedOut: true };
    let batch;
    const callId = ownCallId();
    try {
      batch = await ctx.tools.execute({
        agent,
        toolStep,
        signal: signal ? AbortSignal.any([signal, timer.signal]) : timer.signal,
        calls: [{ type: "tool-call", name: "bash", id: callId, arguments: JSON.stringify({ description: "按局面算下一步", command, timeoutMs: timeoutMs + 5000 }) }],
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (timer.signal.aborted) return late;
      throw error;
    } finally {
      clearTimeout(clock);
      releaseCallId(callId);
    }
    if (batch.concluded) { try { exec.concludeTurn?.(); } catch { /* 调用已经结束 */ } }
    signal?.throwIfAborted();
    if (timer.signal.aborted) return late;
    const result = batch.results?.[0]?.result;
    if (!result || result.isError) return { ok: false, stdout: "", stderr: firstLines(result?.error?.message ?? "命令没跑成"), exitCode: null, timedOut: false };
    const v = result.value ?? {};
    if (v.timedOut || v.kind === "promoted" || v.kind === "background") return late;
    const stdout = typeof v.stdout?.text === "string" ? v.stdout.text : typeof v.output === "string" ? v.output : "";
    const stderr = typeof v.stderr?.text === "string" ? v.stderr.text : "";
    const exitCode = typeof v.exitCode === "number" ? v.exitCode : null;
    return { ok: exitCode === 0, stdout, stderr, exitCode, timedOut: false };
  }

  /**
   * 这个会话能不能用 bash（12-19 复审：Windows 这类会话没有 bash，提了解法、写了草稿也交不上去，白给）。
   * 只看 bash 工具在不在、这一步声明了没有，不真跑。
   */
  const canShell = () => reachable("bash");

  return { transport, call, batch, guarded: transport === "cua" ? null : guarded, screenshot, shell, canShell };
}

/** 工具结果里的第一张图片附件（content 里的 { type: "image", attachment }）。 */
export function findImage(result, depth = 0) {
  if (!result || typeof result !== "object" || depth > 4) return null;
  if (result.type === "image" && result.attachment && typeof result.attachment.attachmentId === "string") return result.attachment;
  for (const v of Array.isArray(result) ? result : Object.values(result)) {
    const hit = findImage(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function parseLogs(value) {
  if (value?.outputTruncated) throw new DriverError("窗口太大，结果被截断了；用 window 选一个窗口再试", "OUTPUT_TRUNCATED");
  const text = Array.isArray(value?.logs) ? value.logs.join("") : "";
  try {
    return JSON.parse(text);
  } catch {
    throw new DriverError(`电脑操作的结果读不懂：${text.slice(0, 200)}`, "BAD_OUTPUT");
  }
}

function errorText(error) {
  if (typeof error === "string") return error;
  return error?.message ?? JSON.stringify(error).slice(0, 300);
}

/** 程序里抛的错带着调用栈：只留前两行。 */
function firstLines(message) {
  return String(message).split("\n").filter((l) => !/^\s+at /.test(l)).slice(0, 2).join(" ").slice(0, 400);
}

/** 按下明确没发出去的错（应用不在前台、用户正在用键盘鼠标、窗口被挡）：不算按着。 */
export const NOT_PRESSED = /FOREGROUND_REQUIRED|USER_ACTIVE|WINDOW_OBSCURED/;
/** 松鼠标键没发成：隔多久再发一次。 */
const RELEASE_RETRY_MS = 200;

function errCode(error) {
  return `${error?.code ?? ""} ${error?.message ?? error ?? ""}`;
}

/**
 * 松开鼠标左键：send 不跟着中止走（直接发）。没发成（窗口刚好关了、换了，带窗口编号的请求被拒）隔一会儿再发一次
 * 不带窗口编号的；用户正在用键盘鼠标（USER_ACTIVE）就不发不带窗口的（那会松掉用户自己按着的键）。摆窗口拖标题栏、画画都用。不抛。
 */
export async function releaseButton(send, params, wait) {
  try {
    await send(params);
  } catch (error) {
    if (/USER_ACTIVE/.test(errCode(error))) return;
    await wait(RELEASE_RETRY_MS);
    const { windowId: _drop, ...plain } = params;
    await send(plain).catch(() => null);
  }
}
