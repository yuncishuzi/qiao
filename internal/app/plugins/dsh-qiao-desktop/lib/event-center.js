import * as defaultFs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";

const EVENT_KINDS = new Set(["event", "change", "gap"]);
const HEALTH = new Set(["listening", "polling", "catching-up", "interrupted", "stopped"]);
// 容量只按单次运行（一个来源）计：满了滚动淘汰这个来源最旧的事件，不让监听中断。
// 一次运行一直盯着时，变化可能很多；512 条足够补查和核对最近一段，又能让整份存储保持在几百 KB 以内。
const MAX_RUN_EVENTS = 512;
// 一个待处理对象只带最近这么多条事件交给处理：更早的已经被后来的画面覆盖，留着只会让每次写盘变大。
const MAX_TASK_EVENTS = 64;
/** 用户或执行结果了结了的对象。草稿过期、失败、停着都不算。 */
const SETTLED = new Set(["complete", "approved", "rejected", "cancelled", "dismissed"]);
// 每次运行的逐次记录只留最近这么多条（统计数字照样累计）：界面每页 30 条，1000 条够翻 30 多页。
const MAX_RUN_ENTRIES = 1000;
// 写盘合并：一次变化常常连着改好几处（登记事件、记录运行、开始处理），等这么久再一起写，一次 fsync 顶几次。
const WRITE_DELAY_MS = 50;
const MAX_TEXT = 4096;
const TOKEN_MS = 5 * 60_000;
const CONTENT_MS = 15 * 60_000;
const MAX_WATCH_RECORDS = 300;
const WATCH_RECORD_KINDS = new Set(["started", "stopped", "expired", "interrupted", "gap", "approved", "rejected", "failed", "draft-expired"]);
const WATCH_ALERT_KINDS = new Set(["interrupted", "gap"]);
const WATCH_TERMINAL_KINDS = new Set(["stopped", "expired", "interrupted"]);
const has = (object, key) => Object.hasOwn(object, key);
const clone = globalThis.structuredClone;

function label(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 240 || /[\x00-\x1f\x7f]/u.test(value))
    throw new TypeError("事件范围或标识无效");
  return value;
}

function scopeOf(input, objectRequired = false) {
  const scope = {
    workspace: label(input?.workspace),
    source: label(input?.source),
    account: label(input?.account),
  };
  if (objectRequired || input?.object != null) scope.object = label(input?.object);
  return scope;
}

const sourceKey = s => JSON.stringify([s.workspace, s.source, s.account]);
const objectKey = s => JSON.stringify([sourceKey(s), s.object]);
const eventKey = e => JSON.stringify([objectKey(e), e.id]);
const within = (s, outer) => sourceKey(s) === sourceKey(outer) && (outer.object == null || s.object === outer.object);
const validTime = t => Number.isSafeInteger(t) && t >= 0;
const nextTime = (input, now) => validTime(input) ? input : now();

function normalizeEvent(input, now) {
  const event = { ...scopeOf(input, true), id: label(input.id), at: nextTime(input.at, now), kind: input.kind ?? "event" };
  if (!EVENT_KINDS.has(event.kind)) throw new TypeError("事件类型无效");
  if (input.sequence != null) {
    if (!validTime(input.sequence)) throw new TypeError("事件序号无效");
    event.sequence = input.sequence;
  }
  if (input.ref != null) {
    if (typeof input.ref !== "string" || !/^[a-z\d][a-z\d:_.-]{0,199}$/i.test(input.ref))
      throw new TypeError("事件内容引用必须是内部标识");
    event.ref = input.ref;
  }
  return event;
}

function proposal(value) {
  if (!value || !["draft", "review"].includes(value.action)
      || Object.keys(value).some(k => k !== "action" && k !== "text")
      || typeof value.text !== "string" || value.text.length > MAX_TEXT) return null;
  return { action: value.action, text: value.text };
}

function empty() {
  return { version: 1, stopped: false, paused: {}, sources: {}, events: {}, tasks: {}, operations: {}, watchRecords: [] };
}

async function readStore(file, fs) {
  if (!file) return empty();
  try {
    const state = JSON.parse(await fs.readFile(file, "utf8"));
    if (state?.version !== 1 || ["paused", "sources", "events", "tasks", "operations"].some(k =>
      !state[k] || typeof state[k] !== "object" || Array.isArray(state[k]))) throw new Error("事件存储格式无效");
    if (state.watchRecords === undefined) state.watchRecords = [];
    if (!Array.isArray(state.watchRecords)) throw new Error("实时任务存储格式无效");
    return state;
  } catch (e) {
    if (e?.code === "ENOENT") return empty();
    throw e;
  }
}

async function writeStore(file, fs, text) {
  if (!file) return;
  await fs.mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    if (typeof fs.open === "function") {
      const f = await fs.open(temp, "wx", 0o600);
      try {
        await f.writeFile(text);
        await f.sync();
      } finally { await f.close(); }
    } else await fs.writeFile(temp, text, { mode: 0o600, flag: "wx" });
    await fs.rename(temp, file);
  } catch (error) {
    await fs.unlink(temp).catch(() => {});
    throw error;
  }
}

// 仅宿主拥有此实例。调用者把只读视图与可信交互入口分别接入不同的界面。
export async function createEventCenter({
  file, fs = defaultFs, process, execute, onChange, now = Date.now,
  concurrency = 3, taskTimeoutMs = 30_000, watchHistory = false, writeDelayMs = WRITE_DELAY_MS,
} = {}) {
  const limit = Math.max(1, Math.min(5, Number.isFinite(concurrency) ? Math.floor(concurrency) : 3));
  const taskMs = Math.max(1, Math.min(300_000, Number.isFinite(taskTimeoutMs) ? Math.floor(taskTimeoutMs) : 30_000));
  let state = await readStore(file, fs);
  const content = new Map(), drafts = new Map(), tokens = new Map();
  const workers = new Map(), inFlight = new Map(), pending = new Map();
  let queue = Promise.resolve(), stopRequested = state.stopped === true, storageError = false, closed = false, busy = false;
  const served = new Map();
  let turn = 0, drainScheduled = false;
  // 每个来源的事件键，按到达先后：滚动淘汰、按行统计都只看这一个来源，不扫全部事件。
  let bySource = new Map();
  function reindex() {
    bySource = new Map();
    for (const [key, event] of Object.entries(state.events)) {
      const source = sourceKey(event);
      if (!bySource.has(source)) bySource.set(source, []);
      bySource.get(source).push(key);
    }
  }
  reindex();
  const recovered = Object.values(state.tasks).filter(task =>
    !["complete", "approved", "rejected", "cancelled", "dismissed", "draft-expired", "needsResync", "needsReview"].includes(task.status));
  const uncertain = Object.values(state.operations).filter(o => o.status === "executing" || o.status === "ready");
  if (recovered.length || uncertain.length) {
    for (const operation of uncertain) operation.status = operation.status === "executing" ? "unknown" : "cancelled";
    for (const task of recovered) {
      if (task.status === "executing") {
        task.status = "needsReview";
        if (state.operations[task.operationId]) state.operations[task.operationId].status = "unknown";
      } else task.status = "needsResync";
      delete task.leaseUntil;
      for (const id of task.eventIds) if (state.events[id]) state.events[id].needsResync = true;
      if (state.sources[sourceKey(task.scope)]) state.sources[sourceKey(task.scope)].needsResync = true;
    }
  }
  // 结束了的运行只留统计：旧版本留下的明细这里一并清掉。
  const finals = Object.keys(state.sources).filter(key => state.sources[key].watchFinal && bySource.has(key));
  for (const key of finals) dropRunEvents(state, key);
  if (recovered.length || uncertain.length || finals.length) {
    reindex();
    await writeStore(file, fs, JSON.stringify(state));
  }
  // 最近一次写成功的内容：写盘失败时退回这里，内存里不留没落盘的进度。
  let durable = file ? JSON.stringify(state) : null;

  // 删掉一个来源的事件明细，只留来源和运行统计。执行中、结果未知的操作引用的事件要留着核对。
  function dropRunEvents(next, key) {
    const keep = new Set(Object.values(next.operations).filter(o => ["ready", "executing", "unknown"].includes(o.status))
      .flatMap(o => o.eventIds ?? []));
    for (const id of owedEvents(next, key)) keep.add(id);
    for (const [id, event] of Object.entries(next.events)) {
      if (sourceKey(event) !== key || keep.has(id)) continue;
      delete next.events[id];
      content.delete(id);
    }
    for (const task of Object.values(next.tasks)) {
      if (sourceKey(task.scope) === key) task.eventIds = task.eventIds.filter(id => next.events[id]);
    }
    const left = (bySource.get(key) ?? []).filter(id => next.events[id]);
    if (left.length) bySource.set(key, left);
    else bySource.delete(key);
  }
  // 还没处理完的对象里、说得出是哪一条的事件（kind 是 event）：再旧也不淘汰（12-22 读过就要有结果）。
  // 只说「画面变过」的（change）没有内容，可以滚掉，条数和最早的时间记在对象上（folded、since）。
  function owedEvents(next, key) {
    return new Set(Object.values(next.tasks).filter(task => sourceKey(task.scope) === key && !SETTLED.has(task.status))
      .flatMap(task => task.eventIds.filter(id => next.events[id]?.kind === "event")));
  }
  // 单个运行满了：淘汰这个来源最旧的事件（滚动），同时从待处理对象里拿掉。
  function trimRun(next, key) {
    const ids = bySource.get(key);
    if (!ids || ids.length <= MAX_RUN_EVENTS) return [];
    const keep = new Set(Object.values(next.operations).filter(o => ["ready", "executing", "unknown"].includes(o.status))
      .flatMap(o => o.eventIds ?? []));
    for (const id of owedEvents(next, key)) keep.add(id);
    const dropped = [];
    for (const id of ids) {
      if (ids.length - dropped.length <= MAX_RUN_EVENTS) break;
      if (keep.has(id)) continue;
      dropped.push(id);
    }
    const gone = new Set(dropped);
    for (const id of dropped) delete next.events[id];
    bySource.set(key, ids.filter(id => !gone.has(id)));
    for (const task of Object.values(next.tasks)) {
      if (sourceKey(task.scope) !== key || !task.eventIds.some(id => gone.has(id))) continue;
      const left = task.eventIds.filter(id => !gone.has(id));
      task.folded = (task.folded ?? 0) + task.eventIds.length - left.length;
      task.eventIds = left;
    }
    return dropped;
  }

  // Per-source details live until the owner removes the task. The global feed
  // can rotate without dropping individual runs or changing their counts.
  function appendRun(next, scope, kind, at = now(), n = 0) {
    if (!watchHistory) return;
    const source = next.sources[sourceKey(scope)];
    if (!source) return;
    const run = source.run ??= { changes: 0, handled: 0, notices: 0, entries: [] };
    const time = nextTime(at, now);
    if (kind === "started") run.startedAt = time;
    if (WATCH_TERMINAL_KINDS.has(kind)) run.endedAt = time;
    if (kind === "change") run.changes++;
    if (kind === "notified") run.notices++;
    if (["draft", "manual", "matched", "reported"].includes(kind)) run.handled++;
    run.entries.push([kind, time, n]);
    // 只留最近的明细；entryBase 记着前面滚掉了多少条，翻页的序号不变。
    if (run.entries.length > MAX_RUN_ENTRIES) {
      const extra = run.entries.length - MAX_RUN_ENTRIES;
      run.entries.splice(0, extra);
      run.entryBase = (run.entryBase ?? 0) + extra;
    }
  }
  function logRun(input, kind, n) {
    const scope = scopeOf(input);
    if (!watchHistory || !["change", "notified", "matched", "reported", "takeover", "resumed", "capped"].includes(kind)) return Promise.resolve();
    return transact(next => {
      const source = next.sources[sourceKey(scope)];
      if (!source || source.watchFinal) return null;
      appendRun(next, scope, kind, now(), Number.isSafeInteger(n) && n > 0 ? n : 0);
      return { result: true };
    });
  }
  function recordWatch(next, scope, kind, at = now()) {
    if (!watchHistory || !WATCH_RECORD_KINDS.has(kind)) return;
    appendRun(next, scope, kind, at);
    next.watchRecords.push({ id: randomUUID(), scope: scopeOf(scope), kind, at: nextTime(at, now) });
    if (next.watchRecords.length > MAX_WATCH_RECORDS)
      next.watchRecords.splice(0, next.watchRecords.length - MAX_WATCH_RECORDS);
  }

  function watchRecords() {
    return state.watchRecords.filter(row => WATCH_RECORD_KINDS.has(row.kind)).map(row => ({
      id: row.id, rowId: row.scope.source, kind: row.kind, at: row.at,
      ...(WATCH_ALERT_KINDS.has(row.kind) && !row.resolved ? { pending: true } : {}),
    }));
  }

  function alertKind(scope) {
    const task = state.tasks[objectKey(scope)];
    if (!task || blocked(scope) || fenced(scope)) return null;
    const at = task.updatedAt ?? now();
    if (task.status === "draft") {
      if (task.draftUntil <= now()) return { task, at: task.draftUntil, kind: "draft-expired" };
      const draft = currentDraft(task.id);
      return draft ? { task, at, kind: "draft" } : null;
    }
    if (task.status === "draft-expired" || task.status === "failed") return { task, at, kind: task.status };
    if (task.status === "review") return { task, at, kind: "manual" };
    return null;
  }

  function watchAlert(input) {
    const scope = scopeOf(input, true);
    const alert = alertKind(scope);
    if (!alert) return null;
    const { kind, at, task } = alert;
    const id = [task.id, task.revision, kind].join("/");
    return { id, rowId: scope.source, kind, at, taskId: task.id, revision: task.revision };
  }

  function resolveWatchAlert(input, id) {
    const scope = scopeOf(input, true);
    return transact(next => {
      const record = next.watchRecords.find(row => row.id === id && within(row.scope, scope));
      if (record && WATCH_ALERT_KINDS.has(record.kind) && !record.resolved) {
        record.resolved = true;
        return { result: true };
      }
      const alert = watchAlert(scope);
      if (!alert || alert.id !== id || alert.kind === "draft") return null;
      const task = next.tasks[objectKey(scope)];
      const wasDraft = task.status === "draft";
      task.status = "dismissed";
      delete task.draftUntil;
      if (alert.kind === "draft-expired" && wasDraft)
        recordWatch(next, scope, "draft-expired", alert.at);
      return { result: true, commit() { retire(task); } };
    });
  }

  function expireWatchDrafts() {
    if (!watchHistory || storageError || closed || !Object.values(state.tasks).some(task =>
      task.status === "draft" && task.draftUntil <= now())) return Promise.resolve();
    return transact(next => {
      let changed = false;
      for (const task of Object.values(next.tasks)) {
        if (task.status !== "draft" || !(task.draftUntil <= now())) continue;
        task.status = "draft-expired";
        task.updatedAt = task.draftUntil;
        recordWatch(next, task.scope, "draft-expired", task.updatedAt);
        delete task.draftUntil;
        changed = true;
      }
      return changed ? { result: true } : null;
    });
  }

  function sourceSummary(source) {
    if (!source.run) return source;
    const { entries, entryBase = 0, ...stats } = source.run;
    return { ...source, run: { ...stats, entryCount: entryBase + entries.length, lastAt: entries.at(-1)?.[1] } };
  }

  // 一行的概况（会话里的监听条每次刷新都要）：只看这一个来源，不复制整份状态。
  function summary(input) {
    const scope = scopeOf(input, true), key = sourceKey(scope);
    const source = state.sources[key], task = state.tasks[objectKey(scope)];
    let current;
    if (task) {
      const draft = currentDraft(task.id);
      current = { id: task.id, status: task.status, revision: task.revision, count: task.eventIds.length,
        oldest: state.events[task.eventIds[0]]?.at,
        ...(draft?.revision === task.revision && !blocked(task.scope) && !fenced(task.scope) ? { action: draft.action, text: draft.text } : {}) };
    }
    return { count: bySource.get(key)?.length ?? 0, run: source ? sourceSummary(source).run : undefined, task: current, storageError };
  }

  function snapshot(filter) {
    const matches = filter == null ? () => true : e => within(e, scopeOf(filter));
    const events = filter == null ? Object.values(state.events)
      : (bySource.get(sourceKey(scopeOf(filter))) ?? []).map(id => state.events[id]).filter(e => e && matches(e));
    const tasks = Object.values(state.tasks).filter(t => matches(t.scope)).map(task => {
      const draft = currentDraft(task.id);
      return draft?.revision === task.revision && !blocked(task.scope) && !fenced(task.scope)
        ? { ...task, action: draft.action, text: draft.text } : task;
    });
    return clone({
      stopped: stopRequested, storageError, paused: Object.values(state.paused).filter(matches),
      sources: Object.values(state.sources).filter(source => filter == null || sourceKey(source) === sourceKey(filter)).map(sourceSummary),
      events, tasks,
      operations: Object.values(state.operations).filter(o => matches(o.scope)),
    });
  }

  function notify() {
    // Consumers can ask for their scoped snapshot. Notifications never include draft text.
    try { onChange?.(); } catch { /* 状态已写入 */ }
  }

  // 改动直接落在内存里，写盘合并：一批改动只写一次（带 fsync），写的时候来的改动排进下一批。
  // 调用方拿到结果时这一批已经写好；写失败就退回上次写成功的内容，并冻结存储。
  let batch = null, flushing = Promise.resolve();
  function persist() {
    if (!file) return Promise.resolve();
    if (batch) return batch.promise;
    const current = batch = {};
    current.promise = new Promise((resolve, reject) => { current.resolve = resolve; current.reject = reject; });
    current.timer = setTimeout(() => writeBatch(current), Math.max(0, writeDelayMs));
    return current.promise;
  }
  function writeBatch(current) {
    clearTimeout(current.timer);
    if (batch === current) batch = null;
    flushing = flushing.then(async () => {
      if (storageError) return current.reject(new Error("事件存储不可用"));
      const text = JSON.stringify(state);
      try {
        await writeStore(file, fs, text);
        durable = text;
        current.resolve();
      } catch (error) {
        storageError = true;
        state = JSON.parse(durable);
        reindex();
        for (const worker of workers.values()) worker.abort();
        for (const operation of inFlight.values()) operation.abort();
        notify();
        current.reject(error);
      }
    });
    return flushing;
  }
  function transact(update) {
    const step = queue.then(() => {
      if (storageError) throw new Error("事件存储不可用");
      const change = update(state);
      if (!change) return null;
      change.commit?.();
      notify();
      return change;
    });
    queue = step.catch(() => {});
    return step.then(change => change ? persist().then(() => change.result) : null);
  }

  const paused = (scope, view = state) => has(view.paused, sourceKey(scope)) || has(view.paused, objectKey(scope));
  const blocked = (scope, view = state) => closed || stopRequested || storageError || paused(scope, view);
  const fenced = scope => (pending.get(objectKey(scope)) ?? 0) > 0 || (pending.get(sourceKey(scope)) ?? 0) > 0;
  function fence(key) {
    pending.set(key, (pending.get(key) ?? 0) + 1);
    return () => {
      const remain = (pending.get(key) ?? 1) - 1;
      if (remain) pending.set(key, remain);
      else pending.delete(key);
    };
  }
  function clearToken(taskId) {
    tokens.delete(taskId);
  }
  function retire(task) {
    workers.get(objectKey(task.scope))?.abort();
    if (task.operationId) inFlight.get(task.operationId)?.abort();
    drafts.delete(task.id);
    clearToken(task.id);
  }
  const currentContent = id => {
    const stored = content.get(id);
    return (stored?.expires ?? 0) > now() ? stored.value : undefined;
  };
  function currentDraft(id) {
    const draft = drafts.get(id);
    if (draft?.expires > now()) return draft;
    drafts.delete(id);
    clearToken(id);
    return undefined;
  }
  function discardExpired() {
    for (const [id, entry] of content) if (entry.expires <= now()) content.delete(id);
    for (const id of drafts.keys()) currentDraft(id);
    for (const [id, token] of tokens) if (token.expires <= now()) tokens.delete(id);
  }

  function clearScope(scope) {
    for (const task of Object.values(state.tasks)) if (within(task.scope, scope)) retire(task);
    for (const [id, event] of Object.entries(state.events)) if (within(event, scope)) content.delete(id);
  }
  const sweep = setInterval(() => {
    discardExpired();
    void expireWatchDrafts().catch(() => {});
  }, 30_000);
  sweep.unref?.();

  function saveContent(key, input) {
    if (input !== undefined) content.set(key, { value: input, expires: now() + CONTENT_MS });
    discardExpired();
  }

  async function ingest(input) {
    const event = normalizeEvent(input, now);
    const scope = scopeOf(event, true), object = objectKey(scope), id = eventKey(event);
    const body = input.content === undefined ? undefined : clone(input.content);
    const unFence = fence(object);
    try {
      return await transact(next => {
        if (closed || stopRequested) throw new Error("持续监听已停止");
        const previous = next.tasks[object], old = next.events[id];
        if (old) {
          if (!old.needsResync || body === undefined || paused(scope, next) || !previous || !previous.eventIds.includes(id))
            return null;
          delete old.needsResync;
          if (previous.status === "needsResync" && previous.eventIds.every(key => key === id || currentContent(key) !== undefined))
            previous.status = paused(scope, next) ? "paused" : "queued";
          return { result: { inserted: false, restored: true, revision: old.revision }, commit: () => saveContent(id, body) };
        }
        const revision = (previous?.revision ?? 0) + 1;
        next.events[id] = { ...event, revision, ...(paused(scope, next) ? { needsResync: true } : {}) };
        const key = sourceKey(scope);
        if (!bySource.has(key)) bySource.set(key, []);
        bySource.get(key).push(id);
        const source = next.sources[key] ?? scopeOf(event);
        delete source.object;
        const advances = event.kind === "event" && (event.sequence == null
          ? source.sequence == null && (source.at ?? 0) <= event.at
          : source.sequence == null || source.sequence <= event.sequence);
        next.sources[key] = advances ? {
          ...source, at: event.at, lastEventId: event.id,
          ...(event.sequence == null ? {} : { sequence: event.sequence }),
        } : event.kind === "gap" ? { ...source, needsResync: true } : source;
        if (event.kind === "change") appendRun(next, scope, "change", event.at);
        if (event.kind === "gap" && !next.watchRecords.some(row =>
          row.kind === "gap" && within(row.scope, scope) && !row.resolved))
          recordWatch(next, scope, "gap", event.at);
        if (previous?.status === "draft" && previous.draftUntil <= now())
          recordWatch(next, scope, "draft-expired", previous.draftUntil);
        const inherit = previous &&
          (previous.status === "draft-expired" || !SETTLED.has(previous.status));
        const all = [...(inherit ? previous.eventIds : []), id];
        const recent = new Set(all.slice(-MAX_TASK_EVENTS));
        const eventIds = all.filter(key => recent.has(key) || next.events[key]?.kind === "event");
        const folded = (inherit ? previous.folded ?? 0 : 0) + all.length - eventIds.length;
        next.tasks[object] = {
          id: previous?.id ?? randomUUID(), scope, revision, attempts: 0,
          eventIds, since: (inherit ? previous.since : undefined) ?? event.at, ...(folded ? { folded } : {}),
          status: previous?.status === "executing" || previous?.status === "needsReview"
            ? "needsReview" : paused(scope, next) ? "paused" : "queued",
          ...(["executing", "needsReview"].includes(previous?.status) && previous?.operationId ? { operationId: previous.operationId } : {}),
        };
        const dropped = trimRun(next, key);
        return {
          result: { inserted: true, revision, taskId: next.tasks[object].id },
          commit() {
            for (const key of dropped) content.delete(key);
            if (body !== undefined && event.kind === "change") {
              for (const key of previous?.eventIds ?? []) if (state.events[key]?.kind === "change") content.delete(key);
            }
            if (!paused(scope) && !stopRequested) saveContent(id, body);
            if (previous) retire(previous);
          },
        };
      }) ?? { inserted: false };
    } finally {
      unFence();
      schedule();
      void drainExecute();
    }
  }

  async function markSource(input, details) {
    const scope = scopeOf(input), status = details?.status;
    delete scope.object;
    if (!HEALTH.has(status)) throw new TypeError("监听状态无效");
    return transact(next => {
      if (closed || stopRequested) return null;
      const key = sourceKey(scope), previous = next.sources[key];
      const source = { ...scope, ...previous, status, checkedAt: nextTime(details.at, now) };
      if (details.needsResync !== undefined) source.needsResync = details.needsResync === true;
      next.sources[key] = source;
      if (details.record) {
        recordWatch(next, input, details.record, details.at);
        if (details.record === "started" && source.run && ["continuous", "once", "each", "still"].includes(details.mode))
          source.run.mode = details.mode;
        if (watchHistory && WATCH_TERMINAL_KINDS.has(details.record)) {
          source.watchFinal = true;
          // 结束了的运行只留统计，明细和待处理对象里的事件一起删掉。
          dropRunEvents(next, key);
        }
      }
      return { result: clone(sourceSummary(source)) };
    });
  }

  function schedule() {
    if (drainScheduled || !process || closed || stopRequested || storageError) return;
    drainScheduled = true;
    queueMicrotask(async () => {
      try {
        for (;;) {
          const job = await transact(next => {
            if (stopRequested || closed || workers.size >= limit) return null;
            const candidates = Object.values(next.tasks).filter(t => t.status === "queued" &&
              !blocked(t.scope, next) && !fenced(t.scope) && !workers.has(objectKey(t.scope)));
            const serviceOrder = task => served.get(sourceKey(task.scope)) ?? 0;
            candidates.sort((a, b) => serviceOrder(a) - serviceOrder(b));
            const pick = candidates[0];
            if (!pick) return null;
            const controller = new AbortController(), key = objectKey(pick.scope);
            pick.status = "processing";
            pick.attempts++;
            pick.leaseUntil = now() + taskMs;
            return {
              result: { ...clone(pick), controller },
              commit() { workers.set(key, controller); served.set(sourceKey(pick.scope), ++turn); },
            };
          });
          if (!job) break;
          void work(job);
        }
      } catch { /* 存储故障已记录并冻结调度 */ }
      finally {
        drainScheduled = false;
        if (workers.size < limit && Object.values(state.tasks).some(t => t.status === "queued"
          && !blocked(t.scope) && !fenced(t.scope) && !workers.has(objectKey(t.scope)))) schedule();
      }
    });
  }

  async function work(job) {
    const { id, scope, revision, eventIds, controller } = job;
    const key = objectKey(scope);
    async function finish(pick, status, handled = false) {
      await transact(next => {
        const task = next.tasks[key];
        if (blocked(scope, next) || task?.revision !== revision || task.status !== "processing") return null;
        task.status = status;
        delete task.leaseUntil;
        const at = now(), expires = at + CONTENT_MS;
        if (watchHistory) {
          if (handled && pick) appendRun(next, scope, status === "draft" ? "draft" : "manual", at);
          task.updatedAt = at;
          if (status === "draft") task.draftUntil = expires;
          if (status === "failed") recordWatch(next, scope, "failed", at);
        }
        return { commit() { if (pick) drafts.set(id, { ...pick, revision, expires }); } };
      });
    }
    let endLease;
    const expired = new Promise(resolve => { endLease = () => resolve(null); });
    const timer = setTimeout(() => {
      controller.abort();
      endLease();
    }, taskMs);
    timer.unref?.();
    try {
      if (blocked(scope) || controller.signal.aborted) return;
      const events = eventIds.map(key => ({ ...state.events[key], content: currentContent(key) }))
        .sort((a, b) => (a.sequence != null && b.sequence != null ? a.sequence - b.sequence : a.at - b.at));
      if (events.some(e => e.kind === "event" && e.needsResync && e.content === undefined)) {
        await finish(null, "needsResync");
        return;
      }
      const compute = Promise.resolve().then(() =>
        process({ events: clone(events), scope: clone(scope), revision }, controller.signal)).then(value => ({ value }));
      const result = await Promise.race([compute, expired]);
      if (!result) await finish(null, "failed");
      else if (!controller.signal.aborted) {
        const monitored = watchHistory && result.value?.monitorOnly === true;
        const pick = proposal(monitored ? { action: "review", text: "" } : result.value);
        await finish(pick, pick?.action === "draft" ? "draft" : pick?.action === "review" ? "review" : "failed", !monitored);
      }
    } catch {
      if (!controller.signal.aborted) await finish(null, "failed").catch(() => {});
    } finally {
      clearTimeout(timer);
      workers.delete(key);
      schedule();
    }
  }

  function taskById(id, view = state) {
    return Object.values(view.tasks).find(t => t.id === id);
  }

  function review(taskId, options = {}) {
    const task = taskById(taskId), draft = currentDraft(taskId);
    if (!["draft", "review"].includes(task?.status) || !draft || blocked(task.scope) || fenced(task.scope)) return null;
    const text = options.text ?? draft.text;
    if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT) return null;
    const token = randomUUID(), expires = Math.min(now() + TOKEN_MS, draft.expires);
    tokens.set(taskId, { token, revision: task.revision, expires, text });
    return { taskId, revision: task.revision, token, expires, text, scope: clone(task.scope) };
  }

  async function decide(input, approved) {
    const result = await transact(next => {
      const task = taskById(input?.taskId, next), token = task && tokens.get(task.id);
      if (!token || blocked(task.scope, next) || fenced(task.scope)
          || !(task.status === "draft" || !approved && task.status === "review")
          || token.revision !== task.revision || input.revision !== task.revision
          || input.token !== token.token || token.expires <= now() || approved && input.text !== token.text) return null;
      const sendable = task.eventIds.every(id => next.events[id]?.kind === "event" && !next.events[id]?.needsResync);
      if (approved && execute && !sendable) return null;
      task.status = approved ? execute ? "ready" : "approved" : "rejected";
      if (!execute) recordWatch(next, task.scope, task.status);
      delete task.draftUntil;
      if (approved && execute) {
        task.operationId = randomUUID();
        next.operations[task.operationId] = {
          id: task.operationId, taskId: task.id, scope: task.scope,
          revision: task.revision, eventIds: [...task.eventIds], status: "ready", at: now(), expires: token.expires,
        };
      }
      return {
        result: { status: task.status, operationId: task.operationId },
        commit() {
          clearToken(task.id);
          const draft = drafts.get(task.id);
          if (approved && draft) {
            draft.text = token.text;
            draft.expires = now() + CONTENT_MS;
          }
          if (!approved) drafts.delete(task.id);
          if (!approved || !execute) for (const id of task.eventIds) content.delete(id);
        },
      };
    });
    if (result?.operationId) void drainExecute();
    return result;
  }

  async function drainExecute() {
    if (busy || blockedDesktop()) return;
    busy = true;
    try {
      while (!blockedDesktop()) {
        const operation = await transact(next => {
          const pick = Object.values(next.operations).find(o => o.status === "ready" && !fenced(o.scope));
          if (!pick) return null;
          const task = next.tasks[objectKey(pick.scope)], draft = currentDraft(pick.taskId);
          if (blocked(pick.scope, next) || pick.expires <= now() || !draft || task?.status !== "ready" || task.revision !== pick.revision) {
            pick.status = "cancelled";
            if (task?.status === "ready" && task.operationId === pick.id) task.status = "draft";
            return { result: { cancelled: true } };
          }
          pick.status = "executing";
          task.status = "executing";
          return { result: { ...clone(pick), text: draft.text } };
        });
        if (!operation) break;
        if (!operation.cancelled) await perform(operation);
      }
    } catch { /* 存储故障已冻结执行 */ }
    finally {
      busy = false;
      if (!blockedDesktop() && Object.values(state.operations).some(o => o.status === "ready" && !fenced(o.scope)))
        void drainExecute();
    }
  }

  const blockedDesktop = () => !execute || closed || stopRequested || storageError;
  async function perform(operation) {
    const { id, scope, revision } = operation, controller = new AbortController();
    inFlight.set(id, controller);
    const check = () => {
      const task = state.tasks[objectKey(scope)];
      return !controller.signal.aborted && !blocked(scope) && !fenced(scope)
        && now() < operation.expires && revision === task?.revision && task.status === "executing";
    };
    let verdict = "cancelled";
    const expiry = setTimeout(() => {
      controller.abort();
      if (closed) return;
      void transact(next => {
        if (next.operations[id]?.status !== "executing") return null;
        next.operations[id].status = "unknown";
        const task = next.tasks[objectKey(scope)];
        if (task?.operationId === id) task.status = "needsReview";
        return {};
      }).catch(() => {});
    }, taskMs);
    expiry.unref?.();
    try {
      if (check()) {
        verdict = "unknown";
        const receipt = await execute({ id, scope: clone(scope), text: operation.text, action: "sendText" }, controller.signal, { check });
        if (receipt?.status === "confirmed") verdict = "complete";
      }
    } catch { /* 派发后不能确认结果 */ }
    finally {
      clearTimeout(expiry);
      inFlight.delete(id);
      if (!closed) await transact(next => {
        next.operations[id].status = verdict;
        const task = next.tasks[objectKey(scope)];
        if (task?.operationId === id) {
          if (verdict === "complete") {
            task.eventIds = task.eventIds.filter(key => !operation.eventIds.includes(key));
          }
          if (verdict === "unknown") task.status = "needsReview";
          else if (task.revision === revision) task.status = verdict;
          else task.status = paused(scope, next) || stopRequested ? "paused" : "needsResync";
        }
        return { commit() {
          drafts.delete(operation.taskId);
          if (verdict === "complete") for (const id of operation.eventIds) content.delete(id);
        } };
      });
    }
  }

  async function pause(input) {
    const scope = scopeOf(input), key = scope.object == null ? sourceKey(scope) : objectKey(scope), unFence = fence(key);
    clearScope(scope);
    try {
      return await transact(next => {
        next.paused[key] = scope;
        for (const task of Object.values(next.tasks)) {
          if (!within(task.scope, scope) || ["complete", "cancelled", "approved", "rejected", "dismissed", "draft-expired"].includes(task.status)) continue;
          if (task.status === "draft" && task.draftUntil <= now())
            recordWatch(next, task.scope, "draft-expired", task.draftUntil);
          delete task.draftUntil;
          task.revision++;
          if (!["executing", "needsReview"].includes(task.status)) task.status = "paused";
          for (const id of task.eventIds) if (next.events[id]) next.events[id].needsResync = true;
        }
        return { result: true, commit() { clearScope(scope); } };
      });
    } finally { unFence(); }
  }

  async function resume(input) {
    const scope = scopeOf(input), key = scope.object == null ? sourceKey(scope) : objectKey(scope);
    const result = await transact(next => {
      if (closed || stopRequested || !has(next.paused, key)) return null;
      delete next.paused[key];
      for (const task of Object.values(next.tasks)) if (within(task.scope, scope) && task.status === "paused" && !paused(task.scope, next)) task.status = "needsResync";
      return { result: true };
    });
    schedule();
    return result;
  }

  async function stop() {
    stopRequested = true;
    tokens.clear();
    drafts.clear();
    content.clear();
    for (const worker of workers.values()) worker.abort();
    for (const operation of inFlight.values()) operation.abort();
    return transact(next => {
      next.stopped = true;
      for (const source of Object.values(next.sources)) source.status = "stopped";
      for (const task of Object.values(next.tasks)) {
        if (!["complete", "approved", "rejected", "needsReview", "executing"].includes(task.status)) task.status = "cancelled";
      }
      for (const operation of Object.values(next.operations)) if (operation.status === "ready") operation.status = "cancelled";
      return { result: true, commit() { drafts.clear(); content.clear(); } };
    });
  }

  async function forget(input, { redactHistory = false } = {}) {
    const scope = scopeOf(input), key = scope.object == null ? sourceKey(scope) : objectKey(scope), unFence = fence(key);
    clearScope(scope);
    try {
      return await transact(next => {
        const operations = Object.values(next.operations).filter(op => within(op.scope, scope));
        if (operations.some(op => ["executing", "unknown"].includes(op.status))) return null;
        const tasks = Object.entries(next.tasks).filter(([,task]) => within(task.scope, scope));
        const events = Object.entries(next.events).filter(([,event]) => within(event, scope));
        for (const [id] of tasks) delete next.tasks[id];
        for (const [id] of events) delete next.events[id];
        for (const [, event] of events) {
          const source = sourceKey(event), left = (bySource.get(source) ?? []).filter(id => next.events[id]);
          if (left.length) bySource.set(source, left);
          else bySource.delete(source);
        }
        for (const op of operations) delete next.operations[op.id];
        for (const [id, pausedScope] of Object.entries(next.paused)) if (within(pausedScope, scope)) delete next.paused[id];
        if (scope.object == null) delete next.sources[key];
        if (redactHistory) next.watchRecords = next.watchRecords.filter(record => !within(record.scope, scope));
        return {
          result: true,
          commit() {
            for (const [,task] of tasks) retire(task);
            for (const [id] of events) content.delete(id);
            if (scope.object == null) served.delete(key);
          },
        };
      });
    } finally {
      unFence();
      schedule();
      void drainExecute();
    }
  }

  async function restart() {
    const result = await transact(next => {
      if (closed || !next.stopped) return null;
      next.stopped = false;
      return { result: true, commit() { stopRequested = false; } };
    });
    return result;
  }

  async function reconcile(id, status) {
    if (!["complete", "cancelled"].includes(status)) return null;
    return transact(next => {
      const operation = next.operations[id];
      if (operation?.status !== "unknown" || inFlight.has(id)) return null;
      operation.status = status;
      const task = next.tasks[objectKey(operation.scope)];
      if (task?.operationId === id) {
        if (status === "complete") task.eventIds = task.eventIds.filter(key => !operation.eventIds?.includes(key));
        task.status = task.revision === operation.revision ? status : "needsResync";
      }
      return { result: true };
    });
  }

  async function close() {
    closed = true;
    clearInterval(sweep);
    tokens.clear();
    content.clear();
    drafts.clear();
    for (const worker of workers.values()) worker.abort();
    for (const operation of inFlight.values()) operation.abort();
    await queue;
    // 退出前把排着的写盘做完：下次启动时，正常结束的监听不会被当成中断。
    if (batch) await writeBatch(batch);
    await flushing;
  }

  return {
    ingest, markSource, snapshot, summary, close, storageFailed: () => storageError,
    // 把排着的写盘马上做完（测试、退出前用）。
    async flush() { if (batch) await writeBatch(batch); await flushing; }, logRun, watchRecords, watchAlert, expireWatchDrafts,
    progress: input => clone(state.sources[sourceKey(scopeOf(input))] ?? null),
    trusted: { review, approve: input => decide(input, true), reject: input => decide(input, false),
      takeover: pause, pauseSource: pause, resume, stop, restart, reconcile, forget, resolveWatchAlert },
  };
}
