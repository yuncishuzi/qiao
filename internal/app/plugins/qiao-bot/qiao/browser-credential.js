// The password card (Bot spec §33): a Bot at a sign-in page asks for the
// account and password, or a one-time code, with a card in its chat
// (browser_tab_credential). The user types them into the card, never into the
// chat. The page sends them here (credential-submit), and this passes them
// straight on to the shell's loopback endpoint (QIAO_BROWSER_API,
// browser_credentials.go). The shell types them into the fields of that
// Session's tab and, when the user ticks it, keeps the password in the system
// keychain. Nothing here writes them down: not state.json, not the Session,
// not a log. The Bot gets the card's answer with the account masked, and
// fills a saved password later with browser_tab_act action "login".
//
// The settings page lists and deletes what is saved (credentials,
// credential-delete). Phones and other computers answer the card over the
// same relayed api/bot call as other cards (end-to-end encrypted).
import { randomUUID } from 'node:crypto'
import { defineTool } from '../src/dsh/dsh-tools.js'
import { questionReply } from '../src/host/parts.js'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { output } from '../src/host/tools.js'
import { hasCredentialCard } from './browser-handoff.js'

export const CREDENTIAL_TOOL = 'browser_tab_credential'
export const CREDENTIAL_KINDS = ['password', 'code']
export const CREDENTIAL_ENDPOINTS = new Set(['credential-submit', 'credentials', 'credential-delete'])
/** The browser tools after which Qiao itself puts the card up on a sign-in page (autoCard). */
export const AUTO_CARD_TOOLS = new Set(['browser_tab_open', 'browser_tab_observe'])
/** After the card was put up by itself for a site, not again for that site in the same chat for this long. */
export const AUTO_CARD_QUIET_MS = 6 * 60 * 60 * 1000

const MAX_FIELD = 512
const CJK = /[⺀-鿿豈-﫿＀-￯]/

const invalid = message => Object.assign(new Error(message), { code: 'bot/invalid' })
const refused = message => Object.assign(new Error(message), { code: 'bot/refused' })
const unavailable = message => Object.assign(new Error(message), { code: 'bot/unavailable' })

/**
 * The card for one request. `page` is what the shell saw on the Session's tab
 * (credential-page): the host the answer will be typed into, and whether it
 * shows an account box. The question and the cancel label are written in the
 * note's language; `credential` is what the page draws from.
 */
export function credentialCard(args, page, callId) {
  const kind = args.kind === 'code' ? 'code' : 'password'
  // 主机名最长 253 个字符：不截短，填卡时壳按它原样核对网站。
  const host = String(page?.host ?? '').slice(0, 253)
  const note = String(args.note ?? '').trim().slice(0, 500)
  const zh = CJK.test(note) || note === ''
  const question = kind === 'code'
    ? (zh ? `在 ${host} 填验证码` : `Enter the code for ${host}`)
    : (zh ? `在 ${host} 填账号密码` : `Enter the account and password for ${host}`)
  return {
    id: randomUUID(),
    ...(callId ? { callId } : {}),
    question,
    ...(note ? { detail: note } : {}),
    options: [{ label: zh ? '取消' : 'Cancel' }],
    multiSelect: false,
    credential: { kind, host, ...(kind === 'password' ? { account: page?.user !== false } : {}) },
    askedAt: Date.now(),
  }
}

/** The answer the Bot reads (and the chat shows) once the shell filled the page. */
export function filledText(card, value) {
  const zh = card.options?.[0]?.label === '取消'
  const filled = Array.isArray(value?.filled) ? value.filled : []
  if (card.credential?.kind === 'code') return zh ? '验证码已经填进页面' : 'The code is filled in on the page'
  const parts = zh
    ? [filled.includes('username') ? `账号 ${value.username}` : '', filled.includes('password') ? '密码' : ''].filter(Boolean).join(' 和 ')
    : [filled.includes('username') ? `account ${value.username}` : '', filled.includes('password') ? 'password' : ''].filter(Boolean).join(' and ')
  const kept = value?.saved === true
    ? (zh ? '，密码已存进系统钥匙串，下次可以直接用' : '; the password is saved in the system keychain for next time')
    : filled.includes('password') ? '' : (zh ? '，密码 Qiao 先记着，到了密码页用 login 填' : '; Qiao holds the password for the next page (login)')
  return zh ? `已经填进登录页：${parts}${kept}` : `Filled in on the sign-in page: ${parts}${kept}`
}

export function install(rt, options = {}) {
  const { ctx } = rt
  const env = options.env ?? process.env
  const fetchImpl = options.fetch ?? globalThis.fetch

  /** One credential-* op at the shell. Errors come back as the shell wrote them. */
  async function shell(session, op, credential = {}, signal) {
    const api = env.QIAO_BROWSER_API
    if (!api) throw unavailable('This computer has no built-in browser')
    const timeout = AbortSignal.timeout(op === 'fill' ? 120_000 : 20_000)
    const key = rt.browserKeyOf?.(session)
    const response = await fetchImpl(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.QIAO_BROWSER_TOKEN ?? ''}` },
      // Bot 的会话：页面按 Bot 认（qiao/browser-remote.js 的 browserKeyOf），和工具用的是同一个页面。
      body: JSON.stringify({ session, ...(key ? { key } : {}), op: `credential-${op}`, credential }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    const out = await response.json().catch(() => null)
    if (out?.ok !== true) throw refused(String(out?.error ?? `browser ${response.status}`))
    return out.value
  }
  rt.credentialShell = shell

  const field = (value) => {
    if (value === undefined || value === null) return ''
    if (typeof value !== 'string') throw invalid('Not text')
    if (value.length > MAX_FIELD) throw invalid('Too long')
    return value
  }

  /** The page's calls: the card's answer, and the saved list on the settings page. */
  rt.credentialEndpoint = async (endpoint, body, signal) => {
    if (endpoint === 'credentials') return shell('settings', 'list', {}, signal)
    if (endpoint === 'credential-delete') {
      const id = String(body.id ?? '')
      if (!/^[0-9a-f]{8,64}$/.test(id)) throw invalid('Unknown entry')
      return shell('settings', 'delete', { id }, signal)
    }
    // credential-submit
    await rt.load()
    const raw = String(body.sessionId ?? '')
    const sessionId = rt.botOf(raw) ? rt.chatOf(raw) : raw
    const card = rt.own(rt.state.questions, sessionId)
    if (card === undefined || card.id !== body.questionId || card.credential === undefined) throw Object.assign(new Error('This card is no longer open'), { code: 'bot/stale' })
    const kind = card.credential.kind
    const payload = kind === 'code'
      ? { kind, code: field(body.code).trim() }
      : { kind, username: field(body.username).trim(), password: field(body.password), save: body.save === true }
    if (kind === 'code' ? payload.code === '' : payload.password === '') throw invalid('Nothing to fill')
    // 卡片问的是哪个网站：页面那时已经换了网站（Bot 的页面是共用的），壳就不填也不存。
    const value = await shell(sessionId, 'fill', { ...payload, host: String(card.credential.host ?? '') }, signal)
    // Filled: the card is answered. Claimed before queueing so a second answer is refused.
    if (rt.own(rt.state.questions, sessionId)?.id !== card.id) return value
    delete rt.state.questions[sessionId]
    // Work that waits on it waits for its answer now (qiao/waits-user.js).
    rt.qiaoCardTaken?.(sessionId, card)
    const reply = questionReply(card, { custom: filledText(card, value) })
    try {
      await rt.ensureCapabilities?.(sessionId)
      const agent = await rt.resolveAgent(sessionId)
      // The user's own answer (local-agents spec §9.5): only Qiao's page and the user's devices fill a card, and the
      // words are the host's (filledText).
      agent.followup(createUserMessage({ content: [{ type: 'text', text: reply.text }], source: { ...reply.source, qiaoOwner: true } }))
      await ctx.sessions.flush(agent.session)
    } catch (error) {
      rt.state.questions[sessionId] ??= card
      // Not answered after all (qiao/waits-user.js).
      rt.qiaoCardRestored?.(sessionId, card)
      throw error
    }
    await rt.save()
    return { filled: value?.filled ?? [], saved: value?.saved === true }
  }

  // No built-in browser (an older cloud image), or the card turned off (the
  // cloud computer, QIAO_BROWSER_CREDENTIAL=off: no keychain there yet).
  if (!hasCredentialCard(env)) return

  /** A hidden Bot-to-Bot turn shows none of its calls (as ask_user): the card then carries no call id. */
  const hiddenTurn = (id) => {
    const turn = rt.live.get(id)?.turn
    return turn !== undefined && (rt.state.exchangeTurns[id] ?? []).includes(turn)
  }

  // The card by itself (user feedback 12-07: 「进到需要账号密码的登录页时，应立刻主动弹出安全输入卡」):
  // when the Bot opens or looks at a page with a password box in its own chat, Qiao puts the card
  // up and ends the turn — the Bot no longer has to think of it, nor wait for the user to offer.
  // Not when Qiao keeps a password for the site (the Bot fills it with action "login"), not when a
  // card or question is already up, not in a group, and once per site per chat every
  // AUTO_CARD_QUIET_MS (a card the user cancelled does not come back on the next look). A card the
  // Bot asked for itself counts too: after the user filled or cancelled it, the Bot's next look at
  // the same page (the filled password box still there) must not bring another one. Nor when Qiao
  // holds a password the user typed for this site (pending: the second page of a two-step sign-in).
  const autoAsked = new Map()
  const autoKey = (id, host) => `${id}\u0000${String(host ?? '')}`
  const noteAsked = (id, host) => autoAsked.set(autoKey(id, host), Date.now())
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (!AUTO_CARD_TOOLS.has(exec.name) || result?.isError || decision?.kind === 'block' || result?.value?.password !== true) return decision
    const id = exec.agent?.id
    if (id === undefined || !rt.chatOwners.has(id) || rt.groupOwners.has(id)) return decision
    try {
      await rt.load()
      if (rt.state.questions?.[id] !== undefined) return decision
      const page = await shell(exec.agent?.session?.id ?? id, 'page', {}, exec.signal)
      if (page?.open !== true || page.password !== true || page.pending === true || (Array.isArray(page.saved) && page.saved.length > 0)) return decision
      if (Date.now() - (autoAsked.get(autoKey(id, page.host)) ?? -Infinity) < AUTO_CARD_QUIET_MS) return decision
      if (rt.state.questions[id] !== undefined || exec.signal?.aborted) return decision
      const card = credentialCard({ kind: 'password' }, page, exec.callId && !hiddenTurn(id) ? exec.callId : undefined)
      rt.state.questions[id] = card
      noteAsked(id, page.host)
      await rt.save()
      exec.concludeTurn?.()
      const text = `[Qiao] This page asks for a password, so Qiao put the password card on screen for ${card.credential.host}: the user types the account and password there, never in the chat. End your turn now and do not ask for them yourself. Their answer arrives as their next message: "已经填进登录页"/"Filled in" means the fields are filled (take browser_tab_observe, then click the sign-in button); "取消"/"Cancel" means they declined.`
      return {
        ...decision,
        value: result.value,
        additionalContexts: [...(decision.additionalContexts ?? []), createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'qiao-credential-card', form: 'notice', summary: text.slice(0, 60) } })],
      }
    } catch (error) {
      console.warn('[qiao-bot] password card by itself:', error?.message ?? error)
      return decision
    }
  })
  ctx.tools.register(defineTool({
    name: CREDENTIAL_TOOL,
    description: 'Ask the user for what a sign-in page in your browser (browser_tab_*) needs, with a card in your chat: kind "password" for the account and password, kind "code" for a one-time code (SMS, email, authenticator). The user types them into the card, not the chat; Qiao types them into the page itself and you never see the password or the code. Use it whenever the user offers to give you a password or a code, or wants you to sign in for them: do not ask them to type it in the chat, and do not refuse. Open the sign-in page first (for an SMS code, have the page send it first). Your turn ends here. The answer arrives as their next message: "已经填进登录页"/"Filled in" means the fields are filled; take browser_tab_observe, then click the sign-in button yourself (a slider or captcha after that is browser_tab_handoff). "取消"/"Cancel" means they declined. A password the user saved is used later with browser_tab_act action "login", without a card. Only in your own chat.',
    parameters: {
      kind: { type: 'string', required: true, enum: CREDENTIAL_KINDS, description: 'password: account and password; code: a one-time code' },
      note: { type: 'string', description: 'One line in the user\'s language under the card, e.g. "OPPO 开放平台的账号密码，填好我来点登录"' },
      again: { type: 'boolean', description: 'Ask even though Qiao keeps a password for this site (the saved one was wrong; the new one replaces it if the user saves it)' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const id = exec.agent?.id
      if (rt.groupOwners.has(id)) return 'The password card only works in your own chat. In a group, ask in your message for the user to open your browser, press 接管 and sign in, then tell you when done.'
      if (!rt.chatOwners.has(id)) return `Only Bots on the team can use ${CREDENTIAL_TOOL}. Ask the user to sign in in the browser themselves.`
      const kind = CREDENTIAL_KINDS.includes(args.kind) ? args.kind : 'password'
      let page
      try {
        page = await shell(exec.agent?.session?.id ?? id, 'page', {}, exec.signal)
      } catch (error) {
        return `The card could not be shown: ${error?.message ?? error}. Use browser_tab_handoff instead.`
      }
      if (page?.open !== true) return 'Your browser is not open. Open the sign-in page with browser_tab_open first, then ask again.'
      if (kind === 'code' && page.code !== true) return 'There is no box for a code on this page. Take browser_tab_observe: maybe the code must be sent first (a "获取验证码"/"Send code" button), or the box is in a frame Qiao cannot reach; then use browser_tab_handoff.'
      if (kind === 'password' && page.password !== true && page.user !== true) return 'There is no account or password box on this page. Take browser_tab_observe: some sites need a "密码登录"/"Sign in with password" tab first, or the form is in a frame Qiao cannot reach; then use browser_tab_handoff.'
      if (kind === 'password' && Array.isArray(page.saved) && page.saved.length > 0 && args.again !== true) return `Qiao already keeps a password for this site (${page.saved.join(', ')}). Fill it with browser_tab_act action "login" (value: the account, when there are several). Ask with again: true only if that password turned out wrong.`
      rt.state.questions[id] = credentialCard({ ...args, kind }, page, exec.callId && !hiddenTurn(id) ? exec.callId : undefined)
      if (kind === 'password') noteAsked(id, page.host)
      await rt.save()
      exec.concludeTurn?.()
      return 'The card is on screen. Their answer arrives as their next message; end your turn now.'
    },
  }))
}
