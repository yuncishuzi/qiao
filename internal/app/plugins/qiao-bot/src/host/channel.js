// Client channel: the team view the browser renders, and the POST /api/bot endpoints.
import { randomUUID } from 'node:crypto'
import { createUserMessage } from '../dsh/dsh-llm.js'
import { install as installBtw } from './btw.js'
import { handoffReply, questionReply, viewReply } from './parts.js'
import { validateViewAnswer } from '../../vendor/deep-view/core/index.js'

// Qiao (2026-12-05): a request id the phone gave with a message ([\w-]{8,64}), or undefined.
const qiaoPhoneRequestId = body => (typeof body?.requestId === 'string' && /^[\w-]{8,64}$/.test(body.requestId) ? body.requestId : undefined)

// What the user picked on a question card, as they would write it: the options, then
// their own words (Qiao: a card asked in a group is answered as a group message).
export function answerText(question, answer) {
  const labels = new Set((question?.options ?? []).map(option => option.label))
  const picked = (Array.isArray(answer?.selected) ? answer.selected : []).filter(label => typeof label === 'string' && labels.has(label))
  const custom = typeof answer?.custom === 'string' ? answer.custom.trim() : ''
  return [(question?.multiSelect === true ? [...new Set(picked)] : picked.slice(0, 1)).join(', '), custom].filter(Boolean).join(' — ')
}
import { COLORS, EXTRA_COLORS, ROUTE } from './constants.js'
import { processValue, setProcess } from '../../qiao/process-level.js'
import { forgetAllRules, lightRulesValue, rulePacksValue } from '../../qiao/rules.js'
import { answerOf } from '../../qiao/pack-extras.js'

// Qiao: the note beside a message the user writes to a Bot at work in its own chat.
export const USER_WHILE_BUSY_KIND = 'qiao-user-while-busy'
export const USER_WHILE_BUSY_NOTE = '[Qiao] The user wrote to you while you work. Answer the user in a sentence or two first (where things stand, or what you will do about the message), then go on with your work.'

const QIAO_STOP_BUTTONS = new Set(['stop-all', 'stop-task', 'stop-step', 'stop-member-work', 'stop-room-work', 'stop-chat'])
const LANGUAGES = { zh: 'Chinese (简体中文)', en: 'English' }
export function languageName(code) {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code)
    return typeof name === 'string' && name !== '' && name !== code ? name : code
  } catch {
    return code
  }
}

const invalid = message => Object.assign(new Error(message), { code: 'bot/invalid' })
// Programming and file system errors are Qiao's own faults, logged with their stack;
// any other error is a refusal whose message is meant for the user.
const isInternal = error => error instanceof TypeError || error instanceof ReferenceError || error instanceof RangeError
  || error instanceof SyntaxError || (typeof error?.code === 'string' && /^E[A-Z_]+$/.test(error.code))
export function errorCode(error) {
  if (typeof error?.code === 'string' && error.code.startsWith('bot/')) return error.code
  return isInternal(error) ? 'bot/internal' : 'bot/refused'
}

export function install(rt) {
  installBtw(rt)
  const { ctx, state } = rt

  // The DSH interface language of the last browser that asked for the team: Qiao's
  // language setting (the client sends ctx.locale's active id, falling back to the
  // browser's own). A language without a name here is named in English (ja → Japanese),
  // so the model writes in it; one Intl cannot name stays as its code.
  let uiLocale
  rt.uiLanguage = () => (uiLocale === undefined ? undefined : LANGUAGES[uiLocale.split('-')[0].toLowerCase()] ?? languageName(uiLocale))

  const ok = value => ({ ok: true, value })
  const fail = (message, code = 'bot/error') => ({ ok: false, error: { code, message, details: {} } })
  // Models come from DSH, not state.json, so a provider added in Harness settings
  // changes the view without a new revision.
  const modelsKey = () => `${rt.cachedCatalog().map(entry => `${entry.ref}${entry.needsKey ? '!' : ''}${entry.reasoning ? `:${JSON.stringify(entry.reasoning)}` : ''}`).join(',')}|${rt.cachedDefault() ?? ''}`
  // Qiao: what a phone from before reads as the team's level is the first Main Bot's (qiao/lead.js);
  // the saved prefs.lead is only the fallback for a Main Bot with none of its own.
  const prefsView = () => {
    const { lead: _team, ...prefs } = state.prefs
    const lead = rt.qiaoLeadOf?.(state.mainBotIds[0]) ?? state.prefs.lead
    return lead ? { ...prefs, lead } : prefs
  }
  const view = () => ({
    revision: state.revision,
    workspaceId: state.workspaceId ?? null,
    // `mainBotId` is the first Main Bot, which the sidebar shows as its tile.
    mainBotId: state.mainBotIds[0] ?? null,
    mainBotIds: state.mainBotIds,
    // `sessionId` is the Bot's current own-chat part; `parts` its earlier ones.
    // `waiting`: the Bot holds its greeting until the user picks its model.
    // Qiao: `avatar` is what the page shows: its photo, else its look ({ pfp }), worked out
    // when it has none: a preset no teammate wears, then generated ones (qiao/avatar-presets.js).
    // Qiao: `lead`, a Main Bot's level as it holds ('auto', 'dispatch', 'strict'; qiao/lead.js),
    // its own, else the team's it falls back to, else 'dispatch' (少干活, the default since
    // 2026-11-27, qiao/lead-level.js leadOf); none on other Bots.
    bots: ((shown) => Object.values(state.bots).map(({ segments, kickoff, lead, ...bot }) => ({
      ...bot, ...(shown.has(bot.id) ? { avatar: shown.get(bot.id) } : {}), sessionId: rt.chatOf(bot.id), parts: (segments ?? []).map(segment => segment.sessionId), ...(kickoff ? { waiting: true } : {}),
      ...(rt.isMain(bot.id) ? { lead: rt.qiaoLeadOf?.(bot.id) || 'auto' } : {}),
    })))(rt.shownAvatars?.() ?? new Map()),
    // `parts`: the members' hidden group Sessions and their earlier segments, for usage.
    rooms: Object.values(state.rooms).map(({ log, seen, lateRounds, relays, paused, sessions, segments, ...room }) => {
      const parts = [...Object.values(sessions ?? {}), ...Object.values(segments ?? {}).flat().map(segment => segment.sessionId)]
      const last = (log ?? []).filter(line => line.kind === undefined).at(-1)
      return { ...room, parts, memberSessions: { ...sessions }, ...(rt.qiaoTalked?.(log) ? { talked: true } : {}), ...(last ? { preview: last.who === 'User' ? last.text : `${last.who}：${last.text}` } : {}), ...rt.qiaoMentionView?.(room, log) }
    }),
    // Deleted private Bots whose folder, memory and chats stay closed to the others.
    privateArchives: rt.archivesView(),
    // Qiao: this computer's Bot and group ids → the shared team's (qiao/cloud-snapshot.js),
    // so the page finds the same Bot on the user's other computers (Bot spec §32.11.1).
    cloudIds: rt.qiaoCloudIds?.() ?? {},
    exchangeTurns: state.exchangeTurns,
    questions: state.questions,
    views: state.views ?? {},
    // Qiao: the first-run team setup, for the examples under its last message (qiao/team-setup.js).
    setup: rt.qiaoSetupView?.() ?? null,
    // Aside answers of each Bot's current part, newest first. Not part of the
    // model-visible history; earlier parts send their cards on their own pages.
    btwCards: rt.btwView?.() ?? {},
    // Key names and who may use them; values never leave the host.
    secrets: rt.secretsView(),
    capabilities: rt.capabilityLibraryView(),
    secretRequests: state.secretRequests ?? {},
    colors: [...COLORS, ...EXTRA_COLORS],
    models: rt.cachedCatalog(),
    defaultModel: rt.cachedDefault() ?? null,
    // Qiao: the model following Bots run on now (prefs.teamModel served, else the default).
    teamModel: rt.qiaoTeamModelRef?.() ?? null,
    permissions: rt.permissionCatalog?.() ?? null,
    modelsKey: modelsKey(),
    prefs: prefsView(),
    // Qiao: the team prefs this host knows, so a phone shows only switches that work here.
    // leadStrict: this host takes lead 'strict' (三档, 2026-11-20).
    // taskSheet: this host runs a team's work by the task sheet when it is on (Bot spec §39, 2026-11-25).
    // leadPerBot: how a Main Bot works is its own (bot.lead, update-bot), not the team's (2026-11-25);
    // `lead` stays listed so a phone from before still shows its row, which set-prefs maps.
    // process: 工作过程, three levels in place of the brief switch (2026-11-25; prefs.process is 'concise' or
    // 'minimal', none is 详细, and brief stays true with 极简, qiao/process-level.js); `brief` stays listed so a
    // phone from before still shows its switch, which set-prefs maps.
    // teamModel: 团队默认模型, followed by bots with followsTeam (qiao/team-model.js, 2026-12-08).
    prefsKnown: ['brief', 'lead', 'leadStrict', 'taskSheet', 'leadPerBot', 'process', 'teamModel'],
    // False when config.memory turns memory off: no Memory row or panel.
    memory: rt.memoryEnabled !== false,
    // Set while another dsh host holds the team (store.js): why this one cannot change it. While the team gets
    readOnly: rt.readOnly() ?? (rt.qiaoCloudRestoring?.() === true ? 'qiao:cloud-restoring' : null),
  })
  // What changes without a new revision, sent with every state answer. `learning`:
  // each Bot's skill and AGENTS.md proposals waiting for the user. `memoryNews`:
  // per Bot or group chat, its latest memory change; `memoryReviews`: memory reviews waiting or
  // running; `work`: per Bot, the turn it runs and its tool; per group, the members whose
  // turn there runs; the approvals waiting; per Bot, who it waits for to hand back work;
  // and per Session, when its running turn began.
  const live = () => ({
    activity: rt.activityView(),
    work: { bots: rt.workView(), rooms: rt.roomWorkView(), approvals: rt.approvalsView(), relayed: {}, waiting: rt.waitingView?.() ?? {}, turns: rt.turnsView?.() ?? {}, steered: rt.steeredView?.() ?? {}, tasks: rt.qiaoTasksView?.() ?? [], board: rt.qiaoBoardView?.() ?? [] },
    memoryNews: rt.memoryNews(),
    memoryReviews: rt.memoryReviews(),
    learning: rt.learningView(),
    // Per Bot, its skill updates written without a card (learning.js, §40): status lines.
    skillUpdates: rt.skillUpdatesView?.() ?? {},
    // Per Bot, the names of the skills it learned (learning.js), for its skills drawer (qiao/skills-view.js).
    learnedSkills: rt.learnedSkillsView?.() ?? {},
    // Qiao: per Bot, what it learned from the user's corrections and the settings that changed (qiao/corrections.js): status lines.
    corrections: rt.qiaoCorrectionsView?.() ?? {},
    // Qiao: 主动推送 (qiao/push.js): per Main Bot its cards, the focus list, OA connections, IM chat.
    capabilityStatuses: rt.capabilityStatusesView(),
    // Status of each MCP server mounted for all Sessions, by name.
    capabilityGlobalStatuses: rt.capabilityGlobalStatusesView?.() ?? {},
    remoteCards: rt.qiaoRemoteCards?.() ?? [],
    // Qiao: hand-offs to a computer not connected yet (qiao/remote-work.js, §32.11.3).
    handoffs: rt.qiaoHandoffs?.() ?? [],
    // Qiao: cards about how the Main Bot works (qiao/lead.js, §36.4/§36.6).
    leadCards: rt.qiaoLeadCards?.() ?? [],
    // Qiao: per Bot, background work failed three times in a row (qiao/background-health.js): one line in its panel.
    backgroundTrouble: rt.qiaoBackgroundView?.() ?? {},
  })
  // What a host that only reads the team may still answer.
  // Updates change the dsh profile, not the team, so a reading host may run them too.
  const READS = new Set(['state', 'board-done', 'tails', 'models', 'efforts', 'earlier', 'chat', 'room-progress', 'room-chat', 'room-live', 'attachment', 'ui-prefs', 'set-ui-prefs', 'credits', 'can-chat', 'approval-rules', 'approval-rule-remove', 'linked-folders', 'link-folder', 'unlink-folder', 'exchange', 'exchange-text', 'usage', 'schedules', 'memory-view', 'diagnostics-clear', 'approval-answer', 'avatar-presets', 'name-mentions', 'bot-jobs', 'member-rules', 'member-rule-remove', 'cloud-status', 'cloud-peek', 'credentials', 'credential-delete', 'skills-general', 'other-mcp', 'qiao-off', 'idle-prep-days', 'idle-prep-day', 'bot-files', 'room-files', 'local-agents'])

  function setPrefs(body) {
    if (body.theme !== undefined) {
      if (typeof body.theme !== 'string' || !/^[a-z][\w-]{0,31}$/.test(body.theme)) throw invalid('Unknown theme')
      state.prefs.theme = body.theme
    }
    if (body.accent !== undefined) {
      if (body.accent === null || body.accent === '') delete state.prefs.accent
      else if (/^#[0-9a-f]{6}$/i.test(body.accent)) state.prefs.accent = body.accent
      else throw invalid('Accent must be a #rrggbb color')
    }
    // Qiao: learning from the user's corrections (qiao/corrections.js); on unless turned off.
    if (body.corrections !== undefined) {
      if (body.corrections === true || body.corrections === null) delete state.prefs.corrections
      else if (body.corrections === false) state.prefs.corrections = false
      else throw invalid('corrections must be true or false')
    }
    if (body.motion !== undefined) {
      if (body.motion === null || body.motion === 'normal') delete state.prefs.motion
      else if (body.motion === 'quiet' || body.motion === 'lively') state.prefs.motion = body.motion
      else throw invalid('Motion must be quiet, normal or lively')
    }
    if (body.layout !== undefined) {
      if (body.layout === null || body.layout === 'bubble') delete state.prefs.layout
      else if (body.layout === 'flat') state.prefs.layout = body.layout
      else throw invalid('Layout must be bubble or flat')
    }
    if (body.width !== undefined) {
      if (body.width === null || body.width === 80) delete state.prefs.width
      else if (Number.isInteger(body.width) && body.width >= 50 && body.width <= 100) state.prefs.width = body.width
      else throw invalid('Width must be a whole percent from 50 to 100')
    }
    if (body.flatWidth !== undefined) {
      if (body.flatWidth === null || body.flatWidth === 100) delete state.prefs.flatWidth
      else if (Number.isInteger(body.flatWidth) && body.flatWidth >= 50 && body.flatWidth <= 100) state.prefs.flatWidth = body.flatWidth
      else throw invalid('Flat text width must be a whole percent from 50 to 100')
    }
    // Qiao: 工作过程 (Bot spec §35, qiao/process-level.js): 'detail', 'concise' or 'minimal' (null is
    // detail). A page or phone from before sends the 极简模式 switch, `brief`: on is minimal, off
    // is detail.
    if (body.process !== undefined) {
      const level = processValue(body.process)
      if (level === undefined) throw invalid('process must be detail, concise or minimal')
      setProcess(state.prefs, level)
    }
    if (body.brief !== undefined) {
      if (body.brief === true) setProcess(state.prefs, 'minimal')
      else if (body.brief === false || body.brief === null) setProcess(state.prefs, 'detail')
      else throw invalid('brief must be true or false')
    }
    // Qiao: 小巧的工作方式 (Bot spec §36): 'dispatch' (少干活), 'strict' (只派活), or null / 'auto'
    // (也能干活). Each Main Bot's own since 2026-11-25 (update-bot `lead`); a page or phone from
    // before sets it here for the whole team, and every Main Bot gets it (qiao/lead.js).
    if (body.lead !== undefined) {
      if (body.lead !== 'dispatch' && body.lead !== 'strict' && body.lead !== null && body.lead !== 'auto') throw invalid('lead must be dispatch, strict or auto')
      rt.qiaoSetTeamLead(body.lead)
    }
    // Qiao: 任务单调度 (Bot spec §39.15): the team's work runs by the task sheet. Tasks open when it
    // flips go on the way they started (qiao/flow.js keeps `sheet` on each request).
    if (body.taskSheet !== undefined) {
      if (body.taskSheet === true) state.prefs.taskSheet = true
      else if (body.taskSheet === false || body.taskSheet === null) delete state.prefs.taskSheet
      else throw invalid('taskSheet must be true or false')
    }
    // Qiao: the light framework (轻框架, an experiment, qiao/rules.js): with it on, the habits are
    // off but the ones in the add-back list `lightRules` (habit ids). A Session keeps what it read
    // until its next part. No page sets them yet.
    // The rule packs' contents, as the cloud would send them (the lab: there is no switch and no copy in the
    // client since 2026-12-10). [packs] or null (clears them: every rule on again).
    if (body.rulePackDefs !== undefined) {
      if (body.rulePackDefs === null) {
        delete state.rulePackDefs
        delete state.rulePackBots
        delete state.prefs.rulePacks
      } else {
        const answer = Array.isArray(body.rulePackDefs) ? answerOf({ team: [], bots: {}, packs: body.rulePackDefs }) : undefined
        if (answer === undefined) throw invalid('rulePackDefs must be a list of rule packs')
        state.rulePackDefs = answer.defs
      }
    }
    if (body.lightRules !== undefined) {
      const ids = lightRulesValue(body.lightRules)
      if (ids === undefined) throw invalid('lightRules must be a list of habit ids')
      if (ids.length === 0) delete state.prefs.lightRules
      else state.prefs.lightRules = ids
    }
    // Rule packs on top of the built-in base one (qiao/base-pack.js).
    if (body.rulePacks !== undefined) {
      const ids = rulePacksValue(body.rulePacks, state)
      if (ids === undefined) throw invalid('rulePacks must be a list of known pack ids')
      if (ids.length === 0) delete state.prefs.rulePacks
      else state.prefs.rulePacks = ids
      // The team's packs set alone: the per-Bot table goes with the old ones.
      if (body.rulePackBots === undefined) delete state.rulePackBots
    }
    // Each Bot's packs (§13), by Bot id or name. null clears.
    if (body.rulePackBots !== undefined) {
      if (body.rulePackBots === null) delete state.rulePackBots
      else {
        if (typeof body.rulePackBots !== 'object' || Array.isArray(body.rulePackBots)) throw invalid('rulePackBots must be { bot id or name: [pack ids] }')
        const out = {}
        for (const [who, list] of Object.entries(body.rulePackBots)) {
          const bot = Object.values(state.bots ?? {}).find(one => one.id === who || one.name === who)
          const ids = rulePacksValue(list, state)
          if (bot === undefined || ids === undefined) throw invalid(`rulePackBots: unknown Bot or pack for ${who}`)
          if (!ids.every(id => (state.prefs?.rulePacks ?? []).includes(id))) throw invalid(`rulePackBots: ${who} has a pack the team does not (set rulePacks first)`)
          out[bot.id] = ids
        }
        state.rulePackBots = out
      }
    }
    // Rule packs set here: Sessions that read their rules before read them again.
    if (body.rulePackDefs !== undefined || body.rulePacks !== undefined || body.rulePackBots !== undefined) forgetAllRules(state)
    if (body.thinking !== undefined) {
      // A value this version does not know is ignored, not refused: the toggle
      // may grow more states later.
      if (body.thinking === true) state.prefs.thinking = true
      else if (body.thinking === false || body.thinking === null) delete state.prefs.thinking
    }
    return rt.save()
  }

  // `origin`: the user's phone or other computer when dsh-qiao-remote relays the call (see the remote api below).
  const handle = async (endpoint, payload, signal, origin) => {
    try {
      const body = payload ?? {}
      await rt.refresh()
      const readOnly = rt.readOnly()
      if (readOnly !== undefined && !READS.has(endpoint)) return fail(readOnly, 'bot/read-only')
      // Qiao (Bot spec §39.15): the Stop buttons, counted for the usage insights (qiao/insights.js).
      if (QIAO_STOP_BUTTONS.has(endpoint)) rt.qiaoInsightsStop?.('button')
      switch (endpoint) {
        case 'state':
          if (typeof body.locale === 'string' && /^[a-z]{2,3}(-[\w-]+)?$/i.test(body.locale)) uiLocale = body.locale
          if (readOnly === undefined) await rt.bootstrap()
          await rt.catalog()
          await rt.loadSecrets()
          if (body.since === state.revision && (body.models === undefined || body.models === modelsKey())) return ok({ revision: state.revision, unchanged: true, ...live() })
          return ok({ ...view(), ...live() })
        case 'models':
          await rt.catalog({ fresh: true })
          return ok({ modelsKey: modelsKey() })
        case 'efforts':
          return ok(await rt.reasoningOf(String(body.ref ?? '')) ?? { efforts: [] })
        case 'duplicate-bot':
          await rt.load()
          return ok(await rt.duplicateBot(body.id))
        case 'lead-answer':
          await rt.load()
          return ok(await rt.qiaoLeadAnswer({ id: body.id, choice: body.choice }))
        case 'set-prefs':
          await rt.load()
          // Qiao: 团队默认模型 (qiao/team-model.js): a model ref, or null for the default; following Bots move with it.
          if (body.teamModel !== undefined) await rt.qiaoSetTeamModel(body.teamModel)
          await setPrefs(body)
          return ok(prefsView())
        case 'exchange': {
          await rt.load()
          const pair = new Set([body.a, body.b])
          return ok(state.exchanges.filter(entry => pair.has(entry.from) && pair.has(entry.to)))
        }
        case 'exchange-text': {
          await rt.load()
          const entry = state.exchanges.find(item => item.id === body.id)
          if (entry === undefined) return fail('This message is no longer kept', 'bot/stale')
          return ok(await rt.exchangeText(entry))
        }
        case 'earlier':
          await rt.load()
          return ok(await rt.earlierPage(String(body.sessionId ?? ''), body.cursor ?? undefined))
        case 'chat':
          await rt.load()
          // Qiao: a page that asks for it carries on into the parts before it (qiao/page-fill.js);
          // older phones do not ask and get one part.
          return ok(await rt.chatPage(String(body.botId ?? ''), body.cursor ?? undefined, { fill: body.fill === true }))
        case 'usage':
          await rt.load()
          return ok(await rt.usageView({ timeZone: typeof body.timeZone === 'string' ? body.timeZone.slice(0, 64) : undefined }))
        case 'room-chat':
          return ok(await rt.roomChatPage(String(body.roomId ?? ''), body.cursor ?? undefined))
        // Qiao: the sidebar's last lines of every chat and group in one read (qiao/tails.js).
        case 'tails':
          return ok(await rt.qiaoTails(body))
        case 'room-live':
          return ok(await rt.roomLive(String(body.roomId ?? '')))
        case 'attachment':
          await rt.load()
          return ok(await rt.readAttachment(body))
        case 'ui-prefs':
          return ok(await rt.readUiPrefs())
        // Qiao: whether the workspace can use AI now (qiao/onboarding.js), before the Main Bot's greeting.
        case 'can-chat':
          return ok(rt.qiaoCanChat ? await rt.qiaoCanChat() : { ok: true })
        case 'avatar-presets':
          return ok(await rt.avatarPresets())
        case 'stop-all':
          return ok(await rt.qiaoStopAll(String(body.reason ?? '')))
        // Qiao (Bot spec §34): one task of the task board, the rest of the team goes on.
        case 'stop-task':
          return ok(await rt.qiaoStopTask(String(body.id ?? ''), String(body.reason ?? '')))
        // Qiao (Bot spec §34): every finished task the board keeps; the live view has only the last day and a half.
        case 'board-done':
          return ok({ done: rt.qiaoBoardDoneView?.() ?? [] })
        // Qiao (Bot spec §38): one step of a task: its detail, and stopping or redoing it alone.
        case 'task-step':
          return ok(await rt.qiaoStepDetail(String(body.taskId ?? ''), String(body.stepId ?? '')))
        case 'step-note':
          return ok(await rt.qiaoStepNote(String(body.taskId ?? ''), String(body.stepId ?? ''), String(body.text ?? '')))
        // Qiao (Bot spec §38): a task as a whole: its review (总结优化).
        case 'task-review':
          return ok(await rt.qiaoTaskReview(String(body.taskId ?? ''), { again: body.again === true, say: String(body.say ?? '') }))
        case 'task-review-of':
          return ok(rt.qiaoTaskReviewOf?.(String(body.taskId ?? '')) ?? null)
        case 'stop-step':
          return ok(await rt.qiaoStopStep(String(body.taskId ?? ''), String(body.stepId ?? ''), String(body.reason ?? '')))
        case 'redo-step':
          return ok(await rt.qiaoRedoStep(String(body.taskId ?? ''), String(body.stepId ?? ''), String(body.text ?? '')))
        case 'browser-handed-back':
          return ok(await rt.browserHandedBack(body.sessionId))
        // Qiao (Bot spec §27): the Bot's browser seen and worked from a phone or another computer.
        case 'browser-remote':
          return ok(await rt.browserRemote(body, origin, signal))
        // Qiao (Bot spec §33): the password card's answer, and the saved website passwords.
        case 'credential-submit':
        case 'credentials':
        case 'credential-delete':
          return ok(await rt.credentialEndpoint(endpoint, body, signal))
        // Qiao: the phone's input prediction, worked out on this computer (qiao/suggest-remote.js).
        case 'suggest':
          return ok(await rt.suggestRemote(body, signal))
        // Qiao: where a renamed Bot's old name is still written, and replacing it (qiao/rename.js).
        case 'name-mentions':
          await rt.load()
          return ok(await rt.qiaoNameMentions(String(body.id ?? '')))
        case 'replace-name':
          await rt.load()
          return ok(await rt.qiaoReplaceName(String(body.id ?? ''), body.keys))
        case 'set-ui-prefs':
          return ok(await rt.saveUiPrefs(body.patch))
        case 'room-progress':
          return ok([...rt.roomProgress.entries()].filter(([, entry]) => entry.roomId === body.roomId).map(([callId, entry]) => ({ callId, replies: entry.replies, speaking: entry.slots.filter(slot => slot.status === 'speaking').map(slot => slot.id) })))
        case 'create-bot': {
          await rt.bootstrap()
          const bot = await rt.createBot({ name: body.name, role: body.role, color: body.color, instructions: body.instructions, brief: body.brief, avatar: body.avatar, model: body.model, effort: body.effort, workDir: body.workDir })
          return ok(bot)
        }
        case 'update-bot':
          await rt.load()
          return ok(await rt.updateBot(body.id, body))
        case 'delete-bot':
          await rt.load()
          await rt.deleteBot(body.id)
          return ok(view())
        case 'set-main':
          await rt.load()
          await rt.setMain(body.id, body.main !== false, {
            primary: body.primary === true,
            replace: typeof body.replace === 'string' ? body.replace : undefined,
          })
          return ok(view())
        case 'create-room': {
          await rt.load()
          const room = await rt.createRoom({ members: Array.isArray(body.members) ? body.members : [], name: body.name, ...(typeof body.admin === 'string' ? { admin: body.admin } : {}) })
          if (body.greet === true) await rt.greetRoom(room.id).catch(error => rt.warn('ds-bot: greeting in %s failed: %s', room.name, error))
          return ok(room)
        }
        case 'update-room': {
          await rt.load()
          const { room, changes } = await rt.updateRoom(body.id, {
            name: body.name,
            notice: body.notice,
            // 设置页的分段按钮发的是 'all'（所有成员轮流接话），宿主存的是 'everyone'。
            mode: body.mode === 'all' ? 'everyone' : body.mode,
            admin: body.admin,
            members: Array.isArray(body.members) ? body.members : undefined,
            add: Array.isArray(body.add) ? body.add : undefined,
            remove: Array.isArray(body.remove) ? body.remove : undefined,
            workDir: body.workDir,
            permission: body.permission,
          })
          return ok({ room: view().rooms.find(entry => entry.id === room.id), changes })
        }
        case 'folders':
        case 'folder-pick':
        case 'folder-list':
          await rt.load()
          return ok(await rt.folderEndpoint(endpoint, body, signal))
        case 'team-workspace':
          await rt.load()
          return ok({ team: await rt.setTeamWorkspace(String(body.path ?? '')) })
        case 'set-flags':
          await rt.load()
          return ok(await rt.setFlags(body.id, body))
        case 'delete-room':
          await rt.load()
          await rt.deleteRoom(body.id)
          return ok(view())
        case 'approval-answer':
          if (body.choice === 'always') await rt.allowAlways(body.id)
          else rt.answerApproval(body.id, body.choice)
          return ok(true)
        case 'approval-rules':
          return ok(await rt.approvalRules(body.botId))
        // Qiao: the user cancels a hand-off still waiting for a computer to connect (§32.11.3).
        case 'remote-handoff-cancel':
          return ok(await rt.qiaoCancelHandoff(String(body.id ?? '')))
        case 'approval-rule-remove':
          return ok(await rt.removeApprovalRule(body.botId, String(body.key ?? '')))
        // Qiao: a Bot's linked folders, in the folder menu under the chat box (qiao/grants.js, user 12-15).
        case 'linked-folders':
          return ok({ folders: await rt.qiaoLinkedFolders?.(String(body.botId ?? '')) ?? [] })
        case 'link-folder':
          if (typeof rt.qiaoLinkFolder !== 'function') return fail('This Qiao cannot link folders', 'bot/unsupported')
          return ok({ folders: await rt.qiaoLinkFolder(String(body.botId ?? ''), String(body.path ?? '')) })
        case 'unlink-folder':
          if (typeof rt.qiaoUnlinkFolder !== 'function') return fail('This Qiao cannot link folders', 'bot/unsupported')
          return ok({ folders: await rt.qiaoUnlinkFolder(String(body.botId ?? ''), String(body.path ?? '')) })
        // Qiao: what colleagues may do in a shared group without asking (qiao/member-approvals.js).
        case 'member-rules':
          return ok(await rt.memberRules(String(body.roomId ?? '')))
        case 'member-rule-remove':
          return ok(await rt.removeMemberRule(String(body.roomId ?? ''), String(body.account ?? ''), String(body.key ?? '')))
        // Qiao (2026-12-07): the Stop button of a Bot's own chat (qiao/stop-words.js).
        case 'stop-chat':
          return ok(await rt.qiaoStopChat?.(String(body.botId ?? '')) === true)
        case 'stop-member-work':
          return ok(await rt.stopMemberWork(String(body.roomId ?? ''), String(body.botId ?? '')))
        case 'stop-room-work':
          return ok(await rt.stopRoomWork(String(body.roomId ?? '')))
        // A Bot's background jobs and stopping one (qiao/background-jobs.js, Bot spec §30).
        case 'bot-jobs':
          await rt.load()
          return ok(rt.qiaoBotJobs?.(String(body.botId ?? '')) ?? [])
        case 'stop-job':
          await rt.load()
          return ok(rt.qiaoStopJob?.(String(body.botId ?? ''), String(body.jobId ?? '')) ?? false)
        case 'dismiss-question': {
          await rt.load()
          const qiaoCard = rt.own(state.questions, body.sessionId)
          if (qiaoCard !== undefined) {
            delete state.questions[body.sessionId]
            await rt.save()
            // Qiao: work that waited on the card ends, and its asker hears it (qiao/waits-user.js).
            rt.qiaoCardDismissed?.(qiaoCard)
          }
          return ok(true)
        }
        case 'dismiss-view':
          await rt.load()
          if (rt.own(state.views, body.sessionId) !== undefined) {
            delete state.views[body.sessionId]
            await rt.save()
          }
          return ok(true)
        // 钉钉、飞书的连接（dsh-qiao-connectors 放在 globalThis 上的同一套；电脑上的「扩展」页走它自己的本机接口）。
        // 远端只在云电脑上、同一账号的设备才能连接 / 断开（dsh-qiao-remote 的 REMOTE_DENIED 例外）。
        // 名字带 oa-：上游 DS-Bot 删掉的那套 connector-* 不能回来（scripts/qiao-bot/plugin.test.mjs）。
        case 'oa-connectors':
        case 'oa-connector-connect':
        case 'oa-connector-cancel':
        case 'oa-connector-disconnect': {
          const connectors = globalThis[Symbol.for('qiao.connectors')]
          if (!connectors) throw new Error('connectors unavailable')
          if (endpoint === 'oa-connectors') return ok(connectors.snapshot())
          const provider = String(body.provider ?? '')
          if (provider !== 'dingtalk' && provider !== 'feishu') throw new Error('unknown provider')
          if (endpoint === 'oa-connector-connect') await connectors.connect(provider)
          else if (endpoint === 'oa-connector-cancel') await connectors.cancel(provider)
          else await connectors.disconnect(provider)
          return ok(connectors.snapshot())
        }
        case 'secret-set':
        case 'secret-allow':
        case 'secret-cancel':
        case 'secret-update':
        case 'secret-delete':
          await rt.load()
          return ok(await rt.secretEndpoint(endpoint, body))
        case 'capability-save':
        case 'capability-delete':
        case 'capability-approve':
        case 'capability-scope':
        case 'capability-off':
        // Qiao: test a server, OAuth sign-in / sign-out, import from other tools, preset remote servers (capabilities.js mcpEndpoint).
        case 'capability-probe':
        case 'capability-authorize':
        case 'capability-authorize-status':
        case 'capability-authorize-cancel':
        case 'capability-signout':
        case 'mcp-presets':
        case 'mcp-import-scan':
        case 'mcp-import':
          await rt.load()
          return ok(await rt.capabilityEndpoint(endpoint, body))
        // Qiao: MCP servers this Qiao runs that were not added in 扩展, for that page only (capabilities.js otherMcpView).
        case 'other-mcp':
          await rt.load()
          return ok({ servers: rt.otherMcpView() })
        // Qiao: what Qiao does not use of what other places put on this computer (qiao/tool-scope.js qiaoOff).
        case 'qiao-off':
          await rt.load()
          return ok(rt.qiaoOffView())
        case 'qiao-off-set':
          await rt.load()
          return ok(await rt.qiaoOffSet(body))
        // Qiao: a Bot's skills, seen and changed by the user (qiao/skills-view.js). The changes are
        // refused from the user's other devices (dsh-qiao-remote REMOTE_DENIED).
        case 'skills-general':
        case 'skill-create':
        case 'skill-attach':
        case 'skill-delete':
          return ok(await rt.qiaoSkillsEndpoint(endpoint, body))
        // Qiao: the files a Bot handed over in its own chat, for its panel's 文件 tab (qiao/bot-files.js).
        case 'bot-files':
          return ok(await rt.qiaoBotFiles(String(body.botId ?? '')))
        // Qiao: 设置 → 本机 Agent (qiao/local-agents.js, local-agents spec §4).
        case 'local-agents':
          return ok(await rt.qiaoLocalAgentsView(body))
        case 'local-agent-set':
          return ok(await rt.qiaoSetLocalAgent(body))
        case 'local-agent-options':
          await rt.load()
          return ok(await rt.qiaoLocalAgentOptions(body))
        case 'local-agent-option-set':
          await rt.load()
          return ok(await rt.qiaoSetLocalAgentOption(body))
        // Qiao: the files the members handed over in a group, for the group panel's 文件 tab (same file).
        case 'room-files':
          return ok(await rt.qiaoRoomFiles(String(body.roomId ?? '')))
        case 'schedules':
        case 'schedule-create':
        case 'schedule-delete':
          await rt.load()
          return ok(await rt.scheduleEndpoint(endpoint, body))
        case 'memory-view':
        case 'memory-ask':
        case 'memory-forget':
        case 'memory-tidy-undo':
          await rt.load()
          return ok(await rt.memoryEndpoint(endpoint, body))
        case 'learning-answer':
          await rt.load()
          return ok(await rt.learningEndpoint(endpoint, body, origin))
        // Qiao: 「撤销」 on a status line of qiao/corrections.js; refused from the user's other devices.
        case 'corrections-undo':
          await rt.load()
          return ok(await rt.qiaoCorrectionsUndo(String(body.id ?? ''), origin))
        case 'answer-question': {
          if (typeof body.sessionId !== 'string') return fail('Nothing to send', 'bot/invalid')
          await rt.load()
          const past = rt.pastOwners.get(body.sessionId)
          const sessionId = rt.botOf(body.sessionId) ? rt.chatOf(body.sessionId) : past && past.roomId === undefined ? rt.chatOf(past.botId) : body.sessionId
          const question = rt.own(state.questions, sessionId)
          if (question === undefined || question.id !== body.questionId) return fail('This question is no longer open', 'bot/stale')
          const reply = questionReply(question, body.answer)
          if (reply === undefined) return fail('Nothing to send', 'bot/invalid')
          // Claim the question before queueing so a second answer is refused.
          delete state.questions[sessionId]
          // Qiao: work that waits on it waits for its answer now (qiao/waits-user.js).
          rt.qiaoCardTaken?.(sessionId, question)
          // Qiao: the team card of the first-run setup moves it on (qiao/team-setup.js).
          rt.qiaoSetupAnswered?.(sessionId, question, body.answer)
          // Qiao: a reminder's card (qiao/remind-until-done.js) is the host's: its answer goes to no Bot,
          // unless the user wrote on it; then the host hands back what goes on ({ question, answer }).
          const reminded = rt.qiaoReminderAnswered?.(sessionId, question, body.answer)
          if (reminded === true) {
            await rt.save()
            return ok(true)
          }
          // Qiao: the card about a colleague who has not seen a group's line (qiao/mention-unread.js): 再等等 and
          // 不用了 are the host's; 用钉钉提醒, or words the user wrote, go on to the main Bot as the answer.
          const unread = rt.qiaoMentionUnreadAnswered?.(sessionId, question, body.answer)
          if (unread === true) {
            await rt.save()
            return ok(true)
          }
          // Qiao: the follow-up card of a group's task that keeps failing (qiao/schedule-repeat.js): the user's pick is the host's.
          const failing = rt.qiaoScheduleFailAnswered?.(sessionId, question, body.answer)
          if (failing === true) {
            await rt.save()
            return ok(true)
          }
          const forward = [reminded, unread, failing].find(value => value !== null && typeof value === 'object')
          const sent = forward === undefined ? reply : questionReply(forward.question, forward.answer) ?? reply
          // A host card's choice is applied already: on a failure it does not come back (its record let it go).
          const hostCard = question.qiaoReminder !== undefined || question.qiaoMentionUnread !== undefined || question.qiaoScheduleFail !== undefined
          // Qiao: a card asked in a group is answered there, as the user's message to the
          // member that asked, so the whole group reads it (qiao/group-work.js).
          const seat = question.roomId === undefined ? undefined : rt.groupOwners.get(sessionId)
          if (seat !== undefined && rt.roomOf(seat.roomId) !== undefined) {
            const member = rt.botOf(seat.botId)
            const text = `@${member?.name ?? ''} ${answerText(question, body.answer)}`.trim()
            // Qiao: a card's answer is no question for Qiao to answer on the member's behalf (qiao/side-answer.js).
            rt.qiaoSideCardLine?.(seat.roomId, text)
            // Qiao (Bot spec §39.16): the post is a card's answer, marked by its request id, so it is no
            // word of the task (qiao/task-sheet.js asks, the row's ask in qiao/steps.js): an answer is a
            // yes or a no to what was asked, never a request of its own.
            // Qiao: who answered goes with the line (a device of the user's or a colleague's: qiao/message-origin.js); an IM
            // chat's answer (no origin, not Qiao's page) is no word of the user's (local-agents spec §9.5).
            const requestId = (origin !== undefined && origin !== null) || body.byUser === true ? rt.clientRequestId(randomUUID(), origin) : randomUUID()
            rt.qiaoCardPost?.(requestId)
            try {
              await ctx.sessionController.prompt({ requestId, sessionId: seat.roomId, mode: 'steer', content: [{ type: 'text', text }] }, AbortSignal.timeout(30_000))
            } catch (error) {
              state.questions[sessionId] ??= question
              throw error
            }
            // Qiao (Bot spec §39.16): the seat reads this as a group message, not as the user's answer;
            // what the user picked is told to the checks that wait for it (qiao/user-changes.js,
            // dsh-qiao-guard), once it is in the group: an answer that never got there says yes to nothing.
            // (The seat's turn the steer opens is queued behind this, so it sees the yes.)
            rt.qiaoCardAnswered?.(sessionId, question, body.answer)
            await rt.save()
            return ok(true)
          }
          try {
            await rt.ensureCapabilities(sessionId)
            const agent = await rt.resolveAgent(sessionId)
            // Qiao: the user's own answer says so (qiao/local-agents.js: an IM chat's answer is words only, §9.5).
            const qiaoSource = rt.qiaoUserAnswer?.(origin, body.byUser) === true ? { ...sent.source, qiaoOwner: true } : sent.source
            agent.followup(createUserMessage({ content: [{ type: 'text', text: sent.text }], source: qiaoSource }))
            await ctx.sessions.flush(agent.session)
          } catch (error) {
            if (!hostCard) state.questions[sessionId] ??= question
            // Qiao: not answered after all (qiao/waits-user.js).
            rt.qiaoCardRestored?.(sessionId, question)
            throw error
          }
          await rt.save()
          return ok(true)
        }
        case 'view-reply': {
          if (typeof body.sessionId !== 'string') return fail('Nothing to send', 'bot/invalid')
          await rt.load()
          const past = rt.pastOwners.get(body.sessionId)
          const sessionId = rt.botOf(body.sessionId) ? rt.chatOf(body.sessionId) : past && past.roomId === undefined ? rt.chatOf(past.botId) : body.sessionId
          const pending = rt.own(state.views, sessionId)
          if (pending === undefined || pending.id !== body.viewId) return fail('This view is no longer open', 'bot/stale')
          const checked = validateViewAnswer(pending.view, body.action, body.values)
          if (checked.error !== undefined) return fail(checked.error, 'bot/invalid')
          const reply = viewReply(pending, body.action, body.values)
          if (reply === undefined) return fail('Nothing to send', 'bot/invalid')
          // Claim the view before queueing so a second answer is refused.
          delete state.views[sessionId]
          try {
            await rt.ensureCapabilities(sessionId)
            const agent = await rt.resolveAgent(sessionId)
            agent.followup(createUserMessage({ content: [{ type: 'text', text: reply.text }], source: rt.qiaoUserAnswer?.(origin, body.byUser) === true ? { ...reply.source, qiaoOwner: true } : reply.source }))
            await ctx.sessions.flush(agent.session)
          } catch (error) {
            state.views[sessionId] ??= pending
            throw error
          }
          await rt.save()
          return ok(true)
        }
        case 'fork-chat-send': {
          const text = String(body.text ?? '').trim()
          const uploads = rt.readUploads(body)
          // Qiao (2026-12-05): the phone's own request id when it gave one (dsh-qiao-remote sends each once by it).
          const forkRequestId = qiaoPhoneRequestId(body)
          const hasUploads = uploads.images.length > 0 || uploads.files.length > 0
          if (!text && !hasUploads) return fail('Nothing to send', 'bot/invalid')
          await rt.load()
          const sessionId = await rt.forkChat(body.botId, body.expectedSession, body.sourceId, body.seq, async id => {
            if (hasUploads) await rt.sendWithUploads(id, text, uploads, origin, 'steer', forkRequestId)
            else await ctx.sessionController.prompt({
              requestId: rt.clientRequestId(forkRequestId ?? randomUUID(), origin), sessionId: id, mode: 'queue',
              content: [{ type: 'text', text }],
            }, AbortSignal.timeout(30_000))
          })
          return ok(sessionId)
        }
        case 'send': {
          const text = String(body.text ?? '').trim()
          const uploads = rt.readUploads(body)
          if ((text === '' && uploads.images.length === 0 && uploads.files.length === 0) || typeof body.sessionId !== 'string') return fail('Nothing to send', 'bot/invalid')
          await rt.load()
          // A Bot id or an earlier part of its own chat means the current part.
          const past = rt.pastOwners.get(body.sessionId)
          const sessionId = rt.botOf(body.sessionId) ? rt.chatOf(body.sessionId) : past && past.roomId === undefined ? rt.chatOf(past.botId) : body.sessionId
          await rt.ensureCapabilities(sessionId)
          const qiaoUploads = uploads.images.length > 0 || uploads.files.length > 0
          // Qiao (Bot spec §39.10): a message that is only "stop" stops the work it is about
          // without a model call, as the matching Stop button does (qiao/stop-words.js).
          if (!qiaoUploads && await rt.qiaoStopWords?.({ sessionId, text, origin }) === true) return ok(true)
          // Qiao (2026-12-08): 「收到」「好的」 right after the Bot's answer gets its 👍, not a turn (qiao/group-ack.js).
          if (!qiaoUploads && body.mode !== 'queue' && await rt.qiaoChatAck?.({ sessionId, text, requestId: qiaoPhoneRequestId(body) }) === true) return ok(true)
          // Qiao (2026-11-23): written while the Bot works, it reads it at its next step and
          // used to go on without a word until its turn ended. Qiao answers it at once on the
          // Bot's behalf (qiao/side-answer.js); a message with pictures or files, or one Qiao
          // cannot answer, gets the note of before, which asks the Bot to answer first.
          // Qiao (Bot spec §39.4): written from a task's page, the message goes on with that task.
          if (typeof body.task === 'string') rt.qiaoTaskFromPage?.(sessionId, body.task)
          const qiaoBusy = rt.chatOwners?.has(sessionId) && rt.live?.get(sessionId)?.turn !== undefined
          // Qiao (2026-12-03): the page follows DSH's 「繁忙时的发送行为」 (Enter queues or steers,
          // ⌘Enter the other). 'queue' waits in the inbox for the turn after this one, as an
          // Agent's queue does, so it gets no side answer and no answer-first note; anything
          // else (callers from before, the phone) steers as before.
          const qiaoMode = body.mode === 'queue' ? 'queue' : 'steer'
          // Qiao (2026-12-05): the phone's own request id when it gave one, so DSH takes the same message once.
          const qiaoPhoneId = qiaoPhoneRequestId(body)
          const qiaoRequestId = qiaoUploads ? undefined : rt.clientRequestId(qiaoPhoneId ?? randomUUID(), origin)
          const qiaoSide = qiaoBusy && qiaoMode === 'steer' && !qiaoUploads && rt.qiaoSideAsk?.({ sessionId, botId: rt.chatOwners.get(sessionId), text, rpcId: qiaoRequestId }) === true
          try {
            if (qiaoUploads) await rt.sendWithUploads(sessionId, text, uploads, origin, qiaoMode, qiaoPhoneId)
            else await ctx.sessionController.prompt({
              requestId: qiaoRequestId,
              sessionId,
              // Qiao: the user's message steers a busy Bot at its next step, or waits for its
              // next turn when queued (qiao/queued.js).
              mode: qiaoMode,
              content: [{ type: 'text', text }],
            }, AbortSignal.timeout(30_000))
          } catch (error) {
            if (qiaoSide) rt.qiaoSideCancel?.({ rpcId: qiaoRequestId })
            throw error
          }
          // Queued behind a running turn: the page marks it as waiting for the next turn.
          return ok(qiaoBusy && qiaoMode === 'queue' ? { queued: true } : true)
        }
        case 'diagnostics-clear':
          await rt.diagnostics.clear()
          return ok(true)
        default:
          return fail(`Unknown endpoint ${endpoint}`, 'bot/not-found')
      }
    } catch (error) {
      const code = errorCode(error)
      const message = error?.message ?? String(error)
      if (code === 'bot/internal') rt.noteFailure({ source: 'api', text: `${endpoint}: ${message}`, code: error?.code ?? error?.name, stack: error?.stack })
      return fail(message, code)
    }
  }

  // An exact Fetch route on the shared /api channel; the browser authenticates with its session cookie.
  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let body
      try { body = await request.json() } catch { body = {} }
      const result = await handle(String(body?.endpoint ?? ''), body?.payload, request.signal)
      return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  }), 'ds-bot: api route')

  // Qiao: the user's other computers call the same endpoints through dsh-qiao-remote (qiao/remote-edits.mjs).
  ctx.effect(() => {
    const mark = (globalThis[Symbol.for('qiao.bot.remote')] ??= {})
    // `origin` is the paired device { device, name, platform } the call came from, so a message sent there says where (qiao/message-origin.js).
    const api = (endpoint, payload, signal, origin) => handle(String(endpoint ?? ''), payload, signal, origin)
    mark.api = api
    return () => { if (mark.api === api) delete mark.api }
  }, 'qiao: remote api')

  ctx.effect(() => {
    void rt.load()
    // Registered last, so this disposer runs before the state lock is released.
    return () => rt.btwDispose?.()
  }, 'ds-bot: load state')
}
