// A Bot's own question card (ask_user) in the user's words (lab 12-16, 1214 flash).
//
// The user said no on a 「升级权限」 card (the Bot wanted to read a library outside its folder); the Bot then put up its
// own question 「生成 xlsx 需要本机已有的 xlsx 库（只读），但沙箱不让读；刚才的提升权限被拒了。可以允许我一次性读取该库来生成
// 表格吗？」, and on the answer asked dsh's card again: the same thing asked three times, in words the user does not
// use. dsh already tells the Bot "stop and explain instead of working around it"; the Bot did not. So the host holds
// the question, as it holds a delete (framework over prompts):
//  - a question in the machinery's words (sandbox, escalation, permission modes) goes back to the Bot to say in
//    everyday words: the user decides on what happens to their files, not on how the sandbox works;
//  - right after the user said no on a 「升级权限」 card, a question that asks again to be allowed goes back to the Bot:
//    the work goes on another way, or the Bot says plainly what it could not do. Once the user has written since, a
//    question is theirs to get again.
// Questions only: the Bot's text replies are not checked (they may quote the user, a file or a log).

// Words only the sandbox uses (review 12-16: not 「完全访问权限」 / full access / escalate, which a sharing or business
// question uses too, nor a bare "sandbox" that may be a folder's name).
export const JARGON = /沙箱|sandbox (?:mode|permission)|提升权限|升级权限|权限模式|danger-full-access|workspace-write|read-only mode/i
// Asking to be allowed: 允许 / 授权 / 权限 / 同意…读取|写入|访问, or "allow / permission".
const ASKS_LEAVE = /允许|授权|权限|批准|同意我|放行|allow|permission|grant/i
const ESCALATION = /^escalate sandbox to /
export const REFUSED_MS = 10 * 60_000

const textOf = (args) => {
  const parts = [args?.question, args?.detail, ...(Array.isArray(args?.options) ? args.options.flatMap(one => [one?.label, one?.description]) : [])]
  return parts.filter(part => typeof part === 'string').join('\n')
}

/** Why a question card goes back to the Bot, or undefined. `refusedAt`: when the user last said no to a 「升级权限」 with no words since. Pure. */
export function askHeld(args, { refused = false } = {}) {
  const text = textOf(args)
  if (text === '') return undefined
  if (refused && ASKS_LEAVE.test(text)) {
    return 'Not shown: the user just said no on the permission card for this. Do not ask them again to allow it, in a question or another call. Do the work another way that needs no permission; if there is none, tell the user in one or two plain sentences what you could not do and why, and stop there.'
  }
  if (JARGON.test(text)) {
    return 'Not shown: the question uses words of the machinery (sandbox, escalation, permission modes) the user does not use. Ask again in everyday words: what will happen to which of their files or folders, and what each answer does. Or, if the work can go on another way, go on without asking.'
  }
  return undefined
}

// Look before asking (lab 12-16 edu-phone-question, bk-k23): asked what next Wednesday's class is, the Bot searched the
// calendar, the knowledge base and its memory, then asked the user where the timetable is: it sat in the workspace's
// 「教务」 folder, never looked at. A question card from a Bot that has not looked at the workspace since the user last
// wrote, while the workspace holds files, goes back once with how to look; asked again, it goes out.
export const LOOK_TOOLS = new Set(['read', 'glob', 'grep', 'bash', 'pwsh', 'list_dir', 'read_image', 'office', 'document_read', 'terminal_open', 'terminal_send'])
export const LOOK_FIRST = 'Not shown yet: you have not looked in the workspace since the user last wrote, and it holds their files. If the answer may be there (a list, a table, a timetable, a note, a contact), look first with glob, grep and read, and ask only what the files do not answer. If it cannot be in their files, ask again as it is.'

export function install(rt) {
  const { ctx } = rt
  const now = () => (rt.config?.now ?? Date.now)()
  // Session → when it last looked at files; session → the user's words time a question already went back for.
  const looked = new Map()
  const bounced = new Map()
  const bound = (map) => { if (map.size > 500) map.delete(map.keys().next().value) }
  const lastSaid = async (sid) => {
    let items = []
    try { items = (await rt.qiaoTaskSaid?.(sid, { times: true })) ?? [] } catch { items = [] }
    return items.reduce((last, item) => Math.max(last, Number(item?.at) || 0), 0)
  }
  // The workspace holds the user's files: an entry that is not hidden. Unknown: no.
  const holdsFiles = async (exec) => {
    try {
      const folder = rt.sessionFolder?.(exec.agent?.session ?? exec.agent)
      if (typeof folder !== 'string' || folder === '') return false
      const { readdir } = await import('node:fs/promises')
      return (await readdir(folder)).some(name => !name.startsWith('.'))
    } catch { return false }
  }
  const lookFirst = async (exec, sid) => {
    const said = await lastSaid(sid)
    if ((looked.get(sid) ?? -1) >= said) return undefined
    if (bounced.get(sid) === said) return undefined
    if (!await holdsFiles(exec)) return undefined
    bounced.set(sid, said)
    bound(bounced)
    return LOOK_FIRST
  }
  // Session → when the user said no on a 「升级权限」 card there.
  const refused = new Map()

  ctx.on('approval/request', async (request, next) => {
    const outcome = await next()
    try {
      const sid = request?.agent?.session?.id ?? request?.agent?.id
      if (sid !== undefined && ESCALATION.test(String(request?.reason ?? ''))) {
        if (outcome === 'rejected') refused.set(sid, now())
        else if (outcome === 'allowed-once' || outcome === 'allowed-request') refused.delete(sid)
        if (refused.size > 500) refused.delete(refused.keys().next().value)
      }
    } catch { /* the card's answer stands */ }
    return outcome
  }, { prepend: true })

  const stillRefused = async (sid) => {
    const at = refused.get(sid)
    if (at === undefined) return false
    if (now() - at > REFUSED_MS) { refused.delete(sid); return false }
    // The user wrote since (their own words, not a click on a card): a question may go to them again.
    let since = false
    try { since = ((await rt.qiaoTaskSaid?.(sid, { times: true })) ?? []).some(item => typeof item?.own === 'string' && item.own !== '' && Number(item.at) > at) } catch { since = false }
    if (since) refused.delete(sid)
    return !since
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const sid = exec?.agent?.session?.id ?? exec?.agent?.id
      if (sid !== undefined && LOOK_TOOLS.has(exec?.name)) { looked.delete(sid); looked.set(sid, now()); bound(looked) }
      if (exec?.name === 'ask_user') {
        if (sid !== undefined && rt.isBotSession?.(sid) !== false) {
          const reason = askHeld(exec.arguments, { refused: await stillRefused(sid) }) ?? await lookFirst(exec, sid)
          if (reason !== undefined) {
            return { kind: 'deny', reason }
          }
        }
      }
    } catch { /* the question goes out */ }
    return next()
  })
}
