#!/usr/bin/env node
// 把 dsh 文档预览插件（@deepseek-ai/dsh-client-ui-sidebar-documentpreview）里真正干活的渲染器
// 复制成 dsh-qiao-bot 自己的分包，Bot 页的预览面板拿它们显示助手交来的文件：
//   client.pdf.js      PdfBody（PDF.js，worker 已内联）原样，只把分包归属改成 dsh-qiao-bot
//   client.excel.js    ExcelBody（表格）原样，同上
//   client.preview.js  主包里 PdfBody 要的缩放外框（ZoomViewport、zoomSurfaceClass）和 PDF、表格两套中英文案：
//                      用 acorn 读主包，取出这几样和它们（递归）用到的顶层声明，连同只碰这些声明的样式注入，按原顺序原样拼起来
// dsh 的分包只许它自己的插件 require.async，Qiao 插件取不到，所以复制一份（MIT，PDF.js 是 Apache-2.0，许可证注释随文件保留）。
// 0.2.2 起 dsh 的 lib/*.js 是压缩过的（没有 //#region，注册头是一行），所以按语法树找，不按文本段落找；
// 文案按 dsh 源码（src/client/*/locales.ts）里的命名空间找，并逐条核对内容，不认压缩后的变量名。
// dsh 升级后跑一次：
//   ./vendor/dsh/node scripts/sync-dsh-preview.mjs          重新生成
//   ./vendor/dsh/node scripts/sync-dsh-preview.mjs --check  只检查是不是最新（scripts/bot/preview-chunks.test.mjs 也查）
// 测别的版本：QIAO_RT=vendor/dsh-<版本> 同上。
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
export const SOURCE_PACKAGE = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview'
export const OWNER = 'dsh-qiao-bot'
// 运行时目录同 dsh-compat：QIAO_RT、DSH_VENDOR_DIR，都没有就是 vendor/dsh。
const runtimeDir = (root) => process.env.QIAO_RT || process.env.DSH_VENDOR_DIR || join(root, 'vendor/dsh')
export const sourceDir = (root = repo) => join(runtimeDir(root), 'node_modules', SOURCE_PACKAGE)
export const targetDir = (root = repo) => join(root, 'internal/app/plugins', OWNER)
/** dsh 运行时自带的 acorn（不另装依赖）。 */
export const acornFor = (root = repo) => createRequire(join(sourceDir(root), 'package.json'))('acorn')

/** client.preview.js 导出的主包声明（按名字找：dsh 打包时保留了顶层名字）。 */
const PREVIEW_ROOTS = ['ZoomViewport', 'zoomSurfaceClass']
/** 两套文案在 dsh 源码里的文件：从它的 LocaleNamespaceMap 读出命名空间，再到主包里找这个命名空间注册的中英文两份。 */
export const LOCALE_SOURCES = { pdfLocales: 'src/client/pdf/locales.ts', excelLocales: 'src/client/excel/locales.ts' }
const LANGS = ['zh', 'en']
/** 这些由外壳自己给，主包里的同名声明不抄。 */
const WRAPPER_NAMES = new Set(['module', 'exports'])
const SOURCE_MAP = /\n?\/\/# sourceMappingURL=[^\n]*\n?$/

const fail = (message) => {
  throw new Error(`sync-dsh-preview: ${message}`)
}
const banner = version => `// 由 scripts/sync-dsh-preview.mjs 从 ${SOURCE_PACKAGE}@${version} 生成，不要手改；dsh 升级后重新生成。\n`
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** 分包的注册头（一行，dsh 0.2.2 的压缩格式）。 */
export const loaderHeader = (id, chunk) => `window.__ModuleLoader__.load({id:\`${id}\`,chunk:\`${chunk}\`,factory:`

/** 把 dsh 的一个分包改成 dsh-qiao-bot 的：只换注册时的 id，去掉 source map 那行。 */
export function rehome(text, chunk, version) {
  const pattern = new RegExp(`window\\.__ModuleLoader__\\.load\\(\\{id:([\`"])${escape(SOURCE_PACKAGE)}\\1,chunk:([\`"])${escape(chunk)}\\2,factory:`, 'g')
  const found = [...text.matchAll(pattern)]
  if (found.length !== 1) fail(`${chunk}: expected one loader header for ${SOURCE_PACKAGE}, found ${found.length}`)
  const { index, 0: header } = found[0]
  return banner(version) + text.slice(0, index) + loaderHeader(OWNER, chunk) + text.slice(index + header.length).replace(SOURCE_MAP, '\n')
}

// ── 作用域：一条顶层语句用到了哪些外面的名字 ─────────────────────────────

function bindingNames(pattern, out = []) {
  if (pattern === null) return out
  if (pattern.type === 'Identifier') out.push(pattern.name)
  else if (pattern.type === 'ObjectPattern') for (const prop of pattern.properties) bindingNames(prop.type === 'RestElement' ? prop.argument : prop.value, out)
  else if (pattern.type === 'ArrayPattern') for (const element of pattern.elements) bindingNames(element, out)
  else if (pattern.type === 'RestElement') bindingNames(pattern.argument, out)
  else if (pattern.type === 'AssignmentPattern') bindingNames(pattern.left, out)
  return out
}

/** 一串语句在自己这层块里声明的名字（let / const / class / function）。 */
function lexicalNames(statements) {
  const out = []
  for (const s of statements) {
    if (s.type === 'VariableDeclaration' && s.kind !== 'var') for (const d of s.declarations) bindingNames(d.id, out)
    else if ((s.type === 'ClassDeclaration' || s.type === 'FunctionDeclaration') && s.id) out.push(s.id.name)
  }
  return out
}

const isNode = value => value !== null && typeof value === 'object' && typeof value.type === 'string'
const isFunction = n => n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression'
function children(n) {
  const out = []
  for (const key of Object.keys(n)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue
    const value = n[key]
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) out.push(item)
    } else if (isNode(value)) out.push(value)
  }
  return out
}

/** 一个函数里（不进内层函数）的 var 名字。 */
function varNames(node, out = []) {
  if (node.type === 'VariableDeclaration' && node.kind === 'var') for (const d of node.declarations) bindingNames(d.id, out)
  for (const child of children(node)) if (!isFunction(child)) varNames(child, out)
  return out
}

class Scope {
  constructor(parent, names = []) {
    this.parent = parent
    this.names = new Set(names)
  }
  has(name) {
    return this.names.has(name) || (this.parent !== null && this.parent.has(name))
  }
}

/** 一个节点里引用、但不是在它里面声明的名字。 */
export function freeNames(node) {
  const free = new Set()
  // 声明里的模式：名字是绑定，默认值和计算出来的键是引用。
  const pattern = (p, scope) => {
    if (p === null || p.type === 'Identifier') return
    if (p.type === 'ObjectPattern') {
      for (const prop of p.properties) {
        if (prop.type === 'RestElement') pattern(prop.argument, scope)
        else {
          if (prop.computed) visit(prop.key, scope)
          pattern(prop.value, scope)
        }
      }
    } else if (p.type === 'ArrayPattern') for (const element of p.elements) pattern(element, scope)
    else if (p.type === 'RestElement') pattern(p.argument, scope)
    else if (p.type === 'AssignmentPattern') {
      pattern(p.left, scope)
      visit(p.right, scope)
    } else visit(p, scope)
  }
  const fn = (n, scope) => {
    const names = ['arguments', ...n.params.flatMap(p => bindingNames(p))]
    if (n.type === 'FunctionExpression' && n.id) names.push(n.id.name)
    if (n.body.type === 'BlockStatement') names.push(...varNames(n.body), ...lexicalNames(n.body.body))
    const inner = new Scope(scope, names)
    for (const p of n.params) pattern(p, inner)
    if (n.body.type === 'BlockStatement') for (const s of n.body.body) visit(s, inner)
    else visit(n.body, inner)
  }
  const visit = (n, scope) => {
    switch (n.type) {
      case 'Identifier':
        if (!scope.has(n.name)) free.add(n.name)
        return
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return fn(n, scope)
      case 'ClassDeclaration':
      case 'ClassExpression':
        if (n.superClass) visit(n.superClass, scope)
        return visit(n.body, new Scope(scope, n.id ? [n.id.name] : []))
      case 'BlockStatement':
      case 'StaticBlock': {
        const inner = new Scope(scope, lexicalNames(n.body))
        for (const s of n.body) visit(s, inner)
        return
      }
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement': {
        const head = n.type === 'ForStatement' ? n.init : n.left
        const inner = new Scope(scope, head?.type === 'VariableDeclaration' && head.kind !== 'var' ? lexicalNames([head]) : [])
        for (const child of children(n)) visit(child, inner)
        return
      }
      case 'SwitchStatement': {
        visit(n.discriminant, scope)
        const inner = new Scope(scope, lexicalNames(n.cases.flatMap(c => c.consequent)))
        for (const c of n.cases) for (const child of children(c)) visit(child, inner)
        return
      }
      case 'CatchClause': {
        const inner = new Scope(scope, n.param ? bindingNames(n.param) : [])
        if (n.param) pattern(n.param, inner)
        return visit(n.body, inner)
      }
      case 'VariableDeclaration':
        for (const d of n.declarations) {
          pattern(d.id, scope)
          if (d.init) visit(d.init, scope)
        }
        return
      case 'MemberExpression':
        visit(n.object, scope)
        if (n.computed) visit(n.property, scope)
        return
      case 'Property':
      case 'MethodDefinition':
      case 'PropertyDefinition':
        if (n.computed) visit(n.key, scope)
        if (n.value) visit(n.value, scope)
        return
      case 'LabeledStatement':
        return visit(n.body, scope)
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'MetaProperty':
      case 'PrivateIdentifier':
        return
      default:
        for (const child of children(n)) visit(child, scope)
    }
  }
  // 顶层函数 / 类自己的名字不算在它里面声明的（自己引用自己就算用到了自己，无妨）。
  visit(node, new Scope(null))
  return free
}

/** 顶层语句声明的名字。 */
function declared(statement) {
  if (statement.type === 'FunctionDeclaration' || statement.type === 'ClassDeclaration') return [statement.id.name]
  if (statement.type === 'VariableDeclaration') return statement.declarations.flatMap(d => bindingNames(d.id))
  return []
}

/** 字符串字面量或不带插值的模板串的值；别的返回 undefined。 */
function constant(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked
  return undefined
}
const keyName = prop => prop.computed ? undefined : prop.key.type === 'Identifier' ? prop.key.name : constant(prop.key)

/** 一个对象字面量的样子：自己写的键值（都得是字符串）、展开了几处。 */
function dictionaryShape(object, what) {
  if (object?.type !== 'ObjectExpression') fail(`${what} is not an object literal`)
  const entries = {}
  let spreads = 0
  for (const prop of object.properties) {
    if (prop.type === 'SpreadElement') {
      spreads++
      continue
    }
    const key = keyName(prop)
    const value = constant(prop.value)
    if (key === undefined || value === undefined) fail(`${what} has an entry that is not a plain string`)
    entries[key] = value
  }
  return { entries, spreads }
}

/** dsh 源码里一个文案文件的命名空间，和 zh、en 两份的样子。 */
function sourceLocales(text, file, acorn) {
  if (typeof text !== 'string') fail(`no source for ${file}`)
  const map = text.match(/interface LocaleNamespaceMap\s*\{([^}]*)\}/)
  if (!map) fail(`${file} declares no LocaleNamespaceMap`)
  const body = map[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  const namespaces = [...body.matchAll(/([A-Za-z_$][\w$]*)\s*\??:/g)].map(m => m[1])
  if (namespaces.length !== 1) fail(`${file} should declare one locale namespace, found ${namespaces.length}`)
  const shapes = {}
  for (const lang of LANGS) {
    const at = text.match(new RegExp(`^export const ${lang} = \\{`, 'm'))
    if (!at) fail(`${file} has no "export const ${lang} = {"`)
    shapes[lang] = dictionaryShape(acorn.parseExpressionAt(text, at.index + at[0].length - 1, { ecmaVersion: 'latest' }), `${file} ${lang}`)
  }
  return { namespace: namespaces[0], shapes }
}

/** 主包的 factory：唯一一处注册 SOURCE_PACKAGE 主包（不带 chunk）的 __ModuleLoader__.load。 */
function mainFactory(ast) {
  const found = []
  for (const statement of ast.body) {
    const call = statement.type === 'ExpressionStatement' ? statement.expression : null
    if (call?.type !== 'CallExpression' || call.callee.type !== 'MemberExpression' || call.callee.property.name !== 'load') continue
    const options = call.arguments[0]
    if (options?.type !== 'ObjectExpression') continue
    const props = Object.fromEntries(options.properties.filter(p => p.type === 'Property').map(p => [keyName(p), p.value]))
    if (constant(props.id) === SOURCE_PACKAGE && !props.chunk) found.push(props.factory)
  }
  if (found.length !== 1) fail(`client.js: expected one loader call for ${SOURCE_PACKAGE}, found ${found.length}`)
  const factory = found[0]
  if (!factory || !isFunction(factory) || factory.body.type !== 'BlockStatement' || factory.params.length !== 1 || factory.params[0].type !== 'Identifier') fail('client.js: the loader factory is not `require => { … }`')
  return factory
}

/** 主包里 `<x>.locale.register("<namespace>", { zh: A, en: B, … })` 注册的 zh、en 两份的名字。 */
function registeredLocales(factory, namespace) {
  const found = []
  const walk = (n) => {
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed && n.callee.property.name === 'register'
      && n.callee.object.type === 'MemberExpression' && !n.callee.object.computed && n.callee.object.property.name === 'locale'
      && constant(n.arguments[0]) === namespace) found.push(n.arguments[1])
    for (const child of children(n)) walk(child)
  }
  walk(factory.body)
  if (found.length !== 1) fail(`client.js: expected one locale.register("${namespace}"), found ${found.length}`)
  if (found[0]?.type !== 'ObjectExpression') fail(`client.js: locale.register("${namespace}") is not given an object`)
  const names = {}
  for (const lang of LANGS) {
    const prop = found[0].properties.find(p => p.type === 'Property' && keyName(p) === lang)
    if (prop?.value.type !== 'Identifier') fail(`client.js: locale.register("${namespace}") has no ${lang} dictionary by name`)
    names[lang] = prop.value.name
  }
  return names
}

/** 主包里的缩放外框和文案，包成 dsh-qiao-bot 的 client.preview.js。sources：LOCALE_SOURCES 每个文件的源码。 */
export function previewChunk(client, version, sources, acorn) {
  const factory = mainFactory(acorn.parse(client, { ecmaVersion: 'latest', sourceType: 'script' }))
  const statements = factory.body.body
  const owner = new Map()
  statements.forEach((s, index) => {
    for (const name of declared(s)) {
      if (owner.has(name)) fail(`client.js declares ${name} twice at the top`)
      owner.set(name, index)
    }
  })
  const refs = statements.map(s => [...freeNames(s)].filter(name => owner.has(name)))
  const initOf = (name) => {
    const s = statements[owner.get(name)]
    return s.type === 'VariableDeclaration' ? s.declarations.find(d => d.id.type === 'Identifier' && d.id.name === name)?.init : undefined
  }

  for (const name of PREVIEW_ROOTS) if (!owner.has(name)) fail(`client.js lost ${name}`)
  if (statements[owner.get('ZoomViewport')].type !== 'FunctionDeclaration') fail('client.js: ZoomViewport is no longer a function')
  const roots = [...PREVIEW_ROOTS]
  const locales = {}
  for (const [exported, file] of Object.entries(LOCALE_SOURCES)) {
    const { namespace, shapes } = sourceLocales(sources[exported], file, acorn)
    const names = registeredLocales(factory, namespace)
    for (const lang of LANGS) {
      if (!owner.has(names[lang])) fail(`client.js: ${namespace} ${lang} (${names[lang]}) is not a top-level declaration`)
      // 主包里的这份和源码逐条一样，才算找对了。
      const shape = dictionaryShape(initOf(names[lang]), `client.js ${namespace} ${lang}`)
      if (JSON.stringify(shape) !== JSON.stringify(shapes[lang])) fail(`client.js: ${namespace} ${lang} (${names[lang]}) differs from ${file}`)
      roots.push(names[lang])
    }
    locales[exported] = names
  }

  // 根和它们（递归）用到的顶层声明，再加上留下的声明所在模块的副作用语句。打包后一个模块的副作用语句
  // 紧挨在它后面的声明前头，比如 CSS 模块是「const css=…; const tagId=…; if(…){ 插 <style> }; var X_module_css_default={…}」，
  // 类名表用不到前面三句，但没有它们样式就不会进页面。所以留下一条声明时，往前看：不是声明的语句一起留下，
  // 这些语句用到的声明也跳过接着往前看，碰到别的声明为止。
  const keep = new Set()
  const add = (start) => {
    const pending = [...start]
    while (pending.length > 0) {
      const index = pending.pop()
      if (keep.has(index)) continue
      keep.add(index)
      for (const name of refs[index]) {
        if (WRAPPER_NAMES.has(name)) fail(`client.js: ${declared(statements[index]).join(', ') || 'a top-level statement'} uses ${name}`)
        pending.push(owner.get(name))
      }
      if (declared(statements[index]).length === 0) continue
      const effects = []
      const needed = new Set()
      for (let before = index - 1; before >= 0; before--) {
        const names = declared(statements[before])
        // 用到 module / exports 的是外壳自己的开头（Object.defineProperty(exports, …)），不属于哪个模块。
        if (refs[before].some(name => WRAPPER_NAMES.has(name))) break
        if (names.length === 0) {
          effects.push(before)
          for (const name of refs[before]) needed.add(name)
        } else if (!names.some(name => needed.has(name))) break
      }
      pending.push(...effects)
    }
  }
  add(roots.map(name => owner.get(name)))
  // 别处还有碰留下的声明的顶层语句，说明留下的东西还有没带上的副作用，分不开，报错。
  const kept = new Set([...keep].flatMap(index => declared(statements[index])))
  statements.forEach((s, index) => {
    if (keep.has(index) || declared(s).length > 0) return
    const inside = refs[index].filter(name => kept.has(name))
    if (inside.length > 0) fail(`client.js: a top-level statement outside the copy uses ${inside.join(', ')}`)
  })

  const require = factory.params[0].name
  return banner(version) + [
    `${loaderHeader(OWNER, 'client.preview.js')}${require}=>{var module={exports:{}};var exports=module.exports;`,
    ...[...keep].sort((a, b) => a - b).map(index => client.slice(statements[index].start, statements[index].end)),
    ...PREVIEW_ROOTS.map(name => `exports.${name}=${name};`),
    ...Object.entries(locales).map(([exported, names]) => `exports.${exported}={${LANGS.map(lang => `${lang}:${names[lang]}`).join(',')}};`),
    `exports.version=${JSON.stringify(version)};`,
    'return module.exports}});',
    '',
  ].join('\n')
}

/** 三个分包的内容：{ 文件名: 文本 }。 */
export function build(root = repo) {
  const from = sourceDir(root)
  const version = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8')).version
  const read = name => readFileSync(join(from, 'lib', name), 'utf8')
  const sources = Object.fromEntries(Object.entries(LOCALE_SOURCES).map(([exported, file]) => [exported, readFileSync(join(from, file), 'utf8')]))
  return {
    'client.pdf.js': rehome(read('client.pdf.js'), 'client.pdf.js', version),
    'client.excel.js': rehome(read('client.excel.js'), 'client.excel.js', version),
    'client.preview.js': previewChunk(read('client.js'), version, sources, acornFor(root)),
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check')
  const out = targetDir()
  let stale = 0
  for (const [name, text] of Object.entries(build())) {
    const path = join(out, name)
    let current = null
    try {
      current = readFileSync(path, 'utf8')
    } catch {}
    if (current === text) continue
    stale++
    if (check) console.error(`stale: ${path}`)
    else {
      writeFileSync(path, text)
      console.log(`wrote ${path}`)
    }
  }
  if (check && stale > 0) process.exit(1)
  if (!check && stale === 0) console.log('up to date')
}
