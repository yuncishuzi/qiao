// 解法包记下来下次用的（核对回话里的 keep，scripts/desktop/solver-packs）：按解法、应用、窗口标题的摘要存，下次同一个界面带回去（prior）。
// 只收几个数字和是非，不存图、位置、内容、窗口名。用户 12-23：先动手试，试出来的留着下次用。
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { digest } from "./selection-plan.js";

const MAX = 64;
const valid = (k) => Boolean(k && typeof k === "object" && !Array.isArray(k)) && Object.keys(k).length > 0 && Object.keys(k).length <= 6 &&
  Object.entries(k).every(([n, v]) => /^[a-z][a-zA-Z]{0,15}$/.test(n) && (typeof v === "boolean" || (Number.isInteger(v) && Math.abs(v) <= 10000)));

export function solverPriors(file) {
  let tail = Promise.resolve();
  // 文件坏了当没记过：记的只是省事用的，丢了再学一遍。
  const load = async () => {
    try {
      const rows = JSON.parse(await readFile(file, "utf8"));
      return Array.isArray(rows) ? rows.filter((r) => /^[a-f0-9]{64}$/.test(r?.key) && valid(r.keep)).slice(0, MAX) : [];
    } catch { return []; }
  };
  return (solver, app, title, privateMode = () => true) => {
    const key = digest([solver, app, title]);
    return {
      async read() {
        if (privateMode()) return null;
        await tail;
        return (await load()).find((r) => r.key === key)?.keep ?? null;
      },
      save(keep) {
        const op = tail.then(async () => {
          if (privateMode() || !valid(keep)) return;
          const old = await load();
          if (JSON.stringify(old.find((r) => r.key === key)?.keep) === JSON.stringify(keep)) return;
          await mkdir(dirname(file), { recursive: true, mode: 0o700 });
          const temp = `${file}.${randomUUID()}`;
          try {
            await writeFile(temp, JSON.stringify([{ key, keep }, ...old.filter((r) => r.key !== key)].slice(0, MAX)), { flag: "wx", mode: 0o600 });
            await rename(temp, file);
          } finally { await rm(temp, { force: true }); }
        });
        tail = op.catch(() => {});
        return op.catch(() => {});
      },
    };
  };
}
