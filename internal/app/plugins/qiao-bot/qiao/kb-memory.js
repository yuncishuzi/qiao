// What Qiao remembers about the user lives in its knowledge base (the personal
// agent memory, /v1/memory), the same memory Agent mode and every other client
// the user signs in with read and write. Bot mode keeps it as the memory scope
// upstream calls "team": memory.js keeps its tools, prompt section, review and
// panel, and the build (scripts/build-qiao.mjs, EDITS) points that scope's reads
// at `files` and `section` here and its writes at `add`, `replace` and `remove`.
// A Bot's own memory and a group's stay in files under <home>/memory.
//  - Reads come from a copy of the user's memories (GET /v1/memory and the
//    profile), read again when it is a minute old and after each write. The
//    scope's MEMORY.md holds what the profile holds; the rest go in one topic
//    per type: constraint, preference, feedback, project, fact. A constraint (an
//    allergy, a food the user never eats, something they said must never be done)
//    holds for good: the knowledge base puts it first in the profile, past its
//    budget, so it is always in MEMORY.md, marked `type: constraint`.
//  - Writes are origin `manual` from the memory panel and `auto` from a Bot or
//    the review, agent `qiao-bot`. The review never deletes here: a knowledge
//    base delete is for good, so only forget, which a Bot calls on purpose, and
//    the panel do.
//  - In Bot Sessions the knowledge base's own memory tools, its memory skill and
//    its profile section are taken out, so a Bot has one way to remember.
//    dsh-qiao-kb asks globalThis[Symbol.for('qiao.bot')].isBotSession (and chatKeyOf, for the
//    knowledge bases a chat references), and
//    leaves Bot Sessions out of its end-of-session distill.
//  - Bots and group chats live on this computer only, while the user memory
//    goes to the user's other computers too. So an entry that names one (a Bot
//    other than the team's first Main Bot, or a group chat) never goes there:
//    remember and the review keep it in the writing Bot's own memory instead,
//    and a replace that would name one is turned down.
//  - What the team memory held before goes into the knowledge base once; its
//    folder then moves to the archive. Entries that name a Bot or a group chat
//    go to the first Main Bot's own memory instead.
import { REMOTE_ON } from './remote-on.js'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { mkdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { MEMORY_LIMITS, cleanEntry, formatEntry, looksSecret, parseMemory } from '../src/host/memory.js'
import { failureText, outage } from '../src/host/outage.js'
import { localMemory } from './local-memory.js'
import { searchApi } from './search-api.js'
import { packOutward } from './rules.js'

export const TYPES = ['constraint', 'preference', 'feedback', 'project', 'fact']
export const AGENT = 'qiao-bot'
const FRESH_MS = 60_000
// After a failed read, reads use the copy they have for this long before trying again;
// twice as long after each further failure, up to RETRY_MAX_MS.
const RETRY_MS = 15_000
const RETRY_MAX_MS = 5 * 60_000
const REFRESH_MS = 5 * 60_000
const TIMEOUT_MS = 8_000
const USER_MEMORY = Symbol.for('qiao.user-memory')
const KB_TOOL = /^mcp__qiao__memory_/
const KB_SECTION = 'kb:memory-profile'
const KB_SKILL = 'memory'
const MARK = Symbol.for('qiao.bot')

const EMPTY_MAIN = '# Memory\n'
const ASCII_WORD = /[a-z0-9]/

// The names in `text` of Bots and group chats on this computer, from `names`, as
// written there. Matching ignores case and width; a name that starts or ends with
// a Latin letter or digit counts only as a whole word there ("Ann" is not in
// "Annual"), while Chinese names count anywhere ("小林" is in "让小林写周报").
//
// `groups` (2026-12-11, kb rule-packs spec §19.4): names of group chats, which are often plain
// words (a customer's group 「自动化」 turned down 8 entries about 自动化部、自动化通信柜、
// 「自动化流程」 in a month). The check keeps what only means something on this computer out of
// the user memory; a group's name counts only where the text points at the group: right after
// it 群 / 群聊 / group / chat (past a closing quote), right before it @ / 群 / group (past an
// opening quote), the whole entry being the name, or a name that says group itself (「周报群」).
// When unsure it does not count: an entry wrongly written can be taken back, a correction left
// out is lost.
const OPEN_QUOTES = /[「『“"'‘《(（\s]*$/
const CLOSE_QUOTES = /^[」』”"'’》)）\s]*/
const GROUP_AFTER = /^(?:群|group\b|chat\b)/
const GROUP_BEFORE = /(?:[@＠]|群聊?|group)$/
const GROUPISH = /群|group/
function pointsAtGroup(plain, at, wanted) {
  if (GROUPISH.test(wanted)) return true
  const head = plain.slice(0, at).replace(OPEN_QUOTES, '')
  const tail = plain.slice(at + wanted.length).replace(CLOSE_QUOTES, '')
  if (head === '' && tail.replace(/[。.!！]*$/, '') === '') return true
  if (GROUP_AFTER.test(tail) || GROUP_BEFORE.test(head)) return true
  // §19.8 follow-up: 「在『自动化』里」, 「发到自动化」 point at the group too; 「在自动化方面」「发到自动化部」 do not.
  if (/在$/.test(head) && /^(?:里|中|内)/.test(tail)) return true
  return SENT_TO.test(head) && /^(?:$|[里中内了，,。.!！;；:：\s])/.test(tail)
}
const SENT_TO = /(?:发到|发在|发进|发去|贴到|贴在|转到|转发到|同步到|推到|丢到|扔到|post(?:ed)? (?:it )?(?:in|to))$/
export function localNamesIn(text, names, groups = []) {
  const fold = value => String(value ?? '').normalize('NFKC').toLowerCase()
  const plain = fold(text)
  const found = []
  const asGroup = new Set(groups.map(value => String(value ?? '').trim()))
  for (const name of new Set([...names, ...groups].map(value => String(value ?? '').trim()))) {
    const wanted = fold(name)
    if ([...wanted].length < 2 || found.includes(name)) continue
    for (let at = plain.indexOf(wanted); at !== -1; at = plain.indexOf(wanted, at + 1)) {
      const before = plain[at - 1] ?? ''
      const after = plain[at + wanted.length] ?? ''
      const open = !ASCII_WORD.test(wanted[0]) || !ASCII_WORD.test(before)
      const close = !ASCII_WORD.test(wanted.at(-1)) || !ASCII_WORD.test(after)
      if (open && close && (!asGroup.has(name) || names.includes(name) || pointsAtGroup(plain, at, wanted))) {
        found.push(name)
        break
      }
    }
  }
  return found
}

const quoted = names => names.map(name => `"${name}"`).join(', ')
// A remember or review entry that went to the Bot's own memory instead.
export const keptHereNote = names => `It names ${quoted(names)}, which ${names.length === 1 ? 'is' : 'are'} on this computer only, so it went to your own memory instead of the user memory${REMOTE_ON ? ": Bots and group chats live on one computer, while the user memory goes to the user's other computers too" : ', which never names a Bot or a group chat'}.`
// A replace that would put such a name in the user memory.
export const keptHereRefusal = names => `The new text names ${quoted(names)}, which ${names.length === 1 ? 'is' : 'are'} on this computer only. The user memory ${REMOTE_ON ? "goes to the user's other computers too, so it " : ''}never names a Bot or a group chat. Save it with scope "own"; if the old entry no longer holds, forget it with scope "user".`
const day = value => (typeof value === 'string' ? value.slice(0, 10) : undefined)

// The scope's files from the user's memories: MEMORY.md with the profile's, in
// its order, then a topic per type for the rest. Each entry carries its memory.
export function filesOf(memories, profiled = []) {
  const usable = memories.filter(memory => cleanEntry(memory?.content) !== '')
  const byId = new Map(usable.map(memory => [memory.id, memory]))
  const main = profiled.map(memory => byId.get(memory?.id)).filter(Boolean)
  const inMain = new Set(main.map(memory => memory.id))
  const rest = TYPES.map(type => [type, usable.filter(memory => !inMain.has(memory.id) && (memory.type === type || (type === 'fact' && !TYPES.includes(memory.type))))]).filter(([, list]) => list.length > 0)
  // `about` rides along as the entry's meta, as in a Bot's own memory (memory.js aboutOf), for the memory graph.
  const line = memory => formatEntry(cleanEntry(memory.content), { added: day(memory.updated_at), ...(memory.type === 'constraint' ? { type: 'constraint' } : {}), ...(Array.isArray(memory.about) && memory.about.length > 0 ? { about: memory.about.join(', ') } : {}) })
  const fileOf = (topic, list, lines) => {
    const content = `${lines.join('\n')}\n`
    const parsed = parseMemory(content)
    parsed.entries.forEach((entry, index) => { entry.memory = list[index] })
    return { topic, file: topic === undefined ? 'MEMORY.md' : `${topic}.md`, path: '', content, ...parsed }
  }
  const index = rest.length > 0 ? ['', '## Index', ...rest.map(([type]) => `- [[${type}]]`)] : []
  return [
    fileOf(undefined, main, main.length > 0 ? ['# Memory', '', ...main.map(line), ...index] : ['# Memory', ...index]),
    ...rest.map(([type, list]) => fileOf(type, list, [`# ${type}`, '', ...list.map(line)])),
  ]
}

const EMPTY_FILES = Object.freeze([{ topic: undefined, file: 'MEMORY.md', path: '', content: EMPTY_MAIN, ...parseMemory(EMPTY_MAIN) }])

// The knowledge base's answer to a write it turned down, as a sentence for the Bot.
function refusal(status, body) {
  const code = body?.error?.code
  const reason = body?.error?.details?.reason
  if (reason === 'sensitive_content') return 'This looks like a key, token, or password, which memory never keeps. Keys go to request_secret.'
  if (code === 'request_too_large') return 'The entry is too long for the user memory. Keep one short fact per entry.'
  if (code === 'quota_exceeded') return 'The user memory is full. Forget entries that no longer matter first.'
  if (status === 401 || status === 403) return 'Qiao is not signed in to its knowledge base now, so the user memory cannot change.'
  // What the knowledge base says was wrong (the field, and why), so the diagnostics
  // tell a bad id from a layer rule without a second look.
  const detail = [body?.error?.details?.field, reason].filter(part => typeof part === 'string' && part !== '').join(', ')
  return `The user memory answered ${status}${code ? ` (${code}${detail ? `: ${detail}` : ''})` : ''}.`
}

export function install(rt) {
  const { ctx, config } = rt
  const baseUrl = String(config.kbBaseUrl ?? '').replace(/\/+$/, '')
  const apiKey = String(config.kbApiKey ?? '')
  const cloud = baseUrl !== '' && apiKey !== ''
  // Without a knowledge base, a host set to (`localMemory`) keeps the user memory in a file here.
  const local = !cloud && config.localMemory === true ? localMemory(join(rt.home, 'memory', 'user.json')) : undefined
  const on = cloud || local !== undefined
  const call = local ?? remote

  async function remote(method, path, body) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${apiKey}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.status === 204) return undefined
    const value = await response.json().catch(() => undefined)
    if (!response.ok) throw Object.assign(new Error(refusal(response.status, value)), { status: response.status })
    return value
  }

  // The copy, and the writes made since a read began: a read that started before a
  // write is stale as soon as it lands.
  let copy
  let loading
  const down = outage({ baseMs: RETRY_MS, maxMs: RETRY_MAX_MS })
  let writes = 0
  async function read() {
    const started = writes
    const [listed, profile] = await Promise.all([call('GET', '/v1/memory'), call('GET', `/v1/memory/profile?agent=${AGENT}`)])
    copy = { files: filesOf(listed?.memories ?? [], profile?.memories ?? []), at: started === writes ? Date.now() : 0 }
    down.ok()
  }
  // Never fails: a read that fails keeps the copy it had and says so in the log.
  function ready() {
    if (!on || (copy !== undefined && Date.now() - copy.at < FRESH_MS)) return Promise.resolve()
    if (loading === undefined && down.waiting()) return Promise.resolve()
    loading ??= read()
      .catch((error) => {
        // One line for an outage, not one for every try.
        if (down.failed()) rt.warn('ds-bot: the user memory could not be read: %s; the copy from before is used and it is read again less often until it works', failureText(error))
      })
      .finally(() => { loading = undefined })
    return loading
  }
  const files = () => copy?.files ?? EMPTY_FILES
  // The prompt section's part, read without waiting. Until the first read lands it
  // counts as unreadable, so the Session freezes its section only once it has it.
  function section() {
    if (!on) return { text: EMPTY_MAIN }
    void ready()
    return copy === undefined ? { text: '', failed: '(what Qiao remembers about the user is still loading; recall reads it)' } : { text: copy.files[0].content }
  }

  // Every name on this computer but the team's first Main Bot, which each of the
  // user's computers has (by default 小巧), so the user memory may speak of it.
  function localNames(text) {
    const state = rt.state
    if (state === undefined) return []
    const first = state.mainBotIds?.[0]
    const names = Object.values(state.bots ?? {}).filter(bot => bot.id !== first).map(bot => bot.name).filter(name => typeof name === 'string')
    const groups = Object.values(state.rooms ?? {}).map(room => room.name).filter(name => typeof name === 'string')
    return localNamesIn(text, names, groups)
  }

  const originOf = actor => (actor?.id === 'user' ? 'manual' : 'auto')
  async function write(body) {
    if (!on) throw new Error('Qiao is not signed in to its knowledge base now, so the user memory cannot change.')
    writes += 1
    try {
      return await call('POST', '/v1/memory', { ...body, agent: AGENT })
    } finally {
      if (copy !== undefined) copy.at = 0
    }
  }
  async function add({ topic, text, actor, label, about = [] }) {
    const type = TYPES.includes(topic) ? topic : 'fact'
    const result = await write({ content: text, type, origin: originOf(actor), ...(about.length > 0 ? { about } : {}) })
    await ready()
    if (result?.deduplicated) return { changed: false, file: files()[0], message: `Already in ${label}: "${text}". Nothing changed.` }
    return { changed: true, file: files()[0], message: `Saved to ${label}, as ${type}.` }
  }

  // `find` is memory.js's findOne over these files: it throws when no one entry matches.
  async function replace({ find, topic, text, actor, label, about = [] }) {
    await ready()
    const old = find(files())
    const type = TYPES.includes(topic) ? topic : old.memory.type
    await write({ content: text, type, replaces: [old.memory.id], origin: originOf(actor), ...(about.length > 0 ? { about } : {}) })
    await ready()
    return { changed: true, file: old.file, message: `Updated in ${label}: "${old.text}" is now "${text}".` }
  }

  // Several entries become one (the memory tidy, after the user approved it): the
  // knowledge base supersedes every id in `replaces` with the new entry, in one write.
  async function merge({ ids, text, topic, actor }) {
    const local = localNames(text)
    if (local.length > 0) throw new Error(keptHereRefusal(local))
    const type = TYPES.includes(topic) ? topic : 'fact'
    await write({ content: text, type, replaces: ids, origin: originOf(actor) })
    await ready()
    return { changed: true }
  }

  // The knowledge base's own tidy (kb tidy spec §8.1, §10): it reads the user memory
  // once a week and leaves proposals the user takes or turns down. undefined when this
  // knowledge base has no tidy yet (an older server answers 404), so the caller can tell
  // "nothing to tidy" from "tidy it here instead".
  async function tidyList() {
    if (!on) return undefined
    try {
      return await call('GET', '/v1/memory/tidy')
    } catch (error) {
      if (error?.status === 404) return undefined
      throw error
    }
  }

  // Take or turn down one of its proposals. Taking one changes the memory, so the copy
  // is read again.
  async function tidyAnswer(id, approve) {
    if (!on) throw new Error('Qiao is not signed in to its knowledge base now, so the user memory cannot change.')
    const path = `/v1/memory/tidy/${encodeURIComponent(id)}/${approve ? 'accept' : 'decline'}`
    if (!approve) return call('POST', path)
    writes += 1
    try {
      return await call('POST', path, { agent: AGENT })
    } finally {
      if (copy !== undefined) copy.at = 0
      await ready()
    }
  }

  async function remove({ find, actor, label }) {
    if (actor?.auto) return { changed: false, file: files()[0], message: `The memory review does not remove entries from ${label}.` }
    if (!on) throw new Error('Qiao is not signed in to its knowledge base now, so the user memory cannot change.')
    await ready()
    const old = find(files())
    writes += 1
    try {
      await call('DELETE', `/v1/memory/${encodeURIComponent(old.memory.id)}?origin=${originOf(actor)}`)
    } finally {
      if (copy !== undefined) copy.at = 0
    }
    await ready()
    return { changed: true, file: old.file, message: `Removed from ${label}: "${old.text}". It is gone for good, for every Bot and for Agent mode.` }
  }

  // The team memory of before goes into the knowledge base, then to the archive. An
  // entry that names a Bot or a group chat goes to the first Main Bot's own memory
  // instead. An entry either turns down stays in the archive only; any other
  // failure leaves the folder, and the next start tries again.
  async function moveTeamMemory() {
    const root = join(rt.home, 'memory')
    const dir = join(root, 'team')
    if (!on || !existsSync(dir)) return
    await rt.load?.()
    if (rt.readOnly() !== undefined) return
    const texts = readdirSync(dir).filter(name => name.endsWith('.md')).flatMap(name => parseMemory(readFileSync(join(dir, name), 'utf8')).entries.map(entry => entry.text))
    const keeper = rt.state?.mainBotIds?.find(id => rt.botOf(id) !== undefined)
    for (const text of texts) {
      if (localNames(text).length > 0) {
        try {
          if (keeper === undefined || rt.keepInOwnMemory === undefined) throw new Error('there is no Main Bot to keep it')
          await rt.keepInOwnMemory(keeper, text)
        } catch (error) {
          rt.warn('ds-bot: a team memory entry that names a Bot stays in the archive only: %s', error?.message ?? error)
        }
        continue
      }
      try {
        await write({ content: text, type: 'fact', origin: 'auto' })
      } catch (error) {
        if (error?.status === undefined || error.status === 429 || error.status >= 500 || error.status === 401 || error.status === 403) throw error
        rt.warn('ds-bot: a team memory entry stays in the archive only: %s', error.message)
      }
    }
    await mkdir(join(root, 'archive'), { recursive: true })
    await rename(dir, join(root, 'archive', `team-${new Date().toISOString().replace(/[:.]/g, '-')}`))
    rt.warn('ds-bot: %d team memory entries moved into the user memory', texts.length)
    await ready()
  }

  // One way to remember in a Bot Session: the knowledge base's memory skill is
  // shadowed there by one no model or user can call, so it leaves the catalog.
  const shadowed = new WeakSet()
  function shadowSkill(agent) {
    if (!on || agent === undefined || shadowed.has(agent) || typeof agent.ctx?.plugin !== 'function') return
    shadowed.add(agent)
    try {
      agent.ctx.plugin({
        name: 'qiao-bot-user-memory',
        inject: ['skills'],
        apply(c) {
          c.effect(() => c.skills.register({
            name: KB_SKILL,
            description: 'In Bot mode, what Qiao remembers about the user is the memory scope "user": remember, recall and forget.',
            source: 'runtime',
            content: 'Use remember, recall and forget with scope "user".',
            invocation: { modelInvocable: false, userInvocable: false },
          }))
        },
      })
    } catch (error) {
      rt.warn('ds-bot: the knowledge base memory skill stays listed in %s: %s', agent.session?.id, error?.message ?? error)
    }
  }

  ctx.on('agent/created', async ({ agent }) => {
    try {
      await rt.load()
      if (rt.isBotSession(agent?.id ?? agent?.session?.id)) shadowSkill(agent)
    } catch (error) {
      rt.warn('ds-bot: user memory setup on agent/created failed: %s', error?.message ?? error)
    }
  })
  // A Session ds-bot records after its Agent exists is caught on its first step.
  // The knowledge base's memory tools leave a Bot's tool list through tool-scope.js's
  // restriction (dsh 0.2.2 hands this listener no `tools`); its prompt section goes here.
  if (on) rt.kbMemoryTools = KB_TOOL
  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembly = await next()
    const agent = context?.agent
    if (!on || agent?.id === undefined || !rt.isBotSession(agent.id)) return assembly
    shadowSkill(agent)
    return {
      ...assembly,
      ...(Array.isArray(assembly.tools) ? { tools: assembly.tools.filter(tool => !KB_TOOL.test(tool.name)) } : {}),
      ...(Array.isArray(assembly.sections) ? { sections: assembly.sections.filter(entry => entry.name !== KB_SECTION) } : {}),
    }
  })

  // The same memory for Agent mode (dsh-qiao-local).
  if (local !== undefined) {
    const shared = {
      profile: () => copy?.files[0].entries.map(entry => entry.text),
      list: async () => {
        await ready()
        return files().flatMap(file => file.entries).map(({ text, memory }) => ({ id: memory.id, type: memory.type, text }))
      },
      save: async ({ text, type, replaces }) => {
        const content = cleanEntry(text)
        const names = localNames(content)
        if (names.length > 0) throw new Error(keptHereRefusal(names))
        if (content.length > MEMORY_LIMITS.entry) throw new Error(`An entry holds at most ${MEMORY_LIMITS.entry} characters; keep one fact per entry.`)
        if ((rt.redactSecrets?.(content) ?? content) !== content || looksSecret(content)) throw new Error('This looks like a key, token, or password, which memory never keeps.')
        const result = await write({ content, type, origin: 'auto', ...(replaces === undefined ? {} : { replaces: [replaces] }) })
        await ready()
        return { saved: !result.deduplicated, id: result.memory.id, similar: result.similar.map(item => ({ id: item.id, text: item.content })) }
      },
      forget: async (id) => {
        writes += 1
        try { await call('DELETE', `/v1/memory/${encodeURIComponent(id)}`) } finally { if (copy !== undefined) copy.at = 0 }
        await ready()
        return { forgotten: true }
      },
    }
    ctx.effect(() => {
      globalThis[USER_MEMORY] = shared
      return () => { if (globalThis[USER_MEMORY] === shared) delete globalThis[USER_MEMORY] }
    }, 'qiao: user memory for Agent mode')
  }

  ctx.effect(() => {
    // chatKeyOf: the chat a Bot Session speaks in, keyed as the Bot page keys its drafts (`bot:<id>`,
    // `room:<id>`); dsh-qiao-kb keeps the knowledge bases a chat references by it.
    globalThis[MARK] = {
      isBotSession: id => rt.isBotSession(id),
      // dsh-qiao-desktop: one incoming message is the user's own words (qiao/message-origin.js qiaoOwnUserMessage), read only.
      ownUserMessage: (sessionId, message) => (typeof rt.qiaoOwnUserMessage === 'function' ? rt.qiaoOwnUserMessage(sessionId, message) : undefined),
      // dsh-qiao-workspaces（无痕项目「删除项目和会话」）：哪些会话是 Bot 或群的，从不跟着项目删。用 Agent 模式藏 Bot 会话的
      // 那个判断（qiao/agent-separation.js owned：过去的段、已删除 Bot 留下的、被淘汰团队的、它们开的子代理都算）。
      ownsSession: id => (typeof rt.ownsSession === 'function' ? rt.ownsSession(id) : rt.selfOf?.(id) !== undefined),
      // dsh-qiao-custom-models: a custom service was deleted; the team model and Bots on it go back to the team's (qiao/team-model.js).
      providerGone: provider => rt.qiaoProviderGone?.(provider),
      // dsh-qiao-custom-models: a custom service was added; Bots with no model yet get the team's (qiao/team-model.js).
      providerAdded: provider => rt.qiaoProviderAdded?.(provider),
      // dsh-qiao-doccheck (Bot spec §41.3, qiao/partial.js): whether a Session works on a row now,
      // and what still fails after its one fix.
      docCheckRow: id => rt.qiaoDocCheckRow?.(id) === true,
      docCheckUnresolved: (id, results) => rt.qiaoDocUnresolved?.(id, results),
      // dsh-qiao-guard (outward-action spec 2026-11-27 §7): a Bot's push, tag, release or commit.
      // Whether the user asked for it, and if unsure the host's card, answered here (qiao/outward.js):
      // { kind: 'allow' | 'deny' | 'cancel', reason? }.
      // No qiao/outward.js: a no, never a yes (review H1).
      // The rule packs' irreversible list (kb rule-packs design §12): more scripts the guard gates.
      outwardScripts: () => packOutward(rt.state),
      outwardGate: (exec, info) => (typeof rt.qiaoOutwardGate === 'function' ? rt.qiaoOutwardGate(exec, info) : { kind: 'deny', code: 'qiao-guard/outward-error', reason: 'Not run: the host could not ask the user about this here. Say in your report that it is ready and waits for the user\'s go-ahead.' }),
      // The checks of form left out for a Bot (qiao/rules.js H-doccheck-format, the light framework).
      docCheckSkip: id => rt.qiaoDocCheckSkip?.(id) ?? [],
      // The task a Session works on, as a key: a yes the user gives holds in that task only.
      taskKey: id => rt.qiaoAskKey?.(id),
      // Where the guard keeps what it stopped and what the user said yes to (qiao/user-changes.js sees the answers).
      get consent() { return rt.qiaoConsent },
      // Whether a Bot made this file what it is (qiao/user-changes.js): taking it back is its own business.
      botWrote: path => rt.qiaoBotWrote?.(path) === true,
      // dsh-qiao-browser（tools.js）：Bot 的会话共用这个 Bot 的浏览器页面，按这个键（qiao/browser-remote.js）；
      // 排队等它时说那边在哪儿。
      browserKeyOf: id => rt.browserKeyOf?.(id),
      // dsh-qiao-remote（agent-host 的 browser）：手机看 Agent 会话的浏览器，按会话本身的页面（qiao/browser-remote.js）。
      agentBrowserRemote: (body, origin, signal) => rt.agentBrowserRemote(body, origin, signal),
      // Other plugins (Bot page plugin slots, qiao/plugin-api.js; dsh-qiao-bot/SLOTS.md): a Bot's own settings of a
      // plugin, which Bot a Session is, and gates that hide a tool from a Bot's Sessions.
      pluginSettingsOf: (botId, ns) => rt.pluginSettingsOf?.(botId, ns),
      setPluginSettings: (botId, ns, value) => rt.setPluginSettings?.(botId, ns, value),
      loadToolGroups: (sessionId, groups) => rt.loadToolGroups?.(sessionId, groups) ?? [],
      roomIdOf: sessionId => rt.roomIdOf?.(sessionId) ?? null,
      botIdOf: id => rt.botIdOf?.(id) ?? null,
      // 助理在后台盯着：出确认卡等本机用户点「开始」，点了以后带着这张卡的 token 把起好的监听 job 记成常驻（qiao/background-jobs.js）。
      confirmWatch: input => rt.confirmWatch?.(input) ?? { answer: 'unavailable' },
      bindWatchJob: input => rt.bindWatchJob?.(input) === true,
      watchChanged: () => { rt.qiaoWatchChanged?.() },
      // A Bot's working folder as its Sessions use it: its own, else the team folder (as qiao/idle-prep.js reads it).
      // dsh-qiao-workbench keeps a Bot's projects under it.
      workDirOf: ({ botId } = {}) => rt.workDirOf?.({ botId }) ?? rt.teamFolder?.() ?? rt.defaultTeamFolder?.() ?? null,
      // The groups a Bot sits in that have a folder of their own: its seat there works in that folder (group-files.js),
      // so what it makes there (a workbench project) is there. [{ roomId, name, dir }].
      roomDirsOf: (botId) => Object.values(rt.state?.rooms ?? {})
        .filter(room => Array.isArray(room?.members) && room.members.includes(botId) && typeof room.workDir === 'string' && room.workDir !== '')
        .map(room => ({ roomId: room.id, name: room.name, dir: room.workDir })),
      registerToolGate: gate => rt.registerToolGate(gate),
      registerSkillGate: gate => rt.registerSkillGate(gate),
      // dsh-qiao-workbench (workbench design §16, a Bot makes a workbench): the groups a Session loaded, the user's own
      // words in this request, the host's card, and the one folder it may write (qiao/plugin-consent.js).
      toolGroupsOf: id => rt.toolGroupsOf?.(id) ?? [],
      ownRequestOf: id => (typeof rt.ownRequestOf === 'function' ? rt.ownRequestOf(id) : Promise.resolve({ light: false, colleague: false, own: [], request: '' })),
      judgeOwnWords: (id, request) => (typeof rt.judgeOwnWords === 'function' ? rt.judgeOwnWords(id, request) : Promise.resolve('unsure')),
      askHostCard: request => (typeof rt.askHostCard === 'function' ? rt.askHostCard(request) : Promise.resolve('unavailable')),
      allowWriteFolder: request => {
        if (typeof rt.allowWriteFolder !== 'function') throw new Error('this Qiao cannot give a Bot a folder to write')
        return rt.allowWriteFolder(request)
      },
      // Workbench suggestions (qiao/work-patterns.js, workbench spec §17): dsh-qiao-workbench gives the workbenches
      // the judge compares with, reads a Bot's suggestion for its banner and passes the user's answer back.
      setWorkbenchCatalog: fn => { rt.qiaoWorkbenchCatalog = typeof fn === 'function' ? fn : undefined },
      workbenchSuggestion: botId => (typeof rt.qiaoWbSuggestion === 'function' ? rt.qiaoWbSuggestion(botId) : null),
      answerWorkbenchSuggestion: (botId, answer) => (typeof rt.qiaoWbSuggestAnswer === 'function' ? rt.qiaoWbSuggestAnswer(botId, answer) : Promise.resolve(false)),
      // The folders a Session may write now (expired windows dropped): an undo checks no other chat still holds one.
      writeFoldersOf: id => (typeof rt.writeFoldersOf === 'function' ? rt.writeFoldersOf(id) : undefined),
      // dsh-qiao-desktop（lib/work-gate.js）：小巧最近做过、正在做的事，快捷输入认「昨天那个 PPT」用（qiao/recent-work.js）。
      recentWork: () => (typeof rt.qiaoRecentWork === 'function' ? rt.qiaoRecentWork() : Promise.resolve([])),
      // 同上：把话交进小巧的聊天、看做到哪了、答她问的、停下（qiao/quick-work.js）。
      get quickWork() { return rt.qiaoQuickWork },
      botNameOf: botId => rt.botOf?.(String(botId ?? ''))?.name ?? null,
      browserPlaceOf: id => rt.browserPlaceOf?.(id),
      chatKeyOf: id => {
        const roomId = rt.groupOwners?.get(id)?.roomId
        if (roomId !== undefined) return `room:${roomId}`
        const botId = rt.chatOwners?.get(id)
        return botId === undefined ? undefined : `bot:${botId}`
      },
      // dsh-qiao-account (settings「用量」): which Bot, group or the team's Agent each Session's credits go to,
      // the way the Bot team's usage tab reads them (usage.js): Map sessionId → { owner, name }, owner a Bot id,
      // `room:<id>` or `agent:<id>`.
      usageOwners: async () => (typeof rt.usageOwners === 'function' ? rt.usageOwners() : new Map()),
      // dsh-qiao-search (global search spec 2026-11-30): whose a Session is, the Bots' and groups'
      // memory, and the MCP servers (qiao/search-api.js).
      ...searchApi(rt),
    }
    if (!on) return () => { delete globalThis[MARK] }
    void ready().then(() => (copy === undefined ? undefined : moveTeamMemory()))
      .catch(error => rt.warn('ds-bot: the team memory was not moved: %s', error?.message ?? error))
    const timer = setInterval(() => {
      if (copy !== undefined) copy.at = 0
      void ready()
    }, REFRESH_MS)
    timer.unref?.()
    return () => {
      clearInterval(timer)
      delete globalThis[MARK]
    }
  }, 'ds-bot: user memory')

  rt.kbMemory = { enabled: () => on, ready, files, section, add, replace, merge, remove, localNames, keptHereNote, keptHereRefusal, tidyList, tidyAnswer }
}
