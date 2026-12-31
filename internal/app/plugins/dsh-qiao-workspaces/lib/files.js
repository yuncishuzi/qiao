// 「@」提关联文件夹里的文件：dsh 的 @ 只搜会话的工作目录。按名字（含相对路径）找关联文件夹里的文件和文件夹，
// 每个文件夹的列表缓存 TTL_MS，最多走 MAX_ENTRIES 项；跳过的目录同 dsh 的文件搜索。
import { readdir } from "node:fs/promises";
import { basename, join, relative, sep } from "node:path";

export const TTL_MS = 30_000;
export const MAX_ENTRIES = 20_000;
export const MAX_RESULTS = 20;
export const EXCLUDED = new Set([".git", "node_modules", ".hg", ".svn", "dist", "build", ".next", ".cache", "__pycache__", ".venv", "venv", "target", ".DS_Store"]);

async function walk(root, maxEntries) {
  const out = [];
  const queue = [root];
  while (queue.length && out.length < maxEntries) {
    const dir = queue.shift();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (EXCLUDED.has(entry.name)) continue;
      const path = join(dir, entry.name);
      const kind = entry.isDirectory() ? "directory" : entry.isFile() ? "file" : undefined;
      if (kind === undefined) continue;
      out.push({ path, rel: relative(root, path).split(sep).join("/"), kind });
      if (kind === "directory") queue.push(path);
      if (out.length >= maxEntries) break;
    }
  }
  return out;
}

export function createFileSearch({ ttl = TTL_MS, maxEntries = MAX_ENTRIES, now = Date.now } = {}) {
  /** folder → { at, list: Promise } */
  const lists = new Map();
  const listOf = (folder) => {
    const hit = lists.get(folder);
    if (hit && now() - hit.at < ttl) return hit.list;
    const list = walk(folder, maxEntries);
    lists.set(folder, { at: now(), list });
    return list;
  };
  /**
   * @returns {Promise<{ path: string, folder: string, rel: string, kind: "file" | "directory" }[]>} 名字以 query 开头的在前，其次名字含有，再次相对路径含有。
   */
  return async function search(folders, query, limit = MAX_RESULTS) {
    const needle = String(query ?? "").trim().toLowerCase().replaceAll("\\", "/");
    if (!needle) return [];
    const scored = [];
    for (const folder of folders) {
      const top = basename(folder);
      for (const entry of await listOf(folder)) {
        const name = entry.rel.slice(entry.rel.lastIndexOf("/") + 1).toLowerCase();
        const full = `${top}/${entry.rel}`.toLowerCase();
        const score = name.startsWith(needle) ? 0 : name.includes(needle) ? 1 : full.includes(needle) ? 2 : -1;
        if (score >= 0) scored.push({ score, depth: entry.rel.split("/").length, ...entry, folder });
      }
    }
    scored.sort((a, b) => a.score - b.score || (a.kind === b.kind ? 0 : a.kind === "file" ? -1 : 1) || a.depth - b.depth || a.rel.localeCompare(b.rel));
    return scored.slice(0, limit).map(({ path, folder, rel, kind }) => ({ path, folder, rel, kind }));
  };
}
