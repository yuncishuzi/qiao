// 助手侧栏（2026-11-28，kb design/qiao-bot-detail-panel）：四个标签（任务、技能、记忆、文件），技能、记忆是原来抽屉的内容，
// 「当天整理」点进去在侧栏里换页（整理正文 + 准备的材料，材料用聊天里同样的文件卡打开）。
// 装载方式同 preview-labels.test.mjs：new Function 跑 client.js，元素是 { type, props } 的假 React，按顺序预置 useState。
// Run with the runtime's Node: vendor/dsh/node --test scripts/qiao-bot/bot-panel.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'internal', 'app', 'plugins', 'dsh-qiao-bot', 'client.js')
const stubReact = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.length <= 1 ? children[0] : children } }),
  Component: class { constructor(props) { this.props = props } },
  Fragment: 'Fragment',
  useRef: () => ({ current: null }),
  useSyncExternalStore: (_, read) => read(),
  useState: (init) => [hookAt < hookPlan.length ? hookPlan[hookAt++] : (hookAt++, typeof init === 'function' ? init() : init), () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: (make) => make(),
  useCallback: (fn) => fn,
}
let hookPlan = []
let hookAt = 0
const renderWith = (component, props, plan = []) => {
  hookPlan = plan
  hookAt = 0
  return component(props)
}
const findAll = (node, match, out = []) => {
  if (Array.isArray(node)) { for (const child of node) findAll(child, match, out); return out }
  if (!node || typeof node !== 'object' || !('type' in node)) return out
  if (match(node)) out.push(node)
  findAll(node.props?.children, match, out)
  return out
}
const textOf = (node) => Array.isArray(node) ? node.map(textOf).join('') : node && typeof node === 'object' ? textOf(node.props?.children) : node === null || node === undefined || node === false ? '' : String(node)
let exported
// dsh-qiao-ui 的替身：组件名就是元素类型（字符串 "ui.Segmented"、"ui.IconButton"…），渲染树照样能查（同 scripts/bot/relation-graph.test.mjs）。
const stubUi = new Proxy({}, { get: (_, key) => (key === 'Icons' ? new Proxy({}, { get: (__, icon) => `ui.Icons.${String(icon)}` }) : key === 'toast' ? () => {} : `ui.${String(key)}`) })
new Function('window', readFileSync(CLIENT, 'utf8'))({ __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === 'react' ? stubReact : name === 'dsh-qiao-ui' ? stubUi : {})) } } })
const { BotPanel, TidyPage, MemoryDrawer, SkillsDrawer, DICTS, PANEL_TABS, PanelResizer, MemoryGraphLayer, RoomPanel, RoomInfo, BotFiles, ROOM_PANEL_TABS } = exported.__test
const t = (key, params = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]))
const source = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} })
const BOT = { id: 'b1', sessionId: 'b1-chat', name: '小巧', role: '秘书' }
const envOf = ({ memory = true, actions = {} } = {}) => ({
  team: { roster: source({ readOnly: null, memory, mainBotIds: ['b1'], byId: { b1: BOT }, bots: [BOT] }), live: source({ work: { board: [] } }), actions },
  markdownLabels: () => ({}),
  open: (...args) => opened.push(args),
})
let opened = []
const panelProps = (over = {}) => ({ t, env: envOf(), bot: BOT, state: { state: 'idle' }, statusLabel: '空闲', tab: 'tasks', onTab() {}, onClose() {}, ...over })
const ofType = (type) => (node) => node.type === type
// 四个标签是 qiao-ui 的 Segmented：每项 { value, icon, label }，选中的是 value。
const tabsOf = (tree) => findAll(tree, ofType('ui.Segmented')).filter((node) => node.props.className === 'qbt-bp-seg').flatMap((node) => node.props.options.map((option) => ({ ...option, selected: option.value === node.props.value })))
// 图标按钮是 qiao-ui 的 IconButton：名字在 label 上（它自己转成 aria-label 和提示）。
const named = (name) => (node) => node.props?.['aria-label'] === name || (node.type === 'ui.IconButton' && node.props?.label === name)

test('the panel: settings and close at the top, a big avatar with a pen, four tabs with icon and text', () => {
  opened = []
  const tree = renderWith(BotPanel, panelProps())
  assert.equal(tree.type, 'aside')
  const tabs = tabsOf(tree)
  assert.deepEqual(tabs.map((tab) => textOf(tab.label)), ['任务', '技能', '记忆', '文件'])
  assert.deepEqual(PANEL_TABS, ['tasks', 'skills', 'memory', 'files'])
  assert.deepEqual(tabs.map((tab) => tab.selected), [true, false, false, false])
  for (const tab of tabs) assert.ok(tab.icon && textOf(tab.label), 'an icon and the text')
  const avatar = findAll(tree, (node) => node.props?.size === 104)
  assert.equal(avatar.length, 1)
  const pen = findAll(tree, named(t('panel.changeLook')))[0]
  pen.props.onClick()
  const settings = findAll(tree, named(t('panel.settings')))[0]
  settings.props.onClick()
  assert.deepEqual(opened, [['b1', 'settings'], ['b1', 'settings']])
  // No old detail rows (模型、工作文件夹……).
  assert.doesNotMatch(textOf(tree), /模型|工作文件夹|加入时间/)
  // Memory off for the team: no 记忆 tab.
  assert.deepEqual(tabsOf(renderWith(BotPanel, panelProps({ env: envOf({ memory: false }) }))).map((tab) => textOf(tab.label)), ['任务', '技能', '文件'])
})

test('the 技能 and 记忆 tabs are the drawers\' content, without the drawer and its scrim', () => {
  const skills = renderWith(BotPanel, panelProps({ tab: 'skills', focus: '周报格式', seq: 3 }))
  const drawer = findAll(skills, ofType(SkillsDrawer))[0]
  assert.equal(drawer.props.page, true)
  assert.equal(drawer.props.focus, '周报格式')
  const memory = renderWith(BotPanel, panelProps({ tab: 'memory', seq: 4 }))
  const mem = findAll(memory, ofType(MemoryDrawer))[0]
  assert.equal(mem.props.panel, true)
  assert.equal(mem.props.id, 'b1')
  // The memory content as a panel: no scrim, no drawer, no ask box (removed 11-29, 174bf8ce), no note under the list.
  const view = { entries: [{ scope: 'own', topic: '关于你', text: '周报每周一上午发' }] }
  const body = renderWith(MemoryDrawer, { t, env: envOf(), id: 'b1', name: '小巧', group: false, panel: true, onClose() {} }, [view, null, 'own', null, '', null])
  assert.equal(body.props.className, 'qbt-mem-panel')
  assert.equal(findAll(body, (node) => node.props?.className === 'qbt-scrim' || node.props?.className === 'qbt-drawer').length, 0)
  assert.equal(findAll(body, (node) => node.props?.className === 'qbt-mem-ask').length, 0)
  assert.equal(findAll(body, (node) => textOf(node) === t('memory.local')).length, 0)
  assert.match(textOf(body), /周报每周一上午发/)
  // The drawer itself is unchanged (phones, groups): qiao-ui's Drawer (it brings its own scrim).
  const old = renderWith(MemoryDrawer, { t, env: envOf(), id: 'b1', name: '小巧', group: false, onClose() {} }, [view, null, 'own', null, '', null])
  assert.equal(findAll(old, (node) => node.props?.className === 'qbt-drawer').length, 1)
  assert.equal(findAll(old, (node) => textOf(node) === t('memory.local')).length, 1)
})

test('the 整理 page: back, the day as title, close; the day\'s log as Markdown, then the prepared files as file cards of the Bot\'s own chat', () => {
  let back = 0
  const value = { day: '2026-11-27', path: '/home/idle-prep/bots/b1/整理/2026-11-27.md', text: '# 做了什么\n\n---\n\n# 晚上那段', files: [{ path: '/home/idle-prep/bots/b1/准备/报价.md', name: '报价.md', for: '回复客户报价' }] }
  const page = renderWith(TidyPage, { t, env: envOf(), bot: BOT, day: '2026-11-27', onBack: () => back++, onClose() {} }, [value, null])
  assert.match(textOf(page), /11月27日 整理/)
  findAll(page, named(t('panel.back')))[0].props.onClick()
  assert.equal(back, 1)
  const markdown = findAll(page, (node) => typeof node.props?.text === 'string' && node.props.text.includes('晚上那段'))
  assert.equal(markdown.length, 1)
  assert.match(textOf(page), /准备的材料/)
  const cards = findAll(page, (node) => node.props?.file?.path?.endsWith('报价.md'))
  assert.equal(cards.length, 1)
  assert.deepEqual(cards[0].props.file, { path: value.files[0].path, name: '报价.md', sessionId: 'b1-chat', description: '为：回复客户报价' })
  // No files: no heading either.
  const bare = renderWith(TidyPage, { t, env: envOf(), bot: BOT, day: '2026-11-27', onBack() {}, onClose() {} }, [{ ...value, files: [] }, null])
  assert.doesNotMatch(textOf(bare), /准备的材料/)
})

test('the panel strings exist in zh and en', () => {
  for (const key of Object.keys(DICTS.zh).filter((name) => name.startsWith('panel.'))) assert.equal(typeof DICTS.en[key], 'string', key)
  assert.equal(DICTS.zh['panel.tab.memory'], '记忆')
})

test('the top (tools, avatar, name, tabs) stays; only the tab content scrolls; the resize handle on the left edge', () => {
  const steps = []
  const resize = { width: 400, max: () => 640, drag() {}, done: (width) => steps.push(width) }
  const tree = renderWith(BotPanel, panelProps({ resize }))
  const top = findAll(tree, (node) => node.props?.className === 'qbt-bp-top')[0]
  const scroll = findAll(tree, (node) => node.props?.className === 'qbt-bp-scroll')[0]
  assert.equal(tabsOf(top).length, 4, 'the tabs are in the fixed top')
  assert.equal(findAll(top, (node) => node.props?.size === 104).length, 1)
  assert.equal(tabsOf(scroll).length, 0)
  assert.equal(typeof scroll.props.onScroll, 'function')
  const handle = findAll(tree, ofType(PanelResizer))[0]
  assert.ok(handle)
  // 抓手是 qiao-ui 的 ResizeHandle（左边）：separator、Tab、方向键 / Home / End、双击复原由组件给；这里只核对接线。
  const el = findAll(renderWith(PanelResizer, { t, resize }), ofType('ui.ResizeHandle'))[0]
  assert.equal(el.props.edge, 'left')
  assert.equal(el.props.label, '调整侧栏宽度')
  assert.equal(el.props.width, 400)
  assert.equal(el.props.max, 640)
  el.props.onResize(432)
  el.props.onResize(null)
  assert.deepEqual(steps, [432, null])
})

test('the 关系图 of the panel\'s 记忆 opens the big layer instead of drawing in the column; the layer refits and closes', async () => {
  const graphs = []
  const view = { entries: [{ scope: 'own', topic: '项目', text: 'Qiao 发版前先跑兼容测试' }, { scope: 'team', topic: '关于你', text: '周报每周一发' }] }
  const body = renderWith(MemoryDrawer, { t, env: envOf(), id: 'b1', name: '小巧', group: false, panel: true, onGraph: (value) => graphs.push(value), onClose() {} }, [view, null, 'own', null, '', null, 'list'])
  // 列表/关系图是一个带图标的小按钮（2bef180d），不是分段器。
  const graphTab = findAll(body, (node) => node.props?.className === 'qbt-mem-graph-btn')[0]
  graphTab.props.onClick()
  assert.equal(graphs.length, 1)
  assert.deepEqual(graphs[0].layers, ['own', 'team'])
  assert.equal(graphs[0].entries.length, 2)
  let closed = 0
  const layer = renderWith(MemoryGraphLayer, { t, name: '小巧', entries: view.entries, layers: ['own', 'team'], onClose: () => closed++ })
  assert.equal(layer.props.className, 'qbt-graph-layer')
  const graph = findAll(layer, (node) => node.props?.refit === true)
  assert.equal(graph.length, 1, 'the big graph refits to its size')
  findAll(layer, named(t('detail.close')))[0].props.onClick()
  assert.equal(closed, 1)
  // 图里删一条：大图层拿到的是侧栏的 forget（删完侧栏列表跟着换）；只读时没有。
  assert.equal(typeof graphs[0].forget, 'function')
  assert.equal(findAll(layer, (node) => typeof node.props?.onForget === 'function').length, 0, 'no forget given: the layer draws no delete')
  let shut = 0
  const withForget = renderWith(MemoryGraphLayer, { t, name: '小巧', entries: view.entries, layers: ['own'], forget: async () => ({ entries: [{ scope: 'team', topic: '关于你', text: '周报每周一发' }] }), onClose: () => shut++ })
  const onForget = findAll(withForget, (node) => typeof node.props?.onForget === 'function')
  assert.equal(onForget.length, 1)
  // 这一层（own）删空了：图层关掉，不留空图（剩下的 team 不在这张图里）。
  await onForget[0].props.onForget(view.entries[0])
  assert.equal(shut, 1)
  // 这一层还剩记忆：图层留着。
  const kept = renderWith(MemoryGraphLayer, { t, name: '小巧', entries: view.entries, layers: ['own', 'team'], forget: async () => ({ entries: [view.entries[1]] }), onClose: () => shut++ })
  await findAll(kept, (node) => typeof node.props?.onForget === 'function')[0].props.onForget(view.entries[0])
  assert.equal(shut, 1, 'memories left in these layers: the layer stays open')
})

// 用户 2026-11-30：切 Bot 右侧栏出现会跳一下。新挂载的 BotChat 先按「这个助手上次的任务有没有东西 / 上一个助手侧栏开没开」摆好，读完再纠正。
test('switching Bots: the panel starts as last seen for that Bot, else as the previous Bot had it; closed by preference stays closed', () => {
  const { panelStartOpen } = exported.__test
  const seen = { has: new Map([['a', true], ['b', false]]), lastOpen: true }
  assert.equal(panelStartOpen({ pref: null, botId: 'a', seen }), true)
  assert.equal(panelStartOpen({ pref: null, botId: 'b', seen }), false)
  assert.equal(panelStartOpen({ pref: null, botId: 'new', seen }), true)
  assert.equal(panelStartOpen({ pref: null, botId: 'new', seen: { ...seen, lastOpen: false } }), false)
  assert.equal(panelStartOpen({ pref: { open: false }, botId: 'a', seen }), false)
  // 窗口窄（聊天页不到 860）时本来就不自动开：先开着再滑走就是新的跳动。
  assert.equal(panelStartOpen({ pref: null, botId: 'a', seen: { ...seen, width: 700 } }), false)
  assert.equal(panelStartOpen({ pref: null, botId: 'a', seen: { ...seen, width: 1200 } }), true)
})

test('the panel slides in and out; the chat\'s room for it animates only while opening or closing', () => {
  const { PANEL_MOTION_MS, BotPanel } = exported.__test
  assert.ok(PANEL_MOTION_MS >= 200 && PANEL_MOTION_MS <= 300)
  const css = readFileSync(CLIENT, 'utf8')
  assert.match(css, /\.qbt-bp\[data-motion=enter\]\{animation:qbt-bp-in/)
  assert.match(css, /\.qbt-bp\[data-motion=leave\]\{animation:qbt-bp-out[^}]*forwards/)
  assert.match(css, /\.qbt-page\[data-bp-motion\]\{[^}]*transition:padding-right/)
  assert.match(css, /prefers-reduced-motion:reduce\)\{\.qbt-bp\[data-motion\]\{animation:none\}/)
  assert.equal(typeof BotPanel, 'function')
})

// 用户 2026-11-30：进来先没有「当天整理」，马上多出来，跳一下。读到的按团队记着，新挂载的先拿它画。
test('panel data is kept per team, so a remounted panel starts with what was last read', () => {
  const { panelData } = exported.__test
  const env = { team: {} }
  const data = panelData(env)
  assert.equal(data.done, null)
  data.tidy.set('bot-a', [{ day: '2026-11-29' }])
  data.done = []
  assert.equal(panelData(env), data, 'same team, same cache')
  assert.deepEqual(panelData(env).tidy.get('bot-a'), [{ day: '2026-11-29' }])
  assert.notEqual(panelData({ team: {} }), data, 'another computer\'s team has its own')
  assert.equal(panelData({}).done, null, 'no team: nothing cached, nothing thrown')
})

// 用户 2026-11-30：技能、记忆没同步过来时显示同步动画，不先露出空列表或「正在准备团队…」。
test('skills and memory not read yet show the spinning sync mark with 正在同步…', () => {
  const { SyncLoading } = exported.__test
  const node = SyncLoading({ t: (key) => DICTS.zh[key] })
  assert.equal(node.props.className, 'qbt-sync')
  assert.equal(node.props.role, 'status')
  assert.equal(textOf(node), '正在同步…')
  assert.equal(DICTS.en['panel.syncing'], 'Syncing…')
  const css = readFileSync(CLIENT, 'utf8')
  assert.match(css, /\.qbt-sync svg\{animation:qbt-handoff-spin/)
  assert.ok(!/h\(Shimmer, \{ key: "w" \}, t\("team\.loading"\)\)/.test(css), 'skills no longer say 正在准备团队')
})

// 群侧栏（用户 2026-12-03：群里交付的文件没有侧栏可以查看）：同助手侧栏的样子，标签是「成员」「文件」「记忆」。
const ROOM = { id: 'r1', name: '周会', members: ['b1', 'b2'], memberSessions: { b1: 'seat-b1' } }
const B2 = { id: 'b2', name: '小研', role: '研究' }
const roomEnv = ({ memory = true, openAt = [] } = {}) => ({
  team: { roster: source({ readOnly: null, memory, mainBotIds: ['b1'], byId: { b1: BOT, b2: B2 }, bots: [BOT, B2], rooms: [ROOM] }), live: source({ work: { board: [] }, memoryNews: {} }), actions: {} },
  markdownLabels: () => ({}),
  open: (...args) => opened.push(args),
  openAt: (...args) => openAt.push(args),
})
const roomProps = (over = {}) => ({ t, env: roomEnv(), room: ROOM, members: [BOT, B2], people: [], work: [], asking: new Set(), state: { state: 'idle' }, tab: 'members', onTab() {}, onClose() {}, ...over })

test('the group panel: group settings and close, the members\' faces, name, status and count, three tabs; each tab\'s content', () => {
  opened = []
  assert.deepEqual(ROOM_PANEL_TABS, ['members', 'files', 'memory'])
  const tree = renderWith(RoomPanel, roomProps())
  assert.equal(tree.type, 'aside')
  assert.match(tree.props.className, /qbt-bp/)
  const tabs = tabsOf(tree)
  assert.deepEqual(tabs.map((tab) => textOf(tab.label)), ['成员', '文件', '记忆'])
  assert.deepEqual(tabs.map((tab) => tab.selected), [true, false, false])
  for (const tab of tabs) assert.ok(tab.icon && textOf(tab.label), 'an icon and the text')
  assert.match(textOf(tree), /周会/)
  assert.match(textOf(tree), /2 位成员/)
  assert.ok(!textOf(tree).includes(t('field.modeAll')), 'the reply mode is in the info card, not under the name')
  findAll(tree, named(t('panel.roomSettings')))[0].props.onClick()
  assert.deepEqual(opened, [['r1', 'settings']])
  const info = findAll(tree, ofType(RoomInfo))[0]
  assert.equal(info.props.onMemory, undefined)
  const files = findAll(renderWith(RoomPanel, roomProps({ tab: 'files' })), ofType(BotFiles))[0]
  assert.equal(files.props.room, ROOM)
  assert.equal(files.props.bot, undefined)
  const memory = findAll(renderWith(RoomPanel, roomProps({ tab: 'memory', focus: '周报', seq: 2 })), ofType(MemoryDrawer))[0]
  assert.equal(memory.props.id, 'r1')
  assert.equal(memory.props.group, true)
  assert.equal(memory.props.panel, true)
  assert.equal(memory.props.focus, '周报')
  const off = renderWith(RoomPanel, roomProps({ env: roomEnv({ memory: false }), tab: 'memory' }))
  assert.deepEqual(tabsOf(off).map((tab) => textOf(tab.label)), ['成员', '文件'])
  assert.equal(tabsOf(off)[0].selected, true)
})

test('the group members tab: members, group info and notice cards; rows open the Bot; no settings button, no memory row', () => {
  opened = []
  const notice = '周一 9 点开会\n带上周报'
  const panel = renderWith(RoomInfo, { t, env: roomEnv(), room: { ...ROOM, notice, mode: 'admin', admin: 'b1', workDir: '/Users/me/周会' }, members: [BOT, B2], people: [{ account: 'a1', name: '林知', role: 'viewer' }], work: [{ botId: 'b2' }], asking: new Set() })
  const groups = findAll(panel, ofType('ui.SettingsGroup'))
  assert.deepEqual(groups.map((group) => textOf(group.props.title)), ['成员3', '群信息'])
  assert.ok(groups.every((group) => group.props.strong))
  const [memberRows, infoRows] = groups.map((group) => findAll(group, ofType('ui.SettingsRow')))
  assert.deepEqual(memberRows.map((row) => row.props.title), ['小巧', '小研', '林知'])
  assert.deepEqual(memberRows.map((row) => textOf(row.props.control)), ['空闲', '在工作', '只看'])
  assert.equal(findAll(memberRows[1].props.control, ofType('ui.Status'))[0].props.tone, 'busy')
  memberRows[1].props.onClick()
  assert.deepEqual(opened, [['b2']])
  assert.equal(memberRows[2].props.onClick, undefined, 'people rows are not links')
  assert.deepEqual(infoRows.map((row) => row.props.title), [t('detail.mode'), t('detail.admin'), t('detail.folder')])
  assert.equal(textOf(infoRows[0].props.control), t('field.modeAdmin'))
  assert.equal(infoRows[2].props.control.props.title, '/Users/me/周会')
  const card = findAll(panel, (node) => node.props?.notice !== undefined)[0]
  assert.equal(card.props.notice, notice)
  assert.ok(!textOf(panel).includes(t('detail.roomSettings')))
  assert.equal(findAll(panel, ofType('ui.Button')).length, 0)
  const bare = renderWith(RoomInfo, { t, env: roomEnv(), room: ROOM, members: [BOT], work: [], asking: new Set() })
  assert.equal(findAll(bare, (node) => node.props?.notice !== undefined).length, 0, 'no notice, no card')
})

test('the group files tab: who handed each file (a deleted Bot by the name the host kept), back to the group\'s message with that member', () => {
  const openAt = []
  const env = roomEnv({ openAt })
  const file = { path: '/w/周报.md', name: '周报.md', time: Date.parse('2026-12-03T10:00:00'), sessionId: 'seat-b1', seq: 7, turn: 2, botId: 'b2', description: '周报', ask: '做周报', missing: false }
  const picture = { ...file, path: '/w/人流.png', name: '人流.png', seq: 8 }
  const plan = (files, viewing = null) => [files, false, '', 'all', viewing, null, new Set(), new Set()]
  const tree = renderWith(BotFiles, { t, env, room: ROOM }, plan([file, picture]))
  // On the picture (its corner) and on the doc row (the ListItem's meta, before the time).
  const whoOf = (node) => findAll([node, ...findAll(node, ofType('ui.ListItem')).map((item) => item.props.meta)], (el) => el.props?.className === 'qbt-bf-who')
  const who = whoOf(tree)
  assert.equal(who.length, 2, 'on the doc row and on the picture')
  assert.ok(who.every((el) => el.props.title === '小研'))
  const own = renderWith(BotFiles, { t, env: envOf(), bot: BOT }, plan([{ ...file, botId: undefined }]))
  assert.equal(whoOf(own).length, 0)
  const gone = renderWith(BotFiles, { t, env, room: ROOM }, plan([{ ...file, botId: 'b-gone', botName: '林知' }]))
  assert.equal(whoOf(gone)[0].props.title, '林知')
  const viewing = { url: 'x', name: picture.name, path: picture.path, file: picture }
  const big = renderWith(BotFiles, { t, env, room: ROOM }, plan([file, picture], viewing))
  const caption = findAll(big, (node) => typeof node.props?.caption === 'function')[0].props.caption(viewing)
  assert.match(textOf(caption[0]), /小研交给你/)
  caption[1].props.onClick()
  assert.deepEqual(openAt, [['r1', { sessionId: 'seat-b1', seq: 8, time: file.time, turn: 2, botId: 'b2' }]])
})

test('group panel strings in zh and en; it starts closed, and once opened in a group, groups open with it while the chat has room', () => {
  for (const key of ['panel.tab.members', 'panel.roomSettings']) {
    assert.equal(typeof DICTS.zh[key], 'string', key)
    assert.equal(typeof DICTS.en[key], 'string', key)
  }
  const { roomPanelStartOpen, panelPrefOf } = exported.__test
  assert.equal(roomPanelStartOpen({ pref: null, seen: { width: 0 } }), false)
  assert.equal(roomPanelStartOpen({ pref: { open: true }, seen: { width: 1400 } }), false, 'the Bot panel\'s open is not the group\'s')
  assert.equal(roomPanelStartOpen({ pref: { room: true }, seen: { width: 0 } }), true)
  assert.equal(roomPanelStartOpen({ pref: { room: true }, seen: { width: 1400 } }), true)
  assert.equal(roomPanelStartOpen({ pref: { room: true }, seen: { width: 700 } }), false)
  assert.deepEqual(panelPrefOf({ open: false, room: true, width: 400 }), { open: false, hinted: false, width: 400, room: true })
  assert.deepEqual(panelPrefOf({ room: 'yes' }), { open: true, hinted: false })
})

// 后台的事连续三次没做成（kb rule-packs spec §19.4 第 11 条，qiao-bot 的 qiao/background-health.js）：状态下面一行，做成一次就没了。
test('background work failed three times in a row: one line under the status, gone when it works again', () => {
  const { BackgroundTrouble, backgroundTroubleText } = exported.__test
  const envWith = (live) => ({ ...envOf(), team: { ...envOf().team, live: source(live) } })
  const lineOf = (tree) => findAll(tree, ofType(BackgroundTrouble))[0]
  const failing = { work: { board: [] }, backgroundTrouble: { b1: [{ kind: 'memory-tidy', count: 4, since: 1, at: 2 }, { kind: 'daily-review', count: 3, since: 1, at: 2 }], other: [{ kind: 'learning', count: 9 }] } }
  const line = lineOf(renderWith(BotPanel, panelProps({ env: envWith(failing) })))
  assert.ok(line, 'the panel holds the line')
  const shown = line.type(line.props)
  assert.equal(shown.props.role, 'status')
  assert.equal(textOf(shown), '整理记忆、每日复盘连续 3 次没做成')
  // Nothing failing (or only another Bot's): no line.
  const quiet = lineOf(renderWith(BotPanel, panelProps({ env: envWith({ work: { board: [] }, backgroundTrouble: { other: failing.backgroundTrouble.other } }) })))
  assert.equal(quiet.type(quiet.props), null)
  assert.equal(backgroundTroubleText(t, []), null)
  assert.equal(backgroundTroubleText(t, [{ kind: 'learning', count: 5 }]), '从工作里学连续 5 次没做成')
  for (const kind of ['memory-review', 'memory-tidy', 'corrections', 'learning', 'daily-review']) {
    assert.ok(exported.__test.DICTS.zh[`panel.bg.${kind}`] && exported.__test.DICTS.en[`panel.bg.${kind}`], kind)
  }
})
