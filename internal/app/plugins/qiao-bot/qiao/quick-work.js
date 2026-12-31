// The quick box (dsh-qiao-desktop, knowledge-base spec 2026-12-23-qiao-quick-is-xiaoqiao-design.md) hands the Main
// Bot what the user said about something she made: 「昨天那个 PPT 标题太长了」 goes on in her own chat, as the
// user's own words, and the box shows how it goes.
//
// The box hands over one at a time (lib/work-desk.js): the next waits there until she is free.
// send(): the words as they are, queued behind what she does now (into: more words for that job).
// Which file is meant is a line of the host's after them (qiao/message-origin.js qiaoLineNote), not put into the words.
// status(): one job as the box shows it: queued, working (with who does what, from the task board), waiting for the
// user, done, failed, stopped. A request handed on to other Bots is over when the board's task is.
// Kept in memory; after a restart status() goes by the board task's id the box kept (`task`).
import { randomUUID } from 'node:crypto'
import { REPLY_KIND } from '../src/host/constants.js'
import { presentedFiles } from './attachments.js'

export const JOBS_KEPT = 40
// Looks in a row (the box looks once a second) before a card or a queued message is taken as gone.
export const GONE_LOOKS = 5
const LAND_EVERY_MS = 50
const LAND_CALM_MS = 1500
const LAND_MAX_MS = 60_000
const OPEN = new Set(['queued', 'working', 'waiting'])

const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text').map(block => block.text).join('\n').trim()

export function install(rt) {
  const { ctx } = rt
  const jobs = new Map()
  const turnNow = new Map()
  const notes = new Map()
  rt.qiaoLineNote = (requestId) => {
    const note = notes.get(requestId)
    notes.delete(requestId)
    return note
  }
  const soloOf = sessionId => rt.qiaoBoardSoloOf?.(sessionId)
  const inTurn = (job, sessionId) => job.sessionId === sessionId && job.turn !== undefined && job.turn === turnNow.get(sessionId)
  const main = () => {
    const botId = rt.state?.mainBotIds?.[0]
    return botId === undefined || rt.botOf?.(botId) === undefined ? undefined : { botId, sessionId: rt.chatOf(botId) }
  }

  // By the request id its words went with now (words put back into the queue get a new one); more words for it too.
  const jobOf = rpcId => (rpcId === undefined ? undefined : [...jobs.values()].find(job => job.rpc === rpcId || job.more.has(rpcId)))
  const take = (job, turn) => {
    // Stopped while its words were on their way (out of her queue, not in the turn yet).
    if (job.cancel) {
      if (job.landing) return
      job.landing = true
      queueMicrotask(async () => {
        try { await rt.qiaoStopSession?.(job.sessionId) } catch (error) { rt.warn?.('ds-bot: quick work not stopped: %s', error?.message ?? error) }
        job.cancel = job.moved = job.landing = false
      })
      return
    }
    job.moved = false
    job.state = 'working'
    job.turn = job.lastTurn = turn
    job.fresh = turn === undefined
    delete job.card
  }

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    if (event?.type === 'turn/start') turnNow.set(id, event.data?.turn)
    if (event?.type === 'deliverables/presented') {
      // Also the ones the host hands over itself a moment after the turn (qiao/turn-files.js).
      const turn = event.data?.turn ?? turnNow.get(id)
      const files = presentedFiles(event, id).map(file => ({ path: file.path, name: file.name }))
      for (const job of jobs.values()) if (job.sessionId === id && turn !== undefined && job.lastTurn === turn) job.files = [...job.files.filter(old => !files.some(file => file.path === old.path)), ...files]
      return
    }
    // Her chat went on in a fresh part (src/host/parts.js): its work goes on there, with the same request ids.
    if (event?.type === 'turn/start' || event?.type === 'user/message') for (const job of jobs.values()) if (job.sessionId !== id && (OPEN.has(job.state) || job.cancel) && follow(job) === id && event.type === 'turn/start' && job.moved) take(job, event.data?.turn)
    const coming = event?.type === 'user/message' && event.data?.source?.kind === 'user' ? jobOf(event.data.source.rpcId) : undefined
    if (coming?.cancel) return take(coming, turnNow.get(id))
    const mine = [...jobs.values()].filter(job => job.sessionId === id && OPEN.has(job.state))
    if (mine.length === 0) {
      if (event?.type === 'turn/end') turnNow.delete(id)
      return
    }
    if (event.type === 'user/message') {
      const source = event.data?.source
      if (source?.kind !== 'user' && source?.kind !== REPLY_KIND) return
      const job = source.kind === 'user' ? jobOf(source.rpcId) : undefined
      // What the user writes in her chat, or the answer to the card, goes on with the work that asked; other work
      // from the box does not: the card is gone with it, unanswered.
      for (const asked of mine) if (asked.state === 'waiting' && asked !== job) {
        if (job === undefined) take(asked, turnNow.get(id))
        else asked.state = 'unanswered'
      }
      // A turn the user opened in her chat for something else is not the one it was held up for.
      if (job === undefined && source.kind === 'user') for (const held of mine) if (held.held && inTurn(held, id)) {
        held.turn = undefined
        held.fresh = true
      }
      if (job === undefined || !OPEN.has(job.state)) return
      job.more.delete(source.rpcId)
      const first = job.state === 'queued'
      // Work handed on already goes on as it is; the turn the added words get is not its end.
      if (first || !job.handed || job.state === 'waiting') take(job, turnNow.get(id))
      if (first) try { job.began?.() } catch { /* the box's own */ }
    } else if (event.type === 'turn/start') {
      for (const job of mine) if (job.fresh || job.moved) take(job, event.data?.turn)
    } else if (event.type === 'assistant/message') {
      const said = textOf(event.data?.message?.content)
      if (said !== '') for (const job of mine) if (inTurn(job, id)) job.said = said.slice(0, 4000)
    } else if (event.type === 'turn/end') {
      // The board lets go of the chat's task just after this.
      const solo = soloOf(id)
      for (const job of mine) {
        if (!inTurn(job, id)) continue
        job.turn = undefined
        job.held = false
        // Her chat moves on to a fresh part in the middle of it: the turn goes on there.
        if (rt.qiaoSwitching?.(id) === true) {
          job.moved = true
          continue
        }
        // Handed on once, it is the board's from then on, whatever turns come after (an answer, more words).
        if (solo !== undefined && !job.handed) job.task = solo.root ?? solo.id
        job.handed = job.handed === true || solo?.root !== undefined
        const reason = event.data?.reason
        const card = rt.state.questions?.[id]
        if (card !== undefined) {
          job.state = 'waiting'
          job.card = card.id
        } else if (reason?.kind === 'aborted' && reason.reason?.kind !== 'disposed') job.state = 'stopped'
        else if (reason?.kind === 'error' || reason?.kind === 'max-tokens') job.state = job.handed ? 'working' : 'failed'
        // Words added to it that she has not read yet: their turn comes next.
        else if (reason?.kind === 'completed' && !job.handed && job.more.size === 0) job.state = 'done'
        // Held up (waiting on a background job) or broken off by a restart: her next turn goes on with it.
        else if (reason?.kind !== 'completed') job.fresh = job.held = true
      }
      turnNow.delete(id)
    }
  })

  // The part of her chat it is in now. The fresh part starts its turn while the old one is still being put away.
  function follow(job) {
    const now = rt.chatOf(job.botId)
    if (now !== undefined && now !== job.sessionId && job.turn === undefined) {
      job.from = job.sessionId
      job.sessionId = now
    }
    return job.sessionId
  }

  // Nothing runs in her chat and it is not moving on to another part.
  const atRest = job => !turnNow.has(job.sessionId) && rt.live?.get(job.sessionId)?.turn === undefined && ![job.sessionId, job.from].some(id => id !== undefined && rt.qiaoSwitching?.(id) === true)
  // A stop still on its way empties her queue when it gets there: new work waits for it.
  let landing
  const stopsLanded = () => (landing ??= land().finally(() => { landing = undefined }))
  async function land() {
    for (let i = 0, calm = 0; ; i++) {
      const left = [...jobs.values()].filter(job => job.cancel)
      if (left.length === 0) return
      calm = left.every(job => !job.landing && atRest(job)) ? calm + 1 : 0
      // Its words never came to a turn.
      if (calm * LAND_EVERY_MS >= LAND_CALM_MS || i * LAND_EVERY_MS >= LAND_MAX_MS) for (const job of left) job.cancel = job.moved = false
      await new Promise(resolve => setTimeout(resolve, LAND_EVERY_MS))
    }
  }

  const boardTask = task => (task === undefined ? undefined : [...rt.qiaoBoardView?.() ?? [], ...rt.qiaoBoardDoneView?.() ?? []].find(entry => entry.id === task))

  function view(job) {
    if (OPEN.has(job.state)) {
      const solo = job.state === 'working' && job.turn !== undefined ? soloOf(job.sessionId) : undefined
      if (solo !== undefined && !job.handed) job.task = solo.root ?? solo.id
    }
    const task = boardTask(job.task)
    let gone = false
    if (job.handed && OPEN.has(job.state) && job.state !== 'waiting') {
      if (task === undefined) gone = true
      else if (task.stopped) job.state = 'stopped'
      else if (task.done) job.state = 'done'
    }
    const open = rt.state.questions?.[job.sessionId]
    const card = open !== undefined && open.id === job.card ? open : undefined
    // Dismissed in Qiao, no turn after it (an answer opens one at once).
    if (job.state === 'waiting' && card === undefined) {
      job.noCard = (job.noCard ?? 0) + 1
      if (job.noCard >= GONE_LOOKS) job.state = 'unanswered'
    } else job.noCard = 0
    const files = [...job.files, ...(task?.done && !task.stopped ? task.files ?? [] : [])]
    return {
      id: job.id, state: gone ? 'lost' : job.state, handed: job.handed === true, sessionId: job.sessionId, ...(job.task ? { task: job.task } : {}), ...(task?.title ? { title: task.title } : {}),
      files: files.filter((file, at) => files.findIndex(other => other.path === file.path) === at).map(file => ({ path: file.path, name: file.name ?? file.path.split(/[\\/]/).at(-1) })),
      ...(['done', 'failed'].includes(job.state) ? { said: job.handed ? task?.result ?? '' : job.said } : {}),
      ...(job.state === 'waiting' && card !== undefined ? { question: { id: card.id, question: card.question, ...(card.detail ? { detail: card.detail } : {}), options: card.options ?? [], multiSelect: card.multiSelect === true } } : {}),
      members: (task?.members ?? []).filter(member => member.botId !== undefined).map(member => ({
        botId: member.botId, name: member.name ?? '', state: member.state, since: member.since, lead: member.lead === true,
        ...(member.part ? { part: member.part } : {}), ...(member.roomId ? { sessionId: member.roomId } : {}),
      })),
    }
  }

  const queuedIn = async (sessionId) => {
    const agent = await rt.resolveAgent(sessionId).catch(() => undefined)
    return { agent, waiting: [...(agent?.inbox?.nextStep ?? []), ...(agent?.inbox?.nextTurn ?? [])] }
  }
  const say = async (job, text, mode, note) => {
    const rpcId = rt.clientRequestId(randomUUID())
    if (note) notes.set(rpcId, note)
    return { rpcId, go: () => ctx.sessionController.prompt({ requestId: rpcId, sessionId: job.sessionId, mode, content: [{ type: 'text', text }] }, AbortSignal.timeout(30_000)).catch((error) => { notes.delete(rpcId); throw error }) }
  }

  // Takes a message out of her queue: true when it was there and is gone.
  const pull = async (job, rpcId) => {
    const { agent, waiting } = await queuedIn(job.sessionId)
    const message = waiting.find(entry => entry?.source?.rpcId === rpcId)
    return message !== undefined && agent.inbox.remove(message.id) === true
  }
  // Its words again, changed, while they still wait.
  const again = async (job, text) => {
    const { rpcId, go } = await say(job, text, 'queue', job.note)
    job.rpc = rpcId
    job.text = text
    job.sentAt = undefined
    try { await go() } catch (error) { job.state = 'failed'; throw error }
    job.sentAt = Date.now()
  }

  rt.qiaoQuickWork = {
    // A stop is still on its way: the box keeps new work until it is there.
    landing: () => [...jobs.values()].some(job => job.cancel),
    // into: more words for that job; read at her next step, or put to its own while those wait. The job stays the
    // one it was; undefined back when it is over. add: what unsay() takes back.
    // began: called as she starts on it (the box keeps the file as it is then).
    async send({ text, note, into, task, began }) {
      await rt.load()
      if (rt.readOnly?.() !== undefined) throw Object.assign(new Error('read only'), { code: 'bot/read-only' })
      // Waited for first: her chat may be another part after it.
      if (into === undefined) await stopsLanded()
      const chat = main()
      if (chat === undefined) throw Object.assign(new Error('no team'), { code: 'bot/not-found' })
      await rt.ensureCapabilities?.(chat.sessionId)
      if (into !== undefined) {
        // From before a restart: the board has it.
        if (!jobs.has(into) && boardTask(task) !== undefined) jobs.set(into, { id: into, ...chat, task, handed: true, state: 'working', files: [], said: '', more: new Set(), adds: new Map() })
        const job = jobs.get(into)
        if (job === undefined || !OPEN.has(job.state)) return undefined
        follow(job)
        if (job.state === 'queued' && await pull(job, job.rpc)) {
          const add = randomUUID()
          job.adds.set(add, text)
          await again(job, `${job.text}\n${text}`)
          return { id: job.id, sessionId: job.sessionId, add }
        }
        const { rpcId, go } = await say(job, text, 'steer', note)
        job.more.add(rpcId)
        try { await go() } catch (error) { job.more.delete(rpcId); throw error }
        return { id: job.id, sessionId: job.sessionId, add: rpcId }
      }
      const id = randomUUID()
      const job = { id, ...chat, state: 'queued', files: [], said: '', more: new Set(), adds: new Map(), text, note, began }
      const { rpcId, go } = await say(job, text, 'queue', note)
      job.rpc = rpcId
      jobs.set(id, job)
      for (const old of jobs.keys()) {
        if (jobs.size <= JOBS_KEPT) break
        if (!OPEN.has(jobs.get(old).state)) jobs.delete(old)
      }
      try { await go() } catch (error) { jobs.delete(id); throw error }
      job.sentAt = Date.now()
      return { id, sessionId: chat.sessionId }
    },
    // More words taken back: true when she has not read them.
    async unsay(id, add) {
      const job = jobs.get(id)
      if (job === undefined) return false
      follow(job)
      const words = job.adds.get(add)
      if (words !== undefined) {
        if (job.state !== 'queued' || !await pull(job, job.rpc)) return false
        job.adds.delete(add)
        await again(job, job.text.replace(`\n${words}`, ''))
        return true
      }
      if (!job.more.has(add) || !await pull(job, add)) return false
      job.more.delete(add)
      return true
    },
    async status(id, { task, sessionId } = {}) {
      await rt.load()
      const job = jobs.get(id)
      if (job !== undefined) {
        follow(job)
        // Emptied out of her queue by a stop in Qiao. Not while a turn runs or her chat moves on: words leave the
        // queue a while before they are written into the turn.
        const wanted = job.state === 'queued' ? (job.sentAt === undefined ? [] : [job.rpc]) : job.state === 'working' && job.turn === undefined && !job.handed ? [...job.more] : []
        const paused = job.state === 'working' && job.turn === undefined && job.fresh === true && !job.handed && rt.qiaoHasJobs?.(job.sessionId) !== true
        if (atRest(job) && (wanted.length > 0 || job.moved || paused)) {
          const { agent, waiting } = await queuedIn(job.sessionId)
          job.noQueue = agent === undefined || waiting.some(message => wanted.includes(message?.source?.rpcId)) ? 0 : (job.noQueue ?? 0) + 1
          if (job.noQueue >= GONE_LOOKS && OPEN.has(job.state)) job.state = job.state === 'queued' || job.moved ? 'stopped' : 'done'
        } else job.noQueue = 0
        return view(job)
      }
      // From before a restart: only the board knows.
      const found = boardTask(task)
      if (found === undefined) return { id, state: 'lost', files: [], members: [] }
      return view({ id, task, sessionId, files: [], said: '', handed: true, state: 'working', more: new Set(), adds: new Map() })
    },
    async answer(id, answer) {
      const job = jobs.get(id)
      const card = rt.state.questions?.[job?.sessionId]
      if (card === undefined || card.id !== job.card) return false
      const result = await globalThis[Symbol.for('qiao.bot.remote')]?.api?.('answer-question', { sessionId: job.sessionId, questionId: card.id, answer })
      return result?.ok === true
    },
    async stop(id, { task } = {}) {
      const job = jobs.get(id)
      if (job !== undefined && !OPEN.has(job.state)) return job.state === 'stopped'
      const reason = '用户在快捷输入里停下了'
      if (job === undefined) {
        if (task === undefined) return false
        await rt.qiaoStopTask(task, reason)
        return true
      }
      follow(job)
      if (job.state === 'queued') {
        // Still waiting: out of the queue. Out of it already but not in the turn yet: stopped as it gets there (take).
        const out = await pull(job, job.rpc)
        if (job.state === 'queued') {
          job.state = 'stopped'
          job.cancel = !out
          void stopsLanded()
          return true
        }
      }
      view(job)
      if (job.state === 'waiting' && !job.handed) {
        await globalThis[Symbol.for('qiao.bot.remote')]?.api?.('dismiss-question', { sessionId: job.sessionId })
        job.state = 'stopped'
        return true
      }
      const own = inTurn(job, job.sessionId)
      try {
        if (job.task === undefined) throw Object.assign(new Error('not on the board'), { code: 'bot/stale' })
        await rt.qiaoStopTask(job.task, reason, { keepChat: job.handed === true && !own })
      } catch (error) {
        if (error?.code !== 'bot/stale' || (!own && !job.moved)) throw error
      }
      // Still in its own turn (the board did not have it): that turn is stopped; moving to a fresh part: as it goes on.
      if (own && inTurn(job, job.sessionId) && rt.live?.get(job.sessionId)?.turn !== undefined) await rt.qiaoStopSession?.(job.sessionId)
      job.cancel = job.moved === true
      void stopsLanded()
      job.state = 'stopped'
      return true
    },
  }
}
