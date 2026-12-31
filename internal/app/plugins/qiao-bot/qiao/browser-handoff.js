// Handing Qiao's built-in browser to the user, for a login, a captcha or a
// payment. Upstream has browser_handoff for its own desktop browser panel,
// which Qiao does not run (dsh starts with the web profile); Qiao's Bots work
// in the browser column beside their chat (dsh-qiao-browser's browser_tab_*
// tools). browser_tab_handoff puts a card in the Bot's chat, as ask_user does
// (state.questions, so the composer dock, notifications and the answer
// path are the same), marked `handoff` so Qiao's Bot page draws it as a
// browser card: open the browser and take it over, then "done" or "skip".
// The answer reaches the Bot as an answer to that card and the Bot carries
// on; handing the browser back from its toolbar counts as "done".
import { randomUUID } from 'node:crypto'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { defineTool } from '../src/dsh/dsh-tools.js'
import { output } from '../src/host/tools.js'

export const HANDOFF_TOOL = 'browser_tab_handoff'
export const HANDOFF_REASONS = ['login', 'captcha', 'payment', 'other']

// The note a Bot gets when the user hands back a browser it stopped at
// because the user had taken it over (no card asked for it): hidden from the
// chat and IM, like the progress nudges (qiao/progress.js).
export const HANDED_BACK_KIND = 'qiao-browser'
export const HANDED_BACK_TEXT = '[Browser handed back] The user handed your browser back to you. Take browser_tab_observe to see the page as they left it, then carry on with what you were doing; if it is unclear what is left, ask the user.'

/**
 * Whether this computer has Qiao's built-in browser: the shell's loopback
 * endpoint that dsh-qiao-browser registers browser_tab_* on (same test as
 * its index.js). The cloud computer has one too since its browser service
 * (cmd/qiao-browserd, a remote browser sandbox); an older cloud image has
 * none, and then the handoff and credential tools stay out of the catalog and
 * the phone origin line does not send the Bot to them.
 */
export function hasBrowser(env = process.env) {
  return Boolean(env.QIAO_BROWSER_API && env.QIAO_BROWSER_TOKEN)
}

/** Whether the password card is there: the cloud computer turns it off for now (QIAO_BROWSER_CREDENTIAL=off). */
export function hasCredentialCard(env = process.env) {
  return hasBrowser(env) && env.QIAO_BROWSER_CREDENTIAL !== 'off'
}

/** The cloud computer (scripts/cloud-host): no sidebar, the user watches the browser on the phone. */
export function onCloudComputer(env = process.env) {
  return env.QIAO_CLOUD_COMPUTER === '1'
}

/**
 * The tool's description. On the cloud computer the browser is not beside the
 * chat but opens on the user's phone from the card, and a QR code cannot be
 * scanned there (the user would have to scan the screen of the phone they hold).
 */
export function handoffDescription(env = process.env) {
  const where = onCloudComputer(env)
    ? 'A card in your chat lets them open your browser on their phone and take it over; your turn ends here.'
    : 'A card in your chat opens the browser beside it for them; your turn ends here.'
  const card = hasCredentialCard(env)
    ? ' For an account and password or a one-time code, use browser_tab_credential instead (the user types it into a card and Qiao fills it in); hand over for a QR scan, a slider or captcha, a payment, or a form that card cannot reach.'
    : ''
  const qr = onCloudComputer(env)
    ? ' On this cloud computer QR-code sign-in cannot work: the user watches the browser on the same phone they would scan with. Before handing over a login, switch the page to SMS-code or password sign-in (a "短信登录"/"验证码登录"/"密码登录" tab) and say so in the note, e.g. "用短信验证码登录，登录好点「已完成」".'
    : ''
  const group = onCloudComputer(env)
    ? 'Only in your own chat; in a group, ask in your message for the user to open your browser from the phone and press 接管.'
    : 'Only in your own chat; in a group, ask in your message for the user to open your browser and press 接管.'
  return `Hand your browser (browser_tab_*) to the user for something only they may do: a login, a captcha or slider, a payment. ${where} Their answer arrives as their next message: "已完成"/"Done" means they did it and gave the browser back, so take browser_tab_observe and carry on from where you stopped; "跳过"/"Skip" means do not retry that step, do what you can without it or tell the user you cannot. Never type a password, a code or card details yourself.${card}${qr} ${group}`
}

const CJK = /[⺀-鿿豈-﫿＀-￯]/

/**
 * The card for one handoff. The question and the two answers are written in
 * the language of the note (they show again in the chat once answered and
 * reach the Bot with the answer); `handoff` is what the page draws from.
 */
export function handoffCard(args, callId) {
  const reason = HANDOFF_REASONS.includes(args.reason) ? args.reason : 'other'
  const site = String(args.site ?? '').trim().slice(0, 200)
  const note = String(args.note ?? '').trim().slice(0, 500)
  const zh = CJK.test(note) || CJK.test(site) || note === ''
  const what = zh
    ? { login: '登录', captcha: '完成验证', payment: '付款', other: '处理一步' }[reason]
    : { login: 'sign in', captcha: 'pass a check', payment: 'pay', other: 'do a step' }[reason]
  const question = zh ? `需要你在浏览器里${what}${site ? `：${site}` : ''}` : `You need to ${what} in the browser${site ? `: ${site}` : ''}`
  return {
    id: randomUUID(),
    ...(callId ? { callId } : {}),
    question,
    ...(note ? { detail: note } : {}),
    options: zh ? [{ label: '已完成' }, { label: '跳过' }] : [{ label: 'Done' }, { label: 'Skip' }],
    multiSelect: false,
    handoff: { reason, ...(site ? { site } : {}) },
    askedAt: Date.now(),
  }
}

export function install(rt, options = {}) {
  const { ctx } = rt
  const env = options.env ?? process.env

  /**
   * The user handed back a browser the Bot was waiting for (Qiao's hub knows a
   * browser action of its was refused while taken over). The Session is a Bot's
   * own chat or its Session in a group; a handoff card waiting there is
   * answered by the card instead. A working Bot reads it at its next step, an
   * idle one starts a turn on it.
   */
  rt.browserHandedBack = async (sessionId) => {
    await rt.load()
    let id = String(sessionId ?? '')
    // 壳只知道 Bot 的页面键（"bot:<botId>"）时：告诉这个 Bot 的私聊。
    if (id.startsWith('bot:') && rt.botOf(id.slice(4)) !== undefined) id = rt.chatOf(id.slice(4))
    if (!rt.chatOwners.has(id) && !rt.groupOwners.has(id)) return false
    if (Object.hasOwn(rt.state.questions, id) && rt.state.questions[id]?.handoff) return false
    const agent = await rt.resolveAgent(id)
    const message = createUserMessage({
      content: [{ type: 'text', text: HANDED_BACK_TEXT }],
      source: { kind: HANDED_BACK_KIND, form: 'snapshot', sections: [{ name: HANDED_BACK_KIND, text: HANDED_BACK_TEXT }] },
    })
    if (rt.live.get(id)?.turn !== undefined) agent.steer(message)
    else agent.followup(message)
    await ctx.sessions.flush(agent.session)
    return true
  }

  // No built-in browser (the cloud computer): no card to hand over.
  if (!hasBrowser(env)) return
  ctx.tools.register(defineTool({
    name: HANDOFF_TOOL,
    description: handoffDescription(env),
    parameters: {
      reason: { type: 'string', required: true, enum: HANDOFF_REASONS, description: 'What the user must do' },
      site: { type: 'string', description: 'The site, as the page shows it (host or name), e.g. "xiaohongshu.com"' },
      note: { type: 'string', description: 'One line in the user\'s language: what to do there, e.g. "用你的小红书账号扫码登录，登录好点「已完成」"' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const id = exec.agent?.id
      if (rt.groupOwners.has(id)) return 'The browser card only works in your own chat. In a group, ask in your message: the user opens your browser from the group\'s top bar and presses 接管, then tells you when done.'
      if (!rt.chatOwners.has(id)) return 'Only Bots on the team can use browser_tab_handoff. Ask the user in your reply to press 接管 in the browser beside the chat and tell you when done.'
      // A hidden Bot-to-Bot turn shows none of its calls (as ask_user).
      const turn = rt.live.get(id)?.turn
      const hidden = turn !== undefined && (rt.state.exchangeTurns[id] ?? []).includes(turn)
      rt.state.questions[id] = handoffCard(args, exec.callId && !hidden ? exec.callId : undefined)
      await rt.save()
      exec.concludeTurn?.()
      return onCloudComputer(env)
        ? 'The card is on screen; the user opens your browser from it on their phone. Their answer arrives as their next message; end your turn now.'
        : 'The card is on screen and the browser opens beside your chat when the user picks it up. Their answer arrives as their next message; end your turn now.'
    },
  }))
}
