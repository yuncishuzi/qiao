window.__ModuleLoader__.load({
	id: "dsh-qiao-devmenu",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		/**
		 * 桌面开发版的调试菜单：App 这一头（网页那头是 page.html，中转是 index.js / lib/relay.js）。
		 *
		 * 只在开发版里有：发布版里本插件那一行是 disabled，这个文件不会到页面上；就算到了，页面里没有 node 半边写进来的
		 * 登记处 `__qiaoDebug`（bootstrap.js），apply 直接返回，什么都不装。
		 *
		 * 做的事：
		 * - 认当前在哪页（设置开着的哪一页、Bot 页由 dsh-qiao-bot 判断、哪个面板、Agent 会话），按页现建菜单：本页登记的排前面，
		 *   其余是「跳到…」「全局」「其他页」（菜单的形状和手机开发版一样，网页沿用手机那张）；
		 * - 每隔一会儿经 POST api/qiao-devmenu 报菜单、取网页发来的命令，执行（按名字一层层找到那一项，执行前现建一份菜单）；
		 * - 假数据只在页面显示这一层：拦 fetch（只答读的请求，按规则给假的或改过的回答），各插件的小 store 罩一层（__qiaoDebug.overlay）；
		 *   改了真东西的（明暗是偏好、窗口大小）先记下怎么放回去。「全部还原」、本插件热重载时都放回去；
		 * - 调试记录（照手机的记录器：换页、弹层、点了什么、出错、接口、卡顿、快照、布局问题），发给 node 半边存起来，网页上标记 #n。
		 */
		//#region 菜单（和手机 remote.js 同形状）
		const bare = (label) => String(label).replace(/^✓ /, "");
		/** 菜单里的一项发给网页时的样子：名字、说明、下一级；函数不发。 */
		function serializeMenu(items) {
			return (items ?? []).filter(Boolean).map((item) => {
				if (item === "-") return "-";
				const out = { label: String(item.label) };
				if (item.desc) out.desc = String(item.desc);
				if (item.danger === true) out.danger = true;
				if (item.items) out.items = serializeMenu(item.items);
				return out;
			});
		}
		/** 按名字一层层找（「✓ 」不算）：找不到回 null。 */
		function findItem(items, path) {
			let level = items;
			let found = null;
			for (const label of path) {
				found = (level ?? []).find((item) => item && item !== "-" && bare(item.label) === bare(label)) ?? null;
				if (!found) return null;
				level = found.items;
			}
			return found;
		}
		/** 开关项：开着时名字前面带「✓ 」，再点一下放回去。 */
		function toggleItem(api, label, key, turnOn, desc) {
			const on = api.has(key);
			return { label: `${on ? "✓ " : ""}${label}`, desc, run: () => on ? api.restore(key) : turnOn() };
		}
		//#endregion

		//#region 页面识别
		const callLabel = (label, fallback) => {
			try {
				const value = typeof label === "function" ? label() : label;
				return typeof value === "string" && value !== "" ? value : fallback;
			} catch {
				return fallback;
			}
		};
		/** 设置壳的 store（dsh-qiao-settings：create() 永远给同一个实例）。 */
		function settingsShell(slots) {
			try {
				return slots.entries("sidebar.settings").find((entry) => typeof entry.store?.create === "function")?.store.create() ?? null;
			} catch {
				return null;
			}
		}
		function settingsSections(slots) {
			try {
				return slots.entries("settings.section").map((entry) => ({ id: entry.options?.id, label: callLabel(entry.options?.label, entry.options?.id) })).filter((item) => typeof item.id === "string");
			} catch {
				return [];
			}
		}
		function panels(slots) {
			try {
				const shown = new Set(slots.entries("main").map((entry) => entry.options?.key));
				return slots.entries("sidebar.panellist").map((entry) => ({ id: entry.options?.id, label: callLabel(entry.options?.label, entry.options?.id) })).filter((item) => typeof item.id === "string" && shown.has(item.id));
			} catch {
				return [];
			}
		}
		/** 当前的 Agent 会话（dsh 的 ui-workspace 存在 localStorage 的 dsh.sessions.current）。 */
		function currentSessionId(storage = globalThis.localStorage) {
			try {
				const value = JSON.parse(storage?.getItem("dsh.sessions.current") ?? "null");
				return typeof value?.sessionId === "string" ? value.sessionId : null;
			} catch {
				return null;
			}
		}
		function sessionSummary(env, id) {
			try {
				return id ? env.sessions?.list.getSnapshot().byId?.[id] ?? null : null;
			} catch {
				return null;
			}
		}
		/**
		 * 当前在哪页：{ key, title }。设置开着 → settings.<分区>；登记了的判断（Bot 页）；面板 → panel.<id>；否则 Agent 会话。
		 */
		function currentPage(env, api) {
			const shell = settingsShell(env.slots);
			const settings = shell?.getSnapshot?.();
			if (settings?.open) {
				const sections = settingsSections(env.slots);
				const id = settings.activeId ?? sections[0]?.id ?? "general";
				const label = sections.find((item) => item.id === id)?.label ?? id;
				return { key: `settings.${id}`, title: `设置 · ${label}` };
			}
			for (const detect of api.detectors()) {
				try {
					const page = detect();
					if (page && typeof page.key === "string") return { key: page.key, title: String(page.title ?? page.key) };
				} catch (error) {
					console.warn("[qiao-debug] page", error);
				}
			}
			let panel = null;
			try {
				panel = env.layout?.panelInfo.getSnapshot().activePanelId ?? null;
			} catch {
				panel = null;
			}
			if (panel) return { key: `panel.${panel}`, title: panels(env.slots).find((item) => item.id === panel)?.label ?? panel };
			const summary = sessionSummary(env, currentSessionId());
			if (!summary) return { key: "agent", title: "Agent" };
			return { key: summary.blank ? "agent.new" : "agent.session", title: summary.blank ? "Agent · 新会话" : `Agent · ${summary.title || "会话"}` };
		}
		//#endregion

		//#region 菜单组装
		const GLOBAL_LABELS = { account: "账号", network: "网络", look: "外观", popup: "弹层" };
		const GLOBAL_ORDER = ["account", "network", "look", "popup"];
		const isPageScope = (scope) => !(scope === "jump" || scope === "global" || scope.startsWith("global."));
		const matches = (scope, key) => key === scope || key.startsWith(`${scope}.`);
		function actionsOf(entry) {
			try {
				const value = typeof entry.actions === "function" ? entry.actions() : entry.actions;
				return Array.isArray(value) ? value.filter(Boolean) : [];
			} catch (error) {
				console.warn("[qiao-debug] actions", entry.scope, error);
				return [];
			}
		}
		function activeOf(entry, page) {
			if (typeof entry.active === "function") {
				try {
					return entry.active() === true;
				} catch {
					return false;
				}
			}
			return matches(entry.scope, page.key);
		}
		const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);
		/**
		 * 现建一份菜单：{ title, page, items }。
		 * items：本页的各组（第一个 "-" 前面）、「跳到…」「全局」「其他页」（各成网页上的一个 tab）、右上角的「刷新页面」「全部还原」。
		 */
		function buildMenu(env, api) {
			const page = currentPage(env, api);
			const entries = api.entries();
			const items = [];
			const pageEntries = entries.filter((entry) => isPageScope(entry.scope));
			const here = pageEntries.filter((entry) => activeOf(entry, page)).sort(byOrder);
			const others = pageEntries.filter((entry) => !activeOf(entry, page)).sort(byOrder);
			for (const entry of here) {
				const actions = actionsOf(entry);
				if (actions.length > 0) items.push({ label: entry.label ?? entry.scope, items: actions });
			}
			items.push("-");
			const jump = entries.filter((entry) => entry.scope === "jump").sort(byOrder).flatMap(actionsOf);
			if (jump.length > 0) items.push({ label: "跳到…", items: jump });
			const loose = entries.filter((entry) => entry.scope === "global").sort(byOrder).flatMap(actionsOf);
			const groups = new Map();
			for (const entry of entries.filter((item) => item.scope.startsWith("global.")).sort(byOrder)) {
				const kind = entry.scope.slice("global.".length);
				const actions = actionsOf(entry);
				if (actions.length > 0) groups.set(kind, [...groups.get(kind) ?? [], ...actions]);
			}
			const kinds = [...groups.keys()].sort((a, b) => (GLOBAL_ORDER.indexOf(a) + 1 || 99) - (GLOBAL_ORDER.indexOf(b) + 1 || 99));
			const global = [...loose, "-", ...kinds.map((kind) => ({ label: GLOBAL_LABELS[kind] ?? kind, items: groups.get(kind) }))];
			if (loose.length > 0 || kinds.length > 0) items.push({ label: "全局", items: global });
			const elsewhere = others.map((entry) => ({ entry, actions: actionsOf(entry) })).filter((item) => item.actions.length > 0).map(({ entry, actions }) => ({ label: entry.label ?? entry.scope, items: actions }));
			if (elsewhere.length > 0) items.push({ label: "其他页", items: elsewhere });
			items.push({ label: "刷新页面", desc: "整页重新加载（假数据都没了）", run: () => globalThis.location.reload() });
			items.push({ label: "全部还原", danger: true, desc: `放回调试动作改过的东西（现在 ${api.keys().length} 项）`, run: () => api.restoreAll() });
			return { title: `调试 · ${page.title}`, page, items };
		}
		//#endregion

		//#region 假数据：拦 fetch
		const OWN_ROUTE = "api/qiao-devmenu";
		const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
		const jsonResponse = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
		const clip = (text, max = 40) => {
			const one = String(text ?? "").replace(/\s+/g, " ").trim();
			return one.length > max ? `${one.slice(0, max)}…` : one;
		};
		/**
		 * 页面上唯一的一层 fetch 包装（记录器也用它记接口）：
		 * - 规则（rule(key, match, respond)）：match({ url, method }) 命中的请求由 respond(req, real) 回答——给假的，或者先拿真的再改；
		 *   只在 method 是 GET 时才看规则（假数据只做读，写的请求照常走真的）；登记时带 `{ writes: true }` 的规则也接写请求
		 *   （模拟付款这种整套都是假的），respond 收到的 req 多一个 body（请求体原文）。规则登记在 __qiaoDebug.remember 里，还原时撤掉；
		 * - 慢网（setDelay）：每个请求先等一会儿；
		 * - 本插件自己的接口（api/qiao-devmenu）不拦、不记。
		 * @returns { real, rule, setDelay, uninstall }
		 */
		function createNet({ win = globalThis, api, record = () => {}, now = () => Date.now() }) {
			const real = win.fetch;
			const rules = new Map();
			let delay = 0;
			const wrapped = async function (input, init) {
				const raw = typeof input === "string" ? input : input?.url ?? String(input);
				if (raw.includes(OWN_ROUTE) || typeof real !== "function") return real.call(win, input, init);
				const method = String(init?.method ?? input?.method ?? "GET").toUpperCase();
				let url;
				try {
					url = new URL(raw, win.location?.href ?? "http://127.0.0.1/");
				} catch {
					url = null;
				}
				const started = now();
				const path = url ? url.pathname : raw.split("?")[0];
				let endpoint;
				try {
					if (typeof init?.body === "string" && init.body.length < 4096 && init.body.startsWith("{")) {
						const body = JSON.parse(init.body);
						endpoint = body.op ?? body.endpoint;
					}
				} catch {
					endpoint = undefined;
				}
				if (delay > 0) await sleep(delay);
				const pass = () => real.call(win, input, init);
				if (url) {
					for (const [key, rule] of [...rules].reverse()) {
						if (method !== "GET" && rule.writes !== true) continue;
						let hit = false;
						try {
							hit = rule.match({ url, method }) === true;
						} catch {
							hit = false;
						}
						if (!hit) continue;
						try {
							const response = await rule.respond({ url, method, body: typeof init?.body === "string" ? init.body : null }, pass);
							record({ type: "net", method, url: path, status: response.status, ms: now() - started, fake: key, quiet: response.ok });
							return response;
						} catch (error) {
							record({ type: "net", method, url: path, failed: clip(error?.message ?? error, 200), ms: now() - started, fake: key });
							throw error;
						}
					}
				}
				try {
					const response = await pass();
					record({ type: "net", method, url: path, endpoint, status: response.status, ms: now() - started, quiet: response.ok && now() - started <= 3000 });
					return response;
				} catch (error) {
					record({ type: "net", method, url: path, endpoint, failed: clip(error?.message ?? error, 200), ms: now() - started });
					throw error;
				}
			};
			win.fetch = wrapped;
			return {
				real: (input, init) => real.call(win, input, init),
				rule(key, match, respond, options) {
					rules.set(key, { match, respond, writes: options?.writes === true });
					api.remember(key, () => rules.delete(key));
				},
				setDelay(key, ms) {
					const before = delay;
					delay = ms;
					api.remember(key, () => {
						delay = before;
					});
				},
				rules: () => [...rules.keys()],
				uninstall() {
					rules.clear();
					delay = 0;
					// 只在还是自己这一层时放回去（别人后来又包了一层就不动它）
					if (win.fetch === wrapped) win.fetch = real;
				}
			};
		}
		/** 先拿真的，是 JSON 就按 transform 改一份回去（拿不到、不是 JSON 原样回）。 */
		const transformJson = (transform) => async (_req, pass) => {
			const response = await pass();
			if (!response.ok) return response;
			let body;
			try {
				body = await response.clone().json();
			} catch {
				return response;
			}
			return jsonResponse(transform(body));
		};
		//#endregion

		//#region 列表、文字的通用变形（各页的「空」「长列表」「超长文字」）
		const LONG_TEXT = "这是一段调试菜单造出来的超长文字，用来看换行、截断和省略号在窄的地方是不是正常：".repeat(4);
		const LIST_KEYS = new Set(["items", "data", "list", "rows", "documents", "libraries", "results", "entries", "folders", "files", "skills", "plugins"]);
		/** 列表（顶层数组，或顶层对象里常见名字的数组，往下看两层）都换成空的。 */
		function emptyLists(value, depth = 0) {
			if (Array.isArray(value)) return [];
			if (value === null || typeof value !== "object" || depth > 2) return value;
			const out = {};
			for (const [key, child] of Object.entries(value)) out[key] = Array.isArray(child) ? (LIST_KEYS.has(key) || depth === 0 ? [] : child) : emptyLists(child, depth + 1);
			return out;
		}
		/** 有 id 的对象列表复制成 times 倍（id、名字后面加编号，免得重复）。 */
		function longLists(value, times = 30, depth = 0) {
			if (Array.isArray(value)) {
				const objects = value.filter((item) => item !== null && typeof item === "object" && ("id" in item || "name" in item || "title" in item));
				if (objects.length === 0 || objects.length !== value.length) return value;
				const out = [];
				for (let round = 0; round < times; round++) for (const item of objects) out.push(round === 0 ? item : {
					...item,
					..."id" in item ? { id: `${item.id}-dbg${round}` } : {},
					...typeof item.name === "string" ? { name: `${item.name} ${round + 1}` } : {},
					...typeof item.title === "string" ? { title: `${item.title} ${round + 1}` } : {}
				});
				return out;
			}
			if (value === null || typeof value !== "object" || depth > 2) return value;
			const out = {};
			for (const [key, child] of Object.entries(value)) out[key] = longLists(child, times, depth + 1);
			return out;
		}
		const TEXT_KEYS = new Set(["name", "title", "description", "summary", "ask", "text", "label", "filename"]);
		/** 名字、标题、说明一类的字换成超长的。 */
		function longTexts(value, depth = 0) {
			if (Array.isArray(value)) return value.map((item) => longTexts(item, depth + 1));
			if (value === null || typeof value !== "object" || depth > 4) return value;
			const out = {};
			for (const [key, child] of Object.entries(value)) out[key] = typeof child === "string" && TEXT_KEYS.has(key) && child !== "" ? `${child} ${LONG_TEXT}` : longTexts(child, depth + 1);
			return out;
		}
		//#endregion

		//#region 调试记录（照手机的 recorder.js）
		const JANK_MS = 100;
		const SNAP_LINES = 600;
		const KEEP = 2000;
		const SETTLE_MS = 450;
		const WATCH_MS = 400;
		/** 输入框（input、textarea、可编辑的区域和它里面的）：只记它叫什么，里面写的字一个都不记。 */
		const isEditable = (el) => el?.isContentEditable === true || ["INPUT", "TEXTAREA", "SELECT"].includes(el?.tagName);
		function describe(el) {
			if (!el || el.nodeType !== 1) return "";
			const named = el.getAttribute("aria-label") || el.getAttribute("title");
			const label = named || (isEditable(el) ? el.getAttribute("placeholder") || el.getAttribute("name") || "" : clip(el.textContent, 30));
			const cls = typeof el.className === "string" ? el.className.split(/\s+/).filter(Boolean).slice(0, 2).join(".") : "";
			return label ? `${label}${cls ? ` (.${cls})` : ""}` : `<${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""}>`;
		}
		const CLICKABLE = "button, a, [role=\"button\"], [role=\"tab\"], [role=\"menuitem\"], [role=\"switch\"], [role=\"option\"], label, input, textarea, select";
		function openOverlays(doc = globalThis.document) {
			return [...doc.querySelectorAll("[role=\"dialog\"], [role=\"alertdialog\"]")].filter((el) => el.getAttribute("data-state") !== "closed" && el.getAttribute("data-state") !== "exiting").map((el) => el.getAttribute("aria-label") || clip(el.querySelector("h1, h2, h3, [class*='title']")?.textContent, 20) || describe(el));
		}
		const hiddenBranch = (el, style) => el.hidden || el.hasAttribute("inert") || style.contentVisibility === "hidden" || Number(style.opacity) < .02;
		const inHidden = (el, win) => {
			for (let node = el; node && node.nodeType === 1; node = node.parentElement) if (hiddenBranch(node, win.getComputedStyle(node))) return true;
			return false;
		};
		const visibleRect = (rect, win) => rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < win.innerHeight && rect.left < win.innerWidth;
		/** 页面快照：看得见的元素一行一个（缩进 = 层级），`标签.类 [角色 名字] "字" @x,y 宽×高 {要紧的样式}`。 */
		function snapshot(win = globalThis, doc = win.document) {
			const lines = [];
			const walk = (el, depth) => {
				if (lines.length >= SNAP_LINES) return;
				const style = win.getComputedStyle(el);
				if (style.display === "none" || style.visibility === "hidden" || hiddenBranch(el, style)) return;
				const rect = el.getBoundingClientRect();
				const shown = visibleRect(rect, win);
				const tag = el.tagName.toLowerCase();
				const contents = style.display === "contents";
				if (shown && !contents) {
					const cls = typeof el.className === "string" ? el.className.split(/\s+/).filter(Boolean).slice(0, 3).join(".") : "";
					const role = el.getAttribute("role");
					const label = el.getAttribute("aria-label");
					const text = isEditable(el) ? "" : clip([...el.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent).join(" "));
					const extra = [];
					if (style.position === "fixed" || style.position === "sticky") extra.push(style.position);
					if (Number(style.opacity) < 1) extra.push(`opacity ${Number(style.opacity).toFixed(2)}`);
					if (style.overflowY === "auto" || style.overflowY === "scroll") extra.push(`scrollY ${Math.round(el.scrollTop)}/${el.scrollHeight - el.clientHeight}`);
					if (el.disabled || el.getAttribute("aria-disabled") === "true") extra.push("disabled");
					if (el.getAttribute("data-state")) extra.push(`state ${el.getAttribute("data-state")}`);
					if (tag === "input" || tag === "textarea") extra.push(`len ${String(el.value ?? "").length}`);
					const r = Math.round;
					lines.push(`${"  ".repeat(depth)}${tag}${cls ? `.${cls}` : ""}${role || label ? ` [${[role, label].filter(Boolean).join(" ")}]` : ""}${text ? ` "${text}"` : ""} @${r(rect.left)},${r(rect.top)} ${r(rect.width)}×${r(rect.height)}${extra.length ? ` {${extra.join(", ")}}` : ""}`);
				}
				if (tag === "svg" || tag === "script" || tag === "style") return;
				for (const child of el.children) walk(child, shown && !contents ? depth + 1 : depth);
			};
			walk(doc.body, 0);
			if (lines.length >= SNAP_LINES) lines.push(`…（超过 ${SNAP_LINES} 行，后面的没记）`);
			return lines.join("\n");
		}
		const clippedX = (el, win) => {
			for (let node = el.parentElement; node && node !== win.document.body; node = node.parentElement) if (win.getComputedStyle(node).overflowX !== "visible") return true;
			return false;
		};
		/** 布局检查：横向撑出窗口、按钮被挡住、字差一点放不下被截断。 */
		function layoutIssues(win = globalThis, doc = win.document) {
			const issues = [];
			const width = win.innerWidth;
			const all = doc.body.querySelectorAll("*");
			for (const el of all) {
				if (issues.length > 40) break;
				const rect = el.getBoundingClientRect();
				if (rect.width === 0 || rect.height === 0) continue;
				if ((rect.right > width + 1 || rect.left < -1) && rect.top < win.innerHeight && rect.bottom > 0) {
					const style = win.getComputedStyle(el);
					if (style.position !== "fixed" && style.visibility !== "hidden" && !clippedX(el, win) && !el.closest("[data-state=\"closed\"]") && !inHidden(el, win)) issues.push({ kind: "overflow-x", what: describe(el), detail: `${Math.round(rect.left)}…${Math.round(rect.right)} / 窗口宽 ${width}` });
				}
			}
			const dialogs = [...doc.querySelectorAll("[role=\"dialog\"], [role=\"alertdialog\"]")].filter((el) => el.getAttribute("data-state") === "open" || !el.hasAttribute("data-state") && el.getAttribute("aria-modal"));
			const layer = dialogs.length > 0 ? dialogs[dialogs.length - 1] : doc.body;
			for (const el of layer.querySelectorAll("button, [role=\"button\"], a[href], input, textarea")) {
				if (issues.length > 60) break;
				const rect = el.getBoundingClientRect();
				if (!visibleRect(rect, win) || inHidden(el, win)) continue;
				const style = win.getComputedStyle(el);
				if (style.visibility === "hidden" || style.pointerEvents === "none" || Number(style.opacity) === 0) continue;
				const x = Math.min(Math.max(rect.left + rect.width / 2, 0), width - 1);
				const y = Math.min(Math.max(rect.top + rect.height / 2, 0), win.innerHeight - 1);
				const top = doc.elementFromPoint(x, y);
				if (top && top !== el && !el.contains(top) && !top.contains(el)) issues.push({ kind: "covered", what: describe(el), detail: `被 ${describe(top)} 挡住（${Math.round(x)},${Math.round(y)}）` });
			}
			for (const el of all) {
				if (issues.length > 80) break;
				if (el.children.length > 2 || el.scrollWidth <= el.clientWidth + 1 || el.scrollWidth > el.clientWidth * 1.5) continue;
				if (win.getComputedStyle(el).textOverflow !== "ellipsis") continue;
				const rect = el.getBoundingClientRect();
				if (!visibleRect(rect, win) || inHidden(el, win)) continue;
				issues.push({ kind: "truncated", what: clip(el.textContent, 30), detail: `${el.clientWidth}px 装 ${el.scrollWidth}px` });
			}
			return issues;
		}
		/**
		 * 起来：装上各处的监听（接口由 createNet 记），记下的攒在内存里，take() 取走发给 node 半边。
		 * @param page - () => 当前页的名字
		 */
		function startRecorder({ page = () => "", win = globalThis, now = () => Date.now() } = {}) {
			const doc = win.document;
			let buffer = [];
			const push = (event) => {
				buffer.push({ t: now(), ...event });
				if (buffer.length > KEEP) buffer = buffer.slice(-KEEP);
			};
			const undo = [];
			const listen = (target, name, fn, options) => {
				target?.addEventListener?.(name, fn, options);
				undo.push(() => target?.removeEventListener?.(name, fn, options));
			};
			let lastIssues = "";
			const snap = (reason) => {
				try {
					const event = { type: "snap", reason, page: page(), overlays: openOverlays(doc), w: win.innerWidth, h: win.innerHeight, vh: win.innerHeight, tree: snapshot(win, doc) };
					push(event);
					const issues = layoutIssues(win, doc);
					const key = JSON.stringify(issues);
					if (key !== lastIssues) {
						lastIssues = key;
						if (issues.length > 0) push({ type: "layout", page: event.page, issues });
					}
					return event;
				} catch (error) {
					push({ type: "error", where: "recorder.snap", message: String(error?.message ?? error) });
					return null;
				}
			};
			listen(doc, "click", (event) => {
				const el = event.target?.closest?.(CLICKABLE) ?? event.target;
				push({ type: "tap", what: describe(el), page: page() });
			}, true);
			const typed = new Map();
			listen(doc, "input", (event) => {
				const el = event.target;
				const key = describe(el);
				clearTimeout(typed.get(key));
				typed.set(key, setTimeout(() => push({ type: "input", what: key, len: String(el?.value ?? el?.textContent ?? "").length }), 1e3));
			}, true);
			let size = "";
			let settleTimer = null;
			const settle = (reason) => {
				clearTimeout(settleTimer);
				settleTimer = setTimeout(() => snap(reason), SETTLE_MS);
			};
			listen(win, "resize", () => {
				const next = `${win.innerWidth}×${win.innerHeight}`;
				if (next === size) return;
				size = next;
				push({ type: "viewport", size: next });
				settle("viewport");
			});
			listen(doc, "visibilitychange", () => push({ type: "visible", state: doc.visibilityState }));
			listen(win, "error", (event) => push({ type: "error", message: clip(event.message ?? event.error?.message, 300), where: event.filename ? `${String(event.filename).split("/").pop()}:${event.lineno}` : void 0, stack: clip(event.error?.stack, 800) }));
			listen(win, "unhandledrejection", (event) => push({ type: "error", message: `Promise 没接住：${clip(event.reason?.message ?? event.reason, 300)}`, stack: clip(event.reason?.stack, 800) }));
			for (const level of ["error", "warn"]) {
				const real = win.console[level];
				const mine = (...args) => {
					push({ type: "console", level, message: clip(args.map((arg) => arg instanceof Error ? arg.message : typeof arg === "string" ? arg : (() => {
						try {
							return JSON.stringify(arg);
						} catch {
							return String(arg);
						}
					})()).join(" "), 400) });
					return real.apply(win.console, args);
				};
				win.console[level] = mine;
				undo.push(() => {
					if (win.console[level] === mine) win.console[level] = real;
				});
			}
			let last = 0;
			let frame = 0;
			const onFrame = (at) => {
				if (last && at - last > JANK_MS && doc.visibilityState === "visible") push({ type: "jank", ms: Math.round(at - last), page: page() });
				last = at;
				frame = win.requestAnimationFrame(onFrame);
			};
			if (typeof win.requestAnimationFrame === "function") frame = win.requestAnimationFrame(onFrame);
			listen(doc, "visibilitychange", () => {
				last = 0;
			});
			let seen = { page: null, overlays: "" };
			const watch = setInterval(() => {
				const at = page();
				const overlays = openOverlays(doc);
				const key = overlays.join(" | ");
				if (at !== seen.page) push({ type: "page", page: at, from: seen.page });
				if (key !== seen.overlays) push({ type: "overlay", open: overlays });
				if (at !== seen.page || key !== seen.overlays) settle(at !== seen.page ? "page" : "overlay");
				seen = { page: at, overlays: key };
			}, WATCH_MS);
			push({ type: "start", url: String(win.location?.href ?? "").split("?")[0], ua: String(win.navigator?.userAgent ?? ""), size: `${win.innerWidth}×${win.innerHeight}`, dpr: win.devicePixelRatio });
			return {
				push,
				snap,
				take: () => buffer.splice(0),
				putBack: (events) => {
					buffer = [...events, ...buffer].slice(-KEEP);
				},
				stop() {
					clearInterval(watch);
					clearTimeout(settleTimer);
					for (const timer of typed.values()) clearTimeout(timer);
					if (frame) win.cancelAnimationFrame?.(frame);
					for (const fn of undo.splice(0)) fn();
				}
			};
		}
		//#endregion

		//#region 网页菜单的 App 一头
		/** 和 node 半边（index.js）同一个地址；用没包过的 fetch（不记、不受慢网和假数据影响）。 */
		function createPost(fetchImpl) {
			return async (body) => {
				const response = await fetchImpl(OWN_ROUTE, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
				if (!response.ok) throw new Error(`HTTP ${response.status}`);
				const result = await response.json();
				if (!result?.ok) throw Object.assign(new Error(result?.error?.message ?? "Request failed"), { code: result?.error?.code });
				return result.value;
			};
		}
		/**
		 * 一直问到 stop()：网页开着时问得勤（400ms），没开时慢（2.5s）。页面换了、网页刚打开、node 半边不认识这个页面（重启过）就重发菜单。
		 * 命令：menu（重发）、run（按名字找到那一项执行）、reload、mark（网页上点的标记：拍快照、记一条）。
		 */
		//#region 录制（照手机的 capture.js）
		/**
		 * 录制（用户 12-07「在调试页面加一个录制，然后你来分析」）：网页上点开始 → node 半边发 capture 命令 → 这里每帧记，
		 * 停止时停。记的东西随每次 poll 经 op "cap" 交给 node 半边，存进 <记录目录>/cap-<n>.jsonl；截图那边另截。
		 * 看的工具：scripts/devmenu/debug-log.mjs cap <n>。每条 { t, k, ... }，k 同手机的：el（元素编号和它是什么）、attr、text、
		 * add / del、box（位置大小变了，[x, y, w, h]）、scroll、start / stop、note。最长 CAPTURE_MAX_MS，到了自己停。
		 */
		const CAPTURE_MAX_MS = 12e4;
		const CAPTURE_WATCH_MAX = 1500;
		const CAPTURE_KEEP_MAX = 2e5;
		const CAPTURE_TEXT_MAX = 300;
		function startCapture(n, { win = globalThis, now = () => (globalThis.performance?.timeOrigin ?? 0) + (globalThis.performance?.now?.() ?? Date.now()), onStop = () => {} } = {}) {
			const doc = win.document;
			const ids = new WeakMap();
			let nextId = 1;
			let buffer = [];
			let count = 0;
			let full = false;
			let stopped = null;
			const cut = (value) => {
				const one = String(value ?? "");
				return one.length > CAPTURE_TEXT_MAX ? `${one.slice(0, CAPTURE_TEXT_MAX)}…` : one;
			};
			const round = (value) => Math.round(value * 10) / 10;
			const push = (entry) => {
				if (full) return;
				buffer.push({ t: Math.round(now() * 10) / 10, ...entry });
				count += 1;
				if (count >= CAPTURE_KEEP_MAX) {
					full = true;
					buffer.push({ t: now(), k: "note", text: `记了 ${CAPTURE_KEEP_MAX} 条，停了` });
					setTimeout(() => handle.stop("full"), 0);
				}
			};
			const idOf = (el) => {
				if (!el || el.nodeType !== 1) return 0;
				let id = ids.get(el);
				if (!id) {
					id = nextId++;
					ids.set(el, id);
					push({ k: "el", id, what: describe(el) });
				}
				return id;
			};
			const skipTag = (el) => {
				const tag = el.tagName.toLowerCase();
				return tag === "path" || tag === "g" || tag === "script" || tag === "style" || tag === "svg" || tag === "use";
			};
			const watched = new Set();
			const boxes = new WeakMap();
			const watch = (el) => {
				if (!el || el.nodeType !== 1 || skipTag(el) || watched.size >= CAPTURE_WATCH_MAX) return;
				watched.add(el);
			};
			const seed = () => {
				for (const el of doc.body.querySelectorAll("*")) {
					if (watched.size >= CAPTURE_WATCH_MAX) break;
					if (skipTag(el)) continue;
					const rect = el.getBoundingClientRect();
					if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < win.innerHeight && rect.right > 0 && rect.left < win.innerWidth) watch(el);
				}
			};
			const measure = () => {
				for (const el of watched) {
					if (!el.isConnected) {
						watched.delete(el);
						continue;
					}
					const rect = el.getBoundingClientRect();
					const box = [round(rect.left), round(rect.top), round(rect.width), round(rect.height)];
					const before = boxes.get(el);
					boxes.set(el, box);
					// 位置变化记到 0.1px（亚像素的「动一下」也要看得到）
					if (before && before.some((value, index) => Math.abs(value - box[index]) >= .1)) push({ k: "box", id: idOf(el), from: before, box });
				}
			};
			const observer = new win.MutationObserver((records) => {
				for (const record of records) {
					const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
					if (!target) continue;
					if (record.type === "attributes") {
						const value = record.target.getAttribute(record.attributeName);
						if (value === record.oldValue) continue;
						push({ k: "attr", id: idOf(target), name: record.attributeName, old: cut(record.oldValue), now: cut(value) });
						watch(target);
						watch(target.parentElement);
					} else if (record.type === "characterData") {
						push({ k: "text", id: idOf(target), old: cut(record.oldValue), now: cut(record.target.textContent) });
						watch(target);
					} else {
						const keep = (node) => node.nodeType === 1 || (node.nodeType === 3 && node.textContent.trim());
						const added = [...record.addedNodes].filter(keep);
						const removed = [...record.removedNodes].filter(keep);
						const name = (node) => node.nodeType === 1 ? { id: idOf(node), what: describe(node) } : { text: cut(node.textContent) };
						if (added.length) push({ k: "add", parent: idOf(target), nodes: added.slice(0, 20).map(name), more: Math.max(0, added.length - 20) || void 0 });
						if (removed.length) push({ k: "del", parent: idOf(target), nodes: removed.slice(0, 20).map((node) => node.nodeType === 1 ? { id: ids.get(node) ?? 0, what: describe(node) } : { text: cut(node.textContent) }), more: Math.max(0, removed.length - 20) || void 0 });
						watch(target);
						for (const node of added) {
							if (node.nodeType !== 1) continue;
							watch(node);
							for (const child of node.querySelectorAll?.("*") ?? []) {
								if (watched.size >= CAPTURE_WATCH_MAX) break;
								watch(child);
							}
						}
					}
				}
			});
			observer.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true });
			const scrolled = new Set();
			const onScroll = (event) => {
				const el = event.target === doc ? doc.scrollingElement : event.target;
				if (el?.nodeType === 1) scrolled.add(el);
			};
			doc.addEventListener("scroll", onScroll, true);
			// 焦点和光标（12-16 R11：光标画到输入框左上角，截图里没有光标，录制也看不出它在哪）：变了记一条 note。
			let caretWas = "";
			const nodeText = (node) => node == null ? "无" : node.nodeType === 3 ? `文字「${cut(node.textContent).slice(0, 20)}」在 ${describe(node.parentElement)}` : describe(node);
			const caret = () => {
				const active = doc.activeElement;
				const selection = win.getSelection?.();
				let where = "没有选区";
				if (selection && selection.rangeCount > 0) {
					const range = selection.getRangeAt(0);
					const rects = range.getClientRects();
					const rect = rects.length > 0 ? rects[0] : range.getBoundingClientRect();
					where = `${selection.isCollapsed ? "光标" : "选区"} ${nodeText(selection.anchorNode)} offset ${selection.anchorOffset}（${selection.anchorNode?.isConnected === false ? "节点已不在页面上，" : ""}画在 ${round(rect.left)},${round(rect.top)} 高 ${round(rect.height)}，${rects.length} 个框）`;
				}
				const text = `焦点 ${active === doc.body ? "body" : describe(active)}；${where}`;
				if (text !== caretWas) {
					caretWas = text;
					push({ k: "note", text });
				}
			};
			let frame = 0;
			let last = null;
			const loop = (at) => {
				caret();
				// 两帧隔得太久（掉帧）也记一条：卡顿看得出来
				if (last !== null && at - last > 34) push({ k: "note", text: `掉帧：这一帧隔了 ${Math.round(at - last)}ms` });
				last = at;
				for (const el of scrolled) push({ k: "scroll", id: idOf(el), top: Math.round(el.scrollTop), left: Math.round(el.scrollLeft) });
				scrolled.clear();
				measure();
				frame = win.requestAnimationFrame(loop);
			};
			seed();
			push({ k: "start", n, w: win.innerWidth, h: win.innerHeight, vh: win.innerHeight, dpr: win.devicePixelRatio, watched: watched.size });
			measure();
			frame = win.requestAnimationFrame(loop);
			const timer = setTimeout(() => handle.stop("time"), CAPTURE_MAX_MS);
			const handle = {
				n,
				/** 攒下的记录拿走；停了以后最后一次带上为什么停（交给 node 半边当 end）。 */
				take: () => ({ entries: buffer.splice(0), end: stopped }),
				stopped: () => stopped !== null,
				stop(reason = "web") {
					if (stopped !== null) return;
					stopped = reason;
					observer.disconnect();
					doc.removeEventListener("scroll", onScroll, true);
					win.cancelAnimationFrame(frame);
					clearTimeout(timer);
					buffer.push({ t: now(), k: "stop", n, reason, count });
					onStop(reason);
				}
			};
			return handle;
		}
		//#endregion

		function startRemote({ post, build, recorder = null, api, timers = globalThis, name = () => "Qiao 桌面", onFast = () => {} }) {
			const client = Math.random().toString(36).slice(2, 10);
			let stopped = false;
			let sent = null;
			let timer = null;
			const publish = async () => {
				const menu = build();
				await post({ op: "menu", client, menu: { title: menu.title, items: serializeMenu(menu.items) } });
				sent = { page: menu.page.title };
			};
			const flush = async () => {
				if (!recorder) return;
				const events = recorder.take();
				if (events.length === 0) return;
				try {
					await post({ op: "rec", client, events });
				} catch (error) {
					recorder.putBack(events);
					throw error;
				}
			};
			const log = (text, ok = true) => post({ op: "log", client, text, ok }).catch(() => {});
			let capture = null;
			/** 录制的记录交给 node 半边；停了的那次带上 end，交完就丢开这一段。 */
			const flushCapture = async () => {
				if (!capture) return;
				const current = capture;
				const { entries, end } = current.take();
				if (entries.length === 0 && end === null) return;
				await post({ op: "cap", client, n: current.n, entries, ...end === null ? {} : { end } });
				if (end !== null && capture === current) capture = null;
			};
			const run = async (command) => {
				if (command.type === "capture") {
					if (command.action === "start") {
						capture?.stop("replaced");
						await flushCapture().catch(() => {});
						capture = startCapture(Number(command.n));
						recorder?.push({ type: "capture", action: "start", n: command.n });
					} else if (capture && capture.n === Number(command.n)) {
						capture.stop("web");
						recorder?.push({ type: "capture", action: "stop", n: command.n });
					}
					return flushCapture();
				}
				if (command.type === "menu") return publish();
				if (command.type === "reload") return globalThis.location.reload();
				if (command.type === "mark") {
					recorder?.snap("mark");
					recorder?.push({ type: "mark", n: command.n, text: command.text ?? "", from: "web" });
					return flush();
				}
				if (command.type !== "run") return;
				const path = Array.isArray(command.path) ? command.path : [];
				const item = findItem(build().items, path);
				if (!item?.run) {
					log(`没找到「${path.join(" › ")}」，菜单已重发`, false);
					return publish();
				}
				recorder?.push({ type: "debug", path, from: "web" });
				try {
					await item.run();
					log(`已执行：${path.join(" › ")}`);
				} catch (error) {
					log(`出错：${path.join(" › ")}：${error?.message ?? error}`, false);
				}
				// 执行完页面、开关的「✓」可能变了：等它画完再发一份
				timers.setTimeout(() => !stopped && publish().catch(() => {}), 600);
			};
			const tick = async () => {
				let fast = false;
				try {
					const page = build.page();
					const answer = await post({ op: "poll", client, name: name(), page, origin: String(globalThis.location?.origin ?? "") });
					fast = answer.fast === true;
					onFast(fast);
					if (fast && (answer.known === false || !sent || sent.page !== page)) await publish();
					for (const command of answer.commands ?? []) await run(command);
					await flush();
					await flushCapture();
				} catch {
					// node 半边停了（热重载、重启）：等它回来。
				}
				if (!stopped) timer = timers.setTimeout(tick, fast ? 400 : 2500);
			};
			timer = timers.setTimeout(tick, 300);
			// 登记的动作变了（比如进了新页面、插件热重载）：网页开着时下一轮会按页面名重发，这里再保一手
			const offChange = api.subscribe(() => {
				sent = null;
			});
			return () => {
				stopped = true;
				timers.clearTimeout(timer);
				offChange();
				// 热重载、停用时正在录：停下，把攒的交上去（交不上 node 半边过一会儿自己收尾）
				capture?.stop("gone");
				flushCapture().catch(() => {});
			};
		}
		//#endregion

		//#region 全局：跳到…、账号、网络、外观、弹层
		const ACCOUNT_CHANGED = "qiao:account-changed";
		/** 切回 Agent 模式、关掉设置（跳到 Agent 的页面前先做）。 */
		function toAgent(env, api) {
			api.use("mode")?.set?.("agent");
			settingsShell(env.slots)?.actions?.close?.();
		}
		/** 设置开着时把当前分区重新打开一次（让它按假数据重读）；同时发一次 focus（不少地方回到前台时重读）。 */
		function refreshViews(env) {
			const shell = settingsShell(env.slots);
			const state = shell?.getSnapshot?.();
			if (state?.open) {
				const id = state.activeId;
				shell.actions.select(void 0);
				setTimeout(() => shell.actions.select(id), 0);
			}
			setTimeout(() => globalThis.dispatchEvent?.(new Event("focus")), 0);
		}
		/** 面板重新挂一次（换走再换回来），让它按假数据重读。 */
		function remountPanel(env, id) {
			try {
				if (env.layout.panelInfo.getSnapshot().activePanelId !== id) return;
				env.layout.selectPanel(null);
				setTimeout(() => env.layout.selectPanel(id), 30);
			} catch (error) {
				console.warn("[qiao-debug] remount", error);
			}
		}
		function jumpActions(env, api) {
			const out = [];
			const agent = [{ label: "新会话", run: () => {
				toAgent(env, api);
				env.uiWorkspace?.startSession();
			} }];
			try {
				const list = env.sessions?.list.getSnapshot();
				const recent = (list?.ids ?? []).map((id) => list.byId[id]).filter((item) => item && !item.blank).slice(0, 10);
				if (recent.length > 0) agent.push({ label: "最近的会话", items: recent.map((item) => ({ label: clip(item.title || item.id, 30), run: () => {
					toAgent(env, api);
					env.uiWorkspace?.openSession(item.id);
				} })) });
			} catch {
				// 读不到会话列表就只给「新会话」。
			}
			out.push({ label: "Agent", items: agent });
			const list = panels(env.slots).filter((item) => item.id !== "qiao-bot");
			if (list.length > 0) out.push({ label: "面板", items: list.map((item) => ({ label: item.label, run: () => {
				toAgent(env, api);
				env.layout.selectPanel(item.id);
			} })) });
			const sections = settingsSections(env.slots);
			const shell = settingsShell(env.slots);
			if (shell && sections.length > 0) out.push({ label: "设置", items: [...sections.map((item) => ({ label: item.label, run: () => shell.actions.openSection(item.id) })), { label: "关掉设置", run: () => shell.actions.close() }] });
			return out;
		}
		/**
		 * 只在这一页换明暗：dsh 的 setTheme 换内置的 light / dark / system 会写进设置（刷新、重启后还是那样），
		 * 换成登记的主题不写。所以登记一个只有明暗的主题（qiao-debug-light / dark，和内置的长得一样）再切过去；
		 * 放回时切回原来的偏好（就是存着的那个值）、撤掉登记。刷新页面也就回到存着的偏好了。
		 */
		function pageTheme(theme, api, scheme) {
			api.restore("look.theme");
			const id = `qiao-debug-${scheme}`;
			const before = theme.getTheme().preference;
			let off = () => {};
			try {
				off = theme.register({ id, colorScheme: scheme, tokens: {} });
			} catch {
				// 上一份（热重载前）没撤掉：接着用它
			}
			theme.setTheme(id);
			api.remember(`look.theme.${scheme}`, () => {
				if (theme.getTheme().preference === id) theme.setTheme(before);
				off();
			});
		}
		function lookActions(env, api, post) {
			const items = [];
			const theme = env.theme;
			if (theme) {
				items.push({ label: "明暗", desc: "只这一页（不改「设置 → 外观」里存的）", items: [
					toggleItem(api, "浅色", "look.theme.light", () => pageTheme(theme, api, "light")),
					toggleItem(api, "深色", "look.theme.dark", () => pageTheme(theme, api, "dark"))
				] });
			}
			const root = globalThis.document?.documentElement;
			const zoom = (value) => {
				api.restore("look.zoom");
				const before = root.style.zoom;
				root.style.zoom = value;
				api.remember("look.zoom", () => {
					root.style.zoom = before;
				});
			};
			items.push({ label: "界面大小", desc: "只缩放这一页（不改「设置 → 外观」里存的）", items: ["90%", "110%", "125%"].map((value) => ({ label: `${api.has("look.zoom") && root.style.zoom === value ? "✓ " : ""}${value}`, run: () => zoom(value) })) });
			const size = async (width) => {
				const done = await post({ op: "size", width });
				api.remember("look.size", () => void post({ op: "size", restore: true }).catch(() => {}));
				return done;
			};
			items.push({ label: "窗口宽度", items: [
				{ label: "窄（760，窄屏布局）", run: () => size(760) },
				{ label: "中（1024）", run: () => size(1024) },
				{ label: "宽（1440）", run: () => size(1440) },
				{ label: "放回原来的大小", run: () => api.restore("look.size") }
			] });
			return items;
		}
		/** 知识库网关的请求：/qiao-kb/ 下的（账号、用量、知识库）。 */
		const isKb = ({ url }) => url.pathname.startsWith("/qiao-kb/");
		function networkActions(env, api, net) {
			const offline = () => {
				net.rule("net.offline", isKb, async () => {
					throw new TypeError("Failed to fetch");
				});
				api.patch("net.offline.online", globalThis.navigator, "onLine", false);
				globalThis.dispatchEvent?.(new Event("offline"));
				api.remember("net.offline.event", () => setTimeout(() => globalThis.dispatchEvent?.(new Event("online")), 0));
				refreshViews(env);
			};
			return [
				toggleItem(api, "离线（知识库、账号读不到）", "net.offline", offline),
				toggleItem(api, "慢（每个请求先等 3 秒）", "net.slow", () => net.setDelay("net.slow", 3e3)),
				toggleItem(api, "知识库接口都出错（500）", "net.error", () => {
					net.rule("net.error", isKb, async () => jsonResponse({ error: { code: "internal", message: "调试菜单：模拟服务出错" } }, 500));
					refreshViews(env);
				})
			];
		}
		/** 平台的用量（/qiao-kb/v1/usage）改一份：status、积分用了多少。 */
		function usageWith(change) {
			return (usage) => {
				if (usage === null || typeof usage !== "object") return usage;
				const metric = usage.metrics?.ai_credits ?? {};
				const limit = typeof metric.limit === "number" && metric.limit > 0 ? metric.limit : 1e4;
				return change({ ...usage, metrics: { ...usage.metrics, ai_credits: { ...metric, limit, used: typeof metric.used === "number" ? metric.used : 0 } } }, limit);
			};
		}
		const isPath = (path) => ({ url }) => url.pathname === path;
		function accountActions(env, api, net) {
			const account = () => api.use("account");
			/** 换掉用量的回答，刷新各处；额度横幅按假的用量重算。 */
			const fakeUsage = (key, change, extra) => {
				for (const other of ["account.trial", "account.grace", "account.quota", "account.billing", "account.billingPlus", "account.billingMax"]) if (other !== key) api.restore(other);
				net.rule(key, isPath("/qiao-kb/v1/usage"), transformJson(usageWith(change)));
				extra?.();
				api.remember(`${key}.views`, () => setTimeout(() => {
					account()?.clearQuota?.();
					refreshViews(env);
				}, 0));
				refreshViews(env);
			};
			const days = (n) => new Date(Date.now() + n * 864e5).toISOString();
			return [
				toggleItem(api, "未登录", "account.signedOut", () => {
					api.patch("account.signedOut", globalThis, "__QIAO_ACCOUNT__", null);
					net.rule("account.signedOut.kb", isKb, async () => jsonResponse({ error: { code: "unauthorized", message: "调试菜单：模拟未登录" } }, 401));
					api.remember("account.signedOut.event", () => setTimeout(() => globalThis.dispatchEvent?.(new Event(ACCOUNT_CHANGED)), 0));
					globalThis.dispatchEvent?.(new Event(ACCOUNT_CHANGED));
					refreshViews(env);
				}, "侧栏账号、设置里的账号按没登录显示；不会真的退出"),
				toggleItem(api, "试用中（还剩 3 天）", "account.trial", () => fakeUsage("account.trial", (usage, limit) => ({ ...usage, status: "trialing", trial_ends_at: days(3), metrics: { ...usage.metrics, ai_credits: { ...usage.metrics.ai_credits, used: Math.round(limit * .3) } } }))),
				toggleItem(api, "额度用完", "account.quota", () => fakeUsage("account.quota", (usage, limit) => ({ ...usage, metrics: { ...usage.metrics, ai_credits: { ...usage.metrics.ai_credits, used: limit } } }), () => {
					net.rule("account.quota.chat", isPath("/qiao-kb/v1/client/can-chat"), async () => jsonResponse({ ok: false }));
					setTimeout(() => account()?.showQuota?.(), 50);
				}), "输入框上方的额度横幅、设置里的用量都按用完显示"),
				toggleItem(api, "到期（宽限期）", "account.grace", () => fakeUsage("account.grace", (usage) => ({ ...usage, status: "grace" }))),
				toggleItem(api, "模拟套餐付款（连续包月）", "account.billing", () => fakeUsage("account.billing", (usage) => ({ ...usage, plan: "free", status: "free" }), () => fakeBilling(net)), "账号按免费版显示，「升级」打开应用内付款面板；套餐、报价、二维码都是假的，出二维码后约 6 秒当作已付款"),
				toggleItem(api, "模拟 Max 连续包月中", "account.billingMax", () => fakeUsage("account.billingMax", (usage) => ({ ...usage, plan: "max", status: "active" }), () => fakeBilling(net, "maxAuto")), "最高档且自动续费：账号菜单不放付款按钮，设置 → 账号「管理订阅」（去网页控制台）"),
				toggleItem(api, "模拟 Plus 连续包月中升级", "account.billingPlus", () => fakeUsage("account.billingPlus", (usage) => ({ ...usage, plan: "plus", status: "active" }), () => fakeBilling(net, "plusAuto")), "Plus 连续包月还剩 20 天：设置 → 账号「调整订阅」打开付款面板，默认选 Pro；剩余时间折进 Pro、原价扣首月，开通后 Plus 的自动续费停掉")
			];
		}
		/**
		 * 应用内付款面板（dsh-qiao-account BillingDialog）的整套假接口：/qiao-kb/v1/client/billing*。免费版个人工作区，
		 * Plus / Pro 有连续包月（首月约 5 折），Max 没有；下单、二维码都是假的，轮询到第三次当作已付款。
		 */
		function fakeBilling(net, scenario = "free") {
			// scenario "plusAuto"：Plus 连续包月中（还剩 20 天、首月价已用过），演示升级到 Pro：剩余时间折进 Pro、原价扣首月。
			// scenario "maxAuto"：Max 连续包月中（最高档）：账号菜单不放付款按钮，设置里是「管理订阅」。
			const maxAuto = scenario === "maxAuto";
			const plusAuto = scenario === "plusAuto" || maxAuto;
			const current = maxAuto ? "max" : "plus";
			const prices = { plus: 3900, pro: 14900, max: 59900 };
			const first = plusAuto ? { plus: 3900, pro: 14900, max: 59900 } : { plus: 1990, pro: 7900, max: 29900 };
			const days = (n) => new Date(Date.now() + n * 864e5).toISOString();
			const LEFT_DAYS = 20;
			const orders = new Map();
			const plans = [{ code: "free", name: "Free", price_cents: null, purchasable: false }].concat(Object.entries(prices).map(([code, cents]) => ({ code, name: code[0].toUpperCase() + code.slice(1), price_cents: cents, purchasable: true })));
			const overview = {
				workspace_kind: "personal",
				plan: plusAuto ? current : "free",
				status: plusAuto ? "active" : "free",
				paid_until: plusAuto ? days(LEFT_DAYS) : null,
				pending_plan: null,
				pending_from: null,
				can_manage: true,
				online_payment: true,
				plans,
				autorenew: {
					contract: plusAuto ? { id: "ctr_dev", status: "active", plan: current, renew_price_cents: prices[current], next_charge_at: days(LEFT_DAYS - 1), signed_at: days(-10), last_charge_error: null } : null,
					plans: Object.entries(first).map(([plan, cents]) => ({ plan, first_cents: cents, renew_cents: prices[plan], first_offer: !plusAuto }))
				}
			};
			const months = (n) => new Date(Date.now() + n * 30 * 864e5).toISOString();
			const quoteOf = (body) => {
				const monthly = prices[body.plan];
				const auto = body.auto_renew === true && first[body.plan] !== void 0;
				const count = body.months === 12 ? 12 : 1;
				const amount = auto ? first[body.plan] : monthly * (count === 12 ? 10 : 1);
				const lines = [{ label: "原价", amount_cents: monthly * count }, ...monthly * count > amount ? [{ label: "优惠", amount_cents: amount - monthly * count }] : []];
				const paidMonths = count === 12 ? 12 : 1;
				// Plus 付费中：同档续买从原到期日往后延；升到更贵的档，剩余天数按月价折成新档天数，再接上新买的时长。
				let effect = { plan: body.plan, paid_until: months(paidMonths), pending_plan: null, pending_from: null, converted: null };
				const rank = { plus: 1, pro: 2, max: 3 };
				if (plusAuto && body.plan === current) effect = { ...effect, paid_until: days(LEFT_DAYS + paidMonths * 30) };
				else if (plusAuto && rank[body.plan] < rank[current]) effect = { ...effect, plan: current, paid_until: days(LEFT_DAYS + paidMonths * 30), pending_plan: body.plan, pending_from: days(LEFT_DAYS) };
				else if (plusAuto) {
					const convertedDays = Math.ceil(LEFT_DAYS * prices[current] / monthly);
					effect = { ...effect, paid_until: days(convertedDays + paidMonths * 30), converted: { from_plan: current, from_days: LEFT_DAYS, until: days(convertedDays) } };
				}
				return { type: plusAuto ? (body.plan === current ? "renew" : "change_plan") : "subscribe", plan: body.plan, months: count, amount_cents: amount, lines, coupon: null, autorenew: auto ? { first_cents: amount, renew_cents: monthly, first_offer: !plusAuto } : null, effect };
			};
			// 假二维码：一张有定位角的方格图（扫不出东西）。
			const qr = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 25 25" shape-rendering="crispEdges"><rect width="25" height="25" fill="#fff"/><path fill="#000" d="M1 1h7v7H1zM17 1h7v7h-7zM1 17h7v7H1z"/><path fill="#fff" d="M2 2h5v5H2zM18 2h5v5h-5zM2 18h5v5H2z"/><path fill="#000" d="M3 3h3v3H3zM19 3h3v3h-3zM3 19h3v3H3zM10 2h1v1h-1zM12 4h2v1h-2zM9 9h2v2H9zM13 10h3v1h-3zM10 13h1v4h-1zM15 15h4v1h-4zM12 19h2v3h-2zM19 12h3v2h-3zM21 18h2v4h-2z"/></svg>';
			const route = new RegExp("^/qiao-kb/v1/client/billing(?:/orders(?:/([^/]+)(/pay)?)?)?$");
			net.rule("account.billing.api", ({ url }) => route.test(url.pathname), async (req) => {
				const [, orderId, pay] = route.exec(req.url.pathname);
				if (req.method === "GET" && orderId === void 0) return jsonResponse(overview);
				if (req.method === "POST" && orderId === void 0) {
					const body = JSON.parse(req.body ?? "{}");
					const quote = quoteOf(body);
					if (body.dry_run === true) return jsonResponse({ quote, order: null });
					const id = `ord_dev_${orders.size + 1}`;
					orders.set(id, { polls: 0, quote });
					return jsonResponse({ quote, order: { id, status: "pending", auto_renew: quote.autorenew !== null } }, 201);
				}
				const order = orders.get(orderId);
				if (order === void 0) return jsonResponse({ error: { code: "not_found", message: "调试菜单：没有这笔订单" } }, 404);
				if (pay) return jsonResponse({ checkout: { payment_id: `pac_dev_${orderId}`, code_url: "weixin://dev", expires_at: new Date(Date.now() + 30 * 6e4).toISOString(), amount_cents: order.quote.amount_cents }, qr_svg: qr });
				order.polls += 1;
				return jsonResponse({ id: orderId, status: order.polls >= 3 ? "fulfilled" : "pending" });
			}, { writes: true });
		}
		function popupActions(env, api, net) {
			return [
				toggleItem(api, "有新版可以更新", "popup.update", () => {
					net.rule("popup.update", isPath("/qiao-account/v1/update"), transformJson((body) => ({ ...body && typeof body === "object" ? body : {}, version: "9.9.9" })));
					api.remember("popup.update.views", () => setTimeout(() => globalThis.dispatchEvent?.(new Event("focus")), 0));
					globalThis.dispatchEvent?.(new Event("focus"));
				}, "账号按钮上的「重启以更新」（不会真的下载、安装）")
			];
		}
		//#endregion

		//#region 每页的状态：读请求造出来的空 / 加载中 / 长列表 / 超长文字 / 出错
		/**
		 * 一页（或一块）的读请求换成某种状态：同一时间只有一种（换别的先放回上一种）；换好让页面重读（remount）。
		 * 「加载中」：请求一直不回，放回去时再照常去拿（页面接着画真的）。
		 * @param key - 这一块的 key（还原用），比如 page.kb。
		 * @param match - 哪些请求算这一块的（只看 GET）。
		 */
		function readStates({ api, net, key, scope, match, remount }) {
			const apply = (state, respond) => {
				api.restore(key);
				net.rule(`${key}.${state}`, match, respond);
				// 只属于这一页：离开这一页就放回去（假的读请求不跟到别的页）
				if (scope) api.bindPage(`${key}.${state}`, scope);
				remount();
			};
			const waiting = new Set();
			return [
				toggleItem(api, "加载中", `${key}.loading`, () => {
					apply("loading", (_req, pass) => new Promise((resolve, reject) => {
						waiting.add(() => pass().then(resolve, reject));
					}));
					api.remember(`${key}.loading.release`, () => {
						for (const release of [...waiting]) release();
						waiting.clear();
					});
				}),
				toggleItem(api, "空", `${key}.empty`, () => apply("empty", transformJson(emptyLists))),
				toggleItem(api, "长列表（×30）", `${key}.long`, () => apply("long", transformJson((body) => longLists(body, 30)))),
				toggleItem(api, "超长文字", `${key}.text`, () => apply("text", transformJson(longTexts))),
				toggleItem(api, "出错（500）", `${key}.error`, () => apply("error", async () => jsonResponse({ error: { code: "internal", message: "调试菜单：模拟服务出错" } }, 500)))
			];
		}
		/** 知识库的读请求（账号的用量、能不能聊不算：那是「全局 → 账号」的事）。 */
		const isKbData = ({ url }) => url.pathname.startsWith("/qiao-kb/v1/") && !/^\/qiao-kb\/v1\/(usage|client\/can-chat)$/.test(url.pathname);
		//#endregion

		//#region Agent 会话：调试剧本
		const DEBUG_PROVIDER = "qiao-debug";
		const DEBUG_MODEL = "script";
		/** qiao-devchat 的场景关键词（script.js 的 KEYWORDS），「全流程」是不带关键词的那条。 */
		const AGENT_SCRIPTS = [
			["全流程", "演示一遍全流程", "思考、依次调工具（会出批准卡、提问卡）、排版丰富的回答"],
			["并行", "并行", "一步里同时调几个工具"],
			["连续", "连续", "一步一个工具，连着调几次"],
			["出错", "出错", "出错卡，点「继续生成」正常结束"],
			["额度", "额度", "额度用完的出错卡"],
			["网络", "网络", "网络断开的出错卡"],
			["截断", "截断", "说到一半达到输出上限"],
			["长文", "长文", "一篇一千多字的长回答"],
			["帮助", "帮助", "剧本的用法"],
			["工作台", "工作台「调试片子」", "调 workbench_open，右栏打开剪辑工作台"]
		];
		const waitFor = async (read, ms, every = 100) => {
			const end = Date.now() + ms;
			for (;;) {
				const value = read();
				if (value) return value;
				if (Date.now() >= end) return null;
				await sleep(every);
			}
		};
		/**
		 * 开一个新会话（当前就是空白的新会话就用它），换成「调试剧本」，确认换上了再发 text。换不上就不发
		 * （绝不让关键词落到真模型上）。不在用户已有的会话里换模型：剧本的回合不进真会话的历史。
		 */
		async function runAgentScript(env, api, text, { wait = waitFor } = {}) {
			if (!env.models || !env.sessions || !env.uiWorkspace) throw new Error("会话服务还没好，等页面加载完再试");
			toAgent(env, api);
			env.layout.selectPanel(null);
			let id = currentSessionId();
			if (!sessionSummary(env, id)?.blank) {
				const before = id;
				env.uiWorkspace.startSession();
				id = await wait(() => {
					const next = currentSessionId();
					return next && next !== before && sessionSummary(env, next)?.blank ? next : null;
				}, 8e3);
				if (!id) throw new Error("没开出新会话，没发");
			}
			const directory = env.models.directoryFor(id);
			const result = await directory.select({ provider: DEBUG_PROVIDER, model: DEBUG_MODEL });
			if (!result?.ok) throw new Error(`换不到调试剧本（${result?.error?.message ?? "开发版才有"}），没发`);
			const on = await wait(() => directory.store.getSnapshot().current?.provider === DEBUG_PROVIDER, 3e3);
			if (!on) throw new Error("模型没换成调试剧本，没发");
			const binding = env.sessions.binding(id);
			if (!binding) throw new Error("找不到这个会话，没发");
			const sent = await binding.session.prompt([{ type: "text", text }], "queue");
			if (sent && sent.ok === false) throw new Error(sent.error?.message ?? "没发出去");
		}
		function agentScriptActions(env, api) {
			const fast = api.has("agent.fast");
			return [
				...AGENT_SCRIPTS.map(([label, text, desc]) => ({ label, desc, run: () => runAgentScript(env, api, fast ? `${text} 快速` : text) })),
				"-",
				toggleItem(api, "快速节奏（×4）", "agent.fast", () => api.remember("agent.fast", () => {}))
			];
		}
		//#endregion

		/** 本插件自己登记的那些（跳到…、全局几类）。 @returns 撤下的函数。 */
		function registerGlobals(api, env, net, post) {
			const offs = [
				api.register("jump", () => jumpActions(env, api), { order: -10 }),
				api.register("global.account", () => accountActions(env, api, net), { order: -10 }),
				api.register("global.network", () => networkActions(env, api, net), { order: -10 }),
				api.register("global.look", () => lookActions(env, api, post), { order: -10 }),
				api.register("global.popup", () => popupActions(env, api, net), { order: -10 }),
				// 每页：Agent 会话的调试剧本；知识库、设置里的账号和成员（读知识库的那几页）的各种状态
				api.register("agent", () => agentScriptActions(env, api), { label: "调试剧本（新开一个会话）" }),
				api.register("panel.qiao-kb", () => readStates({ api, net, key: "page.kb", scope: "panel.qiao-kb", match: isKbData, remount: () => remountPanel(env, "qiao-kb") }), { label: "知识库" }),
				api.register("settings.qiao-account", () => readStates({ api, net, key: "page.account", scope: "settings.qiao-account", match: isKbData, remount: () => refreshViews(env) }), { label: "设置 · 账号" }),
				api.register("settings.qiao-members", () => readStates({ api, net, key: "page.members", scope: "settings.qiao-members", match: isKbData, remount: () => refreshViews(env) }), { label: "设置 · 成员" })
			];
			return () => offs.forEach((off) => off());
		}
		//#endregion

		/**
		 * 离开一页时放回只属于那一页的假状态（__qiaoDebug.bindPage）。
		 * @returns 放回了几样。
		 */
		function leavePages(api, pageKey) {
			let count = 0;
			for (const [key, scope] of api.bound()) if (!matches(scope, pageKey) && api.restore(key)) count += 1;
			return count;
		}
		/** 记录器只在网页开着时跑（不开着就不扫页面、不跑每帧的循环、不攒记录）；网页关了 15 秒后停。 */
		const RECORD_LINGER_MS = 15e3;
		function createRecording({ page, start = startRecorder, now = () => Date.now() }) {
			let recorder = null;
			let lastFast = 0;
			return {
				fast(on) {
					if (on) {
						lastFast = now();
						recorder ??= start({ page });
					} else if (recorder && now() - lastFast > RECORD_LINGER_MS) {
						recorder.stop();
						recorder = null;
					}
				},
				get: () => recorder,
				stop() {
					recorder?.stop();
					recorder = null;
				}
			};
		}
		/** 一键调试剧本要的服务一起取：dsh 的 modelDirectories 用调用方这里的 sessions / remote / remote.session。 */
		const MODEL_INJECT = ["modelDirectories", "sessions", "remote", "remote.session"];
		const inject = ["slots", "layout", "locale"];
		function apply(ctx) {
			const api = globalThis.__qiaoDebug;
			// 发布版（或页面里没有登记处）：什么都不装。
			if (!api || typeof api.register !== "function") return;
			const env = { slots: ctx.slots, layout: ctx.layout, uiWorkspace: null, sessions: null, theme: null, models: null };
			const take = (names, pick) => ctx.inject(names, (scope) => {
				scope.effect(() => {
					const values = pick(scope);
					Object.assign(env, values);
					return () => {
						for (const [key, value] of Object.entries(values)) if (env[key] === value) env[key] = null;
					};
				}, `qiao-devmenu: ${names.join(", ")}`);
			});
			take(["uiWorkspace"], (scope) => ({ uiWorkspace: scope.uiWorkspace }));
			take(["theme"], (scope) => ({ theme: scope.theme }));
			take(["sessions"], (scope) => ({ sessions: scope.sessions }));
			take(MODEL_INJECT, (scope) => ({ models: scope.modelDirectories }));
			const net = createNet({ api, record: (event) => recording.get()?.push(event) });
			const post = createPost(net.real);
			const pageTitle = () => currentPage(env, api).title;
			const recording = createRecording({ page: pageTitle });
			const build = () => buildMenu(env, api);
			build.page = pageTitle;
			// 上一次（刷新、⌘R、热重载前）把窗口改窄了没放回：外壳记着原来的大小，这里放回去（没改过时外壳什么都不做）
			post({ op: "size", restore: true }).catch(() => {});
			ctx.effect(() => () => {
				// 热重载、停用：改过的都放回去，fetch 原样放回
				api.restoreAll();
				net.uninstall();
			}, "qiao-devmenu: restore");
			ctx.effect(() => {
				const noteBefore = api.note;
				api.note = (event) => recording.get()?.push(event);
				return () => {
					recording.stop();
					api.note = noteBefore;
				};
			}, "qiao-devmenu: recorder");
			ctx.effect(() => {
				// 只属于某一页的假状态：离开那一页就放回去（有这种假状态时才看）
				const timer = setInterval(() => {
					if (api.bound().length > 0) leavePages(api, currentPage(env, api).key);
				}, 500);
				return () => clearInterval(timer);
			}, "qiao-devmenu: page-bound fakes");
			ctx.effect(() => registerGlobals(api, env, net, post), "qiao-devmenu: global actions");
			ctx.effect(() => startRemote({ post, build, recorder: { take: () => recording.get()?.take() ?? [], putBack: (events) => recording.get()?.putBack(events), snap: (reason) => recording.get()?.snap(reason), push: (event) => recording.get()?.push(event) }, api, name: () => `Qiao 桌面 ${globalThis.innerWidth}×${globalThis.innerHeight}`, onFast: recording.fast }), "qiao-devmenu: remote");
		}
		exports.apply = apply;
		exports.inject = inject;
		/** 只给 scripts/devmenu/devmenu.test.mjs 用。 */
		exports.__test = { serializeMenu, findItem, toggleItem, currentPage, buildMenu, createNet, transformJson, emptyLists, longLists, longTexts, usageWith, startRemote, currentSessionId, settingsSections, panels, jumpActions, accountActions, networkActions, popupActions, lookActions, snapshot, LONG_TEXT, readStates, isKbData, runAgentScript, agentScriptActions, leavePages, createRecording, describe, pageTheme, MODEL_INJECT, startCapture };
		return module.exports;
	}
});
