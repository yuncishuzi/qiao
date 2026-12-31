// 文件预览里的 Markdown 白屏（2026-11-11）：预览那条 h(Markdown, …) 没传 labels，dsh 的 MarkdownText 画代码块 /
// 脚注时直接读 labels.code.copyLabel / copiedLabel / toolbarLabels 和 labels.footnotes，抛 TypeError；预览又没有
// 错误边界，整棵 React 树卸掉，聊天页全白。这里守住：调用点都带 labels、Markdown 自己兜底、预览内容套在边界里。
// 装载方式同 plugin.test.mjs / scripts/bot/bot.test.mjs：new Function 跑 client.js，假的 __ModuleLoader__ 和 React。
// Run with the runtime's Node: "$RT/node" --test scripts/qiao-bot/preview-labels.test.mjs
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLIENT = join(ROOT, 'internal', 'app', 'plugins', 'dsh-qiao-bot', 'client.js')
const SOURCE = readFileSync(CLIENT, 'utf8')

/** dsh MarkdownText 的访问路径（frontend bundle 里 _w → gU → iU / 脚注区）：没有 ?.，labels 缺了就抛。 */
function strictMarkdownText(h) {
  return function MarkdownText({ text, labels }) {
    const parts = [String(text)]
    if (/```/.test(text)) parts.push(h('pre', { key: 'c', title: labels.code.copyLabel, 'data-copied': labels.code.copiedLabel, 'data-toolbar': JSON.stringify(labels.code.toolbarLabels) }))
    if (/\[\^\w+\]/.test(text)) parts.push(h('section', { key: 'f' }, labels.footnotes))
    return h('div', null, ...parts)
  }
}

/** 用给的 react 和 MarkdownText 装载插件，拿 __test。 */
function load(react, MarkdownText) {
  let exported
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === 'react' ? react : name === '@deepseek-ai/dsh-client-ui-primitives' ? { MarkdownText } : {})) } } }
  new Function('window', SOURCE)(window)
  return exported
}

// 不走 React 的替身：元素就是 { type, props }，看得到传了什么。
const stubReact = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.length <= 1 ? children[0] : children } }),
  Component: class { constructor(props) { this.props = props } },
  Fragment: 'Fragment',
  useRef: () => ({ current: null }),
  useSyncExternalStore: (_, read) => read(),
  // 按调用顺序给 useState 预置值（hookPlan），没给的用初值；effect 不跑。
  useState: (init) => [hookAt < hookPlan.length ? hookPlan[hookAt++] : (hookAt++, typeof init === 'function' ? init() : init), () => {}],
  useEffect: () => {},
  useMemo: (make) => make(),
  useCallback: (fn) => fn,
}
let hookPlan = []
let hookAt = 0
/** 用预置的 state 调一次函数组件（同 React 调它时一样传 props），拿回它画出的元素。 */
function renderWith(component, props, plan) {
  hookPlan = plan
  hookAt = 0
  return component(props)
}
/** 元素树里所有满足 match 的元素（按 props.children 往下找，不展开函数组件）。 */
function findAll(node, match, out = []) {
  if (Array.isArray(node)) { for (const child of node) findAll(child, match, out); return out }
  if (!node || typeof node !== 'object' || !('type' in node)) return out
  if (match(node)) out.push(node)
  findAll(node.props?.children, match, out)
  return out
}
const StubMarkdownText = function MarkdownText() { return null }
const client = load(stubReact, StubMarkdownText)
const { Markdown, PreviewBody, PreviewBoundary, MARKDOWN_LABELS_FALLBACK, ExchangeDialog, MemoryDrawer, renderBounded, DICTS } = client.__test
const t = (key, params = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]))
const LABELS = { code: { copyLabel: '复制', copiedLabel: '已复制', toolbarLabels: { codeLabel: '代码', wrapLabel: '换行', unwrapLabel: '不换行' } }, footnotes: '脚注' }

/** 从 start（指着 "("）起取到配对的 ")"，跳过字符串和模板字符串里的括号。 */
function callText(source, start) {
  let depth = 0
  for (let i = start; i < source.length; i++) {
    const c = source[i]
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < source.length && source[i] !== c; i++) if (source[i] === '\\') i++
      continue
    }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return source.slice(start, i + 1)
  }
  throw new Error(`unbalanced call at ${start}`)
}
/** h(<component>, { … }) 的第一个 props 对象（顶层那一层的文字，里头嵌套的对象折掉）。 */
function topLevelProps(call) {
  const open = call.indexOf('{')
  assert.ok(open > 0, `no props object in ${call.slice(0, 80)}`)
  let depth = 0
  let out = ''
  for (let i = open; i < call.length; i++) {
    const c = call[i]
    if (c === '"' || c === "'" || c === '`') {
      const from = i
      for (i++; i < call.length && call[i] !== c; i++) if (call[i] === '\\') i++
      if (depth === 1) out += call.slice(from, i + 1)
      continue
    }
    if (c === '{' || c === '(' || c === '[') depth++
    else if (c === '}' || c === ')' || c === ']') { if (--depth === 0) return out }
    else if (depth === 1) out += c
  }
  throw new Error('unbalanced props')
}
const lineOf = (index) => SOURCE.slice(0, index).split('\n').length

for (const component of ['Markdown', 'primitives.MarkdownText']) {
  test(`every h(${component}, …) in client.js passes labels`, () => {
    const pattern = new RegExp(`\\bh\\(${component.replace('.', '\\.')}\\s*,`, 'g')
    const sites = [...SOURCE.matchAll(pattern)]
    // 防止正则悄悄什么都没扫到：现在 Markdown 有十来处，MarkdownText 只在 Markdown 里一处。
    assert.ok(sites.length >= (component === 'Markdown' ? 9 : 1), `only ${sites.length} sites of h(${component}`)
    const missing = sites.filter((match) => !/(^|[\s,{])labels\s*(:|,|$)/.test(topLevelProps(callText(SOURCE, match.index + 1))))
    assert.deepEqual(missing.map((match) => `client.js:${lineOf(match.index)}`), [], `h(${component}, …) without labels`)
  })
}

test('Markdown fills in labels when a caller forgets them, all four fields strings', () => {
  for (const props of [{ text: '```\nx\n```' }, { text: 'a', labels: undefined }, { text: 'a', labels: null }]) {
    const element = Markdown(props)
    assert.equal(element.type, StubMarkdownText)
    const { labels } = element.props
    for (const value of [labels.code.copyLabel, labels.code.copiedLabel, labels.footnotes]) assert.equal(typeof value, 'string')
    assert.equal(typeof labels.code.toolbarLabels, 'object')
    for (const key of ['codeLabel', 'wrapLabel', 'unwrapLabel']) assert.equal(typeof labels.code.toolbarLabels[key], 'string', key)
  }
  assert.equal(Markdown({ text: 'a' }).props.labels, MARKDOWN_LABELS_FALLBACK, 'before apply the built-in copy is used')
  assert.equal(Markdown({ text: 'a', labels: LABELS }).props.labels, LABELS, 'given labels pass through untouched')
})

test('apply points the fallback at the host chat copy (env.markdownLabels)', () => {
  assert.match(SOURCE, /\n\t\t\tdefaultMarkdownLabels = \(\) => env\.markdownLabels\(\);\n/)
})

test('PreviewBoundary shows preview.failed instead of the broken content, and warns', () => {
  assert.equal(typeof PreviewBoundary, 'function')
  const error = new TypeError("Cannot read properties of undefined (reading 'code')")
  assert.deepEqual(PreviewBoundary.getDerivedStateFromError(error), { error })
  const children = { type: 'child' }
  const boundary = new PreviewBoundary({ t, children })
  assert.deepEqual(boundary.state, { error: null })
  assert.equal(boundary.render(), children, 'no error: children as they are')
  boundary.state = PreviewBoundary.getDerivedStateFromError(error)
  const shown = boundary.render()
  assert.equal(shown.type, 'div')
  assert.equal(shown.props.className, 'qbt-preview-status')
  assert.equal(shown.props.children, t('preview.failed', { error: error.message }))
  boundary.state = PreviewBoundary.getDerivedStateFromError('plain')
  assert.equal(boundary.render().props.children, t('preview.failed', { error: 'plain' }))
  const warned = []
  const warn = console.warn
  console.warn = (...args) => warned.push(args)
  try { boundary.componentDidCatch(error) } finally { console.warn = warn }
  assert.equal(warned.length, 1)
  assert.equal(warned[0][1], error)
})

test('FilePreview wraps the whole body (every kind) in PreviewBoundary, keyed per file', () => {
  const start = SOURCE.indexOf('function FilePreview(')
  const end = SOURCE.indexOf('\n\t\t}\n', start)
  const preview = SOURCE.slice(start, end)
  assert.match(preview, /const content = h\(PreviewBody, \{ t, env, file, href, kind, state, name \}\);/)
  assert.match(preview, /const body = PreviewBoundary \? h\(PreviewBoundary, \{ t, key: `\$\{kind\}:\$\{href\}` \}, content\) : content;/)
  assert.match(preview, /h\("div", \{ className: "qbt-preview-body", "data-kind": kind \}, body\)/)
  assert.doesNotMatch(preview, /h\(Markdown\b|h\(DshDocument\b/, 'content is drawn in PreviewBody, inside the boundary')
  // 换文件就换 key，边界重来；电脑上的预览从 PresentedFiles 一路把 env 带到面板。
  assert.match(SOURCE, /h\(PresentedFiles, \{ t, env, files: row\.item\.files/)
  assert.match(SOURCE, /h\(PresentedFileCard, \{ t, env, key: file\.path, file, device \}\)/)
  assert.match(SOURCE, /h\(FilePreview, \{ t, env, file, href, pdfHref, kind, local,/)
})

test('PreviewBody markdown branch hands env.markdownLabels() to Markdown', () => {
  const state = { status: 'ready', text: '# 标题\n\n```js\n1\n```\n' }
  const doc = PreviewBody({ t, env: { markdownLabels: () => LABELS }, file: { name: 'a.md' }, href: 'f/a.md', kind: 'markdown', state, name: 'a.md' })
  assert.equal(doc.props.className, 'qbt-preview-doc')
  assert.equal(doc.props.children.type, Markdown)
  assert.equal(doc.props.children.props.labels, LABELS)
  assert.equal(doc.props.children.props.text, state.text)
  // 没有 env（不该发生）也不会把 undefined 一路交给 MarkdownText。
  const bare = PreviewBody({ t, file: { name: 'a.md' }, href: 'f/a.md', kind: 'markdown', state, name: 'a.md' })
  assert.equal(Markdown(bare.props.children.props).props.labels, MARKDOWN_LABELS_FALLBACK)
  // 其它几种照旧。
  const other = (kind, extra = {}) => PreviewBody({ t, env: {}, file: { name: 'x' }, href: 'f/x', kind, state: { status: 'ready', text: 'x', data: new Uint8Array(0) }, name: 'x', ...extra })
  assert.equal(other('text').type, 'pre')
  assert.equal(other('html').type, 'iframe')
  assert.equal(other('image').type, 'img')
  assert.equal(other('pdf').props.className, 'qbt-preview-dsh')
  assert.equal(other('office').props.children.props.kind, 'pdf')
  assert.equal(other('excel').props.children.props.kind, 'excel')
  assert.equal(PreviewBody({ t, kind: 'markdown', state: { status: 'loading' } }).props.children, t('preview.loading'))
  assert.equal(PreviewBody({ t, kind: 'markdown', state: { status: 'failed', error: 'e' } }).props.children, t('preview.failed', { error: 'e' }))
})

// 真 React 18（手机页的依赖 mobile/web/node_modules，装了才跑）：按 dsh 的访问路径画一份带代码块和脚注的 md。
const reactDir = join(ROOT, 'mobile', 'web', 'node_modules')
const haveReact = existsSync(join(reactDir, 'react-dom', 'server.js'))
test('with real React, the markdown preview renders a code block and footnote', { skip: haveReact ? false : 'mobile/web/node_modules has no react' }, () => {
  const require = createRequire(join(reactDir, 'x.js'))
  const react = require('react')
  const server = require('react-dom/server')
  const strict = strictMarkdownText(react.createElement)
  const real = load(react, strict).__test
  const text = '# 标题\n\n```js\nconsole.log(1)\n```\n\n脚注[^a]\n\n[^a]: 说明\n'
  // 不给 labels 的 MarkdownText 就是会抛（修之前预览那条就是这样）。
  assert.throws(() => server.renderToString(react.createElement(strict, { text })), /reading 'code'/)
  const html = server.renderToString(react.createElement(real.PreviewBody, { t, env: { markdownLabels: () => LABELS }, file: { name: 'a.md' }, href: 'f/a.md', kind: 'markdown', state: { status: 'ready', text }, name: 'a.md' }))
  assert.match(html, /title="复制"/)
  assert.match(html, /脚注<\/section>/)
  // 调用方漏了 labels 也画得出来（兜底）。
  const bare = server.renderToString(react.createElement(real.Markdown, { text }))
  assert.match(bare, /title="Copy"/)
})

// —— 交换记录、记忆抽屉也套 PreviewBoundary（同样画 Markdown，出错同样会卸掉整棵树）——

const team = (actions = {}) => ({ roster: { getSnapshot: () => ({ readOnly: null, byId: { a: { name: '小巧' }, b: { name: '若溪' } } }), subscribe: () => () => {} }, actions })
const memEnv = { team: team(), markdownLabels: () => LABELS }
const isBoundary = (node) => node.type === PreviewBoundary
const isMarkdown = (node) => node.type === Markdown

test('ExchangeDialog draws its entries inside PreviewBoundary, keyed by the pair', () => {
  const entries = [{ id: 1, from: 'a', to: 'b', time: 1, text: '```\nx\n```' }, { id: 2, from: 'b', to: 'a', time: 2, text: '好' }]
  const dialog = renderWith(ExchangeDialog, { t, env: memEnv, a: 'a', b: 'b', onClose() {} }, [entries])
  const boundaries = findAll(dialog, isBoundary)
  assert.equal(boundaries.length, 1)
  const [boundary] = boundaries
  assert.equal(boundary.props.failedText, t('exchange.renderFailed'))
  assert.equal(boundary.props.key, 'a\u0003b\u0003')
  assert.equal(findAll(boundary.props.children, isMarkdown).length, 2, 'every Markdown is inside the boundary')
  assert.equal(findAll(dialog, isMarkdown).length, 2, 'and none outside it')
  // 换人 / 换焦点，key 就变，边界重建。
  const other = findAll(renderWith(ExchangeDialog, { t, env: memEnv, a: 'a', b: 'c', focus: 'x', onClose() {} }, [entries]), isBoundary)[0]
  assert.equal(other.props.key, 'a\u0003c\u0003x')
  // 还在读、没有内容时没东西可画，不套。
  assert.equal(findAll(renderWith(ExchangeDialog, { t, env: memEnv, a: 'a', b: 'b', onClose() {} }, [null]), isBoundary).length, 0)
})

test('MemoryDrawer draws the summary inside PreviewBoundary, keyed by memory and text', () => {
  const view = { summary: { text: '## 摘要\n\n```\nx\n```' }, entries: [{ scope: 'own', topic: '', text: '喜欢简洁' }] }
  const props = { t, env: memEnv, id: 'bot-1', name: '小巧', onClose() {} }
  const drawer = renderWith(MemoryDrawer, props, [view, null, 'own', null])
  const boundaries = findAll(drawer, isBoundary)
  assert.equal(boundaries.length, 1)
  assert.equal(boundaries[0].props.failedText, t('memory.renderFailed'))
  assert.equal(findAll(boundaries[0].props.children, isMarkdown).length, 1)
  assert.equal(boundaries[0].props.key, `bot-1\u0003${view.summary.text}`)
  assert.equal(findAll(drawer, isMarkdown).length, 1, 'no Markdown outside a boundary')
  // 换一份记忆（别的助手 / 群），key 跟着变。
  const other = findAll(renderWith(MemoryDrawer, { ...props, id: 'bot-2' }, [view, null, 'own', null]), isBoundary)
  assert.deepEqual(other.map((boundary) => boundary.props.key), [`bot-2\u0003${view.summary.text}`])
})

test('the new copy exists in zh and en, without internal names', () => {
  for (const key of ['exchange.renderFailed', 'memory.renderFailed']) {
    for (const lang of ['zh', 'en']) assert.equal(typeof DICTS[lang][key], 'string', `${lang} ${key}`)
    assert.doesNotMatch(DICTS.en[key], /dsh|harness|qbt|qiao-bot/i)
  }
})

test('PreviewBoundary with failedText shows that text, not preview.failed', () => {
  const boundary = new PreviewBoundary({ t, failedText: t('exchange.renderFailed'), children: 'x' })
  boundary.state = PreviewBoundary.getDerivedStateFromError(new Error('boom'))
  const shown = boundary.render()
  assert.equal(shown.props.children, t('exchange.renderFailed'))
  assert.notEqual(shown.props.children, t('preview.failed', { error: 'boom' }))
  assert.equal(shown.props.role, 'alert')
})

test('PreviewBoundary without failedText still shows preview.failed (the file preview is unchanged)', () => {
  const boundary = new PreviewBoundary({ t, children: 'x' })
  boundary.state = PreviewBoundary.getDerivedStateFromError(new Error('boom'))
  const shown = boundary.render()
  assert.equal(shown.type, 'div')
  assert.equal(shown.props.className, 'qbt-preview-status')
  assert.equal(shown.props.children, t('preview.failed', { error: 'boom' }))
})

test('in the error state PreviewBoundary never touches its children, and stays put', () => {
  let touched = 0
  const props = { t, failedText: t('memory.renderFailed') }
  Object.defineProperty(props, 'children', { enumerable: true, get() { touched++; throw new Error('children rendered again') } })
  const boundary = new PreviewBoundary(props)
  const error = new Error('boom')
  boundary.state = PreviewBoundary.getDerivedStateFromError(error)
  const first = boundary.render()
  const again = boundary.render()
  assert.equal(touched, 0, 'children were not read')
  assert.deepEqual(first, again)
  assert.deepEqual(PreviewBoundary.getDerivedStateFromError(error), boundary.state, 'the derived state is the same every time')
  // 不传 failedText 的那条也一样。
  const plain = { t }
  Object.defineProperty(plain, 'children', { get() { touched++; throw new Error('children rendered again') } })
  const preview = new PreviewBoundary(plain)
  preview.state = PreviewBoundary.getDerivedStateFromError(error)
  preview.render()
  assert.equal(touched, 0)
})

test('a boundary built again (new key) starts clean and renders its children', () => {
  const broken = new PreviewBoundary({ t, failedText: 'x', children: 'old' })
  broken.state = PreviewBoundary.getDerivedStateFromError(new Error('boom'))
  const rebuilt = new PreviewBoundary({ t, failedText: 'x', children: 'new' })
  assert.deepEqual(rebuilt.state, { error: null })
  assert.equal(rebuilt.render(), 'new')
  // renderBounded 把 key 交给 React（换 key = React 换一个边界实例）。
  const element = renderBounded(t, 'k2', 'x', 'content')
  assert.equal(element.type, PreviewBoundary)
  assert.equal(element.props.key, 'k2')
  assert.equal(element.props.children, 'content')
})
