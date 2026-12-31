// Diagnostics lines leave this computer masked (qiao/insights.js maskText): a quote
// that opens runs to the end of the line. An apostrophe inside a word ("model's")
// reads as one, so a line that has one loses the rest of its template, and the error
// fingerprints say only "The model'<s>'" (2026-11). Qiao's own lines go without.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { PLUGIN } from './source.mjs'
import { leastEffort } from '../../internal/app/plugins/qiao-bot/src/host/memory.js'

const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? (entry.name === 'vendor' ? [] : walk(join(dir, entry.name))) : [join(dir, entry.name)]))

test('the diagnostics lines Qiao writes have no apostrophe inside a word', () => {
  const found = []
  let lines = 0
  for (const path of walk(PLUGIN).filter(name => name.endsWith('.js'))) {
    const source = readFileSync(path, 'utf8')
    for (const match of source.matchAll(/rt\.warn\(\s*(['`])((?:\\.|(?!\1)[^\\])*)\1/g)) {
      lines += 1
      const text = match[2].replace(/\\'/g, "'")
      if (/[\p{L}\p{N}]'[\p{L}]|s'\s/u.test(text)) found.push(`${path.slice(PLUGIN.length + 1)}: ${text}`)
    }
  }
  assert.ok(lines > 100, `read ${lines} diagnostics lines`)
  assert.deepEqual(found, [])
})

test('the error a one-shot call throws when nothing fits keeps its words through masking', () => {
  const source = readFileSync(join(PLUGIN, 'src', 'host', 'memory.js'), 'utf8')
  const thrown = /throw new Error\(`(No complete answer fit[^`]*)`\)/.exec(source)?.[1]
  assert.ok(thrown, 'the one-shot budget error is where it was')
  assert.doesNotMatch(thrown.replace(/\$\{[^}]*\}/g, ''), /'/)
})

test('leastEffort takes the least level a model has, never a per-turn one', () => {
  assert.equal(leastEffort([{ id: 'reflex' }, { id: 'low' }, { id: 'high' }, { id: 'max' }]), 'low')
  assert.equal(leastEffort([{ id: 'auto' }, { id: 'max' }, { id: 'high' }]), 'high')
  assert.equal(leastEffort([{ id: 'high' }, { id: 'off' }]), 'off')
  assert.equal(leastEffort([{ id: 'reflex' }, { id: 'turbo' }]), 'turbo')
  assert.equal(leastEffort([{ id: 'reflex' }]), undefined)
  assert.equal(leastEffort([]), undefined)
  assert.equal(leastEffort(undefined), undefined)
})
