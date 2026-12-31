import { createHash, randomUUID } from "node:crypto";
import { createEventCenter } from "./event-center.js";

const ownerOf = sid => createHash("sha256").update(sid).digest("hex");
const healthNames = { degraded: "polling", recovering: "catching-up" };
const review = { monitorOnly: true };
const ended = row => row.closed || Date.now() >= row.expires;
const stale = () => { throw new Error("监听状态已变化，请刷新"); };

// One subscription represents a window area, never a verified account or recipient.
// No execution capability is installed. It only watches: what changed is recorded and the Agent is told.
/**
 * Bot 顶栏「正在做什么」：这几个会话（一个 Bot 的当前会话和以前的几段）在盯的（没结束的监听）、
 * 后台在做的、这一轮正在操作的应用。doing 由 index.js 给（后台任务、正在操作的应用只有它知道）。
 * 无痕会话的不给；最多 50 个会话。纯数据，不碰会话内容。
 */
export const ACTIVITY_SESSIONS_MAX = 50;
export function createWatchCenter({ file, doing = () => ({}) } = {}) {
  const rows = new Map(), stores = new Map(), hiddenRows = new Set();
  let disposed = false;
  async function process({ scope }) {
    const row = rows.get(scope.source);
    return row?.privateSession ? { action: "review", text: "" } : review;
  }
  function store(persistent, privateSession = false) {
    const key = privateSession ? "private" : persistent ? "disk" : "memory";
    if (!stores.has(key)) stores.set(key, createEventCenter({
      file: persistent ? file : undefined, process, watchHistory: !privateSession,
    }).then(async center => {
      // No implicit renewal after a process restart. Keep an interruption that the owner can acknowledge.
      const closedRows = new Set(center.watchRecords().filter(record =>
        ["stopped", "expired", "interrupted"].includes(record.kind)).map(record => record.rowId));
      for (const source of center.snapshot().sources) {
        const scope = { workspace: source.workspace, source: source.source, account: source.account, object: "area" };
        const status = source.status === "stopped" ? "stopped" : "interrupted";
        rows.set(source.source, { scope, center, id: source.source, closed: true, label: "", area: "",
          status, gapSince: status === "stopped" && !source.needsResync ? undefined : source.checkedAt ?? source.at ?? Date.now(),
          expires: 0 });
        if (status === "interrupted" && !source.watchFinal && !closedRows.has(source.source))
          await center.markSource(scope, { status, record: "interrupted", at: Math.max(source.run?.lastAt ?? 0, source.checkedAt ?? 0, source.at ?? 0) || undefined });
      }
      return center;
    }));
    return stores.get(key);
  }
  async function open({ sessionId, persistent, signal, stop, area, expires, notice, gapMs = 30000, mode = "continuous", goal, isPrivate = () => false }) {
    const privateSession = isPrivate() !== false;
    if (!sessionId || disposed) stale();
    const center = await store(Boolean(file && persistent && !privateSession), privateSession);
    if (disposed || signal.aborted || center.storageFailed()) stale();
    const id = randomUUID();
    const scope = { workspace: ownerOf(sessionId), source: id, account: "unverified", object: "area" };
    const row = { id, scope, center, area, expires, stop, privateSession, mode,
      goal: !privateSession && typeof goal === "string" ? goal.slice(0, 160) : "",
      status: "recovering", closed: false };
    row.stop = () => {
      if (row.closed) return;
      finish();
      stop();
    };
    row.check = () => {
      if (row.closed) return false;
      if (!row.privateSession) {
        try { row.privateSession = isPrivate() !== false; } catch { row.privateSession = true; }
        if (row.privateSession) {
          row.goal = "";
          hiddenRows.add(id);
          row.stop();
          return false;
        }
      }
      return !ended(row);
    };
    let pending = 0, lastNotice = 0, wakes = 0, turns = 0, transition = "";
    function log(kind, n) {
      if (row.privateSession || !row.check?.()) return;
      void center.logRun(scope, kind, n).catch(() => { finish(true); stop(); });
    }
    function flush() {
      try { sendSummary(); } catch { /* Notifications never gate capture. */ }
    }
    function sendSummary() {
      if (!notice?.send || (!pending && !transition) || ended(row)) return;
      const current = notice.userTurns?.() ?? 0;
      if (current !== turns) { turns = current; wakes = 0; }
      if (wakes >= 2 || Date.now() - lastNotice < gapMs || notice.idle?.() === false) return;
      const summary = [transition, pending ? `有 ${pending} 次区域变化` : ""].filter(Boolean).join("，");
      // 「monitor」：宿主据此限制被叫醒的这一轮不能操作电脑（index.js），不只靠这句话。
      if (notice.send(`持续监听（${id.slice(0, 8)}）${summary}。仅供提醒，这一轮不能操作电脑，也不用重开监听。`, summary, "monitor")) {
        log("notified", pending);
        lastNotice = Date.now(); wakes++; pending = 0; transition = "";
      }
    }
    function finish(interrupted = false) {
      if (row.closed) return;
      row.closed = true;
      row.endedAt = Date.now();
      clearTimeout(row.timer);
      row.status = (interrupted || row.status === "interrupted") && row.endedAt < row.expires ? "interrupted" : "stopped";
      row.stop = row.check = undefined;
      if (rows.has(id)) {
        const record = row.endedAt >= row.expires ? "expired" : row.status === "interrupted" ? "interrupted" : "stopped";
        row.closing = center.trusted.pauseSource(scope).then(() => {
          if (hiddenRows.has(id)) return center.trusted.forget({ ...scope, object: undefined }, { redactHistory: true });
          if (!row.privateSession) return center.markSource(scope, { status: row.status, record, at: row.endedAt });
        }).catch(() => {});
      }
    }
    signal.addEventListener("abort", () => finish(), { once: true });
    return {
      log,
      /** 真正开始盯（助理的要等用户点了「开始」）。until：从这一刻起算的截止时间，时长不算等用户点卡的那段。 */
      begin(label, rect, appName, until) {
        if (Number.isFinite(until) && !row.closed) row.expires = until;
        if (ended(row) || disposed) stale();
        row.appName = appName;
        row.label = label;
        row.startedAt = Date.now();
        if (row.area && rect) { row.area = rect.join(", "); row.rect = [...rect]; }
        rows.set(id, row);
        if (!row.check?.()) stale();
        if (!row.privateSession) void center.markSource(scope, { status: mode === "continuous" ? "catching-up" : "listening", record: "started", at: row.startedAt, mode })
          .catch(() => { finish(true); stop(); });
        if (mode === "continuous") {
          row.timer = setTimeout(row.stop, Math.max(0, row.expires - Date.now()));
          row.timer.unref?.();
        } else row.status = "listening";
      },
      health(status, { lastSeenAt, at, reason, windowId }) {
        if (windowId != null) row.windowId = windowId;
        if (!row.check?.()) return;
        if (status === "recovering" && reason !== "starting") {
          row.gapSince ??= lastSeenAt ?? at;
          transition = "监听暂时中断";
        } else if (row.gapSince && row.status === "recovering" && ["listening", "degraded"].includes(status)) {
          transition = "监听已恢复，中断期间的变化需人工核对";
        }
        if (lastSeenAt) row.lastSeenAt = lastSeenAt;
        if (row.status !== status || !row.saved) {
          row.saved = true;
          row.status = status;
          void center.markSource(scope, { status: healthNames[status] ?? status, at, needsResync: Boolean(row.gapSince) })
            .catch(() => { finish(true); stop(); });
        }
        flush();
      },
      async capture(event) {
        if (!row.check?.() || disposed) return false;
        const { kind, sequence, at } = event;
        if (kind === "gap") row.gapSince ??= event.gapSince ?? at;
        const item = { id: String(sequence), kind };
        try {
          await center.ingest({ ...scope, id: item.id, kind, sequence, at });
          if (kind === "change") pending++;
          flush();
          return true;
        } catch {
          // 只有存储坏了才会走到这里（容量满了会滚动淘汰旧事件，不会中断）。
          row.gapSince ??= at;
          finish(true);
          return false;
        }
      },
      finish,
    };
  }
  function view(workspace) {
    return [...rows.values()].filter(row => row.scope.workspace === workspace).map(row => {
      row.check?.();
      const { id, label, area, expires, lastSeenAt, status, gapSince } = row;
      const { count, run } = row.center.summary(row.scope);
      const stats = !row.privateSession ? {
        startedAt: row.startedAt ?? run?.startedAt, endedAt: row.endedAt ?? run?.endedAt,
        mode: row.mode ?? run?.mode, goal: row.goal, changes: run?.changes ?? count,
        handled: run?.handled ?? 0, notices: run?.notices ?? 0, entryCount: run?.entryCount ?? 0,
      } : {};
      return { id, label, area, ...stats, appName: row.appName, expires: row.closed ? 0 : expires, lastSeenAt, status, gapSince, count };
    });
  }
  function activity(sessionIds) {
    if (!Array.isArray(sessionIds) || sessionIds.length > ACTIVITY_SESSIONS_MAX ||
        sessionIds.some(sid => typeof sid !== "string" || !sid || sid.length > 256)) stale();
    const owners = new Set(sessionIds.map(ownerOf));
    const watching = [...rows.values()].filter(row => {
      if (!owners.has(row.scope.workspace) || row.privateSession) return false;
      row.check?.();
      return !ended(row);
    })
      .map(row => ({ id: row.id, app: row.appName ?? "", label: row.label ?? "", goal: row.goal ?? "" }));
    let more = {};
    try { more = doing(sessionIds) ?? {}; } catch { more = {}; }
    return {
      watching,
      background: Array.isArray(more.background) ? more.background : [],
      operating: Array.isArray(more.operating) ? more.operating : [],
    };
  }
  /** 这些会话里哪些有事在做（在盯、后台在做、正在操作应用）：侧栏会话行前面的标记用，只回会话 id。 */
  function activeSessions(sessionIds) {
    if (!Array.isArray(sessionIds) || sessionIds.length > ACTIVITY_SESSIONS_MAX ||
        sessionIds.some(sid => typeof sid !== "string" || !sid || sid.length > 256)) stale();
    const watched = new Set();
    for (const row of rows.values()) {
      if (row.privateSession) continue;
      row.check?.();
      if (!ended(row)) watched.add(row.scope.workspace);
    }
    return sessionIds.filter(sid => {
      if (watched.has(ownerOf(sid))) return true;
      let more = {};
      try { more = doing([sid]) ?? {}; } catch { more = {}; }
      return (Array.isArray(more.background) && more.background.length > 0) || (Array.isArray(more.operating) && more.operating.length > 0);
    });
  }
  async function control(body) {
    if (disposed) stale();
    // 只能看、停、删。只有本机主人的路由能走到这里，
    // 桌面工具既拿不到这个入口，也拿不到任何会话的选择器。
    if (body?.op === "activity") return activity(body.sessionIds);
    if (body?.op === "activeSessions") return { active: activeSessions(body.sessionIds) };
    if (typeof body?.sessionId !== "string" || !body.sessionId || body.sessionId.length > 256) stale();
    const workspace = ownerOf(body.sessionId);
    if (body.op === "view") {
      if (file) await store(true);
    } else await operate(body, workspace);
    return view(workspace);
  }
  async function operate(body, workspace) {
    const { op, id } = body;
    const row = rows.get(id);
    if (op === "stopAll" || op === "stop") {
      if (!row || row.scope.workspace !== workspace) stale();
      for (const current of rows.values()) if (current.scope.workspace === workspace && (current === row || op === "stopAll")) current.stop?.();
      return;
    }
    if (!row || row.scope.workspace !== workspace) stale();
    const { center, scope } = row;
    const { trusted } = center;
    if (op === "dismiss" && row.closed) {
      await row.closing;
      for (const item of center.watchRecords()) {
        if (item.rowId === id && item.pending) await trusted.resolveWatchAlert(scope, item.id);
      }
      if (!await trusted.forget({ ...scope, object: undefined })) stale();
      rows.delete(id);
    } else stale();
  }
  async function close() {
    disposed = true;
    for (const row of rows.values()) row.stop?.();
    await Promise.allSettled([...rows.values()].map(row => row.closing));
    await Promise.allSettled([...stores.values()].map(async it => (await it).close()));
    rows.clear();
  }
  return { open, control, close };
}

export function watchRoute(hub) {
  return {
    path: "/api/qiao-watch", methods: ["POST"], requestBody: "buffered",
    async fetch(request) {
      const headers = { "cache-control": "no-store" };
      try {
        // 不再看 Host：dsh 会把主人的请求地址一律改写成 dsh.internal，看了也拦不住什么。
        // 这里靠的是 dsh 自己的 Host、Origin 和鉴权检查（精确路由只给已登录的工作区主人），
        // 注册时另外要求只绑本机回环地址（index.js），再加上下面的自定义请求头和同源检查。
        if (request.method !== "POST" || request.headers.get("x-qiao-watch") !== "1" ||
            !/^application\/json\b/i.test(request.headers.get("content-type") ?? "") ||
            ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) stale();
        const input = await request.text();
        if (input.length > 8192) stale();
        return Response.json({ ok: true, value: await hub.control(JSON.parse(input)) }, { headers });
      } catch {
        return Response.json({ ok: false }, { headers });
      }
    },
  };
}
