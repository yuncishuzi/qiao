/**
 * 图片发给只能看文字的自定义模型（设计稿 §5）。llm-pi-ai 见到请求里有图、模型又没勾「图片」，发之前就整轮拒掉
 * （UNSUPPORTED_CONTENT），而且看的是整段历史：对话里早先有过一张图，换成只看文字的模型后每一轮都发不出去。
 *
 * 这里在 dsh 的 `llm/stream` 上把这种请求里的图换成一行字再发：
 *   - 这一轮新发的图：告诉模型看不到、让它跟用户说一句（用户在回复里看到「这个模型看不了图片」）。
 *   - 早先的图：只说这里有过一张图、当前模型看不到，不再让它每轮都提。
 * 不偷偷转给 Qiao 的识图模型：那会花积分，也会把图发到我们的服务器（设计稿 §5）。
 *
 * 只管用户自己的服务（`my-` 开头）：Qiao 网关的图由知识库那边处理，DeepSeek 官方（deepseek.js）也算用户自己的，它也有只看文字的模型。Bot 会话里还没 offload 的图交给 qiao-bot
 * 先读成文字（qiao-bot/src/host/images.js），它改写后的请求再经过这里时，只剩 offload 掉的旧图要换。
 *
 * 只用 Node 标准库。
 */

/** 设置 → 自定义模型 加的服务都是这个前缀（index.js 的 ID_PREFIX）；另外只管 DeepSeek 官方。 */
export const OWN_PREFIX = "my-";
export const isOwnProvider = (provider) => typeof provider === "string" && (provider.startsWith(OWN_PREFIX) || provider === "deepseek-official");

const isImage = (block) => block?.type === "image";
const imagesIn = (message) => Array.isArray(message?.content) && message.content.some(isImage);
const liveImagesIn = (message) => Array.isArray(message?.content) && message.content.some((block) => isImage(block) && block.offloaded !== true);

/** 请求里有没有图（offload 掉的也算：llm-pi-ai 的 contentHasImage 也算它们）。 */
export const hasImages = (messages) => Array.isArray(messages) && messages.some(imagesIn);

function imageLabel(attachment) {
  const name = typeof attachment?.name === "string" ? attachment.name.trim() : "";
  if (name !== "") return `"${name.slice(0, 120)}"`;
  const id = String(attachment?.attachmentId ?? "");
  return id.startsWith("sha256:") ? `sha256:${id.slice(7, 15)}` : "";
}

/** 一张图换成的那行字。`fresh`：这一轮新发的（最后一条助手消息之后的）。 */
export function imageText(attachment, fresh) {
  const label = imageLabel(attachment);
  const image = label === "" ? "An image" : `Image ${label}`;
  return fresh
    ? `[${image} was attached, but the current model cannot see images, so it was not sent. Tell the user in one short sentence that this model can't see images and they can switch to a model that can; then help with whatever you can without it.]`
    : `[${image} was here; the current model cannot see images.]`;
}

/** 把请求里所有的图换成 imageText。最后一条助手消息之后、用户发的算这一轮新发的（工具结果里的截图不算，免得每一步都提）。 */
export function withoutImages(messages) {
  let lastAssistant = -1;
  messages.forEach((message, index) => {
    if (message?.role === "assistant") lastAssistant = index;
  });
  return messages.map((message, index) =>
    imagesIn(message)
      ? { ...message, content: message.content.map((block) => (isImage(block) ? { type: "text", text: imageText(block.attachment, index > lastAssistant && message.role === "user") } : block)) }
      : message,
  );
}

function botSession(sessionId) {
  try {
    return globalThis[Symbol.for("qiao.bot")]?.isBotSession?.(sessionId) === true;
  } catch {
    return false;
  }
}

/**
 * @param ctx - 插件的 cordis context（要有 llm）。
 * @param options.isBotSession - 测试替换用。
 */
export function installImageGuard(ctx, { isBotSession = botSession } = {}) {
  /** 模型能不能看图：dsh 说不清（没有 inputModalities、查不到）时当能看，照原样发。 */
  async function readsImages(provider, model) {
    try {
      const info = await ctx.llm.resolveModelInfo(provider, model);
      return info?.inputModalities === undefined || info.inputModalities.includes("image");
    } catch {
      return true;
    }
  }
  return ctx.on("llm/stream", (options, next) => {
    if (!isOwnProvider(options?.provider) || !hasImages(options?.messages)) return next();
    return (async function* imagesAsTextOrPass() {
      if (await readsImages(options.provider, options.model)) {
        yield* next();
        return;
      }
      if (options.sessionId !== undefined && isBotSession(options.sessionId) && options.messages.some(liveImagesIn)) {
        yield* next();
        return;
      }
      // `next` 带不了新的消息，换好的请求从头再走一遍；里面没有图了，这里直接放过。
      yield* ctx.llm.stream({ ...options, messages: withoutImages(options.messages) });
    })();
  });
}
