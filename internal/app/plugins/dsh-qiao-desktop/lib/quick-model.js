/**
 * 快捷输入用哪个模型（用户 12-21：设置 → 对话「快捷输入模型」，自己配的服务商的模型也能选）。
 *
 * - 默认：用户的默认模型；它看不了图时换成用户加的能看图的（index.js quickModel）。
 * - 用户改过的存在这个工作区的 `$DSH_HOME/qiao-quick-model.json`（`{ provider, model }`）：自己配的服务商是每个工作区一份，
 *   选择也跟着工作区走。选的模型后来不合格了（服务商删了、下架了、变成 hidden、不收图片，checkChoice）就当没选，用默认。
 * - 思考档位默认最低：有「关闭」就关，没有就用最低一档（levels / baseLevel）。做不成才往上调（lib/gears.js）。
 *
 * 只用 Node 标准库。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** 不给选的服务商：调试剧本；本机 Agent 只给助手用。 */
const SKIP_PROVIDERS = new Set(["qiao-debug", "local-agent"]);
/** 思考档位从低到高（dsh / pi-ai 的档位名）。 */
export const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const text = (value, max = 200) => (typeof value === "string" && value.trim() !== "" && value.length <= max ? value.trim() : null);

/** 存的选择 → `{ provider, model }`；没有、坏了、不像样都当没选（null）。 */
export function readChoice(file) {
  if (!file) return null;
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    const provider = text(value?.provider);
    const model = text(value?.model);
    return provider && model ? { provider, model } : null;
  } catch {
    return null;
  }
}

/** 写选择（null = 回到默认）：先写临时文件再换名，写到一半不会留下坏文件。 */
export function writeChoice(file, choice) {
  if (!file) throw new Error("no place to save the quick-input model");
  const provider = text(choice?.provider);
  const model = text(choice?.model);
  if (choice !== null && !(provider && model)) throw new Error("provider and model are required");
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(choice === null ? {} : { provider, model })}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  return choice === null ? null : { provider, model };
}

/** dsh 的模型信息（resolveModelInfo）→ 认得的思考档位，从低到高；不分档位的为 []。 */
export function levels(info) {
  const ids = new Set((Array.isArray(info?.reasoning?.efforts) ? info.reasoning.efforts : []).map((e) => (typeof e === "string" ? e : e?.id)));
  return LEVELS.filter((level) => ids.has(level));
}

/** 最低一档：有「关闭」就关，没有就用最低的；不分档位的为 undefined（不写，按模型自己的）。 */
export function baseLevel(list) {
  if (!Array.isArray(list) || list.length === 0) return undefined;
  return list.includes("off") ? "off" : list[0];
}

const isImageless = (model) => Array.isArray(model?.inputModalities ?? model?.input) && !(model.inputModalities ?? model.input).includes("image");

/** 这一项能不能给快捷输入选（listOptions 和存、用之前的检查是同一条）：不是调试、本机 Agent，没明说不收图片。 */
function eligible(provider, model) {
  return Boolean(model?.id) && !SKIP_PROVIDERS.has(provider) && !isImageless(model);
}

/** 服务商目录里的这一项（listModels）；没有、读不到为 null。 */
async function entryOf(llm, provider, model) {
  if (typeof llm?.listModels !== "function") return null;
  try {
    return ((await llm.listModels(provider)) ?? []).find((m) => m?.id === model) ?? null;
  } catch {
    return null;
  }
}

/**
 * 设置里能选的模型：每个服务商（调试、本机 Agent 除外）的模型；明说不收图片的不给
 * （快捷输入要给模型看截图）。
 * @param llm - dsh 的 llm 服务（listProviders / listModels）。
 * @returns `[{ provider, providerName, id, name }]`，服务商按 dsh 的顺序。
 */
export async function listOptions(llm) {
  if (typeof llm?.listProviders !== "function" || typeof llm?.listModels !== "function") return [];
  const providers = [...(await llm.listProviders())].filter((p) => p?.id && !SKIP_PROVIDERS.has(p.id));
  const out = [];
  for (const provider of providers) {
    let models = [];
    try { models = (await llm.listModels(provider.id)) ?? []; } catch { continue; }
    for (const model of models) {
      if (!eligible(provider.id, model)) continue;
      out.push({ provider: provider.id, providerName: provider.name ?? provider.id, id: model.id, name: model.name ?? model.id });
    }
  }
  return out;
}

/**
 * 存的（或要存的）选择还合不合格：和 listOptions 同样的条件——服务商还在、目录里还有这个模型、不是调试、
 * 没明说不收图片。服务商删了、模型下架、改成不收图片的都不合格。
 * @returns 合格的 `{ provider, model }`，不合格为 null（当没选过）。
 */
export async function checkChoice(llm, choice) {
  const provider = text(choice?.provider);
  const model = text(choice?.model);
  if (!provider || !model || SKIP_PROVIDERS.has(provider)) return null;
  const entry = await entryOf(llm, provider, model);
  return entry && eligible(provider, entry) ? { provider, model } : null;
}

/**
 * 快捷输入新会话换成哪个模型：用户选过、还合格的（checkChoice）用它，思考档位取最低（baseLevel）；没有就不换。
 * @returns `{ provider, model, reasoningEffort?, levels, defaultEffort? }`（levels：这个模型认得的档位，从低到高；
 *   defaultEffort：不写档位时模型默认的那档，不知道为 undefined）或 null（照旧用默认）。
 */
export async function quickRoute({ choice, llm }) {
  const picked = choice ? await checkChoice(llm, choice) : null;
  if (!picked) return null;
  let info = null;
  try { info = (await llm?.resolveModelInfo?.(picked.provider, picked.model, AbortSignal.timeout(3000))) ?? null; } catch { info = null; }
  const effort = baseLevel(levels(info));
  const defaultEffort = typeof info?.reasoning?.defaultEffort === "string" ? info.reasoning.defaultEffort : undefined;
  return { ...picked, ...(effort === undefined ? {} : { reasoningEffort: effort }), levels: levels(info), ...(defaultEffort === undefined ? {} : { defaultEffort }) };
}
