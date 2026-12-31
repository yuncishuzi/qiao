window.__ModuleLoader__.load({
	id: "dsh-qiao-extensions",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		// 只拿 dsh 的图标（侧栏入口的「插件」风车要和 dsh 侧栏其他图标一致）；控件全用 qiao-ui。
		let primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		const ui = require("dsh-qiao-ui");
		const h = react.createElement;
		const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = react;
		//#region 文案
		const NS = "qiaoExtensions";
		const DICTS = {
			zh: {
				panel: "扩展",
				title: "扩展",
				"hero.lead": "多学几样",
				"hero.tail": "连上你常用的工具",
				search: "搜索技能、MCP、插件",
				noResult: "没有找到「{query}」",
				"filter.all": "全部",
				"filter.mcp": "MCP",
				attention: "有需要处理的问题",
				"section.connect": "连接",
				"section.connect.meta": "以你的身份使用这些工具",
				"section.ability": "能力",
				"section.plugins": "插件",
				back: "扩展",
				"office.title": "办公文档",
				"office.ready": "已就绪 · Word、PowerPoint、Excel",
				"office.noRender": "已就绪 · 不能预览排版",
				"office.missing": "Office 组件没准备好，重启 Qiao 会再试一次",
				"office.reason": "Office 组件没装好：{message}",
				"office.reasonFull": "原因：{message}",
				"office.retry": "重试",
				"office.retrying": "正在重装 Office 组件…",
				"office.installing": "正在后台安装 Office 组件…",
				"office.pending": "已装好，Qiao 空闲时会自动启用",
				"office.waitBusy": "已装好，等手上的任务做完就启用",
				"office.enable": "立即启用",
				"office.enabling": "正在启用，页面会重新载入…",
				"office.enableNoShell": "这个窗口不能直接启用：重启 Qiao 后就能用。",
				"office.enableSlow": "还没启用上：重启 Qiao 也能让它生效。",
				"office.retryTimeout": "还没装完：可以过一会儿再看，或者重启 Qiao 让它自己再试一次。",
				"office.retryNoApi": "读不到安装状态：重启 Qiao 会再试一次。",
				"office.retryNoShell": "这个窗口不能直接重试：重启 Qiao 会再试一次。",
				"office.external": "当前用的是外部的 dsh，Office 组件不启用",
				"office.externalFull": "Qiao 用的是外部的 dsh：{message}。Office 组件要用 Qiao 自带运行时里的 Node，所以这种情况下没有启用。",
				"office.externalHow": "想用 Office 组件：去掉环境变量 DSH_EXE，让 Qiao 用它自己的运行时；重启 Qiao 后它会自己装好。",
				"cap.title": "MCP 服务器",
				"cap.emptyTitle": "还没有 MCP 服务器",
				"cap.emptySub": "点右上角「添加 MCP 服务器」填启动命令，或在对话里跟 agent 说要连哪个，比如「帮我连接 context7 的 MCP 服务器」",
				"cap.add": "添加 MCP 服务器",
				"cap.addTitle": "添加 MCP 服务器",
				"cap.addName": "名称",
				"cap.addNamePlaceholder": "小写字母、数字和短横线",
				"cap.addCommand": "程序",
				"cap.addCommandPlaceholder": "启动 MCP 的程序，可以直接粘贴路径",
				"cap.addArgs": "参数",
				"cap.addArgsPlaceholder": "没有可以不填；多个用空格分开，含空格的用引号括起来",
				"cap.addNote": "在这里添加的本地命令直接算已允许，所有会话从下一条消息起可用；之后可以在详情里改成只给部分 Bot。",
				"cap.addSave": "添加",
				"cap.addCancel": "取消",
				"cap.added": "已添加 {name}，下一条消息起可用",
				"cap.addBadName": "名称只用小写字母、数字和单个短横线，32 个字符以内，不能叫 github",
				"cap.addTaken": "已经有叫 {name} 的了，换个名称，或先删掉原来的",
				"cap.addNoCommand": "填一下启动它的程序",
				"cap.addBadQuote": "参数里的引号没有配对",
				"cap.addByAgent": "让 Agent 添加",
				"cap.agentPrompt": "我想在 Qiao 里添加一个 MCP 服务器。请查清楚它的启动程序和参数，然后用 add_mcp_server 工具添加，我会在对话里的卡片上确认；没有这个工具的话，只回复三行：名称、程序、参数，我自己到「扩展 → 添加 MCP 服务器」里填。只查这个 MCP 本身怎么启动；不要读 Qiao 的数据目录、不要调 Qiao 的内部接口、不要改配置或装插件，也不要自己启动它来「验证」。\n\n要添加的是：",
				"cap.loading": "正在读取…",
				"cap.ready": "已连接",
				"cap.needs": "待允许",
				"cap.connecting": "正在连接",
				"cap.error": "出错：{message}",
				"cap.idle": "已允许，下一条消息起可用",
				"cap.unattached": "还没勾选 Bot",
				"cap.everyone": "所有会话",
				"cap.otherTools": "{count} 个工具",
				"cap.otherOff": "已停用",
				"cap.fromConfig": "写在配置文件里",
				"cap.fromPlugin": "插件 {name} 带的",
				"cap.fromManager": "dsh 设置里加的",
				"cap.fromRegistered": "插件注册的",
				"cap.off": "已关闭",
				"cap.notInQiao": "Qiao 里不用",
				"cap.switch": "在 Qiao 里使用",
				"cap.otherEntry": "配置条目",
				"cap.scope": "谁能用",
				"cap.scopeAll": "所有会话（普通会话和全部 Bot）",
				"cap.scopeBots": "只给勾选的 Bot",
				"cap.noBots": "还没有 Bot。",
				"cap.scopeError": "没改成：{message}",
				"cap.stdio": "本地命令",
				"cap.http": "HTTP 地址",
				"cap.allow": "允许",
				"cap.why": "允许之前它的工具不会提供给助手。",
				"cap.bots": "挂在：{names}",
				"cap.readError": "读不到 MCP 服务器：{message}",
				"cap.import": "导入",
				"cap.needsAuth": "需要登录",
				"cap.signIn": "登录",
				"cap.signOut": "退出登录",
				"cap.signingIn": "等你在浏览器里完成授权…",
				"cap.signInFailed": "登录没有完成：{message}",
				"cap.signedIn": "已登录 {name}",
				"cap.signedOut": "已退出 {name} 的登录",
				"cap.test": "测试连接",
				"cap.testOk": "连接成功，共 {count} 个工具",
				"cap.testFail": "测试失败：{message}",
				"cap.edit": "编辑",
				"cap.editTitle": "编辑 {name}",
				"cap.saved": "已保存 {name}",
				"cap.transport": "连接方式",
				"cap.stdioShort": "本地命令",
				"cap.httpShort": "远程地址",
				"cap.url": "地址",
				"cap.badUrl": "请填以 http:// 或 https:// 开头的地址",
				"cap.auth": "认证",
				"cap.authNone": "无",
				"cap.authBearer": "Bearer 令牌",
				"cap.authOAuth": "OAuth 登录",
				"cap.token": "令牌",
				"cap.badToken": "请填令牌",
				"cap.stored": "已保存，留空则不变",
				"cap.clientId": "Client ID（可选）",
				"cap.oauthScope": "Scope（可选）",
				"cap.oauthNote": "保存后会打开浏览器，在那里完成授权",
				"cap.env": "环境变量",
				"cap.headers": "请求头",
				"cap.cwd": "工作目录（可选）",
				"cap.rowKey": "名称",
				"cap.rowValue": "值",
				"cap.asSecret": "作为密钥",
				"cap.removeRow": "删除这一行",
				"cap.addRow": "添加一行",
				"cap.badKey": "名称只能用字母、数字、下划线和连字符",
				"cap.secretPurpose": "MCP 服务器 {name}",
				"import.title": "导入 MCP 服务器",
				"import.intro": "从 Claude、Claude Code、Codex 的配置里导入。只导入名称和启动命令或地址；环境变量、请求头和认证请在导入后补上。",
				"import.scanning": "正在读取配置…",
				"import.missing": "没有找到配置文件",
				"import.unreadable": "读不了这个配置文件",
				"import.invalid": "这个配置文件格式不对",
				"import.empty": "里面没有 MCP 服务器",
				"import.project": "项目 {project}",
				"import.sameName": "已有同名",
				"import.disabled": "原来已停用",
				"import.blocked.transport": "不支持 {detail} 连接方式",
				"import.blocked.environment": "在别的环境（{detail}）里运行",
				"import.blocked.entry": "配置不完整",
				"import.blocked.name": "名称没法转换",
				"import.risk": "导入后，Qiao 会以你的身份在这台电脑上运行：{commands}。只导入你信任的命令。",
				"import.acknowledge": "我了解这些命令会以我的权限运行",
				"import.confirm": "导入 {count} 个",
				"import.imported": "已导入",
				"import.skipped": "没有导入：已有同名，或配置变了",
				"import.failed": "没有完成：{message}",
				"import.done": "完成",
				"preset.connect": "连接",
				"preset.example": "连接后可以这样说：",
				"preset.previewAlt": "{name} 功能预览",
				"preset.connected": "已连接",
				"preset.disconnect": "断开",
				"preset.disconnectTitle": "断开 {name}？",
				"preset.disconnectBody": "会删除在这台电脑上保存的授权，之后要用需要重新连接。",
				"preset.taken": "已经有一个叫 {name} 的 MCP 服务器，先改名或删掉它",
				"cap.retry": "重新检查",
				"cap.delete": "删除",
				"cap.deleteTitle": "删除「{name}」？",
				"cap.deleteAsk": "用着它的会话会立刻失去它的工具，删了要重新建。",
				"cap.deleteYes": "删除",
				"cap.allowed": "已允许「{name}」，下一条消息起可用。",
				"cap.deleted": "已删除「{name}」。",
				"office.logHint": "装不上的原因记在 Qiao 的日志里：Windows 是 %LOCALAPPDATA%/Qiao/logs/qiao.log，Mac 是 ~/Library/Application Support/Qiao/logs/qiao.log。把这个文件发给客服就能定位。",
				"office.intro": "让 agent 读写 Word、PowerPoint、Excel，并在生成后检查排版。组件随 Qiao 安装，在启动时准备好。",
				"office.docx": "Word（.docx）读写、按模板生成",
				"office.pptx": "PowerPoint（.pptx）读写",
				"office.xlsx": "Excel（.xlsx）读写、数据处理",
				"office.render": "生成后渲染成图片检查版式",
				"office.renderOff": "这个版本的 Qiao 不带排版预览，生成的文档看不到版式",
				"office.fonts": "中文默认用宋体（正文）和黑体（标题），Windows 与 Mac 上的 Word 都能正常显示。",
				"browser.title": "Chrome、Edge 浏览器",
				"browser.stores": "安装扩展：",
				"browser.storeChrome": "Chrome 应用商店",
				"browser.storeEdge": "Edge 加载项",
				"browser.off": "未开启",
				"browser.restart": "重启 Qiao 后生效",
				"browser.failed": "浏览器组件没下载好：{message}",
				"browser.downloading": "浏览器组件正在后台下载",
				"browser.howDownloading": "Qiao 正在后台下载浏览器组件，下载好后这里会自己更新。",
				"browser.checking": "正在检查…",
				"browser.preparing": "正在准备浏览器…",
				"browser.error": "检查失败：{message}",
				"browser.errorHow": "检查时浏览器没有响应。确认浏览器能正常打开后点「重新检查」。",
				"browser.connected": "已连接",
				"browser.noBrowser": "需要 Chrome 或 Edge",
				"browser.offline": "{name} 里的扩展还没连上",
				"browser.outdated": "{name} 里的扩展版本太旧",
				"browser.update": "更新扩展",
				"browser.howOutdated": "{name} 里的 BrowserSkill 扩展是旧版，连不上现在的 Qiao。在浏览器地址栏输入 chrome://extensions（Edge 是 edge://extensions），打开「开发者模式」，点「更新」；还是旧版的话，点「更新扩展」打开商店页，先移除扩展再重新添加。更新好后点工具栏的 BrowserSkill 图标打开「本地连接」，看到 Connected 后点「重新检查」。",
				"browser.noExtension": "还没装 BrowserSkill 扩展",
				"browser.unknown": "未连接",
				"browser.connect": "连接",
				"browser.install": "安装扩展",
				"browser.getEdge": "安装 Edge",
				"browser.recheck": "重新检查",
				"browser.toggleFailed": "开关没切换成功，重启 Qiao 后再试",
				"browser.intro": "agent 在你自己的 Chrome 或 Edge 里操作网页，用你已经登录的账号；它在后台新开的窗口里工作，不抢你正在用的窗口。",
				"browser.howOffline": "在 {name} 工具栏点开 BrowserSkill 扩展（在拼图图标里能找到），打开「本地连接」，看到 Connected 后点「重新检查」。",
				"browser.howInstall": "已在浏览器里打开 BrowserSkill 扩展的安装页：点「获取」或「添加至 Chrome」安装，装好后点工具栏的 BrowserSkill 图标打开「本地连接」，看到 Connected 后点「重新检查」。",
				"browser.howNoBrowser": "这台电脑没有 Chrome 或 Edge。建议安装 Edge（国内可以直接访问它的扩展商店），装好后回来点「重新检查」。",
				"browser.done": "浏览器已连接，agent 可以使用了。",
				"browser.backup": "网页任务默认用内置浏览器；只有你点名要用自己的 Chrome / Edge、要用那里已经开着的标签，或者内置浏览器做不了时，agent 才用这里。不装扩展也不影响使用。",
				"plugins.title": "插件管理",
				"plugins.status": "内置插件的设置与插件市场",
				"plugins.add": "添加插件",
				"plugins.fromFolder": "从文件夹安装",
				"plugins.fromPackage": "从压缩包安装",
				"plugins.market": "插件市场",
				"plugins.off": "已停用",
				"plugins.broken": "没能载入",
				"plugins.switch": "启用",
				"plugins.loading": "正在读取插件…",
				"plugins.readError": "读不到插件列表：{message}",
				"plugins.retry": "重试",
				"plugins.toggleError": "没能切换「{name}」：{message}",
				"install.title": "安装插件",
				"install.reading": "正在读取插件…",
				"install.version": "版本 {version}",
				"install.from": "来自 {path}",
				"install.ask": "插件能在这台电脑上运行程序，只装你信任的。",
				"install.go": "安装",
				"install.cancel": "取消",
				"install.installing": "正在安装「{name}」…",
				"install.done": "已装好「{name}」",
				"install.restart": "已装好「{name}」，重启 Qiao 后生效",
				"install.view": "查看",
				"install.close": "完成",
				"install.builds": "「{name}」安装时要运行这些包自带的脚本：{list}",
				"install.allow": "允许并安装",
				"install.notBundle": "这不是 Qiao 能用的插件。",
				"install.already": "这个插件已经装过了。",
				"install.failed": "没装上：{message}",
				"install.log": "安装记录：{path}",
				"install.badName": "选一个插件压缩包（.tgz、.zip、.tar、.7z 等），解压好的请用「从文件夹安装」。",
				"install.badArchive": "解不开这个压缩包：{message}",
				"install.tooLarge": "压缩包超过 200 MB。"
			},
			en: {
				panel: "Extensions",
				title: "Extensions",
				"hero.lead": "Learn more with",
				"hero.tail": "Connect the tools you use",
				search: "Search skills, MCP, plugins",
				noResult: "Nothing matches “{query}”",
				"filter.all": "All",
				"filter.mcp": "MCP",
				attention: "Something needs attention",
				"section.connect": "Connections",
				"section.connect.meta": "The agent uses these tools as you",
				"section.ability": "Abilities",
				"section.plugins": "Plugins",
				back: "Extensions",
				"office.title": "Office documents",
				"office.ready": "Ready · Word, PowerPoint, Excel",
				"office.noRender": "Ready · no layout preview",
				"office.missing": "The Office component is not ready; Qiao tries again on restart",
				"office.reason": "The Office component did not install: {message}",
				"office.reasonFull": "Reason: {message}",
				"office.retry": "Try again",
				"office.retrying": "Reinstalling the Office component…",
				"office.installing": "Installing the Office component in the background…",
				"office.pending": "Installed; turns on by itself when Qiao is idle",
				"office.waitBusy": "Installed; turns on once the running task finishes",
				"office.enable": "Enable now",
				"office.enabling": "Enabling; the page reloads…",
				"office.enableNoShell": "This window cannot enable it directly: it works after restarting Qiao.",
				"office.enableSlow": "Not enabled yet: restarting Qiao enables it too.",
				"office.retryTimeout": "Not finished yet: check again later, or restart Qiao and it tries again by itself.",
				"office.retryNoApi": "Cannot read the install status: restarting Qiao tries again.",
				"office.retryNoShell": "This window cannot retry directly: restarting Qiao tries again.",
				"office.external": "Qiao runs an external dsh here, so the Office component is off",
				"office.externalFull": "Qiao runs an external dsh: {message}. The Office component needs the Node inside Qiao's own runtime, so it is not enabled in this mode.",
				"office.externalHow": "To use the Office component: remove the DSH_EXE environment variable so Qiao runs its own runtime, then restart Qiao; it installs by itself.",
				"cap.title": "MCP servers",
				"cap.emptyTitle": "No MCP servers yet",
				"cap.emptySub": "Click Add MCP server to enter its command, or tell the agent in a chat which one to connect, for example \"Connect the context7 MCP server\"",
				"cap.add": "Add MCP server",
				"cap.addTitle": "Add an MCP server",
				"cap.addName": "Name",
				"cap.addNamePlaceholder": "Lowercase letters, digits, and hyphens",
				"cap.addCommand": "Program",
				"cap.addCommandPlaceholder": "The program that starts the server; paste its path",
				"cap.addArgs": "Arguments",
				"cap.addArgsPlaceholder": "Optional; separate with spaces, quote one that has spaces",
				"cap.addNote": "A local command added here counts as allowed: every Session can use it from the next message. You can limit it to some Bots in its details later.",
				"cap.addSave": "Add",
				"cap.addCancel": "Cancel",
				"cap.added": "Added {name}; usable from the next message",
				"cap.addBadName": "Use lowercase letters, digits, and single hyphens, up to 32 characters; \"github\" is reserved",
				"cap.addTaken": "{name} exists already. Pick another name, or delete the old one first",
				"cap.addNoCommand": "Enter the program that starts it",
				"cap.addBadQuote": "A quote in the arguments is not closed",
				"cap.addByAgent": "Let the agent add it",
				"cap.agentPrompt": "I want to add an MCP server to Qiao. Find out the program that starts it and its arguments, then add it with the add_mcp_server tool; I will confirm it on a card in this chat. If you do not have that tool, reply with just three lines: name, program, arguments, and I will fill them in under Extensions → Add MCP server myself. Only look into how this MCP server starts: do not read Qiao's data folders, call Qiao's internal APIs, edit configuration, or install plugins, and do not start it yourself to \"verify\" it.\n\nThe one to add:",
				"cap.loading": "Reading…",
				"cap.ready": "Connected",
				"cap.needs": "Needs approval",
				"cap.connecting": "Connecting",
				"cap.error": "Error: {message}",
				"cap.idle": "Allowed; usable from the next message",
				"cap.unattached": "No Bot chosen",
				"cap.everyone": "All Sessions",
				"cap.otherTools": "{count} tools",
				"cap.otherOff": "Turned off",
				"cap.fromConfig": "In a configuration file",
				"cap.fromPlugin": "Comes with the {name} plugin",
				"cap.fromManager": "Added in dsh settings",
				"cap.fromRegistered": "Registered by a plugin",
				"cap.off": "Turned off",
				"cap.notInQiao": "Not used in Qiao",
				"cap.switch": "Use in Qiao",
				"cap.otherEntry": "Configuration entry",
				"cap.scope": "Who can use it",
				"cap.scopeAll": "All Sessions (plain chats and every Bot)",
				"cap.scopeBots": "Only the Bots checked",
				"cap.noBots": "No Bots yet.",
				"cap.scopeError": "Not changed: {message}",
				"cap.stdio": "Local command",
				"cap.http": "HTTP address",
				"cap.allow": "Allow",
				"cap.why": "Until it is allowed, the Bot does not get its tools.",
				"cap.bots": "Used by: {names}",
				"cap.readError": "Cannot read the MCP servers: {message}",
				"cap.import": "Import",
				"cap.needsAuth": "Sign-in needed",
				"cap.signIn": "Sign in",
				"cap.signOut": "Sign out",
				"cap.signingIn": "Finish signing in in your browser…",
				"cap.signInFailed": "Sign-in did not finish: {message}",
				"cap.signedIn": "Signed in to {name}",
				"cap.signedOut": "Signed out of {name}",
				"cap.test": "Test connection",
				"cap.testOk": "Connected, {count} tools",
				"cap.testFail": "Test failed: {message}",
				"cap.edit": "Edit",
				"cap.editTitle": "Edit {name}",
				"cap.saved": "Saved {name}",
				"cap.transport": "Connection",
				"cap.stdioShort": "Local command",
				"cap.httpShort": "Remote URL",
				"cap.url": "URL",
				"cap.badUrl": "Enter a URL starting with http:// or https://",
				"cap.auth": "Authentication",
				"cap.authNone": "None",
				"cap.authBearer": "Bearer token",
				"cap.authOAuth": "OAuth sign-in",
				"cap.token": "Token",
				"cap.badToken": "Enter the token",
				"cap.stored": "Saved; leave empty to keep it",
				"cap.clientId": "Client ID (optional)",
				"cap.oauthScope": "Scope (optional)",
				"cap.oauthNote": "After saving, your browser opens to finish signing in",
				"cap.env": "Environment variables",
				"cap.headers": "Request headers",
				"cap.cwd": "Working folder (optional)",
				"cap.rowKey": "Name",
				"cap.rowValue": "Value",
				"cap.asSecret": "Secret",
				"cap.removeRow": "Remove this row",
				"cap.addRow": "Add a row",
				"cap.badKey": "Names use letters, digits, underscores and hyphens",
				"cap.secretPurpose": "MCP server {name}",
				"import.title": "Import MCP servers",
				"import.intro": "Import from the settings of Claude, Claude Code and Codex. Only names and commands or URLs come over; add environment variables, headers and authentication afterwards.",
				"import.scanning": "Reading settings…",
				"import.missing": "No settings file",
				"import.unreadable": "Cannot read this settings file",
				"import.invalid": "This settings file is not valid",
				"import.empty": "No MCP servers in it",
				"import.project": "Project {project}",
				"import.sameName": "Name in use",
				"import.disabled": "Turned off there",
				"import.blocked.transport": "{detail} connections are not supported",
				"import.blocked.environment": "Runs in another environment ({detail})",
				"import.blocked.entry": "Incomplete entry",
				"import.blocked.name": "Name cannot be converted",
				"import.risk": "Once imported, Qiao runs these commands on this computer as you: {commands}. Import only commands you trust.",
				"import.acknowledge": "I understand these commands run with my permissions",
				"import.confirm": "Import {count}",
				"import.imported": "Imported",
				"import.skipped": "Not imported: the name is in use or the settings changed",
				"import.failed": "Not finished: {message}",
				"import.done": "Done",
				"preset.connect": "Connect",
				"preset.example": "Once connected, try: ",
				"preset.previewAlt": "Preview of {name}",
				"preset.connected": "Connected",
				"preset.disconnect": "Disconnect",
				"preset.disconnectTitle": "Disconnect {name}?",
				"preset.disconnectBody": "The sign-in saved on this computer is deleted; connect again to use it.",
				"preset.taken": "An MCP server named {name} exists already; rename or delete it first",
				"cap.retry": "Check again",
				"cap.delete": "Delete",
				"cap.deleteTitle": "Delete \"{name}\"?",
				"cap.deleteAsk": "The Sessions using it lose its tools at once, and it has to be created again.",
				"cap.deleteYes": "Delete",
				"cap.allowed": "Allowed \"{name}\"; usable from the next message.",
				"cap.deleted": "Deleted \"{name}\".",
				"office.logHint": "The reason is in Qiao's log: %LOCALAPPDATA%/Qiao/logs/qiao.log on Windows, ~/Library/Application Support/Qiao/logs/qiao.log on Mac. Send that file to support and it can be traced.",
				"office.intro": "Lets the agent read and write Word, PowerPoint and Excel files and check the layout afterwards. The component ships with Qiao and is prepared at startup.",
				"office.docx": "Word (.docx): read, write, fill templates",
				"office.pptx": "PowerPoint (.pptx): read and write",
				"office.xlsx": "Excel (.xlsx): read, write, process data",
				"office.render": "Renders the result to images to check the layout",
				"office.renderOff": "This Qiao build has no layout preview, so you cannot see how generated documents look",
				"office.fonts": "Chinese text defaults to SimSun (body) and SimHei (headings), which Word shows correctly on Windows and Mac.",
				"browser.title": "Chrome and Edge",
				"browser.stores": "Get the extension: ",
				"browser.storeChrome": "Chrome Web Store",
				"browser.storeEdge": "Edge Add-ons",
				"browser.off": "Off",
				"browser.restart": "Takes effect after restarting Qiao",
				"browser.failed": "The browser component did not download: {message}",
				"browser.downloading": "Downloading the browser component",
				"browser.howDownloading": "Qiao is downloading the browser component in the background; this card updates when it is done.",
				"browser.checking": "Checking…",
				"browser.preparing": "Preparing the browser…",
				"browser.error": "Check failed: {message}",
				"browser.errorHow": "The browser did not respond. Make sure it opens normally, then click Check again.",
				"browser.connected": "Connected",
				"browser.noBrowser": "Needs Chrome or Edge",
				"browser.offline": "The extension in {name} is not connected yet",
				"browser.outdated": "The extension in {name} is out of date",
				"browser.update": "Update extension",
				"browser.howOutdated": "The BrowserSkill extension in {name} is an old version that cannot connect to this Qiao. Type chrome://extensions (edge://extensions in Edge) in the address bar, turn on Developer mode and click Update; if it is still old, click Update extension to open its store page, remove it and add it again. Then open BrowserSkill from the toolbar, turn on Local connection, and click Check again once it shows Connected.",
				"browser.noExtension": "BrowserSkill extension not installed yet",
				"browser.unknown": "Not connected",
				"browser.connect": "Connect",
				"browser.install": "Install extension",
				"browser.getEdge": "Install Edge",
				"browser.recheck": "Check again",
				"browser.toggleFailed": "The switch did not change; restart Qiao and try again",
				"browser.intro": "The agent works in your own Chrome or Edge with the accounts you are signed in to, in a new background window that does not take over the one you are using.",
				"browser.howOffline": "In {name}, open the BrowserSkill extension from the toolbar (under the puzzle icon), turn on Local connection, and click Check again once it shows Connected.",
				"browser.howInstall": "The BrowserSkill install page is open in your browser: click Get or Add to Chrome, then open BrowserSkill from the toolbar, turn on Local connection, and click Check again once it shows Connected.",
				"browser.howNoBrowser": "This computer has neither Chrome nor Edge. Install Edge, then come back and click Check again.",
				"browser.done": "The browser is connected; the agent can use it now.",
				"browser.backup": "Web tasks use the built-in browser by default; the agent comes here only when you ask for your own Chrome or Edge, need a tab already open there, or the built-in browser cannot do it. You can skip the extension.",
				"plugins.title": "Manage plugins",
				"plugins.status": "Built-in plugin settings and the plugin market",
				"plugins.add": "Add plugin",
				"plugins.fromFolder": "Install from a folder",
				"plugins.fromPackage": "Install from an archive",
				"plugins.market": "Plugin market",
				"plugins.off": "Turned off",
				"plugins.broken": "Could not load",
				"plugins.switch": "Turn on",
				"plugins.loading": "Reading plugins…",
				"plugins.readError": "Could not read the plugin list: {message}",
				"plugins.retry": "Retry",
				"plugins.toggleError": "Could not switch “{name}”: {message}",
				"install.title": "Install plugin",
				"install.reading": "Reading the plugin…",
				"install.version": "Version {version}",
				"install.from": "From {path}",
				"install.ask": "Plugins can run programs on this computer. Only install ones you trust.",
				"install.go": "Install",
				"install.cancel": "Cancel",
				"install.installing": "Installing “{name}”…",
				"install.done": "“{name}” is installed",
				"install.restart": "“{name}” is installed and takes effect after Qiao restarts",
				"install.view": "View",
				"install.close": "Done",
				"install.builds": "Installing “{name}” runs scripts that come with these packages: {list}",
				"install.allow": "Allow and install",
				"install.notBundle": "This is not a plugin Qiao can use.",
				"install.already": "This plugin is already installed.",
				"install.failed": "Not installed: {message}",
				"install.log": "Install log: {path}",
				"install.badName": "Pick a plugin archive (.tgz, .zip, .tar, .7z …); for an unpacked one use Install from a folder.",
				"install.badArchive": "Could not unpack this archive: {message}",
				"install.tooLarge": "The archive is larger than 200 MB."
			}
		};
		//#endregion
		//#region 样式
		/**
		 * 视觉按 open-design 的扩展页 v2 稿（卡片、分区网格、弹窗、页头返回、侧栏小黄点）。
		 * 分区按内容定列：连接 2 列、能力 2 列（办公文档整行）、插件整行；主区窄于 700px 时全部单列。
		 */
		const CSS = ".qex-brand-img{width:32px;height:32px;display:block}" +
			// 状态点「正常」那圈 3px 光晕：qu-card-desc 是 overflow:hidden，左边留出来再拉回，文字仍和标题对齐（用户 12-14：绿点左边被截）。
			".qex-card .qu-card-desc{padding-left:3px;margin-left:-3px}" +
			".qex-preview{display:block;width:100%;height:auto;border-radius:var(--qu-r-lg);border:1px solid var(--qu-border)}" +
			".qex-example{color:var(--qu-fg)}" +
			".qex-form .qu-field{margin:0}" +
			".qex-pairs{display:flex;flex-direction:column;gap:var(--qu-s-2)}" +
			".qex-pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.4fr) auto auto;gap:var(--qu-s-2);align-items:center}" +
			".qex-import-group{display:flex;flex-direction:column;gap:var(--qu-s-1)}" +
			".qex-import-row{display:flex;align-items:center;gap:var(--qu-s-2);min-width:0}" +
			".qex-import-name{font-weight:var(--qu-fw-medium);color:var(--qu-fg)}" +
			".qex-page{container:qex/inline-size;display:flex;flex-direction:column;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden;color:var(--qu-fg);background:var(--qu-bg);font-size:var(--qu-fs-md);line-height:var(--qu-lh-md-loose)}" +
			".qex-page *,.qex-page *::before,.qex-page *::after,.qex-dialog-body,.qex-dialog-body *{box-sizing:border-box}" +
			".qex-scroll{flex:1;min-height:0;overflow-x:hidden;overflow-y:scroll;scrollbar-gutter:stable;--dsh-scrollbar-width:9px;--dsh-scrollbar-thumb-border:2px}" +
			".qex-content{max-width:calc(960px + 2 * clamp(24px,4vw,48px));margin:0 auto;padding:0 clamp(24px,4vw,48px) var(--qu-s-8)}" +
			/* 顶部 28px 留白算在页头里：页头带 data-window-drag，整条顶边都能拖动窗口（与知识库页、dsh 自动化任务页一样）。 */
			".qex-head{padding-top:28px}" +
			"[data-platform='darwin'] .qex-head{padding-top:calc(28px + var(--dsh-frame-top-clearance,0px))}" +
			"[data-platform='darwin'] .qex-page [data-window-drag]{-webkit-app-region:drag}" +
			"[data-platform='darwin'] .qex-page [data-window-drag] :is(button,a,input){-webkit-app-region:no-drag}" +
			".qex-section{margin-top:28px}" +
			/* 总览的页头（HeroHeader，上面留出工具行的高度，各页大标题起始高度一样）整条可以拖窗口。 */
			".qex-top{padding-top:22px}" +
			"[data-platform='darwin'] .qex-top{padding-top:calc(22px + var(--dsh-frame-top-clearance,0px))}" +
			"[data-platform='darwin'] .qex-top{-webkit-app-region:drag}" +
			"[data-platform='darwin'] .qex-top :is(button,input,label,[data-window-drag-recall]){-webkit-app-region:no-drag}" +
			/* 分类标签（qiao-ui Tabs）与搜索一行（HeroHeader 的 children）；窄时搜索换到下一行占满，标签放不下时横向滚动（Tabs 自带）。 */
			".qex-top .qu-hero-bar>.qu-tabs{flex:1 1 auto;min-width:0}" +
			/* 下面第一节的 28px 上边距接着页头算（原来 qex-bar 的 4px 下边距会和它合并，HeroHeader 里不会）。 */
			".qex-top .qu-hero-bar{margin-bottom:0}" +
			".qex-search{flex:none;width:260px}" +
			"@container qex (max-width:700px){.qex-search{flex:1 1 100%;width:auto}}" +
			/* 搜索时：没有对得上的卡片的分区、提示和空状态都藏起来；一张卡片都没有时显示「没有找到」。 */
			".qex-noresult{display:none!important;margin-top:28px}" +
			".qex-page[data-searching]:not(:has(.qex-card)) .qex-noresult{display:flex!important}" +
			".qex-page[data-searching] .qex-section:not(:has(.qex-card)){display:none}" +
			".qex-page[data-searching] :is(.qex-note,.qex-empty:not(.qex-noresult)){display:none}" +
			".qex-section-head{display:flex;align-items:center;gap:var(--qu-s-2);min-height:var(--qu-h-md);margin-bottom:var(--qu-s-2)}" +
			".qex-section-title{margin:0;font-size:var(--qu-fs-md);line-height:20px;font-weight:var(--qu-fw-semibold)}" +
			".qex-section-meta{color:var(--qu-subtle);font-size:var(--qu-fs-xs);line-height:18px}" +
			".qex-section-action{margin-left:auto;display:flex;align-items:center}" +
			".qex-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--qu-s-3)}" +
			".qex-grid[data-cols='1']{grid-template-columns:minmax(0,1fr)}" +
			".qex-grid>.qex-span{grid-column:1/-1}" +
			"@container qex (max-width:700px){.qex-grid{grid-template-columns:minmax(0,1fr)}}" +
			/* 能力卡（qiao-ui Card，ellipsis：标题和状态行一行省略）：只管版式和头部居中对齐。 */
			".qex-card{display:flex;flex-direction:column;justify-content:center;min-height:68px;padding:var(--qu-s-3) var(--qu-s-4)}" +
			".qex-wide{grid-column:1/-1}" +
			".qex-attention{border-color:var(--qu-warn-dot)}" +
			".qex-card .qu-card-head{align-items:center}" +
			".qex-card .qu-card-title{font-weight:var(--qu-fw-medium)}" +
			/* 状态行是 Status（圆点 + 文字，inline-flex）：Card 的 ellipsis 只省略纯文字，这里让 Status 不超出、文字自己省略。 */
			".qex-card .qu-card-desc>.qu-status{max-width:100%}" +
			".qex-ellipsis{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
			".qex-brand .qu-card-icon{background:none;box-shadow:none}" +
			".qex-card .qu-card-icon svg{width:auto;height:auto}" +
			".qex-chev{display:grid;place-items:center;color:var(--qu-subtle)}" +
			".qex-warn{color:var(--qu-warn)}" +
			/* 弹窗正文（qiao-ui Dialog 里）。 */
			".qex-dialog-body{display:flex;flex-direction:column;gap:var(--qu-s-3);font-size:var(--qu-fs-sm);line-height:var(--qu-lh-sm-loose);color:var(--qu-muted)}" +
			".qex-dialog-body p{margin:0}" +
			".qex-scope{display:flex;flex-direction:column;gap:var(--qu-s-2)}" +
			".qex-scope-title{color:var(--qu-fg);font-weight:var(--qu-fw-semibold)}" +
			".qex-scope-bots{display:flex;flex-wrap:wrap;gap:var(--qu-s-2) var(--qu-s-4);padding-left:var(--qu-s-6)}" +
			".qex-list{margin:0;padding-left:18px;color:var(--qu-muted);font-size:var(--qu-fs-sm);line-height:24px}" +
			".qex-gap{margin-bottom:var(--qu-s-3)}" +
			".qex-actions{display:flex;align-items:center;flex-wrap:wrap;gap:var(--qu-s-2)}" +
			".qex-install-name{font-weight:600;word-break:break-all}" +
			".qex-pre{white-space:pre-wrap;word-break:break-word}" +
			".qex-caption{color:var(--qu-subtle);font-size:var(--qu-fs-xs);line-height:18px}" +
			".qex-error{color:var(--qu-danger-text)}" +
			/* 侧栏「扩展」图标上的小黄点（qiao-ui Badge dot warn）：只在「需要处理」时亮，这里只管挂到图标右上角。 */
			".qex-panel-icon{position:relative;display:inline-grid;place-items:center}" +
			".qex-panel-icon>.qu-badge{position:absolute;top:-3px;right:-2px}" +
			/* 露出 dsh 插件页时插到它页面最前面的「‹ 扩展」（qiao-ui 的 ghost 按钮），并收掉它页头的顶部留白（页面 gap 32px，这里留 10px）。 */
			// 负的下边距让 dsh 的页面主体往上叠了 22px，又排在后面，会整个盖住「‹ 扩展」（悬停、点击都落到它身上）：
			// 这一行抬到上层，但只让按钮接鼠标，叠住的页头照常能点。这几处是贴合 dsh 页面外框的数值。
			".qex-crumb-host{position:relative;z-index:1;padding-top:28px;margin-bottom:-22px;pointer-events:none}" +
			".qex-crumb-host button{pointer-events:auto;margin-left:calc(-1 * var(--qu-s-2))}" +
			"[data-platform='darwin'] .qex-crumb-host{padding-top:calc(28px + var(--dsh-frame-top-clearance,0px));-webkit-app-region:drag}" +
			"[data-platform='darwin'] .qex-crumb-host button{-webkit-app-region:no-drag}" +
			":root section[data-plugin-panel]>.qex-crumb-host+header{padding-top:0}" +
			// dsh 自带的「连接器」页签（可选插件 dsh-client-ui-connectors）：Qiao 用自己的连接（扩展页「连接」分区），用户 12-14 定了
			// 不露出来。插件页的卡片带 data-plugin-package，按包名藏；Agent 推荐它的卡片由 qiao-bot 的 official-plugins 技能挡掉。
			"[data-plugin-package='@deepseek-ai/dsh-client-ui-connectors']{display:none!important}" +
			// 「更多」菜单（侧栏、会话视图栏）dsh 写死 288px，Qiao 里通常只剩「创建你的插件」一行，按内容收窄（右侧栏那个本来就是 max-content）。
			":is([class*='_moreMenu'],[class*='_viewsMoreMenu']){width:max-content!important;min-width:180px;max-width:min(320px,100vw - 24px)!important}";
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-extensions/page']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-extensions";
			tag.dataset.pluginCss = "dsh-qiao-extensions/page";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		//#endregion
		//#region 需要处理
		/**
		 * 哪些卡片处于「需要处理」（装了但坏了），供侧栏小黄点用。按卡片标题记；卡片渲染时更新，卸载后保留最后一次，
		 * 所以离开扩展页后点也还在。另外启动时本插件先检查一次 Office 与浏览器（见 apply），扩展页没打开过也能亮。
		 */
		const attention = new Map();
		const attentionListeners = new Set();
		let attentionVersion = 0;
		function reportAttention(key, on) {
			if ((attention.get(key) ?? false) === on) return;
			attention.set(key, on);
			attentionVersion++;
			for (const listener of attentionListeners) listener();
		}
		function useAttention() {
			useSyncExternalStore((listener) => {
				attentionListeners.add(listener);
				return () => attentionListeners.delete(listener);
			}, () => attentionVersion);
			return [...attention.values()].some(Boolean);
		}
		//#endregion
		//#region 卡片与弹窗
		/** 办公文档的图标（20 格线性）：一页纸。 */
		function DocIcon() {
			return h("svg", { width: 20, height: 20, viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M5 2.5h7l3.5 3.5v11.5H5v-15Z" }), h("path", { d: "M12 2.5V6h3.5M7.5 10h5M7.5 13h5" }));
		}
		/** MCP 服务器的图标：GitHub Primer Octicons 的 `mcp-24`（MIT），按 20 格画、跟随文字颜色。 */
		function McpIcon() {
			return h("svg", { width: 20, height: 20, viewBox: "0 0 24 24", fill: "currentColor", "aria-hidden": true }, h("path", { d: "M9.795 1.694a4.287 4.287 0 0 1 6.061 0a4.28 4.28 0 0 1 1.181 3.819a4.28 4.28 0 0 1 3.819 1.181a4.287 4.287 0 0 1 0 6.061l-6.793 6.793a.25.25 0 0 0 0 .353l2.617 2.618a.75.75 0 1 1-1.061 1.061l-2.617-2.618a1.75 1.75 0 0 1 0-2.475l6.793-6.793a2.785 2.785 0 1 0-3.939-3.939l-5.9 5.9a.7.7 0 0 1-.249.165a.749.749 0 0 1-.812-1.225l5.9-5.901a2.785 2.785 0 1 0-3.939-3.939L2.931 10.68A.75.75 0 1 1 1.87 9.619z" }), h("path", { d: "M12.42 4.069a.75.75 0 0 1 1.061 0a.75.75 0 0 1 0 1.061L7.33 11.28a2.79 2.79 0 0 0 0 3.94a2.79 2.79 0 0 0 3.94 0l6.15-6.151a.75.75 0 0 1 1.061 0a.75.75 0 0 1 0 1.061l-6.151 6.15a4.285 4.285 0 1 1-6.06-6.06z" }));
		}
		/** 连接分区里各家的品牌图标：dsh 0.3.0 官方连接器包（@deepseek-ai/dsh-client-ui-connectors，MIT）的 svg，原样内嵌。 */
		const BRAND_ICONS = {"tencent-docs": "data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMzYiIGhlaWdodD0iMzYiIHZpZXdCb3g9IjAgMCAzNiAzNiIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KICA8ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSgtOC45IC03KSI+CiAgICA8cGF0aCBkPSJNMzQuMywxNC40NWgtMTUuNDFjLS4yMSwwLS4zOSwuMTUtLjQzLC4zNmwtMy41NywyMC4yMmMtLjA1LC4yNywuMTYsLjUxLC40MywuNTFoOC41bC42Ny0uMjFoMy45NWwuNTUsLjIxaDYuNTRjLjIxLDAsLjM5LS4xNSwuNDMtLjM2bDIuOTMtMTYuNjMtNC42LTQuMVoiIGZpbGw9IiMxZTZmZmYiIC8+CiAgICA8cGF0aCBkPSJNMzQuMSwxOC41NWg0LjhzLTQuNi00LjEtNC42LTQuMWwtLjYzLDMuNTljLS4wNSwuMjcsLjE2LC41MSwuNDMsLjUxWiIgZmlsbD0iIzEyZGRmMiIgLz4KICAgIDxwb2x5Z29uIHBvaW50cz0iMjcuMzkgMTUuMzIgMjYuNTMgMjAuMjIgMTguMTMgMjAuMjQgMjEuNzggMjQuMTkgMjUuODMgMjQuMTkgMjMuODIgMzUuNTUgMjguOTkgMzUuNTUgMzEgMjQuMTkgMzcuMTEgMjQuMTkgMzcuMzIgMjQuMTggMjcuMzkgMTUuMzIiIGZpbGw9IiNmZmYiIC8+CiAgPC9nPgo8L3N2Zz4K", "notion": "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgdmlld0JveD0iMCAwIDM2IDM2Ij4KICA8ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSg0LjQxMTc2NDcxIDQpIHNjYWxlKDAuODIzNTI5NDEyKSIgZmlsbD0ibm9uZSI+CiAgICA8cGF0aCBkPSJNMy44MDUxIDMuMjY3NTVMMjAuNTMwMSAyLjA0MzE5QzIyLjU4MzkgMS44NjgwOCAyMy4xMTI0IDEuOTg1MzggMjQuNDAzMiAyLjkxNzU2TDI5Ljc0MjEgNi42NDc3M0MzMC42MjMgNy4yODkxNyAzMC45MTY1IDcuNDYzODEgMzAuOTE2NSA4LjE2MzA3VjI4LjYyMTdDMzAuOTE2NSAyOS45MDM4IDMwLjQ0NjggMzAuNjYyMiAyOC44MDQgMzAuNzc4Mkw5LjM4MTM4IDMxLjk0NDJDOC4xNDgyNSAzMi4wMDI3IDcuNTYxMzUgMzEuODI3OSA2LjkxNTU2IDMxLjAxMTRMMi45ODM5NSAyNS45NDA1QzIuMjc5NDcgMjUuMDA3MiAxLjk4NjUxIDI0LjMwODggMS45ODY1MSAyMy40OTE4VjUuMzA2OEMxLjk4NjUxIDQuMjU4MjYgMi40NTY0OSAzLjM4MzY2IDMuODA1MSAzLjI2NzU1WiIgZmlsbD0iI2ZmZiIgLz4KICAgIDxwYXRoIGZpbGwtcnVsZT0iZXZlbm9kZCIgY2xpcC1ydWxlPSJldmVub2RkIiBkPSJNMy42NDY0MyAxLjI5OTAzTDIwLjM3MjMgMC4wNzQ2MDM3QzIxLjM4NDkgLTAuMDExNDgwOSAyMi4zMDk3IC0wLjA1OTU0NDQgMjMuMTkxOCAwLjEzOTE5N0MyNC4xNDEgMC4zNTMwNTQgMjQuODYgMC44MDczMDggMjUuNTU3OCAxLjMxMDU0TDMwLjkwMDIgNS4wNDMxOUwzMC45MTU4IDUuMDU0NjFDMzAuOTU0NyA1LjA4MjgxIDMwLjk5NjggNS4xMTMxMiAzMS4wNDE3IDUuMTQ1MzZDMzEuMzY3NCA1LjM3OTQzIDMxLjgzNTQgNS43MTU2NCAzMi4xNjMxIDYuMDkyOTVDMzIuNzI1MiA2LjczOTk3IDMyLjkwMzEgNy40NTIzNyAzMi45MDMxIDguMTYzMDNWMjguNjIxN0MzMi45MDMxIDI5LjQ0NjcgMzIuNzYzIDMwLjU0NDIgMzEuOTY3IDMxLjQ0MjVDMzEuMTU0OSAzMi4zNTkyIDMwLjAxNzUgMzIuNjcyMSAyOC45NDQ4IDMyLjc0NzlMMjguOTM0MyAzMi43NDg2TDkuNDg4NTcgMzMuOTE2TDkuNDc2MDIgMzMuOTE2NUM4Ljc5MjYzIDMzLjk0OSA4LjAxMTk3IDMzLjkzODMgNy4yNDcxOCAzMy42NjA5QzYuNDEzOTUgMzMuMzU4NiA1LjgyNTA4IDMyLjgyNzcgNS4zNTM5MSAzMi4yMzE4TDUuMzQ3OTkgMzIuMjI0M0wxLjQwMjcxIDI3LjEzNTlMMS4zOTQ5OSAyNy4xMjU3QzAuNTUyMzEgMjYuMDA5MiAwIDI0Ljg5OTQgMCAyMy40OTE4VjUuMzA2NzVDMCA0LjUxODYyIDAuMTczNDIgMy41NTA4OSAwLjgyNDI5IDIuNzIyMTlDMS41MTUzNyAxLjg0MjMxIDIuNTI1NDYgMS4zOTU1NCAzLjYzMzcgMS4zMDAxM0wzLjY0NjQzIDEuMjk5MDNaTTIwLjUzMDEgMi4wNDMxNUwzLjgwNTA5IDMuMjY3NTJDMi40NTY0NyAzLjM4MzYxIDEuOTg2NSA0LjI1ODIzIDEuOTg2NSA1LjMwNjc1VjIzLjQ5MThDMS45ODY1IDI0LjMwODggMi4yNzk0NiAyNS4wMDcyIDIuOTgzOTQgMjUuOTQwNUw2LjkxNTUzIDMxLjAxMTRDNy41NjEzMyAzMS44Mjc5IDguMTQ4MjIgMzIuMDAyNSA5LjM4MTM3IDMxLjk0NEwyOC44MDQgMzAuNzc4MkMzMC40NDY4IDMwLjY2MjIgMzAuOTE2NSAyOS45MDM5IDMwLjkxNjUgMjguNjIxN1Y4LjE2MzAzQzMwLjkxNjUgNy41MDAyNSAzMC42NTI5IDcuMzA4NzggMjkuODc1MSA2Ljc0NDM4QzI5LjgzMjMgNi43MTMzMyAyOS43ODggNi42ODExNSAyOS43NDIxIDYuNjQ3N0wyNC40MDMyIDIuOTE3NTJDMjMuMTEyNCAxLjk4NTM0IDIyLjU4MzkgMS44NjgwNSAyMC41MzAxIDIuMDQzMTVaIiBmaWxsPSIjZmZmIiAvPgogICAgPHBhdGggZD0iTTIwLjUzMDEgMi4wNDMxOEMyMi41ODM4IDEuODY4MDggMjMuMTEyNCAxLjk4NTQxIDI0LjQwMzEgMi45MTc1N0wyOS43NDIxIDYuNjQ3NzhDMzAuNjIzIDcuMjg5MTggMzAuOTE2NyA3LjQ2MzgzIDMwLjkxNjcgOC4xNjMwMVYyOC42MjE3QzMwLjkxNjcgMjkuOTAzOSAzMC40NDY4IDMwLjY2MjIgMjguODA0IDMwLjc3ODJMOS4zODEyNyAzMS45NDRDOC4xNDgyMiAzMi4wMDI1IDcuNTYxMzcgMzEuODI3OSA2LjkxNTYgMzEuMDExNEwyLjk4Mzk2IDI1Ljk0MDVDMi4yNzk1MSAyNS4wMDcyIDEuOTg2NDcgMjQuMzA4OCAxLjk4NjQ1IDIzLjQ5MlY1LjMwNjg3QzEuOTg2NDUgNC4yNTgzNSAyLjQ1NjQ2IDMuMzgzNjUgMy44MDUwOCAzLjI2NzU0TDIwLjUzMDEgMi4wNDMxOFpNMjguOTIxNCA5LjkxMTY1QzI4LjkyMTQgOS4xNTQ2MiAyOC42Mjg1IDguNzQ2MjUgMjcuOTgxOCA4LjgwNDQ5TDguOTEwNjQgOS45MTE2NUM4LjIwNjg4IDkuOTcwNDUgNy45NzIyIDEwLjMyMDQgNy45NzIyIDExLjA3NzlWMjguNDQ2NkM3Ljk3MjIyIDI5LjM4MDEgOC40NDE0NyAyOS43MjkzIDkuNDk3NTkgMjkuNjcxNUwyNy43NDcxIDI4LjYyMTdDMjguODAzNyAyOC41NjQxIDI4LjkyMTQgMjcuOTIyIDI4LjkyMTQgMjcuMTYzNlY5LjkxMTY1Wk0yNS45ODggMTIuMDA5NkMyNi4xMDUxIDEyLjUzNDcgMjUuOTg4IDEzLjA1OTIgMjUuNDU4OCAxMy4xMTgyTDI0LjU3OTUgMTMuMjkyNlYyNi4xMTUxQzIzLjgxNiAyNi41MjMxIDIzLjExMjIgMjYuNzU2MyAyMi41MjU2IDI2Ljc1NjNDMjEuNTg2MyAyNi43NTYzIDIxLjM1MSAyNi40NjQ2IDIwLjY0NzUgMjUuNTkwOEwxNC44OTU5IDE2LjYxNDlWMjUuMjk5MkwxNi43MTU4IDI1LjcwNzZDMTYuNzE1OCAyNS43MDc2IDE2LjcxNTkgMjYuNzU2MyAxNS4yNDc1IDI2Ljc1NjNMMTEuMTk5NCAyNi45ODk3QzExLjA4MTggMjYuNzU2MyAxMS4xOTk1IDI2LjE3MzkgMTEuNjEwMSAyNi4wNTcxTDEyLjY2NjQgMjUuNzY2MlYxNC4yODM3TDExLjE5OTcgMTQuMTY2OEMxMS4wODIyIDEzLjY0MTcgMTEuMzc1MSAxMi44ODQ3IDEyLjE5NzIgMTIuODI1OUwxNi41Mzk4IDEyLjUzNDlMMjIuNTI1NiAyMS42Mjc3VjEzLjU4MzlMMjAuOTk5MyAxMy40MDk4QzIwLjg4MjEgMTIuNzY3OSAyMS4zNTEgMTIuMzAxOCAyMS45Mzc5IDEyLjI0NEwyNS45ODggMTIuMDA5NlpNMjMuODE2IDQuNDMzMzFDMjMuMjg3NyA0LjAyNTUyIDIyLjU4MzUgMy41NTg0NiAyMS4yMzQzIDMuNjc1MjhMNS4xNTUwNyA0Ljg0MTIxQzQuNTY4NzUgNC44OTkwMyA0LjQ1MTU4IDUuMTkwNDYgNC42ODUwOSA1LjQyNDA5TDYuOTc1MTkgNy4yMzA4M0M3LjkxMzIzIDcuOTg4MzcgOC4yNjUxMSA3LjkzMDY5IDEwLjAyNjUgNy44MTM4OEwyNi42MzIgNi44MjI1OUMyNi45ODQyIDYuODIyNTkgMjYuNjkxNSA2LjQ3MzQ4IDI2LjU3MzkgNi40MTUzNkwyMy44MTYgNC40MzMzMVoiIGZpbGw9IiMwMDAiIC8+CiAgPC9nPgo8L3N2Zz4K", "linear": "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgdmlld0JveD0iMCAwIDM2IDM2Ij4KICA8Y2lyY2xlIGN4PSIxOCIgY3k9IjE4IiByPSIxMy4yIiBmaWxsPSIjZmZmIiAvPgogIDxnIHRyYW5zZm9ybT0idHJhbnNsYXRlKDYgNikgc2NhbGUoMC4yNCkiPgogICAgPHBhdGggZD0iTTEuMjI1NDEgNjEuNTIyOGMtLjIyMjUtLjk0ODUuOTA3NDgtMS41NDU5IDEuNTk2MzgtLjg1N0wzOS4zMzQyIDk3LjE3ODJjLjY4ODkuNjg4OS4wOTE1IDEuODE4OS0uODU3IDEuNTk2NEMyMC4wNTE1IDk0LjQ1MjIgNS41NDc3OSA3OS45NDg1IDEuMjI1NDEgNjEuNTIyOFpNLjAwMTg5MTM1IDQ2Ljg4OTFjLS4wMTc2NDM3NS4yODMzLjA4ODg3MjE1LjU1OTkuMjg5NTcxNjUuNzYwNkw1Mi4zNTAzIDk5LjcwODVjLjIwMDcuMjAwNy40NzczLjMwNzUuNzYwNi4yODk2IDIuMzY5Mi0uMTQ3NiA0LjY5MzgtLjQ2IDYuOTYyNC0uOTI1OS43NjQ1LS4xNTcgMS4wMzAxLTEuMDk2My40NzgyLTEuNjQ4MUwyLjU3NTk1IDM5LjQ0ODVjLS41NTE4Ni0uNTUxOS0xLjQ5MTE3LS4yODYzLTEuNjQ4MTc0LjQ3ODItLjQ2NTkxNSAyLjI2ODYtLjc3ODMyIDQuNTkzMi0uOTI1ODg0NjUgNi45NjI0Wk00LjIxMDkzIDI5LjcwNTRjLS4xNjY0OS4zNzM4LS4wODE2OS44MTA2LjIwNzY1IDEuMWw2NC43NzYwMiA2NC43NzZjLjI4OTQuMjg5NC43MjYyLjM3NDIgMS4xLjIwNzcgMS43ODYxLS43OTU2IDMuNTE3MS0xLjY5MjcgNS4xODU1LTIuNjg0LjU1MjEtLjMyOC42MzczLTEuMDg2Ny4xODMyLTEuNTQwN0w4LjQzNTY2IDI0LjMzNjdjLS40NTQwOS0uNDU0MS0xLjIxMjcxLS4zNjg5LTEuNTQwNzQuMTgzMi0uOTkxMzIgMS42Njg0LTEuODg4NDMgMy4zOTk0LTIuNjgzOTkgNS4xODU1Wk0xMi42NTg3IDE4LjA3NGMtLjM3MDEtLjM3MDEtLjM5My0uOTYzNy0uMDQ0My0xLjM1NDFDMjEuNzc5NSA2LjQ1OTMxIDM1LjExMTQgMCA0OS45NTE5IDAgNzcuNTkyNyAwIDEwMCAyMi40MDczIDEwMCA1MC4wNDgxYzAgMTQuODQwNS02LjQ1OTMgMjguMTcyNC0xNi43MTk5IDM3LjMzNzUtLjM5MDMuMzQ4Ny0uOTg0LjMyNTgtMS4zNTQyLS4wNDQzTDEyLjY1ODcgMTguMDc0WiIgZmlsbD0iIzIyMjMyNiIgLz4KICA8L2c+Cjwvc3ZnPgo=", "wecom": "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgdmlld0JveD0iMCAwIDM2IDM2Ij48ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSg1LjUgNy41MTYxMjkpIHNjYWxlKDAuODA2NDUxNjEzKSI+PGcgZmlsbD0ibm9uZSIgZmlsbC1ydWxlPSJldmVub2RkIj48cGF0aCBmaWxsPSIjMDA4MkYwIiBkPSJNMjQuMjcgNi45YTEwLjc0NiAxMC43NDYgMCAwMC0xLjk0NS0yLjc2NEMyMC4yOTUgMi4wMzQgMTcuNDUzLjY4IDE0LjMyMi4zMjNhMTQuNzczIDE0Ljc3MyAwIDAwLTEuNjU2LS4wOTZjLS41MTEgMC0xLjA0NC4wMy0xLjU4NS4wODktMy4xNDQuMzQyLTYuMDAyIDEuNjktOC4wNDcgMy43OTJhMTAuNzU3IDEwLjc1NyAwIDAwLTEuOTU1IDIuNzU3IDkuNjM0IDkuNjM0IDAgMDAtMS4wMDMgNC4yNzdjMCAxLjkwOS41OCAzLjc5IDEuNjc4IDUuNDQyYTE0Ljk2IDE0Ljk2IDAgMDAyLjMwMiAyLjYzNHYuMDAybC0uMzc4IDIuOTc0Yy0uMDE1LjA0LS4wMzEuMDgtLjA0LjEyMy0uMDEuMDM5LS4wMTIuMDc5LS4wMTYuMTE5LS4wMDIuMDMtLjAxLjA2LS4wMS4wOTEgMCAuMDMzLjAwOC4wNjUuMDEuMDk4LjA1LjQ4OS40NTguODcyLjk2Ljg3Mi4xNzUgMCAuMzM3LS4wNS40NzgtLjEzMWwuMDE0LS4wMDhjLjAyLS4wMTIuMDQyLS4wMjMuMDYyLS4wMzZsLjkwMy0uNDU0IDIuNjktMS4zNTJhMTMuOTMgMTMuOTMgMCAwMDIuMzUuNDUzIDE0LjU0IDE0LjU0IDAgMDAzLjI0My0uMDA5IDE0LjA5MiAxNC4wOTIgMCAwMDMuMTczLS43NDIgMS43NTIgMS43NTIgMCAwMS0xLjE5Mi0xLjgzMmMtLjcyLjIzLTEuNDcyLjM5My0yLjI1LjQ4MmExMi4xNzIgMTIuMTcyIDAgMDEtMi43MTYuMDA4Yy0uMDktLjAxLS4xODItLjAyNS0uMjc0LS4wMzdhMTEuOTc2IDExLjk3NiAwIDAxLTEuNzgtLjM3MyAxLjIxNyAxLjIxNyAwIDAwLS4zNy0uMDU3Yy0uMiAwLS4zOTIuMDUzLS41ODguMTU0LS4wMjYuMDE0LS4wNS4wMjUtLjA3Ni4wNGwtMi4yMSAxLjMwMy0uMDk2LjA1Ny0uMDAzLjAwMWMtLjA0Ny4wMjgtLjA3NS4wMzktLjEuMDM5YS4xNS4xNSAwIDAxLS4xNDYtLjE1M2wuMDg1LS4zNDUuMDk4LS4zNzUuMTYyLS42MTQuMTc5LS42ODZhLjkzLjkzIDAgMDAtLjMzNC0xLjAzMyA5LjkwNiA5LjkwNiAwIDAxLS45MjMtLjc3N2MtLjUtLjQ3NS0uOTQtLjk5NC0xLjMxLTEuNTUtLjg2OS0xLjMwOC0xLjMyOC0yLjc5Mi0xLjMyOC00LjI5MyAwLTEuMTY0LjI2Ni0yLjI5Ny43OS0zLjM2NmE4LjYzMyA4LjYzMyAwIDAxMS41NjktMi4yMWMxLjY4LTEuNzI4IDQuMDQ1LTIuODM3IDYuNjU2LTMuMTIuNDU0LS4wNS45MDEtLjA3NSAxLjMyOC0uMDc1LjQ0OSAwIC45MTYuMDI3IDEuMzg4LjA4IDIuNTk5LjI5NiA0Ljk0OSAxLjQxIDYuNjE3IDMuMTM4YTguNjE4IDguNjE4IDAgMDExLjU2IDIuMjE1IDcuNTg0IDcuNTg0IDAgMDEuNzc4IDMuMzM4YzAgLjEyLS4wMDcuMjQtLjAxMy4zNmExLjc0NiAxLjc0NiAwIDAxMi4xNDkuMjUxYy4wMy4wMy4wNTQuMDYyLjA4LjA5M2E5LjExIDkuMTEgMCAwMC4wMzEtLjczOSA5LjYzNCA5LjYzNCAwIDAwLS45ODYtNC4yNDMiIC8+PHBhdGggZmlsbD0iI0ZCNjUwMCIgZD0iTTI0LjE0OSAyMi4xNDhhMS43IDEuNyAwIDAwLS4yMS0uMDM1IDUuMzc3IDUuMzc3IDAgMDEtMi45OTYtMS42N3YuMDAxYS40MTguNDE4IDAgMTAtLjUzNC42NGMuMDQxLjA0LjA4Mi4wNzguMTIxLjExOGE1LjM5IDUuMzkgMCAwMTEuNDc4IDIuNzYxIDEuNzE1IDEuNzE1IDAgMDAuMDU5LjM1NiAxLjc0OSAxLjc0OSAwIDAwMi45MjYuNzc3IDEuNzU0IDEuNzU0IDAgMDAtLjg0NC0yLjk0OCIgLz48cGF0aCBmaWxsPSIjMDA4MkYwIiBkPSJNMjkuOTQ0IDE3LjY3M2ExLjc1IDEuNzUgMCAwMC0yLjk4IDEuMDU2IDUuMzg4IDUuMzg4IDAgMDEtMS42NjcgMi45OTkuNDE5LjQxOSAwIDEwLjY0MS41MzRsLjExNy0uMTIxYTUuMzc2IDUuMzc2IDAgMDEyLjc1OC0xLjQ4IDEuNzEgMS43MSAwIDAwLjM1NS0uMDU4IDEuNzU0IDEuNzU0IDAgMDAuNzc2LTIuOTMiIC8+PHBhdGggZmlsbD0iIzJEQkMwMCIgZD0iTTIyLjUzIDEyLjcxN2ExLjc1NCAxLjc1NCAwIDAwMS4wNTQgMi45ODIgNS4zNzYgNS4zNzYgMCAwMTIuOTk2IDEuNjcuNDE5LjQxOSAwIDEwLjUzNC0uNjQxIDUuMzg5IDUuMzg5IDAgMDEtMS42LTIuODc5IDEuNjI1IDEuNjI1IDAgMDAtLjA1OC0uMzU1IDEuNzUgMS43NSAwIDAwLTIuOTI2LS43NzciIC8+PHBhdGggZmlsbD0iI0ZDMCIgZD0iTTIwLjU0MyAxOS4xOWExLjkzIDEuOTMgMCAwMC4wMTUtLjEwNiA1LjM5MyA1LjM5MyAwIDAxMS42NjgtMyAuNDIuNDIgMCAxMC0uNjQtLjUzNCA1LjM3NSA1LjM3NSAwIDAxLTIuODc2IDEuNiAxLjczIDEuNzMgMCAwMC0uMzU1LjA2IDEuNzU0IDEuNzU0IDAgMDAtLjc3NiAyLjkzIDEuNzUgMS43NSAwIDAwMi45NjQtLjk1IiAvPjwvZz48L2c+PC9zdmc+Cg==", "tencent-meeting": "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgdmlld0JveD0iMCAwIDM2IDM2IiBmaWxsPSJub25lIj48ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSg1LjEgMTAuNTU4KSBzY2FsZSgwLjY1MikiPjxwYXRoIGZpbGwtcnVsZT0iZXZlbm9kZCIgY2xpcC1ydWxlPSJldmVub2RkIiBkPSJNMTIuNzUyIDE0Ljk5TDE5Ljc2NzUgMjIuMTExMkwyNi43NTQgMTUuMDE5OEwzMy43MjU4IDIyLjA5NTdMMzguMjk2MiAxNy40NTY3QzM5LjY0NjQgMTYuMDg1OSAzOS42NDY0IDEzLjg2NCAzOC4yOTYyIDEyLjQ5MzJMMzMuNzY5OSA3Ljg5ODZMMjYuNzU0IDAuNzc3ODMyTDEyLjc1MiAxNC45OVoiIGZpbGw9InVybCgjcGFpbnQwX2xpbmVhcl8zMTEyNV8yNjk3KSIgLz4KPHBhdGggZmlsbC1ydWxlPSJldmVub2RkIiBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik01LjczNjYzIDcuODk4NkwxLjIxMDM4IDEyLjQ5MzJDLTAuMTM5Nzg5IDEzLjg2NCAtMC4xMzk3ODkgMTYuMDg1OSAxLjIxMDM4IDE3LjQ1NjdMNS43NjYzNCAyMi4wODFMMTIuNzUyNSAxNC45OVYwLjc3NzgzMkw1LjczNjYzIDcuODk4NloiIGZpbGw9InVybCgjcGFpbnQxX2xpbmVhcl8zMTEyNV8yNjk3KSIgLz4KPHBhdGggZmlsbC1ydWxlPSJldmVub2RkIiBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0xMi43NTIgMTQuOTlMMTkuNzUzIDcuODgzOTJMMTIuNzUyIDAuNzc3ODMyVjE0Ljk5WiIgZmlsbD0idXJsKCNwYWludDJfbGluZWFyXzMxMTI1XzI2OTcpIiAvPgo8ZGVmcz4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDBfbGluZWFyXzMxMTI1XzI2OTciIHgxPSIzOS4zMDg4IiB5MT0iNC4wMTQzNyIgeDI9IjEyLjc1MiIgeTI9IjQuMDE0MzciIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzA0OTlGRCIgLz4KPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMDA0REZGIiAvPgo8L2xpbmVhckdyYWRpZW50Pgo8bGluZWFyR3JhZGllbnQgaWQ9InBhaW50MV9saW5lYXJfMzExMjVfMjY5NyIgeDE9IjQuMTkxNiIgeTE9IjM3LjM0NDQiIHgyPSIxOS4wMDU4IiB5Mj0iMjcuMzA3NCIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiPgo8c3RvcCBzdG9wLWNvbG9yPSIjMDAzOEZGIiAvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwNDVFRkQiIC8+CjwvbGluZWFyR3JhZGllbnQ+CjxsaW5lYXJHcmFkaWVudCBpZD0icGFpbnQyX2xpbmVhcl8zMTEyNV8yNjk3IiB4MT0iMTguMTM5NCIgeTE9IjE0Ljk4OTciIHgyPSIxOC41MzgzIiB5Mj0iNi44MzQ0MiIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiPgo8c3RvcCBzdG9wLWNvbG9yPSIjMDAwMEI4IiAvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwNDNCRkQiIC8+CjwvbGluZWFyR3JhZGllbnQ+CjwvZGVmcz4KPC9nPjwvc3ZnPgo="};
		/** 浏览器的图标（20 格线性）：地球。 */
		function GlobeIcon() {
			return h("svg", { width: 20, height: 20, viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", strokeWidth: 1.4, "aria-hidden": true }, h("circle", { cx: 10, cy: 10, r: 7 }), h("path", { d: "M3 10h14M10 3c2 2.2 2.8 4.6 2.8 7s-.8 4.8-2.8 7c-2-2.2-2.8-4.6-2.8-7S8 5.2 10 3Z" }));
		}
		/** 卡片的 tone（ok / attention / busy / idle）对到 qiao-ui Status 的 tone。 */
		const STATUS_TONES = { ok: "ok", attention: "warn", busy: "busy", idle: "idle" };
		/**
		 * 状态行：qiao-ui 的 Status（圆点 + 一行文字，超长省略）；attention 时字也用警示色。
		 * `meta` 时不画圆点（用于没有状态的说明，如插件卡）。连接、能力各插件经 owner props 拿到它，接口不变。
		 */
		function Status({ tone = "idle", text, meta = false }) {
			const line = h("span", { className: "qex-ellipsis" }, text);
			if (meta) return line;
			return h(ui.Status, { tone: STATUS_TONES[tone] ?? "idle", className: tone === "attention" ? "qex-warn" : void 0 }, line);
		}
		/**
		 * 全页唯一的卡片。连接、能力两块的条目也用它画（经 renderSlot 的 owner props 传过去），外观统一：
		 * 36px 图标格 + 标题 + 一行状态 + 右侧一个按钮或箭头。
		 * @param brand - 图标是品牌 logo（不铺底色）。
		 * @param tone - ok 正常、attention 需要处理（描边变黄，并点亮侧栏小黄点）、busy 进行中、idle 未设置。
		 * @param action - 右侧按钮 `{ label, onClick, variant, disabled }`；没有时、且能点开，右侧是箭头。
		 * @param onOpen - 点卡片其余部分：打开弹窗或进子页。
		 * @param wide - 占满整行。
		 * @param control - 右侧放自己的控件（如技能的启用开关），代替按钮与箭头。
		 * @param search - 搜索时另外比对的字（如插件的包名），不显示。
		 */
		/**
		* 页头搜索框里的字：一个全页共用的 store。Card（本页的，也经 owner props 给了连接、能力、技能各插件）
		* 按标题和状态行过滤，对不上的不画；整块都没有卡片的分区、提示和空状态由 CSS 藏起来（见 data-searching）。
		*/
		const searchStore = (() => {
			let query = "";
			const listeners = new Set();
			return {
				get: () => query,
				set(next) {
					query = String(next ?? "");
					for (const listener of listeners) listener();
				},
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				}
			};
		})();
		function useQuery() {
			return useSyncExternalStore(searchStore.subscribe, searchStore.get);
		}
		/** 卡片对得上搜索的字吗（不分大小写，空白分开的几个词都要有）。 */
		function matches(query, ...texts) {
			const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
			if (words.length === 0) return true;
			const hay = texts.filter((text) => typeof text === "string").join(" ").toLowerCase();
			return words.every((word) => hay.includes(word));
		}
		/** 弹窗、分区里的一段说明（qiao-ui Notice；中性的不带图标）。`qex-note` 只是记号：搜索时藏起来。 */
		function Note({ tone = "neutral", className = "", action, children }) {
			return h(ui.Notice, { tone, className: `qex-note ${className}`.trim(), action, ...tone === "neutral" ? { icon: null } : {} }, children);
		}
		/** 卡片 action 的 variant（沿用 dsh 的叫法）对到 qiao-ui Button。 */
		const BUTTON_VARIANTS = { outline: "secondary", primary: "primary", ghost: "ghost", secondary: "secondary" };
		function Card({ icon, brand = false, title, status, tone = "idle", meta = false, action, onOpen, wide = false, control, search }) {
			useEffect(() => {
				if (typeof title === "string") reportAttention(title, tone === "attention");
			}, [title, tone]);
			const query = useQuery();
			if (!matches(query, title, status, search)) return null;
			const side = control ? control : action ? h(ui.Button, {
				variant: BUTTON_VARIANTS[action.variant] ?? "secondary",
				size: "sm",
				disabled: action.disabled,
				loading: action.loading,
				onClick: action.onClick
			}, action.label) : null;
			const className = ["qex-card", brand ? "qex-brand" : "", wide ? "qex-wide" : "", tone === "attention" ? "qex-attention" : ""].filter(Boolean).join(" ");
			const desc = status ? h(Status, { tone, text: status, meta }) : null;
			// 能点开时：qiao-ui 的可点卡（卡面是标题里的按钮，键盘 Tab 到标题即可打开），右侧的按钮、开关浮在上面各自可点，
			// 箭头只是装饰（点它等于点卡面）。
			const chev = onOpen === void 0 ? null : h("span", { key: "chev", className: "qex-chev", "aria-hidden": true }, h(ui.Icons.ChevronRight));
			const extra = side === null && chev === null ? null : h(react.Fragment, null, side, chev);
			return h(ui.Card, {
				className,
				icon,
				title,
				desc,
				ellipsis: true,
				interactive: onOpen !== void 0,
				onClick: onOpen,
				extra
			});
		}
		/**
		 * 卡片的细节弹窗（qiao-ui Dialog，右上角关闭、Esc 关闭）。连接、能力两块的条目也用它（经 owner props 传过去），接口不变：
		 * `actions` 放在底部；`footer: false` 时没有底部（连接中、断开确认这类以正文里的按钮收尾）。`t` 留着兼容，已不用。
		 */
		function Dialog({ title, onClose, actions, footer = true, children }) {
			const foot = footer && actions ? actions : void 0;
			// 没有底部时 qiao-ui 的 Dialog 正文自带底部留白。
			return h(ui.Dialog, {
				open: true,
				onClose,
				title,
				width: 520,
				footer: foot
			}, h("div", { className: "qex-dialog-body" }, children));
		}
		//#endregion
		//#region 浏览器
		const API = "/qiao-extensions/v1/";
		async function api(method, path) {
			const response = await fetch(API + path, {
				method,
				headers: method === "GET" ? { accept: "application/json" } : { accept: "application/json", "x-qiao-extensions": "1" },
				credentials: "same-origin"
			});
			let body = null;
			try {
				body = JSON.parse(await response.text());
			} catch {
				body = null;
			}
			if (!response.ok) throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
			return body;
		}
		const EDGE_DOWNLOAD = "https://www.microsoft.com/edge";
		// BrowserSkill 扩展的商店页（与 browser-skill/qiao-browser.mjs 的 CHROME_STORE_ID、EDGE_STORE_ID 一致）。
		const EXTENSION_STORES = [
			{ key: "storeChrome", url: "https://chromewebstore.google.com/detail/hhcmgoofomhgciiibhipgmgkgnoenaoi" },
			{ key: "storeEdge", url: "https://microsoftedge.microsoft.com/addons/detail/browserskill/emacgiaaaiojkkpkddmmdfhmokgmnikg" }
		];
		/** 说明里的扩展安装链接：一行，两个商店名各是一个链接，点了在系统浏览器里打开。 */
		function ExtensionStores({ t }) {
			return h("p", { className: "qex-stores" }, h("span", null, t("browser.stores")), EXTENSION_STORES.map((store, index) => h(ui.Link, { key: store.key, href: store.url, external: true, style: index > 0 ? { marginLeft: 16 } : void 0, onClick: (event) => {
				event.preventDefault();
				window.open(store.url, "_blank");
			} }, t(`browser.${store.key}`))));
		}
		/**
		 * 有没有内置浏览器（dsh-qiao-browser，macOS 与 Windows 的 Qiao 里有，判断与它的 nativeAvailable 一致）。有的话外置浏览器只是备选：
		 * 没连上不点亮侧栏小黄点，按钮不用主色，弹窗里说明它是备选。
		 */
		function builtinBrowser() {
			if (/^Win/.test(navigator.platform ?? "") && typeof window.chrome?.webview?.postMessage === "function") return true;
			return /Mac/.test(navigator.platform) && typeof window.webkit?.messageHandlers?.external?.postMessage === "function";
		}
		/**
		 * 浏览器状态 → 卡片：`{ tone, text, kind }`。kind 决定按钮与弹窗说明：
		 * downloading（bsk 还在后台下载）/ connected / outdated（装的扩展太旧，连不上）/ offline（装了扩展没连上）/ unknown（读不到浏览器配置，可能装了）/
		 * noExtension / noBrowser。
		 */
		function browserState(t, status) {
			if (status.downloading) return { kind: "downloading", tone: "busy", text: t("browser.downloading") };
			if (status.connected > 0) return { kind: "connected", tone: "ok", text: t("browser.connected") };
			const installed = status.browsers.filter((b) => b.installed);
			if (installed.length === 0) return { kind: "noBrowser", tone: "idle", text: t("browser.noBrowser") };
			const withExtension = installed.filter((b) => b.extension === true);
			// 装的扩展都太旧（browser-skill/qiao-browser.mjs 的 MIN_EXTENSION）：它根本连不上，要去商店更新。
			if (withExtension.length > 0 && withExtension.every((b) => b.outdated === true)) {
				const name = withExtension.map((b) => b.name).join(" / ");
				return { kind: "outdated", tone: builtinBrowser() ? "idle" : "attention", text: t("browser.outdated", { name }), name };
			}
			if (withExtension.length > 0) {
				// 只说版本够新、还没连上的那几个；太旧的连上也没用。
				const name = withExtension.filter((b) => b.outdated !== true).map((b) => b.name).join(" / ");
				return { kind: "offline", tone: builtinBrowser() ? "idle" : "attention", text: t("browser.offline", { name }), name };
			}
			if (installed.some((b) => b.extension === void 0)) return { kind: "unknown", tone: "idle", text: t("browser.unknown"), name: installed.map((b) => b.name).join(" / ") };
			return { kind: "noExtension", tone: "idle", text: t("browser.noExtension") };
		}
		/**
		 * 外置浏览器卡片的状态。外置浏览器默认关着（extbrowser.go），用户在卡片上打开：
		 * - 关着：「未开启」；这次启动还开着（刚关）时说「重启 Qiao 后生效」。
		 * - 开着但这次启动没有这一行（刚打开）：下载中、下载失败，或下载好了「重启 Qiao 后生效」。
		 * - 开着、这次启动可用：照 browserState。
		 * 只有开着时真出了问题（下载失败、扩展没连上又没有内置浏览器）才是 attention；下载中、没检查完都不点亮小黄点。
		 * @param launch - 这次启动的 `__QIAO_EXTENSIONS__.browser`：`{ ready, on }`。
		 * @param status - GET browser 的结果（没有时 null）；`externalBrowser` 是开关的现状。
		 * @returns `{ kind, tone, text, name? }`，开着且还没查到浏览器状态时 null。
		 */
		function browserCardState(t, launch, status) {
			const ready = launch?.ready === true;
			const ext = status?.externalBrowser ?? { on: launch?.on ?? ready, fetching: false, installed: ready, error: "" };
			if (!ext.on) return ready ? { kind: "restart", tone: "idle", text: t("browser.restart") } : { kind: "off", tone: "idle", text: t("browser.off") };
			const failed = !ext.fetching && !ext.installed && ext.error ? { kind: "failed", tone: "attention", text: t("browser.failed", { message: shortReason(ext.error) }) } : null;
			const downloading = { kind: "downloading", tone: "busy", text: t("browser.downloading") };
			if (!ready) {
				if (ext.fetching) return downloading;
				if (ext.installed) return { kind: "restart", tone: "idle", text: t("browser.restart") };
				return failed ?? downloading;
			}
			if (failed) return failed;
			if (!Array.isArray(status?.browsers) && status?.downloading !== true) return null;
			return browserState(t, status);
		}
		/** 启动时与卡片共用的最近一次浏览器状态（卡片挂载时先用它，不必等）。 */
		let lastBrowserStatus = null;
		function BrowserCard({ t }) {
			const launch = window.__QIAO_EXTENSIONS__?.browser;
			const ready = launch?.ready === true;
			const [status, setStatus] = useState(lastBrowserStatus);
			const [error, setError] = useState(null);
			const [busy, setBusy] = useState(false);
			/** 弹窗：点了「连接 / 安装扩展 / 安装 Edge」之后说明下一步，或点卡片看说明。 */
			const [dialog, setDialog] = useState(false);
			const load = useCallback(async (method, path, quiet = false) => {
				if (!quiet) setBusy(true);
				setError(null);
				try {
					const next = await api(method, path);
					lastBrowserStatus = next;
					setStatus(next);
				} catch (e) {
					setError(e.message);
				} finally {
					if (!quiet) setBusy(false);
				}
			}, []);
			useEffect(() => {
				load("GET", "browser");
			}, [load]);
			const state = browserCardState(t, launch, status);
			const on = status?.externalBrowser ? status.externalBrowser.on === true : (launch?.on ?? ready) === true;
			// 下载中、刚拨了开关：先每 2 秒现读一次，下载超过一分钟改成 10 秒一次；下载好了卡片自己变。
			const [settling, setSettling] = useState(false);
			const [slow, setSlow] = useState(false);
			const [toggleFailed, setToggleFailed] = useState(false);
			const polling = state?.kind === "downloading" || settling;
			useEffect(() => {
				if (!polling) {
					setSlow(false);
					return;
				}
				const timer = setTimeout(() => setSlow(true), 60000);
				return () => clearTimeout(timer);
			}, [polling]);
			useEffect(() => {
				if (!polling) return;
				const timer = setInterval(() => load("GET", "browser", true), slow ? 10000 : 2000);
				return () => clearInterval(timer);
			}, [polling, slow, load]);
			useEffect(() => {
				if (!settling) return;
				const timer = setTimeout(() => setSettling(false), 6000);
				return () => clearTimeout(timer);
			}, [settling]);
			const toggle = (value) => {
				if (!postShell(value ? "qiao:external-browser:on" : "qiao:external-browser:off")) {
					setToggleFailed(true);
					return;
				}
				setToggleFailed(false);
				const ext = status?.externalBrowser ?? { fetching: false, installed: ready, error: "" };
				const next = { ...(status ?? {}), externalBrowser: { ...ext, on: value, fetching: value && !ext.installed, error: "" } };
				lastBrowserStatus = next;
				setStatus(next);
				setSettling(true);
			};
			const active = ready && on;
			let tone;
			let text;
			if (toggleFailed) [tone, text] = ["attention", t("browser.toggleFailed")];
			else if (busy && active) [tone, text] = ["busy", status?.browsers ? t("browser.preparing") : t("browser.checking")];
			else if (error && active) [tone, text] = ["attention", t("browser.error", { message: error })];
			else if (state === null) [tone, text] = ["busy", t("browser.checking")];
			else [tone, text] = [state.tone, state.text];
			const prepare = () => {
				setDialog(true);
				load("POST", "browser/prepare");
			};
			let action;
			const variant = builtinBrowser() ? "outline" : "primary";
			if (!active) action = void 0;
			else if (busy && status?.browsers) action = { label: t("browser.preparing"), disabled: true };
			else if (busy) action = void 0;
			else if (error) action = { label: t("browser.recheck"), onClick: () => load("GET", "browser") };
			else if (state?.kind === "offline" || state?.kind === "unknown") action = { label: t("browser.connect"), variant, onClick: prepare };
			else if (state?.kind === "noExtension") action = { label: t("browser.install"), variant, onClick: prepare };
			else if (state?.kind === "outdated") action = { label: t("browser.update"), variant, onClick: prepare };
			else if (state?.kind === "noBrowser") action = { label: t("browser.getEdge"), onClick: () => {
				window.open(EDGE_DOWNLOAD, "_blank");
				setDialog(true);
			} };
			let how = null;
			if (error && active) how = t("browser.errorHow");
			else if (busy || state === null) how = null;
			else if (state.kind === "downloading") how = t("browser.howDownloading");
			else if (!active) how = null;
			else if (state.kind === "connected") how = t("browser.done");
			else if (state.kind === "noBrowser") how = t("browser.howNoBrowser");
			else if (state.kind === "noExtension") how = t("browser.howInstall");
			else if (state.kind === "outdated") how = t("browser.howOutdated", { name: state.name });
			else if (state.kind === "offline" || state.kind === "unknown") how = t("browser.howOffline", { name: state.name ?? "Chrome / Edge" });
			const recheck = active && !busy && state?.kind !== "connected" ? h(ui.Button, { variant: "primary", onClick: () => load("GET", "browser") }, t("browser.recheck")) : null;
			const button = action ? h(ui.Button, { key: "action", variant: BUTTON_VARIANTS[action.variant] ?? "secondary", size: "sm", disabled: action.disabled, onClick: action.onClick }, action.label) : null;
			const toggleControl = h(ui.Switch, {
				key: "switch",
				size: "sm",
				checked: on,
				"aria-label": t("browser.title"),
				onChange: (value) => toggle(value === true)
			});
			return h(react.Fragment, null, h(Card, {
				icon: h(GlobeIcon),
				title: t("browser.title"),
				status: text,
				tone,
				control: [button, toggleControl],
				onOpen: () => setDialog(true)
			}), dialog ? h(Dialog, {
				t,
				title: t("browser.title"),
				onClose: () => setDialog(false),
				actions: recheck
			}, h("p", null, t("browser.intro")), builtinBrowser() ? h("p", null, t("browser.backup")) : null, h(ExtensionStores, { t }), h(Status, { tone, text }), how ? h(Note, null, how) : null) : null);
		}
		//#endregion
		//#region 办公文档
		/**
		 * 给外壳发一条消息（和账号菜单、下载走的同两条通道）：Windows 是 chrome.webview，
		 * macOS 是 webkit。没有外壳通道时返回 false。
		 */
		function postShell(msg) {
			try {
				if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
					window.chrome.webview.postMessage(msg);
					return true;
				}
			} catch (e) {}
			try {
				window.webkit.messageHandlers.external.postMessage(msg);
				return true;
			} catch (e) {}
			return false;
		}
		/** 行上只放得下一句：原因取第一行，长了截断；全文在弹窗里。 */
		function shortReason(reason) {
			const line = String(reason).split("\n")[0].trim();
			return line.length > 40 ? line.slice(0, 39) + "…" : line;
		}
		/**
		 * 这一次的状态。两个事实分开看：`office.ready` 是这次启动能不能用（启动时的 env），
		 * 其余是外壳最后写的状态文件（重试、后台安装会更新它）。组件后装好、这次的 dsh 还没带上它，
		 * 是「已装好、待启用」（pending）：不是错误，不点亮小黄点；外壳空闲时自己重启 dsh 启用，
		 * 卡片上给「立即启用」。只有真的没装好（failed / missing）才是 attention、给「重试」。
		 * @param busy - 这张卡片上刚点的动作："retrying" | "enabling" | ""。
		 * @returns `{ kind, tone, text }`，kind 是 ok / external / enabling / retrying / installing / pending / failed / missing。
		 */
		function officeState(t, live, busy = "") {
			const office = window.__QIAO_EXTENSIONS__?.office;
			if (office?.ready) return { kind: "ok", tone: "ok", text: office.render ? t("office.ready") : t("office.noRender") };
			// An external dsh is a deliberate mode, not a failed install: say so
			// and never offer a retry that cannot change anything.
			const external = office?.external || live?.external || "";
			if (external !== "") return { kind: "external", tone: "idle", text: t("office.external"), external };
			if (busy === "enabling") return { kind: "enabling", tone: "busy", text: t("office.enabling") };
			if (busy === "retrying") return { kind: "retrying", tone: "busy", text: t("office.retrying") };
			if (live?.installing === true) return { kind: "installing", tone: "busy", text: t("office.installing") };
			if (live?.installed === true) return { kind: "pending", tone: "idle", text: live?.waiting === "busy" ? t("office.waitBusy") : t("office.pending") };
			const reason = live?.error || office?.error || "";
			if (reason !== "") return { kind: "failed", tone: "attention", text: t("office.reason", { message: shortReason(reason) }) };
			return { kind: "missing", tone: "attention", text: t("office.missing") };
		}
		/** 卡片右侧的按钮：待启用给主按钮「立即启用」，真没装好才给「重试」，其余没有。 */
		function officeAction(kind) {
			if (kind === "pending") return "enable";
			if (kind === "failed" || kind === "missing") return "retry";
			return "";
		}
		/** 状态文件读一次；读不到时 null。 */
		function readOfficeStatus() {
			return api("GET", "office/status").catch(() => null);
		}
		const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
		/**
		 * Office 待启用时（还在装、或装好了这次的 dsh 还没带上），把窗口里的键盘、鼠标动作告诉外壳（最多 3 秒一次）：
		 * 外壳自己重启 dsh 前要等用户停手 10 秒（office_enable.go），免得打字打到一半页面重新载入。
		 */
		let officeWatching = false;
		let lastActivePost = 0;
		function watchOfficeActivity(on) {
			officeWatching = on;
		}
		function onUserInput() {
			if (!officeWatching) return;
			const now = Date.now();
			if (now - lastActivePost < 3000) return;
			lastActivePost = now;
			postShell("qiao:user-active");
		}
		/**
		 * 办公文档卡片：行上一句状态；待启用时「立即启用」，没装好时原因摘要和「重试」。
		 * 点了按钮一定有看得见的结果：行上变成进行中，结束后是新的状态或一句原因。点开是弹窗：完整原因、日志位置、能力清单。
		 */
		function OfficeCard({ t }) {
			const [open, setOpen] = useState(false);
			const [live, setLive] = useState(null);
			const [busy, setBusy] = useState("");
			const [note, setNote] = useState("");
			const ready = window.__QIAO_EXTENSIONS__?.office?.ready === true;
			const office = window.__QIAO_EXTENSIONS__?.office;
			/** 重试：外壳写「在装」，装完写结果（`at` 变了且不在装）；最多等 15 分钟。 */
			const retry = useCallback(async () => {
				setNote("");
				const before = (await readOfficeStatus())?.at ?? "";
				if (!postShell("qiao:office-retry")) {
					setNote(t("office.retryNoShell"));
					return;
				}
				setBusy("retrying");
				const until = Date.now() + 15 * 60 * 1000;
				let body = null;
				for (;;) {
					await sleep(1500);
					body = await readOfficeStatus();
					if (body === null) {
						setNote(t("office.retryNoApi"));
						break;
					}
					setLive(body);
					if (body.installing !== true && (body.at ?? "") !== before) break;
					if (Date.now() > until) {
						setNote(t("office.retryTimeout"));
						break;
					}
				}
				setBusy("");
			}, [t]);
			/** 立即启用：外壳重启 dsh，页面随之重新载入；有任务在跑时外壳写 waiting=busy，等它做完。 */
			const enable = useCallback(async () => {
				setNote("");
				if (!postShell("qiao:office-enable")) {
					setNote(t("office.enableNoShell"));
					return;
				}
				setBusy("enabling");
				for (let i = 0; i < 20; i++) {
					await sleep(1500);
					const body = await readOfficeStatus();
					if (body !== null) setLive(body);
					if (body?.waiting === "busy") {
						setBusy("");
						return;
					}
				}
				// 30 秒了页面还在：外壳没能重启（比如这次的 dsh 不是 Qiao 自己的）。
				setBusy("");
				setNote(t("office.enableSlow"));
			}, [t]);
			useEffect(() => {
				if (ready) return;
				readOfficeStatus().then((body) => body !== null && setLive(body));
			}, [ready]);
			const status = officeState(t, live, busy);
			// 后台还在装：每 3 秒看一次，装好了行上就换成「已装好」。
			useEffect(() => {
				if (status.kind !== "installing" || busy !== "") return;
				const timer = setInterval(() => {
					readOfficeStatus().then((body) => body !== null && setLive(body));
				}, 3000);
				return () => clearInterval(timer);
			}, [status.kind, busy]);
			useEffect(() => {
				watchOfficeActivity(status.kind === "installing" || status.kind === "pending" || status.kind === "enabling");
			}, [status.kind]);
			const reason = live?.error || office?.error || "";
			const which = officeAction(status.kind);
			// 点了按钮没成（窗口不能直接发消息、读不到状态、超时）：这句放在行上，不藏进弹窗。
			const rowText = note && which !== "" ? note : status.text;
			const rowTone = note && which !== "" ? "attention" : status.tone;
			const action = which === "enable"
				? { label: t("office.enable"), onClick: enable, variant: "primary" }
				: which === "retry" ? { label: t("office.retry"), onClick: retry } : void 0;
			const button = which === "enable"
				? h(ui.Button, { variant: "primary", loading: busy === "enabling", onClick: enable }, t("office.enable"))
				: which === "retry" ? h(ui.Button, { variant: "primary", loading: busy === "retrying", onClick: retry }, t("office.retry")) : null;
			const failed = status.kind === "failed" || status.kind === "missing";
			return h(react.Fragment, null, h(Card, {
				icon: h(DocIcon),
				title: t("office.title"),
				status: rowText,
				tone: rowTone,
				action,
				onOpen: () => setOpen(true)
			}), open ? h(Dialog, {
				t,
				title: t("office.title"),
				onClose: () => setOpen(false),
				actions: button
			}, h("p", null, t("office.intro")), h(Status, { tone: status.tone, text: status.text }), status.external ? h(Note, null, t("office.externalFull", { message: status.external })) : null, status.external ? h(Note, null, t("office.externalHow")) : null, failed && reason ? h(Note, { tone: "warn" }, t("office.reasonFull", { message: reason })) : null, note ? h(Note, { tone: "warn" }, note) : null, failed ? h(Note, null, t("office.logHint")) : null, ready ? h("ul", { className: "qex-list" }, h("li", null, t("office.docx")), h("li", null, t("office.pptx")), h("li", null, t("office.xlsx")), h("li", null, office.render ? t("office.render") : t("office.renderOff"))) : null, ready ? h(Note, null, t("office.fonts")) : null) : null);
		}
		//#endregion
		//#region MCP 服务器（能力）
		/**
		 * Bot 那个后端（qiao-bot）的入口：POST /api/bot，body 是 `{ endpoint, payload }`，
		 * 返回 `{ ok: true, value }` 或 `{ ok: false, error: { message, code } }`。
		 * 允许/删除 MCP server 只有它这边有，扩展页直接调（同源、带 cookie）。
		 */
		const BOT_ROUTE = "/api/bot";
		async function botCall(endpoint, payload = null) {
			let response;
			try {
				response = await fetch(BOT_ROUTE, {
					method: "POST",
					credentials: "same-origin",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ endpoint, payload })
				});
			} catch (error) {
				throw new Error(String(error?.message ?? error));
			}
			let body = null;
			try {
				body = await response.json();
			} catch (error) {
				body = null;
			}
			if (!response.ok || body?.ok !== true) throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
			return body.value;
		}
		/**
		 * 有 MCP server「正在连接」时多久后再读一次状态（毫秒），没有时 null（不再读）。
		 * 状态由 qiao-bot 在后台更新，页面不会收到通知：不轮询就一直停在「正在连接」，要切走再回来才变。
		 * 前 20 次每 1.5 秒读一次，之后放慢到 5 秒，卡住连不上时不必一直密集请求。
		 */
		function capabilityPollDelay(rows, tries) {
			if (!Array.isArray(rows) || !rows.some((row) => row?.status === "connecting")) return null;
			return tries < 20 ? 1500 : 5000;
		}
		/** 状态里最需要用户处理的排前面：出错 > 待允许 > 正在连接 > 已连接。 */
		const CAPABILITY_STATES = ["error", "needs-approval", "needs-auth", "connecting", "ready"];
		/**
		 * 一条 MCP server 一行。只列 kind 是 mcp 的。`scope` 是 "all"（所有会话共用一份，状态取 globalStatuses）
		 * 或 "bots"（只挂在勾选的 Bot 上，老数据没有 scope 也算这个；`status` 取挂着它的 Bot 里最需要处理的那个）。
		 * `bots`、`botIds` 是挂它的 Bot 名和 id。状态来自 qiao-bot 的 capabilityStatuses / capabilityGlobalStatuses（state 接口会一并返回）。
		 */
		function capabilityRows(library, bots, statuses, globalStatuses) {
			const items = Array.isArray(library) ? library : [];
			const list = Array.isArray(bots) ? bots : [];
			const rows = [];
			for (const item of items) {
				if (item?.kind !== "mcp" || typeof item.name !== "string" || item.name === "") continue;
				const everyone = item.scope === "all";
				const owners = [];
				const ownerIds = [];
				let state = "";
				let message = "";
				for (const bot of list) {
					if (bot === null || typeof bot !== "object") continue;
					const names = (Array.isArray(bot.capabilities) ? bot.capabilities : []).map((one) => (typeof one === "string" ? one : one?.name)).filter((one) => typeof one === "string");
					if (!names.includes(item.name)) continue;
					owners.push(typeof bot.name === "string" && bot.name !== "" ? bot.name : String(bot.id ?? ""));
					ownerIds.push(String(bot.id ?? ""));
					if (everyone) continue;
					const status = statuses?.[bot.id]?.[item.name];
					if (status === void 0 || typeof status !== "object") continue;
					if (message === "" && typeof status.error === "string") message = status.error;
					const next = String(status.state ?? "");
					if (next === "") continue;
					if (state === "" || CAPABILITY_STATES.indexOf(next) < CAPABILITY_STATES.indexOf(state)) state = next;
				}
				const shared = everyone ? globalStatuses?.[item.name] : void 0;
				if (shared !== void 0 && shared !== null && typeof shared === "object") {
					state = String(shared.state ?? "");
					message = typeof shared.error === "string" ? shared.error : "";
				}
				const command = [item.command, ...(Array.isArray(item.args) ? item.args : [])].filter((part) => typeof part === "string" && part !== "").join(" ");
				const http = item.transport === "streamable-http";
				rows.push({
					name: item.name,
					transport: http ? "http" : "stdio",
					command: http ? String(item.url ?? "") : command,
					approved: item.approved === true,
					off: item.off === true,
					scope: everyone ? "all" : "bots",
					// 没允许的 stdio MCP 是 needs-approval；允许了但还没有会话状态的是 idle；只给 Bot 用却一个都没勾的是 unattached。
					// 关掉的（用户 12-12：进程结束）不看会话状态。
					status: item.off === true ? "off" : state !== "" ? state : (item.approved === true ? (everyone || owners.length > 0 ? "idle" : "unattached") : "needs-approval"),
					// 远程服务器用 OAuth 登录；preset 是连接分区里的预设（腾讯文档、Notion、Linear），只在那里列。
					oauth: http && item.oauth !== void 0 && item.oauth !== null,
					preset: typeof item.preset === "string" ? item.preset : "",
					description: typeof item.description === "string" ? item.description : "",
					error: message,
					bots: owners,
					botIds: ownerIds
				});
			}
			// idle / unattached 不在 CAPABILITY_STATES 里，indexOf 会给 -1，把它们排到最前面；
			// 映射到 length 让「不用处理」的行排最后，要处理的（error / needs-approval）在最上面。
			const rank = (status) => {
				const at = CAPABILITY_STATES.indexOf(status);
				return at < 0 ? CAPABILITY_STATES.length : at;
			};
			return rows.sort((a, b) => rank(a.status) - rank(b.status) || a.name.localeCompare(b.name));
		}
		/**
		 * 不是在本页添加、但 Qiao 正在跑的 MCP server（qiao-bot otherMcpView，用户 12-12：Air 上 Agent 直接写进 cordis.patch.yml 的 REA
		 * 带了 263 个工具，本页一个都看不到）：配置文件里的、插件带的、dsh 设置里加的。只读：没有允许、删除、挂给谁。
		 */
		function otherMcpRows(list) {
			return (Array.isArray(list) ? list : [])
				.filter((one) => one !== null && typeof one === "object" && typeof one.name === "string" && one.name !== "")
				.map((one) => ({
					name: one.name,
					id: typeof one.id === "string" ? one.id : "",
					source: ["plugin", "manager", "registered"].includes(one.source) ? one.source : "config",
					plugin: typeof one.plugin === "string" ? one.plugin : "",
					transport: one.transport === "http" ? "http" : "stdio",
					command: typeof one.command === "string" ? one.command : "",
					disabled: one.disabled === true,
					off: one.off === true,
					tools: Number.isInteger(one.tools) && one.tools > 0 ? one.tools : 0
				}))
				.sort((a, b) => a.name.localeCompare(b.name));
		}
		/** 另外那些 MCP 的来源一句话。 */
		function otherSource(t, row) {
			if (row.source === "plugin") return t("cap.fromPlugin", { name: row.plugin || "?" });
			if (row.source === "registered") return t("cap.fromRegistered");
			if (row.source === "manager") return t("cap.fromManager");
			return t("cap.fromConfig");
		}
		/** 卡片状态行：停用的写已停用；其余是工具数和来源。 */
		function otherStatus(t, row) {
			if (row.off) return { tone: "idle", text: `${t("cap.notInQiao")} · ${otherSource(t, row)}` };
			if (row.disabled) return { tone: "idle", text: `${t("cap.otherOff")} · ${otherSource(t, row)}` };
			return { tone: row.tools > 0 ? "ok" : "idle", text: `${t("cap.otherTools", { count: row.tools })} · ${otherSource(t, row)}` };
		}
		/** 允许一个 MCP server（后端只接受 stdio MCP，别的会报错，原样给用户看）。 */
		function approveCapability(name, call = botCall) {
			return call("capability-approve", { name: String(name ?? "") });
		}
		/** 改谁能用：`scope` 是 "all" 或 "bots"；`bots` 是要挂上的 Bot id（只在 "bots" 时传，没列的会摘掉）。 */
		function setCapabilityScope(name, scope, bots, call = botCall) {
			return call("capability-scope", { name: String(name ?? ""), scope, ...(Array.isArray(bots) ? { bots } : {}) });
		}
		/** 在扩展里添加的 MCP 关掉 / 打开（关掉进程就结束，设置留着）。 */
		function setCapabilityOff(name, off, call = botCall) {
			return call("capability-off", { name: String(name ?? ""), off: off === true });
		}
		/** 别处来的 MCP、本机共享技能：在 Qiao 里用不用（qiao-bot qiao-off-set，别处的配置和文件不动）。 */
		function setQiaoOff(kind, name, off, call = botCall) {
			return call("qiao-off-set", { kind, name: String(name ?? ""), off: off === true });
		}
		/** 删掉一个 MCP server。 */
		function deleteCapability(name, call = botCall) {
			return call("capability-delete", { name: String(name ?? "") });
		}
		/**
		 * 「添加」表单的参数一行拆成数组：空格分开，单双引号里的空格保留（引号本身去掉）；引号没配对返回 null。
		 */
		function splitArgs(text) {
			const out = [];
			let cur = "";
			let quote = "";
			let started = false;
			for (const ch of String(text ?? "")) {
				if (quote !== "") {
					if (ch === quote) quote = "";
					else cur += ch;
					continue;
				}
				if (ch === "\"" || ch === "'") {
					quote = ch;
					started = true;
					continue;
				}
				if (/\s/.test(ch)) {
					if (started) out.push(cur);
					cur = "";
					started = false;
					continue;
				}
				cur += ch;
				started = true;
			}
			if (quote !== "") return null;
			if (started) out.push(cur);
			return out;
		}
		/** 与 qiao-bot 的 validateCapabilityName 相同：先在页面上拦，给中文提示。 */
		const MCP_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
		/**
		 * 「添加」表单 → capability-save 的 payload（本地命令、所有会话可用；从界面存的 qiao-bot 直接标成已允许）。
		 * `taken` 是能力库里已有的名字（技能、包也算：同名会被覆盖或报类型不能改）。
		 * 不合格返回 `{ error: 文案键, field, name? }`。
		 */
		function mcpDraft({ name, command, args }, taken = []) {
			const n = String(name ?? "").trim();
			if (n.length > 32 || !MCP_NAME.test(n) || n === "github") return { error: "cap.addBadName", field: "name" };
			if (taken.includes(n)) return { error: "cap.addTaken", field: "name", name: n };
			// 粘贴来的路径常带一对引号（命令行里为了空格加的）：去掉两头成对的引号。
			let program = String(command ?? "").trim();
			if (program.length >= 2 && (program[0] === "\"" || program[0] === "'") && program.at(-1) === program[0]) program = program.slice(1, -1).trim();
			if (program === "") return { error: "cap.addNoCommand", field: "command" };
			const list = splitArgs(args);
			if (list === null) return { error: "cap.addBadQuote", field: "args" };
			return { payload: { name: n, kind: "mcp", transport: "stdio", scope: "all", command: program, args: list } };
		}
		/**
		 * 新开对话并在输入框预填一段话（不发送）：dsh 的 `uiWorkspace.startSession(undefined, { prompt })`，
		 * 技能页「新建」走的同一个口子。apply 里拿到 uiWorkspace 时设上，拿不到时为 null，「让 Agent 添加」就不显示。
		 */
		let startAgentSession = null;
		/** 存一个 MCP server（页面上「添加」）。 */
		function addCapability(payload, call = botCall) {
			return call("capability-save", payload);
		}
		/** 行的状态文案。 */
		function capabilityStatus(t, row) {
			switch (row.status) {
				case "ready":
					return { tone: "ok", text: t("cap.ready") };
				case "needs-approval":
					return { tone: "attention", text: t("cap.needs") };
				case "needs-auth":
					return { tone: "attention", text: t("cap.needsAuth") };
				case "connecting":
					return { tone: "busy", text: t("cap.connecting") };
				case "error":
					return { tone: "attention", text: t("cap.error", { message: row.error || "?" }) };
				case "unattached":
					return { tone: "idle", text: t("cap.unattached") };
				case "off":
					return { tone: "idle", text: t("cap.off") };
				default:
					return { tone: "idle", text: t("cap.idle") };
			}
		}
		/**
		 * 详情弹窗里的「谁能用」：所有会话（宿主挂一份，普通会话和全部 Bot 都有），或只给勾选的 Bot（每个 Bot 的会话各挂一份）。
		 * 改了立刻存；切到「只给勾选的 Bot」时带上当前勾着的 Bot。
		 */
		function ScopePicker({ t, row, bots, busy, error, onChange }) {
			const chosen = new Set(row.botIds);
			return h("div", { className: "qex-scope" },
				h("div", { className: "qex-scope-title" }, t("cap.scope")),
				h(ui.RadioGroup, {
					"aria-label": t("cap.scope"),
					value: row.scope,
					disabled: busy,
					options: [{ value: "all", label: t("cap.scopeAll") }, { value: "bots", label: t("cap.scopeBots") }],
					onChange: (value) => onChange(value, value === "bots" ? [...chosen] : void 0)
				}),
				row.scope === "bots" ? h("div", { className: "qex-scope-bots" }, bots.length === 0 ? h("span", { className: "qex-caption" }, t("cap.noBots")) : bots.map((bot) => h(ui.Checkbox, {
					key: bot.id,
					checked: chosen.has(bot.id),
					disabled: busy,
					onChange: (checked) => {
						const next = new Set(chosen);
						if (checked) next.add(bot.id);
						else next.delete(bot.id);
						onChange("bots", [...next]);
					}
				}, bot.name))) : null,
				error === "" ? null : h("div", { className: "qex-caption qex-error" }, t("cap.scopeError", { message: error }))
			);
		}
		//#region 连接、MCP 服务器的条目
		/**
		 * 连接、MCP 服务器的一项：就是本页的 Card（用户 12-14：保持 Qiao 的卡片式，不用 dsh 连接器页的列表）。
		 * 多一个 description（能做什么）：卡片只有一行状态，没有状态时（未连接）显示它。
		 */
		function Row({ description, status, ...rest }) {
			return h(Card, { ...rest, status: status || description || null });
		}
		/** 一组卡片：两个一行的网格（同本页其他分区）。 */
		function RowList({ children }) {
			return h("div", { className: "qex-grid" }, children);
		}
		/** 品牌图标（dsh 0.3.0 官方连接器包里的 svg，原样内嵌）。 */
		function BrandIcon({ id }) {
			const src = BRAND_ICONS[id];
			return src ? h("img", { className: "qex-brand-img", src, alt: "", "aria-hidden": true }) : h(McpIcon);
		}
		//#endregion

		//#region MCP 服务器：表单、测试、登录、导入
		/** 密钥名：MCP_<服务器>_<键>（qiao-bot secrets 的规则：大写字母开头，大写、数字、下划线）。 */
		function secretName(server, key) {
			const part = (text) => String(text ?? "").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
			return `MCP_${part(server)}_${part(key) || "VALUE"}`;
		}
		const SECRET_REF = /^\$DSH_SECRET_([A-Z][A-Z0-9_]*)$/;
		const BEARER_REF = /^Bearer \$DSH_SECRET_([A-Z][A-Z0-9_]*)$/;
		const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
		/** 一个空表单（添加）。 */
		function emptyForm() {
			return { name: "", transport: "stdio", command: "", args: "", cwd: "", env: [], url: "", auth: "none", token: "", tokenStored: "", clientId: "", oauthScope: "", headers: [] };
		}
		/** 库里的一项 → 表单（编辑）。值是 `$DSH_SECRET_X` 的行当成已存的密钥（值留空则不变）。 */
		function formFromItem(item) {
			const rows = (values) => Object.entries(values && typeof values === "object" ? values : {}).map(([key, value]) => {
				const ref = SECRET_REF.exec(String(value));
				return ref ? { key, value: "", secret: true, stored: ref[1] } : { key, value: String(value), secret: false, stored: "" };
			});
			const form = { ...emptyForm(), name: item.name, transport: item.transport === "streamable-http" ? "streamable-http" : "stdio" };
			if (form.transport === "stdio") {
				form.command = String(item.command ?? "");
				form.args = (Array.isArray(item.args) ? item.args : []).map((one) => (/[\s"']/.test(one) || one === "" ? `"${one.replace(/"/g, "'")}"` : one)).join(" ");
				form.cwd = String(item.cwd ?? "");
				form.env = rows(item.env);
				return form;
			}
			form.url = String(item.url ?? "");
			const headers = rows(item.headers);
			const auth = Object.entries(item.headers ?? {}).find(([key]) => key.toLowerCase() === "authorization");
			const bearer = auth ? BEARER_REF.exec(String(auth[1])) : null;
			if (item.oauth) {
				form.auth = "oauth";
				form.clientId = String(item.oauth.clientId ?? "");
				form.oauthScope = String(item.oauth.scope ?? "");
			} else if (bearer) {
				form.auth = "bearer";
				form.tokenStored = bearer[1];
			}
			form.headers = bearer ? headers.filter((row) => row.key.toLowerCase() !== "authorization") : headers;
			return form;
		}
		/**
		 * 表单 → 要存的东西：`payload`（capability-save，密钥只留 `$DSH_SECRET_X` 引用）、`secrets`（先用 secret-set 存的值）、
		 * `probe`（测试连接用的草稿：新填的密钥用明文，已存的留引用）。不合格返回 `{ error: 文案键, field }`。
		 * @param editing - 编辑时为 true（名字不能改、不查重）。
		 */
		function mcpFormPayload(form, { taken = [], editing = false } = {}) {
			const name = String(form.name ?? "").trim();
			if (!editing) {
				if (name.length > 32 || !MCP_NAME.test(name) || name === "github") return { error: "cap.addBadName", field: "name" };
				if (taken.includes(name)) return { error: "cap.addTaken", field: "name", name };
			}
			const secrets = [];
			/** 键值行 → { 存的, 测试用的 }。 */
			const pairs = (list, field) => {
				const saved = {};
				const probe = {};
				for (const row of list ?? []) {
					const key = String(row.key ?? "").trim();
					const value = String(row.value ?? "");
					if (key === "" && value === "") continue;
					if (!KEY_NAME.test(key)) return { error: "cap.badKey", field };
					if (row.secret && value === "" && row.stored) {
						saved[key] = `$DSH_SECRET_${row.stored}`;
						probe[key] = saved[key];
					} else if (row.secret && value !== "") {
						const secret = secretName(name, key);
						secrets.push({ name: secret, value });
						saved[key] = `$DSH_SECRET_${secret}`;
						probe[key] = value;
					} else {
						saved[key] = value;
						probe[key] = value;
					}
				}
				return { saved, probe };
			};
			if (form.transport === "streamable-http") {
				const url = String(form.url ?? "").trim();
				if (!/^https?:\/\/[^\s/]+/i.test(url)) return { error: "cap.badUrl", field: "url" };
				const headers = pairs(form.headers, "headers");
				if (headers.error) return headers;
				const payload = { name, kind: "mcp", transport: "streamable-http", url, headers: headers.saved };
				const probe = { name, transport: "streamable-http", url, headers: { ...headers.probe } };
				if (form.auth === "bearer") {
					const token = String(form.token ?? "").trim();
					if (token === "" && !form.tokenStored) return { error: "cap.badToken", field: "token" };
					const ref = token === "" ? form.tokenStored : secretName(name, "token");
					if (token !== "") secrets.push({ name: ref, value: token });
					payload.headers.Authorization = `Bearer $DSH_SECRET_${ref}`;
					probe.headers.Authorization = token === "" ? payload.headers.Authorization : `Bearer ${token}`;
				} else if (form.auth === "oauth") {
					const oauth = { ...String(form.clientId ?? "").trim() ? { clientId: form.clientId.trim() } : {}, ...String(form.oauthScope ?? "").trim() ? { scope: form.oauthScope.trim() } : {} };
					payload.oauth = Object.keys(oauth).length ? oauth : true;
					probe.oauth = payload.oauth;
				}
				return { payload: editing ? payload : { ...payload, scope: "all" }, secrets, probe };
			}
			let command = String(form.command ?? "").trim();
			if (command.length >= 2 && (command[0] === "\"" || command[0] === "'") && command.at(-1) === command[0]) command = command.slice(1, -1).trim();
			if (command === "") return { error: "cap.addNoCommand", field: "command" };
			const args = splitArgs(form.args);
			if (args === null) return { error: "cap.addBadQuote", field: "args" };
			const env = pairs(form.env, "env");
			if (env.error) return env;
			const cwd = String(form.cwd ?? "").trim();
			const payload = { name, kind: "mcp", transport: "stdio", command, args, env: env.saved, ...cwd ? { cwd } : {} };
			return { payload: editing ? payload : { ...payload, scope: "all" }, secrets, probe: { name, transport: "stdio", command, args, env: env.probe, ...cwd ? { cwd } : {} } };
		}
		/** 测试连接：存好的按名字，表单里的按草稿。返回 `{ ok, tools?, message?, needsAuth? }`。 */
		function probeCapability(target, call = botCall) {
			return call("capability-probe", typeof target === "string" ? { name: target } : { draft: target });
		}
		/** 测试结果一句话。 */
		function probeText(t, result) {
			if (result === null || result === void 0) return "";
			if (result.ok) return t("cap.testOk", { count: result.tools ?? 0 });
			if (result.needsAuth) return t("cap.needsAuth");
			return t("cap.testFail", { message: result.message || "?" });
		}
		const ACTIVE_SIGN_IN = ["starting", "waiting-browser", "exchanging", "committing"];
		/**
		 * 登录一个 OAuth 服务器：qiao-bot 开始授权，拿到授权页就在浏览器里打开，之后隔一会儿读一次，直到结束。
		 * @returns 最后的阶段（succeeded / failed / cancelled …）和出错时的原因。
		 */
		async function signIn(name, { call = botCall, open = (url) => window.open(url, "_blank", "noopener"), wait = (ms) => new Promise((r) => setTimeout(r, ms)), onPhase = () => {}, signal } = {}) {
			let view = await call("capability-authorize", { name });
			let opened = false;
			for (let tries = 0; tries < 800; tries++) {
				if (signal?.aborted) break;
				onPhase(view?.phase);
				if (!opened && typeof view?.authorizationUrl === "string") {
					opened = true;
					open(view.authorizationUrl);
				}
				if (!ACTIVE_SIGN_IN.includes(view?.phase)) break;
				await wait(1500);
				view = (await call("capability-authorize-status", { name }))?.attempt ?? { phase: "failed" };
			}
			return { phase: view?.phase ?? "failed", error: view?.lastError ?? "" };
		}
		/** 键值行编辑（环境变量、请求头）：名称、值、作为密钥、删除；底下「添加一行」。 */
		function PairsEditor({ t, rows, onChange, disabled }) {
			const set = (index, patch) => onChange(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
			return h("div", { className: "qex-pairs" },
				rows.map((row, index) => h("div", { key: index, className: "qex-pair" },
					h(ui.Input, { size: "sm", value: row.key, placeholder: t("cap.rowKey"), disabled, spellCheck: false, autoComplete: "off", "aria-label": t("cap.rowKey"), onValueChange: (key) => set(index, { key }) }),
					h(ui.Input, { size: "sm", value: row.value, type: row.secret ? "password" : "text", placeholder: row.stored ? t("cap.stored") : t("cap.rowValue"), disabled, spellCheck: false, autoComplete: "off", "aria-label": t("cap.rowValue"), onValueChange: (value) => set(index, { value }) }),
					h(ui.Checkbox, { checked: row.secret === true, disabled, onChange: (secret) => set(index, { secret, ...secret ? {} : { stored: "" } }) }, t("cap.asSecret")),
					h(ui.Button, { variant: "ghost", size: "sm", disabled, "aria-label": t("cap.removeRow"), onClick: () => onChange(rows.filter((_, at) => at !== index)) }, h(ui.Icons.Close))
				)),
				h("span", null, h(ui.Button, { size: "sm", disabled, onClick: () => onChange([...rows, { key: "", value: "", secret: false, stored: "" }]) }, t("cap.addRow"))));
		}
		/** 「添加 / 编辑 MCP 服务器」：连接方式、命令或地址、认证、环境变量 / 请求头，能先测试再存。 */
		function McpFormDialog({ t, taken, editing, onClose, onSaved }) {
			const [form, setForm] = useState(() => (editing ? formFromItem(editing) : emptyForm()));
			const [problem, setProblem] = useState(null);
			const [failed, setFailed] = useState("");
			const [busy, setBusy] = useState("");
			const [tested, setTested] = useState(null);
			const set = (patch) => {
				setForm((current) => ({ ...current, ...patch }));
				setTested(null);
				if (problem && Object.keys(patch).includes(problem.field)) setProblem(null);
			};
			const checked = () => {
				const draft = mcpFormPayload(form, { taken, editing: editing !== null });
				if (draft.error) setProblem(draft);
				return draft.error ? null : draft;
			};
			const test = async () => {
				const draft = checked();
				if (draft === null) return;
				setBusy("test");
				setTested(null);
				try {
					setTested(await probeCapability(draft.probe));
				} catch (e) {
					setTested({ ok: false, message: String(e?.message ?? e) });
				} finally {
					setBusy("");
				}
			};
			const save = async () => {
				const draft = checked();
				if (draft === null) return;
				setFailed("");
				setBusy("save");
				try {
					for (const secret of draft.secrets) await botCall("secret-set", { name: secret.name, value: secret.value, purpose: t("cap.secretPurpose", { name: draft.payload.name }), scope: "all" });
					await addCapability(draft.payload);
					onSaved(draft.payload.name, form.transport === "streamable-http" && form.auth === "oauth");
				} catch (e) {
					setFailed(String(e?.message ?? e));
					setBusy("");
				}
			};
			const errorOf = (key) => (problem?.field === key ? t(problem.error, { name: problem.name ?? "" }) : void 0);
			const working = busy !== "";
			const input = (key, label, extra = {}) => h(ui.Field, { label, error: errorOf(key) }, h(ui.Input, {
				value: form[key],
				invalid: errorOf(key) !== void 0,
				disabled: working,
				spellCheck: false,
				autoComplete: "off",
				onValueChange: (value) => set({ [key]: value }),
				...extra
			}));
			const http = form.transport === "streamable-http";
			return h(ui.Dialog, {
				open: true,
				onClose: working ? () => {} : onClose,
				title: editing ? t("cap.editTitle", { name: editing.name }) : t("cap.addTitle"),
				width: 560,
				footer: h(react.Fragment, null,
					// 第一个子元素不是按钮本身时，qiao-ui 的弹窗底部把它推到左边。
					h("span", { className: "qex-actions" }, h(ui.Button, { loading: busy === "test", disabled: working, onClick: test }, t("cap.test")),
						editing === null && startAgentSession !== null ? h(ui.Button, {
							disabled: working,
							onClick: () => {
								const start = startAgentSession;
								onClose();
								start?.(t("cap.agentPrompt"));
							}
						}, t("cap.addByAgent")) : null),
					h(ui.Button, { disabled: working, onClick: onClose }, t("cap.addCancel")),
					h(ui.Button, { variant: "primary", loading: busy === "save", disabled: working, onClick: save }, t("cap.addSave")))
			}, h("div", { className: "qex-dialog-body qex-form" },
				editing ? null : input("name", t("cap.addName"), { placeholder: t("cap.addNamePlaceholder"), autoFocus: true }),
				h(ui.Field, { label: t("cap.transport") }, h(ui.Segmented, {
					value: form.transport,
					disabled: working,
					options: [{ value: "stdio", label: t("cap.stdioShort") }, { value: "streamable-http", label: t("cap.httpShort") }],
					onChange: (transport) => set({ transport })
				})),
				http ? h(react.Fragment, null,
					input("url", t("cap.url"), { placeholder: "https://" }),
					h(ui.Field, { label: t("cap.auth") }, h(ui.Segmented, {
						value: form.auth,
						disabled: working,
						options: [{ value: "none", label: t("cap.authNone") }, { value: "bearer", label: t("cap.authBearer") }, { value: "oauth", label: t("cap.authOAuth") }],
						onChange: (auth) => set({ auth })
					})),
					form.auth === "bearer" ? input("token", t("cap.token"), { type: "password", placeholder: form.tokenStored ? t("cap.stored") : "" }) : null,
					form.auth === "oauth" ? h(react.Fragment, null,
						input("clientId", t("cap.clientId")),
						input("oauthScope", t("cap.oauthScope")),
						h(Note, null, t("cap.oauthNote"))) : null,
					h(ui.Field, { label: t("cap.headers"), error: errorOf("headers") }, h(PairsEditor, { t, rows: form.headers, disabled: working, onChange: (headers) => set({ headers }) }))
				) : h(react.Fragment, null,
					input("command", t("cap.addCommand"), { placeholder: t("cap.addCommandPlaceholder") }),
					input("args", t("cap.addArgs"), { placeholder: t("cap.addArgsPlaceholder") }),
					h(ui.Field, { label: t("cap.env"), error: errorOf("env") }, h(PairsEditor, { t, rows: form.env, disabled: working, onChange: (env) => set({ env }) })),
					input("cwd", t("cap.cwd"))
				),
				tested === null ? null : h(Note, { tone: tested.ok ? "ok" : "danger" }, probeText(t, tested)),
				failed === "" ? null : h(Note, { tone: "danger" }, failed)));
		}
		/** 「导入 MCP 服务器」：读 Claude、Claude Code、Codex 的配置，勾选后导入；本地命令要先确认。 */
		function ImportDialog({ t, onClose, onDone }) {
			const [scan, setScan] = useState(null);
			const [error, setError] = useState("");
			const [picked, setPicked] = useState(() => new Set());
			const [ack, setAck] = useState(false);
			const [busy, setBusy] = useState(false);
			const [outcomes, setOutcomes] = useState(null);
			useEffect(() => {
				botCall("mcp-import-scan").then(setScan, (e) => setError(String(e?.message ?? e)));
			}, []);
			const keyOf = (server) => JSON.stringify([server.source, server.name, server.project ?? null]);
			const servers = (scan?.sources ?? []).flatMap((source) => source.servers.map((server) => ({ ...server, label: source.label })));
			const chosen = servers.filter((server) => picked.has(keyOf(server)));
			const commands = chosen.filter((server) => server.transport === "stdio").map((server) => server.command);
			const run = async () => {
				setBusy(true);
				try {
					const answer = await botCall("mcp-import", { items: chosen.map((server) => ({ source: server.source, name: server.name, project: server.project ?? null })) });
					setOutcomes(answer?.outcomes ?? []);
				} catch (e) {
					setError(String(e?.message ?? e));
				} finally {
					setBusy(false);
				}
			};
			const blockedText = (server) => t(`import.blocked.${server.blocked}`, { detail: server.detail ?? "" });
			let body;
			if (error !== "") body = h(Note, { tone: "danger" }, error);
			else if (scan === null) body = h(Note, null, h("span", { className: "qex-actions" }, h(ui.Spinner, { label: t("import.scanning") }), t("import.scanning")));
			else if (outcomes !== null) body = h(ui.List, null, outcomes.map((one) => h(ui.ListItem, {
				key: `${one.source}:${one.name}`,
				title: one.as ?? one.name,
				desc: one.outcome === "imported" ? t("import.imported") : one.outcome === "failed" ? t("import.failed", { message: one.message ?? "" }) : t("import.skipped")
			})));
			else body = h(react.Fragment, null,
				h("p", { className: "qex-caption" }, t("import.intro")),
				(scan.sources ?? []).map((source) => h("div", { key: source.id, className: "qex-import-group" },
					h("div", { className: "qex-scope-title" }, source.label, h("span", { className: "qex-caption" }, ` · ${source.state === "ok" ? source.path : t(`import.${source.state}`)}`)),
					source.state === "ok" && source.servers.length === 0 ? h("span", { className: "qex-caption" }, t("import.empty")) : null,
					source.servers.map((server) => {
						const key = keyOf(server);
						const blocked = server.blocked !== void 0 || server.sameName === true;
						return h("div", { key, className: "qex-import-row" },
							h(ui.Checkbox, {
								checked: picked.has(key),
								disabled: blocked || busy,
								onChange: (on) => setPicked((current) => {
									const next = new Set(current);
									if (on) next.add(key);
									else next.delete(key);
									return next;
								})
							}, h("span", { className: "qex-import-name" }, server.as ?? server.name)),
							h("span", { className: "qex-caption qex-ellipsis" }, server.blocked ? blockedText(server) : server.transport === "stdio" ? [server.command, ...server.args ?? []].join(" ") : server.url),
							server.project ? h(ui.Tag, { size: "sm" }, t("import.project", { project: server.project.split(/[\\/]/).pop() })) : null,
							server.sameName ? h(ui.Tag, { size: "sm", tone: "warn" }, t("import.sameName")) : null,
							server.disabled ? h(ui.Tag, { size: "sm" }, t("import.disabled")) : null);
					}))),
				commands.length === 0 ? null : h(Note, { tone: "warn" },
					h("div", null, t("import.risk", { commands: [...new Set(commands)].join("、") })),
					h(ui.Checkbox, { checked: ack, disabled: busy, onChange: setAck }, t("import.acknowledge"))));
			return h(ui.Dialog, {
				open: true,
				onClose: busy ? () => {} : outcomes !== null ? onDone : onClose,
				title: t("import.title"),
				width: 600,
				footer: outcomes !== null
					? h(ui.Button, { variant: "primary", onClick: onDone }, t("import.done"))
					: h(react.Fragment, null,
						h(ui.Button, { disabled: busy, onClick: onClose }, t("cap.addCancel")),
						h(ui.Button, { variant: "primary", loading: busy, disabled: chosen.length === 0 || (commands.length > 0 && !ack), onClick: run }, t("import.confirm", { count: chosen.length })))
			}, h("div", { className: "qex-dialog-body" }, body));
		}
		/**
		 * 一个 MCP 服务器的详情：状态、连接方式、测试连接、登录（OAuth）、谁能用；底部删除、编辑、允许。
		 * 连接分区里的预设（腾讯文档、Notion、Linear）点开也是它。
		 */
		function McpDetailDialog({ t, row, bots, busy, scopeError, onScope, onEdit, onDelete, onAllow, onSignIn, onSignOut, onClose }) {
			const [tested, setTested] = useState(null);
			const [testing, setTesting] = useState(false);
			const status = capabilityStatus(t, row);
			const needsAllow = row.status === "needs-approval" && row.transport === "stdio";
			const test = async () => {
				setTesting(true);
				setTested(null);
				try {
					setTested(await probeCapability(row.name));
				} catch (e) {
					setTested({ ok: false, message: String(e?.message ?? e) });
				} finally {
					setTesting(false);
				}
			};
			return h(Dialog, {
				t,
				title: row.title ?? row.name,
				onClose,
				actions: h(react.Fragment, null,
					h("span", null, h(ui.Button, { variant: "danger-soft", disabled: busy !== "", onClick: onDelete }, row.preset ? t("preset.disconnect") : t("cap.delete"))),
					row.preset ? null : h(ui.Button, { disabled: busy !== "", onClick: onEdit }, t("cap.edit")),
					h(ui.Button, { loading: testing, disabled: busy !== "", onClick: test }, t("cap.test")),
					row.oauth ? h(ui.Button, { variant: row.status === "needs-auth" ? "primary" : "secondary", loading: busy === `signin:${row.name}`, disabled: busy !== "" && busy !== `signin:${row.name}`, onClick: row.status === "needs-auth" ? onSignIn : onSignOut }, row.status === "needs-auth" ? t("cap.signIn") : t("cap.signOut")) : null,
					needsAllow ? h(ui.Button, { variant: "primary", loading: busy === `allow:${row.name}`, onClick: onAllow }, t("cap.allow")) : null)
			},
				h(Status, { tone: status.tone, text: status.text }),
				h(Note, null, `${t(row.transport === "http" ? "cap.http" : "cap.stdio")}：${row.command || "—"}${row.oauth ? ` · ${t("cap.authOAuth")}` : ""}`),
				tested === null ? null : h(Note, { tone: tested.ok ? "ok" : "danger" }, probeText(t, tested)),
				h(ScopePicker, { t, row, bots, busy: busy === `scope:${row.name}`, error: scopeError, onChange: onScope }),
				needsAllow ? h(Note, null, t("cap.why")) : null
			);
		}
		/**
		 * 读 MCP 库和状态，加上详情弹窗、登录、删除、谁能用这些操作：MCP 服务器分区和连接分区的预设共用。
		 * @returns `{ rows, others, bots, taken, error, busy, notice, reload, …操作, detail(row) }`。
		 */
		function useMcpLibrary(t) {
			const [rows, setRows] = useState(null);
			const [items, setItems] = useState([]);
			const [allBots, setAllBots] = useState([]);
			const [others, setOthers] = useState([]);
			const [error, setError] = useState("");
			const [busy, setBusy] = useState("");
			const [notice, setNotice] = useState("");
			const [scopeError, setScopeError] = useState("");
			const load = useCallback(async () => {
				setError("");
				try {
					const state = await botCall("state");
					setItems(Array.isArray(state?.capabilities) ? state.capabilities : []);
					setRows(capabilityRows(state?.capabilities, state?.bots, state?.capabilityStatuses, state?.capabilityGlobalStatuses));
					setOthers(otherMcpRows((await botCall("other-mcp").catch(() => null))?.servers));
					setAllBots((Array.isArray(state?.bots) ? state.bots : []).filter((bot) => bot !== null && typeof bot === "object" && typeof bot.id === "string").map((bot) => ({ id: bot.id, name: typeof bot.name === "string" && bot.name !== "" ? bot.name : bot.id })));
				} catch (e) {
					setRows(null);
					setError(String(e?.message ?? e));
				}
			}, []);
			useEffect(() => {
				load();
				return libraryEvents.subscribe(load);
			}, [load]);
			const pollTries = useRef(0);
			useEffect(() => {
				const delay = capabilityPollDelay(rows, pollTries.current);
				if (delay === null) {
					pollTries.current = 0;
					return void 0;
				}
				const timer = setTimeout(() => {
					pollTries.current += 1;
					load();
				}, delay);
				return () => clearTimeout(timer);
			}, [rows, load]);
			const run = useCallback(async (key, job, done) => {
				setBusy(key);
				setNotice("");
				try {
					const value = await job();
					if (done) setNotice(done(value));
				} catch (e) {
					setNotice(String(e?.message ?? e));
				} finally {
					setBusy("");
					libraryEvents.emit();
				}
			}, []);
			return {
				rows, items, others, bots: allBots, error, busy, notice, setNotice, scopeError, reload: load,
				taken: items.map((item) => item?.name).filter((one) => typeof one === "string"),
				allow: (name) => run(`allow:${name}`, () => approveCapability(name), () => t("cap.allowed", { name })),
				off: (name, off) => run(`off:${name}`, () => setCapabilityOff(name, off)),
				qiaoOff: (name, off) => run(`qoff:${name}`, () => setQiaoOff("mcp", name, off)),
				remove: (name) => run(`delete:${name}`, () => deleteCapability(name), () => t("cap.deleted", { name })),
				signIn: (name) => run(`signin:${name}`, async () => {
					const result = await signIn(name);
					if (result.phase !== "succeeded" && result.phase !== "completed" && result.phase !== "authorized") throw new Error(t("cap.signInFailed", { message: result.error || result.phase }));
				}, () => t("cap.signedIn", { name })),
				signOut: (name) => run(`signin:${name}`, () => botCall("capability-signout", { name }), () => t("cap.signedOut", { name })),
				scope: async (name, scope, ids) => {
					setScopeError("");
					setBusy(`scope:${name}`);
					try {
						await setCapabilityScope(name, scope, ids);
					} catch (e) {
						setScopeError(String(e?.message ?? e));
					} finally {
						setBusy("");
						libraryEvents.emit();
					}
				}
			};
		}
		/** MCP 库变了（这一页任何地方存、删、登录了）：两处列表一起重读。 */
		const libraryEvents = (() => {
			const listeners = new Set();
			return {
				emit: () => { for (const listener of [...listeners]) listener(); },
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				}
			};
		})();
		/** 一行 MCP 服务器的状态行：状态 · 谁能用。 */
		function rowStatusText(t, row) {
			const s = capabilityStatus(t, row);
			return row.scope === "all" ? `${s.text} · ${t("cap.everyone")}` : row.bots.length > 0 ? `${s.text} · ${t("cap.bots", { names: row.bots.join("、") })}` : s.text;
		}
		/**
		 * 还没连接的连接器点开看的说明：官方功能预览图（扩展页服务端从运行时里官方连接器包读，读不到就不放）、
		 * 官方的一句说明、「可以这样说」一句；底部「连接」。
		 */
		function ConnectorInfoDialog({ t, id, title, description, example, busy, onConnect, onClose }) {
			const [image, setImage] = useState(true);
			const lang = String(document.documentElement.lang || "zh").startsWith("zh") ? "zh" : "en";
			return h(Dialog, {
				t,
				title,
				onClose,
				actions: h(react.Fragment, null,
					h(ui.Button, { disabled: busy, onClick: onClose }, t("cap.addCancel")),
					h(ui.Button, { variant: "primary", loading: busy, onClick: onConnect }, t("preset.connect")))
			},
				image ? h("img", { className: "qex-preview", src: `${API}connector-preview/${id}?lang=${lang}`, alt: t("preset.previewAlt", { name: title }), onError: () => setImage(false) }) : null,
				description ? h("p", null, description) : null,
				example ? h("p", null, t("preset.example"), h("span", { className: "qex-example" }, lang === "zh" ? `「${example}」` : `“${example}”`)) : null);
		}
		/** 连接分区里的预设远程服务器：腾讯文档、Notion、Linear（qiao-bot mcp-presets）。连上就是 MCP 库里的一项。 */
		function PresetRows({ t }) {
			const lib = useMcpLibrary(t);
			const [presets, setPresets] = useState(null);
			const [open, setOpen] = useState("");
			const [confirming, setConfirming] = useState("");
			const [connecting, setConnecting] = useState("");
			const [info, setInfo] = useState("");
			const lang = String(document.documentElement.lang || "zh").startsWith("zh") ? "zh" : "en";
			useEffect(() => {
				botCall("mcp-presets").then((answer) => setPresets(Array.isArray(answer?.presets) ? answer.presets : []), () => setPresets([]));
			}, [lib.rows]);
			if (presets === null || lib.rows === null) return null;
			const connect = async (preset) => {
				const clash = lib.items.find((item) => item?.name === preset.id && item?.preset !== preset.id);
				if (clash) {
					lib.setNotice(t("preset.taken", { name: preset.id }));
					return;
				}
				setConnecting(preset.id);
				lib.setNotice("");
				try {
					await addCapability({ name: preset.id, kind: "mcp", transport: "streamable-http", url: preset.url, oauth: true, preset: preset.id, scope: "all", description: preset.title?.[lang] ?? preset.id });
					await lib.signIn(preset.id);
				} catch (e) {
					lib.setNotice(String(e?.message ?? e));
				} finally {
					setConnecting("");
					libraryEvents.emit();
				}
			};
			const rows = presets.map((preset) => {
				const title = preset.title?.[lang] ?? preset.id;
				const row = preset.added ? lib.rows.find((one) => one.name === preset.id) : void 0;
				const busy = connecting === preset.id || lib.busy === `signin:${preset.id}`;
				let status;
				let tone = "idle";
				let action;
				if (busy) {
					status = t("cap.signingIn");
					tone = "busy";
				} else if (row === void 0) {
					action = { label: t("preset.connect"), variant: "primary", onClick: () => connect(preset) };
				} else if (row.status === "needs-auth") {
					status = t("cap.needsAuth");
					tone = "attention";
					action = { label: t("cap.signIn"), variant: "primary", onClick: () => lib.signIn(preset.id) };
				} else {
					const s = capabilityStatus(t, row);
					status = row.status === "ready" ? t("preset.connected") : s.text;
					tone = s.tone;
					action = { label: t("preset.disconnect"), onClick: () => setConfirming(preset.id) };
				}
				return h(Row, {
					key: preset.id,
					icon: h(BrandIcon, { id: preset.id }),
					brand: true,
					title,
					description: preset.description?.[lang],
					status,
					tone,
					action,
					// 没连接的点开看说明（官方预览图和说明），连上的点开是详情。
					onOpen: row === void 0 ? () => setInfo(preset.id) : () => setOpen(preset.id)
				});
			});
			const openRow = open === "" ? void 0 : lib.rows.find((one) => one.name === open);
			const openPreset = presets.find((preset) => preset.id === open);
			const infoPreset = info === "" ? void 0 : presets.find((preset) => preset.id === info);
			return h(react.Fragment, null,
				lib.notice === "" ? null : h(Note, { className: "qex-span" }, lib.notice),
				rows,
				infoPreset === void 0 ? null : h(ConnectorInfoDialog, {
					t,
					id: infoPreset.id,
					title: infoPreset.title?.[lang] ?? infoPreset.id,
					description: infoPreset.description?.[lang],
					example: infoPreset.example?.[lang],
					busy: connecting === infoPreset.id,
					onConnect: async () => {
						const preset = infoPreset;
						setInfo("");
						await connect(preset);
					},
					onClose: () => setInfo("")
				}),
				openRow === void 0 ? null : h(McpDetailDialog, {
					t,
					row: { ...openRow, title: openPreset?.title?.[lang], preset: true },
					bots: lib.bots,
					busy: lib.busy,
					scopeError: lib.scopeError,
					onScope: (scope, ids) => lib.scope(openRow.name, scope, ids),
					onEdit: () => {},
					onDelete: () => { setOpen(""); setConfirming(openRow.name); },
					onAllow: () => {},
					onSignIn: () => lib.signIn(openRow.name),
					onSignOut: () => lib.signOut(openRow.name),
					onClose: () => setOpen("")
				}),
				confirming === "" ? null : h(ui.ConfirmDialog, {
					open: true,
					danger: true,
					title: t("preset.disconnectTitle", { name: presets.find((p) => p.id === confirming)?.title?.[lang] ?? confirming }),
					confirmText: t("preset.disconnect"),
					onCancel: () => setConfirming(""),
					onConfirm: async () => {
						await lib.remove(confirming);
						setConfirming("");
					}
				}, t("preset.disconnectBody")));
		}
		/** 「MCP 服务器」分区：每个服务器一行，右侧开关（或允许 / 登录），点开详情；标题右边导入、添加。预设的不在这里（在连接分区）。 */
		function CapabilitiesSection({ t }) {
			const lib = useMcpLibrary(t);
			const [open, setOpen] = useState("");
			const [confirming, setConfirming] = useState("");
			const [form, setForm] = useState(null);
			const [importing, setImporting] = useState(false);
			const rows = lib.rows === null ? null : lib.rows.filter((row) => !row.preset);
			const head = h(SectionHead, {
				title: t("cap.title"),
				action: lib.rows === null ? null : h("span", { className: "qex-actions" },
					h(ui.Button, { size: "sm", onClick: () => setImporting(true) }, t("cap.import")),
					h(ui.Button, { variant: "primary", size: "sm", onClick: () => setForm({ editing: null }) }, t("cap.add")))
			});
			const dialogs = h(react.Fragment, null,
				form === null ? null : h(McpFormDialog, {
					t,
					taken: lib.taken,
					editing: form.editing,
					onClose: () => setForm(null),
					onSaved: async (name, oauth) => {
						setForm(null);
						lib.setNotice(t("cap.saved", { name }));
						libraryEvents.emit();
						if (oauth) await lib.signIn(name);
					}
				}),
				importing ? h(ImportDialog, { t, onClose: () => setImporting(false), onDone: () => { setImporting(false); libraryEvents.emit(); } }) : null,
				confirming === "" ? null : h(ui.ConfirmDialog, {
					open: true,
					danger: true,
					title: t("cap.deleteTitle", { name: confirming }),
					confirmText: t("cap.deleteYes"),
					onCancel: () => setConfirming(""),
					onConfirm: async () => {
						await lib.remove(confirming);
						setConfirming("");
						setOpen("");
					}
				}, t("cap.deleteAsk", { name: confirming })));
			if (lib.error !== "") return h("section", { className: "qex-section" }, head, h(Note, { tone: "danger", action: h(ui.Button, { size: "sm", onClick: lib.reload }, t("cap.retry")) }, t("cap.readError", { message: lib.error })));
			if (rows === null) return h("section", { className: "qex-section" }, head, h(Note, null, h("span", { className: "qex-actions" }, h(ui.Spinner, { label: t("cap.loading") }), t("cap.loading"))));
			const notice = lib.notice === "" ? null : h(Note, { className: "qex-span" }, lib.notice);
			if (rows.length === 0 && lib.others.length === 0) return h("section", { className: "qex-section" }, head, notice, h(ui.Empty, { className: "qex-empty", bordered: "dashed", maxWidth: 420, icon: h(McpIcon), title: t("cap.emptyTitle") }, t("cap.emptySub")), dialogs);
			const row = rows.find((one) => one.name === open);
			const other = lib.others.find((one) => `other:${one.name}` === open);
			return h("section", { className: "qex-section" }, head, notice,
				h(RowList, null,
					rows.map((one) => {
						const s = capabilityStatus(t, one);
						let control;
						let action;
						if (one.status === "needs-approval" && one.transport === "stdio") action = { label: t("cap.allow"), loading: lib.busy === `allow:${one.name}`, onClick: () => lib.allow(one.name) };
						else if (one.status === "needs-auth") action = { label: t("cap.signIn"), variant: "primary", loading: lib.busy === `signin:${one.name}`, onClick: () => lib.signIn(one.name) };
						else control = h(ui.Switch, {
							size: "sm",
							checked: !one.off,
							disabled: lib.busy !== "",
							"aria-label": `${t("cap.switch")} ${one.name}`,
							onChange: (value) => lib.off(one.name, value !== true)
						});
						return h(Row, {
							key: one.name,
							icon: h(McpIcon),
							title: one.name,
							description: one.description || void 0,
							status: rowStatusText(t, one),
							tone: s.tone,
							action,
							control,
							onOpen: () => { setOpen(one.name); setConfirming(""); }
						});
					}),
					lib.others.map((one) => {
						const s = otherStatus(t, one);
						return h(Row, {
							key: `other:${one.name}`,
							icon: h(McpIcon),
							title: one.name,
							status: s.text,
							tone: s.tone,
							control: h(ui.Switch, {
								size: "sm",
								checked: !one.off,
								disabled: lib.busy !== "",
								"aria-label": `${t("cap.switch")} ${one.name}`,
								onChange: (value) => lib.qiaoOff(one.name, value !== true)
							}),
							onOpen: () => { setOpen(`other:${one.name}`); setConfirming(""); }
						});
					})),
				other === void 0 ? null : h(Dialog, { t, title: other.name, onClose: () => setOpen("") },
					h(Status, { tone: otherStatus(t, other).tone, text: otherStatus(t, other).text }),
					other.command === "" ? null : h(Note, null, `${t(other.transport === "http" ? "cap.http" : "cap.stdio")}：${other.command}`),
					other.id === "" ? null : h(Note, null, `${t("cap.otherEntry")}：${other.id}`)),
				row === void 0 ? null : h(McpDetailDialog, {
					t,
					row,
					bots: lib.bots,
					busy: lib.busy,
					scopeError: lib.scopeError,
					onScope: (scope, ids) => lib.scope(row.name, scope, ids),
					onEdit: () => { setOpen(""); setForm({ editing: lib.items.find((item) => item?.name === row.name) ?? null }); },
					onDelete: () => setConfirming(row.name),
					onAllow: () => lib.allow(row.name),
					onSignIn: () => lib.signIn(row.name),
					onSignOut: () => lib.signOut(row.name),
					onClose: () => setOpen("")
				}),
				dialogs);
		}

		//#region 插件
		/**
		 * 「插件」分区直接列出用户自己装的插件（dsh 插件管理页「已安装」里非官方的那些，同它的筛选），右侧开关启用/停用，
		 * 点开进 dsh 的插件详情（reveal）。标题右边「添加插件」：从文件夹、从 .tgz 插件包装，或去插件市场。
		 * 最后一张「插件管理」进 dsh 原来的整页（内置插件的设置、市场）。
		 *
		 * 列表、开关、安装都经 dsh 的 `remote.pluginManager`（apply 里注入后放进 pluginRemote）；它变了（本页装的、dsh 页里改的）
		 * 由 `plugin-manager/changed` 通知重读。装本地插件：dsh 只认绝对路径（文件夹或 .tgz）。文件夹用 dsh 的原生选目录拿到路径；
		 * 网页选的 .tgz 拿不到路径，先传给本插件的 node 半边存一份（POST plugin-package），再拿它回的路径装。
		 */
		let pluginRemote = null;
		let pickDirectory = null;
		const pluginEvents = (() => {
			const listeners = new Set();
			return {
				emit: () => { for (const listener of [...listeners]) listener(); },
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				}
			};
		})();
		/** dsh 远程调用的结果 `{ ok, value }` / `{ ok: false, error }`：成功回 value，失败抛出。 */
		async function remoteValue(promise) {
			const result = await promise;
			if (result?.ok === true) return result.value;
			throw new Error(result?.error?.message || result?.error?.code || "unavailable");
		}
		/** 本地化文字（dsh 的 meta.title / description：字符串，或按语言的表）。 */
		function localText(value) {
			if (typeof value === "string") return value;
			if (value === null || typeof value !== "object") return "";
			const langs = [...(navigator.languages ?? []), navigator.language ?? ""].map((lang) => String(lang).toLowerCase());
			for (const lang of langs) {
				if (typeof value[lang] === "string") return value[lang];
				const short = lang.split("-")[0];
				if (typeof value[short] === "string") return value[short];
			}
			return typeof value.en === "string" ? value.en : "";
		}
		/**
		 * 「插件」分区列出的包：用户自己装的（非官方、在配置里），出错的也列（好让人看到、处理）。
		 * @param bundles - `pluginManager.listBundles` 的结果。
		 * @returns `{ name, title, description, icon, enabled, broken }`，按标题排。
		 */
		function pluginRows(bundles) {
			return (Array.isArray(bundles) ? bundles : [])
				.filter((bundle) => bundle && typeof bundle.name === "string" && bundle.official !== true && (bundle.installed === true || bundle.error !== void 0))
				.map((bundle) => ({
					name: bundle.name,
					title: localText(bundle.meta?.title) || bundle.name,
					description: localText(bundle.meta?.description) || (typeof bundle.description === "string" ? bundle.description : ""),
					icon: typeof bundle.meta?.icon === "string" && bundle.meta.icon.startsWith("data:image/") ? bundle.meta.icon : "",
					enabled: bundle.enabled === true,
					broken: bundle.error !== void 0
				}))
				.sort((a, b) => a.title.localeCompare(b.title));
		}
		function usePlugins() {
			const [state, setState] = useState({ rows: null, error: "" });
			const [busy, setBusy] = useState("");
			const [notice, setNotice] = useState("");
			const alive = useRef(true);
			const load = useCallback(() => {
				if (pluginRemote === null) return;
				pluginRemote.list().then((bundles) => {
					if (alive.current) setState({ rows: pluginRows(bundles), error: "" });
				}, (error) => {
					if (alive.current) setState((old) => ({ rows: old.rows, error: error instanceof Error ? error.message : String(error) }));
				});
			}, []);
			useEffect(() => {
				alive.current = true;
				load();
				const off = pluginEvents.subscribe(load);
				return () => {
					alive.current = false;
					off();
				};
			}, [load]);
			const toggle = async (row, enabled) => {
				setBusy(row.name);
				setNotice("");
				try {
					const result = await pluginRemote.setEnabled(row.name, enabled);
					if (result?.application === "failed") throw new Error(result.error?.diagnostic || result.error?.code || "failed");
				} catch (error) {
					if (alive.current) setNotice({ name: row.title, message: error instanceof Error ? error.message : String(error) });
				} finally {
					if (alive.current) setBusy("");
					load();
				}
			};
			return { available: pluginRemote !== null, ...state, busy, notice, toggle, reload: load };
		}
		/** 让人选一个 .tgz 插件包，回选中的 File（没选回 null；不支持 cancel 事件的 WebView 里取消时一直不回，没关系）。 */
		function pickPackageFile() {
			return new Promise((resolve, reject) => {
				const input = document.createElement("input");
				input.type = "file";
				input.accept = ".tgz,.gz,.zip,.tar,.bz2,.tbz,.tbz2,.xz,.txz,.zst,.7z,.rar";
				input.style.display = "none";
				let settled = false;
				const done = (value, error) => {
					if (settled) return;
					settled = true;
					input.remove();
					if (error) reject(error);
					else resolve(value);
				};
				input.addEventListener("change", () => done(input.files?.[0] ?? null));
				input.addEventListener("cancel", () => done(null));
				document.body.append(input);
				input.click();
			});
		}
		/** 选中的文件夹里插件所在那层（外面多套一层也行）。 */
		async function folderRoot(path) {
			const response = await fetch(`${API}plugin-folder?path=${encodeURIComponent(path)}`, {
				method: "POST",
				headers: { accept: "application/json", "x-qiao-extensions": "1" },
				credentials: "same-origin"
			});
			let body = null;
			try {
				body = JSON.parse(await response.text());
			} catch {
				body = null;
			}
			// 旧的 node 半边（还没热重载上）没有这个接口：照原路径装，dsh 自己会说不是插件。
			if (response.status === 404) return path;
			if (!response.ok || typeof body?.path !== "string") throw new UploadError(body?.error?.code ?? "", body?.error?.message ?? `HTTP ${response.status}`);
			return body.path;
		}
		/** 上传插件包被拒：带 node 半边的错误码，弹窗按它出中文。 */
		class UploadError extends Error {
			constructor(code, message) {
				super(message || code);
				this.code = code;
			}
		}
		/** 读包、上传出错时给人看的话。 */
		function readFailure(t, error) {
			const code = error instanceof UploadError ? error.code : "";
			if (code === "too_large") return t("install.tooLarge");
			if (code === "bad_name" || code === "not_gzip") return t("install.badName");
			if (code === "not_plugin") return t("install.notBundle");
			if (code === "bad_archive") return t("install.badArchive", { message: error.message.replace(/^Could not unpack the package:\s*/, "") });
			return t("install.failed", { message: error instanceof Error ? error.message : String(error) });
		}
		/** 同 node 半边的 PACKAGE_MAX_BYTES：超了先在这里拦下（服务器中途回 413 时浏览器多半只报网络错误）。 */
		const PACKAGE_MAX_BYTES = 200 * 1024 * 1024;
		async function uploadPackage(file) {
			if (file.size > PACKAGE_MAX_BYTES) throw new UploadError("too_large", "");
			const response = await fetch(`${API}plugin-package?name=${encodeURIComponent(file.name)}`, {
				method: "POST",
				headers: { accept: "application/json", "content-type": "application/octet-stream", "x-qiao-extensions": "1" },
				credentials: "same-origin",
				body: file
			});
			let body = null;
			try {
				body = JSON.parse(await response.text());
			} catch {
				body = null;
			}
			if (!response.ok || typeof body?.path !== "string") throw new UploadError(body?.error?.code ?? "", body?.error?.message ?? `HTTP ${response.status}`);
			return body.path;
		}
		/** 一次安装的失败说明：dsh 的错误码、pnpm 输出的最后几行。 */
		function installFailure(t, result) {
			const code = result?.error?.code;
			if (code === "not-bundle") return t("install.notBundle");
			if (code === "already-installed") return t("install.already");
			const output = String(result?.packageResult?.output ?? "").trim().split("\n").slice(-6).join("\n");
			return t("install.failed", { message: result?.error?.diagnostic || output || code || "unknown" });
		}
		/**
		 * 装一个本地插件：先读包（inspect）给人确认名字、版本，再装并启用。包要跑自带脚本时（pnpm 的 build 审批）列出来，
		 * 用户允许了才带上 approvedBuilds 再装一次。
		 * @param source - `{ path }`（绝对路径）或 `{ file }`（网页选的 .tgz，先上传）。
		 */
		function InstallDialog({ t, source, onClose, onView }) {
			const [step, setStep] = useState({ kind: "reading" });
			const alive = useRef(true);
			useEffect(() => {
				alive.current = true;
				(async () => {
					const path = source.path !== void 0 ? await folderRoot(source.path) : await uploadPackage(source.file);
					const info = await pluginRemote.inspect(path);
					if (!alive.current) return;
					if (info?.status === "refused") {
						setStep({ kind: "error", message: info.problem === "already-installed" ? t("install.already") : info.problem === "not-a-bundle" || info.problem === "not-a-package" ? t("install.notBundle") : t("install.failed", { message: info.reason || info.problem }) });
						return;
					}
					if (info?.bundle === false) {
						setStep({ kind: "error", message: t("install.notBundle") });
						return;
					}
					setStep({ kind: "confirm", path, name: info?.name ?? "", version: info?.version ?? "", description: info?.description ?? "" });
				})().catch((error) => {
					if (alive.current) setStep({ kind: "error", message: readFailure(t, error) });
				});
				return () => {
					alive.current = false;
				};
			}, [source]);
			const install = async (target, approvedBuilds) => {
				setStep({ ...target, kind: "installing" });
				try {
					const requestId = globalThis.crypto?.randomUUID?.() ?? `qex-${Date.now()}-${Math.random().toString(36).slice(2)}`;
					// 回复丢了（pnpm 跑得久时可能）不算失败：同 dsh 自己的页，按 requestId 等这次安装的真结果。
					const result = await pluginRemote.install(target.path, { enabled: true, requestId, ...approvedBuilds ? { approvedBuilds } : {} }).catch(() => pluginRemote.waitForInstall(requestId));
					if (result === null) throw new Error("unknown");
					pluginEvents.emit();
					if (!alive.current) return;
					const name = target.name || result?.target || "";
					if (result?.application === "applied" || result?.application === "overridden") setStep({ ...target, kind: "done", name, restart: false });
					else if (result?.application === "restart-required") setStep({ ...target, kind: "done", name, restart: true });
					else if (result?.application === "cancelled") onClose();
					else if (Array.isArray(result?.pendingBuilds) && result.pendingBuilds.length > 0 && approvedBuilds === void 0) setStep({ ...target, kind: "builds", builds: result.pendingBuilds });
					else setStep({ kind: "error", message: installFailure(t, result), log: result?.packageResult?.logPath ?? "" });
				} catch (error) {
					pluginEvents.emit();
					if (alive.current) setStep({ kind: "error", message: t("install.failed", { message: error instanceof Error ? error.message : String(error) }) });
				}
			};
			const label = step.name || step.path || "";
			const button = (text, onClick, variant = "secondary") => h(ui.Button, { key: text, size: "sm", variant, onClick }, text);
			let body;
			let actions = null;
			if (step.kind === "reading") body = h(Note, null, h("span", { className: "qex-actions" }, h(ui.Spinner, { label: t("install.reading") }), t("install.reading")));
			else if (step.kind === "confirm") {
				body = h(react.Fragment, null,
					h("div", { className: "qex-install-name" }, step.name || step.path),
					step.version ? h(Status, { meta: true, text: t("install.version", { version: step.version }) }) : null,
					step.description ? h(Status, { meta: true, text: step.description }) : null,
					h(Status, { meta: true, text: t("install.from", { path: step.path }) }),
					h(Note, { tone: "warn" }, t("install.ask")));
				actions = h("span", { className: "qex-actions" }, button(t("install.cancel"), onClose), button(t("install.go"), () => install(step), "primary"));
			} else if (step.kind === "installing") body = h(Note, null, h("span", { className: "qex-actions" }, h(ui.Spinner, { label: t("install.installing", { name: label }) }), t("install.installing", { name: label })));
			else if (step.kind === "builds") {
				body = h(Note, { tone: "warn" }, t("install.builds", { name: label, list: step.builds.join("、") }));
				actions = h("span", { className: "qex-actions" }, button(t("install.cancel"), onClose), button(t("install.allow"), () => install(step, step.builds), "primary"));
			} else if (step.kind === "done") {
				body = h(Note, { tone: "ok" }, t(step.restart ? "install.restart" : "install.done", { name: label }));
				actions = h("span", { className: "qex-actions" }, step.name ? button(t("install.view"), () => onView(step.name)) : null, button(t("install.close"), onClose, "primary"));
			} else {
				body = h(react.Fragment, null, h(Note, { tone: "danger" }, h("span", { className: "qex-pre" }, step.message)), step.log ? h(Status, { meta: true, text: t("install.log", { path: step.log }) }) : null);
				actions = button(t("install.close"), onClose);
			}
			return h(Dialog, { title: t("install.title"), onClose, actions }, body);
		}
		function PluginIcon({ src }) {
			return src ? h("img", { className: "qex-brand-img", src, alt: "", "aria-hidden": true }) : h(primitives.IconPluginPinwheelOutlineRegular, { size: 20 });
		}
		function PluginsSection({ t, reveal }) {
			const lib = usePlugins();
			const [source, setSource] = useState(null);
			const fromFolder = async () => {
				const path = await pickDirectory?.().catch(() => null);
				if (typeof path === "string" && path !== "") setSource({ path });
			};
			const fromPackage = async () => {
				const file = await pickPackageFile().catch(() => null);
				if (file) setSource({ file });
			};
			const add = lib.available ? h(ui.Dropdown, {
				placement: "end",
				items: [
					...pickDirectory ? [{ key: "folder", label: t("plugins.fromFolder"), icon: h(ui.Icons.Folder), onSelect: fromFolder }] : [],
					{ key: "package", label: t("plugins.fromPackage"), icon: h(primitives.IconPluginPinwheelOutlineRegular, { size: 16 }), onSelect: fromPackage },
					{ key: "market", label: t("plugins.market"), icon: h(ui.Icons.Search), onSelect: () => reveal({ kind: "list" }) }
				],
				trigger: h(ui.Button, { variant: "primary", size: "sm", icon: h(ui.Icons.Plus), iconRight: h(ui.Icons.ChevronDown) }, t("plugins.add"))
			}) : null;
			const rows = lib.rows ?? [];
			const manage = h(Card, {
				key: "manage",
				icon: h(primitives.IconPluginPinwheelOutlineRegular, { size: 20 }),
				title: t("plugins.title"),
				status: t("plugins.status"),
				meta: true,
				onOpen: () => reveal({ kind: "list" })
			});
			let extra = null;
			if (lib.available && lib.rows === null && lib.error === "") extra = h(Note, null, h("span", { className: "qex-actions" }, h(ui.Spinner, { label: t("plugins.loading") }), t("plugins.loading")));
			else if (lib.error !== "") extra = h(Note, { tone: "danger", action: h(ui.Button, { size: "sm", onClick: lib.reload }, t("plugins.retry")) }, t("plugins.readError", { message: lib.error }));
			else if (lib.notice !== "") extra = h(Note, { tone: "danger" }, t("plugins.toggleError", lib.notice));
			return h("section", { className: "qex-section" },
				h(SectionHead, { title: t("section.plugins"), action: add }),
				extra,
				h("div", { className: "qex-grid" },
					rows.map((row) => h(Card, {
						key: row.name,
						icon: h(PluginIcon, { src: row.icon }),
						brand: row.icon !== "",
						title: row.title,
						status: row.broken ? t("plugins.broken") : row.enabled ? row.description || row.name : t("plugins.off"),
						tone: row.broken ? "attention" : row.enabled ? "ok" : "idle",
						meta: !row.broken && row.enabled,
						search: `${row.name} ${row.description}`,
						control: h(ui.Switch, {
							size: "sm",
							checked: row.enabled,
							disabled: lib.busy !== "",
							"aria-label": `${t("plugins.switch")} ${row.title}`,
							onChange: (value) => lib.toggle(row, value === true)
						}),
						onOpen: () => reveal({ kind: "package", name: row.name })
					})),
					manage),
				source === null ? null : h(InstallDialog, {
					t,
					source,
					onClose: () => setSource(null),
					onView: (name) => {
						setSource(null);
						reveal({ kind: "package", name });
					}
				}));
		}
		//#endregion
		//#region 页面
		/**
		 * 连接、能力两个分区的条目来自 Qiao 其他插件，注册在本页声明的两个 list slot 上：
		 * `{ name, id, order, label }`（order 小于 0 的排在「外置浏览器」前面，如「内置浏览器」），组件收到 owner props `{ view: "card" | "page", Card, Dialog, Status, open }`。
		 * card：画总览上的卡片（可以是几张，如钉钉、飞书各一张），用传进来的 Card，细节用 Dialog 弹窗、状态行用 Status；
		 * page：画子页正文（条目调 `open()` 进入；页头的「‹ 扩展」与标题由本页画）。
		 */
		const SLOT_CONNECT = "qiao.extensions.connect";
		const SLOT_ABILITY = "qiao.extensions.ability";
		/**
		 * 「能力」里自成一块的条目（如技能，与 MCP 服务器同级）：组件收到 `{ view: "section", Card, Dialog, Status, SectionHead }`，
		 * 自己画整个 section（分区标题 + 卡片网格）。按 order 排在 MCP 服务器前面。
		 */
		const SLOT_SECTION = "qiao.extensions.section";
		function Shell({ searching = false, children }) {
			return h("div", { className: "qex-page", ...searching ? { "data-searching": "" } : {} }, h("div", { className: "qex-scroll" }, h("div", { className: "qex-content" }, children)));
		}
		/** 筛选那一行右边的搜索框（qiao-ui SearchInput）。Esc 清空。外面一层标成不拖窗口（immersive.go），点到框边上也不拖。 */
		function SearchBox({ value, onChange, placeholder }) {
			return h("div", { className: "qex-search", "data-window-drag-recall": "" }, h(ui.SearchInput, {
				value,
				placeholder,
				"aria-label": placeholder,
				onValueChange: onChange,
				onKeyDown: (event) => {
					if (event.key === "Escape" && value !== "") {
						event.preventDefault();
						onChange("");
					}
				}
			}));
		}
		/** 总览的大标题（qiao-ui HeroHeader，插图 ext，强调色跟主题主色，用户 12-02 定）；children 是下面筛选、搜索那一行。 */
		function Hero({ t, children }) {
			return h(ui.HeroHeader, {
				lead: t("hero.lead"),
				title: t("title"),
				tail: t("hero.tail"),
				icon: h(primitives.IconPluginPinwheelOutlineRegular, { size: 18 }),
				art: "ext"
			}, children);
		}
		function labelOf(label) {
			return typeof label === "function" ? label() : typeof label === "string" ? label : "";
		}
		/** 一个 list slot 的条目（id、标题、顺序），随注册变化重渲染。 */
		function useEntries(slots, name) {
			useSyncExternalStore((listener) => slots.subscribe(name, listener), () => slots.getVersion(name));
			return slots.entries(name).map((entry) => ({ id: entry.options.id ?? "", label: entry.options.label, order: entry.options.order ?? 0 })).sort((a, b) => a.order - b.order);
		}
		function SectionHead({ title, meta, action }) {
			return h("div", { className: "qex-section-head" }, h("h2", { className: "qex-section-title" }, title), meta ? h("span", { className: "qex-section-meta" }, meta) : null, action ? h("span", { className: "qex-section-action" }, action) : null);
		}
		function makeExtensionsPage(ctx, t, reveal) {
			return function ExtensionsPage({ renderSlot }) {
				const [open, setOpen] = useState(null);
				const connect = useEntries(ctx.slots, SLOT_CONNECT);
				const ability = useEntries(ctx.slots, SLOT_ABILITY);
				const sections = useEntries(ctx.slots, SLOT_SECTION);
				const back = () => setOpen(null);
				const [filter, setFilter] = useState("all");
				const query = useQuery();
				// 离开扩展页时把搜索清掉，下次打开是完整的一页。
				useEffect(() => () => searchStore.set(""), []);
				if (open !== null) return h(Shell, null, h("div", { className: "qex-head", "data-window-drag": true }, h(ui.PageHeader, { title: labelOf(open.label), onBack: back })), renderSlot(open.slot, { view: "page", Card, Dialog, Status, open: back }, { only: open.id }));
				const cards = (slot, entries) => entries.map((entry) => h(react.Fragment, { key: entry.id }, renderSlot(slot, {
					view: "card",
					Card,
					Dialog,
					Status,
					open: () => setOpen({ slot, id: entry.id, label: entry.label })
				}, { only: entry.id })));
				// 筛选：全部、连接（有连接条目时）、能力、能力里自成一块的（技能……，一块一个）、MCP、插件。
				const pills = [
					{ value: "all", label: t("filter.all") },
					{ value: "connect", label: t("section.connect") },
					{ value: "ability", label: t("section.ability") },
					...sections.map((entry) => ({ value: `section:${entry.id}`, label: labelOf(entry.label) || entry.id })),
					{ value: "mcp", label: t("filter.mcp") },
					{ value: "plugins", label: t("section.plugins") }
				];
				const current = pills.some((pill) => pill.value === filter) ? filter : "all";
				const show = (id) => current === "all" || current === id;
				const sectionNodes = sections.filter((entry) => show(`section:${entry.id}`)).map((entry) => h(react.Fragment, { key: entry.id }, renderSlot(SLOT_SECTION, { view: "section", Card, Dialog, Status, SectionHead }, { only: entry.id })));
				const abilityGrid = h("div", { className: "qex-grid" }, cards(SLOT_ABILITY, ability.filter((e) => e.order < 0)), h(BrowserCard, { t }), cards(SLOT_ABILITY, ability.filter((e) => e.order >= 0)), h(OfficeCard, { t }));
				// 「全部」时技能、MCP 仍嵌在「能力」这一节里（和原来一样）；单看某一类时各自成节。
				const abilityBlock = current === "all"
					? h("section", { className: "qex-section" }, h(SectionHead, { title: t("section.ability") }), abilityGrid, sectionNodes, h(CapabilitiesSection, { t }))
					: h(react.Fragment, null,
						current === "ability" ? h("section", { className: "qex-section" }, h(SectionHead, { title: t("section.ability") }), abilityGrid) : null,
						sectionNodes,
						current === "mcp" ? h(CapabilitiesSection, { t }) : null);
				return h(Shell, { searching: query.trim() !== "" },
					h("div", { className: "qex-top", "data-window-drag": true },
						h(Hero, { t }, h(ui.Tabs, { items: pills, value: current, onChange: setFilter }), h(SearchBox, { value: query, onChange: (next) => searchStore.set(next), placeholder: t("search") }))),
					// 连接：参考 dsh 0.3.0 的连接器页，一家一行（钉钉、飞书……经 slot，用 Row 画；腾讯文档、Notion、Linear 是预设的远程 MCP）。
					show("connect") ? h("section", { className: "qex-section" }, h(SectionHead, { title: t("section.connect"), meta: t("section.connect.meta") }), h(RowList, null, cards(SLOT_CONNECT, connect), h(PresetRows, { t }))) : null,
					abilityBlock,
					show("plugins") ? h(PluginsSection, { t, reveal }) : null,
					h(ui.Empty, { className: "qex-empty qex-noresult", icon: h(ui.Icons.Search), title: t("noResult", { query: query.trim() }) }));
			};
		}
		function makePanelIcon(t) {
			return function PanelIcon({ size }) {
				const on = useAttention();
				return h("span", { className: "qex-panel-icon", ...on ? { title: t("attention") } : {} }, h(primitives.IconPluginPinwheelOutlineRegular, { size }), on ? h(ui.Badge, { dot: true, tone: "warn" }) : null);
			};
		}
		//#endregion
		//#region 接管插件页
		/**
		 * dsh 的插件页是 ui-plugin-manager 在 `sidebar.panellist` 与 `main` 上的两条注册，id / key 都是 `plugins`。
		 * 这里用同一个 id / key、priority -1 注册（同一格里 priority 低的那条渲染），侧栏入口与主区都换成「扩展」；
		 * dsh 的条目还在，`pluginNavigation.openBundle` 之类的跳转仍落到这个面板。
		 *
		 * 「插件」用 dsh 原来的插件管理页（reveal）：先经它注册时带的导航 store（slot 条目的 `store`，`create()` 返回页面用的
		 * 同一个实例）切到「已安装」的列表，再暂时撤下本页在 `main` 上的注册，同一个面板就露出 dsh 的页面（命令执行、子智能体等
		 * 内置设置也在它的「内置插件配置」里）。
		 *
		 * 返回放在页头第一行，与本页子页同一位置（稿：「‹ 扩展」）。dsh 的页面没有可注册的页头位置，只能往它渲染出的
		 * `section[data-plugin-panel]` 最前面插一个自己的节点（不动 dsh 的节点，dsh 重渲染把它挤掉就再插回去），
		 * 并收掉紧跟它的 dsh 页头的顶部留白（只收这一个：「实验性插件」等子页的页头同样是 section 下的 header，
		 * 「‹ 扩展」不在时要留着自己的 28px）。「‹ 扩展」只在插件列表那一层显示；进到某个插件或设置的
		 * 详情时，dsh 自己的「插件」面包屑照常管返回。点「‹ 扩展」或离开这个面板都把本页注册回来。
		 * 依赖 dsh 的 `data-plugin-panel` 属性与页头结构，升级运行时要核对。
		 */
		const PANEL_ID = "plugins";
		/** 在 dsh 插件页最前面维持一个「‹ 扩展」。返回撤销函数。 */
		function mountCrumb(t, nav, onBack) {
			const host = document.createElement("div");
			host.className = "qex-crumb-host";
			// dsh 的页面不是本插件的 React 树：用 qiao-ui 的 DOM 版按钮（类名、属性和 React 的 Button 一致）。
			host.appendChild(ui.dom.button({ variant: "ghost", size: "sm", icon: "ChevronLeft", label: t("back"), onClick: onBack }));
			const place = () => {
				const page = document.querySelector("section[data-plugin-panel]");
				const visible = nav === void 0 || nav.getSnapshot().view.kind === "list";
				if (page === null || !visible) {
					if (host.isConnected) host.remove();
					return;
				}
				if (page.firstChild !== host) page.insertBefore(host, page.firstChild);
			};
			const observer = new MutationObserver(place);
			observer.observe(document.body, { childList: true, subtree: true });
			const stopNav = nav?.subscribe(place);
			place();
			return () => {
				observer.disconnect();
				stopNav?.();
				host.remove();
			};
		}
		/** Required services: locale, the UI slot registry, and the layout (active panel). */
		const inject = ["locale", "slots", "layout"];
		//#region 「更多」菜单只留「创建你的插件」
		/**
		 * dsh 的 entry-customization 在侧栏、会话视图栏、右侧栏首页各挂一个「更多」菜单，菜单里有「浏览更多插件」和
		 * 「创建你的插件」。前一项只在它看得到 `pluginNavigation` 服务时画；Qiao 的用户在扩展页找插件，这一项不要。
		 * `pluginNavigation` 还得留着（dsh 别处跳插件页靠它，落到本页），所以不动服务，而是在同一格（同 slot、同 id）
		 * 用 priority -1 注册一条覆盖它：组件就是 dsh 的那个，inject 也照用 dsh 的，只把 `hooks.pluginNavigation`
		 * 换成恒为 false 的 store。dsh 以后改菜单内容，这里照常跟着走。dsh 的条目没注册（行被关掉）时，这里什么也不注册。
		 */
		const ENTRY_MENU_ID = "entry-customization";
		const ENTRY_MENU_SLOTS = ["sidebar.panellist.actions", "conversation.session.header.views.actions", "sidebar.right.tab.guide.actions"];
		const NO_PLUGIN_NAVIGATION = {
			getSnapshot: () => false,
			subscribe: () => () => {}
		};
		/**
		 * 给 dsh 的一条「更多」菜单注册项做覆盖用的注册参数。
		 * @param slot - slot 名。
		 * @param stock - dsh 的那条注册（`ctx.slots.entries(slot)` 里的 StoredEntry）。
		 * @returns `ctx.slots.register` 的第一个参数。
		 */
		function entryMenuShadow(slot, stock) {
			return {
				name: slot,
				id: ENTRY_MENU_ID,
				priority: -1,
				...stock.locale === void 0 ? {} : { locale: stock.locale },
				inject: (...args) => {
					const base = stock.inject?.(...args) ?? {};
					return {
						...base,
						hooks: {
							...base.hooks,
							pluginNavigation: NO_PLUGIN_NAVIGATION
						}
					};
				}
			};
		}
		/**
		 * 盯着一个 slot：dsh 的「更多」菜单注册项出现（或换了一条）时，注册覆盖；它没了就撤下覆盖。
		 * @param slots - `ctx.slots`。
		 * @param slot - slot 名。
		 * @returns 停止盯并撤下覆盖。
		 */
		function shadowEntryMenu(slots, slot) {
			const mine = /* @__PURE__ */ new Set();
			let stock = null;
			let dispose = null;
			const sync = () => {
				const found = slots.entries(slot).find((entry) => entry.options?.id === ENTRY_MENU_ID && entry.options.priority !== -1 && !mine.has(entry.inject)) ?? null;
				if (found === stock) return;
				// 先记下新状态再撤旧覆盖：撤销会同步通知回来，再进 sync 时要看到已经一致的状态。
				const previous = dispose;
				dispose = null;
				mine.clear();
				stock = found;
				previous?.();
				if (found === null) return;
				const options = entryMenuShadow(slot, found);
				mine.add(options.inject);
				dispose = slots.register(options, found.component);
			};
			sync();
			const off = slots.subscribe(slot, sync);
			return () => {
				off();
				dispose?.();
				dispose = null;
				stock = null;
			};
		}
		//#endregion
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-extensions: dictionaries");
			installCss();
			const t = ctx.locale.bind(NS);
			// 侧栏小黄点：启动时先按这次启动的组件状态与一次浏览器检查点亮，不必等用户打开扩展页。
			const components = window.__QIAO_EXTENSIONS__;
			// Office：只有真没装好才亮；后台在装、已装好待启用都不亮。按启动时的状态先亮一次，再读现在的；
			// 还在装就隔 5 秒再看，装好了外壳会在空闲时重启 dsh（页面随之重新载入）。
			const officeLaunch = components?.office;
			const officeDot = (live) => {
				const state = officeState(t, live, "");
				reportAttention(t("office.title"), state.tone === "attention");
				watchOfficeActivity(state.kind === "installing" || state.kind === "pending");
				return state.kind;
			};
			officeDot(officeLaunch);
			if (officeLaunch?.ready !== true) {
				const check = () => readOfficeStatus().then((live) => {
					if (live !== null && officeDot(live) === "installing") setTimeout(check, 5000);
				});
				check();
			}
			ctx.effect(() => {
				const types = ["keydown", "pointerdown", "wheel"];
				for (const type of types) document.addEventListener(type, onUserInput, { capture: true, passive: true });
				return () => {
					for (const type of types) document.removeEventListener(type, onUserInput, { capture: true });
				};
			}, "qiao-extensions: activity for the Office restart");
			// 外置浏览器默认关着：关着、下载中都不亮；开着时只有真出了问题（browserCardState 的 attention）才亮。
			reportAttention(t("browser.title"), false);
			const launchBrowser = components?.browser;
			if (launchBrowser?.on === true || launchBrowser?.ready === true) api("GET", "browser").then((status) => {
				lastBrowserStatus = status;
				reportAttention(t("browser.title"), browserCardState(t, launchBrowser, status)?.tone === "attention");
			}, () => {});
			// 「添加 MCP 服务器」弹窗左下角的「让 Agent 添加」：uiWorkspace 不是必需服务，有才用（同 dsh-qiao-skills）。
			// 「插件」分区：dsh 的插件管理远程接口（列表、开关、安装），变了就通知分区重读。
			ctx.inject(["remote", "remote.pluginManager", "remoteAccess"], (scope) => {
				// 同 dsh 的插件页：有 pluginManager/listBundles 的权限才接（远程连接没这权限时分区只留「插件管理」）。
				scope.remoteAccess.whenAccess("pluginManager/listBundles", function* () {
					const manager = scope.remote.pluginManager;
					pluginRemote = {
						list: () => remoteValue(manager.listBundles({})),
						setEnabled: (name, enabled) => remoteValue(manager.setBundleEnabled(name, enabled)),
						inspect: (spec) => remoteValue(manager.inspect(spec)),
						install: (spec, options) => remoteValue(manager.installBundle(spec, options)),
						waitForInstall: (requestId) => remoteValue(manager.waitForInstall(requestId))
					};
					pluginEvents.emit();
					yield scope.remote.$on("plugin-manager/changed", () => pluginEvents.emit());
					yield () => {
						pluginRemote = null;
						pluginEvents.emit();
					};
				});
			});
			ctx.inject(["uiWorkspace"], (scope) => {
				scope.effect(() => {
					pickDirectory = () => globalThis.__DSH_DIRECTORY_PICKER__?.pick ? globalThis.__DSH_DIRECTORY_PICKER__.pick() : scope.uiWorkspace.pickDirectory();
					return () => {
						pickDirectory = null;
					};
				}, "qiao-extensions: directory picker");
				scope.effect(() => {
					startAgentSession = (prompt) => void (globalThis[Symbol.for("qiao.chat.prefill")] ?? ((workspaceId, prompt) => scope.uiWorkspace.startSession(workspaceId, { prompt })))(void 0, prompt);
					return () => {
						startAgentSession = null;
					};
				}, "qiao-extensions: start an agent session");
			});
			let ExtensionsPage;
			let disposeMain = null;
			let unmountCrumb = null;
			/** dsh 插件管理页的导航 store 实例（`{ actions, getSnapshot, subscribe }`），拿不到时 undefined。 */
			const managerNavigation = () => {
				const entry = ctx.slots.entries("main").find((e) => e.options.key === PANEL_ID && e.component !== ExtensionsPage);
				return entry?.store?.create?.();
			};
			const showExtensions = () => {
				unmountCrumb?.();
				unmountCrumb = null;
				if (disposeMain === null) disposeMain = registerMain();
			};
			const reveal = (view) => {
				const nav = managerNavigation();
				nav?.actions.setTab("installed");
				nav?.actions.setView(view);
				unmountCrumb?.();
				unmountCrumb = mountCrumb(t, nav, showExtensions);
				disposeMain?.();
				disposeMain = null;
			};
			ExtensionsPage = makeExtensionsPage(ctx, t, reveal);
			function registerMain() {
				return ctx.slots.inject("main", () => ctx.slots.register({
					name: "main",
					key: PANEL_ID,
					priority: -1,
					locale: NS,
					children: {
						[SLOT_CONNECT]: { kind: "list", scope: "root" },
						[SLOT_ABILITY]: { kind: "list", scope: "root" },
						[SLOT_SECTION]: { kind: "list", scope: "root" }
					}
				}, ExtensionsPage));
			}
			ctx.effect(() => {
				disposeMain = registerMain();
				// dsh 自己跳到某个插件（`pluginNavigation.openBundle`：Agent 的插件推荐卡片、@ 插件引用等）只改它的导航 store，
				// 本页盖在上面就停在「扩展」首页。看着那个 store：本页在显示时它切到列表以外的视图，就照 reveal 露出 dsh 的页面。
				// store 在 dsh 插件页注册后才有，所以每次切面板都补一次（openBundle 先 selectPanel 再 setView，赶得上）。
				let watched;
				let stopNav = null;
				// reveal 自己也会 setView，重入时跳过。
				let revealing = false;
				const watchNav = () => {
					const nav = managerNavigation();
					if (nav === void 0 || nav === watched) return;
					stopNav?.();
					watched = nav;
					stopNav = nav.subscribe(() => {
						const view = nav.getSnapshot().view;
						if (revealing || disposeMain === null || view?.kind === void 0 || view.kind === "list") return;
						revealing = true;
						try {
							reveal(view);
						} finally {
							revealing = false;
						}
					});
				};
				watchNav();
				const stop = ctx.layout.panelInfo.subscribe(() => {
					watchNav();
					if (ctx.layout.panelInfo.getSnapshot().activePanelId !== PANEL_ID) showExtensions();
				});
				return () => {
					stopNav?.();
					stop();
					unmountCrumb?.();
					disposeMain?.();
					unmountCrumb = null;
					disposeMain = null;
				};
			}, "qiao-extensions: page");
			ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
				name: "sidebar.panellist",
				id: PANEL_ID,
				order: 0,
				priority: -1,
				label: () => t("panel"),
				locale: NS
			}, makePanelIcon(t)));
			for (const slot of ENTRY_MENU_SLOTS) ctx.effect(() => shadowEntryMenu(ctx.slots, slot), `qiao-extensions: ${slot} without browse`);
			ctx.effect(closeEntryMenuOnBot, "qiao-extensions: close 更多 menu when entering Bot mode");
		}
		/**
		 * 切到 Bot 模式时关掉侧栏开着的「更多」菜单。Bot 模式只用 CSS 把侧栏面板列表藏起来（组件还挂着），菜单是
		 * portal 出去的，不关就会失去锚点、留在 Bot 页右下角。dsh 的菜单按钮点一下是开/关切换，程序 click 不经过
		 * pointerdown，不会被当成「点外面」再打开一次。
		 * @returns 停止监听。
		 */
		function closeEntryMenuOnBot() {
			const root = document.documentElement;
			const close = () => {
				if (root.dataset.qiaoMode !== "bot") return;
				for (const button of document.querySelectorAll("[class*='_panelList'] button[aria-haspopup='menu'][aria-expanded='true'],[class*='_moreAnchor'] button[aria-haspopup='menu'][aria-expanded='true']")) button.click();
			};
			const observer = new MutationObserver(close);
			observer.observe(root, { attributes: true, attributeFilter: ["data-qiao-mode"] });
			return () => observer.disconnect();
		}
		exports.apply = apply;
		exports.shadowEntryMenu = shadowEntryMenu;
		exports.inject = inject;
		exports.Card = Card;
		exports.Dialog = Dialog;
		exports.Status = Status;
		exports.browserState = browserState;
		exports.browserCardState = browserCardState;
		exports.builtinBrowser = builtinBrowser;
		exports.officeState = officeState;
		exports.officeAction = officeAction;
		exports.capabilityRows = capabilityRows;
		exports.pluginRows = pluginRows;
		exports.otherMcpRows = otherMcpRows;
		exports.otherStatus = otherStatus;
		exports.setCapabilityOff = setCapabilityOff;
		exports.setQiaoOff = setQiaoOff;
		exports.capabilityStatus = capabilityStatus;
		exports.capabilityPollDelay = capabilityPollDelay;
		exports.approveCapability = approveCapability;
		exports.deleteCapability = deleteCapability;
		exports.setCapabilityScope = setCapabilityScope;
		exports.splitArgs = splitArgs;
		exports.mcpDraft = mcpDraft;
		exports.mcpFormPayload = mcpFormPayload;
		exports.formFromItem = formFromItem;
		exports.secretName = secretName;
		exports.signIn = signIn;
		exports.probeText = probeText;
		exports.addCapability = addCapability;
		return module.exports;
	}
});
