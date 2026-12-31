// Unit tests for qiao/ui-prefs.js: what the Bot pages remember between launches.
//
//   node --test qiao/ui-prefs.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { UI_PREFS_FILE, cleanPatch, install } from '../../internal/app/plugins/qiao-bot/qiao/ui-prefs.js'

test('only mode, seen, hide, sidebar, device and tasks are kept, each checked', () => {
  assert.deepEqual(cleanPatch({ mode: 'bot', seen: { b1: 5 }, other: 1 }), { mode: 'bot', seen: { b1: 5 } })
  assert.deepEqual(cleanPatch({ hide: null }), { hide: null })
  // Which computer the Bot page shows (dsh-qiao-remote): an id or null.
  assert.deepEqual(cleanPatch({ device: 'dev_mg9UGxAR9_PevV7eksQf8' }), { device: 'dev_mg9UGxAR9_PevV7eksQf8' })
  assert.deepEqual(cleanPatch({ device: null }), { device: null })
  assert.throws(() => cleanPatch({ device: '../x' }), /device is a device id or null/)
  assert.deepEqual(cleanPatch({ sidebar: { collapsed: { bots: true } } }), { sidebar: { collapsed: { bots: true } } })
  // Whether the status card above the composer is open.
  assert.deepEqual(cleanPatch({ tasks: { open: true } }), { tasks: { open: true } })
  for (const bad of [null, [], { mode: 'x' }, { seen: [1] }, { hide: 'x' }, { sidebar: [] }, { tasks: true }]) assert.throws(() => cleanPatch(bad), error => error.code === 'bot/invalid')
})

test('botPanel: whether a Bot chat opens with its panel and whether the reopen bubble was shown; two flags only', () => {
  assert.deepEqual(cleanPatch({ botPanel: { open: false, hinted: true } }), { botPanel: { open: false, hinted: true } })
  assert.deepEqual(cleanPatch({ botPanel: { open: true } }), { botPanel: { open: true } })
  assert.deepEqual(cleanPatch({ botPanel: { open: true, hinted: true, width: 480 } }), { botPanel: { open: true, hinted: true, width: 480 } })
  for (const width of [280, 1200]) assert.deepEqual(cleanPatch({ botPanel: { width } }), { botPanel: { width } })
  // room: groups open with their panel (the user opened it in a group).
  assert.deepEqual(cleanPatch({ botPanel: { open: false, room: true } }), { botPanel: { open: false, room: true } })
  assert.throws(() => cleanPatch({ botPanel: { room: 1 } }), /botPanel/)
  for (const bad of [null, [], 'open', { open: 'no' }, { open: true, width: 3 }, { width: 279 }, { width: 1201 }, { width: 400.5 }, { width: '400' }, { open: true, height: 300 }]) assert.throws(() => cleanPatch({ botPanel: bad }), /botPanel/)
})

test('prefs start empty, merge key by key, and survive a new runtime', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ui-prefs-'))
  try {
    const rt = { home: join(home, 'bot') }
    install(rt)
    assert.deepEqual(await rt.readUiPrefs(), {})
    await Promise.all([rt.saveUiPrefs({ mode: 'bot' }), rt.saveUiPrefs({ seen: { b1: 10 } })])
    assert.deepEqual(JSON.parse(readFileSync(join(rt.home, UI_PREFS_FILE), 'utf8')), { mode: 'bot', seen: { b1: 10 } }, 'two writes at once both land')
    const later = { home: rt.home }
    install(later)
    assert.deepEqual(await later.readUiPrefs(), { mode: 'bot', seen: { b1: 10 } })
    await assert.rejects(later.saveUiPrefs({ seen: { big: 'x'.repeat(300 * 1024) } }), /Too much/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
