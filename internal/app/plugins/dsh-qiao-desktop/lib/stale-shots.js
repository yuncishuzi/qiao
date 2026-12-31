/**
 * 旧截图的收尾：desktop 的结果里带了截图（shot: true、看了截图核对），截图就留在对话里，之后每一次请求都要重发、
 * 让模型再看一遍。12-21 快捷输入实测（同一个模型，今天 49 个会话）：对话里没有截图时一步 p50 1.2 秒、p90 2.5 秒，
 * 有一张 2.0 / 5.6 秒，两张以上 2.8 / 8.8 秒；一个会话里留着两张带鱼屏截图，后面十来步每步 9–15 秒。
 *
 * 每一步之前看一遍，把过期的截图换成一句话：
 * - 后面又有 desktop 结果带了截图：前面的是旧画面，换掉（最新的那张留着）；
 * - 这张截图之后助手已经答复过（那一轮说完了）：也换掉，下一轮要看画面就重新 observe shot: true。
 * 这一步要看的那张（最新的、还没答复过）一直留着。
 *
 * 换掉前面的消息会让提供商的缓存从那里失效，后面的字要按原价重读一次；但截图让之后每一步都慢几秒，
 * 换一次就省下来，所以不像旧页面那样算划不划算。每张截图只换一次。
 *
 * 换法照 dsh 自己的工具结果裁剪（dsh-compaction-tool-result-pruner），和 dsh-qiao-browser 的 stale-pages 一样：
 * 先记一条 compaction/prune，再追加一条替换原节点的 tool/result。原来的事件还在会话记录里。
 *
 * 快捷输入的会话（install 的 slimTrees 回 true）再多收一样：答复过的那几轮里，长的 desktop 结果（大半是界面树）
 * 按结构切：界面描述之前的结论、做了什么、没做什么，和 query 读回附在最后的行留着，界面描述换成一句「界面已省略」。12-21 快捷输入实测：接着上一件的轮次里，
 * 前几轮的 desktop 结果 p50 5.4 千字、p90 2.5 万字、最多 7 万字，下一句是另一件事，用不上旧界面；要看就重新 observe。
 * 只在一轮的第一步（pre-step 的 step === 1）收界面：一轮里模型答复过一句、又因为插话、纠正、steer 接着做的，
 * 这一轮刚读到的界面还要用，不收。和截图在同一遍里换；一轮里先因为有了新截图被换过一次的，下一轮第一步还会再收一次界面，
 * 所以一个节点最多换两次（缓存各从那里断一次）。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */

/** 换掉的截图留下的一句话：见到就知道这里原来有截图。 */
export const SHOT_GONE = "（这里原来有一张截图，是之前的画面，已省略；要看现在的画面就 observe 加 shot: true）";
/** 收起来的旧界面留下的一句话。 */
export const TREE_GONE = "（这是之前一轮的结果，界面内容已省略；要看现在的界面就重新 observe）";
/** desktop 结果的字数超过这些才收（收完留下的不超过 BRIEF_MAX，不会再被收一次）。 */
export const TREE_MIN = 1200;
const BRIEF_MAX = 600;
const SHOT_TOOLS = new Set(["desktop"]);

const isImage = (block) => block?.type === "image";
const textOf = (content) => content.filter((block) => block?.type === "text").map((block) => String(block.text ?? "")).join("\n");

/**
 * 这一步要换掉的节点。纯函数。
 * @param nodes - 对话里的节点，按顺序：{ kind: 'shot'|'reply'|'other', long? }。shot 是带截图的 desktop 结果；
 *   reply 是助手不带工具调用的答复；long 是字数够收的 desktop 结果（只在收界面的会话里标）。
 * @returns 要换的节点下标，按顺序。
 */
export function plan(nodes) {
  const lastShot = nodes.findLastIndex((node) => node.kind === "shot");
  const lastReply = nodes.findLastIndex((node) => node.kind === "reply");
  const out = [];
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if ((node.kind === "shot" && (index < lastShot || index < lastReply)) || (node.long && index < lastReply)) out.push(index);
  }
  return out;
}

/**
 * 界面描述从这些行开始（lib/run.js 的 windowLine「窗口：「…」」、整窗「现在的窗口：」、只给变化的「界面变化：」，
 * 以及「界面变化较大，…现在的窗口：」）：它们之前的是结论、做了什么、没做什么，之后到附录之前都是界面。
 */
const VIEW_START = /^(窗口：「|现在的窗口：|界面变化：|界面变化较大，)/u;
/** act / task 的 query、读表格附在结果最后的那几行从这里开始（lib/run.js 收尾附的）。 */
const TAIL_START = /^(按「.*」找到的行：|「.*」在现在的窗口里一行都没找到|读表格算出的：)/u;
const LINE_MAX = 400;

const clipLine = (line) => (line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}…` : line);
/** 按顺序取到 budget 字为止；第一行总留（截到 LINE_MAX）。 */
function take(lines, budget, { first = false } = {}) {
  const kept = [];
  let size = 0;
  for (const line of lines) {
    const cut = clipLine(line);
    if (size + cut.length > budget && !(first && kept.length === 0)) { kept.push("…"); break; }
    kept.push(cut);
    size += cut.length + 1;
  }
  return { kept, size };
}

/**
 * 答复过的一轮里的 desktop 结果收成几行，按结构切：界面描述之前的行（结论 ✔ ✘、✓ ✗ ⚠、没做：、全部做完、插话停下、
 * ↳ 有一行没成、超时停下……）都留，界面描述丢掉，query / 读表格附在最后的那几行也留；合起来约 BRIEF_MAX 字，单行最多 LINE_MAX 字。
 * 后面跟 TREE_GONE；截图换成 SHOT_GONE。纯函数。
 */
export function brief(content) {
  const lines = textOf(content).split("\n");
  let view = lines.findIndex((line) => VIEW_START.test(line.trim()));
  if (view < 0) view = lines.length;
  const tailAt = lines.findIndex((line, index) => index >= view && TAIL_START.test(line.trim()));
  const head = lines.slice(0, view).map((line) => line.trim()).filter(Boolean);
  const tail = tailAt < 0 ? [] : lines.slice(tailAt).map((line) => line.trim()).filter(Boolean);
  // 附录（读回来的答案）先留出一块，剩下的给前面的结论
  const tailSize = tail.reduce((sum, line) => sum + clipLine(line).length + 1, 0);
  const front = take(head, BRIEF_MAX - Math.min(tailSize, BRIEF_MAX / 2), { first: true });
  const back = take(tail, Math.max(BRIEF_MAX - front.size, BRIEF_MAX / 2), { first: true });
  const out = [{ type: "text", text: [...front.kept, ...back.kept, TREE_GONE].join("\n") }];
  if (content.some(isImage)) out.push({ type: "text", text: SHOT_GONE });
  return out;
}

/** 结果里的截图换成一句话（几张连在一起的只留一句）。纯函数。 */
export function dropShots(content) {
  const out = [];
  for (const block of content) {
    if (!isImage(block)) out.push(block);
    else if (!(out.at(-1)?.type === "text" && out.at(-1).text === SHOT_GONE)) out.push({ type: "text", text: SHOT_GONE });
  }
  return out;
}

const deepFreeze = (value) => {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
};

/**
 * 在每一步之前换掉这个会话里过期的截图（快捷输入的会话再收答复过的界面）。
 * @param ctx - 插件上下文（要有 tokenMeter 才动，和 stale-pages 一样）。
 * @param options.slimTrees - (session) → 这个会话收不收答复过的 desktop 长结果（index.js 给：快捷输入的会话）。
 * @param options.log - (session, 换了几个, 少了多少字) → 开发版记数（index.js 只在开发版、非无痕时给）；不记内容。
 * @returns 测试用的 { prune(session, { step }) }：step 是这一轮的第几步，1 才收界面。
 */
export function install(ctx, { slimTrees = () => false, log = null } = {}) {
  let saved = 0;
  function prune(session, { step } = {}) {
    saved = 0;
    const meter = ctx.get("tokenMeter");
    const seqs = session?.surface?.nodes;
    if (meter === undefined || seqs === undefined || typeof session.eventAt !== "function") return [];
    let trees = false;
    // 界面只在一轮的第一步收：同一轮后面的步（答复后又被插话、纠正接着做）还要用刚读到的界面
    if (step === 1) {
      try { trees = slimTrees(session) === true; } catch { trees = false; }
    }
    const names = new Map();
    const nodes = [];
    for (const seq of [...seqs]) {
      const event = session.eventAt(seq);
      const node = { seq, event, kind: "other" };
      if (event?.type === "assistant/message") {
        const content = event.data?.message?.content ?? [];
        let calls = 0;
        for (const block of content) if (block?.type === "tool-call") { calls += 1; names.set(block.id, block.name); }
        if (calls === 0 && content.some((block) => block?.type === "text" && String(block.text ?? "").trim() !== "")) node.kind = "reply";
      } else if (event?.type === "tool/result") {
        const message = session.deriveEventMessage(event);
        if (SHOT_TOOLS.has(names.get(message?.toolCallId))) {
          const content = message?.content ?? [];
          if (content.some(isImage)) Object.assign(node, { kind: "shot", message });
          if (trees && textOf(content).length > TREE_MIN) Object.assign(node, { long: true, message });
        }
      }
      nodes.push(node);
    }
    const lastReply = nodes.findLastIndex((node) => node.kind === "reply");
    const done = [];
    for (const index of plan(nodes)) {
      const { seq, event, message, long } = nodes[index];
      const content = long && index < lastReply ? brief(message.content) : dropShots(message.content);
      saved += Math.max(0, textOf(message.content).length - textOf(content).length);
      session.append("compaction/prune", { shadowedRange: { start: seq, end: seq }, shadowedSeqs: [seq], shadowedTokenCount: meter.estimateMessage(message) });
      session.append("tool/result", { ...event.data, message: deepFreeze(structuredClone({ ...message, content })) }, { surfaceOp: { op: "replace", startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] });
      done.push(seq);
    }
    return done;
  }

  ctx.on("agent/pre-step", async (payload, next) => {
    try {
      const session = payload?.agent?.session;
      const done = prune(session, { step: payload?.step });
      if (done.length > 0) {
        ctx.logger?.info?.(`qiao-desktop: ${done.length} earlier desktop result(s) shortened in ${session.id}`);
        log?.(session, done.length, saved);
      }
    } catch (error) {
      ctx.logger?.warn?.(`qiao-desktop: earlier screenshots left as they are: ${error instanceof Error ? error.message : String(error)}`);
    }
    return next();
  });
  return { prune };
}
