# 工作台界面接口（Workbench）

框架在每个 html 最前面插入 `Workbench`，不用自己引用。

## 接口

```js
const wb = await Workbench.connect();
wb.project                                   // { name, folder }：当前项目

// 文件（都在项目文件夹里，路径用 /，不能 .. 出去）
await wb.files.read("board.json")            // 文本
await wb.files.readBytes("a.png")            // Uint8Array
await wb.files.write("board.json", text)     // 也可以传 Uint8Array / Blob，最多 16 MB；没有的文件夹自动建
await wb.files.upload("成片.mp4", file, (done, total) => {})   // 大文件（拖进来的 File）
await wb.files.list("assets/")               // [{ name, dir, size, mtime }]
await wb.files.list("", { recursive: true }) // 往下走，name 是 a/b.png 这样的相对路径（点开头的不进）
await wb.files.mkdir("docs/2026")
await wb.files.rename("a.md", "docs/a.md")   // 改名、移动；目标已有抛 CONFLICT
await wb.files.remove("old.json")            // 文件夹要 { recursive: true }
wb.files.url("assets/a.png")                 // 给 <img> / <video> 用的地址（视频能拖进度条）
const stop = wb.files.watch(["board.json", "assets/"], (changed) => reload())   // 别人改了时回调；以 / 结尾是看整个文件夹
const paths = await wb.files.pick({ to: "inbox" })   // 让用户从工作目录选文件拷进项目（Qiao 弹选择框），回拷进来的路径
await wb.shared.read("settings.json")        // 所有项目共用的文件：有 list/read/readBytes/write/remove/mkdir/rename/watch

// 和 Bot / Agent 协作
const r = await wb.request("tidy", { note })  // 请它做一个清单里声明过的动作 → { sent } / { draft } / { cancelled }
await wb.waitIdle()                           // 等它回完这一轮（发了请求之后用；默认 10 分钟超时，抛 TIMEOUT）
wb.bot / wb.onBot(fn)                         // { busy, turns }：在不在忙、回完了几轮
wb.ask("帮我把这一列排个序")                   // 在输入框里放一句话，用户自己决定发不发
wb.point({ file: "board.json", at: "#card-3", label: "「写周报」这张卡" })  // 在输入框里放一条引用

// 问 AI（用的是用户自己配置的模型）
const answer = await wb.ai.ask("把这段整理成三条要点：…", { images: ["shot.png"], light: true })  // 回文字；images 是项目里的图

// Qiao 画的界面
wb.toast("存好了", { tone: "success" })      // tone：info / success / warning / danger
if (await wb.confirm({ title: "删除这张卡片？", text: "删了找不回", ok: "删除", danger: true })) { … }

// 打开网页
await wb.open("https://example.com")         // 在系统浏览器里打开（沙箱里 <a target=_blank>、window.open 都不管用）
await wb.browse({ url, profile: "小号", create: true })   // 在 Bot 页右栏的浏览器里打开（只在 Bot 页能用，Agent 会话里会报错）
```

## 几条规则

- **自己写的文件不会触发 watch**：回调只在别人（你在聊天里、用户在别处）改了文件时才来，写完不用担心循环。
- **读过的文件写回去会自动防覆盖**：这期间别人改过就抛 `CONFLICT`，重新读最新的再决定；确定要覆盖用 `{ force: true }`。
- **跨项目的设置**（常用标签、默认值）存 `wb.shared`，别存在某个项目里。
- **写 JSON** 用 `JSON.stringify(data, null, 2)`，你读、改都方便。

## 页面工具（清单 `tools`）

给你（Agent）提供工具，在开着的工作台页面里跑，所以能用页面的一切：读写项目文件、Qiao 的 AI、页面里的计算和渲染。

```json
"tools": {
  "add_card": { "description": "往看板加一张卡片，回新卡片的 id", "args": { "title": "string", "column": "string?" } }
}
```

```js
wb.onTool("add_card", async ({ title, column = "todo" }) => {
  // 按看板自己的规则加：生成 id、放进对应的列、写回文件
  return { id };              // 回的值（对象或文字）交给 Agent
});
```

- 注册给 Agent 的名字是 `<工作台 id>_<工具名>`（id 里的 `-` 换成 `_`），比如 `board_add_card`。Bot 只有开了这个工作台才看得到。
- 工作台页面没开着时（用户在看别的会话、在手机上），Qiao 会在后台打开这个会话最近用 `workbench_open` 开过的项目来跑（不分项目的开共用文件夹）；这个会话从没打开过，Agent 会被告知先 `workbench_open`。页面 60 秒内不回算失败。
- 后台打开的页面用户看不到：处理函数里不要等用户点东西（`wb.confirm` 会一直等），只做数据上的事。
- 处理函数抛错，错误文字交给 Agent。
- 名字小写字母开头（小写字母、数字、`_`），`description` 写清楚做什么、什么时候用（最长 300 字），最多 8 个工具、每个最多 8 个参数。

## 选中的内容（`wb.select`）

```js
wb.select({ label: "「写周报」这张卡", file: "board.json", at: "#c1", text: "周五前交" });  // 一项
wb.select([{ label: "第 3 行" }, { label: "第 4 行" }]);                                   // 多项（最多 10 项）
wb.select(null);                                                                            // 没选
```

用户在聊天里发下一句话时，Qiao 把选中的内容附给 Agent（一条折叠的上下文），用户说「这个」「这些」时它知道指什么。页面关了就清掉。`label` 写人看得懂的名字；`text` 是选中的文字（最长 1000 字）。

## 出错怎么判断

所有调用失败都抛 `Error`，带 `error.code`，按它判断，**不要对着报错的中文找字**：

| code | 什么时候 | 怎么办 |
|---|---|---|
| `NOT_FOUND` | 文件还没有（新项目常见） | 用默认数据，或在 `template/` 里放一份初始文件 |
| `CONFLICT` | 写的时候文件在你读了之后被别人改过；改名的目标已有 | 重新读最新的，再让用户决定；确定要覆盖就 `write(path, data, { force: true })` |
| `TOO_LARGE` | 读写超过 16 MB | 大文件用 `upload`、`url` |
| `BAD_REQUEST` | 路径不对（`..`、绝对路径）、参数不对 | 改代码 |
| `AI_UNAVAILABLE` / `AI_FAILED` | 用 AI 时还没有能用的模型、模型没答上来 | 提示用户 |
| `TOO_MANY` | AI 用得太频繁（每分钟最多问 20 次） | 等一会儿 |
| `TIMEOUT` | `waitIdle` 等太久 | 提示用户去聊天里看 |

`CLOSED`（界面过期了）Qiao 会自己重新打开，不用管。

## 不分项目（`"project": false`）

- 打开时不选项目，所有会话、所有 Bot 打开的都是同一个文件夹（在 Qiao 的数据目录里，`workbench_open` 会回它的路径）。`template/` 在第一次打开时拷进去。
- `wb.project.folder` 就是这个文件夹；文件操作照常。没有 `wb.shared`（本来就只有一份），用了会报错。
- 适合：服务器 / 网站监控、数据仪表盘、个人设置、全局待办。一份数据要按客户、按活动分开的，还是分项目。

## 用开源库

先判断要不要：

- **自己写**：清单、看板、表单、计数器、简单表格（几十行数据的增删改）、卡片列表、计时器……几百行以内能写完的都自己写，不引库。界面越少依赖越好改、越不容易坏。
- **用开源库**：电子表格（公式、上千行）、富文本 / Markdown 编辑器、图表、白板 / 画板、PDF 查看、代码编辑器、地图、音视频剪辑这类，自己写不好也写不完的。

用的时候：

1. 选纯前端、成熟、还在维护的；许可证只用 **MIT / Apache-2.0 / BSD / ISC**（GPL、AGPL、没写许可证的不用）。
2. 只放**打包好的成品**（`dist/` 里的 `.js` / `.css` / `.wasm`）到 `ui/vendor/<库名>/`，连同 `LICENSE`。不要把源码仓库、`node_modules` 整个拷进来：一个工作台文件夹最多 500 个文件、50 MB，超了整个工作台载入不了；单个文件最大 16 MB。需要先打包的，在工作台文件夹**外面**建工程（比如系统临时文件夹下的 `qiao-wb-build/<id>`）装依赖、打包，只拷产物。
3. 不要从 CDN 引用（离线时用不了）。
4. 库默认把数据存 localStorage / IndexedDB / cookie 的，在沙箱里会报错：关掉它自己的存储，改成读写项目文件。
5. 做完告诉用户用了哪些库、什么许可证。
6. 要后端服务、数据库、Docker、Python / Node 程序才能跑的项目，用户自己做的工作台跑不了：换纯前端的方案，或跟用户说明。

## 用户指定的组件库（Element Plus、shadcn/ui 这类）

用户点名要某个组件库、或给的参考就是它的样子，就用它，不用 qiao-ui。这两种实测在工作台里能用，明暗也跟着 Qiao 换：

**Element Plus（Vue 3，MIT），不用打包**：从 npm 包里拷这几个文件到 `ui/vendor/`，按顺序引用：

```
vendor/vue/vue.global.prod.js                    （vue 包 dist/，带模板编译器）
vendor/element-plus/index.full.min.js            （element-plus 包 dist/）
vendor/element-plus/index.css
vendor/element-plus/css-vars.css                 （theme-chalk/dark/css-vars.css，深色）
vendor/element-plus/zh-cn.min.js                 （dist/locale/，中文）
```

```js
const app = Vue.createApp({ template: `<el-card>…</el-card>`, setup() { … } });
app.use(ElementPlus, { locale: window.ElementPlusLocaleZhCn }).mount("#app");
```

- 模板写在 JS 的 `template:` 字符串里。直接写在 HTML 里的话，组件标签不能自闭合（`<el-input />` 要写成 `<el-input></el-input>`），不然表格、表单整块排乱。
- 图标要另拷 `@element-plus/icons-vue` 的 `dist/index.iife.min.js`。

**shadcn/ui（React + Tailwind，MIT），要先打包**：它不是一个能直接引用的库，是拷进 React 工程的源码。

1. 先看用户电脑上有没有 Node.js 和 npm（`node -v`、`npm -v`），没有就跟用户说明，换 Element Plus 或 qiao-ui。只能写工作台文件夹、跑不了命令的（Bot 没有命令行时）也一样。
2. 在工作台文件夹外面建 Vite 的 React 工程，装 Tailwind，`npx shadcn@latest init`，`npx shadcn@latest add button card …` 加要用的组件。
3. `vite.config` 里一定写 `base: "./"`：默认的 `/assets/…` 在工作台里找不到。
4. `vite build`，把 `dist/` 里的东西拷到 `ui/`（`dist/index.html` 就是 `ui/index.html`），要用 `Workbench` 照常 `await Workbench.connect()`（框架自动插进页面）。改界面就改工程源码、重新打包、再拷一次；源码别放进工作台文件夹。

**所有组件库都要注意**：

- 深色：Qiao 是深色时框架给 `<html>` 加 `class="dark"`（Tailwind、shadcn/ui、Element Plus 都认它），别用库自己的明暗切换按钮、别跟着系统设置。
- 沙箱里没有 localStorage、sessionStorage、IndexedDB、cookie：库里记主题、记状态的功能（next-themes、VueUse 的 useDark / useStorage 之类）一用就报错，不要用，要记的写进项目文件。
- 不从 CDN 引用，拷进 `ui/vendor/` 或打包进产物。
- 字体、图片跟着产物放进 `ui/`，用相对路径。

## 数据从哪来（监控、仪表盘这类）

界面只能发 HTTP 请求，碰不到本机和服务器的命令行。按情况选：

| 情况 | 做法 | 限制 |
|---|---|---|
| 数据就在项目文件里 | 读写文件、`watch` | 默认的做法 |
| 对方有 HTTP 接口，允许跨域（比如 Netdata、自己写的状态接口） | 页面里 `fetch` 定时取，画图 | 对方不允许跨域时浏览器会拦；接口地址写在项目文件里，别写死在代码里 |
| 要 SSH 上去看、读本机信息，几分钟一次就够 | 跟用户商量：让 Agent 建一个定时任务，定时采集、写进工作台文件夹的 JSON，界面 `watch` 它、画图 | 每次都会跑一轮 Agent，消耗额度，不适合每分钟以内 |
| 要实时、频繁采集 | 要写 `kind.js` 在本机常驻采集 | 会在用户电脑上跑程序，要用户点「信任」才加载；先说明、用户同意再做 |

服务器的账号、密码、密钥现在没有安全的地方放，写进文件 Agent 也读得到：用 SSH 免密（`~/.ssh` 里已配好的）或只读的接口令牌，别让用户把密码写进工作台。

## 数据大了怎么存

页面每次读写都是整个文件（单次最多 16 MB）。几 MB 以内的一个 JSON 没问题；会一直变多的数据要拆开，不然每改一条都重写整个文件、和你同时改容易 `CONFLICT`，你要改数据时也得把大文件整个读进来。

- **按时间或按条目分文件**：流水、记录按月（`ledger/2026-12.json`），页面只读当前看的那份；条目多、各自改的（卡片、客户）一个条目一个文件（`cards/<id>.json`），用 `wb.files.list("cards/")` 列。
- **只追加的用 JSONL**（日志、事件、采样）：一行一条，新的接在后面；超过约 1 MB 换一个文件（`events/2026-12-11.jsonl`）。
- **要汇总的另存一份**（`summary.json`：总数、各月合计）：改了明细顺手更新它，页面打开先读它，不用把所有明细都读一遍。
- **单个文件尽量在 1 MB 以内**；估计会到几万条以上、还要按条件筛选排序的，先跟用户说清楚这类数据量现在不合适，别硬做。
- 在工作台的 SKILL.md 里写清分文件的规则（文件名怎么起、哪份是汇总），Bot / Agent 改数据时照着来。

## qiao-ui（默认的样式和组件）

页面怎么搭、每种情况用哪个零件、哪些样式不要，看 `design.md`（设计系统）；这里只列引用方式和变量。

- **图标**：`<link rel="stylesheet" href="__qiao/qiao-ui/icons.css">`，然后 `<i class="qu-i" data-icon="名字"></i>`，颜色跟文字、大小 1em。名字：close、check、minus、plus、more（⋯）、menu、search、chevron-left / right / up / down、arrow-up / down / right、edit、trash、copy、download、upload、refresh、external、link、folder、file、user、bell、settings、info、warn、ok、error、sparkle、lock、globe、sun、moon、play、list-checks、text、grip（拖动把手）。

用户没指定组件库、UI 风格时一律用它。客户端自带，沙箱页面这样引用：

```html
<link rel="stylesheet" href="__qiao/qiao-ui/tokens.css">
<link rel="stylesheet" href="__qiao/qiao-ui/components.css">
```

- **颜色**：背景 `var(--qu-bg)`，卡片 `var(--qu-surface)`（再浅一层 `var(--qu-surface-2)`），浅底 `var(--qu-fill)`，文字 `var(--qu-fg)`，次要文字 `var(--qu-muted)`，分隔线 `var(--qu-border)`，主题色 `var(--qu-primary)`（上面的字 `var(--qu-on-primary)`），危险 `var(--qu-danger)`。
- **圆角、阴影、字体**：`var(--qu-r-sm|md|lg)`，`var(--qu-shadow-card)`，`var(--qu-font)`、`var(--qu-font-mono)`。
- **按钮**：`<button class="qu-btn" data-variant="primary|secondary|ghost|danger" data-size="sm">`。
- **明暗**：`<html>` 上的 `data-qu-mode` 由框架跟着 Qiao 设好，变量自动换，不用自己处理。
- **React 组件**（界面复杂、想用现成的输入框、弹层、标签页时）：依次引用 `__qiao/qiao-ui/react.production.min.js`、`__qiao/qiao-ui/react-dom.production.min.js`、`__qiao/qiao-ui/qiao-ui.js`（这几个文件之外的没有）。引用后组件在 `window.QiaoUI` 上（`React`、`ReactDOM` 也在全局）。简单界面用上面的 CSS 就够了，不用 React。
