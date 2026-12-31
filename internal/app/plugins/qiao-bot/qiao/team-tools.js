// Agent mode sessions without the team tools. Upstream keeps them out of its own
// DSH Agent entry only (agents.js); in Qiao every Agent mode session is a plain
// dsh root Session, so each one saw create_bot, message_bot, remember and the rest,
// tools that answer "Only Bots on the team…" there, and whose remember/recall sat
// next to the knowledge base's memory tools. A Session the team knows (a Bot's own
// chat, its group Sessions, their earlier parts, a group chat itself) keeps them.
import { TEAM_TOOLS } from '../src/host/constants.js'
import { STOP_GROUP_TOOL } from './stop-group.js'
import { SET_TEAM_FOLDER_TOOL } from './team-folder.js'
import { DROP_QUEUED_TOOL } from './drop-queued.js'
import { MY_ACTIVITY_TOOL } from './activity.js'
import { LIST_DEVICES_TOOL, MESSAGE_REMOTE_TOOL } from './remote-work.js'
import { REMOTE_ON } from './remote-on.js'
import { STOP_TOOL } from './stop.js'
import { FINALIZE_TOOL } from './group-final.js'
import { LEAVE_RUNNING_TOOL } from './background-jobs.js'
import { ACK_TOOL } from './group-ack.js'

const TEAM = new Set([...TEAM_TOOLS, STOP_GROUP_TOOL, SET_TEAM_FOLDER_TOOL, DROP_QUEUED_TOOL, MY_ACTIVITY_TOOL, ...(REMOTE_ON ? [LIST_DEVICES_TOOL, MESSAGE_REMOTE_TOOL] : []), STOP_TOOL, FINALIZE_TOOL, LEAVE_RUNNING_TOOL, ACK_TOOL])

export const TEAM_ONLY_TOOLS = [...TEAM]

// dsh 0.2.2 hands system-prompt/assemble listeners no `tools`, so the tools are not
// dropped from the assembly any more: tool-scope.js restricts them in each Agent mode
// Session's own scope, with these two.
export function install(rt) {
  rt.teamOnlyTools = TEAM_ONLY_TOOLS
  rt.ofTeam = id => rt.isBotSession(id) || rt.roomOf(id) !== undefined || rt.pastOwners.has(id)
}
