// qiao-bot: the Bot mode's backend, a team of long-lived Bots on top of ordinary dsh root
// Sessions. Every Bot is one root Session; the roster, rooms, and the bot-to-bot exchange
// log live in one JSON file under DSH_HOME so they survive restarts without new Session
// event types.
//
// Derived from DS-Bot 0.2.4 (github.com/Fei2411/DS-Bot, Apache-2.0) and modified for Qiao;
// README.md says how. The modules in src/ came from DS-Bot, those in qiao/ are Qiao's.
// The data folder (DSH_HOME/bot), the launch patch's row id `bot` and the routes
// api/bot and api/bot/feed keep DS-Bot's names, so existing teams and the other
// plugins that call them go on working.
import { join } from 'node:path'
import * as diagnostics from './src/host/diagnostics.js'
import * as store from './src/host/store.js'
import * as models from './src/host/models.js'
import * as permissions from './src/host/permissions.js'
import * as turns from './src/host/turns.js'
import * as handoffs from './src/host/handoffs.js'
import * as requests from './src/host/requests.js'
import * as delivery from './src/host/delivery.js'
import * as roster from './src/host/roster.js'
import * as folders from './src/host/folders.js'
import * as privacy from './src/host/privacy.js'
import * as prompt from './qiao/prompt.js'
import * as timeContext from './src/host/time-context.js'
import * as tools from './src/host/tools.js'
import * as chatIndex from './src/host/chat-index.js'
import * as groups from './src/host/groups.js'
import * as approvals from './src/host/approvals.js'
import * as resume from './src/host/resume.js'
import * as memory from './src/host/memory.js'
import * as parts from './src/host/parts.js'
import * as images from './src/host/images.js'
import * as secrets from './src/host/secrets.js'
import * as capabilities from './src/host/capabilities.js'
import * as learning from './src/host/learning.js'
import * as schedules from './src/host/schedules.js'
import * as usage from './src/host/usage.js'
import * as channel from './src/host/channel.js'
import * as feed from './src/host/feed.js'
import * as officeSkills from './src/host/office-skills.js'
import * as officialPlugins from './src/host/official-plugins.js'
import * as roomChat from './qiao/room-chat.js'
import * as qiaoTails from './qiao/tails.js'
import * as qiaoGroupPlain from './qiao/group-plain.js'
import * as qiaoApprovalPlain from './qiao/approval-plain.js'
import * as qiaoAskGuard from './qiao/ask-guard.js'
import * as qiaoQuickAnswer from './qiao/quick-answer.js'
import * as qiaoAttachments from './qiao/attachments.js'
import * as qiaoUiPrefs from './qiao/ui-prefs.js'
import * as qiaoKbMemory from './qiao/kb-memory.js'
import * as qiaoPluginApi from './qiao/plugin-api.js'
import * as qiaoTeamTools from './qiao/team-tools.js'
import * as qiaoExport from './qiao/export.js'
import * as qiaoTeamActions from './qiao/team-actions.js'
import * as qiaoStopGroup from './qiao/stop-group.js'
import * as qiaoTeamFolder from './qiao/team-folder.js'
import * as qiaoGroupPause from './qiao/group-pause.js'
import * as qiaoGroupPostBudget from './qiao/group-post-budget.js'
import * as qiaoGroupAck from './qiao/group-ack.js'
import * as qiaoRename from './qiao/rename.js'
import * as qiaoGroupFolder from './qiao/group-folder.js'
import * as qiaoFolderBrowse from './qiao/folder-browse.js'
import * as qiaoAvatarPresets from './qiao/avatar-presets.js'
import * as qiaoApprovalRules from './qiao/approval-rules.js'
import * as qiaoTeamModel from './qiao/team-model.js'
import * as qiaoSteerFold from './qiao/steer-fold.js'
import * as qiaoRetiredSessions from './qiao/retired-sessions.js'
import * as qiaoAgentSeparation from './qiao/agent-separation.js'
import * as qiaoDropQueued from './qiao/drop-queued.js'
import * as qiaoProgress from './qiao/progress.js'
import * as qiaoQueued from './qiao/queued.js'
import * as qiaoPageFill from './qiao/page-fill.js'
import * as qiaoActivity from './qiao/activity.js'
import * as qiaoCutoff from './qiao/cutoff.js'
import * as qiaoGluedCall from './qiao/glued-call.js'
import * as qiaoGroupFiles from './qiao/group-files.js'
import * as qiaoBrowserHandoff from './qiao/browser-handoff.js'
import * as qiaoBrowserRemote from './qiao/browser-remote.js'
import * as qiaoBrowserCredential from './qiao/browser-credential.js'
import * as qiaoSuggestRemote from './qiao/suggest-remote.js'
import * as qiaoMessageOrigin from './qiao/message-origin.js'
import * as qiaoRoomMembers from './qiao/room-members.js'
import * as qiaoMentions from './qiao/mentions.js'
import * as qiaoReadReceipts from './qiao/read-receipts.js'
import * as qiaoMentionUnread from './qiao/mention-unread.js'
import * as qiaoMemberApprovals from './qiao/member-approvals.js'
import * as qiaoSkillsView from './qiao/skills-view.js'
import * as qiaoRemoteWork from './qiao/remote-work.js'
import * as qiaoFlow from './qiao/flow.js'
import * as qiaoProfileNote from './qiao/profile-note.js'
import * as qiaoOneRun from './qiao/one-run.js'
import * as qiaoDispatch from './qiao/dispatch.js'
import * as qiaoRows from './qiao/rows.js'
import * as qiaoTurnGuide from './qiao/turn-guide.js'
import * as qiaoTurnFiles from './qiao/turn-files.js'
import * as qiaoPartial from './qiao/partial.js'
import * as qiaoOwnWords from './qiao/own-words.js'
import * as qiaoHandedOut from './qiao/handed-out.js'
import * as qiaoUserChanges from './qiao/user-changes.js'
import * as qiaoOutward from './qiao/outward.js'
import * as qiaoPluginTools from './qiao/plugin-tools.js'
import * as qiaoResumeStale from './qiao/resume-stale.js'
import * as qiaoGrants from './qiao/grants.js'
import * as qiaoFolderAcl from './qiao/folder-acl.js'
import * as qiaoPluginConsent from './qiao/plugin-consent.js'
import * as qiaoDshQuestions from './qiao/dsh-questions.js'
import * as qiaoWorkPatterns from './qiao/work-patterns.js'
import * as qiaoSheet from './qiao/sheet.js'
import * as qiaoGroupFinal from './qiao/group-final.js'
import * as qiaoStop from './qiao/stop.js'
import * as qiaoToolScope from './qiao/tool-scope.js'
import * as qiaoLead from './qiao/lead.js'
import * as qiaoStaleResults from './qiao/stale-results.js'
import * as qiaoNaming from './qiao/naming.js'
import * as qiaoClaims from './qiao/claims.js'
import * as qiaoBackgroundJobs from './qiao/background-jobs.js'
import * as qiaoWaitsUser from './qiao/waits-user.js'
import * as qiaoBatchTurns from './qiao/batch-turns.js'
import * as qiaoGroupWork from './qiao/group-work.js'
import * as qiaoBoard from './qiao/board.js'
import * as qiaoScheduleRepeat from './qiao/schedule-repeat.js'
import * as qiaoRemindUntilDone from './qiao/remind-until-done.js'
import * as qiaoScheduleStale from './qiao/schedule-stale.js'
import * as qiaoSteps from './qiao/steps.js'
import * as qiaoVideoProgress from './qiao/video-progress.js'
import * as qiaoMemoryTidy from './qiao/memory-tidy.js'
import * as qiaoBackgroundHealth from './qiao/background-health.js'
import * as qiaoOnboarding from './qiao/onboarding.js'
import * as qiaoTeamSetup from './qiao/team-setup.js'
import * as qiaoSideAnswer from './qiao/side-answer.js'
import * as qiaoStopWords from './qiao/stop-words.js'
import * as qiaoTaskSheet from './qiao/task-sheet.js'
import * as qiaoAcceptance from './qiao/acceptance.js'
import * as qiaoTableDiff from './qiao/table-diff.js'
import * as qiaoSelfAccept from './qiao/self-accept.js'
import * as qiaoSaidNotDone from './qiao/said-not-done.js'
import * as qiaoGroupProcess from './qiao/group-process.js'
import * as qiaoCorrections from './qiao/corrections.js'
import * as qiaoBotFiles from './qiao/bot-files.js'
import * as qiaoRecentWork from './qiao/recent-work.js'
import * as qiaoQuickWork from './qiao/quick-work.js'
import * as qiaoTempPresents from './qiao/temp-presents.js'
import * as qiaoOpenQuestions from './qiao/open-questions.js'
import * as qiaoDebugModel from './qiao/debug-model.js'
import * as qiaoLocalAgents from './qiao/local-agents.js'
import * as qiaoAppData from './qiao/app-data.js'

export { COLORS } from './src/host/constants.js'

export const name = 'qiao-bot'
export const inject = ['llm', 'tools', 'systemPrompt', 'sessionController', 'sessions', 'sessionTitle', 'workspaceRegistry', 'connection']

// Each module's install(rt) registers its listeners, tools, and effects, and puts on `rt`
// the functions other modules call; they call them through `rt` at run time, never during
// install. Listeners run and tools are listed in registration order, so this order holds:
// usage meters model requests after every listener that rewrites them. privacy checks a
// call before the hooks of tools do, so a closed call never reaches a card they show.
const MODULES = [diagnostics, store, qiaoDebugModel, qiaoLocalAgents, models, permissions, turns, handoffs, requests, delivery, roster, folders, privacy, qiaoAppData, prompt, timeContext, tools, chatIndex, groups, approvals, resume, memory, parts, images, secrets, capabilities, learning, schedules, usage, roomChat, qiaoBackgroundHealth, qiaoTails, qiaoAttachments, qiaoUiPrefs, qiaoKbMemory, qiaoPluginApi, qiaoTeamTools, qiaoExport, qiaoTeamActions, qiaoStopGroup, qiaoTeamFolder, qiaoGroupPause, qiaoGroupPostBudget, qiaoGroupAck, qiaoRename, qiaoGroupFolder, qiaoFolderBrowse, qiaoAvatarPresets, qiaoApprovalRules, qiaoTeamModel, qiaoSteerFold, qiaoRetiredSessions, qiaoAgentSeparation, qiaoDropQueued, qiaoProgress, qiaoQueued, qiaoPageFill, qiaoActivity, qiaoCutoff, qiaoGluedCall, qiaoGroupFiles, qiaoBrowserHandoff, qiaoBrowserRemote, qiaoBrowserCredential, qiaoSuggestRemote, qiaoMessageOrigin, qiaoRoomMembers, qiaoMentions, qiaoReadReceipts, qiaoMemberApprovals, qiaoRemoteWork, qiaoFlow, qiaoOneRun, qiaoDispatch, qiaoTurnGuide, qiaoTurnFiles, qiaoGroupFinal, qiaoStop, qiaoToolScope, qiaoLead, qiaoStaleResults, qiaoNaming, qiaoClaims, qiaoBackgroundJobs, qiaoWaitsUser, qiaoGroupWork, qiaoBoard, qiaoScheduleRepeat, qiaoRemindUntilDone, qiaoScheduleStale, qiaoSteps, qiaoRows, qiaoBatchTurns, qiaoVideoProgress, qiaoMemoryTidy, qiaoPartial, qiaoOnboarding, qiaoTeamSetup, qiaoGroupPlain, qiaoApprovalPlain, qiaoAskGuard, qiaoQuickAnswer, qiaoSideAnswer, qiaoStopWords, qiaoTaskSheet, qiaoAcceptance, qiaoOwnWords, qiaoHandedOut, qiaoTableDiff, qiaoSelfAccept, qiaoSaidNotDone, qiaoUserChanges, qiaoMentionUnread, qiaoOutward, qiaoPluginTools, qiaoResumeStale, qiaoGrants, qiaoFolderAcl, qiaoPluginConsent, qiaoDshQuestions, qiaoSheet, qiaoGroupProcess, qiaoSkillsView, qiaoCorrections, qiaoBotFiles, qiaoRecentWork, qiaoQuickWork, qiaoTempPresents, qiaoOpenQuestions, qiaoWorkPatterns, feed, channel, officeSkills, officialPlugins, qiaoProfileNote]

export function apply(ctx, config = {}) {
  createRuntime(ctx, config)
}

export function createRuntime(ctx, config = {}) {
  const dshHome = folders.dshHomeOf(process.env.DSH_HOME)
  const home = config.home ?? join(dshHome, 'bot')
  const rt = {
    ctx,
    config,
    dshHome,
    home,
    statePath: join(home, 'state.json'),
    defaults: {
      mainName: config.mainName ?? '小巧',
      mainRole: config.mainRole ?? '帮你安排、分派任务',
    },
  }
  for (const module of MODULES) module.install(rt)
  return rt
}
