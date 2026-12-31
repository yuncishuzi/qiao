/**
 * 剪辑工作台：OpenFilm Studio（github.com/openfilm/openfilm，MIT）。设计稿 §4。
 *
 * - 找 OpenFilm：QIAO_OPENFILM_DIR → 下载到 `<home>/pkg` 的（发布版，P1 还没接下载）→ npx 缓存里钉住的版本（开发版）。
 * - 一个 Qiao 一个 Studio：自己的 OPENFILM_HOME、自己的端口，关掉统计和自动更新；第一次打开时拉起，20 分钟没人用就停。
 * - 项目用 `POST /api/projects` 登记，不用 `/api/open`：后者会让所有开着的编辑器页面都切到这个项目，
 *   两个会话各开一个剪辑工作台时会互相切走（P0 发现）。地址自己拼：`/open?key=…&to=/projects/<id>`。
 * - Bot 的 shell 里有 `openfilm` 命令（包装脚本，用 dsh 自带的 node 跑钉住的版本）；`openfilm open` 和 `update` 被拦下，
 *   打开工作台用 workbench_open，版本由 Qiao 管。
 * - OpenFilm 自带的技能改写后注册成 openfilm-film 等：命令换成 `openfilm`，技能名里的 / 换成 -。
 *
 * 只用 Node 标准库。
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createQiaoBridge } from "./qiao-bridge.mjs";

/**
 * 复制项目时不拷的（照 OpenFilm 自己复制时的规则，projects.mjs DUPLICATE_SKIP）：git、项目 id（不然两个文件夹是同一个项目）、
 * 版本历史、对话、日志、缓存。封面（.openfilm/cover.*）跟着走。
 */
const DUPLICATE_SKIP = new Set(["id", ".gitignore", "cache", "history", "chat", "logs", "opened"]);
export function duplicateSkip(rel) {
  const parts = rel.split("/");
  return parts.includes(".git") || parts.some((part, i) => part === ".openfilm" && DUPLICATE_SKIP.has(parts[i + 1]));
}

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/** 钉住的 OpenFilm 版本：换版本要发新客户端（格式还是 0.x 草案，不跟着上游自动升级）。 */
export const OPENFILM_VERSION = "0.5.5";
/** 只注册这几份技能：blender、davinci-resolve、browser 用不到。 */
// canvas（画布：AI 生成画面、视频、配音的分镜板）先不给（用户 12-10）：生成要在 OpenFilm 里另配各家模型的 Key，
// 不走 Qiao 的模型和计费。Studio 里也关掉它（HIDDEN_PLUGINS）。以后接上 Qiao 的模型再放回来。
export const SKILLS = ["film", "cut", "media"];
/** Studio 里关掉的 OpenFilm 插件（在本工作台自己的 OPENFILM_HOME 里，不影响用户自己装的 OpenFilm）。 */
export const HIDDEN_PLUGINS = ["canvas"];
/** Bot 跑 openfilm 时报给 Studio 的智能体名（OPENFILM_AGENT）。 */
export const AGENT_NAME = "qiao";
/** 标签开着时 Studio 连着拉不起来几次就不再自动拉。 */
export const MAX_RESTARTS = 3;
/** 不给 Studio 的环境变量：Qiao 给 dsh 的平台凭据等（Studio 会跑插件代码，用不着这些）。 */
const SECRET_ENV = /(SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|APIKEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL|COOKIE)/i;
/** Studio 进程的环境：去掉凭据类变量和只给 Bot 的 OPENFILM_AGENT。 */
export function studioEnvOf(env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!SECRET_ENV.test(k) && k !== "OPENFILM_AGENT" && v !== undefined) out[k] = v;
  return out;
}
/** 多久没人用就停掉 Studio。 */
export const IDLE_MS = 20 * 60 * 1000;
const START_WAIT_MS = 20_000;

/**
 * 找 OpenFilm 的包目录。
 * @returns `{ dir, version, source }`，找不到回 null。
 */
export function locateOpenfilm({ env = process.env, home, version = OPENFILM_VERSION } = {}) {
  const versionOf = (dir) => {
    try {
      return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
    } catch {
      return null;
    }
  };
  if (env.QIAO_OPENFILM_DIR) {
    const v = versionOf(env.QIAO_OPENFILM_DIR);
    if (v) return { dir: env.QIAO_OPENFILM_DIR, version: v, source: "env" };
  }
  if (home) {
    const dir = join(home, "pkg", "node_modules", "openfilm");
    const v = versionOf(dir);
    if (v) return { dir, version: v, source: "download" };
  }
  // 开发版：npx 的缓存（`npx -y openfilm@<版本>` 跑过一次就有）。只认钉住的版本。
  const caches = [env.npm_config_cache && join(env.npm_config_cache, "_npx"), join(env.HOME || homedir(), ".npm", "_npx"), env.LOCALAPPDATA && join(env.LOCALAPPDATA, "npm-cache", "_npx")].filter(Boolean);
  for (const cache of caches) {
    let names = [];
    try {
      names = readdirSync(cache);
    } catch {
      continue;
    }
    for (const name of names) {
      const dir = join(cache, name, "node_modules", "openfilm");
      if (versionOf(dir) === version) return { dir, version, source: "npx" };
    }
  }
  return null;
}

/**
 * Bot 的 shell 里的 `openfilm`：都交给 openfilm-run.mjs（拦 open / update、截帧和导出前等渲染组件、再交给 OpenFilm）。
 * 路径都从环境变量取（applyEnv 设）：cmd.exe 按系统代码页读 .cmd，中文用户名的路径写进文件会乱、% 会被展开。
 */
export function wrapperScripts() {
  const sh = `#!/bin/sh
# Qiao 剪辑工作台生成的，别改：每次启动都会重写。
exec "$QIAO_OPENFILM_NODE" "$QIAO_OPENFILM_RUN" "$@"
`;
  const cmd = `@echo off\r
rem Written by Qiao's video workbench on every start.\r
"%QIAO_OPENFILM_NODE%" "%QIAO_OPENFILM_RUN%" %*\r
exit /b %errorlevel%\r
`;
  return { sh, cmd };
}

/**
 * OpenFilm 的技能改写给 Qiao 用：`npx -y openfilm@latest` → `openfilm`，技能名 `openfilm/film` → `openfilm-film`。
 * 网址里的 openfilm/openfilm（前面是 / 或 .）不动。
 */
export function rewriteSkill(text) {
  return text
    .replace(/npx -y openfilm@latest/g, "openfilm")
    .replace(/(?<![\w/.-])openfilm\/([a-z][a-z-]*)(?![\w/.-])/g, "openfilm-$1");
}

/** 解析 SKILL.md 的 frontmatter（和 dsh-qiao-browser 同一写法）。 */
export function parseFrontmatter(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (match === null) return null;
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (pair !== null) meta[pair[1]] = pair[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return { meta, body: raw.slice(match[0].length).replace(/^\s+/, "") };
}

/** 每份手册什么时候读（写进 workbench-video 技能的「OpenFilm 手册」一节）。 */
export const MANUAL_WHEN = {
  film: "做片子、改 film.html 或镜头页面、看效果之前，读完整",
  cut: "往片子里放项目里的文件（视频、图片、声音）之前",
  media: "要配乐、音效、配音、图片、视频片段、字幕之前",
};

/**
 * OpenFilm 的技能不单独注册成技能（技能列表里每份都占一行，每个会话都带着）：改写好写成手册文件，
 * 由 workbench-video 技能列出路径，用到时再读。改写同 rewriteSkill，手册之间互相提到的 `openfilm-x` 换成手册文件的路径。
 * @returns `[{ name, file, folder }]`：手册文件、OpenFilm 原来那份技能的文件夹（里面的资料只读，要用就拷进项目）。
 */
export function writeManuals(pkgDir, outDir) {
  mkdirSync(outDir, { recursive: true });
  const out = [];
  const fileOf = (name) => join(outDir, `${name}.md`);
  for (const name of SKILLS) {
    const folder = join(pkgDir, "plugins", name, "skills", name);
    let raw;
    try {
      raw = readFileSync(join(folder, "SKILL.md"), "utf8");
    } catch {
      continue;
    }
    const parsed = parseFrontmatter(raw);
    if (parsed === null) continue;
    const body = rewriteSkill(parsed.body).replace(/`openfilm-([a-z][a-z-]*)`/g, (whole, other) => (SKILLS.includes(other) ? `\`${fileOf(other)}\`` : whole))
      .replace(/(?<![\w`/.-])openfilm-([a-z][a-z-]*)(?![\w-])/g, (whole, other) => (SKILLS.includes(other) ? fileOf(other) : whole));
    writeFileSync(fileOf(name), `<!-- Qiao 剪辑工作台从 OpenFilm ${name} 技能改写，每次启动重写 -->\n\n${body}`);
    out.push({ name, file: fileOf(name), folder });
  }
  return out;
}

/** workbench-video 技能末尾的「OpenFilm 手册」一节。 */
export function manualSection(manuals) {
  if (manuals.length === 0) return "\n\n## OpenFilm 手册\n\n手册这次没准备好：用 `openfilm skill openfilm/film`（cut、media 同理）在终端里读。\n";
  // 一份一行：手册文件、什么时候读、它说的资料（相对路径）在哪个文件夹。
  const lines = manuals.map((m) => `- ${m.name}：\`${m.file}\`（${MANUAL_WHEN[m.name] ?? "用到时"}）。资料在 \`${m.folder}\`（只读，要用就拷进项目）`);
  return `\n\n## OpenFilm 手册\n\n用 read 工具读，读完整。\n\n${lines.join("\n")}\n`;
}

const HERE = dirname(fileURLToPath(import.meta.url));
/** 启动 Studio 的脚本（照 OpenFilm 的 main.mjs，用我们的编辑器页面和 keepKey）。 */
export const LAUNCHER = join(HERE, "studio-launch.mjs");
/** Bot 的 openfilm 命令真正跑的脚本（拦 open/update、等渲染组件）。 */
export const RUNNER = join(HERE, "openfilm-run.mjs");
/** 随剪辑一起装进 Qiao 的 Studio 的 OpenFilm 插件（各一个文件夹）。 */
export const OPENFILM_PLUGINS = join(HERE, "openfilm-plugins");
/** Qiao 作为 OpenFilm 的服务（openfilm-plugins/qiao：转写、生图）：服务的 id、插件的 uid（自己文件夹里的插件是 local/<名字>）。 */
export const QIAO_SERVICE = "qiao";
export const QIAO_PLUGIN_UID = "local/qiao";
/** 以前装过、现在不用的插件文件夹（换名前的），启动时删掉。 */
const OLD_PLUGINS = ["qiao-asr"];

/**
 * 把 from 里的文件抄到 to（内容一样的不动：Studio 看到 server.mjs 变了会重启插件宿主）。抄出来的是可写的普通文件
 * （运行副本是只读的，原样抄过去下次就改不了）。
 */
export function syncFolder(from, to) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const src = join(from, name);
    const dst = join(to, name);
    if (statSync(src).isDirectory()) {
      syncFolder(src, dst);
      continue;
    }
    const content = readFileSync(src);
    let same = false;
    try {
      same = readFileSync(dst).equals(content);
    } catch {}
    if (same) continue;
    rmSync(dst, { force: true });
    writeFileSync(dst, content, { mode: 0o644 });
  }
}
/** 编辑器页面里的宿主脚本（window.openfilmHost + 和 Qiao 页面的 postMessage）。 */
export const HOST_SCRIPT = join(HERE, "editor-host.js");
const HOST_MARK = "<!-- qiao-workbench host -->";

/**
 * 我们的编辑器页面：OpenFilm 的 index.html，在 <head> 一开头放 Qiao 的宿主脚本（要在 Studio 的模块和首帧主题脚本之前跑），
 * assets 链回原包（Windows 用 junction，不要管理员权限）。按版本一个目录，包换了就重建。
 * @returns 编辑器目录。
 */
export function buildEditor({ home, pkgDir, version, hostScript = readFileSync(HOST_SCRIPT, "utf8") }) {
  const dist = join(pkgDir, "studio", "ui", "dist");
  const dir = join(home, "editor", version);
  mkdirSync(dir, { recursive: true });
  const original = readFileSync(join(dist, "index.html"), "utf8");
  if (!/<head>/i.test(original)) throw new Error("OpenFilm 的编辑器页面格式变了（没有 <head>），剪辑工作台还不认这个版本");
  const page = original.replace(/<head>/i, (head) => `${head}\n${HOST_MARK}\n<script>\n${hostScript.replace(/<\/script/gi, "<\\/script")}\n</script>`);
  writeFileSync(join(dir, "index.html"), page);
  const assets = join(dir, "assets");
  const target = join(dist, "assets");
  let current = null;
  try {
    if (lstatSync(assets).isSymbolicLink()) current = resolve(dir, readlinkSync(assets));
    else rmSync(assets, { recursive: true, force: true });
  } catch {}
  if (current !== null && current.replace(/[\\/]+$/, "") !== target.replace(/[\\/]+$/, "")) {
    rmSync(assets, { force: true });
    current = null;
  }
  if (current === null) symlinkSync(target, assets, process.platform === "win32" ? "junction" : "dir");
  return dir;
}

/** Studio 本身的 key（编辑器页面用）：只在这个文件里（只有本人能读）和 Studio 进程的内存里；run.json 里是给智能体的。 */
export function personKey(home) {
  const file = join(home, "key");
  try {
    const key = readFileSync(file, "utf8").trim();
    if (/^[0-9a-f]{48}$/.test(key)) return key;
  } catch {}
  const key = randomBytes(24).toString("hex");
  mkdirSync(home, { recursive: true });
  writeFileSync(file, key, { mode: 0o600 });
  return key;
}

/** PATH 里的一个程序（Windows 加 .exe）；找不到回 null。 */
export function onPath(name, env = process.env) {
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const dir of String(env[pathKey] ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const full = join(dir, `${name}${ext}`);
      try {
        if (statSync(full).isFile()) return full;
      } catch {}
    }
  }
  return null;
}

/** 一个空闲的本机端口。 */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Studio 回不回话、是不是 Studio。 */
async function health(origin, fetchImpl) {
  try {
    const said = await (await fetchImpl(`${origin}/api/health`, { signal: AbortSignal.timeout(1500) })).json();
    return said?.product === "openfilm-studio" ? said : null;
  } catch {
    return null;
  }
}

/**
 * @param api.home - 本工作台的数据目录（`<DSH_HOME>/qiao-workbench/video`）。
 * @param api.dshHome - DSH_HOME。
 * @param api.env - 要改的环境（默认 process.env：Bot 的 shell 继承它，`openfilm` 才找得到、连得上同一个 Studio）。
 * @param api.execPath - 跑 OpenFilm 的 node（dsh 自带的）。
 * @param api.log - (message) => void。
 * @param api.media.ensureFfmpeg - dsh-qiao-video 的 ensureFfmpeg：发布版第一次用时下载钉住的 ffmpeg，开发版用电脑上的。
 *   OpenFilm 的 film look / render 都要 ffmpeg 和 ffprobe（Windows 默认没有）。没有这个插件时只靠 PATH。
 */
export function create({ home, dshHome, env = process.env, execPath = process.execPath, log = () => {}, fetchImpl = fetch, spawnImpl = spawn, now = () => Date.now(), media = {}, deps = null }) {
  const studioHome = join(home, "studio");
  const binDir = join(home, "bin");
  let found = null;
  let port = null;
  let starting = null;
  let lastUse = now();
  let ffmpegDir = null;
  let restartFailures = 0;
  let ffmpegReady = null;
  // 剪辑里保留的 AI 功能用 Qiao 的（用户 12-10）：转写、问模型、生图，框架给了哪个开哪个（老客户端一个都没有就不开）。
  const made = createQiaoBridge({ file: join(home, "bridge.json"), tmpDir: join(home, "tmp", "bridge"), media, log });
  const bridge = made.useful ? made : null;

  /** 依赖（云端设计稿 §5）：OpenFilm 本体（required）、无头 Chromium（background）。开发时依赖还没发布（清单里没资产），退回老办法。 */
  const has = (id) => deps?.has?.(id) === true && deps.available(id) === true;
  const OPENFILM = "openfilm";
  const RENDER = "chromium-headless-shell";

  function locate() {
    if (has(OPENFILM) && deps.installed(OPENFILM)) {
      const dir = join(deps.path(OPENFILM), "node_modules", "openfilm");
      let version = null;
      try {
        version = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
      } catch {}
      if (version !== null) return { dir, version, source: "runtime" };
    }
    found ??= locateOpenfilm({ env, home });
    return found;
  }

  /** 给 Studio 和 Bot 的 `openfilm` 用的环境：写进 env（默认 process.env），Bot 的 shell 继承。 */
  function applyEnv() {
    const pkg = locate();
    if (pkg === null) return false;
    mkdirSync(studioHome, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    const portFile = join(home, "port");
    if (port === null) {
      const saved = Number(existsSync(portFile) ? readFileSync(portFile, "utf8").trim() : "");
      if (Number.isInteger(saved) && saved > 1024 && saved < 65536) port = saved;
    }
    const { sh, cmd } = wrapperScripts();
    writeFileSync(join(binDir, "openfilm"), sh);
    chmodSync(join(binDir, "openfilm"), 0o755);
    writeFileSync(join(binDir, "openfilm.cmd"), cmd);
    env.QIAO_OPENFILM_NODE = execPath;
    env.QIAO_OPENFILM_CLI = join(pkg.dir, "bin", "openfilm.mjs");
    env.QIAO_OPENFILM_RUN = RUNNER;
    // 无头 Chromium（截帧、导出）：后台装的依赖。Playwright 从这里找；openfilm-run.mjs 没装好时等它。
    if (has(RENDER)) {
      env.PLAYWRIGHT_BROWSERS_PATH = deps.path(RENDER);
      env.QIAO_WB_RENDER_DIR = deps.path(RENDER);
      env.QIAO_WB_RENDER_STATUS = deps.statusFile(RENDER);
    }
    env.OPENFILM_HOME = studioHome;
    // 「我的插件」默认在用户自己的 ~/Movies/OpenFilm/Skills：Qiao 的 Studio 用自己的，不碰用户自己 OpenFilm 的。
    env.OPENFILM_SKILLS = join(studioHome, "skills");
    for (const old of OLD_PLUGINS) rmSync(join(studioHome, "skills", old), { recursive: true, force: true });
    if (bridge !== null) {
      env.QIAO_WB_BRIDGE_FILE = bridge.file;
      try {
        syncFolder(join(OPENFILM_PLUGINS, QIAO_SERVICE), join(studioHome, "skills", QIAO_SERVICE));
      } catch (error) {
        log(`qiao plugin: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    env.OPENFILM_NO_STATS = "1";
    env.OPENFILM_NO_UPDATE_CHECK = "1";
    env.OPENFILM_NO_BROWSER = "1";
    // Bot 跑的 openfilm 用 OpenFilm 给「应用里的智能体」的那把 key（从 Studio 的 key 派生，花钱的事还要用户点头）：
    // 它打印的地址里就不会是 Studio 本身的 key。Studio 进程自己不带这个变量（start）。
    env.OPENFILM_AGENT = AGENT_NAME;
    if (port !== null) env.OPENFILM_STUDIO_PORT = String(port);
    // ffmpeg：ensureTools 找到（或下载）后放在 openfilm 后面。
    const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    const parts = String(env[pathKey] ?? "").split(delimiter).filter((p) => p !== "" && p !== binDir && p !== ffmpegDir);
    env[pathKey] = [binDir, ...(ffmpegDir ? [ffmpegDir] : []), ...parts].join(delimiter);
    return true;
  }

  function readRun() {
    try {
      return JSON.parse(readFileSync(join(studioHome, "run.json"), "utf8"));
    } catch {
      return null;
    }
  }

  /**
   * 正在跑的 Studio（本工作台自己的 OPENFILM_HOME 里登记的）：`{ origin, key, legacy }`，没有回 null。不动它。
   * - 我们起的（studio-launch.mjs，run.json 里是给智能体的 key）：key 是 Studio 本身的（编辑器页面用）。
   * - legacy：OpenFilm 自己的方式起的（Bot 的 openfilm 命令在没有 Studio 时会自己起一个）：run.json 里是它本身的 key，
   *   编辑器页面没有 Qiao 的宿主脚本。只有要打开编辑器时才请它空闲时退出（ensureStudio），它可能正在给 Bot 生成素材。
   */
  async function running() {
    const run = readRun();
    if (!run?.origin || !run?.key) return null;
    if (!(await health(run.origin, fetchImpl))) return null;
    if (run.keyKind !== "agent") return { origin: run.origin, key: run.key, legacy: true };
    return { origin: run.origin, key: personKey(home), legacy: false };
  }

  async function start() {
    const pkg = locate();
    if (pkg === null) throw new Error(unavailableReason());
    if (port === null) {
      port = await freePort();
      writeFileSync(join(home, "port"), String(port));
    }
    applyEnv();
    const logs = join(studioHome, "logs");
    mkdirSync(logs, { recursive: true });
    const out = openSync(join(logs, "studio.log"), "a");
    const studioEnv = studioEnvOf(env);
    // 启动脚本盯着这个进程（dsh）：Qiao 退出或崩了，Studio 自己退出，不一直留着。
    studioEnv.QIAO_PARENT_PID = String(process.pid);
    const editorDir = buildEditor({ home, pkgDir: pkg.dir, version: pkg.version });
    const child = spawnImpl(execPath, [LAUNCHER, pkg.dir, editorDir], { detached: true, stdio: ["pipe", out, out], windowsHide: true, env: studioEnv });
    // Studio 本身的 key 从 stdin 给（不进命令行和环境变量）。
    child.stdin?.end?.(`${personKey(home)}\n`);
    let exited = null;
    child.once?.("exit", (code) => {
      exited = code ?? 1;
    });
    // 起不来（找不到程序、没权限、句柄用完）时 ChildProcess 发 error：没人听会让 dsh 进程崩掉。
    child.once?.("error", (error) => {
      exited = 1;
      log(`spawn: ${error instanceof Error ? error.message : String(error)}`);
    });
    child.unref?.();
    log(`starting OpenFilm Studio ${pkg.version} (${pkg.source}) on port ${port}`);
    const deadline = now() + START_WAIT_MS;
    while (now() < deadline) {
      const up = await running();
      if (up) return up;
      if (exited !== null) throw new Error(`剪辑工作台没能启动（OpenFilm Studio 退出了，日志在 ${join(logs, "studio.log")}）`);
      await new Promise((r) => setTimeout(r, 200));
    }
    try {
      child.kill?.();
    } catch {}
    throw new Error(`剪辑工作台启动超时（日志在 ${join(logs, "studio.log")}）`);
  }

  /**
   * 确保有 ffmpeg / ffprobe：经 dsh-qiao-video 的 ensureFfmpeg（发布版下载钉住的版本，失败下次重试）。
   * 下载来的放进 PATH；用电脑上的就不用动。都没有时报错说清楚。
   */
  function ensureTools() {
    ffmpegReady ??= (async () => {
      // OpenFilm 本体（required）装好再往下；无头 Chromium（background）开始后台装，不等（prepare）。
      if (has(OPENFILM) || has(RENDER)) {
        await deps.prepare();
        applyEnv();
      }
      if (typeof media.ensureFfmpeg !== "function") return;
      const found = await media.ensureFfmpeg({ env });
      if (found?.source === "qiao" && typeof found.ffmpeg === "string") {
        ffmpegDir = dirname(found.ffmpeg);
        applyEnv();
      } else if (!found?.ffmpeg || (!isAbsolute(found.ffmpeg) && onPath(found.ffmpeg, env) === null)) {
        // 开发版没有 Qiao 的下载地址时 ensureFfmpeg 只给个名字（交给 PATH 找）：自己在 PATH 里找一遍。
        throw new Error("剪辑工作台要用 ffmpeg，这台电脑上没有找到。");
      }
    })();
    ffmpegReady.catch(() => {
      ffmpegReady = null;
    });
    return ffmpegReady;
  }

  /**
   * 每个 Studio 进程设一次（设过的记在 OPENFILM_HOME，这里只是保证）。失败不要紧：下次再试。
   * - 关掉 HIDDEN_PLUGINS；
   * - Qiao 的服务（openfilm-plugins/qiao）：允许插件运行、接上（不要 Key）、设成默认的转写和生图服务（字幕「智能识别」、
   *   「AI 生成」画面就用它，不用连 OpenFilm 的服务）。「让 AI 设计」走 Studio 的智能体（studio-launch.mjs askAgent）。
   */
  let hiddenFor = null;
  async function hidePlugins(run) {
    if (hiddenFor === run.origin) return run;
    const put = async (path, body, okMissing = false) => {
      const res = await fetchImpl(`${run.origin}${path}`, { method: "PUT", headers: { "content-type": "application/json", "x-studio-key": run.key }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
      if (!res.ok && !(okMissing && res.status === 404)) throw new Error(`${path}: HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
    };
    try {
      for (const id of HIDDEN_PLUGINS) await put(`/api/plugins/${encodeURIComponent(id)}`, { on: false }, true);
      if (bridge !== null) {
        await bridge.ensure();
        await put(`/api/skills/${encodeURIComponent(QIAO_PLUGIN_UID)}/runs`, { on: true });
        await put(`/api/providers/${QIAO_SERVICE}/key`, { key: "" });
        if (bridge.has.asr) await put("/api/providers/use", { verb: "asr", provider: QIAO_SERVICE });
        if (bridge.has.image) await put("/api/providers/use", { verb: "image", provider: QIAO_SERVICE });
        if (bridge.has.cutout) await put("/api/providers/use", { verb: "cutout", provider: QIAO_SERVICE });
      }
      hiddenFor = run.origin;
    } catch (error) {
      log(`hide plugins: ${error instanceof Error ? error.message : String(error)}`);
    }
    return run;
  }

  /** Studio 在就用它，不在就拉起来；同时只拉一次。OpenFilm 自己方式起的那个先请它空闲时退出，忙就说稍后再开。 */
  async function ensureStudio() {
    const up = await running();
    if (up && !up.legacy) return hidePlugins(up);
    if (up?.legacy) {
      if (!(await quitWhenIdle("replace", up))) throw new Error("剪辑工作台的 Studio 正在忙（Bot 可能在用 openfilm 命令生成素材），稍后再打开");
      for (let i = 0; i < 25 && (await health(up.origin, fetchImpl)); i++) await new Promise((r) => setTimeout(r, 200));
    }
    starting ??= start().then(hidePlugins).finally(() => {
      starting = null;
    });
    return starting;
  }

  /** 项目卡片用：Studio 在（没在就拉起来，OpenFilm 还没装好就算了）。拉不起来回 null，不抛。 */
  async function studioForCards() {
    const up = await running();
    if (up !== null && !up.legacy) return up;
    if (locate() === null) return null;
    try {
      await ensureTools();
      return await ensureStudio();
    } catch (error) {
      log(`cards: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  const studioFetch = (run, path, init = {}) =>
    fetchImpl(`${run.origin}${path}`, { ...init, headers: { ...(init.body ? { "content-type": "application/json" } : {}), "x-studio-key": run.key }, signal: AbortSignal.timeout(init.timeoutMs ?? 10_000) });

  /** OpenFilm 登记过的项目，按真实路径：Map<路径, { id, duration? }>（文件夹不在了的不算）。 */
  // 每张卡的封面都要查 id：OpenFilm 的项目列表缓存 3 秒，不是一张卡拉一次全量。
  let listCache = null;
  async function registered(run) {
    if (listCache !== null && now() - listCache.at < 3000 && listCache.origin === run.origin) return listCache.map;
    const map = await fetchRegistered(run);
    listCache = { at: now(), origin: run.origin, map };
    return map;
  }
  async function fetchRegistered(run) {
    const res = await studioFetch(run, "/api/projects?all=1");
    if (!res.ok) return new Map();
    const body = await res.json().catch(() => null);
    const out = new Map();
    for (const p of Array.isArray(body?.projects) ? body.projects : []) {
      if (typeof p?.id === "string" && typeof p.path === "string" && !p.missing) out.set(real(p.path), p);
    }
    return out;
  }

  async function idOf(run, folder) {
    return (await registered(run)).get(real(folder))?.id ?? null;
  }

  function unavailableReason() {
    return `剪辑工作台的运行环境还没装好：找不到 OpenFilm ${OPENFILM_VERSION}。开发版先在终端跑一次 \`npx -y openfilm@${OPENFILM_VERSION} --version\`。`;
  }

  return {
    id: "video",
    /** 能不能用：`{ ok, reason? }`。 */
    status() {
      const pkg = locate();
      if (pkg !== null) return { ok: true, version: pkg.version, source: pkg.source };
      // 没装但能装：算能用，第一次打开时装（ensureTools）。
      if (has(OPENFILM)) return { ok: true, version: null, source: "pending", progress: deps.progress(OPENFILM) };
      return { ok: false, reason: unavailableReason() };
    },
    /** 依赖的进度（右栏显示「正在准备剪辑工作台 xx%」「渲染组件还在下载」用）。 */
    progress() {
      return { openfilm: has(OPENFILM) ? deps.progress(OPENFILM) : null, render: has(RENDER) ? deps.progress(RENDER) : null };
    },
    /** 插件装上时调：准备环境和 `openfilm` 命令（不启动 Studio）。 */
    setup() {
      try {
        return applyEnv();
      } catch (error) {
        log(`setup: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    },
    /** 给这个工作台的技能（workbench-video）补上 OpenFilm 手册：写好手册文件，技能末尾列出路径。 */
    augmentSkill(skill) {
      const pkg = locate();
      if (pkg === null || skill === null) return skill;
      let manuals = [];
      try {
        manuals = writeManuals(pkg.dir, join(home, "manual", pkg.version));
      } catch (error) {
        log(`manuals: ${error instanceof Error ? error.message : String(error)}`);
      }
      return { ...skill, content: `${skill.content}${manualSection(manuals)}` };
    },
    /**
     * 把一个文件夹登记成 OpenFilm 项目（Studio 不在就拉起来），回编辑器地址。
     * @returns `{ url, projectId }`。地址里带 Studio 的 key：只给页面，不进日志、不给 Bot。
     */
    async open({ folder, theme, parent }) {
      lastUse = now();
      restartFailures = 0;
      await ensureTools();
      const run = await ensureStudio();
      const res = await fetchImpl(`${run.origin}/api/projects`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-studio-key": run.key },
        body: JSON.stringify({ path: folder }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = await res.json().catch(() => null);
      const id = body?.project?.id;
      if (!res.ok || typeof id !== "string") throw new Error(`剪辑工作台打不开这个文件夹：${body?.error ?? `HTTP ${res.status}`}`);
      // 编辑器页面的宿主脚本读：qtheme 首帧的主题，qparent 和谁 postMessage（editor-host.js）。
      const query = new URLSearchParams();
      if (theme === "light" || theme === "dark") query.set("qtheme", theme);
      if (typeof parent === "string" && /^https?:\/\/[^/]+$/.test(parent)) query.set("qparent", parent);
      const to = `/projects/${encodeURIComponent(id)}${query.size > 0 ? `?${query}` : ""}`;
      return { projectId: id, url: `${run.origin}/open?key=${encodeURIComponent(run.key)}&to=${encodeURIComponent(to)}` };
    },
    /** 项目卡片的补充信息：`{ [folder]: { duration?, poster } }`。OpenFilm 没登记过的（没打开过的空文件夹）不给。 */
    async describe(folders) {
      const run = await studioForCards();
      if (run === null) return {};
      const known = await registered(run);
      const out = {};
      for (const folder of folders) {
        const p = known.get(real(folder));
        if (p === undefined) continue;
        out[folder] = { poster: true, ...(typeof p.duration === "number" ? { duration: p.duration } : {}) };
      }
      return out;
    },
    /** 项目卡片的封面（用户设的封面，没有就是片子的海报）：`{ type, bytes }`；还没有回 null。 */
    async poster(folder) {
      const run = await studioForCards();
      if (run === null) return null;
      const id = await idOf(run, folder);
      if (id === null) return null;
      const res = await studioFetch(run, `/api/projects/${encodeURIComponent(id)}/poster`, { timeoutMs: 20_000 });
      if (!res.ok) return null;
      // 封面不会很大：超过 10 MB（或没说多大但读出来超了）不要，免得把一个大文件整个读进内存。
      const declared = Number(res.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > 10 * 1024 * 1024) return null;
      return { type: String(res.headers.get("content-type") ?? "").split(";")[0].trim(), bytes: Buffer.from(await res.arrayBuffer()) };
    },
    /**
     * 改名走 OpenFilm（它会挪开着的页面、拦正在生成素材的项目）：回新路径；OpenFilm 没登记过这个项目回 null（框架直接改文件夹名）。
     */
    async rename(folder, name) {
      const run = await studioForCards();
      if (run === null) return null;
      const id = await idOf(run, folder);
      if (id === null) return null;
      const res = await studioFetch(run, `/api/projects/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ name }) });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw Object.assign(new Error(res.status === 409 ? "这个项目正在生成素材或 Bot 正在用它，稍后再改名" : `改名失败：${body?.error ?? `HTTP ${res.status}`}`), { status: res.status === 409 ? 409 : 500 });
      listCache = null;
      return typeof body?.project?.path === "string" ? body.project.path : null;
    },
    duplicateSkip,
    /** 移到系统废纸篓（OpenFilm 的 trash.mjs：macOS 能「放回原处」，Windows 进回收站、进不了的拒绝而不是直接删），再从 OpenFilm 的列表里去掉。 */
    async trash(folder, { recheck } = {}) {
      const pkg = locate();
      if (pkg === null) throw new Error(unavailableReason());
      const run = await studioForCards();
      const id = run === null ? null : await idOf(run, folder).catch(() => null);
      const { moveToTrash } = await import(pathToFileURL(join(pkg.dir, "studio", "server", "trash.mjs")).href);
      // 等 Studio 的这段时间里项目根可能被换掉：框架动手前再查一次。
      await recheck?.();
      await moveToTrash(folder);
      listCache = null;
      if (id !== null) await studioFetch(run, `/api/projects/${encodeURIComponent(id)}/listing`, { method: "DELETE" }).catch(() => {});
    },
    /**
     * 有标签开着（页面定时报一次）：Studio 不在了（崩溃、被关、热重载前停了）就拉起来，
     * Studio 的页面自己会重连，标签里「Studio 已停止运行」的红条随之消失。
     */
    async alive() {
      lastUse = now();
      const up = await running();
      if (up !== null && !up.legacy) {
        restartFailures = 0;
        return false;
      }
      // 连着拉不起来就别一直拉（设计稿 §4.2）：页面的「重试」或新的 open 会再试。
      if (restartFailures >= MAX_RESTARTS) return false;
      try {
        await ensureTools();
        await ensureStudio();
      } catch (error) {
        restartFailures += 1;
        throw error;
      }
      restartFailures = 0;
      log("OpenFilm Studio was gone while a tab was open; started again");
      return true;
    },
    /** 每分钟调一次：闲了 IDLE_MS 就请 Studio 在空闲时退出（正在生成素材、插件在忙时它会拒绝，下次再说）。本工作台的 OPENFILM_HOME 里登记的 Studio 都算自己的。 */
    async tick() {
      if (now() - lastUse < IDLE_MS) return false;
      return quitWhenIdle("idle");
    },
    /**
     * 插件卸载：Qiao 退出时请 Studio 空闲时退出，别在 Qiao 关了以后一直留着。
     * 开发版热重载（QIAO_DEV_PLUGINS）也会卸载插件，那时不停：开着的标签里 Studio 会断开。
     */
    dispose() {
      // 热重载也关：新加载的那份会开自己的（换端口，重写 bridge.json）。
      bridge?.close();
      if (env.QIAO_DEV_PLUGINS) return;
      void quitWhenIdle("dispose");
    },
  };

  /** 请 Studio 空闲时退出（正在生成素材、插件在忙时它会拒绝）。不强退。 */
  async function quitWhenIdle(why, known) {
    const run = known ?? (await running());
    if (run === null) return false;
    try {
      const res = await fetchImpl(`${run.origin}/api/quit`, { method: "POST", headers: { "content-type": "application/json", "x-studio-key": run.key }, body: JSON.stringify({ whenIdle: true }), signal: AbortSignal.timeout(5000) });
      if (res.ok) {
        log(`OpenFilm Studio stopped (${why})`);
        return true;
      }
    } catch {}
    return false;
  };
}
