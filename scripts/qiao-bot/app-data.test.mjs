// Qiao's own data is not the user's files (qiao-bot qiao/app-data.js, user 12-16).
//
//   node --test scripts/qiao-bot/app-data.test.mjs
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { appData, install, pathsInText, upPathsInText } from '../../internal/app/plugins/qiao-bot/qiao/app-data.js'

const data = join(homedir(), 'Library', 'Application Support', 'Qiao', 'workspaces', 'org_x')
const home = join(data, 'bot')
const roots = { home, data }

test('appData: Qiao\'s state, keys and chat records are closed; what the user keeps there is open', () => {
  for (const path of [home, data, join(home, 'state.json'), join(home, 'secrets.json'), join(home, 'chat-index.sqlite-wal'), join(home, 'qiao-ui.json'), join(home, 'logs', 'x.log'), join(home, 'task-steps', 'a.json'), join(data, '.credentials.yaml'), join(data, 'qiao-account.json'), join(data, 'sessions', 'a', 'session.v4.jsonl.zstd'), join(data, 'storages', 'x')]) {
    assert.equal(appData(path, roots), true, path)
  }
  for (const path of [join(home, 'workspace'), join(home, 'workspace', '方案', 'a.md'), join(home, 'memory', 'team', 'x.md'), join(home, 'browser-downloads', 'a.pdf'), join(data, 'attachments', 'a.png'), join(data, 'skills', 'x', 'SKILL.md'), join(data, 'qiao-workbench', 'w', 'index.html'), join(homedir(), 'Documents', 'state.json'), '/tmp/x']) {
    assert.equal(appData(path, roots), false, path)
  }
})

test('pathsInText: the places a command names the data folder, written plainly, escaped, with ~ or $HOME', () => {
  const tilde = data.replace(homedir(), '~').replace(/ /g, '\\ ')
  assert.deepEqual(pathsInText(`cd "${data}/bot"; ls -la`, data), [`${data}/bot`])
  assert.deepEqual(pathsInText(`ls ${tilde}/sessions | head`, data), [`${data}/sessions`])
  assert.deepEqual(pathsInText(`B="$HOME/Library/Application Support/Qiao/workspaces/org_x/bot/workspace"; ls "$B"`, data), [`${data}/bot/workspace`])
  assert.deepEqual(pathsInText('find /Users -name "*方案*"', data), [])
  // Another workspace that starts with the same letters is not this one.
  assert.deepEqual(pathsInText(`ls "${data}2/bot"`, data), [])
})

test('install: a Bot\'s read, search or command into Qiao\'s data is refused before a card; its workspace and Agent chats are not', async () => {
  const hooks = {}
  const rt = {
    home, dshHome: data,
    ctx: { on: (name, fn) => { hooks[name] = fn } },
    selfOf: id => (id === 'bot-chat' ? 'bot-1' : undefined),
    sessionFolder: () => join(home, 'workspace'),
  }
  install(rt)
  const call = (name, args, id = 'bot-chat') => hooks['tools/pre-execute']({ name, arguments: args, agent: { id, session: { id } } }, async () => 'ran')
  const denied = await call('read', { file_path: join(home, 'state.json') })
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /Qiao's own data/)
  assert.match(denied.reason, /bot\/workspace/)
  assert.equal((await call('read', { file_path: '../secrets.json' })).kind, 'deny', 'relative to the workspace')
  assert.equal((await call('bash', { command: `cd "${data}/bot"; ls -la` })).kind, 'deny')
  assert.equal((await call('grep', { pattern: '方案', path: data })).kind, 'deny')
  assert.equal(await call('read', { file_path: join(home, 'workspace', '方案', 'a.md') }), 'ran')
  assert.equal(await call('bash', { command: 'mkdir -p 方案 && ls' }), 'ran')
  // Going up from the workspace is going into Qiao's data (review 12-16).
  for (const command of ['cat ../secrets.json', 'ls -la ..', 'grep -r token ../..', 'cat ../../.credentials.yaml', 'sqlite3 ../chat-index.sqlite', 'cd .. && ls', 'Get-Content ..\\state.json']) {
    assert.equal((await call('bash', { command })).kind, 'deny', command)
  }
  assert.equal((await call('glob', { pattern: '../*.json' })).kind, 'deny')
  // Up from a folder inside the workspace stays in it; a file the Bot keeps beside its workspace is not Qiao's.
  assert.equal(await call('bash', { command: 'cd 方案 && ls .. && cp ../a.md .' }), 'ran')
  assert.equal(await call('bash', { command: 'cp ../draft.md 方案/' }), 'ran')
  assert.equal(await call('glob', { pattern: '方案/../*.md' }), 'ran')
  // .. from the workdir the call passes (a linked folder, a folder in the workspace), not from the workspace (re-review 12-16).
  const linked = join(homedir(), 'proj', 'web')
  assert.equal(await call('bash', { command: 'cat ../package.json', workdir: linked }), 'ran')
  assert.equal(await call('bash', { command: 'ls ..', workdir: linked }), 'ran')
  assert.equal(await call('bash', { command: 'cp ../a.json .', workdir: '方案' }), 'ran')
  assert.equal((await call('bash', { command: 'cat ../secrets.json', workdir: '.' })).kind, 'deny')
  assert.equal(await call('glob', { pattern: '../*.json', path: linked }), 'ran')
  // A cd on one line carries to the next; a subshell's cd counts; '..' in code is a string.
  assert.equal(await call('bash', { command: 'cd 方案\nls ..' }), 'ran')
  assert.equal(await call('bash', { command: '(cd 方案 && ls ..)' }), 'ran')
  assert.equal(await call('bash', { command: "node -e \"console.log(require('path').join(__dirname, '..'))\"" }), 'ran')
  assert.equal(await call('bash', { command: 'git log HEAD~1..HEAD', description: '看上一层 ..' }), 'ran')
  assert.equal(await call('read', { file_path: join(home, 'state.json') }, 'agent-chat'), 'ran', 'not a Bot')
  await assert.rejects(hooks['tools/execute']({ name: 'read', arguments: { file_path: join(home, 'state.json') }, agent: { id: 'bot-chat' } }, async () => 'ran'), /Qiao's own data/)
})

test('upPathsInText: the paths named with .., from where a cd in the command leaves the shell', () => {
  const ws = join(home, 'workspace')
  assert.deepEqual(upPathsInText('cat ../secrets.json', ws), [join(home, 'secrets.json')])
  assert.deepEqual(upPathsInText('ls -la .. | head', ws), [home])
  assert.deepEqual(upPathsInText('cd 方案 && ls ..', ws), [join(ws, '方案'), ws])
  assert.deepEqual(upPathsInText('echo a..b; ls ./x', ws), [])
})
