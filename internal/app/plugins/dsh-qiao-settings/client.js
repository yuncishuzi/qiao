window.__ModuleLoader__.load({
	id: "dsh-qiao-settings",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		/**
		 * Qiao 的设置壳：代替 dsh 的 ui-settings-general（qiao.patch.yml 里停用了那一行），自己画整页设置。
		 *
		 * dsh 的设置壳占住侧栏的 `sidebar.settings`，并在那里声明设置的一串子插槽；一个插槽只能由一处声明，
		 * 所以要换样子就得整套接过来。这里声明同名、同 kind / scope 的插槽（SHELL_CHILDREN），store 的形状和动作也
		 * 一样（open / close / select / openSection，create() 每次给同一个实例），往里登记的各方（账号菜单、
		 * 各分区、通用里的各行）不用改。dsh 壳顺带做的事也在这里接着做：
		 * - 「通用」分区本身和其中的「显示代码工作视图」（developer-tools）一行；
		 * - ⌘, 打开 / 关闭设置（`settings.open` 快捷键）；
		 * - 侧栏底部那一行：账号按钮（settings.launcher，没人登记时是齿轮按钮）和连接状态（重新连接中 / 连接异常）；
		 * - 引导步骤（settings.onboarding）的调度：空白主会话时按顺序挂一个；
		 * - 服务版本变了时问要不要刷新（shell.overlay host-release-change）；
		 * - `settings` 命名空间的文案。
		 * 没接的：Electron 才有的桌面更新 / 更新渠道（Qiao 是 Wails，没有 window.dshDesktop）；「当前版本」一行（Qiao 一直藏着，
		 * 版本在「关于 Qiao」里）；「打开配置文件」（Qiao 一直藏着：打开的是 dsh 的配置文档，Qiao 的设置不在那里）。
		 *
		 * 样子：整页。左栏「返回应用」、搜索框和分组的菜单（GROUPS），右边一张卡片：大标题 + 当前分区。「通用」和「外观」
		 * 「通用」「外观」「对话」「快捷键」「隐私与权限」几页的行由本插件排成圆角卡片里一行一项（settings.general.item 的各行，
		 * 按 ITEM_PAGES 分页，名单外的都留在「通用」）。
		 * 窄于 768px 时变成一列：顶上返回 + 搜索，菜单横排，下面是内容。
		 */
		const react = require("react");
		const reactDom = require("react-dom");
		const ui = require("dsh-qiao-ui");
		const prim = require("@deepseek-ai/dsh-client-ui-primitives");
		const storeLib = require("@deepseek-ai/dsh-client-store");
		const slotsLib = require("@deepseek-ai/dsh-client-ui-slots");
		const h = react.createElement;

		//#region 文案
		/** dsh 设置壳的命名空间：别的插件可能按这个名字找「设置」「打开设置」等字，键和 dsh 的一致。 */
		const NS = "settings";
		const DICTS = {
			zh: {
				trigger: "设置",
				"shortcut.open": "打开设置",
				title: "设置",
				close: "关闭",
				"general.nav": "通用",
				"developerTools.title": "显示代码工作视图",
				"developerTools.error": "保存失败，请重试",
				"developerTools.description": "显示轨迹和代码差异，可切换全部 Agent 预设",
				"connection.error": "连接异常，刷新重试",
				"connection.connecting": "重新连接中",
				"connection.connected": "连接成功",
				"connection.reconnect": "连接异常，点击立即重连",
				"connection.restart": "连接中断，正在重试，点击立即重连",
				"hostRelease.title": "服务版本变化",
				"hostRelease.description": "服务版本已变化，本页面已暂停热更新，刷新后加载新版本。",
				"hostRelease.service": "服务",
				"hostRelease.page": "页面",
				"hostRelease.unknown": "未解析",
				"hostRelease.reload": "刷新以加载新版本",
				"hostRelease.later": "暂不刷新"
			},
			en: {
				trigger: "Settings",
				"shortcut.open": "Open settings",
				title: "Settings",
				close: "Close",
				"general.nav": "General",
				"developerTools.title": "Show code work view",
				"developerTools.error": "Couldn't save. Please try again.",
				"developerTools.description": "Shows traces and code changes, and offers every agent preset",
				"connection.error": "Connection error. Refresh to retry",
				"connection.connecting": "Reconnecting",
				"connection.connected": "Connected",
				"connection.reconnect": "Connection error. Click to reconnect now",
				"connection.restart": "Connection lost, retrying. Click to reconnect now",
				"hostRelease.title": "Service version changed",
				"hostRelease.description": "The service version changed. Live updates on this page are paused; refresh to load the new version.",
				"hostRelease.service": "Service",
				"hostRelease.page": "Page",
				"hostRelease.unknown": "Unknown",
				"hostRelease.reload": "Refresh to load the new version",
				"hostRelease.later": "Not now"
			}
		};
		/** 本插件自己的字：整页的左栏、菜单分组、外观页。 */
		const PAGE_NS = "qiaoSettings";
		const PAGE_DICTS = {
			zh: {
				back: "返回应用",
				search: "搜索设置",
				none: "没有匹配的设置",
				"group.account": "账号",
				"group.prefs": "偏好",
				"group.ai": "AI 能力",
				"group.data": "数据与隐私",
				"group.plugins": "插件",
				"group.about": "帮助",
				"appearance.nav": "外观",
				"chat.nav": "对话",
				"shortcuts.nav": "快捷键",
				"privacy.nav": "隐私与权限",
				"shortcuts.search": "搜索快捷键",
				"shortcuts.count": "共 {total} 个快捷键，{custom} 个已自定义",
				"shortcuts.placeholder": "搜索命令或组合键",
				"shortcuts.group.general": "常用",
				"shortcuts.group.session": "会话",
				"shortcuts.group.layout": "界面与布局",
				"shortcuts.group.workspace": "项目与文件",
				"shortcuts.group.tools": "浏览器与终端",
				"shortcuts.group.other": "其他",
				"quick.title": "快捷输入",
				"quick.off": "已关闭",
				"quick.turnOff": "关闭",
				"quick.rightOption": "右 ⌥",
				"quick.rightCommand": "右 ⌘",
				"quick.fn": "Fn",
				"quick.bad": "这个键不能用",
				"quick.optionChar": "会占掉 ⌥ 打的特殊字符",
				"quick.failed": "没改成",
				"quick.taken": "被其他应用占用",
				"quick.unwatched": "这个键用不了",
				"quick.conflict.search": "和系统搜索冲突",
				"quick.conflict.input": "和切换输入法冲突",
				"quick.conflict.system": "和系统快捷键冲突",
				"quick.conflict.emoji": "和表情与符号冲突",
				"quick.conflict.dictation": "和听写冲突",
				"quick.conflict.app": "和「{name}」冲突",
				"palette.title": "主题色",
				"appearance.style": "界面样式",
				"appearance.fonts": "字体",
				"appearance.icon": "应用图标",
				"appIcon.title": "图标样式",
				"appIcon.descDock": "选择 Qiao 在程序坞里用的图标",
				"appIcon.desc": "选择 Qiao 在任务栏里用的图标",
				"appIcon.look": "图标外观",
				"appIcon.look.auto": "跟随主题模式",
				"appIcon.look.light": "浅色",
				"appIcon.look.dark": "深色",
				"appIcon.style.qiao": "Qiao",
				"appIcon.style.tint": "主题色",
				"appIcon.light": "浅色",
				"appIcon.dark": "深色",
				"themeMode.title": "主题模式",
				"themeMode.desc": "选择 Qiao 的界面主题和明暗模式",
				"themeMode.light": "浅色",
				"themeMode.dark": "深色",
				"themeMode.system": "跟随系统",
				"transcript.title": "工作步骤展示",
				"transcript.desc": "选择希望看到多少工具调用细节",
				"transcript.compact": "简洁",
				"transcript.standard": "标准",
				"transcript.detailed": "详细",
				"transcript.verbose": "完全展开",
				"collapse.title": "工作步骤收起时机",
				"collapse.desc": "选择何时自动收起工作步骤",
				"collapse.completion": "回答结束后",
				"collapse.next-input": "下次有新消息时",
				"foldedReplies.title": "收起后显示的回复",
				"foldedReplies.desc": "工作步骤收起后，保留哪些助手回复",
				"foldedReplies.all": "全部回复",
				"foldedReplies.final": "仅最终回答",
				"fontSize.title": "文字大小",
				"fontSize.desc": "调整对话内容和输入框的字号",
				"size.small": "小",
				"size.medium": "中",
				"size.large": "大",
				"size.xlarge": "特大",
				"size.custom": "自定义（{n} px）",
				"fonts.placeholder": "默认",
				"fonts.text.title": "正文字体",
				"fonts.text.desc": "界面和对话正文用的字体，留空用默认字体",
				"fonts.code.title": "代码字体",
				"fonts.code.desc": "代码块和工具输出用的字体，留空用默认字体",
				"fonts.codeSize.title": "代码字号",
				"fonts.codeSize.desc": "代码块和工具输出的字号",
				"fonts.terminal.title": "终端字体",
				"fonts.terminal.desc": "侧栏终端用的字体，留空用默认字体",
				"fonts.terminalSize.title": "终端字号",
				"fonts.terminalSize.desc": "侧栏终端的字号"
			},
			en: {
				back: "Back to app",
				search: "Search settings",
				none: "No matching settings",
				"group.account": "Account",
				"group.prefs": "Preferences",
				"group.ai": "AI",
				"group.data": "Data & privacy",
				"group.plugins": "Plugins",
				"group.about": "Help",
				"appearance.nav": "Appearance",
				"chat.nav": "Conversation",
				"shortcuts.nav": "Shortcuts",
				"privacy.nav": "Privacy & permissions",
				"shortcuts.search": "Search shortcuts",
				"shortcuts.count": "{total} shortcuts, {custom} customized",
				"shortcuts.placeholder": "Search commands or keys",
				"shortcuts.group.general": "Common",
				"shortcuts.group.session": "Sessions",
				"shortcuts.group.layout": "Layout",
				"shortcuts.group.workspace": "Projects & files",
				"shortcuts.group.tools": "Browser & terminal",
				"shortcuts.group.other": "Other",
				"quick.title": "Quick input",
				"quick.off": "Off",
				"quick.turnOff": "Turn off",
				"quick.rightOption": "Right ⌥",
				"quick.rightCommand": "Right ⌘",
				"quick.fn": "Fn",
				"quick.bad": "This key can't be used",
				"quick.optionChar": "Takes over the special characters ⌥ types",
				"quick.failed": "Not changed",
				"quick.taken": "Taken by another app",
				"quick.unwatched": "This key can't be used",
				"quick.conflict.search": "Conflicts with system search",
				"quick.conflict.input": "Conflicts with input source switching",
				"quick.conflict.system": "Conflicts with a system shortcut",
				"quick.conflict.emoji": "Conflicts with Emoji & Symbols",
				"quick.conflict.dictation": "Conflicts with Dictation",
				"quick.conflict.app": "Conflicts with “{name}”",
				"palette.title": "Theme color",
				"appearance.style": "Interface",
				"appearance.fonts": "Fonts",
				"appearance.icon": "App icon",
				"appIcon.title": "Icon style",
				"appIcon.descDock": "Choose the icon Qiao shows in the Dock",
				"appIcon.desc": "Choose the icon Qiao shows in the taskbar",
				"appIcon.look": "Icon look",
				"appIcon.look.auto": "Match theme mode",
				"appIcon.look.light": "Light",
				"appIcon.look.dark": "Dark",
				"appIcon.style.qiao": "Qiao",
				"appIcon.style.tint": "Theme color",
				"appIcon.light": "Light",
				"appIcon.dark": "Dark",
				"themeMode.title": "Theme mode",
				"themeMode.desc": "Choose Qiao's interface theme and light or dark mode",
				"themeMode.light": "Light",
				"themeMode.dark": "Dark",
				"themeMode.system": "System",
				"transcript.title": "Work steps",
				"transcript.desc": "Choose how much tool-call detail to see",
				"transcript.compact": "Compact",
				"transcript.standard": "Standard",
				"transcript.detailed": "Detailed",
				"transcript.verbose": "Fully expanded",
				"collapse.title": "Collapse work steps",
				"collapse.desc": "Choose when work steps collapse automatically",
				"collapse.completion": "When the reply ends",
				"collapse.next-input": "On the next message",
				"foldedReplies.title": "Replies after collapsing",
				"foldedReplies.desc": "Which assistant replies stay once work steps collapse",
				"foldedReplies.all": "All replies",
				"foldedReplies.final": "Final answer only",
				"fontSize.title": "Text size",
				"fontSize.desc": "Adjust the text size of conversations and the input box",
				"size.small": "Small",
				"size.medium": "Medium",
				"size.large": "Large",
				"size.xlarge": "Larger",
				"size.custom": "Custom ({n} px)",
				"fonts.placeholder": "Default",
				"fonts.text.title": "Text font",
				"fonts.text.desc": "Font for the interface and conversation text; leave empty for the default",
				"fonts.code.title": "Code font",
				"fonts.code.desc": "Font for code blocks and tool output; leave empty for the default",
				"fonts.codeSize.title": "Code size",
				"fonts.codeSize.desc": "Text size of code blocks and tool output",
				"fonts.terminal.title": "Terminal font",
				"fonts.terminal.desc": "Font for the sidebar terminal; leave empty for the default",
				"fonts.terminalSize.title": "Terminal size",
				"fonts.terminalSize.desc": "Text size of the sidebar terminal"
			}
		};
		//#endregion

		//#region 插槽和 store（与 dsh 的设置壳同一份契约）
		/**
		 * 设置壳声明的子插槽：dsh 的 ui-settings-general 在 `sidebar.settings` 上声明前 8 个，在「通用」分区上声明
		 * `settings.general.item`。这里全挂在壳上：「通用」「外观」两页都要画 settings.general.item 的行，而一个组件只能画
		 * 自己登记时声明的子插槽，所以由壳来画、经分区的 owner props（qiaoRenderItem）交给两页。名字、kind、scope 不变，
		 * 登记方察觉不到。scripts/settings/settings.test.mjs 拿运行时包里 dsh 的声明来对，dsh 改了契约测试会红。
		 */
		const SHELL_CHILDREN = {
			"settings.launcher": { kind: "single", scope: "root" },
			"settings.trigger": { kind: "single", scope: "root" },
			"settings.header": { kind: "single", scope: "root" },
			"settings.action": { kind: "list", scope: "root" },
			"settings.close": { kind: "single", scope: "root" },
			"settings.section": { kind: "list", scope: "root" },
			"settings.section.icon": { kind: "list", scope: "root", inline: true },
			"settings.onboarding": { kind: "list", scope: "root" },
			"settings.general.item": { kind: "list", scope: "root" },
			// dsh 0.3.0 起「通用」分组：分组本身（settings.general.group，本插件按自己的页排，不画分组）和每组的行，
			// 外加账号提醒（settings.notice，登记它的 ui-settings-account 在 Qiao 里停着）。
			"settings.general.group": { kind: "list", scope: "root" },
			"settings.general.group.display.item": { kind: "list", scope: "root" },
			"settings.general.group.interaction.item": { kind: "list", scope: "root" },
			"settings.general.group.notifications.item": { kind: "list", scope: "root" },
			"settings.general.group.data.item": { kind: "list", scope: "root" },
			"settings.general.group.updates.item": { kind: "list", scope: "root" },
			"settings.notice": { kind: "single", scope: "root" }
		};
		/**
		 * 放行的格：settings.general.item 和 dsh 0.3.0 各分组的行（回车发送、默认权限、工作步骤、快捷键这些都挪进了分组）。
		 * 本插件不分 dsh 的组，同一 id 先到先得（settings.general.item 优先），按 ITEM_PAGES 分到各页，从各自的格画。
		 */
		const ITEM_SLOTS = [
			"settings.general.item",
			"settings.general.group.display.item",
			"settings.general.group.interaction.item",
			"settings.general.group.notifications.item",
			"settings.general.group.data.item",
			"settings.general.group.updates.item"
		];
		/** 与 dsh 的 createSettingsShellStore 相同：设置开没开、当前分区。动作改的是草稿（dsh store 的写法）。 */
		const SHELL_STORE_DEF = {
			init: () => ({ open: false, activeId: void 0 }),
			actions: {
				open: (d) => {
					d.open = true;
				},
				close: (d) => {
					d.open = false;
					d.activeId = void 0;
				},
				select: (d, id) => {
					d.activeId = id;
				},
				openSection: (d, id) => {
					d.activeId = id;
					d.open = true;
				}
			}
		};
		/** 没有 dsh 的 defineStore 时（单元测试）用的同形状小 store：create() 出 { getSnapshot, subscribe, actions }。 */
		function miniStore(def) {
			return {
				create() {
					let state = def.init();
					const listeners = new Set();
					const actions = {};
					for (const [name, fn] of Object.entries(def.actions)) actions[name] = (...args) => {
						const draft = { ...state };
						fn(draft, ...args);
						state = draft;
						for (const listener of [...listeners]) listener();
					};
					return { getSnapshot: () => state, subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)), actions };
				}
			};
		}
		/**
		 * 设置壳的 store 句柄：和 dsh 一样，create() 永远给同一个实例，账号菜单、⌘, 和别的插件（读
		 * `slots.entries("sidebar.settings")[…].store.create()`）拿到的是同一份状态。
		 */
		function createShellStore() {
			const handle = typeof storeLib.defineStore === "function" ? storeLib.defineStore(SHELL_STORE_DEF) : miniStore(SHELL_STORE_DEF);
			const instance = handle.create();
			return { handle: { ...handle, create: () => instance }, instance };
		}
		//#endregion

		//#region 分组、搜索、通用 / 外观的行
		/**
		 * 左栏菜单的分组（用户 12-08 定）：账号 / 偏好 / AI 能力 / 数据与隐私 / 插件 / 帮助。分区按 id 归组，组里按分区的 order 排；不认识的分区（插件新加的设置页）一律进「插件」（rest，用户 12-08），一个都不丢。
		 * 组里没有分区时整组不显示。
		 */
		const GROUPS = [
			{ id: "account", ids: ["qiao-account", "qiao-usage", "qiao-members", "qiao-devices"] },
			{ id: "prefs", ids: ["general", "qiao-appearance", "qiao-chat", "qiao-shortcuts"] },
			{ id: "ai", ids: ["qiao-custom-models", "qiao-local-agents", "agent-presets"] },
			{ id: "data", ids: ["qiao-privacy", "qiao-backup"] },
			{ id: "plugins", ids: [], rest: true },
			{ id: "about", ids: ["qiao-feedback", "qiao-community", "qiao-commercial", "qiao-about"] }
		];
		/**
		 * @param rows - 分区 `{ id, order, label }`，已按 order 排好。
		 * @returns `[{ id, rows }]`，按 GROUPS 的顺序，只含有分区的组。
		 */
		function groupSections(rows) {
			const known = new Map();
			for (const group of GROUPS) for (const id of group.ids) known.set(id, group.id);
			const rest = GROUPS.find((group) => group.rest).id;
			return GROUPS.map((group) => ({ id: group.id, rows: rows.filter((row) => (known.get(row.id) ?? rest) === group.id) })).filter((group) => group.rows.length > 0);
		}
		/**
		 * 搜索时每个分区额外认的词（分区 id → 词），菜单名本身总是算的。页面上只挂着当前分区，搜不到别的分区里的行，
		 * 所以把各分区里的设置项写成关键词：搜「主题」落到外观，搜「恢复」落到备份与恢复。分区里加了设置项，顺手在这里补词。
		 */
		const SECTION_WORDS = {
			"qiao-account": "账号 账户 登录 退出 头像 昵称 手机 订阅 套餐 会员 额度 积分 用量 团队 工作区 account sign login logout profile plan subscription credits usage team workspace",
			"qiao-community": "社区 交流群 飞书 微信 群 二维码 反馈 community group feishu wechat qr feedback",
			"qiao-commercial": "商业版 购买 支持 公司 团队 知识库 手机 云电脑 画图 私有化 commercial edition buy support",
			"qiao-usage": "用量 额度 积分 每日 统计 会话 项目 成员 占比 usage credits daily stats sessions projects members share",
			"qiao-members": "成员 邀请 团队 权限 管理员 members invite team admin",
			general: "通用 常规 语言 链接 打开方式 开机 启动 自动启动 性能 用量 general language link autostart launch performance usage",
			"qiao-chat": "对话 聊天 发送 回车 换行 步骤 工作步骤 回复 代码 代码视图 输入预测 建议 知识库 存到知识库 热力图 新会话 chat conversation enter send steps transcript replies code coding suggest prediction knowledge heatmap",
			"qiao-custom-models": "自定义模型 模型 服务商 供应商 密钥 接口 custom models provider api key",
			"qiao-shortcuts": "快捷键 键盘 按键 组合键 shortcut shortcuts keyboard keys hotkey",
			"qiao-privacy": "隐私 权限 默认权限 审批 确认 改进 帮助改进 数据 privacy permission permissions approval improve data",
			"qiao-appearance": "外观 主题 主题模式 主题色 颜色 配色 深色 浅色 明暗 夜间 跟随系统 字号 字体 文字大小 代码字体 代码字号 终端字体 终端字号 界面大小 缩放 放大 appearance theme mode color palette dark light system font size text code terminal zoom scale",
			"agent-presets": "模式 智能体 预设 标准 批量 创作 agent mode preset standard batch creator",
			"qiao-backup": "备份 恢复 导入 导出 迁移 backup restore import export",
			"xmanrui-dsh-im": "IM 机器人 微信 飞书 钉钉 企业微信 QQ bot wechat feishu dingtalk wecom",
			"qiao-about": "关于 版本 更新 检查更新 更新日志 官网 开源 许可 致谢 数据目录 about version update changelog website license credits"
		};
		/** 查询拆成词，每个词都要出现在「菜单名 + id + 关键词」里（不分大小写）。空查询全中。 */
		function settingsMatch(query, haystack) {
			const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
			const text = String(haystack).toLowerCase();
			return words.every((word) => text.includes(word));
		}
		function filterSections(rows, query) {
			return rows.filter((row) => settingsMatch(query, `${row.label} ${row.id} ${SECTION_WORDS[row.id] ?? ""}`));
		}
		/** 菜单上看到的第一个分区（分组后的顺序）。 */
		function firstShown(rows) {
			return groupSections(rows)[0]?.rows[0];
		}
		/**
		 * settings.general.item 的行分到哪一页（页 → 行 id）。名单外的行（含 dsh 以后新加的）都留在「通用」，一行不丢。
		 * - 外观：本插件的主题模式（含主题色卡片）、文字大小、字体几行，dsh-qiao-brand 的界面大小；
		 * - 对话：dsh 的回车发送（composer-enter）、本插件的工作步骤展示（qiao-transcript-view）和显示代码工作视图，
		 *   qiao-suggest 的输入预测、qiao-kb 的存到知识库提示、qiao-heatmap 的热力图、dsh-qiao-desktop 的快捷输入模型；
		 * - 快捷键：dsh ui-shortcuts 的整张快捷键表；
		 * - 隐私与权限：dsh 的默认权限（permission-presets）、dsh-qiao-account 的帮助改进 Qiao（qiao-improve）。
		 */
		const ITEM_PAGES = {
			appearance: ["qiao-theme-mode", "qiao-font-size", "qiao-ui-zoom", "qiao-backdrop", "qiao-app-icon", "qiao-fonts"],
			// new-file-preview、action-cards：dsh 0.3.0 新加的行（代码类文件改用只读 CodeMirror 预览、回答下的推荐卡片）。
			chat: ["composer-enter", "qiao-transcript-view", "developer-tools", "qiao-suggest", "qiao-kb-save-nudge", "qiao-heatmap", "new-file-preview", "action-cards", "qiao-quick-model"],
			shortcuts: [],
			privacy: ["permission", "qiao-improve"]
		};
		/** 兼容旧名字（测试里在用）。 */
		const APPEARANCE_ITEMS = ITEM_PAGES.appearance;
		/**
		 * dsh 登记、但由本插件自己的行代替、哪页都不画的格：ui-theme 的明暗三方块（appearance → qiao-theme-mode 的下拉）
		 * 和字号组（font-size → qiao-font-size 的下拉 + qiao-fonts 的字体 / 代码 / 终端几行）。写入都走同一个 dsh theme 服务。
		 * dsh ui-chat 的工作步骤展示（transcript-view → qiao-transcript-view：四档，「详细」是巧自己的，写同一张 ui-chat 表单）。
		 */
		const REPLACED_ITEMS = ["appearance", "font-size", "shortcuts", "transcript-view"];
		/**
		 * 外观页分两张卡片，各带一个小节标题；外观页上别的行（以后加的）进第一张。
		 */
		const APPEARANCE_GROUPS = [
			// 模糊与玻璃效果（dsh-qiao-brand，Windows 11 和 macOS 桌面端才有这一行）跟在界面大小后面（用户 12-03：放外观）。
			{ id: "style", ids: ["qiao-theme-mode", "qiao-font-size", "qiao-ui-zoom", "qiao-backdrop"] },
			// 应用图标（本插件，只在桌面外壳里有）：界面样式下面单独一节（用户 12-03 定的设计稿）。
			{ id: "icon", ids: ["qiao-app-icon"] },
			{ id: "fonts", ids: ["qiao-fonts"] }
		];
		/**
		 * @param items - settings.general.item 的 `{ id, order }`，已按 order 排好。
		 * @returns `{ general, appearance, chat, shortcuts, privacy }`：各页画哪些 id（页内按 order）。
		 */
		function splitItems(items) {
			const page = new Map();
			for (const [name, ids] of Object.entries(ITEM_PAGES)) for (const id of ids) page.set(id, name);
			const out = { general: [] };
			for (const name of Object.keys(ITEM_PAGES)) out[name] = [];
			for (const item of items) if (!REPLACED_ITEMS.includes(item.id)) out[page.get(item.id) ?? "general"].push(item.id);
			return out;
		}
		/** 外观页的行 → `[{ id, ids }]`，按 APPEARANCE_GROUPS；只留有行的卡片。 */
		function appearanceGroups(ids) {
			const known = new Map();
			for (const group of APPEARANCE_GROUPS) for (const id of group.ids) known.set(id, group.id);
			return APPEARANCE_GROUPS.map((group) => ({ id: group.id, ids: ids.filter((id) => (known.get(id) ?? APPEARANCE_GROUPS[0].id) === group.id) })).filter((group) => group.ids.length > 0);
		}
		/** 登记表 → 排好序的 `{ id, order }`（同 id 只留第一条，和 dsh 的渲染一样）。 */
		function listEntries(slots, name, label) {
			const seen = new Set();
			const rows = [];
			for (const entry of slots.entries(name)) {
				const id = entry.options?.id;
				if (typeof id !== "string" || seen.has(id)) continue;
				seen.add(id);
				const row = { id, order: entry.options.order ?? 0 };
				if (label) {
					row.label = resolveLabel(entry.options.label);
					const badge = resolveBadge(entry.options.badge);
					if (badge !== null) row.badge = badge;
				}
				rows.push(row);
			}
			return rows.sort((a, b) => a.order - b.order);
		}
		/** 菜单项右侧标签的色调，与 qiao-ui Tag 的 tone 一致（Beta 用 info 蓝，New 用 ok 绿）。 */
		const BADGE_TONES = new Set(["neutral", "primary", "info", "ok", "warn", "danger"]);
		/**
		 * 分区登记时的 `badge`（Qiao 扩展的登记项，dsh 壳不认、也不会报错）→ `{ text, tone }` 或 null。
		 * 可以是字符串、`{ text, tone }`，或返回这两者之一的函数（跟着语言变的字用函数）；空字符串、没有 text 当作没有。
		 */
		function resolveBadge(badge) {
			const value = typeof badge === "function" ? badge() : badge;
			if (typeof value === "string") return value === "" ? null : { text: value, tone: "info" };
			if (value === null || typeof value !== "object" || typeof value.text !== "string" || value.text === "") return null;
			return { text: value.text, tone: BADGE_TONES.has(value.tone) ? value.tone : "info" };
		}
		function resolveLabel(label) {
			if (typeof slotsLib.resolveSlotLabel === "function") return slotsLib.resolveSlotLabel(label) ?? "";
			const value = typeof label === "function" ? label() : label;
			return typeof value === "string" ? value : "";
		}
		/**
		 * 登记表的一个可订阅的投影（useSyncExternalStore 用）：版本或语言没变时给同一个数组。
		 * @param ctx - 要 slots、locale。
		 */
		/** ITEM_SLOTS 各格合在一起的行：同 id 先到先得，按 order 排；每行记着从哪一格来（slot）。 */
		function itemsSource(ctx) {
			let key = "";
			let rows = [];
			return {
				getSnapshot: () => {
					const next = ITEM_SLOTS.map((name) => ctx.slots.getVersion(name)).join(",");
					if (next !== key) {
						key = next;
						const seen = new Set();
						rows = ITEM_SLOTS.flatMap((name) => listEntries(ctx.slots, name, false).map((row) => ({ ...row, slot: name })))
							.filter((row) => !seen.has(row.id) && seen.add(row.id))
							.sort((a, b) => a.order - b.order);
					}
					return rows;
				},
				subscribe: (listener) => {
					const offs = ITEM_SLOTS.map((name) => ctx.slots.subscribe(name, listener));
					return () => {
						for (const off of offs) off();
					};
				}
			};
		}
		function ledgerSource(ctx, name, label) {
			let version = -1;
			let revision = -1;
			let rows = [];
			return {
				getSnapshot: () => {
					const v = ctx.slots.getVersion(name);
					const r = label ? ctx.locale.getSnapshot()?.revision : 0;
					if (v !== version || r !== revision) {
						version = v;
						revision = r;
						rows = listEntries(ctx.slots, name, label);
					}
					return rows;
				},
				subscribe: (listener) => {
					const offLedger = ctx.slots.subscribe(name, listener);
					const offLocale = label ? ctx.locale.subscribe(listener) : null;
					return () => {
						offLedger();
						offLocale?.();
					};
				}
			};
		}
		//#endregion

		//#region 主题色
		const API = "api/qiao-settings";
		async function post(body, fetchImpl = (...args) => fetch(...args)) {
			const response = await fetchImpl(API, {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body)
			});
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const result = await response.json();
			if (!result?.ok) throw Object.assign(new Error(result?.error?.message ?? "Request failed"), { code: result?.error?.code });
			return result.value;
		}
		function knownPalette(value) {
			return Array.isArray(ui.PALETTES) && ui.PALETTES.some((p) => p.value === value);
		}
		function currentPalette(doc = globalThis.document) {
			const value = doc?.documentElement?.getAttribute("data-qu-palette");
			return knownPalette(value) ? value : ui.DEFAULT_PALETTE;
		}
		/**
		 * 启动时套上存下的主题色。页面 <head> 里 node 半边注入的脚本已经写过 <html data-qu-palette>（不闪默认色），
		 * 这里兜两种情况：脚本没跑上（被拦了）、开发版热替换后 <html> 被别处改回默认。
		 * @returns 套上的主题色；没存过或不认识时 null。
		 */
		function applyStoredPalette(doc = globalThis.document, stored = globalThis.__QIAO_SETTINGS__) {
			const palette = stored?.palette;
			if (!knownPalette(palette) || typeof ui.setPalette !== "function") return null;
			if (doc?.documentElement?.getAttribute("data-qu-palette") !== palette) ui.setPalette(palette);
			return palette;
		}
		/**
		 * 宿主上最后一次存成功的主题色：回滚回到它，而不是上一次乐观换上的颜色（连点两个都存不上时，界面要回到宿主里的那个，
		 * 不能停在中间那个、重启又变）。第一次选之前按启动时套上的算：宿主注入的 __QIAO_SETTINGS__.palette，没有就是当前的。
		 * paletteSeq：第几次选；快速连选时只有最后一次的失败才回滚（前一次失败不盖掉后一次）。savedSeq：savedPalette 是第几次
		 * 存下的（先发后到的旧成功不盖掉新的）；latestFailed：最后一次选择已经失败回滚了，这时晚到的旧成功把界面换成它。
		 */
		let savedPalette = null;
		let savedSeq = 0;
		let paletteSeq = 0;
		let latestFailed = false;
		function lastSavedPalette() {
			if (savedPalette === null) {
				const stored = globalThis.__QIAO_SETTINGS__?.palette;
				savedPalette = knownPalette(stored) ? stored : currentPalette();
			}
			return savedPalette;
		}
		/** 测试用：回到「还没选过」。 */
		function resetPaletteState() {
			savedPalette = null;
			savedSeq = 0;
			paletteSeq = 0;
			latestFailed = false;
		}
		/**
		 * 选主题色：先换上（dsh-qiao-theme 跟着 <html> 的属性重算 dsh 的颜色），再存到宿主；最后一次选择存不上就换回宿主里
		 * 最后存成功的那个。
		 * @returns 存下后的主题色。
		 */
		/** 发消息给 Qiao 外壳（Windows WebView2 / macOS WKWebView）；没有外壳时 false。 */
		function postShell(message) {
			try {
				if (window.chrome?.webview && typeof window.chrome.webview.postMessage === "function") {
					window.chrome.webview.postMessage(message);
					return true;
				}
			} catch {}
			try {
				window.webkit.messageHandlers.external.postMessage(message);
				return true;
			} catch {}
			return false;
		}
		const PALETTE_WAIT_MS = 3e3;
		const PALETTE_POLL_MS = 120;
		/**
		 * 存主题色：整台电脑一份，在外壳的 shell-prefs.json（palette.go）。发 `qiao:palette:<key>` 给外壳，再经 node 半边的
		 * `get` 等到文件里是这个值；没有外壳、外壳不认（不在白名单）、3 秒没落盘都算失败（choosePalette 照旧回滚）。
		 * @returns `{ palette }`。
		 */
		async function savePaletteViaShell(body, { send = postShell, read = () => post({ op: "get" }), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), timeoutMs = PALETTE_WAIT_MS } = {}) {
			const palette = body?.palette;
			if (!send(`qiao:palette:${palette}`)) throw new Error("no Qiao shell");
			const started = Date.now();
			for (;;) {
				const value = await read().catch(() => null);
				if (value?.palette === palette) return value;
				if (Date.now() - started >= timeoutMs) throw new Error("the shell did not save the palette");
				await wait(PALETTE_POLL_MS);
			}
		}
		async function choosePalette(palette, postImpl = savePaletteViaShell) {
			if (!knownPalette(palette)) return currentPalette();
			lastSavedPalette();
			const seq = ++paletteSeq;
			latestFailed = false;
			ui.setPalette(palette);
			try {
				const value = await postImpl({ op: "palette", palette });
				if (seq > savedSeq) {
					savedSeq = seq;
					savedPalette = knownPalette(value?.palette) ? value.palette : palette;
					if (globalThis.__QIAO_SETTINGS__ && typeof globalThis.__QIAO_SETTINGS__ === "object") globalThis.__QIAO_SETTINGS__.palette = savedPalette;
					if (latestFailed) ui.setPalette(savedPalette);
				}
				return palette;
			} catch (error) {
				if (seq === paletteSeq) {
					latestFailed = true;
					ui.setPalette(lastSavedPalette());
				}
				throw error;
			}
		}
		function subscribePalette(listener) {
			if (typeof MutationObserver !== "function") return () => {};
			const observer = new MutationObserver(listener);
			observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-qu-palette"] });
			return () => observer.disconnect();
		}
		//#endregion

		//#region 外观页的行：主题模式（+ 主题色卡片）、文字大小、字体
		/**
		 * 这几行代替 dsh ui-theme 的明暗三方块和字号组（REPLACED_ITEMS），读写都走 dsh 的 theme 服务（ctx.theme：
		 * getTheme / setTheme / setFontSize / setFontFamily，变了发 theme/change），存在 dsh 的 ui-theme 设置里，本插件不另存。
		 * 主题色仍是本插件自己的（choosePalette，存宿主）。
		 */
		const THEME_MODES = [["light", "Sun"], ["dark", "Moon"], ["system", "Laptop"]];
		/** 与 dsh ui-theme 的 FONT_SIZE_SPECS 一致（compat 锚点守着）。 */
		const FONT_SPECS = { text: { min: 10, max: 22 }, code: { min: 10, max: 16 }, terminal: { min: 10, max: 20 } };
		/** 下拉里的档位（px）：小 / 中（dsh 的默认值）/ 大 / 特大。 */
		const FONT_TIERS = { text: [13, 14, 16, 18], code: [10, 11, 12, 14], terminal: [12, 13, 14, 16] };
		const TIER_KEYS = ["size.small", "size.medium", "size.large", "size.xlarge"];
		/**
		 * 字号下拉的选项。当前值不在档位里（用户以前用 ⌘+ / 数字框调过）时，按大小插一项「自定义（N px）」并选中它，原值不丢。
		 * @returns `[{ value, label }]`，value 是 px 的字符串。
		 */
		function fontSizeOptions(role, current, t) {
			const tiers = FONT_TIERS[role];
			const options = tiers.map((px, i) => ({ value: String(px), label: t(TIER_KEYS[i]) }));
			if (Number.isInteger(current) && !tiers.includes(current)) {
				const at = options.findIndex((option) => Number(option.value) > current);
				options.splice(at < 0 ? options.length : at, 0, { value: String(current), label: t("size.custom").replace("{n}", String(current)) });
			}
			return options;
		}
		/** 选了主题模式：写进 dsh（theme.setTheme）。不认识的值、没变时不写。 @returns 写了没有。 */
		function setThemeMode(theme, value) {
			if (!THEME_MODES.some(([mode]) => mode === value) || theme.getTheme()?.preference === value) return false;
			theme.setTheme(value);
			return true;
		}
		/** 选了字号：写进 dsh（theme.setFontSize）。超出 dsh 的范围、没变时不写。 @returns 写了没有。 */
		function setFontSize(theme, role, value) {
			const px = Number(value);
			const spec = FONT_SPECS[role];
			if (!spec || !Number.isInteger(px) || px < spec.min || px > spec.max || theme.getTheme()?.fontSizes?.[role] === px) return false;
			theme.setFontSize(role, px);
			return true;
		}
		/** 改了字体：写进 dsh（theme.setFontFamily，dsh 自己规范化；空串 = 默认字体）。 */
		function setFontFamily(theme, role, value) {
			theme.setFontFamily(role, String(value ?? "").trim());
		}
		/** theme 服务的快照，给 useSyncExternalStore（getTheme 在两次变化之间给同一个对象）。 */
		function themeSource(scope, theme) {
			return {
				getSnapshot: () => theme.getTheme(),
				subscribe: (listener) => {
					const off = scope.on("theme/change", listener);
					return typeof off === "function" ? off : () => {};
				}
			};
		}
		function icon(name) {
			return ui.Icons?.[name] ? h(ui.Icons[name], {}) : void 0;
		}
		/** 主题模式（带图标的下拉）+ 下面一排主题色卡片（[data-qst-extra]：不算一行，和行的文字左对齐）。 */
		function ThemeModeRow({ t, source, theme }) {
			const snapshot = react.useSyncExternalStore(source.subscribe, source.getSnapshot);
			const palette = react.useSyncExternalStore(subscribePalette, () => currentPalette());
			return h(react.Fragment, null, h(ui.SettingsRow, {
				title: t("themeMode.title"),
				desc: t("themeMode.desc"),
				control: h(ui.Select, {
					size: "sm",
					"aria-label": t("themeMode.title"),
					value: snapshot?.preference ?? "system",
					options: THEME_MODES.map(([value, name]) => ({ value, label: t(`themeMode.${value}`), icon: icon(name) })),
					onChange: (value) => void setThemeMode(theme, value)
				})
			}), h("div", { className: "qst-extra", "data-qst-extra": "" }, h(ui.PaletteCards, {
				value: palette,
				"aria-label": t("palette.title"),
				onChange: (next) => void choosePalette(next).catch(() => {})
			})));
		}
		function SizeSelect({ t, role, value, theme, label }) {
			return h(ui.Select, {
				size: "sm",
				"aria-label": label,
				value: String(value),
				options: fontSizeOptions(role, value, t),
				onChange: (next) => void setFontSize(theme, role, next)
			});
		}
		function FontSizeRow({ t, source, theme }) {
			const snapshot = react.useSyncExternalStore(source.subscribe, source.getSnapshot);
			return h(ui.SettingsRow, {
				title: t("fontSize.title"),
				desc: t("fontSize.desc"),
				control: h(SizeSelect, { t, role: "text", value: snapshot?.fontSizes?.text, theme, label: t("fontSize.title") })
			});
		}
		/** 字体名输入框：离开或回车时写入（输入法组字时的回车不算）；dsh 那边一变就换成新值。 */
		function FamilyInput({ t, role, value, theme, label }) {
			return h(ui.Input, {
				key: value,
				size: "sm",
				className: "qst-font-input",
				defaultValue: value,
				placeholder: t("fonts.placeholder"),
				"aria-label": label,
				spellCheck: false,
				autoComplete: "off",
				maxLength: 200,
				onBlur: (event) => setFontFamily(theme, role, event.currentTarget.value),
				onKeyDown: (event) => {
					if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
					if (event.key === "Enter") event.currentTarget.blur();
				}
			});
		}
		/** dsh 字号组展开后的那几行（正文字体、代码字体、代码字号、终端字体、终端字号），一行一项，不收起来。 */
		const FONT_ROWS = [["text", "family"], ["code", "family"], ["code", "size"], ["terminal", "family"], ["terminal", "size"]];
		function FontsRows({ t, source, theme }) {
			const snapshot = react.useSyncExternalStore(source.subscribe, source.getSnapshot);
			return h(react.Fragment, null, FONT_ROWS.map(([role, kind]) => {
				const key = kind === "family" ? `fonts.${role}` : `fonts.${role}Size`;
				const label = t(`${key}.title`);
				return h(ui.SettingsRow, {
					key: `${role}-${kind}`,
					title: label,
					desc: t(`${key}.desc`),
					control: kind === "family"
						? h(FamilyInput, { t, role, value: snapshot?.fontFamilies?.[role] ?? "", theme, label })
						: h(SizeSelect, { t, role, value: snapshot?.fontSizes?.[role], theme, label })
				});
			}));
		}
		//#endregion

		//#region 应用图标
		/**
		 * 外观页「应用图标」（外壳 appicon.go）：两种图标，Qiao（白底黑 Q / 黑底白 Q）和主题色（Q 的底色用当前配色的主色，
		 * 深色那版压暗一档），各有浅色、深色两版；「图标外观」选用哪版，默认跟随主题模式（Qiao 自己解析出的明暗，
		 * body[data-ds-dark-theme]）。选择存在外壳 shell-prefs.json 的 `app-icon`，node 半边读出来放进
		 * `__QIAO_SETTINGS__.appIcon`（`{ style, look }`）和 `appIconRaw`（外壳存的原文）。
		 * 页面发 `qiao:app-icon:<json>` 给外壳：`{ style, look, dark?, tint? }`，跟随时带上现在是不是深色，主题色时带上
		 * 浅色、深色两档底色；只带影响图标的字段，所以只有主题模式、配色的变化真的换图标时才会再发（syncAppIcon，
		 * 后台一直看着）。外壳收到就换图标，不弹提示。只在桌面外壳（macOS、Windows 的主窗口）里有这一节。
		 */
		const APP_ICON_STYLES = ["qiao", "tint"];
		const APP_ICON_LOOKS = ["auto", "light", "dark"];
		/** build/appicon.svg 的两条 path、Q 的 transform 和画布（scripts/settings 的测试对着原文件查）。 */
		const APP_ICON_TILE = "M21 13C21 14.5603 20.9772 16.6595 20.9304 17.681C20.8837 18.7025 20.8146 18.7233 20.7194 19.1288C20.6243 19.5344 20.5069 19.83 20.3595 20.1144C20.2121 20.3987 20.0425 20.6274 19.835 20.835C19.6274 21.0425 19.3987 21.2121 19.1144 21.3595C18.83 21.5069 18.5344 21.6243 18.1288 21.7194C17.7233 21.8146 17.7025 21.8837 16.681 21.9304C15.6595 21.9772 13.5603 22 12 22C10.4397 22 8.3405 21.9772 7.319 21.9304C6.2975 21.8837 6.2767 21.8146 5.8712 21.7194C5.4656 21.6243 5.17 21.5069 4.8856 21.3595C4.6013 21.2121 4.3726 21.0425 4.165 20.835C3.9575 20.6274 3.7879 20.3987 3.6405 20.1144C3.4931 19.83 3.3757 19.5344 3.2806 19.1288C3.1854 18.7233 3.1163 18.7025 3.0696 17.681C3.0228 16.6595 3 14.5603 3 13C3 11.4397 3.0228 9.3405 3.0696 8.319C3.1163 7.2975 3.1854 7.2767 3.2806 6.8712C3.3757 6.4656 3.4931 6.17 3.6405 5.8856C3.7879 5.6013 3.9575 5.3726 4.165 5.165C4.3726 4.9575 4.6013 4.7879 4.8856 4.6405C5.17 4.4931 5.4656 4.3757 5.8712 4.2806C6.2767 4.1854 6.2975 4.1163 7.319 4.0696C8.3405 4.0228 10.4397 4 12 4C13.5603 4 15.6595 4.0228 16.681 4.0696C17.7025 4.1163 17.7233 4.1854 18.1288 4.2806C18.5344 4.3757 18.83 4.4931 19.1144 4.6405C19.3987 4.7879 19.6274 4.9575 19.835 5.165C20.0425 5.3726 20.2121 5.6013 20.3595 5.8856C20.5069 6.17 20.6243 6.4656 20.7194 6.8712C20.8146 7.2767 20.8837 7.2975 20.9304 8.319C20.9772 9.3405 21 11.4397 21 13Z";
		const APP_ICON_Q = "M340 -703Q419 -703 474 -685.5Q529 -668 562.5 -627Q596 -586 611.5 -517Q627 -448 627 -345Q627 -243 611.5 -173.5Q596 -104 562.5 -63Q529 -22 474 -4.5Q419 13 340 13Q261 13 206 -4.5Q151 -22 117.5 -63Q84 -104 68.5 -173.5Q53 -243 53 -345Q53 -448 68.5 -517Q84 -586 117.5 -627Q151 -668 206 -685.5Q261 -703 340 -703ZM294 38Q358 64 427.5 80.5Q497 97 578 109L542 222Q457 203 387.5 171.5Q318 140 263 106L294 38ZM340 -601Q281 -601 247 -577.5Q213 -554 199 -498.5Q185 -443 185 -345Q185 -247 199 -191.5Q213 -136 247 -112.5Q281 -89 340 -89Q399 -89 432.5 -112.5Q466 -136 480.5 -191.5Q495 -247 495 -345Q495 -443 480.5 -498.5Q466 -554 432.5 -577.5Q399 -601 340 -601Z";
		const APP_ICON_Q_TRANSFORM = "matrix(0.01362 0 0 0.01362 7.369 16.276)";
		const APP_ICON_VIEWBOX = "0.815 1.815 22.37 22.37";
		/** Qiao 那张：浅色白底黑 Q，深色就是 appicon.svg 原样（与外壳 appicon.go 一致）。 */
		const APP_ICON_QIAO = { light: { tile: "#ffffff", q: "#111111" }, dark: { tile: "#000000", q: "#ffffff" } }; // colour data: the app icon's own tile and Q colours
		/** 主题色深色那版：同一配色的主色 RGB 各乘 0.73（巧克力 #96502c → #6e3a1f，设计稿的那一档）。 */
		const APP_ICON_SHADE = 0.73;
		const HEX_RE = /^#[0-9a-f]{6}$/i;
		function shadeHex(hex, k = APP_ICON_SHADE) {
			const n = Number.parseInt(hex.slice(1), 16);
			const part = (shift) => Math.round(((n >> shift) & 255) * k).toString(16).padStart(2, "0");
			return `#${part(16)}${part(8)}${part(0)}`;
		}
		/** 配色 → 主题色图标的浅色、深色底色（qiao-ui PALETTES 的浅色主色；不认识的配色按默认的巧克力）。 */
		function paletteTint(palette) {
			const list = Array.isArray(ui.PALETTES) ? ui.PALETTES : [];
			const entry = list.find((p) => p.value === palette) ?? list.find((p) => p.value === ui.DEFAULT_PALETTE);
			const light = HEX_RE.test(entry?.light ?? "") ? entry.light.toLowerCase() : "#96502c"; // colour data: the app icon's own tile colour (default palette)
			return { light, dark: shadeHex(light) };
		}
		/** 样式 → 卡片上浅色、深色两版的 `{ tile, q }`。 */
		function appIconFaces(style, palette) {
			if (style !== "tint") return APP_ICON_QIAO;
			const tint = paletteTint(palette);
			return { light: { tile: tint.light, q: "#ffffff" }, dark: { tile: tint.dark, q: "#ffffff" } }; // colour data: the app icon's own Q colour
		}
		function normalizeAppIcon(value) {
			return {
				style: APP_ICON_STYLES.includes(value?.style) ? value.style : "qiao",
				look: APP_ICON_LOOKS.includes(value?.look) ? value.look : "auto"
			};
		}
		function pageDark(doc = globalThis.document) {
			return doc?.body?.hasAttribute?.("data-ds-dark-theme") === true;
		}
		/**
		 * 发给外壳的 JSON。字段顺序和外壳存的一样（appIconChoice 的 Marshal：style, look, dark, tint），
		 * 没变时和 `appIconRaw` 逐字相同，启动时就不用再发。
		 */
		function appIconMessage(choice, palette, dark) {
			const body = { style: choice.style, look: choice.look };
			if (choice.look === "auto" && dark) body.dark = true;
			if (choice.style === "tint") body.tint = paletteTint(palette);
			return JSON.stringify(body);
		}
		/**
		 * 桌面外壳的主窗口：Windows 的 WebView2（chrome.webview）或 macOS 的 WKWebView（messageHandlers.external）。
		 * 手机（__QIAO_PHONE__）和直接用浏览器打开的网页都没有。
		 */
		function hasAppIconShell(win = globalThis.window) {
			if (globalThis.__QIAO_PHONE__ === true || !win) return false;
			try {
				if (typeof win.chrome?.webview?.postMessage === "function") return true;
			} catch {}
			try {
				return typeof win.webkit?.messageHandlers?.external?.postMessage === "function";
			} catch {}
			return false;
		}
		let appIconChoice = null;
		let appIconSent = null;
		const appIconListeners = new Set();
		function currentAppIcon() {
			if (appIconChoice === null) appIconChoice = normalizeAppIcon(globalThis.__QIAO_SETTINGS__?.appIcon);
			return appIconChoice;
		}
		function subscribeAppIcon(listener) {
			appIconListeners.add(listener);
			return () => appIconListeners.delete(listener);
		}
		/** 测试用：回到刚启动。 */
		function resetAppIconState() {
			appIconChoice = null;
			appIconSent = null;
		}
		/**
		 * 把现在该用的图标告诉外壳（和上次发的、或外壳存着的一样时不发）。
		 * @returns 发了没有。
		 */
		function syncAppIcon({ send = postShell, doc = globalThis.document, win = globalThis.window } = {}) {
			if (!hasAppIconShell(win)) return false;
			if (appIconSent === null) {
				const raw = globalThis.__QIAO_SETTINGS__?.appIconRaw;
				appIconSent = typeof raw === "string" ? raw : "";
			}
			// 跟随主题模式时，等 dsh 把明暗套上（html[data-ds-theme-source]，外壳 theme.go 也认它）再发：
			// 启动时先按「浅色」发一次会让深色用户的图标闪一下。
			if (currentAppIcon().look === "auto" && !doc?.documentElement?.hasAttribute?.("data-ds-theme-source")) return false;
			const message = appIconMessage(currentAppIcon(), currentPalette(doc), pageDark(doc));
			if (message === appIconSent || !send(`qiao:app-icon:${message}`)) return false;
			appIconSent = message;
			// 开发版热替换后本插件从 __QIAO_SETTINGS__ 重新读起：跟着改，别把刚选的换回去。
			const stored = globalThis.__QIAO_SETTINGS__;
			if (stored && typeof stored === "object") {
				stored.appIcon = { ...currentAppIcon() };
				stored.appIconRaw = message;
			}
			return true;
		}
		/** 选了样式或外观：当场换（外壳收到就换图标）。 */
		function chooseAppIcon(next, opts) {
			const merged = normalizeAppIcon({ ...currentAppIcon(), ...next });
			const prev = currentAppIcon();
			if (merged.style === prev.style && merged.look === prev.look) return prev;
			appIconChoice = merged;
			for (const listener of [...appIconListeners]) listener();
			syncAppIcon(opts);
			return merged;
		}
		/**
		 * 后台看着配色（html[data-qu-palette]）和明暗（body[data-ds-dark-theme]），变了就 syncAppIcon。
		 * 插件启动时先对一次（外壳存的可能是上次的明暗）；html[data-ds-theme-source] 出现（明暗套上了）时也对一次。
		 * @returns 停止的函数。
		 */
		function watchAppIcon(doc = globalThis.document) {
			const run = () => {
				try {
					syncAppIcon({ doc });
				} catch {}
			};
			run();
			if (typeof MutationObserver !== "function" || !doc?.documentElement) return () => {};
			const observer = new MutationObserver(run);
			observer.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-qu-palette", "data-ds-theme-source"] });
			const watchBody = () => {
				if (doc.body) observer.observe(doc.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
				run();
			};
			if (doc.body) watchBody();
			else doc.addEventListener?.("DOMContentLoaded", watchBody, { once: true });
			return () => {
				observer.disconnect();
				doc.removeEventListener?.("DOMContentLoaded", watchBody);
			};
		}
		function AppIconGlyph({ tile, q }) {
			return h("svg", { className: "qst-icard-glyph", viewBox: APP_ICON_VIEWBOX, "aria-hidden": true, focusable: "false" }, h("path", { fill: tile, d: APP_ICON_TILE }), h("path", { fill: q, transform: APP_ICON_Q_TRANSFORM, d: APP_ICON_Q }));
		}
		/**
		 * 两张卡：左半浅色、右半深色，右上角单选圈，卡下写名字（照外观页主题色卡片的做法：radiogroup，方向键换选中，
		 * Tab 只停在选中的那张；选中是 1px 主色 45% 的边）。
		 */
		function AppIconCards({ t, value, palette, onChange }) {
			const refs = react.useRef([]);
			const move = (i, d) => {
				const n = APP_ICON_STYLES.length;
				const j = (i + d + n) % n;
				onChange(APP_ICON_STYLES[j]);
				refs.current[j]?.focus?.();
			};
			return h("div", { role: "radiogroup", "aria-label": t("appIcon.title"), className: "qst-icards" }, APP_ICON_STYLES.map((style, i) => {
				const on = style === value;
				const faces = appIconFaces(style, palette);
				return h("button", {
					key: style,
					ref: (el) => refs.current[i] = el,
					type: "button",
					role: "radio",
					"aria-checked": on,
					tabIndex: on ? 0 : -1,
					className: "qst-icard",
					"data-style": style,
					onClick: () => onChange(style),
					onKeyDown: (e) => {
						if (e.key === "ArrowRight" || e.key === "ArrowDown") {
							e.preventDefault();
							move(i, 1);
						} else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
							e.preventDefault();
							move(i, -1);
						}
					}
				}, h("span", { className: "qst-icard-thumb", "aria-hidden": true }, h("span", { className: "qst-icard-half", "data-look": "light" }, h(AppIconGlyph, faces.light), h("span", { className: "qst-icard-cap" }, t("appIcon.light"))), h("span", { className: "qst-icard-half", "data-look": "dark" }, h(AppIconGlyph, faces.dark), h("span", { className: "qst-icard-cap" }, t("appIcon.dark"))), h("span", { className: "qst-icard-radio" })), h("span", { className: "qst-icard-name" }, t(`appIcon.style.${style}`)));
			}));
		}
		/** 「图标样式」一行（右边是「图标外观」下拉）+ 下面两张卡（[data-qst-extra]，和行的文字左对齐）。 */
		function AppIconRow({ t, doc = globalThis.document }) {
			const choice = react.useSyncExternalStore(subscribeAppIcon, currentAppIcon);
			const palette = react.useSyncExternalStore(subscribePalette, () => currentPalette());
			if (!hasAppIconShell()) return null;
			const dock = doc?.documentElement?.getAttribute?.("data-platform") === "darwin";
			return h(react.Fragment, null, h(ui.SettingsRow, {
				title: t("appIcon.title"),
				desc: t(dock ? "appIcon.descDock" : "appIcon.desc"),
				control: h("span", { className: "qst-icon-look" }, h("span", { className: "qst-icon-look-label", "aria-hidden": true }, t("appIcon.look")), h(ui.Select, {
					size: "sm",
					"aria-label": t("appIcon.look"),
					value: choice.look,
					options: APP_ICON_LOOKS.map((value) => ({ value, label: t(`appIcon.look.${value}`) })),
					onChange: (value) => void chooseAppIcon({ look: value })
				}))
			}), h("div", { className: "qst-extra", "data-qst-extra": "" }, h(AppIconCards, { t, value: choice.style, palette, onChange: (style) => void chooseAppIcon({ style }) })));
		}
		const APP_ICON_CSS =
			// 两张卡按三列的宽度排、靠左（设计稿；窄窗口两列。
			".qst-icards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}" +
			"@media (max-width:767px){.qst-icards{grid-template-columns:repeat(2,minmax(0,1fr))}}" +
			".qst-icard{appearance:none;display:flex;flex-direction:column;align-items:center;gap:6px;min-width:0;margin:0;padding:0;border:0;background:none;color:var(--qu-muted);font:inherit;font-size:var(--qu-fs-sm);cursor:pointer}" +
			".qst-icard-thumb{position:relative;display:grid;grid-template-columns:1fr 1fr;width:100%;box-sizing:border-box;border:1px solid var(--qu-border);border-radius:var(--qu-r-lg);background:var(--qu-surface);overflow:hidden;transition:border-color var(--qu-dur-fast)}" +
			".qst-icard:hover .qst-icard-thumb{border-color:var(--qu-border-strong)}" +
			// 选中：和 qiao-ui 卡片的选中一样，1px 主色 45% 的边 + 4% 的底。
			".qst-icard[aria-checked=true] .qst-icard-thumb{border-color:color-mix(in srgb,var(--qu-primary) 45%,var(--qu-border));background:color-mix(in srgb,var(--qu-primary) 4%,var(--qu-surface))}" +
			".qst-icard:focus-visible{outline:none}" +
			".qst-icard:focus-visible .qst-icard-thumb{outline:2px solid var(--qu-primary);outline-offset:2px}" +
			".qst-icard-half{position:relative;display:grid;place-items:center;aspect-ratio:1/.82}" +
			".qst-icard-half[data-look=light]{background:var(--qu-icon-preview-light, #f1f0ee)}" +
			".qst-icard-half[data-look=dark]{background:var(--qu-icon-preview-dark, #1d1c1b)}" +
			".qst-icard-glyph{display:block;width:46%;aspect-ratio:1;filter:drop-shadow(0 2px 4px var(--qu-icon-preview-shadow, rgba(0,0,0,.18)))}" +
			".qst-icard-cap{position:absolute;left:8px;bottom:6px;font-size:11px;line-height:1;color:var(--qu-icon-preview-cap, #a7a19b)}" +
			".qst-icard-half[data-look=dark] .qst-icard-cap{color:var(--qu-icon-preview-cap-dark, #77716c)}" +
			".qst-icard-radio{position:absolute;top:10px;right:10px;width:16px;height:16px;box-sizing:border-box;border:1.5px solid var(--qu-icon-preview-ring, #c9c3bd);border-radius:50%;background:var(--qu-icon-preview-dot, #fff)}" +
			".qst-icard[aria-checked=true] .qst-icard-radio{border-color:var(--qu-primary);background:var(--qu-primary);box-shadow:inset 0 0 0 3px var(--qu-icon-preview-dot, #fff)}" +
			".qst-icard[aria-checked=true] .qst-icard-name{color:var(--qu-fg);font-weight:var(--qu-fw-medium)}" +
			".qst-icon-look{display:inline-flex;align-items:center;gap:8px}" +
			".qst-icon-look-label{color:var(--qu-muted);font-size:var(--qu-fs-sm);white-space:nowrap}";
		//#endregion

		//#region 对话 → 工作步骤展示
		/**
		 * 「工作步骤展示」四档（用户 12-03，代替 dsh ui-chat 的 transcript-view 一格，见 REPLACED_ITEMS）：
		 *  - 简洁 / 标准 / 完全展开：dsh 的 compact / standard / verbose，照 dsh 原样（标准：运行中分组、组收着）；
		 *  - 详细：巧自己的——dsh 存 standard（运行中就分组，结束后收成「› 执行工具 N 次」），再加巧的「运行中的组自动展开」。
		 *    dsh 自己的 detailed 运行中不分组（每步平铺），做不出「运行中分组并展开」，所以不用它。
		 * 自动展开这个开关（"on" / "off"，没设过按 on，因为默认是详细）和 dsh 的档位一样每个工作区一份：本插件 node 半边
		 * 存在 `$DSH_HOME/qiao-work-steps.json`，启动时放进 __QIAO_SETTINGS__.stepGroupsOpen，改用 `api/qiao-settings`
		 * 的 `{ op: "step-groups-open", value }`。（不能放外壳 shell-prefs.json：整台电脑一份，换账号 / 团队会把另一个
		 * 工作区的「标准」改成「详细」。）
		 * 界面上的效果：档位是「详细」时 <html data-qiao-open-running>，dsh-qiao-chat 据此让在跑的组展开。
		 * dsh 存着 detailed 的（没设过的新用户就是 dsh 网页默认 detailed；以前选过的）由 watchTranscript 改成「详细」一次。
		 * 下面两行（收起时机、收起后显示的回复）照 dsh 原来那一格画，写同一张 ui-chat 表单（ctx.configForms.get("ui-chat")，
		 * dsh 自己那一格用的也是它，`set(字段, 值)`，存进 profile 的 cordis.patch.yml）。
		 */
		const TRANSCRIPT_CHOICES = ["compact", "standard", "detailed", "verbose"];
		const COLLAPSE_TIMINGS = ["completion", "next-input"];
		const FOLDED_REPLIES = ["all", "final"];
		const OPEN_RUNNING_ATTR = "data-qiao-open-running";
		let openRunningChoice = null;
		const openRunningListeners = new Set();
		/** 运行中的组自动展开："on"（详细）/ "off"（标准）。启动时取外壳存的（__QIAO_SETTINGS__.stepGroupsOpen），没有就是 on。 */
		function currentOpenRunning() {
			if (openRunningChoice === null) openRunningChoice = globalThis.__QIAO_SETTINGS__?.stepGroupsOpen === "off" ? "off" : "on";
			return openRunningChoice;
		}
		function subscribeOpenRunning(listener) {
			openRunningListeners.add(listener);
			return () => openRunningListeners.delete(listener);
		}
		/** 测试用：回到刚启动。 */
		function resetOpenRunningState() {
			openRunningChoice = null;
		}
		/** 存到这个工作区（node 半边写 qiao-work-steps.json）；存不上只在这次打开里有效。 */
		function saveOpenRunning(value) {
			void post({ op: "step-groups-open", value }).catch(() => {});
		}
		/** 换开关：当场生效，再存下。 */
		function setOpenRunning(value, send = saveOpenRunning) {
			if (value !== "on" && value !== "off" || currentOpenRunning() === value) return;
			openRunningChoice = value;
			send(value);
			// 开发版热替换后本插件从 __QIAO_SETTINGS__ 重新读起：跟着改，别把刚选的换回去。
			const stored = globalThis.__QIAO_SETTINGS__;
			if (stored && typeof stored === "object") stored.stepGroupsOpen = value;
			for (const listener of [...openRunningListeners]) listener();
		}
		/** dsh 存的 transcriptView → 实际用的档位（没存过是 dsh 网页默认 detailed；normal / expanded 是 dsh 的旧名字）。 */
		function transcriptMode(value) {
			const saved = value?.transcriptView;
			return saved === void 0 || saved === "normal" || saved === "expanded" ? "detailed" : saved;
		}
		/** 下拉里显示哪一档。dsh 的 detailed（还没改过来的）也显示成「详细」。 */
		function transcriptChoice(value, open = currentOpenRunning()) {
			const mode = transcriptMode(value);
			if (mode === "standard") return open === "on" ? "detailed" : "standard";
			return mode;
		}
		/** 选一档：写 dsh 的 transcriptView；标准 / 详细再换巧的开关。 */
		function chooseTranscript(form, choice, send = saveOpenRunning) {
			if (!TRANSCRIPT_CHOICES.includes(choice)) return;
			const mode = choice === "detailed" ? "standard" : choice;
			if (form?.getSnapshot?.()?.value?.transcriptView !== mode) setChatField(form, "transcriptView", mode);
			if (choice === "standard" || choice === "detailed") setOpenRunning(choice === "detailed" ? "on" : "off", send);
		}
		function setChatField(form, field, value) {
			try {
				void Promise.resolve(form?.set?.(field, value)).catch(() => {});
			} catch {}
		}
		/**
		 * 后台：dsh 存着 detailed（或没存过）时改成巧的「详细」（standard + 自动展开），只改一次（dsh 拒收时表单会刷新，
		 * 再改就成了来回写）；<html data-qiao-open-running> 跟着档位和开关走。
		 * @returns 停止的函数。
		 */
		function watchTranscript(form, { doc = globalThis.document, send = saveOpenRunning } = {}) {
			let migrated = false;
			const run = () => {
				try {
					const value = form?.getSnapshot?.()?.value;
					let mode = transcriptMode(value);
					if (!migrated && value !== void 0 && mode === "detailed") {
						migrated = true;
						setOpenRunning("on", send);
						setChatField(form, "transcriptView", "standard");
						// 写入是异步的（测试里的假表单是同步的、会先重入一次）：按写进去的值算，别拿旧值把属性去掉。
						mode = "standard";
					}
					const root = doc?.documentElement;
					if (!root) return;
					if (mode === "standard" && currentOpenRunning() === "on") root.setAttribute(OPEN_RUNNING_ATTR, "");
					else root.removeAttribute(OPEN_RUNNING_ATTR);
				} catch {}
			};
			run();
			const offForm = typeof form?.subscribe === "function" ? form.subscribe(run) : null;
			const offOpen = subscribeOpenRunning(run);
			return () => {
				offForm?.();
				offOpen();
				doc?.documentElement?.removeAttribute?.(OPEN_RUNNING_ATTR);
			};
		}
		/** 表单还没取回来（getSnapshot 是 undefined）时也能订阅。 */
		const NO_FORM = { subscribe: () => () => {}, getSnapshot: () => void 0 };
		/** 三行：展示方式（四档）、收起时机、收起后显示的回复（完全展开时没有，同 dsh）。 */
		function TranscriptViewRows({ t, form = NO_FORM, send = saveOpenRunning }) {
			// dsh 的 ConfigFormController 的 subscribe / getSnapshot 是类方法（用 this.store），要绑上再交给 React。
			const subscribe = react.useCallback((listener) => form.subscribe(listener), [form]);
			const getSnapshot = react.useCallback(() => form.getSnapshot(), [form]);
			const snapshot = react.useSyncExternalStore(subscribe, getSnapshot);
			const open = react.useSyncExternalStore(subscribeOpenRunning, currentOpenRunning);
			const value = snapshot?.value;
			const choice = transcriptChoice(value, open);
			const select = (key, current, options, onChange) => h(ui.Select, {
				size: "sm",
				"aria-label": t(`${key}.title`),
				value: current,
				options: options.map((option) => ({ value: option, label: t(`${key}.${option}`) })),
				onChange
			});
			return h(react.Fragment, null,
				h(ui.SettingsRow, { title: t("transcript.title"), desc: t("transcript.desc"), control: select("transcript", choice, TRANSCRIPT_CHOICES, (next) => chooseTranscript(form, next, send)) }),
				h(ui.SettingsRow, { title: t("collapse.title"), desc: t("collapse.desc"), control: select("collapse", value?.collapseTiming ?? "completion", COLLAPSE_TIMINGS, (next) => setChatField(form, "collapseTiming", next)) }),
				choice === "verbose" ? null : h(ui.SettingsRow, { title: t("foldedReplies.title"), desc: t("foldedReplies.desc"), control: select("foldedReplies", value?.foldedReplies ?? "all", FOLDED_REPLIES, (next) => setChatField(form, "foldedReplies", next)) }));
		}
		//#endregion

		//#region 快捷键页
		/**
		 * 「快捷键」整页（代替 dsh ui-shortcuts 在通用里那一行「编辑快捷键」，见 REPLACED_ITEMS；⌘/ 打开的 dsh 速查弹窗照旧）。
		 * 上面一张卡：搜索框 +「共 N 个，M 个已自定义」+ 恢复全部默认；下面按分组一张卡一组，一个命令一行：按键 + 修改 / 移除 /
		 * 恢复默认。只读的输入操作（发送、菜单移动……）单独几组，只显示按键。
		 * 读写全走 dsh 的 shortcuts 服务（catalog / fixedCatalog / config / describeBinding / edit / recording），本插件不另存；
		 * 录键的细节（组字、死键、桌面双键组合、松开才保存、冲突和过期检查）照 dsh ui-shortcuts 的 Editor 搬过来，
		 * 报错文案用 dsh 的 shortcuts 词典（各语言都有）。
		 */
		/** 可改命令按 id 分组；不在表里的进「其他」。顺序 = 页面上的顺序。 */
		const SHORTCUT_GROUPS = [
			["general", (id) => ["settings.open", "shortcuts.open", "session.search", "page.refresh", "page.close"].includes(id)],
			["session", (id) => id.startsWith("session.")],
			["layout", (id) => id.startsWith("sidebar.") || id.startsWith("pane.") || id.startsWith("fontSize.")],
			["workspace", (id) => id.startsWith("workspace.")],
			["tools", (id) => id.startsWith("browser.") || id.startsWith("terminal.")]
		];
		/** 只读操作的分组（dsh fixedCatalog 的 group），排在可改命令后面。 */
		const FIXED_GROUPS = ["input", "menus", "approval"];
		/** 组内顺序：和 dsh 速查表的核心顺序一致，其余按 id。 */
		const CORE_ORDER = ["shortcuts.open", "session.new", "sidebar.left.toggle", "session.search", "workspace.add", "session.rename", "session.fork", "session.archive", "settings.open", "fontSize.increase", "fontSize.decrease", "workspace.openLocal", "sidebar.right.toggle", "workspace.files", "browser.new", "terminal.new", "pane.split", "pane.fullscreen.toggle", "page.refresh", "page.close"];
		function shortcutGroupOf(id) {
			for (const [group, match] of SHORTCUT_GROUPS) if (match(id)) return group;
			return "other";
		}
		function byCoreOrder(a, b) {
			const ai = CORE_ORDER.indexOf(a.id);
			const bi = CORE_ORDER.indexOf(b.id);
			return (a.id === "response.stop") - (b.id === "response.stop") || (ai < 0 ? CORE_ORDER.length : ai) - (bi < 0 ? CORE_ORDER.length : bi) || (a.id > b.id) - (a.id < b.id);
		}
		/** 搜索用的名字：命令名、别名、按键（连写 / 带 +）、读屏写法（Meta 也认 Cmd）。 */
		function shortcutNames(row) {
			const keys = (row.keys ?? []).filter((key) => key !== "+");
			return [row.label, row.id, ...(row.aliases ?? []), keys.join("+"), keys.join(""), keys.join(" "), row.aria ?? "", row.aria ? row.aria.replace("Meta", "Cmd") : ""].filter(Boolean);
		}
		/**
		 * 整页的分组。query 非空时只留匹配的行（rank 是 dsh 的 rankByName，没有时退回包含匹配），空组不出现。
		 * @returns `[{ id, editable, rows }]`
		 */
		function shortcutSections(catalog, fixedCatalog, query, rank) {
			const q = String(query ?? "").trim();
			let keep = null;
			if (q) {
				const entries = [...catalog, ...fixedCatalog].flatMap((row) => shortcutNames(row).map((name) => ({ name, label: row.label, row })));
				const ranked = typeof rank === "function" ? rank(entries, q) : entries.filter((e) => e.name.toLowerCase().includes(q.toLowerCase()));
				keep = new Set(ranked.map((match) => match.row.id));
			}
			const pick = (rows) => (keep ? rows.filter((row) => keep.has(row.id)) : rows).slice().sort(byCoreOrder);
			const out = [];
			for (const group of [...SHORTCUT_GROUPS.map(([id]) => id), "other"]) {
				const rows = pick(catalog.filter((row) => shortcutGroupOf(row.id) === group));
				if (rows.length) out.push({ id: group, editable: true, rows });
			}
			for (const group of FIXED_GROUPS) {
				const rows = pick(fixedCatalog.filter((row) => row.group === group));
				if (rows.length) out.push({ id: group, editable: false, rows });
			}
			return out;
		}
		/** 当前设备上已自定义了几项（和 dsh 速查表的算法一样：本 runtime:platform 档里写了几条）。 */
		function customizedCount(config, runtime, platform) {
			return Object.keys(config?.document?.profiles?.[`${runtime}:${platform}`] ?? {}).length;
		}
		/** 保存失败的说明（照 dsh ui-shortcuts feedback.ts）。 */
		function shortcutReadFailure(config, runtime, st) {
			const location = st(runtime === "desktop" ? "desktop-document" : "web-document");
			const reload = st(runtime === "desktop" ? "desktop-reload" : "web-reload");
			return `${st(config.error ?? "read", { location, reload })} ${st(config.usingDefaults ? "using-defaults" : "using-accepted")}`;
		}
		function shortcutFailure(result, rows, st, runtime) {
			if (result.status === "unreadable") return shortcutReadFailure(result.snapshot, runtime, st);
			if (result.issue) return st(result.issue);
			if (result.status === "conflict") return st("conflict", { commands: (result.conflicts ?? []).map((id) => rows.find((row) => row.id === id)?.label ?? id).join(", ") });
			return st(result.status);
		}
		/** dsh shortcuts 服务的一个可观察快照 → React 值。 */
		function useObservable(source) {
			return react.useSyncExternalStore(source.subscribe, source.getSnapshot);
		}
		function KeyCaps({ keys }) {
			const shown = (keys ?? []).filter((key) => key !== "+");
			return h("span", { className: "qst-keys" }, shown.map((key, i) => h(ui.Kbd, { key: i }, key)));
		}
		/**
		 * 一个命令正在改键：录键按钮拿焦点，松开组合键即保存；Esc 退出。逻辑照 dsh ui-shortcuts Editor.tsx。
		 */
		function ShortcutRecorder({ target, svc, st, rows, onDone }) {
			const config = useObservable(svc.config);
			const [revision, setRevision] = react.useState(config.revision);
			const [candidate, setCandidate] = react.useState(null);
			const [captured, setCaptured] = react.useState(false);
			const [busy, setBusy] = react.useState(false);
			const [ready, setReady] = react.useState(svc.runtime === "web");
			const [message, setMessage] = react.useState("");
			const recorder = react.useRef(null);
			const mounted = react.useRef(true);
			const writing = react.useRef(false);
			const restart = react.useRef(() => {});
			const desktopChords = svc.runtime === "desktop" && (svc.platform === "macos" || svc.platform === "windows");
			const stale = revision !== config.revision;
			const report = (text) => {
				setMessage(text);
				ui.toast(text, { tone: "danger" });
			};
			const save = async (operation) => {
				if (writing.current) return;
				writing.current = true;
				setBusy(true);
				let result;
				try {
					result = await svc.edit(operation, revision);
				} catch {
					result = { status: "write-failed" };
				}
				if (!mounted.current) return;
				writing.current = false;
				setBusy(false);
				if (result.status === "saved") {
					ui.toast(st("saved"), { tone: "ok" });
					onDone();
				} else report(shortcutFailure(result, rows, st, svc.runtime));
			};
			const capture = (binding) => {
				setCandidate(binding);
				setCaptured(true);
				const described = svc.describeBinding(binding);
				const conflicts = described.conflicts.filter((value) => value !== target.id).map((value) => rows.find((row) => row.id === value)?.label ?? value);
				if (described.issue !== null) return report(st(described.issue));
				if (conflicts.length > 0) return report(st("conflict", { commands: conflicts.join(", ") }));
				if (stale) {
					// 配置在别处改过：换成最新的 revision，提示一次，再按一次就按新配置保存（dsh 是「已核对最新配置」按钮）。
					setRevision(config.revision);
					return report(st("stale"));
				}
				if (config.status !== "ready") return report(config.status === "loading" ? st("not-ready") : shortcutReadFailure(config, svc.runtime, st));
				void save({ type: "set", id: target.id, binding });
			};
			const handlers = react.useRef({ capture, report, onDone });
			react.useLayoutEffect(() => {
				handlers.current = { capture, report, onDone };
			});
			react.useEffect(() => {
				mounted.current = true;
				return () => {
					mounted.current = false;
				};
			}, []);
			react.useEffect(() => {
				let disposed = false;
				void Promise.resolve().then(() => svc.recording(true)).then(() => {
					if (!disposed) setReady(true);
				}, () => {
					if (!disposed) handlers.current.report(st("native-failed"));
				});
				const composition = typeof prim.observeComposition === "function" ? prim.observeComposition(document) : { guards: (e) => e.isComposing, dispose: () => {} };
				let pending = null;
				let dead = false;
				let blocked = false;
				const held = new Set();
				const reset = () => {
					pending = null;
					held.clear();
					blocked = false;
					dead = false;
				};
				restart.current = reset;
				const down = (event) => {
					if (composition.guards(event) || event.getModifierState?.("AltGraph")) {
						if (desktopChords) reset();
						return;
					}
					if ((!desktopChords || document.activeElement !== recorder.current) && event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
						event.preventDefault();
						event.stopPropagation();
						if (!event.repeat && !writing.current) handlers.current.onDone();
						return;
					}
					const commandDeadKey = svc.runtime === "web" && svc.platform === "macos" && document.activeElement === recorder.current && event.code === "KeyN" && event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey;
					if (event.key === "Dead" && !commandDeadKey) {
						if (desktopChords) reset();
						dead = true;
						return;
					}
					if (dead) {
						dead = false;
						return;
					}
					const modifiers = ["control", "alt", "shift", "meta"].filter((value) => ({ control: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, meta: event.metaKey })[value]);
					const recordTab = desktopChords || (svc.platform === "macos" || svc.platform === "windows") && modifiers.length >= 3;
					if (document.activeElement !== recorder.current || event.key === "Tab" && !recordTab) return;
					event.preventDefault();
					event.stopPropagation();
					if (writing.current || event.repeat) return;
					if (/^(Control|Alt|Shift|Meta)(Left|Right)$/u.test(event.code)) {
						if (desktopChords && pending !== null) {
							reset();
							setCandidate(null);
							setCaptured(false);
						}
						return;
					}
					if (desktopChords) {
						held.add(event.code);
						if (blocked) return;
						if (held.size > 2) {
							blocked = true;
							pending = null;
							handlers.current.report(st("too-many-keys"));
							return;
						}
					}
					try {
						const codes = [event.code, ...(desktopChords ? [...held].filter((value) => value !== event.code) : [])];
						pending = svc.describeBinding({ code: codes[0], ...(codes[1] === void 0 ? {} : { secondCode: codes[1] }), modifiers }).binding;
						setCandidate(pending);
						setCaptured(desktopChords);
						setMessage("");
					} catch {
						blocked = desktopChords;
						pending = null;
						handlers.current.report(st("unsupported-key"));
					}
				};
				const up = (event) => {
					held.delete(event.code);
					if (desktopChords && document.activeElement === recorder.current) {
						event.preventDefault();
						event.stopPropagation();
					}
					const binding = pending !== null && (pending.code === event.code || pending.secondCode === event.code || pending.modifiers.some((modifier) => modifier === event.code.replace(/(Left|Right)$/u, "").toLowerCase())) ? pending : null;
					if (binding !== null) {
						pending = null;
						blocked = desktopChords;
					}
					// macOS 按着 Command 时可能收不到字符键的 keyup。
					if (desktopChords && (held.size === 0 || svc.platform === "macos" && /^Meta(Left|Right)$/u.test(event.code))) {
						held.clear();
						blocked = false;
					}
					if (binding === null) return;
					handlers.current.capture(binding);
				};
				const blur = () => {
					reset();
					if (desktopChords) {
						setCandidate(null);
						setCaptured(false);
					}
				};
				const focus = () => {
					if (document.activeElement !== recorder.current) blur();
				};
				document.addEventListener("keydown", down, true);
				document.addEventListener("keyup", up, true);
				window.addEventListener("blur", blur);
				if (desktopChords) {
					document.addEventListener("focusin", focus, true);
					document.addEventListener("compositionstart", blur, true);
				}
				return () => {
					disposed = true;
					composition.dispose();
					document.removeEventListener("keydown", down, true);
					document.removeEventListener("keyup", up, true);
					window.removeEventListener("blur", blur);
					document.removeEventListener("focusin", focus, true);
					document.removeEventListener("compositionstart", blur, true);
					void Promise.resolve().then(() => svc.recording(false)).catch(() => {});
				};
			}, [target.id]);
			react.useEffect(() => {
				if (ready && recorder.current) recorder.current.focus({ preventScroll: true });
			}, [ready]);
			const shown = captured && message === "" && candidate ? svc.describeBinding(candidate).keys : null;
			return h("span", { className: "qst-recorder", role: "group", "aria-label": target.label, "data-shortcut-modal": "shortcut-edit", "aria-busy": busy || void 0 }, h(ui.Button, {
				ref: recorder,
				size: "sm",
				variant: "secondary",
				className: "qst-record",
				disabled: !ready,
				"aria-invalid": message !== "" || void 0,
				"aria-label": st("record"),
				onBlur: () => restart.current(),
				onClick: (event) => {
					// Mac 的 WebKit 里鼠标点按钮不给它焦点（原来的焦点反而没了），录键只认焦点在这个按钮上：自己要回来。
					event?.currentTarget?.focus?.({ preventScroll: true });
					if (!writing.current) {
						restart.current();
						setCaptured(false);
						setMessage("");
					}
				}
			}, shown ? h(KeyCaps, { keys: shown }) : st("record")), h(ui.IconButton, {
				size: "sm",
				icon: icon("Close"),
				label: st("cancel"),
				disabled: busy,
				onClick: () => onDone()
			}));
		}
		/** 一行可改的命令：按键 + 修改 / 移除 / 恢复默认（改过才有）。 */
		function ShortcutCommandRow({ row, editing, onEdit, onDone, svc, st, rows, disabled: locked }) {
			const [busy, setBusy] = react.useState(false);
			const pending = react.useRef(false);
			const disabled = locked || busy;
			const run = async (operation, ok) => {
				if (pending.current) return;
				pending.current = true;
				setBusy(true);
				let result;
				try {
					result = await svc.edit(operation, svc.config.getSnapshot().revision);
				} catch {
					result = { status: "write-failed" };
				}
				pending.current = false;
				setBusy(false);
				if (result.status === "saved") ui.toast(ok, { tone: "ok" });
				else ui.toast(shortcutFailure(result, rows, st, svc.runtime), { tone: "danger" });
			};
			const control = editing
				? h(ShortcutRecorder, { target: row, svc, st, rows, onDone })
				: h("span", { className: "qst-shortcut-control" }, row.keys?.length ? h(KeyCaps, { keys: row.keys }) : h("span", { className: "qst-unbound" }, st("unbound")), h(ui.IconButton, {
					size: "sm",
					icon: icon("Edit"),
					label: st("edit-label", { command: row.label }),
					disabled,
					onClick: onEdit
				}), row.binding !== null ? h(ui.IconButton, {
					size: "sm",
					icon: icon("Close"),
					label: st("clear"),
					disabled,
					onClick: () => void run({ type: "set", id: row.id, binding: null }, st("saved"))
				}) : null, row.modified ? h(ui.IconButton, {
					size: "sm",
					icon: icon("Refresh"),
					label: st("reset"),
					disabled,
					onClick: () => void run({ type: "reset", id: row.id }, st("saved"))
				}) : null);
			return h(ui.SettingsRow, { className: "qst-shortcut-row", title: row.label, control });
		}
		function ShortcutFixedRow({ row }) {
			return h(ui.SettingsRow, { className: "qst-shortcut-row", title: row.label, control: h(KeyCaps, { keys: row.keys }) });
		}
		/**
		 * 「常用」里的「快捷输入」：快捷输入框的全局键（外壳 quick_key.go，不是 dsh 的命令，不经 dsh 的 shortcuts 服务）。
		 * 现在的键从外壳写的 quick-key.json 读（`{ op: "quick-key" }`）；改键发 `qiao:quick-key:<键>` 给外壳，外壳当场注销旧的、
		 * 注册新的，写回结果，这里等读到新键为止。键的写法：组合键是 "Ctrl+Option+Shift+Cmd+K" 这样（修饰键按 ⌃⌥⇧⌘ 排），
		 * 单个修饰键是 RightOption / RightCommand / Fn，关掉是 off，恢复默认是 default。录键期间外壳先放开现在的键
		 * （`pause`，最多 30 秒，退出录键 `resume`），按现在的键也能录到。
		 * 冲突（系统搜索、切换输入法、系统常用键、dsh 已用的组合、Fn 被系统拿去做别的、注册不上）只在这一行标一句，照样能存。
		 */
		const QUICK_MOD_SYMBOLS = { Ctrl: "⌃", Option: "⌥", Shift: "⇧", Cmd: "⌘" };
		const QUICK_KEY_SYMBOLS = { Return: "Enter", Left: "←", Right: "→", Up: "↑", Down: "↓" };
		const QUICK_SOLO = { RightOption: "quick.rightOption", RightCommand: "quick.rightCommand", Fn: "quick.fn" };
		/** 浏览器的 KeyboardEvent.code → 外壳的键名；不在表里的键不能当快捷输入键。 */
		const QUICK_CODES = { Space: "Space", Tab: "Tab", Enter: "Return", Backspace: "Backspace", Delete: "Delete", ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down", Home: "Home", End: "End", PageUp: "Page Up", PageDown: "Page Down", Equal: "=", Minus: "-", BracketLeft: "[", BracketRight: "]", Quote: "'", Semicolon: ";", Backslash: "\\", Comma: ",", Period: ".", Slash: "/", Backquote: "`" };
		/** 系统占着的组合（macOS）：键 → 冲突说明的词条。 */
		const QUICK_SYSTEM = {
			"Cmd+Space": "quick.conflict.search",
			"Option+Cmd+Space": "quick.conflict.search",
			"Ctrl+Space": "quick.conflict.input",
			"Ctrl+Option+Space": "quick.conflict.input",
			...Object.fromEntries(["Cmd+Q", "Cmd+W", "Cmd+Tab", "Shift+Cmd+Tab", "Cmd+`", "Cmd+H", "Option+Cmd+H", "Cmd+M", "Cmd+,", "Option+Cmd+Escape", "Shift+Cmd+3", "Shift+Cmd+4", "Shift+Cmd+5", "Ctrl+Cmd+Q", "Ctrl+Cmd+Space", "Ctrl+Cmd+F"].map((key) => [key, "quick.conflict.system"]))
		};
		const QUICK_FN_CONFLICT = { input: "quick.conflict.input", emoji: "quick.conflict.emoji", dictation: "quick.conflict.dictation" };
		const QUICK_WORDS = "快捷输入 语音 说话 quick input voice talk";
		/** 一个键按下时的样子 → 外壳的写法；修饰键单按、不认识的键、只带 ⇧ 或不带修饰的普通键是 null。 */
		function quickKeyOf(event) {
			const fkey = /^F([1-9]|1[0-9]|20)$/u.test(event.code);
			const key = /^Key[A-Z]$/u.test(event.code) ? event.code.slice(3) : /^Digit[0-9]$/u.test(event.code) ? event.code.slice(5) : fkey ? event.code : QUICK_CODES[event.code];
			if (!key) return null;
			const mods = [event.ctrlKey && "Ctrl", event.altKey && "Option", event.shiftKey && "Shift", event.metaKey && "Cmd"].filter(Boolean);
			if (!fkey && (mods.length === 0 || mods.length === 1 && mods[0] === "Shift")) return null;
			return [...mods, key].join("+");
		}
		/** 只带 ⌥（可再加 ⇧）的字母、数字、标点：那是 ⌥ 打特殊字符的键，外壳也不收（⌥ 空格这类不打字的键可以）。 */
		function quickOptionChar(key) {
			const parts = String(key ?? "").split("+");
			const last = parts.pop();
			return parts.includes("Option") && parts.every((m) => m === "Option" || m === "Shift") && last.length === 1;
		}
		/** 外壳的写法 → 键帽（和 dsh 在 macOS 上的写法一样，好和 dsh 的组合比）；单个修饰键用词条。 */
		function quickKeyCaps(key, pageT) {
			if (!key || key === "off") return [];
			if (QUICK_SOLO[key]) return [pageT(QUICK_SOLO[key])];
			const parts = key.split("+");
			const last = parts.pop();
			return [...parts.map((m) => QUICK_MOD_SYMBOLS[m] ?? m), QUICK_KEY_SYMBOLS[last] ?? last];
		}
		/**
		 * 这个键和谁冲突：一句短字（没有冲突时 ""）。注册不上最要紧，其次系统占着的、Fn 被系统拿去做别的、dsh 已用的组合。
		 * @param status - 外壳写的 quick-key.json（读出来的）。
		 * @param rows - dsh 的快捷键表（catalog + fixedCatalog）。
		 */
		function quickConflict(key, status, rows, pageT) {
			if (!key || key === "off") return "";
			if (status?.key === key && status.error) return pageT(`quick.${status.error}`);
			if (QUICK_SYSTEM[key]) return pageT(QUICK_SYSTEM[key]);
			if (key === "Fn" && QUICK_FN_CONFLICT[status?.fn]) return pageT(QUICK_FN_CONFLICT[status.fn]);
			if (QUICK_SOLO[key]) return "";
			const mine = quickKeyCaps(key, pageT).join(" ");
			const hit = (rows ?? []).find((row) => (row.keys ?? []).filter((k) => k !== "+").join(" ") === mine);
			return hit ? pageT("quick.conflict.app", { name: hit.label }) : "";
		}
		function quickMatches(query, key, pageT) {
			const q = String(query ?? "").trim().toLowerCase();
			if (!q) return true;
			const caps = quickKeyCaps(key, pageT);
			return [pageT("quick.title"), QUICK_WORDS, caps.join(""), caps.join("+"), key ?? ""].some((name) => name.toLowerCase().includes(q));
		}
		const QUICK_WAIT_MS = 3e3;
		const QUICK_POLL_MS = 120;
		/**
		 * 改键：发给外壳，再读 quick-key.json 等到这个键（或外壳的结果）；没有外壳、3 秒没写回都是 null。
		 * @param value - 键、default 或 off。
		 */
		async function saveQuickKey(value, { send = postShell, read = () => post({ op: "quick-key" }), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), timeoutMs = QUICK_WAIT_MS } = {}) {
			if (!send(`qiao:quick-key:${value}`)) return null;
			const started = Date.now();
			for (;;) {
				await wait(QUICK_POLL_MS);
				const status = await read().catch(() => null);
				if (status?.available && (value === "default" ? status.source !== "user" : status.key === value || status.source === "env")) return status;
				if (Date.now() - started >= timeoutMs) return null;
			}
		}
		/** 录快捷输入键：组合键按下就存；右 ⌥ / 右 ⌘ 单按松开才存（中间按了别的键就不算）；Fn 网页收不到，点按钮选；Esc 退出。 */
		function QuickKeyRecorder({ pageT, st, onPick, onDone, busy }) {
			const recorder = react.useRef(null);
			const handlers = react.useRef({ onPick, onDone });
			react.useLayoutEffect(() => {
				handlers.current = { onPick, onDone };
			});
			react.useEffect(() => {
				postShell("qiao:quick-key:pause");
				let solo = null;
				const down = (event) => {
					if (document.activeElement !== recorder.current || event.isComposing) return;
					event.preventDefault();
					event.stopPropagation();
					if (event.repeat) return;
					if (event.key === "Escape" && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) return handlers.current.onDone();
					if (/^(Control|Alt|Shift|Meta)(Left|Right)$/u.test(event.code)) {
						const alone = !event.ctrlKey && !event.shiftKey && (event.code === "AltRight" ? !event.metaKey : event.code === "MetaRight" ? !event.altKey : false);
						solo = alone ? event.code : null;
						return;
					}
					solo = null;
					const key = quickKeyOf(event);
					if (key && quickOptionChar(key)) ui.toast(pageT("quick.optionChar"), { tone: "danger" });
					else if (key) handlers.current.onPick(key);
					else ui.toast(pageT("quick.bad"), { tone: "danger" });
				};
				const up = (event) => {
					if (document.activeElement !== recorder.current) return;
					if (solo !== null && event.code === solo) handlers.current.onPick(solo === "AltRight" ? "RightOption" : "RightCommand");
					solo = null;
				};
				document.addEventListener("keydown", down, true);
				document.addEventListener("keyup", up, true);
				recorder.current?.focus({ preventScroll: true });
				return () => {
					document.removeEventListener("keydown", down, true);
					document.removeEventListener("keyup", up, true);
					postShell("qiao:quick-key:resume");
				};
			}, []);
			return h("span", { className: "qst-recorder", role: "group", "aria-label": pageT("quick.title"), "data-shortcut-modal": "shortcut-edit", "aria-busy": busy || void 0 }, h(ui.Button, {
				ref: recorder,
				size: "sm",
				variant: "secondary",
				className: "qst-record",
				disabled: busy,
				"aria-label": st("record"),
				onClick: (event) => event?.currentTarget?.focus?.({ preventScroll: true })
			}, st("record")), ["RightOption", "RightCommand", "Fn"].map((key) => h(ui.Button, {
				key,
				size: "sm",
				variant: "ghost",
				disabled: busy,
				onClick: () => onPick(key)
			}, pageT(QUICK_SOLO[key]))), h(ui.IconButton, {
				size: "sm",
				icon: icon("Close"),
				label: st("cancel"),
				disabled: busy,
				onClick: () => onDone()
			}));
		}
		/** 「快捷输入」一行：键 + 修改 / 关闭 / 恢复默认；外壳里没有快捷输入（正式版、Windows）时不画。 */
		function QuickKeyRow({ pageT, st, rows, editing, onEdit, onDone, disabled, status, setStatus, save = saveQuickKey }) {
			const [busy, setBusy] = react.useState(false);
			if (!status?.available) return null;
			const fixed = status.source === "env";
			const change = async (value) => {
				if (busy) return;
				setBusy(true);
				const next = await save(value);
				setBusy(false);
				if (next) setStatus(next);
				else ui.toast(pageT("quick.failed"), { tone: "danger" });
				onDone();
			};
			const conflict = quickConflict(status.key, status, rows, pageT);
			const caps = quickKeyCaps(status.key, pageT);
			const control = editing
				? h(QuickKeyRecorder, { pageT, st, busy, onPick: (key) => void change(key), onDone })
				: h("span", { className: "qst-shortcut-control" }, caps.length ? h(KeyCaps, { keys: caps }) : h("span", { className: "qst-unbound" }, pageT("quick.off")), fixed ? null : h(ui.IconButton, {
					size: "sm",
					icon: icon("Edit"),
					label: st("edit-label", { command: pageT("quick.title") }),
					disabled: disabled || busy,
					onClick: onEdit
				}), fixed || status.key === "off" ? null : h(ui.IconButton, {
					size: "sm",
					icon: icon("Close"),
					label: pageT("quick.turnOff"),
					disabled: disabled || busy,
					onClick: () => void change("off")
				}), fixed || status.key === status.default ? null : h(ui.IconButton, {
					size: "sm",
					icon: icon("Refresh"),
					label: st("reset"),
					disabled: disabled || busy,
					onClick: () => void change("default")
				}));
			return h(ui.SettingsRow, { className: "qst-shortcut-row", title: pageT("quick.title"), ...conflict ? { desc: conflict } : {}, control });
		}
		/**
		 * 快捷键存到宿主（`{ op: "shortcuts", value }`）：dsh 网页版只存 localStorage，Qiao 每次启动端口不同、那里是空的，
		 * 改过的键重启就没了。启动时 node 半边在 <head> 里先放回 localStorage，dsh 照常读。dsh 自己的速查弹窗里改的也走这里。
		 * @returns 停止的函数。
		 */
		function watchShortcuts(config, { stored = globalThis.__QIAO_SETTINGS__?.shortcuts, send = (value) => post({ op: "shortcuts", value }), failed = () => {} } = {}) {
			const same = (value) => JSON.stringify(value?.profiles ?? {});
			let last = same(stored);
			const run = () => {
				const now = config.getSnapshot();
				if (now?.status !== "ready") return;
				const next = same(now.document);
				if (next === last) return;
				last = next;
				void Promise.resolve().then(() => send(now.document)).catch(() => {
					// 没存上：下次再改时重发，先告诉用户
					if (last === next) last = null;
					failed();
				});
			};
			run();
			return config.subscribe(run);
		}
		/** 整页。svc = dsh 的 shortcuts 服务，st = dsh shortcuts 词典，pageT = 本插件的字。 */
		/** 快捷输入那一行的 id（和 dsh 的命令 id 不重）：改键状态和 dsh 的行共用一个 editing。 */
		const QUICK_ROW = "qiao.quick-input";
		function ShortcutsPage({ svc, st, pageT, saveQuick = saveQuickKey, readQuick = () => post({ op: "quick-key" }), checkQuick = () => postShell("qiao:quick-key:check"), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
			const catalog = useObservable(svc.catalog);
			const fixed = useObservable(svc.fixedCatalog);
			const config = useObservable(svc.config);
			const [query, setQuery] = react.useState("");
			const [editing, setEditing] = react.useState(null);
			const [confirming, setConfirming] = react.useState(null);
			const [quick, setQuick] = react.useState(null);
			react.useEffect(() => {
				let cancelled = false;
				// 先让外壳重看一遍（Fn 的用途、键是否还注册着），再读；外壳写回要一会儿，过一下再读一次。
				const checked = checkQuick();
				const read = () => readQuick().then((value) => {
					if (!cancelled) setQuick(value);
				}, () => {});
				void read().then(() => checked ? wait(QUICK_WAIT_MS / 6) : null).then(() => checked && !cancelled ? read() : null);
				return () => {
					cancelled = true;
				};
			}, []);
			const rows = react.useMemo(() => [...catalog, ...fixed], [catalog, fixed]);
			const sections = react.useMemo(() => {
				const out = shortcutSections(catalog, fixed, query, prim.rankByName);
				// 快捷输入排在「常用」第一行；搜不到 dsh 的常用命令时这一组只有它。
				if (!quick?.available || !quickMatches(query, quick.key, pageT)) return out;
				const general = out.find((section) => section.id === "general");
				if (general) return out.map((section) => section === general ? { ...section, quick: true } : section);
				return [{ id: "general", editable: true, quick: true, rows: [] }, ...out];
			}, [catalog, fixed, query, quick]);
			const customCommands = customizedCount(config, svc.runtime, svc.platform);
			// 「快捷输入」的键不归 dsh 管，也算在「已自定义」和「恢复全部默认」里
			const quickCustom = Boolean(quick?.available) && quick.source !== "env" && quick.key !== quick.default;
			const custom = customCommands + (quickCustom ? 1 : 0);
			const notReady = config.status !== "ready";
			const resetAll = async () => {
				let result = { status: "saved" };
				if (customCommands > 0) try {
					result = await svc.edit({ type: "reset-all" }, confirming);
				} catch {
					result = { status: "write-failed" };
				}
				if (result.status === "saved" && quickCustom) {
					const next = await saveQuick("default");
					if (next) setQuick(next);
					else result = { status: "write-failed" };
				}
				if (result.status === "saved") ui.toast(st("reset-saved"), { tone: "ok" });
				else ui.toast(result.status === "write-failed" ? st("reset-failed") : shortcutFailure(result, rows, st, svc.runtime), { tone: "danger" });
			};
			return h("div", { className: "qst-items" }, h(ui.SettingsGroup, { className: "qst-card" }, h(ui.SettingsRow, {
				title: pageT("shortcuts.search"),
				desc: pageT("shortcuts.count", { total: String(catalog.length + (quick?.available ? 1 : 0)), custom: String(custom) }),
				control: h(ui.Button, {
					size: "sm",
					variant: "secondary",
					disabled: custom === 0 || notReady,
					onClick: () => {
						setEditing(null);
						// 和 dsh 一样：按弹出确认框那一刻的配置恢复，期间别处改过就报过期。
						setConfirming(config.revision);
					}
				}, st("reset-all"))
			}), h("div", { className: "qst-extra qst-shortcut-search", "data-qst-extra": "" }, h(ui.SearchInput, {
				size: "sm",
				value: query,
				placeholder: pageT("shortcuts.placeholder"),
				"aria-label": st("search"),
				onValueChange: (value) => {
					// 改键时去搜：先退出改键，免得录键框重新挂上抢走搜索框的焦点。
					setEditing(null);
					setQuery(value);
				}
			}))), sections.map((section) => h(ui.SettingsGroup, {
				key: section.id,
				className: "qst-card",
				strong: true,
				title: section.editable ? pageT(`shortcuts.group.${section.id}`) : st(section.id)
			}, section.quick ? h(QuickKeyRow, { key: QUICK_ROW, pageT, st, rows, status: quick, setStatus: setQuick, editing: editing === QUICK_ROW, disabled: editing !== null && editing !== QUICK_ROW, onEdit: () => setEditing(QUICK_ROW), onDone: () => setEditing(null) }) : null, section.rows.map((row) => section.editable
				? h(ShortcutCommandRow, { key: row.id, row, rows, svc, st, editing: editing === row.id, disabled: notReady || editing !== null && editing !== row.id, onEdit: () => setEditing(row.id), onDone: () => setEditing(null) })
				: h(ShortcutFixedRow, { key: row.id, row })))), sections.length === 0 ? h("p", { className: "qst-none-row", role: "status" }, st("empty")) : null, h(ui.ConfirmDialog, {
				open: confirming !== null,
				title: st("reset-title"),
				confirmText: st("reset"),
				cancelText: st("cancel"),
				onCancel: () => setConfirming(null),
				onConfirm: async () => {
					await resetAll();
					setConfirming(null);
				}
			}, st("reset-description")));
		}
		//#endregion

		//#region 通用 / 外观页的卡片行
		/** 一行：本插件包一层，行自己是空的（登记了但这次不画，比如没有外壳时的开机启动）时整层藏掉。 */
		function Item({ id, render }) {
			const ref = react.useRef(null);
			react.useLayoutEffect(() => {
				const el = ref.current;
				if (!el) return;
				const check = () => {
					// dsh 0.3.0 起列表格的每一项外面还有一层 [data-slot-item]（display:contents），看它里面有没有东西
					const anchor = el.firstElementChild?.querySelector(":scope>[data-slot-item]") ?? el.firstElementChild;
					el.hidden = !anchor || anchor.childElementCount === 0 && (anchor.textContent ?? "").trim() === "";
				};
				check();
				if (typeof MutationObserver !== "function") return;
				const observer = new MutationObserver(check);
				observer.observe(el, { childList: true, subtree: true, characterData: true });
				return () => observer.disconnect();
			}, []);
			return h("div", { ref, className: "qst-item", "data-qst-item": id }, render(id));
		}
		/** 一张卡片，ids 里的行一行一项。 */
		function ItemCard({ ids, render, title }) {
			if (typeof render !== "function" || ids.length === 0) return null;
			return h(ui.SettingsGroup, { className: "qst-card", title, strong: true }, ids.map((id) => h(Item, { key: id, id, render })));
		}
		function itemsPage(items, pick, pageT) {
			return function ItemsSection({ qiaoRenderItem }) {
				const rows = react.useSyncExternalStore(items.subscribe, items.getSnapshot);
				const ids = react.useMemo(() => splitItems(rows)[pick], [rows]);
				// 每行从自己登记的那一格画（dsh 0.3.0 的分组行不在 settings.general.item 里）。
				const slotOf = react.useMemo(() => new Map(rows.map((row) => [row.id, row.slot])), [rows]);
				const render = react.useCallback((id) => qiaoRenderItem?.(id, slotOf.get(id)), [qiaoRenderItem, slotOf]);
				// 外观页：几张带小节标题的卡片（界面样式、字体）
				if (typeof qiaoRenderItem !== "function") return null;
				if (pick === "appearance" && pageT) return h("div", { className: "qst-items" }, appearanceGroups(ids).map((group) => h(ItemCard, { key: group.id, ids: group.ids, render, title: pageT(`appearance.${group.id}`) })));
				return h("div", { className: "qst-items" }, h(ItemCard, { ids, render }));
			};
		}
		/** 「显示代码工作视图」：dsh 设置壳原来画的那一行，开关存在 dsh 的 ui-settings 表单里。 */
		function DeveloperToolsRow({ t, preference }) {
			const enabled = react.useSyncExternalStore(preference.enabled.subscribe, preference.enabled.getSnapshot);
			const [busy, setBusy] = react.useState(false);
			const [failed, setFailed] = react.useState(false);
			return h(ui.SettingsRow, {
				title: t("developerTools.title"),
				desc: t("developerTools.description"),
				error: failed ? t("developerTools.error") : void 0,
				control: h(ui.Switch, {
					checked: enabled,
					disabled: busy,
					"aria-label": t("developerTools.title"),
					onChange: (next) => {
						setFailed(false);
						setBusy(true);
						void Promise.resolve().then(() => preference.setEnabled(next)).catch(() => setFailed(true)).finally(() => setBusy(false));
					}
				})
			});
		}
		//#endregion

		//#region 整页
		const SETTINGS_PANEL = "[data-shortcut-modal='settings']";
		/** 分区 id → 菜单图标（没人登记 settings.section.icon 时用），和 dsh 壳的一致，加上外观。 */
		function navIcon(id) {
			const icon = (name) => typeof prim[name] === "function" ? h(prim[name], { size: 16 }) : null;
			if (id === "account") return icon("IconUserOutlineMedium");
			if (id === "models") return icon("IconDataOutlineMedium");
			if (id === "agent-presets") return icon("IconAgentPresetOutlineMedium");
			if (id === "plugins") return icon("IconPersonalizationOutlineMedium");
			if (id === "archived-sessions") return icon("IconArchiveOutlineMedium");
			if (id === "qiao-appearance" && ui.Icons?.Sun) return h(ui.Icons.Sun, {});
			if (id === "qiao-chat") return lineIcon("M4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5V11A1.5 1.5 0 0 1 3 9.5v-5A1.5 1.5 0 0 1 4.5 3z");
			if (id === "qiao-shortcuts") return lineIcon("M2.5 4.5h11v7h-11zM4.5 6.5h1M7.5 6.5h1M10.5 6.5h1M5 9.5h6");
			if (id === "qiao-privacy") return icon("IconShieldOutlineMedium") ?? lineIcon("M8 2.5l4.5 1.6v3.6c0 2.8-1.9 4.9-4.5 5.8-2.6-.9-4.5-3-4.5-5.8V4.1z");
			return icon("IconSettingsOutlineMedium");
		}
		/** 16 格、线宽 1.2 的描边小图标（qiao-ui 里没有对话、键盘、盾牌时用）。 */
		function lineIcon(d) {
			return h("svg", { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true" }, h("path", { d }));
		}
		/**
		 * 分区里第一个标题（h1–h3）的字和页面大标题一样时，给它打 data-qst-dup-title（别的标题上的旧标记去掉）。
		 * @returns 打了标记的元素，没有时 null。
		 */
		function markDuplicateTitle(root, label) {
			const first = root.querySelector("h1,h2,h3");
			for (const el of root.querySelectorAll("[data-qst-dup-title]")) if (el !== first) el.removeAttribute("data-qst-dup-title");
			const same = first !== null && typeof label === "string" && label.trim() !== "" && (first.textContent ?? "").trim() === label.trim();
			if (same && !first.hasAttribute("data-qst-dup-title")) first.setAttribute("data-qst-dup-title", "");
			if (!same && first?.hasAttribute("data-qst-dup-title")) first.removeAttribute("data-qst-dup-title");
			return same ? first : null;
		}
		function SettingsPage({ rows, renderSlot, activeId, onSelect, onClose, pageT }) {
			const [query, setQuery] = react.useState("");
			const panel = react.useRef(null);
			const input = react.useRef(null);
			const titleId = react.useId();
			const body = react.useRef(null);
			const active = rows.find((row) => row.id === activeId) ?? firstShown(rows);
			// 分区自己画的标题和页面大标题同名时藏起来（dsh 的 Agent 预设页就自带一个「Agent 预设」）：只看分区里第一个标题，
			// 按文字比，打 data-qst-dup-title（CSS 藏）。分区重画时再看一遍。
			react.useEffect(() => {
				const el = body.current;
				if (!el || !active) return;
				const mark = () => markDuplicateTitle(el, active.label);
				mark();
				if (typeof MutationObserver !== "function") return;
				const observer = new MutationObserver(mark);
				observer.observe(el, { childList: true, subtree: true, characterData: true });
				return () => observer.disconnect();
			}, [active?.id, active?.label]);
			if (typeof prim.useModalLayer === "function") prim.useModalLayer(panel, true, onClose);
			const shown = react.useMemo(() => groupSections(filterSections(rows, query)), [rows, query]);
			const none = query.trim() !== "" && shown.length === 0;
			// 设置页开着的标记：Mac 上靠它把底下的应用藏起来，左栏才透得出毛玻璃（见 CSS）。不用 :has(面板)：
			// Qiao 的 WebKit 面板关掉后不重算，回到应用还是空的。
			react.useEffect(() => {
				const html = document.documentElement;
				html.setAttribute("data-qiao-settings-page", "");
				return () => html.removeAttribute("data-qiao-settings-page");
			}, []);
			// 有字时 Esc 只清空搜索、不关设置：关设置的 Esc 在 document 上收，挂在输入框上的原生监听先拦下。
			react.useEffect(() => {
				const el = input.current;
				if (!el) return;
				const key = (event) => {
					if (event.key !== "Escape" || el.value === "") return;
					event.stopPropagation();
					event.preventDefault();
					setQuery("");
				};
				el.addEventListener("keydown", key);
				return () => el.removeEventListener("keydown", key);
			}, []);
			const enter = (event) => {
				if (event.key !== "Enter" || event.nativeEvent?.isComposing) return;
				const first = shown[0]?.rows[0];
				if (!first) return;
				event.preventDefault();
				onSelect(first.id);
			};
			const item = (row) => h("button", {
				key: row.id,
				type: "button",
				className: "qst-nav-item",
				"aria-current": row.id === active?.id ? "true" : void 0,
				"data-modal-autofocus": row.id === active?.id ? "" : void 0,
				onFocus: (event) => event.currentTarget.scrollIntoView?.({ block: "nearest", inline: "nearest" }),
				onClick: () => onSelect(row.id)
			}, h("span", { className: "qst-nav-icon", "aria-hidden": "true" }, renderSlot("settings.section.icon", { size: 16, active: row.id === active?.id }, { only: row.id, fallback: navIcon(row.id) })), h("span", { className: "qst-nav-label" }, row.label), row.badge ? h(ui.Tag, { size: "sm", tone: row.badge.tone, className: "qst-nav-badge" }, row.badge.text) : null);
			// 拖窗口：Mac 的 WKWebView 不认 -webkit-app-region，外壳的 immersiveJS 按 [data-window-drag] 行自己发拖动；
			// 本页挂在 #root 外面，根节点带 data-window-drag-page 才算数。左栏顶部和右边大标题那一条能拖，按钮、搜索框不拖。
			const page = h("div", { className: "qst-overlay", role: "presentation", "data-window-drag-page": "" }, h("div", {
				ref: panel,
				tabIndex: -1,
				"data-shortcut-modal": "settings",
				className: "qst-panel",
				role: "dialog",
				"aria-modal": "true",
				"aria-labelledby": titleId
			}, h("div", { className: "qst-side" }, h("div", { className: "qst-head", "data-window-drag": "" },
				// 面板的无障碍名称：settings.header 的字（「设置」），看不见。
				h("span", { id: titleId, className: "qst-sr" }, renderSlot("settings.header", {})),
				h(ui.Button, { variant: "ghost", className: "qst-back", icon: ui.Icons?.ChevronLeft ? h(ui.Icons.ChevronLeft, {}) : void 0, onClick: onClose }, pageT("back")),
				h(ui.SearchInput, { ref: input, className: "qst-search", value: query, placeholder: pageT("search"), "aria-label": pageT("search"), onValueChange: setQuery, onKeyDown: enter }),
				none ? h("p", { className: "qst-none", role: "status" }, pageT("none")) : null
			), h("nav", { className: "qst-nav" }, shown.map((group) => h("div", { key: group.id, className: "qst-group", role: "group", "aria-label": pageT(`group.${group.id}`) },
				h("div", { className: "qst-group-title", "aria-hidden": "true" }, pageT(`group.${group.id}`)),
				group.rows.map(item)
			)))), h("div", { className: "qst-main", "data-qst-section": active?.id },
				h("div", { className: "qst-top", "data-window-drag": "" }, h("h1", { className: "qst-title" }, active?.label ?? ""), h("div", { className: "qst-actions" }, renderSlot("settings.action", {}))),
				h("div", { ref: body, className: "qst-body", "data-qst-section": active?.id }, active ? renderSlot("settings.section", { close: onClose, qiaoRenderItem: (id, slot) => renderSlot(ITEM_SLOTS.includes(slot) ? slot : "settings.general.item", {}, { only: id }) }, { only: active.id }) : null)
			)));
			return reactDom.createPortal(page, document.body);
		}
		//#endregion

		//#region 侧栏底部那一行 + 引导步骤
		const RECOVERY_CONFIRMATION_MS = 2e3;
		const CONNECTING_MIN_VISIBLE_MS = 800;
		/**
		 * 「重新连接中 / 连接异常 / 连接成功」：和 dsh 壳一样，重连中至少显示 800ms，连回来后「连接成功」留 2 秒。
		 * @returns ConnectionIndicator 的 state，没有要显示的时 undefined。
		 */
		function useConnectionIndicator(connectionState) {
			const [showRecovery, setShowRecovery] = react.useState(false);
			const [holdConnecting, setHoldConnecting] = react.useState(false);
			const previous = react.useRef(connectionState);
			const shownAt = react.useRef(void 0);
			react.useLayoutEffect(() => {
				const before = previous.current;
				previous.current = connectionState;
				if (connectionState !== "connected") {
					setShowRecovery(false);
					return;
				}
				if (before === "disconnected" || before === "connecting") setShowRecovery(true);
			}, [connectionState]);
			react.useLayoutEffect(() => {
				if (!showRecovery || holdConnecting) return;
				const timeout = setTimeout(() => setShowRecovery(false), RECOVERY_CONFIRMATION_MS);
				return () => clearTimeout(timeout);
			}, [showRecovery, holdConnecting]);
			react.useLayoutEffect(() => {
				if (connectionState === "connecting") {
					shownAt.current = Date.now();
					return;
				}
				const at = shownAt.current;
				if (at === void 0) return;
				shownAt.current = void 0;
				const remaining = CONNECTING_MIN_VISIBLE_MS - (Date.now() - at);
				if (remaining <= 0) return;
				setHoldConnecting(true);
				const timeout = setTimeout(() => setHoldConnecting(false), remaining);
				return () => {
					clearTimeout(timeout);
					setHoldConnecting(false);
				};
			}, [connectionState]);
			if (connectionState === "connecting" || holdConnecting) return "connecting";
			if (connectionState === "disconnected") return "disconnected";
			return showRecovery ? "recovered" : void 0;
		}
		/**
		 * 引导步骤挑哪一个：有人点名（openOnboarding）就是它；否则空白主会话时按顺序第一个还没做完的。
		 * @returns 步骤 `{ id, order }` 或 undefined。
		 */
		function pickOnboarding(steps, requested, active, completed) {
			if (requested !== void 0) return steps.find((step) => step.id === requested);
			return active ? steps.find((step) => !completed.has(step.id)) : void 0;
		}
		const NO_SESSIONS = () => false;
		/** 引导要「空白主会话」这个事实：主视图挂着的会话是空白的，或者还没有主会话。和 dsh 壳同一个判断。 */
		function blankMain(state) {
			const main = Object.values(state?.byId ?? {}).find((session) => (session.retainedBy?.mainView ?? 0) > 0);
			return state?.phase === "ready" && (main === void 0 || main.blank === true);
		}
		function createShellRoot(shell, sources) {
			return function SettingsShell(props) {
				const { wide, renderSlot, t, useSessions } = props;
				const { open, activeId } = react.useSyncExternalStore(shell.subscribe, shell.getSnapshot);
				const { actions } = shell;
				const rows = react.useSyncExternalStore(sources.sections.subscribe, sources.sections.getSnapshot);
				const steps = react.useSyncExternalStore(sources.onboarding.subscribe, sources.onboarding.getSnapshot);
				const catalog = react.useSyncExternalStore(sources.shortcuts.subscribe, sources.shortcuts.getSnapshot);
				const connectionState = react.useSyncExternalStore(sources.connection.subscribe, sources.connection.getSnapshot);
				const shortcut = Array.isArray(catalog) ? catalog.find((row) => row.id === "settings.open") : void 0;
				const onboardingActive = (typeof useSessions === "function" ? useSessions : NO_SESSIONS)(blankMain);
				const [requested, setRequested] = react.useState(void 0);
				const [completed, setCompleted] = react.useState(() => new Set());
				react.useEffect(() => {
					if (!onboardingActive) setCompleted(new Set());
				}, [onboardingActive]);
				const step = pickOnboarding(steps, requested, onboardingActive, completed);
				// 引导步骤占满窗口、把 #root 设成 inert；设置页挂在 #root 旁边，不在 inert 里，所以步骤出现时把设置关掉。
				const stepSeen = react.useRef(step);
				react.useEffect(() => {
					const appeared = stepSeen.current === void 0 && step !== void 0;
					stepSeen.current = step;
					if (appeared && open) actions.close();
				}, [step, open]);
				const complete = react.useCallback((id) => {
					setRequested(void 0);
					setCompleted((before) => before.has(id) ? before : new Set([...before, id]));
				}, []);
				const indicator = useConnectionIndicator(connectionState);
				const pageT = sources.pageT;
				const trigger = h("button", {
					type: "button",
					className: "qst-trigger",
					"aria-label": t("trigger"),
					"aria-keyshortcuts": shortcut?.aria,
					"aria-haspopup": "dialog",
					"aria-expanded": open,
					onClick: () => actions.open()
				}, renderSlot("settings.trigger", { wide }));
				return h(react.Fragment, null,
					// 类名带 `_triggerRow`：dsh-qiao-account 的账号按钮按这个后缀找这一行，看有没有连接提示和它挤在一起。
					h("div", { className: wide ? "qst_triggerRow" : "qst_triggerRow qst_railRow" },
						renderSlot("settings.launcher", {
							wide,
							settingsOpen: open,
							openSettings: (sectionId) => sectionId === void 0 ? actions.open() : actions.openSection(sectionId),
							...shortcut?.keys?.length ? { settingsShortcut: { keys: shortcut.keys, aria: shortcut.aria } } : {},
							openOnboarding: (id) => {
								actions.close();
								setRequested(id);
							}
						}, { fallback: trigger }),
						typeof prim.ConnectionIndicator === "function" ? h(prim.ConnectionIndicator, {
							state: wide ? indicator : void 0,
							disconnectedLabel: t("connection.error"),
							connectingLabel: t("connection.connecting"),
							recoveredLabel: t("connection.connected"),
							reconnectActionLabel: t("connection.reconnect"),
							restartActionLabel: t("connection.restart"),
							onReconnect: sources.reconnect
						}) : null
					),
					open ? h(SettingsPage, { rows, renderSlot, activeId, onSelect: actions.select, onClose: actions.close, pageT }) : null,
					step !== void 0 ? renderSlot("settings.onboarding", {
						stepId: step.id,
						explicit: requested !== void 0,
						complete: () => complete(step.id),
						openSection: actions.openSection
					}, { only: step.id }) : null
				);
			};
		}
		function TriggerContent({ wide, t }) {
			const Icon = prim.IconSettingsOutlineMedium;
			return h(react.Fragment, null, typeof Icon === "function" ? h(Icon, { size: wide ? 16 : 18 }) : null, wide ? h("span", { className: "qst-trigger-label" }, t("trigger")) : null);
		}
		function HeaderContent({ t }) {
			return t("title");
		}
		function CloseLabel({ t }) {
			return t("close");
		}
		/** 服务版本变了（Qiao 升级 dsh 后页面没刷新）：问要不要刷新。关掉 = 这一页留在旧版本、不再问。 */
		function HostReleasePrompt({ t, release, dismiss, reload }) {
			const change = react.useSyncExternalStore(release.subscribe, release.getSnapshot);
			if (change === void 0 || change === null) return null;
			const unknown = t("hostRelease.unknown");
			const ends = (from, to) => {
				const field = from?.version !== to?.version ? "version" : "commit";
				return `${from?.[field] ?? unknown} → ${to?.[field] ?? unknown}`;
			};
			return h(ui.Dialog, {
				open: true,
				title: t("hostRelease.title"),
				onClose: dismiss,
				footer: h(react.Fragment, null, h(ui.Button, { variant: "secondary", onClick: dismiss }, t("hostRelease.later")), h(ui.Button, { variant: "primary", onClick: reload }, t("hostRelease.reload")))
			}, h("p", null, t("hostRelease.description")), h("p", null, `${t("hostRelease.service")}：${ends(change.previous, change.host)}`), h("p", null, `${t("hostRelease.page")}：${ends(change.page, change.host)}`));
		}
		//#endregion

		//#region 样式
		/**
		 * 卡片里的行：卡片框是 qiao-ui 的 SettingsGroup，Qiao 自己的行是 SettingsRow（.qu-row）；dsh 登记方画的行拿不到组件，
		 * 用 ui.skin.css 套 SettingsRow 那一份规则（行、文字块、标题、说明、右侧控件、行间线），下拉按钮套 Select 的 sm 按钮。
		 * 不认 dsh 的哈希类名，只认结构：每行外面是本插件的 [data-qst-item=<行 id>]，里面是 dsh 的插槽锚点 [data-slot] 和每项一层 [data-slot-item]，
		 * 再里面是登记方画的行——第一个孩子是文字块（标题、说明），最后一个是控件。dsh 的明暗、字号两格不画（外观页是本插件
		 * 自己的行，见 REPLACED_ITEMS）。scripts/dsh-compat 的锚点守着这些结构。行里另带的一块（[data-qst-extra]，如主题色
		 * 卡片）不当行。下面 DSH_RESET 只清掉 dsh 行自带、qiao-ui 那份规则不写的排版（底线、文字块右侧 48px 留白和行距）。
		 *
		 * 每行左边的图标（ROW_ICONS，按行 id 配，dsh 的行和 Qiao 的行都走这张表，登记方不用传）：行的 ::before 套 qiao-ui
		 * 设置行的图标（settings-row-icon，没有底），形状用 dom.iconMask 画成 mask。是伪元素，不往 Item 里加节点
		 * （Item 判空行看的是第一个孩子）。行在卡片里时不要自己再传 icon。
		 */
		const ITEM = "[data-qst-item]";
		const NOT_EXTRA = ":not([data-qst-extra])";
		/** 插槽锚点 [data-slot] 下 dsh 0.3.0 给每一项包的一层（display:contents），登记方画的行在它里面。 */
		const CELL = `${ITEM}>[data-slot]>[data-slot-item]`;
		/** 一般的 dsh 行：插槽锚点下的每个孩子（Qiao 自己的 .qu-row、行里另带的一块另算）。 */
		const DSH_ROW = `${CELL}>:not(.qu-row)${NOT_EXTRA}`;
		/** Qiao 插件画的行（SettingsRow）。 */
		const QIAO_ROW = `${CELL}>.qu-row`;
		const SELECT = `${ITEM} button[aria-haspopup="menu"]:not(.qu-btn)`;
		/**
		 * 行 id → 左边的图标（qiao-ui Icons 的名字）。覆盖 ITEM_PAGES 里各页的行；不在表里的（dsh 以后新加的、别的插件的）用
		 * ICON_FALLBACK。一格里画了几行的，后面几行按 ROW_SUB_ICONS 另配（第 2、3… 行）。
		 */
		const ROW_ICONS = {
			"qiao-autostart": "Power",
			language: "Globe",
			"link-opening": "Link",
			"performance-usage": "Gauge",
			"qiao-theme-mode": "Contrast",
			"qiao-font-size": "Type",
			"qiao-ui-zoom": "ZoomIn",
			"qiao-backdrop": "Layers",
			"qiao-app-icon": "Grid",
			"qiao-fonts": "Type",
			"composer-enter": "Enter",
			"qiao-transcript-view": "Layers",
			"developer-tools": "Code",
			"qiao-suggest": "Sparkle",
			"qiao-kb-save-nudge": "Library",
			"qiao-heatmap": "Grid",
			"new-file-preview": "Doc",
			"action-cards": "Sparkle",
			"qiao-quick-model": "Bot",
			shortcuts: "Keyboard",
			permission: "Shield",
			"qiao-improve": "Heart"
		};
		const ICON_FALLBACK = "Settings";
		/**
		 * 一格多行：dsh 工作步骤展示（展示方式、收起时机、收起后显示的回复），帮助改善（开关、已记录的数据），
		 * 字体（正文字体、代码字体、代码字号、终端字体、终端字号）。
		 */
		const ROW_SUB_ICONS = {
			"qiao-transcript-view": ["Clock", "Chat"],
			"qiao-improve": ["Database"],
			"qiao-fonts": ["Code", "Code", "Terminal", "Terminal"]
		};
		function iconVar(name) {
			const mask = typeof ui.dom?.iconMask === "function" ? ui.dom.iconMask(name) : "";
			return mask ? `--qst-icon:${mask}` : "";
		}
		function iconsCss() {
			let out = `${ITEM}{${iconVar(ICON_FALLBACK)}}`;
			for (const [id, name] of Object.entries(ROW_ICONS)) out += `${ITEM}[data-qst-item="${id}"]{${iconVar(name)}}`;
			for (const [id, names] of Object.entries(ROW_SUB_ICONS)) names.forEach((name, i) => {
				out += `${ITEM}[data-qst-item="${id}"]>[data-slot]>[data-slot-item]>:nth-child(${i + 2}){${iconVar(name)}}`;
			});
			return out;
		}
		/** 一行的整套外观。opts.text：false 时行没有文字块（Qiao 的 .qu-row 自己带着，不再套）。 */
		function rowSkin(row, { text = true } = {}) {
			const skin = ui.skin.css;
			const out = skin("settings-row", row) +
				// 图标：::before 套 qiao-ui 设置行图标那一格（muted 色、不缩），形状用 mask 画（和 .qu-row-icon 一样占 18，图标 16）
				skin("settings-row-icon", `${row}::before`) +
				`${row}::before{content:"";width:18px;height:18px;background-color:currentColor;` +
				"-webkit-mask:var(--qst-icon) center/16px 16px no-repeat;mask:var(--qst-icon) center/16px 16px no-repeat}" +
				// 有说明的行（文字块有第二个孩子）：图标对着标题那一行，和 SettingsRow 的 .qu-row-icon 同一条规则
				skin("settings-row-icon", `${row}:has(>:first-child>:nth-child(2))::before`, { base: false, withDesc: true });
			if (!text) return out;
			return out +
				skin("settings-row-text", `${row}>:first-child`) +
				skin("settings-row-title", `${row}>:first-child>:first-child`) +
				skin("settings-row-desc", `${row}>:first-child>:nth-child(2)`) +
				skin("settings-row-control", `${row}>:last-child:not(:first-child)`);
		}
		const DSH_RESET = `${DSH_ROW}{flex-direction:row;border-bottom:0}` +
			`${DSH_ROW}>:first-child{display:block;padding-right:0}` +
			`${DSH_ROW}>:first-child>*{line-height:inherit;margin:0}` +
			// Qiao 的 plain 行（给 dsh 列表用的变体）在卡片里也是普通行：底线去掉，行间线照卡片的来
			`${QIAO_ROW}[data-plain]{border-bottom:0}`;
		/**
		 * 「Agent 预设」页（dsh ui-agent-preset 画的分区）排成和别的设置页一样：小节标题（SectionTitle）下面一张卡，
		 * 一个模式一行（SettingsRow 的样子）。行左边是单选点（选中 = 新任务默认，点整行的文字部分设为默认，dsh 原样），
		 * 名字 + 标签（「新任务默认」primary，其余 sm Tag；dsh-qiao-brand 的「适合高级用户」同样），下面一句说明；
		 * 右边是「模式说明 / 如何使用」ghost 按钮和查看图标按钮。英文 id 不显示。「让 Agent 帮我创建预设模式」是 secondary 按钮。
		 * 只在设置页这个分区里（.qst-body[data-qst-section=agent-presets]），模式菜单等别处不动。认的是结构和 dsh 的
		 * data-agent-preset-id、aria-pressed（compat 锚点守着）；dsh-qiao-brand 复制到「内置」的只读模式卡片结构一样，一起套上，
		 * 它藏起来的原卡（data-qiao-moved）不算「上面还有行」。
		 */
		const PRESETS = '.qst-body[data-qst-section="agent-presets"]>[data-slot]>section';
		const PRESETS_GROUP_HEAD = `${PRESETS}>section>h3`;
		const PRESET_LIST = `${PRESETS}>section>ul`;
		const PRESET_CARD = `${PRESETS} li[data-agent-preset-id]`;
		const PRESET_CARD_ON = `${PRESET_CARD}:has(>button[aria-pressed="true"])`;
		const PRESET_MAIN = `${PRESET_CARD}>button`;
		const PRESET_HEAD = `${PRESET_MAIN}>span:first-child`;
		const PRESET_NAME = `${PRESET_HEAD}>span:first-child>span:first-child`;
		const PRESET_FOOT = `${PRESET_CARD}>div`;
		/** 名称后面的标签：名称那一组的最后一个（前面是名称）。 */
		const presetTag = (card) => `${card}>button>span:first-child>span:first-child>span:last-child:not(:first-child)`;
		const PRESETS_CSS =
			ui.skin.css("settings-row", PRESET_CARD) +
			ui.skin.css("settings-row", `${PRESET_CARD}:not([data-qiao-moved])~li[data-agent-preset-id]`, { base: false, divider: true }) +
			ui.skin.css("settings-row-text", PRESET_MAIN) +
			ui.skin.css("settings-row-title", PRESET_NAME) +
			ui.skin.css("settings-row-desc", `${PRESET_MAIN}>span:nth-child(2)`) +
			ui.skin.css("settings-row-control", PRESET_FOOT) +
			ui.skin.css("tag", presetTag(PRESET_CARD), { size: "sm" }) +
			ui.skin.css("tag", presetTag(PRESET_CARD_ON), { base: false, tone: "primary" }) +
			ui.skin.css("tag", `${PRESET_CARD} [data-qiao-tag]::after`, { size: "sm" }) +
			ui.skin.css("button", `${PRESET_FOOT}>div>button`, { variant: "ghost", size: "sm" }) +
			ui.skin.css("button", `${PRESET_FOOT}>button`, { variant: "ghost", size: "sm", iconOnly: true }) +
			ui.skin.css("button", `${PRESETS}>section>button`, { variant: "secondary" }) +
			// 清 dsh 自带的排版：分区最宽 720、小节间距、大写小标题、两列卡片网格、卡片框、卡片里的上下两块、等宽 id
			`${PRESETS}{max-width:none;gap:16px}` +
			`${PRESETS}>section{gap:8px}` +
			`${PRESETS}>section+section{margin-top:8px}` +
			// 列表 = SettingsGroup 的卡（skin settings-box，和 .qu-settings-box 同一份规则）。不改 display：brand 靠 display:none 收起空列表。
			ui.skin.css("settings-box", PRESET_LIST) +
			`${PRESET_LIST}{grid-template-columns:minmax(0,1fr);gap:0}` +
			// 卡片框去掉（行间线由上面的 divider 给，比这条重）；坏掉的预设靠「已损坏」徽标提示
			`${PRESET_CARD}{flex-direction:row;border:0;border-radius:0;background:transparent;transition:background var(--qu-dur-fast)}` +
			`${PRESET_CARD}:hover:not(:has(>button[aria-pressed="true"])){background:var(--qu-hover)}` +
			// 文字部分（dsh 的主按钮，点它设为默认）：左边单选点（对着名字那一行，偏移和行图标一样用 --qu-row-title-lh 算），右边名字 + 标签 / 说明两行
			`${PRESET_MAIN}{align-self:stretch;display:grid;grid-template-columns:16px minmax(0,1fr);column-gap:12px;row-gap:1px;align-content:center;padding:0;border-radius:0}` +
			`${PRESET_MAIN}>*{grid-column:2}` +
			`${PRESET_MAIN}::after{content:"";grid-column:1;grid-row:1;align-self:start;margin-top:calc((var(--qu-row-title-lh) - 16px) / 2);box-sizing:border-box;width:16px;height:16px;border-radius:50%;border:1px solid var(--qu-control-border);background:var(--qu-surface);transition:background var(--qu-dur-fast),border-color var(--qu-dur-fast)}` +
			`${PRESET_MAIN}[aria-pressed="true"]::after{border-color:var(--qu-primary);background:var(--qu-primary);box-shadow:inset 0 0 0 3.5px var(--qu-surface)}` +
			`${PRESET_HEAD}{align-items:center;gap:8px}` +
			`${PRESET_HEAD}>span:first-child{gap:6px}` +
			`${PRESET_HEAD}>code{display:none}` +
			`${PRESET_NAME}{font-weight:inherit;line-height:20px}` +
			`${PRESET_MAIN}>span:nth-child(2){margin:0;line-height:round(nearest, 1.5em, 1px);-webkit-line-clamp:2}` +
			`${presetTag(PRESET_CARD)}{border:0}` +
			// 「内置 / 自定义」标签不显示（小节标题已经说了）；只留默认那行的「新任务默认」
			`${PRESET_MAIN}:not([aria-pressed="true"])>span:first-child>span:first-child>span:last-child:not(:first-child){display:none}` +
			`${PRESET_FOOT}{flex-wrap:nowrap;gap:2px;padding:0;border-top:0}` +
			`${PRESET_FOOT}>div{gap:2px;margin-right:0}` +
			`${PRESETS}>section>button{width:auto;align-self:flex-start}` +
			// 窄屏：右边的按钮另起一行，和文字左对齐（让出单选点那一格）
			`@media (max-width:767px){${PRESET_CARD}{flex-wrap:wrap;row-gap:4px}${PRESET_FOOT}{flex:1 1 100%;justify-content:flex-start;margin-left:22px}}`;
		const ROWS_CSS = iconsCss() +
			// 行间线：上面还有（没藏起来的）行的那一行顶上一条，和 SettingsGroup 里 .qu-row + .qu-row 同一条规则。
			ui.skin.css("settings-row", `${ITEM}:not([hidden])~${ITEM}:not([hidden])`, { base: false, divider: true }) +
			rowSkin(DSH_ROW) +
			ui.skin.css("settings-row", `${DSH_ROW}+${NOT_EXTRA}`, { base: false, divider: true }) +
			// Qiao 的行：样子是组件自己的，这里只加图标；plain 变体按普通行排
			rowSkin(QIAO_ROW, { text: false }) +
			ui.skin.css("settings-row", `${QIAO_ROW}[data-plain]`) +
			ui.skin.css("settings-row", `${QIAO_ROW}+${NOT_EXTRA}`, { base: false, divider: true }) +
			// 行里 dsh 的下拉（语言、默认权限、回车发送、工作步骤、链接打开方式……）：qiao-ui Select 的按钮（sm）和箭头。
			ui.skin.css("select-trigger", SELECT, { size: "sm" }) +
			ui.skin.css("select-chev", `${SELECT}>svg`) +
			ui.skin.css("select-chev", `${SELECT}[aria-expanded="true"]>svg`, { base: false, open: true }) +
			// 清 dsh 自带排版的几条放最后：和上面同样重的选择器时以这里为准（数字框的宽度）。
			DSH_RESET;
		const CSS =
			// 侧栏底部那一行，和 dsh 壳的 triggerRow 一样排。
			".qst_triggerRow{position:relative;flex:none;display:flex;align-items:center;gap:8px;width:100%;margin:4px 0}" +
			".qst_triggerRow.qst_railRow{width:36px;margin:8px 0 10px}" +
			".qst-trigger{flex:1;min-width:0;display:flex;align-items:center;gap:8px;height:42px;margin:0;padding:0 10px;box-sizing:border-box;border:0;border-radius:var(--qu-r-md);background:transparent;color:var(--qu-fg);font:inherit;font-size:14px;cursor:pointer;overflow:hidden}" +
			".qst-trigger:hover{background:var(--qu-hover)}" +
			".qst_railRow .qst-trigger{flex:none;width:36px;height:36px;padding:0;justify-content:center}" +
			".qst-trigger-label{overflow:hidden;white-space:nowrap}" +
			// 整页：铺满窗口（Windows 从自绘标题栏下面开始），左栏和主界面侧栏同宽同底色，右边一张浮起的卡片。
			".qst-overlay{position:fixed;inset:var(--dsh-frame-chrome-top,0px) 0 0;z-index:1000}" +
			".qst-panel{--qst-side:var(--dsw-specific-sidebar-fill);box-sizing:border-box;width:100%;height:100%;display:grid;grid-template-columns:264px minmax(0,1fr);grid-template-rows:minmax(0,1fr);padding:6px 6px 6px 0;background:var(--qst-side);color:var(--qu-fg);outline:none}" +
			// Mac：左栏透出窗口的毛玻璃，底下的应用藏起来（opacity，不用 visibility：「项目」等自己写了 visibility:visible）。
			":root[data-platform=darwin] .qst-panel{--qst-side:var(--dsw-specific-sidebar-tint)}" +
			":root[data-platform=darwin][data-qiao-settings-page] #root{opacity:0}" +
			":root[data-windows-titlebar] .qst-panel{--qst-side:var(--qiao-win-side-solid,var(--dsw-specific-sidebar-fill));padding-top:0}" +
			".qst-side{display:flex;flex-direction:column;min-width:0;min-height:0}" +
			".qst-head{display:flex;flex-direction:column;align-items:stretch;gap:8px;padding:14px 12px 6px}" +
			":root[data-platform=darwin] .qst-head{padding-top:var(--dsh-frame-top-clearance,42px);-webkit-app-region:drag}" +
			":root[data-platform=darwin] .qst-head :is(button,input){-webkit-app-region:no-drag}" +
			".qst-back{align-self:flex-start}.qst-back.qu-btn{padding:0 10px;font-size:14px}" +
			".qst-none{margin:4px 4px 0;color:var(--qu-muted);font-size:var(--qu-fs-sm)}" +
			".qst-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}" +
			".qst-nav{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:14px;padding:6px 12px 12px}" +
			".qst-group{display:flex;flex-direction:column;gap:2px}" +
			".qst-group-title{padding:2px 10px 4px;font-size:var(--qu-fs-xs,12px);font-weight:var(--qu-fw-medium);color:var(--qu-subtle)}" +
			".qst-nav-item{display:flex;align-items:center;gap:8px;height:34px;margin:0;padding:0 10px;box-sizing:border-box;border:0;border-radius:var(--qu-r-md);background:transparent;color:var(--qu-fg);font:inherit;font-size:14px;text-align:left;cursor:pointer}" +
			".qst-nav-item:hover{background:var(--qu-hover)}" +
			".qst-nav-item[aria-current=true]{background:var(--dsw-specific-sidebar-nav-item-active,var(--qu-selected))}" +
			".qst-nav-item:focus-visible{outline:2px solid var(--qu-primary);outline-offset:-2px}" +
			".qst-nav-icon{display:flex;flex:none;color:var(--qu-muted)}" +
			".qst-nav-icon svg{width:16px;height:16px}" +
			".qst-nav-label{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}" +
			".qst-nav-badge{flex:none}" +
			".qst-main{display:flex;flex-direction:column;min-width:0;min-height:0;border-radius:var(--qiao-panel-radius,12px);background:var(--dsw-alias-bg-base);box-shadow:var(--qiao-card-edge,0 0 0 1px var(--qu-border))}" +
			// 大标题和内容同一条左边线，内容最宽 880、居中。
			".qst-top{display:flex;align-items:center;gap:12px;padding:36px max(40px,calc((100% - 880px) / 2)) 12px}" +
			":root[data-platform=darwin] .qst-top{-webkit-app-region:drag}" +
			":root[data-platform=darwin] .qst-top :is(button,a,input){-webkit-app-region:no-drag}" +
			".qst-title{flex:1;min-width:0;margin:0;font-size:22px;line-height:30px;font-weight:var(--qu-fw-semibold);color:var(--qu-fg)}" +
			// 「关于 Qiao」页自己有标志 + 名字的页头，不再要大标题：只给读屏留着（顶部那条照样能拖窗口）。
			".qst-main[data-qst-section=\"qiao-about\"] .qst-title{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}" +
			".qst-actions{display:flex;align-items:center;gap:8px}" +
			".qst-body{flex:1;min-height:0;overflow-y:auto;padding:8px max(40px,calc((100% - 880px) / 2)) 40px}" +
			// 卡片行：卡片的框是 qiao-ui 的 SettingsGroup；每行左右留 16，行之间一条细线（藏起来的行不算）。
			// 行本身是登记方画的（dsh 的行自带上下留白和底线），只把底线换成 qiao-ui 的颜色、最后一条去掉。
			".qst-items{display:flex;flex-direction:column;gap:16px}" +
			// 小节标题：外观页「界面样式」「字体」是 SettingsGroup strong（qiao-ui SectionTitle）；Agent 预设页 dsh 画的
			// 「内置」「自定义」套同一份（section-title），清掉 dsh 的大写字距和小字号
			ui.skin.css("section-title", PRESETS_GROUP_HEAD) +
			`${PRESETS_GROUP_HEAD}{letter-spacing:normal;text-transform:none}` +
			// 分区自带的、和页面大标题同名的标题（见 markDuplicateTitle）
			"[data-qst-dup-title]{display:none}" +
			PRESETS_CSS +
			APP_ICON_CSS +
			// 行下面另带的一块（主题色卡片）：和行的文字左对齐（行左留白 16 + 图标 18 + 间距 12）
			".qst-extra{padding:0 16px 16px 46px}" +
			// 快捷键页：搜索框和行文字左对齐（这页的行没有图标）；按键一个个 Kbd，右边修改 / 移除 / 恢复默认的小图标按钮。
			".qst-extra.qst-shortcut-search{padding-left:16px}" +
			".qst-keys{display:inline-flex;align-items:center;gap:4px}" +
			".qst-shortcut-control,.qst-recorder{display:inline-flex;align-items:center;gap:6px}" +
			".qst-unbound{color:var(--qu-muted);font-size:var(--qu-fs-sm)}" +
			".qst-record{min-width:120px}" +
			// 正在等按键：焦点在按钮上就描一圈（鼠标点进来的没有 :focus-visible，看不出在不在录）
			".qst-record:focus{outline:2px solid var(--qu-primary);outline-offset:1px}" +
			".qst-none-row{margin:0;color:var(--qu-muted);font-size:var(--qu-fs-sm);text-align:center}" +
			".qst-font-input{width:200px;max-width:42vw}" +
			// 窄屏（手机 390 宽）：行的文字块至少留 7 个字宽，右边的下拉 / 输入框收窄（字多了省略），标题不被挤成一字一行
			"@media (max-width:767px){.qst-extra{padding-left:16px}" +
			"[data-qst-item]>[data-slot]>[data-slot-item]>*>:first-child{min-width:7em}" +
			"[data-qst-item] .qu-select{min-width:0;max-width:44vw}}" +
			ROWS_CSS +
			// 窄窗口（手机、缩到 768 以下的窗口）：一列。顶上返回 + 搜索，菜单横排可滑，分组标题不显示。
			"@media (max-width:767px){" +
			".qst-panel{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr);padding:0}" +
			".qst-head{flex-direction:row;flex-wrap:wrap;align-items:center;padding:10px 12px 4px}" +
			".qst-back{align-self:center}" +
			".qst-search{flex:1;min-width:140px}" +
			".qst-none{flex-basis:100%}" +
			".qst-nav{flex:none;flex-direction:row;overflow-x:auto;overflow-y:hidden;gap:4px;padding:4px 12px 8px;scrollbar-width:none}" +
			".qst-nav::-webkit-scrollbar{display:none}" +
			".qst-group{flex-direction:row;gap:4px}" +
			".qst-group-title{display:none}" +
			".qst-nav-item{flex:none}" +
			".qst-main{border-radius:0;box-shadow:none}" +
			".qst-top{padding:12px 16px 8px}" +
			".qst-title{font-size:18px;line-height:26px}" +
			".qst-body{padding:0 16px 24px}" +
			"}";
		function installCss() {
			// 已有就只换内容：开发版热替换插件时，新版的样式要盖掉旧的。
			let tag = document.querySelector("style[data-plugin-css='dsh-qiao-settings']");
			if (tag === null) {
				tag = document.createElement("style");
				tag.dataset.plugin = "dsh-qiao-settings";
				tag.dataset.pluginCss = "dsh-qiao-settings";
				document.head.appendChild(tag);
			}
			tag.textContent = CSS;
		}
		//#endregion

		/** 和 dsh 壳同一组服务；cordis 读没在这里声明的服务会直接抛错。 */
		/**
		 * 调试菜单（只在开发版，dsh-qiao-devmenu 往页面里写了 __qiaoDebug 时）：「全局 → 网络」里的「重新连接中」「连接异常」
		 * 只改侧栏底部那一行读到的连接状态，dsh 的连接本身不动；还原时放回真的。发布版原样回 dsh 的 state，什么都不登记。
		 * @returns { source, register() => 撤下的函数 }
		 */
		function debugConnection(real, api = globalThis.__qiaoDebug) {
			if (!api || typeof api.register !== "function") return { source: real, register: () => () => {} };
			let fake;
			const listeners = new Set();
			const notify = () => {
				for (const listener of [...listeners]) listener();
			};
			const source = {
				getSnapshot: () => fake ?? real.getSnapshot(),
				subscribe(listener) {
					listeners.add(listener);
					const off = real.subscribe(listener);
					return () => {
						listeners.delete(listener);
						off();
					};
				}
			};
			const KEY = "network.link";
			const item = (label, state) => {
				const key = `${KEY}.${state}`;
				const on = api.has(key);
				return { label: `${on ? "✓ " : ""}${label}`, run: () => {
					api.restore(KEY);
					if (on) return;
					fake = state;
					notify();
					api.remember(key, () => {
						fake = void 0;
						notify();
					});
				} };
			};
			return { source, register: () => api.register("global.network", () => [item("和本机服务断开，重新连接中", "connecting"), item("和本机服务连接异常", "disconnected")]) };
		}
		const inject = ["slots", "locale", "connection", "configForms", "shortcuts", "modules", "remoteAccess"];
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-settings: dictionaries");
			ctx.effect(() => ctx.locale.register(PAGE_NS, PAGE_DICTS), "qiao-settings: page dictionaries");
			installCss();
			applyStoredPalette();
			const t = ctx.locale.bind(NS);
			const pageT = ctx.locale.bind(PAGE_NS);
			const connection = ctx.get("connection");
			const items = itemsSource(ctx);
			const link = debugConnection(connection?.state ?? { getSnapshot: () => void 0, subscribe: () => () => {} });
			ctx.effect(() => link.register(), "qiao-settings: debug menu");
			const sources = {
				sections: ledgerSource(ctx, "settings.section", true),
				onboarding: ledgerSource(ctx, "settings.onboarding", false),
				shortcuts: ctx.shortcuts.catalog,
				connection: link.source,
				reconnect: () => connection?.reconnect?.(),
				pageT
			};
			// 设置壳读的是本机 dsh 的设置描述，跟着它的访问权限走（与 dsh 壳同一道门）。
			ctx.remoteAccess.whenAccess("settings/describe", () => ctx.slots.inject("sidebar.settings", () => {
				const { handle, instance } = createShellStore();
				const disposeCommand = ctx.shortcuts.register({
					id: "settings.open",
					label: () => t("shortcut.open"),
					aliases: ["settings", "preferences"],
					defaults: SHORTCUT_DEFAULTS,
					regions: ["page", "editable", "terminal"],
					modals: ["settings"],
					resolve: ({ modal }) => resolveShortcut(modal, instance)
				});
				const disposeSlot = ctx.slots.register({
					name: "sidebar.settings",
					locale: NS,
					store: handle,
					children: SHELL_CHILDREN
				}, createShellRoot(instance, sources));
				return () => {
					disposeCommand();
					disposeSlot();
				};
			}));
			ctx.slots.inject("settings.trigger", () => ctx.slots.register({ name: "settings.trigger", locale: NS }, TriggerContent));
			ctx.slots.inject("settings.header", () => ctx.slots.register({ name: "settings.header", locale: NS }, HeaderContent));
			ctx.slots.inject("settings.close", () => ctx.slots.register({ name: "settings.close", locale: NS }, CloseLabel));
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "general",
				order: 0,
				label: () => t("general.nav"),
				locale: NS
			}, itemsPage(items, "general")));
			// 「通用」后面、Agent 预设（20）前面。
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "qiao-appearance",
				order: 1,
				label: () => pageT("appearance.nav"),
				locale: PAGE_NS
			}, itemsPage(items, "appearance", pageT)));
			// 从「通用」拆出来的三页，排在外观后面、Agent 预设（20）前面。
			for (const [id, pick, order] of [["qiao-chat", "chat", 2], ["qiao-privacy", "privacy", 4]]) ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id,
				order,
				label: () => pageT(`${pick}.nav`),
				locale: PAGE_NS
			}, itemsPage(items, pick)));
			// 快捷键页：本插件自己画整页（读写走 dsh 的 shortcuts 服务，报错文案用 dsh 的 shortcuts 词典）。
			const shortcutT = ctx.locale.bind("shortcuts");
			const shortcutSvc = ctx.shortcuts;
			ctx.effect(() => watchShortcuts(shortcutSvc.config, { failed: () => ui.toast(shortcutT("write-failed"), { tone: "danger" }) }), "qiao-settings: keep shortcuts");
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "qiao-shortcuts",
				order: 3,
				label: () => pageT("shortcuts.nav"),
				locale: PAGE_NS
			}, () => h(ShortcutsPage, { svc: shortcutSvc, st: shortcutT, pageT })));
			// 外观页的行：只在 dsh 的 theme 服务在时登记（ui-theme 那一行停了就没有，别让整个设置壳等它）。
			ctx.inject(["theme"], (scope) => {
				const theme = scope.theme;
				const source = themeSource(scope, theme);
				for (const [id, order, Row] of [["qiao-theme-mode", 10, ThemeModeRow], ["qiao-font-size", 11, FontSizeRow], ["qiao-fonts", 12, FontsRows]]) {
					scope.slots.inject("settings.general.item", () => scope.slots.register({
						name: "settings.general.item",
						id,
						order,
						locale: PAGE_NS
					}, () => h(Row, { t: pageT, source, theme })));
				}
			});
			ctx.slots.inject("settings.general.item", () => ctx.slots.register({
				name: "settings.general.item",
				id: "developer-tools",
				order: 15,
				locale: NS
			}, () => h(DeveloperToolsRow, { t, preference: ctx.configForms.developerTools })));
			// 对话 → 工作步骤展示（四档，「详细」是巧自己的，代替 dsh 的 transcript-view）；后台看着档位和开关，写 <html data-qiao-open-running>。
			const chatForm = ctx.configForms.get?.("ui-chat");
			ctx.slots.inject("settings.general.item", () => ctx.slots.register({
				name: "settings.general.item",
				id: "qiao-transcript-view",
				order: 12,
				locale: PAGE_NS
			}, () => h(TranscriptViewRows, { t: pageT, form: chatForm ?? NO_FORM })));
			ctx.effect(() => watchTranscript(chatForm), "qiao-settings: work steps");
			// 外观 → 应用图标：只在桌面外壳里登记（别处不留一张空卡片）；后台跟着主题模式、配色把图标告诉外壳。
			if (hasAppIconShell()) {
				ctx.slots.inject("settings.general.item", () => ctx.slots.register({
					name: "settings.general.item",
					id: "qiao-app-icon",
					order: 13,
					locale: PAGE_NS
				}, () => h(AppIconRow, { t: pageT })));
				ctx.effect(() => watchAppIcon(), "qiao-settings: app icon");
			}
			const entries = ctx.modules.entries;
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "host-release-change",
				locale: NS
			}, () => h(HostReleasePrompt, {
				t,
				release: entries.releaseChange,
				dismiss: () => entries.dismissRelease(),
				reload: () => globalThis.location.reload()
			})));
		}
		/** ⌘,（网页里 ⌘⌥,）：和 dsh 壳的默认键一样。 */
		const SHORTCUT_DEFAULTS = {
			"desktop:macos": { code: "Comma", modifiers: ["primary"] },
			"desktop:windows": { code: "Comma", modifiers: ["primary"] },
			"desktop:linux": { code: "Comma", modifiers: ["primary"] },
			"web:macos": { code: "Comma", modifiers: ["primary", "alt"] },
			"web:windows": { code: "Comma", modifiers: ["primary", "alt"] }
		};
		/** 设置开着时再按一次关掉（关最上面那层），别的弹窗开着时不响应，否则打开。 */
		function resolveShortcut(modal, instance, doc = globalThis.document) {
			if (modal !== null && modal !== void 0 && modal !== "settings") return { status: "blocked", reason: "modal" };
			return { status: "handled", run: () => {
				if (modal === "settings") {
					if (typeof prim.closeTopModal === "function") prim.closeTopModal(doc);
					else instance.actions.close();
				} else instance.actions.open();
			} };
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.__test = {
			debugConnection,
			shortcutSections,
			shortcutGroupOf,
			customizedCount,
			shortcutFailure,
			ShortcutsPage,
			ShortcutRecorder,
			QuickKeyRecorder,
			watchShortcuts,
			quickKeyOf,
			quickOptionChar,
			quickKeyCaps,
			quickConflict,
			quickMatches,
			saveQuickKey,
			QuickKeyRow,
			QUICK_ROW,
			SHELL_CHILDREN,
			SHELL_STORE_DEF,
			miniStore,
			createShellStore,
			GROUPS,
			groupSections,
			SECTION_WORDS,
			settingsMatch,
			filterSections,
			firstShown,
			APPEARANCE_ITEMS,
			ITEM_PAGES,
			REPLACED_ITEMS,
			TRANSCRIPT_CHOICES,
			OPEN_RUNNING_ATTR,
			currentOpenRunning,
			setOpenRunning,
			resetOpenRunningState,
			transcriptMode,
			transcriptChoice,
			chooseTranscript,
			watchTranscript,
			TranscriptViewRows,
			APPEARANCE_GROUPS,
			appearanceGroups,
			THEME_MODES,
			FONT_SPECS,
			FONT_TIERS,
			fontSizeOptions,
			setThemeMode,
			setFontSize,
			setFontFamily,
			themeSource,
			FONT_ROWS,
			markDuplicateTitle,
			SettingsPage,
			ThemeModeRow,
			FontSizeRow,
			FontsRows,
			splitItems,
			resolveBadge,
			listEntries,
			pickOnboarding,
			blankMain,
			resolveShortcut,
			SHORTCUT_DEFAULTS,
			applyStoredPalette,
			choosePalette,
			savePaletteViaShell,
			resetPaletteState,
			currentPalette,
			DICTS,
			PAGE_DICTS,
			CSS,
			ROW_ICONS,
			ICON_FALLBACK,
			SETTINGS_PANEL,
			APP_ICON_TILE,
			APP_ICON_Q,
			APP_ICON_Q_TRANSFORM,
			APP_ICON_VIEWBOX,
			APP_ICON_CSS,
			shadeHex,
			paletteTint,
			appIconFaces,
			normalizeAppIcon,
			appIconMessage,
			hasAppIconShell,
			currentAppIcon,
			subscribeAppIcon,
			resetAppIconState,
			syncAppIcon,
			chooseAppIcon,
			watchAppIcon,
			AppIconRow,
			AppIconCards
		};
		return module.exports;
	}
});
