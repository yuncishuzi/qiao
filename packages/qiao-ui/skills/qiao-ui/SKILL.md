---
name: qiao-ui
description: 用 Qiao 组件库（qiao-ui，插件 dsh-qiao-ui）写 Qiao / DSH 插件的界面，让插件和 Qiao 主程序长得一样、跟着主题色和明暗走、中英文都对。
when_to_use: 在 Qiao 里创建或修改插件的界面时使用：页面、侧栏 / 右侧栏面板、扩展页卡片、设置项、对话框、列表、表单、上传、提示。和 dsh-doc 一起用：插件清单、slot、模块加载、打包安装看 dsh-doc；界面里的每一个控件看这里。不用于和 Qiao 界面无关的产物（网页、文档、图片）。
---

# 用 qiao-ui 写插件界面

Qiao 的界面全部由 qiao-ui 的组件拼成。插件也用它，就会自动和主程序一致：同样的按钮高度、圆角、颜色，跟着用户在「外观」里选的主题色和明暗变，中英文跟着 Qiao 的语言变。

## 三条硬规矩

1. **控件只用 qiao-ui 的组件。** 按钮、输入框、开关、选择器、卡片、对话框、菜单、提示……都用现成组件，不要自己写 `<button>` 加样式，也不要去猜 dsh 的哈希类名（`[class*='_button_']`），那会在 dsh 升级时悄悄坏掉。
2. **不写颜色、不写控件样式。** 插件自己的 CSS 只做布局（flex / grid / gap / 宽度），数值用 `--qu-*` 变量，例如 `gap: var(--qu-s-3)`、`color: var(--qu-muted)`。不写 `#fff`、`#333`、`rgba(...)`，不写 `font-size: 13px`，否则换主题或深色时会出错。
3. **不设主题。** 主题色和明暗由 Qiao 设在 `<html>` 上（`data-qu-palette`、`data-qu-mode`），插件不要改，也不要自己判断深浅色。

## 拿到组件

`package.json` 的 `dsh.client.inject` 里加上 `dsh-qiao-ui`，`client.js` 里：

```js
const react = require("react");
const ui = require("dsh-qiao-ui");
const h = react.createElement;
const I = ui.Icons;
```

组件是普通的 React 组件，用法和 Element / Naive UI 一样：传 props，不传样式。插件没有构建步骤，所以写 `h(ui.Button, { variant: "primary" }, "保存")`，等价于 JSX 的 `<Button variant="primary">保存</Button>`。

样式在 `dsh-qiao-ui` 第一次被 `require` 时自动注入一次，插件不用自己引 CSS。

## 文字和语言

- 插件自己的文字照 dsh 的做法走 `ctx.locale`：`ctx.locale.register(NS, DICTS)`，`const t = ctx.locale.bind(NS)`，中英两份都要写。
- 组件自带的文字（取消、确定、复制、搜索、关闭、没有匹配项、拖文件到这里…）qiao-ui 已经处理好中英文，不要再传一遍。
- 文案要短。不要在列表下面、表单下面加解释性的小字；一件事的后果只在确认框（`ConfirmDialog`）里说一次。

## 选哪个组件

| 要做的事 | 用 |
| --- | --- |
| 页面顶部：标题、说明、右侧按钮 | `PageHeader` |
| 设置页：一组设置项，右边是开关 / 选择 / 按钮 | `SettingsGroup` + `SettingsRow` |
| 扩展页的一张能力卡、套餐卡、可选的卡片 | `Card`（`interactive` + `selected` 做单选卡） |
| 主要 / 次要 / 文字 / 危险按钮 | `Button`（`variant`：primary / secondary / ghost / danger / danger-soft） |
| 只有图标的按钮 | `IconButton`（必须给 `label`，自动带悬停提示） |
| 输入、搜索、多行 | `Input`、`SearchInput`、`Textarea`，外面包 `Field` 给标签和错误 |
| 从几项里选一个 | 2–6 项用 `Segmented`；更多用 `Select`；要搜索用 `Combobox`；带说明的单选用 `RadioGroup`，做成卡片用 `RadioCards`；选头像用 `AvatarPicker` |
| 开 / 关 | `Switch`（带文字用 `SwitchField`） |
| 多个标签、邮箱列表 | `TagInput` |
| 列表、侧栏导航 | `List` + `ListItem`（悬停出现的操作放 `actions`） |
| 详情面板 | `Drawer`（右侧）；手机上用 `side: "bottom"` |
| 需要用户确认的操作（删除、重置、注销） | `ConfirmDialog`（`danger`），后果写在这里 |
| 其他弹窗表单 | `Dialog` |
| 「更多」菜单、右键菜单 | `Dropdown`、`ContextMenu` |
| 操作结果反馈（已保存、已复制、失败） | `ui.toast(...)`，页面根部放一个 `h(ui.ToastHost)` |
| 页面里需要注意的一件事 | `Notice`（卡片式）；贴在页面顶部的状态用 `Banner` |
| 状态：在线、工作中、出错 | `Status`；分类小标签用 `Tag`；数字角标用 `Badge` |
| 文件、附件、交付物 | `FileCard`；上传入口用 `Dropzone` |
| 命令、密钥、邀请码 | `CodeBlock` / `Code` + `CopyButton` |
| 账号、订单、设备详情（标签：值） | `Descriptions` |
| 多步流程、任务进度 | `Steps`；操作记录用 `Timeline` |
| 可展开的细节、常见问题 | `Disclosure` / `Collapse` |
| 引导页、新功能介绍里的几条卖点 | `FeatureGrid` + `Feature` |
| 加载中 | 有进度用 `Progress`，没有用 `Progress`（不传 value）或 `Skeleton`；按钮上用 `loading` |
| 什么都没有 | `Empty` |
| 给 dsh 画的元素（输入框按钮、气泡、过程行）换成 qiao-ui 的样子 | `ui.skin.css(名字, 选择器, 选项)`，不要抄样式值 |
| 出现 / 消失带动画 | `Presence` + `qu-anim-fade` / `qu-anim-scale` / `qu-anim-slide-up` |

每个组件的 props 见 [references/components.md](references/components.md)，常见页面的完整写法见 [references/patterns.md](references/patterns.md)。

## 界面约定

- 控件只有两种高度：默认 32px，紧凑处 `size: "sm"`（28px）。同一行里不要混用。对话输入框的工具行例外，用 `size: "toolbar"`（26px）。
- 一块区域最多一个 `primary` 按钮；其他用默认（secondary）或 `ghost`。
- 删除这类不可恢复的操作：按钮用 `danger-soft`，点了弹 `ConfirmDialog`，确认按钮 `danger`。
- 图标用 `ui.Icons` 里的；没有合适的再自己画 16×16、`stroke="currentColor"`、线宽 1.5 的 SVG。
- 不加毛玻璃、渐变、大阴影；Qiao 的风格是简朴、耐看。

## 交付前自查

- 把 Qiao 切到深色、换一个主题色、切到英文各看一遍：没有看不清的字、没有写死的颜色、没有漏翻的文字。
- 只用键盘走一遍：Tab 能到每个控件，菜单 / 选择器能用方向键和回车，Esc 能关弹窗。
- 搜一下插件代码里有没有 `#` 开头的颜色、`px` 字号、自己写的 `<button>` / `<input>` 样式；有就换成组件或 `--qu-*` 变量。
