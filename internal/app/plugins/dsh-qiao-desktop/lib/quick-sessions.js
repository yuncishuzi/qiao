/**
 * 快捷输入的会话（用户 12-21：一两句话就是一个会话，侧栏里会话太多）：
 *   1. 桌面侧栏不列「快捷输入」项目和它的会话（hideQuick）：会话照常保存，搜索、提醒、输入框上的「展开查看」照样打开；
 *      用户固定了的照样列；手机（dsh-qiao-remote 的 Peer）列会话不拦；
 *   2. 「快捷输入」页把这些会话按时间排成一条（quickHistory、digest，client.js 画），通知标题也从这里取（quickTitle）；
 *   3. 最后活动超过 KEEP_DAYS 天的自动删掉（cleanQuick）：在跑的、等用户回答或确认的、固定了的、移到别的项目的、
 *      带着旁聊的不删。
 *
 * 哪些是快捷输入的会话（createQuickPlace）：dsh 登记的「快捷输入」项目（文件夹是 quick.js 的 cwd，用户改了名也认）里的，
 * 和工作目录就是这个文件夹、不在别的项目里的（项目被用户删了以后建的）。移到别的项目的（别的项目登记了它）不算。
 *
 * 侧栏怎么藏：dsh 的列表接口（workspace/follow 给侧栏的项目和会话、session/list 给会话行）在 Remote 调用里经
 * remoteAccess.allows 逐项过滤（qiao-bot 的 qiao/agent-separation.js 藏助手的会话也是这条路）。这里只在这两个接口里
 * 对快捷输入的项目、会话说不，别的接口（打开、跟着看、搜索、实时状态）照旧；新建会话时 dsh 广播的 api-session/added
 * 不发给页面（不然它会作为「未归入项目」的一行冒出来）。插件自己在宿主里的调用不是 Remote 调用，不受影响。
 */
import { dirname, resolve } from "node:path";
import { listenText } from "./listen.js";

/** 最后活动超过这么多天的快捷输入会话自动删掉（用户 12-21 同意）。 */
export const KEEP_DAYS = 7;
export const KEEP_MS = KEEP_DAYS * 24 * 60 * 60_000;
/** 启动后等这么久清一次（别和启动抢），之后每隔 CLEAN_EVERY_MS 一次。 */
export const CLEAN_FIRST_MS = 60_000;
export const CLEAN_EVERY_MS = 24 * 60 * 60_000;
/** 一次最多删几个（最旧的先删，剩下的下次）：时间算错、存储读错时不至于一下删一大片。 */
export const CLEAN_MAX = 20;
/** 「快捷输入」页一次读几件事。 */
export const HISTORY_PAGE = 20;
/** 页面一次轮询最多问几件还在做的；通知标题最多几个字。 */
export const POLL_IDS = 20;
const TITLE_CHARS = 40;
/** 每件事最多读最近几条消息、留几句话、结果留多少字。 */
const HISTORY_MESSAGES = 40;
/** 固定会话一页读多少条消息、最多往回读几页。 */
const PIECE_MESSAGES = 200;
const PIECE_PAGES = 40;
const ASKS_SHOWN = 8;
const ASK_CHARS = 600;
const REPLY_CHARS = 1200;
/** 只在这两个列表接口里藏（namespace/method）。 */
export const HIDDEN_CALLS = new Set(["workspace/follow", "session/list"]);
/** 会话录里宿主直接做的命令（和 lib/direct.js 的 DIRECT_COMMAND、OLD_DIRECT_COMMANDS 一致）。 */
export const DIRECT_COMMANDS = new Set(["do", "window"]);

const list = (value) => (Array.isArray(value) ? value : []);
const same = (a, b) => typeof a === "string" && typeof b === "string" && a !== "" && resolve(a) === resolve(b);

/**
 * @param registry - () => dsh 的 workspaceRegistry（list() 给 `{ id, path, sessionIds }`，pinnedSessionIds）；没有回 null。
 * @param dir - 快捷输入的文件夹（quick.js 的 cwd）。
 * @param dirs - () => 这个文件夹的几种写法（路径里有链接时 dsh 登记的是解析过的）；没给就是 dir。
 * @param headerOf - (会话 id) => 会话头（cwd、origin、parentSession），在内存里才有。
 * @param later - 排到这一轮同步代码之后（测试替换）。
 * @returns `{ workspace(id), session(id, cwd?), pinned(id) }`。
 */
export function createQuickPlace({ registry, dir, dirs = () => [dir], headerOf = () => undefined, later = queueMicrotask }) {
  const here = (path) => dirs().some((one) => same(path, one));
  // 项目和会话的归属：dsh 的 list() 每次给新数组、sessionIds 每次现算，侧栏一次列表要逐项问几百回，所以同一轮同步代码里
  // 只算一遍（下一轮再算，项目、会话变了照样看得到）。
  let cached = null;
  const index = () => {
    if (cached !== null) return cached;
    const quick = new Set();
    const mine = new Set();
    const others = new Set();
    let pinned = new Set();
    try {
      const reg = registry();
      for (const w of list(reg?.list?.())) {
        const quickOne = here(w?.path);
        if (quickOne) quick.add(w.id);
        for (const id of list(w?.sessionIds)) (quickOne ? mine : others).add(id);
      }
      pinned = new Set(list(reg?.pinnedSessionIds));
    } catch {
      // 读不到当没有
    }
    cached = { quick, mine, others, pinned };
    try {
      later(() => { cached = null; });
    } catch {
      cached = null;
    }
    return cached;
  };
  return {
    /** 是不是「快捷输入」项目。 */
    workspace(id) {
      return typeof id === "string" && index().quick.has(id);
    },
    /** 是不是快捷输入的会话（含它的子 Agent：工作目录同一个文件夹）。移到别的项目的不算。cwd：知道就给（列表里有），不然看内存里的会话头。 */
    session(id, cwd = undefined) {
      if (typeof id !== "string" || id === "") return false;
      const { mine, others } = index();
      if (others.has(id)) return false;
      if (mine.has(id)) return true;
      if (typeof cwd === "string") return here(cwd);
      let header;
      try {
        header = headerOf(id);
      } catch {
        header = undefined;
      }
      return here(header?.cwd);
    },
    /** 移到别的项目了（别的项目登记了它）。 */
    elsewhere(id) {
      return typeof id === "string" && index().others.has(id);
    },
    /** 用户固定了的会话（侧栏照样列，也不自动删）。 */
    pinned(id) {
      return typeof id === "string" && index().pinned.has(id);
    },
  };
}

// cordis 的服务代理指向的对象（同 qiao-bot agent-separation.js）。
const ORIGINAL = Symbol.for("cordis.original");
const originalOf = (service) => {
  const original = service?.[ORIGINAL];
  return original !== null && typeof original === "object" ? original : service;
};

/**
 * 把 target[name] 换成 wrap(原来的)。收回时：还是我们这一层就放回原样；上面又套了别人的（qiao-bot 也换这两个方法），
 * 就只把我们这一层变成直通，不拆别人的。没有这个方法回 undefined。
 */
function wrapMethod(target, name, wrap) {
  const method = target?.[name];
  if (typeof method !== "function") return undefined;
  const own = Object.getOwnPropertyDescriptor(target, name);
  const state = { on: true };
  const wrapped = wrap(method, state);
  Object.defineProperty(target, name, { value: wrapped, configurable: true, writable: true });
  return () => {
    state.on = false;
    if (target[name] !== wrapped) return;
    if (own === undefined) delete target[name];
    else Object.defineProperty(target, name, own);
  };
}

/** 手机经 dsh-qiao-remote 调 dsh 用的 Peer（它在建 Peer 时登记进来；插件之间不互相 import）。 */
export const PHONE_PEERS = Symbol.for("qiao.remote.peers");
const phonePeer = (peer) => {
  const peers = globalThis[PHONE_PEERS];
  return peer !== null && typeof peer === "object" && typeof peers?.has === "function" && peers.has(peer);
};

/**
 * 这次 Remote 调用是不是桌面侧栏列项目、列会话的那两个（宿主里自己的调用没有 invocation）。手机列会话也走 session/list，
 * 它的 Peer 是 dsh-qiao-remote 登记过的，不拦：手机上照样看得到快捷输入的会话（通知标题也认得出）。
 */
export function hiddenCall(self, phones = false) {
  let invocation;
  try {
    invocation = self?.ctx?.invocation;
  } catch {
    invocation = undefined;
  }
  const request = invocation?.request;
  if (typeof request?.namespace !== "string" || !HIDDEN_CALLS.has(`${request.namespace}/${request.method}`)) return false;
  return phones || !phonePeer(invocation.peer);
}

/** api-session/added 帧说的是哪个会话：第一个参数，或者它的 sessionId。 */
export function sessionOfFrame(frame) {
  const first = list(frame?.args)[0];
  return typeof first === "string" ? first : first?.sessionId;
}

/**
 * 侧栏不列快捷输入的项目和会话。
 * @param remoteAccess - dsh 的 remoteAccess 服务。
 * @param gateway - dsh 的 typertGateway 服务。
 * @param place - createQuickPlace 的结果。
 * @param phones - 手机的列表也不列。
 * @param warn - 这版 dsh 没有这两个方法时说一声。
 * @returns 收回的函数。
 */
export function hideQuick({ remoteAccess, gateway, place, phones = false, warn = () => {} }) {
  const restoreAllows = wrapMethod(originalOf(remoteAccess), "allows", (allows, state) => function (resource) {
    if (state.on && hiddenCall(this, phones)) {
      if (resource?.kind === "workspace" && place.workspace(resource.id)) return false;
      if (resource?.kind === "session" && place.session(resource.id) && !place.pinned(resource.id)) return false;
    }
    return allows.call(this, resource);
  });
  const restoreEvents = wrapMethod(originalOf(gateway), "broadcastRemoteEvent", (broadcast, state) => function (frame) {
    if (state.on && frame?.event === "api-session/added" && place.session(sessionOfFrame(frame), list(frame?.args)[0]?.cwd)) return undefined;
    return broadcast.call(this, frame);
  });
  if (restoreAllows === undefined) warn("quick: this dsh has no remoteAccess.allows, so the sidebar lists the quick sessions");
  if (restoreEvents === undefined) warn("quick: this dsh has no typertGateway.broadcastRemoteEvent, so new quick sessions show in the sidebar");
  return () => {
    restoreEvents?.();
    restoreAllows?.();
  };
}

/** 一条 user/message 里的字。 */
function messageText(data) {
  return list(data?.content).filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("").trim();
}

/** 发给模型时附在用户的话后面的说明（另起一行，以 [Qiao] 开头）去掉；整条都是说明的回 ""。 */
export function ownWords(text) {
  const lines = String(text ?? "").split("\n");
  const cut = lines.findIndex((line) => line.startsWith("[Qiao]"));
  return (cut < 0 ? lines : lines.slice(0, cut)).join("\n").trim();
}

const clipped = (text, max) => {
  const value = String(text ?? "").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
};

/**
 * 交进会话的号（lib/quick.js）拆开：
 *   - 自己开的：`号`，说到一半 `号~1`、说完了 `号~f`、继续 `号~r1`；
 *   - 固定会话里插进正在做的那件的：`那件的号~a~这句的号`（补充）、`~c~`（打断重来）、`~o1~`（半句）、`~x~`（那半句不算）。
 * @returns `{ root, part, own }`：root 是哪一件的；part 是中间那段（没有是 ""）；own 是哪一句的（没另带就是 root）。
 */
export function idParts(rpcId) {
  const [root, part = "", own = ""] = String(rpcId ?? "").split("~");
  return { root, part, own: own || root };
}

/**
 * 一件事（一个会话）的记录 → 用户说的话和最后的结果。
 * 用户的话：用户发的消息（source.kind user），去掉宿主附的说明；边说边做的半句（early / progress）、插进去的半句只留说完的那句
 * （同一个号的整句到了就替掉前面的半句；final 里的整句，「就是上面这句」那种用最后听到的）；宿主直接做的（/do 命令）用命令里的原话。
 * 结果：最后一段回复的正文；没有回复的用宿主直接做的结果那一行。
 * @param events - 会话事件，旧 → 新。
 * @returns `{ asks, reply, at, failed }`：at 是第一句话的时间。
 */
export function digest(events) {
  let asks = []; // { text, of: 哪个号说的, half: 只听到一半 }
  let by = "";
  let heard = null;
  let reply = "";
  let at = 0;
  let failed = false;
  let byHost = false; // reply 是宿主直接做、没做成的那句（「你又说了一句，先停下了」）：交给大模型接着做了就不算这件的结局
  const say = (text, time, half = false) => {
    const value = clipped(text, ASK_CHARS);
    if (!value) return;
    if (!half) asks = asks.filter((a) => !(a.half && a.of === by)); // 整句到了：替掉它的半句
    if (asks.at(-1)?.text === value) return;
    asks.push({ text: value, of: by, half });
    if (!at && Number.isFinite(time)) at = time;
  };
  const flush = (time, half = true) => {
    if (heard !== null) say(heard, time, half);
    heard = null;
  };
  for (const event of list(events)) {
    const data = event?.data ?? {};
    switch (event?.type) {
      case "user/message": {
        if (data.source?.kind !== "user") break;
        if (byHost) {
          byHost = false;
          reply = "";
          failed = false;
        }
        const text = messageText(data);
        const { part, own: rid } = idParts(data.source.rpcId);
        if (part === "x") { // 插进来的那半句是旁边的人说的（lib/quick.js undoHalf）：不算
          if (by === rid) heard = null;
          asks = asks.filter((a) => !rid || a.of !== rid);
          break;
        }
        const live = listenText(text);
        if (rid !== by) {
          flush(event.time);
          by = rid;
        }
        if (live?.kind === "early" || live?.kind === "progress") {
          heard = live.heard;
          if (!at && Number.isFinite(event.time)) at = event.time;
          break;
        }
        if (live?.kind === "final") {
          if (live.heard !== null) heard = live.heard;
          flush(event.time, false);
          break;
        }
        flush(event.time);
        if (part.startsWith("r")) by = `${rid}~${part}`; // 继续时说的是另一句，不替掉原来的半句
        say(ownWords(text), event.time);
        break;
      }
      case "command/run":
        if (DIRECT_COMMANDS.has(data.name) && typeof data.args === "string") {
          flush(event.time);
          say(data.args, event.time);
        }
        break;
      case "command/done":
        if (typeof data.text === "string" && data.text.trim()) {
          reply = data.text.trim();
          failed = data.kind === "error";
          byHost = failed;
        }
        break;
      case "assistant/message": {
        const text = list(data.message?.content).filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("").trim();
        if (text) {
          reply = text;
          failed = false;
        }
        break;
      }
      case "turn/end":
        failed = !["completed", undefined].includes(data.reason?.kind);
        break;
      default:
        break;
    }
  }
  flush(undefined);
  return { asks: asks.slice(-ASKS_SHOWN).map((a) => a.text), reply: clipped(reply, REPLY_CHARS), at, failed };
}

/**
 * 固定会话（lib/one-session.js）的记录 → 一句一条，旧 → 新。一轮开始的那句开一条（插话、边说边做的半句、停下又接着做的都算原来那条，
 * 按输入框的号认）；宿主直接做的（/do）一条，没做成、同一句交给大模型的并成一条。没有用户的话的（在更早的一页里）不要。
 * @param events - 会话事件，旧 → 新。
 * @returns `[{ id, sessionId, at, updatedAt, asks, reply, running, failed }]`；id 是这一条的键（会话 id/号），sessionId 打开会话用。
 */
export function quickPieces(sessionId, events, running = false) {
  const groups = [];
  const byRid = new Map();
  let current = null;
  let fresh = false;
  let bare = false;
  let round = ""; // 这一轮是哪句（完整的请求号）开始的
  const open = (key, more = {}) => {
    current = { key, events: [], rounds: new Map(), ended: false, updatedAt: 0, ...more };
    groups.push(current);
  };
  /** 这一条里由这句（完整的请求号）开始的那一轮去掉，其余照原来的。 */
  const dropRound = (group, id) => {
    group.events = group.events.filter((event) => group.rounds.get(event) !== id);
    const last = group.events.at(-1);
    group.ended = last?.type === "turn/end";
    group.updatedAt = last?.time ?? group.updatedAt;
  };
  const add = (event) => {
    current.events.push(event);
    current.rounds.set(event, round);
    if (Number.isFinite(event.time)) current.updatedAt = event.time;
  };
  for (const event of list(events)) {
    const data = event?.data ?? {};
    switch (event?.type) {
      case "turn/start":
        fresh = true;
        bare = true;
        break;
      case "user/message": {
        if (data.source?.quick === "away") { // 不算的那一句（lib/one-session.js disown）：不列
          const { root, part } = idParts(data.source.of);
          const gone = byRid.get(root);
          if (gone && /^[rc]/.test(part)) dropRound(gone, String(data.source.of)); // 只撤回了「继续」、改口的那一轮：原来那件还在
          if (gone && !(gone.events.length && /^[rc]/.test(part))) {
            byRid.delete(root);
            groups.splice(groups.indexOf(gone), 1);
            if (current === gone) current = null;
          }
          break;
        }
        if (data.source?.kind !== "user") break;
        const rid = idParts(data.source.rpcId).root;
        if (fresh || current === null) {
          const same = current?.command && current.failed && current.text === ownWords(messageText(data));
          if (rid && byRid.has(rid)) current = byRid.get(rid);
          else if (!same) open(rid || `m${event.seq}`);
          current.command = false;
          current.ended = false;
          if (rid) byRid.set(rid, current);
          round = String(data.source.rpcId ?? "");
        }
        fresh = false;
        bare = false;
        add(event);
        break;
      }
      case "command/run":
        if (!DIRECT_COMMANDS.has(data.name) || typeof data.args !== "string") break;
        open(`d${event.seq}`, { command: true, text: data.args.trim(), run: data.commandId });
        add(event);
        break;
      case "command/done":
        if (!current?.command || current.run !== data.commandId) break;
        current.failed = data.kind === "error";
        current.ended = true;
        add(event);
        break;
      case "assistant/message":
      case "turn/end":
        // 这一轮里没有用户的话（收回了的在开始前去掉了，lib/one-session.js keep）：它怎么结束的不算在上一件头上
        if (current === null || current.command || (event.type === "turn/end" && bare)) break;
        if (event.type === "turn/end") current.ended = true;
        add(event);
        break;
      default:
        break;
    }
  }
  // 在做的是最后动过的那件（current），不一定排在最后：停下又接着做的排在原来的位置
  return groups.map((group) => ({ group, got: digest(group.events), on: running && group === current && !group.ended })).filter(({ got }) => got.asks.length > 0).map(({ group, got, on }) => ({
    id: `${sessionId}/${group.key}`, sessionId, at: got.at || group.updatedAt, updatedAt: group.updatedAt,
    asks: got.asks, reply: got.reply, running: on, failed: on ? false : got.failed,
  }));
}

/** 固定会话从最新的往回一页页读，读到 enough(那几条) 说够了、到头了、超过保留天数为止。@returns `{ items, more }`。 */
async function readPieces(deps, item, enough, signal) {
  const oldest = (deps.now?.() ?? Date.now()) - KEEP_MS;
  let events = [];
  let before;
  let more = true;
  let items = [];
  for (let pages = 0; more && pages < PIECE_PAGES; pages += 1) {
    let page;
    try {
      page = await deps.page(item.sessionId, before, signal);
    } catch {
      break;
    }
    const got = list(page?.events);
    if (!got.length) {
      more = false;
      break;
    }
    events = [...got, ...events];
    before = got[0].seq;
    more = page.more === true;
    items = quickPieces(item.sessionId, events, item.running === true);
    if (got[0].time < oldest) more = false;
    if (enough(items)) break;
  }
  return { items: items.filter((one) => one.updatedAt >= oldest), more };
}

/** 快捷输入页能列的会话：不是无痕、归档、删掉、子 Agent、移到别的项目的。 */
async function listedQuick(deps, signal) {
  const archived = deps.archived?.() ?? new Set();
  const deleted = deps.deleted?.() ?? new Set();
  return list(await deps.items(signal)).filter((item) => typeof item?.sessionId === "string"
    && item.origin !== "subagent" && item.parentSessionId === undefined
    && !archived.has(item.sessionId) && !deleted.has(item.sessionId)
    && deps.place.session(item.sessionId, item.cwd) && !deps.incognito(item.sessionId));
}

/** 一件事读出来的样子；空白会话（建了还没说话）回 null。 */
async function itemOf(deps, item, signal) {
  let events = [];
  try {
    events = await deps.events(item.sessionId, signal);
  } catch {
    events = [];
  }
  const got = digest(events);
  if (got.asks.length === 0 && !got.reply) return null;
  return { sessionId: item.sessionId, at: got.at || item.updatedAt, updatedAt: item.updatedAt, asks: got.asks, reply: got.reply, running: item.running === true, failed: got.failed };
}

/**
 * 「快捷输入」页的一页：最近的 HISTORY_PAGE 件事（before 之前的），旧 → 新。
 * 不列：无痕的、归档了的、删掉了的、子 Agent 的、移到别的项目的。
 * @param deps.items - () => Promise<sessionController.list 的 items>（sessionId、updatedAt、cwd、parentSessionId、origin、running）。
 * @param deps.place - createQuickPlace 的结果。
 * @param deps.archived - () => 归档了的会话 id 集合。
 * @param deps.deleted - () => 这次运行里删掉了的会话 id 集合。
 * @param deps.incognito - (会话 id) => 是不是无痕（认不出当无痕）。
 * @param deps.events - (会话 id, signal) => Promise<事件，旧 → 新>。
 * @param deps.mine / deps.page - 固定会话（和它换下来的旧会话）：一句一条；(会话 id, before, signal) => Promise<{ events, more }>（sessionPage）。
 * @param before - 上一页最早那件的 `{ at, id }`（updatedAt 和会话 id）；没有就从最新的开始。
 * @returns `{ items: [{ sessionId, at, updatedAt, asks, reply, running, failed }], more }`。
 */
export async function quickHistory(deps, before = null, signal = undefined) {
  const listed = await listedQuick(deps, signal);
  const isOlder = (item) => !before || !Number.isFinite(before.at) || item.updatedAt < before.at || (item.updatedAt === before.at && item.id < String(before.id ?? ""));
  // 一件事一个会话的（以前的）：先按会话排，轮到哪件再读哪件；固定会话的：读出来一句一条，一起排
  const all = [];
  let deeper = false;
  for (const item of listed) {
    if (!deps.mine?.(item.sessionId)) {
      all.push({ ...item, id: item.sessionId });
      continue;
    }
    const got = await readPieces(deps, item, (items) => items.filter(isOlder).length > HISTORY_PAGE, signal);
    all.push(...got.items.map((piece) => ({ ...piece, piece })));
    if (got.more) deeper = true;
  }
  all.sort((a, b) => (b.updatedAt - a.updatedAt) || (a.id < b.id ? 1 : -1));
  const older = all.filter(isOlder);
  const page = older.slice(0, HISTORY_PAGE);
  const items = [];
  for (const item of page) {
    const got = item.piece ?? (await itemOf(deps, item, signal));
    if (got) items.push(got);
  }
  items.reverse();
  return { items, more: older.length > page.length || (deeper && page.length > 0), ...(page.length ? { cursor: { at: page.at(-1).updatedAt, id: page.at(-1).id } } : {}) };
}

/**
 * 页面轮询的那几件（还在做的，可能在「更早」翻出来的页里）的最新样子，旧 → 新。不再能列的（删了、移走了）不回。
 * @param deps - 同 quickHistory。
 * @param ids - 会话 id，最多 POLL_IDS 个。
 */
export async function quickItems(deps, ids, signal = undefined) {
  const wanted = new Set(list(ids).slice(0, POLL_IDS));
  const sessionOf = (id) => (id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : id);
  const sessions = new Set([...wanted].map(sessionOf));
  const found = (await listedQuick(deps, signal)).filter((item) => sessions.has(item.sessionId));
  const items = [];
  for (const item of found) {
    if (deps.mine?.(item.sessionId)) {
      const mine = [...wanted].filter((id) => sessionOf(id) === item.sessionId);
      const got = await readPieces(deps, item, (pieces) => mine.every((id) => pieces.some((piece) => piece.id === id)), signal);
      items.push(...got.items.filter((piece) => wanted.has(piece.id)));
      continue;
    }
    const got = await itemOf(deps, item, signal);
    if (got) items.push(got);
  }
  items.sort((a, b) => (a.updatedAt - b.updatedAt) || (a.sessionId < b.sessionId ? -1 : 1));
  return { items };
}

/**
 * 通知用的标题：快捷输入的会话侧栏不列，页面的会话列表里没有它的标题，用第一句话（最多 TITLE_CHARS 字）。
 * 不是快捷输入的会话、读不出回 ""。
 */
export async function quickTitle(deps, sessionId, signal = undefined) {
  if (!deps.place.session(sessionId) || deps.incognito(sessionId)) return "";
  let events = [];
  try {
    events = await deps.events(sessionId, signal);
  } catch {
    return "";
  }
  // 固定会话：最近这一句
  const first = (deps.mine?.(sessionId) ? quickPieces(sessionId, events).at(-1)?.asks[0] : digest(events).asks[0]) ?? "";
  return first.length > TITLE_CHARS ? `${first.slice(0, TITLE_CHARS)}…` : first;
}

/**
 * 会话日志里最后一条事件的时间（dsh 的 page 从最后一条消息起给到日志末尾，不唤起会话）。读不出、没有事件回 null。
 */
export async function lastEventAt(controller, sessionId, signal) {
  const page = await controller.page({ address: { kind: "session", sessionId }, maxMessages: 1 }, signal);
  const times = list(page?.records).map((record) => record?.event?.time).filter(Number.isFinite);
  return times.length ? Math.max(...times) : null;
}

/** 固定会话往回读一页（before：上一页最早那条的位置），尽量从一轮的开头切。 */
export async function sessionPage(controller, sessionId, before, signal) {
  const page = await controller.page({
    address: { kind: "session", sessionId }, maxMessages: PIECE_MESSAGES, turnWindow: { minMessages: PIECE_MESSAGES / 2, minTurns: 1 },
    ...(before === undefined ? {} : { beforeSeq: before }),
  }, signal);
  return { events: list(page?.records).map((record) => record?.event).filter(Boolean), more: page?.hasMore === true };
}

/** 读一个会话最近的消息（dsh 的 sessionController.page，不唤起会话）。 */
export async function sessionEvents(controller, sessionId, signal) {
  const page = await controller.page({ address: { kind: "session", sessionId }, maxMessages: HISTORY_MESSAGES }, signal);
  return list(page?.records).map((record) => record?.event).filter(Boolean);
}

/**
 * 自动清理：快捷输入里最后活动超过 keepMs 的会话，先归档（不带 stopActivity：还在跑、在等用户回答或确认的 dsh 会拒绝），
 * 再经 dsh-qiao-sessions 删掉（连同 parentSession 指向它的子会话，逐层往下）。
 *
 * 不删：在跑的、有活动的（workspace/session-activity）、用户固定了的、移到别的项目的（place.session 不认）、被「移到项目」
 * 复制走的原会话（moved）、树里有子 Agent 以外子会话的（旁聊等：删根会连它们一起删）。
 * 最后活动：整棵树里最晚的那个（列表的 updatedAt，dsh 自己说它可能旧，缓存没有时退回建会话的时间），归档前再读一次根会话
 * 日志里最后一条事件的时间确认（列出之后用户又用过的也在这里拦下）。
 * 时钟兜底：现在比记到的最近活动还早（系统时间被往回调了）这次不删；一次最多删最旧的 CLEAN_MAX 个。
 * @param deps.items / deps.place / deps.archived - 同 quickHistory。
 * @param deps.headers - (signal) => Promise<存储里所有会话的 header（id、parentSession、origin、createdAt）>，dsh-qiao-sessions
 *   删除时认树用的同一份；没有、读不出就不删。
 * @param deps.lastEvent - (会话 id, signal) => Promise<日志里最后一条事件的时间 | null>；读不出不删。
 * @param deps.active - (会话 id) => Promise<bool>，有没有在跑的工作（含等用户回答、确认）。
 * @param deps.archive - (会话 id) => Promise，dsh 的 archiveSession（不带 stopActivity）。
 * @param deps.remove - (会话 id) => Promise<{ deleted }>，dsh-qiao-sessions 的 delete；没有就不删。
 * @param deps.moved - () => 被「移到项目」复制走的原会话 id 集合。
 * @param deps.keep - (会话 id) => 正在用的固定会话（lib/one-session.js）：再旧也不删；它里面旧的内容换会话以后跟着旧会话清。
 * @param deps.forget - (删掉的 id) => void，别的插件记着的一起忘掉。
 * @returns `{ deleted: 删掉的会话（不含子会话）个数, skipped, failed, later: 超出这次上限留到下次的 }`；时钟不对时多 `clock: true`。
 */
export async function cleanQuick(deps, { now = Date.now(), keepMs = KEEP_MS, max = CLEAN_MAX, signal } = {}) {
  const none = { deleted: 0, skipped: 0, failed: 0, later: 0 };
  if (typeof deps.remove !== "function" || typeof deps.headers !== "function" || typeof deps.lastEvent !== "function") return { ...none, unavailable: true };
  const items = list(await deps.items(signal)).filter((item) => typeof item?.sessionId === "string");
  const newest = Math.max(-Infinity, ...items.map((item) => item.updatedAt).filter(Number.isFinite));
  if (Number.isFinite(newest) && now < newest) return { ...none, clock: true };
  let headers;
  try {
    headers = list(await deps.headers(signal)).filter((header) => typeof header?.id === "string");
  } catch {
    return { ...none, unavailable: true };
  }
  const updated = new Map(items.map((item) => [item.sessionId, item.updatedAt]));
  const children = new Map();
  for (const header of headers) {
    if (typeof header.parentSession !== "string") continue;
    const kids = children.get(header.parentSession) ?? [];
    kids.push(header);
    children.set(header.parentSession, kids);
  }
  const timeOf = (id, header) => {
    const at = updated.get(id);
    return Number.isFinite(at) ? at : Number.isFinite(header?.createdAt) ? header.createdAt : NaN;
  };
  // 根会话以下的整棵树（同 dsh-qiao-sessions 的 sessionTree）
  const treeOf = (rootId) => {
    const found = [];
    const seen = new Set([rootId]);
    const queue = [rootId];
    while (queue.length) {
      for (const kid of children.get(queue.shift()) ?? []) {
        if (seen.has(kid.id)) continue;
        seen.add(kid.id);
        found.push(kid);
        queue.push(kid.id);
      }
    }
    return found;
  };
  const archived = deps.archived?.() ?? new Set();
  const moved = deps.moved?.() ?? new Set();
  let skipped = 0;
  const old = [];
  for (const item of items) {
    if (item.origin === "subagent" || item.parentSessionId !== undefined || !deps.place.session(item.sessionId, item.cwd)) continue;
    if (deps.keep?.(item.sessionId) === true) continue;
    const kids = treeOf(item.sessionId);
    const times = [timeOf(item.sessionId, null), ...kids.map((kid) => timeOf(kid.id, kid))];
    if (times.some((at) => !Number.isFinite(at))) continue;
    const at = Math.max(...times);
    if (now - at <= keepMs) continue;
    if (moved.has(item.sessionId) || item.running === true || deps.place.pinned(item.sessionId) || kids.some((kid) => kid.origin !== "subagent")) {
      skipped += 1;
      continue;
    }
    old.push({ id: item.sessionId, at });
  }
  old.sort((a, b) => (a.at - b.at) || (a.id < b.id ? -1 : 1));
  const batch = old.slice(0, max);
  let deleted = 0;
  let failed = 0;
  const gone = [];
  for (const { id, at } of batch) {
    if (signal?.aborted) break;
    if (deps.keep?.(id) === true) continue;
    try {
      if (await deps.active(id)) {
        skipped += 1;
        continue;
      }
      const last = await deps.lastEvent(id, signal);
      if (!Number.isFinite(last) || now - Math.max(last, at) <= keepMs) {
        skipped += 1;
        continue;
      }
    } catch {
      skipped += 1;
      continue;
    }
    if (!archived.has(id)) {
      try {
        await deps.archive(id);
      } catch (error) {
        // 从没写进存储的空白会话没什么可删；还在跑（WorkspaceActiveSessionError）的留着
        if (error?.name !== "WorkspaceUnknownSessionError") skipped += 1;
        continue;
      }
    }
    try {
      const result = await deps.remove(id);
      deleted += 1;
      gone.push(id, ...list(result?.deleted));
    } catch {
      failed += 1;
    }
  }
  if (gone.length) {
    try {
      deps.forget?.([...new Set(gone)]);
    } catch {
      // 只是顺手忘掉
    }
  }
  return { deleted, skipped, failed, later: old.length - batch.length };
}

/**
 * 「快捷输入」入口是否被用户固定在侧栏「更多」外面。页面的 localStorage 每次启动都清空（origin 跟着端口变），
 * 所以记在插件目录下的小文件里：没有文件 = 默认（收在「更多」里）。
 * @param {{ file: string, fs: { readFile: Function, writeFile: Function, rename: Function, mkdir: Function, rm: Function } }} deps
 */
export function createEntryPrefs({ file, fs }) {
  let queue = Promise.resolve();
  return {
    async get() {
      try {
        return JSON.parse(await fs.readFile(file, "utf8"))?.pinned === true;
      } catch {
        return false;
      }
    },
    set(pinned) {
      const write = async () => {
        if (!pinned) {
          await fs.rm(file, { force: true });
          return;
        }
        await fs.mkdir(dirname(file), { recursive: true });
        const tmp = `${file}.${process.pid}.tmp`;
        await fs.writeFile(tmp, JSON.stringify({ pinned: true }), { mode: 0o600 });
        await fs.rename(tmp, file);
      };
      // 连点几下也按先后写
      const next = queue.then(write, write);
      queue = next.catch(() => {});
      return next;
    },
  };
}

/**
 * 「快捷输入」页的路由（同 lib/watch-center.js 的 watchRoute：只 POST、要自定义请求头、同源；注册时 index.js 另外
 * 要求只绑本机回环地址）。请求、回 `{ ok, value }`：
 *   `{ op: "history", before? }` 最近一页（quickHistory）；
 *   `{ op: "items", ids }` 这几件的最新样子（页面轮询还在做的，最多 POLL_IDS 个）；
 *   `{ op: "title", sessionId }` 一件事的标题（第一句话），侧栏不列这些会话，通知要用；
 *   `{ op: "entry" }` / `{ op: "pin", pinned }` 侧栏入口放哪（createEntryPrefs）。
 * @param deps.history - (before, signal) => Promise<quickHistory 的结果>。
 * @param deps.items - (ids, signal) => Promise<{ items }>。
 * @param deps.title - (会话 id, signal) => Promise<string>（不是快捷输入的会话回 ""）。
 * @param deps.entry - createEntryPrefs 的结果。
 */
export function quickRoute({ history, items = null, title = null, entry = null, quick = null }) {
  return {
    path: "/api/qiao-quick", methods: ["POST"], requestBody: "buffered",
    async fetch(request) {
      const headers = { "cache-control": "no-store" };
      const reply = (value) => Response.json({ ok: true, value }, { headers });
      try {
        if (request.method !== "POST" || request.headers.get("x-qiao-quick") !== "1"
          || !/^application\/json\b/i.test(request.headers.get("content-type") ?? "")
          || ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) throw new Error("refused");
        const input = await request.text();
        if (input.length > 4096) throw new Error("too large");
        const body = JSON.parse(input);
        switch (body?.op) {
          case "history": {
            const before = body.before && Number.isFinite(body.before.at) && typeof body.before.id === "string" ? { at: body.before.at, id: body.before.id } : null;
            return reply(await history(before, request.signal));
          }
          case "items": {
            const ids = list(body.ids).filter((id) => typeof id === "string" && id !== "" && id.length <= 200);
            if (!items || ids.length === 0 || ids.length > POLL_IDS) break;
            return reply(await items([...new Set(ids)], request.signal));
          }
          case "title":
            if (!title || typeof body.sessionId !== "string" || body.sessionId === "") break;
            return reply({ title: await title(body.sessionId, request.signal) });
          case "quick": // 是不是快捷输入的会话（无痕的也算，只回是不是）
            if (!quick || typeof body.sessionId !== "string" || body.sessionId === "") break;
            return reply({ quick: quick(body.sessionId) === true });
          case "entry":
            if (!entry) break;
            return reply({ pinned: await entry.get() });
          case "pin":
            if (!entry || typeof body.pinned !== "boolean") break;
            await entry.set(body.pinned);
            return reply({ pinned: body.pinned });
          default:
            break;
        }
        throw new Error("unknown op");
      } catch {
        return Response.json({ ok: false }, { headers });
      }
    },
  };
}
