/**
 * dsh 插件：OA 连接器（知识库仓库设计稿 docs/superpowers/specs/2026-10-29-oa-connectors-design.md）。
 *
 * 让 agent 经用户本机的官方 CLI 使用钉钉（`dws`）、飞书（`lark-cli`）。用户本人扫码授权，凭证留在 CLI 自己的存储里，
 * agent 能做的就是这个人在 OA 里能做的；平台不经手。插件不包装、不限制 CLI 的命令，只负责安装、登录与隔离配置。
 *
 * - 侧栏「扩展」页「连接」分区的钉钉、飞书卡片与连接页（client.js，注册在 dsh-qiao-extensions 的 `qiao.extensions.connect`）：连接 / 断开、登录进度与链接；
 *   网页调本机 `/qiao-connectors/v1/*`（lib/routes.js）。
 * - 透传工具 dingtalk_cli / feishu_cli（lib/tools.js）：参数原样交给 CLI，在插件进程里跑（不受 Bash 沙箱的写入限制），
 *   连了哪家注册哪家，连接状态变化时增删。
 * - 子指南工具 oa_guide（lib/guides.js）：读各家官方给 agent 写的子指南，连了任意一家就注册；索引和打开规则在
 *   skills/<家>/SKILL.md（照 dsh 0.3.0 官方连接器包的写法，换成 Qiao 的工具和连接页）。
 * - 会话开始时把已连接的账号写进系统提示词，模型不用先问。
 *
 * CLI 由 Qiao 外壳经 env `QIAO_OA_CLI` 给出版本与下载地址（internal/app/oacli.go），第一次连接时下载（lib/cli.js）。
 * 连接状态按工作区存在 `$DSH_HOME/qiao-connectors/`（只存身份标识，不存凭证）。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { LoginManager } from "./lib/auth.js";
import { PROVIDERS, cliEnv, cliLayout, ensureInstalled, isInstalled, parseCliConfig, runCli, runRaw } from "./lib/cli.js";
import { createReadOnly } from "./lib/readonly.js";
import { createRoutes, PREFIX } from "./lib/routes.js";
import { StateStore } from "./lib/state.js";
import { readGuide } from "./lib/guides.js";
import { createGuideTool, createTools } from "./lib/tools.js";
import { requestRejection } from "../qiao-bot/src/dsh/connection.js";

export const name = "qiao-connectors";
export const inject = ["tools"];

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = join(PLUGIN_DIR, "skills");
const PROMPT_SECTION = "qiao-connectors:accounts";
/** 排在知识库记忆画像（9500）之后。 */
const PROMPT_ORDER = 9600;
const PROVIDER_NAMES = { dingtalk: "钉钉", feishu: "飞书", wecom: "企业微信", tmeet: "腾讯会议" };
const TOOL_OF = { dingtalk: "dingtalk_cli（dws）", feishu: "feishu_cli（lark-cli）", wecom: "wecom_cli（wecom-cli）", tmeet: "tmeet_cli（tmeet）" };

/** 解析 SKILL.md 的 frontmatter（与 dsh-qiao-kb 同一写法）。 */
function parseSkill(path) {
  const raw = readFileSync(path, "utf8");
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(raw);
  if (match === null) throw new Error(`${path}: missing frontmatter`);
  const meta = {};
  for (const line of match[1].split("\n")) {
    const pair = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (pair !== null) meta[pair[1]] = pair[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return {
    name: meta.name,
    description: meta.description,
    path,
    source: "bundled",
    resourceBase: { kind: "directory", path: dirname(path) },
    content: raw.slice(match[0].length).replace(/^\s+/, ""),
  };
}

/** 会话开始时写进系统提示词的一段：连了谁。什么都没连时不写。 */
export function promptSection(current) {
  const lines = [];
  for (const provider of PROVIDERS) {
    const account = current[provider];
    if (account == null) continue;
    const org = account.corpName ? `，组织「${account.corpName}」` : "";
    // 企业微信以用户扫码绑定的智能机器人的身份办事。
    const who = account.kind === "bot" ? `用户绑定的企业微信机器人${account.userName ? `（${account.userName}）` : ""}` : `「${account.userName ?? account.userId}」`;
    lines.push(`- ${PROVIDER_NAMES[provider]}：${TOOL_OF[provider]}，以${who}的身份${org}`);
  }
  if (lines.length === 0) return "";
  return [
    "# 企业 OA",
    "",
    "用户已连接以下 OA。涉及考勤、通讯录、审批、表格、日程、会议、消息等企业数据时，先加载对应的 skill（dingtalk / feishu / wecom / tencent-meeting），按它的索引用 oa_guide 读官方子指南，再用对应的工具运行官方 CLI，不要在终端里直接调 dws / lark-cli / wecom-cli / tmeet：",
    ...lines,
  ].join("\n");
}

export function apply(ctx, rawConfig) {
  const warn = (message) => ctx.logger?.warn?.(`qiao-connectors: ${message}`);
  const cli = parseCliConfig(rawConfig?.cli);
  const dataDir = join(process.env.DSH_HOME || join(homedir(), ".dsh"), "qiao-connectors");
  const state = new StateStore(dataDir);

  ctx.inject(["skills"], (scope) => {
    for (const dir of readdirSync(SKILLS_DIR)) {
      try {
        scope.skills.register(parseSkill(join(SKILLS_DIR, dir, "SKILL.md")));
      } catch (error) {
        warn(`skill ${dir}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });

  ctx.on("webserver/index-inject", (table) => {
    table.push({ kind: "global", name: "__QIAO_CONNECTORS__", value: cli === null ? null : { available: true } });
  });

  if (cli === null) {
    warn("QIAO_OA_CLI missing; connectors are off");
    return;
  }

  const envFor = (provider) => cliEnv(provider, dataDir, cli.dir);

  /**
   * 一次 CLI 调用：钉钉在非登录类命令上带上本工作区记住的 profile，多组织时不靠 CLI 的「当前组织」。
   * 先确认这一版装好了（ensureInstalled，同一家同时只装一次）：客户端升级换了钉住的版本后，已经连好的人第一次用时
   * 自动下载新版，不用断开重连（原来直接跑新版的路径，报「找不到」）。
   */
  const runFor = (provider, signal, timeoutMs) => async (args) => {
    // 新版装不上时 ensureInstalled 交回还在的旧版（lib/cli.js），所以用它返回的路径。
    const { binary } = await ensureInstalled(cli, provider, undefined, { warn });
    let full = args;
    if (provider === "dingtalk" && !["auth", "profile"].includes(args[0])) {
      const profile = state.read().dingtalk?.profile;
      if (profile) full = [...args, "--profile", profile];
    }
    return runCli(binary, full, { env: envFor(provider), signal, ...(timeoutMs ? { timeoutMs } : {}) });
  };

  // 主动推送的只读查询（lib/readonly.js）：只有固定的两个查询，命令写死。同意与否由 qiao-bot 的巡检管（没同意不调）。
  const readOnly = createReadOnly({
    connected: (provider) => state.read()[provider] !== null,
    run: (provider, args, { timeoutMs }) => runFor(provider, undefined, timeoutMs)(args),
  });

  const logins = new LoginManager({
    ensureCli: (provider) => ensureInstalled(cli, provider),
    isInstalled: (provider) => isInstalled(cli, provider),
    envFor,
    runFor: (provider) => runFor(provider),
    rawFor: (provider) => async (args) => {
      const { binary } = await ensureInstalled(cli, provider, undefined, { warn });
      return runRaw(binary, args, { env: envFor(provider) });
    },
    onConnected: (provider, account) => state.update((s) => ({ ...s, [provider]: account })),
  });

  // ── 工具：连了哪家注册哪家 ─────────────────────────────────────────────
  const definitions = createTools({
    state,
    runRawFor: async (provider, args, options) => {
      const { binary } = await ensureInstalled(cli, provider, undefined, { warn });
      return runRaw(binary, args, { ...options, env: envFor(provider) });
    },
    approval: () => ctx.get("approval"),
  });
  // 子指南（lib/guides.js）：连了任意一家就注册 oa_guide。
  const guideTool = createGuideTool({
    state,
    read: ({ provider, name, path, signal }) =>
      readGuide({
        config: cli,
        provider,
        name,
        path,
        raw: async (args) => {
          const { binary } = await ensureInstalled(cli, provider, undefined, { warn });
          return runRaw(binary, args, { env: envFor(provider), signal, timeoutMs: 60_000 });
        },
      }),
  });
  /** provider（以及 oa_guide）→ 注销函数。 */
  const registered = new Map();
  const syncTools = (current) => {
    const any = PROVIDERS.some((provider) => current[provider] != null);
    if (any && !registered.has(guideTool.name)) {
      try {
        registered.set(guideTool.name, ctx.tools.register(guideTool));
      } catch (error) {
        warn(`register ${guideTool.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else if (!any && registered.has(guideTool.name)) {
      registered.get(guideTool.name)();
      registered.delete(guideTool.name);
    }
    for (const provider of PROVIDERS) {
      const connected = current[provider] != null;
      if (connected && !registered.has(provider)) {
        try {
          registered.set(provider, ctx.tools.register(definitions[provider]));
        } catch (error) {
          warn(`register ${definitions[provider].name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      } else if (!connected && registered.has(provider)) {
        registered.get(provider)();
        registered.delete(provider);
      }
    }
  };
  syncTools(state.read());
  ctx.effect(() => {
    const off = state.subscribe(syncTools);
    return () => {
      off();
      for (const dispose of registered.values()) dispose();
      registered.clear();
    };
  }, "qiao-connectors: tools");

  // ── 会话开始：系统提示词里写已连接的账号 ─────────────────────────────────
  ctx.on("agent/created", ({ agent }) => {
    const text = promptSection(state.read());
    if (text === "") return;
    agent.ctx.inject(["systemPrompt"], (scope) => {
      scope.systemPrompt.section({ name: PROMPT_SECTION, order: PROMPT_ORDER, interpolate: false, text });
    });
  });

  // ── 面板接口 ─────────────────────────────────────────────────────────
  const snapshot = () => {
    const current = state.read();
    const provider = (p) => ({
      installed: isInstalled(cli, p),
      version: cliLayout(cli, p).version,
      account: current[p],
      login: logins.progress(p),
    });
    return { providers: Object.fromEntries(PROVIDERS.map((p) => [p, provider(p)])) };
  };

  const disconnect = async (provider) => {
    logins.cancel(provider);
    if (isInstalled(cli, provider)) {
      // 登出失败（已经过期、CLI 被删）不影响断开：本工作区不再使用这个账号。
      // 企业微信 CLI 没有撤销授权的命令：删掉本工作区的配置目录（机器人凭据只存在那里，cli.js WECOM_CLI_CONFIG_DIR）。
      if (provider === "wecom") rmSync(envFor("wecom").WECOM_CLI_CONFIG_DIR, { recursive: true, force: true });
      else {
        const args = provider === "dingtalk" ? ["auth", "logout", "--yes", "--format", "json"] : provider === "tmeet" ? ["auth", "logout"] : ["auth", "logout", "--json"];
        const run = provider === "tmeet" ? async (a) => runRaw((await ensureInstalled(cli, provider, undefined, { warn })).binary, a, { env: envFor(provider) }) : runFor(provider);
        await run(args).catch((error) => warn(`${provider} logout: ${error instanceof Error ? error.message : String(error)}`));
      }
    }
    state.update((s) => ({ ...s, [provider]: null }));
  };

  ctx.inject(["webServer", "connection"], (scope) => {
    const handler = createRoutes({
      reject: (req) => requestRejection(scope.connection, req),
      snapshot,
      connect: (provider) => logins.start(provider),
      cancel: (provider) => logins.cancel(provider),
      disconnect,
    });
    scope.effect(() => scope.webServer.register({ kind: "prefix", path: PREFIX, handler }), `qiao-connectors: ${PREFIX}`);
    // 同一套给 qiao-bot 的 api/bot（connectors / connector-connect / -cancel / -disconnect）：手机经中转给云电脑连钉钉、飞书时用
    // （云电脑没有人坐在前面点「扩展」页；dsh-qiao-remote 只在云电脑上对同一账号的设备放行连接、断开，见 REMOTE_DENIED）。
    scope.effect(() => {
      const key = Symbol.for("qiao.connectors");
      const api = { snapshot, connect: (provider) => logins.start(provider), cancel: (provider) => logins.cancel(provider), disconnect, readOnly };
      globalThis[key] = api;
      return () => {
        if (globalThis[key] === api) delete globalThis[key];
      };
    }, "qiao-connectors: api/bot");
  });
}
