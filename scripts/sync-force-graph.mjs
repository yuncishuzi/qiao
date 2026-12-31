#!/usr/bin/env node
// 把 3d-force-graph（github.com/vasturiano/3d-force-graph，MIT，内含 three.js 和 d3-force-3d）打成 dsh-qiao-bot 的分包
// client.forcegraph.js。Bot 页和知识库面板的关系图共用这一份（关系图组件在 dsh-qiao-bot 的 client.js 里，
// 经 globalThis[Symbol.for("qiao.graph")] 给别的插件用），第一次打开关系图时才加载（knowledge-base 整理设计稿 §9.4）。
//
// 依赖和版本在 scripts/force-graph/package.json + package-lock.json（lockfile 带每个包的 integrity）；入口是
// scripts/force-graph/entry.mjs：导出 ForceGraph3D，再加上「星光」画法要的几样 three（同一份 three，不另带一份）。
// 在临时目录里 npm ci，用 esbuild 打成一个 CommonJS 包，外面包一层 ModuleLoader。要用 Mac 上的 node + npm（要联网）。
// 换版本：改 scripts/force-graph/package.json，npm install --package-lock-only 更新 lockfile，改下面的 VERSION，再跑
//   node scripts/sync-force-graph.mjs          重新生成
//   node scripts/sync-force-graph.mjs --check  只检查文件是不是这个版本生成的（不联网）
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const PACKAGE = '3d-force-graph'
export const VERSION = '1.80.2'
export const THREE_VERSION = '0.186.0'
export const OWNER = 'dsh-qiao-bot'
export const CHUNK = 'client.forcegraph.js'
const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const deps = join(repo, 'scripts/force-graph')
export const target = (root = repo) => join(root, 'internal/app/plugins', OWNER, CHUNK)
export const banner = `// 由 scripts/sync-force-graph.mjs 从 ${PACKAGE}@${VERSION} + three@${THREE_VERSION} 生成，不要手改；换版本见脚本开头。\n`

const fail = (message) => {
  throw new Error(`sync-force-graph: ${message}`)
}

// 打包时去掉了内含依赖的许可证注释，这里按依赖树写明（版本以 scripts/force-graph/package-lock.json 为准）。
const BUNDLED = `// 内含的依赖及许可证：three（MIT，Copyright 2010-2025 three.js authors）、three-forcegraph、three-render-objects、kapsule、
// accessor-fn、float-tooltip、data-bind-mapper、index-array-by（MIT，Vasco Asturiano）、d3-force-3d、d3-octree、d3-binarytree（MIT）、
// d3-dispatch、d3-quadtree、d3-timer、d3-scale、d3-scale-chromatic、d3-array、d3-color、d3-interpolate、d3-format、d3-time、
// d3-time-format、internmap（ISC，Mike Bostock）、ngraph.forcelayout、ngraph.merge（MIT）、ngraph.graph、ngraph.events、ngraph.random
// （BSD-3-Clause，Andrei Kashcha）、tinycolor2、polished、lodash-es、@tweenjs/tween.js、preact（MIT）。各包的许可证全文见 npm 上对应的包。
`

/** esbuild 打出的 CommonJS 包放进 ModuleLoader：给它一个局部的 module / exports，不碰全局；导出 { ForceGraph3D, THREE }。 */
export function wrap(code, license) {
  const notice = license.trim().split('\n').map(line => `// ${line}`.trimEnd()).join('\n')
  const body = code.replace(/\n?\/\/# sourceMappingURL=[^\n]*\n?$/, '').trim()
  return `${banner}// ${PACKAGE} ${VERSION} 的许可证（MIT）：\n${notice}\n${BUNDLED}window.__ModuleLoader__.load({\n\tid: ${JSON.stringify(OWNER)},\n\tchunk: ${JSON.stringify(CHUNK)},\n\tfactory: (require) => {\n\t\tvar module = { exports: {} };\n\t\tvar exports = module.exports;\n${body}\n\t\treturn { ForceGraph3D: module.exports.ForceGraph3D, THREE: module.exports.THREE };\n\t}\n});\n`
}

async function generate() {
  const pkg = JSON.parse(readFileSync(join(deps, 'package.json'), 'utf8'))
  if (pkg.dependencies?.[PACKAGE] !== VERSION) fail(`scripts/force-graph/package.json pins ${PACKAGE}@${pkg.dependencies?.[PACKAGE]}, not ${VERSION}`)
  if (pkg.dependencies?.three !== THREE_VERSION) fail(`scripts/force-graph/package.json pins three@${pkg.dependencies?.three}, not ${THREE_VERSION}`)
  const work = mkdtempSync(join(tmpdir(), 'qiao-force-graph-'))
  try {
    for (const name of ['package.json', 'package-lock.json', 'entry.mjs']) copyFileSync(join(deps, name), join(work, name))
    // npm ci 按 lockfile 装、核对 integrity；--ignore-scripts：esbuild 的 JS 接口直接用平台包里的二进制，不需要 postinstall。
    execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: work, stdio: 'inherit' })
    const three = JSON.parse(readFileSync(join(work, 'node_modules/three/package.json'), 'utf8')).version
    if (three !== THREE_VERSION) fail(`installed three@${three}, expected ${THREE_VERSION}`)
    const esbuild = await import(pathToFileURL(join(work, 'node_modules/esbuild/lib/main.js')).href)
    const result = await esbuild.build({
      entryPoints: [join(work, 'entry.mjs')],
      absWorkingDir: work,
      bundle: true,
      minify: true,
      format: 'cjs',
      platform: 'browser',
      target: 'es2020',
      legalComments: 'none',
      define: { 'process.env.NODE_ENV': '"production"' },
      write: false,
    })
    const code = result.outputFiles[0].text
    const license = readFileSync(join(work, 'node_modules', PACKAGE, 'LICENSE'), 'utf8')
    if (!code.includes('ForceGraph3D')) fail('bundle does not export ForceGraph3D')
    const text = wrap(code, license)
    writeFileSync(target(), text)
    console.log(`wrote ${CHUNK} from ${PACKAGE}@${VERSION} + three@${THREE_VERSION} (${(Buffer.byteLength(text) / 1024 / 1024).toFixed(2)} MB)`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const text = readFileSync(target(), 'utf8')
    if (!text.startsWith(banner)) fail(`${CHUNK} is not from ${PACKAGE}@${VERSION} + three@${THREE_VERSION}; run scripts/sync-force-graph.mjs`)
    console.log(`${CHUNK} is ${PACKAGE}@${VERSION} + three@${THREE_VERSION}`)
  } else {
    await generate()
  }
}
