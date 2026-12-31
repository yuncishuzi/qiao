window.__ModuleLoader__.load({
	id: "dsh-qiao-confirm",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		const ui = require("dsh-qiao-ui");
		const h = react.createElement;
		const { useState } = react;
		//#region 文案
		const NS = "qiaoConfirm";
		const DICTS = {
			zh: {
				failed: "没交上，请再点一次",
				confirmTitle: "需要你确认这一步",
				confirmYes: "确认",
				confirmNo: "不",
				mcpAddTitle: "添加 MCP 服务器「{name}」？",
				mcpAddProgram: "程序",
				mcpAddArgs: "参数",
				mcpAddNone: "（无）",
				mcpAddNote: "添加后所有会话从下一条消息起可以用它的工具，之后可以在「扩展」里删掉。",
				mcpAddYes: "添加",
				mcpAddNo: "不添加"
			},
			en: {
				failed: "Couldn't send. Please try again.",
				confirmTitle: "Please confirm this step",
				confirmYes: "Confirm",
				confirmNo: "No",
				mcpAddTitle: "Add the MCP server \"{name}\"?",
				mcpAddProgram: "Program",
				mcpAddArgs: "Arguments",
				mcpAddNone: "(none)",
				mcpAddNote: "Every Session can use its tools from the next message. You can delete it under Extensions later.",
				mcpAddYes: "Add",
				mcpAddNo: "Don't add"
			}
		};
		//#endregion
		//#region 接口
		/** 与 node 半边（index.js）同一个地址。 */
		const ROUTE = "api/qiao-confirm";
		async function post(body, fetchImpl = (...args) => fetch(...args)) {
			const response = await fetchImpl(ROUTE, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const result = await response.json();
			if (!result?.ok) throw Object.assign(new Error(result?.error?.message ?? "Request failed"), { code: result?.error?.code });
			return result.value;
		}
		//#endregion
		//#region 在等的卡
		/** 一张在等用户点的卡，作为 dsh 会话的「待处理交互」挂出去（占住输入框，侧栏显示在等你）。 */
		class PendingConfirm {
			constructor(entry) {
				this.kind = "qiao-confirm";
				this.key = `qiao-confirm:${entry.id}`;
				this.sessionId = entry.sessionId;
				this.entry = entry;
			}
		}
		/**
		 * 长轮询宿主的卡列表，新卡挂出、没了的撤下。
		 * @param publish - (interaction) => 撤下的函数。
		 */
		function createFeed({ publish, postImpl = post, retryMs = 3000 }) {
			const shown = new Map();
			let stopped = false;
			let since = -1;
			const sync = (pending) => {
				const ids = new Set(pending.map((entry) => entry.id));
				for (const [id, remove] of shown) if (!ids.has(id)) {
					shown.delete(id);
					remove();
				}
				for (const entry of pending) if (!shown.has(entry.id)) shown.set(entry.id, publish(new PendingConfirm(entry)));
			};
			const loop = async () => {
				while (!stopped) {
					try {
						const view = await postImpl({ op: "wait", since });
						if (stopped) break;
						since = view.version;
						sync(Array.isArray(view.pending) ? view.pending : []);
					} catch {
						if (stopped) break;
						await new Promise((resolve) => setTimeout(resolve, retryMs));
					}
				}
			};
			return {
				start() { void loop(); },
				stop() {
					stopped = true;
					for (const remove of shown.values()) remove();
					shown.clear();
				},
				/** 只给测试用。 */
				shown: () => [...shown.keys()]
			};
		}
		/**
		 * 确认卡按 topic 取文案；认不出的 topic 用通用的「需要你确认这一步」。
		 * @returns { title, rows: [[标签, 值]], note, yes, no }。
		 */
		function confirmView(t, entry) {
			const fields = entry?.fields ?? {};
			if (entry?.topic === "mcp-add") return {
				title: t("mcpAddTitle", { name: fields.name ?? "" }),
				rows: [[t("mcpAddProgram"), fields.command ?? ""], [t("mcpAddArgs"), fields.args ? fields.args : t("mcpAddNone")]],
				note: t("mcpAddNote"),
				yes: t("mcpAddYes"),
				no: t("mcpAddNo")
			};
			return { title: t("confirmTitle"), rows: [], note: "", yes: t("confirmYes"), no: t("confirmNo") };
		}
		function createCard({ t, postImpl = post }) {
			return function ConfirmCard({ matched }) {
				const entry = matched.entry;
				const [busy, setBusy] = useState(false);
				const [failed, setFailed] = useState(false);
				const answer = (choice) => {
					if (busy) return;
					setBusy(true);
					setFailed(false);
					postImpl({ op: "answer", id: entry.id, choice }).catch(() => {
						setBusy(false);
						setFailed(true);
					});
				};
				const view = confirmView(t, entry);
				return h("div", { className: "qcfm-root", role: "group", "aria-label": view.title, "data-qiao-confirm": entry.id },
					h(ui.Card, {
						elevated: true,
						title: view.title,
						footer: h(ui.ButtonGroup, null,
							h(ui.Button, { key: "deny", variant: "secondary", disabled: busy, onClick: () => answer("deny") }, view.no),
							h(ui.Button, { key: "allow", variant: "primary", disabled: busy, onClick: () => answer("allow") }, view.yes))
					},
						view.rows.length === 0 ? null : h("dl", { className: "qcfm-fields" }, view.rows.flatMap(([label, value], i) => [
							h("dt", { key: `l${i}` }, label),
							h("dd", { key: `v${i}` }, value)
						])),
						view.note ? h("p", { className: "qcfm-note" }, view.note) : null,
						failed ? h("span", { role: "status" }, t("failed")) : null));
			};
		}
		//#endregion
		//#region 样式
		// 和 dsh 的审批卡同一处（输入框的位置、宽度）；卡片和按钮由 qiao-ui 画，这里只排版。
		const CSS = ".qcfm-root{box-sizing:border-box;width:calc(100% - var(--dsh-composer-side-clearance,16px)*2);max-width:var(--dsh-composer-card-max-width,100%);margin:0 auto var(--qu-s-3)}" +
			".qcfm-fields{display:grid;grid-template-columns:auto 1fr;gap:var(--qu-s-1) var(--qu-s-3);margin:0;font-size:var(--qu-fs-sm)}" +
			".qcfm-fields dt{color:var(--qu-muted)}" +
			".qcfm-fields dd{margin:0;font-family:var(--qu-font-mono,ui-monospace,monospace);word-break:break-all}" +
			".qcfm-note{margin:var(--qu-s-2) 0 0;color:var(--qu-muted);font-size:var(--qu-fs-sm)}";
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-confirm/main']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-confirm";
			tag.dataset.pluginCss = "dsh-qiao-confirm/main";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		//#endregion
		const inject = ["locale", "slots"];
		/** 确认卡：占住输入框（conversation.composer 链，同 dsh 的审批卡），只在挂卡的那个会话里出现。 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-confirm: dictionaries");
			installCss();
			const t = ctx.locale.bind(NS);
			ctx.inject(["uiSession"], (scope) => {
				const register = scope.uiSession?.registerPendingInteraction;
				if (typeof register !== "function") return;
				// 比 dsh 的审批（0）优先：两张卡同时在等时先出这一张。
				const publish = register.call(scope.uiSession, () => 1);
				const feed = createFeed({ publish: (interaction) => publish(interaction, async () => {}) });
				scope.effect(() => {
					feed.start();
					return () => feed.stop();
				}, "qiao-confirm: pending feed");
			});
			ctx.slots.inject("conversation.composer", () => ctx.slots.register({
				name: "conversation.composer",
				select: ({ pendingInteraction }) => pendingInteraction instanceof PendingConfirm ? pendingInteraction : null,
				locale: NS
			}, createCard({ t })));
		}
		exports.apply = apply;
		exports.inject = inject;
		/** 只给 scripts/confirm/confirm.test.mjs 用。 */
		exports.__test = { DICTS, PendingConfirm, createFeed, createCard, confirmView, post };
		return module.exports;
	}
});
