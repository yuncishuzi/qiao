/**
 * 借用户真鼠标的开发日志（用户 12-21：先摸清什么情况下会动他的鼠标，再一个个消掉）。
 *
 * 大部分操作不动鼠标：AX 动作、后台点击（点控件编号）、键盘发给进程。用到真实指针的是带 useSystemInput: true 的
 * click、mouseMove、toggleMouse、drag、scroll（dsh 会把系统指针移过去）。这里包在驱动的 call / batch 外面，
 * 每用一次真实指针记一行；为什么用、之前试过什么由调用点在动手前说一声（because），记日志的事都在这个文件里，
 * run.js 那边每处只加一行。
 *
 * 一次「借用」= 同一个原因下连着发的几下（拖动、画一笔是按下、几段移动、松开，算一次）；两下之间隔了 GAP_MS 以上、
 * 或者调用点又说了一次原因，就算下一次。没说原因的照样记，原因是 unlabeled：日志里看到它就是有调用点漏了。
 *
 * 隐私：只在开发版（QIAO_DEV_PLUGINS）记、无痕会话不记；只记下面这几个结构字段，都是固定的枚举或数字：
 * 不记用户说的话、控件上的字、窗口标题、截图，也不记驱动报错的原文（只取错误码）。
 *
 * 一行：{ at, reason, app, kind, tried, whyNot, ms, calls, ok, error, userActive }
 * - at：开始的时间（毫秒）；ms：从第一下发出到最后一下回来，含 dsh 等用户停手的时间；calls：发了几下（一批算一下）；
 * - app：应用的 bundle id（拿不到是 null）；kind：click / doubleclick / rightclick / drag / draw / move；
 * - tried：之前试过的无鼠标办法；whyNot：它为什么不行（或者为什么这里直接用真鼠标）；
 * - ok：最后一下有没有出错；error：错误码（USER_ACTIVE、FOREGROUND_REQUIRED、WINDOW_OBSCURED…）；
 * - userActive：用的时候用户是不是在动键盘鼠标。dsh 发真实输入前要等用户停手一会儿，等不到报 USER_ACTIVE：
 *   报了是 true；发出去了是 false（发的那一刻用户没在动）；别的错拿不准，是 null。
 *
 * 文件：<目录>/mouse-YYYY-MM-DD.jsonl（本地日期），一天一个；一天超过 DAY_MAX_BYTES 不再写；只留 KEEP_DAYS 天。
 * 统计：scripts/desktop/mouse-usage.mjs。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { promises as fsp } from "node:fs";
import { join } from "node:path";

/** 为什么借真鼠标：按代码路径定（run.js、window.js、live.js 里说原因的那一行）。 */
export const REASONS = Object.freeze([
  "menu-fallback", // 菜单项后台按了、菜单还开着：按那一项的位置真点补一下（menuOutcome）
  "app-needs-real", // 这个应用记过「后台按没反应」（菜单项 menuReal、选一个 pickReal）：直接真点
  "press-fallback", // 列表行、选一个这类后台点了界面没变：真点补一下
  "invoke-error", // 默认动作报错（AXPress 失败），不是网页的应用改用真点
  "focus-fallback", // 放光标：AX 设焦点、后台点都没放进去，真点输入框
  "no-id-click", // 没编号的行：按估的、看屏读到的、所在那一格的位置点，不是网页的应用用真点
  "coord-click", // 模型写的 click @x,y，不是网页的应用
  "sighted-click", // 看屏读到的位置（控件树里没有），不是网页的应用
  "right-click", // 右键（后台右键菜单不弹）
  "canvas", // 画布模式（选过 canvas）里的点击：网页画板的工具栏只认真鼠标
  "canvas-draw", // draw 画画：按下、连续移动、松开
  "drag", // drag @x1,y1 to @x2,y2
  "window-move", // 摆窗口：系统菜单、窗口属性都不行，拖标题栏
  "live-program", // 实时程序（lib/live.js）的点击
  "unlabeled", // 没说原因的：有调用点漏了
]);

/** 之前试过的无鼠标办法。 */
export const TRIED = Object.freeze(["ax-press", "ax-focus", "bg-click", "bg-drag", "ax-position", "window-menu"]);

/** 无鼠标的办法为什么不行，或者为什么直接用真鼠标。 */
export const WHY_NOT = Object.freeze([
  "no-change", // 做了，界面没变
  "menu-still-open", // 菜单项按了，菜单还开着
  "learned-menu", // 这个应用之前菜单项后台按了没反应
  "learned-pick", // 这个应用之前「选一个」后台按了没反应
  "ax-error", // AX 动作报错
  "focus-not-set", // 光标没放进去
  "non-web", // 不是网页的应用，后台按位置点常不认
  "right-button", // 右键
  "canvas", // 画布只认真鼠标
  "real-drag", // 拖动要按住移动，后台拖一段段的、有的应用认不出
  "ax-refused", // 窗口不让写位置、菜单里没有
  "live-program", // 实时程序要即时点击
]);

/** 真实指针的动作。toggleMouse 的松开可以不带 useSystemInput（按下时记了是真鼠标）。 */
const POINTER = /^(click|mouseMove|toggleMouse|drag|scroll)$/;

/** 这一下用不用用户的真实指针。 */
export function usesPointer(method, params) {
  if (!POINTER.test(String(method ?? ""))) return false;
  if (params?.useSystemInput === true) return true;
  return method === "toggleMouse" && params?.direction === "up" && params?.useSystemInput !== false;
}

/** 从参数看是哪种动作（调用点没说时）。 */
export function kindOf(method, params) {
  if (method === "click") return params?.mouseButton === "right" ? "rightclick" : Number(params?.clickCount) > 1 ? "doubleclick" : "click";
  if (method === "scroll") return "scroll";
  return "drag";
}

const KINDS = new Set(["click", "doubleclick", "rightclick", "drag", "draw", "move", "scroll"]);
/** 认得的错误码；别的一律记 ERROR（原文里可能有文件名一类的字，不按样子抠）。 */
const CODES = /\b(USER_ACTIVE|USER_BUSY|FOREGROUND_REQUIRED|WINDOW_OBSCURED|WINDOW_CHANGED|WINDOW_NOT_FOUND|STALE_SNAPSHOT|STALE_APP|APP_UNAVAILABLE|ELEMENT_NOT_FOUND|PERMISSION_DENIED|APPROVAL_DENIED|INVALID_ARGUMENT|TIMEOUT|ABORTED|CODE_RUN_FAILED)\b/;
const BUNDLE = /^[A-Za-z0-9][A-Za-z0-9.\-_]{0,159}$/;

/** 驱动报错只取错误码（不留原文：原文里可能有控件、窗口的字）。 */
export function errorCode(error) {
  if (!error) return null;
  if (error?.name === "AbortError") return "ABORTED";
  // 程序模式下外面一层常是 CODE_RUN_FAILED，里面的原因（USER_ACTIVE…）写在原文里：先看原文。
  // 什么都可能被抛出来（没有原型的对象转不成字）：读不出来就记 ERROR。
  let text;
  try {
    const message = typeof error?.message === "string" ? error.message : typeof error === "string" ? error : "";
    text = `${message} ${typeof error?.code === "string" ? error.code : ""}`;
  } catch {
    return "ERROR";
  }
  const all = [...text.matchAll(new RegExp(CODES.source, "g"))].map((m) => m[1]);
  return all.find((c) => c !== "CODE_RUN_FAILED") ?? all[0] ?? "ERROR";
}

/** 只留枚举里的值、bundle id 的样子、数字：日志里不会混进别的字。纯函数。 */
export function cleanRow(row) {
  const pick = (v, list, fallback) => (list.includes(v) ? v : fallback);
  return {
    at: Math.round(Number(row.at) || 0),
    reason: pick(row.reason, REASONS, "unlabeled"),
    app: typeof row.app === "string" && BUNDLE.test(row.app) ? row.app : null,
    kind: KINDS.has(row.kind) ? row.kind : null,
    tried: [...new Set((Array.isArray(row.tried) ? row.tried : []).filter((t) => TRIED.includes(t)))],
    whyNot: pick(row.whyNot, WHY_NOT, null),
    ms: Math.max(0, Math.round(Number(row.ms) || 0)),
    calls: Math.max(1, Math.round(Number(row.calls) || 1)),
    ok: row.ok === true,
    error: typeof row.error === "string" && (row.error === "ERROR" || CODES.test(row.error)) && /^[A-Z_]+$/.test(row.error) ? row.error : null,
    userActive: row.userActive === true ? true : row.userActive === false ? false : null,
  };
}

/** 同一个原因下两下之间隔多久算下一次借用（够等一次调前台再重点：调前台 + 0.4–0.6 秒）。 */
export const GAP_MS = 3000;
/**
 * 调用点说的原因多久没用上就作废（多半是退回了后台按，没动鼠标）。调用点都在调前台、等用户停手之后才说，
 * 说完马上就点。用上了的，那一次借用记完就作废，不留给后面没说原因的调用；sticky 的一直留着到收回（because(null)）。
 */
export const WHY_TTL_MS = 15_000;

/**
 * 这一次 desktop 调用的鼠标日志。不是开发版、无痕会话、没给 write：回 null（调用点 `mouse?.because(...)` 什么都不做）。
 * @param opts.write - `(row) => void`，写一行（dayWriter 给的）。
 * @param opts.dev - 开发版才记。默认看 QIAO_DEV_PLUGINS。
 * @param opts.incognito - 无痕会话不记：true，或者拿不准（不是 false）都不记。
 * @param opts.appOf - `(appHandle) => bundle id | null`。
 * @returns `{ because(reason, info?), wrap({ call, batch }), flush() }`
 */
export function createMouseLog({ write, dev = Boolean(process.env.QIAO_DEV_PLUGINS), incognito = true, appOf = () => null, now = () => Date.now(), gapMs = GAP_MS, ttlMs = WHY_TTL_MS, timer = setTimeout, clear = clearTimeout } = {}) {
  if (!dev || incognito !== false || typeof write !== "function") return null;
  let why = null; // 调用点说的：{ token, reason, kind, tried, whyNot, sticky, at }
  let open = null; // 正在记的这一次借用
  let flushTimer = null;
  let tokens = 0;

  const flush = () => {
    if (flushTimer) { clear(flushTimer); flushTimer = null; }
    if (!open) return;
    // 这一次借用用的原因到此作废（sticky 的留着）：后面没说原因的调用不接着用它。
    if (why && !why.sticky && why.token === open.token) why = null;
    const row = cleanRow(open);
    open = null;
    try { write(row); } catch { /* 只是日志 */ }
  };

  /**
   * 调用点在用真鼠标之前说一声为什么。reason 用 REASONS 里的；info：{ kind, tried: [TRIED…], whyNot, sticky }。
   * reason 给 null：收回之前说的。
   */
  const because = (reason, info = {}) => {
    why = reason == null ? null : { token: (tokens += 1), reason, kind: info.kind ?? null, tried: info.tried ?? [], whyNot: info.whyNot ?? null, sticky: info.sticky === true, at: now() };
  };

  /** 这一下发出去时的原因（发之前取：驱动可能等用户停手等好几秒）。 */
  const current = () => {
    if (why && !why.sticky && now() - why.at > ttlMs) why = null;
    return why;
  };

  /** 一下真实指针做完：并进这一次借用，或者开下一次。w：发之前取的原因。 */
  const note = (w, method, params, started, ended, error) => {
    const token = w?.token ?? 0;
    if (open && (open.token !== token || started - open.last > gapMs)) flush();
    if (!open) {
      open = { token, at: started, last: ended, reason: w?.reason ?? "unlabeled", kind: w?.kind ?? kindOf(method, params), tried: w?.tried ?? [], whyNot: w?.whyNot ?? null, app: null, ms: 0, calls: 0 };
      try { open.app = appOf(params?.appHandle) ?? null; } catch { open.app = null; }
    }
    open.calls += 1;
    open.last = ended;
    open.ms = ended - open.at;
    const code = error ? errorCode(error) : null;
    open.ok = !error;
    open.error = code;
    open.userActive = !error ? false : code === "USER_ACTIVE" || code === "USER_BUSY" ? true : null;
    if (flushTimer) clear(flushTimer);
    flushTimer = timer(flush, gapMs);
    flushTimer?.unref?.();
  };

  /** 记日志出什么错都不影响这一下：回驱动的结果，抛驱动原来的错。 */
  const timed = async (method, params, run) => {
    let w = null;
    let started = 0;
    try { w = current(); started = now(); } catch { /* 只是日志 */ }
    let value;
    try {
      value = await run();
    } catch (error) {
      try { note(w, method, params, started, now(), error ?? true); } catch { /* 只是日志 */ }
      throw error;
    }
    try { note(w, method, params, started, now(), null); } catch { /* 只是日志 */ }
    return value;
  };

  /** 包住驱动的 call / batch：用到真实指针的那几下记下来，别的原样过。 */
  const wrap = (io) => ({
    ...io,
    call: (method, params, ...rest) => (usesPointer(method, params) ? timed(method, params, () => io.call(method, params, ...rest)) : io.call(method, params, ...rest)),
    batch: typeof io.batch === "function"
      ? (requests, ...rest) => {
        const first = Array.isArray(requests) ? requests.find((r) => usesPointer(r?.method, r?.params)) : null;
        return first ? timed(first.method, first.params, () => io.batch(requests, ...rest)) : io.batch(requests, ...rest);
      }
      : io.batch,
  });

  return { because, wrap, flush };
}

/** 没开日志时原样回驱动（index.js 用）。 */
export function mouseCalls(log, io) {
  return log ? log.wrap(io) : io;
}

/** 一天最多写这么多（超了这一天不再写）。 */
export const DAY_MAX_BYTES = 5 * 1024 * 1024;
/** 只留这么多天。 */
export const KEEP_DAYS = 30;

const pad = (n) => String(n).padStart(2, "0");
/** 本地日期 YYYY-MM-DD。 */
export function dayOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 按天写 jsonl：<dir>/mouse-YYYY-MM-DD.jsonl，只给自己读（0600）。写不了就算了（不影响做事）。
 * 每天第一次写时删掉旧的：连今天在内只留 KEEP_DAYS 天。
 * @returns `(row) => void`；测试用 `.idle()` 等写完。
 */
export function dayWriter(dir, { maxBytes = DAY_MAX_BYTES, keepDays = KEEP_DAYS, now = () => Date.now() } = {}) {
  let chain = Promise.resolve();
  let made = null;
  let tidied = null;
  const write = (row) => {
    chain = chain.then(async () => {
      made ??= fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      await made;
      const day = dayOf(row?.at || now());
      if (tidied !== day) {
        tidied = day;
        const first = new Date(now());
        first.setDate(first.getDate() - (keepDays - 1));
        const oldest = dayOf(first.getTime());
        for (const f of await fsp.readdir(dir).catch(() => [])) {
          const m = /^mouse-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(f);
          if (m && m[1] < oldest) await fsp.rm(join(dir, f), { force: true });
        }
      }
      const file = join(dir, `mouse-${day}.jsonl`);
      const st = await fsp.stat(file).catch(() => null);
      if (st && st.size >= maxBytes) return;
      await fsp.appendFile(file, `${JSON.stringify(row)}\n`, { mode: 0o600 });
    }).catch(() => {});
  };
  write.idle = () => chain;
  return write;
}
