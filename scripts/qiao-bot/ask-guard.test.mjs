// qiao/ask-guard.js: a Bot's question card in the user's words; no asking again right after the user said no.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { askHeld, install, REFUSED_MS } from '../../internal/app/plugins/qiao-bot/qiao/ask-guard.js'

test('a question in the machinery\'s words goes back; an everyday one goes out', () => {
  const lab = { question: '生成 xlsx 需要本机已有的 xlsx 库（只读），但沙箱不让读；刚才的提升权限被拒了。可以允许我一次性读取该库来生成表格吗？', options: [{ label: '允许' }, { label: '不用了' }] }
  assert.match(askHeld(lab), /everyday words/)
  assert.match(askHeld({ question: '要不要用 danger-full-access 跑？', options: [{ label: '要' }] }), /everyday words/)
  assert.match(askHeld({ question: '改哪份？', detail: '需要 workspace-write', options: [{ label: 'A' }] }), /everyday words/)
  assert.equal(askHeld({ question: '汇总表放「汇总」还是桌面？', options: [{ label: '汇总' }, { label: '桌面' }] }), undefined)
  assert.equal(askHeld({ question: '可以把报价单发给王总吗？', options: [{ label: '发' }, { label: '先不' }] }), undefined, 'asking leave to send: fine when nothing was refused')
  assert.equal(askHeld({}), undefined)
  // Everyday questions with words the sandbox shares (review 12-16).
  for (const question of ['共享给李明：给编辑权限还是完全访问权限？', 'Should I escalate this to your manager?', '放进 sandbox-2026 文件夹吗？', 'Give Li full access to the sheet?']) assert.equal(askHeld({ question, options: [{ label: '是' }] }), undefined, question)
})

test('right after a 先不 on 升级权限: asking leave again goes back, other questions go out', () => {
  const again = { question: '可以允许我读一下那个文件夹吗？', options: [{ label: '可以' }, { label: '不行' }] }
  assert.match(askHeld(again, { refused: true }), /said no/)
  assert.equal(askHeld({ question: '表头用中文还是英文？', options: [{ label: '中文' }, { label: '英文' }] }, { refused: true }), undefined)
})

const bench = () => {
  let clock = 1_000_000
  const handlers = []
  let said = []
  const rt = {
    config: { now: () => clock },
    ctx: { on: (name, handler) => handlers.push({ name, handler }) },
    isBotSession: () => true,
    qiaoTaskSaid: () => said,
  }
  install(rt)
  const approval = handlers.find(item => item.name === 'approval/request').handler
  const pre = handlers.find(item => item.name === 'tools/pre-execute').handler
  const card = (answer, reason = 'escalate sandbox to danger-full-access: 读库') => approval({ agent: { id: 's1' }, reason }, async () => answer)
  const ask = question => pre({ name: 'ask_user', agent: { id: 's1' }, arguments: { question, options: [{ label: '可以' }, { label: '不行' }] } }, async () => 'next')
  return { card, ask, tick: (ms) => { clock += ms }, say: (text) => { said = [...said, { text, own: text, at: clock }] } }
}

test('the hooks: a 先不 holds a new ask for leave until the user writes or REFUSED_MS passes', async () => {
  const h = bench()
  assert.equal(await h.ask('可以允许我读一下吗？'), 'next', 'nothing refused yet')
  assert.equal(await h.card('rejected'), 'rejected', 'the card\'s answer passes through')
  assert.equal((await h.ask('可以允许我读一下吗？')).kind, 'deny')
  assert.equal(await h.ask('表放哪？'), 'next')
  // Another card's 先不 (not an escalation): nothing held.
  const other = bench()
  await other.card('rejected', 'MCP tool needs approval')
  assert.equal(await other.ask('可以允许我读一下吗？'), 'next')
  // The user writes: asked again is fine.
  h.tick(1000)
  h.say('那你还要什么？')
  assert.equal(await h.ask('可以允许我读一下吗？'), 'next')
  // Time past.
  const late = bench()
  await late.card('rejected')
  late.tick(REFUSED_MS + 1)
  assert.equal(await late.ask('可以允许我读一下吗？'), 'next')
  // An 允许 later clears it.
  const yes = bench()
  await yes.card('rejected')
  await yes.card('allowed-once')
  assert.equal(await yes.ask('可以允许我再读一个吗？'), 'next')
})

test('look before asking: a question before any look at a workspace with files goes back once (lab edu-phone-question 12-16)', async () => {
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { LOOK_FIRST } = await import('../../internal/app/plugins/qiao-bot/qiao/ask-guard.js')
  const full = mkdtempSync(join(tmpdir(), 'ask-look-'))
  mkdirSync(join(full, '教务'))
  writeFileSync(join(full, '教务', '下周课表.md'), '周三 第二节 短视频剪辑 机房 B')
  const empty = mkdtempSync(join(tmpdir(), 'ask-empty-'))
  writeFileSync(join(empty, '.hidden'), '')
  const make = (folder) => {
    let clock = 5_000_000
    const handlers = []
    let said = [{ text: '下周三第二节是什么课', own: '下周三第二节是什么课', at: clock }]
    const rt = { config: { now: () => clock }, ctx: { on: (name, handler) => handlers.push({ name, handler }) }, isBotSession: () => true, qiaoTaskSaid: () => said, sessionFolder: () => folder }
    install(rt)
    const pre = handlers.find(item => item.name === 'tools/pre-execute').handler
    const call = (name, args = {}) => pre({ name, agent: { id: 's1' }, arguments: args }, async () => 'next')
    return { call, ask: () => call('ask_user', { question: '课表在哪儿？', options: [{ label: '文档' }] }), tick: ms => { clock += ms }, say: text => { said = [...said, { text, own: text, at: clock }] } }
  }
  const h = make(full)
  h.tick(1000)
  assert.equal((await h.ask()).reason, LOOK_FIRST, 'not looked: back once')
  assert.equal(await h.ask(), 'next', 'asked again: it goes out')
  // The user writes again; the Bot looks, then asks: out at once.
  h.tick(1000); h.say('第二节'); h.tick(1000)
  assert.equal(await h.call('glob', { pattern: '**/*课表*' }), 'next')
  assert.equal(await h.ask(), 'next')
  // Words after the look: not looked since, back once more.
  h.tick(1000); h.say('那第三节呢'); h.tick(1000)
  assert.equal((await h.ask()).kind, 'deny')
  // A workspace with nothing of the user's, or none known: out.
  assert.equal(await make(empty).ask(), 'next')
  assert.equal(await make(undefined).ask(), 'next')
})
