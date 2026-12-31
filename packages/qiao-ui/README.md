# qiao-ui

Qiao 的组件库：设计令牌 + React 组件。以后作为 `dsh-qiao-ui` 插件的基础，Qiao 各插件页都用它的组件，不再各自手写样式。

和 Element / Naive UI 一样，是集中发布的组件库：外观只在 `src/tokens.css` + `src/components.css` 两处，插件只传 props。改样式就改这里，所有页面一起变。

## 预览

用浏览器打开 `/Volumes/Work/qiao-ui/preview/index.html`（双击即可，不需要起服务）。

- 右上角切换主题色、中 / EN、明暗；左侧第一项「主题对比」并排看所有主题
- URL 参数：`?palette=iris&mode=dark&lang=en&only=button,select`

## 移动端

给 Qiao 手机 App（iOS / 安卓 / 鸿蒙里的 React 网页层）用的组件，和桌面同一套主题色、明暗、中英文，尺寸和交互按手机习惯：实色、细分隔线、不用毛玻璃，触控区 ≥ 44。

```js
const ui = createQiaoUI(React, ReactDOM);
const m = createQiaoMobile(React, ReactDOM, ui);
h(m.MobileRoot, null, h(m.Stack, null, h(m.Page, { nav: h(m.NavBar, { title: "我", large: true }), tabbar }, …)), h(m.FeedbackHost))
```

- 源码：`src/mobile/core.js`（入口、弹层挂载、返回键、手势、键盘、震动）、`base.css`（尺寸变量），各类组件 `nav / list / display / form / feedback / chat`（`.js` + `.css`）。
- 聊天（0.16.0，照电脑上的 Agent 对话页）：Composer 输入框（灰色实心圆角、随字长高、＋ / 麦克风 / 发送 / 停止、上面放附件条和引用）、ComposerDraft、ChatMessage（= MessageRow，助手头像行 + 细边气泡、用户主色气泡、发送中 / 失败重发、长按菜单）、ThinkingRow、ToolRunGroup / ToolStep（「执行工具 N 次」折叠）、CodeBlock（桌面 CodeBlock 的手机尺寸，文件标签、diff），外加 Uploader `layout="strip"`、toast `anchor`、JumpToLatest。props 见 `design/mobile/api-chat.md`。
- 预览：`preview/mobile/index.html`（参数 `?only=导航|列表|展示|表单|反馈|聊天 或演示 id&mode=dark&palette=…&lang=en&motion=reduced`）。
- 组件清单和设计稿：`design/mobile/PLAN.md`、`design/mobile/index.html`；每类组件的 props：`design/mobile/api-*.md`。
- 页面要挂在 100% 高的容器里（`html, body, #root { height: 100% }`）；弹层都渲染在 MobileRoot 里，返回键 / `qiao:back` / Esc 先关弹层再退页面；原生能力用 `m.setBridge({ haptic })` 接。
- 软键盘：弹层（Sheet 等）默认按 `useKeyboard().height` 往上让；宿主自己已经把根容器缩到键盘上面（比如外壳按键盘改了页面高度）时传 `h(m.MobileRoot, { keyboardInset: false }, …)`，`useKeyboard` 只报 `open`、`height` 一直是 0，不会让两遍（0.15.1）。
- 打包：`node scripts/build.mjs` 另出 `dist/mobile.js`（0.15.0 起）——和 `dist/client.js` 一样是模块加载器格式，id `dsh-qiao-ui-mobile`，require `react`、`react-dom`、`dsh-qiao-ui`（共用桌面库的文案、主题），导出 `createQiaoMobile` 的结果 + `CSS`、`version`；移动端样式自己注入一次（`style[data-plugin-css="dsh-qiao-ui-mobile/ui"]`），颜色令牌仍由 `dsh-qiao-ui` 注入。手机 App（qiao 仓库 `mobile/web`）由 `scripts/sync-qiao-ui.sh` 拷成 `mobile/web/vendor/qiao-ui-mobile.js`，打包时出成 `mobile.js`，`modules.get("dsh-qiao-ui-mobile")` 取用。
- 导航（0.16.1）：`NavBar.Button` 文字钮（`text`，可带 `icon` / `avatar`、`chevron`、`tone: neutral | warn | danger`、`fill` 浅灰块、`visible` 进出场），`NavBar` 的 `titleIcon` / `onTitleClick`；`NavBar variant="float"` 聊天页头（浮着的实色圆角方钮 + 正中头像和名字 / 状态块，Page 留出 `--qum-nav-float-h`）；`Breadcrumb` 面包屑；`Segmented` 透传 `aria-labelledby`。
- `Segmented` 角标（0.18.25）：`options[].badge`（`true` 小点、数字计数，0 / false 不出）+ `badgeTone: "danger"`（默认，未读）| `"warn"`（等你处理）；有图标时贴图标右上角，`labels="selected"` 收起的项也看得到。
- `Dialog` 的 `dismissible`（0.18.26）：`false` 时点遮罩、按 Esc 都不关，只能点关闭按钮；`WhatsNew` 默认就是这样。
- `FileGroup`（0.18.27）：一组文件放在一张卡里（同一次交付、同一轮改动），一行一个、行之间细线，children 是 `FileCard`（在组里自动去掉各自的底和边框）或包着它的元素；`title` / `extra` 卡片上面一行灰字，`max` + `onMore` 多的收成「查看全部 N 个」，`flush` 整页列表。另：`TabBar` 的 `note` 测试改成整行让出安全区（0.18.24 改的）。
- `FileCard` 失败（0.18.28）：`status: "error"` 又给了 `error` 时，第二行直接写原因（不再「下载失败」一行、原因又一行）；只给 `error` 时下面那行红字和文件名对齐（缩进 36，原来 52 是大图标时的）。
- `Textarea` 的 `resizable`（0.18.32）：底边正中一条拉手，按住上下拖改高度；拖过以后按拖的高度（不低于 `minRows`，不受 `maxRows` 限制），内容多了在框里滚。0.18.31 起多行框才真的跟着内容长高（之前 `flex: 1` 让它停在 `minRows`）。
- `Composer` 下一句猜测（0.18.30）：改回占位置（不再浮在上面盖住任务条），出现 / 收起时高度 0 ↔ 一行地展开、收回（外框 `.qum-composer-guess` 一直在，收起时留着字到动画完），聊天页量的底栏高度一帧帧变、消息列表平滑跟着；新的 `above` 槽放在猜测和输入卡中间（Bot 聊天的任务条、横幅），猜测排在最上面。
- `FileGroup`（0.18.29）：总是和外层一样宽（外层是按内容宽度居中的 flex 竖排时，长文件名不再把卡撑出去）。
- 列表、表单（0.16.1）：`Cell` 以传入的 `role` / `aria-*` 为准，`checked` 单选行（`role="radio"` + 勾），`action` 第二点按区（和整行是兄弟按钮，键盘不连带），行内输入（`Input variant="flush"`，点行聚焦、行标题当名字）；`CheckList` / `Selector` 的 `onReselect`；`Selector variant="swatch" | "image"`、`size`、`renderOption`。
- 展示（0.16.1）：`Avatar` 的 children 放元素（动画头像）不垫底色，`status: working | waiting`；`FileCard` 的 `progress: true`（不定长）、`progressText`、`transfer: "download"`、`error` 一行；新组件 `MediaCard`（音视频卡）。
- 反馈（0.16.1）：`Sheet` / `ActionSheet` 的 `modal={false}`（没有遮罩、不移焦点）、`keepSelection`（按着不清系统选区，手指抬起时点按）；`ActionSheet` 的 `onClick` 返回 `false` 不关，`onClose(reason)`。
- 桌面组件的手机模式（0.16.1）：`m.enablePhoneMode()` / `h(m.PhoneMode, { on })`；桌面库 `ui.setPhoneMode`、`ui.PhoneModeContext`、`ui.usePhoneMode`。打开后 `ui.Dialog` / `ConfirmDialog` / `Drawer` 是移动端 `Sheet`，`Dropdown` / `ActionSheet` 是移动端底部菜单（复杂菜单仍用桌面的底部菜单），`Tooltip` 不出。手机 App 的 host.css「qiao-ui 在手机上」那段（Dialog / Drawer / Tooltip 换皮）可以删。
- 图标（桌面 + 移动同一份）：NewChat、Scan、Sliders、Quote、Stop、StopFill、Tasks、Chart、Bot、Swap、UserOff、LogOut、Motion、Share、Feedback、Handset、Mail、Image、Camera、Face、Fingerprint（24 网格）。
- 外形：按钮一律圆角矩形（`--qum-r-btn` 40 / 44，`--qum-r-sm` ≤ 36），圆形只给头像、状态点、单选圈、开关钮、进度环、色块；`scripts/mobile-shapes.test.mjs` 管着。`TabBar variant="plain"` 图标 22、行高 `--qum-tab-h`。
- 图标统一：移动端组件（聊天、导航、反馈）不再自己画图标，一律取 `ui.Icons`（新加 ArrowUp / ArrowDown）；BackTop 本来就是圆角方形，`shape` 去掉（0.16.1）。
- 0.16.2：`Composer` 的 `mentions`（@ 提到谁：焦点留在输入框，↑↓ / 回车 / Esc，`aria-activedescendant`，点项不收键盘）；`ChatMessage` 的 `bubbleProps`（属性放到气泡上）、`statusText`；`ThinkingRow` 的 `onClick`；`BackTop` / `JumpToLatest` 的 `dot`；`ImagePreview` 的 `top` / `topBar` / `bottom` / `overlay` / `locked` / `gestures` / `closeOnTap` / `onBack`（手机大图的编辑、存、分享）——注意 `overlay` 在手势开着（`gestures` 不是 false）时整层不接点按（`pointer-events: none`），里面要点的元素自己设 `pointer-events: auto`；`ActionSheet` 的 `"-"` 分组线和 `dot`、`Sheet` 的 `initialFocus`；手机模式菜单留分组线和小红点、Dialog 认 `width`（最宽）和 `initialFocus`；Popover 开着时跟着锚点 / 窗口重新放；toast 的 anchor ref 晚挂上也贴过去；Cell `href` + `action` 不嵌套；去掉 `:has`；老 WebView（安卓 Chrome 90–110）不认 `color-mix`：带 `var()` 的 color-mix 在各文件末尾的 `@supports not (color-mix)` 里另给普通颜色，值是 color-mix 的令牌（`--qu-selected` / `--qu-seg-thumb` / `--qu-glass`）在 base.css 换掉；mentions 不在网址 / 邮箱里的 @ 上弹。
- 0.16.3：`TabBar variant="plain"` 一行 44（`--qum-tab-h-plain`）+ 底部安全区；`Composer` 一行 44（4 + 36 + 4，按钮 36、点按区扩到 44），一行时左中右按中线对齐，输入框 8 + 行高 20 + 8，字和占位字在卡的正中。字号只用七档（`--qum-fs-title-lg` 26 / `-display` 22 / `-title` 17 / `-body` 15 / `-sub` 13 / `-cap` 12 / `-badge` 11），正文 16 → 15，库里不再写死 px 字号；老名字 `--qum-fs` / `-sm` / `-xs` / `-xxs` / `-lg` / `-xl` 还指到新档，**`--qum-fs-title` 从 26 改成 17**（26 叫 `--qum-fs-title-lg`）。`Switch` 48×28 → 40×24（钮 20，点按区 44），手机模式下桌面 `ui.Switch` 也画成它。手机 App 别再把 `dsh-qiao-ui-mobile/ui` 这份样式交给 mobile-scale.js 放大（会把 36 / 40 改成 43 / 48、行高 20 改成 23）。
- 0.16.4：`TabBar variant="plain"` 可以 `labels` 写字（一行 50，字 11、颜色跟图标）；`NavBar.Button` 能拿 `ref`；`Avatar` 的 `badgePlacement: "bottom-right"`；`Composer` 的 ＋ / 麦克风换成桌面库的 `ui.Button variant="secondary"`（同电脑上的输入框，手机尺寸 36）。
- 0.16.5：`Composer` 卡里的按钮、引用条圆角和卡同心（`--qum-composer-r-in` = `--qum-composer-r` − `--qum-composer-inset` = 16 − 4 = 12）。
- 0.16.6：`TabBar variant="segmented"`（分段器式底栏：灰底槽 + 滑块，换项只动 transform，图标 20 + 字 11）。
- 0.17.0：方向稿里的卡（`src/mobile/cards.*`，props 见 `design/mobile/api-cards.md`）：`PendingCard`（待处理，做完收成一行结果）、`ComputerBar`（电脑状态条）、`ConfirmCard`（对外操作前确认，结果态「已发送 / 已取消 / 失败」）、`HandoffCard`（交接：助手、电脑、步骤、进度环 + 条）、`PushCard`（主动推送：有用 / 没用、可收起）；`StatusDot` 状态点（在忙呼吸环 / 等你琥珀 / 离线空心圈 / 完成绿勾），`Avatar status` 也用它；图标加 ThumbUp / ThumbDown。
- 0.17.1：`Tag` 的 `onClick`（可点标签，点按区 44）；`PushCard` 的 `feedback={false}` / `showFeedback={false}`（不出有用 / 没用）；`HandoffCard` 不给 `progress` 时不画进度环和进度条，只有状态点。
- 0.17.2：`Composer` 的发送 / 停止换成桌面库的 `ui.Button variant="primary"`（同电脑上的立体：sheen 渐变 + `--qu-shadow-primary`，按下往里凹），36 + 同心圆角；移动端 `Button` primary（卡上的主按钮也是它）用同一套立体。
- 0.17.3：`NavBar.Button variant="secondary"`（和输入框的「＋」同一个样子：桌面 secondary，36、圆角 12）。
- 0.18.0：Pad / 折叠屏展开。宽屏（≥ 600）时 Sheet 居中最宽 560、ActionSheet 最宽 420。`Stack split`（+ `splitWidth`、`splitEmpty`）：根页面常驻左栏、一直能点，推进来的页面都在右栏里推退；根页面里 `useStack().push` 是「右栏换成这一页」（淡入，原来右栏的页去掉；也可 `push(el, { clear: true })`），右栏第一页 `splitFirst`、没有返回、不能边缘拖；宽窄来回切是同一份页面栈，不重挂。`TabBar variant="rail"`：竖排只放图标，选中项一块 `--qu-selected` 胶囊底，键盘弹起不藏。
- 0.18.1：`Composer` 的下一句猜测（suggestion）浮在输入卡上面（绝对定位，不撑高输入框，聊天页量的底栏高度不变、列表不跳）；主题色 10% 实色底 + 主题色淡边、正文色字。
- 0.18.2：下一句猜测的颜色改回同输入卡（白色实底、细边、轻投影、正文色字，星星主题色）。
- 0.18.3：移动端 Switch 关着时的细边换成 border-strong（同桌面 Switch），原来的 control-border 太显眼。
- 0.18.4：合入桌面线 main（0.14.10–0.14.13：新功能介绍的入场、最后一张换成关闭、关闭按钮调淡；设置行图标下移 1px）。
- 0.18.5：`Stack` 推进页面时记下这次是点来的还是键盘来的：触屏 / 鼠标点进来后返回，不再把焦点还给那个按钮（键盘 Enter 打开的照旧还回去，读屏和 Tab 顺序不断）。对应 Qiao 主仓 `5ec867d6`。
- 0.18.36：`PushCard` 答过「有用 / 没用」只留选中的那颗（另一颗不再变淡留着）；新 `note`：跟在选中那颗后面同一排的灰字（「没用」之后选的原因）。
- 0.18.38：Uploader 缩略图角上的删除钮（`.qum-up-del > span`，横条版也是）圆角改用 `--qum-r-icon`，样子不变（还是圆），`scripts/mobile-shapes.test.mjs` 重新通过。
- 0.18.37：`copyText` 在 iframe 里不再走 Qiao 外壳的原生剪贴板（`qiao:copy:`）：外壳只认窗口自己的页面（qiao `frame_gate.go`），以前会显示「已复制」其实没复制；现在报没复制（有 `select` 时选中文字让用户自己按 ⌘C）。测试 `scripts/copy.test.mjs`。
- 测试：`scripts/mobile-dom.test.mjs` 用本机无头 Chrome 跑行为测试（焦点、选区、键盘、点按）并整页加载预览（浅色 / 深色）查报错；没有 Chrome 时跳过。

## 目录

```
src/tokens.css       设计令牌 --qu-*（颜色 / 圆角 / 间距 / 字号 / 动效 / 层级 / 类别色），9 套内置主题 × 明暗
src/components.css   组件样式，类名 qu-*，状态用 data-* / aria-*
src/qiao-ui.js       createQiaoUI(React, ReactDOM) → 组件集合；无构建，可直接 <script> 引入
scripts/build.mjs    打包成 dsh 插件格式 dist/client.js（CSS 内联注入）；移动端 dist/mobile.js
preview/             预览入口（只是演示，不属于组件库）
vendor/              React 18.3.1 UMD，仅供预览页用
```

## 用法

```js
const ui = createQiaoUI(React, ReactDOM);   // 插件里：require("dsh-qiao-ui")
const h = React.createElement;

h(ui.PageHeader, { title: "扩展", actions: h(ui.Button, { variant: "primary" }, "添加") });
h(ui.SettingsGroup, { title: "通用" },
  h(ui.SettingsRow, { title: "开机时启动", control: h(ui.Switch, { checked, onChange }) }));
ui.toast("已保存", { tone: "ok" });          // 页面根部放一个 h(ui.ToastHost)（挂多个也只显示一份）
```

主题：在 `<html>` 上设 `data-qu-palette` 和 `data-qu-mode`（两个一起设），局部换主题用 `h(ui.ThemeRoot, { palette, mode }, …)`；对话框、侧滑面板、轻提示会跟着所在位置的主题走。

## 组件

| 类 | 组件 |
| --- | --- |
| 基础 | Button（primary / secondary / ghost / danger / danger-soft，32 / 28；营销页主按钮 lg 44）、IconButton、ButtonGroup、Link、Spinner、Loading、Icons |
| 表单 | Field、Input、SearchInput、Textarea（可拖动高度）、ResizeHandle（上下 / 左右边）、Select、InlineSelect、Combobox、TagInput、Switch、SwitchField、Checkbox、RadioGroup、RadioCards、Segmented、Slider、Dropzone、AvatarPicker |
| 布局 | PageHeader、HeroHeader（大页头 + PageArt 插图）、Tabs、Card、SettingsGroup、SettingsRow、List、ListItem、NavRow、NavSection、Collapse、Disclosure、Steps、Timeline、Descriptions、Table、Breadcrumb、Drawer、Carousel、Divider、Feature / FeatureGrid（卖点：官网、引导页、新功能介绍） |
| 反馈 | Tag、Badge、Status、Notice、Banner、Dialog（可带 cover 头图）、ConfirmDialog、WhatsNew、Dropdown（header / content / footer 插槽、单选、行内操作 / 输入 / 确认、往上弹、手机上变底部菜单）、ContextMenu（可受控）、Popover（自动翻转、安全区和软键盘）、Tooltip（四个方向、跟随鼠标、虚拟锚点、原生 title）、toast + ToastHost（多个操作、常驻、锚定、updateToast）、Coachmark、ActionSheet、Progress、Skeleton、ShimmerText |
| 内容 | Markdown、FileCard、CodeBlock（`diff` 按行着色、`renderCopy` 换复制按钮）、Code、CopyButton、Avatar、AvatarStack、Kbd、Empty |
| 外观 | ThemePicker、ModePicker、applyAppearance、PALETTES、ThemeRoot |
| 非 React | dom.button、dom.icon（dsh 页面里用，类名同 Button）、copyText（带 Qiao 外壳兜底）、selectText |

约定：插件界面的控件只有 32 / 28 两档高（lg 只给官网、引导页这类营销页）；每块区域最多一个 primary；Field 只有标签和错误，不放说明文字；后果说明只写在 ConfirmDialog 里。

## 多语言

组件自带的文字（取消、确定、复制、拖文件到这里…）有中英两份词典，命名空间 `qiaoUI`。

```js
// dsh 插件里接宿主语言
ctx.locale.register(ui.LOCALE_NS, ui.DICTS);
ui.setTranslator(ctx.locale.bind(ui.LOCALE_NS));
// 单独使用
ui.setLocale("en");
```

宿主切语言后如果翻译函数没变，调 `ui.refreshLocale()` 让组件重新取文案。每个组件的文字也都能用 prop 覆盖。

## 外观（主题色 + 明暗）

内置主题 `ui.PALETTES`：巧克力（默认）、落霞、墨黑、檀、靛蓝、玫红、琥珀、青蓝、翠绿。设置页用 `ThemePicker` + `ModePicker`，选好后调

```js
ui.applyAppearance({ palette: "cocoa", mode: "system" });   // 写到 <html>，system 时跟随系统
```

选择要存到宿主端：Qiao 的 WebView 每次启动 localStorage 会被清空。

## 给别人画的元素套外观

dsh 画的输入框按钮、气泡、过程行拿不到组件，只能改外形。用 `ui.skin.css(名字, 选择器, 选项)` 取 qiao-ui 的整套规则，不要在插件里抄样式：

```js
const CARD = "[data-composer-card][data-composer-card]";
style.textContent =
  ui.skin.css("composer", CARD) +
  ui.skin.css("button", CARD + " button[aria-busy]", { variant: "secondary", size: "toolbar", iconOnly: true, tone: "primary" });
```

规则直接从 components.css 里挑出来再换选择器，所以库改了外观，套用的地方跟着变。名字和选项见 Skill 的 components.md「对话外观」。单测：`node --test scripts/skin.test.mjs`。

## 构建

在 Mac 上：`cd /Volumes/Work/qiao-ui && node scripts/build.mjs`，生成 `dist/client.js`。

## 给 AI 的 Skill

`skills/qiao-ui/` 教 AI 在 Qiao 里写插件界面时用这套组件（和 dsh 自带的 dsh-doc 配合：插件结构看 dsh-doc，界面看这里）：`SKILL.md` 是规矩和「选哪个组件」，`references/components.md` 是全部 props，`references/patterns.md` 是设置页、能力卡、列表 + 详情、表单弹窗、上传的完整写法。随 dsh-qiao-ui 插件一起发布。

## 接入 Qiao 之前还要定的事

- dsh 的深色模式信号接到 `data-qu-mode` 上（跟随宿主主题）
- 插件之间拿 `dsh-qiao-ui`：dsh 的模块加载器支持跨插件 `require`（被依赖的模块注册后首次 require 时加载），使用方在 `dsh.client.inject` 里写 `dsh-qiao-ui` 再 `require("dsh-qiao-ui")`；要在 Mac 上实际跑一次确认。dsh-qiao-ui 挂载时在 `apply` 里自动接宿主语言
- Mac 毛玻璃 / Windows 亚克力下，`--qu-bg` / `--qu-surface` 要换成半透明
