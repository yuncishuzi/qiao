/**
 * 工作台的开关和「Qiao 自带」标记（用户 12-11：扩展里自带的几个写成了「自己做的」，而且没法启用关闭）。
 *
 * - 关掉的：记在 <工作台根>/disabled.json（{ disabled: [id…] }）。关掉的不在右栏列表、Bot / Agent 看不到它的工具和技能、
 *   打不开；文件和数据都在，打开开关就回来。
 * - 自带示例：lib/examples.js 放进去过的 id（examples.json 的 seeded）。用户「编辑」改过的也还算自带。
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ID = /^[a-z][a-z0-9-]*$/;

export function createToggles({ root, examplesFile = join(root, "examples.json") }) {
  const file = join(root, "disabled.json");
  const readList = (path, key) => {
    try {
      const data = JSON.parse(readFileSync(path, "utf8"));
      return new Set(Array.isArray(data?.[key]) ? data[key].filter((id) => typeof id === "string" && ID.test(id)) : []);
    } catch {
      return new Set();
    }
  };
  let disabled = readList(file, "disabled");
  return {
    isDisabled: (id) => disabled.has(id),
    disabledIds: () => [...disabled],
    /** 打开（on）/ 关掉一个工作台。回现在是不是关着。 */
    set(id, on) {
      if (typeof id !== "string" || !ID.test(id)) throw Object.assign(new Error(`不认识的工作台「${id}」`), { status: 400 });
      const next = new Set(disabled);
      if (on) next.delete(id);
      else next.add(id);
      writeFileSync(`${file}.tmp`, `${JSON.stringify({ disabled: [...next] }, null, 2)}\n`);
      renameSync(`${file}.tmp`, file);
      disabled = next;
      return disabled.has(id);
    },
    /** 是不是 Qiao 放进去的自带示例。 */
    isExample: (id) => readList(examplesFile, "seeded").has(id),
  };
}
