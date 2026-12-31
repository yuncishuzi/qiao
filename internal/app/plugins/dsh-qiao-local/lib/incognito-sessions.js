/**
 * 哪些会话是无痕的，记在 $DSH_HOME/qiao-local/incognito-sessions.json：{ version: 1, sessions: { <会话 id>: { print?, since } } }。
 * print 是第一条用户消息的指纹，since 是从什么时候起无痕：分叉出去的会话靠它们认出自己也是无痕的。
 * 文件读不出来时 broken 为真，所有会话都按无痕算（宁可少记，不能把不该记的记下来），也不覆盖那个文件。
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** 第一条用户消息的指纹；不是用户说的话返回 null。 */
export function printOf(event) {
  if (event?.type !== "user/message" || (event.data?.source?.kind !== undefined && event.data.source.kind !== "user")) return null;
  return createHash("sha256").update(JSON.stringify([event.time ?? null, event.data?.content ?? null])).digest("hex");
}

export function createIncognitoSessions(file, { now = Date.now } = {}) {
  let sessions = new Map();
  let broken = false;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (saved?.sessions === null || typeof saved?.sessions !== "object") throw new Error("bad file");
    sessions = new Map(Object.entries(saved.sessions));
  } catch (error) {
    broken = error?.code !== "ENOENT";
  }
  const save = () => {
    if (broken) return;
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify({ version: 1, sessions: Object.fromEntries(sessions) }, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, file);
  };
  return {
    broken: () => broken,
    has: (id) => broken || sessions.has(id),
    ids: () => new Set(sessions.keys()),
    mark(id, { print = null, since = now() } = {}) {
      const old = sessions.get(id);
      if (old !== undefined && (old.print || !print)) return;
      sessions.set(id, { since: old?.since ?? since, ...(print ? { print } : {}) });
      save();
    },
    /** 分叉带过来的内容里有某个无痕会话开头那句、而且带着它变成无痕之后的内容。 */
    inherits: (print, latest) => print !== null && [...sessions.values()].some((item) => item.print === print && item.since <= latest),
    forget(ids) {
      let changed = false;
      for (const id of ids) changed = sessions.delete(id) || changed;
      if (changed) save();
    },
  };
}
