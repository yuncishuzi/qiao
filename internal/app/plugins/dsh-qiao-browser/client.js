window.__ModuleLoader__.load({
	id: "dsh-qiao-browser",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		// Bot 的浏览器气泡窗（§27）挂到 body 上，不受 Bot 页里定位和裁剪的影响；没有 react-dom 时就地画。
		let reactDom = null;
		try {
			reactDom = require("react-dom");
		} catch {
			reactDom = null;
		}
		let primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		const ui = require("dsh-qiao-ui");
		const h = react.createElement;
		const { useEffect, useMemo, useRef, useState, useSyncExternalStore } = react;
		//#region 文案
		const NS = "qiaoBrowser";
		const DICTS = {
			zh: {
				"type.label": "浏览器",
				"guide.title": "浏览器",
				"guide.description": "在 Qiao 里打开网页",
				"ext.title": "内置浏览器",
				"ext.ready": "已就绪 · {count} 个 profile",
				"ext.unsupported": "已就绪 · 重启后登录会丢失（需 macOS 14）",
				"ext.intro": "agent 在 Qiao 右侧栏的浏览器标签里操作网页，你在对话旁边看着，随时点网页接管。网页任务默认用它，不用装任何东西。",
				"ext.summary": "每个 profile 有自己的登录状态，保存在这台电脑上；用虚拟键鼠操作，不抢你的鼠标键盘。发布、付款这类操作先请你确认，遇到验证码、风控提示会停下来请你接管。",
				"ext.open": "打开方式：在右侧栏点「+」选「浏览器」，或按 ⌘T。",
				close: "关闭",
				"shortcut.noSession": "请先打开一个会话",
				"address.placeholder": "输入网址或搜索",
				back: "后退",
				forward: "前进",
				reload: "刷新",
				stop: "停止",
				external: "在系统浏览器中打开",
				start: "输入网址或关键词开始浏览",
				"load.failed": "页面没有打开：{description}",
				"load.certProceed": "仍要访问",
				"load.certHint": "这个网站的证书有问题，网站可能不是它声称的那个。只在你确定可信时访问（本次运行内记住这个网站）。",
				"error.application": "这是 Qiao 自己的地址，不能在浏览器标签里打开。",
				"agent.badge": "AI 标签",
				"agent.active": "AI 操作中",
				"agent.takeover": "接管",
				"agent.handback": "交还给 Agent",
				"agent.remote": "{device} 正在操作",
				"agent.remoteWatch": "{device} 正在看这个网页",
				"agent.reclaim": "收回",
				"agent.remoteHint": "你在手机或另一台电脑上接管了这个浏览器。点「收回」在这台电脑上接着操作，那边就停下",
				"agent.hint": "这个标签给 agent 用；它操作时网页边缘会发光。按「接管」就能自己操作（比如登录、输验证码），好了再交还",
				"agent.ask": "AI 正在操作这个网页",
				"agent.askRemote": "{device} 正在操作这个网页",
				"agent.askKeep": "让 AI 继续",
				"profile.title": "浏览器 profile",
				"profile.hint": "每个 profile 有自己的登录状态",
				"profile.new": "新建 profile…",
				"profile.newPlaceholder": "名字，比如：工作号",
				"profile.rename": "改名",
				"profile.delete": "删除",
				"profile.deleteConfirm": "确认删除",
				"profile.deleteAsk": "删除「{name}」？",
				"profile.unsupported": "当前系统低于 macOS 14：浏览器的登录在 Qiao 重启后会丢失，也不能用多个 profile。",
				"side.label": "{name} 的浏览器",
				"side.open": "浏览器",
				"side.collapse": "收起浏览器",
				"side.close": "关闭浏览器",
				"side.hideShort": "收起",
				"side.closeShort": "关闭",
				"side.closeAsk": "关闭后网页不保留，{name} 要用时会重新打开",
				"side.resize": "拖动调整浏览器宽度",
				"side.busy": "正在使用",
				"side.members": "看哪个成员的浏览器",
				"side.memberEmpty": "{name} 还没打开网页",
				"side.start": "{name} 打开的网页会显示在这里"
			},
			en: {
				"type.label": "Browser",
				"guide.title": "Browser",
				"guide.description": "Open web pages inside Qiao",
				"ext.title": "Built-in browser",
				"ext.ready": "Ready · {count} profiles",
				"ext.unsupported": "Ready · sign-ins are lost on restart (needs macOS 14)",
				"ext.intro": "The agent works on web pages in a Browser tab in Qiao's right sidebar, next to the chat, and you can take over by clicking the page. Web tasks use it by default; nothing to install.",
				"ext.summary": "Each profile keeps its own sign-ins on this computer, and a virtual mouse and keyboard leave yours free. Publishing or paying asks you first, and it stops at CAPTCHAs and risk checks for you to take over.",
				"ext.open": "To open one: click + in the right sidebar and pick Browser, or press ⌘T.",
				close: "Close",
				"shortcut.noSession": "Open a session first",
				"address.placeholder": "Enter an address or search",
				back: "Back",
				forward: "Forward",
				reload: "Reload",
				stop: "Stop",
				external: "Open in system browser",
				start: "Enter an address or keywords to start browsing",
				"load.failed": "The page did not open: {description}",
				"load.certProceed": "Visit anyway",
				"load.certHint": "This site's certificate has a problem; it may not be the site it claims to be. Only go on if you trust it (remembered until Qiao quits).",
				"error.application": "This is Qiao's own address; it cannot open in a Browser tab.",
				"agent.badge": "AI tab",
				"agent.active": "AI at work",
				"agent.takeover": "Take over",
				"agent.handback": "Hand back",
				"agent.remote": "{device} has it",
				"agent.remoteWatch": "{device} is viewing this page",
				"agent.reclaim": "Take back",
				"agent.remoteHint": "You took this browser over from your phone or another computer. Take back to carry on here; the other device stops",
				"agent.hint": "The agent uses this tab; while it works the page edge glows. Take over to act yourself (sign in, solve a CAPTCHA), then hand it back",
				"agent.ask": "The AI is working on this page",
				"agent.askRemote": "{device} is working on this page",
				"agent.askKeep": "Let the AI go on",
				"profile.title": "Browser profiles",
				"profile.hint": "Each profile keeps its own sign-ins",
				"profile.new": "New profile…",
				"profile.newPlaceholder": "Name, e.g. Work",
				"profile.rename": "Rename",
				"profile.delete": "Delete",
				"profile.deleteConfirm": "Delete",
				"profile.deleteAsk": "Delete \u201c{name}\u201d?",
				"profile.unsupported": "On macOS before 14, Browser sign-ins are lost when Qiao restarts, and there is one profile only.",
				"side.label": "{name}'s browser",
				"side.open": "Browser",
				"side.collapse": "Hide the browser",
				"side.close": "Close the browser",
				"side.hideShort": "Hide",
				"side.closeShort": "Close",
				"side.closeAsk": "Closing drops the page; {name} opens a new one when needed",
				"side.resize": "Drag to resize the browser",
				"side.busy": "Using the browser",
				"side.members": "Whose browser to show",
				"side.memberEmpty": "{name} has no page open yet",
				"side.start": "Pages {name} opens show up here"
			}
		};
		//#endregion
		//#region 和宿主的通道
		/**
		 * 页面区域是宿主（Qiao 的 Go 外壳，browser_darwin.go）放在视口上方的原生 WKWebView：这里只画工具栏和一块空的视口，
		 * 把视口的位置报给宿主（"qiao:browser:" + JSON），宿主把页面状态经 window.__qiaoBrowserEmit 报回来。
		 * 原生视图不受 X-Frame-Options 限制，登录状态和系统 Safari 一样走 WebKit 的默认存储。
		 */
		const PREFIX = "qiao:browser:";
		/**
		 * Windows：宿主是 browser_windows.go 放的 WebView2。请求经 WebView2 注入页面的 chrome.webview.postMessage 发给宿主
		 * （Wails 的 RawMessageHandler），状态由宿主经 Wails 的 ExecJS 回调 window.__qiaoBrowserEmit。ExecJS 要等页面报过
		 * "wails:runtime:ready" 才执行，harness 页没有 Wails 运行时，所以由这里报。show 带上 devicePixelRatio：宿主按物理像素摆放视图。
		 */
		const WINDOWS = typeof navigator !== "undefined" && /^Win/.test(navigator.platform ?? "") && typeof window.chrome?.webview?.postMessage === "function";
		function postWindows(request) {
			const message = request.op === "show" ? { ...request, dpr: window.devicePixelRatio } : request;
			try {
				window.chrome.webview.postMessage(PREFIX + JSON.stringify(message));
			} catch {}
		}
		function windowsRuntimeReady() {
			try {
				window.chrome.webview.postMessage("wails:runtime:ready");
			} catch {}
		}
		function post(request) {
			if (WINDOWS) {
				postWindows(request);
				return;
			}
			try {
				window.webkit.messageHandlers.external.postMessage(PREFIX + JSON.stringify(request));
			} catch {}
		}
		/** 目前只有 macOS 的宿主实现了原生视图；Linux 的 WebKitGTK 也有 webkit.messageHandlers，所以要看平台。 */
		function nativeAvailable() {
			if (WINDOWS) return true;
			return /Mac/.test(navigator.platform) && typeof window.webkit?.messageHandlers?.external?.postMessage === "function";
		}
		/** 标签 id → 宿主报来的状态。 */
		const states = new Map();
		/** 宿主报来的状态每变一次加一（给一次看好几个页面的组件订阅）。 */
		let stateRevision = 0;
		const listeners = new Set();
		/** 标签 id → 打开新标签（页面里 target=_blank / window.open）。 */
		const openers = new Map();
		/** 标签 id → 收截图（`freeze` 的回应）。 */
		const snapshotters = new Map();
		/** 标签 id → 原生视图已经按位置显示出来（Windows 宿主在 show 之后发的 `placed` 回执）。 */
		const placers = new Map();
		/** 标签 id → 原生视图没了（宿主问状态回 no-view）时让标签体重新显示、建回视图（宿主的 revive）。 */
		const revivers = new Map();
		/** 标签 id → 最后的地址：标签体重新挂载时接着用。 */
		const lastUrls = new Map();
		/** 标签 id → 它的 profile（重新挂载时接着用）。 */
		const lastProfiles = new Map();
		/** 宿主推来的 profile 列表（browser_profiles.go）：{ profiles: [{ id, name }], default, supported, error }。 */
		let profileList = { profiles: [], default: "", supported: true, error: "" };
		const profileListeners = new Set();
		function receiveProfiles(list) {
			if (list === null || typeof list !== "object" || !Array.isArray(list.profiles)) return;
			profileList = {
				profiles: list.profiles.filter((p) => typeof p?.id === "string" && typeof p?.name === "string"),
				default: typeof list.default === "string" ? list.default : "",
				supported: list.supported !== false,
				error: typeof list.error === "string" ? list.error : ""
			};
			for (const listener of profileListeners) listener();
		}
		function useProfiles() {
			return useSyncExternalStore((listener) => {
				profileListeners.add(listener);
				return () => profileListeners.delete(listener);
			}, () => profileList);
		}
		function profileName(list, id) {
			return list.profiles.find((p) => p.id === id)?.name ?? list.profiles.find((p) => p.id === list.default)?.name ?? "";
		}
		/** 会话 id → 这个会话里 agent 用的标签 id（browser_* 工具，宿主 browser_agent.go）。 */
		const agentTabs = new Map();
		/** 已经回答过的宿主请求号：标签重新挂载时不再拿旧请求号回答。 */
		const answered = new Set();
		/**
		 * Bot 页右栏（Bot 模式）。dsh 只在没有面板时显示右侧栏，Bot 页本身是个面板，所以 Bot 的浏览器放在 Bot 页自己的右栏里：
		 * dsh-qiao-bot 在聊天右边留了 `qiao.bot.side`（右栏），顶栏留了 `qiao.bot.head.tool`（开关），props 的 session 是这个 Bot
		 * 的浏览器页面键（"bot:<botId>"，不是会话 id）：一个 Bot 的私聊（每一段）和它在群里的座位共用一个页面，宿主的
		 * 工具调用也按这个键来（browserhub）。右栏里是同一个 BrowserBody，标签 id 一个键一个（sideTabId），收起再打开还是
		 * 同一个原生视图；Bot 在后台开着的页面（bg-…）在 bind 时由宿主交给它。下面「会话」在 Bot 右栏里都指这个键。
		 */
		const sideTabId = (session) => "bot-" + session.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 100);
		/**
		 * 侧栏浏览器标签的原生视图 id。dsh 的标签 id 只在会话内唯一（每个会话都从 tab1 数起），宿主按 id 认原生视图，
		 * 直接用标签 id 会让不同会话的同号标签共用一个 WKWebView。所以前面带上会话：s.<会话>.<标签 id>。
		 * 没有会话（Bot 右栏，id 本来就按会话起）时原样返回。
		 */
		const viewId = (session, tabId) => typeof session === "string" && session !== "" ? "s." + session.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) + "." + tabId : tabId;
		/** 原生视图 id → dsh 的标签 id（viewId 的反过来）。 */
		const tabIdOf = (view) => view.startsWith("s.") ? view.slice(view.lastIndexOf(".") + 1) : view;
		/** 宿主给没人看着的会话开的后台页面的 id（browser_agent.go 的 backgroundPrefix + safeName）。 */
		const backgroundId = (session) => "bg-" + session.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
		/**
		 * 会话 id → 右栏：open 开着没有；ask 是宿主等着回答的打开请求 { req, url, profile }（右栏打开后标签体拿它 bind）；
		 * dismissed 是用户自己收起了（后台页面在忙时不再自动打开；agent 下次打开网页照样弹出）。
		 */
		const CLOSED_SIDE = Object.freeze({ open: false, ask: null, dismissed: false, at: 0 });
		const sides = new Map();
		const sideListeners = new Set();
		/**
		 * 会话 id → 显示着它的 Bot 页右栏的元素。只算看得见的：Bot 页切走后可能还挂着（藏起来），那时不算在屏幕上。
		 */
		const sideClaims = new Map();
		/** 标签 id → 让还没开始的右栏标签按宿主的请求开始（标签体挂着才有）。 */
		const starters = new Map();
		/** 会话 id → 右栏标签的 signal：agent 关掉页面（browser_tab_close）时 abort，跟侧栏标签被关一样。 */
		const sideSignals = new Map();
		function sideOf(session) {
			return sides.get(session) ?? CLOSED_SIDE;
		}
		/** 变化计数：右栏状态每变一次加一（给一次看好几个会话的组件订阅）；打开的先后用 at 记。 */
		let sideRevision = 0;
		let sideClock = 0;
		function setSide(session, patch) {
			const next = { ...sideOf(session), ...patch };
			if (patch.open === true) next.at = ++sideClock;
			sides.set(session, next);
			sideRevision += 1;
			for (const listener of sideListeners) listener();
		}
		function subscribeSides(listener) {
			sideListeners.add(listener);
			return () => sideListeners.delete(listener);
		}
		function useSide(session) {
			return useSyncExternalStore(subscribeSides, () => sideOf(session));
		}
		function sideSignal(session) {
			let controller = sideSignals.get(session);
			if (controller === void 0 || controller.signal.aborted) {
				controller = new AbortController();
				sideSignals.set(session, controller);
			}
			return controller.signal;
		}
		function claimSide(session, element) {
			let set = sideClaims.get(session);
			if (set === void 0) sideClaims.set(session, set = new Set());
			set.add(element);
			return () => {
				set.delete(element);
				if (set.size === 0 && sideClaims.get(session) === set) sideClaims.delete(session);
			};
		}
		const onScreen = (element) => element?.isConnected === true && element.getClientRects().length > 0;
		const claimed = (session) => [...sideClaims.get(session) ?? []].some(onScreen);
		/** 有没有 Bot 页在屏幕上（用户在 Bot 模式里）。 */
		const anyClaim = () => [...sideClaims.values()].some((set) => [...set].some(onScreen));
		/**
		 * 宿主要给 Bot 的会话开浏览器，这个 Bot 的聊天正好在屏幕上：打开右栏。右栏开着、标签体挂着，就交给标签体
		 * （已经有页面就马上回 bind，导航由宿主发；还是空白起始页就带着网址开始）；没开就打开，标签体挂载后拿 ask 回答。
		 */
		function revealSide(session, ask) {
			const start = starters.get(sideTabId(session));
			if (sideOf(session).open && start !== void 0) {
				start(ask);
				return;
			}
			setSide(session, { open: true, ask, dismissed: false });
		}
		/**
		 * 浏览器交接：打开这个会话的 Bot 右栏，等它的标签有了状态（后台页面要先交给标签）再接管，最多等 5 秒。
		 */
		function handOff(session) {
			if (typeof session !== "string" || session === "") return;
			setSide(session, { open: true, ask: null, dismissed: false });
			const id = sideTabId(session);
			const until = Date.now() + 5000;
			const take = () => {
				const state = states.get(id);
				if (state !== void 0) {
					if (!state.takenOver) post({ op: "takeover", id });
					return;
				}
				if (Date.now() < until) setTimeout(take, 150);
			};
			take();
		}
		/** 标签 id → 让 Bot 右栏的标签体打开一个网址（跟在地址栏里输入一样）；标签体还没挂上时先记在 pendingLoads。 */
		const loaders = new Map();
		const pendingLoads = new Map();
		/**
		 * 用户在 Bot 聊天里点了网页链接、设置是「应用内侧边栏」（dsh-qiao-bot 发 qiao:browser:open）：在屏幕上这个 Bot 页的
		 * 右栏里打开（顶栏要有浏览器按钮，气泡窗挂在它下面），跟用户在地址栏里输入一样。群聊开在正显示着的成员那里，没开就是第一个成员。Bot 正在用浏览器（agent
		 * 在操作，没被接管）的不抢它的页面；没有 Bot 页在屏幕上、都在忙或网址不能开：返回 false，由调用方用系统浏览器打开。
		 */
		function openInBotSide(url, options = {}) {
			if (typeof url !== "string" || !/^https?:\/\//i.test(url.trim())) return false;
			const resolved = resolveInput(url);
			if (resolved === null || typeof resolved.url !== "string") return false;
			const free = [...sideClaims.keys()].filter((session) => claimed(session) && onScreen(anchors.get(session)) && !memberBusy(session));
			if (free.length === 0) return false;
			let session = free[0];
			for (const s of free) if (sideOf(s).open && (!sideOf(session).open || sideOf(s).at > sideOf(session).at)) session = s;
			const id = sideTabId(session);
			const want = typeof options.profile === "string" ? options.profile.trim().slice(0, 40) : "";
			// 要的 profile 没有又不让新建（被删了）：不开，让调用方报错，不悄悄用别的号。
			if (want !== "" && profileList.supported && options.create !== true && profileIdOf(want) === null) return false;
			if (want !== "" && profileList.supported) {
				// 指定了 profile（工作台的账号登录，用户自己在右栏里登）：用这个 profile 打开。
				void openWithProfile(session, id, resolved.url, want, options.create === true);
				return true;
			}
			const load = loaders.get(id);
			if (sideOf(session).open && load !== void 0) load(resolved.url);
			else pendingLoads.set(id, resolved.url);
			setSide(session, { open: true, ask: null, dismissed: false });
			return true;
		}
		/** 等到 check() 回真值（最多 ms 毫秒）：回那个值，超时回 null。 */
		function waitFor(check, ms) {
			return new Promise((done) => {
				const until = Date.now() + ms;
				const tick = () => {
					const value = check();
					if (value) done(value);
					else if (Date.now() > until) done(null);
					else setTimeout(tick, 100);
				};
				tick();
			});
		}
		const profileIdOf = (name) => profileList.profiles.find((p) => p.name === name)?.id ?? null;
		/**
		 * 用名字叫 name 的 profile 在 Bot 右栏打开 url。没有这个 profile 且 create：新建（不带标签 id：只建、不改默认 profile，
		 * 不然以后 Bot 开别的网页也用这个号），等列表回来再切。标签还没有原生视图时把 profile 记在 lastProfiles，视图一建出来就是它；
		 * 已经有视图就先切 profile 再加载（和宿主 agent 打开网页的顺序一样：profileswitch 然后 load）。
		 */
		async function openWithProfile(session, id, url, name, create) {
			let pid = profileIdOf(name);
			if (pid === null && create) {
				post({ op: "profilecreate", name });
				pid = await waitFor(() => profileIdOf(name), 5e3);
			}
			if (pid === null) return;
			if (!states.has(id)) {
				lastProfiles.set(id, pid);
				const load = loaders.get(id);
				if (sideOf(session).open && load !== void 0) load(url);
				else pendingLoads.set(id, url);
				setSide(session, { open: true, ask: null, dismissed: false });
				// 标签体早就挂着（profile 在它挂上时就定了）：视图建出来以后不是这个 profile 就切过去重开。
				const state = await waitFor(() => states.get(id), 8e3);
				if (state !== null && state.profile !== pid) {
					post({ op: "profileswitch", id, profile: pid });
					post({ op: "load", id, url });
				}
				return;
			}
			setSide(session, { open: true, ask: null, dismissed: false });
			if (states.get(id)?.profile !== pid) post({ op: "profileswitch", id, profile: pid });
			post({ op: "load", id, url });
		}
		/** 交接卡答完：用户还接管着就交还给 agent，浏览器收起。 */
		function handBack(session) {
			if (typeof session !== "string" || session === "") return;
			const id = sideTabId(session);
			if (states.get(id)?.takenOver) post({ op: "handback", id });
			hideSide(session);
		}
		/**
		 * 交还后 Bot 的浏览器收起（2026-11-15 用户）：用户的事办完了，接着是 Bot 在后台操作，不用一直开着挡住聊天；
		 * 想看再点顶栏的地球。和点关闭一样。
		 */
		function hideSide(session) {
			if (sideOf(session).open) setSide(session, { open: false, ask: null, dismissed: true });
		}
		/** agent 关掉了 Bot 右栏里的页面：标签体在就按关标签处理（销毁原生视图、清掉状态），右栏收起。 */
		function closeSide(session) {
			const id = sideTabId(session);
			sideSignals.get(session)?.abort();
			sideSignals.delete(session);
			if (agentTabs.get(session) === id) agentTabs.delete(session);
			states.delete(id);
			lastUrls.delete(id);
			setSide(session, { open: false, ask: null });
		}
		/**
		 * 用户在气泡窗上点「关闭浏览器」：网页真的关掉，不是收起。右栏里的页面和宿主给它开的后台页面都关（宿主关不存在的
		 * 页面什么也不做），宿主忘掉这个会话的页面，Bot 下次要用浏览器时重新打开一个。宿主正等着右栏回答的打开请求回 closed。
		 */
		function userCloseSide(session) {
			if (typeof session !== "string" || session === "") return;
			const ask = sideOf(session).ask;
			if (ask !== null && !answered.has(ask.req)) {
				answered.add(ask.req);
				post({ op: "bindfail", req: ask.req, reason: "closed" });
			}
			for (const id of [sideTabId(session), backgroundId(session)]) {
				post({ op: "close", id });
				states.delete(id);
				lastUrls.delete(id);
			}
			closeSide(session);
			setSide(session, { dismissed: true });
		}
		/**
		 * 宿主要给某个会话的 agent 开（或亮出）浏览器标签：window.__qiaoBrowserAgentOpen({ req, session, url })。
		 * 已有标签就展开右侧栏、切到它并马上回 bind（fresh: false，导航由宿主发）；没有就在那个会话里新开一个，
		 * 标签体挂载后回 bind（fresh: true，标签自己加载 url）。会话不在屏幕上时开出来的标签不会挂载：等几秒还是不行就回
		 * bindfail（用户看着别的会话：other-session；右侧栏还没给这个会话准备好：not-ready）。
		 */
		function agentOpener(sidebar, wait = 4000) {
			return (request) => {
				const req = request?.req;
				const session = request?.session;
				const url = typeof request?.url === "string" ? request.url : "";
				const profile = typeof request?.profile === "string" ? request.profile : "";
				if (typeof req !== "number" || typeof session !== "string") return;
				const started = Date.now();
				// Right after Qiao starts (or the page reloads) the session's sidebar
				// may not be set up yet when an agent that kept running asks; give it
				// a few seconds before saying no.
				const attempt = () => {
					// Bot mode: the Bot works off screen (a background page at the column's
					// size, §27); the column does not pop open. Already open on this Bot,
					// the column's tab takes the request.
					if (claimed(session)) {
						if (sideOf(session).open) revealSide(session, { req, url, profile });
						else post({ op: "bindfail", req, reason: "other-session" });
						return;
					}
					// Bot mode with another Bot (or a room) on screen: dsh's sidebar
					// is hidden behind the Bot page, so do not wait for it.
					if (anyClaim()) {
						post({ op: "bindfail", req, reason: "other-session" });
						return;
					}
					const actions = sidebar.actionsFor?.(session);
					const shown = sidebar.mounted?.getSnapshot?.();
					const elsewhere = shown !== void 0 && shown !== session;
					if (typeof sidebar.openTabIn !== "function" || actions === void 0 || elsewhere) {
						if (Date.now() - started < wait) {
							setTimeout(attempt, 200);
							return;
						}
						post({ op: "bindfail", req, reason: elsewhere ? "other-session" : "not-ready" });
						return;
					}
					const existing = agentTabs.get(session);
					const tabs = sidebar.tabsIn?.(session) ?? [];
					actions.setExpanded?.(session, true);
					if (existing !== void 0 && tabs.some((tab) => tab.id === tabIdOf(existing))) {
						actions.focusTab?.(session, tabIdOf(existing));
						answered.add(req);
						post({ op: "bind", req, id: existing, session, fresh: false });
						return;
					}
					sidebar.openTabIn(session, "browser", { params: { url, agent: session, req, profile } });
				};
				attempt();
			};
		}
		/** 宿主：这个标签的原生视图没了，让它重新显示（window.__qiaoBrowserRevive({ view, url, profile })）。不在屏幕上的标签什么也不做。 */
		function reviveView(ask) {
			if (typeof ask?.view !== "string") return;
			revivers.get(ask.view)?.(ask);
		}
		/**
		 * 宿主要关掉某个会话的 agent 标签：window.__qiaoBrowserAgentClose({ session, view })。
		 * 按标签自己关（sidebar.closeIn），跟用户点关闭一样：标签随之消失、它的原生视图销毁、状态清掉。
		 * 会话不在屏幕上（后台页面）时这里什么也不做，宿主会自己销毁那个视图。
		 */
		function agentCloser(sidebar) {
			return (request) => {
				const session = request?.session;
				const view = request?.view;
				if (typeof session !== "string" || typeof view !== "string") return;
				if (view === sideTabId(session)) {
					closeSide(session);
					return;
				}
				if (agentTabs.get(session) !== view) return;
				sidebar.closeIn?.(session, tabIdOf(view));
			};
		}
		function receive(event) {
			if (event === null || typeof event !== "object" || typeof event.id !== "string") return;
			if (typeof event.open === "string") openers.get(event.id)?.(event.open);
			if (typeof event.snapshot === "string") snapshotters.get(event.id)?.(event.snapshot);
			if (event.placed === true) placers.get(event.id)?.();
			const prev = states.get(event.id);
			const loading = event.loading === true;
			const error = event.error ?? (loading ? void 0 : prev?.error);
			const next = {
				url: typeof event.url === "string" ? event.url : "",
				title: typeof event.title === "string" ? event.title : "",
				loading,
				canGoBack: event.canGoBack === true,
				canGoForward: event.canGoForward === true,
				agentActive: event.agentActive === true,
				takenOver: event.takenOver === true,
				// 手机或另一台电脑远程接管着（Bot 设计稿 §27）：那台设备的名字。
				remote: typeof event.remote === "string" ? event.remote : "",
				// 手机（或另一台电脑）打开着，网页按它的尺寸排、挪出了这里（用户 12-11）：那台设备的名字，这块写它在看 / 在操作。
				remoteAway: typeof event.remoteAway === "string" ? event.remoteAway : event.remoteAway === true ? "?" : "",
				// 挪走前的最后一帧（用户 12-11「用最后一帧模糊浏览器页面，然后静止」）：挪回来了就不要了。
				awayPicture: typeof event.awayPicture === "string" ? event.awayPicture : event.remoteAway ? prev?.awayPicture ?? "" : "",
				profile: typeof event.profile === "string" ? event.profile : "",
				// 用户在 agent 操作着的网页上点了一下或按了键：宿主没让它进网页，请页面问一句要不要接管（TakeoverAsk）。
				askAt: event.askTakeover === true ? Date.now() : prev?.askAt ?? 0,
				error
			};
			if (next.url !== "") lastUrls.set(event.id, next.url);
			if (next.profile !== "") lastProfiles.set(event.id, next.profile);
			states.set(event.id, next);
			stateRevision += 1;
			for (const listener of listeners) listener();
		}
		function subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		}
		function useBrowserState(id) {
			return useSyncExternalStore(subscribe, () => states.get(id));
		}
		//#endregion
		//#region 地址栏
		/**
		 * 地址栏的输入：像网址的（带协议、带点、localhost）按网址打开，没写协议补 https://；其余当关键词用必应搜索。
		 * @returns `{ url }` 或 `{ error }`。
		 */
		function resolveInput(input) {
			const text = input.trim();
			if (text === "") return null;
			const hasScheme = /^[A-Za-z][A-Za-z\d+.-]*:\/\//.test(text);
			const looksLikeHost = !/\s/.test(text) && (/^[^/?#]+\.[^/?#]+/.test(text) || /^localhost(?::\d+)?(?:[/?#]|$)/i.test(text));
			if (!hasScheme && !looksLikeHost) return { url: "https://www.bing.com/search?q=" + encodeURIComponent(text) };
			// 本机开发服务器多半没有 https。
			const local = /^(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#]|$)/i.test(text);
			let url;
			try {
				url = new URL(hasScheme ? text : (local ? "http://" : "https://") + text);
			} catch {
				return { url: "https://www.bing.com/search?q=" + encodeURIComponent(text) };
			}
			if (url.protocol !== "http:" && url.protocol !== "https:") return { url: "https://www.bing.com/search?q=" + encodeURIComponent(text) };
			if (url.origin === window.location.origin) return { error: "error.application" };
			url.username = "";
			url.password = "";
			return { url: url.href };
		}
		//#endregion
		//#region 视口跟随
		/**
		 * 原生网页压在页面上面，页面的弹层（对话框、菜单、下拉、提示）画不到它上面。网页不藏，也不换截图：
		 * 弹层压到视口的那几块，宿主把原生网页挖掉（holes），露出底下页面画的弹层；对话框的遮罩铺满整窗时，
		 * 宿主在网页上盖一层同色半透明（dim），也挖掉同样的几块。网页一直是真的，开关弹层不空白、不闪。
		 */
		// .qbr-ask：接管提醒（TakeoverAsk）不是对话框（role="status"，不挡 ⌘K 之类找对话框的），但压在网页上也要挖掉。
		const OVERLAYS = "[role=\"dialog\"],[role=\"alertdialog\"],[role=\"menu\"],[role=\"listbox\"],[role=\"tooltip\"],.qbr-ask";
		const MODALS = "[role=\"dialog\"],[role=\"alertdialog\"]";
		/** 宿主最多挖这么多块；再多的弹层很少见，多出来的不管。 */
		const MAX_HOLES = 16;
		/**
		 * 挖空的序号，整页递增（标签体重新挂载也接着数）：宿主丢掉比手上旧的，Wails 一条消息一个 goroutine，可能乱序到。
		 */
		let clipCounter = 0;
		/** 拖 dsh 的面板（标签拖放）时原生视图会挡住落点：只有这时还换成截图藏起来。 */
		function covered() {
			return document.querySelector("[data-dockkit-pointer]") !== null;
		}
		/**
		 * 压到视口的弹层：[[x, y, w, h, 圆角], …]，页面 CSS 像素（和 show 的坐标一样），按左上角取整。
		 * 包含视口的（视口本身在弹层里）不算；被别的块整个包住的去掉（宿主按奇偶规则挖，叠在一起的会填回来）。
		 * @param rect - 视口的位置。
		 * @param viewport - 视口元素。
		 */
		function holesOver(rect, viewport) {
			const found = [];
			for (const el of document.querySelectorAll(OVERLAYS)) {
				if (el.contains(viewport)) continue;
				const r = el.getBoundingClientRect();
				if (r.width < 1 || r.height < 1) continue;
				if (!(r.right > rect.left && r.left < rect.right && r.bottom > rect.top && r.top < rect.bottom)) continue;
				const style = getComputedStyle(el);
				if (style.visibility === "hidden" || style.display === "none") continue;
				const left = Math.floor(r.left);
				const top = Math.floor(r.top);
				const radius = Math.round(Number.parseFloat(style.borderTopLeftRadius) || 0);
				found.push([left, top, Math.ceil(r.right) - left, Math.ceil(r.bottom) - top, radius]);
			}
			const inside = (a, b) => a[0] >= b[0] && a[1] >= b[1] && a[0] + a[2] <= b[0] + b[2] && a[1] + a[3] <= b[1] + b[3];
			return found.filter((a, i) => !found.some((b, j) => j !== i && inside(a, b) && (!inside(b, a) || j < i))).slice(0, MAX_HOLES);
		}
		/** 有对话框时，盖住整个视口的遮罩颜色（见 maskOver）；没有对话框不用算。 */
		function dimOver(rect, viewport) {
			return document.querySelector(MODALS) === null ? null : maskOver(rect, viewport);
		}
		/** CSS 颜色 → [r, g, b, a]；读不出来是 null。 */
		function parseColor(text) {
			const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+)(%?))?\s*\)$/.exec(text ?? "");
			if (m === null) return null;
			const a = m[4] === void 0 ? 1 : Number(m[4]) / (m[5] === "%" ? 100 : 1);
			return [Number(m[1]), Number(m[2]), Number(m[3]), a];
		}
		/**
		 * 盖住整个视口的弹层遮罩叠起来的颜色 [r, g, b, a]（0–255，透明度 0–1），没有遮罩（菜单、拖动）是 null。
		 * 截图要等宿主一个来回，这段时间原生网页还压在遮罩上面、不跟着变暗，看起来就是遮罩在网页那块闪白一下；
		 * freeze 带上这个颜色，宿主当场在网页上盖一层同色的。遮罩在淡入时按淡入完的颜色算。
		 * @param rect - 视口的位置。
		 * @param viewport - 视口元素：它和它的祖先不算遮罩。
		 */
		function maskOver(rect, viewport) {
			const inset = 2;
			const points = [[rect.left + rect.width / 2, rect.top + rect.height / 2], [rect.left + inset, rect.top + inset], [rect.right - inset, rect.top + inset], [rect.left + inset, rect.bottom - inset], [rect.right - inset, rect.bottom - inset]];
			const layers = [];
			for (const [x, y] of points) for (const el of document.elementsFromPoint(x, y)) if (!layers.includes(el)) layers.push(el);
			// elementsFromPoint 自上而下；整个盖住视口的才算遮罩，从下往上叠。
			const covering = layers.filter((el) => {
				if (el.contains(viewport)) return false;
				const r = el.getBoundingClientRect();
				return r.left <= rect.left + 1 && r.top <= rect.top + 1 && r.right >= rect.right - 1 && r.bottom >= rect.bottom - 1;
			}).reverse();
			let out = null;
			for (const el of covering) for (const pseudo of [null, "::before", "::after"]) {
				const style = getComputedStyle(el, pseudo);
				if (pseudo !== null && (style.content === "none" || style.content === "normal")) continue;
				if (style.display === "none" || style.visibility === "hidden") continue;
				const color = parseColor(style.backgroundColor);
				if (color === null || color[3] <= 0) continue;
				// 正在淡入（动画或过渡改透明度）：按淡入完、不透明时算。
				const fading = style.animationName !== "none" || /opacity|all/.test(style.transitionProperty) && Number.parseFloat(style.transitionDuration) > 0;
				const alpha = color[3] * (fading ? 1 : Number(style.opacity));
				// 不透明的东西盖住整个视口：不是遮罩，不盖（网页照旧等截图）。
				if (alpha >= 0.99) return null;
				if (out === null) {
					out = [color[0], color[1], color[2], alpha];
					continue;
				}
				const a = alpha + out[3] * (1 - alpha);
				out = [0, 1, 2].map((i) => (color[i] * alpha + out[i] * out[3] * (1 - alpha)) / a).concat(a);
			}
			return out === null ? null : out.map((v, i) => i < 3 ? Math.round(v) : Math.round(v * 1000) / 1000);
		}
		/**
		 * 截图迟迟不来（页面卡住）时不再等，直接藏起来。Windows 的截图走 DevTools 协议，比 macOS 慢，多等一会，免得藏了还没图。
		 */
		const FREEZE_TIMEOUT_MS = WINDOWS ? 1500 : 400;
		/** Windows：等宿主「已显示」回执的上限，过了就照常撤截图。 */
		const THAW_TIMEOUT_MS = 500;
		/**
		 * 每帧量一次视口，位置或可见性变了才告诉宿主。标签不在前台、侧栏收起、窗口隐藏时视口量出来是空的，原生视图就藏起来。
		 * 弹层压到视口时网页照常显示，压住的几块由宿主挖掉（clip，见 holesOver）。只有拖 dsh 的面板时原生视图得藏，
		 * 直接藏视口会变成空白：先请宿主截一张当前页面（freeze），截图画进视口以后再藏；拖完再换回原生视图。
		 * 状态：`last` 是 "hidden"、"freezing"、"frozen" 或显示中的位置 "x,y,w,h"。
		 * @param id - 标签 id，也是宿主那边视图的名字。
		 * @param viewport - 视口元素。
		 * @param live - 读当前状态：`{ visible, started, pendingUrl }`，pendingUrl 发出后清空。
		 * @param setFrozen - 设置垫在视口里的截图（data URL 或 null）。
		 *
		 * 量的频率（2026-12，Windows 上窗口开着就发热）：显示中、位置和挖空 PLACE_CALM_MS 没变就降到每 PLACE_SLOW_MS 一次；
		 * 窗口缩放、滚动、指针和按键、视口大小变了、页面上有节点增删或弹层相关的属性变了（头像、关系图标签层的除外），
		 * 马上回到每帧量。藏着时不再每帧转，每 PLACE_HIDDEN_MS 看一次，同样由上面这些事件和重新渲染、页面切回前台叫醒；
		 * 截图、拖面板（freezing / frozen）期间一直每帧。
		 */
		const PLACE_CALM_MS = 1000;
		const PLACE_SLOW_MS = 250;
		const PLACE_HIDDEN_MS = 1000;
		/** 只在这些节点里面的变化不影响原生视图的位置和挖空：会动的头像每帧换 SVG、关系图标签层每帧重写。 */
		const PLACE_QUIET = ".qbt-av-live,.qgr-labels";
		function useNativePlacement(id, viewport, live, setFrozen) {
			const wakeRef = useRef(null);
			const resendRef = useRef(null);
			// 每次渲染（标签切到前台 / 后台、started 变了）都叫醒一次：live 里的值就是渲染时写的。
			useEffect(() => {
				wakeRef.current?.();
			});
			useEffect(() => {
				let frame = 0;
				let slowTimer = 0;
				/** 上次有变化（位置、挖空、状态）或被事件叫醒的时刻。 */
				let calmSince = performance.now();
				let last = "hidden";
				let timer = 0;
				let disposed = false;
				/** Windows：截图已经铺上（迟到的截图也补铺）。 */
				let pictured = false;
				let thawTimer = 0;
				const hide = (next) => {
					clearTimeout(timer);
					// Windows：为弹层藏的（cover），宿主只藏窗口、视图保持活着，关弹层时能立刻显示回来。
					if (WINDOWS && next === "frozen") post({ op: "hide", id, cover: true });
					else post({ op: "hide", id });
					last = next;
				};
				const dropPicture = () => {
					// 原生视图先盖回来，下一帧再撤截图，免得闪一下空白。
					requestAnimationFrame(() => requestAnimationFrame(() => {
						if (!disposed && last !== "freezing" && last !== "frozen") setFrozen(null);
					}));
				};
				const unfreeze = () => {
					clearTimeout(timer);
					if (!WINDOWS) {
						dropPicture();
						return;
					}
					// Windows：show 经 postMessage 到宿主的 UI 线程才执行，两帧不一定够；等宿主回执「已显示」再撤。
					pictured = false;
					clearTimeout(thawTimer);
					let done = false;
					const go = () => {
						if (done) return;
						done = true;
						clearTimeout(thawTimer);
						if (placers.get(id) === go) placers.delete(id);
						dropPicture();
					};
					placers.set(id, go);
					thawTimer = setTimeout(go, THAW_TIMEOUT_MS);
				};
				snapshotters.set(id, (url) => {
					if (WINDOWS && last === "frozen" && url !== "" && !pictured) {
						// 等太久已经藏了：迟到的截图也铺上，总比一直空白好。
						pictured = true;
						setFrozen(url);
						return;
					}
					if (last !== "freezing") return;
					if (url === "") {
						hide("frozen");
						return;
					}
					const img = new Image();
					img.src = url;
					img.decode().catch(() => {}).then(() => {
						if (disposed || last !== "freezing") return;
						pictured = true;
						setFrozen(url);
						// 等截图真正画上屏（React 提交 + 一次绘制）再藏原生视图。
						requestAnimationFrame(() => requestAnimationFrame(() => {
							if (!disposed && last === "freezing") hide("frozen");
						}));
					});
				});
				/** 挖空和遮罩色：上次发给宿主的（JSON）。 */
				let lastClip = "[[],null]";
				let clipSeq = clipCounter;
				const place = () => {
					const now = live.current;
					const el = viewport.current;
					let want = "hidden";
					let rect = null;
					if (now.started && now.visible && el !== null && el.isConnected && !document.hidden) {
						const r = el.getBoundingClientRect();
						rect = r;
						// 后两项只为比较：改了「界面大小」（整窗缩放，外壳 uizoom.go）时视口的 CSS 位置可能不变，像素却变了，要重发 show。
						if (r.width >= 1 && r.height >= 1) want = covered() ? "covered" : [r.left, r.top, r.width, r.height].map((v) => Math.round(v)).concat(window.devicePixelRatio, window.innerWidth).join(",");
					}
					if (want === "hidden") {
						if (last === "hidden") return;
						hide("hidden");
						pictured = false;
						setFrozen(null);
						return;
					}
					if (want === "covered") {
						if (last === "hidden" || last === "freezing" || last === "frozen") return;
						last = "freezing";
						pictured = false;
						const dim = maskOver(rect, el);
						post(dim === null ? { op: "freeze", id } : { op: "freeze", id, dim });
						timer = setTimeout(() => {
							if (!disposed && last === "freezing") hide("frozen");
						}, FREEZE_TIMEOUT_MS);
						return;
					}
					const holes = holesOver(rect, el);
					const dim = dimOver(rect, el);
					const clip = JSON.stringify([holes, dim]);
					const clipChanged = clip !== lastClip;
					if (clipChanged) {
						lastClip = clip;
						clipCounter += 1;
						clipSeq = clipCounter;
					}
					if (want === last) {
						if (clipChanged) post(dim === null ? { op: "clip", id, holes, seq: clipSeq } : { op: "clip", id, holes, dim, seq: clipSeq });
						return;
					}
					const thawing = last === "freezing" || last === "frozen";
					last = want;
					const [x, y, w, hh] = want.split(",").map(Number);
					// show 也带上挖空：宿主刚建的视图（或乱序先到的 clip 找不到视图）也按它来。
					const show = { op: "show", id, url: now.pendingUrl, profile: now.profile, x, y, w, h: hh, holes, seq: clipSeq };
					post(dim === null ? show : { ...show, dim });
					now.pendingUrl = "";
					if (thawing) unfreeze();
				};
				const later = (ms) => {
					clearTimeout(slowTimer);
					slowTimer = setTimeout(() => {
						slowTimer = 0;
						if (!disposed && frame === 0) frame = requestAnimationFrame(tick);
					}, ms);
				};
				const tick = () => {
					frame = 0;
					const before = last, clipBefore = lastClip;
					place();
					if (disposed) return;
					const t = performance.now();
					if (last !== before || lastClip !== clipBefore) calmSince = t;
					if (last === "hidden") later(PLACE_HIDDEN_MS);
					else if (last !== "freezing" && last !== "frozen" && t - calmSince > PLACE_CALM_MS) later(PLACE_SLOW_MS);
					else frame = requestAnimationFrame(tick);
				};
				const wake = () => {
					calmSince = performance.now();
					if (disposed || frame !== 0) return;
					clearTimeout(slowTimer);
					slowTimer = 0;
					frame = requestAnimationFrame(tick);
				};
				wakeRef.current = wake;
				// 原生视图没了（宿主 revive）：位置没变也重发一次 show，宿主按它把视图建回来。
				resendRef.current = () => {
					if (last !== "freezing" && last !== "frozen") last = "hidden";
					wake();
				};
				const onMutations = (records) => {
					for (const record of records) {
						const target = record.target;
						const el = target?.nodeType === 1 ? target : target?.parentElement ?? null;
						if (el === null || el.closest?.(PLACE_QUIET) == null) {
							wake();
							return;
						}
					}
				};
				const mutations = typeof MutationObserver === "function" ? new MutationObserver(onMutations) : null;
				mutations?.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "role", "hidden", "open", "data-state", "aria-hidden", "data-dockkit-pointer"] });
				const sized = typeof ResizeObserver === "function" && viewport.current !== null ? new ResizeObserver(wake) : null;
				sized?.observe(viewport.current);
				const WAKE_EVENTS = ["resize", "scroll", "pointermove", "pointerdown", "pointerup", "wheel", "keydown", "focus"];
				for (const type of WAKE_EVENTS) window.addEventListener(type, wake, { capture: true, passive: true });
				document.addEventListener("visibilitychange", wake);
				// CSS 过渡、动画开始（侧栏收起、弹层淡入）：位置可能跟着动，回到每帧量。
				const MOTION_EVENTS = ["transitionrun", "animationstart"];
				for (const type of MOTION_EVENTS) document.addEventListener(type, wake, { capture: true, passive: true });
				tick();
				return () => {
					disposed = true;
					if (wakeRef.current === wake) wakeRef.current = null;
					resendRef.current = null;
					mutations?.disconnect();
					sized?.disconnect();
					for (const type of WAKE_EVENTS) window.removeEventListener(type, wake, { capture: true });
					document.removeEventListener("visibilitychange", wake);
					for (const type of MOTION_EVENTS) document.removeEventListener(type, wake, { capture: true });
					clearTimeout(slowTimer);
					cancelAnimationFrame(frame);
					clearTimeout(timer);
					clearTimeout(thawTimer);
					snapshotters.delete(id);
					placers.delete(id);
					if (last !== "hidden") post({ op: "hide", id });
				};
			}, [id]);
			return resendRef;
		}
		//#endregion
		//#region 图标
		/** 工具栏图标用 qiao-ui 的（取的时候再拿：单元测试里没有组件库）。 */
		function Icon(name) {
			return () => h(ui.Icons?.[name] ?? "span", { "aria-hidden": true });
		}
		const BackIcon = Icon("ChevronLeft");
		const ForwardIcon = Icon("ChevronRight");
		const ReloadIcon = Icon("Refresh");
		const StopIcon = Icon("Close");
		const ExternalIcon = Icon("External");
		/** 右侧栏标签标题前的地球：和 dsh 其他标签的图标一套，用 dsh 的。 */
		const GlobeIcon = primitives.IconGlobeOutlineRegular ?? (() => null);
		//#endregion
		//#region 标签体
		function BrowserBody({ useTabInfo, t, sessionId }) {
			const { tab } = useTabInfo();
			const id = viewId(sessionId, tab.id);
			const state = useBrowserState(id);
			const params = tab.navigation?.params ?? {};
			const agentSession = typeof params.agent === "string" ? params.agent : null;
			const initialUrl = useRef(lastUrls.get(id) ?? (typeof params.url === "string" ? params.url : ""));
			// agent 的标签没有网址也要有原生视图：宿主等它出现再导航。Bot 页右栏是用户自己点开的（params.wait）：
			// 先显示起始页，宿主交来后台页面（报来状态）、agent 要打开网页或用户输入网址时才开始。
			const [started, setStarted] = useState(initialUrl.current !== "" || agentSession !== null && params.wait !== true);
			const [draft, setDraft] = useState(initialUrl.current);
			const [editing, setEditing] = useState(false);
			const [inputError, setInputError] = useState(null);
			const [frozen, setFrozen] = useState(null);
			const profiles = useProfiles();
			// 侧栏窄的时候 profile 只显示头像、agent 标记只留圆点和按钮，把地方让给地址栏。
			const toolbar = useRef(null);
			const [narrow, setNarrow] = useState(false);
			useEffect(() => {
				const el = toolbar.current;
				if (el === null || typeof ResizeObserver !== "function") return;
				const watch = new ResizeObserver(() => setNarrow(el.clientWidth < 440));
				watch.observe(el);
				return () => watch.disconnect();
			}, []);
			const viewport = useRef(null);
			const live = useRef({ visible: tab.visible, started, pendingUrl: initialUrl.current, profile: lastProfiles.get(id) ?? (typeof params.profile === "string" ? params.profile : "") });
			// 起始页的提示：Bot 右栏说明这是谁的浏览器。
			const startText = typeof params.startText === "string" ? params.startText : t("start");
			live.current.visible = tab.visible;
			live.current.started = started;
			const resend = useNativePlacement(id, viewport, live, setFrozen);
			// 宿主发现这个标签的原生视图没了（标签还在，页面却不在）：带着要开的网址（没给就用最后的地址）重新显示。
			useEffect(() => {
				const revive = (ask) => {
					const now = live.current;
					states.delete(id);
					const url = typeof ask?.url === "string" && ask.url !== "" ? ask.url : lastUrls.get(id) ?? "";
					if (url !== "") {
						now.pendingUrl = url;
						setDraft(url);
					}
					if (typeof ask?.profile === "string" && ask.profile !== "") now.profile = ask.profile;
					if (!now.started) setStarted(true);
					resend.current?.();
				};
				revivers.set(id, revive);
				return () => {
					if (revivers.get(id) === revive) revivers.delete(id);
				};
			}, [id]);
			useEffect(() => {
				if (!editing && state?.url) setDraft(state.url);
			}, [state?.url, editing]);
			// 宿主把这个会话的后台页面交给了这个标签（rekey 后报来状态）：显示它。
			useEffect(() => {
				if (!started && state !== void 0) setStarted(true);
			}, [started, state]);
			useEffect(() => {
				openers.set(id, (url) => tab.actions.openTab("browser", { params: { url }, revealIfOpened: false }));
				return () => openers.delete(id);
			}, [id, tab.actions]);
			// 这个会话的侧栏正显示着这一页（用户自己开的也算）：手机远程看这个会话时用它（用户 12-11「手动在侧栏打开浏览器，
			// 手机上不显示」）。只给远程看用，agent 的工具照旧只认它自己打开的标签。
			useEffect(() => {
				if (!sessionId || !tab.visible) return;
				post({ op: "shown", id, session: sessionId });
				return () => post({ op: "unshown", id, session: sessionId });
			}, [id, sessionId, tab.visible]);
			// agent 的标签挂载后告诉宿主它属于哪个会话；页面重载后恢复的标签也重新绑定（请求号 0）。
			useEffect(() => {
				if (agentSession === null) return;
				agentTabs.set(agentSession, id);
				const req = typeof params.req === "number" && !answered.has(params.req) ? params.req : 0;
				if (req !== 0) answered.add(req);
				// 原生视图已经在（Bot 右栏收起后再打开）就不是新的：网址由宿主去开。
				post({ op: "bind", req, id, session: agentSession, fresh: req !== 0 && !states.has(id) });
			}, [id, agentSession]);
			// Bot 右栏开着时宿主又要打开网页（revealSide）：已经开始就回 bind，导航由宿主发；还是起始页就带着网址开始。
			useEffect(() => {
				if (agentSession === null) return;
				const start = (ask) => {
					if (answered.has(ask.req)) return;
					answered.add(ask.req);
					const now = live.current;
					if (now.started) {
						post({ op: "bind", req: ask.req, id, session: agentSession, fresh: false });
						return;
					}
					now.pendingUrl = ask.url;
					if (ask.profile) now.profile = ask.profile;
					if (ask.url) setDraft(ask.url);
					setStarted(true);
					post({ op: "bind", req: ask.req, id, session: agentSession, fresh: !states.has(id) });
				};
				starters.set(id, start);
				return () => {
					if (starters.get(id) === start) starters.delete(id);
				};
			}, [id, agentSession]);
			// Bot 右栏：用户点了 Bot 聊天里的链接（openInBotSide），跟在地址栏里输入一样打开。
			useEffect(() => {
				if (agentSession === null) return;
				const load = (url) => {
					setInputError(null);
					setEditing(false);
					setDraft(url);
					if (states.has(id)) post({ op: "load", id, url });
					else {
						live.current.pendingUrl = url;
						setStarted(true);
					}
				};
				loaders.set(id, load);
				const waiting = pendingLoads.get(id);
				if (waiting !== void 0) {
					pendingLoads.delete(id);
					load(waiting);
				}
				return () => {
					if (loaders.get(id) === load) loaders.delete(id);
				};
			}, [id, agentSession]);
			// 关掉标签（不是切走）时销毁原生视图。
			useEffect(() => {
				const signal = tab.signal;
				const close = () => {
					if (agentSession !== null && agentTabs.get(agentSession) === id) agentTabs.delete(agentSession);
					post({ op: "close", id });
					states.delete(id);
					lastUrls.delete(id);
				};
				if (signal.aborted) {
					close();
					return;
				}
				signal.addEventListener("abort", close, { once: true });
				return () => signal.removeEventListener("abort", close);
			}, [tab.signal, id]);
			useEffect(() => tab.actions.bindCommands?.({ refresh: () => post({ op: "reload", id }) }), [tab.actions, id]);
			const submit = (event) => {
				event.preventDefault();
				const resolved = resolveInput(draft);
				if (resolved === null) return;
				if (resolved.error !== void 0) {
					setInputError(t(resolved.error));
					return;
				}
				setInputError(null);
				setEditing(false);
				event.currentTarget.querySelector("input")?.blur();
				setDraft(resolved.url);
				if (states.has(id)) post({ op: "load", id, url: resolved.url });
				else {
					live.current.pendingUrl = resolved.url;
					setStarted(true);
				}
			};
			const loading = state?.loading === true;
			const error = state?.error;
			const external = state?.url || (started ? draft : "");
			// 提示用原生 title（tooltip: "native"）：qiao-ui 的悬浮提示是页面里的弹层，压到网页上会让原生视图换成截图，悬停一下就闪。
			const tool = (label, icon, onClick, disabled) => h(ui.IconButton, {
				size: "sm",
				label,
				tooltip: "native",
				icon: h(icon),
				disabled,
				onClick
			});
			return h("div", { className: "qbr-root", "data-qiao-browser": "", "data-win": WINDOWS ? "" : void 0 }, h("form", { className: "qbr-toolbar", ref: toolbar, "data-narrow": narrow ? "" : void 0, onSubmit: submit }, tool(t("back"), BackIcon, () => post({ op: "back", id }), !state?.canGoBack), tool(t("forward"), ForwardIcon, () => post({ op: "forward", id }), !state?.canGoForward), loading ? tool(t("stop"), StopIcon, () => post({ op: "stop", id }), false) : tool(t("reload"), ReloadIcon, () => post({ op: "reload", id }), !states.has(id)), agentSession === null || params.headAgent === true ? null : h(AgentChip, { id, state, t, session: agentSession }), h(ui.Input, {
				className: "qbr-address",
				size: "sm",
				value: draft,
				placeholder: t("address.placeholder"),
				"aria-label": t("address.placeholder"),
				spellCheck: false,
				autoFocus: !started,
				onFocus: (event) => {
					setEditing(true);
					event.currentTarget.select();
				},
				onBlur: () => setEditing(false),
				onKeyDown: (event) => {
					if (event.key !== "Escape") return;
					setDraft(state?.url ?? draft);
					event.currentTarget.blur();
				},
				onChange: (event) => {
					setInputError(null);
					setDraft(event.currentTarget.value);
				}
			}), h(ProfileMenu, { id, state, t }), tool(t("external"), ExternalIcon, () => window.open(external, "_blank", "noopener,noreferrer"), !external)), loading ? h("div", { className: "qbr-progress", role: "progressbar" }) : null, inputError !== null ? h(ui.Banner, { tone: "danger", className: "qbr-failure" }, inputError) : error !== void 0 ? h(ui.Banner, {
				tone: "danger",
				className: "qbr-failure",
				action: error.cert === true && typeof error.url === "string" ? h(ui.Button, {
					size: "sm",
					variant: "danger-soft",
					title: t("load.certHint"),
					onClick: () => post({ op: "certallow", id, url: error.url })
				}, t("load.certProceed")) : null
			}, t("load.failed", { description: error.description || String(error.code) })) : null, h("div", { className: "qbr-viewport", "data-agent": state?.agentActive && !state?.takenOver ? "" : void 0 }, h(TakeoverAsk, { id, state, t }), h("div", { className: "qbr-page", ref: viewport }, started ? state?.remoteAway ? h("div", { className: "qbr-away" }, state.awayPicture ? h("img", { className: "qbr-away-pic", src: state.awayPicture, alt: "", draggable: false }) : null, h("span", { className: "qbr-away-label" }, state.remote ? t("agent.remote", { device: state.remote }) : t("agent.remoteWatch", { device: state.remoteAway }))) : null : h("div", { className: "qbr-start" }, h(ui.Empty, { icon: h(GlobeIcon), maxWidth: 360 }, startText, profiles.supported ? null : h("p", { className: "qbr-note" }, t("profile.unsupported")))), frozen === null ? null : h("img", {
				className: "qbr-frozen",
				src: frozen,
				alt: "",
				draggable: false
			}))));
		}
		/** 12 格小图标：AI 胶囊里的 ✦。 */
		function Glyph({ d, size = 12, fill = false }) {
			return h("svg", { width: size, height: size, viewBox: "0 0 12 12", fill: fill ? "currentColor" : "none", stroke: fill ? "none" : "currentColor", strokeWidth: 1.3, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d }));
		}
		/** 「交还」的箭头：Iconify lucide:undo-2；「接管」的手：Iconify lucide:hand（都是 24 格，原样照抄 body 里的 path）。 */
		const HANDBACK = ["M9 14L4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11"];
		const HAND = ["M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2m0 4V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2m0 4.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8", "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"];
		function Lucide({ paths, size = 12 }) {
			return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, ...paths.map((d) => h("path", { d })));
		}
		/** profile 的头像：名字的第一个字。 */
		function Avatar({ name }) {
			const initial = Array.from(String(name || "?").trim())[0] ?? "?";
			return h("span", { className: "qbr-avatar", "aria-hidden": true }, initial.toUpperCase());
		}
		/**
		 * 工具栏的 profile 菜单（qiao-ui Dropdown）：显示这个标签用的 profile；点开可以换（换了也成为新标签的默认）、新建、改名、删除。
		 * 每行是单选项，改名 / 删除是悬停出现的行内按钮；改名、新建是行内输入，删除先出行内确认块。
		 * 菜单是 role="menu"，压到网页时宿主把那块网页挖掉（holesOver），不会被网页挡住。
		 * 菜单挂在 body 上（不在地址栏的 <form> 里），行内输入的回车由 Dropdown 接住，不会提交地址栏。
		 */
		function ProfileMenu({ id, state, t }) {
			const list = useProfiles();
			const [open, setOpen] = useState(false);
			const [creating, setCreating] = useState(false);
			const [renaming, setRenaming] = useState(null);
			const [confirm, setConfirm] = useState(null);
			if (!list.supported || list.profiles.length === 0) return null;
			const current = state?.profile || list.default;
			const reset = () => {
				setCreating(false);
				setRenaming(null);
				setConfirm(null);
			};
			const submit = (value) => {
				const name = String(value ?? "").trim();
				if (name === "") return;
				if (renaming !== null) post({ op: "profilerename", profile: renaming, name });
				else post({ op: "profilecreate", name, id });
				const created = renaming === null;
				reset();
				if (created) setOpen(false);
			};
			const editor = (key, initial) => ({
				key,
				icon: h(Avatar, { name: initial || "+" }),
				input: {
					defaultValue: initial,
					maxLength: 40,
					placeholder: t("profile.newPlaceholder"),
					onSubmit: submit,
					onCancel: reset
				}
			});
			const items = [{ group: t("profile.title") }];
			for (const profile of list.profiles) {
				if (renaming === profile.id) {
					items.push(editor(`rename:${profile.id}`, profile.name));
					continue;
				}
				const on = profile.id === current;
				items.push({
					key: profile.id,
					radio: true,
					checked: on,
					icon: h(Avatar, { name: profile.name }),
					label: profile.name,
					onSelect: () => {
						if (!on) post({ op: "profileswitch", id, profile: profile.id });
						reset();
					},
					actions: [
						{ key: "rename", label: t("profile.rename"), icon: h(ui.Icons.Edit), hover: true, onClick: () => {
							setRenaming(profile.id);
							setCreating(false);
							setConfirm(null);
						} },
						list.profiles.length > 1 ? { key: "delete", label: t("profile.delete"), icon: h(ui.Icons.Trash), hover: true, danger: true, onClick: () => {
							setConfirm(profile.id);
							setRenaming(null);
							setCreating(false);
						} } : null
					]
				});
				if (confirm === profile.id) items.push({
					key: `confirm:${profile.id}`,
					confirm: {
						message: t("profile.deleteAsk", { name: profile.name }),
						confirmText: t("profile.deleteConfirm"),
						onConfirm: () => {
							post({ op: "profiledelete", profile: profile.id });
							setConfirm(null);
						},
						onCancel: () => setConfirm(null)
					}
				});
			}
			if (list.error) items.push({ key: "error", render: () => h("div", { className: "qbr-profile-error", role: "alert" }, list.error) });
			items.push("-");
			items.push(creating ? editor("create", "") : {
				key: "create",
				icon: h(ui.Icons.Plus),
				label: t("profile.new"),
				keepOpen: true,
				onSelect: () => {
					reset();
					setCreating(true);
				}
			});
			const name = profileName(list, current);
			return h(ui.Dropdown, {
				placement: "end",
				width: 252,
				open,
				onOpenChange: (next) => {
					setOpen(next);
					if (!next) reset();
				},
				items,
				footer: h("p", { className: "qbr-profile-hint" }, t("profile.hint")),
				trigger: h(ui.Button, {
					variant: "ghost",
					size: "sm",
					className: "qbr-profile-button",
					title: t("profile.hint"),
					"aria-label": name,
					icon: h(Avatar, { name }),
					iconRight: h("span", { className: "qbr-profile-chevron" }, h(ui.Icons.ChevronDown))
				}, h("span", { className: "qbr-profile-label" }, name || "…"))
			});
		}
		const SPARK = "M6 1.2c.3 2.5 1.9 4.2 4.6 4.6v.4C7.9 6.6 6.3 8.3 6 10.8h-.1C5.6 8.3 4 6.6 1.3 6.2v-.4C4 5.4 5.6 3.7 5.9 1.2Z";
		/**
		 * agent 标签的状态，一眼分清是谁在操作：AI 的标签是彩色胶囊（和网页边缘的发光同一套颜色），AI 操作时颜色流动、
		 * 带「接管」；用户接管后整个胶囊换成深色的「交还给 Agent」按钮。
		 */
		/** 接管提醒停留多久；用户不理就收起，AI 接着做。 */
		const ASK_MS = 8e3;
		/**
		 * 用户在 agent 操作着的网页上点了一下或按了键（宿主拦下，没进网页）：网页上方问一句要不要接管（2026-12-07 用户：
		 * 点网页不再直接接管，除非是从交接卡点进来的）。压在原生网页上的那块由宿主挖掉（holesOver 认 .qbr-ask）；
		 * role="status" 不是对话框，不会让 ⌘K 搜索、调试菜单当成有对话框开着。
		 * 手机或另一台电脑接管着时，问的是要不要收回到这台电脑。
		 */
		function TakeoverAsk({ id, state, t }) {
			const askAt = state?.askAt ?? 0;
			const [dismissed, setDismissed] = useState(0);
			const [, rerender] = useState(0);
			const remote = state?.takenOver === true && state?.remote ? state.remote : "";
			const live = askAt > dismissed && (remote !== "" || state?.agentActive === true) && Date.now() - askAt < ASK_MS;
			useEffect(() => {
				if (!live) return;
				const timer = setTimeout(() => rerender((n) => n + 1), Math.max(0, ASK_MS - (Date.now() - askAt)) + 50);
				return () => clearTimeout(timer);
			}, [askAt, live]);
			if (!live) return null;
			return h("div", { className: "qbr-ask", role: "status" }, h("span", { className: "qbr-ask-text" }, remote !== "" ? t("agent.askRemote", { device: remote }) : t("agent.ask")), h(ui.Button, {
				variant: "primary",
				size: "sm",
				icon: h(Lucide, { paths: HAND, size: 12 }),
				onClick: () => {
					setDismissed(askAt);
					post({ op: "takeover", id });
				}
			}, remote !== "" ? t("agent.reclaim") : t("agent.takeover")), h(ui.Button, {
				variant: "ghost",
				size: "sm",
				onClick: () => setDismissed(askAt)
			}, t("agent.askKeep")));
		}
		/** 用户点「交还给 Agent」。 */
		function handBackFromTab(id, session) {
			post({ op: "handback", id });
			// Bot 模式里等着的浏览器交接卡算「已完成」（dsh-qiao-bot 听这个事件）。
			window.dispatchEvent(new CustomEvent("qiao:browser:handedback", { detail: { session } }));
			// Bot 的浏览器（标签 id 按会话起）交还就收起；Agent 模式的侧栏标签不动。
			if (id === sideTabId(session)) hideSide(session);
		}
		/**
		 * Bot 气泡窗栏头上「收起」左边的那个按钮，跟着谁在操作变：用户接管着 →「交还给 Agent」；手机或另一台电脑接管着 →
		 * 「收回」；AI 正在操作 →「接管」；都不是就不画。
		 */
		function HeadAgentAction({ session, t }) {
			const id = sideTabId(session);
			const state = useBrowserState(id);
			if (state === void 0 || state === null) return null;
			// 「交还给 Agent」用实色主按钮：用户办完事要一眼找到它（2026-12-07 用户：栏头的幽灵按钮不够明显）；「接管」带手的图标。
			const button = (label, icon, onClick, title, variant = "ghost") => h(ui.Button, { variant, size: "sm", title, icon, onClick }, label);
			if (state.takenOver === true && state.remote) return button(t("agent.reclaim"), null, () => post({ op: "takeover", id }), t("agent.remoteHint"));
			if (state.takenOver === true) return button(t("agent.handback"), h(Lucide, { paths: HANDBACK, size: 12 }), () => handBackFromTab(id, session), t("agent.hint"), "primary");
			if (state.agentActive === true) return button(t("agent.takeover"), h(Lucide, { paths: HAND, size: 12 }), () => post({ op: "takeover", id }), t("agent.hint"));
			return null;
		}
		function AgentChip({ id, state, t, session }) {
			const takenOver = state?.takenOver === true;
			const active = !takenOver && state?.agentActive === true;
			// 远程接管（§27）：写明是哪台设备在操作；「收回」由这台电脑接管，那台设备就停下。
			if (takenOver && state?.remote) return h("span", {
				className: "qbr-agent",
				"data-state": "remote",
				title: t("agent.remoteHint")
			}, h("span", { className: "qbr-agent-label" }, t("agent.remote", { device: state.remote })), h("button", {
				type: "button",
				className: "qbr-agent-action",
				onClick: () => post({ op: "takeover", id })
			}, t("agent.reclaim")));
			if (takenOver) return h("button", {
				type: "button",
				className: "qbr-agent",
				"data-state": "user",
				title: t("agent.hint"),
				onClick: () => handBackFromTab(id, session)
			}, h(Lucide, { paths: HANDBACK, size: 12 }), t("agent.handback"));
			return h("span", {
				className: "qbr-agent",
				"data-state": active ? "agent" : "idle",
				title: t("agent.hint")
			}, h(Glyph, { d: SPARK, size: 11, fill: true }), h("span", { className: "qbr-agent-label" }, active ? t("agent.active") : t("agent.badge")), active ? h("button", {
				type: "button",
				className: "qbr-agent-action",
				onClick: () => post({ op: "takeover", id })
			}, h(Lucide, { paths: HAND, size: 11 }), t("agent.takeover")) : null);
		}
		function BrowserTitle({ useTabInfo, t, sessionId }) {
			const { tab } = useTabInfo();
			const state = useBrowserState(viewId(sessionId, tab.id));
			let label = state?.title || "";
			if (label === "" && state?.url) try {
				label = new URL(state.url).hostname;
			} catch {}
			return h(react.Fragment, null, h(GlobeIcon, { className: "qbr-title-icon" }), label || t("type.label"));
		}
		//#endregion
		//#region Bot 页右栏
		const SIDE_SLOT = "qiao.bot.side";
		const SIDE_TOOL_SLOT = "qiao.bot.head.tool";
		/** 右栏宽度（px）：每台电脑记自己的（localStorage，读不到就用默认）。聊天至少留 360px，由 CSS 限制。 */
		const SIDE_WIDTH_KEY = "qiao.botBrowser.width";
		const SIDE_MIN = 320;
		const SIDE_DEFAULT = 720;
		/**
		 * 右栏里网页的大小 = Bot 在屏外用的网页大小（§27）：右栏多宽网页就多宽，高按 16:9。宿主照这个开后台页面（botsize），
		 * 所以用户打开右栏、在手机上看，看到的和 Bot 用的是同一个排版。网页四周各有 8px 留白，右栏左边框 0.5px。
		 */
		const SIDE_PAGE_INSET = 17;
		function botPageSize(sideWidth) {
			const w = Math.max(240, Math.round(sideWidth - SIDE_PAGE_INSET));
			return { w, h: Math.round(w * 9 / 16) };
		}
		let reportedSize = "";
		/** 报给宿主：气泡窗里网页现在的大小，和用户给气泡窗定的宽度 pref（宿主记进文件，下次启动交回来）。 */
		function reportBotSize(sideWidth, pref) {
			const { w, h: height } = botPageSize(sideWidth);
			const keep = Number.isFinite(pref) && pref >= SIDE_MIN ? Math.round(pref) : 0;
			const key = `${w}x${height}@${keep}`;
			if (key === reportedSize) return;
			reportedSize = key;
			post({ op: "botsize", w, h: height, ...keep ? { pref: keep } : {} });
		}
		/**
		 * 用户上次给气泡窗定的宽度：宿主每次页面启动时交回来（window.__qiaoBrowserBotSize）。页面的 localStorage
		 * 每次启动都是空的（地址会变），所以不靠它。
		 */
		let hostWidth = null;
		const widthListeners = new Set();
		function receiveBotSize(value) {
			const pref = Number(value?.pref);
			if (!Number.isFinite(pref) || pref < SIDE_MIN) return;
			hostWidth = pref;
			for (const listener of widthListeners) listener(pref);
		}
		function readSideWidth() {
			try {
				if (hostWidth !== null) return hostWidth;
				const value = Number(window.localStorage?.getItem(SIDE_WIDTH_KEY));
				return Number.isFinite(value) && value >= SIDE_MIN ? value : SIDE_DEFAULT;
			} catch {
				return SIDE_DEFAULT;
			}
		}
		function saveSideWidth(value) {
			try {
				window.localStorage?.setItem(SIDE_WIDTH_KEY, String(Math.round(value)));
			} catch {}
		}
		/** 页面标题，没有就用域名。 */
		function pageLabel(state) {
			if (state?.title) return state.title;
			if (state?.url) try {
				return new URL(state.url).hostname;
			} catch {}
			return "";
		}
		/** 16 格的地球（球形网络）图标，和 Bot 顶栏其他按钮同一套线条。 */
		function BrowserGlyph() {
			return h("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("circle", { cx: 12, cy: 12, r: 8.5 }), h("path", { d: "M3.5 12h17M12 3.5c2.3 2.4 3.4 5.2 3.4 8.5s-1.1 6.1-3.4 8.5c-2.3-2.4-3.4-5.2-3.4-8.5s1.1-6.1 3.4-8.5Z" }), h("path", { d: "M5.2 7.5c1.9.9 4.2 1.3 6.8 1.3s4.9-.4 6.8-1.3M5.2 16.5c1.9-.9 4.2-1.3 6.8-1.3s4.9.4 6.8 1.3" }));
		}
		/** 关掉气泡窗：叉。 */
		function CloseGlyph() {
			return h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", "aria-hidden": true }, h("path", { d: "M6 6l12 12M18 6 6 18" }));
		}
		/** 会话 id → 顶栏上「浏览器」按钮的外框：气泡窗挂在它下面。 */
		const anchors = new Map();
		/**
		 * 气泡窗放在哪（视口坐标）：上沿在按钮下面 10px，右沿靠到窗口最右边、留 8px，箭头对着按钮中间。宽度在窗口里放不下时收窄；高度放不下（网页 16:9 加上头和工具栏）时也按高度收窄。
		 */
		const POP_CHROME = 44 + 38 + 16;
		function popoverPlace(anchor, width, view, members = 0) {
			const margin = 12;
			const edge = 8;
			const top = anchor.bottom + 10;
			const chrome = POP_CHROME + (members > 1 ? 37 : 0);
			const byHeight = Math.floor((view.height - top - margin - chrome) * 16 / 9 + SIDE_PAGE_INSET);
			const w = Math.max(SIDE_MIN, Math.min(width, view.width - margin - edge, byHeight));
			const right = edge;
			const arrow = Math.min(Math.max(view.width - right - (anchor.left + anchor.right) / 2, 18), w - 18);
			return { top, right, width: w, arrow };
		}
		/** 收起气泡窗：向上的折角（叉留给「关闭浏览器」）。 */
		function HideGlyph() {
			return h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M6 15l6-6 6 6" }));
		}
		/** 收起：向右的双箭头。 */
		function CollapseGlyph() {
			return h("svg", { width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M6 6l6 6-6 6M13 6l6 6-6 6" }));
		}
		/** 右栏里的浏览器：同一个 BrowserBody，tab 由这里给（侧栏标签的 useTabInfo 换成固定的一份）。 */
		function SideBody({ session, name, ask, t }) {
			const id = sideTabId(session);
			const signal = useMemo(() => sideSignal(session), [session]);
			// 页面里 target=_blank / window.open：右栏只有一个页面，就在原地打开。
			const actions = useMemo(() => ({ openTab: (_kind, options) => {
				const url = options?.params?.url;
				if (typeof url === "string" && url !== "") post({ op: "load", id, url });
			} }), [id]);
			const tab = useMemo(() => ({
				id,
				visible: true,
				signal,
				actions,
				navigation: { params: {
					agent: session,
					// Bot 气泡窗：谁在操作、交还 / 接管放在栏头（HeadAgentAction），工具栏里不画 AI 标签。
					headAgent: true,
					wait: ask === null,
					startText: t("side.start", { name }),
					...ask === null ? {} : { req: ask.req, url: ask.url, profile: ask.profile }
				} }
			}), [id, signal, actions, session, ask, name]);
			return h(BrowserBody, { useTabInfo: () => ({ tab }), t });
		}
		/** props → 成员列表 `[{ session, name, bot }]`：群聊给 members，私聊给 session、name 和 bot。 */
		function memberList({ members, session, name, bot }) {
			const list = Array.isArray(members) ? members : [{ session, name, bot }];
			return list.filter((m) => typeof m?.session === "string" && m.session !== "").map((m) => ({ session: m.session, name: typeof m.name === "string" ? m.name : "", bot: m.bot ?? null }));
		}
		/** Bot 的头像（Bot 页给的 Avatar 组件）；没给就不画。 */
		// 浏览器浮窗里的成员头像只画一张不动的正脸（still）：小头像一直眨眼、东张西望，看网页时分神（2026-11-08 用户）。
		function memberAvatar(Avatar, member, size) {
			return typeof Avatar === "function" && member?.bot ? h(Avatar, { bot: member.bot, size, still: true }) : null;
		}
		/** 成员的浏览器在不在用：右栏里的页面或后台页面上 agent 正在操作（用户接管着不算）。 */
		function memberBusy(session) {
			return [sideTabId(session), backgroundId(session)].some((id) => {
				const state = states.get(id);
				return state?.agentActive === true && state?.takenOver !== true;
			});
		}
		/** 成员有没有页面（右栏里的或后台的）。 */
		const memberHasPage = (session) => states.has(sideTabId(session)) || states.has(backgroundId(session));
		/** 一组成员里右栏显示哪一个：开着的里最近打开的那个；都没开就是 null。 */
		function shownMember(list) {
			let best = null;
			for (const m of list) {
				const side = sideOf(m.session);
				if (side.open && (best === null || side.at > sideOf(best.session).at)) best = m;
			}
			return best;
		}
		/**
		 * 群聊里右栏一次只显示一个成员：别的成员收起。它要是还有宿主等着回答的打开请求，就回 bindfail，宿主改开后台页面，
		 * 不让它干等到超时。
		 */
		function keepOnlyShown(list, shown) {
			for (const m of list) {
				if (m === shown || !sideOf(m.session).open) continue;
				const ask = sideOf(m.session).ask;
				if (ask !== null && !answered.has(ask.req)) {
					answered.add(ask.req);
					post({ op: "bindfail", req: ask.req, reason: "other-session" });
				}
				setSide(m.session, { open: false, ask: null });
			}
		}
		/** 用户手动打开右栏时选谁：正在用浏览器的成员，其次有页面的，都没有就第一个。 */
		function pickMember(list) {
			return list.find((m) => memberBusy(m.session)) ?? list.find((m) => memberHasPage(m.session)) ?? list[0] ?? null;
		}
		/** 跟着右栏状态和宿主报来的页面状态重画（返回一个变化计数）。 */
		function useSideRevision() {
			useSyncExternalStore(subscribeSides, () => sideRevision);
			return useSyncExternalStore(subscribe, () => stateRevision);
		}
		/**
		 * `qiao.bot.side`：Bot 页右边的浏览器栏。私聊 props `{ session, name }`（这个 Bot 的浏览器页面键、它的名字）；
		 * 群聊 `{ members: [{ session, name }] }`（各成员的页面键，和它私聊里同一个页面），一次显示一个成员，栏头可以切换。
		 * 收起时只留一个零宽的占位（用来判断这些会话在不在屏幕上）。agent 打开网页时自动弹出；Bot 在后台用着浏览器时
		 * 用户点进它的聊天也会弹出（用户自己收起过就不弹）。左边缘可以拖宽度。
		 */
		function makeBotSide(t) {
			return function BotBrowserSide(props) {
				const list = memberList(props);
				const { Avatar } = props;
				const key = list.map((m) => m.session).join("|");
				const wrap = useRef(null);
				useEffect(() => {
					const element = wrap.current;
					if (element === null) return;
					const releases = key === "" ? [] : key.split("|").map((session) => claimSide(session, element));
					return () => releases.forEach((release) => release());
				}, [key]);
				useSideRevision();
				const shown = shownMember(list);
				const state = useBrowserState(shown === null ? "" : sideTabId(shown.session));
				// 只显示一个成员。Bot 在后台用浏览器时右栏不自己弹出（§27），顶栏按钮上有个点，用户点了才打开。
				useEffect(() => {
					if (shown !== null) keepOnlyShown(list, shown);
				});
				const [width, setWidth] = useState(readSideWidth);
				// 点「关闭」先在栏头问一句（关闭 / 收起），换了成员或气泡窗收起就不问了。Esc 先取消这一问。
				const [confirming, setConfirming] = useState(false);
				const confirmingRef = useRef(false);
				confirmingRef.current = confirming;
				const shownSession = shownMember(list)?.session ?? "";
				useEffect(() => setConfirming(false), [shownSession === "" ? "" : shownSession + ":" + sideOf(shownSession).at]);
				useEffect(() => {
					const on = (pref) => {
						if (drag.current === null) setWidth(pref);
					};
					widthListeners.add(on);
					return () => widthListeners.delete(on);
				}, []);
				const drag = useRef(null);
				const startDrag = (event) => {
					if (event.button !== 0) return;
					event.preventDefault();
					const box = event.currentTarget.parentElement;
					drag.current = { x: event.clientX, width: box?.getBoundingClientRect().width ?? width };
					event.currentTarget.setPointerCapture?.(event.pointerId);
					// 原生网页不换截图，跟着宽度实时重排（换截图会被拉伸，放手才重排）。
					document.documentElement.setAttribute("data-qbr-dragging", "");
				};
				const moveDrag = (event) => {
					if (drag.current === null) return;
					setWidth(Math.max(SIDE_MIN, drag.current.width - (event.clientX - drag.current.x)));
				};
				const endDrag = () => {
					if (drag.current === null) return;
					drag.current = null;
					document.documentElement.removeAttribute("data-qbr-dragging");
					const kept = Math.max(SIDE_MIN, width);
					setWidth(kept);
					saveSideWidth(kept);
				};
				useEffect(() => () => document.documentElement.removeAttribute("data-qbr-dragging"), []);
				const collapse = () => {
					for (const m of list) setSide(m.session, { open: false, ask: null, dismissed: true });
				};
				// 气泡窗跟着顶栏按钮和窗口大小走：每帧看一眼，变了才重画。Esc 关掉。
				const [, setTick] = useState(0);
				const open = shown !== null;
				useEffect(() => {
					if (!open) return;
					let frame = 0;
					let last = "";
					const loop = () => {
						const rect = anchorOf(list)?.getBoundingClientRect();
						const next = rect ? `${rect.left},${rect.right},${rect.bottom},${window.innerWidth},${window.innerHeight}` : "none";
						if (next !== last) {
							last = next;
							setTick((n) => n + 1);
						}
						frame = requestAnimationFrame(loop);
					};
					loop();
					const onKey = (event) => {
						if (event.key !== "Escape") return;
						if (confirmingRef.current) setConfirming(false);
						else collapse();
					};
					window.addEventListener("keydown", onKey);
					return () => {
						cancelAnimationFrame(frame);
						window.removeEventListener("keydown", onKey);
					};
				}, [open, key]);
				const anchor = open ? anchorOf(list) : null;
				const place = anchor ? popoverPlace(anchor.getBoundingClientRect(), width, { width: window.innerWidth, height: window.innerHeight }, list.length) : null;
				// 气泡窗开着时把网页的大小报给宿主（窗口窄时按实际收窄后的），连同用户定的宽度。
				useEffect(() => {
					if (drag.current === null && place !== null) reportBotSize(place.width, width);
				});
				if (list.length === 0) return null;
				const label = shown === null ? "" : t("side.label", { name: shown.name });
				// 群聊成员切换：qiao-ui Segmented 的 tablist（方向键切换、多了横向滚动）；「正在用浏览器」的点挂在头像右上角。
				const switcher = shown !== null && list.length > 1 ? h("div", { className: "qbr-side-members" }, h(ui.Segmented, {
					role: "tablist",
					size: "sm",
					"aria-label": t("side.members"),
					value: shown.session,
					onChange: (session) => setSide(session, { open: true, ask: null, dismissed: false }),
					options: list.map((m) => {
						const avatar = memberAvatar(Avatar, m, 18);
						const busy = memberBusy(m.session);
						return {
							value: m.session,
							label: h("span", { className: "qbr-side-member-name" }, m.name),
							title: memberHasPage(m.session) ? t("side.label", { name: m.name }) : t("side.memberEmpty", { name: m.name }),
							icon: avatar === null && !busy ? null : h("span", { className: "qbr-side-member-icon", "data-busy": busy ? "" : void 0, "data-avatar": avatar !== null ? "" : void 0 }, avatar)
						};
					})
				})) : null;
				// 收着、开着都留一个零宽的占位：判断这些会话在不在屏幕上（claimSide）。
				const placeholder = h("div", { ref: wrap, className: "qbr-side-wrap" });
				if (shown === null || place === null) return placeholder;
				const pop = h("aside", {
					className: "qbr-pop",
					role: "dialog",
					"aria-label": label,
					style: { top: place.top, right: place.right, width: place.width, "--qbr-arrow": `${place.arrow}px` }
				}, h("div", {
					className: "qbr-side-handle",
					role: "separator",
					"aria-orientation": "vertical",
					"aria-label": t("side.resize"),
					title: t("side.resize"),
					onPointerDown: startDrag,
					onPointerMove: moveDrag,
					onPointerUp: endDrag,
					onPointerCancel: endDrag,
					onLostPointerCapture: endDrag
				}), h("div", { className: "qbr-pop-head" }, h("span", { className: "qbr-side-icon", title: label }, memberAvatar(Avatar, shown, 20) ?? h(BrowserGlyph)), confirming ? h("span", { className: "qbr-side-title qbr-close-ask", role: "alert", title: t("side.closeAsk", { name: shown.name }) }, t("side.closeAsk", { name: shown.name })) : h("span", { className: "qbr-side-title", title: state?.url || void 0 }, pageLabel(state) || label), confirming ? null : h(HeadAgentAction, { session: shown.session, t }), h(ui.Button, {
					variant: confirming ? "secondary" : "ghost",
					size: "sm",
					title: t("side.collapse"),
					icon: h(HideGlyph),
					onClick: collapse
				}, t("side.hideShort")), h(ui.Button, {
					variant: confirming ? "danger" : "ghost",
					size: "sm",
					title: t("side.close"),
					icon: h(CloseGlyph),
					onClick: () => {
						if (!confirming) {
							setConfirming(true);
							return;
						}
						setConfirming(false);
						userCloseSide(shown.session);
					}
				}, t("side.closeShort"))), switcher, h("div", { className: "qbr-side-body" }, h(SideBody, { key: shown.session, session: shown.session, name: shown.name, ask: sideOf(shown.session).ask, t })));
				return h(react.Fragment, null, placeholder, reactDom?.createPortal && typeof document !== "undefined" ? reactDom.createPortal(pop, document.body) : pop);
			};
		}
		/** 这组会话在屏幕上的顶栏按钮（气泡窗挂在它下面）。 */
		function anchorOf(list) {
			for (const m of list) {
				const element = anchors.get(m.session);
				if (onScreen(element)) return element;
			}
			return null;
		}
		/**
		 * `qiao.bot.head.tool`：Bot 顶栏上的「浏览器」开关，props `{ session, Button }`（私聊）或 `{ members, Button }`（群聊）；
		 * Button 是 Bot 顶栏的图标按钮 `{ label, pressed, dot, onClick, children }`。右栏收着、有成员正在用浏览器时按钮上有个点。
		 */
		function makeSideTool(t) {
			return function BotBrowserTool(props) {
				useSideRevision();
				const { Button } = props;
				const list = memberList(props);
				if (list.length === 0 || typeof Button !== "function") return null;
				const shown = shownMember(list);
				const busy = list.some((m) => memberBusy(m.session));
				const key = list.map((m) => m.session).join("|");
				const box = useRef(null);
				useEffect(() => {
					const element = box.current;
					if (element === null || key === "") return;
					const sessions = key.split("|");
					for (const session of sessions) anchors.set(session, element);
					setSide(sessions[0], {});
					return () => {
						for (const session of sessions) if (anchors.get(session) === element) anchors.delete(session);
					};
				}, [key]);
				// Bot 在用浏览器：地球换成 AI 的蓝紫色，呼吸光沿整个顶栏按钮的轮廓扩散。
				return h("span", { ref: box, className: "qbr-anchor", "data-busy": busy ? "" : void 0 }, h(Button, {
					label: shown !== null ? t("side.collapse") : busy ? `${t("side.open")} · ${t("side.busy")}` : t("side.open"),
					pressed: shown !== null,
					dot: false,
					onClick: () => {
						if (shown !== null) {
							for (const m of list) setSide(m.session, { open: false, ask: null, dismissed: true });
							return;
						}
						const pick = pickMember(list);
						if (pick !== null) setSide(pick.session, { open: true, ask: null, dismissed: false });
					}
				}, h(BrowserGlyph)));
			};
		}
		//#endregion
		//#region 样式
		const CSS = `
.qbr-root{height:100%;min-height:0;display:flex;flex-direction:column;flex:auto;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base)}
.qbr-toolbar{box-sizing:border-box;flex:none;display:flex;align-items:center;gap:var(--qu-s-1);height:38px;padding:5px 6px;border-bottom:1px solid var(--qu-border)}
.qbr-address{flex:auto;min-width:0}
.qbr-failure{flex:none;min-height:0;padding-top:var(--qu-s-1);padding-bottom:var(--qu-s-1)}
.qbr-progress{flex:none;height:2px;background:linear-gradient(90deg,transparent,var(--dsw-alias-state-business-primary),transparent);background-size:50% 100%;background-repeat:no-repeat;animation:qbr-progress 1.2s linear infinite}
@keyframes qbr-progress{from{background-position:-50% 0}to{background-position:150% 0}}
.qbr-viewport{box-sizing:border-box;flex:auto;min-width:0;min-height:0;display:flex;position:relative;padding:8px}
.qbr-page{flex:auto;min-width:0;min-height:0;display:flex;position:relative;border-radius:10px;overflow:hidden}
/* Windows：agent 操作时的发光画在网页四周的留白里（macOS 由原生视图画在网页边缘内侧）。蓝→紫慢慢转。
   蓝→紫是「AI 在操作」的固定识别色（和原生视图的发光同色），不随主题色变：写成 qiao-ui 的 --qu-agent-* 令牌 + 原色后备。 */
@property --qbr-turn{syntax:"<angle>";inherits:false;initial-value:0deg}
.qbr-root[data-win] .qbr-viewport[data-agent]::before{content:"";position:absolute;inset:3px;border-radius:13px;pointer-events:none;background:conic-gradient(from var(--qbr-turn),var(--qu-agent-blue, #4796E3),var(--qu-agent-violet, #9177C7),var(--qu-agent-indigo, #6C7BE0),var(--qu-agent-blue, #4796E3));filter:blur(3px);opacity:.9;animation:qbr-turn 4s linear infinite}
.qbr-root[data-win] .qbr-viewport[data-agent] .qbr-page{box-shadow:0 0 0 1px color-mix(in srgb,var(--qu-surface) 60%,transparent)}
@keyframes qbr-turn{to{--qbr-turn:360deg}}
@media (prefers-reduced-motion: reduce){.qbr-root[data-win] .qbr-viewport[data-agent]::before{animation:none}}
/* AI 的标签：淡蓝紫底，✦ 和文字用网页边缘发光的蓝→紫；AI 操作时文字的渐变慢慢流动，「接管」是蓝紫实色。 */
.qbr-agent{flex:none;display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 4px 0 8px;border:0;border-radius:12px;font:var(--dsw-font-xxxs-11);font-weight:600;white-space:nowrap;color:var(--qu-agent-text, #6E86DC);background:color-mix(in srgb,var(--qu-agent-indigo, #6C7BE0) 12%,transparent)}
.qbr-agent svg{color:var(--qu-agent-blue, #4796E3)}
.qbr-agent:not([data-state="user"]) .qbr-agent-label{color:transparent;background:linear-gradient(90deg,var(--qu-agent-blue, #4796E3),var(--qu-agent-violet, #9177C7),var(--qu-agent-blue, #4796E3)) 0 0/200% 100%;-webkit-background-clip:text;background-clip:text}
.qbr-agent[data-state="idle"]{padding-right:9px}
.qbr-agent[data-state="agent"]{box-shadow:0 0 0 .5px color-mix(in srgb,var(--qu-agent-indigo, #6C7BE0) 40%,transparent)}
.qbr-agent[data-state="agent"] .qbr-agent-label{animation:qbr-flow-bg 3s linear infinite}
@keyframes qbr-flow-bg{to{background-position:-200% 0}}
@media (prefers-reduced-motion: reduce){.qbr-agent[data-state="agent"] .qbr-agent-label{animation:none}}
.qbr-agent-action{display:inline-flex;align-items:center;gap:3px;height:18px;padding:0 8px;border:0;border-radius:9px;font:inherit;font-weight:600;cursor:pointer;color:var(--qu-agent-on, #fff);background:linear-gradient(90deg,var(--qu-agent-blue, #4796E3),var(--qu-agent-violet, #9177C7))}
.qbr-agent-action:hover{filter:brightness(1.08)}
.qbr-agent .qbr-agent-action svg{color:inherit}
/* 远程接管（§27）：中性的胶囊写着哪台设备在操作，带「收回」。 */
.qbr-agent[data-state="remote"]{text-shadow:none;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover);box-shadow:0 0 0 .5px var(--dsw-alias-border-l2)}
.qbr-agent[data-state="remote"] .qbr-agent-label{max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 用户接管后：深色（深色模式下是浅色）的「交还给 Agent」，和 AI 的彩色胶囊一眼区分开。 */
.qbr-agent[data-state="user"]{padding:0 10px 0 8px;cursor:pointer;text-shadow:none;color:var(--dsw-alias-label-primary-inverted);background:var(--dsw-alias-label-primary);box-shadow:var(--qu-shadow-card)}
.qbr-agent[data-state="user"]:hover{opacity:.88}
.qbr-agent[data-state="user"] svg{color:inherit}
.qbr-root{position:relative}
/* 接管提醒：网页上方居中的小卡片（qiao-ui 卡片的底色、圆角和阴影），宿主把它压住的那块网页挖掉。 */
.qbr-ask{position:absolute;z-index:2;top:16px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:var(--qu-s-2);max-width:calc(100% - 32px);padding:6px 6px 6px 12px;border-radius:var(--qu-r-lg, 12px);background:var(--qu-surface);box-shadow:var(--qu-shadow-card);color:var(--qu-fg);font-size:var(--qu-fs-sm);white-space:nowrap}
.qbr-ask-text{min-width:0;overflow:hidden;text-overflow:ellipsis}
.qbr-profile-button{flex:none;max-width:132px}
.qbr-profile-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qbr-profile-chevron{flex:none;display:inline-flex;color:var(--qu-subtle)}
.qbr-toolbar[data-narrow] .qbr-profile-label,.qbr-toolbar[data-narrow] .qbr-profile-chevron,.qbr-toolbar[data-narrow] .qbr-agent-label{display:none}
.qbr-toolbar[data-narrow] .qbr-profile-button{padding:0 5px}
.qbr-toolbar[data-narrow] .qbr-agent{padding-left:4px}
.qbr-avatar{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;font:var(--dsw-font-xxxs-11);font-weight:600;line-height:1;color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent)}
.qbr-profile-error{padding:4px 8px;color:var(--qu-danger-text);font-size:var(--qu-fs-xs)}
.qbr-profile-hint{margin:0;padding:2px 8px;color:var(--qu-subtle);font-size:var(--qu-fs-xs);line-height:var(--qu-lh-xs)}
.qbr-note{margin:8px 0 0;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxxs-11)}
.qbr-frozen{position:absolute;inset:0;width:100%;height:100%;object-fit:fill;pointer-events:none;user-select:none}
.qbr-start{flex:auto;display:flex;align-items:center;justify-content:center;padding:24px}
.qbr-away{position:absolute;inset:0;display:grid;place-items:center;overflow:hidden;background:var(--qu-fill)}
.qbr-away-pic{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;filter:blur(10px);transform:scale(1.06);opacity:.85;pointer-events:none;user-select:none}
.qbr-away-label{position:relative;padding:6px 14px;border-radius:999px;background:var(--qu-surface);color:var(--qu-fg);font-size:13px;box-shadow:var(--qu-shadow-card)}
.qbr-title-icon{flex:none;margin-right:4px}
.qbr-side-wrap{flex:none;width:0;min-height:0;height:100%}
/* Bot 的浏览器气泡窗（§27）：挂在顶栏地球按钮下面，箭头对着按钮；左边缘拖宽度，网页 16:9。 */
.qbr-anchor{position:relative;display:inline-flex}
.qbr-anchor[data-busy] svg{color:var(--qu-agent-indigo, #6C7BE0)}
.qbr-anchor[data-busy]::after{content:"";position:absolute;inset:0;border-radius:var(--dsw-radius-md,8px);pointer-events:none;box-shadow:0 0 0 0 color-mix(in srgb,var(--qu-agent-indigo, #6C7BE0) 45%,transparent);animation:qbr-globe-pulse 1.8s ease-out infinite}
@keyframes qbr-globe-pulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--qu-agent-indigo, #6C7BE0) 45%,transparent)}70%{box-shadow:0 0 0 6px transparent}100%{box-shadow:0 0 0 0 transparent}}
@media (prefers-reduced-motion: reduce){.qbr-anchor[data-busy]::after{animation:none}.qbr-anchor[data-busy]::after{box-shadow:0 0 0 1.5px color-mix(in srgb,var(--qu-agent-indigo, #6C7BE0) 50%,transparent)}}
.qbr-pop{position:fixed;z-index:40;box-sizing:border-box;display:flex;flex-direction:column;border:.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);box-shadow:var(--qu-shadow-pop)}
.qbr-pop::before{content:"";position:absolute;top:-6.5px;right:calc(var(--qbr-arrow) - 6px);width:12px;height:12px;transform:rotate(45deg);background:var(--dsw-alias-bg-base);border-left:.5px solid var(--dsw-alias-border-l2);border-top:.5px solid var(--dsw-alias-border-l2);border-top-left-radius:3px}
.qbr-pop-head{box-sizing:border-box;flex:none;display:flex;align-items:center;gap:6px;height:44px;padding:0 6px 0 12px;border-bottom:.5px solid var(--dsw-alias-border-l2);font:var(--dsw-font-xs-13);font-weight:600}
.qbr-pop .qbr-side-handle{left:-3px}
.qbr-pop .qbr-side-body{flex:none;border-radius:0 0 12px 12px;overflow:hidden}
.qbr-pop .qbr-root{height:auto}
.qbr-side{position:relative;box-sizing:border-box;flex:auto;display:flex;flex-direction:column;min-width:0;min-height:0;border-left:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.qbr-side-handle{position:absolute;z-index:3;top:0;bottom:0;left:-3px;width:6px;cursor:col-resize;touch-action:none}
html[data-qbr-dragging]{cursor:col-resize;user-select:none}
.qbr-side-head{box-sizing:border-box;flex:none;display:flex;align-items:center;gap:6px;min-height:60px;padding:0 8px 0 14px;border-bottom:.5px solid var(--dsw-alias-border-l2);font:var(--dsw-font-xs-13);font-weight:600}
[data-platform='darwin'] .qbr-side-head[data-window-drag]{-webkit-app-region:drag}
[data-platform='darwin'] .qbr-side-head[data-window-drag] button{-webkit-app-region:no-drag}
.qbr-side-icon{flex:none;display:inline-flex;color:var(--dsw-alias-label-secondary)}
.qbr-side-title{flex:auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.qbr-close-ask{font-weight:400;color:var(--dsw-alias-label-secondary)}
.qbr-side-body{flex:auto;min-height:0;display:flex}
/* 右栏里网页固定 16:9（和 Bot 在屏外用的一样大，§27），放在上面，下面留空。 */
.qbr-side-body .qbr-viewport{flex:none;align-items:flex-start}
.qbr-side-body .qbr-page{flex:auto;aspect-ratio:16/9}
.qbr-side-members{flex:none;padding:6px 8px;border-bottom:.5px solid var(--dsw-alias-border-l3)}
.qbr-side-member-name{display:inline-block;max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom}
/* 「正在用浏览器」的点：有头像时挂在头像右上角，没头像时单独一个点。 */
.qbr-side-member-icon{position:relative;display:inline-flex;align-items:center;justify-content:center;min-width:6px}
.qbr-side-member-icon[data-busy]::before{content:"";position:absolute;z-index:1;width:6px;height:6px;border-radius:50%;background:linear-gradient(135deg,var(--qu-agent-blue, #4796E3),var(--qu-agent-violet, #9177C7))}
.qbr-side-member-icon:not([data-avatar])[data-busy]::before{position:static;display:block}
.qbr-side-member-icon[data-avatar][data-busy]::before{top:-2px;right:-2px;box-shadow:0 0 0 1.5px var(--qu-surface)}
`;
		function installCss() {
			if (document.getElementById("dsh-qiao-browser-css") !== null) return;
			const style = document.createElement("style");
			style.id = "dsh-qiao-browser-css";
			style.textContent = CSS;
			document.head.appendChild(style);
		}
		//#endregion
		/** Required services: the locale runtime, the UI slot registry and the right sidebar. */
		const inject = [
			"locale",
			"slots",
			"sidebarRight",
			"sidebarRightTabs"
		];
		const BROWSER_ID = "dsh-qiao-browser";
		const BROWSER_KIND = "browser";
		/**
		 * 右侧栏的「浏览器」标签类型（dsh 自带的 ui-sidebar-browser 只在 Desktop 配置里开，Qiao 用的 web 配置里没有）。
		 * 只在 macOS 的 Qiao 里注册：页面由宿主的原生 WKWebView 显示。
		 * @param ctx - client cordis context.
		 */
		//#region 扩展页卡片
		/** 内置浏览器的图标（20 格线性）：一个带标题栏的窗口。 */
		function WindowIcon() {
			return h("svg", { width: 20, height: 20, viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinejoin: "round", "aria-hidden": true }, h("rect", { x: 2.5, y: 3.5, width: 15, height: 13, rx: 2.5 }), h("path", { d: "M2.5 7.5h15" }), h("circle", { cx: 5.2, cy: 5.5, r: .5, fill: "currentColor", stroke: "none" }), h("circle", { cx: 7, cy: 5.5, r: .5, fill: "currentColor", stroke: "none" }));
		}
		/**
		 * 「扩展」页「能力」分区里的「内置浏览器」卡（dsh-qiao-extensions 的 `qiao.extensions.ability` slot，排在「外置浏览器」前面）：
		 * 状态、能做什么、有哪些 profile。只在有内置浏览器的 macOS 上注册。
		 */
		function makeExtensionCard(t) {
			return function BuiltinBrowserItem({ view, Card, Dialog, Status }) {
				const list = useProfiles();
				const [open, setOpen] = useState(false);
				if (view !== "card") return null;
				const status = list.supported ? t("ext.ready", { count: Math.max(list.profiles.length, 1) }) : t("ext.unsupported");
				return h(react.Fragment, null, h(Card, {
					icon: h(WindowIcon),
					title: t("ext.title"),
					status,
					tone: "ok",
					onOpen: () => setOpen(true)
				}), open ? h(Dialog, { t, title: t("ext.title"), onClose: () => setOpen(false) }, h("p", null, t("ext.intro")), h("p", null, t("ext.summary")), h("p", null, t("ext.open")), h(Status, { tone: "ok", text: status })) : null);
			};
		}
		//#endregion
		function apply(ctx) {
			if (!nativeAvailable()) return;
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-browser: dictionaries");
			const t = ctx.locale.bind(NS);
			installCss();
			ctx.effect(() => {
				// Windows：先让 Wails 的 ExecJS 能在这个页面上执行（见 postWindows 上的说明）。
				if (WINDOWS) windowsRuntimeReady();
				// 新的页面：上一个页面留下的原生视图都不要了（dsh 重启、页面刷新）。
				post({ op: "reset" });
				window.__qiaoBrowserEmit = receive;
				const opener = agentOpener(ctx.sidebarRight);
				window.__qiaoBrowserAgentOpen = opener;
				window.__qiaoBrowserRevive = reviveView;
				const closer = agentCloser(ctx.sidebarRight);
				window.__qiaoBrowserAgentClose = closer;
				window.__qiaoBrowserProfiles = receiveProfiles;
				post({ op: "profiles" });
				// Bot 的后台页面按气泡窗里网页的大小开（§27）：宿主记着上次的，启动时交回来（这里不先报默认的，免得盖掉）。
				reportedSize = "";
				window.__qiaoBrowserBotSize = receiveBotSize;
				// Bot 聊天里的浏览器交接卡（dsh-qiao-bot 的 HandoffCard）：打开这个 Bot 的右栏并接管，或交还。
				const onHandoff = (event) => handOff(event.detail?.session);
				const onHandback = (event) => handBack(event.detail?.session);
				window.addEventListener("qiao:browser:handoff", onHandoff);
				window.addEventListener("qiao:browser:handback", onHandback);
				// Bot 聊天里点的网页链接（设置为「应用内侧边栏」时）：开在 Bot 页右栏里就 preventDefault，告诉 dsh-qiao-bot 不用系统浏览器了。
				const onOpenLink = (event) => {
					const detail = event.detail;
					if (openInBotSide(detail?.url, { profile: detail?.profile, create: detail?.create })) event.preventDefault();
				};
				window.addEventListener("qiao:browser:open", onOpenLink);
				// 宿主：用户交还了一个 agent 停下等着的标签（browser_agent.go handedBack）。Bot 模式由 dsh-qiao-bot 去告诉那个 Bot。
				const resume = (info) => window.dispatchEvent(new CustomEvent("qiao:browser:resume", { detail: { session: info?.session, view: info?.view } }));
				window.__qiaoBrowserResume = resume;
				return () => {
					if (window.__qiaoBrowserEmit === receive) delete window.__qiaoBrowserEmit;
					if (window.__qiaoBrowserAgentOpen === opener) delete window.__qiaoBrowserAgentOpen;
					if (window.__qiaoBrowserRevive === reviveView) delete window.__qiaoBrowserRevive;
					if (window.__qiaoBrowserAgentClose === closer) delete window.__qiaoBrowserAgentClose;
					if (window.__qiaoBrowserProfiles === receiveProfiles) delete window.__qiaoBrowserProfiles;
					window.removeEventListener("qiao:browser:handoff", onHandoff);
					window.removeEventListener("qiao:browser:handback", onHandback);
					window.removeEventListener("qiao:browser:open", onOpenLink);
					if (window.__qiaoBrowserResume === resume) delete window.__qiaoBrowserResume;
					post({ op: "reset" });
				};
			}, "qiao-browser: host channel");
			ctx.inject(["shortcuts"], (scope) => {
				scope.effect(() => scope.shortcuts.register({
					id: "browser.new",
					label: () => t("guide.title"),
					aliases: ["browser", "new browser tab"],
					defaults: { "web:macos": {
						code: "KeyT",
						modifiers: ["primary"]
					} },
					regions: [
						"page",
						"editable",
						"terminal"
					],
					modals: [],
					resolve: ({ target: element }) => {
						const target = ctx.sidebarRight.commandTarget(element);
						if (target === void 0) return {
							status: "blocked",
							reason: t("shortcut.noSession")
						};
						return {
							status: "handled",
							run: () => ctx.sidebarRight.openTabFromTarget(BROWSER_KIND, target)
						};
					}
				}), "qiao-browser: shortcut");
			});
			ctx.effect(() => ctx.sidebarRightTabs.register({
				id: BROWSER_ID,
				kind: BROWSER_KIND,
				multiple: true,
				keepMounted: true,
				title: () => t("type.label"),
				guide: [{
					id: "new",
					commandId: "browser.new",
					// 排在 dsh 侧边对话（40）后面（用户 12-15）。
					order: 45,
					title: () => t("guide.title"),
					description: () => t("guide.description"),
					icon: primitives.GuideArtworkBrowser
				}]
			}), "qiao-browser: tab type");
			ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
				name: "sidebar.right.pane.tab",
				key: BROWSER_ID,
				locale: NS
			}, BrowserBody));
			// Bot 模式：Bot 聊天页的右栏和顶栏开关（dsh-qiao-bot 留的位置）。
			ctx.slots.inject(SIDE_SLOT, () => ctx.slots.register({ name: SIDE_SLOT, locale: NS }, makeBotSide(t)));
			ctx.slots.inject(SIDE_TOOL_SLOT, () => ctx.slots.register({ name: SIDE_TOOL_SLOT, locale: NS }, makeSideTool(t)));
			ctx.slots.inject("qiao.extensions.ability", () => ctx.slots.register({
				name: "qiao.extensions.ability",
				id: "qiao-browser",
				order: -10,
				label: () => t("ext.title"),
				locale: NS
			}, makeExtensionCard(t)));
			ctx.slots.inject("sidebar.right.pane.tab.title", () => ctx.slots.register({
				name: "sidebar.right.pane.tab.title",
				key: BROWSER_ID,
				locale: NS
			}, BrowserTitle));
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.__test = { receiveProfiles, lastProfiles, userCloseSide, viewId, tabIdOf, receiveBotSize, readSideWidth, popoverPlace, botPageSize, useNativePlacement,
			DICTS,
			resolveInput,
			receive,
			states,
			lastUrls,
			openers,
			snapshotters,
			placers,
			parseColor,
			maskOver,
			agentTabs,
			agentOpener,
			agentCloser,
			sideTabId,
			backgroundId,
			sideOf,
			setSide,
			sides,
			claimSide,
			starters,
			openInBotSide,
			loaders,
			pendingLoads,
			anchors,
			memberList,
			shownMember,
			keepOnlyShown,
			pickMember,
			receiveProfiles,
			profileName,
			getProfiles: () => profileList
		};
		return module.exports;
	}
});
