/**
 * 按模型 ID 查它能不能看图、上下文多长、一次最多输出多少。模型服务的列表接口多数只给 ID；这些不填，
 * 看图的模型会被当成只能看文字，操作电脑时看不到截图。
 *
 * 数据用运行时自带的 pi-ai 模型目录（dist/providers/data/*.json），只读本机文件，不联网。同一个模型在几家都有时：
 * 看图按多数，长度取最小的（请求里的输出上限超过对方允许的会直接失败）。查不到的什么都不填。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/** 运行时里 pi-ai 的目录数据；找不到为 null。 */
export function catalogDir(env = process.env) {
  const beside = join(dirname(process.execPath), "node_modules", "@deepseek-ai", "dsh", "package.json");
  const anchor = env.QIAO_DSH_PACKAGE || (existsSync(beside) ? beside : process.argv[1]);
  if (!anchor) return null;
  for (const dir of createRequire(anchor).resolve.paths("@earendil-works/pi-ai") ?? []) {
    const data = join(dir, "@earendil-works", "pi-ai", "dist", "providers", "data");
    if (existsSync(data)) return data;
  }
  return null;
}

/** 去掉服务商前缀（openai/、~anthropic/）和 :free 这类后缀，不分大小写。 */
const keyOf = (id) => String(id).trim().toLowerCase().split("/").pop().replace(/:[a-z0-9-]+$/, "");
/** 带日期或 -latest 的同一个模型：qwen3.8-flash-2026-11-01、xxx-20260101。 */
const undated = (key) => key.replace(/-(?:latest|\d{8}|\d{4}-\d{2}-\d{2})$/, "");

/** 目录里的条目 → Map(模型 → { input, contextWindow, maxTokens })。 */
export function buildIndex(entries) {
  const groups = new Map();
  for (const entry of entries) {
    if (typeof entry?.id !== "string" || (entry.type !== undefined && entry.type !== "chat")) continue;
    const key = keyOf(entry.id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  const least = (list, field) => {
    const values = list.map((entry) => entry[field]).filter((n) => Number.isInteger(n) && n > 0);
    return values.length === 0 ? {} : { [field]: Math.min(...values) };
  };
  return new Map([...groups].map(([key, list]) => {
    const seeing = list.filter((entry) => Array.isArray(entry.input) && entry.input.includes("image")).length;
    return [key, { input: seeing * 2 > list.length ? ["text", "image"] : ["text"], ...least(list, "contextWindow"), ...least(list, "maxTokens") }];
  }));
}

let index = null;
function load() {
  if (index !== null) return index;
  const entries = [];
  try {
    const dir = catalogDir();
    for (const file of dir === null ? [] : readdirSync(dir).filter((name) => name.endsWith(".json"))) {
      try {
        for (const group of Object.values(JSON.parse(readFileSync(join(dir, file), "utf8")))) entries.push(...Object.values(group ?? {}));
      } catch { /* 一个文件读不了，用其余的 */ }
    }
  } catch { /* 没有目录：都查不到 */ }
  index = buildIndex(entries);
  return index;
}

/** 这个模型的 { input, contextWindow?, maxTokens? }；目录里没有为 undefined。 */
export function knownModel(id, map = load()) {
  const key = keyOf(id);
  return map.get(key) ?? map.get(undated(key));
}
