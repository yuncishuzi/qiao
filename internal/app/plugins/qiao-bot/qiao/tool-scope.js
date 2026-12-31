// Tools by role and place (Bot spec §21.3 part 5). Every Bot Session used to get every
// tool, 69 of them for a Main Bot on 2026-11-04 (about 60,000 characters of schemas on
// every call, twice its system prompt): other Bots also got the Main Bot's tools and were
// refused when they called them, and a Bot's seat in a group got the cards that only work
// in its own chat. Each Session now gets the tools it can use:
//
// - every Bot: not group_relay (the group's relay Session only) or exit_plan_mode (Bots
//   have no plan mode), and not dsh's delegation tools (subagent, workflow…): the child
//   agents they start run out of the user's sight, nothing stops them, and they end with
//   the conversation part that started them; Bots hand parallel work to other Bots
//   (ported from DS-Bot 0.2.5, upstream c9b600a);
// - a Main Bot: not stop_bot, stop_group, drop_queued, which stop (qiao/stop.js) does;
// - any other Bot: not the Main Bot's tools (list_devices and message_remote_bot it has too,
//   since 2026-12-12: work for another computer goes there from the Bot the user asks); update_group and finalize_group only while
//   it is some group's admin;
// - a seat in a group: not show_view (it works in the Bot's own chat only). ask_user works
//   there since 2026-11-06: its card shows in the group (Bot spec §26).
//
// Hiding goes through restrict() on the Agent's own scope (dsh 0.2.2: tool declarations
// are provider-owned, so a system-prompt/assemble listener gets no `tools` and can no
// longer drop one). restrict() reaches only global tools; show_view, registered in each
// Bot agent's own scope, is not registered in a seat's scope at all (src/host/tools.js;
// dsh 0.3.0 dropped the step-time `when` that used to hide it), so the seat sees neither
// it nor, through the restrict here, another plugin's global one. The
// Bot's prompt assembly still drops dsh's guidance for each hidden tool (a section named
// "tool:<name>"), and a guard refuses a call to a delegation tool. The tools stay
// registered, so another plugin still reaches them.
//
// The same restriction keeps the team tools out of Agent mode Sessions (team-tools.js)
// and the knowledge base's memory tools out of Bot Sessions (kb-memory.js).
import { REMOTE_ON } from './remote-on.js'
import { defineTool } from '../src/dsh/dsh-tools.js'
import { output } from '../src/host/tools.js'
import { gatedFor, gatedSkillsFor, skillMaskPlugin } from './plugin-api.js'
import { toolNames } from '../src/dsh/tool-names.js'
import { readOnly } from './bottom-lines.js'

// Tools loaded on demand (2026-11-08). Every model call carries every tool schema: about
// 16,500 tokens of a Main Bot's 21,000 fixed tokens, the system prompt only 3,100. These
// groups are seldom used and cost about 4,800 tokens together, so a Bot Session gets them
// only once it needs them: it calls load_tools, it calls one of them anyway (the prompt
// names list_devices or request_secret), or the host sees what it needs (a video in the
// message). A loaded group stays for the Session, so the cached prompt prefix changes once.
//
// They are restricted until loaded (dsh 0.2.2 has no way to leave a tool out of the
// prompt and keep it callable), so a call to one that is not loaded fails; the guard below
// still loads its group for the next step. dsh's own deferLoading needs a provider that
// takes tool additions mid-conversation, which DeepSeek's API does not.
export const TOOL_GROUPS = {
  video: { tools: ['video_storyboard', 'video_zoom'], about: 'watch a video file or link: storyboard images, transcript, close-ups' },
  capability: { tools: ['save_capability', 'attach_capability', 'detach_capability', 'delete_capability', 'list_capabilities'], about: 'save a way of working as a reusable capability and give it to Bots' },
  ...(REMOTE_ON ? { remote: { tools: ['list_devices', 'message_remote_bot'], about: "the user's other computers and the Bots on them" } } : {}),
  secrets: { tools: ['request_secret', 'list_secrets'], about: 'ask the user for a key, token or password; list the saved ones' },
  mcp: { tools: ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'], about: 'read resources of connected MCP servers' },
  // 2026-11-15: about 1,700 tokens, called in almost no Session (prod 11-12..15).
  calendar: { tools: ['calendar_list', 'calendar_create', 'calendar_update', 'calendar_delete'], about: "the user's system calendar: list, add, change or delete events" },
  // 工作台设计稿 2026-12-10 §7：Bot 找、装工作台（剪辑、文档、CAD…）。装要用户在卡片上点（dsh-qiao-workbench）。
  workbench: { tools: ['workbench_install'], about: 'find and install a workbench (video editing, documents, CAD…) the user asks for or your work needs; the user confirms on a card' },
  // 工作台设计稿 §16（用户 12-12）：Bot 做、改用户自己的工作台。和 workbench（找、装云端的）分开；加载了才有
  // workbench_make、workbench_inspect 和「创建工作台」技能（dsh-qiao-workbench 的闸门看这个组）。
  'workbench-make': { tools: ['workbench_make', 'workbench_inspect'], about: "make or change a workbench of the user's own (a page in the right pane for working together: a board, a sheet, a list) when the user asks for one, or undo its last change" },
}
export const LOAD_TOOLS = 'load_tools'
// Reminders and timed work (schedule_*) left the groups on 2026-12-17: 28 of 29 loads in the lab were this
// group, and each load cost a step and a cache miss (the tool list at the top of the prompt changes).
// dsh 0.2.2 renamed schedule_update / schedule_delete to schedule_edit / schedule_view.
export const SCHEDULE_TOOLS = ['schedule_create', 'schedule_edit', 'schedule_view', 'schedule_list', 'schedule_update', 'schedule_delete']
const GROUP_OF = new Map(Object.entries(TOOL_GROUPS).flatMap(([group, { tools }]) => tools.map(name => [name, group])))
export const groupOf = name => GROUP_OF.get(name)

// 「做 / 改 / 加 + 工作台」（工作台设计稿 §16），一句话里。
export const MAKE_WORKBENCH = /(?:做|改|加|建|弄|搞|写|创建|新建|修改|调整|优化|完善|撤销|还原)[^。！？!?\n]{0,16}工作台|工作台[^。！？!?\n]{0,8}(?:做|改|加|建|弄|搞|写|换|调|撤销|还原)|\b(?:make|build|create|change|edit)\b[^.!?\n]{0,30}\bworkbench/i

// What came in can already say which group it needs: a video file or page, a calendar, a
// workbench, another computer. Those load before the model looks.
const HINTS = [
  ['video', /\.(mp4|mov|m4v|mkv|webm|avi|flv|wmv|3gp)\b|bilibili\.com|b23\.tv|youtube\.com|youtu\.be|douyin\.com|v\.qq\.com|ixigua\.com|kuaishou\.com|vimeo\.com/i],
  ['calendar', /日历|日程|calendar/i],
  // 工作台设计稿 §7：说到剪辑、做 PPT、画图纸这类要专门工作台的活。
  ['workbench', /剪辑|剪个|剪一[个段条]|工作台|workbench|CAD|图纸|PPT|幻灯片/i],
  // 工作台设计稿 §16：「做 / 改 / 加 … 工作台」。只是加载工具：能不能写由 workbench_make 按用户本人的话再认一遍。
  ['workbench-make', MAKE_WORKBENCH],
  // 说到用户的另一台电脑（用户 12-12：在「分发」里说「联系 macbook air 推一下仓库」，它不知道能派过去）。
  ...(REMOTE_ON ? [['remote', /(?:另|别|其他|其它|那)一?台(?:电脑|机器|mac|笔记本|主机)|(?:别的|其他|其它|远程|远端)(?:电脑|机器|设备)|\bmacbook|\bimac\b|\bmac ?(?:mini|studio|pro)\b|(?:other|another) (?:computer|mac|machine)/i]] : []),
]
export function groupsHinted(text) {
  return typeof text === 'string' ? HINTS.filter(([, hint]) => hint.test(text)).map(([group]) => group) : []
}

// The deferred tools a Session does not get yet. Pure, for tests.
export function deferredFor(loaded = []) {
  const have = new Set(loaded)
  return Object.entries(TOOL_GROUPS).filter(([group]) => !have.has(group)).flatMap(([, { tools }]) => tools)
}

// team_task_*: dsh 0.2.2's Agent Teams (dsh-tool-agent-team), a task board shared by
// a Session's subagent tree. Bots start no subagents and share work with
// post_to_group / message_bot, so the board only adds noise and a second ledger.
export const AGENT_TEAM_TOOLS = ['team_task_create', 'team_task_get', 'team_task_list', 'team_task_update']
export const DELEGATION_TOOLS = ['subagent', 'subagent_fork', 'subagent_codex', 'subagent_claude_code', 'list_subagent_models', 'send_message', 'interrupt_agent', 'list_agents', 'wait_agent', 'workflow', 'ralph', ...AGENT_TEAM_TOOLS]
export const DELEGATION_REFUSAL = 'Bots do not start subagents or workflows. Do the work yourself, or hand it to another Bot with message_bot.'
// A Main Bot has a team to hand work to: the refusal does not send it back to doing the
// work itself (Bot spec §36.7, 2026-11-19).
export const MAIN_DELEGATION_REFUSAL = 'Bots do not start subagents or workflows. Hand the work to the fitting Bot with message_bot, or create_bot with task when none fits.'
// add_mcp_server: Agent mode's narrow way to add an MCP server; Bots have save_capability.
export const EVERY_BOT_HIDDEN = ['group_relay', 'exit_plan_mode', 'add_mcp_server', ...DELEGATION_TOOLS]
export const MAIN_HIDDEN = ['stop_bot', 'stop_group', 'drop_queued']
export const MAIN_ONLY = ['wait_for_user', 'create_bot', 'stop_bot', 'delete_bot', 'create_group', 'delete_group', 'stop_group', 'drop_queued', 'set_team_folder', 'list_bot_models', 'stop']
export const ADMIN_ONLY = ['update_group', 'finalize_group']
export const SEAT_HIDDEN = ['show_view']
// A greeting turn (a kickoff with no work in it, src/host/roster.js) greets, asks, looks, and sets up
// the Bot's schedule; it does no work the user did not ask for (lab 12-17 bk-l09: a new member found an
// order in the folder and, while greeting, asked the warehouse and wrote the confirmation).
export const GREETING_TOOLS = new Set(['ack', 'ask_user', 'show_view', 'read', 'glob', 'grep', 'read_image', 'read_own_chat', 'recall', 'remember', 'forget', 'list_bots', 'load_tools', 'skill', 'qiao_search', 'web_search', 'web_fetch', 'my_activity', 'todo_write', 'update_bot', 'present', 'im_targets', 'job_list', 'job_output'])
// A command that only looks (ls, cat, grep: bottom-lines.js readOnly) is looking too.
export const greetingAllows = (name, args) => GREETING_TOOLS.has(name) || /^schedule_/.test(name) || /(?:^|__)(?:load_tools|search_knowledge)$/.test(name)
  || (name === 'bash' && typeof args?.command === 'string' && args.run_in_background !== true && readOnly(args.command))
export const GREETING_REFUSAL = 'Not run: this turn is your greeting, and no one has asked you for any work yet. Greet the user as your first message says (ask, or set up your schedule when your instructions give one) and end the turn; the work starts when the user, or the Bot that hands you work, asks for it.'
// Tools of a group meant for Bots only: Agent mode Sessions do not get them (workbench_make: Agent mode writes its
// workbench in its own working folder, §3.7).
export const BOT_ONLY = ['workbench_make']

// The tools a Session does not get. Pure, for tests.
export function hiddenFor({ main = false, admin = false, seat = false }) {
  const hidden = new Set(EVERY_BOT_HIDDEN)
  if (main) for (const name of MAIN_HIDDEN) hidden.add(name)
  else {
    for (const name of MAIN_ONLY) hidden.add(name)
    if (!admin) for (const name of ADMIN_ONLY) hidden.add(name)
  }
  if (seat) for (const name of SEAT_HIDDEN) hidden.add(name)
  return [...hidden].sort()
}

const textOf = content => (typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => (typeof part?.text === 'string' ? part.text : '')).join('\n') : '')

export function install(rt) {
  const { ctx, state } = rt
  // agent → { key, dispose }
  const scoped = new WeakMap()

  // The Bot's own prompt assembly drops dsh's guidance for each hidden tool. Once per
  // agent; it reads the agent's current list at each assembly. (`tools` is gone from the
  // assembly in dsh 0.2.2; the restriction removes them. Kept for a runtime that has it.)
  const filtered = new WeakSet()
  const filterAssembly = (agent) => {
    if (filtered.has(agent) || typeof agent.ctx?.on !== 'function') return
    filtered.add(agent)
    const sessionId = agent.session?.id ?? agent.id
    agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const assembled = await next()
      const hidden = new Set([...(scoped.get(agent)?.wanted ?? []), ...deferredFor(groupsOf(sessionId))])
      if (hidden.size === 0 || assembled === undefined) return assembled
      return {
        ...assembled,
        ...(Array.isArray(assembled.tools) ? { tools: assembled.tools.filter(tool => !hidden.has(tool.name)) } : {}),
        ...(Array.isArray(assembled.sections) ? { sections: assembled.sections.filter(section => !(typeof section.name === 'string' && section.name.startsWith('tool:') && hidden.has(section.name.slice(5)))) } : {}),
      }
    })
  }

  // Groups each Bot Session has loaded, kept across restarts so its tool list stays the same.
  const loadedOf = sessionId => state.qiaoToolGroups?.[sessionId] ?? []
  // A Bot on an agent on this computer has every group while it runs on one, none of it kept (local-agents
  // spec §8.2): the agent reads its list once, and the Bot back on a Qiao model has only what it loaded.
  const groupsOf = sessionId => (rt.qiaoLocalAgent?.(sessionId) === true ? Object.keys(TOOL_GROUPS) : loadedOf(sessionId))
  // Other plugins' gates read it (qiao/plugin-api.js toolGroupsOf).
  rt.toolGroupsOf = sessionId => [...groupsOf(String(sessionId ?? ''))]
  const load = (sessionId, groups) => {
    // On an agent it has them all already; what it uses there is not kept for its Qiao model.
    if (rt.qiaoLocalAgent?.(sessionId) === true) return []
    const fresh = groups.filter(group => TOOL_GROUPS[group] !== undefined && !loadedOf(sessionId).includes(group))
    if (sessionId === undefined || fresh.length === 0) return []
    state.qiaoToolGroups = { ...(state.qiaoToolGroups ?? {}), [sessionId]: [...loadedOf(sessionId), ...fresh] }
    void rt.save().catch(() => {})
    return fresh
  }
  // 别的插件替一个会话加载（工作台打开剪辑时加 video，qiao/plugin-api.js loadToolGroups）：和 load_tools 一样，记下后
  // 马上重新收一遍这个会话的工具，下一步就有（只记不收要到下一轮才有，用户 12-10：剪辑师打开工作台后还是没有 video_storyboard）。
  rt.qiaoLoadToolGroups = (sessionId, groups) => {
    const fresh = load(sessionId, groups)
    if (fresh.length > 0) rescope(sessionId)
    return fresh
  }

  const groupList = Object.entries(TOOL_GROUPS).map(([group, { about }]) => `${group} (${about})`).join('; ')
  const loadTool = defineTool({
    name: LOAD_TOOLS,
    description: `Add a group of seldom-used tools to your tool list before you need one of them. Groups: ${groupList}. They stay for the rest of this conversation.`,
    parameters: {
      group: { type: 'string', required: true, enum: Object.keys(TOOL_GROUPS), description: 'Which group' },
    },
    output,
    async execute(args, exec) {
      const sessionId = exec.agent?.session?.id ?? exec.agent?.id
      const group = String(args.group ?? '')
      if (TOOL_GROUPS[group] === undefined) return `No group "${group}". Groups: ${Object.keys(TOOL_GROUPS).join(', ')}.`
      // Not only this Session's own view, which no longer lists a group it has not loaded.
      let served
      try {
        const agent = agents.get(sessionId)
        served = new Set([...toolNames(ctx.tools, agent), ...(agent === undefined ? [] : (scoped.get(agent)?.deny ?? []))])
      } catch {
        served = new Set(TOOL_GROUPS[group].tools)
      }
      const tools = TOOL_GROUPS[group].tools.filter(name => served.has(name))
      if (tools.length === 0) return `The ${group} tools are not available to you.`
      load(sessionId, [group])
      rescope(sessionId)
      // Qiao (12-12): what this Bot's role keeps from it stays out after loading too. 分发
      // (not the Main Bot) was told "Loaded list_devices, message_remote_bot" while its role
      // kept both out, and spent four minutes on no-op calls waiting for them to appear.
      // Worked out again here: the restriction itself may not have been renewed (a failed
      // restrict), and its old list still holds the group as not loaded.
      const agent = agents.get(sessionId)
      const denied = new Set((agent === undefined ? undefined : wantedFor(sessionId, agent)) ?? [])
      const usable = tools.filter(name => !denied.has(name))
      if (usable.length === 0) return `The ${group} tools are not available to you. Do not call them or load them again; tell the user, or ask the Main Bot to do it.`
      const left = tools.filter(name => denied.has(name))
      return `Loaded ${usable.join(', ')}: in your tool list from your next step.${left.length > 0 ? ` Not available to you: ${left.join(', ')}.` : ''}`
    },
  })
  const withLoader = new WeakSet()
  const addLoader = (agent) => {
    if (withLoader.has(agent) || typeof agent.ctx?.tools?.register !== 'function') return
    try {
      agent.ctx.tools.register(loadTool)
      withLoader.add(agent)
    } catch (error) {
      rt.warn('ds-bot: %s not added for %s: %s', LOAD_TOOLS, agent.session?.id ?? agent.id, error)
    }
  }

  // A call to a deferred tool that reaches dsh's guards (a runtime that still lets it
  // through) runs, and loads its group.
  ctx.tools.guard(exec => {
    const group = groupOf(exec.name)
    const sessionId = exec.agent?.session?.id ?? exec.agent?.id
    if (group !== undefined && rt.isBotSession?.(sessionId) && load(sessionId, [group]).length > 0) rescope(sessionId)
    return undefined
  })

  // A delegation call that gets through anyway is refused.
  ctx.tools.guard((exec) => {
    const sessionId = exec.agent?.session?.id ?? exec.agent?.id
    if (!DELEGATION_TOOLS.includes(exec.name) || !rt.isBotSession?.(sessionId)) return undefined
    return rt.isMain(rt.selfOf(sessionId)) ? MAIN_DELEGATION_REFUSAL : DELEGATION_REFUSAL
  })

  // A greeting turn only greets, unless the user wrote into it or a Bot's request joined it.
  ctx.tools.guard((exec) => {
    const sessionId = exec.agent?.session?.id ?? exec.agent?.id
    const entry = rt.live?.get?.(sessionId)
    if (entry?.info?.greeting !== true || entry.userOpened === true || (entry.joined ?? []).length > 0 || greetingAllows(exec.name, exec.arguments) || !rt.isBotSession?.(sessionId)) return undefined
    return GREETING_REFUSAL
  })

  // The Agent each Session's controller holds (the one with a scoped ctx), so a synchronous
  // event (an inbox claim) and load_tools, which see only the loop's view, can restrict it.
  const agents = new Map()
  const sessionOf = agent => agent?.session?.id ?? agent?.id
  const keep = (agent) => {
    const sessionId = sessionOf(agent)
    if (sessionId !== undefined && typeof agent.ctx?.tools?.restrict === 'function') agents.set(sessionId, agent)
    return sessionId
  }
  // Nothing is decided before the team is read: a Bot taken for an Agent mode Session
  // would lose its tools.
  let ready = false
  const loaded = async () => {
    await rt.load()
    ready = true
  }

  // The inherited tools (global, or from an ancestor scope such as the agent preset's,
  // where dsh 0.2.2 mounts subagent, workflow and schedule_*) a Session must not have;
  // undefined leaves it as it is. What the Agent serves is read across the global view,
  // its own view and what this restriction already took away.
  // Qiao (user 12-12): MCP servers and skills other places put on this computer (a server written
  // into a profile patch, a plugin's own, ~/.agents/skills that other AI tools share) that the user
  // turned off in 扩展. Qiao does not use them, in every Session, Bot or Agent mode; nothing outside
  // Qiao changes: no file is moved, no config written, their process (if any) is not Qiao's to stop.
  // Kept per computer in the team file.
  const offOf = kind => (Array.isArray(state.qiaoOff?.[kind]) ? state.qiaoOff[kind].filter(name => typeof name === 'string') : [])
  // What Qiao's own library has under a name is not another place's: an off entry left from
  // before does not reach a server or skill added in 扩展 later.
  const ownItem = name => Object.hasOwn(state.capabilities?.items ?? {}, name) ? state.capabilities.items[name] : undefined
  // dsh names an MCP tool mcp__<server>__<tool>, anything outside [A-Za-z0-9_-] made `_`, and a
  // name past 64 characters cut to 51 and a 12-hex hash (dsh-mcp-client publicToolName). A tool
  // belongs to the longest known server whose prefix it carries: `a` and `a__b` do not mix.
  const MCP_NAME_MAX = 64
  const MCP_NAME_KEPT = MCP_NAME_MAX - 12 - 1
  const prefixOf = server => `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '_')}__`
  const carries = (tool, server) => {
    const prefix = prefixOf(server)
    if (tool.startsWith(prefix)) return true
    // Cut: only its first 51 characters are the server's prefix (and the tool's name after it).
    return prefix.length >= MCP_NAME_KEPT && tool.length === MCP_NAME_MAX && /_[0-9a-f]{12}$/.test(tool) && tool.slice(0, MCP_NAME_KEPT) === prefix.slice(0, MCP_NAME_KEPT)
  }
  // The servers this computer runs, read when a Session is scoped (otherMcpView walks the loader);
  // the guard uses the last list.
  let knownServers = []
  const readServers = () => {
    try {
      knownServers = [...new Set([...(rt.otherMcpView?.() ?? []).map(row => row.name), ...Object.values(state.capabilities?.items ?? {}).filter(item => item?.kind === 'mcp').map(item => item.name)])]
    } catch {}
    return knownServers
  }
  const serverOf = (tool, servers = knownServers) => {
    if (typeof tool !== 'string' || !tool.startsWith('mcp__')) return undefined
    let best
    for (const server of servers) if (carries(tool, server) && (best === undefined || prefixOf(server).length > prefixOf(best).length)) best = server
    return best
  }
  const offServers = () => new Set(offOf('mcp').filter(name => ownItem(name)?.kind !== 'mcp'))
  const offTool = (tool, off = offServers(), servers = knownServers) => off.size > 0 && off.has(serverOf(tool, [...new Set([...servers, ...off])]))
  const offTools = served => {
    const off = offServers()
    if (off.size === 0) return []
    const servers = readServers()
    return served.filter(name => offTool(name, off, servers))
  }
  // A Bot's own library skill of that name, attached to it, is its own: not masked there.
  const offSkillsFor = (sessionId) => {
    const names = offOf('skills')
    if (names.length === 0 || !rt.isBotSession?.(sessionId)) return names
    let attached = new Set()
    try {
      attached = rt.expandCapabilities?.(rt.botOf(rt.selfOf(sessionId))?.capabilities ?? []) ?? new Set()
    } catch {}
    return names.filter(name => !(ownItem(name)?.kind === 'skill' && attached.has(name)))
  }
  rt.qiaoOffView = () => ({ mcp: offOf('mcp'), skills: offOf('skills') })
  rt.qiaoOffSet = async ({ kind, name, off } = {}) => {
    const key = kind === 'mcp' ? 'mcp' : kind === 'skill' ? 'skills' : undefined
    if (key === undefined) throw new Error('Choose an MCP server or a skill.')
    // Turned off: only what this computer lists there (other-mcp; a skill's name as the skills
    // section shows it). Turned on: any name on the list, so a stale one can go.
    const known = key === 'mcp' ? (rt.otherMcpView?.() ?? []).map(row => row.name) : undefined
    const fits = typeof name === 'string' && name !== '' && name.length <= 128 && !/[\u0000-\u001f/\\]/.test(name)
    if (!fits || (off === true && known !== undefined && !known.includes(name)) || (off !== true && !offOf(key).includes(name) && known !== undefined && !known.includes(name))) throw new Error('Unknown name.')
    const list = new Set(offOf(key))
    if (off === true) list.add(name)
    else list.delete(name)
    state.qiaoOff = { ...rt.qiaoOffView(), [key]: [...list].sort() }
    await rt.save()
    rt.qiaoRescopeAll()
    return rt.qiaoOffView()
  }
  const wantedFor = (sessionId, agent) => {
    let served
    try {
      served = [...new Set([
        ...toolNames(ctx.tools, agent),
        ...(scoped.get(agent)?.deny ?? []),
      ])]
    } catch {
      return undefined
    }
    if (rt.isBotSession?.(sessionId)) {
      const self = rt.selfOf(sessionId)
      if (rt.botOf(self) === undefined) return undefined
      const seat = rt.groupOwners?.has(sessionId) === true
      const admin = Object.values(state.rooms ?? {}).some(room => rt.isAdminOf(room, self))
      const kb = rt.kbMemoryTools
      return [...new Set([
        ...hiddenFor({ main: rt.isMain(self), admin, seat }),
        ...deferredFor(groupsOf(sessionId)),
        ...(kb instanceof RegExp ? served.filter(name => kb.test(name)) : []),
        // Other plugins' tool gates (qiao/plugin-api.js registerToolGate): a gate that says no hides its tool here.
        ...gatedFor(rt.qiaoToolGates, { botId: self, sessionId }, served),
        ...offTools(served),
      ])].filter(name => served.includes(name))
    }
    // A Session the team knows (a group chat, a Bot's earlier part) keeps everything but what is turned off.
    if (typeof rt.ofTeam !== 'function' || rt.ofTeam(sessionId)) return offTools(served)
    return [...new Set([...(rt.teamOnlyTools ?? []), ...BOT_ONLY, ...offTools(served)])].filter(name => served.includes(name))
  }

  // Other plugins' skill gates (qiao/plugin-api.js registerSkillGate): a Bot Session whose gate says no gets a mask of
  // that skill in its agent's own scope (skillMaskPlugin), which wins over the global one; Agent mode has none.
  // Resolves once the mask is in place, so the step's skill catalog no longer lists it.
  const masks = new WeakMap()
  // Every mask in place: they live in the agents' scopes, not qiao-bot's, so a qiao-bot reload would leave them behind
  // (the new masks WeakMap starts empty and a mask of the same name added again is a no-op). Lifted on unload.
  const liveMasks = new Set()
  ctx.effect(() => () => {
    for (const fiber of liveMasks) {
      try {
        fiber.dispose()
      } catch {}
    }
    liveMasks.clear()
  }, 'ds-bot: skill masks')
  const maskSkills = (agent, sessionId) => {
    if (typeof agent?.ctx?.plugin !== 'function') return undefined
    const names = [...new Set([...(rt.isBotSession?.(sessionId) ? gatedSkillsFor(rt.qiaoSkillGates, { botId: rt.selfOf(sessionId), sessionId }) : []), ...offSkillsFor(sessionId)])].sort()
    const key = names.join(',')
    const before = masks.get(agent)
    if ((before?.key ?? '') === key) return before?.ready
    masks.delete(agent)
    if (before?.fiber) {
      liveMasks.delete(before.fiber)
      try {
        before.fiber.dispose()
      } catch (error) {
        rt.warn('ds-bot: skill gates of %s not lifted: %s', sessionId, error)
      }
    }
    if (names.length === 0) return undefined
    try {
      const fiber = agent.ctx.plugin(skillMaskPlugin(names))
      if (typeof fiber?.dispose === 'function') liveMasks.add(fiber)
      const ready = Promise.resolve(typeof fiber?.await === 'function' ? fiber.await() : undefined)
        .catch(error => rt.warn('ds-bot: skill gates of %s not applied: %s', sessionId, error))
      masks.set(agent, { key, fiber, ready })
      return ready
    } catch (error) {
      rt.warn('ds-bot: skill gates of %s not applied: %s', sessionId, error)
      return undefined
    }
  }

  // Tools, then skills. Returns a promise while a skill mask is being put in place.
  const scope = (agent) => {
    if (!scopeTools(agent)) return undefined
    // schedule_create / schedule_edit with until_done in a Bot's own chat, light framework on
    // (qiao/remind-until-done.js); after the restriction, so it sees what this Session is served.
    rt.qiaoScheduleVariants?.(agent, sessionOf(agent))
    return maskSkills(agent, sessionOf(agent))
  }
  const scopeTools = (agent) => {
    const sessionId = keep(agent)
    if (sessionId === undefined || typeof agent.ctx?.tools?.restrict !== 'function') return false
    const wanted = wantedFor(sessionId, agent)
    if (wanted === undefined) return false
    if (rt.isBotSession?.(sessionId)) {
      filterAssembly(agent)
      addLoader(agent)
    }
    const deny = wanted
    const before = scoped.get(agent)
    const key = deny.join(',')
    if (before?.key === key) {
      before.wanted = wanted
      return true
    }
    try {
      before?.dispose?.()
      // Only global tools can be restricted; a name registered in the agent's own scope is
      // left out rather than failing the whole restriction.
      let names = deny
      let dispose
      for (let attempt = 0; attempt < 3 && names.length > 0 && dispose === undefined; attempt += 1) {
        try {
          dispose = agent.ctx.tools.restrict({ deny: names })
        } catch (error) {
          const unknown = new Set([...String(error?.message ?? '').split('; known global tools')[0].matchAll(/"([^"]+)"/g)].map(match => match[1]))
          if (unknown.size === 0) throw error
          names = names.filter(name => !unknown.has(name))
        }
      }
      scoped.set(agent, { key, deny, wanted, dispose, filtered: before?.filtered })
    } catch (error) {
      rt.warn('ds-bot: tools of %s not scoped: %s', sessionId, error)
    }
    return true
  }
  const rescope = (sessionId) => {
    const agent = agents.get(sessionId)
    // Scoped once already means the team was read then.
    if (agent !== undefined && (ready || scoped.has(agent))) scope(agent)
  }
  rt.qiaoScopeTools = scope
  // A tool gate came or went, or a plugin's settings changed (qiao/plugin-api.js): every Session held is scoped again.
  rt.qiaoRescopeAll = () => {
    for (const sessionId of [...agents.keys()]) rescope(sessionId)
  }
  // Every delivery resolves its Agent through here (delivery.js).
  const hide = rt.hideBotUnusedTools
  if (typeof hide === 'function') {
    rt.hideBotUnusedTools = (agent) => {
      hide(agent)
      scope(agent)
    }
  }

  // A new Bot Session's Agent can come before ds-bot records it as a Bot's; taken for an
  // Agent mode Session it would lose the team tools. Only a known Bot's is scoped here;
  // every Session is scoped again as its step claims its input (below), after the record.
  ctx.on('agent/created', async ({ agent }) => {
    const sessionId = keep(agent)
    try {
      await loaded()
      if (rt.isBotSession?.(sessionId)) scope(agent)
    } catch (error) {
      rt.warn('ds-bot: scoping tools on agent/created failed: %s', error)
    }
  })
  // A new Session's Agent comes before ds-bot knows it is a Bot's, and the role can change
  // (another Main Bot, a new admin): checked again at each turn's start, on the Agent the
  // session controller holds (the loop's own view of it has no scoped context).
  ctx.on('agent/pre-step', async (payload, next) => {
    const sessionId = sessionOf(payload.agent)
    if (payload.step === 1 && sessionId !== undefined) {
      try {
        await loaded()
        let agent = agents.get(sessionId)
        if (agent === undefined && rt.isBotSession?.(sessionId)) agent = (await ctx.sessionController.resolveAgent(sessionId))?.agent ?? payload.agent
        // Awaited: the skill catalog of this very step is read after the mask is in place.
        if (agent !== undefined) await scope(agent)
      } catch (error) {
        rt.warn('ds-bot: tools of %s not scoped: %s', sessionId, error)
      }
    }
    return next()
  })

  // What a step takes from the inbox may already say which deferred tools it needs. dsh
  // claims the messages before it assembles the step's prompt (agent-loop preStep), so the
  // group is in this very step's tool list; agent/pre-step runs after the assembly.
  //
  // The claim comes before the step resolves its tools, so what is restricted or lifted
  // here holds for this very step: every Session is scoped again here.
  ctx.on('agent/inbox/claimed', ({ agent, message }) => {
    const sessionId = agent?.session?.id ?? agent?.id
    if (sessionId === undefined) return
    if (rt.isBotSession?.(sessionId)) {
      const hinted = groupsHinted(textOf(message?.content))
      if (hinted.length > 0) load(sessionId, hinted)
    }
    rescope(sessionId)
  })

  ctx.on('agent/disposed', ({ agent } = {}) => {
    const sessionId = sessionOf(agent)
    if (sessionId !== undefined && agents.get(sessionId) === agent) agents.delete(sessionId)
    // Its skill mask goes with it (every Session has one while a shared skill is turned off).
    const mask = agent === undefined ? undefined : masks.get(agent)
    if (mask?.fiber) {
      liveMasks.delete(mask.fiber)
      try {
        mask.fiber.dispose()
      } catch {}
    }
    if (agent !== undefined) masks.delete(agent)
  })
  // A server turned off whose tools came after the Session's step was scoped (it was still
  // starting), or that the restriction could not reach: its calls are refused all the same.
  ctx.tools.guard((exec) => {
    if (!offTool(exec.name)) return undefined
    return `The user turned the MCP server of ${exec.name} off for Qiao in Extensions. Do not use its tools; tell the user if the work needs it.`
  })
}
