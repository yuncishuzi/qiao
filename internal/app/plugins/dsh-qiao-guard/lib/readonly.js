/**
 * 「只读」模式（dsh agent 预设 `readonly`，宿主兜底规格 2026-11-25 §3）的宿主兜底：
 *
 *  - 白名单，不用黑名单：模型只看得到下面这些工具（会话 agent 自己 scope 上的 `tools.restrict({ allow })`），
 *    新加的工具默认不在里面；
 *  - 再兜一层：这个模式下有不在白名单里的工具调用进来（插件后注册的、agent 自己 scope 上注册的不受 restrict 管），
 *    在 `tools/pre-execute` 里直接拒绝；
 *  - 那些 restrict 管不到的工具的长说明，从系统提示里拿掉（READONLY_HIDDEN_SECTIONS）：dsh 0.3 的电脑操作把
 *    cua_run_code 注册在每个 agent 自己的 scope 上，工具本身还在模型的工具列表里（不改 dsh 收不掉），调用照样被拒，
 *    但不再有 1.9 万字符的用法教模型去用它（用户 12-15）。
 *
 * 预设本身（qiao.patch.yml 的 preset-readonly 行）也只挂只读的那几行：读文件、看图、搜文件、联网、问用户。
 */

export const READONLY_PRESET = "readonly";

/** 只读模式能用的全部工具（模型看到的全名）。 */
export const READONLY_TOOLS = Object.freeze([
  // 读文件、看图片（dsh-tool-fs，预设里 write / edit 关掉）
  "read",
  "read_image",
  // 列目录、搜文件内容（dsh-tool-fs-search）
  "glob",
  "grep",
  // 联网搜索、网页抓取（dsh-tool-web；搜索按次扣 10 积分，不弹收费卡）
  "web_search",
  "web_fetch",
  // 问用户一个问题（不改任何东西）
  "ask_user_question",
  // 知识库检索（kb MCP，qiao-kb-mcp 行）
  "mcp__qiao__list_libraries",
  "mcp__qiao__search_knowledge",
  "mcp__qiao__list_documents",
  "mcp__qiao__list_folders",
  "mcp__qiao__read_document",
  "mcp__qiao__get_document",
  "mcp__qiao__get_document_status",
  "mcp__qiao__list_scopes",
  // 记忆查询
  "mcp__qiao__memory_profile",
  "mcp__qiao__memory_recall",
  "mcp__qiao__memory_history",
  // 跨会话检索（dsh-tool-session-query）
  "session_search",
  "session_event_search",
  "session_event_read",
]);

const ALLOWED = new Set(READONLY_TOOLS);

/** 只读模式的系统提示里拿掉的段落（restrict 管不到的工具的说明）。 */
export const READONLY_HIDDEN_SECTIONS = Object.freeze(["computer-use:dsh-cua"]);

/** 只读会话组装好的系统提示：去掉 READONLY_HIDDEN_SECTIONS。改的是 assembly 本身。纯函数。 */
export function stripReadonlySections(assembly) {
  if (Array.isArray(assembly?.sections)) assembly.sections = assembly.sections.filter((section) => !READONLY_HIDDEN_SECTIONS.includes(section?.name));
  return assembly;
}

export function isReadonlyTool(name) {
  return ALLOWED.has(String(name ?? ""));
}

export function readonlyDenyReason(name) {
  return `This conversation is in Qiao's 聊天 (Chat) mode, which is read-only, so ${name} was not run: only reading, searching and answering are allowed here. ` +
    "Do not try to change anything another way. Tell the user what you would change; to make changes they can start a new conversation in 标准 (Standard) mode.";
}

/**
 * 一次工具调用要不要拦。纯函数。
 * @param exec - { name }。
 * @param preset - 这个会话的预设 id。
 * @returns deny 决定，或 undefined。
 */
export function decideReadonly(exec, preset) {
  if (preset !== READONLY_PRESET) return undefined;
  const name = String(exec?.name ?? "");
  if (isReadonlyTool(name)) return undefined;
  return { kind: "deny", reason: readonlyDenyReason(name), info: { code: "qiao-guard/readonly" } };
}

/**
 * 只读会话要 restrict 的 allow 名单：白名单里此刻已经注册了的（restrict 不收不认识的名字）。
 * @param known - 此刻认识的工具名。
 */
export function allowList(known) {
  return READONLY_TOOLS.filter((name) => known.has(name));
}
