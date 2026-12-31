// A folder grant on Windows reaches the Bot's pwsh too (kb rule-packs design §19.3-10, §19.7 F9, §19.8).
//
// 远山: the spreadsheet member writes D:\PLC from pwsh (WPS COM scripts included). qiao/grants.js adds a granted
// folder to the Session's writable roots (dsh sandbox-policy registerWritableRoot), but on Windows those extra
// roots reach dsh's file tools only: a sandboxed process runs under dsh-sandbox-windows-acl's WRITE_RESTRICTED,
// Low-integrity token whose one write capability is the workspace write SID, workspaceWriteSid(<Session cwd>),
// so the pwsh write still met the 「升级权限」 card every time and the user gave up on members.
// Here, on Windows only and with the light framework on, the folder also gets a revocable ACE for that SID
// (the package's AclWriteGrant: the allow ACE, Low label and Everyone's DELETE_CHILD deny, as dsh does for a
// workspace) — never a standing one:
//  - added on a covered Bot's tool call, for that Session's cwd (the SID dsh's runner will carry);
//  - taken off once the grant is taken back, runs out, is dropped, or the light framework is off: on the
//    grants' change, every minute, and when Qiao starts (from the list of ACEs this computer added,
//    qiao-folder-acl.json beside the team, written before each ACE so a crash leaves none unknown);
//  - kept across a quit (the list stays; the next start checks each one against the grants again).
// One SID is one cwd, not one Bot: every Session in that folder (Bots sharing the team folder, a group's members)
// can write where it may. So the ACE is added only when every Bot working in that folder holds the grant and no
// group working there is shared with a colleague (its share list, or kept as shared once seen); otherwise the Bot's
// own chat gets one line saying why the shell still asks. Work a colleague starts takes the cwd's ACEs off before
// it runs. A damaged list is kept aside as .bad and, while it is there, no ACE is added. A failure (the ACL calls, no right to change that folder) throws nowhere: the card shows as
// before and the chat gets one line. Not on Windows: nothing here runs.
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { replaceFile } from '../src/host/files.js'
import { windowsAcl } from '../src/dsh/writable-root.js'
import { grantedFolders, normalPath, within } from './grants.js'
import { lightOn } from './rules.js'

export const ACL_FILE = 'qiao-folder-acl.json'
export const ACL_TICK_MS = 60_000
export const ACL_START_MS = 5_000
// After a failure, the same folder is tried again no sooner than this (each try may walk the whole tree).
export const ACL_RETRY_MS = 60 * 60_000

const clip = (text, max) => { const one = String(text ?? '').replace(/\s+/g, ' ').trim(); return one.length > max ? `${one.slice(0, max)}…` : one }

/**
 * Who else a write SID lets in, for a Session cwd `root`: the Bots whose Sessions work there (their own folder,
 * else the team folder, or a group's folder they are in) and whether a group working there is a colleague's too
 * (`colleagueIn(room)`: the install passes the group's share list and the groups kept as shared). Undefined when
 * the folder cannot be told apart. Pure.
 */
export function sharersOf(root, { bots = [], rooms = [], team, colleagueIn = room => (room.log ?? []).some(line => line?.by !== undefined) } = {}) {
  const at = normalPath(root)
  if (at === undefined) return undefined
  const folderOf = bot => normalPath(bot?.workDir ?? team)
  const ids = new Set(bots.filter(bot => typeof bot?.id === 'string' && folderOf(bot) === at).map(bot => bot.id))
  let colleague = false
  for (const room of rooms) {
    const members = Array.isArray(room?.members) ? room.members : []
    const here = typeof room?.workDir === 'string' ? normalPath(room.workDir) === at : members.some(id => folderOf(bots.find(bot => bot?.id === id)) === at)
    if (!here) continue
    if (typeof room.workDir === 'string') for (const id of members) ids.add(id)
    if (colleagueIn(room)) colleague = true
  }
  return { bots: [...ids], colleague }
}

/**
 * Whether the ACE for Session cwd `root` on `dir` may stand now: light on, the folder outside the cwd, every Bot
 * working there (`sharers`, plus `bots`: the one calling, or those it was added for) holding a grant for exactly
 * that folder, no colleague there; never a folder inside the cwd or holding it. { ok } or { ok: false, why: 'off' | 'inside' | 'unknown' | 'colleague' |
 * 'shared', missing }. Pure.
 */
export function aceVerdict({ root, dir, bots: callers = [] }, { grants, sharers, on = true, now = Date.now() }) {
  if (!on) return { ok: false, why: 'off' }
  const at = normalPath(dir)
  if (at === undefined || sharers === undefined || normalPath(root) === undefined) return { ok: false, why: 'unknown' }
  // Inside the cwd: writable already. Holding the cwd: revoking it would walk the workspace's own tree, and the grant
  // would reach far past the folder the user named.
  if (within(at, normalPath(root)) || within(normalPath(root), at)) return { ok: false, why: 'inside' }
  if (sharers.colleague) return { ok: false, why: 'colleague' }
  const bots = [...new Set([...callers, ...sharers.bots])]
  if (bots.length === 0) return { ok: false, why: 'unknown' }
  const missing = bots.filter(id => !grantedFolders(grants, id, now).some(one => normalPath(one) === at))
  return missing.length === 0 ? { ok: true } : { ok: false, why: 'shared', missing }
}

const keyOf = (sid, dir) => `${sid}|${normalPath(dir)}`


export function install(rt) {
  const { ctx } = rt
  const platform = () => rt.config?.platform ?? process.platform
  if (platform() !== 'win32') return
  const now = () => (rt.config?.now ?? Date.now)()
  const on = () => { try { return lightOn(rt.state) } catch { return false } }
  const file = () => join(rt.home, ACL_FILE)
  const english = () => { try { return /^English/.test(String(rt.uiLanguage?.() ?? '')) } catch { return false } }
  let loaded
  const acl = () => (loaded ??= Promise.resolve(rt.config?.folderAcl ?? windowsAcl()))
  // Live AclWriteGrant instances with their list entry, one per (SID, folder): dispose() takes that ACE off. Always
  // part of the list as read and as written, so one held survives a list set aside (.bad) and is checked like the rest.
  const held = new Map()
  const failed = new Map()
  const told = new Set()
  let chain = Promise.resolve()
  const serial = job => (chain = chain.then(job).catch(error => rt.warn?.('ds-bot: folder ACL: %s', error?.message ?? error)))

  // Groups a colleague was ever seen in (their share list, work they started), kept in the list file: a share that
  // reads empty for a moment (the remote plugin not up yet) does not open the folder.
  const shared = new Set()
  // The list file unreadable: kept aside as .bad (never written over with an empty list) and, while it is there,
  // no ACE is added (the card shows as before); the ones it named stay unknown until someone looks at it.
  const bad = () => `${file()}.bad`
  const broken = () => existsSync(bad())
  const readList = async () => {
    let text
    try { text = await readFile(file(), 'utf8') } catch (error) {
      if (error?.code === 'ENOENT') return withHeld([])
      throw error
    }
    let value
    try { value = JSON.parse(text) } catch { value = undefined }
    if (value === null || typeof value !== 'object' || !Array.isArray(value.entries)) {
      // Scope cut (review round 3): a damaged list takes every ACE this run holds off at once, then adds none while
      // the .bad file is there. Nothing then hangs on writing a new list (disk full, no right): no ACE is left that
      // only this process knew about. The ones the damaged list named stay unknown until someone looks at it.
      try { await rename(file(), broken() ? `${bad()}.${now()}` : bad()) } catch (error) { rt.warn?.('ds-bot: folder ACL list not set aside: %s', error?.message ?? error) }
      for (const [key, one] of [...held]) {
        held.delete(key)
        try { one.grant.dispose() } catch (error) { rt.warn?.('ds-bot: folder ACL on %s not taken off: %s', one.entry.dir, error?.message ?? error) }
      }
      rt.warn?.('ds-bot: folder ACL list unreadable, kept as %s; every held ACE taken off, none added until it is looked at', bad())
      try { await writeList([]) } catch (error) { rt.warn?.('ds-bot: folder ACL list not written: %s', error?.message ?? error) }
      return []
    }
    for (const id of Array.isArray(value.colleagueRooms) ? value.colleagueRooms : []) if (typeof id === 'string') shared.add(id)
    return withHeld(value.entries.filter(entry => typeof entry?.sid === 'string' && typeof entry.root === 'string' && typeof entry.dir === 'string'))
  }
  const withHeld = (entries) => {
    const keys = new Set(entries.map(entry => keyOf(entry.sid, entry.dir)))
    return [...entries, ...[...held].filter(([key]) => !keys.has(key)).map(([, one]) => one.entry)]
  }
  const writeList = async (entries) => {
    await mkdir(rt.home, { recursive: true })
    const temp = `${file()}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify({ entries: withHeld(entries), colleagueRooms: [...shared] }))
    await replaceFile(temp, file())
  }
  const listed = async (change) => { const entries = await readList(); const next = change(entries) ?? entries; await writeList(next); return next }
  const peopleIn = (roomId) => { try { return rt.qiaoRoomPeople?.(roomId) ?? [] } catch { return [] } }
  const colleagueIn = room => shared.has(room?.id) || peopleIn(room?.id).length > 0 || (room?.log ?? []).some(line => line?.by !== undefined)

  const team = () => { try { return ctx.workspaceRegistry?.get?.(rt.state?.workspaceId)?.path } catch { return undefined } }
  const sharers = root => sharersOf(root, { bots: Object.values(rt.state?.bots ?? {}), rooms: Object.values(rt.state?.rooms ?? {}), team: team(), colleagueIn })
  const names = ids => ids.map(id => rt.state?.bots?.[id]?.name ?? id)
  const tell = async (botId, kind, dir, line) => {
    const key = `${botId}|${kind}|${normalPath(dir)}`
    if (told.has(key)) return
    told.add(key)
    try { await rt.qiaoHostLine?.(rt.chatOf?.(botId), { reason: 'grant', botId, text: english() ? line.en : line.zh }) } catch (error) { rt.warn?.('ds-bot: folder ACL note not shown: %s', error?.message ?? error) }
  }

  // Take one ACE off: the live instance, else (one from before a restart) a fresh one granting and revoking it.
  const revoke = async (entry) => {
    const key = keyOf(entry.sid, entry.dir)
    const live = held.get(key)
    if (live !== undefined) {
      held.delete(key)
      live.grant.dispose()
    } else if (existsSync(entry.dir)) {
      const grant = (await acl()).create(entry.sid)
      try { grant.add(entry.dir) } finally { grant.dispose() }
    }
    await listed(entries => entries.filter(one => keyOf(one.sid, one.dir) !== key))
  }
  // Put one ACE on (idempotent: one standing already is only read), listed first.
  const add = async (entry) => {
    const key = keyOf(entry.sid, entry.dir)
    await listed(entries => (entries.some(one => keyOf(one.sid, one.dir) === key) ? entries : [...entries, { ...entry, at: now() }]))
    let grant
    try {
      grant = (await acl()).create(entry.sid)
      grant.add(entry.dir)
      held.set(key, { grant, entry: { sid: entry.sid, root: entry.root, dir: entry.dir, bots: entry.bots, at: entry.at ?? now() } })
      failed.delete(key)
      return undefined
    } catch (error) {
      failed.set(key, now())
      let gone = grant === undefined
      if (grant !== undefined) { try { grant.dispose(); gone = true } catch { /* still listed: taken off on a later check */ } }
      if (gone) await listed(entries => entries.filter(one => keyOf(one.sid, one.dir) !== key))
      rt.warn?.('ds-bot: folder ACL on %s not added: %s', entry.dir, error?.message ?? error)
      return error
    }
  }

  /** Every ACE listed or held against the grants now: kept ones put back if missing, the rest taken off. */
  const checkNow = async () => {
    const entries = await readList()
    if (entries.length === 0 && held.size === 0) return
    const grants = await rt.qiaoGrants?.() ?? []
    for (const entry of entries) {
      const verdict = aceVerdict({ root: entry.root, dir: entry.dir, bots: Array.isArray(entry.bots) ? entry.bots : [] }, { grants, sharers: sharers(entry.root), on: on(), now: now() })
      try {
        if (!verdict.ok) await revoke(entry)
        else if (!held.has(keyOf(entry.sid, entry.dir)) && !broken()) await add(entry)
      } catch (error) {
        rt.warn?.('ds-bot: folder ACL on %s not taken off: %s', entry.dir, error?.message ?? error)
      }
    }
  }
  const check = () => serial(checkNow)
  // Every ACE on this cwd's SID, off now (a colleague's work is about to run in it).
  const revokeRoot = async (root) => {
    const at = normalPath(root)
    for (const entry of await readList()) {
      if (normalPath(entry.root) !== at) continue
      try { await revoke(entry) } catch (error) { rt.warn?.('ds-bot: folder ACL on %s not taken off: %s', entry.dir, error?.message ?? error) }
    }
  }

  /**
   * qiao/grants.js, before each Bot tool call (awaited: the call runs after): the Session's cwd SID on each folder
   * granted to it. Light off: every ACE off first. Work a colleague started, or a seat in a group shared with one:
   * every ACE on this cwd off first, before the call goes on.
   */
  const session = (agentSession, botId, dirs, { roomId, colleague = false } = {}) => serial(async () => {
    if (!on()) { await checkNow(); return }
    const policy = ctx.get?.('sandboxPolicy')
    const root = policy?.resolve?.({ session: agentSession })?.workspaceRoot
    if (typeof root !== 'string') return
    if (colleague || (roomId !== undefined && colleagueIn(rt.roomOf?.(roomId) ?? { id: roomId }))) {
      if (roomId !== undefined && !shared.has(roomId)) { shared.add(roomId); await listed(entries => entries) }
      await revokeRoot(root)
      return
    }
    if (dirs.length === 0) return
    if (broken()) {
      await tell(botId, 'broken', bad(), {
        zh: `本机记录命令行写权限的清单坏了（已另存为 ${bad()}），先不放开：pwsh、WPS 脚本写授权的文件夹会照常弹「升级权限」。`,
        en: `This computer's list of shell write permissions is damaged (kept as ${bad()}), so nothing is opened: pwsh and WPS scripts writing granted folders still ask.`,
      })
      return
    }
    const grants = await rt.qiaoGrants?.() ?? []
    const who = sharers(root)
    let sid
    for (const dir of dirs) {
      const verdict = aceVerdict({ root, dir, bots: [botId] }, { grants, sharers: who, on: on(), now: now() })
      if (!verdict.ok) {
        if (verdict.why === 'shared') {
          const others = names(verdict.missing.filter(id => id !== botId))
          await tell(botId, 'shared', dir, {
            zh: `${dir} 的授权在命令行里还不生效：${others.join('、')}也在 ${root} 里工作，没有一起授权，所以 pwsh、WPS 脚本写这里仍会弹「升级权限」。要放开，请把这个文件夹也授权给他们，或者给这个助手单独的工作文件夹。`,
            en: `The grant for ${dir} does not reach the shell yet: ${others.join(', ')} also work in ${root} without it, so pwsh and WPS scripts writing there still ask. Grant the folder to them too, or give this Bot a folder of its own.`,
          })
        } else if (verdict.why === 'colleague') {
          await tell(botId, 'colleague', dir, {
            zh: `${dir} 的授权在命令行里不生效：同事也在用 ${root} 里的群，pwsh、WPS 脚本写这里仍会弹「升级权限」。`,
            en: `The grant for ${dir} does not reach the shell: a colleague works in a group in ${root}, so pwsh and WPS scripts writing there still ask.`,
          })
        }
        continue
      }
      sid ??= (await acl()).sidOf(root)
      const key = keyOf(sid, dir)
      if (held.has(key) || now() - (failed.get(key) ?? -Infinity) < ACL_RETRY_MS) continue
      const error = await add({ sid, root, dir, bots: [...new Set([botId, ...who.bots])] })
      if (error !== undefined) {
        await tell(botId, 'failed', dir, {
          zh: `没能让 pwsh 也能写 ${dir}（改不了这个文件夹的权限：${clip(error?.message ?? error, 80)}），命令行写这里会照常弹「升级权限」。`,
          en: `Could not let pwsh write ${dir} too (its permissions could not be changed: ${clip(error?.message ?? error, 80)}); the shell writing there still asks.`,
        })
      }
    }
  })

  rt.qiaoFolderAcl = { session, check }
  // Once at install (after the other modules: setImmediate), then on the timers.
  setImmediate(() => void check())
  ctx.effect?.(() => {
    const start = setTimeout(() => void check(), rt.config?.folderAclStartMs ?? ACL_START_MS)
    const tick = setInterval(() => void check(), rt.config?.folderAclTickMs ?? ACL_TICK_MS)
    start.unref?.()
    tick.unref?.()
    // On quit the ACEs stay listed (not taken off): the next start checks each against the grants again.
    return () => { clearTimeout(start); clearInterval(tick) }
  }, 'qiao: folder grants for Windows processes')
}
