// A message that is only "stop" (Bot spec §39.10): the host does what the matching Stop
// button does, with no model call. Before, "停下" went to the Bot like any message: it read
// it at its next step (a long command holds that off), and stopping the rest was up to the
// model; on 2026-11-24 小巧 stopped one of the two places 苏木 worked in.
//
// Only a whole message (trimmed; spaces, punctuation and the @names of the group ignored)
// that is one of the words below counts; "不要停" or "停一下，先看看这个" go to the Bot as
// before. What it stops, by where it was written:
//  - an "all" word, anywhere: the Bot page's 全部停下 (rt.qiaoStopAll);
//  - a group, naming members with @: each named member's work in that group, as the stop
//    button beside it (rt.stopMemberWork); naming nobody: the group's 全部停下
//    (rt.stopRoomWork);
//  - a Main Bot's own chat: its one open task, as 停止任务 on the task board
//    (rt.qiaoStopTask); with none, its own running turn; with several, nothing here: the
//    message goes to the Bot, which asks which;
//  - another Bot's own chat: its one task on the board when it has one, else its work in
//    that chat (rt.qiaoStopSession, which the board's stop uses too).
// Nothing at work there: the message goes to the Bot as before. A colleague's message in a
// shared group does not stop anything here.
// The user's words show in the chat as they wrote them (a plugin record, qiao/side-answer.js),
// followed by what the buttons show: the group's "stopped" lines, the task board's stopped
// task, and in a Bot's own chat a notice "<name> 的工作被停下了".
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { SAID_RECORD, NOTICE_RECORD } from './side-answer.js'
import { STOPPED_KIND } from './stop.js'
import { ALL_WORDS } from '../src/shared/mentions.js'
import { mentionsIn } from '../src/host/groups.js'

export const STOP_ONE = [
  '停', '停停', '停停停', '停下', '停下来', '停一下', '停一停', '停吧', '停止', '先停', '先停下', '先停下来', '先停一下',
  '别做了', '先别做了', '不用做了', '不做了', '先不做了', '别弄了', '先别弄了', '别干了', '先别干了', '别搞了', '先别搞了',
  'stop', 'stopit', 'stopnow', 'pleasestop', 'stopplease',
]
export const STOP_ALL = [
  '全部停下', '全部停下来', '全部停', '全部停止', '全部停掉', '全部先停下', '全停', '全停下', '全都停下', '全都停',
  '都停下', '都停下来', '都先停下', '都停', '都别做了', '全部别做了', '大家停下', '大家都停下', '大家别做了', '所有人停下',
  'stopall', 'stopallwork', 'stopeverything', 'stopeveryone', 'allstop', 'everyonestop', 'everybodystop',
]
const ONE = new Set(STOP_ONE)
const ALL = new Set(STOP_ALL)

// The words of a message without spaces, punctuation, case and the given @names.
export function stopWordsOf(text, names = []) {
  let value = String(text ?? '')
  for (const name of [...names, ...ALL_WORDS].filter(Boolean).sort((a, b) => b.length - a.length)) value = value.split(`@${name}`).join(' ')
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
}
/** 'all', 'one' or undefined: whether the whole message is a stop word. */
export function stopKind(text, names = []) {
  const words = stopWordsOf(text, names)
  if (words === '') return undefined
  if (ALL.has(words)) return 'all'
  return ONE.has(words) ? 'one' : undefined
}

export function install(rt) {
  const busy = sessionId => sessionId !== undefined && ((rt.qiaoBusy?.(sessionId) ?? rt.live?.get(sessionId)?.turn !== undefined) || rt.hasSubagents?.(sessionId) === true)
  const stoppedNote = text => `[Qiao] The user wrote "${text}" in this chat, and Qiao stopped what you were doing, as the Stop button does. Do not pick it up again unless the user asks.`
  const reasonOf = text => (/[一-鿿]/.test(text) ? `用户在聊天里说「${text}」` : `The user wrote "${text}"`)
  const record = async (sessionId, type, data) => {
    try {
      const agent = await rt.resolveAgent(sessionId)
      rt.qiaoAppendRecord(agent.session, type, data)
    } catch (error) {
      rt.warn?.('ds-bot: %s not written into %s: %s', type, sessionId, error?.message ?? error)
    }
  }
  const tell = async (sessionId, text) => {
    const agent = await rt.resolveAgent(sessionId).catch(() => undefined)
    agent?.inject(createUserMessage({ content: [{ type: 'text', text }], source: { kind: STOPPED_KIND, form: 'snapshot', sections: [{ name: STOPPED_KIND, text }] } }))
  }
  const anyoneAtWork = () => Object.keys(rt.workView?.() ?? {}).length > 0
    || Object.values(rt.state?.rooms ?? {}).some(room => rt.roomBusy?.(room.id) === true || (rt.roomWorkView?.()?.[room.id]?.length ?? 0) > 0)
    || (rt.qiaoBoardView?.() ?? []).some(item => item.done !== true)
  const openTasksOf = botId => (rt.qiaoBoardView?.() ?? []).filter(item => item.done !== true && item.origin?.botId === botId)

  const stopAll = async (sessionId, text, inRoom) => {
    if (!anyoneAtWork()) return false
    await record(sessionId, SAID_RECORD, { text })
    const result = await rt.qiaoStopAll(reasonOf(text))
    const names = (result?.alsoStopped ?? []).filter(Boolean)
    if (!inRoom) await record(sessionId, NOTICE_RECORD, { reason: 'stopped', all: true, ...(names.length > 0 ? { name: names.join('、') } : {}) })
    return true
  }

  /**
   * The user sent `text` to `sessionId` (a Bot's own chat or a group); true when it was a
   * stop word and the host acted on it, so it goes no further.
   */
  rt.qiaoStopWords = async (args) => {
    const handled = await stopWords(args)
    // Usage insights (§39.15): a whole-message stop the host handled.
    if (handled === true) rt.qiaoInsightsStop?.('exact')
    return handled
  }
  const stopWords = async ({ sessionId, text, origin } = {}) => {
    if (rt.config?.stopWords === false || rt.readOnly?.() !== undefined || typeof sessionId !== 'string') return false
    if (origin !== null && typeof origin === 'object' && origin.member !== undefined) return false
    const room = rt.roomOf(sessionId)
    if (room !== undefined) {
      const members = room.members.map(rt.botOf).filter(Boolean)
      const names = members.flatMap(bot => [bot.name, ...(Array.isArray(bot.formerNames) ? bot.formerNames : [])])
      const kind = stopKind(text, names)
      if (kind === undefined) return false
      if (kind === 'all') return stopAll(room.id, text, true)
      const { all, found } = mentionsIn(text, members)
      const work = rt.roomWorkView?.()?.[room.id] ?? []
      if (all || found.length === 0) {
        if (rt.roomBusy?.(room.id) !== true && work.length === 0) return false
        await record(room.id, SAID_RECORD, { text })
        await rt.stopRoomWork(room.id)
        return true
      }
      const atWork = found.filter(bot => busy(rt.own(room.sessions, bot.id)) || work.some(item => item.botId === bot.id))
      if (atWork.length === 0) return false
      await record(room.id, SAID_RECORD, { text })
      for (const bot of atWork) await rt.stopMemberWork(room.id, bot.id)
      return true
    }
    const botId = rt.chatOwners?.get(sessionId)
    const bot = rt.botOf(botId)
    if (bot === undefined) return false
    const kind = stopKind(text)
    if (kind === undefined) return false
    if (kind === 'all') return stopAll(sessionId, text, false)
    const tasks = openTasksOf(bot.id)
    // Several open tasks: which one is not for the host to guess.
    if (tasks.length > 1) return false
    if (tasks.length === 1) {
      await record(sessionId, SAID_RECORD, { text })
      const result = await rt.qiaoStopTask(tasks[0].id, reasonOf(text))
      // A request's Bot hears it from the board; a task of its own is told here.
      if (tasks[0].kind !== 'request') await tell(sessionId, stoppedNote(text))
      const names = (result?.stopped ?? []).filter(Boolean)
      await record(sessionId, NOTICE_RECORD, { reason: 'stopped', botId: bot.id, ...(names.length > 0 ? { name: names.join('、') } : {}) })
      return true
    }
    if (!busy(sessionId)) return false
    await record(sessionId, SAID_RECORD, { text })
    if (typeof rt.qiaoStopSession === 'function') await rt.qiaoStopSession(sessionId)
    else (await rt.resolveAgent(sessionId)).cancel({ kind: 'hook', reason: 'ds-bot/stopped' })
    await tell(sessionId, stoppedNote(text))
    await record(sessionId, NOTICE_RECORD, { reason: 'stopped', botId: bot.id })
    return true
  }

  /**
   * The Stop button of a Bot's own chat (the send button while it works there, 2026-12-07):
   * as "停" there, except that several open tasks all stop (the user's choice: 全部停下 for
   * what this chat asked for) and nothing is written as the user's words. True when something
   * was at work.
   */
  rt.qiaoStopChat = async (botId) => {
    if (rt.readOnly?.() !== undefined) return false
    const bot = rt.botOf(botId)
    if (bot === undefined) return false
    const sessionId = rt.chatOf(bot.id)
    const tasks = openTasksOf(bot.id)
    if (tasks.length === 0 && !busy(sessionId)) return false
    const reason = '用户在聊天里点了停止'
    const names = []
    for (const task of tasks) {
      const result = await rt.qiaoStopTask(task.id, reason)
      for (const name of result?.stopped ?? []) if (name && !names.includes(name)) names.push(name)
    }
    // Its own turn when no task held it, or one the tasks' stop left running.
    const own = busy(sessionId)
    if (own) {
      if (typeof rt.qiaoStopSession === 'function') await rt.qiaoStopSession(sessionId)
      else (await rt.resolveAgent(sessionId)).cancel({ kind: 'hook', reason: 'ds-bot/stopped' })
    }
    // A request's Bot hears it from the board; anything of its own is told here.
    if (own || tasks.some(task => task.kind !== 'request')) await tell(sessionId, '[Qiao] The user pressed Stop in this chat, and Qiao stopped what you were doing. Do not pick it up again unless the user asks.')
    await record(sessionId, NOTICE_RECORD, { reason: 'stopped', botId: bot.id, ...(names.length > 0 ? { name: names.join('、') } : {}) })
    return true
  }
}
