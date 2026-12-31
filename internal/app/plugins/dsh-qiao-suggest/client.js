window.__ModuleLoader__.load({
	id: "dsh-qiao-suggest",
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
		const NS = "qiaoSuggest";
		const DICTS = {
			zh: {
				title: "输入预测",
				description: "回复完用灰字猜你下一句，会消耗少量用量",
				tryToday: "今天试试这个",
				fill: "填进输入框",
				accept: "填入（→ 或 Tab）",
				unavailable: "现在用不了：先在「自定义模型」里选一个小任务模型。",
				failed: "没保存上，请再试一次。"
			},
			en: {
				title: "Input prediction",
				description: "After a reply, guesses your next message in gray; uses a few credits",
				tryToday: "Try this today",
				fill: "Fill in the input box",
				accept: "Use it (→ or Tab)",
				unavailable: "Not available right now: pick a small-task model in Custom models.",
				failed: "Couldn't save. Please try again."
			}
		};
		//#endregion
		//#region 接口
		/** 与 node 半边（index.js）同一个地址，相对路径和 Bot 页面的 api/bot 一样。 */
		const ROUTE = "api/qiao-suggest";
		/** dsh-qiao-bot 从这里取 Bot 模式的预测。 */
		const GLOBAL = Symbol.for("qiao.suggest");
		/** 草稿框外层（dsh ui-conversation 的 DraftEditor），占位字在它里面。 */
		const SCROLL = "[data-input-scroll]";
		const ATTR = "data-qiao-suggest";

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

		/** 采用预测的键：只认不带修饰键的 → 和 Tab，输入法组字时不算。 */
		function isAcceptKey(event) {
			return (event.key === "ArrowRight" || event.key === "Tab") && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing && event.keyCode !== 229;
		}

		/** CSS 的 content 值：JSON 字符串的转义与 CSS 字符串兼容（换行已在 node 半边去掉）。 */
		function cssString(text) {
			return JSON.stringify(String(text));
		}
		//#endregion
		//#region 开关
		function createSettings(postImpl = post) {
			let state = { enabled: null, available: false };
			const listeners = new Set();
			const set = (next) => {
				state = { ...state, ...next };
				for (const listener of listeners) listener();
			};
			return {
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				getSnapshot: () => state,
				/** 已经读到、而且开着。没读到之前不预测。 */
				on: () => state.enabled === true && state.available,
				async load() {
					try {
						set(await postImpl({ op: "settings" }));
					} catch {
						// 读不到：保持未知，不预测，设置里的开关也不能点。
					}
				},
				async setEnabled(enabled) {
					set(await postImpl({ op: "settings", enabled }));
				}
			};
		}
		//#endregion
		//#region Agent 模式的预测
		/**
		 * 每个会话一条预测。会话从「在跑」变成「没在跑」（一轮做完、不是停下来等审批或回答）时问一次；这时它的输入框
		 * 不在屏幕上（别的会话、Bot 的隐藏会话），先记下，等输入框出现时再问，免得给看不见的会话花积分。
		 * 会话又开始跑（用户发了消息）就清掉、取消还在等的。
		 */
		function createPredictions({ settings, postImpl = post }) {
			const texts = new Map();
			const mounted = new Map();
			const owed = new Set();
			const flights = new Map();
			const listeners = new Set();
			const notify = () => {
				for (const listener of listeners) listener();
			};
			const cancel = (id) => {
				flights.get(id)?.abort();
				flights.delete(id);
			};
			const request = (id) => {
				if (!settings.on()) return;
				cancel(id);
				const controller = new AbortController();
				flights.set(id, controller);
				postImpl({ op: "predict", sessionId: id }, controller.signal).then((value) => {
					if (flights.get(id) !== controller) return;
					flights.delete(id);
					const text = typeof value?.text === "string" ? value.text : "";
					if (text === "") texts.delete(id);
					else texts.set(id, text);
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
				get: (id) => texts.get(id) ?? null,
				/** 用户采用了：这条用掉了。 */
				take(id) {
					if (!texts.delete(id)) return;
					notify();
				},
				started(id) {
					owed.delete(id);
					cancel(id);
					if (texts.delete(id)) notify();
				},
				finished(id) {
					if ((mounted.get(id) ?? 0) > 0) request(id);
					else owed.add(id);
				},
				mount(id) {
					mounted.set(id, (mounted.get(id) ?? 0) + 1);
					if (owed.delete(id)) request(id);
					return () => {
						const left = (mounted.get(id) ?? 1) - 1;
						if (left > 0) mounted.set(id, left);
						else mounted.delete(id);
					};
				},
				dispose() {
					for (const id of [...flights.keys()]) cancel(id);
					listeners.clear();
				}
			};
		}

		/**
		 * dsh 会话状态（uiSession.sessionStatus：id → { running, pendingInteraction }）前后两次的变化。
		 * @returns started：开始跑的；finished：跑完、也没在等用户处理什么的。
		 */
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

		/** 从插在输入卡片里的锚点往外找同一张卡片的草稿框。 */
		function findScroll(node) {
			let el = node?.parentElement ?? null;
			while (el !== null && el !== document.body) {
				const scroll = el.querySelector(SCROLL);
				if (scroll !== null) return scroll;
				el = el.parentElement;
			}
			return null;
		}

		/**
		 * 调试菜单（只在开发版，dsh-qiao-devmenu 往页面里写了 __qiaoDebug 时）塞进来的假预测：不为 null 时 Agent 输入框
		 * 不看开关、不等模型，空着就显示它。只在本页内存里，不写宿主、不调模型。
		 */
		function createDebugGuess() {
			let text = null;
			const listeners = new Set();
			return {
				get: () => text,
				set(next) {
					text = next;
					for (const listener of [...listeners]) listener();
				},
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				}
			};
		}
		const debugGuess = createDebugGuess();
		const DEBUG_SHORT = "帮我把这几个改动提交一下";
		const DEBUG_LONG = "把刚才改的输入框样式在浅色和深色主题下都截一张图对比一下，再顺便检查窄窗口下按钮会不会被挤到第二行，最后把结论写进设计稿目录";
		/** 登记到调试菜单的 Agent 页（「本页」里一组「输入预测」）。发布版没有 __qiaoDebug，什么都不做。 @returns 撤下的函数 */
		function registerDebug(api = globalThis.__qiaoDebug) {
			if (!api || typeof api.register !== "function") return () => {};
			const KEY = "suggest.guess";
			const item = (label, name, value) => {
				const key = `${KEY}.${name}`;
				const on = api.has(key);
				return { label: `${on ? "✓ " : ""}${label}`, run: () => {
					api.restore(KEY);
					if (on) return;
					debugGuess.set(value);
					api.remember(key, () => debugGuess.set(null));
				} };
			};
			return api.register("agent", () => [item("显示预测（短句）", "short", DEBUG_SHORT), item("显示预测（超长，看省略）", "long", DEBUG_LONG)], { label: "输入预测" });
		}

		/**
		 * 输入卡片的浮层（conversation.input.overlay）。输入框空着、有预测时，占位字藏起来（草稿框外层打 data-qiao-suggest），
		 * 同一个位置画一行：灰字预测 + 一个 → 键帽（点了填进去）。在草稿框上按 → 或 Tab 也填进去（dsh 的
		 * inputActions.setDraft），光标落在末尾。这一行不接鼠标（点灰字照样点进输入框），只有按钮接。
		 */
		function createGhost({ settings, predictions, t }) {
			return function SuggestGhost({ sessionId, inputActions, useInput }) {
				const anchor = useRef(null);
				const row = useRef(null);
				const [box, setBox] = useState(null);
				useEffect(() => {
					if (typeof inputActions?.setDraft !== "function") return;
					const entry = { anchor, setDraft: (text) => inputActions.setDraft(text) };
					fillers.add(entry);
					return () => fillers.delete(entry);
				}, [inputActions]);
				const draft = typeof useInput === "function" ? useInput((state) => state?.draft) : void 0;
				const text = useSyncExternalStore(predictions.subscribe, () => predictions.get(sessionId));
				const on = useSyncExternalStore(settings.subscribe, () => settings.on());
				const forced = useSyncExternalStore(debugGuess.subscribe, debugGuess.get);
				const shown = draft !== "" ? null : forced !== null ? forced : on && text !== null ? text : null;
				const shownRef = useRef(shown);
				shownRef.current = shown;
				useEffect(() => predictions.mount(sessionId), [sessionId]);
				const accept = (focus) => {
					const value = shownRef.current;
					if (value === null || typeof inputActions?.setDraft !== "function") return;
					predictions.take(sessionId);
					inputActions.setDraft(value);
					// 点按钮时输入框可能没有焦点：等编辑器画完，聚焦并把光标放到末尾。
					if (focus) {
						const scroll = findScroll(anchor.current);
						requestAnimationFrame(() => caretToEnd(scroll?.querySelector("[data-composer-input]") ?? null));
					}
				};
				// 占位字藏起来；这一行按占位字的位置和宽度摆（相对这一行的定位父级，dsh 的浮层锚点），输入框变宽变窄时跟着。
				useLayoutEffect(() => {
					const scroll = findScroll(anchor.current);
					if (scroll === null || shown === null) return;
					scroll.setAttribute(ATTR, "");
					const measure = () => {
						const holder = scroll.querySelector("[data-composer-placeholder]");
						const parent = row.current?.offsetParent ?? null;
						if (holder === null || parent === null) return setBox(null);
						const a = parent.getBoundingClientRect();
						const r = holder.getBoundingClientRect();
						const next = { left: r.left - a.left, top: r.top - a.top, width: r.width, height: r.height };
						setBox((prev) => prev !== null && prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.height === next.height ? prev : next);
					};
					measure();
					const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
					observer?.observe(scroll);
					globalThis.addEventListener?.("resize", measure);
					return () => {
						observer?.disconnect();
						globalThis.removeEventListener?.("resize", measure);
						scroll.removeAttribute(ATTR);
						setBox(null);
					};
				}, [shown]);
				useEffect(() => {
					const scroll = findScroll(anchor.current);
					if (scroll === null || typeof inputActions?.setDraft !== "function") return;
					// 捕获阶段挂在草稿框外层：先于编辑器自己的按键处理（Tab 也不再把焦点挪走）。
					const onKey = (event) => {
						if (shownRef.current === null || !isAcceptKey(event)) return;
						event.preventDefault();
						event.stopPropagation();
						accept(false);
					};
					scroll.addEventListener("keydown", onKey, true);
					return () => scroll.removeEventListener("keydown", onKey, true);
				}, [sessionId, inputActions, shown !== null]);
				return h(react.Fragment, null,
					h("span", { ref: anchor, hidden: true, "data-qiao-suggest-anchor": "" }),
					shown === null ? null : h("div", {
						ref: row,
						className: "qsg-ghost",
						style: box === null ? { visibility: "hidden" } : { left: box.left, top: box.top, width: box.width, height: box.height }
					},
						h("span", { className: "qsg-ghost-text" }, shown),
						// 键帽样式（qiao-ui 的 Kbd，和菜单里的快捷键一样）：→，点了也能填入；Tab 写在悬停提示里。
						h("button", {
							type: "button",
							className: "qsg-accept",
							title: t("accept"),
							"aria-label": t("accept"),
							// 不抢输入框的焦点。
							onMouseDown: (event) => event.preventDefault(),
							onClick: () => accept(true)
						}, h(ui.Kbd, null, "→"))));
			};
		}
		//#endregion
		//#region 新会话页的「今天试试这个」
		/**
		* 各输入卡片里的锚点和它的 setDraft（SuggestGhost 挂上）：新会话页点建议时，找同一页输入框的那个填进去。
		*/
		const fillers = new Set();
		const WEEKDAYS = { zh: ["周日", "周一", "周二", "周三", "周四", "周五", "周六"], en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] };

		/**
		* fresh：这一份是刚算出来、和先前画着的不一样。seq：每来一份不一样的就加一（页面按它决定要不要重播便签的出场）。
		* seq：每来一份不一样的就加一，页面按它重播。
		*/
		function createIdeasStore(postImpl = post) {
			let state = { at: 0, list: [], fresh: false, seq: 0 };
			const listeners = new Set();
			let loading = null;
			const set = (value, fresh) => {
				if (!Array.isArray(value?.list)) return;
				const list = value.list.filter((idea) => typeof idea?.title === "string" && typeof idea?.prompt === "string");
				const same = JSON.stringify(list.map((idea) => idea.prompt)) === JSON.stringify(state.list.map((idea) => idea.prompt));
				if (same && (Number(value.at) || 0) === state.at) return;
				state = { at: Number(value.at) || 0, list, fresh: fresh && !same, seq: same ? state.seq : state.seq + 1 };
				for (const listener of listeners) listener();
			};
			return {
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				getSnapshot: () => state,
				/** 先拿存着的马上画，再让宿主看要不要重写（要的话问一次模型，回来再换）。 */
				load() {
					if (loading !== null) return loading;
					loading = postImpl({ op: "ideas" }).then((value) => set(value, false)).then(() => postImpl({ op: "ideas", refresh: true })).then((value) => set(value, true)).catch(() => {
						// 拿不到：不出建议，不打扰用户。
					}).finally(() => {
						loading = null;
					});
					return loading;
				}
			};
		}

		/** 聚焦输入框，光标放到内容最后。 */
		function caretToEnd(input) {
			if (input == null || input.getAttribute("contenteditable") !== "true") return;
			input.focus();
			const selection = globalThis.getSelection?.();
			if (!selection) return;
			const range = document.createRange();
			range.selectNodeContents(input);
			range.collapse(false);
			selection.removeAllRanges();
			selection.addRange(range);
		}
		const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;
		/** 新会话页标题那一块（dsh 的 hero：标题所在的 stack 的父节点）。 */
		function heroBlock(root) {
			const headline = root?.querySelector("[data-composer-seat] [class*='_headline']") ?? null;
			return headline?.parentElement?.parentElement ?? null;
		}

		/** 把一句话填进新会话页的输入框：有 dsh 的 setDraft 用它；没有就往输入框里插文字（还没选项目时输入框不可编辑，什么都不做）。 */
		function fillComposer(seat, text) {
			for (const entry of fillers) {
				if (entry.anchor.current !== null && seat?.contains(entry.anchor.current)) {
					entry.setDraft(text);
					// setDraft 只换内容，光标留在原处（原来在输入框里时会落到最前面）：等编辑器画完，聚焦并把光标放到末尾。
					requestAnimationFrame(() => caretToEnd(seat?.querySelector("[data-composer-input]")));
					return;
				}
			}
			const input = seat?.querySelector("[data-composer-input]");
			if (input == null || input.getAttribute("contenteditable") !== "true") return;
			input.focus();
			globalThis.getSelection?.()?.selectAllChildren(input);
			document.execCommand("insertText", false, text);
		}

		/**
		* 标题块里插两个容器：右边一张斜放的便签（最可能的那条）压一张小卡（现在的星期、时间和依据），标题下面两颗胶囊
		* （另外两条）。标题块有建议时打上 data-qiao-ideas，CSS 把它排成左右两栏；没有建议时什么都不加，页面照旧。
		*/
		function createIdeasFrame({ settings, store, t, lang }) {
			return function IdeasFrame({ hero, children }) {
				const anchor = useRef(null);
				const on = useSyncExternalStore(settings.subscribe, () => settings.on());
				const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
				const [hosts, setHosts] = useState(null);
				useEffect(() => {
					if (hero && on) void store.load();
				}, [hero, on]);
				const shown = hero && on && state.list.length > 0;
				// 出场什么时候播（2026-11-30 用户：重启后预测直接冒出来、没有动画）：页面已经显示着、标语还在中间时预测才到
				// （进页面那一刻还没有，包括刚启动），就播；回到新会话页时预测已经在了，直接画，不跳也不播；
				// 页面开着时又来了一份不一样的，便签重播一次。
				// dsh 的 hero frame 一直挂着（离开新会话页也不卸载），所以「进页面时」要在每次进入新会话页那一刻记，不能在挂载时记。
				const hadAtMount = useRef(state.list.length > 0);
				const seqAtMount = useRef(state.seq);
				const entered = hero && on;
				const wasEntered = useRef(false);
				if (entered && !wasEntered.current) {
					hadAtMount.current = state.list.length > 0;
					seqAtMount.current = state.seq;
				}
				wasEntered.current = entered;
				const lastPlay = useRef(0);
				useLayoutEffect(() => {
					if (!shown || !reactDom?.createPortal) return;
					const root = anchor.current?.parentElement ?? null;
					if (root === null) return;
					// 出场（方案 A）：刚算出来的才播。先记下标语在中间时的位置，排成两栏后让它从那里滑到左边。
					const headline = heroBlock(root)?.querySelector("[class*='_headline']") ?? null;
					const mark = headline?.firstElementChild ?? null;
					const before = !hadAtMount.current && mark !== null ? mark.getBoundingClientRect() : null;
					const note = document.createElement("div");
					note.className = "qid-note";
					const chips = document.createElement("div");
					chips.className = "qid-chips";
					let block = null;
					// 标题块比两栏的最小宽度（便签 240 + 间距 28 + 标语一行）还窄就上下排。
					const resize = new ResizeObserver((entries) => {
						for (const entry of entries) entry.target.toggleAttribute("data-qiao-ideas-narrow", entry.contentRect.width < NARROW_IDEAS);
					});
					const place = () => {
						const next = heroBlock(root);
						if (next !== block) {
							block?.removeAttribute("data-qiao-ideas");
							block?.removeAttribute("data-qiao-ideas-narrow");
							if (block !== null) resize.unobserve(block);
							block = next;
							if (block !== null) resize.observe(block);
						}
						if (block === null) return;
						block.setAttribute("data-qiao-ideas", "");
						if (note.parentElement !== block) block.appendChild(note);
						if (chips.parentElement !== block) block.appendChild(chips);
					};
					place();
					setHosts({ note, chips, root });
					if (before !== null && mark.isConnected && !reducedMotion()) {
						const after = mark.getBoundingClientRect();
						const dx = before.left - after.left;
						const dy = before.top - after.top;
						if (Math.abs(dx) + Math.abs(dy) > 1) headline.animate?.([{ transform: `translate(${dx}px,${dy}px)` }, { transform: "none" }], { duration: 450, easing: "cubic-bezier(.3,.8,.3,1)" });
					}
					// dsh 重画标题块（换语言、换项目）后再插回去。
					const observer = new MutationObserver(() => {
						if (block === null || !block.isConnected || note.parentElement !== block || chips.parentElement !== block) place();
					});
					observer.observe(root, { childList: true, subtree: true });
					return () => {
						observer.disconnect();
						resize.disconnect();
						block?.removeAttribute("data-qiao-ideas");
						block?.removeAttribute("data-qiao-ideas-narrow");
						note.remove();
						chips.remove();
						setHosts(null);
					};
				}, [shown]);
				// 便签、小卡、胶囊的出场：刚算出来的一份到了就给两个容器打上 data-enter（CSS 动画），播完拿掉；换了一份再播一次。
				useLayoutEffect(() => {
					if (hosts === null || reducedMotion()) return;
					if (hadAtMount.current && state.seq === seqAtMount.current) return;
					// 刚播完（存着的那份刚到、紧接着又来了重写的一份）：换内容不重播，免得连着落两次。
					if (Date.now() - lastPlay.current < 1500) return;
					lastPlay.current = Date.now();
					for (const node of [hosts.note, hosts.chips]) {
						node.removeAttribute("data-enter");
						void node.offsetWidth;
						node.setAttribute("data-enter", "");
					}
					const timer = setTimeout(() => {
						hosts.note.removeAttribute("data-enter");
						hosts.chips.removeAttribute("data-enter");
					}, 1200);
					return () => clearTimeout(timer);
				}, [hosts, state.seq]);
				const [first, ...rest] = state.list;
				const fill = (idea) => fillComposer(hosts?.root?.querySelector("[data-composer-seat]") ?? null, idea.prompt);
				// 小卡上的星期和时间是「现在」：页面开着时每到整分钟刷新一次（2026-11-30 用户问时间不会动）。
				const [now, setNow] = useState(() => new Date());
				useEffect(() => {
					if (!shown) return;
					setNow(new Date());
					let timer = 0;
					const tick = () => {
						setNow(new Date());
						timer = setTimeout(tick, 60_000 - Date.now() % 60_000 + 50);
					};
					timer = setTimeout(tick, 60_000 - Date.now() % 60_000 + 50);
					return () => clearTimeout(timer);
				}, [shown]);
				const pad = (n) => String(n).padStart(2, "0");
				return h(react.Fragment, null,
					children,
					h("span", { ref: anchor, hidden: true, "data-qiao-ideas-anchor": "" }),
					shown && hosts !== null ? reactDom.createPortal(h("button", {
						type: "button",
						className: "qid-card",
						title: t("fill"),
						onClick: () => fill(first)
					},
						h("span", { className: "qid-paper" },
							// 鼠标放上去右下角淡入一行，说清点了会怎样（Qiao 的窗口不显示 title 提示）。
							h("span", { className: "qid-use", "aria-hidden": true }, t("fill"), " ↓"),
							h("span", { className: "qid-tag" },
								h("svg", { width: 12, height: 12, viewBox: "0 0 24 24", fill: "currentColor", "aria-hidden": true }, h("path", { d: "M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" })),
								t("tryToday")),
							h("span", { className: "qid-title" }, first.title)),
						h("span", { className: "qid-stamp" },
							h("span", { className: "qid-when" }, h("b", null, (WEEKDAYS[lang()] ?? WEEKDAYS.en)[now.getDay()]), h("small", null, `${pad(now.getHours())}:${pad(now.getMinutes())}`)),
							h("span", { className: "qid-why" }, first.sub))), hosts.note) : null,
					shown && hosts !== null && rest.length > 0 ? reactDom.createPortal(rest.slice(0, 2).map((idea, i) => h(ui.Tooltip, { key: i, content: idea.sub || null },
						// 圆角矩形（用户 12-03：按钮用圆角矩形，非必要不用胶囊）；ghost + 浅灰底：这一页别的控件都是透明底，白底凸起的
						// secondary 在这里最抢眼（用户 12-03）。
						h(ui.Button, { size: "sm", variant: "ghost", className: "qid-chip", onClick: () => fill(idea) }, h("span", { className: "qid-chip-text" }, idea.title)))), hosts.chips) : null);
			};
		}
		//#endregion
		//#region 设置
		function createSettingsRow({ settings, t }) {
			return function SuggestSettingsRow() {
				const state = useSyncExternalStore(settings.subscribe, settings.getSnapshot);
				const [busy, setBusy] = useState(false);
				const [failed, setFailed] = useState(false);
				const unknown = state.enabled === null;
				// 设置里的一行（dsh-qiao-settings 排进卡片，dsh 画的行也套成同一个样子）。
				return h(ui.SettingsRow, {
					title: t("title"),
					desc: !unknown && !state.available ? h(react.Fragment, null, t("description"), h("span", { className: "qsg-line" }, t("unavailable"))) : t("description"),
					error: failed ? t("failed") : void 0,
					control: h(ui.Switch, {
						checked: state.enabled === true,
						disabled: busy || unknown,
						"aria-label": t("title"),
						onChange: (next) => {
							setFailed(false);
							setBusy(true);
							settings.setEnabled(next).catch(() => setFailed(true)).finally(() => setBusy(false));
						}
					})
				});
			};
		}
		//#endregion
		//#region 样式
		// 占位字藏起来（占位字也固定成一行，窄屏下 dsh 让它折两行），浮层里那一行盖在它的位置：绝对定位，不另占一行，输入框
		// 不会因此变高、出滚动条；只占一行，灰字放不下就省略（按 → / Tab 或点按钮填进去的是全文），→ 按钮紧跟在灰字后面。
		// 灰字颜色跟着占位字（dsh 的 --dsw-alias-label-caption）。
		const CSS = `[${ATTR}] [data-composer-placeholder]{visibility:hidden;display:block;white-space:nowrap}` +
			".qsg-ghost{position:absolute;box-sizing:border-box;display:flex;align-items:center;gap:var(--qu-s-1);min-width:0;color:var(--dsw-alias-label-caption);white-space:nowrap;pointer-events:none}" +
			".qsg-ghost-text{min-width:0;overflow:hidden;text-overflow:ellipsis}" +
			".qsg-ghost>.qsg-accept{flex:none;display:inline-flex;padding:0;border:0;background:none;font:inherit;cursor:pointer;pointer-events:auto;border-radius:var(--qu-r-sm)}" +
			".qsg-accept:hover>.qu-kbd{color:var(--qu-fg);border-color:var(--qu-control-border)}" +
			".qsg-accept:focus-visible{outline:2px solid var(--qu-primary);outline-offset:1px}" +
			".qsg-line{display:block;margin-top:var(--qu-s-1)}";
		// 新会话页：标题块排成左右两栏（左：dsh 的标题和胶囊；右：便签和小卡），宽度跟输入卡片。便签的底和手机小巧的建议卡片
		// 一样：左上角一抹主题色往白里渐，65% 处全白。--qid-k 是主题色。
		const NARROW_IDEAS = 600;
		const IDEAS_CSS = "[data-qiao-ideas]{display:grid!important;grid-template-columns:minmax(0,1fr) auto;grid-template-areas:'title note' 'chips note';align-items:center;column-gap:28px;row-gap:14px;margin-bottom:18px}" +
			"[data-qiao-ideas]>[class*='_stack']{grid-area:title;align-self:end;min-width:0}" +
			"[data-qiao-ideas] [class*='_headline']{justify-content:flex-start}" +
			".qid-note{grid-area:note;display:flex;justify-content:flex-end;padding:6px 6px 14px 0}" +
			".qid-chips{grid-area:chips;align-self:start;display:flex;flex-wrap:wrap;gap:8px}" +
			".qid-chips:empty{display:none}" +
			// 两颗胶囊是 qiao-ui 的小号圆角按钮，这里只限宽（长了省略）。
			".qid-chip{max-width:260px}.qid-chips>.qid-chip.qu-btn{background:var(--qu-fill);color:var(--qu-fg)}.qid-chips>.qid-chip.qu-btn:hover{background:color-mix(in srgb,var(--qu-fg) 7%,var(--qu-fill))}.qid-chip-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
			// 卡片的强调色（星标、「今天试试这个」、底色渐变、日期块）跟主题色（用户 12-03：知识库类显示成固定的蓝，没跟主题）。
			".qid-card{--qid-k:var(--qu-primary);--qid-bg:var(--qu-bg);position:relative;display:flex;flex-direction:column;align-items:flex-end;padding:0;border:0;background:none;font:inherit;text-align:left;cursor:pointer}" +
			".qid-paper{display:flex;flex-direction:column;gap:4px;box-sizing:border-box;min-width:240px;max-width:340px;padding:14px 18px 18px;border-radius:var(--qu-r-xl);background:linear-gradient(125deg,color-mix(in srgb,var(--qid-k) 14%,var(--qid-bg)) 0%,var(--qid-bg) 65%);box-shadow:var(--qu-shadow-raised),0 0 0 1px var(--qu-border);transform:rotate(-4deg);transition:transform .2s}" +
			".qid-card:hover .qid-paper{transform:rotate(-2deg) translateY(-2px)}" +
			".qid-paper{position:relative;padding-bottom:24px!important}" +
			".qid-use{position:absolute;right:14px;bottom:6px;color:var(--qid-k);font-size:var(--qu-fs-xs);line-height:16px;opacity:0;transform:translateY(2px);transition:opacity .2s,transform .2s;pointer-events:none}" +
			".qid-card:hover .qid-use,.qid-card:focus-visible .qid-use{opacity:1;transform:none}" +
			// 出场（设计稿 ideas-enter.html 方案 A）：便签从上方轻落转到 -4°，小卡 0.2 秒后从右边滑进来，胶囊依次浮上来；
			// 和标语往左滑同时开始。fill 用 backwards：播完回到平常的样子，悬停照样能动。
			".qid-note[data-enter] .qid-paper{animation:qid-card-in .62s cubic-bezier(.2,.9,.25,1.15) backwards}" +
			".qid-note[data-enter] .qid-stamp{animation:qid-stamp-in .5s cubic-bezier(.2,.9,.3,1.2) .2s backwards}" +
			".qid-chips[data-enter]>.qid-chip{animation:qid-rise .38s ease-out .3s backwards}" +
			".qid-chips[data-enter]>.qid-chip+.qid-chip{animation-delay:.38s}" +
			"@keyframes qid-card-in{from{opacity:0;transform:translateY(-18px) rotate(-10deg) scale(.96)}to{opacity:1;transform:rotate(-4deg)}}" +
			"@keyframes qid-stamp-in{from{opacity:0;transform:translateX(26px) rotate(12deg) scale(1.08)}60%{opacity:1;transform:translateX(-2px) rotate(2deg) scale(.98)}to{opacity:1;transform:rotate(3deg)}}" +
			"@keyframes qid-rise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}" +
			".qid-tag{display:inline-flex;align-items:center;gap:5px;color:var(--qid-k);font-size:var(--qu-fs-sm);font-weight:var(--qu-fw-semibold);line-height:18px}" +
			".qid-title{color:var(--qu-fg);font-size:var(--qu-fs-lg);font-weight:var(--qu-fw-semibold);line-height:22px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}" +
			".qid-stamp{display:flex;align-items:stretch;margin:-10px 18px 0 0;border-radius:var(--qu-r-md);overflow:hidden;background:linear-gradient(125deg,color-mix(in srgb,var(--qid-k) 8%,var(--qid-bg)) 0%,var(--qid-bg) 70%);box-shadow:var(--qu-shadow-card),0 0 0 1px var(--qu-border);transform:rotate(3deg)}" +
			".qid-when{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:6px 10px;background:color-mix(in srgb,var(--qid-k) 16%,var(--qid-bg))}" +
			".qid-when b{color:var(--qid-k);font-size:var(--qu-fs-lg);line-height:20px}" +
			".qid-when small{color:var(--qu-muted);font-size:var(--qu-fs-xs);line-height:15px}" +
			".qid-why{display:flex;align-items:center;max-width:180px;padding:6px 12px;border-left:1px dashed var(--qu-border);color:var(--qu-muted);font-size:var(--qu-fs-sm);line-height:17px}" +
			// 窄了（开着右边栏、窗口小）上下排：看标题块自己的宽度（place() 里的 ResizeObserver 打 data-qiao-ideas-narrow），
			// 不看窗口宽度——窗口很宽、中间一栏却被两边栏挤窄时，按窗口算会把标语挤成一字一行。
			"[data-qiao-ideas][data-qiao-ideas-narrow]{grid-template-columns:minmax(0,1fr);grid-template-areas:'note' 'title' 'chips'}[data-qiao-ideas-narrow] .qid-note{justify-content:center}";
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-suggest/main']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-suggest";
			tag.dataset.pluginCss = "dsh-qiao-suggest/main";
			tag.textContent = CSS + IDEAS_CSS;
			document.head.appendChild(tag);
		}
		//#endregion
		const inject = ["locale", "slots"];
		/**
		 * 输入预测（node 半边见 index.js）。
		 * - Agent 模式：`conversation.input.overlay` 里一个看不见的锚点画预测、接 → 键；会话状态的变化决定什么时候问。
		 * - Bot 模式：dsh-qiao-bot 的输入框自己画，经 `globalThis[Symbol.for("qiao.suggest")]` 的 `on()` / `predict()` 取。
		 * - 新会话页：`conversation.hero.frame` 层，标题块右边「今天试试这个」、标题下两颗胶囊（习惯预测，点了填进输入框）。
		 * - 设置 → 通用里的开关（`settings.general.item`），开关存在宿主那边，每次启动都在。
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-suggest: dictionaries");
			ctx.effect(() => registerDebug(), "qiao-suggest: debug menu");
			installCss();
			const t = ctx.locale.bind(NS);
			const settings = createSettings();
			void settings.load();
			const predictions = createPredictions({ settings });
			ctx.effect(() => () => predictions.dispose(), "qiao-suggest: predictions");
			ctx.effect(() => {
				const api = {
					on: () => settings.on(),
					subscribe: (listener) => settings.subscribe(listener),
					/** Bot 模式：页面给对话（[{ role, name?, text }]，旧的在前），同一个 key 的新请求取消旧的。 */
					predict: async ({ key, transcript }, signal) => {
						if (!settings.on()) return "";
						const value = await post({ op: "predict", key, transcript }, signal);
						return typeof value?.text === "string" ? value.text : "";
					}
				};
				globalThis[GLOBAL] = api;
				return () => {
					if (globalThis[GLOBAL] === api) delete globalThis[GLOBAL];
				};
			}, "qiao-suggest: Bot mode api");
			// dsh 0.3.0 made the status table its own service, uiSession.sessionStatus (dsh-client-ui-session-status).
			ctx.inject(["uiSession", "uiSession.sessionStatus"], (scope) => {
				const store = scope.uiSession?.sessionStatus;
				if (store === void 0) return;
				let prev = store.getSnapshot();
				scope.effect(() => store.subscribe(() => {
					const next = store.getSnapshot();
					const { started, finished } = statusChanges(prev, next);
					prev = next;
					for (const id of started) predictions.started(id);
					for (const id of finished) predictions.finished(id);
				}), "qiao-suggest: session status");
			});
			ctx.slots.inject("conversation.input.overlay", () => ctx.slots.register({
				name: "conversation.input.overlay",
				id: "qiao-suggest",
				order: 90,
				locale: NS
			}, createGhost({ settings, predictions, t })));
			const ideas = createIdeasStore();
			const lang = () => String(globalThis.document?.documentElement?.lang || globalThis.navigator?.language || "zh").toLowerCase().startsWith("zh") ? "zh" : "en";
			ctx.slots.inject("conversation.hero.frame", () => ctx.slots.register({
				name: "conversation.hero.frame",
				id: "qiao-suggest-ideas",
				order: 90,
				locale: NS
			}, createIdeasFrame({ settings, store: ideas, t, lang })));
			ctx.slots.inject("settings.general.item", () => ctx.slots.register({
				name: "settings.general.item",
				id: "qiao-suggest",
				// 「显示代码视图」（developer-tools，order 15）下面、版本号（100）上面。
				order: 20,
				locale: NS
			}, createSettingsRow({ settings, t })));
		}
		exports.apply = apply;
		exports.inject = inject;
		/** 只给 scripts/suggest/suggest.test.mjs 用。 */
		exports.__test = { registerDebug, debugGuess, DICTS, isAcceptKey, cssString, createSettings, createPredictions, statusChanges, post, createIdeasStore, heroBlock };
		return module.exports;
	}
});
