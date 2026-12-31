/**
 * 问用户自己的模型一句，拿回文字：工作台页面的 wb.ai.ask、剪辑里的「让 AI 设计」用。
 * 不带工具、不进任何会话。light 用小任务模型（lib/roles.js），否则用默认模型；带图时默认模型看不了图就换成能看图的那个。
 */
const failed = (code, message) => Object.assign(new Error(message), { code });

export function createAsk({ llm, attachments, roles, current, timeoutMs = 60_000 }) {
  return async function ask({ text, system, images = [], light = false, signal } = {}) {
    const service = llm();
    const now = current();
    const own = now?.provider && now?.model ? { provider: now.provider, model: now.model } : null;
    const seeing = images.length > 0;
    const route = seeing ? (await roles.sight()) ?? own : light ? await roles.small() : own ?? (await roles.small());
    if (service === undefined || !route) throw failed("no-model", "还没有能用的模型");
    let refs = [];
    if (seeing) {
      const store = attachments();
      if (store === undefined) throw failed("no-vision", "现在看不了图片");
      refs = (await store.saveImages(images.map((image, i) => ({ data: new Uint8Array(Buffer.from(String(image.data), "base64")), mediaType: image.mediaType, name: `image-${i + 1}` })))) ?? [];
    }
    const both = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
    const call = await service.prepareCall({ provider: route.provider, model: route.model, maxTokens: 4000 }, both, (controls) => controls);
    const content = [{ type: "text", text: String(text ?? "") }, ...refs.map((ref) => ({ type: "image", attachment: ref }))];
    let out = "";
    for await (const part of call.stream({ ...call.config, ...(system ? { system } : {}), messages: [{ role: "user", content }], purpose: "qiao-own-ask", tools: [], toolHistory: undefined, sessionId: undefined, signal: both })) {
      if (part?.type === "text-delta" && typeof part.text === "string") out += part.text;
      else if (part?.type === "finish" && (part.reason?.kind === "error" || part.reason?.kind === "aborted")) throw new Error(part.reason.failure?.message ?? "模型出错了");
    }
    return out;
  };
}
