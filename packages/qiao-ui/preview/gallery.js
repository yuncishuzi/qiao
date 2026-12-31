/* qiao-ui 预览页：每个组件的全部状态 + 用法。只用组件库自己的组件搭。 */
(function () {
	"use strict";
	const ui = window.createQiaoUI(window.React, window.ReactDOM);
	const h = React.createElement;
	const { useState, useRef, Fragment } = React;
	const I = ui.Icons;

	const PALETTES = [
		{ value: "cocoa", label: "巧克力（默认）", hex: "#96502c" },
		{ value: "blue", label: "湛蓝", hex: "#165dff" },
		{ value: "ink", label: "墨黑", hex: "#1c1c1f" },
		{ value: "sandal", label: "檀", hex: "#a34a44" },
		{ value: "iris", label: "靛蓝", hex: "#5b5bd6" },
		{ value: "plum", label: "绛紫", hex: "#7b3f9e" },
		{ value: "pink", label: "玫红", hex: "#cc2f6e" },
		{ value: "amber", label: "琥珀", hex: "#9a6700" },
		{ value: "cyan", label: "青蓝", hex: "#0a7ea4" },
		{ value: "green", label: "翠绿", hex: "#15803d" }
	];

	const SECTIONS = [
		{ group: "基础" },
		{ id: "palettes", label: "主题对比" },
		{ id: "tokens", label: "色板与令牌" },
		{ id: "fixed-colors", label: "类别色令牌" },
		{ id: "button", label: "Button 按钮" },
		{ id: "icon-button", label: "IconButton 图标按钮" },
		{ id: "link", label: "Link 文字链接" },
		{ group: "表单" },
		{ id: "input", label: "Input 输入框" },
		{ id: "select", label: "Select 选择器" },
		{ id: "inline-select", label: "InlineSelect 句中选择" },
		{ id: "switch", label: "Switch 开关" },
		{ id: "checkbox", label: "Checkbox / Radio" },
		{ id: "segmented", label: "Segmented 分段" },
		{ id: "radio-cards", label: "RadioCards 单选卡" },
		{ id: "avatar-picker", label: "AvatarPicker 头像格" },
		{ id: "slider", label: "Slider 滑块" },
		{ id: "combobox", label: "Combobox / TagInput" },
		{ id: "upload", label: "Dropzone 拖放上传" },
		{ group: "布局" },
		{ id: "page-header", label: "PageHeader 页头" },
		{ id: "tabs", label: "Tabs 标签页" },
		{ id: "card", label: "Card 卡片" },
		{ id: "settings", label: "Settings 设置组" },
		{ id: "list", label: "List 列表" },
		{ id: "collapse", label: "Collapse 折叠" },
		{ id: "steps", label: "Steps 步骤条" },
		{ id: "timeline", label: "Timeline 时间线" },
		{ id: "descriptions", label: "Descriptions 键值" },
		{ id: "drawer", label: "Drawer 侧滑面板" },
		{ id: "carousel", label: "Carousel 轮播" },
		{ id: "feature", label: "Feature 卖点" },
		{ group: "反馈" },
		{ id: "tag", label: "Tag / Badge / Status" },
		{ id: "notice", label: "Notice 提示条" },
		{ id: "banner", label: "Banner 通栏横条" },
		{ id: "code", label: "CodeBlock / Copy" },
		{ id: "chat-skin", label: "对话外观 / skin" },
		{ id: "file", label: "FileCard 文件卡" },
		{ id: "dialog", label: "Dialog / Confirm" },
		{ id: "whats-new", label: "WhatsNew 新功能介绍" },
		{ id: "menu", label: "Dropdown 菜单" },
		{ id: "context-menu", label: "ContextMenu 右键" },
		{ id: "tooltip", label: "Tooltip / Toast" },
		{ id: "menu-rows", label: "Dropdown 自定义行 / 面板" },
		{ id: "context-controlled", label: "ContextMenu 受控" },
		{ id: "popover", label: "Popover 浮层" },
		{ id: "tip-more", label: "Tooltip 位置 / 跟随" },
		{ id: "toast-more", label: "Toast 常驻 / 锚定" },
		{ id: "coachmark", label: "Coachmark 引导气泡" },
		{ id: "action-sheet", label: "ActionSheet 底部菜单" },
		{ id: "progress", label: "Progress / Skeleton" },
		{ id: "presence", label: "Presence 进场退场" },
		{ id: "layers", label: "层级 / 全局" },
		{ id: "misc", label: "Avatar / Kbd / Empty" },
		{ group: "组合" },
		{ id: "sample", label: "示例：设置页" },
		{ id: "appearance", label: "示例：外观设置" }
	];

	function Section(props) {
		return h(
			"section",
			{ id: props.id, className: "g-section" },
			h("h2", null, props.title, props.api ? h("code", null, props.api) : null),
			props.desc ? h("p", null, props.desc) : null,
			props.children
		);
	}
	function Demo(props) {
		return h("div", { className: "g-demo" }, props.children, props.code ? h("pre", { className: "g-code" }, props.code) : null);
	}
	function Row(props) {
		return h("div", { className: "g-row", style: props.style }, props.label ? h("span", { className: "g-row-label" }, props.label) : null, props.children);
	}

	/* ------------------------------------------------------------ sections */

	function PaletteTile(props) {
		const { p, mode } = props;
		return h(
			ui.ThemeRoot,
			{ palette: p.value, mode, className: "g-tile", style: { background: "var(--qu-bg)", color: "var(--qu-fg)" } },
			h("div", { className: "g-tile-head" }, h("span", { className: "g-tile-dot", style: { background: "var(--qu-primary)" } }), h("b", null, p.label), h("code", null, mode === "dark" ? "深色" : p.hex)),
			h("div", { className: "g-tile-row" }, h(ui.Button, { variant: "primary", size: "sm" }, "保存"), h(ui.Button, { size: "sm" }, "取消"), h(ui.Switch, { size: "sm", defaultChecked: true, "aria-label": "开关" }), h(ui.Checkbox, { defaultChecked: true }), h(ui.Tag, { tone: "primary", size: "sm" }, "新")),
			h(ui.Segmented, { size: "sm", block: true, defaultValue: "a", options: [{ value: "a", label: "任务" }, { value: "b", label: "技能" }, { value: "c", label: "记忆" }] }),
			h(ui.Progress, { value: 64, size: "sm" }),
			h("div", { className: "g-tile-card" }, h(ui.Avatar, { name: "小巧", size: 24 }), h("div", { style: { flex: 1, minWidth: 0 } }, h("div", { style: { fontSize: 12.5, fontWeight: 500 } }, "整理本周周报"), h("div", { style: { fontSize: 11.5, color: "var(--qu-muted)" } }, "小巧 · 10:24")), h(ui.Status, { tone: "busy" }, "工作中"))
		);
	}
	function Palettes() {
		return h(
			Section,
			{ id: "palettes", title: "主题对比", api: "data-qu-palette", desc: "内置主题色并排看，用户在「外观」里自己选，默认巧克力。" },
			h(
				"div",
				{ className: "g-tiles" },
				PALETTES.map((p) => h(Fragment, { key: p.value }, h(PaletteTile, { p, mode: "light" }), h(PaletteTile, { p, mode: "dark" })))
			)
		);
	}

	function Tokens() {
		const names = ["bg", "surface", "surface-2", "fill", "border", "border-strong", "fg", "muted", "subtle", "primary", "primary-deep", "danger", "ok", "info", "warn-dot"];
		return h(
			Section,
			{ id: "tokens", title: "色板与令牌", api: "tokens.css · --qu-*", desc: "切换右上角的主题和明暗，所有组件只读这些变量。" },
			h(
				Demo,
				{ code: '<html data-qu-palette="cocoa" data-qu-mode="dark">   // 或 <ThemeRoot palette mode>' },
				h(
					"div",
					{ className: "g-swatches" },
					names.map((n) => h("div", { key: n, className: "g-swatch" }, h("i", { style: { background: "var(--qu-" + n + ")" } }), h("span", null, n)))
				),
				h(
					Row,
					{ label: "圆角" },
					["xs", "sm", "md", "lg", "xl", "2xl"].map((r) =>
						h("div", { key: r, style: { width: 54, height: 40, background: "var(--qu-fill)", border: "1px solid var(--qu-border-strong)", borderRadius: "var(--qu-r-" + r + ")", display: "grid", placeItems: "center", fontSize: 11, color: "var(--qu-muted)" } }, r)
					)
				),
				h(
					Row,
					{ label: "字号" },
					[["xs", "11.5"], ["sm", "12.5"], ["md", "13"], ["lg", "15"], ["xl", "18"]].map(([k, v]) => h("span", { key: k, style: { fontSize: "var(--qu-fs-" + k + ")" } }, k + " " + v))
				)
			)
		);
	}

	function Buttons() {
		const [loading, setLoading] = useState(false);
		return h(
			Section,
			{ id: "button", title: "Button 按钮", api: "variant · size · icon · loading · block", desc: "插件界面高度只有 32 / 28 两档；lg（44）只给官网、引导页这类营销页的主按钮。默认 secondary（凸起白底），主操作用 primary，每块区域最多一个 primary。" },
			h(
				Demo,
				{ code: 'h(Button, { variant: "primary", icon: h(Icons.Plus) }, "新建")\nh(Button, { size: "sm", loading }, "保存")' },
				h(Row, { label: "variant" }, h(ui.Button, { variant: "primary" }, "主要"), h(ui.Button, null, "次要"), h(ui.Button, { variant: "ghost" }, "文字"), h(ui.Button, { variant: "danger" }, "删除"), h(ui.Button, { variant: "danger-soft" }, "移除")),
				h(Row, { label: "size lg（营销页）" }, h(ui.Button, { variant: "primary", size: "lg", icon: h(I.Apple) }, "免费下载 Mac 版"), h(ui.Button, { size: "lg" }, "了解更多"), h(ui.Button, { size: "lg", icon: h(I.Windows), "aria-label": "Windows" })),
				h(Row, { label: "size sm" }, h(ui.Button, { variant: "primary", size: "sm" }, "主要"), h(ui.Button, { size: "sm" }, "次要"), h(ui.Button, { variant: "ghost", size: "sm" }, "文字"), h(ui.Button, { variant: "danger", size: "sm" }, "删除"), h(ui.Button, { variant: "danger-soft", size: "sm" }, "移除")),
				h(
					Row,
					{ label: "图标" },
					h(ui.Button, { variant: "primary", icon: h(I.Plus) }, "新建"),
					h(ui.Button, { icon: h(I.Download) }, "下载"),
					h(ui.Button, { iconRight: h(I.ChevronDown) }, "更多"),
					h(ui.Button, { variant: "primary", round: true, icon: h(I.Sparkle) }, "试试看"),
					h(ui.Button, { icon: h(I.Refresh), "aria-label": "刷新" })
				),
				h(
					Row,
					{ label: "状态" },
					h(ui.Button, { variant: "primary", loading, onClick: () => (setLoading(true), setTimeout(() => setLoading(false), 1600)) }, loading ? "保存中" : "点我加载"),
					h(ui.Button, { disabled: true }, "禁用"),
					h(ui.Button, { variant: "primary", disabled: true }, "禁用")
				),
				h(Row, { label: "block" }, h("div", { style: { width: 280 } }, h(ui.Button, { variant: "primary", block: true }, "继续")))
			),
			h(
				Demo,
				{ code: 'h(Button, { pressed: on, onClick: toggle, round: true }, "周一")\nh(Button, { href: url, download: "周报.pdf", icon: h(Icons.Download) }, "下载")' },
				h(PressedChips),
				h(
					Row,
					{ label: "href" },
					h(ui.Button, { href: "data:text/plain;charset=utf-8,qiao-ui", download: "qiao-ui.txt", icon: h(I.Download) }, "下载（<a download>）"),
					h(ui.Button, { variant: "ghost", href: "https://example.com", target: "_blank", rel: "noopener noreferrer", iconRight: h(I.External) }, "打开链接"),
					h(ui.Button, { href: "#", disabled: true }, "禁用的链接")
				)
			)
		);
	}

	function PressedChips() {
		const [days, setDays] = useState(["一", "三"]);
		const [mine, setMine] = useState(true);
		const toggle = (d) => setDays(days.includes(d) ? days.filter((x) => x !== d) : days.concat([d]));
		return h(
			Fragment,
			null,
			h(Row, { label: "pressed" }, ["一", "二", "三", "四", "五"].map((d) => h(ui.Button, { key: d, size: "sm", round: true, pressed: days.includes(d), onClick: () => toggle(d) }, "周" + d))),
			h(
				Row,
				{ label: "各变体" },
				h(ui.Button, { pressed: mine, onClick: () => setMine(!mine), icon: h(I.User) }, "自己用"),
				h(ui.Button, { variant: "primary", pressed: true }, "primary 按下"),
				h(ui.Button, { variant: "danger-soft", pressed: true }, "danger-soft 按下"),
				h(ui.Button, { variant: "ghost", pressed: true }, "ghost 按下")
			)
		);
	}

	function IconButtons() {
		return h(
			Section,
			{ id: "icon-button", title: "IconButton 图标按钮", api: "label · icon · shortcut", desc: "方形 ghost 按钮，label 同时作为无障碍名称和悬停提示。" },
			h(
				Demo,
				{ code: 'h(IconButton, { label: "设置", icon: h(Icons.Settings), shortcut: "⌘," })' },
				h(
					Row,
					{ label: "md" },
					h(ui.IconButton, { label: "设置", icon: h(I.Settings), shortcut: "⌘," }),
					h(ui.IconButton, { label: "复制", icon: h(I.Copy) }),
					h(ui.IconButton, { label: "编辑", icon: h(I.Edit) }),
					h(ui.IconButton, { label: "更多", icon: h(I.More) }),
					h(ui.IconButton, { label: "新建", icon: h(I.Plus), variant: "secondary" }),
					h(ui.IconButton, { label: "删除", icon: h(I.Trash), variant: "danger-soft" })
				),
				h(Row, { label: "sm" }, h(ui.IconButton, { size: "sm", label: "设置", icon: h(I.Settings) }), h(ui.IconButton, { size: "sm", label: "复制", icon: h(I.Copy) }), h(ui.IconButton, { size: "sm", label: "关闭", icon: h(I.Close) })),
				h(Row, { label: "toolbar 26" }, h(ui.IconButton, { size: "toolbar", variant: "secondary", label: "添加", icon: h(I.Plus) }), h(ui.Button, { size: "toolbar", variant: "ghost", icon: h(I.Edit) }, "项目内修改"), h(ui.IconButton, { size: "toolbar", label: "上传", icon: h(I.Upload) }), h(ui.IconButton, { size: "toolbar", variant: "secondary", tone: "primary", label: "发送", icon: h(I.Send) }), h(ui.IconButton, { size: "toolbar", variant: "secondary", tone: "primary", label: "发送", icon: h(I.Send), disabled: true })),
				h(Row, { label: "xs 22" }, h(ui.IconButton, { size: "xs", label: "编辑", icon: h(I.Edit) }), h(ui.IconButton, { size: "xs", label: "复制", icon: h(I.Copy) }), h(ui.IconButton, { size: "xs", label: "关闭", icon: h(I.Close) })),
				h(Row, { label: "xxs 20" }, h(ui.IconButton, { size: "xxs", label: "编辑", icon: h(I.Edit) }), h(ui.IconButton, { size: "xxs", label: "复制", icon: h(I.Copy) }), h(ui.IconButton, { size: "xxs", label: "关闭", icon: h(I.Close) }))
			),
			h(
				Demo,
				{ code: 'h(IconButton, { label: "标注", icon, pressed: on, onClick: toggle })\nh(IconButton, { label: "标注", icon, pressed: on, pressedTone: "primary" })   // 按下态带主题色\nh(IconButton, { variant: "on-media", label: "下载", icon })' },
				h(PressedIcons),
				h(
					"div",
					{ style: { position: "relative", height: 132, borderRadius: 12, overflow: "hidden", background: "linear-gradient(135deg, #f6d365 0%, #fda085 45%, #5b6ee1 100%)" } },
					h(
						"div",
						{ style: { position: "absolute", top: 10, right: 10, display: "flex", gap: 6 } },
						h(ui.IconButton, { variant: "on-media", label: "上一张", icon: h(I.ChevronLeft) }),
						h(ui.IconButton, { variant: "on-media", label: "下一张", icon: h(I.ChevronRight) }),
						h(ui.IconButton, { variant: "on-media", label: "下载", icon: h(I.Download) }),
						h(ui.IconButton, { variant: "on-media", label: "关闭", icon: h(I.Close) })
					),
					h("div", { style: { position: "absolute", left: 10, bottom: 10 } }, h(ui.Button, { variant: "on-media", size: "sm", round: true, icon: h(I.Sparkle) }, "on-media 文字按钮"))
				)
			)
		);
	}

	function PressedIcons() {
		const [mark, setMark] = useState(true);
		const [pin, setPin] = useState(false);
		return h(
			Row,
			{ label: "pressed" },
			h(ui.IconButton, { label: "标注", icon: h(I.Edit), pressed: mark, onClick: () => setMark(!mark) }),
			h(ui.IconButton, { label: "置顶", icon: h(I.Pin), pressed: pin, onClick: () => setPin(!pin) }),
			h(ui.IconButton, { size: "xs", label: "置顶（xs）", icon: h(I.Pin), pressed: pin, onClick: () => setPin(!pin) }),
			h("span", { style: { width: 12 } }),
			h(ui.IconButton, { label: "标注（pressedTone）", icon: h(I.Edit), pressed: mark, pressedTone: "primary", onClick: () => setMark(!mark) }),
			h(ui.IconButton, { size: "sm", label: "播放", icon: h(I.Play), pressed: pin, pressedTone: "primary", onClick: () => setPin(!pin) })
		);
	}

	function Inputs() {
		const [v, setV] = useState("");
		return h(
			Section,
			{ id: "input", title: "Input 输入框", api: "size · prefix · suffix · invalid · onValueChange · Textarea resizable · ResizeHandle" },
			h(
				Demo,
				{ code: 'h(Field, { label: "名称", error }, h(Input, { value, onValueChange: setValue }))' },
				h(
					"div",
					{ className: "g-grid" },
					h(ui.Field, { label: "名称" }, h(ui.Input, { placeholder: "给它起个名字", value: v, onValueChange: setV })),
					h(ui.Field, { label: "搜索" }, h(ui.SearchInput, { placeholder: "搜索会话、文件" })),
					h(ui.Field, { label: "网址" }, h(ui.Input, { prefix: h(I.Globe), suffix: ".qiao.bot", placeholder: "my-team" })),
					h(ui.Field, { label: "带错误", error: "名称已被占用" }, h(ui.Input, { defaultValue: "小巧", invalid: true })),
					h(ui.Field, { label: "小号" }, h(ui.Input, { size: "sm", placeholder: "28px 高" })),
					h(ui.Field, { label: "禁用" }, h(ui.Input, { disabled: true, defaultValue: "不可编辑" }))
				),
				h(
					"div",
					{ className: "g-grid" },
					h(ui.Field, { label: "SearchInput（有字时出现清空）" }, h(ui.SearchInput, { defaultValue: "周报", placeholder: "搜索知识库" })),
					h(ui.Field, { label: "受控 + onClear" }, h(ControlledSearch))
				),
				h(
					"div",
					{ className: "g-stack" },
					h(
						ui.Field,
						{ label: "size=\"lg\" variant=\"borderless\"（命令面板）" },
						h("div", { style: { border: "1px solid var(--qu-border)", borderRadius: 14, background: "var(--qu-surface)", boxShadow: "var(--qu-shadow-pop)", overflow: "hidden" } }, h(ui.SearchInput, { size: "lg", variant: "borderless", placeholder: "搜索会话、文件、知识库…", defaultValue: "" }), h("div", { style: { borderTop: "1px solid var(--qu-border)", padding: "10px 14px", color: "var(--qu-muted)", fontSize: 12.5 } }, "结果列表…"))
					)
				),
				h("div", { className: "g-stack" }, h(ui.Field, { label: "多行（触屏上不显示拖动抓手）" }, h(ui.Textarea, { placeholder: "说说你想让它做什么…" }))),
				h("div", { className: "g-stack" }, h(ui.Field, { label: "resizable=\"bottom\"：只有下边能拖（双击复原）" }, h(ui.Textarea, { resizable: "bottom", placeholder: "拖下边的抓手改高度" }))),
				h("div", { className: "g-stack" }, h(ui.Field, { label: "resizable=\"top\"：只有上边能拖" }, h(ui.Textarea, { resizable: "top", placeholder: "拖上边的抓手，往上拖变高" })))
			),
			h(
				Demo,
				{ code: 'h("div", { style: { position: "relative" } }, h(ResizeHandle, { edge: "top", min: 96, onResize: save }), …)' },
				h("div", { style: { paddingTop: 16 } }, h(ComposerDemo))
			)
		);
	}

	function ControlledSearch() {
		const [q, setQ] = useState("会议纪要");
		return h(ui.SearchInput, { size: "sm", value: q, onValueChange: setQ, onClear: () => ui.toast("已清空"), placeholder: "搜索" });
	}

	function ComposerDemo() {
		const [h0, setH] = useState(null);
		return h(
			"div",
			{ style: { position: "relative", display: "flex", flexDirection: "column", height: 120, border: "1px solid var(--qu-border)", borderRadius: 12, background: "var(--qu-surface)", padding: "10px 12px", gap: 8 } },
			h(ui.ResizeHandle, { edge: "top", min: 96, max: 320, onResize: setH, label: "调整输入框高度" }),
			h("textarea", { placeholder: "整块输入框：悬停看上边的抓手，往上拖变高" + (h0 ? "（" + h0 + "px）" : ""), style: { flex: 1, border: 0, outline: "none", resize: "none", background: "transparent", color: "var(--qu-fg)", font: "inherit" } }),
			h("div", { style: { display: "flex", gap: 6, alignItems: "center" } }, h(ui.IconButton, { size: "sm", label: "添加", icon: h(I.Plus) }), h("span", { style: { flex: 1 } }), h(ui.Button, { size: "sm", variant: "primary" }, "发送"))
		);
	}

	function Selects() {
		const [model, setModel] = useState("auto");
		return h(
			Section,
			{ id: "select", title: "Select 选择器", api: "options · value · onChange · size", desc: "自绘下拉，支持 ↑↓ / Enter / Esc。" },
			h(
				Demo,
				{ code: 'h(Select, { value, onChange: setValue, options: [{ value: "auto", label: "自动" }, …] })' },
				h(
					Row,
					null,
					h(ui.Select, {
						value: model,
						onChange: setModel,
						"aria-label": "模型",
						options: [
							{ value: "auto", label: "自动", desc: "按任务挑模型", icon: h(I.Sparkle) },
							{ value: "flash", label: "轻快" },
							{ value: "pro", label: "强力" },
							{ value: "old", label: "旧版（已下线）", disabled: true }
						]
					}),
					h(ui.Select, { size: "sm", defaultValue: "zh", options: [{ value: "zh", label: "简体中文" }, { value: "en", label: "English" }] }),
					h(ui.Select, { placeholder: "选择文件夹", options: [{ value: "a", label: "工作" }, { value: "b", label: "个人" }] }),
					h(ui.Select, { disabled: true, defaultValue: "x", options: [{ value: "x", label: "禁用" }] })
				)
			),
			h(
				Demo,
				{ code: 'options: [{ value: "kb1", label: "产品资料", group: "我的知识库", icon }, { value: "kb1/a", label: "需求", group: "我的知识库", level: 1 }, …]' },
				h(
					Row,
					{ label: "分组 + 缩进" },
					h(ui.Select, {
						"aria-label": "存到哪里",
						defaultValue: "p/spec",
						style: { minWidth: 220 },
						options: [
							{ value: "p", label: "产品资料", group: "我的知识库", icon: h(I.Database) },
							{ value: "p/spec", label: "需求文档", group: "我的知识库", level: 1, icon: h(I.Folder) },
							{ value: "p/spec/v2", label: "第二版", group: "我的知识库", level: 2, icon: h(I.Folder) },
							{ value: "p/meet", label: "会议纪要", group: "我的知识库", level: 1, icon: h(I.Folder) },
							{ value: "t", label: "团队周报", group: "团队知识库", icon: h(I.Database) },
							{ value: "t/2026", label: "2026", group: "团队知识库", level: 1, icon: h(I.Folder) }
						]
					})
				)
			)
		);
	}

	function Switches() {
		const [on, setOn] = useState(true);
		return h(
			Section,
			{ id: "switch", title: "Switch 开关", api: "checked · onChange · size", desc: "按住时滑块会被拉长（attract 动效）。" },
			h(
				Demo,
				{ code: "h(Switch, { checked, onChange: setChecked })" },
				h(Row, { label: "md" }, h(ui.Switch, { checked: on, onChange: setOn, "aria-label": "演示" }), h(ui.Switch, { defaultChecked: false, "aria-label": "关" }), h(ui.Switch, { disabled: true, checked: true, "aria-label": "禁用" })),
				h(Row, { label: "sm" }, h(ui.Switch, { size: "sm", defaultChecked: true, "aria-label": "小" }), h(ui.Switch, { size: "sm", "aria-label": "小关" })),
				h(Row, { label: "带文字" }, h(ui.SwitchField, { label: "允许 agent 使用日历", defaultChecked: true }))
			)
		);
	}

	function Choices() {
		const [mode, setMode] = useState("less");
		return h(
			Section,
			{ id: "checkbox", title: "Checkbox / RadioGroup", api: "checked · indeterminate · options" },
			h(
				Demo,
				{ code: 'h(Checkbox, { checked, onChange }, "记住我")\nh(RadioGroup, { value, onChange, options })' },
				h(Row, null, h(ui.Checkbox, { defaultChecked: true }, "已勾选"), h(ui.Checkbox, null, "未勾选"), h(ui.Checkbox, { indeterminate: true }, "部分"), h(ui.Checkbox, { disabled: true }, "禁用")),
				h(Row, null, h(ui.Checkbox, { desc: "关掉后只在本机保存" }, "同步到云端")),
				h(
					Row,
					null,
					h(ui.RadioGroup, {
						value: mode,
						onChange: setMode,
						"aria-label": "派活方式",
						options: [
							{ value: "less", label: "少干活", desc: "主 Bot 只分派，不亲自做" },
							{ value: "balanced", label: "均衡" },
							{ value: "more", label: "多干活" }
						]
					})
				),
				h(Row, null, h(ui.RadioGroup, { row: true, defaultValue: "a", options: [{ value: "a", label: "横排" }, { value: "b", label: "选项二" }, { value: "c", label: "禁用", disabled: true }] }))
			)
		);
	}

	function Segments() {
		return h(
			Section,
			{ id: "segmented", title: "Segmented 分段控件", api: "options · value · size · block" },
			h(
				Demo,
				{ code: 'h(Segmented, { value, onChange, options: [{ value: "agent", label: "Agent" }, …] })' },
				h(Row, null, h(ui.Segmented, { defaultValue: "agent", options: [{ value: "agent", label: "Agent" }, { value: "bot", label: "Bot" }] }), h(ui.Segmented, { defaultValue: "day", options: [{ value: "day", label: "日" }, { value: "week", label: "周" }, { value: "month", label: "月" }] })),
				h(Row, null, h(ui.Segmented, { size: "sm", defaultValue: "light", options: [{ value: "light", icon: h(I.Sun), title: "浅色" }, { value: "dark", icon: h(I.Moon), title: "深色" }] })),
				h(Row, null, h("div", { style: { width: 320 } }, h(ui.Segmented, { block: true, defaultValue: "b", options: [{ value: "a", label: "全部" }, { value: "b", label: "进行中" }, { value: "c", label: "已完成" }] })))
			),
			h(
				Demo,
				{ code: 'h(Segmented, { disabled: busy, … })\nh(Segmented, { options: [{ value, label, disabled: true }] })\nh(Segmented, { role: "tablist", options: [{ value, label, id, controls }] })' },
				h(Row, { label: "disabled" }, h(ui.Segmented, { disabled: true, defaultValue: "read", "aria-label": "权限", options: [{ value: "read", label: "可查看" }, { value: "edit", label: "可编辑" }] }), h(ui.Segmented, { defaultValue: "mid", "aria-label": "思考强度", options: [{ value: "low", label: "低" }, { value: "mid", label: "中" }, { value: "high", label: "高", disabled: true }] })),
				h(SegTabs),
				h(Row, { label: "5 项（放不下横向滚）" }, h("div", { style: { width: 260, maxWidth: "100%" } }, h(ui.Segmented, { size: "sm", block: true, defaultValue: "file", "aria-label": "搜索范围", options: [{ value: "all", label: "全部" }, { value: "chat", label: "会话" }, { value: "file", label: "文件" }, { value: "kb", label: "知识库" }, { value: "bot", label: "助手" }] })))
			),
			h(
				Demo,
				{ code: 'h(Segmented, { labels: "selected", options: [{ value: "tasks", icon, label: "任务" }, …] })' },
				h(
					Row,
					{ label: "labels=selected" },
					h(ui.Segmented, { labels: "selected", defaultValue: "tasks", "aria-label": "侧栏", options: [{ value: "tasks", icon: h(I.Check), label: "任务" }, { value: "skills", icon: h(I.Sparkle), label: "技能" }, { value: "memory", icon: h(I.Layers), label: "记忆" }, { value: "files", icon: h(I.Folder), label: "文件" }] }),
					h(ui.Segmented, { size: "sm", labels: "selected", defaultValue: "agent", "aria-label": "模式", options: [{ value: "agent", icon: h(I.User), label: "Agent" }, { value: "bot", icon: h(I.Sparkle), label: "Bot 模式" }] })
				),
				h(Row, { label: "+ block" }, h("div", { style: { width: 320 } }, h(ui.Segmented, { labels: "selected", block: true, defaultValue: "memory", "aria-label": "侧栏", options: [{ value: "tasks", icon: h(I.Check), label: "任务" }, { value: "skills", icon: h(I.Sparkle), label: "技能" }, { value: "memory", icon: h(I.Layers), label: "记忆" }, { value: "files", icon: h(I.Folder), label: "文件" }] })))
			)
		);
	}

	function SegTabs() {
		const [tab, setTab] = useState("tasks");
		const opts = [{ value: "tasks", label: "任务" }, { value: "skills", label: "技能" }, { value: "memory", label: "记忆" }, { value: "files", label: "文件" }].map((o) => Object.assign(o, { id: "segtab-" + o.value, controls: "segpanel" }));
		return h(
			"div",
			{ className: "g-stack" },
			h(ui.Segmented, { role: "tablist", block: true, value: tab, onChange: setTab, "aria-label": "助手侧栏", options: opts }),
			h("div", { id: "segpanel", role: "tabpanel", "aria-labelledby": "segtab-" + tab, style: { color: "var(--qu-muted)", fontSize: 12.5 } }, 'role="tablist"：当前面板 ', tab)
		);
	}

	function RadioCardsDemo() {
		const [industry, setIndustry] = useState(null);
		const [opts, setOpts] = useState(["a"]);
		const I2 = I;
		return h(
			Section,
			{ id: "radio-cards", title: "RadioCards 单选卡组", api: "options · value · onChange · deselectable · multiple · columns · minWidth", desc: "一组带说明的卡片里选一个（或多个）。焦点只停在一张卡上，方向键在网格里移动。" },
			h(
				Demo,
				{ code: 'h(RadioCards, { value, onChange, deselectable: true, options: [{ value: "retail", icon, title: "零售", desc }] })' },
				h(ui.RadioCards, {
					"aria-label": "你的行业",
					value: industry,
					onChange: setIndustry,
					deselectable: true,
					options: [
						{ value: "retail", icon: h(I2.Database), title: "零售门店", desc: "日报、库存、排班" },
						{ value: "law", icon: h(I2.Doc), title: "律所", desc: "合同审阅、案卷整理" },
						{ value: "edu", icon: h(I2.Sparkle), title: "教育培训", desc: "备课、作业批改" },
						{ value: "media", icon: h(I2.Browse), title: "新媒体", desc: "选题、脚本、排期" },
						{ value: "mfg", icon: h(I2.Layers), title: "制造", desc: "工单、质检报告", disabled: true },
						{ value: "other", icon: h(I2.More), title: "其他", desc: "以后再说" }
					]
				}),
				h("div", { style: { marginTop: 8, color: "var(--qu-muted)", fontSize: 12.5 } }, "deselectable：再点一次取消。当前：", String(industry))
			),
			h(
				Demo,
				{ code: 'h(RadioCards, { multiple: true, columns: 2, value: [], onChange })' },
				h(ui.RadioCards, {
					"aria-label": "提问选项",
					multiple: true,
					columns: 2,
					value: opts,
					onChange: setOpts,
					options: [
						{ value: "a", title: "按周汇总" },
						{ value: "b", title: "附上原始数据" },
						{ value: "c", title: "发到群里" },
						{ value: "d", title: "做成表格" }
					]
				})
			)
		);
	}

	function AvatarPickerDemo() {
		const COLORS = ["#8ea1ff", "#d9a77c", "#f58fc0", "#6fd3a2", "#f7c25e", "#f88d95", "#79b8f7", "#b99ef8", "#62cfc2", "#fba76b", "#b2b7c0", "#5ecbe3"];
		const NAMES = ["巧", "白", "墨", "青", "橙", "粉", "蓝", "紫", "绿", "杏", "灰", "湖"];
		const [pick, setPick] = useState("p2");
		const [list, setList] = useState(NAMES.map((n, i) => ({ value: "p" + i, label: "预设 " + (i + 1), name: n, color: COLORS[i] })));
		return h(
			Section,
			{ id: "avatar-picker", title: "AvatarPicker 头像单选格", api: "options: [{ value, label, src, avatar, name, color }] · value · onChange · size · rows · actions", desc: "新建助手时挑预设头像。avatar 可以放任意元素（如动态头像），最后可以跟操作格（随机生成）。" },
			h(
				Demo,
				{ code: 'h(AvatarPicker, { "aria-label": "预设头像", value, onChange, rows: 2, options, actions: [{ label: "随机生成", icon, onClick }] })' },
				h(
					"div",
					{ style: { width: 400, maxWidth: "100%" } },
					h(ui.AvatarPicker, {
						"aria-label": "预设头像",
						value: pick,
						onChange: setPick,
						rows: 2,
						options: list,
						actions: [
							{
								key: "random",
								label: "随机生成",
								icon: h(I.Refresh),
								onClick: () => {
									const v = "r" + Date.now();
									setList(list.concat([{ value: v, label: "随机", name: "随", color: COLORS[Math.floor(Math.random() * COLORS.length)] }]));
									setPick(v);
								}
							}
						]
					})
				),
				h(Row, { label: "size 36 · disabled" }, h("div", { style: { width: 260 } }, h(ui.AvatarPicker, { "aria-label": "小号", size: 36, disabled: true, defaultValue: "p1", options: list.slice(0, 5) })))
			)
		);
	}

	function Sliders() {
		const [v, setV] = useState(60);
		return h(
			Section,
			{ id: "slider", title: "Slider 滑块", api: "value · min · max · step" },
			h(Demo, { code: "h(Slider, { value, onChange: setValue, min: 0, max: 100 })" }, h(Row, null, h("div", { style: { width: 280 } }, h(ui.Slider, { value: v, onChange: setV, "aria-label": "音量" })), h("span", { style: { color: "var(--qu-muted)", fontSize: 12 } }, v)))
		);
	}

	function PageHeaders() {
		return h(
			Section,
			{ id: "page-header", title: "PageHeader 页头", api: "icon · title · desc · actions · onBack", desc: "插件页统一用它做页头，替代各页手写。" },
			h(
				Demo,
				{ code: 'h(PageHeader, { icon, title: "扩展", desc, actions: h(Button, { variant: "primary" }, "添加") })' },
				h("div", { className: "g-stack" }, h(ui.PageHeader, { icon: h(I.Settings), title: "扩展", desc: "给 agent 装上新的本事", actions: h(Fragment, null, h(ui.SearchInput, { size: "sm", style: { width: 180 } }), h(ui.Button, { variant: "primary", size: "sm", icon: h(I.Plus) }, "添加")) })),
				h("div", { className: "g-stack", style: { borderTop: "1px dashed var(--qu-border)" } }, h(ui.PageHeader, { onBack: () => ui.toast("返回"), title: "成员", actions: h(ui.Button, { size: "sm" }, "邀请") }))
			)
		);
	}

	function TabsDemo() {
		const [t, setT] = useState("tasks");
		return h(
			Section,
			{ id: "tabs", title: "Tabs 标签页", api: "items · value · onChange" },
			h(
				Demo,
				{ code: 'h(Tabs, { value, onChange, items: [{ value: "tasks", label: "任务", count: 3 }, …] })' },
				h(
					"div",
					{ className: "g-stack" },
					h(ui.Tabs, { value: t, onChange: setT, items: [{ value: "tasks", label: "任务", count: 3 }, { value: "skills", label: "技能", count: 12 }, { value: "memory", label: "记忆" }, { value: "files", label: "文件" }] }),
					h("div", { style: { color: "var(--qu-muted)", fontSize: 12.5 } }, "当前：", t)
				)
			),
			h(
				Demo,
				{ code: 'h(Tabs, { variant: "pill", value, onChange, items })' },
				h(ui.Tabs, { variant: "pill", "aria-label": "筛选", value: t, onChange: setT, items: [{ value: "tasks", label: "全部" }, { value: "skills", label: "进行中", count: 2 }, { value: "memory", label: "已完成" }, { value: "files", label: "失败" }] })
			),
			h(
				Demo,
				{ code: 'h(Tabs, { size: "sm", variant: "pill", value, onChange, items })   // 紧凑档：字小一号、左右收窄，pill 高 28' },
				h(
					"div",
					{ className: "g-stack" },
					h(ui.Tabs, { size: "sm", variant: "pill", "aria-label": "搜索范围", value: t, onChange: setT, items: [{ value: "tasks", label: "全部" }, { value: "skills", label: "会话" }, { value: "memory", label: "文件" }, { value: "files", label: "知识库" }, { value: "more", label: "技能" }] }),
					h(ui.Tabs, { size: "sm", "aria-label": "紧凑下划线", value: t, onChange: setT, items: [{ value: "tasks", label: "任务", count: 3 }, { value: "skills", label: "技能" }, { value: "memory", label: "记忆" }, { value: "files", label: "文件" }] })
				)
			)
		);
	}

	function Cards() {
		const [sel, setSel] = useState("b");
		return h(
			Section,
			{ id: "card", title: "Card 卡片", api: "icon · title · desc · extra · footer · interactive · selected" },
			h(
				Demo,
				{ code: 'h(Card, { icon, title: "日历", desc, extra: h(Switch, …) })' },
				h(
					"div",
					{ className: "g-grid" },
					h(ui.Card, { icon: h(I.Bell), title: "日历", desc: "让 agent 查看和新建系统日历里的日程", extra: h(ui.Switch, { size: "sm", defaultChecked: true, "aria-label": "日历" }) }),
					h(ui.Card, { icon: h(I.Globe), title: h(Fragment, null, "浏览器", h(ui.Tag, { size: "sm", tone: "primary" }, "新")), desc: "打开网页、填表、截图", footer: h(Fragment, null, h(ui.Button, { size: "sm", variant: "ghost" }, "了解"), h(ui.Button, { size: "sm" }, "设置")) }),
					h(ui.Card, { elevated: true, title: "带投影", desc: "elevated 用在浮在背景上的卡片" }, "正文内容放这里，字号 12.5。")
				),
				h(
					"div",
					{ className: "g-grid", style: { borderTop: "1px dashed var(--qu-border)" } },
					["a", "b", "c"].map((k, i) => h(ui.Card, { key: k, interactive: true, selected: sel === k, onClick: () => setSel(k), title: ["个人版", "Plus", "Pro"][i], desc: ["¥39 / 月", "¥149 / 月", "¥599 / 月"][i] }))
				)
			)
		);
	}

	function Settings() {
		return h(
			Section,
			{ id: "settings", title: "SettingsGroup / SettingsRow", api: "title · desc · icon · control · onClick", desc: "设置页的分组 + 行。整行可点时自动带箭头。" },
			h(
				Demo,
				{ code: 'h(SettingsGroup, { title: "通用" },\n  h(SettingsRow, { title: "开机启动", control: h(Switch, …) }),\n  h(SettingsRow, { title: "语言", control: h(Select, …) }))' },
				h(
					"div",
					{ className: "g-stack" },
					h(
						ui.SettingsGroup,
						{ title: "通用" },
						h(ui.SettingsRow, { icon: h(I.Refresh), title: "开机时启动", control: h(ui.Switch, { defaultChecked: true, "aria-label": "开机时启动" }) }),
						h(ui.SettingsRow, { icon: h(I.Globe), title: "语言", control: h(ui.Select, { size: "sm", defaultValue: "zh", options: [{ value: "zh", label: "简体中文" }, { value: "en", label: "English" }] }) }),
						h(ui.SettingsRow, { icon: h(I.Moon), title: "外观", desc: "跟随系统时，日落后切到深色", control: h(ui.Segmented, { size: "sm", defaultValue: "auto", options: [{ value: "light", label: "浅色" }, { value: "dark", label: "深色" }, { value: "auto", label: "自动" }] }) }),
						h(ui.SettingsRow, { icon: h(I.Lock), title: "密码与安全", control: "已设置", onClick: () => ui.toast("打开密码与安全") })
					),
					h(ui.SettingsGroup, { title: "危险操作" }, h(ui.SettingsRow, { title: "注销账号", control: h(ui.Button, { size: "sm", variant: "danger-soft" }, "注销") }))
				)
			)
		);
	}

	function Lists() {
		const [sel, setSel] = useState(1);
		const rows = [
			{ icon: h(I.File), title: "本周周报.md", meta: "10:24" },
			{ icon: h(I.Folder), title: "门店人流", desc: "12 个文件", meta: "昨天" },
			{ icon: h(I.File), title: "一个名字很长很长很长很长很长很长的文件.pdf", meta: "11-28" }
		];
		return h(
			Section,
			{ id: "list", title: "List / ListItem", api: "icon · title · desc · meta · actions · selected", desc: "侧栏和列表行。悬停时 actions 替换 meta。" },
			h(
				Demo,
				{ code: 'h(ListItem, { icon, title, meta: "10:24", actions: h(IconButton, …), selected, onClick })' },
				h(
					"div",
					{ className: "g-stack", style: { maxWidth: 360 } },
					h(
						ui.List,
						{ role: "listbox" },
						rows.map((r, i) =>
							h(ui.ListItem, Object.assign({ key: i, selected: sel === i, onClick: () => setSel(i), actions: h(Fragment, null, h(ui.IconButton, { size: "sm", label: "重命名", icon: h(I.Edit) }), h(ui.IconButton, { size: "sm", label: "删除", icon: h(I.Trash) })) }, r))
						)
					)
				)
			)
		);
	}

	function Tags() {
		const [tags, setTags] = useState(["设计", "周报", "门店"]);
		return h(
			Section,
			{ id: "tag", title: "Tag / Badge / Status", api: "tone: neutral | primary | ok | warn | danger | info" },
			h(
				Demo,
				{ code: 'h(Tag, { tone: "ok", dot: true }, "在线")\nh(Badge, { count: 3 })\nh(Status, { tone: "busy" }, "工作中")' },
				h(Row, { label: "Tag" }, ["neutral", "primary", "ok", "warn", "danger", "info"].map((t) => h(ui.Tag, { key: t, tone: t }, t))),
				h(Row, { label: "变体" }, h(ui.Tag, { dot: true, tone: "ok", round: true }, "在线"), h(ui.Tag, { outline: true }, "描边"), h(ui.Tag, { size: "sm", tone: "primary" }, "新"), h(ui.Tag, { icon: h(I.Lock) }, "私有"), tags.map((t) => h(ui.Tag, { key: t, onClose: () => setTags(tags.filter((x) => x !== t)) }, t))),
				h(
					Row,
					{ label: "Badge" },
					h("span", { style: { position: "relative", display: "inline-flex" } }, h(ui.IconButton, { label: "通知", icon: h(I.Bell) }), h(ui.Badge, { count: 3, style: { position: "absolute", top: 2, right: 0 } })),
					h(ui.Badge, { count: 128 }),
					h(ui.Badge, { count: 5, tone: "primary" }),
					h(ui.Badge, { count: 2, tone: "neutral" }),
					h(ui.Badge, { dot: true })
				),
				h(TagExtras),
				h(Row, { label: "Status" }, h(ui.Status, { tone: "ok" }, "在线"), h(ui.Status, { tone: "busy" }, "工作中"), h(ui.Status, { tone: "warn" }, "排队"), h(ui.Status, { tone: "danger" }, "出错"), h(ui.Status, null, "离线"))
			),
			h(GapNoticeBadgeDemo)
		);
	}

	function TagExtras() {
		const [watch, setWatch] = useState(["降价", "新品"]);
		const [on, setOn] = useState(false);
		return h(
			Fragment,
			null,
			h(
				Row,
				{ label: "可点 / closeLabel" },
				h(ui.Tag, { tone: "primary", round: true, onClick: () => ui.toast("打开「小巧」的记忆") }, "关于：小巧"),
				h(ui.Tag, { icon: h(I.Doc), onClick: () => ui.toast("打开引用"), onClose: () => ui.toast("已取消引用"), closeLabel: "取消引用" }, "周报.docx"),
				h(ui.Tag, { onClick: () => setOn(!on), pressed: on, icon: h(I.Pin) }, on ? "已关注" : "关注"),
				h(ui.Tag, { tone: "primary", round: true, disabled: true, onClick: () => ui.toast("不会触发") }, "关于：已删除的 Bot"),
				watch.map((w) => h(ui.Tag, { key: w, size: "sm", round: true, onClick: () => ui.toast(w), onClose: () => setWatch(watch.filter((x) => x !== w)), closeLabel: "不再关注「" + w + "」" }, w))
			),
			h(Row, { label: "dot=\"busy\"" }, h(ui.Tag, { dot: "busy", tone: "info" }, "解析中"), h(ui.Tag, { dot: "busy", tone: "primary", round: true, size: "sm" }, "上传中"), h(ui.Tag, { dot: true, tone: "ok" }, "已就绪"))
		);
	}

	function Notices() {
		return h(
			Section,
			{ id: "notice", title: "Notice 提示条", api: "tone · title · action", desc: "只在真的需要时用一条，不要堆说明文字。" },
			h(
				Demo,
				{ code: 'h(Notice, { tone: "warn", title: "额度快用完了", action: h(Button, { size: "sm" }, "升级") })' },
				h(
					"div",
					{ className: "g-stack" },
					h(ui.Notice, { tone: "info" }, "改了开关，重启 Qiao 后生效。"),
					h(ui.Notice, { tone: "warn", title: "本月额度快用完了", action: h(ui.Button, { size: "sm", variant: "primary" }, "升级") }, "还剩 8%，用完后切到轻快模型。"),
					h(ui.Notice, { tone: "ok" }, "已连上这台电脑。"),
					h(ui.Notice, { tone: "danger", title: "同步失败", action: h(ui.Button, { size: "sm" }, "重试") }, "网络断开了。"),
					h(ui.Notice, null, "中性提示，没有颜色。")
				)
			)
		);
	}

	function Dialogs() {
		const [open, setOpen] = useState(false);
		const [confirm, setConfirm] = useState(false);
		const [promo, setPromo] = useState(false);
		return h(
			Section,
			{ id: "dialog", title: "Dialog / ConfirmDialog", api: "open · title · footer · onClose · danger", desc: "Esc 和点遮罩关闭，焦点锁在弹窗内。后果只在确认框里说一次。" },
			h(
				Demo,
				{ code: 'h(ConfirmDialog, { open, danger: true, title: "删除这个 Bot？", confirmText: "删除",\n  onConfirm: async () => { await remove(); close(); }, onCancel: close }, "它的记忆和文件会一起删除。")' },
				h(Row, null, h(ui.Button, { onClick: () => setOpen(true) }, "打开对话框"), h(ui.Button, { variant: "danger-soft", onClick: () => setConfirm(true) }, "删除确认")),
				h(
					ui.Dialog,
					{
						open,
						title: "重命名",
						onClose: () => setOpen(false),
						footer: h(Fragment, null, h(ui.Button, { onClick: () => setOpen(false) }, "取消"), h(ui.Button, { variant: "primary", onClick: () => (setOpen(false), ui.toast("已保存", { tone: "ok" })) }, "保存"))
					},
					h(ui.Field, { label: "名称" }, h(ui.Input, { defaultValue: "小巧", "data-autofocus": "" }))
				),
				h(
					ui.ConfirmDialog,
					{
						open: confirm,
						danger: true,
						title: "删除这个 Bot？",
						confirmText: "删除",
						onCancel: () => setConfirm(false),
						onConfirm: () =>
							new Promise((r) => setTimeout(r, 900)).then(() => {
								setConfirm(false);
								ui.toast("已删除", { action: { label: "撤销", onClick: () => ui.toast("已恢复", { tone: "ok" }) } });
							})
					},
					"它的记忆和文件会一起删除，无法恢复。"
				)
			),
			h(
				Demo,
				{ code: 'h(Dialog, { open, onClose, width: 480, cover: "专属活动权益 立即查收",\n  footer: [h("span", …说明), h(Status, { tone: "ok" }, "已参加 1 项")] },\n  h(SettingsRow, { title, desc: [文字, h(Link, …)], control: h(Button, { size: "sm" }, "立即参加") }), …)' },
				h(Row, null, h(ui.Button, { onClick: () => setPromo(true), className: "g-cover-open" }, "权益弹窗（cover）")),
				h(
					ui.Dialog,
					{
						open: promo,
						width: 480,
						onClose: () => setPromo(false),
						cover: h(Fragment, null, h("div", null, "专属活动权益"), h("div", null, "立即查收")),
						footer: h(
							Fragment,
							null,
							h("span", { style: { display: "inline-flex", alignItems: "center", gap: 6, fontSize: "var(--qu-fs-xs)", color: "var(--qu-muted)" } }, h(I.Info), "权益 12 月 31 日前有效"),
							h(ui.Status, { tone: "ok" }, "已参加 1 项")
						)
					},
					h(ui.SettingsRow, { title: "新用户 7 天 Plus", desc: h(Fragment, null, "额度翻倍，", h(ui.Link, { href: "#" }, "活动规则")), control: h(ui.Button, { size: "sm", variant: "primary" }, "立即参加") }),
					h(ui.SettingsRow, { title: "邀请好友得额度", desc: "每邀请 1 人，双方各得 500 额度", control: h(ui.Button, { size: "sm" }, "立即参加") }),
					h(ui.SettingsRow, { title: "年付 8 折", desc: h(Fragment, null, "限团队版，", h(ui.Link, { href: "#" }, "了解团队版")), control: h(ui.Button, { size: "sm" }, "查看详情") })
				)
			),
			h(GapConfirmDemo)
		);
	}

	function Menus() {
		const [pinned, setPinned] = useState(true);
		return h(
			Section,
			{ id: "menu", title: "Dropdown 菜单", api: 'trigger · items: [{ label, icon, shortcut, danger, checked, dot, external, children, search, header, footer, onSelect } | "-" | { group }]' },
			h(
				Demo,
				{ code: 'h(Dropdown, { trigger: h(IconButton, { label: "更多", icon: h(Icons.More) }),\n  items: [{ label: "重命名", icon, onSelect }, "-", { label: "删除", danger: true }] })' },
				h(
					Row,
					null,
					h(ui.Dropdown, {
						trigger: h(ui.IconButton, { label: "更多", icon: h(I.More) }),
						items: [
							{ label: "重命名", icon: h(I.Edit), shortcut: "⌘R", onSelect: () => ui.toast("重命名") },
							{ label: "复制链接", icon: h(I.Link), onSelect: () => ui.toast("已复制", { tone: "ok" }) },
							{ label: "置顶", checked: pinned, onSelect: () => setPinned(!pinned) },
							"-",
							{ label: "删除", icon: h(I.Trash), danger: true, onSelect: () => ui.toast("已删除") }
						]
					}),
					h(ui.Dropdown, {
						trigger: h(ui.Button, { iconRight: h(I.ChevronDown) }, "导出"),
						items: [{ group: "文档" }, { label: "Markdown", icon: h(I.File) }, { label: "PDF", icon: h(I.File) }, { group: "其他" }, { label: "复制到剪贴板", icon: h(I.Copy) }, { label: "不可用", disabled: true }]
					}),
					h(ui.Dropdown, {
						placement: "end",
						trigger: h(ui.Button, { variant: "ghost", icon: h(ui.Avatar, { name: "Alex", size: 20 }), iconRight: h(I.ChevronDown) }, "Alex"),
						items: [{ label: "账号", icon: h(I.User), desc: "个人版 · 剩 12 天" }, { label: "设置", icon: h(I.Settings), shortcut: "⌘," }, "-", { label: "退出登录" }]
					})
				)
			),
			h(
				Demo,
				{
					code:
						'{ label: "外观", icon, children: [{ label: "语言", children… }, …] }      // 子菜单（悬停或 → 打开，← / Esc 收回）\n' +
						'{ label: "设置", shortcut: ["⌘", ","] }  { label: "升级计划", external: true }  { label: "权益中心", dot: true }\n' +
						'{ label: "插件", children: plugins, search: "搜索插件", footer: [{ label: "管理插件" }, …] }   // 子菜单顶部搜索、底部固定操作'
				},
				h(
					Row,
					null,
					h(ui.Dropdown, {
						trigger: h(ui.Button, { variant: "ghost", icon: h(ui.Avatar, { name: "Alex", size: 20 }) }, "账号菜单"),
						items: [
							{ label: "设置", icon: h(I.Settings), shortcut: ["⌘", ","] },
							{ label: "升级计划", icon: h(I.Sparkle), external: true },
							{ label: "权益中心", icon: h(I.Bell), dot: true },
							{ label: "邀请好友", icon: h(I.User), external: true },
							{
								label: "外观",
								icon: h(I.Sun),
								children: [
									{ label: "语言", icon: h(I.Globe), onSelect: () => ui.toast("语言") },
									{ label: "明暗模式", icon: h(I.Moon), onSelect: () => ui.toast("明暗模式") },
									{ label: "主题", icon: h(I.Sparkle), onSelect: () => ui.toast("主题") },
									{ label: "界面大小", icon: h(I.Search), onSelect: () => ui.toast("界面大小") }
								]
							},
							{ label: "更新日志", icon: h(I.File) },
							{ label: "获取移动端", icon: h(I.Download) },
							"-",
							{ label: "退出登录", icon: h(I.External), danger: true }
						]
					}),
					h(ui.Dropdown, {
						trigger: h(ui.Button, { icon: h(I.Plus) }, "添加"),
						items: [
							{ label: "目标", icon: h(I.Ok) },
							{ label: "计划", icon: h(I.File), shortcut: ["⇧", "Tab"] },
							{ label: "任务记录", icon: h(I.Refresh), children: [{ label: "今天" }, { label: "本周" }, { label: "更早" }] },
							{
								label: "插件",
								icon: h(I.Folder),
								search: "搜索插件",
								width: 300,
								children: ["PPT", "Excel", "Word", "PDF", "画布", "桌面", "文件查找", "知识库", "日历", "浏览器", "邮件", "备份"].map((n) => ({
									label: n,
									icon: h(I.Folder),
									desc: n + " 插件的简短说明",
									onSelect: () => ui.toast("用了 " + n)
								})),
								footer: [
									{ label: "管理插件", icon: h(I.Settings), onSelect: () => ui.toast("管理插件") },
									{ label: "探索更多插件", icon: h(I.External), onSelect: () => ui.toast("探索更多") }
								]
							}
						]
					})
				)
			),
			h(MenuG2Demo)
		);
	}

	/** 缺口第二版：关闭原因、data-* / popRef、meta 强调色、组说明、打开期间换主题。 */
	function MenuG2Demo() {
		const [reason, setReason] = useState("—");
		const [size, setSize] = useState("—");
		const popRef = useRef(null);
		const flip = () => {
			const el = document.documentElement;
			el.setAttribute("data-qu-mode", el.getAttribute("data-qu-mode") === "dark" ? "light" : "dark");
		};
		return h(
			Demo,
			{
				code:
					'h(Dropdown, { trigger, items, onOpenChange: (open, reason) => …,   // reason: "trigger" | "outside" | "escape" | "blur" | "select" | "close"\n' +
					'  "data-screen": "list", popRef })                                    // data-* 透到浮层上；popRef 拿到浮层节点\n' +
					'{ label: "MacBook", meta: "连接", metaTone: "primary" }               // 右侧那段字带强调色\n' +
					'{ group: "同步到", desc: "选了的电脑之间自动同步技能" }                  // 组标题带一句说明'
			},
			h(
				Row,
				{ label: "关闭原因" },
				h(ui.Dropdown, {
					"data-screen": "list",
					popRef,
					trigger: h(ui.Button, { iconRight: h(I.ChevronDown), className: "g-g2-reason" }, "打开看关闭原因"),
					onOpenChange: (open, r) => {
						setReason((open ? "打开 · " : "关闭 · ") + (r || "—"));
						if (open) requestAnimationFrame(() => popRef.current && setSize(popRef.current.getAttribute("data-screen") + " · " + Math.round(popRef.current.getBoundingClientRect().width) + "px"));
					},
					items: [{ label: "选一项（select）", icon: h(I.Ok) }, { label: "保持打开", keepOpen: true, icon: h(I.Pin) }, { key: "x", render: ({ close }) => h(ui.Button, { size: "sm", variant: "ghost", block: true, onClick: close }, "render 里调 close（close）") }]
				}),
				h("code", { className: "g-g2-out", style: { fontSize: 12, color: "var(--qu-muted)" } }, reason),
				h("code", { style: { fontSize: 12, color: "var(--qu-subtle)" } }, "浮层：", size)
			),
			h(
				Row,
				{ label: "meta 色 · 组说明" },
				h(ui.Dropdown, {
					trigger: h(ui.Button, { icon: h(I.Laptop), iconRight: h(I.ChevronDown), className: "g-g2-meta" }, "设备"),
					width: 280,
					items: [
						{ group: "这个账号的电脑", desc: "选了的电脑之间自动同步技能和记忆" },
						{ label: "MacBook Pro", icon: h(I.Laptop), meta: "本机" },
						{ label: "办公室 iMac", icon: h(I.Laptop), meta: "连接", metaTone: "primary" },
						{ label: "家里的 Windows", icon: h(I.Laptop), meta: "离线", metaTone: "warn" },
						"-",
						{ group: "云电脑" },
						{ label: "云电脑 1", icon: h(I.Cloud), meta: "出错", metaTone: "danger" }
					]
				})
			),
			h(
				Row,
				{ label: "换明暗" },
				h(ui.Dropdown, {
					trigger: h(ui.Button, { icon: h(I.Moon), className: "g-g2-theme" }, "打开后点里面「切换」"),
					items: [{ label: "切换 <html> 明暗（菜单跟着变）", icon: h(I.Sun), keepOpen: true, onSelect: flip }, { label: "子菜单也跟着变", icon: h(I.Moon), children: [{ label: "切换", keepOpen: true, onSelect: flip }, { label: "另一项" }] }]
				})
			)
		);
	}

	function Tips() {
		return h(
			Section,
			{ id: "tooltip", title: "Tooltip / Toast", api: "Tooltip: content · shortcut    toast(message, { tone, action })" },
			h(
				Demo,
				{ code: 'h(Tooltip, { content: "保存", shortcut: "⌘S" }, h(Button, …))\ntoast("已保存", { tone: "ok" })   // 页面根部放一个 h(ToastHost)' },
				h(Row, { label: "Tooltip" }, h(ui.Tooltip, { content: "保存当前内容", shortcut: "⌘S" }, h(ui.Button, null, "悬停我")), h(ui.Tooltip, { content: "图标按钮自带提示" }, h(ui.Button, { variant: "ghost", icon: h(I.Info), "aria-label": "说明" }))),
				h(
					Row,
					{ label: "Toast" },
					h(ui.Button, { onClick: () => ui.toast("已复制到剪贴板") }, "普通"),
					h(ui.Button, { onClick: () => ui.toast("已保存", { tone: "ok" }) }, "成功"),
					h(ui.Button, { onClick: () => ui.toast("上传失败", { tone: "danger" }) }, "失败"),
					h(ui.Button, { onClick: () => ui.toast("已移到废纸篓", { action: { label: "撤销", onClick: () => ui.toast("已恢复", { tone: "ok" }) } }) }, "带撤销")
				)
			)
		);
	}

	function LoadingDemo() {
		const [loading, setLoading] = useState(false);
		const [ready, setReady] = useState(true);
		const [opts, setOpts] = useState([{ value: "auto", label: "自动" }, { value: "flash", label: "Flash" }]);
		const reload = () => {
			setLoading(true);
			setTimeout(() => setLoading(false), 1500);
		};
		return h(
			"div",
			{ className: "g-stack" },
			h(Row, null, h(ui.Button, { size: "sm", onClick: reload }, "重新加载这块区域"), h("span", { style: { color: "var(--qu-subtle)", fontSize: 12 } }, "Loading：等 300ms 才出现转圈")),
			h(
				"div",
				{ style: { border: "1px solid var(--qu-border)", borderRadius: 10 } },
				h(ui.Loading, { loading, label: "正在读取任务…" }, h(ui.List, null, h(ui.ListItem, { title: "整理周报", meta: "10:24" }), h(ui.ListItem, { title: "解决电脑打印问题", meta: "昨天" })))
			),
			h(
				Row,
				{ label: "Select loading" },
				h(ui.Select, {
					size: "sm",
					loading: !ready,
					options: opts,
					placeholder: "选一个模型",
					onChange: () => {},
					"aria-label": "模型"
				}),
				h(ui.Button, {
					size: "sm",
					variant: "ghost",
					onClick: () => {
						setReady(false);
						setOpts([]);
						setTimeout(() => {
							setOpts([{ value: "auto", label: "自动" }, { value: "flash", label: "Flash" }]);
							setReady(true);
						}, 2000);
					}
				}, "模拟 2 秒后选项返回")
			)
		);
	}

	function Progresses() {
		return h(
			Section,
			{ id: "progress", title: "Progress / Skeleton / Spinner / Loading", api: "value（不传 = 不确定）· tone · size    Spinner: size · children    Loading: loading · delay · label · minHeight    Select / Combobox: loading" },
			h(
				Demo,
				{ code: "h(Progress, { value: 62 })   h(Progress)   h(Skeleton, { width: 120 })   h(Spinner)" },
				h(
					"div",
					{ className: "g-stack" },
					h(ui.Progress, { value: 62, "aria-label": "上传" }),
					h(ui.Progress, { value: 92, tone: "warn", size: "sm" }),
					h(ui.Progress, { "aria-label": "加载中" })
				),
				h(Row, null, h(ui.Spinner), h(ui.Spinner, { size: 18 }), h(ui.Spinner, null, "正在读取…"), h(ui.ShimmerText, null, "正在读取聊天记录…")),
				h(LoadingDemo),
				h(
					"div",
					{ className: "g-stack" },
					h("div", { style: { display: "flex", gap: 10, alignItems: "center" } }, h(ui.Skeleton, { width: 28, height: 28, radius: 14 }), h("div", { style: { flex: 1, display: "flex", flexDirection: "column", gap: 6 } }, h(ui.Skeleton, { width: "40%" }), h(ui.Skeleton, { width: "75%", height: 10 })))
				)
			)
		);
	}

	function Misc() {
		return h(
			Section,
			{ id: "misc", title: "Avatar / Kbd / Divider / Empty", api: "Avatar: name · src · size · square" },
			h(
				Demo,
				{ code: 'h(Avatar, { name: "小巧" })   h(Kbd, null, "⌘K")   h(Empty, { title, action })' },
				h(
					Row,
					{ label: "Avatar" },
					h(ui.Avatar, { name: "小巧" }),
					h(ui.Avatar, { name: "Alex", size: 32 }),
					h(ui.Avatar, { name: "助理", square: true, size: 32, color: "#c96442" }),
					h(ui.AvatarStack, null, h(ui.Avatar, { name: "甲" }), h(ui.Avatar, { name: "乙", color: "#3b81e9" }), h(ui.Avatar, { name: "丙", color: "#c96442" }))
				),
				h(Row, { label: "Icons" }, Object.keys(I).map((k) => h("span", { key: k, title: k, style: { display: "inline-flex", flexDirection: "column", alignItems: "center", gap: 4, width: 64, fontSize: 10.5, color: "var(--qu-muted)" } }, h(I[k], { width: 18, height: 18, style: { color: "var(--qu-fg)" } }), k))),
				h(Row, { label: "Kbd" }, h(ui.Kbd, null, "⌘"), h(ui.Kbd, null, "K"), h("span", { style: { color: "var(--qu-muted)", fontSize: 12 } }, "打开搜索")),
				h("div", { className: "g-stack" }, h(ui.Divider), h(ui.Divider, { label: "或者" })),
				h(ui.Empty, { icon: h(I.File), title: "还没有文件", action: h(ui.Button, { size: "sm", icon: h(I.Upload) }, "上传") }, "Bot 交付的文件会出现在这里。")
			)
		);
	}

	function Sample() {
		const [tab, setTab] = useState("general");
		const [sel, setSel] = useState(0);
		const [confirm, setConfirm] = useState(false);
		return h(
			Section,
			{ id: "sample", title: "示例：设置页", desc: "只用组件库组件拼出来，没有一行页面级样式（除了两栏布局）。" },
			h(
				"div",
				{ className: "g-demo" },
				h(
					"div",
					{ className: "g-sample" },
					h(
						"div",
						{ className: "g-sample-side" },
						h(
							ui.List,
							{ role: "listbox" },
							[
								["通用", I.Settings],
								["账号", I.User],
								["通知", I.Bell],
								["隐私", I.Lock]
							].map(([t, Ic], i) => h(ui.ListItem, { key: t, icon: h(Ic), title: t, selected: sel === i, onClick: () => setSel(i), meta: i === 2 ? h(ui.Badge, { count: 2, tone: "neutral" }) : null }))
						)
					),
					h(
						"div",
						{ className: "g-sample-main" },
						h(ui.PageHeader, { title: "通用", actions: h(ui.Button, { size: "sm", variant: "primary", onClick: () => ui.toast("已保存", { tone: "ok" }) }, "保存") }),
						h(ui.Tabs, { value: tab, onChange: setTab, items: [{ value: "general", label: "常规" }, { value: "adv", label: "高级" }] }),
						h(
							ui.SettingsGroup,
							null,
							h(ui.SettingsRow, { title: "工作区名称", control: h(ui.Input, { size: "sm", defaultValue: "我的团队", style: { width: 180 } }) }),
							h(ui.SettingsRow, { title: "默认模型", control: h(ui.Select, { size: "sm", defaultValue: "auto", options: [{ value: "auto", label: "自动" }, { value: "pro", label: "强力" }] }) }),
							h(ui.SettingsRow, { title: "完成后通知我", control: h(ui.Switch, { defaultChecked: true, "aria-label": "完成后通知我" }) })
						),
						h(ui.SettingsGroup, { title: "工作区" }, h(ui.SettingsRow, { title: "重置工作区", desc: "Bot、会话和文件都会清空", control: h(ui.Button, { size: "sm", variant: "danger-soft", onClick: () => setConfirm(true) }, "重置") })),
						h(ui.ConfirmDialog, { open: confirm, danger: true, title: "重置工作区？", confirmText: "重置", onCancel: () => setConfirm(false), onConfirm: () => (setConfirm(false), ui.toast("已重置")) }, "所有 Bot、会话和文件都会删除，无法恢复。")
					)
				)
			)
		);
	}

	function LinkDemo() {
		return h(
			Section,
			{ id: "link", title: "Link 文字链接", api: "href · onClick · external · tone" },
			h(
				Demo,
				{ code: 'h(Link, { href, external: true }, "帮助文档")   h(Link, { tone: "muted", onClick }, "稍后")' },
				h(Row, null, h(ui.Link, { href: "#" }, "查看详情"), h(ui.Link, { href: "https://qiao.bot", external: true }, "qiao.bot"), h(ui.Link, { tone: "muted", onClick: () => ui.toast("稍后") }, "稍后再说"), h(ui.Link, { disabled: true }, "不可用")),
				h(Row, null, h("span", { style: { fontSize: 13, color: "var(--qu-muted)" } }, "正文里的链接：读完 ", h(ui.Link, { href: "#" }, "使用说明"), " 再开始。"))
			)
		);
	}

	function BannerDemo() {
		const [show, setShow] = useState(true);
		return h(
			Section,
			{ id: "banner", title: "Banner 通栏横条", api: "tone · action · onClose", desc: "贴在页面或面板顶部，宽度撑满。卡片式的提示用 Notice。" },
			h(
				Demo,
				{ code: 'h(Banner, { tone: "warn", action: h(Button, { size: "sm" }, "重新加入") }, "这台电脑已从账号移除")' },
				h(
					"div",
					null,
					h(ui.Banner, { tone: "warn", action: h(ui.Button, { size: "sm", variant: "primary" }, "重新加入") }, "这台电脑已从账号移除。"),
					h(ui.Banner, { tone: "info" }, "新版本已下载，重启后生效。"),
					show ? h(ui.Banner, { tone: "danger", onClose: () => setShow(false) }, "连接断开，正在重试…") : null,
					h(ui.Banner, { tone: "neutral", icon: null }, "中性横条，不带图标。")
				)
			)
		);
	}

	function CodeDemo() {
		return h(
			Section,
			{ id: "code", title: "CodeBlock / CopyButton / Code", api: "code · title · wrap · maxHeight    CopyButton: text · label" },
			h(
				Demo,
				{ code: 'h(CodeBlock, { title: "终端", code: "npm install" })   h(CopyButton, { text: inviteCode })' },
				h(
					"div",
					{ className: "g-stack" },
					h(ui.CodeBlock, { title: "终端", code: "cd /Volumes/Work/qiao-ui\nnode scripts/build.mjs" }),
					h(ui.CodeBlock, { code: "sk-qiao-7f3a9c2e5b1d4f8a0c6e2b9d7a1f3c5e" }),
					h(Row, { style: { padding: 0 } }, h("span", { style: { fontSize: 13 } }, "邀请码 ", h(ui.Code, null, "QIAO-8K2F")), h(ui.CopyButton, { text: "QIAO-8K2F" }), h(ui.CopyButton, { text: "QIAO-8K2F", label: "复制邀请链接", variant: "secondary" }))
				)
			)
		);
	}

	function CollapseDemo() {
		return h(
			Section,
			{ id: "collapse", title: "Collapse / Disclosure 折叠", api: "items · accordion · bordered    Disclosure: title · defaultOpen" },
			h(
				Demo,
				{ code: 'h(Collapse, { accordion: true, items: [{ key, title, content }] })\nh(Disclosure, { title: "高级设置" }, …)' },
				h(
					"div",
					{ className: "g-stack" },
					h(ui.Collapse, {
						defaultValue: ["a"],
						items: [
							{ key: "a", title: "为什么要连接日历？", content: "agent 可以帮你查空闲时间、建日程。改动前都会先问你。" },
							{ key: "b", title: "数据存在哪里？", extra: h(ui.Tag, { size: "sm" }, "隐私"), content: "日程只在这台电脑上读写，不上传。" },
							{ key: "c", title: "不可用的项", disabled: true, content: "" }
						]
					}),
					h(ui.Disclosure, { title: "高级设置" }, h(ui.SwitchField, { label: "允许后台运行", defaultChecked: true })),
					h(ui.Disclosure, { title: "卡住了？看看详情", bordered: true }, "第 3 步等了 2 分钟没有回应，可能是网络问题。")
				)
			)
		);
	}

	function StepsDemo() {
		const [cur, setCur] = useState(1);
		const items = [{ title: "登录", desc: "手机号" }, { title: "选工作区" }, { title: "装插件" }, { title: "完成" }];
		return h(
			Section,
			{ id: "steps", title: "Steps 步骤条", api: "items · current · direction · size", desc: "状态按 current 自动推，也可以单独标 error。" },
			h(
				Demo,
				{ code: "h(Steps, { current, items: [{ title, desc }, …] })" },
				h("div", { className: "g-stack" }, h(ui.Steps, { current: cur, items }), h("div", { style: { display: "flex", gap: 8 } }, h(ui.Button, { size: "sm", disabled: cur === 0, onClick: () => setCur(cur - 1) }, "上一步"), h(ui.Button, { size: "sm", variant: "primary", disabled: cur === items.length, onClick: () => setCur(cur + 1) }, "下一步"))),
				h(
					"div",
					{ className: "g-grid", style: { borderTop: "1px dashed var(--qu-border)" } },
					h(ui.Steps, {
						direction: "vertical",
						current: 2,
						items: [{ title: "读取需求", desc: "10:02" }, { title: "生成大纲", desc: "10:05" }, { title: "写正文", desc: "进行中" }, { title: "交付" }]
					}),
					h(ui.Steps, { direction: "vertical", size: "sm", current: 1, items: [{ title: "上传文件" }, { title: "解析", status: "error", desc: "格式不支持" }, { title: "入库" }] })
				)
			)
		);
	}

	function TimelineDemo() {
		return h(
			Section,
			{ id: "timeline", title: "Timeline 时间线", api: "items: [{ time, title, desc, tone, icon }]" },
			h(
				Demo,
				{ code: 'h(Timeline, { items: [{ time: "10:24", title: "交付了周报", tone: "ok" }, …] })' },
				h(
					"div",
					{ className: "g-stack", style: { maxWidth: 460 } },
					h(ui.Timeline, {
						items: [
							{ time: "10:24", title: "交付了 本周周报.md", tone: "ok", desc: "小巧 · 用时 6 分钟" },
							{ time: "10:18", title: "开始写正文", tone: "primary" },
							{ time: "10:12", title: "等待你确认大纲", tone: "warn", icon: h(I.Bell) },
							{ time: "10:02", title: "收到任务", desc: "来自 Alex" }
						]
					})
				)
			)
		);
	}

	function DescDemo() {
		return h(
			Section,
			{ id: "descriptions", title: "Descriptions 键值列表", api: "items: [{ label, value, copy }] · columns · bordered" },
			h(
				Demo,
				{ code: 'h(Descriptions, { bordered: true, items: [{ label: "账号", value: "138****0000" }, { label: "ID", value: id, copy: true }] })' },
				h(
					"div",
					{ className: "g-grid" },
					h(ui.Descriptions, {
						bordered: true,
						items: [
							{ label: "套餐", value: h(ui.Tag, { tone: "primary", size: "sm" }, "Plus") },
							{ label: "到期", value: "2027-01-01" },
							{ label: "设备 ID", value: "mac-7f3a9c2e", copy: true },
							{ label: "备注", value: "" }
						]
					}),
					h(ui.Descriptions, {
						columns: 2,
						labelWidth: 56,
						items: [
							{ label: "大小", value: "2.4 MB" },
							{ label: "类型", value: "PDF" },
							{ label: "创建", value: "11-28" },
							{ label: "来源", value: "小巧" }
						]
					})
				)
			)
		);
	}

	function FileDemo() {
		const [files, setFiles] = useState([]);
		const upload = (list) => {
			const added = list.map((f, i) => ({ id: Date.now() + i, name: f.name, size: f.size, progress: 0 }));
			setFiles((xs) => xs.concat(added));
			added.forEach((f) => {
				let p = 0;
				const tick = setInterval(() => {
					p += 20 + Math.random() * 25;
					setFiles((xs) => xs.map((x) => (x.id === f.id ? Object.assign({}, x, { progress: Math.min(100, p) }) : x)));
					if (p >= 100) clearInterval(tick);
				}, 300);
			});
		};
		return h(
			Fragment,
			null,
			h(
				Section,
				{ id: "file", title: "FileCard 文件卡", api: "name · size · meta · thumb · progress · status · actions · onRemove" },
				h(
					Demo,
					{ code: 'h(FileCard, { name: "周报.docx", size: 24576, meta: "10:24", onClick })\nh(FileCard, { name, progress: 42 })   h(FileCard, { name, status: "error", onRetry })' },
					h(
						"div",
						{ className: "g-grid" },
						h(ui.FileCard, { name: "本周周报.docx", size: 24576, meta: "10:24", onClick: () => ui.toast("打开文件") }),
						h(ui.FileCard, { name: "门店人流.xlsx", size: 1834000, actions: h(ui.IconButton, { size: "sm", label: "下载", icon: h(I.Download) }) }),
						h(ui.FileCard, { name: "季度汇报.pptx", size: 8.2e6, progress: 42 }),
						h(ui.FileCard, { name: "合同扫描件.pdf", size: 3.1e6, status: "error", onRetry: () => ui.toast("重试") }),
						h(ui.FileCard, { name: "截图.png", size: 320000, thumb: "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#c9d3e6"/><circle cx="14" cy="14" r="5" fill="#fff"/><path d="M0 34 14 22l10 8 6-5 10 9v6H0z" fill="#8aa0c6"/></svg>'), onRemove: () => ui.toast("移除") }),
						h(ui.FileCard, { name: "演示.mp4", size: 52e6, compact: true }),
						h(ui.FileCard, { name: "archive.zip", size: 9e5, compact: true }),
						h(ui.FileCard, { name: "main.go", size: 4200, compact: true, meta: "Go" })
					)
				)
			),
			h(
				Section,
				{ id: "upload", title: "Dropzone 拖放上传", api: "onFiles(File[]) · accept · multiple · compact", desc: "只负责拿到文件，上传和进度由页面自己做，用 FileCard 展示。" },
				h(
					Demo,
					{ code: "h(Dropzone, { onFiles: (files) => upload(files) })" },
					h(
						"div",
						{ className: "g-stack" },
						h(ui.Dropzone, { onFiles: upload }),
						h(ui.Dropzone, { compact: true, onFiles: upload, accept: "image/*" }),
						files.length ? h("div", { className: "g-grid", style: { padding: 0 } }, files.map((f) => h(ui.FileCard, { key: f.id, name: f.name, size: f.size, progress: f.progress, onRemove: () => setFiles((xs) => xs.filter((x) => x.id !== f.id)) }))) : null
					)
				)
			)
		);
	}

	function ContextDemo() {
		return h(
			Section,
			{ id: "context-menu", title: "ContextMenu 右键菜单", api: "items（同 Dropdown）· children" },
			h(
				Demo,
				{ code: "h(ContextMenu, { items }, h(ListItem, …))" },
				h(
					"div",
					{ className: "g-stack", style: { maxWidth: 360 } },
					h(
						ui.List,
						null,
						["本周周报.md", "门店人流.xlsx"].map((n) =>
							h(
								ui.ContextMenu,
								{
									key: n,
									items: [
										{ label: "打开", icon: h(I.External), onSelect: () => ui.toast("打开 " + n) },
										{ label: "重命名", icon: h(I.Edit), shortcut: "↩" },
										{ label: "复制路径", icon: h(I.Copy), onSelect: () => ui.copyText(n).then(() => ui.toast("已复制", { tone: "ok" })) },
										"-",
										{ label: "删除", icon: h(I.Trash), danger: true }
									]
								},
								h(ui.ListItem, { icon: h(I.File), title: n, meta: "右键试试", onClick: () => {} })
							)
						)
					)
				)
			)
		);
	}

	function ComboDemo() {
		const [who, setWho] = useState("xq");
		const [tags, setTags] = useState(["周报", "门店"]);
		const people = [
			{ value: "xq", label: "小巧", desc: "助理", icon: h(ui.Avatar, { name: "小巧", size: 18 }), keywords: ["xiaoqiao"] },
			{ value: "ws", label: "文书", desc: "写作", icon: h(ui.Avatar, { name: "文书", size: 18, color: "#56718a" }) },
			{ value: "sj", label: "数据", desc: "表格与图表", icon: h(ui.Avatar, { name: "数据", size: 18, color: "#86684d" }) },
			{ value: "alex", label: "Alex", desc: "成员", icon: h(ui.Avatar, { name: "Alex", size: 18, color: "#76688c" }) }
		];
		return h(
			Section,
			{ id: "combobox", title: "Combobox / TagInput", api: "Combobox: options · value · filter    TagInput: value · max · validate" },
			h(
				Demo,
				{ code: 'h(Combobox, { options, value, onChange, placeholder: "选一个 Bot" })\nh(TagInput, { value: tags, onChange: setTags, max: 5 })' },
				h(
					"div",
					{ className: "g-grid" },
					h(ui.Field, { label: "交给谁" }, h(ui.Combobox, { block: true, options: people, value: who, onChange: setWho, "aria-label": "交给谁" })),
					h(ui.Field, { label: "标签" }, h(ui.TagInput, { value: tags, onChange: setTags, max: 5, "aria-label": "标签" })),
					h(ui.Field, { label: "邮箱（校验）" }, h(ui.TagInput, { validate: (v) => /@/.test(v), placeholder: "输入邮箱后回车", "aria-label": "邮箱" }))
				)
			)
		);
	}

	/* 示意插画：只用主题变量，换主题 / 深色时跟着变 */
	function Illus(props) {
		const k = props.kind || 0;
		const tint = (p) => "color-mix(in srgb, var(--qu-primary) " + p + "%, var(--qu-surface))";
		const box = { position: "absolute", borderRadius: 10, background: "var(--qu-surface)", boxShadow: "var(--qu-shadow-raised)" };
		const line = (w, o) => h("div", { style: Object.assign({ height: 6, width: w, borderRadius: 3, background: "var(--qu-fill)", marginTop: 8 }, o) });
		return h(
			"div",
			{ style: { position: "absolute", inset: 0, background: "linear-gradient(135deg, " + tint(k === 1 ? 22 : 14) + ", " + tint(k === 2 ? 4 : 30) + ")", overflow: "hidden" } },
			k === 0
				? h(
						Fragment,
						null,
						h("div", { style: Object.assign({}, box, { left: "8%", top: "14%", width: "22%", bottom: "14%", padding: 12 }) }, line("70%", { marginTop: 0, background: tint(40) }), line("90%"), line("60%"), line("80%")),
						h("div", { style: Object.assign({}, box, { left: "34%", top: "14%", right: "8%", bottom: "14%", padding: 16 }) }, line("40%", { marginTop: 0, height: 10 }), line("92%"), line("84%"), line("66%"))
				  )
				: k === 1
				? h(
						Fragment,
						null,
						h("div", { style: Object.assign({}, box, { left: "18%", right: "18%", top: "18%", bottom: "30%", padding: 16 }) }, line("50%", { marginTop: 0, height: 10 }), line("90%"), line("72%")),
						h("div", { style: { position: "absolute", left: "30%", right: "30%", bottom: "12%", height: 34, borderRadius: 17, background: "var(--qu-primary)", opacity: 0.9 } })
				  )
				: h(
						Fragment,
						null,
						[0, 1, 2].map((i) =>
							h("div", { key: i, style: Object.assign({}, box, { left: 12 + i * 27 + "%", top: 22 + (i % 2) * 8 + "%", width: "22%", height: "48%", padding: 12 }) }, h("div", { style: { width: 26, height: 26, borderRadius: 8, background: tint(35 + i * 15) } }), line("80%"), line("55%"))
						)
				  )
		);
	}

	function FeatureDemo() {
		return h(
			Section,
			{ id: "feature", title: "Feature 卖点", api: "icon · title · layout · accent · FeatureGrid columns", desc: "官网、引导页、功能介绍里的一条卖点。FeatureGrid 排成 1–4 列，窄屏自动减列。" },
			h(
				Demo,
				{ code: 'h(FeatureGrid, { columns: 3 },\n  h(Feature, { icon: h(Icons.Lock), title: "用你的登录状态" }, "密码不用交给它。"), …)' },
				h(
					Row,
					null,
					h(
					ui.FeatureGrid,
					{ columns: 3, style: { width: "100%" } },
					h(ui.Feature, { icon: h(I.Lock), title: "用你的登录状态" }, "后台、店铺、OA、内部系统都行，密码不用交给它。"),
					h(ui.Feature, { icon: h(I.Browse), title: "每一步都看得见" }, "页面边缘发光、指针一路移过去，谁在操作一目了然。"),
					h(ui.Feature, { icon: h(I.Warn), title: "发布、下单先问你" }, "撤不回的动作，点下去之前弹卡片等你批准。")
					)
				)
			),
			h(
				Demo,
				{ code: 'h(Feature, { layout: "stack", accent: "teal", icon: h(Icons.Cloud), title: "云电脑接着干" }, "…")' },
				h(
					Row,
					null,
					h(
					ui.FeatureGrid,
					{ columns: 4, style: { width: "100%" } },
					h(ui.Feature, { layout: "stack", accent: "teal", icon: h(I.Cloud), title: "云电脑接着干" }, "电脑都关着时，云端开一台来做。"),
					h(ui.Feature, { layout: "stack", accent: "indigo", icon: h(I.Users), title: "同时开工" }, "分析、写稿、回访各做各的。"),
					h(ui.Feature, { layout: "stack", accent: "amber", icon: h(I.Clock), title: "到点自己做" }, "说一次，以后每周自己开工。"),
					h(ui.Feature, { layout: "stack", accent: "pink", icon: h(I.Mic), title: "语音在本机识别" }, "录音不上传。")
					)
				)
			)
		);
	}

	function CarouselDemo() {
		const [i, setI] = useState(0);
		const slide = (k, label) =>
			h("div", { key: k, style: { position: "relative", height: 180, borderRadius: 12, overflow: "hidden" } }, h(Illus, { kind: k % 3 }), h("div", { style: { position: "absolute", left: 16, bottom: 12, fontWeight: 600, color: "var(--qu-fg)" } }, label));
		const card = (k, title, desc) =>
			h("div", { key: k, style: { height: "100%", padding: 16, borderRadius: 14, background: "var(--qu-surface)", boxShadow: "var(--qu-shadow-pop), inset 0 0 0 1px var(--qu-border)" } }, h("div", { style: { fontWeight: 600, marginBottom: 4 } }, title), h("div", { style: { color: "var(--qu-muted)", fontSize: "var(--qu-fs-sm)" } }, desc));
		return h(
			Section,
			{ id: "carousel", title: "Carousel 轮播", api: "direction · effect · autoplay · loop · arrows · indicator · index", desc: "拖动吸附、滚轮 / 触控板、聚焦后方向键翻页。自动播放在悬停、焦点在里面、页面隐藏、减少动效时暂停。" },
			h(
				Demo,
				{ code: 'h(Carousel, { "aria-label": "新功能", arrows: true, loop: true, autoplay: true },\n  h(Slide1), h(Slide2), h(Slide3))' },
				h(
					Row,
					null,
					h("div", { style: { width: 520, maxWidth: "100%" } }, h(ui.Carousel, { "aria-label": "横向轮播", arrows: true, loop: true, autoplay: true, interval: 3500, className: "g-carousel-h" }, slide(0, "侧边导航坞"), slide(1, "一键存到知识库"), slide(2, "Bot 团队")))
				)
			),
			h(
				Demo,
				{ code: 'h(Carousel, { direction: "vertical", arrows: true, index, onIndexChange: setIndex, height: 160 }, …)' },
				h(
					Row,
					{ label: "竖向", style: { alignItems: "stretch" } },
					h(
						"div",
						{ style: { width: 360 } },
						h(ui.Carousel, { "aria-label": "竖向轮播", direction: "vertical", arrows: true, index: i, onIndexChange: setI, className: "g-carousel-v" }, slide(0, "第一页"), slide(1, "第二页"), slide(2, "第三页"), slide(3, "第四页"))
					),
					h("span", { style: { color: "var(--qu-muted)", fontSize: "var(--qu-fs-sm)", alignSelf: "center" } }, "index = " + i)
				)
			),
			h(
				Demo,
				{ code: 'h(Carousel, { effect: "stack", direction: "vertical", indicator: false }, …)   // 叠牌：后面两张从上方露出' },
				h(
					Row,
					{ label: "叠牌", style: { alignItems: "flex-start", gap: 32 } },
					h("div", { style: { width: 320 } }, h(ui.Carousel, { "aria-label": "竖向叠牌", effect: "stack", direction: "vertical", indicator: false, className: "g-carousel-stack" }, card(0, "定时任务", "每天早上 9 点整理邮件"), card(1, "存到知识库", "回答里的文件一键保存"), card(2, "全局搜索", "⌘K 找会话、文件和 Bot"), card(3, "Bot 团队", "把一件事拆给几个 Bot"))),
					h("div", { style: { width: 320 } }, h(ui.Carousel, { "aria-label": "横向叠牌", effect: "stack", loop: true }, card(0, "横向叠牌", "后面的牌在右边露出"), card(1, "第二张", "拖动、滚轮都可以"), card(2, "第三张", "loop 首尾相接")))
				)
			)
		);
	}

	function InlineSelectDemo() {
		const [side, setSide] = useState("outside");
		const [show, setShow] = useState("full");
		return h(
			Section,
			{ id: "inline-select", title: "InlineSelect 句中选择", api: "options · value · onChange · aria-label · disabled", desc: "像句子里的一个词：主题色文字 + 小箭头，没有框。列表和键盘与 Select 相同。" },
			h(
				Demo,
				{ code: 'h("p", null, "我想要一个",\n  h(InlineSelect, { "aria-label": "位置", value, onChange, options: [{ value: "outside", label: "在窗口外" }, …] }),\n  "、", h(InlineSelect, { … }), "的侧边导航坞")' },
				h(
					Row,
					null,
					h(
					"p",
					{ className: "g-inline-sentence", style: { margin: 0, fontSize: "var(--qu-fs-lg)" } },
					"我想要一个",
					h(ui.InlineSelect, {
						"aria-label": "位置",
						value: side,
						onChange: setSide,
						options: [
							{ value: "outside", label: "在窗口外" },
							{ value: "inside", label: "在窗口内" },
							{ value: "float", label: "悬浮", desc: "跟着鼠标出现" }
						]
					}),
					"、",
					h(ui.InlineSelect, {
						"aria-label": "显示方式",
						value: show,
						onChange: setShow,
						options: [
							{ value: "full", label: "完整显示" },
							{ value: "icons", label: "只显示图标" },
							{ value: "auto", label: "自动隐藏" }
						]
					}),
					"的侧边导航坞"
				)),
				h(Row, { label: "禁用" }, h("span", null, "排序：", h(ui.InlineSelect, { disabled: true, defaultValue: "time", options: [{ value: "time", label: "按时间" }] })))
			)
		);
	}

	function WhatsNewDemo() {
		const [open, setOpen] = useState(false);
		const [side, setSide] = useState("outside");
		const [show, setShow] = useState("full");
		const items = [
			{
				media: h(Illus, { kind: 0 }),
				version: "0.1.84",
				title: "侧边导航坞",
				body: h(
					Fragment,
					null,
					"我想要一个",
					h(ui.InlineSelect, { "aria-label": "位置", value: side, onChange: setSide, options: [{ value: "outside", label: "在窗口外" }, { value: "inside", label: "在窗口内" }] }),
					"、",
					h(ui.InlineSelect, { "aria-label": "显示方式", value: show, onChange: setShow, options: [{ value: "full", label: "完整显示" }, { value: "icons", label: "只显示图标" }] }),
					"的侧边导航坞"
				)
			},
			{ media: h(Illus, { kind: 1 }), version: "0.1.83", title: "一键存到知识库", body: "回答里的文件和网页，点一下就存进团队知识库。" },
			{ media: h(Illus, { kind: 2 }), version: "0.1.82", title: "Bot 团队协作", body: "把一件事交给几个 Bot，它们会自己分工、互相交接。" }
		];
		return h(
			Section,
			{ id: "whats-new", title: "WhatsNew 新功能介绍", api: "open · onClose · items · index", desc: "Dialog + 竖向叠牌 Carousel。右侧按钮或 ↑ ↓ 翻页，Esc 关闭。" },
			h(
				Demo,
				{ code: 'h(WhatsNew, { open, onClose: () => setOpen(false), items: [\n  { media: h("img", { src }), version: "0.1.84", title: "侧边导航坞", body: … }, …] })' },
				h(Row, null, h(ui.Button, { variant: "primary", icon: h(I.Sparkle), onClick: () => setOpen(true), className: "g-whatsnew-open" }, "新功能介绍")),
				h(ui.WhatsNew, { open, onClose: () => setOpen(false), items })
			)
		);
	}

	function DrawerDemo() {
		const [side, setSide] = useState(null);
		return h(
			Section,
			{ id: "drawer", title: "Drawer / Sheet 侧滑面板", api: "open · side: right | left | bottom · width · footer", desc: "详情面板用右侧，手机上用底部弹出。" },
			h(
				Demo,
				{ code: 'h(Drawer, { open, side: "right", title: "小巧", onClose }, …)' },
				h(Row, null, h(ui.Button, { onClick: () => setSide("right") }, "右侧面板"), h(ui.Button, { onClick: () => setSide("left") }, "左侧"), h(ui.Button, { onClick: () => setSide("bottom") }, "底部弹出")),
				h(
					ui.Drawer,
					{
						open: !!side,
						side: side || "right",
						title: side === "bottom" ? "分享到" : "小巧",
						onClose: () => setSide(null),
						footer: side === "bottom" ? null : h(Fragment, null, h(ui.Button, { onClick: () => setSide(null) }, "关闭"), h(ui.Button, { variant: "primary" }, "派活"))
					},
					side === "bottom"
						? h(ui.List, null, h(ui.ListItem, { icon: h(I.Link), title: "复制链接", onClick: () => setSide(null) }), h(ui.ListItem, { icon: h(I.Download), title: "存到本地", onClick: () => setSide(null) }), h(ui.ListItem, { icon: h(I.User), title: "发给成员", onClick: () => setSide(null) }))
						: h(
								"div",
								{ style: { display: "flex", flexDirection: "column", gap: 16 } },
								h(ui.Tabs, { defaultValue: "t", items: [{ value: "t", label: "任务", count: 2 }, { value: "s", label: "技能" }, { value: "m", label: "记忆" }] }),
								h(ui.Descriptions, { items: [{ label: "状态", value: h(ui.Status, { tone: "busy" }, "工作中") }, { label: "模型", value: "自动" }, { label: "电脑", value: "Alex 的 MacBook" }] }),
								h(ui.Timeline, { items: [{ time: "10:24", title: "交付了周报", tone: "ok" }, { time: "10:02", title: "收到任务" }] })
						  )
				)
			),
			h(GapDrawerDemo)
		);
	}

	function PresenceDemo() {
		const [show, setShow] = useState(true);
		const [items, setItems] = useState([1, 2, 3]);
		const [seq, setSeq] = useState(4);
		return h(
			Section,
			{ id: "presence", title: "Presence 进场 / 退场", api: "show · children（元素或 (state) => 元素）    效果类：qu-anim-fade / qu-anim-scale / qu-anim-slide-up", desc: "关闭时先播完退场动画再卸载。对话框、侧滑面板、浮层、提示、轻提示都已经用上。" },
			h(
				Demo,
				{ code: 'h(Presence, { show }, h("div", { className: "qu-anim-scale" }, …))' },
				h(Row, null, h(ui.Button, { onClick: () => setShow(!show) }, show ? "隐藏" : "显示"), h(ui.Presence, { show }, h("div", { className: "qu-anim-scale" }, h(ui.Notice, { tone: "info" }, "缩放进出"))), h(ui.Presence, { show }, h("div", { className: "qu-anim-fade" }, h(ui.Tag, { tone: "primary" }, "淡入淡出")))),
				h(
					"div",
					{ className: "g-stack", style: { maxWidth: 360 } },
					h(ui.Button, { size: "sm", onClick: () => (setItems(items.concat(seq)), setSeq(seq + 1)) }, "加一行"),
					h(
						ui.List,
						null,
						items.map((n) => h(PresenceRow, { key: n, n, onRemove: () => setItems((xs) => xs.filter((x) => x !== n)) }))
					)
				)
			)
		);
	}
	function PresenceRow(props) {
		const [show, setShow] = useState(true);
		return h(
			ui.Presence,
			{ show },
			h("div", { className: "qu-anim-slide-up", onAnimationEnd: (e) => e.target.getAttribute("data-state") === "closed" && props.onRemove() }, h(ui.ListItem, { icon: h(I.File), title: "第 " + props.n + " 行", actions: h(ui.IconButton, { size: "sm", label: "删除", icon: h(I.Trash), onClick: () => setShow(false) }) }))
		);
	}

	function AppearanceDemo(props) {
		return h(
			Section,
			{ id: "appearance", title: "示例：外观设置", api: "ThemePicker · ModePicker · applyAppearance", desc: "用户在这里选主题色和明暗，默认巧克力 + 跟随系统。选择要存到宿主端（WebView 的 localStorage 每次启动会被清空）。" },
			h(
				Demo,
				{ code: "h(ThemePicker, { value: palette, onChange })\nh(ModePicker, { value: mode, onChange })   h(MotionPicker, { value: motion, onChange })\nui.applyAppearance({ palette, mode, motion })   // 应用到 <html>，system 时跟随系统" },
				h(
					"div",
					{ className: "g-stack" },
					h(
						ui.SettingsGroup,
						{ title: "外观" },
						h(ui.SettingsRow, { title: "主题色", control: h(ui.ThemePicker, { value: props.palette, onChange: props.setPalette, mode: props.mode }) }),
						h(ui.SettingsRow, { title: "明暗", control: h(ui.ModePicker, { value: props.modePref, onChange: props.setModePref }) }),
						h(ui.SettingsRow, { title: "动效", control: h(ui.MotionPicker, { value: props.motion, onChange: props.setMotion }) }),
						h(ui.SettingsRow, { title: "语言", control: h(ui.Segmented, { size: "sm", value: props.lang, onChange: props.setLang, options: [{ value: "zh", label: "中文" }, { value: "en", label: "English" }] }) })
					)
				)
			)
		);
	}

	/* ------------------------------------------------------------ shell */

	/* ------------------------------------------------------------ gap-global：层级 / 全局 / 类别色 */

	const FIXED_TOKENS = [
		["强调色", ["accent-violet", "accent-indigo", "accent-blue", "accent-teal", "accent-green", "accent-amber", "accent-orange", "accent-pink", "accent-magenta"]],
		["文件角标", ["file-word", "file-slides", "file-sheet", "file-pdf", "file-text", "file-archive", "file-video", "file-audio", "file-image", "file-code", "file-python", "file-js", "file-ts", "file-html", "file-other"]],
		["头像", ["avatar-0", "avatar-1", "avatar-2", "avatar-3", "avatar-4", "avatar-5", "avatar-6", "avatar-7", "avatar-8", "avatar-9", "avatar-10", "avatar-11"]],
		["AI / 滑条", ["agent-blue", "agent-violet", "agent-indigo", "agent-text", "effort-low", "effort-mid", "effort-high", "effort-knob"]],
		["二维码 / 品牌", ["qr-bg", "qr-fg", "qr-ok", "brand-dingtalk", "brand-feishu-bg", "doc-bg", "win-close"]],
		["媒体", ["media-bg", "media-scrim", "on-media", "media-glass", "media-danger", "shadow-color", "on-warn"]]
	];
	function FixedColors() {
		return h(
			Section,
			{ id: "fixed-colors", title: "类别色令牌", api: "--qu-accent-* · --qu-file-* · --qu-avatar-* · …", desc: "不跟主题色变、只跟明暗变的颜色。切右上角的主题和明暗看。" },
			h(
				Demo,
				{ code: 'background: var(--qu-accent-blue)    color: var(--qu-file-on)   // --qu-on-file 是旧名\nbox-shadow: 0 8px 24px var(--qu-shadow-color)' },
				FIXED_TOKENS.map(([label, names]) =>
					h(
						Row,
						{ key: label, label },
						h(
							"div",
							{ className: "g-swatches", style: { flex: 1 } },
							names.map((n) =>
								h(
									"div",
									{ key: n, className: "g-swatch" },
									h("i", { style: { background: "var(--qu-" + n + ")", display: "grid", placeItems: "center", color: n.startsWith("file-") ? "var(--qu-file-on)" : n.startsWith("avatar-") ? "var(--qu-avatar-fg)" : undefined, fontSize: 10, fontWeight: 700, fontStyle: "normal" } }, n.startsWith("file-") ? n.slice(5, 9).toUpperCase() : n.startsWith("avatar-") ? "巧" : null),
									h("span", null, n)
								)
							)
						)
					)
				),
				h(
					Row,
					{ label: "FileCard" },
					["周报.docx", "笔记.md", "预算.xlsx", "汇报.pptx", "合同.pdf", "截图.png", "main.py", "app.ts", "index.html", "run.sh", "录音.m4a", "包.zip", "数据.bin"].map((n) => h("div", { key: n, style: { width: 170 } }, h(ui.FileCard, { name: n, size: 20480, compact: true })))
				)
			)
		);
	}

	function GapConfirmDemo() {
		const [which, setWhich] = useState(null);
		const [busy, setBusy] = useState(false);
		const [plain, setPlain] = useState(false);
		const [owner, setOwner] = useState(undefined);
		const close = () => (setWhich(null), setBusy(false), setOwner(undefined));
		return h(
			Demo,
			{
				code:
					'h(ConfirmDialog, { open, danger: true, title: "删除知识库「周报」？", confirmInput: "周报",\n  busyText: "正在删除…", onConfirm: async () => { await remove(); } })   // 抛错 → 框里显示错误\n' +
					'h(ConfirmDialog, { open, busy, error, … })   // 外部控制 busy / error\n' +
					'h(ConfirmDialog, { open, confirmDisabled: !owner, … }, h(Select, …))   // 确认先禁用，选了才可点\nh(Dialog, { open, title, onClose }, 内容)   // 没有 footer：正文自带下边距'
			},
			h(
				Row,
				{ label: "确认框" },
				h(ui.Button, { variant: "danger-soft", onClick: () => setWhich("input") }, "输入库名才放行"),
				h(ui.Button, { onClick: () => setWhich("fail") }, "失败显示在框里"),
				h(ui.Button, { onClick: () => setWhich("ext") }, "外部 busy"),
				h(ui.Button, { onClick: () => setPlain(true) }, "无 footer 的对话框"),
				h(ui.Button, { onClick: () => setWhich("pick"), className: "g-g2-pick" }, "先选人才能确认")
			),
			h(
				ui.ConfirmDialog,
				{
					open: which === "pick",
					title: "转交「周报」知识库",
					confirmText: "转交",
					confirmDisabled: !owner,
					onCancel: close,
					onConfirm: () => (close(), ui.toast("已转交"))
				},
				h(ui.Field, { label: "新负责人" }, h(ui.Select, { value: owner, onChange: setOwner, placeholder: "选一位成员", "aria-label": "新负责人", options: [{ value: "a", label: "小林" }, { value: "b", label: "阿杰" }] }))
			),
			h(
				ui.ConfirmDialog,
				{
					open: which === "input",
					danger: true,
					title: "删除知识库「周报」？",
					confirmText: "删除",
					busyText: "正在删除…",
					confirmInput: "周报",
					onCancel: close,
					onConfirm: () => new Promise((r) => setTimeout(r, 1200)).then(() => (close(), ui.toast("已删除")))
				},
				"里面 32 个文件会一起删除，无法恢复。"
			),
			h(
				ui.ConfirmDialog,
				{
					open: which === "fail",
					title: "移出这个成员？",
					confirmText: "移出",
					busyText: "正在移出…",
					onCancel: close,
					onConfirm: () => new Promise((_, no) => setTimeout(() => no(new Error("网络断开了，没有移出。")), 800))
				},
				"移出后他看不到团队里的知识库。"
			),
			h(
				ui.ConfirmDialog,
				{
					open: which === "ext",
					title: "恢复这份备份？",
					confirmText: "恢复",
					busy,
					busyText: "正在恢复…",
					error: busy ? null : "上次恢复没完成，可以再试一次。",
					onCancel: close,
					onConfirm: () => (setBusy(true), setTimeout(close, 1500))
				},
				"当前的会话和设置会被备份里的覆盖。"
			),
			h(ui.Dialog, { open: plain, title: "更新日志", onClose: () => setPlain(false) }, h("p", null, "0.1.83：修好了在网络不好时一直「正在读取聊天记录」。"), h("p", null, "0.1.82：浏览器交接卡片旁边打字不再丢。"))
		);
	}

	function GapNoticeBadgeDemo() {
		const [shown, setShown] = useState(true);
		return h(
			Demo,
			{ code: 'h(Notice, { tone: "info", onClose: () => hide() }, …)   // closeLabel 改读屏文字\nh(Badge, { dot: true, tone: "warn" })' },
			h(Row, { label: "onClose" }, shown ? h("div", { style: { flex: 1 } }, h(ui.Notice, { tone: "info", title: "主助手会先接你的话", onClose: () => setShown(false) }, "它来决定交给哪个助手。")) : h(ui.Button, { size: "sm", onClick: () => setShown(true) }, "再显示")),
			h(
				Row,
				{ label: "warn" },
				h("span", { style: { position: "relative", display: "inline-flex" } }, h(ui.Button, { variant: "ghost" }, "扩展"), h(ui.Badge, { dot: true, tone: "warn", style: { position: "absolute", top: 6, right: 4 } })),
				h(ui.Badge, { count: 3, tone: "warn" }),
				h(ui.Badge, { dot: true, tone: "warn" })
			)
		);
	}

	function GapDrawerDemo() {
		const [open, setOpen] = useState(null);
		return h(
			Demo,
			{ code: 'h(Drawer, { open, title, onClose })   // 手机（触屏 + 窄屏）自动从底部出，按住抓手往下拖关闭\nh(Drawer, { phoneSide: false, … })   // 手机上也按 side' },
			h(Row, { label: "phoneSide" }, h(ui.Button, { onClick: () => setOpen("auto") }, "默认（手机上底部）"), h(ui.Button, { onClick: () => setOpen("off") }, "phoneSide: false")),
			h(
				ui.Drawer,
				{ open: !!open, phoneSide: open === "off" ? false : undefined, title: "记忆", onClose: () => setOpen(null) },
				h(ui.List, null, h(ui.ListItem, { title: "喜欢简短的回答", meta: "偏好" }), h(ui.ListItem, { title: "在做 Qiao 客户端", meta: "项目" }), h(ui.ListItem, { title: "用 Mac", meta: "事实" }))
			)
		);
	}

	function GapCopyDemo() {
		const [broken, setBroken] = useState(false);
		const orig = React.useRef(null);
		const toggle = () => {
			// 演示用：把剪贴板 API 和 execCommand 都弄坏，看兜底小框
			if (!broken) {
				orig.current = { clip: navigator.clipboard, exec: document.execCommand };
				try {
					Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
				} catch (e) {}
				document.execCommand = () => false;
			} else if (orig.current) {
				try {
					Object.defineProperty(navigator, "clipboard", { value: orig.current.clip, configurable: true });
				} catch (e) {}
				document.execCommand = orig.current.exec;
			}
			setBroken(!broken);
		};
		return h(
			Demo,
			{ code: "copyText(text, { select: el })   // 剪贴板 API → execCommand → 外壳 qiao:copy: → 选中 el\nh(CopyButton, { text })   // 都失败时弹出已全选的小框；manualCopy: false 关掉" },
			h(
				Row,
				{ label: "兜底" },
				h(ui.Switch, { checked: broken, onChange: toggle, "aria-label": "模拟复制失败" }),
				h("span", { style: { fontSize: 13 } }, "模拟复制失败"),
				h(ui.CopyButton, { text: "https://qiao.bot/i/8K2F" }),
				h(ui.CopyButton, { text: "https://qiao.bot/i/8K2F", label: "复制邀请链接", variant: "secondary" })
			)
		);
	}

	function GapDomButton() {
		const ref = React.useRef(null);
		React.useEffect(() => {
			const host = ref.current;
			if (!host) return undefined;
			host.textContent = "";
			host.append(
				ui.dom.button({ variant: "ghost", size: "sm", icon: "ChevronLeft", label: "扩展", onClick: () => ui.toast("返回扩展") }),
				ui.dom.button({ variant: "primary", icon: "Plus", label: "新建" }),
				ui.dom.button({ icon: "Settings", ariaLabel: "设置" }),
				ui.dom.button({ variant: "danger-soft", size: "sm", label: "移除", disabled: true })
			);
			return () => (host.textContent = "");
		}, []);
		return h(
			Demo,
			{ code: 'const btn = ui.dom.button({ variant: "ghost", size: "sm", icon: "ChevronLeft", label: "扩展", onClick })\nbtn.update({ disabled: true })   // dsh 页面（非 React）里用，类名和属性同 Button' },
			h(Row, { label: "dom.button" }, h("div", { ref, style: { display: "inline-flex", gap: 8, alignItems: "center" } }))
		);
	}

	function Layers() {
		const [outer, setOuter] = useState(false);
		const [inner, setInner] = useState(false);
		const [hosts, setHosts] = useState(false);
		return h(
			Section,
			{ id: "layers", title: "层级 / 全局", api: "--qu-z-modal 1010 · --qu-z-pop · Dialog/Drawer zIndex · ToastHost fallback", desc: "组件库的模态层默认压在 dsh 设置模态（1000）上面；zIndex 给了更高的值时，框里的下拉和提示会跟着抬上去。整页只有一个 ToastHost 在画。" },
			h(
				Demo,
				{ code: 'h(Dialog, { open, zIndex: 3000, … })   // 不给就是 var(--qu-z-modal) = 1010\nh(ToastHost)  h(ToastHost)   // 挂两个也只显示一份；h(ToastHost, { fallback: true }) 只在没有别的宿主时画' },
				h(
					Row,
					null,
					h(ui.Button, { onClick: () => setOuter(true) }, "模拟 dsh 模态（z 1000）里开对话框"),
					h(ui.Button, { onClick: () => setHosts(!hosts) }, hosts ? "卸掉多余的 ToastHost" : "多挂两个 ToastHost"),
					h(ui.Button, { onClick: () => ui.toast("只显示一份", { tone: "ok" }) }, "发一条 toast")
				),
				hosts ? h(Fragment, null, h(ui.ToastHost), h(ui.ToastHost, { fallback: true })) : null,
				outer
					? ReactDOM.createPortal(
							h(
								"div",
								{ style: { position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.3)", display: "grid", placeItems: "center" } },
								h(
									"div",
									{ className: "qu-scope", style: { background: "var(--qu-surface)", color: "var(--qu-fg)", padding: 24, borderRadius: 12, display: "flex", gap: 8 } },
									"dsh 设置（z-index 1000）",
									h(ui.Button, { size: "sm", onClick: () => setInner(true) }, "打开 qiao-ui 对话框"),
									h(ui.Button, { size: "sm", variant: "ghost", onClick: () => setOuter(false) }, "关")
								)
							),
							document.body
					  )
					: null,
				h(
					ui.Dialog,
					{ open: inner, title: "盖在 dsh 模态上面", onClose: () => setInner(false), footer: h(ui.Button, { variant: "primary", onClick: () => setInner(false) }, "好") },
					h(ui.Field, { label: "选一个" }, h(ui.Select, { options: [{ value: "a", label: "下拉也在最上层" }, { value: "b", label: "第二项" }], defaultValue: "a" }))
				)
			),
			h(GapDomButton),
			h(GapCopyDemo)
		);
	}



	/* ------------------------------------------------------------ gap-menu：浮层与菜单 */

	function UsageHead() {
		return h(
			"div",
			{ style: { display: "grid", gap: 6, padding: "6px 7px 2px" } },
			h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12 } }, h("span", { style: { color: "var(--qu-muted)" } }, "用量上限"), h("b", null, "62%")),
			h(ui.Progress, { value: 62, size: "sm", "aria-label": "用量上限" }),
			h("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--qu-subtle)" } }, h("span", null, "12 月 9 日重置"), h(ui.Link, { href: "#", onClick: (e) => e.preventDefault() }, "升级"))
		);
	}
	function MenuRowsDemo() {
		const [device, setDevice] = useState("here");
		const [confirm, setConfirm] = useState(null);
		const [profiles, setProfiles] = useState([{ id: "a", name: "工作" }, { id: "b", name: "个人" }, { id: "c", name: "测试账号" }]);
		const [profile, setProfile] = useState("a");
		const [renaming, setRenaming] = useState(null);
		const [creating, setCreating] = useState(false);
		const [asking, setAsking] = useState(null);
		const [model, setModel] = useState("auto");
		const [effort, setEffort] = useState(50);
		const dot = (on) => h("span", { style: { width: 8, height: 8, borderRadius: 4, margin: 3, background: on ? "var(--qu-ind-ok)" : "var(--qu-border-strong)" } });
		const devices = [
			{ key: "here", label: "这台电脑", desc: "MacBook Pro", icon: dot(true) },
			{ key: "studio", label: "工作室 iMac", desc: "在线 · 2 分钟前", icon: dot(true) },
			{ key: "cloud", label: "云电脑", desc: "休眠中", icon: dot(false), meta: "3.2 / 10 小时", sleeping: true },
			{ key: "home", label: "家里 Mac mini", desc: "离线", icon: dot(false), disabled: true }
		];
		const deviceItems = [{ group: "切换到" }];
		devices.forEach((d) => {
			deviceItems.push({
				key: d.key,
				radio: true,
				checked: device === d.key,
				label: d.label,
				desc: d.desc,
				icon: d.icon,
				meta: d.meta,
				disabled: d.disabled,
				keepOpen: !!d.sleeping,
				onSelect: () => (d.sleeping ? setConfirm(d.key) : setDevice(d.key)),
				actions: d.key === "studio" ? [{ key: "sleep", label: "休眠", onClick: () => ui.toast("已让它休眠") }] : undefined
			});
			if (confirm === d.key)
				deviceItems.push({
					key: d.key + "-confirm",
					confirm: {
						message: "唤醒云电脑会开始计时，确定唤醒？",
						confirmText: "唤醒",
						danger: false,
						onConfirm: () => (setConfirm(null), setDevice(d.key)),
						onCancel: () => setConfirm(null)
					}
				});
		});
		const profileItems = [{ group: "浏览器配置" }];
		profiles.forEach((p) => {
			if (renaming === p.id) {
				profileItems.push({
					key: p.id,
					icon: h(ui.Avatar, { name: p.name, size: 18 }),
					input: {
						defaultValue: p.name,
						placeholder: "配置名称",
						onSubmit: (v) => {
							if (v.trim()) setProfiles(profiles.map((x) => (x.id === p.id ? Object.assign({}, x, { name: v.trim() }) : x)));
							setRenaming(null);
						},
						onCancel: () => setRenaming(null)
					}
				});
				return;
			}
			profileItems.push({
				key: p.id,
				radio: true,
				checked: profile === p.id,
				label: p.name,
				icon: h(ui.Avatar, { name: p.name, size: 18 }),
				onSelect: () => setProfile(p.id),
				actions: [
					{ key: "rename", label: "重命名", icon: h(I.Edit), hover: true, onClick: () => (setRenaming(p.id), setCreating(false)) },
					profiles.length > 1 ? { key: "del", label: "删除", icon: h(I.Trash), hover: true, danger: true, onClick: () => setAsking(p.id) } : null
				]
			});
			if (asking === p.id)
				profileItems.push({
					key: p.id + "-ask",
					confirm: {
						message: "删除「" + p.name + "」？里面的登录状态会一起删掉。",
						confirmText: "删除",
						onConfirm: () => (setProfiles(profiles.filter((x) => x.id !== p.id)), setAsking(null)),
						onCancel: () => setAsking(null)
					}
				});
		});
		profileItems.push("-");
		profileItems.push(
			creating
				? {
						key: "new",
						icon: h(I.Plus),
						input: {
							placeholder: "新配置名称",
							onSubmit: (v) => {
								if (v.trim()) setProfiles(profiles.concat([{ id: String(Date.now()), name: v.trim() }]));
								setCreating(false);
							},
							onCancel: () => setCreating(false)
						}
				  }
				: { key: "create", label: "新建配置", icon: h(I.Plus), keepOpen: true, onSelect: () => (setCreating(true), setRenaming(null)) }
		);
		return h(
			Section,
			{
				id: "menu-rows",
				title: "Dropdown 自定义行 / 面板",
				api: "header · content · footer · side · open/onOpenChange · sheet    items: radio · meta · actions · keepOpen · input · confirm · render",
				desc: "账号菜单（往上弹、顶部用量区、底部固定项、二级菜单）、设备切换（单选两行 + 右侧操作 + 行内确认）、浏览器配置（悬停操作 + 行内输入 + 行内确认）、模型面板（只有 content：表单面板）。"
			},
			h(
				Demo,
				{
					code:
						'h(Dropdown, { side: "top", header: h(UsageBlock), trigger, items, footer: [{ label: "退出登录" }] })\n' +
						'{ radio: true, checked, label, desc: "在线 · 2 分钟前", meta: "3.2 / 10 小时", actions: [{ label: "休眠", onClick }] }\n' +
						'{ key, confirm: { message, confirmText: "删除", onConfirm, onCancel } }    { key, input: { defaultValue, onSubmit, onCancel } }\n' +
						'{ label, icon, actions: [{ label: "重命名", icon, hover: true, onClick }] }   // 悬停才出现；键盘：→ 走到按钮'
				},
				h(
					Row,
					{ label: "往上弹 + 插槽" },
					h(
						"div",
						{ style: { marginTop: 260 } },
						h(ui.Dropdown, {
							side: "top",
							width: 260,
							header: h(UsageHead),
							trigger: h(ui.Button, { variant: "ghost", icon: h(ui.Avatar, { name: "Alex", size: 20 }) }, "Alex · 个人版"),
							items: [
								{ key: "settings", label: "设置", icon: h(I.Settings), shortcut: ["⌘", ","] },
								{ key: "invite", label: "邀请成员", icon: h(I.User) },
								"-",
								{ key: "more", label: "分享与反馈", icon: h(I.Sparkle), children: [{ label: "分享 Qiao", icon: h(I.Link) }, { label: "反馈与建议", icon: h(I.Edit) }, { label: "加入用户群", icon: h(I.User) }] }
							],
							footer: [{ key: "out", label: "退出登录", icon: h(I.External) }],
							onSelect: (k) => ui.toast("选了 " + k)
						})
					)
				),
				h(
					Row,
					{ label: "设备 / 配置" },
					h(ui.Dropdown, {
						width: 300,
						trigger: h(ui.Button, { icon: h(I.Globe), iconRight: h(I.ChevronDown) }, devices.find((d) => d.key === device).label),
						header: h(ui.Notice, { tone: "warn" }, "这台电脑已从账号移除。"),
						items: deviceItems,
						footer: [{ key: "devset", label: "设备设置", icon: h(I.Settings) }]
					}),
					h(ui.Dropdown, {
						width: 240,
						trigger: h(ui.Button, { icon: h(ui.Avatar, { name: profiles.find((p) => p.id === profile) ? profiles.find((p) => p.id === profile).name : "?", size: 18 }), iconRight: h(I.ChevronDown) }, "浏览器配置"),
						items: profileItems,
						onOpenChange: (o) => {
							if (!o) {
								setRenaming(null);
								setCreating(false);
								setAsking(null);
							}
						}
					}),
					h(ui.Dropdown, {
						width: 280,
						"aria-label": "模型",
						trigger: h(ui.Button, { iconRight: h(I.ChevronDown) }, "模型面板"),
						content: h(
							"div",
							{ style: { display: "grid", gap: 12, padding: 10 } },
							h(ui.Field, { label: "模型" }, h(ui.Select, { size: "sm", value: model, onChange: setModel, options: [{ value: "auto", label: "自动" }, { value: "flash", label: "Flash" }, { value: "pro", label: "Pro" }], "aria-label": "模型" })),
							h(ui.Field, { label: "思考深度 " + effort }, h(ui.Slider, { value: effort, onChange: setEffort, "aria-label": "思考深度" })),
							h(ui.SwitchField, { label: "团队协作", defaultChecked: true }),
							h(ui.Input, { size: "sm", placeholder: "备注（焦点在这里方向键不被菜单吃掉）" })
						)
					})
				)
			)
		);
	}

	function ContextControlledDemo() {
		const [menu, setMenu] = useState(null);
		const [hot, setHot] = useState(null);
		const files = ["方案.pdf", "截图.png", "报价.xlsx"];
		return h(
			Section,
			{ id: "context-controlled", title: "ContextMenu 受控 / 通知开关", api: "point · open · onClose · shouldOpen(event) · onOpenChange(open, { x, y, event })" },
			h(
				Demo,
				{ code: 'h(ContextMenu, { items, shouldOpen: (e) => !e.target.closest("a"), onOpenChange: (o) => setHot(o ? name : null) }, child)\nh(ContextMenu, { items, point, onClose: () => setPoint(null) })   // 受控：不包 children，长按 / 按钮里打开' },
				h(
					Row,
					{ label: "高亮被右键的" },
					files.map((n) =>
						h(
							ui.ContextMenu,
							{
								key: n,
								items: [{ label: "复制图片", icon: h(I.Copy) }, { label: "在访达中显示", icon: h(I.Folder) }],
								onOpenChange: (o) => setHot(o ? n : null),
								shouldOpen: (e) => !e.altKey
							},
							h(ui.FileCard, { name: n, size: 120000, style: hot === n ? { boxShadow: "0 0 0 2px var(--qu-primary)" } : undefined })
						)
					)
				),
				h(
					Row,
					{ label: "代码打开" },
					h(ui.Button, { onClick: (e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 4 }); } }, "在按钮下方打开（受控）"),
					h(ui.ContextMenu, {
						point: menu,
						onClose: () => setMenu(null),
						items: [{ label: "复制", icon: h(I.Copy), onSelect: () => ui.toast("已复制", { tone: "ok" }) }, { label: "引用", icon: h(I.Edit) }]
					})
				)
			)
		);
	}

	function PopoverDemo() {
		const [open, setOpen] = useState(false);
		const [up, setUp] = useState(false);
		const ref = React.useRef(null);
		const ref2 = React.useRef(null);
		const [kb, setKb] = useState("work");
		return h(
			Section,
			{
				id: "popover",
				title: "Popover 浮层",
				api: "open · anchorRef · onClose · side: bottom | top · placement: start | end · matchWidth · role · autoFocus · popRef",
				desc: "放不下自动翻到另一边；两边都放不下放在空间大的一边并限高滚动。范围是可见视口减安全区，手机软键盘弹起时跟着变。里面的 Select 列表点了不算点外面。"
			},
			h(
				Demo,
				{ code: 'h(Popover, { open, anchorRef, onClose, role: "dialog", side: "top" }, 内容)' },
				h(
					Row,
					null,
					h(ui.Button, { ref, onClick: () => setOpen(!open), "aria-expanded": open }, "存到知识库"),
					h(
						ui.Popover,
						{ open, anchorRef: ref, onClose: () => setOpen(false), role: "dialog", "aria-label": "存到知识库", style: { width: 260, padding: 12 } },
						h(
							"div",
							{ style: { display: "grid", gap: 10 } },
							h(ui.Field, { label: "知识库" }, h(ui.Select, { size: "sm", block: true, value: kb, onChange: setKb, options: [{ value: "work", label: "工作资料" }, { value: "life", label: "生活" }, { value: "read", label: "读书笔记" }], "aria-label": "知识库" })),
							h(ui.Button, { variant: "primary", size: "sm", onClick: () => (setOpen(false), ui.toast("已存到「" + kb + "」", { tone: "ok" })) }, "保存")
						)
					),
					h(ui.Button, { ref: ref2, onClick: () => setUp(!up), "aria-expanded": up }, "往上弹"),
					h(ui.Popover, { open: up, anchorRef: ref2, side: "top", onClose: () => setUp(false), role: "dialog", "aria-label": "二维码", style: { padding: 12 } }, h("div", { style: { width: 120, height: 120, borderRadius: 8, background: "var(--qu-surface-2)", display: "grid", placeItems: "center", color: "var(--qu-subtle)" } }, "二维码"))
				)
			)
		);
	}

	function TipMoreDemo() {
		const [cell, setCell] = useState(null);
		const [shut, setShut] = useState(false);
		const cells = [];
		for (let i = 0; i < 84; i++) cells.push(i);
		return h(
			Section,
			{ id: "tip-more", title: "Tooltip 位置 / 跟随 / 原生", api: "placement: top | bottom | left | right · followCursor · open + anchor（虚拟锚点）· nativeTitle    IconButton tooltip: \"native\"" },
			h(
				Demo,
				{ code: 'h(Tooltip, { content, placement: "right" }, …)\nh(Tooltip, { open: !!cell, anchor: cell && cell.el, content: cell && cell.text })   // 一个 Tooltip 服务几百个格子' },
				h(
					Row,
					{ label: "位置" },
					["top", "bottom", "left", "right"].map((p) => h(ui.Tooltip, { key: p, content: "在" + { top: "上", bottom: "下", left: "左", right: "右" }[p] + "边", placement: p }, h(ui.Button, { size: "sm" }, p)))
				),
				h(
					Row,
					{ label: "跟随鼠标" },
					h(ui.Tooltip, { content: "跟着鼠标走", followCursor: true }, h("div", { style: { width: 220, height: 56, borderRadius: 8, background: "var(--qu-surface-2)", display: "grid", placeItems: "center", color: "var(--qu-subtle)", fontSize: 12 } }, "在这里移动鼠标"))
				),
				h(
					Row,
					{ label: "虚拟锚点" },
					h(
						"div",
						{ style: { display: "grid", gridTemplateColumns: "repeat(21, 11px)", gap: 3 }, onMouseLeave: () => setCell(null) },
						cells.map((i) =>
							h("span", {
								key: i,
								style: { width: 11, height: 11, borderRadius: 2, background: "color-mix(in srgb, var(--qu-primary) " + ((i * 37) % 90 + 8) + "%, var(--qu-surface-2))" },
								onMouseEnter: (e) => setCell({ el: e.currentTarget, text: "11 月 " + ((i % 30) + 1) + " 日 · " + ((i * 7) % 13) + " 个会话" })
							})
						)
					),
					h(ui.Tooltip, { open: !!cell, anchor: cell && cell.el, content: cell && cell.text })
				),
				h(
					Row,
					{ label: "原生 title / 展开开关" },
					h(ui.Tooltip, { content: "原生 title（压在 WebView 上用）", nativeTitle: true }, h(ui.Button, { size: "sm" }, "nativeTitle")),
					h(ui.IconButton, { label: "原生提示的图标按钮", icon: h(I.Globe), tooltip: "native" }),
					h(ui.IconButton, { label: shut ? "展开" : "收起", icon: h(shut ? I.ChevronDown : I.ChevronUp), "aria-expanded": !shut, onClick: () => setShut(!shut) }),
					h("span", { style: { fontSize: 12, color: "var(--qu-subtle)" } }, "展开 / 收起开关（只有 aria-expanded）照常显示提示")
				)
			)
		);
	}

	function ToastMoreDemo() {
		const inputRef = React.useRef(null);
		const save = () => {
			const id = ui.toast("正在存到知识库…", { duration: 0, closable: false, anchor: inputRef });
			setTimeout(() => {
				ui.updateToast(id, {
					message: "已存到「工作资料」",
					tone: "ok",
					duration: 6000,
					actions: [
						{ label: "查看", onClick: () => ui.toast("打开知识库") },
						{ label: "撤销", onClick: () => ui.toast("已撤销") }
					]
				});
			}, 1500);
		};
		return h(
			Section,
			{ id: "toast-more", title: "Toast 多个操作 / 常驻 / 锚定", api: "toast(msg, { actions, duration: 0, closable, anchor, placement })   updateToast(id, patch)   dismissToast(id)", desc: "读屏：宿主常驻两个隐藏播报区，每条新提示（或 updateToast 改了文字 / 色调）只播一次；tone: danger 立即播报（role=alert），其余礼貌播报（role=status）。" },
			h(
				Demo,
				{ code: 'const id = toast("正在存…", { duration: 0, anchor: inputRef })\nupdateToast(id, { message: "已存", tone: "ok", duration: 6000, actions: [{ label: "查看" }, { label: "撤销" }] })' },
				h(
					Row,
					null,
					h(ui.Button, { onClick: () => ui.toast("已移到废纸篓", { actions: [{ label: "查看", onClick: () => {} }, { label: "撤销", onClick: () => ui.toast("已恢复", { tone: "ok" }) }] }) }, "两个操作"),
					h(ui.Button, { onClick: () => ui.toast("网络已断开，正在重连", { tone: "warn", duration: 0 }) }, "常驻（带关闭）"),
					h(ui.Button, { onClick: () => ui.toast("在顶部", { placement: "top" }) }, "顶部"),
					h(ui.Button, { onClick: () => ui.toast("存到知识库失败：网络断开", { tone: "danger" }) }, "失败（立即播报）")
				),
				h(
					Row,
					{ label: "输入框上方" },
					h("div", { ref: inputRef, style: { width: 360 } }, h(ui.Textarea, { rows: 2, placeholder: "给小巧发消息…" })),
					h(ui.Button, { variant: "primary", onClick: save }, "存到知识库")
				)
			)
		);
	}

	function CoachmarkDemo() {
		const ref = React.useRef(null);
		const ref2 = React.useRef(null);
		const [show, setShow] = useState(true);
		const [show2, setShow2] = useState(true);
		return h(
			Section,
			{ id: "coachmark", title: "Coachmark 引导气泡", api: "open · anchor · placement · title · children · onDismiss · dismissLabel" },
			h(
				Demo,
				{ code: 'h(Coachmark, { anchor: btnRef, open, onDismiss: () => setOpen(false) }, "点这里重新打开")' },
				h(
					Row,
					{ style: { minHeight: 120, alignItems: "flex-start" } },
					h(ui.IconButton, { ref, label: "任务面板", icon: h(I.Folder) }),
					h(ui.Button, { ref: ref2, size: "sm" }, "侧栏"),
					h(ui.Button, { size: "sm", variant: "ghost", onClick: () => (setShow(true), setShow2(true)) }, "再显示一次")
				),
				h(ui.Coachmark, { anchor: ref, open: show, onDismiss: () => setShow(false) }, "点这里重新打开任务面板"),
				h(ui.Coachmark, { anchor: ref2, open: show2, placement: "right", title: "新功能", onDismiss: () => setShow2(false) }, "Bot 的文件都在这里")
			)
		);
	}

	function ActionSheetDemo() {
		const [open, setOpen] = useState(false);
		const [del, setDel] = useState(false);
		const [sort, setSort] = useState("time");
		return h(
			Section,
			{
				id: "action-sheet",
				title: "ActionSheet 底部菜单",
				api: "open · onClose · title · description · actions | items · cancelText · onAction    Dropdown sheet: auto | true | false",
				desc: "手机上的下拉：Dropdown 在触屏窄屏（pointer: coarse + 宽 ≤ 640）上自动变成它；sheet: false 关掉，sheet: true 强制。"
			},
			h(
				Demo,
				{ code: 'h(ActionSheet, { open, onClose, title: "删除这个会话？", description, actions: [{ key: "del", label: "删除", danger: true }] })\nh(Dropdown, { sheet: true, sheetTitle: "排序", trigger, items })' },
				h(
					Row,
					null,
					h(ui.Button, { onClick: () => setDel(true) }, "删除确认"),
					h(ui.ActionSheet, {
						open: del,
						onClose: () => setDel(false),
						title: "删除这个会话？",
						description: "聊天记录会一起删掉，不能恢复。",
						actions: [{ key: "del", label: "删除会话", danger: true, onClick: () => ui.toast("已删除") }]
					}),
					h(ui.Button, { onClick: () => setOpen(true) }, "操作菜单"),
					h(ui.ActionSheet, {
						open,
						onClose: () => setOpen(false),
						actions: [{ key: "a", label: "拍照" }, { key: "b", label: "从相册选择" }, { key: "c", label: "选择文件", desc: "最大 500 MB" }],
						onAction: (k) => ui.toast("选了 " + k)
					}),
					h(ui.Dropdown, {
						sheet: true,
						sheetTitle: "排序与筛选",
						trigger: h(ui.Button, { iconRight: h(I.ChevronDown) }, "Dropdown → 底部菜单"),
						items: [
							{ group: "排序" },
							{ key: "time", radio: true, checked: sort === "time", label: "按时间", icon: h(I.Refresh), onSelect: () => setSort("time") },
							{ key: "name", radio: true, checked: sort === "name", label: "按名称", icon: h(I.File), onSelect: () => setSort("name") },
							"-",
							{ key: "more", label: "更多筛选", icon: h(I.Settings), children: [{ label: "只看我的" }, { label: "只看文件" }] },
							{ key: "clear", label: "清空历史", icon: h(I.Trash), danger: true }
						]
					})
				)
			)
		);
	}

	function ChatSkinDemo() {
		const [plan, setPlan] = useState(false);
		const [open, setOpen] = useState(true);
		return h(
			Section,
			{
				id: "chat-skin",
				title: "对话外观",
				api: "qu-composer · qu-editable · qu-bubble · qu-activity-row · ui.skin.css",
				desc: "对话页的输入卡、用户气泡、过程行。Qiao 自己画的用这些类；dsh 画的元素用 ui.skin.css(名字, 选择器, 选项) 套同一份规则，插件里不抄样式。"
			},
			h(
				Demo,
				{ code: 'const CARD = "[data-composer-card][data-composer-card]";\nui.skin.css("composer", CARD)\nui.skin.css("composer", CARD + ":has([data-qcm-plan=on])", { base: false, tone: "teal" })\nui.skin.css("button", CARD + " button[aria-busy]", { variant: "secondary", size: "toolbar", iconOnly: true, tone: "primary" })' },
				h(
					"div",
					{ className: "qu-composer", "data-tone": plan ? "teal" : undefined, style: { maxWidth: 560, padding: "10px 0 8px", display: "flex", flexDirection: "column", gap: 8 } },
					h("div", { className: "qu-composer-body", style: { padding: "0 12px 10px" } }, h("textarea", { className: "qu-editable", rows: 2, placeholder: "发消息或创建任务", style: { width: "100%", border: 0, outline: 0, resize: "none", background: "transparent", font: "inherit" } })),
					h(
						"div",
						{ style: { display: "flex", alignItems: "center", gap: 4, padding: "0 8px" } },
						h(ui.IconButton, { size: "toolbar", variant: "secondary", label: "添加", icon: h(I.Plus) }),
						h(ui.Button, { size: "toolbar", variant: "ghost", icon: h(I.Edit), iconRight: h(I.ChevronDown) }, "项目内修改"),
						h(ui.IconButton, { size: "toolbar", label: "计划", icon: h(I.Check), pressed: plan, onClick: () => setPlan(!plan) }),
						h(ui.IconButton, { size: "toolbar", label: "上传", icon: h(I.Upload) }),
						h("span", { style: { flex: 1 } }),
						h(ui.Button, { size: "toolbar", variant: "ghost", iconRight: h(I.ChevronDown) }, "自动"),
						h(ui.IconButton, { size: "toolbar", variant: "secondary", tone: "primary", label: "发送", icon: h(I.Send) })
					)
				)
			),
			h(
				Demo,
				{ code: 'ui.skin.css("bubble", "[data-chat-flow] [data-message-bubble]")\nui.skin.css("activity-row", "[data-step-process] button[data-process-activity]")\nui.skin.css("activity-row", "[data-turn-process][data-turn-process]", { tone: "subtle" })\nui.skin.css("activity-guide", "[data-step-process-content]")' },
				h(
					"div",
					{ style: { maxWidth: 560, display: "flex", flexDirection: "column", gap: 10 } },
					h("div", { style: { alignSelf: "flex-end" }, className: "qu-bubble" }, "帮我把周报里的数字核一下"),
					h("button", { type: "button", className: "qu-activity-row", "data-tone": "subtle", style: { border: 0, background: "transparent", padding: 0, fontFamily: "inherit", cursor: "pointer", textAlign: "left" } }, "已完成，用时 12 秒"),
					h("button", { type: "button", className: "qu-activity-row", style: { border: 0, background: "transparent", padding: 0, fontFamily: "inherit", cursor: "pointer", textAlign: "left" }, onClick: () => setOpen(!open) }, "读了 3 个文件，搜索 2 次"),
					open ? h("div", { className: "qu-activity-guide", style: { display: "flex", flexDirection: "column", gap: 4 } }, h("span", { className: "qu-activity-row" }, "读取 周报.xlsx"), h("span", { className: "qu-activity-row" }, "搜索「Q4 营收」")) : null,
					h("div", null, "核对完了，第 3 行的环比写成了 12%，按表里的数应该是 21%。")
				)
			)
		);
	}

	const PAGES = [
		["palettes", Palettes], ["tokens", Tokens], ["fixed-colors", FixedColors], ["button", Buttons], ["icon-button", IconButtons], ["link", LinkDemo],
		["input", Inputs], ["select", Selects], ["inline-select", InlineSelectDemo], ["switch", Switches], ["checkbox", Choices], ["segmented", Segments], ["radio-cards", RadioCardsDemo], ["avatar-picker", AvatarPickerDemo], ["slider", Sliders],
		["combobox", ComboDemo], ["file", FileDemo], ["page-header", PageHeaders], ["tabs", TabsDemo], ["card", Cards], ["settings", Settings],
		["list", Lists], ["collapse", CollapseDemo], ["steps", StepsDemo], ["timeline", TimelineDemo], ["descriptions", DescDemo],
		["drawer", DrawerDemo], ["carousel", CarouselDemo], ["feature", FeatureDemo], ["tag", Tags], ["notice", Notices], ["banner", BannerDemo], ["code", CodeDemo], ["chat-skin", ChatSkinDemo], ["dialog", Dialogs], ["whats-new", WhatsNewDemo],
		["menu", Menus], ["context-menu", ContextDemo], ["tooltip", Tips],
		["menu-rows", MenuRowsDemo], ["context-controlled", ContextControlledDemo], ["popover", PopoverDemo], ["tip-more", TipMoreDemo], ["toast-more", ToastMoreDemo], ["coachmark", CoachmarkDemo], ["action-sheet", ActionSheetDemo], ["progress", Progresses], ["layers", Layers], ["presence", PresenceDemo], ["misc", Misc], ["sample", Sample],
		["appearance", AppearanceDemo]
	];

	/* ------------------------------------------------------------ gap-layout：布局与列表补充 */

	function HeroDemo() {
		const [accent, setAccent] = useState("violet");
		const pages = [
			{ art: "ext", accent: "violet", lead: "给 Qiao 装上", title: "扩展", tail: "技能、连接、插件都在这里", icon: h(I.Sparkle) },
			{ art: "kb", accent: "blue", lead: "把资料放进", title: "知识库", tail: "随时问，随时找", icon: h(I.Folder) },
			{ art: "auto", accent: "green", lead: "定时交给", title: "自动化", tail: "到点开工，做完告诉你", icon: h(I.Refresh) },
			{ art: "plug", accent: "orange", lead: "管理已装的", title: "插件", tail: "开关、更新、卸载", icon: h(I.Settings) },
			{ art: "team", accent: "magenta", lead: "你的", title: "团队", tail: "成员和权限", icon: h(I.User) },
			{ art: "wb", lead: "和 AI 一起用的", title: "工作台", tail: "记账、看板、清单", icon: h(I.Grid) }
		];
		const cur = pages.find((p) => p.accent === accent) || pages[0];
		return h(
			Section,
			{ id: "hero-header", title: "HeroHeader 大页头", api: "lead · title · tail · icon · accent · art · children · top · tools · drag · barSpace", desc: "侧栏打开的大页（扩展、知识库、自动化、插件、团队）用的两行大标题：页名荧光笔划线 + 图标小卡，右边线稿插图（窄于 760px 隐藏）。强调色读 --qu-accent-*。" },
			h(
				Demo,
				{ code: 'h(HeroHeader, { lead: "给 Qiao 装上", title: "扩展", tail: "技能、连接、插件都在这里",\n  icon: h(I.Sparkle), accent: "violet", art: "ext" },\n  h(Tabs, …), h(SearchInput, …))' },
				h(
					"div",
					{ className: "g-stack" },
					h(ui.Segmented, { size: "sm", value: accent, onChange: setAccent, "aria-label": "页", options: pages.map((p) => ({ value: p.accent, label: p.title })) }),
					h(
						ui.HeroHeader,
						{ key: cur.art, lead: cur.lead, title: cur.title, tail: cur.tail, icon: cur.icon, accent: cur.accent, art: cur.art },
						h(ui.Tabs, { defaultValue: "all", items: [{ value: "all", label: "全部" }, { value: "on", label: "已启用" }] }),
						h("div", { style: { display: "flex", gap: 8 } }, h(ui.SearchInput, { size: "sm", style: { width: 200 } }), h(ui.Button, { variant: "primary", size: "sm", icon: h(I.Plus) }, "添加"))
					),
					h("div", { style: { maxWidth: 520, borderTop: "1px dashed var(--qu-border)", paddingTop: 8 } }, h(ui.HeroHeader, { lead: "窄的时候", title: "插图隐藏", tail: "大标题缩小", accent: "#0a7ea4", art: "kb", icon: h(I.Globe) }))
				)
			),
			h(
				Demo,
				{ code: '// 大页：上面留工具行（Mac 窗口再让红绿灯），整块拖窗口；下一节的上边距直接接着筛选行算\nh(HeroHeader, { top: true, drag: true, barSpace: 0, … }, h(Tabs, …))\nh(HeroHeader, { tools: h(IconButton, { label: "刷新", icon: h(I.Refresh) }), … })' },
				h(
					"div",
					{ className: "g-grid" },
					h(
						"div",
						{ style: { border: "1px dashed var(--qu-border)", borderRadius: "var(--qu-r-lg)", padding: "0 16px 16px" } },
						h(ui.HeroHeader, { top: true, drag: true, barSpace: 0, lead: "把资料放进", title: "知识库", tail: "随时问，随时找", accent: "blue", icon: h(I.Folder) }, h(ui.Tabs, { defaultValue: "all", items: [{ value: "all", label: "全部" }, { value: "mine", label: "我的" }] })),
						h("div", { style: { marginTop: 16, fontSize: 12.5, color: "var(--qu-muted)" } }, "top: true · barSpace: 0（下一节 16px 直接接着标签行）")
					),
					h(
						"div",
						{ style: { border: "1px dashed var(--qu-border)", borderRadius: "var(--qu-r-lg)", padding: "0 16px 16px" } },
						h(ui.HeroHeader, { tools: h(ui.IconButton, { size: "sm", label: "刷新", icon: h(I.Refresh), onClick: () => ui.toast("刷新") }), lead: "定时交给", title: "自动化", tail: "到点开工", accent: "green", icon: h(I.Refresh) }),
						h("div", { style: { fontSize: 12.5, color: "var(--qu-muted)" } }, "tools：按钮放在工具行里，大标题起始高度不变")
					)
				)
			)
		);
	}

	function CardHitDemo() {
		const [on, setOn] = useState({ a: true, b: false });
		const [sel, setSel] = useState("a");
		return h(
			Section,
			{ id: "card-hit", title: "Card：可点 + 独立控件", api: "interactive + extra · ellipsis · disabled", desc: "interactive 又有 extra 时，整卡由标题里的按钮覆盖（点卡面打开详情），右侧开关 / 按钮浮在上层，各自能 Tab 到，不会 button 套 button。卡面按钮的 aria-describedby 自动指向说明，读屏读完标题接着读说明 / 状态行。ellipsis 让标题和说明各一行，说明里的 Status 也一起省略。" },
			h(
				Demo,
				{ code: 'h(Card, { interactive: true, onClick: openDetail, ellipsis: true, icon, title, desc,\n  extra: h(Switch, { checked, onChange, "aria-label": title }) })' },
				h(
					"div",
					{ className: "g-grid" },
					h(ui.Card, { interactive: true, ellipsis: true, onClick: () => ui.toast("打开「日历」详情"), icon: h(I.Bell), title: "日历", desc: "让 agent 查看和新建系统日历里的日程，改动前先问你", extra: h(ui.Switch, { size: "sm", checked: on.a, onChange: (v) => setOn(Object.assign({}, on, { a: v })), "aria-label": "日历" }) }),
					h(ui.Card, { interactive: true, ellipsis: true, onClick: () => ui.toast("打开「一个名字很长很长很长的技能」"), icon: h(I.Sparkle), title: "一个名字很长很长很长很长很长的技能", desc: "说明也很长很长很长很长很长很长很长很长很长很长", extra: h(ui.IconButton, { size: "sm", label: "更多", icon: h(I.More), onClick: () => ui.toast("更多") }) }),
					h(ui.Card, { interactive: true, disabled: true, icon: h(I.Lock), title: "不可用", desc: "disabled", extra: h(ui.Switch, { size: "sm", disabled: true, "aria-label": "不可用" }) }),
					h(ui.Card, { interactive: true, ellipsis: true, onClick: () => ui.toast("打开「浏览器」详情"), icon: h(I.Globe), title: "浏览器", desc: h(ui.Status, { tone: "danger" }, "出错：找不到 Chrome，请先安装或在设置里指定浏览器路径"), extra: h(ui.Switch, { size: "sm", checked: on.b, onChange: (v) => setOn(Object.assign({}, on, { b: v })), "aria-label": "浏览器" }) })
				),
				h(
					"div",
					{ className: "g-grid", style: { borderTop: "1px dashed var(--qu-border)" } },
					["a", "b"].map((k) =>
						h(ui.Card, { key: k, interactive: true, selected: sel === k, onClick: () => setSel(k), title: k === "a" ? "带团队" : "自己用", desc: "可选中 + extra 里的按钮", extra: h(ui.Button, { size: "sm", variant: "ghost", onClick: () => ui.toast("了解 " + k) }, "了解") })
					)
				)
			)
		);
	}

	function SettingsMoreDemo() {
		const [name, setName] = useState("小巧");
		return h(
			Section,
			{ id: "settings-more", title: "Settings：嵌入 / 另起一行 / 行内错误", api: "SettingsGroup: desc · plain    SettingsRow: stacked · error · plain" },
			h(
				Demo,
				{ code: 'h(SettingsGroup, { title: "热力图", desc: "只在这台电脑上统计", plain: true },\n  h(SettingsRow, { title: "显示热力图", control: h(Switch, …) }),\n  h(SettingsRow, { title: "名字", stacked: true, error, control: h(Input, …) }))' },
				h(
					"div",
					{ className: "g-stack", style: { maxWidth: 560 } },
					h(
						ui.SettingsGroup,
						{ title: "嵌在 dsh 列表里（plain）", desc: "没有外框，行不缩进，每行下面一条线；组说明写在标题下面。", plain: true },
						h(ui.SettingsRow, { title: "显示会话热力图", desc: "新会话页顶部", control: h(ui.Switch, { defaultChecked: true, "aria-label": "显示会话热力图" }) }),
						h(ui.SettingsRow, { title: "输入预测", control: h(ui.Switch, { "aria-label": "输入预测" }) }),
						h(ui.SettingsRow, { title: "存到知识库", control: "默认库", onClick: () => ui.toast("选库") })
					),
					h(
						ui.SettingsGroup,
						{ title: "Bot 设置", desc: "改动立即生效" },
						h(ui.SettingsRow, {
							icon: h(I.User),
							title: "名字",
							desc: "群里 @ 它时用的名字",
							stacked: true,
							error: name.trim() ? null : "名字不能为空",
							control: h(ui.Input, { value: name, onValueChange: setName, invalid: !name.trim(), "aria-label": "名字", style: { width: "100%" } })
						}),
						h(ui.SettingsRow, { icon: h(I.Moon), title: "回复方式", stacked: true, control: h(ui.Segmented, { block: true, size: "sm", defaultValue: "a", options: [{ value: "a", label: "被 @ 才回" }, { value: "b", label: "相关就回" }, { value: "c", label: "都回" }] }) }),
						h(ui.SettingsRow, { icon: h(I.Globe), title: "同步到云端", error: "上次同步失败：网络断开", control: h(ui.Button, { size: "sm" }, "重试") })
					)
				)
			)
		);
	}

	function ListMoreDemo() {
		const [sel, setSel] = useState(0);
		const acts = (name) => h(Fragment, null, h(ui.IconButton, { size: "sm", label: "重命名 " + name, icon: h(I.Edit), onClick: () => ui.toast("重命名 " + name) }), h(ui.IconButton, { size: "sm", label: "删除 " + name, icon: h(I.Trash), onClick: () => ui.toast("删除 " + name) }));
		return h(
			Section,
			{ id: "list-more", title: "ListItem：键盘可达 / 禁用 / 多行", api: "role · disabled · wrap · metaPlacement · align · hit · htmlTitle · data-*", desc: "actions 没悬停时只是看不见，Tab 到行里时显出来（触屏上常显）。可点的行默认 role=option，可改 role。metaPlacement: below 时时间在说明下面；align: center 让多行行的图标、右侧箭头居中。" },
			h(
				Demo,
				{ code: 'h(ListItem, { role: "button", title, meta: "10:24", metaPlacement: "below", wrap: true,\n  htmlTitle: fullPath, "data-path": path, actions, disabled, onClick })' },
				h(
					"div",
					{ className: "g-grid" },
					h(
						ui.List,
						{ role: "listbox", "aria-label": "文件" },
						h(ui.ListItem, { icon: h(I.File), title: "本周周报.md", meta: "10:24", selected: sel === 0, onClick: () => setSel(0), actions: acts("本周周报.md"), htmlTitle: "/Users/me/Documents/本周周报.md", "data-path": "/Users/me/Documents/本周周报.md" }),
						h(ui.ListItem, { icon: h(I.Folder), title: "门店人流", desc: "12 个文件", meta: "昨天", selected: sel === 1, onClick: () => setSel(1), actions: acts("门店人流") }),
						h(ui.ListItem, { icon: h(I.Lock), title: "没有权限的文件夹", meta: "—", disabled: true, onClick: () => {} })
					),
					h(
						ui.List,
						{ "aria-label": "任务" },
						h(ui.ListItem, { role: "button", icon: h(I.Sparkle), wrap: true, metaPlacement: "below", title: "整理本周门店人流数据，做成一页图表发到群里", meta: "小巧 · 10:24", desc: "已交付 2 个文件；等你确认图表配色后再发到群里。", onClick: () => ui.toast("打开任务"), actions: acts("任务") }),
						h(ui.ListItem, { role: "button", icon: h(I.File), metaPlacement: "below", title: "季度复盘.pptx", meta: "11-28 · 2.4 MB", onClick: () => ui.toast("打开文件") }),
						h(ui.ListItem, { role: "button", icon: h(I.Sparkle), wrap: true, align: "center", title: "每天早上整理昨天的会话，归档到「工作资料」", desc: "align: center，右侧箭头垂直居中", meta: h(I.ChevronRight, { style: { width: 16, height: 16, display: "block" } }), onClick: () => ui.toast("打开整理") })
					)
				)
			),
			h(
				Demo,
				{ code: '// 整行鼠标可点，键盘只 Tab 到标题按钮和 actions 里的按钮（不按钮套按钮）\nh(List, { "aria-label": "文件夹" },\n  h(ListItem, { hit: true, icon, title: "合同", desc: "12 个文件", selected, onClick: open, actions }))' },
				h(
					ui.List,
					{ "aria-label": "文件夹", style: { maxWidth: 360 } },
					[
						["合同", "12 个文件"],
						["门店人流", "3 个文件 · 1 个子文件夹"],
						["一个名字很长很长很长很长很长很长很长的文件夹", "空"]
					].map(([n, d], i) => h(ui.ListItem, { key: n, hit: true, icon: h(I.Folder), title: n, desc: d, selected: sel === 10 + i, onClick: () => (setSel(10 + i), ui.toast("打开「" + n + "」")), actions: acts(n) }))
				)
			)
		);
	}

	function NavDemo() {
		const [active, setActive] = useState("xq");
		const [botsOpen, setBotsOpen] = useState(true);
		const bots = [
			{ id: "xq", name: "小巧", tags: h(ui.Tag, { size: "sm", tone: "primary" }, "主助手"), desc: "正在整理周报…", status: "busy", time: "10:24", lg: true },
			{ id: "dd", name: "数据分析师", tags: h(ui.Tag, { size: "sm" }, "数据"), desc: "等你确认图表配色", status: "waiting", time: "10:02", unread: 2 },
			{ id: "wr", name: "一个名字很长很长很长很长的写作助手", desc: "空闲", time: "昨天" },
			{ id: "off", name: "设计助手", desc: "离线 · 在另一台电脑上", status: "offline", time: "周一" }
		];
		const rooms = [
			{ id: "r1", name: "门店周报群", desc: "小巧：已发到群里", time: "09:40", unread: 5 },
			{ id: "r2", name: "产品讨论", desc: "数据分析师：好的", time: "周一" }
		];
		const menu = (n) => [
			{ key: "settings", label: "设置", icon: h(I.Settings), onSelect: () => ui.toast(n + " 设置") },
			{ key: "pin", label: "置顶", onSelect: () => ui.toast(n + " 置顶") }
		];
		const row = (b) =>
			h(ui.NavRow, {
				key: b.id,
				size: b.lg ? "lg" : "md",
				avatar: h(ui.Avatar, { name: b.name, size: b.lg ? 40 : 36 }),
				title: b.name,
				tags: b.tags,
				desc: b.desc,
				status: b.status,
				time: b.time,
				unread: b.unread,
				active: active === b.id,
				onClick: () => setActive(b.id),
				menu: menu(b.name)
			});
		return h(
			Section,
			{ id: "nav-row", title: "NavRow / NavSection 侧栏", api: "NavRow: avatar · title · tags · desc · status · time · unread · menu · active    NavSection: title · count · open · action", desc: "Bot 团队列表的行和「助手 / 群聊」折叠头。status：busy 呼吸点、waiting 黄点、error 红点、offline 灰点。行主体是按钮，菜单按钮在旁边（不嵌套），悬停或 Tab 到时盖住时间出现；未读角标常在。收起时 children 可用函数只留正在看的和有未读的。" },
			h(
				Demo,
				{ code: 'h(NavSection, { title: "助手", count: bots.length, action: h(IconButton, { label: "新建助手", icon }) },\n  (open) => (open ? bots : bots.filter(b => b.active || b.unread)).map(b =>\n    h(NavRow, { avatar, title: b.name, tags, desc, status: "busy", time, unread, active, onClick, menu })))' },
				h(
					"div",
					{ style: { width: 280, padding: "4px 8px 8px", background: "var(--qu-surface-2)", borderRadius: "var(--qu-r-xl)", border: "1px solid var(--qu-border)" } },
					h(
						ui.NavSection,
						{ title: "助手", count: bots.length, open: botsOpen, onOpenChange: setBotsOpen, action: h(ui.IconButton, { size: "sm", label: "新建助手", icon: h(I.Plus), onClick: () => ui.toast("新建助手") }) },
						(open) => (open ? bots : bots.filter((b) => b.id === active || b.unread)).map(row)
					),
					h(ui.NavSection, { title: "群聊", count: rooms.length, defaultOpen: true, action: h(ui.IconButton, { size: "sm", label: "新建群聊", icon: h(I.Plus) }) }, rooms.map(row))
				)
			)
		);
	}

	function TableDemo() {
		const [compact, setCompact] = useState(false);
		const rows = [
			{ key: 1, name: "Alex", email: "alex@example.com", role: "管理员", used: 1280, at: "12-01 10:24" },
			{ key: 2, name: "小林", email: "a-very-long-email-address-for-testing@example.com", role: "成员", used: 64, at: "11-30 18:02" },
			{ key: 3, name: "阿杰", email: "jie@example.com", role: "只读", used: 0, at: "—" }
		];
		const cols = [
			{ key: "name", title: "成员", render: (r) => h("span", { style: { display: "inline-flex", alignItems: "center", gap: 8 } }, h(ui.Avatar, { name: r.name, size: 22 }), r.name) },
			{ key: "email", title: "邮箱", ellipsis: true, width: 200 },
			{ key: "role", title: "角色", render: (r) => h(ui.Tag, { size: "sm", tone: r.role === "管理员" ? "primary" : "neutral" }, r.role) },
			{ key: "used", title: "用量（积分）", align: "right", render: (r) => r.used.toLocaleString() },
			{ key: "at", title: "最近调用", align: "right" },
			{ key: "op", title: h("span", { className: "qu-sr" }, "操作"), align: "right", render: (r) => h(ui.Button, { size: "sm", variant: "ghost", onClick: (e) => (e.stopPropagation(), ui.toast("移出 " + r.name)) }, "移出") }
		];
		const [stackW, setStackW] = useState(360);
		const stackCols = cols.map((c) => (c.key === "name" || c.key === "op" ? Object.assign({}, c, { stackLabel: false }) : c));
		return h(
			Section,
			{ id: "table", title: "Table 表格", api: "columns: [{ key, title, align, width, ellipsis, render, stackLabel }] · data · rowKey · empty · size · bordered · stickyHeader · maxHeight · onRowClick · stackBelow" },
			h(
				Demo,
				{ code: 'h(Table, { columns, data, size: "sm", bordered: true, empty: "还没有成员" })' },
				h(
					"div",
					{ className: "g-stack" },
					h(ui.SwitchField, { label: "紧凑", checked: compact, onChange: setCompact }),
					h(ui.Table, { "aria-label": "成员", columns: cols, data: rows, size: compact ? "sm" : "md", bordered: true, onRowClick: (r) => ui.toast("打开 " + r.name) }),
					h("div", { style: { maxWidth: 420 } }, h(ui.Table, { caption: "用量构成（窄容器横向滚动）", columns: cols, data: rows.slice(0, 2), size: "sm" })),
					h(ui.Table, { columns: cols.slice(0, 4), data: [], empty: h(ui.Empty, { icon: h(I.User), title: "还没有成员" }, "邀请同事一起用知识库。"), bordered: true })
				)
			),
			h(
				Demo,
				{ code: '// 容器窄于 560px 时每行一张卡；名称、操作两列不带标签\nh(Table, { columns: [{ key: "name", title: "成员", stackLabel: false }, …, { key: "op", stackLabel: false, … }],\n  data, stackBelow: 560 })' },
				h(
					"div",
					{ className: "g-stack" },
					h(ui.Segmented, { size: "sm", value: String(stackW), onChange: (v) => setStackW(Number(v)), "aria-label": "容器宽度", options: [{ value: "720", label: "720px" }, { value: "520", label: "520px" }, { value: "360", label: "360px" }] }),
					h("div", { style: { maxWidth: stackW, width: "100%" } }, h(ui.Table, { "aria-label": "成员（可堆叠）", columns: stackCols, data: rows, bordered: true, stackBelow: 560, onRowClick: (r) => ui.toast("打开 " + r.name) }))
				)
			)
		);
	}

	function BreadcrumbDemo() {
		const path = ["我的电脑", "Users", "alex", "Documents", "工作", "2026 年度复盘资料", "门店"];
		const [over, setOver] = useState(null);
		return h(
			Section,
			{ id: "breadcrumb", title: "Breadcrumb 路径", api: "items: [{ key, label, href, onClick, icon, props, dropOver }] · maxItems · separator · lastClickable · current" },
			h(
				Demo,
				{ code: 'h(Breadcrumb, { maxItems: 4, items: path.map((p, i) => ({ key: i, label: p, onClick: () => go(i) })) })' },
				h(
					"div",
					{ className: "g-stack" },
					h(ui.Breadcrumb, { items: path.slice(0, 4).map((p, i) => ({ key: i, label: p, icon: i === 0 ? h(I.Globe) : undefined, onClick: () => ui.toast("到 " + p) })) }),
					h(ui.Breadcrumb, { maxItems: 4, items: path.map((p, i) => ({ key: i, label: p, onClick: () => ui.toast("到 " + p) })) })
				)
			),
			h(
				Demo,
				{ code: 'h(Breadcrumb, { lastClickable: true, items: path.map((p, i) => ({ key: i, label: p, onClick: () => go(i),\n  dropOver: over === i,\n  props: { onDragOver: (e) => (e.preventDefault(), setOver(i)), onDragLeave: () => setOver(null), onDrop: (e) => move(e, i) } })) })' },
				h(
					"div",
					{ className: "g-stack" },
					h(
						"div",
						{ style: { display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" } },
						h("span", { draggable: true, onDragStart: (e) => e.dataTransfer.setData("text/plain", "周报.md"), style: { display: "inline-flex", alignItems: "center", gap: 6, padding: "4px 10px", border: "1px solid var(--qu-border)", borderRadius: "var(--qu-r-md)", cursor: "grab", fontSize: 12.5 } }, h(I.File), "周报.md（拖到路径上）"),
						h(ui.Breadcrumb, {
							lastClickable: true,
							items: path.slice(0, 4).map((p, i) => ({
								key: i,
								label: p,
								onClick: () => ui.toast(i === 3 ? "刷新当前文件夹" : "到 " + p),
								dropOver: over === i,
								props: {
									"data-folder": p,
									onDragOver: (e) => (e.preventDefault(), over !== i && setOver(i)),
									onDragLeave: () => setOver(null),
									onDrop: (e) => (e.preventDefault(), setOver(null), ui.toast("移到 " + p))
								}
							}))
						})
					),
					h(ui.Breadcrumb, { current: false, items: path.slice(0, 3).map((p, i) => ({ key: i, label: p, onClick: () => ui.toast("回到 " + p) })) })
				)
			)
		);
	}

	function LayoutMiscDemo() {
		const shellRef = React.useRef(null);
		const [live, setLive] = useState(null);
		return h(
			Section,
			{ id: "layout-misc", title: "Disclosure flush / Empty 虚线 / Timeline 长元信息 / ResizeHandle 左右边", api: "flush · bordered=\"dashed\" · maxWidth · layout=\"stacked\" · meta · edge=\"left\" · onResizing · cssVar" },
			h(
				Demo,
				{ code: 'h(Disclosure, { title: "今天", flush: true, defaultOpen: true }, …)\nh(Empty, { bordered: "dashed", title, action }, 说明)\nh(Timeline, { layout: "stacked", items: [{ time, meta, title, desc }] })\nh(ResizeHandle, { edge: "left", min: 280, max: 560, width, onResize })' },
				h(
					"div",
					{ className: "g-grid" },
					h(
						"div",
						null,
						h(ui.Disclosure, { title: "今天", flush: true, defaultOpen: true }, h(ui.List, null, h(ui.ListItem, { icon: h(I.File), title: "周报.md", meta: "10:24" }), h(ui.ListItem, { icon: h(I.File), title: "人流.xlsx", meta: "09:10" }))),
						h(ui.Disclosure, { title: "昨天（不 flush，对比）", defaultOpen: true }, h(ui.List, null, h(ui.ListItem, { icon: h(I.File), title: "草稿.md", meta: "18:02" })))
					),
					h(ui.Empty, { bordered: "dashed", icon: h(I.Sparkle), title: "还没有技能", action: h(ui.Button, { size: "sm", variant: "primary", icon: h(I.Plus) }, "添加技能") }, "技能是一份说明加几个脚本，教 agent 用固定的方式做一类事；装好后在对话里直接说要做什么就行。")
				),
				h(
					"div",
					{ className: "g-grid", style: { borderTop: "1px dashed var(--qu-border)" } },
					h(ui.Timeline, {
						items: [
							{ time: "2026-12-01 10:24", meta: "手动 · agent-desktop-mac", title: "新增", tone: "ok", desc: "喜欢简洁的周报格式" },
							{ time: "2026-11-30 18:02", meta: "对话中学到 · 小巧", title: "更新内容", tone: "primary" }
						]
					}),
					h(ui.Timeline, {
						layout: "stacked",
						items: [
							{ time: "2026-12-01 10:24", meta: "手动 · agent-desktop-mac", title: "新增", tone: "ok", desc: "喜欢简洁的周报格式" },
							{ time: "2026-11-30 18:02", meta: "对话中学到 · 小巧", title: "更新内容", tone: "primary" }
						]
					})
				),
				h(
					"div",
					{ style: { display: "flex", height: 140, border: "1px solid var(--qu-border)", borderRadius: "var(--qu-r-xl)", overflow: "hidden" } },
					h("div", { style: { flex: 1, padding: 12, color: "var(--qu-muted)", fontSize: 12.5 } }, "主区"),
					h("div", { style: { position: "relative", width: 240, flex: "none", borderLeft: "1px solid var(--qu-border)", background: "var(--qu-surface-2)", padding: 12, fontSize: 12.5, color: "var(--qu-muted)" } }, "侧栏：拖左边改宽（←→ 键也行，双击复原）", h(ui.ResizeHandle, { edge: "left", min: 180, max: 480 }))
				)
			),
			h(
				Demo,
				{ code: '// 拖动途中把宽度写进 --side-w（写在外层），聊天区按它让位；onResizing 每动一下回调\nh(ResizeHandle, { edge: "left", min: 180, max: 420, cssVar: "--side-w", cssVarRef: shellRef, onResizing: setLive, onResize: save })' },
				h(
					"div",
					{ ref: shellRef, style: { position: "relative", height: 140, border: "1px solid var(--qu-border)", borderRadius: "var(--qu-r-xl)", overflow: "hidden", fontSize: 12.5, color: "var(--qu-muted)" } },
					h("div", { style: { position: "absolute", inset: 0, right: "var(--side-w, 240px)", padding: 12 } }, "聊天区：right = var(--side-w, 240px)，拖动时同步让位", h("div", { style: { marginTop: 8, color: "var(--qu-fg)" } }, "onResizing：", live == null ? "—" : live + "px")),
					h("div", { style: { position: "absolute", top: 0, bottom: 0, right: 0, width: 240, borderLeft: "1px solid var(--qu-border)", background: "var(--qu-surface-2)", padding: 12 } }, "侧栏（浮在右边）", h(ui.ResizeHandle, { edge: "left", min: 180, max: 420, cssVar: "--side-w", cssVarRef: shellRef, onResizing: setLive }))
				)
			)
		);
	}

	function MarkdownDemo() {
		const sample = [
			"## 本周门店人流",
			"",
			"整体比上周 **上升 12%**，周末是高峰；*工作日午间* 有明显低谷。数据见 [原始表格](https://example.com/sheet)，或直接访问 https://example.com/report。",
			"",
			"- 新开的 `B2` 门店贡献最多",
			"- 需要跟进：",
			"  1. 周三晚间的 ~~系统故障~~ 已修复",
			"  2. 周末加派人手",
			"- [x] 整理原始数据",
			"- [ ] 发到群里",
			"",
			"> 小结：保持周末排班，工作日午间可以做活动。",
			"",
			"| 门店 | 人流 | 环比 |",
			"| :-- | --: | :-: |",
			"| A1 | 12,480 | +8% |",
			"| B2 | 9,032 | +31% |",
			"",
			"```python",
			"df.groupby('store')['visits'].sum()",
			"```",
			"",
			"---",
			"",
			"不安全的链接只显示文字：[点我](javascript:alert(1))，原始 HTML 原样显示：<b>不加粗</b>。"
		].join("\n");
		return h(
			Section,
			{ id: "markdown", title: "Markdown 正文", api: "text · breaks · streaming · onLinkClick · renderLink · renderImage · renderCode · protocols", desc: "不依赖第三方库的安全子集。原始 HTML 当文字显示（只认 <br>），链接 / 图片按协议白名单过滤。接口和 dsh MarkdownText 一样传 text / streaming。" },
			h(
				Demo,
				{ code: 'h(Markdown, { text, streaming, onLinkClick: (href, e) => { e.preventDefault(); openExternal(href); } })' },
				h("div", { className: "g-stack", style: { maxWidth: 620, fontSize: 14 } }, h(ui.Markdown, { text: sample, onLinkClick: (href, e) => (e.preventDefault(), ui.toast("打开 " + href)) }))
			)
		);
	}

	{
		const after = (list, id, entries, getId) => {
			const i = list.findIndex((x) => getId(x) === id);
			list.splice(i < 0 ? list.length : i + 1, 0, ...entries);
		};
		const sid = (s) => s.id;
		const pid = (p) => p[0];
		after(SECTIONS, "page-header", [{ id: "hero-header", label: "HeroHeader 大页头" }], sid);
		after(SECTIONS, "card", [{ id: "card-hit", label: "Card 可点 + 控件" }], sid);
		after(SECTIONS, "settings", [{ id: "settings-more", label: "Settings 嵌入 / 错误" }], sid);
		after(SECTIONS, "list", [{ id: "list-more", label: "ListItem 键盘 / 多行" }, { id: "nav-row", label: "NavRow 侧栏行" }], sid);
		after(SECTIONS, "descriptions", [{ id: "table", label: "Table 表格" }, { id: "breadcrumb", label: "Breadcrumb 路径" }, { id: "layout-misc", label: "布局补充" }], sid);
		after(SECTIONS, "code", [{ id: "markdown", label: "Markdown 正文" }], sid);
		after(PAGES, "page-header", [["hero-header", HeroDemo]], pid);
		after(PAGES, "card", [["card-hit", CardHitDemo]], pid);
		after(PAGES, "settings", [["settings-more", SettingsMoreDemo]], pid);
		after(PAGES, "list", [["list-more", ListMoreDemo], ["nav-row", NavDemo]], pid);
		after(PAGES, "descriptions", [["table", TableDemo], ["breadcrumb", BreadcrumbDemo], ["layout-misc", LayoutMiscDemo]], pid);
		after(PAGES, "code", [["markdown", MarkdownDemo]], pid);
	}

	function App() {
		const root = document.documentElement;
		const q = new URLSearchParams(location.search);
		const only = q.get("only");
		const [palette, setPalette] = useState(q.get("palette") || (PALETTES.some((p) => p.value === localStorage.getItem("qu-palette")) ? localStorage.getItem("qu-palette") : "cocoa"));
		const [mode, setMode] = useState(q.get("mode") || localStorage.getItem("qu-mode") || "light");
		const [active, setActive] = useState("palettes");
		const [lang, setLangState] = useState(q.get("lang") || localStorage.getItem("qu-lang") || "zh");
		const [modePref, setModePref] = useState(mode);
		const setLang = (l) => {
			setLangState(l);
			ui.setLocale(l);
			localStorage.setItem("qu-lang", l);
		};
		React.useEffect(() => {
			ui.setLocale(lang);
		}, []);
		React.useEffect(() => {
			if (modePref === "system") {
				const mq = matchMedia("(prefers-color-scheme: dark)");
				const f = () => setMode(mq.matches ? "dark" : "light");
				f();
				mq.addEventListener("change", f);
				return () => mq.removeEventListener("change", f);
			}
			setMode(modePref);
			return undefined;
		}, [modePref]);
		const [motion, setMotion] = useState("system");
		React.useEffect(() => {
			if (motion === "system") root.removeAttribute("data-qu-motion");
			else root.setAttribute("data-qu-motion", motion);
		}, [motion]);
		const appearance = { palette, setPalette, mode, modePref, setModePref, lang, setLang, motion, setMotion };
		React.useEffect(() => {
			root.setAttribute("data-qu-palette", palette);
			root.setAttribute("data-qu-mode", mode);
			localStorage.setItem("qu-palette", palette);
			localStorage.setItem("qu-mode", mode);
		}, [palette, mode]);
		React.useEffect(() => {
			const obs = new IntersectionObserver(
				(entries) => {
					const vis = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
					if (vis[0]) setActive(vis[0].target.id);
				},
				{ rootMargin: "-60px 0px -65% 0px" }
			);
			document.querySelectorAll(".g-section").forEach((s) => obs.observe(s));
			return () => obs.disconnect();
		}, []);
		return h(
			"div",
			{ className: "g-shell" },
			h(
				"aside",
				{ className: "g-side" },
				h("div", { className: "g-brand" }, h("span", { className: "g-brand-mark" }, "Q"), "qiao-ui", h("small", null, ui.version)),
				h(
					ui.List,
					{ role: "listbox" },
					SECTIONS.map((s, i) =>
						s.group
							? h("div", { key: "g" + i, className: "g-nav-group" }, s.group)
							: h(ui.ListItem, {
									key: s.id,
									title: s.label,
									selected: active === s.id,
									onClick: () => {
										setActive(s.id);
										document.getElementById(s.id).scrollIntoView({ behavior: "smooth" });
									}
							  })
					)
				)
			),
			h(
				"main",
				{ className: "g-main" },
				h(
					"div",
					{ className: "g-top" },
					h("span", { className: "g-top-title" }, "Qiao 组件库 · 作为 dsh-qiao-ui 插件的基础"),
					h(ui.Select, { size: "sm", value: palette, onChange: setPalette, options: PALETTES, "aria-label": "主题", style: { minWidth: 120 } }),
					h(ui.Segmented, { size: "sm", value: lang, onChange: setLang, "aria-label": "语言", options: [{ value: "zh", label: "中" }, { value: "en", label: "EN" }] }),
					h(ui.Segmented, { size: "sm", value: mode, onChange: (m) => (setModePref(m), setMode(m)), "aria-label": "明暗", options: [{ value: "light", icon: h(I.Sun), title: "浅色" }, { value: "dark", icon: h(I.Moon), title: "深色" }] })
				),
				h(
					"div",
					{ className: "g-content" },
					PAGES.filter(([id]) => !only || only.split(",").includes(id)).map(([id, C]) => h(C, Object.assign({ key: id }, id === "appearance" ? appearance : null)))
				)
			),
			h(ui.ToastHost)
		);
	}

	{
		const q = new URLSearchParams(location.search);
		document.documentElement.setAttribute("data-qu-palette", q.get("palette") || (PALETTES.some((p) => p.value === localStorage.getItem("qu-palette")) ? localStorage.getItem("qu-palette") : "cocoa"));
		document.documentElement.setAttribute("data-qu-mode", q.get("mode") || localStorage.getItem("qu-mode") || "light");
	}
	ReactDOM.createRoot(document.getElementById("root")).render(h(App));
})();
