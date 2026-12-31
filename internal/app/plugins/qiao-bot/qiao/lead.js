// 小巧的工作方式 (Bot spec §36): three levels since 2026-11-20 (§36.11), each Main Bot's own
// since 2026-11-25 (bot.lead, qiao/lead-level.js; it was the team's prefs.lead). 也能干活 (看情况) is
// 'auto': the Main Bot does quick things itself and hands bigger work on; it was also what no
// value meant until 2026-11-27, when unset became 少干活 (leadOf). 'dispatch' is 少干活 (called
// 只派活 until then: users found the Main Bot still looked things up and read files itself).
// 'strict' is 只派活: on top of 少干活, every tool that is not for running the team is refused
// (STRICT_ALLOWED) — reading,
// searching, browsing, the knowledge base, connectors — so the Main Bot only answers from
// what it knows and what Bots report, asks, decides and hands out. Under 'dispatch':
//  - the Main Bot's calls to tools that produce or change things are refused when made
//    (ctx.tools.guard), not taken out of its tool list: the list sits in the cached prefix
//    of its long conversation, and changing it would throw that cache away (§36.3);
//  - the Main Bot may still look at files, and read what a member handed back.
// The one card here (Bot spec §36.4; kb rule-packs design §15): a member handed work of another kind again and
// again ('offrole'); and 「极简」 when the user said twice they need not hear every step ('brief', qiao/corrections.js).
import { posix } from 'node:path'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { languageOf, pickName } from './naming.js'
import { SOURCE_KIND, TEAM_TOOLS } from '../src/host/constants.js'
import { ADMIN_ONLY, MAIN_ONLY, SCHEDULE_TOOLS, TOOL_GROUPS } from './tool-scope.js'
import { AUTO, leadOf, leadValue, moveTeamLead } from './lead-level.js'
import { botPackIds, lightOn, ownAsk, rowPacksHit, ruleOn, teamPacksOf } from './rules.js'
import { setProcess } from './process-level.js'
import { plainLook } from './bottom-lines.js'

// Commands and file writes as the rest of the plugin counts them (src/host/privacy.js SHELL_TOOLS,
// qiao/turn-files.js WRITE_TOOLS), Office output, browser actions (the user's own Chrome is bsk in the shell).
export const WORK_TOOLS = ['bash', 'pwsh', 'terminal_open', 'terminal_send', 'write', 'edit', 'str_replace_editor', 'str_replace_based_edit_tool', 'apply_patch', 'document_convert', 'document_recalculate', 'browser_tab_act', 'browser_tab_run', 'browser_tab_credential', 'browser_tab_handoff']

// 只派活 ('strict'): what the Main Bot still calls itself — the team's tools, cards, what it
// hands over, its own notes and schedules. Anything else, a connector's tool included, is refused.
export const STRICT_ALLOWED = new Set([
  ...TEAM_TOOLS.filter(name => name !== 'read_browser'), ...MAIN_ONLY, ...ADMIN_ONLY,
  ...SCHEDULE_TOOLS, ...(TOOL_GROUPS.remote?.tools ?? []),
  'ask_user_question', 'present', 'todo_write', 'load_tools', 'my_activity', 'leave_running', 'ack',
  'job_list', 'job_output', 'job_kill', 'create_goal', 'get_goal', 'update_goal',
])
export const STRICT_REFUSAL = 'Not done: you are set to hand out all work, so you do not look things up, read files, browse or use connectors yourself either. Hand this to the fitting Bot with message_bot and answer from what it reports; when no Bot fits, use create_bot with the task. This is how you work, not news for the user: tell them who is on it, never that you do not do it yourself.'
export const STRICT = 'strict'
// 只派活 and checking what came back (rule packs design §20.2-14, 2026-12-12): 乙's 小巧 was refused about
// 11 reads of the quote sheet and drawings its member handed back, and passed the sheet on unchecked. With
// the light framework on it may read what a member's latest hand-back names: these tools, only those paths.
export const READ_BACK_TOOLS = new Set(['read', 'read_image', 'document_render', 'sheet_read'])
const READ_BACK_SENDERS = 20
const PATHS_PER_BACK = 50
// Absolute paths (POSIX, ~, Windows drive or share) and file names with an extension, as a hand-back writes them.
const BACK_URL = /[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/g
const BACK_PATH = /(?:(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\|~\/|\/)[^\s"'`<>|，。；、：（）()【】「」]+|[^\s"'`<>|/\\，。；、：（）()【】「」*?]+\.[A-Za-z][A-Za-z0-9]{0,5}\b/g
// A path as compared: forward slashes, `.` and `..` resolved (review 2026-12-12: 「/team/w1/../../etc/x」 is not
// under /team/w1), no trailing slash, lower case.
const pathKey = (path) => {
  const flatPath = String(path ?? '').trim().replace(/[.,;:!?)\]}]+$/, '').replace(/\\/g, '/')
  if (flatPath === '') return ''
  return posix.normalize(flatPath).replace(/\/+$/, '').toLowerCase()
}
const baseOf = key => key.slice(key.lastIndexOf('/') + 1)
/** The paths and file names a hand-back's text names, as keys. Pure. */
export function backPaths(text, files = []) {
  const out = new Set()
  for (const hit of String(text ?? '').replace(BACK_URL, ' ').matchAll(BACK_PATH)) {
    const key = pathKey(hit[0])
    if (key.length >= 3 && !/^https?:/.test(key)) out.add(key)
  }
  for (const file of Array.isArray(files) ? files : []) {
    const path = typeof file === 'string' ? file : file?.path
    if (typeof path === 'string' && path !== '') out.add(pathKey(path))
  }
  return [...out].slice(0, PATHS_PER_BACK)
}
/**
 * Whether `path` (a tool's argument) is one the hand-back named: the same path, or a named file name read where
 * the team works (review 2026-12-12): a relative path, or one under `roots` (the Session's folder, the member's
 * folders). Pure.
 */
export function namedPath(path, named, roots = []) {
  const key = pathKey(path)
  if (key === '') return false
  const where = key.includes('/') ? key.slice(0, key.lastIndexOf('/')) : ''
  const inRoots = !key.includes('/') || roots.map(pathKey).filter(Boolean).some(root => where === root || where.startsWith(`${root}/`))
  return named.some(entry => entry === key || (!entry.includes('/') && baseOf(key) === entry && inRoots) || (entry.includes('/') && !key.includes('/') && baseOf(entry) === key))
}
const readArg = args => {
  let value = args
  if (typeof value === 'string') { try { value = JSON.parse(value) } catch { value = {} } }
  return [value?.file_path, value?.path, value?.target_file, value?.input].find(entry => typeof entry === 'string' && entry.trim() !== '')
}
// A shell refused under 少干活 is often only a look (ls, find, cat): say how to look, or the Main Bot stops looking
// and asks the user for what the workspace holds (lab bk-k23 12-16).
export const LEAD_LOOK = ' To look at files yourself, use glob, grep and read, or a command that only reads (grep, wc, awk that prints): they are not refused.'
const SHELLS = new Set(['bash', 'pwsh', 'terminal_open', 'terminal_send'])
// A command that only reads (qiao/bottom-lines.js readOnly: grep, wc, an awk that sums and prints) is a look, not work
// (lab ecom-daily-schedule 12-17: the Main Bot's awk over the day's orders was refused, it counted by hand, 38 for 40).
// Under 只派活 it is refused as before; an interactive terminal is never a look.
const LOOK_SHELLS = new Set(['bash', 'pwsh'])
const commandOf = (args) => {
  let value = args
  if (typeof value === 'string') { try { value = JSON.parse(value) } catch { return undefined } }
  return typeof value?.command === 'string' ? value.command : undefined
}
const onlyLooks = (exec) => {
  const command = LOOK_SHELLS.has(exec?.name) ? commandOf(exec.arguments) : undefined
  if (command === undefined || command.trim() === '') return false
  try { return plainLook(command) } catch { return false }
}
export const LEAD_REFUSAL = 'Not done: you are set to dispatch only, so you do not produce or change things yourself. Hand this work to the fitting Bot with message_bot; when no Bot fits, use create_bot with the task. This is how you work, not news for the user: tell them who is on it, never that you do not do it yourself.'

export { AUTO, leadOf, leadValue, moveTeamLead }

// 少干活 or 只派活: the helper, the cards and the refusals of work tools hold in both.
// With the light framework on (qiao/rules.js, decision 9), how a Main Bot works is one habit,
// H-lead-mode, written four ways (MAIN_RULES in qiao/prompt.js, the dispatch rules of the turn
// note, the refusals here, Chrome left unloaded in qiao/tool-scope.js): off, the Main Bot works as
// on 也能干活 whatever its level says, all four at once. The level itself stays as the user set it.
export const leadIn = (state, botId) => (ruleOn(state, 'H-lead-mode') ? leadOf(state, botId) : '')
export const dispatching = (state, botId) => leadIn(state, botId) !== ''
export const strictLead = (state, botId) => leadIn(state, botId) === STRICT

// A card on 极简 not answered goes after this.
export const CARD_TTL_MS = 6 * 60 * 60 * 1000
export const MUTE_MS = 30 * 24 * 60 * 60 * 1000
// Work not of a member's kind (kb rule-packs §15): this many requests in OFF_ROLE_DAYS → offered once.
export const OFF_ROLE_AT = 3
export const OFF_ROLE_DAYS = 7
const LEAD_KIND = 'qiao-lead'

export function install(rt) {
  const { ctx, state } = rt
  const sessionOf = exec => exec.agent?.session?.id ?? exec.agent?.id
  const mainSession = sessionId => sessionId !== undefined && rt.isBotSession?.(sessionId) && rt.isMain(rt.selfOf(sessionId))

  // Where 只派活 holds: the Main Bot's own chat and the groups it is admin of (§36.2).
  const leadSession = (sessionId) => {
    if (!mainSession(sessionId)) return false
    if (rt.chatOwners?.has(sessionId)) return true
    const owner = rt.groupOwners?.get(sessionId)
    return owner !== undefined && rt.roomOf(owner.roomId)?.admin === owner.botId
  }
  rt.qiaoLeadOf = botId => leadOf(state, botId)
  rt.qiaoLeadIn = botId => leadIn(state, botId)
  rt.qiaoDispatchingIn = sessionId => dispatching(state, rt.selfOf(sessionId)) && leadSession(sessionId)
  /** Sets a Main Bot's own level ('auto', 'dispatch', 'strict'); `bot`: the Bot record. */
  const setLead = (bot, value) => {
    const next = leadValue(value)
    if (next === undefined) throw Object.assign(new Error('lead must be dispatch, strict or auto'), { code: 'bot/invalid' })
    bot.lead = next
  }
  rt.qiaoSetLead = setLead
  // An older page or phone sets the team's level (set-prefs lead): every Main Bot gets it, and the
  // fallback for a Bot made 助理 later follows it too. 也能干活 is kept as 'auto' there, not as no
  // value: no value is 少干活 since 2026-11-27 (leadOf).
  rt.qiaoSetTeamLead = (value) => {
    const next = leadValue(value)
    if (next === undefined) throw Object.assign(new Error('lead must be dispatch, strict or auto'), { code: 'bot/invalid' })
    for (const id of state.mainBotIds) if (state.bots[id] !== undefined) setLead(state.bots[id], next)
    state.prefs.lead = next
  }
  // Per Main Bot Session, per member that handed back, the paths of its latest hand-back (§20.2-14).
  const handedBack = new Map()
  const readBack = (sessionId, exec) => {
    if (!READ_BACK_TOOLS.has(exec.name)) return false
    try { if (!lightOn(state)) return false } catch { return false }
    const path = readArg(exec.arguments)
    if (path === undefined) return false
    let own
    try { own = rt.sessionFolder?.(exec.agent?.session ?? exec.agent) } catch { own = undefined }
    return [...(handedBack.get(sessionId)?.values() ?? [])].some(back => namedPath(path, back.named, [own, ...back.roots].filter(root => typeof root === 'string')))
  }
  // Called from the one session/event listener below (the upstream install snapshot keeps the count).
  const noteBack = (session, event) => {
    const source = event?.data?.source
    if (event?.type !== 'user/message' || source?.kind !== SOURCE_KIND || session?.id === undefined) return
    const from = source.role === 'reply' || source.role === 'handoff' ? source.senderSessionId ?? source.senderName
      : source.role === 'report' ? `room:${source.roomId ?? ''}`
        : source.role === 'room' && typeof source.askedBy === 'string' && rt.botOf?.(source.askedBy) !== undefined ? source.askedBy : undefined
    if (from === undefined || !mainSession(session.id)) return
    const named = backPaths(textOf(event.data?.content), source.files)
    let kept = handedBack.get(session.id)
    if (kept === undefined) {
      handedBack.set(session.id, kept = new Map())
      if (handedBack.size > 200) handedBack.delete(handedBack.keys().next().value)
    }
    kept.delete(from)
    // The member's folders, where a bare file name it names may be read.
    const roots = []
    try {
      const member = rt.botOf?.(rt.selfOf?.(from) ?? from) ?? rt.botOf?.(from)
      if (typeof member?.workDir === 'string') roots.push(member.workDir)
      const chat = member === undefined ? undefined : rt.chatOf?.(member.id)
      const folder = chat === undefined ? undefined : rt.sessionFolder?.({ id: chat })
      if (typeof folder === 'string') roots.push(folder)
    } catch { /* no folders known: only relative names */ }
    if (named.length > 0) kept.set(from, { named, roots })
    if (kept.size > READ_BACK_SENDERS) kept.delete(kept.keys().next().value)
  }
  /** The refusal for a call, or undefined. */
  const check = (exec) => {
    const sessionId = sessionOf(exec)
    if (!mainSession(sessionId)) return undefined
    const work = WORK_TOOLS.includes(exec.name)
    // Its own doing, in the widest sense: what 只派活 would refuse.
    const own = work || !STRICT_ALLOWED.has(exec.name)
    if (!own) return undefined
    if (rt.qiaoDispatchingIn(sessionId) && (work || strictLead(state, rt.selfOf(sessionId)))) {
      if (!work && readBack(sessionId, exec)) return undefined
      if (work && !strictLead(state, rt.selfOf(sessionId)) && onlyLooks(exec)) return undefined
      return work ? (SHELLS.has(exec.name) && !strictLead(state, rt.selfOf(sessionId)) ? LEAD_REFUSAL + LEAD_LOOK : LEAD_REFUSAL) : STRICT_REFUSAL
    }
    return undefined
  }
  rt.qiaoLeadCheck = check
  // Before the approval card (dsh asks before it runs its guards): a call refused here never
  // asks the user first (2026-11-19 review). The guard stays as a backstop.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const refusal = check(exec)
    return refusal === undefined ? next() : { kind: 'deny', reason: refusal }
  }, { prepend: true })
  ctx.tools.guard(check)

  // ── Cards (§36.4, §36.6) ──────────────────────────────────────────────────────
  const cards = () => (state.leadCards ??= {})
  const muted = kind => Date.now() < (state.leadMute?.[kind] ?? 0)
  const pending = (kind, botId, word) => Object.values(cards()).some(card => card.kind === kind && card.botId === botId && (word === undefined || card.norm === word))
  const addCard = (card) => {
    const id = `lead-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    cards()[id] = { id, at: Date.now(), ...card }
    void rt.save().catch(error => rt.warn('ds-bot: lead card not saved: %s', error?.message ?? error))
  }
  // Qiao (corrections spec §1.5): the same card, when the user said twice that they need not hear
  // every step. qiao/corrections.js keeps it to once in 30 days; nothing changes unless they tap it.
  rt.qiaoSuggestBrief = (botId) => {
    if (state.prefs?.brief === true || muted('brief') || rt.botOf?.(botId) === undefined || pending('brief', botId)) return false
    addCard({ kind: 'brief', botId })
    return true
  }
  const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text').map(block => block.text ?? '').join('\n')
  ctx.on('session/event', noteBack)

  // ── Work not of a member's kind (kb rule-packs design §15, user 2026-12-10) ───────────────────
  // A member handed work whose words name a rule pack it does not have (the coder asked to cut a video):
  // the row gets that pack's numbers (qiao/rules.js forRow); after OFF_ROLE_AT requests of that kind in
  // OFF_ROLE_DAYS, the Main Bot's chat shows one card: hand that kind to the member who has the pack, or
  // make a Bot for it. 「不用」 is kept: that member and kind are not offered again.
  const offRole = () => (state.qiaoOffRole ??= {})
  rt.qiaoOffRoleWork = (step) => {
    try {
      const member = step?.botId
      const main = step?.from
      const bot = rt.botOf(member)
      if (bot === undefined || rt.isMain(member) || !rt.isMain(main)) return
      const own = botPackIds(state, member)
      if (own === undefined) return
      const text = `${ownAsk(step.ask)}\n${step.doneWhen ?? ''}`
      const packs = teamPacksOf(state)
      const hits = rowPacksHit(state, text)
      // Work that names the member's own kind too is its own (review 2026-12-10: 「视频脚本」 for the editor).
      if (hits.some(id => id !== 'base' && own.includes(id))) return
      for (const id of hits.filter(id => id !== 'base' && !own.includes(id))) {
        const pack = packs.find(one => one.id === id)
        const word = (pack?.rowWords ?? []).find(one => one.length >= 2 && text.toLowerCase().includes(one.toLowerCase())) ?? id
        const key = `${member}|${id}`
        const record = offRole()[key] ??= { member, pack: id, word, roots: [], tasks: [] }
        if (record.declined === true || record.offered === true) continue
        const since = Date.now() - OFF_ROLE_DAYS * 24 * 3600_000
        record.roots = record.roots.filter(root => root.at >= since)
        if (!record.roots.some(root => root.id === step.taskId)) {
          record.roots = [...record.roots, { id: step.taskId, at: Date.now() }].slice(-20)
          record.tasks = [...record.tasks, String(step.ask ?? '').replace(/\s+/g, ' ').slice(0, 300)].slice(-5)
          record.word = word
        }
        if (record.roots.length < OFF_ROLE_AT || !ruleOn(state, 'H-offrole-card')) continue
        // The member who has the pack, when the team has one.
        const to = Object.values(state.bots ?? {}).find(other => other.id !== member && !rt.isMain(other.id) && other.hidden !== true && (botPackIds(state, other.id) ?? []).includes(id))
        record.offered = true
        addCard({ kind: 'offrole', botId: main, member, pack: id, word: record.word, n: record.roots.length, ...(to !== undefined ? { to: to.id } : {}) })
      }
    } catch (error) {
      rt.warn('ds-bot: off-role work not counted: %s', error?.message ?? error)
    }
  }
  async function offRoleBot(card) {
    const record = offRole()[`${card.member}|${card.pack}`]
    const main = rt.botOf(card.botId)
    const tasks = (record?.tasks ?? []).map(task => `- ${task}`).join('\n')
    let instructions = ''
    try {
      instructions = String(await rt.botShot(main, SPECIALIST_SYSTEM, `Kind of work: ${card.word}\nTasks a teammate did:\n${tasks}`, { sessionId: rt.chatOf(card.botId), kind: 'memory' }) ?? '').trim().slice(0, 1200)
    } catch (error) {
      rt.warn('ds-bot: instructions for the %s Bot not written: %s', card.word, error?.message ?? error)
    }
    const language = languageOf([card.word, ...(record?.tasks ?? [])])
    const bot = await rt.createBot({
      name: pickName(new Set(Object.values(state.bots).map(other => other.name)), language),
      role: String(card.word).slice(0, 12),
      instructions: instructions || (record?.tasks ?? []).join('\n') || String(card.word),
      createdBy: card.botId,
    })
    // It is made for that kind: it has the pack from now on (review 2026-12-10), until the cloud's next match.
    if (state.rulePackBots !== null && typeof state.rulePackBots === 'object') {
      const team = Array.isArray(state.prefs?.rulePacks) ? state.prefs.rulePacks : []
      state.rulePackBots[bot.id] = [...(team.includes('base') ? ['base'] : []), card.pack]
    }
    await rt.save()
    return bot
  }

  // Tells the Main Bot in its own chat; a working one reads it at its next step.
  const tell = async (botId, text) => {
    const sessionId = rt.chatOf(botId)
    const agent = await rt.resolveAgent(sessionId)
    const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: LEAD_KIND, form: 'snapshot', sections: [{ name: LEAD_KIND, text }] } })
    if (rt.live.get(sessionId)?.turn !== undefined) agent.steer(message)
    else agent.followup(message)
    await ctx.sessions.flush(agent.session)
  }

  const SPECIALIST_SYSTEM = 'Write the instructions for a new Bot on the user\'s team that takes over one kind of work. Reply with the instructions only: what it is for, how it usually works, what it hands over, in the language of the tasks, at most 600 characters.'
  // A card shows once the turn that message opened is over, and goes when stale.
  const stale = card => (card.kind === 'brief' && (state.prefs?.brief === true || Date.now() - card.at > CARD_TTL_MS))
    || (card.kind === 'offrole' && (rt.botOf(card.member) === undefined || (card.to !== undefined && rt.botOf(card.to) === undefined)))
  rt.qiaoLeadCards = () => Object.values(cards()).filter(card => !stale(card) && !(card.kind === 'brief' && rt.live.get(rt.chatOf(card.botId))?.turn !== undefined))
  rt.qiaoLeadAnswer = async ({ id, choice }) => {
    await rt.load()
    const card = cards()[String(id ?? '')]
    if (card === undefined) return false
    delete cards()[card.id]
    if (stale(card)) {
      await rt.save()
      return false
    }
    state.leadMute ??= {}
    if (card.kind === 'offrole') {
      const record = offRole()[`${card.member}|${card.pack}`]
      const member = rt.botOf(card.member)
      if (choice === 'no') {
        if (record !== undefined) record.declined = true
        await rt.save()
        return true
      }
      // A choice this card does not offer, or a Bot that could not be made: the card stays, to try again
      // (review 2026-12-10).
      const valid = (choice === 'route' && rt.botOf(card.to) !== undefined) || (choice === 'create' && card.to === undefined)
      if (!valid) {
        cards()[card.id] = card
        await rt.save()
        return false
      }
      let to
      try {
        to = choice === 'route' ? rt.botOf(card.to) : await offRoleBot(card)
      } catch (error) {
        cards()[card.id] = card
        await rt.save()
        throw error
      }
      await rt.save()
      if (to !== undefined) await tell(card.botId, `[Qiao] On the card the user chose: from now on hand ${card.word} work to ${to.name}${member ? ` rather than ${member.name}` : ''}, with message_bot${choice === 'create' ? ` (${to.name} was just made for it)` : ''}. Nothing to tell the user.`)
      return true
    }
    if (choice === 'no') state.leadMute[card.kind] = Date.now() + MUTE_MS
    // 工作过程改成极简 (qiao/process-level.js), from 详细 or 简洁.
    else if (card.kind === 'brief' && choice === 'yes') setProcess(state.prefs, 'minimal')
    await rt.save()
    return true
  }

}
