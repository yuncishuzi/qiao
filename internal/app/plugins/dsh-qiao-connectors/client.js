window.__ModuleLoader__.load({
	id: "dsh-qiao-connectors",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		const ui = require("dsh-qiao-ui");
		const h = react.createElement;
		const { useCallback, useEffect, useRef, useState } = react;
		//#region 文案
		const NS = "qiaoConnectors";
		const DICTS = {
			zh: {
				title: "连接器",
				previewAlt: "{name} 功能预览",
				view: "查看",
				close: "关闭",
				connecting: "正在连接…",
				connectFailed: "连接没有完成",
				intro: "扫码授权，凭证只保存在这台电脑上。agent 通过各家官方提供的工具办事，能做的就是你在那里能做的；发消息、处理审批这类会改动数据的事，它会先跟你确认。",
				"provider.dingtalk": "钉钉",
				"provider.feishu": "飞书",
				"desc.dingtalk": "考勤、通讯录、审批、AI 表格、日程、待办",
				"desc.feishu": "日历、消息、文档、多维表格、通讯录、本人考勤",
				connect: "连接",
				reconnect: "重新连接",
				disconnect: "断开",
				cancel: "取消",
				retry: "重试",
				openLink: "在浏览器中打开",
				copy: "复制链接",
				notConnected: "未连接",
				connectedAs: "已连接：{name}",
				connectedAsOrg: "已连接：{name} · {org}",
				"stage.connecting": "正在连接…",
				"stage.installing": "正在下载组件…",
				"stage.configuring": "第一次使用飞书：需要以你的名义创建一个「飞书 CLI」应用。请打开链接，在飞书里确认。",
				"stage.waiting.dingtalk": "请打开链接，用钉钉扫码或登录后确认授权。",
				"stage.waiting.feishu": "请打开链接，用飞书扫码或登录后确认授权。",
				"stage.finishing": "正在完成连接…",
				"busy.waiting.dingtalk": "等你在钉钉里确认…",
				"busy.waiting.feishu": "等你在飞书里确认…",
				"busy.installing": "正在下载组件…",
				"prompt.configuring.feishu": "第一次连接飞书，要先以你的名义建一个「飞书 CLI」应用。点下面的按钮，在打开的页面里确认；确认完回到这里，会接着让你授权。",
				"prompt.waiting.feishu": "授权链接准备好了。点下面的按钮，用飞书扫码或登录后确认授权，确认完回到这里就行。",
				"prompt.waiting.dingtalk": "授权链接准备好了。点下面的按钮，用钉钉扫码或登录后确认授权，确认完回到这里就行。",
				"go.configuring.feishu": "去飞书创建",
				"go.waiting.feishu": "去飞书授权",
				"go.waiting.dingtalk": "去钉钉授权",
				code: "授权码",
				failed: "没有连上：{message}",
				adminRequired: "公司还没有在钉钉开启「CLI 数据访问」，需要组织主管理员在钉钉开发者后台的开发者设置里开启，开启后再点「重新连接」。",
				admins: "找组织主管理员开通：{names}",
				adminLink: "打开开发者设置",
				"disconnectConfirm.dingtalk": "断开后，agent 就读不到钉钉里的考勤、审批和文档了。",
				"disconnectConfirm.feishu": "断开后，agent 就读不到飞书里的日历、消息和文档了。",
				"provider.wecom": "企业微信",
				"provider.tmeet": "腾讯会议",
				"desc.wecom": "消息、邮件、文档、表格、待办、日程、会议、微盘、通讯录",
				"desc.tmeet": "预约和管理会议、录制、纪要、会议报告",
				"stage.waiting.wecom": "请打开链接，用企业微信扫码，绑定一个智能机器人。",
				"stage.waiting.tmeet": "请打开链接，登录腾讯会议后确认授权。",
				"busy.waiting.wecom": "等你在企业微信里扫码…",
				"busy.waiting.tmeet": "等你在腾讯会议里确认…",
				"prompt.waiting.wecom": "扫码链接准备好了。点下面的按钮，用企业微信扫码，按提示绑定一个智能机器人；完成后回到这里就行。",
				"prompt.waiting.tmeet": "授权链接准备好了。点下面的按钮，登录腾讯会议后确认授权，确认完回到这里就行。",
				"go.waiting.wecom": "去企业微信扫码",
				"go.waiting.tmeet": "去腾讯会议授权",
				"disconnectConfirm.wecom": "断开后会删掉这台电脑上保存的机器人凭据，agent 就用不了企业微信的文档、日程和待办了。",
				"disconnectConfirm.tmeet": "断开后，agent 就查不了、也约不了腾讯会议了。",
				connectedBot: "已连接：机器人 {name}",
				"note.wecom": "企业微信以你扫码绑定的智能机器人的身份办事：发消息只能发到机器人最近对话过的单聊、群聊。",
				disconnectNow: "确认断开",
				loadError: "没能读到连接状态：{message}"
			},
			en: {
				title: "Connectors",
				previewAlt: "Preview of {name}",
				view: "View",
				close: "Close",
				connecting: "Connecting…",
				connectFailed: "Not connected",
				intro: "You authorize with a QR code or in the browser; credentials stay on this computer. The agent works through the tools each app provides and can do what you can do there; for anything that changes data, such as sending messages or handling approvals, it asks you first.",
				"provider.dingtalk": "DingTalk",
				"provider.feishu": "Feishu",
				"desc.dingtalk": "Attendance, contacts, approvals, AI tables, calendar, to-dos",
				"desc.feishu": "Calendar, messages, docs, Base, contacts, your attendance",
				connect: "Connect",
				reconnect: "Reconnect",
				disconnect: "Disconnect",
				cancel: "Cancel",
				retry: "Retry",
				openLink: "Open in browser",
				copy: "Copy link",
				notConnected: "Not connected",
				connectedAs: "Connected as {name}",
				connectedAsOrg: "Connected as {name} · {org}",
				"stage.connecting": "Connecting…",
				"stage.installing": "Downloading the component…",
				"stage.configuring": "First time with Feishu: a Feishu CLI app will be created in your name. Open the link and confirm in Feishu.",
				"stage.waiting.dingtalk": "Open the link and confirm in DingTalk (scan the code or sign in).",
				"stage.waiting.feishu": "Open the link and confirm in Feishu (scan the code or sign in).",
				"stage.finishing": "Finishing…",
				"busy.waiting.dingtalk": "Waiting for you to confirm in DingTalk…",
				"busy.waiting.feishu": "Waiting for you to confirm in Feishu…",
				"busy.installing": "Downloading the component…",
				"prompt.configuring.feishu": "First time with Feishu: a Feishu CLI app needs to be created in your name. Click the button and confirm on the page that opens; when you come back, you will be asked to authorize.",
				"prompt.waiting.feishu": "The authorization link is ready. Click the button and confirm in Feishu (scan the code or sign in), then come back here.",
				"prompt.waiting.dingtalk": "The authorization link is ready. Click the button and confirm in DingTalk (scan the code or sign in), then come back here.",
				"go.configuring.feishu": "Create in Feishu",
				"go.waiting.feishu": "Authorize in Feishu",
				"go.waiting.dingtalk": "Authorize in DingTalk",
				code: "Code",
				failed: "Could not connect: {message}",
				adminRequired: "Your organization has not turned on DingTalk \u201cCLI data access\u201d. A primary admin needs to enable it in the DingTalk developer settings; then click Reconnect.",
				admins: "Ask a primary admin to turn it on: {names}",
				adminLink: "Open developer settings",
				"disconnectConfirm.dingtalk": "After disconnecting, the agent can no longer read your DingTalk attendance, approvals and docs.",
				"disconnectConfirm.feishu": "After disconnecting, the agent can no longer read your Feishu calendar, messages and docs.",
				"provider.wecom": "WeCom",
				"provider.tmeet": "Tencent Meeting",
				"desc.wecom": "Messages, mail, docs, sheets, to-dos, calendar, meetings, drive, contacts",
				"desc.tmeet": "Schedule and manage meetings, recordings, minutes, reports",
				"stage.waiting.wecom": "Open the link and scan it with WeCom to bind a smart bot.",
				"stage.waiting.tmeet": "Open the link, sign in to Tencent Meeting and confirm.",
				"busy.waiting.wecom": "Waiting for your WeCom scan…",
				"busy.waiting.tmeet": "Waiting for you to confirm in Tencent Meeting…",
				"prompt.waiting.wecom": "The QR link is ready. Click below, scan it with WeCom and bind a smart bot as prompted, then come back here.",
				"prompt.waiting.tmeet": "The authorization link is ready. Click below, sign in to Tencent Meeting and confirm, then come back here.",
				"go.waiting.wecom": "Scan in WeCom",
				"go.waiting.tmeet": "Authorize in Tencent Meeting",
				"disconnectConfirm.wecom": "Disconnecting deletes the bot credentials saved on this computer; the agent can no longer use WeCom docs, calendar and to-dos.",
				"disconnectConfirm.tmeet": "After disconnecting, the agent can no longer look up or schedule Tencent Meeting meetings.",
				connectedBot: "Connected: bot {name}",
				"note.wecom": "WeCom works as the smart bot you bound by scanning: messages can only go to chats the bot has talked in recently.",
				disconnectNow: "Disconnect",
				loadError: "Could not read the connection status: {message}"
			}
		};
		//#endregion
		//#region 本机接口
		const API = "/qiao-connectors/v1/";
		class ApiError extends Error {
			constructor(status, body) {
				super(body?.error?.message ?? `HTTP ${status}`);
				this.status = status;
				this.code = body?.error?.code;
				this.body = body;
			}
		}
		async function api(method, path, json) {
			const headers = { accept: "application/json" };
			if (method !== "GET") headers["x-qiao-connectors"] = "1";
			if (json !== void 0) headers["content-type"] = "application/json";
			const response = await fetch(API + path, {
				method,
				headers,
				credentials: "same-origin",
				...json === void 0 ? {} : { body: JSON.stringify(json) }
			});
			let body = null;
			try {
				body = JSON.parse(await response.text());
			} catch {
				body = null;
			}
			if (!response.ok) throw new ApiError(response.status, body);
			return body;
		}
		const ACTIVE = ["connecting", "installing", "configuring", "waiting", "finishing"];
		const isActive = (login) => login !== null && login !== void 0 && ACTIVE.includes(login.stage);
		/** 有没有登录正在进行（要快一点刷新）。 */
		const busyOf = (status) => status !== null && Object.values(status.providers).some((p) => isActive(p.login));
		/**
		 * 连接状态：有登录进行中时每 1.5 秒刷一次，平时 15 秒。只有一条轮询链：每次操作（连接、取消、断开）之后
		 * 都从头重排这条链，而不是另起一次性的刷新——否则链断了，扫码完成后页面不会更新。
		 */
		function useStatus() {
			const [status, setStatus] = useState(null);
			const [error, setError] = useState(null);
			const restart = useRef(null);
			useEffect(() => {
				let stopped = false;
				let timer = 0;
				/** 每次排期都换一个编号，旧的那一轮（含还在路上的请求）结果作废。 */
				let round = 0;
				const schedule = (delay) => {
					window.clearTimeout(timer);
					const mine = ++round;
					timer = window.setTimeout(async () => {
						let next = null;
						try {
							next = await api("GET", "status");
							if (stopped || mine !== round) return;
							setStatus(next);
							setError(null);
						} catch (e) {
							if (stopped || mine !== round) return;
							setError(e);
						}
						schedule(busyOf(next) ? 1500 : 15e3);
					}, delay);
				};
				restart.current = (next, delay) => schedule(delay ?? (busyOf(next) ? 1500 : 15e3));
				schedule(0);
				return () => {
					stopped = true;
					window.clearTimeout(timer);
					restart.current = null;
				};
			}, []);
			const act = useCallback(async (method, path, json) => {
				const next = await api(method, path, json);
				setStatus(next);
				restart.current?.(next);
				return next;
			}, []);
			/** 马上刷一次（用户从浏览器、飞书切回来时）。 */
			const refresh = useCallback(() => restart.current?.(null, 0), []);
			return { status, error, act, refresh };
		}
		//#endregion
		//#region 样式
		/**
		 * 卡片上两家 logo 的底（品牌色，属于 logo 本身，不是控件颜色，不随主题变：写成 qiao-ui 的品牌令牌 + 原色后备）；授权码一行的版式。
		 * 飞书 logo 的三色是 svg 图形本身的颜色，不动。
		 * 卡片、状态行、弹窗外框由扩展页提供，按钮、提示、代码都是 qiao-ui。
		 */
		const CSS = ".qcn-logo{flex:none;display:grid;place-items:center;width:36px;height:36px;border-radius:var(--qu-r-lg)}" +
			".qcn-logo img{display:block;width:32px;height:32px}" +
			".qcn-preview{display:block;width:100%;height:auto;border-radius:var(--qu-r-lg);border:1px solid var(--qu-border)}" +
			"" +
			"" +
			".qcn-code-line{display:flex;align-items:center;flex-wrap:wrap;gap:var(--qu-s-2)}" +
			".qcn-code-label{color:var(--qu-subtle);font-size:var(--qu-fs-xs)}" +
			".qcn-code{letter-spacing:.04em}" +
			".qcn-actions{display:flex;flex-wrap:wrap;gap:var(--qu-s-2)}";
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-connectors/panel']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-connectors";
			tag.dataset.pluginCss = "dsh-qiao-connectors/panel";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		//#endregion
		//#region 扩展页
		const ITEM_ID = "qiao-connectors";
		/** 扩展页上的顺序：飞书在左，钉钉在右。 */
		const PROVIDERS = ["feishu", "dingtalk", "wecom", "tmeet"];
		/** 两家的 logo，与 qiao-im（IM 机器人设置）里的同一份。卡片的图标格不铺底色（brand）。 */
		/**
		 * 各家的品牌图标：dsh 0.3.0 官方连接器包（@deepseek-ai/dsh-client-ui-connectors，MIT）的 svg，原样内嵌，
		 * 和扩展页连接分区里腾讯文档、Notion、Linear 的同一套，大小一致（用户 12-14：钉钉的原来显得大）。
		 */
		const PROVIDER_ICONS = {"dingtalk": "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgdmlld0JveD0iMCAwIDM2IDM2IiBmaWxsPSJub25lIj48ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSg5LjYwMjQxOTM1NSA1KSBzY2FsZSgwLjgzODcwOTY3NykiIGZpbGwtcnVsZT0iZXZlbm9kZCI+PG1hc2sgaWQ9ImRpbmd0YWxrLW1hcmstbWFzayIgZmlsbD0iI2ZmZiI+PHBhdGggZD0iTTAgMGgyMC4wMjV2MzFIMHoiIC8+PC9tYXNrPjxwYXRoIGQ9Ik0xOC45NzUgMTQuNTE3QzEzLjk2MyAxMC43MDQgOC4zMTMgNS42NTQgMi4xMTguMjQgMS42My0uMTg3IDEuMTk3LS4wMi45OC41NDgtLjQxNiA0LjE4LjkzNiA3LjQwNSAzLjEyMyA5LjI2NWMyLjE5NSAxLjg2NyA1LjQ1OSAzLjU4NiA3LjQ1OCA0LjQ5OC4wNzguMDM1LjAxLjE0OC0uMDY5LjExNEM2Ljg0IDEyLjI4MyA0LjI4NSAxMS4xMzIuODIgOC41Yy0uMzczLS4yODQtLjc1LS4xNzQtLjc5Ni4zOC0uMjgzIDMuNDcyIDEuOTcyIDYuMTk4IDQuNDg5IDcuMTIgMS41NTcuNTcxIDMuMjYxLjg4NyA0Ljg0MiAxLjA3NS4wODIuMDEuMDY0LjEzLS4wMi4xMy0yLjAzNi4wMDctNC40OTctLjQ3NC02LjYyNi0xLjI4LS40NS0uMTctLjYwNS4xODMtLjUzNS40NjMuMzYzIDEuNDY3IDIuMjA1IDMuNzEgNS4xMzYgNC4xOC41NDguMDg5IDEuMTMzLjEgMS42NTMuMDg1LjEyNC0uMDAzLjE1NC4wNjQuMTE0LjE1OCAwIDAtMS45OTIgMy4zNjItMi4wNzkgMy41MDUtLjA2OC4xMTItLjAyNi4yMDIuMTE1LjIwMmgyLjYyOGMuMTIxIDAgLjE5Ni4wNzcuMTM0LjE3OS0uMDYyLjEwMS0zLjUwOSA1LjczMy0zLjY3MiA2LjAwMi0uMTQyLjIzNC4wMjYuNDEzLjI5Mi4yMmwxMS41OTctOC4zNjVjLjE0NC0uMTA0LjExLS4yNDUtLjA5My0uMjQ1aC0yLjM1N2MtLjE1MyAwLS4xODgtLjEwMS0uMDgzLS4yMDUuMTA1LS4xMDMgMi42NzUtMi42MjcgMy41ODctMy41Ny45NTItLjk4NiAxLjQzOC0yLjc5Mi0uMTcxLTQuMDE2IiBmaWxsPSIjMDA3RkZGIiBtYXNrPSJ1cmwoI2Rpbmd0YWxrLW1hcmstbWFzaykiIC8+PC9nPjwvc3ZnPgo=", "feishu": "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgdmlld0JveD0iMCAwIDM2IDM2IiBmaWxsPSJub25lIj48ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSgxLjU1NDE1MjkwOSAyLjE1Mjk2MDAwOCkgc2NhbGUoMS45ODA4MDQ0ODEpIj48cGF0aCBkPSJNOC41NjExIDguMjYyODdMOC41OTMyMiA4LjIzMDc1QzguNjE0MSA4LjIwOTg4IDguNjM2NTggOC4xODczOSA4LjY1OTA2IDguMTY2NTJMOC43MDQwMiA4LjEyMzE2TDguODM3MyA3Ljk5MTQ4TDkuMDIwMzcgNy44MTMyNEw5LjE3NjEzIDcuNjU5MDhMOS4zMjIyNiA3LjUxNDU2TDkuNDc0ODEgNy4zNjM2MUw5LjYxNDUyIDcuMjI1NTFMOS44MTA0MyA3LjAzMjgxQzkuODQ3MzcgNi45OTU4OCA5Ljg4NTkgNi45NjA1NSA5LjkyNDQ0IDYuOTI1MjJDOS45OTUxIDYuODYwOTkgMTAuMDY5IDYuNzk4MzYgMTAuMTQyOCA2LjczNzM0QzEwLjIxMTkgNi42ODI3NCAxMC4yODI1IDYuNjI5NzUgMTAuMzU0OCA2LjU3ODM2QzEwLjQ1NiA2LjUwNjEgMTAuNTYwMyA2LjQ0MDI2IDEwLjY2NjMgNi4zNzYwM0MxMC43NzA3IDYuMzE1MDEgMTAuODc4MyA2LjI1NzIgMTAuOTg3NSA2LjIwMjZDMTEuMDkwMyA2LjE1MjgyIDExLjE5NjMgNi4xMDYyNSAxMS4zMDM4IDYuMDY0NUMxMS4zNjMzIDYuMDQwNDEgMTEuNDI0MyA2LjAxOTU0IDExLjQ4NTMgNS45OTg2NkMxMS41MTU4IDUuOTg5MDMgMTEuNTQ2MyA1Ljk3Nzc5IDExLjU3ODQgNS45NjgxNUMxMS4zMDcxIDQuOTAwMjggMTAuODEwOSAzLjkwNDY4IDEwLjEyMiAzLjA0NTU2QzkuOTg4NjggMi44ODAxNiA5Ljc4NjM0IDIuNzgzODEgOS41NzQzOCAyLjc4MzgxSDMuOTQ1OThDMy44ODgxNyAyLjc4MzgxIDMuODQgMi44MzAzOCAzLjg0IDIuODg5OEMzLjg0IDIuOTIzNTIgMy44NTYwNSAyLjk1NDAzIDMuODgzMzUgMi45NzQ5MUM1LjgwMzkxIDQuMzgzMjEgNy4zOTY4OSA2LjE5Mjk3IDguNTQ4MjYgOC4yNzczMkw4LjU2MTEgOC4yNjI4N1oiIGZpbGw9IiMwMEQ2QjkiIC8+CjxwYXRoIGQ9Ik02LjMyNDI0IDEzLjIxNjhDOS4yMzA3NyAxMy4yMTY4IDExLjc2MzEgMTEuNjEyNiAxMy4wODMxIDkuMjQyMzhDMTMuMTI5NyA5LjE1ODg3IDEzLjE3NDcgOS4wNzUzNyAxMy4yMTggOC45OTAyNkMxMy4xNTIyIDkuMTE3MTIgMTMuMDc4MyA5LjIzOTE3IDEyLjk5NjQgOS4zNTQ3OEMxMi45Njc1IDkuMzk0OTMgMTIuOTM4NiA5LjQzNTA4IDEyLjkwODEgOS40NzUyMkMxMi44Njk2IDkuNTI1IDEyLjgzMSA5LjU3MTU3IDEyLjc5MDkgOS42MTgxNEMxMi43NTg4IDkuNjU1MDcgMTIuNzI2NiA5LjY5MDQgMTIuNjkyOSA5LjcyNTczQzEyLjYyNTUgOS43OTYzOCAxMi41NTQ4IDkuODYzODMgMTIuNDgwOSA5LjkyNjQ2QzEyLjQzOTIgOS45NjE3OCAxMi4zOTkxIDkuOTk1NTEgMTIuMzU1NyAxMC4wMjc2QzEyLjMwNTkgMTAuMDY2MiAxMi4yNTQ1IDEwLjEwMzEgMTIuMjAzMSAxMC4xMzY4QzEyLjE3MSAxMC4xNTkzIDEyLjEzNzMgMTAuMTgwMiAxMi4xMDM2IDEwLjIwMTFDMTIuMDY5OSAxMC4yMjE5IDEyLjAzNDUgMTAuMjQyOCAxMS45OTc2IDEwLjI2MzdDMTEuOTI1MyAxMC4zMDM4IDExLjg0OTkgMTAuMzQyNCAxMS43NzQ0IDEwLjM3NjFDMTEuNzA4NSAxMC40MDUgMTEuNjQxMSAxMC40MzIzIDExLjU3MzcgMTAuNDU4QzExLjQ5OTggMTAuNDg1MyAxMS40MjU5IDEwLjUwOTQgMTEuMzQ4OCAxMC41MzAyQzExLjIzNDggMTAuNTYyNCAxMS4xMjA4IDEwLjU4NjQgMTEuMDAzNiAxMC42MDQxQzEwLjkyMDEgMTAuNjE3IDEwLjgzMzQgMTAuNjI2NiAxMC43NDgzIDEwLjYzM0MxMC42NTgzIDEwLjYzOTQgMTAuNTY2OCAxMC42NDEgMTAuNDc1MyAxMC42NDFDMTAuMzc0MSAxMC42Mzk0IDEwLjI3MjkgMTAuNjMzIDEwLjE3MDIgMTAuNjIxOEMxMC4wOTQ3IDEwLjYxMzcgMTAuMDE5MiAxMC42MDI1IDkuOTQzNzUgMTAuNTg5N0M5Ljg3NzkxIDEwLjU3ODQgOS44MTIwOCAxMC41NjQgOS43NDYyNCAxMC41NDc5QzkuNzEwOTEgMTAuNTM5OSA5LjY3NzE5IDEwLjUzMDIgOS42NDE4NiAxMC41MjA2QzkuNTQ1NTEgMTAuNDk0OSA5LjQ0OTE2IDEwLjQ2NzYgOS4zNTI4MSAxMC40NDAzQzkuMzA0NjQgMTAuNDI1OSA5LjI1NjQ2IDEwLjQxMyA5LjIwOTg5IDEwLjM5ODZDOS4xMzc2MyAxMC4zNzc3IDkuMDY2OTggMTAuMzU1MiA4Ljk5NjMyIDEwLjMzMjdDOC45Mzg1MSAxMC4zMTUxIDguODgwNyAxMC4yOTU4IDguODIyODkgMTAuMjc2NUM4Ljc2ODI5IDEwLjI1ODkgOC43MTIwOSAxMC4yNDEyIDguNjU3NDkgMTAuMjIxOUw4LjU0NTA4IDEwLjE4MzRDOC41MDAxMiAxMC4xNjczIDguNDUzNTUgMTAuMTUxMyA4LjQwODU5IDEwLjEzNTJMOC4zMTIyNCAxMC4wOTk5QzguMjQ4MDEgMTAuMDc3NCA4LjE4Mzc4IDEwLjA1MzMgOC4xMjExNSAxMC4wMjkyQzguMDg0MjEgMTAuMDE0OCA4LjA0NzI4IDEwLjAwMTkgOC4wMTAzNSA5Ljk4NzQ4QzcuOTYwNTcgOS45NjgyMSA3LjkxMjM5IDkuOTQ4OTQgNy44NjI2MSA5LjkyOTY3QzcuODExMjMgOS45MDg3OSA3Ljc1ODIzIDkuODg3OTIgNy43MDY4NSA5Ljg2NzA0TDcuNjA1NjggOS44MjUyOUw3LjQ4MDQzIDkuNzczOUw3LjM4NDA4IDkuNzMzNzZMNy4yODQ1MiA5LjY5MDRMNy4xOTc4IDkuNjUxODZMNy4xMTkxMiA5LjYxNjUzTDcuMDM4ODMgOS41Nzk2TDYuOTU2OTMgOS41NDEwNkw2Ljg1MjU1IDkuNDkyODhMNi43NDMzNiA5LjQ0MTVDNi43MDQ4MiA5LjQyMjIzIDYuNjY2MjggOS40MDQ1NiA2LjYyNzc0IDkuMzg1MjlMNi41Mjk3OCA5LjMzNzEyQzQuODAxOTIgOC40NzQ4IDMuMjQyNjcgNy4zMTIxOCAxLjkyMjY5IDUuOTAyMjdDMS44ODI1NCA1Ljg2MDUyIDEuODE2NyA1Ljg1NzMxIDEuNzczMzUgNS44OTc0NkMxLjc1MjQ3IDUuOTE2NzMgMS43Mzk2MiA1Ljk0NTYzIDEuNzM5NjIgNS45NzQ1NEwxLjc0Mjg0IDEwLjk0MTNWMTEuMzQ0NEMxLjc0Mjg0IDExLjU3ODggMS44NTg0NSAxMS43OTcyIDIuMDUyNzYgMTEuOTI3M0MzLjMxNjU0IDEyLjc3MiA0LjgwMzUzIDEzLjIyIDYuMzI0MjQgMTMuMjE2OFoiIGZpbGw9IiMzMzcwRkYiIC8+CjxwYXRoIGQ9Ik0xNC44NjU2IDYuMjE1MzlDMTMuODg0NCA1LjczNTI1IDEyLjc2MTkgNS42MzI0OCAxMS43MTAxIDUuOTI3OTVDMTEuNjY1MiA1Ljk0MDc5IDExLjYyMTggNS45NTM2NCAxMS41Nzg0IDUuOTY2NDlDMTEuNTQ3OSA1Ljk3NjEyIDExLjUxNzQgNS45ODU3NiAxMS40ODUzIDUuOTk3QzExLjQyNDMgNi4wMTc4NyAxMS4zNjMzIDYuMDQwMzYgMTEuMzAzOSA2LjA2Mjg0QzExLjE5NjMgNi4xMDQ1OSAxMS4wOTE5IDYuMTUxMTYgMTAuOTg3NSA2LjIwMDk0QzEwLjg3ODMgNi4yNTM5MyAxMC43NzA3IDYuMzExNzQgMTAuNjY2MyA2LjM3Mjc2QzEwLjU1ODggNi40MzUzOSAxMC40NTYgNi41MDI4MyAxMC4zNTQ4IDYuNTc1MDlDMTAuMjgyNSA2LjYyNjQ4IDEwLjIxMTkgNi42Nzk0NyAxMC4xNDI4IDYuNzM0MDdDMTAuMDY3NCA2Ljc5NTA5IDkuOTk1MTEgNi44NTYxMSA5LjkyNDQ1IDYuOTIxOTVDOS44ODU5MSA2Ljk1NzI4IDkuODQ4OTggNi45OTI2MSA5LjgxMDQ0IDcuMDI5NTRMOS42MTQ1MyA3LjIyMjI0TDkuNDc0ODIgNy4zNjAzNEw5LjMyMjI3IDcuNTExMjlMOS4xNzYxNCA3LjY1NTgxTDkuMDIwMzggNy44MDk5N0w4LjgzODkyIDcuOTg5ODJMOC43MDU2NCA4LjEyMTVMOC42NjA2NyA4LjE2NDg1QzguNjM5OCA4LjE4NTczIDguNjE3MzIgOC4yMDgyMSA4LjU5NDgzIDguMjI5MDlMOC41NjI3MiA4LjI2MTJMOC41MTI5NCA4LjMwNzc3QzguNDkzNjcgOC4zMjU0NCA4LjQ3NiA4LjM0MTQ5IDguNDU2NzMgOC4zNTkxNkM3Ljk3MzM4IDguODAzOTcgNy40MzM4MyA5LjE4NDU1IDYuODU0MTMgOS40OTQ0N0w2Ljk1ODUgOS41NDI2NUw3LjA0MDQgOS41ODExOUw3LjEyMDY5IDkuNjE4MTJMNy4xOTkzOCA5LjY1MzQ1TDcuMjg2MDkgOS42OTE5OUw3LjM4NTY1IDkuNzM1MzRMNy40ODIgOS43NzU0OUw3LjYwNzI1IDkuODI2ODhMNy43MDg0MiA5Ljg2ODYzQzcuNzU5ODEgOS44ODk1IDcuODEyOCA5LjkxMDM4IDcuODY0MTkgOS45MzEyNUM3LjkxMjM2IDkuOTUwNTIgNy45NjIxNCA5Ljk2OTggOC4wMTE5MiA5Ljk4OTA3QzguMDQ4ODYgMTAuMDAzNSA4LjA4NTc5IDEwLjAxNjQgOC4xMjI3MiAxMC4wMzA4QzguMTg2OTYgMTAuMDU0OSA4LjI1MTE5IDEwLjA3NzQgOC4zMTM4MiAxMC4xMDE1TDguNDEwMTYgMTAuMTM2OEM4LjQ1NTEzIDEwLjE1MjkgOC41MDAwOSAxMC4xNjg5IDguNTQ2NjYgMTAuMTg1TDguNjU5MDcgMTAuMjIzNUM4LjcxMzY2IDEwLjI0MTIgOC43NjgyNiAxMC4yNjA0IDguODI0NDcgMTAuMjc4MUM4Ljg4MjI4IDEwLjI5NzQgOC45NDAwOCAxMC4zMTUgOC45OTc4OSAxMC4zMzQzQzkuMDY4NTUgMTAuMzU2OCA5LjE0MDgxIDEwLjM3NzcgOS4yMTE0NyAxMC40MDAyQzkuMjU5NjQgMTAuNDE0NiA5LjMwNzgyIDEwLjQyOTEgOS4zNTQzOSAxMC40NDE5QzkuNDUwNzMgMTAuNDY5MiA5LjU0NzA4IDEwLjQ5NjUgOS42NDM0MyAxMC41MjIyQzkuNjc4NzYgMTAuNTMxOCA5LjcxMjQ4IDEwLjUzOTkgOS43NDc4MSAxMC41NDk1QzkuODEzNjUgMTAuNTY1NiA5Ljg3OTQ5IDEwLjU3ODQgOS45NDUzMyAxMC41OTEyQzEwLjAyMDggMTAuNjA0MSAxMC4wOTYzIDEwLjYxNTMgMTAuMTcxNyAxMC42MjM0QzEwLjI3NDUgMTAuNjM0NiAxMC4zNzU3IDEwLjY0MSAxMC40NzY5IDEwLjY0MjZDMTAuNTY4NCAxMC42NDQyIDEwLjY1OTkgMTAuNjQxIDEwLjc0OTggMTAuNjM0NkMxMC44MzY2IDEwLjYyODIgMTAuOTIxNyAxMC42MTg1IDExLjAwNTIgMTAuNjA1N0MxMS4xMjA4IDEwLjU4OCAxMS4yMzY0IDEwLjU2MjMgMTEuMzUwNCAxMC41MzE4QzExLjQyNTkgMTAuNTExIDExLjUwMTQgMTAuNDg2OSAxMS41NzUyIDEwLjQ1OTZDMTEuNjQyNyAxMC40MzU1IDExLjcxMDEgMTAuNDA4MiAxMS43NzYgMTAuMzc3N0MxMS44NTE0IDEwLjM0NCAxMS45MjY5IDEwLjMwNTQgMTEuOTk5MiAxMC4yNjUzQzEyLjAzNDUgMTAuMjQ2IDEyLjA2OTggMTAuMjI1MSAxMi4xMDUyIDEwLjIwMjZDMTIuMTQwNSAxMC4xODE4IDEyLjE3MjYgMTAuMTU5MyAxMi4yMDQ3IDEwLjEzODRDMTIuMjU2MSAxMC4xMDMxIDEyLjMwNzUgMTAuMDY3NyAxMi4zNTczIDEwLjAyOTJDMTIuNDAwNiA5Ljk5NzA5IDEyLjQ0MjQgOS45NjMzNyAxMi40ODI1IDkuOTI4MDRDMTIuNTU0OCA5Ljg2NTQyIDEyLjYyNTQgOS43OTc5NyAxMi42OTI5IDkuNzI3MzJDMTIuNzI2NiA5LjY5MTk5IDEyLjc1ODcgOS42NTY2NiAxMi43OTA4IDkuNjE5NzNDMTIuODMxIDkuNTczMTYgMTIuODcxMSA5LjUyNDk4IDEyLjkwODEgOS40NzY4MUMxMi45Mzg2IDkuNDM4MjcgMTIuOTY3NSA5LjM5ODEyIDEyLjk5NjQgOS4zNTYzN0MxMy4wNzY3IDkuMjQwNzUgMTMuMTUwNSA5LjEyMDMyIDEzLjIxNjQgOC45OTUwNkwxMy4yOTE5IDguODQ1NzJMMTMuOTYzMSA3LjUwODA3TDEzLjk3MTEgNy40OTIwMkMxNC4xOTI3IDcuMDEzNDggMTQuNDk0NiA2LjU4MzEyIDE0Ljg2NTYgNi4yMTUzOVoiIGZpbGw9IiMxMzNDOUEiIC8+CjwvZz48L3N2Zz4K", "wecom": "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgdmlld0JveD0iMCAwIDM2IDM2Ij48ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSg1LjUgNy41MTYxMjkpIHNjYWxlKDAuODA2NDUxNjEzKSI+PGcgZmlsbD0ibm9uZSIgZmlsbC1ydWxlPSJldmVub2RkIj48cGF0aCBmaWxsPSIjMDA4MkYwIiBkPSJNMjQuMjcgNi45YTEwLjc0NiAxMC43NDYgMCAwMC0xLjk0NS0yLjc2NEMyMC4yOTUgMi4wMzQgMTcuNDUzLjY4IDE0LjMyMi4zMjNhMTQuNzczIDE0Ljc3MyAwIDAwLTEuNjU2LS4wOTZjLS41MTEgMC0xLjA0NC4wMy0xLjU4NS4wODktMy4xNDQuMzQyLTYuMDAyIDEuNjktOC4wNDcgMy43OTJhMTAuNzU3IDEwLjc1NyAwIDAwLTEuOTU1IDIuNzU3IDkuNjM0IDkuNjM0IDAgMDAtMS4wMDMgNC4yNzdjMCAxLjkwOS41OCAzLjc5IDEuNjc4IDUuNDQyYTE0Ljk2IDE0Ljk2IDAgMDAyLjMwMiAyLjYzNHYuMDAybC0uMzc4IDIuOTc0Yy0uMDE1LjA0LS4wMzEuMDgtLjA0LjEyMy0uMDEuMDM5LS4wMTIuMDc5LS4wMTYuMTE5LS4wMDIuMDMtLjAxLjA2LS4wMS4wOTEgMCAuMDMzLjAwOC4wNjUuMDEuMDk4LjA1LjQ4OS40NTguODcyLjk2Ljg3Mi4xNzUgMCAuMzM3LS4wNS40NzgtLjEzMWwuMDE0LS4wMDhjLjAyLS4wMTIuMDQyLS4wMjMuMDYyLS4wMzZsLjkwMy0uNDU0IDIuNjktMS4zNTJhMTMuOTMgMTMuOTMgMCAwMDIuMzUuNDUzIDE0LjU0IDE0LjU0IDAgMDAzLjI0My0uMDA5IDE0LjA5MiAxNC4wOTIgMCAwMDMuMTczLS43NDIgMS43NTIgMS43NTIgMCAwMS0xLjE5Mi0xLjgzMmMtLjcyLjIzLTEuNDcyLjM5My0yLjI1LjQ4MmExMi4xNzIgMTIuMTcyIDAgMDEtMi43MTYuMDA4Yy0uMDktLjAxLS4xODItLjAyNS0uMjc0LS4wMzdhMTEuOTc2IDExLjk3NiAwIDAxLTEuNzgtLjM3MyAxLjIxNyAxLjIxNyAwIDAwLS4zNy0uMDU3Yy0uMiAwLS4zOTIuMDUzLS41ODguMTU0LS4wMjYuMDE0LS4wNS4wMjUtLjA3Ni4wNGwtMi4yMSAxLjMwMy0uMDk2LjA1Ny0uMDAzLjAwMWMtLjA0Ny4wMjgtLjA3NS4wMzktLjEuMDM5YS4xNS4xNSAwIDAxLS4xNDYtLjE1M2wuMDg1LS4zNDUuMDk4LS4zNzUuMTYyLS42MTQuMTc5LS42ODZhLjkzLjkzIDAgMDAtLjMzNC0xLjAzMyA5LjkwNiA5LjkwNiAwIDAxLS45MjMtLjc3N2MtLjUtLjQ3NS0uOTQtLjk5NC0xLjMxLTEuNTUtLjg2OS0xLjMwOC0xLjMyOC0yLjc5Mi0xLjMyOC00LjI5MyAwLTEuMTY0LjI2Ni0yLjI5Ny43OS0zLjM2NmE4LjYzMyA4LjYzMyAwIDAxMS41NjktMi4yMWMxLjY4LTEuNzI4IDQuMDQ1LTIuODM3IDYuNjU2LTMuMTIuNDU0LS4wNS45MDEtLjA3NSAxLjMyOC0uMDc1LjQ0OSAwIC45MTYuMDI3IDEuMzg4LjA4IDIuNTk5LjI5NiA0Ljk0OSAxLjQxIDYuNjE3IDMuMTM4YTguNjE4IDguNjE4IDAgMDExLjU2IDIuMjE1IDcuNTg0IDcuNTg0IDAgMDEuNzc4IDMuMzM4YzAgLjEyLS4wMDcuMjQtLjAxMy4zNmExLjc0NiAxLjc0NiAwIDAxMi4xNDkuMjUxYy4wMy4wMy4wNTQuMDYyLjA4LjA5M2E5LjExIDkuMTEgMCAwMC4wMzEtLjczOSA5LjYzNCA5LjYzNCAwIDAwLS45ODYtNC4yNDMiIC8+PHBhdGggZmlsbD0iI0ZCNjUwMCIgZD0iTTI0LjE0OSAyMi4xNDhhMS43IDEuNyAwIDAwLS4yMS0uMDM1IDUuMzc3IDUuMzc3IDAgMDEtMi45OTYtMS42N3YuMDAxYS40MTguNDE4IDAgMTAtLjUzNC42NGMuMDQxLjA0LjA4Mi4wNzguMTIxLjExOGE1LjM5IDUuMzkgMCAwMTEuNDc4IDIuNzYxIDEuNzE1IDEuNzE1IDAgMDAuMDU5LjM1NiAxLjc0OSAxLjc0OSAwIDAwMi45MjYuNzc3IDEuNzU0IDEuNzU0IDAgMDAtLjg0NC0yLjk0OCIgLz48cGF0aCBmaWxsPSIjMDA4MkYwIiBkPSJNMjkuOTQ0IDE3LjY3M2ExLjc1IDEuNzUgMCAwMC0yLjk4IDEuMDU2IDUuMzg4IDUuMzg4IDAgMDEtMS42NjcgMi45OTkuNDE5LjQxOSAwIDEwLjY0MS41MzRsLjExNy0uMTIxYTUuMzc2IDUuMzc2IDAgMDEyLjc1OC0xLjQ4IDEuNzEgMS43MSAwIDAwLjM1NS0uMDU4IDEuNzU0IDEuNzU0IDAgMDAuNzc2LTIuOTMiIC8+PHBhdGggZmlsbD0iIzJEQkMwMCIgZD0iTTIyLjUzIDEyLjcxN2ExLjc1NCAxLjc1NCAwIDAwMS4wNTQgMi45ODIgNS4zNzYgNS4zNzYgMCAwMTIuOTk2IDEuNjcuNDE5LjQxOSAwIDEwLjUzNC0uNjQxIDUuMzg5IDUuMzg5IDAgMDEtMS42LTIuODc5IDEuNjI1IDEuNjI1IDAgMDAtLjA1OC0uMzU1IDEuNzUgMS43NSAwIDAwLTIuOTI2LS43NzciIC8+PHBhdGggZmlsbD0iI0ZDMCIgZD0iTTIwLjU0MyAxOS4xOWExLjkzIDEuOTMgMCAwMC4wMTUtLjEwNiA1LjM5MyA1LjM5MyAwIDAxMS42NjgtMyAuNDIuNDIgMCAxMC0uNjQtLjUzNCA1LjM3NSA1LjM3NSAwIDAxLTIuODc2IDEuNiAxLjczIDEuNzMgMCAwMC0uMzU1LjA2IDEuNzU0IDEuNzU0IDAgMDAtLjc3NiAyLjkzIDEuNzUgMS43NSAwIDAwMi45NjQtLjk1IiAvPjwvZz48L2c+PC9zdmc+Cg==", "tencent-meeting": "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzNiIgaGVpZ2h0PSIzNiIgdmlld0JveD0iMCAwIDM2IDM2IiBmaWxsPSJub25lIj48ZyB0cmFuc2Zvcm09InRyYW5zbGF0ZSg1LjEgMTAuNTU4KSBzY2FsZSgwLjY1MikiPjxwYXRoIGZpbGwtcnVsZT0iZXZlbm9kZCIgY2xpcC1ydWxlPSJldmVub2RkIiBkPSJNMTIuNzUyIDE0Ljk5TDE5Ljc2NzUgMjIuMTExMkwyNi43NTQgMTUuMDE5OEwzMy43MjU4IDIyLjA5NTdMMzguMjk2MiAxNy40NTY3QzM5LjY0NjQgMTYuMDg1OSAzOS42NDY0IDEzLjg2NCAzOC4yOTYyIDEyLjQ5MzJMMzMuNzY5OSA3Ljg5ODZMMjYuNzU0IDAuNzc3ODMyTDEyLjc1MiAxNC45OVoiIGZpbGw9InVybCgjcGFpbnQwX2xpbmVhcl8zMTEyNV8yNjk3KSIgLz4KPHBhdGggZmlsbC1ydWxlPSJldmVub2RkIiBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik01LjczNjYzIDcuODk4NkwxLjIxMDM4IDEyLjQ5MzJDLTAuMTM5Nzg5IDEzLjg2NCAtMC4xMzk3ODkgMTYuMDg1OSAxLjIxMDM4IDE3LjQ1NjdMNS43NjYzNCAyMi4wODFMMTIuNzUyNSAxNC45OVYwLjc3NzgzMkw1LjczNjYzIDcuODk4NloiIGZpbGw9InVybCgjcGFpbnQxX2xpbmVhcl8zMTEyNV8yNjk3KSIgLz4KPHBhdGggZmlsbC1ydWxlPSJldmVub2RkIiBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0xMi43NTIgMTQuOTlMMTkuNzUzIDcuODgzOTJMMTIuNzUyIDAuNzc3ODMyVjE0Ljk5WiIgZmlsbD0idXJsKCNwYWludDJfbGluZWFyXzMxMTI1XzI2OTcpIiAvPgo8ZGVmcz4KPGxpbmVhckdyYWRpZW50IGlkPSJwYWludDBfbGluZWFyXzMxMTI1XzI2OTciIHgxPSIzOS4zMDg4IiB5MT0iNC4wMTQzNyIgeDI9IjEyLjc1MiIgeTI9IjQuMDE0MzciIGdyYWRpZW50VW5pdHM9InVzZXJTcGFjZU9uVXNlIj4KPHN0b3Agc3RvcC1jb2xvcj0iIzA0OTlGRCIgLz4KPHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMDA0REZGIiAvPgo8L2xpbmVhckdyYWRpZW50Pgo8bGluZWFyR3JhZGllbnQgaWQ9InBhaW50MV9saW5lYXJfMzExMjVfMjY5NyIgeDE9IjQuMTkxNiIgeTE9IjM3LjM0NDQiIHgyPSIxOS4wMDU4IiB5Mj0iMjcuMzA3NCIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiPgo8c3RvcCBzdG9wLWNvbG9yPSIjMDAzOEZGIiAvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwNDVFRkQiIC8+CjwvbGluZWFyR3JhZGllbnQ+CjxsaW5lYXJHcmFkaWVudCBpZD0icGFpbnQyX2xpbmVhcl8zMTEyNV8yNjk3IiB4MT0iMTguMTM5NCIgeTE9IjE0Ljk4OTciIHgyPSIxOC41MzgzIiB5Mj0iNi44MzQ0MiIgZ3JhZGllbnRVbml0cz0idXNlclNwYWNlT25Vc2UiPgo8c3RvcCBzdG9wLWNvbG9yPSIjMDAwMEI4IiAvPgo8c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwNDNCRkQiIC8+CjwvbGluZWFyR3JhZGllbnQ+CjwvZGVmcz4KPC9nPjwvc3ZnPgo="};
		/** 官方图标、预览图用的 id（腾讯会议在这里叫 tmeet，官方叫 tencent-meeting）。 */
		const BRAND_ID = { tmeet: "tencent-meeting" };
		function ProviderIcon({ provider }) {
			return h("span", { className: "qcn-logo", "data-provider": provider, "aria-hidden": true }, PROVIDER_ICONS[BRAND_ID[provider] ?? provider] ? h("img", { src: PROVIDER_ICONS[BRAND_ID[provider] ?? provider], alt: "" }) : null);
		}
		/** 连接中卡片上的一行：下载组件、等用户确认（链接已经有了）、其余「正在连接」。 */
		function busyText(t, provider, login) {
			if (login.stage === "installing") return t("busy.installing");
			if ((login.stage === "waiting" || login.stage === "configuring") && login.url && provider) return t(`busy.waiting.${provider}`);
			return t("connecting");
		}
		/** 一家的状态：`{ tone, text }`，tone 同扩展页卡片（ok / attention / busy / idle）。 */
		function cardStatus(t, data, provider) {
			const account = data?.account;
			if (account) return {
				tone: "ok",
				text: account.kind === "bot" ? t("connectedBot", { name: account.userName || account.userId }) : account.corpName ? t("connectedAsOrg", {
					name: account.userName ?? account.userId,
					org: account.corpName
				}) : t("connectedAs", { name: account.userName ?? account.userId })
			};
			if (isActive(data?.login)) return { tone: "busy", text: busyText(t, provider, data.login) };
			if (data?.login?.stage === "failed") return { tone: "attention", text: t("connectFailed") };
			return { tone: "idle", text: t("notConnected") };
		}
		/**
		 * 一家的细节弹窗，按状态（open-design 扩展页 v2 稿）：
		 * - 连接中：就是「跳转提醒」——链接准备好时由卡片自动弹出：一句该去哪儿做什么、「去飞书授权 / 复制链接 / 取消」，
		 *   点了跳转就收起，卡片上显示「等你在飞书里确认…」；链接还没好（点「查看」进来）时只有进度和「取消」；没有底部；
		 * - 已连接：账号、能做什么，底部「断开」；点「断开」（或卡片上的「断开」直接进来）是确认态，「确认断开 / 取消」，没有底部；
		 * - 失败：原因，底部「重试」；钉钉组织没开 CLI 数据访问时：原因、管理员名单，底部「打开开发者设置 / 重新连接」；
		 * - 未连接（点卡片进来）：说明、能做什么，底部「连接」。
		 * @param connect - 发起连接（卡片那边记下这一次连接，失败时自动再连一次）。
		 * @param onOpened - 用户点了跳转：记下打开过的链接。
		 */
		/**
		 * 官方功能预览图（dsh 0.3.0 官方连接器包的 previews，扩展页服务端 GET /qiao-extensions/v1/connector-preview/<id> 给）：
		 * 弹窗最上面一张，读不到就不放（用户 12-14：飞书、钉钉也放官方的图）。
		 */
		function PreviewImage({ t, provider }) {
			const [ok, setOk] = useState(true);
			if (!ok) return null;
			const lang = String(document.documentElement.lang || "zh").startsWith("zh") ? "zh" : "en";
			return h("img", { className: "qcn-preview", src: `/qiao-extensions/v1/connector-preview/${BRAND_ID[provider] ?? provider}?lang=${lang}`, alt: t("previewAlt", { name: t(`provider.${provider}`) }), onError: () => setOk(false) });
		}
		function ProviderDialog({ t, Dialog, Status, provider, data, act, connect, onOpened, confirming: initialConfirming, initialError, onClose }) {
			const [confirming, setConfirming] = useState(initialConfirming);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(initialError ?? null);
			const run = async (task, after) => {
				setBusy(true);
				setError(null);
				try {
					await task();
					after?.();
				} catch (e) {
					setError(e.message);
				} finally {
					setBusy(false);
				}
			};
			const name = t(`provider.${provider}`);
			const state = cardStatus(t, data, provider);
			const login = data?.login;
			const errorLine = error ? h(ui.Notice, { tone: "danger" }, error) : null;
			const button = (variant, label, onClick) => h(ui.Button, { variant: variant === "outline" ? "secondary" : variant, disabled: busy, onClick }, label);
			const reconnect = () => run(() => connect(provider));
			if (data?.account && confirming) return h(Dialog, { t, title: name, onClose, footer: false }, h(Status, { tone: "ok", text: state.text }), h("p", null, t(`disconnectConfirm.${provider}`)), errorLine, h("div", { className: "qcn-actions" }, button("danger", t("disconnectNow"), () => run(() => act("POST", `disconnect/${provider}`), onClose)), button("ghost", t("cancel"), onClose)));
			if (data?.account) return h(Dialog, { t, title: name, onClose, actions: button("danger-soft", t("disconnect"), () => setConfirming(true)) }, h(PreviewImage, { t, provider }), h("p", null, t("intro")), h(Status, { tone: "ok", text: state.text }), h(ui.Notice, { icon: null }, t(`desc.${provider}`)), provider === "wecom" ? h(ui.Notice, { icon: null }, t("note.wecom")) : null, errorLine);
			if (isActive(login)) {
				const cancel = button("ghost", t("cancel"), () => run(() => act("POST", `cancel/${provider}`), onClose));
				if (!login.url) return h(Dialog, { t, title: name, onClose, footer: false }, h(Status, { tone: "busy", text: login.stage === "waiting" ? t(`stage.waiting.${provider}`) : t(`stage.${login.stage}`) }), errorLine, h("div", { className: "qcn-actions" }, cancel));
				const step = login.stage === "configuring" ? "configuring" : "waiting";
				// 用 window.open 而不是 <a>：点完就收起弹窗，<a> 被卸掉后跳转不一定还会发生。
				const go = () => {
					onOpened(login.url);
					window.open(login.url, "_blank", "noopener");
					onClose();
				};
				return h(Dialog, { t, title: name, onClose, footer: false }, h("p", null, t(`prompt.${step}.${provider}`)), login.code ? h("div", { className: "qcn-code-line" }, h("span", { className: "qcn-code-label" }, t("code")), h(ui.Code, { className: "qcn-code" }, login.code)) : null, errorLine, h("div", { className: "qcn-actions" }, button("primary", t(`go.${step}.${provider}`), go), h(ui.CopyButton, { text: login.url, label: t("copy"), size: "md", variant: "secondary" }), cancel));
			}
			if (login?.stage === "failed") {
				const failure = login.error ?? {};
				if (failure.code === "admin_required") return h(Dialog, {
					t,
					title: name,
					onClose,
					actions: h(react.Fragment, null, failure.adminUrl ? h(ui.Button, { iconRight: h(ui.Icons.External), onClick: () => window.open(failure.adminUrl, "_blank", "noreferrer") }, t("adminLink")) : null, button("primary", t("reconnect"), reconnect))
				}, h(Status, { tone: "attention", text: state.text }), h(ui.Notice, { tone: "danger" }, t("adminRequired")), failure.admins ? h("p", { className: "qex-caption" }, t("admins", { names: failure.admins })) : null, errorLine);
				return h(Dialog, { t, title: name, onClose, actions: button("primary", t("retry"), reconnect) }, h(Status, { tone: "attention", text: state.text }), h(ui.Notice, { tone: "danger" }, t("failed", { message: failure.message ?? "" })), errorLine);
			}
			return h(Dialog, { t, title: name, onClose, actions: button("primary", t("connect"), reconnect) }, h(PreviewImage, { t, provider }), h("p", null, t("intro")), h(Status, { tone: "idle", text: state.text }), h(ui.Notice, { icon: null }, t(`desc.${provider}`)), provider === "wecom" ? h(ui.Notice, { icon: null }, t("note.wecom")) : null, errorLine);
		}
		/**
		 * 一次连接里卡片要做的事（status 每变一次看一遍）。返回下一步：
		 * - `prompt`：链接准备好了（新链接），弹跳转提醒；
		 * - `open`：飞书第二步的链接——用户点过上一个链接的，直接在浏览器里打开，不用再回来点；
		 * - `retry`：失败了，这一次还没自动重连过（组织没开 CLI 数据访问的除外，重连也没用），自动再连一次；
		 * - `failed`：自动重连过还是失败，弹出失败原因，让用户重试；
		 * - `done`：连上了、被取消了，这一次结束；
		 * - null：还在进行，什么都不用做。
		 * @param flow - `{ retried, prompted, opened }`：自动重连过没有、弹过哪个链接、用户打开过链接没有。
		 */
		function nextStep(flow, data) {
			const login = data?.login;
			if (data?.account || login == null || login.stage === "done" || login.stage === "cancelled") return "done";
			if (isActive(login)) {
				if (!login.url || login.url === flow.prompted) return null;
				return flow.opened && login.stage === "waiting" ? "open" : "prompt";
			}
			if (login.stage === "failed") return !flow.retried && login.error?.code !== "admin_required" ? "retry" : "failed";
			return null;
		}
		/**
		 * 扩展页「连接」分区的两张卡（飞书、钉钉）。操作直接在卡片上：未连接「连接」（点卡片本身也一样）、连接中或失败「查看」、已连接「断开」；
		 * 细节在弹窗（ProviderDialog）里。卡片与弹窗共用一份 useStatus，状态一致。
		 *
		 * 点「连接」不展开弹窗：卡片上显示进度，链接准备好了才弹跳转提醒（nextStep）。中途失败自动再连一次——飞书两步里
		 * CLI 偶尔报错但其实已经成了，再连一次会按真实状态接着走；还不行才弹出失败原因让用户点「重试」。
		 * 用户从浏览器、飞书切回来时马上刷新状态。
		 */
		function ConnectorCards({ t, Card, Dialog, Status }) {
			const { status, error, act, refresh } = useStatus();
			/** 弹窗：`{ provider, confirming, error? }`。 */
			const [dialog, setDialog] = useState(null);
			/** 这一页发起的连接，每家一份（nextStep 的 flow）；没有在连的是 undefined。 */
			const flows = useRef({});
			const connect = useCallback(async (provider, retried = false) => {
				const opened = retried && flows.current[provider]?.opened === true;
				flows.current[provider] = void 0;
				const next = await act("POST", `connect/${provider}`);
				flows.current[provider] = { retried, prompted: null, opened };
				return next;
			}, [act]);
			useEffect(() => {
				const back = () => {
					if (document.visibilityState === "visible") refresh();
				};
				window.addEventListener("focus", back);
				document.addEventListener("visibilitychange", back);
				return () => {
					window.removeEventListener("focus", back);
					document.removeEventListener("visibilitychange", back);
				};
			}, [refresh]);
			useEffect(() => {
				if (status === null) return;
				for (const provider of PROVIDERS) {
					const flow = flows.current[provider];
					if (flow === void 0) continue;
					const data = status.providers[provider];
					const step = nextStep(flow, data);
					if (step === "prompt" || step === "open") {
						flow.prompted = data.login.url;
						if (step === "open") window.open(data.login.url, "_blank", "noopener");
						else setDialog({ provider, confirming: false });
					} else if (step === "retry") {
						// connect 一开始就清掉这一份（请求在路上时 status 再变也不会重连第二次），新的一份沿用「打开过链接」。
						connect(provider, true).catch((e) => {
							flows.current[provider] = void 0;
							setDialog({ provider, confirming: false, error: e.message });
						});
					} else if (step === "failed") {
						flows.current[provider] = void 0;
						setDialog({ provider, confirming: false });
					} else if (step === "done") {
						flows.current[provider] = void 0;
						// 跳转提醒还开着就收起：卡片上已经是「已连接」。
						if (data?.account) setDialog((d) => (d?.provider === provider && !d.confirming ? null : d));
					}
				}
			}, [status, connect]);
			if (window.__QIAO_CONNECTORS__ == null) return null;
			const cards = PROVIDERS.map((provider) => {
				const state = status === null ? (error ? { tone: "attention", text: t("loadError", { message: error.message }) } : null) : cardStatus(t, status.providers[provider], provider);
				const show = (confirming = false) => setDialog({ provider, confirming });
				let action;
				if (status === null) action = void 0;
				else if (state.tone === "idle") action = {
					label: t("connect"),
					variant: "primary",
					onClick: () => {
						connect(provider).catch((e) => setDialog({ provider, confirming: false, error: e.message }));
					}
				};
				else if (state.tone === "ok") action = { label: t("disconnect"), onClick: () => show(true) };
				else action = { label: t("view"), onClick: () => show() };
				return h(Card, {
					key: provider,
					icon: h(ProviderIcon, { provider }),
					brand: true,
					title: t(`provider.${provider}`),
					// 扩展页把连接分区画成一家一行（参考 dsh 0.3.0 的连接器页），这一行说能做什么。
					description: t(`desc.${provider}`),
					status: state?.text ?? null,
					tone: state?.tone ?? "idle",
					action,
					// 点卡片本身是看说明和细节（没连的有官方预览图，同腾讯文档等）；连接用右边的按钮。
					onOpen: status === null ? void 0 : () => show()
				});
			});
			const open = dialog === null || status === null ? null : h(ProviderDialog, {
				key: `${dialog.provider}:${dialog.confirming}`,
				t,
				Dialog,
				Status,
				provider: dialog.provider,
				data: status.providers[dialog.provider],
				act,
				connect,
				onOpened: (url) => {
					const flow = flows.current[dialog.provider];
					if (flow !== void 0) {
						flow.opened = true;
						flow.prompted = url;
					}
				},
				confirming: dialog.confirming,
				initialError: dialog.error,
				onClose: () => setDialog(null)
			});
			return h(react.Fragment, null, cards, open);
		}
		//#endregion
		/** Required services: the locale runtime and the UI slot registry. */
		const inject = ["locale", "slots"];
		/**
		 * 在扩展页（dsh-qiao-extensions）的「连接」分区注册：总览上是飞书、钉钉两张卡，细节在弹窗里。
		 * 卡片、弹窗外框与状态行用扩展页传来的 Card、Dialog、Status。不单独占侧栏入口。
		 * @param ctx - client cordis context.
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-connectors: dictionaries");
			installCss();
			const t = ctx.locale.bind(NS);
			function ConnectorsItem({ view, Card, Dialog, Status }) {
				return view === "card" ? h(ConnectorCards, { t, Card, Dialog, Status }) : null;
			}
			ctx.slots.inject("qiao.extensions.connect", () => ctx.slots.register({
				name: "qiao.extensions.connect",
				id: ITEM_ID,
				order: 10,
				label: () => t("title"),
				locale: NS
			}, ConnectorsItem));
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.cardStatus = cardStatus;
		exports.nextStep = nextStep;
		return module.exports;
	}
});
