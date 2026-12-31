// A Bot's profile changed (src/host/roster.js keeps it as `qiaoProfileNote`): said once at the first
// step of each of its Sessions' next turn, instead of a message that would start a turn of its own
// (and a reply to the settings in the user's chat).
import { createUserMessage } from '../src/dsh/dsh-llm.js'

const PROFILE_NOTE_MS = 12 * 60 * 60 * 1000

export function install(rt) {
  const { ctx } = rt
  const told = new Map()
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || payload.signal?.aborted || payload.step !== 1) return decision
    const sessionId = payload.agent?.id
    const botId = rt.chatOwners?.get(sessionId) ?? rt.groupOwners?.get(sessionId)?.botId
    const note = botId === undefined ? undefined : rt.botOf(botId)?.qiaoProfileNote
    // Kept a while only: a Session opened days later or after a restart already has the latest profile.
    if (note === undefined || told.get(sessionId) === note.at || !(Date.now() - note.at < PROFILE_NOTE_MS)) return decision
    told.set(sessionId, note.at)
    const by = note.by === 'self' ? ' by you' : note.by === 'bot' ? ' by a Bot of the team' : ' by the user'
    const text = `[Your profile was updated${by} — follow the latest version; no reply about it is needed]\n${note.text}`
    return { ...decision, messages: [...decision.messages, createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'qiao-profile-note', form: 'snapshot', sections: [{ name: 'qiao-profile-note', text }] } })] }
  })
}
