// Approvals. A member's group Session is hidden, so DSH's approval card never shows
// there and the turn would wait forever: Qiao answers those requests itself, from
// the group chat. A Bot's own chat keeps DSH's card; its requests are only noted, so
// the team view can say who is waiting.
import { randomUUID } from 'node:crypto'
import { redact } from '../../../dsh-qiao-guard/lib/redact.js'

const redactDetail = detail => ({ ...detail, ...(typeof detail.code === 'string' ? { code: redact(detail.code) } : {}), ...(Array.isArray(detail.argv) ? { argv: detail.argv.map(arg => redact(arg)) } : {}) })

// 'request': 「这次都可以」 on a host's bottom-line card (qiao/outward.js, §20.2-10b), only where the card offers it.
const OUTCOMES = { allow: 'allowed-once', reject: 'rejected', request: 'allowed-request' }

// What kind of card a request puts up, for the usage insights: the host's own kinds, else dsh's (an escalation or other).
const cardKindOf = (request) => {
  if (request?.qiaoMember?.account) return 'member'
  if (request?.qiaoGrant === true) return 'grant'
  if (typeof request?.qiaoOutward?.kind === 'string') return request.qiaoOutward.kind
  return /^escalate sandbox\b/.test(String(request?.reason ?? '')) ? 'escalate' : 'dsh'
}

export function install(rt) {
  const { ctx } = rt
  /** @type {Map<string, {id:string, sessionId:string, botId:string, roomId?:string, tool:string, reason:string, detail:{text?:string, code?:string}, at:number, answer?:(outcome:string)=>void}>} */
  const pending = new Map()

  // Ahead of DSH's own answerer, which would hold a hidden Session's request unseen.
  const answerRequest = (request, next) => {
    const sessionId = request.agent?.session?.id ?? request.agent?.id
    const owner = sessionId === undefined ? undefined : rt.groupOwners.get(sessionId)
    const botId = owner?.botId ?? (sessionId === undefined ? undefined : rt.chatOwners.get(sessionId))
    if (botId === undefined) return next()
    const id = randomUUID()
    const entry = {
      id,
      sessionId,
      botId,
      ...(owner ? { roomId: owner.roomId } : {}),
      tool: String(request.toolName ?? ''),
      reason: redact(String(request.reason ?? '')).slice(0, 500),
      ...(request.displayReason?.zh || request.displayReason?.en ? { display: { zh: redact(String(request.displayReason.zh ?? request.displayReason.en)).slice(0, 500), en: redact(String(request.displayReason.en ?? request.displayReason.zh)).slice(0, 500) } } : {}),
      // Qiao: what the card shows, secrets hidden (turns.js callDetailShown, dsh-qiao-guard/lib/redact.js).
      // What decides ("always allow" below) reads the call as it is (fifth review A1).
      detail: rt.callDetailShown?.(sessionId, request.callId) ?? redactDetail(rt.callDetail?.(sessionId, request.callId) ?? {}),
      at: Date.now(),
      ...(request.qiaoClaim === true ? { claim: true } : {}),
      ...(request.qiaoThisRequest === true ? { thisRequest: true } : {}),
      // Qiao: the host's card confirming a standing grant (qiao/grants.js): 执行 / 先不, no "always".
      ...(request.qiaoGrant === true ? { grant: true } : {}),
      // Qiao: the host's card on an outward action (qiao/outward.js): 执行 / 先不, no "always".
      ...(request.qiaoOutward?.kind ? { outward: { kind: String(request.qiaoOutward.kind), ...(typeof request.qiaoOutward.command === 'string' ? { command: redact(request.qiaoOutward.command).slice(0, 2000) } : {}) } } : {}),
      // Qiao: work a colleague started in a shared group (qiao/member-approvals.js).
      ...(request.qiaoMember?.account ? { member: { account: String(request.qiaoMember.account), name: String(request.qiaoMember.name ?? ''), roomId: String(request.qiaoMember.roomId ?? ''), ...(request.qiaoMember.rule ? { rule: request.qiaoMember.rule } : {}) } } : {}),
    }
    // The "always allow" rule a click would save (qiao/approval-rules.js), worked out now from the call as
    // it is and the request's own reason, never from the card's hidden copy.
    // Qiao: 「以后这类不用问」 on a bottom-line card (qiao/outward.js, qiao/sheet.js, qiao/grants.js; §20, user 12-12): the
    // grant a click keeps, as narrow as the card. Never for a colleague's work; in a group only on the host's own
    // bottom-line cards (user 12-12: the grant is for this Bot), every other card keeps the old no-"always"-in-groups rule.
    const offer = request.qiaoAlwaysGrant !== null && typeof request.qiaoAlwaysGrant === 'object' && typeof request.qiaoAlwaysGrant.id === 'string' && entry.member === undefined && (entry.roomId === undefined || request.qiaoOutward?.kind !== undefined) ? request.qiaoAlwaysGrant : undefined
    if (offer !== undefined) entry.qiaoOffer = offer
    entry.qiaoAlways = offer !== undefined
      ? { always: { tool: 'outward', label: String(offer.label ?? ''), ...(offer.labelEn ? { labelEn: String(offer.labelEn) } : {}) }, alwaysKind: true, ...(offer.kind === 'folder' && offer.linked === true ? { alwaysFolder: true } : {}) }
      : rt.alwaysOf?.({ ...entry, reason: String(request.reason ?? '').slice(0, 500), detail: rt.callDetail?.(sessionId, request.callId) ?? {} }) ?? {}
    pending.set(id, entry)
    // Qiao: the user sees this card (qiao/grants.js keeps a short pass only from an answer given here).
    request.qiaoCardShown = true
    // Qiao: counted for the usage insights (qiao/insights.js CARD_KINDS), kind only.
    rt.qiaoInsightsCard?.('shown', cardKindOf(request), sessionId)
    // Qiao: a technical request gets a plain explanation for the card (qiao/approval-plain.js).
    rt.qiaoApprovalOpened?.(entry)
    rt.noteApproval?.(sessionId, { tool: entry.tool, reason: entry.reason.slice(0, 200) })
    const settled = () => {
      pending.delete(id)
      rt.noteApproval?.(sessionId, undefined)
    }
    rt.yieldRoomTurn?.(sessionId)
    return new Promise((resolve) => {
      entry.answer = (outcome) => {
        if (!pending.has(id)) return
        rt.qiaoInsightsCard?.('answer', outcome)
        settled()
        resolve(outcome)
      }
      if (request.signal?.aborted) entry.answer('cancelled')
      request.signal?.addEventListener('abort', () => entry.answer('cancelled'), { once: true })
    })
  }
  ctx.on('approval/request', answerRequest, { prepend: true })
  rt.askUserApproval = request => answerRequest(request, () => 'unavailable')

  const approvalsView = () => [...pending.values()].map(({ answer, qiaoAlways, qiaoOffer, ...entry }) => ({ ...entry, answerable: answer !== undefined, ...(answer !== undefined ? qiaoAlways ?? {} : {}) }))
  // The grant a card's 「以后这类不用问」 keeps (qiao/approval-rules.js allowAlways), never shown to the client.
  const approvalOffer = id => pending.get(String(id ?? ''))?.qiaoOffer
  const waitsForApproval = sessionId => [...pending.values()].some(entry => entry.sessionId === sessionId)

  function answerApproval(id, choice) {
    const entry = pending.get(String(id ?? ''))
    if (entry?.answer === undefined) throw Object.assign(new Error('This approval is no longer open'), { code: 'bot/stale' })
    const outcome = OUTCOMES[choice]
    if (outcome === undefined || (choice === 'request' && entry.thisRequest !== true)) throw Object.assign(new Error('Choose allow or reject'), { code: 'bot/invalid' })
    entry.answer(outcome)
  }

  // A group Session that leaves its group has no card left to answer from.
  const cancelApprovals = (sessionId) => {
    for (const entry of pending.values()) {
      if (entry.sessionId === sessionId) entry.answer?.('cancelled')
    }
  }

  Object.assign(rt, { approvalsView, approvalOffer, waitsForApproval, answerApproval, cancelApprovals })
}
