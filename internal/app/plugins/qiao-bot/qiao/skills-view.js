// A Bot's skills, seen and changed by the user (Bot skills view, spec 2026-11-27): the 「技能」
// drawer in a Bot's chat and the 技能 tab of 助手和设置. What the page lists comes from the
// team view (the capability library and each Bot's `capabilities`) and from `learnedSkills`
// in the live part (learning.js); this adds the general skills every Session has, and the
// changes the user makes there:
//
// - skills-general: the personal, team and built-in skills (dsh-qiao-skills puts its catalog
//   on globalThis from the default preset scope, outside any Bot agent's skill mounts.
// - skill-create: a new skill in the library, refused when the name is taken (the panel's
//   capability-save would overwrite it).
// - skill-attach: give a skill to a Bot or take it away. Only skills; a skill the Bot
//   learned is deleted, not taken away, and one it has through a pack stays with the pack.
// - skill-delete: delete a skill from the library and every Bot; the Bots that learned it
//   have it declined, so their learning does not write it back (learning.js forgetDeleted).
//
// The three changes are refused on a host that only reads the team (channel.js READS) and
// from the user's other computers and phones (dsh-qiao-remote REMOTE_DENIED).
//
// Two host fixes for Bots and skills (kb rule-packs design §20.3 H6, 远山 12-12, both sides of the light framework):
//
// - A Main Bot's skill, loaded by a member: the Main Bot hands work out with 「先加载技能 X」 (远山 甲 青禾
//   chuanquan-board-submit, 乙 听澜 storage-technical-handoff), but X is attached to the Main Bot only, and the
//   member's `skill` call failed with 「unknown or no longer available」, so the work went on without it. When a
//   Bot's `skill` call names a library skill it does not have and a Main Bot of the team has it, the host attaches
//   it to that Bot (as the Main Bot's attach tool would, shown in its 「技能」) and mounts it before the call runs.
//   Only skills (never MCP servers), only from a Main Bot, never on a host that only reads the team, and never one
//   the user took away from that Bot in its 「技能」 (skill-declines.json beside the team; giving it back there clears it).
// - A skill folder writable by the Bot that made it: skill-creator writes a new skill to the personal skills folder
//   ($DSH_HOME/skills/<name>), outside every Bot's workspace, so each later edit of that SKILL.md met the sandbox's
//   「升级权限」 card (乙 杨工 storage-quote, storage-quote-sheet: 5 times). The host notes which Bot's file-tool
//   call made a skill folder (it was not there before the call, the call went through and it is there after:
//   skill-authors.json beside the team, with the SKILL.md it left; the record goes when the folder is deleted or its
//   SKILL.md is changed by anyone else, a sync from the user's other computer included);
//   later file-tool calls of that Bot into that folder have it registered as a writable root of the Session
//   (dsh sandbox-policy registerWritableRoot, as qiao/grants.js does for a folder grant). Making a new skill still
//   asks as before; another Bot's or the user's skills are not opened. dsh's file tools only (the shell on Windows
//   still asks, as for folder grants without qiao/folder-acl.js).
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expandCapabilityNames, validateCapabilityName } from '../src/host/capabilities.js'
import { execPath, normalPath, within, writePaths } from './grants.js'
import { grantWritableRoot } from '../src/dsh/writable-root.js'

export const SKILL_CATALOG = Symbol.for('qiao.skills')
export const SKILL_DESCRIPTION_MAX = 2000
export const SKILL_CONTENT_MAX = 64_000
const EMPTY = { personal: [], team: [], builtin: [] }
export const SKILL_AUTHORS_FILE = 'skill-authors.json'
export const SKILL_DECLINES_FILE = 'skill-declines.json'
const FILE_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'str_replace_based_edit_tool', 'apply_patch'])
const AUTHORS_MAX = 500

/**
 * The skill folders (normalPath form) a set of written paths fall in, under the personal skills folder `root`
 * (normalPath form): `<root>/<name>` for a path at least one level below it. Pure.
 */
export function skillDirsOf(paths, root) {
  if (root === undefined) return []
  const dirs = new Set()
  for (const path of paths ?? []) {
    const at = normalPath(path)
    if (at === undefined || at === root || !within(at, root)) continue
    const name = at.slice(root.length + 1).split('/')[0]
    if (name !== '' && name !== '.' && name !== '..') dirs.add(`${root}/${name}`)
  }
  return [...dirs]
}

/**
 * Whether a Bot that lacks `name` gets it from a Main Bot: a library skill (not an MCP server, not a pack) the
 * Bot does not have, attached to (or in a pack of) some other Main Bot. Pure.
 */
export function sharedFromMain({ name, bot, bots = [], library = {}, isMain = () => false }) {
  if (bot === undefined || typeof name !== 'string' || !Object.hasOwn(library, name) || library[name]?.kind !== 'skill') return false
  const has = b => expandCapabilityNames(b?.capabilities ?? [], library, { missing: [] }).has(name)
  if (has(bot)) return false
  return bots.some(other => other?.id !== bot.id && isMain(other?.id) && has(other))
}

const invalid = message => Object.assign(new Error(message), { code: 'bot/invalid' })
const rows = list => (Array.isArray(list) ? list : [])
  .filter(entry => typeof entry?.name === 'string' && entry.name !== '')
  .map(entry => ({ name: entry.name, description: typeof entry.description === 'string' ? entry.description : '' }))

export function install(rt) {
  const { state } = rt
  const library = () => state.capabilities?.items ?? {}
  const skillNamed = (name) => {
    const item = rt.own(library(), String(name ?? ''))
    return item?.kind === 'skill' ? item : undefined
  }
  const writeCheck = () => {
    const readOnly = rt.readOnly()
    if (readOnly !== undefined) throw Object.assign(new Error(readOnly), { code: 'bot/read-only' })
  }

  async function general() {
    const catalog = globalThis[SKILL_CATALOG]
    if (typeof catalog?.general !== 'function') return { ...EMPTY, available: false }
    let found
    try {
      found = await catalog.general()
    } catch (error) {
      rt.warn('ds-bot: the general skills could not be listed: %s', error?.message ?? error)
      return { ...EMPTY, available: false }
    }
    return { personal: rows(found?.personal), team: rows(found?.team), builtin: rows(found?.builtin), available: true }
  }

  async function create(body) {
    writeCheck()
    const name = validateCapabilityName(body.name)
    const description = String(body.description ?? '').trim()
    const content = String(body.content ?? '').trim()
    if (description === '' || description.length > SKILL_DESCRIPTION_MAX) throw invalid(`The description must have 1 to ${SKILL_DESCRIPTION_MAX} characters.`)
    if (content === '' || content.length > SKILL_CONTENT_MAX) throw invalid(`The content must have 1 to ${SKILL_CONTENT_MAX} characters.`)
    return rt.capabilitySave({ name, kind: 'skill', description, content }, { ui: true, createOnly: true })
  }

  // The skills the user took away from a Bot in its 「技能」: { [botId]: [names] }.
  const declinesPath = () => join(rt.home, SKILL_DECLINES_FILE)
  let declines
  const readDeclines = () => {
    if (declines !== undefined) return declines
    try {
      const raw = JSON.parse(readFileSync(declinesPath(), 'utf8'))
      declines = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    } catch {
      declines = {}
    }
    return declines
  }
  const declined = (botId, name) => (Object.hasOwn(readDeclines(), botId) && Array.isArray(declines[botId]) && declines[botId].includes(name))
  function noteDecline(botId, name, on) {
    const all = readDeclines()
    const list = (Object.hasOwn(all, botId) && Array.isArray(all[botId]) ? all[botId] : []).filter(entry => entry !== name)
    if (on) list.push(name)
    if (list.length > 0) all[botId] = list
    else delete all[botId]
    try {
      writeFileSync(declinesPath(), JSON.stringify(all))
    } catch (error) {
      rt.warn('ds-bot: skill declines not saved: %s', error?.message ?? error)
    }
  }

  async function attach(body) {
    writeCheck()
    const bot = rt.botOf(String(body.botId ?? ''))
    if (bot === undefined) throw invalid('Unknown Bot')
    const item = skillNamed(body.name)
    if (item === undefined) throw invalid(`No skill named ${body.name}.`)
    const attached = body.attached === true
    if (!attached) {
      if (rt.learnedBotsOf?.(item.name)?.includes(bot.id)) throw invalid(`${bot.name} learned ${item.name}; delete the skill instead.`)
      if (!(bot.capabilities ?? []).includes(item.name)) throw invalid(`${bot.name} has ${item.name} through a pack.`)
    }
    const capabilities = await rt.capabilityEndpoint('bot-capability', { botId: bot.id, name: item.name, attached })
    // What the user took away here is never given back by the host's sharing of a Main Bot's skills (below).
    noteDecline(bot.id, item.name, !attached)
    return { botId: bot.id, name: item.name, attached, capabilities: [...capabilities] }
  }

  async function remove(body) {
    writeCheck()
    const item = skillNamed(body.name)
    if (item === undefined) throw invalid(`No skill named ${body.name}.`)
    const learnedBy = rt.learnedBotsOf?.(item.name) ?? []
    await rt.capabilityEndpoint('capability-delete', { name: item.name })
    await rt.learningForgetDeleted?.(item, learnedBy)
    return { name: item.name, declined: learnedBy }
  }

  rt.qiaoSkillsEndpoint = async (endpoint, body = {}) => {
    await rt.load()
    if (endpoint === 'skills-general') return general()
    if (endpoint === 'skill-create') return create(body ?? {})
    if (endpoint === 'skill-attach') return attach(body ?? {})
    if (endpoint === 'skill-delete') return remove(body ?? {})
    throw invalid(`Unknown endpoint ${endpoint}`)
  }

  const { ctx } = rt
  const sidOf = exec => exec?.agent?.session?.id ?? exec?.agent?.id
  const botIdOf = sid => (sid !== undefined && rt.isBotSession?.(sid) ? rt.selfOf?.(sid) : undefined)
  const argsOf = raw => { if (raw !== null && typeof raw === 'object') return raw; try { return JSON.parse(raw ?? '{}') } catch { return {} } }

  // A Main Bot's skill, loaded by a member: attached and mounted before the `skill` call looks it up.
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      if (exec?.name === 'skill') {
        const sid = sidOf(exec)
        const bot = rt.botOf?.(botIdOf(sid))
        const name = String(argsOf(exec.arguments).name ?? '')
        if (bot !== undefined && rt.readOnly?.() === undefined && !declined(bot.id, name)
          && sharedFromMain({ name, bot, bots: Object.values(state.bots ?? {}), library: library(), isMain: id => rt.isMain?.(id) === true })) {
          await rt.capabilityEndpoint('bot-capability', { botId: bot.id, name, attached: true })
          await rt.ensureCapabilities?.(sid)
          rt.warn('ds-bot: %s loads %s, a skill of the Main Bot: attached to it', bot.name, name)
        }
      }
    } catch (error) {
      rt.warn('ds-bot: a skill of the Main Bot not shared: %s', error?.message ?? error)
    }
    return next()
  })

  // Skill folders and the Bots that made them: { [dir]: { botId, hash } }, `hash` the SKILL.md this Bot left there.
  // A record goes when the folder is gone, or its SKILL.md is not what the Bot left (the user's other computer synced
  // over it, the user edited it): then the folder asks again, as any other.
  const authorsPath = () => join(rt.home, SKILL_AUTHORS_FILE)
  let authors
  const readAuthors = () => {
    if (authors !== undefined) return authors
    try {
      const raw = JSON.parse(readFileSync(authorsPath(), 'utf8'))
      authors = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    } catch {
      authors = {}
    }
    return authors
  }
  const saveAuthors = () => {
    const all = readAuthors()
    const keys = Object.keys(all)
    for (const key of keys.slice(0, Math.max(0, keys.length - AUTHORS_MAX))) delete all[key]
    try {
      writeFileSync(authorsPath(), JSON.stringify(all))
    } catch (error) {
      rt.warn('ds-bot: skill authors not saved: %s', error?.message ?? error)
    }
  }
  const skillHash = dir => {
    try {
      return createHash('sha256').update(readFileSync(join(execPath(dir), 'SKILL.md'))).digest('hex')
    } catch {
      return ''
    }
  }
  // The Bot that made `dir`, while the folder is as it left it; a stale record is dropped.
  const authorOf = dir => {
    const all = readAuthors()
    const record = Object.hasOwn(all, dir) ? all[dir] : undefined
    if (record === undefined) return undefined
    if (typeof record?.botId !== 'string' || !existsSync(execPath(dir)) || skillHash(dir) !== record.hash) {
      delete all[dir]
      saveAuthors()
      return undefined
    }
    return record.botId
  }
  const skillsRoot = () => normalPath(join(rt.dshHome ?? '', 'skills'))
  const roots = new WeakMap()
  // Calls that write into skill folders, by Session and call id, until their result: the folders the call may make
  // (not there before it) and the Bot's own folders it writes.
  const pending = new Map()
  const callKey = exec => (exec?.callId === undefined ? undefined : `${sidOf(exec)}\u0000${exec.callId}`)
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const sid = sidOf(exec)
      const botId = botIdOf(sid)
      const paths = botId === undefined || !FILE_TOOLS.has(exec?.name) ? undefined : writePaths(exec.name, exec.arguments)
      const dirs = paths === undefined ? [] : skillDirsOf(paths, skillsRoot())
      if (dirs.length > 0) {
        const fresh = dirs.filter(dir => !existsSync(execPath(dir)))
        // A folder that is not there now has no maker any more.
        for (const dir of fresh) authorOf(dir)
        const own = dirs.filter(dir => !fresh.includes(dir) && authorOf(dir) === botId)
        const key = callKey(exec)
        if ((fresh.length > 0 || own.length > 0) && key !== undefined) {
          pending.set(key, { botId, fresh, own })
          if (pending.size > 200) pending.delete(pending.keys().next().value)
        }
        const session = exec.agent?.session
        const policy = ctx.get?.('sandboxPolicy')
        if (session !== undefined && typeof policy?.registerWritableRoot === 'function') {
          const have = roots.get(session) ?? new Map()
          // Folders this Session had opened that are no longer its Bot's.
          for (const [dir, dispose] of [...have]) {
            if (authorOf(dir) === botId) continue
            try { dispose?.() } catch { /* gone already */ }
            have.delete(dir)
          }
          for (const dir of own) {
            if (have.has(dir)) continue
            try { have.set(dir, grantWritableRoot(policy, session, execPath(dir))) } catch (error) { rt.warn('ds-bot: skill folder %s not opened: %s', dir, error?.message ?? error) }
          }
          if (have.size > 0) roots.set(session, have)
          else roots.delete(session)
        }
      }
    } catch (error) {
      rt.warn('ds-bot: skill folder check failed: %s', error?.message ?? error)
    }
    return next()
  // First: qiao/outward.js reads the writable roots as the workspace (user 12-15).
  }, { prepend: true })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      const key = callKey(exec)
      const call = key === undefined ? undefined : pending.get(key)
      if (call !== undefined) {
        pending.delete(key)
        // Only a call that went through: the folder it made (not there before it), the Bot's own folders it changed.
        if (result?.isError !== true && decision?.kind !== 'deny') {
          const all = readAuthors()
          for (const dir of [...call.fresh, ...call.own]) if (existsSync(execPath(dir))) all[dir] = { botId: call.botId, hash: skillHash(dir) }
          saveAuthors()
        }
      }
    } catch (error) {
      rt.warn('ds-bot: skill author not noted: %s', error?.message ?? error)
    }
    return decision
  })
}
