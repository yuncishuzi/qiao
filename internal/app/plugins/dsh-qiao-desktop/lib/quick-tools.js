/**
 * 快捷输入的会话只给模型操作电脑用得上的工具（用户 12-21：反应要快）。
 *
 * 测试版日志：快捷输入的会话带着 95 个工具、约 10 万字的说明，空闲一分钟后前缀缓存过期，每一步都要重发约 4.5 万 token；
 * 四个会话里模型实际只调过 desktop 和 bash。这里用白名单（会话 agent 自己 scope 上的 `tools.restrict({ allow })`，
 * 同 dsh-qiao-guard 的聊天模式）：新加的工具默认不在里面。
 *
 * 要在 Qiao 页面上看的都不给（侧栏浏览器、present、打开工作台；用户 12-24）：快捷输入的会话不在界面里显示。能直接写进去的
 * 工作台工具（记账、待办……）照给，见 directTools。
 *
 * restrict 只管继承来的工具：dsh 注册在每个 agent 自己 scope 上的（cua_run_code）照旧在，desktop 里面的调用也照旧走它。
 */

/** 快捷输入会话里模型看得到的工具（模型看到的全名；结尾 * 的是一组同前缀的）。 */
export const QUICK_TOOLS = Object.freeze([
  // 操作电脑
  "desktop",
  // 命令行（查文件、开应用兜底；Windows 上是 pwsh）
  "bash",
  "pwsh",
  // 读写文件、看图片、搜文件
  "read",
  "read_image",
  "write",
  "edit",
  "apply_patch",
  "glob",
  "grep",
  // 联网搜索、网页抓取
  "web_search",
  "web_fetch",
  // 问用户、等用户自己做一步（登录、扫码）
  "ask_user_question",
  "wait_for_user",
  // 技能（做法里会让模型加载）
  "skill",
  // desktop 交给后台做的事（做完会通知；停用 job_kill）
  "job_list",
  "job_output",
  "job_kill",
  // 侧栏浏览器（browser_tab_*）不给：快捷输入的会话不在界面里显示，页面开了用户看不到（用户 12-24）。网页的事在用户自己的浏览器里做。
  // 「明天九点提醒我」这类定时
  "schedule_create",
  "schedule_list",
  "schedule_edit",
  "schedule_view",
  // 用户说「我的邮箱」「我常用的那个群」时查记忆；用户纠正做法、说偏好时记下，团队的经验问过再沉淀（dsh-qiao-kb 的提示让模型调它们）
  "mcp__qiao__memory_recall",
  "mcp__qiao__memory_profile",
  "mcp__qiao__memory_remember",
  "mcp__qiao__memory_share",
]);

/** 不用打开页面就能写的工作台工具现在有哪些（dsh-qiao-workbench 放在 globalThis 上；没有这个插件时为空）。 */
export function directTools() {
  try {
    const names = globalThis[Symbol.for("qiao.workbench.directTools")]?.();
    return Array.isArray(names) ? names : [];
  } catch {
    return [];
  }
}

/**
 * @param restrictable - 这个 agent 能 restrict 的工具名（ctx.tools.names(agent).restrictable）。
 * @param more - 白名单以外也给的（directTools()）。
 * @returns 白名单里有的；desktop 还没注册时为 null（这时 restrict 会把之后注册的 desktop 也藏掉，先不收）。
 */
export function quickAllow(restrictable, more = []) {
  const known = restrictable instanceof Set ? restrictable : new Set(restrictable ?? []);
  if (!known.has("desktop")) return null;
  const wanted = (name) => more.includes(name) || QUICK_TOOLS.some((w) => (w.endsWith("*") ? name.startsWith(w.slice(0, -1)) : name === w));
  return [...known].filter(wanted).sort();
}

/** 教侧栏浏览器的技能（dsh-qiao-browser）：快捷输入里没有那些工具，照着做只会白走几步。 */
const HIDDEN_BROWSER_SKILLS = new Set(["sidebar-browser", "social-publish"]);

export const QUICK_BROWSER_REASON = "快捷输入里没有侧栏浏览器：用户看不到它的页面。网页的事用 desktop 在用户自己的浏览器里做（他说了哪个就用哪个，没说就用正开着的那个，都没开就用 Safari 或 Edge）；只是查资料的用 web_search、web_fetch。不要说已经在 Qiao 的浏览器里打开了。";

/** 快捷输入的会话里加载教侧栏浏览器的技能 → 退回的话；别的调用 → null。 */
export function quickSkillGate(name, args) {
  return name === "skill" && HIDDEN_BROWSER_SKILLS.has(String(args?.name ?? args?.skill ?? "").trim()) ? QUICK_BROWSER_REASON : null;
}

/**
 * 是不是快捷输入的会话：工作目录就是快捷输入的文件夹（内置「快捷输入」项目也是它）。
 * @param dir - 会话的工作目录。
 * @param quickDirs - 快捷输入文件夹的写法（原样的、解析过链接的）。
 */
export function isQuickDir(dir, quickDirs) {
  if (typeof dir !== "string" || dir === "") return false;
  const trim = (p) => p.replace(/[\\/]+$/, "");
  const d = trim(dir);
  return quickDirs.some((q) => typeof q === "string" && q !== "" && trim(q) === d);
}
