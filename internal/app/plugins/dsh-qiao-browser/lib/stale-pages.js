/**
 * 旧页面内容的收尾：browser_tab_open / observe / run 每次都把整页读成文字交给模型，页面一变，
 * 之前那一份的引用号就全部失效，内容也多半和新的一份重复，却还留在对话里跟着每次请求重发。
 * 这里在每一步之前看一遍，把过期的页面内容换小：
 *
 * - 后面又读过页面、这一轮还没答完：去掉和后面页面相同的行、去掉按钮和输入框（引用号已失效），
 *   只留后面的页面里没有的正文和链接。这一轮里读过的东西一个字不少。
 * - 后面又读过页面、而且之后助手已经答复过：整份换成网址、标题和一句开头。要用就重新打开。
 *
 * 改动前面的消息会让提供商的缓存从那里失效，后面的内容要按原价重读一遍。所以只在划算时才改：
 * 省下的字数够抵要重读的字数，或者缓存反正已经过期（上次请求在十分钟以前）。每份页面每种换法只做一次。
 *
 * 换法照 dsh 自己的工具结果裁剪（dsh-compaction-tool-result-pruner）：先记一条 compaction/prune，
 * 再追加一条替换原节点的 tool/result。原来的事件仍在会话记录里，token 计量按替换后的算。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */

const PAGE_TOOLS = new Set(["browser_tab_open", "browser_tab_observe", "browser_tab_run"]);
const HEAD = /^url: .*\ntitle: .*\nscroll: \d+\/\d+px$/m;
const REF = / \[@e\d+\]/g;
/** 两种换法各自留在结果里的记号：见到就不再换第二次。 */
export const TRIMMED = "（页面后来变了：";
export const STUBBED = "（这是之前读过的页面，内容已省略";
/** 省不到这么多字就不动。 */
const MIN_SAVED = 1500;
/** 要按原价重读的字数，最多是省下字数的几倍：缓存读是原价的一成，按之后还有三十来次请求算。 */
const REREAD_RATIO = 3;
/** 上次请求过去这么久，缓存就当它没了。 */
export const COLD_MS = 10 * 60 * 1000;
const EXCERPT = 160;

/** 这段文字是不是一份页面内容，换过没有。 */
export function pageState(text) {
  if (typeof text !== "string") return null;
  if (text.includes(STUBBED)) return "stub";
  if (!HEAD.test(text)) return null;
  return text.includes(TRIMMED) ? "trimmed" : "live";
}

const norm = (line) => line.replace(REF, "").trim();

/** 一份页面内容里的行，去掉引用号：给更早的页面比对用。 */
export function pageLines(text) {
  const lines = new Set();
  for (const line of bodyOf(text).body) {
    const key = norm(line);
    if (key !== "" && !key.startsWith("…（")) lines.add(key);
  }
  return lines;
}

/** 页头（之前的步骤结果、profile、url、title、scroll）和正文各行。 */
function bodyOf(text) {
  const lines = text.split("\n");
  const at = lines.findIndex((line, i) => line.startsWith("url: ") && (lines[i + 1] ?? "").startsWith("title: "));
  if (at < 0) return { head: lines, body: [] };
  const end = (lines[at + 2] ?? "").startsWith("scroll: ") ? at + 3 : at + 2;
  return { head: lines.slice(0, end), body: lines.slice(end) };
}

/**
 * 这一轮里过期的页面：留下后面的页面里没有的正文和链接。
 * @param text - 页面内容。
 * @param later - 后面各份页面内容的行（pageLines）。
 */
export function trimPage(text, later) {
  const { head, body } = bodyOf(text);
  const kept = [];
  let same = 0;
  let controls = 0;
  for (const line of body) {
    const key = norm(line);
    if (key === "" || key.startsWith("…（")) continue;
    if (later.has(key)) same += 1;
    else if (key !== line.trim() && !key.startsWith("link ")) controls += 1;
    else kept.push(key);
  }
  const note = `${TRIMMED}以上是当时页面上、后面读到的页面里没有的内容；与后面相同的 ${same} 行、${controls} 个按钮和输入框已省略，引用号全部失效，要操作先重新读页面）`;
  return [...head, "", ...kept, note].join("\n");
}

/** 已经答复过的旧页面：只留网址、标题和一句开头。 */
export function stubPage(text) {
  const { head, body } = bodyOf(text);
  const said = body.filter((line) => line.startsWith("text: ") || /^heading\d /.test(line)).map((line) => line.replace(/^text: |^heading\d /, "")).join(" ");
  const excerpt = Array.from(said).slice(0, EXCERPT).join("");
  const kept = head.filter((line) => !line.startsWith("scroll: "));
  return [...kept, `${STUBBED}${excerpt === "" ? "" : `；开头是：${excerpt}${said.length > excerpt.length ? "…" : ""}`}。要用就重新打开这个网址）`].join("\n");
}

/**
 * 这一步要换哪些节点。纯函数。
 * @param nodes - 当前对话里的节点，按顺序：{ kind: 'page'|'reply'|'other', text?, chars, sent }。
 *   page 是一份页面内容（text）；reply 是助手不带工具调用的答复；sent 表示上一次请求里已经有它。
 * @param cold - 缓存已经过期：能换的都换。
 * @returns [{ index, text, saved }]，按顺序。
 */
export function plan(nodes, { cold = false } = {}) {
  const pages = nodes.map((node, index) => ({ node, index })).filter(({ node }) => node.kind === "page" && pageState(node.text) !== null);
  if (pages.length < 2) return [];
  const lastPage = pages.at(-1).index;
  const lastReply = nodes.findLastIndex((node) => node.kind === "reply");
  const candidates = [];
  for (const { node, index } of pages) {
    if (index >= lastPage) continue;
    const state = pageState(node.text);
    let text;
    if (index < lastReply) {
      if (state === "stub") continue;
      text = stubPage(node.text);
    } else {
      if (state !== "live") continue;
      const later = new Set();
      for (const other of pages) if (other.index > index && pageState(other.node.text) !== "stub") for (const line of pageLines(other.node.text)) later.add(line);
      text = trimPage(node.text, later);
    }
    const saved = node.text.length - text.length;
    if (saved >= MIN_SAVED) candidates.push({ index, text, saved });
  }
  if (cold || candidates.length === 0) return candidates;
  // 从最早一份划算的开始换：它后面已经发过的内容都要按原价重读，从它起省下的字数要抵得过。
  const smaller = new Map(candidates.map((candidate) => [candidate.index, candidate.text.length]));
  for (let first = 0; first < candidates.length; first += 1) {
    const from = candidates[first].index;
    let reread = 0;
    for (let index = from; index < nodes.length; index += 1) if (nodes[index].sent) reread += smaller.get(index) ?? nodes[index].chars;
    const saved = candidates.slice(first).reduce((total, candidate) => total + candidate.saved, 0);
    if (reread <= saved * REREAD_RATIO) return candidates.slice(first);
  }
  return [];
}

const deepFreeze = (value) => {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
};
const charsOf = (content) => (Array.isArray(content) ? content : []).reduce((total, block) => total + (typeof block?.text === "string" ? block.text.length : block?.type === "tool-call" ? String(block.arguments ?? "").length + String(block.name ?? "").length : 0), 0);

/**
 * 在每一步之前收尾这个会话里过期的页面内容。
 * @param ctx - 插件上下文（要有 tokenMeter 才动）。
 * @param options.now - 测试用。
 * @returns 测试用的 { prune(session) }。
 */
export function install(ctx, { now = Date.now } = {}) {
  /** 上一次看这个会话的时间，和那时对话里有的节点：区分哪些已经发给过模型。 */
  const seen = new Map();

  function prune(session) {
    const meter = ctx.get("tokenMeter");
    const seqs = session?.surface?.nodes;
    if (meter === undefined || seqs === undefined || typeof session.eventAt !== "function") return [];
    const prior = seen.get(session.id);
    const names = new Map();
    const nodes = [];
    let latest = 0;
    for (const seq of [...seqs]) {
      const event = session.eventAt(seq);
      latest = Math.max(latest, Number(event?.time ?? 0));
      const node = { seq, event, kind: "other", chars: 0, sent: prior === undefined || prior.seqs.has(seq) };
      if (event?.type === "assistant/message") {
        const content = event.data?.message?.content ?? [];
        let calls = 0;
        for (const block of content) if (block?.type === "tool-call") { calls += 1; names.set(block.id, block.name); }
        node.chars = charsOf(content);
        if (calls === 0 && node.chars > 0) node.kind = "reply";
      } else if (event?.type === "tool/result") {
        const message = session.deriveEventMessage(event);
        node.chars = charsOf(message?.content);
        const block = (message?.content ?? []).findIndex((item) => item?.type === "text" && pageState(item.text) !== null);
        if (block >= 0 && message.isError !== true && PAGE_TOOLS.has(names.get(message.toolCallId))) Object.assign(node, { kind: "page", text: message.content[block].text, message, block });
      } else {
        // 其余节点（用户消息、检查点……）只算大小：换前面的页面时，它们也要重读。
        try { node.chars = charsOf(session.deriveEventMessage(event)?.content); } catch {}
      }
      nodes.push(node);
    }
    // 这次运行里还没看过这个会话，就按它最后一条消息的时间算。
    const cold = now() - (prior?.at ?? latest) > COLD_MS;
    const done = [];
    for (const { index, text, saved } of plan(nodes, { cold })) {
      const { seq, event, message, block } = nodes[index];
      const content = message.content.map((item, at) => (at === block ? { ...item, text } : item));
      session.append("compaction/prune", { shadowedRange: { start: seq, end: seq }, shadowedSeqs: [seq], shadowedTokenCount: meter.estimateMessage(message) });
      session.append("tool/result", { ...event.data, message: deepFreeze(structuredClone({ ...message, content })) }, { surfaceOp: { op: "replace", startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] });
      done.push({ seq, saved });
    }
    seen.set(session.id, { at: now(), seqs: new Set(session.surface.nodes) });
    return done;
  }

  ctx.on("agent/pre-step", async (payload, next) => {
    try {
      const done = prune(payload?.agent?.session);
      if (done.length > 0) ctx.logger?.info?.(`qiao-browser: ${done.length} earlier page(s) made smaller in ${payload.agent.session.id}, ${done.reduce((total, item) => total + item.saved, 0)} characters`);
    } catch (error) {
      ctx.logger?.warn?.(`qiao-browser: earlier pages left as they are: ${error instanceof Error ? error.message : String(error)}`);
    }
    return next();
  });
  return { prune };
}
