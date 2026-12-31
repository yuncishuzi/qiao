// 「我的设备」搬进设置页（kb design/qiao-devices 方案 B）：dsh-qiao-bot 登记「设备」一页，dsh-qiao-settings 把它排进「账号」组、
// 成员后面；globalThis[Symbol.for("qiao.devices")].open() 打开设置页的这一页，打不开时退回弹窗；页面里每台设备的行和右边的控件，
// 不放说明小字。装载方式同 lead-settings.test.mjs：new Function 跑 client.js，假的 __ModuleLoader__ 和 React，函数组件直接调一次。
//   vendor/dsh/node --test scripts/qiao-bot/devices-page.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BOT = readFileSync(join(ROOT, 'internal', 'app', 'plugins', 'dsh-qiao-bot', 'client.js'), 'utf8')
const SETTINGS = readFileSync(join(ROOT, 'internal', 'app', 'plugins', 'dsh-qiao-settings', 'client.js'), 'utf8')

// 记下每个 useEffect，测试里手动跑（DevicesOpener 挂标记、DevicesSection 读设备列表）。
let effects = []
// client.js 加载时就把 useState 解构走了：换用法只能经这个钩子。
let stateHook = null
const stubReact = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.length <= 1 ? children[0] : children } }),
  Component: class { constructor(props) { this.props = props } },
  Fragment: 'Fragment',
  useRef: init => ({ current: init ?? null }),
  useSyncExternalStore: (_, read) => read(),
  useState: init => stateHook ? stateHook(init) : [typeof init === 'function' ? init() : init, () => {}],
  useEffect: fn => { effects.push(fn) },
  useLayoutEffect: () => {},
  useMemo: make => make(),
  useCallback: fn => fn,
  useContext: () => null,
  createContext: value => ({ Provider: 'Provider', _value: value }),
}
const named = name => ({ [name]: function () { return null } })[name]
const ui = Object.fromEntries(['Button', 'IconButton', 'Dropdown', 'Input', 'Switch', 'Select', 'SettingsGroup', 'SettingsRow', 'SectionTitle', 'Badge', 'Notice', 'Dialog', 'ConfirmDialog', 'Tooltip', 'Link', 'Tag'].map(name => [name, named(name)]))
ui.Icons = { More: named('More'), Trash: named('Trash'), Download: named('Download') }
function loadBot() {
  let exported
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(name => (name === 'react' ? stubReact : name === 'dsh-qiao-ui' ? ui : {})) } } }
  new Function('window', BOT)(window)
  return exported
}
function loadSettings() {
  // 设置壳加载时要 ui.skin（同 scripts/settings/settings.test.mjs：用 dsh-qiao-ui 产物里真的那份）。
  let skin
  const skinLoader = { __ModuleLoader__: { load: ({ factory }) => { skin = factory(name => (name === 'react' ? { createContext: () => ({}), forwardRef: f => f, memo: f => f } : {})) } } }
  new Function('window', 'document', readFileSync(join(ROOT, 'internal', 'app', 'plugins', 'dsh-qiao-ui', 'client.js'), 'utf8'))(skinLoader, undefined)
  const uiStub = { skin: skin.skin, dom: skin.dom, PALETTES: [{ value: 'cocoa' }], DEFAULT_PALETTE: 'cocoa', setPalette() {} }
  let exported
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(name => (name === 'dsh-qiao-ui' ? uiStub : {})) } } }
  new Function('window', SETTINGS)(window)
  return exported.__test
}
const client = loadBot()
const S = loadSettings()
const { DevicesBody, DevicesSection, DevicesOpener, DevicesNavIcon, devicesPageOpener, DEVICES_SECTION, PhoneInstallMore, DICTS } = client.__test
const t = (key, params = {}) => (DICTS.zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]))

function findAll(node, match, out = []) {
  if (Array.isArray(node)) { for (const child of node) findAll(child, match, out); return out }
  if (!node || typeof node !== 'object' || !('type' in node)) return out
  if (match(node)) out.push(node)
  for (const value of Object.values(node.props ?? {})) if (value && typeof value === 'object') findAll(value, match, out)
  return out
}
const is = name => node => typeof node.type === 'function' && node.type.name === name
const text = node => typeof node === 'string' ? node : Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : ''
const source = value => ({ getSnapshot: () => value, subscribe: () => () => {} })

const DEVICES = [
  { id: 'cloud', name: '云电脑', cloud: true, online: false, trust: 'trusted', lastSeenAt: null },
  { id: 'rog', name: 'ROG G16 AIR', online: true, trust: 'trusted' },
  { id: 'new', name: '办公室 iMac', online: true, trust: 'none' },
  { id: 'ask', name: '家里 iMac', online: true, trust: 'asking', code: '4821' },
  { id: 'old', name: 'MacBook Air', online: false, trust: 'none' },
  { id: 'mate', name: 'HUAWEI Mate 80 Pro', phone: true, online: true, trust: 'trusted' },
]
function envOf(state = {}, calls = []) {
  const value = { ready: true, error: null, status: 'online', device: { id: 'me', name: 'Mac Mini' }, devices: DEVICES, allowIncoming: true, trustMode: 'confirm', ...state }
  return {
    calls,
    devices: {
      state: source(value),
      retain: () => { calls.push(['retain']); return () => calls.push(['release']) },
      pair: async id => calls.push(['pair', id]),
      rename: async name => calls.push(['rename', name]),
      setAllow: async on => calls.push(['allow', on]),
      setTrustMode: async mode => calls.push(['trust', mode]),
      remove: async id => calls.push(['remove', id]),
      rejoin: async () => calls.push(['rejoin']),
    },
  }
}
const rowOf = (tree, title) => findAll(tree, is('SettingsRow')).find(row => row.props.title === title)

test('open() 打开设置页的「设备」一页；设置壳或这一页不在时退回弹窗；标记卸下时收回', () => {
  const { handle, instance } = S.createShellStore()
  const slots = (sections, shell = true) => ({ entries: name => name === 'settings.section' ? sections.map(id => ({ options: { id } })) : name === 'sidebar.settings' && shell ? [{ options: {}, store: handle }] : [] })
  // 设置壳和这一页都在：打开设置、停在「设备」
  assert.equal(devicesPageOpener(slots(['qiao-account', DEVICES_SECTION]))(), true)
  assert.deepEqual(instance.getSnapshot(), { open: true, activeId: DEVICES_SECTION })
  instance.actions.close()
  // 这一页没登记、没有设置壳：不动设置页，回 false
  assert.equal(devicesPageOpener(slots(['qiao-account']))(), false)
  assert.equal(devicesPageOpener(slots([DEVICES_SECTION], false))(), false)
  assert.equal(devicesPageOpener({ entries: () => { throw new Error('boom') } })(), false)
  assert.deepEqual(instance.getSnapshot(), { open: false, activeId: undefined })
  // 「在 IM 里聊」的「去接入」：同一个打开器，换成 qiao-im 登记的 IM 机器人分区
  assert.equal(devicesPageOpener(slots(['qiao-account']), 'xmanrui-dsh-im')(), false)
  assert.equal(devicesPageOpener(slots(['qiao-account', 'xmanrui-dsh-im']), 'xmanrui-dsh-im')(), true)
  assert.deepEqual(instance.getSnapshot(), { open: true, activeId: 'xmanrui-dsh-im' })
  instance.actions.close()

  // DevicesOpener 挂的标记：没有 apply 接上设置页时（openDevicesPage 默认 false）退回弹窗（setOpen(true)）。
  const MARK = Symbol.for('qiao.devices')
  const opened = []
  stateHook = init => [typeof init === 'function' ? init() : init, value => opened.push(value)]
  effects = []
  try {
    assert.equal(DevicesOpener({ t, env: envOf() }), null, 'nothing shows until opened')
    const off = effects[0]()
    assert.equal(typeof globalThis[MARK]?.open, 'function', 'the mark contract stays')
    globalThis[MARK].open()
    assert.deepEqual(opened, [true], 'no settings page wired: the dialog opens')
    off()
    assert.equal(globalThis[MARK], undefined)
  } finally {
    stateHook = null
  }
  // 源码：DeviceSwitch 底下那一项、标记的 open 都先试设置页
  assert.match(BOT, /onSelect: \(\) => openDevicesPage\(\) \|\| setSettings\(true\)/)
  assert.match(BOT, /if \(!openDevicesPage\(\)\) setOpen\(true\);/)
})

test('设备页：这台电脑（名字、允许访问、新电脑加入时）；电脑 / 手机两节，电脑标题右边是名额', () => {
  const calls = []
  const tree = DevicesBody({ t, env: envOf({}, calls) })
  const groups = findAll(tree, is('SettingsGroup'))
  assert.equal(groups[0].props.title, '这台电脑')
  assert.equal(groups[0].props.strong, true)
  const name = rowOf(tree, '名字')
  const input = findAll(name, is('Input'))[0]
  assert.equal(input.props.value, 'Mac Mini')
  assert.equal(findAll(name, is('Button')).length, 0, 'no separate save button')
  const allow = findAll(rowOf(tree, '允许其他电脑访问'), is('Switch'))[0]
  assert.equal(allow.props.checked, true)
  const select = findAll(rowOf(tree, '新电脑加入时'), is('Select'))[0]
  assert.equal(select.props.value, 'confirm')
  assert.deepEqual(select.props.options.map(o => [o.value, o.label, o.desc]), [
    ['confirm', '在这台电脑上确认', '对上确认码再放行（推荐）'],
    ['account', '同一账号自动信任', '不用确认；账号被别人登录时对方也能连上'],
  ])
  select.props.onChange('account')
  assert.deepEqual(calls.at(-1), ['trust', 'account'])
  // 同一次画里 useAction 还在忙：重画一次再点开关
  findAll(rowOf(DevicesBody({ t, env: envOf({}, calls) }), '允许其他电脑访问'), is('Switch'))[0].props.onChange(false)
  assert.deepEqual(calls.at(-1), ['allow', false])
  // 访问关着：不出「新电脑加入时」
  assert.equal(rowOf(DevicesBody({ t, env: envOf({ allowIncoming: false }) }), '新电脑加入时'), undefined)
  // 小节标题：电脑 5（右边「已登记 7 / 10 台」）、手机 1
  const titles = findAll(tree, is('SectionTitle'))
  assert.equal(titles.length, 2)
  assert.equal(text(titles[0].props.children), '电脑')
  assert.equal(findAll(titles[0], is('Badge'))[0].props.count, 5)
  assert.equal(text(titles[0].props.actions), '已登记 7 / 10 台')
  assert.equal(text(titles[1].props.children), '手机')
  assert.equal(titles[1].props.actions, undefined)
})

test('名字：回车或离开输入框就存，没改不存，清空了回到原名，Esc 撤回', async () => {
  const calls = []
  // 让输入框里是改过的名字
  stateHook = init => [init === 'Mac Mini' ? '  书房 Mac  ' : typeof init === 'function' ? init() : init, () => {}]
  try {
    const input = findAll(rowOf(DevicesBody({ t, env: envOf({}, calls) }), '名字'), is('Input'))[0]
    input.props.onKeyDown({ key: 'Enter' })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, [['rename', '书房 Mac']])
    input.props.onBlur()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls.length, 2, 'blur saves too (the host keeps the name as it is)')
  } finally {
    stateHook = null
  }
  const same = findAll(rowOf(DevicesBody({ t, env: envOf({}, calls) }), '名字'), is('Input'))[0]
  same.props.onBlur()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 2, 'unchanged name: nothing saved')
  // 清空了、按 Esc：回到原名，不存
  const set = []
  stateHook = init => [init === 'Mac Mini' ? '   ' : typeof init === 'function' ? init() : init, value => set.push(value)]
  try {
    const blank = findAll(rowOf(DevicesBody({ t, env: envOf({}, calls) }), '名字'), is('Input'))[0]
    blank.props.onBlur()
    blank.props.onKeyDown({ key: 'Escape' })
  } finally {
    stateHook = null
  }
  assert.deepEqual(set, ['Mac Mini', 'Mac Mini'])
  assert.equal(calls.length, 2)
})

test('每台一行：设备图块 + 在线点；在线没连接的电脑「连接」，等确认时空着，云电脑没有控件，别的「⋯」里红色「移除」', () => {
  const calls = []
  const tree = DevicesBody({ t, env: envOf({}, calls) })
  const control = title => rowOf(tree, title).props.control
  const row = rowOf(tree, 'ROG G16 AIR')
  assert.equal(row.props.avatar.props.className, 'qbt-remote-device-icon')
  assert.equal(findAll(row.props.avatar, node => node.props?.className === 'qbt-device-dot')[0].props['data-online'], '')
  assert.equal(row.props.desc, '在线')
  assert.equal(control('云电脑'), null)
  const connect = control('办公室 iMac')
  assert.equal(connect.type.name, 'Button')
  assert.equal(text(connect), '连接')
  connect.props.onClick()
  assert.deepEqual(calls.at(-1), ['pair', 'new'])
  assert.equal(control('家里 iMac'), null)
  assert.match(rowOf(tree, '家里 iMac').props.desc, /4821/)
  for (const title of ['ROG G16 AIR', 'MacBook Air', 'HUAWEI Mate 80 Pro']) {
    const menu = control(title)
    assert.equal(menu.type.name, 'Dropdown', title)
    assert.equal(menu.props.trigger.type.name, 'IconButton')
    assert.deepEqual(menu.props.items.map(item => [item.label, item.danger]), [['移除', true]])
  }
  // 电脑的顺序：已连接的在前
  const computerRows = findAll(findAll(tree, is('SettingsGroup'))[1], is('SettingsRow')).map(r => r.props.title)
  assert.deepEqual(computerRows, ['云电脑', 'ROG G16 AIR', '办公室 iMac', '家里 iMac', 'MacBook Air'])
  // 移除走确认框，一句后果
  const confirm = findAll(tree, is('ConfirmDialog'))[0]
  assert.equal(confirm.props.open, false)
  assert.equal(confirm.props.children, '从账号里移除这台设备：它要重新登录才能再连，也不再占设备名额。')
})

test('手机一节：有手机时最后一行「在其他手机上安装」；没有手机时是安装卡片', () => {
  const tree = DevicesBody({ t, env: envOf() })
  const phones = findAll(tree, is('SettingsGroup'))[2]
  assert.equal(findAll(phones, is('PhoneInstallMore')).length, 1)
  const more = PhoneInstallMore({ t })
  assert.equal(more[1].type.name, 'SettingsRow')
  assert.equal(more[1].props.title, '在其他手机上安装')
  assert.equal(typeof more[1].props.onClick, 'function')
  const none = DevicesBody({ t, env: envOf({ devices: DEVICES.filter(d => !d.phone) }) })
  const empty = findAll(none, is('SettingsGroup'))[2]
  assert.equal(findAll(empty, is('PhoneInstallCard')).length, 1)
  assert.equal(findAll(empty, is('PhoneInstallMore')).length, 0)
})

test('不放说明小字：行没有 desc（设备行除外）、没有顶部说明、没有加密页脚和「完成」；被移除、设备满了的提示还在', () => {
  const tree = DevicesBody({ t, env: envOf() })
  for (const title of ['名字', '允许其他电脑访问', '新电脑加入时']) assert.equal(rowOf(tree, title).props.desc, undefined, title)
  const all = JSON.stringify(tree, (key, value) => typeof value === 'function' ? value.name : value)
  for (const gone of ['remote.settingsHow', '同一个账号、同一个工作区', '端到端加密', '完成', '其他电脑上显示这个名字', '关掉后，其他电脑连不上']) assert.ok(!all.includes(gone), gone)
  for (const key of ['remote.settingsHow', 'remote.done', 'remote.nameHint', 'remote.allowHint']) assert.equal(DICTS.zh[key], undefined, `${key} is gone from the dictionary`)
  const revoked = DevicesBody({ t, env: envOf({ status: 'revoked' }) })
  assert.equal(findAll(revoked, is('Notice'))[0].props.children, t('remote.revoked'))
  const limit = DevicesBody({ t, env: envOf({ status: 'limit' }) })
  assert.equal(findAll(limit, is('Notice'))[0].props.children, t('remote.limit'))
})

test('设置页里的那一页读着设备列表；弹窗和设置页是同一份内容', () => {
  const env = envOf()
  effects = []
  const page = DevicesSection({ t, env })
  assert.equal(page.props.children.type, DevicesBody)
  const release = effects[0]()
  assert.deepEqual(env.calls, [['retain']])
  release()
  assert.match(BOT, /function DevicesDialog\(\{ t, env, onClose \}\) \{\n\t+return h\(ui\.Dialog, \{[^\n]*h\(DevicesBody, \{ t, env \}\)\);/)
  assert.doesNotMatch(BOT, /RemoteSettings/)
})
