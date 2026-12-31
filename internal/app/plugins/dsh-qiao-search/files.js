/**
 * 项目文件：对每个项目目录跑 dsh 自带的 ripgrep `rg --files`（遵守 .gitignore），列表按项目缓存 CACHE_MS，
 * 不是 git 仓库的项目也照 .gitignore（--no-require-git）。单个项目最多 MAX_FILES 个文件，多的截掉。只按文件名匹配，不区分大小写。
 *
 * rg 用 dsh `@deepseek-ai/dsh-util-ripgrep` 找的同一个：单文件运行时旁边的 `<node>-rg`，否则 dsh 的
 * node_modules 里 `@vscode/ripgrep-<平台>-<架构>/bin/rg`。本插件用绝对路径加载，按 dsh 的 bin.js 所在位置去找。
 */
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, parse, sep } from "node:path";
import { baseName, normalizeQuery, FILE_LIMIT } from "./core.js";

export const CACHE_MS = 60_000;
export const MAX_FILES = 50_000;
export const LIST_TIMEOUT_MS = 15_000;

const VCS = [".git", ".svn", ".hg", ".bzr", ".jj", ".sl"];

let rgPath;
/** dsh 打包的 rg，找不到时 null。 */
export function resolveRg(env = { execPath: process.execPath, argv: process.argv, platform: process.platform, arch: process.arch, pkg: "pkg" in process }) {
  if (rgPath !== undefined) return rgPath;
  const name = env.platform === "win32" ? "rg.exe" : "rg";
  const exe = parse(env.execPath);
  const candidates = [env.platform === "win32" ? join(exe.dir, `${exe.name}-rg.exe`) : `${env.execPath}-rg`];
  const pkg = `@vscode/ripgrep-${env.platform}-${env.arch}/bin/${name}`;
  for (const from of [env.argv?.[1], join(exe.dir, "node_modules", "noop.js")]) {
    if (typeof from !== "string" || from === "") continue;
    try {
      candidates.push(createRequire(from).resolve(pkg));
    } catch {
      // 不在这里
    }
  }
  rgPath = candidates.find((path) => {
    try {
      return existsSync(path) && statSync(path).isFile();
    } catch {
      return false;
    }
  }) ?? null;
  return rgPath;
}

/** `rg --files` 列一个目录，最多 max 个，返回绝对路径和是否截断。 */
export function listFiles(rg, root, { max = MAX_FILES, timeoutMs = LIST_TIMEOUT_MS, spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    // --no-require-git：项目不是 git 仓库时 .gitignore 也算数（Qiao 的项目多半是普通文件夹）。
    const args = ["--no-config", "--files", "--null", "--no-require-git", ...VCS.map((name) => `--glob=!${name}`)];
    let child;
    try {
      child = spawnImpl(rg, args, { cwd: root, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch {
      resolve({ files: [], truncated: false });
      return;
    }
    const files = [];
    let pending = "";
    let truncated = false;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ files, truncated });
    };
    const timer = setTimeout(() => {
      truncated = true;
      child.kill();
      finish();
    }, timeoutMs);
    timer.unref?.();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (done) return;
      pending += chunk;
      let end;
      while ((end = pending.indexOf("\0")) !== -1) {
        const rel = pending.slice(0, end);
        pending = pending.slice(end + 1);
        if (files.length >= max) {
          truncated = true;
          child.kill();
          finish();
          return;
        }
        files.push(join(root, rel.split("/").join(sep)));
      }
    });
    child.once("error", finish);
    child.once("close", finish);
  });
}

/**
 * 项目文件搜索。
 * @param deps.roots - () => 项目目录数组（warm、search 也可以各自传）。
 * @param deps.list - (root) => Promise<{ files }>，默认用 rg。
 */
export function createProjectFiles({ roots: defaultRoots = () => [], list, now = () => Date.now(), cacheMs = CACHE_MS }) {
  const cache = new Map(); // root → { at, files, pending }
  const load = (root) => {
    const hit = cache.get(root);
    if (hit !== undefined && (hit.pending !== null || now() - hit.at < cacheMs)) return hit.pending ?? Promise.resolve(hit.files);
    const entry = { at: now(), files: hit?.files ?? [], pending: null };
    entry.pending = Promise.resolve().then(() => list(root)).then((result) => result.files.map((path) => ({ path, name: baseName(path), lower: baseName(path).toLowerCase(), root })), () => []).then((files) => {
      entry.files = files;
      entry.at = now();
      entry.pending = null;
      return files;
    });
    cache.set(root, entry);
    return entry.pending;
  };
  return {
    /** 先列好（第一次打开面板时），不等。 */
    warm(roots = defaultRoots) {
      for (const root of roots()) void load(root);
    },
    /**
     * 只查已经列好的；还在列的项目不等（`loading: true`），最多等 waitMs 毫秒。
     * @returns `{ files, loading }`。
     */
    async search(rawQ, limit = FILE_LIMIT, waitMs = 0, roots = defaultRoots) {
      const q = normalizeQuery(rawQ).toLowerCase();
      const list = roots();
      const pending = list.map(load);
      if (waitMs > 0) await Promise.race([Promise.all(pending), new Promise((resolve) => setTimeout(resolve, waitMs).unref?.())]);
      const loading = list.some((root) => cache.get(root)?.pending != null);
      if (q === "") return { files: [], loading };
      const out = [];
      for (const root of list) {
        for (const file of cache.get(root)?.files ?? []) {
          if (!file.lower.includes(q)) continue;
          out.push({ path: file.path, name: file.name, root: file.root });
          if (out.length >= limit) return { files: out, loading };
        }
      }
      return { files: out, loading };
    },
  };
}
