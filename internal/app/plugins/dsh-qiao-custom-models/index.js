/**
 * dsh-qiao-custom-models：设置 → 自定义模型 的宿主半边。用户在这里按协议接入自己的模型服务（地址、Key、模型都自己填），
 * Agent 和 Bot 的模型选择里就多出这些模型（设计稿 knowledge-base docs/superpowers/specs/2026-12-07-qiao-custom-models-design.md）。
 *
 * 不用 dsh 自带的「设置 → 模型」：它列着 pi-ai 内置的四十多家服务商，Qiao 不提供服务商名单（用户 12-07），只给三种协议。
 * 这里也只认用户自己声明的服务（pi-ai 目录里没有的路由，`declared`），列表、读取、保存都不带 dsh 的内置目录。
 *
 * 存的地方和 dsh 模型页一样：服务写进 llm-pi-ai 那一行的用户层（`providers.<id>`，Qiao 的网关不在这一行，
 * 见 dsh-qiao-gateway），Key 存进 dsh 的凭据（`$DSH_HOME/.credentials.yaml`，0600，不进备份、不进环境变量），
 * 服务只记凭据的名字（apiKeyEnv）。Key 只写不读：列表只说有没有。
 *
 * POST api/qiao-custom-models `{ op, ... }` → `{ ok: true, value }` 或 `{ ok: false, error: { code, message } }`：
 *   list                                  → { services: [{ id, name, api, baseURL, models, key }] }
 *   discover { api, baseURL, key, id? }   → { models: [model] }（key 留空、给了 id 且地址没改时用存着的那把）
 *   known { ids }                         → { models: { [id]: { input, contextWindow?, maxTokens? } } }（手填的 ID 查本机目录，known.js）
 *   save { id?, name, api, baseURL, key?, models } → { id, services }
 *   remove { id }                         → { services }
 *   deepseek { key }                      → { services }（key 为 null 是删掉；DeepSeek 官方，deepseek.js）
 * list、save、remove、deepseek 的结果里都带 deepseek: { key, models: [名字] }。
 * model = { id, name?, contextWindow?, maxTokens?, input?: ["text"] | ["text", "image"], reasoningEfforts?: { 档位: API 参数值 } }，
 * 字段名和规则同 llm-pi-ai 的模型条目（config.ts / catalog.ts），编辑界面照 dsh 模型页的「模型目录」。
 *
 * 上下文窗口、最大输出没填的模型用服务的 defaultContextWindow / defaultMaxTokens（DEFAULT_CONTEXT_WINDOW / DEFAULT_MAX_TOKENS）。
 * 不能用 pi-ai 自己的缺省（100 万 / 12.8 万）：每次请求都要 12.8 万的输出，输出上限 1.6 万、6.4 万的模型直接回 400。
 *
 * 只用 Node 标准库：本插件用绝对路径加载。
 */

import { createDeepSeek, DEEPSEEK, mountOfficial } from "./deepseek.js";
import { installImageGuard } from "./images.js";
import { knownModel } from "./known.js";

export const name = "qiao-custom-models";
export const ROUTE = "/api/qiao-custom-models";

const PI_AI = "llm-pi-ai";
/** 三种协议（pi-ai 在它不认识的路由上能讲的）。 */
export const PROTOCOLS = ["openai-completions", "openai-responses", "anthropic-messages"];
/** Qiao 生成的服务 id 的前缀：不会撞上 pi-ai 目录里的服务商，也一眼看得出是用户加的。 */
const ID_PREFIX = "my-";
const MAX_MODELS = 200;
/** 用户没填、对方也没报时的上下文长度和最大输出：保守一些，多数模型都收。 */
export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_TOKENS = 8_192;
const LIMIT_MAX = 100_000_000;
/** 正整数（数字或数字字符串）→ 数；空、0、不是数 → undefined。 */
export function positiveInt(value) {
  const n = typeof value === "string" ? (value.trim() === "" ? NaN : Number(value.trim())) : value;
  return Number.isInteger(n) && n > 0 && n <= LIMIT_MAX ? n : undefined;
}
const MAX_SERVICES = 50;

const invalid = (message, code = "custom/invalid") => Object.assign(new Error(message), { code });

/** 同 dsh 模型页对 Key 的检查：贴进来的 `NAME=value`、带引号、有空格的都不收。 */
export function checkKey(value) {
  const key = typeof value === "string" ? value.trim() : "";
  if (key === "") throw invalid("Enter the API key", "custom/key");
  if (/^[A-Za-z_][A-Za-z0-9_]*=[^=]/.test(key)) throw invalid("Paste only the key, not a NAME=value line", "custom/key");
  if (/^(["']).*\1$/.test(key)) throw invalid("Paste the key without quotes", "custom/key");
  if (!/^[\x21-\x7E]+$/.test(key)) throw invalid("An API key has no spaces or special characters", "custom/key");
  return key;
}

export function checkBaseURL(value) {
  const text = typeof value === "string" ? value.trim().replace(/\/+$/, "") : "";
  let url;
  try {
    url = new URL(text);
  } catch {
    throw invalid("Enter the address as an http or https URL", "custom/url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw invalid("Enter the address as an http or https URL", "custom/url");
  return text;
}

/** llm-pi-ai 认的推理档位，按强度从低到高。 */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * 推理档位（档位 → 发给接口的值）→ llm-pi-ai 的 reasoningEfforts；没有档位时为 undefined（不思考的模型）。
 * 同 llm-pi-ai catalog.ts resolveModelReasoning：只认 THINKING_LEVELS；只有 off 可以不填值（不发参数）；
 * 至少要有一个 off 以外的档位。
 */
export function checkEfforts(value, modelId) {
  if (value === undefined || value === null || value === false) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw invalid(`Model ${modelId}: bad reasoning levels`, "custom/efforts");
  const out = {};
  for (const level of THINKING_LEVELS) {
    if (!(level in value)) continue;
    const wire = typeof value[level] === "string" ? value[level].trim() : value[level];
    if (wire === null || wire === "") {
      if (level !== "off") throw invalid(`Model ${modelId}: level ${level} needs an API value`, "custom/efforts");
      out.off = null;
    } else if (typeof wire === "string") {
      out[level] = wire.slice(0, 64);
    } else throw invalid(`Model ${modelId}: level ${level} needs an API value`, "custom/efforts");
  }
  for (const level of Object.keys(value)) if (!THINKING_LEVELS.includes(level)) throw invalid(`Model ${modelId}: unknown level ${level}`, "custom/efforts");
  const levels = Object.keys(out);
  if (levels.length === 0) return undefined;
  if (!levels.some((level) => level !== "off")) throw invalid(`Model ${modelId}: add a level other than off`, "custom/efforts");
  return out;
}

/**
 * 一个模型条目 → llm-pi-ai 的模型配置（只留填了的字段）。
 * @param raw - 字符串（只有 id）或 `{ id, name, contextWindow, maxTokens, input, reasoningEfforts }`。
 */
export function checkModel(raw) {
  const item = typeof raw === "string" ? { id: raw } : raw ?? {};
  const id = typeof item.id === "string" ? item.id.trim() : "";
  if (id === "" || id.length > 200) return null;
  const name = typeof item.name === "string" ? item.name.trim().slice(0, 80) : "";
  const contextWindow = positiveInt(item.contextWindow);
  const output = positiveInt(item.maxTokens);
  const maxTokens = output === undefined ? undefined : contextWindow === undefined ? output : Math.min(output, contextWindow);
  const image = Array.isArray(item.input) && item.input.includes("image");
  const reasoningEfforts = checkEfforts(item.reasoningEfforts, id);
  return {
    id,
    ...name !== "" && name !== id ? { name } : {},
    ...contextWindow === undefined ? {} : { contextWindow },
    ...maxTokens === undefined ? {} : { maxTokens },
    input: image ? ["text", "image"] : ["text"],
    ...reasoningEfforts === undefined ? {} : { reasoningEfforts },
  };
}

/** 模型列表：每项过 checkModel，id 重复的留第一个，最多 MAX_MODELS 个；一个都没有不行。 */
export function checkModels(value) {
  const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\n,，]/) : [];
  const seen = new Set();
  const models = [];
  for (const raw of list) {
    const model = checkModel(raw);
    if (model === null || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
    if (models.length >= MAX_MODELS) break;
  }
  if (models.length === 0) throw invalid("Add at least one model", "custom/models");
  return models;
}

/** Agent 的默认模型（dsh-qiao-model），和 Bot 的团队默认模型、用着它的 Bot（qiao-bot qiao/team-model.js）。 */
async function defaultRemoved(id, next) {
  // 先换默认模型，再让助手跟过去：同时做的话，助手会读到还没换的默认，落在刚删掉的模型上。
  try {
    await globalThis[Symbol.for("qiao.model")]?.providerGone?.(id, next);
  } finally {
    await globalThis[Symbol.for("qiao.bot")]?.providerGone?.(id);
  }
}

/** 加好一个服务：还没有能用的默认模型时，用它的第一个（dsh-qiao-model）；还没有模型的助手也用上默认模型（qiao-bot）。 */
async function defaultAdded(id, model) {
  await globalThis[Symbol.for("qiao.model")]?.providerAdded?.(id, model);
  // 还没有模型的助手（第一次打开时的小巧）接着用上，不用再去选一次；不等它，保存先回去。
  void Promise.resolve()
    .then(() => globalThis[Symbol.for("qiao.bot")]?.providerAdded?.(id))
    .catch((error) => console.warn("qiao-custom-models: giving the Bots a model failed:", error instanceof Error ? error.message : error));
}

/** 凭据名，同 dsh 模型页的推法（MY_XXX_API_KEY），两边加的同一个服务读同一把 Key。 */
export const keyRefFor = (id) => `${id.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;

/**
 * 新服务的 id：名字里的英文数字拼成 `my-xxx`，没有就 `my-1`、`my-2`……，不和已有的重复。
 * @param name - 用户填的名字。
 * @param taken - 已经用掉的 id。
 */
export function newId(name, taken) {
  const slug = String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/, "");
  const base = slug !== "" && /^[a-z]/.test(slug) ? `${ID_PREFIX}${slug}` : `${ID_PREFIX}1`;
  if (!taken.has(base)) return base;
  const stem = base.replace(/-\d+$/, "");
  for (let n = 2; ; n++) if (!taken.has(`${stem}-${n}`)) return `${stem}-${n}`;
}

/**
 * 读写用户的服务。只碰 llm-pi-ai 用户层里 pi-ai 目录没有的路由。
 * @param seams.settings - dsh 的 settings（describe / mutate）。
 * @param seams.credentials - dsh 的 credentials（describe / set / unset）。
 * @param seams.llm - dsh 的 llm（listConfigurableProviders / discoverModels）。
 * @param seams.removed - 删掉一个服务后调（id、剩下的第一个服务的第一个模型，没有时 undefined）：缺省请 dsh-qiao-model 和 qiao-bot 把还指着它的默认模型换回起始默认。
 * @param seams.known - 模型 ID → 本机目录里它的能力（known.js）。
 * @param seams.added - 新加一个服务后调（id、第一个模型的 id）：缺省请 dsh-qiao-model 在没有默认模型时用它。
 */
export function createStore({ settings, credentials, llm, removed = defaultRemoved, added = defaultAdded, known = knownModel, deepseek }) {
  const section = () => settings.describe({ redactSecrets: true }).find((s) => s.ns === PI_AI);
  /** 用户层里自己声明的服务：id → 用户层的配置。 */
  const ownServices = () => {
    const current = section();
    const user = current?.user?.providers ?? {};
    const declared = new Set(llm.listConfigurableProviders().filter((entry) => entry.settingsNs === PI_AI && entry.declared === true).map((entry) => entry.provider));
    const base = current?.base?.providers ?? {};
    return new Map(Object.entries(user).filter(([id, profile]) => declared.has(id) && base[id] === undefined && profile && typeof profile === "object"));
  };

  async function list() {
    const services = [];
    for (const [id, profile] of ownServices()) {
      const ref = typeof profile.apiKeyEnv === "string" && profile.apiKeyEnv !== "" ? profile.apiKeyEnv : null;
      const info = ref === null ? undefined : await credentials.describe(ref).catch(() => undefined);
      const legacyImages = Array.isArray(profile.defaultInput) && profile.defaultInput.includes("image");
      const models = (Array.isArray(profile.models) ? profile.models : []).map((entry) => {
        const model = typeof entry === "string" ? { id: entry } : entry;
        if (typeof model?.id !== "string") return null;
        return {
          id: model.id,
          ...typeof model.name === "string" && model.name !== "" ? { name: model.name } : {},
          ...positiveInt(model.contextWindow) ? { contextWindow: model.contextWindow } : {},
          ...positiveInt(model.maxTokens) ? { maxTokens: model.maxTokens } : {},
          input: Array.isArray(model.input) ? model.input : legacyImages ? ["text", "image"] : ["text"],
          ...model.reasoningEfforts && typeof model.reasoningEfforts === "object" ? { reasoningEfforts: model.reasoningEfforts } : {},
        };
      }).filter(Boolean);
      services.push({
        id,
        name: typeof profile.displayName === "string" && profile.displayName !== "" ? profile.displayName : id,
        api: profile.api,
        baseURL: profile.baseURL,
        models,
        key: info?.configured === true,
      });
    }
    return { services, ...deepseek === undefined ? {} : { deepseek: await deepseek.view() } };
  }

  async function discover(body) {
    if (!PROTOCOLS.includes(body.api)) throw invalid("Pick a protocol", "custom/protocol");
    const baseURL = checkBaseURL(body.baseURL);
    let apiKey;
    if (typeof body.key === "string" && body.key.trim() !== "") apiKey = checkKey(body.key);
    else if (typeof body.id === "string" && ownServices().has(body.id) && ownServices().get(body.id).baseURL === baseURL) {
      // 编辑时 Key 留空、地址没改：用存着的那把读（只在本机用，不回给网页）。地址改了就要重新填 Key，
      // 不把存着的 Key 发到新地址去。
      const ref = ownServices().get(body.id).apiKeyEnv;
      const resolved = typeof ref === "string" ? await credentials.resolve?.(ref).catch(() => undefined) : undefined;
      apiKey = typeof resolved === "string" ? resolved : typeof resolved?.value === "string" ? resolved.value : undefined;
    }
    let models;
    try {
      models = await llm.discoverModels(PI_AI, { baseURL, api: body.api, ...apiKey === undefined ? {} : { apiKey } });
    } catch (error) {
      throw invalid(error instanceof Error ? error.message : String(error), "custom/discover");
    }
    return {
      models: models.slice(0, MAX_MODELS).filter((model) => typeof model.id === "string" && model.id !== "").map((model) => {
        // 对方报了的用对方的，没报的查本机目录。
        const found = known(model.id);
        const contextWindow = positiveInt(model.contextWindow) ?? found?.contextWindow;
        const maxTokens = positiveInt(model.maxTokens) ?? found?.maxTokens;
        const input = Array.isArray(model.inputModalities) ? model.inputModalities : found?.input ?? [];
        return {
          id: model.id,
          ...typeof model.name === "string" && model.name !== "" && model.name !== model.id ? { name: model.name } : {},
          ...contextWindow === undefined ? {} : { contextWindow },
          ...maxTokens === undefined ? {} : { maxTokens },
          input: input.includes("image") ? ["text", "image"] : ["text"],
        };
      }),
    };
  }

  function lookup(body) {
    const ids = (Array.isArray(body.ids) ? body.ids : []).filter((id) => typeof id === "string" && id.trim() !== "" && id.length <= 200).slice(0, MAX_MODELS);
    return { models: Object.fromEntries(ids.map((id) => [id, known(id)]).filter(([, found]) => found !== undefined)) };
  }

  async function save(body) {
    if (!PROTOCOLS.includes(body.api)) throw invalid("Pick a protocol", "custom/protocol");
    const baseURL = checkBaseURL(body.baseURL);
    const models = checkModels(body.models);
    const displayName = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
    if (displayName === "") throw invalid("Enter a name", "custom/name");
    const own = ownServices();
    const editing = typeof body.id === "string" && body.id !== "" ? body.id : null;
    if (editing !== null && !own.has(editing)) throw invalid("This service is gone; open the list again", "custom/missing");
    if (editing === null && own.size >= MAX_SERVICES) throw invalid("Too many services", "custom/limit");
    const key = typeof body.key === "string" && body.key.trim() !== "" ? checkKey(body.key) : undefined;
    const taken = new Set(llm.listConfigurableProviders().map((entry) => entry.provider));
    const id = editing ?? newId(displayName, taken);
    const ref = editing !== null && typeof own.get(editing).apiKeyEnv === "string" ? own.get(editing).apiKeyEnv : keyRefFor(id);
    if (key === undefined && editing === null) throw invalid("Enter the API key", "custom/key");
    const info = await credentials.describe(ref);
    if (key !== undefined && info.writable === false) throw invalid("This key is set outside Qiao and cannot be changed here", "custom/key");
    const profile = {
      displayName,
      api: body.api,
      baseURL,
      apiKeyEnv: ref,
      defaultContextWindow: DEFAULT_CONTEXT_WINDOW,
      defaultMaxTokens: DEFAULT_MAX_TOKENS,
      models,
    };
    // 先写服务、再写 Key（同 dsh 模型页）：Key 没写进去时服务会显示缺 Key，而不是有 Key 没服务。
    await settings.mutate(PI_AI, [{ op: "set", path: ["providers", id], value: profile }], section()?.revision);
    if (key !== undefined) await credentials.set(ref, key);
    if (editing === null) {
      await Promise.resolve()
        .then(() => added(id, models[0].id))
        .catch((error) => console.warn("qiao-custom-models: setting the default model failed:", error instanceof Error ? error.message : error));
    }
    return { id, ...(await list()) };
  }

  async function remove(body) {
    const own = ownServices();
    const id = typeof body.id === "string" ? body.id : "";
    if (!own.has(id)) throw invalid("This service is gone; open the list again", "custom/missing");
    const ref = own.get(id).apiKeyEnv;
    await settings.mutate(PI_AI, [{ op: "unset", path: ["providers", id] }], section()?.revision);
    // 新会话用上次选的模型（dsh-qiao-model）：上次选的正是这个服务的，换回起始默认，免得新会话一开就用不了。
    await Promise.resolve()
      .then(async () => {
        const [rest] = [...ownServices()].filter(([other, profile]) => other !== id && Array.isArray(profile.models) && typeof profile.models[0]?.id === "string");
        return removed(id, rest === undefined ? await deepseek?.route() : { provider: rest[0], model: rest[1].models[0].id });
      })
      .catch((error) => console.warn("qiao-custom-models: resetting the default model failed:", error instanceof Error ? error.message : error));
    // Key 是这里推出来的名字、又没有别的服务用它时一起删。
    const shared = [...ownServices().values()].some((profile) => profile.apiKeyEnv === ref);
    if (typeof ref === "string" && ref === keyRefFor(id) && !shared) {
      const info = await credentials.describe(ref).catch(() => undefined);
      if (info?.configured && info.writable !== false) await credentials.unset(ref);
    }
    return list();
  }

  /** DeepSeek 官方：填、换或删 Key。默认模型和助手跟着走，同加、删一个服务。 */
  async function official(body) {
    if (deepseek === undefined) throw invalid("DeepSeek is not available");
    if (body.key === null) {
      await deepseek.remove();
      const [rest] = [...ownServices()].filter(([, profile]) => Array.isArray(profile.models) && typeof profile.models[0]?.id === "string");
      await Promise.resolve()
        .then(() => removed(DEEPSEEK, rest === undefined ? undefined : { provider: rest[0], model: rest[1].models[0].id }))
        .catch((error) => console.warn("qiao-custom-models: resetting the default model failed:", error instanceof Error ? error.message : error));
      return list();
    }
    const before = (await deepseek.view()).key;
    await deepseek.save(body.key);
    const route = await deepseek.route();
    if (!before && route !== undefined) {
      await Promise.resolve()
        .then(() => added(route.provider, route.model))
        .catch((error) => console.warn("qiao-custom-models: setting the default model failed:", error instanceof Error ? error.message : error));
    }
    return list();
  }

  return { list, discover, lookup, save, remove, official };
}

export function apply(ctx) {
  ctx.inject(["connection", "settings", "credentials", "llm"], (scope) => {
    const deepseek = createDeepSeek({ credentials: scope.credentials, llm: scope.llm, mount: () => mountOfficial(scope), check: checkKey });
    void deepseek.sync().catch((error) => console.warn("qiao-custom-models: DeepSeek did not start:", error instanceof Error ? error.message : error));
    const store = createStore({ settings: scope.settings, credentials: scope.credentials, llm: scope.llm, deepseek });
    installImageGuard(scope);
    const reply = (value) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
    scope.effect(() => scope.connection.fetch.register({
      path: ROUTE,
      methods: ["POST"],
      requestBody: "buffered",
      fetch: async (request) => {
        let body;
        try {
          body = await request.json();
        } catch {
          body = {};
        }
        const op = body?.op;
        try {
          if (op === "list") return reply({ ok: true, value: await store.list() });
          if (op === "discover") return reply({ ok: true, value: await store.discover(body) });
          if (op === "known") return reply({ ok: true, value: store.lookup(body) });
          if (op === "save") return reply({ ok: true, value: await store.save(body) });
          if (op === "deepseek") return reply({ ok: true, value: await store.official(body) });
          if (op === "remove") return reply({ ok: true, value: await store.remove(body) });
          return reply({ ok: false, error: { code: "custom/op", message: `unknown op ${String(op)}` } });
        } catch (error) {
          const code = typeof error?.code === "string" && error.code.startsWith("custom/") ? error.code : "custom/failed";
          return reply({ ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } });
        }
      },
    }), "qiao-custom-models: route");
  });
}
