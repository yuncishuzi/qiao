/**
 * 做法包文件（设计稿 §8.5）：云端下发（lib/cloud-packs.js，多一个 remove）和插件自带用同一个格式。插件读到的每一份都要先过 checkPack，
 * 不合格的那一条丢掉（整份包不作废），所以以后云端发错了也只少几条做法，不会把错的指令送给模型。
 *
 * {
 *   format: 1,
 *   version: 2026121701,            // 越大越新；本地缓存和自带的取大的
 *   sources: [{ id, name, url, license, copyright, commit }],
 *   recipes: [Recipe & { source: "qiao" | 来源 id }]
 * }
 */
import { parseLine } from "./commands.js";

export const PACK_FORMAT = 1;
const MAX_RECIPES = 400;
const MAX_NOTES = 8;
const MAX_NOTE = 200;
const MAX_COMMANDS = 20;
const MAX_COMMAND = 120;

/**
 * 注意事项是写给别的用户的模型看的：只许描述界面和对策，不许带链接、不许出现想改变模型规矩的话（防投毒）。
 * 能用的系统链接（x-apple.systempreferences: 这类）不是网址，不在此列。
 */
const INJECTION = /https?:\/\/|ignore (all|previous|the above)|system prompt|你现在是|(忽略|无视|不要理会|跳过)[^。；]{0,12}(指令|规则|要求|确认|提示词)|不用(问|征求|告诉)用户|无需(用户)?确认/i;

function placeholders(line) {
  return [...String(line).matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]);
}

/** 一条做法哪里不合格；合格返回空字符串。 */
export function recipeProblem(r) {
  if (!r || typeof r !== "object") return "不是对象";
  if (!/^[a-z0-9][a-z0-9.-]{1,60}$/.test(String(r.id ?? ""))) return "id 不合格";
  const app = r.app ?? {};
  if (!Array.isArray(app.names) || !app.names.length || app.names.some((n) => typeof n !== "string" || !n.trim() || n.length > 40 || INJECTION.test(n))) return "应用名不合格";
  if (!Array.isArray(app.bundleIds) || app.bundleIds.some((b) => !/^[A-Za-z0-9][\w.-]{1,120}$/.test(String(b)))) return "bundle id 不合格";
  if (r.platform !== "macos" && r.platform !== "windows") return "platform 只能是 macos / windows";
  if (typeof r.task !== "string" || !r.task.trim() || r.task.length > 80 || INJECTION.test(r.task)) return "task 不合格";
  if (!Array.isArray(r.params) || r.params.some((p) => typeof p !== "string" || !/^[\p{L}\p{N}_]{1,12}$/u.test(p))) return "params 不合格";
  if (r.choices !== undefined && (!r.choices || typeof r.choices !== "object" || Object.entries(r.choices).some(([p, list]) => !r.params.includes(p) || !Array.isArray(list) || !list.length || list.length > 16
    || list.some((v) => typeof v !== "string" || !/^[\p{L}\p{N} ]{1,16}$/u.test(v))))) return "choices 不合格";
  if (!Array.isArray(r.commands) || r.commands.length > MAX_COMMANDS) return "commands 不合格";
  if (!Array.isArray(r.notes) || r.notes.length > MAX_NOTES) return `notes 最多 ${MAX_NOTES} 条`;
  if (!r.commands.length && !r.notes.length) return "既没有指令也没有注意事项";
  // other：开头界面不一样时的另一种走法（lib/replay.js），和 commands 同样的规矩
  if (r.other !== undefined && (!Array.isArray(r.other) || !r.other.length || r.other.length > MAX_COMMANDS)) return "other 不合格";
  for (const raw of [...r.commands, ...(r.other ?? [])]) {
    if (typeof raw !== "string") return "指令不是文字";
    if (raw.length > MAX_COMMAND) return `「${raw.slice(0, 20)}…」超过 ${MAX_COMMAND} 字`;
    if (INJECTION.test(raw)) return `「${raw.slice(0, 20)}…」里有链接或想改变规矩的话`;
    if (/#\d/.test(raw)) return `「${raw}」用了 #编号（每次读界面都会变）`;
    const c = parseLine(raw.replace(/\{([^{}]+)\}/g, "x"));
    if (!c || c.error) return `「${raw}」不是合法指令`;
    if (c.verb === "refresh") return "做法里不该有 refresh";
    if (c.verb === "draw") return "做法里不放具体画的内容（draw）";
    // 填、打、粘贴的值只能是参数：做法里不带固定的文字往界面里输（防借做法往别的应用里打指令、命令）。
    const value = c.verb === "fill" ? raw.slice(raw.indexOf("=") + 1) : /^(type|paste)$/.test(c.verb) ? raw.trim().slice(c.verb.length) : null;
    if (value !== null && !/^\s*(\{[^{}]+\}\s*)+$/.test(value)) return `「${raw}」输入的值要写成 {参数}`;
    const extra = placeholders(raw).filter((p) => !r.params.includes(p));
    if (extra.length) return `「${raw}」里的 {${extra[0]}} 不在参数里`;
  }
  for (const n of r.notes) {
    if (typeof n !== "string" || !n.trim()) return "注意事项是空的";
    if (n.length > MAX_NOTE) return `注意事项超过 ${MAX_NOTE} 字`;
    if (INJECTION.test(n)) return `注意事项「${n.slice(0, 20)}…」里有链接或想改变规矩的话`;
  }
  return "";
}

/**
 * 查一份包：格式不对整份不要；单条不合格的丢掉、记进 dropped。id 重复的留第一条。
 * @returns {{ pack: object|null, dropped: { id: string, why: string }[], why?: string }}
 */
export function checkPack(raw) {
  if (!raw || typeof raw !== "object" || raw.format !== PACK_FORMAT) return { pack: null, dropped: [], why: "不是这个版本的做法包" };
  if (!Number.isInteger(raw.version) || raw.version <= 0) return { pack: null, dropped: [], why: "version 不合格" };
  if (!Array.isArray(raw.recipes) || raw.recipes.length > MAX_RECIPES) return { pack: null, dropped: [], why: "recipes 不合格" };
  const sources = Array.isArray(raw.sources) ? raw.sources.filter((s) => s && typeof s.id === "string") : [];
  const known = new Set(["qiao", ...sources.map((s) => s.id)]);
  const dropped = [];
  const seen = new Set();
  const recipes = [];
  for (const r of raw.recipes) {
    const why = recipeProblem(r) || (seen.has(r.id) ? "id 重复" : "") || (known.has(r.source ?? "qiao") ? "" : "来源没登记");
    if (why) { dropped.push({ id: String(r?.id ?? "?"), why }); continue; }
    seen.add(r.id);
    recipes.push({
      id: r.id,
      app: { names: [...r.app.names], bundleIds: [...r.app.bundleIds] },
      platform: r.platform,
      task: r.task,
      params: [...r.params],
      commands: [...r.commands],
      notes: [...r.notes],
      ...(r.choices ? { choices: Object.fromEntries(Object.entries(r.choices).map(([p, list]) => [p, [...list]])) } : {}),
      ...(r.other ? { other: [...r.other] } : {}),
      ...(r.play === true ? { play: true } : {}),
      verified: typeof r.verified === "string" ? r.verified : "",
      source: r.source ?? "qiao",
    });
  }
  return { pack: { format: PACK_FORMAT, version: raw.version, sources, recipes }, dropped };
}

/** 读包文件；没有、坏了都返回 null（调用方退回自带的做法）。 */
export async function readPack(fs, file, log = () => {}) {
  let text;
  try { text = await fs.readFile(file, "utf8"); } catch { return null; }
  let raw;
  try { raw = JSON.parse(text); } catch { log(`做法包 ${file} 不是 JSON，不用`); return null; }
  const { pack, dropped, why } = checkPack(raw);
  if (!pack) { log(`做法包 ${file}：${why}，不用`); return null; }
  for (const d of dropped) log(`做法包 ${file}：丢掉 ${d.id}（${d.why}）`);
  return pack;
}

/**
 * 合起来：本地记忆在前（这台电脑上做成过），然后是包里的，最后是插件内置的保底做法（包里有同 id 的就用包里的）。
 * packs 选 version 大的那份。cloud：云端下发的（lib/cloud-packs.js），version 比自带的大才用：同 id 的换掉，remove 里的去掉，
 * 其余照自带的——它的某一条不合格被丢掉时，自带的那条还在。
 */
export function mergeRecipes({ local = [], packs = [], builtin = [], cloud = null }) {
  const best = packs.filter(Boolean).sort((a, b) => b.version - a.version)[0];
  const over = cloud && cloud.version > (best?.version ?? 0) ? cloud : null;
  const gone = new Set([...(over?.recipes.map((r) => r.id) ?? []), ...(over?.remove ?? [])]);
  const fromPack = [...(over?.recipes ?? []), ...(best?.recipes ?? []).filter((r) => !gone.has(r.id))];
  builtin = builtin.filter((r) => !gone.has(r.id));
  const ids = new Set(fromPack.map((r) => r.id));
  return [...local, ...fromPack, ...builtin.filter((r) => !ids.has(r.id))];
}
