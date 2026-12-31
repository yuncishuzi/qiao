/**
 * 电脑操作进行中（这一轮用过 desktop）不翻宿主自己的实现（12-20：实时程序被拒后，大模型用 bash、grep 工具
 * 翻应用目录、应用支持目录下的插件和运行时、工作区之外的源码副本，找了几分钟实现，用户中止）。
 * 原来的拦截（interaction-hints.js recoveryGate）只在操作策略卡住之后、按路径里的字认；这里按路径结构判断，覆盖 bash 和读文件、搜索类工具。
 * 不是安全边界：挡住最自然的那几种写法，不误伤正常读文件。
 * - 受保护的目录：这个插件自己的目录、运行时目录（node 往上第一个有 node_modules 和 package.json 的，和它旁边同名带后缀的旧版本）。
 *   里面的不读不搜；运行时自己的 node 可执行文件放行（没装 node 的机器靠它先跑一次程序）。
 *   别的插件（技能的参考资料、脚本）照常读、照常跑（复审 12-20：原来整个插件目录都拦，误伤技能）。
 * - 搜索的起点（grep、glob 这类工具的路径；bash 里有搜索、列目录的命令时它的路径）是受保护目录的上层、严格在家目录下面的，也拦；
 *   家目录本身、根目录起搜放行（用户让找自己的文件）。
 * - 源码副本：路径本身或它的某一层上面，有这个插件的源码（按仓库里的结构 internal/app/plugins/<插件名>/lib/live.js）；
 *   搜索的起点下一层有源码副本或装好的这个插件也算。会话的工作区里面的不拦（用户本来就在改这些代码时）。
 * 路径统一成正斜杠比（Windows 的盘符、反斜杠同样判断，不分大小写）；相对路径是工作区里的，不拦。
 */
import { posix } from "node:path";

const { basename, dirname, join, normalize } = posix;

export const SOURCE_REASON = "电脑操作进行中，不翻本机的安装目录、运行时和源码：这里找不到界面上的答案。实时程序的写法用 desktop {\"op\":\"solvers\",\"query\":\"live\"} 看；被拒的原因在结果里，照着改。界面上的事在当前窗口里核对。";

/** 读文件、搜索类工具的名字（dsh 和常见的写法）。 */
const READ_TOOLS = /^(read|read_file|read_image|view|cat)$/i;
const SEARCH_TOOLS = /^(grep|glob|list|ls|list_dir|find|search)$/i;
const SHELL_TOOLS = /^(bash|shell|exec|run_command|powershell)$/i;
/** shell 里搜索、列目录的命令（命令名，按词比）：有它们时命令里的路径算搜索的起点。 */
const SEARCH_CMDS = new Set(["find", "grep", "egrep", "fgrep", "rg", "ag", "ack", "fd", "ls", "tree", "du", "locate", "mdfind", "dir", "gci", "get-childitem", "select-string", "findstr", "where"]);

/** 路径统一成正斜杠；Windows 盘符路径不分大小写。不是绝对路径回 null。 */
export function normPath(p) {
  let s = String(p ?? "");
  if (/^[A-Za-z]:[\\/]/.test(s)) s = s.replace(/\\/g, "/").toLowerCase();
  if (!s.startsWith("/") && !/^[a-z]:\//.test(s)) return null;
  s = normalize(s);
  if (s.length > 1 && s.endsWith("/") && !/^[a-z]:\/$/.test(s)) s = s.slice(0, -1);
  return s;
}
const isTop = (p) => p === "/" || /^[a-z]:\/$/.test(p);
const up = (p) => (isTop(p) ? p : /^[a-z]:\/[^/]+$/.test(p) ? p.slice(0, 3) : dirname(p));
const inside = (p, root) => p === root || p.startsWith(root.endsWith("/") ? root : root + "/");

/** 通配之前的那一段（/a/b/*.js → /a/b）。 */
function fixed(p) {
  const i = p.search(/[*?[{]/);
  if (i < 0) return p;
  const head = p.slice(0, i);
  return head.endsWith("/") ? (head.length > 1 && !/^[a-z]:\/$/.test(head) ? head.slice(0, -1) : head) : up(head);
}

/** 家目录的几种写法（~、$HOME、${HOME}、%USERPROFILE%、$env:USERPROFILE）换成家目录。 */
const expand = (w, home) => w.replace(/^(?:~|\$\{?HOME\}?|%USERPROFILE%|\$env:USERPROFILE)(?=[\\/]|$)/i, home);
const ABS = /^(?:\/|[A-Za-z]:[\\/])/;

/**
 * 一段 shell 命令里的路径（绝对路径、家目录开头的）。引号里的整段算一个；引号里不是路径的（bash -c "…"、python -c "…"）再扫一遍找里面的路径。
 * 赋值（PY=/x/y）、选项（--path=/x）的值也算。
 */
export function shellPaths(command, home) {
  // 反斜杠转义的空格（Application\ Support）先换成占位，切完再换回来。
  const s = String(command ?? "").replace(/\\ /g, "\u0000");
  const out = [];
  const add = (w) => {
    let v = expand(w, home);
    const eq = v.match(/^[A-Za-z_-][\w-]*=(.*)$/);
    if (eq) v = expand(eq[1], home);
    if (ABS.test(v)) out.push(v);
    return ABS.test(v);
  };
  for (const m of s.matchAll(/"([^"]*)"|'([^']*)'|([^\s"';|&<>()`]+)/g)) {
    const w = (m[1] ?? m[2] ?? m[3] ?? "").replace(/\u0000/g, " ");
    if (add(w) || m[3] !== undefined) continue;
    // 里面再套的引号（'…'、"…"）整段算一个，别的按空白切。
    for (const x of w.matchAll(/'([^']*)'|"([^"]*)"|(?:^|[\s=:,(\[{])((?:~|\$\{?HOME\}?|%USERPROFILE%|\$env:USERPROFILE|[A-Za-z]:[\\/]|\/)[^\s'",;)\]}]*)/gi)) add(x[1] ?? x[2] ?? x[3]);
  }
  return out;
}

/** shell 命令里有没有搜索、列目录的命令（按词比命令名，引号里的也算）。 */
export function searchesIn(command) {
  for (const w of String(command ?? "").split(/[\s"'`;|&()<>{}$=]+/)) {
    const name = w.split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, "");
    if (SEARCH_CMDS.has(name)) return true;
  }
  return false;
}

/**
 * @param o.pluginDir - 这个插件的目录
 * @param o.execPath - 运行时的 node（process.execPath）
 * @param o.home - 家目录
 * @param o.fs - `{ exists(path) → Promise<bool>, list(dir) → Promise<string[]> }`（测试换成假的）
 */
export function createSourceGate({ pluginDir, execPath, home: rawHome, fs }) {
  const self = normPath(pluginDir);
  const exec = normPath(execPath);
  const home = normPath(rawHome) ?? "/";
  const name = basename(self ?? "");
  const repoMarker = join("internal", "app", "plugins", name, "lib", "live.js");
  const installMarker = join("plugins", name, "lib", "live.js");
  const cache = new Map();
  const has = (p) => {
    const hit = cache.get(p);
    if (hit && Date.now() - hit.at < 60_000) return hit.v;
    const v = fs.exists(p).catch(() => false);
    cache.set(p, { v, at: Date.now() });
    if (cache.size > 2000) cache.delete(cache.keys().next().value);
    return v;
  };
  const deep = (p) => p.split("/").filter(Boolean).length >= 3;
  let roots = null;
  const rootsOf = async () => {
    if (roots) return roots;
    const list = self ? [self] : [];
    let runtime = null;
    for (let d = exec ? up(exec) : null; d && !isTop(d); d = up(d)) {
      if (d === home || !deep(d)) break;
      if ((await has(join(d, "node_modules"))) && (await has(join(d, "package.json")))) { runtime = d; break; }
    }
    if (runtime) {
      list.push(runtime);
      // 同一层里同名带后缀的旧版本（运行时.prev 这类）。
      const names = await fs.list(up(runtime)).catch(() => []);
      const win = /^[a-z]:\//.test(runtime);
      for (const raw of names) {
        const n = win ? raw.toLowerCase() : raw;
        if (n.startsWith(basename(runtime) + ".")) list.push(join(up(runtime), n));
      }
    }
    roots = list.filter((r) => deep(r) && r !== home);
    return roots;
  };
  /** 路径本身或上面某一层是源码副本。 */
  const inRepo = async (p) => {
    for (let d = p; ; d = up(d)) {
      if (await has(join(d, repoMarker))) return true;
      if (isTop(d)) return false;
    }
  };
  /** 下一层有源码副本或装好的这个插件。 */
  const repoBelow = async (p) => {
    const names = await fs.list(p).catch(() => []);
    for (const n of names.slice(0, 300)) {
      const c = join(p, n);
      if ((await has(join(c, repoMarker))) || (await has(join(c, installMarker)))) return true;
    }
    return false;
  };
  /**
   * @param tool - 工具名；args - 工具参数；workspace - 会话的工作区（可没有）
   * @returns 拒绝的理由，或 null（放行）
   */
  return async function check(tool, args, { workspace = null } = {}) {
    const t = String(tool ?? "");
    const shell = SHELL_TOOLS.test(t), search = SEARCH_TOOLS.test(t), read = READ_TOOLS.test(t);
    if (!shell && !search && !read) return null;
    let raws;
    let searching = search;
    if (shell) {
      const cmd = typeof args?.command === "string" ? args.command : typeof args?.cmd === "string" ? args.cmd : "";
      raws = shellPaths(cmd, rawHome);
      searching = searchesIn(cmd);
    } else {
      // grep 的 pattern 是要找的字，不是路径；glob 的 pattern 是路径。
      const keys = ["file_path", "filePath", "path", "dir", "directory", ...(/^glob$/i.test(t) ? ["pattern"] : [])];
      raws = keys.map((k) => args?.[k]).filter((v) => typeof v === "string").map((v) => expand(v, rawHome));
    }
    if (!raws.length) return null;
    const protectedRoots = await rootsOf();
    const ws = normPath(workspace);
    for (const raw of raws.slice(0, 20)) {
      const n = normPath(raw);
      if (!n) continue;
      const p = fixed(n);
      if (exec && p === exec) continue;
      if (protectedRoots.some((r) => inside(p, r))) return SOURCE_REASON;
      // 搜索的起点是受保护目录的上层、而且严格在家目录下面（~/Library 这几层）。家目录本身、根目录起搜放行：
      // 用户这一轮让找自己的文件很常见，这道拦截不是安全边界，日常可用优先（12-20）。
      if (searching && p !== home && inside(p, home) && protectedRoots.some((r) => inside(r, p))) return SOURCE_REASON;
      if (ws && inside(p, ws)) continue;
      if (await inRepo(p)) return SOURCE_REASON;
      if (searching && !isTop(p) && p !== home && (await repoBelow(p))) return SOURCE_REASON;
    }
    return null;
  };
}
