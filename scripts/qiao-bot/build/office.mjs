// Builds internal/app/plugins/qiao-bot/office.js, the Office command line its Office
// tools run, from office/src (DS-Bot's src/office) with @xmldom/xmldom bundled in.
// Run where dependencies may be installed (the container mirror or a Mac checkout):
//
//   cd scripts/qiao-bot && npm ci && node build/office.mjs [--check]
//
// --check fails when the committed office.js differs from a fresh build.
import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(here, '..', '..', 'internal', 'app', 'plugins', 'qiao-bot', 'office.js')
const result = await build({
  absWorkingDir: here,
  entryPoints: [join(here, 'office', 'src', 'cli.js')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'es2022',
  charset: 'utf8',
  write: false,
  logLevel: 'silent',
  banner: { js: '#!/usr/bin/env node\n// Generated from scripts/qiao-bot/office/src by scripts/qiao-bot/build/office.mjs. Do not edit by hand.' },
})
if (result.warnings.length > 0) throw new Error(`esbuild warnings:\n${result.warnings.map(warning => warning.text).join('\n')}`)
const code = result.outputFiles[0].text
if (process.argv.includes('--check')) {
  if (readFileSync(out, 'utf8') !== code) throw new Error('office.js is stale: run node build/office.mjs and commit it')
  console.log('office.js is current')
} else {
  writeFileSync(out, code)
  console.log(`wrote ${out}`)
}
