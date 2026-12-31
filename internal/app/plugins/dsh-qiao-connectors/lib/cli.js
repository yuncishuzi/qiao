/**
 * 四个官方 CLI（钉钉 `dws`、飞书 `lark-cli`、企业微信 `wecom-cli`、腾讯会议 `tmeet`）的安装与调用。
 *
 * 安装：Qiao 外壳经 env `QIAO_OA_CLI` 给出版本与下载目录（internal/app/oacli.go）；用户第一次连接某一家时，
 * 从 qiao-runtime 的 release 下载 `<name>-<os>-<arch>.gz`（一个 gzip 过的二进制，scripts/publish-oa-cli.sh 转存），
 * 按同目录的 SHA256SUMS 校验后解压到 `<dir>/<name>/<version>/`。不走 npm、不跑上游安装器与自更新：它们会写全局 agent skill。
 *
 * 调用：一律 `execFile` 绝对路径，不经 shell；环境变量按 CLI 隔离配置（钉钉 `DWS_CONFIG_DIR`，飞书独立 `HOME`），
 * 不碰用户自己装的那份。
 *
 * 只用 Node 标准库。
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";

export const PROVIDERS = /** @type {const} */ (["dingtalk", "feishu", "wecom", "tmeet"]);

/** provider → CLI 的文件名与 `QIAO_OA_CLI` 里的键。 */
const CLI = {
  dingtalk: { name: "dws", key: "dws" },
  feishu: { name: "lark-cli", key: "lark" },
  wecom: { name: "wecom-cli", key: "wecom" },
  tmeet: { name: "tmeet", key: "tmeet" },
};

/** 单次调用的超时；登录流程另给（见 auth.js）。 */
export const CALL_TIMEOUT_MS = 30_000;
/** 返回体上限：表格一页 100 行、考勤一个月，远小于这个量。 */
const MAX_BUFFER = 16 * 1024 * 1024;

/**
 * @param raw - `QIAO_OA_CLI` 原文（JSON）。
 * @returns 解析后的配置；缺失或格式不对时为 null（连接器整体不可用）。
 */
export function parseCliConfig(raw) {
  if (typeof raw !== "string" || raw === "") return null;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object" || typeof value.dir !== "string" || value.dir === "") return null;
  const source = (s) => ({
    version: typeof s?.version === "string" ? s.version : "",
    baseUrl: typeof s?.baseUrl === "string" ? s.baseUrl.replace(/\/+$/, "") : "",
    path: typeof s?.path === "string" ? s.path : "",
    guides: typeof s?.guides === "string" ? s.guides.replace(/\/+$/, "") : "",
  });
  return {
    dir: value.dir,
    os: typeof value.os === "string" ? value.os : process.platform === "win32" ? "windows" : process.platform,
    arch: typeof value.arch === "string" ? value.arch : process.arch === "x64" ? "amd64" : process.arch,
    dws: source(value.dws),
    lark: source(value.lark),
    wecom: source(value.wecom),
    tmeet: source(value.tmeet),
  };
}

/** 一家 CLI 在本机的落点：下载目录、二进制路径、release 里的文件名。 */
export function cliLayout(config, provider) {
  const { name, key } = CLI[provider];
  const source = config[key];
  const exe = config.os === "windows" ? `${name}.exe` : name;
  const root = join(config.dir, name, source.version);
  return {
    name,
    version: source.version,
    baseUrl: source.baseUrl,
    override: source.path,
    root,
    binary: source.path !== "" ? source.path : join(root, exe),
    asset: `${name}-${config.os}-${config.arch}.gz`,
  };
}

/** @returns 这一家的 CLI 是否已经可用（开发时直接给的路径，或下载并写了 VERSION 的目录）。 */
export function isInstalled(config, provider) {
  const layout = cliLayout(config, provider);
  if (layout.override !== "") return existsSync(layout.override);
  try {
    return readFileSync(join(layout.root, "VERSION"), "utf8").trim() === layout.version && existsSync(layout.binary);
  } catch {
    return false;
  }
}

export class CliError extends Error {
  /**
   * @param code - 归一后的错误类别（见 classify）。
   * @param message - 给人看的说明（CLI 原文或我们的解释）。
   * @param details - 额外字段，如钉钉管理员名单。
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.details = details;
  }
}

/** 同一家同时只装一次：面板连点、两个会话同时触发都复用同一个 promise。 */
const installing = new Map();
/** provider → 上次装新版失败的时间（毫秒）：冷却期内不再重下，直接用还在的旧版。 */
const failedAt = new Map();
/** 装新版失败后多久再试（规则包设计 §20.3 H5）。 */
export const RETRY_INSTALL_MS = 10 * 60_000;

/**
 * 下载并校验一家的 CLI。已装好时直接返回。
 *
 * 装新版失败（12-xx 远山：客户端升级换了钉住的 dws 版本，Windows 上把临时目录换成正式目录时 EPERM，
 * 之后所有钉钉命令都报这个错，定时审批悄悄没做）时，本机还有能用的旧版就先用旧版，过 RETRY_INSTALL_MS 再试装新版；
 * 没有旧版才把错误交出去。
 * @param config - parseCliConfig 的结果。
 * @param provider - dingtalk | feishu。
 * @param fetchImpl - 测试替身。
 * @param options.renameImpl / sleep / now / warn - 测试替身与日志。
 */
export function ensureInstalled(config, provider, fetchImpl = globalThis.fetch, { renameImpl = renameSync, sleep = delay, now = Date.now, warn = () => {} } = {}) {
  if (isInstalled(config, provider)) return Promise.resolve(cliLayout(config, provider));
  const fallback = installedFallback(config, provider);
  const failed = failedAt.get(provider);
  if (fallback !== null && failed !== undefined && now() - failed < RETRY_INSTALL_MS) return Promise.resolve(fallback);
  let pending = installing.get(provider);
  if (pending === undefined) {
    pending = install(config, provider, fetchImpl, { renameImpl, sleep })
      .then((layout) => {
        failedAt.delete(provider);
        return layout;
      }, (error) => {
        failedAt.set(provider, now());
        const usable = installedFallback(config, provider);
        if (usable === null) throw error;
        warn(`${provider}: installing ${cliLayout(config, provider).version} failed (${error instanceof Error ? error.message : String(error)}); using ${usable.version}`);
        return usable;
      })
      .finally(() => installing.delete(provider));
    installing.set(provider, pending);
  }
  return pending;
}

/** 测试用：清掉失败记录。 */
export function resetInstallFailures() {
  failedAt.clear();
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `1.0.69` 这样的版本号逐段比较。 */
function compareVersions(a, b) {
  const pa = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * 本机还装着的另一版（目录名就是版本、VERSION 对得上、二进制在），取最新的一份；没有时 null。
 * 开发时直接给了路径的不找。
 */
export function installedFallback(config, provider) {
  const layout = cliLayout(config, provider);
  if (layout.override !== "") return null;
  const parent = dirname(layout.root);
  let names = [];
  try {
    names = readdirSync(parent);
  } catch {
    return null;
  }
  const exe = layout.binary.slice(layout.root.length + 1);
  const usable = names.filter((name) => {
    if (name === layout.version || !/^\d+(\.\d+)*$/.test(name)) return false;
    try {
      return readFileSync(join(parent, name, "VERSION"), "utf8").trim() === name && existsSync(join(parent, name, exe));
    } catch {
      return false;
    }
  });
  if (usable.length === 0) return null;
  const version = usable.sort(compareVersions).at(-1);
  const root = join(parent, version);
  return { ...layout, version, root, binary: join(root, exe) };
}

/**
 * Windows 上刚写出的 exe 常被杀毒软件、索引服务开着一会儿，这时整目录改名报 EPERM / EACCES / EBUSY：等一等重试。
 * 别的错误、重试用完照旧抛出。
 */
export async function renameWithRetry(from, to, { renameImpl = renameSync, sleep = delay, attempts = 8, waitMs = 250 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      renameImpl(from, to);
      return;
    } catch (error) {
      const code = error?.code;
      if (attempt >= attempts || (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) throw error;
      await sleep(waitMs * attempt);
    }
  }
}

export async function fetchBytes(fetchImpl, url) {
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(10 * 60_000) });
  } catch (error) {
    throw new CliError("download_failed", `下载失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status === 404) throw new CliError("download_failed", `组件还没有发布到下载地址（${url}）`);
  if (!response.ok) throw new CliError("download_failed", `下载失败：HTTP ${response.status}（${url}）`);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * @param sums - SHA256SUMS 原文，`<hex>  <文件名>` 每行一条。
 * @param file - 要找的文件名。
 * @returns 小写十六进制摘要，没有这一行时 undefined。
 */
export function checksumFor(sums, file) {
  for (const line of sums.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim());
    if (match !== null && match[2] === file) return match[1].toLowerCase();
  }
  return undefined;
}

async function install(config, provider, fetchImpl, { renameImpl = renameSync, sleep = delay } = {}) {
  const layout = cliLayout(config, provider);
  if (layout.override !== "") throw new CliError("not_installed", `找不到 ${layout.override}`);
  if (layout.baseUrl === "") {
    // 只有开发构建会走到这里：正式包的下载地址由 release.sh 写进 RuntimeBaseURL。
    throw new CliError(
      "not_installed",
      `开发版没有组件下载地址：启动 Qiao 时设置 ${layout.name === "dws" ? "QIAO_DWS_PATH" : "QIAO_LARK_CLI_PATH"}（现成的 ${layout.name} 路径），或 QIAO_OA_CLI_BASE_URL（放 release 文件的地址）`,
    );
  }
  const sums = (await fetchBytes(fetchImpl, `${layout.baseUrl}/SHA256SUMS`)).toString("utf8");
  const expected = checksumFor(sums, layout.asset);
  if (expected === undefined) throw new CliError("download_failed", `SHA256SUMS 里没有 ${layout.asset}`);
  const packed = await fetchBytes(fetchImpl, `${layout.baseUrl}/${layout.asset}`);
  const actual = createHash("sha256").update(packed).digest("hex");
  if (actual !== expected) throw new CliError("download_failed", `${layout.asset} 校验失败`);

  // 先解到临时目录再整体换上，半截的下载不会被当成装好了。
  const tmp = `${layout.root}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const exe = join(tmp, layout.binary.slice(layout.root.length + 1));
  writeFileSync(exe, gunzipSync(packed));
  chmodSync(exe, 0o755);
  writeFileSync(join(tmp, "VERSION"), `${layout.version}\n`);
  rmSync(layout.root, { recursive: true, force: true });
  mkdirSync(dirname(layout.root), { recursive: true });
  try {
    await renameWithRetry(tmp, layout.root, { renameImpl, sleep });
  } catch (error) {
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      // 删不掉就留着，下次装之前会再删。
    }
    throw error;
  }
  pruneOldVersions(layout);
  return layout;
}

/**
 * 装好新版后删掉同一家的旧版本目录（升级后旧的一份几十 MB 留着没用）；别的进程正在解的临时目录（.tmp-）不动。
 * 删不掉不要紧。
 */
export function pruneOldVersions(layout) {
  const parent = dirname(layout.root);
  const keep = layout.root.slice(parent.length + 1);
  let names = [];
  try {
    names = readdirSync(parent);
  } catch {
    return;
  }
  for (const name of names) {
    if (name === keep || name.includes(".tmp-")) continue;
    try {
      rmSync(join(parent, name), { recursive: true, force: true });
    } catch {
      // 删不掉就留着。
    }
  }
}

/**
 * 从 CLI 输出里取 JSON：整段是 JSON 时直接用；前面混着进度文字时取第一个 `{` 到最后一个 `}`。
 * @returns 解析出的对象，取不到时 undefined。
 */
export function parseJsonOutput(text) {
  if (typeof text !== "string") return undefined;
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    // 落到下面
  }
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** 错误体里给人看的那句话。 */
function messageOf(json, stderr, stdout) {
  const error = json?.error;
  if (typeof error === "string" && error !== "") return error;
  if (typeof error?.message === "string" && error.message !== "") return error.message;
  if (typeof json?.message === "string" && json.message !== "") return json.message;
  const text = `${stderr}\n${stdout}`.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== "" && !line.startsWith("{"));
  return text ?? "命令执行失败";
}

/**
 * 把一次失败归到几类，面板与工具按类别给下一步提示。
 * @returns { code, message }，code 取 admin_required | not_connected | missing_scope | not_found | invalid_param | rate_limited | network | upstream。
 */
export function classify(text, json) {
  const all = `${text}\n${JSON.stringify(json ?? {})}`;
  if (/CLI data access permission/i.test(all)) return "admin_required";
  if (/not_configured|not configured|未登录|authenticated"\s*:\s*false|load access token|token.*(expired|invalid)|need.*login|re-?login/i.test(all)) return "not_connected";
  if (/does not cover the required scope|missing.*scope|insufficient.*scope/i.test(all)) return "missing_scope";
  if (/FIELD_NOT_FOUND|not.?found|不存在/i.test(all)) return "not_found";
  if (/INVALID_PARAM|invalid param|is invalid|C0001|business error/i.test(all)) return "invalid_param";
  if (/rate.?limit|too many requests|频率/i.test(all)) return "rate_limited";
  if (/ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network|dial tcp|timeout/i.test(all)) return "network";
  return "upstream";
}

/**
 * 跑一次 CLI，返回解析后的 JSON。
 *
 * 成功的判定按两家的约定：飞书要退出码 0 且 `ok !== false`；钉钉要退出码 0 且不是 `{ok:false}` / `{success:false}`。
 * 失败时抛 CliError，带归一后的类别。
 *
 * @param bin - CLI 绝对路径。
 * @param args - 参数（调用方已校验，不经 shell）。
 * @param options.env - 额外环境变量（隔离配置）。
 * @param options.signal - 工具调用的取消信号。
 * @param options.timeoutMs - 超时。
 * @param options.execFileImpl - 测试替身。
 */
export function runCli(bin, args, { env = {}, signal, timeoutMs = CALL_TIMEOUT_MS, execFileImpl = execFile } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFileImpl(
      bin,
      args,
      { env: { ...process.env, ...env }, timeout: timeoutMs, maxBuffer: MAX_BUFFER, signal, windowsHide: true, encoding: "utf8" },
      (error, stdout = "", stderr = "") => {
        if (signal?.aborted) {
          reject(new CliError("aborted", "已取消"));
          return;
        }
        const json = parseJsonOutput(stdout) ?? parseJsonOutput(stderr);
        const failed =
          error != null ||
          json === undefined ||
          json?.ok === false ||
          json?.success === false ||
          (json?.error !== undefined && json?.ok !== true && json?.success !== true && json?.data === undefined && json?.value === undefined);
        if (!failed) {
          resolve(json);
          return;
        }
        if (error?.code === "ENOENT") {
          reject(new CliError("not_installed", `找不到 ${bin}`));
          return;
        }
        if (error?.killed === true || error?.signal === "SIGTERM") {
          reject(new CliError("network", "调用超时"));
          return;
        }
        const message = messageOf(json, stderr, stdout);
        reject(new CliError(classify(`${stderr}\n${stdout}`, json), message));
      },
    );
    child?.stdin?.end();
  });
}

/**
 * 原样跑一次 CLI，不解析、不判定成败：退出码、stdout、stderr 一并交回（模型用的透传工具）。
 * 只有起不来（找不到二进制）和被取消才抛错；超时作为结果返回，带 `timedOut`。
 *
 * @param bin - CLI 绝对路径。
 * @param args - 参数，不经 shell。
 * @param options.env / signal / timeoutMs / execFileImpl - 同 runCli；options.stdin 是写给进程的输入。
 * @returns { exitCode, stdout, stderr, timedOut }
 */
export function runRaw(bin, args, { env = {}, signal, timeoutMs = CALL_TIMEOUT_MS, stdin, execFileImpl = execFile } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFileImpl(
      bin,
      args,
      { env: { ...process.env, ...env }, timeout: timeoutMs, maxBuffer: MAX_BUFFER, signal, windowsHide: true, encoding: "utf8" },
      (error, stdout = "", stderr = "") => {
        if (signal?.aborted) {
          reject(new CliError("aborted", "已取消"));
          return;
        }
        if (error?.code === "ENOENT") {
          reject(new CliError("not_installed", `找不到 ${bin}`));
          return;
        }
        const timedOut = error?.killed === true;
        const exitCode = error == null ? 0 : typeof error.code === "number" ? error.code : timedOut ? null : 1;
        resolve({ exitCode, stdout, stderr, timedOut });
      },
    );
    // 不给输入时立即关掉 stdin：CLI 的确认提示读到 EOF 会放弃，而不是一直等到超时。
    child?.stdin?.end(stdin);
  });
}

/**
 * 每家 CLI 调用时固定带的环境变量（设计稿 §3「运行环境」）。
 * @param provider - dingtalk | feishu | wecom | tmeet。
 * @param dataDir - 本工作区的插件数据目录（`$DSH_HOME/qiao-connectors`）。
 * @param cacheDir - 客户端目录下的 CLI 目录（下载落点），钉钉的 schema 缓存放这里。
 */
export function cliEnv(provider, dataDir, cacheDir) {
  if (provider === "dingtalk") {
    return {
      DWS_CONFIG_DIR: join(dataDir, "dws"),
      DWS_SCHEMA_CACHE_SHARED_DIR: join(cacheDir, "dws-cache"),
      DWS_NO_UPDATE_CHECK: "1",
      DWS_LANG: "zh",
    };
  }
  // 企业微信：配置（加密的机器人凭据）放 WECOM_CLI_CONFIG_DIR，日志放 WECOM_CLI_LOG_DIR（wecom-cli 1.3.5 的二进制里读这两个）。
  if (provider === "wecom") return { WECOM_CLI_CONFIG_DIR: join(dataDir, "wecom"), WECOM_CLI_LOG_DIR: join(cacheDir, "wecom-log") };
  // 腾讯会议：配置与数据各一个目录（tmeet 1.1.4 读 TMEET_CLI_CONFIG_DIR、TMEET_CLI_DATA_DIR），都按工作区放。
  if (provider === "tmeet") return { TMEET_CLI_CONFIG_DIR: join(dataDir, "tmeet"), TMEET_CLI_DATA_DIR: join(dataDir, "tmeet-data") };
  // lark-cli 的配置固定在 ~/.lark-cli（XDG_CONFIG_HOME 无效），一个 App ID 又只能属于一个 profile，
  // 所以给它一个独立的 HOME，不与用户自己装的那份相互影响。
  const home = join(dataDir, "lark-home");
  return { HOME: home, USERPROFILE: home };
}
