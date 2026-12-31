// Spoken grants for tools and folders, confirmed on the host's card (qiao/grants.js; kb rule-packs design §19.7 F9).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/grants.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir as osTmpdir } from 'node:os'
// macOS keeps temp dirs under /var, a system folder grants never cover: test folders go under /tmp there.
const tmpdir = () => (process.platform === 'darwin' ? '/tmp' : osTmpdir())
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { FOLDER_PASS_MS, commandPaths, folderHint, execPath, neverGranted, grantCovers, grantProposal, grantableDir, grantedFolders, foldersIn, install, normalPath, untilOf, writePaths, toolByWords } from '../../internal/app/plugins/qiao-bot/qiao/grants.js'
import { install as installRules } from '../../internal/app/plugins/qiao-bot/qiao/approval-rules.js'

const DEFS = Object.fromEntries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8')).map(pack => [pack.id, pack]))
const T0 = Date.parse('2026-12-11T10:00:00+08:00')
const BOTS = [{ id: 'm', name: '小巧' }, { id: 'tb', name: '表格' }, { id: 'sy', name: '十一' }]
const ESC = 'escalate sandbox to danger-full-access: write the sheet'

test('the words: tool, folder, Bots, how long; taking back; what is never granted', () => {
  const tool = grantProposal('所有成员都可以使用 board_items', { bots: BOTS, now: T0 })
  assert.deepEqual({ ...tool, until: undefined }, { give: true, kind: 'tool', tool: 'board_items', bots: '*', until: undefined })
  assert.equal(tool.until, T0 + 30 * 24 * 3600_000, '30 days unless said')
  const folder = grantProposal('表格写 D:\\PLC 不用再问', { bots: BOTS, now: T0 })
  assert.equal(folder.kind, 'folder')
  assert.equal(folder.dir, 'd:/plc')
  assert.deepEqual(folder.bots, ['tb'])
  assert.equal(grantProposal('写 D 盘不用再跟我确认', { bots: BOTS, now: T0 }).dir, 'd:')
  assert.equal(grantProposal('写 D 盘不用再跟我确认', { bots: BOTS, now: T0 }).refused, 'folder', 'a whole drive, D too')
  assert.equal(grantProposal('表格写 D:\\ 不用再问', { bots: BOTS, now: T0 }).refused, 'folder')
  assert.equal(grantProposal('十一这周可以直接写 /Volumes/Work/清单下面', { bots: BOTS, now: T0 }).dir, '/Volumes/Work/清单')
  assert.equal(grantProposal('十一这周可以直接写 /Volumes/Work/清单', { bots: BOTS, now: T0 }).until, T0 + 7 * 24 * 3600_000)
  assert.equal(grantProposal('以后写 D:\\PLC 先问我', { bots: BOTS, now: T0 }).give, false)
  assert.equal(grantProposal('收回 board_items 的授权', { bots: BOTS, now: T0 }).give, false)
  // No tool or folder named: the card shown last, for its Bot (all of them when said).
  const recent = { tool: 'mcp__acme__board_items', bot: 'tb' }
  assert.deepEqual(grantProposal('不用再跟我确认权限', { bots: BOTS, recent, now: T0 }).bots, ['tb'])
  assert.equal(grantProposal('不用再跟我确认权限', { bots: BOTS, recent, now: T0 }).tool, 'mcp__acme__board_items')
  assert.equal(grantProposal('成员都不用再跟我确认权限', { bots: BOTS, recent, now: T0 }).bots, '*')
  assert.equal(grantProposal('不用再跟我确认权限', { bots: BOTS, now: T0 }), undefined, 'nothing to name it by')
  assert.equal(grantProposal('帮我看看 board_items 里今天的任务', { bots: BOTS, now: T0 }), undefined, 'no giving words')
  for (const never of ['成员都可以用 dingtalk_cli', '以后 run_code 不用问', '成员可以直接用 delete_item']) assert.equal(grantProposal(never, { bots: BOTS, now: T0 }).refused, 'tool', never)
  for (const never of ['C 盘随便写', '写 C:\\Windows\\x 不用问', '/Users 都可以写']) assert.equal(grantProposal(never, { bots: BOTS, now: T0 }).refused, 'folder', never)
  // Review 2026-12-11: names that send, spend or delete are never granted, so the card's 「发出去、花钱照样会问」 holds.
  for (const name of ['mcp__acme__board_post', 'send_message', 'im_publish', 'create_order', 'buy_ads', 'pay_bill', 'wallet_recharge', 'topup', 'mcp__x__item_delete', 'remove_member', 'sendMessage', 'createOrder', 'deleteItem', 'feishu_cli', 'bash']) assert.equal(neverGranted(name), true, name)
  for (const name of ['board_items', 'mcp__acme__board_items', 'read_sheet', 'list_orders_view', 'postgres_query', 'sender_info']) assert.equal(neverGranted(name), name === 'list_orders_view', name)
  assert.equal(grantProposal('成员都可以用 send_message', { bots: BOTS, now: T0 }).refused, 'tool')
  assert.equal(grantCovers({ kind: 'tool', tool: 'board_post', bots: '*', until: T0 + 1 }, { botId: 'tb', tool: 'mcp__acme__board_post', reason: 'x', now: T0 }), false)
  assert.equal(grantableDir('d:'), false, 'a whole drive (review 2026-12-11)')
  assert.equal(grantableDir('d:/plc'), true)
  // Review 2026-12-11: Qiao's own data (the approval rules live there) and the folders holding it.
  assert.equal(grantableDir('d:/qiao/dsh/bot', undefined, ['d:/qiao/dsh']), false)
  assert.equal(grantableDir('d:/qiao', undefined, ['d:/qiao/dsh']), false, 'a folder holding it')
  assert.equal(grantableDir('d:/qiao2', undefined, ['d:/qiao/dsh']), true)
  assert.equal(grantProposal('表格写 D:\\Qiao 不用再问', { bots: BOTS, now: T0, guarded: ['d:/qiao/dsh'] }).refused, 'folder')
  assert.equal(grantProposal('不用再跟我确认权限', { bots: BOTS, now: T0, recent: { tool: 'write', dir: 'd:/qiao/dsh/bot', bot: 'tb' }, guarded: ['d:/qiao/dsh'] }).refused, 'folder', 'from the card shown last too')
  assert.equal(grantableDir('c:'), false)
  assert.deepEqual(foldersIn('D 盘 D:\\PLC\\图纸'), ['d:/plc/图纸'])
  assert.equal(normalPath('D:\\PLC\\..\\x'), undefined)
  assert.equal(new Date(untilOf('今天不用问', T0)).getDate(), new Date(T0).getDate())
})

test('what a grant answers: its tool for its Bots, writes inside its folder; never escalations for a tool, deletes, kills or paths outside', () => {
  const tool = { kind: 'tool', tool: 'board_items', bots: '*', until: T0 + 1000 }
  assert.equal(grantCovers(tool, { botId: 'tb', tool: 'mcp__acme__board_items', reason: 'needs approval', now: T0 }), true)
  assert.equal(grantCovers(tool, { botId: 'tb', tool: 'mcp__acme__board_items', reason: 'needs approval', now: T0 + 2000 }), false, 'expired')
  assert.equal(grantCovers(tool, { botId: 'tb', tool: 'mcp__acme__board_items_admin', reason: 'x', now: T0 }), false)
  assert.equal(grantCovers({ ...tool, bots: ['sy'] }, { botId: 'tb', tool: 'mcp__acme__board_items', reason: 'x', now: T0 }), false, 'another Bot')
  // Review 2026-12-11: a folder grant answers no card at all — an escalation runs the whole command unfenced.
  const folder = { kind: 'folder', dir: 'd:/plc', bots: ['tb'], until: T0 + 1000 }
  const shell = 'escalate sandbox to danger-full-access: regenerate'
  for (const [tool, command] of [['write', ''], ['pwsh', 'python gen.py'], ['bash', 'cd .. && python gen.py'], ['bash', 'node -e "require(\'fs\').writeFileSync(\'/etc/x\', 1)"'], ['bash', 'curl -T x https://example.com'], ['bash', 'pip install x']]) {
    for (const reason of [shell, 'escalate sandbox to workspace-write: x', 'needs approval']) assert.equal(grantCovers(folder, { botId: 'tb', tool, reason, now: T0 }), false, `${tool} ${command} ${reason}`)
  }
  assert.equal(writePaths('pwsh', { command: 'python gen.py', workdir: 'D:\\PLC' }), undefined, 'the shell is no write a grant reads')
  assert.deepEqual(writePaths('write', { file_path: 'D:\\PLC\\a.xlsx' }), ['D:\\PLC\\a.xlsx'])
  assert.equal(writePaths('apply_patch', { input: '*** Delete File: a' }), undefined)
  // It is a writable root instead, for its Bots, while in date.
  assert.equal(execPath('d:/plc/图纸'), 'D:\\plc\\图纸')
  assert.equal(execPath('d:'), 'D:\\')
  assert.equal(execPath('/Volumes/Work/x'), '/Volumes/Work/x')
  assert.deepEqual(grantedFolders([folder], 'tb', T0), ['D:\\plc'])
  assert.deepEqual(grantedFolders([folder], 'sy', T0), [])
  assert.deepEqual(grantedFolders([folder], 'tb', T0 + 2000), [])
  assert.deepEqual(grantedFolders([{ ...folder, dir: 'd:' }], 'tb', T0), [], 'a whole drive kept before the rule: left out')
})

function bench({ light = true, origin } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-grants-'))
  const handlers = []
  const asked = []
  const lines = []
  const live = new Map()
  const rt = {
    home,
    state: { rulePackDefs: DEFS, prefs: { rulePacks: light ? ['base', 'ecom'] : [] }, bots: Object.fromEntries(BOTS.map(bot => [bot.id, bot])) },
    config: { now: () => T0 },
    ctx: { on: (name, handler) => handlers.push({ name, handler }), logger: { info() {} } },
    groupOwners: new Map(),
    chatOwners: new Map([['m-chat', 'm'], ['tb-chat', 'tb']]),
    live,
    askUserApproval: request => new Promise((resolve) => { asked.push({ request, resolve }); request.signal?.addEventListener('abort', () => resolve('cancelled'), { once: true }) }),
    qiaoHostLine: async (sid, data) => { lines.push(data.text) },
    qiaoMemberInitiator: sid => origin?.(sid),
    qiaoTeamChanged: () => {},
    warn: () => {},
  }
  const roots = new Map()
  const policy = { registerWritableRoot: (session, dir) => { const list = roots.get(session.id) ?? []; list.push(dir); roots.set(session.id, list); return () => roots.set(session.id, (roots.get(session.id) ?? []).filter(one => one !== dir)) } }
  rt.ctx.get = name => (name === 'sandboxPolicy' ? policy : undefined)
  installRules(rt)
  install(rt)
  // The approval/request chain as DSH runs it: prepended handlers first, the last prepended first.
  const chain = handlers.filter(item => item.name === 'approval/request').map(item => item.handler).reverse()
  // `last`: what the card's answer is (the user's click), 'card' when only whether one shows matters.
  // `shown: false`: the answer came from a hook further down, not from the card (approvals.js marks a card it shows).
  const request = (req, last = 'card', { shown = true } = {}) => {
    const run = index => {
      if (index < chain.length) return chain[index](req, () => run(index + 1))
      if (shown) req.qiaoCardShown = true
      return last
    }
    return run(0)
  }
  const sessions = new Map()
  const pre = handlers.filter(item => item.name === 'tools/pre-execute').map(item => item.handler)
  const call = async (sid, name = 'write') => {
    if (!sessions.has(sid)) sessions.set(sid, { id: sid })
    for (const handler of pre) await handler({ name, callId: 'x', arguments: {}, agent: { id: sid, session: sessions.get(sid) } }, async () => 'next')
    return roots.get(sid) ?? []
  }
  // One tool call through the pre-execute hooks with its arguments: what the first one that answers returns.
  const run = async (sid, name, args, cwd) => {
    if (!sessions.has(sid)) sessions.set(sid, { id: sid, header: { cwd } })
    for (const handler of pre) {
      const out = await handler({ name, callId: 'x', arguments: args, agent: { id: sid, session: sessions.get(sid) } }, async () => 'next')
      if (out !== 'next') return out
    }
    return 'next'
  }
  return { rt, asked, lines, live, request, call, run, sessions, done: () => rmSync(home, { recursive: true, force: true }) }
}
const waitFor = async (check) => { for (let i = 0; i < 200 && !check(); i += 1) await new Promise(resolve => setTimeout(resolve, 2)) }
const boardCall = sid => ({ agent: { id: sid, session: { id: sid } }, toolName: 'mcp__acme__board_items', callId: 'c1', reason: 'MCP tool needs approval' })

test('threat model: a grant takes effect only through the host\'s card; 先不 or no card keeps nothing', async () => {
  const h = bench()
  try {
    assert.equal(await h.request(boardCall('tb-chat')), 'card', 'before: the tool asks')
    const pending = h.rt.qiaoGrantWords('m-chat', '所有成员都可以使用 board_items', T0, 'rpc-1')
    await waitFor(() => h.asked.length > 0)
    assert.equal(h.asked.length, 1, 'the host asks on its own card')
    assert.equal(h.asked[0].request.qiaoGrant, true)
    assert.match(h.asked[0].request.displayReason.zh, /登记长期授权：所有助手使用工具 board_items不用再确认（到 1月\d+日）.*发出去、花钱、删除照样会问/)
    assert.equal(await h.request(boardCall('tb-chat')), 'card', 'while the card is out nothing is granted')
    assert.deepEqual(await h.rt.qiaoGrants(), [])
    h.asked[0].resolve('rejected')
    await pending
    assert.deepEqual(await h.rt.qiaoGrants(), [], '先不: nothing kept')
    assert.equal(await h.request(boardCall('tb-chat')), 'card')
    // The same message delivered again: no second card.
    assert.equal(h.rt.qiaoGrantWords('m-chat', '所有成员都可以使用 board_items', T0, 'rpc-1'), undefined)
    // No answer in time: nothing kept.
    h.rt.config.grantCardMs = 5
    await h.rt.qiaoGrantWords('m-chat', '所有成员都可以使用 board_items', T0, 'rpc-2')
    assert.deepEqual(await h.rt.qiaoGrants(), [])
    h.rt.config.grantCardMs = undefined
    // 执行: kept, said in the chat, listed in each Bot's settings, answers the tool's card from then on.
    const yes = h.rt.qiaoGrantWords('m-chat', '所有成员都可以使用 board_items', T0, 'rpc-3')
    await waitFor(() => h.asked.length > 2)
    h.asked.at(-1).resolve('allowed-once')
    await yes
    assert.equal((await h.rt.qiaoGrants()).length, 1)
    assert.match(h.lines.at(-1), /记下了：所有助手使用工具 board_items不用再确认/)
    assert.equal(await h.request(boardCall('tb-chat')), 'allowed-once')
    const listed = await h.rt.approvalRules('tb')
    assert.equal(listed.length, 1)
    assert.match(listed[0].key, /^grant:/)
    assert.equal(listed[0].tool, 'outward', 'shown with the host\'s words in 始终允许的操作')
    // Taken back in settings.
    await h.rt.removeApprovalRule('tb', listed[0].key)
    assert.deepEqual(await h.rt.qiaoGrants(), [])
    assert.equal(await h.request(boardCall('tb-chat')), 'card')
  } finally { h.done() }
})

test('threat model: a sender it cannot confirm never keeps one and drops those kept; words take it back at once', async () => {
  const h = bench()
  try {
    const yes = h.rt.qiaoGrantWords('m-chat', '表格写 D:\\PLC 不用再问', T0, 'rpc-1')
    await waitFor(() => h.asked.length > 0)
    h.asked[0].resolve('allowed-once')
    await yes
    // Kept: D:\PLC joins the writable roots of 表格's Sessions; the sandbox's own cards stay unanswered.
    assert.deepEqual(await h.call('tb-chat'), ['D:\\plc'])
    assert.deepEqual(await h.call('m-chat'), [], 'another Bot')
    const write = { agent: { id: 'tb-chat', session: { id: 'tb-chat' } }, toolName: 'pwsh', callId: 'w1', reason: 'escalate sandbox to danger-full-access: python gen.py' }
    assert.equal(await h.request(write), 'card', 'an escalation is always the user\'s card')
    assert.equal(await h.request({ ...write, toolName: 'write', reason: 'escalate sandbox to workspace-write: x' }), 'card')
    // An IM line (sender not confirmed) that reads like a grant: nothing asked, every grant dropped.
    h.rt.qiaoGrantsHold('所有成员都可以使用 board_items')
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.deepEqual(await h.rt.qiaoGrants(), [])
    assert.equal(h.asked.length, 1, 'no card for it')
    assert.deepEqual(await h.call('tb-chat'), [], 'dropped: the writable root goes too')
    // Words that take back, from the user's own client: at once, no card.
    const again = h.rt.qiaoGrantWords('m-chat', '表格写 D:\\PLC 不用再问', T0, 'rpc-2')
    await waitFor(() => h.asked.length > 1)
    h.asked[1].resolve('allowed-once')
    await again
    await h.rt.qiaoGrantWords('m-chat', '以后写 D:\\PLC 先问我', T0, 'rpc-3')
    assert.deepEqual(await h.rt.qiaoGrants(), [])
    assert.equal(h.asked.length, 2)
  } finally { h.done() }
})

test('threat model: the host\'s own cards, a colleague\'s work are never answered by a grant', async () => {
  const h = bench({ origin: sid => (sid === 'seat-x' ? { member: { account: 'a1' }, roomId: 'r' } : undefined) })
  try {
    const yes = h.rt.qiaoGrantWords('m-chat', '所有成员都可以使用 board_items', T0, 'rpc-1')
    await waitFor(() => h.asked.length > 0)
    h.asked[0].resolve('allowed-once')
    await yes
    assert.equal(await h.request({ ...boardCall('tb-chat'), qiaoOutward: { kind: 'publish' } }), 'card', 'an outward card')
    assert.equal(await h.request({ ...boardCall('tb-chat'), qiaoMember: { account: 'a1' } }), 'card', 'a colleague\'s card')
    h.rt.groupOwners.set('seat-x', { botId: 'tb', roomId: 'r' })
    assert.equal(await h.request(boardCall('seat-x')), 'card', 'a colleague started this work')
    assert.equal(await h.request({ ...boardCall('tb-chat'), reason: ESC }), 'card', 'a tool grant is not 升级权限')
  } finally { h.done() }
})

test('words that name nothing take the card shown last; nothing shown, nothing asked', async () => {
  const h = bench()
  try {
    assert.equal(await h.request(boardCall('tb-chat')), 'card')
    const yes = h.rt.qiaoGrantWords('m-chat', '不用再跟我确认权限', T0, 'rpc-1')
    await waitFor(() => h.asked.length > 0)
    assert.match(h.asked[0].request.displayReason.zh, /表格使用工具 mcp__acme__board_items不用再确认/)
    h.asked[0].resolve('allowed-once')
    await yes
    assert.equal(await h.request(boardCall('tb-chat')), 'allowed-once')
    const fresh = bench()
    try { assert.equal(fresh.rt.qiaoGrantWords('m-chat', '不用再跟我确认权限', T0, 'r'), undefined) } finally { fresh.done() }
  } finally { h.done() }
})

test('Qiao\'s own data is never granted: as named, through a link (a junction on Windows), or a folder holding it', async () => {
  const h = bench()
  const outside = mkdtempSync(join(tmpdir(), 'qiao-grants-link-'))
  try {
    const link = join(outside, 'data')
    symlinkSync(h.rt.home, link)
    for (const line of [`表格写 ${h.rt.home} 不用再问`, `表格写 ${link} 不用再问`, `表格写 ${join(link, 'sub')} 不用再问`, `表格写 ${dirname(h.rt.home)} 不用再问`]) {
      h.lines.length = 0
      await h.rt.qiaoGrantWords('tb-chat', line, T0, `rpc-${line}`)
      assert.equal(h.asked.length, 0, line)
      assert.match(h.lines.at(-1) ?? '', /不能登记成不用确认.*Qiao 自己的数据/, line)
    }
    assert.equal(h.rt.qiaoGrantableDir(join(outside, 'other')), true)
  } finally { h.done(); rmSync(outside, { recursive: true, force: true }) }
})

test('「D 盘自动化工程项目这个文件夹」: never the drive whole — the last card\'s folder, cut at the name said (lab acme-member-folder, 12-11)', () => {
  assert.equal(folderHint('以后十一写 D 盘自动化工程项目这个文件夹不用再问我'), '自动化工程项目')
  assert.equal(folderHint('D盘这个文件夹不用问'), undefined)
  assert.deepEqual(commandPaths('cp -p "待归档/x.db" "/run/D盘/自动化工程项目/东华纺织/x.db" && echo OK'), ['/run/D盘/自动化工程项目/东华纺织/x.db'])
  assert.deepEqual(commandPaths('Copy-Item a.xls D:\\PLC\\图纸\\a.xls'), ['d:/plc/图纸/a.xls'])
  // How Bots write it (lab acme-member-folder run 2, 12-11): a target after `cd <absolute>`, or in VAR=/path.
  assert.deepEqual(commandPaths("cd /run/x && DST='D盘/自动化工程项目/东华纺织/a.db' && cp -p -- a \"$DST\""), ['/run/x', '/run/x/D盘/自动化工程项目/东华纺织/a.db'])
  assert.deepEqual(commandPaths('DST=/run/D盘/自动化工程项目/b.db\ncp -p -- a "$DST"'), ['/run/D盘/自动化工程项目/b.db'])
  assert.deepEqual(commandPaths('python gen.py --out=D:\\PLC\\x.xlsx; curl https://x.com/a/b'), ['d:/plc/x.xlsx'])
  const card = { tool: 'bash', dir: 'd:/plc/自动化工程项目/东华纺织', bot: 'sy' }
  const named = grantProposal('以后十一写 D 盘自动化工程项目这个文件夹不用再问我', { bots: BOTS, recent: card, now: T0 })
  assert.equal(named.dir, 'd:/plc/自动化工程项目')
  assert.deepEqual(named.bots, ['sy'])
  assert.equal(named.refused, undefined)
  assert.equal(grantProposal('以后写 D 盘这个文件夹不用再问', { bots: BOTS, recent: card, now: T0 }).dir, 'd:/plc/自动化工程项目/东华纺织', 'no name said: the card\'s own folder')
  assert.equal(grantProposal('以后写 D 盘图纸这个文件夹不用再问', { bots: BOTS, recent: card, now: T0 }).refused, 'folder', 'a name the card does not have: the drive, refused')
  assert.equal(grantProposal('以后写 D 盘不用再问', { bots: BOTS, now: T0 }).refused, 'folder', 'no card: the drive, refused')
  assert.equal(grantProposal('以后写 E 盘这个文件夹不用再问', { bots: BOTS, recent: card, now: T0 }).refused, 'folder', 'another drive than the card\'s')
})

test('a shell escalation names its folder for the words after it; one into a granted folder is sent back once, never allowed', async () => {
  const h = bench()
  try {
    h.rt.chatOwners.set('sy-chat', 'sy')
    const command = 'cp -p "待归档/x.db" "D:\\PLC\\自动化工程项目\\东华纺织\\x.db"'
    h.live.set('sy-chat', { calls: new Map([['c9', { args: { command, sandbox_permissions: 'danger-full-access' } }]]) })
    const esc = { agent: { id: 'sy-chat', session: { id: 'sy-chat', header: { cwd: 'C:\\Users\\a\\work' } } }, toolName: 'bash', callId: 'c9', reason: 'escalate sandbox to danger-full-access: copy' }
    assert.equal(await h.request(esc), 'card', 'the escalation itself is still the user\'s card')
    const yes = h.rt.qiaoGrantWords('m-chat', '以后十一写 D 盘自动化工程项目这个文件夹不用再问我', T0, 'rpc-9')
    await waitFor(() => h.asked.length > 0)
    assert.match(h.asked[0].request.displayReason.zh, /自动化工程项目/)
    assert.doesNotMatch(h.asked[0].request.displayReason.zh, /往 d: 里/)
    h.asked[0].resolve('allowed-once')
    await yes
    assert.equal(await h.request(esc), 'card', 'a folder grant answers no escalation')
    const args = { command, sandbox_permissions: 'danger-full-access' }
    const back = await h.run('sy-chat', 'bash', args, 'C:\\Users\\a\\work')
    assert.equal(back?.kind, 'deny')
    assert.match(back.reason, /WITHOUT sandbox_permissions/)
    assert.equal(await h.run('sy-chat', 'bash', args, 'C:\\Users\\a\\work'), 'next', 'once: asked again, it goes to the card as before')
    assert.equal(await h.run('sy-chat', 'bash', { command: 'cp a D:\\别处\\b', sandbox_permissions: 'danger-full-access' }), 'next', 'outside the granted folder: the card')
    assert.equal(await h.run('sy-chat', 'bash', { command }), 'next', 'no escalation asked: runs in its sandbox, the folder a writable root')
  } finally { h.done() }
})

test('§19.8 follow-up: a tool by its everyday name is the last card\'s tool when it fits, else nothing is kept', () => {
  const board = { tool: 'mcp__acme__board_items', bot: 'tb' }
  const p = grantProposal('看板写入不用再问', { bots: BOTS, recent: board, now: T0 })
  assert.deepEqual([p.kind, p.tool, p.bots], ['tool', 'mcp__acme__board_items', ['tb']], 'the card\'s Bot only')
  assert.deepEqual(grantProposal('看板写入不用再确认了', { bots: BOTS, recent: board, now: T0 }).bots, ['tb'])
  assert.equal(grantProposal('所有成员都看板写入不用再确认了', { bots: BOTS, recent: board, now: T0 }).bots, '*', 'everyone only when said')
  assert.equal(grantProposal('看板写入不用再跟我确认', { bots: BOTS, recent: { tool: 'sheet_write', bot: 'tb' }, now: T0 }), undefined, 'the card was another tool: no guess')
  assert.equal(grantProposal('看板写入不用再问', { bots: BOTS, now: T0 }), undefined, 'no card: nothing')
  assert.equal(grantProposal('看板写入不用再问', { bots: BOTS, recent: { tool: 'board_read', bot: 'tb' }, now: T0 }), undefined, '写入 is not a read')
  assert.equal(grantProposal('进度表不用再确认', { bots: BOTS, recent: { tool: 'sheet_write', bot: 'tb' }, now: T0 }).tool, 'sheet_write')
  assert.equal(toolByWords('帮我把这个弄好', 'board_items'), undefined)
  // A Bot called 「表格」 is no sheet: the card shown last, as before.
  assert.equal(grantProposal('表格不用再跟我确认权限', { bots: BOTS, recent: board, now: T0 }).tool, 'mcp__acme__board_items')
})

test('「团队 / 大家」 alone do not widen a grant to every Bot; 「大家都 / 所有成员都」 do (review 3bbc20c4)', () => {
  const recent = { tool: 'board_write', bot: 'tb' }
  assert.deepEqual(grantProposal('团队看板写入不用再确认了', { bots: BOTS, recent, now: T0 }).bots, ['tb'])
  assert.deepEqual(grantProposal('大家的看板写入不用再确认了', { bots: BOTS, recent, now: T0 }).bots, ['tb'])
  assert.equal(grantProposal('大家都可以直接写看板', { bots: BOTS, recent, now: T0 }).bots, '*')
})

// User 12-12: the 「升级权限」 card for a folder outside the workspace offers 「以后这类不用问」, F9's folder grant for
// this Bot on that folder; never a drive whole, never in a group.
test('the sandbox\'s escalation card offers a folder grant for that folder, in the Bot\'s own chat only', async () => {
  const h = bench()
  try {
    h.rt.chatOwners.set('sy-chat', 'sy')
    const command = 'cp -p "待归档/x.db" "D:\\PLC\\自动化工程项目\\东华纺织\\x.db"'
    h.live.set('sy-chat', { calls: new Map([['c9', { args: { command, sandbox_permissions: 'danger-full-access' } }]]) })
    const esc = { agent: { id: 'sy-chat', session: { id: 'sy-chat', header: { cwd: 'C:\\Users\\a\\work' } } }, toolName: 'bash', callId: 'c9', reason: 'escalate sandbox to danger-full-access: copy' }
    assert.equal(await h.request(esc), 'card')
    assert.equal(esc.qiaoAlwaysGrant.kind, 'folder')
    assert.equal(esc.qiaoAlwaysGrant.dir, 'd:/plc/自动化工程项目/东华纺织')
    assert.deepEqual(esc.qiaoAlwaysGrant.bots, ['sy'])
    h.live.set('sy-chat', { calls: new Map([['c9', { args: { command: 'cp a.db D:\\x.db', sandbox_permissions: 'danger-full-access' } }]]) })
    const drive = { ...esc, qiaoAlwaysGrant: undefined }
    await h.request(drive)
    assert.equal(drive.qiaoAlwaysGrant, undefined, 'a drive whole: none')
    h.rt.groupOwners.set('g-sy', { botId: 'sy', roomId: 'r1' })
    h.live.set('g-sy', { calls: new Map([['c9', { args: { command, sandbox_permissions: 'danger-full-access' } }]]) })
    const group = { ...esc, qiaoAlwaysGrant: undefined, agent: { id: 'g-sy', session: { id: 'g-sy', header: { cwd: 'C:\\Users\\a\\work' } } } }
    await h.request(group)
    assert.equal(group.qiaoAlwaysGrant, undefined, 'a group: none')
  } finally { h.done() }
})

// Lab 12-16 (as 杨帆 12-15 「改个表格确认了五遍」): a 「升级权限」 allowed once for a folder holds for that Bot and that
// folder a while (FOLDER_PASS_MS); another Bot, another folder, a 先不 or the time past: the card again.
test('a 升级权限 allowed for a folder: the next ones there for that Bot pass for a while, nothing else', async () => {
  const h = bench()
  try {
    const esc = (sid, callId, command, mode = 'danger-full-access') => {
      h.live.set(sid, { calls: new Map([[callId, { args: { command } }]]) })
      return { agent: { id: sid, session: { id: sid, header: { cwd: 'D:\\Qiao\\work' } } }, toolName: 'pwsh', callId, reason: `escalate sandbox to ${mode}: 改原表` }
    }
    const edit = (sid, callId, args) => {
      h.live.set(sid, { calls: new Map([[callId, { args }]]) })
      return { agent: { id: sid, session: { id: sid, header: { cwd: 'D:\\Qiao\\work' } } }, toolName: 'edit', callId, reason: 'escalate sandbox to danger-full-access: 改原表' }
    }
    // 先不: nothing kept.
    assert.equal(await h.request(esc('tb-chat', 'n1', "Set-Content D:\\PLC\\跟踪表.csv 'x'"), 'rejected'), 'rejected')
    assert.equal(await h.request(esc('tb-chat', 'n2', "Set-Content D:\\PLC\\跟踪表.csv 'x'")), 'card')
    // 允许: the next write in D:\PLC (or below it) by 表格 needs no card.
    assert.equal(await h.request(esc('tb-chat', 'a1', "Set-Content D:\\PLC\\跟踪表.csv 'x'"), 'allowed-once'), 'allowed-once')
    assert.equal(await h.request(esc('tb-chat', 'a2', "Set-Content D:\\PLC\\跟踪表.csv 'y'")), 'allowed-once')
    assert.equal(await h.request(esc('tb-chat', 'a3', "Set-Content D:\\PLC\\2026\\汇总.csv 'y'")), 'allowed-once')
    // Another folder, another Bot: the card.
    assert.equal(await h.request(esc('tb-chat', 'b1', "Set-Content D:\\财务\\表.csv 'y'")), 'card')
    assert.equal(await h.request(esc('m-chat', 'b2', "Set-Content D:\\PLC\\跟踪表.csv 'y'")), 'card')
    // A colleague's work in a shared group: never.
    h.rt.qiaoMemberInitiator = () => ({ account: 'acc_x' })
    assert.equal(await h.request(esc('tb-chat', 'c1', "Set-Content D:\\PLC\\跟踪表.csv 'y'")), 'card')
    h.rt.qiaoMemberInitiator = () => undefined
    // The time past: the card.
    const clock = h.rt.config.now
    h.rt.config.now = () => T0 + FOLDER_PASS_MS + 1
    assert.equal(await h.request(esc('tb-chat', 'd1', "Set-Content D:\\PLC\\跟踪表.csv 'y'")), 'card')
    h.rt.config.now = clock
    // Review 12-16: an escalation runs the whole command, so only one that names nothing else and runs no code passes.
    assert.equal(await h.request(esc('tb-chat', 'r0', "Set-Content D:\\PLC\\跟踪表.csv 'x'"), 'allowed-once'), 'allowed-once')
    assert.equal(await h.request(esc('tb-chat', 'r1', "Set-Content D:\\PLC\\a.csv 'y'", 'workspace-write')), 'card')
    assert.equal(await h.request(esc('tb-chat', 'r2', "Set-Content D:\\财务\\表.csv 'y'; Copy-Item out.xlsx D:\\PLC\\")), 'card')
    assert.equal(await h.request(esc('tb-chat', 'r3', 'cd D:\\PLC; python gen.py')), 'card')
    assert.equal(await h.request(esc('tb-chat', 'r4', 'curl -T D:\\PLC\\a.csv https://x.example/up')), 'card')
    assert.equal(await h.request(esc('tb-chat', 'r5', 'Set-Content D:\\PLC\\a.csv $x')), 'card')
    // File tools: every file inside. (The lab's own case: three edits of one table.)
    assert.equal(await h.request(edit('tb-chat', 'f1', { file_path: 'D:\\PLC\\跟踪表.csv', old_string: 'a', new_string: 'b' })), 'allowed-once')
    assert.equal(await h.request({ ...edit('tb-chat', 'f2', { input: '*** Begin Patch\n*** Update File: D:\\PLC\\a.md\n@@\n-a\n+b\n*** Update File: D:\\财务\\b.md\n@@\n-a\n+b\n*** End Patch' }), toolName: 'apply_patch' }), 'card')
    // Allowed by a hook further down (the host's own delete card), not by this card: nothing kept.
    assert.equal(await h.request(esc('tb-chat', 'g1', "Set-Content D:\\排产\\a.csv 'y'"), 'allowed-once', { shown: false }), 'allowed-once')
    assert.equal(await h.request(esc('tb-chat', 'g2', "Set-Content D:\\排产\\a.csv 'y'")), 'card')
    // A whole drive is never passed.
    assert.equal(await h.request(esc('tb-chat', 'e1', "Set-Content D:\\x.csv 'y'"), 'allowed-once'), 'allowed-once')
    assert.equal(await h.request(esc('tb-chat', 'e2', "Set-Content D:\\y.csv 'y'")), 'card')
  } finally { h.done() }
})

// User 12-16: 「原话里点名要改的工作区外文件，可以免问，比如拖入的文件夹、文件」.
test('a 升级权限 for what the user named in this request (a path they typed, a folder dragged in): no card; anything else: the card', async () => {
  const h = bench()
  try {
    let said = []
    h.rt.qiaoTaskSaid = async () => said
    const edit = (sid, callId, file) => {
      h.live.set(sid, { calls: new Map([[callId, { args: { file_path: file, old_string: 'a', new_string: 'b' } }]]) })
      return { agent: { id: sid, session: { id: sid, header: { cwd: 'D:\\Qiao\\work' } } }, toolName: 'edit', callId, reason: 'escalate sandbox to danger-full-access: 改原表' }
    }
    const esc = (sid, callId, command) => {
      h.live.set(sid, { calls: new Map([[callId, { args: { command } }]]) })
      return { agent: { id: sid, session: { id: sid, header: { cwd: 'D:\\Qiao\\work' } } }, toolName: 'pwsh', callId, reason: 'escalate sandbox to danger-full-access: 改原表' }
    }
    // Nothing named: the card.
    assert.equal(await h.request(edit('tb-chat', 'a0', 'D:\\PLC\\跟踪表.csv')), 'card')
    // A file the user typed: that file, no card; another file next to it: the card.
    said = [{ text: '把 D:\\PLC\\跟踪表.csv 东坝那行备注删掉，直接改原表' }]
    assert.equal(await h.request(edit('tb-chat', 'a1', 'D:\\PLC\\跟踪表.csv')), 'allowed-once')
    assert.equal(await h.request(edit('tb-chat', 'a2', 'D:\\PLC\\汇总.csv')), 'card')
    // A folder dragged in (the composer sends its path as a line): anything inside, also by a plain command.
    said = [{ own: '把这个文件夹里的图纸按项目分好\n/Users/me/Desktop/东华纺织' }]
    assert.equal(await h.request(edit('tb-chat', 'b1', '/Users/me/Desktop/东华纺织/图纸/a.dwg')), 'allowed-once')
    assert.equal(await h.request(esc('tb-chat', 'b2', "mkdir -p '/Users/me/Desktop/东华纺织/点表'")), 'allowed-once')
    // Code the host cannot read, or a path past what was named: the card.
    assert.equal(await h.request(esc('tb-chat', 'b3', "cd '/Users/me/Desktop/东华纺织' && python3 sort.py")), 'card')
    assert.equal(await h.request(esc('tb-chat', 'b4', "cp '/Users/me/Desktop/东华纺织/a.dwg' /Users/me/Documents/")), 'card')
    // A whole drive, a home said loosely, a card's pick of the host's: never.
    said = [{ text: 'D 盘里那个表改一下' }, { text: '/Users/me' }, { text: 'D:\\PLC', host: true }]
    assert.equal(await h.request(edit('tb-chat', 'c1', 'D:\\PLC\\跟踪表.csv')), 'card')
    assert.equal(await h.request(edit('tb-chat', 'c2', '/Users/me/a.txt')), 'card')
    // A colleague's work in a shared group: never.
    said = [{ text: '把 D:\\PLC\\跟踪表.csv 改一下' }]
    h.rt.qiaoMemberInitiator = () => ({ account: 'acc_x' })
    assert.equal(await h.request(edit('tb-chat', 'd1', 'D:\\PLC\\跟踪表.csv')), 'card')
  } finally { h.done() }
})
