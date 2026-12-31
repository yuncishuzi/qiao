// A Bot edits its groups' files from its own chat without asking. A group's folder is
// where its members work there, and a member's own chat works in its own folder, which
// the sandbox keeps it to. In the bot lab (2026-11-02) the user told a member in its own
// chat to change one line of a file the group had written; the member had to ask for full
// access to the whole computer to do it, and the user got an approval card for a one-line
// edit of their own project. Projects in other assistants (ChatGPT, Claude) let every
// chat of the project write its files.
//
// The write and edit tools' request to leave the sandbox is allowed when the file is in
// the folder of a group the Bot is a member of (the user gave the group that folder). A
// shell command still asks: it can do anything, anywhere. Group Sessions already work
// in that folder and do not ask.
import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, resolve, sep } from 'node:path'
import { redact } from '../../dsh-qiao-guard/lib/redact.js'

export const FILE_TOOLS = new Set(['write', 'edit'])
const ESCALATION = /^escalate sandbox to [\w-]+:/

const within = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
// The real path of a file that may not exist yet: its nearest existing folder's.
async function realOf(path) {
  let at = path
  const rest = []
  for (;;) {
    try {
      return resolve(await realpath(at), ...rest.reverse())
    } catch {
      const up = dirname(at)
      if (up === at) return path
      rest.push(at.slice(up.length + 1))
      at = up
    }
  }
}

export function install(rt) {
  const { ctx } = rt

  // The group folders `path` lies in, for the Bot whose own chat `sessionId` is.
  rt.qiaoGroupFolderOf = async (sessionId, path) => {
    const botId = rt.chatOwners?.get(sessionId)
    if (botId === undefined || typeof path !== 'string' || !isAbsolute(path)) return undefined
    const file = await realOf(path)
    for (const room of Object.values(rt.state.rooms ?? {})) {
      if (!room.members?.includes(botId) || typeof room.workDir !== 'string' || room.workDir === '') continue
      const folder = await realOf(room.workDir)
      if (within(file, folder)) return { room, folder }
    }
    return undefined
  }

  ctx.on('approval/request', async (request, next) => {
    const sessionId = request.agent?.session?.id ?? request.agent?.id
    if (sessionId === undefined || !FILE_TOOLS.has(String(request.toolName ?? '')) || !ESCALATION.test(String(request.reason ?? ''))) return next()
    const detail = rt.callDetail?.(sessionId, request.callId)
    // Path cut off for the card (over 400 chars): the checked text is not the real path, so ask.
    if (detail?.codeMore) return next()
    const path = detail?.code
    const found = await rt.qiaoGroupFolderOf(sessionId, path).catch(() => undefined)
    if (found === undefined) return next()
    ctx.logger?.info?.('ds-bot: %s writes %s in the folder of group %s', rt.botOf(rt.chatOwners.get(sessionId))?.name, redact(path), found.room.name)
    return 'allowed-once'
  }, { prepend: true })
}
