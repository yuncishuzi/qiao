// 任务标题去 Markdown（2026-12-03 手机截图：任务面板上「# 怎样读懂一次 Age」「## 调试剧本：全流程演」）：
// 宿主 qiao/board.js 起标题时（模型的回答、定时任务的标题）去一遍；Bot 页面 client.js 显示时（任务板、手机任务面板、
// 手机任务胶囊、那几行通知）也去一遍，两边同一个写法。
// Run with the runtime's Node: "$RT/node" --test scripts/qiao-bot/plain-title.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { TITLE_MAX, plainTitle, titleFrom } from '../../internal/app/plugins/qiao-bot/qiao/board.js'

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), '../../internal/app/plugins/dsh-qiao-bot/client.js')

/** Bot 页面的 client，React 换成替身（只要 __test 里的纯函数）。 */
function loadClient() {
  let exported
  const react = { createElement: () => null, useState: (v) => [v, () => {}], useRef: (v) => ({ current: v }), useEffect() {}, useLayoutEffect() {}, useMemo: (f) => f(), useCallback: (f) => f, useSyncExternalStore: (_, r) => r() }
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === 'react' ? react : {})) } } }
  new Function('window', readFileSync(CLIENT, 'utf8'))(window)
  return exported
}
const client = loadClient()

const CASES = [
  ['# 怎样读懂一次 Agent 调试', '怎样读懂一次 Agent 调试'],
  ['## 调试剧本：全流程演示\n\n先看日志', '调试剧本：全流程演示 先看日志'],
  ['- 整理报价\n- 发给李总', '整理报价 发给李总'],
  ['1. 第一步 2) 不是行首的不动', '第一步 2) 不是行首的不动'],
  ['> 引用的一句', '引用的一句'],
  ['把 **周报** 发给 _小满_，用 `report.md`', '把 周报 发给 小满，用 report.md'],
  ['看 [这份文档](https://x.example/a.md) 再说', '看 这份文档 再说'],
  ['  多个   空格\t和\n换行  ', '多个 空格 和 换行'],
  ['C# 和 #3 号任务', 'C# 和 #3 号任务'],
  // 词中间、数字里单个的 _ * ~ 不动；只去成对的强调 / 代码记号；序号只认一两位（年份不算）
  ['改 user_id 字段', '改 user_id 字段'],
  ['看 __init__.py', '看 __init__.py'],
  ['3*4=12 对不对', '3*4=12 对不对'],
  ['整理 ~/Downloads 里的文件', '整理 ~/Downloads 里的文件'],
  ['2024. 年度总结', '2024. 年度总结'],
  ['12) 第十二项', '第十二项'],
  ['把 *斜体* 和 __粗体__ 和 ~~删掉~~ 去掉', '把 斜体 和 粗体 和 删掉 去掉'],
  ['跑 `npm test` 看看', '跑 npm test 看看'],
  ['', ''],
]

test('宿主 plainTitle：行首的标题 / 列表 / 引用记号、强调和代码记号、链接地址都去掉，中英文、行中的 # 不动', () => {
  for (const [input, expected] of CASES) assert.equal(plainTitle(input), expected, JSON.stringify(input))
})

test('Bot 页面的 plainTitle 和宿主的一样；手机外壳从 kit（exports.mobile）拿同一个', () => {
  for (const [input, expected] of CASES) assert.equal(client.__test.plainTitle(input), expected, JSON.stringify(input))
  assert.equal(client.mobile.plainTitle, client.__test.plainTitle)
})

test('两份 plainTitle 写法一样（去掉缩进、引号、分号后逐字相同）', () => {
  const norm = (code) => code.replace(/\s+/g, '').replace(/;/g, '').replace(/"/g, "'")
  const host = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../internal/app/plugins/qiao-bot/qiao/board.js'), 'utf8')
  const page = readFileSync(CLIENT, 'utf8')
  const body = (code) => norm(/function plainTitle\(text\) \{([\s\S]*?)\n\s*\}\n/.exec(code)[1])
  assert.equal(body(page), body(host))
})

test('起标题：模型回了带 Markdown 的标题也是干净的一行，照旧去引号和「标题：」、不超过 TITLE_MAX', () => {
  assert.equal(titleFrom('# 供应商报价对比'), '供应商报价对比')
  assert.equal(titleFrom('标题：**整理周报**'), '整理周报')
  assert.equal(titleFrom('## 「调试剧本：全流程演示」'), '调试剧本：全流程演示')
  assert.ok([...titleFrom(`# ${'很长的标题'.repeat(10)}`)].length <= TITLE_MAX)
})
