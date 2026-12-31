window.__ModuleLoader__.load({
	id: "dsh-qiao-calendar",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		const ui = require("dsh-qiao-ui");
		const h = react.createElement;
		const { useCallback, useEffect, useState } = react;
		//#region 文案
		const NS = "qiaoCalendar";
		const DICTS = {
			zh: {
				title: "日历",
				on: "已开启 · agent 能查看、新建、修改和删除系统日历里的日程",
				off: "已关闭",
				onRestart: "已开启 · 重启 Qiao 后生效",
				offRestart: "已关闭 · 重启 Qiao 后生效",
				checking: "正在读取…",
				saving: "正在保存…",
				toggle: "允许 agent 使用日历",
				intro: "agent 读写的是这台 Mac 上「日历」App 里的日程，包括 iCloud、Exchange、Google 等账户的日历。",
				"point.list": "查看某段时间的日程，比如「我明天下午有空吗」",
				"point.create": "在你明确要它建日程时新建，可以设地点、提醒、重复",
					"point.change": "改日程、删日程前都会弹卡片列出改动，你点允许才会动；删除后无法恢复",
				"point.readOnly": "订阅和共享的只读日历只能看，不能建、改、删",
				permission: "第一次用时 macOS 会问要不要允许 Qiao 访问日历。点错了可以在 系统设置 → 隐私与安全性 → 日历 里打开 Qiao。",
				restart: "改了开关，重启 Qiao 后生效。",
				unavailable: "现在改不了这个开关（{message}）。重启 Qiao 后再试。"
			},
			en: {
				title: "Calendar",
				on: "On · the agent can read, add, change and delete events in Calendar",
				off: "Off",
				onRestart: "On · takes effect after restarting Qiao",
				offRestart: "Off · takes effect after restarting Qiao",
				checking: "Loading…",
				saving: "Saving…",
				toggle: "Let the agent use Calendar",
				intro: "The agent reads and writes events in this Mac's Calendar app, including iCloud, Exchange and Google calendars.",
				"point.list": "Look up events in a time range, like \"am I free tomorrow afternoon?\"",
				"point.create": "Add an event when you clearly ask for one, with a location, alert or repeat",
					"point.change": "Changes and deletions show you a card first and only happen after you allow them; deletions can't be undone",
				"point.readOnly": "Subscribed and shared read-only calendars can be read but not changed",
				permission: "The first time, macOS asks whether Qiao may access Calendar. If you declined, turn Qiao on in System Settings → Privacy & Security → Calendars.",
				restart: "The change takes effect after restarting Qiao.",
				unavailable: "This switch can't be changed right now ({message}). Restart Qiao and try again."
			}
		};
		//#endregion
		/** 日历的图标（20 格线性）：一页日历。 */
		function CalendarIcon() {
			return h("svg", { width: 20, height: 20, viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinejoin: "round", "aria-hidden": true }, h("rect", { x: 3, y: 4, width: 14, height: 13, rx: 2.5 }), h("path", { d: "M3 8h14M7 2.5v3M13 2.5v3" }), h("circle", { cx: 7, cy: 11.5, r: .6, fill: "currentColor", stroke: "none" }), h("circle", { cx: 10, cy: 11.5, r: .6, fill: "currentColor", stroke: "none" }), h("circle", { cx: 13, cy: 11.5, r: .6, fill: "currentColor", stroke: "none" }));
		}
		/** 系统日历只有 macOS 的 Qiao 有（外壳经 EventKit 读写）。 */
		function supported() {
			return /Mac/.test(navigator.platform);
		}
		const API = "/qiao-calendar/v1/settings";
		/**
		 * 读写开关：node 半边（index.js）把 `{ op: "settings", args }` 转给外壳。不带 enabled 是读。
		 * @returns `{ enabled }`；拿不到时抛出带原因的 Error。
		 */
		async function settings(enabled) {
			const response = await fetch(API, {
				method: "POST",
				headers: { accept: "application/json", "content-type": "application/json", "x-qiao-calendar": "1" },
				credentials: "same-origin",
				body: JSON.stringify(typeof enabled === "boolean" ? { enabled } : {})
			});
			let body = null;
			try {
				body = JSON.parse(await response.text());
			} catch {
				body = null;
			}
			if (!response.ok || body?.ok !== true) throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
			return { enabled: body.value?.enabled === true };
		}
		/**
		 * 卡片状态。两件事分开看：`live` 是这次启动工具有没有注册（外壳给没给日历服务），
		 * `saved` 是存下的开关。两者不一样时说「重启 Qiao 后生效」。
		 */
		function calendarState(t, live, saved, busy) {
			if (busy) return { tone: "busy", text: saved === null ? t("checking") : t("saving") };
			const on = saved ?? live;
			if (on !== live) return { tone: "idle", text: on ? t("onRestart") : t("offRestart") };
			return on ? { tone: "ok", text: t("on") } : { tone: "idle", text: t("off") };
		}
		function makeCard(t) {
			return function CalendarItem({ view, Card, Dialog, Status }) {
				const live = window.__QIAO_CALENDAR__?.available === true;
				const [saved, setSaved] = useState(null);
				const [busy, setBusy] = useState(true);
				const [error, setError] = useState(null);
				const [open, setOpen] = useState(false);
				const run = useCallback(async (enabled) => {
					setBusy(true);
					setError(null);
					try {
						setSaved((await settings(enabled)).enabled);
					} catch (e) {
						setError(e instanceof Error ? e.message : String(e));
					} finally {
						setBusy(false);
					}
				}, []);
				useEffect(() => {
					run(void 0);
				}, [run]);
				if (view !== "card") return null;
				const state = calendarState(t, live, saved, busy);
				const on = saved ?? live;
				const toggle = (next) => run(next === true);
				const switcher = h(ui.SwitchField, {
					checked: on,
					disabled: busy || error !== null,
					label: t("toggle"),
					onChange: toggle
				});
				const points = ["list", "create", "change", "readOnly"].map((k) => h("li", { key: k }, t("point." + k)));
				return h(react.Fragment, null, h(Card, {
					icon: h(CalendarIcon),
					title: t("title"),
					status: state.text,
					tone: state.tone,
					onOpen: () => setOpen(true)
				}), open ? h(Dialog, { t, title: t("title"), onClose: () => setOpen(false) }, h("p", null, t("intro")), h(Status, { tone: state.tone, text: state.text }), switcher, error !== null ? h(ui.Notice, { tone: "warn" }, t("unavailable", { message: error })) : on !== live ? h(ui.Notice, { tone: "info" }, t("restart")) : null, h("ul", { className: "qex-list" }, points), h(ui.Notice, { icon: null }, t("permission"))) : null);
			};
		}
		/** Required services: the locale runtime and the UI slot registry. */
		const inject = ["locale", "slots"];
		/**
		 * 在扩展页（dsh-qiao-extensions）「能力」分区放「日历」卡片（`qiao.extensions.ability` slot，排在「技能」后面）。
		 * 只在 macOS 上注册。
		 * @param ctx - client cordis context.
		 */
		function apply(ctx) {
			if (!supported()) return;
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-calendar: dictionaries");
			const t = ctx.locale.bind(NS);
			ctx.slots.inject("qiao.extensions.ability", () => ctx.slots.register({
				name: "qiao.extensions.ability",
				id: "qiao-calendar",
				order: 20,
				label: () => t("title"),
				locale: NS
			}, makeCard(t)));
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.__test = { DICTS, calendarState };
		return module.exports;
	}
});
