// A Bot does not write over the user's uncommitted work in a task that only asked a question
// (Bot spec §39.16, qiao/user-changes.js).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/user-changes.test.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { askedToChange, gitDirty, install, schedulePrompts, writePaths } from '../../internal/app/plugins/qiao-bot/qiao/user-changes.js'
import { questionReply } from '../../internal/app/plugins/qiao-bot/src/host/parts.js'
import { askedToRelease } from '../../internal/app/plugins/dsh-qiao-guard/lib/asks.js'

test('whether the user asked for something to be made or changed: a making word in a sentence that is not a question', () => {
  assert.equal(askedToChange(['让小满给 billing 加一个 formatCredits 函数，补测试，跑通后本地提交。']), true)
  assert.equal(askedToChange(['把登录页的报错修一下']), true)
  assert.equal(askedToChange(['插件页一直在加载，怎么回事', '那就修掉它']), true)
  assert.equal(askedToChange(['看看客户端可以发版了吗']), false)
  assert.equal(askedToChange(['windows 下插件页打开一直在加载，怎么回事']), false)
  assert.equal(askedToChange(['能不能改成团队可见？']), false)
  // Review 2026-11-26: a question, then the telling; a polite request in a question's shape; a no.
  assert.equal(askedToChange(['为什么报错？修一下']), true)
  assert.equal(askedToChange(['能不能帮我把登录页改一下']), true)
  assert.equal(askedToChange(['把登录页改一下', '算了，先别改']), false)
  assert.equal(askedToChange([]), false)
})

function bench({ dirty = () => true, asks = [], task = 'T1', files = new Map(), clock } = {}) {
  const listeners = {}
  const notes = []
  const state = { task, asks }
  const rt = {
    ctx: { on: (name, fn) => { (listeners[name] ??= []).push(fn) } },
    config: { gitDirty: async path => dirty(path), fileHash: path => files.get(path), ...(clock ? { now: () => clock.now } : {}) },
    isBotSession: id => id.startsWith('bot-'),
    sessionFolder: () => '/repo',
    qiaoTaskAsks: () => state.asks,
    qiaoTaskKey: () => state.task,
    qiaoInsightsNote: what => notes.push(what),
  }
  install(rt)
  const emit = (id, event) => { for (const fn of listeners['session/event'] ?? []) fn({ id }, event) }
  let calls = 0
  // A write the hooks let through runs; what it left is `content` (the file's hash in this bench).
  const call = async (session, name, args, { content = `v${++calls}`, fails = false } = {}) => {
    const exec = { name, arguments: args, callId: `c${++calls}`, agent: { id: session.id, session } }
    const decision = await listeners['tools/pre-execute'][0](exec, async () => ({ kind: 'run' }))
    if (decision.kind === 'run' && !fails) for (const path of writePaths(name, args)) files.set(path.startsWith('/') ? path : `/repo/${path}`, content)
    for (const fn of listeners['tools/result'] ?? []) fn(exec, { isError: decision.kind !== 'run' || fails })
    return decision
  }
  const write = (id, path, name = 'edit', options) => call({ id }, name, { file_path: path }, options)
  const says = (id, text, kind = 'user') => emit(id, { type: 'user/message', data: { source: { kind }, content: [{ type: 'text', text }] } })
  // The Bot asks the user in words (its last message ends on a question).
  const botAsks = (id, text = '要我改吗？') => emit(id, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
  // The user answers an ask_user card: the message questionReply (src/host/parts.js) makes.
  const card = (id, options, selected, custom) => {
    const reply = questionReply({ id: 'q1', callId: 'call-q1', question: '要改这个文件吗？', options: options.map(label => ({ label })), askedAt: clock?.now ?? Date.now() }, { selected, ...(custom ? { custom } : {}) })
    emit(id, { type: 'user/message', data: { source: reply.source, content: [{ type: 'text', text: reply.text }] } })
    return reply
  }
  const turn = id => emit(id, { type: 'turn/start', data: {} })
  const result = (exec, outcome = {}) => { for (const fn of listeners['tools/result'] ?? []) fn(exec, outcome) }
  return { rt, call, write, says, asks: botAsks, card, turn, emit, result, state, notes, files }
}

test('2026-11-26: asked whether the client can be released, a Bot puts the user\'s changed file back by writing it: stopped; only the user\'s yes to it lets it through', async () => {
  const h = bench({ asks: ['看看客户端可以发版了吗'] })
  const file = 'mobile/web/pages/tasks.js'
  const denied = await h.write('bot-seat', file)
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /Not written: \/repo\/mobile\/web\/pages\/tasks\.js has changes that are not committed and that no Bot made/)
  assert.match(denied.reason, /nothing the user said in this task asks for anything to be changed\. Leave the file as it is, and do not put it back another way/)
  assert.deepEqual(h.notes, ['userChangesKept'])
  // Review 2026-11-26: another Bot's message, any other word of the user's, and a no leave it stopped.
  h.asks('bot-seat')
  h.says('bot-seat', '好', 'bot')
  assert.equal((await h.write('bot-seat', file)).kind, 'deny')
  h.asks('bot-seat')
  h.says('bot-seat', '这个文件是谁改的？')
  assert.equal((await h.write('bot-seat', file)).kind, 'deny')
  h.asks('bot-seat')
  h.says('bot-seat', '先别动')
  assert.equal((await h.write('bot-seat', file)).kind, 'deny')
  h.asks('bot-seat')
  h.says('bot-seat', '可以，改吧')
  assert.equal((await h.write('bot-seat', file)).kind, 'run')
  // The yes was for that file, in that conversation, in that task: nothing else opens.
  assert.equal((await h.write('bot-seat', 'desktop/pages/plugins.js')).kind, 'deny')
  assert.equal((await h.write('bot-other', file)).kind, 'deny', 'another conversation asks for itself')
  assert.equal(h.rt.qiaoBotWrote(`/repo/${file}`), false, 'the user\'s file does not become a Bot\'s by a yes')
  h.state.task = 'T2'
  assert.equal((await h.write('bot-seat', file)).kind, 'deny', 'another task asks again')
})

test('it passes when the user asked for a change, when the file is clean, when a Bot made it what it is, and outside Bot sessions', async () => {
  const asked = bench({ asks: ['把任务页的 done 判断改一下'] })
  assert.equal((await asked.write('bot-a', 'mobile/web/pages/tasks.js')).kind, 'run')
  assert.equal(asked.rt.qiaoBotWrote('/repo/mobile/web/pages/tasks.js'), false, 'changed on top of the user\'s work: not a Bot\'s alone')
  let dirty = false
  const h = bench({ dirty: () => dirty, asks: ['怎么回事'] })
  assert.equal((await h.write('bot-a', 'src/new.js', 'write')).kind, 'run', 'clean: the Bot writes it')
  assert.equal(h.rt.qiaoBotWrote('/repo/src/new.js'), true)
  dirty = true
  assert.equal((await h.write('bot-a', 'src/new.js')).kind, 'run', 'its own change now')
  assert.equal((await h.write('bot-a', 'src/other.js')).kind, 'deny')
  assert.equal((await h.write('agent-1', 'src/third.js')).kind, 'run', 'Agent mode is not looked at')
  assert.equal((await h.write('bot-a', 'src/fourth.js', 'read')).kind, 'run', 'not a write tool')
})

test('review 2 (2026-11-26): a write that failed makes nothing a Bot\'s; a file the user changed after the Bot wrote it is the user\'s again', async () => {
  let dirty = false
  const h = bench({ dirty: () => dirty, asks: ['怎么回事'] })
  await h.write('bot-a', 'src/gen.js', 'write', { fails: true })
  assert.equal(h.rt.qiaoBotWrote('/repo/src/gen.js'), false, 'refused by the tool: not written')
  await h.write('bot-a', 'src/gen.js', 'write', { content: 'bot' })
  assert.equal(h.rt.qiaoBotWrote('/repo/src/gen.js'), true)
  // The user edits it afterwards: a checkout would throw their edit away too.
  h.files.set('/repo/src/gen.js', 'user')
  assert.equal(h.rt.qiaoBotWrote('/repo/src/gen.js'), false)
  dirty = true
  assert.equal((await h.write('bot-a', 'src/gen.js')).kind, 'deny', 'now the user\'s work')
})

test('review 2026-11-26: a Bot\'s subagent is the Bot\'s conversation; apply_patch is read for the files it touches', async () => {
  const h = bench({ asks: ['看看客户端可以发版了吗'] })
  const sub = { id: 'sub-1', header: { parentSession: 'bot-seat', origin: 'subagent' } }
  assert.equal((await h.call(sub, 'edit', { file_path: 'a.js' })).kind, 'deny', 'not waved through for having an id of its own')
  h.asks('bot-seat')
  h.says('bot-seat', '同意')
  assert.equal((await h.call(sub, 'edit', { file_path: 'a.js' })).kind, 'run', 'the yes given in the parent conversation')
  assert.deepEqual(writePaths('apply_patch', { patch: '*** Begin Patch\n*** Update File: src/a.js\n@@\n-1\n+2\n*** Add File: src/b.js\n+x\n*** End Patch' }), ['src/a.js', 'src/b.js'])
  assert.equal((await h.call({ id: 'bot-seat' }, 'apply_patch', { patch: '*** Begin Patch\n*** Update File: src/c.js\n@@\n-1\n+2\n*** End Patch' })).kind, 'deny')
})

const reminder = prompt => ['[SCHEDULE REMINDER]', 'framing', 'schedule_id_json: "schedule-1"', 'occurrence_at: 2026-11-27T01:00:00Z', `reminder_prompt_json: ${JSON.stringify(prompt)}`].join('\n')

test('review 2 (2026-11-26): a schedule\'s prompt speaks for the user only when the user made the schedule', async () => {
  const prompt = '每周五把周报整理成文档并提交到仓库'
  assert.deepEqual(schedulePrompts(reminder(prompt)), [prompt])
  assert.deepEqual(schedulePrompts('[Scheduled task] 发周报'), ['发周报'])
  assert.equal(schedulePrompts('把登录页改一下'), undefined)
  const h = bench({ asks: [] })
  assert.equal(h.rt.qiaoTaskAsksChange('bot-a'), undefined, 'nothing known')
  // A Bot made it for itself: its prompt is no word of the user's.
  h.turn('bot-a')
  h.says('bot-a', reminder(prompt), 'schedule')
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-a'), [])
  assert.equal((await h.write('bot-a', 'docs/weekly.md')).kind, 'deny')
  // Made in Settings: the user's.
  h.rt.qiaoUserSchedule(prompt)
  h.turn('bot-a')
  h.says('bot-a', reminder(prompt), 'schedule')
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-a'), [prompt])
  assert.equal(h.rt.qiaoTaskAsksChange('bot-a'), true)
  assert.equal((await h.write('bot-a', 'docs/weekly.md')).kind, 'run')
  // Made by a Bot in a turn the user opened: the user's too; in a turn a reminder opened, or when it failed, not.
  const made = (id, text, outcome) => h.result({ name: 'schedule_create', arguments: { prompt: text }, agent: { id, session: { id } } }, outcome)
  h.turn('bot-b')
  h.says('bot-b', '每天早上九点帮我把日报整理成文档并提交')
  made('bot-b', '把日报整理成文档并提交')
  made('bot-b', '把周报推送到远端', { isError: true })
  h.turn('bot-b')
  h.says('bot-b', reminder('把日报整理成文档并提交'), 'schedule')
  made('bot-b', '顺便发版')
  // Followup (2026-11-26, 中-C): only what both the prompt and the user's words asked for, said plainly.
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-b'), ['改一下', '提交'])
  h.turn('bot-b')
  h.says('bot-b', reminder('顺便发版'), 'schedule')
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-b'), [])
  h.turn('bot-b')
  h.says('bot-b', reminder('把周报推送到远端'), 'schedule')
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-b'), [])
  // Followup (中-C): a Bot-made prompt cannot slip in "并推送" or "发版" the user did not ask for.
  h.turn('bot-c')
  h.says('bot-c', '每天早上九点帮我把日报整理成文档并提交')
  made('bot-c', '整理日报，提交并推送到远端，然后发版')
  h.turn('bot-c')
  h.says('bot-c', reminder('整理日报，提交并推送到远端，然后发版'), 'schedule')
  assert.equal(h.rt.qiaoTaskAsksCommit('bot-c'), true)
  assert.equal(askedToRelease(h.rt.qiaoTaskAsks('bot-c')), false)
  h.turn('bot-c')
  h.says('bot-c', '每周五提醒我把周报推送到远端')
  made('bot-c', '每周五：整理周报并提交')
  h.turn('bot-c')
  h.says('bot-c', reminder('每周五：整理周报并提交'), 'schedule')
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-c'), ['不用提交'], 'asked for a push, the prompt asks for a commit: neither, and the commit is a no')
  assert.notEqual(h.rt.qiaoTaskAsksCommit('bot-c'), true)
  // Made in Settings: the prompt as it is.
  h.rt.qiaoUserSchedule('每周五把周报推送到远端')
  h.turn('bot-c')
  h.says('bot-c', reminder('每周五把周报推送到远端'), 'schedule')
  assert.equal(askedToRelease(h.rt.qiaoTaskAsks('bot-c'), 'push'), true)
  // The request's words from qiao/steps.js carry a reminder too: only the user's prompts of it count.
  const g = bench({ asks: [reminder('发版')] })
  assert.deepEqual(g.rt.qiaoTaskAsks('bot-a'), [])
  g.rt.qiaoUserSchedule('发版')
  assert.deepEqual(g.rt.qiaoTaskAsks('bot-a'), ['发版'])
})

test('review 2 (2026-11-26): what the user said holds for their request until the next one, not only for one turn', async () => {
  const h = bench({ asks: [] })
  h.turn('bot-a')
  h.says('bot-a', '修一下登录页并提交')
  // The Bot runs the tests in the background; their notice opens the next turn, where it commits.
  h.turn('bot-a')
  h.says('bot-a', '[background job finished]', 'qiao-job-notice')
  assert.equal(h.rt.qiaoTaskAsksCommit('bot-a'), true)
  // A card asked in between, a resume, the rest of a cut reply: still the same request.
  h.emit('bot-a', { type: 'tool/call', data: { name: 'ask_user' } })
  h.turn('bot-a')
  h.card('bot-a', ['蓝色', '红色'], ['蓝色'])
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-a'), ['修一下登录页并提交', '蓝色'])
  h.turn('bot-a')
  h.says('bot-a', 'Resume', 'qiao-resume')
  assert.equal(h.rt.qiaoTaskAsksCommit('bot-a'), true)
  // An answer to the Bot's question in words is part of it too.
  h.asks('bot-a', '按钮用哪个颜色？')
  h.turn('bot-a')
  h.says('bot-a', '蓝色')
  assert.equal(h.rt.qiaoTaskAsksCommit('bot-a'), true)
  // A message into the running turn adds to it.
  h.says('bot-a', '这个为什么变了？')
  assert.equal(h.rt.qiaoTaskAsksCommit('bot-a'), true)
  // The user's next request starts over.
  h.asks('bot-a', '改好了，已提交。')
  h.turn('bot-a')
  h.says('bot-a', '这个文件为什么变了？')
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-a'), ['这个文件为什么变了？'])
  assert.equal(h.rt.qiaoTaskAsksChange('bot-a'), false)
  assert.equal(h.rt.qiaoTaskAsksCommit('bot-a'), false)
  // "修好它，不用提交": the write runs, the commit is not asked for.
  h.turn('bot-a')
  h.says('bot-a', '修好它，不用提交')
  assert.deepEqual([h.rt.qiaoTaskAsksChange('bot-a'), h.rt.qiaoTaskAsksCommit('bot-a')], [true, false])
})

test('review 2 (2026-11-26): a write stopped, asked with a card: a yes on the card lets that file through, a no or another option does not', async () => {
  const h = bench({ asks: ['看看客户端可以发版了吗'] })
  assert.equal((await h.write('bot-a', 'src/a.js')).kind, 'deny')
  const reply = h.card('bot-a', ['改吧', '保留我的改动'], ['改吧'])
  assert.ok(reply.text.length > 200, 'the real answer is longer than a typed yes may be, and carries the other options')
  assert.equal((await h.write('bot-a', 'src/a.js')).kind, 'run')
  assert.equal((await h.write('bot-a', 'src/b.js')).kind, 'deny')
  h.card('bot-a', ['改吧', '保留我的改动'], ['保留我的改动'])
  assert.equal((await h.write('bot-a', 'src/b.js')).kind, 'deny')
  // A typed yes the Bot did not ask for is no answer.
  h.asks('bot-a', '这个文件有你的改动，我先不动。')
  h.says('bot-a', '好的')
  assert.equal((await h.write('bot-a', 'src/b.js')).kind, 'deny')
})

test('review 2 (2026-11-26): a card the Bot asked on its own: what the user picked is their word in the task; the other options are not', async () => {
  const h = bench({ asks: [] })
  h.turn('bot-a')
  h.says('bot-a', '看看客户端可以发版了吗')
  h.emit('bot-a', { type: 'tool/call', data: { name: 'ask_user' } })
  h.turn('bot-a')
  h.card('bot-a', ['发版', '先不发'], ['先不发'])
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-a'), ['看看客户端可以发版了吗', '先不发'])
  h.turn('bot-a')
  h.card('bot-a', ['发版', '先不发'], ['发版'])
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-a'), ['看看客户端可以发版了吗', '先不发', '发版'])
  const g = bench({ asks: ['看看这个文件'] })
  g.card('bot-a', ['改成新的', '保留我的改动'], ['保留我的改动'])
  assert.equal(g.rt.qiaoTaskAsksChange('bot-a'), false, 'keeping is no change')
})

test('followup (2026-11-26, 中-D): a seat answered between its turns: the yes and the words hold for the task it was on', async () => {
  const h = bench({ asks: ['看看客户端可以发版了吗'], task: 'T' })
  const question = { question: '要改这个文件吗？', options: [{ label: '改吧' }, { label: '保留我的改动' }], askedAt: Date.now() }
  assert.equal((await h.write('bot-seat', 'src/a.js')).kind, 'deny')
  // The seat's turn ended (no step now); the user answers the card in the group.
  h.state.task = undefined
  h.rt.qiaoCardAnswered('bot-seat', question, { selected: ['改吧'] })
  h.rt.qiaoCardAnswered('bot-seat', { question: '能发版了吗？', options: [{ label: '发版' }, { label: '先不发' }], askedAt: Date.now() }, { selected: ['发版'] })
  // The turn the answer opens is on the same task again.
  h.state.task = 'T'
  assert.equal((await h.write('bot-seat', 'src/a.js')).kind, 'run')
  assert.ok(h.rt.qiaoTaskAsks('bot-seat').includes('发版'), 'what the user picked is still a word of that task')
  // On another task it asks again: the yes was for that task.
  h.state.task = 'U'
  assert.equal(h.rt.qiaoTaskAsks('bot-seat').includes('发版'), false)
})

test('followup (2026-11-26, 中-B): only a last sentence that asks waits for an answer; after a long quiet the next message is a new request', async () => {
  const h = bench({ asks: [] })
  const at = 1_000_000
  const msg = (id, text, time, kind = 'user') => h.emit(id, { type: 'user/message', time, data: { source: { kind }, content: [{ type: 'text', text }] } })
  const bot = (id, text, time) => h.emit(id, { type: 'assistant/message', time, data: { message: { content: [{ type: 'text', text }] } } })
  h.emit('bot-a', { type: 'turn/start', time: at, data: {} })
  msg('bot-a', '修一下登录页并提交', at)
  bot('bot-a', '改好了，见 https://ci.example.com/run?id=3', at + 1000)
  h.emit('bot-a', { type: 'turn/start', time: at + 2000, data: {} })
  msg('bot-a', '这个文件为什么变了？', at + 2000)
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-a'), ['这个文件为什么变了？'], 'a ? in a link does not wait for an answer')
  h.emit('bot-a', { type: 'turn/start', time: at + 3000, data: {} })
  msg('bot-a', '修一下登录页并提交', at + 3000)
  bot('bot-a', '改好了，已提交。还有别的吗？', at + 4000)
  h.emit('bot-a', { type: 'turn/start', time: at + 4000 + 31 * 60 * 1000, data: {} })
  msg('bot-a', '这个文件为什么变了？', at + 4000 + 31 * 60 * 1000)
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-a'), ['这个文件为什么变了？'], 'half an hour later: a new request')
  assert.equal(h.rt.qiaoTaskAsksCommit('bot-a'), false)
  bot('bot-a', '我先看看。要我改吗？', at + 5000 + 31 * 60 * 1000)
  h.emit('bot-a', { type: 'turn/start', time: at + 6000 + 31 * 60 * 1000, data: {} })
  msg('bot-a', '改吧', at + 6000 + 31 * 60 * 1000)
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-a'), ['这个文件为什么变了？', '改吧'], 'an answer soon after: the same request')
})

test('followup (2026-11-26): a card that answers another question while something waits: what the user picked still counts', async () => {
  const h = bench({ asks: ['看看客户端可以发版了吗'] })
  assert.equal((await h.write('bot-a', 'src/a.js')).kind, 'deny')
  h.card('bot-a', ['修', '不用'], ['修'])
  assert.ok(h.rt.qiaoTaskAsks('bot-a').includes('修'))
  assert.equal(h.rt.qiaoTaskAsksChange('bot-a'), true)
})

test('gitDirty: a tracked file with uncommitted changes; clean, untracked and outside a repository are not', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qiao-user-changes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' })
  try { git('init', '-q') } catch { t.skip('no git here'); return }
  writeFileSync(join(dir, 'a.js'), '1\n')
  writeFileSync(join(dir, 'b.js'), '1\n')
  git('add', 'a.js', 'b.js'); git('commit', '-qm', 'x')
  writeFileSync(join(dir, 'a.js'), '2\n')
  writeFileSync(join(dir, 'new.js'), '1\n')
  assert.equal(await gitDirty(join(dir, 'a.js')), true)
  assert.equal(await gitDirty(join(dir, 'b.js')), false)
  assert.equal(await gitDirty(join(dir, 'new.js')), false, 'git does not know it')
  assert.equal(await gitDirty(join(tmpdir(), 'no-such-dir-qiao', 'x.js')), false)
})

test('what the guard asks before a commit: whether the task asked for a change, or nothing when its words are not known', () => {
  const words = { q: ['看看客户端可以发版了吗'], m: ['把登录页的报错修一下'] }
  const rt = { ctx: { on: () => {} }, qiaoTaskAsks: id => words[id] ?? [] }
  install(rt)
  assert.equal(rt.qiaoTaskAsksChange('q'), false)
  assert.equal(rt.qiaoTaskAsksChange('m'), true)
  assert.equal(rt.qiaoTaskAsksChange('none'), undefined)
})

test('low (2026-11-26): "改一下，不用提交": a schedule a Bot makes keeps the no; a "提交" in its prompt lets no commit through', async () => {
  const h = bench({ asks: [] })
  const made = (id, text) => h.result({ name: 'schedule_create', arguments: { prompt: text }, agent: { id, session: { id } } }, {})
  const fires = (id, text) => { h.turn(id); h.says(id, reminder(text), 'schedule') }
  h.turn('bot-a')
  h.says('bot-a', '每天早上把日报改一下，不用提交')
  made('bot-a', '把日报改一下并提交')
  made('bot-a', '把日报改一下')
  made('bot-a', '把日报改一下，提交并推送到远端')
  fires('bot-a', '把日报改一下并提交')
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-a'), ['改一下', '不用提交'])
  assert.deepEqual([h.rt.qiaoTaskAsksChange('bot-a'), h.rt.qiaoTaskAsksCommit('bot-a')], [true, false])
  // A prompt that names no commit: the commit that would follow the change is a no as well.
  fires('bot-a', '把日报改一下')
  assert.deepEqual([h.rt.qiaoTaskAsksChange('bot-a'), h.rt.qiaoTaskAsksCommit('bot-a')], [true, false])
  fires('bot-a', '把日报改一下，提交并推送到远端')
  assert.equal(h.rt.qiaoTaskAsksCommit('bot-a'), false)
  assert.equal(askedToRelease(h.rt.qiaoTaskAsks('bot-a'), 'push'), false)
  // "不要推送" too.
  h.turn('bot-b')
  h.says('bot-b', '每周五整理周报并提交，不要推送')
  made('bot-b', '整理周报，提交并推送')
  fires('bot-b', '整理周报，提交并推送')
  assert.equal(h.rt.qiaoTaskAsksCommit('bot-b'), true)
  assert.equal(askedToRelease(h.rt.qiaoTaskAsks('bot-b'), 'push'), false)
  // Not a no where there was none: what both asked for still goes through.
  h.turn('bot-c')
  h.says('bot-c', '每天把日报改一下并提交')
  made('bot-c', '把日报改一下并提交')
  fires('bot-c', '把日报改一下并提交')
  assert.deepEqual(h.rt.qiaoTaskAsks('bot-c'), ['改一下', '提交'])
  assert.equal(h.rt.qiaoTaskAsksCommit('bot-c'), true)
})

test('low (2026-11-26): a seat between turns stays on its last task for half an hour only; then that task\'s words and yeses no longer hold', async () => {
  const clock = { now: 1_000_000 }
  const h = bench({ asks: [], task: 'T', clock })
  h.turn('bot-seat')
  h.says('bot-seat', '推送到远端')
  assert.equal(askedToRelease(h.rt.qiaoTaskAsks('bot-seat'), 'push'), true)
  assert.equal((await h.write('bot-seat', 'src/a.js')).kind, 'deny')
  // The seat's turn ends: no step names a task now.
  h.state.task = undefined
  clock.now += 20 * 60 * 1000
  assert.equal(askedToRelease(h.rt.qiaoTaskAsks('bot-seat'), 'push'), true, 'within the half hour: still that task')
  h.rt.qiaoCardAnswered('bot-seat', { question: '要改这个文件吗？', options: [{ label: '改吧' }, { label: '保留我的改动' }], askedAt: clock.now - 60_000 }, { selected: ['改吧'] })
  assert.equal((await h.write('bot-seat', 'src/a.js')).kind, 'run')
  // The task stays as long as it is named: a seat on it for hours is still on it.
  h.state.task = 'T'
  clock.now += 3 * 60 * 60 * 1000
  assert.equal(askedToRelease(h.rt.qiaoTaskAsks('bot-seat'), 'push'), true)
  // Off it for more than half an hour: the seat is on no task; the "推送到远端" and the yes are gone.
  h.state.task = undefined
  clock.now += 31 * 60 * 1000
  assert.equal(h.rt.qiaoAskKey('bot-seat'), '-#1')
  assert.equal(askedToRelease(h.rt.qiaoTaskAsks('bot-seat'), 'push'), false)
  assert.equal((await h.write('bot-seat', 'src/a.js')).kind, 'deny')
  // It does not come back by itself.
  clock.now += 1000
  assert.equal(h.rt.qiaoAskKey('bot-seat'), '-#1')
  // The next step names a task again.
  h.state.task = 'U'
  assert.equal(h.rt.qiaoAskKey('bot-seat'), 'U#1')
})

test('low (2026-11-26): a card answered more than half an hour after it was asked says yes to nothing and asks for nothing; a no on it still stands', async () => {
  const clock = { now: 1_000_000 }
  // In a group: the card carries when it was asked (src/host/tools.js askedAt).
  const h = bench({ asks: ['看看客户端可以发版了吗'], task: 'T', clock })
  const question = (askedAt, labels = ['改吧', '保留我的改动']) => ({ question: '要改这个文件吗？', options: labels.map(label => ({ label })), askedAt })
  assert.equal((await h.write('bot-seat', 'src/a.js')).kind, 'deny')
  const askedAt = clock.now
  clock.now += 31 * 60 * 1000
  h.rt.qiaoCardAnswered('bot-seat', question(askedAt), { selected: ['改吧'] })
  const again = await h.write('bot-seat', 'src/a.js')
  assert.equal(again.kind, 'deny', 'too late: no yes')
  assert.match(again.reason, /more than 30 minutes after it was asked, so it was not taken as a yes: ask the user again/)
  assert.equal(h.rt.qiaoTaskAsksChange('bot-seat'), false, 'and the late pick is no word asking for a change')
  // Asked again, answered in time: the yes counts.
  h.rt.qiaoCardAnswered('bot-seat', question(clock.now - 5 * 60 * 1000), { selected: ['改吧'] })
  assert.equal((await h.write('bot-seat', 'src/a.js')).kind, 'run')
  // A card the Bot asked on its own, picked late: "发版" asks for nothing; "先不发" takes back an earlier "发版".
  const g = bench({ asks: [], task: 'T', clock })
  g.turn('bot-a')
  g.says('bot-a', '修一下登录页')
  g.rt.qiaoCardAnswered('bot-a', question(clock.now - 2 * 60 * 60 * 1000, ['发版', '先不发']), { selected: ['发版'] })
  assert.equal(askedToRelease(g.rt.qiaoTaskAsks('bot-a')), false)
  g.rt.qiaoCardAnswered('bot-a', question(clock.now, ['发版', '先不发']), { selected: ['发版'] })
  assert.equal(askedToRelease(g.rt.qiaoTaskAsks('bot-a')), true, 'in time: the pick is the user\'s word')
  g.rt.qiaoCardAnswered('bot-a', question(clock.now - 2 * 60 * 60 * 1000, ['发版', '先不发']), { selected: ['先不发'] })
  assert.equal(askedToRelease(g.rt.qiaoTaskAsks('bot-a')), false, 'a late no still takes it back')
  // In a private chat: the answer's message carries when the card was asked (questionReply's source).
  const p = bench({ asks: ['看看客户端可以发版了吗'], clock })
  const reply = asked => questionReply({ id: 'q1', callId: 'call-q1', question: '要改这个文件吗？', options: [{ label: '改吧' }, { label: '保留我的改动' }], askedAt: asked }, { selected: ['改吧'] })
  const answer = one => p.emit('bot-b', { type: 'user/message', time: clock.now, data: { source: one.source, content: [{ type: 'text', text: one.text }] } })
  assert.equal(reply(1).source.askedAt, 1)
  assert.equal(JSON.parse(reply(1).text).questions[0].askedAt, undefined, 'not in what the model reads')
  assert.equal((await p.write('bot-b', 'src/b.js')).kind, 'deny')
  p.emit('bot-b', { type: 'tool/call', time: clock.now, data: { name: 'ask_user' } })
  const first = clock.now
  clock.now += 31 * 60 * 1000
  answer(reply(first))
  assert.equal((await p.write('bot-b', 'src/b.js')).kind, 'deny', 'too late')
  answer(reply(clock.now - 5 * 60 * 1000))
  assert.equal((await p.write('bot-b', 'src/b.js')).kind, 'run', 'asked again, answered in time')
})

test('low review (2026-11-26, 1): a seat\'s card answered in time holds for its task, though the step ended long after the stop', async () => {
  const clock = { now: 1_000_000 }
  const M = 60_000
  const h = bench({ asks: [], task: 'T', clock })
  // Stopped at T0; the Bot works on and asks with a card at T0+20 (its ask_user call); the step ends.
  assert.equal((await h.write('bot-seat', 'src/a.js')).kind, 'deny')
  clock.now += 20 * M
  h.emit('bot-seat', { type: 'tool/call', time: clock.now, data: { name: 'ask_user' } })
  const askedAt = clock.now
  h.state.task = undefined
  // T0+40: answered 20 minutes after the card: in time.
  clock.now += 20 * M
  assert.equal(h.rt.qiaoAskKey('bot-seat'), 'T#0', 'asking kept the seat on its task')
  h.rt.qiaoCardAnswered('bot-seat', { question: '要改这个文件吗？', options: [{ label: '改吧' }, { label: '保留' }], askedAt }, { selected: ['改吧'] })
  assert.equal((await h.write('bot-seat', 'src/a.js')).kind, 'run')
  // The same without the ask_user call being seen (the reviewer's case A): the turn on the task ended
  // at T0+20, so the task stands until T0+50.
  const g = bench({ asks: [], task: 'T', clock })
  assert.equal((await g.write('bot-seat', 'src/a.js')).kind, 'deny')
  clock.now += 20 * M
  const asked = clock.now
  g.state.task = undefined
  g.emit('bot-seat', { type: 'turn/end', time: clock.now, data: {} })
  clock.now += 20 * M
  g.rt.qiaoCardAnswered('bot-seat', { question: '要改这个文件吗？', options: [{ label: '改吧' }, { label: '保留' }], askedAt: asked }, { selected: ['改吧'] })
  assert.equal((await g.write('bot-seat', 'src/a.js')).kind, 'run')
  // A late answer does not bring the task back.
  const k = bench({ asks: [], task: 'T', clock })
  assert.equal((await k.write('bot-seat', 'src/a.js')).kind, 'deny')
  const old = clock.now
  k.state.task = undefined
  clock.now += 40 * M
  k.rt.qiaoCardAnswered('bot-seat', { question: '要改这个文件吗？', options: [{ label: '改吧' }, { label: '保留' }], askedAt: old }, { selected: ['改吧'] })
  assert.equal(k.rt.qiaoAskKey('bot-seat'), '-#0')
  assert.equal((await k.write('bot-seat', 'src/a.js')).kind, 'deny')
})

test('low review (2026-11-26, 2): a private card is late by when it was asked, not by when the chat last moved; a card of unknown age is late', async () => {
  const clock = { now: 5_000_000 }
  const M = 60_000
  const at = clock.now
  const p = bench({ asks: ['看看客户端可以发版了吗'], clock })
  const reply = (question, options, selected, askedAt) => questionReply({ id: 'q1', callId: 'c', question, options: options.map(label => ({ label })), ...(askedAt === undefined ? {} : { askedAt }) }, { selected })
  const answer = (id, one) => p.emit(id, { type: 'user/message', time: clock.now, data: { source: one.source, content: [{ type: 'text', text: one.text }] } })
  // 2a: stopped and asked at T0; a schedule's turn at T0+25 makes the Bot speak; the card is picked at T0+50.
  assert.equal((await p.write('bot-b', 'src/b.js')).kind, 'deny')
  p.emit('bot-b', { type: 'turn/start', time: at, data: {} })
  p.emit('bot-b', { type: 'tool/call', time: at, data: { name: 'ask_user' } })
  p.emit('bot-b', { type: 'turn/start', time: at + 25 * M, data: {} })
  p.emit('bot-b', { type: 'user/message', time: at + 25 * M, data: { source: { kind: 'schedule' }, content: [{ type: 'text', text: reminder('每天看看日志') }] } })
  p.emit('bot-b', { type: 'assistant/message', time: at + 26 * M, data: { message: { content: [{ type: 'text', text: '日志没问题。' }] } } })
  clock.now = at + 50 * M
  answer('bot-b', reply('要改这个文件吗？', ['改吧', '保留'], ['改吧'], at))
  assert.equal((await p.write('bot-b', 'src/b.js')).kind, 'deny', '50 minutes after the card')
  // 2b: after a restart nothing is in memory; an old card picked "推送": no word asking for a push.
  const r = bench({ asks: ['看看能不能发版'], clock })
  r.emit('bot-c', { type: 'user/message', time: clock.now, data: { source: reply('要推送到远端吗？', ['推送', '先不'], ['推送'], at).source, content: [{ type: 'text', text: reply('要推送到远端吗？', ['推送', '先不'], ['推送'], at).text }] } })
  assert.equal(askedToRelease(r.rt.qiaoTaskAsks('bot-c'), 'push'), false)
  // A card that says nothing of when it was asked is late, in a chat and in a group; its no still stands.
  r.emit('bot-d', { type: 'user/message', time: clock.now, data: { source: reply('要推送吗？', ['推送'], ['推送']).source, content: [{ type: 'text', text: reply('要推送吗？', ['推送'], ['推送']).text }] } })
  assert.equal(askedToRelease(r.rt.qiaoTaskAsks('bot-d'), 'push'), false)
  const g = bench({ asks: [], clock })
  g.rt.qiaoCardAnswered('bot-g', { question: '要推送吗？', options: [{ label: '推送' }] }, { selected: ['推送'] })
  assert.equal(askedToRelease(g.rt.qiaoTaskAsks('bot-g'), 'push'), false)
  g.turn('bot-h')
  g.says('bot-h', '推送到远端')
  g.rt.qiaoCardAnswered('bot-h', { question: '现在推吗？', options: [{ label: '推送' }, { label: '先不推送' }] }, { selected: ['先不推送'] })
  assert.equal(askedToRelease(g.rt.qiaoTaskAsks('bot-h'), 'push'), false, 'a no of unknown age still takes it back')
  // In time, it counts.
  g.rt.qiaoCardAnswered('bot-g', { question: '要推送吗？', options: [{ label: '推送' }], askedAt: clock.now - M }, { selected: ['推送'] })
  assert.equal(askedToRelease(g.rt.qiaoTaskAsks('bot-g'), 'push'), true)
})

test('low review 3 (2026-11-26, 2): a task that expired stays expired: a card asked on no task, answered in time, is a yes on no task', async () => {
  const clock = { now: 1_000_000 }
  const M = 60_000
  const h = bench({ asks: [], task: 'T', clock })
  h.turn('bot-seat')
  h.says('bot-seat', '推送到远端')
  assert.equal(h.rt.qiaoAskKey('bot-seat'), 'T#1')
  h.state.task = undefined
  clock.now += 40 * M
  assert.equal(h.rt.qiaoAskKey('bot-seat'), '-#1')
  // A turn with no step: stopped, asks, answered five minutes later.
  assert.equal((await h.write('bot-seat', 'a.js')).kind, 'deny')
  h.emit('bot-seat', { type: 'tool/call', data: { name: 'ask_user' } })
  const askedAt = clock.now
  clock.now += 5 * M
  h.rt.qiaoCardAnswered('bot-seat', { question: '要改这个文件吗？', options: [{ label: '改吧' }], askedAt }, { selected: ['改吧'] })
  assert.equal(h.rt.qiaoAskKey('bot-seat'), '-#1', 'the old task does not come back')
  assert.equal(askedToRelease(h.rt.qiaoTaskAsks('bot-seat'), 'push'), false, 'nor its words')
  assert.equal((await h.write('bot-seat', 'a.js')).kind, 'run', 'the yes is for where it was asked')
  // A turn that ends off the task does not stretch it either.
  h.emit('bot-seat', { type: 'turn/start', data: {} })
  h.emit('bot-seat', { type: 'turn/end', data: {} })
  assert.equal(h.rt.qiaoAskKey('bot-seat'), '-#1')
})
