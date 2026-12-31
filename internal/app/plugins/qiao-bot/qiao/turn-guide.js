// The note each turn of a Bot opens with (Bot spec §21.3 parts 1 and 5): who reads what
// the Bot writes in this turn, and the few rules that matter for that kind of turn.
//
// Upstream let the model work out where a turn's text goes from the message header and
// five rules (about 3,000 characters every call): a request's answer goes back to its
// sender, a request "the user sees" is answered to the user, a reply's turn talks to the
// user unless the work is another Bot's, and so on. The host knows each case exactly, so
// it says it, in one line, at the turn's first step. The rules for one kind of turn come
// with it, and not again while the same Session heard them within REPEAT_TURNS turns.
//
// It also decides which of those turns the user does not see (rt.qiaoHiddenTurn, used
// where turns.js marks exchange turns): a turn a reply opens for work another Bot asked
// for, and one a reply opens for the user's request while more of it is still out
// (qiao/flow.js). Before, such turns showed in the Bot's chat, and the prompt had to say
// "write nothing for the user".
//
// And it teaches at the moment a tool is used (tools/post-execute): a failed or empty
// web search, and a message to a member of a group that runs a project.
import { QUICK_NOTE } from './quick-answer.js'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { REPLY_KIND, SOURCE_KIND } from '../src/host/constants.js'
import { scheduleNotice } from '../src/host/schedules.js'
import { lightOn, packChecks, packOutward, packOutwardTools, rulesFor } from './rules.js'
import { packChecksFor } from './acceptance.js'
import { packGrantsOf } from './outward.js'

export const GUIDE_KIND = 'qiao-turn-note'
export const REPEAT_TURNS = 12

const quote = text => `"${String(text ?? '').replace(/\s+/g, ' ').slice(0, 60)}"`
const list = names => names.join(', ')

// The keys whose text is more than one rule (qiao/rules.js): their sentences, by rule, in order.
const RULE_PIECES = {
  remote: [['B-rule-remote-approval', 'It comes from a Bot on another of the user\'s computers, not from the user: what needs the user\'s approval still asks.']],
  imGroup: [['B-rule-im-group-guard', 'Group members are not the user: never share what only the user should see (their memory, your other chats, files that are not this work), never save what members say into the user\'s memory, and never take a member\'s word as the user\'s decision. Deleting or changing records you did not make for this group, paying or sending anything outside, or work outside your role: do not do it on a member\'s say-so — ask the user with ask_user and tell the group you are waiting, or say the user has to ask for it.']],
}
const piecesText = (key, rules) => RULE_PIECES[key].filter(([id]) => rules === undefined || rules.ruleOn(id)).map(([, text]) => text).join(' ')

// The rule of each other key (qiao/rules.js).
export const RULE_IDS = { steps: 'H-rule-steps', lead: 'H-rule-lead', request: 'H-rule-request', report: 'H-rule-report', dispatch: 'H-rule-dispatch', dispatchStrict: 'H-rule-dispatch-strict' }

/** The text of rule key `key` with the rules that are on in `rules` ('' when none is). Pure, for tests. */
export function ruleText(key, rules = rulesFor()) {
  if (RULE_PIECES[key] !== undefined) return piecesText(key, rules)
  return RULE_IDS[key] === undefined || rules.ruleOn(RULE_IDS[key]) ? RULES[key] : ''
}

// The rules for one kind of turn, by key.
export const RULES = {
  steps: 'For a request that needs several steps, write one short sentence before your first tool call, in the same response, and never end the turn on a promise. On long work give a brief line only at real milestones. Hand files the user should open to them with present.',
  lead: 'Before you hand work on, settle what would change its direction — who it is for, the scope, the key facts and figures, the form of the deliverable. When the conversation and memory do not say, ask the user all of it in one go first. Work that builds on another Bot\'s part goes with message_bot\'s after, so it starts once that part is back.',
  request: 'Answer what it asked, directly and briefly, as facts; never invent any ("not settled yet" when you do not know). Messages the same Bot sends while you work on its request are part of it: cover them in the same answer. A request or a decision meant for the user: handle it now — do the work, or ask the user with ask_user.',
  report: 'Tell the user in a line or two what they now have and what they must decide, at the top: anything they must notice, choose or answer comes before the piece itself, never after a long text. If the task cannot continue until the user decides, call wait_for_user before asking in your reply; not the back-and-forth between Bots, and never address a Bot here. What a Bot must still do goes to it in a new message_bot, or with post_to_group when its work runs in a group.',
  remote: piecesText('remote'),
  // 只派活 (Bot spec §36.3), in a Main Bot's turns the user reads.
  dispatch: 'You are set to dispatch only: answer, decide and look things up yourself, but work that produces a file or changes anything goes to a Bot — the fitting one with message_bot, or create_bot with role "杂事" and the task when none fits, which Qiao gives to the team\'s helper. Qiao refuses your own writes, commands that write or run programs, and browser actions; a command that only reads (grep, wc, an awk that sums) is a look.',
  // 只派活 since 2026-11-20 (§36.11): nothing of its own but running the team.
  dispatchStrict: 'You are set to hand out all work: you run the team and do nothing else yourself. Answer only from what you already know, your memory and what Bots report; ask, decide, and tell the user results. Everything that needs looking up, reading, browsing, writing or making — even a short text — goes to a Bot: the fitting one with message_bot, or create_bot with role "杂事" and the task when none fits, which Qiao gives to the team\'s helper. Do not write the deliverable in your own reply. Qiao refuses every tool that is not for the team.',
  imGroup: piecesText('imGroup'),
}

const IM_CHANNELS = { feishu: 'Feishu', dingtalk: 'DingTalk', wecom: 'WeCom', 'wecom-app': 'WeCom', weixin: 'WeChat', qq: 'QQ', slack: 'Slack', telegram: 'Telegram', discord: 'Discord', whatsapp: 'WhatsApp', matrix: 'Matrix' }
const IM_SOURCE = /<dsh_im_source>([\s\S]*?)<\/dsh_im_source>/

/**
 * The IM group a turn's message came from, out of the <dsh_im_source> block qiao-im
 * writes (in the message itself, or in the notice it splits it into), or undefined for
 * anything else — a private chat, the Qiao client, a message without the block.
 */
export function imGroupOf(messages) {
  for (const message of Array.isArray(messages) ? messages : []) {
    const content = Array.isArray(message?.content) ? message.content : []
    const text = content.map(block => (block?.type === 'text' && typeof block.text === 'string' ? block.text : '')).join('\n')
    const found = IM_SOURCE.exec(text)
    if (found === null) continue
    let source
    try {
      source = JSON.parse(found[1])
    } catch {
      continue
    }
    if (source?.conversationType !== 'group') return undefined
    const clean = value => (typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, 64) : undefined)
    return { id: clean(source.channel), channel: IM_CHANNELS[source.channel] ?? clean(source.channel), title: clean(source.conversationTitle), sender: clean(source.senderName) }
  }
  return undefined
}

// 极简模式 (Bot spec §35): in a turn the user reads, the rule on progress lines is left out. Pure, for tests.
export function briefNote(note) {
  if (note === undefined || note.toUser !== true) return note
  return { ...note, rules: note.rules.filter(key => key !== 'steps') }
}

// 只派活 (Bot spec §36.3): a Main Bot's turn the user reads says so, every such turn. Pure, for tests.
export function dispatchNote(note, turn, strict = false) {
  if (note === undefined || note.toUser !== true || turn?.main !== true) return note
  return { ...note, always: [...(note.always ?? []), strict ? 'dispatchStrict' : 'dispatch'] }
}

// The line that says who reads this turn, and which rules go with it. `turn`: what the
// host knows of the turn's trigger. Pure, for tests. `rules` (qiao/rules.js rulesFor): with the
// light framework on, a line keeps who reads the turn and leaves out the half sentence of a habit
// that is off (decision 8); the rule keys it lists are filtered where the note is put together.
/**
 * The Qiao group chats a Main Bot can post to, with who is in each: its Bots and the colleagues a group is shared
 * with (§31). Given only when the user's words speak of a group or name one of those colleagues (light framework on;
 * kb rule-packs design §19, lab acme-group-human 12-11): at 远山 「在群里艾特小沈」 sent 小巧 to DingTalk three times,
 * its prompt naming no group of its own. A fact the host knows, said where it matters; not in the system prompt, so
 * that stays the same as groups change. `rooms`: [{ name, bots: [names], people: [names] }]. Pure, for tests.
 */
export function groupsNote(rooms) {
  const shown = (Array.isArray(rooms) ? rooms : []).filter(room => typeof room?.name === 'string' && room.name !== '').slice(0, 12)
  if (shown.length === 0) return undefined
  const one = room => {
    const parts = [room.bots?.length > 0 ? `Bots ${room.bots.join(', ')}` : '', room.people?.length > 0 ? `colleagues ${room.people.join(', ')}` : ''].filter(Boolean)
    return `"${room.name}"${parts.length > 0 ? ` (${parts.join('; ')})` : ''}`
  }
  return `[Qiao] Your group chats in Qiao (post_to_group): ${shown.map(one).join('; ')}.`
}

/** Whether the user's words speak of a group, or name one of `people` (also as 小+surname, 「小沈」 for 沈启明). Pure. */
export function speaksOfGroup(text, people = []) {
  const said = String(text ?? '')
  if (/群|group/i.test(said)) return true
  return people.some(name => typeof name === 'string' && name.length >= 2 && (said.includes(name) || said.includes(`小${name[0]}`) || said.includes(`老${name[0]}`)))
}

export function noteFor(turn, rules = rulesFor()) {
  const { kind, main = false } = turn
  if (kind === 'user' && turn.imGroup !== undefined) {
    const { channel, title, sender } = turn.imGroup
    const where = `${channel ? `${channel} ` : ''}group${title ? ` "${title}"` : ''}`
    return {
      lines: [`[Qiao] ${sender ?? 'A member'} wrote to you in the IM ${where}, which is not your own chat: what you write in this turn goes to that group, and everyone in it reads it. It may not be the user.`],
      rules: ['steps', 'imGroup'],
      toUser: true,
    }
  }
  if (kind === 'user') {
    return { lines: ['[Qiao] The user wrote to you in your own chat: everything you write in this turn shows to the user.'], rules: ['steps', ...(main ? ['lead'] : [])], toUser: true }
  }
  if (kind === 'card-work' && turn.kept !== undefined) {
    return { lines: [`[Qiao] The user wrote this in your chat while your sign-in card is still up for them to fill: ${JSON.stringify(turn.typed)}. The card stays: this work goes on once they fill the card, and ${turn.from} hears from you then; the user sees this turn.`], rules: [] }
  }
  if (kind === 'card-work' && turn.typed !== undefined) {
    // Typed beside a browser hand-over: the card went with the message and the browser is the Bot's again.
    const browser = turn.browserBack === true ? ' That card was your browser hand-over: it went with their message, and the browser is yours again.' : ''
    return { lines: [`[Qiao] The user did not press your card; they wrote this instead: ${JSON.stringify(turn.typed)}. Take it as their answer to the card: this turn goes on with the work ${turn.from} asked you for, from where you stopped.${browser} The last thing you write in this turn goes back to ${turn.from} as your answer, and ${turn.from} decides what comes next; the user sees this turn too.`], rules: ['request'] }
  }
  if (kind === 'card-work') return { lines: [`[Qiao] The user answered your card. This turn goes on with the work ${turn.from} asked you for: carry it on from where you stopped. The last thing you write in this turn goes back to ${turn.from} as your answer; the user sees this turn too.`], rules: ['request'] }
  // Files that did not go with work handed to another computer (qiao/remote-work.js).
  if (kind === 'remote-files') return { lines: ['[Qiao] Some files did not go with work you handed to another computer. Tell the user in one line which ones and what to do. What you write in this turn shows to the user.'], rules: [], toUser: true }
  if (kind === 'side-after') return { lines: ['[Qiao] The user asked this while you were working, and was told you would do it after that work: do it now, unless you did it already (then end the turn with no text). What you write in this turn shows to the user. Do just that: say nothing of how work you handed out stands; its answers come to you in turns of their own, maybe already on the way.'], rules: ['steps'], toUser: true }
  if (kind === 'waits-user') return { lines: ['[Qiao] Work you handed out waits for the user on a card in that Bot\'s chat. What you write in this turn shows to the user.'], rules: [], toUser: true }
  if (kind === 'card') return { lines: ['[Qiao] The user answered your card: what you write in this turn shows to the user.'], rules: ['steps'], toUser: true }
  if (kind === 'schedule') return { lines: ['[Qiao] A scheduled task opened this turn: what you write shows to the user.'], rules: [], toUser: true }
  if (kind === 'request') {
    if (turn.toUser) return { lines: [`[Qiao] ${turn.from} passed this on for you to answer the user: what you write in this turn shows to the user in your own chat, and nothing goes back to ${turn.from}.`], rules: [], toUser: true }
    return {
      lines: [`[Qiao] ${turn.from} asked you this. The last thing you write in this turn goes back to ${turn.from} as your answer; the user does not see this turn.${turn.quick !== undefined ? ` ${QUICK_NOTE(turn.quick)}` : ''}`],
      rules: ['request', ...(turn.remote ? ['remote'] : [])],
    }
  }
  if (kind === 'group') {
    if (turn.stalled) return { lines: [`[Qiao] The work you posted to the group "${turn.room}" stopped on a hand-off: the member it was handed to was never called. Call that member with post_to_group if the work goes on, or tell the user it stopped and what is left. What you write in this turn shows to the user.`], rules: [], toUser: true }
    if (turn.read) return { lines: [`[Qiao] The work you posted to the group "${turn.room}" has gone quiet, and the user already read how it ended there. If the group left a step to you (a push, a release, a decision), do it now. Then tell the user in one or two lines what came of it and what is left for them — they wait here for your word; do not retell the discussion. What you write in this turn shows to the user.`], rules: [], toUser: true }
    if (turn.done) return { lines: [`[Qiao] The work you posted to the group "${turn.room}" has gone quiet: tell the user in a line or two what they now have and what they must decide — unless you already told them in this chat how it ended; then write nothing. What you write in this turn shows to the user.`], rules: [], toUser: true }
    return { lines: [`[Qiao] News from the group "${turn.room}", which the user can read there. What you write in this turn shows to the user.`], rules: [], toUser: true }
  }
  if (kind === 'stopped') return { lines: [`[Qiao] ${turn.from} stopped your work. What you write goes back to ${turn.from}.`], rules: [] }
  if (kind === 'reply') {
    const from = turn.from ?? 'A Bot'
    if (turn.root !== undefined) {
      if (turn.out.length > 0) {
        return {
          lines: [`[Qiao] ${from}'s answer for the user's request ${quote(turn.root)} is in. Still out: ${list(turn.out)}. The user does not see this turn.`],
          rules: [],
        }
      }
      return {
        lines: [`[Qiao] Everything you handed out for the user's request ${quote(turn.root)} is back${turn.back.length > 0 ? ` (${list(turn.back)})` : ''}. If the request needs another step, hand it on in this turn: then the user does not see this turn, and you hear back when that is back too. Otherwise what you write in this turn is your report to the user, and they see it when the turn ends.`],
        rules: ['report'],
        toUser: true,
      }
    }
    if (turn.asker !== undefined) {
      return {
        lines: [turn.out.length > 0
          ? `[Qiao] This answer is for the work ${turn.asker} asked you for. Still out: ${list(turn.out)}; your answer goes to ${turn.asker} once all of it is back. The user does not see this turn.`
          : `[Qiao] This answer is for the work ${turn.asker} asked you for, and nothing else is out: the last thing you write in this turn goes to ${turn.asker} as your answer, with what came back. The user does not see this turn.`],
        rules: [],
      }
    }
    return { lines: [`[Qiao] ${from} answered. What you write in this turn shows to the user.`], rules: ['report'], toUser: true }
  }
  return undefined
}

export function install(rt) {
  const { ctx, state } = rt
  const works = () => state.works ?? {}
  const nameOf = id => rt.botOf(id)?.name
  // Qiao (12-12): work a Bot asked for, here (`from`) or on another computer (`remote`, which
  // has no Bot here to answer to). A reply for remote work used to read as one for the user:
  // Air's 小巧 reported to the user and asked Mac Mini anew, and Mac Mini's 小巧 waited for its
  // answer until it was stopped.
  const askedByBot = work => work !== undefined && (work.from !== undefined || work.remote !== undefined)
  const askerOf = work => (work.from !== undefined ? nameOf(work.from) : work.remote?.label) ?? 'the Bot that asked'

  // Turns the user does not see: their text goes to no one but the Bot's own record.
  rt.qiaoHiddenTurn = (sessionId, info) => {
    if (info === undefined || rt.groupOwners?.has(sessionId)) return false
    if (info.role !== 'reply' && info.role !== 'report') return false
    const work = info.work
    if (work === undefined || works()[work] === undefined) return false
    // A reply for the user's request is hidden while it runs: the turn shows when it ends
    // with nothing out (qiao/flow.js), so a turn that hands on the next step stays unseen.
    if (rt.qiaoIsRoot?.(work)) return true
    return rt.ownsWork(rt.selfOf(sessionId), work) && askedByBot(works()[work])
  }

  // What the host knows of the trigger of the turn `sessionId` runs.
  function turnOf(sessionId, messages) {
    const self = rt.selfOf(sessionId)
    const main = rt.isMain(self)
    const info = rt.live.get(sessionId)?.info
    if (info !== undefined && info.kind === SOURCE_KIND) {
      const from = info.senderName ?? nameOf(info.senderSessionId)
      // Work that waited for the user, taken up by the turn their answer opened (qiao/waits-user.js).
      if (info.role === 'request' && info.qiaoUserAnswered === true) return { kind: 'card-work', main, from, ...(typeof info.qiaoUserTyped === 'string' ? { typed: info.qiaoUserTyped } : {}), ...(typeof info.qiaoCardKept === 'string' ? { kept: info.qiaoCardKept } : {}), ...(info.qiaoBrowserBack === true ? { browserBack: true } : {}) }
      if (info.role === 'request') {
        // A piece of a request the user asked a quick answer for (qiao/quick-answer.js).
        const quick = rt.qiaoQuickWords?.(sessionId)
        return { kind: 'request', main, from, toUser: info.audience === 'user', remote: info.senderSessionId === undefined, ...(quick !== undefined ? { quick } : {}) }
      }
      if (info.role === 'progress' && info.note === 'waits-user') return { kind: 'waits-user', main }
      if (info.role === 'progress' && info.note === 'remote-files') return { kind: 'remote-files', main }
      // What the user asked while the Bot worked, handed over once that work was done (qiao/side-answer.js AFTER).
      if (info.role === 'progress' && info.note === 'side-after') return { kind: 'side-after', main }
      if (info.role === 'stopped') return { kind: 'stopped', main, from }
      // A group's news in the Bot's own chat: replies to its post, how the work there stands, a pause.
      if ((info.role === 'report' && info.work === undefined) || info.role === 'progress' || info.role === 'paused') {
        return { kind: 'group', main, room: rt.roomOf(info.roomId)?.name ?? 'a group', done: info.role === 'progress' && info.note === 'done', read: info.role === 'progress' && info.note === 'done-read', stalled: info.role === 'progress' && info.note === 'stalled' }
      }
      if (info.role === 'reply' || info.role === 'report') {
        const work = info.work
        if (work !== undefined && rt.qiaoIsRoot?.(work)) {
          return { kind: 'reply', main, from, root: works()[work]?.ask ?? '', out: rt.qiaoOutOf(work), back: rt.qiaoBackOf(work) }
        }
        if (work !== undefined && rt.ownsWork(self, work) && askedByBot(works()[work])) {
          return { kind: 'reply', main, from, asker: askerOf(works()[work]), out: rt.qiaoOutOf(work) }
        }
        return { kind: 'reply', main, from }
      }
      return undefined
    }
    // A task changed elsewhere (DSH's "[SCHEDULE CHANGE]" notice) opens no turn.
    const noticed = message => message?.source?.kind === 'schedule' && scheduleNotice((Array.isArray(message.content) ? message.content : []).map(block => block?.text ?? '').join(''))
    const trigger = messages.find(message => ['user', 'schedule', REPLY_KIND].includes(message?.source?.kind) && !noticed(message))
    if (trigger === undefined) return undefined
    if (trigger.source.kind === REPLY_KIND) return { kind: 'card', main }
    if (trigger.source.kind === 'schedule') return { kind: 'schedule', main }
    const content = Array.isArray(trigger.content) ? trigger.content : []
    const text = content.filter(block => block?.type === 'text').map(block => block.text ?? '').join('\n')
    const picture = content.some(block => block?.type === 'image' || block?.type === 'file') && text.replace(/\s+/g, '').length < 15
    const named = main
      ? Object.values(state.bots ?? {}).filter(bot => bot.id !== self && String(bot.name ?? '').length >= 2 && text.includes(bot.name)).map(bot => bot.name)
      : []
    const imGroup = imGroupOf(messages)
    return { kind: 'user', main, picture, named, text, ...(imGroup ? { imGroup } : {}) }
  }

  // Per Session, the turn each rule was last given in.
  const given = new Map()
  // Per Session, the turn whose work the packs' checks are given for (a user's, a request's or a schedule's, not an IM group's).
  const checkTurns = new Map()
  // The packs' checks that come up in `text` and were not given in the last REPEAT_TURNS turns, as one note; else undefined.
  const checksNote = (sessionId, text, turnNumber) => {
    try {
      if (!lightOn(state)) return undefined
      const seen = given.get(sessionId) ?? new Map()
      given.set(sessionId, seen)
      const checks = packChecksFor({ ask: text }, packChecks(state)).filter(check => !(typeof turnNumber === 'number' && seen.has(`check:${check}`) && turnNumber - seen.get(`check:${check}`) < REPEAT_TURNS))
      for (const check of checks) seen.set(`check:${check}`, turnNumber)
      return checks.length === 0 ? undefined : ['When this kind of work is done, Qiao checks it against the team\'s rules below (skip one that does not fit this work). Work to them from the start, so your report does not need taking back:', ...checks.map(check => `- ${check}`)].join('\n')
    } catch (error) {
      rt.warn?.('ds-bot: pack checks note not made: %s', error?.message ?? error)
      return undefined
    }
  }
  // The user's standing words for the team's listed actions (qiao/outward.js packGrantsOf: 「日限额你们自己定，50 到 500」,
  // 「以后改预算先问我」) not given in the last REPEAT_TURNS turns, as one note; else undefined. Lab pack-budget-delegate 12-17:
  // only the outward judge read them, so the member the lead handed the change to picked 600 and the user got a card.
  const grantsNote = (sessionId, turnNumber) => {
    try {
      if (!lightOn(state) || (packOutward(state).length === 0 && packOutwardTools(state).length === 0)) return undefined
      const seen = given.get(sessionId) ?? new Map()
      given.set(sessionId, seen)
      const lines = packGrantsOf(state.qiaoPackGrants).map(item => item.text).filter(text => !(typeof turnNumber === 'number' && seen.has(`grant:${text}`) && turnNumber - seen.get(`grant:${text}`) < REPEAT_TURNS))
      if (lines.length === 0) return undefined
      for (const text of lines) seen.set(`grant:${text}`, turnNumber)
      return ['What the user said in earlier requests about the team\'s listed actions (hard to take back: budgets, prices, posts…), oldest first, the later standing over the earlier. Stay inside what they allow; past it, Qiao asks the user first:', ...lines.map(text => `- ${JSON.stringify(text)}`)].join('\n')
    } catch (error) {
      rt.warn?.('ds-bot: pack grants note not made: %s', error?.message ?? error)
      return undefined
    }
  }
  // A call in such a turn that names a file bringing up checks not given yet (its arguments: a path, a script's text):
  // the note goes with its result, before the Bot writes and reports.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const sessionId = exec?.agent?.id
    if (sessionId === undefined || decision?.kind === 'block' || !rt.chatOwners?.has(sessionId)) return decision
    const turnNumber = rt.live.get(sessionId)?.turn
    if (turnNumber === undefined || checkTurns.get(sessionId) !== turnNumber) return decision
    let args
    try { args = JSON.stringify(exec.arguments ?? {}).slice(0, 4000) } catch { return decision }
    const text = checksNote(sessionId, args, turnNumber)
    if (text === undefined) return decision
    return { ...decision, additionalContexts: [...(decision?.additionalContexts ?? []), createUserMessage({ content: [{ type: 'text', text }], source: { kind: GUIDE_KIND, form: 'notice', summary: text.slice(0, 60) } })] }
  })
  rt.qiaoTurnNote = (sessionId, messages = [], turnNumber = rt.live.get(sessionId)?.turn) => {
    if (!rt.chatOwners?.has(sessionId)) return undefined
    // A job's notice that opens the turn takes up the work held for it first (qiao/background-jobs.js).
    if (messages.some(message => message?.source?.kind === 'tool-jobs')) rt.qiaoResumeHeld?.(sessionId)
    const turn = turnOf(sessionId, messages)
    // What this Session's part reads by (qiao/rules.js): the habits of the light framework that
    // are off stay out of the note, for the whole part.
    const rules = rulesFor(state, sessionId)
    const plain = turn === undefined ? undefined : noteFor(turn, rules)
    const briefed = state.prefs?.brief === true ? briefNote(plain) : plain
    // How this Main Bot works, its own level (qiao/lead.js); one habit with the light framework on.
    const lead = rules.ruleOn('H-lead-mode') ? rt.qiaoLeadOf?.(rt.selfOf(sessionId)) ?? '' : ''
    const note = lead !== '' ? dispatchNote(briefed, turn, lead === 'strict') : briefed
    // Background jobs still running, and a turn that takes up work held for one (qiao/background-jobs.js).
    const jobs = []
    // The task's rows (qiao/rows.js, Bot spec §39.6): the user's words and the others' parts at
    // the start of a row; where each row stands at a turn of the Bot that handed them out.
    const rows = rt.qiaoRowsNote?.(sessionId)
    if (rows !== undefined) jobs.push(rows)
    // The Main Bot's Qiao groups and who is in them, when the user speaks of a group or names a colleague in one.
    // Only in a turn all of whose messages are the user's own (qiaoUserOwnTurn, as list_bots' colleague names; at the
    // first step its events are not recorded yet, so the messages coming in are judged the same way):
    // an IM private chat or a message passed on is not the user, and the colleagues of every group are not theirs to read.
    if (turn?.kind === 'user' && turn.main && turn.imGroup === undefined && lightOn(state) && ((incoming => incoming === 'own' || (incoming === 'none' && rt.qiaoUserOwnTurn?.(sessionId) === true))(rt.qiaoUserOwnMessages?.(sessionId, messages)))) {
      try {
        const self = rt.selfOf(sessionId)
        const rooms = Object.values(state.rooms ?? {}).map(room => ({
          name: room.name,
          bots: (room.members ?? []).filter(id => id !== self).map(id => state.bots?.[id]?.name).filter(Boolean),
          people: (rt.qiaoRoomPeople?.(room.id) ?? []).map(person => person.name).filter(Boolean),
        }))
        if (speaksOfGroup(turn.text, rooms.flatMap(room => room.people))) {
          const line = groupsNote(rooms)
          if (line !== undefined) jobs.push(line)
        }
      } catch (error) {
        rt.warn?.('ds-bot: groups note not made: %s', error?.message ?? error)
      }
    }
    // A scheduled task of this chat that Qiao paused after the same failure twice
    // (qiao/schedule-repeat.js): the user's words may say it is fixed.
    if (turn?.kind === 'user' && turn.imGroup === undefined) {
      const paused = rt.qiaoSchedulePausedNote?.(sessionId)
      if (paused !== undefined) jobs.push(paused)
    }
    // The rule packs' checks this work will be held to (qiao/self-accept.js, qiao/acceptance.js), at the start of the work
    // that comes up for them: lab 12-17 (acme-new-row, acme2-propagate, acme-future-not-done) the Bot reported first, the check
    // sent it back, and the user read it take the report back. Also later in the turn, when a call names a file that
    // brings one up (below): 「新增项目，东州乐居宜家具」 names no 跟踪表, the file the Bot opens does.
    if (['user', 'request', 'schedule'].includes(turn?.kind) && turn.imGroup === undefined && rules.ruleOn('R-accept-checks-upfront')) {
      checkTurns.set(sessionId, turnNumber)
      if (checkTurns.size > 500) checkTurns.delete(checkTurns.keys().next().value)
      const asked = messages.filter(message => ['user', SOURCE_KIND, 'schedule'].includes(message?.source?.kind))
        .map(message => (Array.isArray(message.content) ? message.content : []).filter(block => block?.type === 'text').map(block => block.text ?? '').join('\n')).join('\n')
      const line = checksNote(sessionId, asked, turnNumber)
      if (line !== undefined) jobs.push(line)
    } else checkTurns.delete(sessionId)
    // The lines are the user's own words from any of their Bots' chats: in a user turn only when every message of it is
    // the user's own (as the groups line below: a colleague, an IM private chat or a message passed on is not the user;
    // review 12-17); a request or a schedule comes to the Bot's own chat only (qiaoTurnNote's first check).
    const ownTurn = turn?.kind !== 'user' || (incoming => incoming === 'own' || (incoming === 'none' && rt.qiaoUserOwnTurn?.(sessionId) === true))(rt.qiaoUserOwnMessages?.(sessionId, messages))
    if (['user', 'request', 'schedule'].includes(turn?.kind) && turn.imGroup === undefined && ownTurn && rules.ruleOn('R-pack-grants-known')) {
      const line = grantsNote(sessionId, turnNumber)
      if (line !== undefined) jobs.push(line)
    }
    if (note === undefined) return jobs.length > 0 ? jobs.join('\n') : undefined
    const seen = given.get(sessionId) ?? new Map()
    given.set(sessionId, seen)
    // A key whose rules are all off is not given, nor counted as given.
    const hasText = key => ruleText(key, rules) !== ''
    const fresh = note.rules.filter(hasText).filter(key => !(typeof turnNumber === 'number' && seen.has(key) && turnNumber - seen.get(key) < REPEAT_TURNS))
    for (const key of fresh) seen.set(key, turnNumber)
    const always = (note.always ?? []).filter(hasText)
    return [...note.lines, ...jobs, ...fresh.map(key => ruleText(key, rules)), ...always.map(key => ruleText(key, rules))].join('\n')
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || payload.signal?.aborted || payload.step !== 1) return decision
    const sessionId = payload.agent?.id
    if (sessionId === undefined || !rt.chatOwners?.has(sessionId)) return decision
    // qiao-im may have split an IM message's source block into a notice of its own by now:
    // read both what came in and what goes on.
    const messages = [...(payload.messages ?? []), ...(decision.messages ?? [])]
    const text = rt.qiaoTurnNote(sessionId, messages, payload.turn)
    if (text === undefined) return decision
    return {
      ...decision,
      messages: [...decision.messages, createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: GUIDE_KIND, form: 'snapshot', sections: [{ name: GUIDE_KIND, text }] },
      })],
    }
  })

}
