// Puts the Qiao avatar engine (internal/app/plugins/qiao-bot/qiao/pfp/pfp.js, "巧仔头像")
// into internal/app/plugins/dsh-qiao-bot/client.js, between the 巧仔头像引擎 region
// markers, as a local QiaoPFP (the page draws every Bot's look live with it), and writes
// the phone sign-in page's avatars to mobile/web/src/host/bot-avatars.js
// (window.__qiaoAvatars, [{ id, url }] with url an SVG data URL: the presets, then
// generated looks, ALL in all). The desktop welcome window has no bots since 2026-12.
// pfp.js is a copy of the knowledge base's design playground
// (design/bot-avatars/qiao-pfp/pfp.js). After changing it or presets.json:
//
//   node scripts/bot/qiao-pfp.mjs           write both files
//   node scripts/bot/qiao-pfp.mjs --check   exit 1 if either is out of date
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const pfpDir = join(root, 'internal', 'app', 'plugins', 'qiao-bot', 'qiao', 'pfp')
const clientFile = join(root, 'internal', 'app', 'plugins', 'dsh-qiao-bot', 'client.js')
const signInFile = join(root, 'mobile', 'web', 'src', 'host', 'bot-avatars.js')
const ALL = 40
const START = '\t\t//#region 巧仔头像引擎（scripts/bot/qiao-pfp.mjs 从 qiao-bot/qiao/pfp/pfp.js 写进来，别手改）'
const END = '\t\t//#endregion 巧仔头像引擎'
// Where the region goes the first time: right after the React hooks line.
const ANCHOR = '\t\tconst { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } = react;\n'
const INVOKE = '})(typeof window !== "undefined" ? window : globalThis);'

export function engineSource() {
  const source = readFileSync(join(pfpDir, 'pfp.js'), 'utf8')
  if (!source.includes(INVOKE)) throw new Error('pfp.js no longer ends with the expected wrapper call')
  return source
}

// pfp.js as a block that leaves the engine in a local QiaoPFP. The plugin factory has
// its own `module`, which pfp.js would otherwise fill with the engine.
export function clientRegion(source = engineSource()) {
  const body = source.replace(INVOKE, '})(__pfpRoot);')
  return `${START}\n\t\tconst QiaoPFP = (() => {\n\t\t\tconst module = undefined;\n\t\t\tconst __pfpRoot = {};\n${body.trimEnd()}\n\t\t\treturn __pfpRoot.QiaoPFP;\n\t\t})();\n${formerLine()}${END}\n`
}

// Presets that were redrawn keep their old spelling in presets.json `former`; Bots
// (and the phone's 小巧) that saved the old string are drawn with the current one.
export function formerLooks() {
  const out = {}
  for (const preset of JSON.parse(readFileSync(join(pfpDir, 'presets.json'), 'utf8'))) {
    for (const old of preset.former ?? []) out[old] = preset.pfp
  }
  return out
}
const formerLine = () => `\t\tconst QIAO_FORMER_LOOKS = ${JSON.stringify(formerLooks())};\n`

export function withRegion(client, region = clientRegion()) {
  const start = client.indexOf(START)
  if (start !== -1) {
    const end = client.indexOf(END, start)
    if (end === -1) throw new Error('client.js has the engine region start but not its end')
    return client.slice(0, start) + region + client.slice(end + END.length + 1)
  }
  const at = client.indexOf(ANCHOR)
  if (at === -1) throw new Error('client.js: could not find where to put the engine')
  return client.slice(0, at + ANCHOR.length) + region + client.slice(at + ANCHOR.length)
}

// The engine, loaded the way the page gets it (no window, no module).
export function loadEngine(source = engineSource()) {
  const sandbox = {}
  vm.runInNewContext(source.replace(INVOKE, '})(__pfpRoot);'), { __pfpRoot: sandbox, URLSearchParams })
  return sandbox.QiaoPFP
}

// The phone sign-in page imports this as a plain script (pfp.js's directory is an ES
// module that esbuild won't bundle as-is): the engine and the looks, drawn as SVG data
// URLs when it loads.
export function signInAvatars(source = engineSource()) {
  const presets = JSON.parse(readFileSync(join(pfpDir, 'presets.json'), 'utf8'))
  const looks = presets.map(preset => ({ id: preset.id, pfp: preset.pfp }))
  // Generated looks after the presets, from fixed seeds so the file is the same each run.
  for (let seed = 1; looks.length < ALL; seed++) looks.push({ id: `seed-${seed}`, pfp: `seed=${seed}` })
  return [
    '// 由 scripts/bot/qiao-pfp.mjs 生成，别手改。巧仔头像：引擎是 qiao-bot/qiao/pfp/pfp.js，预设在 presets.json，之后是随机生成的。',
    '// window.__qiaoAvatars: [{ id, url }]，url 是画好的 SVG data URL。手机登录页（signin.jsx）用。',
    '(() => {',
    'const module = undefined;',
    'const __pfpRoot = {};',
    source.replace(INVOKE, '})(__pfpRoot);').trimEnd(),
    'const P = __pfpRoot.QiaoPFP;',
    `const looks = ${JSON.stringify(looks)};`,
    'window.__qiaoAvatars = looks.map(({ id, pfp }) => ({ id, url: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(P.render(P.fromQuery(pfp), {}, { size: 256 })) }));',
    '})();',
    '',
  ].join('\n')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes('--check')
  const client = readFileSync(clientFile, 'utf8')
  const nextClient = withRegion(client)
  const nextSignIn = signInAvatars()
  let signIn = ''
  try { signIn = readFileSync(signInFile, 'utf8') } catch {}
  if (check) {
    const stale = [nextClient !== client && 'client.js', nextSignIn !== signIn && 'mobile/web/src/host/bot-avatars.js'].filter(Boolean)
    if (stale.length) {
      console.error(`out of date: ${stale.join(', ')} (run node scripts/bot/qiao-pfp.mjs)`)
      process.exit(1)
    }
    console.log('qiao-pfp: up to date')
  } else {
    writeFileSync(clientFile, nextClient)
    writeFileSync(signInFile, nextSignIn)
    console.log('qiao-pfp: engine in client.js, phone sign-in avatars in mobile/web/src/host/bot-avatars.js')
  }
}
