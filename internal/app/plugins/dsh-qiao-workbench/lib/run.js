/**
 * 运行副本（用户 12-10）：工作台的代码不从装好的地方直接跑，而是每次加载时把**核对过的字节**写一份到
 * `<工作台目录>/run/<进程>-<随机>/` 再从那里 import。kind.js 旁边的脚本（剪辑的 studio-launch.mjs、openfilm-run.mjs、
 * editor-host.js）也在副本里，几小时后才用到时读的还是核对时的内容：装好的那份之后被改了也不影响这次运行。
 * 文件只读（Windows 不设：只读属性会让清理删不掉）；上次运行留下的副本下次启动时清掉。
 *
 * 只用 Node 标准库。
 */
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { sha256 } from "./trust.js";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
};

/** 可写回去（清理前）：目录 700，文件 600。 */
function unlock(path) {
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return;
    chmodSync(path, st.isDirectory() ? 0o700 : 0o600);
    if (st.isDirectory()) for (const name of readdirSync(path)) unlock(join(path, name));
  } catch {}
}

/**
 * @param root - 工作台目录（QIAO_WORKBENCH_DIR）。
 */
export function createRunArea(root, { pid = process.pid, platform = process.platform } = {}) {
  const base = join(root, "run");
  const mine = join(base, `${pid}-${randomBytes(6).toString("hex")}`);

  return {
    dir: mine,
    /**
     * 写一份运行副本。
     * @param key - 副本的文件夹名（`cloud-video-1.0.0`、`user-demo`）。
     * @param files - `[{ path, content: Buffer, mode }]`：核对过的内容（path 已经过 safeBundlePath 或同等检查）。
     * @returns 副本目录。
     */
    put(key, files) {
      mkdirSync(mine, { recursive: true, mode: 0o700 });
      const dir = join(mine, key);
      unlock(dir);
      rmSync(dir, { recursive: true, force: true });
      for (const f of files) {
        const target = join(dir, ...f.path.split("/"));
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        writeFileSync(target, f.content);
        if (platform !== "win32") chmodSync(target, f.mode & 0o111 ? 0o555 : 0o444);
      }
      return dir;
    },
    /** 清掉不在运行的进程留下的副本。 */
    sweep() {
      let names = [];
      try {
        names = readdirSync(base);
      } catch {
        return;
      }
      for (const name of names) {
        const owner = Number.parseInt(name, 10);
        // 自己这个进程的（包括自己的）、还活着的进程的：留着。
        if (owner === pid || (Number.isInteger(owner) && alive(owner))) continue;
        unlock(join(base, name));
        rmSync(join(base, name), { recursive: true, force: true });
      }
    },
    /** 退出时删掉自己的。 */
    dispose() {
      unlock(mine);
      rmSync(mine, { recursive: true, force: true });
    },
  };
}

/**
 * 读一个文件夹里的全部文件（拒绝符号链接和特殊文件），算指纹：sha256(每个文件「路径 + 0 + 内容的 sha256」按路径排序连起来)。
 * 读出来的字节就是之后写运行副本用的（算指纹和写副本之间不再读盘）。
 * @returns `{ fingerprint, files: [{ path, content, mode }] }`。
 */
export function readFolder(dir, { maxFiles = 500, maxBytes = 50 * 1024 * 1024 } = {}) {
  const files = [];
  let total = 0;
  const walk = (at, rel) => {
    for (const name of readdirSync(at).sort()) {
      if (name === ".DS_Store") continue;
      const full = join(at, name);
      const childRel = rel === "" ? name : `${rel}/${name}`;
      const st = lstatSync(full);
      if (st.isSymbolicLink()) throw new Error(`${childRel} 是符号链接`);
      if (st.isDirectory()) walk(full, childRel);
      else if (st.isFile()) {
        const content = readFileSync(full);
        total += content.length;
        if (files.length >= maxFiles || total > maxBytes) throw new Error("工作台文件太多或太大");
        files.push({ path: childRel, content, mode: st.mode & 0o111 ? 0o755 : 0o644 });
      } else throw new Error(`${childRel} 不是普通文件`);
    }
  };
  if (lstatSync(dir).isSymbolicLink()) throw new Error("工作台文件夹是符号链接");
  walk(dir, "");
  const hash = sha256(Buffer.concat(files.map((f) => Buffer.from(`${f.path}\0${sha256(f.content).toString("hex")}\n`))));
  return { fingerprint: hash.toString("hex"), files };
}
