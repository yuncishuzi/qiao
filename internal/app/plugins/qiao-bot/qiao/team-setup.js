// Setting up the user's team on the first run (Qiao, 2026-11-11).
//
// The first-run sheet asks which industry the user works in (qiao/onboarding.js). For
// the industries below the Main Bot does not stop at a greeting: it gets to know the
// business with a few ask_user cards, proposes a team on a card the user can trim,
// builds it (create_bot, create_group), asks whether to start now (the user may not want
// to yet, so no work starts unasked), on a yes hands each a small first job in the group, sums up
// what came back, offers to run the job that repeats on a schedule, and ends by telling
// the user that new work is one sentence away ("建一个做……的助手 / 建一个团队做……").
//
// The steps are the host's: which one the Main Bot is on is kept here
// (`state.qiaoSetup`), moved on by what happens (the kickoff turn, the team card
// answered, the group created, the group's work done, the turn after the schedule
// question), and each turn of the Main Bot's own chat on a step opens with a note that
// says what to do now (agent/pre-step, like qiao/turn-guide.js). The words and the team
// are the Main Bot's: each industry has a built-in playbook (questions worth asking,
// roles that usually help, a first job, a job that repeats), given to it as a reference
// only. When the user's answers say more than the playbook fits (their own words, a
// business it does not cover), the Main Bot drops, adds or changes members, or designs
// the team from scratch. The user is never told that a playbook exists: to them it is
// the Main Bot asking, thinking and calling people in, as it does any other time.
//
// QIAO_ONBOARDING_ALWAYS=1 (for testing) starts it over each launch (rt.qiaoRestartSetup).
//
// It ends (`step: 'off'`) when the user goes elsewhere: they wrote in the Main Bot's chat
// while it waited for a card and the step limit ran out, or the setup is a day old.
import { REPLY_KIND, SOURCE_KIND } from '../src/host/constants.js'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { own } from '../src/host/store.js'
import { packTeam } from './rules.js'

export const SETUP_KIND = 'qiao-team-setup'
export const SETUP_INDUSTRIES = ['ecom', 'media', 'mfg', 'edu', 'sales', 'other']
// Turns of the Main Bot's own chat spent before the team is built; past this the setup ends.
export const ASK_TURNS = 8
export const SETUP_MAX_MS = 24 * 60 * 60 * 1000

// The playbooks: references for the Main Bot, never shown to the user as such.
export const PLAYBOOKS = {
  ecom: {
    business: 'an online shop (e-commerce)',
    ask: ['which platforms the shop is on (淘宝/天猫, 抖店, 拼多多, 亚马逊等跨境)', 'what it mainly sells (女装, 美妆个护, 零食食品, 家居日用)', 'which jobs take the most of their time (找货选品, 写标题和详情, 回客服消息, 看数据做复盘)'],
    roles: [
      ['选品', 'watches the platform for hot sellers and trends in their category; suggests what to list next', 'every Monday, or when asked', 'three directions worth listing this week'],
      ['文案', 'writes titles, selling points and detail pages in the platform\'s style', 'before a listing, or when given a product', 'five titles for the main product'],
      ['客服', 'keeps answers to common buyer questions; drafts replies to bad reviews for the user to approve', 'when new questions or reviews come in', 'answers to the eight most common buyer questions'],
      ['数据', 'reads the data the user exports from the shop back end; a short review each day: what rose, what to reprice or pull', 'every morning', 'say which exports it needs and how the daily review will read'],
    ],
    group: '店铺运营群',
    repeat: 'a daily shop review at 9 am',
  },
  media: {
    business: 'a social-media / content account',
    ask: ['which platforms (抖音, 小红书, 公众号, 视频号)', 'what the account is about (美食探店, 职场成长, 育儿亲子, 科技数码)', 'which parts take the most effort (想选题, 写脚本文案, 做封面配图, 回评论看数据)'],
    roles: [
      ['选题', 'watches trends in their niche on their platforms; suggests topics with a headline', 'every morning', 'three topics for today, each with a headline'],
      ['编剧', 'turns a topic into a script or post in the user\'s voice', 'once a topic is picked', 'a 60-second script for one topic'],
      ['美工', 'cover titles and picture ideas, in each platform\'s sizes', 'before each post', 'three cover ideas'],
      ['运营', 'sorts comments, drafts replies for the user to approve; a weekly look at the numbers', 'each evening, and Mondays', 'say which data it needs and how the weekly look will read'],
    ],
    group: '内容工作室',
    repeat: 'three topic ideas every morning at 9',
  },
  // 2026-12-10, from the electrical-engineering colleagues' Bots, memory and knowledge base (kb rule-packs §16).
  mfg: {
    business: 'manufacturing or engineering (equipment, projects on site, quotes)',
    ask: ['what they make or build (并网柜/储能柜, 配电设备, 自动化系统, 机械加工等)', 'which documents take the most time (报价单, 技术协议/投标文件, 现场报告/方案, 项目跟踪表)', 'where the work is tracked and approved (钉钉, 项目看板, 共享盘), and who signs off'],
    roles: [
      ['项目跟进', 'keeps the project tracking sheet and the board up to date from what colleagues report, asking before it changes anything', 'every afternoon', 'a list of this week\'s open projects and their next step'],
      ['现场资料', 'site reports and plans from the user\'s templates for each region, files sorted by the team\'s folder rules', 'before and after a site visit', 'one report draft from the latest template'],
      ['报价核算', 'quotes from the price templates; every figure traced to the BOM or price list', 'when a quote is asked for', 'one quote checked line by line against its template'],
      ['行政助手', 'business-trip, clock-in and car requests and expense claims, filled from the board and the calendar', 'every morning and evening', 'the open requests of today'],
    ],
    group: '项目组',
    repeat: 'the open projects and requests every day at 5 pm',
  },
  edu: {
    business: 'teaching or training',
    ask: ['what they teach (中小学学科, 考证/职业技能, 语言, 编程/美术等兴趣课)', 'who the students are (小学生, 初高中生, 大学生, 上班族)', 'which jobs take the most time (备课做课件, 出题批改, 招生宣传, 答疑和家长沟通)'],
    roles: [
      ['教研', 'lesson plans, slide outlines and worked examples at the students\' level', 'before each class', 'an outline for the next 45-minute lesson'],
      ['出题', 'exercises and quizzes in levels; marks students\' answers it is given', 'after each class', 'five exercises in three levels, with answers'],
      ['招生', 'enrolment copy, social posts and poster text for students and parents', 'at enrolment time, a new class', 'one enrolment post with two short versions'],
      ['助教', 'answers to common student questions; drafts notes to parents for the user to approve', 'after class, when asked', 'answers to the six most common questions'],
    ],
    group: '教研室',
    repeat: 'next week\'s exercises every Sunday at 8 pm',
  },
  sales: {
    business: 'sales or foreign trade',
    ask: ['who the customers are (国内企业, 海外客户（外贸）, 门店/个人, 政府/机构)', 'what they sell (工业品/设备, 软件/系统, 消费品, 服务/咨询)', 'which jobs take the most time (找新客户, 写开发信和话术, 跟进老客户, 做报价方案)'],
    roles: [
      ['拓客', 'finds leads on the web from public information: company, contact, why they may buy', 'every Monday, or when told which customers to look for', 'a list of ten likely customers'],
      ['文书', 'cold emails, call scripts and follow-up messages', 'before contacting someone new', 'one cold email and a follow-up'],
      ['跟进', 'keeps track of where each customer stands and reminds the user who to follow up, with what to say', 'every morning', 'a follow-up sheet to fill from what the user tells it'],
      ['报价', 'quotes and proposals from the user\'s price list, with discounts and delivery', 'when a customer asks for a price', 'say what it needs (price list, discount rules) to quote in minutes'],
    ],
    group: '销售作战室',
    repeat: 'every morning at 9, who to follow up today',
  },
  other: {
    business: 'work in the industry the user wrote',
    ask: ['which jobs take the most time (写材料和通知, 查资料, 做表格统计, 记待办和跟进), and anything about their work that changes what a helper should do'],
    roles: [
      ['文书', 'documents, notices and proposals common in their line of work', 'when asked', 'a template for a document they often write'],
      ['资料', 'looks things up on the web and sums them up', 'when asked', 'three recent developments in their industry'],
      ['表格', 'sheets, totals and charts', 'when given a sheet', 'say what sheet it needs to learn the format'],
      ['跟进', 'keeps the user\'s to-dos and reminds them on time', 'every morning', 'a to-do list to fill from what the user says'],
    ],
    group: '办公小组',
    repeat: 'a list of today\'s to-dos every morning at 9',
  },
}

// The trial question after the team is built: its first option starts the first jobs.
export const TRY_YES = '现在开始'
export const TRY_NO = '先不用，有活再叫'

const NEVER_PRESET = 'Never say or hint that any of this was prepared in advance (no "template", "preset", "recommended plan", "standard team"): to the user you are getting to know their business and putting a team together for it yourself.'

/**
 * The playbook for the setup: the built-in one, or the team template of the team's rule pack (kb
 * rule-packs design §12) when the team has one (light framework on), in the built-in one's shape.
 */
// The rule pack whose team template fits an onboarding industry (review 2026-12-10: an education user
// whose team matched the shop pack on its roles does not get shop roles).
export const INDUSTRY_PACK = { ecom: 'ecom', media: 'content', mfg: 'mfg' }

export function bookOf(setup, team) {
  const own = PLAYBOOKS[setup.industry] ?? PLAYBOOKS.other
  if (team === undefined) return own
  return { business: own.business, ask: team.ask, roles: team.roles, group: team.group, repeat: team.repeat }
}

export function playbookText(setup, team) {
  const book = bookOf(setup, team)
  const who = setup.who === 'team' ? ' They use Qiao with a team of people.' : setup.who === 'solo' ? ' They use Qiao on their own.' : ''
  const wrote = setup.industry === 'other' && setup.text ? ` They wrote that their industry is "${setup.text}".` : ''
  return [
    `Reference for this setup (only for you): the user works in ${book.business}.${wrote}${who}`,
    `Questions that usually matter: ${book.ask.join('; ')}.`,
    'Members that usually help (role — what it does — when it works — a small first job):',
    ...book.roles.map(([role, duty, when, first]) => `- ${role} — ${duty} — ${when} — first: ${first}`),
    `A group name that fits: ${book.group}. A job that usually repeats: ${book.repeat}.`,
    'It is a reference, not the answer: pick from it what fits what the user told you, change it, add members it lacks, or design the team from what they said when it does not fit (their own words, a business it does not cover). Two to five members.',
  ].join('\n')
}

export function askNote(setup, team) {
  const changes = setup.changes ? `\nOn your last team card the user asked for changes: "${setup.changes}". Change the team as they say and show the card again.` : ''
  return [
    '[Qiao] You are setting up the user\'s team, right after they first opened Qiao. The user sees this turn.',
    playbookText(setup, team),
    'Now: if you still need to know their business, ask the next question with ask_user — one short question per card, two to four options, multiSelect true, allowCustom true; at most three questions in all, and none the user already answered (in their words or on a card). Write at most one short sentence before the card.',
    'Once you know enough: write two or three sentences in your own words — which jobs you will give to whom, and that they report to you so the user does not chase each one — then call ask_user with teamPlan true: question "人和分工是这样，不要的可以取消勾选" (in the user\'s language), one option per member (label: the role, two to four characters; description: what it does, and the small first job it will do), every option selected true, multiSelect true, allowCustom true (for changes). Do not create anyone before the user answers that card.',
    'If the user asks for something else instead, do that and leave the setup.',
    NEVER_PRESET + changes,
  ].join('\n')
}

export function buildNote(setup, team) {
  const kept = setup.kept?.length ? `The user kept: ${setup.kept.join(', ')}.` : ''
  const changes = setup.changes ? ` They also said: "${setup.changes}" — follow it.` : ''
  return [
    `[Qiao] The user approved the team on your card. ${kept}${changes} The user sees this turn.`,
    playbookText(setup, team),
    'Build it now, in this turn, one call after another:',
    '1. create_bot for each member: role, duty, when, steps, deliver and rules from what the user told you (their platform, category, customers…); leave name out so Qiao picks one, and give no task.',
    '2. create_group with all of them, named for their work.',
    'Hand no work to anyone yet (no post_to_group, no message_bot): the user may not want to start now, so they decide.',
    `3. Tell the user in one or two lines who joined and where the group is, then call ask_user: one short question whether the team should start now with one small first job each; do not mention credits or cost. The first option the yes (such as "${TRY_YES}"), the second the no (such as "${TRY_NO}"), allowCustom true.`,
    NEVER_PRESET,
  ].join('\n')
}

export function tryNote(setup) {
  const reminder = 'for new work they can just tell you "建一个做……的助手" or "建一个团队做……" (in the user\'s language) and you will find the people and split the work, reporting back to them; and in the group they can @ anyone directly'
  const start = 'post_to_group: one small first job for each member, by @name, that uses what the user told you and can be done now; a job that needs the user\'s files or data asks for them instead of inventing numbers. Then tell the user in one line that the jobs are out and you will sum up when they are back.'
  const stop = `Say in a few words that the team is ready whenever they are, and that any job can also run on a schedule. Then, in your own words and in two short sentences: ${reminder}. Hand out no work. Nothing more after that.`
  if (setup.trial === 'yes') return ['[Qiao] The user wants the team to try a first job now. The user sees this turn.', start, NEVER_PRESET].join('\n')
  if (setup.trial === 'no') return ['[Qiao] The user does not want the team to start yet. The user sees this turn.', stop, NEVER_PRESET].join('\n')
  return [
    '[Qiao] You asked whether the new team should try a first job now. The user sees this turn.',
    `If what they wrote says yes: ${start}`,
    `If it says no or something else: answer that, and ${stop}`,
    NEVER_PRESET,
  ].join('\n')
}

export function wrapNote(setup, team) {
  const book = bookOf(setup, team)
  return [
    '[Qiao] These are the first jobs of the team you just set up for the user.',
    'Sum up for the user in a few lines what each member handed in (the group has the full text) and what they need from the user, if anything.',
    `Then, if one of these jobs is worth doing on its own on a schedule (for example ${book.repeat}), offer it with ask_user: one question naming the member and the time, options like "好，就这么定" / "换个时间" / "先不用". If none is, skip the question and end with what the next note would have said: that for new work the user just says "建一个做……的助手" or "建一个团队做……" and you find the people and split the work, and that in the group they can @ anyone directly.`,
    NEVER_PRESET,
  ].join('\n')
}

export function finalNote() {
  return [
    '[Qiao] This is the last step of the team setup. The user sees this turn.',
    'If they agreed to the schedule, set it up now with schedule_create (the time they chose, or ask in one line if they want another time and have not said it), and say in one line when it first runs. If they declined, say that is fine in a few words.',
    'Then, in your own words and in two short sentences: for new work they can just tell you "建一个做……的助手" or "建一个团队做……" (in the user\'s language) and you will find the people and split the work, reporting back to them; and in the group they can @ anyone directly. Nothing more after that.',
  ].join('\n')
}

export function install(rt) {
  const { ctx, state } = rt
  const setupOf = () => state.qiaoSetup
  const active = setup => setup !== undefined && setup.step !== 'done' && setup.step !== 'off' && Date.now() - (setup.at ?? 0) < SETUP_MAX_MS
  const end = (setup, step) => {
    setup.step = step
    setup.endedAt = Date.now()
    void rt.save().catch(() => {})
  }

  // What the page shows: the step, and after the setup, the examples under the last message.
  rt.qiaoSetupView = () => {
    const setup = setupOf()
    if (setup === undefined) return null
    return { step: active(setup) || setup.step === 'done' || setup.step === 'off' ? setup.step : 'off', industry: setup.industry, bot: setup.bot ?? null, room: setup.room ?? null, ...(setup.endedAt ? { endedAt: setup.endedAt } : {}) }
  }

  // A card of the setup answered (channel.js answer-question). The trial question: its first
  // option is the yes, the second the no, words of their own let the Main Bot read them.
  // The team card: kept members, or changes asked.
  rt.qiaoSetupAnswered = (sessionId, question, answer) => {
    const setup = setupOf()
    if (!active(setup) || rt.selfOf(sessionId) !== setup.bot) return
    if (setup.step === 'trial') {
      const picked = Array.isArray(answer?.selected) ? answer.selected : []
      const custom = typeof answer?.custom === 'string' ? answer.custom.trim() : ''
      const [yes, no] = (question?.options ?? []).map(option => option.label)
      setup.trial = custom !== '' ? 'custom' : picked.includes(yes) ? 'yes' : picked.includes(no) ? 'no' : 'custom'
      return
    }
    if (question?.teamPlan !== true) return
    const labels = new Set((question.options ?? []).map(option => option.label))
    const kept = (Array.isArray(answer?.selected) ? answer.selected : []).filter(label => labels.has(label))
    const custom = typeof answer?.custom === 'string' ? answer.custom.trim().slice(0, 500) : ''
    setup.changes = custom || undefined
    if (kept.length === 0) return
    setup.kept = kept
    setup.step = 'build'
  }

  // The group the Main Bot creates while it builds the team: the setup waits for its work.
  const createRoom = rt.createRoom
  rt.createRoom = async (args) => {
    const room = await createRoom(args)
    const setup = setupOf()
    if (active(setup) && (setup.step === 'build' || setup.step === 'building') && args?.createdBy === setup.bot && room?.id) {
      setup.room = room.id
      await rt.save()
      // For the ops page: when the team stood (the answer's teamAt, qiao/onboarding.js).
      void (async () => {
        const onboarding = (await rt.readUiPrefs?.())?.onboarding
        if (onboarding && typeof onboarding === 'object' && onboarding.teamAt === undefined) await rt.saveUiPrefs?.({ onboarding: { ...onboarding, teamAt: Date.now() } })
      })().catch(error => rt.warn?.('qiao-bot: team setup time not saved: %s', error?.message ?? error))
    }
    return room
  }

  // QIAO_ONBOARDING_ALWAYS (qiao/onboarding.js): the sheet was answered again on this launch.
  // The setup starts over and the Main Bot greets again, as on a first run; its team so far stays.
  rt.qiaoRestartSetup = async () => {
    await rt.load?.()
    delete state.qiaoSetup
    await rt.save()
    const main = state.mainBotIds?.[0]
    if (main === undefined || rt.botOf?.(main) === undefined) return
    const text = await rt.qiaoMainKickoff?.()
    if (text === undefined) return
    if (rt.qiaoCreditsLeft && !(await rt.qiaoCreditsLeft().catch(() => true))) return rt.warn?.('qiao-bot: no AI credits left, the test greeting is not sent')
    await rt.deliver({ toId: main, text, role: 'kickoff' })
  }

  // Starts with the Main Bot's kickoff, when the first-run answer names one of the industries.
  async function start(sessionId, self) {
    if (setupOf() !== undefined) return
    const onboarding = (await rt.readUiPrefs?.().catch(() => ({})))?.onboarding
    if (!SETUP_INDUSTRIES.includes(onboarding?.industry)) return
    state.qiaoSetup = { bot: self, industry: onboarding.industry, ...(onboarding.industryText ? { text: onboarding.industryText } : {}), who: onboarding.who ?? null, step: 'ask', at: Date.now(), turns: 0 }
    await rt.save()
  }

  // The note for this turn of the Main Bot's own chat, and the step it moves the setup to.
  async function noteFor(sessionId, messages) {
    const self = rt.selfOf(sessionId)
    if (!rt.isMain(self) || rt.groupOwners?.has(sessionId)) return undefined
    // What opened the turn: the host's record of it, or the delivered message's own source.
    const live = rt.live.get(sessionId)?.info
    const info = live?.kind === SOURCE_KIND ? live : messages.find(message => message?.source?.kind === SOURCE_KIND)?.source
    const fromBot = info?.kind === SOURCE_KIND
    if (fromBot && info.role === 'kickoff') await start(sessionId, self)
    const setup = setupOf()
    if (!active(setup) || setup.bot !== self) return undefined
    const card = messages.some(message => message?.source?.kind === REPLY_KIND)
    const user = messages.some(message => message?.source?.kind === 'user')
    if (setup.step === 'ask') {
      if (!(fromBot && info.role === 'kickoff') && !card && !user) return undefined
      setup.turns = (setup.turns ?? 0) + 1
      if (setup.turns > ASK_TURNS) { end(setup, 'off'); return undefined }
      return askNote(setup, packTeam(state, INDUSTRY_PACK[setup.industry]))
    }
    if (setup.step === 'build') {
      if (!card && !user) return undefined
      setup.step = 'building'
      return buildNote(setup, packTeam(state, INDUSTRY_PACK[setup.industry]))
    }
    if (setup.step === 'trial') {
      if (!card && !user) return undefined
      if (!card) setup.trial = 'custom'
      setup.step = 'trying'
      return tryNote(setup)
    }
    if (setup.step === 'work') {
      // The first jobs are over when the group's work is done (qiao/group-work.js), or, with
      // no group, when the members' answers are all back (turn-guide's root reply).
      const groupDone = fromBot && info.role === 'progress' && info.roomId === setup.room && (info.note === 'done' || info.note === 'done-read')
      const repliesBack = fromBot && setup.room === undefined && (info.role === 'reply' || info.role === 'report') && info.work !== undefined && rt.qiaoIsRoot?.(info.work) && (rt.qiaoOutOf?.(info.work) ?? []).length === 0
      if (!groupDone && !repliesBack) return undefined
      setup.step = 'wrapping'
      return wrapNote(setup, packTeam(state, INDUSTRY_PACK[setup.industry]))
    }
    if (setup.step === 'sched') {
      if (!card && !user) return undefined
      setup.step = 'ending'
      return finalNote()
    }
    return undefined
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || payload.signal?.aborted || payload.step !== 1) return decision
    const sessionId = payload.agent?.id
    if (sessionId === undefined || !rt.chatOwners?.has(sessionId)) return decision
    const messages = [...(payload.messages ?? []), ...(decision.messages ?? [])]
    const text = await noteFor(sessionId, messages).catch(error => {
      rt.warn?.('qiao-bot: team setup note failed: %s', error?.message ?? error)
      return undefined
    })
    if (text === undefined) return decision
    void rt.save().catch(() => {})
    return {
      ...decision,
      messages: [...decision.messages, createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: SETUP_KIND, form: 'snapshot', sections: [{ name: SETUP_KIND, text }] },
      })],
    }
  })

  // When the turn of a step ends, the step it leads to.
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end') return
    const setup = setupOf()
    if (!active(setup) || rt.selfOf(session?.id) !== setup.bot || rt.groupOwners?.has(session?.id)) return
    // Built: the trial question waits (asked or not, the user's next word answers it).
    if (setup.step === 'building') setup.step = 'trial'
    // First jobs out in the group: wait for them. None out: the setup is over.
    else if (setup.step === 'trying') {
      const running = Object.values(state.qiaoGroupWork ?? {}).some(record => record?.room === setup.room && record?.closed === undefined)
      if (running && setup.room !== undefined) setup.step = 'work'
      else { end(setup, 'done'); return }
    } else if (setup.step === 'wrapping') {
      // The schedule question is out: its answer opens the last step. None asked: done.
      if (own(state.questions, session.id) !== undefined) setup.step = 'sched'
      else { end(setup, 'done'); return }
    } else if (setup.step === 'ending') { end(setup, 'done'); return }
    else return
    void rt.save().catch(() => {})
  })
}
