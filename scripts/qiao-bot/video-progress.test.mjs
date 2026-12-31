// A Bot watching a video (qiao/video-progress.js): the Bot page's doing line reads
// "正在看视频 · <title> 42%" from dsh-qiao-video's progress, and the line refreshes about
// once a second only while a video call runs.
//
//   node --test scripts/qiao-bot/video-progress.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { REGISTRY, REFRESH_MS, install, noteOf } from '../../internal/app/plugins/qiao-bot/qiao/video-progress.js'
import { startProgress, __resetProgress } from '../../internal/app/plugins/dsh-qiao-video/src/progress.js'

// The slice of rt this module touches: the upstream work view, the live Sessions with
// their running calls, who owns which Session, and the feed's coalesced 'live' push.
function fakeRt({ tool = 'video_storyboard', callId = 'call-1', background = false } = {}) {
  const live = new Map([['s1', { turn: 1, calls: new Map([[callId, { name: tool, args: '{}' }]]) }]])
  const rt = {
    live,
    chatOwners: new Map([['s1', 'b1']]),
    groupOwners: new Map(),
    pushes: 0,
    qiaoLive() { rt.pushes += 1 },
    workView: () => ({ b1: { since: 1, tool, ...(background ? { background: true, note: 'npm test' } : {}) } }),
  }
  install(rt)
  return rt
}

test('noteOf: 标题和进度；第一次用是"准备视频组件"；还没记录时只说在看', () => {
  assert.equal(noteOf({ kind: 'watch', title: '让 AI 做视频', percent: 42 }), '正在看视频 · 让 AI 做视频 42%')
  assert.equal(noteOf({ kind: 'watch', title: null, percent: 5 }), '正在看视频 5%')
  assert.equal(noteOf({ kind: 'prepare', title: null, percent: 30 }), '准备视频组件 30%')
  assert.equal(noteOf(null), '正在看视频')
})

test('进行中那一行读 dsh-qiao-video 的进度（同一个 callId）', () => {
  __resetProgress()
  const p = startProgress('call-1', { link: true })
  p.title('让 AI 全自动做视频')
  p.stage('scan', 0.5)
  const rt = fakeRt()
  const work = rt.workView()
  assert.equal(globalThis[REGISTRY]?.read('call-1')?.percent, 55, 'dsh-qiao-video 把进度挂在全局位置上')
  assert.equal(work.b1.note, '正在看视频 · 让 AI 全自动做视频 55%')
  assert.equal(work.b1.tool, 'video_storyboard', '其余字段不动')
})

test('视频工具在跑时约每秒推一次 live，多次读状态只排一次；没有视频工具时不推', async () => {
  __resetProgress()
  startProgress('call-1')
  const rt = fakeRt()
  rt.workView()
  rt.workView()
  await delay(REFRESH_MS + 100)
  assert.equal(rt.pushes, 1, '一秒内多次读只推一次')
  rt.workView()
  await delay(REFRESH_MS + 100)
  assert.equal(rt.pushes, 2, '页面再读、还在跑，就再推一次')

  const idle = fakeRt({ tool: 'bash' })
  const work = idle.workView()
  assert.equal(work.b1.note, undefined, '别的工具不改')
  await delay(REFRESH_MS + 100)
  assert.equal(idle.pushes, 0)
})

test('后台命令那一行（background-jobs.js）不被覆盖', () => {
  const rt = fakeRt({ tool: 'video_storyboard', background: true })
  assert.equal(rt.workView().b1.note, 'npm test')
})
