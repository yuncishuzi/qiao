// A Bot does not write over the user's uncommitted work in a task that only asked a question
// (Bot spec §39.16, 2026-11-26).
//
// In the lab the user asked "can the client be released?" with three files changed and not
// committed. dsh-qiao-guard stopped the group's `git checkout --` of them; a member then put one
// file back by writing it ("我用写入文件的方式改回"). The changes were the user's; the question
// asked for none to be made.
//
// So a Bot's write or edit of a file is stopped when all of this holds:
//
// - the file is tracked by git and has uncommitted changes;
// - no Bot made it what it is: no Bot wrote it with a write tool while it was clean (or new), or
//   what is in it now is no longer what the Bot's last write left (the user changed it since);
// - nothing the user said in the task asks for something to be made or changed (the rules of
//   dsh-qiao-guard/lib/asks.js: "看看可以发版了吗" asks for nothing; "把登录页改一下", "为什么报错？
//   修一下" and "能不能帮我改一下" do; "先别改" takes it back, "不要改别的" and "不用提交" do not);
// - the user has not said yes to this file in this task since the write was stopped: an option
//   picked on a card, or, after the Bot asked, a short typed yes (any other answer, or a no,
//   leaves it stopped).
//
// The Bot is told to leave the file and ask. A subagent a Bot started counts as that Bot's
// conversation.
//
// This module also keeps what the user said in a conversation's task, for these rules and for
// dsh-qiao-guard and qiao/outward.js (rt.qiaoTaskAsks, rt.qiaoTaskAsksChange, rt.qiaoTaskAsksCommit,
// rt.qiaoAskKey, and rt.qiaoTaskSaid: the same words with each card answer kept beside the card's question):
//
// - the request's words (qiao/steps.js), and what the user said in the conversation since their
//   last new request: a message that opens a turn while the Bot was not waiting for an answer
//   (its last words did not ask, no card was out) starts a new request; answers, messages into a
//   running turn, and later turns of the same request (a job's notice, a resume, the rest of a cut
//   reply) keep the words. What the user picked on a card counts as their words. "Waiting for an
//   answer": the Bot's last words end on a question (its last sentence, links and code left out),
//   and the conversation moved in the last IDLE_MS; later than that, the next message is a new request.
// - a schedule's prompt counts when the user made the schedule in Settings. One a Bot made in a turn
//   the user opened counts only for what both its prompt and the user's words in that turn ask for
//   (a change, a commit, a push, a tag, a release): a Bot cannot slip "and push" into it. What its
//   prompt asks for and the user's words did not (or said no to: "改一下，不用提交") is kept as a no
//   ("不用提交"), so a "提交" in the prompt never lets a commit through. A Bot's own schedule does not
//   speak for the user.
// - an answer to a card counts only within IDLE_MS of the card (as a typed answer does): later it says
//   yes to nothing and asks for nothing (only a no in it stands), and the next stop tells the Bot to ask again.
//
// Known limits, left for the general check of outward actions that is to replace these rules:
// only the write tools are seen (a shell command that rewrites a file is not: sed -i, a redirect,
// cp); what Bots wrote, which schedules the user made, each conversation's request and its words
// (`convo`), and what was stopped and said yes to are kept in memory only: after a restart a file a
// Bot changed is asked about once, a schedule made before it speaks for nobody, and a request goes
// on with only the words qiao/steps.js keeps (a request that had no row has none, and asks again).
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { ANSWER_IDLE_MS, LATE_NOTE, askedToChange as askedIn, askedToCommit as commitIn, asksOf, cardAnswer, cardQuestion, consentBook, endsOnQuestion, pickWords } from '../../dsh-qiao-guard/lib/asks.js'
import { REPLY_KIND } from '../src/host/constants.js'
import { hasMakeWord } from './dispatch.js'
import { WRITE_TOOLS } from './turn-files.js'
import { imGroupOf } from './turn-guide.js'
import { originKind } from './message-origin.js'

const DIRTY_TTL_MS = 3000
const SAID_KEPT = 8
// A message this long after the conversation last moved is the user's next request, whatever the
// Bot's last words were; a card answered this long after it was asked says yes to nothing; a seat
// between turns stays on its last task this long (dsh-qiao-guard/lib/asks.js ANSWER_IDLE_MS).
/**
 * The user's own words in a message they typed: quoted lines ("> …") out, and the body of each <qiao-ref> card out
 * (written by the host or a page: a workbench's 「要改的工作台」, a picked element; review 12-12). What they typed around
 * the cards stays. Pure.
 */
export const ownText = text => String(text ?? '').replace(/<qiao-ref(?:[ \t][^>]*)?>[^<]*<\/qiao-ref>/g, '').split('\n').filter(line => !/^\s*>/.test(line)).join('\n').trim()

export const IDLE_MS = ANSWER_IDLE_MS
// What a Bot-made schedule's prompt may still ask for, said plainly (see ownPrompt), and the no for
// each that its prompt asks for and the user did not.
const PLAIN_ASKS = { change: '改一下', commit: '提交', push: '推送到远端', tag: '打 tag', release: '发版吧' }
const PLAIN_NOS = { commit: '不用提交', push: '不要推送', tag: '不要打 tag', release: '不要发版' }
const SCHEDULE_TOOLS = new Set(['schedule_create', 'schedule_update'])

/** Whether some sentence of the user's asks for something to be made or changed. Pure. */
export const askedToChange = texts => askedIn(texts, hasMakeWord)
/** Whether the user's words ask for a commit: said so, or asked for a change and did not say no commit. Pure. */
export const askedToCommit = texts => commitIn(texts, hasMakeWord)

/** Whether git tracks `path` and it has uncommitted changes; false when git cannot say. */
export function gitDirty(path) {
  return new Promise((done) => {
    execFile('git', ['-C', dirname(path), 'status', '--porcelain', '--untracked-files=no', '--', path], { timeout: 2000, windowsHide: true }, (error, stdout) => {
      done(!error && String(stdout ?? '').trim() !== '')
    })
  })
}

/** What is in a file now, as a hash; undefined when it cannot be read. */
export function fileHash(path) {
  try {
    return createHash('sha1').update(readFileSync(path)).digest('hex')
  } catch {
    return undefined
  }
}

/** The files a write tool call names: its path argument, or every file an apply_patch body touches. */
export function writePaths(name, args) {
  if (name === 'apply_patch') {
    const body = [args?.patch, args?.input, args?.diff].find(value => typeof value === 'string') ?? ''
    return [...body.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map(match => match[1].trim())
  }
  const path = [args?.file_path, args?.path, args?.target_file, args?.filePath, args?.file].find(value => typeof value === 'string' && value !== '')
  return path === undefined ? [] : [path]
}

/**
 * The prompts a schedule's message carries (DSH's "[SCHEDULE REMINDER]" framing, one or a batch,
 * or the "[Scheduled task] …" lines a group gets); undefined when the text is no reminder. Pure.
 */
export function schedulePrompts(text) {
  const said = String(text ?? '')
  if (/^\[SCHEDULE REMINDER/.test(said)) {
    const prompts = []
    try {
      const one = /^reminder_prompt_json: (.*)$/m.exec(said)
      const batch = /^reminders_json: (.*)$/m.exec(said)
      if (one) prompts.push(JSON.parse(one[1]))
      if (batch) for (const entry of JSON.parse(batch[1])) prompts.push(entry?.reminder_prompt)
    } catch {
      return []
    }
    return prompts.filter(prompt => typeof prompt === 'string').map(prompt => prompt.trim()).filter(Boolean)
  }
  const lines = said.split('\n').filter(line => line.trim() !== '')
  if (lines.length > 0 && lines.every(line => line.startsWith('[Scheduled task] '))) {
    return lines.map(line => line.slice('[Scheduled task] '.length).trim()).filter(Boolean)
  }
  return undefined
}

/** What the user chose on a question card, as lib/asks.js cardAnswer gives it: the options they picked (of the card's), then their own words. */
export function cardPicks(question, answer) {
  const labels = new Set((question?.options ?? []).map(option => option?.label))
  const picked = (Array.isArray(answer?.selected) ? answer.selected : []).filter(label => typeof label === 'string' && labels.has(label))
  const selected = question?.multiSelect === true ? [...new Set(picked)] : picked.slice(0, 1)
  const custom = typeof answer?.custom === 'string' ? answer.custom.trim() : ''
  return [...selected.map(text => ({ text, picked: true })), ...(custom !== '' ? [{ text: custom, picked: false }] : [])]
}

export function userChangesText(path) {
  return `Not written: ${path} has changes that are not committed and that no Bot made, so they may be the user's own work in progress, and nothing the user said in this task asks for anything to be changed. Leave the file as it is, and do not put it back another way. Tell the user what you found and ask (ask_user) whether to change it; if you are working on a part for another Bot, say so in what you hand back. Once the user has said yes to it in this conversation, the write runs.`
}

const textOf = content => (Array.isArray(content) ? content : []).map(block => (block?.type === undefined || block.type === 'text' ? block?.text ?? '' : '')).join('\n').trim()

export function install(rt) {
  const { ctx } = rt
  const dirty = rt.config?.gitDirty ?? gitDirty
  const hashOf = rt.config?.fileHash ?? fileHash
  const now = rt.config?.now ?? Date.now
  // Files a Bot made what they are, with what its last write left in them.
  const wrote = new Map()
  const checked = new Map()
  // Writes let through, waiting for their result: the files that become a Bot's once they ran.
  const running = new Map()
  // Writes stopped and waiting for the user, and what the user said yes to (dsh-qiao-guard/lib/asks.js).
  const book = consentBook({ now })
  // Per conversation: which request it is on (`episode`, counted up at each new request), what the
  // user said in it, whether the Bot's last words asked the user, and what opened the running turn.
  const convo = new Map()
  // Schedule prompts the user made: prompt → the words it stands for (its own text when made in
  // Settings; for one a Bot made in a turn the user opened, what both asked for, said plainly).
  const userPrompts = new Map()
  const argsOf = (raw) => {
    if (raw !== null && typeof raw === 'object') return raw
    try { return JSON.parse(raw ?? '{}') } catch { return {} }
  }
  // A subagent a Bot started is that Bot's conversation.
  const sidOf = exec => exec.agent?.session?.header?.parentSession ?? exec.agent?.session?.id ?? exec.agent?.id
  const bound = (map, max = 500) => { if (map.size > max) map.delete(map.keys().next().value) }
  const convoOf = (id) => {
    let entry = convo.get(id)
    if (entry === undefined) {
      entry = { episode: 0, texts: [], said: [], key: undefined, asked: false, opener: undefined, fresh: false, at: undefined }
      convo.set(id, entry)
      bound(convo)
    }
    return entry
  }

  // The task a conversation works on, as a key: a yes holds in it, and the user's words of it count.
  // A Bot's own chat is on the user's request until the next one; another Session (a seat, a
  // member's part) on the task qiao/steps.js names, and on its own requests as well.
  // Between a seat's turns qiao/steps.js names no task (its step is gone): the one it was last on
  // stands, so a card the user answers then holds for that task (2026-11-26 followup 中-D), for
  // IDLE_MS after it was last on it (named by its step while it spoke, asked or worked, or at the end
  // of a turn on it, or when a card of it was answered in time); later the seat is on no task, and what
  // the user said in that one (a "发版") no longer speaks for it. Nothing brings an expired one back.
  const lastTask = new Map()
  const turnStarted = new Map()
  rt.qiaoAskKey = (sessionId) => {
    const episode = convo.get(sessionId)?.episode ?? 0
    if (rt.chatOwners?.has?.(sessionId)) return `chat#${episode}`
    let task = rt.qiaoTaskKey?.(sessionId)
    if (task !== undefined) {
      lastTask.delete(sessionId)
      lastTask.set(sessionId, { task, at: now() })
      bound(lastTask)
    } else {
      const last = lastTask.get(sessionId)
      if (last !== undefined && now() - last.at <= IDLE_MS) task = last.task
    }
    return `${task ?? '-'}#${episode}`
  }
  const fresh = last => last !== undefined && now() - last.at <= IDLE_MS
  // A card of the seat's last task answered in time: the turn it opens is on that task again. Only
  // while that task still stands: a card asked after it expired was asked on no task.
  const stillOn = (sessionId) => {
    const last = lastTask.get(sessionId)
    if (fresh(last)) last.at = now()
  }
  const saidIn = (sessionId) => {
    const entry = convo.get(sessionId)
    return entry !== undefined && entry.key === rt.qiaoAskKey(sessionId) ? entry.texts : []
  }
  // `card`: these words are what the user chose on a card, `{ question }` (the card's question, a Bot's words):
  // qiao/outward.js gives the two to its model together (§3.2 of the outward-action spec).
  // `own`: the user's own client sent it (message-origin confirmed, not IM, not a colleague's): the item keeps its
  // text without quoted lines as `own`, for the bottom lines judged by the user's words (§20.2-10b).
  const addSaid = (sessionId, texts, card, own = false) => {
    const entry = convoOf(sessionId)
    const key = rt.qiaoAskKey(sessionId)
    if (entry.key !== key) { entry.key = key; entry.texts = []; entry.said = [] }
    const kept = texts.map(text => String(text).slice(0, 2000)).filter(Boolean)
    // A click on the host's own card is no task wording (review 12-12).
    if (card?.host !== true) entry.texts = [...entry.texts, ...kept].slice(-SAID_KEPT)
    if (kept.length === 0) return
    const at = now()
    const mine = ownText
    const item = card === undefined ? kept.map(text => ({ text, at, ...(own === true ? { own: mine(text) } : {}) })) : [{ question: String(card.question ?? '').slice(0, card.host === true ? 4000 : 600), picks: kept, at, ...(card.host === true ? { host: true } : {}) }]
    // The user's own words are not crowded out by clicks on the host's cards (review 12-12): those keep their own room.
    const all = [...(entry.said ?? []), ...item]
    const clicks = all.filter(one => one.host === true).slice(-SAID_KEPT)
    const rest = all.filter(one => one.host !== true).slice(-SAID_KEPT)
    entry.said = all.filter(one => clicks.includes(one) || rest.includes(one))
  }
  const newRequest = (sessionId, texts, own = false) => {
    const entry = convoOf(sessionId)
    entry.episode += 1
    entry.key = rt.qiaoAskKey(sessionId)
    entry.texts = []
    entry.said = []
    addSaid(sessionId, texts, undefined, own)
  }
  // A schedule's message stands for the user's words only with prompts the user made.
  const promptWords = prompts => prompts.flatMap(prompt => userPrompts.get(prompt) ?? [])
  const userWords = (text) => {
    const prompts = schedulePrompts(text)
    return prompts === undefined ? [text] : promptWords(prompts)
  }
  // `asked`: what the user asked for in the turn a Bot made it in; undefined when the user made it.
  const ownPrompt = (prompt, asked) => {
    const said = typeof prompt === 'string' ? prompt.trim() : ''
    if (said === '') return
    let words = [said]
    if (asked !== undefined) {
      const wants = asksOf([said], hasMakeWord)
      const user = asksOf(asked, hasMakeWord)
      words = [
        ...Object.keys(PLAIN_ASKS).filter(what => wants[what] && user[what]).map(what => PLAIN_ASKS[what]),
        // Last, so they stand over the rest: a commit follows a change unless it is said no to.
        ...Object.keys(PLAIN_NOS).filter(what => wants[what] && !user[what]).map(what => PLAIN_NOS[what]),
      ]
    }
    userPrompts.delete(said)
    userPrompts.set(said, words)
    if (userPrompts.size > 500) userPrompts.delete(userPrompts.keys().next().value)
  }
  // The Settings form made this schedule (src/host/schedules.js): the user's.
  rt.qiaoUserSchedule = prompt => ownPrompt(prompt)

  // What the user said in the task a Session works on.
  const taskAsks = rt.qiaoTaskAsks
  rt.qiaoTaskAsks = sessionId => [...new Set([...(taskAsks?.(sessionId) ?? []).flatMap(userWords), ...saidIn(sessionId)])]
  // The same words for qiao/outward.js's model, oldest first: { text } for what the user typed (or a
  // schedule of theirs asks), { question, picks } for what they chose on a Bot's card, with its question.
  // The task's words come in when they were said (qiao/steps.js keeps the times); one with no time
  // (the request itself) stands first.
  rt.qiaoTaskSaid = (sessionId, { times: timed = false } = {}) => {
    const entry = convo.get(sessionId)
    const own = entry !== undefined && entry.key === rt.qiaoAskKey(sessionId) ? entry.said ?? [] : []
    const typed = new Set(own.filter(item => item.text !== undefined).map(item => item.text))
    const times = rt.qiaoTaskAskTimes?.(sessionId) ?? new Map()
    const asks = [...new Set((taskAsks?.(sessionId) ?? []).flatMap(userWords))].filter(text => typeof text === 'string' && text.trim() !== '' && !typed.has(text))
    const all = [...asks.map(text => ({ text, at: times.get(text) ?? 0 })), ...own]
    return all.map((item, index) => ({ item, index })).sort((a, b) => (a.item.at ?? 0) - (b.item.at ?? 0) || a.index - b.index)
      .map(({ item }) => { if (timed) return { ...item }; const { at: _at, ...rest } = item; return rest })
  }
  // Whether the user asked for a change, a commit: undefined when nothing is known of the task.
  rt.qiaoTaskAsksChange = (sessionId) => {
    const words = rt.qiaoTaskAsks(sessionId)
    return words.length === 0 ? undefined : askedToChange(words)
  }
  rt.qiaoTaskAsksCommit = (sessionId) => {
    const words = rt.qiaoTaskAsks(sessionId)
    return words.length === 0 ? undefined : askedToCommit(words)
  }
  // Whether a Bot made this file what it is now: its last write left what is in it.
  const ownNow = (path) => {
    const left = wrote.get(path)
    if (left === undefined) return false
    if (hashOf(path) === left) return true
    // Changed since (the user's edit): the user's again, and its git state is looked at afresh.
    wrote.delete(path)
    checked.delete(path)
    return false
  }
  // 「这次都可以」 on a host's bottom-line card (§20.2-10b): as if the user said so in this request. The card's text
  // is the host's own (qiao/outward.js cardText), the pick the user's click in their client.
  rt.qiaoRequestPick = (sessionId, question, pick) => addSaid(sessionId, [String(pick)], { question: String(question ?? ''), host: true })
  // For dsh-qiao-guard: a Bot taking back a file it wrote itself is not the user's work thrown away.
  rt.qiaoBotWrote = path => ownNow(resolve(String(path)))

  // What was stopped and what the user said yes to, for this module and for dsh-qiao-guard (it
  // keeps its stops here, kb-memory.js hands it over): one place sees every answer.
  rt.qiaoConsent = book
  // An answer to a card. One that says yes to something stopped is that yes and nothing more (a
  // "改吧" for one file asks for no other change); any other is what the user said in the task: a
  // "发版" picked on a card the Bot asked on its own, a "修" picked on another question it asked
  // while something waited, a "先不发" (a no stays a no in the words too).
  // `late`: answered more than IDLE_MS after the card was asked, or when it was asked is not known (a
  // card from before askedAt was kept). A late answer says yes to nothing, and of what it says only a
  // no stands ("先不发" still takes back an earlier "发版"; a "发版" picked asks for nothing).
  const answered = (sessionId, picks, question, late, askedAt) => {
    const given = book.card(sessionId, picks, question, { late, ...(typeof askedAt === 'number' ? { askedAt } : {}) })
    if (given !== undefined && given.length > 0) return
    const words = pickWords(picks)
    if (late) {
      const asksNothing = text => !Object.values(asksOf([text], hasMakeWord)).some(Boolean)
      addSaid(sessionId, words.filter(asksNothing), { question })
    } else addSaid(sessionId, words, { question })
  }
  // The posts that carry a card's answer into a group, by their request id (src/host/channel.js marks
  // them before they go): qiao/task-sheet.js keeps them out of the task's asks, src/host/turns.js and
  // groups.js mark their log lines so qiao/steps.js makes no row's ask of them. A card's answer is a
  // yes or a no to what was asked, never a request of the user's (§39.16).
  const cardPosts = new Set()
  rt.qiaoCardPost = (rpcId) => {
    if (typeof rpcId !== 'string') return
    cardPosts.add(rpcId)
    if (cardPosts.size > 500) cardPosts.delete(cardPosts.values().next().value)
  }
  rt.qiaoIsCardPost = rpcId => typeof rpcId === 'string' && cardPosts.has(rpcId)
  // The user answered a card asked in a group (src/host/channel.js): the answer goes into the group
  // as the user's message to the member, so the seat that asked never reads it as the user's.
  // When the card was asked (src/host/tools.js askedAt; for a private chat questionReply carries it in
  // the message's source): unknown counts as late.
  const lateCard = askedAt => typeof askedAt !== 'number' || now() - askedAt > IDLE_MS
  rt.qiaoCardAnswered = (sessionId, question, answer) => {
    const picks = cardPicks(question, answer)
    const asked = [question?.question, question?.detail].filter(part => typeof part === 'string').join(' ')
    const late = lateCard(question?.askedAt)
    if (sessionId === undefined || picks.length === 0) return
    if (!late) stillOn(sessionId)
    answered(sessionId, picks, asked, late, question?.askedAt)
  }

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    const type = event?.type
    const when = typeof event?.time === 'number' ? event.time : Date.now()
    if (type === 'turn/start') {
      const entry = convoOf(id)
      entry.fresh = true
      entry.opener = undefined
      turnStarted.set(id, now())
      bound(turnStarted)
      return
    }
    // The seat was on its task until this turn ended (qiao/steps.js has already let go of the step),
    // if the turn was on it.
    if (type === 'turn/end') {
      const last = lastTask.get(id)
      const started = turnStarted.get(id)
      turnStarted.delete(id)
      if (fresh(last) && (started === undefined || last.at >= started)) last.at = now()
      return
    }
    if (type === 'assistant/message') {
      rt.qiaoAskKey(id)
      const text = textOf(event.data?.message?.content)
      const entry = convo.get(id)
      if (entry !== undefined) {
        entry.asked = endsOnQuestion(text)
        entry.at = when
      }
      book.botSaid(id, text)
      return
    }
    if (type === 'tool/call' && event.data?.name === 'ask_user') {
      const entry = convo.get(id)
      if (entry !== undefined) {
        entry.asked = true
        entry.at = when
      }
      // A seat asking is on its task until the card's answer (see lastTask).
      rt.qiaoAskKey(id)
      return
    }
    if (type !== 'user/message') return
    const kind = event.data?.source?.kind
    const entry = convoOf(id)
    const opens = entry.fresh
    entry.fresh = false
    if (opens) entry.opener = kind
    // Long quiet: the Bot's question, if any, is not what this message answers.
    const idle = entry.at !== undefined && when - entry.at > IDLE_MS
    if (kind === 'user' || kind === REPLY_KIND || kind === 'schedule') entry.at = when
    const text = textOf(event.data?.content)
    if (kind === REPLY_KIND) {
      // The answer to a card: what the user picked and wrote, never the card's other options.
      const picks = cardAnswer(text)
      if (picks === undefined) return
      // Late by when the card was asked, not by when the conversation last moved (a schedule's turn
      // in between moves it); after a restart too.
      const late = lateCard(event.data?.source?.askedAt)
      if (!late) stillOn(id)
      answered(id, picks, cardQuestion(text), late, event.data?.source?.askedAt)
      entry.asked = false
      return
    }
    if (kind !== 'user' && kind !== 'schedule') return
    if (text === '' || (kind === 'schedule' && /^\[SCHEDULE CHANGE\]/.test(text))) return
    // What the user typed in a Bot's own chat may give a rule pack's actions a standing permission
    // (qiao/outward.js, kb rule-packs §12). Never a group's (a colleague's words are the owner's
    // message there), an IM group's, or a schedule's (review 2026-12-10).
    // Only a message the user's own client sent (this computer, the phone, another computer: message-origin's
    // mark by request id); never IM, whose sender may be anyone in a chat (second review 2026-12-10).
    // Quoted lines ("> …": a push card's text a chip reply quotes, a Bot's words the user quoted) are not
    // the user's words (third review 2026-12-10). A line from a sender it cannot confirm (IM, a request
    // whose mark has lapsed, after a restart) is never a permission; it only takes the kept ones back.
    let sure = false
    if (kind === 'user' && rt.chatOwners?.has?.(id)) {
      // 引用（<qiao-ref>）的正文不是用户的话：页面替用户发的「按提议做一个…」带着模型写的提议（工作台设计稿 §17，复审 12-12）。
      const own = ownText(text)
      const rpcId = event.data?.source?.rpcId
      const origin = typeof rpcId === 'string' ? rt.qiaoRequestOrigin?.(rpcId) : undefined
      const confirmed = origin !== undefined && originKind(origin) !== 'colleague' && imGroupOf([event.data]) === undefined
      sure = confirmed
      if (confirmed) rt.qiaoPackGrantWords?.([own], when, rpcId)
      else rt.qiaoPackGrantsHold?.(own)
      // Grants for tools and folders (qiao/grants.js, F9): the host's card asks first; unconfirmed ones only take back.
      if (confirmed) rt.qiaoGrantWords?.(id, own, when, rpcId)
      else rt.qiaoGrantsHold?.(own)
    }
    // A reminder speaks for the user only with the prompts the user made.
    const words = kind === 'schedule' ? promptWords(schedulePrompts(text) ?? []) : [text]
    // A typed yes to what was stopped is that yes and nothing more, as on a card.
    const given = kind === 'user' && !idle ? book.typed(id, text) : undefined
    if (given !== undefined && given.length > 0) { entry.asked = false; return }
    // A message that opens a turn while the Bot waits for no answer (or after a long quiet) is the
    // user's next request.
    if (opens && (!entry.asked || idle)) {
      newRequest(id, words, sure)
      // The user's own requests in a Bot's own chat (qiao/work-patterns.js, workbench spec §17).
      if (sure) rt.qiaoWorkAsk?.(id, ownText(text))
    }
    else addSaid(id, words, undefined, sure)
    entry.asked = false
  })

  ctx.on('tools/result', (exec, result) => {
    const key = exec?.callId ?? exec
    const paths = running.get(key)
    if (paths !== undefined) {
      running.delete(key)
      if (result?.isError === true) return
      for (const path of paths) {
        const left = hashOf(path)
        if (left === undefined) continue
        wrote.set(path, left)
        bound(wrote, 5000)
      }
      return
    }
    // A schedule a Bot makes in a turn the user opened is the user's.
    if (!SCHEDULE_TOOLS.has(exec?.name) || result?.isError === true) return
    const sessionId = exec.agent === undefined ? undefined : sidOf(exec)
    const opener = sessionId === undefined ? undefined : convo.get(sessionId)?.opener
    if (opener === 'user' || opener === REPLY_KIND) ownPrompt(argsOf(exec.arguments)?.prompt, rt.qiaoTaskAsks(sessionId))
  })

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!WRITE_TOOLS.has(exec.name)) return next()
    const sessionId = sidOf(exec)
    if (sessionId === undefined || !rt.isBotSession?.(sessionId)) return next()
    const base = rt.sessionFolder?.(exec.agent?.session ?? exec.agent)
    const paths = writePaths(exec.name, argsOf(exec.arguments)).map(path => (isAbsolute(path) ? resolve(path) : base ? resolve(base, path) : undefined)).filter(Boolean)
    const task = rt.qiaoAskKey(sessionId)
    const becomes = []
    for (const path of paths) {
      if (ownNow(path)) { becomes.push(path); continue }
      if (book.granted(sessionId, { kind: 'write', task, match: key => key === path })) continue
      const known = checked.get(path)
      const isDirty = known !== undefined && Date.now() - known.at < DIRTY_TTL_MS ? known.value : await Promise.resolve(dirty(path)).catch(() => false)
      checked.set(path, { at: Date.now(), value: isDirty })
      bound(checked)
      // Clean or new: once the write ran, what the file is, is a Bot's doing.
      if (!isDirty) { becomes.push(path); continue }
      if (askedToChange(rt.qiaoTaskAsks(sessionId))) continue
      const late = book.late(sessionId, task)
      book.stopped(sessionId, { kind: 'write', group: 'write', key: path, task })
      rt.qiaoInsightsNote?.('userChangesKept')
      return { kind: 'deny', reason: userChangesText(path) + (late ? LATE_NOTE : '') }
    }
    if (becomes.length > 0) {
      running.set(exec.callId ?? exec, becomes)
      bound(running)
    }
    return next()
  })
}
