/**
 * dsh-qiao-search 的会话索引：Qiao 自己建的内存 SQLite（node:sqlite），正文配 trigram FTS5，中文子串也搜得到。
 *
 * dsh 自带的会话索引（session-query-sqlite）分词器写死成 unicode61、不收标题，所以这里另建一份，只收：
 *  - `user/message` 与 `assistant/message` 的正文（只要 text 块，不要 reasoning 和工具调用），每条最多 MAX_TEXT 个字符。
 *    `user/message` 只收用户自己写的（source.kind 是 user，或者没有 source 的旧会话）和定时任务的指令：dsh 和 Qiao
 *    每轮还会塞进运行环境、时间、给 Bot 的说明、压缩存档、Bot 之间的转发，都是 user/message，在 Bot 会话里占了九成多
 *    （2026-12-01：一台 Mac 上最近三天 96 条是用户写的，两千多条是塞进去的），用户看不到也不会去搜；
 *  - `session/title`（最后一条为准）；
 *  - `deliverables/presented` 交付的文件，带上交付时写的说明、那一轮用户说的话和助手的回复（用户记不住文件名，
 *    记得的是当时要的什么：「画一个你的自画像」）。
 * 子 Agent 会话（header.origin === "subagent"）不收。
 *
 * 用户输入一律当字面量：3 个字符以上转成 FTS 短语（双引号里的 `"` 写两遍），1–2 个字符用 instr() 做子串匹配，
 * 只查最近 SHORT_SCAN_SESSIONS 个会话。输入最长 MAX_QUERY 个字符。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { isAbsolute, resolve } from "node:path";

export const MAX_TEXT = 4000;
export const MAX_QUERY = 100;
export const SHORT_SCAN_SESSIONS = 2000;
export const SESSION_LIMIT = 30;
export const FILE_LIMIT = 20;
export const SNIPPET_CHARS = 40;
/** 建索引时连续占用宿主最多这么久（毫秒），到点就让出去一次。 */
export const SLICE_MS = 8;
/**
 * 每个会话最多收最新这么多条消息。Bot 的聊天是一个一直聊下去的会话，几天就有几百条（2026-12-01：小巧的一个会话
 * 540 条，200 条时三天前的那条就搜不到了）；内存靠 MAX_INDEXED_CHARS 兜着。
 */
export const MAX_DOCS_PER_SESSION = 5000;
/** 交付文件带的说明、用户的话、助手的回复，各最多这么多个字符。 */
export const DELIVERED_CONTEXT_CHARS = 300;
/** 收进索引的 user/message 来源（source.kind）；没有 source 的也收。 */
const USER_SOURCES = new Set(["user", "schedule"]);
/** 这条 user/message 是用户（或定时任务）写的，不是 dsh / Qiao 塞进去的。 */
export function userWritten(event) {
  const kind = event?.data?.source?.kind;
  return kind === undefined || USER_SOURCES.has(kind);
}
/** 全部正文最多这么多个字符（按 JS 字符串长度算，含小写副本）。SQLite 里实际占 3–4 倍，约 100 MB。 */
export const MAX_INDEXED_CHARS = 30_000_000;
const INSERT_BATCH = 50;

const yieldNow = () => new Promise((resolve) => setImmediate(resolve));

/** 查询词：去掉首尾空白，最长 MAX_QUERY 个字符（按码点算）。 */
export function normalizeQuery(q) {
  if (typeof q !== "string") return "";
  return [...q.trim()].slice(0, MAX_QUERY).join("");
}

/** 一条消息的正文：只要 text 块。 */
export function contentText(content) {
  if (!Array.isArray(content)) return "";
  return content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text.trim()).filter(Boolean).join("\n");
}

/** 会话里交付的文件路径：相对路径按会话的工作目录（header.cwd）补成绝对路径；补不了的原样留着（查询时当作不在了）。 */
export function deliveredPath(path, cwd) {
  if (isAbsolute(path)) return path;
  return typeof cwd === "string" && isAbsolute(cwd) ? resolve(cwd, path) : path;
}

/** 改写了已有历史的事件（surfaceOp 是替换范围，不是 "append"）：增量追加不成立，要整个重读。 */
export const rewritesHistory = (event) => event?.surfaceOp !== undefined && event.surfaceOp !== "append";

/**
 * 把一个会话的事件压成要进索引的东西。
 * `activity` 是最后一条用户或助手消息的时间：只认消息，标题、设置、插件记录这些（打开 App 时也会写）不算。
 * @param prior - 增量时之前那段的 `{ title, activity }`。
 * docs 的 turn：消息自己带的 turn，没有时算进它之前最近的 turn/start（dsh 先开这一轮再把用户的话写进去）。
 * @returns `{ title, activity, updatedAt, docs: [{ seq, time, role, text, turn }], delivered: [{ seq, turn, path, name, time }], nextSeq, turn }`。
 */
export function digest(header, events, prior = { title: "", activity: 0 }) {
  let title = prior.title;
  let activity = prior.activity;
  let nextSeq = 0;
  const docs = [];
  const delivered = [];
  // 交付文件的上下文：最近一条用户写的话；这一轮助手最后一段回复（交付事件在回复之后）。
  let lastAsk = prior.lastAsk ?? "";
  let lastReply = prior.lastReply ?? "";
  let replyTurn = prior.replyTurn;
  let currentTurn = Number.isInteger(prior.turn) ? prior.turn : null;
  const clip = (text) => [...String(text).replace(/\s+/g, " ").trim()].slice(0, DELIVERED_CONTEXT_CHARS).join("");
  for (const event of Array.isArray(events) ? events : []) {
    const time = Number(event?.time) || 0;
    const seq = Number(event?.seq);
    if (Number.isFinite(seq) && seq + 1 > nextSeq) nextSeq = seq + 1;
    if (event?.type === "turn/start") {
      if (Number.isInteger(event.data?.turn)) currentTurn = event.data.turn;
    } else if (event?.type === "session/title") {
      const value = event.data?.title;
      title = typeof value === "string" ? value.trim() : "";
    } else if ((event?.type === "user/message" && userWritten(event)) || event?.type === "assistant/message") {
      if (time > activity) activity = time;
      const content = event.type === "user/message" ? event.data?.content : event.data?.message?.content;
      const text = [...contentText(content)].slice(0, MAX_TEXT).join("");
      if (text !== "") {
        const own = event.data?.turn;
        docs.push({ seq: Number(event.seq) || 0, time, role: event.type === "user/message" ? "user" : "assistant", text, turn: Number.isInteger(own) ? own : currentTurn });
        if (event.type === "user/message") lastAsk = clip(text);
        else {
          lastReply = clip(text);
          replyTurn = Number.isInteger(event.data?.turn) ? event.data.turn : currentTurn;
        }
      }
    } else if (event?.type === "deliverables/presented") {
      const turn = Number(event.data?.turn) || 0;
      const reply = replyTurn !== undefined && Number(replyTurn) === turn ? lastReply : "";
      for (const file of Array.isArray(event.data?.files) ? event.data.files : []) {
        if (typeof file?.path !== "string" || file.path === "") continue;
        const path = deliveredPath(file.path, header?.cwd);
        const description = typeof file.description === "string" ? clip(file.description) : "";
        delivered.push({ seq: Number.isFinite(seq) ? seq : null, turn, path, name: baseName(path), time, description, ask: lastAsk, reply });
      }
    }
  }
  return { title, activity, updatedAt: activity || Number(header?.createdAt) || 0, docs, delivered, nextSeq, turn: currentTurn, lastAsk, lastReply, replyTurn };
}

export function baseName(path) {
  const parts = String(path).split(/[\\/]/);
  return parts[parts.length - 1] || String(path);
}

/** FTS5 短语：整个词当字面量。 */
export function ftsPhrase(q) {
  return `"${q.replace(/"/g, '""')}"`;
}

/** 命中位置前后各 SNIPPET_CHARS 个字符；找不到时从头取。 */
export function snippetOf(text, q) {
  const flat = String(text).replace(/\s+/g, " ");
  const chars = [...flat];
  const lower = flat.toLowerCase();
  const at = lower.indexOf(q.toLowerCase());
  // indexOf 是 UTF-16 下标，换成码点下标。
  const start = at < 0 ? 0 : [...flat.slice(0, at)].length;
  const qLen = [...q].length;
  const from = Math.max(0, start - SNIPPET_CHARS);
  const to = Math.min(chars.length, start + qLen + SNIPPET_CHARS);
  return (from > 0 ? "…" : "") + chars.slice(from, to).join("") + (to < chars.length ? "…" : "");
}

/**
 * 会话索引。
 *
 * 内存：SQLite 里的正文大约占原文的 3–4 倍，所以每个会话只收最新 MAX_DOCS_PER_SESSION 条消息，全部正文加起来
 * 不超过 maxChars 个字符，建索引的过程中也不超（makeRoom 在写每个会话前腾地方）：从最久没动的会话起丢正文
 * （标题、时间、交付文件留着，标题照样搜得到）。删掉的页 SQLite 留着自己复用，进程 RSS 不会因删除回落
 * （试过 auto_vacuum=incremental + incremental_vacuum + shrink_memory，RSS 不变），所以要卡的是峰值。
 * 增量：revision 变了只读新事件（readEvents(id, fromSeq)）追加进去；新事件里有改写历史的（rewritesHistory）、
 * 序号接不上、或者这个会话的正文被丢过，才整个重读。写库分批，批与批之间按 sliceMs 让出宿主。
 *
 * @param deps.DatabaseSync - node:sqlite 的 DatabaseSync。
 * @param deps.listSnapshots - async () => [{ header, revision }]（sessionPersistence.list()）。
 * @param deps.readEvents - async (id, fromSeq) => 从 fromSeq 起的事件数组（多给了也行，会按 seq 过滤），读不到时 undefined。
 * @param deps.now - () => 毫秒。
 */
export function createSessionIndex({ DatabaseSync, listSnapshots, readEvents, now = () => Date.now(), sliceMs = SLICE_MS, maxChars = MAX_INDEXED_CHARS, maxDocs = MAX_DOCS_PER_SESSION }) {
  const db = new DatabaseSync(":memory:");
  // folded：JS 小写后的正文，和 text 一样时为 null（1–2 个字的 instr 查询用，SQLite 的 lower() 只管 ASCII）。
  db.exec(`
    create table docs(id integer primary key, session_id text not null, seq integer, time integer, role text, text text not null, folded text, turn integer);
    create index docs_session on docs(session_id, seq);
    create virtual table docs_fts using fts5(text, content='docs', content_rowid='id', tokenize='trigram');
    create table delivered(session_id text not null, seq integer, turn integer, path text not null, name text not null, time integer, description text, ask text, reply text);
    create index delivered_session on delivered(session_id);
  `);
  const stmt = {
    insertDoc: db.prepare("insert into docs(session_id, seq, time, role, text, folded, turn) values (?, ?, ?, ?, ?, ?, ?)"),
    insertFts: db.prepare("insert into docs_fts(rowid, text) values (?, ?)"),
    deleteFts: db.prepare("insert into docs_fts(docs_fts, rowid, text) select 'delete', id, text from docs where session_id = ?"),
    deleteDocs: db.prepare("delete from docs where session_id = ?"),
    oldestDocs: db.prepare("select id, text, folded from docs where session_id = ? order by seq asc, id asc limit ?"),
    deleteFtsRow: db.prepare("insert into docs_fts(docs_fts, rowid, text) values ('delete', ?, ?)"),
    deleteDoc: db.prepare("delete from docs where id = ?"),
    deleteDelivered: db.prepare("delete from delivered where session_id = ?"),
    insertDelivered: db.prepare("insert into delivered(session_id, seq, turn, path, name, time, description, ask, reply) values (?, ?, ?, ?, ?, ?, ?, ?, ?)"),
    match: db.prepare("select d.session_id as sid, max(d.time) as time, d.text as text, d.seq as seq, d.turn as turn from docs d join docs_fts on docs_fts.rowid = d.id where docs_fts match ? group by d.session_id order by time desc limit ?"),
    allDelivered: db.prepare("select session_id as sid, seq, turn, path, name, time, description, ask, reply from delivered order by time desc"),
  };
  /** id → { id, cwd, createdAt, title, activity, updatedAt, revision, nextSeq, docs, chars, dropped } */
  const sessions = new Map();
  let totalChars = 0;
  let built = false;
  let syncing = null;
  let lastSync = 0;
  let sliceStart = now();
  let closed = false;

  /** 一段活干够 sliceMs 了就让出去一次。 */
  async function pace() {
    if (now() - sliceStart < sliceMs) return;
    await yieldNow();
    sliceStart = now();
  }

  const charsOf = (text, folded) => text.length + (folded === null ? 0 : folded.length);

  /**
   * 有正文的会话，按 updatedAt 从旧到新排好（丢正文从头上丢）。增量维护：二分插入、删除，不在每次写会话时整表排序。
   */
  const order = [];
  const firstAtOrAfter = (time) => {
    let lo = 0;
    let hi = order.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (order[mid].updatedAt < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  function enlist(session) {
    if (session.listed || session.chars <= 0) return;
    let at = firstAtOrAfter(session.updatedAt);
    while (at < order.length && order[at].updatedAt === session.updatedAt) at += 1;
    order.splice(at, 0, session);
    session.listed = true;
  }
  function unlist(session) {
    if (!session.listed) return;
    for (let at = firstAtOrAfter(session.updatedAt); at < order.length; at += 1) {
      if (order[at] === session) {
        order.splice(at, 1);
        break;
      }
    }
    session.listed = false;
  }

  function dropBodies(id) {
    stmt.deleteFts.run(id);
    stmt.deleteDocs.run(id);
    const session = sessions.get(id);
    if (session !== undefined) {
      unlist(session);
      totalChars -= session.chars;
      session.chars = 0;
      session.docs = 0;
    }
  }

  function drop(id) {
    dropBodies(id);
    stmt.deleteDelivered.run(id);
    sessions.delete(id);
  }

  /** 在一个事务里跑 fn。 */
  function inTransaction(fn) {
    db.exec("begin");
    try {
      fn();
      db.exec("commit");
    } catch (error) {
      db.exec("rollback");
      throw error;
    }
  }

  /**
   * 写一个会话。append 时 events 只是新的那段，接在已有的后面；否则整个替换。
   * 先把会话记录放好（标题、时间），正文分批写，写的过程中查询能看到写了一半的正文。
   */
  async function put(header, revision, events, append) {
    const id = header.id;
    const before = append ? sessions.get(id) : undefined;
    const digested = digest(header, events, before ?? undefined);
    const { title, activity, updatedAt, docs, delivered, nextSeq } = digested;
    if (!append && sessions.has(id)) {
      drop(id);
    }
    const session = before ?? { id, docs: 0, chars: 0, dropped: false, nextSeq: 0, listed: false };
    // updatedAt 要变：先从排好的表里拿出来，写完正文再按新时间放回去。
    unlist(session);
    Object.assign(session, { cwd: typeof header.cwd === "string" ? header.cwd : null, createdAt: Number(header.createdAt) || 0, title, activity, turn: digested.turn, lastAsk: digested.lastAsk, lastReply: digested.lastReply, replyTurn: digested.replyTurn, updatedAt: before !== undefined && updatedAt < before.updatedAt ? before.updatedAt : updatedAt, revision, nextSeq: Math.max(session.nextSeq, nextSeq) });
    sessions.set(id, session);
    if (delivered.length > 0) inTransaction(() => {
      for (const file of delivered) stmt.insertDelivered.run(id, file.seq ?? null, file.turn, file.path, file.name, file.time, file.description ?? "", file.ask ?? "", file.reply ?? "");
    });
    // 只写最新 maxDocs 条；多出来的（这次的和之前的）从最旧的删。
    const prepared = (docs.length > maxDocs ? docs.slice(-maxDocs) : docs).map((doc) => {
      const folded = doc.text.toLowerCase();
      return { ...doc, folded: folded === doc.text ? null : folded };
    });
    const incoming = prepared.reduce((sum, doc) => sum + charsOf(doc.text, doc.folded), 0);
    // 预算满了、腾不出地方：这个会话不收正文（标题、时间、交付文件照收）。
    const fresh = incoming === 0 || makeRoom(session, incoming) ? prepared : [];
    if (fresh.length === 0 && incoming > 0) {
      if (session.chars > 0) evict(session);
      session.dropped = true;
    }
    for (let i = 0; i < fresh.length; i += INSERT_BATCH) {
      if (closed || sessions.get(id) !== session) return;
      inTransaction(() => {
        for (const doc of fresh.slice(i, i + INSERT_BATCH)) {
          const keep = doc.folded;
          const { lastInsertRowid } = stmt.insertDoc.run(id, doc.seq, doc.time, doc.role, doc.text, keep, Number.isInteger(doc.turn) ? doc.turn : null);
          stmt.insertFts.run(lastInsertRowid, doc.text);
          const size = charsOf(doc.text, keep);
          session.chars += size;
          session.docs += 1;
          totalChars += size;
        }
      });
      await pace();
    }
    if (closed) return;
    if (session.docs > maxDocs) {
      inTransaction(() => {
        for (const row of stmt.oldestDocs.all(id, session.docs - maxDocs)) {
          stmt.deleteFtsRow.run(row.id, row.text);
          stmt.deleteDoc.run(row.id);
          const size = charsOf(row.text, row.folded);
          session.chars -= size;
          totalChars -= size;
          session.docs -= 1;
        }
      });
    }
    enlist(session);
  }

  function evict(session) {
    dropBodies(session.id);
    session.dropped = true;
  }

  /**
   * 给 session 腾出 incoming 个字符：从最久没动、且比它旧的会话起丢正文。腾不出来（剩下的都比它新）时回 false，
   * 这个会话自己不收正文。这样建索引的过程中正文总量也不超过 maxChars。
   */
  function makeRoom(session, incoming) {
    // session 此时不在 order 里（put 先 unlist 了），从最旧的起丢，丢到比它新的为止。
    while (totalChars + incoming > maxChars && order.length > 0 && order[0].updatedAt <= session.updatedAt) evict(order[0]);
    return totalChars + incoming <= maxChars;
  }

  /** 正文总量超了（比如上限调小）：从最久没动的会话起丢正文。 */
  function enforceBudget() {
    while (totalChars > maxChars && order.length > 0) evict(order[0]);
  }


  async function read(id, from) {
    let events;
    try {
      events = await readEvents(id, from);
    } catch {
      return undefined;
    }
    if (!Array.isArray(events)) return undefined;
    return from > 0 ? events.filter((event) => Number(event?.seq) >= from) : events;
  }

  /** 把有变化的会话读进来；新的先读。分批让出控制权。 */
  async function syncOnce() {
    if (closed) return;
    const snapshots = (await listSnapshots()).filter((snapshot) => typeof snapshot?.header?.id === "string" && snapshot.header.origin !== "subagent");
    if (closed) return;
    const seen = new Set(snapshots.map((snapshot) => snapshot.header.id));
    for (const id of [...sessions.keys()]) if (!seen.has(id)) drop(id);
    const changed = snapshots.filter((snapshot) => sessions.get(snapshot.header.id)?.revision !== String(snapshot.revision ?? "")).sort((a, b) => (Number(b.header.createdAt) || 0) - (Number(a.header.createdAt) || 0));
    sliceStart = now();
    try {
      await syncChanged(changed);
    } finally {
      if (!closed) enforceBudget();
    }
    if (closed) return;
    built = true;
    lastSync = now();
  }

  async function syncChanged(changed) {
    for (const snapshot of changed) {
      const id = snapshot.header.id;
      const revision = String(snapshot.revision ?? "");
      const prior = sessions.get(id);
      const from = prior !== undefined && !prior.dropped && prior.nextSeq > 0 ? prior.nextSeq : 0;
      let events = await read(id, from);
      if (closed) return;
      let append = from > 0;
      if (append && (events === undefined || events.some(rewritesHistory) || (events.length > 0 && Number(events[0].seq) !== from))) {
        events = await read(id, 0);
        append = false;
        if (closed) return;
      }
      // 读不到（坏掉的、刚删掉的）：先按 header 记下，标题和正文为空，revision 记上免得每次都重读。
      await put(snapshot.header, revision, events ?? [], append);
      await pace();
      if (closed) return;
    }
  }

  /** 正在同步就跟着那一次；throttleMs 内同步过就不再同步。 */
  function sync(throttleMs = 0) {
    if (syncing !== null) return syncing;
    if (built && now() - lastSync < throttleMs) return Promise.resolve();
    const run = syncOnce().finally(() => {
      syncing = null;
    });
    syncing = run;
    return run;
  }

  /**
   * 会话命中：每个会话一条 `{ id, title, cwd, updatedAt, titleHit, snippet, at }`，标题命中在前，各自按更新时间倒序。
   * at 是片段所在的那条消息 `{ sessionId, seq, time, turn }`（只命中标题时 null），点了跳到那条。
   * 结果条数不限（调用方合并 Bot 的分段后再截）。
   */
  function searchSessions(rawQ, limit = 200) {
    const q = normalizeQuery(rawQ);
    if (q === "") return [];
    const lower = q.toLowerCase();
    const hits = new Map();
    for (const session of sessions.values()) {
      if (session.title !== "" && session.title.toLowerCase().includes(lower)) hits.set(session.id, { titleHit: true, snippet: null, at: null });
    }
    let rows;
    if ([...q].length >= 3) {
      rows = stmt.match.all(ftsPhrase(q), limit);
    } else {
      const recent = [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, SHORT_SCAN_SESSIONS).map((session) => session.id);
      rows = [];
      if (recent.length > 0) {
        // 参数个数有上限：分块查，每块都限条数。
        for (let i = 0; i < recent.length && rows.length < limit; i += 500) {
          const chunk = recent.slice(i, i + 500);
          const sql = `select session_id as sid, max(time) as time, text, seq, turn from docs where session_id in (${chunk.map(() => "?").join(",")}) and instr(coalesce(folded, text), ?) > 0 group by session_id order by time desc limit ?`;
          rows.push(...db.prepare(sql).all(...chunk, lower, limit - rows.length));
        }
      }
    }
    for (const row of rows) {
      const hit = hits.get(row.sid);
      const at = { sessionId: row.sid, seq: Number(row.seq), time: Number(row.time), turn: Number.isInteger(row.turn) ? row.turn : null };
      if (hit !== undefined) {
        hit.snippet = snippetOf(row.text, q);
        hit.at = at;
      } else hits.set(row.sid, { titleHit: false, snippet: snippetOf(row.text, q), at });
    }
    const list = [];
    for (const [id, hit] of hits) {
      const session = sessions.get(id);
      if (session === undefined) continue;
      list.push({ id, title: session.title, cwd: session.cwd, updatedAt: session.updatedAt, titleHit: hit.titleHit, snippet: hit.snippet, at: hit.at });
    }
    list.sort((a, b) => Number(b.titleHit) - Number(a.titleHit) || b.updatedAt - a.updatedAt);
    return list.slice(0, limit);
  }

  /** 最近的会话（空输入时）。 */
  function recentSessions(limit) {
    // 没标题也没消息的（刚开的空白新会话）不算「最近」。
    return [...sessions.values()].filter((session) => session.title !== "" || session.activity > 0).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit).map((session) => ({ id: session.id, title: session.title, cwd: session.cwd, updatedAt: session.updatedAt, titleHit: false, snippet: null, at: null }));
  }

  /** 交付文件：同一路径只留最新一次，`{ path, name, sessionId, sessionTitle, time, seq, turn }`，新的在前。 */
  function deliveredFiles() {
    const seen = new Set();
    const list = [];
    for (const row of stmt.allDelivered.all()) {
      if (seen.has(row.path) || !sessions.has(row.sid)) continue;
      seen.add(row.path);
      list.push({ path: row.path, name: row.name, sessionId: row.sid, sessionTitle: sessions.get(row.sid).title, time: row.time, seq: Number.isInteger(row.seq) ? row.seq : null, turn: Number.isInteger(row.turn) ? row.turn : null, description: row.description ?? "", ask: row.ask ?? "", reply: row.reply ?? "" });
    }
    return list;
  }

  return {
    sync,
    get built() {
      return built;
    },
    get indexing() {
      return syncing !== null && !built;
    },
    searchSessions,
    recentSessions,
    deliveredFiles,
    session: (id) => sessions.get(id),
    stats: () => ({ sessions: sessions.size, chars: totalChars }),
    close: () => {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}

/** 文件名、来源会话标题、交付说明、那一轮用户的话或助手的回复里有 q（不区分大小写）；文件名命中的排前面。 */
export function matchDelivered(files, rawQ) {
  const q = normalizeQuery(rawQ).toLowerCase();
  if (q === "") return files;
  const has = (text) => String(text ?? "").toLowerCase().includes(q);
  const byName = [];
  const byContext = [];
  for (const file of files) {
    if (has(file.name)) byName.push(file);
    else if (has(file.sessionTitle) || has(file.description) || has(file.ask) || has(file.reply)) byContext.push(file);
  }
  return [...byName, ...byContext];
}

/**
 * 交付文件在前，项目文件在后；同一路径只留交付那条。
 * @returns 最多 limit 条。
 */
export function mergeFiles(delivered, project, limit = FILE_LIMIT * 2) {
  const seen = new Set(delivered.map((file) => file.path));
  const rest = project.filter((file) => !seen.has(file.path));
  return [...delivered.map((file) => ({ ...file, delivered: true })), ...rest.map((file) => ({ ...file, delivered: false }))].slice(0, limit);
}

/**
 * Bot 的会话合成一条：同一个 Bot（私聊）或同一个群只留排在最前的那条。留下的那条只命中了标题（没有 at）、
 * 后面同一个 Bot / 群的某段命中了正文时，片段和 at 取那一段的（点了照样跳到那条消息）。
 * @param hits - searchSessions 的结果（已排好序）。
 * @param ownerOf - (id) => `{ kind: "agent" } | { kind: "bot", botId } | { kind: "room", roomId } | { kind: "hidden" }`。
 */
export function collapseOwners(hits, ownerOf) {
  const seen = new Map();
  const out = [];
  for (const hit of hits) {
    const owner = ownerOf(hit.id) ?? { kind: "agent" };
    if (owner.kind === "hidden") continue;
    const key = owner.kind === "bot" ? `bot:${owner.botId}` : owner.kind === "room" ? `room:${owner.roomId}` : `s:${hit.id}`;
    if (seen.has(key)) {
      const kept = seen.get(key);
      if ((kept.at === null || kept.at === undefined) && hit.at) Object.assign(kept, { snippet: hit.snippet, at: hit.at, owner });
      continue;
    }
    const row = { ...hit, owner };
    seen.set(key, row);
    out.push(row);
  }
  return out;
}
