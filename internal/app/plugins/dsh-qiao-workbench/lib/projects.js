/**
 * 工作台的项目文件夹（设计稿 §3.2）：放在会话工作目录（Bot 模式是 Bot 的工作目录）下的 `<pack.folder>/<项目名>/`。
 * 文件是唯一的真实来源，这里只管名字和位置，不另存状态。
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { cp, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep, isAbsolute } from "node:path";

import { safeSegment } from "./packs.js";
import { copyTemplate } from "./ui.js";

/** 用户或 Bot 给的项目名换成能做目录名的：去掉分隔符、控制字符和首尾的点与空格，最长 60。空了回 ""。 */
export function cleanName(name) {
  if (typeof name !== "string") return "";
  const cleaned = name
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 60)
    .trim();
  return safeSegment(cleaned) ? cleaned : "";
}

/** 自动建的第一个项目的名字：「我的白板」「我的流水账」（不叫「试用」：用户 12-12，像是以后要收费）。 */
export function firstName(pack) {
  const word = String(pack?.unit || pack?.label || "").trim();
  return word ? `我的${word}` : "";
}

/** 新项目的默认名：未命名 2026-12-10 1705。 */
export function defaultName(now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `未命名 ${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}${p(now.getMinutes())}`;
}

/** 这个工作台在某个工作目录下放项目的根。 */
export function projectsRoot(cwd, pack) {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new Error("这个会话没有工作目录，打不开工作台");
  return join(cwd, pack.folder);
}

/**
 * 根本身不能是符号链接（否则整个根都在工作目录外面，下面的路径看着都「在里面」）。根不存在时不算错。
 * @returns 根存在且是真目录时 true。
 */
export function checkRoot(root) {
  let st;
  try {
    st = lstatSync(root);
  } catch {
    return false;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${root} 是符号链接或不是文件夹，工作台不在这里建项目`);
  return true;
}

/** 根下的项目，最近改过的在前：`[{ name, folder, mtime }]`。根不存在时回 []。符号链接不算（可能指到工作台目录外面）。 */
export function listProjects(root) {
  let names;
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const folder = join(root, name);
    try {
      const st = lstatSync(folder);
      if (st.isDirectory() && !st.isSymbolicLink()) out.push({ name, folder, mtime: st.mtimeMs });
    } catch {}
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** folder 在 root 里面（按真实路径算，防符号链接跑出去）。两个都要已经存在。 */
export function inside(root, folder) {
  const r = realpathSync(root);
  const f = realpathSync(folder);
  const rel = relative(r, f);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * 决定打开哪个项目，需要时建文件夹。
 * - 给了 project：就是它（没有就建）。
 * - fresh 或者根下还没有项目：新建一个（project 没给时用默认名，重名加序号）。
 * - 否则：最近改过的那个。
 * @returns `{ name, folder, created }`。
 */
export function resolveProject({ cwd, pack, project, fresh = false, now = new Date(), sharedBase = null }) {
  if (pack.project === false) return sharedProject(sharedBase, pack);
  const root = projectsRoot(cwd, pack);
  checkRoot(root);
  const asked = project === undefined || project === null || project === "" ? "" : cleanName(project);
  if (project && asked === "") throw new Error(`项目名「${project}」不能用作文件夹名`);
  if (asked === "" && !fresh) {
    const latest = listProjects(root).find((p) => inside(root, p.folder));
    if (latest) return { name: latest.name, folder: latest.folder, created: false };
  }
  let name = asked || defaultName(now);
  if (asked === "") {
    for (let n = 2; existsSync(join(root, name)); n += 1) name = `${defaultName(now)} ${n}`;
  }
  const folder = join(root, name);
  // 先把根建好、确认根不是符号链接、已有的项目文件夹在根里面，再建：被拒时外面不会多出目录。
  if (!existsSync(root)) mkdirSync(root, { recursive: true });
  checkRoot(root);
  const created = !existsSync(folder);
  if (!created) {
    const st = lstatSync(folder);
    if (st.isSymbolicLink() || !st.isDirectory() || !inside(root, folder)) throw new Error(`${folder} 不在 ${root} 里面`);
    return { name, folder, created };
  }
  mkdirSync(folder);
  if (!inside(root, folder)) throw new Error(`${folder} 不在 ${root} 里面`);
  // 包里有 template/ 就把初始文件放进去（lib/ui.js copyTemplate）；复制失败不影响打开。
  if (typeof pack.dir === "string") {
    try {
      copyTemplate(pack.dir, folder);
    } catch {}
  }
  return { name, folder, created };
}

/**
 * 页面要动的那个项目：必须是某个根下面直接的一层文件夹（不是符号链接、按真实路径也在根里面）。
 * @param roots - 这个会话 / Bot 能看到的项目根（自己的 + Bot 在各群里的）。
 * @returns `{ root, folder, name }`；不是这些根里的项目回 null。
 */
export function projectIn(roots, folder) {
  if (typeof folder !== "string" || !isAbsolute(folder)) return null;
  const target = resolve(folder);
  for (const root of roots) {
    if (resolve(dirname(target)) !== resolve(root)) continue;
    // 点开头的（复制时的临时目录、.git）不是项目，列表也不显示。
    if (basename(target).startsWith(".")) return null;
    try {
      if (!checkRoot(root)) return null;
      const st = lstatSync(target);
      if (st.isSymbolicLink() || !st.isDirectory() || !inside(root, target)) return null;
    } catch {
      return null;
    }
    return { root, folder: target, name: basename(target) };
  }
  return null;
}

/**
 * 改名（同一个根里）。名字不能用、重名都抛错（status 400 / 409）；和原来一样就不动。
 * @param move - 真正改名的办法（默认 fs.rename）；剪辑 kind 走 OpenFilm 的接口（它会让开着的页面跟上），回新路径。
 */
export async function renameProject(project, name, move = null) {
  const clean = cleanName(name);
  if (clean === "") throw Object.assign(new Error(`项目名「${name}」不能用作文件夹名`), { status: 400 });
  const to = join(project.root, clean);
  if (to === project.folder) return { name: clean, folder: to };
  // 只差大小写（不区分大小写的盘上是同一个文件夹）照样能改；别的重名不行。
  if (existsSync(to) && clean.toLowerCase() !== project.name.toLowerCase()) throw Object.assign(new Error(`已经有叫「${clean}」的项目了`), { status: 409 });
  const moved = move ? await move(project.folder, clean) : null;
  if (moved === null || moved === undefined) await rename(project.folder, to);
  const folder = moved ?? to;
  // OpenFilm 回的是真实路径（/tmp → /private/tmp 之类）：都按真实路径比。
  const realOf = (p) => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  if (realOf(dirname(folder)) !== realOf(project.root)) throw new Error("改名后的项目不在原来的位置");
  return { name: basename(folder), folder };
}

/**
 * 复制一份放在旁边：「<名字> 副本」，重名加序号。先拷到一个点开头的临时文件夹（列表不显示），拷完再改名。
 * @param skip - (相对路径) => 不拷的（剪辑：项目 id、历史、缓存，照 OpenFilm 自己复制时的规则）。
 */
export async function duplicateProject(project, { skip = () => false, suffix = "副本" } = {}) {
  const base = cleanName(`${project.name} ${suffix}`) || cleanName(suffix);
  const staging = join(project.root, `.copy-${randomUUID()}`);
  try {
    await cp(project.folder, staging, {
      recursive: true,
      verbatimSymlinks: true,
      preserveTimestamps: true,
      filter: (from) => {
        const rel = relative(project.folder, from);
        return rel === "" || !skip(rel.split(sep).join("/"));
      },
    });
    // 同时复制两次可能挑中同一个名字：rename 撞上了（目录已在）就换下一个。
    for (let n = 1; ; n += 1) {
      const name = n === 1 ? base : `${base} ${n}`;
      const folder = join(project.root, name);
      if (existsSync(folder)) continue;
      try {
        renameSync(staging, folder);
        return { name, folder };
      } catch (error) {
        if (error?.code !== "ENOTEMPTY" && error?.code !== "EEXIST" || n > 200) throw error;
      }
    }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * 移到废纸篓（kind 没有自己的办法时用）：macOS 用系统的 trash（15 以后，能「放回原处」），没有就挪进 ~/.Trash；
 * 别的系统不做（Windows 回收站要过 PowerShell，各种盘的规则复杂，剪辑 kind 用 OpenFilm 的）。
 */
export async function trashFallback(folder, { platform = process.platform, run = runFile } = {}) {
  // Windows 还不做：VisualBasic 的 DeleteDirectory（SendToRecycleBin）在文件夹超过回收站容量、回收站关了时会不问就永久删除
  // （复审 61a49643 blocking），要换成带 FOF_WANTNUKEWARNING 的 SHFileOperation 并在真机上测过再开。
  if (platform !== "darwin") throw Object.assign(new Error(platform === "win32" ? "Windows 上还不能从这里删除，请在资源管理器里删" : "这里还不能删除"), { status: 501 });
  if (existsSync("/usr/bin/trash")) {
    await run("/usr/bin/trash", [folder]);
    return;
  }
  const bin = join(homedir(), ".Trash");
  const ext = extname(folder);
  const stem = basename(folder, ext);
  let to = join(bin, basename(folder));
  for (let n = 2; existsSync(to); n += 1) to = join(bin, `${stem} ${n}${ext}`);
  await rename(folder, to);
}

function runFile(cmd, args) {
  return new Promise((ok, fail) => {
    const child = spawn(cmd, args, { stdio: "ignore" });
    child.on("error", fail);
    child.on("exit", (code) => (code === 0 ? ok() : fail(new Error(`${basename(cmd)} 退出码 ${code}`))));
  });
}

/** 在访达 / 资源管理器里显示这个文件夹（选中它）。 */
export function revealCommand(folder, platform = process.platform) {
  if (platform === "darwin") return ["open", ["-R", folder]];
  // explorer 只认 /select,"路径" 这种写法（Node 默认会把整个参数加引号），所以原样传（windowsVerbatimArguments）。
  if (platform === "win32") return ["explorer.exe", [`/select,"${folder.replace(/"/g, "")}"`], { windowsVerbatimArguments: true }];
  return ["xdg-open", [dirname(folder)]];
}

export function reveal(folder, { platform = process.platform, spawnImpl = spawn } = {}) {
  const [cmd, args, extra = {}] = revealCommand(folder, platform);
  const child = spawnImpl(cmd, args, { stdio: "ignore", detached: true, ...extra });
  child.on?.("error", () => {});
  child.unref?.();
}

/**
 * 不分项目的工作台（清单 `"project": false`，比如「手机」：一台电脑一面设备墙）：所有会话、Bot 打开的都是这一个文件夹，
 * `<这个工作区的 DSH_HOME>/qiao-workbench-shared/<id>`（按工作区分，index.js sharedBase），第一次用时建。
 * @param base - `<工作台目录>/shared`（index.js 给）。
 * @returns `{ name, folder, created }`，和 resolveProject 一样。
 */
export function sharedProject(base, pack) {
  if (typeof base !== "string" || !isAbsolute(base)) throw new Error(`「${pack.label}」没有共用文件夹`);
  const folder = join(base, pack.id);
  const created = !existsSync(folder);
  mkdirSync(folder, { recursive: true });
  if (created && typeof pack.dir === "string") {
    try {
      copyTemplate(pack.dir, folder);
    } catch {}
  }
  return { name: pack.label, folder, created };
}
