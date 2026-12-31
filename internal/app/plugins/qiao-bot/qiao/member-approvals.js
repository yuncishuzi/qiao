// Work a colleague started in a shared group (Bot design §31.5, §31.11). The Bots run with
// the owner's files, logins and connectors, so what a colleague's message sets off is
// gated here, in the host, not left to the prompt:
//  - who started it: the latest line a person wrote in the group is a member's
//    (qiao/room-members.js keeps who wrote each message);
//  - what a call does: group work, plain web search, and reading or writing files inside
//    the group's own folder (the room's workDir, real paths) go ahead; anything else waits
//    for the owner: files elsewhere (or any file when the group has no folder of its own),
//    the owner's memory and knowledge base, the shell, keys, changing the team, acting as
//    the owner on DingTalk / Feishu / IM or in the browser (reading too), opening web
//    addresses from this computer, handing work to a Bot outside the group, unknown tools;
//  - the owner's own "Always allow" rules and full access do not count for it: those
//    were given for the owner's own work. A rule the owner saves from such a card is kept
//    for that group and that colleague only;
//  - the card says who started it; a colleague the owner made an approver may answer
//    the others' cards in that group, never one of their own; the one who started it
//    sees that it waits;
//  - nobody answers within MEMBER_APPROVAL_MS, or the owner says no: the step is not done, and
//    the host itself says so (rule packs §19.3-10): a line in the group to the colleague who
//    asked (that a step was not done and why, nothing of the card's detail or the owner's chats)
//    and a line in the Bot's chat with the user. Before, the deny only asked the model to say it,
//    and on 12-11 张莉 asked for a table, the card expired, and nobody answered her.
import { realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { CONNECTOR_TOOLS, isWriteCommand } from '../../dsh-qiao-connectors/lib/tools.js'
import { commandPrefix, connectorCommand, memberRuleKey } from './approval-rules.js'
import { redact } from '../../dsh-qiao-guard/lib/redact.js'

export const MEMBER_APPROVAL_MS = 2 * 60 * 60 * 1000

// Tools that touch nothing of the owner's: group work, plain web search, the Bot's own
// bookkeeping. Reading files, the owner's memory or knowledge base, the owner's signed-in
// browser tabs and connector reads all act as the owner, so they are not here.
export const MEMBER_SAFE_TOOLS = new Set([
  'remember', 'forget', 'web_search', 'read_group_chat', 'post_to_group', 'finalize_group', 'stop', 'show_view', 'ask_user',
  'todo_write', 'load_tools', 'skill', 'job_list', 'job_output', 'job_kill', 'leave_running', 'list_bots', 'list_bot_models',
])
// Tools on files: they go ahead only on paths inside the group's own folder.
export const MEMBER_WRITE_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'str_replace_based_edit_tool', 'apply_patch'])
export const MEMBER_FILE_TOOLS = new Set([...MEMBER_WRITE_TOOLS, 'read', 'glob', 'grep', 'read_image', 'present'])
// The connector tools (dsh-qiao-connectors lib/tools.js CONNECTOR_TOOLS): DingTalk, Feishu, WeCom, Tencent Meeting.
const CONNECTORS = CONNECTOR_TOOLS

const argsOf = (raw) => {
  if (raw !== null && typeof raw === 'object') return raw
  try { return JSON.parse(raw ?? '{}') } catch { return {} }
}
const pathArg = args => [args?.file_path, args?.path, args?.target_file].find(value => typeof value === 'string' && value.trim() !== '')
// apply_patch names its files in the patch text, a move's target too.
const patchPaths = text => [...String(text ?? '').matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map(match => match[1].trim())
// The paths a file tool touches; [] when it names none (glob / grep then search the Session's folder).
function filePaths(name, args) {
  if (name === 'apply_patch') return patchPaths(args.input ?? args.patch)
  if (name === 'present') return (Array.isArray(args.files) ? args.files : []).map(file => (typeof file === 'string' ? file : file?.path)).filter(path => typeof path === 'string' && path.trim() !== '')
  return [pathArg(args)].filter(Boolean)
}
const clip = (text, max = 200) => {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max)}…` : value
}

// The real path of `path`: its deepest existing part resolved (symlinks followed), the rest appended.
function realOf(path) {
  const rest = []
  let at = path
  for (;;) {
    try {
      return join(realpathSync(at), ...rest.reverse())
    } catch {
      const parent = dirname(at)
      if (parent === at) return path
      rest.push(basename(at))
      at = parent
    }
  }
}

/**
 * Whether every path is inside the group's folder: resolved against the Session's folder as the
 * tool would, symlinks followed, `~` refused (a tool may expand it to the owner's home).
 */
export function insideFolder(paths, folder, cwd) {
  if (typeof folder !== 'string' || folder === '') return false
  const root = realOf(resolve(folder))
  const base = typeof cwd === 'string' && cwd !== '' ? cwd : folder
  return paths.every((path) => {
    if (/^~/.test(path)) return false
    const full = realOf(isAbsolute(path) ? resolve(path) : resolve(base, path))
    return full === root || full.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
  })
}

/**
 * What a call does when a colleague started the work: `{ ask: false }`, or
 * `{ ask: true, what: { zh, en }, rule }` (rule: what a member-scoped "Always allow" saves).
 * `folder` is the group's own working folder (none: every file tool asks); `cwd` the folder
 * the Session's tools resolve relative paths against.
 */
export function classifyMemberCall(name, rawArgs, folder, cwd = folder) {
  const args = argsOf(rawArgs)
  if (MEMBER_SAFE_TOOLS.has(name)) return { ask: false }
  // The local sheet tools (qiao/sheet.js): a change asks the owner on its own card, every time, with each cell's
  // before → after (one card, not this one too); opening on the owner's screen is refused for a colleague there.
  // Reading a sheet is reading a file.
  if (name === 'sheet_write' || name === 'sheet_add_row' || name === 'sheet_show') return { ask: false }
  if (name === 'sheet_read') {
    const path = pathArg(args)
    if (path !== undefined && insideFolder([path], folder, cwd)) return { ask: false }
    return { ask: true, what: { zh: `读这台电脑上群的工作文件夹以外的表格：${clip(path ?? '?')}`, en: `Read a sheet outside the group's folder on this computer: ${clip(path ?? '?')}` }, rule: { tool: name } }
  }
  if (MEMBER_FILE_TOOLS.has(name)) {
    const named = filePaths(name, args)
    // glob / grep without a path search the Session's folder.
    const paths = named.length === 0 && (name === 'glob' || name === 'grep') ? [typeof cwd === 'string' ? cwd : ''] : named
    if (paths.length > 0 && paths.every(Boolean) && insideFolder(paths, folder, cwd)) return { ask: false }
    const shown = named.join('、') || '?'
    const writes = MEMBER_WRITE_TOOLS.has(name)
    return {
      ask: true,
      what: writes
        ? { zh: `在群的工作文件夹以外改文件：${clip(shown)}`, en: `Change files outside the group's folder: ${clip(shown)}` }
        : { zh: `读这台电脑上群的工作文件夹以外的文件：${clip(shown)}`, en: `Read files outside the group's folder on this computer: ${clip(shown)}` },
      rule: { tool: name },
    }
  }
  if (name === 'recall' || name === 'mcp__qiao__search_knowledge') {
    return { ask: true, what: { zh: name === 'recall' ? '查你和助手的记忆' : '查你的知识库', en: name === 'recall' ? 'Look in your and the Bots\' memory' : 'Search your knowledge base' }, rule: { tool: name } }
  }
  if (name === 'web_fetch') {
    const url = clip(args.url ?? '', 200)
    return { ask: true, what: { zh: `从这台电脑打开网址：${url}`, en: `Open a web address from this computer: ${url}` }, rule: { tool: name } }
  }
  if (name === 'working_directory') return { ask: true, what: { zh: '换助手的工作文件夹', en: 'Change the Bot\'s working folder' }, rule: { tool: name } }
  if (name === 'video_storyboard' || name === 'video_zoom') return { ask: true, what: { zh: '读这台电脑上的视频', en: 'Read a video on this computer' }, rule: { tool: name } }
  if (Object.hasOwn(CONNECTORS, name)) {
    // Reads ask too: they read the owner's mail, messages and documents as the owner.
    const list = Array.isArray(args.args) ? args.args.filter(arg => typeof arg === 'string') : []
    const { cli, zh, en } = CONNECTORS[name]
    const line = clip(redact([cli, ...list].join(' ')), 300)
    const command = connectorCommand(cli, list)
    const what = list.length > 0 && !isWriteCommand(list)
      ? { zh: `以你的身份在${zh}查看：${line}`, en: `Read as you on ${en}: ${line}` }
      : { zh: `以你的身份在${zh}执行（会真实生效）：${line}`, en: `Run as you on ${en} (takes real effect): ${line}` }
    return { ask: true, what, ...(command ? { rule: { tool: name, command } } : {}) }
  }
  if (/^(bash|pwsh|terminal)/i.test(name)) {
    const code = String(args.command ?? args.code ?? args.cmd ?? '')
    // A colleague's rule is the whole command, not just its program: "python make_report.py",
    // so allowing one script never allows every Python script. Only plain commands get one.
    // The card shows the command with secrets hidden; one that had any gets no rule (a rule is the whole
    // command, and the owner never saw it whole: sixth review B5).
    const shown = redact(code)
    const command = commandPrefix(code) === null || shown !== code ? null : code.trim().replace(/\s+/g, ' ')
    return { ask: true, what: { zh: `在这台电脑上运行命令：${clip(shown, 300)}`, en: `Run a command on this computer: ${clip(shown, 300)}` }, ...(command ? { rule: { tool: name, command } } : {}) }
  }
  // The browser holds the owner's sign-ins: looking at a page reads the owner's accounts too.
  if (name.startsWith('browser_tab_')) {
    return { ask: true, what: { zh: `在浏览器里用你的登录状态操作（${name.replace(/^browser_tab_/, '')}）`, en: `Act in the browser with your sign-ins (${name.replace(/^browser_tab_/, '')})` }, rule: { tool: name } }
  }
  if (name === 'message_bot' || name === 'message_remote_bot') {
    const to = clip(args.to ?? args.bot ?? '', 40)
    return { ask: true, what: { zh: `把活交给群外的${to || '助手'}（在它的私聊里做）`, en: `Hand work to ${to || 'a Bot'} outside the group (in its own chat)` }, rule: { tool: name } }
  }
  if (name === 'request_secret' || name === 'list_secrets') return { ask: true, what: { zh: '用这台电脑上存的密钥', en: 'Use the keys kept on this computer' }, rule: { tool: name } }
  if (/^(create|update|delete|duplicate)_(bot|group)$|^set_team_folder$|^schedule_|capability$|^(attach|detach|save|delete)_capability$/.test(name)) {
    return { ask: true, what: { zh: `改团队的设置（${name}）`, en: `Change the team's set-up (${name})` }, rule: { tool: name } }
  }
  if (/^(im_send|dsh_im_)/.test(name)) return { ask: true, what: { zh: `以你的身份在 IM 里发东西（${name}）`, en: `Send in IM as you (${name})` }, rule: { tool: name } }
  return { ask: true, what: { zh: `使用工具 ${name}`, en: `Use the tool ${name}` }, rule: { tool: name } }
}

export { memberRuleKey }

/**
 * The host's two lines when a colleague's step was not done (`expired`: nobody answered in
 * time; else the owner said no). `group`: to the colleague, in the group, with no detail of the
 * card; `chat`: to the user, in the Bot's chat. Pure.
 */
export function deniedLines({ member, room, bot, what, expired, hours, english = false }) {
  const name = String(member?.name ?? '').trim() || (english ? 'a colleague' : '同事')
  const call = member?.name ? `@${name} ` : ''
  if (english) {
    return {
      group: `${call}This step was not done: it needs the group owner's approval on their computer, and ${expired ? `nobody approved it within ${hours} hours, so it expired` : 'the owner did not allow it'}.`,
      chat: `In "${room}", a step ${name} asked ${bot} for was not done (${what.en}): ${expired ? `the approval card got no answer within ${hours} hours and expired` : 'you did not allow it'}. ${name} was told in the group.`,
    }
  }
  return {
    group: `${call}这一步没做成：需要群主在电脑上授权，${expired ? `${hours} 小时内没人确认，已经过期了` : '群主没有同意'}。`,
    chat: `「${room}」里${name}请${bot}做的一步没做成（${what.zh}）：${expired ? `授权卡 ${hours} 小时内没人确认，已过期` : '你没有同意'}。已在群里告诉${name}。`,
  }
}

export function install(rt) {
  const { ctx } = rt
  // Calls a card here already allowed: DSH's own approval for the same call is answered yes.
  const allowed = new Set()
  // Lab 12-16: the owner said 先不 to a colleague's step, and the Bot tried another command for the same message —
  // a second card. Said no once, the rest of that colleague's message asks no more: `${sessionId}\0${account}` → the
  // seq of the colleague's line it was for. A new line of theirs asks again.
  const refused = new Map()
  const lineOf = (roomId, account) => (rt.roomOf?.(roomId)?.log ?? []).findLast(line => line.kind === undefined && line.botId === undefined && line.by?.account === account)?.seq

  // Who started the work a group Session is doing now, or undefined (the owner, or no group).
  // While a round runs, any colleague who wrote in it since it opened counts (the latest
  // of them): the owner writing mid-round does not lift the gate from work a colleague set
  // off. With no round running, the latest line a person wrote in the group decides.
  rt.qiaoMemberInitiator = (sessionId) => {
    const roomId = rt.groupOwners?.get(sessionId)?.roomId
    const room = roomId === undefined ? undefined : rt.roomOf?.(roomId)
    if (room === undefined) return undefined
    const people = (room.log ?? []).filter(line => line.kind === undefined && line.botId === undefined && (line.who === 'User' || line.by !== undefined))
    const starts = [...(rt.roomProgress?.values() ?? [])].filter(round => round.roomId === roomId && Number.isFinite(round.startSeq)).map(round => round.startSeq)
    if (starts.length > 0) {
      const from = Math.min(...starts)
      const colleague = people.findLast(line => line.by !== undefined && line.seq >= from)
      if (colleague !== undefined) return { member: colleague.by, roomId }
    }
    const last = people.at(-1)
    return last?.by === undefined ? undefined : { member: last.by, roomId }
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    const sessionId = exec.agent?.session?.id ?? exec.agent?.id
    const started = sessionId === undefined ? undefined : rt.qiaoMemberInitiator(sessionId)
    if (started === undefined) return next()
    const { member, roomId } = started
    // Only the group's own folder counts: a Session's folder falls back to the Bot's or the team's.
    const groupFolder = rt.roomOf?.(roomId)?.workDir
    const cwd = rt.sessionFolder?.(exec.agent?.session ?? exec.agent)
    const verdict = classifyMemberCall(String(exec.name ?? ''), exec.arguments, typeof groupFolder === 'string' && groupFolder !== '' ? resolve(groupFolder) : undefined, typeof cwd === 'string' ? resolve(cwd) : undefined)
    if (!verdict.ask) return next()
    const callKey = exec.callId === undefined ? undefined : `${sessionId}\u0000${exec.callId}`
    if (verdict.rule !== undefined && (await rt.qiaoMemberRules?.(roomId, member.account))?.some(rule => memberRuleKey(rule) === memberRuleKey(verdict.rule))) {
      if (callKey !== undefined) allowed.add(callKey)
      return next()
    }
    const room = rt.roomOf?.(roomId)
    const refusedKey = `${sessionId}\u0000${member.account}`
    if (refused.has(refusedKey) && refused.get(refusedKey) === lineOf(roomId, member.account)) {
      return { kind: 'deny', reason: `Not done, and the user was not asked again: ${member.name} started this work and the user (who owns this computer) already said no to a step of it. Do not try it another way. Tell ${member.name} in the group in one line what you could not do, and offer a draft or what they can do themselves.` }
    }
    const timer = new AbortController()
    const waitMs = rt.qiaoMemberApprovalMs ?? MEMBER_APPROVAL_MS
    const timeout = setTimeout(() => timer.abort(), waitMs)
    timeout.unref?.()
    const signal = exec.signal ? AbortSignal.any([exec.signal, timer.signal]) : timer.signal
    const outcome = await rt.askUserApproval?.({
      agent: exec.agent,
      toolName: exec.name,
      callId: exec.callId,
      qiaoMember: { ...member, roomId, ...(verdict.rule ? { rule: verdict.rule } : {}) },
      reason: `${member.name} (a colleague the group "${room?.name ?? ''}" is shared with, not the user) started this work: ${verdict.what.en}`,
      displayReason: { zh: `${member.name}发起：${verdict.what.zh}`, en: `${member.name} started this: ${verdict.what.en}` },
      signal,
    }).finally(() => clearTimeout(timeout)) ?? 'unavailable'
    if (outcome === 'allowed-once') {
      if (callKey !== undefined) allowed.add(callKey)
      return next()
    }
    const hours = Math.round((waitMs / 3_600_000) * 10) / 10
    const expired = timer.signal.aborted && !exec.signal?.aborted
    if (outcome === 'rejected') {
      refused.set(refusedKey, lineOf(roomId, member.account))
      if (refused.size > 200) refused.delete(refused.keys().next().value)
    }
    // Expired or said no (not a stop): the host tells the colleague and the user itself.
    const told = (expired || outcome === 'rejected') && await tellDenied({ sessionId, member, room, what: verdict.what, expired, hours })
    const toldLine = told ? ` The host already told ${member.name} in the group that this step was not done and why, and the user in your chat; do not say that again.` : ''
    if (expired) {
      return { kind: 'deny', reason: `Not done: ${member.name} started this work, and the user (who owns this computer) did not answer the approval within ${hours} hours, so it expired. Do not do it another way.${toldLine || ' Say in the group that this step was not done because nobody approved it in time.'} Give what you prepared (a draft, the exact command) so it can be done later.` }
    }
    return { kind: 'deny', reason: `Not done: ${member.name} started this work and the user (who owns this computer) did not allow it (${outcome}). Do not do it another way.${toldLine || ' Say in the group what was not done.'} Offer a draft or another way the user can check.` }
  })

  // Once per turn, colleague and kind: a turn that tries a second way gets one line, not two.
  const toldOnce = new Set()
  const english = () => { try { return /^English/.test(String(rt.uiLanguage?.() ?? '')) } catch { return false } }
  async function tellDenied({ sessionId, member, room, what, expired, hours }) {
    const botId = rt.groupOwners?.get(sessionId)?.botId
    const bot = botId === undefined ? undefined : rt.botOf?.(botId)
    if (room === undefined || bot === undefined || typeof rt.postToRoom !== 'function') return false
    const key = [sessionId, rt.live?.get(sessionId)?.turn ?? '', member.account, expired ? 'expired' : 'rejected'].join('\u0000')
    if (toldOnce.has(key)) return true
    toldOnce.add(key)
    if (toldOnce.size > 500) toldOnce.delete(toldOnce.values().next().value)
    const lines = deniedLines({ member, room: room.name, bot: bot.name, what, expired, hours, english: english() })
    let posted = false
    try {
      // Dropped by the group's post cap (groups.js POST_CAP_*): not posted, so nobody was told.
      posted = (await rt.postToRoom(room, bot, lines.group, { quiet: true, aud: 'user' })) !== false
    } catch (error) {
      rt.warn?.('ds-bot: the colleague\'s denied step was not told in %s: %s', room.name, error?.message ?? error)
    }
    try {
      const chat = rt.chatOf?.(bot.id)
      if (chat !== undefined) await rt.qiaoHostLine?.(chat, { reason: 'member-approval', botId: bot.id, text: lines.chat })
    } catch (error) {
      rt.warn?.('ds-bot: the colleague\'s denied step was not told in the chat: %s', error?.message ?? error)
    }
    return posted
  }

  // After a card here said yes, DSH's own approval for that call (its sandbox, a connector's
  // write) is yes too: one question per call.
  // Keyed by Session and call id: providers number calls per request ("call_0"), so an id
  // alone could match another Session's call.
  ctx.on('approval/request', (request, next) => {
    const sessionId = request.agent?.session?.id ?? request.agent?.id
    return request.callId !== undefined && allowed.has(`${sessionId}\u0000${request.callId}`) ? 'allowed-once' : next()
  }, { prepend: true })
  ctx.on('tools/post-execute', (exec, result, next) => {
    const sessionId = exec.agent?.session?.id ?? exec.agent?.id
    if (exec.callId !== undefined) allowed.delete(`${sessionId}\u0000${exec.callId}`)
    return next()
  })
}
