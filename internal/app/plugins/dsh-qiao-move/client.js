window.__ModuleLoader__.load({
	id: "dsh-qiao-move",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		const ui = require("dsh-qiao-ui");
		const h = react.createElement;
		const { useEffect, useState, useSyncExternalStore } = react;
		//#region 文案
		const NS = "qiaoMove";
		const DICTS = {
			zh: {
				suggestTitle: "移到单独的项目「{name}」",
				suggestFiles: "{n} 个文件",
				suggestMemories: "{n} 条记忆",
				suggestTail: "一起移过去",
				listSeparator: " · ",
				dismiss: "不用",
				move: "移过去",
				movedTitle: "已移到「{project}」",
				open: "打开",
				continueTitle: "接着「{title}」",
				untitled: "未命名会话",
				menu: "移到项目",
				menuNew: "新项目…",
				dialogTitle: "移到新项目",
				dialogTitleTo: "移到「{project}」",
				defaultWorkspace: "默认工作区",
				name: "项目名",
				files: "文件",
				selectAll: "全选",
				memories: "记忆",
				dirCount: "{n} 个文件",
				shared: "其他对话也用到，复制一份过去",
				copied: "复制一份过去",
				warnProject: "移走的文件，原项目里就没有了。",
				cancel: "取消",
				moving: "正在移…",
				loading: "正在准备…",
				running: "等这一轮回复结束再移。",
				failed: "没移成：{message}",
				prepareFailed: "没准备好：{message}"
			},
			en: {
				suggestTitle: "Move to its own project “{name}”",
				suggestFiles: "{n} file(s)",
				suggestMemories: "{n} note(s)",
				suggestTail: "go along",
				listSeparator: " · ",
				dismiss: "No thanks",
				move: "Move",
				movedTitle: "Moved to “{project}”",
				open: "Open",
				continueTitle: "Continues “{title}”",
				untitled: "Untitled session",
				menu: "Move to project",
				menuNew: "New project…",
				dialogTitle: "Move to new project",
				dialogTitleTo: "Move to “{project}”",
				defaultWorkspace: "Default workspace",
				name: "Project name",
				files: "Files",
				selectAll: "Select all",
				memories: "Notes",
				dirCount: "{n} file(s)",
				shared: "Also used by other chats; a copy goes along",
				copied: "A copy goes along",
				warnProject: "Files you move are no longer in the original project.",
				cancel: "Cancel",
				moving: "Moving…",
				loading: "Preparing…",
				running: "Wait for this reply to finish before moving.",
				failed: "Couldn't move: {message}",
				prepareFailed: "Couldn't prepare: {message}"
			}
		};
		//#endregion
		//#region 图标（Iconify lucide，body 原样照抄：folder-plus、archive、corner-down-right、folder-input）
		const ICONS = {
			folderPlus: "<path fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\" d=\"M12 10v6m-3-3h6m5 7a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z\"/>",
			archive: "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><rect width=\"20\" height=\"5\" x=\"2\" y=\"3\" rx=\"1\"/><path d=\"M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8m-10 4h4\"/></g>",
			cornerDownRight: "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><path d=\"m15 10l5 5l-5 5\"/><path d=\"M4 4v7a4 4 0 0 0 4 4h12\"/></g>",
			folderInput: "<g fill=\"none\" stroke=\"currentColor\" stroke-linecap=\"round\" stroke-linejoin=\"round\" stroke-width=\"2\"><path d=\"M2 13h8M2 9V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-1\"/><path d=\"m7 16l3-3l-3-3\"/></g>"
		};
		const icon = (body) => function MoveIcon(props) {
			return h("svg", { viewBox: "0 0 24 24", width: props?.size ?? 16, height: props?.size ?? 16, "aria-hidden": true, className: props?.className, dangerouslySetInnerHTML: { __html: body } });
		};
		const FolderPlus = icon(ICONS.folderPlus);
		const Archive = icon(ICONS.archive);
		const CornerDownRight = icon(ICONS.cornerDownRight);
		const FolderInput = icon(ICONS.folderInput);
		//#endregion
		//#region 接口
		/** 与 node 半边（index.js）同一个地址。 */
		const ROUTE = "api/qiao-move";
		async function post(body, signal, fetchImpl = (...args) => fetch(...args)) {
			const response = await fetchImpl(ROUTE, {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
				signal
			});
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const result = await response.json();
			if (!result?.ok) throw Object.assign(new Error(result?.error?.message ?? "Request failed"), { code: result?.error?.code });
			return result.value;
		}
		//#endregion
		//#region 状态
		/**
		 * 宿主的记录（哪些会话在默认工作区、谁移到了哪）和每个会话的建议卡片。
		 * 建议：会话一轮做完（不是停下来等审批）时问一次；输入框不在屏幕上时先记下，等它出现再问，免得给看不见的会话花积分。
		 * 卡片出来后用户又发了消息（没点也没关）就算看过了，告诉宿主不再出。
		 */
		function createStore(postImpl = post) {
			let view = { sessionIds: [], homes: {}, targets: [], titles: {}, movedFrom: {}, movedTo: {} };
			let movable = new Set();
			const suggestions = new Map();
			const mounted = new Map();
			const owed = new Set();
			const flights = new Map();
			const listeners = new Set();
			let version = 0;
			let lastReload = 0;
			let loading = null;
			let reloadSeq = 0;
			const notify = () => {
				version += 1;
				for (const listener of listeners) listener();
			};
			/** 名单内容真的变了才通知（菜单只听这个：别的变化不让开着的菜单重算、收起子菜单）。 */
			const viewListeners = new Set();
			let viewKey = "";
			const setView = (next) => {
				if (next === null || typeof next !== "object") return;
				const key = JSON.stringify(next);
				const changed = key !== viewKey;
				viewKey = key;
				view = {
					sessionIds: Array.isArray(next.sessionIds) ? next.sessionIds : [],
					homes: next.homes && typeof next.homes === "object" ? next.homes : {},
					targets: Array.isArray(next.targets) ? next.targets : [],
					titles: next.titles && typeof next.titles === "object" ? next.titles : {},
					movedFrom: next.movedFrom && typeof next.movedFrom === "object" ? next.movedFrom : {},
					movedTo: next.movedTo && typeof next.movedTo === "object" ? next.movedTo : {}
				};
				movable = new Set(view.sessionIds);
				notify();
				if (changed) for (const listener of viewListeners) listener();
			};
			const ask = (id) => {
				flights.get(id)?.abort();
				const controller = new AbortController();
				flights.set(id, controller);
				postImpl({ op: "check", sessionId: id }, controller.signal).then((value) => {
					if (flights.get(id) !== controller) return;
					flights.delete(id);
					if (value?.suggest && typeof value.suggest.name === "string") suggestions.set(id, value.suggest);
					else suggestions.delete(id);
					notify();
				}, () => {
					if (flights.get(id) === controller) flights.delete(id);
				});
			};
			return {
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				version: () => version,
				view: () => view,
				/** 会话菜单里出「移到新项目…」：任何项目里的 Agent 会话（Bot 的、移过的不出）。 */
				isMovable: (id) => movable.has(id),
				/** 侧栏里把会话拖到这个项目上能不能放：会话能移、项目不是 Bot 的、也不是它现在所在的项目。 */
				canDrop: (sessionId, workspaceId) => movable.has(sessionId) && view.targets.includes(workspaceId) && view.homes[sessionId] !== workspaceId,
				/** 会话现在所在的项目 id；不在名单里（Bot 的、子 Agent 的、刚开还没刷新到的）为 undefined。 */
				homeOf: (sessionId) => view.homes[sessionId],
				/** 项目名；默认工作区为 null（显示本地化名字）。 */
				title: (workspaceId) => (typeof view.titles[workspaceId] === "string" && view.titles[workspaceId] !== "" ? view.titles[workspaceId] : null),
				suggestion: (id) => suggestions.get(id) ?? null,
				/** 拉一份最新的名单。同一时间只拉一份（正在拉就等它）；回来的不是最新一次请求的结果就不用（不拿旧名单盖新的）。 */
				reload() {
					if (loading !== null) return loading;
					const seq = ++reloadSeq;
					loading = (async () => {
						try {
							const next = await postImpl({ op: "state" });
							if (seq === reloadSeq) setView(next);
						} catch {
							// 读不到：不出菜单项和卡片。
						} finally {
							loading = null;
							lastReload = Date.now();
						}
					})();
					return loading;
				},
				/** 只在名单变了时通知（菜单的 observe 用）。 */
				viewSignal: {
					subscribe(listener) {
						viewListeners.add(listener);
						return () => viewListeners.delete(listener);
					}
				},
				/** 菜单打开、开始拖拽时拉一份最新的（刚建的项目、刚开的会话）；1 秒内拉过就不再拉。 */
				refresh() {
					if (loading !== null || Date.now() - lastReload < 1000) return;
					void this.reload();
				},
				/** 这个会话能移进的已有项目（不含它现在所在的）`[{ id, title }]`，title 为 null 是默认工作区。 */
				targetsFor(sessionId) {
					return view.targets.filter((id) => id !== view.homes[sessionId]).map((id) => ({ id, title: this.title(id) }));
				},
				finished(id) {
					void this.reload();
					// 正在拉的那份可能是这一轮结束前发出去的：拉完再补一份。
					if (loading !== null) void loading.then(() => this.reload());
					if ((mounted.get(id) ?? 0) > 0) ask(id);
					else owed.add(id);
				},
				started(id) {
					owed.delete(id);
					flights.get(id)?.abort();
					flights.delete(id);
					const seen = suggestions.delete(id);
					// 新会话发出第一条消息后「接着」卡片就不出了；建议卡片看过了也不再出。宿主两种都按 dismiss 记。
					const continued = view.movedTo[id] !== undefined && view.movedTo[id].started !== true;
					if (continued) view = { ...view, movedTo: { ...view.movedTo, [id]: { ...view.movedTo[id], started: true } } };
					if (seen || continued) {
						void postImpl({ op: "dismiss", sessionId: id }).catch(() => {});
						notify();
					}
				},
				async dismiss(id) {
					suggestions.delete(id);
					notify();
					await postImpl({ op: "dismiss", sessionId: id });
				},
				mount(id) {
					mounted.set(id, (mounted.get(id) ?? 0) + 1);
					if (owed.delete(id)) ask(id);
					return () => {
						const left = (mounted.get(id) ?? 1) - 1;
						if (left > 0) mounted.set(id, left);
						else mounted.delete(id);
					};
				},
				dispose() {
					for (const controller of flights.values()) controller.abort();
					flights.clear();
					listeners.clear();
				}
			};
		}

		/** dsh 会话状态前后两次的变化（同 dsh-qiao-suggest）：started 开始跑的；finished 跑完、也没在等用户处理什么的。 */
		function statusChanges(prev, next) {
			const started = [];
			const finished = [];
			for (const [id, status] of next) {
				const was = prev.get(id)?.running === true;
				const now = status?.running === true;
				if (now && !was) started.push(id);
				else if (was && status?.running === false && !status.pendingInteraction) finished.push(id);
			}
			return { started, finished };
		}

		/** 建议卡片第二行：「3 个文件 · 2 条记忆一起移过去」；都是 0 时没有这一行。 */
		function suggestLine(suggest, t) {
			const parts = [];
			if (suggest.files > 0) parts.push(t("suggestFiles", { n: suggest.files }));
			if (suggest.memories > 0) parts.push(t("suggestMemories", { n: suggest.memories }));
			return parts.length === 0 ? null : parts.join(t("listSeparator")) + t("suggestTail");
		}
		//#endregion
		//#region 确认框
		let pending = null;
		const pendingListeners = new Set();
		function setPending(value) {
			pending = value;
			for (const listener of pendingListeners) listener();
		}
		function usePending() {
			return useSyncExternalStore((listener) => {
				pendingListeners.add(listener);
				return () => pendingListeners.delete(listener);
			}, () => pending);
		}
		/**
		 * 初始勾选：从默认工作区移时都勾；从别的项目移时只勾复制过去的（这次对话生成的图），其余多半是那个项目自己的，用户自己挑。
		 * 记忆全勾。
		 */
		function initialChoice(plan) {
			return {
				name: typeof plan?.name === "string" ? plan.name : "",
				files: new Set((plan?.files ?? []).filter((item) => plan.fromDefault !== false || item.copy).map((item) => item.rel)),
				memories: new Set(plan?.memories ?? [])
			};
		}
		/** 用户点「移过去」时发给宿主的内容（按清单的顺序）；target 是拖到的已有项目。 */
		function moveRequest(sessionId, plan, choice, target = null) {
			return {
				op: "move",
				sessionId,
				name: choice.name.trim() || plan.name,
				files: plan.files.map((item) => item.rel).filter((rel) => choice.files.has(rel)),
				memories: plan.memories.filter((line) => choice.memories.has(line)),
				...(target !== null ? { targetWorkspaceId: target.id } : {})
			};
		}

		/** 等页面的会话列表里出现这个会话：宿主建好它和通知页面是两条路，列表里没有时 openSession 会抛错。等不到（5 秒）时 false。 */
		async function sessionListed(sessions, sessionId, timeout = 5000) {
			const list = sessions?.list;
			if (typeof list?.getSnapshot !== "function") return true;
			const has = () => list.getSnapshot()?.byId?.[sessionId] !== void 0;
			if (has()) return true;
			void Promise.resolve(sessions.refresh?.()).catch(() => {});
			return new Promise((resolve) => {
				const finish = (value) => {
					clearTimeout(timer);
					off?.();
					resolve(value);
				};
				const timer = setTimeout(() => finish(has()), timeout);
				const off = list.subscribe?.(() => {
					if (has()) finish(true);
				});
			});
		}
		/**
		 * 宿主已经移好之后页面要做的：打开新会话、放到拖到的位置、归档原对话、刷新名单。
		 * 这里哪一步没成都不能报「没移成」（文件和对话已经移过去了）；新会话没打开就不归档，原对话顶上有「已移到」可以点过去。
		 */
		async function afterMove({ ctx, store, target, result, timeout }) {
			try {
				const workspace = ctx.get("uiWorkspace");
				const sessions = ctx.get("sessions");
				await sessionListed(sessions, result.sessionId, timeout);
				// 先打开新会话再归档原对话：归档正打开着的会话会把页面关回空白。
				workspace?.openSession?.(result.sessionId);
				if (target.place !== undefined) {
					placeSession({ workspace, workspaces: ctx.get("workspaces"), sessions, homeOf: (id) => store.homeOf(id) }, target.target.id, result.sessionId, target.place);
				}
				// 归档不了（还有在跑的后台任务等）：原对话留在侧栏，顶上照样有「已移到」。
				await workspace?.archiveSession?.(target.sessionId, {});
			} catch (error) {
				console.warn("qiao-move: opening the moved chat failed:", error);
			}
			await store.reload();
		}
		function createDialog({ ctx, store, t, statusHolder }) {
			// dsh 0.3.0: uiSession.sessionStatus is its own service; reading it off ctx without inject throws, so apply() hands it over.
			const subscribeStatus = (listener) => {
				let off = statusHolder.store?.subscribe?.(listener) ?? null;
				const onSwap = () => {
					off?.();
					off = statusHolder.store?.subscribe?.(listener) ?? null;
					listener();
				};
				statusHolder.listeners.add(onSwap);
				return () => {
					statusHolder.listeners.delete(onSwap);
					off?.();
				};
			};
			const statusSnapshot = () => statusHolder.store?.getSnapshot?.();
			return function MoveDialog() {
				const target = usePending();
				const [plan, setPlan] = useState(null);
				const [choice, setChoice] = useState(() => initialChoice(null));
				const [error, setError] = useState(null);
				const [busy, setBusy] = useState(false);
				const status = useSyncExternalStore(subscribeStatus, statusSnapshot);
				useEffect(() => {
					setPlan(null);
					setError(null);
					setBusy(false);
					if (target === null) return;
					const controller = new AbortController();
					post({ op: "prepare", sessionId: target.sessionId }, controller.signal).then((value) => {
						setPlan(value);
						setChoice(initialChoice(value));
					}, (reason) => {
						if (!controller.signal.aborted) setError(t("prepareFailed", { message: reason instanceof Error ? reason.message : String(reason) }));
					});
					return () => controller.abort();
				}, [target]);
				if (target === null) return null;
				const running = status?.get?.(target.sessionId)?.running === true;
				const close = () => {
					if (!busy) setPending(null);
				};
				const toggle = (key, value) => setChoice((prev) => {
					const next = new Set(prev[key]);
					if (next.has(value)) next.delete(value);
					else next.add(value);
					return { ...prev, [key]: next };
				});
				// 组标题右边的「全选」：全选上时点一下全清，否则全选上；选了一部分时是半选。
				const groupHead = (key, label, values) => {
					const picked = values.filter((value) => choice[key].has(value)).length;
					const all = values.length > 0 && picked === values.length;
					return h("div", { className: "qmv-head" },
						h("div", { className: "qmv-label" }, label),
						values.length > 1 ? h(ui.Checkbox, {
							className: "qmv-all",
							checked: all,
							indeterminate: picked > 0 && !all,
							disabled: busy,
							onChange: () => setChoice((prev) => ({ ...prev, [key]: all ? new Set() : new Set(values) }))
						}, t("selectAll")) : null);
				};
				const confirm = async () => {
					if (busy || plan === null) return;
					setBusy(true);
					setError(null);
					try {
						const result = await post(moveRequest(target.sessionId, plan, choice, target.target ?? null));
						await afterMove({ ctx, store, target, result });
						setPending(null);
					} catch (reason) {
						setError(t("failed", { message: reason instanceof Error ? reason.message : String(reason) }));
					} finally {
						setBusy(false);
					}
				};
				// 原处就没有了的文件：只有从别的项目里移走时才要提醒（默认工作区里别的对话用到的都是复制）。
				const gone = plan !== null && plan.fromDefault === false && plan.files.some((item) => !item.copy && choice.files.has(item.rel));
				const into = target.target ?? null;
				const body = plan === null
					? h("div", { className: "qmv-loading" }, h(ui.Spinner, null, t("loading")))
					: h("div", { className: "qmv-body" },
						into ? null : h(ui.Field, { label: t("name") }, h(ui.Input, { value: choice.name, maxLength: 40, disabled: busy, onValueChange: (value) => setChoice((prev) => ({ ...prev, name: value })) })),
						into ? null : h("div", { className: "qmv-path" }, `${plan.location}/${choice.name.trim() || plan.name}`),
						plan.files.length > 0 ? h("div", { className: "qmv-group" },
							groupHead("files", t("files"), plan.files.map((item) => item.rel)),
							h("div", { className: "qmv-list" }, plan.files.map((item) => h(ui.Checkbox, {
								key: item.rel,
								checked: choice.files.has(item.rel),
								disabled: busy,
								onChange: () => toggle("files", item.rel),
								desc: item.shared ? t("shared") : item.copy ? t("copied") : item.kind === "dir" ? t("dirCount", { n: item.count }) : void 0
							}, item.rel)))) : null,
						plan.memories.length > 0 ? h("div", { className: "qmv-group" },
							groupHead("memories", t("memories"), plan.memories),
							h("div", { className: "qmv-list" }, plan.memories.map((line) => h(ui.Checkbox, {
								key: line,
								checked: choice.memories.has(line),
								disabled: busy,
								onChange: () => toggle("memories", line)
							}, line.replace(/^[-*]\s+/, ""))))) : null,
						gone ? h(ui.Notice, { tone: "warn" }, t("warnProject")) : null);
				return h(ui.ConfirmDialog, {
					open: true,
					width: 480,
					title: into === null ? t("dialogTitle") : t("dialogTitleTo", { project: into.title ?? t("defaultWorkspace") }),
					confirmText: t("move"),
					cancelText: t("cancel"),
					busy,
					busyText: t("moving"),
					error: error ?? (running ? t("running") : null),
					confirmDisabled: plan === null || running,
					onCancel: close,
					onConfirm: confirm
				}, body);
			};
		}
		/** 会话菜单「移到项目 ›」：第一项新项目，下面是能移进的已有项目。 */
		function menuFor(sessionId, store, t) {
			if (!store.isMovable(sessionId)) return [];
			const projects = store.targetsFor(sessionId).map((target, index) => ({
				id: `to:${target.id}`,
				label: target.title ?? t("defaultWorkspace"),
				...(index === 0 ? { separatorBefore: true } : {}),
				run: () => setPending({ sessionId, target })
			}));
			return [{
				id: "move",
				label: t("menu"),
				icon: { key: "qiao-move.menu" },
				afterContent: true,
				children: [{ id: "new", label: t("menuNew"), run: () => setPending({ sessionId }) }, ...projects]
			}];
		}
		//#endregion
		//#region 输入框上方的卡片
		/**
		 * conversation.input.dock 里的一张卡（和出错卡同一位置、同一种 Notice）：
		 * - 原对话（已移走）：「已移到「项目」」＋ 打开；
		 * - 新会话（还没发过消息）：「接着「原标题」」＋ 看原对话；
		 * - 默认工作区里该移的对话（这一轮做完）：「移到单独的项目「名字」」＋ 不用 / 移过去。
		 */
		function createDock({ ctx, store, t }) {
			return function MoveDock(props) {
				const { useSession } = props;
				const sessionId = typeof useSession === "function" ? useSession((s) => s.sessionId) : props.sessionId;
				const running = typeof useSession === "function" ? useSession((s) => s.running) === true : false;
				useSyncExternalStore(store.subscribe, store.version);
				useEffect(() => (typeof sessionId === "string" ? store.mount(sessionId) : void 0), [sessionId]);
				if (typeof sessionId !== "string") return null;
				const view = store.view();
				const open = (id) => ctx.get("uiWorkspace")?.openSession?.(id);
				const moved = view.movedFrom[sessionId];
				if (moved !== undefined) {
					return h("div", { className: "qmv-dock", "data-qiao-move": "moved" }, h(ui.Notice, {
						tone: "neutral",
						icon: h(Archive),
						title: t("movedTitle", { project: moved.project || t("defaultWorkspace") }),
						action: h(ui.Button, { size: "sm", onClick: () => open(moved.to) }, t("open"))
					}));
				}
				const from = view.movedTo[sessionId];
				if (from !== undefined && from.started !== true && !running) {
					return h("div", { className: "qmv-dock", "data-qiao-move": "continue" }, h(ui.Notice, {
						tone: "neutral",
						icon: h(CornerDownRight),
						// 原对话已经归档，打不开，所以只说明从哪来，不放按钮。
						title: t("continueTitle", { title: from.fromTitle || t("untitled") })
					}));
				}
				const suggest = store.suggestion(sessionId);
				if (suggest === null || running) return null;
				const line = suggestLine(suggest, t);
				return h("div", { className: "qmv-dock", "data-qiao-move": "suggest" }, h(ui.Notice, {
					tone: "neutral",
					icon: h("span", { className: "qmv-ic" }, h(FolderPlus)),
					title: t("suggestTitle", { name: suggest.name }),
					action: h("div", { className: "qmv-actions" },
						h(ui.Button, { size: "sm", variant: "ghost", onClick: () => void store.dismiss(sessionId).catch(() => {}) }, t("dismiss")),
						h(ui.Button, { size: "sm", variant: "primary", onClick: () => setPending({ sessionId }) }, t("move")))
				}, line));
			};
		}
		//#endregion
		// 只排版：颜色只用 --qu-* 令牌，卡片、勾选框、按钮由 qiao-ui 画。
		/**
		 * 项目在侧栏里现在的会话顺序（从上往下）：属于这个项目的会话行（按名单里的所属项目认，项目树视图里子项目的行夹在中间也不影响）。
		 * 只看得到展开着、没被折叠的那些，看不到的 dsh 会按更新时间接在后面。
		 */
		function visibleOrder(workspaceId, homeOf) {
			const ids = [];
			if (typeof document === "undefined") return ids;
			for (const row of document.querySelectorAll(ROW)) {
				const key = row.getAttribute("data-row-key") ?? "";
				if (!key.startsWith("session:")) continue;
				const id = key.slice("session:".length);
				if (homeOf(id) === workspaceId && !ids.includes(id)) ids.push(id);
			}
			return ids;
		}
		const FLAT_ORDER_KEY = "__flat_session_order__";
		/**
		 * dsh 侧栏「按更新时间」时每一组现在的顺序（同 dsh-client-ui-workspace 的 activeSessionOrders）：每个项目、未分组（""）、
		 * 平铺（__flat_session_order__）各一份，按 updatedAt 从新到旧（同时间按 id），当前打开的空白会话排最前。切成手动时把它们
		 * 原样冻结，别的组看起来不变（和 dsh 自己拖一次一样）。拿不到时 null。
		 */
		function recencyOrders(workspaces, sessions) {
			const items = workspaces?.list?.getSnapshot?.()?.items;
			const list = sessions?.list?.getSnapshot?.();
			if (!Array.isArray(items) || !Array.isArray(list?.ids) || list.byId == null) return null;
			const byId = list.byId;
			const recency = (ids) => ids.filter((id) => byId[id] !== undefined)
				.map((id) => ({ id, rank: byId[id].updatedAt }))
				.sort((a, b) => (a.rank !== b.rank ? b.rank - a.rank : a.id < b.id ? -1 : 1))
				.map((member) => member.id);
			// 当前那一行（同 dsh 的 currentRowSessionId）：打开的是子代理或旁支对话（side，dsh 0.3.0 起）时算它的父会话。
			let current = Object.values(byId).find((session) => (session?.retainedBy?.mainView ?? 0) > 0);
			const seen = new Set();
			while ((current?.origin === "subagent" || current?.origin === "side") && current.parentId !== undefined && !seen.has(current.id)) {
				seen.add(current.id);
				const parent = byId[current.parentId];
				if (parent === undefined) break;
				current = parent;
			}
			const main = current?.id;
			const blank = main !== undefined && byId[main]?.blank === true ? main : undefined;
			const pin = (order, members) => (blank !== undefined && members.includes(blank) ? [blank, ...order.filter((id) => id !== blank)] : order);
			const orders = {};
			for (const workspace of items) orders[workspace.workspaceId] = pin(recency(workspace.sessionIds ?? []), workspace.sessionIds ?? []);
			const accounted = new Set(items.flatMap((workspace) => workspace.sessionIds ?? []));
			const ungrouped = list.ids.filter((id) => byId[id] !== undefined && !accounted.has(id));
			orders[""] = pin(recency(ungrouped), ungrouped);
			const flat = list.ids.filter((id) => {
				const session = byId[id];
				return session !== undefined && session.origin !== "subagent" && session.origin !== "side" && (!session.blank || id === main);
			});
			orders[FLAT_ORDER_KEY] = pin(recency(flat), flat);
			return orders;
		}
		/** 在一个项目的顺序里把 sessionId 插到 place（{ sessionId, half }）那一行的前面或后面；那一行不在时放最前面。 */
		function insertAt(order, sessionId, place) {
			const next = order.filter((id) => id !== sessionId);
			const at = next.indexOf(place.sessionId);
			if (at < 0) return [sessionId, ...next];
			next.splice(place.half === "after" ? at + 1 : at, 0, sessionId);
			return next;
		}
		/**
		 * 落在别的项目的会话上：移完把新会话排到那个位置。用 dsh 侧栏自己的手动排序（uiWorkspace.view 的 setSessionOrder，
		 * 和 dsh 拖拽排序同一个入口）：原来按更新时间排的会切成手动，和 dsh 自己拖一次一样；没排过的项目仍按更新时间显示。
		 */
		const VIEW_KEY = "dsh.workspace.view.v5";
		/** dsh 侧栏视图的当前状态（它的 store 每次变化都同步写进 localStorage）；读不到时 null。 */
		function readView(storage = globalThis.localStorage) {
			try {
				const raw = storage?.getItem(VIEW_KEY);
				return raw ? JSON.parse(raw) : null;
			} catch {
				return null;
			}
		}
		function placeSession({ workspace, workspaces, sessions, homeOf = () => void 0 }, workspaceId, sessionId, place, storage) {
			// uiWorkspace.view 是侧栏视图 store 的 actions（pinSessionOrder、setSessionOrder…）。
			const view = workspace?.view;
			if (typeof view?.setSessionOrder !== "function") return;
			try {
				const snapshot = readView(storage);
				const manual = snapshot?.orderBy === "manual";
				let initial;
				let base;
				if (manual) {
					initial = snapshot.sessionOrderByAccount ?? {};
					// 存着的顺序在前，后来才有的会话 dsh 按更新时间接在后面：和屏幕上看到的一致。
					const saved = Array.isArray(initial[workspaceId]) ? initial[workspaceId] : [];
					base = [...saved, ...visibleOrder(workspaceId, homeOf).filter((id) => !saved.includes(id))];
				} else {
					// 按更新时间：把每一组现在的顺序原样冻结再切成手动，别的组看起来不变；算不出来就不排，照 dsh 的规则显示。
					initial = recencyOrders(workspaces, sessions);
					if (initial === null) return;
					base = initial[workspaceId] ?? visibleOrder(workspaceId, homeOf);
				}
				// 落在置顶会话上：dsh 显示时置顶的总在前面，新会话（不置顶）排到第一个不置顶的会话前面，和看到的位置一致。
				const pinned = new Set(workspaces?.list?.getSnapshot?.()?.pinnedSessionIds ?? []);
				let spot = place;
				if (pinned.has(place.sessionId)) {
					const first = base.find((id) => !pinned.has(id) && id !== sessionId);
					spot = first === undefined ? { sessionId: base.at(-1) ?? "", half: "after" } : { sessionId: first, half: "before" };
				}
				view.setSessionOrder(workspaceId, insertAt(base, sessionId, spot), initial);
			} catch {
				// 排不了（dsh 改了侧栏的排序存储）：新会话照 dsh 的规则排，不影响移动。
			}
		}
		//#region 侧栏拖拽
		/**
		 * dsh 侧栏用原生拖拽给会话排序，只在同一个项目里放得下。这里在页面上听拖拽：拖着会话（`[data-row-key="session:<id>"]`）
		 * 经过别的项目行（`[data-row-key="workspace:<id>"]`）时接住、高亮；经过别的项目下面的会话时，按鼠标在那一行的上半还是下半
		 * 画插入线（和 dsh 排序一样）。松手弹出「移到「项目」」确认框，落在会话上的，移完把新会话排到那个位置。dsh 只在同一个项目里
		 * 处理会话的放下（别的项目的行 drag.active 为假，它直接返回），两边不冲突。
		 */
		const ROW = "[data-row-key]";
		const DROP_ATTR = "data-qiao-move-drop";
		const SOURCE_ATTR = "data-qiao-move-source";
		function rowKey(target, prefix) {
			const row = target instanceof Element ? target.closest(ROW) : null;
			const key = row?.getAttribute("data-row-key") ?? "";
			return key.startsWith(prefix) ? { row, id: key.slice(prefix.length) } : null;
		}
		/** 是不是从系统（Finder、资源管理器）拖进来的文件：这种拖拽不归这里管。 */
		function fromOs(event) {
			const types = event.dataTransfer?.types;
			return types != null && Array.from(types).includes("Files");
		}
		/**
		 * dsh 在拖拽结束时按「最后悬停的那一行」给原项目重新排序。拖到别的项目上时，给被拖的那一行补一次悬停：
		 * 悬停在自己身上，dsh 就不改顺序（commitSessionDrag 遇到 over.id === 被拖的会话直接返回）。
		 */
		function settleSource(row) {
			if (row === null || !row.isConnected || typeof DragEvent !== "function") return;
			try {
				const rect = row.getBoundingClientRect();
				const transfer = typeof DataTransfer === "function" ? new DataTransfer() : null;
				row.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, clientX: rect.left + 1, clientY: rect.top + 1, ...(transfer ? { dataTransfer: transfer } : {}) }));
			} catch {
				// 造不出拖拽事件（老内核）：原项目的顺序可能被 dsh 改一下，不影响移动。
			}
		}
		/** dsh 侧栏现在的分组方式：workspace（默认）、workspace-tree、flat。 */
		const grouping = () => {
			const saved = readView()?.groupBy;
			if (typeof saved === "string") return saved;
			// 读不到存的设置（dsh 改了存法）：侧栏里一行项目都没有就当平铺。
			return typeof document !== "undefined" && document.querySelector('[data-row-key^="workspace:"]') === null ? "flat" : "workspace";
		};
		function installDrag(store) {
			let dragging = null;
			let source = null;
			let lit = null;
			let settling = false;
			let flat = false;
			/** 项目行：整行浅色底（属性值为空）；会话行：上沿或下沿一条插入线（before / after）。 */
			const light = (row, mark = "") => {
				if (lit === row && row?.getAttribute(DROP_ATTR) === mark) return;
				lit?.removeAttribute(DROP_ATTR);
				lit = row;
				lit?.setAttribute(DROP_ATTR, mark);
			};
			/** 能放的地方：`{ row, id: 项目, place: null | { sessionId, half } }`。 */
			const over = (event) => {
				if (dragging === null || fromOs(event)) return null;
				const project = rowKey(event.target, "workspace:");
				if (project !== null) return store.canDrop(dragging, project.id) ? { ...project, place: null } : null;
				// 平铺视图里所有会话在一个列表里，dsh 允许跨项目排序：那里只认项目行（平铺没有项目行，等于不接）。
				if (flat) return null;
				const session = rowKey(event.target, "session:");
				const home = session === null ? void 0 : store.homeOf(session.id);
				if (session === null || session.id === dragging || home === void 0 || !store.canDrop(dragging, home)) return null;
				const rect = session.row.getBoundingClientRect();
				const half = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
				return { row: session.row, id: home, place: { sessionId: session.id, half } };
			};
			const reset = () => {
				source?.removeAttribute(SOURCE_ATTR);
				dragging = null;
				source = null;
				light(null);
			};
			// 拖到窗口外面：先把高亮收掉（拖拽中途源行被卸载时 dragend 到不了 document，不能靠它清）。
			const onLeave = (event) => {
				// WebKit 在窗口里跨子元素时也可能给 relatedTarget null：按坐标判断真的出了窗口才收。
				const outside = event.clientX <= 0 || event.clientY <= 0 || event.clientX >= globalThis.innerWidth || event.clientY >= globalThis.innerHeight;
				if (event.relatedTarget === null && outside) light(null);
			};
			const onStart = (event) => {
				const hit = rowKey(event.target, "session:");
				// 先记下，名单马上刷新（刚建的项目、刚开的会话不在旧名单里）；能不能放由 canDrop 按最新名单判断。
				dragging = hit?.id ?? null;
				source = hit?.row ?? null;
				flat = dragging !== null && grouping() === "flat";
				if (dragging !== null) store.refresh();
			};
			const onOver = (event) => {
				if (settling) return;
				const hit = over(event);
				if (hit !== null && lit !== hit.row) {
					settling = true;
					source?.setAttribute(SOURCE_ATTR, "");
					settleSource(source);
					settling = false;
				}
				light(hit?.row ?? null, hit?.place?.half ?? "");
				if (hit === null) return;
				event.preventDefault();
				if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
			};
			const onDrop = (event) => {
				const hit = over(event);
				const sessionId = dragging;
				// 放下了就结束这次拖拽，不管落在哪：残留的状态不能接住之后别的拖拽。
				reset();
				if (hit === null) return;
				// dsh 拖会话时 text/plain 写的就是会话 id；对不上就不是这次拖的会话。
				const carried = event.dataTransfer?.getData?.("text/plain");
				if (typeof carried === "string" && carried !== "" && carried !== sessionId) return;
				event.preventDefault();
				event.stopPropagation();
				setPending({ sessionId, target: { id: hit.id, title: store.title(hit.id) }, ...(hit.place !== null ? { place: hit.place } : {}) });
			};
			document.addEventListener("dragstart", onStart, true);
			document.addEventListener("dragover", onOver, true);
			document.addEventListener("drop", onDrop, true);
			document.addEventListener("dragend", reset, true);
			document.addEventListener("dragleave", onLeave, true);
			return () => {
				document.removeEventListener("dragleave", onLeave, true);
				reset();
				document.removeEventListener("dragstart", onStart, true);
				document.removeEventListener("dragover", onOver, true);
				document.removeEventListener("drop", onDrop, true);
				document.removeEventListener("dragend", reset, true);
			};
		}
		//#endregion
		const CSS = `[${DROP_ATTR}=""]{background:color-mix(in srgb,var(--qu-primary) 14%,transparent)!important;border-radius:var(--qu-r-md)}` +
			// 插入线照 dsh 侧栏自己的插入标记画（dsh-client-ui-workspace 的 .sessionRow.dropBefore:before / .dropAfter:after）：
			// 左边一个小尖、2px 的线，同样的位置和颜色。
			`[${DROP_ATTR}="before"],[${DROP_ATTR}="after"]{position:relative}` +
			`[${DROP_ATTR}="before"]::before,[${DROP_ATTR}="after"]::after{content:"";z-index:1;position:absolute;height:12px;pointer-events:none;` +
			"left:calc(-1 * var(--dsh-sidebar-paint-inset, 0px));right:calc(4px - var(--dsh-sidebar-paint-inset, 0px));" +
			"background:linear-gradient(55deg,transparent calc(50% - 1px),var(--dsw-alias-state-business-primary) calc(50% - 1px) calc(50% + 1px),transparent calc(50% + 1px)) 0 0/5px 7px no-repeat," +
			"linear-gradient(125deg,transparent calc(50% - 1px),var(--dsw-alias-state-business-primary) calc(50% - 1px) calc(50% + 1px),transparent calc(50% + 1px)) 0 5px/5px 7px no-repeat," +
			"linear-gradient(var(--dsw-alias-state-business-primary) 0 0) 4px 5px/calc(100% - 4px) 2px no-repeat}" +
			`[${DROP_ATTR}="before"]::before{top:-7px}[${DROP_ATTR}="after"]::after{bottom:-7px}` +
			// 被拖的那一行：为了让 dsh 不改原项目的顺序补了一次「悬停在自己身上」，dsh 会在它上面画插入标记，这里藏掉。
			`[${SOURCE_ATTR}][class*="_dropBefore"]::before,[${SOURCE_ATTR}][class*="_dropAfter"]::after{display:none!important}` +
			// 和输入框卡片一样宽、居中（读 dsh 输入框座位给的 --dsh-composer-card-max-width），不铺满整个对话区（用户 12-09 #6）。
			".qmv-dock{width:100%;max-width:var(--dsh-composer-card-max-width,780px);margin:0 auto var(--qu-s-2);box-sizing:border-box}" +
			".qmv-ic{display:inline-flex;color:var(--qu-primary)}" +
			".qmv-actions{display:flex;gap:var(--qu-s-2)}" +
			".qmv-loading{display:flex;align-items:center;gap:var(--qu-s-2);color:var(--qu-muted);min-height:120px;justify-content:center}" +
			".qmv-body{display:flex;flex-direction:column;gap:var(--qu-s-3)}" +
			".qmv-path{margin-top:calc(var(--qu-s-2) * -1);color:var(--qu-muted);font-size:var(--qu-fs-sm);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
			".qmv-group{display:flex;flex-direction:column;gap:var(--qu-s-1)}" +
			".qmv-label{color:var(--qu-muted);font-size:var(--qu-fs-sm)}" +
			".qmv-head{display:flex;align-items:center;justify-content:space-between;gap:var(--qu-s-2)}" +
			".qmv-all{font-size:var(--qu-fs-sm)}" +
			".qmv-list{display:flex;flex-direction:column;gap:var(--qu-s-1);max-height:180px;overflow-y:auto;padding:var(--qu-s-2) var(--qu-s-3);border:1px solid var(--qu-border);border-radius:var(--qu-r-md)}" +
			".qmv-list .qu-choice-text{min-width:0;overflow-wrap:anywhere}";
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-move']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-move";
			tag.dataset.pluginCss = "dsh-qiao-move";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}

		const inject = ["locale", "slots", "contextMenus"];
		/**
		 * 把默认工作区里的对话移到新项目（node 半边见 index.js）。
		 * - 输入框上方（conversation.input.dock）：建议卡片、原对话的「已移到」、新会话的「接着」；
		 * - 会话「…」菜单：任何项目里的 Agent 会话多一项「移到新项目…」（归档之前）；
		 * - 确认框挂在 shell.overlay。
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-move: dictionaries");
			installCss();
			const t = ctx.locale.bind(NS);
			const store = createStore();
			void store.reload();
			ctx.effect(() => () => store.dispose(), "qiao-move: store");
			ctx.effect(() => installDrag(store), "qiao-move: sidebar drag");
			const statusHolder = { store: void 0, listeners: /* @__PURE__ */ new Set() };
			const swapStatus = (next) => {
				statusHolder.store = next;
				for (const listener of [...statusHolder.listeners]) listener();
			};
			ctx.inject(["uiSession", "uiSession.sessionStatus"], (scope) => {
				const status = scope.uiSession?.sessionStatus;
				if (status === void 0) return;
				swapStatus(status);
				scope.effect(() => () => swapStatus(void 0), "qiao-move: status holder");
				let prev = status.getSnapshot();
				scope.effect(() => status.subscribe(() => {
					const next = status.getSnapshot();
					const { started, finished } = statusChanges(prev, next);
					prev = next;
					for (const id of started) store.started(id);
					for (const id of finished) store.finished(id);
				}), "qiao-move: session status");
			});
			ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
				name: "conversation.input.dock",
				id: "qiao-move",
				order: -3,
				locale: NS
			}, createDock({ ctx, store, t })));
			ctx.slots.inject("contextMenu.icon", () => ctx.slots.register({
				name: "contextMenu.icon",
				key: "qiao-move.menu"
			}, FolderInput));
			ctx.effect(() => ctx.contextMenus.register({
				id: "qiao-move.menu",
				target: "session",
				// 归档是 600、删除（dsh-qiao-sessions）是 900：排在归档前面。
				order: 550,
				// 名单刷新后，开着的菜单跟着重算（刚建的项目马上出现在子菜单里）。
				observe: () => [ctx.locale, store.viewSignal],
				resolve: ({ sessionId }) => {
					store.refresh();
					return menuFor(sessionId, store, t);
				}
			}), "qiao-move: menu action");
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "qiao-move.dialog",
				locale: NS
			}, createDialog({ ctx, store, t, statusHolder })));
		}
		exports.apply = apply;
		exports.inject = inject;
		/** 只给 scripts/move/move.test.mjs 用。 */
		exports.__test = { insertAt, placeSession, readView, recencyOrders, DICTS, ICONS, createStore, statusChanges, suggestLine, initialChoice, moveRequest, afterMove, post, rowKey, fromOs, menuFor, setPending: (value) => setPending(value), pending: () => pending };
		return module.exports;
	}
});
