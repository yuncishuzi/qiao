/**
 * 编辑自己做的工作台（用户 12-11）：点「编辑」先给工作台的源文件夹（user/<id>）留一份快照，AI 照常边改边生效；
 * 「保存」丢掉快照（改动留下），「放弃」用快照换回去。快照和用来改它的会话记在 <root>/edits/ 下，重启也在。
 *
 * Bot 也能改（设计稿 §16 第 5 条）：Bot 的编辑绑在它的聊天上（chat：「bot:<id>」私聊，「room:<id>」群里的座位）。
 * 谁开始的谁结束：Bot 的编辑只有同一个聊天能保存、放弃；Agent 的编辑（没有 chat）Bot 页也动不了；别人在改时不能接手。
 * Bot 的编辑不记 session（那是 Agent 下次点「编辑」接着用的会话）。
 *
 * 编辑模式只在用户自己点「编辑」时有（manual，页面上出编辑栏，用户点「完成」「撤销改动」结束；用户 12-12：用户分不清
 * 编辑和使用，以为顶栏在就是正常的）。AI 自己改（Bot 用 workbench_make）不出编辑栏，这一轮回完宿主就自动结束（finish keep）。
 * 结束时真改了东西的，快照留着当「撤销上次改动」（undo：用户跟 Bot 说「撤销」，workbench_make undo；不放按钮，用户 12-12），
 * 直到撤销或下一次编辑换成新的快照；没改东西的直接丢掉。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createHash } from "node:crypto";

/** 快照最大 200 MB（工作台源文件一般几十 KB；带了大的开源库也够）。 */
export const SNAPSHOT_MAX = 200 * 1024 * 1024;

function sizeOf(dir, limit) {
  let total = 0;
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) {
        total += statSync(p).size;
        if (total > limit) throw Object.assign(new Error(`工作台文件太大（超过 ${Math.round(limit / 1024 / 1024)} MB），没法留快照`), { status: 413 });
      }
    }
  };
  walk(dir);
  return total;
}

/** 文件夹里的文件：相对路径 → 内容（Buffer）。只在比较快照时用（工作台源文件小，SNAPSHOT_MAX 管着）。 */
function filesOf(dir) {
  const out = new Map();
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      // 空文件夹、链接也算（只加、删一个空文件夹或链接也是改了，复审 12-12）
      if (entry.isDirectory()) {
        out.set(`${relative(dir, p)}/`, Buffer.alloc(0));
        walk(p);
      } else if (entry.isSymbolicLink()) out.set(`${relative(dir, p)}@`, Buffer.from(readlinkSync(p)));
      else if (entry.isFile()) out.set(relative(dir, p), readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

/** 文件夹的指纹（文件名、内容、空文件夹、链接）：撤销前看工作台是不是还是 AI 改完时的样子。 */
export function treeHash(dir) {
  const hash = createHash("sha256");
  for (const [name, body] of [...filesOf(dir)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    hash.update(name);
    hash.update("\0");
    hash.update(String(body.length));
    hash.update("\0");
    hash.update(body);
  }
  return hash.digest("hex");
}

/** 两个文件夹的文件一模一样（文件名和内容）。 */
export function sameTree(a, b) {
  const x = filesOf(a);
  const y = filesOf(b);
  if (x.size !== y.size) return false;
  for (const [name, body] of x) if (!y.get(name)?.equals(body)) return false;
  return true;
}

/**
 * @param root - 放快照的文件夹（<工作台根>/edits）。
 * @param userDir - 自己做的工作台的文件夹（user/）。
 */
export function createEdits({ root, userDir, now = () => Date.now(), limit = SNAPSHOT_MAX }) {
  const stateFile = join(root, "edits.json");
  const read = () => {
    try {
      const data = JSON.parse(readFileSync(stateFile, "utf8"));
      return data !== null && typeof data === "object" && !Array.isArray(data) ? data : {};
    } catch {
      return {};
    }
  };
  const write = (state) => {
    mkdirSync(root, { recursive: true });
    writeFileSync(`${stateFile}.tmp`, JSON.stringify(state, null, 2));
    renameSync(`${stateFile}.tmp`, stateFile);
  };
  const validId = (id) => typeof id === "string" && /^[a-z][a-z0-9-]*$/.test(id);
  const snapDir = (id) => {
    // 先校验 id：空的、「../..」会让 rmSync 删到快照目录外面（审查 12-11）
    if (!validId(id)) throw Object.assign(new Error(`没有自己做的工作台「${id}」`), { status: 404 });
    return join(root, "snapshots", id);
  };
  const packDir = (id) => join(userDir, id);
  const busy = (id) => Object.assign(new Error(`「${id}」正在别处编辑（别的聊天或 Agent 会话），等那边改完再来`), { status: 409 });
  const check = (id) => {
    if (!validId(id) || !existsSync(join(packDir(id), "workbench.json"))) {
      throw Object.assign(new Error(`没有自己做的工作台「${id}」`), { status: 404 });
    }
  };
  /** 用快照换回 user/<id>：先挪走现在的，再把快照放回去；放回失败时挪回来。快照不动。 */
  const restore = (id) => {
    // 看快照里的清单：AI 把现在的 workbench.json 弄坏、删了，也要能换回（审查 12-11）
    if (!existsSync(join(snapDir(id), "workbench.json"))) throw Object.assign(new Error(`「${id}」的快照不完整，没法换回`), { status: 409 });
    const aside = join(root, "snapshots", `.${id}-discarded-${now()}`);
    if (existsSync(packDir(id))) renameSync(packDir(id), aside);
    try {
      cpSync(snapDir(id), packDir(id), { recursive: true });
    } catch (error) {
      rmSync(packDir(id), { recursive: true, force: true });
      if (existsSync(aside)) renameSync(aside, packDir(id));
      throw error;
    }
    rmSync(aside, { recursive: true, force: true });
  };
  /** 不在编辑时的记录：会话、换回过的时间、能撤销的改动；都没有就删掉这一条。 */
  const save = (state, id, { session, restoredAt, undo }) => {
    if (session !== null || restoredAt !== null || undo !== null) state[id] = { at: null, session, ...(restoredAt !== null ? { restoredAt } : {}), ...(undo !== null ? { undo } : {}) };
    else delete state[id];
    write(state);
  };
  return {
    /** 哪些在编辑：{ id: { at, session, chat?, manual? } }（快照丢了的不算）。Agent 的（没有 chat）一律算 manual（只有点「编辑」才有）。 */
    list() {
      const state = read();
      return Object.fromEntries(Object.entries(state).filter(([id, e]) => e.at != null && existsSync(snapDir(id))).map(([id, e]) => [id, e.chat == null ? { ...e, manual: true } : e]));
    },
    /** 能撤销的：{ id: { at（改完的时间）, chat（Bot 的聊天，Agent 的 null） } }（快照丢了的不算）。 */
    undos() {
      const state = read();
      return Object.fromEntries(Object.entries(state).filter(([id, e]) => e.at == null && e.undo != null && existsSync(snapDir(id))).map(([id, e]) => [id, e.undo]));
    },
    /** 放弃换回过快照的时间（没有回 null）。 */
    restoredAt(id) {
      return validId(id) ? read()[id]?.restoredAt ?? null : null;
    },
    /** 上次用来改它的会话（没有回 null）。 */
    sessionOf(id) {
      return read()[id]?.session ?? null;
    },
    /** 谁在改：Bot 的聊天（「bot:<id>」「room:<id>」），Agent 的回 null；没在改回 undefined。 */
    ownerOf(id) {
      if (!validId(id)) return undefined;
      const entry = read()[id];
      return entry?.at != null && existsSync(snapDir(id)) ? entry.chat ?? null : undefined;
    },
    /**
     * 开始编辑：没有快照就留一份（已经在编辑的不重拍）。回 { at, session, chat? }。
     * chat：Bot 的聊天（null 是 Agent）。已经由别人（别的聊天、Agent 对 Bot）在改时抛 409。
     * manual：用户点了「编辑」（出编辑栏、用户自己结束）；AI 自己开始的不是。同一个聊天里 AI 先改着、用户再点「编辑」：
     * 变成 manual，不重拍快照。
     */
    start(id, { chat = null, manual = false } = {}) {
      check(id);
      const state = read();
      if (state[id]?.at != null && existsSync(snapDir(id))) {
        if ((state[id].chat ?? null) !== chat) throw busy(id);
        if (manual && state[id].manual !== true) {
          state[id] = { ...state[id], manual: true };
          write(state);
        }
        return state[id];
      }
      sizeOf(packDir(id), limit);
      rmSync(snapDir(id), { recursive: true, force: true });
      mkdirSync(join(root, "snapshots"), { recursive: true });
      cpSync(packDir(id), snapDir(id), { recursive: true });
      state[id] = { at: now(), session: state[id]?.session ?? null, ...(chat !== null ? { chat } : {}), ...(manual ? { manual: true } : {}), ...(state[id]?.restoredAt != null ? { restoredAt: state[id].restoredAt } : {}) };
      write(state);
      return state[id];
    },
    /** 记下用来改它的会话（下次点「编辑」接着用）。Bot 在改时不记（抛 409）。 */
    remember(id, session) {
      if (!validId(id)) return;
      const state = read();
      if (state[id]?.chat != null && state[id]?.at != null) throw busy(id);
      if (state[id] === undefined || typeof session !== "string" || session === "") return;
      state[id] = { ...state[id], session };
      write(state);
    },
    /** 结束：keep 留下改动；否则换回快照。chat：谁来结束（Bot 的聊天，Agent 是 null），要和开始的一样。 */
    finish(id, { keep, chat = null }) {
      const state = read();
      const had = existsSync(snapDir(id));
      if (had && state[id]?.at != null && (state[id].chat ?? null) !== chat) throw busy(id);
      if (!keep && had) restore(id);
      // 留下改动：真改了东西的，快照留着当「撤销改动」；没改的丢掉。
      let undo = null;
      if (keep && had && state[id]?.at != null) {
        let same = false;
        try {
          same = existsSync(packDir(id)) && sameTree(snapDir(id), packDir(id));
        } catch {}
        if (!same) {
          let after = null;
          try {
            after = treeHash(packDir(id));
          } catch {}
          undo = { at: now(), chat: state[id].chat ?? null, ...(after !== null ? { after } : {}) };
        }
      }
      if (undo === null) rmSync(snapDir(id), { recursive: true, force: true });
      // 会话留着：下次点「编辑」接着用它。换回过快照的记下时间（文件夹换了一个：Bot 的记录对不上时，「信任」照样不给）。
      const session = state[id]?.session ?? null;
      const restoredAt = !keep && had ? now() : state[id]?.restoredAt ?? null;
      save(state, id, { session, restoredAt, undo });
      return { restored: !keep && had, session, undo: undo !== null };
    },
    /** 撤销改动：用留着的快照换回去（AI 正在改时不行）。回 { restored, session }。 */
    undo(id) {
      const state = read();
      const entry = state[id];
      if (entry?.at != null) throw busy(id);
      if (entry?.undo == null || !existsSync(snapDir(id))) throw Object.assign(new Error(`「${id}」没有能撤销的改动`), { status: 409 });
      // 改完以后又有人改过（Agent、手改）：不撤，免得把后来的一起冲掉（复审 12-12）。
      let now_ = null;
      try {
        now_ = treeHash(packDir(id));
      } catch {}
      if (entry.undo.after == null || now_ !== entry.undo.after) throw Object.assign(new Error(`「${id}」在上次改完以后又被改过，撤销会把后来的改动一起冲掉，所以没撤`), { status: 409 });
      restore(id);
      rmSync(snapDir(id), { recursive: true, force: true });
      save(state, id, { session: entry.session ?? null, restoredAt: now(), undo: null });
      return { restored: true, session: entry.session ?? null };
    },

  };
}
