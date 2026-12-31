// 给别的插件用的 Bot 接口（工作台设计稿 2026-12-10 §12，Bot 页插件化的 node 这一半；页面那一半和说明在
// dsh-qiao-bot/SLOTS.md）：
//
// - Bot 记录上插件自己的设置 `bot.plugins[ns]`：页面「助手和设置」的插件分节经 update-bot 写（只有用户能改，Bot 自己的
//   update_bot 工具不碰），宿主在这里按规矩查（cleanPluginSettings），和别的 Bot 字段一样存进 state.json、跟着备份和
//   云端同步（qiao/cloud-snapshot.js 的 BOT_FIELDS）走；
// - rt.pluginSettingsOf(botId, ns)：读一个 Bot 上某个插件的设置（一份拷贝，改了不影响存的）；
// - rt.setPluginSettings(botId, ns, value)：替用户改一个 Bot 上本插件的设置（value null 是删掉）。只在用户自己点了
//   页面上的东西之后调（比如工作台的安装卡「安装并打开」）：和页面经 update-bot 改一样走 updateBot 不带 actor，Bot 自己不能调；
// - rt.loadToolGroups(sessionId, groups)：替一个 Bot 会话加载按需的工具组（qiao/tool-scope.js TOOL_GROUPS，比如 video），
//   和 Bot 自己调 load_tools 一样，下一步起就有。工作台打开剪辑时用（用户 12-10：剪辑要能看视频）。回真加上的组；
// - rt.roomIdOf(sessionId)：这个会话是哪个群里的座位，私聊、不是 Bot 会话回 null（工作台按它分群里的活和私聊的活：
//   Bot 的工作目录可以就是群的文件夹，按文件夹分不开，用户 12-10）；
// - rt.botIdOf(sessionId)：这个会话是哪个 Bot 现在说话的会话（私聊、群里的座位），不是回 null（同 browserKeyOf）；
// - rt.registerToolGate({ tool, allow })：allow({ botId, sessionId }) 回 false（或抛错）时这个 Bot 的会话里看不到这个
//   工具，回取消函数。接在 qiao/tool-scope.js 的 restrict 上（gatedFor）；Agent 模式的会话不受影响。
// - rt.toolGroupsOf(sessionId)：这个会话加载了哪些按需工具组（qiao/tool-scope.js）。工作台的「创建工作台」技能和
//   workbench_inspect 只在加载了 workbench-make 的 Bot 会话里有（工作台设计稿 §16）；
// - rt.registerSkillGate({ skill, allow })：同上，管的是技能（skill 是技能的名字）。不行时这个 Bot 会话的技能清单里
//   没有它，skill 工具、用户直接调用也加载不了：qiao/tool-scope.js 在这个 Bot 的 agent 自己的作用域里登记一个同名、
//   模型和用户都不能调用的技能（skillMaskPlugin）。dsh 的技能表里最近的作用域整条胜出，所以全局（插件 node 端
//   ctx.skills.register）的那份就被盖住了；dsh 本身不用改。
//
// 插件加载顺序不定（别的插件可能比 qiao-bot 先装上）：它们把 `(api) => void` 推进
// globalThis[Symbol.for('qiao.bot.pending')] 这个数组。qiao-bot 起来时把数组里的每个都调一遍，之后再推进来的立刻调；
// qiao-bot 卸掉（热重载）时注册过的闸门跟着 rt 没了，再起来时数组里的每个再调一遍，所以回调里每次都要重新登记、
// 记下新的取消函数。插件自己卸掉时把它的回调从数组里拿掉、调它记下的取消函数。api 就是下面这四个函数。
// qiao-bot 在的时候也可以直接用 globalThis[Symbol.for('qiao.bot')] 上的同名函数（qiao/kb-memory.js）。

export const PENDING = Symbol.for('qiao.bot.pending')
export const PLUGIN_NS = /^[a-z][a-z0-9-]{0,39}$/
export const PLUGIN_VALUE_MAX = 16 * 1024
export const PLUGIN_NS_MAX = 32

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * 把页面送来的 `plugins` 补丁（`{ [ns]: 值 }`，值 null 是删掉）合进 Bot 现有的设置，回新的整份（空了回 undefined，
 * 字段就删掉）。ns 不合规、值不是 JSON、一个值超过 16 KB、合完超过 32 个 ns：整个补丁不收，抛错。纯函数。
 */
export function cleanPluginSettings(current, patch) {
  if (!isObject(patch)) throw new Error('plugins must be an object of { [plugin name]: value }')
  const next = isObject(current) ? { ...current } : {}
  for (const [ns, value] of Object.entries(patch)) {
    if (!PLUGIN_NS.test(ns)) throw new Error(`"${ns}" is not a valid plugin name for settings (a-z, 0-9, -; starts with a letter; up to 40)`)
    if (value === null || value === undefined) {
      delete next[ns]
      continue
    }
    let json
    try {
      json = JSON.stringify(value)
    } catch {
      json = undefined
    }
    if (typeof json !== 'string') throw new Error(`The settings of ${ns} are not JSON`)
    const bytes = Buffer.byteLength(json, 'utf8')
    if (bytes > PLUGIN_VALUE_MAX) throw new Error(`The settings of ${ns} are ${bytes} bytes, over ${PLUGIN_VALUE_MAX}`)
    // 存的是 JSON 走一遍的值：没有函数、undefined、原型上的东西。
    next[ns] = JSON.parse(json)
  }
  if (Object.keys(next).length > PLUGIN_NS_MAX) throw new Error(`A Bot keeps settings of up to ${PLUGIN_NS_MAX} plugins`)
  return Object.keys(next).length === 0 ? undefined : next
}

/**
 * 一个 Bot 会话要藏起来的工具（闸门说不行的）：每个登记的闸门 `{ tool, allow }`，工具在 served 里、allow 回的不是 true
 * （false、抛错、别的值都算不行）就藏。同一个工具有几个闸门时，任何一个不行就藏。纯函数。
 */
export function gatedFor(gates, who, served) {
  const have = new Set(served)
  const hidden = new Set()
  for (const gate of gates ?? []) {
    if (typeof gate?.tool !== 'string' || !have.has(gate.tool) || hidden.has(gate.tool)) continue
    let allowed = false
    try {
      allowed = gate.allow({ botId: who.botId, sessionId: who.sessionId }) === true
    } catch {
      allowed = false
    }
    if (!allowed) hidden.add(gate.tool)
  }
  return [...hidden].sort()
}

/** dsh 技能名的写法（dsh-skill 的 SKILL_NAME）。 */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** 一个 Bot 会话要盖住的技能：同 gatedFor，只是没有「served」（盖一个不存在的技能也无妨）。纯函数。 */
export function gatedSkillsFor(gates, who) {
  const hidden = new Set()
  for (const gate of gates ?? []) {
    if (typeof gate?.skill !== 'string' || hidden.has(gate.skill)) continue
    let allowed = false
    try {
      allowed = gate.allow({ botId: who.botId, sessionId: who.sessionId }) === true
    } catch {
      allowed = false
    }
    if (!allowed) hidden.add(gate.skill)
  }
  return [...hidden].sort()
}

/**
 * 在一个 Bot 的 agent 作用域里盖住这些技能的 dsh 插件：每个名字登记一个模型和用户都不能调用的同名技能。
 * 技能清单只列模型能调用的，skill 工具和用户的直接调用都拒绝不能调用的，所以这几个在这个会话里就没了。
 */
export function skillMaskPlugin(names) {
  return {
    name: 'qiao-bot-skill-gates',
    inject: ['skills'],
    apply(c) {
      for (const name of names) {
        c.effect(() => c.skills.register({
          name,
          description: 'Not available to this Bot.',
          source: 'runtime',
          content: 'This skill is turned off for this Bot.',
          invocation: { modelInvocable: false, userInvocable: false },
        }))
      }
    },
  }
}

/**
 * 接上排队的插件：target[PENDING] 里现有的每个回调调一遍，之后推进来的立刻调。回卸掉的函数（数组留着，只换回原来的 push）。
 * 一个回调抛错只记一笔，不影响别的。
 */
export function servePending(target, api, warn = () => {}) {
  let queue = target[PENDING]
  if (!Array.isArray(queue)) {
    queue = []
    target[PENDING] = queue
  }
  const run = (hook) => {
    if (typeof hook !== 'function') return
    try {
      hook(api)
    } catch (error) {
      warn(error)
    }
  }
  for (const hook of [...queue]) run(hook)
  const push = function (...hooks) {
    const length = Array.prototype.push.apply(this, hooks)
    for (const hook of hooks) run(hook)
    return length
  }
  Object.defineProperty(queue, 'push', { value: push, configurable: true, writable: true, enumerable: false })
  return () => {
    if (queue.push === push) delete queue.push
  }
}

export function install(rt) {
  const { ctx } = rt
  const gates = new Set()
  rt.qiaoToolGates = gates
  const skillGates = new Set()
  rt.qiaoSkillGates = skillGates

  rt.pluginSettingsOf = (botId, ns) => {
    const value = rt.botOf?.(String(botId ?? ''))?.plugins?.[ns]
    return value === undefined ? undefined : structuredClone(value)
  }
  rt.setPluginSettings = async (botId, ns, value) => {
    if (!PLUGIN_NS.test(String(ns ?? ''))) throw new Error('setPluginSettings takes a plugin name (a-z, 0-9, -)')
    await rt.updateBot(String(botId ?? ''), { plugins: { [ns]: value ?? null } })
  }
  rt.loadToolGroups = (sessionId, groups) => (typeof rt.qiaoLoadToolGroups === 'function' && Array.isArray(groups) ? rt.qiaoLoadToolGroups(String(sessionId ?? ''), groups.map(String)) : [])
  rt.roomIdOf = (sessionId) => {
    const id = String(sessionId ?? '')
    if (id === '' || !rt.isBotSession?.(id)) return null
    return rt.groupOwners?.get(id)?.roomId ?? null
  }
  rt.botIdOf = (sessionId) => {
    const id = String(sessionId ?? '')
    if (id === '' || !rt.isBotSession?.(id)) return null
    return rt.chatOwners?.get(id) ?? rt.groupOwners?.get(id)?.botId ?? null
  }
  rt.registerToolGate = ({ tool, allow } = {}) => {
    if (typeof tool !== 'string' || tool === '' || typeof allow !== 'function') throw new Error('registerToolGate takes { tool: string, allow: ({ botId, sessionId }) => boolean }')
    const gate = { tool, allow }
    gates.add(gate)
    rt.qiaoRescopeAll?.()
    let done = false
    return () => {
      if (done) return
      done = true
      gates.delete(gate)
      rt.qiaoRescopeAll?.()
    }
  }
  rt.registerSkillGate = ({ skill, allow } = {}) => {
    if (typeof skill !== 'string' || !SKILL_NAME.test(skill) || typeof allow !== 'function') throw new Error('registerSkillGate takes { skill: a skill name (a-z, 0-9, -), allow: ({ botId, sessionId }) => boolean }')
    const gate = { skill, allow }
    skillGates.add(gate)
    rt.qiaoRescopeAll?.()
    let done = false
    return () => {
      if (done) return
      done = true
      skillGates.delete(gate)
      rt.qiaoRescopeAll?.()
    }
  }
  // 插件的设置改了（工作台开关这种）：Bot 的会话按新的设置重新收一遍工具（闸门多半读设置）。
  rt.qiaoPluginSettingsChanged = () => rt.qiaoRescopeAll?.()

  const api = {
    pluginSettingsOf: (botId, ns) => rt.pluginSettingsOf(botId, ns),
    setPluginSettings: (botId, ns, value) => rt.setPluginSettings(botId, ns, value),
    loadToolGroups: (sessionId, groups) => rt.loadToolGroups(sessionId, groups),
    toolGroupsOf: sessionId => rt.toolGroupsOf?.(sessionId) ?? [],
    botIdOf: sessionId => rt.botIdOf(sessionId),
    roomIdOf: sessionId => rt.roomIdOf(sessionId),
    registerToolGate: gate => rt.registerToolGate(gate),
    registerSkillGate: gate => rt.registerSkillGate(gate),
    // 工作台设计稿 §17：dsh-qiao-workbench 交给判断对照的工作台清单（qiao/work-patterns.js）。
    setWorkbenchCatalog: fn => { rt.qiaoWorkbenchCatalog = typeof fn === 'function' ? fn : undefined },
  }
  ctx.effect(() => {
    const stop = servePending(globalThis, api, error => rt.warn?.('ds-bot: a plugin waiting for qiao-bot failed: %s', error?.message ?? error))
    return () => {
      stop()
      gates.clear()
      skillGates.clear()
    }
  }, 'ds-bot: plugin API for other plugins')
}
