// A quick answer stays quick (preview 12-16, user: 「快答模式试试效果，好的话可以留着」). The user asked 小巧 to have
// 苏木 list three things onboarding could do better, "都直接回我，不用写文件"; 苏木 (effort max) read Qiao's source for
// nine minutes, 60-odd greps and reads, its context at 130K, and 陆离's step waited behind it. The size of the work
// is in the user's words, not in the hand-off the lead wrote ("具体一点、覆盖不同阶段").
//
// So the host reads the user's request a piece of work belongs to (the root of its hand-offs, qiao/flow.js):
// - Words that ask for a short answer or a view (直接回我, 说几句, 一两句, 你觉得, 看法, 简单说, in a few lines …),
//   and no words that ask for a lookup or a change (查一下, 核对, 改, 修, 写个文件 …): a quick answer.
// - The Bot that takes a piece of it is told so in its turn's note (qiao/turn-guide.js): answer from what it knows.
// - Past QUICK_TOOLS tool calls in that turn, its next calls are refused with: answer now with what you have.
// A piece the lead or the user asked to look something up is never quick: the words decide, and when unsure it is
// not quick.
export const QUICK_TOOLS = 5

const QUICK = /(直接(回|告诉|说|答)|简单(说|讲|答|回)|(说|讲|聊)(说|聊|几句)|[一两几三五]+句|你(们)?(觉得|认为|怎么看)|看法|随便说|不用(写|存|出)(文件|报告|文档)|不用展开|\bin (a|one|two|a few|a couple of) (lines?|sentences?|words)\b|\bbriefly\b|\bquick(ly)? (answer|take|thoughts?)\b|\byour (view|take|opinion|thoughts)\b)/i
// Words that ask to look something up, read something or change something; only the verb right after 不用 / 不要 / 别 /
// 无需 is let off (不用写文件), not the rest of the sentence (不要瞎猜先查清楚 still asks to look).
const LOOKUP = /(查|核对|核实|排查|统计|搜|调研|看看|看下|看一下|读|打开|分析|对不对|有没有问题|什么原因|为什么|测一下|跑一下|运行|部署|修复|修改|改一下|改成|改掉|改代码|下载|发布|\b(look (it |this )?up|look at|check|investigate|search|audit|analy[sz]e|why|fix|run|deploy|edit|change|open|read)\b)/i
const NEGATED = /(不用|不要|无需|不必|不需要|没必要)(再)?((写|存|出|发|建|做|生成|展开)(成|一[份个])?(文件|文档|报告|表格?|PPT|ppt)?|(查|搜|翻|调研)(资料|了|代码|文件)?)|(\bno need to|\bdon't|\bdo not) (write|save|make) (a |any )?(file|document|report)s?/gi

/** Whether the user's words ask for a quick answer. Pure. */
export function quickWords(text) {
  const said = String(text ?? '')
  return QUICK.test(said) && !LOOKUP.test(said.replace(NEGATED, ''))
}

// The tools that look: files, searches, commands, the browser, documents.
export const LOOK_TOOLS = /^(read|glob|grep|list_dir|read_image|bash|pwsh|terminal_open|terminal_send|office|document_read|sheet_read|web_fetch|web_search|recall|qiao_search|read_own_chat|read_group_chat|mcp__.*|browser_.*|cua|cua_.*)$/
export const QUICK_NOTE = words => `The user asked for a quick answer (their words: ${JSON.stringify(String(words).slice(0, 160))}). Answer from what you already know, in a few lines; look at a file only if you cannot answer without it, and do not investigate further.`
export const QUICK_REFUSAL = `Not run: the user asked for a quick answer, and you have looked enough. Answer now with what you have, in a few lines; say what you are unsure of instead of checking more.`

export function install(rt) {
  const { ctx, state } = rt
  const works = () => state.works ?? {}
  // The user's words of the request a turn's work belongs to, or undefined.
  const requestWords = (sessionId) => {
    const info = rt.live?.get(sessionId)?.info
    if (info?.role !== 'request' || typeof info.exchangeId !== 'string') return undefined
    const top = rt.qiaoTopOf?.(info.exchangeId) ?? info.exchangeId
    const root = works()[top]
    if (root?.root !== true) return undefined
    // The user's latest words on it: a request that goes on with "那就按这个改" is no quick answer any more (review 12-16).
    const user = (root.asks ?? []).findLast(ask => ask?.who === 'user' && typeof ask.text === 'string')
    return user?.text ?? (typeof root.ask === 'string' ? root.ask : undefined)
  }
  /** The user's words when the turn `sessionId` runs is a piece of a quick request, else undefined. */
  rt.qiaoQuickWords = (sessionId) => {
    try {
      const words = requestWords(sessionId)
      return words !== undefined && quickWords(words) ? words : undefined
    } catch {
      return undefined
    }
  }
  // Tool calls made in a quick turn, by Session: { turn, n }.
  const counts = new Map()
  ctx.on('tools/pre-execute', async (exec, next) => {
    let refuse = false
    try {
      const sessionId = exec?.agent?.id
      // Only looking counts (reading, searching, commands, the browser): answering back, asking, handing on do not.
      // The desktop tool's own inner cua calls (callId desktop-…) are part of one desktop call, not more looking.
      const inner = String(exec?.callId ?? '').startsWith('desktop-')
      if (typeof sessionId === 'string' && !inner && LOOK_TOOLS.test(String(exec?.name ?? '')) && rt.qiaoQuickWords(sessionId) !== undefined) {
        const turn = rt.live?.get(sessionId)?.turn
        const count = counts.get(sessionId)
        const n = count !== undefined && turn !== undefined && count.turn === turn ? count.n + 1 : 1
        counts.set(sessionId, { turn, n })
        if (counts.size > 200) counts.delete(counts.keys().next().value)
        refuse = n > QUICK_TOOLS
      }
    } catch {
      refuse = false
    }
    return refuse ? { kind: 'deny', reason: QUICK_REFUSAL } : next()
  })
}
