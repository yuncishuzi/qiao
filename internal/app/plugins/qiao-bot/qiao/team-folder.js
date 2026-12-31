// Switching the project the team works on, for the Main Bot. Upstream lets only the
// user move the team workspace (the settings page's team-workspace endpoint); a Main
// Bot could move Bots one by one with update_bot, one approval each. In Qiao the team
// workspace is how the user says "work on this project now": every Bot and group
// without a folder of its own follows it. set_team_folder moves it with one approval
// and says which Bots keep a folder of their own, so the Main Bot can bring those
// along with update_bot work_dir "" (back to the team workspace, no approval).
// The old folder and its files stay as they are.
import { defineTool } from '../src/dsh/dsh-tools.js'
import { output } from '../src/host/tools.js'
import { unquote } from '../src/host/text.js'

export const SET_TEAM_FOLDER_TOOL = 'set_team_folder'
const FULL_ACCESS = 'danger-full-access'

// Whether the Bot that calls a tool already writes anywhere: its Session runs with full
// access. Upstream's approveFolder asks the user before a Bot moves others to a folder
// outside the team workspace, through the calling Session's approval policy. Under
// full access that policy is 'never', so DSH answers 'rejected' without asking, and a
// Main Bot the user gave full access could not move a group or the team at all (the
// user had to do it in the settings). Such a Bot can already change any file there
// itself, so letting Bots work there gives it nothing it lacks, and it is not asked.
export function callerHasFullAccess(ctx, exec) {
  const session = exec?.agent?.session
  if (session === undefined) return false
  try {
    return ctx.get?.('sandboxPolicy')?.resolve({ session })?.mode === FULL_ACCESS
  } catch {
    return false
  }
}

export function install(rt) {
  const { ctx } = rt
  const refuse = (message) => { throw new Error(message) }

  // update_bot, create_bot, update_group and set_team_folder all ask through this.
  const approveFolder = rt.approveFolder
  if (typeof approveFolder === 'function') {
    rt.approveFolder = async (exec, request) => {
      if (callerHasFullAccess(ctx, exec)) return
      return approveFolder(exec, request)
    }
  }

  // The Sessions that would work in the new folder: each Bot's own chat when it has no
  // folder of its own, and each member's Session of a group without a folder.
  const following = () => {
    const sessions = []
    for (const bot of Object.values(rt.state.bots)) if (!bot.workDir) sessions.push(rt.chatOf(bot.id))
    for (const room of Object.values(rt.state.rooms)) if (!room.workDir) sessions.push(...Object.values(room.sessions ?? {}))
    return sessions.filter(Boolean)
  }

  ctx.tools.register(defineTool({
    name: SET_TEAM_FOLDER_TOOL,
    description: 'Main Bot only. Move the team workspace: the folder where every Bot and group without a folder of its own works. Use it when the user switches the team to another project ("接下来做 X", "换到 /path"). The user approves the folder once. Bots and groups that have their own folder stay where they are; the result names them.',
    parameters: {
      folder: { type: 'string', description: 'Full path of the project folder, as the user gives it (~ is the home folder). It must exist.' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (rt.botOf(self) === undefined || !rt.isMain(self)) refuse('Only a Main Bot can move the team workspace. Ask a Main Bot with message_bot.')
      const readOnly = rt.readOnly()
      if (readOnly !== undefined) refuse(`The team workspace cannot change now: ${readOnly}`)
      const text = unquote(String(args.folder ?? ''))
      if (text === '') refuse('Give the full path of the project folder.')
      // undefined: it already is the team workspace.
      const path = await rt.cleanWorkDir(text)
      if (path === undefined) return `The team already works in ${rt.teamFolder()}.`
      await rt.approveFolder(exec, { path, sessions: following(), who: { en: 'the team', zh: '团队' } })
      const team = await rt.setTeamWorkspace(path)
      const own = [
        ...Object.values(rt.state.bots).filter(bot => bot.workDir).map(bot => `${bot.name} (${bot.workDir})`),
        ...Object.values(rt.state.rooms).filter(room => room.workDir).map(room => `group "${room.name}" (${room.workDir})`),
      ]
      return `The team workspace is now ${team}; Bots and groups without a folder of their own move there at their next step, and the old folder stays as it is.`
        + (own.length > 0 ? ` These keep their own folder: ${own.join(', ')}. When they should work on this project too, set each back to the team workspace with update_bot or update_group work_dir "" (no approval needed).` : '')
    },
  }))
}
