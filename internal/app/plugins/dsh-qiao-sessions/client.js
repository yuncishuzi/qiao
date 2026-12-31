window.__ModuleLoader__.load({
	id: "dsh-qiao-sessions",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		let primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		const ui = require("dsh-qiao-ui");
		const jsx = react_jsx_runtime.jsx;
		const jsxs = react_jsx_runtime.jsxs;
		//#region 文案
		const NS = "qiaoSessions";
		const DICTS = {
			zh: {
				menu: "删除会话",
				title: "删除会话？",
				desc: "“{title}”的对话记录会被永久删除，无法恢复。它派生的子 Agent 会话也会一起删除。只想先藏起来可以用「归档」。",
				untitled: "未命名会话",
				cancel: "取消",
				confirm: "删除",
				stopTitle: "停止并删除会话？",
				stopDesc: "“{title}”还有正在进行的工作。删除会先停掉它们，再永久删除对话记录和它派生的子 Agent 会话，无法恢复。",
				stopActivity: "将被停止的工作",
				stopConfirm: "停止并删除",
				deleting: "正在删除…",
				turn: "进行中的回合",
				subagents: "{n} 个运行中的子 Agent：{names}",
				jobs: "{n} 个后台任务：{names}",
				schedules: "{n} 个定时任务：{names}",
				other: "{n} 项其他工作（{kind}）",
				listSeparator: "、",
				failed: "没能删除：{message}"
			},
			en: {
				menu: "Delete session",
				title: "Delete session?",
				desc: "The conversation in “{title}” will be permanently deleted and can't be recovered. Subagent sessions it started are deleted too. To just hide it, use Archive.",
				untitled: "Untitled session",
				cancel: "Cancel",
				confirm: "Delete",
				stopTitle: "Stop and delete session?",
				stopDesc: "“{title}” still has work in progress. Deleting stops it first, then permanently deletes the conversation and the subagent sessions it started. This can't be undone.",
				stopActivity: "Work that will be stopped",
				stopConfirm: "Stop and delete",
				deleting: "Deleting…",
				turn: "The turn in progress",
				subagents: "{n} running subagent(s): {names}",
				jobs: "{n} background job(s): {names}",
				schedules: "{n} scheduled task(s): {names}",
				other: "{n} other item(s) of work ({kind})",
				listSeparator: ", ",
				failed: "Couldn't delete: {message}"
			}
		};
		//#endregion
		//#region 待确认的删除
		/** 当前要确认删除的会话 `{ sessionId, title }`；菜单关上后它的组件就卸载了，所以确认框放在 shell.overlay 里，靠这里传话。 */
		let pending = null;
		const listeners = new Set();
		function setPending(value) {
			pending = value;
			for (const listener of listeners) listener();
		}
		function usePending() {
			return (0, react.useSyncExternalStore)((listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			}, () => pending);
		}
		//#endregion
		//#region 本次运行删掉的会话
		/**
		 * 本次运行里打开过的会话删了文件仍加载在 dsh 内存里，「显示已归档」时还会列出来，直到 dsh 重启；
		 * 按 id 把这些行藏起来。node 半边记着本次运行删掉的 id（页面刷新后从 `__QIAO_DELETED_SESSIONS__` 读回）。
		 */
		const hidden = new Set(Array.isArray(globalThis.__QIAO_DELETED_SESSIONS__) ? globalThis.__QIAO_DELETED_SESSIONS__ : []);
		let hiddenStyle = null;
		function renderHidden() {
			if (hiddenStyle === null) {
				hiddenStyle = document.createElement("style");
				hiddenStyle.dataset.plugin = "dsh-qiao-sessions";
				hiddenStyle.dataset.pluginCss = "dsh-qiao-sessions/hidden";
				document.head.appendChild(hiddenStyle);
			}
			hiddenStyle.textContent = [...hidden].map((id) => `[data-row-key=${JSON.stringify(`session:${id}`)}]`).join(",") + (hidden.size === 0 ? "" : "{display:none!important}");
		}
		function hide(ids) {
			for (const id of ids) hidden.add(id);
			renderHidden();
		}
		//#endregion
		/** 别的插件删了会话时发的 DOM 事件：`detail.ids` 是删掉的会话 id。 */
		const DELETED_EVENT = "qiao:sessions-deleted";
		//#region 删除
		const API = "/qiao-sessions/v1/";
		async function requestDelete(sessionId) {
			const response = await fetch(API + "delete", {
				method: "POST",
				headers: { "content-type": "application/json", accept: "application/json", "x-qiao-sessions": "1" },
				credentials: "same-origin",
				body: JSON.stringify({ sessionId })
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
		/**
		 * 归档被拒是因为会话还在运行（与 dsh-client-ui-workspace 的 activeSessionRefusal 同一判断）：
		 * 返回 Host 报的还在跑的工作（回合、子 Agent、后台任务、定时任务…），别的失败返回 undefined。
		 */
		function activeRefusal(reason) {
			if (!(reason instanceof Error) || reason.name !== "WorkspaceArchiveError" || reason.rpcError?.code !== "workspace/session-active") return void 0;
			const activity = reason.rpcError.details?.activity;
			return Array.isArray(activity) ? activity : [];
		}
		/** 一类工作一行：数量和名字（没有名字就用 id）。不认识的类别走通用的一行。 */
		function activityLine(entry, t) {
			const items = Array.isArray(entry?.items) ? entry.items : [];
			const n = items.length;
			const names = items.map((item) => item.label ?? item.id).join(t("listSeparator"));
			switch (entry?.kind) {
				case "turn": return t("turn");
				case "subagent": return t("subagents", { n, names });
				case "job": return t("jobs", { n, names });
				case "schedule": return t("schedules", { n, names });
				default: return t("other", { n, kind: String(entry?.kind) });
			}
		}
		/**
		 * 先用 dsh 自己的归档：当前打开的会话会被关掉、回到空白页。会话还有在跑的工作（包括定时任务）时归档会被拒，
		 * 确认框列出这些工作，用户再点「停止并删除」才带 `stopActivity` 归档（dsh 会先停掉回合、子 Agent、后台任务和定时任务）。
		 * 再删存储里的文件夹，最后让会话列表重新拉一次，侧栏里就没有它了。
		 */
		async function deleteSession(ctx, sessionId, stopActivity) {
			const workspace = ctx.get("uiWorkspace");
			if (workspace === void 0) throw new Error("uiWorkspace unavailable");
			await workspace.archiveSession(sessionId, stopActivity ? { stopActivity: true } : {});
			const result = await requestDelete(sessionId);
			hide([sessionId, ...Array.isArray(result?.deleted) ? result.deleted : []]);
			await ctx.get("sessions")?.refresh?.();
		}
		//#endregion
		//#region 界面
		// 只排版：确认框、按钮由 qiao-ui 画，颜色只用 --qu-* 令牌。
		const CSS = ".qiao-session-delete-body{display:flex;flex-direction:column;gap:var(--qu-s-3)}" +
			".qiao-session-delete-body p{margin:0}" +
			".qiao-session-delete-activity{margin:0;padding-left:var(--qu-s-5)}";
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-sessions']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-sessions";
			tag.dataset.pluginCss = "dsh-qiao-sessions";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		function DeleteSessionDialog({ ctx, t }) {
			const target = usePending();
			const [busy, setBusy] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)(null);
			(0, react.useEffect)(() => {
				setBusy(false);
				setError(null);
			}, [target]);
			if (target === null) return null;
			const close = () => {
				if (!busy) setPending(null);
			};
			const stopping = Array.isArray(target.activity);
			// 「在删」由这里管（busy 交给 ConfirmDialog：按钮转圈、读屏播报「正在删除…」、期间不让关）：
			// 被拒后要换成「停止并删除」的确认，不能等 onConfirm 的 Promise 结束才放开。
			const confirm = async () => {
				if (busy) return;
				setBusy(true);
				setError(null);
				try {
					await deleteSession(ctx, target.sessionId, stopping);
					setPending(null);
				} catch (reason) {
					const activity = stopping ? void 0 : activeRefusal(reason);
					if (activity !== void 0) {
						// 还有在跑的工作：换成「停止并删除」的确认，列出会被停掉的工作。
						setPending({ ...target, activity });
						return;
					}
					setBusy(false);
					setError(t("failed", { message: reason instanceof Error ? reason.message : String(reason) }));
				}
			};
			const title = typeof target.title === "string" && target.title.trim() !== "" ? target.title.trim() : t("untitled");
			return jsx(ui.ConfirmDialog, {
				open: true,
				danger: true,
				width: 420,
				title: t(stopping ? "stopTitle" : "title"),
				confirmText: t(stopping ? "stopConfirm" : "confirm"),
				cancelText: t("cancel"),
				busy,
				busyText: t("deleting"),
				error,
				onCancel: close,
				onConfirm: confirm,
				children: jsxs("div", { className: "qiao-session-delete-body", "aria-busy": busy || void 0, children: [
					jsx("p", { children: t(stopping ? "stopDesc" : "desc", { title }) }),
					stopping && target.activity.length > 0 ? jsx("ul", {
						className: "qiao-session-delete-activity",
						"aria-label": t("stopActivity"),
						children: target.activity.map((entry, index) => jsx("li", { children: activityLine(entry, t) }, `${String(entry?.kind)}-${String(index)}`))
					}) : null
				] })
			});
		}
		//#endregion
		/** Required services: the locale runtime, the UI slot registry and the context menu registry (dsh 0.2.2). */
		const inject = ["locale", "slots", "contextMenus"];
		/**
		 * 在工作区侧栏会话的「…」菜单（ctx.contextMenus 的 session 目标）最后加「删除会话」，确认框挂在 shell.overlay。
		 * @param ctx - client cordis context.
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-sessions: dictionaries");
			installCss();
			renderHidden();
			// 别的插件整批删了会话（dsh-qiao-workspaces 的「删除项目和会话」）：同样藏起还加载在 dsh 内存里的那几行。
			ctx.effect(() => {
				const onDeleted = (event) => {
					const ids = Array.isArray(event?.detail?.ids) ? event.detail.ids.filter((id) => typeof id === "string" && id !== "") : [];
					if (ids.length) hide(ids);
				};
				document.addEventListener(DELETED_EVENT, onDeleted);
				return () => document.removeEventListener(DELETED_EVENT, onDeleted);
			}, "qiao-sessions: deleted elsewhere");
			// dsh 0.2.2 起会话菜单的内置项（置顶、重命名、分叉、归档…）走 ctx.contextMenus；旧插槽
			// `sidebar.workspaces.session.menu.item` 的内容固定排在归档之前，删除挂在那里会跑到归档上面。
			// 这里和归档一样注册成 afterContent，order 900 > 归档的 600，删除就排在最底下。
			const t = ctx.locale.bind(NS);
			ctx.slots.inject("contextMenu.icon", () => ctx.slots.register({
				name: "contextMenu.icon",
				key: "qiao-sessions.delete"
			}, primitives.IconTrashOutlineRegular));
			ctx.effect(() => ctx.contextMenus.register({
				id: "qiao-sessions.delete",
				target: "session",
				order: 900,
				observe: () => [ctx.locale],
				resolve: ({ sessionId, displayTitle }) => [{
					id: "delete",
					label: t("menu"),
					icon: { key: "qiao-sessions.delete" },
					danger: true,
					separatorBefore: true,
					afterContent: true,
					run: () => {
						setPending({ sessionId, title: displayTitle });
					}
				}]
			}), "qiao-sessions: delete menu action");
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "qiao-sessions.delete",
				locale: NS,
				inject: () => ({ ctx })
			}, DeleteSessionDialog));
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
