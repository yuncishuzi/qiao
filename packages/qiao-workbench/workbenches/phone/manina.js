/**
 * Manina（github.com/Manina-AI/manina，BUSL-1.1）：找到程序、起或复用它的本机服务、每部 iPhone 连到哪一步。
 * 从 Qiao 连接器（qiao dsh-qiao-connectors/lib/phone.js，12-11 实测过）挪来，改成多部手机。
 *
 * - 程序：依赖 `manina`（qiao-runtime CDN 上转存的官方 release）；没发布时（开发）退回 QIAO_MANINA_PATH、Qiao 连接器装过的那份、
 *   用户自己装的 ~/.manina。
 * - 服务：一个配置目录只能跑一个（`server.json` 记端口和令牌）。在跑就用（用户终端起的也行），没有就起 `manina serve`，
 *   只停自己起的。配置目录用 Manina 默认的：配对、指针校准和用户自己的 manina 共用。
 * - 每部 iPhone 在 Manina 里有个名字（`iphone:NAME`，第一部是 main）；它的投屏接收端叫「Manina」或「Manina NAME」。
 *
 * 只用 Node 标准库。
 */
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** 这一版包用的 Manina（依赖清单里的版本和它一致）。 */
export const MANINA_VERSION = "0.2.10";

/** 每次请求都带：这一路不计 Manina 的使用统计（服务从此也不发）。 */
const STATS_OFF = { "X-Manina-Stats-Off": "1" };
/** 起服务时给的环境：关统计、关更新检查、不因空闲自己退出（一重启 iPhone 就得重选投屏）。 */
export const SERVE_ENV = { MANINA_TELEMETRY: "0", DO_NOT_TRACK: "1", MANINA_NO_UPDATE_CHECK: "1", MANINA_IDLE: "0" };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class PhoneError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = "PhoneError";
    this.code = code;
    this.status = status;
  }
}

/** 一个装好的 Manina 目录里的程序：官方包解开是 manina-darwin-<arch>/manina，也可能已经去掉了这一层。 */
export function binaryIn(dir, arch = process.arch === "x64" ? "x64" : "arm64") {
  for (const candidate of [join(dir, `manina-darwin-${arch}`, "manina"), join(dir, "manina")]) if (existsSync(candidate)) return candidate;
  return null;
}

/**
 * 找 Manina：依赖装好的 → QIAO_MANINA_PATH → Qiao 连接器装过的（<Qiao 数据>/oa-cli/manina/<版本>/manina，最新的）→ ~/.manina。
 * @returns 程序路径或 null。
 */
export function locateManina({ deps = null, env = process.env, home = homedir() } = {}) {
  if (deps?.has?.("manina") && deps.installed("manina")) {
    const found = binaryIn(deps.path("manina"));
    if (found !== null) return found;
  }
  const given = typeof env.QIAO_MANINA_PATH === "string" ? env.QIAO_MANINA_PATH.trim() : "";
  if (given !== "" && existsSync(given)) return given;
  const oa = join(home, "Library", "Application Support", "Qiao", "oa-cli", "manina");
  try {
    const versions = readdirSync(oa).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) {
      const found = binaryIn(join(oa, v));
      if (found !== null) return found;
    }
  } catch {}
  const own = join(home, ".manina", "bin", "manina");
  return existsSync(own) ? own : null;
}

/** Manina 的配置目录（Mac）：`server.json`、配对都在这里。 */
export function maninaConfigDir(env = process.env, home = homedir()) {
  return env.MANINA_CONFIG_DIR || join(home, "Library", "Application Support", "manina");
}

/**
 * 本机的 Manina 服务：找到在跑的那个（`server.json` + `/health`），或者起一个；之后的请求都带它的令牌。
 */
export class ManinaServer {
  /**
   * @param deps.binary - async () => manina 的路径（要先装好依赖时在这里装）。
   * @param deps.configDir - Manina 的配置目录。
   * @param deps.logPath - 自己起的服务的输出写到这里。
   */
  /**
   * @param deps.extraEnv - () => 起服务时另加的环境（安卓：PATH 里放 adb 所在的目录）。
   */
  constructor({ binary, configDir, logPath, extraEnv = () => ({}), spawnImpl = spawn, fetchImpl = globalThis.fetch, startTimeoutMs = 20_000, retryMs = 1000 }) {
    this.deps = { binary, configDir, logPath, extraEnv, spawnImpl, fetchImpl, startTimeoutMs, retryMs };
    /** 自己起的那个服务起的时候另加了什么环境（安卓：起的时候有没有 adb）。 */
    this.startedEnv = null;
    this.child = undefined;
    this.starting = undefined;
    this.endpoint = undefined;
    /** stop() 一次加一：起到一半被停掉的那个进程不留下。 */
    this.generation = 0;
  }

  readInfo() {
    try {
      const info = JSON.parse(readFileSync(join(this.deps.configDir, "server.json"), "utf8"));
      return typeof info?.port === "number" && typeof info?.token === "string" ? info : undefined;
    } catch {
      return undefined;
    }
  }

  async alive(info) {
    if (info === undefined) return false;
    try {
      const response = await this.deps.fetchImpl(`http://127.0.0.1:${info.port}/health`, { headers: { ...STATS_OFF, Authorization: `Bearer ${info.token}` }, signal: AbortSignal.timeout(2000) });
      return response.ok;
    } catch {
      return false;
    }
  }

  /** 服务是不是这个插件自己起的、还在。 */
  owns() {
    return this.child !== undefined && this.child.exitCode === null;
  }

  /** @returns 在跑的服务（`{ url, token }`），没有就起一个。 */
  ensure() {
    if (this.starting === undefined) this.starting = this.find().finally(() => (this.starting = undefined));
    return this.starting;
  }

  async find() {
    // 进程还在时一次 /health 慢了不算挂：多看两次，免得杀掉好好的服务（一重启 iPhone 就得重选投屏）。
    const tries = this.owns() ? 3 : this.readInfo() !== undefined ? 2 : 1;
    for (let i = 0; i < tries; i++) {
      if (i > 0) await sleep(this.deps.retryMs);
      const info = this.readInfo();
      if (await this.alive(info)) {
        this.endpoint = { url: `http://127.0.0.1:${info.port}`, token: info.token };
        return this.endpoint;
      }
    }
    this.endpoint = undefined;
    return this.start();
  }

  async start() {
    const { logPath, spawnImpl, startTimeoutMs } = this.deps;
    const generation = this.generation;
    const binary = await this.deps.binary();
    if (generation !== this.generation) throw new PhoneError("stopped", "已停止");
    if (typeof binary !== "string" || binary === "") throw new PhoneError("not_installed", "手机组件还没装好");
    if (this.owns()) this.child.kill("SIGTERM");
    mkdirSync(dirname(logPath), { recursive: true });
    let flag = "a";
    try {
      if (statSync(logPath).size > 2 * 1024 * 1024) flag = "w";
    } catch {}
    const fd = openSync(logPath, flag);
    let child;
    try {
      const extra = this.deps.extraEnv() ?? {};
      this.startedEnv = extra;
      child = spawnImpl(binary, ["serve"], { stdio: ["ignore", fd, fd], env: { ...process.env, ...SERVE_ENV, ...extra } });
    } finally {
      closeSync(fd);
    }
    this.child = child;
    let exited = false;
    child.once?.("exit", () => {
      exited = true;
      if (this.child === child) this.child = undefined;
    });
    child.once?.("error", () => {
      exited = true;
    });
    const deadline = Date.now() + startTimeoutMs;
    while (Date.now() < deadline) {
      await sleep(300);
      if (generation !== this.generation) {
        if (!exited) child.kill?.("SIGTERM");
        throw new PhoneError("stopped", "已停止");
      }
      const info = this.readInfo();
      if (info !== undefined && (await this.alive(info))) {
        this.endpoint = { url: `http://127.0.0.1:${info.port}`, token: info.token };
        return this.endpoint;
      }
      if (exited) break;
    }
    if (!exited) child.kill?.("SIGTERM");
    throw new PhoneError("server_failed", `手机组件没有起来${exited ? "（进程退出了）" : "（超时）"}，日志：${logPath}`);
  }

  /** 停掉自己起的服务（用户自己起的不动）。 */
  stop() {
    this.generation++;
    const child = this.child;
    this.child = undefined;
    this.endpoint = undefined;
    if (child !== undefined && child.exitCode === null) child.kill("SIGTERM");
  }

  /**
   * 一次请求。服务换过（令牌失效、端口变了）时重新找一次再试。
   * @param options.raw - true 时回 Response（图片），不解析 JSON。
   */
  async request(method, path, body, signal, { raw = false } = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const endpoint = this.endpoint ?? (await this.ensure());
      let response;
      try {
        response = await this.deps.fetchImpl(endpoint.url + path, {
          method,
          headers: { ...STATS_OFF, Authorization: `Bearer ${endpoint.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        this.endpoint = undefined;
        if (attempt === 0) continue;
        throw new PhoneError("server_failed", `连不上手机组件：${error instanceof Error ? error.message : String(error)}`);
      }
      if (response.status === 401 && attempt === 0) {
        this.endpoint = undefined;
        continue;
      }
      if (raw && response.ok) return response;
      const text = await response.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      if (!response.ok) throw new PhoneError(json?.code ?? "upstream", json?.error ?? `手机组件回了 HTTP ${response.status}`, response.status);
      return json;
    }
    throw new PhoneError("server_failed", "连不上手机组件");
  }
}

// ── 每部 iPhone 连到哪一步 ────────────────────────────────────────────────

/** 照 Manina 自己的 connectSteps（packages/client/src/connect.ts，v0.2.10）判断，换成 Qiao 的话（12-11 实测改过的几处见注释）。 */
const turnedAway = (s) => !s.paired && typeof s.stage === "string" && s.stage.startsWith("turned away");
const forgotMac = (s) => /forgotten this Mac|pair again on the iPhone/.test(s.stage ?? "");
const outdated = (bluetooth) => bluetooth.startsWith("the Bluetooth helper is older");

/** 这部手机在 iPhone 蓝牙、投屏列表里叫什么：第一部「Manina」，别的「Manina NAME」（以 Manina 报的为准）。 */
export function receiverOf(s) {
  if (typeof s?.receiver === "string" && s.receiver !== "") return s.receiver;
  return !s?.name || s.name === "main" ? "Manina" : `Manina ${s.name}`;
}

/**
 * @param s - 一部 iPhone 的状态（Manina 的 IPhoneStatus），还没有时 undefined。
 * @param mac - 这台 Mac 的情况（Manina 的 MacState），可能没有。
 * @returns 每一步 `{ key, where, text, mark, aside?, pane? }`；mark：done / now / todo / warn / fail。
 */
export function phoneSteps(s, mac) {
  // 要开权限的是 Qiao：Manina 由 Qiao 拉起，系统把蓝牙、辅助功能算在 Qiao 头上（Manina 自己报的 app 是「manina」，找不到）。
  const app = "Qiao";
  const receiver = receiverOf(s);
  const steps = [];
  const bt = s?.bluetooth ?? "starting";
  const btText = "打开蓝牙，允许 Qiao 使用蓝牙";
  if (bt === "powered on") steps.push({ key: "bluetooth", where: "mac", text: btText, mark: "done" });
  else if (bt === "powered off") steps.push({ key: "bluetooth", where: "mac", text: "控制中心 → 蓝牙 → 打开", mark: "now", pane: "bluetooth" });
  else if (bt === "permission denied") steps.push({ key: "bluetooth", where: "mac", text: `系统设置 → 隐私与安全性 → 蓝牙 → 打开「${app}」`, mark: "now", pane: "bluetooth-privacy" });
  else if (outdated(bt)) steps.push({ key: "bluetooth", where: "mac", text: "手机组件的蓝牙部分版本不对，删掉这部手机再加一次", mark: "fail" });
  else steps.push({ key: "bluetooth", where: "mac", text: btText, mark: "now", aside: "正在检查…" });

  if (mac?.accessibility !== undefined && !s?.keyboard) {
    steps.push(
      mac.accessibility
        ? { key: "accessibility", where: "mac", text: "Mac 弹出配对确认时会替你点「连接」", mark: "done" }
        : { key: "accessibility", where: "mac", text: `系统设置 → 隐私与安全性 → 辅助功能 → 打开「${app}」`, mark: "warn", aside: `列表里没有就点「+」加上 ${app}；也可以不开，Mac 弹出配对确认时自己点「连接」`, pane: "accessibility" },
    );
  }

  // 新配对时 iPhone 列出的是 Manina 蓝牙助手广播的名字（12-11 实测「manina」），配过以后才可能是 Mac 的名字。
  const pairText = `设置 → 蓝牙 → 点「${receiver}」→ 配对`;
  if (s !== undefined && turnedAway(s)) steps.push({ key: "pair", where: "iphone", text: "投屏画面里看不到指针，这部 iPhone 被拒绝了", mark: "fail", aside: "先打开辅助触控，再点「重新连接」" });
  else if (s?.keyboard) steps.push({ key: "pair", where: "iphone", text: pairText, mark: "done" });
  else if (s?.paired && !forgotMac(s)) steps.push({ key: "pair", where: "iphone", text: "解锁 iPhone，放在这台 Mac 旁边，会自己连上", mark: "todo" });
  else if (s !== undefined && !s.pairingSeconds) steps.push({ key: "pair", where: "iphone", text: pairText, mark: "todo", aside: "配对时间过了，点「重新连接」再开始" });
  else steps.push({ key: "pair", where: "iphone", text: pairText, mark: "todo", ...(mac?.bluetoothName ? { aside: `也可能显示成「${mac.bluetoothName}」` } : {}) });

  const seen = s?.pointerSeen ?? Boolean(s?.keyboard && s?.mirroring);
  steps.push({ key: "assistive", where: "iphone", text: "设置 → 辅助功能 → 触控 → 辅助触控 打开", mark: seen ? "done" : s?.keyboard ? "warn" : "todo", ...(seen ? {} : { aside: "并把「指针设备 → 始终显示菜单」关掉" }) });

  // 投屏接收端只在配对窗口开着的 3 分钟里放进第一台来投屏的 iPhone，之后只认它的地址（12-11 实测）。
  const why = s?.otherPicture
    ? "现在投过来的是另一部 iPhone"
    : s?.mirroringLost === "restart"
      ? "Qiao 重新打开过，要再选一次"
      : s?.mirroringLost === "stopped"
        ? "投屏断了，再选一次"
        : s !== undefined && !s.phoneIp && !s.pairingSeconds
          ? "第一次投屏要在 3 分钟内选，时间过了，点「重新连接」再选"
          : "iPhone 和这台 Mac 要连同一个 Wi-Fi";
  steps.push({ key: "mirroring", where: "iphone", text: `控制中心 → 屏幕镜像 → 选「${receiver}」`, mark: s?.mirroring ? "done" : "todo", ...(s?.mirroring ? {} : { aside: why }) });

  if (!steps.some((step) => step.mark === "now" || step.mark === "fail")) {
    const next = steps.find((step) => (step.key === "pair" || step.key === "mirroring") && step.mark === "todo");
    if (next) next.mark = "now";
  }
  return steps;
}

/** @returns 这部 iPhone 能不能用了：键鼠连着、在投屏、看得到指针。 */
export function phoneReady(s) {
  return Boolean(s?.keyboard && s?.mirroring && (s.pointerSeen ?? true));
}

export { turnedAway, forgotMac };

/** Apple 的型号代码 → 给人看的名字（只列常见的，没有就原样）。 */
const MODELS = {
  "iPhone10,1": "iPhone 8", "iPhone10,4": "iPhone 8", "iPhone10,2": "iPhone 8 Plus", "iPhone10,5": "iPhone 8 Plus", "iPhone10,3": "iPhone X", "iPhone10,6": "iPhone X",
  "iPhone11,2": "iPhone XS", "iPhone11,4": "iPhone XS Max", "iPhone11,6": "iPhone XS Max", "iPhone11,8": "iPhone XR",
  "iPhone12,1": "iPhone 11", "iPhone12,3": "iPhone 11 Pro", "iPhone12,5": "iPhone 11 Pro Max", "iPhone12,8": "iPhone SE",
  "iPhone13,1": "iPhone 12 mini", "iPhone13,2": "iPhone 12", "iPhone13,3": "iPhone 12 Pro", "iPhone13,4": "iPhone 12 Pro Max",
  "iPhone14,4": "iPhone 13 mini", "iPhone14,5": "iPhone 13", "iPhone14,2": "iPhone 13 Pro", "iPhone14,3": "iPhone 13 Pro Max", "iPhone14,6": "iPhone SE",
  "iPhone14,7": "iPhone 14", "iPhone14,8": "iPhone 14 Plus", "iPhone15,2": "iPhone 14 Pro", "iPhone15,3": "iPhone 14 Pro Max",
  "iPhone15,4": "iPhone 15", "iPhone15,5": "iPhone 15 Plus", "iPhone16,1": "iPhone 15 Pro", "iPhone16,2": "iPhone 15 Pro Max",
  "iPhone17,3": "iPhone 16", "iPhone17,4": "iPhone 16 Plus", "iPhone17,1": "iPhone 16 Pro", "iPhone17,2": "iPhone 16 Pro Max", "iPhone17,5": "iPhone 16e",
};

export function modelName(code) {
  return typeof code === "string" && code !== "" ? (MODELS[code] ?? code) : "";
}
