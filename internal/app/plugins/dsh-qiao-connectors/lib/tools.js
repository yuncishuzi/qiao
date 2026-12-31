/**
 * 给模型的透传工具：`dingtalk_cli` 跑 `dws`，`feishu_cli` 跑 `lark-cli`，`wecom_cli` 跑 `wecom-cli`，`tmeet_cli` 跑 `tmeet`。不包装、不设白名单，CLI 能做的模型都能做，
 * 模型自己用 `--help` 发现命令。连了哪家才注册哪家（index.js 按连接状态增删）。
 *
 * 为什么不让模型直接在 Bash 里调：Bash 跑在 dsh 的沙箱里，默认只能写工作区与临时目录，而两个 CLI 每次都要写自己的
 * 配置目录（钉钉的审计日志、两家刷新 token），会被拦。这里由插件进程执行，并带上本工作区的隔离配置（cli.js 的 cliEnv）
 * 与钉钉的 profile。
 *
 * 直接给出 dsh 的 ToolDefinition（JSON Schema 参数 + output + execute），不 import dsh 的 defineTool：
 * 本插件用绝对路径加载，解析不到 dsh 的包。
 */

/**
 * 撤不回的事先问用户（Bot 模式学 Grok Bot 的规则，2026-11-01）：CLI 以用户本人身份运行，发消息、处理审批、改日程
 * 都会真实生效，助手在用户不在电脑前时也会跑。所以只读的命令直接跑，其余的先经 dsh 的审批（`approval.request`）：
 * Agent 模式出 dsh 的审批卡，Bot 模式由 qiao-bot 收进「等你处理」，IM 会话由 qiao-im 转到聊天里。
 *
 * 判断只看命令本身（参数里第一个 `-` 开头的选项之前的部分）：拆成词，含写类动词的算写，否则含读类动词的算读，
 * 都没有的也算写（宁可多问一次）。`--help` / `schema` / `--dry-run` / `auth` 不改数据，不问。飞书 `api <方法> <路径>`
 * 按 HTTP 方法：GET 算读，其余算写。
 * 会话的审批策略是 `never`（「完全访问」）时不问：用户选了不要审批提示。没有审批服务、没有可回答的人时不执行。
 */
const WRITE_WORDS = new Set([
  "send", "reply", "forward", "recall", "create", "add", "new", "update", "patch", "put", "edit", "modify", "set", "rename",
  "delete", "del", "remove", "rm", "clear", "approve", "reject", "refuse", "revoke", "transfer", "cancel", "submit", "urge",
  "upload", "post", "publish", "share", "comment", "invite", "join", "leave", "kick", "move", "copy", "write", "start",
  "stop", "terminate", "finish", "complete", "pin", "unpin", "react", "mark", "assign", "grant", "import", "restore", "apply",
]);
const READ_WORDS = new Set([
  "get", "list", "search", "query", "info", "view", "read", "show", "status", "check", "describe", "resolve", "agenda",
  "summary", "record", "records", "result", "download", "export", "count", "detail", "details", "history", "whoami", "me",
  "find", "lookup", "fetch", "preview", "stat", "stats",
]);

/** 参数里第一个选项之前的命令词（`+messages-send` 拆成 messages、send）。 */
function commandWords(args) {
  const words = [];
  for (const arg of args) {
    if (arg.startsWith("-")) break;
    for (const word of arg.toLowerCase().split(/[^a-z0-9]+/)) if (word !== "") words.push(word);
  }
  return words;
}

/**
 * @param args - 交给 CLI 的参数（不含工作区补上的 --profile）。
 * @returns 这条命令会不会改动数据（会的要先经用户批准）。
 */
export function isWriteCommand(args) {
  if (args.some((a) => a === "--help" || a === "-h" || a === "--dry-run" || a.startsWith("--dry-run="))) return false;
  const head = args.find((a) => !a.startsWith("-"));
  if (head === undefined) return false;
  if (head === "help" || head === "schema" || head === "auth" || head === "version" || head === "completion") return false;
  if (head === "api") {
    const method = args[args.indexOf("api") + 1];
    return method === undefined || method.toUpperCase() !== "GET";
  }
  const words = commandWords(args);
  if (words.some((w) => WRITE_WORDS.has(w))) return true;
  return !words.some((w) => READ_WORDS.has(w));
}

/** 审批卡上的命令：太长的截断。 */
function commandLine(cli, args) {
  const text = [cli, ...args.map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a))].join(" ");
  return text.length <= 300 ? text : `${text.slice(0, 300)}…`;
}

/**
 * 写操作先经用户批准；被拒、取消、没人能批准时抛错，告诉模型别绕过去。
 * @param approval - dsh 的 approval 服务，未组合时为 undefined。
 */
async function approveWrite({ approval, spec, list, exec }) {
  if (approval !== undefined && exec.agent !== undefined && approval.effectivePolicy?.(exec.agent.session) === "never") return;
  const command = commandLine(spec.cli, list);
  const site = spec.site;
  if (approval === undefined || exec.agent === undefined) {
    throw new Error(`这条${site}命令会以用户的身份真实生效，需要用户批准，但现在没有审批渠道。先别执行，把要做的事告诉用户：${command}`);
  }
  const outcome = await approval.request({
    agent: exec.agent,
    toolName: spec.name,
    callId: exec.callId,
    reason: `run as the user on ${spec.siteEn}: ${command}`,
    displayReason: { zh: `以你的身份在${site}执行（会真实生效）：${command}`, en: `Run as you on ${spec.siteEn} (takes real effect): ${command}` },
    ...(exec.signal ? { signal: exec.signal } : {}),
  });
  if (outcome === "allowed-once") return;
  if (outcome === "rejected") throw new Error(`用户没有批准这条${site}命令。不要换别的命令或工具去做同一件事；停下来，说明没做成什么，问用户要怎么办。`);
  if (outcome === "cancelled") throw new Error(`这条${site}命令的审批被取消了，没有执行。`);
  throw new Error(`这条${site}命令需要用户批准，但现在没有人能批准，没有执行。先别做，把要做的事告诉用户：${command}`);
}

/** 交给模型的输出上限（字符）；更长的截断并提示用 --jq / --fields / 分页收窄。 */
export const MAX_OUTPUT_CHARS = 60_000;
/** 单次命令的超时：登录类命令要等用户扫码，给足。 */
const TIMEOUT_MS = 10 * 60_000;

const SPECS = {
  dingtalk: {
    name: "dingtalk_cli",
    cli: "dws",
    site: "钉钉",
    siteEn: "DingTalk",
    description:
      "以用户本人的身份运行钉钉官方 CLI `dws`（钉钉 Workspace CLI）：考勤、通讯录与组织架构、OA 审批、AI 表格、日程、待办、日志、文档、钉盘、群聊消息等。" +
      'args 是 dws 之后的参数，例如 ["contact", "dept", "get-info", "--help"]。不知道命令时先看 ["--help"]、["<产品>", "--help"]。' +
      "默认输出 JSON；结果太长时用 --jq 或 --fields 收窄。返回退出码、stdout、stderr。" +
      "只读的命令直接执行；会改动数据的（发消息、审批、建改删日程待办文档表格等）先请用户批准，被拒就停下说明，不要换方式绕过。",
  },
  feishu: {
    name: "feishu_cli",
    cli: "lark-cli",
    site: "飞书",
    siteEn: "Feishu",
    description:
      "以用户本人的身份运行飞书官方 CLI `lark-cli`：通讯录、考勤、日历、消息、文档、多维表格、知识库、云空间、任务等，另有 `api` 子命令可调任意开放接口。" +
      'args 是 lark-cli 之后的参数，例如 ["calendar", "+agenda", "--as", "user"]。不知道命令时先看 ["--help"]、["<业务域>", "--help"]、["schema", "<方法>"]。' +
      "用户身份请带 --as user；输出用 --json，太长时用 -q（jq）收窄。返回退出码、stdout、stderr。" +
      "只读的命令直接执行；会改动数据的（发消息、审批、建改删日程待办文档表格等）先请用户批准，被拒就停下说明，不要换方式绕过。",
  },
  wecom: {
    name: "wecom_cli",
    cli: "wecom-cli",
    site: "企业微信",
    siteEn: "WeCom",
    description:
      "运行企业微信官方 CLI `wecom-cli`：消息、邮件、文档、在线表格、智能表格、待办、日程、会议、微盘、通讯录。它以用户扫码绑定的企业微信智能机器人的身份办事（发消息只能发给机器人最近对话过的单聊、群聊）。" +
      'args 是 wecom-cli 之后的参数，例如 ["todo", "list"]。不知道命令时先看 ["--help"]、["<服务>", "--help"]、["<服务>", "<命令>", "--help"]。返回退出码、stdout、stderr。' +
      "只读的命令直接执行；会改动数据的（发消息、建改删文档待办日程会议、上传等）先请用户批准，被拒就停下说明，不要换方式绕过。",
  },
  tmeet: {
    name: "tmeet_cli",
    cli: "tmeet",
    site: "腾讯会议",
    siteEn: "Tencent Meeting",
    description:
      "以用户本人的身份运行腾讯会议官方 CLI `tmeet`：预约、修改、取消会议，管理参会人，查会议、录制、纪要和转写，会议报告，通讯录查人。" +
      'args 是 tmeet 之后的参数，例如 ["meeting", "list"]。不知道命令时先看 ["--help"]、["<命令组>", "--help"]。默认输出 JSON。返回退出码、stdout、stderr。' +
      "只读的命令直接执行；会改动数据的（预约、修改、取消会议，改参会人，设置录制共享等）先请用户批准，被拒就停下说明，不要换方式绕过。",
  },
};

function clip(text) {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n…（已截断，共 ${text.length} 个字符；用 --jq / --fields / 分页参数收窄输出）`;
}

/** 钉钉命令没带 --profile 时补上本工作区连接的那个组织，多组织时不靠 CLI 的「当前组织」。 */
export function withProfile(args, profile) {
  if (!profile || args.includes("--profile") || args.some((a) => a.startsWith("--profile="))) return args;
  return [...args, "--profile", profile];
}

/**
 * @param deps.state - StateStore。
 * @param deps.runRawFor - (provider, args, { signal, stdin, timeoutMs }) => Promise<{ exitCode, stdout, stderr, timedOut }>。
 * @param deps.approval - () => dsh 的 approval 服务（未组合时 undefined）；写操作经它请用户批准。
 * @returns provider → ToolDefinition。
 */
export function createTools({ state, runRawFor, approval = () => undefined }) {
  const tools = {};
  for (const [provider, spec] of Object.entries(SPECS)) {
    tools[provider] = {
      name: spec.name,
      description: spec.description,
      parameters: {
        type: "object",
        properties: {
          args: { type: "array", items: { type: "string" }, description: `${spec.cli} 的命令行参数，逐个列出，不经 shell（不要加引号转义）` },
          stdin: { type: "string", description: "写给命令标准输入的内容（如 --data - 时的请求体），可省略" },
        },
        required: ["args"],
        additionalProperties: false,
      },
      output: {
        schema: {},
        render: (_args, value) => [
          {
            type: "text",
            text: [
              `exit_code: ${value.exit_code}${value.timed_out ? "（超时被终止）" : ""}`,
              value.stdout === "" ? "" : `stdout:\n${value.stdout}`,
              value.stderr === "" ? "" : `stderr:\n${value.stderr}`,
            ]
              .filter(Boolean)
              .join("\n"),
          },
        ],
      },
      timeoutMs: TIMEOUT_MS + 30_000,
      async execute(args, exec) {
        const list = args?.args;
        if (!Array.isArray(list) || list.some((a) => typeof a !== "string")) throw new Error("args 应为字符串数组");
        if (args.stdin !== undefined && typeof args.stdin !== "string") throw new Error("stdin 应为字符串");
        const account = state.read()[provider];
        if (account === null) throw new Error("还没有连接，请让用户在左侧栏「扩展」页的「连接」里连接");
        if (isWriteCommand(list)) await approveWrite({ approval: approval(), spec, list, exec });
        const full = provider === "dingtalk" ? withProfile(list, account.profile) : list;
        const result = await runRawFor(provider, full, { signal: exec.signal, stdin: args.stdin, timeoutMs: TIMEOUT_MS });
        return { exit_code: result.exitCode, timed_out: result.timedOut, stdout: clip(result.stdout), stderr: clip(result.stderr) };
      },
    };
  }
  return tools;
}

export const TOOL_NAMES = Object.values(SPECS).map((s) => s.name);

/**
 * 每个连接器工具：哪一家、跑哪个 CLI、中英文名。qiao-bot 的审批卡、活动记录、对外操作确认、授权规则都从这里读，
 * 加一家时只改这里（SPECS）。
 */
export const CONNECTOR_TOOLS = Object.freeze(Object.fromEntries(Object.entries(SPECS).map(([provider, spec]) => [spec.name, Object.freeze({ provider, cli: spec.cli, zh: spec.site, en: spec.siteEn })])));

/** oa_guide 交给模型的上限：子指南单个文件一般几 KB，个别 reference 几十 KB。 */
const MAX_GUIDE_CHARS = 80_000;

/**
 * `oa_guide`：读各家官方给 agent 写的子指南（lib/guides.js）。只读、不问，连了任意一家就注册（index.js），
 * 只能读已连接的那几家。子指南的索引和打开规则写在各家的 skill 里（skills/<家>/SKILL.md）。
 * @param deps.state - StateStore。
 * @param deps.read - ({ provider, name, path, signal }) => Promise<string>。
 */
export function createGuideTool({ state, read }) {
  const apps = Object.keys(SPECS);
  return {
    name: GUIDE_TOOL,
    description:
      "读钉钉、飞书、企业微信、腾讯会议官方给 agent 写的子指南（命令用法、参数、示例、注意事项）。子指南的名字和用途见对应的 skill（dingtalk / feishu / wecom / tencent-meeting）的索引。" +
      "name 是子指南名字（如 dingtalk-calendar、lark-im、wecomcli-message、tmeet-skill），path 缺省读它的 SKILL.md；" +
      "子指南里提到的 references/…、../别的子指南/… 这类相对路径，按原样填进 path（相对这个子指南自己的目录），或者把 name 换成别的子指南。只读。",
    parameters: {
      type: "object",
      properties: {
        app: { type: "string", enum: apps, description: "哪一家：dingtalk 钉钉、feishu 飞书、wecom 企业微信、tmeet 腾讯会议" },
        name: { type: "string", description: "子指南名字" },
        path: { type: "string", description: "子指南目录下的相对路径，缺省 SKILL.md" },
      },
      required: ["app", "name"],
      additionalProperties: false,
    },
    output: { schema: {}, render: (_args, value) => [{ type: "text", text: value.text }] },
    timeoutMs: 120_000,
    async execute(args, exec) {
      const provider = args?.app;
      if (!apps.includes(provider)) throw new Error(`app 应为 ${apps.join(" / ")}`);
      if (typeof args.name !== "string" || args.name.trim() === "") throw new Error("name 应为子指南名字");
      if (args.path !== undefined && typeof args.path !== "string") throw new Error("path 应为字符串");
      if (state.read()[provider] == null) throw new Error(`还没有连接${SPECS[provider].site}，请让用户在左侧栏「扩展」页的「连接」里连接`);
      const text = await read({ provider, name: args.name.trim(), path: args.path, signal: exec?.signal });
      return { text: text.length <= MAX_GUIDE_CHARS ? text : `${text.slice(0, MAX_GUIDE_CHARS)}\n…（已截断，共 ${text.length} 个字符）` };
    },
  };
}

export const GUIDE_TOOL = "oa_guide";
