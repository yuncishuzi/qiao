/**
 * Bot 也能做工作台（设计稿 §16，用户 12-12）：工具 workbench_make { id, label, edit? }，在 qiao-bot 的按需工具组
 * `workbench-make` 里（没加载时 Bot 看不到，「创建工作台」技能也看不到）。
 *
 * - 只认用户本人这次请求里的话（qiao-bot 的 ownRequestOf：本机、手机、用户自己电脑上打的字，引用的「> …」去掉；
 *   IM、同事、Bot 写的都不算）。说了「做 / 改 … 工作台」才直接放行；认不准、轻框架关着（没有本人的标记）时在用户的
 *   聊天里弹宿主自己的卡「<Bot>要做一个工作台『<label>』，要吗？」。同事在共享群里发起的活不做。
 * - 写到哪：只有 `<工作台目录>/user/<id>/` 这一个文件夹，由宿主加进这个 Bot 会话的可写目录（qiao-bot 的
 *   allowWriteFolder：这次请求里有效、每次调用前核对还是真实路径上的普通文件夹）。整个工作台目录不开放。
 * - 改已有的：只能改这个 Bot 做的（记在 <工作台目录>/made.json），或者用户在自己的话里点了名的那一个；带 kind.js 的
 *   （信任过的、会跑程序的）不让 Bot 改。
 * - 新的 id 不能和云端、开发目录的工作台一样，也不能是 user/ 下已经有的别的文件夹（试用的项目、别人做的）。
 * - 做好的包照常从 user/ 热加载（不加载 kind.js）；加载上之后给做它的 Bot 打开（index.js 的 ensureEnabled）。
 */
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { isWorkbenchId } from "./trust.js";
import { botIdOf, runtime } from "./bot.js";
import { sessionCwd } from "./tool.js";

export const MAKE_TOOL = "workbench_make";
export const MAKE_GROUP = "workbench-make";
/** made.json 的锁：最多等多久、多久没放算死锁。 */
const LOCK_WAIT_MS = 3000;
const LOCK_STALE_MS = 10_000;
/** 等用户在卡上点多久。 */
export const CARD_MS = 10 * 60_000;

/** 「做 / 改 / 加 + 工作台」，一句话里（和 qiao-bot tool-scope 的 MAKE_WORKBENCH 一样）。 */
export const MAKE_WORDS = /(?:做|改|加|建|弄|搞|写|创建|新建|修改|调整|优化|完善)[^。！？!?\n]{0,16}工作台|工作台[^。！？!?\n]{0,8}(?:做|改|加|建|弄|搞|写|换|调)|\b(?:make|build|create|change|edit)\b[^.!?\n]{0,30}\bworkbench/i;
/** 改的意思（点名改一个工作台时和名字一起出现）。 */
const CHANGE_WORDS = /做|改|加|建|弄|搞|写|换|调|删|修|优化|完善|make|build|change|edit|fix|add/i;
// 用户要撤销上一次的改动（用户 12-12：不放「撤销」按钮，用户会直接跟 AI 说）。
const UNDO_WORDS = /撤销|撤回|还原|恢复原样|恢复成|改回|换回|变回|回到(?:原来|之前|刚才)|原来的样子|之前的样子|\bundo\b|\brevert\b|\broll ?back\b/i;
// 撤销说的是工作台的改动（不是「撤回那条消息」）：同一句里要有改动、工作台、刚才、原来这类词，或点了工作台的名（复审 12-12）。
const UNDO_ABOUT = /改动|修改|改的|改了|改成|改回|工作台|页面|界面|刚才|刚刚|上次|这次|原来|之前|原样|\bchange|\bworkbench|\bedit/i;
/**
 * 只是快速的「不」：这些话在时一律不自动放行（弹卡，或模型读出「不要」就不做）。说到工作台（或它的名字）的一句里有
 * 否定、疑问（不需要做工作台、工作台不做了、我没让你做、为什么要做、做得怎么样、don't create）、只是在说做好的
 * （加班做的工作台），或者这次请求里有一句收回（算了、先不做了、改天再说）。宁可多弹卡。「要」由模型判（§16 复审）。
 */
const NEG = /不|没|别|甭|莫|勿|算了|改天|回头|以后再|为什么|为啥|怎么样|如何|吗|呢|？|\?|\b(?:don'?t|do not|never|no|not|why|stop|cancel)\b/i;
const TAKE_BACK = /算了|先不|不做了|不弄了|不用了|不要了|不改了|别做了|别改了|别弄了|改天|回头再|以后再说|取消|never ?mind|\bcancel\b|\bforget it\b|\bnot now\b/i;
const DESCRIBED = /(?:做|改|写|弄|搞|建)(?:好|完|过)?的工作台/;
const MENTIONED = /工作台|workbench/i;

const sentences = (text) => String(text ?? "").split(/[。！？!?\n；;]+/).map((s) => s.trim()).filter(Boolean);

/** 要做之后又说的「停」：在最后一句要做的话后面，这些词一出现就不自动放行（不管提没提工作台，复审 12-12）。 */
const STOP = /先别|不做|停|等等|等一下|改主意|我自己来|你别动|别动|\bwait\b|\bno\b|\bactually\b|\bhold on\b/i;

/** 用户本人的话里有不能自动放行的（见上）。纯函数。 */
export function wordsHold(own, pack = {}) {
  const lines = (own ?? []).flatMap((text) => sentences(text));
  // 撤销：说撤销的那句带否定（「别撤销」「不用改回去」），或最后一句撤销之后又喊停（复审 12-12）。
  if (pack.undo === true) {
    if (lines.some((line) => TAKE_BACK.test(line) || (UNDO_WORDS.test(line) && NEG.test(line)))) return true;
    const lastUndo = lines.findLastIndex((line) => UNDO_WORDS.test(line));
    return lastUndo !== -1 && lines.slice(lastUndo + 1).some((line) => NEG.test(line) || STOP.test(line));
  }
  if (lines.some((line) => TAKE_BACK.test(line) || ((MENTIONED.test(line) || namedIn(line, pack)) && (NEG.test(line) || DESCRIBED.test(line))))) return true;
  // 最后一句要做（改）的话之后，又说了带否定、喊停的话。
  const last = lines.findLastIndex((line) => MAKE_WORDS.test(line) || (pack.edit === true && namedIn(line, pack) && CHANGE_WORDS.test(line)));
  return last !== -1 && lines.slice(last + 1).some((line) => NEG.test(line) || STOP.test(line));
}

/** 用户本人的话里有一句要做（改的时候：或点名要改）这个工作台：才值得请模型判。纯函数。 */
export function wordsAsk(own, { id, label, edit = false, undo = false } = {}) {
  return (own ?? []).some((text) => sentences(text).some((line) => (undo ? UNDO_WORDS.test(line) && (UNDO_ABOUT.test(line) || namedIn(line, { id, label })) : MAKE_WORDS.test(line)) || (edit && !undo && namedIn(line, { id, label }) && CHANGE_WORDS.test(line))));
}

/** 这句话点了这个工作台的名（id 或名字；名字至少两个字）。纯函数。 */
export function namedIn(text, { id, label } = {}) {
  const line = String(text ?? "");
  if (typeof label === "string" && label.trim().length >= 2 && line.includes(label.trim())) return true;
  if (typeof id === "string" && id !== "" && new RegExp(`(?:^|[^a-z0-9-])${id.replace(/[-]/g, "\\-")}(?:$|[^a-z0-9-])`, "i").test(line)) return true;
  return false;
}

/** 用户本人的话里点名要改这个工作台（同一句里有名字、有改的意思、没有否定）。纯函数。 */
export function namedByUser(own, pack) {
  return !wordsHold(own, pack) && (own ?? []).some((text) => sentences(text).some((line) => namedIn(line, pack) && (CHANGE_WORDS.test(line) || UNDO_WORDS.test(line))));
}

/**
 * 「哪个 Bot 做了哪个工作台」：<工作台目录>/made.json `{ [id]: { botId, label, at, enabled } }`。先写临时文件再改名。
 */
export function createMade(file) {
  const read = () => {
    try {
      const data = JSON.parse(readFileSync(file, "utf8"));
      return data !== null && typeof data === "object" && !Array.isArray(data) ? data : {};
    } catch {
      return {};
    }
  };
  // 几个工作区的进程共用这一份：读、改、写整个包在一把锁里（<file>.lock，O_EXCL 建，里面写自己的记号），别人的记录不会
  // 被盖掉（复审 12-12）。只删自己的锁；放了超过 LOCK_STALE_MS 的（拿锁的进程死了）先改名挪开再看是不是还是那把旧锁，
  // 两个进程同时接手时不会删掉对方刚建的新锁（复审 12-12 二）。临时文件名各不相同。
  const lockFile = `${file}.lock`;
  const readLock = (path) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  };
  const takeStale = () => {
    // 先读内容再看年龄；挪开以后按挪开的那个文件再看一次年龄和内容（复审 12-12 三：别人刚接手建的新锁不能被删）。
    const seen = readLock(lockFile);
    let stale;
    try {
      stale = Date.now() - statSync(lockFile).mtimeMs > LOCK_STALE_MS;
    } catch {
      return;
    }
    if (!stale || seen === null) return;
    const aside = `${lockFile}.stale-${process.pid}-${randomBytes(4).toString("hex")}`;
    try {
      renameSync(lockFile, aside);
    } catch {
      return;
    }
    let fresh = false;
    try {
      fresh = Date.now() - statSync(aside).mtimeMs <= LOCK_STALE_MS;
    } catch {}
    // 挪开的不是刚才看到的那把，或者它是新的（别人刚接手建的）：放回去（那个位置空着时）。
    if ((fresh || readLock(aside) !== seen) && !existsSync(lockFile)) {
      try {
        renameSync(aside, lockFile);
        return;
      } catch {}
    }
    rmSync(aside, { force: true });
  };
  const withLock = (fn) => {
    const until = Date.now() + LOCK_WAIT_MS;
    const token = `${process.pid}:${randomBytes(8).toString("hex")}`;
    for (;;) {
      try {
        const fd = openSync(lockFile, "wx");
        try {
          writeSync(fd, token);
        } finally {
          closeSync(fd);
        }
        break;
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
        takeStale();
        if (Date.now() > until) throw new Error("made.json 被别的进程锁着，没记上");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
    try {
      return fn();
    } finally {
      // 只删自己的：拿得太久（睡眠过）被别人接手了，那把是别人的。
      if (readLock(lockFile) === token) rmSync(lockFile, { force: true });
    }
  };
  const change = (id, apply) => withLock(() => {
    const now = read();
    const next = apply(now[id]);
    if (next === undefined) return;
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ ...now, [id]: next }, null, 2)}\n`);
    renameSync(tmp, file);
  });
  return {
    // 每次现读（别的进程、别的工作区可能刚改过）。
    get: (id) => {
      const record = isWorkbenchId(id) ? read()[id] : undefined;
      return typeof record?.botId === "string" ? { ...record } : null;
    },
    set(id, record) {
      change(id, () => record);
    },
    update(id, patch) {
      change(id, (before) => (before === undefined ? undefined : { ...before, ...patch }));
    },
    all: () => Object.entries(read()).filter(([id, r]) => isWorkbenchId(id) && typeof r?.botId === "string").map(([id, r]) => ({ id, ...r })),
  };
}

/** 一个文件夹是哪一个（inode 加建立时间：删了又建的同名文件夹不是同一个）。 */
export const inoOf = (dir) => {
  try {
    const stat = lstatSync(dir);
    return `${stat.ino}:${Math.round(stat.birthtimeMs)}`;
  } catch {
    return null;
  }
};
const safeReal = (dir) => {
  try {
    return realpathSync.native(dir);
  } catch {
    return null;
  }
};
const labelOf = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
export const hasCode = (dir) => {
  try {
    return readdirSync(dir).some((name) => name.toLowerCase() === "kind.js");
  } catch {
    return false;
  }
};

/**
 * user/<id> 的真实路径：user/ 本身按真实路径算，<id> 必须是它下面的普通文件夹（不是链接）。不是时回 null。
 */
export function packFolder(userDir, id) {
  if (!isWorkbenchId(id)) return null;
  try {
    const base = realpathSync.native(userDir);
    const dir = join(base, id);
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null;
    return realpathSync.native(dir) === dir ? dir : null;
  } catch {
    return null;
  }
}

/**
 * Bot 做的工作台没加载上时告诉它为什么（§16：写了 kind.js 不加载，要告诉 Bot）。`broken`：注册表里记下的坏包。
 * @returns 一句话，或 null（看不出原因）。
 */
export function whyNotLoaded(userDir, id, broken = []) {
  if (!isWorkbenchId(id)) return null;
  const dir = join(userDir, id);
  if (!existsSync(dir)) return null;
  if (hasCode(dir)) return `「${id}」里有 kind.js：Bot 做的工作台不加载 kind.js（它会在用户电脑上跑程序，要用户点「信任」）。删掉 kind.js，要做的事改用界面和动作做。`;
  if (!existsSync(join(dir, "workbench.json"))) return `「${id}」里还没有 workbench.json，先照 create-workbench 技能写好清单。`;
  const bad = broken.find((b) => b?.dir === dir || b?.id === id);
  if (bad?.error) return `「${id}」的清单有问题：${bad.error}`;
  return null;
}

/**
 * 别人在改这个工作台（edits 的主人 owner：Bot 的聊天，Agent 是 null，没在改是 undefined）时，chat 这个会话能不能动它：
 * 只有同一个聊天能；没有聊天键的 Bot 会话（任务、看板、早先的一段）一律不能（复审 12-12 二）。纯函数。
 */
export const editBlocked = (owner, chat) => owner !== undefined && (chat === null || owner !== chat);

/** 结果给 Bot 看的话。 */
export function makeText({ id, label, dir, created, edit }) {
  return [
    `${created ? "建好了" : "可以改了"}：工作台「${label}」（id：${id}）的文件夹是 ${dir}`,
    "这次只有这个文件夹你能写（这次请求里有效），别写到别处。用文件读写工具写；命令行在有的电脑上写不了这里。",
    edit ? "先读里面现有的文件再改。" : "还没读过的话，先用 skill 工具读 create-workbench（连同它的设计系统 design.md），照它写 workbench.json（id 写 " + id + "，和文件夹名一样）、SKILL.md、ui/index.html。",
    "不要写 kind.js：Bot 做的工作台不加载它。",
    "用户那边的右栏会打开这个工作台。Qiao 在改之前留了快照，你不用自己备份；这一轮回完改动就留下；用户说要撤销，用 workbench_make（id，undo: true）换回去。",
    `写好后 Qiao 自动加载，并给你打开这个工作台：用 workbench_open（kind: ${id}，不给 project：打开最近的，没有就新建）打开看效果，用 workbench_inspect 检查页面。报「没有这种工作台」就等两秒再试。`,
  ].join("\n");
}

/**
 * @param userDir - <工作台目录>/user。
 * @param made - createMade(...)。
 * @param taken - (id) => 已经有的同 id 工作台（云端装的、开发目录的、目录里能装的）的名字，没有回 null。
 * @param loaded - (id) => 加载着的这个 id 的包（`{ label, source }`）或 null。
 * @param onMade - ({ botId, id, sessionId }) => void：登记后（index.js 记下，包加载上后给这个 Bot 打开）。
 */
export function createMakeTool({ userDir, made, taken = () => null, loaded = () => null, onMade = () => {}, onUndo = () => ({ text: "这个版本撤销不了。", refused: true }), rt = runtime, cardMs = CARD_MS, available = () => true, editingElsewhere = () => false, edited = null }) {
  // 这次请求里用户在卡上说了「先不」的：同一个会话、同一次请求里不再弹卡（换个 id 也不弹）。
  const refused = new Set();
  return {
    name: MAKE_TOOL,
    description:
      "做或改用户自己的工作台（右栏里和你一起干活的网页界面）：新建时给 id 和名字，宿主建好文件夹 <工作台目录>/user/<id>/、给你这个文件夹的写权限，回路径；" +
      "改已有的给 edit: true（只能改你做的，或用户点名要改的）。用户要撤销上一次对工作台的改动（「撤销」「改回去」）给 undo: true：宿主用改之前存的样子换回去，你不用自己改文件。" +
      "只在用户本人要做、改或撤销工作台时用；用户没明说时宿主会弹卡问用户。做、改之后照 create-workbench 技能写文件。",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "工作台 id：小写字母开头，字母、数字、-，也是文件夹名，比如 board、ledger" },
        label: { type: "string", description: "工作台的名字，最长 20 字，比如「看板」" },
        edit: { type: "boolean", description: "改一个已经有的工作台" },
        undo: { type: "boolean", description: "撤销这个工作台上一次的改动（换回改之前的样子）" },
      },
      required: ["id"],
      additionalProperties: false,
    },
    output: { schema: {}, render: (_args, value) => [{ type: "text", text: value.text }] },
    // 可能要等用户在卡上点。
    timeoutMs: cardMs + 60_000,
    execute: async (args, exec) => {
      const host = rt();
      const sessionId = exec?.agent?.session?.id ?? exec?.agent?.id;
      const botId = botIdOf(sessionId, host);
      if (botId === null) throw new Error("workbench_make 只给 Bot 用。Agent 模式直接在工作目录里写工作台（create-workbench 技能）。");
      if (!available()) return { text: "这台电脑上 Bot 还不能做工作台（没有 Qiao 的工作台目录）。告诉用户在 Agent 模式里做。", refused: true };
      if (typeof host?.ownRequestOf !== "function" || typeof host?.allowWriteFolder !== "function") throw new Error("这个版本的 Qiao 还不能让 Bot 做工作台：请用户在 Agent 模式里做（右栏「开始 › 工作台」的「创建工作台」）。");
      const id = String(args?.id ?? "").trim();
      const label = labelOf(args?.label);
      const undo = args?.undo === true;
      const edit = args?.edit === true || undo;
      const verb = undo ? "撤销改动" : edit ? "改" : "做";
      if (!isWorkbenchId(id)) throw new Error(`id「${id}」不行：小写字母开头，只用小写字母、数字和 -，最长 40 个字`);
      if ((!edit && label === "") || label.length > 20) throw new Error("label 要有，最长 20 个字");

      // 没有聊天的 Bot 会话（任务、看板、早先的一段）：做、改工作台要有聊天（编辑绑在聊天上：留快照、回完自动结束、撤销；复审 12-12）。
      let chatKey = null;
      try {
        chatKey = typeof host.chatKeyOf === "function" ? host.chatKeyOf(sessionId) ?? null : null;
      } catch {}
      if (typeof chatKey !== "string" || chatKey === "") return { text: "这里（任务、看板这类后台的活）不能做或改工作台。请用户在和你的聊天里说要做什么工作台。", refused: true };

      const request = await host.ownRequestOf(sessionId);
      if (request?.colleague === true) return { text: "工作台要群主本人来要：这是同事在群里发起的活，不做工作台。照这句告诉同事，别换别的办法做。", refused: true };

      const raw = join(userDir, id);
      const there = existsSync(raw) || (() => { try { lstatSync(raw); return true; } catch { return false; } })();
      const record = made.get(id);
      // 记录对得上同一个文件夹（inode）才算：包删了、后来别人又建了同名的，不算这个 Bot 的。
      const mine = record?.botId === botId && there && record.ino === inoOf(raw);
      const current = loaded(id);
      if (there && packFolder(userDir, id) === null) throw new Error(`user/${id} 不是一个普通文件夹，不能写。换一个 id。`);
      if (!edit) {
        const other = taken(id);
        if (other !== null) throw new Error(`id「${id}」和已经有的工作台「${other}」一样，换一个 id`);
        if (there && !mine) throw new Error(`已经有叫 ${id} 的工作台或文件夹了。要改用户点名的那个，给 edit: true；否则换一个 id。`);
      } else {
        if (!there) throw new Error(`没有叫 ${id} 的自己做的工作台。新做一个就不给 edit。`);
        if (hasCode(raw)) throw new Error(`「${current?.label ?? id}」带 kind.js（会在用户电脑上跑程序），Bot 不能改它。请用户在 Agent 模式里改。`);
        // 别人做的：只能是加载着的、用户自己做的、就在 user/<id> 的工作台包（不是试用项目的文件夹、坏了的包）。
        const pack = current !== null && current.source === "user" && current.free === true && typeof current.dir === "string" && packFolder(userDir, id) === safeReal(current.dir) && existsSync(join(raw, "workbench.json"));
        if (!mine && !pack) throw new Error(`user/${id} 不是一个加载着的、用户自己做的工作台，不能改。`);
      }
      // 改别人做的：名字只认加载着的包自己的，不认 Bot 给的 label。
      // 别人（Agent、别的聊天）正在改这个工作台：等那边改完（§16 第 5 条，编辑绑在一个聊天上）。
      if (there && editingElsewhere(id, sessionId)) return { text: `「${labelOf(current?.label ?? id)}」正在别处编辑（Agent 会话或别的聊天）。等那边改完了再改。`, refused: true };
      const shown = edit ? (mine ? labelOf(current?.label ?? record?.label ?? label) || label : labelOf(current.label) || id) : label;

      // 用户本人的话（§16）：先看有没有「不」（有就不自动放行），再看有没有一句要做；有才请模型按用户的话判（和外写底线
      // 一样严）。模型说「要」才直接放行，说「不要」就不做，别的都弹卡（轻框架关着时没有本人的话，每次都弹）。
      // 改别人做的：还要用户的话里点了这个工作台的名（加载着的包的名字或 id）。
      const own = Array.isArray(request?.own) ? request.own : [];
      const light = request?.light === true;
      const pack = { id, label: shown, edit, undo };
      let verdict = "unsure";
      if (light && own.length > 0 && !wordsHold(own, pack) && wordsAsk(own, pack) && typeof host.judgeOwnWords === "function") {
        const action = undo ? `撤销工作台『${shown}』（文件夹 user/${id}）上一次的改动，换回改之前的样子` : edit ? `改工作台『${shown}』（文件夹 user/${id}）` : `做一个工作台『${shown}』（文件夹 user/${id}）`;
        try {
          verdict = await host.judgeOwnWords(sessionId, { action, object: `user/${id}` });
        } catch {
          verdict = "unsure";
        }
      }
      if (edit && !mine) {
        const named = light && namedByUser(own, { id, label: shown });
        if (!named && light) return { text: `用户没点名要${verb}「${shown}」，它也不是你做的，不能${verb}。要${verb}就请用户自己说一声是哪个工作台。`, refused: true };
        if (!named) verdict = "unsure";
      }
      if (verdict === "declined") return { text: `用户说了不要${verb}工作台。别做，也别换别的办法做。`, refused: true };
      const key = `${sessionId}\u0000${request?.request ?? ""}`;
      if (verdict !== "asked") {
        if (refused.has(key)) return { text: `用户这次没要${verb}工作台。别再问，也别换别的办法做。`, refused: true };
        const name = host.botNameOf?.(botId) ?? "助手";
        const zh = undo ? `${name}要撤销工作台『${shown}』上一次的改动，要吗？` : edit ? `${name}要改工作台『${shown}』（user/${id}），要吗？` : `${name}要做一个工作台『${shown}』，要吗？`;
        const en = undo ? `${name} wants to undo the last change to the workbench "${shown}". OK?` : edit ? `${name} wants to change the workbench "${shown}" (user/${id}). OK?` : `${name} wants to make a workbench "${shown}". OK?`;
        const outcome = await host.askHostCard({ sessionId, toolName: MAKE_TOOL, callId: exec?.callId, zh, en, signal: exec?.signal, ms: cardMs });
        if (outcome === "refused") {
          refused.add(key);
          if (refused.size > 200) refused.delete(refused.values().next().value);
          return { text: `用户没要${verb}工作台「${shown}」。这次请求里别再问，也别换别的办法做。`, refused: true };
        }
        if (outcome === "expired") return { text: `用户一直没在卡上点，工作台「${shown}」没${verb}。告诉用户要的话说一声。`, refused: true };
        if (outcome === "cancelled") throw new Error("取消了");
        if (outcome !== "allowed") throw new Error("这里弹不出确认卡，做不了工作台。请用户在自己和你的私聊里说要做工作台。");
      }

      // 撤销：宿主用存着的快照换回去（这一轮正在改的撤这一轮，改完了的撤上一次），不开写窗口。
      if (undo) return onUndo({ id, sessionId, label: shown });

      mkdirSync(userDir, { recursive: true });
      let created = false;
      if (!there) {
        try {
          mkdirSync(raw);
          created = true;
        } catch (error) {
          throw error?.code === "EEXIST" ? new Error(`刚有别的地方建了 user/${id}，换一个 id`) : error;
        }
      }
      const dir = packFolder(userDir, id);
      if (dir === null) throw new Error(`user/${id} 不是一个普通文件夹，不能写。换一个 id。`);
      // 等卡、等模型的时候别人可能开始编辑了：放开前再看一次，记录之前（复审 12-12 二、三）。
      if (!created && editingElsewhere(id, sessionId)) return { text: `「${shown}」正在别处编辑（Agent 会话或别的聊天）。等那边改完了再改。`, refused: true };
      // 新做的、自己以前做的：记下是这个 Bot 做的（改用户点名的别人的包不改记录）。
      if (created) made.set(id, { botId, label, at: Date.now(), ino: inoOf(dir), enabled: false });
      else if (mine && !edit) made.update(id, { label });
      // 改用户点名的别人的包：也记下来（bot-edited.json）。Bot 写过的包不给「信任」，Bot 写进去的 kind.js 不会跑（复审 12-12）。
      // 之前记下的「只为这次编辑打开」（enabledFor）留着：编辑跨几次请求时，结束时还要关回去（复审 12-12 三）。
      if (!created && !mine) {
        const before = edited?.get(id);
        edited?.set(id, { botId, label: shown, at: Date.now(), ino: inoOf(dir), ...(before?.enabledFor !== undefined && before.ino === inoOf(dir) ? { enabledFor: before.enabledFor } : {}) });
      }
      const close = host.allowWriteFolder({ sessionId, dir });
      onMade({ botId, id, sessionId, mine: created || mine, cwd: sessionCwd(exec), edit, close: typeof close === "function" ? close : () => {} });
      return { text: makeText({ id, label: shown, dir, created, edit }), id, folder: dir, created };
    },
  };
}
