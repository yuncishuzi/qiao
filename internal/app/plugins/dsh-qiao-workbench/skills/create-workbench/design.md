# Qiao 工作台设计系统

工作台是 Qiao 右栏里的工具页，要让用户觉得「这是 Qiao 自带的」，而不是另一个网站。**写界面前通读一遍，照这里的零件拼页面。**

**用户给了参考，以参考为准**：截图、网址、某个产品（「像 Notion 那样」）、一种风格（「深色科技风」）、指定的组件库（Element Plus、shadcn/ui…），照参考的布局、配色、组件和细节做。参考和这份规范冲突时听参考，包括第 6 节的「不要」；参考没说到的地方（间距、空状态、出错时怎么显示）再按这里补。用了别的组件库就用它自己的零件和变量，不要和 qiao-ui 混着用。

## 1. 气质

- **安静、平、像系统工具**：内容是主角，界面退后。分层靠留白、字重、灰阶，不靠装饰。
- **一屏一处主题色**：`--qu-primary` 只给主按钮、选中态、当前项。别处用灰阶；状态色（绿、黄、红）只表示状态。
- **少即是多**：能用一行文字说清的不做卡片；能放在一张卡片里的不拆成两层。
- **窄屏优先**：右栏常见 360–480px 宽，先保证一栏能用，宽了再分栏。

## 2. 颜色（只用变量，不写色值）

| 用途 | 变量 |
|---|---|
| 页面底色 | `--qu-bg` |
| 卡片、输入框底 | `--qu-surface`（再浅一层 `--qu-surface-2`） |
| 浅底块（分组、悬停、代码） | `--qu-fill`；悬停 `--qu-hover` |
| 正文 / 次要 / 更淡 | `--qu-fg` / `--qu-muted` / `--qu-subtle` |
| 分隔线、卡片边框 | `--qu-border`（强调一点 `--qu-border-strong`） |
| 主题色和上面的字 | `--qu-primary` / `--qu-on-primary` |
| 状态 | `--qu-ok` `--qu-warn` `--qu-danger` `--qu-info`；写字用 `-text` 版（`--qu-danger-text`），浅底用 `-soft` 版 |

明暗由 Qiao 切，变量自动换，页面里不要写 `@media (prefers-color-scheme)`，也不要写死 `#fff`、`#000`。

## 3. 字、间距、圆角

- 字号只用 5 档：`--qu-fs-xs` 11.5 / `--qu-fs-sm` 12.5（说明、元信息）/ `--qu-fs-md` 13（正文，默认）/ `--qu-fs-lg` 15（区块标题）/ `--qu-fs-xl` 18（页面标题，一页最多一个）。字重只用 400、`--qu-fw-medium`、`--qu-fw-semibold`。
- 间距只用 `--qu-s-1` 4 / `-2` 8 / `-3` 12 / `-4` 16 / `-6` 24 / `-8` 32。页面四周 16，卡片之间 8–12，区块之间 24。
- 圆角：控件 `--qu-r-md`，卡片 `--qu-card` 自带（12），小标签 `--qu-r-sm`。同一层级圆角一致。
- 阴影：页面里基本不用；浮层（菜单、弹出）才用 `--qu-shadow-pop`。卡片要浮起来用 `data-elevated`，别自己写。

## 4. 零件（直接用 class，自己的 CSS 只管布局）

引用：`tokens.css`、`components.css`、`icons.css`（`__qiao/qiao-ui/…`），`<body class="qu-scope">`。

**页头**（一页一个，可以没有）

```html
<header class="qu-page-head">
  <div class="qu-page-head-titles"><h1 class="qu-page-head-title">选题</h1><p class="qu-page-head-desc">今天 3 个方向</p></div>
  <div class="qu-page-head-actions"><button class="qu-btn" data-variant="primary" data-size="sm">新建</button></div>
</header>
```

**区块标题**

```html
<div class="qu-section-head"><h2 class="qu-section-title">进行中</h2><div class="qu-section-actions"><button class="qu-btn" data-variant="ghost" data-size="sm">全部</button></div></div>
```

**卡片**：`data-selected` 选中，`data-interactive` 可点（整卡是按钮、里面没有别的按钮时用 `<button class="qu-card" data-interactive>`）。卡片能点、里面还有按钮的：卡片加 `data-interactive data-hit`，标题写成 `<h3 class="qu-card-title"><button class="qu-card-hit" type="button">标题</button></h3>`，它盖住整张卡，底部的按钮照常各点各的（示例看板就是这样）。

```html
<div class="qu-card" data-selected>
  <div class="qu-card-head">
    <div class="qu-card-titles"><h3 class="qu-card-title">10x 极简破局</h3><p class="qu-card-desc">B 方案</p></div>
    <div class="qu-card-extra"><span class="qu-tag" data-tone="primary" data-size="sm">推荐</span></div>
  </div>
  <div class="qu-card-body">正文…</div>
  <div class="qu-card-foot"><button class="qu-btn" data-variant="ghost" data-size="sm">深挖</button></div>
</div>
```

**标签 / 状态**：`data-tone` = neutral（默认）| primary | ok | warn | danger | info。

```html
<span class="qu-tag" data-tone="warn" data-size="sm">即将到期</span>
<span class="qu-status" data-tone="ok"><span class="qu-status-dot"></span><span class="qu-status-text">已完成</span></span>
```

**列表行**（多数「一条条记录」用它，比卡片轻）

```html
<div class="qu-list">
  <div class="qu-item" data-clickable data-selected>
    <span class="qu-item-icon"><i class="qu-i" data-icon="file"></i></span>
    <div class="qu-item-text"><div class="qu-item-title">报价单 v2</div><div class="qu-item-desc">昨天 · 张三</div></div>
    <div class="qu-item-actions"><button class="qu-btn" data-variant="ghost" data-size="sm">打开</button></div>
  </div>
</div>
```

**分段切换**（视图、筛选）

```html
<div class="qu-seg" role="tablist"><button class="qu-seg-item" role="tab" aria-selected="true">全部</button><button class="qu-seg-item" role="tab" aria-selected="false">未读</button></div>
```

**空状态**（区域里没东西时，一句话 + 一个动作；`data-bordered="dashed"` 给虚线框）

```html
<div class="qu-empty">
  <div class="qu-empty-icon"><i class="qu-i" data-icon="list-checks"></i></div>
  <div class="qu-empty-title">还没有方案</div>
  <div class="qu-empty-action"><button class="qu-btn" data-size="sm">让 AI 写三个</button></div>
</div>
```

**按钮**：`qu-btn`，`data-variant` = primary（一屏最多一个）| secondary（默认）| ghost（次要、行内）| danger；`data-size="sm"` 用在卡片和工具栏里。只有图标的按钮加 `data-icon-only` 和 `aria-label`：`<button class="qu-btn" data-variant="ghost" data-size="sm" data-icon-only aria-label="删除"><i class="qu-i" data-icon="trash"></i></button>`。

**表单**：外层 `<form class="qu-form">`，里面原生 `input` / `select` / `textarea` 自动是 Qiao 的样式；标签用 `<label>` 包住。

**表格**：`<table class="qu-table">`（行多时外面包 `<div class="qu-table-wrap">`）。数字列右对齐，用 `font-variant-numeric: tabular-nums`。

**提示**：操作结果、警告用 `wb.toast(text, { tone })` 交给 Qiao 画，不要自己做横幅、浮层提示。

## 5. 常见情况怎么画

| 想表达 | 这样做 | 别这样做 |
|---|---|---|
| 推荐、最佳的一项 | 卡片右上角 `qu-tag data-tone="primary"` 写「推荐」；要更显眼就再加 `data-selected` | 卡片一侧彩色竖条、整卡染色、发光、角标丝带 |
| 当前选中 | `data-selected`（卡片、列表行） | 粗描边、阴影加深 |
| 进行中 / 完成 / 出错 | `qu-status` 圆点 + 文字，或 `qu-tag` 对应 tone | 整行涂红涂绿 |
| 过期、警告 | 那行日期或数字用 `--qu-danger-text` / `--qu-warn`，或加一个 warn 标签 | 竖条、闪烁 |
| 一组东西 | `qu-section-head` + 下面的列表或卡片，组和组之间 24px | 卡片里再套卡片、彩色分组底 |
| 关键数字 | 大一号字（`--qu-fs-xl`）+ 下面一行 `--qu-muted` 说明，几个并排 | 渐变数字、图标圆底徽章 |
| 还没内容 | `qu-empty`，一句话说下一步 | 大插画、整屏虚线框套虚线框 |

## 6. 不要（这些一看就是 AI 做的）

- 卡片一侧的彩色竖条（粗 `border-left`、inset 阴影、`::before` 细条）。
- 渐变：背景、按钮、文字、边框都不用。
- emoji 当图标或标题装饰；图标只用 `qu-i`。
- 发光、彩色阴影、毛玻璃、大圆角胶囊卡片、悬停放大。
- 每个区块一张卡片、卡片套卡片、处处描边。
- 全大写英文小标题、「✨ AI」字样、给每个标题配一个彩色图标圆底。
- 自己写的颜色、字号、阴影；自己画的复选框、开关、下拉。

## 7. 做完自查

1. 页面上主题色出现在几处？超过一处（主按钮 + 选中态之外）就减。
2. 删掉所有自己写的颜色、阴影、圆角后页面还成立吗？自己的 CSS 应该只剩布局（flex / grid / 宽高 / 间距）。
3. 360px 宽时能用吗？
4. 切到深色（Qiao 外观里切）看一眼。
5. 用 `workbench_inspect` 的 look 看一遍：Qiao 会把查到的侧边竖条报出来。
