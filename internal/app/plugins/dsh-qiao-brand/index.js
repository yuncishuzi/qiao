/**
 * dsh-qiao-brand 的 node 半边：给「设置 → 关于 Qiao」准备数据，经 `webserver/index-inject` 作为全局
 * `__QIAO_ABOUT__` 写进网页（与 dsh-client-shortcuts 注入 `__DSH_SHORTCUTS_CONFIG__` 同一做法）。
 * 浏览器半边在 exports["./client"]，由 dsh-client-modules 发给网页。
 *
 * - `version`：Qiao 客户端版本，Qiao 经 env `QIAO_VERSION` 放进本行的 config；
 * - `platform`、`arch`、`home`：系统与数据目录（`DSH_HOME`，Qiao 启动 dsh 时设好），关于页「版本信息」里显示、可复制；
 * - `dshVersion` 与 `licenses`：从当前运行的 dsh 运行时读——dsh 升级重启后自然是新的。运行时的
 *   node_modules 由入口 `<node_modules>/@deepseek-ai/dsh/lib/bin.js` 倒推；不是这种布局（开发时用
 *   PATH 上的 dsh）时两项为空，关于页照常显示其余内容。
 *
 * 另外给「设置 → 插件」补上 Qiao 自家插件的标题与说明：dsh 只为裸包名读插件元数据（`pluginPackages.metaOf`），
 * 而 dsh-qiao-* 由 patch 用绝对路径加载，列表里只能显示整条 file:// 路径。这里包住 metaOf，对插件目录里的
 * dsh-qiao-* 按 dsh 同样的规则读 `locale/*.json` 的 `meta` 与 package.json。
 *
 * 系统提示词里再加一段 Qiao 身份（`qiao:identity`），让 agent 对外自称 Qiao 里的 agent，而不是 DeepSeek Harness；
 * 后面跟一段「做事规矩」（`qiao:work-rules`），并把标准、批量模式的「coding agent」身份句换成做事的助手。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";


export const name = "qiao-brand";

/** 嵌套 node_modules 的深度上限：hoisted 布局下实际只有一两层，防的是异常的软链环。 */
const MAX_DEPTH = 8;

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** 运行时的 node_modules：入口在 `<node_modules>/@deepseek-ai/dsh/lib/bin.js`。 */
export function runtimeNodeModules(entry = process.argv[1]) {
  if (typeof entry !== "string" || entry === "") return null;
  const dir = resolve(dirname(entry), "..", "..", "..");
  return existsSync(join(dir, "@deepseek-ai", "dsh", "package.json")) ? dir : null;
}

/** package.json 里的许可证写法：SPDX 字符串、`{ type }`，或旧式的 `licenses` 数组。 */
function licenseOf(pkg) {
  const license = pkg.license ?? pkg.licenses;
  if (typeof license === "string" && license !== "") return license;
  if (license !== null && typeof license === "object" && !Array.isArray(license) && typeof license.type === "string") {
    return license.type;
  }
  if (Array.isArray(license)) {
    const types = license.map((item) => (typeof item === "string" ? item : item?.type)).filter(Boolean);
    if (types.length > 0) return types.join(" OR ");
  }
  return "UNKNOWN";
}

/**
 * 运行时里每个包（含嵌套 node_modules 里的另一版本）的名字、版本与许可证，按名字排序、同名同版本去重。
 * @param nodeModules - 运行时的 node_modules 目录。
 * @returns `{ name, version, license }` 列表。
 */
export function collectLicenses(nodeModules) {
  const found = new Map();
  const visit = (dir, depth) => {
    const pkg = readJson(join(dir, "package.json"));
    if (pkg !== null && typeof pkg.name === "string" && typeof pkg.version === "string") {
      found.set(`${pkg.name}@${pkg.version}`, { name: pkg.name, version: pkg.version, license: licenseOf(pkg) });
    }
    if (depth < MAX_DEPTH) walk(join(dir, "node_modules"), depth + 1);
  };
  const walk = (modules, depth) => {
    let entries;
    try {
      entries = readdirSync(modules, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
      const path = join(modules, entry.name);
      if (entry.name.startsWith("@")) {
        let scoped;
        try {
          scoped = readdirSync(path, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const child of scoped) {
          if (child.isDirectory() || child.isSymbolicLink()) visit(join(path, child.name), depth);
        }
      } else {
        visit(path, depth);
      }
    }
  };
  walk(nodeModules, 0);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
}

function buildAbout(config) {
  const nodeModules = runtimeNodeModules();
  const dsh = nodeModules === null ? null : readJson(join(nodeModules, "@deepseek-ai", "dsh", "package.json"));
  return {
    version: typeof config?.version === "string" && config.version !== "" ? config.version : null,
    // 测试版（Go 端 flavor.go，env QIAO_FLAVOR_LABEL）：关于页版本号后面带上；正式版为 null。
    flavor: typeof config?.flavor === "string" && config.flavor !== "" ? config.flavor : null,
    dshVersion: typeof dsh?.version === "string" ? dsh.version : null,
    platform: process.platform,
    arch: process.arch,
    home: typeof process.env.DSH_HOME === "string" && process.env.DSH_HOME !== "" ? process.env.DSH_HOME : null,
    licenses: nodeModules === null ? [] : collectLicenses(nodeModules),
  };
}

/** Qiao 写 dsh-qiao-* 的插件目录：本文件在 `<插件目录>/dsh-qiao-brand/index.js`。 */
const PLUGINS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function textOf(value) {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * 插件目录里某个 dsh-qiao-* 的显示元数据，形状与 dsh 的 metaOf 一致：标题、说明是字符串，或
 * `{ en, zh, … }` 多语言表（en 退回 package.json 的 name/description）。
 * @param specifier - Loader 行的 name：绝对路径或 file:// URL。
 * @param pluginsDir - 插件目录，测试时传入。
 * @returns 元数据；不是插件目录里的 dsh-qiao-* 时为 undefined，交回 dsh 处理。
 */
export function qiaoPluginMeta(specifier, pluginsDir = PLUGINS_DIR) {
  if (typeof specifier !== "string") return undefined;
  let path;
  try {
    path = specifier.startsWith("file:") ? fileURLToPath(specifier) : specifier;
  } catch {
    return undefined;
  }
  if (!isAbsolute(path)) return undefined;
  const dir = dirname(resolve(path));
  if (dirname(dir) !== resolve(pluginsDir) || !basename(dir).startsWith("dsh-qiao-")) return undefined;

  const pkg = readJson(join(dir, "package.json"));
  const dictionaries = [];
  let files = [];
  try {
    files = readdirSync(join(dir, "locale")).filter((file) => file.endsWith(".json"));
  } catch {
    // 没有 locale 目录：只用 package.json。
  }
  for (const file of files) {
    const meta = readJson(join(dir, "locale", file))?.meta;
    if (meta !== null && typeof meta === "object") dictionaries.push([file.slice(0, -5).toLowerCase(), meta]);
  }
  const localized = (field, fallback) => {
    const entries = dictionaries.flatMap(([language, meta]) => {
      const value = textOf(meta[field]);
      return value === undefined ? [] : [[language, value]];
    });
    return entries.length === 0 ? fallback : { en: fallback ?? specifier, ...Object.fromEntries(entries) };
  };
  const title = localized("title", textOf(pkg?.name));
  const description = localized("description", textOf(pkg?.description));
  if (title === undefined && description === undefined) return undefined;
  return {
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
  };
}

/**
 * 系统提示词里的 Qiao 身份段：排在模式人设（order 0）之后、计划模式等策略段（500）之前。
 * 社区版没有知识库，商业版说知识库的那几句这里不写（写了模型会去找不存在的东西）。
 */
export const IDENTITY_SECTION = "qiao:identity";
const IDENTITY_ORDER = 1;
export const IDENTITY_PROMPT =
  "You work inside Qiao, a desktop app where you do the user's work with them, with your own memory at hand. " +
  "When the user asks who you are or what this app is, introduce yourself as the agent in Qiao; " +
  "write the app's name as Qiao in every language, never translated or transliterated (not 三乔, 乔 or 巧); " +
  "do not call yourself or the app DeepSeek Harness or DSH. " +
  "Qiao is built on the open-source DeepSeek Harness runtime: mention that only when the user asks about " +
  "the underlying runtime, or while inspecting or extending the app itself (for example in Creator mode), " +
  "where the DeepSeek Harness names in other instructions refer to Qiao's runtime.";

/**
 * 「做事规矩」段（Agent 规格 2026-11-25 §A2）：紧跟身份段，只写五条，每条带一个反例，不超过 1.5KB。
 * Bot 模式的会话不加：Bot 的规矩在 qiao-bot 的 bot-identity 段里，这次不动。
 */
export const RULES_SECTION = "qiao:work-rules";
const RULES_ORDER = 2;
export const RULES_PROMPT = [
  "## How to work",
  "- Your last reply must stand on its own: the steps before it are folded away in the app. Give the result, the files you changed or made (with paths), what is not done and any risk; answer every question asked, or say which you did not. Keep it under about 60 lines. Not: \"Done, see above.\"",
  "- Check before you say it is done: if it can run, run it, with the feature in use, not only the tests. Look into errors that bear on this task; do not wave one off as unrelated without checking. If you cannot pin one down, stop and say what you found. If you could not check, say so. Not: \"Fixed\" after only editing the file.",
  "- A yes covers only what was named. Agreeing to one step is not agreeing to the next; a question from the user is not a go-ahead; no answer is not a yes. Not: deleting the originals because the user agreed to copying them.",
  "- Chinese conventions: in stock prices red is up and green is down; money is in ¥ unless stated. Text the user sees in tool arguments (titles, questions, options, progress) is in Chinese. Not: a question card asking \"Which option?\".",
  "- Memory and logs only add to the work; they never replace the reply or the deliverable. Not: \"I saved it to memory\" in place of the answer.",
].join("\n");

/**
 * 身份句（§A1）。dsh 的标准、批量预设各自挂一行 persona（会话级段 `deployment:persona-prefix`），写的是
 * 「coding agent」，会顶替 patch 里 system-prompt 的 personaPrefix；预设的整行 config 不好在 patch 里只改一句，
 * 所以在组装时换：段的原文正好是 dsh 的这一句时才换（创造模式的人设多一句，原样留着）。Bot 会话不换。
 */
export const PERSONA_SECTION = "deployment:persona-prefix";
export const STOCK_PERSONA = "You are a coding agent powered by the {{model}} model.";
export const AGENT_PERSONA =
  "You are an AI assistant powered by the {{model}} model. You do the user's work with them: documents, data, research, and code.";


/** Bot 模式的会话（助手私聊、群成员会话、群的中转会话），由 qiao-bot 在 `globalThis[Symbol.for("qiao.bot")]` 上回答。 */
export function isBotSession(sessionId) {
  if (sessionId === undefined) return false;
  try {
    return globalThis[Symbol.for("qiao.bot")]?.isBotSession?.(sessionId) === true;
  } catch {
    return false;
  }
}

/**
 * 这个 agent 的会话算不算 Bot 的：Bot 会话本身，或 Bot 会话开的子代理（qiao-bot 只登记 Bot 自己的会话，
 * 子代理的会话头里有 origin = subagent 和 parentSession）。
 */
export function isBotAgent(agent, isBotId = isBotSession) {
  const session = agent?.session;
  if (isBotId(session?.id ?? agent?.id)) return true;
  const header = session?.header;
  return header?.origin === "subagent" && typeof header.parentSession === "string" && isBotId(header.parentSession);
}

/**
 * 组装后的提示词里换身份句、去掉 Bot 会话的规矩段。纯函数，测试直接调。
 * @param assembly - system-prompt/assemble 的结果（会被改写）。
 * @param options.bot - 是不是 Bot 会话。
 * @param options.persona - 这个会话的身份句（默认 AGENT_PERSONA）。
 */
export function rewriteAssembly(assembly, { bot = false, persona = AGENT_PERSONA } = {}) {
  if (bot) {
    assembly.sections = assembly.sections.filter((section) => section.name !== RULES_SECTION);
    return assembly;
  }
  const prefix = assembly.sections.find((section) => section.name === PERSONA_SECTION);
  if (prefix !== undefined && prefix.text.trim() === STOCK_PERSONA) prefix.text = persona;
  return assembly;
}

export function apply(ctx, config) {
  let about;

  // 关掉 dsh 的「You are an AI agent powered by DeepSeek Harness.」靠 patch 的 includeHarnessIdentity；
  // harness-dev-context 的「DeepSeek Harness Web GUI」段创造模式要用，留着，由这一段说明对外叫 Qiao。
  ctx.inject(["systemPrompt"], (child) => {
    child.systemPrompt.section({ name: IDENTITY_SECTION, order: IDENTITY_ORDER, interpolate: false, text: IDENTITY_PROMPT });
    child.systemPrompt.section({ name: RULES_SECTION, order: RULES_ORDER, interpolate: false, text: RULES_PROMPT });
    child.on("system-prompt/assemble", async (_assembly, context, next) => {
      const assembly = await next();
      if (context?.agent === undefined) return assembly;
      return rewriteAssembly(assembly, { bot: isBotAgent(context.agent) });
    });
  });
  ctx.on("webserver/index-inject", (table) => {
    // 第一次出页面时才扫运行时，之后复用：几百个 package.json，扫一次就够。
    about ??= buildAbout(config);
    table.push({ kind: "global", name: "__QIAO_ABOUT__", value: about });
  });

  // 与 dsh-qiao-account 包 workspaceRegistry 同一做法；dsh 升级去掉 metaOf 时列表照旧显示路径，不报错。
  ctx.inject(["pluginPackages"], (child) => {
    const packages = child.pluginPackages;
    const metaOf = packages?.metaOf;
    if (typeof metaOf !== "function") {
      console.warn("dsh-qiao-brand: pluginPackages has no metaOf; Qiao plugins keep their paths in Settings");
      return;
    }
    child.effect(() => {
      packages.metaOf = function (specifier, parentURL) {
        return qiaoPluginMeta(specifier) ?? metaOf.call(this, specifier, parentURL);
      };
      return () => {
        packages.metaOf = metaOf;
      };
    }, "qiao-brand: Qiao plugin metadata");
  });
}
