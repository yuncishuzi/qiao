// 设置页的两行（2026-11-25）：团队设置里「做事方式：快速 / 严格」（prefs.taskSheet），每个助理自己设置页里的
// 工作方式（bot.lead，助理身份打开才有）。装载方式同 preview-labels.test.mjs：new Function 跑 client.js，
// 假的 __ModuleLoader__ 和 React，函数组件直接调一次，看画出的元素。
//   vendor/dsh/node --test scripts/qiao-bot/lead-settings.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SOURCE = readFileSync(join(ROOT, 'internal', 'app', 'plugins', 'dsh-qiao-bot', 'client.js'), 'utf8')

const stubReact = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.length <= 1 ? children[0] : children } }),
  Component: class { constructor(props) { this.props = props } },
  Fragment: 'Fragment',
  useRef: () => ({ current: null }),
  useSyncExternalStore: (_, read) => read(),
  useState: init => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: make => make(),
  useCallback: fn => fn,
  useContext: () => null,
  createContext: value => ({ Provider: 'Provider', _value: value }),
}
const primitives = { Switch: function Switch() { return null }, Button: function Button() { return null }, Menu: function Menu() { return null } }
function load() {
  let exported
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(name => (name === 'react' ? stubReact : name === '@deepseek-ai/dsh-client-ui-primitives' ? primitives : name === 'dsh-qiao-ui' ? primitives : {})) } } }
  new Function('window', SOURCE)(window)
  return exported
}
const client = load()
const { TeamBots, BotSettings, DICTS, indexRoster, leadPlace, botLeadLevel } = client.__test
const t = (key, params = {}) => (DICTS.zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]))

function findAll(node, match, out = []) {
  if (Array.isArray(node)) { for (const child of node) findAll(child, match, out); return out }
  if (!node || typeof node !== 'object' || !('type' in node)) return out
  if (match(node)) out.push(node)
  findAll(node.props?.children, match, out)
  return out
}
const rowNamed = (tree, label) => findAll(tree, node => typeof node.type === 'function' && node.type.name === 'Row' && node.props.label === label)
const dropdownIn = row => findAll(row.props.children, node => typeof node.type === 'function' && node.type.name === 'Dropdown')[0]
const source = value => ({ getSnapshot: () => value, subscribe: () => () => {} })

const BOTS = [{ id: 'm1', name: '小巧', role: '助理', createdAt: 1 }, { id: 'b2', name: 'Writer', role: '写作', createdAt: 2 }]
function envOf(roster, calls = []) {
  return {
    team: {
      roster: source(indexRoster({ ready: true, bots: BOTS, rooms: [], mainBotIds: ['m1'], readOnly: null, prefs: {}, ...roster })),
      live: source({ activity: {}, work: { bots: {}, rooms: {} }, memoryNews: {} }),
      actions: { approvalRules: async () => [], memoryView: async () => ({ items: [] }), setPrefs: async (patch) => calls.push(['set-prefs', patch]), updateBot: async (id, patch) => calls.push(['update-bot', id, patch]), setMain: async () => {}, setFlags: async () => {} },
    },
    view: source({}),
    dialog: { set: () => {} },
    open: () => {},
  }
}

test('做事方式 in the team settings: one row, 快速 / 严格 in the dropdown, the chosen level\'s short line under it', () => {
  const calls = []
  const off = TeamBots({ t, env: envOf({ prefsKnown: ['brief', 'lead', 'leadStrict', 'taskSheet'] }, calls) })
  const [row] = rowNamed(off, '做事方式')
  assert.ok(row, 'the row shows')
  assert.equal(rowNamed(off, '任务单调度').length, 0, 'the old switch is gone')
  assert.equal(row.props.hint, '随叫随做，先给结果')
  const dropdown = dropdownIn(row)
  assert.equal(dropdown.props.value, 'fast')
  assert.deepEqual(dropdown.props.options, [{ value: 'fast', label: '快速' }, { value: 'strict', label: '严格' }])
  assert.equal(findAll(row, node => node.type?.name === 'Switch').length, 0)
  dropdown.props.onChange('strict')
  assert.deepEqual(calls.at(-1), ['set-prefs', { taskSheet: true }])

  const on = TeamBots({ t, env: envOf({ prefsKnown: ['brief', 'lead', 'leadStrict', 'taskSheet'], prefs: { taskSheet: true } }, calls) })
  const [strict] = rowNamed(on, '做事方式')
  assert.equal(strict.props.hint, '派活写清标准，做完先验收再汇报')
  assert.equal(dropdownIn(strict).props.value, 'strict')
  dropdownIn(strict).props.onChange('fast')
  assert.deepEqual(calls.at(-1), ['set-prefs', { taskSheet: false }])

  // A host that does not know the task sheet: no row.
  assert.equal(rowNamed(TeamBots({ t, env: envOf({ prefsKnown: ['brief', 'lead', 'leadStrict'] }) }), '做事方式').length, 0)
})

const NEW_HOST = ['brief', 'lead', 'leadStrict', 'taskSheet', 'leadPerBot']
const OLD_HOST = ['brief', 'lead', 'leadStrict', 'taskSheet']

test('工作方式 leaves the team settings when the host keeps it per 助理; a host from before still shows the team row', () => {
  assert.equal(leadPlace({ prefsKnown: NEW_HOST }), 'bot')
  assert.equal(leadPlace({ prefsKnown: OLD_HOST }), 'team')
  assert.equal(leadPlace({ prefsKnown: ['brief'] }), null)
  assert.equal(leadPlace({}), null)
  assert.equal(rowNamed(TeamBots({ t, env: envOf({ prefsKnown: NEW_HOST }) }), '小巧的派活方式').length, 0)
  const calls = []
  const [old] = rowNamed(TeamBots({ t, env: envOf({ prefsKnown: OLD_HOST, prefs: { lead: 'dispatch' } }, calls) }), '小巧的派活方式')
  assert.ok(old, 'an older host (another computer reached remotely) keeps the team row')
  assert.equal(dropdownIn(old).props.value, 'dispatch')
  dropdownIn(old).props.onChange('strict')
  assert.deepEqual(calls.at(-1), ['set-prefs', { lead: 'strict' }])
  assert.equal(client.mobile.leadPlace, leadPlace)
  assert.equal(client.mobile.botLeadLevel, botLeadLevel)
})

test('工作方式 in a 助理\'s own settings: only while its 助理 role is on, with the level the host says it works at', () => {
  const settingsOf = (id, roster, calls) => {
    const env = envOf(roster, calls)
    return BotSettings({ t, env, bot: env.team.roster.getSnapshot().byId[id] })
  }
  const calls = []
  const roster = { prefsKnown: NEW_HOST, mainBotIds: ['m1', 'b2'], bots: [{ ...BOTS[0], lead: 'strict' }, { ...BOTS[1], lead: 'auto' }] }
  const [row] = rowNamed(settingsOf('m1', roster, calls), '派活方式')
  assert.ok(row)
  assert.equal(row.props.hint, DICTS.zh['lead.how.strict'].replace('{name}', '小巧'))
  const dropdown = dropdownIn(row)
  assert.equal(dropdown.props.value, 'strict')
  assert.deepEqual(dropdown.props.options.map(option => option.label), ['也能干活', '少干活', '只派活'])
  dropdown.props.onChange('dispatch')
  assert.deepEqual(calls.at(-1), ['update-bot', 'm1', { lead: 'dispatch' }])
  // The second 助理 has its own.
  assert.equal(dropdownIn(rowNamed(settingsOf('b2', roster), '派活方式')[0]).props.value, 'auto')
  // Not a 助理: no row; nor with a host that still keeps it for the team.
  assert.equal(rowNamed(settingsOf('b2', { ...roster, mainBotIds: ['m1'] }), '派活方式').length, 0)
  assert.equal(rowNamed(settingsOf('m1', { ...roster, prefsKnown: OLD_HOST }), '派活方式').length, 0)
  assert.equal(botLeadLevel({ prefsKnown: NEW_HOST, mainBotIds: ['m1'] }, { id: 'm1' }), 'auto', 'no level sent: 也能干活')
  assert.equal(DICTS.en['lead.own'], 'Delegation')
})

test('工作过程 in the team settings: 详细 / 简洁 / 极简 in the dropdown with the chosen level\'s short line; a host from before keeps the 极简模式 switch', async () => {
  const calls = []
  const known = [...NEW_HOST, 'process']
  const tree = TeamBots({ t, env: envOf({ prefsKnown: known }, calls) })
  const [row] = rowNamed(tree, '工作过程')
  assert.ok(row, 'the row shows')
  assert.equal(rowNamed(tree, '极简模式').length, 0, 'the old switch is gone')
  assert.equal(row.props.hint, 'Bot 干活时说的话都显示')
  const dropdown = dropdownIn(row)
  assert.equal(dropdown.props.value, 'detail')
  assert.deepEqual(dropdown.props.options, [{ value: 'detail', label: '详细' }, { value: 'concise', label: '简洁' }, { value: 'minimal', label: '极简' }])
  dropdown.props.onChange('concise')
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(calls.at(-1), ['set-prefs', { process: 'concise' }])
  // What the host says it is: a team saved with 极简模式 on reads as 极简.
  for (const [prefs, level, hint] of [[{ process: 'concise' }, 'concise', '干活时说的话收成一行，点开能看'], [{ process: 'minimal', brief: true }, 'minimal', '只看结果和要你决定的事，用大白话说；不会减少用量'], [{ brief: true }, 'minimal', '只看结果和要你决定的事，用大白话说；不会减少用量']]) {
    const [shown] = rowNamed(TeamBots({ t, env: envOf({ prefsKnown: known, prefs }) }), '工作过程')
    assert.equal(dropdownIn(shown).props.value, level)
    assert.equal(shown.props.hint, hint)
  }
  // A host from before (another computer on an older Qiao): the switch, as it was.
  const [old] = rowNamed(TeamBots({ t, env: envOf({ prefsKnown: NEW_HOST, prefs: { brief: true } }, calls) }), '极简模式')
  assert.ok(old, 'the switch shows')
  const toggle = findAll(old, node => node.type?.name === 'Switch')[0]
  assert.equal(toggle.props.checked, true)
  toggle.props.onChange(false)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(calls.at(-1), ['set-prefs', { brief: false }])
})
