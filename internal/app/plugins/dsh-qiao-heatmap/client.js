window.__ModuleLoader__.load({
	id: "dsh-qiao-heatmap",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let reactDom = require("react-dom");
		const ui = require("dsh-qiao-ui");
		const h = react.createElement;
		const { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } = react;
		//#region 文案
		const NS = "qiaoHeatmap";
		const DICTS = {
			zh: {
				title: "会话热力图",
				description: "在新会话页显示最近一年每天的会话数",
				failed: "没保存上，请再试一次。",
				year: "过去一年 {count} 个会话",
				months: "过去 {months} 个月 {count} 个会话",
				day: "{date} · {count} 个会话",
				none: "{date} · 没有会话",
				date: "{month}月{day}日",
				month: "{month}月",
				streak: "已连续使用 {count} 天",
				thisMonth: "本月 {count} 个",
				busiest: "最多一天 {count} 个",
				busiestOn: "{date}开了 {count} 个会话",
				up: "比上个月多",
				recent: "近 30 天 {count} 个会话",
				range: "{from} — 今天",
				expand: "展开全年",
				collapse: "收起"
			},
			en: {
				title: "Session heatmap",
				description: "Shows how many sessions you started each day this past year",
				failed: "Couldn't save. Please try again.",
				year: "{count} sessions in the past year",
				months: "{count} sessions in the past {months} months",
				day: "{date} · {count} sessions",
				none: "{date} · No sessions",
				date: "{monthName} {day}",
				month: "{monthName}",
				streak: "{count}-day streak",
				thisMonth: "{count} this month",
				busiest: "Busiest day {count}",
				busiestOn: "{count} sessions on {date}",
				up: "More than last month",
				recent: "{count} sessions in the last 30 days",
				range: "{from} — today",
				expand: "Show the year",
				collapse: "Collapse"
			}
		};
		const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
		//#endregion
		//#region 接口
		/** 与 node 半边（index.js）同一个地址。 */
		const ROUTE = "api/qiao-heatmap";

		async function post(body, fetchImpl = (...args) => fetch(...args)) {
			const response = await fetchImpl(ROUTE, {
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
		//#endregion
		//#region 数据
		/**
		 * 开关和每天的会话数，一个 store。新会话页每出现一次就重新取一次数（`refresh`），取到之前先用上一次的，
		 * 免得每次新开都先空一下再弹出来。
		 */
		function createStore(postImpl = post) {
			let state = { enabled: null, expanded: false, today: null, days: null };
			const listeners = new Set();
			const set = (next) => {
				state = { ...state, ...next };
				for (const listener of listeners) listener();
			};
			let loading = null;
			return {
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				getSnapshot: () => state,
				refresh() {
					if (loading !== null) return loading;
					loading = postImpl({ op: "counts" }).then((value) => {
						set({ enabled: value?.enabled === true, expanded: value?.expanded === true, today: value?.today ?? null, days: value?.days ?? {} });
					}, () => {
						// 取不到：保持原样，热力图不出来，不打扰用户。
					}).finally(() => {
						loading = null;
					});
					return loading;
				},
				async setEnabled(enabled) {
					const value = await postImpl({ op: "settings", enabled });
					set({ enabled: value?.enabled === true });
					if (value?.enabled === true) void this.refresh();
				},
				/** 展开 / 收起：先换，存不上再换回来。 */
				async setExpanded(expanded) {
					const before = state.expanded;
					set({ expanded });
					try {
						const value = await postImpl({ op: "settings", expanded });
						set({ expanded: value?.expanded === true });
					} catch {
						set({ expanded: before });
					}
				}
			};
		}

		/** `YYYY-MM-DD` → 本地零点的 Date。 */
		function parseDay(key) {
			const [y, m, d] = String(key).split("-").map(Number);
			return new Date(y, m - 1, d);
		}
		function keyOf(date) {
			const pad = (n) => String(n).padStart(2, "0");
			return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
		}

		/**
		 * 格子怎么排：一列一周，周一在最上面，最后一列是今天所在的那周（今天之后的格子空着）。
		 * @param today - 今天的日期键。
		 * @param weeks - 放得下几列。
		 * @param days - 日期键 → 会话数。
		 * @returns `{ cells, months, total, scale }`：cells 按列排（[{ key, date, count, future }]，每列 7 个），
		 *   months 是 [{ column, month }]（这一列里有某月 1 号就在这列下面标月份），total 是画出来的这些天的会话总数。
		 */
		function layout(today, weeks, days) {
			const end = parseDay(today);
			const weekday = (end.getDay() + 6) % 7; // 周一 0 … 周日 6
			const first = new Date(end.getFullYear(), end.getMonth(), end.getDate() - weekday - (weeks - 1) * 7);
			const cells = [];
			const months = [];
			let total = 0;
			for (let column = 0; column < weeks; column++) {
				for (let row = 0; row < 7; row++) {
					const date = new Date(first.getFullYear(), first.getMonth(), first.getDate() + column * 7 + row);
					const key = keyOf(date);
					const future = date.getTime() > end.getTime();
					const count = future ? 0 : Number(days?.[key]) || 0;
					total += count;
					cells.push({ key, date, count, future });
					if (date.getDate() === 1 && !future) months.push({ column, month: date.getMonth() });
				}
			}
			// 第一列里没有 1 号时，第一列也标上它的月份；挨得太近（不到 3 列）的前一个标签去掉，免得叠在一起。
			if (months.length === 0 || months[0].column > 0) months.unshift({ column: 0, month: first.getMonth() });
			const spaced = months.filter((item, i) => i === months.length - 1 || months[i + 1].column - item.column >= 3);
			return { cells, months: spaced, total, scale: scaleOf(cells) };
		}

		/**
		 * 右上角的几个数，都从同一份 days 算。
		 * @returns `{ streak, month, monthUp, busiest }`：streak 是到今天连续有会话的天数（今天还没开就从昨天往回数，
		 *   昨天也没有就是 0）；month 是本月到今天的会话数，monthUp 是它已经超过上个月整月；busiest 是会话最多的那天
		 *   `{ key, count }`，一年里一个都没有时为 null。
		 */
		function stats(today, days) {
			const end = parseDay(today);
			const count = (date) => Number(days?.[keyOf(date)]) || 0;
			const day = new Date(end);
			if (count(day) === 0) day.setDate(day.getDate() - 1);
			let streak = 0;
			while (streak < 371 && count(day) > 0) {
				streak++;
				day.setDate(day.getDate() - 1);
			}
			let month = 0;
			let last = 0;
			let busiest = null;
			const prev = new Date(end.getFullYear(), end.getMonth() - 1, 1);
			for (const [key, raw] of Object.entries(days ?? {})) {
				const n = Number(raw) || 0;
				const date = parseDay(key);
				if (date.getTime() > end.getTime() || n <= 0) continue;
				if (date.getFullYear() === end.getFullYear() && date.getMonth() === end.getMonth()) month += n;
				else if (date.getFullYear() === prev.getFullYear() && date.getMonth() === prev.getMonth()) last += n;
				if (busiest === null || n > busiest.count || n === busiest.count && key > busiest.key) busiest = { key, count: n };
			}
			return { streak, month, monthUp: month > last && last > 0, busiest };
		}

		/** 画出来的这些天里有会话的天数，从少到多排好，给 level 分档用。 */
		function scaleOf(cells) {
			return cells.map((cell) => cell.count).filter((count) => count > 0).sort((a, b) => a - b);
		}

		/**
		 * 颜色档：0 没有会话，1–4 按当天在有会话的那些天里排第几分（四分位）。
		 * 不按「占最多那天的比例」分：某天特别多（几百个）时其余天会全挤在最浅一档，只剩两种颜色。
		 */
		function level(count, scale) {
			if (count <= 0 || !scale?.length) return 0;
			let lo = 0;
			let hi = scale.length;
			while (lo < hi) {
				const mid = (lo + hi) >> 1;
				if (scale[mid] <= count) lo = mid + 1;
				else hi = mid;
			}
			return Math.min(4, Math.max(1, Math.ceil((4 * lo) / scale.length)));
		}

		/** 格子按卡片宽度铺满，始终画满一年；只有窄到格子不到 8px 时才少画几个月。 */
		const CELL = 8;
		const GAP = 3;
		const PAD_X = 16;
		/** 宽度放得下几列：至少 8 列（两个月），最多 53 列（一年）。 */
		function weeksFor(width) {
			const fit = Math.floor((width - PAD_X * 2 + GAP) / (CELL + GAP));
			return Math.max(8, Math.min(53, fit));
		}
		//#endregion
		//#region 热力图
		function dateLabel(t, date) {
			return t("date", { month: date.getMonth() + 1, day: date.getDate(), monthName: MONTH_NAMES[date.getMonth()] });
		}

		/**
		 * 收起时的那一行：截到今天的最近 RECENT_DAYS 天，一天一格。
		 * @returns `{ cells: [{ key, date, count }], total, scale }`，旧的在前。
		 */
		const RECENT_DAYS = 30;
		function recent(today, days) {
			const end = parseDay(today);
			const cells = [];
			let total = 0;
			for (let i = RECENT_DAYS - 1; i >= 0; i--) {
				const date = new Date(end.getFullYear(), end.getMonth(), end.getDate() - i);
				const key = keyOf(date);
				const count = Number(days?.[key]) || 0;
				total += count;
				cells.push({ key, date, count });
			}
			return { cells, total, scale: scaleOf(cells) };
		}

		/** 右上角的展开 / 收起。 */
		function Toggle({ t, expanded, onToggle }) {
			const label = t(expanded ? "collapse" : "expand");
			return h(ui.IconButton, { size: "sm", className: "qhm-toggle", "data-open": expanded ? "" : void 0, label, icon: h(ui.Icons.ChevronDown), "aria-expanded": expanded, onClick: onToggle });
		}

		/**
		 * 格子的悬停提示（Qiao 的窗口不显示 title 提示）：整张图共用一个受控 Tooltip，锚在鼠标下的格子上，
		 * 放不下时组件自己翻边、收进视口。收起时留着上一次的字和格子，退场动画里不闪空。
		 */
		function CellTip({ tip }) {
			const last = useRef(null);
			if (tip !== null) last.current = tip;
			return h(ui.Tooltip, { open: tip !== null, anchor: last.current?.el, content: last.current?.text ?? "" });
		}

		/** 收起时：一行，左边近 30 天的总数，中间 30 个小格，右边连续天数和本月，最后是展开。 */
		function Recent({ t, today, days, onToggle, enter = false }) {
			const { cells, total, scale } = recent(today, days);
			const [tip, setTip] = useState(null);
			const onMove = (event) => {
				const cell = event.target?.closest?.("[data-day]");
				const item = cell ? cells[Number(cell.dataset.index)] : void 0;
				if (!item) return setTip(null);
				const date = dateLabel(t, item.date);
				setTip({ text: item.count > 0 ? t("day", { date, count: item.count }) : t("none", { date }), el: cell });
			};
			return h("div", { className: "qhm-card qhm-compact", "data-enter": enter ? "" : void 0 },
				h("div", { className: "qhm-sum" }, t("recent", { count: total })),
				h("div", { className: "qhm-strip", onMouseMove: onMove, onMouseLeave: () => setTip(null) }, h("span", null, cells.map((item, index) => h("i", {
					key: item.key,
					"data-day": "",
					"data-index": index,
					"data-level": level(item.count, scale),
					"data-today": index === cells.length - 1 ? "" : void 0,
					style: { "--qhm-i": cells.length - 1 - index }
				})))),
				h(Stats, { t, today, days, compact: true }),
				h(Toggle, { t, expanded: false, onToggle }),
				h(CellTip, { tip }));
		}

		function Stats({ t, today, days, compact = false }) {
			const { streak, month, monthUp, busiest } = stats(today, days);
			const items = [];
			if (streak > 0) items.push(h("span", { key: "streak" }, t("streak", { count: streak })));
			// 收起时只留连续天数：「本月」和左边「近 30 天」差不多是同一个数，绿箭头也和右边展开的箭头撞在一起。
			if (!compact) items.push(h("span", { key: "month" }, t("thisMonth", { count: month }), monthUp ? h("span", { className: "qhm-up", title: t("up"), "aria-label": t("up") }, "↑") : null));
			if (busiest !== null && !compact) items.push(h("span", { key: "busiest", title: t("busiestOn", { date: dateLabel(t, parseDay(busiest.key)), count: busiest.count }) }, t("busiest", { count: busiest.count })));
			if (items.length === 0) return null;
			return h("div", { className: "qhm-stats" }, items.flatMap((item, i) => i === 0 ? [item] : [h("span", { key: `dot${i}`, className: "qhm-dot", "aria-hidden": true }, "·"), item]));
		}

		/** CSS 的 cubic-bezier(x1, y1, x2, y2)：给 0..1 的进度回缓动后的值（牛顿法 + 二分）。 */
		function bezier(x1, y1, x2, y2) {
			const at = (a, b, t) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
			const slope = (a, b, t) => 3 * a * (1 - t) ** 2 + 6 * (b - a) * t * (1 - t) + 3 * (1 - b) * t * t;
			return (x) => {
				if (x <= 0) return 0;
				if (x >= 1) return 1;
				let t = x;
				for (let i = 0; i < 6; i++) {
					const d = slope(x1, x2, t);
					if (Math.abs(d) < 1e-6) break;
					t -= (at(x1, x2, t) - x) / d;
				}
				if (!(t >= 0 && t <= 1)) {
					let lo = 0;
					let hi = 1;
					t = x;
					for (let i = 0; i < 20; i++) {
						if (at(x1, x2, t) < x) lo = t;
						else hi = t;
						t = (lo + hi) / 2;
					}
				}
				return at(y1, y2, t);
			};
		}
		const EASE_IN = bezier(.2, .8, .2, 1);
		const EASE_OUT = bezier(.4, 0, 1, 1);
		/**
		 * 大格子的展开 / 收起动画：格子本身藏起来，同一位置盖一张 canvas，按每个格子的位置、颜色逐帧画（缩放 + 透明度，
		 * 按列错开），画完撤掉 canvas、格子露出来（收起时格子保持藏着，马上就换成一行）。一张画布一层，不随格子数变卡。
		 * @param grid - .qhm-grid
		 * @param kind - "enter" | "leave"
		 * @returns 停下的函数（组件卸载、又切换时）
		 */
		function cellBurst(grid, kind, { hold = false } = {}) {
			const parent = grid?.offsetParent;
			const doc = grid?.ownerDocument;
			if (!parent || !doc || typeof requestAnimationFrame !== "function") return () => {};
			const canvas = doc.createElement("canvas");
			const ctx = canvas.getContext?.("2d");
			if (!ctx) return () => {};
			// 量格子的位置、颜色，摆好画布。动画中途格子尺寸变了（外层高度在过渡，页面滚动条出现 / 消失时宽度会变，
			// Windows 的滚动条占地方）就重量一遍：不然画完撤掉画布那一下，格子会跳到新位置（抖一下，用户 12-07）。
			// 全部按设备像素算、取整：画布摆在整像素上，每个格子的四边也像浏览器排版那样对齐到整像素（左右上下各自四舍五入）。
			// 不然画布按小数坐标画，边缘是半透明的一圈，撤掉画布换回格子时整片会「动一下」（用户 12-07）。
			// 每个格子相对网格左上角的位置（小数，CSS 像素）和颜色：开始时量一次，格子尺寸变了（页面滚动条出现 / 消失，
			// Windows 的滚动条占地方）再量。
			let rel = [];
			const measure = () => {
				const base = grid.getBoundingClientRect();
				rel = [];
				for (const el of grid.children) {
					if (el.hasAttribute("data-future")) continue;
					const r = el.getBoundingClientRect();
					const style = getComputedStyle(el);
					rel.push({ x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height, color: style.backgroundColor, radius: parseFloat(style.borderTopLeftRadius) || 0, col: Math.floor(Number(el.dataset.index) / 7) || 0 });
				}
			};
			// 每帧按网格这一刻在页面上的位置，像浏览器画格子那样取整：每条边按页面坐标各自四舍五入到设备像素。外层高度过渡时
			// 整块在挪，小数部分一变，哪一行多一像素、哪一行少一像素也跟着变；只在开始时取整一次的话，换回格子那一下会有几行
			// 跳一像素（录屏 f100 → f101，用户 12-07）。画布本身摆在取整后的网格左上角。每帧只读网格一个元素的位置。
			let cells = [];
			let size = { w: 1, h: 1 };
			const layout = () => {
				const dpr = Math.max(1, globalThis.devicePixelRatio || 1);
				const base = grid.getBoundingClientRect();
				const host = parent.getBoundingClientRect();
				const left = Math.round(base.left * dpr);
				const top = Math.round(base.top * dpr);
				size = { w: Math.max(1, Math.round(base.right * dpr) - left), h: Math.max(1, Math.round(base.bottom * dpr) - top) };
				cells = rel.map((cell) => {
					const x = Math.round((base.left + cell.x) * dpr) - left;
					const y = Math.round((base.top + cell.y) * dpr) - top;
					return { x, y, w: Math.round((base.left + cell.x + cell.w) * dpr) - left - x, h: Math.round((base.top + cell.y + cell.h) * dpr) - top - y, color: cell.color, radius: cell.radius * dpr, col: cell.col };
				});
				if (canvas.width !== size.w) canvas.width = size.w;
				if (canvas.height !== size.h) canvas.height = size.h;
				const width = `${size.w / dpr}px`;
				const height = `${size.h / dpr}px`;
				// 画布按卡片的内边距框定位。框的起点不用 host + clientLeft 算：clientLeft 取整到整数，而 150% 缩放下 1px 边框
				// 只画成 0.667px，画布就偏左上约 0.3–0.5px，换回格子那一下整片往右下挪（用户 12-08）。画布已经在页面里时，
				// 用它这一刻实际的位置减去它的 left / top，得到框的真实起点。
				let originX = host.left + parent.clientLeft;
				let originY = host.top + parent.clientTop;
				if (canvas.isConnected && canvas.style.left !== "") {
					const got = canvas.getBoundingClientRect();
					originX = got.left - parseFloat(canvas.style.left);
					originY = got.top - parseFloat(canvas.style.top);
				}
				const x = `${left / dpr - originX}px`;
				const y = `${top / dpr - originY}px`;
				if (canvas.style.width !== width) canvas.style.width = width;
				if (canvas.style.height !== height) canvas.style.height = height;
				if (canvas.style.left !== x) canvas.style.left = x;
				if (canvas.style.top !== y) canvas.style.top = y;
				ctx.setTransform(1, 0, 0, 1, 0, 0);
			};
			canvas.className = "qhm-burst";
			// 开发版调试菜单开着录制时，把画布和格子的位置记进调试记录（发布版没有 __qiaoDebug，什么都不做）。
			const note = (what) => {
				const debug = globalThis.__qiaoDebug;
				if (typeof debug?.note !== "function") return;
				const r = (box) => box ? [box.left, box.top, box.width, box.height].map((v) => Math.round(v * 100) / 100) : null;
				const first = grid.querySelector("i:not([data-future])");
				debug.note({ type: "heatmap", what, kind, t: Date.now(), dpr: globalThis.devicePixelRatio, grid: r(grid.getBoundingClientRect()), canvas: canvas.isConnected ? r(canvas.getBoundingClientRect()) : null, card: r(parent.getBoundingClientRect()), cell0: r(first?.getBoundingClientRect()), drawn0: cells[0] ? [cells[0].x, cells[0].y, cells[0].w, cells[0].h] : null });
			};
			measure();
			layout();
			const columns = rel.reduce((n, cell) => Math.max(n, cell.col + 1), 0);
			let stale = false;
			const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => { stale = true; }) : null;
			observer?.observe(grid);
			const enter = kind === "enter";
			// 同原来的 CSS：展开每格 340ms、每列晚 6ms；收起每格 180ms、从最右一列起每列晚 1.5ms。
			const duration = enter ? 340 : 180;
			const delayOf = (col) => enter ? col * 6 : (columns - 1 - col) * 1.5;
			const total = duration + delayOf(enter ? columns - 1 : 0);
			grid.style.visibility = "hidden";
			parent.appendChild(canvas);
			// 进了页面再摆一次：这回按画布实际的位置算框的起点（layout 里的说明）
			layout();
			note("start");
			let frame = 0;
			let start = null;
			let done = false;
			const finish = () => {
				if (done) return;
				done = true;
				cancelAnimationFrame(frame);
				observer?.disconnect();
				note("swap");
				canvas.remove();
				if (enter) grid.style.visibility = "";
				note("shown");
			};
			const draw = (now) => {
				if (start === null) start = now;
				const elapsed = now - start;
				if (stale) {
					note("remeasure");
					stale = false;
					measure();
				}
				layout();
				ctx.clearRect(0, 0, size.w, size.h);
				for (const cell of cells) {
					const p = Math.min(1, Math.max(0, (elapsed - delayOf(cell.col)) / duration));
					// 展开：0.6 倍、透明 → 原样；收起：原样 → 0.6 倍、透明。
					const k = enter ? EASE_IN(p) : 1 - EASE_OUT(p);
					if (k <= 0) continue;
					const scale = .6 + .4 * k;
					const w = cell.w * scale;
					const hh = cell.h * scale;
					ctx.globalAlpha = k;
					ctx.fillStyle = cell.color;
					ctx.beginPath();
					const x = cell.x + (cell.w - w) / 2;
					const y = cell.y + (cell.h - hh) / 2;
					if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, w, hh, cell.radius * scale);
					else ctx.rect(x, y, w, hh);
					ctx.fill();
				}
				if (elapsed >= total) {
					// 调试菜单的「画布对比」：停在最后一帧，画布留着、格子藏着（registerDebug）
					if (hold) {
						observer?.disconnect();
						held = { canvas, grid };
						return;
					}
					// 最后一帧先画到屏幕上，下一帧再换回格子（同一帧里画完就撤，最后一帧根本没显示出来）
					if (enter) frame = requestAnimationFrame(finish);
					return;
				}
				frame = requestAnimationFrame(draw);
			};
			frame = requestAnimationFrame(draw);
			return finish;
		}

		/** 调试菜单「画布对比」停住的那一份：{ canvas, grid }。 */
		let held = null;
		const releaseHeld = () => {
			if (!held) return;
			held.canvas.remove();
			held.grid.style.visibility = "";
			held = null;
		};
		/**
		 * 开发版调试菜单（dsh-qiao-devmenu 的 __qiaoDebug）：新会话页上「热力图」一组，对比展开动画画布的最后一帧和换回来的
		 * 格子（用户 12-07「展开后格子高度有变高」）。发布版没有 __qiaoDebug，什么都不做。 @returns 撤下的函数
		 */
		function registerDebug(api = globalThis.__qiaoDebug) {
			if (!api || typeof api.register !== "function") return () => {};
			const gridNow = () => heatmapRoot()?.querySelector(".qhm-card:not(.qhm-compact) .qhm-grid") ?? null;
			const off = api.register("agent.new", () => [
				{ label: "画布对比：停在展开最后一帧", run: async () => {
					releaseHeld();
					// 收着时先点一下展开（同用户点），等展开动画放完
					if (!gridNow()) {
						const toggle = heatmapRoot()?.querySelector(".qhm-compact .qhm-toggle");
						if (!toggle) throw new Error("新会话页上没有热力图");
						toggle.click();
						await new Promise((resolve) => setTimeout(resolve, 1500));
					}
					const grid = gridNow();
					if (!grid) throw new Error("热力图没展开");
					cellBurst(grid, "enter", { hold: true });
				} },
				{ label: "画布对比：只看画布", run: () => {
					if (!held) throw new Error("先点「停在展开最后一帧」");
					held.canvas.style.visibility = "";
					held.grid.style.visibility = "hidden";
				} },
				{ label: "画布对比：只看格子", run: () => {
					if (!held) throw new Error("先点「停在展开最后一帧」");
					held.canvas.style.visibility = "hidden";
					held.grid.style.visibility = "";
				} },
				{ label: "画布对比：结束", run: releaseHeld }
			], { label: "热力图" });
			return () => {
				off();
				releaseHeld();
			};
		}

		function Heatmap({ t, today, days, onToggle, enter = false, leave = false }) {
			const box = useRef(null);
			const grid = useRef(null);
			const [weeks, setWeeks] = useState(53);
			const [tip, setTip] = useState(null);
			// 展开：先藏起格子（不闪一帧完整的），下一帧格子数按宽度定好了再量位置、开始画；收起：当场开始画。
			useLayoutEffect(() => {
				const el = grid.current;
				if (!enter || el === null) return;
				el.style.visibility = "hidden";
				let stop = () => {};
				const frame = requestAnimationFrame(() => { stop = cellBurst(el, "enter"); });
				return () => {
					cancelAnimationFrame(frame);
					stop();
					el.style.visibility = "";
				};
			}, [enter]);
			useLayoutEffect(() => {
				const el = grid.current;
				if (!leave || el === null) return;
				return cellBurst(el, "leave");
			}, [leave]);
			useLayoutEffect(() => {
				const el = box.current;
				if (el === null || typeof ResizeObserver === "undefined") return;
				const measure = () => setWeeks(weeksFor(el.clientWidth));
				measure();
				const observer = new ResizeObserver(measure);
				observer.observe(el);
				return () => observer.disconnect();
			}, []);
			const { cells, months, total, scale } = layout(today, weeks, days);
			const summary = weeks >= 52 ? t("year", { count: total }) : t("months", { count: total, months: Math.max(2, Math.round(weeks / 4.35)) });
			const onMove = (event) => {
				const cell = event.target?.closest?.("[data-day]");
				const item = cell ? cells[Number(cell.dataset.index)] : void 0;
				if (!item || item.future) return setTip(null);
				const date = dateLabel(t, item.date);
				setTip({ text: item.count > 0 ? t("day", { date, count: item.count }) : t("none", { date }), el: cell });
			};
			return h("div", { ref: box, className: "qhm-card", "data-enter": enter ? "" : void 0, "data-leave": leave ? "" : void 0 },
				h("div", { className: "qhm-head" },
					h("div", { className: "qhm-sum" }, summary),
					h("div", { className: "qhm-right" }, h(Stats, { t, today, days }), h(Toggle, { t, expanded: true, onToggle }))),
				h("div", {
					ref: grid,
					className: "qhm-grid",
					style: { gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` },
					onMouseMove: onMove,
					onMouseLeave: () => setTip(null)
				}, cells.map((item, index) => h("i", {
					key: item.key,
					"data-day": "",
					"data-index": index,
					"data-level": item.future ? void 0 : level(item.count, scale),
					"data-future": item.future ? "" : void 0,
					style: { gridColumn: Math.floor(index / 7) + 1, gridRow: index % 7 + 1 }
				}))),
				h("div", { className: "qhm-months", style: { gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` } },
					months.map((item) => h("span", { key: item.column, style: { gridColumn: item.column + 1 } }, t("month", { month: item.month + 1, monthName: MONTH_NAMES[item.month] })))),
				h(CellTip, { tip }));
		}

		/** 热力图所在的影子树（useSeatHost）；页面上没有时为 null。 */
		function heatmapRoot() {
			return globalThis.document?.querySelector(".qhm-seat")?.shadowRoot ?? null;
		}

		/**
		 * 影子树里的样式：qiao-ui 组件（展开 / 收起按钮）和热力图自己的。按文字缓存，开发版热更新换了样式就重建。
		 * 不支持构造样式表的旧内核退回在影子树里放 <style>。
		 */
		const shadowSheets = new Map();
		function sheetFor(text) {
			let sheet = shadowSheets.get(text);
			if (sheet === undefined) {
				sheet = new CSSStyleSheet();
				sheet.replaceSync(text);
				shadowSheets.set(text, sheet);
			}
			return sheet;
		}
		function styleShadow(shadow) {
			const texts = [globalThis.document.querySelector("style[data-plugin-css='dsh-qiao-ui/ui']")?.textContent ?? "", CSS];
			const sheets = [];
			try {
				for (const text of texts) if (text !== "") sheets.push(sheetFor(text));
				// 只留这次用到的两份（开发版热更新换了样式，旧的就丢掉）
				for (const key of shadowSheets.keys()) if (!texts.includes(key)) shadowSheets.delete(key);
				shadow.adoptedStyleSheets = sheets;
				return;
			} catch {
				// 没有 CSSStyleSheet 构造 / adoptedStyleSheets
			}
			for (const text of texts) {
				if (text === "") continue;
				const tag = globalThis.document.createElement("style");
				tag.textContent = text;
				shadow.appendChild(tag);
			}
		}

		/**
		 * dsh 只给新会话页一个包住滚动区的 `conversation.hero.frame` 层，输入框下面的 `conversation.composer.dock`
		 * 在新会话页不画。所以这里在层里放一个看不见的锚点，从它找到同一页的输入框座位 `[data-composer-seat]`，
		 * 在座位后面（输入框下面）插一个容器，热力图 portal 进去；座位重建后 MutationObserver 再插回去。
		 *
		 * 放在座位后面、不放座位里面（Windows 卡顿，用户 12-08）：dsh 用 ResizeObserver 盯着座位，座位一变高就在滚动区上重设
		 * `--dsh-composer-height`，滚动区里的样式整片重算（测试机每次 10–20ms）。热力图在座位里时，展开 / 收起的高度过渡
		 * 每帧都让座位变高一次。座位后面同一个滚动区（纵向 flex、居中）里，排版和在座位里一样（位置、宽度都没变），座位不再跟着变。
		 *
		 * 热力图画在这个容器的影子树里（Windows 卡顿，用户 12-08）：页面上 dsh 有两百多条 `:has()` 规则，其中挂在 html、页框、
		 * 滚动区上的那几条（比如文件导航的 `[data-files-navigator-row]:has(> …) > …`）让页面里任何一次插入节点、改内联样式
		 * 都把整页约 1600 个元素的样式重算一遍（WebView2 上一次 30–60ms）。展开时插几百个格子、插画布、每帧改高度，
		 * 次次整页重算。文档里的 `:has()` 看不进影子树，里面怎么变都只算里面这几百个元素（测试机：插 371 个格子 34ms → 8ms）。
		 * 样式另放一份进影子树（styleShadow）；令牌（--qu-*、--dsh-*）是继承来的，照样生效。
		 */
		function useSeatHost(anchorRef, on) {
			const [host, setHost] = useState(null);
			useLayoutEffect(() => {
				if (!on || !reactDom?.createPortal || typeof document === "undefined") return;
				const root = anchorRef.current?.parentElement ?? null;
				if (root === null) return;
				const el = document.createElement("div");
				el.className = "qhm-seat";
				const shadow = el.attachShadow({ mode: "open" });
				styleShadow(shadow);
				const place = () => {
					const seat = root.querySelector("[data-composer-seat]");
					if (seat !== null && seat.nextElementSibling !== el) seat.after(el);
				};
				place();
				setHost(shadow);
				const observer = new MutationObserver(() => {
					if (!el.isConnected || !root.contains(el) || el.previousElementSibling?.matches("[data-composer-seat]") !== true) place();
				});
				observer.observe(root, { childList: true, subtree: true });
				return () => {
					observer.disconnect();
					el.remove();
					setHost(null);
				};
			}, [on]);
			return host;
		}

		const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

		function createFrame({ store, t }) {
			return function HeatmapFrame({ hero, children }) {
				const anchor = useRef(null);
				const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
				useEffect(() => {
					if (hero) void store.refresh();
				}, [hero]);
				const any = state.days !== null && Object.keys(state.days).length > 0;
				const shown = hero && state.enabled === true && state.today !== null && any;
				const host = useSeatHost(anchor, shown);
				// 展开 / 收起：外层高度从旧的过渡到新的（先记下切换前的高度，换完内容再量新高度），展开时格子按列依次浮现。
				const frame = useRef(null);
				const lastHeight = useRef(null);
				const toggled = useRef(false);
				// 入场的种类放在 ref 里，切换前同步写好：内容切换和这些状态不一定在同一次渲染里生效，用 state 会有一帧读到旧值。
				const enterKind = useRef(null);
				const [enterTick, setEnterTick] = useState(0);
				const [leaving, setLeaving] = useState(false);
				useLayoutEffect(() => {
					const el = frame.current;
					if (el === null) return;
					const to = el.offsetHeight;
					const from = lastHeight.current;
					lastHeight.current = to;
					if (!toggled.current || from === null || from === to || reducedMotion()) return;
					toggled.current = false;
					// 新内容这一刻的高度还不准（大格子要等量过宽度、定好几周之后再画一次），先按旧高度定住，下一帧再量
					// 新高度开始过渡；不然过渡停在一个错的高度，结束时跳一下。
					el.style.height = `${from}px`;
					el.style.overflow = "hidden";
					let animation = null;
					const frameId = requestAnimationFrame(() => {
						el.style.height = "";
						const next = el.offsetHeight;
						lastHeight.current = next;
						animation = el.animate?.([{ height: `${from}px` }, { height: `${next}px` }], { duration: 300, easing: "cubic-bezier(.2,.8,.2,1)" }) ?? null;
						if (animation) animation.onfinish = animation.oncancel = () => { el.style.overflow = ""; };
						else el.style.overflow = "";
					});
					return () => {
						cancelAnimationFrame(frameId);
						animation?.cancel();
						el.style.height = "";
						el.style.overflow = "";
					};
				}, [state.expanded, shown, host]);
				useEffect(() => {
					if (enterTick === 0) return;
					const timer = setTimeout(() => {
						enterKind.current = null;
						setEnterTick(0);
					}, 900);
					return () => clearTimeout(timer);
				}, [enterTick]);
				const startEnter = (kind) => {
					enterKind.current = kind;
					setEnterTick((n) => n + 1);
				};
				const onToggle = () => {
					if (leaving) return;
					const reduce = reducedMotion();
					if (state.expanded && !reduce) {
						// 收起：大格子先从右往左淡出缩小（约 0.26 秒），再换成一行，高度跟着收，一行的小格子从今天往前依次出现。
						setLeaving(true);
						// 先换成一行，再去掉退场标记：这几步不一定在同一次渲染里生效，反过来会有一帧大格子又出现。
						setTimeout(() => {
							toggled.current = true;
							startEnter("collapse");
							void store.setExpanded(false);
							setLeaving(false);
						}, 260);
						return;
					}
					toggled.current = true;
					if (!reduce) startEnter(state.expanded ? "collapse" : "expand");
					void store.setExpanded(!state.expanded);
				};
				return h(react.Fragment, null,
					children,
					h("span", { ref: anchor, hidden: true, "data-qiao-heatmap-anchor": "" }),
					shown && host !== null ? reactDom.createPortal(h("div", { ref: frame, className: "qhm-frame" }, h(state.expanded ? Heatmap : Recent, {
						t,
						today: state.today,
						days: state.days,
						// 「展开」的入场只给大格子，「收起」的入场只给一行，避免切换中间那一帧放错动画。
						enter: state.expanded ? enterKind.current === "expand" : enterKind.current === "collapse",
						leave: state.expanded && leaving,
						onToggle
					})), host) : null);
			};
		}
		//#endregion
		//#region 设置
		function createSettingsRow({ store, t }) {
			return function HeatmapSettingsRow() {
				const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
				const [busy, setBusy] = useState(false);
				const [failed, setFailed] = useState(false);
				useEffect(() => {
					if (state.enabled === null) void store.refresh();
				}, []);
				// 设置里的一行（dsh-qiao-settings 排进卡片，dsh 画的行也套成同一个样子）。
				return h(ui.SettingsRow, {
					title: t("title"),
					desc: t("description"),
					error: failed ? t("failed") : void 0,
					control: h(ui.Switch, {
						checked: state.enabled === true,
						disabled: busy || state.enabled === null,
						"aria-label": t("title"),
						onChange: (next) => {
							setFailed(false);
							setBusy(true);
							store.setEnabled(next).catch(() => setFailed(true)).finally(() => setBusy(false));
						}
					})
				});
			};
		}
		//#endregion
		//#region 样式
		// 和输入框卡片同宽（dsh 输入框的 --dsh-composer-card-max-width 和两侧留白）。新会话页的输入框那一层底下
		// 自带 32px 留白，上边距 -12px，和卡片隔 20px。颜色只用 qiao-ui 令牌：
		// 格子是主题色 --qu-primary 按档混透明，空格子是 --qu-fill。
		const CSS = ".qhm-seat{box-sizing:border-box;width:100%;padding:0 var(--dsh-composer-side-clearance,0px);margin-top:-12px}" +
			".qhm-card{position:relative;box-sizing:border-box;width:100%;max-width:var(--dsh-composer-card-max-width,776px);margin:0 auto;padding:12px " + PAD_X + "px 10px;border:1px solid var(--qu-border);border-radius:var(--qu-r-xl)}" +
			".qhm-head{display:flex;align-items:baseline;justify-content:space-between;gap:var(--qu-s-3);margin-bottom:10px;font-size:var(--qu-fs-sm);line-height:18px}" +
			".qhm-sum{color:var(--qu-muted);white-space:nowrap}" +
			".qhm-stats{display:flex;gap:6px;min-width:0;overflow:hidden;white-space:nowrap;color:var(--qu-muted)}" +
			".qhm-dot{color:var(--qu-subtle)}" +
			".qhm-right{display:flex;align-items:center;gap:6px;min-width:0}" +
			// 展开 / 收起是 qiao-ui 的 IconButton（28px）；负外边距让它不把这一行撑高。
			// 箭头转的是里面的图标，不是按钮：qiao-ui 按钮按下时有 transform: translateY(.5px)，会盖掉按钮上的 rotate，
			// 按「收起」那一下箭头转半圈又转回来（录制 R1 看到的「动一下」，用户 12-07）。
			".qhm-toggle{flex:none;margin:-5px -8px -5px 0}" +
			".qhm-toggle>svg{transition:transform var(--qu-dur) var(--qu-ease)}" +
			".qhm-toggle[data-open]>svg{transform:rotate(180deg)}" +
			// 收起：一行。中间 30 个格子固定 10px，放得下时居中（auto 外边距）；放不下时靠右排、前面的日子藏起来，今天总在。
			".qhm-compact{display:flex;align-items:center;gap:var(--qu-s-4);padding:10px var(--qu-s-4);font-size:var(--qu-fs-sm);line-height:18px}" +
			".qhm-compact .qhm-stats{flex:none}" +
			".qhm-strip{flex:1;min-width:0;display:flex;justify-content:flex-end;overflow:hidden}" +
			".qhm-strip>span{flex:none;display:flex;gap:3px;margin:0 auto;padding:2px}" +
			".qhm-strip i{flex:none;display:block;width:10px;height:10px;border-radius:3px;background:var(--qu-fill)}" +
			".qhm-strip i[data-level='1']{background:color-mix(in srgb,var(--qu-primary) 28%,transparent)}" +
			".qhm-strip i[data-level='2']{background:color-mix(in srgb,var(--qu-primary) 50%,transparent)}" +
			".qhm-strip i[data-level='3']{background:color-mix(in srgb,var(--qu-primary) 75%,transparent)}" +
			".qhm-strip i[data-level='4']{background:var(--qu-primary)}" +
			".qhm-strip i[data-today]{box-shadow:0 0 0 1px var(--qu-bg),0 0 0 2px color-mix(in srgb,var(--qu-primary) 55%,transparent)}" +
			".qhm-up{margin-left:2px;color:var(--qu-ok-text)}" +
			".qhm-grid,.qhm-months{display:grid;column-gap:" + GAP + "px}" +
			".qhm-grid{row-gap:" + GAP + "px}" +
			// 展开 / 收起时大格子的动画不用 CSS 画（Windows 卡顿，用户 12-07：371 个格子各跑一段动画，WebView2 上每个都要单独
			// 合成一层），由 cellBurst() 在一张临时 canvas 上逐帧画，样子同原来：展开时按列从左到右浮现（每列晚 6ms，从 0.6 倍
			// 放大并淡入），收起时从右往左淡出缩小。这里只管文字。
			".qhm-card[data-enter] .qhm-head{animation:qhm-fade .25s ease-out backwards}" +
			"@keyframes qhm-cell{from{opacity:0;transform:scale(.6)}}@keyframes qhm-fade{from{opacity:0}}" +
			".qhm-card[data-leave] .qhm-head,.qhm-card[data-leave] .qhm-months{animation:qhm-fade-out .18s ease-in forwards}" +
			"@keyframes qhm-fade-out{to{opacity:0}}" +
			".qhm-burst{position:absolute;pointer-events:none}" +
			// 收起后的一行（30 个小格子，CSS 就够了）：从今天往前依次出现，文字淡入。
			".qhm-compact[data-enter] .qhm-strip i{animation:qhm-cell .28s cubic-bezier(.2,.8,.2,1) backwards;animation-delay:calc(var(--qhm-i,0) * 8ms)}" +
			".qhm-compact[data-enter]>.qhm-sum,.qhm-compact[data-enter]>.qhm-stats{animation:qhm-fade .25s ease-out backwards}" +
			// 高度过渡时外层只管自己：里面的排版、重绘不往外传。
			".qhm-frame{contain:layout paint}" +
			".qhm-grid i{display:block;aspect-ratio:1;border-radius:4px;background:var(--qu-fill)}" +
			".qhm-grid i[data-level='1']{background:color-mix(in srgb,var(--qu-primary) 28%,transparent)}" +
			".qhm-grid i[data-level='2']{background:color-mix(in srgb,var(--qu-primary) 50%,transparent)}" +
			".qhm-grid i[data-level='3']{background:color-mix(in srgb,var(--qu-primary) 75%,transparent)}" +
			".qhm-grid i[data-level='4']{background:var(--qu-primary)}" +
			".qhm-grid i[data-future]{visibility:hidden}" +
			".qhm-months{margin-top:6px;height:16px;font-size:var(--qu-fs-xs);line-height:16px;color:var(--qu-subtle)}" +
			".qhm-months span{white-space:nowrap;overflow:visible;width:0}";
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-heatmap/main']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-heatmap";
			tag.dataset.pluginCss = "dsh-qiao-heatmap/main";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		//#endregion
		const inject = ["locale", "slots"];
		/**
		 * 会话热力图（node 半边见 index.js）。
		 * - 新会话页：`conversation.hero.frame` 层，热力图挂到输入框下面；一个会话都没有时不出来。
		 * - 设置 → 通用里的开关（`settings.general.item`），开关存在宿主那边，每次启动都在。
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-heatmap: dictionaries");
			ctx.effect(() => registerDebug(), "qiao-heatmap: debug menu");
			installCss();
			const t = ctx.locale.bind(NS);
			const store = createStore();
			ctx.slots.inject("conversation.hero.frame", () => ctx.slots.register({
				name: "conversation.hero.frame",
				id: "qiao-heatmap",
				order: 100,
				locale: NS
			}, createFrame({ store, t })));
			ctx.slots.inject("settings.general.item", () => ctx.slots.register({
				name: "settings.general.item",
				id: "qiao-heatmap",
				// 输入预测（20）下面、版本号（100）上面。
				order: 25,
				locale: NS
			}, createSettingsRow({ store, t })));
		}
		exports.apply = apply;
		exports.inject = inject;
		/** 只给 scripts/heatmap/heatmap.test.mjs 用。 */
		exports.__test = { DICTS, createStore, layout, level, scaleOf, stats, weeksFor, parseDay, keyOf, recent, Stats };
		return module.exports;
	}
});
