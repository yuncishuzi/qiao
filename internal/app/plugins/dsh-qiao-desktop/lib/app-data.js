/**
 * 快捷输入的会话不翻别的应用自己存的文件（用户 12-22：问界面上的一张图写了什么，模型截不到画面，就去翻聊天软件的数据目录）。
 * 家目录资源库里的 Containers、Group Containers、Application Support 一律不读、不写、不搜，两种例外：
 * - 用户说的话里写了路径（拖进来的文件也是路径）：那个路径和它下面的；写的就是资源库或这三个之一，只能列目录、看大小；
 * - 小巧自己的数据目录（会话的工作区、技能都在里面，own）。
 * 按路径结构判断，不看是哪个应用、不看话里的意思。先把路径里的转义、引号、拼接去掉再找「Library / 这三个之一」，
 * 所以 cd ~ 以后的相对路径、写在 python 里的路径也算；从资源库那一层往下搜、cd 进去也算。
 * 不是安全边界：先写成脚本再跑、经软链接绕过去的认不出。家目录往下搜放行（用户常让找自己的文件）。
 */
import { posix } from "node:path";
import { searchesIn } from "./source-gate.js";

export const APP_DATA_REASON = "没做：这是别的应用自己存的文件，不翻。要看应用里的东西用 desktop 看它的界面；界面上看不到、画面截不到的，就直接告诉用户看不到，不要换别的办法找。用户要的是应用里收到的、存着的文件：在它的界面上另存或拖到桌面再用，做不到就请用户把文件拖进来或说出路径。用户说了具体路径的才能读写。";

const PARTS = ["containers", "group containers", "application support"];
const SHELL = /^(bash|shell|exec|run_command|pwsh|powershell)$/i;
/** 参数里放路径的键（别的键是要找的字、要写的内容，不看）。 */
const PATH_KEYS = ["file_path", "filePath", "path", "paths", "dir", "directory", "cwd", "workdir", "glob", "include"];

/** 一段通配（Contain*、{Containers,Caches}）能不能是 name；没有通配就是比相等。 */
function globHits(seg, name) {
  if (!/[*?[{]/.test(seg)) return seg === name;
  if (/[[{]/.test(seg)) return true; // 括号写法不细算：当它能是
  const re = seg.replace(/[.+^$()|\\\]}]/g, "\\$&").replace(/\*+/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${re}$`).test(name);
}

/** 比路径用的写法：小写、反斜杠转义的空格和引号还原（套了几层的也算）、连着的斜杠并成一个。 */
const plain = (s) => String(s ?? "").replace(/\\+([ "'])/g, "$1").replace(/\\\\/g, "/").replace(/\/{2,}/g, "/").toLowerCase();
/** 用户说的话：从访达、浏览器拷来的 file://…%20… 也是路径。 */
const spokenPlain = (s) => plain(String(s ?? "").replace(/(?:%[0-9a-f]{2})+/gi, (x) => { try { return decodeURIComponent(x); } catch { return x; } }));
const tidy = (rest) => posix.normalize(`/${rest}`).replace(/(.)\/$/, "$1").replace(/^\/$/, "");

const HOME = "(?:~[\\w.-]*|\\$\\{?home\\}?|(?:/system/volumes/data)?/users/[^/\\s\"']+)";
const HOME_BEFORE = new RegExp(`(?:^|[^a-z0-9_.\\-/~}])${HOME}["']?$`);
/** cd 到家目录（光写 cd 也是）：后面写的相对路径从家目录起。 */
const CD_HOME = new RegExp(`(?:^|[;&|(\\n])\\s*(?:cd|pushd)(?:\\s+["']?${HOME}["']?/?)?["']?\\s*(?=[;&|)\\n]|$)`);
/** 别处写到了家目录本身（python 里先取家目录再接相对路径）。 */
const HOME_ALONE = new RegExp(`(?:^|[^a-z0-9_.\\-/~}])${HOME}["']?/?(?=["'\\s;|&)\\]]|$)|\\bhome(?:dir)?\\(\\)|\\b(?:environ|getenv|env)(?:\\.get)?[.["'(:]{1,3}home\\b`);

/**
 * 写在 at 的这个 library 在哪：home 家目录下、root 根目录下、maybe 前面是变量或算出来的（说不准）、
 * loose 前面没有路径（相对路径，或者拼接的一段）、out 在别的目录下或者网址里。
 */
function placeOf(s, at) {
  const before = s.slice(Math.max(0, at - 300), at); // 只看紧挨着的一截：整段反复切，很长的命令会卡
  if (!/\/["']?$/.test(before)) return "loose";
  const b = before.replace(/\/["']?$/, "");
  if (HOME_BEFORE.test(b)) return "home";
  if (/(?:^|[\s"'`;|&<>=(,:\[]|[^\x00-\x7f])$/.test(b)) return "root";
  if (/(?:^|[\s"'`;|&<>=(,])\.$/.test(b)) return "loose";
  if (/(?:[)}*]|\$\w+|\.\.)["']?$/.test(b)) return "maybe";
  return "out";
}

const LIBRARY = /(?<![\p{L}\p{N}_-])library(?=["'\s)/;|&])/gu;

/**
 * 一段字里提到的这三个目录：`[[整截, 到第一个空格为止]]`，都从 library 起（小写）。文件夹名常带空格，命令里路径后面又可能跟着别的参数，
 * 分不清时两种都给，放行时有一种对得上就算。只算家目录、根目录下的 Library：别的文件夹里叫这个名字的、网址里的不算。
 * 按空白、引号切路径会把带空格的目录名切断，所以直接在整段里找 library，再往后取。
 */
export function appDataPaths(text) {
  const s = plain(text);
  const out = [];
  let fromHome = null;
  for (const m of s.matchAll(LIBRARY)) {
    const place = placeOf(s, m.index);
    if (place === "out") continue;
    const rest = s.slice(m.index + m[0].length, m.index + 2000);
    // 接着的一段：直接是斜杠，或者 "Library", "Containers" 这种拼接（引号、斜杠、逗号夹着）
    const gap = rest.match(/^(?:["')\s]*\/[\s"'(/]*(?:\.\/)*|["']\)?\s*,\s*["'])/);
    if (!gap) continue;
    // 整个写成一截的相对路径：先到了家目录才算；拼接的总算
    if (place === "loose" && !/["',]/.test(gap[0]) && !(fromHome ??= CD_HOME.test(s) || HOME_ALONE.test(s))) continue;
    const tail = rest.slice(gap[0].length);
    const first = PARTS.find((p) => tail.startsWith(p) && !/^[\p{L}\p{N}_-]/u.test(tail.slice(p.length)));
    if (!first) {
      const seg = tail.match(/^[^/"'\s;|&<>()`]+/)?.[0] ?? "";
      // 通配能对上、或者是变量（for d in …; do ls ~/Library/$d）：当它可能是
      if (seg.startsWith("$") || (/[*?[{]/.test(seg) && PARTS.some((p) => globHits(seg, p) || globHits(seg, p.split(" ")[0])))) out.push([`library/${seg}`]);
      continue;
    }
    const after = tail.slice(first.length).match(/^["']?\/(?!\s)([^"'\n;|&<>`)]*)/)?.[1]?.trim() ?? "";
    out.push([after, after.split(/\s/)[0]].map((a) => `library/${first}${tidy(a)}`));
  }
  return out;
}

/** 用户的话里有没有写到这个路径，或者它上面的某一层（至少到应用自己的那个文件夹；写的是更里面的不算写了它）。 */
function givenIn(said, path) {
  const segs = path.split("/");
  for (let n = segs.length; n >= 3; n--) {
    const root = segs.slice(0, n).join("/");
    for (let i = said.indexOf(root); i >= 0; i = said.indexOf(root, i + 1))
      if (!/^(?:[._-]?[a-z0-9_]|\/[^\s，。、；：？！,;:?!"'」）)])/.test(said.slice(i + root.length))) return true;
  }
  return false;
}

/** 用户写的就是资源库或这三个之一本身（「看看 ~/Library/Application Support 有多大」）：layer 是 library 或 library/<三个之一>。 */
function layerGiven(said, layer) {
  for (let i = said.indexOf(layer); i >= 0; i = said.indexOf(layer, i + 1))
    if (["home", "root"].includes(placeOf(said, i)) && !/^(?:[._-]?[a-z0-9_]|\/[^\s，。、；：？！,;:?!"'」）)])/.test(said.slice(i + layer.length))) return true;
  return false;
}

/**
 * 碰到资源库的那几截都只是列这一层的目录、统计大小（ls 不带 -R、du），也没有把列出来的名字再交给别的命令。
 * 先 cd 进这一层再列的也算：cd 只有一次，后面的只列当前这一层（ls、du 只带选项、*、.），或者给列出来的排序、取几行。
 */
function listsOnly(text) {
  const s = plain(text);
  if (/\$\(|`|<\(|\b(?:xargs|parallel|while|eval)\b/.test(s)) return false;
  const segs = s.split(/&&|\|\||[;|\n]/).map((seg) => seg.trim()).filter(Boolean);
  const lists = (words) => words[0] === "du" || (words[0] === "ls" && !words.includes("--recursive") && !/\s-\w*R/.test(String(text)));
  if (segs.some((seg) => /^(?:cd|pushd)\s.*library/.test(seg))) {
    const rest = segs.filter((seg) => !/^(?:cd|pushd)\b/.test(seg));
    return rest.length === segs.length - 1 && rest.every((seg) => {
      const words = seg.replace(/\s*\d?>\s*(?:\/dev\/null|&\d)/g, "").split(/\s+/);
      if (words[0] === "pwd") return words.length === 1;
      if (/^(?:sort|head|tail|wc)$/.test(words[0])) return words.slice(1).every((w) => /^-[\w-]+$|^\d+$/.test(w));
      // ls * 会把每个文件夹里面也列出来，带 -d 的才是只列这一层
      return lists(words) && words.slice(1).every((w) => /^(?:-[\w=-]+|\.\/?)$/.test(w) || (/^(?:\.\/)?\*$/.test(w) && (words[0] === "du" || words.some((x) => /^-\w*d/.test(x)))));
    });
  }
  return segs.filter((seg) => /library/.test(seg)).every((seg) => lists(seg.split(/\s+/)));
}

/** 命令里先存进变量的路径（B="$HOME/Library"; cat "$B/…"）：后面用到的地方换成它的值再看。只换写成路径的。 */
function withVars(command) {
  let out = command;
  for (const m of command.matchAll(/(?:^|[\s;&|(])([A-Za-z_]\w*)=("[^"\n]{1,300}"|'[^'\n]{1,300}'|(?:\\.|[^\s;&|"'\\]){1,300})/g)) {
    const value = m[2].replace(/^(["'])(.*)\1$/, "$2");
    if (!/^(?:~|\/|\$\{?HOME\b)/.test(value) || out.length > 100_000) continue;
    out = out.replace(new RegExp(`\\$(?:${m[1]}(?!\\w)|\\{${m[1]}\\})`, "g"), () => value);
  }
  return out;
}

const PATTERN_CMDS = /^(?:[ef]?grep|rg|ag|ack)$/;
const PATTERN_OPTS = /^-(?:i?name|i?path|i?regex|e|g|-include|-exclude)$/;

/** 资源库这一层本身（~/Library）：搜它、cd 进去就能碰到那三个。cd 到家目录以后写的 Library 也算；要找的字、别的名字里带 library 的不算。 */
function atLibrary(text) {
  const s = plain(text);
  for (const m of `${s} `.matchAll(LIBRARY))
    if (placeOf(s, m.index) === "home" && /^\/?(?:["'\s;|&)]|$)/.test(s.slice(m.index + m[0].length, m.index + 20))) return true;
  if (!CD_HOME.test(s)) return false;
  return String(text).toLowerCase().split(/&&|\|\||[;|\n]/).some((seg) => {
    if (!searchesIn(seg) && !/^\s*(?:cd|pushd)\s/.test(seg)) return false;
    const words = (seg.match(/(?:\\.|"[^"]*"|'[^']*'|[^\s"'\\])+/g) ?? []).map((w) => w.replace(/["']/g, ""));
    let pattern = words.some((w) => PATTERN_CMDS.test(w));
    return words.some((w, i) => {
      if (i === 0 || PATTERN_CMDS.test(w) || w.startsWith("-") || PATTERN_OPTS.test(words[i - 1])) return false;
      if (pattern) { pattern = false; return false; } // grep 后面第一个是要找的字
      return /^(?:\.\/)?library\/?$/.test(w);
    });
  });
}

/**
 * @param o.own - 小巧自己的数据目录里的随便一个路径（可以几个）：它所在的那个应用文件夹整个算自己的
 * @returns `(工具名, 参数, { workspace, given }) → 拒绝的理由 | null`；given：用户说过的话（几句），里面写了路径的放行
 */
export function createAppDataGate({ own = [] } = {}) {
  const rootOf = (p) => appDataPaths(p).map(([x]) => x.split("/").slice(0, 3).join("/")).filter((x) => x.split("/").length === 3);
  const mine = own.flatMap(rootOf);
  return function check(tool, args, { workspace = null, given = [] } = {}) {
    const name = String(tool ?? "");
    const shell = SHELL.test(name);
    let texts;
    // 命令在哪个目录里跑：等于先 cd 过去
    const wd = shell ? [args?.workdir, args?.cwd].find((v) => typeof v === "string" && v.trim()) : null;
    if (shell) texts = [args?.command, args?.cmd].filter((v) => typeof v === "string" && v).map(withVars).map((c) => (wd ? `cd '${wd}'\n${c}` : c));
    else if (/^apply_patch$/i.test(name)) {
      const body = Object.values(args ?? {}).filter((v) => typeof v === "string").join("\n");
      texts = [...body.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map((m) => m[1]).map((v) => (!workspace || /^(?:\/|~|\$|[A-Za-z]:)/.test(v) ? v : posix.join(workspace, v)));
    } else {
      // 相对路径从工作区起；要找的文件名样子（glob）从它自己写的那个目录起
      const at = (base, v) => (typeof v !== "string" || !v || /^(?:\/|~|\$|[A-Za-z]:)/.test(v) || !base ? v : posix.join(base, v));
      const dir = at(workspace, [args?.path, args?.dir, args?.directory].find((v) => typeof v === "string" && v)) ?? workspace;
      const looks = /^(glob|list|ls|find)$/i.test(name) ? ["glob", "include", "pattern"] : ["glob", "include"];
      texts = [...PATH_KEYS.filter((k) => !looks.includes(k)).flatMap((k) => args?.[k]).map((v) => at(workspace, v)), ...looks.flatMap((k) => args?.[k]).map((v) => at(dir, v))];
    }
    texts = texts.filter((v) => typeof v === "string" && v);
    const roots = [...mine, ...rootOf(workspace)];
    const said = given.map(spokenPlain);
    const allowed = (x) => roots.some((r) => x === r || x.startsWith(`${r}/`)) || said.some((t) => givenIn(t, x));
    // 用户写的就是这一层：列它的目录、看多大可以，更里面的照旧不行
    const layer = (x) => said.some((t) => layerGiven(t, x.replace(/\/\*$/, "")));
    for (const t of texts) {
      // 在自己的目录里跑的：前面那句 cd 不影响后面是不是只列目录
      const own = wd && appDataPaths(wd).length > 0 && appDataPaths(wd).every((both) => both.some((x) => roots.some((r) => x === r || x.startsWith(`${r}/`))));
      const listing = shell ? listsOnly(own ? t.slice(t.indexOf("\n") + 1) : t) : /^(list|ls)$/i.test(name);
      if (appDataPaths(t).some((both) => !both.some((x) => allowed(x) || (listing && layer(x))))) return APP_DATA_REASON;
      const into = shell ? searchesIn(t) || /(?:^|[;&|(\s])(?:cd|pushd)\s/.test(wd ? t.slice(t.indexOf("\n")) : t) || Boolean(wd && atLibrary(wd)) : /^(grep|glob|list|ls|find)$/i.test(name);
      if (into && atLibrary(t) && !(listing && layer("library"))) return APP_DATA_REASON;
    }
    return null;
  };
}
