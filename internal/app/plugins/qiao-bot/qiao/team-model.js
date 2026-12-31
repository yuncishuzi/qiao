// Qiao: the team's default model (团队默认模型, user 2026-12-08). A user who adds their own models
// (Settings → Custom models) should not have to set each Bot by hand: the 助手 tab has one
// 「默认模型」 row (prefs.teamModel; none = the DSH default, the model new chats start on), and every Bot that follows it
// (bot.followsTeam) runs on it and moves when it changes. A Bot whose model the user, or a
// Bot, picks by name stops following; picking 「跟随团队默认」 (model 'team') follows again.
//
// - New Bots follow: the page's create dialog sends 'team', a Bot made with no model named
//   follows (the Main Bot too, once a model is served), and so does one a following Bot makes for itself (create_bot takes its maker's model).
// - The team model not served (its service gone): the DSH default.
// - A custom service added (globalThis[Symbol.for('qiao.bot')].providerAdded): Bots with no model yet follow the team.
// - A custom service deleted (dsh-qiao-custom-models → globalThis[Symbol.for('qiao.bot')].providerGone):
//   the team model on it goes back to the DSH default, and Bots on it follow the team again.
export const TEAM_MODEL = 'team'

const providerOf = ref => String(ref ?? '').split('/')[0]

// The team's model among the served refs: the chosen one, else `fallback`.
export function teamRefOf(chosen, served, fallback) {
  if (chosen && served.has(chosen)) return chosen
  return fallback
}

export function install(rt) {
  const chosen = () => rt.state.prefs?.teamModel

  // `gone`: a service just deleted; the catalogue and the DSH default may still name its models.
  async function teamRef(gone) {
    const served = new Set((await rt.catalog()).map(entry => entry.ref).filter(ref => gone === undefined || providerOf(ref) !== gone))
    const ref = teamRefOf(chosen(), served, undefined) ?? await rt.defaultModel()
    if (gone === undefined || providerOf(ref) !== gone) return ref
    return [...served].find(one => rt.qiaoLocalAgentRef?.(one) !== true)
  }
  rt.qiaoTeamModelRef = () => teamRefOf(chosen(), new Set(rt.cachedCatalog().map(entry => entry.ref)), rt.cachedDefault())

  const follow = async (id) => {
    const bot = rt.botOf(id)
    if (bot && bot.followsTeam !== true) {
      bot.followsTeam = true
      await rt.save()
    }
  }

  const createBot = rt.createBot
  rt.createBot = async (options = {}) => {
    const maker = rt.botOf(options.createdBy)
    const follows = options.model === TEAM_MODEL || !options.model
      || (maker?.followsTeam === true && options.model === maker.model)
    if (!follows) return createBot(options)
    const model = await teamRef()
    // Nothing served yet: the Main Bot made with pickModel waits for a pick as before.
    if (!model) return createBot({ ...options, model: undefined })
    // A named level still wins (one the model does not serve is dropped by createBot); 「跟随团队默认」 takes the model's own.
    const bot = await createBot({ ...options, model, pickModel: false, ...(options.model === TEAM_MODEL ? { effort: null } : {}) })
    await follow(bot?.id)
    return rt.botOf(bot?.id) ?? bot
  }

  const updateBot = rt.updateBot
  rt.updateBot = async (id, patch = {}, ...rest) => {
    if (patch.model === TEAM_MODEL) {
      const result = await updateBot(id, { ...patch, model: await teamRef(), effort: patch.effort ?? null }, ...rest)
      await follow(id)
      return rt.botOf(id) ?? result
    }
    const before = rt.botOf(id)?.model
    const result = await updateBot(id, patch, ...rest)
    const bot = rt.botOf(id)
    // A pick by name stops following; the same model sent again (a Bot's update_bot), or a model the
    // host sets quietly (a cloud copy from another computer, qiao/cloud-snapshot.js), does not.
    if (patch.model !== undefined && patch.qiaoQuiet !== true && bot?.model !== before && bot?.followsTeam === true) {
      delete bot.followsTeam
      await rt.save()
    }
    return result
  }

  // Every following Bot onto the team's model now (the original updateBot: they keep following).
  async function moveFollowers(gone) {
    const ref = await teamRef(gone)
    if (!ref) return
    for (const bot of Object.values(rt.state.bots)) {
      if (bot.followsTeam !== true || bot.model === ref) continue
      await updateBot(bot.id, { model: ref, effort: null, qiaoQuiet: true })
        .catch(error => rt.warn?.('ds-bot: %s not moved to the team model: %s', bot.name, error instanceof Error ? error.message : error))
    }
  }

  // One change at a time: a second one (the phone and the computer at once, or a service deleted
  // meanwhile) waits, so the last one wins for every following Bot.
  let queue = Promise.resolve()
  const serial = (work) => {
    const run = queue.then(work)
    queue = run.catch(() => {})
    return run
  }

  // set-prefs { teamModel }: a model ref, or null for the DSH default.
  rt.qiaoSetTeamModel = (value) => serial(async () => {
    const ref = value === null || value === '' ? null : await rt.resolveModel(String(value))
    // An agent on this computer answers one assistant's own chat only (qiao/local-agents.js).
    if (rt.qiaoLocalAgentRef?.(ref) === true) throw Object.assign(new Error('The team\'s default model cannot be an agent on this computer'), { code: 'bot/local-agent-team' })
    if (ref === null) delete rt.state.prefs.teamModel
    else rt.state.prefs.teamModel = ref
    await rt.save()
    await moveFollowers()
  })

  // A custom service was added (dsh-qiao-custom-models). A Bot with no model yet (the Main Bot of a
  // team made before any model was served) follows the team and gets the default, which also sends
  // the greeting it held; a Bot that has a model is left alone. The new route can take a moment to be served.
  rt.qiaoProviderAdded = (_provider, { tries = 20, waitMs = 500 } = {}) => serial(async () => {
    await rt.load()
    const waiting = Object.values(rt.state.bots).filter(bot => !bot.model)
    if (waiting.length === 0) return
    let ref
    for (let i = 0; i < tries && !(ref = await teamRef()); i += 1) await new Promise(resolve => setTimeout(resolve, waitMs))
    if (!ref) return
    for (const bot of waiting) bot.followsTeam = true
    await rt.save()
    await moveFollowers()
  })

  // A custom service was deleted (dsh-qiao-custom-models).
  rt.qiaoProviderGone = (provider) => serial(async () => {
    if (typeof provider !== 'string' || provider === '') return
    await rt.load()
    if (providerOf(chosen()) === provider) delete rt.state.prefs.teamModel
    for (const bot of Object.values(rt.state.bots)) if (providerOf(bot.model) === provider) bot.followsTeam = true
    await rt.save()
    await moveFollowers(provider)
  })

  // A model turned off (an agent on this computer, qiao/local-agents.js): Bots on it follow the team again.
  rt.qiaoModelGone = (ref) => serial(async () => {
    if (typeof ref !== 'string' || ref === '') return
    await rt.load()
    let moved = false
    for (const bot of Object.values(rt.state.bots)) {
      if (bot.model === ref) { bot.followsTeam = true; moved = true }
    }
    if (!moved) return
    await rt.save()
    await moveFollowers()
  })
}
