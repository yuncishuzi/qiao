/**
 * 工作台包：一个文件夹一种工作台（设计稿 §3.1）。客户端不带工作台：源码在 qiao-workbench 仓库，从云端装到工作台目录的
 * packs/（lib/store.js），用户自己做的在 user/（信任过才加载）；开发版另可直接读仓库目录（index.js devDirOf，source "builtin"）。
 * 同一个 id 用户自己的优先；Qiao 自带的（bundled/，社区版没有）除外：它的 id 别人用不了。
 *
 *   <id>/workbench.json   清单：{ id, label, icon?, folder, hints?, pitch?, ui?, files? }
 *                          pitch：Bot 主动提议启用时说的那半句（「在右边和你一起剪片子」）
 *                          project：false 时不分项目（「手机」：一台电脑一面设备墙），所有会话、Bot 打开的是同一个
 *                          共用文件夹（这个工作区 DSH_HOME 下的 qiao-workbench-shared/<id>，lib/projects.js sharedProject）
 *   <id>/SKILL.md          Bot 用这个工作台时读的技能（可选）
 *   <id>/ui/…              界面：静态页面（没有 kind.js 时由框架在沙箱 iframe 里显示，lib/ui.js，§3.8）
 *   <id>/template/…        可选：新建项目时复制进去的初始文件
 *   <id>/kind.js           可选：要起本地进程、准备运行环境时才写（剪辑用它管 OpenFilm Studio）
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { parseActions } from "./actions.js";
import { parseLogins } from "./logins.js";
import { parseTools } from "./pagetools.js";

/** id：小写字母开头，字母数字和 -，最长 40。也是右栏标签参数和技能名的一部分。 */
const ID = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * 读一个工作台包的清单并校验。
 * @param dir - 包的文件夹。
 * @param source - "cloud" | "builtin" | "user" | "bundled"。
 * @returns 包，或 `{ error }`（清单坏了：管理页里显示原因，不注册）。
 */
export function readPack(dir, source) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(join(dir, "workbench.json"), "utf8"));
  } catch (error) {
    return { dir, source, error: `workbench.json 读不了：${error instanceof Error ? error.message : String(error)}` };
  }
  const problems = [];
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { dir, source, error: "workbench.json 不是一个对象" };
  if (typeof raw.id !== "string" || !ID.test(raw.id)) problems.push("id 要是小写字母开头的字母、数字和 -（最长 40）");
  if (typeof raw.label !== "string" || raw.label.trim() === "" || raw.label.length > 20) problems.push("label 要有，最长 20 个字");
  if (typeof raw.folder !== "string" || !safeSegment(raw.folder)) problems.push("folder 要是一个目录名（不能有 / \\ 或 ..）");
  if (raw.hints !== undefined && (!Array.isArray(raw.hints) || raw.hints.some((h) => typeof h !== "string"))) problems.push("hints 要是字符串数组");
  if (raw.files !== undefined && (!Array.isArray(raw.files) || raw.files.some((f) => typeof f !== "string"))) problems.push("files 要是字符串数组");
  if (raw.pitch !== undefined && (typeof raw.pitch !== "string" || raw.pitch.length > 40)) problems.push("pitch 要是一句话（最长 40 个字）");
  // unit：一个项目叫什么（记账叫「账本」、待办叫「清单」）；界面里「新建账本」「还没有账本」用它，没写叫「项目」
  if (raw.unit !== undefined && (typeof raw.unit !== "string" || raw.unit.trim() === "" || [...raw.unit].length > 6)) problems.push("unit 要是 1–6 个字（一个项目叫什么，比如「账本」）");
  if (raw.notes !== undefined && (!Array.isArray(raw.notes) || raw.notes.some((n) => typeof n !== "string" || n.length > 200))) problems.push("notes 要是字符串数组（每句最长 200 个字）");
  if (raw.toolGroups !== undefined && (!Array.isArray(raw.toolGroups) || raw.toolGroups.some((g) => typeof g !== "string"))) problems.push("toolGroups 要是字符串数组");
  if (raw.project !== undefined && typeof raw.project !== "boolean") problems.push("project 要是 true 或 false");
  if (raw.ui !== undefined && (typeof raw.ui !== "string" || raw.ui.startsWith("/") || raw.ui.split(/[\\/]/).includes(".."))) problems.push("ui 要是包里的相对路径");
  // 用户自己做的项目建在会话工作目录（「创建工作台」的会话就在 user/ 里）下的 <folder>/：和 id 一样就建进工作台包自己里面了。
  if (source === "user" && typeof raw.folder === "string" && raw.folder === raw.id) problems.push("folder 不能和 id 一样（换个中文名，比如「看板」）");
  // 页面能请求的动作（lib/actions.js：框架校验参数、需要时弹确认卡、替用户发给 Bot）。
  const parsedActions = parseActions(raw.actions);
  problems.push(...parsedActions.problems);
  // 网站登录检查的规则（lib/logins.js：页面只能说检查哪一个，规则在清单里）。
  const parsedLogins = parseLogins(raw.logins);
  problems.push(...parsedLogins.problems);
  // 页面工具（lib/pagetools.js：注册给 Agent，在开着的工作台页面里跑；用户 12-11）。
  const parsedTools = parseTools(raw.tools);
  problems.push(...parsedTools.problems);
  if (problems.length > 0) return { dir, source, id: typeof raw.id === "string" ? raw.id : undefined, error: problems.join("；") };
  const skill = join(dir, "SKILL.md");
  const kind = join(dir, "kind.js");
  return {
    dir,
    source,
    id: raw.id,
    label: raw.label.trim(),
    icon: typeof raw.icon === "string" ? raw.icon : undefined,
    folder: raw.folder,
    hints: raw.hints ?? [],
    pitch: raw.pitch,
    unit: typeof raw.unit === "string" ? raw.unit.trim() : undefined,
    version: typeof raw.version === "string" ? raw.version : null,
    framework: Number.isInteger(raw.framework) ? raw.framework : 1,
    requires: Array.isArray(raw.requires) ? raw.requires : [],
    // 打开这个工作台时给 Bot 加载的按需工具组（qiao-bot tool-scope 的 TOOL_GROUPS，剪辑：video，看素材和预览）。
    toolGroups: Array.isArray(raw.toolGroups) ? raw.toolGroups.slice(0, 8) : [],
    // 每次 workbench_open 都附在结果后面的几句（技能只读一次，模型之后不再重读；这里每次打开都看得到，用户 12-10）。
    notes: Array.isArray(raw.notes) ? raw.notes.slice(0, 5) : [],
    files: raw.files ?? [],
    // false：不分项目，打开的都是同一个共用文件夹（见上）。
    project: raw.project !== false,
    ui: raw.ui,
    actions: parsedActions.actions,
    logins: parsedLogins.logins,
    tools: parsedTools.tools,
    skillPath: existsSync(skill) ? skill : null,
    kindPath: existsSync(kind) ? kind : null,
  };
}

/** 一个目录名：非空、不是 . 或 ..、没有分隔符和控制字符。 */
export function safeSegment(name) {
  return typeof name === "string" && name.length > 0 && name.length <= 80 && name !== "." && name !== ".." && !/[\\/\x00-\x1f]/.test(name);
}

/** 标上 free（不用信任的用户工作台）：kind.js 一律不认。 */
export function freeOf(pack, free) {
  if (!free) return pack;
  // 清单坏了的也标上：index.js reloadUser 按 free 清掉文件夹没了的「坏了」记录。
  if (pack.error) return { ...pack, free: true };
  return { ...pack, free: true, kindPath: null };
}

/** 一个根目录下的所有包（子文件夹里有 workbench.json 的）。 */
function packsIn(root, source) {
  let names;
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names.sort()) {
    const dir = join(root, name);
    try {
      if (!statSync(dir).isDirectory() || !existsSync(join(dir, "workbench.json"))) continue;
    } catch {
      continue;
    }
    out.push(readPack(dir, source));
  }
  return out;
}

/**
 * 所有工作台包：云端装的（lib/store.js 验过签的目录）、开发目录的、用户自己做的；同一个 id 后面的优先
 * （开发时仓库里的盖过装好的，用户自己的盖过官方的）。
 * @param cloud - `[{ dir }]`：store.loadable() 给的、核对过的运行副本。
 * @param user - `[{ dir }]`：store.loadableUser() 给的、用户信任过的运行副本（发布版只走这条，不直接读 userDir）。
 * @param bundledDir - Qiao 自带的：同 id 的一律不认。
 * @returns `{ packs: Map<id, pack>, broken: [{ dir, source, id?, error }] }`。
 */
export function loadPacks({ bundledDir, builtinDir, userDir, cloud = [], user = [] }) {
  const packs = new Map();
  const broken = [];
  const fromCloud = cloud.map(({ dir }) => readPack(dir, "cloud"));
  // free：没有 kind.js、不用信任、直接从 user/ 下读的（lib/store.js loadableUser）。读的这一刻文件夹里又多了 kind.js 也不加载它。
  const fromUser = [...user.map(({ dir, free }) => freeOf(readPack(dir, "user"), free === true)), ...(userDir ? packsIn(userDir, "user") : [])];
  for (const pack of [...(bundledDir ? packsIn(bundledDir, "bundled") : []), ...fromCloud, ...packsIn(builtinDir, "builtin"), ...fromUser]) {
    if (pack.error) {
      broken.push(pack);
      continue;
    }
    // 不用信任的自己做的工作台不能顶掉装好的（云端、开发目录的）：没点过信任就换掉官方的不行（审查 follow-up 2）。
    // Qiao 自带的谁都顶不掉。
    const taken = packs.get(pack.id);
    if (taken?.source === "bundled") {
      broken.push({ ...pack, error: `id「${pack.id}」是 Qiao 自带的「${taken.label}」用的，换一个 id` });
      continue;
    }
    if (pack.free && taken !== undefined && taken.source !== "user") {
      broken.push({ ...pack, error: `id「${pack.id}」和已经装好的「${taken.label}」一样，换一个 id` }); // pack.free 带着（reloadUser 按它清）
      continue;
    }
    packs.set(pack.id, pack);
  }
  return { packs, broken };
}
