/**
 * 「手机」工作台：一面设备墙，看所有连着的 iPhone 的实时画面；AI 能同时控制几部，用户能点进一部自己操作。
 * 设计稿：knowledge-base design/qiao-workbench-phone/index.html。手机这头用 Manina（manina.js）：这台 Mac 当投屏接收端和蓝牙键鼠，
 * 不用 Manina 的账号和模型，判断下一步的是 Bot 自己的模型。
 *
 * - 不分项目（清单 project: false）：所有会话、Bot 打开的是同一面墙。
 * - 面板是 kind 起的本机页面（127.0.0.1、随机端口、地址里带 key），画面、操作都经它转给 Manina，Manina 的令牌不进网页。
 * - 一部手机同一时间只归一个会话 / Bot 操作（Bot 的私聊和各个群算同一个，宿主 ownerOf），2 分钟没动就放开（用户也能在面板上点「放开」，或者让另一个对话带 force 抢过来）；Agent 会话按标题说是哪个；看不受限。
 * - 用户点「我来操作」接管一部：AI 对它的 phone_act 等用户交还（最多 10 分钟），交还后先让它重新看一眼，不接着点。
 * - 撤不回的点按先问（gate.js），付款类在「完全访问」下也不替点；输入不许带换行。
 *
 * 只用 Node 标准库。
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { labelAt, piecesText, tapRisk, toScreen } from "./gate.js";
import { forgotMac, locateManina, maninaConfigDir, ManinaServer, modelName, PhoneError, phoneReady, phoneSteps, receiverOf, turnedAway } from "./manina.js";
import { adbConnect, adbDisconnect, adbPair, androidReady, androidSteps, downloadAdb, listAndroid, locateAdb, PLATFORM_TOOLS } from "./android.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_DIR = join(HERE, "ui");

/** 一部手机多久没被 AI 动过就不再算归谁（别的对话一轮做完就不该一直占着；同一轮里两下之间很少隔这么久）。 */
export const CLAIM_MS = 2 * 60_000;
/** 用户接管时 AI 最多等多久。 */
export const TAKEOVER_WAIT_MS = 10 * 60_000;
/** 「AI 操作中」显示多久。 */
const BUSY_MS = 20_000;
/** 面板、工具多久没来就不再定时刷手机状态（服务照跑，iPhone 才能随时选投屏）。 */
const ACTIVE_MS = 2 * 60_000;
const POLL_MS = 2000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Manina 给每部手机的名字：第一部 main，之后 phone2、phone3…（Manina 只认字母数字和 -，中文名记在 labels.json）。 */
export function nextName(existing) {
  if (!existing.includes("main")) return "main";
  for (let n = 2; ; n++) if (!existing.includes(`phone${n}`)) return `phone${n}`;
}

/** 给模型和面板的一行状态。 */
export function stateOf(s) {
  if (s === undefined) return "not_found";
  if (phoneReady(s)) return "ready";
  if (!s.paired) return "not_paired";
  if (!s.keyboard) return "bluetooth";
  if (!s.mirroring) return "not_mirroring";
  return "no_pointer";
}

const STATE_TEXT = {
  ready: "可以用", not_paired: "还没配对", bluetooth: "蓝牙没连上（解锁 iPhone、放在电脑旁边）", not_mirroring: "没在投屏", no_pointer: "看不到指针（打开辅助触控）", not_found: "没有这部手机",
  unauthorized: "手机上还没点「允许 USB 调试」", offline: "连接断了（重插数据线，或重连无线调试）", no_input: "手机不让这台电脑点按（开发者选项里打开「USB 调试（安全设置）」）", "no permissions": "adb 没有权限连这部手机",
};

/** 一部安卓手机的状态（adb 的 state + 能不能点按）。 */
export function androidState(info) {
  if (info === undefined) return "not_found";
  if (info.state === "device") return info.input === false ? "no_input" : "ready";
  return info.state;
}

/** Manina 错误码 → 给模型的话。 */
function explain(error, label) {
  const code = error?.code;
  const said = error instanceof Error ? error.message : String(error);
  if (code === "not_mirroring") return `${label} 没在投屏：请用户在这部 iPhone 上选控制中心 → 屏幕镜像 → 投屏列表里它的名字。（${said}）`;
  if (code === "not_paired" || code === "bluetooth_not_connected" || code === "no_phone") return `${label} 现在没连上这台电脑：请用户解锁它放在电脑旁边，或在右栏「手机」里看哪一步没好。（${said}）`;
  if (code === "busy") return `${label} 正被别的任务占着（${said}），稍后再试。`;
  return said;
}

/**
 * @param api.home - 这个工作台自己的数据目录（labels.json、服务日志）。
 * @param api.deps - 依赖接口（manina）。
 * @param api.host - 宿主接口（审批、附件、模型信息、会话归谁）；用户自己做的包拿不到，这里就不给工具。
 * @param api.qiaoUi - 客户端带的独立网页用 qiao-ui 的目录（面板页面按 qiao-ui 写，和 Qiao 一个样子；框架 2 起有）。
 */
export function create({ home, env = process.env, log = () => {}, deps = null, host = null, qiaoUi = null, platform = process.platform, homeDir = homedir(), spawnImpl, fetchImpl = globalThis.fetch, now = () => Date.now(), pollMs = POLL_MS, actDelayMs = 700, claimMs = CLAIM_MS, takeoverWaitMs = TAKEOVER_WAIT_MS }) {
  const configDir = maninaConfigDir(env, homeDir);
  const server = new ManinaServer({
    binary: async () => {
      if (deps?.has?.("manina") && deps.available("manina")) await deps.ready("manina");
      return locateManina({ deps, env, home: homeDir });
    },
    configDir,
    logPath: join(home, "manina-serve.log"),
    // Manina 用 PATH 上的 adb 连安卓手机。
    // 配置目录明说（和这里找 server.json 的是同一个）。PATH 里一直放「下载的 adb 会在的地方」和找到的 adb 所在的目录：
    // Manina 每次用 adb 都重新找，第一次下好之后不用重起服务（重起会让所有 iPhone 断投屏，审查 12-11）。
    extraEnv: () => ({ MANINA_CONFIG_DIR: configDir, PATH: [adbDownloadDir, ...(adb ? [dirname(adb)] : []), env.PATH ?? process.env.PATH ?? ""].filter(Boolean).join(delimiter) }),
    ...(spawnImpl ? { spawnImpl } : {}),
    fetchImpl,
  });
  const request = (method, path, body, signal, options) => server.request(method, path, body, signal, options);

  // ── 安卓：adb（android.js） ──────────────────────────────────────────────
  let adb = platform === "darwin" ? locateAdb({ env, homeDir, home }) : null;
  const adbDownloadDir = join(home, "platform-tools", PLATFORM_TOOLS.version, "platform-tools");
  /** "ready" | "missing" | "downloading" | 出错的话。 */
  let adbState = adb ? "ready" : "missing";
  let adbProgress = null;
  let adbFetching = null;
  /** 没有 adb 就下官方的（下到 adbDownloadDir：Manina 的 PATH 里一直有它）。 */
  function ensureAdb() {
    if (adb) return Promise.resolve(adb);
    if (adbFetching) return adbFetching;
    adbState = "downloading";
    if (platform !== "darwin") {
      adbState = "安卓现在只支持 Mac";
      return Promise.reject(new Error(adbState));
    }
    adbFetching = downloadAdb({ home, fetchImpl, onProgress: (got, total) => (adbProgress = Math.min(99, Math.round((got / total) * 100))) })
      .then((path) => {
        adb = path;
        adbState = "ready";
        return path;
      })
      .catch((error) => {
        adbState = error instanceof Error ? error.message : String(error);
        throw error;
      })
      .finally(() => {
        adbFetching = null;
        adbProgress = null;
      });
    return adbFetching;
  }
  /** 安卓手机：`android:<serial>` → `{ serial, state, model, input?, help? }`。 */
  let androids = new Map();
  const isAndroid = (key) => typeof key === "string" && key.startsWith("android:");
  /** 给 Manina 的手机名：iPhone 是 `iphone:<名字>`，安卓就是键本身。 */
  const specOf = (key) => (isAndroid(key) ? key : `iphone:${key}`);
  const known = (key) => (isAndroid(key) ? androids.has(key) : statuses.has(key));
  const readyOf = (key) => (isAndroid(key) ? androidReady(androids.get(key)) : phoneReady(statuses.get(key)));
  const stateOfKey = (key) => (isAndroid(key) ? androidState(androids.get(key)) : stateOf(statuses.get(key)));
  const adbStateText = () => (adbState === "ready" || adbState === "downloading" ? adbState : `没下好：${adbState}`);
  const stepsOf = (key) => (isAndroid(key) ? androidSteps(androids.get(key), adbStateText(), adbProgress) : phoneSteps(statuses.get(key), mac));
  const modelOf = (key) => (isAndroid(key) ? androids.get(key)?.model || "" : modelName(statuses.get(key)?.model));
  async function refreshAndroid() {
    if (!adb) return;
    // adb 卡住（守护进程刚起、坏了）也别拖住 iPhone 的状态：最多等 5 秒。
    const list = await listAndroid(adb, { timeout: 5000 }).catch(() => null);
    if (list === null) return;
    const next = new Map();
    for (const d of list) {
      const key = `android:${d.serial}`;
      const before = androids.get(key);
      const info = { ...d, ...(before?.state === "device" && d.state === "device" ? { input: before.input, help: before.help } : {}) };
      next.set(key, info);
    }
    androids = next;
    // 新连上的：问 Manina 这部手机让不让点按（小米等要另开「USB 调试（安全设置）」）。
    for (const [key, info] of androids) {
      if (info.state !== "device" || info.input !== undefined) continue;
      try {
        const status = await request("GET", `/android?phone=${encodeURIComponent(key)}`, undefined, AbortSignal.timeout(5000));
        info.input = status?.input !== false;
        if (status?.help) info.help = status.help;
      } catch {}
    }
  }

  // ── 手机列表 ───────────────────────────────────────────────────────────
  const labelsFile = join(home, "labels.json");
  const readLabels = () => {
    try {
      const value = JSON.parse(readFileSync(labelsFile, "utf8"));
      return value && typeof value === "object" ? value : {};
    } catch {
      return {};
    }
  };
  const writeLabels = (value) => {
    mkdirSync(home, { recursive: true });
    writeFileSync(labelsFile, JSON.stringify(value, null, 2));
  };
  /** Manina 名 → 最近一次的状态。 */
  let statuses = new Map();
  let mac = undefined;
  let lastError = null;
  /** 正在加的那部：`{ name, label, at }`。 */
  let adding = null;
  /** Manina 名 → `{ owner, place, at }`：归哪个会话 / Bot 操作。 */
  const claims = new Map();
  /** 用户接管着的手机（Manina 名）。 */
  const takeover = new Set();
  /** 每部手机被接管过几次：AI 等审批时用户接管又交还了，排到队时也看得出来（不点）。 */
  const takeovers = new Map();
  /** Manina 名 → `{ text, at, place, tap? }`：AI 最近做了什么（面板上显示，tap 是相对位置 0–1）。 */
  const activity = new Map();
  /** 同一部手机上的操作排队。 */
  const queues = new Map();
  const inQueue = (name, task) => {
    const prev = queues.get(name) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(task);
    queues.set(name, run.catch(() => {}));
    return run;
  };

  const labelOf = (key) => readLabels()[key] || modelOf(key) || (isAndroid(key) ? "安卓手机" : key === "main" ? "iPhone" : key);
  /** 面板、工具里算「这台电脑的手机」的（键）：配过的 iPhone 加上正在加的那部，adb 看得到的安卓手机。 */
  const devices = () => [...[...statuses.values()].filter((s) => s.paired || adding?.name === s.name || s.keyboard).map((s) => s.name), ...androids.keys()];

  let activeUntil = 0;
  let timer = null;
  let disposed = false;
  const touch = () => {
    activeUntil = now() + ACTIVE_MS;
    if (timer === null && !disposed) schedule(0);
  };
  async function refresh() {
    const full = adding !== null;
    if (full) {
      const list = await request("GET", "/devices");
      if (list?.mac) mac = list.mac;
    }
    const phones = (await request("GET", "/iphones"))?.phones ?? [];
    statuses = new Map(phones.filter((s) => typeof s?.name === "string").map((s) => [s.name, s]));
    await refreshAndroid();
    lastError = null;
    // 正在加的安卓手机：adb 里新冒出来的那部就是它，记上名字。
    if (adding?.platform === "android" && adding.name === null) {
      const fresh = [...androids.keys()].find((key) => !adding.before.has(key));
      if (fresh !== undefined) {
        adding.name = fresh;
        if (adding.label) writeLabels({ ...readLabels(), [fresh]: adding.label });
      }
    }
    // 加好了（iPhone：键鼠、投屏、指针都好了；安卓：允许了、能点按）就收起清单。
    if (adding !== null && adding.name !== null && readyOf(adding.name)) adding = null;
  }
  function schedule(delay) {
    timer = setTimeout(async () => {
      timer = null;
      if (disposed) return;
      try {
        await refresh();
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      if (now() < activeUntil || adding !== null) schedule(pollMs);
    }, delay);
    timer.unref?.();
  }
  const pairedBefore = () => {
    try {
      return readdirSync(configDir).some((f) => /^iphone.*\.json$/.test(f));
    } catch {
      return false;
    }
  };

  // ── 给面板和工具的快照 ─────────────────────────────────────────────────
  const claimOf = (name) => {
    const c = claims.get(name);
    if (c === undefined) return null;
    if (now() - c.at > claimMs) {
      claims.delete(name);
      return null;
    }
    return c;
  };
  function snapshot() {
    const list = devices().map((key) => {
      const act = activity.get(key);
      const claim = claimOf(key);
      return {
        name: key,
        platform: isAndroid(key) ? "android" : "iphone",
        label: labelOf(key),
        model: modelOf(key),
        ...(isAndroid(key) ? {} : { receiver: receiverOf(statuses.get(key)) }),
        state: stateOfKey(key),
        ready: readyOf(key),
        takeover: takeover.has(key),
        busy: act !== undefined && now() - act.at < BUSY_MS && !takeover.has(key),
        holder: claim?.place ?? null,
        claimed: claim !== null,
        act: act ? { text: act.text, at: act.at, ...(act.tap ? { tap: act.tap } : {}) } : null,
        steps: readyOf(key) ? [] : stepsOf(key),
      };
    });
    const add =
      adding === null
        ? null
        : adding.platform === "android"
          ? { platform: "android", name: adding.name, label: adding.label, steps: androidSteps(adding.name ? androids.get(adding.name) : undefined, adbStateText(), adbProgress) }
          : { platform: "iphone", name: adding.name, label: adding.label, steps: phoneSteps(statuses.get(adding.name), mac) };
    return { devices: list, adding: add, error: lastError };
  }

  // ── 面板的操作 ─────────────────────────────────────────────────────────
  async function startAdd(label, platform = "iphone") {
    const clean = typeof label === "string" ? label.trim().slice(0, 20) : "";
    if (platform === "android") {
      // 先记下现在已有的，之后 adb 里新冒出来的就是这部；没有 adb 就在后台下（面板上看进度）。
      adding = { platform: "android", name: null, label: clean || null, before: new Set(androids.keys()), at: now() };
      void ensureAdb()
        .then(() => server.ensure())
        .then(() => refresh())
        .catch((error) => (lastError = error instanceof Error ? error.message : String(error)));
      touch();
      return;
    }
    await server.ensure();
    await refresh().catch(() => {});
    const name = nextName([...statuses.values()].filter((s) => s.paired).map((s) => s.name));
    if (clean !== "") writeLabels({ ...readLabels(), [name]: clean });
    adding = { platform: "iphone", name, label: clean || null, at: now() };
    remember(await request("POST", "/iphone/pair", { phone: `iphone:${name}` }));
    touch();
  }
  /** 配对接口回的就是这部手机的状态：马上记下，清单不用等下一次刷新。 */
  function remember(status) {
    if (typeof status?.name === "string") statuses = new Map([...statuses, [status.name, status]]);
  }
  /** 重新连接：没全好的手机再开一次 3 分钟的配对窗口（投屏接收端只在窗口里放进第一台来投屏的 iPhone）。 */
  async function reconnect(name) {
    if (isAndroid(name)) {
      // 无线连的（序列号就是 IP:端口）再连一次；插线的拔了重插就行。
      const serial = name.slice("android:".length);
      if (/:\d+$/.test(serial) && adb) await adbConnect(adb, serial);
      await refresh().catch(() => {});
      return;
    }
    await server.ensure();
    remember(await request("POST", "/iphone/pair", { phone: `iphone:${name}` }));
    touch();
  }
  async function remove(name) {
    if (isAndroid(name)) {
      const serial = name.slice("android:".length);
      if (/:\d+$/.test(serial) && adb) await adbDisconnect(adb, serial);
    } else await request("POST", "/iphone/forget", { phone: `iphone:${name}` });
    const labels = readLabels();
    delete labels[name];
    writeLabels(labels);
    claims.delete(name);
    takeover.delete(name);
    activity.delete(name);
    if (adding?.name === name) adding = null;
    await refresh().catch(() => {});
  }
  function rename(name, label) {
    const clean = typeof label === "string" ? label.trim().slice(0, 20) : "";
    writeLabels({ ...readLabels(), [name]: clean });
  }

  /** 面板上用户自己点：相对位置（0–1）换成 Manina 截图像素（画面长边缩到 1560）。 */
  async function userAct(name, body) {
    if (!takeover.has(name)) throw new PhoneError("not_taken", "先点「我来操作」");
    const spec = specOf(name);
    const op = body?.op;
    // 截图的大小用 /phones/screen 问（不识字）：顺便让 Manina 记下现在的画面大小——手机转过横竖屏后它会拒绝按旧大小算的点按。
    const frameSize = async () => {
      const screen = await request("GET", `/phones/screen?phone=${encodeURIComponent(spec)}`);
      if (!Number.isInteger(screen?.width) || !Number.isInteger(screen?.height)) throw new PhoneError("no_frame", "读不出画面大小");
      return [screen.width, screen.height];
    };
    const at = (w, h, rx, ry) => [Math.min(w - 1, Math.max(0, Math.round(Number(rx) * w))), Math.min(h - 1, Math.max(0, Math.round(Number(ry) * h)))];
    let act;
    if (op === "tap" || op === "press") {
      const [w, h] = await frameSize();
      const [x, y] = at(w, h, body.rx, body.ry);
      act = op === "press" ? { op, x, y, ms: 800 } : { op, x, y };
    } else if (op === "drag") {
      const [w, h] = await frameSize();
      const [x, y] = at(w, h, body.rx, body.ry);
      const [toX, toY] = at(w, h, body.rx2, body.ry2);
      act = { op, x, y, toX, toY, hold: 0 };
    } else if (op === "swipe" && ["up", "down", "left", "right"].includes(body.direction)) act = { op, direction: body.direction };
    else if (op === "back" || op === "home") act = { op };
    else if (op === "type" && typeof body.text === "string" && body.text !== "" && body.text.length <= 2000) act = { op, text: body.text };
    else throw new PhoneError("bad_request", "不认识的操作");
    await inQueue(name, () => request("POST", "/phones/act", { ...act, phone: spec }));
  }

  // ── 面板的本机页面 ─────────────────────────────────────────────────────
  let panel = null;
  const key = randomBytes(18).toString("hex");
  const keyOk = (given) => {
    const a = Buffer.from(String(given ?? ""));
    const b = Buffer.from(key);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const STATIC = { "/": ["index.html", "text/html; charset=utf-8"], "/app.js": ["app.js", "text/javascript; charset=utf-8"], "/style.css": ["style.css", "text/css; charset=utf-8"] };
  /** 页面用的 qiao-ui（只这几份，从客户端带的目录读）。 */
  const QIAO_UI = { "/qiao-ui/qiao-ui.js": "text/javascript; charset=utf-8", "/qiao-ui/react.production.min.js": "text/javascript; charset=utf-8", "/qiao-ui/react-dom.production.min.js": "text/javascript; charset=utf-8", "/qiao-ui/tokens.css": "text/css; charset=utf-8", "/qiao-ui/components.css": "text/css; charset=utf-8" };
  const readBody = async (req) => {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 64 * 1024) throw new PhoneError("too_large", "太大了");
      chunks.push(chunk);
    }
    try {
      return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    } catch {
      throw new PhoneError("bad_request", "不是 JSON");
    }
  };
  const send = (res, status, body, type = "application/json; charset=utf-8") => {
    res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    res.end(type.startsWith("application/json") ? JSON.stringify(body) : body);
  };
  async function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    // 只答本机这个端口（别的网页把域名指到 127.0.0.1 也进不来）。
    if (req.headers.host !== `127.0.0.1:${panel.port}`) return send(res, 403, { error: "forbidden" });
    const st = STATIC[url.pathname];
    if (req.method === "GET" && st !== undefined) {
      // 页面本身不带数据：地址里有 key，接口都要它。
      return send(res, 200, readFileSync(join(UI_DIR, st[0])), st[1]);
    }
    const lib = QIAO_UI[url.pathname];
    if (req.method === "GET" && lib !== undefined) {
      if (qiaoUi === null) return send(res, 404, { error: "这个 Qiao 没带 qiao-ui，要更新 Qiao" });
      return send(res, 200, readFileSync(join(qiaoUi, url.pathname.slice("/qiao-ui/".length))), lib);
    }
    if (!url.pathname.startsWith("/api/")) return send(res, 404, { error: "not found" });
    if (!keyOk(req.headers["x-key"] ?? url.searchParams.get("key"))) return send(res, 401, { error: "unauthorized" });
    if (req.method !== "GET" && req.headers["x-key"] === undefined) return send(res, 403, { error: "forbidden" });
    touch();
    const route = `${req.method} ${url.pathname.slice(5)}`;
    try {
      if (route === "GET state") return send(res, 200, snapshot());
      if (route === "GET frame") {
        const name = url.searchParams.get("phone") ?? "";
        if (!known(name)) return send(res, 404, { error: "没有这部手机" });
        if (isAndroid(name)) {
          // 安卓没有「只看不占」的接口：取一张截图（视频流里的一帧，很快），和 AI 的操作一起排队。
          // 最多 5 秒：手机掉线时别把这部手机的队列堵住（AI 的操作在后面排着）。
          const screen = await inQueue(name, () => request("GET", `/phones/screen?phone=${encodeURIComponent(name)}`, undefined, AbortSignal.timeout(5000)));
          return send(res, 200, Buffer.from(screen.picture ?? "", "base64"), "image/jpeg");
        }
        const response = await request("GET", `/iphone/screen?phone=${encodeURIComponent(`iphone:${name}`)}`, undefined, undefined, { raw: true });
        return send(res, 200, Buffer.from(await response.arrayBuffer()), "image/jpeg");
      }
      const body = await readBody(req);
      const name = typeof body.phone === "string" ? body.phone : "";
      if (route === "POST add") await startAdd(body.label, body.platform === "android" ? "android" : "iphone");
      else if ((route === "POST android/pair" || route === "POST android/connect") && !adb) throw new PhoneError("not_ready", adbState === "downloading" ? "安卓组件还在下载，下好再配对" : "安卓组件还没装好", 409);
      else if (route === "POST android/pair") await adbPair(adb, String(body.address ?? "").trim(), String(body.code ?? "").trim());
      else if (route === "POST android/connect") {
        await adbConnect(adb, String(body.address ?? "").trim());
        await refresh().catch(() => {});
      }
      else if (route === "POST add/cancel") adding = null;
      else if (route === "POST reconnect" && known(name)) await reconnect(name);
      else if (route === "POST remove" && known(name)) await remove(name);
      else if (route === "POST rename" && known(name)) rename(name, body.label);
      else if (route === "POST release" && known(name)) claims.delete(name);
      else if (route === "POST takeover" && known(name)) {
        if (body.on === true) {
          takeover.add(name);
          takeovers.set(name, (takeovers.get(name) ?? 0) + 1);
        } else takeover.delete(name);
      } else if (route === "POST act" && known(name)) await userAct(name, body);
      else if (route === "POST settings" && ["bluetooth", "bluetooth-privacy", "accessibility"].includes(body.pane)) await request("POST", "/mac/settings", { pane: body.pane });
      else return send(res, 404, { error: "not found" });
      return send(res, 200, snapshot());
    } catch (error) {
      const status = error instanceof PhoneError && error.status ? error.status : error?.code === "not_taken" || error?.code === "bad_request" ? 400 : 502;
      return send(res, status, { error: error instanceof Error ? error.message : String(error), code: error?.code ?? null });
    }
  }
  function startPanel() {
    if (panel !== null) return panel.ready;
    panel = { port: 0, server: createServer((req, res) => void handle(req, res).catch(() => send(res, 500, { error: "internal" }))) };
    panel.ready = new Promise((resolve, reject) => {
      panel.server.once("error", reject);
      panel.server.listen(0, "127.0.0.1", () => {
        panel.port = panel.server.address().port;
        resolve(panel.port);
      });
    });
    return panel.ready;
  }

  // ── 工具 ───────────────────────────────────────────────────────────────
  const sessionOf = (exec) => exec?.agent?.session?.id ?? "unknown";
  const ownerOf = (exec) => host?.ownerOf?.(sessionOf(exec)) ?? `session:${sessionOf(exec)}`;
  /** 会话标题（侧栏上那个；还没起标题时空串）：Agent 会话没有「谁的私聊」可说，就说它的标题。 */
  const titleOf = (session) => {
    let title = "";
    try {
      for (const event of session?.snapshotEvents?.() ?? []) {
        if (event?.type === "session/title" && typeof event.data?.title === "string") title = event.data.title.trim();
      }
    } catch {}
    return title;
  };
  const placeOf = (exec) => {
    const place = host?.placeOf?.(sessionOf(exec));
    if (place) return place;
    const title = titleOf(exec?.agent?.session);
    return title ? `对话「${title.length > 30 ? `${title.slice(0, 30)}…` : title}」` : "另一个对话";
  };
  /** 每个会话 / Bot 在每部手机上最近看到的屏幕（坐标换算、找落点上的字）。 */
  const views = new Map();
  const viewKey = (exec, name) => `${ownerOf(exec)}\u0000${name}`;

  /** 模型说的是哪部：名字或显示名；只有一部能用时可以不说。 */
  async function pick(phone, exec) {
    await server.ensure();
    await refresh().catch((error) => {
      throw new Error(explain(error, "手机"));
    });
    touch();
    const list = devices();
    if (list.length === 0) throw new Error("这台电脑还没连手机：请用户在右栏「手机」里点「添加手机」（或用 workbench_open 打开「手机」工作台给用户看）。");
    const wanted = typeof phone === "string" ? phone.trim() : "";
    if (wanted === "") {
      const ready = list.filter(readyOf);
      if (ready.length === 1) return ready[0];
      if (list.length === 1) return list[0];
      throw new Error(`连着 ${list.length} 部手机，phone 要说是哪部：${list.map((k) => `「${labelOf(k)}」`).join("、")}（先用 phone_list 看）。`);
    }
    const found = list.find((k) => k === wanted || labelOf(k) === wanted || specOf(k) === wanted);
    if (found === undefined) throw new Error(`没有「${wanted}」这部手机：${list.map((k) => `「${labelOf(k)}」`).join("、")}`);
    return found;
  }

  async function imageRoute(exec) {
    const service = host?.llm?.();
    const routed = exec?.agent?.session?.requestHeader?.()?.config;
    const provider = routed?.provider ?? exec?.agent?.options?.provider;
    const model = routed?.model ?? exec?.agent?.options?.model;
    if (service === undefined || provider === undefined || model === undefined) return null;
    try {
      const info = await service.resolveModelInfo(provider, model, exec.signal);
      return Array.isArray(info?.inputModalities) && info.inputModalities.includes("image") ? { service, provider, model } : null;
    } catch {
      return null;
    }
  }
  /** 模型真正看到的图多大（有的线路发出去前还会再缩：dsh 的 llm.imageRequestTarget）。 */
  async function seenSize(route, ref) {
    try {
      const target = await route.service.imageRequestTarget?.(route.provider, route.model, ref);
      if (Number.isFinite(target?.width) && Number.isFinite(target?.height) && target.width > 0 && target.height > 0) return { width: target.width, height: target.height };
    } catch {}
    return { width: ref.width, height: ref.height };
  }

  async function look(exec, name, lead = "") {
    const label = labelOf(name);
    let screen;
    try {
      screen = await inQueue(name, () => request("GET", `/phones/screen?text=1&phone=${encodeURIComponent(specOf(name))}`, undefined, exec?.signal));
    } catch (error) {
      throw new Error(explain(error, label));
    }
    const view = { width: screen.width, height: screen.height, shownWidth: screen.width, shownHeight: screen.height, text: screen.text ?? [] };
    let image;
    const store = host?.attachments?.();
    const route = store !== undefined && typeof screen.picture === "string" ? await imageRoute(exec) : null;
    if (route !== null) {
      const ref = await store.saveImage({ data: Buffer.from(screen.picture, "base64"), mediaType: "image/jpeg", name: `${name}-screen.jpg` });
      const seen = await seenSize(route, ref);
      view.shownWidth = seen.width || screen.width;
      view.shownHeight = seen.height || screen.height;
      image = { attachmentId: ref.attachmentId, mediaType: ref.mediaType, bytes: ref.bytes, width: ref.width, height: ref.height, ...(ref.name === undefined ? {} : { name: ref.name }) };
    }
    views.set(viewKey(exec, name), view);
    const note = "坐标都是这张截图的像素（左上角 0,0）；文字后面的数字是那段字中间的位置。";
    const head = image ? `「${label}」屏幕截图 ${view.shownWidth}×${view.shownHeight}。${note}` : `「${label}」屏幕（当前模型看不了图片，只有文字；没有字的图标看不到，按字点用 phone_act 的 text）。屏幕 ${view.shownWidth}×${view.shownHeight}。${note}`;
    return { text: `${lead}${head}\n屏幕上的文字：\n${piecesText(view)}`, ...(image ? { image } : {}) };
  }

  async function confirmTap(label, phoneLabel, exec) {
    const risk = tapRisk(label);
    if (risk === null) return;
    const service = host?.approval?.();
    const never = service !== undefined && exec?.agent !== undefined && service.effectivePolicy?.(exec.agent.session) === "never";
    if (risk === "pay" && never) throw new Error(`「${label}」是付款类按钮，不替用户点。停下来，告诉用户「${phoneLabel}」已经到了这一步，请用户自己在手机上确认。`);
    if (never) return;
    if (service === undefined || exec?.agent === undefined) throw new Error(`点「${label}」会真实生效，需要用户批准，但现在没有审批渠道。先别点，把要做的事告诉用户。`);
    const outcome = await service.request({
      agent: exec.agent,
      toolName: "phone_act",
      callId: exec.callId,
      reason: `tap "${label}" on the user's phone ${phoneLabel}`,
      displayReason: { zh: `在「${phoneLabel}」上点「${label}」（会真实生效）`, en: `Tap "${label}" on ${phoneLabel} (takes real effect)` },
      ...(exec.signal ? { signal: exec.signal } : {}),
    });
    if (outcome === "allowed-once") return;
    if (outcome === "rejected") throw new Error(`用户没有批准点「${label}」。不要换别的方式去做同一件事；停下来，说明到了哪一步，问用户要怎么办。`);
    if (outcome === "cancelled") throw new Error(`点「${label}」的审批被取消了，没有点。`);
    throw new Error(`点「${label}」需要用户批准，但现在没有人能批准，没有点。`);
  }

  /** 归谁：别的会话 / Bot 占着（2 分钟内动过）就不让动；用户接管着就等交还。 */
  async function holdFor(name, exec, force = false) {
    const label = labelOf(name);
    if (takeover.has(name)) {
      const until = now() + takeoverWaitMs;
      while (takeover.has(name)) {
        if (exec?.signal?.aborted) throw new Error("已取消");
        if (now() > until) throw new Error(`用户还在操作「${label}」，等了 ${Math.round(takeoverWaitMs / 60_000)} 分钟没交还。先做别的，或者问用户。`);
        await sleep(1000);
      }
      return "handed-back";
    }
    const claim = claimOf(name);
    const owner = ownerOf(exec);
    if (claim !== null && claim.owner !== owner && !force) throw new Error(`「${label}」正被${claim.place}使用（一部手机同一时间只归一个对话操作）。换一部、等它用完（2 分钟没动就放开）；用户要你接着用这部的话，带 force: true 再做一次。`);
    claims.set(name, { owner, place: placeOf(exec), at: now() });
    return "ok";
  }

  const render = (_args, value) => [{ type: "text", text: value.text }, ...(value.image ? [{ type: "image", attachment: value.image }] : [])];
  const PHONE = { type: "string", description: "哪部手机：phone_list 里的名字；只连了一部时可以不给" };

  const listTool = {
    name: "phone_list",
    description: "这台电脑连着哪些手机：名字、型号、能不能用（没投屏、用户在操作、别的对话在用）。要同时操作几部时先看这个。",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    output: { schema: {}, render },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      await server.ensure();
      await refresh().catch((error) => {
        throw new Error(explain(error, "手机"));
      });
      touch();
      const list = devices();
      if (list.length === 0) return { text: "这台电脑还没连手机：请用户在右栏「手机」里点「添加手机」。" };
      const owner = ownerOf(exec);
      const lines = list.map((key) => {
        const claim = claimOf(key);
        const notes = [STATE_TEXT[stateOfKey(key)] ?? stateOfKey(key)];
        if (takeover.has(key)) notes.push("用户正在操作，先别动");
        else if (claim !== null && claim.owner !== owner) notes.push(`正被${claim.place}使用`);
        return `- ${labelOf(key)}（${isAndroid(key) ? `安卓${modelOf(key) ? ` ${modelOf(key)}` : ""}` : modelOf(key) || "iPhone"}）：${notes.join("，")}`;
      });
      return { text: `连着 ${list.length} 部手机，phone 参数用前面的名字：\n${lines.join("\n")}` };
    },
  };

  const screenTool = {
    name: "phone_screen",
    description: "看一部手机现在的屏幕：返回截图（模型能看图时）和屏幕上每段文字及其位置。操作前先看一眼；phone_act 做完会自动再截一张。",
    parameters: { type: "object", properties: { phone: PHONE }, additionalProperties: false },
    output: { schema: {}, render },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      return look(exec, await pick(args?.phone, exec));
    },
  };

  const actTool = {
    name: "phone_act",
    description:
      "在一部手机上做一下，做完返回新的截图。几部手机可以在同一轮里各发一个，同时动。op：tap 点按（给 x、y，或者给 text 直接点那段字，按字点更稳）；press 长按（x、y，ms 可选）；" +
      "drag 拖动（x、y 到 to_x、to_y）；swipe 滑动（direction：up 往上滑看下面的内容 / down / left / right）；back 返回；home 回主屏；type 在当前输入框里打字（text，不能带换行，要发送就再点「发送」）。" +
      "坐标是这部手机最近一次截图的像素。打开 App：home 回主屏后点它的图标，或在主屏往下滑出搜索框输入名字。" +
      "发送、付款、删除这类按钮会先请用户批准，被拒就停下说明；遇到密码、验证码、面容 ID、系统权限弹窗，停下来交给用户。用户在右栏接管一部手机时，这个工具会等用户交还。",
    parameters: {
      type: "object",
      properties: {
        phone: PHONE,
        op: { type: "string", enum: ["tap", "press", "drag", "swipe", "back", "home", "type"] },
        x: { type: "integer", description: "截图像素，tap / press / drag 用" },
        y: { type: "integer", description: "截图像素，tap / press / drag 用" },
        to_x: { type: "integer", description: "drag 的终点" },
        to_y: { type: "integer", description: "drag 的终点" },
        text: { type: "string", description: "tap：要点的那段字（和截图里的字一模一样）；type：要输入的文字" },
        direction: { type: "string", enum: ["up", "down", "left", "right"], description: "swipe 的方向" },
        ms: { type: "integer", description: "press 按多久（毫秒），默认 800" },
        force: { type: "boolean", description: "这部正被别的对话用着、用户又说了要你接着用（「强行接管」「抢过来」之类）时给 true，从那个对话手里拿过来。用户没这么说不要给" },
      },
      required: ["op"],
      additionalProperties: false,
    },
    output: { schema: {}, render },
    isConcurrencySafe: () => true,
    timeoutMs: TAKEOVER_WAIT_MS + 120_000,
    async execute(args, exec) {
      const name = await pick(args?.phone, exec);
      const label = labelOf(name);
      const spec = specOf(name);
      const op = args?.op;
      const point = (key) => {
        const v = args?.[key];
        if (!Number.isInteger(v) || v < 0) throw new Error(`${key} 应为非负整数（截图像素）`);
        return v;
      };
      // 先把参数查一遍，别等占了手机才发现不对。
      if (!["tap", "press", "drag", "swipe", "back", "home", "type"].includes(op)) throw new Error("op 应为 tap / press / drag / swipe / back / home / type");
      if (op === "type") {
        if (typeof args.text !== "string" || args.text === "") throw new Error("type 要给 text");
        if (/[\r\n]/.test(args.text)) throw new Error("text 不能带换行：iPhone 上换行就是回车，可能直接发出去。分几次输入，要发送就点「发送」");
        if (args.text.length > 2000) throw new Error("text 太长（最多 2000 个字符）");
      }
      if (op === "swipe" && !["up", "down", "left", "right"].includes(args.direction)) throw new Error("swipe 要给 direction：up / down / left / right");
      const byText = op === "tap" && typeof args.text === "string" && args.text.trim() !== "";
      const view = views.get(viewKey(exec, name));
      if ((op === "tap" && !byText) || op === "press" || op === "drag") {
        if (view === undefined) throw new Error(`先用 phone_screen 看一眼「${label}」，坐标按那张截图给`);
      }
      const seenTakeovers = takeovers.get(name) ?? 0;
      const force = args?.force === true;
      if ((await holdFor(name, exec, force)) === "handed-back") {
        return look(exec, name, `用户刚操作过「${label}」并交还了，屏幕可能变了，这一下没做。看清楚再继续：\n`);
      }
      let body;
      let done;
      let tap;
      if (byText) {
        const text = args.text.trim();
        await confirmTap(text, label, exec);
        body = { op: "tap", text };
        done = `已在「${label}」上点「${text}」。`;
      } else if (op === "tap" || op === "press" || op === "drag") {
        const [x, y] = toScreen(view, point("x"), point("y"));
        if (op === "drag") {
          const [toX, toY] = toScreen(view, point("to_x"), point("to_y"));
          const hit = labelAt(view.text, toX, toY);
          if (Math.abs(toX - x) < 12 && Math.abs(toY - y) < 12 && hit !== undefined) await confirmTap(hit, label, exec);
          body = { op, x, y, toX, toY };
          done = `已在「${label}」上拖动。`;
        } else {
          const hit = labelAt(view.text, x, y);
          if (hit !== undefined) await confirmTap(hit, label, exec);
          body = op === "press" ? { op, x, y, ...(Number.isInteger(args.ms) ? { ms: Math.min(Math.max(args.ms, 100), 10_000) } : {}) } : { op, x, y };
          done = `已在「${label}」上${op === "press" ? "长按" : "点按"}${hit === undefined ? `（${args.x},${args.y}）` : `「${hit}」`}。`;
        }
        tap = { rx: x / view.width, ry: y / view.height };
      } else if (op === "swipe") {
        body = { op, direction: args.direction };
        done = `已在「${label}」上滑动。`;
      } else if (op === "back" || op === "home") {
        body = { op };
        done = op === "back" ? `「${label}」已返回。` : `「${label}」已回到主屏。`;
      } else {
        body = { op, text: args.text };
        done = `已在「${label}」上输入。`;
      }
      // 排到了再看一遍：等审批、排队的这段时间里用户可能接管了、别的对话可能占了（审批等过了 2 分钟）。
      const owner = ownerOf(exec);
      let outcome;
      try {
        outcome = await inQueue(name, async () => {
          if (takeover.has(name) || (takeovers.get(name) ?? 0) !== seenTakeovers) return "taken";
          const claim = claimOf(name);
          if (claim !== null && claim.owner !== owner && !force) return `lost:${claim.place}`;
          claims.set(name, { owner, place: placeOf(exec), at: now() });
          await request("POST", "/phones/act", { ...body, phone: spec }, exec?.signal);
          return "done";
        });
      } catch (error) {
        throw new Error(explain(error, label));
      }
      if (outcome === "taken") return look(exec, name, `用户在你要做之前接管了「${label}」，这一下没做。等用户交还后看清楚再继续：\n`);
      if (outcome.startsWith("lost:")) throw new Error(`「${label}」现在正被${outcome.slice(5)}使用，这一下没做。换一部，或者等它用完。`);
      activity.set(name, { text: done.replace(`「${label}」`, "").replace(/^已在上/, "").replace(/^已/, ""), at: now(), place: placeOf(exec), ...(tap ? { tap } : {}) });
      if (actDelayMs > 0) await sleep(actDelayMs);
      return look(exec, name, `${done}\n`);
    },
  };

  const waitTool = {
    name: "phone_wait",
    description: "等一部手机的屏幕上出现某段字（gone 为 true 时等它消失），最多 timeout 秒（默认 10，最多 30）。返回最后一张截图。",
    parameters: {
      type: "object",
      properties: { phone: PHONE, text: { type: "string", description: "要等的那段字" }, gone: { type: "boolean", description: "true：等它消失" }, timeout: { type: "integer", description: "最多等几秒，默认 10，最多 30" } },
      required: ["text"],
      additionalProperties: false,
    },
    output: { schema: {}, render },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const name = await pick(args?.phone, exec);
      const label = labelOf(name);
      const wanted = typeof args?.text === "string" ? args.text.trim() : "";
      if (wanted === "") throw new Error("text 不能为空");
      const seconds = Math.min(Math.max(Number.isInteger(args.timeout) ? args.timeout : 10, 1), 30);
      const deadline = now() + seconds * 1000;
      for (;;) {
        let screen;
        try {
          screen = await inQueue(name, () => request("GET", `/phones/screen?text=1&phone=${encodeURIComponent(specOf(name))}`, undefined, exec?.signal));
        } catch (error) {
          throw new Error(explain(error, label));
        }
        const there = (screen.text ?? []).some((p) => p.text.includes(wanted));
        if (there !== Boolean(args.gone)) return look(exec, name, `「${label}」上「${wanted}」${args.gone ? "已经不在了" : "出现了"}。\n`);
        if (now() >= deadline) return look(exec, name, `等了 ${seconds} 秒，「${label}」上「${wanted}」${args.gone ? "还在" : "没有出现"}。\n`);
        if (exec?.signal?.aborted) throw new Error("已取消");
        await sleep(700);
      }
    },
  };

  const supported = platform === "darwin";
  return {
    status: () => (supported ? { ok: true } : { ok: false, reason: "「手机」现在只支持 Mac" }),
    /** 配过手机的：Qiao 一打开就起服务，iPhone 才能随时选投屏。 */
    setup() {
      if (!supported || !pairedBefore()) return;
      void server.ensure().then(() => touch(), (error) => log(`manina: ${error instanceof Error ? error.message : String(error)}`));
    },
    async open({ theme, parent } = {}) {
      if (!supported) throw new Error("「手机」现在只支持 Mac");
      const port = await startPanel();
      touch();
      void server.ensure().catch((error) => {
        lastError = error instanceof Error ? error.message : String(error);
      });
      const query = new URLSearchParams({ key, ...(theme ? { theme } : {}), ...(parent ? { parent } : {}) });
      return { url: `http://127.0.0.1:${port}/?${query}` };
    },
    alive: async () => false,
    tick() {
      for (const name of [...claims.keys()]) claimOf(name);
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      panel?.server.close();
      panel = null;
      server.stop();
    },
    tools: host === null ? [] : [listTool, screenTool, actTool, waitTool],
    // 测试用。
    _internal: { snapshot, refresh, startAdd, remove, rename, takeover, takeovers, claims, activity, server, handle: (req, res) => handle(req, res), panelPort: () => panel?.port ?? null, key },
  };
}

export { turnedAway, forgotMac };
