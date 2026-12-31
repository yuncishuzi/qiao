// What a running team gives its Bots, for light.test.mjs: the identity sections, the turn notes, and a
// member's turn in a group. Bots work with the base pack (qiao/base-pack.js) unless `prefs` says more.
import { roomTurns, start, team, waitFor } from './sheet-harness.js'

export const BOT = { name: 'Writer', role: '写作', instructions: 'Write short.' }

const said = text => ({ source: { kind: 'user' }, content: [{ type: 'text', text }] })

// The identity sections and turn notes a running team gives its Bots.
export async function running(prefs = {}) {
  const h = start()
  try {
    const { call, rt, ctx } = h
    const chief = (await call('state', {})).value.mainBotId
    const writer = (await call('create-bot', { name: 'Writer', role: '写作' })).value.id
    const room = (await call('create-room', { name: 'Ship', members: [chief, writer] })).value
    for (const [key, value] of Object.entries(prefs)) await call('set-prefs', { [key]: value })
    const section = ctx.sections.get('bot-identity')
    const seat = Object.values(rt.state.rooms[room.id].sessions ?? {})[0]
    const identity = {
      main: section.text({ agent: { id: rt.chatOf(chief) } }),
      writer: section.text({ agent: { id: rt.chatOf(writer) } }),
      seat: seat === undefined ? null : section.text({ agent: { id: seat } }),
    }
    const notes = {
      mainUser: rt.qiaoTurnNote(rt.chatOf(chief), [said('查一下竞品，Writer 写一份')], 1) ?? null,
      mainAgain: rt.qiaoTurnNote(rt.chatOf(chief), [said('再看看')], 2) ?? null,
      writerUser: rt.qiaoTurnNote(rt.chatOf(writer), [said('写一份周报')], 1) ?? null,
    }
    // The Main Bot's greeting, kept while it has no model (src/host/roster.js).
    const kickoff = rt.state.bots[chief].kickoff?.text ?? null
    return { identity, notes, kickoff }
  } finally {
    await h.stop()
  }
}

// A member's turn in a group the lead posted work to: the task's rows and the closing line of
// a group turn (src/host/groups.js roomPrompt), with the task sheet on.
export async function round(prefs = {}) {
  const h = start()
  try {
    await h.call('set-prefs', { taskSheet: true, ...prefs })
    const crew = await team(h)
    const { running: posted } = await crew.post({ message: '', parts: [{ to: 'Dev', what: '改两处', done_when: '两处都改了' }, { to: 'Review', what: '复核', done_when: '复核过' }] })
    // Dev and Review start together: take Dev's turn by its part, not whichever came first.
    const dev = await waitFor(() => roomTurns(h.sent).find(entry => String(entry.message?.content?.[0]?.text ?? '').includes('counts as done when: 两处都改了')))
    const text = dev?.message?.content?.[0]?.text ?? null
    void posted.catch(() => {})
    return { dev: text }
  } finally {
    await h.stop()
  }
}
