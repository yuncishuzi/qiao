/**
 * 输入预测的纯逻辑（提示词、整理对话、收拾模型的回答）：电脑上的 node 半边（index.js）和手机网页（mobile/web 的小巧页）共用。
 * 不碰 node 模块，浏览器里也能打包。
 */
/** 最多取最近几条、每条最多几个字、总共最多几个字。 */
export const MAX_LINES = 12;
export const MAX_LINE_CHARS = 1200;
export const MAX_TOTAL_CHARS = 8000;
/** 一句预测最长多少字；更长的不要（提示词要的是 2–12 个词或 20 个汉字以内）。 */
export const MAX_SUGGESTION_CHARS = 60;

// 结构照 Claude Code 的输入预测（2.1.318 里的 SUGGESTION MODE 提示词）：先看用户自己说过什么、猜「他正要打的」而不是
// 「他该做的」；列明不猜的几类；出错或下一步不明显就不出。例子换成 Qiao 用户常见的办公场景，中文。
export const SYSTEM = [
  "You predict what the user will naturally type next in Qiao, a chat with an AI assistant (or a group of AI assistants).",
  "",
  "FIRST: look at the user's recent messages and their original request.",
  "Your job is to predict what THEY would type, not what you think they should do.",
  'THE TEST: would they think "I was just about to type that"?',
  "",
  "EXAMPLES:",
  "The user asked 「整理一下周报，整理完发我看看」 and the report is done → 「发我看看」",
  "A draft was just written → 「按这个发出去」",
  "The assistant offers options → the one the user would likely pick, based on the conversation",
  "The assistant asks whether to go on → 「好的」 or 「继续」",
  "Task done and the user already said what comes next (\"做完存到知识库\") → 「存到知识库」",
  "After an error or a misunderstanding → nothing (let them look and correct it)",
  "Be specific: 「把第三段改短一点」 beats 「继续」.",
  "",
  "NEVER SUGGEST:",
  "- Evaluations (「不错」「谢谢」「辛苦了」, \"looks good\", \"thanks\")",
  "- Questions (「那……呢？」, \"what about...?\")",
  "- The assistant's voice (「我来……」「让我……」「以下是……」, \"Let me...\", \"I'll...\", \"Here's...\")",
  "- New ideas the user didn't ask about",
  "- More than one sentence",
  "- Facts, names or numbers that are not in the conversation",
  "",
  "Stay silent if the next step isn't obvious from what the user said.",
  "Stay silent if a suggestion could be unsafe or inappropriate, including any sensitive topic (passwords, keys and other credentials, payments and transfers, security incidents, harm, private data).",
  "",
  "Format: 2 to 12 words, or at most 20 Chinese characters, in the user's language and style. Or nothing.",
  "Reply with ONLY the suggestion, no quotes or explanation. To stay silent, reply exactly: NONE",
].join("\n");

/** 去掉宿主塞进消息里的提醒块，合并空白。 */
function plain(text) {
  return String(text)
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 太长的一条留结尾：回复里「下一步」的话多在最后。 */
function clip(text, max) {
  return text.length <= max ? text : `…${text.slice(text.length - max + 1)}`;
}

/**
 * 页面给的对话（Bot 模式）或从会话消息里取出来的对话，整理成最近几条。
 * @param lines - [{ role, name?, text }]，旧的在前。
 * @returns 只留 user / assistant、有字的，每条截短，从最新往前取到上限。
 */
export function cleanTranscript(lines) {
  if (!Array.isArray(lines)) return [];
  const out = [];
  let total = 0;
  for (let index = lines.length - 1; index >= 0 && out.length < MAX_LINES; index -= 1) {
    const line = lines[index];
    if (line?.role !== "user" && line?.role !== "assistant") continue;
    if (typeof line.text !== "string") continue;
    const text = clip(plain(line.text), MAX_LINE_CHARS);
    if (text === "") continue;
    if (total + text.length > MAX_TOTAL_CHARS && out.length > 0) break;
    total += text.length;
    const name = typeof line.name === "string" ? line.name.trim().slice(0, 40) : "";
    out.unshift({ role: line.role, ...(name === "" ? {} : { name }), text });
  }
  return out;
}

/** 回复轮到用户时才猜：最后一条得是助手说的。 */
export function endsWithReply(lines) {
  return lines.length > 0 && lines[lines.length - 1].role === "assistant";
}

/** 发给模型的那一条：对话按 JSON 给，用户写的字破坏不了结构。 */
export function promptFor(lines) {
  const framed = lines.map((line) => ({ from: line.role === "user" ? "user" : line.name ? `assistant ${line.name}` : "assistant", text: line.text }));
  return `Conversation, oldest first:\n${JSON.stringify(framed, null, 1)}\n\nThe user's next message:`;
}

/**
 * 模型的回答收成一句能放进输入框的话。
 * @returns 那句话；NONE、空、太长、像斜杠命令的，以及提示词里不让猜的（评价、提问、助手口吻、不止一句）都回空字符串。
 */
export function cleanSuggestion(raw) {
  if (typeof raw !== "string") return "";
  const line = raw.split("\n").map((part) => part.trim()).find((part) => part !== "") ?? "";
  let text = line
    .replace(/^<(suggestion|response|output|answer|result)>([\s\S]*)<\/\1>$/i, "$2")
    .replace(/^(?:suggested\s+(?:response|reply|input|prompt)|suggestion|response|reply|answer|output|result|user|用户|我|建议|回复|答案|输出|结果|预测)\s*[:：]\s*/i, "")
    .replace(/^["'“”‘’「」『』]+|["'“”‘’「」『』]+$/g, "")
    .trim();
  if (text === "" || /^none\.?$/i.test(text)) return "";
  if (text.startsWith("/") || text.startsWith("@")) return "";
  if (text.length > MAX_SUGGESTION_CHARS) return "";
  // 提示词里「不猜」的几类，模型没守住时这里再挡一次。
  if (/[?？]$/.test(text)) return "";
  if (/^(?:谢谢|多谢|感谢|辛苦了?|不错|很好|太好了|真棒|好棒|完美|thanks?|thank you|looks good|great|nice|perfect)[\s!！。.~～]*(?:你|啦|了|哈)?[\s!！。.~～]*$/i.test(text)) return "";
  if (/^(?:我来|让我|我会|我将|以下是|这是|let me|i'll|i will|here's|here is)/i.test(text)) return "";
  if (/[。！？!?][^。！？!?\s"'”』」]/.test(text)) return "";
  if (/^(?:done|nothing found\.?|完成了?|无|没有)$/i.test(text)) return "";
  return text;
}
