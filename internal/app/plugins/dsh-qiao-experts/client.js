window.__ModuleLoader__.load({
	id: "dsh-qiao-experts",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		const ui = require("dsh-qiao-ui");
		const h = react.createElement;
		const { useEffect, useState, useSyncExternalStore } = react;
		//#region 文案
		const NS = "qiaoExperts";
		const DICTS = {
			zh: { chip: "按 {name} 专家来做", label: "专家", none: "不用专家", failed: "没撤掉，请再试一次" },
			en: { chip: "Working as the {name} expert", label: "Expert", none: "No expert", failed: "Couldn't turn it off. Please try again." }
		};
		//#endregion
		//#region 接口
		/** 与 node 半边（index.js）同一个地址。 */
		const ROUTE = "api/qiao-experts";
		async function post(body, fetchImpl = (...args) => fetch(...args)) {
			const response = await fetchImpl(ROUTE, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const result = await response.json();
			if (!result?.ok) throw Object.assign(new Error(result?.error?.message ?? "Request failed"), { code: result?.error?.code });
			return result.value;
		}
		//#endregion
		//#region 状态
		/**
		 * 每个会话的专家（node 半边的 get / remove）。会话从没跑变成在跑（发了一条消息）时重新读一次：
		 * 第一条消息的判断在宿主那边做，get 等它判断完才回。
		 */
		function createStore(postImpl = post) {
			const views = new Map();
			const listeners = new Set();
			const notify = () => { for (const listener of listeners) listener(); };
			const load = (id) => postImpl({ op: "get", sessionId: id }).then((view) => { views.set(id, view); notify(); }, () => {});
			return {
				subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
				view: (id) => views.get(id) ?? null,
				load,
				async remove(id) {
					const view = await postImpl({ op: "remove", sessionId: id });
					views.set(id, view);
					notify();
					return view;
				},
				/** 会话状态变了（开始跑、跑完）：已经读过的重读。 */
				changed(id) { if (views.has(id)) void load(id); }
			};
		}
		/** dsh 会话状态（id → { running }）前后两次之间开始跑或跑完的会话。 */
		function changedSessions(prev, next) {
			const out = [];
			for (const [id, status] of next) if ((prev.get(id)?.running === true) !== (status?.running === true)) out.push(id);
			return out;
		}
		/** 标签上显示什么：套上了专家才显示它（没有手动选，空白会话不显示）。 */
		function chipState(view) {
			if (view === null || view.available !== true) return null;
			if (view.expert !== null && view.expert !== void 0) return { kind: "expert", name: view.expert.name, id: view.expert.id };
			return null;
		}
		//#endregion
		//#region 标签
		function createChip({ store, t }) {
			return function ExpertChip({ sessionId }) {
				const view = useSyncExternalStore(store.subscribe, () => store.view(sessionId));
				const [busy, setBusy] = useState(false);
				const [failed, setFailed] = useState(false);
				useEffect(() => { if (sessionId) void store.load(sessionId); }, [sessionId]);
				const state = chipState(view);
				if (state === null) return null;
				const remove = () => {
					setBusy(true);
					setFailed(false);
					store.remove(sessionId).catch(() => setFailed(true)).finally(() => setBusy(false));
				};
				return h("div", { className: "qex-dock", "data-qiao-experts": "" },
					h(ui.Dropdown, {
						placement: "start",
						// 标签在输入框正上方，菜单往上弹，不压住输入框（同改用 qiao-ui 之前的 dsh 菜单）。
						side: "top",
						trigger: h(ui.Button, { size: "sm", loading: busy, iconRight: h(ui.Icons.ChevronDown) }, t("chip", { name: state.name })),
						items: [{ key: "none", label: t("none"), disabled: busy, onSelect: remove }]
					}),
					failed ? h("span", { className: "qex-failed", role: "status" }, t("failed")) : null);
			};
		}
		//#endregion
		//#region 样式
		// 宽度、左右边距与输入卡片对齐（与 dsh-qiao-annotate 的标注栏同一套 --dsh-composer-* 变量）。
		// 只排版：标签和失败提示由 qiao-ui 画。
		const CSS = ".qex-dock{flex:none;box-sizing:border-box;display:flex;align-items:center;gap:var(--qu-s-2);width:calc(100% - 2 * var(--dsh-composer-side-clearance,0px));max-width:var(--dsh-composer-card-max-width,776px);margin:0 auto var(--qu-s-1);padding:0 var(--dsh-composer-dock-inset,8px)}" +
			".qex-failed{font-size:var(--qu-fs-sm);color:var(--qu-danger-text)}";
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-experts/main']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-experts";
			tag.dataset.pluginCss = "dsh-qiao-experts/main";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		//#endregion
		const inject = ["locale", "slots"];
		/** 输入框上方（conversation.input.dock）的专家标签，只在 Agent 模式的会话里有（Bot 页面有自己的输入框）。 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-experts: dictionaries");
			installCss();
			const t = ctx.locale.bind(NS);
			const store = createStore();
			ctx.inject(["uiSession", "uiSession.sessionStatus"], (scope) => {
				const status = scope.uiSession?.sessionStatus;
				if (status === void 0) return;
				let prev = status.getSnapshot();
				scope.effect(() => status.subscribe(() => {
					const next = status.getSnapshot();
					const changed = changedSessions(prev, next);
					prev = next;
					for (const id of changed) store.changed(id);
				}), "qiao-experts: session status");
			});
			ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
				name: "conversation.input.dock",
				id: "qiao-experts",
				order: 10,
				label: () => t("label"),
				locale: NS
			}, createChip({ store, t })));
		}
		exports.apply = apply;
		exports.inject = inject;
		/** 只给 scripts/experts/experts.test.mjs 用。 */
		exports.__test = { DICTS, createStore, changedSessions, chipState, post };
		return module.exports;
	}
});
