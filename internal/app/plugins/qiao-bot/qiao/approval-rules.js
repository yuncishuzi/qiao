// Qiao: "always allow" on a Bot's approval card. DSH grants only the one call it
// asked about; a rule saved here answers the same kind of request from the same
// Bot from then on, before the card would show.
//  - a shell command matches by its program and subcommand ("git push"), and only
//    a plain command: one with ; | & ` $ ( ) < > or a line break never gets or
//    matches a rule, so "git push && rm -rf ~" is not "git push";
//  - Qiao's DingTalk and Feishu tools match by the command, the arguments before the
//    first option ("lark-cli im +messages-send"), so allowing one kind of send does
//    not allow approving or deleting (qiao/reversible-edits.mjs hands the argv over);
//  - any other tool matches by its name and the sandbox mode it asks for.
// Rules live in qiao-approval-rules.json beside the team, read again on every
// request so a second dsh holding the team sees them too.
//  - work.approvals entries carry `always` (the rule a click would save), absent
//    when the request cannot have one;
//  - `approval-answer` with choice "always" saves it and allows the call;
//  - `approval-rules` ({ botId }) lists a Bot's rules, `approval-rule-remove`
//    ({ botId, key }) takes one away.
//  - `outward`: standing permissions the user gave in their own words ("以后 qiao 的 main 直接推",
//    outward-action spec 2026-11-27 §3.6), kept apart from the card's rules: one per object
//    (qiao/outward.js standingKey), with the user's words and when, for every Bot. They show in
//    each Bot's list (key "outward:<key>", `label` the object in words) and are taken away there.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { replaceFile } from '../src/host/files.js'
import { CONNECTOR_TOOLS } from '../../dsh-qiao-connectors/lib/tools.js'

export const APPROVAL_RULES_FILE = 'qiao-approval-rules.json'
const MAX_RULES = 200
const SHELL = /^(bash|pwsh|terminal)/i
const UNSAFE = /[;&|`$()<>\n\r]/
const SUBCOMMAND = /^[a-z][a-z0-9-]*$/i
const ESCALATION = /^escalate sandbox to ([\w-]+):/
const CONNECTOR_CLI = Object.fromEntries(Object.entries(CONNECTOR_TOOLS).map(([tool, one]) => [tool, one.cli]))
const MAX_COMMAND_WORDS = 4

const invalid = message => Object.assign(new Error(message), { code: 'bot/invalid' })

/** "git push" for `git push origin main`; null when the command is not a plain one. */
export function commandPrefix(code) {
  const text = typeof code === 'string' ? code.trim() : ''
  if (text === '' || UNSAFE.test(text)) return null
  const [program, next] = text.split(/\s+/)
  if (program.includes('=')) return null
  return next !== undefined && SUBCOMMAND.test(next) ? `${program} ${next}` : program
}

/** "lark-cli im +messages-send" for a connector call's argv; null without a command word. */
export function connectorCommand(cli, argv) {
  if (!Array.isArray(argv)) return null
  const words = []
  for (const arg of argv) {
    if (typeof arg !== 'string' || arg === '' || arg.startsWith('-') || /\s/.test(arg)) break
    words.push(arg)
    if (words.length === MAX_COMMAND_WORDS) break
  }
  return words.length === 0 ? null : [cli, ...words].join(' ')
}

/** The rule a request would be allowed by: { tool, mode?, command? }, or null.
 *  `more` is true when the code or argv was cut short for display: a command nobody saw
 *  the end of never gets or matches a rule. */
export function ruleOf({ tool, reason, code, argv, more = false }) {
  if (typeof tool !== 'string' || tool === '') return null
  if (more === true && (Object.hasOwn(CONNECTOR_CLI, tool) || SHELL.test(tool))) return null
  if (Object.hasOwn(CONNECTOR_CLI, tool)) {
    const command = connectorCommand(CONNECTOR_CLI[tool], argv)
    return command === null ? null : { tool, command }
  }
  const mode = ESCALATION.exec(String(reason ?? ''))?.[1]
  if (SHELL.test(tool)) {
    const command = commandPrefix(code)
    return command === null ? null : { tool, ...(mode ? { mode } : {}), command }
  }
  return { tool, ...(mode ? { mode } : {}) }
}

export const ruleKey = rule => [rule.tool, rule.mode ?? '', rule.command ?? ''].join('\u0000')
/** A colleague's rule in a shared group (qiao/member-approvals.js): the tool and its command. */
export const memberRuleKey = rule => [rule.tool, rule.command ?? ''].join('\u0000')

export function install(rt) {
  const { ctx } = rt
  const path = join(rt.home, APPROVAL_RULES_FILE)
  let writing = Promise.resolve()

  async function readRules() {
    try {
      const value = JSON.parse(await readFile(path, 'utf8'))
      if (value?.bots === null || typeof value?.bots !== 'object' || Array.isArray(value.bots)) return { bots: {}, members: {}, outward: [], grants: [] }
      // Rules for work a colleague starts in a shared group, by "<group id>|<account>" (qiao/member-approvals.js).
      // `grants`: standing grants the user confirmed on the host's card (qiao/grants.js, F9).
      return { ...value, members: value.members !== null && typeof value.members === 'object' && !Array.isArray(value.members) ? value.members : {}, outward: Array.isArray(value.outward) ? value.outward.filter(rule => typeof rule?.key === 'string') : [], grants: Array.isArray(value.grants) ? value.grants.filter(grant => typeof grant?.id === 'string' && (grant.kind === 'tool' || grant.kind === 'folder' || grant.kind === 'sheet-folder' || grant.kind === 'bottom')) : [] }
    } catch {
      return { bots: {}, members: {}, outward: [], grants: [] }
    }
  }

  function changeRules(change) {
    const run = writing.then(async () => {
      const rules = await readRules()
      change(rules)
      await mkdir(rt.home, { recursive: true })
      const temp = `${path}.${process.pid}.tmp`
      await writeFile(temp, JSON.stringify(rules))
      await replaceFile(temp, path)
      // The other computers of the user's follow a Bot's rules (qiao/cloud-snapshot.js).
      rt.qiaoTeamChanged?.()
      return rules
    })
    writing = run.catch(() => {})
    return run
  }

  const botOf = (sessionId) => rt.groupOwners.get(sessionId)?.botId ?? rt.chatOwners.get(sessionId)

  // Ahead of DS Bot's own answerer (installed earlier, so prepending puts this first).
  ctx.on('approval/request', async (request, next) => {
    const sessionId = request.agent?.session?.id ?? request.agent?.id
    const botId = sessionId === undefined ? undefined : botOf(sessionId)
    if (botId === undefined || request.qiaoClaim === true) return next()
    const detail = rt.callDetail?.(sessionId, request.callId) ?? {}
    const rule = ruleOf({ tool: request.toolName, reason: request.reason, code: detail.code, argv: detail.argv, more: detail.codeMore > 0 || detail.argvMore > 0 })
    if (rule === null) return next()
    const saved = (await readRules()).bots[botId] ?? []
    if (!saved.some(entry => ruleKey(entry) === ruleKey(rule))) return next()
    ctx.logger.info('ds-bot: %s allowed %s by an always-allow rule', botId, rule.command ?? rule.tool)
    return 'allowed-once'
  }, { prepend: true })

  // What a click on "always allow" would save, for the card.
  const alwaysOf = (entry) => {
    // A card about work already done is answered each time (qiao/activity.js); so is the host's
    // card on an outward action (qiao/outward.js): standing permission comes only from the user's words.
    if (entry.claim === true || entry.outward !== undefined || entry.grant === true) return {}
    // Work a colleague started in a shared group: a rule for that group and that colleague only.
    if (entry.member !== undefined) return entry.member.rule ? { always: entry.member.rule, alwaysMember: { name: entry.member.name } } : {}
    // Nor in a group: whoever reads the group sees the card, and a standing permission is
    // given in the Bot's own chat (as Grok Bot's group cards offer no "Always allow").
    if (entry.roomId !== undefined) return {}
    const rule = ruleOf({ tool: entry.tool, reason: entry.reason, code: entry.detail?.code, argv: entry.detail?.argv, more: entry.detail?.codeMore > 0 || entry.detail?.argvMore > 0 })
    return rule === null ? {} : { always: rule }
  }

  async function allowAlways(id) {
    const entry = rt.approvalsView().find(item => item.id === String(id ?? ''))
    if (entry === undefined || !entry.answerable) throw Object.assign(new Error('This approval is no longer open'), { code: 'bot/stale' })
    // 「以后这类不用问」 on a host's bottom-line card: the grant worked out when the card opened (qiao/grants.js).
    const offer = rt.approvalOffer?.(entry.id)
    if (offer !== undefined) {
      await rt.qiaoKeepCardGrant(offer, entry.sessionId)
      rt.answerApproval(entry.id, 'allow')
      return
    }
    // Worked out when the card opened, from the call as it is (src/host/approvals.js qiaoAlways).
    const rule = entry.always
    if (rule === undefined) throw invalid('This request cannot be always allowed')
    if (entry.member !== undefined) {
      const key = memberKey(entry.member.roomId, entry.member.account)
      await changeRules((rules) => {
        const list = (rules.members[key] ?? []).filter(item => memberRuleKey(item) !== memberRuleKey(rule))
        rules.members[key] = [...list, { ...rule, name: entry.member.name, at: Date.now() }].slice(-MAX_RULES)
      })
      rt.answerApproval(entry.id, 'allow')
      return
    }
    await changeRules((rules) => {
      const list = (rules.bots[entry.botId] ?? []).filter(item => ruleKey(item) !== ruleKey(rule))
      rules.bots[entry.botId] = [...list, { ...rule, at: Date.now() }].slice(-MAX_RULES)
    })
    rt.answerApproval(entry.id, 'allow')
  }

  async function approvalRules(botId) {
    const rules = await readRules()
    return [
      ...(rules.bots[String(botId ?? '')] ?? []).map(rule => ({ ...rule, key: ruleKey(rule) })),
      ...rules.outward.map(rule => ({ tool: 'outward', label: rule.label, ...(rule.labelEn ? { labelEn: rule.labelEn } : {}), said: rule.said, at: rule.at, key: `outward:${rule.key}` })),
      // The user's confirmed grants that cover this Bot (qiao/grants.js), shown with the host's words like the outward ones.
      ...rules.grants.filter(grant => (grant.bots === '*' || (Array.isArray(grant.bots) && grant.bots.includes(String(botId ?? '')))) && !(Number(grant.until) < Date.now()))
        .map(grant => ({ tool: 'outward', label: grant.label, ...(grant.labelEn ? { labelEn: grant.labelEn } : {}), said: grant.said, at: grant.at, key: `grant:${grant.id}` })),
    ]
  }

  // The user's standing permissions for outward actions (qiao/outward.js).
  rt.qiaoStandingRules = async () => (await readRules()).outward
  rt.qiaoSaveStanding = rule => changeRules((rules) => {
    rules.outward = [...rules.outward.filter(item => item.key !== rule.key), { ...rule, by: 'user', at: Date.now() }].slice(-MAX_RULES)
  })
  rt.qiaoDropStanding = key => changeRules((rules) => { rules.outward = rules.outward.filter(item => item.key !== key) })
  // Grants for tools and folders the user confirmed on the host's card (qiao/grants.js, F9).
  rt.qiaoGrants = async () => (await readRules()).grants
  rt.qiaoSaveGrant = grant => changeRules((rules) => {
    // A linked folder (user 12-15) is not cut back to a dated grant by a later spoken one for the same folder and Bots.
    const before = rules.grants.find(item => item.id === grant.id)
    const kept = before?.linked === true && grant.linked !== true && grant.kind === 'folder' ? { ...before, said: grant.said ?? before.said } : grant
    // Linked folders are kept past the cap: the oldest other grants go first.
    const rest = [...rules.grants.filter(item => item.id !== grant.id), { ...kept, by: 'user', at: Date.now() }]
    const over = rest.length - MAX_RULES
    rules.grants = over <= 0 ? rest : (() => { let drop = over; return rest.filter(item => (drop > 0 && item.linked !== true && item !== rest.at(-1) ? (drop -= 1, false) : true)) })()
  }).finally(() => rt.qiaoGrantsChanged?.())
  rt.qiaoDropGrants = keep => changeRules((rules) => { rules.grants = rules.grants.filter(item => !keep(item)) }).finally(() => rt.qiaoGrantsChanged?.())

  async function removeApprovalRule(botId, key) {
    const id = String(botId ?? '')
    if (String(key ?? '').startsWith('grant:')) {
      const grantId = String(key).slice('grant:'.length)
      await rt.qiaoDropGrants(grant => grant.id === grantId)
      return approvalRules(id)
    }
    if (String(key ?? '').startsWith('outward:')) {
      await rt.qiaoDropStanding(String(key).slice('outward:'.length))
      return approvalRules(id)
    }
    await changeRules((rules) => {
      const list = (rules.bots[id] ?? []).filter(item => ruleKey(item) !== key)
      if (list.length > 0) rules.bots[id] = list
      else delete rules.bots[id]
    })
    return approvalRules(id)
  }

  // A colleague's standing permissions in one shared group, and the owner's list of them.
  const memberKey = (roomId, account) => `${roomId}|${account}`
  rt.qiaoMemberRules = async (roomId, account) => (await readRules()).members[memberKey(roomId, account)] ?? []
  async function memberRules(roomId) {
    const prefix = `${String(roomId ?? '')}|`
    return Object.entries((await readRules()).members)
      .filter(([key]) => key.startsWith(prefix))
      .flatMap(([key, list]) => list.map(rule => ({ ...rule, account: key.slice(prefix.length), key: memberRuleKey(rule) })))
  }
  async function removeMemberRule(roomId, account, key) {
    const id = memberKey(String(roomId ?? ''), String(account ?? ''))
    await changeRules((rules) => {
      const list = (rules.members[id] ?? []).filter(item => memberRuleKey(item) !== key)
      if (list.length > 0) rules.members[id] = list
      else delete rules.members[id]
    })
    return memberRules(roomId)
  }

  // A Bot's whole list at once: its rules as another computer of the user's has them
  // (qiao/cloud-snapshot.js). A rule already here keeps the time it was allowed.
  async function replaceApprovalRules(botId, list) {
    const id = String(botId ?? '')
    const clean = (Array.isArray(list) ? list : []).filter(rule => rule !== null && typeof rule === 'object' && typeof rule.tool === 'string' && rule.tool !== '').slice(0, MAX_RULES)
      .map(rule => ({ tool: rule.tool, ...(typeof rule.mode === 'string' ? { mode: rule.mode } : {}), ...(typeof rule.command === 'string' ? { command: rule.command } : {}) }))
    await changeRules((rules) => {
      const before = new Map((rules.bots[id] ?? []).map(rule => [ruleKey(rule), rule]))
      if (clean.length > 0) rules.bots[id] = clean.map(rule => ({ ...rule, at: before.get(ruleKey(rule))?.at ?? Date.now() }))
      else delete rules.bots[id]
    })
  }

  Object.assign(rt, { alwaysOf, allowAlways, approvalRules, removeApprovalRule, replaceApprovalRules, memberRules, removeMemberRule })
}
