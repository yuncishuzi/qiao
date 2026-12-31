// Checks the plugin directory internal/app/plugins/qiao-bot: the files Qiao ships are
// there, nothing in it imports a package from a node_modules tree (Qiao's plugins
// directory has none), the user-facing text says Qiao, and it loads with its dsh
// imports taken from the dsh runtime, as Qiao loads it. Also checks the deep-view web
// plugin (internal/app/plugins/dsh-qiao-deep-view, built by scripts/qiao-bot/deep-view).
//
//   vendor/dsh/node --test scripts/qiao-bot/plugin.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'

const DIST = PLUGIN

test('the plugin has the files Qiao ships, and its license notices', () => {
  for (const file of ['index.js', 'office.js', 'src/office/skills/office/SKILL.md', 'src/office/skills/office-tools/SKILL.md', 'package.json', 'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'README.md', 'HISTORY.md', 'vendor/deep-view/LICENSE', 'vendor/deep-view/core/index.js']) {
    assert.ok(existsSync(join(DIST, file)), `missing qiao-bot/${file}`)
  }
  const pkg = JSON.parse(readFileSync(join(DIST, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'qiao-bot')
  assert.equal(pkg.dsh, undefined, 'Qiao inserts the row itself; no bundle patch, no client')
  assert.match(readFileSync(join(DIST, 'README.md'), 'utf8'), /源自 \[DS-Bot\]\(https:\/\/github\.com\/Fei2411\/DS-Bot\) 0\.2\.4（Apache-2\.0），并已为 Qiao 修改/)
})

test('nothing imports from a node_modules tree; dsh packages come through src/dsh', () => {
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]))
  for (const file of walk(DIST).filter(path => path.endsWith('.js') && !path.endsWith('office.js'))) {
    const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    for (const match of text.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)) {
      const specifier = match[1]
      assert.ok(specifier.startsWith('.') || specifier.startsWith('node:'), `${file.slice(DIST.length + 1)} imports ${specifier}`)
    }
  }
})

test('what users read says Qiao, not DS Bot, DeepSeek Harness or Chief', () => {
  // Comments may name where the code came from; strings may not.
  const strings = pluginSource().replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  for (const word of ['DS Bot', 'DeepSeek Harness', "'Chief'"]) assert.ok(!strings.includes(word), `the plugin still says ${word}`)
})

test('Qiao\'s group chat reads are served and own-chat approvals are answered here', () => {
  const bundle = pluginSource()
  assert.match(bundle, /case 'room-chat':/)
  assert.match(bundle, /case 'room-live':/)
  assert.match(bundle, /publish\('room', \{ roomId: session\.id, item \}\)/)
  assert.doesNotMatch(bundle, /return Promise\.resolve\(next\(\)\)\.finally\(settled\)/)
})

test('the modules Qiao does not use are gone, with their endpoints', () => {
  for (const file of ['browser.js', 'browser-plugins.js', 'update.js', 'dsh-update.js', 'connectors.js', 'avatar-library.js', 'side.js', 'agents.js', 'thinking.js']) {
    assert.ok(!existsSync(join(DIST, 'src', 'host', file)), `src/host/${file} is back`)
  }
  const channel = readFileSync(join(DIST, 'src', 'host', 'channel.js'), 'utf8')
  for (const endpoint of ['browser-wait', 'update-check', 'repo-stars', 'side-ask', 'add-agent', 'avatar-import', 'connector-connect', 'thinking']) {
    assert.doesNotMatch(channel, new RegExp(`case '${endpoint}'`), endpoint)
  }
})

test('new Bots run on the default model (Qiao\'s Auto) unless the user names one; Qiao names them', () => {
  const bundle = pluginSource()
  // A model or thinking level only when the user names one: said on the tools' parameters.
  assert.match(bundle, /Only when the user names one; otherwise the model you run on\./)
  assert.doesNotMatch(bundle, /The user does not pick models or thinking levels; you do\./)
  assert.doesNotMatch(bundle, /which model and thinking level you gave it and why/)
  assert.doesNotMatch(bundle, /name the model to the user as/)
  assert.doesNotMatch(bundle, /reasoning: await rt\.reasoningOf\(entry\.ref\)/)
  assert.match(bundle, /needs a key \(do not use\)/)
  // Qiao picks the name (qiao/naming.js) and hands files over itself (qiao/turn-files.js);
  // what was a rule is said where it applies (Bot spec §21).
  assert.match(bundle, /Usually leave it out: Qiao picks a personal name in the user's language/)
  assert.match(bundle, /Hand files the user should open to them with present\./)
  assert.doesNotMatch(bundle, /Short display name, e\.g\. "Researcher"/)
})

test('the plugin loads with dsh from the runtime and starts a runtime', async () => {
  const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)
  assert.equal(plugin.name, 'qiao-bot')
  assert.equal(typeof plugin.apply, 'function')
  const home = mkdtempSync(join(tmpdir(), 'qiao-bot-'))
  try {
    const rt = plugin.createRuntime(fakeContext(), { home, github: false, diagnosticsFile: false, updateCheck: false })
    assert.equal(rt.defaults.mainName, '小巧')
    assert.equal(rt.defaults.mainRole, '帮你安排、分派任务')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('dsh-qiao-deep-view is a dsh web plugin that renders view cards into qiao.bot.view', () => {
  const dir = join(DIST, '..', 'dsh-qiao-deep-view')
  for (const file of ['client.js', 'index.js', 'package.json', 'LICENSE']) assert.ok(existsSync(join(dir, file)), `missing dsh-qiao-deep-view/${file}`)
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-qiao-deep-view')
  assert.equal(pkg.license, 'Apache-2.0')
  assert.deepEqual(pkg.dsh, { client: { platform: 'web' } })
  assert.equal(pkg.exports['./client'], './client.js')

  // Load it as the page's module loader would, with a stand-in React.
  let loaded
  const required = []
  const react = new Proxy({ createContext: value => ({ Provider: 'Provider', _value: value }) }, {
    get: (target, key) => target[key] ?? (() => null),
  })
  const window = { __ModuleLoader__: { load: ({ id, factory }) => { loaded = { id, exports: factory((name) => { required.push(name); return react }) } } } }
  const appended = []
  const document = { querySelector: () => null, createElement: () => ({ dataset: {} }), head: { appendChild: tag => appended.push(tag) } }
  new Function('window', 'document', readFileSync(join(dir, 'client.js'), 'utf8'))(window, document)
  assert.equal(loaded.id, 'dsh-qiao-deep-view')
  assert.deepEqual([...new Set(required)], ['react'])
  assert.deepEqual(loaded.exports.inject, ['slots'])
  const registered = []
  loaded.exports.apply({ slots: { inject: (name, make) => registered.push([name, make()]), register: (options, component) => ({ options, component }) } })
  assert.equal(registered.length, 1)
  assert.equal(registered[0][0], 'qiao.bot.view')
  assert.equal(registered[0][1].options.name, 'qiao.bot.view')
  assert.equal(typeof registered[0][1].component, 'function')
  assert.match(appended[0].textContent, /\.dv-view/)
})
