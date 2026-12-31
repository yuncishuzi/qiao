/**
 * DeepSeek 官方：填一个 API Key 就能用（只在社区版里有）。用 dsh 自带的官方线路（@deepseek-ai/dsh-llm-deepseek-api-key），
 * 地址、模型列表、能不能看图、思考档位都由它管，不用用户填。qiao.patch.yml 里那一行关着，由这里在有 Key 时才装上：
 * 没填 Key 时模型列表里不会冒出用不了的 DeepSeek。
 *
 * Key 存成 dsh 的 DEEPSEEK_API_KEY，联网搜索（dsh-web-deepseek-api）用的也是这一把。
 */
import { dshImport } from "../qiao-bot/src/dsh/load.js";

export const DEEPSEEK = "deepseek-official";
export const DEEPSEEK_KEY = "DEEPSEEK_API_KEY";
const PACKAGE = "@deepseek-ai/dsh-llm-deepseek-api-key";
const MODELS_URL = "https://api.deepseek.com/models";

/** Key 对不对：官方说不认得才算错；连不上、别的回答都当成说不准，照样存。 */
export async function keyRefused(key, fetchImpl = (...args) => fetch(...args)) {
  try {
    const response = await fetchImpl(MODELS_URL, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
    void response.body?.cancel?.().catch?.(() => {});
    return response.status === 401 || response.status === 403;
  } catch {
    return false;
  }
}

/**
 * @param seams.mount - 装上官方线路，回一个撤掉它的函数。
 * @param seams.check - 存之前用 checkKey 看格式。
 */
export function createDeepSeek({ credentials, llm, mount, check, refused = keyRefused }) {
  let unmount = null;
  let queue = Promise.resolve();
  const serial = (work) => {
    const next = queue.then(work);
    queue = next.catch(() => {});
    return next;
  };
  /** 只认在 Qiao 里填的：终端环境变量里原本就有的那把，不能没问用户就拿来聊天。 */
  const saved = async () => {
    const info = await credentials.describe(DEEPSEEK_KEY).catch(() => undefined);
    return info?.configured === true && info.source === "file";
  };
  async function sync() {
    const has = await saved();
    if (has && unmount === null) unmount = await mount();
    else if (!has && unmount !== null) {
      const stop = unmount;
      unmount = null;
      await stop();
    }
  }
  const models = async () => {
    if (unmount === null) return [];
    try {
      return ((await llm.listModels(DEEPSEEK)) ?? []).filter((model) => typeof model?.id === "string");
    } catch {
      return [];
    }
  };
  return {
    sync: () => serial(sync),
    /** 默认模型换到这里时用的：第一个模型；没接上为 undefined。 */
    route: async () => {
      const [first] = await models();
      return first === undefined ? undefined : { provider: DEEPSEEK, model: first.id };
    },
    async view() {
      return { key: await saved(), models: (await models()).map((model) => model.name ?? model.id) };
    },
    save: (value) => serial(async () => {
      const key = check(value);
      if (await refused(key)) throw Object.assign(new Error("DeepSeek does not accept this key"), { code: "custom/deepseek-key" });
      await credentials.set(DEEPSEEK_KEY, key);
      await sync();
    }),
    remove: () => serial(async () => {
      await credentials.unset(DEEPSEEK_KEY);
      await sync();
    }),
  };
}

/** 真的装：和 dsh 自己那一行用同一个包。 */
export async function mountOfficial(ctx) {
  const plugin = await dshImport(PACKAGE);
  const fiber = ctx.plugin(plugin, { apiKeyEnv: DEEPSEEK_KEY });
  await fiber;
  return async () => { await fiber.dispose(); };
}
