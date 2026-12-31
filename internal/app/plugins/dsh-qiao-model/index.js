/**
 * dsh-qiao-model 的 node 半边：管「默认模型」。浏览器半边（模型面板）在 exports["./client"]。
 *
 * 新会话用用户上次选的模型：dsh 每次选模型都存成 agentDefaultModel（写进 web profile 的 patch），这里不盖它。只管两件事：
 *  - 用户加了第一个模型服务：默认还没选过（dsh 自带的 deepseek，社区版里关着），就用它的第一个模型，新会话直接能聊；
 *  - 用户删了一个服务：默认还指着它，就换成剩下的第一个服务的第一个模型。
 * dsh-qiao-custom-models 经 globalThis[MODEL_GLOBAL] 来说。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
export const name = "qiao-model";
export const MODEL_GLOBAL = Symbol.for("qiao.model");

/** dsh 自带的服务商：默认还是它们、又没接上（DeepSeek 官方填了 Key 才接上），就是用户从没选过模型。 */
const DSH_OWN = new Set(["deepseek-official", "deepseek-account"]);
const filled = (value) => typeof value === "string" && value !== "";
const routeOf = (value) => (filled(value?.provider) && filled(value?.model) ? { provider: value.provider, model: value.model } : null);

/** 加了一个服务以后默认要不要换成它的第一个模型；不用换为 null。live：现在的默认那个服务商接上了没有。 */
export function addedFix(selection, provider, model, live = false) {
  return routeOf(selection) === null || (DSH_OWN.has(selection.provider) && !live) ? routeOf({ provider, model }) : null;
}
/** 删了一个服务以后默认换成什么；默认不是它的、没有别的可换为 null。 */
export function goneFix(selection, next, provider) {
  return filled(provider) && selection?.provider === provider ? routeOf(next) : null;
}

export function apply(ctx) {
  // 等 configEditor 也在：dsh 的 saveSelection 在它还没起来时什么都不做、也不报错。
  ctx.inject(["agentDefaultModel", "configEditor"], (scope) => {
    const defaults = scope.agentDefaultModel;
    if (typeof defaults?.currentSelection !== "function" || typeof defaults?.saveSelection !== "function") return;
    const save = async (next) => {
      if (next === null) return;
      try {
        await defaults.saveSelection(next);
        const now = defaults.currentSelection();
        if (now?.provider !== next.provider || now?.model !== next.model) console.warn(`dsh-qiao-model: default model still ${now?.provider}/${now?.model} after saving ${next.provider}/${next.model}`);
      } catch (error) {
        console.warn("dsh-qiao-model: saving the default model failed:", error instanceof Error ? error.message : error);
      }
    };
    const hooks = {
      providerAdded: async (provider, model) => {
        const now = defaults.currentSelection();
        let live = false;
        try { live = ((await ctx.get?.("llm")?.listProviders?.()) ?? []).some((item) => item?.id === now?.provider); } catch {}
        await save(addedFix(now, provider, model, live));
      },
      providerGone: (provider, next) => save(goneFix(defaults.currentSelection(), next, provider)),
    };
    globalThis[MODEL_GLOBAL] = hooks;
    scope.effect(() => () => {
      if (globalThis[MODEL_GLOBAL] === hooks) delete globalThis[MODEL_GLOBAL];
    }, "qiao-model: global hooks");
  });
}
