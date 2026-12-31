/**
 * 框架给 Bot / Agent 的唯一一个工具 workbench_open（设计稿 §3.5）：打开（没有就新建）一个工作台项目，回项目文件夹。
 * 右栏怎么打开由页面管：这个工具的卡片拿到结果就开（client.js 的 WorkbenchToolRow）。
 * 之后的活用各工作台自己的技能和命令做，不再包工具。
 *
 * 直接给出 dsh 的 ToolDefinition，不 import dsh 的 defineTool：本插件用绝对路径加载，解析不到 dsh 的包。
 */
import { resolveProject } from "./projects.js";

export const TOOL_NAME = "workbench_open";

/** 会话的工作目录（dsh 记在会话头里）。 */
export function sessionCwd(exec) {
  const session = exec?.agent?.session;
  return session?.header?.cwd ?? session?.cwd;
}

/** 结果给模型看的文字；页面从「工作台：」「项目文件夹：」两行读出要开哪个标签。 */
export function resultText(value) {
  const lines = [
    `已打开「${value.label}」工作台${value.created ? "，新建了项目" : ""}「${value.name}」。`,
    `工作台：${value.kind}`,
    `项目文件夹：${value.folder}`,
    "之后的命令都在这个文件夹里跑，文件都写在这里；用户在右栏看着，也会自己改。",
  ];
  if (value.skill) lines.push(`还没读过的话，先用 skill 工具读 ${value.skill}。`);
  for (const note of value.notes ?? []) lines.push(note);
  return lines.join("\n");
}

/** 从结果文字里读回 `{ kind, folder }`（页面用）。 */
export function parseResult(text) {
  const kind = /^工作台：(.+)$/m.exec(text ?? "")?.[1]?.trim();
  const folder = /^项目文件夹：(.+)$/m.exec(text ?? "")?.[1]?.trim();
  return kind && folder ? { kind, folder } : null;
}

/**
 * @param registry - { packs: Map, kinds: Map }。
 * @param skillOf - (pack) => 这个工作台的技能名或 null。
 * @param bot - Bot 模式（lib/bot.js）：`{ botIdOf(sessionId), kindsOf(botId), workDirOf(botId), onOpen({ botId, kind, folder, name }) }`；
 *   Bot 会话只能开它在设置里打开了的工作台，打开后告诉 Bot 页（顶栏按钮来取）。
 *   项目按会话的工作目录放：私聊是 Bot 的工作目录，群里的座位是群的文件夹（在它的沙箱里，写文件不用一直审批）；
 *   Bot 页右栏把 Bot 自己的和它所在各群的都列出来。
 */
export function createTool({ registry, skillOf, bot = null, sharedBase = null }) {
  // 说明和参数里不写工作台名单：名单一变就得重注册，dsh 一步开始时定下的注册在执行时对不上，正好落在这一步的调用报
  // unknown tool（12-12、12-16 删了一个工作台的下一步）。工作台各自是技能列表里的 workbench-<id>，执行时读最新名单。
  const listNow = () => [...registry.packs.values()].map((p) => `${p.id}（${p.label}）`).join("、") || "（还没有）";
  return {
    name: TOOL_NAME,
    description:
      "在用户能看到的右栏打开一个工作台项目，回项目文件夹的路径；之后在这个文件夹里用该工作台的技能和命令干活，用户会在工作台里看着、也会自己改。" +
      "kind 是工作台的 id（技能列表里 workbench-<id> 的那个 id；写错了会报出现在能用的）。" +
      "给 project 就打开或新建这个名字的项目；不给就打开最近的项目，没有就新建；new 为 true 时一定新建。",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", description: "工作台的 id" },
        project: { type: "string", description: "项目名（也是文件夹名），简短，比如「新品发布 30 秒」" },
        new: { type: "boolean", description: "新建一个项目（不给 project 时用默认名）" },
      },
      required: ["kind"],
      additionalProperties: false,
    },
    output: { schema: {}, render: (_args, value) => [{ type: "text", text: resultText(value) }] },
    // 第一次打开要下 ffmpeg、等 Studio 起来、再登记项目。
    timeoutMs: 180_000,
    execute: async (args, exec) => {
      const pack = registry.packs.get(args?.kind);
      if (pack === undefined) throw new Error(`没有「${args?.kind}」这种工作台，可用的有：${listNow()}`);
      const botId = bot?.botIdOf?.(exec?.agent?.session?.id) ?? null;
      if (botId !== null && !bot.kindsOf(botId).includes(pack.id)) {
        throw new Error(`这个 Bot 没开「${pack.label}」工作台。请用户在「助手和设置」里这个 Bot 的「工作台」一节打开它。`);
      }
      const cwd = sessionCwd(exec) ?? (botId !== null ? bot.workDirOf?.(botId) : null);
      // 不分项目的（project: false）：project / new 不管用，打开的都是共用文件夹。
      const { name, folder, created } = resolveProject({ cwd, pack, project: args?.project, fresh: args?.new === true, sharedBase });
      // 先登记成项目（Studio 不在就拉起来）：失败了让模型知道，别等用户看到白屏。
      const kind = registry.kinds.get(pack.id);
      if (kind !== undefined) {
        const status = kind.status?.();
        if (status && status.ok === false) throw new Error(status.reason);
        // 只有界面的工作台也可以带 kind.js（比如只准备运行环境），没有 open。
        if (typeof kind.open === "function") await kind.open({ folder });
      }
      if (botId !== null) {
        // 在哪个群里打开的（私聊 null）：群页、私聊页按它分（Bot 的工作目录可以就是群的文件夹，按文件夹分不准）。
        const roomId = typeof bot.roomIdOf === "function" ? bot.roomIdOf(exec?.agent?.session?.id) : undefined;
        bot.onOpen?.({ botId, kind: pack.id, folder, name, ...(roomId !== undefined ? { roomId } : {}) });
        // 工作台要的按需工具组（剪辑：video，看素材和整片预览），这个 Bot 会话下一步起就有（用户 12-10）。
        if (pack.toolGroups?.length) bot.loadToolGroups?.(exec?.agent?.session?.id, pack.toolGroups);
      }
      return { kind: pack.id, label: pack.label, name, folder, created, skill: skillOf(pack), notes: pack.notes ?? [] };
    },
  };
}

export const INSTALL_TOOL = "workbench_install";

const mb = (n) => (Number.isFinite(n) && n > 0 ? `约 ${Math.max(1, Math.round(n / 1024 / 1024))} MB` : "");

/**
 * workbench_install（云端设计稿 §7）：找、装工作台。不给 id：列出能装的和已经装好的；给 id：在对话里出安装卡，
 * 等用户点（lib/install.js）。Bot 的会话：同时给这个 Bot 打开这个工作台。Bot 那边它在按需加载的分组 workbench 里
 * （qiao-bot tool-scope），没用到时提示词里只有一行。
 * @param catalog - () => store 的列表（`[{ id, label, pitch, installed, loaded, needsNewerQiao, size, download }]`）。
 * @param refresh - async () => 拉一下目录（一天才真拉一次）。
 */
export function createInstallTool({ catalog, refresh = async () => {}, registry, desk, bot = null }) {
  const totalOf = (item) => (item.size ?? 0) + (item.download?.required ?? 0) + (item.download?.background ?? 0);
  return {
    name: INSTALL_TOOL,
    description:
      "找、装工作台（剪辑、文档、CAD…：在用户看得到的右栏里一起做的专门工具）。不给 id：列出能装的和已经装好的。" +
      "给 id：在对话里给用户出一张安装卡，等用户点（用户可能不要）；装好后用 workbench_open 打开。" +
      "只在用户要做的事确实需要这种工作台时用，一次只装一个；用户说不要就别再问。",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "要装的工作台 id（先不给 id 调一次看有哪些）" },
        why: { type: "string", description: "一句话告诉用户为什么要它，显示在安装卡上，比如「把这三段素材剪成 30 秒的片子」" },
      },
      additionalProperties: false,
    },
    output: { schema: {}, render: (_args, value) => [{ type: "text", text: value.text }] },
    // 等用户点（最多 15 分钟）再加装。
    timeoutMs: 20 * 60 * 1000,
    execute: async (args, exec) => {
      await Promise.race([refresh(), new Promise((ok) => setTimeout(ok, 5000).unref?.())]);
      const sessionId = exec?.agent?.session?.id;
      const botId = bot?.botIdOf?.(sessionId) ?? null;
      const enabled = botId !== null ? new Set(bot.kindsOf(botId)) : null;
      const items = catalog().filter((i) => i.source !== "user" || i.loaded !== null);
      const usable = (i) => registry.packs.has(i.id) && (enabled === null || enabled.has(i.id));
      if (typeof args?.id !== "string" || args.id === "") {
        if (items.length === 0) return { text: "现在没有能装的工作台。" };
        const lines = items.map((i) => {
          const state = usable(i) ? "已经可以用（workbench_open）" : registry.packs.has(i.id) ? "已装，这个 Bot 还没打开（可以装给它）" : i.needsNewerQiao ? "要更新 Qiao 才能用" : `没装，${mb(totalOf(i)) || "可以装"}`;
          return `- ${i.id}（${i.label}）${i.pitch ? `：${i.pitch}` : ""} · ${state}`;
        });
        return { text: `工作台：\n${lines.join("\n")}` };
      }
      const item = items.find((i) => i.id === args.id);
      if (item === undefined) throw new Error(`没有「${args.id}」这个工作台，先不给 id 调一次看有哪些`);
      if (item.needsNewerQiao) throw new Error(`「${item.label}」要更新 Qiao 才能用：请用户先更新 Qiao`);
      if (usable(item)) return { text: `「${item.label}」已经可以用了：用 workbench_open（kind: ${item.id}）打开。` };
      const outcome = await desk.ask({ sessionId, botId, id: item.id, why: args?.why, signal: exec?.signal });
      if (outcome.decision === "installed") {
        return { text: `用户装好了「${item.label}」工作台。用 workbench_open（kind: ${item.id}）打开，之后按它的技能做。渲染这类大组件会在后台接着下载，用到时还没好会等。` };
      }
      if (outcome.decision === "timeout") return { text: `用户一直没在卡片上点，「${item.label}」没有装。先用别的办法做，或者问用户要不要装。` };
      return { text: `用户没要装「${item.label}」。换别的办法做，这次对话里别再问。` };
    },
  };
}
