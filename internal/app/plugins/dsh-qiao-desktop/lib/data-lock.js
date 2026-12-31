/**
 * 同一份数据同一时间只有一个 Qiao 在用：盯消息、改账本之前都要先占着，两边各写各的会把对方记下的盖掉。
 * 还有一把是这台电脑上的（seatFile）：登录不同账号的 Qiao 数据各是各的，看着的却是同一个桌面。
 *
 * 占着靠系统的文件锁（SQLite 的独占事务，文件是空的）：占着的那个崩了、断电，系统马上放开。
 * 这个进程里别用 fs 打开那个文件：macOS 上关掉它的任何一个句柄，锁就没了；只看路径（stat）没事。
 * 出了别的错（目录写不了）按占不到算。
 */
import { mkdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const BUSY = 5;
/** 另一边可能只是在存一笔，等一下再试。 */
const RETRY_MS = 40;

/** @param o.file - 占着哪个文件 */
export function createOwner({ file, log = () => {} }) {
  let db = null;
  let ino = null;
  let count = 0;
  let turn = 0;
  let other = false; // 是别的 Qiao 占着，不是出错
  let told = "";
  const inoOf = () => { try { return statSync(file, { bigint: true }).ino; } catch { return null; } };
  /** 占着，而且还是这份数据：恢复备份会把整个目录换掉，那就不算了。 */
  const mine = () => count > 0 && db?.isTransaction === true && ino !== null && inoOf() === ino;
  function lock() {
    let one = null;
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      one = new DatabaseSync(file);
      one.exec("PRAGMA journal_mode=MEMORY"); // 不在旁边多留一个文件
      one.exec("BEGIN EXCLUSIVE");
      [db, ino, other, told, turn] = [one, inoOf(), false, "", turn + 1];
      return true;
    } catch (error) {
      try { one?.close(); } catch { /* 没打开 */ }
      other = error?.errcode === BUSY;
      const why = other ? "another Qiao has it" : `failed (${error?.errcode ?? error?.code ?? "error"})`;
      if (why !== told) log(`data lock: ${why}`);
      told = why;
      return false;
    }
  }
  /** 占上，回放开用的函数；占不到回 null。可以套着占，最后一个放开才真的放。 */
  function take() {
    if (count ? !mine() : !lock()) return null;
    count += 1;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      count -= 1;
      if (count) return;
      const was = db;
      db = null;
      try { was.close(); } catch (error) { log(`data lock: not closed (${error?.code ?? "error"})`); }
    };
  }
  return {
    take, mine,
    held: () => count > 0,
    /** 占着的是第几次，没占着是 0：同一次里别人写不了，不用再看盘上变没变。 */
    turn: () => (count ? turn : 0),
    /** 上次要占的时候，别的 Qiao 占着。 */
    other: () => other,
    /** 占不到的隔一会儿再试，最多等这么久。 */
    async taking(ms = 600) {
      for (const until = Date.now() + ms; ;) {
        const off = take();
        if (off || count || Date.now() >= until) return off;
        await new Promise((ok) => { setTimeout(ok, RETRY_MS); });
      }
    },
  };
}

/**
 * 这台电脑上那把放在哪：各账号的目录外面那一层（外壳 workspace.go 的 accounts），同一个系统用户的 Qiao 都是这一个。
 * @param o.accountDir - QIAO_ACCOUNT_DIR；没有就从 home（accounts/<账号>/<团队>、旧的 workspaces/<团队>）往上找。
 * @returns 开发时自己指定了数据目录、看不出总目录在哪的是 null：只有数据那一把
 */
export function seatFile({ accountDir = "", home = "" }) {
  const up = dirname(home);
  const all = accountDir ? dirname(accountDir) : basename(up) === "workspaces" ? join(dirname(up), "accounts") : basename(dirname(up)) === "accounts" ? dirname(up) : "";
  return all ? join(all, "serving.lock") : null;
}

/** 几把一起占：少一把都不算，占到的放回去。null 的不算在内。 */
export function together(...owners) {
  const all = owners.filter(Boolean);
  return {
    async taking(ms) {
      const got = [];
      for (const one of all) {
        const off = await one.taking(ms);
        if (!off) { for (const back of got) back(); return null; }
        got.push(off);
      }
      return () => { for (const back of got.splice(0).reverse()) back(); };
    },
    mine: () => all.every((one) => one.mine()),
    held: () => all.some((one) => one.held()),
    /** 占着的里面有不算数了的。 */
    lost: () => all.some((one) => one.held() && !one.mine()),
    other: () => all.some((one) => !one.held() && one.other()),
  };
}

/** 占不到时改数据的都抛这个。 */
export const taken = () => Object.assign(new Error("别的 Qiao 正在用这份数据"), { code: "elsewhere" });

/** 文件换过没有：每次写都是写临时文件再改名。没有这个文件是 ""，看不了是 null。 */
export async function stampOf(fs, file) {
  try { const s = await fs.stat(file); return `${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`; } catch (error) { return error?.code === "ENOENT" ? "" : null; }
}
