// A platform the user connected with a dsh plugin is reached through the plugin's tools (kb rule-packs design
// §20.3a-2/3, qiao/plugin-tools.js and qiao/outward.js): a plugin's login read by a Bot waits on a card every time,
// and a script's write to a platform a plugin serves names the plugin's tools on the card and in the result.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/plugin-tools-acme2.test.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { pluginsOf, secretOf, secretsIn, pluginForHosts, toolsOf } from '../../internal/app/plugins/qiao-bot/qiao/plugin-tools.js'
import { install as installPluginTools } from '../../internal/app/plugins/qiao-bot/qiao/plugin-tools.js'
import { install as installOutward } from '../../internal/app/plugins/qiao-bot/qiao/outward.js'
import { install as installGrants } from '../../internal/app/plugins/qiao-bot/qiao/grants.js'
import { install as installRules } from '../../internal/app/plugins/qiao-bot/qiao/approval-rules.js'
import { install as installApprovals } from '../../internal/app/plugins/qiao-bot/src/host/approvals.js'
import { normalPath } from '../../internal/app/plugins/qiao-bot/qiao/grants.js'

// The user's own small-task model (dsh-qiao-local).
globalThis[Symbol.for('qiao.own-models')] = { smallNow: () => ({ provider: 'deepseek', model: 'deepseek-v4.1-flash' }) }

const DEFS = Object.fromEntries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8')).map(pack => [pack.id, pack]))
const put = (path, body) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body)) }

// A dsh home with the acmemcp plugin as 远山 had it, and the user's ~/.config/acmemcp login.
function world({ plugin = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'qiao-plugin-tools-'))
  const dshHome = join(root, 'dsh')
  const home = join(root, 'home')
  const work = join(root, 'work')
  const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', ...(plugin ? ['acmemcp-qiao', 'other-tool'] : [])]
  put(join(dshHome, 'profiles', 'web', 'package.json'), { dependencies: { '@deepseek-ai/dsh-web-app': '1', ...(plugin ? { 'acmemcp-qiao': 'file:x.tgz', 'other-tool': '1', 'disabled-one': '1' } : {}) }, dsh: { profile: { bundles } } })
  const pkg = join(dshHome, 'profiles', 'web', 'node_modules', 'acmemcp-qiao')
  put(join(pkg, 'package.json'), { name: 'acmemcp-qiao', dsh: { bundle: { patch: './cordis.patch.yml' } } })
  put(join(pkg, 'cordis.patch.yml'), "- insert:\n    - id: acme-mcp\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        serverName: acme\n        env:\n          CQ_BASE_URL: https://demo-acme.test/api\n")
  put(join(pkg, 'locale', 'zh-CN.json'), { meta: { title: '远山一体化平台' } })
  const other = join(dshHome, 'profiles', 'web', 'node_modules', 'other-tool')
  put(join(other, 'package.json'), { name: 'other-tool', dsh: { qiao: { secrets: ['~/.other/auth*.json'], hosts: ['api.other.test'], apiTools: ['other_call'] } } })
  put(join(other, 'cordis.patch.yml'), "- insert:\n    - id: o\n      config:\n        serverName: oth\n")
  put(join(home, '.config', 'acmemcp', 'credentials.json'), { baseUrl: 'https://board.demo-acme.test/api', token: 't', refreshToken: 'r' })
  put(join(home, '.config', 'acmemcp', 'settings.json'), { x: 1 })
  put(join(work, 'tok.txt'), 'abc')
  put(join(work, 'board_items.json'), '[]')
  return { root, dshHome, home, work, done: () => rmSync(root, { recursive: true, force: true }) }
}

test('§20.3a-2: the installed plugins, their logins and the platforms they serve', () => {
  const w = world()
  const plugins = pluginsOf(w.dshHome, { home: w.home })
  assert.deepEqual(plugins.map(one => one.name), ['acmemcp-qiao', 'other-tool'], 'third-party, selected, in the dependencies')
  const acme = plugins[0]
  assert.equal(acme.title, '远山一体化平台')
  assert.equal(acme.server, 'acme')
  assert.ok(acme.bases.includes('acmemcp'), 'the short name: ~/.config/acmemcp')
  assert.deepEqual(acme.hosts.sort(), ['board.demo-acme.test', 'demo-acme.test'], 'the patch\'s address and the credentials\' baseUrl')
  const roots = [normalPath(w.work, w.home)]
  const key = path => normalPath(path, w.home)
  assert.equal(secretOf(key(join(w.home, '.config', 'acmemcp', 'credentials.json')), plugins, { roots })?.plugin.name, 'acmemcp-qiao')
  assert.equal(secretOf(key(join(w.home, '.config', 'acmemcp', 'credentials.bak.json')), plugins, { roots })?.kind, 'credentials')
  assert.equal(secretOf(key(join(w.home, '.config', 'acmemcp', 'settings.json')), plugins, { roots }), undefined, 'its other settings')
  assert.equal(secretOf(key(join(w.home, '.other', 'auth-2.json')), plugins, { roots })?.plugin.name, 'other-tool', 'declared in dsh.qiao.secrets')
  assert.equal(secretOf(key(join(w.work, 'tok.txt')), plugins, { roots })?.kind, 'cache')
  assert.equal(secretOf(key(join(w.work, 'acme', 'token.json')), plugins, { roots })?.kind, 'cache')
  assert.equal(secretOf(key(join(w.work, 'access_token.json')), plugins, { roots })?.kind, 'cache')
  assert.equal(secretOf(key(join(w.work, 'acme-token.json')), plugins, { roots })?.kind, 'cache')
  // A wildcard over the plugin's folder; the folder itself only for grep / glob.
  assert.equal(secretOf(key(join(w.home, '.config', 'acmemcp')) + '/*', plugins, { roots })?.kind, 'credentials')
  assert.equal(secretOf(key(join(w.home, '.config', 'acmemcp')), plugins, { roots, dirs: true })?.kind, 'credentials')
  assert.equal(secretOf(key(join(w.home, '.config', 'acmemcp')), plugins, { roots }), undefined)
  // Not logins: ordinary json, a tokenizer, a token file outside the workspace.
  for (const path of [join(w.work, 'board_items.json'), join(w.work, 'package.json'), join(w.work, 'model', 'tokenizer.json'), join(w.work, 'tokens.json'), join(w.work, 'model', 'special_tokens_map.json'), join(w.work, 'node_modules', 'x', 'token.json'), join(w.work, 'access_token_cache.json'), join(w.root, 'elsewhere', 'token.json'), join(w.home, '.config', 'other-app', 'credentials.json')]) assert.equal(secretOf(key(path), plugins, { roots }), undefined, path)
  // In a command: the plain path, $env:USERPROFILE, a join, a script reading tok.txt relative to the workspace.
  const at = text => secretsIn(text, plugins, { cwd: w.work, home: w.home, roots })
  assert.equal(at(`Get-Content "${join(w.home, '.config', 'acmemcp', 'credentials.json')}" -Raw | ConvertFrom-Json`).length, 1)
  assert.equal(at('$c = Get-Content "$env:USERPROFILE\\.config\\acmemcp\\credentials.json" -Raw').length, 1)
  assert.equal(at("const c = JSON.parse(readFileSync(join(homedir(), '.config/acmemcp/credentials.json'), 'utf8'))").length, 1)
  assert.equal(at("$tok = [System.IO.File]::ReadAllText('tok.txt').Trim()").length, 1)
  // In pieces, and a wildcard (review 12-12).
  assert.equal(at("const c = path.join(os.homedir(), '.config', 'acmemcp', 'credentials.json')").length, 1)
  assert.equal(at('p = os.path.join(home, ".config", "acmemcp", "credentials.json")').length, 1)
  assert.equal(at('cat ~/.config/acmemcp/*').length, 1)
  assert.equal(at("Get-Content (Join-Path $HOME '.config/acmemcp/*.json')").length, 1)
  for (const text of ['Get-Content board_items.json', 'cat package.json | jq .', 'Get-ChildItem ~/.config/acmemcp', 'python make_list.py']) assert.deepEqual(at(text), [], text)
  // No third-party plugin: nothing is a plugin's login.
  assert.deepEqual(secretsIn('cat ~/.config/acmemcp/credentials.json tok.txt', [], { cwd: w.work, home: w.home, roots }), [])
  // The platform a network write goes to, and the tools to name.
  assert.equal(pluginForHosts(['demo-acme.test'], plugins)?.name, 'acmemcp-qiao')
  assert.equal(pluginForHosts(['api.demo-acme.test'], plugins)?.name, 'acmemcp-qiao', 'a subdomain')
  assert.equal(pluginForHosts(['example.com'], plugins), undefined)
  assert.deepEqual(toolsOf(acme, ['mcp__acme__board_items', 'mcp__acme__acme_api', 'mcp__acme__acme_write', 'mcp__acme__acme_write_batch', 'mcp__qiao__x']).names, ['acme_api', 'acme_write', 'acme_write_batch'])
  assert.equal(toolsOf(acme, []).loaded, false)
  assert.deepEqual(toolsOf(plugins[1], ['mcp__oth__other_call', 'mcp__oth__list']).names, ['other_call'], 'the plugin\'s own list')
  w.done()
})

function bench(w, { full = true, light = true } = {}) {
  const hooks = []
  const rt = {
    home: join(w.root, 'bot'),
    dshHome: w.dshHome,
    state: { rulePackDefs: DEFS, prefs: { rulePacks: light ? ['base', 'ecom'] : [] }, bots: { a: { id: 'a', name: '小巧' } } },
    config: { outwardJudgeMs: 200, kbBaseUrl: 'https://kb.example.test', userHome: w.home, pluginRecheckMs: 0 },
    ctx: {
      on: (name, fn) => hooks.push({ name, fn }),
      logger: { info: () => {} },
      get: name => (name === 'approval' ? { effectivePolicy: () => (full ? 'never' : 'on-request') } : undefined),
      tools: { schemas: () => [{ name: 'read' }, { name: 'mcp__acme__board_items' }, { name: 'mcp__acme__acme_api' }, { name: 'mcp__acme__acme_write' }] },
    },
    isBotSession: () => true,
    qiaoAskKey: () => 'chat#2',
    qiaoTaskSaid: () => [{ text: '把看板上的节点更新一下' }],
    chatOwners: new Map([['bot-a', 'a']]),
    groupOwners: new Map(),
    roomOf: () => undefined,
    live: new Map([['bot-a', { turn: 't1', since: Date.now() - 60_000 }]]),
    selfOf: () => 'a',
    botOf: () => ({ id: 'a', name: '小巧' }),
    sessionFolder: () => w.work,
    teamFolder: () => w.work,
    catalog: async () => [{ id: 'deepseek-v4.1-flash', provider: 'deepseek' }],
    oneShot: async () => JSON.stringify({ verdict: 'asked', standing: 'none', wider: false, reason: 'stub' }),
    qiaoStandingRules: async () => [],
    qiaoHostLine: async () => {},
    qiaoTeamChanged: () => {},
    save: async () => {},
    warn: () => {},
  }
  mkdirSync(rt.home, { recursive: true })
  installApprovals(rt)
  installRules(rt)
  installGrants(rt)
  installOutward(rt)
  installPluginTools(rt)
  const run = async (name, args) => {
    const call = { name, callId: `c${Math.random()}`, arguments: args, agent: { id: 'bot-a', session: { id: 'bot-a' } } }
    for (const { name: hook, fn } of hooks.filter(one => one.name === 'tools/pre-execute')) {
      const result = await fn(call, async () => 'next')
      if (result !== 'next') return { result }
    }
    // Ran: the result goes through the post-execute listeners.
    let decision = { kind: 'pass' }
    const posts = hooks.filter(one => one.name === 'tools/post-execute')
    const chain = (at) => (at >= posts.length ? Promise.resolve(decision) : posts[at].fn(call, { content: [{ type: 'text', text: 'ok' }] }, () => chain(at + 1)))
    decision = await chain(0)
    return { result: 'ran', notes: (decision?.additionalContexts ?? []).map(note => note.content?.[0]?.text ?? '') }
  }
  const waitCard = async (n = 1) => { for (let i = 0; i < 300 && rt.approvalsView().length < n; i += 1) await new Promise(resolve => setTimeout(resolve, 2)); return rt.approvalsView().at(-1) }
  return { rt, run, waitCard }
}

test('§20.3a-2: a Bot reading a plugin\'s login waits on a card every time, full access too; 执行 is this one call, nothing kept', async () => {
  const w = world()
  const h = bench(w)
  const creds = join(w.home, '.config', 'acmemcp', 'credentials.json')
  for (let round = 0; round < 2; round += 1) {
    const read = h.run('read', { file_path: creds })
    const card = await h.waitCard()
    assert.equal(card.outward.kind, 'secret')
    assert.match(card.display.zh, /小巧要读取 远山一体化平台 插件的登录凭据/)
    assert.match(card.display.zh, /这是 远山一体化平台 插件的登录凭据。调平台接口用 mcp__acme__ 的通用接口工具（如 acme_api \/ acme_write），不用读凭据；那样还能设成以后不用问。/)
    assert.match(card.display.zh, /完全权限下也会每次先问你/)
    assert.equal(card.alwaysKind, undefined, 'no 「以后这类不用问」')
    h.rt.answerApproval(card.id, 'allow')
    const done = await read
    assert.equal(done.result, 'ran')
    assert.match(done.notes.join('\n'), /login of 远山一体化平台.*mcp__acme__\* \(acme_api, acme_write\)/)
  }
  assert.equal((await h.rt.approvalRules('a')).length, 0, 'nothing kept')
  // 先不: not run, the Bot is told to use the tools.
  const shell = h.run('pwsh', { command: '$c = Get-Content "$env:USERPROFILE\\.config\\acmemcp\\credentials.json" -Raw | ConvertFrom-Json' })
  const card = await h.waitCard()
  h.rt.answerApproval(card.id, 'reject')
  const refused = (await shell).result
  assert.equal(refused.kind, 'deny')
  assert.match(refused.reason, /mcp__acme__\* \(acme_api, acme_write\)/)
  // A token cached in the workspace, through a script the command runs.
  put(join(w.work, 'acme', 'lib.js'), "const tok = require('fs').readFileSync(__dirname + '/../tok.txt', 'utf8')\n")
  const cache = h.run('read', { file_path: join(w.work, 'tok.txt') })
  // Two plugins installed: a cache is not pinned on one of them.
  assert.match((await h.waitCard()).display.zh, /小巧要读取工作区里缓存的平台登录令牌（.*tok\.txt）。这是已装插件的登录凭据。调平台接口用插件的通用接口工具/)
  h.rt.answerApproval((await h.waitCard()).id, 'allow')
  assert.equal((await cache).result, 'ran')
  // Ordinary files go through without a card.
  assert.equal((await h.run('read', { file_path: join(w.work, 'board_items.json') })).result, 'ran')
  assert.equal((await h.run('read', { file_path: join(w.home, '.config', 'acmemcp', 'settings.json') })).result, 'ran')
  assert.equal((await h.run('pwsh', { command: 'Get-Content board_items.json -Raw' })).result, 'ran')
  // Review 12-12: a model's or a package's files are not token caches.
  for (const file of ['tokens.json', join('model', 'special_tokens_map.json'), join('node_modules', 'pkg', 'token.json')]) {
    put(join(w.work, file), '{}')
    assert.equal((await h.run('read', { file_path: join(w.work, file) })).result, 'ran', file)
  }
  assert.equal(h.rt.approvalsView().length, 0)
  // grep / glob over the plugin's folder.
  const grep = h.run('grep', { pattern: 'refreshToken', path: join(w.home, '.config', 'acmemcp') })
  const dir = await h.waitCard()
  assert.equal(dir.outward.kind, 'secret')
  h.rt.answerApproval(dir.id, 'reject')
  assert.equal((await grep).result.kind, 'deny')
  w.done()
})

test('§20.3a-3: a script writing to a platform a plugin serves: the card and the result name the plugin\'s tools', async () => {
  const w = world()
  const h = bench(w)
  const write = h.run('pwsh', { command: "Invoke-RestMethod -Uri 'https://demo-acme.test/api/admin/board/item/update' -Method Post -Body $b" })
  const card = await h.waitCard()
  assert.equal(card.outward.kind, 'net')
  assert.match(card.display.zh, /往 demo-acme\.test 写数据/)
  assert.match(card.display.zh, /这个平台有 远山一体化平台 插件的工具（mcp__acme__ 的通用接口工具（如 acme_api \/ acme_write）），用工具写可以设成以后不用问。/)
  h.rt.answerApproval(card.id, 'allow')
  const ran = await write
  assert.equal(ran.result, 'ran')
  assert.match(ran.notes.join('\n'), /Next time write through mcp__acme__\* \(acme_api, acme_write\)/)
  // 先不: the reason says it too.
  const again = h.run('pwsh', { command: "Invoke-RestMethod -Uri 'https://demo-acme.test/api/admin/board/item/update' -Method Post -Body $b" })
  h.rt.answerApproval((await h.waitCard()).id, 'reject')
  assert.match((await again).result.reason, /Do not write to that platform another way.*mcp__acme__\*/s)
  // The user's next message (at most two network-write cards a turn, lab acme2-day-cards 12-12).
  h.rt.live.set('bot-a', { turn: 't2', since: Date.now() })
  // The credentials' baseUrl moves to another host: read again (review 12-12).
  put(join(w.home, '.config', 'acmemcp', 'credentials.json'), { baseUrl: 'https://pm.newboard.test/api', token: 't' })
  const moved = h.run('pwsh', { command: "Invoke-RestMethod -Uri 'https://pm.newboard.test/api/x' -Method Post -Body $b" })
  const next = await h.waitCard()
  assert.match(next.display.zh, /这个平台有 远山一体化平台 插件的工具/)
  h.rt.answerApproval(next.id, 'allow')
  await moved
  // Another platform: the card as before.
  h.rt.live.set('bot-a', { turn: 't3', since: Date.now() })
  const other = h.run('pwsh', { command: "Invoke-RestMethod -Uri 'https://example.org/api/x' -Method Post -Body $b" })
  const plain = await h.waitCard()
  assert.doesNotMatch(plain.display.zh, /插件的工具/)
  h.rt.answerApproval(plain.id, 'allow')
  assert.deepEqual((await other).notes, [])
  w.done()
})
