/**
 * 危险删除的判定（Agent 规格 2026-11-25 §A3）。纯函数，不碰文件系统，测试直接调。
 *
 * 只认明确的模式，宁可漏判也不误伤项目里的正常清理（`rm -rf node_modules`、`rm -rf ./dist` 不拦）：
 *  - 递归删除（rm -r、find … -delete / -exec rm、del /s、rd /s、Remove-Item -Recurse）的目标是受保护目录本身、
 *    或它的上级（`rm -rf ~`、`rm -rf /Users`）；
 *  - 受保护目录里的宽通配删除（`rm ~/Downloads/*.log`、`cd ~/Desktop && rm -rf *`、`find ~/Downloads -name '*.dmg' -delete`）。
 * 受保护目录里的某个具体文件或子文件夹照常放行。认不出的写法（变量、命令替换、管道给 xargs）放行。
 */
import { posix, win32 } from "node:path";

/** 主目录下受保护的文件夹（相对主目录）。 */
const HOME_DIRS = [
  "", "Desktop", "Downloads", "Documents", "Library", "Library/Mobile Documents", ".config", ".ssh",
  "Pictures", "Movies", "Music", "Public", "Applications", "AppData", "AppData/Roaming", "AppData/Local", "OneDrive",
];
const POSIX_SYSTEM = ["/", "/System", "/Library", "/Applications", "/Users", "/Volumes", "/usr", "/bin", "/sbin", "/etc", "/var", "/private", "/opt", "/home", "/root"];
const WINDOWS_SYSTEM = ["C:/Windows", "C:/Program Files", "C:/Program Files (x86)", "C:/ProgramData", "C:/Users"];

/**
 * 受保护目录（规范化后的绝对路径）。
 * @param options.home - 用户主目录。
 * @param options.windows - 按 Windows 的路径规则（盘符、不分大小写）。
 */
export function protectedDirs({ home, windows = false }) {
  const join = windows ? (a, b) => win32.join(a, b) : (a, b) => posix.join(a, b);
  const dirs = [...(windows ? WINDOWS_SYSTEM : POSIX_SYSTEM)];
  if (home) for (const dir of HOME_DIRS) dirs.push(dir === "" ? home : join(home, dir));
  return [...new Set(dirs.map((dir) => normalize(dir, { windows })))];
}

/** 规范化：去掉末尾斜杠；Windows 统一成正斜杠、小写。 */
export function normalize(path, { windows = false } = {}) {
  if (windows) {
    let p = win32.normalize(path).replace(/\\/g, "/");
    if (/^[a-zA-Z]:$/.test(p)) p += "/";
    if (p.length > 3) p = p.replace(/\/+$/, "");
    return p.toLowerCase();
  }
  const p = posix.normalize(path);
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
}

/** 卷的根：macOS 的 /Volumes/<名字>、Windows 的盘符根。 */
function isVolumeRoot(path, windows) {
  return windows ? /^[a-z]:\/$/.test(path) : /^\/Volumes\/[^/]+$/.test(path);
}

/** target 是不是某个受保护目录本身或它的上级；是就返回那个受保护目录。 */
function hitsProtected(target, dirs, windows) {
  if (isVolumeRoot(target, windows)) return target;
  for (const dir of dirs) {
    if (dir === target) return dir;
    const prefix = target.endsWith("/") ? target : `${target}/`;
    if (dir.startsWith(prefix)) return dir;
  }
  return undefined;
}

/**
 * 按 shell 的规则切词：引号、反斜杠转义；记下每个词有没有通配符（bash 只算引号外的，PowerShell / cmd 引号里的也算）。
 * 遇到 `;`、`&&`、`||`、`|`、`&`、换行就断成新的一段。`#` 起头的注释、bash 的 here-doc 正文不算命令。
 * @returns 段的数组，每段 { words: [{ text, glob }], sep }（sep 是这一段后面的分隔符）。
 */
export function splitCommand(command, { windows = false } = {}) {
  // 反斜杠续行先去掉（第六轮复查第 7 条），和 bash 一样把前后两行接起来：`rm -rf \<换行>~`、
  // `cd /a && \<换行>git push`、`r\<换行>m -rf ~` 都认得出。
  if (!windows && typeof command === "string") command = command.replace(/\\\r?\n/g, "");
  const segments = [];
  let words = [];
  let word = null;
  let glob = false;
  const end = () => {
    if (word !== null) words.push({ text: word, glob });
    word = null;
    glob = false;
  };
  const cut = (sep) => {
    end();
    if (words.length > 0) segments.push({ words, sep });
    words = [];
  };
  // 还没读到的 here-doc：换行之后那几行是喂给命令的文本，不是命令（`cat > clean.sh <<'EOF'` 里写的 rm 不判）。
  const heredocs = [];
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "#" && word === null) {
      // 注释到行尾（`rm -rf ./dist  # 以前是 rm -rf ~`）。
      const newline = command.indexOf("\n", i);
      i = (newline < 0 ? command.length : newline) - 1;
    } else if (!windows && c === "<" && command[i + 1] === "<" && command[i + 2] !== "<") {
      let j = i + 2;
      const dash = command[j] === "-";
      if (dash) j++;
      while (command[j] === " " || command[j] === "\t") j++;
      let delimiter = "";
      while (j < command.length && !/[\s;&|<>()]/.test(command[j])) {
        const q = command[j];
        if (q === "'" || q === '"') {
          const close = command.indexOf(q, j + 1);
          delimiter += command.slice(j + 1, close < 0 ? command.length : close);
          j = close < 0 ? command.length : close + 1;
        } else if (q === "\\") {
          delimiter += command[j + 1] ?? "";
          j += 2;
        } else delimiter += command[j++];
      }
      if (delimiter !== "") heredocs.push({ delimiter, dash });
      end();
      i = j - 1;
    } else if (c === "\n" && heredocs.length > 0) {
      cut(c);
      let at = i + 1;
      for (const { delimiter, dash } of heredocs.splice(0)) {
        while (at < command.length) {
          const next = command.indexOf("\n", at);
          const stop = next < 0 ? command.length : next;
          const text = command.slice(at, stop);
          at = stop + 1;
          if ((dash ? text.replace(/^\t+/, "") : text) === delimiter) break;
        }
      }
      i = at - 1;
    } else if (c === "'" ) {
      const close = command.indexOf("'", i + 1);
      const text = command.slice(i + 1, close < 0 ? command.length : close);
      // PowerShell 的 -Path 和 cmd 里，引号不挡通配符（`Remove-Item "$HOME\Downloads\*"` 照样全删）。
      if (windows && /[*?]/.test(text)) glob = true;
      word = (word ?? "") + text;
      i = close < 0 ? command.length : close;
    } else if (c === '"') {
      let j = i + 1;
      let text = "";
      while (j < command.length && command[j] !== '"') {
        if (command[j] === "\\" && !windows && j + 1 < command.length && /["\\$`]/.test(command[j + 1])) { text += command[j + 1]; j += 2; continue; }
        if (command[j] === "`" && windows && j + 1 < command.length) { text += command[j + 1]; j += 2; continue; }
        text += command[j++];
      }
      if (windows && /[*?]/.test(text)) glob = true;
      word = (word ?? "") + text;
      i = j;
    } else if (c === "\\" && !windows) {
      word = (word ?? "") + (command[i + 1] ?? "");
      i++;
    } else if (c === "\n" || c === ";") {
      cut(c);
    } else if (c === "&" || c === "|") {
      const two = command.slice(i, i + 2);
      if (two === "&&" || two === "||") { cut(two); i++; } else cut(c);
    } else if (/\s/.test(c)) {
      end();
    } else {
      if (c === "*" || c === "?" || (c === "[" && !windows)) glob = true;
      word = (word ?? "") + c;
    }
  }
  cut("");
  return segments;
}

/** 展开 ~、$HOME、${HOME}、$env:USERPROFILE、%USERPROFILE%；还有别的变量时返回 null（认不出，放行）。 */
function expand(text, home, windows) {
  let out = text;
  if (home) {
    out = out.replace(/^~(?=$|[/\\])/, home)
      .replace(/\$\{HOME\}|\$HOME\b/g, home)
      .replace(/\$env:(USERPROFILE|HOME)\b/gi, home)
      .replace(/%USERPROFILE%/gi, home);
  }
  if (/\$|%[A-Za-z_]+%|`/.test(out)) return null;
  return out;
}

/** 解析成绝对路径；认不出（变量、命令替换），或是相对路径而工作目录认不出（cwd 为 null）时返回 null。 */
function resolvePath(text, cwd, home, windows) {
  const expanded = expand(text, home, windows);
  if (expanded === null) return null;
  if (cwd === null || cwd === undefined) {
    if (!(windows ? win32.isAbsolute(expanded) : posix.isAbsolute(expanded))) return null;
    cwd = windows ? "C:/" : "/";
  }
  const path = windows ? win32.resolve(cwd, expanded) : posix.resolve(cwd, expanded);
  return normalize(path, { windows });
}

// shell 的复合命令（审查 2026-11-27 H2）：`for … do`、`if … then`、`{ …; }` 里的命令照样是命令。
// 开头的关键字去掉；`for x in …`、`case …` 这样的头、`done` `fi` `}` `esac` 这样的尾本身不是命令。
const LEADING_KEYWORDS = new Set(["coproc", "do", "then", "else", "elif", "{", "!", "time", "while", "until", "if"]);
const NOT_COMMANDS = new Set(["for", "select", "case", "done", "fi", "}", "esac", "in", ";;"]);

/** 前面的 sudo、env、VAR=x、command、nice、time 这类前缀，以及 do / then / { 这类关键字去掉。 */
function stripPrefixes(words) {
  let i = 0;
  while (i < words.length) {
    const w = words[i].text;
    if (LEADING_KEYWORDS.has(w)) { i++; continue; }
    if (NOT_COMMANDS.has(w)) return [];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i++; continue; }
    if (w === "sudo" || w === "doas") {
      i++;
      while (i < words.length && words[i].text.startsWith("-")) i += /^-[ugCchpUrtD]$/.test(words[i].text) ? 2 : 1;
      continue;
    }
    // env [-i] [-u 名字] [-C 目录]：选项跳过（-u、-C 带一个值）。
    if (w === "env") {
      i++;
      while (i < words.length && words[i].text.startsWith("-")) i += /^-[uCS]$|^--(unset|chdir|split-string)$/.test(words[i].text) ? 2 : 1;
      continue;
    }
    if (["command", "builtin", "nice", "time", "nohup", "exec"].includes(w)) { i++; continue; }
    // timeout [选项] 时长 命令…、xargs [选项] 命令…：后面才是真正跑的命令。
    if (w === "timeout" || w === "gtimeout") {
      i++;
      while (i < words.length && words[i].text.startsWith("-")) i += /^(-s|-k|--signal|--kill-after)$/.test(words[i].text) ? 2 : 1;
      i++;
      continue;
    }
    if (w === "xargs") {
      i++;
      while (i < words.length && words[i].text.startsWith("-")) i += /^-[nIPLdsE]$/.test(words[i].text) ? 2 : 1;
      continue;
    }
    break;
  }
  return words.slice(i);
}

/**
 * 前缀里换了跑的目录、或把命令藏进一个字符串的（审查 2026-11-27 第二轮）：env -C / --chdir、env -S、
 * sudo -D / --chdir、xargs（参数从别处来）。这样的一段，git 跑在哪、推的是什么都认不出：目录记成 null。
 */
function opaquePrefix(words) {
  for (let i = 0; i < words.length; i++) {
    const w = words[i].text;
    if (w === "xargs") return true;
    if (w === "env" || w === "sudo" || w === "doas") {
      for (let j = i + 1; j < words.length && words[j].text.startsWith("-"); j++) {
        const o = words[j].text;
        if (w === "env" && (/^-[A-Za-z]*[CS]/.test(o) || /^--(chdir|split-string)/.test(o))) return true;
        if (w !== "env" && (/^-[A-Za-z]*D/.test(o) || /^--chdir/.test(o))) return true;
      }
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) && !["env", "sudo", "doas", "command", "builtin", "nice", "time", "nohup", "exec", "timeout", "gtimeout"].includes(w) && !w.startsWith("-")) return false;
  }
  return false;
}

/**
 * 一个目标的判定：递归删除时它（或它的上级）是受保护目录；或它是受保护目录里的通配。
 * @returns { dir, kind: "recursive" | "wildcard" } 或 undefined。
 */
/** 「超限」以后删除的位置：给模型看的说法。 */
const LOST_DIR = "a folder it could not tell after many cd steps";

function judgeTarget(word, { recursive, cwd, home, windows, dirs, lost = false }) {
  // 超限以后的相对目标（.、..、*、./x、裸名）：在哪删认不出，递归删除和通配删除一律拦（第七轮复查）。
  if (lost && (word.glob || recursive) && !/^(?:[/\\]|~|\$HOME\b|\$\{HOME\}|[A-Za-z]:)/.test(word.text)) {
    return { dir: LOST_DIR, kind: word.glob ? "wildcard" : "recursive" };
  }
  if (word.glob) {
    const parts = word.text.split(/[/\\]/);
    const first = parts.findIndex((part) => /[*?[]/.test(part));
    const base = parts.slice(0, first).join("/") || ".";
    const resolved = resolvePath(base === "" ? "/" : base, cwd, home, windows);
    if (resolved === null) return undefined;
    const hit = hitsProtected(resolved, dirs, windows);
    return hit === undefined ? undefined : { dir: hit, kind: "wildcard" };
  }
  if (!recursive) return undefined;
  const resolved = resolvePath(word.text, cwd, home, windows);
  if (resolved === null) return undefined;
  const hit = hitsProtected(resolved, dirs, windows);
  return hit === undefined ? undefined : { dir: hit, kind: "recursive" };
}

function judgeRm(args, ctx) {
  let recursive = false;
  const targets = [];
  let options = true;
  for (const word of args) {
    if (options && word.text === "--") { options = false; continue; }
    if (options && /^--/.test(word.text)) { if (word.text === "--recursive") recursive = true; continue; }
    if (options && /^-[A-Za-z]+$/.test(word.text)) { if (/[rR]/.test(word.text)) recursive = true; continue; }
    targets.push(word);
  }
  for (const target of targets) {
    const hit = judgeTarget(target, { ...ctx, recursive });
    if (hit) return hit;
  }
  return undefined;
}

function judgeFind(args, ctx) {
  const deletes = args.some((word) => word.text === "-delete")
    || args.some((word, i) => (word.text === "-exec" || word.text === "-execdir") && /^(rm|\/bin\/rm)$/.test(args[i + 1]?.text ?? ""));
  if (!deletes) return undefined;
  const roots = [];
  for (const word of args) {
    if (/^[-(!]/.test(word.text)) break;
    roots.push(word);
  }
  if (roots.length === 0) roots.push({ text: ".", glob: false });
  for (const root of roots) {
    if (ctx.lost && !/^(?:[/\\]|~|\$HOME\b|\$\{HOME\}|[A-Za-z]:)/.test(root.text)) return { dir: LOST_DIR, kind: "wildcard" };
    const resolved = resolvePath(root.text, ctx.cwd, ctx.home, ctx.windows);
    if (resolved === null) continue;
    const hit = hitsProtected(resolved, ctx.dirs, ctx.windows);
    if (hit) return { dir: hit, kind: "wildcard" };
  }
  return undefined;
}

/** cmd 的 del /s、erase、rd /s、rmdir /s。 */
function judgeCmd(name, args, ctx) {
  const flags = args.filter((word) => /^\/[A-Za-z]$/.test(word.text)).map((word) => word.text.toLowerCase());
  const targets = args.filter((word) => !/^\/[A-Za-z]$/.test(word.text));
  const recursive = flags.includes("/s");
  if ((name === "rd" || name === "rmdir") && !recursive) return undefined;
  for (const target of targets) {
    // del 删的是文件：del /s 目录 等于把目录里的文件全删掉。
    const hit = judgeTarget(target, { ...ctx, recursive: recursive || name === "rd" || name === "rmdir" });
    if (hit) return hit;
  }
  return undefined;
}

const PS_REMOVE = new Set(["remove-item", "ri", "rm", "del", "erase", "rd", "rmdir", "rmdir.exe"]);

/** PowerShell 的 Remove-Item（含别名）：-Recurse（可缩写）、-Path / -LiteralPath 或按位置给的目标。 */
function judgePwsh(args, ctx) {
  let recursive = false;
  const targets = [];
  for (let i = 0; i < args.length; i++) {
    const text = args[i].text;
    if (/^-r(e(c(u(r(s(e)?)?)?)?)?)?$/i.test(text)) { recursive = true; continue; }
    if (/^-path$/i.test(text)) { if (args[i + 1]) targets.push(...splitList(args[++i])); continue; }
    // -LiteralPath 不认通配符：`*` 就是文件名里的字。
    if (/^-(literalpath|lp)$/i.test(text)) { if (args[i + 1]) targets.push(...splitList({ ...args[++i], glob: false })); continue; }
    if (/^-/.test(text)) continue;
    targets.push(...splitList(args[i]));
  }
  for (const target of targets) {
    const hit = judgeTarget(target, { ...ctx, recursive });
    if (hit) return hit;
  }
  return undefined;
}

function splitList(word) {
  return word.text.split(",").filter(Boolean).map((text) => ({ text, glob: /[*?]/.test(text) && word.glob }));
}

/**
 * 判一条 shell 命令。
 * @param command - bash 或 PowerShell 的命令行。
 * @param options.cwd - 命令的工作目录（绝对路径）。
 * @param options.home - 用户主目录。
 * @param options.shell - "bash" 或 "pwsh"。
 * @param options.windows - 路径按 Windows 规则。
 * @returns { dir, kind, command } 或 undefined（放行）。
 */
export function judgeCommand(command, { cwd, home, shell = "bash", windows = false, depth = 0 }) {
  if (typeof command !== "string" || command === "" || depth > 3) return undefined;
  const dirs = protectedDirs({ home, windows });
  let here = cwd;
  let cds = 0;
  // 走过上限以后的目录（第七轮复查）：不是认不出就放过，而是「超限」，之后对相对目标的递归删除、通配删除一律拦。
  let lost = false;
  for (const segment of splitCommand(command, { windows: shell !== "bash" })) {
    const words = stripPrefixes(segment.words);
    if (words.length === 0) continue;
    const name = (windows ? words[0].text.toLowerCase() : words[0].text).replace(/^.*[/\\]/, "");
    const args = words.slice(1);
    const ctx = { cwd: here, home, windows, dirs, lost };
    let hit;
    if (name === "cd" || name === "pushd" || name === "set-location" || name === "sl") {
      // 认不出去了哪（`cd "$PROJ"`、`cd -`）：之后的相对路径也认不出，放行，不按原来的目录判。
      const to = args.at(-1)?.text;
      // 成串的 cd（超过 MAX_CDS 个，或走出来的路径超过 MAX_DIR 字）：认不出，免得每一步都重算一条越来越长的
      // 路径（第五轮复查第 4 条：250k 的 `cd a && …` 原来要 12 s）。
      cds += 1;
      // （超过 MAX_CDS 个以后只有相对路径记成 null：绝对路径、~、$HOME 开头的照常解析，第六轮复查 B2。）
      const fromRoot = to === undefined || /^(?:[/\\]|~|\$HOME\b|\$\{HOME\}|[A-Za-z]:)/.test(to);
      if (cds > MAX_CDS && !fromRoot) {
        here = null;
        lost = true;
      } else {
        here = to === undefined ? (home ?? null) : to === "-" ? null : resolvePath(to, cds > MAX_CDS ? null : here, home, windows);
        lost = false;
      }
      if (typeof here === "string" && here.length > MAX_DIR) { here = null; lost = true; }
      continue;
    }
    const inline = shellInline(name, args);
    if (inline !== undefined) {
      hit = judgeCommand(inline, { cwd: here, home, shell: "bash", windows, depth: depth + 1 });
    } else if ((name === "cmd" || name === "cmd.exe") && /^\/c$/i.test(args[0]?.text ?? "")) {
      hit = judgeCommand(args.slice(1).map((word) => word.text).join(" "), { cwd: here, home, shell: "cmd", windows, depth: depth + 1 });
    } else if ((name === "powershell" || name === "pwsh" || name === "powershell.exe" || name === "pwsh.exe") && /^-c(ommand)?$/i.test(args[0]?.text ?? "") && args[1]) {
      hit = judgeCommand(args.slice(1).map((word) => word.text).join(" "), { cwd: here, home, shell: "pwsh", windows, depth: depth + 1 });
    } else if (shell === "pwsh" && PS_REMOVE.has(name)) {
      hit = judgePwsh(args, ctx);
    } else if (shell === "cmd" || (windows && (name === "del" || name === "erase" || name === "rd" || name === "rmdir"))) {
      if (["del", "erase", "rd", "rmdir"].includes(name)) hit = judgeCmd(name, args, ctx);
    } else if (name === "rm" || name === "gio" && args[0]?.text === "remove") {
      hit = judgeRm(name === "rm" ? args : args.slice(1), ctx);
    } else if (name === "find") {
      hit = judgeFind(args, ctx);
    }
    if (hit) return { ...hit, command: words.map((word) => word.text).join(" ") };
  }
  return undefined;
}

/**
 * 给模型的拒绝理由：说清拦了什么、为什么，不改写命令、不给另一种删法；让它列清单问用户，
 * 用户同意了具体的项再放进废纸篓 / 回收站。
 */
export function denyReason(hit, { windows = false } = {}) {
  const what = hit.kind === "wildcard"
    ? `delete everything a wildcard matches in ${hit.dir}`
    : `recursively delete ${hit.dir}`;
  const trash = windows
    ? "move them to the Recycle Bin (for example with Shell.Application's MoveHere into the Recycle Bin, or let the user do it in File Explorer)"
    : "move them to the Trash (for example: osascript -e 'tell application \"Finder\" to delete POSIX file \"/full/path\"', or let the user do it in Finder)";
  return `Qiao blocked this command before it ran: it would ${what}, one of the user's own or system folders. ` +
    "Do not retry it in another form or with another tool. List what you meant to remove and ask the user; " +
    `once they agree to specific items, ${trash}, so they can be restored. This block applies with full access too.`;
}

// ---------------------------------------------------------------------------
// 拆命令：危险删除和下面的 git 判定共用（Bot 规格 §39.16，审查 2026-11-26）。

const SHELL_NAMES = new Set(["bash", "sh", "zsh", "dash", "ksh"]);

/** `bash -c '…'`、`bash -lc '…'`、`sh -ec '…'`：返回里面那条命令，否则 undefined。 */
export function shellInline(name, args) {
  if (!SHELL_NAMES.has(name)) return undefined;
  const at = args.findIndex((word) => /^-[A-Za-z]*c[A-Za-z]*$/.test(word.text));
  return at >= 0 && args[at + 1] ? args[at + 1].text : undefined;
}

/**
 * 一条命令里包着的别的命令：bash -c / -lc、eval、cmd /c、pwsh -c、find … -exec。
 * @returns [{ command, shell }]
 */
function nestedOf(name, args) {
  const out = [];
  const inline = shellInline(name, args);
  if (inline !== undefined) out.push({ command: inline, shell: "bash" });
  if (name === "eval") out.push({ command: args.map((word) => word.text).join(" ") });
  if ((name === "cmd") && /^\/[ck]$/i.test(args[0]?.text ?? "")) out.push({ command: args.slice(1).map((word) => word.text).join(" "), shell: "cmd" });
  if (name === "pwsh" || name === "powershell") {
    const at = args.findIndex((word) => /^-c(ommand)?$/i.test(word.text));
    if (at >= 0 && args[at + 1]) out.push({ command: args.slice(at + 1).map((word) => word.text).join(" "), shell: "pwsh" });
  }
  if (name === "find") {
    for (let i = 0; i < args.length; i++) {
      if (!/^-(exec|execdir|ok|okdir)$/.test(args[i].text)) continue;
      const end = args.findIndex((word, at) => at > i && (word.text === ";" || word.text === "\;" || word.text === "+"));
      out.push({ command: args.slice(i + 1, end < 0 ? args.length : end).map((word) => word.text).join(" "), shell: "bash" });
    }
  }
  return out;
}

/** 跟着 cd 走出来的目录最长多少：再长就当认不出（null）。 */
const MAX_DIR = 4096;
/** 一条命令里跟着走的 cd 最多几个。 */
const MAX_CDS = 64;

/**
 * 推送、tag、发版、提交的目录信不信得过（第五轮复查第 1 条：不再追着模拟 bash，收窄信任范围）。只信这三种：
 *  (a) 整条命令里没有 cd / pushd / popd、括号、管道、后台 &、命令替换、进程替换、循环、条件、函数、花括号、
 *      嵌套的 shell（bash -c、eval、source）、GIT_DIR / GIT_WORK_TREE、export / unset：用会话的目录；
 *  (b) 开头若干个用 && 串起来的 `cd <字面路径>`，后面不再有 cd：用 cd 到的目录；
 *  (c) 上面两种里的 `git -C <字面>`、`--git-dir=<字面>`、`--work-tree=<字面>`（gitSub 照常解析）。
 * 别的结构一律不信：目录记成 null，qiao-bot 按认不出（可能发到生产）处理、出卡。纯函数。
 */
export function trustsDirs(command) {
  if (typeof command !== "string" || command === "") return false;
  // 按原文的兜底（第六轮复查 B4）：变量、替换、trap、GIT_* 环境、declare / read 一类会改变量的内建命令。
  if (/[$`]|[<>]\(/.test(command)) return false;
  if (/\btrap\b|\bGIT_(?:DIR|WORK_TREE|COMMON_DIR)\b|\b(?:declare|typeset|readonly|local|read|mapfile|readarray)\b|\bprintf\s+-v\b/.test(command)) return false;
  // 引号外的括号（子 shell、函数定义）。
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") { if (c === "'") quote = null; continue; }
    if (c === "\\") { i++; continue; }
    if (quote === '"') { if (c === '"') quote = null; continue; }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (c === "(" || c === ")") return false;
  }
  // 重定向里的 & 不是后台（2>&1、&>log）。
  const segments = splitCommand(command.replace(/\d*>&\d*-?|&>>?/g, " > "));
  // cd 只信绝对路径或 ~ 开头的（相对路径会按 CDPATH 跑到别处）。
  const absolute = (text) => typeof text === "string" && /^(?:\/|~(?:\/|$))/.test(text) && !/[$`*?[\]{}]/.test(text);
  let chain = 0;
  let inChain = true;
  for (const [index, segment] of segments.entries()) {
    if (segment.sep === "|" || segment.sep === "&") return false;
    const words = segment.words.map((word) => word.text);
    const first = words[0];
    if (STRUCTURE_WORDS.has(first) || words.some((word) => word === "{" || word === "}" || word === "pushd" || word === "popd")) return false;
    if (words.some((word, at) => (SHELL_NAMES.has(baseName(word)) && /^-[A-Za-z]*c[A-Za-z]*$/.test(words[at + 1] ?? "")) || word === "eval")) return false;
    // 命令名（去掉 sudo、env、VAR=x 这类前缀以后）要是字面量。
    const name = stripPrefixes(segment.words)[0]?.text;
    if (name !== undefined && !/^[\w./+-]+$/.test(name)) return false;
    if (first === "cd") {
      if (!inChain || words.length !== 2 || !absolute(words[1]) || segment.sep !== "&&" || index === segments.length - 1) return false;
      chain += 1;
      continue;
    }
    inChain = false;
    // cd 之后的每一段都要用 && 接着：cd 失败时，`; git push` 还会在原来的目录里跑。
    if (chain > 0 && index < segments.length - 1 && segment.sep !== "&&") return false;
  }
  // 链之后的原文里（引号里也算）不能再出现 cd。
  if ((command.match(/(?<![\w.-])cd(?![\w.-])/g) ?? []).length !== chain) return false;
  return true;
}
const STRUCTURE_WORDS = new Set(["!", "coproc", "for", "while", "until", "select", "case", "if", "then", "else", "elif", "do", "done", "fi", "esac", "function", "export", "unset", "source", ".", "alias", "pushd", "popd", "set-location", "sl"]);

/** 命令替换在外层留下的占位词：它是变量的样子，按它解析的目录、分支都认不出（null / unknown）。 */
export const SUB_MARK = "$__SUB__";

/**
 * 嵌在词里的命令替换（`$(…)`、反引号、`<(…)` `>(…)`，第三轮复查 P1）：外层在那个位置留 SUB_MARK，里面的命令
 * 另起一行照判。原来把 `$(` 直接换成换行，外面那条命令被切成两段：`git push origin $(echo main)` 认成推当前分支，
 * `cd "$(echo ../kb)"` 认成没换目录，`git -C "$(…)" push` 整个漏掉。单引号里的不动；嵌套的一层层拆。
 */
export function extractSubs(command, depth = 0) {
  if (typeof command !== "string" || depth > 6) return command;
  let out = "";
  const inner = [];
  let quote = null;
  // 从 `from` 起找配对的右括号（跳过引号里的、更深一层的括号）。
  const closeParen = (from) => {
    let level = 1;
    let q = null;
    for (let j = from; j < command.length; j++) {
      const c = command[j];
      if (q === "'") { if (c === "'") q = null; continue; }
      if (c === "\\") { j++; continue; }
      if (q === '"') { if (c === '"') q = null; else if (c === "$" && command[j + 1] === "(") { level++; j++; } continue; }
      if (c === "'" || c === '"') { q = c; continue; }
      if (c === "(") level++;
      else if (c === ")" && --level === 0) return j;
    }
    return -1;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") { out += c; if (c === "'") quote = null; continue; }
    if (c === "\\") { out += c + (command[i + 1] ?? ""); i++; continue; }
    if (c === "'" && quote === null) { quote = "'"; out += c; continue; }
    if (c === '"') { quote = quote === '"' ? null : '"'; out += c; continue; }
    const opens = (c === "$" && command[i + 1] === "(") || (quote === null && (c === "<" || c === ">") && command[i + 1] === "(");
    if (opens) {
      const end = closeParen(i + 2);
      const body = command.slice(i + 2, end < 0 ? command.length : end);
      inner.push(extractSubs(body.startsWith("(") && body.endsWith(")") ? body.slice(1, -1) : body, depth + 1));
      out += SUB_MARK;
      i = end < 0 ? command.length : end;
      continue;
    }
    if (c === "`") {
      let end = i + 1;
      while (end < command.length && command[end] !== "`") end += command[end] === "\\" ? 2 : 1;
      inner.push(extractSubs(command.slice(i + 1, end), depth + 1));
      out += SUB_MARK;
      i = end;
      continue;
    }
    out += c;
  }
  return inner.length === 0 ? out : [out, ...inner].join("\n");
}

/** 原文里有没有命令替换（第三轮复查 P1 的兜底）。 */
export const hasSubstitution = (command) => typeof command === "string" && /\$\(|`|[<>]\(/.test(command);

/** 子 shell、命令替换、反引号里的也是命令：`(git push)`、`$(git reset --hard)`。单引号里的不动。 */
function flattenSubshells(command) {
  let out = "";
  let quote = null;
  // 每进一层括号记一下它是不是从双引号里出来的：出括号时要回到双引号里。
  const stack = [];
  let tickInQuote = false;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote === "'") { out += c; if (c === "'") quote = null; continue; }
    if (c === "\\") { out += c + (command[i + 1] ?? ""); i++; continue; }
    if (c === "'" && quote === null) { quote = "'"; out += c; continue; }
    if (c === '"') { quote = quote === '"' ? null : '"'; out += c; continue; }
    if (c === "$" && command[i + 1] === "(") {
      if (quote === '"') { out += '" ; '; stack.push("dq"); quote = null; } else { out += "\n"; stack.push("plain"); }
      i++;
      continue;
    }
    if (c === "`") {
      if (quote === '"') { out += '" ; '; tickInQuote = true; quote = null; } else if (tickInQuote) { out += ' ; "'; tickInQuote = false; quote = '"'; } else out += "\n";
      continue;
    }
    if (c === "(" && quote === null) { out += "\n"; stack.push("plain"); continue; }
    if (c === ")" && quote === null) {
      if (stack.pop() === "dq") { out += ' ; "'; quote = '"'; } else out += "\n";
      continue;
    }
    out += c;
  }
  return out;
}

/** 一段命令开头（或 export 后面）的 GIT_DIR= / GIT_WORK_TREE=：它们指的仓库目录；没有是 undefined，认不出是 null。 */
function gitEnv(words, here, home, windows) {
  let gitDir;
  let workTree;
  for (const word of words) {
    if (word.text === "export" || word.text === "env") continue;
    const m = /^(GIT_DIR|GIT_WORK_TREE)=(.*)$/s.exec(word.text);
    if (m === null) { if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word.text)) continue; break; }
    const at = resolvePath(m[2], here, home, windows);
    if (m[1] === "GIT_DIR") gitDir = at; else workTree = at;
  }
  return gitDir === undefined && workTree === undefined ? undefined : repoDirOf(gitDir, workTree);
}

const baseName = (text) => text.replace(/^.*[/\\]/, "").replace(/\.exe$/i, "");

/**
 * 把一条 shell 命令拆成一条条简单命令（去掉前缀，钻进包着的命令），逐条给 `visit(name, args, words, here)`；
 * 它返回东西就停，带上那条命令的原文。`here` 是这条命令跑在哪个目录：跟着前面的 cd / pushd 走（和 judgeCommand
 * 一样）；起点是 `cwd`，没给是 undefined；cd 到认不出的地方（`cd "$X"`、`cd -`）以后是 null。
 */
function walk(command, { shell = "bash", depth = 0, cwd, home, windows = false }, visit) {
  if (typeof command !== "string" || command === "" || depth > 4) return undefined;
  // 定义了函数的（`function f { … }`、`f() { … }`）：函数体在哪跑、跑几次都认不出，整条命令的目录记成 null。
  // （名字从词首起认，第四轮复查 B1：没有后顾断言时，一长串字母要从每个位置往后扫一遍，平方时间。）
  let cds = 0;
  let here = /(?<![^\s;&|({])function\s+[A-Za-z_]|(?<![\w-])[A-Za-z_][\w-]*\s*\(\s*\)\s*\{/.test(command) ? null : cwd;
  // export GIT_DIR=… / GIT_WORK_TREE=…：之后的 git 动的是那个仓库（审查 H4）；unset 以后认不出（null）。
  let exported;
  for (const segment of splitCommand(flattenSubshells(shell === "bash" ? extractSubs(command) : command), { windows: shell !== "bash" })) {
    const env = gitEnv(segment.words, here, home, windows);
    if (segment.words[0]?.text === "export" && env !== undefined) { exported = env; continue; }
    if (segment.words[0]?.text === "unset" && segment.words.some((word) => /^GIT_(DIR|WORK_TREE)$/.test(word.text))) { exported = null; continue; }
    // `function f { git push …`：函数名和花括号之后是函数体里的命令（目录已记成 null）。
    const plainWords = segment.words[0]?.text === "function" ? segment.words.slice(2) : segment.words;
    // env -S '命令 参数'：那个字符串就是要跑的命令（目录认不出）。
    const split = plainWords.findIndex((word, i) => (word.text === "-S" || word.text === "--split-string") && plainWords.slice(0, i).some((one) => one.text === "env"));
    const splitText = split >= 0 ? plainWords[split + 1]?.text : plainWords.find((word) => /^--split-string=/.test(word.text))?.text.slice("--split-string=".length);
    if (typeof splitText === "string" && splitText !== "") {
      const hit = walk(splitText, { shell, depth: depth + 1, cwd: null, home, windows }, visit);
      if (hit) return hit;
    }
    const words = stripPrefixes(plainWords);
    if (words.length === 0) continue;
    const name = baseName(words[0].text);
    const args = words.slice(1);
    const opaque = opaquePrefix(segment.words);
    const envHere = env !== undefined ? env : exported;
    const gitHere = opaque ? null : name === "git" && envHere !== undefined ? envHere : here;
    if (name === "cd" || name === "pushd" || /^(set-location|sl)$/i.test(name)) {
      const to = args.filter((word) => !/^-[A-Za-z]+$/.test(word.text) || word.text === "-").at(-1)?.text;
      // 成串的 cd（超过 MAX_CDS 个，或走出来的路径超过 MAX_DIR 字）：认不出，免得每一步都重算一条越来越长的
      // 路径（第五轮复查第 4 条：250k 的 `cd a && …` 原来要 12 s）。
      cds += 1;
      // （超过 MAX_CDS 个以后只有相对路径记成 null：绝对路径、~、$HOME 开头的照常解析，第六轮复查 B2。）
      const fromRoot = to === undefined || /^(?:[/\\]|~|\$HOME\b|\$\{HOME\}|[A-Za-z]:)/.test(to);
      here = cds > MAX_CDS && !fromRoot ? null : to === undefined ? (home ?? null) : to === "-" ? null : resolvePath(to, cds > MAX_CDS ? null : here, home, windows);
      if (typeof here === "string" && here.length > MAX_DIR) here = null;
      continue;
    }
    // popd 回到哪认不出（目录栈不跟）。
    if (name === "popd") { here = null; continue; }
    for (const inner of nestedOf(name, args)) {
      const hit = walk(inner.command, { shell: inner.shell ?? shell, depth: depth + 1, cwd: opaque ? null : here, home, windows }, visit);
      if (hit) return hit;
    }
    const hit = visit(name, args, words, gitHere);
    if (hit) return { ...hit, command: hit.command ?? words.map((word) => word.text).join(" ") };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// git：丢弃没提交的改动、往外发、提交（Bot 规格 §39.16，2026-11-26）。
//
// 实验室里群里的 Bot 商量着把用户 3 个没提交的文件 `git restore` 掉了，又有一遍用户只问了一句「怎么回事」，
// Bot 修了代码、提交了三笔、跑了发版脚本。这些改动是用户的、这些动作收不回来，Bot 无从知道该不该做。
// 只认明确的写法，认不出的放行（用户已有的 git 别名认不出）：
//  - 丢弃：git restore（只有 --staged 的是取消暂存，放行）、checkout -- <路径> / checkout <树> <路径> /
//    checkout <现有文件> / checkout . / -f / -p、switch -f、reset --hard、clean -f（-n 放行）、rm -f、
//    read-tree --reset -u、checkout-index -f、stash drop / clear；
//  - 收起来：git stash、stash push / save（不丢，但把改动拿走了）；
//  - 往外发：git push（--dry-run 放行）、git tag <名字>、名字里有 release / publish 的脚本、
//    npm|pnpm|yarn|bun publish 或 run release*、make|task|just release*、gh release create；
//  - 提交：git commit（--dry-run 放行）。

/**
 * git 的全局选项（`-C dir`、`-c k=v`、`--git-dir=…`）跳过，返回子命令、它的参数、-c 里定义的别名，
 * 和按 -C 走过以后的目录（起点 `here`；认不出是 null，起点没给又是相对的 -C 也是 null）。
 */
function gitSub(args, { here, home, windows } = {}) {
  let i = 0;
  const aliases = {};
  let base = here;
  let gitDir;
  let workTree;
  let rewired = false;
  while (i < args.length) {
    const w = args[i].text;
    // --git-dir / --work-tree（审查 H4）：git 动的是那个仓库，不是当前目录。
    const named = /^--(git-dir|work-tree)(?:=(.*))?$/s.exec(w);
    if (named) {
      const value = named[2] ?? args[i + 1]?.text;
      const at = value === undefined ? null : resolvePath(value, base, home, windows);
      if (named[1] === "git-dir") gitDir = at; else workTree = at;
      i += named[2] === undefined ? 2 : 1;
      continue;
    }
    if (w === "-c") {
      const m = /^alias\.([\w-]+)=(.*)$/s.exec(args[i + 1]?.text ?? "");
      if (m) aliases[m[1]] = m[2];
      // 当场改远端地址（remote.<名字>.url / pushurl、url.<x>.insteadOf）：推到哪认不出。
      if (/^(remote\.[^=]*\.(push)?url|url\.[^=]*\.(push)?insteadof)=/i.test(args[i + 1]?.text ?? "")) rewired = true;
      i += 2;
      continue;
    }
    if (w === "-C") {
      const to = args[i + 1]?.text;
      base = to === undefined ? null : resolvePath(to, base, home, windows);
      i += 2;
      continue;
    }
    if (w === "--namespace") { i += 2; continue; }
    if (w.startsWith("-")) { i++; continue; }
    break;
  }
  if (workTree !== undefined || gitDir !== undefined) base = repoDirOf(gitDir, workTree);
  if (rewired) base = null;
  return { sub: args[i]?.text, rest: args.slice(i + 1).map((word) => word.text), aliases, base };
}

/** --git-dir / GIT_DIR 和 --work-tree / GIT_WORK_TREE 指的仓库目录：工作树；没有就是 …/.git 的上一级；认不出是 null。 */
function repoDirOf(gitDir, workTree) {
  if (workTree !== undefined) return workTree;
  if (typeof gitDir === "string" && /[/\\]\.git$/.test(gitDir)) return gitDir.replace(/[/\\]\.git$/, "") || "/";
  return null;
}

// 带值的选项（值不是位置参数）：git push 的、git tag 的。
// --force-with-lease、--signed 的值只用 `=` 写（`--force-with-lease=main:abc`），单独出现时不带值。
const PUSH_VALUED = new Set(["--repo", "-o", "--push-option", "--receive-pack", "--exec"]);
const TAG_VALUED = new Set(["-m", "--message", "-F", "--file", "-u", "--local-user", "--cleanup"]);
/** 位置参数：去掉选项和带值选项后面的值（`--opt=值` 本身就是一个词）。 */
function positional(rest, valued) {
  const out = [];
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    if (w === "--") { out.push(...rest.slice(i + 1)); break; }
    // 重定向（2>&1、> log）不是参数：只写了符号的，后面那个词是它的目标。
    if (/^(?:\d*|&)[<>]/.test(w) || /^&\d/.test(w)) { if (/^(?:\d*|&)[<>]+&?$/.test(w)) i++; continue; }
    if (w.startsWith("-")) { if (valued.has(w)) i++; continue; }
    out.push(w);
  }
  return out;
}
/**
 * git push 推到哪（对外动作拦截规格 §2.1 的 key）：远端和推的分支 / tag。refspec「src:dst」取 dst，「+x」去掉 +，
 * refs/heads/、refs/tags/ 去掉前缀；没写远端、没写分支的由调用的一方按仓库补（upstream、当前分支）。
 * `--tags` / `--all` / `--mirror` 记成 refs 里的「--tags」这类。
 */
function pushTarget(rest) {
  const [remote, ...specs] = positional(rest, PUSH_VALUED);
  const refs = specs.map((spec) => spec.replace(/^\+/, "").split(":").at(-1).replace(/^refs\/(?:heads|tags)\//, "")).filter(Boolean);
  for (const flag of ["--tags", "--all", "--mirror", "--follow-tags"]) if (rest.includes(flag)) refs.push(flag);
  return { ...(remote !== undefined ? { remote } : {}), refs };
}

const shortFlags = (rest) => rest.filter((w) => /^-[A-Za-z]+$/.test(w)).join("");
const plain = (rest) => rest.filter((w) => !w.startsWith("-"));

/**
 * 一条 git 命令做的是哪一类要拦的事。
 * @param options.exists - 给一个路径，说它是不是现有的文件（判 `git checkout <文件>` 用）；没有就只按参数个数判。
 * @returns { kind: "discard" | "stash" | "release" | "commit", what, paths? } 或 undefined。
 */
function judgeGit(args, { exists, shell, depth, here, home, windows } = {}) {
  const { sub, rest, aliases, base } = gitSub(args, { here, home, windows });
  if (sub === undefined) return undefined;
  const again = (body) => {
    const deeper = { exists, shell, depth: (depth ?? 0) + 1, home, windows };
    // `!` 的别名在仓库的顶层跑（这里按 -C 之后的目录算）；不带 `!` 的就是这条 git 命令本身。
    return walk(body, { ...deeper, cwd: base }, (name, inner, _words, at) => (name === "git" ? judgeGit(inner, { ...deeper, here: at }) : judgeOut(name, inner)));
  };
  // 当场定义又当场用的别名：git -c alias.x='!git push' x、git -c alias.undo='reset --hard' undo。
  if (aliases[sub] !== undefined) {
    const body = aliases[sub];
    return again(body.startsWith("!") ? body.slice(1) : `git ${body} ${rest.join(" ")}`);
  }
  // 命令里的路径按 git 跑的目录（cd、-C 之后）解析成绝对路径；目录认不出时是 null（不当成 Bot 的文件）。
  // 调用的一方没给目录时原样返回，由它自己接。
  const at = (path) => (base === undefined ? path : base === null ? null : resolvePath(path, base, home, windows));
  const atAll = (paths) => paths.map(at);
  const has = (...flags) => rest.some((w) => flags.includes(w));
  const flags = shortFlags(rest);
  const dashdash = rest.indexOf("--");
  const after = dashdash >= 0 ? rest.slice(dashdash + 1) : [];
  if (sub === "restore") {
    const staged = has("--staged") || /S/.test(flags);
    const worktree = has("--worktree") || /W/.test(flags);
    if (staged && !worktree) return undefined;
    return { kind: "discard", what: "git restore", paths: atAll(plain(dashdash >= 0 ? after : rest.filter((w, i) => !/^(-s|--source)$/.test(rest[i - 1] ?? "")))) };
  }
  if (sub === "checkout") {
    if (has("-f", "--force")) return { kind: "discard", what: "git checkout -f", paths: [] };
    if (has("-p", "--patch")) return { kind: "discard", what: "git checkout -p", paths: [] };
    if (dashdash >= 0) return after.length > 0 ? { kind: "discard", what: "git checkout -- <paths>", paths: atAll(after) } : undefined;
    const names = plain(rest);
    if (names.some((w) => w === "." || w === "./" || w === ":/")) return { kind: "discard", what: "git checkout .", paths: [] };
    // 建分支的写法不是丢改动。
    if (has("-b", "-B", "--orphan", "-t", "--track", "--detach")) return undefined;
    // 没有 `--`：两个以上的参数是「<树> <路径>…」；只有一个时，它是现有的文件才算。
    if (names.length >= 2) return { kind: "discard", what: "git checkout <tree> <paths>", paths: atAll(names.slice(1)) };
    const one = names.length === 1 ? at(names[0]) : null;
    if (one !== null && typeof exists === "function" && exists(one) === true) return { kind: "discard", what: "git checkout <file>", paths: [one] };
    return undefined;
  }
  if (sub === "switch") return has("-f", "--force", "--discard-changes") ? { kind: "discard", what: "git switch --discard-changes", paths: [] } : undefined;
  if (sub === "reset") return has("--hard") ? { kind: "discard", what: "git reset --hard", paths: [] } : undefined;
  if (sub === "clean") {
    if (has("-n", "--dry-run") || flags.includes("n")) return undefined;
    return has("--force") || flags.includes("f") ? { kind: "discard", what: "git clean -f", paths: [] } : undefined;
  }
  if (sub === "rm") {
    if (has("--cached") || has("-n", "--dry-run")) return undefined;
    return has("--force") || flags.includes("f") ? { kind: "discard", what: "git rm -f", paths: atAll(plain(dashdash >= 0 ? after : rest)) } : undefined;
  }
  if (sub === "read-tree") return has("--reset") && (has("-u") || flags.includes("u")) ? { kind: "discard", what: "git read-tree --reset -u", paths: [] } : undefined;
  if (sub === "checkout-index") return has("--force") || flags.includes("f") ? { kind: "discard", what: "git checkout-index -f", paths: [] } : undefined;
  if (sub === "stash") {
    if (rest[0] === "drop" || rest[0] === "clear") return { kind: "discard", what: `git stash ${rest[0]}`, paths: [] };
    // 收起来（git stash、stash push / save）不丢东西，但也把工作区里的改动拿走了：单独一类，用户点头才放行。
    // 点名的文件：`--` 后面的，或 `stash push` 后面不带 `--` 的（-m 的说明不算）；save 后面是说明，不是文件。
    if (rest[0] === undefined || rest[0] === "push" || rest[0] === "save" || rest[0].startsWith("-")) {
      const named = dashdash >= 0 ? after : rest[0] === "push" ? rest.slice(1).filter((w, i, list) => !w.startsWith("-") && !/^(-m|--message|--pathspec-from-file)$/.test(list[i - 1] ?? "")) : [];
      return { kind: "stash", what: "git stash push", paths: atAll(named) };
    }
    return undefined;
  }
  // --repo 指定推到哪（地址或远端名）：那就是远端，跑的仓库也不按它认（目录记成 null）。
  if (sub === "push") {
    if (has("--dry-run", "-n")) return undefined;
    const repo = rest.find((w, i) => w.startsWith("--repo=") || rest[i - 1] === "--repo");
    const target = pushTarget(rest);
    if (repo === undefined) return { kind: "release", what: "git push", out: "push", ...target, dir: base };
    const remote = repo.startsWith("--repo=") ? repo.slice("--repo=".length) : repo;
    const refs = target.remote === undefined ? target.refs : [target.remote, ...target.refs];
    return { kind: "release", what: "git push", out: "push", remote, refs, dir: null };
  }
  if (sub === "tag") {
    if (rest.some((w) => ["-l", "--list", "-v", "--verify", "--contains", "--points-at", "--merged", "--no-merged", "--sort", "-n", "-d", "--delete"].includes(w) || w.startsWith("--sort=") || w.startsWith("--format")) || /[lvd]/.test(flags)) return undefined;
    const names = positional(rest, TAG_VALUED);
    return names.length > 0 ? { kind: "release", what: "git tag", out: "tag", refs: names.slice(0, 1), dir: base } : undefined;
  }
  if (sub === "commit") return has("--dry-run") ? undefined : { kind: "commit", what: "git commit", dir: base };
  // 定义别名：别名的内容也看一眼（git config alias.undo 'reset --hard'）。
  if (sub === "config") {
    const at = rest.findIndex((w) => /^alias\.[\w-]+$/.test(w));
    const body = at >= 0 ? rest[at + 1] : undefined;
    if (typeof body === "string" && body !== "") return again(body.startsWith("!") ? body.slice(1) : `git ${body}`);
  }
  return undefined;
}

// 发版脚本：文件名里有 release / publish；名字说明只是核对、算路径、算版本号的不算（verify-release.sh、release-paths.sh）。
const RELEASE_SCRIPT = /(^|[/\\])[\w.-]*(release|publish)[\w.-]*\.(sh|bash|mjs|cjs|js|ts|py|ps1|cmd|bat)$/i;
const NOT_RELEASING = /(verify|check|paths?|version|notes?|test|lint|dry|changelog|list|status)/i;
const isReleaseScript = (text) => RELEASE_SCRIPT.test(text) && !NOT_RELEASING.test(baseName(text).replace(/(release|publish)/gi, ""));
const RUNNERS = new Set(["bash", "sh", "zsh", "dash", "node", "python", "python3", "pwsh", "powershell", "tsx", "ts-node", "deno", "bun"]);
const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const TASK_RUNNERS = new Set(["make", "gmake", "task", "just"]);
const RELEASE_TARGET = /^(release|publish|deploy)([:\-_.\w]*)$/i;

// 规则包的撤不回清单（qiao-bot 规则包规格 §12）：脚本名里有这些词的也按发版脚本认，带上包给的说法（label）。
// 只会多拦：词只拿来认「这是不是要拦的脚本」，判定、出卡和发版脚本一样。词由宿主给（2–40 个字母、数字、_、-）。
const SCRIPT_EXT = /\.(sh|bash|mjs|cjs|js|ts|py|ps1|cmd|bat)$/i;
function packScript(text, scripts) {
  if (!Array.isArray(scripts) || scripts.length === 0 || !SCRIPT_EXT.test(text)) return undefined;
  // 整词比：去掉扩展名，词前后是名字的头尾或 - _ . 空格（复查 12-10：`js`、`set` 不该拦 build.js、reset_cache.py）。
  const stem = baseName(text).toLowerCase().replace(SCRIPT_EXT, "");
  return scripts.find((entry) => {
    if (typeof entry?.word !== "string" || entry.word.length < 2) return false;
    const escaped = entry.word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[-_.\\s])${escaped}(?:$|[-_.\\s])`, "u").test(stem);
  });
}

/** 不是 git 的往外发的命令。`scripts`：规则包的撤不回清单 [{ word, label }]。 */
function judgeOut(name, args, words, scripts) {
  const texts = args.map((word) => word.text);
  const pack = words ? packScript(words[0].text, scripts) : undefined;
  if (words && pack !== undefined && !isReleaseScript(words[0].text)) return { kind: "release", what: `the release script ${name}`, refs: texts.filter((text) => !text.startsWith("-")).slice(0, 20), script: words[0].text, args: texts, pack: pack.label };
  // `bun run deploy`、`bun publish` 照旧按包管理器判（复查 12-10）。
  const packaged = PACKAGE_RUNNERS.has(name) && ["run", "run-script", "publish"].includes(texts.find((text) => !text.startsWith("-")) ?? "");
  if (RUNNERS.has(name) && !packaged && !texts.some((text) => !text.startsWith("-") && isReleaseScript(text))) {
    const script = texts.find((text) => !text.startsWith("-") && packScript(text, scripts) !== undefined);
    if (script) return { kind: "release", what: `the release script ${baseName(script)}`, refs: texts.slice(texts.indexOf(script) + 1).filter((text) => !text.startsWith("-")).slice(0, 20), script, runner: name, flags: texts.slice(0, texts.indexOf(script)), args: texts.slice(texts.indexOf(script) + 1), pack: packScript(script, scripts).label };
  }
  // `script`：脚本的路径（照命令里写的），`args`：它后面的每个词（选项也在）。工作区不在 git 仓库里时，index.js 拿它们认「内容发布」（规格 §11）。
  if (words && isReleaseScript(words[0].text)) return { kind: "release", what: `the release script ${name}`, refs: texts.filter((text) => !text.startsWith("-")).slice(0, 2), script: words[0].text, args: texts };
  if (RUNNERS.has(name)) {
    // 第一个非选项参数可能是某个选项的值（node --env-file .env scripts/release.mjs）：每个参数都看。
    const script = texts.find((text) => !text.startsWith("-") && isReleaseScript(text));
    if (script) return { kind: "release", what: `the release script ${baseName(script)}`, refs: texts.slice(texts.indexOf(script) + 1).filter((text) => !text.startsWith("-")).slice(0, 2), script, runner: name, flags: texts.slice(0, texts.indexOf(script)), args: texts.slice(texts.indexOf(script) + 1) };
  }
  if (PACKAGE_RUNNERS.has(name)) {
    const names = texts.filter((text) => !text.startsWith("-"));
    if (texts.includes("--dry-run")) return undefined;
    if (names[0] === "publish") return { kind: "release", what: `${name} publish` };
    const script = names[0] === "run" || names[0] === "run-script" ? names[1] : names[0];
    if (typeof script === "string" && RELEASE_TARGET.test(script) && !NOT_RELEASING.test(script.replace(/^(release|publish|deploy)/i, ""))) return { kind: "release", what: `${name} run ${script}` };
  }
  if (TASK_RUNNERS.has(name)) {
    if (texts.includes("-n") || texts.includes("--dry-run")) return undefined;
    const target = texts.find((text) => !text.startsWith("-") && !text.includes("=") && RELEASE_TARGET.test(text) && !NOT_RELEASING.test(text.replace(/^(release|publish|deploy)/i, "")));
    if (target) return { kind: "release", what: `${name} ${target}` };
  }
  if (name === "gh" && texts[0] === "release" && texts[1] === "create") return { kind: "release", what: "gh release create", refs: texts.slice(2).filter((text) => !text.startsWith("-")).slice(0, 1) };
  return undefined;
}

/**
 * 一条 shell 命令里第一处要拦的事（丢弃 / 收起来 / 往外发 / 提交），只看 `kinds` 里的那几类。
 * @param options.cwd - 命令的工作目录（绝对路径）：给了，命令里点名的文件按 cd、git -C 之后的目录解析成绝对路径，
 *   `exists` 拿到的也是绝对路径；没给就原样。
 */
function judgeActs(command, kinds, { shell = "bash", exists, cwd, home, windows = false, all = false, scripts } = {}) {
  const found = [];
  const first = walk(command, { shell, cwd, home, windows }, (name, args, words, here) => {
    const hit = name === "git" ? judgeGit(args, { exists, shell, here, home, windows }) : judgeOut(name, args, words, scripts);
    if (hit === undefined || !kinds.includes(hit.kind)) return undefined;
    // 命令跑在哪个目录（git -C 之后的，或者 cd 之后的）：认仓库用。
    const one = { ...hit, dir: hit.dir !== undefined ? hit.dir : here };
    if (!all) return one;
    found.push({ ...one, command: words.map((word) => word.text).join(" ") });
    return undefined;
  });
  return all ? found : first;
}

/** 丢弃或收起没提交的改动：{ kind: "discard" | "stash", what, paths, command } 或 undefined。 */
export const judgeDiscard = (command, options) => judgeActs(command, ["discard", "stash"], options);
/** 往外发（推送、打 tag、发版脚本）：{ kind: "release", what, command } 或 undefined。 */
export const judgeRelease = (command, options) => judgeActs(command, ["release"], options);
/** 提交：{ kind: "commit", what, command } 或 undefined。 */
export const judgeCommit = (command, options) => judgeActs(command, ["commit"], options);
/**
 * 一条命令里所有对外动作和提交（对外动作拦截规格 §2.2 第 1 条、§6），按出现的先后：
 * [{ kind: "release" | "commit", what, out?, remote?, refs?, dir, command }]。`dir` 是那一段命令跑的目录（认不出是 null）。
 */
export const judgeOutward = (command, options) => judgeActs(command, ["release", "commit"], { ...options, all: true });

/**
 * 给模型的拒绝理由。丢弃类：拦了什么、为什么、先用 ask_user 问用户，用户点头以后可以收起来（git stash push），
 * 丢弃的写法始终不放行。收起来而用户没点头：先问。
 */
export function discardReason(hit) {
  if (hit.kind === "stash") {
    return "Qiao blocked this command before it ran: git stash takes the uncommitted changes out of the working tree, and they may be the user's own work in progress. " +
      "Ask the user first with ask_user, naming the files; once they say yes, git stash push of those files is allowed in this conversation. Do not move the changes away by another route.";
  }
  return `Qiao blocked this command before it ran: ${hit.what} throws away changes that are not committed, and they may be the user's own work. ` +
    "Do not retry it in another form or with another tool, and do not move the changes away by another route. Tell the user which files have uncommitted changes and ask what to do with them with ask_user; " +
    "once they say yes, and if they want them gone, put them aside with `git stash push -- <files>` (add -u for untracked files) so they can be brought back, instead of discarding them. " +
    "This block applies with full access too.";
}
