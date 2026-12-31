/**
 * dsh-qiao-workbench 的 node 半边：工作台框架（设计稿 knowledge-base docs/superpowers/specs/2026-12-10-qiao-workbench-design.md）。
 *
 * - 工作台包（lib/packs.js）：客户端不带任何工作台。都在工作台目录（workbenchRoot：Qiao 给的 QIAO_WORKBENCH_DIR，所有账号、
 *   工作区共用；单独跑 dsh 时 `$DSH_HOME/qiao-workbench`）：云端装的在 packs/（lib/store.js：目录、安装、每次启动前核对签名和
 *   文件），依赖在 runtime/，用户自己做的在 user/（信任过才加载）。都从运行副本加载（lib/run.js）。开发版可以用
 *   QIAO_WORKBENCH_DEV_DIR 直接加载 qiao-workbench 仓库里的（devDirOf）。运行中装上的立刻加载（registry.add + sync），
 *   更新下次启动生效。kind 自己的数据（剪辑：Studio 的状态）还在各自的 DSH_HOME 里（项目本来就按工作区分）。
 * - 带 kind.js 的包在这里装上（剪辑：管 OpenFilm Studio、Bot 的 `openfilm` 命令）。
 * - 工具 workbench_open（lib/tool.js）、每个工作台的技能（`workbench-<id>` + kind 自带的）。
 * - 包自己的工具（kind 的 `tools`，「手机」的 phone_*）：只给云端签过名的包和开发目录里的包（用户自己做的不给：工具能以用户
 *   身份做事）；Bot 只有开了这个工作台才看得到。kind 经 `host` 拿 dsh 的审批、附件、模型信息和「谁在用」（hostApi）。
 * - 页面用的接口 `/qiao-workbench/v1/*`（lib/routes.js）。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, watch as watchFs } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createDeps, depKeys, pruneRuntime } from "./lib/deps.js";
import { freeOf, loadPacks, readPack } from "./lib/packs.js";
import { createStore } from "./lib/store.js";
import { createEdits } from "./lib/edits.js";
import { exampleHistory, exampleSources, seedExamples } from "./lib/examples.js";
import { createToggles } from "./lib/toggles.js";
import { createRecents } from "./lib/recents.js";
import { PUBLIC_KEYS } from "./lib/trust.js";
import { createRoutes, PREFIX, routeAuth, uiAuthorize } from "./lib/routes.js";
import { createActivity } from "./lib/activity.js";
import { createPageHub, createPageTool, createInspectTool } from "./lib/pagetools.js";
import { createPush } from "./lib/push.js";
import { randomUUID } from "node:crypto";
import { botIdOf, createBotEvents, disableForBot, enableForBot, installGroupGates, installToolGate, kindsOf, loadToolGroups, roomDirsOf, roomIdOf, workDirOf } from "./lib/bot.js";
import { firstName, listProjects, projectsRoot, resolveProject } from "./lib/projects.js";
import { createMade, createMakeTool, editBlocked, hasCode, inoOf as madeIno, MAKE_GROUP, MAKE_TOOL, whyNotLoaded } from "./lib/make.js";
import { createInstallDesk } from "./lib/install.js";
import { createInstallTool, createTool } from "./lib/tool.js";
import { createGrants } from "./lib/grants.js";
import { runtime as botRuntime } from "./lib/bot.js";
import { requestRejection } from "../qiao-bot/src/dsh/connection.js";

export const name = "qiao-workbench";

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));
const TICK_MS = 60_000;
/** 自己做的工作台：文件变了等这么久再重读（Agent 一次写好几个文件）；监听漏了时多久兜底扫一次。 */
const USER_DEBOUNCE_MS = 300;
const USER_SCAN_MS = 20_000;
/** 「创建工作台」的技能（随插件带，skills/create-workbench）：Agent 模式都有；Bot 只在加载了 workbench-make 组时有（§16）。 */
export const CREATE_SKILL = "create-workbench";
/** 后台更新：启动后等一会儿（别和启动抢），之后每 6 小时看一次（目录本身一天才真去拉一次）。 */
const UPDATE_FIRST_MS = 2 * 60_000;
const UPDATE_EVERY_MS = 6 * 60 * 60_000;
/** 启动后多久清一次不用的依赖（别和启动抢磁盘）。 */
const PRUNE_AFTER_MS = 60_000;

export function dshHome(env = process.env) {
  return env.DSH_HOME || join(env.USERPROFILE || env.HOME || homedir(), ".dsh");
}

/** 工作台目录：Qiao 给的 QIAO_WORKBENCH_DIR（Qiao 的数据目录下，所有账号和工作区共用一份）；单独跑 dsh 时放 DSH_HOME 里。 */
export function workbenchRoot(env = process.env) {
  return env.QIAO_WORKBENCH_DIR || join(dshHome(env), "qiao-workbench");
}

/** 解析 SKILL.md 的 frontmatter（与 dsh-qiao-browser 同一写法）。 */
export function parseSkill(path, fallbackName) {
  const raw = readFileSync(path, "utf8");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  const meta = {};
  if (match !== null) {
    for (const line of match[1].split(/\r?\n/)) {
      const pair = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
      if (pair !== null) meta[pair[1]] = pair[2].replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  return {
    name: meta.name || fallbackName,
    description: meta.description ?? "",
    path,
    source: "bundled",
    resourceBase: { kind: "directory", path: dirname(path) },
    content: (match === null ? raw : raw.slice(match[0].length)).replace(/^\s+/, ""),
  };
}

/**
 * 「创建工作台」技能（skills/create-workbench/SKILL.md）：正文里的 {{USER_DIR}} 换成这台电脑上放自己做的工作台的文件夹，
 * {{EXAMPLE_DIR}} 换成随插件带的示例（看板）的位置。
 */
export function createSkill(userDir, pluginDir = PLUGIN_DIR) {
  const dir = join(pluginDir, "skills", CREATE_SKILL);
  const skill = parseSkill(join(dir, "SKILL.md"), CREATE_SKILL);
  return { ...skill, content: skill.content.replaceAll("{{USER_DIR}}", userDir).replaceAll("{{EXAMPLE_DIR}}", join(dir, "example")).replaceAll("{{EXAMPLES_DIR}}", join(pluginDir, "examples")).replaceAll("{{SKILL_DIR}}", dir) };
}

/** 工作台自己的技能名：SKILL.md 里写的 name，没写就是 workbench-<id>。 */
function packSkill(pack) {
  if (pack.skillPath === null) return null;
  try {
    return parseSkill(pack.skillPath, `workbench-${pack.id}`);
  } catch {
    return null;
  }
}

/**
 * 视频插件的 ffmpeg 下载（dsh-qiao-video/src/media-tools.js）：两个插件一起打包，路径固定。
 * 没有那个插件时回 {}：剪辑工作台只靠 PATH 上的 ffmpeg。
 */
async function loadMedia() {
  const media = {};
  try {
    const mod = await import(pathToFileURL(join(PLUGIN_DIR, "..", "dsh-qiao-video", "src", "media-tools.js")).href);
    if (typeof mod.ensureFfmpeg === "function") media.ensureFfmpeg = mod.ensureFfmpeg;
  } catch {}
  try {
    const engine = await import(pathToFileURL(join(PLUGIN_DIR, "..", "dsh-qiao-video", "src", "sensevoice", "engine.js")).href);
    media.transcribe = transcriberOf(engine, media.ensureFfmpeg);
  } catch {}
  // 剪辑里的「让 AI 设计」用用户自己的模型（dsh-qiao-local lib/ask.js）。调用时才取：两个插件谁先加载都行。
  media.ask = async (request) => {
    const ask = globalThis[Symbol.for("qiao.own-models")]?.ask;
    if (typeof ask !== "function") throw new Error("还没有能用的模型，先在设置里加一个");
    return ask(request);
  };
  return media;
}

/**
 * 本地语音转写（用户 12-10：剪辑的字幕识别接 Qiao 的，不用连 OpenFilm 的服务）：dsh-qiao-video 的 SenseVoice，模型和
 * 「看视频」共用一套（DSH_HOME 下，只下一次）。转写器第一次用时才建（建的时候不拉进程）；空闲 5 分钟自己退出。
 * @returns async ({ file, signal }) => `{ segments: [{ from, to, text, lang, chars: [[字, 起点秒], …] }] }`；
 *   模型还在下载时抛 `name === "AsrPreparingError"` 的错（message 里有进度）。
 */
function transcriberOf(engine, ensureFfmpeg) {
  let asr = null;
  return async ({ file, signal }) => {
    asr ??= engine.createLocalAsr();
    if (!asr.available) throw new Error(`这台电脑上用不了本地语音识别：${asr.reason}`);
    const found = typeof ensureFfmpeg === "function" ? await ensureFfmpeg({}) : null;
    const ffmpegPath = typeof found?.ffmpeg === "string" ? found.ffmpeg : "ffmpeg";
    // end 给一个很大的数：ffmpeg 读到文件尾就停（引擎要求 end > start）。
    const result = await asr.transcribe({ input: file, ffmpegPath, start: 0, end: 24 * 3600, signal, words: true });
    return { segments: result.timed ?? [] };
  };
}

/**
 * 给一个工作台的 kind 的依赖接口：只看得到它自己声明的依赖。
 * `ready(id)` 等装好（没装就装）、`path(id)` 装在哪（没装好也给）、`progress(id)`、`statusFile(id)`、
 * `available(id)` 这台电脑有没有能装的版本（开发时依赖还没发布就没有，kind 退回自己的找法）、
 * `prepare()` 先装 required，再后台装 background。
 */
export function depsApi(deps, pack) {
  const mine = new Set((pack.requires ?? []).filter((r) => r?.from === undefined).map((r) => r.id));
  const guard = (id) => {
    if (!mine.has(id)) throw new Error(`${pack.id} 没有声明依赖 ${id}`);
  };
  return {
    has: (id) => mine.has(id),
    available: (id) => mine.has(id) && deps.available(id),
    installed: (id) => mine.has(id) && deps.installed(id),
    path: (id) => (guard(id), deps.path(id)),
    statusFile: (id) => (guard(id), deps.statusFile(id)),
    progress: (id) => (guard(id), deps.progress(id)),
    ready: (id) => (guard(id), deps.ready(id)),
    prepare: () => deps.prepare([...mine].filter((id) => deps.available(id))),
  };
}

/**
 * 读包、装 kind。kind.js 导出 `create(api)`，回 `{ status, setup, skills, open, alive, tick, dispose }`（都可选，open 除外）。
 * @returns registry `{ packs, broken, kinds, skills }`。
 */
/**
 * 开发时直接加载的工作台目录：开发版（QIAO_DEV_TOOLS=1）设 QIAO_WORKBENCH_DEV_DIR（指向 qiao-workbench 仓库的 workbenches/），
 * 不用打包发布。发布版不认（客户端不带任何工作台，都从云端装：设计稿 2026-12-10-qiao-workbench-cloud-design.md）。
 */
export function devDirOf(env = process.env) {
  return env.QIAO_DEV_TOOLS === "1" && typeof env.QIAO_WORKBENCH_DEV_DIR === "string" && env.QIAO_WORKBENCH_DEV_DIR !== "" ? env.QIAO_WORKBENCH_DEV_DIR : null;
}

/**
 * 信任的签名公钥：内置的正式公钥；开发版（QIAO_DEV_TOOLS=1）可以用 QIAO_WORKBENCH_TRUST_KEYS（逗号分隔）再加几把，
 * 在本地测试从零安装（正式私钥只在用户 Mac 的钥匙串里）。发布版不认这个变量。
 */
export function trustedKeys(env = process.env) {
  const extra = env.QIAO_DEV_TOOLS === "1" ? String(env.QIAO_WORKBENCH_TRUST_KEYS ?? "").split(",").map((k) => k.trim()).filter(Boolean) : [];
  return [...PUBLIC_KEYS, ...extra];
}

/** 独立网页用的 qiao-ui 在哪（客户端带的；没有时 null）。 */
export function qiaoUiDir(base = join(PLUGIN_DIR, "..", "dsh-qiao-ui", "standalone")) {
  return existsSync(join(base, "qiao-ui.js")) && existsSync(join(base, "react.production.min.js")) ? base : null;
}

/** 插件 apply 之后才有的 dsh 服务（kind 在加载插件前就建好了，所以晚绑定）。 */
let hostCtx = null;

/**
 * 给能注册工具的 kind 的宿主接口（云端签过名的包、开发目录的包；用户自己做的拿不到）。都是函数，用的时候才取。
 * - approval() / attachments() / llm()：dsh 的服务（审批、存截图、模型收不收图和请求里的图多大）。
 * - ownerOf(sessionId)：这个会话归谁——Bot 的会话（私聊、各个群里的座位）都算这个 Bot（`bot:<id>`，和共用浏览器一个键），
 *   Agent 会话就是它自己（`session:<id>`）。占着同一台设备时按这个比。
 * - placeOf(sessionId)：给人看的「在哪儿」（「小满 的私聊」之类，qiao-bot 的 browserPlaceOf），没有时 null。
 */
export function hostApi(get = () => hostCtx, rt = botRuntime) {
  const service = (name) => () => get()?.get?.(name);
  return {
    approval: service("approval"),
    attachments: service("attachments"),
    llm: service("llm"),
    ownerOf: (sessionId) => {
      let key;
      try {
        key = rt()?.browserKeyOf?.(sessionId);
      } catch {}
      return typeof key === "string" && key !== "" ? key : `session:${sessionId}`;
    },
    placeOf: (sessionId) => {
      try {
        const place = rt()?.browserPlaceOf?.(sessionId);
        return typeof place === "string" && place !== "" ? place : null;
      } catch {
        return null;
      }
    },
  };
}

export async function loadRegistry({ env = process.env, bundledDir = join(PLUGIN_DIR, "bundled"), builtinDir = devDirOf(env), userDir = null, log = () => {}, media, store = null, host = hostApi() } = {}) {
  const cloud = store?.loadable() ?? { packs: [], broken: [] };
  // 用户自己做的：经 store 核对过信任（指纹），从运行副本加载；userDir 只给测试直接读。
  const user = store?.loadableUser() ?? [];
  const { packs, broken } = loadPacks({ bundledDir, builtinDir, userDir, cloud: cloud.packs, user });
  broken.push(...cloud.broken);
  // 用户的同 id 包装不上时退回内置的那个（loadPacks 里被覆盖了）。
  const builtins = loadPacks({ builtinDir }).packs;
  media ??= await loadMedia();
  // 依赖安装器：整个插件一个，装到 <DSH_HOME>/qiao-workbench/runtime/（lib/deps.js）。
  const runtime = join(workbenchRoot(env), "runtime");
  const deps = createDeps({ runtime, log: (message) => log(`deps: ${message}`) });
  const kinds = new Map();
  const skills = new Map();
  const createKind = async (pack) => {
    const mod = await import(pathToFileURL(pack.kindPath).href);
    deps.add(pack.requires);
    const trusted = pack.source !== "user";
    // 独立网页用的 qiao-ui（dsh-qiao-ui/standalone：qiao-ui.js、tokens.css、components.css、React）：工作台自己的面板
    // 页面照着用，和 Qiao 一个样子（用户 12-11）。只是静态文件，用户自己做的包也给。
    return mod.create({ home: join(dshHome(env), "qiao-workbench", pack.id), dshHome: dshHome(env), env, media, deps: depsApi(deps, pack), qiaoUi: qiaoUiDir(), log: (message) => log(`${pack.id}: ${message}`), ...(trusted ? { host } : {}) });
  };
  for (const pack of packs.values()) {
    const skill = packSkill(pack);
    if (skill !== null) skills.set(pack.id, skill);
    if (pack.kindPath === null) continue;
    try {
      kinds.set(pack.id, await createKind(pack));
    } catch (error) {
      broken.push({ dir: pack.dir, source: pack.source, id: pack.id, error: `kind.js 装不上：${error instanceof Error ? error.message : String(error)}` });
      packs.delete(pack.id);
      skills.delete(pack.id);
      const builtin = pack.source === "user" ? builtins.get(pack.id) : undefined;
      if (builtin !== undefined) {
        try {
          kinds.set(builtin.id, await createKind(builtin));
          packs.set(builtin.id, builtin);
          const skill = packSkill(builtin);
          if (skill !== null) skills.set(builtin.id, skill);
        } catch {}
      }
    }
  }
  // 自己做的、不用信任的（free）：记下指纹，之后文件变了按它判断要不要重读（reloadUser）。
  const stamps = new Map(user.filter((u) => u.free && packs.get(u.id)?.free).map((u) => [u.id, u.fingerprint]));
  const registry = { packs, broken, kinds, skills, deps, runtime, stamps };
  /**
   * 运行中装上的工作台（store.install 刚解好的版本目录）：读包、装 kind、加进注册表。已经有同 id 的不动（更新下次启动生效）。
   * @returns 加上了回 pack，已有回 null；包坏了抛错。
   */
  registry.add = async (dir, source = "cloud") => {
    const pack = readPack(dir, source);
    if (pack.error) throw new Error(pack.error);
    if (packs.has(pack.id)) return null;
    const kind = pack.kindPath === null ? null : await createKind(pack);
    try {
      kind?.setup?.();
    } catch (error) {
      log(`${pack.id}: setup: ${error instanceof Error ? error.message : String(error)}`);
    }
    packs.set(pack.id, pack);
    if (kind !== null) kinds.set(pack.id, kind);
    const skill = packSkill(pack);
    if (skill !== null) skills.set(pack.id, skill);
    return pack;
  };
  /**
   * 重读自己做的、不用信任的工作台（user/ 下的文件变了）：新的加进来、改了的换掉（技能内容也换）、没了的（删了、
   * 多了 kind.js 变成要信任的）拿掉。同 id 已经有别的（云端装的、开发目录的、信任过的）在用时不动，下次启动生效。
   * @param loadable - store.loadableUser() 的结果。
   * @returns 变了的 id。
   */
  registry.reloadUser = (loadable) => {
    const free = new Map(loadable.filter((u) => u.free).map((u) => [u.id, u]));
    const changed = [];
    // 自己做的工作台的「坏了」记录：文件夹不在了、或者不再是不用信任的（多了 kind.js）就去掉（复审 F1）。
    const freeDirs = new Set([...free.values()].map((u) => u.dir));
    for (let i = broken.length - 1; i >= 0; i -= 1) {
      const b = broken[i];
      if (b.source === "user" && b.free && !freeDirs.has(b.dir)) {
        broken.splice(i, 1);
        changed.push(b.id ?? b.dir);
      }
    }
    for (const [id, pack] of [...packs]) {
      if (pack.source === "user" && pack.free && !free.has(id)) {
        packs.delete(id);
        skills.delete(id);
        stamps.delete(id);
        changed.push(id);
      }
    }
    for (const [id, u] of free) {
      const current = packs.get(id);
      if (current !== undefined && !(current.source === "user" && current.free)) {
        // 和装好的（云端、开发目录的）同 id：不顶掉，在「工作台」页里说原因（换掉这个文件夹以前的记录）。
        // 自己的、信任过的那个（刚删了 kind.js 变成不用信任的）不算撞：重启后换成新的。
        for (let i = broken.length - 1; i >= 0; i -= 1) if (broken[i].dir === u.dir) broken.splice(i, 1);
        if (current.source !== "user") broken.push({ dir: u.dir, source: "user", free: true, id, error: `id「${id}」和已经装好的「${current.label}」一样，换一个 id` });
        continue;
      }
      if (current !== undefined && stamps.get(id) === u.fingerprint) continue;
      const pack = freeOf(readPack(u.dir, "user"), true);
      stamps.set(id, u.fingerprint);
      changed.push(id);
      // 「工作台」页和种类表里的「坏了」跟着换：这个文件夹以前的记录去掉，这次坏了再记上。
      for (let i = broken.length - 1; i >= 0; i -= 1) if (broken[i].dir === u.dir) broken.splice(i, 1);
      if (pack.error) {
        broken.push({ ...pack, free: true });
        packs.delete(id);
        skills.delete(id);
        log(`${u.dir}: ${pack.error}`);
        continue;
      }
      packs.set(id, pack);
      const skill = packSkill(pack);
      if (skill !== null) skills.set(id, skill);
      else skills.delete(id);
    }
    return changed;
  };
  /** 卸载：从注册表拿掉（kind 请 Studio 空闲时退出）。 */
  registry.remove = (id) => {
    const pack = packs.get(id);
    if (pack === undefined || (pack.source !== "cloud" && pack.source !== "user")) return false;
    kinds.get(id)?.dispose?.();
    packs.delete(id);
    kinds.delete(id);
    skills.delete(id);
    return true;
  };
  return registry;
}

/** 一个已装的云端版本的清单（读不到回 null）。 */
function installedPack(store, id, version) {
  const pack = readPack(join(store.packsDir, id, version), "cloud");
  return pack.error ? null : pack;
}

/**
 * 要留着的依赖版本：已装工作台当前版本声明的 + 这次运行中加载着的包声明的（更新下好了、还没重启时，旧版本还在用旧依赖）。
 * 上一个版本（回退用）的依赖不留：真退回去时再下。
 */
export function depsToKeep(registry, store) {
  const keep = new Set();
  for (const pack of registry.packs.values()) for (const key of depKeys(pack.requires)) keep.add(key);
  for (const [id, record] of Object.entries(store?.installed() ?? {})) {
    const pack = typeof record?.version === "string" ? installedPack(store, id, record.version) : null;
    for (const key of depKeys(pack?.requires)) keep.add(key);
  }
  return keep;
}

/** 清掉不用的依赖版本（启动后一会儿、卸载后）。 */
export function pruneDeps(registry, store, log = () => {}) {
  try {
    return pruneRuntime({ runtime: registry.runtime, keep: depsToKeep(registry, store), busy: registry.deps.busy(), log });
  } catch (error) {
    log(`prune: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

/**
 * 后台更新下好了新版本的工作台包：顺便把新版本要的依赖也下好（另开一个安装器：现在这个按依赖名登记着正在用的版本，
 * 不能换）。这次运行中加载着的包也要的版本跳过（归现在那个安装器管，两个同时写一个 .part 会坏）。
 * 这样重启后第一次打开不用等下载。失败不要紧：打开时会再装。
 */
export async function prefetchDeps(registry, store, ids, { log = () => {}, create = createDeps } = {}) {
  const live = new Set([...registry.packs.values()].flatMap((p) => depKeys(p.requires)));
  for (const id of ids) {
    const record = store.installed()[id];
    const pack = record ? installedPack(store, id, record.version) : null;
    if (pack === null) continue;
    const mine = (pack.requires ?? []).filter((r) => r?.from === undefined && !live.has(`${r.id}/${r.version}`));
    if (mine.length === 0) continue;
    const fetcher = create({ runtime: registry.runtime, log: (message) => log(`prefetch: ${message}`) });
    fetcher.add(mine);
    for (const r of mine) {
      if (!fetcher.available(r.id)) continue;
      try {
        await fetcher.ready(r.id);
      } catch (error) {
        log(`prefetch ${r.id} ${r.version}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    fetcher.dispose();
  }
}

/**
 * 一个包自己的工具（kind.tools）：用户自己做的包不给（工具能以用户身份做事，设计稿手机工作台「待定 3」）；不是数组、
 * 没名字的跳过。
 */
export function packTools(registry, pack) {
  if (pack.source === "user") return [];
  const list = registry.kinds.get(pack.id)?.tools;
  return Array.isArray(list) ? list.filter((tool) => typeof tool?.name === "string" && typeof tool.execute === "function") : [];
}

/** 只留运行环境装好了的种类（kind.status().ok 不是 false）：给 Bot 的工具和技能只看这些。 */
export function usableRegistry(registry, isDisabled = () => false) {
  // 用户在「工作台」页关掉的（lib/toggles.js）也不算能用：不注册工具、技能，打不开
  return { ...registry, packs: new Map([...registry.packs].filter(([id]) => registry.kinds.get(id)?.status?.().ok !== false && !isDisabled(id))) };
}

// 包和 kind 在插件加载时读一次（kind.js 是 ESM，要 await import）；运行中从云端装的 registry.add 加进来，更新和用户改的包要重启。
const storeLog = (message) => console.error(`qiao-workbench: store: ${message}`);
const store = createStore({ root: workbenchRoot(), publicKeys: trustedKeys(), log: storeLog });
// 上次运行留下的运行副本：先清掉（不在运行的进程的）。
try {
  store.run.sweep();
} catch {}
// 内置示例（记账、待办、客户跟进、看板）：第一次启动时放进「自己做的工作台」，每个只放一次（lib/examples.js）。
// node --test 里不放（测试自己的临时目录里不该多出工作台），QIAO_WORKBENCH_EXAMPLES=1 时照放（dsh-compat 的启动测试要用记账）。
if ((process.env.NODE_TEST_CONTEXT === undefined || process.env.QIAO_WORKBENCH_EXAMPLES === "1") && process.env.QIAO_WORKBENCH_NO_EXAMPLES !== "1") {
  try {
    const editsFile = join(workbenchRoot(), "edits", "edits.json");
    const editing = (id) => {
      try {
        return JSON.parse(readFileSync(editsFile, "utf8"))?.[id]?.at != null;
      } catch {
        return false;
      }
    };
    const added = seedExamples({ sources: exampleSources(PLUGIN_DIR), userDir: store.userDir, stateFile: join(workbenchRoot(), "examples.json"), history: exampleHistory(PLUGIN_DIR), isEditing: editing, log: (message) => console.error(`qiao-workbench: ${message}`) });
    if (added.length > 0) console.error(`qiao-workbench: 放进了示例 ${added.join("、")}`);
  } catch (error) {
    console.error(`qiao-workbench: 示例没放进去：${error instanceof Error ? error.message : String(error)}`);
  }
}
const registry = await loadRegistry({ store, log: (message) => console.error(`qiao-workbench: ${message}`) });

/** 附给 Agent 的一条折叠的上下文（同 dsh-qiao-doccheck 的宿主消息：dsh-llm createUserMessage 的形状）。 */
export function selectionMessage(text) {
  const freeze = (value) => {
    if (value !== null && typeof value === "object") {
      for (const item of Object.values(value)) freeze(item);
      Object.freeze(value);
    }
    return value;
  };
  return freeze({ role: "user", content: [{ type: "text", text }], source: { kind: "qiao-workbench-selection", form: "snapshot", sections: [{ name: "qiao-workbench-selection", text }] }, id: randomUUID() });
}

/** 框架自己的工具名：页面工具不能用。 */
const RESERVED_TOOLS = new Set(["workbench_open", "workbench_inspect", "workbench_install", MAKE_TOOL]);

export function apply(ctx) {
  // 工作台页面看 Bot / Agent 在不在忙（lib/activity.js）：每走一步、每次停下都记一下（只看，不改结果）。
  const chatKeyOf = (id) => globalThis[Symbol.for("qiao.bot")]?.chatKeyOf?.(id);
  const activity = createActivity({ chatKeyOf });
  // 页面工具、页面里选中的内容（lib/pagetools.js）。
  const pageHub = createPageHub({ chatKeyOf });
  // 「工作台」页的开关、「Qiao 自带」标记（lib/toggles.js）
  const toggles = createToggles({ root: workbenchRoot() });
  // 左侧栏「工作台」页的「最近打开」（lib/recents.js）
  const recents = createRecents({ file: join(workbenchRoot(), "recent.json") });
  ctx.on("agent/pre-step", async (payload, next) => {
    const decision = await next();
    if (decision?.kind === "reject" || payload?.signal?.aborted) return decision;
    activity.step(payload?.agent?.id);
    // 一轮的第一步：用户在工作台里选中了什么，附一条折叠的上下文（用户说「这个」时 Agent 知道指什么；用户 12-11）。
    if (payload.step !== 1 || !Array.isArray(decision?.messages)) return decision;
    // 用户开着的工作台页面报错了：也附上（用户不用自己找日志发给 AI；用户 12-11）。
    const notes = [pageHub.selectionNoteFor(payload?.agent?.id), pageHub.errorNoteFor(payload?.agent?.id)].filter((n) => n !== null);
    return notes.length === 0 ? decision : { ...decision, messages: [...decision.messages, ...notes.map(selectionMessage)] };
  });
  ctx.on("agent/turn-stopping", async (payload) => {
    activity.stop(payload?.agent?.id);
  });
  ctx.on("agent/disposed", ({ agent } = {}) => {
    activity.drop(agent?.id);
  });
  const warn = (message) => ctx.logger?.warn?.(`qiao-workbench: ${message}`);
  hostCtx = ctx;
  ctx.effect(() => () => {
    if (hostCtx === ctx) hostCtx = null;
  }, "qiao-workbench: host");
  // 对外动作的批准（lib/grants.js）：工作台确认卡上确认过的一批发布，dsh-qiao-browser 的 confirmPublish 来问。
  const grants = createGrants({ ownerOf: (sessionId) => hostApi().ownerOf(sessionId) });
  ctx.effect(() => {
    const key = Symbol.for("qiao.outwardGrants");
    globalThis[key] = grants;
    return () => {
      if (globalThis[key] === grants) delete globalThis[key];
    };
  }, "qiao-workbench: outward grants");
  /** 不分项目的工作台（project: false）的共用文件夹在这下面。 */
  // 不分项目的工作台的共用文件夹：按工作区（团队）分，放在这个工作区自己的 DSH_HOME 下（用户 12-11：放在全机共用的
  // workbench/shared 里，切换工作区、换账号都看到同一份）。工作台本身（user/、云端装的）还是全机共用一份。
  const sharedBase = join(dshHome(), "qiao-workbench-shared");
  // 0.2.7 放在全机共用的 workbench/shared/<id> 的数据不自动搬：好几个工作区同时起、抢着搬，会落到别的团队（12-11 实测）。
  // 旧文件夹原样留着（数据不丢）。
  for (const broken of registry.broken) warn(`${broken.dir}: ${broken.error}`);

  // kind 准备环境（剪辑：OPENFILM_* 和 PATH 上的 openfilm），定时回收闲着的 Studio，卸载时请它退出。
  for (const kind of registry.kinds.values()) kind.setup?.();
  ctx.effect(() => {
    const timer = setInterval(() => {
      for (const kind of registry.kinds.values()) void Promise.resolve(kind.tick?.()).catch(() => {});
    }, TICK_MS);
    timer.unref?.();
    return () => {
      clearInterval(timer);
      for (const kind of registry.kinds.values()) kind.dispose?.();
      registry.deps?.dispose?.();
    };
  }, "qiao-workbench: kinds");

  ctx.effect(() => {
    const run = () =>
      void store
        .autoUpdate()
        .then(async (ids) => {
          if (ids.length === 0) return;
          warn(`updated (applies after restart): ${ids.join(", ")}`);
          await prefetchDeps(registry, store, ids, { log: warn });
        })
        .catch(() => {});
    const first = setTimeout(run, UPDATE_FIRST_MS);
    const timer = setInterval(run, UPDATE_EVERY_MS);
    first.unref?.();
    timer.unref?.();
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, "qiao-workbench: updates");
  ctx.effect(() => {
    const timer = setTimeout(() => pruneDeps(registry, store, warn), PRUNE_AFTER_MS);
    timer.unref?.();
    return () => clearTimeout(timer);
  }, "qiao-workbench: prune deps");

  /**
   * 自己做的工作台（user/）边改边看（用户 12-11）：文件变了重读不用信任的那些（registry.reloadUser），重新登记工具和技能，
   * 版本号加一。页面轮询 GET changes：种类表重拉、开着的界面重新载入。fs.watch 之外每 20 秒兜底扫一次。
   */
  let userVersion = 0;
  // 推给页面（lib/push.js）：版本号一变、有页面工具的调用没人领，就告诉开着的页面，页面不再轮询。
  const push = createPush({ hello: () => ({ version: userVersion }) });
  const bumpVersion = () => {
    userVersion += 1;
    push.publish("changes", { version: userVersion });
  };
  ctx.effect(() => {
    const off = pageHub.watch(() => push.publish("orphans", {}));
    return () => {
      off();
      push.close();
    };
  }, "qiao-workbench: push");
  const reloadUser = () => {
    let changed;
    try {
      changed = registry.reloadUser(store.freeUser());
    } catch (error) {
      warn(`user workbenches: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (changed.length > 0) {
      for (const id of changed) {
        off(live.skillOffs.get(id));
        live.skillOffs.delete(id);
      }
      bumpVersion();
      sync();
    }
    ensureEnabled();
    for (const [id, info] of [...botEditsWaiting]) if (registry.packs.get(id)?.source === "user") void startBotEdit(id, info);
  };

  /**
   * Bot 做的工作台（§16，lib/make.js）：记在 made.json。包加载上以后给做它的 Bot 打开（只一次：之后用户在「助手和设置」
   * 里关掉就关掉了）。文件夹换过（inode 对不上）的不算。这个工作区里没有这个 Bot（别的工作区做的）就先不动。
   */
  const made = createMade(join(workbenchRoot(), "made.json"));
  // Bot 改过的、用户点名的别人的包（复审 12-12）：和 Bot 做的一样不给「信任」。
  const edited = createMade(join(workbenchRoot(), "bot-edited.json"));
  const editedByBot = (id) => {
    const record = edited.get(id);
    return record !== null && record.ino != null && record.ino === madeIno(join(store.userDir, id));
  };
  const enabling = new Set();
  const ensureEnabled = () => {
    const rt = botRuntime();
    if (typeof rt?.setPluginSettings !== "function") return;
    for (const record of made.all()) {
      if (record.enabled === true || enabling.has(record.id)) continue;
      const pack = registry.packs.get(record.id);
      if (pack?.source !== "user" || pack.free !== true || rt.botNameOf?.(record.botId) == null) continue;
      if (record.ino != null && record.ino !== madeIno(pack.dir)) continue;
      enabling.add(record.id);
      void enableForBot(record.botId, record.id, rt)
        .then(() => made.update(record.id, { enabled: true }))
        .catch((error) => warn(`enable ${record.id} for its Bot: ${error instanceof Error ? error.message : String(error)}`))
        .finally(() => enabling.delete(record.id));
    }
  };
  /**
   * Bot 做、改工作台（设计稿 §16 第 5 条）：留快照，编辑绑在这个 Bot 的聊天上（私聊「bot:<id>」、群里的座位「room:<id>」），
   * 给它打开这个工作台（用户明说了要它改），右栏打开最近的项目（没有就建「我的<工作台>」）。不出编辑栏（只有用户点「编辑」
   * 才出），这一轮回完自动结束（下面的「finish AI edits」）。新做的等清单写好、包加载上了再进（没有东西可留快照）。
   */
  const edits = createEdits({ root: join(workbenchRoot(), "edits"), userDir: store.userDir });
  const chatOfSession = (sessionId) => {
    try {
      const key = botRuntime()?.chatKeyOf?.(sessionId);
      return typeof key === "string" && key !== "" ? key : null;
    } catch {
      return null;
    }
  };
  const botEditsWaiting = new Map();
  const startBotEdit = async (id, info) => {
    const pack = registry.packs.get(id);
    if (pack?.source !== "user" || pack.free !== true) {
      botEditsWaiting.delete(id);
      botEditsWaiting.set(id, info);
      while (botEditsWaiting.size > 50) botEditsWaiting.delete(botEditsWaiting.keys().next().value);
      return;
    }
    botEditsWaiting.delete(id);
    try {
      edits.start(id, { chat: info.chat });
    } catch (error) {
      warn(`edit ${id} for its Bot: ${error instanceof Error ? error.message : String(error)}`);
      // 没留成快照（太大、别处在改）：不让 Bot 在没有快照的情况下写，写窗口收回（复审 12-12）。
      closeWindows(id);
      return;
    }
    bumpVersion();
    try {
      if (!kindsOf(info.botId).includes(id)) {
        await enableForBot(info.botId, id);
        const record = madeBy(id, info.botId);
        if (record !== null) made.update(id, { enabled: true });
        // 不是它做的：只为这次改才打开，编辑结束时收回（复审 12-12 二，用户定）。
        else if (editedByBot(id)) edited.update(id, { enabledFor: info.botId });
      }
      const cwd = info.cwd ?? workDirOf(info.botId);
      const fresh = pack.project !== false && cwd ? listProjects(projectsRoot(cwd, pack)).length === 0 : false;
      const { name, folder } = resolveProject({ cwd, pack, project: fresh ? firstName(pack) || undefined : undefined, sharedBase });
      const roomId = roomIdOf(info.sessionId);
      botEvents.push({ botId: info.botId, kind: id, folder, name, ...(roomId !== undefined ? { roomId } : {}) });
    } catch (error) {
      warn(`open ${id} for its Bot: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  /** 别人（Agent、别的聊天）正在改这个工作台。 */
  // 没有聊天键的 Bot 会话（任务、看板、早先的一段）：别人在改的一律不能动（复审 12-12 二）。
  const editingElsewhere = (id, sessionId) => {
    // 别的聊天的编辑还在等工作台加载上：也算别处在改（不然后来的顶掉它，复审 12-12）。
    const waiting = botEditsWaiting.get(id);
    if (waiting !== undefined && waiting.chat !== chatOfSession(sessionId)) return true;
    return editBlocked(edits.ownerOf(id), chatOfSession(sessionId));
  };
  // Bot 的写窗口（allowWriteFolder 回的关闭函数），按工作台 id 记：这个工作台的编辑结束时都关上、停掉窗口里起的任务。
  const windows = new Map();
  const closeWindows = (id) => {
    for (const close of (windows.get(id) ?? new Map()).keys()) {
      try {
        close();
      } catch {}
    }
    windows.delete(id);
  };
  /** 记录改不上时多试几次（made.json 被别的进程锁着）。 */
  const retry = (fn) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        fn();
        return true;
      } catch (error) {
        warn(`made.json: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return false;
  };
  // 这个会话这次在做 / 改的工作台（workbench_inspect 给 Bot 只查这些和它自己做的）。
  const makingIn = new Map();
  /** made.json 记着这个 Bot 做了 id，而且还是那个文件夹（inode 对得上；每次现读）。 */
  const madeBy = (id, botId) => {
    const record = made.get(id);
    return record !== null && (botId === undefined || record.botId === botId) && record.ino != null && record.ino === madeIno(join(store.userDir, id)) ? record : null;
  };
  const mayInspect = (botId, sessionId, id) => madeBy(id, botId) !== null || makingIn.get(sessionId)?.has(id) === true;
  // 「工作台」页开关了一个工作台：重注册工具、技能，页面重拉种类表
  const onToggled = () => {
    bumpVersion();
    sync();
  };
  const changes = () => ({ version: userVersion, stamps: Object.fromEntries([...registry.stamps].map(([id, fp]) => [id, String(fp).slice(0, 12)])) });
  ctx.effect(() => {
    let timer = null;
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(reloadUser, USER_DEBOUNCE_MS);
      timer.unref?.();
    };
    let watcher = null;
    try {
      mkdirSync(store.userDir, { recursive: true });
      watcher = watchFs(store.userDir, { recursive: true }, (_event, filename) => {
        // 只看工作台包里的变化：项目文件夹（「创建工作台」的会话就在 user/ 里，编辑时自动建的项目在 user/<folder>/ 下）不管。
        const first = typeof filename === "string" ? filename.split(/[\\/]/)[0] : "";
        if (first === "" || registry.stamps.has(first) || store.isUserPack(first)) soon();
      });
      watcher.on?.("error", () => {});
    } catch (error) {
      warn(`watch ${store.userDir}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const scan = setInterval(reloadUser, USER_SCAN_MS);
    scan.unref?.();
    return () => {
      clearTimeout(timer);
      clearInterval(scan);
      try {
        watcher?.close();
      } catch {}
    };
  }, "qiao-workbench: user workbenches");

  const skillOf = (pack) => registry.skills.get(pack.id)?.name ?? null;
  // Bot 模式：Bot 只能开设置里打开了的工作台；打开后记下来，Bot 页的顶栏按钮来取、打开右栏。
  const botEvents = createBotEvents();
  const bot = { botIdOf, kindsOf, workDirOf, loadToolGroups, roomIdOf, onOpen: (event) => botEvents.push(event) };

  /**
   * 按注册表现在的样子登记工具、技能、Bot 的开关。启动时一次；运行中装上 / 卸载一个工作台后再来一次。
   * 运行环境没装好的种类（kind.status().ok === false）：不给 Bot 工具和技能，免得一用就报错。
   */
  const live = { tools: null, skills: null, toolOff: null, openUsable: null, installOff: null, makeOff: null, inspectOff: null, gateOff: null, skillOffs: new Map(), warned: new Set(), packToolOffs: new Map(), packToolNames: new Map(), pageToolOffs: new Map() };
  // 「工作台」页的列表（安装工具和安装卡也用它）。和接口的 storeView 一样合上注册表里加载着的。
  const catalogItems = () => {
    const loaded = new Map([...registry.packs.values()].map((p) => [p.id, { version: p.version ?? null, label: p.label, icon: p.icon ?? null, pitch: p.pitch ?? null, source: p.source }]));
    return store.overview({ loaded }).items.map((i) => ({ ...i, source: loaded.get(i.id)?.source ?? (i.installed ? "cloud" : null) }));
  };
  // 安装卡：用户点「安装」后装（没装才装）、加载，Bot 的会话再替它打开这个工作台。
  const desk = createInstallDesk({
    install: async (id) => {
      if (registry.packs.has(id)) return;
      await onInstalled(await store.install(id));
    },
    enable: (botId, id) => {
      if (registry.packs.get(id)?.source === "bundled") throw new Error("这个工作台不能给助理用");
      return enableForBot(botId, id);
    },
    describe: (id) => {
      const item = catalogItems().find((i) => i.id === id);
      return item ? { label: item.label, pitch: item.pitch, size: (item.size ?? 0) + (item.download?.required ?? 0) + (item.download?.background ?? 0) } : null;
    },
  });
  // 不用先打开就能写的页面工具（不分项目的工作台：记账、待办……，页面由 Qiao 在后台开）：快捷输入的会话只给这些
  // （dsh-qiao-desktop 的 lib/quick-tools.js 每轮开始时来取；分项目的要先 workbench_open，那里用户看不到页面）。
  const directTools = () => [...live.pageToolOffs].flatMap(([id, entry]) => (live.openUsable?.packs.get(id)?.project === false ? entry.registered : []));
  globalThis[Symbol.for("qiao.workbench.directTools")] = directTools;
  const off = (fn) => {
    try {
      if (typeof fn === "function") fn();
    } catch {}
  };
  function sync() {
    const usable = usableRegistry(registry, toggles.isDisabled);
    for (const id of registry.packs.keys()) {
      if (!usable.packs.has(id) && !live.warned.has(id)) {
        live.warned.add(id);
        warn(`${id}: ${registry.kinds.get(id)?.status?.().reason ?? "not ready"}`);
      }
    }
    // 没开工作台的 Bot：工具和这些工作台的技能都看不到（提示词里没有任何工作台的内容）。
    off(live.gateOff);
    const skillGates = [...usable.packs.keys()].map((kind) => ({ skill: registry.skills.get(kind)?.name, kind })).filter((g) => g.skill);
    live.gateOff = installToolGate({ tool: "workbench_open", skills: skillGates, usable: usable.packs });
    if (live.tools !== null) {
      // workbench_install：一直在（Bot 那边在按需加载的分组里，没用到时看不到；Agent 模式直接有）。
      if (live.installOff === null) {
        const tool = createInstallTool({ catalog: catalogItems, refresh: () => store.refresh(), registry, desk, bot });
        try {
          live.installOff = live.tools.register(tool) ?? (() => {});
        } catch (error) {
          warn(`register ${tool.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      // workbench_make（§16）：Bot 做、改用户自己的工作台。在 qiao-bot 的按需工具组 workbench-make 里，Agent 模式没有。
      if (live.makeOff === null) {
        const tool = createMakeTool({
          userDir: store.userDir,
          made,
          taken: (id) => {
            const pack = registry.packs.get(id);
            if (pack !== undefined && pack.source !== "user") return pack.label ?? id;
            const item = catalogItems().find((i) => i.id === id && i.source !== "user");
            return item ? item.label ?? id : null;
          },
          loaded: (id) => {
            const pack = registry.packs.get(id);
            return pack === undefined ? null : { label: pack.label, source: pack.source, free: pack.free === true, dir: pack.dir };
          },
          // 单独跑 dsh（没有 Qiao 给的工作台目录）：user/ 在 DSH_HOME 里，宿主不给 Bot 写。
          available: () => typeof process.env.QIAO_WORKBENCH_DIR === "string" && process.env.QIAO_WORKBENCH_DIR !== "",
          editingElsewhere,
          edited,
          // 用户跟 Bot 说「撤销」（用户 12-12：不放撤销按钮）：这个聊天正在改的撤这一轮，改完了的撤上一次（lib/edits.js 留着的快照）。
          onUndo: ({ id, sessionId, label }) => {
            const chat = chatOfSession(sessionId);
            const owner = edits.ownerOf(id);
            const waiting = botEditsWaiting.get(id);
            // 别的会话（任务、看板、别的聊天）正拿着这个工作台的写窗口：换文件夹会冲掉它正在写的（复审 12-12）。
            // 已经失效的写窗口（请求换了、过了 3 小时）不算：问 qiao-bot 这个会话现在还能不能写这个文件夹（复审 12-12）。
            const real = (p) => {
              try {
                return realpathSync(p);
              } catch {
                return p;
              }
            };
            const packReal = real(join(store.userDir, id));
            const stillOpen = (sid) => {
              const folders = botRuntime()?.writeFoldersOf?.(sid);
              return !Array.isArray(folders) || folders.some((d) => real(d) === packReal);
            };
            const others = [...(windows.get(id) ?? new Map()).values()].some((sid) => sid !== sessionId && chatOfSession(sid) !== chat && stillOpen(sid));
            const busyText = { text: `「${label}」正在别处编辑（Agent 会话、别的聊天或任务），现在撤销不了。`, refused: true };
            if (chat === null || others) return busyText;
            try {
              if (owner !== undefined) {
                if (owner !== chat) return busyText;
                if (hasCode(join(workbenchRoot(), "edits", "snapshots", id))) return { text: `「${label}」改之前的样子里带 kind.js（会在用户电脑上跑程序），Bot 不能换回去。请用户在 Agent 模式里处理。`, refused: true };
                afterFinish(id, () => edits.finish(id, { keep: false, chat }));
              } else {
                if (waiting !== undefined && waiting.chat !== chat) return busyText;
                // 只撤这个聊天自己上一次的改动：上一次是 Agent 或别的聊天改的，这里不撤（复审 12-12）。
                const last = edits.undos()[id];
                if (last === undefined) return { text: `「${label}」没有能撤销的改动（Qiao 只留最近一次的）。照这句告诉用户。`, refused: true };
                if (last.chat !== chat) return { text: `「${label}」上一次是在别处改的（Agent 或别的聊天），这里撤销不了；请用户到改它的地方说。`, refused: true };
                if (hasCode(join(workbenchRoot(), "edits", "snapshots", id))) return { text: `「${label}」改之前的样子里带 kind.js（会在用户电脑上跑程序），Bot 不能换回去。请用户在 Agent 模式里处理。`, refused: true };
                botEditsWaiting.delete(id);
                closeWindows(id);
                afterFinish(id, () => edits.undo(id));
              }
            } catch (error) {
              return { text: `「${label}」没撤销成：${error instanceof Error ? error.message : String(error)}。照这句告诉用户。`, refused: true };
            }
            bumpVersion();
            reloadUser();
            return { text: `已撤销「${label}」上一次的改动，换回了改之前的样子；用户在右栏能看到。不要再自己改文件。` };
          },
          onMade: ({ id, sessionId, botId, cwd, close }) => {
            // 关闭函数 → 开它的会话（撤销时看是不是只有自己拿着写窗口，复审 12-12）。
            const list = windows.get(id) ?? new Map();
            list.set(close, sessionId);
            windows.set(id, list);
            const ids = makingIn.get(sessionId) ?? new Set();
            ids.add(id);
            makingIn.delete(sessionId);
            makingIn.set(sessionId, ids);
            while (makingIn.size > 200) makingIn.delete(makingIn.keys().next().value);
            reloadUser();
            const chat = chatOfSession(sessionId);
            if (chat !== null) void startBotEdit(id, { botId, sessionId, cwd, chat });
          },
        });
        try {
          live.makeOff = live.tools.register(tool) ?? (() => {});
        } catch (error) {
          live.makeOff = null;
          warn(`register ${tool.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      // 包自己的工具：能用的包注册上，各带一个 Bot 开关（只有开了这个工作台的 Bot 看得到）；不能用了、卸载了就撤掉。
      for (const [id, offs] of live.packToolOffs) {
        if (usable.packs.has(id)) continue;
        for (const fn of offs) off(fn);
        live.packToolOffs.delete(id);
        live.packToolNames.delete(id);
      }
      for (const pack of usable.packs.values()) {
        if (live.packToolOffs.has(pack.id)) continue;
        const offs = [];
        const names = [];
        for (const tool of packTools(registry, pack)) {
          try {
            offs.push(live.tools.register(tool));
            names.push(tool.name);
            offs.push(installToolGate({ tool: tool.name, usable: new Map([[pack.id, pack]]) }));
          } catch (error) {
            warn(`register ${pack.id}/${tool.name}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (offs.length > 0) live.packToolOffs.set(pack.id, offs);
        if (names.length > 0) live.packToolNames.set(pack.id, names);
      }
      // 用户自己做的工作台的页面工具（清单 tools，在开着的页面里跑）：清单改了就重注册。
      for (const [id, entry] of live.pageToolOffs) {
        const pack = usable.packs.get(id);
        if (pack !== undefined && pack.source === "user" && entry.sig === JSON.stringify(pack.tools ?? {})) continue;
        for (const fn of entry.offs) off(fn);
        live.pageToolOffs.delete(id);
      }
      for (const pack of usable.packs.values()) {
        if (pack.source !== "user" || live.pageToolOffs.has(pack.id) || Object.keys(pack.tools ?? {}).length === 0) continue;
        const offs = [];
        const names = [];
        const registered = [];
        for (const [name, spec] of Object.entries(pack.tools)) {
          const tool = createPageTool({ pack, name, spec, hub: pageHub });
          // 不能顶掉框架自己的工具（id 叫 workbench、工具叫 open → workbench_open），也不和别的工作台的页面工具撞名（审查 12-11）
          const taken = [...live.pageToolOffs.values()].some((e) => e.names?.includes(tool.name));
          if (RESERVED_TOOLS.has(tool.name) || tool.name.startsWith("workbench_") || taken) {
            warn(`${pack.id}: 页面工具 ${tool.name} 和已有的工具重名，没注册`);
            continue;
          }
          names.push(tool.name);
          try {
            offs.push(live.tools.register(tool));
            registered.push(tool.name);
            offs.push(installToolGate({ tool: tool.name, usable: new Map([[pack.id, pack]]) }));
          } catch (error) {
            warn(`register ${pack.id}/${tool.name}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        live.pageToolOffs.set(pack.id, { sig: JSON.stringify(pack.tools), offs, names, registered });
      }
      // workbench_open 只注册一次（说明里不带名单，lib/tool.js）：dsh 一步开始时定下能用的工具，执行时要求还是同一份注册，
      // 重注册的话正好落在一步里的调用会报 unknown tool（12-12 Bot 边写边重载、12-16 删了一个工作台）。执行时读 live.openUsable。
      live.openUsable = usable;
      // workbench_inspect：调试自己做的工作台（只注册一次，工作台列表每次现取）。
      // Bot 只在加载了 workbench-make 组时看得到（下面的 installGroupGates），也只能查它自己做的、这次在改的（§16）。
      if (live.inspectOff === null) {
        try {
          const inspect = createInspectTool({ registryOf: () => new Map([...usableRegistry(registry, toggles.isDisabled).packs].filter(([, p]) => p.source !== "bundled")), hub: pageHub });
          const offTool = live.tools.register({ ...inspect, execute: async (args, exec) => {
            const sessionId = exec?.agent?.session?.id ?? exec?.agent?.id;
            const botId = botIdOf(sessionId);
            if (botId !== null && !mayInspect(botId, sessionId, args?.kind)) throw new Error("只能检查你自己做的工作台，或这次用 workbench_make 在改的那个");
            return inspect.execute(args, exec);
          } });
          live.inspectOff = () => {
            off(offTool);
          };
        } catch (error) {
          live.inspectOff = null;
          warn(`register workbench_inspect: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      // 一个工作台都没有也注册（Agent 才看得到；Bot 由开关挡着）：第一次做工作台时 Agent 要用它打开刚写好的（12-11 试做时报 unknown tool）。
      if (live.toolOff === null) {
        // 执行时读最新的名单（live.openUsable），名单没变就不用重注册。
        const current = { get packs() { return live.openUsable.packs; }, get kinds() { return live.openUsable.kinds; } };
        const opened = createTool({ registry: current, skillOf, bot, sharedBase });
        // 记下这个会话打开的项目：Agent 之后调页面工具、页面却没开着时，后台打开它（pageHub.orphans）。
        const tool = { ...opened, execute: async (args, exec) => {
          const sessionId = exec?.agent?.session?.id ?? exec?.agent?.id;
          let value;
          try {
            value = await opened.execute(args, exec);
          } catch (error) {
            // Bot 刚做好的工作台（§16）：还没给它打开就先打开再试一次；没加载上就说为什么（比如写了 kind.js）。
            const botId = botIdOf(sessionId);
            const record = botId === null ? null : madeBy(args?.kind, botId);
            if (record === null) throw error;
            const pack = registry.packs.get(args.kind);
            // 只在还没给它打开过时打开（用户在「助手和设置」里关掉的不再打开）。
            if (pack?.source === "user" && pack.free === true && record.enabled !== true && !kindsOf(botId).includes(pack.id)) {
              await enableForBot(botId, pack.id);
              made.update(pack.id, { enabled: true });
              value = await createTool({ registry: usableRegistry(registry, toggles.isDisabled), skillOf, bot, sharedBase }).execute(args, exec);
            } else {
              throw new Error(whyNotLoaded(store.userDir, args?.kind, registry.broken) ?? (error instanceof Error ? error.message : String(error)));
            }
          }
          pageHub.rememberProject(sessionId, value?.kind, value?.folder);
          return value;
        } };
        try {
          live.toolOff = live.tools.register(tool);
        } catch (error) {
          warn(`register ${tool.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    if (live.skills !== null) {
      // 每种工作台只有一份技能（kind 可以给它补内容，比如剪辑补上 OpenFilm 手册的路径）：技能列表里只占一行。
      for (const [id, offSkill] of live.skillOffs) {
        if (!usable.packs.has(id) || !registry.skills.has(id)) {
          off(offSkill);
          live.skillOffs.delete(id);
        }
      }
      for (const [id, skill] of registry.skills) {
        if (!usable.packs.has(id) || live.skillOffs.has(id)) continue;
        const full = registry.kinds.get(id)?.augmentSkill?.(skill) ?? skill;
        try {
          live.skillOffs.set(id, live.skills.register(full));
        } catch (error) {
          warn(`skill ${full.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  }
  ctx.effect(() => {
    sync();
    // 做工作台的工具和技能（§16）：只给加载了 workbench-make 组的 Bot 会话。
    const groupOff = installGroupGates({ group: MAKE_GROUP, tools: [MAKE_TOOL, "workbench_inspect"], skills: [CREATE_SKILL] });
    // Bot 主动提议做工作台（设计稿 §17）：qiao-bot 判的时候要对照的工作台（装好的、示例、自己做的、云端目录里的）。
    const catalogHook = (api) => api.setWorkbenchCatalog?.((botId) => suggestCatalog(botId));
    const pendingQueue = (globalThis[Symbol.for("qiao.bot.pending")] ??= []);
    pendingQueue.push(catalogHook);
    return () => {
      off(live.gateOff);
      live.gateOff = null;
      off(groupOff);
      const at = pendingQueue.indexOf(catalogHook);
      if (at !== -1) pendingQueue.splice(at, 1);
      botRuntime()?.setWorkbenchCatalog?.(null);
    };
  }, "qiao-workbench: bot gates");
  /** 给 §17 的判断：每种工作台一行（名字、一句话、字段线索、这个 Bot 开没开）。 */
  function suggestCatalog(botId) {
    const on = new Set(kindsOf(botId));
    const sourceOf = (p) => (p.source === "user" ? "自己做的" : p.source === "dev" ? "开发中" : "已装");
    const fieldsOf = (p) => [...(p.hints ?? []), ...(p.notes ?? [])].join("；").replace(/\s+/g, " ").slice(0, 300);
    const installed = [...registry.packs.values()].filter((p) => p.source !== "bundled").map((p) => ({ id: p.id, label: p.label, pitch: p.pitch ?? "", source: sourceOf(p), fields: fieldsOf(p), on: on.has(p.id) }));
    const have = new Set(installed.map((k) => k.id));
    const cloud = catalogItems().filter((i) => !have.has(i.id) && !i.needsNewerQiao).map((i) => ({ id: i.id, label: i.label, pitch: i.pitch ?? "", source: "云端，没装", on: false }));
    return [...installed, ...cloud];
  }
  ctx.inject(["tools"], (scope) => {
    live.tools = scope.tools;
    sync();
    scope.effect(() => () => {
      off(live.toolOff);
      off(live.installOff);
      off(live.makeOff);
      live.makeOff = null;
      off(live.inspectOff);
      live.inspectOff = null;
      for (const offs of live.packToolOffs.values()) for (const fn of offs) off(fn);
      live.packToolOffs.clear();
      for (const entry of live.pageToolOffs.values()) for (const fn of entry.offs) off(fn);
      live.pageToolOffs.clear();
      if (globalThis[Symbol.for("qiao.workbench.directTools")] === directTools) delete globalThis[Symbol.for("qiao.workbench.directTools")];
      live.toolOff = null;
      live.installOff = null;
      live.tools = null;
    }, "qiao-workbench: workbench_open");
  });
  ctx.inject(["skills"], (scope) => {
    live.skills = scope.skills;
    sync();
    // 「创建工作台」的技能：Agent 照着在 user/ 下写工作台包（路径在这里填进去，Agent 不用记）。
    try {
      const skill = createSkill(store.userDir);
      scope.effect(() => scope.skills.register(skill), "qiao-workbench: create-workbench skill");
    } catch (error) {
      warn(`skill ${CREATE_SKILL}: ${error instanceof Error ? error.message : String(error)}`);
    }
    scope.effect(() => () => {
      for (const offSkill of live.skillOffs.values()) off(offSkill);
      live.skillOffs.clear();
      live.skills = null;
    }, "qiao-workbench: skills");
  });

  /** 运行中装上了：加进注册表、重新登记，先在后台把 required 依赖下起来（打开时就快）。 */
  const onInstalled = async (result) => {
    // 只加载刚核对过的目录（store.verified）：不信 install 回的路径本身，装好到这里之间文件也可能被动过。
    const pack = await registry.add(store.verified(result.id));
    if (pack === null) return { applied: false };
    sync();
    void Promise.resolve(depsApi(registry.deps, pack).prepare()).catch(() => {});
    return { applied: true };
  };
  /** 用户信任了自己做的一个工作台：加载进来（同 id 已经有别的在用时，下次启动生效）。 */
  const onTrusted = async (dir) => {
    if (dir === null) return { applied: false };
    const pack = await registry.add(dir, "user");
    if (pack === null) return { applied: false };
    sync();
    return { applied: true };
  };
  const onUninstalled = (id) => {
    if (registry.remove(id)) sync();
    pruneDeps(registry, store, warn);
  };

  // 会话 id → 工作目录：页面从引导里新开的标签要列这个会话的项目。
  let sessionQuery = null;
  ctx.inject(["sessionQuery"], (scope) => {
    sessionQuery = scope.sessionQuery;
    scope.effect(() => () => {
      sessionQuery = null;
    }, "qiao-workbench: session query");
  });
  const cwdOf = async (sessionId) => {
    const records = (await sessionQuery?.listSessions?.()) ?? [];
    const header = records.find((record) => record?.header?.id === sessionId)?.header;
    return header?.cwd ?? null;
  };

  // 开发版调试菜单的两个动作（发布版不给）。
  const debug = process.env.QIAO_DEV_TOOLS === "1" ? {
    prune: () => pruneDeps(registry, store, warn),
    verify: () => {
      const { packs, broken } = store.loadable();
      return { ok: packs.map((p) => `${p.id}@${p.version}`), broken: broken.map((b) => `${b.id}：${b.error}`), user: store.userPacks().map((u) => `${u.id}：${u.trust}${u.error ? `（${u.error}）` : ""}`) };
    },
  } : null;
  /** 编辑结束（完成、撤销改动、撤销上次改动、AI 改完自动结束）之后的收尾。run 做真正的结束（lib/edits.js），回它的结果。 */
  const afterFinish = (id, run) => {
    // 放弃是把快照整个换回 user/<id>（新的文件夹）：Bot 做的记录跟着换成新文件夹，不然它就不算这个 Bot 的了。
    const before = madeBy(id);
    const touched = editedByBot(id);
    const out = run();
    botEditsWaiting.delete(id);
    if (before !== null && out?.restored) retry(() => made.update(id, { ino: madeIno(join(store.userDir, id)) }));
    if (touched && out?.restored) retry(() => edited.update(id, { ino: madeIno(join(store.userDir, id)) }));
    // 编辑结束了：Bot 的写窗口关上、窗口里起的任务停掉；只为这次改才给 Bot 打开的工作台收回。
    closeWindows(id);
    const lent = edited.get(id)?.enabledFor;
    if (typeof lent === "string" && madeBy(id, lent) === null) {
      void disableForBot(lent, id).then(() => retry(() => edited.update(id, { enabledFor: null })), (error) => warn(`disable ${id} for its Bot: ${error instanceof Error ? error.message : String(error)}`));
    }
    return out;
  };
  /**
   * AI 自己开始的编辑（Bot 用 workbench_make，不是用户点的「编辑」）：那个聊天停下了（这一轮回完、在等用户）就自动结束，
   * 改动留下（真改了东西的留着快照：用户跟 Bot 说「撤销」时换回去）。没有编辑栏，用户不用管什么模式（用户 12-12）。
   */
  // 安静多久才算这一轮真回完：停下时 qiao-bot 的检查（自查、说了没做）会再调一次模型，可能把这一轮推回去接着做（复审 12-12）。
  const AI_EDIT_QUIET_MS = 30e3;
  // 这次启动里第一次看到这个编辑的时间：重启后会话的忙闲从零记起，从这里起算安静，别一启动就把还在做的收掉。
  const editSeen = new Map();
  ctx.effect(() => {
    const timer = setInterval(() => {
      let list;
      try {
        list = edits.list();
      } catch {
        return;
      }
      // 编辑还在等工作台加载上（清单坏了、没写好）、Bot 却拿着写窗口：那个聊天安静够久也收回，不然撤销一直被挡着。
      for (const [id, info] of [...botEditsWaiting]) {
        if (id in list || typeof info?.chat !== "string") continue;
        const key = `wait:${id}`;
        if (!editSeen.has(key)) editSeen.set(key, Date.now());
        if (activity.state({ chat: info.chat }).busy) continue;
        if (Date.now() - Math.max(editSeen.get(key), activity.lastAt({ chat: info.chat })) < AI_EDIT_QUIET_MS) continue;
        botEditsWaiting.delete(id);
        closeWindows(id);
      }
      for (const id of [...editSeen.keys()]) if (!(id in list) && !(id.startsWith("wait:") && botEditsWaiting.has(id.slice(5)))) editSeen.delete(id);
      for (const [id, e] of Object.entries(list)) {
        if (e.manual === true || typeof e.chat !== "string") continue;
        if (!editSeen.has(id)) editSeen.set(id, Date.now());
        if (activity.state({ chat: e.chat }).busy) continue;
        if (Date.now() - Math.max(editSeen.get(id), activity.lastAt({ chat: e.chat })) < AI_EDIT_QUIET_MS) continue;
        try {
          afterFinish(id, () => edits.finish(id, { keep: true, chat: e.chat }));
          bumpVersion();
        } catch (error) {
          warn(`finish ${id}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }, 2e3);
    timer.unref?.();
    return () => clearInterval(timer);
  }, "qiao-workbench: finish AI edits");
  ctx.inject(["webServer", "connection"], (scope) => {
    const handler = createRoutes({ reject: (req) => requestRejection(scope.connection, req), registry, cwdOf, sharedBase, botDirOf: workDirOf, botRoomsOf: roomDirsOf, botEvents, store, onInstalled, onUninstalled, onTrusted, onUserChanged: reloadUser, changes, qiaoUi: qiaoUiDir(), desk, debug, grants, activity, pageHub, toggles, recents, onToggled, edits, botMade: (id) => made.get(id) !== null || edited.get(id) !== null, onEditFinish: afterFinish, push, suggestions: { get: (bot) => botRuntime()?.workbenchSuggestion?.(bot) ?? null, answer: async (bot, answer) => (await botRuntime()?.answerWorkbenchSuggestion?.(bot, answer)) === true } });
    scope.effect(() => scope.webServer.register({ kind: "prefix", path: PREFIX, auth: routeAuth, handler }), `qiao-workbench: ${PREFIX}`);
    // 沙箱页面的子资源带跨站标记，dsh 的来源检查连免登录路由也拦：ui/<token>/… 先在这里判（lib/routes.js uiAuthorize）。
    if (typeof scope.connection?.isTrustedRequest === "function") scope.on("webserver/authorize", uiAuthorize((facts) => scope.connection.isTrustedRequest(facts)), { prepend: true });
  });
}
