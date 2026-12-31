// A row that is stopped hands over what it has (Bot spec §41.1, qiao/partial.js): the files its
// turns wrote in the working folder, what it said last, what it handed on; on the row, to the
// Bot that handed it out, and on the task board.
//
//   vendor/dsh/node --test scripts/qiao-bot/partial.test.mjs
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { partialLine, relativeIn } from '../../internal/app/plugins/qiao-bot/qiao/partial.js'
import { start, team, waitFor } from './sheet-harness.js'

const rows = rt => Object.values(rt.state.qiaoSteps ?? {}).flat().filter(step => typeof step.row === 'string')
const rowOf = (rt, botId) => rows(rt).filter(step => step.botId === botId).at(-1)
const live = (h, exec, turn = 7) => h.rt.live.get(exec.agent.id) ?? h.rt.live.set(exec.agent.id, { turn, texts: [], shown: 0, since: Date.now() })

test('a path counts only inside the working folder, by its path there', () => {
  assert.equal(relativeIn('/w/team/notes/a.md', ['/w/team']), 'notes/a.md')
  assert.equal(relativeIn('/w/other/a.md', ['/w/team']), undefined)
  assert.equal(relativeIn('/w/team', ['/w/team']), undefined)
  assert.equal(relativeIn('notes/a.md', ['/w/team']), undefined)
  assert.equal(relativeIn('/w/room/x.docx', [undefined, '/w/team', '/w/room']), 'x.docx')
})

test('what the lead reads of a row not done: files, hand-over, what it handed on', () => {
  const line = partialLine({ files: [{ path: '/w/a.md', rel: 'notes/a.md' }], said: '查到一半：是缓存', sent: [{ tool: 'message_bot', to: '小巧', text: '先报一句' }] }, '苏木')
  assert.equal(line, '苏木 did not finish this part. It already has (in its working folder): notes/a.md. Its hand-over: "查到一半：是缓存" What it handed on before it stopped: to 小巧: "先报一句".')
  assert.equal(partialLine(undefined, 'x'), '')
  assert.equal(partialLine({ files: [] }, 'x'), '', 'nothing to say')
})

test('a row the user stops keeps the files it wrote in its folder and shows them on the board; no wrap-up', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await crew.inTurn(async (exec) => {
    live(h, exec)
    await crew.tool('message_bot', { to: 'Dev', message: '把三个页面的加载问题各写一份笔记' }, exec)
  }, '查插件页')
  await crew.endTurn()
  const row = rowOf(h.rt, crew.ids.Dev)
  const devChat = h.rt.chatOf(crew.ids.Dev)
  const folder = h.rt.sessionFolder({ id: devChat })
  assert.ok(folder, 'Dev has a folder')
  mkdirSync(join(folder, 'notes'), { recursive: true })
  const note = join(folder, 'notes', 'plugins.md')
  writeFileSync(note, '# 插件页\n')
  await h.emit(devChat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(devChat, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: row.id, senderSessionId: crew.chief }, content: [{ type: 'text', text: '写笔记' }] } })
  await h.emit(devChat, { type: 'tool/call', data: { name: 'write', callId: 'c1', arguments: { file_path: note, content: '# 插件页\n' } } })
  await h.emit(devChat, { type: 'tool/call', data: { name: 'write', callId: 'c2', arguments: { file_path: '/tmp/elsewhere-scratch.md', content: 'x' } } })
  await h.emit(devChat, { type: 'tool/call', data: { name: 'message_bot', callId: 'c3', arguments: { to: 'Review', message: '插件页的笔记写好了，先看看' } } })
  assert.deepEqual(row.wrote.map(file => file.rel), ['notes/plugins.md'], 'only what is in its folder')
  await h.emit(devChat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '写完插件页，剩下两页没写' }] } } })
  // The user's stop: no wrap-up, the turn ends now.
  h.rt.qiaoRowFailing(row.id, 'stopped')
  await h.emit(devChat, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'hook' } } } })
  await waitFor(() => row.row === 'failed')
  assert.equal(row.reason, 'stopped')
  assert.equal(row.wrapUp, undefined)
  assert.deepEqual(row.partial.files.map(file => file.rel), ['notes/plugins.md'])
  assert.equal(row.partial.said, '写完插件页，剩下两页没写')
  assert.deepEqual(row.partial.sent, [{ tool: 'message_bot', to: 'Review', text: '插件页的笔记写好了，先看看' }])
  // Once: a second end does not collect again.
  const first = row.partial
  h.rt.qiaoRowChanged(row, 'working')
  assert.equal(row.partial, first)
  // The board lists its files, and they may be opened from there.
  const item = h.rt.qiaoBoardView().find(entry => entry.steps?.some(step => step.id === row.id))
  const view = item.steps.find(step => step.id === row.id)
  assert.deepEqual(view.partial.files, [{ path: note, name: 'notes/plugins.md', sessionId: devChat }])
  assert.equal(h.rt.qiaoBoardFile(devChat, note), true)
  assert.equal(h.rt.qiaoBoardFile(devChat, '/tmp/elsewhere-scratch.md'), false)
})

test('what still fails the document check goes into the row\'s result and to the lead (Bot spec §41.3)', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await crew.inTurn(async (exec) => {
    live(h, exec)
    await crew.tool('message_bot', { to: 'Dev', message: '写一份周报 docx' }, exec)
  }, '周报')
  await crew.endTurn()
  const row = rowOf(h.rt, crew.ids.Dev)
  const devChat = h.rt.chatOf(crew.ids.Dev)
  assert.equal(globalThis[Symbol.for('qiao.bot')].docCheckRow(devChat), false, 'not before it works on it')
  await h.emit(devChat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(devChat, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: row.id, senderSessionId: crew.chief }, content: [{ type: 'text', text: '写周报' }] } })
  assert.equal(globalThis[Symbol.for('qiao.bot')].docCheckRow(devChat), true)
  globalThis[Symbol.for('qiao.bot')].docCheckUnresolved(devChat, [{ path: '/w/周报.docx', file: '周报.docx', issues: ['2 blank pages in a row'] }])
  h.rt.qiaoTellSender(devChat, { exchangeId: row.id, senderSessionId: crew.chief }, '周报写好了：周报.docx')
  await waitFor(() => row.row === 'returned')
  assert.match(row.result, /周报写好了：周报\.docx\n\n\[Qiao\] Qiao's document check still fails after one fix: 周报\.docx: 2 blank pages in a row\./)
  const told = await waitFor(() => h.sent.findLast(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply'))
  assert.match(told.message.content[0].text, /document check still fails/)
})
