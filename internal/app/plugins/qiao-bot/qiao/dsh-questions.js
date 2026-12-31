// dsh's own permission questions in a Bot Session (user 12-15: a Bot's computer use waited for ever on
// 「允许控制 Calculator 吗」). dsh-cua asks for an app's access and for the system mouse / keyboard through dsh's
// userQuestions (`user-questions/request`), which dsh's own conversation page answers; a Bot's chat and its group seats
// are Qiao's page, which never showed them, so the turn hung with nothing to click.
//
// An approval question there (intent.kind 'approval': fixed allow / deny labels; the one shape dsh asks of a Bot, which
// has no ask_user_question or plan mode) goes to the host's approval card instead (src/host/approvals.js through
// rt.askUserApproval: one sentence, 允许 / 不允许 — outward kind 'permission', user 12-15), in the Bot's chat or the
// seat's group. The pick goes back to dsh as the option it named: 允许 → intent.approve (for this Session only: dsh's
// 「Always allow」 is not offered here), 不允许 → intent.reject. Stopped work cancels the card and the question with it. Everything else
// (Agent Sessions, other kinds of question) goes on to dsh as before.

const locale = (map, zh) => (map && typeof map === 'object' ? (zh ? map.zh ?? map.en : map.en ?? map.zh) : undefined)

/** The card's sentence for one approval question, in Chinese and English. Pure. */
export function cardText(question) {
  const intent = question?.intent ?? {}
  const display = intent.display ?? {}
  const name = typeof intent.subject?.name === 'string' && intent.subject.name.trim() !== '' ? intent.subject.name.trim() : ''
  const line = (zh) => {
    const ask = String(locale(display.question, zh) ?? question?.question ?? '').trim()
    const detail = String(locale(display.detail, zh) ?? question?.detail ?? '').trim()
    // The localized question names no app (dsh puts it in subject); the English one from `question` already does.
    const named = name !== '' && !ask.includes(name) ? (zh ? `${ask}（${name}）` : `${ask} (${name})`) : ask
    return [named, detail].filter(Boolean).join(zh ? '' : ' ').slice(0, 900)
  }
  return { zh: line(true), en: line(false) }
}

/** Whether dsh's request is one approval question this card can answer. Pure. */
export function cardable(request) {
  const questions = request?.questions
  if (!Array.isArray(questions) || questions.length !== 1) return false
  const intent = questions[0]?.intent
  return intent?.kind === 'approval' && typeof intent.approve === 'string' && typeof intent.reject === 'string'
}

/** The card's outcome as dsh's answer batch; undefined when the question ends unanswered (stopped). Pure. */
export function answerOf(question, outcome) {
  const intent = question.intent
  if (outcome === 'allowed-once' || outcome === 'allowed-request') return { answers: [{ id: question.id, selected: [intent.approve] }] }
  if (outcome === 'rejected') return { answers: [{ id: question.id, selected: [intent.reject] }] }
  return undefined
}

export function install(rt) {
  const { ctx } = rt
  ctx.on('user-questions/request', async (request, next) => {
    const sid = request?.agent?.session?.id ?? request?.agent?.id
    let bot = false
    try { bot = typeof sid === 'string' && sid !== '' && rt.botIdOf?.(sid) != null } catch { bot = false }
    if (!bot || !cardable(request) || typeof rt.askUserApproval !== 'function') return next()
    const question = request.questions[0]
    const text = cardText(question)
    const outcome = await rt.askUserApproval({
      agent: request.agent,
      toolName: 'computer_use',
      // The one-sentence host card, with 允许 / 不允许 (dsh-qiao-bot OutwardCard, kind 'permission').
      qiaoOutward: { kind: 'permission' },
      reason: text.en,
      displayReason: text,
      signal: request.signal,
    })
    // No card here after all (not a Bot's chat or seat): dsh's own answerer, as before.
    if (outcome === 'unavailable') return next()
    const answer = answerOf(question, outcome)
    // Not answered (stopped work, the seat left its group): dsh reads a thrown ask with an aborted signal as cancelled.
    if (answer === undefined) throw new Error(`the question was not answered (${outcome})`)
    return answer
  }, { prepend: true })
}
