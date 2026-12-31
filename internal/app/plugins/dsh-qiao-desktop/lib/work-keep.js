/**
 * work-keep.js — 小巧改一份文件之前先留一份原件，「撤回改动」由宿主放回去，不经过模型（用户 12-23）。
 * 每个文件留最近 KEEP_COPIES 份、KEEP_MS，超过 KEEP_MAX_BYTES 的不留。放在插件自己的目录里，名字里不带文件名。
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export const KEEP_COPIES = 5;
export const KEEP_MS = 7 * 24 * 60 * 60_000;
export const MISSING = "missing";
export const KEEP_MAX_BYTES = 200 * 1024 * 1024;

const hashOf = (path) => new Promise((resolve, reject) => {
  const h = createHash("sha256");
  createReadStream(path).on("data", (d) => h.update(d)).on("error", reject).on("end", () => resolve(h.digest("hex")));
});

export function createWorkKeep({ dir, now = Date.now, maxBytes = KEEP_MAX_BYTES }) {
  const folderOf = (path) => join(dir, createHash("sha256").update(path).digest("hex").slice(0, 32));
  const drop = async (folder) => {
    const names = (await readdir(folder).catch(() => [])).filter((n) => /^\d+-/.test(n)).sort((a, b) => parseInt(b, 10) - parseInt(a, 10));
    for (const [i, n] of names.entries()) if (i >= KEEP_COPIES || now() - parseInt(n, 10) > KEEP_MS) await rm(join(folder, n), { force: true });
    if (!names.some((n, i) => i < KEEP_COPIES && now() - parseInt(n, 10) <= KEEP_MS)) await rm(folder, { recursive: true, force: true });
  };
  return {
    /** 留一份：`{ path, copy, hash }`；太大回 `{ path, big: true }`；文件不在就抛。 */
    async take(path) {
      const s = await stat(path);
      if (!s.isFile()) throw Object.assign(new Error("not a file"), { code: "ENOENT" });
      if (s.size > maxBytes) return { path, big: true };
      const folder = folderOf(path);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const copy = join(folder, `${now()}-${randomUUID().slice(0, 8)}`);
      await copyFile(path, copy);
      const hash = await hashOf(copy);
      await drop(folder);
      return { path, copy, hash };
    },
    /** 她改完时文件的样子；和原件一样（没动这份）回 null，不在了（改名、删了）回 MISSING。 */
    async after(kept) {
      const hash = await hashOf(kept.path).catch((error) => (error?.code === "ENOENT" ? MISSING : null));
      return hash === kept.hash ? null : hash;
    },
    /** 这份不用了（她还没开始、文件又变过，另留了一份新的）。 */
    async forget(kept) {
      if (kept?.copy) await rm(kept.copy, { force: true });
    },
    /** 放回原件："done"；她改完以后又变过了 "changed"（force 照放，现在这份也留着）；原件没了 "gone"。 */
    async undo(kept, { force = false } = {}) {
      if (!kept?.copy || !(await stat(kept.copy).catch(() => null))) return "gone";
      const current = await hashOf(kept.path).catch((error) => (error?.code === "ENOENT" ? MISSING : null));
      if (current === kept.hash) return "done";
      if (!force && current !== kept.after) return "changed";
      // 先放到同一个文件夹再换过去：中途断了，原来那份还是完整的
      const temp = join(dirname(kept.path), `.${basename(kept.path)}.${randomUUID().slice(0, 8)}.tmp`);
      try {
        await copyFile(kept.copy, temp);
        if ((await hashOf(temp)) !== kept.hash) return "gone";
        if (current !== MISSING) await this.take(kept.path);
        await rename(temp, kept.path);
      } finally {
        await rm(temp, { force: true });
      }
      return "done";
    },
    /** 过期的收掉（起来时一次）。 */
    async sweep() {
      for (const n of await readdir(dir).catch(() => [])) if (/^[0-9a-f]{32}$/.test(n)) await drop(join(dir, n));
    },
  };
}
