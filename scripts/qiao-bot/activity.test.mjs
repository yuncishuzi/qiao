// The team's activity log and the claims on releases and pushes (qiao/activity.js): the
// 0.1.14 release of 2026-11-02, replayed. The Main Bot's group Session runs the release
// after the user's word in the group; its own chat hears it with the user's words; the
// release Bot's try at the same release stops at a card; the log outlives a restart.
//
//   vendor/dsh/node --test scripts/qiao-bot/activity.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { actionsOfCommand, commandsOf, failureIn } from '../../internal/app/plugins/qiao-bot/qiao/activity.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)
const REPO = '/Volumes/Work/qiao'

test('the log is rewritten without what aged out, in place', async (t) => {
  // 2026-11-09: the rewrite handed replaceFile (a rename) the text instead of a file,
  // so it failed with ENAMETOOLONG and the log was never trimmed; a short text would
  // have moved the log to a file named after it.
  const home = mkdtempSync(join(tmpdir(), 'qiao-activity-'))
  const now = Date.now()
  const old = { seq: 1, at: now - 8 * 24 * 60 * 60 * 1000, kind: 'said', bot: 'a', place: { chat: true }, text: 'old' }
  const fresh = { seq: 2, at: now - 60_000, kind: 'said', bot: 'a', place: { chat: true }, text: 'fresh' }
  writeFileSync(join(home, 'qiao-activity.jsonl'), `${JSON.stringify(old)}\n${JSON.stringify(fresh)}\n`)
  const h = start(home)
  t.after(() => h.stop())
  await h.rt.qiaoActivityLoad()
  await h.rt.qiaoActivityFlush()
  const lines = readFileSync(join(home, 'qiao-activity.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
  assert.deepEqual(lines.map(entry => entry.text), ['fresh'])
  assert.deepEqual(readdirSync(home).filter(name => name.includes('qiao-activity') && name !== 'qiao-activity.jsonl' && name !== 'qiao-activity-seen.json'), [])
})

test('commands are read the way the shell splits them', () => {
  assert.deepEqual(commandsOf(`cd "/a b" && bash x.sh 1; echo 'p | q' | wc -l`), [['cd', '/a b'], ['bash', 'x.sh', '1'], ['echo', 'p | q'], ['wc', '-l']])
})

test('a failure in the output counts though the command line ended well', () => {
  // 0.1.15: release.sh failed in the sandbox; the line ended with tail's 0.
  assert.equal(failureIn('exit=1\nsynced packaging metadata to 0.1.15\ngo: open …: operation not permitted\n  ERROR   exit status 1\n'), 'exit=1')
  assert.equal(failureIn('  ERROR   exit status 2'), 'exit status 2')
  assert.equal(failureIn('Exit code: 3'), 'Exit code: 3')
  assert.equal(failureIn('…\n[exit code: 1]'), '[exit code: 1]')
  assert.equal(failureIn('exit=0\nnotarytool: Accepted\n'), undefined)
  assert.equal(failureIn('the exit=1 in a sentence is not a mark'), undefined)
  assert.equal(failureIn(''), undefined)
})

test('releases, publishes, pushes and deletes are recognized; mentions are not', () => {
  const one = (line, cwd) => actionsOfCommand(line, cwd).map(({ what, key, root }) => ({ what, key, root }))
  assert.deepEqual(one(`cd ${REPO} && bash scripts/release.sh 0.1.14 2>&1`), [{ what: 'release', key: 'release:0.1.14', root: REPO }])
  assert.deepEqual(one(`bash ${REPO}/scripts/publish.sh v0.1.14`), [{ what: 'publish', key: 'publish:0.1.14', root: REPO }])
  assert.deepEqual(one(`bash -c 'cd ${REPO} && ./scripts/release.sh 0.1.15'`), [{ what: 'release', key: 'release:0.1.15', root: REPO }])
  assert.deepEqual(one('FOO=1 time bash -x scripts/release.sh 0.1.15', REPO), [{ what: 'release', key: 'release:0.1.15', root: REPO }])
  // Only a command that runs the script: not one that prints, greps or reads it.
  assert.deepEqual(one(`echo scripts/release.sh 0.1.14; grep -n release.sh scripts/README.md; cat scripts/release.sh`, REPO), [])
  // With no version given, app.version in the repository is the one released.
  const repo = mkdtempSync(join(tmpdir(), 'qiao-activity-repo-'))
  mkdirSync(join(repo, 'scripts'))
  writeFileSync(join(repo, 'app.version'), '0.1.20\n')
  assert.deepEqual(one('bash scripts/release.sh', repo), [{ what: 'release', key: 'release:0.1.20', root: repo }])
  rmSync(repo, { recursive: true, force: true })

  assert.deepEqual(one('git push origin main', REPO), [{ what: 'push', key: 'push:origin main', root: REPO }])
  assert.deepEqual(one(`git -C ${REPO} push`), [{ what: 'push', key: 'push:default', root: REPO }])
  assert.deepEqual(one('git push --dry-run origin main', REPO), [])
  assert.deepEqual(one('git reset --hard HEAD~1 && git branch -D old && rm -rf build && rm -f one.txt', REPO).map(item => item.what), ['destroy', 'destroy', 'destroy'])
  assert.deepEqual(one('git status && git log --oneline -3', REPO), [])
})

function start(home = mkdtempSync(join(tmpdir(), 'qiao-activity-'))) {
  const ctx = fakeContext()
  const workspaces = new Map()
  let sessions = 0
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'deepseek-v4-flash' }],
      resolveModelInfo: async () => ({}),
    },
    workspaceRegistry: {
      get: id => workspaces.get(id),
      resolveByPath: async () => undefined,
      create: async (path) => {
        const workspace = { id: `w${workspaces.size + 1}`, path }
        workspaces.set(workspace.id, workspace)
        return workspace
      },
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: `s${++sessions}` }),
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: () => {}, steer: () => {} } }),
      selectModel: async () => {},
      prompt: async () => ({ accepted: true }),
      page: async () => ({ events: [] }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    route = options
    return register(options)
  }
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false })
  const call = async (endpoint, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  // The Qiao modules' listeners hear the events; the turns the rest of DS-Bot tracks are
  // set by hand in rt.live, so a test turn starts no group round.
  const emit = async (sessionId, event) => {
    for (const listener of (ctx.listeners.get('session/event') ?? []).filter(item => String(item).includes('[PASS]') || String(item).includes('shownUserText'))) {
      await listener({ id: sessionId }, event)
    }
    await rt.qiaoActivityFlush()
  }
  const hook = (name, marker) => {
    const found = (ctx.listeners.get(name) ?? []).find(listener => String(listener).includes(marker))
    assert.ok(found, `${name} hook installed`)
    return found
  }
  const pre = (sessionId, args, callId) => hook('tools/pre-execute', 'askUserApproval')(
    { name: 'bash', arguments: args, callId, agent: { id: sessionId, session: { id: sessionId } }, signal: new AbortController().signal },
    async () => ({ kind: 'allow' }),
  )
  const post = async (sessionId, name, args, callId, text, isError = false) => {
    const decision = await hook('tools/post-execute', 'started background job')(
      { name, arguments: args, callId, agent: { id: sessionId, session: { id: sessionId } } },
      { content: [{ type: 'text', text }], isError },
      async () => ({ kind: 'accept' }),
    )
    await rt.qiaoActivityFlush()
    return decision
  }
  const stop = async ({ keep = false } = {}) => {
    await rt.qiaoActivityFlush()
    await ctx.dispose()
    if (!keep) rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { home, call, emit, pre, post, stop, ctx, rt }
}

async function team(h) {
  const { call, rt } = h
  const chief = (await call('state', {})).value.mainBotId
  const release = (await call('create-bot', { name: '阿岚' })).value
  const created = (await call('create-room', { name: 'Qiao 迭代小组', members: [chief, release.id] })).value
  const room = rt.state.rooms[created.id]
  room.sessions = { ...(room.sessions ?? {}), [chief]: 'g-chief', [release.id]: 'g-release' }
  await rt.save()
  return { chief, release, room }
}

const RELEASE = { command: `cd ${REPO} && bash scripts/release.sh 0.1.14 2>&1`, description: '后台构建并签名 0.1.14 发版包', run_in_background: true }
const turnStart = (h, sessionId) => {
  h.rt.live.set(sessionId, { turn: 1, texts: [], shown: 0, since: Date.now() })
  return h.emit(sessionId, { type: 'turn/start', time: Date.now(), data: { turn: 1 } })
}

test('the 0.1.14 release: heard in the own chat, the same release stops at a card, and the log outlives a restart', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { rt, emit, pre, post } = h
  const { chief, release, room } = await team(h)
  const chat = rt.chatOf(chief)

  // 14:30 the user in the group; the Main Bot's group Session starts the release in the background.
  await emit(room.id, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '直接发布吧，以后没问题直接发布就可以' }] } })
  await turnStart(h, 'g-chief')
  assert.deepEqual(await pre('g-chief', RELEASE, 'c1'), { kind: 'allow' })
  await post('g-chief', 'bash', RELEASE, 'c1', 'started background job bash-02ca')


  // The release Bot, told by the own chat to run it, reaches the card. It names who, where, when.
  const asked = pre(rt.chatOf(release.id), RELEASE, 'c9')
  await new Promise(resolve => setImmediate(resolve))
  const card = rt.approvalsView().find(entry => entry.claim === true)
  assert.ok(card, 'a card waits for the user')
  assert.match(card.display.zh, /^小巧 今天 \d\d:\d\d 在群「Qiao 迭代小组」已经跑过 release 0\.1\.14（还在跑）。阿岚 现在要再跑一次：cd \/Volumes\/Work\/qiao && bash scripts\/release\.sh 0\.1\.14 2>&1。允许吗？$/)
  assert.equal(card.always, undefined, 'no "always allow" on it')
  rt.answerApproval(card.id, 'reject')
  const refused = await asked
  assert.equal(refused.kind, 'deny')
  assert.match(refused.reason, /^not run, because it was done already: release 0\.1\.14: 小巧 started release 0\.1\.14 at .* in group "Qiao 迭代小组" \(still running\)\..*did not allow it \(rejected\)\..*Tell the user who did it, where and when/)
  assert.equal(rt.qiaoActivity().filter(entry => entry.kind === 'action').length, 1, 'the refused call is not logged')

  // 14:33 the job's result is read: succeeded. The own chat hears the end; list_bots tells it.
  await post('g-chief', 'job_output', { job_id: 'bash-02ca', wait: true }, 'c2', 'signing as Developer ID…\n[status: completed, exit code: 0]')
  // 14:34 its turn there ends; a minute later the release Bot's list_bots says what it did.
  h.rt.live.set('g-chief', { turn: undefined, texts: [], shown: 0 })
  await emit('g-chief', { type: 'turn/end', data: { turn: 1 } })

  // The user allows it on the card: it runs and is logged.
  const again = pre(rt.chatOf(release.id), RELEASE, 'c10')
  await new Promise(resolve => setImmediate(resolve))
  const second = rt.approvalsView().find(entry => entry.claim === true)
  assert.match(second.display.zh, /已经跑过 release 0\.1\.14（\d\d:\d\d 成功）/)
  rt.answerApproval(second.id, 'allow')
  assert.deepEqual(await again, { kind: 'allow' })
  await post(rt.chatOf(release.id), 'bash', RELEASE, 'c10', 'started background job bash-99')

  // my_activity finds it from the own chat.
  const found = await h.ctx.registeredTools.get('my_activity').execute({ query: 'release' }, { agent: { id: chat } })
  assert.match(found, /you ran release 0\.1\.14/)
  assert.doesNotMatch(found, /bash-99/, 'only what this Bot ran')

  // A restart: the log and where each Session was are read back.
  await new Promise(resolve => setTimeout(resolve, 1100))
  await h.stop({ keep: true })
  const h2 = start(h.home)
  t.after(() => h2.stop())
  await h2.rt.load()
  await h2.rt.qiaoActivityLoad()
  const entries = h2.rt.qiaoActivity().filter(entry => entry.kind === 'action')
  assert.equal(entries.length, 2)
  assert.equal(entries[0].ok, true)
  // The second one was running in the process that ended: how it ended is not known, and it still counts.
  const third = h2.pre('g-chief', RELEASE, 'c11')
  await new Promise(resolve => setImmediate(resolve))
  const card3 = h2.rt.approvalsView().find(entry => entry.claim === true)
  assert.match(card3.display.zh, /阿岚 今天 \d\d:\d\d 在阿岚的私聊里已经跑过 release 0\.1\.14（结果不明）/)
  h2.rt.answerApproval(card3.id, 'reject')
  assert.equal((await third).kind, 'deny')
})

test('a failed release runs again without asking; a push is held only while one runs', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { rt, pre, post } = h
  const { release } = await team(h)
  const own = rt.chatOf(release.id)
  const foreground = { command: `cd ${REPO} && bash scripts/release.sh 0.1.15` }

  assert.deepEqual(await pre(own, foreground, 'f1'), { kind: 'allow' })
  await post(own, 'bash', foreground, 'f1', 'codesign failed\n[exit code: 1]')
  assert.equal(rt.qiaoActivity().at(-1).ok, false)
  assert.deepEqual(await pre('g-release', foreground, 'f2'), { kind: 'allow' }, 'after a failure: no card')

  const push = { command: `cd ${REPO} && git push origin main` }
  assert.deepEqual(await pre('g-chief', push, 'p1'), { kind: 'allow' })
  const held = pre(own, push, 'p2')
  await new Promise(resolve => setImmediate(resolve))
  const card = rt.approvalsView().find(entry => entry.claim === true)
  assert.match(card.display.zh, /在群「Qiao 迭代小组」已经跑过 git push origin main（还在跑）/)
  rt.answerApproval(card.id, 'reject')
  assert.equal((await held).kind, 'deny')
  await post('g-chief', 'bash', push, 'p1', 'To https://cnb.cool/x\n   fd68bdb..dd733c4  main -> main')
  assert.deepEqual(await pre(own, push, 'p3'), { kind: 'allow' }, 'a push that ended holds nothing')
})

test('what is logged and who hears it', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { rt, emit, pre, post } = h
  const { chief, release } = await team(h)
  const chat = rt.chatOf(chief)

  // Not a Bot's Session: passes through, nothing logged.
  assert.deepEqual(await pre('agent-mode-session', RELEASE, 'x1'), { kind: 'allow' })
  // A call that is no action is not logged.
  assert.deepEqual(await pre(chat, { command: 'git status' }, 'x2'), { kind: 'allow' })
  assert.equal(rt.qiaoActivity().length, 0)
  // A refusal downstream stands, with no card and no log.
  const denied = await h.ctx.listeners.get('tools/pre-execute').find(listener => String(listener).includes('askUserApproval'))(
    { name: 'bash', arguments: RELEASE, callId: 'x3', agent: { id: chat, session: { id: chat } }, signal: new AbortController().signal },
    async () => ({ kind: 'deny', reason: 'sandbox' }),
  )
  assert.deepEqual(denied, { kind: 'deny', reason: 'sandbox' })
  assert.equal(rt.qiaoActivity().length, 0)

  await emit(chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '以后阿岚检查完你核对没问题，你就自己让他发布就行' }] } })

  // A turn's end, with who opened it and the last words.
  await turnStart(h, chat)
  await emit(chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '规则改好了，也通知阿岚了' }] } } })
  rt.live.set(chat, { turn: undefined, texts: [], shown: 0 })
  await emit(chat, { type: 'turn/end', data: { turn: 1 } })

  // A delete is logged but never asks.
  assert.deepEqual(await pre(chat, { command: `cd ${REPO} && rm -rf bin/release/v0.1.13` }, 'd1'), { kind: 'allow' })
  await post(chat, 'bash', {}, 'd1', '')
  assert.deepEqual(await pre(chat, { command: `cd ${REPO} && rm -rf bin/release/v0.1.13` }, 'd2'), { kind: 'allow' })
  assert.equal(rt.qiaoActivity().filter(entry => entry.what === 'destroy').length, 2)
})

test('0.1.15: a release that failed in the sandbox is logged as failed, and its rerun asks nothing', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { rt, pre, post } = h
  const { release } = await team(h)
  const args = { command: `cd ${REPO} && bash scripts/release.sh 0.1.15 > /tmp/release-0.1.15.log 2>&1; echo "exit=$?"; tail -40 /tmp/release-0.1.15.log`, run_in_background: true }
  assert.deepEqual(await pre('g-release', args, 'r1'), { kind: 'allow' })
  await post('g-release', 'bash', args, 'r1', 'started background job bash-4f5f')
  await post('g-release', 'job_output', { job_id: 'bash-4f5f', wait: true }, 'r2', 'exit=1\nsynced packaging metadata to 0.1.15 (file_version 0.1.15)\ngo: qiao/bin: open /Users/me/Library/Caches/go-build/39/…-a: operation not permitted\n  ERROR   exit status 1\n[status: completed, exit code: 0]')
  const first = rt.qiaoActivity().find(entry => entry.what === 'release')
  assert.equal(first.ok, false)
  assert.equal(first.result, 'exit=1')
  // The rerun with full access: no card (it only failed before).
  assert.deepEqual(await pre('g-release', { ...args, sandbox_permissions: 'danger-full-access' }, 'r3'), { kind: 'allow' })
  await post('g-release', 'bash', args, 'r3', 'started background job bash-1ee0')
  await post('g-release', 'job_output', { job_id: 'bash-1ee0', wait: true }, 'r4', 'exit=0\nCurrent status: Accepted\n[status: completed, exit code: 0]')
  assert.equal(rt.qiaoActivity().filter(entry => entry.what === 'release').at(-1).ok, true)

  // Once it succeeded, the same Bot running it again is asked about, by its name.
  const again = pre(rt.chatOf(release.id), args, 'r5')
  await new Promise(resolve => setImmediate(resolve))
  const card = rt.approvalsView().find(entry => entry.claim === true)
  assert.match(card.display.zh, /^阿岚自己 今天 \d\d:\d\d 在群「Qiao 迭代小组」已经跑过 release 0\.1\.15（\d\d:\d\d 成功）。阿岚 现在要再跑一次/)
  assert.doesNotMatch(card.display.zh, /它自己|\d\d\/\d\d/)
  rt.answerApproval(card.id, 'reject')
  assert.equal((await again).kind, 'deny')
})
