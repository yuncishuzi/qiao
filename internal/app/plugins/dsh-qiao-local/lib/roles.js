/**
 * 用户自己的模型怎么分工（只在社区版里有）。商业版的小任务（输入预测、首页建议、移动项目时挑文件、助手对外操作前的判断）用平台的轻量模型；
 * 社区版没有平台模型，用这里选出来的：
 *   1. 设置里选的「小任务模型」，还在、不缺 Key 就用它；
 *   2. 没选：默认模型那个服务里名字像轻量的（flash、mini……）；
 *   3. 都没有：就用默认模型。
 * 只会用用户自己加的服务，不会替用户换到另一家服务去（没选过的时候）。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const LIGHT = /flash|mini|lite|haiku|turbo|nano|small|air\b/i;
/** 这些不是用户加的模型服务：调试剧本、本机 Agent、DeepSeek 账号登录。DeepSeek 官方填了 Key 才有，算用户的。 */
const SKIP = new Set(["qiao-debug", "local-agent", "deepseek-account"]);
const text = (value) => (typeof value === "string" && value.trim() !== "" && value.length <= 200 ? value.trim() : null);
export const pairOf = (value) => {
  const provider = text(value?.provider);
  const model = text(value?.model);
  return provider && model ? { provider, model } : null;
};
export const same = (a, b) => a?.provider === b?.provider && a?.model === b?.model;
const imageless = (model) => Array.isArray(model?.inputModalities ?? model?.input) && !(model.inputModalities ?? model.input).includes("image");

export function readJson(file) {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}
export function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

/** 目录里能用的模型 `[{ provider, providerName, id, name, image }]`；读不到的服务跳过。 */
export async function served(llm) {
  const out = [];
  if (typeof llm?.listProviders !== "function" || typeof llm?.listModels !== "function") return out;
  for (const provider of await llm.listProviders()) {
    if (!provider?.id || SKIP.has(provider.id)) continue;
    let models;
    try { models = (await llm.listModels(provider.id)) ?? []; } catch { continue; }
    for (const model of models) if (model?.id) out.push({ provider: provider.id, providerName: provider.name ?? provider.id, id: model.id, name: model.name ?? model.id, image: !imageless(model) });
  }
  return out;
}

/** 名字像轻量的（用着快、便宜）。 */
export const isLight = (route) => LIGHT.test(route?.model ?? "");

/** 小任务用哪个。list 是 served() 的结果。没有能用的为 null。 */
export function pickSmall(list, chosen, current) {
  const has = (route) => route !== null && list.some((m) => m.provider === route.provider && m.id === route.model);
  if (has(chosen)) return chosen;
  const now = pairOf(current);
  if (!has(now)) return list[0] ? { provider: list[0].provider, model: list[0].id } : null;
  if (LIGHT.test(now.model)) return now;
  const light = list.find((m) => m.provider === now.provider && LIGHT.test(m.id));
  return light ? { provider: light.provider, model: light.id } : now;
}

/** 快捷输入要看截图：默认模型明说不收图片时，换成用户加的第一个能看图的；默认能看图、或者没有别的，回 null（照旧用默认）。 */
export function pickSight(list, current) {
  const now = pairOf(current);
  const mine = list.find((m) => m.provider === now?.provider && m.id === now?.model);
  if (mine === undefined || mine.image) return null;
  const other = list.find((m) => m.image && m.provider === now.provider) ?? list.find((m) => m.image);
  return other ? { provider: other.provider, model: other.id } : null;
}

export function createRoles({ file, llm, current }) {
  const chosen = () => pairOf(readJson(file).small);
  let last = [];
  const load = async () => (last = await served(llm()));
  return {
    chosen,
    choose(route) {
      const next = { ...readJson(file) };
      if (route === null) delete next.small;
      else next.small = route;
      writeJson(file, next);
    },
    list: load,
    small: async () => pickSmall(await load(), chosen(), current()),
    /** 等不了的地方用：按上次读到的目录（启动时、模型改了时读）。 */
    smallNow: () => pickSmall(last, chosen(), current()),
    /** 自己跑起来的小事（输入预测、首页建议）只在有轻量模型、或者用户选过时才做：不拿贵的默认模型一句一句地问。 */
    background: async () => {
      const list = await load();
      const route = pickSmall(list, chosen(), current());
      return route !== null && (isLight(route) || same(route, chosen())) ? route : null;
    },
    sight: async () => pickSight(await load(), current()),
  };
}
