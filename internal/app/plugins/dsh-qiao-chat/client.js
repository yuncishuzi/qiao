window.__ModuleLoader__.load({
	id: "dsh-qiao-chat",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		/*
		 * Qiao 的 Agent 模式对话页。方案：knowledge-base docs/superpowers/specs/2026-12-02-qiao-agent-chat-design.md。
		 * 路线 A「留宿主、换外观」：dsh 的 ChatView / InputBar 照旧当宿主（滚动、分页、编辑器、所有子 slot 都在），
		 * 这里只在原 slot 里用更低的 priority / 同 key / 通配层顶替，加上只认 data-* 属性的版式 CSS。
		 *
		 *  - 审批卡、提问卡（conversation.composer chain，priority -2），回答只走 dsh 的 PendingApproval / PendingQuestion。
		 *  - 出错卡（conversation.input.dock）和消息流里那一行淡字（turn-error / turn-max-tokens 节点）。
		 *  - 消息列表：常用工具的活动行（tool.call.toolview 按工具名）、用户气泡（user / steering 节点，正文仍是
		 *    conversation.chat.user.content 工厂）、思考展开体（reasoning.body priority 50）、代码块（markdown.fence 通配层）；
		 *    dsh 的分组组头、回合末尾「已完成，用时 N 秒」只改文案和样式。
		 *
		 * 2026-12-02 用户决定不要「新版对话界面（预览）」开关，直接替换：全部注册在 apply 时挂上（写在 ctx.effect 里，
		 * 插件卸载时一起释放；插件被重新 apply 时会重新注册，P0 ①）。
		 */
		const react = require("react");
		const ui = require("dsh-qiao-ui");
		/** dsh 的界面基础件：代码块正文（shiki 高亮、diff 着色）借它画。拿不到时退回纯文字。 */
		let primitives = null;
		try {
			primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		} catch {
			primitives = null;
		}
		const h = react.createElement;
		const { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } = react;
		const I = ui.Icons;

		//#region 文案
		const NS = "qiaoChat";
		const DICTS = {
			zh: {
				// 审批卡
				"approval.title": "等你确认",
				"approval.escalation": "Qiao 想用 {toolName} 做一件需要你同意的事",
				"approval.reject": "拒绝",
				"approval.allowOnce": "允许一次",
				// 提问卡
				"question.recommended": "推荐",
				// 电脑操作等带 intent approval 的提问：dsh 只给「允许」的译文，其余几项按动作配字
				"question.allowSession": "本会话允许",
				"question.deny": "不允许",
				"question.alwaysAllow": "一直允许",
				"question.alwaysDeny": "一直不允许",
				"question.custom": "其他答案…",
				"question.skip": "跳过",
				"question.next": "下一题",
				"question.submit": "提交",
				"question.submitting": "正在提交…",
				"question.prev": "上一题",
				"question.nextNav": "下一题",
				"question.minimize": "收起",
				"question.maximize": "展开",
				"question.close": "先收起，可以从对话里再打开",
				"question.cancel": "不回答这组问题",
				"question.takeTime": "慢慢回答",
				"question.countdown": "{seconds} 秒后自己接着做",
				"question.paused": "已暂停 · 还剩 {seconds} 秒",
				"question.held": "会一直等你回答",
				"question.continued": "已经接着做了，还可以回答",
				"question.unanswered": "选一个，或者写下你的答案。",
				"question.incomplete": "这道题还没答。",
				"question.unavailable": "现在还交不了，稍等一下再试。",
				"question.resubmit": "回答没送到，请再提交一次。",
				"question.sentNotClosed": "回答已发出。",
				"question.failed": "没交上，请再试一次。",
				// 出错卡
				"error.service.title": "服务暂时出错",
				"error.network.title": "网络连不上",
				"error.quota.title": "额度用完了",
				"error.model.title": "模型暂时不可用",
				"error.imageModel.title": "这个模型看不了图片",
				"error.cut.title": "回复太长被截断了",
				"error.stopped.title": "这一轮被中断了",
				"error.stop.title": "已停止",
				"error.service.retry": "点输入框右边的「继续生成」重试。",
				"error.service.again": "稍等一下，点输入框右边的「继续」再试。",
				"error.network.retry": "检查网络后，点输入框右边的「继续生成」重试。",
				"error.network.again": "检查网络后，点输入框右边的「继续」再试。",
				"error.quota.again": "到模型服务商那边充值后再发一次，或者换个模型。",
				"error.model.again": "换个模型再发一次。",
				"error.imageModel.again": "这个对话里有图片，换个能看图的模型再发一次。",
				"error.cut.again": "点输入框右边的「继续」，让它接着写。",
				"error.stopped.again": "点输入框右边的「继续」，让它接着做。",
				"error.stop.again": "要接着做，点输入框右边的「继续」。",
				"error.continue": "继续",
				"error.continueText": "继续",
				"error.continueFailed": "没发出去：{message}",
				"error.topup": "去充值",
				"error.switchModel": "换模型",
				"error.details": "详细信息",
				"error.close": "关闭",
				"error.row": "这一轮没完成",
				"error.rowCut": "回复到这里被截断了",
				// 活动行（工具调用）：一个动词 + 文件名 / 搜索词小框（{file} {query} {url}），或灰字（{where} {task}），由界面填。
				"tool.read.running": "读取文件 {file}",
				"tool.read.done": "读取文件 {file}",
				"tool.read.error": "读取文件 {file}",
				"tool.image.running": "查看图片 {file}",
				"tool.image.done": "查看图片 {file}",
				"tool.image.error": "查看图片 {file}",
				"tool.grep.running": "搜索代码 {query}{where}",
				"tool.grep.done": "搜索代码 {query}{where}",
				"tool.grep.error": "搜索代码 {query}{where}",
				"tool.glob.running": "查找文件 {query}{where}",
				"tool.glob.done": "查找文件 {query}{where}",
				"tool.glob.error": "查找文件 {query}{where}",
				"tool.edit.running": "编辑文件 {file}",
				"tool.edit.done": "编辑文件 {file}",
				"tool.edit.error": "编辑文件 {file}",
				"tool.write.running": "写入文件 {file}",
				"tool.write.done": "写入文件 {file}",
				"tool.write.created": "创建文件 {file}",
				"tool.write.error": "写入文件 {file}",
				"tool.patch.running": "修改文件 {file}",
				"tool.patch.done": "修改文件 {file}",
				"tool.patch.error": "修改文件 {file}",
				"tool.shell.running": "终端命令 运行中",
				"tool.shell.done": "终端命令 已运行",
				"tool.shell.error": "终端命令",
				"tool.lang": "zh",
				"tool.named": "{title} {task}",
				"tool.webSearch.running": "搜索网页 {query}",
				"tool.webSearch.done": "搜索网页 {query}",
				"tool.webSearch.error": "搜索网页 {query}",
				"tool.webFetch.running": "打开网页 {url}",
				"tool.webFetch.done": "打开网页 {url}",
				"tool.webFetch.error": "打开网页 {url}",
				"tool.subagent.running": "子任务 {task}",
				"tool.subagent.done": "子任务 {task}",
				"tool.subagent.error": "子任务 {task}",
				"tool.where.project": "项目",
				"tool.files": "{count} 个文件",
				"tool.matches": "{count} 处",
				"tool.results": "{count} 个结果",
				"tool.seconds": "{seconds} 秒",
				"tool.lines": "第 {from}–{to} 行，共 {total} 行",
				"tool.more": "还有 {count} 条没列出",
				"tool.expand": "展开详情",
				"tool.collapse": "收起详情",
				"tool.inspect": "查看过程",
				"tool.noOutput": "没有输出",
				"tool.terminal": "终端",
				// 出错的人话（原始报错放展开里）
				"why.notFound": "没找到这个文件",
				"why.editMissing": "要改的那段内容没找到，文件可能已经变了",
				"why.editAmbiguous": "要改的内容出现了不止一处",
				"why.stale": "文件读过之后又变了，需要重新读",
				"why.exists": "文件已经存在",
				"why.permission": "没有权限访问这里",
				"why.tooLarge": "文件太大了",
				"why.notText": "这不是文本文件",
				"why.notFile": "这是文件夹，不是文件",
				"why.imageModel": "当前模型看不了图片，换个能看图的模型",
				"why.imageFormat": "这种图片看不了",
				"why.pattern": "搜索条件写得不对",
				"why.timeout": "太久没完成，已经停了",
				"why.denied": "你没有同意这一步",
				"why.web": "网页打不开",
				"why.exit": "没跑成功（退出码 {code}）",
				"why.signal": "被中途停掉了",
				"why.stopped": "已停止",
				"why.generic": "没做成",
				// 用户消息
				"user.copy": "复制",
				"user.expand": "展开全部",
				"user.collapse": "收起",
				// 代码块
				"code.label": "代码",
				// dsh 分组组头（chat 命名空间）的改写，见 CHAT_TEXT；次数和秒数由 watchGroups 写上去
				"group.running": "正在执行中",
				"group.toolCount": "执行工具 {count} 次",
				"group.elapsed": "{label} · {time}",
				"group.detail": "{label} · {detail}",
				"time.seconds": "{s}秒",
				"time.minutes": "{m}分{s}秒",
				"group.questions": "等你回答",
				"group.done.thinking": "已思考",
				"group.done.readImage": "已查看图像",
				"group.done.edit": "已编辑文件",
				"group.done.commands": "已运行命令",
				"group.done.code": "已运行代码",
				"group.done.webFetch": "已打开网页",
				"group.done.subagents": "已交给子任务",
				"group.done.questions": "已问过你",
				"group.done.tools": "已使用工具",
				// 思考行（dsh 的 ReasoningRow）的标题
				"think.done": "已思考",
				"think.running": "思考中"
			},
			en: {
				"approval.title": "Waiting for you",
				"approval.escalation": "Qiao wants to use {toolName} for something that needs your OK",
				"approval.reject": "Reject",
				"approval.allowOnce": "Allow once",
				"question.recommended": "Recommended",
				"question.allowSession": "Allow for this session",
				"question.deny": "Deny",
				"question.alwaysAllow": "Always allow",
				"question.alwaysDeny": "Always deny",
				"question.custom": "Another answer…",
				"question.skip": "Skip",
				"question.next": "Next",
				"question.submit": "Submit",
				"question.submitting": "Submitting…",
				"question.prev": "Previous question",
				"question.nextNav": "Next question",
				"question.minimize": "Collapse",
				"question.maximize": "Expand",
				"question.close": "Put away for now; reopen it from the conversation",
				"question.cancel": "Don't answer these questions",
				"question.takeTime": "Take your time",
				"question.countdown": "Carries on in {seconds}s",
				"question.paused": "Paused · {seconds}s left",
				"question.held": "Waiting until you answer",
				"question.continued": "Work carried on; you can still answer",
				"question.unanswered": "Pick one, or write your own answer.",
				"question.incomplete": "This question isn't answered yet.",
				"question.unavailable": "Can't submit yet. Try again in a moment.",
				"question.resubmit": "The answer didn't arrive. Please submit it again.",
				"question.sentNotClosed": "Answer sent.",
				"question.failed": "Couldn't submit. Please try again.",
				"error.service.title": "The service ran into a problem",
				"error.network.title": "Can't reach the network",
				"error.quota.title": "You're out of credits",
				"error.model.title": "This model isn't available right now",
				"error.imageModel.title": "This model can't see images",
				"error.cut.title": "The reply was too long and got cut off",
				"error.stopped.title": "This turn was interrupted",
				"error.stop.title": "Stopped",
				"error.service.retry": "Click Continue to retry.",
				"error.service.again": "Wait a moment, then click Continue to retry.",
				"error.network.retry": "Check your connection, then click Continue.",
				"error.network.again": "Check your connection, then click Continue.",
				"error.quota.again": "Top up with your model provider and send it again, or switch models.",
				"error.model.again": "Switch to another model and send it again.",
				"error.imageModel.again": "This chat has images. Switch to a model that can see them and send it again.",
				"error.cut.again": "Click Continue to keep writing.",
				"error.stopped.again": "Click Continue to carry on.",
				"error.stop.again": "Click Continue to carry on.",
				"error.continue": "Continue",
				"error.continueText": "Continue",
				"error.continueFailed": "Couldn't send: {message}",
				"error.topup": "Top up",
				"error.switchModel": "Switch model",
				"error.details": "Details",
				"error.close": "Close",
				"error.row": "This turn didn't finish",
				"error.rowCut": "The reply was cut off here",
				"tool.read.running": "Read file {file}",
				"tool.read.done": "Read file {file}",
				"tool.read.error": "Read file {file}",
				"tool.image.running": "View image {file}",
				"tool.image.done": "View image {file}",
				"tool.image.error": "View image {file}",
				"tool.grep.running": "Search code {query}{where}",
				"tool.grep.done": "Search code {query}{where}",
				"tool.grep.error": "Search code {query}{where}",
				"tool.glob.running": "Find files {query}{where}",
				"tool.glob.done": "Find files {query}{where}",
				"tool.glob.error": "Find files {query}{where}",
				"tool.edit.running": "Edit file {file}",
				"tool.edit.done": "Edit file {file}",
				"tool.edit.error": "Edit file {file}",
				"tool.write.running": "Write file {file}",
				"tool.write.done": "Write file {file}",
				"tool.write.created": "Create file {file}",
				"tool.write.error": "Write file {file}",
				"tool.patch.running": "Change files {file}",
				"tool.patch.done": "Change files {file}",
				"tool.patch.error": "Change files {file}",
				"tool.shell.running": "Terminal command running",
				"tool.shell.done": "Terminal command ran",
				"tool.shell.error": "Terminal command",
				"tool.lang": "en",
				"tool.named": "{title} {task}",
				"tool.webSearch.running": "Search the web {query}",
				"tool.webSearch.done": "Search the web {query}",
				"tool.webSearch.error": "Search the web {query}",
				"tool.webFetch.running": "Open page {url}",
				"tool.webFetch.done": "Open page {url}",
				"tool.webFetch.error": "Open page {url}",
				"tool.subagent.running": "Subtask {task}",
				"tool.subagent.done": "Subtask {task}",
				"tool.subagent.error": "Subtask {task}",
				"tool.where.project": "the project",
				"tool.files": "{count} files",
				"tool.matches": "{count} matches",
				"tool.results": "{count} results",
				"tool.seconds": "{seconds}s",
				"tool.lines": "Lines {from}–{to} of {total}",
				"tool.more": "{count} more not shown",
				"tool.expand": "Show details",
				"tool.collapse": "Hide details",
				"tool.inspect": "See the steps",
				"tool.noOutput": "No output",
				"tool.terminal": "Terminal",
				"why.notFound": "The file wasn't found",
				"why.editMissing": "The text to change wasn't found; the file may have changed",
				"why.editAmbiguous": "The text to change appears more than once",
				"why.stale": "The file changed after it was read and needs reading again",
				"why.exists": "The file already exists",
				"why.permission": "No permission to access this",
				"why.tooLarge": "The file is too large",
				"why.notText": "This isn't a text file",
				"why.notFile": "This is a folder, not a file",
				"why.imageModel": "This model can't look at images; switch to one that can",
				"why.imageFormat": "This image can't be opened",
				"why.pattern": "The search pattern isn't valid",
				"why.timeout": "Took too long and was stopped",
				"why.denied": "You didn't allow this step",
				"why.web": "The page couldn't be opened",
				"why.exit": "Didn't succeed (exit code {code})",
				"why.signal": "Stopped partway",
				"why.stopped": "Stopped",
				"why.generic": "Didn't work",
				"user.copy": "Copy",
				"user.expand": "Show all",
				"user.collapse": "Show less",
				"code.label": "Code",
				"group.running": "Working",
				"group.toolCount": "Used tools {count} times",
				"group.elapsed": "{label} · {time}",
				"group.detail": "{label} · {detail}",
				"time.seconds": "{s}s",
				"time.minutes": "{m}m {s}s",
				"group.questions": "Waiting for your answer",
				"group.done.thinking": "Thought it over",
				"group.done.readImage": "Viewed images",
				"group.done.edit": "Edited files",
				"group.done.commands": "Ran commands",
				"group.done.code": "Ran code",
				"group.done.webFetch": "Opened web pages",
				"group.done.subagents": "Handed off to subtasks",
				"group.done.questions": "Asked you",
				"group.done.tools": "Used tools",
				"think.done": "Thought",
				"think.running": "Thinking"
			}
		};
		//#endregion

		//#region 审批卡
		/**
		 * 和 dsh-client-ui-chat 的 ApprovalCommand 同一个取法：按 callId 找已派发（phase start）的工具调用，
		 * shell 取 `command`，terminal_send 取 `text`。
		 */
		function commandOf(call) {
			if (call === undefined || call === null || typeof call.argsRaw !== "string") return void 0;
			try {
				const args = JSON.parse(call.argsRaw);
				const command = call.name === "terminal_send" ? args?.text : args?.command;
				return typeof command === "string" && command.length > 0 ? command : void 0;
			} catch {
				return void 0;
			}
		}
		function commandFor(snapshot, callId) {
			if (callId === void 0 || snapshot?.nodes === undefined) return void 0;
			for (const node of snapshot.nodes.values()) {
				const root = node?.kind === "tool-call" ? node.data?.root : void 0;
				if (root !== void 0 && root.callId === callId && !("kind" in root) && root.phase === "start") return commandOf(root);
			}
			return void 0;
		}
		/** chain 的 select：只接 dsh 审批包的工具审批（answer 在原型上，鸭子类型判断）。 */
		const selectApproval = ({ pendingInteraction: p }) => p?.kind === "approval" && typeof p.answer === "function" ? p : null;

		/** 一次回答：同一张卡只发一次；发失败且还能回答时恢复按钮（同 dsh ApprovalCard）。 */
		function useOnce(canAnswer) {
			const [answered, setAnswered] = useState(false);
			const waiting = useRef(false);
			const alive = useRef(true);
			useEffect(() => () => {
				alive.current = false;
			}, []);
			const run = (send) => {
				if (waiting.current || !canAnswer()) return;
				waiting.current = true;
				setAnswered(true);
				Promise.resolve().then(send).catch(() => {
					if (!alive.current || !canAnswer()) return;
					waiting.current = false;
					setAnswered(false);
				});
			};
			return [answered, run];
		}

		/**
		 * 回答问题卡 / 审批卡之后接着跟住流式输出（用户 12-03：回答后不会自动跟踪）。dsh 只在用户自己发消息时回到底部
		 * （use-chat-scroll 的 ownInput → followTail），回答卡片不算；这时列表要是已经不在贴底跟随（没有
		 * data-chat-following-tail），就按 dsh 自己的「回到底部」按钮（returnToBottom → followTail），和发消息一样。
		 * dsh 是卡片换回输入框、列表高度变了之后才判成「不在底部」、亮出回到底部按钮的，比回答晚好几帧（用户 12-03：
		 * 回答后还是出了回到底部按钮）：所以回答后 RESUME_MS 内每帧看一次，没在跟随、按钮在就按；按过之后等
		 * RESUME_GAP_MS 再看（dsh 的回到底部有一段动画）。
		 */
		const RESUME_MS = 1500;
		const RESUME_GAP_MS = 300;
		function resumeFollow(env = globalThis) {
			const doc = env.document;
			const raf = env.requestAnimationFrame?.bind(env);
			if (!doc || typeof raf !== "function") return;
			const now = () => env.performance?.now?.() ?? Date.now();
			const until = now() + RESUME_MS;
			let wait = 0;
			const look = () => {
				const at = now();
				if (at >= wait && doc.querySelector("[data-conversation-scroll] [data-chat-following-tail]") === null) {
					const button = doc.querySelector(`${TO_BOTTOM_SLOT}>button`);
					if (button) {
						button.click();
						wait = at + RESUME_GAP_MS;
					}
				}
				if (at < until) raf(look);
			};
			raf(look);
		}
		function createApprovalCard({ t, resolveText }) {
			function ApprovalFlow({ matched, useChat }) {
				const approval = matched;
				const [answered, answer] = useOnce(() => approval.answerable);
				const command = typeof useChat === "function" ? useChat((s) => commandFor(s, approval.callId)) : void 0;
				const reason = approval.displayReason === void 0 ? approval.reason : resolveText(approval.displayReason);
				const title = reason ?? t("approval.escalation", { toolName: approval.toolName });
				const root = useRef(null);
				const composing = useRef(false);
				// 接管时输入框整个被换掉：焦点放到卡上，Enter / Esc 立刻能用（dsh 的卡要先点一下）。
				useEffect(() => {
					root.current?.focus({ preventScroll: true });
				}, []);
				const allow = () => {
					answer(() => approval.answer("allowed-once"));
					resumeFollow();
				};
				const reject = () => {
					answer(() => approval.answer("rejected"));
					resumeFollow();
				};
				const onKeyDown = (event) => {
					if (event.defaultPrevented || (event.key !== "Enter" && event.key !== "Escape")) return;
					const target = event.target;
					if (target?.closest?.("input, textarea, select, [contenteditable='true'], [contenteditable='']")) return;
					if (event.key === "Enter" && target?.closest?.("button, a[href], [role='button']") && target !== root.current) return;
					if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
					event.preventDefault();
					event.stopPropagation();
					if (event.repeat || composing.current || event.nativeEvent?.isComposing || event.keyCode === 229) return;
					if (event.key === "Enter") allow();
					else reject();
				};
				return h("div", {
					ref: root,
					className: "qch-seat",
					"data-qiao-chat": "approval",
					"data-approval-key": approval.key,
					tabIndex: -1,
					"aria-busy": answered || void 0,
					onKeyDown,
					onCompositionStartCapture: () => {
						composing.current = true;
					},
					onCompositionEndCapture: () => {
						composing.current = false;
					}
				}, h(ui.Card, {
					className: "qch-card",
					elevated: true,
					icon: h("span", { className: "qch-ic", "data-tone": "warn" }, h(I.Shield)),
					title: t("approval.title"),
					footer: h("div", { className: "qch-foot" },
						h("span", { className: "qch-sp" }),
						h(ui.Button, { size: "sm", disabled: answered, onClick: reject }, t("approval.reject")),
						h(ui.Button, { size: "sm", variant: "primary", disabled: answered, onClick: allow }, t("approval.allowOnce")))
				}, h("div", { className: "qch-approval-body", role: "group", "aria-label": title },
					h("p", { className: "qch-reason" }, title),
					command === void 0 ? null : h(ui.CodeBlock, { code: command, wrap: true, maxHeight: 160 }))));
			}
			// 每个请求一张新卡（同 dsh：requestKey 变了就重置回答状态）。
			return function QiaoApprovalCard(props) {
				return h(ApprovalFlow, { key: props.matched.key, ...props });
			};
		}
		//#endregion

		//#region 提问卡
		/** 只接普通提问；计划评审（plan-review）和只读回看卡（review）留给 dsh。 */
		const selectQuestion = ({ pendingInteraction: p }) => p?.kind === "question" && p.review === void 0 && typeof p.answer === "function" && typeof p.getSnapshot === "function" ? p : null;

		/** 「xxx（推荐）」的后缀只用来显示，提交时仍是原 label（同 dsh parseRecommendedLabel）。 */
		function parseRecommended(label) {
			const suffix = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i;
			return suffix.test(label) ? { label: label.replace(suffix, ""), recommended: true } : { label, recommended: false };
		}
		/** dsh 的默认选中：多选时所有带「推荐」的，单选时第一项带「推荐」时选它。 */
		function recommendedOptions(question) {
			const labels = (question.options ?? []).map((option) => option.label);
			const candidates = question.multiSelect === true ? labels : labels.slice(0, 1);
			return candidates.filter((label) => parseRecommended(label).recommended);
		}
		/**
		 * 带 intent approval 的提问（dsh-cua 的「允许电脑操作…吗」）：dsh 的 question / detail / 选项 label 是英文兜底，
		 * 译文在 intent.display 里。这里给出要显示的标题、说明和每个选项的显示文字（提交仍用原 label）。不是这种提问回 null。
		 */
		function approvalText(question, t, resolveText) {
			const intent = question?.intent;
			if (intent?.kind !== "approval" || typeof intent.approve !== "string" || typeof intent.reject !== "string") return null;
			const display = intent.display ?? {};
			const resolve = (text) => {
				if (text === void 0 || text === null) return void 0;
				const value = typeof text === "string" ? text : resolveText(text);
				return typeof value === "string" && value.trim() !== "" ? value : void 0;
			};
			const labels = new Map([
				[intent.approve, resolve(display.approve) ?? t("question.allowSession")],
				[intent.reject, t("question.deny")]
			]);
			if (typeof intent.remember?.approve === "string") labels.set(intent.remember.approve, t("question.alwaysAllow"));
			if (typeof intent.remember?.reject === "string") labels.set(intent.remember.reject, t("question.alwaysDeny"));
			return {
				title: resolve(display.question) ?? question.question,
				detail: resolve(display.detail) ?? question.detail,
				label: (label) => labels.get(label) ?? label
			};
		}
		const answered = (draft) => draft.selected.length > 0 || draft.custom.trim() !== "";
		const completed = (draft) => answered(draft) || draft.skipped;
		/**
		 * 整组回答，形状和 dsh QuestionComposer 的 submitDrafts 一字不差（dsh-qiao-guard 认这个形状）：
		 * 跳过的 `selected: []`；写了自定义答案的单选题 `selected: []` + `custom`，多选题保留勾选 + `custom`。
		 */
		function answerOf(questions, drafts) {
			return {
				answers: questions.map((item, index) => {
					const value = drafts[index];
					if (value.skipped) return { id: item.id, selected: [] };
					const custom = value.custom.trim();
					return {
						id: item.id,
						selected: custom === "" || item.multiSelect === true ? value.selected : [],
						...(custom === "" ? {} : { custom })
					};
				})
			};
		}
		/** 选一项后的草稿：多选切换；单选只留这一项、清掉自定义。 */
		function chooseDraft(question, draft, label) {
			if (question.multiSelect === true) {
				const selected = draft.selected.includes(label) ? draft.selected.filter((item) => item !== label) : [...draft.selected, label];
				return { ...draft, selected, skipped: false };
			}
			return { selected: [label], custom: "", skipped: false };
		}
		/** 草稿按卡（pending.key）存在这里：卡被重新挂上（切会话再回来）时还在；卡关掉就删。 */
		const questionDrafts = new Map();
		const REMOVED = { state: "open", waitState: "counting", countdown: void 0, channel: "none", closed: true };
		const isComposingKey = (event) => event.nativeEvent?.isComposing || event.keyCode === 229;

		function createQuestionCard({ t, resolveText = (text) => text?.en }) {
			function QuestionFlow({ pending }) {
				const questions = pending.questions;
				const initial = useMemo(() => ({ index: 0, wait: void 0, drafts: questions.map((item) => ({ selected: recommendedOptions(item), custom: "", skipped: false })) }), [questions]);
				const [progress, setProgressState] = useState(() => questionDrafts.get(pending.key) ?? initial);
				const setProgress = (next) => {
					questionDrafts.set(pending.key, next);
					setProgressState(next);
				};
				const card = useSyncExternalStore(pending.subscribe, () => pending.getSnapshot() ?? REMOVED);
				const [busy, setBusy] = useState(false);
				const [feedback, setFeedback] = useState(null);
				const [minimized, setMinimized] = useState(false);
				const wait = useRef(progress.wait);
				const sentVia = useRef(null);
				const surface = useRef(null);
				const { index, drafts } = progress;
				const question = questions[index];
				const draft = drafts[index];
				const canSubmit = card.channel !== "none";
				const last = index === questions.length - 1;

				useEffect(() => {
					if (wait.current === "waiting") pending.takeTime();
					if (wait.current === "editing") pending.engage();
				}, [pending]);
				useEffect(() => {
					if (card.closed) questionDrafts.delete(pending.key);
				}, [card.closed]);
				// 走 waterfall 发出后工作先接着做了（continued）：回答没送到，按钮恢复，提示再交一次（同 dsh）。
				useEffect(() => {
					if (sentVia.current !== "waterfall" || card.state !== "continued") return;
					sentVia.current = null;
					setBusy(false);
					setFeedback("question.resubmit");
				}, [card.state]);
				// 窗口失焦 / 切走时倒计时接着走，回来且焦点在卡里时再停（同 dsh）。
				useEffect(() => {
					const release = () => pending.releaseFocus();
					const refocus = () => {
						if (wait.current === "editing") return pending.engage();
						if (surface.current?.contains(document.activeElement)) pending.holdFocus();
					};
					const visibility = () => document.hidden ? release() : refocus();
					window.addEventListener("blur", release);
					window.addEventListener("focus", refocus);
					document.addEventListener("visibilitychange", visibility);
					return () => {
						release();
						window.removeEventListener("blur", release);
						window.removeEventListener("focus", refocus);
						document.removeEventListener("visibilitychange", visibility);
					};
				}, [pending]);

				const engage = () => {
					if (wait.current !== void 0) return;
					wait.current = "editing";
					pending.engage();
				};
				const replace = (nextIndex, nextDrafts) => setProgress({ index: nextIndex, drafts: nextDrafts, wait: wait.current });
				const update = (fn, nextIndex = index) => {
					engage();
					replace(nextIndex, drafts.map((item, i) => i === index ? fn(item) : item));
					setFeedback(null);
				};
				const submit = (values) => {
					const missing = values.findIndex((item) => !completed(item));
					if (missing >= 0) {
						replace(missing, values);
						return setFeedback("question.incomplete");
					}
					if (!canSubmit) return setFeedback("question.unavailable");
					setBusy(true);
					setFeedback(null);
					const channel = pending.getSnapshot().channel;
					sentVia.current = channel === "waterfall" ? "waterfall" : null;
					pending.answer(answerOf(questions, values)).then(() => {
						resumeFollow();
						if (channel !== "rpc") return;
						sentVia.current = null;
						setBusy(false);
						void pending.dismiss().catch(() => setFeedback("question.sentNotClosed"));
					}, () => {
						sentVia.current = null;
						setBusy(false);
						setFeedback("question.failed");
					});
				};
				const next = () => {
					if (!answered(draft)) return setFeedback("question.unanswered");
					if (!last) {
						replace(index + 1, drafts);
						return setFeedback(null);
					}
					submit(drafts);
				};
				const skip = () => {
					engage();
					const nextDrafts = drafts.map((item, i) => i === index ? { selected: [], custom: "", skipped: true } : item);
					replace(last ? index : index + 1, nextDrafts);
					setFeedback(null);
					if (last) submit(nextDrafts);
				};
				const dismiss = () => {
					if (pending.dismissal === "hide") return void pending.dismiss();
					if (!canSubmit) return setFeedback("question.unavailable");
					setBusy(true);
					sentVia.current = "waterfall";
					pending.dismiss().catch(() => {
						sentVia.current = null;
						setBusy(false);
						setFeedback("question.failed");
					});
				};
				const takeTime = () => {
					wait.current = "waiting";
					pending.takeTime();
					replace(index, drafts);
				};
				const onCustom = (value) => update((current) => ({ ...current, selected: question.multiSelect === true ? current.selected : [], custom: value, skipped: false }));
				const onCustomKey = (event) => {
					if (event.key !== "Enter" || event.shiftKey || isComposingKey(event)) return;
					event.preventDefault();
					next();
				};

				const countdown = card.countdown;
				const ticking = countdown !== void 0 && !["waiting", "editing", "continued"].includes(card.waitState);
				const status = card.state === "continued" ? t("question.continued")
					: ticking ? t(countdown.running ? "question.countdown" : "question.paused", { seconds: Math.ceil(countdown.remainingMs / 1000) })
					: countdown !== void 0 ? t("question.held") : null;
				const options = question.options ?? [];
				const multiple = question.multiSelect === true;
				// 授权类提问：显示译文；不给「其他答案」框（写了字 dsh 一律当不允许）。
				const approval = approvalText(question, t, resolveText);
				const headerExtra = h("div", { className: "qch-head-extra" },
					status === null ? null : h("span", { className: "qch-status" }, status),
					ticking ? h(ui.Button, { size: "sm", variant: "ghost", onClick: takeTime }, t("question.takeTime")) : null,
					h(ui.IconButton, { size: "sm", label: t(minimized ? "question.maximize" : "question.minimize"), icon: h(minimized ? I.ChevronUp : I.ChevronDown), disabled: busy, "aria-expanded": !minimized, onClick: () => setMinimized((value) => !value) }),
					h(ui.IconButton, { size: "sm", label: t(pending.dismissal === "hide" ? "question.close" : "question.cancel"), icon: h(I.Close), disabled: busy, onClick: dismiss }));
				const body = minimized ? null : h("div", {
					ref: surface,
					className: "qch-question-body",
					onFocusCapture: (event) => {
						if (!event.currentTarget.contains(event.relatedTarget)) pending.holdFocus();
					},
					onBlurCapture: (event) => {
						if (!event.currentTarget.contains(event.relatedTarget)) pending.releaseFocus();
					}
				},
				(approval?.detail ?? question.detail) === void 0 ? null : h("p", { className: "qch-detail" }, approval?.detail ?? question.detail),
				options.length === 0 ? null : h(ui.RadioCards, {
					key: index,
					"aria-label": approval?.title ?? question.question,
					columns: 1,
					multiple,
					disabled: busy,
					value: multiple ? draft.selected : (draft.selected[0] ?? null),
					onChange: (value) => {
						if (multiple) return update((current) => ({ ...current, selected: options.map((o) => o.label).filter((label) => value.includes(label)), skipped: false }));
						if (value === null) return;
						update((current) => chooseDraft(question, current, value), !last ? index + 1 : index);
					},
					options: options.map((option) => {
						const shown = approval === null ? parseRecommended(option.label) : { label: approval.label(option.label), recommended: false };
						return {
							value: option.label,
							title: shown.recommended ? h("span", { className: "qch-opt-title" }, shown.label, h(ui.Tag, { size: "sm", tone: "primary" }, t("question.recommended"))) : shown.label,
							desc: option.description?.trim() ? option.description : void 0
						};
					})
				}),
				// dsh 的是会自己长高的多行框（Shift+Enter 换行）；qiao-ui 的 Textarea 不会自己长高（组件库缺口），先用单行框。
				approval !== null ? null : h(ui.Input, {
					key: `custom-${index}`,
					className: "qch-custom",
					value: draft.custom,
					disabled: busy,
					placeholder: t("question.custom"),
					"aria-label": t("question.custom"),
					onValueChange: onCustom,
					onKeyDown: onCustomKey
				}));
				const footer = minimized ? null : h("div", { className: "qch-foot" },
					questions.length > 1 ? h("div", { className: "qch-pager" },
						h(ui.IconButton, { size: "sm", label: t("question.prev"), icon: h(I.ChevronLeft), disabled: index === 0 || busy, onClick: () => { replace(index - 1, drafts); setFeedback(null); } }),
						h("span", { className: "qch-status" }, `${index + 1} / ${questions.length}`),
						h(ui.IconButton, { size: "sm", label: t("question.nextNav"), icon: h(I.ChevronRight), disabled: last || busy, onClick: () => { replace(index + 1, drafts); setFeedback(null); } })) : null,
					h("span", { className: "qch-feedback", role: "status" }, feedback === null ? null : t(feedback)),
					h(ui.Button, { size: "sm", variant: "ghost", disabled: busy, onClick: skip }, t("question.skip")),
					h(ui.Button, { size: "sm", variant: "primary", disabled: busy || !answered(draft) || (last && !canSubmit), onClick: next }, busy ? t("question.submitting") : last ? t("question.submit") : t("question.next")));
				return h("div", { className: "qch-seat", "data-qiao-chat": "question", "data-question-key": pending.key },
					h(ui.Card, {
						className: "qch-card",
						elevated: true,
						icon: h("span", { className: "qch-ic", "data-tone": "primary" }, h(I.Chat)),
						title: h("span", { className: "qch-q-title" }, question.header === void 0 ? null : h(ui.Tag, { size: "sm" }, question.header), h("span", null, approval?.title ?? question.question)),
						extra: headerExtra,
						footer
					}, body));
			}
			return function QiaoQuestionCard({ matched }) {
				return h(QuestionFlow, { key: matched.key, pending: matched });
			};
		}
		//#endregion

		//#region 出错卡
		/**
		 * 最近一轮（timeline.turnOrder 的最后一轮）以出错或被截断结束时，给出 `{ kind, turn, seq, code, message }`；
		 * 否则 null。发出下一条、点「继续生成」都会开新的一轮，卡自然就消失了。
		 * 返回 JSON 字符串给 useChat 的选择器用（值不变就不重画）。
		 */
		function latestFailure(snapshot) {
			const turns = snapshot?.timeline?.turnOrder;
			const turn = Array.isArray(turns) ? turns[turns.length - 1] : void 0;
			if (turn === void 0) return null;
			let found = null;
			for (const key of snapshot.locations.getTurn(turn)) {
				const node = snapshot.nodes.get(key);
				if (node?.kind === "turn-error") found = { kind: "error", turn, seq: node.data.seq, code: node.data.code ?? null, message: node.data.message ?? "" };
				else if (node?.kind === "turn-max-tokens" && found === null) found = { kind: "cut", turn, seq: node.data.seq, code: null, message: "" };
			}
			// 点了停止（turn/end reason aborted）：dsh 不出错误行、也不给「继续生成」，这里补一张「已停止」卡。
			// 退出登录引起的 aborted 已经是 turn-error（ACCOUNT_SIGNED_OUT），上面先找到了。
			if (found === null) {
				const end = snapshot.timeline.turns?.get?.(turn)?.end;
				// 只认用户自己点的停止（legacy = 旧会话里的停止）；Bot 派活收工（hook）、父会话停（parent）、卸载（disposed）不出卡，
				// 免得「继续」绕过 Bot 的派活直接往那个会话里发。
				const reason = end?.data?.reason;
				const byUser = reason?.kind === "aborted" && (reason.reason?.kind === "user" || reason.reason?.kind === "legacy");
				if (byUser && typeof end.seq === "number") found = { kind: "stop", turn, seq: end.seq, code: null, message: "" };
			}
			return found === null ? null : JSON.stringify(found);
		}
		/**
		 * 出错归哪一类（决定标题、下一步和按钮）。依据 dsh-llm 的失败码（LLM_FAILURE_CODES、HTTP_<n>），
		 * 码不明确（PI_AI_ERROR、UNKNOWN）时看原文里的状态码和关键词。
		 * @returns "quota" | "network" | "model" | "stopped" | "service"
		 */
		function classify(code, message) {
			const text = typeof message === "string" ? message : "";
			const c = typeof code === "string" ? code : "";
			if (c === "INTERRUPTED" || c === "ACCOUNT_SIGNED_OUT") return "stopped";
			if (c === "QUOTA" || c === "ACCOUNT_QUOTA" || c === "HTTP_402" || /\binsufficient[\s_-]+(?:quota|balance|credits?)\b|\b(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)\b|\bout[\s_-]+of[\s_-]+credits?\b|额度/i.test(text)) return "quota";
			if (["MODEL_UNSUPPORTED", "UNKNOWN_MODEL", "NO_ADAPTER", "UNSUPPORTED_CONTENT", "UNSUPPORTED_REASONING_EFFORT", "IMAGE_UNSUPPORTED_MODEL", "HTTP_404"].includes(c)
				|| /^\s*404\b/.test(text)
				|| (/\bmodel\b|模型/i.test(text) && /not[\s_-]?found|does not exist|not exist|unavailable|not available|unsupported|不存在|不可用|下线/i.test(text))) return "model";
			if (["TRANSPORT", "STREAM_CLOSED", "TIMEOUT"].includes(c) || /\bECONN[A-Z]+\b|\bENOTFOUND\b|\bEAI_AGAIN\b|fetch failed|\bnetwork\b|\bsocket\b|other side closed|\bterminated\b|premature close/i.test(text)) return "network";
			return "service";
		}
		/**
		 * 卡上写什么：标题、下一步、卡上的按钮，以及输入框的主按钮怎么接着做（resume）。额度 → 去充值，模型 → 换模型（卡上的按钮）；
		 * 其余卡上都不放按钮，「继续」统一在输入框右边的主按钮上（用户 12-03：有的在卡里、有的让点发送，统一成后者）：
		 * dsh 能重试时是它自己的「继续生成」（resume "dsh"），停止、进程中断、截断、不能重试的出错由 ContinueButton
		 * 把主按钮换成「继续」（resume "qiao"），发一句「继续」让它接着做。
		 */
		function imageRefusal(code, message) {
			return code === "IMAGE_UNSUPPORTED_MODEL" || (code === "UNSUPPORTED_CONTENT" && /\bimage input\b/i.test(typeof message === "string" ? message : ""));
		}
		function presentation(failure, retryable) {
			const kind = failure.kind === "cut" ? "cut" : failure.kind === "stop" ? "stop" : classify(failure.code, failure.message);
			const dshRetries = (kind === "service" || kind === "network") && retryable;
			const next = dshRetries ? `error.${kind}.retry` : `error.${kind}.again`;
			const action = kind === "quota" ? "topup" : kind === "model" ? "switchModel" : null;
			const resume = kind === "quota" || kind === "model" ? null : dshRetries ? "dsh" : "qiao";
			// 对话里有图、模型只能看文字（llm-pi-ai 发之前就拒了：UNSUPPORTED_CONTENT … does not support image input）：直说是图片的事
			if (kind === "model" && imageRefusal(failure.code, failure.message)) return { kind, title: "error.imageModel.title", next: "error.imageModel.again", action, resume };
			return { kind, title: `error.${kind}.title`, next, action, resume };
		}
		/** × 收起的错误（会话 id + 出错事件的 seq）：只收这一条，新的错误照常出来。 */
		const dismissed = new Set();
		const dismissListeners = new Set();
		const dismissStore = {
			has: (key) => dismissed.has(key),
			set(key, on) {
				if (on) dismissed.add(key);
				else dismissed.delete(key);
				for (const listener of [...dismissListeners]) listener();
			},
			subscribe(listener) {
				dismissListeners.add(listener);
				return () => dismissListeners.delete(listener);
			},
			version: () => dismissed.size
		};
		/**
		 * dsh-qiao-account 的额度横幅（globalThis[Symbol.for("qiao.quota")]）：平台额度用完时它在同一个位置挂一条带充值 / 升级的横幅，
		 * 那时出错卡不再出「额度用完了」，免得两处一起弹。它判断要先查一次用量，所以额度类的卡晚 QUOTA_GRACE_MS 再出。
		 */
		const QUOTA_MARK = Symbol.for("qiao.quota");
		const QUOTA_GRACE_MS = 1500;
		function useQuotaBanner() {
			const bridge = globalThis[QUOTA_MARK];
			return useSyncExternalStore(bridge?.subscribe ?? (() => () => {}), () => bridge?.current?.() ?? null);
		}
		const keyOf = (sessionId, failure) => `${sessionId ?? ""}:${failure.turn}:${failure.seq}`;

		function createErrorDock({ t }) {
			return function QiaoErrorCard(props) {
				const { useChat, useProjection, useSession } = props;
				const raw = typeof useChat === "function" ? useChat(latestFailure) : null;
				const continuation = typeof useProjection === "function" ? useProjection("conversationContinuation") : null;
				const running = typeof useSession === "function" ? useSession((s) => s.running) === true : false;
				const sessionId = typeof useSession === "function" ? useSession((s) => s.sessionId) : props.sessionId;
				useSyncExternalStore(dismissStore.subscribe, dismissStore.version);
				const quotaBanner = useQuotaBanner();
				const failure = raw === null || raw === void 0 ? null : JSON.parse(raw);
				const shown = failure === null ? null : presentation(failure, continuation !== null && continuation !== void 0);
				const key = failure === null ? null : keyOf(sessionId, failure);
				// 额度类：等一下额度横幅（它要查用量），它出来了就不出卡。
				const [graceOver, setGraceOver] = useState(false);
				useEffect(() => {
					setGraceOver(false);
					if (shown?.kind !== "quota") return;
					const timer = setTimeout(() => setGraceOver(true), QUOTA_GRACE_MS);
					return () => clearTimeout(timer);
				}, [key, shown?.kind]);
				const here = useRef(null);
				if (failure === null || running || dismissStore.has(key)) return null;
				if (shown.kind === "quota" && globalThis[QUOTA_MARK] !== void 0 && (quotaBanner !== null || !graceOver)) return null;
				const bridge = globalThis[QUOTA_MARK];
				const action = shown.action === "topup" && typeof bridge?.openTopup === "function"
					? h(ui.Button, { size: "sm", onClick: () => void bridge.openTopup() }, t("error.topup"))
					: shown.action === "switchModel"
						? h(ui.Button, { size: "sm", onClick: () => openModelPicker(here.current) }, t("error.switchModel"))
						: null;
				const detail = [failure.code, failure.message].filter((part) => typeof part === "string" && part !== "").join(" · ");
				return h("div", { ref: here, className: "qch-err-dock", "data-qiao-chat": "error", "data-kind": shown.kind, role: "alert", "aria-atomic": "true" },
					h(ui.Notice, {
						className: "qch-err",
						// 参考图（ref-error-card.jpg）：中性底、黄色图标。Notice 的 warn 是整张黄底，所以用 neutral + 自己给图标上色。
						tone: "neutral",
						icon: h("span", { className: "qch-err-ic", "data-kind": shown.kind }, h(shown.kind === "network" ? I.Globe : shown.kind === "quota" ? I.Box : shown.kind === "cut" ? I.Info : I.Warn)),
						title: t(shown.title),
						action,
						onClose: () => dismissStore.set(key, true),
						closeLabel: t("error.close")
					}, h("div", { className: "qch-err-next" }, t(shown.next)),
					detail === "" ? null : h(ui.Disclosure, { className: "qch-err-details", flush: true, title: t("error.details") }, h("pre", { className: "qch-err-raw" }, detail))));
			};
		}
		/** 「换模型」：点开同一个输入框里 dsh-qiao-model 的模型按钮（.qm-trigger 是 Qiao 自己的类名）。 */
		function openModelPicker(from) {
			const seat = from?.closest?.("[data-composer-seat]") ?? document;
			const trigger = seat.querySelector(".qm-trigger") ?? document.querySelector(".qm-trigger");
			trigger?.click();
			trigger?.focus?.();
		}
		/**
		 * 输入框主按钮换成「继续」的条件（同 dsh InputBar 的 primaryRetries，加上 Qiao 自己的失败判断）：最近一轮停止、截断、
		 * 中断或出错且 dsh 自己不给「继续生成」（resume "qiao"）；不在跑、不是子会话（Bot 派活的子会话、子任务不出）、会话开着、
		 * 没有没发完的消息；输入框是空的（没字、没附件、没在发、没排队）；这个页面能往会话里发（只读会话不出）。
		 * 一开始打字就不满足，主按钮回到 dsh 的发送。
		 */
		function continueOffered({ failure, retryable, running, child, open, pending, idle, allowed }) {
			if (failure === null || running || child || !open || pending || !idle || !allowed) return false;
			return presentation(failure, retryable).resume === "qiao";
		}
		const inputIdle = (s) => s !== null && s !== void 0 && s.phase === "plain" && (s.draft ?? "").trim() === "" && (s.attachmentIds?.length ?? 0) === 0 && (s.queue?.length ?? 0) === 0;
		/**
		 * 输入框右边的「继续」：放在 conversation.input.right 里，CSS（.qch-go）把它排到 dsh 主按钮的位置并藏掉 dsh 那颗
		 * （这时它是灰着的发送）。dsh 的主按钮不收外部的动作、空输入时又是 disabled（点不到），所以由这一颗顶上；外观同
		 * dsh-qiao-composer 给主按钮套的 qiao-ui primary toolbar 图标钮。点了发一句「继续」（会话级 conversation.send）。
		 * dsh 的 retry 只认 conversationContinuation（几种可重试的出错码），截断（turn-max-tokens）、停止都不在里面，所以这里发「继续」。
		 * @param send - `(sessionId, text) => Promise<void>`。
		 * @param notify - `(sessionId, text) => void`，发不出去时在输入框上出一条错误（dsh 的输入框通知）。
		 */
		function createContinueButton({ t, send, notify }) {
			return function QiaoContinue(props) {
				const { useChat, useProjection, useSession, useInput, useAccess } = props;
				const raw = typeof useChat === "function" ? useChat(latestFailure) : null;
				const continuation = typeof useProjection === "function" ? useProjection("conversationContinuation") : null;
				const running = typeof useSession === "function" ? useSession((s) => s.running) === true : true;
				const child = typeof useSession === "function" ? useSession((s) => s.subagent !== null && s.subagent !== void 0) === true : true;
				const open = typeof useSession === "function" ? useSession((s) => s.openState === "open") === true : false;
				const pending = typeof useSession === "function" ? useSession((s) => (s.pendingSubmissions?.length ?? 0) > 0) === true : true;
				const sessionId = typeof useSession === "function" ? useSession((s) => s.sessionId) ?? props.sessionId : props.sessionId;
				const idle = typeof useInput === "function" ? useInput(inputIdle) === true : false;
				const allowed = typeof useAccess === "function" ? useAccess("session/prompt") !== false : true;
				const [busy, setBusy] = useState(false);
				useEffect(() => { setBusy(false); }, [raw]);
				const failure = raw === null || raw === void 0 ? null : JSON.parse(raw);
				const retryable = continuation !== null && continuation !== void 0;
				if (typeof send !== "function" || sessionId === void 0 || !continueOffered({ failure, retryable, running, child, open, pending, idle, allowed })) return null;
				const label = t("error.continue");
				return h("span", { className: "qch-go", "data-qiao-chat": "continue" },
					h(ui.IconButton, {
						variant: "primary",
						size: "toolbar",
						// 同 dsh「继续生成」的实心三角（primitives 的 IconTriangleRightFillRegular）；拿不到时用 qiao-ui 的线条三角。
						icon: typeof primitives?.IconTriangleRightFillRegular === "function" ? h(primitives.IconTriangleRightFillRegular, { size: 16 }) : h(I.Play),
						label,
						loading: busy,
						disabled: busy,
						// 同 dsh 的主按钮：按下不抢走输入框的焦点。
						onMouseDown: (event) => event.preventDefault(),
						onClick: async () => {
							setBusy(true);
							try {
								await send(sessionId, t("error.continueText"));
							} catch (error) {
								setBusy(false);
								notify?.(sessionId, t("error.continueFailed", { message: error instanceof Error ? error.message : String(error) }));
							}
						}
					}));
			};
		}
		/** 消息流里那一行：dsh 原来是红色的「本轮运行失败」+ 原文 + 错误码，换成很淡的一行；卡被 × 收起后点它再打开。 */
		function createFailureRow({ t }) {
			return function QiaoFailureRow({ node, useChat, useSession }) {
				const data = node.data ?? {};
				const sessionId = typeof useSession === "function" ? useSession((s) => s.sessionId) : void 0;
				const latest = typeof useChat === "function" ? useChat(latestFailure) : null;
				useSyncExternalStore(dismissStore.subscribe, dismissStore.version);
				const key = keyOf(sessionId, { turn: data.turn, seq: data.seq });
				const text = node.kind === "turn-max-tokens" ? t("error.rowCut") : t("error.row");
				const mine = latest !== null && latest !== void 0 && JSON.parse(latest).seq === data.seq;
				return h("div", { className: "qch-fail-row", "data-qiao-chat": node.kind },
					h("span", { className: "qch-fail-dot", "aria-hidden": "true" }),
					mine && dismissStore.has(key) ? h(ui.Link, { tone: "muted", onClick: () => dismissStore.set(key, false) }, text) : h("span", null, text));
			};
		}
		//#endregion

		//#region 活动行（tool.call.toolview 按工具名顶替）
		/**
		 * 常用工具的一行：「图标 + 灰字过去式 + 可点的文件名 / 单行省略的命令」，进行中转圈、出错给人话，点开看详情。
		 * 数据全部来自 toolview 的 owner（phase、block、cwd、home、openFile、loadImage、inspect、useDisclosure）。
		 * 字符串参数一律用 `args.text(key)`（`args.value` 只给非字符串，P0 踩过）。没列在 TOOL_KINDS 里的工具不注册，
		 * 落回 dsh 自己的行（GenericToolCard / 各自的 toolview），版式靠 CSS 和这里对齐。
		 */
		const TOOL_KINDS = {
			read: "read",
			read_image: "image",
			grep: "grep",
			glob: "glob",
			edit: "edit",
			write: "write",
			apply_patch: "patch",
			bash: "shell",
			pwsh: "shell",
			web_search: "webSearch",
			web_fetch: "webFetch",
			subagent: "subagent",
			subagent_fork: "subagent"
		};

		/**
		 * Qiao 自己的工具在对话里的名字（12-16 用户：「内置的工具可以不显示原名吗」）：[中文, 英文, 行尾灰字取哪个参数]。
		 * 没列的工具落回 dsh 的通用行（「调用工具 · 原名」）；原名留在展开里。知识库（mcp__qiao__*）、视频、
		 * workbench_open / install 由各自的插件画，dsh 自己的工具（bash、读写文件、定时任务…）由 dsh 画，都不在这里。
		 * 工作台的页面工具名字是动态的，由 dsh-qiao-workbench 按工作台清单经 Symbol.for("qiao.chat.namedTools") 登记。
		 */
		const NAMED_TOOLS = {
			// 助手和团队
			ack: ["回了个表情", "Reacted", "reaction"],
			ask_user: ["问你", "Ask you", "question"],
			wait_for_user: ["等你决定", "Wait for you", "question"],
			message_bot: ["发消息给", "Message", "to"],
			message_remote_bot: ["交给另一台电脑", "Hand to another computer", ["to", "computer"]],
			post_to_group: ["在群里发言", "Post in group", "group"],
			read_group_chat: ["看群聊", "Read group chat", "group"],
			read_own_chat: ["翻聊天记录", "Read chat history", "query"],
			my_activity: ["回顾做过的事", "Review my activity", "query"],
			recall: ["回想", "Recall", "query"],
			remember: ["记住", "Remember", "text"],
			forget: ["忘掉", "Forget", ["entry", "topic"]],
			create_bot: ["新建助手", "Create assistant", "name"],
			update_bot: ["修改助手", "Update assistant", "bot"],
			delete_bot: ["删除助手", "Delete assistant", "bot"],
			list_bots: ["查看团队成员", "List assistants"],
			list_bot_models: ["查看可用模型", "List models"],
			create_group: ["建群", "Create group", "name"],
			update_group: ["修改群", "Update group", "group"],
			delete_group: ["删除群", "Delete group", "group"],
			finalize_group: ["结束群里的任务", "Close out group", "group"],
			stop: ["停下工作", "Stop work", ["bot", "group"]],
			leave_running: ["让后台任务一直跑", "Keep job running", "job_id"],
			set_team_folder: ["设置团队文件夹", "Set team folder", "folder"],
			show_view: ["画给你看", "Show a view", "title"],
			working_directory: ["工作文件夹", "Working folder", "cd"],
			list_devices: ["查看我的电脑", "List computers"],
			attach_capability: ["加上能力", "Attach capability", "name"],
			detach_capability: ["去掉能力", "Detach capability", "name"],
			save_capability: ["保存能力", "Save capability", "name"],
			delete_capability: ["删除能力", "Delete capability", "name"],
			list_capabilities: ["查看能力", "List capabilities"],
			load_tools: ["加载工具", "Load tools", "group"],
			load_workspace_dependencies: ["准备运行环境", "Prepare runtime"],
			add_mcp_server: ["添加连接器", "Add connector", "name"],
			list_mcp_resources: ["查看连接器资源", "List connector resources", "server"],
			list_mcp_resource_templates: ["查看连接器资源", "List connector resources", "server"],
			read_mcp_resource: ["读取连接器资源", "Read connector resource", "uri"],
			move_to_new_project: ["移到新项目", "Move to new project", "name"],
			timeline_pull: ["检查剩下的任务", "Check remaining tasks"],
			timeline_read: ["看任务计划", "Read task plan", "task"],
			timeline_reply: ["回复讨论", "Reply to discussion", "text"],
			timeline_tree: ["整理任务计划", "Edit task plan", "title"],
			plugin_manager: ["管理插件", "Manage plugins", ["action", "target"]],
			qiao_search: ["搜索以前的记录", "Search past work", "query"],
			// 浏览器
			browser_tab_open: ["打开网页", "Open page", "url"],
			browser_tab_act: ["操作网页", "Use page", ["text", "action"]],
			browser_tab_run: ["在网页里连续操作", "Run page steps", (block, zh) => {
				const steps = argValue(block, "steps");
				return Array.isArray(steps) && steps.length > 0 ? zh ? `${steps.length} 步` : `${steps.length} steps` : "";
			}],
			browser_tab_observe: ["读网页", "Read page"],
			browser_tab_extract: ["提取网页内容", "Extract from page"],
			browser_tab_screenshot: ["网页截图", "Page screenshot"],
			browser_tab_wait: ["等网页", "Wait for page", "text"],
			browser_tab_close: ["关闭网页", "Close page"],
			browser_tab_credential: ["请你填登录信息", "Ask for sign-in", "note"],
			browser_tab_handoff: ["请你接手浏览器", "Hand browser to you", ["reason", "site"]],
			// 日历、消息、办公软件、手机
			calendar_create: ["新建日程", "New event", "title"],
			calendar_update: ["修改日程", "Update event", "title"],
			calendar_delete: ["删除日程", "Delete event"],
			calendar_list: ["查看日程", "List events"],
			im_send: ["发消息", "Send message", "target"],
			im_targets: ["查看能发消息的地方", "List message targets"],
			dsh_im_group_history: ["看群记录", "Read group history", "keyword"],
			dsh_im_group_file: ["取群文件", "Get group file"],
			dsh_im_return_file: ["发回文件", "Send file back", (block) => baseName(argText(block, "path") ?? "")],
			dingtalk_cli: ["用钉钉", "Use DingTalk", "args"],
			feishu_cli: ["用飞书", "Use Feishu", "args"],
			oa_guide: ["看使用说明", "Read guide", ["name", "app"]],
			phone_list: ["查看手机", "List phones"],
			phone_screen: ["看手机屏幕", "Look at phone", "phone"],
			phone_act: ["操作手机", "Use phone", ["text", "op"]],
			phone_wait: ["等手机", "Wait for phone", "text"],
			// 工作台
			workbench_inspect: ["检查工作台", "Inspect workbench", (block, zh) => {
				const op = argText(block, "op") ?? "";
				const ops = zh ? { look: "看页面", act: "点按钮、填表", eval: "跑脚本", logs: "看日志", style: "看样式" } : { look: "look", act: "act", eval: "run script", logs: "logs", style: "style" };
				const kind = argText(block, "kind") ?? "";
				const label = namedTools.packLabel(kind);
				return [label ? `「${label}」` : kind, ops[op] ?? op].filter(Boolean).join(" · ");
			}],
			workbench_make: ["做工作台", "Make workbench", ["label", "id"]]
		};
		/** 动态登记的工具（工作台页面工具）：名字 → { zh, en, pack }；工作台 id → 名字。 */
		const namedTools = (() => {
			const extra = new Map();
			const packs = new Map();
			return {
				extra,
				packLabel: (kind) => packs.get(kind) ?? "",
				setPacks(list) {
					packs.clear();
					for (const one of list ?? []) if (one && typeof one.id === "string") packs.set(one.id, String(one.label ?? one.id));
				}
			};
		})();
		/** 行尾灰字：一个参数名、几个里第一个有值的，或一个函数。 */
		function namedArg(block, spec, zh) {
			if (spec === void 0) return "";
			if (typeof spec === "function") return String(spec(block, zh) ?? "");
			for (const key of Array.isArray(spec) ? spec : [spec]) {
				// dsh 的参数视图：字符串只从 text() 拿，value() 只给别的类型。
				const value = argText(block, key) ?? argValue(block, key);
				const text = Array.isArray(value) ? value.filter((one) => typeof one === "string").slice(0, 3).join(" ") : typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
				if (text.trim() !== "") return text.replace(/\s+/g, " ").trim().slice(0, 60);
			}
			return "";
		}
		/** 这个工具在对话里叫什么；没有中文名时 null（Bot 的任务流程图也用它）。 */
		function namedTitle(name, zh = true) {
			const own = NAMED_TOOLS[name];
			if (own !== void 0) return own[zh ? 0 : 1];
			const extra = namedTools.extra.get(name);
			if (extra === void 0) return null;
			const label = zh ? extra.zh : extra.en || extra.zh;
			return extra.pack ? `${extra.pack} · ${label}` : label;
		}

		const argText = (block, key) => {
			try {
				const value = block?.args?.text?.(key);
				return typeof value === "string" ? value : void 0;
			} catch {
				return void 0;
			}
		};
		const argValue = (block, key) => {
			try {
				return block?.args?.value?.(key);
			} catch {
				return void 0;
			}
		};
		const firstText = (block, keys) => {
			for (const key of keys) {
				const value = argText(block, key);
				if (value !== void 0 && value.trim() !== "") return value;
			}
			return void 0;
		};
		const isResult = (block) => block !== null && typeof block === "object" && block.kind === "tool-result";
		const metaOf = (block) => isResult(block) && block.meta !== null && typeof block.meta === "object" && !Array.isArray(block.meta) ? block.meta : {};
		const baseName = (path) => {
			const trimmed = String(path).replace(/[\\/]+$/, "");
			const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
			return cut < 0 ? trimmed : trimmed.slice(cut + 1);
		};
		/** 工作区里的路径显示成相对路径，家目录显示成 ~（同 dsh 的 relativizeToCwd / abbreviateHomePath）。 */
		function displayPath(path, cwd, home) {
			if (typeof path !== "string" || path === "") return "";
			const strip = (root) => typeof root === "string" && root !== "" ? root.replace(/[\\/]+$/, "") : null;
			const c = strip(cwd);
			if (c !== null && path === c) return ".";
			if (c !== null && (path.startsWith(`${c}/`) || path.startsWith(`${c}\\`))) return path.slice(c.length + 1);
			const hm = strip(home);
			if (hm !== null && (path === hm || path.startsWith(`${hm}/`))) return `~${path.slice(hm.length)}`;
			return path;
		}
		/** 结果里所有 text 块连起来（同 dsh resultText）；没有字时用结构化错误的 name: code。 */
		function outputOf(block) {
			if (!isResult(block)) return "";
			const parts = [];
			for (const part of block.content ?? []) {
				if (part?.type === "text" && typeof part.text === "string") parts.push(part.text);
			}
			if (parts.length === 0 && block.error !== void 0) parts.push(`${block.error.name}: ${block.error.code}`);
			return parts.join("\n");
		}
		/** bash / pwsh 结果末尾的 `[exit code: N]` / `[killed by signal: X]`（同 dsh parseExitStatus）。 */
		function exitStatus(text) {
			const signal = /\n?\[killed by signal: ([^\]\n]+)\]\s*$/.exec(text);
			if (signal !== null) return { output: text.slice(0, signal.index), exitCode: void 0, signal: signal[1] };
			const exit = /\n?\[exit code: (-?\d+|null)\]\s*$/.exec(text);
			if (exit !== null) return { output: text.slice(0, exit.index), exitCode: exit[1] === "null" ? null : Number(exit[1]), signal: void 0 };
			return { output: text, exitCode: 0, signal: void 0 };
		}

		/**
		 * 出错的人话（why.* 的键）。先看结构化的 error.code / name，再看原文；原文本身只放在展开里。
		 * @returns `{ why, params }`
		 */
		function toolErrorReason(kind, block, text) {
			const code = String(block?.error?.code ?? "");
			const name = String(block?.error?.name ?? "");
			const raw = typeof text === "string" ? text : "";
			if (code === "interrupted") return { why: "why.stopped" };
			if (name === "AutoReviewDeniedError" || code === "AUTO_REVIEW_DENIED") return { why: "why.denied" };
			if (code === "FS_PERMISSION_DENIED" || code === "FS_SANDBOX_DENIED" || code === "SANDBOX_POLICY" || /\bEACCES\b|\bEPERM\b|permission denied|operation not permitted/i.test(raw)) return { why: "why.permission" };
			if (/\b(?:user|human|you)\s+(?:rejected|denied|declined)\b|\b(?:was|were)\s+(?:rejected|declined)\b|not approved|拒绝/i.test(raw)) return { why: "why.denied" };
			if (code === "TOOL_TIMEOUT" || name === "ToolTimeoutError" || /\btimed?\s*out\b/i.test(raw)) return { why: "why.timeout" };
			if (code === "IMAGE_UNSUPPORTED_MODEL") return { why: "why.imageModel" };
			if (/^IMAGE_|^INVALID_IMAGE$|^UNSUPPORTED_IMAGE_TYPE$/.test(code)) return { why: "why.imageFormat" };
			if (code === "FS_EDIT_NOT_FOUND" || code === "FS_PATCH_MISMATCH" || /old_string was not found|not found in file|could not find .* to replace/i.test(raw)) return { why: "why.editMissing" };
			if (code === "FS_AMBIGUOUS_EDIT" || /\b(?:found|matches?|appears?)\b.*\b(?:multiple|more than once|\d+ times)\b/i.test(raw)) return { why: "why.editAmbiguous" };
			if (code === "FS_STALE_VERSION" || code === "FS_NOT_OBSERVED") return { why: "why.stale" };
			if (code === "FS_ALREADY_EXISTS" || /\bEEXIST\b/.test(raw)) return { why: "why.exists" };
			if (code === "FS_TOO_LARGE") return { why: "why.tooLarge" };
			if (code === "FS_NOT_TEXT") return { why: "why.notText" };
			if (code === "FS_NOT_REGULAR_FILE" || /\bEISDIR\b/.test(raw)) return { why: "why.notFile" };
			if (code === "SEARCH_INVALID_PATTERN") return { why: "why.pattern" };
			if (code === "FS_NOT_FOUND" || /\bENOENT\b|no such file|does not exist|not found/i.test(raw)) {
				if (kind === "webFetch" || kind === "webSearch") return { why: "why.web" };
				return { why: "why.notFound" };
			}
			if (kind === "webFetch" || kind === "webSearch") return { why: "why.web" };
			return { why: "why.generic" };
		}

		/** 两段文字逐行比对，给出统一 diff 的行（不带 @@ 头）和增删行数。行数很多时退回整段删 + 整段加。 */
		function lineDiff(oldText, newText) {
			const a = typeof oldText === "string" && oldText !== "" ? oldText.replace(/\n$/, "").split("\n") : [];
			const b = typeof newText === "string" && newText !== "" ? newText.replace(/\n$/, "").split("\n") : [];
			if (a.length * b.length > 250000) {
				return { lines: [...a.map((line) => `-${line}`), ...b.map((line) => `+${line}`)], added: b.length, removed: a.length };
			}
			const m = a.length;
			const n = b.length;
			const table = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
			for (let i = m - 1; i >= 0; i--) {
				for (let j = n - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
			}
			const lines = [];
			let added = 0;
			let removed = 0;
			let i = 0;
			let j = 0;
			while (i < m || j < n) {
				if (i < m && j < n && a[i] === b[j]) {
					lines.push(` ${a[i]}`);
					i++;
					j++;
				} else if (i < m && (j === n || table[i + 1][j] >= table[i][j + 1])) {
					lines.push(`-${a[i++]}`);
					removed++;
				} else {
					lines.push(`+${b[j++]}`);
					added++;
				}
			}
			return { lines, added, removed };
		}
		/**
		 * 逐行比对的结果排成统一 diff 文本：--- / +++ 文件头（dsh 的 diff 视图按扩展名高亮），改动前后各留 context 行，
		 * 中间没改的折成 @@ 段头。行数和段头里的计数严格对得上（dsh 的解析靠它判断一段在哪结束）。
		 */
		function unifiedDiff(label, lines, context = 3) {
			const changed = [];
			lines.forEach((line, index) => {
				if (line[0] !== " ") changed.push(index);
			});
			if (changed.length === 0) return "";
			const ranges = [];
			for (const index of changed) {
				const from = Math.max(0, index - context);
				const to = Math.min(lines.length - 1, index + context);
				const last = ranges[ranges.length - 1];
				if (last !== void 0 && from <= last[1] + 1) last[1] = Math.max(last[1], to);
				else ranges.push([from, to]);
			}
			const out = [`--- ${label}`, `+++ ${label}`];
			let oldNo = 1;
			let newNo = 1;
			let cursor = 0;
			for (const [from, to] of ranges) {
				for (; cursor < from; cursor++) {
					if (lines[cursor][0] !== "+") oldNo++;
					if (lines[cursor][0] !== "-") newNo++;
				}
				const body = lines.slice(from, to + 1);
				const oldCount = body.filter((line) => line[0] !== "+").length;
				const newCount = body.filter((line) => line[0] !== "-").length;
				out.push(`@@ -${oldCount === 0 ? oldNo - 1 : oldNo},${oldCount} +${newCount === 0 ? newNo - 1 : newNo},${newCount} @@`, ...body);
				for (; cursor <= to; cursor++) {
					if (lines[cursor][0] !== "+") oldNo++;
					if (lines[cursor][0] !== "-") newNo++;
				}
			}
			return out.join("\n");
		}
		/** 编辑类工具的改动：结果的 meta.diffs（实际改了什么），没有就按参数推（还在跑时）。 */
		function fileChanges(kind, block) {
			const meta = metaOf(block);
			if (Array.isArray(meta.diffs) && meta.diffs.length > 0) {
				return meta.diffs.filter((hunk) => hunk !== null && typeof hunk === "object" && typeof hunk.newText === "string").map((hunk) => ({ path: typeof hunk.path === "string" ? hunk.path : "", oldText: typeof hunk.oldText === "string" ? hunk.oldText : null, newText: hunk.newText }));
			}
			const path = firstText(block, ["file_path", "path"]);
			if (kind === "write") {
				const content = argText(block, "content");
				return content === void 0 ? [] : [{ path: path ?? "", oldText: null, newText: content }];
			}
			if (kind === "edit") {
				const oldText = argText(block, "old_string");
				const newText = argText(block, "new_string");
				return newText === void 0 ? [] : [{ path: path ?? "", oldText: oldText || null, newText }];
			}
			return [];
		}
		/** apply_patch 的参数里提到的文件（*** Add / Update / Delete File: x）。 */
		function patchFiles(block) {
			const text = firstText(block, ["patch", "input", "patchText"]) ?? "";
			const files = [];
			for (const match of text.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) files.push(match[1].trim());
			return files;
		}

		/**
		 * 一行活动的模型（纯数据，测试直接断言）。
		 * @param toolName - 工具名（toolview 的 key）。
		 * @param block - preparing / start / result 三个阶段的 block。
		 * @param env - `{ cwd, home }`。
		 * @returns `{ kind, state, line, slots, command?, meta, why?, detail }`；line 是文案键，slots 填进 {file} 等位置。
		 */
		function toolModel(toolName, block, env = {}) {
			const kind = TOOL_KINDS[toolName] ?? (namedTitle(toolName) !== null ? "named" : void 0);
			if (kind === void 0) return null;
			const { cwd, home } = env;
			const done = isResult(block);
			const output = outputOf(block);
			const shell = kind === "shell" && done ? exitStatus(output) : null;
			const stopped = done && (block.error?.code === "interrupted");
			const failed = done && !stopped && (block.isError === true || metaOf(block).stopped === true
				|| (shell !== null && !block.isError && (shell.signal !== void 0 || (shell.exitCode !== 0 && shell.exitCode !== void 0))));
			const state = !done ? "running" : stopped ? "stopped" : failed ? "error" : "done";
			const stage = state === "running" ? "running" : state === "done" ? "done" : "error";
			const fileSlot = (path, line) => path === void 0 || path === "" ? { label: "" } : { label: baseName(path), title: displayPath(path, cwd, home), path, ...(line === void 0 ? {} : { line }) };
			const model = { kind, state, line: `tool.${kind}.${stage}`, slots: {}, meta: null, why: null, detail: null };
			const seconds = done && typeof block.callTime === "number" && typeof block.time === "number" && block.time >= block.callTime ? Math.max(0, (block.time - block.callTime) / 1000) : null;
			switch (kind) {
				case "read": {
					const path = metaOf(block).path ?? argText(block, "file_path");
					const offset = argValue(block, "offset");
					model.slots.file = fileSlot(path, Number.isInteger(offset) && offset >= 1 ? offset : void 0);
					const meta = metaOf(block);
					if (state === "done" && Array.isArray(meta.lines)) {
						const lines = meta.lines.filter((line) => line && Number.isInteger(line.number) && typeof line.text === "string");
						if (lines.length > 0) model.detail = { type: "lines", lines, total: Number.isInteger(meta.totalLines) ? meta.totalLines : lines.length, lang: typeof meta.lang === "string" ? meta.lang : void 0 };
					}
					break;
				}
				case "image": {
					const path = metaOf(block).path ?? argText(block, "file_path");
					model.slots.file = fileSlot(path);
					if (state === "done") {
						const images = (block.content ?? []).filter((part) => part?.type === "image" && part.attachment !== null && typeof part.attachment === "object").map((part) => part.attachment);
						if (images.length > 0) model.detail = { type: "images", images };
					}
					break;
				}
				case "grep":
				case "glob": {
					const where = argText(block, "path");
					model.slots.where = where === void 0 || where.trim() === "" || displayPath(where, cwd, home) === "." ? { key: "tool.where.project" } : { label: displayPath(where, cwd, home), path: where };
					model.slots.query = argText(block, "pattern") ?? "";
					const meta = metaOf(block);
					if (state === "done" && Number.isInteger(meta.total)) model.meta = { key: kind === "grep" ? "tool.matches" : "tool.files", count: meta.total };
					if (state === "done" && kind === "grep" && Array.isArray(meta.files) && meta.files.length > 0) {
						model.detail = { type: "matches", files: meta.files.filter((file) => file && typeof file.path === "string" && Array.isArray(file.matches)), total: meta.total, truncated: meta.truncated === true };
					}
					if (state === "done" && kind === "glob" && Array.isArray(meta.paths) && meta.paths.length > 0) {
						model.detail = { type: "paths", paths: meta.paths.filter((path) => typeof path === "string"), total: meta.total, truncated: meta.truncated === true };
					}
					break;
				}
				case "edit":
				case "write":
				case "patch": {
					const changes = fileChanges(kind, block);
					if (kind === "patch") {
						const files = changes.length > 0 ? changes.map((change) => change.path) : patchFiles(block);
						model.slots.file = files.length === 0 ? { label: "" } : files.length === 1 ? fileSlot(files[0]) : { list: files.map((path) => fileSlot(path)) };
					} else {
						model.slots.file = fileSlot(changes[0]?.path || firstText(block, ["file_path", "path"]));
					}
					if (kind === "write" && state === "done" && Array.isArray(metaOf(block).diffs) && changes.length > 0 && changes.every((change) => change.oldText === null)) model.line = "tool.write.created";
					if (changes.length > 0 && state !== "error") {
						let added = 0;
						let removed = 0;
						const files = changes.map((change) => {
							const diff = lineDiff(change.oldText, change.newText);
							added += diff.added;
							removed += diff.removed;
							return { path: change.path, label: displayPath(change.path, cwd, home), lines: diff.lines };
						});
						model.meta = { added, removed };
						model.detail = { type: "diff", files };
					}
					break;
				}
				case "shell": {
					model.command = argText(block, "command") ?? "";
					// 模型给命令写的一句说明（bash / pwsh 的 description，比如「去掉目录表格边框」）：行上只写它，命令本身进展开和悬停提示。
					model.note = (argText(block, "description") ?? "").trim().split(/\r?\n/, 1)[0];
					if (seconds !== null && seconds >= 1 && state !== "running") model.meta = { key: "tool.seconds", seconds: seconds < 10 ? Math.round(seconds * 10) / 10 : Math.round(seconds) };
					if (done) model.detail = { type: "terminal", command: model.command, description: argText(block, "description"), output: shell.output.replace(/\s+$/, "") };
					if (state === "error" && !block.isError) model.why = shell.signal !== void 0 ? { why: "why.signal" } : { why: "why.exit", params: { code: shell.exitCode ?? "?" } };
					break;
				}
				case "webSearch": {
					const queries = argValue(block, "queries");
					model.slots.query = Array.isArray(queries) ? queries.filter((q) => typeof q === "string").join(" / ") : argText(block, "query") ?? "";
					const meta = metaOf(block);
					if (state === "done" && Array.isArray(meta.sources)) {
						model.meta = { key: "tool.results", count: meta.sources.length };
						model.detail = { type: "sources", answer: typeof meta.answer === "string" ? meta.answer : void 0, sources: meta.sources.filter((source) => source && typeof source.url === "string") };
					}
					break;
				}
				case "webFetch": {
					const url = argText(block, "url") ?? "";
					let label = url;
					try {
						const parsed = new URL(url);
						label = `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`;
					} catch {
						// 不是网址就照原样显示，不做成链接。
					}
					const safe = /^https?:\/\//i.test(url);
					model.slots.url = { label, ...(safe ? { href: url } : {}) };
					if (state === "done" && output !== "") model.detail = { type: "text", text: output };
					break;
				}
				case "named": {
					const zh = env.lang !== "en";
					model.line = "tool.named";
					model.slots.title = namedTitle(toolName, zh);
					model.slots.task = namedArg(block, NAMED_TOOLS[toolName]?.[2], zh);
					if (seconds !== null && seconds >= 1 && state !== "running") model.meta = { key: "tool.seconds", seconds: seconds < 10 ? Math.round(seconds * 10) / 10 : Math.round(seconds) };
					// 展开：原名、参数和返回（排查时要看原名）。
					if (done) {
						const raw = block.call?.argsRaw ?? "";
						model.detail = { type: "raw", text: [toolName, raw !== "" && raw !== "{}" ? raw : "", output].filter(Boolean).join("\n\n") };
					}
					break;
				}
				case "subagent": {
					const task = (argText(block, "description") ?? argText(block, "prompt") ?? "").trimStart().split(/\r?\n/, 1)[0];
					model.slots.task = task;
					if (seconds !== null && seconds >= 1 && state !== "running") model.meta = { key: "tool.seconds", seconds: Math.round(seconds) };
					if (state === "done" && output !== "") model.detail = { type: "text", text: output };
					break;
				}
			}
			if (state === "error" && model.why === null) model.why = toolErrorReason(kind, block, output);
			if (state === "stopped") model.why = { why: "why.stopped" };
			if ((state === "error" || state === "stopped") && output !== "" && (kind !== "shell" || block.isError)) model.detail = { type: "raw", text: output };
			return model;
		}

		/** 把文案模板里的 {name} 换成界面元素（链接、引号里的字）。模板来自 t(key)（不带参数时 dsh 原样返回模板）。 */
		function fillTemplate(template, slots) {
			const out = [];
			let last = 0;
			const re = /\{(\w+)\}/g;
			let match;
			while ((match = re.exec(template)) !== null) {
				if (match.index > last) out.push(template.slice(last, match.index));
				out.push(match[1] in slots ? slots[match[1]] : match[0]);
				last = re.lastIndex;
			}
			if (last < template.length) out.push(template.slice(last));
			return out;
		}

		/** 缩略图：loadImage 给的是经网关授权的地址（同 dsh 的 tool.call.images）。 */
		function ToolThumbs({ images, loadImage }) {
			const [urls, setUrls] = useState([]);
			useEffect(() => {
				let alive = true;
				Promise.all(images.map((attachment) => Promise.resolve().then(() => loadImage?.(attachment)).then((value) => typeof value === "string" ? value : value?.url ?? null, () => null))).then((list) => {
					if (alive) setUrls(list);
				});
				return () => {
					alive = false;
				};
			}, [images, loadImage]);
			return h("div", { className: "qac-thumbs" }, images.map((attachment, index) => urls[index]
				? h("img", { key: index, className: "qac-thumb", src: urls[index], alt: attachment.name ?? "", loading: "lazy", decoding: "async" })
				: h("span", { key: index, className: "qac-thumb", "data-empty": "" })));
		}

		/**
		 * 工具行里的网页链接（搜索结果、打开网页的地址）按设置「网页链接默认打开方式」开，和 Agent 正文里的链接同一条路：
		 * dsh 的 ChatView 用 MarkdownDelegateProvider 把 openExternalLink 交给消息列表（应用内侧边栏时开右栏浏览器，
		 * 新标签 / 没有内置浏览器时 window.open），dsh 的 Markdown 链接左键单击时 preventDefault 交给它。这里照同一个规矩：
		 * 不带修饰键的左键交给 openExternalLink；按着 ⌘ / Ctrl / Shift / Alt、中键，或外面没有这层（不在 Agent 对话里）时
		 * 照旧是 target=_blank 的普通链接。
		 * @param openExternalLink - dsh 给的开链接函数；没有时返回只拦冒泡的处理函数。
		 * @returns (href) => onClick 处理函数。
		 */
		function externalLinkClick(openExternalLink) {
			return (href) => (event) => {
				event.stopPropagation?.();
				if (typeof openExternalLink !== "function" || !/^https?:\/\//i.test(href)) return;
				if ((event.button ?? 0) !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
				event.preventDefault?.();
				openExternalLink(href);
			};
		}
		function createToolRow({ t, primitives }) {
			const diffCode = (files) => files.map((file) => unifiedDiff(file.label || "file", file.lines)).filter((text) => text !== "").join("\n");
			/** dsh ChatView 提供的 Markdown 代理（openExternalLink 在里面）；拿不到（dsh 改了导出、测试）就是空的。 */
			const useDelegate = typeof primitives?.useMarkdownDelegate === "function" ? primitives.useMarkdownDelegate : () => null;
			function Detail({ model, openFile, loadImage, inspect, cwd, home, linkClick }) {
				const detail = model.detail;
				const open = (path, line) => (event) => {
					event.stopPropagation();
					openFile?.(path, line === void 0 ? void 0 : { line });
				};
				switch (detail.type) {
					case "lines": {
						const from = detail.lines[0].number;
						const to = detail.lines[detail.lines.length - 1].number;
						return h(ui.CodeBlock, { code: detail.lines.map((line) => line.text).join("\n"), title: t("tool.lines", { from, to, total: detail.total }), maxHeight: 240 });
					}
					case "images":
						return h(ToolThumbs, { images: detail.images, loadImage });
					case "matches": {
						const shown = detail.files.reduce((sum, file) => sum + file.matches.length, 0);
						return h("div", { className: "qac-matches" },
							detail.files.map((file) => h("div", { key: file.path, className: "qac-match-file" },
								h(ui.Link, { tone: "muted", className: "qac-link", title: displayPath(file.path, cwd, home), onClick: open(file.path) }, displayPath(file.path, cwd, home)),
								file.matches.map((match, index) => h("div", { key: index, className: "qac-match", onClick: open(file.path, match.lineNumber) },
									h("span", { className: "qac-match-n" }, match.lineNumber),
									h("span", { className: "qac-match-t" }, match.line))))),
							detail.truncated && detail.total > shown ? h("div", { className: "qac-more" }, t("tool.more", { count: detail.total - shown })) : null);
					}
					case "paths":
						return h("div", { className: "qac-matches" },
							detail.paths.slice(0, 200).map((path) => h("div", { key: path, className: "qac-path" }, h(ui.Link, { tone: "muted", className: "qac-link", onClick: open(path) }, displayPath(path, cwd, home)))),
							detail.total > Math.min(detail.paths.length, 200) ? h("div", { className: "qac-more" }, t("tool.more", { count: detail.total - Math.min(detail.paths.length, 200) })) : null);
					case "diff":
						// diff 用 dsh 的 CodeBlock（diff 着色、深浅色跟主题）；组件库还没有 diff 视图（缺口）。
						return typeof primitives?.CodeBlock === "function"
							? h("div", { className: "qac-diff" }, h(primitives.CodeBlock, { code: `${diffCode(detail.files)}\n`, lang: "diff", diff: true, showHeader: false }))
							: h(ui.CodeBlock, { code: diffCode(detail.files), maxHeight: 300 });
					case "terminal":
						return h(ui.CodeBlock, { code: `$ ${detail.command}${detail.output === "" ? "" : `\n${detail.output}`}`, title: detail.description || t("tool.terminal"), maxHeight: 260 });
					case "sources":
						return h("div", { className: "qac-sources" },
							detail.answer ? h("p", { className: "qac-answer" }, detail.answer) : null,
							detail.sources.map((source, index) => h("div", { key: index, className: "qac-source" },
								h(ui.Link, { tone: "muted", className: "qac-link", href: source.url, external: true, onClick: linkClick(source.url) }, source.title || source.url),
								source.snippet ? h("span", { className: "qac-source-snip" }, source.snippet) : null)));
					case "text":
						return h("div", { className: "qac-text" },
							h("pre", { className: "qac-pre" }, detail.text.length > 4000 ? `${detail.text.slice(0, 4000)}…` : detail.text),
							model.kind === "subagent" && typeof inspect === "function" ? h(ui.Button, { size: "sm", variant: "ghost", onClick: inspect }, t("tool.inspect")) : null);
					case "raw":
						return h("pre", { className: "qac-pre", "data-raw": "" }, detail.text.length > 4000 ? `${detail.text.slice(0, 4000)}…` : detail.text);
					default:
						return null;
				}
			}
			return function QiaoToolRow(props) {
				const { toolName, block, cwd, home, openFile, loadImage, inspect, useDisclosure } = props;
				const disclosure = typeof useDisclosure === "function" ? useDisclosure() : null;
				const linkClick = externalLinkClick(useDelegate()?.openExternalLink);
				const model = toolModel(toolName, block, { cwd, home, lang: t("tool.lang") });
				if (model === null) return null;
				const expanded = disclosure?.expanded === true;
				const expandable = model.detail !== null;
				const toggle = () => {
					if (expandable) disclosure?.toggle();
				};
				/** 文件名 / 搜索词：一个细边框的小框（qiao-ui Tag），文件可点开。 */
				const chip = (slot) => {
					if (slot === void 0) return null;
					if (Array.isArray(slot.list)) return slot.list.map(chip);
					if (slot.key !== void 0 || slot.label === "") return null;
					const open = slot.path === void 0 || typeof openFile !== "function" ? void 0 : (event) => {
						event.stopPropagation();
						openFile(slot.path, slot.line === void 0 ? void 0 : { line: slot.line });
					};
					return h(ui.Tag, { key: slot.path ?? slot.label, size: "sm", outline: true, className: "qac-chip", title: slot.title, onClick: open }, slot.label);
				};
				/** 灰字补充（「· src」「· 子任务的说明」）：项目根目录不写。 */
				const aside = (text) => text === void 0 || text === null || text === "" ? null : h("span", { key: "aside", className: "qac-aside" }, `· ${text}`);
				const where = model.slots.where;
				const url = model.slots.url;
				const slots = {
					file: chip(model.slots.file),
					where: where === void 0 || where.key !== void 0 ? null : aside(where.label),
					query: model.slots.query === void 0 || model.slots.query === "" ? null
						: model.kind === "webSearch" ? aside(model.slots.query)
						: h(ui.Tag, { key: "query", size: "sm", outline: true, className: "qac-chip", title: model.slots.query }, model.slots.query),
					url: url === void 0 || url.label === "" ? null : url.href
						? h(ui.Link, { key: "url", tone: "muted", className: "qac-chip qac-chip-link", href: url.href, external: true, title: url.href, onClick: linkClick(url.href) }, url.label)
						: h(ui.Tag, { key: "url", size: "sm", outline: true, className: "qac-chip" }, url.label),
					task: aside(model.slots.task),
					title: model.slots.title ?? null
				};
				const text = fillTemplate(t(model.line), slots).filter((part) => part !== null && part !== "");
				const meta = model.meta === null ? null
					: model.meta.key !== void 0 ? t(model.meta.key, model.meta)
					: h(react.Fragment, null, model.meta.added > 0 || model.meta.removed === 0 ? h("span", { className: "qac-plus" }, `+${model.meta.added}`) : null, model.meta.removed > 0 ? h("span", { className: "qac-minus" }, `−${model.meta.removed}`) : null);
				return h("div", { className: "qac-act", "data-qiao-chat": "tool", "data-tool-kind": model.kind, "data-state": model.state, "data-open": expanded || void 0, "data-expandable": expandable || void 0 },
					h("div", { className: "qac-act-row", onClick: toggle },
						// 状态圈：完成是带勾的圈，进行中 / 停了是空心圈（CSS 画），出错是提醒。
						h("span", { className: "qac-st", "data-state": model.state, "aria-hidden": "true" }, model.state === "done" ? h(I.Ok) : model.state === "error" ? h(I.Warn) : null),
						h("span", { className: "qac-act-tx" }, ...text),
						// 行尾只放一句短的动作 + 一个限宽的对象）。有说明写说明，没有才写命令（等宽、限宽、省略）。
						model.kind === "shell" && model.note ? h("span", { className: "qac-aside qac-note", title: model.command }, `· ${model.note}`)
							: model.kind === "shell" && model.command !== "" ? h("span", { className: "qac-cmd", title: model.command },
								h("span", { className: "qac-cmd-tx" }, `· ${model.command}`)) : null,
						model.why === null ? null : h("span", { className: "qac-act-why" }, t(model.why.why, model.why.params)),
						meta === null ? null : h("span", { className: "qac-act-meta", "data-lines": model.meta.key === void 0 || void 0 }, meta),
						expandable ? h(ui.IconButton, { size: "sm", variant: "ghost", className: "qac-act-chev", label: t(expanded ? "tool.collapse" : "tool.expand"), icon: h(expanded ? I.ChevronUp : I.ChevronDown), "aria-expanded": expanded, onClick: (event) => {
							event.stopPropagation();
							toggle();
						} }) : null),
				expanded && expandable ? h("div", { className: "qac-act-body" }, h(Detail, { model, openFile, loadImage, inspect, cwd, home, linkClick })) : null);
			};
		}
		//#endregion

		//#region 用户消息（user / steering 节点）
		/** 同 dsh MessageItem 的 contentParts：文字连起来，图片 / 文件进附件，其余原样交给工厂。 */
		function contentParts(content) {
			const texts = [];
			const attachments = [];
			const rest = [];
			for (const block of content ?? []) {
				if (block?.type === "text" && typeof block.text === "string") texts.push(block.text);
				else if (block?.type === "image" && block.attachment !== void 0) attachments.push({ type: "image", image: { attachment: block.attachment } });
				else if (block?.type === "file" && block.attachment !== void 0) attachments.push({ type: "file", file: block.attachment });
				else rest.push(block);
			}
			return { text: texts.join(""), attachments, rest };
		}
		/** 工厂 conversation.chat.user.content 的入参（同 dsh UserStyleBubble）：引用、@文件、密钥遮罩、技能、标注卡都走它。 */
		function userContentProps(data, loadImage) {
			const parts = contentParts(data?.content);
			const content = { text: parts.text, attachments: parts.attachments, extraBlocks: parts.rest, ...(data?.referenceLabels === void 0 ? {} : { referenceLabels: data.referenceLabels }) };
			const facts = { ...(data?.referenceLabels === void 0 ? {} : { sessionLabels: data.referenceLabels }), ...(data?.skillNames === void 0 ? {} : { skillNames: data.skillNames }) };
			return { content, loadImage, facts, interactive: true };
		}
		/** 用户消息的入参里拿出引用：{ props（正文去掉引用）, refs }。没有引用服务时原样。 */
		function splitUserRefs(props, refsKit) {
			if (refsKit === null || typeof refsKit?.split !== "function") return { props, refs: [] };
			const { body, refs } = refsKit.split(props.content.text);
			if (refs.length === 0) return { props, refs };
			return { props: { ...props, content: { ...props.content, text: body } }, refs };
		}
		const clockOf = (time) => {
			if (typeof time !== "number" || !Number.isFinite(time)) return "";
			const date = new Date(time);
			return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
		};
		/** 长消息折叠（用户 12-08）：气泡超过 FOLD_AT 才折，折到 FOLD_TO 高、底部渐隐；差一点点的不折，免得只藏一两行。 */
		const FOLD_AT = 360;
		const FOLD_TO = 280;
		function createUserMessage({ t }) {
			return function QiaoUserMessage({ node, renderFactorySlot, loadImage, sessionId }) {
				const data = node.data ?? {};
				// 末尾的引用卡片（dsh-qiao-composer 的 qiao.refs，<qiao-ref>）：先从正文里拿出来，画在气泡下面（同 Bot 页）。
				// 不拿的话 dsh 的工厂把输入框发来的「> <qiao-ref…>」当成普通引用块，显示原文。
				const refsKit = globalThis[Symbol.for("qiao.refs")] ?? null;
				const { props, refs } = useMemo(() => splitUserRefs(userContentProps(data, loadImage), refsKit), [data, loadImage, refsKit]);
				const rootRef = useRef(null);
				const [foldable, setFoldable] = useState(false);
				const [open, setOpen] = useState(false);
				// 「展开全部」放在气泡水平正中（用户 12-08）：气泡靠右、宽度不定，按钮按根元素定位，所以量出气泡中线离根元素左边多远。
				// 底边也量（用户 12-08「底部没有边距」：原来按 24px 时间行推算，实际行高随字号变）：气泡底边离根元素底边多远。
				const [place, setPlace] = useState(null);
				// 气泡是 dsh 工厂画的，拿不到组件：量它的 scrollHeight（折起来时也是全文高），宽度变了重量。
				// 在画出来之前量（layout effect）：发出去后本地回显换成这条时不先摊开一下再折（用户 12-08）。
				useLayoutEffect(() => {
					const root = rootRef.current;
					const bubble = root?.querySelector("[data-message-bubble]");
					if (bubble === null || bubble === void 0) return;
					const check = () => {
						setFoldable(bubble.scrollHeight > FOLD_AT);
						if (typeof bubble.getBoundingClientRect !== "function" || typeof root.getBoundingClientRect !== "function") return;
						const box = bubble.getBoundingClientRect();
						const outer = root.getBoundingClientRect();
						const x = Math.round(box.left - outer.left + box.width / 2);
						const y = Math.round(outer.bottom - box.bottom);
						setPlace((prev) => prev !== null && prev.x === x && prev.y === y ? prev : { x, y });
					};
					check();
					if (typeof ResizeObserver !== "function") return;
					const observer = new ResizeObserver(check);
					observer.observe(bubble);
					return () => observer.disconnect();
				}, [props]);
				return h("div", {
					ref: rootRef,
					className: "qac-user",
					"data-qiao-chat": node.kind,
					"data-qac-fold": foldable ? (open ? "open" : "closed") : void 0,
					style: foldable && place !== null ? { "--qac-fold-x": `${place.x}px`, "--qac-fold-y": `${place.y}px` } : void 0,
					// dsh 的 turn-tail 定位靠它（插入的那一批的第一条）。
					"data-chat-steering-batch": node.kind === "steering" && data.batchStart === true ? "start" : void 0
				},
					typeof renderFactorySlot === "function" && (refs.length === 0 || props.content.text !== "" || props.content.attachments.length > 0) ? renderFactorySlot("conversation.chat.user.content", props) : null,
					refs.length > 0 && refsKit !== null ? h("div", { className: "qac-user-refs" }, h(refsKit.RefRow, { refs, where: { session: sessionId } })) : null,
					foldable ? h(ui.Button, { variant: "ghost", size: "xs", className: "qac-user-fold", iconRight: h(open ? I.ChevronUp : I.ChevronDown), "aria-expanded": open, onClick: () => setOpen((value) => !value) }, t(open ? "user.collapse" : "user.expand")) : null,
					h("div", { className: "qac-user-acts" },
						h("span", { className: "qac-user-time" }, clockOf(data.time)),
						props.content.text === "" ? null : h(ui.CopyButton, { text: props.content.text, label: t("user.copy") })));
			};
		}
		//#endregion

		//#region 思考（conversation.chat.reasoning.body，priority 50）
		/** 展开后的思考：左侧细线 + 灰字，正文仍用 dsh 的 reasoning.content 工厂画 markdown。思考行本身（标题、展开钮）是 dsh 的。 */
		function QiaoThinking({ text, running, renderFactorySlot }) {
			return h("div", { className: "qac-think", "data-qiao-chat": "thinking", "data-running": running || void 0 },
				typeof renderFactorySlot === "function" ? renderFactorySlot("conversation.chat.reasoning.content", { text, running }) : h("div", { className: "qac-pre" }, text));
		}
		//#endregion

		//#region 代码块（conversation.chat.markdown.fence 通配层）
		/** 信息串里的文件名：title="a.ts"、file=a.ts，或第一个像路径的词。 */
		function fenceLabel(lang, meta) {
			const text = typeof meta === "string" ? meta : "";
			const quoted = /\b(?:title|file|filename|path)\s*=\s*(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(text);
			if (quoted) return quoted[1] ?? quoted[2] ?? quoted[3];
			const word = text.split(/\s+/).find((part) => /[./\\]/.test(part) && !part.includes("="));
			if (word) return word;
			return typeof lang === "string" && lang !== "" ? lang : null;
		}
		const DIFF_LANGS = new Set(["diff", "patch"]);
		function createCodeFrame({ t, primitives }) {
			return function QiaoCodeFrame({ lang, code, streaming, meta, diff }) {
				const label = fenceLabel(lang, meta) ?? t("code.label");
				const body = typeof primitives?.CodeBlock === "function"
					// dsh 的 CodeBlock 只当正文用（shiki 高亮、diff 着色、行号）；头部换成 qiao-ui 的（文件名 / 语言、复制）。
					? h(primitives.CodeBlock, { code: `${code}\n`, lang, streaming, diff: diff === true, showHeader: false, lineNumbers: diff !== true && code.includes("\n") })
					: h("pre", { className: "qac-pre" }, code);
				return h("div", { className: "qac-code", "data-qiao-chat": "code", "data-lang": lang || void 0 },
					h("div", { className: "qac-code-head" },
						h("span", { className: "qac-code-label", title: label }, label),
						h("span", { className: "qac-sp" }),
						streaming ? null : h(ui.CopyButton, { text: code })),
					h("div", { className: "qac-code-body" }, body));
			};
		}
		/**
		 * 这些语言交给 dsh 按语言注册的层（props.children）：math 是公式；action-card 是回答下推荐卡片的数据
		 * （dsh 0.3.0 dsh-client-ui-action-cards 按 key 注册的层把它藏起来，卡片画在回答末尾），不能当代码块显示。
		 */
		const DSH_FENCES = new Set(["math", "action-card"]);
		/** 内层（order 0）：普通语言。dsh 的 math / diff / patch 精确层和第三方的按语言层都在外面，照旧生效。 */
		function createFenceLayer(Frame) {
			return function QiaoFence(props) {
				if (DSH_FENCES.has(props.lang)) return props.children ?? null;
				return h(Frame, { lang: props.lang, code: props.code, streaming: props.streaming, meta: props.meta });
			};
		}
		/** 外层（order 负数，P0 ④）：只接 diff / patch，给它们同样的头；其余语言原样往里走。 */
		function createDiffFenceLayer(Frame) {
			return function QiaoDiffFence(props) {
				if (!DIFF_LANGS.has(props.lang)) return props.children ?? null;
				return h(Frame, { lang: props.lang, code: props.code, streaming: props.streaming, meta: props.meta, diff: true });
			};
		}
		//#endregion

		//#region dsh 文案（chat 命名空间）的改写
		/**
		 * 组头（两段回复之间那一组）不是 slot，只能改文案：进行中一律「正在执行中」（秒数由 watchGroups 补上），
		 * 收起后有工具调用时 watchGroups 换成「执行工具 N 次」，没有工具（只有思考）时用这里改写的「已思考」等。
		 * 做法同 dsh-qiao-brand：包住 locale 运行时原型上的 lookup。思考行的标题 message.think 也在这里改成「已思考」。
		 * 键 → 本插件的字典键。
		 */
		const RUNNING_ACTIVITIES = ["thinking", "read", "readImage", "write", "search", "edit", "commands", "code", "webSearch", "webFetch", "subagents", "plan", "tools"];
		const CHAT_TEXT = {
			// 准备阶段没有 thinking（dsh 用 prepare.tools 代替）。
			...Object.fromEntries(RUNNING_ACTIVITIES.flatMap((activity) => [[`message.stepProcess.${activity}`, "group.running"], ...(activity === "thinking" ? [] : [[`message.stepProcess.prepare.${activity}`, "group.running"]])])),
			"message.stepProcess.questions": "group.questions",
			"message.stepProcess.done.thinking": "group.done.thinking",
			"message.stepProcess.done.readImage": "group.done.readImage",
			"message.stepProcess.done.edit": "group.done.edit",
			"message.stepProcess.done.commands": "group.done.commands",
			"message.stepProcess.done.code": "group.done.code",
			"message.stepProcess.done.webFetch": "group.done.webFetch",
			"message.stepProcess.done.subagents": "group.done.subagents",
			"message.stepProcess.done.questions": "group.done.questions",
			"message.stepProcess.done.tools": "group.done.tools",
			"message.think": "think.done"
		};
		/**
		 * @param locale - ctx.locale（LocaleRuntime 实例）。
		 * @returns 撤销函数；运行时没有 lookup 时什么都不做，返回 null。
		 */
		function rewriteChatText(locale) {
			const proto = locale === null || typeof locale !== "object" ? null : Object.getPrototypeOf(locale);
			if (proto === null || proto === Object.prototype || typeof proto.lookup !== "function") return null;
			const previous = proto.lookup;
			let active = true;
			const wrapped = function(ns, key, chain) {
				if (active && ns === "chat" && Object.hasOwn(CHAT_TEXT, key)) {
					const own = previous.call(this, NS, CHAT_TEXT[key], chain);
					if (typeof own === "string") return own;
				}
				return previous.call(this, ns, key, chain);
			};
			proto.lookup = wrapped;
			return () => {
				active = false;
				// 别的插件（brand）后来又包了一层时不去动它，留着这层透明地往下传。
				if (proto.lookup === wrapped) proto.lookup = previous;
			};
		}
		//#endregion

		//#region 组头的次数和秒数、思考中（dsh 画的，没有 slot）
		/**
		 * dsh 的组头（ChatGroupSeat 的 ProcessGroupHeader）和思考行（ReasoningRow）都画在 dsh-client-ui-chat 包里，没有 slot，
		 * 组头文案函数也不传次数。所以这里只看 DOM 上稳定的 data-* 属性，把要显示的字写进我们自己的属性 `data-qiao-title`，
		 * 由 CSS 的 ::after 画出来（不碰 React 管的节点和文字）：
		 *  - 组头：进行中「正在执行中 · 5秒」（从第一次看到这一组在跑开始计），收起后「执行工具 N 次」（组里工具调用的行数）。
		 *    设置「工作步骤展示」照 dsh 的分档走（presentation-policy 的 liveProcessDetail / stepGrouping）：
		 *    · 标准 / 详细：dsh 在跑的组头上带着正在跑的命令、路径、搜索词（「正在执行中 · npm test」），这里从 dsh 画出来的
		 *      组头字里取出这一段，接在秒数后面：「正在执行中 · 5秒 · npm test」。简洁档 dsh 不带，这里也就没有。
		 *      dsh 算这段时用的是 ChatFlow 传给组头的 usePresentation，所以这里读它画出来的结果，不另外去读设置。
		 *    · 展开 / 收起照 dsh（简洁、标准在跑时收着，点开才看），只有一个例外：设置是巧的「详细」（dsh 存 standard +
		 *      运行中自动展开，见 dsh-qiao-settings 的「工作步骤展示」）时，<html data-qiao-open-running>，组开始跑时
		 *      替用户点一下组头（autoOpenRunning），打开的是 dsh 自己的展开状态：限高 min(400px,50vh)、里面滚动、跟到底、
		 *      再点能收起都是 dsh 原样。用户自己点过的组不再管；跑完时我们打开、用户没碰过的组再点一下收回去（用户 12-03）。
		 *      以前是 CSS 强行撑开（dsh 还当它收着）：点箭头收不起来、也没有限高，一直往下长（用户 12-07）。
		 *    · 收起后的组头 dsh 各档一样（processTitle，按活动种类），这里统一换成「执行工具 N 次」（用户 12-03）。
		 *  - 思考行：进行中的标题写「思考中」（完成的「已思考」走文案改写）。
		 * 拿不到这些属性时（dsh 改了结构），界面退回 dsh 的组头文案，不会坏。dsh-compat 里有对应的锚点。
		 */
		const GROUP_SEL = "[data-step-process]";
		const GROUP_HEADER_SEL = ":scope > div > button[data-process-activity]";
		const GROUP_TOOLS_SEL = ":scope > [data-step-process-body] > [data-step-process-content] > [data-chat-flow-kind='tool-call']";
		const THINK_SEL = "[data-variant='think']";
		/** 分隔点（思考行收起时标题后面那个点）：它前面那个元素就是标题。dsh 的流光会再画一份，两份都要标。 */
		const THINK_SEP_SEL = "[data-disclosure-row] [data-shimmer-decoration]";
		const TITLE_ATTR = "data-qiao-title";
		/** 在跑的组（组头有流光）。「详细」档时 CSS 据此展开（见上）。 */
		const RUNNING_ATTR = "data-qiao-running";
		/** dsh 组头标题里活动名和正在跑的内容之间的分隔（chat 命名空间 message.turnProcess.separator，各语言都是这个）。 */
		const DETAIL_SEPARATOR = " · ";

		/** 「5秒」「1分5秒」。 */
		function formatElapsed(ms, t) {
			const total = Math.max(0, Math.floor(ms / 1000));
			return total < 60 ? t("time.seconds", { s: total }) : t("time.minutes", { m: Math.floor(total / 60), s: total % 60 });
		}
		/**
		 * 从 dsh 在跑的组头字（「正在执行中 · npm test」，活动名已被 CHAT_TEXT 换成「正在执行中」）里取出正在跑的那一段。
		 * 只有设置是标准 / 详细时 dsh 才带这一段（liveProcessDetail），简洁档没有分隔，取出来是空的。
		 * @param text - dsh 组头标题的文字。
		 * @returns 正在跑的命令 / 路径 / 搜索词；没有时是 ""。
		 */
		function runningDetail(text) {
			const value = typeof text === "string" ? text : "";
			const cut = value.indexOf(DETAIL_SEPARATOR);
			return cut < 0 ? "" : value.slice(cut + DETAIL_SEPARATOR.length).trim();
		}
		/**
		 * 组头写什么。
		 * @param group - `{ running, tools, elapsedMs, detail }`；detail 是 dsh 组头上正在跑的内容（只有标准 / 详细档有）。
		 * @returns 字符串；null 表示用 dsh 自己的组头（收起了但没有工具调用，只有思考）。
		 */
		function groupTitle({ running, tools, elapsedMs, detail = "" }, t) {
			if (running) {
				const label = elapsedMs >= 1000 ? t("group.elapsed", { label: t("group.running"), time: formatElapsed(elapsedMs, t) }) : t("group.running");
				// 秒数在前、内容在后：内容太长时组头末尾省略，秒数一直看得见。
				return detail === "" ? label : t("group.detail", { label, detail });
			}
			return tools > 0 ? t("group.toolCount", { count: tools }) : null;
		}
		function setAttr(el, name, value) {
			if (value === null) {
				if (el.hasAttribute(name)) el.removeAttribute(name);
			} else if (el.getAttribute(name) !== value) el.setAttribute(name, value);
		}
		/**
		 * 扫一遍 scope 里的组和思考行，写上 / 去掉我们的属性。
		 * @param scope - document 或任何有 querySelectorAll 的节点。
		 * @param env - `{ now, starts, t }`；starts 记着每一组（data-chat-group-key）第一次看到在跑的时间，跨重画保留。
		 * @returns `{ running }`：还有在跑的组时要每秒再扫一次。
		 */
		function decorateGroups(scope, { now, starts, t }) {
			let running = false;
			for (const root of scope.querySelectorAll(GROUP_SEL)) {
				const header = root.querySelector(GROUP_HEADER_SEL);
				if (header === null) continue;
				const key = root.getAttribute("data-chat-group-key") ?? "";
				// dsh 的组头在跑时文字有流光（TextShimmer active → [data-shimmer]）。流光那层的第一个子元素是标题本身，
				// 后面那份是装饰用的复本（aria-hidden）。
				const shimmer = header.querySelector("[data-shimmer]");
				const live = shimmer !== null;
				if (live) {
					running = true;
					if (!starts.has(key)) starts.set(key, now);
				} else starts.delete(key);
				const tools = root.querySelectorAll(GROUP_TOOLS_SEL).length;
				setAttr(root, RUNNING_ATTR, live ? "" : null);
				const detail = live ? runningDetail((shimmer.firstElementChild ?? shimmer).textContent) : "";
				setAttr(header, TITLE_ATTR, groupTitle({ running: live, tools, elapsedMs: live ? now - starts.get(key) : 0, detail }, t));
			}
			for (const row of scope.querySelectorAll(THINK_SEL)) {
				const title = row.getAttribute("data-state") === "running" ? t("think.running") : null;
				for (const sep of row.querySelectorAll(THINK_SEP_SEL)) {
					const el = sep.previousElementSibling;
					if (el !== null && el !== void 0) setAttr(el, TITLE_ATTR, title);
				}
			}
			return { running };
		}
		/** 「详细」档：<html> 上的这个属性（dsh-qiao-settings 写）。 */
		const OPEN_RUNNING_ATTR = "data-qiao-open-running";
		/**
		 * 「详细」档：在跑的组第一次看到时点一下组头，打开 dsh 自己的展开（限高、里面滚动、跟到底、能收起都照 dsh）。
		 * 每组只自动打开一次：用户收起后不再打开。跑完时，我们打开的、用户没点过的、还开着的组再点一下收回去。
		 * @param scope - document 或任何有 querySelectorAll 的节点。
		 * @param state - `{ seen, opened, shut }`（都是 Set，跨扫描保留）：seen 已经处理过的组 key；opened 我们打开、用户还没碰过的；
		 *   shut 跑完被我们收回去的（又跑起来时再打开）。
		 * @param enabled - 是不是「详细」档。关着时不打开新的组，已打开的跑完照样收回去。
		 */
		/**
		 * 代点组头，焦点不跟着走：dsh 的组头点击时会 focus() 自己（ChatGroupSeat.tsx），代点也一样，于是回车发送后
		 * 焦点从输入框跳到「正在执行中」上，画出焦点框，接着打字也打不进输入框（用户 12-08 截图）。点完把焦点还回去：
		 * 原来在别处（输入框）就还给它，原来没有焦点就让组头失焦。拿不到 document（测试的假元素）时只点。
		 */
		function clickKeepingFocus(header) {
			const doc = header.ownerDocument ?? globalThis.document;
			const before = doc?.activeElement ?? null;
			header.click();
			if (doc == null || before === header || doc.activeElement !== header) return;
			if (before !== null && before !== doc.body && before.isConnected !== false && typeof before.focus === "function") before.focus({ preventScroll: true });
			else header.blur?.();
		}
		function autoOpenRunning(scope, state, enabled) {
			for (const root of scope.querySelectorAll(GROUP_SEL)) {
				const header = root.querySelector(GROUP_HEADER_SEL);
				const key = root.getAttribute("data-chat-group-key") ?? "";
				if (header === null || key === "") continue;
				const live = header.querySelector("[data-shimmer]") !== null;
				const open = header.getAttribute("aria-expanded") === "true";
				if (live) {
					// 跑完被我们收回去后又跑起来（两步之间流光熄了一下）：再打开。
					const again = state.shut.delete(key);
					if (!enabled || (state.seen.has(key) && !again)) continue;
					state.seen.add(key);
					if (!open) {
						clickKeepingFocus(header);
						state.opened.add(key);
					}
				} else if (state.opened.delete(key) && open) {
					clickKeepingFocus(header);
					state.shut.add(key);
				}
			}
		}
		/** 刚发出去、还没落进记录的本地回显（dsh 自己画的 PendingSubmissionBubble / 插话的 PendingSteeringBubble，不经过我们的消息行）。 */
		const ECHO_SEL = "[data-submission-echo],[data-pending-steering]";
		const ECHO_FOLD_ATTR = "data-qac-echo-fold";
		/**
		 * 回显也按长消息折起来（用户 12-08「刚发出去时还是展开的」）：只标一个属性，样式和正式消息一样限高、渐隐；
		 * 不放「展开全部」（回显很快换成正式消息，那条有按钮）。
		 */
		function foldEchoes(scope) {
			for (const row of scope.querySelectorAll?.(ECHO_SEL) ?? []) {
				const bubble = row.querySelector?.("[data-message-bubble]");
				const long = bubble != null && bubble.scrollHeight > FOLD_AT;
				if (long !== row.hasAttribute(ECHO_FOLD_ATTR)) {
					if (long) row.setAttribute(ECHO_FOLD_ATTR, "");
					else row.removeAttribute(ECHO_FOLD_ATTR);
				}
			}
		}
		/**
		 * 盯着页面：DOM 一变（新的行、流光开关）就晚一点扫一遍；有在跑的组时每秒扫一次（秒数）。没在跑、没变化时什么都不做。
		 * @returns 撤销函数：停掉观察和计时，去掉写上去的属性。
		 */
		function watchGroups(t, env = globalThis) {
			const doc = env.document;
			const Observer = env.MutationObserver;
			if (doc?.body === undefined || doc.body === null || typeof Observer !== "function") return () => {};
			const starts = new Map();
			const opens = { seen: new Set(), opened: new Set(), shut: new Set() };
			let timer = null;
			let ticker = null;
			let stopped = false;
			const run = () => {
				timer = null;
				if (stopped) return;
				const { running } = decorateGroups(doc, { now: Date.now(), starts, t });
				foldEchoes(doc);
				autoOpenRunning(doc, opens, doc.documentElement?.hasAttribute?.(OPEN_RUNNING_ATTR) === true);
				if (running && ticker === null) ticker = setInterval(run, 1000);
				else if (!running && ticker !== null) {
					clearInterval(ticker);
					ticker = null;
				}
			};
			const schedule = () => {
				if (timer === null && !stopped) timer = setTimeout(run, 100);
			};
			// 新挂上来的组（切回一个会话、翻出更早的回合）当场改标题：MutationObserver 的回调在下一帧画出来之前跑，
			// 等 100ms 的话先露出 dsh 的「已搜索网页并运行命令」再跳成「执行工具 2 次」（用户 12-03）。其余变化照旧合并晚一点扫。
			// 刚发出去的回显也当场折（不然先摊开 100ms 再折）。
			const addsGroup = (records) => records.some((record) => record.type === "childList" && Array.from(record.addedNodes ?? []).some((node) => node?.nodeType === 1 && (node.matches?.(GROUP_SEL) || node.querySelector?.(GROUP_SEL) != null || node.matches?.(ECHO_SEL) || node.querySelector?.(ECHO_SEL) != null)));
			const observer = new Observer((records) => {
				if (!stopped && Array.isArray(records) && addsGroup(records)) {
					if (timer !== null) clearTimeout(timer);
					run();
				} else schedule();
			});
			// 只听 dsh 的属性（流光、行状态、收起）和增删节点；我们自己写的 data-qiao-* 不在里面，不会自己触发自己。
			observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-shimmer", "data-state", "hidden"] });
			// 用户自己点了组头（展开或收起）：这组以后都听用户的，跑完也不替他收。我们代点的 click() 不是 isTrusted。
			const onClick = (event) => {
				if (event?.isTrusted !== true) return;
				const root = event.target?.closest?.(GROUP_SEL);
				if (root == null || event.target.closest(`${GROUP_SEL} > div > button[data-process-activity]`)?.closest(GROUP_SEL) !== root) return;
				const key = root.getAttribute("data-chat-group-key") ?? "";
				opens.opened.delete(key);
				opens.shut.delete(key);
			};
			doc.addEventListener?.("click", onClick, true);
			schedule();
			return () => {
				stopped = true;
				observer.disconnect();
				doc.removeEventListener?.("click", onClick, true);
				if (timer !== null) clearTimeout(timer);
				if (ticker !== null) clearInterval(ticker);
				for (const el of doc.querySelectorAll(`[${TITLE_ATTR}]`)) el.removeAttribute(TITLE_ATTR);
				for (const el of doc.querySelectorAll(`[${RUNNING_ATTR}]`)) el.removeAttribute(RUNNING_ATTR);
				for (const el of doc.querySelectorAll(`[${ECHO_FOLD_ATTR}]`)) el.removeAttribute(ECHO_FOLD_ATTR);
			};
		}
		//#endregion


		//#region 样式
		// 只做布局，颜色、圆角都用 qiao-ui 令牌。接管卡和出错卡的宽度跟输入框卡片对齐（dsh 的 --dsh-composer-* 变量）。
		/** dsh「回到底部」按钮外面那层：消息列表根（.root，含 [data-chat-turn-spacer]）的下一个兄弟。 */
		const TO_BOTTOM_SLOT = "[data-conversation-scroll] div:has(>div>[data-chat-turn-spacer])+div";
		/** 向下箭头（Lucide arrow-down），给 mask 用。 */
		const ARROW_DOWN = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>')}")`;
		/** 把 qiao-ui 的线性图标（Icons.X.paths / sw / vb）画成 mask 用的 SVG 地址，dsh 画的行首图标换成同一个图形。 */
		// 画布用图标自己的 box：qiao-ui 有的图标四边留白（Ok 是 Lucide 的 circle-check，pad 2 → -2 -2 28 28），只按 vb 画会比
		// 同一个图标组件画的大一圈（用户 12-14：dsh 画的行和 Qiao 画的行，前面的勾大小不一样）。
		function iconMask(Icon) {
			if (Icon === null || (typeof Icon !== "function" && typeof Icon !== "object") || !Array.isArray(Icon.paths)) return "none";
			const attrs = (props) => Object.entries(props).map(([key, value]) => ` ${key}="${value}"`).join("");
			const body = Icon.paths.map((part) => typeof part === "string" ? `<path d="${part}"/>` : `<${part[0]}${attrs(part[1])}/>`).join("");
			const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${Icon.box ?? `0 0 ${Icon.vb ?? 16} ${Icon.vb ?? 16}`}" fill="none" stroke="black" stroke-width="${Icon.sw ?? 1.5}" stroke-linecap="round" stroke-linejoin="round">${body.replace(/currentColor/g, "black")}</svg>`;
			return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
		}
		const OK_MASK = iconMask(I.Ok);
		const WARN_MASK = iconMask(I.Warn);
		const CHEVRON_MASK = iconMask(I.ChevronDown);
		/** dsh 自己画的过程行：没顶替的工具行和思考行，按状态分。 */
		const STEP_ROWS = ":is([data-chat-flow] [data-tool][data-state],[data-variant=think])";
		const STEP_DONE = ":is([data-chat-flow] [data-tool][data-state=ok],[data-variant=think][data-state=ok])";
		const STEP_FAILED = "[data-chat-flow] [data-tool][data-state=error]";
		/** 这一行自己的那一排（DisclosureRow 的根 > 头 > 排），不连带展开后里面别的行。 */
		const STEP_ROW = ">*>[data-disclosure-header]>[data-disclosure-row]";
		const STEP_PENDING = ":is([data-chat-flow] [data-tool]:is([data-state=running],[data-state=preparing],[data-state=stopped]),[data-variant=think][data-state=running])";
		const CSS = "button[data-process-activity]:focus-visible{outline:none}" +
			"button[data-process-activity]:focus-visible:not([data-qiao-pointer-focus]){outline:2px solid var(--qu-primary);outline-offset:2px;border-radius:var(--qu-r-sm)}" +
			".qch-seat{box-sizing:border-box;width:100%;padding:0 var(--dsh-composer-side-clearance,0px) var(--qu-s-4);outline:none}" +
			".qch-card{box-sizing:border-box;width:100%;max-width:var(--dsh-composer-card-max-width,776px);margin:0 auto}" +
			".qch-ic{display:grid;place-items:center;color:var(--qu-ind-warn)}" +
			".qch-ic[data-tone=primary]{color:var(--qu-primary)}" +
			".qch-foot{display:flex;align-items:center;gap:var(--qu-s-2);width:100%}" +
			".qch-sp,.qch-feedback{flex:1;min-width:0}" +
			".qch-feedback{color:var(--qu-muted);font-size:var(--qu-fs-sm)}" +
			".qch-reason{margin:0 0 var(--qu-s-2);color:var(--qu-fg);overflow-wrap:anywhere}" +
			".qch-approval-body{max-height:40vh;overflow:auto}" +
			".qch-head-extra{display:flex;align-items:center;gap:var(--qu-s-1)}" +
			".qch-status{color:var(--qu-muted);font-size:var(--qu-fs-sm);white-space:nowrap}" +
			".qch-q-title{display:inline-flex;align-items:center;gap:var(--qu-s-2);flex-wrap:wrap}" +
			".qch-opt-title{display:inline-flex;align-items:center;gap:var(--qu-s-2)}" +
			".qch-question-body{display:flex;flex-direction:column;gap:var(--qu-s-2);max-height:45vh;overflow:auto}" +
			".qch-detail{margin:0;color:var(--qu-muted);white-space:pre-wrap;overflow-wrap:anywhere}" +
			".qch-pager{display:flex;align-items:center;gap:var(--qu-s-1)}" +
			// 出错卡：在 conversation.input.dock 里，宽度公式同 dsh-qiao-account 的额度横幅（两条在同一位置时对齐）。
			// 出错卡（参考 ref-error-card.jpg，用户 12-03「样式优化一下」）：和输入卡同宽、同圆角，白底细边、不加投影；
			// 下一步那句灰字；「详细信息」是一行小灰字（不是整宽的折叠头），和正文左对齐。类名写两遍，不靠和 qiao-ui 样式表的先后。
			// 输入框右边的「继续」（createContinueButton，在 conversation.input.right 里）：把它所在那一栏（dsh 的 standardControls，
			// 还有中间可能的包装层）摊平成 display:contents，它就成了右边那一行的直接成员，order 排到最后，正好是主按钮的位置；
			// dsh 那颗主按钮（总带 aria-busy，这时是灰着的发送）同时藏掉。dsh 的 Tooltip 是 cloneElement，没有外包一层。
			// 正在展开的语音输入（standardControls 带 hidden）时不摊平、也不藏 dsh 的主按钮，照旧是 dsh 的样子。
			"[data-composer-card] div:not([hidden]):has(>[data-slot=\"conversation.input.right\"] .qch-go)," +
			"[data-slot=\"conversation.input.right\"] :has(>.qch-go){display:contents}" +
			".qch-go{order:1;display:inline-flex;flex:none}" +
			// 实心三角在 toolbar 档被压成 14px，看着太小（用户 12-03）：放到 22px（dsh 自己那颗是 16×1.5）。
			".qch-go .qu-btn svg{width:22px;height:22px}" +
			// 点了「继续」那一瞬间 dsh 已经画出停止方块（它的状态先到），我们这颗还在转圈：两颗并排把左边顶开（用户 12-03 截图）。
			// 停止方块一出来就藏掉「继续」。
			"[data-composer-card]:has(button:not(.qu-btn):not([aria-busy])>svg>rect[rx=\"3\"]) .qch-go{display:none}" +
			"[data-composer-card]:has(div:not([hidden])>[data-slot=\"conversation.input.right\"] .qch-go) button[aria-busy]:not(.qu-btn){display:none}" +
			".qch-err-dock{box-sizing:border-box;width:calc(100% - 2 * var(--dsh-composer-side-clearance,0px));max-width:var(--dsh-composer-card-max-width,776px);margin:0 auto var(--qu-s-2)}" +
			".qch-err.qch-err{padding:12px 12px 12px 14px;border-radius:var(--qu-r-2xl);background:var(--qu-surface);box-shadow:inset 0 0 0 1px var(--qu-border);line-height:var(--qu-lh-sm)}" +
			".qch-err-ic{display:grid;place-items:center;color:var(--qu-ind-warn)}" +
			".qch-err-ic[data-kind=cut]{color:var(--qu-muted)}" +
			".qch-err .qu-notice-title{font-weight:var(--qu-fw-semibold)}" +
			".qch-err-next{margin-top:2px;color:var(--qu-muted)}" +
			".qch-err-details{margin-top:var(--qu-s-1)}" +
			".qch-err-details .qu-collapse-head.qu-collapse-head{width:auto;min-height:0;padding:2px 4px 2px 0;gap:2px;font-size:var(--qu-fs-xs);color:var(--qu-subtle);background:none}" +
			".qch-err-details .qu-collapse-head.qu-collapse-head:hover{color:var(--qu-muted)}" +
			".qch-err-details .qu-collapse-title{font-weight:400}" +
			".qch-err-details .qu-collapse-chev{width:12px;height:12px}" +
			".qch-err-details[data-open]>.qu-collapse-panel>.qu-collapse-inner.qu-collapse-inner{padding:4px 0 0}" +
			".qch-err-raw{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font-family:var(--qu-font-mono);font-size:var(--qu-fs-xs);color:var(--qu-muted);max-height:120px;overflow:auto}" +
			".qch-fail-row{display:flex;align-items:center;gap:var(--qu-s-2);margin:var(--qu-s-1) 0;color:var(--qu-subtle);font-size:var(--qu-fs-sm)}" +
			".qch-fail-dot{width:6px;height:6px;border-radius:50%;background:var(--qu-border-strong)}" +
			// ── 消息列表（P1）：只认 dsh 的 data-* 属性，不认哈希类名 ──
			// 活动行：高度、字号跟 dsh 的工具行一样（24px + 字号设置的增量），没顶替的工具行和它们排在一起不跳。
			".qac-act{display:flex;flex-direction:column;min-width:0}" +
			// 等宽内容（命令、输出、搜到的行、路径、文件名小框、代码块头）跟设置「代码字体 / 代码字号」走：用 dsh 工具行用的
			// 那一档（--dsw-font-markdown-code-block-small：字号 = 代码字号，默认 11px；行高 16px + 增量），字体是 dsh 的代码字体。
			// 只在本插件的行里改：--qu-font-mono 在这几个容器上换成 dsh 的代码字体，里面 qiao-ui 的 CodeBlock 也跟着；qiao-ui 全局不动。
			// 拿不到 dsh 的变量时（主题没加载）退回 qiao-ui 的等宽字体和 11px。--qu-font-mono 的退路写字面值，不能引用自己。
			".qac-act,.qac-code,.qac-think{--qac-mono:var(--ds-font-family-code,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace);--qac-code-size:var(--dsw-font-markdown-code-block-small-font-size,var(--dsh-code-font-size,11px));--qac-code-lh:var(--dsw-font-markdown-code-block-small-line-height,calc(16px + var(--dsh-code-font-delta,0px)));--qu-font-mono:var(--qac-mono)}" +
			// qiao-ui 的 CodeBlock 正文写死 12px / 1.65：终端输出、读到的行在这里换成代码字号。
			".qac-act .qu-codeblock-pre{font-size:var(--qac-code-size);line-height:var(--qac-code-lh)}" +
			".qac-act-row{display:flex;align-items:center;gap:6px;min-width:0;min-height:calc(24px + var(--dsh-content-font-delta,0px));color:var(--qu-muted);font-size:var(--dsh-content-font-size-secondary,var(--qu-fs-sm));line-height:calc(24px + var(--dsh-content-font-delta,0px));transition:color var(--qu-dur)}" +
			".qac-act[data-expandable]>.qac-act-row{cursor:pointer}" +
			".qac-act[data-expandable]>.qac-act-row:hover{color:var(--qu-fg)}" +
			// 状态圈：完成是 qiao-ui 的 Ok（带勾的圈，绿），进行中 / 停了是空心圈，出错是提醒（黄）。
			".qac-st{flex:none;display:inline-flex;align-items:center;justify-content:center;width:calc(16px + var(--dsh-content-font-delta,0px));height:calc(16px + var(--dsh-content-font-delta,0px));color:var(--qu-ok)}" +
			".qac-st svg{width:14px;height:14px}" +
			".qac-st[data-state=error]{color:var(--qu-ind-warn)}" +
			".qac-st:is([data-state=running],[data-state=stopped])::before{content:\"\";box-sizing:border-box;width:11px;height:11px;border-radius:50%;border:1.25px solid var(--qu-subtle)}" +
			// 动词 + 小框：一行，放不下时整行省略。
			".qac-act-tx{flex:0 1 auto;display:inline-flex;align-items:center;gap:6px;min-width:0;overflow:hidden;white-space:nowrap}" +
			".qac-chip{flex:0 1 auto;min-width:0;max-width:22em;font-family:var(--qac-mono);font-size:var(--qac-code-size);color:var(--qu-muted)}" +
			".qac-chip .qu-tag-main{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
			".qac-chip:not(.qu-tag){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
			".qac-chip-link.qac-chip-link{display:inline-block;padding:0 6px;border:1px solid var(--qu-border);border-radius:var(--qu-r-sm);line-height:18px;text-decoration:none}" +
			".qac-chip-link .qu-link-ext{display:none}" +
			".qac-aside{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--qu-subtle)}" +
			// 命令：一个小菱形标记 + 灰色等宽的命令本身，单行省略。
			".qac-cmd{flex:0 1 auto;display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:50%;overflow:hidden}" +
			".qac-note{white-space:nowrap;max-width:60%}" +
			// 命令很长时只压命令（末尾省略号），「终端命令」几个字不让：两边原来一起按比例缩，标签被截成「终端徻」（用户 12-03）。
			".qac-act[data-tool-kind=shell] .qac-act-tx{flex-shrink:0}" +
			".qac-cmd-tx{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-family:var(--qac-mono);font-size:var(--qac-code-size);color:var(--qu-subtle)}" +
			".qac-act-why{flex:0 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--qu-subtle)}" +
			".qac-act-why::before{content:\"·\";margin-right:6px}" +
			// 右侧的数（行数、秒数、处数）只在悬停时出来；改动的 +/- 一直在。
			".qac-act-meta{flex:none;margin-left:auto;padding-left:var(--qu-s-2);color:var(--qu-subtle);font-size:var(--qu-fs-xs);font-variant-numeric:tabular-nums;display:inline-flex;gap:4px}" +
			".qac-act-meta:not([data-lines]){opacity:0;transition:opacity var(--qu-dur)}.qac-act-row:hover .qac-act-meta{opacity:1}" +
			".qac-plus{color:var(--qu-ok-text)}.qac-minus{color:var(--qu-danger-text)}" +
			".qac-act-chev{flex:none;width:20px!important;height:20px!important;min-width:0!important;padding:0!important;opacity:0;transition:opacity var(--qu-dur)}" +
			".qac-act-row:hover .qac-act-chev,.qac-act-chev:focus-visible,.qac-act[data-open] .qac-act-chev{opacity:1}" +
			".qac-act-meta+.qac-act-chev{margin-left:0}.qac-act-row>.qac-act-chev:not(.qac-act-meta~*){margin-left:auto}" +
			".qac-link{color:inherit!important;text-decoration:underline;text-decoration-color:color-mix(in srgb,currentColor 40%,transparent);text-underline-offset:3px;font:inherit;padding:0;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}" +
			".qac-link:hover{color:var(--qu-fg)!important;text-decoration-color:currentColor}" +
			".qac-act-body{margin:2px 0 6px calc(22px + var(--dsh-content-font-delta,0px));min-width:0;font-size:var(--qu-fs-sm)}" +
			".qac-matches{display:flex;flex-direction:column;gap:2px;max-height:260px;overflow:auto;padding:var(--qu-s-2) var(--qu-s-3);border:1px solid var(--qu-border);border-radius:var(--qu-r-lg);background:var(--qu-surface)}" +
			".qac-match-file{display:flex;flex-direction:column;gap:1px;margin-bottom:var(--qu-s-1)}" +
			".qac-match{display:flex;gap:var(--qu-s-2);font-family:var(--qac-mono);font-size:var(--qac-code-size);color:var(--qu-muted);cursor:pointer;white-space:pre;overflow:hidden;text-overflow:ellipsis}" +
			".qac-match:hover{color:var(--qu-fg)}" +
			// 搜到的文件那一行的路径（可点的链接）也是代码字体。
			".qac-match-file>.qac-link{font-family:var(--qac-mono);font-size:var(--qac-code-size)}" +
			".qac-match-n{flex:none;min-width:3ch;text-align:right;color:var(--qu-subtle)}" +
			".qac-match-t{min-width:0;overflow:hidden;text-overflow:ellipsis}" +
			".qac-path{font-family:var(--qac-mono);font-size:var(--qac-code-size);color:var(--qu-muted);overflow:hidden}" +
			".qac-more{color:var(--qu-subtle);font-size:var(--qu-fs-xs)}" +
			".qac-thumbs{display:flex;flex-wrap:wrap;gap:var(--qu-s-2);padding:2px 0}" +
			".qac-thumb{display:block;width:124px;height:78px;object-fit:cover;border-radius:var(--qu-r-md);border:1px solid var(--qu-border);background:var(--qu-surface-2)}" +
			".qac-diff{border:1px solid var(--qu-border);border-radius:var(--qu-r-lg);overflow:hidden;background:var(--qu-bg)}" +
			".qac-diff .md-code-block{margin:0!important;border-radius:0!important;background:transparent!important}" +
			".qac-diff pre{max-height:300px;overflow:auto}" +
			".qac-sources{display:flex;flex-direction:column;gap:var(--qu-s-1)}" +
			".qac-answer{margin:0 0 var(--qu-s-1);color:var(--qu-fg)}" +
			".qac-source{display:flex;flex-direction:column;min-width:0}" +
			".qac-source-snip{color:var(--qu-subtle);font-size:var(--qu-fs-xs);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}" +
			".qac-text{display:flex;flex-direction:column;align-items:flex-start;gap:var(--qu-s-1)}" +
			".qac-pre{margin:0;max-height:240px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-family:var(--qac-mono);font-size:var(--qac-code-size);line-height:var(--qac-code-lh);color:var(--qu-muted);padding:var(--qu-s-2) var(--qu-s-3);border:1px solid var(--qu-border);border-radius:var(--qu-r-lg);background:var(--qu-surface);box-sizing:border-box;width:100%}" +
			// 对话滚动区一直留着滚动条（用户 12-03：切会话时输入框、消息左右跳）。dsh 写了 scrollbar-gutter:stable，但 Qiao 的
			// WebKit 在「总是显示滚动条」时不按它留位置（团队设置页同一个问题，见 dsh-qiao-brand）；轨道透明，没内容时看不出来。
			// 不要 macOS 的橡皮筋回弹（用户 12-03：滚到底再上下滚一点，输入框和统计行跟着上下动）：输入框座位是 sticky bottom:0，
			// 回弹时 WebKit 把它和内容一起拉动。滚到头就停。
			// 轨迹、统计这些整页视图（根上有 data-conversation-composer-overlay）自己带滚动条，外层不滚：不强留，
			// 否则外层多一条空轨道，把视图挤窄、里面的滚动条离边 8px，输入框也跟着左移（用户 12-03）。dsh 自己按 auto 处理它们。
			"[data-conversation-scroll][data-conversation-scroll]:not(:has([data-conversation-composer-overlay])){overflow-y:scroll;overscroll-behavior-y:none}" +
			// 「回到底部」（dsh ChatView 的 toBottom，不是 slot；用户 12-03）：放到中间，qiao-ui secondary 圆角矩形图标钮（不用圆形，用户 12-03），图标换成
			// 向下箭头。按钮所在的那一层紧跟在消息列表根（里面有 [data-chat-turn-spacer]）后面，只在没跟到底时出现。
			`${TO_BOTTOM_SLOT}{justify-content:center;padding-left:0;padding-right:0}` +
			ui.skin.css("button", `${TO_BOTTOM_SLOT}>button`, { variant: "secondary", iconOnly: true }) +
			`${TO_BOTTOM_SLOT}>button{--dsw-elevation-stroke-color:transparent;corner-shape:initial;margin-top:calc(-1 * var(--qu-h-md))}` +
			`${TO_BOTTOM_SLOT}>button>svg{display:none}` +
			// 拖左右栏 / 对话宽度时消息列表藏起来了（dsh-qiao-brand 的 data-qiao-width-drag），「回到底部」也一起藏（用户 12-03）。
			`html[data-qiao-width-drag] ${TO_BOTTOM_SLOT}>button{visibility:hidden}` +
			`${TO_BOTTOM_SLOT}>button::before{content:"";width:16px;height:16px;background:currentColor;-webkit-mask:${ARROW_DOWN} center/contain no-repeat;mask:${ARROW_DOWN} center/contain no-repeat}` +
			// dsh 没顶替的工具行（落回 GenericToolCard 等）和思考行（ReasoningRow）：字色、字号和活动行对齐，左边的图标换成同样的
			// 状态圈（图形取 qiao-ui 的 Ok / Warn 图标，见 iconMask）。行首是 DisclosureRow 那一排的第一个子元素（STEP_ROW>:first-child）。
			"[data-chat-flow] [data-tool][data-state]{color:var(--qu-muted)}" +
			`${STEP_ROWS}${STEP_ROW}{color:var(--qu-muted);font-size:var(--dsh-content-font-size-secondary,var(--qu-fs-sm))}` +
			`${STEP_ROWS}${STEP_ROW}>:first-child>*{display:none}` +
			`${STEP_ROWS}${STEP_ROW}>:first-child::before{content:"";box-sizing:border-box;width:14px;height:14px;flex:none}` +
			`${STEP_DONE}${STEP_ROW}>:first-child::before{background:var(--qu-ok);-webkit-mask:${OK_MASK} center/contain no-repeat;mask:${OK_MASK} center/contain no-repeat}` +
			`${STEP_FAILED}${STEP_ROW}>:first-child::before{background:var(--qu-ind-warn);-webkit-mask:${WARN_MASK} center/contain no-repeat;mask:${WARN_MASK} center/contain no-repeat}` +
			`${STEP_PENDING}${STEP_ROW}>:first-child::before{width:11px;height:11px;margin:1.5px;border-radius:50%;border:1.25px solid var(--qu-subtle)}` +
			// 思考行：「已思考 · 第一句……」；进行中标题换成「思考中」（watchGroups 写的 data-qiao-title，两份都换，流光那份也是）。
			// 原字号置 0 后，字号 0 的支柱和 ::after 的字按基线对齐会把行盒撑到 28px、字比图标高 2px（「思考中」那几秒错位）：改成 flex 居中，不走基线。
			// 想完的思考行只写「已思考」，不再接模型思考的第一句（多半是英文原话，一长串，用户 12-14 嫌行尾太满； 收进展开）。
			// 正在想的那行照旧带流光的最新一句，看得出它在想什么。dsh 的 collapsedContent 是「分隔点 span[data-shimmer-decoration] + 摘要 span」。
			"[data-variant=think][data-state=ok] [data-shimmer-decoration],[data-variant=think][data-state=ok] [data-shimmer-decoration]+span{display:none}" +
			"[data-variant=think] [data-qiao-title]{font-size:0;display:inline-flex;align-items:center}" +
			"[data-variant=think] [data-qiao-title][data-qiao-title]::after{content:attr(data-qiao-title);font-size:var(--dsh-content-font-size-secondary,var(--qu-fs-sm))}" +
			// 组头（dsh 的 ChatGroupSeat，两段回复之间那一组）：灰字，前面一个细边框小方块里的箭头（收起 ›、展开 ⌄），
			// 展开后子项挂在左侧细竖线下。外观是 qiao-ui 的过程行 / 左侧竖线（ui.skin.css）；字号和缩进跟「设置 → 字号」。
			ui.skin.css("activity-row", "[data-step-process] button[data-process-activity]") +
			"[data-step-process] button[data-process-activity]{gap:8px;font-size:var(--dsh-content-font-size-secondary,var(--qu-fs-sm))}" +
			"[data-step-process] [data-step-process-icon]{display:none}" +
			"[data-step-process] span:has(>[data-step-process-chevron]){box-sizing:border-box;width:calc(18px + var(--dsh-content-font-delta,0px));height:calc(18px + var(--dsh-content-font-delta,0px));border:1px solid var(--qu-border);border-radius:var(--qu-r-sm);background:var(--qu-bg)}" +
			"[data-step-process] [data-step-process-chevron]{opacity:1}" +
			"[data-step-process] [data-step-process-chevron]>svg{display:none}" +
			`[data-step-process] [data-step-process-chevron]::before{content:"";width:12px;height:12px;background:currentColor;-webkit-mask:${CHEVRON_MASK} center/contain no-repeat;mask:${CHEVRON_MASK} center/contain no-repeat;transform:rotate(-90deg);transition:transform var(--qu-dur)}` +
			"[data-step-process] button[aria-expanded=true] [data-step-process-chevron]::before{transform:none}" +
			// 组头的字：watchGroups 算好的「正在执行中 · 5秒 · npm test」「执行工具 N 次」写在 data-qiao-title 上，盖掉 dsh 的组头文案。
			"[data-step-process] button[data-process-activity][data-qiao-title]>:last-child{display:none}" +
			"[data-step-process] button[data-process-activity][data-qiao-title]::after{content:attr(data-qiao-title);min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}" +
			// 展开 / 收起照 dsh 的「工作步骤展示」分档；巧的「详细」时在跑的组由 autoOpenRunning 点开（dsh 自己的展开，不用 CSS 撑）。
			ui.skin.css("activity-guide", "[data-step-process-content]") +
			"[data-step-process-content]{margin-left:calc(8.5px + var(--dsh-content-font-delta,0px) / 2);padding-left:calc(16.5px + var(--dsh-content-font-delta,0px) / 2)}" +
			// 回合头「已完成，用时 N 秒 ˅」（dsh 的 turn-process，保留，整回合收起照旧）：一行灰字，去掉下边线。
			ui.skin.css("activity-row", "[data-turn-process][data-turn-process]", { tone: "subtle" }) +
			"[data-turn-process][data-turn-process]{height:auto;min-height:calc(24px + var(--dsh-content-font-delta,0px));padding:0;border-bottom:0;font-size:var(--dsh-content-font-size-secondary,var(--qu-fs-sm))}" +
			// 运行中末尾那行（dsh 的 RunningStatus，图标和文字是 dsh-qiao-brand 的 Q 和「冲刺中…」）：灰字，去掉前面的分隔线。
			"[data-chat-running]{color:var(--qu-subtle);font-size:var(--dsh-content-font-size-secondary,var(--qu-fs-sm))}" +
			"[data-chat-running]>span[aria-hidden=true]:not(:last-child){display:none}" +
			// 交付文件卡（dsh-client-ui-deliverables 的 PresentedFileCard）：qiao-ui 的卡片外形（细边框、大圆角、页面底色）。
			"[data-chat-flow] [data-presented-file][data-presented-file]{border:1px solid var(--qu-border);border-radius:var(--qu-r-xl);background:var(--qu-bg)}" +
			// 文件卡右边「用其他应用打开」的分体按钮（dsh open-in-app 的紧凑版，data-open-target + data-size=compact，别处的同款一起）：
			// dsh 外框是 0.5px 的内阴影，中间分隔线是 0.5px 的 border。1 倍屏 / 缩放下 border 取整成实的 1px，内阴影只画成半透明，
			// 看着外框缺了几边、比分隔线淡（用户 12-14）。外框换成真的 1px 边框，分隔线同色同粗。
			"[data-open-target][data-size=compact][data-size=compact]{border:1px solid var(--qu-border);box-shadow:none}" +
			"[data-open-target][data-size=compact] button[aria-haspopup=menu]{border-left:1px solid var(--qu-border)}" +
			// 正文里提到的本轮产出的文件（dsh 画成行内代码里的按钮：文件类型图标 + 链接色）：去掉行内代码的底色和边框，只留图标 + 链接。
			"[data-chat-flow] code:has(>button[type=button]:first-child:last-child){padding:0;border:0;background:none;font-family:inherit}" +
			// 回复下面的操作行（复制、反馈、分支……，dsh 的 MessageIconActions）：qiao-ui 的幽灵图标钮（圆角矩形）。
			// 「分支」不可用时 dsh 用 aria-disabled + 点开的提示说明原因，那颗不套（皮肤的禁用态会挡掉提示）。
			// 「用量 N」（dsh TurnUsagePanel，图标 + 文字，aria-haspopup=dialog）不是图标钮：套成 28px 方块就只剩一个「用」字
			// （用户 12-03），单独套带文字的幽灵钮，宽度跟着字走。
			// 插件自己放进来的 qiao-ui 按钮（.qu-btn，比如「存到知识库」图标 + 文字）已经是组件，不套。
			ui.skin.css("button", "[data-turn-tail] [data-clock=end] button[type=button]:not([aria-disabled]):not([aria-haspopup=dialog]):not(.qu-btn)", { variant: "ghost", size: "sm", iconOnly: true }) +
			ui.skin.css("button", "[data-turn-tail] [data-clock=end] button[type=button][aria-haspopup=dialog]", { variant: "ghost", size: "sm" }) +
			// 用量离左边的分支太远（用户 12-03）：dsh 给 endInfo 另加了 8px 左边距（行本身已有 8px gap），去掉；带字幽灵钮
			// 左内边距收到 6px，图标和前面图标钮的间隔看起来和其他按钮之间一样。
			"[data-turn-tail] [data-clock=end]>span:last-child{margin-left:0}" +
			// 「用量」是读数不是操作：qiao-ui 按钮的 medium 字重去掉，和旁边日期一样常规字重（用户 12-03）。
			"[data-turn-tail] [data-clock=end] button[type=button][aria-haspopup=dialog][aria-haspopup=dialog]{padding-left:6px;font-weight:400}" +
			// 对话栏窄了（dsh ChatView 外框是尺寸容器），这一排先收（用户 12-14）：≤480 藏掉末尾的时间（只有文字、没有子元素的那个
			// span；用量是带按钮的 span，不受影响）；≤360 用量也只留图标，数字点开看。「用量 N」是 dsh 一整句文案，拆不开只藏「用量」。
			"@container (max-width:480px){[data-turn-tail] [data-clock=end]>span:last-child>span:not(:has(>*)){display:none}}" +
			"@container (max-width:360px){[data-turn-tail] [data-clock=end] button[aria-haspopup=dialog]>span{display:none}[data-turn-tail] [data-clock=end] button[type=button][aria-haspopup=dialog][aria-haspopup=dialog]{padding-inline:6px}}" +
			// 宽表格（dsh 给 4 列以上的表加 md-table-wide，滚动区撑到整个对话区宽）留在正文那一栏里，放不下在栏内横向滚（用户 12-09）。
			// dsh 那条是 `.body .md-table-wide`（两个类），类名写三遍压过去，不用 !important；dsh 改了类名这条只是不起作用。
			".md-table-wide.md-table-wide.md-table-wide{width:100%;max-width:100%;margin-left:0;padding-left:0}" +
			// 用户消息：右侧气泡。工厂自带 dsh 的气泡，这里只改它的外形；本地回显（data-submission-echo / data-pending-steering）同一个气泡，一起变。
			// 外观是 qiao-ui 的气泡（ui.skin.css）；dsh 的气泡只有一条单类规则，属性写两遍就压得过，不用 !important。
			ui.skin.css("bubble", "[data-chat-flow] [data-message-bubble][data-message-bubble]") +
			// 底色和提问卡回答气泡（dsh 的 UserMessageBubble，--dsw-specific-bubble，主题桥给的主色淡底）一致（用户 12-03：两种气泡颜色不一样，用回答那种）。
			"[data-chat-flow] [data-message-bubble][data-message-bubble]{background:var(--dsw-specific-bubble,var(--qu-fill))}" +
			".qac-user{display:flex;flex-direction:column;align-items:flex-end;gap:4px;min-width:0}" +
			// 长消息折起来（用户 12-08：按钮放在气泡里面）：气泡限高，底部一段从透明渐到气泡底色盖住文字，「展开全部」压在这段上、
			// 在气泡底部正中；展开后气泡底部多留一行，「收起」还在同一个位置。按钮按根元素定位：下面是 24px 的时间行 + 4px 间距。
			".qac-user{position:relative}" +
			`.qac-user[data-qac-fold] [data-message-bubble][data-message-bubble],[${ECHO_FOLD_ATTR}] [data-message-bubble][data-message-bubble]{position:relative}` +
			`.qac-user[data-qac-fold=closed] [data-message-bubble][data-message-bubble],[${ECHO_FOLD_ATTR}] [data-message-bubble][data-message-bubble]{max-height:${FOLD_TO}px;overflow:hidden}` +
			`.qac-user[data-qac-fold=closed] [data-message-bubble]::after,[${ECHO_FOLD_ATTR}] [data-message-bubble]::after{content:\"\";position:absolute;left:0;right:0;bottom:0;height:72px;pointer-events:none;background:linear-gradient(to bottom,transparent,var(--dsw-specific-bubble,var(--qu-fill)) 70%)}` +
			".qac-user[data-qac-fold=open] [data-message-bubble]::after{content:\"\";display:block;height:30px}" +
			".qac-user-fold.qac-user-fold{position:absolute;left:var(--qac-fold-x,50%);bottom:calc(var(--qac-fold-y,28px) + 8px);z-index:1;translate:-50% 0;color:var(--qu-muted)}" +
			".qac-user-refs{display:flex;justify-content:flex-end}.qac-user-refs .qcm-ref-row{justify-content:flex-end;margin:6px 0 0}" +
			".qac-user-acts{display:flex;align-items:center;gap:var(--qu-s-1);min-height:24px;color:var(--qu-subtle);font-size:var(--qu-fs-xs);opacity:0;transition:opacity var(--qu-dur)}" +
			".qac-user:hover .qac-user-acts,.qac-user:focus-within .qac-user-acts{opacity:1}" +
			// 助手正文：dsh 照旧画，只是无气泡段落的颜色、行距。
			"[data-chat-flow-kind=assistant-step][data-chat-group-part=response]{color:var(--qu-fg)}" +
			// 思考展开体：左侧细线、灰字。
			".qac-think{color:var(--qu-muted);border-left:1px solid var(--qu-border);padding:2px 0 2px var(--qu-s-3)}" +
			".qac-think *{color:inherit}" +
			// 代码块：qiao-ui 的头（文件名 / 语言 + 复制），正文是 dsh 的高亮代码。
			// 整块一个底色（用户 12-03：原来顶栏白、正文页面底色，像两块拼的）；顶栏只用一条细线隔开。
			".qac-code{margin:var(--qu-s-2) 0;border:1px solid var(--qu-border);border-radius:var(--qu-r-xl);overflow:hidden;background:var(--qu-surface-2)}" +
			".qac-code-head{display:flex;align-items:center;gap:var(--qu-s-2);min-height:34px;padding:0 var(--qu-s-1) 0 var(--qu-s-3);background:transparent;border-bottom:1px solid var(--qu-border);color:var(--qu-muted);font-family:var(--qac-mono);font-size:var(--qac-code-size)}" +
			".qac-code-label{min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}" +
			".qac-sp{flex:1}" +
			".qac-code-body .md-code-block{margin:0!important;border:0!important;border-radius:0!important;background:transparent!important}" +
			".qac-code-body pre{max-height:420px;overflow:auto}" +
			// diff 行（dsh 的 diff 块，外层带 data-diff）：只在块里改它用的变量，不碰带哈希的类名。底色淡一些；文字和左边竖条用
			// 收着的红 / 绿（原来是满色红绿字 + 3px 竖条，和收窄版的色调比太跳，用户 12-03）。
			"[data-chat-flow] [data-diff]{--dsw-alias-code-diff-deleted:color-mix(in srgb,var(--qu-danger) 7%,transparent);--dsw-alias-code-diff-added:color-mix(in srgb,var(--qu-ok) 7%,transparent);--dsw-alias-state-error-primary:color-mix(in srgb,var(--qu-danger) 70%,var(--qu-fg));--dsw-alias-state-success-primary:color-mix(in srgb,var(--qu-ok) 70%,var(--qu-fg))}";
		/** 工作步骤折叠按钮（dsh ChatGroupSeat 的组头，带 data-process-activity）。 */
		const PROCESS_TOGGLE = "button[data-process-activity]";
		const POINTER_FOCUS = "data-qiao-pointer-focus";
		/**
		 * 新开对话并在输入框预填一段话（Qiao 各处的「创建工作台」「新建技能」「让 Agent 添加」、搜索里开技能，用户 12-16）。
		 * dsh 的 startSession 默认「输入框已经有字就保留、预填的丢掉」，点了像没反应。这里：
		 * - 预填是斜杠命令（`/create-workbench …`）：命令放最前面，用户先打的字接在预填的话后面（先打的多半就是要什么）；
		 *   命令得在开头才算，所以整段换掉（whenDraftExists: replace）。已经是同一个命令开头的，只取命令后面的字。
		 * - 普通的话：接在用户打的字后面（whenDraftExists: append，同 dsh 自己的「创建插件」「定时任务」）。
		 * 读草稿：connectWorkspace 拿到那个项目的新会话（startSession 打开的就是它），conversation.input 的 state.draft。
		 * 读不到（没有项目、接口变了）就照 dsh 原样。
		 * @param deps.startSession - uiWorkspace.startSession。
		 * @param deps.draftIn - (workspaceId) => Promise<string>：那个项目新会话输入框里的字。
		 * @param deps.currentWorkspace - () => 没指定项目时 startSession 会去的项目（当前会话的，没有就最近用的）。
		 */
		function createPrefill({ startSession, draftIn, currentWorkspace }) {
			return async function prefill(workspaceId, prompt) {
				const text = String(prompt ?? "");
				const command = /^\/[^\s]+/.exec(text)?.[0] ?? null;
				if (command === null) return startSession(workspaceId, { prompt: text, whenDraftExists: "append" });
				const target = workspaceId ?? currentWorkspace();
				let draft = "";
				if (target !== void 0 && target !== null) {
					try {
						draft = String(await draftIn(target) ?? "");
					} catch {
						draft = "";
					}
				}
				let typed = draft.trim();
				if (typed === command || typed.startsWith(`${command} `) || typed.startsWith(`${command}\n`)) typed = typed.slice(command.length).trim();
				if (typed === "") return startSession(target ?? workspaceId, { prompt: text, whenDraftExists: "replace" });
				const joined = /[\s：:]$/.test(text) ? `${text}${typed}` : `${text}\n\n${typed}`;
				return startSession(target ?? workspaceId, { prompt: joined, whenDraftExists: "replace" });
			};
		}

		/**
		 * 输入框整段换了内容（预填：「创建工作台」「新建技能」等 startSession 的 prompt、「今天试试这个」，或粘贴进空输入框）
		 * 以后，光标放到最后一个字后面；焦点已经走了、选区还留在输入框里的（R12），焦点也还给它。dsh 的 setDraft 只换内容：输入框有焦点时光标留在被换掉的旧段落里，WebKit 把它
		 * 画到输入框左上角（用户 12-16 R11：先点过输入框再点「创建工作台」）。没焦点时记着，下一次不是点进来的聚焦
		 * （Tab、程序聚焦）照样放到末尾；用户点进来的，光标就在点的地方。自己打字不会整段换掉段落，不动。
		 * @param doc - document（测试可换）。
		 * @returns 撤掉监听。
		 */
		function watchFillCaret(doc = globalThis.document) {
			if (doc == null || typeof globalThis.MutationObserver !== "function") return () => {};
			const observers = new Map();
			const pending = new WeakSet();
			const isInput = (node) => node?.nodeType === 1 && node.hasAttribute?.("data-composer-input");
			/** 页面的选区（光标）在不在这个输入框里（焦点可以不在）。 */
			const selectionIn = (input) => {
				const node = doc.getSelection?.()?.anchorNode ?? null;
				return node !== null && (node === input || input.contains(node));
			};
			/** 光标放到最后一段的最后一个字后面（落在输入框元素本身上 WebKit 照样画歪）。 */
			const toEnd = (input) => {
				const selection = doc.getSelection?.();
				const block = input.lastElementChild;
				if (!selection || block == null) return;
				const walker = doc.createTreeWalker(block, 4);
				let last = null;
				for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) if (node.parentElement?.closest("[contenteditable='false']") == null) last = node;
				if (last !== null) selection.collapse(last, last.length);
				else selection.collapse(block, 0);
			};
			const watch = (input) => {
				if (observers.has(input)) return;
				let known = new WeakSet(input.children);
				const observer = new globalThis.MutationObserver((records) => {
					const replaced = records.some((record) => record.target === input && record.type === "childList")
						&& input.children.length > 0 && [...input.children].every((child) => !known.has(child));
					known = new WeakSet(input.children);
					if ((input.textContent ?? "").trim() === "") return;
					const idle = doc.activeElement == null || doc.activeElement === doc.body;
					if (idle && selectionIn(input)) {
						// 点过输入框、又点了别处的按钮（R12）：焦点落回 body，选区还在输入框里。这时 dsh 改草稿（预填整段换掉、
						// 预填追加一段、插引用、拖进文件、切会话换草稿）不管页面上的光标：旧段落拿掉就退到输入框本身的 offset 0，
						// 没拿掉就停在原来的地方，WebKit 焦点在 body 时照样画出来。用户最后待的就是这个输入框：焦点还给它，
						// 光标放到末尾。焦点在别的控件上（侧栏列表用键盘选着）不抢。
						globalThis.requestAnimationFrame?.(() => {
							const still = doc.activeElement == null || doc.activeElement === doc.body;
							if (!input.isConnected || !still || !selectionIn(input)) return;
							input.focus({ preventScroll: true });
							toEnd(input);
						});
						return;
					}
					if (!replaced) return;
					if (doc.activeElement === input) globalThis.requestAnimationFrame?.(() => {
						if (doc.activeElement === input) toEnd(input);
					});
					else pending.add(input);
				});
				// 段落整批换掉看直接子节点；别的改动（追加一段、插引用和文件小块、改字）看整棵。
				observer.observe(input, { childList: true, subtree: true, characterData: true });
				observers.set(input, observer);
			};
			let pointer = null;
			const onPointerDown = (event) => {
				pointer = event.target?.closest?.("[data-composer-input]") ?? null;
			};
			const onFocusIn = (event) => {
				const input = event.target;
				if (!isInput(input)) return;
				watch(input);
				if (!pending.has(input)) return;
				pending.delete(input);
				if (pointer === input) return;
				globalThis.requestAnimationFrame?.(() => {
					if (doc.activeElement === input) toEnd(input);
				});
			};
			// 页面上已有的输入框先接上（没焦点时换的内容也要记着）；以后出现的在第一次聚焦或下面的扫一遍里接上。
			const scan = () => {
				for (const input of doc.querySelectorAll?.("[data-composer-input]") ?? []) watch(input);
				for (const [input, observer] of observers) if (!input.isConnected) {
					observer.disconnect();
					observers.delete(input);
				}
			};
			scan();
			const timer = globalThis.setInterval?.(scan, 1000);
			doc.addEventListener("pointerdown", onPointerDown, true);
			doc.addEventListener("focusin", onFocusIn, true);
			return () => {
				globalThis.clearInterval?.(timer);
				doc.removeEventListener("pointerdown", onPointerDown, true);
				doc.removeEventListener("focusin", onFocusIn, true);
				for (const observer of observers.values()) observer.disconnect();
				observers.clear();
			};
		}

		/**
		 * dsh 的工作步骤折叠按钮点击时自己 focus()（ChatGroupSeat.tsx：event.currentTarget.focus()），WebKit 把这种代码设的
		 * 焦点当成键盘焦点，画系统的蓝框（用户 12-08 截图「已注入上下文」外一圈蓝框）。鼠标按下时给按钮记一笔，这样来的焦点
		 * 不画框（CSS 里 [data-qiao-pointer-focus]）；Tab 切来的照常画，用 Qiao 自己的焦点框。焦点离开就擦掉记号。
		 * @param doc - document（测试可换）。
		 * @returns 撤掉监听。
		 */
		function watchPointerFocus(doc = globalThis.document) {
			if (typeof doc?.addEventListener !== "function") return () => {};
			const down = (event) => {
				const button = event.target?.closest?.(PROCESS_TOGGLE);
				if (button) button.setAttribute(POINTER_FOCUS, "");
			};
			const out = (event) => {
				if (event.target?.matches?.(PROCESS_TOGGLE)) event.target.removeAttribute(POINTER_FOCUS);
			};
			doc.addEventListener("pointerdown", down, true);
			doc.addEventListener("focusout", out, true);
			return () => {
				doc.removeEventListener("pointerdown", down, true);
				doc.removeEventListener("focusout", out, true);
			};
		}
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-chat/main']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-chat";
			tag.dataset.pluginCss = "dsh-qiao-chat/main";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		function removeCss() {
			document.querySelector("style[data-plugin-css='dsh-qiao-chat/main']")?.remove();
		}
		//#endregion

		const inject = ["locale", "slots"];
		/**
		 * @param ctx - 客户端上下文（locale、slots）。
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-chat: dictionaries");
			const t = ctx.locale.bind(NS);
			const resolveText = (text) => typeof ctx.locale.resolveText === "function" ? ctx.locale.resolveText(text) : text?.en;
			const ApprovalCard = createApprovalCard({ t, resolveText });
			const QuestionCard = createQuestionCard({ t, resolveText });
			// 「继续」走会话级 conversation.send（同 dsh-qiao-annotate）；sessions 不在 inject 里，用 ctx.inject 可选地拿。
			let sessions = null;
			if (typeof ctx.inject === "function") ctx.inject(["sessions"], (scope) => {
				scope.effect(() => {
					sessions = scope.sessions;
					return () => { sessions = null; };
				}, "qiao-chat: sessions for 「继续」");
			});
			const send = async (sessionId, text) => {
				const conversation = sessionId === void 0 ? void 0 : sessions?.scope?.(sessionId)?.get?.("conversation");
				if (typeof conversation?.send !== "function") throw new Error("conversation unavailable");
				await conversation.send(text);
			};
			// 「继续」没发出去：在那个会话的输入框上出一条错误（同 dsh-qiao-composer 的排队条，conversation.input.for(actx).notify）。
			const notify = (sessionId, text) => {
				try {
					const actx = sessionId === void 0 ? void 0 : sessions?.scope?.(sessionId);
					actx?.get?.("conversation")?.input?.for?.(actx)?.notify?.("error", text);
				} catch {
					// 会话刚关掉：没地方说，算了。
				}
			};
			// 预填服务（createPrefill）：别的插件经 Symbol.for("qiao.chat.prefill") 调，没有就自己 startSession。
			if (typeof ctx.inject === "function") ctx.inject(["uiWorkspace", "sessions"], (scope) => {
				scope.effect(() => {
					const key = Symbol.for("qiao.chat.prefill");
					const currentWorkspace = () => {
						try {
							const current = JSON.parse(globalThis.localStorage?.getItem("dsh.sessions.current") ?? "null")?.sessionId;
							const list = scope.get?.("workspaces")?.list?.getSnapshot?.();
							const items = Array.isArray(list?.items) ? list.items : [];
							const own = items.find((item) => typeof current === "string" && item.sessionIds?.includes(current));
							if (own) return own.workspaceId;
							const byId = scope.sessions.list.getSnapshot().byId ?? {};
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
						} catch {
							return void 0;
						}
					};
					const draftIn = async (workspaceId) => {
						const id = await scope.uiWorkspace.connectWorkspace(workspaceId);
						const actx = scope.sessions.scope?.(id) ?? scope.sessions.binding?.(id)?.ctx;
						return actx?.get?.("conversation")?.input?.for?.(actx)?.state?.getSnapshot?.()?.draft ?? "";
					};
					const service = createPrefill({ startSession: (workspaceId, options) => scope.uiWorkspace.startSession(workspaceId, options), draftIn, currentWorkspace });
					globalThis[key] = service;
					return () => {
						if (globalThis[key] === service) delete globalThis[key];
					};
				}, "qiao-chat: prefill");
			});
			const ErrorDock = createErrorDock({ t });
			const ContinueButton = createContinueButton({ t, send, notify });
			const FailureRow = createFailureRow({ t });
			const ToolRow = createToolRow({ t, primitives });
			const UserMessage = createUserMessage({ t });
			const CodeFrame = createCodeFrame({ t, primitives });
			const FenceLayer = createFenceLayer(CodeFrame);
			const DiffFenceLayer = createDiffFenceLayer(CodeFrame);
			ctx.effect(() => {
				installCss();
				const live = [
					// 审批卡、提问卡：dsh 的审批 priority 1、提问 0；-2 先于它们 select（-1 留给 dsh-cua）。
					ctx.slots.inject("conversation.composer", () => ctx.slots.register({ name: "conversation.composer", priority: -2, select: selectApproval, locale: NS }, ApprovalCard)),
					ctx.slots.inject("conversation.composer", () => ctx.slots.register({ name: "conversation.composer", priority: -2, select: selectQuestion, locale: NS }, QuestionCard)),
					// 出错卡：输入框正上方；额度横幅（dsh-qiao-account，order -10）在它上面。
					ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({ name: "conversation.input.dock", id: "qiao-chat-error", order: -5, locale: NS }, ErrorDock)),
					// 输入框右边的「继续」：只在停止、截断、中断、dsh 不能重试的出错之后、输入框空着时出来，顶替灰着的发送键（见 createContinueButton）。
					ctx.slots.inject("conversation.input.right", () => ctx.slots.register({ name: "conversation.input.right", id: "qiao-chat-continue", order: 100, locale: NS }, ContinueButton)),
					ctx.slots.inject("conversation.chat.node", () => ctx.slots.register({ name: "conversation.chat.node", key: "turn-error", priority: -1, locale: NS }, FailureRow)),
					ctx.slots.inject("conversation.chat.node", () => ctx.slots.register({ name: "conversation.chat.node", key: "turn-max-tokens", priority: -1, locale: NS }, FailureRow)),
					// 消息列表（P1）：常用工具的活动行；没列的工具不注册，落回 dsh 的行。
					...Object.keys(TOOL_KINDS).map((key) => ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({ name: "tool.call.toolview", key, priority: -1, locale: NS }, ToolRow))),
					// Qiao 自己的工具：中文名一行（NAMED_TOOLS）。
					...Object.keys(NAMED_TOOLS).map((key) => ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({ name: "tool.call.toolview", key, priority: -1, locale: NS }, ToolRow))),
					// 用户消息：右侧气泡，正文仍是 dsh 的 user.content 工厂。
					ctx.slots.inject("conversation.chat.node", () => ctx.slots.register({ name: "conversation.chat.node", key: "user", priority: -1, locale: NS, inject: (sessionId) => ({ sessionId }) }, UserMessage)),
					ctx.slots.inject("conversation.chat.node", () => ctx.slots.register({ name: "conversation.chat.node", key: "steering", priority: -1, locale: NS, inject: (sessionId) => ({ sessionId }) }, UserMessage)),
					// 思考展开体：dsh 官方 100，实验包「思考翻译」也在，50 先于它们。
					ctx.slots.inject("conversation.chat.reasoning.body", () => ctx.slots.register({ name: "conversation.chat.reasoning.body", priority: 50 }, QiaoThinking)),
					// 代码块：通配层（不带 key）。内层 order 0 接普通语言；外层 order -10 只包 diff / patch（P0 ④）。
					ctx.slots.inject("conversation.chat.markdown.fence", () => ctx.slots.register({ name: "conversation.chat.markdown.fence", id: "qiao-code", locale: NS }, FenceLayer)),
					ctx.slots.inject("conversation.chat.markdown.fence", () => ctx.slots.register({ name: "conversation.chat.markdown.fence", id: "qiao-code-diff", order: -10, locale: NS }, DiffFenceLayer))
				];
				// 组头文案改写：包住 locale 运行时的 lookup（同 dsh-qiao-brand）。apply 时字典还没画到界面上，不用另外刷新。
				const unrewrite = rewriteChatText(ctx.locale);
				// 组头的「正在执行中 · 5秒」「执行工具 N 次」和思考行的「思考中」（dsh 画的，没有 slot，见 watchGroups）。
				const unwatch = watchGroups(t);
				const unwatchFocus = watchPointerFocus();
				const unwatchCaret = watchFillCaret();
				// 工作台页面工具的名字（dsh-qiao-workbench 按工作台清单登记）和 Bot 的任务流程图查中文名用的服务。
				const dynamicRows = new Map();
				const namedKey = Symbol.for("qiao.chat.namedTools");
				const namedService = {
					title: namedTitle,
					/** packs：[{ id, label, tools: [{ name, label? }] }]；整份替换，新出现的名字补注册一行。 */
					setPacks(packs) {
						namedTools.setPacks(packs);
						const next = new Map();
						for (const pack of Array.isArray(packs) ? packs : []) for (const tool of Array.isArray(pack?.tools) ? pack.tools : []) {
							const name = typeof tool?.name === "string" ? tool.name : "";
							if (name === "" || NAMED_TOOLS[name] !== void 0 || TOOL_KINDS[name] !== void 0) continue;
							const label = String(tool.label ?? "").trim();
							next.set(name, { zh: label || "工作台工具", en: label || "Workbench tool", pack: String(pack.label ?? pack.id ?? "") });
						}
						namedTools.extra.clear();
						for (const [name, info] of next) namedTools.extra.set(name, info);
						for (const name of next.keys()) if (!dynamicRows.has(name)) dynamicRows.set(name, ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({ name: "tool.call.toolview", key: name, priority: -1, locale: NS }, ToolRow)));
					}
				};
				globalThis[namedKey] = namedService;
				const pendingPacks = globalThis[Symbol.for("qiao.chat.namedPacks")];
				if (Array.isArray(pendingPacks)) namedService.setPacks(pendingPacks);
				// 贴底跟随用 dsh 原样（瞬间跟到底，最底下那行不动）。曾经的 smoothTail（先停在原位再滑）让贴底的状态行
				// 每次内容变化都先被推开 9–11px 再滑回来，用户 12-03 录屏「整行在跳」后去掉。
				return () => {
					unwatch();
					unwatchFocus();
					unwatchCaret();
					if (globalThis[namedKey] === namedService) delete globalThis[namedKey];
					for (const dispose of dynamicRows.values()) dispose();
					unrewrite?.();
					for (const dispose of live.reverse()) dispose();
					removeCss();
				};
			}, "qiao-chat: Qiao's conversation page");
		}
		exports.apply = apply;
		exports.inject = inject;
		/** 只给 scripts/chat/*.test.mjs 用。 */
		exports.__test = { createPrefill, watchFillCaret, NAMED_TOOLS, namedTitle, namedTools, namedArg, CSS, FOLD_AT, FOLD_TO, foldEchoes, ECHO_FOLD_ATTR, watchPointerFocus, DICTS, resumeFollow, selectApproval, selectQuestion, commandOf, commandFor, parseRecommended, recommendedOptions, answerOf, chooseDraft, latestFailure, classify, presentation, dismissStore, createApprovalCard, createQuestionCard, createErrorDock, continueOffered, inputIdle, createContinueButton,
			TOOL_KINDS, toolModel, toolErrorReason, lineDiff, unifiedDiff, displayPath, fillTemplate, createToolRow, externalLinkClick, contentParts, userContentProps, splitUserRefs, createUserMessage, QiaoThinking, fenceLabel, createCodeFrame, createFenceLayer, createDiffFenceLayer, CHAT_TEXT, rewriteChatText,
			formatElapsed, runningDetail, groupTitle, decorateGroups, autoOpenRunning, clickKeepingFocus, watchGroups, iconMask, RUNNING_ATTR };
		return module.exports;
	}
});
