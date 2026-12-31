/**
 * 工作台在 Bot 模式里（设计稿 §3.4、§12）：经 qiao-bot 的运行时对象（`globalThis[Symbol.for("qiao.bot")]`）
 * - 认出会话属于哪个 Bot（rt.botIdOf）、Bot 的工作目录（rt.workDirOf），
 * - 读 Bot 设置里本插件的那一份（rt.pluginSettingsOf(botId, "qiao-workbench") → `{ kinds: ["video"], suggested: [...] }`），
 * - 给 workbench_open 装工具开关（rt.registerToolGate）：没开任何工作台的 Bot 看不到它。
 * qiao-bot 可能比本插件晚加载：拿不到 rt 时过一会儿再试。
 *
 * 另外记一份「哪个 Bot 刚打开了哪个项目」：Bot 页的顶栏按钮定时来取，有新的就打开右栏（Bot 聊天里没有 dsh 的工具卡片）。
 */
export const NS = "qiao-workbench";
const RT = Symbol.for("qiao.bot");

export function runtime() {
  return globalThis[RT] ?? null;
}

/** 这个 Bot 开了哪些工作台（Bot 设置里勾的）。 */
export function kindsOf(botId, rt = runtime()) {
  try {
    const value = rt?.pluginSettingsOf?.(botId, NS);
    return Array.isArray(value?.kinds) ? value.kinds.filter((k) => typeof k === "string") : [];
  } catch {
    return [];
  }
}

/** 会话属于哪个 Bot；不是 Bot 的会话（Agent 模式）回 null。 */
export function botIdOf(sessionId, rt = runtime()) {
  try {
    const id = rt?.botIdOf?.(sessionId);
    return typeof id === "string" && id !== "" ? id : null;
  } catch {
    return null;
  }
}

/** Bot 的工作目录。 */
export function workDirOf(botId, rt = runtime()) {
  try {
    const dir = rt?.workDirOf?.({ botId });
    return typeof dir === "string" && dir !== "" ? dir : null;
  } catch {
    return null;
  }
}

/** Bot 所在、有自己文件夹的群（它在群里建的项目在那里）。 */
export function roomDirsOf(botId, rt = runtime()) {
  try {
    const list = rt?.roomDirsOf?.(botId);
    return Array.isArray(list) ? list.filter((r) => typeof r?.dir === "string" && r.dir !== "") : [];
  } catch {
    return [];
  }
}

/** 最近的「Bot 打开了项目」，环形，页面按 seq 取新的。 */
/** 这个会话是哪个群里的座位（私聊、qiao-bot 太旧回 undefined：调用方退回按文件夹分）。 */
export function roomIdOf(sessionId, rt = runtime()) {
  if (typeof rt?.roomIdOf !== "function") return undefined;
  try {
    return rt.roomIdOf(sessionId) ?? null;
  } catch {
    return undefined;
  }
}

export function createBotEvents(max = 50) {
  let seq = 0;
  const list = [];
  return {
    /** roomId：在哪个群里打开的（null 私聊，undefined 不知道）。 */
    push({ botId, kind, folder, name, roomId }) {
      seq += 1;
      list.push({ seq, botId, kind, folder, name, at: Date.now(), ...(roomId !== undefined ? { roomId } : {}) });
      while (list.length > max) list.shift();
      return seq;
    },
    since(after, botId) {
      const from = Number(after) || 0;
      return { seq, events: list.filter((e) => e.seq > from && (botId === undefined || e.botId === botId)) };
    },
  };
}

/**
 * 给 workbench_open 装 Bot 的工具开关：Bot 没开任何（运行环境装好了的）工作台就看不到这个工具。
 * 走 qiao-bot 的排队（dsh-qiao-bot/SLOTS.md「node 端 API」）：`globalThis[Symbol.for("qiao.bot.pending")]` 里放一个回调，
 * qiao-bot 每次启动（包括热重载后）都调它，所以每次都重新登记、换掉上一次的。
 * @returns 取消函数。
 */
/**
 * @param skills - `[{ skill, kind }]`：每份技能只给开了它那种工作台的 Bot。
 */
export function installToolGate({ tool, skills = [], usable, hidden = [], pendingKey = Symbol.for("qiao.bot.pending") }) {
  let offs = [];
  const drop = () => {
    for (const off of offs) if (typeof off === "function") off();
    offs = [];
  };
  const hook = (api) => {
    drop();
    const allow = ({ botId }) => kindsOf(botId, api).some((k) => usable.has(k));
    offs.push(api.registerToolGate({ tool, allow }));
    // 技能开关：qiao-bot 有 registerSkillGate 时，没开工作台的 Bot 的技能列表里也没有它们。
    if (typeof api.registerSkillGate === "function") {
      for (const { skill, kind } of skills) offs.push(api.registerSkillGate({ skill, allow: ({ botId }) => usable.has(kind) && kindsOf(botId, api).includes(kind) }));
      // 只给 Agent 模式的技能（「创建工作台」）：Bot 都看不到。
      for (const skill of hidden) offs.push(api.registerSkillGate({ skill, allow: () => false }));
    }
  };
  (globalThis[pendingKey] ??= []).push(hook);
  return () => {
    const queue = globalThis[pendingKey];
    const at = Array.isArray(queue) ? queue.indexOf(hook) : -1;
    if (at !== -1) queue.splice(at, 1);
    drop();
  };
}

/**
 * 只在 Bot 会话加载了某个按需工具组时才有的工具和技能（设计稿 §16：workbench_make、workbench_inspect 和「创建工作台」
 * 技能只在加载了 workbench-make 的会话里有；平时 Bot 的提示词里没有任何做工作台的内容）。qiao-bot 太旧、没有
 * toolGroupsOf 时一律看不到（和以前一样）。排队、重登记同 installToolGate。
 * @returns 取消函数。
 */
export function installGroupGates({ group, tools = [], skills = [], pendingKey = Symbol.for("qiao.bot.pending") }) {
  let offs = [];
  const drop = () => {
    for (const off of offs) if (typeof off === "function") off();
    offs = [];
  };
  const hook = (api) => {
    drop();
    const allow = ({ sessionId }) => {
      const loaded = typeof api.toolGroupsOf === "function" ? api.toolGroupsOf(sessionId) : [];
      return Array.isArray(loaded) && loaded.includes(group);
    };
    for (const tool of tools) offs.push(api.registerToolGate({ tool, allow }));
    if (typeof api.registerSkillGate === "function") for (const skill of skills) offs.push(api.registerSkillGate({ skill, allow }));
  };
  (globalThis[pendingKey] ??= []).push(hook);
  return () => {
    const queue = globalThis[pendingKey];
    const at = Array.isArray(queue) ? queue.indexOf(hook) : -1;
    if (at !== -1) queue.splice(at, 1);
    drop();
  };
}

/**
 * 给一个 Bot 打开一种工作台（用户在安装卡上点了「安装」之后）：改 Bot 上本插件的设置，和用户在「助手和设置」里打开一样；
 * 也记进 suggested（身份提示条不再问这一种）。qiao-bot 不在、太旧（没有 setPluginSettings）时抛错。
 */
/** 替一个 Bot 会话加载按需工具组（qiao-bot 太旧没有这个接口时什么都不做）。回加上的组。 */
export function loadToolGroups(sessionId, groups, rt = runtime()) {
  if (typeof rt?.loadToolGroups !== "function" || !Array.isArray(groups) || groups.length === 0) return [];
  try {
    return rt.loadToolGroups(sessionId, groups) ?? [];
  } catch {
    return [];
  }
}

export async function enableForBot(botId, kind, rt = runtime()) {
  if (typeof rt?.setPluginSettings !== "function") throw new Error("Bot 模式没准备好，打不开这个工作台：请在「助手和设置」里手动打开");
  const value = rt.pluginSettingsOf?.(botId, NS) ?? {};
  const kinds = Array.isArray(value.kinds) ? value.kinds : [];
  const suggested = Array.isArray(value.suggested) ? value.suggested : [];
  if (kinds.includes(kind)) return;
  await rt.setPluginSettings(botId, NS, { ...value, kinds: [...kinds, kind], suggested: [...new Set([...suggested, kind])] });
}

/** 给一个 Bot 关掉一种工作台（Bot 为了改它才打开的，改完收回：设计稿 §16 第 5 条）。没开着时什么都不做。 */
export async function disableForBot(botId, kind, rt = runtime()) {
  if (typeof rt?.setPluginSettings !== "function") throw new Error("Bot 模式没准备好");
  const value = rt.pluginSettingsOf?.(botId, NS) ?? {};
  const kinds = Array.isArray(value.kinds) ? value.kinds : [];
  if (!kinds.includes(kind)) return;
  await rt.setPluginSettings(botId, NS, { ...value, kinds: kinds.filter((k) => k !== kind) });
}
