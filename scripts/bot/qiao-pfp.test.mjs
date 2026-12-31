// The engine copies stay in step with qiao-bot/qiao/pfp/pfp.js (scripts/bot/qiao-pfp.mjs).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { clientRegion, engineSource, formerLooks } from './qiao-pfp.mjs'

const INVOKE_SOURCE = '})(typeof window !== "undefined" ? window : globalThis);'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

test('client.js carries the current engine', () => {
  const client = readFileSync(join(root, 'internal', 'app', 'plugins', 'dsh-qiao-bot', 'client.js'), 'utf8')
  assert.ok(client.includes(clientRegion()), 'run node scripts/bot/qiao-pfp.mjs')
  // Inside the plugin factory, `module` belongs to the plugin: the engine must not fill it.
  assert.match(clientRegion(), /const module = undefined;/)
})

test('a redrawn preset draws its old spelling as the new look (小巧 before her bow)', () => {
  const presets = JSON.parse(readFileSync(join(root, 'internal', 'app', 'plugins', 'qiao-bot', 'qiao', 'pfp', 'presets.json'), 'utf8'))
  const xiaoqiao = presets.find(preset => preset.id === 'xiaoqiao')
  assert.match(xiaoqiao.pfp, /acc=bow%2Cahoge/)
  assert.equal(formerLooks()[xiaoqiao.former[0]], xiaoqiao.pfp)
  assert.ok(clientRegion().includes(`const QIAO_FORMER_LOOKS = ${JSON.stringify(formerLooks())};`))
  const client = readFileSync(join(root, 'internal', 'app', 'plugins', 'dsh-qiao-bot', 'client.js'), 'utf8')
  assert.match(client, /QiaoPFP\.fromQuery\(QIAO_FORMER_LOOKS\[pfp\] \?\? pfp\)/)
})

test('list avatars watch the pointer while it is over their area, and let go when it leaves', () => {
  let now = 1000
  const handlers = {}
  class Node {}
  class Element extends Node {
    constructor(parent, box) { super(); this.parent = parent; this.box = box; this.innerHTML = '' }
    closest(selector) { for (let el = this; el; el = el.parent) if (el.matches === selector) return el; return null }
    contains(other) { for (let el = other; el; el = el.parent) if (el === this) return true; return false }
    getBoundingClientRect() { return this.box }
  }
  const sandbox = {
    URLSearchParams, Node,
    performance: { now: () => now },
    requestAnimationFrame: () => 1,
    window: { addEventListener: (name, fn) => { handlers[name] = fn } },
    document: { hidden: false, addEventListener: (name, fn) => { handlers[`doc:${name}`] = fn } },
  }
  vm.runInNewContext(engineSource().replace(INVOKE_SOURCE, '})(__pfpRoot);'), { ...sandbox, __pfpRoot: sandbox })
  const { Live, fromQuery } = sandbox.QiaoPFP
  const list = new Element(null, null); list.matches = '.qbt-team'
  const box = { left: 0, top: 0, width: 28, height: 28 }
  const listed = new Live(new Element(list, box), fromQuery('seed=1'), { followWithin: '.qbt-team' })
  const sleeper = new Live(new Element(list, box), fromQuery('seed=2'), { followWithin: '.qbt-team', state: 'sleeping' })
  const elsewhere = new Live(new Element(new Element(null, null), box), fromQuery('seed=3'), { followWithin: '.qbt-team' })
  const row = new Element(list, null)
  const far = new Live(new Element(list, { left: 0, top: 400, width: 28, height: 28 }), fromQuery('seed=4'), { followWithin: '.qbt-team' })

  handlers.pointermove({ clientX: 134, clientY: 14, target: row })
  assert.equal(listed.pointerHeld, true)
  assert.equal(elsewhere.pointerHeld, undefined)
  assert.equal(far.pointerHeld, undefined, 'one far down the list does not look')
  now += 600 // past its reaction
  listed.frame(now); sleeper.frame(now)
  assert.ok(listed.sp.gx.t > 0.5, 'looks right, at the pointer')
  assert.equal(listed.sp.yaw.t > 0, true)
  assert.ok(!(sleeper.sp.gx.t > 0.5), 'a sleeping one stays asleep')
  now += 10_000 // a pointer resting in the list keeps their attention
  listed.frame(now)
  assert.ok(listed.sp.gx.t > 0.5)

  // a little past the radius still holds (no flicker at the edge); well past it lets go
  handlers.pointermove({ clientX: 14, clientY: 14 + 180, target: row })
  assert.equal(listed.pointerHeld, true)
  handlers.pointermove({ clientX: 14, clientY: 14 + 220, target: row })
  assert.equal(listed.pointerHeld, false)
  handlers.pointermove({ clientX: 120, clientY: 14, target: row })
  assert.equal(listed.pointerHeld, true)
  handlers.pointermove({ clientX: 600, clientY: 14, target: new Element(null, null) })
  assert.equal(listed.pointerHeld, false)
  assert.equal(listed.pointer, null)
  handlers.pointermove({ clientX: 214, clientY: 14, target: row })
  handlers['doc:pointerleave']()
  assert.equal(listed.pointerHeld, false, 'leaving the window lets go too')
})

test('the shared loop stops asking for frames while every avatar is asleep, and each way of waking starts it again', () => {
  let now = 1000
  const handlers = {}
  let frames = []
  let timers = []
  let observed = null
  class Node {}
  class Element extends Node {
    constructor(parent) { super(); this.parent = parent; this.innerHTML = ''; this.clientWidth = 48 }
    closest() { return null }
    contains(other) { for (let el = other; el; el = el.parent) if (el === this) return true; return false }
    getBoundingClientRect() { return { left: 0, top: 0, width: 28, height: 28 } }
  }
  const document = { hidden: false, addEventListener: (name, fn) => { handlers[`doc:${name}`] = fn } }
  const sandbox = {
    URLSearchParams, Node, document,
    performance: { now: () => now },
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length },
    setTimeout: (fn, ms) => { timers.push({ fn, at: now + ms }); return timers.length },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null },
    IntersectionObserver: class { constructor(fn) { observed = fn } observe() {} unobserve() {} },
    window: { addEventListener: (name, fn) => { handlers[name] = fn } },
  }
  vm.runInNewContext(engineSource().replace(INVOKE_SOURCE, '})(__pfpRoot);'), { ...sandbox, __pfpRoot: sandbox })
  const { Live, fromQuery, pause, holdWithin } = sandbox.QiaoPFP
  // run the frames asked for so far; true if any ran
  const frame = (ms = 16) => { now += ms; const due = frames; frames = []; due.forEach((fn) => fn(now)); return due.length > 0 }
  // let time pass and fire the timers that fall due
  const wait = (ms) => { now += ms; const due = timers.filter((t) => t.fn && t.at <= now); timers = timers.filter((t) => !due.includes(t)); due.forEach((t) => t.fn()) }
  const pending = () => timers.filter((t) => t.fn).length
  const page = new Element(null)
  const el = new Element(page)
  const live = new Live(el, fromQuery('seed=1'), {})
  const drawn = () => { const was = live.last; frame(); return live.last !== was }

  assert.ok(drawn(), 'added: running')
  assert.ok(drawn(), 'keeps running while one is awake')

  // scrolled out of view: stops; back in view: starts
  observed([{ target: el, isIntersecting: false }])
  assert.ok(frame()); assert.equal(frames.length, 0, 'asleep: no further frame asked for')
  assert.equal(pending(), 0, 'nothing to wait for either')
  observed([{ target: el, isIntersecting: true }])
  assert.ok(drawn(), 'back in view')

  // a pause (scrolling): stops, and a timer brings it back when the pause ends
  pause(200)
  frame(); assert.equal(frames.length, 0)
  assert.equal(pending(), 1)
  pause(300) // made longer meanwhile
  wait(250); frame(); assert.equal(frames.length, 0, 'still paused: waits again')
  wait(400)
  assert.ok(drawn(), 'pause over')

  // a tab page held until told otherwise: stops with no timer; letting go starts it
  holdWithin(page, Infinity)
  frame(); assert.equal(frames.length, 0)
  assert.equal(pending(), 0)
  holdWithin(page, 0)
  assert.ok(drawn(), 'let go')
  // held for a moment: the timer wakes it
  holdWithin(page, 150)
  frame(); assert.equal(frames.length, 0)
  wait(200)
  assert.ok(drawn(), 'hold ran out')

  // page hidden (app in the background): stops; shown again: starts
  document.hidden = true
  frame(); assert.equal(frames.length, 0)
  assert.equal(pending(), 0)
  document.hidden = false
  handlers['doc:visibilitychange']()
  assert.ok(drawn(), 'shown again')

  // everything asleep, then another avatar appears
  holdWithin(page, Infinity)
  frame(); assert.equal(frames.length, 0)
  const other = new Live(new Element(new Element(null)), fromQuery('seed=2'), {})
  const was = other.last
  frame()
  assert.notEqual(other.last, was, 'the new one runs')
  assert.equal(frames.length, 1, 'and keeps the loop going')
})

test('the loop asks for frames at the avatars\' fps, stops while the window is in the background, and settles when nobody is about', () => {
  let now = 1000
  const handlers = {}
  let frames = []
  let timers = []
  class Node {}
  class Element extends Node {
    constructor(parent) { super(); this.parent = parent; this.clientWidth = 28; this.draws = 0; this._html = '' }
    set innerHTML(v) { this.draws += 1; this._html = v }
    get innerHTML() { return this._html }
    closest() { return null }
    contains(other) { for (let el = other; el; el = el.parent) if (el === this) return true; return false }
    getBoundingClientRect() { return { left: 0, top: 0, width: 28, height: 28 } }
  }
  let focused = true
  const document = { hidden: false, hasFocus: () => focused, addEventListener: (name, fn) => { handlers[`doc:${name}`] = fn } }
  const sandbox = {
    URLSearchParams, Node, document,
    performance: { now: () => now },
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length },
    setTimeout: (fn, ms) => { timers.push({ fn, at: now + ms }); return timers.length },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null },
    window: { addEventListener: (name, fn) => { handlers[name] = fn } },
  }
  vm.runInNewContext(engineSource().replace(INVOKE_SOURCE, '})(__pfpRoot);'), { ...sandbox, __pfpRoot: sandbox })
  const { Live, fromQuery } = sandbox.QiaoPFP
  const pending = () => timers.filter((t) => t.fn)
  // advance to the next thing the loop asked for (a frame now, or a timer), run it; false if it asked for nothing
  const step = () => {
    if (frames.length) { now += 16; const due = frames; frames = []; due.forEach((fn) => fn(now)); return true }
    const next = pending().sort((a, b) => a.at - b.at)[0]
    if (!next) return false
    now = Math.max(now, next.at); timers = timers.filter((t) => t !== next); next.fn(); return true
  }
  const run = (ms) => { let n = 0; const end = now + ms; while (now < end && step()) n += 1; return n }

  const el = new Element(null)
  const live = new Live(el, fromQuery('seed=1'), { fps: 20 })
  // 20 fps: one wake-up (timer + frame) per 50 ms, not one frame every 16 ms
  const steps = run(1000)
  assert.ok(steps <= 2 * 22, `woke ${steps} times in a second at 20 fps`)
  assert.ok(frames.length + pending().length > 0, 'still running')

  // the window goes to the background: no more frames, no timers
  focused = false
  handlers.blur()
  run(200)
  assert.equal(frames.length + pending().length, 0, 'blurred: the loop stopped')
  const drawsAway = el.draws
  focused = true
  handlers.focus()
  run(200)
  assert.ok(el.draws > drawsAway || live.sleptAt === undefined, 'back in front: running again')

  // focus comes back straight into a frame of the page (a preview): no focus
  // event on the window, but a pointer move or a new state starts it again
  focused = false
  handlers.blur()
  run(200)
  assert.equal(frames.length + pending().length, 0)
  focused = true
  handlers.pointermove({ clientX: 0, clientY: 0, target: new Element(null) })
  assert.ok(run(300) > 0, 'woken by the pointer without a focus event')
  assert.equal(live.sleptAt, undefined)
  focused = false
  handlers.blur()
  run(200)
  assert.equal(frames.length + pending().length, 0)
  focused = true
  live.setState('listening')
  assert.ok(run(300) > 0, 'woken by a new state without a focus event')
  assert.equal(live.sleptAt, undefined)
  live.setState('idle')

  // a blur that only moved focus into a frame of the page keeps it running
  handlers.blur()
  run(200)
  assert.ok(frames.length + pending().length > 0, 'focus still in the page')
  handlers.focus()

  // nobody about for a while: settles, then asks for nothing
  run(12_000)
  assert.equal(frames.length + pending().length, 0, 'settled: the loop stopped')
  assert.ok(live.sleptAt !== undefined)
  assert.equal(live.blinkQ.length, 0, 'not caught mid-blink')
  // a pointer move wakes it
  handlers.pointermove({ clientX: 0, clientY: 0, target: new Element(null) })
  assert.ok(run(300) > 0, 'woken by the pointer')
  assert.equal(live.sleptAt, undefined)
  run(12_000)
  assert.equal(frames.length + pending().length, 0)
  // a new state wakes that avatar too
  live.setState('done')
  assert.ok(run(300) > 0, 'woken by its state')

  // a sleeping (zzz) avatar skips frames like the others instead of redrawing at every tick
  const z = new Element(null)
  const sleeper = new Live(z, fromQuery('seed=2'), { fps: 30, state: 'sleeping' })
  handlers.pointermove({ clientX: 0, clientY: 0, target: new Element(null) })
  // 先让它落定（出现时眼神往下移那一下），再量 3 秒。睡着本来就在动：呼吸 + z 每秒 7 步，正常 10 次上下，
  // 呼吸最快的那段会多几次；上限取 30 帧的一半，抓的是「每一帧都重画」这种回归（原来卡 12，偶尔超）。
  run(1000)
  handlers.pointermove({ clientX: 0, clientY: 0, target: new Element(null) })
  const before = z.draws
  run(3000)
  const per = (z.draws - before) / 3
  assert.ok(per <= 15, `sleeping avatar drew ${per} times a second at 30 fps`)
  assert.ok(per >= 3, 'but its z\'s still drift')
  assert.ok(sleeper)
})

test('lazy avatars stand still while the pointer moves elsewhere, and move when it comes over or near them', () => {
  let now = 1000
  const handlers = {}
  let frames = []
  let timers = []
  class Node {}
  class Element extends Node {
    constructor(parent, box) { super(); this.parent = parent; this.box = box; this.clientWidth = 28; this.draws = 0; this._html = '' }
    set innerHTML(v) { this.draws += 1; this._html = v }
    get innerHTML() { return this._html }
    closest(selector) { for (let el = this; el; el = el.parent) if (el.matches === selector) return el; return null }
    contains(other) { for (let el = other; el; el = el.parent) if (el === this) return true; return false }
    getBoundingClientRect() { return this.box ?? { left: 0, top: 0, width: 28, height: 28 } }
  }
  let focused = true
  const document = { hidden: false, hasFocus: () => focused, addEventListener: (name, fn) => { handlers[`doc:${name}`] = fn } }
  const sandbox = {
    URLSearchParams, Node, document,
    performance: { now: () => now },
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length },
    setTimeout: (fn, ms) => { timers.push({ fn, at: now + ms }); return timers.length },
    clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null },
    window: { addEventListener: (name, fn) => { handlers[name] = fn } },
  }
  vm.runInNewContext(engineSource().replace(INVOKE_SOURCE, '})(__pfpRoot);'), { ...sandbox, __pfpRoot: sandbox })
  const { Live, fromQuery } = sandbox.QiaoPFP
  const pending = () => timers.filter((t) => t.fn)
  const step = () => {
    if (frames.length) { now += 16; const due = frames; frames = []; due.forEach((fn) => fn(now)); return true }
    const next = pending().sort((a, b) => a.at - b.at)[0]
    if (!next) return false
    now = Math.max(now, next.at); timers = timers.filter((t) => t !== next); next.fn(); return true
  }
  const run = (ms) => { const end = now + ms; while (now < end && step()); now = Math.max(now, end) }
  // the user keeps moving the mouse somewhere else on the page
  const busyElsewhere = (ms) => { const end = now + ms; while (now < end) { handlers.pointermove({ clientX: 900, clientY: 900, target: new Element(null) }); run(200) } }

  const list = new Element(null); list.matches = '.qbt-team'
  const lazy = new Live(new Element(list), fromQuery('seed=1'), { fps: 15, lazy: true, followWithin: '.qbt-team' })
  const busy = new Live(new Element(list), fromQuery('seed=2'), { fps: 15, lazy: true, followWithin: '.qbt-team', state: 'working' })
  const plain = new Live(new Element(null), fromQuery('seed=3'), { fps: 15 })

  busyElsewhere(7000)
  assert.ok(lazy.sleptAt !== undefined, 'lazy idle one settled although the mouse keeps moving')
  assert.equal(busy.sleptAt, undefined, 'a lazy one with a state of its own keeps moving')
  assert.equal(plain.sleptAt, undefined, 'a plain one keeps moving with the user')
  const still = lazy.el.draws
  busyElsewhere(3000)
  assert.equal(lazy.el.draws, still, 'and is not redrawn meanwhile')

  // the pointer over it wakes it
  handlers.pointermove({ clientX: 900, clientY: 900, target: lazy.el })
  run(400)
  assert.equal(lazy.sleptAt, undefined, 'hovered: moving again')
  busyElsewhere(7000)
  assert.ok(lazy.sleptAt !== undefined, 'settles again once the pointer is gone')

  // near it in its list: wakes and looks at the pointer straight away, not after as long as it slept
  const row = new Element(list)
  handlers.pointermove({ clientX: 120, clientY: 14, target: row })
  run(600)
  assert.equal(lazy.sleptAt, undefined)
  assert.ok(lazy.sp.gx.t > 0.5, 'looks at the pointer')
  // the pointer rests there until it settles, still looking; leaving wakes it to look away again
  run(7000)
  assert.ok(lazy.sleptAt !== undefined, 'settled while watching')
  const watching = lazy.sp.gx.t
  handlers.pointermove({ clientX: 900, clientY: 900, target: new Element(null) })
  run(400)
  assert.equal(lazy.sleptAt, undefined, 'the pointer leaving wakes it')
  assert.equal(lazy.pointer, null)
  assert.notEqual(lazy.sp.gx.t, watching, 'no longer staring at where the pointer was')

  // watching the pointer when the window goes to the background: back after a while, it turns away again
  handlers.pointermove({ clientX: 120, clientY: 14, target: row })
  run(600)
  assert.ok(lazy.sp.gx.t > 0.5)
  run(7000)
  assert.ok(lazy.sleptAt !== undefined, 'settled while watching')
  const staring = lazy.sp.gx.t
  focused = false
  handlers.blur()
  run(10_000)
  assert.ok(lazy.sleptAt !== undefined, 'nothing drawn while the window is away')
  focused = true
  handlers.focus()
  run(400)
  assert.equal(lazy.sleptAt, undefined, 'back in front: wakes to turn back')
  assert.equal(lazy.pointer, null)
  assert.notEqual(lazy.sp.gx.t, staring, 'no longer staring at where the pointer was before the window went away')

  // a new state wakes it too
  busyElsewhere(7000)
  assert.ok(lazy.sleptAt !== undefined)
  lazy.setState('done')
  run(300)
  assert.equal(lazy.sleptAt, undefined, 'woken by its state')
})

test('a touch or pointer move measures only avatars that could follow it', () => {
  const handlers = {}
  let measured = 0
  class Node {}
  class Element extends Node {
    constructor(parent) { super(); this.parent = parent; this.innerHTML = '' }
    closest(selector) { for (let el = this; el; el = el.parent) if (el.matches === selector) return el; return null }
    contains(other) { for (let el = other; el; el = el.parent) if (el === this) return true; return false }
    getBoundingClientRect() { measured += 1; return { left: 0, top: 0, width: 28, height: 28 } }
  }
  const sandbox = {
    URLSearchParams, Node,
    performance: { now: () => 1000 },
    requestAnimationFrame: () => 1,
    window: { addEventListener: (name, fn) => { handlers[name] = fn } },
    document: { hidden: false, addEventListener: () => {} },
  }
  vm.runInNewContext(engineSource().replace(INVOKE_SOURCE, '})(__pfpRoot);'), { ...sandbox, __pfpRoot: sandbox })
  const { Live, fromQuery } = sandbox.QiaoPFP
  const list = new Element(null); list.matches = '.qbt-team'
  // a phone's list avatars: no .qbt-team around them
  new Live(new Element(new Element(null)), fromQuery('seed=1'), { followWithin: '.qbt-team' })
  new Live(new Element(new Element(null)), fromQuery('seed=2'), { followWithin: '.qbt-team' })
  const inList = new Live(new Element(list), fromQuery('seed=3'), { followWithin: '.qbt-team' })
  handlers.pointermove({ clientX: 10, clientY: 10, target: new Element(null) })
  assert.equal(measured, 0, 'pointer outside every area: nothing measured')
  handlers.pointermove({ clientX: 10, clientY: 10, target: new Element(list) })
  assert.equal(measured, 1, 'only the one whose area the pointer is in')
  assert.equal(inList.pointerHeld, true)
  const big = new Live(new Element(new Element(null)), fromQuery('seed=4'), { follow: true })
  measured = 0
  handlers.pointermove({ clientX: 10, clientY: 10, target: new Element(null) })
  assert.equal(measured, 1, 'one that always follows is measured')
  assert.ok(Array.isArray(big.pointer))
})

// ── avatar params are untrusted (Bot settings, synced through team snapshots) ──
// Every valid look draws byte for byte as before the params were checked: the hashes in
// qiao-pfp-golden.json were taken from the engine before that change. Each pass loads a
// fresh engine, so the clip / pattern ids (a counter) come out the same every run.
// After a deliberate change to how avatars look: QIAO_PFP_GOLDEN=write node --test scripts/bot/qiao-pfp.test.mjs
const GOLDEN_FILE = join(root, 'scripts', 'bot', 'qiao-pfp-golden.json')
const LIVE_FRAME = { yaw: 0.1, pitch: -0.05, roll: 0.02, gazeX: 0.5, gazeY: -0.3, openL: 0.4, openR: 1, eyes: 'happy', mouth: 'smile', squash: 1.05, lift: 3, dx: 2 }
function goldenLooks() {
  const P = loadEngineFresh()
  const presets = JSON.parse(readFileSync(join(root, 'internal', 'app', 'plugins', 'qiao-bot', 'qiao', 'pfp', 'presets.json'), 'utf8'))
  const looks = [...presets.flatMap(preset => [[preset.id, preset.pfp], ...(preset.former ?? []).map((old, i) => [`${preset.id}~${i}`, old])]), ...Array.from({ length: 120 }, (_, seed) => [`seed-${seed}`, `seed=${seed}`])]
  const hash = (svg) => createHash('sha256').update(svg).digest('hex').slice(0, 20)
  const out = {}
  for (const [id, pfp] of looks) {
    const params = P.fromQuery(pfp)
    out[id] = [
      hash(P.render(params)),
      hash(P.render(params, P.frontal(params), { size: '100%' })),
      hash(P.render(params, LIVE_FRAME, { size: 256 })),
      hash(P.render(P.random(id.length * 7919))),
    ]
  }
  return out
}
function loadEngineFresh() {
  const sandbox = {}
  vm.runInNewContext(engineSource().replace(INVOKE_SOURCE, '})(__pfpRoot);'), { __pfpRoot: sandbox, URLSearchParams })
  return sandbox.QiaoPFP
}

// The engine lives in a context of its own: compare its objects as plain data.
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)), message)

test('every preset, redrawn preset and generated look draws exactly as before', () => {
  const now = goldenLooks()
  if (process.env.QIAO_PFP_GOLDEN === 'write') writeFileSync(GOLDEN_FILE, `{\n${Object.entries(now).map(([id, hashes]) => ` ${JSON.stringify(id)}: ${JSON.stringify(hashes)}`).join(',\n')}\n}\n`)
  assert.deepEqual(now, JSON.parse(readFileSync(GOLDEN_FILE, 'utf8')))
})

test('a hostile look cannot put markup into the SVG: each field falls back to its default or is clamped', () => {
  const P = loadEngineFresh()
  // the reviewer's case, as the search face route and the Bot page pass it
  const quoted = P.fromQuery('bgColor="/><script>alert(1)</script>')
  assert.equal(quoted.bgColor, P.DEFAULTS.bgColor)
  assert.doesNotMatch(P.render(quoted, P.frontal(quoted), { size: '100%' }), /script/)
  const hostile = {
    head: '__proto__', skin: '#fff"/><script>a()</script>', blush: '<b>', hair: 'toString',
    hairColor: 'red" onload="a()', outfit: '"><x', outfitColor: 'constructor', bg: 'hasOwnProperty',
    bgColor: '"/><script>a()</script>', eyes: '"/>', mouth: '<g onclick="a()">', acc: ['bow', '"/><script>', 'valueOf'],
    yaw: Infinity, pitch: '"/>', roll: -1e9, x: '<1', y: NaN, scale: 1e9,
  }
  const p = P.normalize(hostile)
  same(p, { ...P.DEFAULTS, acc: ['bow'], roll: -Math.PI / 2, scale: 1 })
  const svg = loadEngineFresh().render(hostile, {}, { size: '"/><script>' })
  assert.doesNotMatch(svg, /script|onload|onclick|function|NaN|Infinity/)
  assert.equal(svg, loadEngineFresh().render(p), 'draws the normalized look') // fresh engines: the same clip ids
  // every attribute value is plain text
  for (const [, value] of svg.matchAll(/=("[^"]*")/g)) assert.doesNotMatch(value, /[<>]/)
  // the same through a query string, and for a live avatar
  same(P.fromQuery(new URLSearchParams({ ...hostile, acc: hostile.acc.join(',') }).toString()), p)
  const sandbox = {
    URLSearchParams, performance: { now: () => 1000 }, requestAnimationFrame: () => 1,
    window: { addEventListener() {} }, document: { hidden: false, addEventListener() {} },
  }
  vm.runInNewContext(engineSource().replace(INVOKE_SOURCE, '})(__pfpRoot);'), { ...sandbox, __pfpRoot: sandbox })
  const el = { innerHTML: '', clientWidth: 48, closest: () => null }
  const live = new sandbox.QiaoPFP.Live(el, hostile, {})
  same(live.params, p)
  live.frame(1100)
  assert.match(el.innerHTML, /^<svg /)
  assert.doesNotMatch(el.innerHTML, /script|onload|onclick|NaN/)
})

test('valid looks pass the check unchanged: palette names, #hex colours, known kinds, poses in range', () => {
  const P = loadEngineFresh()
  const presets = JSON.parse(readFileSync(join(root, 'internal', 'app', 'plugins', 'qiao-bot', 'qiao', 'pfp', 'presets.json'), 'utf8'))
  for (const look of [...presets.map(preset => P.fromQuery(preset.pfp)), ...Array.from({ length: 200 }, (_, seed) => P.random(seed))]) {
    same(P.normalize(look), { ...P.DEFAULTS, ...look })
  }
  for (const color of ['#abc', '#ABCDEF', '#a1b2c3d4', '#0f0f']) {
    const p = P.normalize({ skin: color, hairColor: color, outfitColor: color, bgColor: color, blush: color })
    same([p.skin, p.hairColor, p.outfitColor, p.bgColor, p.blush], [color, color, color, color, color])
  }
  assert.equal(P.normalize({ blush: 'none' }).blush, 'none')
  for (const bad of ['red', '#ab', '#abcdefabc', '#ggg', ' #abc', '#abc\n', 'rgb(0,0,0)']) assert.equal(P.normalize({ bgColor: bad }).bgColor, P.DEFAULTS.bgColor, bad)
  same(P.normalize({ yaw: -0.7, pitch: 0.4, roll: 0.7, x: 0.3, y: 0.75, scale: 0.5 }), { ...P.DEFAULTS, yaw: -0.7, pitch: 0.4, roll: 0.7, x: 0.3, y: 0.75, scale: 0.5 })
  same(P.normalize({ yaw: '0.25' }).yaw, 0.25)
})
