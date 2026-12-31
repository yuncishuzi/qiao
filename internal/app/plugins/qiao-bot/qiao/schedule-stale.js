// A scheduled task whose instructions are older than the skills it is run with (kb rule packs
// design §19.5 item 2, 远山 12-11).
//
// 远山's 8:30 task copies the day's tracking sheet. Its prompt still says "排除带 AI改 的", which
// the skills changed later (project-tracker-workbooks and others) contradict; on 11-22 it copied
// the wrong source sheet and a day's progress was lost, and every day since the model has had to
// work around it on the spot. The host cannot tell whether a skill speaks of the same thing (and
// asks no model); it can say, as a fact, what changed after the task's instructions did:
//
// - When a task's reminder opens a turn in a Bot's own chat, the turn note gets one line: when the
//   task's instructions were last changed; the skills the Bot uses (attached to it, packs opened)
//   changed after that, with when (newest first, at most SKILLS_MAX); what the user taught this
//   Bot since then (qiao/corrections.js, its own active lessons, at most CORRECTIONS_MAX); and
//   that where they disagree, the skills and the user's latest words win and the instructions are
//   to be rewritten with schedule_edit. Only when some such skill changed later.
// - When the instructions were last changed: the host notes it when a Bot sets a prompt
//   (schedule_create, schedule_edit). A task it never saw so is taken from dsh's record: when it
//   was created, or, once its prompt is seen to differ from what was noted, its last change.
// - The same line for the same changes is given at most TOLD_MAX times: a Bot that found nothing
//   to rewrite is not told every day.
// Only with the light framework on (qiao/rules.js lightOn).
import { createHash } from 'node:crypto'
import { REPLY_KIND } from '../src/host/constants.js'
import { expandCapabilityNames } from '../src/host/capabilities.js'
import { scheduleNotice } from '../src/host/schedules.js'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { scheduleIdsOf } from './remind-until-done.js'
import { lightOn } from './rules.js'
import { GUIDE_KIND } from './turn-guide.js'

export const SKILLS_MAX = 5
export const CORRECTIONS_MAX = 3
export const TOLD_MAX = 3
// Tasks of one reminder batch looked at, at most.
const TASKS_MAX = 3
const KEPT_MAX = 500
const PROMPT_TOOLS = new Set(['schedule_create', 'schedule_edit', 'schedule_update'])

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)
const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
const hashOf = text => createHash('sha256').update(String(text ?? '')).digest('hex').slice(0, 16)
const timeOf = value => { const ms = typeof value === 'number' ? value : Date.parse(String(value ?? '')); return Number.isFinite(ms) ? ms : undefined }
const pad = n => String(n).padStart(2, '0')
/** "11-26 08:26", the computer's clock. Pure. */
export const stamp = (ms) => { const at = new Date(ms); return `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}` }

/** When a skill was last changed: where it was edited (a synced copy keeps that), else when it was saved here. Pure. */
export const editedAt = item => (Number.isFinite(item?.qiaoEditedAt) && item.qiaoEditedAt > 0 ? item.qiaoEditedAt : timeOf(item?.updatedAt))

/** The Bot's skills changed after `since`, newest first, at most SKILLS_MAX. Pure. */
export function skillsAfter(capabilities, library, since) {
  const names = expandCapabilityNames(capabilities ?? [], library ?? {}, { missing: [] })
  return [...names]
    .map(name => ({ name, item: Object.hasOwn(library ?? {}, name) ? library[name] : undefined }))
    .filter(({ item }) => item?.kind === 'skill')
    .map(({ name, item }) => ({ name, at: editedAt(item) }))
    .filter(skill => skill.at !== undefined && skill.at > since)
    .sort((a, b) => b.at - a.at)
    .slice(0, SKILLS_MAX)
}

/**
 * When a task's instructions were last changed, and what to keep: the noted time while its prompt
 * is the one noted; dsh's last change once it differs; when it was created for a task never noted. Pure.
 */
export function promptTimeOf(noted, task) {
  const hash = hashOf(task?.prompt)
  if (noted?.hash === hash && Number.isFinite(noted.at)) return { at: noted.at, noted }
  const at = noted === undefined ? timeOf(task?.createdAt) ?? timeOf(task?.updatedAt) : timeOf(task?.updatedAt) ?? timeOf(task?.createdAt)
  return at === undefined ? { at: undefined, noted: undefined } : { at, noted: { at, hash } }
}

/** The turn note's line. Pure. */
export function staleLine({ id, title, promptAt, skills, corrections = [] }) {
  const name = flat(title) === '' ? '' : ` "${clip(flat(title), 60)}"`
  const taught = corrections.length === 0 ? '' : ` What the user taught you since then: ${corrections.map(item => `"${clip(flat(item.text), 100)}" (${stamp(item.at)})`).join('; ')}.`
  return `[Qiao] The instructions of this scheduled task${name} (id ${id}) were last changed ${stamp(promptAt)}. Skills you use changed since then: ${skills.map(skill => `${skill.name} (${stamp(skill.at)})`).join(', ')}.${taught} Where they and the task's instructions disagree, do as the skills and the user's latest words say, and rewrite the task's instructions to match with schedule_edit (id ${id}, action "update", prompt).`
}

export function install(rt) {
  const { ctx, state } = rt
  const noted = () => (state.qiaoSchedulePrompts ??= {})
  const told = () => (state.qiaoScheduleStaleTold ??= {})
  const now = () => (rt.config?.now ?? Date.now)()
  const on = () => { try { return lightOn(state) } catch { return false } }
  const save = () => void Promise.resolve(rt.save?.()).catch(() => {})
  const warn = (...args) => { try { rt.warn?.(...args) } catch { /* a warning never decides */ } }
  const trim = (table) => {
    const ids = Object.keys(table)
    for (const id of ids.slice(0, Math.max(0, ids.length - KEPT_MAX))) delete table[id]
  }

  // A Bot set a task's prompt: its instructions changed now.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      if (!PROMPT_TOOLS.has(exec?.name) || result?.isError === true || !on()) return decision
      const args = exec.arguments ?? {}
      const value = result?.value
      if (typeof args.prompt !== 'string' || value === null || typeof value !== 'object' || value.code !== undefined || value.deleted === true) return decision
      const id = exec.name === 'schedule_create' ? value.id : args.id
      if (typeof id !== 'string' || id === '') return decision
      noted()[id] = { at: now(), hash: hashOf(typeof value.prompt === 'string' ? value.prompt : args.prompt) }
      delete told()[id]
      trim(noted())
      save()
    } catch (error) {
      warn('ds-bot: a task\'s prompt change not noted: %s', error?.message ?? error)
    }
    return decision
  })

  const noticed = message => message?.source?.kind === 'schedule' && scheduleNotice(textOf(message.content))
  async function lineFor(botId, id) {
    const task = await rt.qiaoScheduleView?.(id)
    if (task === undefined || typeof task.prompt !== 'string') return undefined
    const { at: promptAt, noted: keep } = promptTimeOf(noted()[id], task)
    if (promptAt === undefined) return undefined
    if (keep !== noted()[id]) {
      noted()[id] = keep
      trim(noted())
      save()
    }
    const bot = rt.botOf?.(botId)
    const skills = skillsAfter(bot?.capabilities, state.capabilities?.items, promptAt)
    if (skills.length === 0) return undefined
    const key = `${keep.hash}:${skills.map(skill => `${skill.name}@${skill.at}`).join(',')}`
    const given = told()[id]
    if (given?.key === key && given.count >= (rt.config?.scheduleStaleTold ?? TOLD_MAX)) return undefined
    told()[id] = { key, count: given?.key === key ? given.count + 1 : 1 }
    trim(told())
    save()
    let corrections = []
    try {
      corrections = (rt.qiaoLearnedSince?.(botId, promptAt) ?? []).slice(-CORRECTIONS_MAX)
    } catch {
      corrections = []
    }
    return staleLine({ id, title: task.title, promptAt, skills, corrections })
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      if (decision?.kind === 'reject' || payload?.signal?.aborted || payload?.step !== 1 || !on()) return decision
      const sessionId = payload.agent?.id
      const botId = rt.chatOwners?.get(sessionId)
      if (botId === undefined || rt.groupOwners?.has(sessionId) || rt.live?.get(sessionId)?.info !== undefined) return decision
      const messages = [...(payload.messages ?? []), ...(decision?.messages ?? [])]
      const trigger = messages.find(message => ['user', 'schedule', REPLY_KIND].includes(message?.source?.kind) && !noticed(message))
      if (trigger?.source?.kind !== 'schedule') return decision
      const lines = []
      for (const id of scheduleIdsOf(textOf(trigger.content)).slice(0, TASKS_MAX)) {
        const line = await lineFor(botId, id)
        if (line !== undefined) lines.push(line)
      }
      if (lines.length === 0) return decision
      const text = lines.join('\n')
      return {
        ...decision,
        messages: [...(decision.messages ?? []), createUserMessage({ content: [{ type: 'text', text }], source: { kind: GUIDE_KIND, form: 'snapshot', sections: [{ name: GUIDE_KIND, text }] } })],
      }
    } catch (error) {
      warn('ds-bot: scheduled task\'s skills not compared: %s', error?.message ?? error)
      return decision
    }
  })
}
