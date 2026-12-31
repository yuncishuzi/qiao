# qiao-ui 组件参考

所有组件都从 `const ui = require("dsh-qiao-ui")` 取。下面写的是 props；没写的通用 props（`className`、`style`、`aria-*`、`id`、事件）大多会透传。受控 / 非受控两用的组件：传 `value` 就受控，否则用 `defaultValue`。`onChange` 拿到的是值，不是事件（`Input` / `Textarea` 例外，见下）。

## 基础

**Button** `variant`：`"primary" | "secondary"`（默认）`| "ghost" | "danger" | "danger-soft"`；`size`：`"md"`（32px，默认）`| "sm"`（28px）`| "lg"`（44px，只给官网、引导页这类营销页的主按钮，插件界面不要用）；`icon`（左侧图标元素）；`iconRight`；`loading`（转圈并禁止点击）；`block`（撑满宽度）；`round`（胶囊）；`disabled`；`type`（默认 `"button"`）。只给 `icon` 不给文字时自动变成方形按钮，记得给 `aria-label`。`pressed`（切换按钮，写 `aria-pressed`，各 variant 都有按下样式——可取消的胶囊、星期几、成员多选）。`href`（+ `download` / `target` / `rel`）时渲染成 `<a>`，外观不变；`disabled` 时去掉 href。`variant: "on-media"`：压在照片 / 视频 / 网页上的毛玻璃按钮。`size: "toolbar"`（26px）：嵌在卡片里的一排工具按钮，只给对话输入框这类地方用。`tone: "primary"`：图标 / 文字用主题色、底不变（secondary 的发送钮）。

**IconButton** `label`（必填：无障碍名称 + 悬停提示）；`icon`；`variant`（默认 `"ghost"`）；`size`；`shortcut`（提示里显示快捷键，如 `"⌘,"`）；`tooltip`（`false` 关掉提示）。`size` 另有 `"xs"`（22px）/ `"xxs"`（20px），给输入框里的小叉、气泡旁的编辑这类小按钮；`pressed`（开关态）；`pressedTone: "primary"`（ghost 按下态用浅主题色底 + 主题色图标，默认中性灰底；标注开关这类）；`variant: "on-media"`（看大图工具条、远程浏览器）；`data-*` 透传到按钮。

**ButtonGroup** 一排按钮，间距 8px。

**SplitButton** 分体按钮：左边是按钮，右边小箭头打开菜单，两段一个外框。`children`；`onClick`；`pressed`（切换按钮，整个外框一起变）；`check`（按下时右下外角出一个勾）；`items` / `onSelect` / `placement` / `width`（同 Dropdown；没有 items 就只是一个按钮）；`menuLabel`（箭头的读屏文字）；`size`：`"sm"`（默认）`| "md"`；`variant`：`"primary"`（主按钮样子，「开始」这类带几种开始方式的主操作）；`disabled`；`title`。例：发布平台的选择（点了切换发不发，箭头里换账号）。

**Link** `href`（不给就是按钮）；`onClick`；`external`（新窗口打开并带箭头）；`tone`：`"primary"`（默认）`| "muted"`；`disabled`。

**Icons** `ui.Icons.X`，16×16 线性图标：Check、Minus、Close、ChevronDown / Up / Right / Left、ArrowUp / ArrowDown（发送、回到顶部 / 跳到最新）、ArrowRight（采用输入预测）、Plus、Search、Info、Warn、Ok、Error、More、Settings、Trash、Edit、Copy、External、Folder、File、User、Bell、Sparkle、Refresh、Download、Upload、Link、Lock、Globe、Moon、Sun、Database（数据库 / 用量，如 token 统计）、Library（知识库，Lucide library-big）、Doc（文档）、Browse（浏览 / 看原件）、Layers（图层 / 版本）、Pin（图钉）、FolderOpen、Phone、Laptop、Cloud（云电脑）、Send、Users、Clock、Chat、Video、Mic、Shield、Server、Key、Box、Crop（圈选）、Hand（接管）；平台标识 Apple（实心）、Windows、Android（下载区、设备列表）；Plugin（插件，Lucide puzzle）、Play（播放，Lucide play）；设置行用的 Power（开机启动）、Contrast（明暗）、Palette（主题色）、Type（文字）、Code、Terminal、ZoomIn（界面大小）、Keyboard（快捷键）、Enter（回车发送）、Gauge（性能）、Grid（热力图）、Heart（帮助改善）；手机 App 用的（24 网格）NewChat（新对话）、Scan（扫一扫）、Sliders（调节）、Quote（引用）、Stop / StopFill（停止）、Tasks（任务板）、Chart（用量）、Bot（助手）、Swap（切换）、UserOff（移出）、LogOut（退出登录）、Motion（动效）、Share、Feedback（意见反馈）、Handset（打电话）、Mail、Image（照片）、Camera（拍照）、Face（面容）、Fingerprint（指纹）。用法 `h(I.Plus)`。
- 补图标的约定：以后缺的图标固定从 [Lucide](https://lucide.dev)（ISC 许可）取，路径照抄源码 SVG，写 `icon([路径], { vb: 24, sw: 2.25 })`（24 网格，线宽 2.25，显示成 16px 时等于自画图标的 1.5）；`dom.icon` 按同一个 viewBox 画。

**Spinner** 全库唯一的转圈，不要自己画。`size`（默认 14）；`label`（读屏文字）；带 `children` 时圆环和文字排一行：`h(ui.Spinner, null, t("reading"))`。

**Loading** 一块区域的加载：`h(ui.Loading, { loading, label }, 内容)`。loading 时在区域里居中转圈（`delay` 默认 300ms 后才出现，快的加载不闪），完成后显示内容；`minHeight`（默认 120）。页面 / 面板初次读数据用它，不要自己摆转圈。按钮用 `Button loading`，下拉框用 `Select` / `Combobox` 的 `loading`。

## 表单

**Field** `label`；`error`（红字错误）；`htmlFor`。只有一个子组件时自动把标签和它关联。不放说明文字。

**Input** `size`；`prefix` / `suffix`（图标或文字）；`invalid`；`disabled`；`onValueChange(value)`（拿值）或 `onChange(event)`（拿事件）；其余透传给 `<input>`（`value`、`placeholder`、`type`…）。`size: "lg"`（44px 大字）+ `variant: "borderless"`（无边框、无底色、无聚焦光圈）给命令面板顶上的输入框。

**SearchInput** 带放大镜的 `Input`，占位文字默认「搜索」。有字时右边出现清空按钮：`clearable`（默认开；自己传了 `suffix` 时默认关）、`clearLabel`、`onClear()`；清空走一次普通的 `onChange` / `onValueChange("")`，焦点留在输入框。

**Textarea** `rows`（默认 3）；`invalid`；`onValueChange` / `onChange`。`resizable`: `"top"` | `"bottom"`（或 `true` = 下边），悬停时那条边出现抓手拖动改高度，双击复原；`minHeight` / `maxHeight`（px）、`height`（初始 px）、`onResize(px | null)` 用来存用户拖好的高度。触屏（无悬停、粗指针）上抓手和原生右下角抓手都不显示。

**ResizeHandle** 整块容器拖动改尺寸时用：放进 `position: relative` 的容器。`edge: "top" | "bottom"` 改高度（贴底的输入框用 top），`"left" | "right"` 改宽度（靠右的侧栏用 left，贴边一整条竖线）；`targetRef`（默认父元素）、`min`、`max`（默认视口高 / 宽的 60%）、`height` / `width`（初始 px）、`onResize(px | null)`（松手 / 键盘 / 双击复原时回调，复原为 null）、`onResizing(px | null)`（拖动途中每动一下回调，键盘、复原也回调一次，旁边区域同步让位用）、`cssVar`（如 `"--bot-side-w"`：把当前尺寸写进这个 CSS 变量，复原时删掉，初始尺寸也写）+ `cssVarRef`（写在哪个元素上，默认 target）、`label`。键盘 ↑↓ / ←→、Home / End。一条边一个，不要两边都放。

**Select** `options: [{ value, label, desc, icon, disabled, group, level }]`（`group`：相邻同组的选项归到一个小标题下；`level`：缩进层级 1、2…，如库 › 文件夹 › 子文件夹，按钮上只显示 label）；`value` / `defaultValue`；`onChange(value)`；`placeholder`；`size`；`block`；`disabled`；`loading`（选项还在取时列表里显示「加载中」）。

**InlineSelect** 句子里的选择，读起来像一个词：「我想要一个 [在窗口外 ▾]、[完整显示 ▾] 的侧边导航坞」。主题色文字 + 小箭头，没有框，悬停淡底 + 下划线。`options`（同 Select）；`value` / `defaultValue` / `onChange`；`aria-label`（读屏读「标签, 当前值」）；`disabled`；`placeholder`。列表、键盘（↑↓ Enter Esc）和 Select 相同。

**Combobox** 可输入搜索的选择器。`options`（同上，可加 `keywords` 参与搜索）；`value` / `defaultValue` / `onChange`；`filter(option, query)`；`emptyText`；`placeholder`；`size`；`block`；`loading`（远端搜索进行中，列表里显示「加载中」，没结果时代替「没有匹配项」）。

**TagInput** `value: string[]` / `defaultValue` / `onChange`；回车或逗号添加、退格删最后一个；`max`；`validate(text)` 返回 `false` 时不加；`placeholder`；`invalid`。

**Switch** `checked` / `defaultChecked` / `onChange(bool)`；`size`：`"md" | "sm"`；`disabled`。要给 `aria-label`。

**SwitchField** `label` + `Switch` 的全部 props，开关带文字。

**Checkbox** `checked` / `defaultChecked` / `onChange(bool)`；`indeterminate`；`disabled`；children 是文字；`desc` 是文字下的说明。

**RadioGroup** `options: [{ value, label, desc, disabled }]`；`value` / `defaultValue` / `onChange`；`row`（横排）；`disabled`。

**Segmented** 2–6 项的分段选择，选中滑块会滑过去。`options: [{ value, label, icon, title, disabled, id, controls }]`（只有图标时给 `title`）；`value` / `defaultValue` / `onChange`；`size`；`block`；`disabled`（整组）。超过 4 项放不下时横向滚动，选中项自动滚进来。`role: "tablist"`：当标签页切换用，各项是 `tab`（`id` / `controls` 写到 `id` / `aria-controls`）。`labels: "selected"`：只有选中项显示文字，其余只剩图标（`label` 做读屏名称和提示），切换时宽度过渡。

**Slider** `value` / `defaultValue` / `onChange(number)`；`min`、`max`、`step`。

**Dropzone** 拖放或点选文件。`onFiles(File[])`（上传由页面自己做）；`accept`；`multiple`（默认 true）；`compact`（一行）；`disabled`；children 替换默认文字。

## 布局

**PageHeader** `title`；`desc`；`icon`；`actions`（右侧按钮）；`onBack`（左侧出现返回按钮）。

**HeroHeader** 侧栏打开的大页（扩展、知识库、自动化、插件、团队）的两行大标题：第一行 `lead` + 荧光笔划过的页名 `title` + 图标小卡 `icon`，第二行 `tail`；`accent`：`"violet" | "indigo" | "blue" | "teal" | "green" | "amber" | "orange" | "pink" | "magenta"`（读 `--qu-accent-*`）或任意 CSS 颜色，不给用主题色；`art`：内置插图 `"ext" | "kb" | "auto" | "plug" | "team"` 或任意元素（容器窄于 760px 时隐藏）；`level`（标题层级，默认 1）；`children` 是标题下面那一行（Tabs、搜索、主按钮），两端对齐；`barSpace`（这一行的下边距，数字 px 或 CSS 长度，默认 4px；页头在 flex 列里外边距不合并，想让下一节上边距直接接着这一行算就给 0）。`top`（大标题上面留一行工具行：`true` = 22px，数字 = px；Mac 窗口 `:root[data-platform="darwin"]` 里再加 `--dsh-frame-top-clearance`。五个大页都给 `top`，大标题起始高度就一样，不用各自补 padding-top）；`tools`（放进那一行的元素，靠右、垂直居中，高过这一行时上下溢出、不挤大标题；给了等于 `top: true`）；`drag`（Mac 窗口里整块页头可拖窗口，按钮 / 输入框 / 标签等可交互元素除外；同时带 `data-window-drag`）。**PageArt** `{ kind, accent }` 单独取插图；`ui.PAGE_ART_KINDS` 是全部名字。

**Tabs** `items: [{ value, label, count, icon }]`；`value` / `defaultValue` / `onChange`。下划线会滑到选中项。`variant: "pill"`：胶囊筛选（选中项浅底加粗、没有下划线、放不下换行），替代页头的 qph-pill。`size: "sm"`：紧凑档（字小一号、左右内边距 8 / pill 10，pill 高 28），放得下一排五六个（⌘K 面板底部）。

**Card** `icon`；`title`；`desc`；`extra`（右上角，如开关）；`footer`（底部按钮）；children 是正文；`elevated`（带投影）；`interactive`（整卡可点）+ `selected` + `onClick`（做单选卡）；`ellipsis`（标题、说明各一行，放不下省略）。透传 `ref`、`role`、`tabIndex`、`id`、`onKeyDown` / `onFocus` / `onBlur`、`aria-*`、`data-*`、`disabled`；给了 `role` 时不再自动写 `aria-pressed`。成组单选优先用 **RadioCards**。
- `interactive` 又有 `extra`（且没传 `role`）时：卡面由标题里的按钮覆盖（点卡面 = `onClick`，读屏名是 title，没有文字标题时给 `aria-label`），`extra`、正文和底部里的控件浮在上层各自可点、可 Tab，不会 button 套 button；可加 `disabled`。卡面按钮的 `aria-describedby` 自动指向 `desc`（读屏读完标题接着读说明 / 「出错：…」状态行；另传了 `aria-describedby` 时两个都挂）。没有 `extra` 时和以前一样整卡是一个按钮。
- `ellipsis` 时 `desc` 里的 **Status** 也一起单行省略（不用再写 `.qu-status{max-width:100%}`）。

**RadioCards** 单选卡组（行业卡、提问选项）。`options: [{ value, title, desc, icon, children, disabled }]`；`value` / `defaultValue` / `onChange`；`deselectable`（再点已选的卡取消，值变 `null`）；`multiple`（多选，checkbox 语义，值是数组）；`columns`（固定列数，不给按 `minWidth`，默认 180，自动排）；`disabled`；`aria-label`。焦点只停在一张卡上，方向键按网格移动（单选时同时选中），Home / End。

**SectionTitle** 小节标题：卡片上方那行加粗的字（设置页「界面样式」「版本信息」…），`actions` 放同一行右边，`as` 默认 h3。一个页面里几张卡片各有标题时用它，不要把标题写进卡片里。

**SettingsGroup** `title` + 若干 `SettingsRow`；`strong`（组标题用 SectionTitle 的样子，设置页的小节都用它）；`desc`（组说明，标题下一行）；`plain`（嵌进 dsh 列表 / 别人的面板：没有外框和底色，行没有左右内边距，每行下面一条线）。

**SettingsRow** `title`；`desc`；`icon`（左边 18px 描边图标，没有底；有说明时对着标题那一行；不给就不占位）；`avatar`（头像、设备图这类大块，和文字整体上下居中，不用 icon 位）；`control`（右侧控件或文字）；`onClick`（整行可点，自动带箭头；`chevron: false` 去掉箭头）；`stacked`（控件另起一整行，宽控件用）；`error`（说明下面的红字，行内错误）；`plain`（单独嵌进 dsh 列表时用，效果同 plain 组）。

**List / ListItem** `ListItem`：`icon`；`title`；`desc`；`meta`（右侧时间等）；`actions`（悬停时出现、替换 meta；没悬停时仍在 Tab 顺序里，键盘聚焦到行或按钮时显出，触屏上常显）；`selected`；`onClick`；`disabled`；`role`（默认可点时 `option`、否则 `listitem`，可改 `button` / `link` / `menuitem` / `row`…；只有 option / tab / row / gridcell / treeitem 才写 aria-selected）；`wrap`（标题和说明折行显示全）；`metaPlacement: "end"`（默认）`| "below"`（时间放在说明后面另起一行；没有说明时紧跟标题）；`align: "start"`（默认，多行行的图标、右侧 meta / actions 贴顶）`| "center"`（垂直居中，如右侧 › 箭头）；`htmlTitle`（原生悬停提示）；其他 props（`data-*`、`aria-*`、`id`、事件）透传到行上。`List`：`role`（默认 `list`，可选中时传 `"listbox"`）、`aria-label` / `aria-*` / `id` / `data-*` / 事件都透传。
- `hit: true` + `onClick`：整行鼠标可点，但行本身不加 role（默认 `listitem`）/ tabindex——标题做成按钮（盖住整行），键盘只 Tab 到这个按钮，`actions`（及说明 / meta 里的控件）浮在上层各自可点，不会按钮套按钮。按钮的 `aria-describedby` 指向 `desc`；`selected` 时按钮带 `aria-current`；`disabled` 时按钮禁用。有 `actions` 的可点行（知识库文件夹行）用它，替代 onClickCapture + 自做按钮。

**NavRow** 侧栏导航行（会话、助手、群聊）。`avatar`；`title`；`tags`（标题后的小标签）；`desc`（第二行，单行省略）；`status: "busy" | "waiting" | "error" | "offline"`（第二行前面的状态点：呼吸 / 黄 / 红 / 灰）；`time`；`unread`（数字角标，`true` 是小点）；`menu`（Dropdown 的 items，右上角「更多」按钮）或 `actions`（自定义元素）；`menuLabel`；`active`（aria-current="page"）；`onClick` 或 `href`；`size: "md"`（48）`| "lg"`（56）；`disabled`。主体是按钮，菜单按钮在旁边不嵌套；悬停 / Tab 到时盖住时间出现，未读角标常在。

**NavSection** 侧栏里可收起的一段（「助手」「群聊」）。`title`；`count`（收起时显示）；`open` / `defaultOpen`（默认 true）/ `onOpenChange`；`action`（右侧，如新建的 IconButton）；children 是行，也可以是 `(open) => 行`（收起时只返回正在看的、有未读的）。

**Collapse** `items: [{ key, title, extra, content, disabled }]`；`value` / `defaultValue`（打开的 key 数组）/ `onChange`；`accordion`（一次只开一个）；`bordered`（默认 true）。

**Disclosure** 单个折叠块。`title`；`extra`；`open` / `defaultOpen` / `onOpenChange`；`bordered`；`disabled`；`flush`（正文不缩进，和标题行左边对齐；`Collapse` 也可传 `flush`）。

**Steps** `items: [{ title, desc, status }]`；`current`（进行中的下标，之前的自动算完成）；`status` 可单独写 `"error"`；`direction`：`"horizontal" | "vertical"`；`size`：`"md" | "sm"`。

**Timeline** `items: [{ key, time, meta, title, desc, tone, icon }]`；`tone`：`neutral | primary | ok | warn | danger`；`meta`（时间后面的补充：来源、操作人，用 · 隔开）；`layout: "inline"`（默认，时间在标题右边，放不下整段折到下一行）`| "stacked"`（时间和 meta 在标题下面一行，长元信息用）。

**Descriptions** `items: [{ label, value, copy }]`（`copy: true` 时值后面带复制按钮，值必须是文字）；`columns`（1–3）；`labelWidth`（默认 96）；`bordered`。

**Divider** `label`（中间带文字）。

**Feature / FeatureGrid** 一条卖点：图标小块 + 标题 + 说明（官网、引导页、新功能介绍）。`Feature`：`icon`；`title`；children 是说明；`layout`：`"row"`（默认，图标在左）`| "stack"`（图标在上）；`accent`：`violet | indigo | blue | teal | green | amber | orange | pink | magenta` 或任意 CSS 颜色，默认主题色。`FeatureGrid`：`columns` 1–4（默认 3；≤900px 最多 2 列，≤600px 1 列）。设置页的说明不用它，用 `SettingsRow`。

**Table** 基础表格。`columns: [{ key, title, align: "left" | "center" | "right", width, minWidth, ellipsis, render(row, i), className }]`（值默认取 `row[key]`）；`data`；`rowKey`（字段名，默认 `"key"`，或 `(row, i) => key`）；`empty`（没有行时，默认「暂无数据」，可放 `Empty`）；`size: "md" | "sm"`（紧凑）；`bordered`（外框 + 表头底色）；`stickyHeader` + `maxHeight`；`onRowClick(row, i)`（整行可点，Enter 也行；行里的按钮记得 `stopPropagation`）；`aria-label` / `caption`（表名，caption 只给读屏）。放不下时横向滚动，滚动区可聚焦。`stackBelow`（px）：表格自己的容器宽度（不是视口，插件页嵌在窗口里也对）窄于它时改成卡片堆叠——每行一张卡，每格前面是列标题；列上 `stackLabel: false` 让这一格不带标签、占满一行（名称放第一列会加粗当卡片标题；操作列也这样），`stackLabel: "文字"` 换标签。堆叠时表格元素带显式 role，读屏仍按表格读。

**Breadcrumb** 路径。`items: [{ key, label, href, onClick, icon, title, props, dropOver }]`，最后一项是当前位置（默认不可点）；`props` 原样透传到这一项的元素上（拖放目标的 `onDragOver` / `onDragLeave` / `onDrop`、`data-*` 等；折进「…」的项不透传），`dropOver: true` 画成「拖到这里」高亮；`lastClickable`（最后一项有 `href` / `onClick` 时也可点，仍标 `aria-current="page"`）；`current={false}`（最后一项不是当前位置，如在搜索结果里：不标 aria-current，按普通项画）；`maxItems`（超过时中间折成「…」菜单）；`separator`（默认 ›）。每项最长 16em，超出省略。

**Carousel** 轮播，每个子元素一页（页高取最高的一页）。`direction`：`"horizontal"`（默认）`| "vertical"`；`effect`：`"slide"`（默认）`| "stack"`（叠牌：当前页在前，后面 1–2 张往上（横向时往右）错开露出、略窄、变淡；翻页时整叠动）；`index` / `defaultIndex` / `onIndexChange`；`loop`；`autoplay` + `interval`（默认 4000ms；悬停、焦点在里面、拖动中、页面隐藏、减少动效时暂停）；`arrows`（上一页 / 下一页圆按钮）；`indicator`（默认 true，圆点，竖向时在右侧）；`height`；`peek`（叠牌露出的距离，默认 12px）；`aria-label`。
- 拖动吸附（超过 20% 或甩动翻页，拖动后的 click 会被吞掉）；滚轮 / 触控板（一次手势翻一页，不循环时到头把滚动还给页面）；聚焦后 ← →（竖向 ↑ ↓）、Home / End。
- 非当前页 `inert` + `aria-hidden`。叠在后面的页带 `data-behind`，可以用它只露空白卡面。
- 竖向叠牌：往下拖 / ↓ / 向下滚 = 下一张（当前牌往下离开）。

**Drawer** 侧滑面板。`open`；`onClose`；`title`；`footer`；`side`：`"right"`（默认）`| "left" | "bottom"`；`width`（左右时，默认 420）；`closable`；`initialFocus`（选择器）。Esc、点遮罩关闭，焦点锁在里面。
- `phoneSide`：手机上（触屏为主 + 宽 ≤ 640）改从哪边出，默认 `"bottom"`；`false` 时始终按 `side`。从底部出时顶上有抓手，按住抓手 / 标题栏往下拖关闭（要有 `onClose`）。
- `zIndex`：同 Dialog。

## 反馈

**Dialog** `open`；`onClose`；`title`；children 是正文；`footer`；`width`（默认 420）；`closable`；`initialFocus`；`aria-label`（没有 title 时）；`zIndex`（数字，见下）；`scrimClassName`。子元素加 `"data-autofocus": ""` 可指定打开时的焦点。
- `cover`：标题上方的头图区（活动 / 权益弹窗），元素由调用方给（标题文字，可带背景图）。组件负责布局：贴顶、上圆角、最小高 120、默认淡主题色底；`coverStyle` / `coverClassName` 改背景（如 `{ backgroundImage: "url(…)" }`）。有 cover 时关闭按钮浮在右上角，没给 `title` 就不画标题行（cover 当作对话框名称）。
- 层级：遮罩默认 `var(--qu-z-modal)` = 1010，压在 dsh 设置模态（1000）上面，从设置页打开的框不用再写 `.qu-scrim:has(…){z-index:…}`。给了 `zIndex` 就用它，打开期间浮层 / 提示 / 轻提示（`--qu-z-pop / tip / toast`）自动抬到它上面。
- 没有 `footer` 时正文自带底部留白。
- 正文里直接放 `SettingsRow`（标题 + 灰色说明，说明里可放 `Link`，右侧 `Button size="sm"`）会和正文左右对齐。`footer` 里第一个不是按钮的元素（说明、`Status`）靠左，其余靠右。

**WhatsNew** 新功能介绍：Dialog + 竖向叠牌 Carousel。`open`；`onClose`；`items: [{ media, version, title, body }]`（`media` 是放进顶部圆角区的元素，图 / 视频 / 插画，按 16:9 铺满；`body` 里可以放 `InlineSelect`）；`index` / `defaultIndex` / `onIndexChange`（非受控时每次打开从 defaultIndex 开始）；`width`（卡片宽，默认 640）。卡片右侧上下两个圆按钮和 ↑ ↓（← →、PageUp / PageDown）翻页，右上角关闭，Esc 关闭。不要再加说明文字。

**ConfirmDialog** `open`；`title`；children 是后果说明（只在这里说一次）；`confirmText` / `cancelText`（默认确定 / 取消）；`danger`；`onConfirm`（可返回 Promise，期间按钮转圈；失败时错误信息显示在框里）；`onCancel`。
- `busy`：外部控制「进行中」（给了就以它为准）；进行中不能取消，Esc / 点遮罩都不关。`busyText`：进行中确认按钮上的文字，同时读屏播报。
- `error`：框内错误（文字或元素），不给时显示 `onConfirm` 抛出的 `message`。
- `confirmInput`：要用户照着输入的文字（如库名），输对了确认按钮才可点，回车也能确认；`confirmInputLabel` 改说明（默认「输入「…」以确认」）。
- `confirmDisabled`：确认按钮先禁用（如先在框里选人，选了才可点）；这时初始焦点不放在确认按钮上（在框本身，框里控件写 `data-autofocus` 可先拿焦点）。
- `className` / `scrimClassName` / `zIndex` / `palette` / `mode` 透传给 Dialog。

**Dropdown** `trigger`（一个按钮元素）；`items: [{ key, label, icon, desc, shortcut, danger, disabled, checked, dot, external, children, onSelect } | "-" | { group: "标题", desc }]`；`onSelect(key)`；`placement`：`"start" | "end"`；`width`。
- `{ group, desc }`：组标题下一行小字说明（「选了的电脑之间自动同步技能」）；不给 `desc` 和原来一样。
- `shortcut`：字符串，或按键数组 `["⌘", ","]`（画成一格一格的键）。`dot: true` 图标右上角红点（有新东西）；`external: true` 右侧 ↗（会打开网页 / 跳出去）。
- `children`：子菜单（只支持一层），悬停或 → 打开，← / Esc 收回。带子菜单的项还可以写 `search: true | "占位文字"`（顶部搜索框，按 label / desc / `keywords` 过滤）、`header`（顶部自定义元素）、`footer: [项]`（底部固定操作，如「管理插件」）、`width`、`maxHeight`（默认 420，列表在中间滚动）、`empty`（搜不到时的文字）。
- 设置类入口（语言、明暗、主题）放子菜单，不要堆在一级菜单里；「退出登录」放最后，前面加 `"-"`，用 `danger`。
- 开关与位置：`open` / `defaultOpen` / `onOpenChange(open, reason)`（受控 / 非受控）；`reason`：打开时是 `"trigger"`（点 / 键盘打开触发按钮），关闭时是 `"trigger"`（再点触发按钮）`| "outside"`（点外面；底部菜单点遮罩）`| "escape"` `| "blur"`（Tab 等让焦点移出）`| "select"`（选了一项，或 `actions` 里 `close: true` 的按钮）`| "close"`（`render` 里调 `close()`）`| "cancel"`（底部菜单的取消块）。例：只在 `"escape"` 时把焦点还给按钮。受控时调用方自己改 `open` 不会回调。`side`：`"bottom"`（默认）`| "top"`（侧栏底部的账号菜单用 top），放不下自动翻到另一边；`maxHeight`；`className`；`aria-label`。
- `data-*`：透传到浮层（底部菜单时在面板上）；`popRef`：拿到浮层节点（量尺寸、做宽高过渡），关闭后置 `null`。
- 主题：浮层从触发按钮往上找 `data-qu-palette` / `data-qu-mode`；打开期间 `<html>` 上的主题变了（跟随系统切明暗）或外层 `ThemeRoot` 换了，已打开的菜单（含子菜单、底部菜单）跟着变。Popover、Select、ContextMenu 同样。
- 插槽：`header`（顶部固定区，如用量）；`content`（列表上方的任意内容，能放表单：焦点在里面的输入框、按钮上时方向键 / 回车交给它们，触发按钮上按 Tab 进去，Tab 在菜单里转）；`footer`（底部固定区：元素，或 `[项]`——方向键能走到）。只有 `content` 没有 `items` 时是一个面板（`role="dialog"`，打开时焦点进去，如模型面板）。
- 项的更多写法：`radio: true` + `checked`（`menuitemradio`，切设备 / 切配置）；`desc` 第二行（状态）；`meta` 右侧灰字（用时、数量），`metaTone: "primary" | "ok" | "warn" | "danger"` 让它带强调色（「连接」这类可点提示）；`keepOpen: true` 选了不关；`actions: [{ key, label, icon, onClick(item), danger, disabled, hover, close }]` 行右侧独立按钮（不会 button 套 button），`hover: true` 只在悬停 / 键盘高亮时出现（触屏一直显示），默认点了不关菜单；键盘在高亮行上 → 走到按钮、← 回来、回车执行。
- 不能选的自定义行（方向键跳过）：`{ key, input: { value, defaultValue, onValueChange, onSubmit(value), onCancel, placeholder, maxLength } }` 行内输入（新建 / 重命名，出现时自动聚焦，回车提交，Esc 取消且不关菜单）；`{ key, confirm: { message, confirmText, cancelText, danger（默认 true）, busy, onConfirm, onCancel } }` 行内确认块（出现时焦点在「取消」，Esc = 取消）；`{ key, render: ({ close }) => 元素 }`。确认块 / 输入框收起后焦点回到触发按钮。
- `sheet`：`"auto"`（默认：触屏窄屏 `(pointer: coarse) and (hover: none) and (max-width: 640px)`，即手机 App 的网页层，改用底部 ActionSheet）`| true | false`；`sheetTitle`。底部菜单里子菜单点进去、有返回。

**ContextMenu** 包住一块区域，右键或 Shift+F10 弹出。`items`（同 Dropdown，也可以是返回 items 的函数）；`onSelect`；`disabled`。
- `shouldOpen(event)`：返回 `false` 这次不弹（交给系统菜单或别的处理）。`onOpenChange(open, { x, y, event })`：开关时通知（给被右键的东西加高亮）；开着时包裹层带 `data-open`。`onClose`。
- 受控：给 `point`（`{ x, y }` 或 `null`）由调用方决定开关和位置（`open` 可选），关闭时调 `onClose`；这时右键只回调 `onOpenChange(true, { x, y, event })`。可以不包 children（长按、按钮里用代码打开）。

**Popover** 浮层基础（Dropdown / Select 都用它），自己拼浮层时用。`open`；`anchorRef`（元素的 ref，或带 `getBoundingClientRect` 的虚拟锚点）；`onClose(reason)`（点外面 `"outside"`、Esc `"escape"`、焦点移出 `"blur"`）；`side`：`"bottom"`（默认）`| "top"`；`placement`：`"start"`（默认）`| "end"`（水平对齐）；`matchWidth`；`role`（默认 `"menu"`，自绘内容用 `"dialog"`）；`autoFocus`（打开时焦点给浮层本身）；`popRef`；`style` / `className`。
- 放不下翻到另一边；两边都放不下放在空间大的一边并限高滚动。范围是可见视口（`visualViewport`，手机软键盘弹起时跟着变）减安全区（`env(safe-area-inset-*)`）。内容变了大小会重新定位。
- 里面再开的浮层（如 Select 的选项列表，挂在 body 上）点了不算点在外面；叠着几层时 Esc 只关最上面那层。关掉后焦点还给打开前的元素。

**Tooltip** `content`；`shortcut`；`delay`（默认 400ms）；children 是一个元素。
- `placement`：`"top"`（默认）`| "bottom" | "left" | "right"`，放不下翻到对面。`followCursor`：跟着鼠标走。
- 受控 + 虚拟锚点：`open` + `anchor`（元素、ref，或带 `getBoundingClientRect` 的对象），可以不包 children——一个 Tooltip 服务几百个格子（热力图）。
- `nativeTitle`：不画浮层，只给子元素加原生 `title`（压在原生 WebView 上时用，自绘浮层会让 WebView 截图闪烁）。IconButton 写 `tooltip: "native"`。
- 触屏不显示。子元素是开着的弹出菜单触发器（`aria-haspopup` + `aria-expanded="true"`）时不显示，免得盖住菜单；只有 `aria-expanded` 的展开 / 收起开关照常显示。

**toast / ToastHost** `ui.toast(message, { tone, action: { label, onClick }, duration })`，`tone`：`neutral | ok | danger | warn | info`；返回 id，可用 `ui.dismissToast(id)` 收起。页面根部放一个 `h(ui.ToastHost)`；挂了几个也只有最先挂上的那个画（它卸了轮到下一个），不会重复显示。`h(ui.ToastHost, { fallback: true })` 排在普通宿主后面，只在页面上没有别的宿主时才画。
- `actions: [{ label, onClick, keepOpen }]` 多个操作（「查看」「撤销」），点了默认收起这条。
- `duration: 0`（或 `Infinity`）常驻，带关闭按钮（`closable: false` 不要）。
- `anchor`：元素或 ref，贴着它显示（默认在它上方居中，如输入框上方）；`placement`：`"top" | "bottom"`（有 anchor 时相对它，没有时整页顶部 / 底部，默认底部）。每个位置最多同时 3 条。
- `ui.updateToast(id, { message, tone, actions, duration … })` 改还在的那条（「正在存…」→「已存到知识库」+ 查看 / 撤销），给了 `duration` 重新计时。
- 读屏：宿主常驻两个隐藏播报区（`role="status"` 礼貌、`role="alert"` 立即）。新的一条、或 `updateToast` 改了 `message` / `tone` 时，把文字写进对应的区，每句只播一次；`tone: "danger"` 立即播报，其余礼貌播报。看得见的那摞不是播报区（不会重复播）。

**Coachmark** 带箭头的常驻提示气泡，指着某个元素（「点这里重新打开」）。`anchor`（元素或 ref）；`open`（默认 true）；`placement`：`"bottom"`（默认）`| "top" | "left" | "right"`；`title`；children；`onDismiss`（点气泡任意处、× 或焦点在气泡里按 Esc 时调）；`dismissLabel`（× 的读屏文案，默认「知道了」）。不抢焦点，位置跟着锚点走。层级 `--qu-z-coach`（990，任何模态层打开时被盖住）；锚点在 Dialog / Drawer 里时自动浮到那一层上面。

**ActionSheet** 手机底部菜单（外观同移动端：圆角块 + 单独的取消块）。`open`；`onClose`；`title`、`description`（删除确认写一句后果）；`actions: [{ key, label, icon, desc, danger, disabled, checked, onClick }]`，或 `items`（Dropdown 格式：分组、`"-"` 分块、一层 children 点进去、radio / meta / actions、行内输入 / 确认块）；`header` / `content`；`cancelText`（`false` 不要取消块）；`onSelect(key, item)` / `onAction(key)`；`onClose(reason)`：`"select" | "escape" | "outside" | "cancel" | "close"`；`popRef`、`data-*` 落在面板上。Esc、点遮罩关闭，焦点锁在里面，↑↓ 在项间移动。桌面组件在手机网页层里时 Dropdown 会自动用它。

**Notice** 卡片式提示。`tone`：`neutral | info | ok | warn | danger`；`title`；children；`action`；`icon`（`null` 不要图标）；`onClose`（给了右侧出关闭按钮）；`closeLabel`（关闭按钮的读屏文字，默认「关闭」）。`tone: "danger"` 是 `role="alert"`（立即播报），其余 `role="status"`。

**Banner** 贴在页面 / 面板顶部的通栏。`tone`；children；`action`；`onClose`；`icon`。

**Tag** `tone`：`neutral | primary | ok | warn | danger | info`；`size`：`"md" | "sm"`；`round`；`outline`；`dot`；`icon`；`onClose`（带移除按钮）+ `closeLabel`（移除按钮的读屏文案，默认「移除」，如「取消引用」）；`onClick`（标签可点，和移除按钮并排，不会按钮套按钮）+ `pressed`；`disabled`（变灰，可点部分和移除按钮都禁用）；`dot: "busy"`（圆点闪烁表示正在处理，减少动效时不闪）；`title`。

**Badge** `count`；`max`（默认 99）；`dot`；`tone`：`danger`（默认）`| primary | neutral | warn`（黄点 / 黄底，提醒用）。

**Status** 状态点 + 文字。`tone`：`idle | ok | warn | danger | busy`（busy 会呼吸）。最宽不超过所在容器（`max-width: 100%`）；放在 `ellipsis` 的 Card 说明里时文字单行省略。

**Progress** `value`（不传就是不确定进度）；`max`；`size`：`"md" | "sm"`；`tone`：`danger | warn`。

**Skeleton** `width`、`height`、`radius`。**ShimmerText** 流光文字，用于「正在…」。

## 内容

**FileCard** `name`（扩展名决定图标颜色）；`size`（字节，自动换算）；`meta`；`thumb`（图片地址）；`progress`（0–100，上传中）；`status: "error"` + `onRetry`；`actions`；`onRemove`；`onClick`；`compact`。

**CodeBlock** `code`；`title` 或 `language`（显示在头部）；`copyable`（默认 true）；`wrap`；`maxHeight`；`diff`（code 是统一 diff，按行着色：+ 绿、- 红、@@ / 文件头淡；复制的仍是原文）；`renderCopy({ code })`（换掉复制按钮，移动端用）。**Code** 行内代码。

**CopyButton** `text`（字符串或返回字符串的函数）；`label`（给了就显示文字按钮）；`size`；`variant`；`onCopied`。`manualCopy`（默认 true：所有方式都复制不了时，按钮旁弹出已全选文字的小框让用户自己复制；false 只提示失败）。`ui.copyText(text, { select })` 返回 Promise<boolean>：依次试剪贴板 API → `execCommand` → Qiao 外壳（`qiao:copy:<文本>`，WKWebView / WebView2 的原生剪贴板）；全失败时把 `select` 元素里的文字选中。`ui.selectText(el)` 单独选中一个元素的文字。

**dom.button / dom.icon**（给 dsh 页面这类不在 React 树里的地方）`ui.dom.button({ variant, size, icon, iconRight, label, ariaLabel, title, onClick, disabled, round, block, className })` 返回 `<button>`，类名和属性同 `Button`；`icon` 可以是 `Icons` 里的名字（`"ChevronLeft"`）、Node 或 SVG 字符串；`btn.update({ … })` 改文字 / 状态。`ui.dom.icon("Plus")` 返回 `<svg>`；`ui.dom.iconSvg("Plus")` 返回 SVG 文本，`ui.dom.iconMask("Plus")` 返回 `url("data:…")`（画到别人元素的伪元素上：`mask-image` + `background-color`）。

**Avatar** 没有 name 也没有 src 时画通用人像图标；`name`（取首字）；`src`；`size`（默认 28）；`square`；`color`。**AvatarStack** 头像叠放。

**AvatarPicker** 预设头像单选格（新建助手）。`options: [{ value, label, avatar, src, name, color, disabled }]`——每格显示 `avatar`（任意元素，如动态头像）→ `src` 图片 → 按 `name` 生成的方形 Avatar，`label` 做读屏名称和提示；`value` / `defaultValue` / `onChange`；`size`（格子边长，默认 48）；`rows`（最多显示几行，多了滚动）；`actions: [{ key, label, icon, onClick }]`（排在最后的操作格，如「随机生成」）；`disabled`；`aria-label`。方向键按网格移动并选中。

**Kbd** 快捷键键帽。**Empty** `icon`；`title`；children；`action`；`bordered: true | "solid" | "dashed"`（虚线框：页面 / 列表里的空区域，不用再套 Card）；`maxWidth`（说明最大宽，默认 320px，窄栏外的大空区可传 420）。

**Markdown** 正文渲染（Bot 回复、预览）。`text`（或字符串 children）；`streaming`（流式中，未闭合的代码块照样显示）；`breaks`（单个换行也换行，默认按 CommonMark 当空格）；`onLinkClick(href, event)`（接管点击，要拦就 `preventDefault`）；`linkTarget`（外链 target，默认 `_blank`）；`renderLink({ href, title, children })` / `renderImage({ src, alt, title })` / `renderCode({ code, language })`（自定义渲染，地址已过白名单）；`protocols`（链接允许的协议，默认 `["http:", "https:", "mailto:", "tel:"]`）/ `imageProtocols`（默认 http / https，另允许 data:image）。支持标题、段落、强调、删除线、行内代码、代码块（CodeBlock）、链接 / 裸网址、图片、列表（嵌套、任务列表）、引用、表格（Table 样式）、分隔线；原始 HTML 一律当文字显示（只认 `<br>`），不在白名单的链接 / 图片只显示文字。不依赖第三方库。

## 对话外观

对话页用的几块外观，是类不是组件：`qu-composer`（输入卡，`data-tone="teal"` 是计划模式）+ `qu-composer-body`（文字区下的虚线）、`qu-editable` / `qu-editable-placeholder`（可编辑文字区和占位）、`qu-bubble`（用户气泡）、`qu-activity-row`（「读了 3 个文件」这类一行灰字，`data-tone="subtle"` 更淡）+ `qu-activity-guide`（展开后左侧细竖线）。

**ui.skin.css(名字, 选择器, 选项)**：给拿不到组件、只能改外形的元素（dsh 画的输入框按钮、气泡、过程行）套 qiao-ui 的外观。返回 CSS 文本，插件自己放进 `<style>`。规则从 components.css 里对应的类直接挑出来、换掉选择器，包括悬停、按下、展开、禁用这些状态，所以库改了外观，套用的地方跟着变。**不要在插件里抄 qiao-ui 的样式值。**

- 名字：`button`（选项 `variant`、`size`、`iconOnly`、`tone`、`round`，默认 secondary / md）、`composer`（`tone`）、`composer-body`、`editable`、`editable-placeholder`、`bubble`、`activity-row`（`tone`）、`activity-guide`；设置行 `settings-row`（`stacked`；`divider` 是行间那条线，配 `base: false` 套在「上面还有行」的元素上）+ `settings-row-text` / `settings-row-title` / `settings-row-desc` / `settings-row-control`（`stacked`），下拉按钮 `select-trigger`（`size`）+ `select-chev`（`open`：展开时转过来，套在展开态的箭头上）；小节标题 `section-title`；行左边的图标 `settings-row-icon`（可套在伪元素上；`withDesc`：有说明的行里对着标题那一行，偏移用 `--qu-row-title-lh` 算）、卡片框 `settings-box`，`settings-row-control` 的 `icon`（另起一行的控件让出图标那一格）；输入框 `input`（`size`）；卡片外框 `card`（`interactive` 悬停、`selected` 选中：套在对应状态的元素上）；标签 `tag`（`tone`、`size`、`outline`、`round`，也能套在 `::after` 上）；列表 `list` + 行 `list-item`（`clickable` 悬停和焦点环、`selected` 选中底色：配 `base: false` 套在选中的元素上、`wrap` 折行）+ `list-item-icon` / `list-item-text` / `list-item-title` / `list-item-desc`（各有 `wrap`）；标签页 `tabs`（`variant`）+ `tab`（`variant`；`selected`：配 `base: false` 套在选中的那项上，如 `[aria-pressed="true"]`）。`ui.skin.names()` 列出全部。
- 选择器只能一个（不带逗号）；要压过宿主的样式就把选择器写重一点（属性写两遍）。
- `base: false` 只出选项那一层：`ui.skin.css("composer", CARD + ":has([data-plan=on])", { base: false, tone: "teal" })`。
- 名字、选项、取值写错会抛错，不会悄悄出空样式。
- 只换外形，不碰结构：宿主的布局、显示隐藏、字号设置（如 dsh 的 `--dsh-content-font-*`）照旧在插件里写。

## 动效

**Presence** `show`；children 是一个元素（或 `(state) => 元素`），会拿到 `data-state="open" | "closed"`，隐藏时先播完退场再卸载。现成效果类：`qu-anim-fade`、`qu-anim-scale`、`qu-anim-slide-up`。`ui.usePresence(show, ref)` 是底层 hook。

用户在系统或 Qiao 里选了「减少动态效果」时，所有动画自动变成瞬时，不用插件处理。

## 主题和语言（一般插件用不到）

Qiao 自己负责：`ui.applyAppearance({ palette, mode, motion })`、`ThemePicker`、`PaletteCards`（外观页的主题色卡片：每个色板一张迷你窗口缩略图 + 单选圈 + 名字，radiogroup，方向键切换；`value` / `onChange` / `palettes`）、`ModePicker`、`MotionPicker`、`ui.PALETTES`、`ui.setTranslator`。插件里需要局部预览别的主题时才用 `h(ui.ThemeRoot, { palette, mode }, …)`。`ui.useT()` 取组件库自带文案。

## 布局用的变量

间距 `--qu-s-1`…`--qu-s-8`（4、8、12、16、20、24、32px）；圆角 `--qu-r-sm / md / lg / xl / 2xl`；字号 `--qu-fs-xs / sm / md / lg / xl`；行高 `--qu-lh-xs / sm / md / lg / xl`（跟同名字号配对；说明段落、提示卡用 `--qu-lh-sm-loose` / `--qu-lh-md-loose`），不要写 `line-height: 1.5` 这类倍数：12.5px × 1.5 = 18.75，块高带小数，下面的内容出现、消失时会跳半像素；文字色 `--qu-fg`、`--qu-muted`、`--qu-subtle`；底色 `--qu-bg`、`--qu-surface`、`--qu-surface-2`；分隔线 `--qu-border`。

层级：`--qu-z-modal`（1010）、`--qu-z-pop`（1020）、`--qu-z-tip`（1100）、`--qu-z-toast`（1200）。

类别色（不跟主题色变，只分明暗）：强调色 `--qu-accent-violet / indigo / blue / teal / green / amber / orange / pink / magenta`；文件角标 `--qu-file-word / slides / sheet / pdf / text / archive / video / audio / image / code / python / js / ts / html / other`，角标上的字 `--qu-file-on`（旧名 `--qu-on-file` 是别名）；助手头像 `--qu-avatar-0`…`11`、首字 `--qu-avatar-fg`；二维码 `--qu-qr-bg / fg / ok`；品牌 `--qu-brand-dingtalk`、`--qu-brand-dingtalk-on`、`--qu-brand-feishu-bg`；AI `--qu-agent-blue / violet / indigo / text / on`；思考强度 `--qu-effort-low / mid / high / knob`、`--qu-shadow-knob`；媒体 `--qu-media-bg / media-scrim / on-media / media-glass / media-danger`；`--qu-doc-bg`；`--qu-win-close`、`--qu-win-close-on`；通用投影色 `--qu-shadow-color`；黄底上的字 `--qu-on-warn`。
