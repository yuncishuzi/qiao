/**
 * 最近打开的工作台项目（左侧栏「工作台」页的「最近打开」，用户 12-16：只能从右栏进不方便）。
 *
 * Agent 会话的右栏打开一个工作台项目时记一条 `{ kind, folder, session, at }`：页面上点它，回到那个会话、右栏打开这个项目；
 * 会话不在了就在项目所在的工作目录新开一个。同一个工作台的同一个项目只留最新的一条，最多 max 条。
 * 存在 <工作台根>/recent.json（写临时文件再换名）；读坏了当空的。只用 Node 标准库。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";

const valid = (x) => x !== null && typeof x === "object" && typeof x.kind === "string" && x.kind !== "" && typeof x.folder === "string" && x.folder !== "" && typeof x.session === "string" && x.session !== "" && Number.isFinite(x.at);

export function createRecents({ file, max = 40, now = () => Date.now(), exists = existsSync } = {}) {
  let items = null;
  const load = () => {
    if (items !== null) return items;
    try {
      const data = JSON.parse(readFileSync(file, "utf8"));
      items = Array.isArray(data?.items) ? data.items.filter(valid).slice(0, max) : [];
    } catch {
      items = [];
    }
    return items;
  };
  const save = () => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, `${JSON.stringify({ items })}\n`);
      renameSync(`${file}.tmp`, file);
    } catch {}
  };
  return {
    /** 记一次打开（同一工作台的同一项目挪到最前，换成这次的会话）。 */
    add({ kind, folder, session }) {
      const entry = { kind, folder, session, at: now() };
      if (!valid(entry)) return;
      items = [entry, ...load().filter((x) => !(x.kind === kind && x.folder === folder))].slice(0, max);
      save();
    },
    /** 最新的在前；项目文件夹不在了的不列。cwd：项目所在的工作目录（<工作目录>/<工作台文件夹>/<项目>），会话不在了在那儿新开。 */
    list() {
      return load().filter((x) => exists(x.folder)).map((x) => ({ ...x, name: basename(x.folder), cwd: dirname(dirname(x.folder)) }));
    },
  };
}
