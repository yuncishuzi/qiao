// Bot tools' errors the model could not act on (kb rule-packs design §20.3 H9, 远山 12-12):
// message_bot update_task said one sentence for three cases; wait_for_user errored for a Main Bot whose request had
// closed; remember's replace missed an entry quoted under the wrong topic.
//   vendor/dsh/node --test scripts/qiao-bot/host-errors.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../../internal/app/plugins/qiao-bot/index.js'
import { matchOutsideTopic } from '../../internal/app/plugins/qiao-bot/src/host/memory.js'
import { updateRefusal } from '../../internal/app/plugins/qiao-bot/src/host/tools.js'
import { fakeContext } from './fake-ctx.js'

test('update_task refusals say which case it is', () => {
  const sender = { id: 'm1', name: '小巧' }
  const target = { id: 'b2', name: '云舒' }
  assert.match(updateRefusal(undefined, { id: 't1', sender, target }), /t1 is over — 云舒 already handed it back.*new message_bot without update_task/)
  assert.match(updateRefusal({ from: 'b3', to: 'b2' }, { id: 't1', sender, target }), /not one you handed to 云舒/)
  assert.match(updateRefusal({ from: 'm1', to: 'b2' }, { id: 't1', sender, target }), /not running in 云舒's chat right now/)
})

test('replace / forget: an entry quoted whole under another topic is still found; a part of it is not', () => {
  const main = { topic: undefined }
  const pref = { topic: 'preference' }
  const entry = (text, file) => ({ text, file })
  const whole = '只有三类才放 `调试报告` 文件夹，其他放项目根目录'
  const all = [entry(whole, main), entry('报价单金额用公式', pref), entry('别的 调试报告 说明', pref), entry('重复的一条', main), entry('重复的一条', pref)]
  const inPref = all.filter(item => item.file === pref)
  assert.equal(matchOutsideTopic(all, inPref, whole), all[0])
  assert.equal(matchOutsideTopic(all, inPref, `  ${whole.replace(' ', '  ')} `), all[0], 'spacing aside')
  assert.equal(matchOutsideTopic(all, [], whole), all[0], 'a topic that does not exist')
  assert.equal(matchOutsideTopic(all, inPref, '只有三类才放'), undefined, 'only part of the entry: not across topics')
  assert.equal(matchOutsideTopic(all, inPref, '报价单金额'), undefined, 'found in the topic itself: the usual path')
  assert.equal(matchOutsideTopic(all, [], '重复的一条'), undefined, 'two entries are that text')
  assert.equal(matchOutsideTopic(all, inPref, '没有这条'), undefined)
})

test('wait_for_user: a Main Bot with no open request gets a note, not an error; a member is told it is not for it', async t => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-host-errors-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  writeFileSync(join(home, 'state.json'), JSON.stringify({
    version: 1,
    mainBotIds: ['m1'],
    revision: 1,
    whaleStored: true,
    bots: {
      m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '安排', model: 'deepseek/v4', instructions: '', createdAt: 1 },
      b2: { id: 'b2', sessionId: 'b2', name: '云舒', role: '看板', model: 'deepseek/v4', instructions: '', createdAt: 2 },
    },
    rooms: {},
    exchanges: [],
    exchangeTurns: {},
    questions: {},
  }))
  const ctx = fakeContext()
  t.after(() => ctx.dispose())
  const rt = createRuntime(ctx, { home })
  await rt.load()
  const tool = ctx.registeredTools.get('wait_for_user')
  const note = await tool.execute({ question: '要不要还原状态？' }, { agent: { id: 'm1', session: { id: 'm1' } } })
  assert.match(String(note), /No user request is open in this turn.*Ask the question in your reply/)
  await assert.rejects(tool.execute({ question: '要不要？' }, { agent: { id: 'b2', session: { id: 'b2' } } }), /for the Main Bot's user requests/)
  await assert.rejects(tool.execute({ question: '  ' }, { agent: { id: 'm1', session: { id: 'm1' } } }), /Give the question/)
})
