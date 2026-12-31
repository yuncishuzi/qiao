/**
 * dsh-qiao-extensions 的 node 半边：把外壳装好的组件状态交给网页的「扩展」页（client.js），并提供浏览器卡片的本机接口。
 *
 * Office 组件由外壳安装（prefetch.go / dshd.go → ensureOffice）：首次安装时 dsh 先不带它启动，装好后外壳在空闲时重启 dsh 启用。外置浏览器（bsk）
 * 默认关着，用户在卡片上打开后外壳才在后台下载（extbrowser.go），打开那次启动起设好路径。这些体现在这次启动的 env 上
 * （office.go 的 officeEnv、bsk.go 的 bskEnv），这里原样读出来，经 `webserver/index-inject` 作为全局
 * `__QIAO_EXTENSIONS__` 写进网页。开关和下载的现状由外壳写在 QIAO_EXTERNAL_BROWSER_FILE 里，GET browser 每次现读。
 *
 * 浏览器卡片的接口挂在 dsh web server 的 `/qiao-extensions/v1/*`，与 dsh-qiao-connectors 同一套防护：先过 dsh 的
 * Host/Origin 围栏与浏览器登录凭证（`connection.requestRejection`），写操作另要求自定义头 `x-qiao-extensions: 1`。
 *
 * GET  browser           开关的现状（externalBrowser）；这次启动有外置浏览器时再加上各浏览器装没装、有没有
 *                        BrowserSkill 扩展，几个扩展已连上（不启动、不打开任何东西）；bsk 还在下载时回 `downloading: true`
 * POST plugin-package?name=x.zip  网页里选的本地插件包（请求体是文件原样的字节）：存进 dsh 数据目录下的
 *                        qiao-plugin-packages/，回 `{ path }`。网页拿不到文件在本机的路径，dsh 的插件安装又只认绝对路径
 *                        （文件夹或 .tgz），所以先存一份：.tgz 原样存；.zip、.tar、.tar.xz、.7z 等用系统的 tar（Mac 与
 *                        Windows 自带的都是 bsdtar，能解这些格式，默认不解到目标目录外面）解开，回插件所在那层文件夹。
 *                        包装好后 dsh 的配置里记的就是这个路径（以后重装、更新都还要读它），不删。
 * POST plugin-folder?path=/abs  选中的文件夹里插件所在那层（同上 packageRoot：外面多套了一层也能找到），回 `{ path }`
 * POST browser/prepare   与 agent 开浏览器前同一步（browser-skill/qiao-browser.mjs 的 ensureBrowser）：有扩展就后台启动浏览器
 *                        等它连上，没有就在前台打开扩展商店页；返回之后的状态
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。qiao-browser.mjs 也只用标准库，按插件目录里的相对路径引入。
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { browserStatus, ensureBrowser } from "../browser-skill/qiao-browser.mjs";
import { requestRejection } from "../qiao-bot/src/dsh/connection.js";
import { dshResolve } from "../qiao-bot/src/dsh/load.js";

/** 有官方功能预览图的连接器（dsh 0.3.0 @deepseek-ai/dsh-client-ui-connectors 的 lib/assets/previews）。 */
export const PREVIEW_IDS = new Set(["feishu", "dingtalk", "wecom", "tencent-meeting", "tencent-docs", "notion", "linear"]);

/**
 * 一家的官方功能预览图（svg 原文），从 Qiao 启动的运行时里那个包读：中文有 `<id>.zh-<hash>.svg`，其余 `<id>-<hash>.svg`。
 * 包不在（别的 dsh 版本）或没有这一家时 null：卡片的详情里就不放图。
 */
export function connectorPreview(id, lang, { resolve = dshResolve } = {}) {
  if (!PREVIEW_IDS.has(id)) return null;
  let dir;
  try {
    dir = join(dirname(fileURLToPath(resolve("@deepseek-ai/dsh-client-ui-connectors"))), "assets", "previews");
  } catch {
    return null;
  }
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return null;
  }
  const pick = (prefix) => names.find((name) => name.startsWith(prefix) && name.endsWith(".svg"));
  const file = (lang === "zh" ? pick(`${id}.zh-`) : undefined) ?? pick(`${id}-`);
  if (file === undefined) return null;
  try {
    return readFileSync(join(dir, file), "utf8");
  } catch {
    return null;
  }
}

export const name = "qiao-extensions";

export const PREFIX = "/qiao-extensions/v1";

/**
 * 外壳上次装 Office 的结果（`<dshGoDir>/office-status.json`，由 office.go 的
 * recordOfficeAttempt 写）：`{ ready, error }`。文件没有或读不了时给空对象——
 * 这一行就只说「没准备好」，跟以前一样。
 */
export function officeStatus(file) {
  if (typeof file !== "string" || file === "") return {};
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
  return {
    installed: raw?.ready === true,
    // 还在装（dsh 启动后在后台装，或重试）：不是错误，页面显示进度、不点亮小黄点。
    installing: raw?.installing === true,
    error: typeof raw?.error === "string" ? raw.error : "",
    external: typeof raw?.external === "string" ? raw.external : "",
    // 装好了、用户点了「立即启用」，但有任务在跑：「busy」，任务结束后外壳再重启（office_enable.go）。
    waiting: typeof raw?.waiting === "string" ? raw.waiting : "",
    at: typeof raw?.at === "string" ? raw.at : "",
  };
}

/**
 * 外置浏览器开关的现状（extbrowser.go 写的 `{ on, fetching, installed, error }`）。文件没有或读不了时按这次启动的
 * env 猜：有 QIAO_BSK_PATH 就当开着。
 */
export function externalBrowser(env = process.env) {
  const active = Boolean(env.QIAO_BSK_PATH);
  let raw = null;
  try {
    raw = JSON.parse(readFileSync(env.QIAO_EXTERNAL_BROWSER_FILE ?? "", "utf8"));
  } catch {
    raw = null;
  }
  if (raw === null || typeof raw !== "object") return { on: active, fetching: false, installed: active, error: "", active };
  return {
    on: raw.on === true,
    fetching: raw.fetching === true,
    installed: raw.installed === true,
    error: typeof raw.error === "string" ? raw.error : "",
    active,
  };
}

/**
 * 这次启动时外壳装好的组件。
 * @returns `office.ready`：Office 技能可用；`office.render`：能渲染预览排版（运行时带 LibreOffice Kit）；
 *   `office.error`：没装好的原因（外壳最后一次尝试写的）；`office.installed`：组件现在在磁盘上齐了，
 *   这次的 dsh 没带上时外壳会在空闲时重启 dsh 启用它（office_enable.go）；`office.installing`：还在装；`browser.ready`：浏览器的行已启用；
 *   `browser.on`：外置浏览器的开关（启动时的）。
 */
export function componentStatus(env = process.env) {
  // 云电脑（scripts/cloud-host）没有外壳装的 Office 组件，镜像里预装了 Python 和那四个库（qiao.patch.yml 的 Office 一节）。
  const office = Boolean(env.DSH_BUNDLED_PRIMARY_RUNTIME) || env.QIAO_CLOUD_COMPUTER === "1";
  const last = officeStatus(env.QIAO_OFFICE_STATUS_FILE);
  return {
    office: {
      ready: office,
      render: office && env.DSH_BUNDLED_OFFICE_CLI !== "",
      error: office ? "" : last.error ?? "",
      installed: last.installed === true,
      installing: office ? false : last.installing === true,
      // 用的是外部的 dsh（DSH_EXE 或 PATH 上那份）：Office 组件是按设计关掉的，
      // 这一行要说清这件事、别让人以为是装失败。
      external: office ? "" : last.external ?? "",
      waiting: office ? "" : last.waiting ?? "",
      at: last.at ?? "",
    },
    browser: { ready: Boolean(env.QIAO_BSK_PATH), on: externalBrowser(env).on },
  };
}

/** 网页传上来的插件包最大多大：dsh 的插件一般几 MB，这里放宽到 200 MB。 */
export const PACKAGE_MAX_BYTES = 200 * 1024 * 1024;
/** pnpm 直接认的压缩包：原样存。 */
const TARBALL_NAME = /\.(?:tgz|tar\.gz)$/i;
/** 要先解开的压缩包。 */
const ARCHIVE_NAME = /\.(?:zip|tar|tar\.bz2|tbz2?|tar\.xz|txz|tar\.zst|7z|rar)$/i;
/** 找插件那层时跳过的：macOS 打包带的、隐藏的。 */
const IGNORED_ENTRY = /^(?:__MACOSX|\..*)$/;

/** 存插件包的目录：dsh 数据目录（DSH_HOME，没有时 ~/.dsh）下的 qiao-plugin-packages。 */
export function packageDir(env = process.env) {
  return join(env.DSH_HOME || join(homedir(), ".dsh"), "qiao-plugin-packages");
}

class PackageError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** 读完请求体（超过 max 就停下并报 413）。 */
async function readBody(req, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new PackageError(413, "too_large", "The package is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** 用系统的 tar 解开 file 到 dest（解不开时抛 PackageError）。 */
function extract(file, dest, tar = "tar") {
  return new Promise((resolve, reject) => {
    execFile(tar, ["-xf", file, "-C", dest], { timeout: 120_000, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, _stdout, stderr) => {
      if (error) reject(new PackageError(400, "bad_archive", `Could not unpack the package: ${String(stderr || error.message).trim().split("\n").slice(-3).join(" ")}`));
      else resolve();
    });
  });
}

/**
 * 解开的目录里插件所在那层：有 package.json 的那层；没有时、且（跳过 __MACOSX 和隐藏项）只有一个子文件夹，就往里走。
 * @returns 那层的路径，找不到回 null。
 */
export async function packageRoot(dir, depth = 4) {
  const entries = await readdir(dir, { withFileTypes: true });
  if (entries.some((entry) => entry.isFile() && entry.name === "package.json")) return dir;
  const shown = entries.filter((entry) => !IGNORED_ENTRY.test(entry.name));
  if (depth > 0 && shown.length === 1 && shown[0].isDirectory()) return packageRoot(join(dir, shown[0].name), depth - 1);
  return null;
}

async function exists(path) {
  return stat(path).then(() => true, () => false);
}

/**
 * 把网页传上来的插件包存好，回能交给 dsh 安装的绝对路径。名字 = 内容的 sha256 前 12 位 + 原名（只留字母数字和 ._-），
 * 同一个包再传一次落在同一处。.tgz / .tar.gz 原样存成文件；其他压缩包解开成文件夹，回插件那层。
 * @param dir - 存放目录。
 * @param name - 网页里选中的文件名，按扩展名认格式。
 * @param bytes - 文件内容。
 * @param tar - 解压用的 tar 程序（测试用）。
 */
export async function savePackage(dir, name, bytes, tar = "tar") {
  const raw = basename(String(name ?? ""));
  const ext = TARBALL_NAME.exec(raw)?.[0] ?? ARCHIVE_NAME.exec(raw)?.[0];
  if (ext === undefined) throw new PackageError(400, "bad_name", "Pick a plugin package (.tgz, .zip, .tar, .7z …) or a folder.");
  // 中文等文件名的主干只剩横线时用 package。
  const stem = raw.slice(0, -ext.length).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "") || "package";
  const digest = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  await mkdir(dir, { recursive: true });
  if (!TARBALL_NAME.test(raw)) return saveArchive(dir, `${digest}-${stem}`, ext.toLowerCase(), bytes, tar);
  const base = `${stem}${ext.toLowerCase()}`;
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) throw new PackageError(400, "not_gzip", "The file is not a .tgz package.");
  const path = join(dir, `${digest}-${base}`);
  const temp = `${path}.${process.pid}.${Date.now()}.part`;
  try {
    await writeFile(temp, bytes);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return path;
}

/** 解开一个压缩包到 dir/<id>/，回插件那层。已经解过（同内容）就直接用。 */
async function saveArchive(dir, id, ext, bytes, tar) {
  const final = join(dir, id);
  if (await exists(final)) {
    const root = await packageRoot(final);
    if (root !== null) return root;
    await rm(final, { recursive: true, force: true });
  }
  const work = join(dir, `${id}.${process.pid}.${Date.now()}.part`);
  const archive = `${work}${ext}`;
  const unpacked = join(work, "files");
  try {
    await mkdir(unpacked, { recursive: true });
    await writeFile(archive, bytes);
    await extract(archive, unpacked, tar);
    const root = await packageRoot(unpacked);
    if (root === null) throw new PackageError(400, "not_plugin", "No package.json in the package: it is not a plugin.");
    await rename(unpacked, final);
    return join(final, root.slice(unpacked.length));
  } finally {
    await rm(archive, { force: true });
    await rm(work, { recursive: true, force: true });
  }
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/**
 * @param deps.reject - (req) => 拒绝用的状态码或 undefined。
 * @param deps.status - () => Promise<浏览器状态>。
 * @param deps.prepare - () => Promise<void>，ensureBrowser；它抛出的是给 agent 转告的话，这里只当作「还没好」。
 * @param deps.packages - 存插件包的目录，默认 packageDir()。
 */
export function createRoutes(deps) {
  return async (req, res) => {
    const rejection = deps.reject(req);
    if (rejection !== undefined) {
      res.statusCode = rejection;
      res.end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const rest = url.pathname.slice(PREFIX.length + 1);
    const method = req.method ?? "GET";
    if (method !== "GET" && req.headers["x-qiao-extensions"] !== "1") {
      send(res, 403, { error: { code: "forbidden", message: "Missing x-qiao-extensions header." } });
      return;
    }
    try {
      if (method === "GET" && rest === "browser") {
        send(res, 200, await deps.status());
        return;
      }
      if (method === "POST" && rest === "browser/prepare") {
        await deps.prepare().catch(() => {});
        send(res, 200, await deps.status());
        return;
      }
      if (method === "POST" && rest === "plugin-package") {
        try {
          const bytes = await readBody(req, PACKAGE_MAX_BYTES);
          send(res, 200, { path: await savePackage(deps.packages ?? packageDir(), url.searchParams.get("name"), bytes) });
        } catch (error) {
          if (!(error instanceof PackageError)) throw error;
          send(res, error.status, { error: { code: error.code, message: error.message } });
        }
        return;
      }
      if (method === "POST" && rest === "plugin-folder") {
        const folder = url.searchParams.get("path") ?? "";
        const root = isAbsolute(folder) ? await packageRoot(folder).catch(() => null) : null;
        if (root === null) send(res, 400, { error: { code: "not_plugin", message: "No package.json in the folder: it is not a plugin." } });
        else send(res, 200, { path: root });
        return;
      }
      // 连接器的官方功能预览图（未连接时点开卡片看）：只读，svg 原样给，脚本不让跑。
      const preview = /^connector-preview\/([a-z-]+)$/.exec(rest);
      if (method === "GET" && preview !== null) {
        const svg = (deps.preview ?? connectorPreview)(preview[1], url.searchParams.get("lang") === "zh" ? "zh" : "en");
        if (svg === null) {
          send(res, 404, { error: { code: "not_found", message: "No preview." } });
          return;
        }
        res.writeHead(200, { "content-type": "image/svg+xml; charset=utf-8", "cache-control": "max-age=3600", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'", "x-content-type-options": "nosniff" });
        res.end(svg);
        return;
      }
      // Office 那张卡片的重试：外壳装完写状态文件，这里每次现读（这次启动的 env 是旧的）。
      if (method === "GET" && rest === "office/status") {
        send(res, 200, deps.office());
        return;
      }
      send(res, 404, { error: { code: "not_found", message: "Not found." } });
    } catch (error) {
      send(res, 502, { error: { code: "upstream", message: error instanceof Error ? error.message : String(error) } });
    }
  };
}

export function apply(ctx) {
  const status = componentStatus();
  ctx.on("webserver/index-inject", (table) => {
    table.push({ kind: "global", name: "__QIAO_EXTENSIONS__", value: status });
  });

  const bskPath = process.env.QIAO_BSK_PATH;
  ctx.inject(["webServer", "connection"], (scope) => {
    const handler = createRoutes({
      reject: (req) => requestRejection(scope.connection, req),
      status: async () => {
        const ext = externalBrowser();
        // 关着、或这次启动没有这一行（刚打开、要重启才生效）：不碰 bsk。
        if (!bskPath || !ext.on) return { externalBrowser: ext };
        return { ...(await browserStatus(bskPath)), externalBrowser: ext };
      },
      prepare: () => (bskPath && externalBrowser().on ? ensureBrowser(bskPath, undefined, { force: true }) : Promise.resolve()),
      office: () => componentStatus().office,
    });
    scope.effect(() => scope.webServer.register({ kind: "prefix", path: PREFIX, handler }), `qiao-extensions: ${PREFIX}`);
  });
}
