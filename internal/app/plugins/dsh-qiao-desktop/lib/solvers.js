/**
 * 解法包：常见的「每一步都要算」的玩法有现成的解法，不用模型现写程序（用户 12-19：省掉模型想解法的时间）。
 * 解法不写在插件里：一个解法一个目录 `<desktopHome>/solvers/<name>/`，里面 solver.json + 程序文件，以后由云端下发到这里
 * （源在 scripts/desktop/solver-packs/；build.mjs 生成随安装包带的那一份，启动时由 installBundled 装到本机；开发时用 install.mjs 手动装）。
 *
 * solver.json：
 *   { name, version, title, about, main（程序文件名）, runtime（"node"）, sha256（程序文件的）, arg（参数怎么写，给模型看）,
 *     parts?: { 文件名: sha256 }（main 之外还要加载的同目录程序文件，每个都核指纹）,
 *     match: { grid?: { square?, minSide?, maxSide?, values?: "pow2" | "int", oneEmpty? }, blocks?: true, tiles?: true, slot?: true, check?: true, live?: 实时盘面声明（见下） } }
 *   check：块状盘面点完交给包核对（lib/run.js prepareCheck）：宿主每轮把认出的块、每次点之前把要点的位置交给包的 step
 *     （局面带 check 字段），包回一行 JSON 说能不能点、为什么不点。宿主只负责取样（lib/patch.mjs），怎么认、怎么核对在包里。
 *   grid.oneEmpty：正好一个空格、其余是 1..格数−1 各一个（滑动拼数字那种；计算器、小键盘那种没有空格的数字格子不算）。
 *   live：前台实时盘面（lib/live.js）。宿主只认声明，不认解法名：
 *     { feed: "frames"（每轮截一张盘面像素交给解法）| "stream"（宿主连续截屏，按解法给的颜色类把每格认成一个字交给解法），
 *       keys?: [允许按的键]（只能是方向键、空格、单个字母或数字）, click?: ["left" | "right"]（允许的鼠标键，点只落在盘面里）,
 *       grid?: "need"（board 要给行列）| "maybe"（可给可不给，可写 auto 让解法自己量）| "none"（默认）,
 *       tick?: 两轮之间隔几毫秒（frames 用，10～1000，默认 65）, timed?: true（到时间就算做完，比如没有终局的连续活）,
 *       start?: "self"（解法自己处理开局：开局准备只看状态——有弹窗、已结束照旧拦，未开局时宿主不按不点，直接交给解法；
 *         页面上写的用法照旧带给解法。不写时宿主按页面上写的先开局，开起来了 setup 带 started。
 *         只对装好的解法包有效：模型当场写的、交来的、存下的实时程序的声明里去掉这一项，开局一律由宿主看）,
 *       prepare?: true（stream 用：开局之前先截一张给解法量盘面，量好了宿主才按开局键，见 lib/live.js 的 waiting） }
 * 程序和模型写的一样：标准输入读局面 JSON（lib/policy.js boardOf），标准输出写下一步；装着的解法由常驻进程跑（lib/resident.js）。
 * 模型在 policy 里写 `solver <name> [参数]`，宿主换成真的命令；常驻进程每次起之前（lib/resident.js）核对程序文件的指纹，
 * 对不上不起。程序在进程里只加载一次，所以不每一步都核。
 */
import { createHash } from "node:crypto";
import { join } from "node:path";

const NAME = /^[a-z][a-z0-9-]{0,30}$/;
const MAIN = /^[\w-]{1,40}\.(mjs|js)$/;
const SHA = /^[0-9a-f]{64}$/;
/** 实时盘面允许声明的键：不含回车、Esc、Tab 这类会确认对话框、换焦点的键。 */
const LIVE_KEY = /^(?:up|down|left|right|space|[a-z0-9])$/;
/** policy 里的写法：`solver merge`、`solver merge 1024`。参数只认简单的字（数、字母、点、横线）。 */
const SPEC = /^solver\s+([a-z][a-z0-9-]{0,30})(?:\s+([\w.-]{1,20}))?$/;

const power = (v) => Number.isInteger(v) && v >= 2 && (v & (v - 1)) === 0;
const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

/** solver.json 合不合规矩：合的回整理好的条目，不合回 null。 */
export function checkSolver(raw) {
  if (!raw || typeof raw !== "object") return null;
  const { name, main, runtime, sha256, match } = raw;
  if (!NAME.test(String(name ?? "")) || !MAIN.test(String(main ?? "")) || runtime !== "node") return null;
  if (!SHA.test(String(sha256 ?? ""))) return null;
  if (!match || typeof match !== "object" || !Object.keys(match).length) return null;
  const parts = checkParts(raw.parts, main);
  if (!parts) return null;
  const live = match.live === undefined ? null : checkLive(match.live);
  if (match.live !== undefined && !live) return null;
  const g = match.grid;
  if (g !== undefined && (typeof g !== "object" || (g.values !== undefined && !["pow2", "int"].includes(g.values)))) return null;
  if (g?.oneEmpty !== undefined && typeof g.oneEmpty !== "boolean") return null;
  return {
    name,
    version: Number(raw.version) || 1,
    title: String(raw.title ?? name).slice(0, 40),
    about: String(raw.about ?? "").slice(0, 160),
    arg: String(raw.arg ?? "").slice(0, 160),
    main,
    runtime,
    sha256,
    parts,
    match: { ...(live ? { live } : {}), grid: g ?? null, blocks: match.blocks === true, tiles: match.tiles === true, slot: match.slot === true, check: match.check === true },
  };
}

/** main 之外的程序文件：名字合规矩、指纹齐全、最多 8 个。没有回 {}，不合回 null。 */
function checkParts(parts, main) {
  if (parts === undefined) return {};
  if (!parts || typeof parts !== "object" || Array.isArray(parts)) return null;
  const list = Object.entries(parts);
  if (list.length > 8 || list.some(([f, sha]) => !MAIN.test(f) || f === main || !SHA.test(String(sha)))) return null;
  return Object.fromEntries(list);
}

/** 实时盘面的声明：合规矩回整理好的，不合回 null。 */
export function checkLive(live) {
  if (!live || typeof live !== "object" || Array.isArray(live)) return null;
  const { feed, keys = [], click = [], grid = "none", tick = 65, timed = false, pixels = null, start, prepare } = live;
  if (!["frames", "stream"].includes(feed)) return null;
  if (start !== undefined && start !== "self") return null;
  // prepare：开局之前就能先量盘面（lib/live.js 的 setup waiting）；只有连续画面用。
  if (prepare !== undefined && (typeof prepare !== "boolean" || feed !== "stream")) return null;
  if (!Array.isArray(keys) || keys.length > 16 || !keys.every((k) => LIVE_KEY.test(String(k)))) return null;
  if (!Array.isArray(click) || !click.every((b) => b === "left" || b === "right")) return null;
  if (feed === "stream" && click.length) return null; // 连续画面只发键
  if (!keys.length && !click.length) return null;
  if (!["need", "maybe", "none"].includes(grid)) return null;
  if (!Number.isInteger(tick) || tick < 10 || tick > 1000 || typeof timed !== "boolean") return null;
  // pixels：逐帧的盘面要多清楚（最长边多少像素，64–2048）；不写按 LIVE_FRAME_POINTS 总点数缩。只有 frames 用。
  if (pixels !== null && (feed !== "frames" || !Number.isInteger(pixels) || pixels < 64 || pixels > 2048)) return null;
  return { feed, keys: [...new Set(keys)], click: [...new Set(click)], grid, tick, timed, pixels, ...(start === "self" ? { start } : {}), ...(prepare ? { prepare: true } : {}) };
}

/** 局面合不合这个解法的 match（只看形状，不看窗口名、不看字）。 */
export function fits(match, board) {
  if (!board?.seen || match.live) return false; // 实时棋盘要先校准，不能按静态局面推荐
  if (match.grid) {
    const g = board.grid;
    if (!Array.isArray(g) || !g.length) return false;
    const rows = g.length;
    const cols = g[0]?.length ?? 0;
    if (g.some((row) => !Array.isArray(row) || row.length !== cols)) return false;
    const m = match.grid;
    if (m.square && rows !== cols) return false;
    if (m.minSide && Math.min(rows, cols) < m.minSide) return false;
    if (m.maxSide && Math.max(rows, cols) > m.maxSide) return false;
    const vals = g.flat().filter((v) => v !== null && v !== undefined && v !== "");
    if (!vals.length) return false;
    if (m.values === "pow2" && !vals.every(power)) return false;
    if (m.values === "int" && !vals.every(Number.isInteger)) return false;
    if (m.oneEmpty) {
      const total = rows * cols;
      if (vals.length !== total - 1) return false;
      const seen = new Set(vals);
      if (seen.size !== vals.length || !vals.every((v) => Number.isInteger(v) && v >= 1 && v < total)) return false;
    }
  }
  if (match.blocks && !(Array.isArray(board.blocks) && board.blocks.flat().some((v) => v))) return false;
  if (match.tiles && !(Array.isArray(board.tiles) && board.tiles.length)) return false;
  if (match.slot && !Array.isArray(board.slot)) return false;
  return true;
}

/**
 * 本机装着的解法。
 * @param p - `{ dir, fs, node（跑程序的 node，默认这个进程的）, log }`
 */
export function createSolverStore({ dir, fs, node = process.execPath, log = () => {} }) {
  let entries = [];
  const fileOf = (e) => join(dir, e.name, e.main);
  const shaOf = async (file) => {
    try { return createHash("sha256").update(await fs.readFile(file)).digest("hex"); } catch { return null; }
  };
  /** 程序文件和每个附带文件的指纹都对得上。 */
  const intact = async (e) => {
    if ((await shaOf(fileOf(e))) !== e.sha256) return false;
    for (const [f, sha] of Object.entries(e.parts ?? {})) if ((await shaOf(join(dir, e.name, f))) !== sha) return false;
    return true;
  };
  return {
    /** 读一遍目录：坏的、指纹对不上的不用。 */
    async load() {
      const out = [];
      let names = [];
      try { names = await fs.readdir(dir); } catch { names = []; }
      for (const name of names) {
        if (!NAME.test(name)) continue;
        let raw;
        try { raw = JSON.parse(await fs.readFile(join(dir, name, "solver.json"), "utf8")); } catch { continue; }
        const e = checkSolver(raw);
        if (!e || e.name !== name) { log(`操作策略 ${name}：solver.json 不合规矩，不用`); continue; }
        if (!(await intact(e))) { log(`操作策略 ${name}：程序文件的指纹对不上，不用`); continue; }
        out.push(e);
      }
      entries = out;
      return out;
    },
    all: () => entries.slice(),
    /** 合这个局面的解法。 */
    matching: (board) => entries.filter((e) => fits(e.match, board)),
    /**
     * policy 写的 `solver <name> [参数]` → `{ entry, command, check }`；不是这种写法、没装这个解法回 null。
     * command 是真跑的命令；check() 核对指纹（常驻进程每次起之前调）。
     */
    commandFor(policy) {
      const m = SPEC.exec(String(policy ?? "").trim());
      if (!m) return null;
      const entry = entries.find((e) => e.name === m[1]);
      if (!entry) return null;
      const file = fileOf(entry);
      return {
        entry,
        file,
        arg: m[2] ?? null,
        command: `${quote(node)} ${quote(file)}${m[2] ? ` ${m[2]}` : ""}`,
        check: () => intact(entry),
      };
    },
  };
}

/**
 * 把随安装包带的解法（from，scripts/desktop/solver-packs/build.mjs 生成）装到本机（dir）：没装过的、本机版本低的才写。
 * - 本机的版本一样或更高：不动（可能是云端下发的、手动装的新版）。更高的连指纹对不上也不动，照旧不用它。
 * - 本机版本不高、又用不了的（写到一半断了、solver.json 坏了、指纹对不上）：重装。
 * - 带的这份先按同样的规矩核对，对不上不装。先写程序再写 solver.json，都是临时文件改名：断在中间时指纹对不上，不会被用，下次重装。
 * @returns 装了的名字。一个装不上不影响别的。
 */
export async function installBundled({ from, dir, fs, log = () => {} }) {
  const shaOf = (b) => createHash("sha256").update(b).digest("hex");
  /** 一个目录里的解法：{ raw, entry（合规矩才有）, files（指纹都对得上才有）}；没有 solver.json 或读不出来回 null。 */
  const readOne = async (at, name) => {
    let raw;
    try { raw = JSON.parse(await fs.readFile(join(at, name, "solver.json"), "utf8")); } catch { return null; }
    const entry = checkSolver(raw);
    if (!entry || entry.name !== name) return { raw, entry: null, files: null };
    const files = new Map();
    for (const [f, sha] of [...Object.entries(entry.parts), [entry.main, entry.sha256]]) {
      const body = await fs.readFile(join(at, name, f)).catch(() => null);
      if (!body || shaOf(body) !== sha) return { raw, entry, files: null };
      files.set(f, body);
    }
    return { raw, entry, files };
  };
  let names = [];
  try { names = (await fs.readdir(from)).filter((n) => NAME.test(n)); } catch { return []; }
  const done = [];
  for (const name of names) {
    try {
      const ours = await readOne(from, name);
      if (!ours?.files) { log(`操作策略 ${name}：随包带的这份对不上，不装`); continue; }
      const local = await readOne(dir, name);
      const version = local?.entry?.version ?? (Number(local?.raw?.version) || 0);
      if (local && (version > ours.entry.version || (version === ours.entry.version && local.files))) continue;
      const to = join(dir, name);
      await fs.mkdir(to, { recursive: true });
      const put = async (f, body) => {
        const tmp = join(to, `${f}.${process.pid}.tmp`);
        await fs.writeFile(tmp, body, { mode: 0o644 });
        await fs.rename(tmp, join(to, f));
      };
      for (const [f, body] of ours.files) await put(f, body);
      await put("solver.json", `${JSON.stringify(ours.raw, null, 2)}\n`);
      done.push(name);
    } catch (error) {
      log(`操作策略 ${name}：没装上（${error?.code ?? error?.name ?? "error"}）`);
    }
  }
  return done;
}

/** 写的是不是解法（`solver …`）：是的话没装也不该当程序去找 bash 跑过没有。 */
export function isSolverSpec(policy) {
  return SPEC.test(String(policy ?? "").trim());
}
