/**
 * 专家包（Agent 规格 2026-11-25 §B2、§B4）：`experts/<id>/EXPERT.md` + 可选 `references/`。纯函数，测试直接调。
 *
 * EXPERT.md 的 frontmatter（只认单行 `key: value`，数组写成 `[a, b]`）：
 *   id、name（界面上的名字）、description（一句话「适用：…。排除：…。」，laya 按它判断，§B8）、keywords（按顺序匹配，`a+b` 是几段都要出现；laya 开着而没判断成时也用它）、priority（都命中时取高的）、
 *   modes（standard / batch，即 dsh 预设 standard / ptc）。
 * 正文三段：`## 身份`（几句，接在身份句后面）、`## 流程`、`## 交付前自查`；正文进提示词，不超过 BODY_MAX_BYTES。
 * 正文里的 `{{references}}` 换成这个专家 references/ 的绝对路径（让模型用读文件工具按需读）。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const BODY_MAX_BYTES = 4096;
/** 专家能挂的模式 → dsh 预设 id。 */
export const MODE_PRESETS = { standard: "standard", batch: "ptc" };

function parseValue(raw) {
  const value = raw.trim();
  if (value.startsWith("[") && value.endsWith("]")) {
    return value.slice(1, -1).split(",").map((item) => item.trim().replace(/^(["'])(.*)\1$/, "$2")).filter(Boolean);
  }
  if (/^-?\d+$/.test(value)) return Number(value);
  return value.replace(/^(["'])(.*)\1$/, "$2");
}

/**
 * 读一个 EXPERT.md。
 * @param path - EXPERT.md 的路径。
 * @param dir - 专家目录（references/ 在它下面）。
 * @returns { id, name, description, keywords, priority, modes, identity, body, references }。
 * @throws 缺字段、正文超长、少了「身份」段。
 */
export function parseExpert(text, dir) {
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (match === null) throw new Error("missing frontmatter");
  const meta = {};
  for (const line of match[1].split("\n")) {
    const pair = /^([A-Za-z_]+):\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (pair !== null) meta[pair[1]] = parseValue(pair[2]);
  }
  for (const key of ["id", "name", "description"]) {
    if (typeof meta[key] !== "string" || meta[key] === "") throw new Error(`frontmatter needs ${key}`);
  }
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(meta.id)) throw new Error(`bad id ${meta.id}`);
  const references = join(dir, "references");
  const raw = text.slice(match[0].length).trim();
  const body = raw.replaceAll("{{references}}", references);
  if (Buffer.byteLength(raw) > BODY_MAX_BYTES) throw new Error(`body is ${Buffer.byteLength(raw)} bytes (at most ${BODY_MAX_BYTES})`);
  const identity = /^## 身份\n+([\s\S]*?)(?=\n## |\s*$)/m.exec(body)?.[1].trim();
  if (!identity) throw new Error("body needs a 「## 身份」 section");
  const modes = Array.isArray(meta.modes) ? meta.modes.filter((mode) => MODE_PRESETS[mode] !== undefined) : ["standard", "batch"];
  return {
    id: meta.id,
    name: meta.name,
    description: meta.description,
    keywords: Array.isArray(meta.keywords) ? meta.keywords.map(String) : [],
    priority: typeof meta.priority === "number" ? meta.priority : 0,
    modes,
    presets: modes.map((mode) => MODE_PRESETS[mode]),
    identity,
    // 身份段进身份句，正文段只放流程和自查。
    body: body.replace(/^## 身份\n+[\s\S]*?(?=\n## |\s*$)/m, "").trim(),
    references: existsSync(references) ? references : null,
  };
}

/** experts/ 下的每一位专家（目录名 = id）；坏的一位跳过，经 warn 说明。 */
export function loadCatalog(root, warn = () => {}) {
  const experts = [];
  let names = [];
  try {
    names = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    return experts;
  }
  for (const name of names) {
    const dir = join(root, name);
    try {
      const expert = parseExpert(readFileSync(join(dir, "EXPERT.md"), "utf8"), dir);
      if (expert.id !== name) throw new Error(`id ${expert.id} differs from its folder`);
      experts.push(expert);
    } catch (error) {
      warn(`expert ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return experts;
}

/**
 * 第一条消息的关键词路由（§B4）：每位专家按自己的 keywords 依次找，命中的里取 priority 最高的，一样高取目录里靠前的。
 * 只比文字，不调模型。英文关键词不分大小写。
 * @param text - 用户的第一条消息。
 * @param experts - loadCatalog 的结果。
 * @param preset - 这个会话的预设 id；专家不挂这个模式时不参与。
 * @returns { expert, keyword } 或 null。
 */
/**
 * 关键词在不在文字里。英文关键词要整词：`excel` 不该命中 excellent，`ppt` 不该命中 apptest；
 * 中文、数字、标点挨着照样算（「做个PPT吧」「sales.xlsx」）。用 `+` 连起来的几段要都出现（不必挨着）。
 */
export function hasKeyword(haystack, keyword) {
  // 「a+b」：几段都出现才算（「excel+分析」：只提到 Excel 打不开不算数据分析）。
  if (keyword.includes("+")) {
    const parts = keyword.split("+").map((part) => part.trim()).filter((part) => part !== "");
    return parts.length > 0 && parts.every((part) => hasKeyword(haystack, part));
  }
  const word = keyword.toLowerCase();
  if (word === "") return false;
  for (let at = haystack.indexOf(word); at >= 0; at = haystack.indexOf(word, at + 1)) {
    const before = /[a-z]/.test(word[0]) && /[a-z]/.test(haystack[at - 1] ?? "");
    const after = /[a-z]/.test(word.at(-1)) && /[a-z]/.test(haystack[at + word.length] ?? "");
    if (!before && !after) return true;
  }
  return false;
}

export function routeExpert(text, experts, preset) {
  if (typeof text !== "string" || text.trim() === "") return null;
  const haystack = text.toLowerCase();
  let best = null;
  for (const expert of experts) {
    if (preset !== undefined && !expert.presets.includes(preset)) continue;
    const keyword = expert.keywords.find((word) => hasKeyword(haystack, word));
    if (keyword === undefined) continue;
    if (best === null || expert.priority > best.expert.priority) best = { expert, keyword };
  }
  return best;
}

/** 套上专家时的身份句：通用身份句后面接专家的身份段。 */
export function expertPersona(expert, base) {
  return `${base} ${expert.identity.replace(/\s*\n\s*/g, " ")}`;
}

/** 专家正文段（流程 + 自查），带一个标题说明是哪位专家。 */
export function expertSection(expert) {
  const refs = expert.references === null ? "" : `\n\nReference files for this kind of work are in ${expert.references}; read the ones you need with the file tools.`;
  return `# Working as the ${expert.name} expert (${expert.id})\n\n${expert.body}${refs}`;
}
