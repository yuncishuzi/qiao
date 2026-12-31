// 关联文件夹自己的 AGENTS.md：dsh 的 agent-instructions 只从会话的工作目录往上找，关联文件夹里的看不到。
// 这里读每个关联文件夹根目录下的说明文件（同 dsh 的候选：AGENTS.md / CLAUDE.md 取第一个有的，AGENTS.local.md /
// CLAUDE.local.md 也取第一个），所有关联文件夹合计 MAX_BYTES（同原来 multi-root 插件的 64KB），超出的整份不放并说一句；
// 渲染同 dsh（Instructions from: <路径>）。按文件的修改时间和大小缓存，改了下一轮就是新的。只读根目录那一层：
// 子目录里的 AGENTS.md 不跟（原插件按碰过的路径往下找，那套要跟踪每次工具调用，先不做）。
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const CANDIDATES = [["AGENTS.md", "CLAUDE.md"], ["AGENTS.local.md", "CLAUDE.local.md"]];
export const MAX_BYTES = 64 * 1024;

export const INTRO = "The following instructions come from the project's linked folders. Each applies to work inside its own folder. More specific instructions take precedence over broader ones. They do not override system, developer, or direct user instructions.";

export function createInstructionReader({ maxBytes = MAX_BYTES } = {}) {
  /** path → { key, text } */
  const cache = new Map();
  const read = (path) => {
    let info;
    try {
      info = statSync(path);
    } catch {
      cache.delete(path);
      return undefined;
    }
    if (!info.isFile()) return undefined;
    const key = `${info.mtimeMs}:${info.size}`;
    const hit = cache.get(path);
    if (hit?.key === key) return hit.text;
    let text;
    try {
      text = info.size > maxBytes ? null : readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
    cache.set(path, { key, text });
    return text;
  };

  /** 这些关联文件夹的说明，渲染好的一段；一个都没有时空字符串。 */
  return function render(folders) {
    const parts = [];
    const skipped = [];
    let used = 0;
    for (const folder of folders) {
      for (const names of CANDIDATES) {
        for (const name of names) {
          const path = join(folder, name);
          const text = read(path);
          if (text === undefined) continue;
          const bytes = text === null ? Infinity : Buffer.byteLength(text, "utf8");
          if (text === null || used + bytes > maxBytes) skipped.push(path);
          else if (text.trim() !== "") {
            parts.push(`Instructions from: ${path}\n\n${text.trim()}`);
            used += bytes;
          }
          break;
        }
      }
    }
    if (!parts.length && !skipped.length) return "";
    const tail = skipped.length ? [`Omitted to fit the byte budget (read them yourself when relevant): ${skipped.join(", ")}`] : [];
    return [INTRO, ...parts, ...tail].join("\n\n");
  };
}
