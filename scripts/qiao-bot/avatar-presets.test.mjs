import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { generatedFor, install, isRetired, loadPresets, MAIN_PRESET, PRESETS_FILE, presetFor, readPresets, RETIRED_FILE, shownAvatars } from '../../internal/app/plugins/qiao-bot/qiao/avatar-presets.js'
import { AVATAR_PFP } from '../../internal/app/plugins/qiao-bot/src/host/constants.js'
import { loadEngine } from '../bot/qiao-pfp.mjs'
import { PLUGIN } from './source.mjs'

const presets = readPresets()
const pfpOf = id => presets.find(preset => preset.id === id)?.pfp
const P = loadEngine()

test('the presets are named looks the engine draws, 小巧 first', async () => {
  const index = JSON.parse(readFileSync(PRESETS_FILE, 'utf8'))
  assert.equal(presets.length, index.length)
  assert.equal(presets.length, 24)
  assert.equal(new Set(presets.map(preset => preset.id)).size, presets.length)
  assert.equal(new Set(presets.map(preset => preset.pfp)).size, presets.length, 'no two presets look the same')
  assert.equal(presets[0].id, MAIN_PRESET)
  assert.equal(presets[0].label, '小巧')
  for (const preset of presets) {
    assert.match(preset.pfp, AVATAR_PFP, preset.id)
    // Spelled out in full, so a later change to a default does not change a saved look.
    for (const key of ['head', 'skin', 'hair', 'hairColor', 'outfit', 'bgColor', 'yaw', 'roll', 'scale']) assert.ok(new URLSearchParams(preset.pfp).has(key), `${preset.id} has ${key}`)
    assert.match(P.render(P.fromQuery(preset.pfp)), /^<svg [^>]*viewBox="0 0 512 512"/)
  }
  assert.deepEqual(await loadPresets(), presets)
})

test('none of the looks is a robot, a plant, an eyepatch, a full beard or dark skin', () => {
  const allowedSkins = new Set(Object.keys(P.SKINS))
  for (const skin of ['mint', 'steel', 'lilac', 'lemon', 'caramel', 'cocoa', 'umber']) assert.equal(allowedSkins.has(skin), false, skin)
  for (const acc of ['antenna', 'sprout', 'eyepatch', 'beard']) assert.equal(acc in P.ACCESSORIES, false, acc)
  const looks = [...presets.map(preset => P.fromQuery(preset.pfp)), ...Array.from({ length: 500 }, (_, seed) => P.fromQuery(`seed=${seed}`))]
  for (const look of looks) {
    assert.ok(allowedSkins.has(look.skin), look.skin)
    for (const acc of look.acc) assert.ok(acc in P.ACCESSORIES, acc)
  }
})

test('a generated look is the same on every computer', () => {
  for (const seed of [0, 1, 42, 4294967295]) {
    const a = P.render(P.fromQuery(`seed=${seed}`))
    const b = loadEngine().render(loadEngine().fromQuery(`seed=${seed}`))
    // Clip-path ids count renders; everything else must match.
    const plain = svg => svg.replace(/(id="|url\(#)q[0-9a-z]+/g, '$1q')
    assert.equal(plain(a), plain(b))
  }
  assert.notEqual(JSON.stringify(P.fromQuery('seed=1')), JSON.stringify(P.fromQuery('seed=2')))
})

test('a broken or missing preset file gives no presets; bad ids and looks are skipped', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qiao-presets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'presets.json')
  assert.deepEqual(readPresets(file), [])
  writeFileSync(file, '{')
  assert.deepEqual(readPresets(file), [])
  writeFileSync(file, JSON.stringify([{ id: 'a', label: 'A', pfp: 'hair=bob' }, { id: '../x', pfp: 'hair=bob' }, { id: 'b', pfp: '<script>' }, { id: 'a', pfp: 'hair=pixie' }, { id: 'c', pfp: 'hair=long' }]))
  assert.deepEqual(readPresets(file), [{ id: 'a', label: 'A', pfp: 'hair=bob' }, { id: 'c', pfp: 'hair=long' }])
})

test('the whale Bot is shown 小巧; the others each a different preset, the same every time', () => {
  const state = {
    mainBotIds: ['m1'],
    bots: {
      m1: { id: 'm1', createdAt: 1, avatar: { shape: 'whale' } },
      a: { id: 'a', createdAt: 2 },
      b: { id: 'b', createdAt: 3, avatar: { shape: 'pixel-12' } },
      c: { id: 'c', createdAt: 4 },
    },
  }
  const shown = shownAvatars(state)
  assert.equal(shown.get('m1').pfp, pfpOf(MAIN_PRESET))
  const looks = ['m1', 'a', 'b', 'c'].map(id => shown.get(id).pfp)
  assert.equal(new Set(looks).size, 4)
  for (const look of looks) assert.ok(presets.some(preset => preset.pfp === look), 'presets come first')
  assert.deepEqual(shownAvatars(structuredClone(state)), shown)
  // Being a Main Bot does not hand out 小巧's look: only the whale does.
  assert.deepEqual(shownAvatars({ ...state, mainBotIds: ['a'] }), shown)
  assert.notEqual(shownAvatars({ bots: { x: { id: 'x' } } }).get('x').pfp, pfpOf(MAIN_PRESET))
})

test('once every preset is taken, new Bots get generated looks, all different', () => {
  const bots = {}
  for (let index = 0; index < 60; index++) bots[`b${index}`] = { id: `b${index}`, createdAt: index }
  const shown = shownAvatars({ bots })
  const looks = Object.keys(bots).map(id => shown.get(id).pfp)
  assert.equal(new Set(looks).size, 60, 'no two Bots look the same')
  const fromPresets = looks.filter(look => presets.some(preset => preset.pfp === look))
  // 小巧's look is kept for the whale, so 23 presets go round before generated ones.
  assert.equal(fromPresets.length, presets.length - 1)
  assert.ok(looks.slice(presets.length - 1).every(look => /^seed=\d+$/.test(look)), 'the rest are generated')
  // Adding a Bot does not change anyone's look.
  const more = shownAvatars({ bots: { ...bots, z: { id: 'z', createdAt: 999 } } })
  for (const id of Object.keys(bots)) assert.equal(more.get(id).pfp, shown.get(id).pfp)
})

test('a Bot\'s own look or photo is shown as it is, and no other Bot is given that look', () => {
  const photo = `data:image/png;base64,${Buffer.from('a real photo').toString('base64')}`
  const state = {
    bots: {
      p: { id: 'p', createdAt: 1, avatar: { image: photo } },
      l: { id: 'l', createdAt: 2, avatar: { pfp: pfpOf('alan') } },
      q: { id: 'q', createdAt: 3 },
    },
  }
  const shown = shownAvatars(state)
  assert.deepEqual(shown.get('p'), { image: photo })
  assert.deepEqual(shown.get('l'), { pfp: pfpOf('alan') })
  assert.notEqual(shown.get('q').pfp, pfpOf('alan'))
  // Without presets the team still gets looks: generated ones.
  assert.match(shownAvatars(state, []).get('q').pfp, /^seed=\d+$/)
})

test('a botpfp picture saved by an older version is not shown; the Bot wears a look instead', () => {
  const retired = JSON.parse(readFileSync(RETIRED_FILE, 'utf8')).sha256
  assert.equal(retired.length, 113)
  const fake = 'data:image/webp;base64,UklGRhYAAABXRUJQVlA4IAoAAAAwAQCdASoBAAEAAA=='
  const set = new Set([createHash('sha256').update(fake).digest('hex')])
  assert.equal(isRetired(fake, set), true)
  assert.equal(isRetired(fake.replace('AAA', 'AAB'), set), false)
  assert.equal(isRetired('data:image/png;base64,AAAA', set), false)
  // Through the shipped list: a hash in retired.json hides the picture it belongs to.
  assert.ok(retired.every(hash => /^[0-9a-f]{64}$/.test(hash)))
})

test('generatedFor never hands out a look in use or the current one', () => {
  const first = generatedFor('x')
  assert.match(first, /^seed=\d+$/)
  assert.equal(generatedFor('x'), first, 'same seed, same look')
  const second = generatedFor('x', { used: new Set([first]) })
  assert.notEqual(second, first)
  assert.notEqual(generatedFor('x', { avoid: first }), first)
  const list = presets.slice(0, 2)
  assert.equal(presetFor('x', { used: new Set([list[0].pfp]), list }), list[1].pfp)
  assert.match(presetFor('x', { used: new Set(list.map(preset => preset.pfp)), list }), /^seed=\d+$/)
  assert.equal(presetFor('x', { id: list[1].id, list }), list[1].pfp)
})

test('the host serves the presets and shows them in the team view, also while another dsh holds the team', async () => {
  const rt = { state: { bots: { a: { id: 'a' } } } }
  install(rt)
  assert.equal((await rt.avatarPresets()).length, presets.length)
  assert.match(rt.shownAvatars().get('a').pfp, AVATAR_PFP)
  const channel = readFileSync(join(PLUGIN, 'src', 'host', 'channel.js'), 'utf8')
  assert.match(channel, /case 'avatar-presets':\n\s+return ok\(await rt\.avatarPresets\(\)\)/)
  assert.match(channel, /const READS = new Set\(\[[^\]]*'avatar-presets'/)
  assert.match(channel, /rt\.shownAvatars\?\.\(\)/)
})
