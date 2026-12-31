/**
 * 存下验证过的程序（policy，lib/policy.js）：模型写的程序在真局面上把事做成了，宿主把它存一份，
 * 下次同一个应用、同一个窗口、局面一样（几行几列的格子、图案块、散着的块）的连续活，一开始就由它接手，
 * 不用快模型先摸索，也不用模型再写一遍（用户 12-19：格子盘面这种解法固定，不用每次重写再验算）。
 *
 * - 只存做成了的：task 结果是做成了，最后接手的那个程序自己走了至少 MIN_STEPS 步，这一轮里没崩过。
 *   崩过、一直原地不动、被换回快模型的都不存（用户：别把有问题的也学进去了）。
 * - 存的是程序文件的一份副本（命令里那个绝对路径的文件，只认一个）和它的指纹；命令改成指向副本。
 *   副本存好先在最后那个局面上跑一次，跑不出下一步就不存。
 * - 用之前核对指纹，对不上（被改过、删了）不用。在真局面上崩了记一次失败，连着 MAX_FAILS 次删掉，让模型重写。
 *   同一个窗口做成了新的程序，替换旧的。
 * - 不自动接手（12-19 复审：同一个窗口换了要求——开新局、拼更大的数——存过的程序照跑会做错）：observe、act、task
 *   的结果里说一句这个窗口存过哪个程序，大模型觉得合用就在 task 里写 policy: 那条命令。
 * - 只存「解释器 [选项] 绝对路径的程序文件」这种命令，程序正文里不能再引用别的绝对路径：存下的指纹只管这一个文件。
 *   存的是程序第一次在真局面上跑成时的内容；之后文件被改过就不存（跑过的不是存下的那份）。
 * - 不内置任何应用的解法：存的都是模型自己写、在这台电脑上验证过的。
 *
 * 存在 `$DSH_HOME/qiao-desktop/programs/`（index.json 和程序副本，这个工作区，不上云）。只用 Node 标准库。
 */

import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";

export const MIN_STEPS = 5;
const MAX_FAILS = 2;
const MAX_ALL = 50;
const MAX_BYTES = 512 * 1024;

/** 局面的样子：程序只认它写的时候那种局面（4×4 的格子不能拿去玩 5×5 的）。 */
export function shapeOf(board) {
  const dims = (rows) => `${rows.length}x${rows[0]?.length ?? 0}`;
  if (Array.isArray(board?.grid) && board.grid.length) return `grid ${dims(board.grid)}`;
  if (Array.isArray(board?.blocks) && board.blocks.length) return `blocks ${dims(board.blocks)}`;
  if (Array.isArray(board?.tiles) && board.tiles.length) return "tiles";
  return "";
}

/** 应用、窗口：比的时候不分大小写、空白。 */
function keyOf(app, window) {
  const n = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return `${n(app)}\n${n(window)}`;
}

/**
 * 把一条命令拆成词，照 bash 的规则：只按空格、制表符、换行拆；单引号里原样；双引号里反斜杠只转义 $ ` " \ 和换行。
 * 带 $、反引号、通配、重定向、管道、~ 的不拆（存不了）。
 * @returns 词的数组，或 null
 */
export function wordsOf(command) {
  const s = String(command ?? "").trim();
  const out = [];
  let cur = "";
  let has = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) return null;
      cur += s.slice(i + 1, j);
      has = true;
      i = j;
    } else if (ch === "\"") {
      let j = i + 1;
      for (; j < s.length && s[j] !== "\""; j++) {
        if (s[j] === "$" || s[j] === "`") return null;
        if (s[j] === "\\" && j + 1 < s.length && "$`\"\\\n".includes(s[j + 1])) j++;
        cur += s[j];
      }
      if (j >= s.length) return null;
      has = true;
      i = j;
    } else if (ch === "\\" && i + 1 < s.length) {
      cur += s[++i];
      has = true;
    } else if (ch === " " || ch === "\t" || ch === "\n") {
      if (has) out.push(cur);
      cur = "";
      has = false;
    } else if ("$`*?[]{}|;&<>()~".includes(ch)) {
      return null;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out.length ? out : null;
}

/** 词拼回命令：要引的加单引号。 */
function quote(word) {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
}

/** 认的解释器（也可以写绝对路径，比如 /usr/bin/python3）。 */
const INTERPRETERS = /^(python3?(\.\d+)?|node|ruby|perl|php|lua|deno|bun)$/;

/** node 权限限制里放行读一个文件的选项（后面跟那个文件的路径）。 */
const READ_ONLY = "--allow-fs-read=";

/**
 * 能存的命令：「解释器 [以 - 开头的选项] 绝对路径的程序 [普通参数]」。程序以外的词不能像路径、不能是 X=… 赋值。
 * @returns `{ words, index, path }`，不能存是 null
 */
export function scriptOf(command) {
  const words = wordsOf(command);
  if (!words || words.length < 2 || !INTERPRETERS.test(basename(words[0]))) return null;
  let i = 1;
  while (i < words.length && words[i].startsWith("-")) i += 1;
  if (i >= words.length || !words[i].startsWith("/")) return null;
  // node 的权限限制只放行这个程序文件本身的（草稿就这么跑，lib/draft.js，12-19 复审）：不算别的路径，存副本时跟着换成副本的路径。
  const rest = words.slice(1).filter((w, k) => k + 1 !== i && w !== `${READ_ONLY}${words[i]}`);
  if (rest.some((w) => w.includes("/") || w.includes("="))) return null;
  return { words, index: i, path: words[i] };
}

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

/** 程序正文里引用了别的绝对路径（import、读数据）：指纹管不住，不存。 */
function otherPaths(text, self) {
  for (const m of text.matchAll(/["'`](\/(?:Users|tmp|private|var|home|opt|Volumes|etc|usr|Library|Applications)\/[^"'`\s]*)["'`]/g)) if (m[1] !== self) return true;
  return false;
}

/**
 * 读命令里的程序文件（存之前、每一步跑成时都读一次，看跑的是不是同一份）。
 * @returns `{ sha, buf }`，读不了、不能存是 null
 */
export async function readScript(fs, command) {
  const sc = scriptOf(command);
  if (!sc) return null;
  try {
    const st = await fs.stat(sc.path);
    if (!st.isFile() || st.size > MAX_BYTES) return null;
    const buf = await fs.readFile(sc.path);
    return { sha: sha(buf), buf };
  } catch { return null; }
}

/** 副本的文件名：只认 16 位十六进制加短扩展名（index.json 读回来不全信）。 */
const COPY_NAME = /^[0-9a-f]{16}(\.\w{1,7})?$/;

/**
 * @param deps.dir - 存放的目录；deps.fs - node:fs/promises；deps.now - () => ms；deps.log - 记一行
 */
export function createProgramStore({ dir, fs, now = () => Date.now(), log = () => {} }) {
  const file = join(dir, "index.json");
  let cache = [];
  let readonly = false;
  let loading = null;
  let chain = Promise.resolve();
  const pathOf = (e) => join(dir, e.name);
  // 跑的命令按存下的词现拼，程序那个词换成副本的路径（不信 index.json 里写的整条命令）。
  // 放行读程序文件的那个选项（--allow-fs-read=程序）也跟着换成副本，不然 node 读不到副本。
  const commandOf = (e) => e.words.map((w, i) => quote(i === e.index ? pathOf(e) : w === `${READ_ONLY}${e.words[e.index]}` ? `${READ_ONLY}${pathOf(e)}` : w)).join(" ");
  const valid = (p) => p && typeof p.name === "string" && COPY_NAME.test(p.name) && typeof p.sha === "string" && Array.isArray(p.words)
    && p.words.every((w) => typeof w === "string") && Number.isInteger(p.index) && p.index > 0 && p.index < p.words.length && typeof p.key === "string" && typeof p.shape === "string";
  const view = (e) => (e ? { ...e, file: pathOf(e), command: commandOf(e) } : null);
  const load = () => {
    loading ??= (async () => {
      try {
        const data = JSON.parse(await fs.readFile(file, "utf8"));
        cache = Array.isArray(data?.programs) ? data.programs.filter(valid) : [];
      } catch (error) {
        // 文件在但读不了：这一次运行里不写，免得把存好的覆盖掉。
        if (error?.code !== "ENOENT") readonly = true;
        cache = [];
      }
      return cache;
    })();
    return loading;
  };
  const write = () => {
    if (readonly) return Promise.resolve();
    chain = chain.then(async () => {
      await fs.mkdir(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ version: 2, programs: cache }, null, 2), { mode: 0o600 });
      await fs.rename(tmp, file);
    }).catch((error) => log(`programs: write failed: ${error?.message ?? error}`));
    return chain;
  };
  const drop = async (entry) => {
    cache = cache.filter((p) => p !== entry);
    if (!cache.some((p) => p.name === entry.name)) await fs.rm(pathOf(entry), { force: true }).catch(() => {});
  };
  const same = (entry) => cache.find((p) => p.key === entry.key && p.sha === entry.sha && p.name === entry.name);
  return {
    load,
    /** 这个应用、窗口存过的程序（不看局面；observe、act、task 的结果里提一句用）。 */
    forWindow(app, window) {
      if (!String(window ?? "").trim()) return [];
      const key = keyOf(app, window);
      return cache.filter((p) => p.key === key).map(view);
    },
    /** 模型写的 policy 正是存过的哪一条（存过的不用这个会话先跑过）。 */
    byCommand(command) {
      const c = String(command ?? "").trim();
      return view(cache.find((p) => commandOf(p) === c)) ?? null;
    },
    /** 存过的程序文件还是存的时候那个（没被改、没删）。 */
    async intact(entry) {
      try { return sha(await fs.readFile(pathOf(entry))) === entry.sha; } catch { return false; }
    },
    /**
     * 存一个做成了的程序。
     * @param p - `{ app, window, board, command, script, goal, steps, verify }`；script：第一次跑成时读到的 `{ sha, buf }`（readScript）；
     *   verify(command, board) → 跑得出下一步没有
     * @returns 存好的那条，存不了是 null
     */
    async save({ app, window, board, command, script, goal = "", steps = 0, verify }) {
      await load();
      if (readonly || !script?.buf) return null;
      const shape = shapeOf(board);
      const sc = scriptOf(command);
      if (!shape || !sc || !String(window ?? "").trim()) return null;
      if (otherPaths(script.buf.toString("utf8"), sc.path)) return null;
      const name = `${script.sha.slice(0, 16)}${extname(sc.path).slice(0, 8)}`;
      if (!COPY_NAME.test(name)) return null;
      const copy = join(dir, name);
      await fs.mkdir(dir, { recursive: true });
      // 先写临时文件再换名：正在读同一份副本的任务不会读到一半。
      const tmp = `${copy}.${process.pid}.tmp`;
      await fs.writeFile(tmp, script.buf, { mode: 0o600 });
      await fs.rename(tmp, copy);
      const entry = { key: keyOf(app, window), app: String(app ?? ""), window: String(window ?? ""), shape, words: sc.words, index: sc.index, name, sha: script.sha, goal: String(goal).slice(0, 200), steps, wins: 1, fails: 0, savedAt: now(), usedAt: now() };
      if (verify && !(await verify(commandOf(entry), board).catch(() => false))) {
        if (!cache.some((p) => p.name === name)) await fs.rm(copy, { force: true }).catch(() => {});
        return null;
      }
      const old = cache.find((p) => p.key === entry.key && p.shape === shape);
      if (old) {
        entry.wins += old.name === name ? old.wins ?? 0 : 0;
        cache = cache.filter((p) => p !== old);
        if (old.name !== name && !cache.some((p) => p.name === old.name)) await fs.rm(pathOf(old), { force: true }).catch(() => {});
      }
      cache = [entry, ...cache];
      while (cache.length > MAX_ALL) await drop(cache.at(-1));
      await write();
      return view(entry);
    },
    /** 用过一次：做成了清掉失败次数；崩了记一次，连着 MAX_FAILS 次删掉。 */
    async used(entry, ok) {
      await load();
      const e = same(entry);
      if (!e) return;
      e.usedAt = now();
      if (ok) { e.wins = (e.wins ?? 0) + 1; e.fails = 0; }
      else if ((e.fails = (e.fails ?? 0) + 1) >= MAX_FAILS) await drop(e);
      await write();
    },
    all: () => cache.map(view),
  };
}
