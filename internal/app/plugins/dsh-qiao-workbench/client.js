window.__ModuleLoader__.load({
	id: "dsh-qiao-workbench",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const react = require("react");
		const primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		const ui = require("dsh-qiao-ui");
		const h = react.createElement;
		const { useEffect, useRef, useState } = react;
		/**
		 * 工作台的网页半边（设计稿 knowledge-base docs/superpowers/specs/2026-12-10-qiao-workbench-design.md §3.3）。
		 *
		 * - 每种工作台在右侧栏注册一种标签（kind `workbench-<id>`），新建标签的引导里有它。
		 * - 标签参数 `{ folder }`：显示这个项目的编辑器（剪辑：OpenFilm Studio 的 iframe，地址问 node 半边要）。
		 *   没有 folder（从引导新开的）：先列这个会话的项目，选一个或新建。
		 * - workbench_open 的工具卡片：这次页面里看着它跑完的，就把右栏的工作台打开；翻历史看到的旧卡片只给个按钮。
		 *
		 * 标签参数里只放文件夹，不放 Studio 的地址：地址里带 key，不进 dsh 存的标签状态。
		 */
		//#region 文案
		const NS = "qiaoWorkbench";
		const DICTS = {
			zh: {
				"guide.description": "和 Agent 一起在{label}工作台里做",
				"pick.title": "{label}{unit}",
				"pick.new": "新建{unit}",
				"unit.default": "项目",
				"menu.switch": "切换{unit}…",
				"bar.new": "新建{unit}…",
				"bar.manage": "管理{unit}…",
				"new.title": "新建{unit}",
				"new.name": "名字",
				"new.create": "创建",
				"pick.empty": "还没有项目",
				"pick.emptyKind": "还没有{label}{unit}",
				"pick.inRoom": "在群「{name}」里",
				"pick.newKind": "新建{label}{unit}",
				"pick.failed": "读不到项目：{message}",
				"pick.count": "{n} 个",
				"proj.updated": "更新于 {when}",
				"proj.empty": "空{unit}",
				"proj.more": "更多",
				"proj.rename": "重命名",
				"proj.duplicate": "复制一份",
				"proj.reveal": "在访达中显示",
				"proj.revealWin": "在资源管理器中显示",
				"proj.trash": "删除",
				"proj.trashTitle": "删除「{name}」？",
				"proj.trashBody": "{unit}的文件夹会移到废纸篓。",
				"proj.trashBodyWin": "{unit}的文件夹会移到回收站。",
				"proj.failed": "没做成：{message}",
				"lang": "zh-CN",
				"store.title": "工作台",
				"store.install": "安装",
				"store.installing": "正在安装…",
				"store.retry": "重试",
				"store.failed": "没装上：{message}",
				"store.size": "约 {size}",
				"store.needsNewer": "要更新 Qiao 才能用",
				"store.installed": "v{version} · 占用 {size}",
				"store.preparing": "正在准备 {pct}",
				"store.renderLater": "渲染组件在后台下载 {pct}",
				"store.restart": "重启 Qiao 后用 v{version}",
				"store.dev": "开发目录 · v{version}",
				"store.user": "自己做的",
				"store.example": "Qiao 自带",
				"store.disabled": "已关闭",
				"store.empty": "还没有可以装的工作台",
				"store.offline": "拉不到工作台目录：{message}",
				"store.uninstall": "卸载",
				"store.uninstallTitle": "卸载「{label}」？",
				"store.uninstallBody": "工作台的程序会删掉，项目文件夹不动。",
				"store.version": "版本",
				"store.disk": "占用",
				"store.close": "关闭",
				"store.userNew": "自己做的 · 还没确认",
				"install.title": "安装「{label}」工作台",
				"install.enableBot": "给这个 Bot 打开「{label}」工作台",
				"install.yes": "安装",
				"install.enable": "打开",
				"install.no": "不用",
				"install.failed": "没装上：{message}",
				"install.done": "装好了「{label}」工作台",
				"install.declined": "没有安装「{label}」",
				"install.listed": "查看了能装的工作台",
				"install.waiting": "正在准备安装卡…",
				"suggest.install": "我可以用「{label}」工作台，{pitch}。要安装吗？（{size}）",
				"store.userChanged": "自己做的 · 改过了，要重新确认",
				"store.userBad": "自己做的 · 读不了：{message}",
				"store.userRestart": "自己做的 · 重启 Qiao 后生效",
				"store.trust": "信任",
				"store.trustTitle": "信任「{label}」？",
				"store.trustBody": "它会以你的身份在这台电脑上运行程序。",
				"open.loading": "正在打开{label}工作台…",
				"open.failed": "打不开：{message}",
				"open.retry": "重试",
				"edit.menu": "编辑这个工作台",
				"edit.menuOff": "编辑这个工作台",
				"edit.button": "编辑",
				"busy.text": "AI 正在处理…",
				"edit.notePlaceholder": "要怎么改？回车发送",
				"edit.noteSend": "发送",
				"edit.noteCancel": "取消",
				"edit.rename": "点一下改名字",
				"edit.editing": "编辑中",
				"edit.save": "完成",
				"edit.discard": "撤销改动",
				"edit.discardTitle": "撤销这次的改动？",
				"edit.discardBody": "「{label}」会换回点「编辑」之前的样子，这期间 AI 改的都不要了。项目里的数据不受影响。",
				"edit.failed": "没成功：{message}",
				"edit.refText": "要改的工作台：「{label}」（id {kind}），源文件在 {dir}。用 create-workbench 技能改，改完用 workbench_inspect 检查。",
				"edit.refTextBot": "要改的工作台：「{label}」（id {kind}）。先用 workbench_make（id {kind}，edit: true）拿到它的文件夹，再照 create-workbench 技能改，改完用 workbench_inspect 检查。",
				"edit.botAsk": "改一下工作台『{label}』：",
				"create.botAsk": "帮我做一个工作台：",
				"pick.more": "更多",
				"edit.pick": "选元素",
				"edit.picking": "点页面里的东西发给 AI，Esc 停",
				"edit.logs": "日志",
				"edit.exit": "退出",
				"edit.noLogs": "还没有日志",
				"edit.sendLogs": "发给 AI",
				"missing": "{unit}的文件夹不在了",
				"missing.close": "关闭",
				"bot.head": "工作台",
				"bot.side": "工作台",
				"bot.new": "打开或新建项目",
				"bot.noKinds": "这个 Bot 还没开工作台",
				"bot.closeTab": "关闭",
				"hub.title": "工作台",
				"beta": "测试版",
				"page.lead": "和 AI 一起用的",
				"page.tail": "记账、看板、清单，或者让 AI 做一个",
				"page.common": "常用",
				"page.search": "搜索工作台",
				"page.noResult": "没有找到",
				"page.all": "全部",
				"page.recent": "最近打开",
				"page.used": "常用工作台",
				"page.mine": "我的工作台",
				"page.installable": "可以装的",
				"page.new": "做一个新的",
				"page.turnOff": "关掉",
				"page.turnOn": "开启",
				"page.noCwd": "项目所在的文件夹打不开：{path}",
				"page.noWorkspace": "还没有项目：先在左边新建一个项目，再打开工作台",
				"page.failed": "没打开：{message}",
				"hub.description": "记账、待办这类小工具，也能让 Agent 做一个",
				"hub.descriptionEmpty": "让 Agent 帮你做一个小工具",
				"hub.more": "更多工作台…",
				"hub.create": "创建工作台",
				"hub.createPitch": "让 Agent 按你的需要做一个",
				"start.own": "自己说要做什么",
				"start.ownPitch": "描述你想要的工具",
				"start.examples": "或者从这些开始",
				"start.back": "返回",
				"create.prompt": "/create-workbench 帮我做一个工作台：",
				"create.project": "自己做的工作台",
				"create.first": "我的{name}",
				"suggest.made.yes": "做一个",
				"suggest.made.no": "不用了",
				"suggest.made.ask": "按提议做一个「{title}」工作台",
				"suggest.made.base": "可以在现成的「{label}」工作台（id {id}）的基础上做。",
				"suggest.made.noComposer": "没找到输入框",
				"store.create": "创建工作台",
				"store.reveal": "在访达中显示",
				"store.revealWin": "在资源管理器中显示",
				"store.delete": "删除",
				"store.deleteTitle": "删除「{label}」？",
				"store.deleteBody": "工作台的文件夹会移到废纸篓，用它做的项目不动。",
				"store.deleteBodyWin": "工作台的文件夹会移到回收站，用它做的项目不动。",
				"ui.noRequest": "这个工作台的动作还不能用",
				"ui.noBrowse": "没能在右边的浏览器里打开：要在 Bot 的页面里用，Bot 正在用浏览器时等它用完",
				"action.note": "确认后由助手去做，发出去的内容收不回",
				"action.cancel": "取消",
				"bridge.ok": "确定",
				"bridge.pickTitle": "从工作目录选文件",
				"bridge.pickImport": "导入",
				"bridge.pickUp": "上一级",
				"bridge.pickEmpty": "这里没有文件",
				"bridge.pickCount": "已选 {n} 个",
				"action.ok": "确认",
				"action.noChat": "找不到要发给的对话，先打开这个工作台所在的对话",
				"action.noDraft": "要确认的动作不能先放进输入框",
				"room.none": "群里还没有开工作台的成员",
				"room.members": "成员的工作台",
				"room.busy": "最近在用",
				"room.idle": "群里还没有成员在用工作台",
				"room.more": "其他成员的工作台",
				"settings.title": "工作台",
				"suggest.text": "我可以用「{label}」工作台，{pitch}。要打开吗？",
				"suggest.pitch": "在右边和你一起做",
				"suggest.yes": "打开",
				"suggest.no": "不用",
				"settings.notReady": "还不能用",
				"settings.failed": "没保存上：{message}",
				"card.running": "正在打开{label}工作台",
				"card.done": "打开了{label}工作台",
				"card.failed": "没能打开工作台",
				"card.show": "在右栏打开",
				"card.noSidebar": "右栏这会儿打不开"
			},
			en: {
				"guide.description": "Work with the agent in the {label} workbench",
				"pick.title": "{label} projects",
				"pick.new": "New project",
				"pick.empty": "No projects yet",
				"pick.emptyKind": "No {label} projects yet",
				"pick.inRoom": "In group “{name}”",
				"pick.newKind": "New {label} project",
				"pick.failed": "Couldn't list projects: {message}",
				"pick.count": "{n}",
				"proj.updated": "Updated {when}",
				"proj.empty": "Empty project",
				"proj.more": "More",
				"proj.rename": "Rename",
				"proj.duplicate": "Duplicate",
				"proj.reveal": "Show in Finder",
				"proj.revealWin": "Show in Explorer",
				"proj.trash": "Delete",
				"unit.default": "project",
				"menu.switch": "Switch project…",
				"bar.new": "New project…",
				"bar.manage": "Manage projects…",
				"new.title": "New project",
				"new.name": "Name",
				"new.create": "Create",
				"proj.trashTitle": "Delete “{name}”?",
				"proj.trashBody": "The project folder will be moved to the Trash.",
				"proj.trashBodyWin": "The project folder will be moved to the Recycle Bin.",
				"proj.failed": "Didn't work: {message}",
				"lang": "en",
				"store.title": "Workbenches",
				"store.install": "Install",
				"store.installing": "Installing…",
				"store.retry": "Retry",
				"store.failed": "Not installed: {message}",
				"store.size": "About {size}",
				"store.needsNewer": "Needs a newer Qiao",
				"store.installed": "v{version} · {size} on disk",
				"store.preparing": "Getting ready {pct}",
				"store.renderLater": "Render component downloading {pct}",
				"store.restart": "Restart Qiao to use v{version}",
				"store.dev": "Dev folder · v{version}",
				"store.user": "Made by you",
				"store.example": "Built into Qiao",
				"store.disabled": "Off",
				"store.empty": "No workbenches to install yet",
				"store.offline": "Couldn't get the workbench list: {message}",
				"store.uninstall": "Uninstall",
				"store.uninstallTitle": "Uninstall “{label}”?",
				"store.uninstallBody": "The workbench program is removed; project folders stay.",
				"store.version": "Version",
				"store.disk": "On disk",
				"store.close": "Close",
				"store.userNew": "Made by you · not confirmed yet",
				"install.title": "Install the {label} workbench",
				"install.enableBot": "Turn on the {label} workbench for this Bot",
				"install.yes": "Install",
				"install.enable": "Turn on",
				"install.no": "No thanks",
				"install.failed": "Not installed: {message}",
				"install.done": "Installed the {label} workbench",
				"install.declined": "Didn't install {label}",
				"install.listed": "Looked at the workbenches",
				"install.waiting": "Getting the install card ready…",
				"suggest.install": "I can use the {label} workbench: {pitch}. Install it? ({size})",
				"store.userChanged": "Made by you · changed, confirm again",
				"store.userBad": "Made by you · can't read it: {message}",
				"store.userRestart": "Made by you · restart Qiao to use it",
				"store.trust": "Trust",
				"store.trustTitle": "Trust “{label}”?",
				"store.trustBody": "It will run programs on this computer as you.",
				"open.loading": "Opening the {label} workbench…",
				"open.failed": "Couldn't open: {message}",
				"open.retry": "Retry",
				"edit.menu": "Edit this workbench",
				"edit.menuOff": "Edit this workbench",
				"edit.button": "Edit",
				"busy.text": "AI is working…",
				"edit.notePlaceholder": "What should change? Enter to send",
				"edit.noteSend": "Send",
				"edit.noteCancel": "Cancel",
				"edit.rename": "Click to rename",
				"edit.editing": "Editing",
				"edit.save": "Done",
				"edit.discard": "Undo changes",
				"edit.discardTitle": "Undo these changes?",
				"edit.discardBody": "“{label}” goes back to how it was before you clicked Edit. Project data is not affected.",
				"edit.failed": "Failed: {message}",
				"edit.refText": "Workbench to change: “{label}” (id {kind}), source in {dir}. Use the create-workbench skill, then check with workbench_inspect.",
				"edit.refTextBot": "Workbench to change: “{label}” (id {kind}). First get its folder with workbench_make (id {kind}, edit: true), then change it with the create-workbench skill and check with workbench_inspect.",
				"edit.botAsk": "Change the workbench “{label}”: ",
				"create.botAsk": "Make me a workbench: ",
				"pick.more": "More",
				"edit.pick": "Pick",
				"edit.picking": "Click something to send it to AI, Esc to stop",
				"edit.logs": "Logs",
				"edit.exit": "Exit",
				"edit.noLogs": "No logs yet",
				"edit.sendLogs": "Send to AI",
				"missing": "The project folder is gone",
				"missing.close": "Close",
				"bot.head": "Workbench",
				"bot.side": "Workbench",
				"bot.new": "Open or create a project",
				"bot.noKinds": "This Bot has no workbench yet",
				"bot.closeTab": "Close",
				"hub.title": "Workbenches",
				"beta": "Beta",
				"page.lead": "Tools you use with AI:",
				"page.tail": "Ledgers, boards, lists, or have AI build one",
				"page.common": "Frequent",
				"page.search": "Search workbenches",
				"page.noResult": "No matches",
				"page.all": "All",
				"page.recent": "Recently opened",
				"page.used": "Frequently used",
				"page.mine": "Your workbenches",
				"page.installable": "Available to install",
				"page.new": "Build a new one",
				"page.turnOff": "Turn off",
				"page.turnOn": "Turn on",
				"page.noCwd": "Couldn't open the project's folder: {path}",
				"page.noWorkspace": "No project yet: create one on the left first, then open a workbench",
				"page.failed": "Couldn't open: {message}",
				"hub.description": "Handy tools like a ledger or to-do list, or have the agent build one",
				"hub.descriptionEmpty": "Have the agent build a tool just for you",
				"hub.more": "More workbenches…",
				"hub.create": "Create a workbench",
				"hub.createPitch": "Have the agent build one for your needs",
				"start.own": "Describe your own",
				"start.ownPitch": "Tell the agent what you need",
				"start.examples": "Or start from one of these",
				"start.back": "Back",
				"create.prompt": "/create-workbench Build me a workbench: ",
				"create.project": "My workbenches",
				"create.first": "My {name}",
				"suggest.made.yes": "Make one",
				"suggest.made.no": "No thanks",
				"suggest.made.ask": "Make the suggested workbench “{title}”",
				"suggest.made.base": "Start from the existing workbench “{label}” (id {id}).",
				"suggest.made.noComposer": "No composer found",
				"store.create": "Create a workbench",
				"store.reveal": "Show in Finder",
				"store.revealWin": "Show in File Explorer",
				"store.delete": "Delete",
				"store.deleteTitle": "Delete “{label}”?",
				"store.deleteBody": "The workbench folder moves to the Trash. Projects made with it stay.",
				"store.deleteBodyWin": "The workbench folder moves to the Recycle Bin. Projects made with it stay.",
				"ui.noRequest": "This workbench's actions aren't available yet",
				"ui.noBrowse": "Couldn't open it in the browser on the right: use it on a Bot's page, and wait if the Bot is using the browser",
				"action.note": "The assistant will carry this out; once published it can't be undone",
				"action.cancel": "Cancel",
				"bridge.ok": "OK",
				"bridge.pickTitle": "Pick files from the working folder",
				"bridge.pickImport": "Import",
				"bridge.pickUp": "Up",
				"bridge.pickEmpty": "No files here",
				"bridge.pickCount": "{n} selected",
				"action.ok": "Confirm",
				"action.noChat": "Couldn't find the conversation to send to. Open this workbench's conversation first",
				"action.noDraft": "Actions that need confirmation can't be put in the input box first",
				"room.none": "No member of this group has a workbench yet",
				"room.members": "Members' workbenches",
				"room.busy": "Using it lately",
				"room.idle": "No member is using a workbench here yet",
				"room.more": "Other members' workbenches",
				"settings.title": "Workbenches",
				"suggest.text": "I can use the {label} workbench: {pitch}. Turn it on?",
				"suggest.pitch": "we work on it together on the right",
				"suggest.yes": "Turn on",
				"suggest.no": "No thanks",
				"settings.notReady": "Not available yet",
				"settings.failed": "Not saved: {message}",
				"card.running": "Opening the {label} workbench",
				"card.done": "Opened the {label} workbench",
				"card.failed": "Couldn't open the workbench",
				"card.show": "Open in sidebar",
				"card.noSidebar": "The sidebar can't open right now"
			}
		};
		//#endregion
		//#region 图标（lucide，经 icones 取）
		function SvgIcon({ d, size = 16 }) {
			return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d }));
		}
		const ICONS = {
			"lucide:clapperboard": "m12.296 3.464l3.02 3.956M20.2 6L3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3zM3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm3.18-5.724l3.1 3.899",
			"lucide:folder-open": "m6 14l1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2",
			"lucide:plus": "M5 12h14m-7-7v14",
			"lucide:pencil": "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497zM15 5l4 4",
			"lucide:trash": "M10 11v6m4-6v6m5-11v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"
		};
		/** 不只一条 path 的图标：icones 给的 <svg> 里面那段原样放进来。 */
		const RAW_ICONS = {
			// 自己做的工作台常用的（清单 icon 能写的；技能 create-workbench 里列着，用户 12-11）：icones 原样
			"lucide:headset": '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M3 11h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zm0 0a9 9 0 1 1 18 0m0 0v5a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2z"/><path d="M21 16v2a4 4 0 0 1-4 4h-5"/></g>',
			"lucide:kanban": '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 3v14m7-14v8m7-8v18"/>',
			"lucide:table": '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M12 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18M3 15h18"/></g>',
			"lucide:file-text": '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5M10 9H8m8 4H8m8 4H8"/></g>',
			"lucide:image": '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15l-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></g>',
			"lucide:list-checks": '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 5h8m-8 7h8m-8 7h8M3 17l2 2l4-4M3 7l2 2l4-4"/>',
			"lucide:calculator": '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="16" height="20" x="4" y="2" rx="2"/><path d="M8 6h8m0 8v4m0-8h.01M12 10h.01M8 10h.01M12 14h.01M8 14h.01M12 18h.01M8 18h.01"/></g>',
			"lucide:chart-column": '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M3 3v16a2 2 0 0 0 2 2h16m-3-4V9m-5 8V5M8 17v-3"/>',
			"lucide:notebook-pen": '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M13.4 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7.4M2 6h4m-4 4h4m-4 4h4m-4 4h4"/><path d="M21.378 5.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"/></g>',
			"lucide:square-dashed-mouse-pointer": '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12.034 12.681a.498.498 0 0 1 .647-.647l9 3.5a.5.5 0 0 1-.033.943l-3.444 1.068a1 1 0 0 0-.66.66l-1.067 3.443a.5.5 0 0 1-.943.033zM5 3a2 2 0 0 0-2 2m16-2a2 2 0 0 1 2 2M5 21a2 2 0 0 1-2-2M9 3h1M9 21h2m3-18h1M3 9v1m18-1v2M3 14v1"/>',
			"lucide:scroll-text": '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M15 12h-5m5-4h-5m9 9V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/></g>',
			"lucide:x": '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M18 6L6 18M6 6l12 12"/>',
			"lucide:pencil-ruler": '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 7L8.7 2.7a2.41 2.41 0 0 0-3.4 0L2.7 5.3a2.41 2.41 0 0 0 0 3.4L7 13m1-7l2-2m8 12l2-2m-3-3l4.3 4.3c.94.94.94 2.46 0 3.4l-2.6 2.6c-.94.94-2.46.94-3.4 0L11 17M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497zM15 5l4 4"/>',
			"lucide:chevron-left": '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m15 18l-6-6l6-6"/>',
			"lucide:chevron-down": '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m6 9l6 6l6-6"/>',
			"lucide:check": '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M20 6L9 17l-5-5"/>',
			"lucide:app-window": '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="M14 4v4m4-4v4M2 8h20"/></g>',
			"lucide:ellipsis": '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></g>',
			"lucide:copy": '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></g>',
			"lucide:film": '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18M3 7.5h4M3 12h18M3 16.5h4M17 3v18m0-13.5h4m-4 9h4"/></g>',
			"lucide:x": '<path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M18 6L6 18M6 6l12 12"/>'
		};
		const iconFor = (name, size = 16) => RAW_ICONS[name] ? h("svg", { width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": true, dangerouslySetInnerHTML: { __html: RAW_ICONS[name] } }) : h(SvgIcon, { d: ICONS[name] ?? ICONS["lucide:folder-open"], size });
		//#endregion
		//#region 接口
		const API = "/qiao-workbench/v1/";
		async function api(method, path, body) {
			const response = await fetch(API + path, {
				method,
				headers: method === "GET" ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" },
				credentials: "same-origin",
				cache: "no-store",
				...(body === undefined ? {} : { body: JSON.stringify(body) })
			});
			let data = null;
			try {
				data = await response.json();
			} catch {
				data = null;
			}
			// code（NOT_FOUND、CONFLICT、CLOSED…）一起带上：桥把它交给页面（error.code）
			if (!response.ok) throw Object.assign(new Error(data?.error ?? `HTTP ${response.status}`), { code: data?.code ?? null });
			return data;
		}
		/**
		 * 读服务端的推送（GET events，lib/push.js），断了自动重连。Qiao 外壳里走外壳的通道（window.__qiaoLane.stream，
		 * lane_stream.go）：一直开着的流不占 WebView 到 dsh 的 6 条连接；没有通道（浏览器、旧外壳说 unavailable）照旧 fetch。
		 * @returns 关闭函数。
		 */
		function openPush(onEvent) {
			const ROUTE = API.slice(1) + "events";
			const inShell = () => typeof window !== "undefined" && Boolean(window.webkit?.messageHandlers?.external || window.chrome?.webview);
			const laneOf = () => typeof window !== "undefined" ? window.__qiaoLane : undefined;
			const sleep = (ms, signal) => new Promise((resolve) => {
				const t = setTimeout(resolve, ms);
				signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
			});
			const open = async (signal) => {
				// Mac 上外壳的脚本在页面加载完才跑：等通道最多 3 秒，别一上来就占 WebView 的连接。
				for (let waited = 0; !laneOf() && inShell() && waited < 3e3 && !signal.aborted; waited += 50) await sleep(50, signal);
				const lane = laneOf();
				if (lane && typeof lane.stream === "function") try {
					const { status, body } = await lane.stream(ROUTE, signal);
					if (status < 200 || status >= 300) body?.cancel?.().catch?.(() => {});
					return new Response(status === 204 || status === 304 ? null : body, { status });
				} catch (error) {
					if (error?.name === "AbortError" || error?.code !== "unavailable") throw error;
				}
				return fetch(API + "events", { signal, cache: "no-store", credentials: "same-origin", headers: { accept: "text/event-stream" } });
			};
			const controller = new AbortController();
			void (async () => {
				for (let failures = 0; !controller.signal.aborted;) {
					try {
						const response = await open(controller.signal);
						if (!response.ok || response.body === null) throw new Error(`HTTP ${response.status}`);
						const reader = response.body.getReader();
						const decoder = new TextDecoder();
						let buffer = "";
						for (;;) {
							const { value, done } = await reader.read();
							if (done) break;
							buffer += decoder.decode(value, { stream: true });
							for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
								const block = buffer.slice(0, end);
								buffer = buffer.slice(end + 2);
								let event = "message";
								const data = [];
								for (const line of block.split("\n")) {
									if (line.startsWith("event:")) event = line.slice(6).trim();
									else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
								}
								if (data.length === 0) continue;
								let parsed = null;
								try {
									parsed = JSON.parse(data.join("\n"));
								} catch {}
								failures = 0;
								if (!controller.signal.aborted) onEvent(event, parsed);
							}
						}
					} catch {
						// dsh 重启了、页面要走了：下面决定要不要再连。
					}
					if (controller.signal.aborted) return;
					failures += 1;
					await sleep(Math.min(30e3, 1e3 * 2 ** Math.min(failures - 1, 5)), controller.signal);
				}
			})();
			return () => controller.abort();
		}
		/** 标签开着时多久报一次活：也是 Studio 停了以后多久能被重新拉起来。 */
		const ALIVE_MS = 15e3;
		/** dsh 右栏默认的「开始」标签。 */
		const GUIDE_KIND = "guide";
				const tabKindOf = (id) => `workbench-${id}`;
		const registrationIdOf = (id) => `dsh-qiao-workbench-${id}`;
		/** 工具结果文字里的「工作台：」「项目文件夹：」两行（node 半边 lib/tool.js resultText）。 */
		function parseResult(text) {
			const kind = /^工作台：(.+)$/m.exec(text ?? "")?.[1]?.trim();
			const folder = /^项目文件夹：(.+)$/m.exec(text ?? "")?.[1]?.trim();
			return kind && folder ? { kind, folder } : null;
		}
		const textOf = (content) => (Array.isArray(content) ? content : []).filter((part) => part?.type === "text").map((part) => part.text).join("\n");
		const baseName = (folder) => String(folder).split(/[\\/]/).filter(Boolean).pop() ?? String(folder);
		//#region 编辑器里的「在聊天里引用」（用户 12-11）
		/*
		 * 编辑器页面（宿主脚本）发 refer / ask：引用是 Qiao 的通用格式 { kind, label, detail?, link?, icon?, text }
		 * （各工作台的宿主脚本自己把编辑器的东西换成这个），ask 是一段话带几个引用。这里只做两件事：把 link（项目里的相对路径）
		 * 接成完整路径，再交给输入框的引用（dsh-qiao-composer 的 qiao.refs）——放进打开这个工作台的那个对话。
		 * 聊天里点引用卡片（qiao:ref-open）：link 是某个工作台项目里的文件时，在那个对话的右栏打开（applyRefOpen）。
		 */
		const refsApi = () => globalThis[Symbol.for("qiao.refs")] ?? null;
		/** 项目里的相对链接（film.html#shot1、assets/a.mp4#t=2）接到项目文件夹上；不是项目里的（带协议、绝对路径、..）回空串。 */
		function projectLink(folder, link) {
			if (typeof folder !== "string" || folder === "" || typeof link !== "string" || link === "" || /^[a-z][a-z0-9+.-]*:/i.test(link) || /^[\\/]/.test(link)) return "";
			const hash = link.indexOf("#");
			const path = hash === -1 ? link : link.slice(0, hash);
			// 编辑器是第三方页面：只认 / 分隔的相对路径，带反斜杠的、有 .. 的都不要（Windows 上反斜杠也是分隔符）。
			if (path === "" || path.includes("\\") || path.split("/").some((part) => part === "..")) return "";
			const sep = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
			return `${folder.replace(/[\\/]+$/, "")}${sep}${path.split("/").join(sep)}${hash === -1 ? "" : link.slice(hash)}`;
		}
		/** 编辑器给的一个引用：link 接成完整路径（不是项目里的就不带 link）。 */
		function refFrom(ref, folder) {
			if (ref === null || typeof ref !== "object") return null;
			const { link, ...rest } = ref;
			const full = projectLink(folder, typeof link === "string" ? link : "");
			return full === "" ? rest : { ...rest, link: full };
		}
		/** 编辑器的 refer / ask 交给输入框。where：{ session } 或 { chat }。 */
		function referFromEditor(where, folder, message) {
			const api = refsApi();
			if (api === null || where === null) return false;
			if (message.type === "refer") {
				const ref = refFrom(message.reference, folder);
				return ref === null ? false : api.add(where, [ref]);
			}
			const refs = Array.isArray(message.refs) ? message.refs.slice(0, 20).map((ref) => refFrom(ref, folder)).filter(Boolean) : [];
			return api.add(where, refs, { text: typeof message.text === "string" ? message.text : "" });
		}
		//#endregion
		//#endregion
		//#region 右栏
		/** 在某个会话的右栏打开（已经开着同一个项目就切过去）。回 true 表示交给右栏了。 */
		function openInSidebar(sidebar, sessionId, kind, folder) {
			const tabKind = tabKindOf(kind);
			const actions = sidebar?.actionsFor?.(sessionId);
			if (typeof sidebar?.openTabIn !== "function" || actions === undefined) return false;
			// 右栏原来只有「开始」（dsh 默认的 guide 标签）或什么都没有：是我们打开的右栏，「开始」不要（用户 12-10）。
			// 用户自己开着别的标签时不动。
			const before = sidebar.tabsIn?.(sessionId) ?? [];
			const ours = before.every((tab) => tab.kind === GUIDE_KIND);
			actions.setExpanded?.(sessionId, true);
			// folder 为 null：开这个工作台的项目列表（左侧栏「工作台」页点工作台）
			const existing = (sidebar.tabsIn?.(sessionId) ?? []).find((tab) => tab.kind === tabKind && (folder === null || tab.navigation?.params?.folder === folder));
			if (existing !== undefined) actions.focusTab?.(sessionId, existing.id);
			else if (folder === null) sidebar.openTabIn(sessionId, tabKind);
			else sidebar.openTabIn(sessionId, tabKind, { params: { folder } });
			if (ours) {
				const dropGuide = () => {
					for (const tab of sidebar.tabsIn?.(sessionId) ?? []) if (tab.kind === GUIDE_KIND) sidebar.closeIn?.(sessionId, tab.id);
				};
				dropGuide();
				// 「开始」有时在展开后才补上：下一拍再看一次。
				setTimeout(dropGuide, 0);
			}
			return true;
		}
		/** Qiao 当前的明暗（dsh 的主题服务；没有时看系统）。apply 里接上。 */
		const scheme = {
			get: () => (typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
			listeners: new Set(),
			subscribe(listener) {
				scheme.listeners.add(listener);
				return () => scheme.listeners.delete(listener);
			}
		};
		/** Qiao 的主题色（设置 → 外观，<html data-qu-palette> 上的 qiao-ui 变量）：编辑器的强调色跟着它。读不到时空串。 */
		const accentOf = () => {
			if (typeof document === "undefined" || typeof getComputedStyle !== "function") return { accent: "", onAccent: "" };
			const css = getComputedStyle(document.documentElement);
			return { accent: css.getPropertyValue("--qu-primary").trim(), onAccent: css.getPropertyValue("--qu-on-primary").trim() };
		};
		/** 明暗 + 主题色，一个字符串（变了才通知）。 */
		const lookOf = () => {
			const { accent, onAccent } = accentOf();
			return `${scheme.get()}|${accent}|${onAccent}`;
		};
		/** 发给编辑器的主题消息。 */
		const themeMessage = () => ({ type: "theme", mode: scheme.get(), ...accentOf() });
		const useScheme = () => react.useSyncExternalStore((fn) => scheme.subscribe(fn), lookOf);
		/**
		 * 编辑器：问 node 半边要地址（Studio 不在会被拉起来），放 iframe。
		 * - 定时报活：别让 Studio 被当成闲着停掉，停了就拉起来；项目文件夹没了就显示自己的「不在了」。
		 * - 和编辑器页面里的宿主脚本（editor-host.js）postMessage：Qiao 换明暗就告诉它；它要回 OpenFilm 的项目页、
		 *   打开别的项目时，把它重新放回这个项目（工作台里不出现 OpenFilm 的项目页）；它说项目不在了，显示「不在了」。
		 */
		/**
		 * 要在编辑器里打开的链接（项目里的相对路径，带 #t= 之类）：点 Bot 交来的 `film.html#t=2.3` 时记下，编辑器页面准备好了
		 * 就交给 OpenFilm（命令 { type: "open", link }：它自己的链接处理，时间线跳过去；用户 12-10）。按项目文件夹记，只留最新一个。
		 */
		const editorLinks = (() => {
			const pending = new Map();
			const listeners = new Set();
			return {
				push(folder, link) {
					pending.set(folder, link);
					for (const fn of listeners) fn(folder);
				},
				take(folder) {
					const link = pending.get(folder) ?? null;
					pending.delete(folder);
					return link;
				},
				subscribe(fn) {
					listeners.add(fn);
					return () => listeners.delete(fn);
				}
			};
		})();
		/**
		 * 右栏里的编辑器：带 kind.js 的（剪辑：OpenFilm Studio）用 StudioEditor，只有界面的（自己做的工作台）用 SandboxEditor。
		 * 种类表还没拉到时先转圈（不知道是哪一种）。
		 */
		/**
		 * 工作台自己的叫法（清单 unit：记账叫「账本」）：界面里「新建账本」「还没有账本」用它。
		 * 中文界面写了 unit 的不再带工作台名（「账本」而不是「记账账本」）；英文界面照旧叫 project。
		 */
		function unitT(t, kind) {
			const unit = kindsById.get(kind)?.unit ?? null;
			const zh = String(t("lang") ?? "").startsWith("zh");
			return (key, params = {}) => t(key, { ...params, unit: zh && unit ? unit : t("unit.default"), ...(zh && unit ? { label: "" } : {}) });
		}
		/** 新建项目时先起名字（用户 12-11：都要能输入名称）。onCreate(name) 抛错时对话框里显示错误。 */
		function NewProjectDialog({ t, kind, open, count = 0, onCancel, onCreate }) {
			const tk = unitT(t, kind);
			const [name, setName] = useState("");
			const [error, setError] = useState(null);
			const [busy, setBusy] = useState(false);
			useEffect(() => {
				if (!open) return;
				setName(`${tk("pick.new").replace(/^新建|^New /, "")} ${count + 1}`.trim());
				setError(null);
				setBusy(false);
			}, [open]);
			const submit = async () => {
				const value = name.trim();
				if (value === "" || busy) return;
				setBusy(true);
				try {
					await onCreate(value);
				} catch (e) {
					setError(e instanceof Error ? e.message : String(e));
					setBusy(false);
				}
			};
			return h(ui.ConfirmDialog, { open, title: tk("new.title"), confirmText: t("new.create"), busy, confirmDisabled: name.trim() === "", onCancel, onConfirm: submit },
				h(ui.Input, { value: name, autoFocus: true, "aria-label": t("new.name"), maxLength: 60, onChange: (e) => setName(typeof e === "string" ? e : e?.target?.value ?? ""), onKeyDown: (e) => {
					if (e.key === "Enter" && !e.nativeEvent?.isComposing) {
						e.preventDefault();
						void submit();
					}
				}, onFocus: (e) => e.target?.select?.() }),
				error ? h("div", { className: "qwb-new-error" }, error) : null);
		}
		function Editor(props) {
			useKinds();
			if (!kindsLoaded) return h("div", { className: "qwb-center" }, h(ui.Spinner, null));
			const info = kindsById.get(props.kind);
			return info?.ui ? h(SandboxEditor, props) : h(StudioEditor, props);
		}
		/** 发给界面的主题：明暗 + 主题色。 */
		const themeOf = () => ({ mode: scheme.get(), ...accentOf() });
		/** 界面 point 的一个位置 → Qiao 的引用（link 是项目里的相对路径，refFrom 再接成完整路径）。 */
		function pointRef(kind, ref) {
			if (ref === null || typeof ref !== "object") return null;
			const file = typeof ref.file === "string" ? ref.file : "";
			const at = typeof ref.at === "string" ? ref.at : "";
			const label = typeof ref.label === "string" && ref.label.trim() !== "" ? ref.label.trim() : file;
			if (label === "") return null;
			const out = { kind: `${kind}.point`, label: label.slice(0, 120), text: [file + at, label !== file ? `（${label}）` : ""].join("").slice(0, 1500) || label };
			if (typeof ref.detail === "string" && ref.detail !== "") out.detail = ref.detail.slice(0, 120);
			if (file !== "") out.link = file + at;
			return out;
		}
		/** wb.open 的节流：token → 最近一分钟里开过的时间。 */
		const openTimes = new Map();
		/** 页面给的引用只留认得的几个字符串字段（不把页面塞的别的东西带进输入框）。 */
		function cleanRef(ref) {
			if (ref === null || typeof ref !== "object") return null;
			const out = {};
			for (const key of ["kind", "label", "detail", "link", "icon", "text"]) if (typeof ref[key] === "string") out[key] = ref[key];
			return typeof out.label === "string" && out.label !== "" ? out : null;
		}
		/** 上传（wb.files.upload）：原始字节 POST，带进度（fetch 拿不到上传进度，用 XHR）。 */
		/** 一个请求传一段：整个文件（Blob，旧页面）或桥切好的一块（ArrayBuffer + chunk 的 offset / total）。 */
		function uploadBlob(token, path, blob, onProgress, chunk = null) {
			return new Promise((ok, fail) => {
				const xhr = new XMLHttpRequest();
				const part = chunk !== null && Number.isSafeInteger(chunk.offset) && Number.isSafeInteger(chunk.total) ? `&offset=${chunk.offset}&total=${chunk.total}` : "";
				xhr.open("POST", `${API}ui-upload?token=${encodeURIComponent(token)}&path=${encodeURIComponent(path)}${part}`);
				xhr.setRequestHeader("content-type", "application/octet-stream");
				xhr.setRequestHeader("accept", "application/json");
				let last = 0;
				xhr.upload.onprogress = (e) => {
					const now = Date.now();
					if (now - last < 200 && e.loaded < e.total) return;
					last = now;
					onProgress?.(e.loaded, e.total);
				};
				xhr.onload = () => {
					let data = null;
					try {
						data = JSON.parse(xhr.responseText);
					} catch {}
					if (xhr.status >= 200 && xhr.status < 300) ok(data);
					else fail(new Error(data?.error ?? `HTTP ${xhr.status}`));
				};
				xhr.onerror = () => fail(new Error("上传断了"));
				xhr.send(blob);
			});
		}
		/**
		 * 界面调外层的方法（页面里的小库 Workbench，node 半边 lib/ui.js bridgeScript）：文件操作转给 POST ui-files，
		 * 上传走 ui-upload，request 交给别的插件提供的服务 `qiao.workbench.request`（没有就报错）。
		 */
		/** 后台页面（页面工具没人领时挂的看不见的页面）能用的：只有读写文件、Qiao 的 AI。别的都是给用户看、替用户做的（安全审查 12-11）。 */
		const BACKGROUND_OK = new Set(["list", "read", "write", "remove", "stat", "mkdir", "upload", "ai"]);
		/** 没有用户刚点过时的 wb.request：token → 上次时间（每 10 秒最多一次，而且只放进输入框）。 */
		const quietRequests = new Map();
		/** 用户点过时直接发的：token → 上次时间（每 2 秒最多直接发一次，多的放进输入框）。 */
		const loudRequests = new Map();
		/**
		 * Qiao 自己的窗口上最后一次点击 / 按键（capture）：iframe 里的点击不会到这里。
		 * user activation 外层自己的点击也算（停止键、侧栏），所以要排除掉：5 秒里外层自己有过操作就不算「在页面里点的」（复审 12-11）。
		 */
		let hostInputAt = 0;
		if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
			const mark = () => {
				hostInputAt = Date.now();
			};
			window.addEventListener("pointerdown", mark, true);
			window.addEventListener("keydown", mark, true);
		}
		/** 用户刚在工作台页面里点过：外层有 user activation，而且不是外层自己的点击 / 按键给的。 */
		const frameActivated = () => globalThis.navigator?.userActivation?.isActive === true && Date.now() - hostInputAt > 5e3;
		async function bridgeCall(t, { token, kind, folder, where, method, args, onProgress, onMoved = null, background = false }) {
			if (background && !BACKGROUND_OK.has(method)) throw Object.assign(new Error("后台运行的工作台页面不能用 " + String(method).slice(0, 40)), { code: "BACKGROUND" });
			// 项目改名（wb.rename）：和项目卡片的「重命名」同一个接口（文件夹改名）；改完把开着的标签换到新文件夹（onMoved），页面跟着重新加载。
			if (method === "rename") {
				const name = String(args?.name ?? "").trim();
				if (name === "") throw new Error("名字不能是空的");
				const scope = typeof where?.session === "string" ? { session: where.session } : typeof where?.chat === "string" && where.chat.startsWith("bot:") ? { bot: where.chat.slice(4) } : null;
				if (scope === null) throw new Error("群里的工作台不能在这里改名，到项目列表里改");
				const out = await api("POST", "rename", { kind, folder, name, ...scope });
				if (typeof out?.folder === "string" && out.folder !== folder) setTimeout(() => onMoved?.(out.folder), 0);
				return out;
			}
			if (method === "upload") return uploadBlob(token, String(args?.path ?? ""), args?.bytes ?? args?.blob, onProgress, args?.bytes instanceof ArrayBuffer ? { offset: args.offset, total: args.total } : null);
			// 开外链（wb.open）：只收 http/https，由外层（Qiao 的主页面）开新窗口，和 Bot 消息里的链接一样（沙箱里不给弹窗）。
			if (method === "open") {
				const url = String(args?.url ?? "");
				if (url.length > 2e3 || !/^https?:\/\/[^\s]+$/i.test(url)) throw new Error("只能打开 http / https 链接");
				// 一个界面 1 秒最多一个、1 分钟最多 5 个（不用信任的页面不能一直往浏览器里开标签，复审 F5）。
				const now = Date.now();
				const recent = (openTimes.get(token) ?? []).filter((at) => now - at < 60e3);
				if (recent.length >= 5 || recent.length > 0 && now - recent.at(-1) < 1e3) throw new Error("打开得太频繁了，稍后再试");
				recent.push(now);
				openTimes.set(token, recent);
				window.open(url, "_blank", "noopener,noreferrer");
				return null;
			}
			// 在 Qiao 的浏览器里打开（wb.browse）：Bot 页右栏，可以指定 profile（工作台的账号：用户自己在右栏里登录，不经过 Bot）。
			// 网址规则和节流同 wb.open；由 dsh-qiao-browser 接 qiao:browser:open（Bot 在用浏览器、不在 Bot 页上时它不接）。
			if (method === "browse") {
				const url = String(args?.url ?? "");
				if (url.length > 2e3 || !/^https?:\/\/[^\s]+$/i.test(url)) throw new Error("只能打开 http / https 链接");
				const profile = typeof args?.profile === "string" ? args.profile.trim() : "";
				if (profile.length > 40 || /[\x00-\x1f]/.test(profile)) throw new Error("profile 名字太长或有控制字符");
				const now = Date.now();
				const recent = (openTimes.get(token) ?? []).filter((at) => now - at < 60e3);
				if (recent.length >= 5 || recent.length > 0 && now - recent.at(-1) < 1e3) throw new Error("打开得太频繁了，稍后再试");
				recent.push(now);
				openTimes.set(token, recent);
				const event = new CustomEvent("qiao:browser:open", { detail: { url, ...(profile ? { profile, create: args?.create === true } : {}) }, cancelable: true });
				if (window.dispatchEvent(event)) throw new Error(t("ui.noBrowse"));
				return null;
			}
			// 网站登录检查（wb.checkLogin）：node 半边按清单的 logins 规则打开、判断，只回 { loggedIn, reason }。
			if (method === "checkLogin") return api("POST", "login-check", { token, where, site: String(args?.site ?? ""), profile: String(args?.profile ?? "") });
			// 问用户自己的模型（wb.ai.ask；node 半边 lib/ui.js uiAi）
			if (method === "ai") return api("POST", "ui-ai", { ...args && typeof args === "object" ? args : {}, token });
			// Qiao 画的确认框、从工作目录拿文件（选择框）：画在页面外面（沙箱页面画不了 Qiao 的界面、也看不到工作目录）
			if (method === "confirm") return bridgeDialogs.confirm(token, args ?? {});
			if (method === "pick") {
				const paths = await bridgeDialogs.pick(token, { where, multiple: args?.multiple !== false });
				if (paths.length === 0) return [];
				const out = await api("POST", "ui-import", { token, where, paths, to: String(args?.to ?? "") });
				return out.paths ?? [];
			}
			if (method === "request") {
				const service = globalThis[Symbol.for("qiao.workbench.request")];
				if (typeof service !== "function") throw new Error(t("ui.noRequest"));
				// 只有用户刚在页面里点过（浏览器的 user activation，iframe 里的点击也算）才直接发；
				// 页面自己调（载入时、监听文件、等 Bot 回完后）只放进输入框，每 10 秒最多一次：防页面写错把对话刷满（安全审查 12-11）。
				// 用户自己做的工作台（不用信任、跑在沙箱里的）：动作一律只放进输入框，用户自己按发送。
				// 「用户刚在这个页面里点过」判断不严（别的框里的点击、焦点被抢都能借，审查三轮都有新绕法），用户 12-11 定砍掉。
				const userMade = kindsById.get(kind)?.user === true;
				let activated = !userMade && frameActivated();
				if (activated) {
					const now = Date.now();
					if (now - (loudRequests.get(token) ?? 0) < 2e3) activated = false;
					else loudRequests.set(token, now);
				}
				if (!activated) {
					const now = Date.now();
					if (now - (quietRequests.get(token) ?? 0) < (userMade ? 2e3 : 10e3)) throw Object.assign(new Error("请求太频繁了，稍后再试"), { code: "RATE_LIMITED" });
					quietRequests.set(token, now);
				}
				return service({ kind, folder, where, token, action: args?.action, args: args?.args ?? null, draft: args?.draft === true, activated });
			}
			if (!["list", "read", "write", "remove", "stat", "mkdir", "rename"].includes(method)) throw new Error(`不认识的方法：${String(method).slice(0, 40)}`);
			return api("POST", "ui-files", { ...args && typeof args === "object" ? args : {}, token, op: method });
		}
		//#region 工作台动作（自媒体分发设计稿 §6.1、§6.2；node 半边 lib/actions.js、lib/grants.js）
		/**
		 * 页面 wb.request(action, args) 经桥到这里：node 半边按 workbench.json 的 actions 校验、拼好发给 Bot 的那句话；
		 * confirm 是 outward 时先弹确认卡（画在 Qiao 里，不在页面里），用户点了确认再记批准（浏览器的发布确认据此不再逐个问），
		 * 最后经 qiao.refs 替用户发出去（Agent 输入框里有用户没写完的字时只放进去，回 draft）。
		 * 回页面：{ sent: true } / { draft: true } / { cancelled: true }；出错抛（页面拿到错误文字）。
		 */
		const actionAsk = (() => {
			let pending = null;
			const listeners = new Set();
			const emit = () => {
				for (const fn of listeners) fn();
			};
			return {
				get: () => pending,
				subscribe(fn) {
					listeners.add(fn);
					return () => listeners.delete(fn);
				},
				/** 等用户在确认卡上点：回 true / false。同时只有一张，新的来了旧的算取消。 */
				ask(token, info) {
					pending?.resolve(false);
					return new Promise((resolve) => {
						pending = { token, info, resolve: (yes) => {
							pending = null;
							emit();
							resolve(yes);
						} };
						emit();
					});
				}
			};
		})();
		function makeRequestAction(t) {
			return async function requestAction({ kind, where, token, action, args, draft = false, activated = false }) {
				// 没有能发给的对话：先挡掉，别让用户白点一次确认卡。
				const refs = refsApi();
				if (refs === null || where === null) throw new Error(t("action.noChat"));
				const info = await api("POST", "action/check", { token, action, args });
				// 用户没点过、不用确认的：只放进输入框，用户自己发（安全审查 12-11）。要确认的照常弹卡，卡上要用户点。
				if (!activated && info.confirm === "none") draft = true;
				// 只放进输入框（用户先补一句说明再自己发）：要确认的动作不行（确认卡和批准跟着「发」走）。
				if (draft) {
					if (info.confirm !== "none") throw new Error(t("action.noDraft"));
					const ref = { kind: `${kind}.action`, label: info.label, detail: info.packLabel, icon: "page", text: info.text };
					if (!refs.add(where, [ref])) throw new Error(t("action.noChat"));
					return { draft: true };
				}
				let granted = null;
				if (info.confirm === "outward") {
					const yes = await actionAsk.ask(token, info);
					if (!yes) return { cancelled: true };
					// 带上 check 时的内容哈希：确认卡开着时内容变了，node 回 409，用户重新确认。
					granted = await api("POST", "action/grant", { token, action, args, where, hash: info.hash ?? null });
				}
				// 引用卡片上的字由框架定（动作名 + 工作台 + 项目），不用页面给的 view：view 只画确认卡。
				// 卡片上只放动作名和工作台名：项目名长了会把动作名挤没（用户 12-11）；项目文件夹在 text 里，模型看得到。
				const ref = { kind: `${kind}.action`, label: info.label, detail: info.packLabel, icon: "page", text: info.text };
				const done = refs.add(where, [ref], { send: true });
				// 没真的发出去（输入框只读、Agent 输入框里有字只放了进去）：批准撤掉，等用户自己发了再说（会逐个问）。
				if (done !== "sent" && granted?.id) await api("POST", "action/revoke", { token, id: granted.id }).catch(() => {});
				if (done === false) throw new Error(t("action.noChat"));
				return done === "sent" ? { sent: true } : { draft: true };
			};
		}
		/**
		 * 页面要 Qiao 画的两种框（wb.confirm、wb.files.pick）：同时只有一个，新的来了旧的算取消；只画在发起的那个页面上。
		 */
		const bridgeDialogs = (() => {
			let pending = null;
			const listeners = new Set();
			const emit = () => {
				for (const fn of listeners) fn();
			};
			const open = (token, kind, info, empty) => {
				pending?.resolve(pending.empty);
				return new Promise((resolve) => {
					pending = { token, kind, info, empty, resolve: (value) => {
						pending = null;
						emit();
						resolve(value);
					} };
					emit();
				});
			};
			return {
				get: () => pending,
				subscribe(fn) {
					listeners.add(fn);
					return () => listeners.delete(fn);
				},
				confirm: (token, info) => open(token, "confirm", { title: String(info.title ?? "").slice(0, 80), text: String(info.text ?? "").slice(0, 600), ok: String(info.ok ?? "").slice(0, 20), danger: info.danger === true }, false),
				pick: (token, info) => open(token, "pick", info, [])
			};
		})();
		/** 从工作目录选文件的框（wb.files.pick）：一层层点进去，勾文件，「导入」交回勾了的（相对工作目录的路径）。 */
		function PickFiles({ t, token, info, done }) {
			const [path, setPath] = useState("");
			const [list, setList] = useState(null);
			const [error, setError] = useState(null);
			const [chosen, setChosen] = useState(() => new Set());
			useEffect(() => {
				let live = true;
				setList(null);
				setError(null);
				api("POST", "ui-pick", { token, where: info.where, path }).then((data) => live && setList(data), (e) => live && setError(e instanceof Error ? e.message : String(e)));
				return () => {
					live = false;
				};
			}, [path]);
			const join = (name) => (path ? `${path}/${name}` : name);
			const toggle = (rel) => setChosen((now) => {
				const next = info.multiple ? new Set(now) : new Set();
				if (now.has(rel)) next.delete(rel);
				else next.add(rel);
				return next;
			});
			const rows = list?.entries ?? [];
			return h(ui.Dialog, {
				open: true,
				title: t("bridge.pickTitle"),
				width: 480,
				onClose: () => done([]),
				footer: h(ui.ButtonGroup, null, chosen.size > 0 ? h("span", { className: "qwb-pick-count" }, t("bridge.pickCount", { n: chosen.size })) : null, h(ui.Button, { onClick: () => done([]) }, t("action.cancel")), h(ui.Button, { variant: "primary", disabled: chosen.size === 0, onClick: () => done([...chosen]) }, t("bridge.pickImport")))
			}, h("div", { className: "qwb-pickfiles" },
				h("div", { className: "qwb-pickfiles-path" }, path ? h(ui.Button, { size: "sm", variant: "ghost", onClick: () => setPath(path.split("/").slice(0, -1).join("/")) }, t("bridge.pickUp")) : null, h("span", null, [list?.root, ...path.split("/").filter(Boolean)].filter(Boolean).join(" / "))),
				error ? h(ui.Notice, { tone: "danger" }, error) : list === null ? h(ui.Spinner, null) : rows.length === 0 ? h("div", { className: "qwb-pickfiles-empty" }, t("bridge.pickEmpty")) : h("div", { className: "qwb-pickfiles-list" }, rows.map((e) => e.dir
					? h("button", { key: e.name, type: "button", className: "qwb-pickfiles-row", onClick: () => setPath(join(e.name)) }, h("span", { className: "qwb-pickfiles-icon" }, iconFor("lucide:folder", 16)), h("span", { className: "qwb-pickfiles-name" }, e.name))
					: h("label", { key: e.name, className: "qwb-pickfiles-row" }, h("input", { type: info.multiple ? "checkbox" : "radio", checked: chosen.has(join(e.name)), onChange: () => toggle(join(e.name)) }), h("span", { className: "qwb-pickfiles-name" }, e.name))))));
		}
		/** 页面要的确认框、选文件框：只画在这个页面（token）上。 */
		function BridgeDialogs({ t, token }) {
			const pending = react.useSyncExternalStore(bridgeDialogs.subscribe, bridgeDialogs.get, bridgeDialogs.get);
			if (pending === null || pending.token !== token) return null;
			if (pending.kind === "pick") return h(PickFiles, { t, token, info: pending.info, done: pending.resolve });
			const { info } = pending;
			return h(ui.Dialog, {
				open: true,
				title: info.title || t("bridge.ok"),
				width: 420,
				onClose: () => pending.resolve(false),
				footer: h(ui.ButtonGroup, null, h(ui.Button, { onClick: () => pending.resolve(false) }, t("action.cancel")), h(ui.Button, { variant: info.danger ? "danger" : "primary", "data-autofocus": "", onClick: () => pending.resolve(true) }, info.ok || t("bridge.ok")))
			}, info.text ? h("p", { className: "qwb-act-note" }, info.text) : null);
		}
		/** 确认卡：只在发起请求的那个页面（token 对得上）上画一张。 */
		function ActionConfirm({ t, token }) {
			const pending = react.useSyncExternalStore(actionAsk.subscribe, actionAsk.get, actionAsk.get);
			if (pending === null || pending.token !== token) return null;
			const { info } = pending;
			const items = info.view?.items ?? [];
			const fileUrl = (path) => `${API}ui/${encodeURIComponent(token)}/__files/${path.split("/").map(encodeURIComponent).join("/")}`;
			return h(ui.Dialog, {
				open: true,
				title: info.view?.title || `${info.label} · ${info.packLabel}`,
				width: 460,
				onClose: () => pending.resolve(false),
				footer: h(ui.ButtonGroup, null, h(ui.Button, { onClick: () => pending.resolve(false) }, t("action.cancel")), h(ui.Button, { variant: "primary", "data-autofocus": "", onClick: () => pending.resolve(true) }, info.label || t("action.ok")))
			}, h("p", { className: "qwb-act-note" }, t("action.note")), items.length > 0 ? h("div", { className: "qwb-act-list" }, items.map((item, i) => h("div", { key: i, className: "qwb-act-row" },
				item.label ? h(ui.Tag, { size: "sm" }, item.label) : null,
				item.image ? h("img", { className: "qwb-act-img", src: fileUrl(item.image), alt: "" }) : null,
				h("div", { className: "qwb-act-text" }, h("div", { className: "qwb-act-title" }, item.title), item.detail ? h("div", { className: "qwb-act-detail" }, item.detail) : null)))) : null);
		}
		//#endregion
		/**
		 * 只有界面的工作台（自己做的，设计稿 §3.8）：沙箱 iframe（不给 allow-same-origin，拿不到 Qiao 的来源），和页面里的
		 * 小库 postMessage。只认这个 iframe 发来的、带对了这次 secret 的消息。工作台的文件变了（Agent 在改）就重新载入。
		 */
		/**
		 * 编辑自己做的工作台（用户 12-11）：列表里的「编辑」、标签右键「编辑这个工作台」进来；node 半边留了快照（lib/edits.js）。
		 * 在编辑的工作台，页面最上面一条编辑栏（选元素、日志、放弃、保存）。键是工作台 id；GET kinds 的 editing 同步过来。
		 */
		const editBus = (() => {
			const on = new Set();
			// 谁在改（设计稿 §16 第 5 条）：Bot 的聊天（「bot:<id>」「room:<id>」）；Agent 的是 null。
			const owners = new Map();
			// 用户自己点了「编辑」的（出编辑栏）；AI 自己在改的不出（用户 12-12）。
			const manual = new Set();
			const watchers = new Set();
			return {
				get: (key) => on.has(key),
				ownerOf: (key) => owners.get(key) ?? null,
				manual: (key) => manual.has(key),
				set(key, value, owner = null, byUser = true) {
					const who = value && typeof owner === "string" ? owner : null;
					const mine = value && byUser === true;
					if (on.has(key) === value && (owners.get(key) ?? null) === who && manual.has(key) === mine) return;
					if (value) on.add(key);
					else on.delete(key);
					if (who !== null) owners.set(key, who);
					else owners.delete(key);
					if (mine) manual.add(key);
					else manual.delete(key);
					for (const fn of [...watchers]) fn();
				},
				subscribe(fn) {
					watchers.add(fn);
					return () => watchers.delete(fn);
				}
			};
		})();
		/** 编辑栏里的工作台名字：点一下改，回车 / 点开别处保存，Esc 不改。 */
		function EditableLabel({ t, kind, label }) {
			const [draft, setDraft] = useState(null);
			const [error, setError] = useState(null);
			const save = () => {
				const next = (draft ?? "").trim();
				setDraft(null);
				if (next === "" || next === label) return;
				api("POST", "edit-label", { kind, label: next }).then(() => {
					setError(null);
					void refreshKinds?.();
				}, (e) => setError(e instanceof Error ? e.message : String(e)));
			};
			if (draft === null) return h("button", { type: "button", className: "qwb-edit-name", title: error ?? t("edit.rename"), "data-error": error ? "" : undefined, onClick: () => setDraft(label) }, label);
			return h("input", { className: "qwb-edit-name-input", value: draft, maxLength: 20, autoFocus: true, "aria-label": t("edit.rename"), onChange: (e) => setDraft(e.target.value), onBlur: save, onKeyDown: (e) => {
				if (e.key === "Enter") e.currentTarget.blur();
				else if (e.key === "Escape") setDraft(null);
			}, onFocus: (e) => e.currentTarget.select() });
		}
		/** 编辑栏出在哪：只有用户点了「编辑」的才出；Bot 的编辑只在它那个聊天（where.chat）的右栏，Agent 的只在没有 chat 的（Agent 会话的右栏）。 */
		const chatOfWhere = (where) => (typeof where?.chat === "string" && where.chat !== "" ? where.chat : null);
		const editShownIn = (kind, where) => editBus.get(kind) && editBus.manual(kind) && editBus.ownerOf(kind) === chatOfWhere(where);
		/** 保存（keep）/ 放弃：node 半边丢快照或换回快照，编辑栏收起。where：Bot 的编辑带上它的聊天（只有它能结束）。 */
		async function finishEdit(kind, keep, where = null) {
			const chat = chatOfWhere(where);
			await api("POST", "edit-finish", { kind, keep, ...(chat !== null ? { where: { chat } } : {}) });
			editBus.set(kind, false);
		}
		/** Bot 右栏的「编辑」：加载着的、用户自己做的、不带 kind.js、有界面的工作台；有人在改时不给。 */
		// 这个聊天的 AI 正自己改着（没有编辑栏）也能点「编辑」：并进同一次编辑、出编辑栏（复审 12-12）。
		const botEditable = (info, chat = null) => info?.user === true && info.ui === true && info.free === true && (!editBus.get(info.id) || (chat !== null && editBus.ownerOf(info.id) === chat && !editBus.manual(info.id)));
		/**
		 * Bot 右栏里点「编辑」（§16 第 5 条）：留快照、编辑绑在这个聊天上，输入框里放一张「要改的工作台」引用和一句
		 * 「改一下工作台『名字』：」（用户补完、自己发出去：发出去的话才算用户本人的要求）。
		 */
		async function startBotEdit(kind, where, t) {
			const chat = chatOfWhere(where);
			if (chat === null) throw new Error("no chat");
			const info = kindsById.get(kind);
			const start = await api("POST", "edit-start", { kind, where: { chat } });
			editBus.set(kind, true, chat);
			const label = info?.label ?? kind;
			refsApi()?.add?.({ chat }, [{ kind: `${kind}.workbench`, label, icon: "page", text: t("edit.refTextBot", { label, kind }) }], { text: t("edit.botAsk", { label }) });
			return start;
		}
		/** Bot 右栏的「创建工作台」：输入框里填好「帮我做一个工作台：」，别的不做。 */
		const askCreateIn = (where, t) => {
			const chat = chatOfWhere(where);
			return chat === null ? false : refsApi()?.add?.({ chat }, [], { text: t("create.botAsk") }) ?? false;
		};
		/** 标签右键「编辑这个工作台」：就在这个会话里编辑（留快照、出编辑栏）。 */
		async function startEditHere(kind, sessionId) {
			await api("POST", "edit-start", { kind });
			if (typeof sessionId === "string" && sessionId !== "") void api("POST", "edit-session", { kind, session: sessionId }).catch(() => {});
			editBus.set(kind, true);
		}
		/**
		 * 列表里的「编辑」：留快照；开（上次改它的、还在的）会话，没有就在「自己做的工作台」里新开一个；
		 * 右栏打开这个工作台（最近的项目，没有就建「我的<工作台>」），输入框里放一张「要改的工作台」引用。
		 */
		async function startEdit(scope, sidebar, kind, t) {
			const info = kindsById.get(kind);
			const start = await api("POST", "edit-start", { kind });
			editBus.set(kind, true);
			const sessions = scope.get?.("sessions") ?? null;
			const known = sessions?.list?.getSnapshot?.()?.byId ?? {};
			let sessionId = typeof start.session === "string" && known[start.session] !== undefined ? start.session : null;
			if (sessionId === null) {
				const workspaces = scope.get?.("workspaces") ?? null;
				const view = await workspaces?.create?.({ path: start.dir });
				const workspaceId = view?.workspaceId ?? view?.id;
				const title = String(view?.title ?? "");
				if (workspaceId && (title === "" || title === baseName(start.dir))) await workspaces.rename?.(workspaceId, t("create.project")).catch?.(() => {});
				const created = await sessions?.create?.({ workspaceId });
				sessionId = typeof created === "string" ? created : created?.sessionId ?? null;
				if (sessionId === null) throw new Error("no session");
				void api("POST", "edit-session", { kind, session: sessionId }).catch(() => {});
			}
			scope.uiWorkspace?.openSession?.(sessionId);
			let folder = null;
			if (info?.project === false) folder = info.shared ?? null;
			else {
				const list = await api("GET", `projects?kind=${encodeURIComponent(kind)}&session=${encodeURIComponent(sessionId)}`).catch(() => null);
				const latest = [...(list?.projects ?? [])].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))[0];
				folder = latest?.folder ?? (await api("POST", "create", { kind, session: sessionId, name: t("create.first", { name: info?.unit || info?.label || kind }) })).folder;
			}
			if (folder) setTimeout(() => openInSidebar(sidebar, sessionId, kind, folder), 300);
			const refs = refsApi();
			refs?.add?.({ session: sessionId }, [{ kind: `${kind}.workbench`, label: info?.label ?? kind, icon: "page", text: t("edit.refText", { label: info?.label ?? kind, kind, dir: start.packDir }) }]);
		}
		/** 「选元素」选中的页面元素 → 输入框里的引用（给 Agent：哪个工作台、选择器、文字、一小段 HTML）。 */
		function elementRef(kind, label, item) {
			if (item === null || typeof item !== "object" || typeof item.selector !== "string") return null;
			const text = String(item.text ?? "").slice(0, 300);
			const name = (text.split("\n")[0] || item.selector).slice(0, 40);
			return {
				kind: `${kind}.element`,
				label: name,
				detail: item.selector.slice(0, 120),
				icon: "page",
				text: [`「${label}」工作台（id ${kind}）页面上用户选中的元素：${item.selector}`, text ? `文字：${text}` : "", `HTML：${String(item.html ?? "").slice(0, 600)}`, `界面文件在这个工作台的 ui/ 里；用户多半想改它。`].filter(Boolean).join("\n")
			};
		}
		function SandboxEditor({ t, kind, label, folder, where = null, onMoved = null, background = false }) {
			const movedRef = useRef(onMoved);
			movedRef.current = onMoved;
			const look = useScheme();
			useKinds();
			const stamp = userStamps.get(kind) ?? "";
			const whereRef = useRef(where);
			whereRef.current = where;
			const frame = useRef(null);
			const [state, setState] = useState({ url: null, token: null, secret: null, error: null });
			const [attempt, setAttempt] = useState(0);
			const editKey = kind;
			const editing = react.useSyncExternalStore(editBus.subscribe, () => !background && editShownIn(editKey, whereRef.current));
			const [picking, setPickingState] = useState(false);
			const pickingRef = useRef(false);
			const setPicking = (on) => {
				pickingRef.current = on;
				setPickingState(on);
			};
			const [logsOpen, setLogsOpen] = useState(false);
			/** 选中元素后的批注框：{ ref, rect, view, text }。 */
			const [note, setNote] = useState(null);
			const closeNote = () => {
				setNote(null);
				post({ type: "unmark" });
				// 还在选元素：接着选
				if (pickingRef.current && editShownIn(kind, whereRef.current)) post({ type: "pick" });
			};
			const sendNote = () => {
				if (note === null) return;
				const text = note.text.trim();
				const refs = refsApi();
				if (text === "") return;
				const done = refs?.add?.(whereRef.current, [note.ref], { text, send: true });
				if (!done) referFromEditor(whereRef.current, folder, { type: "refer", reference: note.ref });
				closeNote();
			};
			const logView = useRef([]);
			const [, bumpLogs] = useState(0);
			useEffect(() => {
				let live = true;
				setState({ url: null, token: null, secret: null, error: null });
				setPicking(false);
				readyRef.current = false;
				helloSinceLoad.current = false;
				// 带上会话：服务端记进「最近打开」（左侧栏「工作台」页）；后台跑的、Bot 页的不带
				api("POST", "open", { kind, folder, theme: scheme.get(), ...!background && typeof where?.session === "string" ? { session: where.session } : {} }).then((data) => {
					if (live) setState({ url: data.url, token: data.token, secret: data.secret, error: null });
				}, (error) => {
					if (live) setState({ url: null, token: null, secret: null, error: error instanceof Error ? error.message : String(error) });
				});
				return () => {
					live = false;
				};
			}, [kind, folder, attempt]);
			// 页面打过招呼（带对 key 的 hello）才往里发：页面里点了没带 target 的外链、整页跳去别的网站后，
			// 不能再把页面工具的调用、文件内容、主题交给那个网站（安全审查 12-11）。载入完成时没打过招呼就算不是我们的页面。
			const readyRef = useRef(false);
			const helloSinceLoad = useRef(false);
			const post = (message) => {
				if (!readyRef.current) return;
				frame.current?.contentWindow?.postMessage({ qiaoWorkbench: 1, ...message }, "*");
			};
			const onFrameLoad = () => {
				readyRef.current = helloSinceLoad.current;
				helloSinceLoad.current = false;
			};
			useEffect(() => post({ type: "theme", theme: themeOf() }), [look, state.secret]);
			// 保存 / 放弃了：停掉选取，收起日志。
			useEffect(() => {
				if (editing) return;
				if (pickingRef.current) post({ type: "pickCancel" });
				setPicking(false);
				setLogsOpen(false);
				setNote(null);
			}, [editing]);
			const [discarding, setDiscarding] = useState(false);
			const [editError, setEditError] = useState(null);
			const finish = (keep) => finishEdit(kind, keep, whereRef.current).then(() => setEditError(null), (error) => setEditError(error instanceof Error ? error.message : String(error)));
			// 页面的 console、报错：交给 node 半边存着（workbench_inspect 的 logs；有报错下一轮告诉 Agent）
			const logBuf = useRef([]);
			useEffect(() => {
				if (state.token === null) return;
				const timer = setInterval(() => {
					if (logBuf.current.length === 0) return;
					const entries = logBuf.current.splice(0, 100);
					void api("POST", "ui-log", { token: state.token, where: whereRef.current, background, entries }).catch(() => {});
				}, 1000);
				return () => clearInterval(timer);
			}, [state.token]);
			// Bot / Agent 在不在忙（wb.bot、onBot、waitIdle）：开着时隔 1.5 秒问一次 node 半边（lib/activity.js），变了推给页面。
			const botRef = useRef({ busy: false, turns: 0 });
			// AI 在忙：Qiao 在页面底部居中统一画一个「AI 正在处理…」（用户 12-11：各页面自己画、位置不一）
			const [aiBusy, setAiBusy] = useState(false);
			useEffect(() => {
				if (state.token === null) return;
				let live = true;
				let last = "";
				const tick = () => readyRef.current && void api("POST", "ui-bot", { token: state.token, where: whereRef.current }).then((data) => {
					if (!live) return;
					const bot = { busy: data.busy === true, turns: Number(data.turns) || 0 };
					botRef.current = bot;
					const key = `${bot.busy}:${bot.turns}`;
					if (key !== last) {
						last = key;
						setAiBusy(bot.busy);
						post({ type: "bot", bot });
					}
					// Agent 调了这个工作台的页面工具：交给页面跑（结果经 toolResult 回来）
					for (const call of Array.isArray(data.calls) ? data.calls : []) post({ type: "tool", id: call.id, name: call.name, args: call.args ?? {} });
				}, () => {});
				tick();
				const timer = setInterval(tick, 1000);
				return () => {
					live = false;
					clearInterval(timer);
					// 页面关了：选中的内容不再附给 Agent
					void api("POST", "ui-select", { token: state.token, where: whereRef.current, selection: null }).catch(() => {});
				};
			}, [state.token]);
			// 界面地址过期了（Qiao 重启过、开过的界面太多）：自己重开一次（10 秒里最多一次，别来回刷）。
			const reopenedAt = useRef(0);
			const reopen = () => {
				if (Date.now() - reopenedAt.current < 10e3) return;
				reopenedAt.current = Date.now();
				setAttempt((n) => n + 1);
			};
			useEffect(() => {
				if (state.secret === null) return;
				const { token, secret } = state;
				const on = (event) => {
					if (event.source !== frame.current?.contentWindow) return;
					const data = event.data;
					if (data === null || typeof data !== "object" || data.qiaoWorkbench !== 1 || data.key !== secret) return;
					if (data.type === "hello") {
						readyRef.current = true;
						helloSinceLoad.current = true;
						post({ type: "hello", project: { name: baseName(folder), folder }, theme: themeOf(), bot: botRef.current });
						// 页面重新载入了（Bot / Agent 改了工作台文件，12-12 预览）：「选元素」还开着就让新页面接着选，不然按钮亮着却没有框。
						if (pickingRef.current && editShownIn(kind, whereRef.current)) post({ type: "pick" });
					}
					else if (data.type === "call") {
						const id = data.id;
						bridgeCall(t, { token, kind, folder, where: whereRef.current, method: data.method, args: data.args, background, onProgress: (done, total) => post({ type: "progress", id, done, total }), onMoved: (next) => movedRef.current?.(next) }).then((value) => post({ type: "result", id, ok: true, value: value ?? null }), (error) => {
							post({ type: "result", id, ok: false, error: error instanceof Error ? error.message : String(error), code: error?.code ?? null });
							if (error?.code === "CLOSED") reopen();
						});
					} else if (data.type === "dialogAnswer") {
						// workbench_inspect 的 act dialog：只回答这个页面自己弹的确认框（文件选择框只能用户自己选）
						const open = bridgeDialogs.get();
						if (open !== null && open.token === token && open.kind === "confirm") open.resolve(data.ok === true);
					} else if (data.type === "toolResult") {
						void api("POST", "ui-tool-result", { token, id: String(data.id ?? ""), ok: data.ok === true, value: data.value ?? null, error: data.error ?? null }).catch(() => {});
					} else if (background && ["select", "toast", "ask", "point", "picked"].includes(data.type)) {
						// 后台页面：只跑页面工具和读写文件，给用户看的、替用户放东西的都不接（安全审查 12-11）
						return;
					} else if (data.type === "select") {
						void api("POST", "ui-select", { token, where: whereRef.current, selection: data.selection ?? null }).catch(() => {});
					} else if (data.type === "toast") {
						// Qiao 画的提示条（wb.toast）
						const text = String(data.text ?? "").slice(0, 200);
						if (text !== "") ui.toast ? ui.toast(text, data.tone ? { tone: String(data.tone) } : undefined) : console.info("[qiao-workbench]", text);
					} else if (data.type === "ask") {
						const refs = Array.isArray(data.refs) ? data.refs.slice(0, 20).map((r) => r && typeof r === "object" && typeof r.file === "string" ? pointRef(kind, r) : cleanRef(r)).filter(Boolean) : [];
						referFromEditor(whereRef.current, folder, { type: "ask", text: data.text, refs });
					} else if (data.type === "log") {
						if (Array.isArray(data.entries)) {
							// 页面给的：只留认得的三个字段、截短（伪造的 null 不能把编辑栏弄崩，安全审查 12-11）
							const entries = data.entries.slice(0, 50).filter((e) => e !== null && typeof e === "object").map((e) => ({ level: ["error", "warn", "log", "info", "debug", "design"].includes(e.level) ? e.level : "log", text: String(e.text ?? "").slice(0, 2000), at: Number(e.at) || Date.now() }));
							if (logBuf.current.length < 300) logBuf.current.push(...entries);
							logView.current = [...logView.current, ...entries].slice(-100);
							bumpLogs((n) => n + 1);
						}
					} else if (data.type === "picked") {
						// 只在用户点了「选元素」、正在选的时候收（页面自己发的 picked 不弹框、不抢焦点，安全审查 12-11）
						if (!pickingRef.current) return;
						// 选中了：元素下面弹批注框（同标注），写完发到会话；Esc（null）停
						const ref = elementRef(kind, label, data.item ?? null);
						if (ref !== null) setNote({ ref, rect: data.item.rect ?? null, view: data.item.view ?? null, text: "" });
						else setPicking(false);
					} else if (data.type === "point") {
						const ref = pointRef(kind, data.ref);
						if (ref !== null) referFromEditor(whereRef.current, folder, { type: "refer", reference: ref });
					}
				};
				window.addEventListener("message", on);
				return () => window.removeEventListener("message", on);
			}, [state.secret, folder, kind]);
			if (state.error !== null) return h("div", { className: "qwb-center" }, h(ui.Notice, { tone: "danger", action: h(ui.Button, { size: "sm", onClick: () => setAttempt((n) => n + 1) }, t("open.retry")) }, t("open.failed", { message: state.error })));
			if (state.url === null) return h("div", { className: "qwb-center" }, h(ui.Spinner, null, t("open.loading", { label })));
			const sendLogs = () => {
				const list = logView.current.slice(-40);
				if (list.length === 0) return;
				const text = list.map((e) => `${e.level}：${String(e.text).slice(0, 500)}`).join("\n");
				const errors = list.filter((e) => e.level === "error").length;
				referFromEditor(whereRef.current, folder, { type: "refer", reference: { kind: `${kind}.logs`, label: `${label} · ${t("edit.logs")}`, detail: errors > 0 ? `${errors} error` : String(list.length), icon: "text", text: `「${label}」工作台（id ${kind}）页面的控制台日志（最近 ${list.length} 条，旧的在前）：\n${text}` } });
				setLogsOpen(false);
			};
			const toolbar = editing ? h("div", { className: "qwb-edit-bar", role: "toolbar", "aria-label": t("edit.editing") },
				h("span", { className: "qwb-edit-title" }, iconFor("lucide:pencil-ruler", 14), h(EditableLabel, { t, kind, label: kindsById.get(kind)?.label ?? label })),
				h("button", { type: "button", className: "qwb-edit-btn", "aria-pressed": picking, title: picking ? t("edit.picking") : t("edit.pick"), onClick: () => {
					const next = !picking;
					setPicking(next);
					setNote(null);
					post({ type: next ? "pick" : "pickCancel" });
				} }, iconFor("lucide:square-dashed-mouse-pointer", 15), h("span", null, t("edit.pick"))),
				h("span", { className: "qwb-edit-logs-anchor" },
					h("button", { type: "button", className: "qwb-edit-btn", "aria-pressed": logsOpen, onClick: () => setLogsOpen(!logsOpen) }, iconFor("lucide:scroll-text", 15), h("span", null, t("edit.logs")), logView.current.some((e) => e.level === "error") ? h("span", { className: "qwb-edit-dot" }) : null),
					logsOpen ? h("div", { className: "qwb-edit-logs" },
						logView.current.length === 0 ? h("div", { className: "qwb-edit-empty" }, t("edit.noLogs")) : h("ol", null, logView.current.slice(-60).map((e, i) => h("li", { key: i, "data-level": e.level }, String(e.text).slice(0, 400)))),
						logView.current.length > 0 ? h("div", { className: "qwb-edit-logs-foot" }, h(ui.Button, { size: "sm", onClick: sendLogs }, t("edit.sendLogs"))) : null) : null),
				h("span", { className: "qwb-edit-gap" }),
				editError ? h("span", { className: "qwb-edit-error", title: editError }, t("edit.failed", { message: editError })) : null,
				h(ui.Button, { size: "sm", variant: "ghost", onClick: () => setDiscarding(true) }, t("edit.discard")),
				h(ui.Button, { size: "sm", variant: "primary", onClick: () => void finish(true) }, t("edit.save")),
				h(ui.ConfirmDialog, { open: discarding, title: t("edit.discardTitle"), confirmText: t("edit.discard"), danger: true, onCancel: () => setDiscarding(false), onConfirm: async () => {
					setDiscarding(false);
					await finish(false);
				} }, t("edit.discardBody", { label }))) : null;
			// 批注框：放在选中的元素下面（下面放不下就放上面），宽 300，夹在页面里
			let noteBox = null;
			if (note !== null && editing) {
				const f = frame.current;
				const top0 = f?.offsetTop ?? 0;
				const left0 = f?.offsetLeft ?? 0;
				const fw = f?.clientWidth ?? 400;
				const fh = f?.clientHeight ?? 400;
				const r = note.rect ?? { x: 20, y: 20, w: 0, h: 0 };
				const w = Math.min(300, fw - 16);
				const below = r.y + r.h + 8 + 130 < fh;
				const style = { left: Math.max(8, Math.min(r.x, fw - w - 8)) + left0, width: w, ...(below ? { top: top0 + r.y + r.h + 8 } : { top: Math.max(top0 + 8, top0 + r.y - 130 - 8) }) };
				noteBox = h("div", { className: "qwb-note", style, role: "dialog", "aria-label": note.ref.label },
					h("div", { className: "qwb-note-head" }, iconFor("lucide:square-dashed-mouse-pointer", 13), h("span", null, note.ref.label)),
					h("textarea", { className: "qwb-note-input", autoFocus: true, rows: 3, placeholder: t("edit.notePlaceholder"), value: note.text, onChange: (e) => setNote({ ...note, text: e.target.value }), onKeyDown: (e) => {
						if (e.key === "Escape") {
							e.preventDefault();
							closeNote();
						} else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
							e.preventDefault();
							sendNote();
						}
					} }),
					h("div", { className: "qwb-note-foot" }, h(ui.Button, { size: "sm", variant: "ghost", onClick: closeNote }, t("edit.noteCancel")), h(ui.Button, { size: "sm", variant: "primary", disabled: note.text.trim() === "", onClick: sendNote }, t("edit.noteSend"))));
			}
			const busyPill = aiBusy && !background ? h("div", { className: "qwb-busy", role: "status" }, h("span", { className: "qwb-busy-dot" }), t("busy.text")) : null;
			return h(react.Fragment, null, toolbar, noteBox, busyPill, h("iframe", { key: `${attempt}-${stamp}`, ref: frame, onLoad: onFrameLoad, className: "qwb-frame qwb-frame-ui", src: state.url, title: label, sandbox: "allow-scripts allow-forms allow-modals allow-downloads", allow: "clipboard-write; fullscreen" }), h(ActionConfirm, { t, token: state.token }), h(BridgeDialogs, { t, token: state.token }));
		}
		function StudioEditor({ t, kind, label, folder, onClose, where = null }) {
			t = unitT(t, kind);
			const look = useScheme();
			const whereRef = useRef(where);
			whereRef.current = where;
			const frame = useRef(null);
			const own = useRef(null);
			const backs = useRef([]);
			const [state, setState] = useState({ url: null, error: null, missing: false });
			const [attempt, setAttempt] = useState(0);
			useEffect(() => {
				let live = true;
				setState({ url: null, error: null, missing: false });
				api("POST", "open", { kind, folder, theme: scheme.get(), parent: location.origin, ...typeof where?.session === "string" ? { session: where.session } : {} }).then((data) => {
					if (live) setState({ url: data.url, error: null, missing: false });
				}, (error) => {
					if (live) setState({ url: null, error: error instanceof Error ? error.message : String(error), missing: false });
				});
				return () => {
					live = false;
				};
			}, [kind, folder, attempt]);
			useEffect(() => {
				const beat = () => void api("POST", "alive", { kind, folder }).then((data) => {
					if (data?.missing) setState((s) => s.missing ? s : { ...s, missing: true });
				}, () => {});
				const timer = setInterval(beat, ALIVE_MS);
				return () => clearInterval(timer);
			}, [kind, folder]);
			const origin = state.url === null ? null : new URL(state.url).origin;
			const send = (message) => {
				if (origin !== null) frame.current?.contentWindow?.postMessage({ qiaoWorkbench: 1, ...message }, origin);
			};
			// 编辑器页面说了 ready 之后才能交命令；之前来的链接等 ready 时再交。
			const ready = useRef(false);
			useEffect(() => {
				ready.current = false;
			}, [origin, attempt]);
			const flushLink = () => {
				if (!ready.current) return;
				const link = editorLinks.take(folder);
				if (link) send({ type: "command", command: { type: "open", link } });
			};
			useEffect(() => editorLinks.subscribe((which) => {
				if (which === folder) flushLink();
			}), [folder, origin]);
			useEffect(() => send(themeMessage()), [look, origin]);
			useEffect(() => {
				if (origin === null) return;
				// 放回这个项目。counted：编辑器自己退回了项目页（ready 不在项目里、toProjects）才计数，30 秒里第 4 次就当打不开，
				// 显示「不在了」，别一直重载；用户在项目窗里点别的项目（open-project / open-request）只重载不计数。
				const back = (counted = true) => {
					if (!counted) {
						setAttempt((n) => n + 1);
						return;
					}
					const now = Date.now();
					backs.current = backs.current.filter((at) => now - at < 30e3);
					backs.current.push(now);
					if (backs.current.length > 3) setState((s) => ({ ...s, missing: true }));
					else setAttempt((n) => n + 1);
				};
				const on = (event) => {
					if (event.source !== frame.current?.contentWindow || event.origin !== origin) return;
					const data = event.data;
					if (data === null || typeof data !== "object" || data.qiaoWorkbench !== 1) return;
					if (data.type === "ready") {
						if (typeof data.projectId === "string" && own.current === null) own.current = data.projectId;
						send(themeMessage());
						if (data.projectId !== null) {
							ready.current = true;
							flushLink();
						}
						// 不在项目里（OpenFilm 自己退回了项目页）：放回这个项目。
						if (data.projectId === null) back();
					} else if (data.type === "report") {
						if (data.state?.gone) setState((s) => ({ ...s, missing: true }));
						else if (data.state?.toProjects) back();
					} else if (data.type === "open-request") {
						const to = String(data.to ?? "");
						if (own.current === null || !to.startsWith(`/projects/${encodeURIComponent(own.current)}`)) back(false);
					} else if (data.type === "open-project") {
						if (data.projectId !== own.current) back(false);
					} else if (data.type === "refer" || data.type === "ask") {
						referFromEditor(whereRef.current, folder, data);
					} else if (data.type === "close") onClose?.();
				};
				window.addEventListener("message", on);
				return () => window.removeEventListener("message", on);
			}, [origin]);
			if (state.missing) return h("div", { className: "qwb-center" }, h(ui.Empty, { icon: iconFor("lucide:folder-open", 28), title: t("missing"), action: onClose ? h(ui.Button, { size: "sm", onClick: onClose }, t("missing.close")) : null }));
			if (state.error !== null) return h("div", { className: "qwb-center" }, h(ui.Notice, { tone: "danger", action: h(ui.Button, { size: "sm", onClick: () => setAttempt((n) => n + 1) }, t("open.retry")) }, t("open.failed", { message: state.error })));
			if (state.url === null) return h("div", { className: "qwb-center" }, h(ui.Spinner, null, t("open.loading", { label })));
			return h("iframe", { key: attempt, ref: frame, className: "qwb-frame", src: state.url, title: label, allow: "autoplay; clipboard-read; clipboard-write; fullscreen", allowFullScreen: true });
		}
		//#region 项目卡片（样式稿 knowledge-base design/qiao-workbench/projects.html）
		const isWindows = typeof navigator !== "undefined" && /Win/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? "");
		/** 秒 → 0:42 / 1:02:03。 */
		function formatDuration(sec) {
			const total = Math.max(0, Math.round(sec));
			const hh = Math.floor(total / 3600);
			const mm = Math.floor(total % 3600 / 60);
			const ss = String(total % 60).padStart(2, "0");
			return hh > 0 ? `${hh}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
		}
		/** 「10 分钟前」「昨天」「12月2日」。 */
		function formatWhen(ms, lang) {
			const diff = (ms - Date.now()) / 1e3;
			const rtf = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
			const abs = Math.abs(diff);
			if (abs < 60) return rtf.format(0, "second");
			if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
			if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
			if (abs < 7 * 86400) return rtf.format(Math.round(diff / 86400), "day");
			return new Intl.DateTimeFormat(lang, { month: "short", day: "numeric" }).format(new Date(ms));
		}
		/** scope：{ session } 或 { bot }（项目接口都要带，服务端据此判断能动哪些文件夹）。 */
		const scopeQuery = (scope) => scope.bot ? `bot=${encodeURIComponent(scope.bot)}` : `session=${encodeURIComponent(scope.session ?? "")}`;
		function ProjectCard({ t, kind, scope, project, onOpen, onAsk, renaming, onRenamed, onCancelRename, busy }) {
			t = unitT(t, kind);
			const [posterFailed, setPosterFailed] = useState(false);
			const [draft, setDraft] = useState(project.name);
			const done = useRef(false);
			useEffect(() => {
				if (renaming) {
					setDraft(project.name);
					done.current = false;
				}
			}, [renaming, project.name]);
			const poster = project.poster && !posterFailed ? `${API}poster?kind=${encodeURIComponent(kind)}&folder=${encodeURIComponent(project.folder)}&${scopeQuery(scope)}&v=${project.updated ?? 0}` : null;
			const finish = (save) => {
				if (done.current) return;
				done.current = true;
				const name = draft.trim();
				if (save && name !== "" && name !== project.name) onRenamed(name);
				else onCancelRename();
			};
			const sub = project.poster || project.duration !== undefined ? t("proj.updated", { when: formatWhen(project.updated ?? Date.now(), t("lang")) }) : `${t("proj.empty")} · ${formatWhen(project.updated ?? Date.now(), t("lang"))}`;
			const menu = h(ui.Dropdown, {
				placement: "end",
				trigger: h("button", { type: "button", className: "qwb-proj-more", "aria-label": t("proj.more"), title: t("proj.more") }, iconFor("lucide:ellipsis", 16)),
				items: [
					{ key: "rename", label: t("proj.rename"), icon: iconFor("lucide:pencil", 16), onSelect: () => onAsk("rename") },
					{ key: "duplicate", label: t("proj.duplicate"), icon: iconFor("lucide:copy", 16), onSelect: () => onAsk("duplicate") },
					{ key: "reveal", label: t(isWindows ? "proj.revealWin" : "proj.reveal"), icon: iconFor("lucide:folder-open", 16), onSelect: () => onAsk("reveal") },
					"-",
					{ key: "trash", label: t("proj.trash"), icon: iconFor("lucide:trash", 16), danger: true, onSelect: () => onAsk("trash") }
				]
			});
			return h("div", {
				className: "qwb-proj",
				role: "button",
				tabIndex: 0,
				title: project.folder,
				"data-busy": busy ? "" : undefined,
				onClick: () => renaming || onOpen(project.folder),
				onKeyDown: (e) => {
					if (!renaming && e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
						e.preventDefault();
						onOpen(project.folder);
					}
				}
			}, h("div", { className: "qwb-proj-poster" }, poster ? h("img", { src: poster, alt: "", loading: "lazy", draggable: false, onError: () => setPosterFailed(true) }) : iconFor("lucide:film", 24), project.duration !== undefined && project.duration > 0 ? h("span", { className: "qwb-proj-dur" }, formatDuration(project.duration)) : null), h("div", { className: "qwb-proj-meta" }, renaming ? h("input", {
				className: "qwb-proj-rename",
				value: draft,
				autoFocus: true,
				maxLength: 60,
				"aria-label": t("proj.rename"),
				onFocus: (e) => e.target.select(),
				onClick: (e) => e.stopPropagation(),
				onChange: (e) => setDraft(e.target.value),
				onKeyDown: (e) => {
					e.stopPropagation();
					if (e.key === "Enter") finish(true);
					if (e.key === "Escape") finish(false);
				},
				onBlur: () => finish(true)
			}) : h("div", { className: "qwb-proj-name" }, project.name), h("div", { className: "qwb-proj-sub" }, sub)), h("div", { className: "qwb-proj-menu", onClick: (e) => e.stopPropagation() }, menu));
		}
		/**
		 * 项目网格：第一张「新建」，后面每个项目一张卡（封面、时长、名字、更新时间，「⋯」里重命名 / 复制 / 在访达中显示 / 删除）。
		 * onChanged：改了以后重新拉列表；onGone(folder)：项目改名或删了，关掉开着它的标签。
		 */
		function ProjectGrid({ t, kind, scope, projects, onOpen, onCreate, creating, onChanged, onGone }) {
			t = unitT(t, kind);
			const [renaming, setRenaming] = useState(null);
			const [busy, setBusy] = useState(null);
			const [trashing, setTrashing] = useState(null);
			const [error, setError] = useState(null);
			const body = (folder, extra = {}) => ({ kind, folder, ...scope, ...extra });
			const act = async (folder, run) => {
				setBusy(folder);
				setError(null);
				try {
					await run();
				} catch (e) {
					setError(e instanceof Error ? e.message : String(e));
				} finally {
					setBusy(null);
				}
			};
			const ask = (project, what) => {
				if (what === "rename") setRenaming(project.folder);
				else if (what === "trash") setTrashing(project);
				else if (what === "reveal") void act(project.folder, () => api("POST", "reveal", body(project.folder)));
				else if (what === "duplicate") void act(project.folder, async () => {
					await api("POST", "duplicate", body(project.folder));
					onChanged();
				});
			};
			const rename = (project, name) => {
				setRenaming(null);
				void act(project.folder, async () => {
					const out = await api("POST", "rename", body(project.folder, { name }));
					if (out?.folder !== project.folder) onGone?.(project.folder);
					onChanged();
				});
			};
			const cards = projects.map((p) => h(ProjectCard, { key: p.folder, t, kind, scope, project: p, onOpen, busy: busy === p.folder, renaming: renaming === p.folder, onAsk: (what) => ask(p, what), onRenamed: (name) => rename(p, name), onCancelRename: () => setRenaming(null) }));
			const add = onCreate ? h("button", { type: "button", key: "+new", className: "qwb-proj qwb-proj-new", disabled: creating, onClick: onCreate }, h("div", { className: "qwb-proj-poster" }, creating ? h(ui.Spinner, null) : iconFor("lucide:plus", 20), h("span", null, t("pick.new")))) : null;
			return h(react.Fragment, null, error ? h(ui.Notice, { tone: "danger", onClose: () => setError(null) }, t("proj.failed", { message: error })) : null, h("div", { className: "qwb-grid" }, add, cards), h(ui.ConfirmDialog, {
				open: trashing !== null,
				title: trashing ? t("proj.trashTitle", { name: trashing.name }) : "",
				confirmText: t("proj.trash"),
				danger: true,
				onCancel: () => setTrashing(null),
				onConfirm: async () => {
					const project = trashing;
					await api("POST", "trash", body(project.folder));
					setTrashing(null);
					onGone?.(project.folder);
					onChanged();
				}
			}, t(isWindows ? "proj.trashBodyWin" : "proj.trashBody")));
		}
		//#endregion
		/** 从引导新开的标签：列这个会话的项目，选一个或新建；选了就把这个标签换成那个项目。 */
		function Picker({ t, kind, label, sessionId, onPick, onGone }) {
			t = unitT(t, kind);
			const [state, setState] = useState({ list: null, error: null });
			const [busy, setBusy] = useState(false);
			const [version, setVersion] = useState(0);
			useEffect(() => {
				let live = true;
				api("GET", `projects?kind=${encodeURIComponent(kind)}&session=${encodeURIComponent(sessionId)}`).then((data) => {
					if (live) setState({ list: data.projects ?? [], error: null });
				}, (error) => {
					if (live) setState({ list: null, error: error instanceof Error ? error.message : String(error) });
				});
				return () => {
					live = false;
				};
			}, [kind, sessionId, version]);
			// 新建：先弹起名字的框，确定了再建（名字重了服务端会加后缀）
			const [naming, setNaming] = useState(false);
			const create = () => setNaming(true);
			const createNamed = async (name) => {
				const data = await api("POST", "create", { kind, session: sessionId, name });
				setNaming(false);
				onPick(data.folder);
			};
			const nameDialog = h(NewProjectDialog, { t, kind, open: naming, count: state.list?.length ?? 0, onCancel: () => setNaming(false), onCreate: createNamed });
			const head = (n) => h("div", { className: "qwb-pick-head" }, h("span", { className: "qwb-pick-title" }, t("pick.title", { label })), n > 0 ? h("span", { className: "qwb-pick-count" }, t("pick.count", { n })) : null);
			if (state.error !== null) return h("div", { className: "qwb-pick" }, head(0), h(ui.Notice, { tone: "danger" }, t("pick.failed", { message: state.error })));
			if (state.list === null) return h("div", { className: "qwb-center" }, h(ui.Spinner, null));
			if (state.list.length === 0) return h("div", { className: "qwb-center" }, h(ui.Empty, { icon: iconFor(kindsById.get(kind)?.icon ?? "lucide:clapperboard", 28), title: t("pick.emptyKind", { label }), action: h(ui.Button, { variant: "primary", icon: iconFor("lucide:plus", 14), loading: busy, onClick: create }, t("pick.new")) }), nameDialog);
			return h("div", { className: "qwb-pick" }, head(state.list.length), h(ProjectGrid, { t, kind, scope: { session: sessionId }, projects: state.list, onOpen: onPick, onCreate: create, creating: busy, onChanged: () => setVersion((v) => v + 1), onGone }), nameDialog);
		}
		/**
		 * 「开始」页卡片的图，和 dsh 自己的（GuideArtworkBrowser / Files）一个规格：36 的画布、中间约 20 的图、2 的彩色描边
		 * （用户 12-10：原来的灰色大图标和别的不统一）。图形是 lucide:app-window（icones 原样），缩到中间；紫色跟蓝、黄分得开。
		 */
		function WorkbenchArt({ size = 36, className }) {
			return h("svg", { width: size, height: size, className, "aria-hidden": true, viewBox: "0 0 36 36", fill: "none" }, h("g", { transform: "translate(5 5) scale(1.0833)", stroke: "#A98BF5", strokeWidth: 1.85, strokeLinecap: "round", strokeLinejoin: "round" }, h("rect", { width: 20, height: 16, x: 2, y: 4, rx: 2 }), h("path", { d: "M14 4v4m4-4v4M2 8h20" })));
		}
		const HUB_ID = "dsh-qiao-workbench-hub";
		const HUB_KIND = "workbench-hub";
		const HUB_COMMAND = "workbench.open";
		/** 「创建工作台」（用户 12-11）：apply 里接上 dsh 的 uiWorkspace；没接上时是 null（入口不显示）。 */
		let startCreate = null;
		/** 列表里的「编辑」（uiWorkspace 在时才有）。 */
		let startEditFn = null;
		/** dsh 的 ctx.layout（「更多工作台…」去左侧栏「工作台」页用；apply 里填）。 */
		let appLayout = null;
		/**
		 * 「开始」页的「工作台」（用户 12-10）：列出能用的工作台，选一种换成它的标签（选项目）；最后「更多工作台…」去左侧栏「工作台」页。
		 * 只有一种也先列出来（用户 12-10：点了直接进剪辑，看不到还能选、能装别的）。
		 */
		function makeHub(sidebar) {
			return function WorkbenchHub({ useTabInfo, t, sessionId }) {
				useKinds();
				// 「更多工作台…」只在云端目录里真有东西时出现（用户 12-11：没有就不显示）
				useCatalog();
				useEffect(() => {
					void loadCatalog()?.catch?.(() => {});
				}, []);
				const hasMore = (catalog.items?.length ?? 0) > 0;
				const { tab } = useTabInfo();
				const [deleting, setDeleting] = useState(null);
				const [deleteError, setDeleteError] = useState(null);
				const remove = async () => {
					const k = deleting;
					setDeleting(null);
					if (k === null) return;
					try {
						await api("POST", "store/user-trash", { id: k.id });
						setDeleteError(null);
					} catch (error) {
						setDeleteError(error instanceof Error ? error.message : String(error));
					}
					void refreshKinds();
				};
				const deleteDialog = h(ui.ConfirmDialog, { open: deleting !== null, title: deleting ? t("store.deleteTitle", { label: deleting.label }) : "", confirmText: t("store.delete"), danger: true, onCancel: () => setDeleting(null), onConfirm: remove }, t(isWindows ? "store.deleteBodyWin" : "store.deleteBody"));
				// 扩展里关掉的不列（lib/toggles.js）
				const usable = [...kindsById.values()].filter((k) => k.ok && !k.disabled);
				const go = (kind) => {
					sidebar.openTabIn?.(sessionId, tabKindOf(kind.id));
					sidebar.closeIn?.(sessionId, tab.id);
				};
				const more = () => {
					sidebar.closeIn?.(sessionId, tab.id);
					appLayout?.selectPanel?.(PAGE_ID);
				};
				// 「创建工作台」：先在这一页里给几个起点，选一个或者自己说
				const [starting, setStarting] = useState(false);
				const create = () => setStarting(true);
				const startWith = (prompt) => {
					sidebar.closeIn?.(sessionId, tab.id);
					startCreate?.(prompt);
				};
				if (starting && startCreate !== null) {
					const zh = String(t("lang")).startsWith("zh");
					const card = (key, icon, title, pitch, onClick) => h("button", { key, type: "button", className: "qwb-hub-item", onClick }, h("span", { className: "qwb-hub-icon" }, iconFor(icon, 20)), h("span", { className: "qwb-hub-copy" }, h("span", { className: "qwb-hub-name" }, title), h("span", { className: "qwb-hub-pitch" }, pitch)));
					return h("div", { className: "qwb-hub" }, h("div", { className: "qwb-pick-head" }, h("button", { type: "button", className: "qwb-start-back", "aria-label": t("start.back"), onClick: () => setStarting(false) }, iconFor("lucide:chevron-left", 16)), h("span", { className: "qwb-pick-title" }, t("hub.create"))),
						h("div", { className: "qwb-hub-list" },
							card("own", "lucide:pencil", t("start.own"), t("start.ownPitch"), () => startWith(null)),
							h("div", { key: "head", className: "qwb-start-sub" }, t("start.examples")),
							STARTERS.map((x) => card(x.id, x.icon, (zh ? x.zh : x.en)[0], (zh ? x.zh : x.en)[1], () => startWith(x.prompt)))));
				}
				const createItem = startCreate === null ? null : h("button", { type: "button", className: "qwb-hub-item qwb-hub-more", onClick: create }, h("span", { className: "qwb-hub-icon" }, iconFor("lucide:pencil", 18)), h("span", { className: "qwb-hub-copy" }, h("span", { className: "qwb-hub-name" }, t("hub.create")), h("span", { className: "qwb-hub-pitch" }, t("hub.createPitch"))));
				return h("div", { className: "qwb-hub" }, deleteDialog, deleteError ? h(ui.Notice, { tone: "danger", onClose: () => setDeleteError(null) }, t("proj.failed", { message: deleteError })) : null, h("div", { className: "qwb-pick-head" }, h("span", { className: "qwb-pick-title" }, t("hub.title")), h(ui.Tag, { size: "sm", className: "qwb-beta" }, t("beta"))), h("div", { className: "qwb-hub-list" }, usable.map((k) => {
					const row = h("button", { key: k.id, type: "button", className: "qwb-hub-item", onClick: () => go(k) }, h("span", { className: "qwb-hub-icon" }, iconFor(k.icon, 20)), h("span", { className: "qwb-hub-copy" }, h("span", { className: "qwb-hub-name" }, k.label), k.pitch ? h("span", { className: "qwb-hub-pitch" }, k.pitch) : null));
					// 自己做的工作台：右边「编辑」（留快照，开一个改它的会话，页面最上面出编辑栏）
					if (k.user !== true) return row;
					// 自己做的：「⋯」里编辑（只有界面的才能编辑）、在访达中显示、删除（Windows 上删除还不做，见 store/user-trash）
					const canEdit = k.ui === true && startEditFn !== null;
					const more = h(ui.Dropdown, {
						placement: "end",
						trigger: h("button", { type: "button", className: "qwb-hub-more-btn", "aria-label": t("proj.more"), title: t("proj.more") }, iconFor("lucide:ellipsis", 16)),
						items: [
							...canEdit ? [{ key: "edit", label: t("edit.button"), icon: iconFor("lucide:pencil", 16), onSelect: () => {
								sidebar.closeIn?.(sessionId, tab.id);
								void startEditFn?.(k.id)?.catch?.((error) => console.warn("[qiao-workbench] edit", error));
							} }] : [],
							{ key: "reveal", label: t(isWindows ? "store.revealWin" : "store.reveal"), icon: iconFor("lucide:folder-open", 16), onSelect: () => void api("POST", "store/user-reveal", { id: k.id }).catch(() => {}) },
							...isWindows ? [] : ["-", { key: "trash", label: t("store.delete"), icon: iconFor("lucide:trash", 16), danger: true, onSelect: () => setDeleting(k) }]
						]
					});
					return h("div", { key: k.id, className: "qwb-hub-row" }, row, h("div", { className: "qwb-hub-edit" }, more));
				}), hasMore ? h("button", { type: "button", className: "qwb-hub-item qwb-hub-more", onClick: more }, h("span", { className: "qwb-hub-icon" }, iconFor("lucide:plus", 18)), h("span", { className: "qwb-hub-copy" }, h("span", { className: "qwb-hub-name" }, t("hub.more")))) : null, createItem));
			};
		}
		/**
		 * Agent 右栏里工作台页面最上面的一条（用户 12-11：标签右键菜单出不来，入口要看得见）：
		 * 当前项目名 ▾（项目列表、新建、管理）。「编辑」只在工作台列表的「⋯」里（用户 12-11）。在编辑时让位给编辑栏。
		 */
		function ProjectBar({ t, kind, folder, sessionId, onSwitch, onManage }) {
			const tk = unitT(t, kind);
			const info = kindsById.get(kind);
			const editing = react.useSyncExternalStore(editBus.subscribe, () => editBus.get(kind));
			const [list, setList] = useState([]);
			const [naming, setNaming] = useState(false);
			const load = () => void api("GET", `projects?kind=${encodeURIComponent(kind)}&session=${encodeURIComponent(sessionId)}`).then((data) => setList([...data?.projects ?? []].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))), () => {});
			useEffect(load, [kind, folder, sessionId]);
			if (editing || info?.project === false) return null;
			const items = [
				...list.slice(0, 12).map((p) => ({ key: `p:${p.folder}`, label: p.name, icon: p.folder === folder ? iconFor("lucide:check", 14) : h("span", { className: "qwb-bar-blank" }), onSelect: () => p.folder !== folder && onSwitch(p.folder) })),
				...list.length > 0 ? ["-"] : [],
				{ key: "new", label: tk("bar.new"), icon: iconFor("lucide:plus", 14), onSelect: () => setNaming(true) },
				{ key: "manage", label: tk("bar.manage"), icon: iconFor("lucide:folder-open", 14), onSelect: onManage }
			];
			const trigger = h("button", { type: "button", className: "qwb-bar-project", onClick: load }, h("span", { className: "qwb-bar-name" }, baseName(folder)), iconFor("lucide:chevron-down", 14));
			return h("div", { className: "qwb-bar" }, h(ui.Dropdown, { placement: "start", trigger, items }),
				h(NewProjectDialog, { t, kind, open: naming, count: list.length, onCancel: () => setNaming(false), onCreate: async (name) => {
					const data = await api("POST", "create", { kind, session: sessionId, name });
					setNaming(false);
					onSwitch(data.folder);
				} }));
		}
		function makeBody(kind, label, sidebar) {
			return function WorkbenchBody({ useTabInfo, t, sessionId }) {
				const { tab } = useTabInfo();
				const params = tab.navigation?.params ?? {};
				const [picked, setPicked] = useState(null);
				useKinds();
				// 不分项目的工作台（清单 project: false，「手机」）：不选项目，直接开共用文件夹。
				const shared = kindsById.get(kind)?.project === false ? kindsById.get(kind)?.shared ?? null : null;
				const folder = typeof params.folder === "string" && params.folder !== "" ? params.folder : picked ?? shared;
				const onGone = (gone) => {
					for (const other of sidebar.tabsIn?.(sessionId) ?? []) if (other.id !== tab.id && other.kind === tabKindOf(kind) && other.navigation?.params?.folder === gone) sidebar.closeIn?.(sessionId, other.id);
				};
				if (folder === null) return h(Picker, { t, kind, label, sessionId, onGone, onPick: (chosen) => {
					// 选好的项目要记进标签参数（重载后还在、Bot 再打开同一个项目时认得出）：dsh 改不了已开标签的参数，
					// 所以用 openInSidebar 打开（同一个项目已有标签就切过去），再关掉这个空标签。
					if (openInSidebar(sidebar, sessionId, kind, chosen)) sidebar.closeIn?.(sessionId, tab.id);
					else setPicked(chosen);
				} });
				const switchTo = (next) => {
					openInSidebar(sidebar, sessionId, kind, next);
					sidebar.closeIn?.(sessionId, tab.id);
				};
				return h("div", { className: "qwb-body" }, h(ProjectBar, { t, kind, folder, sessionId, onSwitch: switchTo, onManage: () => sidebar.openTabIn?.(sessionId, tabKindOf(kind)) }), h(Editor, { t, kind, label, folder, onClose: () => sidebar.closeIn?.(sessionId, tab.id), where: { session: sessionId }, onMoved: (next) => {
					// 项目改了名：开新文件夹的标签，关掉这个。
					openInSidebar(sidebar, sessionId, kind, next);
					sidebar.closeIn?.(sessionId, tab.id);
				} }));
			};
		}
		function makeTitle(kind, label) {
			return function WorkbenchTitle({ useTabInfo }) {
				const { tab } = useTabInfo();
				const folder = tab.navigation?.params?.folder;
				const projects = kindsById.get(kind)?.project !== false;
				return h(react.Fragment, null, h("span", { className: "qwb-title-icon" }, iconFor(kindsById.get(kind)?.icon, 14)), projects && typeof folder === "string" && folder !== "" ? `${label} · ${baseName(folder)}` : label);
			};
		}
		//#endregion
		//#region 工具卡片
		/** 这次页面里看着跑起来的调用：跑完时自动打开右栏。翻历史看到的（一来就是结果）不自动开。 */
		const seenRunning = new Set();
		const autoOpened = new Set();
		/**
		 * workbench_install 的卡片（lib/install.js）：工具在等用户点时，取这个会话的待确认单子，显示「安装 / 不用」；
		 * 点了以后服务端装好（Bot 的会话再替它打开），工具接着往下走。跑完显示结果一行。
		 */
		function WorkbenchInstallRow(props) {
			const { phase, block, t, sessionId } = props;
			const running = phase !== "result";
			const wanted = String(block?.args?.get?.("id") ?? block?.args?.id ?? "");
			const [ticket, setTicket] = useState(null);
			const [busy, setBusy] = useState(null);
			const [error, setError] = useState(null);
			useEffect(() => {
				if (!running || wanted === "" || !sessionId) return;
				let live = true;
				const poll = () => api("GET", `install/pending?session=${encodeURIComponent(sessionId)}`).then((data) => {
					if (!live) return;
					const found = (data.tickets ?? []).find((x) => x.id === wanted && x.state !== "installed" && x.state !== "declined" && x.state !== "timeout") ?? null;
					setTicket(found);
				}, () => {});
				void poll();
				const timer = setInterval(poll, 1500);
				return () => {
					live = false;
					clearInterval(timer);
				};
			}, [running, wanted, sessionId]);
			const label = ticket?.label ?? kindsById.get(wanted)?.label ?? wanted;
			const icon = iconFor(kindsById.get(wanted)?.icon ?? "lucide:app-window", 14);
			if (running && ticket !== null) {
				// 已经装了、只是这个 Bot 还没打开：卡上说「打开」，不说「安装」。
				const enableOnly = ticket.bot && kindsById.has(wanted);
				const title = enableOnly ? t("install.enableBot", { label }) : t("install.title", { label });
				const sub = [ticket.why, enableOnly ? "" : formatBytes(ticket.size ?? 0)].filter(Boolean).join(" · ");
				const decide = async (yes) => {
					setBusy(yes ? "yes" : "no");
					setError(null);
					try {
						const out = await api("POST", "install/decide", { ticket: ticket.ticket, yes });
						if (out?.state === "failed") setError(out.error ?? "");
						else if (yes) refreshKinds();
					} catch (e) {
						setError(e instanceof Error ? e.message : String(e));
					} finally {
						setBusy(null);
					}
				};
				return h("div", { "data-tool": "qiao-workbench-install", className: "qwb-install" }, h("span", { className: "qwb-install-icon" }, iconFor(kindsById.get(wanted)?.icon ?? "lucide:app-window", 20)), h("div", { className: "qwb-install-text" }, h("div", { className: "qwb-install-title" }, title), sub ? h("div", { className: "qwb-install-sub" }, sub) : null, error || ticket.error ? h("div", { className: "qwb-install-error" }, t("install.failed", { message: error || ticket.error })) : null), h("div", { className: "qwb-install-actions" }, h(ui.Button, { size: "sm", variant: "ghost", disabled: busy !== null, onClick: () => decide(false) }, t("install.no")), h(ui.Button, { size: "sm", variant: "primary", loading: busy === "yes", disabled: busy === "no", onClick: () => decide(true) }, enableOnly ? t("install.enable") : t("install.yes"))));
			}
			const text = running ? "" : textOf(block?.content);
			const failed = !running && (block?.isError === true || Boolean(block?.error));
			const done = /装好了/.test(text);
			const title = running ? t("install.waiting") : wanted === "" ? t("install.listed") : failed ? t("install.failed", { message: "" }).replace(/[:：]\s*$/, "") : done ? t("install.done", { label }) : t("install.declined", { label });
			return h("div", { "data-tool": "qiao-workbench-install", "data-state": running ? "running" : failed ? "error" : "ok", className: "qwb-card" }, h(primitives.DisclosureRow, {
				title: h("span", { className: "qwb-card-line" }, h("span", null, title)),
				icon,
				open: failed,
				expandable: failed,
				onToggle: () => {},
				running,
				children: failed ? h("div", { className: "qwb-card-error" }, text) : null
			}));
		}
		function WorkbenchToolRow(props) {
			const { phase, block, callId, t, sessionId, sidebar } = props;
			const running = phase !== "result";
			if (running && callId) seenRunning.add(callId);
			const text = running ? "" : textOf(block?.content);
			const failed = !running && (block?.isError === true || Boolean(block?.error));
			const target = running || failed ? null : parseResult(text);
			const label = target ? kindsById.get(target.kind)?.label ?? target.kind : kindsById.get(String(block?.args?.get?.("kind") ?? ""))?.label ?? "";
			const [blocked, setBlocked] = useState(false);
			useEffect(() => {
				if (target === null || !callId || !seenRunning.has(callId) || autoOpened.has(callId)) return;
				autoOpened.add(callId);
				// 刚做好的工作台（自己做的）右栏还不认识：先重拉种类表登记上，再打开。
				const go = () => {
					if (!openInSidebar(sidebar, sessionId, target.kind, target.folder)) setBlocked(true);
				};
				if (kindsById.has(target.kind)) go();
				else void Promise.resolve(refreshKinds()).then(go, go);
			}, [target?.kind, target?.folder, callId]);
			const icon = iconFor(kindsById.get(target?.kind)?.icon ?? "lucide:clapperboard", 14);
			const title = running ? t("card.running", { label }) : failed ? t("card.failed") : t("card.done", { label });
			const action = target ? h(ui.Button, { size: "sm", variant: "ghost", onClick: () => {
				const go = () => setBlocked(!openInSidebar(sidebar, sessionId, target.kind, target.folder));
				if (kindsById.has(target.kind)) go();
				else void Promise.resolve(refreshKinds()).then(go, go);
			} }, t("card.show")) : null;
			return h("div", { "data-tool": "qiao-workbench", "data-state": running ? "running" : failed ? "error" : "ok", className: "qwb-card" }, h(primitives.DisclosureRow, {
				title: h("span", { className: "qwb-card-line" }, h("span", null, title), target ? h("span", { className: "qwb-card-name" }, baseName(target.folder)) : null),
				icon,
				open: failed,
				expandable: failed,
				onToggle: () => {},
				running,
				children: failed ? h("div", { className: "qwb-card-error" }, text) : null
			}), action, blocked ? h("span", { className: "qwb-card-note" }, t("card.noSidebar")) : null);
		}
		//#endregion
		//#region Bot 页（dsh-qiao-bot 的插槽，见它的 SLOTS.md；设计稿 §12）
		/** 本插件在 Bot 设置里的命名空间：`bot.plugins["qiao-workbench"] = { kinds: ["video"], suggested: ["video"] }`。 */
		const BOT_NS = "qiao-workbench";
		const BOT_SIDE_KEY = "qiao-workbench";
		/** 已经补开过右栏的 AI 编辑（「bot:<id>|工作台|开始时间」）：每次编辑只补一次。 */
		const caughtEdits = new Set();
		/** 这个 Bot 开了的、运行环境也装好了的工作台。 */
		function botKinds(bot) {
			const value = bot?.plugins?.[BOT_NS];
			return (Array.isArray(value?.kinds) ? value.kinds : []).filter((id) => kindsById.get(id)?.ok);
		}
		/**
		 * 每个 Bot 右栏里开着的项目（私聊和群里共用，按 Bot 记在 localStorage）：`{ list: [{ kind, folder }], active: folder|null }`。
		 */
		const botTabs = (() => {
			const listeners = new Set();
			const nudges = new Map();
			const cache = new Map();
			const keyOf = (botId) => `qiao.workbench.bot.${botId}`;
			const read = (botId) => {
				if (cache.has(botId)) return cache.get(botId);
				let value = { list: [], active: null };
				try {
					const raw = JSON.parse(localStorage.getItem(keyOf(botId)) ?? "null");
					if (raw && Array.isArray(raw.list)) value = { list: raw.list.filter((x) => typeof x?.kind === "string" && typeof x?.folder === "string").slice(0, 12), active: typeof raw.active === "string" ? raw.active : null };
				} catch {}
				cache.set(botId, value);
				return value;
			};
			const write = (botId, value) => {
				cache.set(botId, value);
				try {
					localStorage.setItem(keyOf(botId), JSON.stringify(value));
				} catch {}
				for (const fn of listeners) fn();
			};
			return {
				get: read,
				subscribe(fn) {
					listeners.add(fn);
					return () => listeners.delete(fn);
				},
				add(botId, kind, folder) {
					const now = read(botId);
					const list = now.list.some((x) => x.folder === folder) ? now.list : [...now.list, { kind, folder }].slice(-12);
					write(botId, { list, active: folder });
				},
				/**
				 * 点了 Bot 交来的项目文件（文件打开器）：切到这个项目，右栏退出「选项目」，编辑器闪一下
				 * （用户 12-10：项目本来就开着时，点了看起来没反应）。nudge 不存盘。
				 */
				reveal(botId, kind, folder) {
					nudges.set(botId, (nudges.get(botId) ?? 0) + 1);
					this.add(botId, kind, folder);
				},
				nudgeOf: (botId) => nudges.get(botId) ?? 0,
				show(botId, folder) {
					write(botId, { ...read(botId), active: folder });
				},
				remove(botId, folder) {
					const now = read(botId);
					const list = now.list.filter((x) => x.folder !== folder);
					write(botId, { list, active: now.active === folder ? list.at(-1)?.folder ?? null : now.active });
				}
			};
		})();
		const useBotTabs = (botId) => react.useSyncExternalStore((fn) => botTabs.subscribe(fn), () => botTabs.get(botId));
		/** Bot 刚用 workbench_open 打开的项目（node 半边记着）：Bot 页开着时每 3 秒取一次，有新的就加标签、打开右栏。 */
		/** query：bot=…&scope=own（Bot 私聊页，群里的不要）或 room=…（群页）；空串不轮询。 */
		function useBotOpens(query, onOpen) {
			const handler = useRef(onOpen);
			handler.current = onOpen;
			useEffect(() => {
				if (!query) return;
				let since = null;
				let live = true;
				let timer = null;
				const poll = async () => {
					try {
						const data = await api("GET", `bot-events?${query}${since === null ? "" : `&since=${since}`}`);
						if (!live) return;
						// 第一次只记下位置：页面打开以前的不算。
						if (since !== null) for (const event of data.events ?? []) handler.current(event);
						since = data.seq ?? since ?? 0;
					} catch {}
				};
				// 窗口隐藏时停，回来时先取一次再接着取（和 Bot 页其他轮询一样）。
				const run = () => {
					clearInterval(timer);
					timer = null;
					if (typeof document !== "undefined" && document.hidden) return;
					void poll();
					timer = setInterval(poll, 3e3);
				};
				run();
				document.addEventListener?.("visibilitychange", run);
				return () => {
					live = false;
					clearInterval(timer);
					document.removeEventListener?.("visibilitychange", run);
				};
			}, [query]);
		}
		/** 顶栏的「工作台」（qiao.bot.head.tools）：这个 Bot 开了工作台才显示；开关右栏（qiao.bot.sides）。 */
		/**
		 * 现在开着的 Bot 私聊页（顶栏按钮在就是）：Bot 页上点项目里的文件时（文件打开器），开到这个 Bot 的右栏。
		 */
		let botPage = null;
		/**
		 * 文件打开器（dsh-qiao-bot SLOTS.md「打开文件」）：点的是这个 Bot 打开了的某种工作台的项目里的文件（…/剪辑/<项目>/film.html），
		 * 在右栏打开那个项目（用户 12-10：film.html 当成文件预览，一片空白）。别的不认领。
		 */
		/** page：{ kinds, tabsKeyFor(kind) → 标签存在哪（Bot 页：Bot 自己；群页：群 + 做这种工作台的成员）, onReveal?(kind), side }。 */
		/**
		 * 路径是不是某种工作台的项目里的文件（…/剪辑/<项目>/film.html#shot1）：回 { kind, folder, link }（link 是项目里的
		 * 相对路径加 # 后面的，交给编辑器打开；光是 film.html 时空串：打开项目就是它）；不是回 null。kinds 是要认的种类。
		 */
		function projectPath(path, kinds) {
			if (typeof path !== "string") return null;
			const parts = path.split(/[\\/]/);
			const sep = path.includes("\\") && !path.includes("/") ? "\\" : "/";
			for (const kind of kinds) {
				const folderName = kindsById.get(kind)?.folder;
				if (!folderName) continue;
				const at = parts.lastIndexOf(folderName, parts.length - 2);
				if (at <= 0 || at + 1 >= parts.length || parts[at + 1] === "") continue;
				const folder = parts.slice(0, at + 2).join(sep);
				const hash = path.indexOf("#");
				const inner = parts.slice(at + 2).join("/").replace(/#.*$/, "");
				const link = inner + (hash === -1 ? "" : path.slice(hash));
				return { kind, folder, link: link === "film.html" ? "" : link };
			}
			return null;
		}
		function openProjectFile(path, page = botPage) {
			if (page === null) return false;
			for (const kind of page.kinds) {
				const at = projectPath(path, [kind]);
				if (at === null) continue;
				const key = page.tabsKeyFor ? page.tabsKeyFor(kind, at.folder) : page.botId;
				if (!key) continue;
				// 项目里的那个文件，加上 # 后面的（#t=2.3）：交给编辑器打开。
				if (at.link !== "") editorLinks.push(at.folder, at.link);
				page.onReveal?.(kind, at.folder);
				botTabs.reveal(key, kind, at.folder);
				page.side?.open?.(BOT_SIDE_KEY);
				return true;
			}
			return false;
		}
		/**
		 * 聊天里点了引用卡片（dsh-qiao-composer 发 qiao:ref-open）：link 是某种工作台的项目里的文件时打开它。
		 * Bot 页、群页（where.chat）：在这一页的右栏（openProjectFile）；Agent（where.session）：在那个会话的右栏。
		 */
		function applyRefOpen(detail, sidebar) {
			if (detail === null || typeof detail !== "object" || detail.handled) return false;
			const link = detail.ref?.link;
			if (typeof link !== "string" || link === "") return false;
			if (typeof detail.where?.chat === "string") {
				if (openProjectFile(link)) detail.handled = true;
				return detail.handled === true;
			}
			const sessionId = detail.where?.session;
			if (typeof sessionId !== "string" || sessionId === "") return false;
			const at = projectPath(link, [...kindsById.keys()]);
			if (at === null) return false;
			if (at.link !== "") editorLinks.push(at.folder, at.link);
			if (openInSidebar(sidebar, sessionId, at.kind, at.folder)) detail.handled = true;
			return detail.handled === true;
		}
		/** 顶栏按钮：Bot 私聊页（只看这个 Bot 的）和群页（看各成员的，用户 12-10）各一种。 */
		function BotHeadButton(props) {
			return props.kind === "room" ? h(RoomHeadButton, props) : h(BotOwnHeadButton, props);
		}
		function BotOwnHeadButton({ t, kind, bot, Button, side }) {
			useKinds();
			const botId = kind === "bot" ? bot?.id ?? null : null;
			const kindsKey = botKinds(bot).join(",");
			useEffect(() => {
				if (botId === null) return;
				const mine = { botId, kinds: botKinds(bot), tabsKeyFor: () => botId, side };
				botPage = mine;
				return () => {
					if (botPage === mine) botPage = null;
				};
			}, [botId, kindsKey, side]);
			// 没开工作台的 Bot 也轮询：它第一次做工作台时，宿主给它打开的事件早于页面知道它有工作台（12-12 预览：右栏没开）。
			// 只要它私聊里的：群里的活在群页的工作台里看。
			const watching = botId !== null;
			const openEvent = (event) => {
				if (botId === null) return;
				projectOwners.set(event.folder, event.botId);
				botTabs.add(botId, event.kind, event.folder);
				side?.open?.(BOT_SIDE_KEY);
			};
			useBotOpens(watching ? `bot=${encodeURIComponent(botId)}&scope=own` : "", openEvent);
			// 兜底（12-12 预览：开始编辑时的打开事件没接住，右栏没开）：种类表说这个聊天开始改某个工作台了，就从头翻一遍
			// 宿主留着的打开事件，取这个工作台最近的那条打开。每个工作台每次进编辑只翻一次。
			const chat = botId === null ? null : `bot:${botId}`;
			const editingHere = react.useSyncExternalStore(editBus.subscribe, () => chat === null ? "" : [...kindsById.keys()].filter((k) => editBus.get(k) && editBus.ownerOf(k) === chat).sort().join(","));
			const openRef = useRef(openEvent);
			openRef.current = openEvent;
			useEffect(() => {
				if (botId === null || !editingHere) return;
				// 只补 AI 自己开始的编辑（用户点「编辑」的那边自己开了项目），只认这次编辑开始以后的事件（不翻出几天前的项目）；
				// 每次编辑只补一次，记在模块里：用户关了右栏、切走再回来不再弹开（复审 12-12）。
				const fresh = editingHere.split(",").filter((kind) => !editBus.manual(kind) && !caughtEdits.has(`${chat}|${kind}|${kindsById.get(kind)?.editAt ?? 0}`));
				if (fresh.length === 0) return;
				for (const kind of fresh) caughtEdits.add(`${chat}|${kind}|${kindsById.get(kind)?.editAt ?? 0}`);
				while (caughtEdits.size > 200) caughtEdits.delete(caughtEdits.values().next().value);
				void api("GET", `bot-events?bot=${encodeURIComponent(botId)}&scope=own&since=0`).then((data) => {
					for (const kind of fresh) {
						const from = (kindsById.get(kind)?.editAt ?? 0) - 5e3;
						const last = [...(data?.events ?? [])].reverse().find((e) => e.kind === kind && (e.at ?? 0) >= from);
						if (last) openRef.current(last);
					}
				}, () => {});
			}, [botId, editingHere]);
			if (botId === null || botKinds(bot).length === 0 || !Button) return null;
			// 只开了一种工作台：按钮就叫它的名字、用它的图标（「剪辑」）；开了几种还叫「工作台」（用户 12-10）。
			const only = botKinds(bot).length === 1 ? kindsById.get(botKinds(bot)[0]) ?? null : null;
			return h(Button, { label: only?.label ?? t("bot.head"), pressed: side?.current === BOT_SIDE_KEY, onClick: () => side?.toggle?.(BOT_SIDE_KEY) }, iconFor(only?.icon ?? "lucide:app-window", 16));
		}
		/**
		 * 群页的工作台（用户 12-10）：各成员在自己的会话里用自己的工作台，群页右栏统一看。成员 = 群里开了工作台的 Bot。
		 * 标签按「群 + 成员」记（roomTabsKey），项目在群的文件夹里；选中哪个成员也按群记（roomPick）。
		 */
		const roomTabsKey = (roomId, botId) => `room:${roomId}:${botId}`;
		/**
		 * 项目是哪个 Bot 打开的（Bot 用 workbench_open 打开时记下，存本机）：群页上点项目文件时算到它名下，不按当前选中的猜
		 * （用户 12-10：剪辑师的项目跑到了动效师那里）。最多记 200 个。
		 */
		const projectOwners = (() => {
			const KEY = "qiao.workbench.owners";
			let map = null;
			const load = () => {
				if (map !== null) return map;
				try {
					const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}");
					map = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
				} catch {
					map = {};
				}
				return map;
			};
			return {
				get: (folder) => load()[folder] ?? null,
				set(folder, botId) {
					const now = load();
					if (now[folder] === botId) return;
					delete now[folder];
					now[folder] = botId;
					const keys = Object.keys(now);
					for (const old of keys.slice(0, Math.max(0, keys.length - 200))) delete now[old];
					try {
						localStorage.setItem(KEY, JSON.stringify(now));
					} catch {}
				}
			};
		})();
		const roomPick = (() => {
			const picked = new Map();
			const recent = new Map();
			const listeners = new Set();
			let version = 0;
			const changed = () => {
				version += 1;
				for (const fn of listeners) fn();
			};
			return {
				get: (roomId) => picked.get(roomId) ?? null,
				set(roomId, botId) {
					if (picked.get(roomId) === botId) return;
					picked.set(roomId, botId);
					changed();
				},
				/** 成员刚在群里打开了项目：记下时间（成员旁边的小点）。 */
				touch(roomId, botId) {
					recent.set(`${roomId}:${botId}`, Date.now());
					changed();
				},
				busy: (roomId, botId) => Date.now() - (recent.get(`${roomId}:${botId}`) ?? 0) < 30 * 60e3,
				subscribe(fn) {
					listeners.add(fn);
					return () => listeners.delete(fn);
				},
				version: () => version
			};
		})();
		const useRoomPick = () => react.useSyncExternalStore(roomPick.subscribe, roomPick.version);
		const roomPeople = (members) => (members ?? []).map((m) => m?.bot ?? m).filter((b) => b && typeof b.id === "string" && botKinds(b).length > 0);
		function RoomHeadButton({ t, room, members, Button, side }) {
			useKinds();
			const people = roomPeople(members);
			const roomId = room?.id ?? null;
			const peopleKey = people.map((b) => `${b.id}:${botKinds(b).join("+")}`).join(",");
			useEffect(() => {
				if (roomId === null || people.length === 0) return;
				// 群页上点项目里的文件：算在做这种工作台的成员名下（选中的那个优先）。
				const chooser = (kind, folder) => {
					// 先看是谁打开的这个项目；不知道再按选中的、再按第一个做这种工作台的。
					const owner = folder ? people.find((b) => b.id === projectOwners.get(folder) && botKinds(b).includes(kind)) : null;
					if (owner) return owner.id;
					const picked = people.find((b) => b.id === roomPick.get(roomId) && botKinds(b).includes(kind));
					return (picked ?? people.find((b) => botKinds(b).includes(kind)))?.id ?? null;
				};
				const mine = {
					kinds: [...new Set(people.flatMap((b) => botKinds(b)))],
					tabsKeyFor: (kind, folder) => {
						const id = chooser(kind, folder);
						return id ? roomTabsKey(roomId, id) : null;
					},
					onReveal: (kind, folder) => {
						const id = chooser(kind, folder);
						if (id) roomPick.set(roomId, id);
					},
					side
				};
				botPage = mine;
				return () => {
					if (botPage === mine) botPage = null;
				};
			}, [roomId, peopleKey, side]);
			// 群里的成员打开了项目：记到它的标签、选中它；右栏开着就看得到，关着不弹出来（不打扰）。
			useBotOpens(roomId !== null ? `room=${encodeURIComponent(roomId)}` : "", (event) => {
				// 不按 people 筛：Bot 在群里第一次做工作台时，事件早于它出现在 people 里（还没开工作台）。宿主只回这个群里的。
				projectOwners.set(event.folder, event.botId);
				botTabs.add(roomTabsKey(roomId, event.botId), event.kind, event.folder);
				roomPick.touch(roomId, event.botId);
				roomPick.set(roomId, event.botId);
			});
			if (roomId === null || people.length === 0 || !Button) return null;
			return h(Button, { label: t("bot.head"), pressed: side?.current === BOT_SIDE_KEY, onClick: () => side?.toggle?.(BOT_SIDE_KEY) }, iconFor("lucide:app-window", 16));
		}
		/** 右栏里选项目：这个 Bot 开了的每种工作台，列 Bot 工作目录下的项目，或新建。 */
		function BotPicker({ t, bot, kinds, onPick, room = null, tabsKey = bot.id, where = room ? { chat: `room:${room}` } : { chat: `bot:${bot.id}` } }) {
			const [state, setState] = useState({ lists: null, error: null });
			const [busy, setBusy] = useState(null);
			const [version, setVersion] = useState(0);
			useEffect(() => {
				let live = true;
				const inRoom = room ? `&room=${encodeURIComponent(room)}` : "";
				Promise.all(kinds.map((kind) => api("GET", `projects?kind=${encodeURIComponent(kind)}&bot=${encodeURIComponent(bot.id)}${inRoom}`).then((data) => [kind, data.projects ?? [], Array.isArray(data.rooms) ? data.rooms : []]))).then((pairs) => {
					if (live) setState({ lists: pairs, error: null });
				}, (error) => {
					if (live) setState({ lists: null, error: error instanceof Error ? error.message : String(error) });
				});
				return () => {
					live = false;
				};
			}, [bot.id, kinds.join(","), version, room]);
			// 新建：先起名字（同 Picker）
			const [naming, setNaming] = useState(null);
			const create = (kind) => setNaming(kind);
			const createNamed = async (name) => {
				const kind = naming;
				const data = await api("POST", "create", { kind, bot: bot.id, ...room ? { room } : {}, name });
				setNaming(null);
				onPick(kind, data.folder);
			};
			// 「编辑」（§16 第 5 条）：进编辑模式，打开最近的项目（没有就建「我的<工作台>」）。
			const [editError, setEditError] = useState(null);
			const edit = async (kind) => {
				setEditError(null);
				setBusy(kind);
				try {
					await startBotEdit(kind, where, t);
					const latest = [...((state.lists ?? []).find(([k]) => k === kind)?.[1] ?? [])].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))[0];
					const info = kindsById.get(kind);
					const folder = info?.project === false ? info.shared ?? null : latest?.folder ?? (await api("POST", "create", { kind, bot: bot.id, ...room ? { room } : {}, name: t("create.first", { name: info?.unit || info?.label || kind }) })).folder;
					if (folder) onPick(kind, folder);
				} catch (error) {
					setEditError(error instanceof Error ? error.message : String(error));
				} finally {
					setBusy(null);
				}
			};
			const kindMenu = (kind) => !botEditable(kindsById.get(kind), chatOfWhere(where)) ? null : h(ui.Dropdown, {
				placement: "end",
				trigger: h("button", { type: "button", className: "qwb-room-more", "aria-label": t("pick.more"), title: t("pick.more") }, iconFor("lucide:ellipsis", 14)),
				items: [{ key: "edit", label: t("edit.menu"), icon: iconFor("lucide:pencil-ruler", 14), onSelect: () => void edit(kind) }]
			});
			const createRow = h("div", { className: "qwb-empty-actions" }, h(ui.Button, { size: "sm", variant: "ghost", icon: iconFor("lucide:pencil", 14), onClick: () => askCreateIn(where, t) }, t("hub.create")));
			const errorRow = editError ? h(ui.Notice, { tone: "danger" }, t("edit.failed", { message: editError })) : null;
			const nameDialog = naming === null ? null : h(NewProjectDialog, { t, kind: naming, open: true, count: (state.lists ?? []).find(([k]) => k === naming)?.[1]?.length ?? 0, onCancel: () => setNaming(null), onCreate: createNamed });
			if (state.error !== null) return h("div", { className: "qwb-pick" }, h(ui.Notice, { tone: "danger" }, t("pick.failed", { message: state.error })));
			if (state.lists === null) return h("div", { className: "qwb-center" }, h(ui.Spinner, null));
			// 一个项目都没有：居中，说一句、给「新建」（开了几种就几个按钮）。
			if (state.lists.every(([, list, rooms]) => list.length === 0 && rooms.length === 0)) {
				const only = state.lists.length === 1 ? state.lists[0][0] : null;
				const title = only !== null ? unitT(t, only)("pick.emptyKind", { label: kindsById.get(only)?.label ?? only }) : t("pick.empty");
				const actions = h("div", { className: "qwb-empty-actions" }, state.lists.map(([kind]) => h(ui.Button, { key: kind, variant: "primary", icon: iconFor("lucide:plus", 14), loading: busy === kind, onClick: () => create(kind) }, only !== null ? unitT(t, kind)("pick.new") : unitT(t, kind)("pick.newKind", { label: kindsById.get(kind)?.label ?? kind }))));
				return h("div", { className: "qwb-center" }, h(ui.Empty, { icon: iconFor(kindsById.get(only)?.icon ?? "lucide:app-window", 28), title, action: h(react.Fragment, null, actions, h("div", { className: "qwb-empty-actions" }, state.lists.map(([kind]) => kindMenu(kind))), createRow) }), errorRow, nameDialog);
			}
			const grid = (kind, list, withNew) => h(ProjectGrid, {
				t,
				kind,
				scope: { bot: bot.id },
				projects: list,
				onOpen: (folder) => onPick(kind, folder),
				onCreate: withNew ? () => create(kind) : null,
				creating: busy === kind,
				onChanged: () => setVersion((v) => v + 1),
				onGone: (folder) => botTabs.remove(tabsKey, folder)
			});
			return h("div", { className: "qwb-pick" }, state.lists.map(([kind, list, rooms]) => {
				const label = kindsById.get(kind)?.label ?? kind;
				const n = list.length + rooms.reduce((sum, room) => sum + room.projects.length, 0);
				// Bot 自己的项目在前（第一张是「新建」）；它在各群里建的（在群的文件夹里）按群分开列在后面。
				return h("section", { key: kind, className: "qwb-pick-group" }, h("div", { className: "qwb-pick-head" }, h("span", { className: "qwb-pick-title" }, unitT(t, kind)("pick.title", { label })), n > 0 ? h("span", { className: "qwb-pick-count" }, t("pick.count", { n })) : null, kindMenu(kind)), grid(kind, list, true), rooms.map((room) => h("div", { key: room.roomId, className: "qwb-pick-room" }, h("div", { className: "qwb-pick-room-name" }, t("pick.inRoom", { name: room.name })), grid(kind, room.projects, false))));
			}), errorRow, createRow, nameDialog);
		}
		/**
		 * Bot 页、群页的右栏（qiao.bot.sides，key qiao-workbench）。Bot 页：这个 Bot 的；群页：选中成员在这个群里的（RoomWorkbenchSide）。
		 */
		function BotWorkbenchSide(props) {
			if (props.kind === "room") return h(RoomWorkbenchSide, props);
			const { t, bot, SidePane, side } = props;
			useKinds();
			const kinds = botKinds(bot);
			return h(WorkbenchPane, { t, tabsKey: bot.id, kinds, SidePane, side, where: { chat: `bot:${bot.id}` }, picker: (onPick) => h(BotPicker, { t, bot, kinds, onPick }) });
		}
		/** 群页：上面一排成员（开了工作台的 Bot，正在用的带小点），点谁看谁；下面是它在这个群里开着的项目和编辑器。 */
		function RoomWorkbenchSide({ t, room, members, SidePane, side }) {
			useKinds();
			useRoomPick();
			// 各成员的标签变了（成员在群里打开了项目）：成员条跟着变。
			const [, bump] = useState(0);
			useEffect(() => botTabs.subscribe(() => bump((n) => n + 1)), []);
			const people = roomPeople(members);
			const frame = (body) => SidePane ? h(SidePane, { title: t("bot.side"), icon: iconFor("lucide:app-window", 14), onClose: () => side?.close?.() }, body) : body;
			if (!room || people.length === 0) return frame(h("div", { className: "qwb-center" }, h(ui.Empty, { icon: iconFor("lucide:app-window", 28), title: t("room.none") })));
			// 成员条只放在这个群里正在干活的（最近 30 分钟用 workbench_open 打开过项目）；你看过留下的标签不算（用户 12-10：
			// 都没在工作却显示动效师）。没活的收在最后的「＋」里；你点过的那个总在条上。
			const pickedId = roomPick.get(room.id);
			const working = (b) => roomPick.busy(room.id, b.id);
			const shown = people.filter((b) => working(b) || b.id === pickedId);
			const others = people.filter((b) => !shown.includes(b));
			const faceOf = (b) => h("span", { className: "qwb-room-face", "aria-hidden": true }, iconFor(kindsById.get(botKinds(b)[0])?.icon ?? "lucide:app-window", 12));
			if (shown.length === 0) {
				// 谁都还没有活：列出开了工作台的成员，点谁看谁。
				return frame(h("div", { className: "qwb-center" }, h(ui.Empty, { icon: iconFor("lucide:app-window", 28), title: t("room.idle"), action: h("div", { className: "qwb-empty-actions" }, people.map((b) => h(ui.Button, { key: b.id, size: "sm", variant: "secondary", icon: faceOf(b), onClick: () => roomPick.set(room.id, b.id) }, b.name))) })));
			}
			const current = shown.find((b) => b.id === pickedId) ?? shown[0];
			const kinds = botKinds(current);
			const tabsKey = roomTabsKey(room.id, current.id);
			const more = others.length === 0 ? null : h(ui.Dropdown, {
				placement: "start",
				trigger: h("button", { type: "button", className: "qwb-room-more", "aria-label": t("room.more"), title: t("room.more") }, iconFor("lucide:plus", 14)),
				items: others.map((b) => ({ key: b.id, label: b.name, icon: faceOf(b), onSelect: () => roomPick.set(room.id, b.id) }))
			});
			const strip = h("div", { className: "qwb-room-members", role: "tablist", "aria-label": t("room.members"), ref: (el) => {
				scrollStrip(el);
				revealActive(el, current.id);
			} }, shown.map((b) => h("button", { key: b.id, type: "button", role: "tab", className: "qwb-room-member", "aria-selected": b.id === current.id, "data-active": b.id === current.id ? "" : undefined, title: b.name, onClick: () => roomPick.set(room.id, b.id) }, faceOf(b), h("span", { className: "qwb-room-name" }, b.name), roomPick.busy(room.id, b.id) ? h("span", { className: "qwb-room-dot", "aria-label": t("room.busy") }) : null)), more);
			// 不按成员换 key：换成员时右栏（和它的「放大」）不重新挂，只换里面的（用户 12-10：放大后切换成员，左侧栏又出来了）。
			return h(WorkbenchPane, { t, tabsKey, kinds, SidePane, side, where: room ? { chat: `room:${room.id}` } : null, above: strip, picker: (onPick) => h(BotPicker, { t, bot: current, kinds, room: room.id, tabsKey, onPick }) });
		}		/**
		 * 横着排的一条（成员、项目标签）：放不下时滚动（用户 12-10）。鼠标滚轮竖着滚也横着走；两头还有东西时淡出提示；
		 * 选中的那个滚进来。ref 回调，挂一次。
		 */
		const stripsBound = new WeakSet();
		function scrollStrip(el) {
			if (!el || stripsBound.has(el)) return;
			stripsBound.add(el);
			const mark = () => {
				el.toggleAttribute("data-more-start", el.scrollLeft > 2);
				el.toggleAttribute("data-more-end", el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
			};
			el.addEventListener("wheel", (event) => {
				if (el.scrollWidth <= el.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
				el.scrollLeft += event.deltaY;
				event.preventDefault();
			}, { passive: false });
			el.addEventListener("scroll", mark, { passive: true });
			if (typeof ResizeObserver === "function") new ResizeObserver(mark).observe(el);
			mark();
		}
		/** 选中的换了（key）才把它（data-active）滚进来：别的时候重画不动用户滚到的位置。 */
		function revealActive(el, key) {
			if (!el || el.dataset.revealed === String(key)) return;
			el.dataset.revealed = String(key);
			el.querySelector?.("[data-active]")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
		}
		const nudgesSeen = new Map();
		/** 右栏本体：上面是开着的项目标签和「+」，下面是编辑器（开过的都留着，切换不重载）。above：标题栏里放的别的（群页的成员）。 */
		function WorkbenchPane({ t, tabsKey, kinds, SidePane, side, where = null, picker, above = null }) {
			const state = useBotTabs(tabsKey);
			const [picking, setPicking] = useState(false);
			// 换了成员（群页）：回到它的项目，不停在上一个的「选项目」。
			useEffect(() => setPicking(false), [tabsKey]);
			// 点了项目里的文件（botTabs.reveal）：退出「选项目」，编辑器闪一下。
			const nudge = botTabs.nudgeOf(tabsKey);
			const [flash, setFlash] = useState(false);
			useEffect(() => {
				// 每次 reveal 只闪一回（右栏关了再开、重新挂上时不再闪）。
				if (nudge === 0 || nudgesSeen.get(tabsKey) === nudge) return;
				nudgesSeen.set(tabsKey, nudge);
				setPicking(false);
				setFlash(true);
				const timer = setTimeout(() => setFlash(false), 900);
				return () => clearTimeout(timer);
			}, [nudge]);
			const showPicker = picking || state.active === null || !state.list.some((x) => x.folder === state.active);
			const strip = h("div", { className: "qwb-bot-tabs", role: "tablist", ref: (el) => {
				scrollStrip(el);
				revealActive(el, showPicker ? "+" : state.active);
			} }, state.list.map((x) => h("div", { key: x.folder, className: "qwb-bot-tab", "data-active": !showPicker && x.folder === state.active ? "" : undefined }, h("button", { type: "button", role: "tab", "aria-selected": !showPicker && x.folder === state.active, title: x.folder, onClick: () => {
				setPicking(false);
				botTabs.show(tabsKey, x.folder);
			} }, iconFor(kindsById.get(x.kind)?.icon, 14), h("span", null, baseName(x.folder))), h("button", { type: "button", className: "qwb-bot-tab-x", "aria-label": t("bot.closeTab"), onClick: () => botTabs.remove(tabsKey, x.folder) }, iconFor("lucide:x", 12)))), h("button", { type: "button", className: "qwb-bot-tab-add", "aria-label": t("bot.new"), title: t("bot.new"), "data-active": showPicker ? "" : undefined, onClick: () => setPicking(true) }, iconFor("lucide:plus", 14)));
			const editors = state.list.map((x) => h("div", { key: x.folder, className: "qwb-bot-pane", hidden: showPicker || x.folder !== state.active }, h(Editor, { t, kind: x.kind, label: kindsById.get(x.kind)?.label ?? x.kind, folder: x.folder, onClose: () => botTabs.remove(tabsKey, x.folder), where, onMoved: (next) => {
				// 项目改了名：换成新文件夹的标签（add 会把它设成当前的），旧的拿掉。
				botTabs.add(tabsKey, x.kind, next);
				botTabs.remove(tabsKey, x.folder);
			} })));
			const body = kinds.length === 0 ? h("div", { className: "qwb-center" }, h(ui.Empty, { icon: iconFor("lucide:app-window", 28), title: t("bot.noKinds"), action: chatOfWhere(where) === null ? null : h(ui.Button, { size: "sm", variant: "ghost", icon: iconFor("lucide:pencil", 14), onClick: () => askCreateIn(where, t) }, t("hub.create")) })) : h(react.Fragment, null, showPicker ? picker((kind, folder) => {
				setPicking(false);
				botTabs.add(tabsKey, kind, folder);
			}) : null, editors);
			// 项目标签放进右栏的标题栏（SidePane 的 head，用户 12-10：顶上太空）；没开着项目时标题栏照常写工作台的名字。
			// 没有 SidePane（老的 Bot 页）时标签栏还是单独一行。
			// 群页：标题栏放成员，项目标签另起一行。
			const inHead = Boolean(SidePane) && state.list.length > 0 && above === null;
			const content = h("div", { className: "qwb-bot-side" }, state.list.length > 0 && !inHead ? strip : null, h("div", { className: "qwb-bot-body", "data-flash": flash ? "" : undefined }, body));
			// 剪辑这类编辑器要宽：默认占并排区域的 60%（聊天至少留 360，由 SidePane 夹住）；用户拖过的宽度优先（用户 12-10）。
			// 标题：当前标签的工作台（「剪辑」）；在选项目时，只开了一种就是它，几种就叫「工作台」。
			const activeKind = !showPicker ? state.list.find((x) => x.folder === state.active)?.kind : kinds.length === 1 ? kinds[0] : null;
			const titled = activeKind ? kindsById.get(activeKind) ?? null : null;
			return SidePane ? h(SidePane, { title: titled?.label ?? t("bot.side"), icon: inHead || above ? null : iconFor(titled?.icon ?? "lucide:app-window", 14), head: above ?? (inHead ? strip : null), expandable: true, onClose: () => side?.close?.(), defaultWidth: (splitWidth) => Math.round(splitWidth * 0.6) }, content) : content;
		}
		/** Bot 和哪种工作台对得上：身份（名字、角色、说明、专家预设）里有这种工作台的关键词（workbench.json 的 hints）。 */
		function matchesBot(kind, bot) {
			const who = [bot?.name, bot?.role, bot?.instructions, bot?.expert, bot?.template].filter((x) => typeof x === "string").join("\n");
			return (kind.hints ?? []).some((word) => typeof word === "string" && word !== "" && who.includes(word));
		}
		/**
		 * 云端目录的一份缓存（GET store，一小时最多拉一次）：身份提示条要知道还没装的工作台。改了时通知（useCatalog）。
		 */
		const catalog = { items: null, at: 0, loading: null, listeners: new Set(), version: 0 };
		function catalogChanged() {
			catalog.version += 1;
			for (const fn of catalog.listeners) fn();
		}
		function loadCatalog(force = false) {
			if (!force && (catalog.loading || catalog.items !== null && Date.now() - catalog.at < 3600e3)) return catalog.loading;
			catalog.loading = api("GET", "store").then((data) => {
				catalog.items = data.items ?? [];
				catalog.at = Date.now();
				catalogChanged();
			}, () => {}).finally(() => {
				catalog.loading = null;
			});
			return catalog.loading;
		}
		const useCatalog = () => react.useSyncExternalStore((fn) => (catalog.listeners.add(fn), () => catalog.listeners.delete(fn)), () => catalog.version);
		/**
		 * 开发版调试菜单（dsh-qiao-devmenu 的 __qiaoDebug）改的假状态：storeView 罩在「工作台」页「全部」的列表上，
		 * suggestInstall 让 Bot 页一定出「安装」提议。发布版没有调试菜单，这里一直是空的。
		 */
		const debugState = { storeView: null, suggestInstall: false };
		function debugChanged() {
			kindsChanged();
			catalogChanged();
		}
		/**
		 * Bot 主动提议（用户 12-10）：Bot 的身份和某种工作台对得上、还没开、也没问过，就在这个 Bot 的聊天上方用它的口吻问一句
		 * （qiao.bot.banners）。「打开」开启并打开右栏；「不用」记下来，不再问。只在私聊页、可写时出现，一次只问一种。
		 */
		function BotSuggest(props) {
			const { kind, bot, settings, readOnly } = props;
			// 宿主看出来的重复工作（设计稿 §17）：有就先提它，没有再看身份对得上的现成工作台。
			const [made, setMade] = useState(null);
			const botId = kind === "bot" && bot && !readOnly ? bot.id : null;
			useEffect(() => {
				setMade(null);
				if (botId === null) return;
				let live = true;
				const load = () => void api("GET", `suggest?bot=${encodeURIComponent(botId)}`).then((data) => live && setMade(data?.suggestion ?? null), () => {});
				load();
				const timer = setInterval(load, 120e3);
				return () => {
					live = false;
					clearInterval(timer);
				};
			}, [botId]);
			if (botId !== null && settings && made !== null) return h(MadeSuggest, { ...props, suggestion: made, onDone: () => setMade(null) });
			return h(KindSuggest, props);
		}
		/**
		 * §17 的提示条：「做一个」由页面替用户发一句宿主拼好的话（名字宿主清洗过），提议内容作为引用附上（引用不算用户的话）；
		 * 现成的对得上：「打开」给这个 Bot 打开、开右栏。「不用了」：宿主记下这批，不再提。
		 */
		function MadeSuggest({ t, bot, settings, side, suggestion, onDone }) {
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			const existing = suggestion.match === "existing" && typeof suggestion.id === "string";
			const answer = async (what) => {
				setBusy(true);
				setError(null);
				try {
					if (what === "make") {
						const chat = `bot:${bot.id}`;
						const base = suggestion.base ? kindsById.get(suggestion.base)?.label ?? suggestion.base : null;
						const detail = [suggestion.text, suggestion.plan, base ? t("suggest.made.base", { label: base, id: suggestion.base }) : ""].filter(Boolean).join("\n");
						const sent = refsApi()?.add?.({ chat }, [{ kind: "workbench.suggest", label: suggestion.title, icon: "page", text: detail }], { text: t("suggest.made.ask", { title: suggestion.title }), send: true });
						if (!sent) throw new Error(t("suggest.made.noComposer"));
					} else if (what === "open") {
						const value = settings.get() ?? {};
						const enabled = Array.isArray(value.kinds) ? value.kinds : [];
						const asked = Array.isArray(value.suggested) ? value.suggested : [];
						await settings.set({ ...value, kinds: [...new Set([...enabled, suggestion.id])], suggested: [...new Set([...asked, suggestion.id])] });
						side?.open?.(BOT_SIDE_KEY);
					}
					await api("POST", "suggest-answer", { bot: bot.id, answer: what });
					onDone();
				} catch (e) {
					setError(e instanceof Error ? e.message : String(e));
				} finally {
					setBusy(false);
				}
			};
			const icon = existing ? kindsById.get(suggestion.id)?.icon ?? "lucide:app-window" : "lucide:app-window";
			return h("div", { className: "qwb-suggest", role: "note" }, h("span", { className: "qwb-suggest-icon" }, iconFor(icon, 18)), h("span", { className: "qwb-suggest-text" }, h("b", null, bot.name), "：", suggestion.text, error ? h("span", { className: "qwb-suggest-error" }, ` ${t("install.failed", { message: error })}`) : null), h("span", { className: "qwb-suggest-actions" }, h(ui.Button, { size: "sm", variant: "primary", loading: busy, onClick: () => void answer(existing ? "open" : "make") }, existing ? t("suggest.yes") : t("suggest.made.yes")), h(ui.Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => void answer("no") }, t("suggest.made.no"))));
		}
		function KindSuggest({ t, kind, bot, settings, side, readOnly }) {
			useKinds();
			useCatalog();
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			useEffect(() => {
				void loadCatalog();
			}, []);
			if (kind !== "bot" || !bot || !settings || readOnly) return null;
			const value = settings.get() ?? {};
			const enabled = new Set(Array.isArray(value.kinds) ? value.kinds : []);
			const asked = new Set(Array.isArray(value.suggested) ? value.suggested : []);
			// 先看装好的；没有对得上的，再看云端目录里还没装的（设计稿 §7：「打开」= 安装 + 给这个 Bot 打开，说一句大小）。
			let pick = [...kindsById.values()].find((k) => k.ok && !k.disabled && !k.bundled && !enabled.has(k.id) && !asked.has(k.id) && matchesBot(k, bot));
			let installing = null;
			if (!pick) {
				const items = catalog.items ?? [];
				installing = debugState.suggestInstall
					? items.find((i) => i.installed === null && !i.needsNewerQiao) ?? { id: "debug-demo", label: "演示", pitch: "调试菜单里的假工作台", size: 80 * 1024 * 1024, download: null, debug: true }
					: items.find((i) => i.installed === null && i.loaded === null && !i.needsNewerQiao && !i.trust && !enabled.has(i.id) && !asked.has(i.id) && matchesBot(i, bot)) ?? null;
				if (installing === null) return null;
				pick = installing;
			}
			const total = installing ? (installing.size ?? 0) + (installing.download?.required ?? 0) + (installing.download?.background ?? 0) : 0;
			const answer = async (yes) => {
				setBusy(true);
				setError(null);
				try {
					if (yes && installing) {
						if (installing.debug) throw new Error("调试用的假工作台，装不了");
						await api("POST", "store/install", { id: installing.id });
						refreshKinds();
						void loadCatalog(true);
					}
					await settings.set({ ...value, kinds: yes ? [...enabled, pick.id] : [...enabled], suggested: [...asked, pick.id] });
					if (yes) side?.open?.(BOT_SIDE_KEY);
				} catch (e) {
					setError(e instanceof Error ? e.message : String(e));
				} finally {
					setBusy(false);
				}
			};
			const text = installing ? t("suggest.install", { label: pick.label, pitch: pick.pitch || t("suggest.pitch"), size: formatBytes(total) || "—" }) : t("suggest.text", { label: pick.label, pitch: pick.pitch || t("suggest.pitch") });
			return h("div", { className: "qwb-suggest", role: "note" }, h("span", { className: "qwb-suggest-icon" }, iconFor(pick.icon ?? "lucide:app-window", 18)), h("span", { className: "qwb-suggest-text" }, h("b", null, bot.name), "：", text, error ? h("span", { className: "qwb-suggest-error" }, ` ${t("install.failed", { message: error })}`) : null), h("span", { className: "qwb-suggest-actions" }, h(ui.Button, { size: "sm", variant: "primary", loading: busy, onClick: () => answer(true) }, installing ? t("install.yes") : t("suggest.yes")), h(ui.Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => answer(false) }, t("suggest.no"))));
		}		/** 「助手和设置」里 Bot 的「工作台」一节（qiao.bot.settings.sections）：每种工作台一个开关。 */
		function BotWorkbenchSettings({ t, bot, settings, Section, Row, readOnly }) {
			useKinds();
			const [saving, setSaving] = useState(false);
			const [error, setError] = useState(null);
			const value = settings?.get?.() ?? {};
			const enabled = new Set(Array.isArray(value.kinds) ? value.kinds : []);
			const asked = Array.isArray(value.suggested) ? value.suggested : [];
			const kinds = [...kindsById.values()].filter((k) => !k.disabled && !k.bundled);
			if (kinds.length === 0 || !bot) return null;
			// 保存中禁用开关：两个开关点得很快时，第二次别基于旧值把第一次盖掉；失败了说出来。
			const toggle = async (kind, checked) => {
				const next = new Set(enabled);
				if (checked) next.add(kind.id);
				else next.delete(kind.id);
				setSaving(true);
				setError(null);
				try {
					// 用户自己开关过：Bot 不再为这种工作台主动问。
					await settings.set({ kinds: [...next], suggested: [...new Set([...asked, kind.id])] });
				} catch (e) {
					setError(e instanceof Error ? e.message : String(e));
				} finally {
					setSaving(false);
				}
			};
			const rows = kinds.map((kind) => {
				const on = enabled.has(kind.id);
				const label = h("span", { className: "qwb-settings-label" }, iconFor(kind.icon, 16), h("span", null, kind.label), !kind.ok ? h("span", { className: "qwb-settings-note" }, t("settings.notReady")) : null);
				const control = h(ui.Switch, { checked: on, disabled: readOnly || saving || !kind.ok || !settings, "aria-label": kind.label, onChange: (checked) => void toggle(kind, checked) });
				return Row ? h(Row, { key: kind.id, label }, control) : h("div", { key: kind.id, className: "qwb-settings-row" }, label, control);
			});
			const failed = error === null ? null : h(ui.Notice, { key: "error", tone: "danger" }, t("settings.failed", { message: error }));
			return Section ? h(Section, { title: t("settings.title") }, rows, failed) : h("section", { className: "qwb-settings" }, h("div", { className: "qwb-settings-title" }, t("settings.title")), rows, failed);
		}
		//#endregion
		const CSS = `
/* Agent 右栏：标签栏（底在 44）+ 5px + 编辑器顶栏 32px：顶栏下面那条线和左边对话头部的分隔线齐（用户 12-11 截图量的，6px 时低 1px） */
.qwb-body{position:absolute;inset:5px 0 0;display:flex;flex-direction:column}
.qwb-frame{flex:1;width:100%;height:100%;border:0;background:var(--qu-media-bg, #111)}
.qwb-frame-ui{background:var(--qu-bg,transparent)}
.qwb-hub-row{position:relative;display:flex}
.qwb-hub-row>.qwb-hub-item{flex:1;min-width:0;padding-right:48px}
.qwb-hub-edit{position:absolute;right:10px;top:0;bottom:0;display:flex;align-items:center;gap:4px}
.qwb-hub-more-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--qu-r-md,8px);background:transparent;color:var(--qu-muted);cursor:pointer}
.qwb-hub-more-btn:hover{background:var(--qu-fill);color:var(--qu-fg)}
.qwb-edit-bar{position:relative;z-index:3;flex:none;display:flex;align-items:center;gap:2px;min-height:40px;padding:4px 8px;border-bottom:1px solid var(--qu-border);background:var(--qu-surface)}
.qwb-edit-title{display:inline-flex;align-items:center;gap:6px;margin-right:6px;font-size:12px;font-weight:600;color:var(--qu-primary);white-space:nowrap}
.qwb-edit-gap{flex:1}
.qwb-beta{margin-left:6px;vertical-align:1px}
/* 左侧栏「工作台」页（主区）：版式同扩展页、知识库页（页头起始高度、内容宽、能拖窗口） */
.qwb-page{container:qwbp/inline-size;display:flex;flex-direction:column;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;color:var(--qu-fg);background:var(--qu-bg);font-size:var(--qu-fs-md);line-height:var(--qu-lh-md-loose)}
.qwb-page *,.qwb-page *::before,.qwb-page *::after{box-sizing:border-box}
.qwb-page-scroll{flex:1;min-height:0;overflow-x:hidden;overflow-y:auto;scrollbar-gutter:stable}
.qwb-page-content{max-width:calc(960px + 2 * clamp(24px,4vw,48px));margin:0 auto;padding:0 clamp(24px,4vw,48px) var(--qu-s-8)}
.qwb-page-top{padding-top:22px}
[data-platform='darwin'] .qwb-page-top{padding-top:calc(22px + var(--dsh-frame-top-clearance,0px));-webkit-app-region:drag}
[data-platform='darwin'] .qwb-page-top :is(button,input,a){-webkit-app-region:no-drag}
.qwb-page-top .qu-hero-bar{margin-bottom:0}
.qwb-page-top .qu-hero-bar>.qu-tabs{flex:1 1 auto;min-width:0}
.qwb-page-actions{display:flex;align-items:center;gap:var(--qu-s-2);margin-left:auto}
.qwb-page-search{width:240px}
@container qwbp (max-width:700px){.qwb-page-actions{flex:1 1 100%;margin-left:0}.qwb-page-search{flex:1;width:auto}}
.qwb-page-section{margin-top:28px}
.qwb-page-section>.qu-section-head{margin-bottom:var(--qu-s-2)}
.qwb-page-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:var(--qu-s-3)}
.qwb-page-icon{display:inline-flex;color:var(--qu-muted)}
.qwb-busy{position:absolute;left:50%;bottom:12px;transform:translateX(-50%);z-index:3;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border:1px solid var(--qu-border);border-radius:999px;background:var(--qu-surface);color:var(--qu-muted);font-size:12px;box-shadow:var(--qu-shadow-md,0 4px 14px rgb(0 0 0 / .16));pointer-events:none;white-space:nowrap}
.qwb-busy-dot{width:10px;height:10px;border-radius:50%;border:2px solid color-mix(in srgb,var(--qu-primary) 30%,transparent);border-top-color:var(--qu-primary);animation:qwb-spin .9s linear infinite}
@keyframes qwb-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.qwb-busy-dot{animation:none}}
.qwb-start-back{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin-right:4px;padding:0;border:0;border-radius:var(--qu-r-md,8px);background:transparent;color:var(--qu-muted);cursor:pointer}
.qwb-start-back:hover{background:var(--qu-fill);color:var(--qu-fg)}
.qwb-start-sub{margin:10px 2px 0;font-size:12px;color:var(--qu-muted)}
.qwb-bar{flex:none;display:flex;align-items:center;gap:4px;min-height:34px;padding:2px 8px;border-bottom:1px solid var(--qu-border)}
.qwb-bar-project{display:inline-flex;align-items:center;gap:4px;max-width:60vw;height:26px;padding:0 6px;border:0;border-radius:var(--qu-r-md,8px);background:transparent;color:var(--qu-fg);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer}
.qwb-bar-project:hover{background:var(--qu-fill)}
.qwb-bar-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qwb-bar-blank{display:inline-block;width:14px}
.qwb-new-error{margin-top:8px;font-size:12px;color:var(--qu-danger)}
.qwb-note{box-sizing:border-box;position:absolute;z-index:4;display:flex;flex-direction:column;gap:6px;padding:8px;border:1px solid var(--qu-border);border-radius:var(--qu-r-lg,10px);background:var(--qu-surface);box-shadow:var(--qu-shadow-md,0 6px 20px rgb(0 0 0 / .22))}
.qwb-note-head{display:flex;align-items:center;gap:6px;min-width:0;font-size:12px;color:var(--qu-muted)}
.qwb-note-head span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qwb-note-input{box-sizing:border-box;width:100%;min-height:56px;max-height:40vh;padding:6px 8px;border:1px solid var(--qu-border);border-radius:var(--qu-r-md,8px);background:var(--qu-bg);color:var(--qu-fg);font:inherit;font-size:13px;resize:vertical;outline:0}
.qwb-note-input:focus{border-color:var(--qu-primary)}
.qwb-note-foot{display:flex;justify-content:flex-end;gap:6px}
.qwb-edit-name{padding:2px 4px;margin:-2px -4px;border:0;border-radius:var(--qu-r-sm,4px);background:transparent;color:inherit;font:inherit;cursor:text}
.qwb-edit-name:hover{background:var(--qu-fill)}
.qwb-edit-name[data-error]{text-decoration:underline wavy var(--qu-danger)}
.qwb-edit-name-input{width:10em;height:24px;padding:0 6px;border:1px solid var(--qu-primary);border-radius:var(--qu-r-sm,4px);background:var(--qu-bg);color:var(--qu-fg);font:inherit;outline:0}
.qwb-edit-error{max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--qu-danger)}
.qwb-edit-logs-anchor{position:relative}
.qwb-edit-btn{position:relative;display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 8px;border:0;border-radius:var(--qu-r-md,8px);background:transparent;color:var(--qu-fg);font:inherit;font-size:12px;cursor:pointer}
.qwb-edit-btn:hover{background:var(--qu-fill)}
.qwb-edit-btn[aria-pressed=true]{color:var(--qu-primary);background:var(--qu-fill)}
.qwb-edit-dot{width:6px;height:6px;border-radius:50%;background:var(--qu-danger)}
.qwb-edit-logs{position:absolute;top:calc(100% + 6px);left:0;width:min(420px,calc(100vw - 40px));max-height:300px;display:flex;flex-direction:column;border:1px solid var(--qu-border);border-radius:var(--qu-r-lg,10px);background:var(--qu-surface);box-shadow:var(--qu-shadow-md,0 4px 16px rgb(0 0 0 / .18))}
.qwb-edit-logs ol{margin:0;padding:6px 10px;list-style:none;overflow:auto;font:11px/1.5 var(--qu-font-mono,ui-monospace,monospace);color:var(--qu-fg)}
.qwb-edit-logs li{padding:2px 0;border-bottom:1px solid var(--qu-border);white-space:pre-wrap;word-break:break-all}
.qwb-edit-logs li[data-level=error]{color:var(--qu-danger)}
.qwb-edit-logs li[data-level=warn],.qwb-edit-logs li[data-level=design]{color:var(--qu-warning,var(--qu-muted))}
.qwb-edit-empty{padding:16px;text-align:center;color:var(--qu-muted);font-size:12px}
.qwb-edit-logs-foot{display:flex;justify-content:flex-end;padding:6px 8px;border-top:1px solid var(--qu-border)}
.qwb-act-note{margin:0 0 12px;color:var(--qu-muted)}
.qwb-pickfiles{display:flex;flex-direction:column;gap:8px;min-height:240px}
.qwb-pickfiles-path{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--qu-muted);min-height:28px}
.qwb-pickfiles-list{display:flex;flex-direction:column;max-height:320px;overflow:auto;border-radius:var(--qu-r-md);background:var(--qu-fill)}
.qwb-pickfiles-row{display:flex;align-items:center;gap:8px;padding:8px 12px;border:0;background:none;color:var(--qu-fg);font:inherit;font-size:13px;text-align:left;cursor:pointer}
.qwb-pickfiles-row:hover{background:var(--qu-fill-2, var(--qu-fill))}
.qwb-pickfiles-icon{display:inline-flex;color:var(--qu-muted)}
.qwb-pickfiles-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qwb-pickfiles-empty{padding:24px;text-align:center;color:var(--qu-muted);font-size:13px}
.qwb-pick-count{margin-right:auto;font-size:13px;color:var(--qu-muted)}
.qwb-act-list{display:flex;flex-direction:column;gap:8px;max-height:50vh;overflow:auto}
.qwb-act-row{display:flex;align-items:center;gap:10px;min-width:0}
.qwb-act-img{width:30px;height:40px;object-fit:cover;border-radius:var(--qu-r-sm);flex:none;background:var(--qu-fill)}
.qwb-act-text{flex:1;min-width:0}
.qwb-act-title{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.qwb-act-detail{font-size:var(--qu-fs-xs);color:var(--qu-subtle)}
.qwb-center{display:flex;align-items:center;justify-content:center;height:100%;padding:16px}
.qwb-pick{display:flex;flex-direction:column;gap:12px;padding:16px;height:100%;overflow:auto;font-size:13px;line-height:20px}
.qwb-pick-head{display:flex;align-items:center;gap:8px}
.qwb-pick-title{font-size:13px;font-weight:600}
.qwb-pick-count{font-size:12.5px;color:var(--qu-subtle)}
.qwb-hub{display:flex;flex-direction:column;gap:12px;padding:16px;font-size:13px;line-height:20px}
.qwb-hub-list{display:flex;flex-direction:column;gap:8px}
.qwb-hub-item{display:flex;align-items:center;gap:12px;width:100%;padding:12px;border:1px solid var(--qu-border);border-radius:var(--qu-r-xl);background:var(--qu-surface);color:var(--qu-fg);font:inherit;text-align:left;cursor:pointer}
.qwb-hub-item:hover{background:var(--qu-hover)}
.qwb-hub-more{border-style:dashed;background:transparent;color:var(--qu-muted)}
.qwb-hub-icon{flex:none;width:36px;height:36px;border-radius:var(--qu-r-lg);background:var(--qu-surface-2);display:flex;align-items:center;justify-content:center}
.qwb-hub-copy{display:flex;flex-direction:column;min-width:0}
.qwb-hub-name{font-weight:var(--qu-fw-medium,500)}
.qwb-hub-pitch{font-size:12px;color:var(--qu-muted)}
.qwb-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:12px}
.qwb-proj{position:relative;display:flex;flex-direction:column;border-radius:var(--qu-r-xl);background:var(--qu-surface);box-shadow:var(--qu-shadow-raised);overflow:hidden;cursor:pointer;text-align:left;border:0;padding:0;font:inherit;color:inherit;transition:box-shadow .15s}
.qwb-proj:hover{box-shadow:var(--qu-shadow-card),inset 0 0 0 1px var(--qu-border-strong)}
.qwb-proj:focus-visible{outline:2px solid var(--qu-primary);outline-offset:2px}
.qwb-proj[data-busy]{opacity:.55;pointer-events:none}
.qwb-proj-poster{position:relative;aspect-ratio:16/9;background:var(--qu-fill);display:flex;align-items:center;justify-content:center;color:var(--qu-subtle)}
.qwb-proj-poster>svg{opacity:.7}
.qwb-proj-poster img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.qwb-proj-dur{position:absolute;right:6px;bottom:6px;padding:1px 6px;border-radius:var(--qu-r-sm);background:var(--qu-scrim, rgba(0,0,0,.6));color:var(--qu-on-scrim, #fff);font-size:11.5px;font-variant-numeric:tabular-nums}
.qwb-proj-meta{padding:8px 10px 10px;display:flex;flex-direction:column;gap:2px;min-width:0}
.qwb-proj-name{font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.qwb-proj-sub{font-size:11.5px;color:var(--qu-subtle);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.qwb-proj-rename{font:inherit;font-weight:500;width:100%;box-sizing:border-box;border:1px solid var(--qu-primary);border-radius:var(--qu-r-sm);padding:1px 4px;margin:-2px -5px;background:var(--qu-surface);color:var(--qu-fg);outline:none}
.qwb-proj-menu{position:absolute;top:6px;right:6px}
.qwb-proj-more{width:26px;height:26px;border-radius:var(--qu-r-md);border:0;background:var(--qu-glass);color:var(--qu-fg);display:flex;align-items:center;justify-content:center;cursor:pointer;opacity:0;box-shadow:var(--qu-shadow-raised);backdrop-filter:blur(8px)}
.qwb-proj:hover .qwb-proj-more,.qwb-proj:focus-within .qwb-proj-more,.qwb-proj-more[aria-expanded="true"]{opacity:1}
.qwb-proj-new{border:1px dashed var(--qu-border-strong);box-shadow:none;background:transparent;color:var(--qu-muted);min-height:140px}
.qwb-proj-new:hover{background:var(--qu-hover);box-shadow:none;color:var(--qu-fg)}
.qwb-proj-new .qwb-proj-poster{background:transparent;color:inherit;flex-direction:column;gap:6px;aspect-ratio:auto;flex:1;min-height:100%}
.qwb-proj-new .qwb-proj-poster>svg{opacity:1}
.qwb-proj-new span{font-size:12.5px;font-weight:500}
.qwb-title-icon{display:inline-flex;margin-right:6px;vertical-align:-2px}
.qwb-card{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.qwb-suggest-error{color:var(--qu-danger-text)}
.qwb-install{display:flex;align-items:center;gap:12px;padding:12px;border:1px solid var(--qu-border);border-radius:var(--qu-r-xl);background:var(--qu-surface)}
.qwb-install-icon{flex:none;width:36px;height:36px;border-radius:var(--qu-r-lg);background:var(--qu-surface-2);display:flex;align-items:center;justify-content:center;color:var(--qu-fg)}
.qwb-install-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.qwb-install-title{font-weight:600}
.qwb-install-sub{font-size:12px;color:var(--qu-muted)}
.qwb-install-error{font-size:12px;color:var(--qu-danger-text)}
.qwb-install-actions{flex:none;display:flex;gap:8px}
.qwb-card>:first-child{flex:1;min-width:0}
.qwb-card-line{display:inline-flex;gap:6px;min-width:0}
.qwb-card-name{color:var(--qu-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qwb-card-error{white-space:pre-wrap;font-size:12px}
.qwb-card-note{font-size:12px;color:var(--qu-muted)}
.qwb-bot-side{display:flex;flex-direction:column;flex:1;min-height:0}
.qwb-bot-tabs{display:flex;align-items:center;gap:2px;padding:4px 6px;overflow-x:auto;border-bottom:1px solid var(--qu-border);flex:none}
.qbt-xside-headbody>.qwb-bot-tabs{flex:auto;min-width:0;padding:0;margin-left:-8px;border-bottom:0;scrollbar-width:none}
.qwb-bot-tab{display:flex;align-items:center;border-radius:var(--qu-r-md)}
.qwb-bot-tab[data-active]{background:var(--qu-hover)}
.qwb-bot-tab>button{display:flex;align-items:center;gap:6px;border:0;background:transparent;color:inherit;font:inherit;font-size:12px;padding:4px 6px;cursor:pointer;max-width:180px}
.qwb-bot-tab>button span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qwb-bot-tab-x{padding:4px!important;opacity:.6}
.qwb-bot-tab-add{border:0;background:transparent;color:inherit;padding:4px 6px;border-radius:var(--qu-r-md);cursor:pointer;display:flex}
.qwb-bot-tab-add[data-active]{background:var(--qu-hover)}
.qwb-bot-body{position:relative;flex:1;min-height:0}
.qwb-room-members[data-more-end],.qbt-xside-headbody>.qwb-bot-tabs[data-more-end]{-webkit-mask-image:linear-gradient(90deg,var(--qu-mask-ink, #000) calc(100% - 28px),transparent);mask-image:linear-gradient(90deg,var(--qu-mask-ink, #000) calc(100% - 28px),transparent)}
.qwb-room-members[data-more-start],.qbt-xside-headbody>.qwb-bot-tabs[data-more-start]{-webkit-mask-image:linear-gradient(90deg,transparent,var(--qu-mask-ink, #000) 28px);mask-image:linear-gradient(90deg,transparent,var(--qu-mask-ink, #000) 28px)}
.qwb-room-members[data-more-start][data-more-end],.qbt-xside-headbody>.qwb-bot-tabs[data-more-start][data-more-end]{-webkit-mask-image:linear-gradient(90deg,transparent,var(--qu-mask-ink, #000) 28px,var(--qu-mask-ink, #000) calc(100% - 28px),transparent);mask-image:linear-gradient(90deg,transparent,var(--qu-mask-ink, #000) 28px,var(--qu-mask-ink, #000) calc(100% - 28px),transparent)}
.qwb-room-members{display:flex;align-items:center;gap:4px;min-width:0;overflow-x:auto;scrollbar-width:none;margin-left:-8px}
.qwb-room-member{display:flex;align-items:center;gap:6px;flex:none;max-width:160px;height:28px;padding:0 8px;border:0;border-radius:var(--qu-r-md);background:transparent;color:var(--qu-muted);font:inherit;font-size:12.5px;cursor:pointer}
.qwb-room-member:hover{background:var(--qu-hover)}
.qwb-room-member[data-active]{background:var(--qu-hover);color:var(--qu-fg);font-weight:500}
.qwb-room-more{flex:none;width:28px;height:28px;display:flex;align-items:center;justify-content:center;border:0;border-radius:var(--qu-r-md);background:transparent;color:var(--qu-muted);cursor:pointer}
.qwb-room-more:hover{background:var(--qu-hover);color:var(--qu-fg)}
.qwb-room-face{display:flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:var(--qu-r-sm);background:var(--qu-surface-2);flex:none}
.qwb-room-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qwb-room-dot{width:6px;height:6px;border-radius:50%;background:var(--qu-ok,#2f9e44);flex:none}
.qwb-bot-body[data-flash]::after{content:"";position:absolute;inset:0;pointer-events:none;border:2px solid var(--qu-primary);animation:qwb-flash .9s ease-out forwards;z-index:5}
@keyframes qwb-flash{0%{opacity:.9}100%{opacity:0}}
.qwb-bot-body>.qwb-center,.qwb-bot-body>.qwb-pick{position:absolute;inset:0}
.qwb-bot-pane{position:absolute;inset:0;display:flex;flex-direction:column}
.qwb-bot-pane[hidden]{display:none}
.qwb-pick-group{display:flex;flex-direction:column;gap:6px}
.qwb-pick-room{display:flex;flex-direction:column;gap:8px;margin-top:6px}
.qwb-pick-room-name{font-size:12px;color:var(--qu-muted)}
.qwb-empty-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:8px}
.qwb-settings{display:flex;flex-direction:column;gap:6px}
.qwb-suggest{box-sizing:border-box;display:flex;align-items:center;gap:10px;width:calc(100% - 48px);max-width:var(--dsh-chat-content-width,748px);margin:8px auto 0;padding:10px 12px;border:1px solid var(--qu-border);border-radius:var(--qu-r-xl);background:var(--qu-surface-2);color:var(--qu-fg);font-size:13px;line-height:20px}
.qwb-suggest-icon{display:inline-flex;flex:none;color:var(--qu-muted)}
.qwb-suggest-text{flex:1;min-width:0}
.qwb-suggest-actions{display:inline-flex;gap:6px;flex:none}
.qwb-settings-title{font-weight:600}
.qwb-settings-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:32px}
.qwb-settings-label{display:inline-flex;align-items:center;gap:6px}
.qwb-settings-ctl{display:inline-flex;align-items:center;gap:6px}
.qwb-settings-icon{display:inline-flex}
.qwb-settings-fill{flex:1}
.qwb-settings-note{font-size:12px;color:var(--qu-muted)}
`;
		function installCss() {
			if (typeof document === "undefined") return;
			// 已经有了（热重载前的那份）也换成这次的：不然新加的样式不生效。
			let style = document.getElementById("qiao-workbench-css");
			if (style === null) {
				style = document.createElement("style");
				style.id = "qiao-workbench-css";
				document.head.appendChild(style);
			}
			if (style.textContent !== CSS) style.textContent = CSS;
		}
		/** 种类表：node 半边 GET kinds 的结果（`{ id, label, icon, ok }`）。异步填进来，填好时通知（useKinds）。 */
		const kindsById = new Map();
		/** 种类表拉到过一次了（Editor 才知道用哪种编辑器）。 */
		let kindsLoaded = false;
		/** 自己做的、不用信任的工作台的指纹（node 半边 GET changes）：变了开着的界面重新载入。 */
		const userStamps = new Map();
		let userVersion = null;
		const kindsListeners = new Set();
		let kindsVersion = 0;
		function kindsChanged() {
			kindsVersion += 1;
			for (const fn of kindsListeners) fn();
		}
		/** 读种类表的组件用它：种类表填好（或变了）时重画。 */
		const useKinds = () => react.useSyncExternalStore((fn) => (kindsListeners.add(fn), () => kindsListeners.delete(fn)), () => kindsVersion);
		// contextMenus：标签右键菜单（同 dsh-qiao-move：写在 inject 里、直接 ctx.contextMenus.register；ctx.inject 那种不会触发，12-11 实测右键没出来）
		const inject = ["locale", "slots", "sidebarRight", "sidebarRightTabs", "contextMenus"];
		/**
		 * 跟着 Qiao 的明暗：读 dsh 主题服务的 `getTheme().colorScheme`。换主题时通知编辑器，几条路都听：dsh 的 `theme/change`、
		 * 页面根元素和 <head> 的变化（主题落到页面上就会动），再加一个很轻的定时检查兜底（只比一个字符串）。
		 */
		function followTheme(ctx) {
			let service = null;
			const fallback = scheme.get;
			let last = null;
			const read = () => {
				const value = service?.getTheme?.()?.colorScheme;
				return value === "light" || value === "dark" ? value : fallback();
			};
			const check = () => {
				const value = lookOf();
				if (value === last) return;
				last = value;
				for (const fn of scheme.listeners) fn();
			};
			scheme.get = read;
			ctx.inject(["theme"], (scope) => {
				service = scope.theme ?? null;
				check();
				scope.effect(() => () => {
					service = null;
					check();
				}, "qiao-workbench: theme service");
			});
			ctx.effect(() => {
				const off = ctx.on?.("theme/change", () => queueMicrotask(check));
				let observer = null;
				if (typeof MutationObserver === "function" && typeof document !== "undefined") {
					observer = new MutationObserver(() => check());
					observer.observe(document.documentElement, { attributes: true });
					if (document.head) observer.observe(document.head, { childList: true, subtree: true, characterData: true });
				}
				const timer = setInterval(check, 1500);
				return () => {
					if (typeof off === "function") off();
					observer?.disconnect();
					clearInterval(timer);
					scheme.get = fallback;
				};
			}, "qiao-workbench: theme");
		}
		//#region 云端工作台（目录、安装、卸载；lib/store.js）：状态文字给左侧栏「工作台」页「全部」用
		/** 装上 / 卸载后让右栏的种类跟上（apply 里赋值）。 */
		let refreshKinds = () => {};
		function formatBytes(n) {
			if (!Number.isFinite(n) || n <= 0) return "";
			if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
			if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
			return `${Math.max(1, Math.round(n / 1024))} KB`;
		}
		const pctOf = (p) => p && p.total ? `${Math.floor((p.done ?? 0) / p.total * 100)}%` : "";
		const busyDeps = (p) => p && (p.state === "downloading" || p.state === "extracting");
		/** 一张卡的状态行和语气。 */
		function storeStatus(t, item) {
			if (item.state === "installing") return { text: t("store.installing"), tone: "busy" };
			if (item.state === "failed") return { text: t("store.failed", { message: item.error ?? "" }), tone: "attention" };
			if (item.source === "builtin") return { text: t("store.dev", { version: item.loaded ?? "?" }), tone: "ok", meta: true };
			if (item.trust !== undefined && item.trust !== null) {
				if (item.trustError) return { text: t("store.userBad", { message: item.trustError }), tone: "attention" };
				if (item.trust === "new") return { text: t("store.userNew"), tone: "attention" };
				if (item.trust === "changed") return { text: t("store.userChanged"), tone: "attention" };
				// 信任过了：加载着的就是它（source user）；同 id 的别的（云端装的）还在用时，下次启动换成它。
				if (item.source !== "user") return { text: t("store.userRestart"), tone: "attention" };
			}
			if (item.disabled) return { text: t("store.disabled"), tone: "idle", meta: true };
			if (item.source === "bundled") return { text: item.pitch ?? "", tone: "ok", meta: true };
			// 自带示例：写它的一句话介绍（和云端的卡片一样），没有介绍才写「Qiao 自带」（用户 12-11）
			if (item.source === "user" && item.example) return { text: item.pitch || t("store.example"), tone: "ok", meta: true };
			if (item.source === "user") return { text: t("store.user"), tone: "ok", meta: true };
			if (item.installed === null) {
				if (item.needsNewerQiao) return { text: t("store.needsNewer"), tone: "idle" };
				const total = (item.size ?? 0) + (item.download?.required ?? 0) + (item.download?.background ?? 0);
				return { text: [item.pitch, total > 0 ? t("store.size", { size: formatBytes(total) }) : ""].filter(Boolean).join(" · "), tone: "idle", meta: true };
			}
			const deps = Object.values(item.deps ?? {}).filter(Boolean);
			const openfilm = item.deps?.openfilm;
			if (busyDeps(openfilm)) return { text: t("store.preparing", { pct: pctOf(openfilm) }), tone: "busy" };
			const render = deps.find((d) => d !== openfilm && busyDeps(d));
			if (render) return { text: t("store.renderLater", { pct: pctOf(render) }), tone: "busy" };
			if (item.loaded !== null && item.installed !== item.loaded) return { text: t("store.restart", { version: item.installed }), tone: "attention" };
			return { text: t("store.installed", { version: item.installed, size: formatBytes(item.disk ?? 0) || "—" }), tone: "ok", meta: true };
		}
		//#endregion
		//#region 调试菜单（开发版，dsh-qiao-devmenu）
		const MB = 1024 * 1024;
		/** 「工作台」页「全部」里各种状态各来一张（假的）。 */
		function fakeStoreItems() {
			const base = { debug: true, icon: null, latest: "1.0.0", installed: null, loaded: null, size: 70e3, download: { required: 46 * MB, background: 61 * MB }, disk: null, needsNewerQiao: false, state: null, error: null, source: null, deps: null, hints: [] };
			return [
				{ ...base, id: "video", label: "剪辑", icon: "lucide:clapperboard", pitch: "在右边和你一起剪片子" },
				{ ...base, id: "sheet", label: "表格", pitch: "一起整理表格", download: { required: 12 * MB, background: 0 } },
				{ ...base, id: "cad", label: "CAD", pitch: "画二维图纸", needsNewerQiao: true },
				{ ...base, id: "slides", label: "演示文稿", pitch: "做 PPT", state: "installing" },
				{ ...base, id: "docs", label: "文档", pitch: "写长文档", state: "failed", error: "下载工作台失败（HTTP 502）" },
				{ ...base, id: "board", label: "白板", installed: "1.0.0", loaded: "1.0.0", source: "cloud", disk: 120e3, deps: { openfilm: { state: "downloading", done: 20 * MB, total: 46 * MB } } },
				{ ...base, id: "audio", label: "配音", installed: "1.1.0", loaded: "1.0.0", source: "cloud", disk: 240e3 },
				{ ...base, id: "mine", label: "我自己做的", latest: null, size: null, download: null, trust: "new", source: "user" },
				{ ...base, id: "mine2", label: "改过的那个", latest: null, size: null, download: null, trust: "changed", source: "user" },
				{ ...base, id: "dev", label: "开发目录里的", latest: null, installed: null, loaded: "1.0.0", source: "builtin" }
			];
		}
		function registerDebug(api = globalThis.__qiaoDebug) {
			if (!api || typeof api.register !== "function") return () => {};
			const toggle = (label, key, turnOn) => {
				const on = api.has(key);
				return { label: `${on ? "✓ " : ""}${label}`, run: () => on ? api.restore(key) : turnOn() };
			};
			const fakeView = (key, make) => () => {
				api.restore("workbench.store");
				debugState.storeView = make;
				debugChanged();
				api.remember("workbench.store", () => {
					debugState.storeView = null;
					debugChanged();
				});
				api.bindPage?.("workbench.store", `panel.${PAGE_ID}`);
			};
			const say = (message) => (ui.toast ? ui.toast(message) : console.info("[qiao-workbench]", message));
			const offs = [api.register(`panel.${PAGE_ID}`, () => [{
				label: "工作台",
				items: [
					toggle("加载中", "workbench.store.loading", fakeView("loading", () => "loading")),
					toggle("空目录", "workbench.store.empty", fakeView("empty", () => ({ items: [], fetchedAt: Date.now(), error: null }))),
					toggle("拉不到目录（离线）", "workbench.store.offline", fakeView("offline", () => ({ items: [], fetchedAt: 0, error: "fetch failed（调试菜单）" }))),
					toggle("各种状态各一张", "workbench.store.all", fakeView("all", () => ({ items: fakeStoreItems(), fetchedAt: Date.now(), error: null }))),
					"-",
					{ label: "重新拉目录", run: () => void api_("POST", "store/refresh", {}).then(() => {
						void loadCatalog(true);
						say("工作台目录：重新拉了");
					}, (e) => say(`重新拉目录失败：${e.message}`)) },
					{ label: "核对已装的工作台", run: () => void api_("GET", "debug/verify").then((r) => say([`能加载：${r.ok.join("、") || "无"}`, r.broken.length ? `核对不过：${r.broken.join("；")}` : "", r.user.length ? `自己做的：${r.user.join("；")}` : ""].filter(Boolean).join("\n")), (e) => say(`核对失败：${e.message}`)) },
					{ label: "清掉不用的依赖", run: () => void api_("POST", "debug/prune", {}).then((r) => say(r.removed.length ? `删了：${r.removed.join("、")}` : "没有不用的依赖"), (e) => say(`清理失败：${e.message}`)) }
				]
			}], { label: "工作台" }), api.register("global", () => [{
				// 原生消息只认主页面（app.go frameGate）：在页面里放一个沙箱 iframe，让它直接发 qiao:copy:<标记>。
				// 挡住了：剪贴板里不会是这个标记（Mac 上 pbpaste 看）；没挡住：剪贴板变成标记。
				label: "工作台：iframe 发原生消息（应被挡）",
				run: () => {
					const marker = `qiao-frame-test-${Date.now()}`;
					const frame = document.createElement("iframe");
					frame.setAttribute("sandbox", "allow-scripts");
					frame.style.cssText = "position:fixed;width:1px;height:1px;left:-10px;top:-10px;border:0";
					frame.srcdoc = `<script>try{(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.external||{postMessage(){}}).postMessage(${JSON.stringify("qiao:copy:" + marker)});window.chrome&&window.chrome.webview&&window.chrome.webview.postMessage(${JSON.stringify("qiao:copy:" + marker)})}catch(e){}<\/script>`;
					document.body.appendChild(frame);
					setTimeout(() => frame.remove(), 3e3);
					say(`iframe 发了 qiao:copy:${marker}：剪贴板里不是它才对`);
				}
			}], { label: "工作台" }), api.register("bot.chat", () => [toggle("工作台：一定出「安装」提议", "workbench.suggest", () => {
				debugState.suggestInstall = true;
				debugChanged();
				api.remember("workbench.suggest", () => {
					debugState.suggestInstall = false;
					debugChanged();
				});
				api.bindPage?.("workbench.suggest", "bot");
			})], { label: "工作台" })];
			return () => {
				for (const off of offs) if (typeof off === "function") off();
			};
		}
		const api_ = (method, path, body) => api(method, path, body);
		//#endregion
		/**
		 * 「创建工作台」：把自己做的工作台的文件夹登记成一个项目（Agent 在里面写，不用一次次批准；第一次起名「自己做的工作台」），
		 * 在那里新开一个 Agent 会话，输入框预填 `/create-workbench …`（不发送，用户补一句要什么）。登记不成就在当前项目里开。
		 */
		/**
		 * 「创建工作台」的起点（用户 12-11：不知道从哪说起）：点一张卡，带着写好的需求开一个做工作台的会话，用户还能接着改这段话再发。
		 * 写得具体（字段、要做的事），让第一次就能做出能用的东西；做完放几条示例数据看效果。
		 */
		const STARTERS = [
			{ id: "reading", icon: "lucide:notebook-pen", zh: ["读书笔记", "书单、摘录和想法"], en: ["Reading notes", "Books, quotes and thoughts"], prompt: "帮我做一个读书笔记工作台：每本书一条（书名、作者、状态：想读 / 在读 / 读完、评分、开始和读完的日期、标签）；每本书下面能记摘录和想法（带页码）；按状态、标签筛选、搜索；读完的按年统计本数。" },
			{ id: "habits", icon: "lucide:list-checks", zh: ["习惯打卡", "每天打卡，看连续天数"], en: ["Habit tracker", "Daily check-ins and streaks"], prompt: "帮我做一个习惯打卡工作台：可以添加习惯（名字、每天 / 每周几次）；每天点一下打卡，能补打前几天；显示连续天数和本月完成率；用小方格画最近几个月的打卡记录。" },
			{ id: "inventory", icon: "lucide:table", zh: ["库存表", "数量、进出库、缺货提醒"], en: ["Inventory", "Stock, in/out, low-stock alerts"], prompt: "帮我做一个库存表工作台：物品（名称、分类、单位、现有数量、最低库存、存放位置、备注）；记入库 / 出库（日期、数量、经手人），自动更新数量；低于最低库存的标出来；按分类筛选、搜索；能导出 CSV。" },
			{ id: "words", icon: "lucide:file-text", zh: ["单词本", "记单词，按时复习"], en: ["Vocabulary", "Words with spaced review"], prompt: "帮我做一个单词本工作台：记单词（单词、音标、释义、例句、来源）；复习模式一张张翻卡片，选「记得 / 模糊 / 忘了」，按间隔重复安排下次复习；首页显示今天要复习几个；可以按标签分组。" },
			{ id: "fitness", icon: "lucide:chart-column", zh: ["健身记录", "训练、体重和趋势"], en: ["Fitness log", "Workouts, weight and trends"], prompt: "帮我做一个健身记录工作台：每天记训练（动作、组数、次数、重量）和体重；按周看训练量，体重画成折线（自己用 SVG 画，不用图表库）；常用动作可以一键加入当天的训练。" },
			{ id: "ideas", icon: "lucide:image", zh: ["灵感收集", "图片、链接、随手记"], en: ["Inspiration board", "Images, links and notes"], prompt: "帮我做一个灵感收集工作台：可以加图片（从工作目录选或拖进来）、链接和一段文字，每条可以打标签；瀑布流展示，按标签筛选、搜索；点开看大图和备注。" }
		];
		async function createWorkbench(scope, t, prompt = null) {
			let workspaceId;
			try {
				const { dir } = await api("GET", "create-dir");
				const workspaces = scope.get?.("workspaces") ?? null;
				const view = await workspaces?.create?.({ path: dir });
				workspaceId = view?.workspaceId ?? view?.id;
				const title = String(view?.title ?? "");
				if (workspaceId && (title === "" || title === baseName(dir))) await workspaces.rename?.(workspaceId, t("create.project")).catch?.(() => {});
			} catch {}
			// 经 qiao-chat 的预填：输入框里已经打了字的，命令放前面、字接在后面（不然 dsh 默认把预填丢掉）。
			void (globalThis[Symbol.for("qiao.chat.prefill")] ?? ((workspaceId, prompt) => scope.uiWorkspace.startSession(workspaceId, { prompt })))(workspaceId, prompt === null ? t("create.prompt") : `/create-workbench ${prompt}`);
		}
		//#region 左侧栏「工作台」页（用户 12-16：只能从右栏进不方便，选了「主区列表页」；工作台的管理也从「扩展」挪到这里）
		/**
		 * Agent 模式左侧栏的「工作台」：主区一页，页头下两个分类——
		 * 常用：最近打开的项目（点了回到那个会话、右栏打开它）和用得多的工作台（点了在当前项目里新开一个会话，右栏打开它）；
		 * 全部：我的工作台（开关、编辑、在访达中显示、卸载、删除、信任）、可以装的（云端目录）、做一个新的。
		 * Bot 模式侧栏面板列表本来就藏着。
		 */
		const PAGE_ID = "qiao-workbench";
		// lucide:layout-dashboard（icones 取的）；线宽 1.5 = 16px 下 1px，和侧栏 dsh 自带的图标一样细
		const PANEL_ICON = '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"><rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/></g>';
		function PanelIcon({ size = 16 } = {}) {
			return h("svg", { width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": true, dangerouslySetInnerHTML: { __html: PANEL_ICON } });
		}
		/** uiWorkspace 那边的 scope（新开会话、切会话用）：apply 里 inject 到了才有；接上 / 断开时 kindsChanged() 让页面重画。 */
		let pageScope = null;
		/** 当前在看的会话所在的项目；没有就最近用过的项目（同 qiao-chat 的预填）。都没有回 undefined。 */
		function currentWorkspaceId(scope) {
			const items = scope.get?.("workspaces")?.list?.getSnapshot?.()?.items ?? [];
			const byId = scope.get?.("sessions")?.list?.getSnapshot?.()?.byId ?? {};
			let current = null;
			try {
				current = JSON.parse(globalThis.localStorage?.getItem("dsh.sessions.current") ?? "null")?.sessionId ?? null;
			} catch {}
			const own = items.find((item) => typeof current === "string" && item.sessionIds?.includes(current));
			if (own) return own.workspaceId;
			let best;
			let bestAt = -Infinity;
			for (const item of items) {
				const at = Math.max(...(item.sessionIds ?? []).map((id) => byId[id]?.updatedAt ?? -Infinity), Date.parse(item.createdAt ?? "") || -Infinity);
				if (at > bestAt) {
					bestAt = at;
					best = item.workspaceId;
				}
			}
			return best;
		}
		/** 新会话的右栏接上了再开（慢机器上切过去后不一定马上有）：每 100ms 试一次，最多 3 秒。 */
		function whenSidebarReady(sidebar, sessionId, open) {
			const started = Date.now();
			const attempt = () => {
				if (sidebar?.actionsFor?.(sessionId) !== undefined && open()) return;
				if (Date.now() - started < 3e3) setTimeout(attempt, 100);
			};
			setTimeout(attempt, 100);
		}
		/**
		 * 从「工作台」页打开：右栏开 kind 后直接全屏（dsh 右栏自带的全屏，盖住会话；标签条右端的按钮切回并排）。
		 * 会话切到屏上了才开（全屏只作用于屏上的会话），没切过来返回 false 让 whenSidebarReady 再试。
		 */
		function openFull(sidebar, sessionId, kind, folder) {
			const shown = sidebar?.mounted?.getSnapshot?.();
			if (shown !== undefined && shown !== sessionId) return false;
			if (!openInSidebar(sidebar, sessionId, kind, folder)) return false;
			try {
				if (!sidebar.isFullscreen?.()) sidebar.enterFullscreen?.();
			} catch {}
			return true;
		}
		/** 在 workspaceId 新开一个会话、切过去，右栏全屏打开 kind：给了 folder 开这个项目，没给开项目列表。 */
		async function openInNewSession(scope, sidebar, kind, workspaceId, folder, t) {
			if (workspaceId === undefined || workspaceId === null) throw new Error(t("page.noWorkspace"));
			const created = await scope.get?.("sessions")?.create?.({ workspaceId });
			const sessionId = typeof created === "string" ? created : created?.sessionId ?? null;
			if (sessionId === null) throw new Error("no session");
			// 先离开主区的「工作台」页（同 devmenu 开会话），再切过去
			appLayout?.selectPanel?.(null);
			scope.uiWorkspace?.openSession?.(sessionId);
			whenSidebarReady(sidebar, sessionId, () => openFull(sidebar, sessionId, kind, folder));
		}
		/** 「最近打开」的一条：会话还在就回到它；不在了就在项目所在的工作目录（服务端给的 cwd）新开一个。 */
		async function resumeRecent(scope, sidebar, item, t) {
			const known = scope.get?.("sessions")?.list?.getSnapshot?.()?.byId ?? {};
			if (known[item.session] !== undefined) {
				appLayout?.selectPanel?.(null);
				scope.uiWorkspace?.openSession?.(item.session);
				whenSidebarReady(sidebar, item.session, () => openFull(sidebar, item.session, item.kind, item.folder));
				return;
			}
			let workspaceId;
			if (kindsById.get(item.kind)?.project === false) workspaceId = currentWorkspaceId(scope);
			else {
				const view = typeof item.cwd === "string" && item.cwd !== "" ? await scope.get?.("workspaces")?.create?.({ path: item.cwd })?.catch?.(() => null) : null;
				workspaceId = view?.workspaceId ?? view?.id;
				// 建不了就报错：在别的项目里开，Agent 的工作目录里看不到这个项目
				if (!workspaceId) throw new Error(t("page.noCwd", { path: item.cwd ?? item.folder }));
			}
			await openInNewSession(scope, sidebar, item.kind, workspaceId, item.folder, t);
		}
		/** GET store（云端目录 + 装着的 + 自己做的，lib/routes.js storeView）；种类表一变就重拉，安装中、依赖在下载时每 2 秒刷新。 */
		function useStoreView(kindsVer) {
			const [view, setView] = useState(null);
			const loadRef = useRef(null);
			loadRef.current = () => api("GET", "store").then((data) => {
				catalog.items = data.items ?? [];
				catalog.at = Date.now();
				setView(data);
			}, (e) => setView((v) => ({ ...(v ?? { items: [] }), error: e instanceof Error ? e.message : String(e) })));
			const load = () => loadRef.current();
			useEffect(() => {
				void load();
			}, [kindsVer]);
			const moving = (view?.items ?? []).some((i) => i.state === "installing" || Object.values(i.deps ?? {}).some(busyDeps));
			useEffect(() => {
				if (!moving) return;
				const timer = setInterval(() => void load(), 2e3);
				return () => clearInterval(timer);
			}, [moving]);
			return [view, setView, load];
		}
		/** 等种类表里 id 能用了（开启后服务端会推 changes、再拉一次种类表；先回来的那次可能还是旧的）：最多等 3 秒。 */
		function untilUsable(id) {
			const ok = () => kindsById.get(id)?.ok === true && !kindsById.get(id)?.disabled;
			if (ok()) return Promise.resolve(true);
			return new Promise((resolve) => {
				const check = () => {
					if (!ok()) return;
					done(true);
				};
				const timer = setTimeout(() => done(false), 3e3);
				const done = (value) => {
					clearTimeout(timer);
					kindsListeners.delete(check);
					resolve(value);
				};
				kindsListeners.add(check);
			});
		}
		/** 云端目录里还没装的（装着、装失败、要新版 Qiao 的也在这一组）。 */
		const isAvailable = (item) => item.installed === null && item.source !== "builtin" && item.source !== "bundled" && item.source !== "user" && !item.trust;
		const canInstall = (item) => isAvailable(item) && !item.needsNewerQiao && item.state !== "installing";
		const canTrust = (item) => (item.trust === "new" || item.trust === "changed") && !item.trustError;
		const isMine = (item) => item.source === "user" || Boolean(item.trust);
		function makeWorkbenchPage(sidebar) {
			return function WorkbenchPage({ t }) {
				const kindsVer = useKinds();
				useCatalog();
				const [tab, setTab] = useState("common");
				// 搜索：按名字、一句话介绍筛（最近打开还看项目名）；有字时「常用」里的工作台不限 6 个
				const [query, setQuery] = useState("");
				const q = query.trim().toLowerCase();
				const hit = (...texts) => q === "" || texts.some((x) => typeof x === "string" && x.toLowerCase().includes(q));
				const [view, setView, load] = useStoreView(kindsVer);
				const [recents, setRecents] = useState([]);
				useEffect(() => {
					let live = true;
					api("GET", "recents").then((data) => live && setRecents(Array.isArray(data?.items) ? data.items : []), () => {});
					return () => {
						live = false;
					};
				}, [kindsVer]);
				const [error, setError] = useState(null);
				const [asking, setAsking] = useState(null);
				const [trusting, setTrusting] = useState(null);
				const [deleting, setDeleting] = useState(null);
				// 连点只开一个会话
				const busy = useRef(false);
				const msgOf = (e) => e instanceof Error ? e.message : String(e);
				const run = (fn) => {
					if (busy.current) return;
					busy.current = true;
					void Promise.resolve().then(fn).then(() => setError(null), (e) => setError(msgOf(e))).finally(() => {
						busy.current = false;
					});
				};
				const openKind = (id) => run(() => {
					if (pageScope === null) throw new Error(t("page.noWorkspace"));
					return openInNewSession(pageScope, sidebar, id, currentWorkspaceId(pageScope), null, t);
				});
				const lang = String(t("lang"));
				const zh = lang.startsWith("zh");
				// 管理（同原来「扩展 › 工作台」）：先在卡片上改过来，node 半边存好、重注册后重拉
				const install = async (item) => {
					if (item.debug) return;
					setView((v) => ({ ...v, items: v.items.map((i) => i.id === item.id ? { ...i, state: "installing", error: null } : i) }));
					try {
						await api("POST", "store/install", { id: item.id });
						void refreshKinds();
					} catch {}
					await load();
				};
				const enable = async (item, on) => {
					if (item.debug) return;
					setView((v) => ({ ...v, items: v.items.map((i) => i.id === item.id ? { ...i, disabled: !on } : i) }));
					try {
						await api("POST", "store/enable", { id: item.id, on });
						await refreshKinds();
					} finally {
						await load();
					}
				};
				const act = (fn) => void fn().catch((e) => setError(msgOf(e)));
				const trust = (item) => act(async () => {
					setTrusting(null);
					if (item.debug) return;
					await api("POST", "store/trust", { id: item.id });
					await refreshKinds();
					await load();
				});
				const uninstall = (item) => act(async () => {
					setAsking(null);
					if (item.debug) return;
					await api("POST", "store/uninstall", { id: item.id });
					await refreshKinds();
					await load();
				});
				const removeMine = (item) => act(async () => {
					setDeleting(null);
					if (item.debug) return;
					await api("POST", "store/user-trash", { id: item.id });
					await refreshKinds();
					await load();
				});
				// 开发版调试菜单的假状态（同原来扩展页那一节）
				const shown = debugState.storeView ? debugState.storeView(view ?? { items: [] }) : view;
				const loading = shown === null || shown === "loading";
				const items = loading ? [] : shown.items ?? [];
				const mine = items.filter((i) => !isAvailable(i) && hit(i.label, i.pitch, kindsById.get(i.id)?.pitch));
				const available = items.filter((i) => isAvailable(i) && hit(i.label, i.pitch));
				// 关掉的、没装好的不列
				const usableKind = (id) => kindsById.get(id)?.ok === true && !kindsById.get(id)?.disabled;
				const shownRecents = recents.filter((x) => usableKind(x.kind) && hit(x.name, kindsById.get(x.kind)?.label)).slice(0, 8);
				const card = (key, icon, title, desc, onClick, extra = null) => h(ui.Card, { key, interactive: onClick !== undefined, icon: h("span", { className: "qwb-page-icon" }, iconFor(icon ?? "lucide:app-window", 20)), title, desc, extra, onClick, ellipsis: true });
				const section = (key, title, body) => h("section", { key, className: "qwb-page-section" }, h(ui.SectionTitle, { as: "h2" }, title), body);
				const grid = (children) => h("div", { className: "qwb-page-grid" }, children);
				// 我的工作台的一张：点了打开；关掉的点了先开启再打开；要信任的点了问信任
				const mineCard = (item) => {
					const k = kindsById.get(item.id);
					const s = storeStatus(t, item);
					const trustable = canTrust(item);
					const switchable = !trustable;
					const desc = s.meta && !item.disabled ? item.pitch || k?.pitch || s.text : s.text;
					const onClick = trustable ? () => setTrusting(item) : usableKind(item.id) ? () => openKind(item.id) : item.disabled && !item.debug ? () => run(async () => {
						await enable(item, true);
						if (pageScope === null) throw new Error(t("page.noWorkspace"));
						if (!(await untilUsable(item.id))) await refreshKinds();
						await openInNewSession(pageScope, sidebar, item.id, currentWorkspaceId(pageScope), null, t);
					}) : void 0;
					const menu = [
						...switchable ? [{ key: "toggle", label: t(item.disabled ? "page.turnOn" : "page.turnOff"), icon: iconFor("lucide:power", 16), onSelect: () => act(() => enable(item, Boolean(item.disabled))) }] : [],
						...trustable ? [{ key: "trust", label: t("store.trust"), icon: iconFor("lucide:shield-check", 16), onSelect: () => setTrusting(item) }] : [],
						...item.source === "user" && k?.ui === true && startEditFn !== null ? [{ key: "edit", label: t("edit.button"), icon: iconFor("lucide:pencil", 16), onSelect: () => act(() => Promise.resolve(startEditFn?.(item.id))) }] : [],
						...isMine(item) ? [{ key: "reveal", label: t(isWindows ? "store.revealWin" : "store.reveal"), icon: iconFor("lucide:folder-open", 16), onSelect: () => void api("POST", "store/user-reveal", { id: item.id }).catch(() => {}) }] : []
					];
					const danger = [
						...item.installed !== null && item.source === "cloud" ? [{ key: "uninstall", label: t("store.uninstall"), icon: iconFor("lucide:trash", 16), danger: true, onSelect: () => setAsking(item) }] : [],
						// Windows 上还不能从这里删（node 半边 trashFallback）
						...isMine(item) && !isWindows ? [{ key: "trash", label: t("store.delete"), icon: iconFor("lucide:trash", 16), danger: true, onSelect: () => setDeleting(item) }] : []
					];
					const all = danger.length > 0 && menu.length > 0 ? [...menu, "-", ...danger] : [...menu, ...danger];
					const more = all.length === 0 ? null : h(ui.Dropdown, { placement: "end", trigger: h(ui.IconButton, { label: t("proj.more"), icon: iconFor("lucide:ellipsis", 16), size: "sm" }), items: all });
					return card(item.id, item.icon ?? k?.icon, item.label, desc, onClick, more);
				};
				const availableCard = (item) => card(item.id, item.icon, item.label, storeStatus(t, item).text, void 0, canInstall(item) ? h(ui.Button, { size: "sm", variant: "secondary", onClick: () => void install(item) }, item.state === "failed" ? t("store.retry") : t("store.install")) : null);
				const starterCards = startCreate === null ? [] : [
					...q === "" ? [card("own", "lucide:pencil", t("start.own"), t("start.ownPitch"), () => startCreate?.())] : [],
					...STARTERS.filter((x) => hit(...(zh ? x.zh : x.en))).map((x) => card(x.id, x.icon, (zh ? x.zh : x.en)[0], (zh ? x.zh : x.en)[1], () => startCreate?.(x.prompt)))
				];
				const starters = starterCards.length === 0 ? null : section("new", t("page.new"), grid(starterCards));
				let body;
				if (tab === "common") {
					// 常用工作台：最近打开过的在前（按最近一次），再补上别的能用的，最多 6 个
					const order = [...new Set(shownRecents.map((x) => x.kind))];
					for (const k of kindsById.values()) if (usableKind(k.id) && !order.includes(k.id)) order.push(k.id);
					const used = order.map((id) => kindsById.get(id)).filter((k) => hit(k.label, k.pitch)).slice(0, q === "" ? 6 : Infinity);
					body = [
						shownRecents.length === 0 ? null : section("recent", t("page.recent"), h(ui.List, { "aria-label": t("page.recent") }, shownRecents.map((x) => {
							const k = kindsById.get(x.kind);
							const shared = k?.project === false;
							return h(ui.ListItem, { key: `${x.kind}\0${x.folder}`, hit: true, icon: iconFor(k?.icon ?? "lucide:app-window", 16), title: shared ? k.label : x.name, desc: shared ? null : k?.label, meta: formatWhen(x.at, lang), onClick: () => run(() => {
								if (pageScope === null) throw new Error(t("page.noWorkspace"));
								return resumeRecent(pageScope, sidebar, x, t);
							}) });
						}))),
						used.length === 0 ? null : section("used", t("page.used"), grid(used.map((k) => card(k.id, k.icon, k.label, k.pitch || null, () => openKind(k.id))))),
						shownRecents.length === 0 || q !== "" ? starters : null
					];
				} else {
					body = [
						loading ? h("div", { key: "loading", className: "qwb-page-section" }, h(ui.Spinner, null)) : mine.length === 0 && q !== "" ? null : section("mine", t("page.mine"), mine.length === 0 ? h(ui.Empty, { title: t("hub.descriptionEmpty") }) : grid(mine.map(mineCard))),
						loading || (available.length === 0 && !shown.error) ? null : section("available", t("page.installable"), h(react.Fragment, null, shown.error ? h(ui.Notice, { tone: "warn" }, t("store.offline", { message: shown.error })) : null, available.length === 0 ? null : grid(available.map(availableCard)))),
						starters
					];
				}
				// 搜了没有对得上的
				const nothing = q !== "" && body.every((x) => x === null);
				return h("div", { className: "qwb-page" },
					h("div", { className: "qwb-page-scroll" }, h("div", { className: "qwb-page-content" },
						h("div", { className: "qwb-page-top", "data-window-drag": true }, h(ui.HeroHeader, {
							lead: t("page.lead"),
							title: t("hub.title"),
							tail: t("page.tail"),
							icon: h(PanelIcon, { size: 18 }),
							art: "wb"
						}, h(ui.Tabs, { items: [{ value: "common", label: t("page.common") }, { value: "all", label: t("page.all") }], value: tab, onChange: setTab }), h("div", { className: "qwb-page-actions" },
							h("div", { className: "qwb-page-search", "data-window-drag-recall": "" }, h(ui.SearchInput, {
								value: query,
								placeholder: t("page.search"),
								"aria-label": t("page.search"),
								onValueChange: setQuery,
								onKeyDown: (event) => {
									if (event.key === "Escape" && query !== "") {
										event.preventDefault();
										setQuery("");
									}
								}
							})),
							startCreate === null ? null : h(ui.Button, { variant: "primary", icon: iconFor("lucide:plus", 14), onClick: () => startCreate?.() }, t("hub.create"))))),
						error ? h(ui.Notice, { tone: "danger", onClose: () => setError(null) }, t("page.failed", { message: error })) : null,
						...body,
						nothing ? h("div", { className: "qwb-page-section" }, h(ui.Empty, { icon: iconFor("lucide:search", 28), title: t("page.noResult") })) : null
					)),
					h(ui.ConfirmDialog, { open: asking !== null, title: asking ? t("store.uninstallTitle", { label: asking.label }) : "", confirmText: t("store.uninstall"), danger: true, onCancel: () => setAsking(null), onConfirm: () => uninstall(asking) }, t("store.uninstallBody")),
					h(ui.ConfirmDialog, { open: trusting !== null, title: trusting ? t("store.trustTitle", { label: trusting.label }) : "", confirmText: t("store.trust"), onCancel: () => setTrusting(null), onConfirm: () => trust(trusting) }, t("store.trustBody")),
					h(ui.ConfirmDialog, { open: deleting !== null, title: deleting ? t("store.deleteTitle", { label: deleting.label }) : "", confirmText: t("store.delete"), danger: true, onCancel: () => setDeleting(null), onConfirm: () => removeMine(deleting) }, t(isWindows ? "store.deleteBodyWin" : "store.deleteBody")));
			};
		}
		//#endregion
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-workbench: dictionaries");
			ctx.effect(() => registerDebug(), "qiao-workbench: debug menu");
			const opener = (path) => openProjectFile(path);
			ctx.effect(() => {
				const openers = globalThis[Symbol.for("qiao.bot.fileOpeners")] ??= new Set();
				openers.add(opener);
				return () => openers.delete(opener);
			}, "qiao-workbench: file opener");
			const t = ctx.locale.bind(NS);
			// 工作台动作（wb.request）：桥转过来的请求由这里校验、确认、发给 Bot。
			ctx.effect(() => {
				const key = Symbol.for("qiao.workbench.request");
				const service = makeRequestAction(t);
				globalThis[key] = service;
				return () => {
					if (globalThis[key] === service) delete globalThis[key];
				};
			}, "qiao-workbench: actions");
			installCss();
			const sidebar = ctx.sidebarRight;
			followTheme(ctx);
			// 左侧栏「工作台」（Agent 模式；排在知识库后面）和它的主区页面
			ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: PAGE_ID, locale: NS }, makeWorkbenchPage(sidebar)));
			ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id: PAGE_ID, order: 7, label: () => t("hub.title"), locale: NS }, PanelIcon));
			ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({
				name: "tool.call.toolview",
				key: "workbench_install",
				locale: NS,
				inject: (sessionId) => ({ sessionId })
			}, WorkbenchInstallRow));
			ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({
				name: "tool.call.toolview",
				key: "workbench_open",
				locale: NS,
				inject: (sessionId) => ({ sessionId, sidebar })
			}, WorkbenchToolRow));
			let disposed = false;
			ctx.effect(() => () => {
				disposed = true;
			}, "qiao-workbench: alive");
			ctx.effect(() => {
				const onRefOpen = (event) => applyRefOpen(event.detail, sidebar);
				window.addEventListener("qiao:ref-open", onRefOpen);
				return () => window.removeEventListener("qiao:ref-open", onRefOpen);
			}, "qiao-workbench: open references");
			// Bot 页的插槽（dsh-qiao-bot 声明；没有那个插件时这些注册不会显示）。
			ctx.slots.inject("qiao.bot.head.tools", () => ctx.slots.register({ name: "qiao.bot.head.tools", id: "qiao-workbench", order: 20, locale: NS }, BotHeadButton));
			ctx.slots.inject("qiao.bot.sides", () => ctx.slots.register({ name: "qiao.bot.sides", key: BOT_SIDE_KEY, locale: NS }, BotWorkbenchSide));
			ctx.slots.inject("qiao.bot.banners", () => ctx.slots.register({ name: "qiao.bot.banners", id: "qiao-workbench", order: 50, locale: NS }, BotSuggest));
			ctx.slots.inject("qiao.bot.settings.sections", () => ctx.slots.register({ name: "qiao.bot.settings.sections", id: "qiao-workbench", order: 30, locale: NS }, BotWorkbenchSettings));
			// 种类表：启动时拉一次；「工作台」页里装上 / 卸载后再拉（refreshKinds）。
			const registeredKinds = new Set();
			// 只认最后发出的那次：连着两次改动（推送 changes）同时拉两次，先发的后回来不能把新的种类表、版本号盖回去。
			let kindsSeq = 0;
			const syncKinds = () => {
				const mine = ++kindsSeq;
				return syncKindsOnce(mine);
			};
			const syncKindsOnce = (mine) => api("GET", "kinds").then((data) => {
				if (disposed || mine !== kindsSeq) return;
				kindsById.clear();
				for (const kind of data.kinds ?? []) kindsById.set(kind.id, kind);
				for (const kind of data.kinds ?? []) editBus.set(kind.id, kind.editing === true, kind.editChat ?? null, kind.editManual === true);
				kindsLoaded = true;
				// 工具在对话里的名字（dsh-qiao-chat 的 namedTools）：它还没装上就留给它装上时取。
				const named = (data.kinds ?? []).map((kind) => ({ id: kind.id, label: kind.label, tools: Array.isArray(kind.tools) ? kind.tools : [] }));
				globalThis[Symbol.for("qiao.chat.namedPacks")] = named;
				globalThis[Symbol.for("qiao.chat.namedTools")]?.setPacks(named);
				userStamps.clear();
				for (const [id, stamp] of Object.entries(data.stamps ?? {})) userStamps.set(id, stamp);
				if (typeof data.version === "number") userVersion = data.version;
				kindsChanged();
				for (const kind of data.kinds ?? []) {
					// 已经登记过的不再登记（运行中装上新的工作台时只补新的）。
					if (!kind.ok || registeredKinds.has(kind.id)) continue;
					registeredKinds.add(kind.id);
					const id = registrationIdOf(kind.id);
					const tabKind = tabKindOf(kind.id);
					const commandId = `workbench.${kind.id}.new`;
					ctx.inject(["shortcuts"], (scope) => {
						scope.effect(() => scope.shortcuts.register({
							id: commandId,
							label: () => kind.label,
							aliases: [kind.id, "workbench"],
							defaults: {},
							regions: ["page", "editable", "terminal"],
							modals: [],
							resolve: ({ target: element }) => {
								const target = sidebar.commandTarget(element);
								if (target === undefined) return { status: "blocked", reason: "" };
								return { status: "handled", run: () => sidebar.openTabFromTarget(tabKind, target) };
							}
						}), `qiao-workbench: ${commandId}`);
					});
					ctx.effect(() => ctx.sidebarRightTabs.register({
						id,
						kind: tabKind,
						multiple: true,
						keepMounted: true,
						title: () => kind.label,
						// 「开始」页不再每种一张卡（用户 12-10：工作台多了挤满），统一走一张「工作台」（WorkbenchHub）。
						guide: []
					}), `qiao-workbench: tab ${kind.id}`);
					ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: id, locale: NS }, makeBody(kind.id, kind.label, sidebar)));
					ctx.slots.inject("sidebar.right.pane.tab.title", () => ctx.slots.register({ name: "sidebar.right.pane.tab.title", key: id, locale: NS }, makeTitle(kind.id, kind.label)));
				}
			}, () => {
				if (disposed || kindsLoaded) return;
				kindsLoaded = true;
				kindsChanged();
			});
			// 「开始」页那一张「工作台」：有能用的工作台才登记（一次）。
			let hubRegistered = false;
			const registerHub = () => {
				// 一个工作台都没有也登记：里面有「创建工作台」和「更多工作台…」。
				if (hubRegistered) return;
				hubRegistered = true;
				ctx.inject(["shortcuts"], (scope) => {
					scope.effect(() => scope.shortcuts.register({
						id: HUB_COMMAND,
						label: () => t("hub.title"),
						aliases: ["workbench", "工作台"],
						defaults: {},
						regions: ["page", "editable", "terminal"],
						modals: [],
						resolve: ({ target: element }) => {
							const target = sidebar.commandTarget(element);
							if (target === undefined) return { status: "blocked", reason: "" };
							return { status: "handled", run: () => sidebar.openTabFromTarget(HUB_KIND, target) };
						}
					}), "qiao-workbench: hub command");
				});
				ctx.effect(() => ctx.sidebarRightTabs.register({
					id: HUB_ID,
					kind: HUB_KIND,
					multiple: false,
					title: () => t("hub.title"),
					guide: [{
						id: "new",
						commandId: HUB_COMMAND,
						// 开始页顺序：项目文件 10、终端 20、侧边对话 40（dsh）、浏览器 45、工作台 50（用户 12-15：侧边对话放浏览器上方）。
						order: 50,
						title: () => t("hub.title"),
						// 固定一句（用户 12-10：只装了剪辑时副标题就剩「剪辑」两个字，不像说明）；装了哪些点进去看。
						// 一个都没有时点进去只有「创建工作台」：说那个（用户 12-11）。
						description: () => t(kindsById.size > 0 ? "hub.description" : "hub.descriptionEmpty"),
						icon: WorkbenchArt
					}]
				}), "qiao-workbench: hub tab");
				ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({ name: "sidebar.right.pane.tab", key: HUB_ID, locale: NS }, makeHub(sidebar)));
			};
			refreshKinds = () => syncKinds().then(registerHub);
			// Agent 调了页面工具、却没有开着的工作台页面（用户在看别的会话、在手机上）：在后台挂一个看不见的工作台页面来跑
			//（同一个沙箱，打开这个会话最近用的项目；用户 12-11）。窗口藏着也照样问；3 分钟没再用就卸掉。
			ctx.effect(() => {
				let reactDom = null;
				try {
					reactDom = require("react-dom/client");
				} catch {
					try {
						reactDom = require("react-dom");
					} catch {}
				}
				const hosts = new Map();
				const unmount = (key) => {
					const host = hosts.get(key);
					if (!host) return;
					hosts.delete(key);
					try {
						host.root.unmount();
					} catch {}
					host.el.remove();
				};
				const mount = (o) => {
					const key = `${o.packId}\0${o.sessionId}\0${o.folder}`;
					const now = Date.now();
					const old = hosts.get(key);
					if (old) {
						old.seen = now;
						return;
					}
					if (typeof reactDom?.createRoot !== "function" || typeof document === "undefined") return;
					const el = document.createElement("div");
					el.setAttribute("aria-hidden", "true");
					el.dataset.qwbBackground = o.packId;
					el.style.cssText = "position:fixed;left:-10000px;top:0;width:480px;height:640px;opacity:0;pointer-events:none;overflow:hidden";
					document.body.appendChild(el);
					const root = reactDom.createRoot(el);
					root.render(h(SandboxEditor, { t, kind: o.packId, label: o.label ?? o.packId, folder: o.folder, where: { session: o.sessionId }, background: true }));
					hosts.set(key, { el, root, seen: now });
				};
				// 要开的后台页面：服务端推 orphans（有调用排了 1 秒没人领）时才问一次，不再每 1.5 秒问（用户 12-15）。
				const fetchOrphans = () => {
					if (disposed) return;
					void api("GET", "ui-orphans").then((data) => {
						for (const o of Array.isArray(data?.orphans) ? data.orphans : []) mount(o);
					}, () => {});
				};
				// 3 分钟没再用的后台页面卸掉：只看本地时间，不发请求。
				const sweep = setInterval(() => {
					for (const [key, host] of hosts) if (Date.now() - host.seen > 180e3) unmount(key);
				}, 30e3);
				// 自己做的工作台在改（Agent 边改边看）：服务端推 changes 带版本号，变了重拉种类表（新的工作台能开、开着的界面重新载入）。
				const sawVersion = (version) => {
					if (typeof version !== "number" || version === userVersion) return;
					userVersion = version;
					void refreshKinds();
				};
				const stop = openPush((event, data) => {
					if (disposed) return;
					if (event === "hello") {
						// 连上 / 重连：断开期间漏掉的补一遍。
						sawVersion(data?.version);
						fetchOrphans();
					} else if (event === "orphans") fetchOrphans();
					else if (event === "changes") sawVersion(data?.version);
				});
				return () => {
					stop();
					clearInterval(sweep);
					for (const key of [...hosts.keys()]) unmount(key);
				};
			}, "qiao-workbench: background pages + changes (push)");
			// 自己做的工作台的标签右键：「编辑模式」（页面上浮工具栏：选元素发给 AI、看日志；用户 12-11）。
			ctx.slots.inject("contextMenu.icon", () => ctx.slots.register({ name: "contextMenu.icon", key: "qiao-workbench.edit" }, () => iconFor("lucide:pencil-ruler", 16)));
			ctx.slots.inject("contextMenu.icon", () => ctx.slots.register({ name: "contextMenu.icon", key: "qiao-workbench.switch" }, () => iconFor("lucide:folder-open", 16)));
			{
				ctx.effect(() => ctx.contextMenus.register({
					id: "qiao-workbench.edit",
					target: "tab",
					order: 10,
					resolve: ({ tab: given, sessionId }) => {
						// 菜单给的 tab 可能只带 id：到右栏的标签列表里找全的（kind、navigation.params.folder）
						const tab = (sidebar?.tabsIn?.(sessionId) ?? []).find((x) => x.id === given?.id) ?? given;
						const kind = typeof tab?.kind === "string" && tab.kind.startsWith("workbench-") ? tab.kind.slice("workbench-".length) : null;
						const info = kind === null ? undefined : kindsById.get(kind);
						const folder = tab?.navigation?.params?.folder;
						if (info === undefined || typeof folder !== "string" || folder === "") return [];
						const items = [];
						// 「切换账本…」：开一个这个工作台的空标签（项目列表：新建、切换、改名、复制、删除都在里面，用户 12-11）
						if (info.project !== false) items.push({ id: "switch", icon: { key: "qiao-workbench.switch" }, label: unitT(t, kind)("menu.switch"), run: () => sidebar?.openTabIn?.(sessionId, tabKindOf(kind)) });
						if (info.user === true && info.ui === true && !editBus.get(kind)) items.push({ id: "edit", icon: { key: "qiao-workbench.edit" }, label: t("edit.menu"), run: () => void startEditHere(kind, sessionId).catch(() => {}) });
						return items;
					}
				}), "qiao-workbench: tab menu");
			}
			ctx.inject(["uiWorkspace"], (scope) => {
				startCreate = (prompt = null) => void createWorkbench(scope, t, typeof prompt === "string" ? prompt : null);
				startEditFn = (kind) => startEdit(scope, sidebar, kind, t);
				pageScope = scope;
				kindsChanged();
				scope.effect(() => () => {
					startEditFn = null;
					startCreate = null;
					if (pageScope === scope) pageScope = null;
				}, "qiao-workbench: create entry");
			});
			ctx.inject(["layout"], (scope) => {
				appLayout = scope.layout ?? null;
				scope.effect(() => () => {
					appLayout = null;
				}, "qiao-workbench: layout");
			});
			void syncKinds().then(registerHub);
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.__test = { editBus, editShownIn, finishEdit, botEditable, startBotEdit, askCreateIn, parseResult, baseName, tabKindOf, openInSidebar, matchesBot, openProjectFile, kindsById, botTabs, editorLinks, projectOwners, projectLink, refFrom, referFromEditor, projectPath, applyRefOpen, pointRef, cleanRef, bridgeCall, makeRequestAction, actionAsk };
		return module.exports;
	}
});
