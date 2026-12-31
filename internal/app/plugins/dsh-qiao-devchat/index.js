/**
 * dsh-qiao-devchat：开发用的会话调试工具。注册一个模型提供方 `qiao-debug`，只有一个模型 `script`（「调试剧本」），
 * 模型菜单里排在最后、单独一组「调试」（dsh-qiao-model）。选它以后发消息，回复按剧本（script.js）流式生成：思考、
 * 正文、dsh 真的会执行的工具调用（所以活动行、批准卡、提问卡、差异视图、出错卡都是真的）、用量。不联网、不扣积分。
 *
 * 只在开发版注册：Qiao 的开发构建（Go 的 !production，devtools.go）给 dsh 进程设 `QIAO_DEV_TOOLS=1`，发布版不设
 * （还会去掉继承来的值）；qiao.patch.yml 的 qiao-devchat 行没有它时也是 disabled。这里再查一次，没有就什么都不做。
 *
 * 出错场景不重试：provider 的重试策略是 maxRetries 0，出错卡马上出来；点「继续生成」时剧本正常收尾。
 *
 * 不当默认模型：dsh 每次选模型都顺手存成新会话的默认（session-controller 的 selectModel → agentDefaultModel.saveSelection）。
 * 调试剧本只是临时用，存成默认的话之后新会话都会落到它上面，发布版里更是没有这个模型、开不了口。所以这里把
 * saveSelection 包一层：选的是 qiao-debug 就不存（会话本身照样用它）。
 */
import { dshImport } from "./dsh.js";
import { CONTEXT_WINDOW, MAX_OUTPUT_TOKENS, MODEL, MODEL_NAME, PROVIDER, PROVIDER_NAME, run } from "./script.js";

export { PROVIDER, MODEL, MODEL_NAME } from "./script.js";

export const name = "qiao-devchat";
export const inject = ["llm"];

/** 开发版才有的开关（Qiao 的 !production 构建设它）。 */
export function devToolsOn(env = process.env) {
  return env?.QIAO_DEV_TOOLS === "1";
}

const ORIGINAL = Symbol.for("cordis.original");
const originalOf = (service) => {
  const original = service?.[ORIGINAL];
  return original !== null && typeof original === "object" ? original : service;
};

/**
 * 让 agentDefaultModel 不把 qiao-debug 存成默认。
 * @returns 恢复原方法的函数；服务没有 saveSelection 时为 undefined。
 */
export function keepOutOfDefault(service) {
  const target = originalOf(service);
  const save = target?.saveSelection;
  if (typeof save !== "function") return undefined;
  const own = Object.getOwnPropertyDescriptor(target, "saveSelection");
  Object.defineProperty(target, "saveSelection", {
    value: function (next) {
      if (next?.provider === PROVIDER) return Promise.resolve();
      return save.call(this, next);
    },
    configurable: true,
    writable: true,
  });
  return () => {
    if (own === undefined) delete target.saveSelection;
    else Object.defineProperty(target, "saveSelection", own);
  };
}

function modelInfo(provider) {
  return {
    provider,
    id: MODEL,
    name: MODEL_NAME,
    description: "按剧本回复，演示完整的会话流程；不联网，不消耗用量。发「帮助」看用法。",
    inputModalities: ["text"],
  };
}

/**
 * 以 dsh 的 LlmAdapter 为基类做出适配器类（基类从运行时取，测试里换成假的）。
 * @param Base - dsh-llm 的 LlmAdapter。
 * @param deps.resolveRetryPolicy - dsh-llm 的 resolveRetryPolicy；没有时用 dsh 的默认重试。
 * @param deps.LlmError - dsh-llm 的 LlmError，未知模型时抛。
 * @param deps.sleep / deps.now - 换掉节奏和时间（测试用）。
 */
export function createAdapterClass(Base, deps = {}) {
  const memory = new Set();
  return class QiaoDebugAdapter extends Base {
    providerInfo(provider) {
      return { id: provider, name: PROVIDER_NAME };
    }

    providerRetryPolicy(provider) {
      return deps.resolveRetryPolicy?.({ mode: "normal", maxRetries: 0 }, `${provider} retryPolicy`);
    }

    async listModels(provider) {
      return [modelInfo(provider)];
    }

    async resolveModel(provider, model) {
      if (model !== MODEL) {
        const message = `${PROVIDER} has no model "${model}"; it only has "${MODEL}"`;
        throw deps.LlmError ? new deps.LlmError(message, "UNKNOWN_MODEL") : new Error(message);
      }
      return { ...modelInfo(provider), context: { contextWindow: CONTEXT_WINDOW }, defaultMaxTokens: MAX_OUTPUT_TOKENS };
    }

    stream(options) {
      return run(options, { sleep: deps.sleep, now: deps.now, memory });
    }
  };
}

/**
 * 注册「调试剧本」。
 * @param deps.env - 读 QIAO_DEV_TOOLS（默认 process.env）。
 * @param deps.loadLlm - () => dsh-llm 模块（默认从 dsh 运行时取）。
 * @returns 注册了没有。
 */
export async function install(ctx, deps = {}) {
  if (!devToolsOn(deps.env ?? process.env)) return false;
  const llm = await (deps.loadLlm ?? (() => dshImport("@deepseek-ai/dsh-llm")))();
  const Adapter = createAdapterClass(llm.LlmAdapter, { resolveRetryPolicy: llm.resolveRetryPolicy, LlmError: llm.LlmError });
  // 跟着本插件的 fiber 一起释放（dsh-llm：Disposed with the fiber）。
  ctx.llm.registerAdapter([PROVIDER], new Adapter());
  ctx.inject?.(["agentDefaultModel"], (scope) => {
    scope.effect(() => {
      const restore = keepOutOfDefault(scope.agentDefaultModel);
      if (restore === undefined) console.warn("dsh-qiao-devchat: this dsh has no agentDefaultModel.saveSelection; picking 调试剧本 makes it the default model");
      return () => restore?.();
    }, "qiao-devchat: not saved as the default model");
  });
  console.info(`dsh-qiao-devchat: ${PROVIDER}/${MODEL} (${MODEL_NAME}) registered`);
  return true;
}

export async function apply(ctx) {
  await install(ctx);
}
