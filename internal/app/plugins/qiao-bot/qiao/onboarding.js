// First-run onboarding (Qiao): on its first launch the page asks which industry the user
// works in (until 2026-11-11: what they mainly want Qiao for, six uses) and whether they use it alone or
// with a team, and keeps the answer in qiao-ui.json under `onboarding`
// (qiao/ui-prefs.js). Here:
//  - `cleanOnboarding` checks that value before it is saved;
//  - `rt.qiaoMainKickoff()` writes the Main Bot's first greeting from it. The
//    page shows starter cards under that greeting (one per thing a Bot can do
//    that a chat cannot: remember, run on a schedule, bring in helpers), so the
//    greeting points at them instead of asking an open "what should we do?"
//    that new users could not answer;
//  - the answer follows the workspace, not the computer: it is also kept in the
//    knowledge base per account and workspace (GET / PUT /v1/client/onboarding),
//    so signing in to the same workspace on another computer does not ask again.
//    A computer with no answer of its own reads it from there (only while it would
//    otherwise ask), and every answer saved here is sent there too;
//  - `rt.qiaoCanChat()`: whether the workspace can use AI right now, asked of the
//    knowledge base (GET /v1/client/can-chat, the same check a model call meets:
//    paid plans may run on their balance, a trial opens a share each day). A
//    kickoff (a Bot's first greeting) is not sent when it cannot: in a team made
//    from the client the personal trial does not carry over, and a greeting that
//    can only fail would greet the user with an error. The page asks too
//    (read `can-chat`) to say why the Main Bot is quiet;
//  - what the user said Qiao is for goes into the user memory in the knowledge
//    base (one entry, replaced when the answer changes), so the Bots and Agent
//    mode keep it after the first greeting.

export const USES = ['doc', 'sheet', 'code', 'content', 'learn', 'team']
// Since 2026-11-11 the sheet asks for the industry instead of the uses (one of these; for
// `other` the user writes it, `industryText`). Answers saved before keep their uses. For
// every industry but `code` the Main Bot sets up a team after its greeting (qiao/team-setup.js).
// mfg since 2026-12-10 (in place of edu on the sheet; an old answer edu still counts).
export const INDUSTRIES = ['ecom', 'media', 'mfg', 'edu', 'sales', 'code', 'other']
export const INDUSTRY_TEXT_MAX = 40
const INDUSTRY_LABEL = {
  zh: { ecom: '电商', media: '自媒体/内容', mfg: '制造与工程', edu: '教育培训', sales: '销售/外贸', code: '软件开发' },
  en: { ecom: 'e-commerce', media: 'social media and content', mfg: 'manufacturing and engineering', edu: 'education and training', sales: 'sales and foreign trade', code: 'software development' },
}
const WHO = ['solo', 'team']
const STARTERS = ['memory', 'schedule', 'team']
// Under the Main Bot's last message once the team for an industry stands, two examples
// of what to say next (the page's SETUP_EXAMPLES): set up a Bot, set up a team.
const EXAMPLES = ['bot', 'team']

// How each use reads in the user memory entry.
const USE_LABEL = {
  zh: { doc: '写文档/汇报', sheet: '表格和数据', code: '写代码', content: '做内容/自媒体', learn: '查资料/学习', team: '管团队的活' },
  en: { doc: 'documents and reports', sheet: 'spreadsheets and data', code: 'writing code', content: 'content and social media', learn: 'research and learning', team: 'running a team' },
}

// How each use reads in the greeting prompt.
const USE_TEXT = {
  doc: 'writing documents and reports',
  sheet: 'spreadsheets and data',
  code: 'writing code',
  content: 'making content for social media',
  learn: 'research and learning',
  team: 'running a team\'s work',
}

export function cleanOnboarding(value, invalid = message => new Error(message)) {
  const uses = value.uses ?? []
  if (!Array.isArray(uses) || uses.some(use => !USES.includes(use))) throw invalid(`onboarding.uses is a list of ${USES.join(', ')}`)
  const who = value.who ?? null
  if (who !== null && !WHO.includes(who)) throw invalid('onboarding.who is solo, team or null')
  const out = { uses: [...new Set(uses)], who }
  if (value.industry !== undefined && value.industry !== null) {
    if (!INDUSTRIES.includes(value.industry)) throw invalid(`onboarding.industry is one of ${INDUSTRIES.join(', ')}`)
    out.industry = value.industry
    const text = typeof value.industryText === 'string' ? value.industryText.trim().slice(0, INDUSTRY_TEXT_MAX) : ''
    if (value.industry === 'other' && text !== '') out.industryText = text
  }
  if (value.skipped === true) out.skipped = true
  if (Number.isFinite(value.at)) out.at = value.at
  // The page's own flags (the Bot-mode intro was closed), kept as given.
  if (value.introSeen === true) out.introSeen = true
  // For the ops page: the starter cards tapped, and when the user first wrote after answering.
  if (value.starters !== undefined) {
    if (!Array.isArray(value.starters) || value.starters.some(card => !STARTERS.includes(card))) throw invalid(`onboarding.starters is a list of ${STARTERS.join(', ')}`)
    out.starters = [...new Set(value.starters)]
  }
  // The same for the examples under the team setup's end, which users with an industry
  // see instead of the starter cards.
  if (value.examples !== undefined) {
    if (!Array.isArray(value.examples) || value.examples.some(example => !EXAMPLES.includes(example))) throw invalid(`onboarding.examples is a list of ${EXAMPLES.join(', ')}`)
    out.examples = [...new Set(value.examples)]
  }
  if (Number.isFinite(value.firstAt) && value.firstAt >= 0) out.firstAt = Math.floor(value.firstAt)
  // When the Main Bot's first-run team stood (its group was made, qiao/team-setup.js).
  if (Number.isFinite(value.teamAt) && value.teamAt >= 0) out.teamAt = Math.floor(value.teamAt)
  // The user memory entry written from this answer (host only).
  const memory = value.memory
  if (memory && typeof memory.id === 'string' && memory.id !== '' && memory.id.length <= 64 && typeof memory.key === 'string') out.memory = { id: memory.id, key: memory.key.slice(0, 200) }
  return out
}

// The Main Bot's kickoff, from the saved answer (none: written for any user).
export function mainKickoff(onboarding, language) {
  if (onboarding?.industry !== undefined && onboarding.industry !== 'code' && INDUSTRIES.includes(onboarding.industry)) return setupKickoff(onboarding, language)
  const uses = Array.isArray(onboarding?.uses) ? onboarding.uses.filter(use => USE_TEXT[use]) : []
  const about = [
    uses.length > 0 ? `When Qiao first started, the user said they mainly want it for ${uses.map(use => USE_TEXT[use]).join(', ')}.` : '',
    onboarding?.who === 'team' ? 'They use it with a team.' : onboarding?.who === 'solo' ? 'They use it on their own.' : '',
  ].filter(Boolean).join(' ')
  return [
    'You were just set up as the user\'s Main Bot: their long-term assistant in Qiao, who also runs their Bot team.',
    about,
    'Greet the user in one short message of two or three sentences. Say what makes you different from a one-off chat: you remember what they tell you, you can do things on a schedule by yourself, and you can bring in other Bots to help.' +
      (uses.length > 0 ? ' Tie one example to what they use Qiao for.' : ''),
    'Do not ask an open question such as what they want to do: new users do not know yet. The page shows a few starter cards right under your message; end by saying they can tap one, or just tell you what they need.',
    'Do not call any tool in this turn.',
    `Write in ${language ?? 'the user\'s language if known; otherwise Chinese'}.`,
    'Where your instructions say otherwise, follow them.',
  ].filter(Boolean).join('\n')
}

// The kickoff when the Main Bot goes on to set up a team (qiao/team-setup.js adds the steps).
export function setupKickoff(onboarding, language) {
  const industry = onboarding.industry === 'other'
    ? (onboarding.industryText ? `"${onboarding.industryText}"` : 'an industry they did not name')
    : INDUSTRY_LABEL.en[onboarding.industry]
  return [
    'You were just set up as the user\'s Main Bot: their long-term assistant in Qiao, who also runs their Bot team.',
    `When Qiao first started, the user said they work in ${industry}.`,
    'Greet the user in one or two short sentences: you are their assistant, and the everyday jobs of their line of work can go to a small team you lead. Then start getting to know their business, as the note below says.',
    `Write in ${language ?? 'the user\'s language if known; otherwise Chinese'}.`,
    'Where your instructions say otherwise, follow them.',
  ].join('\n')
}

const TIMEOUT_MS = 4_000
// For testing the first run (2026-11-11): QIAO_ONBOARDING_ALWAYS=1 shows the sheet on every
// launch (this computer's answer is not read, nor the knowledge base's) and, once it is
// answered, the Main Bot greets again and the team setup starts over (qiao/team-setup.js).
// The answers stay on this computer: none goes to the knowledge base, nor into the user
// memory. Run it with its own DSH_HOME so the test team is not the real one.
export const ALWAYS_ENV = 'QIAO_ONBOARDING_ALWAYS'
export const alwaysAsk = (env = process.env) => /^(1|true|yes)$/i.test(String(env[ALWAYS_ENV] ?? ''))

/** Whether this computer would ask: no answer here and no Bot chat opened yet (the page's onboardingAsk). */
export function wouldAsk(prefs) {
  if (prefs?.onboarding !== undefined && prefs?.onboarding !== null) return false
  const seen = prefs?.seen
  return !(seen && typeof seen === 'object' && Object.keys(seen).length > 0)
}

/** What the memory entry says, and the key that tells whether the answer changed since. */
export function memoryOf(onboarding, language) {
  const uses = (onboarding?.uses ?? []).filter(use => USES.includes(use))
  const zh = language === undefined || /chinese|中文/i.test(language)
  const industry = onboarding?.industry === 'other' ? onboarding.industryText ?? '' : INDUSTRY_LABEL[zh ? 'zh' : 'en'][onboarding?.industry] ?? ''
  if (industry !== '' && uses.length === 0) {
    const who = onboarding.who === 'team' ? (zh ? '，带团队用' : ', with a team') : onboarding.who === 'solo' ? (zh ? '，自己用' : ', on their own') : ''
    return {
      text: zh ? `用户在这个工作区的行业：${industry}${who}。` : `In this workspace the user works in ${industry}${who}.`,
      key: `industry:${onboarding.industry}:${onboarding.industryText ?? ''}|${onboarding.who ?? ''}`,
    }
  }
  if (uses.length === 0) return null
  const labels = USE_LABEL[zh ? 'zh' : 'en']
  const who = onboarding.who === 'team' ? (zh ? '带团队用' : 'with a team') : onboarding.who === 'solo' ? (zh ? '自己用' : 'on their own') : ''
  const text = zh
    ? `用户在这个工作区主要用 Qiao 做：${uses.map(use => labels[use]).join('、')}${who ? `；${who}` : ''}。`
    : `In this workspace the user mainly uses Qiao for ${uses.map(use => labels[use]).join(', ')}${who ? `, ${who}` : ''}.`
  return { text, key: `${uses.join(',')}|${onboarding.who ?? ''}` }
}

export function install(rt) {
  const config = rt.config ?? {}
  const baseUrl = String(config.kbBaseUrl ?? '').replace(/\/+$/, '')
  const apiKey = String(config.kbApiKey ?? '')
  const signedIn = baseUrl !== '' && apiKey !== ''
  const kb = (path, init = {}) => fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${apiKey}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })

  const readLocal = rt.readUiPrefs
  const saveLocal = rt.saveUiPrefs
  const always = alwaysAsk(config.env ?? process.env)
  // A test run keeps its answers on this computer: nothing read from or sent to the knowledge
  // base (the account's real answer, the ops page and the user memory stay as they were).
  const syncs = signedIn && !always
  // With QIAO_ONBOARDING_ALWAYS, whether the sheet was answered since this launch.
  let answeredHere = false
  if (readLocal && saveLocal) {
    rt.readUiPrefs = async () => {
      const prefs = await readLocal()
      if (always && !answeredHere) return { ...prefs, onboarding: null, onboardingAlways: true }
      if (!syncs || !wouldAsk(prefs)) return prefs
      try {
        const response = await kb('/v1/client/onboarding')
        if (!response.ok) return prefs
        const remote = (await response.json())?.onboarding
        if (remote === null || typeof remote !== 'object') return prefs
        const onboarding = cleanOnboarding(remote)
        await saveLocal({ onboarding }).catch(() => {})
        return { ...prefs, onboarding }
      } catch {
        return prefs
      }
    }
    const push = (onboarding) => {
      void kb('/v1/client/onboarding', { method: 'PUT', body: JSON.stringify(cleanOnboarding(onboarding)) })
        .then(response => { if (!response.ok) rt.warn?.('qiao-bot: onboarding not saved to the knowledge base (%s)', response.status) })
        .catch(error => rt.warn?.('qiao-bot: onboarding not saved to the knowledge base: %s', error?.message ?? error))
    }
    // The user memory entry: written when there are uses and they changed, replacing the last one.
    let remembering = Promise.resolve()
    const remember = (onboarding) => {
      const wanted = memoryOf(onboarding, rt.uiLanguage?.())
      if (wanted === null || onboarding.memory?.key === wanted.key) return
      remembering = remembering.then(async () => {
        const current = (await readLocal()).onboarding
        if (!current || current.memory?.key === wanted.key) return
        const body = { content: wanted.text, type: 'fact', origin: 'manual', agent: 'qiao-bot', ...(current.memory?.id ? { replaces: [current.memory.id] } : {}) }
        const response = await kb('/v1/memory', { method: 'POST', body: JSON.stringify(body) })
        if (!response.ok) return rt.warn?.('qiao-bot: onboarding not remembered (%s)', response.status)
        const id = (await response.json())?.memory?.id
        if (typeof id !== 'string') return
        const latest = (await readLocal()).onboarding ?? current
        const kept = { ...latest, memory: { id, key: wanted.key } }
        await saveLocal({ onboarding: kept })
        push(kept)
      }).catch(error => rt.warn?.('qiao-bot: onboarding not remembered: %s', error?.message ?? error))
    }
    rt.saveUiPrefs = async (patch) => {
      let next = patch
      const onboarding = patch?.onboarding
      // The page does not know the memory entry: keep the one this computer has.
      if (onboarding && typeof onboarding === 'object' && onboarding.memory === undefined) {
        const before = (await readLocal()).onboarding
        if (before?.memory) next = { ...patch, onboarding: { ...onboarding, memory: before.memory } }
      }
      const saved = await saveLocal(next)
      if (always && !answeredHere && next.onboarding && typeof next.onboarding === 'object') {
        answeredHere = true
        void rt.qiaoRestartSetup?.().catch(error => rt.warn?.('qiao-bot: onboarding test restart failed: %s', error?.message ?? error))
      }
      if (syncs && next.onboarding && typeof next.onboarding === 'object') {
        push(next.onboarding)
        remember(cleanOnboarding(next.onboarding))
      }
      return saved
    }
    rt.qiaoOnboardingSettled = () => remembering
  }

  rt.qiaoMainKickoff = async () => {
    const prefs = rt.readUiPrefs ? await rt.readUiPrefs() : {}
    return mainKickoff(prefs.onboarding, rt.uiLanguage?.())
  }

  // { ok } or { ok: false, reason: none | paced | used_up, retry_at }. Unknown (not signed
  // in, an older knowledge base, no answer) counts as ok: the call itself still says no.
  rt.qiaoCanChat = async () => {
    if (!signedIn) return { ok: true }
    try {
      const response = await kb('/v1/client/can-chat')
      if (!response.ok) return { ok: true }
      const answer = await response.json()
      return answer?.ok === false ? { ok: false, reason: String(answer.reason ?? 'used_up'), retry_at: answer.retry_at ?? null } : { ok: true }
    } catch {
      return { ok: true }
    }
  }
  rt.qiaoCreditsLeft = async () => (await rt.qiaoCanChat()).ok
}
