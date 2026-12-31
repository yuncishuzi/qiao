/**
 * 存下做成了的实时程序（用户 12-20）：宿主当场写的（lib/live-draft.js 草稿）、大模型自己写了交来的（task 的 policy 附 live 声明），
 * 在实时区域上把事做成了，宿主存一份，下次同一个应用、同一个窗口标题，observe、act、task 的结果里提一句可以用。
 * 回合类的程序（经 bash 一步步跑的）另存在 lib/programs.js，这里只管实时通道的。
 *
 * - 只存做成了的（门槛在 live-draft.js liveWon）：live.js 回做成、停下原因是程序说做完或声明了 timed 到时间且一直有动作、
 *   这一趟没有程序的问题，帧数和有动作的帧数够。宿主因焦点、窗口、对话框停下的、程序出过错的都不存。
 * - 存的：程序文件的副本（就是在沙箱里跑的那一份，单个文件）、sha256、它的 live 声明（存和读回来都过 checkLive）、
 *   当时的点击许可（区域、窗口大小、许不许点）、应用名、窗口标题、goal 摘要、区域形状（范围、行列）。
 * - 不自动接手（同 programs.js 的理由：同一个窗口换了要求，存过的照跑会做错）：结果里提一句，大模型觉得合用才在前台 task 里写
 *   policy: "live <编号>" 加 board。
 * - 用的时候（index.js、live-draft.js createLiveRunner）：先核指纹，对不上不用（这一条删掉）；再复制进草稿目录、核一次指纹，
 *   仍旧在 strict 沙箱里常驻跑、走 playLive，同样的键白名单；点击许可按这次的 board 重新判定（clickAllowed），
 *   存下的声明里没有的点击也不会因为这次区域小就多出来。第一帧前在刚截的几帧上离线试一次（便宜，几百毫秒）。
 *   跑起来因程序原因没做成记一次失败，连着 MAX_FAILS 次删掉；做成了清零。宿主停下的不算。
 * - 无痕会话不存、不记（index.js 判断，同回合类）。
 * - 存在 `$DSH_HOME/qiao-desktop/programs/live/`（index.json 和程序副本，目录只给自己读写，不上云）。只用 Node 标准库。
 */

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { basename, extname, join } from "node:path";
import { wordsOf } from "./programs.js";
import { checkLive } from "./solvers.js";

/** 最多存几条、单个程序最大多少字节（当场写的程序十几 KB；大模型写的单文件也够）。 */
export const LIVE_MAX_ALL = 30;
export const LIVE_MAX_BYTES = 256 * 1024;
/** 连着几次程序原因没做成就删掉。 */
const MAX_FAILS = 2;
/** 区域位置、大小差在这么多点以内（行列一样）算同一块区域：存的时候替换，用的时候认。 */
export const SHAPE_SLACK = 8;
/** 一个窗口最多提几条（最近用过的在前）。 */
export const HINT_MAX = 2;

/** policy 写存过的实时程序：live 加 16 位编号（指纹的前 16 位）。 */
export const LIVE_COMMAND = /^live [0-9a-f]{16}$/;

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

/** 应用、窗口：比的时候不分大小写、空白（同 programs.js）。 */
function keyOf(app, window) {
  const n = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return `${n(app)}\n${n(window)}`;
}

/**
 * 两块区域算不算同一块：x、y、宽、高各差不超过 SHAPE_SLACK 点，行列一样（都没给也算一样）。
 * 同一个窗口里相近的区域存的时候替换旧的；用的时候 board 和存的对不上就不用（不算程序的问题）。
 */
export function sameShape(a, b) {
  if (!a?.rect || !b?.rect) return false;
  if (!a.rect.every((v, i) => Math.abs(v - b.rect[i]) <= SHAPE_SLACK)) return false;
  return (a.rows ?? null) === (b.rows ?? null) && (a.cols ?? null) === (b.cols ?? null);
}

/** 行列：都没给（null），或者都是 2～64 的整数（同 live-draft.js gridOf 的范围）。 */
const gridOk = (rows, cols) => (rows === null && cols === null) || [rows, cols].every((v) => Number.isInteger(v) && v >= 2 && v <= 64);

/**
 * 大模型交来的实时程序命令：只认「node [以 - 开头的选项] 绝对路径的 .mjs/.js 文件」，后面不能再有参数。
 * 程序在 strict 沙箱里只读得到它自己（复制进草稿目录的那一份），所以只能是单个文件、只用 node 内置模块。
 * @returns 程序文件的绝对路径，不认是 null
 */
export function liveScriptOf(command) {
  const words = wordsOf(command);
  if (!words || words.length < 2 || !/^node(?:\.exe)?$/i.test(words[0].split(/[\\/]/).pop())) return null;
  let i = 1;
  while (i < words.length && words[i].startsWith("-")) i += 1;
  if (i !== words.length - 1) return null;
  const path = words[i];
  if (!path.startsWith("/") || ![".mjs", ".js"].includes(extname(path))) return null;
  return path;
}

/**
 * 读大模型交来的程序文件（单个、不超过 LIVE_MAX_BYTES）。
 * @returns `{ text（Buffer）, sha }`，读不了、不认是 `{ why }`
 */
export async function readLiveScript(fs, command) {
  const path = liveScriptOf(command);
  if (!path) return { why: "只认 node 加绝对路径的单个 .mjs/.js 文件" };
  // 符号链接、不是普通文件的不收（复审 12-20：免得宿主替它读到别处的文件、或者卡在管道上）。
  // 先 lstat 看一眼，再不跟链接、不阻塞地打开，打开的这个再 fstat 一次（lstat 之后被换成链接也打不开）。
  let fh = null;
  try {
    const ls = await fs.lstat(path);
    if (ls.isSymbolicLink()) return { why: "程序文件不能是链接" };
    if (!ls.isFile()) return { why: "不是普通文件" };
    fh = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const st = await fh.stat();
    if (!st.isFile()) return { why: "不是普通文件" };
    if (st.size > LIVE_MAX_BYTES) return { why: "程序文件太大" };
    const text = await fh.readFile();
    if (text.length > LIVE_MAX_BYTES) return { why: "程序文件太大" };
    return { text, sha: sha(text) };
  } catch {
    return { why: "程序文件读不到" };
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** 副本的文件名：指纹前 16 位加 .mjs（index.json 读回来不全信）。 */
const COPY_NAME = /^[0-9a-f]{16}\.mjs$/;

/** 读回来的一条合不合规矩：名字和指纹对得上、声明过 checkLive、形状和点击许可是数。 */
function valid(p) {
  if (!p || typeof p !== "object" || typeof p.name !== "string" || !COPY_NAME.test(p.name)) return false;
  if (typeof p.sha !== "string" || !/^[0-9a-f]{64}$/.test(p.sha) || p.name !== `${p.sha.slice(0, 16)}.mjs`) return false;
  if (typeof p.key !== "string" || !checkLive(p.spec)) return false;
  const r = p.shape?.rect;
  if (!Array.isArray(r) || r.length !== 4 || !r.every((v) => Number.isInteger(v) && v >= 0)) return false;
  return gridOk(p.shape.rows ?? null, p.shape.cols ?? null);
}

/**
 * @param deps.dir - 存放的目录；deps.fs - node:fs/promises；deps.now - () => ms；deps.log - 记一行
 */
export function createLiveStore({ dir, fs, now = () => Date.now(), log = () => {} }) {
  const file = join(dir, "index.json");
  let cache = [];
  let readonly = false;
  let loading = null;
  let chain = Promise.resolve();
  const pathOf = (e) => join(dir, e.name);
  const commandOf = (e) => `live ${e.name.slice(0, 16)}`;
  const boardOf = (e) => e.shape.rect.join(" ") + (e.shape.rows ? ` ${e.shape.rows} ${e.shape.cols}` : "");
  const view = (e) => (e ? { ...e, command: commandOf(e), board: boardOf(e) } : null);
  const load = () => {
    loading ??= (async () => {
      try {
        const data = JSON.parse(await fs.readFile(file, "utf8"));
        // 声明读回来再过一次 checkLive（index.json 不全信）。
        cache = Array.isArray(data?.programs) ? data.programs.filter(valid).map((p) => ({ ...p, spec: checkLive({ ...p.spec, start: undefined }) })) : [];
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
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ version: 1, programs: cache }, null, 2), { mode: 0o600 });
      await fs.rename(tmp, file);
    }).catch((error) => log(`live programs: write failed: ${error?.message ?? error}`));
    return chain;
  };
  const drop = async (entry) => {
    cache = cache.filter((p) => p !== entry);
    if (!cache.some((p) => p.name === entry.name)) await fs.rm(pathOf(entry), { force: true }).catch(() => {});
  };
  const find = (entry) => cache.find((p) => p.key === entry?.key && p.sha === entry?.sha && p.name === entry?.name);
  const read = async (entry) => {
    try {
      const text = await fs.readFile(pathOf(entry));
      return sha(text) === entry.sha ? text : null;
    } catch { return null; }
  };
  return {
    load,
    /** 这个应用、窗口存过的实时程序（结果里提一句用）：最近用过的在前，最多 max 条。 */
    forWindow(app, window, max = HINT_MAX) {
      if (!String(window ?? "").trim()) return [];
      const key = keyOf(app, window);
      return cache.filter((p) => p.key === key).sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0)).slice(0, max).map(view);
    },
    /** 存过的这条是不是这个应用、这个窗口的（用之前核，别的窗口的不用）。 */
    fits(entry, app, window) {
      return Boolean(entry) && entry.key === keyOf(app, window);
    },
    /** policy 写的 live <编号> 是存过的哪一条。 */
    byCommand(command) {
      const c = String(command ?? "").trim();
      return LIVE_COMMAND.test(c) ? view(cache.find((p) => commandOf(p) === c)) : null;
    },
    /** 存过的程序文件还是存的时候那个（没被改、没删）。 */
    async intact(entry) {
      return (await read(entry)) !== null;
    },
    /** 读存过的程序（核过指纹）：`{ text, sha, live }`，对不上是 null。 */
    async read(entry) {
      const text = await read(entry);
      return text ? { text, sha: entry.sha, live: entry.spec } : null;
    },
    /** 指纹对不上、不能再用的：删掉。 */
    async forget(entry) {
      await load();
      const e = find(entry);
      if (!e) return;
      await drop(e);
      await write();
    },
    /**
     * 存一个做成了的实时程序。
     * @param p - `{ app, window, text（程序全文）, spec（live 声明）, board（{ rect, rows, cols }）, click（这次许不许点）, bounds（窗口大小）, goal, frames, acts }`
     * @returns 存好的那条，存不了是 null
     */
    async save({ app, window, text, spec, board, click = false, bounds = null, goal = "", frames = 0, acts = 0 }) {
      await load();
      if (readonly || !text || !String(window ?? "").trim()) return null;
      const buf = Buffer.isBuffer(text) ? text : Buffer.from(String(text));
      if (buf.length > LIVE_MAX_BYTES) return null;
      // 声明再过一次 checkLive；这次不许点的，存下的声明里也不带点击。
      const decl = checkLive({ ...spec, start: undefined, ...(click ? {} : { click: [] }) });
      const rect = board?.rect;
      if (!decl || !Array.isArray(rect) || rect.length !== 4 || !rect.every((v) => Number.isInteger(v) && v >= 0)) return null;
      const rows = Number.isInteger(board.rows) ? board.rows : null, cols = Number.isInteger(board.cols) ? board.cols : null;
      if (!gridOk(rows, cols)) return null;
      const hash = sha(buf);
      const name = `${hash.slice(0, 16)}.mjs`;
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      // 先写临时文件再换名：正在读同一份副本的不会读到一半。
      const copy = join(dir, name);
      const tmp = `${copy}.${process.pid}.tmp`;
      await fs.writeFile(tmp, buf, { mode: 0o600 });
      await fs.rename(tmp, copy);
      const shape = { rect: rect.slice(), rows, cols };
      const entry = {
        key: keyOf(app, window), app: String(app ?? ""), window: String(window ?? ""), name, sha: hash, spec: decl, shape,
        // 存的时候的点击许可（只是记着；用的时候按那次的 board 重新判定）。
        permit: { click: Boolean(click), rect: rect.slice(), window: bounds ? [Math.floor(bounds.width ?? 0), Math.floor(bounds.height ?? 0)] : null },
        goal: String(goal).slice(0, 200), frames, acts, wins: 1, fails: 0, savedAt: now(), usedAt: now(),
      };
      // 同一个窗口、相近的区域（sameShape）：新的替换旧的。
      const old = cache.find((p) => p.key === entry.key && sameShape(p.shape, shape));
      if (old) {
        entry.wins += old.name === name ? old.wins ?? 0 : 0;
        cache = cache.filter((p) => p !== old);
        if (old.name !== name && !cache.some((p) => p.name === old.name)) await fs.rm(pathOf(old), { force: true }).catch(() => {});
      }
      cache = [entry, ...cache.filter((p) => !(p.key === entry.key && p.name === name))];
      // 满了淘汰最久没用过的。
      while (cache.length > LIVE_MAX_ALL) await drop(cache.reduce((a, b) => ((b.usedAt ?? 0) < (a.usedAt ?? 0) ? b : a)));
      await write();
      return view(entry);
    },
    /** 用过一次：做成了清掉失败次数；程序原因没做成记一次，连着 MAX_FAILS 次删掉。 */
    async used(entry, ok) {
      await load();
      const e = find(entry);
      if (!e) return;
      e.usedAt = now();
      if (ok) { e.wins = (e.wins ?? 0) + 1; e.fails = 0; }
      else if ((e.fails = (e.fails ?? 0) + 1) >= MAX_FAILS) await drop(e);
      await write();
    },
    all: () => cache.map(view),
  };
}
