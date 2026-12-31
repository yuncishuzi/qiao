// Earlier tool results made smaller (2026-11-15). A tool result stays in the conversation
// and is sent again with every later request: on prod 11-07..15 results were 30% of the
// credits, bash alone 9%, the IM CLIs, the knowledge base's MCP tools and web_fetch most of
// the rest (browser pages are dsh-qiao-browser's lib/stale-pages.js).
//
// Once the assistant has answered after a big result, the turn that needed it is over: the
// result keeps its beginning and a note that the rest was left out and how to get it again.
// Results of the turn still running are never touched, and neither are a few tools whose
// result is guidance or memory rather than output (skills, recall, load_tools…).
//
// Rewriting an earlier message loses the provider's cache from there on: everything after it
// is read again at full price. So it is done only when it pays — what is saved covers what
// is read again — or when the cache is gone anyway (the last request was ten minutes ago).
// Each result is shortened once.
//
// The replacement follows dsh's own tool-result pruner (dsh-compaction-tool-result-pruner),
// as stale-pages does: a compaction/prune event, then a tool/result that replaces the node.
// The original event stays in the session log; token counts follow the replacement.


/** The note a shortened result ends with: seen, it is not shortened again. */
export const SHORTENED = '（这是之前一轮的工具结果'
/** Results shorter than this are left whole. */
export const MIN_CHARS = 4000
/** How much of the beginning stays. */
export const KEEP_CHARS = 1200
/** What is read again at full price may be at most this many times what is saved (cache reads cost a tenth). */
const REREAD_RATIO = 3
/** The cache counts as gone this long after the last request. */
export const COLD_MS = 10 * 60 * 1000

/** Results that are guidance, memory or pages handled elsewhere. */
const KEEP_TOOLS = /^(skill|load_tools|remember|recall|forget|read_image|todo_write|present|ask_user|ask_user_question|browser_tab_.*)$/

/** A result's beginning, cut at a line end, and the note. Pure. */
export function shorten(text, tool) {
  let head = Array.from(text).slice(0, KEEP_CHARS).join('')
  const cut = head.lastIndexOf('\n')
  if (cut > KEEP_CHARS / 2) head = head.slice(0, cut)
  const left = text.length - head.length
  return `${head}\n…\n${SHORTENED}，后面的 ${left} 字已省略。要用就重新运行 ${tool}）`
}

/**
 * Which nodes to shorten before this step. Pure.
 * @param nodes - the conversation's nodes in order: { kind: 'result'|'reply'|'other', text?, tool?, chars, sent }.
 *   result is a tool result that may be shortened; reply an assistant message with no tool call;
 *   sent: the last request already had it.
 * @param cold - the cache is gone: everything that can be shortened is.
 * @returns [{ index, text, saved }], in order.
 */
export function plan(nodes, { cold = false } = {}) {
  const lastReply = nodes.findLastIndex(node => node.kind === 'reply')
  const candidates = []
  for (let index = 0; index < lastReply; index += 1) {
    const node = nodes[index]
    if (node.kind !== 'result' || node.text.length < MIN_CHARS || node.text.includes(SHORTENED)) continue
    const text = shorten(node.text, node.tool)
    candidates.push({ index, text, saved: node.text.length - text.length })
  }
  if (cold || candidates.length === 0) return candidates
  // From the earliest one that pays: everything already sent after it is read again.
  const smaller = new Map(candidates.map(candidate => [candidate.index, candidate.text.length]))
  for (let first = 0; first < candidates.length; first += 1) {
    let reread = 0
    for (let index = candidates[first].index; index < nodes.length; index += 1) if (nodes[index].sent) reread += smaller.get(index) ?? nodes[index].chars
    const saved = candidates.slice(first).reduce((total, candidate) => total + candidate.saved, 0)
    if (reread <= saved * REREAD_RATIO) return candidates.slice(first)
  }
  return []
}

const deepFreeze = (value) => {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}
const charsOf = content => (Array.isArray(content) ? content : []).reduce((total, block) => total + (typeof block?.text === 'string' ? block.text.length : block?.type === 'tool-call' ? String(block.arguments ?? '').length + String(block.name ?? '').length : 0), 0)

/**
 * Shorten a Session's earlier tool results before each step.
 * @param ctx - the plugin context (needs tokenMeter to do anything).
 * @param options.now - for tests.
 * @returns { prune(session) }, for tests.
 */
// `on(sessionId)`: whether a Session's earlier results may be shortened (Agent mode's; a Bot's are left whole).
export function installOn(ctx, { now = Date.now, on = () => true } = {}) {
  /** When each Session was last looked at, and the nodes it had then: what the model has seen. */
  const seen = new Map()

  function prune(session) {
    const meter = ctx.get('tokenMeter')
    const seqs = session?.surface?.nodes
    if (meter === undefined || seqs === undefined || typeof session.eventAt !== 'function' || !on(session.id)) return []
    const prior = seen.get(session.id)
    const names = new Map()
    const nodes = []
    let latest = 0
    for (const seq of [...seqs]) {
      const event = session.eventAt(seq)
      latest = Math.max(latest, Number(event?.time ?? 0))
      const node = { seq, event, kind: 'other', chars: 0, sent: prior === undefined || prior.seqs.has(seq) }
      if (event?.type === 'assistant/message') {
        const content = event.data?.message?.content ?? []
        let calls = 0
        for (const block of content) if (block?.type === 'tool-call') { calls += 1; names.set(block.id, block.name) }
        node.chars = charsOf(content)
        if (calls === 0 && node.chars > 0) node.kind = 'reply'
      } else if (event?.type === 'tool/result') {
        const message = session.deriveEventMessage(event)
        const content = message?.content ?? []
        node.chars = charsOf(content)
        const tool = names.get(message?.toolCallId)
        // One text block and nothing else (an image, a file) is the shape that can be shortened.
        if (content.length === 1 && content[0]?.type === 'text' && message.isError !== true && typeof tool === 'string' && !KEEP_TOOLS.test(tool)) Object.assign(node, { kind: 'result', text: content[0].text, tool, message })
      } else {
        try { node.chars = charsOf(session.deriveEventMessage(event)?.content) } catch {}
      }
      nodes.push(node)
    }
    const cold = now() - (prior?.at ?? latest) > COLD_MS
    const done = []
    for (const { index, text, saved } of plan(nodes, { cold })) {
      const { seq, event, message } = nodes[index]
      session.append('compaction/prune', { shadowedRange: { start: seq, end: seq }, shadowedSeqs: [seq], shadowedTokenCount: meter.estimateMessage(message) })
      session.append('tool/result', { ...event.data, message: deepFreeze(structuredClone({ ...message, content: [{ ...message.content[0], text }] })) }, { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })
      done.push({ seq, saved })
    }
    seen.set(session.id, { at: now(), seqs: new Set(session.surface.nodes) })
    return done
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      const done = prune(payload?.agent?.session)
      if (done.length > 0) ctx.logger?.info?.(`qiao: ${done.length} earlier tool result(s) shortened in ${payload.agent.session.id}, ${done.reduce((total, item) => total + item.saved, 0)} characters`)
    } catch (error) {
      ctx.logger?.warn?.(`qiao: earlier tool results left as they are: ${error instanceof Error ? error.message : String(error)}`)
    }
    return next()
  })
  return { prune }
}

export function install(rt) {
  installOn(rt.ctx, { on: sessionId => rt.isBotSession?.(sessionId) !== true })
}
