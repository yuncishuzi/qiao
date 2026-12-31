# 批量取内容、翻页

> sidebar-browser 的补充：要成批取列表、表格、搜索结果、商品、评论，或者翻页取多页时读。

列表、搜索结果、表格、商品、评论这类一条一条的内容，用 `browser_tab_extract` 按 CSS 选择器取，比 observe 后自己数省事：

```text
browser_tab_extract({ list: ".result-item", fields: { 标题: "h3", 链接: "a@href", 时间: ".date", 标签: ".tag *" } })
```

- `list` 是每一行的选择器；`fields` 是列名 → 行里的选择器：`"h3"` 取文字，`"a@href"` 取属性（网址会补全），`"@data-id"` 取行自己的属性，
  `""` 取整行文字，末尾加 ` *` 取所有匹配（用 | 连起来）。不给 `fields` 就每行一列 text；不给 `list` 就把整页当一行。
- 不知道选择器：先 observe 或截图看页面，按看到的结构猜一个；取回来是空列或 0 行就换一个再试，别硬编内容。
- 只读：它不执行脚本、不点、不发请求，密码框的值不读。跨域 iframe、shadow DOM 里的读不到，那部分用 observe。

翻页取多页，在一次 `browser_tab_run` 里排几轮，按文字点「下一页」（翻页后引用号会变，按文字点不受影响），每轮的结果在那一步里：

```text
browser_tab_run({ maxChars: 2000, steps: [
  { op: "extract", list: ".result-item", fields: { 标题: "h3", 链接: "a@href" } },
  { op: "click", text: "下一页" }, { op: "wait", timeoutMs: 1500 },
  { op: "extract", list: ".result-item", fields: { 标题: "h3", 链接: "a@href" } },
  { op: "click", text: "下一页" }, { op: "wait", timeoutMs: 1500 },
  { op: "extract", list: ".result-item", fields: { 标题: "h3", 链接: "a@href" } }
] })
```

- `wait` 只给 `timeoutMs` 是停一会儿（最多 10 秒）；知道翻页后会出现什么字（如「第 2 页」）就用 `text` 等它，更稳。
- 往下滚动加载更多的页面：`{ op: "scroll", direction: "bottom" }` → `{ op: "wait", timeoutMs: 1500 }` → extract，几轮后去重。
- 每次最多 30 步。`maxChars` 管的是最后读页面那段，取内容时调小，省得重复。
- 点「下一页」点不到（没有了、按钮变灰）就是到底了，停下汇总。
