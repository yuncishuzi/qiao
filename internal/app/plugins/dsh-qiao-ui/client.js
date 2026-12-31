window.__ModuleLoader__.load({
	id: "dsh-qiao-ui",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		const react = require("react");
		const reactDom = require("react-dom");
		const scope = {};
		(function (globalThis, module) {
/*
 * qiao-ui 组件库（React）。
 *
 * 和 Element / Naive UI 一样：组件集中在这里，外观全在 tokens.css + components.css，
 * 使用方只传 props（variant / size / tone …），不写样式。
 *
 *   const ui = createQiaoUI(React, ReactDOM);
 *   h(ui.Button, { variant: "primary", onClick }, "保存")
 *
 * 这个文件不依赖构建：预览页直接 <script> 引入；scripts/build.mjs 把它连同 CSS
 * 包成 dsh 插件格式的 dist/client.js。
 */
(function (root) {
	"use strict";

	function createQiaoUI(React, ReactDOM) {
		const h = React.createElement;
		const { useState, useEffect, useLayoutEffect, useRef, useCallback, useId, useMemo, Fragment } = React;

		const ThemeContext = React.createContext(null);

		/* ------------------------------------------------------------ locale */

		/**
		 * 组件自带文案。dsh 插件里：
		 *   ctx.locale.register(ui.LOCALE_NS, ui.DICTS);
		 *   ui.setTranslator(ctx.locale.bind(ui.LOCALE_NS));
		 * 单独使用：ui.setLocale("en")。所有文案也都能用对应 prop 覆盖。
		 */
		const LOCALE_NS = "qiaoUI";
		const DICTS = {
			zh: {
				loading: "加载中",
				cancel: "取消",
				confirm: "确定",
				close: "关闭",
				back: "返回",
				search: "搜索",
				select: "请选择",
				remove: "移除",
				more: "更多",
				copy: "复制",
				copied: "已复制",
				copyFailed: "复制失败",
				expand: "展开",
				collapse: "收起",
				noMatch: "没有匹配项",
				dropTitle: "拖文件到这里，或",
				dropAction: "选择文件",
				dropActive: "松开即可添加",
				uploadFailed: "上传失败",
				retry: "重试",
				tagPlaceholder: "输入后按回车",
				stepDone: "已完成",
				stepCurrent: "进行中",
				stepError: "出错",
				carousel: "轮播",
				slideRole: "幻灯片",
				slide: "第 {i} 项，共 {n} 项",
				prevSlide: "上一项",
				nextSlide: "下一项",
				whatsNew: "新功能介绍",
				"resize": "拖动调整高度",
				"palette.cocoa": "巧克力",
				"palette.blue": "湛蓝",
				"palette.ink": "墨黑",
				"palette.sandal": "檀",
				"palette.iris": "靛蓝",
				"palette.plum": "绛紫",
				"palette.pink": "玫红",
				"palette.amber": "琥珀",
				"palette.cyan": "青蓝",
				"palette.green": "翠绿",
				mode: "明暗",
				motion: "动效",
				"motion.reduced": "减少",
				"motion.full": "完整",
				"mode.light": "浅色",
				"mode.dark": "深色",
				"mode.system": "跟随系统",
				themeColor: "主题色",
				typeToConfirm: "输入「{text}」以确认",
				copyManual: "手动复制",
				copyManualKey: "已选中，按 {key} 复制",
				copyManualTouch: "已选中，长按复制",
				clear: "清空",
				// gap-layout
				resizeWidth: "拖动调整宽度",
				tableEmpty: "暂无数据",
				breadcrumb: "路径",
				breadcrumbMore: "显示被折叠的路径",
				// gap-menu
				menu: "菜单",
				gotIt: "知道了"
			},
			en: {
				loading: "Loading",
				cancel: "Cancel",
				confirm: "OK",
				close: "Close",
				back: "Back",
				search: "Search",
				select: "Select",
				remove: "Remove",
				more: "More",
				copy: "Copy",
				copied: "Copied",
				copyFailed: "Couldn't copy",
				expand: "Show more",
				collapse: "Show less",
				noMatch: "No matches",
				dropTitle: "Drop files here, or",
				dropAction: "choose files",
				dropActive: "Release to add",
				uploadFailed: "Upload failed",
				retry: "Retry",
				tagPlaceholder: "Type and press Enter",
				stepDone: "Done",
				stepCurrent: "In progress",
				stepError: "Error",
				carousel: "Carousel",
				slideRole: "slide",
				slide: "{i} of {n}",
				prevSlide: "Previous",
				nextSlide: "Next",
				whatsNew: "What's new",
				"resize": "Drag to resize",
				"palette.cocoa": "Cocoa",
				"palette.blue": "Blue",
				"palette.ink": "Ink",
				"palette.sandal": "Sandalwood",
				"palette.iris": "Indigo",
				"palette.plum": "Plum",
				"palette.pink": "Pink",
				"palette.amber": "Amber",
				"palette.cyan": "Cyan",
				"palette.green": "Green",
				mode: "Appearance",
				motion: "Motion",
				"motion.reduced": "Reduced",
				"motion.full": "Full",
				"mode.light": "Light",
				"mode.dark": "Dark",
				"mode.system": "System",
				themeColor: "Theme color",
				typeToConfirm: "Type \u201c{text}\u201d to confirm",
				copyManual: "Copy manually",
				copyManualKey: "Selected \u2014 press {key} to copy",
				copyManualTouch: "Selected \u2014 long-press to copy",
				clear: "Clear",
				// gap-layout
				resizeWidth: "Drag to resize width",
				tableEmpty: "No data",
				breadcrumb: "Breadcrumb",
				breadcrumbMore: "Show hidden path",
				// gap-menu
				menu: "Menu",
				gotIt: "Got it"
			}
		};
		function detectLang() {
			const l = (typeof document !== "undefined" && document.documentElement.lang) || (typeof navigator !== "undefined" && navigator.language) || "zh";
			return /^zh/i.test(l) ? "zh" : "en";
		}
		const localeStore = { lang: detectLang(), t: null, subs: new Set() };
		function fmt(str, params) {
			return params ? String(str).replace(/\{(\w+)\}/g, (m, k) => (params[k] != null ? params[k] : m)) : str;
		}
		/** 组件库内部取文案：先问宿主的翻译函数，没有或返回原 key 时用自带词典。 */
		function translate(key, params) {
			if (localeStore.t) {
				const r = localeStore.t(key, params);
				if (typeof r === "string" && r && r !== key && r !== LOCALE_NS + "." + key) return r;
			}
			const dict = DICTS[localeStore.lang] || DICTS.zh;
			return fmt(dict[key] != null ? dict[key] : DICTS.zh[key] != null ? DICTS.zh[key] : key, params);
		}
		function emitLocale() {
			localeStore.subs.forEach((f) => f());
		}
		/** 往组件库词典里加词（移动端组件、扩展组件用）：addDicts({ zh: {...}, en: {...} })。 */
		function addDicts(more) {
			for (const lang in more) DICTS[lang] = Object.assign(DICTS[lang] || {}, more[lang]);
			emitLocale();
		}
		/** 单独使用时切语言："zh" | "en"。 */
		function setLocale(lang) {
			localeStore.lang = DICTS[lang] ? lang : "en";
			emitLocale();
		}
		/** 接宿主翻译函数（dsh 的 ctx.locale.bind(LOCALE_NS)）；传 null 取消。 */
		function setTranslator(fn) {
			localeStore.t = fn || null;
			emitLocale();
		}
		/** 宿主切了语言但翻译函数没变时，调它让组件重新取文案。 */
		function refreshLocale() {
			emitLocale();
		}
		function getLocale() {
			return localeStore.lang;
		}
		/** 组件里用：const t = useT(); 语言变化时组件会重渲染。 */
		function useT() {
			const [, force] = useState(0);
			useEffect(() => {
				const f = () => force((x) => x + 1);
				localeStore.subs.add(f);
				return () => localeStore.subs.delete(f);
			}, []);
			return translate;
		}

		/* ------------------------------------------------------------ utils */

		function cx() {
			let out = "";
			for (let i = 0; i < arguments.length; i++) {
				const v = arguments[i];
				if (v) out += (out ? " " : "") + v;
			}
			return out;
		}
		/** 布尔 prop → data 属性（true 时出现，false 时不出现）。 */
		function flag(v) {
			return v ? "" : undefined;
		}
		/** 输入法正在组字（Safari 里组字结束那一下 keyCode 是 229）。 */
		function composing(e) {
			return !!((e.nativeEvent && e.nativeEvent.isComposing) || e.isComposing || e.keyCode === 229);
		}
		function setRef(r, el) {
			if (typeof r === "function") r(el);
			else if (r) r.current = el;
		}
		/** 点在输入框外壳的空白处时把焦点给输入框（外壳是 div，不是 label：label 会把点击转给里面第一个按钮）。 */
		function focusInner(e, inputRef) {
			if (e.target.closest && e.target.closest("button,a,input,textarea,select,[role=button]")) return;
			e.preventDefault();
			if (inputRef.current && !inputRef.current.disabled) inputRef.current.focus();
		}
		/** 元素当前动画的总时长（毫秒）；没有动画或减少动效时接近 0。 */
		function animMs(el) {
			if (!el || typeof getComputedStyle !== "function") return 0;
			const cs = getComputedStyle(el);
			if (!cs.animationName || cs.animationName === "none") return 0;
			const toMs = (v) => (/ms$/.test(v) ? parseFloat(v) : parseFloat(v) * 1000) || 0;
			const d = cs.animationDuration.split(",").map(toMs);
			const l = cs.animationDelay.split(",").map(toMs);
			return Math.max.apply(null, d.map((x, i) => x + (l[i] || 0)));
		}
		/**
		 * 进场 / 退场：show 变 false 时先保持挂载、把 data-state 设成 closed 让 CSS 播退场动画，
		 * 播完（animationend 或按动画时长兜底）再卸载。ref 指向播退场动画的元素。
		 * 返回 { mounted, state: "open" | "closed" }。
		 */
		/**
		 * 退场期间冻结显示用的 props：打开时记下最新一份，关上后（退场动画里）一直用最后那份。
		 * 调用方常在关闭时顺手清掉状态（side、标题、内容），不冻结的话退场会变成另一个样子。
		 */
		function useFrozen(open, props) {
			const last = useRef(props);
			if (open) last.current = props;
			return open ? props : last.current;
		}

		function usePresence(show, ref) {
			const [mounted, setMounted] = useState(!!show);
			const [leaving, setLeaving] = useState(false);
			useLayoutEffect(() => {
				if (show) {
					setMounted(true);
					setLeaving(false);
				} else if (mounted) setLeaving(true);
			}, [show]); // eslint-disable-line
			useEffect(() => {
				if (!leaving) return undefined;
				const el = ref && ref.current;
				const done = () => {
					setLeaving(false);
					setMounted(false);
				};
				const ms = animMs(el);
				if (!el || ms < 20) {
					done();
					return undefined;
				}
				const timer = setTimeout(done, ms + 60);
				const onEnd = (e) => {
					if (e.target === el) done();
				};
				el.addEventListener("animationend", onEnd);
				return () => {
					clearTimeout(timer);
					el.removeEventListener("animationend", onEnd);
				};
			}, [leaving]); // eslint-disable-line
			return { mounted: !!show || mounted, state: show ? "open" : "closed" };
		}
		function portal(node) {
			if (typeof document === "undefined") return null;
			return ReactDOM.createPortal(node, document.body);
		}
		/** 受控 / 非受控两用。 */
		function useControllable(value, defaultValue, onChange) {
			const [inner, setInner] = useState(defaultValue);
			const controlled = value !== undefined;
			const current = controlled ? value : inner;
			const set = useCallback(
				(next) => {
					if (!controlled) setInner(next);
					if (onChange) onChange(next);
				},
				[controlled, onChange]
			);
			return [current, set];
		}
		/** 点外面 / 按 Esc / 焦点移出时关闭；onDismiss(reason)：reason 为 "outside" | "escape" | "blur"。 */
		function useDismiss(open, refs, onDismiss, holdEscape) {
			const cb = useRef(onDismiss);
			cb.current = onDismiss;
			const hold = useRef(holdEscape);
			hold.current = holdEscape;
			useEffect(() => {
				if (!open) return undefined;
				const token = {};
				dismissStack.push(token);
				const within = (t) => refs.some((r) => r.current && t && r.current.contains && r.current.contains(t));
				// 子菜单挂在 body 上，带 data-qu-owner（父菜单项的 id）；顺着这条链找回来的也算在里面
				// 浮层里再开的浮层（Popover 里的 Select 选项列表）也挂在 body 上：顺着 layerRegistry 找到它的锚点，锚点在里面就算在里面
				const inside = (t) => {
					if (within(t)) return true;
					let el = t && t.closest ? t.closest("[data-qu-owner]") : null;
					for (let guard = 0; el && guard < 8; guard++) {
						const owner = document.getElementById(el.getAttribute("data-qu-owner"));
						if (!owner) break;
						if (within(owner)) return true;
						el = owner.closest("[data-qu-owner]");
					}
					let node = t;
					for (let guard = 0; node && guard < 8; guard++) {
						const layer = layerOf(node);
						if (!layer) return false;
						const a = layer.anchor.current;
						if (!a || !a.nodeType) return false;
						if (within(a)) return true;
						node = a;
					}
					return false;
				};
				function onDown(e) {
					if (!inside(e.target)) cb.current("outside");
				}
				function onKey(e) {
					if (e.key === "Escape") {
						// 叠着开了几层时只收最上面那层
						if (dismissStack[dismissStack.length - 1] !== token) return;
						// 有子菜单开着时 Esc 只收子菜单（子菜单自己的监听会处理）
						if (hold.current && hold.current()) return;
						e.stopPropagation();
						cb.current("escape");
					}
				}
				// Tab 等把焦点移到浮层和锚点之外时也收起
				function onFocus(e) {
					if (!inside(e.target)) cb.current("blur");
				}
				document.addEventListener("pointerdown", onDown, true);
				document.addEventListener("keydown", onKey, true);
				document.addEventListener("focusin", onFocus, true);
				return () => {
					const i = dismissStack.indexOf(token);
					if (i >= 0) dismissStack.splice(i, 1);
					document.removeEventListener("pointerdown", onDown, true);
					document.removeEventListener("keydown", onKey, true);
					document.removeEventListener("focusin", onFocus, true);
				};
			}, [open]); // eslint-disable-line
		}
		/** 开着的 useDismiss，后开的在上面（Esc 只给最上面那层）。 */
		const dismissStack = [];
		/** 开着的 Popover：{ pop, anchor }（都是 ref）。用来判断「点在浮层里再开的浮层上」算不算点在外面。 */
		const layerRegistry = [];
		function layerOf(node) {
			for (let i = layerRegistry.length - 1; i >= 0; i--) {
				const p = layerRegistry[i].pop.current;
				if (p && p.contains(node)) return layerRegistry[i];
			}
			return null;
		}
		function useLayerRegistry(open, popRef, anchorRef) {
			useEffect(() => {
				if (!open) return undefined;
				const entry = { pop: popRef, anchor: anchorRef || { current: null } };
				layerRegistry.push(entry);
				return () => {
					const i = layerRegistry.indexOf(entry);
					if (i >= 0) layerRegistry.splice(i, 1);
				};
			}, [open]); // eslint-disable-line
		}

		/* 浮层能放的范围：可见视口（visualViewport：手机软键盘弹起时会变矮）减去安全区（刘海、Home 条）和 8px 边距。 */
		let safeCache = null;
		function safeInsets() {
			if (safeCache) return safeCache;
			const zero = { top: 0, right: 0, bottom: 0, left: 0 };
			if (typeof document === "undefined" || !document.body || typeof getComputedStyle !== "function") return zero;
			const probe = document.createElement("div");
			probe.setAttribute("aria-hidden", "true");
			probe.style.cssText =
				"position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
				"padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)";
			document.body.appendChild(probe);
			const cs = getComputedStyle(probe);
			safeCache = { top: parseFloat(cs.paddingTop) || 0, right: parseFloat(cs.paddingRight) || 0, bottom: parseFloat(cs.paddingBottom) || 0, left: parseFloat(cs.paddingLeft) || 0 };
			probe.remove();
			// 转屏后安全区会变
			const reset = () => {
				safeCache = null;
				window.removeEventListener("resize", reset);
				window.removeEventListener("orientationchange", reset);
			};
			window.addEventListener("resize", reset);
			window.addEventListener("orientationchange", reset);
			return safeCache;
		}
		function viewportBox(margin) {
			const m = margin == null ? 8 : margin;
			const s = safeInsets();
			const vv = typeof window !== "undefined" ? window.visualViewport : null;
			const top = vv ? vv.offsetTop : 0;
			const left = vv ? vv.offsetLeft : 0;
			const w = vv ? vv.width : window.innerWidth;
			const hh = vv ? vv.height : window.innerHeight;
			return { top: top + Math.max(m, s.top), left: left + Math.max(m, s.left), right: left + w - Math.max(m, s.right), bottom: top + hh - Math.max(m, s.bottom) };
		}
		/**
		 * 算浮层位置。r：锚点矩形；pw / ph：浮层的自然宽高。
		 * side：bottom（默认）| top | left | right，放不下就翻到对面；两边都放不下时放在空间大的一边并返回 maxHeight（只对上下）。
		 * align：start | end | center（沿着边对齐）。返回 { top, left, side, maxHeight? }。
		 */
		function placeBox(r, pw, ph, opts) {
			const o = opts || {};
			const gap = o.gap == null ? 6 : o.gap;
			const box = o.box || viewportBox();
			const align = o.align || "start";
			let side = o.side || "bottom";
			const out = {};
			if (side === "left" || side === "right") {
				const roomR = box.right - (r.right + gap);
				const roomL = r.left - gap - box.left;
				if (side === "right" ? pw > roomR && roomL > roomR : pw > roomL && roomR > roomL) side = side === "right" ? "left" : "right";
				out.left = side === "right" ? r.right + gap : r.left - gap - pw;
				out.left = Math.min(Math.max(box.left, out.left), Math.max(box.left, box.right - pw));
				let top = align === "end" ? r.bottom - ph : align === "start" ? r.top : r.top + r.height / 2 - ph / 2;
				out.top = Math.min(Math.max(box.top, top), Math.max(box.top, box.bottom - ph));
			} else {
				const below = box.bottom - (r.bottom + gap);
				const above = r.top - gap - box.top;
				const want = side === "top" ? above : below;
				const other = side === "top" ? below : above;
				let h = ph;
				if (ph > want) {
					if (ph <= other) side = side === "top" ? "bottom" : "top";
					else {
						if (other > want) side = side === "top" ? "bottom" : "top";
						h = Math.max(0, Math.max(want, other));
						out.maxHeight = h;
					}
				}
				out.top = side === "bottom" ? r.bottom + gap : r.top - gap - h;
				let left = align === "end" ? r.right - pw : align === "center" ? r.left + r.width / 2 - pw / 2 : r.left;
				out.left = Math.min(Math.max(box.left, left), Math.max(box.left, box.right - pw));
			}
			out.side = side;
			return out;
		}
		/** 浮层的自然高度：先摘掉上次算出来的 maxHeight 再量，量完放回去（同步完成，不会闪）。 */
		function naturalSize(p) {
			if (!p.hasAttribute("data-qu-clamp")) return { w: p.offsetWidth, h: p.offsetHeight };
			const prev = p.style.maxHeight;
			p.style.maxHeight = p.getAttribute("data-qu-base-max") || "";
			const size = { w: p.offsetWidth, h: p.offsetHeight };
			p.style.maxHeight = prev;
			return size;
		}
		/**
		 * 浮层贴着锚点放，放不下就翻到另一边（side：bottom 默认 | top）；两边都放不下放在空间大的一边、限高滚动。
		 * 范围是可见视口减安全区（软键盘弹起时跟着变）；浮层内容变了大小会重新放。返回 style（多一个 side 字段，用前去掉）。
		 */
		function usePlacement(open, anchorRef, popRef, placement, matchWidth, side) {
			const [style, setStyle] = useState({ top: -9999, left: -9999 });
			useLayoutEffect(() => {
				if (!open) return undefined;
				let frame = 0;
				function place() {
					const a = anchorRef.current;
					const p = popRef.current;
					if (!a || !p) return;
					const r = a.getBoundingClientRect();
					const box = viewportBox();
					const nat = naturalSize(p);
					const pw = matchWidth ? Math.max(r.width, nat.w) : nat.w;
					const ph = nat.h;
					if (placement === "side") {
						// 子菜单：贴在父菜单项右边，放不下翻到左边；上沿和父项对齐（减去浮层内边距）
						let left = r.right + 2;
						if (left + pw > box.right) left = Math.max(box.left, r.left - pw - 2);
						const top = Math.min(Math.max(box.top, r.top - 6), Math.max(box.top, box.bottom - ph));
						setStyle({ top, left });
						return;
					}
					const pos = placeBox(r, pw, ph, { side: side === "top" ? "top" : "bottom", align: placement === "end" ? "end" : "start", box });
					const next = { top: pos.top, left: pos.left, minWidth: matchWidth ? r.width : undefined, side: pos.side };
					if (pos.maxHeight != null) next.maxHeight = pos.maxHeight;
					setStyle((prev) =>
						prev.top === next.top && prev.left === next.left && prev.minWidth === next.minWidth && prev.side === next.side && prev.maxHeight === next.maxHeight ? prev : next
					);
				}
				const later = () => {
					cancelAnimationFrame(frame);
					frame = requestAnimationFrame(place);
				};
				place();
				window.addEventListener("resize", place);
				window.addEventListener("scroll", place, true);
				const vv = window.visualViewport;
				if (vv) {
					vv.addEventListener("resize", place);
					vv.addEventListener("scroll", place);
				}
				// 内容变了（异步加载、展开确认块）重新放
				const ro = typeof ResizeObserver === "function" && popRef.current ? new ResizeObserver(later) : null;
				if (ro) ro.observe(popRef.current);
				return () => {
					cancelAnimationFrame(frame);
					if (ro) ro.disconnect();
					window.removeEventListener("resize", place);
					window.removeEventListener("scroll", place, true);
					if (vv) {
						vv.removeEventListener("resize", place);
						vv.removeEventListener("scroll", place);
					}
				};
			}, [open, placement, matchWidth, side]); // eslint-disable-line
			return style;
		}

		/* ------------------------------------------------------------ icons */

		// 图标都从 Lucide 取（https://lucide.dev，ISC 许可，经 icones / Iconify 原样拿，24 网格、原线宽 2）。12-05 起原来 16 格手画的那批也换成了 Lucide
		// （LP：四边留白 2 缩到和原来一样大，线宽 2.625 = 显示成 16px 时 1.5）；品牌标志（Apple / Windows / Android）Lucide 没有，还是自画的。
		const LP = { vb: 24, sw: 2.625, pad: 2 };
		// 文件卡的大文件图标：不要留白，框到 Lucide file 的外沿（4..20 × 2..22），把 32×36 的位置撑满，类型字（DOCX…）压在下半截
		const FILE_CARD_BOX = "2.5 1.5 19 21";
		// 以前补的那批：
		// 路径照抄 Lucide 源码 SVG，opts.vb = 24、sw = 2.25（显示成 16px 时等于 1.5，和自画的一样粗）。
		function icon(paths, opts) {
			const o = opts || {};
			const vb = o.vb || 16;
			// opts.pad：四边留白（viewBox 往外扩），画满格子的图标（Lucide 有些画到 2..22）缩到和别的图标一样大
			const pad = o.pad || 0;
			const box = -pad + " " + -pad + " " + (vb + 2 * pad) + " " + (vb + 2 * pad);
			function Icon(props) {
				// qu-icon：手机样式按它统一屏幕上的线宽（mobile/base.css --qum-icon-stroke，0.18.19）
				const cls = props && props.className ? "qu-icon " + props.className : "qu-icon";
				return h(
					"svg",
					Object.assign(
						{
							viewBox: box,
							width: 16,
							height: 16,
							fill: "none",
							stroke: "currentColor",
							strokeWidth: o.sw || 1.5,
							strokeLinecap: "round",
							strokeLinejoin: "round",
							"aria-hidden": true
						},
						props,
						{ className: cls }
					),
					paths.map((d, i) => (typeof d === "string" ? h("path", { key: i, d }) : h(d[0], Object.assign({ key: i }, d[1]))))
				);
			}
			// gap-global：DOM 版（dom.icon）照着同一份路径画
			Icon.paths = paths;
			Icon.sw = o.sw || 1.5;
			Icon.vb = vb;
			Icon.box = box;
			return Icon;
		}
		const Icons = {
			Check: icon(["M20 6L9 17l-5-5"], LP), // lucide:check
			Minus: icon(["M5 12h14"], LP), // lucide:minus
			Close: icon(["M18 6L6 18M6 6l12 12"], LP), // lucide:x
			ChevronDown: icon(["m6 9l6 6l6-6"], LP), // lucide:chevron-down
			ChevronRight: icon(["m9 18l6-6l-6-6"], LP), // lucide:chevron-right
			ChevronLeft: icon(["m15 18l-6-6l6-6"], LP), // lucide:chevron-left
			ChevronUp: icon(["m18 15l-6-6l-6 6"], LP), // lucide:chevron-up
			ArrowUp: icon(["m5 12l7-7l7 7m-7 7V5"], LP), // lucide:arrow-up
			ArrowDown: icon(["M12 5v14m7-7l-7 7l-7-7"], LP), // lucide:arrow-down
			ArrowRight: icon(["M5 12h14m-7-7l7 7l-7 7"], LP), // lucide:arrow-right
			Plus: icon(["M5 12h14m-7-7v14"], LP), // lucide:plus
			Menu: icon(["M4 5h16M4 12h16M4 19h16"], LP), // lucide:menu
			ListChecks: icon(["M13 5h8m-8 7h8m-8 7h8M3 17l2 2l4-4M3 7l2 2l4-4"], LP), // lucide:list-checks
			Text: icon(["M15 18H3M17 6H3m18 6H3"], LP), // lucide:text
			Grip: icon([["circle", { cx: 9, cy: 12, r: 1 }], ["circle", { cx: 9, cy: 5, r: 1 }], ["circle", { cx: 9, cy: 19, r: 1 }], ["circle", { cx: 15, cy: 12, r: 1 }], ["circle", { cx: 15, cy: 5, r: 1 }], ["circle", { cx: 15, cy: 19, r: 1 }]], LP), // lucide:grip-vertical
			Search: icon(["m21 21l-4.34-4.34", ["circle", { cx: 11, cy: 11, r: 8 }]], LP), // lucide:search
			Info: icon([["circle", { cx: 12, cy: 12, r: 10 }], "M12 16v-4m0-4h.01"], LP), // lucide:info
			Warn: icon(["m21.73 18l-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3M12 9v4m0 4h.01"], LP), // lucide:triangle-alert（Iconify: triangle-exclamation-point）
			Ok: icon([["circle", { cx: 12, cy: 12, r: 10 }], "m16 9l-5.5 5.5L8 12"], LP), // lucide:circle-check
			Error: icon([["circle", { cx: 12, cy: 12, r: 10 }], "m15 9l-6 6m0-6l6 6"], LP), // lucide:circle-x
			More: icon([["circle", { cx: 12, cy: 12, r: 1 }], ["circle", { cx: 19, cy: 12, r: 1 }], ["circle", { cx: 5, cy: 12, r: 1 }]], LP), // lucide:ellipsis
			Settings: icon(["M9.671 4.136a2.34 2.34 0 0 1 4.659 0a2.34 2.34 0 0 0 3.319 1.915a2.34 2.34 0 0 1 2.33 4.033a2.34 2.34 0 0 0 0 3.831a2.34 2.34 0 0 1-2.33 4.033a2.34 2.34 0 0 0-3.319 1.915a2.34 2.34 0 0 1-4.659 0a2.34 2.34 0 0 0-3.32-1.915a2.34 2.34 0 0 1-2.33-4.033a2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915", ["circle", { cx: 12, cy: 12, r: 3 }]], LP), // lucide:settings
			Trash: icon(["M10 11v6m4-6v6m5-11v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"], LP), // lucide:trash-2（Iconify: trash）
			Edit: icon(["M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497zM15 5l4 4"], LP), // lucide:pencil
			Copy: icon([["rect", { width: 14, height: 14, x: 8, y: 8, rx: 2, ry: 2 }], "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"], LP), // lucide:copy
			External: icon(["M15 3h6v6m-11 5L21 3m-3 10v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"], LP), // lucide:external-link
			Folder: icon(["M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"], LP), // lucide:folder
			File: icon(["M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z", "M14 2v5a1 1 0 0 0 1 1h5"], LP), // lucide:file
			User: icon(["M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2", ["circle", { cx: 12, cy: 7, r: 4 }]], LP), // lucide:user
			Bell: icon(["M10.268 21a2 2 0 0 0 3.464 0m-10.47-5.674A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"], LP), // lucide:bell
			Sparkle: icon(["M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"], LP), // lucide:sparkle
			Refresh: icon(["M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8", "M21 3v5h-5"], LP), // lucide:rotate-cw
			Download: icon(["M12 15V3m9 12v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10l5 5l5-5"], LP), // lucide:download
			Upload: icon(["M12 3v12m5-7l-5-5l-5 5m14 7v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"], LP), // lucide:upload
			Link: icon(["m11 6l1.5-1.5a5 5 0 0 1 8.415 3.51A5 5 0 0 1 19.5 11.5L18 13m-5 5l-1.5 1.5a5 5 0 0 1-8.415-3.51A5 5 0 0 1 4.5 12.5L6 11m3 4l6-6"], LP), // lucide:link
			Lock: icon([["rect", { width: 18, height: 11, x: 3, y: 11, rx: 2, ry: 2 }], "M7 11V7a5 5 0 0 1 10 0v4"], LP), // lucide:lock
			Globe: icon([["circle", { cx: 12, cy: 12, r: 10 }], "M12 2a14.5 14.5 0 0 0 0 20a14.5 14.5 0 0 0 0-20M2 12h20"], LP), // lucide:globe
			Moon: icon(["M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"], LP), // lucide:moon
			Sun: icon([["circle", { cx: 12, cy: 12, r: 4 }], "M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32l1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"], LP), // lucide:sun
			// 以下来自 Lucide（ISC）：puzzle、play
			Plugin: icon(["M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z"], LP), // 画满 24 格，和别的一样留白（12-05）
			Play: icon(["M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"], { vb: 24, sw: 2.25 }),
			// 知识库（Lucide library-big，ISC）：书架上一排书，其中一本斜放。和「数据库」（token 统计用）分开（用户 12-03）
			Library: icon([["rect", { width: 8, height: 18, x: 3, y: 3, rx: 1 }], "M7 3v18", "M20.4 18.9c.2.5-.1 1.1-.6 1.3l-1.9.7c-.5.2-1.1-.1-1.3-.6L11.1 5.1c-.2-.5.1-1.1.6-1.3l1.9-.7c.5-.2 1.1.1 1.3.6Z"], { vb: 24, sw: 2.25 })
		};
		// 知识库常用：数据库（库）、文档、浏览（看原件）、图层（版本）、图钉、打开的文件夹
		Object.assign(Icons, {
			Database: icon([["ellipse", { cx: 12, cy: 5, rx: 9, ry: 3 }], "M3 5v14a9 3 0 0 0 18 0V5", "M3 12a9 3 0 0 0 18 0"], LP), // lucide:database
			Doc: icon(["M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z", "M14 2v5a1 1 0 0 0 1 1h5M10 9H8m8 4H8m8 4H8"], LP), // lucide:file-text
			Browse: icon(["M2.062 12.348a1 1 0 0 1 0-.696a10.75 10.75 0 0 1 19.876 0a1 1 0 0 1 0 .696a10.75 10.75 0 0 1-19.876 0", ["circle", { cx: 12, cy: 12, r: 3 }]], LP), // lucide:eye
			Layers: icon(["M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z", "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12", "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"], LP), // lucide:layers
			Pin: icon(["M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4a1 1 0 0 1 1 1z"], LP), // lucide:pin
			FolderOpen: icon(["m6 14l1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"], LP), // lucide:folder-open
			// 设备 / 平台 / 官网卖点用（site-kit）
			Phone: icon([["rect", { width: 12, height: 20, x: 6, y: 2, rx: 2, ry: 2 }], "M12 18h.01"], LP), // lucide:smartphone
			Laptop: icon(["M18 5a2 2 0 0 1 2 2v8.526a2 2 0 0 0 .212.897l1.068 2.127a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45l1.068-2.127A2 2 0 0 0 4 15.526V7a2 2 0 0 1 2-2zm2.054 10.987H3.946"], LP), // lucide:laptop
			Cloud: icon(["M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9"], LP), // lucide:cloud
			Send: icon(["M10.03 15.76a3 3 0 0 0-1.8-1.8l-5.71-2.08a1 1 0 0 1 .1-1.8l17-7a1 1 0 0 1 1.3 1.3l-7 17a1 1 0 0 1-1.86-.04zM20.7 3.3L9.34 14.66"], LP), // lucide:send
			Users: icon(["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 3.128a4 4 0 0 1 0 7.744M22 21v-2a4 4 0 0 0-3-3.87", ["circle", { cx: 9, cy: 7, r: 4 }]], LP), // lucide:users
			Clock: icon([["circle", { cx: 12, cy: 12, r: 10 }], "M12 6v6l4 2"], LP), // lucide:clock
			Chat: icon(["M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092a10 10 0 1 0-4.777-4.719"], LP), // lucide:message-circle
			Video: icon(["m16 13l5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5", ["rect", { width: 14, height: 12, x: 2, y: 6, rx: 2 }]], LP), // lucide:video
			Mic: icon(["M12 19v3m7-12v2a7 7 0 0 1-14 0v-2", ["rect", { width: 6, height: 13, x: 9, y: 2, rx: 3 }]], LP), // lucide:mic
			Shield: icon(["M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z", "m9 12l2 2l4-4"], LP), // lucide:shield-check
			Server: icon([["rect", { width: 20, height: 8, x: 2, y: 2, rx: 2, ry: 2 }], ["rect", { width: 20, height: 8, x: 2, y: 14, rx: 2, ry: 2 }], "M6 6h.01M6 18h.01"], LP), // lucide:server
			Key: icon(["m2 21l9.6-9.6m-4.1 4.1l2.3 2.3a1 1 0 0 1 0 1.4l-2.1 2.1a1 1 0 0 1-1.4 0L4 19", ["circle", { cx: 15.5, cy: 7.5, r: 5.5 }]], LP), // lucide:key
			Box: icon(["M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z", "m3.3 7l8.7 5l8.7-5M12 22V12"], LP), // lucide:box
			Crop: icon(["M6 2v14a2 2 0 0 0 2 2h14", "M18 22V8a2 2 0 0 0-2-2H2"], LP), // lucide:crop
			Hand: icon(["M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2m0 4V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2m0 4.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8", "M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"], LP), // lucide:hand
			// 平台标识（下载区）：单色跟文字色；Apple 是实心剪影，其余是轮廓
			Apple: icon([["path", { d: "M11.2 8.6c0-1.4 1.1-2.1 1.2-2.1-.7-1-1.7-1.1-2.1-1.1-.9-.1-1.7.5-2.2.5-.5 0-1.1-.5-1.9-.5-1 0-1.9.6-2.4 1.5-1 1.8-.3 4.4.7 5.8.5.7 1 1.5 1.8 1.4.7 0 1-.5 1.9-.5s1.1.5 1.9.4c.8 0 1.3-.7 1.7-1.4.5-.8.7-1.5.8-1.6-.1 0-1.4-.6-1.4-2.4z", fill: "currentColor", stroke: "none", transform: "translate(8 8.4) scale(1.18) translate(-8 -8)" }], ["path", { d: "M9.8 4.1c.4-.5.7-1.2.6-1.9-.6 0-1.3.4-1.7.9-.4.4-.7 1.1-.6 1.8.6 0 1.3-.3 1.7-.8z", fill: "currentColor", stroke: "none", transform: "translate(8 8.4) scale(1.18) translate(-8 -8)" }]]),
			Windows: icon(["M2.5 2.5h4.75v4.75H2.5z", "M8.75 2.5h4.75v4.75H8.75z", "M2.5 8.75h4.75v4.75H2.5z", "M8.75 8.75h4.75v4.75H8.75z"]),
			Android: icon(["M3 12a5 5 0 0 1 10 0z", "M5.25 7.75 4 5.75M10.75 7.75 12 5.75", ["circle", { cx: 6, cy: 9.75, r: 0.6 }], ["circle", { cx: 10, cy: 9.75, r: 0.6 }]]),
			// 设置行用（开机启动、明暗、主题色、文字、代码、终端、界面大小、快捷键、回车发送、性能、热力图、帮助改善）
			Power: icon(["M12 2v10m6.4-5.4a9 9 0 1 1-12.77.04"], LP), // lucide:power
			Contrast: icon([["circle", { cx: 12, cy: 12, r: 10 }], "M12 18a6 6 0 0 0 0-12z"], LP), // lucide:contrast
			Palette: icon(["M12 22a1 1 0 0 1 0-20a10 9 0 0 1 10 9a5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z", ["circle", { cx: 13.5, cy: 6.5, r: 0.5 }], ["circle", { cx: 17.5, cy: 10.5, r: 0.5 }], ["circle", { cx: 6.5, cy: 12.5, r: 0.5 }], ["circle", { cx: 8.5, cy: 7.5, r: 0.5 }]], LP), // lucide:palette
			Type: icon(["M12 4v16M4 7V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v2M9 20h6"], LP), // lucide:type
			Code: icon(["m16 18l6-6l-6-6M8 6l-6 6l6 6"], LP), // lucide:code
			Terminal: icon(["m7 11l2-2l-2-2m4 6h4", ["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2, ry: 2 }]], LP), // lucide:square-terminal
			ZoomIn: icon([["circle", { cx: 11, cy: 11, r: 8 }], "m21 21l-4.35-4.35M11 8v6m-3-3h6"], LP), // lucide:zoom-in
			Keyboard: icon(["M10 8h.01M12 12h.01M14 8h.01M16 12h.01M18 8h.01M6 8h.01M7 16h10m-9-4h.01", ["rect", { width: 20, height: 16, x: 2, y: 4, rx: 2 }]], LP), // lucide:keyboard
			Enter: icon(["M20 4v7a4 4 0 0 1-4 4H4", "m9 10l-5 5l5 5"], LP), // lucide:corner-down-left
			Gauge: icon(["m12 14l4-4M3.34 19a10 10 0 1 1 17.32 0"], LP), // lucide:gauge
			Grid: icon([["rect", { width: 7, height: 7, x: 3, y: 3, rx: 1 }], ["rect", { width: 7, height: 7, x: 14, y: 3, rx: 1 }], ["rect", { width: 7, height: 7, x: 14, y: 14, rx: 1 }], ["rect", { width: 7, height: 7, x: 3, y: 14, rx: 1 }]], LP), // lucide:layout-grid
			Heart: icon(["M2 9.5a5.5 5.5 0 0 1 9.591-3.676a.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"], LP), // lucide:heart
			EyeOff: icon(["M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575a1 1 0 0 1 0 .696a10.8 10.8 0 0 1-1.444 2.49m-6.41-.679a3 3 0 0 1-4.242-4.242", "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151a1 1 0 0 1 0-.696a10.75 10.75 0 0 1 4.446-5.143M2 2l20 20"], LP), // lucide:eye-off
			ImageOff: icon(["m2 2l20 20M10.41 10.41a2 2 0 1 1-2.83-2.83m5.92 5.92L6 21m12-9l3 3", "M3.59 3.59A2 2 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59M21 15V5a2 2 0 0 0-2-2H9"], LP), // lucide:image-off
			WifiOff: icon(["M12 20h.01M8.5 16.429a5 5 0 0 1 7 0M5 12.859a10 10 0 0 1 5.17-2.69m8.83 2.69a10 10 0 0 0-2.007-1.523M2 8.82a15 15 0 0 1 4.177-2.643M22 8.82a15 15 0 0 0-11.288-3.764M2 2l20 20"], LP) // lucide:wifi-off
		});
		// 手机 App 用到的（G10，同手机原来的线条图标，24 网格；线宽 2.25 = 显示成 16px 时 1.5，和上面一样粗）
		const L = { vb: 24, sw: 2.25 };
		const dotFill = { fill: "currentColor", stroke: "none" };
		Object.assign(Icons, {
			// lucide:message-circle-plus 原样（原来自画的尾巴和气泡接处有折角，线细了看着皱，用户 12-05）；pad 2 缩到和别的图标一样大
			NewChat: icon(["M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092a10 10 0 1 0-4.777-4.719", "M8 12h8m-4-4v8"], LP),
			Scan: icon(["M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M4 12h16"], L),
			Sliders: icon(["M4 8h9M17 8h3M4 16h3M11 16h9", ["circle", { cx: 15, cy: 8, r: 2.2 }], ["circle", { cx: 9, cy: 16, r: 2.2 }]], L),
			Quote: icon(["M10 7.5H7A2.5 2.5 0 0 0 4.5 10v2.5H9V17H4.5", "M19.5 7.5h-3A2.5 2.5 0 0 0 14 10v2.5h4.5V17H14"], L),
			Stop: icon([["rect", { x: 6.5, y: 6.5, width: 11, height: 11, rx: 2 }]], L),
			StopFill: icon([["rect", Object.assign({ x: 5.5, y: 5.5, width: 13, height: 13, rx: 3 }, dotFill)]], L),
			Tasks: icon(["M4 6.5l1.6 1.6L8.6 5M4 12.5l1.6 1.6 3-3.1M4 18.5h4M12.5 6.5h7.5M12.5 12.5h7.5M12.5 18.5h7.5"], L),
			Chart: icon(["M5 20V10M12 20V4M19 20v-7"], L),
			Bot: icon([["rect", { x: 5, y: 7.5, width: 14, height: 11, rx: 3 }], "M12 7.5V4.5M3 12.5v2M21 12.5v2", ["circle", Object.assign({ cx: 9.5, cy: 13, r: 1 }, dotFill)], ["circle", Object.assign({ cx: 14.5, cy: 13, r: 1 }, dotFill)]], L),
			Swap: icon(["M7 7h11l-3-3M17 17H6l3 3"], L),
			UserOff: icon([["circle", { cx: 10, cy: 8, r: 3.5 }], "M3.5 19.5c.6-3.4 3.2-5.5 6.5-5.5 1.2 0 2.3.3 3.2.8M15.5 15.5l4 4M19.5 15.5l-4 4"], L),
			LogOut: icon(["M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l-4-4 4-4M6 12h10"], L),
			Motion: icon(["M4 16c3-7 9-9 16-9", ["circle", Object.assign({ cx: 7.5, cy: 18.5, r: 1.2 }, dotFill)], ["circle", Object.assign({ cx: 12, cy: 18.5, r: 1.2 }, dotFill)]], L),
			Share: icon(["M12 15V3M7.5 7.5 12 3l4.5 4.5", "M5 12v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"], L),
			Feedback: icon(["M5 18.5V7a2.5 2.5 0 0 1 2.5-2.5h9A2.5 2.5 0 0 1 19 7v6.5a2.5 2.5 0 0 1-2.5 2.5H9l-4 2.5Z", "M9 9.5h6M9 12.5h4"], L),
			Handset: icon(["M8.6 3.8 6 4.4c-1 .3-1.7 1.3-1.5 2.4.9 6.3 5.4 10.8 11.7 11.7 1.1.2 2.1-.5 2.4-1.5l.6-2.6a1.2 1.2 0 0 0-.7-1.4l-2.7-1.2a1.2 1.2 0 0 0-1.4.3l-1 1.2a9.6 9.6 0 0 1-4.2-4.2l1.2-1a1.2 1.2 0 0 0 .3-1.4L9.9 4.5a1.2 1.2 0 0 0-1.3-.7Z"], L),
			Mail: icon([["rect", { x: 3.5, y: 5.5, width: 17, height: 13, rx: 2.5 }], "m4.5 7.5 7.5 5.5 7.5-5.5"], L),
			Image: icon([["rect", { x: 4, y: 5, width: 16, height: 14, rx: 2.5 }], ["circle", { cx: 9, cy: 10, r: 1.6 }], "m4.5 17 4.5-4.5 3 3 2.5-2.5 5 4.5"], L),
			Camera: icon(["M4 8.5A2 2 0 0 1 6 6.5h2l1.5-2h5l1.5 2h2a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z", ["circle", { cx: 12, cy: 12.5, r: 3.5 }]], L),
			Face: icon(["M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2", "M9 9.5v1M15 9.5v1M12 9.5v3.5h-1M9.5 15.5c1.4 1.2 3.6 1.2 5 0"], L),
			ThumbUp: icon(["M7 10v12", "M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"], LP), // 画满 24 格，留白（12-05）
			ThumbDown: icon(["M17 14V2", "M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"], LP), // 画满 24 格，留白（12-05）
			Fingerprint: icon(["M7.5 5.6A8 8 0 0 1 20 12.2M4.4 9.2A8 8 0 0 0 4 12v1.5M8 19.5c.9-1.7 1.4-3.6 1.4-5.6V12a2.6 2.6 0 0 1 5.2 0v1M12 12v2c0 2.9-.8 5.6-2.2 7.9M14.6 16.5c-.2 1.7-.7 3.3-1.4 4.7M17.7 13.5v1c0 1.6-.2 3.1-.6 4.5M6.4 16.9A11 11 0 0 0 6.7 14v-2a5.3 5.3 0 0 1 8.7-4"], L)
		});

		/* ------------------------------------------------------------ Spinner */

		/** 全库唯一的转圈。size（px，默认 14）；带 children 时圆环和文字排一行：h(Spinner, null, "正在读取…")。 */
		function Spinner(props) {
			const t = useT();
			const size = props.size || 14;
			if (props.children != null && props.children !== false)
				return h(
					"span",
					{ className: cx("qu-spin-text", props.className), style: props.style, role: "status" },
					h("span", { className: "qu-spinner", style: { width: size, height: size }, "aria-hidden": true }),
					h("span", null, props.children)
				);
			return h("span", { className: cx("qu-spinner", props.className), style: Object.assign({ width: size, height: size }, props.style), role: "status", "aria-label": props.label || t("loading") });
		}

		/**
		 * 一块区域的加载：loading 时在区域里居中转圈（等 delay 毫秒才出现，默认 300，快的加载不闪），完成后显示 children。
		 * label：转圈旁的文字（默认「加载中」）；minHeight：加载时区域的最小高度（默认 120）。
		 */
		function Loading(props) {
			const t = useT();
			const { loading, delay = 300, label, minHeight = 120, size = 18, className, style, children } = props;
			const [show, setShow] = useState(loading && delay <= 0);
			useEffect(() => {
				if (!loading) {
					setShow(false);
					return undefined;
				}
				if (delay <= 0) {
					setShow(true);
					return undefined;
				}
				const timer = setTimeout(() => setShow(true), delay);
				return () => clearTimeout(timer);
			}, [loading, delay]);
			if (!loading) return children == null ? null : h(Fragment, null, children);
			return h("div", { className: cx("qu-loading", className), style: Object.assign({ minHeight }, style), "aria-busy": true }, show ? h(Spinner, { size }, label || t("loading")) : null);
		}
		/** 下拉列表里的「加载中」一行（Select / Combobox 共用）。 */
		function menuLoadingRow(t) {
			return h("div", { key: "__loading", className: "qu-menu-loading" }, h(Spinner, { size: 12 }, t("loading")));
		}

		/* ------------------------------------------------------------ Button */

		/**
		 * variant: primary | secondary（默认）| ghost | danger | danger-soft
		 * size: md（32，默认）| sm（28）| lg（44，只给官网 / 引导页这类营销页的主按钮，插件界面不要用）
		 * icon: 左侧图标元素；只有 icon 没有 children 时自动变成方形图标按钮（记得给 aria-label）
		 * pressed: 切换按钮（可取消的胶囊）—— 写 aria-pressed，各 variant 都有按下样式
		 * href (+ download / target / rel): 渲染成 <a>，外观不变；disabled 时去掉 href、aria-disabled
		 * variant "on-media": 压在照片 / 视频 / 网页上的毛玻璃按钮（读 --qu-media-glass / --qu-on-media）
		 */
		const Button = React.forwardRef(function Button(props, ref) {
			const { variant = "secondary", size = "md", tone, icon: ic, iconRight, loading, block, round, className, children, type = "button", disabled, pressed, href, ...rest } = props;
			const iconOnly = ic && (children === undefined || children === null || children === false);
			const isLink = href != null;
			return h(
				isLink ? "a" : "button",
				Object.assign({}, rest, {
					ref,
					type: isLink ? undefined : type,
					href: isLink && !disabled ? href : undefined,
					className: cx("qu-btn", className),
					"data-variant": variant,
					"data-size": size,
					// tone="primary"：图标 / 文字用主题色（secondary 的发送钮）
					"data-tone": tone || undefined,
					"data-icon-only": flag(iconOnly),
					"data-block": flag(block),
					"data-round": flag(round),
					"data-loading": flag(loading),
					disabled: isLink ? undefined : disabled || undefined,
					"aria-disabled": isLink && disabled ? true : rest["aria-disabled"],
					tabIndex: isLink && disabled ? -1 : rest.tabIndex,
					"aria-pressed": pressed !== undefined ? !!pressed : rest["aria-pressed"],
					"aria-busy": loading || undefined
				}),
				loading ? h(Spinner, { size: size === "sm" || size === "toolbar" || size === "xs" || size === "xxs" ? 12 : 14 }) : ic,
				iconOnly ? null : h(Fragment, null, children),
				iconRight || null
			);
		});

		/**
		 * 图标按钮：带 tooltip 的方形 ghost 按钮。label 同时做 aria-label 和提示。
		 * size: md（32）| sm（28）| xs（22）| xxs（20）；pressed：开关态（aria-pressed）；variant "on-media"：压在照片 / 网页上。
		 * pressedTone: "primary"：ghost 按下时浅主题色底 + 主题色图标（默认中性灰底）。
		 */
		const IconButton = React.forwardRef(function IconButton(props, ref) {
			const { label, icon: ic, variant = "ghost", size = "md", shortcut, tooltip = true, pressedTone, ...rest } = props;
			// pressedTone: "primary"：ghost 的按下态（pressed）用浅主题色底 + 主题色图标，不用中性灰底（标注开关这类）
			const btn = h(Button, Object.assign({ ref, variant, size, icon: ic, "aria-label": label, "data-pressed-tone": pressedTone === "primary" ? "primary" : undefined }, rest));
			return tooltip ? h(Tooltip, { content: label, shortcut, nativeTitle: tooltip === "native" }, btn) : btn;
		});

		/**
		 * 分体按钮：左边是按钮本身，右边一个小箭头打开菜单，两段在一个外框里（中间一条细线）。
		 * 用在「点一下切换、箭头里换选项」的地方：比如发布平台（点了要不要发这个平台，箭头里换账号）。
		 * props：children；onClick；pressed（切换按钮的按下态，整个外框一起变）；check（按下时右下角出一个勾，表示「选上了」）；
		 * items / onSelect / placement / width（交给 Dropdown；没有 items 就只是一个按钮）；menuLabel（箭头的读屏文字和悬停提示）；
		 * size："md" | "sm"（默认 sm）；variant："primary"（主按钮的样子，比如「开始」「发布」带几种开始方式）；disabled；title；className。
		 */
		function SplitButton(props) {
			const { children, onClick, pressed, check, items, onSelect, placement = "end", width, menuLabel, size = "sm", variant, disabled, title, className } = props;
			const hasMenu = Array.isArray(items) && items.filter(Boolean).length > 0;
			return h(
				"span",
				{ className: cx("qu-split", className), "data-size": size === "md" ? "md" : "sm", "data-variant": variant === "primary" ? "primary" : undefined, "data-pressed": flag(pressed), "data-menu": flag(hasMenu), "data-disabled": flag(disabled) },
				h("button", { type: "button", className: "qu-split-main", "aria-pressed": pressed === undefined ? undefined : !!pressed, disabled, title, onClick }, children),
				hasMenu
					? h(Dropdown, {
						placement,
						width,
						items,
						onSelect,
						trigger: h("button", { type: "button", className: "qu-split-menu", "aria-label": menuLabel, title: menuLabel, disabled }, h(Icons.ChevronDown))
					})
					: null,
				pressed && check ? h("span", { className: "qu-split-check", "aria-hidden": true }, h(Icons.Check)) : null
			);
		}
		function ButtonGroup(props) {
			return h("div", { className: cx("qu-btn-group", props.className), style: Object.assign({ display: "inline-flex", gap: 8, alignItems: "center" }, props.style) }, props.children);
		}

		/* ------------------------------------------------------------ Input */

		/**
		 * size: md（32，默认）| sm（28）| lg（44，大字，给命令面板 / 搜索页）
		 * variant: "borderless" —— 没有边框、底色和聚焦光圈，嵌在面板顶上（⌘K）
		 */
		const Input = React.forwardRef(function Input(props, ref) {
			const { size = "md", variant, prefix, suffix, invalid, className, style, disabled, onValueChange, onChange, ...rest } = props;
			const inner = useRef(null);
			return h(
				"div",
				{ className: cx("qu-input", className), style, "data-size": size, "data-variant": variant || undefined, "aria-invalid": invalid || undefined, "data-disabled": flag(disabled), onMouseDown: (e) => focusInner(e, inner) },
				prefix ? h("span", { className: "qu-input-affix" }, prefix) : null,
				h(
					"input",
					Object.assign({}, rest, {
						ref: (el) => {
							inner.current = el;
							setRef(ref, el);
						},
						disabled,
						"aria-invalid": invalid || undefined,
						onChange: (e) => {
							if (onChange) onChange(e);
							if (onValueChange) onValueChange(e.target.value);
						}
					})
				),
				suffix ? h("span", { className: "qu-input-affix" }, suffix) : null
			);
		});

		/**
		 * 搜索框。有字时右边出现清空按钮（clearable，默认开；自己传了 suffix 时默认关），
		 * 点了清空 → 触发一次普通的 onChange / onValueChange("")，再调 onClear()，焦点回到输入框。
		 */
		const SearchInput = React.forwardRef(function SearchInput(props, ref) {
			const t = useT();
			const { clearable, onClear, clearLabel, suffix, onChange, size, ...rest } = props;
			const inner = useRef(null);
			const controlled = props.value !== undefined;
			const [own, setOwn] = useState(props.defaultValue != null ? String(props.defaultValue) : "");
			const text = controlled ? String(props.value == null ? "" : props.value) : own;
			const canClear = (clearable !== undefined ? clearable : !suffix) && text !== "" && !props.disabled && !props.readOnly;
			const clear = () => {
				const el = inner.current;
				if (!el) return;
				// 走原生 setter + input 事件，受控 / 非受控都按一次正常输入处理
				const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
				setter.call(el, "");
				el.dispatchEvent(new Event("input", { bubbles: true }));
				el.focus();
				if (onClear) onClear();
			};
			const clearBtn = canClear
				? h(IconButton, { size: size === "lg" ? "sm" : "xs", tooltip: false, className: "qu-input-clear", label: clearLabel || t("clear"), icon: h(Icons.Close), onMouseDown: (e) => e.preventDefault(), onClick: clear })
				: null;
			return h(
				Input,
				Object.assign({ prefix: h(Icons.Search), type: "search", placeholder: t("search") }, rest, {
					ref: (el) => {
						inner.current = el;
						setRef(ref, el);
					},
					size,
					suffix: suffix || clearBtn ? h(Fragment, null, clearBtn, suffix || null) : undefined,
					onChange: (e) => {
						if (!controlled) setOwn(e.target.value);
						if (onChange) onChange(e);
					}
				})
			);
		});

		/**
		 * 拖动改尺寸的抓手。放在 position: relative 的容器里，贴容器的一条边；容器悬停时才显出来。
		 * edge: "top"（往上拖变高，适合贴底的输入框）| "bottom" 改高度；"left"（往左拖变宽，适合靠右的侧栏）| "right" 改宽度。
		 * targetRef：要改尺寸的元素（默认是抓手的父元素）。
		 * min / max：像素，max 默认视口高（左右边时视口宽）的 60%。height / width：初始尺寸（像素），不传按元素当前尺寸。
		 * onResize(px)：松手、键盘调整后回调，方便业务存起来；双击复原时回调 null。
		 * 键盘：聚焦后 ↑↓（左右边时 ←→）每次 16px，Home / End 到最小 / 最大。
		 * onResizing(px)：拖动途中每动一下都回调（键盘调整、双击复原也会回调一次，复原时是 null），方便旁边的区域同步让位。
		 * cssVar：把当前尺寸（"320px"）写进这个 CSS 变量，如 "--bot-side-w"；复原时删掉。写在 cssVarRef 指的元素上，默认写在 target 上。
		 *   给了 cssVar 时初始尺寸（height / width）也会写进去。
		 */
		function ResizeHandle(props) {
			const { targetRef, edge = "bottom", min = 48, max, height, width, onResize, onResizing, cssVar, cssVarRef, label, className } = props;
			const t = useT();
			const self = useRef(null);
			const [now, setNow] = useState(null);
			const horiz = edge === "left" || edge === "right";
			const prop = horiz ? "width" : "height";
			const initial = horiz ? width : height;
			const target = () => (targetRef && targetRef.current) || (self.current && self.current.parentElement);
			const maxPx = () => (typeof max === "number" ? max : Math.round((horiz ? window.innerWidth : window.innerHeight) * 0.6));
			const clamp = (v) => Math.max(min, Math.min(maxPx(), Math.round(v)));
			const apply = (v, live) => {
				const el = target();
				if (!el) return;
				if (v == null) el.style.removeProperty(prop);
				else el.style[prop] = v + "px";
				if (cssVar) {
					const host = (cssVarRef && cssVarRef.current) || el;
					if (v == null) host.style.removeProperty(cssVar);
					else host.style.setProperty(cssVar, v + "px");
				}
				setNow(v);
				if (live && onResizing) onResizing(v);
			};
			useLayoutEffect(() => {
				if (typeof initial === "number") apply(clamp(initial));
			}, [initial]); // eslint-disable-line
			const current = () => {
				const el = target();
				return el ? el.getBoundingClientRect()[prop] : min;
			};
			const onPointerDown = (e) => {
				if (e.button !== 0) return;
				e.preventDefault();
				const el = e.currentTarget;
				el.setPointerCapture(e.pointerId);
				const start = horiz ? e.clientX : e.clientY;
				const startSize = current();
				const dir = edge === "top" || edge === "left" ? -1 : 1;
				let last = startSize;
				document.documentElement.setAttribute("data-qu-resizing", horiz ? "x" : "");
				el.setAttribute("data-dragging", "");
				const move = (ev) => {
					const v = clamp(startSize + dir * ((horiz ? ev.clientX : ev.clientY) - start));
					if (v === last) return;
					last = v;
					apply(v, true);
				};
				const up = () => {
					el.removeEventListener("pointermove", move);
					el.removeEventListener("pointerup", up);
					el.removeEventListener("pointercancel", up);
					document.documentElement.removeAttribute("data-qu-resizing");
					el.removeAttribute("data-dragging");
					if (onResize) onResize(last);
				};
				el.addEventListener("pointermove", move);
				el.addEventListener("pointerup", up);
				el.addEventListener("pointercancel", up);
			};
			const onKeyDown = (e) => {
				const keys = { top: ["ArrowUp", "ArrowDown"], bottom: ["ArrowDown", "ArrowUp"], left: ["ArrowLeft", "ArrowRight"], right: ["ArrowRight", "ArrowLeft"] }[edge] || ["ArrowDown", "ArrowUp"];
				let v = null;
				if (e.key === keys[0]) v = current() + 16;
				else if (e.key === keys[1]) v = current() - 16;
				else if (e.key === "Home") v = min;
				else if (e.key === "End") v = maxPx();
				if (v == null) return;
				e.preventDefault();
				v = clamp(v);
				apply(v, true);
				if (onResize) onResize(v);
			};
			const onDoubleClick = () => {
				apply(null, true);
				if (onResize) onResize(null);
			};
			return h(
				"div",
				{
					ref: self,
					className: cx("qu-resize", className),
					"data-edge": edge,
					role: "separator",
					"aria-orientation": horiz ? "vertical" : "horizontal",
					"aria-label": label || t(horiz ? "resizeWidth" : "resize"),
					"aria-valuemin": min,
					"aria-valuemax": maxPx(),
					"aria-valuenow": Math.round(now == null ? current() : now),
					tabIndex: 0,
					onPointerDown,
					onMouseDown: (e) => e.stopPropagation(),
					onKeyDown,
					onDoubleClick
				},
				h("span", { className: "qu-resize-bar", "aria-hidden": true })
			);
		}

		/** 多行输入。resizable: true | "bottom" | "top"，悬停时在那条边出现抓手拖动改高度；minHeight / maxHeight / onResize 同 ResizeHandle。 */
		const Textarea = React.forwardRef(function Textarea(props, ref) {
			const { invalid, className, style, rows = 3, onValueChange, onChange, disabled, resizable, minHeight, maxHeight, height, onResize, ...rest } = props;
			const inner = useRef(null);
			const edge = resizable === "top" ? "top" : resizable ? "bottom" : null;
			return h(
				"div",
				{ className: cx("qu-input", className), style, "data-multiline": "", "data-resizable": edge || undefined, "aria-invalid": invalid || undefined, "data-disabled": flag(disabled), onMouseDown: (e) => focusInner(e, inner) },
				edge && !disabled ? h(ResizeHandle, { targetRef: inner, edge, min: minHeight || 64, max: maxHeight, height, onResize }) : null,
				h(
					"textarea",
					Object.assign({}, rest, {
						ref: (el) => {
							inner.current = el;
							setRef(ref, el);
						},
						rows,
						disabled,
						onChange: (e) => {
							if (onChange) onChange(e);
							if (onValueChange) onValueChange(e.target.value);
						}
					})
				)
			);
		});

		/** 表单项：只有标签和错误，不放说明文字。 */
		function Field(props) {
			const auto = useId();
			const only = React.Children.count(props.children) === 1 && React.isValidElement(props.children) ? props.children : null;
			const id = props.htmlFor || (only && only.props.id) || auto;
			const child = only && !only.props.id && !props.htmlFor ? React.cloneElement(only, { id }) : props.children;
			return h(
				"div",
				{ className: cx("qu-field", props.className), style: props.style },
				props.label ? h("label", { className: "qu-field-label", htmlFor: id }, props.label) : null,
				child,
				props.error ? h("div", { className: "qu-field-error", role: "alert" }, props.error) : null
			);
		}

		/* ------------------------------------------------------------ Popover 基础 */

		function Popover(props) {
			const { open, anchorRef, onClose, placement = "start", side, matchWidth, className, children, role = "menu", style, autoFocus, holdEscape, popRef: popRefProp, ...rest } = props;
			const popRef = useRef(null);
			// 回调 ref 要稳定：每次渲染换一个会让 React 先置 null 再设回去，中间（子孙 autoFocus 时）点外面判断会认不出浮层
			const extRef = useRef(popRefProp);
			extRef.current = popRefProp;
			const attachPop = useCallback((el) => {
				popRef.current = el;
				setRef(extRef.current, el);
			}, []);
			const placed = usePlacement(open, anchorRef, popRef, placement, matchWidth, side);
			const { side: placedSide, ...pos } = placed;
			// 放不下时算出来的限高，和调用方给的 maxHeight 取小
			if (pos.maxHeight != null && style && typeof style.maxHeight === "number" && style.maxHeight < pos.maxHeight) delete pos.maxHeight;
			const finalStyle = Object.assign({}, pos, style);
			if (pos.maxHeight != null) finalStyle.maxHeight = pos.maxHeight;
			useDismiss(open, [popRef, anchorRef], onClose, holdEscape);
			useLayerRegistry(open, popRef, anchorRef);
			// 打开期间主题变了（<html> 上的 data-qu-mode / palette 跟随系统切换，或外层 ThemeRoot 换了）也跟着变：
			// useTheme 让这两种变化都触发重新渲染；ThemeRoot 换主题时渲染那一刻锚点上的属性还是旧的，提交后再从锚点读一遍补上
			// （布局阶段补顶层；子菜单的锚点在父浮层里，父浮层的属性要等布局阶段才补好，所以 effect 里再补一次）
			useTheme();
			const syncTheme = () => {
				const el = popRef.current;
				if (!open || !el) return;
				["data-qu-palette", "data-qu-mode"].forEach((n) => {
					const v = themeAttr(n, anchorRef);
					if (v == null) el.removeAttribute(n);
					else if (el.getAttribute(n) !== v) el.setAttribute(n, v);
				});
			};
			useLayoutEffect(syncTheme);
			useEffect(syncTheme);
			useEffect(() => {
				if (!open) return undefined;
				const prev = document.activeElement;
				if (autoFocus && popRef.current) popRef.current.focus({ preventScroll: true });
				// 关掉时焦点如果在浮层里（或已经掉到 body），还给打开前的元素
				return () => {
					const a = document.activeElement;
					if (prev && prev.focus && prev !== document.body && document.contains(prev) && (!a || a === document.body || (popRef.current && popRef.current.contains(a)))) prev.focus({ preventScroll: true });
				};
			}, [open]); // eslint-disable-line
			// 键盘高亮的项始终在可见范围内
			useLayoutEffect(() => {
				if (!open || !popRef.current) return;
				const el = popRef.current.querySelector("[data-active]");
				if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
			});
			const pres = usePresence(open, popRef);
			if (!pres.mounted) return null;
			return portal(
				h(
					"div",
					Object.assign({}, rest, {
						ref: attachPop,
						role,
						"data-state": pres.state,
						"data-side": placedSide === "top" ? "top" : undefined,
						"data-qu-clamp": finalStyle.maxHeight === pos.maxHeight && pos.maxHeight != null ? "" : undefined,
						"data-qu-base-max": style && style.maxHeight != null ? (typeof style.maxHeight === "number" ? style.maxHeight + "px" : style.maxHeight) : undefined,
						inert: pres.state === "closed" ? "" : undefined,
						tabIndex: autoFocus ? -1 : undefined,
						className: cx("qu-pop qu-scope", className),
						style: finalStyle,
						"data-qu-palette": themeAttr("data-qu-palette", anchorRef),
						"data-qu-mode": themeAttr("data-qu-mode", anchorRef)
					}),
					children
				)
			);
		}
		/** 浮层挂到 body 上，主题属性要从锚点往上找来带过去。 */
		function themeAttr(name, anchorRef) {
			const el = anchorRef && anchorRef.current && typeof anchorRef.current.closest === "function" && anchorRef.current.closest("[" + name + "]");
			return el ? el.getAttribute(name) : undefined;
		}

		/** 菜单项键盘导航（↑↓ Home End Enter）。 */
		function useRoving(count, open, onPick, initial, opts) {
			const first = () => {
				const v = typeof initial === "function" ? initial() : initial;
				return v == null ? -1 : v;
			};
			const [active, setActive] = useState(first);
			const spacePicks = !(opts && opts.space === false);
			useEffect(() => {
				if (open) setActive(first());
			}, [open]); // eslint-disable-line
			const onKeyDown = useCallback(
				(e) => {
					if (!open || count === 0) return;
					if (e.key === "ArrowDown") {
						e.preventDefault();
						setActive((a) => (a + 1) % count);
					} else if (e.key === "ArrowUp") {
						e.preventDefault();
						setActive((a) => (a <= 0 ? count - 1 : a - 1));
					} else if (e.key === "Home") {
						e.preventDefault();
						setActive(0);
					} else if (e.key === "End") {
						e.preventDefault();
						setActive(count - 1);
					} else if (e.key === "Enter" || (e.key === " " && spacePicks)) {
						if (composing(e)) return;
						if (active >= 0) {
							e.preventDefault();
							onPick(active);
						}
					}
				},
				[open, count, active, onPick, spacePicks]
			);
			return [active, setActive, onKeyDown];
		}

		/* ------------------------------------------------------------ Menu / Dropdown */

		/**
		 * items: [{ key, label, icon, desc, shortcut, danger, disabled, checked, dot, external, onSelect, children… } | "-" | { group: "标题", desc: "一句说明" }]
		 *   shortcut：字符串，或按键数组（["⌘", ","] 画成一格一格的键）
		 *   dot：图标右上角小红点；external：右侧 ↗，表示会跳出去
		 *   radio: true：单选项（role="menuitemradio"，checked 表示选中）；meta：右侧一段灰字（用时、数量），metaTone: primary | ok | warn | danger 带强调色
		 *   keepOpen: true：选了不关菜单
		 *   actions：[{ key, label, icon, onClick(item), danger, disabled, hover, close }] 行右侧的独立按钮（重命名、删除、休眠）；
		 *     hover: true 只在悬停 / 键盘高亮时出现；默认点了不关菜单（close: true 才关）。键盘：高亮行上 → 走到按钮，← 回来，回车执行
		 *   children：子菜单项（同样的格式，只支持一层）。带子菜单的项还可以写：
		 *     search: true | "占位文字"  顶部搜索框，按 label / desc / keywords 过滤
		 *     header: 元素  顶部自定义内容；footer: [项]  底部固定的操作，不随列表滚动
		 *     width、maxHeight（默认 420）、empty（搜不到时的文字）
		 * 不能选的自定义行（方向键跳过）：
		 *   { key, input: { value, defaultValue, onValueChange, onSubmit(value), onCancel, placeholder, maxLength, "aria-label" }, icon }  行内输入，出现时自动聚焦；回车提交，Esc 取消（不关菜单）
		 *   { key, confirm: { message, confirmText, cancelText, danger, busy, onConfirm, onCancel } }  行内确认块，出现时焦点在「取消」
		 *   { key, render: ({ close }) => 元素 }  任意内容
		 * trigger: 一个元素（通常是 Button）；会被注入 onClick / aria-expanded / ref。
		 * header / content：菜单顶部固定区、列表上方的内容（用量、说明、表单）；footer：底部固定区（元素，或 [项]：能用方向键走到）。
		 *   只有 content 没有 items 时是一个面板（role="dialog"）：打开时焦点进去，Tab 在里面转，Esc 关。
		 *   有 items 时，焦点在 content 里的输入框、按钮上，方向键 / 回车交给它们；触发按钮上按 Tab 进到 content。
		 * open / defaultOpen / onOpenChange(open, reason)：受控 / 非受控。reason：打开 "trigger"；关闭 "trigger"（再点按钮）| "outside" | "escape"
		 *   | "blur"（焦点移出）| "select"（选了一项 / close: true 的行内操作）| "close"（render 里调 close）| "cancel"（底部菜单的取消块）。
		 * data-*：透传到浮层；popRef：拿到浮层节点。side: "bottom"（默认）| "top"，放不下自动翻。
		 * sheet: "auto"（默认：触屏窄屏上改成底部 ActionSheet）| true | false；sheetTitle：底部菜单的标题。
		 */
		function Dropdown(props) {
			const { trigger, placement = "start", side, onSelect, width, header, content, className, maxHeight, sheet = "auto", sheetTitle } = props;
			const items = (props.items || []).filter(Boolean);
			const footItems = Array.isArray(props.footer) ? props.footer.filter(Boolean) : null;
			const footNode = props.footer && !Array.isArray(props.footer) ? props.footer : null;
			// onOpenChange(open, reason) 自己调（不走 useControllable），才能带上原因
			const [open, setOpenRaw] = useControllable(props.open, !!props.defaultOpen);
			const openRef = useRef(open);
			openRef.current = open;
			const onOpenChange = props.onOpenChange;
			const setOpen = (v, reason) => {
				if (!!v === !!openRef.current) return;
				setOpenRaw(!!v);
				if (onOpenChange) onOpenChange(!!v, reason);
			};
			const asSheet = useSheetMode(sheet);
			const anchorRef = useRef(null);
			const popRef = useRef(null);
			// popRef prop：把浮层节点交给调用方（量尺寸、做过渡）；回调 ref 保持稳定
			const extPopRef = useRef(props.popRef);
			extPopRef.current = props.popRef;
			const attachPop = useCallback((el) => {
				popRef.current = el;
				setRef(extPopRef.current, el);
			}, []);
			// data-* 透传到浮层（手机上的底部菜单也带上）
			const dataAttrs = dataProps(props);
			// 主题跟随：<html> / 外层 ThemeRoot 变了时重新渲染（底部菜单的主题从锚点读，在下面传给 ActionSheet）
			useTheme();
			const [, bumpTheme] = useState(0);
			const sheetTheme = useRef(null);
			useLayoutEffect(() => {
				if (!asSheet || !open || !sheetTheme.current) return;
				// ThemeRoot 换主题时渲染那一刻锚点上的属性还是旧的：提交后读到不一样就再渲染一次
				if (themeAttr("data-qu-palette", anchorRef) !== sheetTheme.current.palette || themeAttr("data-qu-mode", anchorRef) !== sheetTheme.current.mode) bumpTheme((n) => n + 1);
			});
			const viaKey = useRef(false);
			const panel = !items.length && !(footItems && footItems.length) && !!(content || header || footNode);
			const slotted = !!(header || content || footNode || (footItems && footItems.length));
			const menu = useMenu(items, open && !asSheet, (reason) => setOpen(false, typeof reason === "string" ? reason : "select"), onSelect, () => (viaKey.current ? 0 : -1), { footer: footItems });
			// 面板：打开后焦点放到第一个能聚焦的控件上
			useEffect(() => {
				if (!open || asSheet || !panel) return;
				const p = popRef.current;
				const first = p && tabbables(p)[0];
				if (first) first.focus({ preventScroll: true });
			}, [open]); // eslint-disable-line
			// 菜单里拿着焦点的控件没了（确认块收起、输入框提交 / 取消）：焦点掉到 body，还给触发按钮，键盘接着能用
			const focusedInside = useRef(false);
			useEffect(() => {
				if (!open) {
					focusedInside.current = false;
					return;
				}
				const a = document.activeElement;
				if (focusedInside.current && (!a || a === document.body) && anchorRef.current && document.contains(anchorRef.current)) {
					focusedInside.current = false;
					anchorRef.current.focus({ preventScroll: true });
				}
			});
			const fieldHoldsEscape = () => {
				const a = document.activeElement;
				return !!(a && a.closest && popRef.current && popRef.current.contains(a) && a.closest("[data-qu-escape]"));
			};
			const anchor = React.cloneElement(trigger, {
				ref: (el) => {
					anchorRef.current = el;
					setRef(trigger.ref, el);
				},
				"aria-haspopup": panel ? "dialog" : "menu",
				"aria-expanded": open,
				onClick: (e) => {
					if (trigger.props.onClick) trigger.props.onClick(e);
					viaKey.current = e.detail === 0;
					setOpen(!openRef.current, "trigger");
				},
				onKeyDown: (e) => {
					if (trigger.props.onKeyDown) trigger.props.onKeyDown(e);
					if (asSheet) return;
					if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) {
						e.preventDefault();
						viaKey.current = true;
						setOpen(true, "trigger");
						return;
					}
					// 菜单里有输入框、按钮（content / 行内输入 / 确认块）：Tab 进去
					if (open && e.key === "Tab" && !e.shiftKey && popRef.current) {
						const els = tabbables(popRef.current);
						if (els.length) {
							e.preventDefault();
							els[0].focus({ preventScroll: true });
							return;
						}
					}
					menu.onKeyDown(e);
				}
			});
			if (asSheet) {
				sheetTheme.current = { palette: themeAttr("data-qu-palette", anchorRef), mode: themeAttr("data-qu-mode", anchorRef) };
				return h(
					Fragment,
					null,
					anchor,
					h(ActionSheet, Object.assign({}, dataAttrs, {
						open,
						onClose: (reason) => setOpen(false, typeof reason === "string" ? reason : "select"),
						items,
						footer: footItems,
						header,
						content: content || footNode ? h(Fragment, null, content || null, footNode || null) : null,
						title: sheetTitle,
						onSelect,
						popRef: attachPop,
						palette: sheetTheme.current.palette,
						mode: sheetTheme.current.mode
					}))
				);
			}
			const style = Object.assign({}, width ? { width, maxWidth: width } : null, maxHeight ? { maxHeight } : null);
			return h(
				Fragment,
				null,
				anchor,
				h(
					Popover,
					Object.assign({}, dataAttrs, {
						open,
						anchorRef,
						popRef: attachPop,
						placement,
						side,
						role: panel ? "dialog" : "menu",
						autoFocus: panel,
						className: cx(slotted ? "qu-menu-panel" : null, className),
						"aria-label": props["aria-label"],
						onClose: (reason) => setOpen(false, reason),
						style: Object.keys(style).length ? style : undefined,
						onKeyDown: (e) => {
							// 焦点在菜单里（content 的控件、确认块）：Tab 在菜单里转
							if (e.key === "Tab" && popRef.current && popRef.current.contains(e.target)) {
								trapTab(e, popRef.current);
								return;
							}
							menu.onKeyDown(e);
						},
						onFocus: () => {
							focusedInside.current = true;
						},
						holdEscape: () => menu.subOpen() || fieldHoldsEscape()
					}),
					slotted ? menu.render({ header, content, footer: footNode }) : menu.render()
				)
			);
		}
		/** 触屏窄屏（手机 App 的网页层）上，Dropdown 改用底部菜单。 */
		const SHEET_QUERY = "(pointer: coarse) and (hover: none) and (max-width: 640px)";
		function useSheetMode(sheet) {
			const mq = () => sheet === "auto" && typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(SHEET_QUERY) : null;
			const [auto, setAuto] = useState(() => {
				const m = mq();
				return !!(m && m.matches);
			});
			useEffect(() => {
				const m = mq();
				if (!m) return undefined;
				const f = () => setAuto(m.matches);
				f();
				if (m.addEventListener) m.addEventListener("change", f);
				else if (m.addListener) m.addListener(f);
				return () => {
					if (m.removeEventListener) m.removeEventListener("change", f);
					else if (m.removeListener) m.removeListener(f);
				};
			}, [sheet]); // eslint-disable-line
			const phone = usePhoneMode();
			return sheet === true || (sheet === "auto" && (auto || !!phone));
		}

		/** props 里的 data-* 挑出来（透传到浮层）。 */
		function dataProps(props) {
			const out = {};
			for (const k in props) if (k.slice(0, 5) === "data-") out[k] = props[k];
			return out;
		}
		function itemText(it) {
			return [typeof it.label === "string" ? it.label : "", typeof it.desc === "string" ? it.desc : "", it.keywords || ""].join(" ").toLowerCase();
		}
		function isTextInput(el) {
			return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
		}

		/**
		 * 菜单的状态和键盘（Dropdown / ContextMenu 共用）：高亮项、一层子菜单、子菜单搜索。
		 * 焦点留在原处（触发按钮 / 右键菜单本身；子菜单的搜索框除外），子菜单开着时方向键、回车转给子菜单；→ 打开、← 收回。
		 * 子菜单是父菜单 Popover 的 React 子节点，键盘事件会冒泡回父菜单的 onKeyDown，只在这里处理一次。
		 */
		function useMenu(items, open, close, onSelect, initial, opts) {
			const t = useT();
			// 底部固定的项（Dropdown footer: [项]）和上面的项连成一串，方向键能走到
			const footItems = (opts && opts.footer) || null;
			const actionable = actionableItems(footItems ? items.concat(footItems) : items);
			const baseId = useId();
			const [sub, setSub] = useState(-1);
			const [query, setQuery] = useState("");
			const [subActive, setSubActive] = useState(-1);
			const itemEls = useRef([]);
			const timer = useRef(0);
			const shown = useRef(-1); // 退场时还画最后那个子菜单
			const subRef = useRef(-1);
			subRef.current = sub;
			const home = useRef(null); // 打开子菜单前焦点在哪（触发按钮 / 右键菜单本身）；子菜单收起后还回去
			useEffect(() => {
				if (!open) setSub(-1);
			}, [open]);
			useEffect(() => {
				if (sub >= 0 || !home.current) return;
				const a = document.activeElement;
				// 整个菜单一起关时，回去的地方如果是正在退场的菜单本身（右键菜单），就交给它自己的焦点归还
				const homeClosing = !open && home.current.closest && home.current.closest(".qu-pop");
				if (!homeClosing && (!a || a === document.body || (a.closest && a.closest(".qu-submenu"))) && document.contains(home.current)) home.current.focus({ preventScroll: true });
				home.current = null;
			}, [sub]); // eslint-disable-line
			useEffect(() => () => clearTimeout(timer.current), []);
			if (sub >= 0) shown.current = sub;
			const owner = sub >= 0 ? actionable[sub] : null;
			const q = query.trim().toLowerCase();
			const subList = owner ? actionableItems(owner.children || []).filter((it) => !q || itemText(it).includes(q)) : [];
			const subFoot = owner && owner.footer ? actionableItems(owner.footer) : [];
			const subAll = subList.concat(subFoot);
			const leaf = (it) => {
				if (!it) return;
				// 焦点在子菜单（搜索框）里时先还回去：子菜单是单独挂的，父菜单关掉时不会替它归还
				const a = document.activeElement;
				if (home.current && a && a.closest && a.closest(".qu-submenu") && document.contains(home.current)) home.current.focus({ preventScroll: true });
				if (!it.keepOpen) close("select");
				if (it.onSelect) it.onSelect(it);
				if (onSelect) onSelect(it.key, it);
			};
			const focusSearch = useRef(false);
			const openSub = (i, viaKey) => {
				clearTimeout(timer.current);
				focusSearch.current = !!viaKey;
				const a = document.activeElement;
				// 换到另一个子菜单时，焦点如果还在旧子菜单（搜索框）里，先还回去，不然旧的退场时焦点会掉到 body
				if (subRef.current >= 0 && subRef.current !== i && home.current && a && a.closest && a.closest(".qu-submenu") && document.contains(home.current)) home.current.focus({ preventScroll: true });
				if (!home.current && a && a !== document.body && !(a.closest && a.closest(".qu-submenu"))) home.current = a;
				if (subRef.current !== i) {
					setSub(i);
					setQuery("");
				}
				setSubActive(viaKey ? 0 : -1);
			};
			const closeSub = () => {
				clearTimeout(timer.current);
				setSub(-1);
			};
			const pick = (i) => {
				const it = actionable[i];
				if (!it) return;
				if (it.children) openSub(i, true);
				else leaf(it);
			};
			const [active, setActive, roving] = useRoving(actionable.length, open, pick, initial);
			// 行内操作（item.actions）的键盘高亮：高亮行上按 → 走到操作按钮，← 回来，回车执行
			const [act, setAct] = useState({ row: -1, i: -1 });
			const actIdx = act.row === active ? act.i : -1;
			const runAction = (it, a) => {
				if (!a || a.disabled) return;
				setAct({ row: -1, i: -1 });
				if (a.close) close("select");
				if (a.onClick) a.onClick(it);
			};
			// 键盘打开子菜单时把光标放进搜索框（子菜单已经被悬停打开过时 autoFocus 不会再生效）
			useEffect(() => {
				if (!focusSearch.current || sub < 0) return;
				focusSearch.current = false;
				const input = document.querySelector('[data-qu-owner="' + id(sub) + '"] input');
				if (input && document.activeElement !== input) input.focus({ preventScroll: true });
			});
			const onKeyDown = (e) => {
				if (!open) return;
				if (subRef.current >= 0) {
					if (composing(e)) return;
					const n = subAll.length;
					const k = e.key;
					const typing = isTextInput(e.target);
					if (k === "ArrowDown" || k === "ArrowUp") {
						e.preventDefault();
						if (n) setSubActive((a) => (k === "ArrowDown" ? (a + 1) % n : a <= 0 ? n - 1 : a - 1));
					} else if ((k === "Home" || k === "End") && !typing) {
						e.preventDefault();
						if (n) setSubActive(k === "Home" ? 0 : n - 1);
					} else if (k === "Enter" || (k === " " && !typing)) {
						if (composing(e)) return;
						if (subActive >= 0 && subAll[subActive]) {
							e.preventDefault();
							leaf(subAll[subActive]);
						}
					} else if (k === "ArrowLeft" && !(typing && e.target.value)) {
						e.preventDefault();
						closeSub();
					} else if (k === "ArrowRight" && !typing) {
						// 悬停打开的子菜单，按 → 进去：有搜索框就把光标放进去，高亮第一项
						e.preventDefault();
						const input = document.querySelector('[data-qu-owner="' + id(subRef.current) + '"] input');
						if (input) input.focus({ preventScroll: true });
						setSubActive((a) => (a < 0 && n ? 0 : a));
					}
					return;
				}
				// 焦点在菜单里的表单控件、自定义内容上（行内输入、确认块、content 插槽）时不抢键盘
				const tg = e.target;
				if (tg && tg.closest && tg.closest(".qu-pop") && tg.classList && !tg.classList.contains("qu-pop") && !tg.classList.contains("qu-menu-item")) return;
				if (e.key === "ArrowRight" && active >= 0 && actionable[active] && actionable[active].children) {
					e.preventDefault();
					openSub(active, true);
					return;
				}
				const cur = active >= 0 ? actionable[active] : null;
				const acts = cur && cur.actions ? cur.actions.filter((a) => a && !a.disabled) : [];
				if (acts.length) {
					if (e.key === "ArrowRight") {
						e.preventDefault();
						setAct({ row: active, i: Math.min(actIdx + 1, acts.length - 1) });
						return;
					}
					if (e.key === "ArrowLeft" && actIdx >= 0) {
						e.preventDefault();
						setAct({ row: active, i: actIdx - 1 });
						return;
					}
					if ((e.key === "Enter" || e.key === " ") && actIdx >= 0) {
						if (composing(e)) return;
						e.preventDefault();
						runAction(cur, acts[actIdx]);
						return;
					}
				}
				roving(e);
			};
			const id = (i) => baseId + "-mi-" + i;

			function row(it, isActive, o) {
				const keys = Array.isArray(it.shortcut) ? it.shortcut : null;
				const acts = it.actions ? it.actions.filter(Boolean) : null;
				const btn = h(
					"button",
					{
						key: acts && acts.length ? undefined : o.key,
						id: o.id,
						ref: o.ref,
						type: "button",
						role: it.radio ? "menuitemradio" : it.checked !== undefined ? "menuitemcheckbox" : "menuitem",
						"aria-checked": it.radio || it.checked !== undefined ? !!it.checked : undefined,
						"aria-haspopup": o.sub ? "menu" : undefined,
						"aria-expanded": o.sub ? !!o.expanded : undefined,
						className: "qu-menu-item",
						disabled: it.disabled,
						tabIndex: -1,
						onMouseDown: (e) => e.preventDefault(),
						"data-danger": flag(it.danger),
						"data-active": flag(isActive),
						"data-desc": flag(!!it.desc),
						onMouseEnter: o.onEnter,
						onClick: o.onClick
					},
					it.icon ? h("span", { className: "qu-menu-icon", "data-dot": flag(it.dot) }, it.icon) : null,
					h("span", { className: "qu-menu-label" }, it.label, it.desc ? h("span", { className: "qu-menu-desc" }, it.desc) : null),
					keys
						? h("span", { className: "qu-menu-keys" }, keys.map((k, i) => h("kbd", { key: i, className: "qu-kbd" }, k)))
						: it.shortcut
						? h("span", { className: "qu-menu-shortcut" }, it.shortcut)
						: null,
					it.meta != null ? h("span", { className: "qu-menu-meta", "data-tone": it.metaTone || undefined }, it.meta) : null,
					it.checked ? h("span", { className: "qu-menu-check" }, h(Icons.Check)) : null,
					it.external ? h("span", { className: "qu-menu-trail" }, h(Icons.External)) : null,
					o.sub ? h("span", { className: "qu-menu-trail" }, h(Icons.ChevronRight)) : null
				);
				if (!acts || !acts.length) return btn;
				// 行内操作：和行并排的独立按钮（按钮里不能套按钮）；hover: true 的只在悬停 / 键盘高亮时出现
				let n = -1;
				return h(
					"div",
					{ key: o.key, className: "qu-menu-row", role: "none", "data-active": flag(isActive), "data-danger": flag(it.danger) },
					btn,
					h(
						"span",
						{ className: "qu-menu-actions", role: "none" },
						acts.map((a, j) => {
							const k = a.disabled ? -1 : ++n;
							return h(
								"button",
								{
									key: a.key || j,
									type: "button",
									role: "menuitem",
									tabIndex: -1,
									className: "qu-menu-act",
									"aria-label": a.icon ? a.label : undefined,
									disabled: a.disabled || it.disabled || undefined,
									"data-hover": flag(a.hover),
									"data-danger": flag(a.danger),
									"data-icon-only": flag(!!a.icon),
									"data-active": flag(isActive && k >= 0 && k === actIdx),
									onMouseDown: (e) => e.preventDefault(),
									onClick: (e) => {
										e.stopPropagation();
										runAction(it, a);
									}
								},
								a.icon ? a.icon : a.label
							);
						})
					)
				);
			}
			/** 不能选的自定义行：行内输入、行内确认块、render。 */
			function custom(it, key) {
				if (it.input) return h(MenuInput, Object.assign({ key, icon: it.icon }, it.input));
				if (it.confirm) return h(MenuConfirm, Object.assign({ key }, it.confirm));
				return h("div", { key, className: "qu-menu-custom", role: "none" }, it.render({ close: () => close("close") }));
			}

			/** 画一段菜单项。indexOf 把项映射到键盘序号：-1 = 画出来但不能选（退场中），null = 被搜索过滤掉不画。top = 父菜单这一层。 */
			function list(src, keyBase, indexOf, activeIdx, onEnter, onPick, top) {
				const out = [];
				src.filter(Boolean).forEach((it, i) => {
					if (it === "-") {
						if (!q || keyBase !== "c") out.push(h("div", { key: keyBase + "s" + i, className: "qu-menu-sep", role: "separator" }));
						return;
					}
					if (it.group) {
						if (!q || keyBase !== "c") out.push(menuGroup(it, keyBase + "g" + i));
						return;
					}
					if (isCustomItem(it)) {
						if (!q || keyBase !== "c") out.push(custom(it, it.key || keyBase + "x" + i));
						return;
					}
					const idx = it.disabled ? -1 : indexOf(it);
					if (idx === null) return; // 被搜索过滤掉
					out.push(
						row(it, idx >= 0 && idx === activeIdx, {
							key: it.key || keyBase + i,
							id: top && idx >= 0 ? id(idx) : undefined,
							ref: top && idx >= 0 ? (el) => (itemEls.current[idx] = el) : undefined,
							sub: top && !!it.children,
							expanded: top && idx === sub,
							onEnter: () => idx >= 0 && onEnter(idx, it),
							onClick: () => idx >= 0 && onPick(idx)
						})
					);
				});
				return out;
			}

			function render(slots) {
				const onTopEnter = (idx, it) => {
					setActive(idx);
					if (it.children) openSub(idx, false);
					else if (subRef.current >= 0) {
						// 斜着移向子菜单时会扫过别的项，稍等一下再收
						clearTimeout(timer.current);
						timer.current = setTimeout(closeSub, 220);
					}
				};
				const topList = list(items, "t", (it) => actionable.indexOf(it), active, onTopEnter, pick, true);
				const si = sub >= 0 ? sub : shown.current;
				const o = si >= 0 ? actionable[si] : null;
				const subPop = o && o.children ? renderSub(si, o) : null;
				if (!slots) return subPop ? h(Fragment, null, topList, subPop) : topList;
				// Dropdown 的 header / content / footer：头尾固定，中间滚动
				const foot = footItems && footItems.length ? list(footItems, "tf", (it) => actionable.indexOf(it), active, onTopEnter, pick, true) : null;
				return h(
					Fragment,
					null,
					slots.header ? h("div", { className: "qu-menu-head" }, slots.header) : null,
					h("div", { className: "qu-menu-body" }, slots.content || null, topList),
					foot || slots.footer ? h("div", { className: "qu-menu-foot" }, slots.footer || null, foot) : null,
					subPop
				);
			}
			function renderSub(si, o) {
				const live = sub === si;
				const kids = o.children;
				const subPop = h(
					Popover,
					{
						key: "sub-" + si,
						open: open && live,
						// 定位时现查父项（渲染时拿到的节点可能已被换掉）
						anchorRef: { get current() { return document.getElementById(id(si)) || itemEls.current[si] || null; } },
						placement: "side",
						onClose: closeSub,
						className: "qu-submenu",
						"data-qu-owner": id(si),
						style: Object.assign({ maxHeight: o.maxHeight || 420 }, o.width ? { width: o.width, maxWidth: o.width } : null),
						onMouseEnter: () => clearTimeout(timer.current)
					},
					o.search
						? h(
								"div",
								{ className: "qu-submenu-head" },
								h(SearchInput, {
									size: "sm",
									placeholder: typeof o.search === "string" ? o.search : undefined,
									value: live ? query : "",
									autoFocus: subActive === 0,
									onValueChange: (v) => {
										setQuery(v);
										// 有匹配才高亮第一项；搜不到时不高亮，免得回车误触底部操作
										const qq = v.trim().toLowerCase();
										const any = qq && actionableItems(o.children || []).some((it) => itemText(it).includes(qq));
										setSubActive(any ? 0 : -1);
									}
								})
						  )
						: null,
					o.header ? h("div", { className: "qu-submenu-head" }, o.header) : null,
					h(
						"div",
						{ className: "qu-submenu-list" },
						live && q && !subList.length
							? h("div", { className: "qu-menu-empty" }, o.empty || t("noMatch"))
							: list(kids, "c", (it) => (live ? (subList.indexOf(it) >= 0 ? subList.indexOf(it) : null) : -1), subActive, (j) => setSubActive(j), (j) => leaf(subAll[j]), false)
					),
					o.footer
						? h(
								"div",
								{ className: "qu-submenu-foot" },
								list(o.footer, "f", (it) => (live && subFoot.indexOf(it) >= 0 ? subList.length + subFoot.indexOf(it) : -1), subActive, (j) => setSubActive(j), (j) => leaf(subAll[j]), false)
						  )
						: null
				);
				return subPop;
			}
			return { render, onKeyDown, subOpen: () => subRef.current >= 0 };
		}

		/** 菜单的组标题：{ group, desc }，desc 是标题下一行小字说明。 */
		function menuGroup(it, key, cls) {
			return h(
				"div",
				{ key, className: cls || "qu-menu-group", role: "presentation", "data-desc": flag(it.desc != null && it.desc !== "") },
				it.desc != null && it.desc !== "" ? h(Fragment, null, h("span", { className: "qu-menu-group-title" }, it.group), h("span", { className: "qu-menu-group-desc" }, it.desc)) : it.group
			);
		}
		/** 菜单项列表（旧接口，给移动端等复用；不含子菜单）。 */
		function menuItems(items, active, setActive, pick) {
			let n = -1;
			return items.filter(Boolean).map((it, i) => {
				if (it === "-") return h("div", { key: "s" + i, className: "qu-menu-sep", role: "separator" });
				if (it.group) return menuGroup(it, "g" + i);
				const idx = it.disabled ? -1 : ++n;
				return h(
					"button",
					{
						key: it.key || i,
						type: "button",
						role: it.checked !== undefined ? "menuitemcheckbox" : "menuitem",
						"aria-checked": it.checked !== undefined ? !!it.checked : undefined,
						className: "qu-menu-item",
						disabled: it.disabled,
						tabIndex: -1,
						onMouseDown: (e) => e.preventDefault(),
						"data-danger": flag(it.danger),
						"data-active": flag(idx === active),
						onMouseEnter: () => idx >= 0 && setActive(idx),
						onClick: () => idx >= 0 && pick(idx)
					},
					it.icon || null,
					h("span", { className: "qu-menu-label" }, it.label, it.desc ? h("span", { className: "qu-menu-desc" }, it.desc) : null),
					it.shortcut ? h("span", { className: "qu-menu-shortcut" }, it.shortcut) : null,
					it.checked ? h("span", { className: "qu-menu-check" }, h(Icons.Check)) : null
				);
			});
		}
		function actionableItems(items) {
			return items.filter((it) => it && typeof it === "object" && !it.group && !it.disabled && !isCustomItem(it));
		}
		function isCustomItem(it) {
			return !!(it && typeof it === "object" && (it.input || it.confirm || typeof it.render === "function"));
		}

		/** 菜单里的行内输入（新建 / 重命名）。回车提交（输入法选字时不算），Esc 取消且不关菜单。 */
		function MenuInput(props) {
			const { value, defaultValue, onValueChange, onSubmit, onCancel, placeholder, maxLength, icon, autoFocus = true, disabled } = props;
			const [v, setV] = useControllable(value, defaultValue == null ? "" : defaultValue, onValueChange);
			const ref = useRef(null);
			useEffect(() => {
				if (autoFocus && ref.current) {
					ref.current.focus({ preventScroll: true });
					if (ref.current.select) ref.current.select();
				}
			}, []); // eslint-disable-line
			return h(
				"div",
				{ className: "qu-menu-field", role: "none", "data-qu-escape": onCancel ? "" : undefined },
				icon ? h("span", { className: "qu-menu-icon" }, icon) : null,
				h(Input, {
					ref,
					size: "sm",
					value: v,
					placeholder,
					maxLength,
					disabled,
					"aria-label": props["aria-label"] || (typeof placeholder === "string" ? placeholder : undefined),
					onValueChange: setV,
					onKeyDown: (e) => {
						if (e.key === "Enter") {
							e.preventDefault();
							if (composing(e)) return;
							if (onSubmit) onSubmit(v);
						} else if (e.key === "Escape" && onCancel) {
							e.preventDefault();
							e.stopPropagation();
							onCancel();
						}
					}
				})
			);
		}
		/** 菜单里的行内确认块（「删除这个配置？」[删除] [取消]）。出现时焦点在「取消」；Esc = 取消。 */
		function MenuConfirm(props) {
			const t = useT();
			const { message, confirmText, cancelText, danger = true, busy, onConfirm, onCancel } = props;
			const cancelRef = useRef(null);
			useEffect(() => {
				if (cancelRef.current) cancelRef.current.focus({ preventScroll: true });
			}, []);
			return h(
				"div",
				{
					className: "qu-menu-confirm",
					role: "group",
					"data-danger": flag(danger),
					"aria-label": typeof message === "string" ? message : undefined,
					"data-qu-escape": "",
					onKeyDown: (e) => {
						if (e.key === "Escape") {
							e.preventDefault();
							e.stopPropagation();
							if (onCancel) onCancel();
						}
					}
				},
				message ? h("div", { className: "qu-menu-confirm-text" }, message) : null,
				h(
					"div",
					{ className: "qu-menu-confirm-actions" },
					h(Button, { ref: cancelRef, size: "sm", variant: "ghost", onClick: onCancel }, cancelText || t("cancel")),
					h(Button, { size: "sm", variant: danger ? "danger" : "primary", loading: busy, onClick: onConfirm }, confirmText || t("confirm"))
				)
			);
		}

		/* ------------------------------------------------------------ ActionSheet（gap-menu） */

		/**
		 * 底部操作菜单（手机，外观同移动端 ActionSheet：圆角块 + 单独的取消块）。
		 *   actions：[{ key, label, icon, desc, danger, disabled, checked, onClick }]
		 *   或 items：Dropdown 的格式（分组、"-" 分块、一层 children 点进去、radio / meta / actions、行内输入 / 确认块 / render）；footer: [项]
		 *   title、description：顶部（删除确认写一句后果）；header / content：顶部自定义内容
		 *   cancelText：取消块的字（false 不要）
		 * 点了：先 onClick / onSelect，再 onSelect(key, item) / onAction(key)，再 onClose（keepOpen 的项不关）。
		 * 触屏窄屏上 Dropdown 会自动用它（Dropdown 的 sheet prop）。
		 */
		function ActionSheet(props) {
			const phone = usePhoneMode();
			const el = phone && phone.actionSheet ? phone.actionSheet(props) : null;
			return el || h(DeskActionSheet, props);
		}
		function DeskActionSheet(props) {
			const { open, onClose } = props;
			const shown = useFrozen(!!open, props);
			const { title, description, header, content, cancelText, className, onSelect, onAction } = shown;
			const t = useT();
			const ref = useRef(null);
			const scrimRef = useRef(null);
			const titleId = useId();
			const layerTheme = useLayerTheme(props);
			const [sub, setSub] = useState(null);
			useEffect(() => {
				if (!open) setSub(null);
			}, [open]);
			useModal(open, ref, () => {
				if (sub) setSub(null);
				else if (onClose) onClose("escape");
			});
			const pres = usePresence(open, scrimRef);
			if (!pres.mounted) return null;
			const base = shown.items ? shown.items.concat(shown.footer && shown.footer.length ? ["-"].concat(shown.footer) : []) : (shown.actions || []).map((a) => (a && typeof a === "object" ? Object.assign({}, a, { onSelect: a.onClick ? () => a.onClick() : undefined }) : a));
			const list = (sub ? (sub.children || []).concat(sub.footer && sub.footer.length ? ["-"].concat(sub.footer) : []) : base).filter(Boolean);
			const rich = list.some((it) => it && typeof it === "object" && (it.icon || it.desc || it.checked !== undefined || it.meta != null || it.actions || it.children));
			const pick = (it) => {
				if (!it || it.disabled) return;
				if (it.children) {
					setSub(it);
					return;
				}
				if (it.onSelect) it.onSelect(it);
				if (onSelect) onSelect(it.key, it);
				if (onAction) onAction(it.key);
				if (!it.keepOpen && onClose) onClose("select");
			};
			// 按 "-" 分成几块
			const blocks = [[]];
			list.forEach((it) => {
				if (it === "-") {
					if (blocks[blocks.length - 1].length) blocks.push([]);
				} else blocks[blocks.length - 1].push(it);
			});
			// onClose(reason)：reason 为 "select" | "escape" | "outside"（点遮罩）| "cancel"（取消块）| "close"（render 里调 close）
			const close = (reason) => onClose && onClose(typeof reason === "string" ? reason : "close");
			const rowOf = (it, i) => {
				if (it.group) return menuGroup(it, "g" + i, "qu-as-group");
				if (isCustomItem(it)) {
					if (it.input) return h(MenuInput, Object.assign({ key: it.key || "x" + i, icon: it.icon }, it.input));
					if (it.confirm) return h(MenuConfirm, Object.assign({ key: it.key || "x" + i }, it.confirm));
					return h("div", { key: it.key || "x" + i, className: "qu-menu-custom" }, it.render({ close: () => close("close") }));
				}
				const acts = it.actions ? it.actions.filter(Boolean) : null;
				const btn = h(
					"button",
					{
						key: acts && acts.length ? undefined : it.key || i,
						type: "button",
						role: it.radio ? "menuitemradio" : it.checked !== undefined ? "menuitemcheckbox" : "menuitem",
						"aria-checked": it.radio || it.checked !== undefined ? !!it.checked : undefined,
						"aria-haspopup": it.children ? "menu" : undefined,
						className: "qu-as-item",
						"data-danger": flag(it.danger),
						disabled: it.disabled || undefined,
						onClick: () => pick(it)
					},
					it.icon ? h("span", { className: "qu-as-icon", "aria-hidden": true, "data-dot": flag(it.dot) }, it.icon) : null,
					h("span", { className: "qu-as-label" }, it.label, it.desc ? h("span", { className: "qu-as-sub" }, it.desc) : null),
					it.meta != null ? h("span", { className: "qu-as-meta", "data-tone": it.metaTone || undefined }, it.meta) : null,
					it.checked ? h("span", { className: "qu-as-check" }, h(Icons.Check)) : null,
					it.children ? h("span", { className: "qu-as-trail" }, h(Icons.ChevronRight)) : it.external ? h("span", { className: "qu-as-trail" }, h(Icons.External)) : null
				);
				if (!acts || !acts.length) return btn;
				// 触屏没有悬停：行内操作一直显示
				return h(
					"div",
					{ key: it.key || i, className: "qu-as-row", role: "none" },
					btn,
					acts.map((a, j) =>
						h(
							"button",
							{
								key: a.key || j,
								type: "button",
								className: "qu-as-act",
								"aria-label": a.icon ? a.label : undefined,
								"data-danger": flag(a.danger),
								disabled: a.disabled || it.disabled || undefined,
								onClick: () => {
									if (a.close) close("select");
									if (a.onClick) a.onClick(it);
								}
							},
							a.icon || a.label
						)
					)
				);
			};
			const heading = sub ? sub.label : title;
			const navKeys = (e) => {
				if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
				if (isTextInput(e.target)) return;
				const els = Array.from(ref.current ? ref.current.querySelectorAll(".qu-as-item:not(:disabled),.qu-as-act:not(:disabled)") : []);
				if (!els.length) return;
				e.preventDefault();
				const i = els.indexOf(document.activeElement);
				const next = e.key === "ArrowDown" ? els[(i + 1) % els.length] : els[i <= 0 ? els.length - 1 : i - 1];
				next.focus();
			};
			return portal(
				h(
					"div",
					Object.assign(layerTheme, {
						ref: scrimRef,
						"data-state": pres.state,
						inert: pres.state === "closed" ? "" : undefined,
						className: "qu-scrim qu-as-scrim qu-scope",
						onMouseDown: (e) => {
							if (e.target === e.currentTarget) close("outside");
						}
					}),
					h(
						"div",
						Object.assign(dataProps(props), {
							ref: (el) => {
								ref.current = el;
								setRef(props.popRef, el);
							},
							role: "dialog",
							"aria-modal": true,
							"aria-labelledby": heading ? titleId : undefined,
							"aria-label": heading ? undefined : props["aria-label"] || t("menu"),
							tabIndex: -1,
							className: cx("qu-as", className),
							"data-align": rich ? "start" : undefined,
							onKeyDown: navKeys
						}),
						h(
							"div",
							{ className: "qu-as-block qu-as-main" },
							sub
								? h(
										"div",
										{ className: "qu-as-head", "data-sub": "" },
										h(Button, { variant: "ghost", size: "sm", icon: h(Icons.ChevronLeft), "aria-label": t("back"), className: "qu-as-back", onClick: () => setSub(null) }),
										h("div", { id: titleId, className: "qu-as-title" }, heading)
								  )
								: title || description
								? h("div", { className: "qu-as-head" }, title ? h("div", { id: titleId, className: "qu-as-title" }, title) : null, description ? h("div", { className: "qu-as-desc" }, description) : null)
								: null,
							!sub && header ? h("div", { className: "qu-as-custom" }, header) : null,
							!sub && content ? h("div", { className: "qu-as-custom" }, content) : null,
							h(
								"div",
								{ className: "qu-as-scroll" },
								blocks.map((b, bi) =>
									b.length ? h("div", { key: bi, className: "qu-as-section", role: "menu", "aria-labelledby": heading ? titleId : undefined }, b.map(rowOf)) : null
								)
							)
						),
						cancelText === false
							? null
							: h("div", { className: "qu-as-block" }, h("button", { type: "button", className: "qu-as-item qu-as-cancel", onClick: () => close("cancel") }, cancelText || t("cancel")))
					)
				)
			);
		}

		/* ------------------------------------------------------------ Select */

		/**
		 * Select / InlineSelect 共用：选中值、开关、键盘（useRoving）、选项列表浮层。
		 * 返回 { selected, open, trigger（给触发按钮的 props）, list(popoverProps) }。
		 */
		function useListbox(props) {
			const t = useT();
			const { options, value, defaultValue, onChange, disabled, loading } = props;
			const [current, setCurrent] = useControllable(value, defaultValue, onChange);
			const [open, setOpen] = useState(false);
			const anchorRef = useRef(null);
			const enabled = options.filter((o) => !o.disabled);
			const selectedIndex = enabled.findIndex((o) => o.value === current);
			const pick = (i) => {
				const o = enabled[i];
				if (!o) return;
				setCurrent(o.value);
				setOpen(false);
				if (anchorRef.current) anchorRef.current.focus();
			};
			const [active, setActive, onKeyDown] = useRoving(enabled.length, open, pick, selectedIndex < 0 ? 0 : selectedIndex);
			const selected = options.find((o) => o.value === current);
			const trigger = {
				ref: anchorRef,
				type: "button",
				disabled,
				"aria-haspopup": "listbox",
				"aria-expanded": open,
				onClick: () => setOpen((o) => !o),
				onKeyDown: (e) => {
					if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ")) {
						e.preventDefault();
						setOpen(true);
						return;
					}
					onKeyDown(e);
				}
			};
			const groupId = useId();
			const optionRow = (o) => {
				const idx = enabled.indexOf(o);
				return h(
					"button",
					{
						key: String(o.value),
						type: "button",
						role: "option",
						"aria-selected": o.value === current,
						className: "qu-menu-item",
						disabled: o.disabled,
						"data-active": flag(idx === active),
						"data-level": o.level > 0 ? "" : undefined,
						style: o.level > 0 ? { "--qu-level": o.level } : undefined,
						onMouseEnter: () => idx >= 0 && setActive(idx),
						onClick: () => idx >= 0 && pick(idx)
					},
					o.icon || null,
					h("span", { className: "qu-menu-label" }, o.label, o.desc ? h("span", { className: "qu-menu-desc" }, o.desc) : null),
					o.value === current ? h("span", { className: "qu-menu-check" }, h(Icons.Check)) : null
				);
			};
			// 分组：相邻、group 相同的选项包成一个 role=group，组名做标题（读屏念「分组名」）
			const rows = () => {
				if (!options.some((o) => o.group != null)) return options.map(optionRow);
				const out = [];
				options.forEach((o) => {
					const last = out[out.length - 1];
					if (o.group != null && last && last.group === o.group) last.items.push(o);
					else out.push({ group: o.group, items: [o] });
				});
				return out.map((g, gi) =>
					g.group == null
						? h(Fragment, { key: "u" + gi }, g.items.map(optionRow))
						: h(
								"div",
								{ key: "g" + gi, role: "group", "aria-labelledby": groupId + gi, className: "qu-menu-groupbox" },
								h("div", { id: groupId + gi, className: "qu-menu-group", role: "presentation" }, g.group),
								g.items.map(optionRow)
						  )
				);
			};
			const list = (popProps) =>
				h(
					Popover,
					Object.assign({ open, anchorRef, role: "listbox", "aria-busy": loading || undefined, onClose: () => setOpen(false), onKeyDown }, popProps),
					loading && !options.length ? menuLoadingRow(t) : null,
					rows(),
					loading && options.length ? menuLoadingRow(t) : null
				);
			return { selected, open, trigger, list };
		}

		/**
		 * options: [{ value, label, desc, icon, disabled, group, level }]
		 * group：分组名，相邻同组的选项归到一个小标题下；level：缩进层级（1、2…，库 › 文件夹 › 子文件夹），按钮上仍只显示 label。
		 */
		function Select(props) {
			const t = useT();
			const { placeholder = t("select"), size = "md", block, className, style, "aria-label": ariaLabel } = props;
			const lb = useListbox(props);
			const selected = lb.selected;
			return h(
				"div",
				{ className: cx("qu-select", className), style, "data-size": size, "data-block": flag(block) },
				h(
					"button",
					Object.assign({}, lb.trigger, { id: props.id, className: "qu-select-trigger", "aria-label": ariaLabel }),
					selected && selected.icon ? selected.icon : null,
					h("span", { className: "qu-select-value", "data-placeholder": flag(!selected) }, selected ? selected.label : placeholder),
					h(Icons.ChevronDown, { className: "qu-select-chev" })
				),
				lb.list({ matchWidth: true })
			);
		}

		/**
		 * 句子里的选择：「我想要一个 [在窗口外 ▾] 的侧边栏」。触发器是主题色文字 + 小箭头，没有框；
		 * 列表、键盘和 Select 相同。options / value / defaultValue / onChange / aria-label / disabled。
		 */
		function InlineSelect(props) {
			const t = useT();
			const { placeholder = t("select"), className, style, "aria-label": ariaLabel } = props;
			const lb = useListbox(props);
			const selected = lb.selected;
			const text = selected ? selected.label : placeholder;
			return h(
				Fragment,
				null,
				h(
					"button",
					Object.assign({}, lb.trigger, {
						id: props.id,
						className: cx("qu-inline-select", className),
						style,
						"data-placeholder": flag(!selected),
						"aria-label": ariaLabel && typeof text === "string" ? ariaLabel + ", " + text : ariaLabel
					}),
					h("span", { className: "qu-inline-select-text" }, text),
					h(Icons.ChevronDown, { className: "qu-inline-select-chev" })
				),
				lb.list(null)
			);
		}

		/* ------------------------------------------------------------ Switch / Checkbox / Radio */

		/** 手机模式下换成 bridge.Switch（移动端开关 40 × 24）。 */
		function Switch(props) {
			const phone = usePhoneMode();
			return phone && phone.Switch ? h(phone.Switch, props) : h(DeskSwitch, props);
		}
		function DeskSwitch(props) {
			const { checked, defaultChecked = false, onChange, size = "md", disabled, className, ...rest } = props;
			const [on, setOn] = useControllable(checked, defaultChecked, onChange);
			return h(
				"button",
				Object.assign({}, rest, {
					type: "button",
					role: "switch",
					"aria-checked": !!on,
					className: cx("qu-switch", className),
					"data-size": size,
					disabled,
					onClick: () => setOn(!on)
				})
			);
		}

		/** 带文字的开关行：<SwitchField label="…" checked onChange /> */
		function SwitchField(props) {
			const { label, ...rest } = props;
			const id = useId();
			return h("span", { className: "qu-choice", "data-disabled": flag(rest.disabled), style: { alignItems: "center" } }, h(Switch, Object.assign({ id, "aria-labelledby": id + "-l" }, rest)), h("span", { id: id + "-l", onClick: () => document.getElementById(id) && document.getElementById(id).click() }, label));
		}

		function Checkbox(props) {
			const { checked, defaultChecked = false, indeterminate, onChange, disabled, children, desc, className, style } = props;
			const [on, setOn] = useControllable(checked, defaultChecked, onChange);
			const state = indeterminate ? "mixed" : !!on;
			return h(
				"label",
				{ className: cx("qu-choice", className), style, "data-disabled": flag(disabled) },
				h(
					"button",
					{ type: "button", role: "checkbox", "aria-checked": state, className: "qu-check", disabled, onClick: () => setOn(!on) },
					indeterminate ? h(Icons.Minus) : on ? h(Icons.Check) : null
				),
				children ? h("span", { className: "qu-choice-text" }, children, desc ? h("span", { className: "qu-choice-desc" }, desc) : null) : null
			);
		}

		/** options: [{ value, label, desc, disabled }] */
		function RadioGroup(props) {
			const { options, value, defaultValue, onChange, row, disabled, className, "aria-label": ariaLabel } = props;
			const [current, setCurrent] = useControllable(value, defaultValue, onChange);
			const refs = useRef([]);
			const move = (from, dir) => {
				const n = options.length;
				for (let k = 1; k <= n; k++) {
					const i = (from + dir * k + n) % n;
					if (!options[i].disabled) {
						setCurrent(options[i].value);
						if (refs.current[i]) refs.current[i].focus();
						return;
					}
				}
			};
			return h(
				"div",
				{ role: "radiogroup", "aria-label": ariaLabel, className: cx("qu-radio-group", className), "data-row": flag(row) },
				options.map((o, i) =>
					h(
						"label",
						{ key: String(o.value), className: "qu-choice", "data-disabled": flag(disabled || o.disabled) },
						h("button", {
							ref: (el) => (refs.current[i] = el),
							type: "button",
							role: "radio",
							"aria-checked": o.value === current,
							tabIndex: o.value === current || (current === undefined && i === 0) ? 0 : -1,
							className: "qu-check",
							"data-radio": "",
							disabled: disabled || o.disabled,
							onClick: () => setCurrent(o.value),
							onKeyDown: (e) => {
								if (e.key === "ArrowDown" || e.key === "ArrowRight") {
									e.preventDefault();
									move(i, 1);
								} else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
									e.preventDefault();
									move(i, -1);
								}
							}
						}),
						h("span", { className: "qu-choice-text" }, o.label, o.desc ? h("span", { className: "qu-choice-desc" }, o.desc) : null)
					)
				)
			);
		}

		/* ------------------------------------------------------------ Segmented / Tabs */

		/** options: [{ value, label, icon }] */
		/**
		 * 滑块 / 下划线共用：量出第 index 项相对容器的位置和宽度，变了就滑过去。
		 * 第一次定位、以及从 0 宽（容器原先被隐藏）变过来时不播动画。
		 */
		function useSlider(index, rootRef, itemRefs, deps) {
			const [box, setBox] = useState(null);
			const [animate, setAnimate] = useState(false);
			useLayoutEffect(() => {
				const measure = () => {
					const el = itemRefs.current[index];
					if (!el || !el.offsetWidth) return setBox(null);
					setBox((prev) => {
						const next = { x: el.offsetLeft, w: el.offsetWidth };
						return prev && prev.x === next.x && prev.w === next.w ? prev : next;
					});
				};
				measure();
				if (typeof ResizeObserver !== "function" || !rootRef.current) return undefined;
				const ro = new ResizeObserver(measure);
				ro.observe(rootRef.current);
				// 各项宽度变了（数字变长、换语言）也要重新量
				itemRefs.current.forEach((el) => el && ro.observe(el));
				return () => ro.disconnect();
			}, [index].concat(deps)); // eslint-disable-line
			useEffect(() => {
				if (!box) return setAnimate(false);
				if (animate) return undefined;
				const id = requestAnimationFrame(() => setAnimate(true));
				return () => cancelAnimationFrame(id);
			}, [box]); // eslint-disable-line
			return [box, animate];
		}

		/**
		 * labels="selected" 用：只有选中项显示文字。切换时布局一步到位，再用 FLIP 把底色、滑块、各项从原来看到的位置滑过去，
		 * 只动 transform / opacity（交给合成层播，主线程这时被别的事占住，比如切过去要挂一整页，也照样走；
		 * 原来是各项 width 过渡，每帧都要主线程排版，一忙就停住）。起点在渲染时量（DOM 还是切换前的样子，
		 * 半路再切从半路接着滑）。减少动效时直接跳。
		 */
		const SEG_FLIP = { duration: 260, easing: "cubic-bezier(0.16, 1, 0.3, 1)", id: "qu-seg-flip" };
		function segSnap(root, thumb, els) {
			const box = (el) => {
				if (!el) return null;
				const r = el.getBoundingClientRect();
				return { x: r.left, w: r.width };
			};
			return { root: box(root), thumb: box(thumb), items: els.map(box) };
		}
		function segStop(root, thumb, els) {
			for (const el of [root, thumb, ...els]) {
				if (!el || typeof el.getAnimations !== "function") continue;
				for (const a of el.getAnimations({ subtree: el === root })) if (a.id === SEG_FLIP.id) a.cancel();
			}
		}
		function useSegFlip(on, index, count, rootRef, itemRefs, thumbRef, deps) {
			const shown = useRef(null);
			const from = useRef(null);
			const busy = useRef(false);
			if (on && shown.current !== null && shown.current !== index && from.current === null && rootRef.current) {
				from.current = segSnap(rootRef.current, thumbRef.current, itemRefs.current.slice(0, count));
			}
			useLayoutEffect(() => {
				if (!on) return undefined;
				const root = rootRef.current;
				const thumb = thumbRef.current;
				const els = itemRefs.current.slice(0, count);
				const before = shown.current !== null && shown.current !== index ? from.current : null;
				shown.current = index;
				from.current = null;
				if (!root || !thumb) return undefined;
				segStop(root, thumb, els);
				busy.current = false;
				const sel = els[index];
				if (!sel || !sel.offsetWidth) {
					thumb.style.visibility = "hidden";
					return undefined;
				}
				thumb.style.visibility = "";
				thumb.removeAttribute("data-animate");
				const x = sel.offsetLeft;
				thumb.style.width = sel.offsetWidth + "px";
				thumb.style.transform = "translateX(" + x + "px)";
				if (!before || !before.root || !before.thumb || reducedMotion(root) || typeof thumb.animate !== "function") return undefined;
				const after = segSnap(root, thumb, els);
				if (!after.root.w || !after.thumb.w) return undefined;
				busy.current = true;
				// 底色（::before）从原来的位置和宽度伸缩过去；滑块同理；各项从原来的位置平移回来；新出来的名字淡入。
				const bgDx = before.root.x - after.root.x;
				// 不认 pseudoElement 的引擎会把整个分段器拿去伸缩：那时底色直接跳。
				const pseudo = typeof KeyframeEffect === "function" && "pseudoElement" in KeyframeEffect.prototype;
				if (pseudo && (Math.abs(bgDx) >= 0.5 || Math.abs(before.root.w - after.root.w) >= 0.5)) {
					root.animate([{ transform: "translateX(" + bgDx + "px) scaleX(" + before.root.w / after.root.w + ")" }, { transform: "none" }], { ...SEG_FLIP, pseudoElement: "::before" });
				}
				const slide = thumb.animate([{ transform: "translateX(" + (x + before.thumb.x - after.thumb.x) + "px) scaleX(" + before.thumb.w / after.thumb.w + ")" }, { transform: "translateX(" + x + "px)" }], SEG_FLIP);
				els.forEach((el, i) => {
					const was = before.items[i];
					const now = after.items[i];
					if (!el || !was || !now) return;
					const dx = was.x - now.x;
					if (Math.abs(dx) >= 0.5) el.animate([{ transform: "translateX(" + dx + "px)" }, { transform: "none" }], SEG_FLIP);
				});
				const label = sel.querySelector(".qu-seg-label");
				if (label) label.animate([{ opacity: 0 }, { opacity: 1 }], { ...SEG_FLIP, duration: 180, delay: 60, fill: "backwards" });
				const done = () => (busy.current = false);
				slide.finished.then(done, done);
				return undefined;
			}, [on, index, count].concat(deps)); // eslint-disable-line
			// 容器尺寸变了（换语言、父级变宽）就重新贴一次滑块；动画中不打断
			useEffect(() => {
				if (!on || typeof ResizeObserver !== "function" || !rootRef.current) return undefined;
				const ro = new ResizeObserver(() => {
					const sel = itemRefs.current[index];
					const thumb = thumbRef.current;
					if (busy.current || !thumb || !sel || !sel.offsetWidth) return;
					thumb.removeAttribute("data-animate");
					thumb.style.width = sel.offsetWidth + "px";
					thumb.style.transform = "translateX(" + sel.offsetLeft + "px)";
				});
				ro.observe(rootRef.current);
				return () => ro.disconnect();
			}, [on, index, count]); // eslint-disable-line
		}

		/**
		 * options: [{ value, label, icon, title, disabled, id, controls }]
		 * disabled：整组禁用。role: "radiogroup"（默认）| "tablist"（当标签页用：各项 role=tab，option.id / controls 写到 id / aria-controls）。
		 * labels: "all"（默认）| "selected"（只显示选中项文字，其余只剩图标；切换时宽度过渡）。
		 * 超过 4 项时放不下就横向滚动，选中项自动滚进可见范围。
		 */
		function Segmented(props) {
			const { options, value, defaultValue, onChange, size = "md", block, disabled, role, labels, className, "aria-label": ariaLabel } = props;
			const [current, setCurrent] = useControllable(value, defaultValue, onChange);
			const rootRef = useRef(null);
			const itemRefs = useRef([]);
			const thumbRef = useRef(null);
			const tabs = role === "tablist";
			const collapse = labels === "selected";
			const many = options.length > 4;
			const index = options.findIndex((o) => o.value === current);
			const [thumb, animate] = useSlider(collapse ? -1 : index, rootRef, itemRefs, [options.length, size]);
			useSegFlip(collapse, index, options.length, rootRef, itemRefs, thumbRef, [size]);
			const off = (o) => !!(disabled || o.disabled);
			const firstOn = options.findIndex((o) => !off(o));
			// 放不下时把选中项滚进来（只动横向，不带着整页滚）
			useEffect(() => {
				const r = rootRef.current;
				const el = itemRefs.current[index];
				if (!many || !r || !el || r.scrollWidth <= r.clientWidth) return;
				if (el.offsetLeft < r.scrollLeft) r.scrollLeft = el.offsetLeft - 4;
				else if (el.offsetLeft + el.offsetWidth > r.scrollLeft + r.clientWidth) r.scrollLeft = el.offsetLeft + el.offsetWidth - r.clientWidth + 4;
			}, [index, many]);
			const textOf = (o) => o.title || (typeof o.label === "string" ? o.label : undefined);
			// 项上的角标：badge true = 小点，数字 = 计数（0 / false 不出）；badgeTone "danger"（默认，未读）| "warn"（等你处理）。
			// 有图标时挂在图标右上角（labels="selected" 收起的项也看得到），没图标时跟在文字后面
			const badgeOf = (o) =>
				o.badge === true || o.badge > 0
					? h("span", { className: "qu-badge qu-seg-badge", "data-dot": flag(o.badge === true), "data-tone": o.badgeTone && o.badgeTone !== "danger" ? o.badgeTone : undefined, "aria-hidden": true }, o.badge === true ? null : o.badge > 99 ? "99+" : String(o.badge))
					: null;
			const step = (i, d) => {
				const n = options.length;
				for (let k = 1; k <= n; k++) {
					const j = (((i + d * k) % n) + n) % n;
					if (!off(options[j])) return j;
				}
				return -1;
			};
			const go = (j) => {
				if (j < 0) return;
				setCurrent(options[j].value);
				if (itemRefs.current[j]) itemRefs.current[j].focus();
			};
			return h(
				"div",
				{
					ref: rootRef,
					role: tabs ? "tablist" : "radiogroup",
					"aria-label": ariaLabel,
					"aria-disabled": disabled || undefined,
					className: cx("qu-seg", className),
					"data-size": size,
					"data-block": flag(block),
					"data-thumb": flag(collapse || thumb),
					"data-labels": collapse ? "selected" : undefined,
					"data-many": flag(many),
					"data-disabled": flag(disabled)
				},
				collapse
					? h("span", { ref: thumbRef, className: "qu-seg-thumb", "aria-hidden": true })
					: thumb
					? h("span", {
							className: "qu-seg-thumb",
							"aria-hidden": true,
							"data-animate": flag(animate),
							style: { width: thumb.w, transform: "translateX(" + thumb.x + "px)" }
					  })
					: null,
				options.map((o, i) => {
					const on = o.value === current;
					const showLabel = !collapse || on;
					return h(
						"button",
						{
							key: String(o.value),
							ref: (el) => (itemRefs.current[i] = el),
							type: "button",
							id: o.id,
							role: tabs ? "tab" : "radio",
							"aria-checked": tabs ? undefined : on,
							"aria-selected": tabs ? on : undefined,
							"aria-controls": tabs ? o.controls : undefined,
							"aria-label": o.label && showLabel ? undefined : textOf(o),
							title: o.title || (collapse && !on ? textOf(o) : undefined),
							tabIndex: on || (index < 0 && i === firstOn) ? 0 : -1,
							disabled: off(o) || undefined,
							className: "qu-seg-item",
							onClick: () => setCurrent(o.value),
							onKeyDown: (e) => {
								if (e.key === "Home") return e.preventDefault(), go(step(-1, 1));
								if (e.key === "End") return e.preventDefault(), go(step(options.length, -1));
								const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
								if (!d) return;
								e.preventDefault();
								go(step(i, d));
							}
						},
						o.icon && badgeOf(o) ? h("span", { className: "qu-seg-icon" }, o.icon, badgeOf(o)) : o.icon || null,
						showLabel && o.label ? (collapse ? h("span", { className: "qu-seg-label" }, o.label) : o.label) : null,
						!o.icon && badgeOf(o) ? badgeOf(o) : null
					);
				})
			);
		}

		/** items: [{ value, label, count, icon }]；variant: "line"（默认，下划线）| "pill"（胶囊筛选：选中项浅底加粗，可换行）；size: "md"（默认）| "sm"（紧凑：字小一号、左右内边距收窄，pill 高 28） */
		function Tabs(props) {
			const { items, value, defaultValue, onChange, className, variant, size } = props;
			const pill = variant === "pill";
			const [current, setCurrent] = useControllable(value, defaultValue, onChange);
			const refs = useRef([]);
			const rootRef = useRef(null);
			const index = items.findIndex((it) => it.value === current);
			const [bar, animate] = useSlider(index, rootRef, refs, [items.length]);
			// 放不下时整排横向滚动（components.css）：选中项滚进可见处；只有竖向滚轮的鼠标也能左右滚。
			useEffect(() => {
				const root = rootRef.current;
				const el = refs.current[index];
				if (pill || !root || !el || root.scrollWidth <= root.clientWidth) return;
				const left = el.offsetLeft - 8;
				const right = el.offsetLeft + el.offsetWidth + 8 - root.clientWidth;
				if (root.scrollLeft > left) root.scrollLeft = Math.max(0, left);
				else if (root.scrollLeft < right) root.scrollLeft = right;
			}, [index, items.length, pill]);
			useEffect(() => {
				const root = rootRef.current;
				if (pill || !root) return undefined;
				const wheel = (e) => {
					if (root.scrollWidth <= root.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.deltaY === 0) return;
					const max = root.scrollWidth - root.clientWidth;
					if ((e.deltaY < 0 && root.scrollLeft <= 0) || (e.deltaY > 0 && root.scrollLeft >= max)) return;
					e.preventDefault();
					root.scrollLeft += e.deltaY;
				};
				root.addEventListener("wheel", wheel, { passive: false });
				return () => root.removeEventListener("wheel", wheel);
			}, [pill]);
			const go = (i) => {
				const it = items[(i + items.length) % items.length];
				setCurrent(it.value);
				const el = refs.current[(i + items.length) % items.length];
				if (el) el.focus();
			};
			return h(
				"div",
				{ ref: rootRef, role: "tablist", "aria-label": props["aria-label"], className: cx("qu-tabs", className), "data-bar": flag(bar && !pill), "data-variant": pill ? "pill" : undefined, "data-size": size === "sm" ? "sm" : undefined },
				bar && !pill ? h("span", { className: "qu-tabs-bar", "aria-hidden": true, "data-animate": flag(animate), style: { width: bar.w, transform: "translateX(" + bar.x + "px)" } }) : null,
				items.map((it, i) =>
					h(
						"button",
						{
							key: String(it.value),
							ref: (el) => (refs.current[i] = el),
							type: "button",
							role: "tab",
							"aria-selected": it.value === current,
							tabIndex: it.value === current || (!items.some((x) => x.value === current) && i === 0) ? 0 : -1,
							className: "qu-tab",
							onClick: () => setCurrent(it.value),
							onKeyDown: (e) => {
								if (e.key === "ArrowRight") go(i + 1);
								else if (e.key === "ArrowLeft") go(i - 1);
								else if (e.key === "Home") (e.preventDefault(), go(0));
								else if (e.key === "End") (e.preventDefault(), go(items.length - 1));
							}
						},
						it.icon || null,
						it.label,
						it.count != null ? h("span", { className: "qu-tab-count" }, it.count) : null
					)
				)
			);
		}

		/* ------------------------------------------------------------ Card */

		// 透传 role / tabIndex / id / 键盘焦点事件 / aria-* / data-* 和 ref（RadioCards 这类自己管语义的用法）
		const Card = React.forwardRef(function Card(props, ref) {
			const { icon: ic, title, desc, extra, footer, children, elevated, interactive, selected, onClick, className, style, ellipsis } = props;
			const head = ic || title || desc || extra;
			const descId = useId();
			const pass = {};
			for (const k in props) if (k === "role" || k === "tabIndex" || k === "id" || k === "onKeyDown" || k === "onFocus" || k === "onBlur" || k.startsWith("aria-") || k.startsWith("data-")) pass[k] = props[k];
			if (interactive && extra && !props.role) return cardWithHit(props, ref, descId); // 自己管语义的（RadioCards）仍整卡一个元素
			return h(
				interactive ? "button" : "div",
				Object.assign(pass, {
					ref,
					disabled: interactive ? props.disabled || undefined : undefined,
					type: interactive ? "button" : undefined,
					className: cx("qu-card", className),
					style: interactive ? Object.assign({ textAlign: "left", font: "inherit", color: "inherit", width: "100%" }, style) : style,
					"data-elevated": flag(elevated),
					"data-interactive": flag(interactive),
					"data-selected": flag(selected),
					"aria-pressed": pass["aria-pressed"] !== undefined ? pass["aria-pressed"] : interactive && selected !== undefined && !props.role ? !!selected : undefined,
					"data-ellipsis": flag(ellipsis),
					onClick
				}),
				head
					? h(
							"div",
							{ className: "qu-card-head" },
							ic ? h("div", { className: "qu-card-icon" }, ic) : null,
							h("div", { className: "qu-card-titles" }, title ? h("h3", { className: "qu-card-title" }, title) : null, desc ? h("p", { className: "qu-card-desc" }, desc) : null),
							extra ? h("div", { className: "qu-card-extra" }, extra) : null
					  )
					: null,
				children ? h("div", { className: "qu-card-body", style: head ? undefined : { marginTop: 0 } }, children) : null,
				footer ? h("div", { className: "qu-card-foot" }, footer) : null
			);
		});

		/* ------------------------------------------------------------ RadioCards（gap-form） */

		/**
		 * 网格里按方向键找下一项：←→ 前后一项，↑↓ 按实际排版跳一行（按 offsetTop 数每行几个），Home / End 到头尾。
		 * ok(i) 为 false 的项（禁用）跳过。返回新下标，没有合适的返回 -1。
		 */
		function gridStep(els, i, key, ok) {
			const n = els.length;
			const find = (from, d) => {
				for (let j = from; j >= 0 && j < n; j += d) if (ok(j)) return j;
				return -1;
			};
			if (key === "Home") return find(0, 1);
			if (key === "End") return find(n - 1, -1);
			if (key === "ArrowRight" || key === "ArrowLeft") {
				const d = key === "ArrowRight" ? 1 : -1;
				const j = find(i + d, d);
				return j >= 0 ? j : find(d > 0 ? 0 : n - 1, d);
			}
			if (key === "ArrowDown" || key === "ArrowUp") {
				const top = els[0] ? els[0].offsetTop : 0;
				let cols = 0;
				while (cols < n && els[cols] && els[cols].offsetTop === top) cols++;
				cols = Math.max(1, cols);
				const d = key === "ArrowDown" ? cols : -cols;
				for (let j = i + d; j >= 0 && j < n; j += d) if (ok(j)) return j;
				return -1;
			}
			return -1;
		}

		/**
		 * 单选卡组（选行业、选提问选项）。options: [{ value, title, desc, icon, extra, children, disabled }]
		 * value / defaultValue / onChange；deselectable：再点一次已选的卡取消选中（值变 null）。
		 * multiple：多选（checkbox 语义，值是数组）。columns：固定列数，不给就按 minWidth（默认 180）自动排。
		 * 键盘：焦点只停在一张卡上，方向键移动（单选时同时选中），空格 / 回车切换。
		 */
		function RadioCards(props) {
			const { options, value, defaultValue, onChange, multiple, deselectable, columns, minWidth = 180, disabled, className, style, "aria-label": ariaLabel, "aria-labelledby": labelledBy } = props;
			const [current, setCurrent] = useControllable(value, defaultValue !== undefined ? defaultValue : multiple ? [] : null, onChange);
			const refs = useRef([]);
			const list = multiple ? (Array.isArray(current) ? current : []) : null;
			const isOn = (v) => (multiple ? list.includes(v) : current === v);
			const off = (o) => !!(disabled || o.disabled);
			const ok = (j) => options[j] && !off(options[j]);
			const toggle = (v) => {
				if (multiple) setCurrent(isOn(v) ? list.filter((x) => x !== v) : list.concat([v]));
				else if (current === v) deselectable && setCurrent(null);
				else setCurrent(v);
			};
			const checkedIdx = options.findIndex((o) => isOn(o.value) && !off(o));
			const [focusIdx, setFocusIdx] = useState(-1);
			const stop = focusIdx >= 0 && ok(focusIdx) ? focusIdx : checkedIdx >= 0 ? checkedIdx : options.findIndex((o) => !off(o));
			const gridStyle = Object.assign({ gridTemplateColumns: columns ? "repeat(" + columns + ", minmax(0, 1fr))" : "repeat(auto-fill, minmax(min(" + minWidth + "px, 100%), 1fr))" }, style);
			return h(
				"div",
				{ role: multiple ? "group" : "radiogroup", "aria-label": ariaLabel, "aria-labelledby": labelledBy, "aria-disabled": disabled || undefined, className: cx("qu-radio-cards", className), style: gridStyle },
				options.map((o, i) =>
					h(
						Card,
						{
							key: String(o.value),
							ref: (el) => (refs.current[i] = el),
							interactive: true,
							selected: isOn(o.value),
							role: multiple ? "checkbox" : "radio",
							"aria-checked": isOn(o.value),
							"data-choice": multiple ? "check" : "radio",
							disabled: off(o),
							tabIndex: i === stop ? 0 : -1,
							icon: o.icon,
							title: o.title,
							desc: o.desc,
							extra: h("span", { className: "qu-radio-card-mark", "aria-hidden": true }, isOn(o.value) ? h(Icons.Check) : null),
							onFocus: () => setFocusIdx(i),
							onClick: () => toggle(o.value),
							onKeyDown: (e) => {
								const j = gridStep(refs.current.slice(0, options.length), i, e.key, ok);
								if (j < 0) return;
								e.preventDefault();
								setFocusIdx(j);
								if (!multiple) setCurrent(options[j].value);
								if (refs.current[j]) refs.current[j].focus();
							}
						},
						o.children
					)
				)
			);
		}
		/**
		 * 可点卡 + 独立的 extra：主体是标题里的按钮（::after 覆盖整卡），extra、正文和底部里的控件在上层。
		 * 按钮的 aria-describedby 自动指向 desc（读屏读完标题接着读说明 / 状态行）；传了 aria-describedby 时两者都挂。
		 */
		function cardWithHit(props, ref, descId) {
			const { icon: ic, title, desc, extra, footer, children, elevated, selected, onClick, className, style, ellipsis, disabled } = props;
			return h(
				"div",
				{
					className: cx("qu-card", className),
					style,
					"data-elevated": flag(elevated),
					"data-interactive": "",
					ref,
					"data-hit": "",
					"data-selected": flag(selected),
					"data-disabled": flag(disabled),
					"data-ellipsis": flag(ellipsis)
				},
				h(
					"div",
					{ className: "qu-card-head" },
					ic ? h("div", { className: "qu-card-icon" }, ic) : null,
					h(
						"div",
						{ className: "qu-card-titles" },
						h(
							"h3",
							{ className: "qu-card-title" },
							h(
								"button",
								{
									type: "button",
									className: "qu-card-hit",
									onClick,
									disabled: disabled || undefined,
									"aria-label": props["aria-label"],
									"aria-describedby": [props["aria-describedby"], desc ? descId : null].filter(Boolean).join(" ") || undefined,
									"aria-pressed": selected !== undefined ? !!selected : undefined
								},
								title
							)
						),
						desc ? h("p", { className: "qu-card-desc", id: descId }, desc) : null
					),
					h("div", { className: "qu-card-extra" }, extra)
				),
				children ? h("div", { className: "qu-card-body" }, children) : null,
				footer ? h("div", { className: "qu-card-foot" }, footer) : null
			);
		}

		/* ------------------------------------------------------------ Settings */

		/**
		 * title：组标题；desc：组说明（标题下一行灰字）。
		 * plain：嵌进 dsh 列表 / 别人的面板时用——没有外框和底色，行没有左右内边距，每行下面一条线。
		 */
		/**
		 * 小节标题：卡片上方那行加粗的字（设置页「界面样式」「版本信息」…）。actions 放在同一行右边（如「复制」按钮）。
		 * as：标题元素，默认 h3。
		 */
		function SectionTitle(props) {
			const { children, actions, as = "h3", id, className, style } = props;
			return h("div", { className: cx("qu-section-head", className), style }, h(as, { id, className: "qu-section-title" }, children), actions ? h("div", { className: "qu-section-actions" }, actions) : null);
		}

		/** title：组标题（小号灰字）；strong：标题用小节标题（SectionTitle）的样子，放在卡片上方。 */
		function SettingsGroup(props) {
			const { title, desc, plain, strong, children, className, style } = props;
			return h(
				"section",
				{ className: cx("qu-settings", className), style, "data-plain": flag(plain) },
				title ? (strong ? h(SectionTitle, { as: "h4" }, title) : h("h4", { className: "qu-settings-title" }, title)) : null,
				desc ? h("p", { className: "qu-settings-desc" }, desc) : null,
				h("div", { className: "qu-settings-box" }, children)
			);
		}

		/**
		 * icon：左边的小图标（18px，有说明时对着标题行）；avatar：左边的头像 / 设备图这类大块（不对标题行，和文字整体上下居中）。
		 * control：右侧控件（Switch / Select / Button / 文字）。onClick 存在时整行可点并显示箭头。
		 * actions：右侧的行操作（「设为主要」这类），在 control 前面；悬停 / 键盘聚焦到行里时才出现，触屏常显（同 ListItem 的 actions）。
		 * stacked：控件另起一整行（宽控件：输入框、分段、长选择）。error：说明下面的红字（行内错误）。
		 * plain：单独嵌进 dsh 列表时用（无左右内边距、下面一条线）；放在 plain 的 SettingsGroup 里不用再写。
		 */
		function SettingsRow(props) {
			const { icon: ic, avatar, title, desc, control, actions, onClick, chevron, className, stacked, error, plain, style } = props;
			const clickable = !!onClick;
			const errId = useId();
			return h(
				"div",
				{
					className: cx("qu-row", className),
					style,
					"data-clickable": flag(clickable),
					"data-stacked": flag(stacked),
					"data-plain": flag(plain),
					"data-invalid": flag(error),
					role: clickable ? "button" : undefined,
					tabIndex: clickable ? 0 : undefined,
					"aria-describedby": clickable && error ? errId : undefined,
					onClick,
					onKeyDown: clickable ? (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onClick(e)) : undefined
				},
				ic ? h("span", { className: "qu-row-icon" }, ic) : null,
				avatar ? h("span", { className: "qu-row-avatar" }, avatar) : null,
				h(
					"div",
					{ className: "qu-row-text" },
					h("div", { className: "qu-row-title" }, title),
					desc ? h("div", { className: "qu-row-desc" }, desc) : null,
					error ? h("div", { id: errId, className: "qu-row-error", role: "alert" }, h(Icons.Error), h("span", null, error)) : null
				),
				control || actions || clickable
					? h("div", { className: "qu-row-control" }, actions ? h("span", { className: "qu-row-actions" }, actions) : null, control, clickable && chevron !== false ? h(Icons.ChevronRight) : null)
					: null
			);
		}

		/* ------------------------------------------------------------ PageHeader */

		function PageHeader(props) {
			const { icon: ic, title, desc, actions, onBack, className } = props;
			const t = useT();
			return h(
				"header",
				{ className: cx("qu-page-head", className) },
				onBack ? h(IconButton, { label: t("back"), icon: h(Icons.ChevronLeft), onClick: onBack }) : null,
				ic ? h("div", { className: "qu-page-head-icon" }, ic) : null,
				h("div", { className: "qu-page-head-titles" }, h("h1", { className: "qu-page-head-title" }, title), desc ? h("p", { className: "qu-page-head-desc" }, desc) : null),
				actions ? h("div", { className: "qu-page-head-actions" }, actions) : null
			);
		}

		/* ------------------------------------------------------------ HeroHeader（gap-layout） */

		/** 页头强调色：名字 → --qu-accent-*（tokens 里定义；没有时 CSS 用写好的兜底色）。 */
		const HERO_ACCENTS = ["violet", "indigo", "blue", "teal", "green", "amber", "orange", "pink", "magenta"];

		/**
		 * 页头右边的线稿插图（扩展、知识库、自动化、插件、团队、工作台页共用）：左边虚线花边章、中间一张纸（各页自己的画）、
		 * 纸角一个强调色花边章（本页图标）、右上一个灰章。出场：纸先落下，三个章依次弹出；之后两边图标上下浮、强调色章轻摆。
		 * 颜色只用 --qu-hero-*（由 .qu-hero / .qu-hero-art 从 --qu-* 算出）。内容是组件库里写死的常量，不含外部输入。
		 */
		function scallopPath(n, r, bump, cx0, cy0) {
			let d = "";
			const steps = n * 12;
			for (let i = 0; i <= steps; i++) {
				const a = (i / steps) * Math.PI * 2;
				const rr = r + bump * Math.cos(n * a);
				d += (i ? "L" : "M") + (cx0 + rr * Math.cos(a)).toFixed(2) + " " + (cy0 + rr * Math.sin(a)).toFixed(2);
			}
			return d + "Z";
		}
		let artCache = null;
		function pageArtHTML(kind) {
			if (!artCache) {
				const SCALLOP = scallopPath(10, 26, 3.2, 30, 30);
				const ICONS = {
					heart: '<path d="M12 19s-7-4.2-7-8.6A3.6 3.6 0 0 1 12 8.6a3.6 3.6 0 0 1 7 1.8C19 14.8 12 19 12 19Z"/>',
					smile: '<circle cx="12" cy="12" r="8"/><path d="M9 10h.01M15 10h.01M8.8 14c1.8 2 4.6 2 6.4 0"/>',
					check: '<path d="m6 12.5 4 4 8-9"/>',
					star: '<path d="m12 4 2.4 5 5.4.7-4 3.8 1 5.3L12 16.3l-4.8 2.5 1-5.3-4-3.8 5.4-.7z"/>',
					plus: '<path d="M12 6v12M6 12h12"/>',
					hourglass: '<path d="M7 4h10M7 20h10M8 4v3l4 4 4-4V4M8 20v-3l4-4 4 4v3"/>',
					chat: '<path d="M5 6h14v9H11l-4 3v-3H5z"/>',
					kb: '<ellipse cx="12" cy="6.5" rx="6.5" ry="2.5"/><path d="M5.5 6.5v11c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5v-11M5.5 12c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5"/>',
					ext: '<path d="M12 3.5c2 0 3 1.3 3 3v1.5h1.5c1.7 0 3 1 3 3s-1.3 3-3 3H15v1.5c0 1.7-1 3-3 3s-3-1.3-3-3V14H7.5c-1.7 0-3-1-3-3s1.3-3 3-3H9V6.5c0-1.7 1-3 3-3Z"/>',
					clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
					plug: '<path d="M9 3.5v4M15 3.5v4M6.5 7.5h11v3a5.5 5.5 0 0 1-11 0zM12 16v4.5"/>',
					// lucide:layout-dashboard（icones）
					wb: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
					team: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.8 5.5-4.8s4.9 1.8 5.5 4.8"/><circle cx="16.5" cy="9.5" r="2.6"/><path d="M16 14.3c2.3 0 4 1.5 4.5 4.2"/>'
				};
				const ILL = 'stroke="var(--qu-hero-ill)"';
				const cell = (x, y, w, hh, on) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + hh + '" rx="4" fill="var(' + (on ? "--qu-hero-accent-bg" : "--qu-hero-ill-bg") + ')" stroke="var(' + (on ? "--qu-hero-accent, var(--qu-primary)" : "--qu-hero-ill") + ')"/>';
				const PAPER = {
					kb: '<g transform="rotate(-3 75 55)"><path d="M75 8c-11-4-31-5-51-2v92c20-3 40-2 51 2z" fill="var(--qu-hero-paper)" ' + ILL + '/><path d="M75 8c11-4 31-5 51-2v92c-20-3-40-2-51 2z" fill="var(--qu-hero-paper)" ' + ILL + '/><path d="M75 8v92" ' + ILL + '/><path d="M33 26h32M33 34h32M33 42h32M33 50h26M33 58h32M85 26h32M85 34h32M85 42h28M85 50h32" ' + ILL + ' stroke-width="1.6"/><path d="M92 82c4-3 8 2 12-1s6 1 10-1" stroke="var(--qu-subtle)" stroke-width="1"/></g>',
					ext: '<g transform="rotate(-3 75 55)"><rect x="18" y="10" width="114" height="86" rx="6" fill="var(--qu-hero-paper)" ' + ILL + "/>" + cell(30, 22, 42, 26) + cell(78, 22, 42, 26) + cell(30, 56, 42, 26) + cell(78, 56, 42, 26, true) + "</g>",
					// 工作台：一块高低错开的看板（和扩展页四个一样大的格子分开），右下那块是强调色
					wb: '<g transform="rotate(3 75 55)"><rect x="18" y="10" width="114" height="86" rx="6" fill="var(--qu-hero-paper)" ' + ILL + "/>" + cell(30, 22, 42, 36) + cell(78, 22, 42, 20) + cell(30, 64, 42, 20) + cell(78, 48, 42, 36, true) + "</g>",
					auto:
						'<g transform="rotate(-3 75 55)"><rect x="16" y="8" width="118" height="90" rx="6" fill="var(--qu-hero-paper)" ' + ILL + '/><path d="M16 28h118" ' + ILL + "/>" +
						[0, 1, 2, 3].map((c) => [0, 1].map((r) => cell(26 + c * 26, 38 + r * 24, 20, 15, c === 1 && r === 1)).join("")).join("") +
						"</g>",
					plug: '<g transform="rotate(3 75 55)"><rect x="20" y="10" width="110" height="86" rx="6" fill="var(--qu-hero-paper)" ' + ILL + "/>" + cell(32, 24, 18, 18) + '<path d="M58 29h58M58 37h40" ' + ILL + ' stroke-width="1.6"/>' + cell(32, 52, 18, 18, true) + '<path d="M58 57h58M58 65h34" ' + ILL + ' stroke-width="1.6"/><rect x="98" y="78" width="22" height="10" rx="5" fill="var(--qu-hero-ill-bg)" ' + ILL + "/></g>",
					team: '<g transform="rotate(-3 75 55)"><rect x="18" y="10" width="114" height="86" rx="6" fill="var(--qu-hero-paper)" ' + ILL + '/><circle cx="75" cy="34" r="10" fill="var(--qu-hero-accent-bg)" stroke="var(--qu-hero-accent, var(--qu-primary))"/><circle cx="45" cy="72" r="9" fill="var(--qu-hero-ill-bg)" ' + ILL + '/><circle cx="75" cy="74" r="9" fill="var(--qu-hero-ill-bg)" ' + ILL + '/><circle cx="105" cy="72" r="9" fill="var(--qu-hero-ill-bg)" ' + ILL + '/><path d="M69 43 51 63M75 44v21M81 43l18 20" ' + ILL + ' stroke-dasharray="2 3"/></g>'
				};
				const PAGES = {
					ext: { icon: "ext", left: "check", right: "plus" },
					kb: { icon: "kb", left: "heart", right: "smile" },
					auto: { icon: "clock", left: "hourglass", right: "check" },
					plug: { icon: "plug", left: "star", right: "plus" },
					team: { icon: "team", left: "chat", right: "smile" },
					wb: { icon: "wb", left: "star", right: "chat" }
				};
				const ico = (name, color) => '<svg class="qu-hero-ico" viewBox="0 0 24 24" fill="none" stroke="' + color + '" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + ICONS[name] + "</svg>";
				const shape = (fill, stroke) => '<svg class="qu-hero-shape" viewBox="0 0 60 60"><path d="' + SCALLOP + '" fill="' + fill + '" ' + stroke + "/></svg>";
				artCache = {};
				Object.keys(PAGES).forEach((k) => {
					const pg = PAGES[k];
					artCache[k] =
						'<span class="qu-hero-badge qu-hero-b-left">' + shape("none", 'stroke="var(--qu-hero-ill)" stroke-width="1.3" stroke-dasharray="3 4"') + ico(pg.left, "var(--qu-muted)") + "</span>" +
						'<svg class="qu-hero-paper" viewBox="0 0 150 110" fill="none" stroke-width="1.2">' + PAPER[k] + "</svg>" +
						'<span class="qu-hero-badge qu-hero-b-right">' + shape("var(--qu-hero-ill-bg)", 'stroke="var(--qu-hero-ill)" stroke-width="1"') + ico(pg.right, "var(--qu-muted)") + "</span>" +
						'<span class="qu-hero-badge qu-hero-b-acc">' + shape("var(--qu-hero-accent-bg)", "") + ico(pg.icon, "var(--qu-hero-accent, var(--qu-primary))") + "</span>";
				});
			}
			return artCache[kind] || "";
		}
		const PAGE_ART_KINDS = ["ext", "kb", "auto", "plug", "team", "wb"];

		/** accent prop → data-accent（内置名字）或 style 变量（任意 CSS 颜色）。 */
		function accentAttrs(accent, style) {
			if (!accent) return { style };
			if (HERO_ACCENTS.indexOf(accent) >= 0) return { "data-accent": accent, style };
			return { style: Object.assign({ "--qu-hero-accent": accent }, style) };
		}

		/** 页头插图。kind: "ext" | "kb" | "auto" | "plug" | "team" | "wb"（工作台）；accent 同 HeroHeader（放在 HeroHeader 里时不用给，跟着页头）。 */
		function PageArt(props) {
			const { kind, accent, className, style } = props;
			const html = pageArtHTML(kind);
			if (!html) return null;
			return h("span", Object.assign({ className: cx("qu-hero-art", className), "aria-hidden": true, dangerouslySetInnerHTML: { __html: html } }, accentAttrs(accent, style)));
		}

		/**
		 * 大页头：两行大标题——第一行「lead + 荧光笔划过的页名 title + 图标小卡 icon」，第二行 tail；右边插图 art。
		 * accent：页的强调色，"violet" | "indigo" | "blue" | "teal" | "green" | "amber" | "orange" | "pink" | "magenta"（读 --qu-accent-*），
		 *   或任意 CSS 颜色；不给用主题色。art：内置插图名（见 PageArt）或任意元素；窄于 700px 时插图隐藏。
		 * level：标题层级（默认 1）。children：标题下面的一行（筛选、搜索、主按钮），可不给。
		 * top：大标题上面留一行工具行的高度，几个大页的大标题从同一高度开始。true = 22px，数字 = 像素；
		 *   在 Mac 窗口（:root[data-platform="darwin"]）里再加 --dsh-frame-top-clearance（红绿灯那一截）。不给时不留（原样）。
		 * tools：放进那一行的元素（靠右，垂直居中；比行高的会上下溢出，不把大标题往下挤）；给了 tools 等于 top: true。
		 * drag：Mac 窗口里整块页头可以拖动窗口（按钮、输入框、标签等可交互元素除外）。
		 * barSpace：children 那一行的下边距（数字 = 像素，或 CSS 长度），默认 4px；
		 *   页头放在 flex 列里时外边距不和下一节合并，想让下一节的上边距直接接着这一行算就给 0。
		 */
		function HeroHeader(props) {
			const { lead, title, tail, icon: ic, art, accent, level = 1, children, top, tools, drag, barSpace, className, style } = props;
			const artEl = art == null || art === false ? null : typeof art === "string" ? h(PageArt, { kind: art }) : h("span", { className: "qu-hero-art", "aria-hidden": true }, art);
			const hasTop = !!(top || tools);
			const vars = {};
			if (typeof top === "number") vars["--qu-hero-top"] = top + "px";
			if (barSpace != null) vars["--qu-hero-bar-space"] = typeof barSpace === "number" ? barSpace + "px" : barSpace;
			const st = Object.keys(vars).length ? Object.assign(vars, style) : style;
			return h(
				"header",
				Object.assign({ className: cx("qu-hero", className), "data-top": flag(hasTop), "data-window-drag": flag(drag) }, accentAttrs(accent, st)),
				hasTop ? h("div", { className: "qu-hero-tools" }, tools || null) : null,
				h(
					"div",
					{ className: "qu-hero-main" },
					h(
						"h" + Math.min(6, Math.max(1, level)),
						{ className: "qu-hero-title" },
						lead ? h(Fragment, null, lead, " ") : null,
						h("span", { className: "qu-hero-k" }, h("mark", { className: "qu-hero-mark" }, title), ic ? h("span", { className: "qu-hero-chip", "aria-hidden": true }, ic) : null),
						tail ? h(Fragment, null, h("br"), tail) : null
					),
					artEl
				),
				children ? h("div", { className: "qu-hero-bar" }, children) : null
			);
		}

		/* ------------------------------------------------------------ Tag / Badge / Status */

		/**
		 * tone: neutral（默认）| primary | ok | warn | danger | info
		 * onClick：标签本身可点（里面是一个按钮，和关闭按钮并排，不会按钮套按钮）；pressed：可点标签的开关态。
		 * disabled：标签变灰、按钮（含关闭按钮）禁用，点不了。
		 * onClose + closeLabel：关闭按钮和它的读屏文案（默认「移除」，如「取消引用」）。
		 * dot: true | "busy"（圆点闪烁，表示正在处理；减少动效时不闪）。
		 */
		function Tag(props) {
			const { tone = "neutral", size = "md", round, outline, dot, icon: ic, onClose, closeLabel, onClick, pressed, disabled, title, children, className, style } = props;
			const t = useT();
			const lead = dot ? h("span", { className: "qu-tag-dot", "data-busy": flag(dot === "busy") }) : ic || null;
			return h(
				"span",
				{ className: cx("qu-tag", className), style, title: onClick ? undefined : title, "data-tone": tone, "data-size": size, "data-round": flag(round), "data-outline": flag(outline), "data-clickable": flag(onClick), "data-disabled": flag(disabled) },
				onClick ? h("button", { type: "button", className: "qu-tag-main", title, disabled: disabled || undefined, "aria-pressed": pressed !== undefined ? !!pressed : undefined, onClick }, lead, children) : h(Fragment, null, lead, children),
				onClose ? h("button", { type: "button", className: "qu-tag-close", disabled: disabled || undefined, "aria-label": closeLabel || t("remove"), onClick: onClose }, h(Icons.Close)) : null
			);
		}

		/** 数字角标 / 小红点。count 超过 max 显示 max+。tone: danger（默认）| primary | neutral | warn（小黄点） */
		function Badge(props) {
			const { count, max = 99, dot, tone = "danger", className, style } = props;
			if (!dot && (count == null || count <= 0)) return null;
			return h("span", { className: cx("qu-badge", className), style, "data-dot": flag(dot), "data-tone": tone }, dot ? null : count > max ? max + "+" : String(count));
		}

		/** 状态点 + 文字。tone: idle | ok | warn | danger | busy。最宽不超过所在容器；放在 ellipsis 的 Card 说明里时文字单行省略。 */
		function Status(props) {
			return h(
				"span",
				{ className: cx("qu-status", props.className), style: props.style, "data-tone": props.tone || "idle" },
				h("span", { className: "qu-status-dot" }),
				props.children != null && props.children !== false ? h("span", { className: "qu-status-text" }, props.children) : null
			);
		}

		/* ------------------------------------------------------------ Notice */

		const NOTICE_ICONS = { info: Icons.Info, ok: Icons.Ok, warn: Icons.Warn, danger: Icons.Error, neutral: Icons.Info };
		function Notice(props) {
			const { tone = "neutral", title, children, action, icon: ic, className, style, onClose, closeLabel } = props;
			const t = useT();
			const I = NOTICE_ICONS[tone] || Icons.Info;
			return h(
				"div",
				{ className: cx("qu-notice", className), style, "data-tone": tone, role: tone === "danger" ? "alert" : "status" },
				ic === null ? null : h("span", { className: "qu-notice-icon" }, ic || h(I)),
				h("div", { className: "qu-notice-body" }, title ? h("div", { className: "qu-notice-title" }, title) : null, children ? h("div", { className: title ? "qu-notice-text" : undefined }, children) : null),
				action ? h("div", { className: "qu-notice-action" }, action) : null,
				// gap-global：onClose 给了就在最右边放一个关闭按钮
				onClose ? h(IconButton, { size: "sm", label: closeLabel || t("close"), icon: h(Icons.Close), className: "qu-notice-close", tooltip: false, onClick: onClose }) : null
			);
		}

		/* ------------------------------------------------------------ Dialog / Confirm */

		/** 模态层共用：打开时把焦点移进去、Tab 锁在里面、Esc 关闭，关掉后焦点还给原来的元素。 */
		/** 打开着的模态层，最上面的才处理 Esc / Tab。 */
		const modalStack = [];
		function useModal(open, ref, onClose, initialFocus) {
			const closeRef = useRef(onClose);
			closeRef.current = onClose;
			useEffect(() => {
				if (!open) return undefined;
				const token = {};
				modalStack.push(token);
				const prev = document.activeElement;
				const timer = setTimeout(() => {
					const el = ref.current;
					if (!el) return;
					const target = (initialFocus && el.querySelector(initialFocus)) || el.querySelector("[data-autofocus]") || el;
					target.focus();
				}, 0);
				function onKey(e) {
					if (modalStack[modalStack.length - 1] !== token) return;
					if (e.key === "Escape" && closeRef.current) {
						e.stopPropagation();
						closeRef.current();
					}
					// 框里的浮层（Dropdown 面板 / 确认块，挂在 body 上）自己处理过 Tab（preventDefault）时不再抢回焦点
					if (e.key === "Tab" && ref.current && !e.defaultPrevented) trapTab(e, ref.current);
				}
				document.addEventListener("keydown", onKey);
				return () => {
					clearTimeout(timer);
					document.removeEventListener("keydown", onKey);
					const i = modalStack.indexOf(token);
					if (i >= 0) modalStack.splice(i, 1);
					if (prev && prev.focus && document.contains(prev)) prev.focus();
				};
			}, [open]); // eslint-disable-line
		}
		/** <html> 上的主题属性，变了会通知（applyAppearance 跟随系统切换时，已打开的层也跟着变）。 */
		function htmlTheme() {
			const el = typeof document !== "undefined" ? document.documentElement : null;
			return { palette: (el && el.getAttribute("data-qu-palette")) || undefined, mode: (el && el.getAttribute("data-qu-mode")) || undefined };
		}
		function useHtmlTheme() {
			const [theme, setTheme] = useState(htmlTheme);
			useEffect(() => {
				if (typeof MutationObserver !== "function") return undefined;
				const mo = new MutationObserver(() =>
					setTheme((prev) => {
						const next = htmlTheme();
						return prev.palette === next.palette && prev.mode === next.mode ? prev : next;
					})
				);
				mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-qu-palette", "data-qu-mode"] });
				return () => mo.disconnect();
			}, []);
			return theme;
		}
		/** 当前主题：最近的 ThemeRoot，没有就用 <html>。 */
		function useTheme() {
			const ctx = React.useContext(ThemeContext);
			const html = useHtmlTheme();
			return ctx || html;
		}
		/** 挂到 body 上的层（Dialog / Drawer / Toast）要带上所在位置的主题。props 里显式给的优先。 */
		function useLayerTheme(props) {
			const theme = useTheme();
			return {
				"data-qu-palette": (props && props.palette) || theme.palette || undefined,
				"data-qu-mode": (props && props.mode) || theme.mode || undefined
			};
		}
		/**
		 * gap-global：模态层的 z-index。默认走 --qu-z-modal（1010，压在 dsh 设置模态 1000 上面）。
		 * 给了 zIndex（数字）时用它，并在打开期间把浮层 / 提示 / 轻提示的层级（<html> 上的 --qu-z-pop / tip / toast）
		 * 临时抬到它上面，框里的下拉、提示不会被自己的遮罩压住；全部关掉后还原。
		 */
		const layerZStack = [];
		function syncLayerZ() {
			if (typeof document === "undefined") return;
			const st = document.documentElement.style;
			const top = layerZStack.length ? Math.max.apply(null, layerZStack) : 0;
			const set = (name, base, off) => (top + off > base ? st.setProperty(name, String(top + off)) : st.removeProperty(name));
			set("--qu-z-pop", 1020, 10);
			set("--qu-z-tip", 1100, 20);
			set("--qu-z-toast", 1200, 30);
		}
		function useLayerZ(open, zIndex) {
			const z = typeof zIndex === "number" && isFinite(zIndex) ? zIndex : null;
			useEffect(() => {
				if (!open || z == null) return undefined;
				layerZStack.push(z);
				syncLayerZ();
				return () => {
					const i = layerZStack.indexOf(z);
					if (i >= 0) layerZStack.splice(i, 1);
					syncLayerZ();
				};
			}, [open, z]);
			return z == null ? undefined : { zIndex: z };
		}

		/* ------------------------------------------------------------ 手机模式（G11） */

		/**
		 * 手机 App 里，桌面组件直接画成移动端组件（不再靠宿主 CSS 换皮）。bridge 由移动端库给（m.phoneBridge）：
		 *   { Dialog, Drawer：组件；actionSheet(props) → 元素或 null（null 时还用桌面的）；tooltip: false 不出文字提示 }
		 * setPhoneMode(bridge | null) 全局开关；<PhoneModeContext.Provider value={bridge | false}> 只管一棵子树（优先）。
		 * 打开后 Dropdown 一律用底部菜单（sheet="auto" 时），Dialog / ConfirmDialog / Drawer 是底部面板，Tooltip 不出。
		 */
		const PhoneModeContext = React.createContext(undefined);
		let phoneBridge = null;
		const phoneSubs = new Set();
		function setPhoneMode(bridge) {
			phoneBridge = bridge || null;
			phoneSubs.forEach((f) => f());
		}
		function subscribePhone(f) {
			phoneSubs.add(f);
			return () => phoneSubs.delete(f);
		}
		const getPhone = () => phoneBridge;
		/** 当前的手机模式 bridge（没开是 null）。 */
		function usePhoneMode() {
			const scoped = React.useContext(PhoneModeContext);
			const global = React.useSyncExternalStore ? React.useSyncExternalStore(subscribePhone, getPhone, getPhone) : phoneBridge;
			return scoped !== undefined ? scoped || null : global;
		}

		/** 手机模式下换成 bridge.Dialog（移动端底部面板），否则是桌面的居中对话框。 */
		function Dialog(props) {
			const phone = usePhoneMode();
			return phone && phone.Dialog ? h(phone.Dialog, props) : h(DeskDialog, props);
		}

		/**
		 * cover：标题上方通栏的头图区（活动 / 权益弹窗），元素由调用方给（标题文字 + 可选背景图）；
		 * 组件只管布局：贴顶、上圆角、内边距、最小高度 120、默认淡主题色底，coverStyle / coverClassName 可改。
		 * 有 cover 时关闭按钮浮在右上角；没给 title 就不画标题行。
		 * dismissible: false：点遮罩、按 Esc 都不关，只能点框里的关闭按钮（WhatsNew）。
		 */
		function DeskDialog(props) {
			const { open, onClose, initialFocus, dismissible = true } = props;
			const { title, children, footer, width, closable = true, className, cover, coverStyle, coverClassName, scrimClassName, "aria-label": ariaLabel, zIndex } = useFrozen(open, props);
			const t = useT();
			const ref = useRef(null);
			const titleId = useId();
			const coverId = useId();
			const layerTheme = useLayerTheme(props);
			const scrimRef = useRef(null);
			useModal(open, ref, dismissible ? onClose : null, initialFocus);
			const scrimStyle = useLayerZ(open, zIndex);
			const pres = usePresence(open, scrimRef);
			if (!pres.mounted) return null;
			const closeBtn = closable && onClose ? h(Button, { variant: "ghost", size: "sm", icon: h(Icons.Close), "aria-label": t("close"), className: cover ? "qu-dialog-close qu-dialog-close-float" : "qu-dialog-close", onClick: onClose }) : null;
			return portal(
				h(
					"div",
					Object.assign(layerTheme, {
						ref: scrimRef,
						"data-state": pres.state,
						inert: pres.state === "closed" ? "" : undefined,
						className: cx("qu-scrim qu-scope", scrimClassName),
						style: scrimStyle,
						onMouseDown: (e) => {
							if (e.target === e.currentTarget && onClose && dismissible) onClose();
						}
					}),
					h(
						"div",
						{
							ref,
							role: "dialog",
							"aria-modal": true,
							"aria-label": ariaLabel,
							"aria-labelledby": ariaLabel ? undefined : title ? titleId : cover ? coverId : undefined,
							tabIndex: -1,
							className: cx("qu-dialog", className),
							"data-cover": flag(cover),
							style: width ? { "--qu-dialog-w": typeof width === "number" ? width + "px" : width } : undefined
						},
						cover ? h("div", { id: coverId, className: cx("qu-dialog-cover", coverClassName), style: coverStyle }, cover) : null,
						cover && closeBtn,
						title || (closable && !cover)
							? h("div", { className: "qu-dialog-head" }, h("h2", { id: titleId, className: "qu-dialog-title" }, title), cover ? null : closeBtn)
							: null,
						children ? h("div", { className: "qu-dialog-body" }, children) : null,
						footer ? h("div", { className: "qu-dialog-foot" }, footer) : null
					)
				)
			);
		}
		/** 只算真正能用 Tab 走到的元素。 */
		function tabbables(root) {
			const all = root.querySelectorAll('button,[href],input,select,textarea,[tabindex],[contenteditable="true"]');
			return Array.from(all).filter((el) => !el.disabled && el.tabIndex >= 0 && !el.closest("[inert],[hidden]") && el.getClientRects().length > 0 && !(el.type === "hidden"));
		}
		function trapTab(e, root) {
			const els = tabbables(root);
			e.preventDefault();
			if (!els.length) return root.focus();
			const i = els.indexOf(document.activeElement);
			const next = i < 0 ? (e.shiftKey ? els[els.length - 1] : els[0]) : els[(i + (e.shiftKey ? -1 : 1) + els.length) % els.length];
			next.focus();
		}

		/**
		 * 确认框：后果说明只放在这里一处。onConfirm 可以返回 Promise，期间按钮转圈；Promise 失败时把错误显示在框里。
		 * gap-global：
		 *   busy       外部控制「进行中」（给了就以它为准，不再自己管）；进行中不能取消、Esc 和点遮罩都不关
		 *   busyText   进行中确认按钮上的文字，同时读屏播报（默认仍显示 confirmText）
		 *   error      框内的错误（节点或文字）；不给时显示 onConfirm 抛出的错误信息
		 *   confirmInput  要用户照着输入的文字（如库名），输对了才放行；confirmInputLabel 改说明
		 *   confirmDisabled  确认按钮先禁用（如先在框里选人，选了才可点）；children 里的控件要自己带 data-autofocus 才会先拿到焦点
		 *   className / scrimClassName / zIndex / palette / mode  透传给 Dialog
		 */
		function ConfirmDialog(props) {
			const t = useT();
			const { open, title, children, confirmText = t("confirm"), cancelText = t("cancel"), danger, onConfirm, onCancel, width = 380 } = props;
			const { busy: busyProp, busyText, error: errorProp, confirmInput, confirmInputLabel, confirmDisabled, className, scrimClassName, zIndex, palette, mode } = props;
			const [innerBusy, setBusy] = useState(false);
			const [innerError, setError] = useState(null);
			const [typed, setTyped] = useState("");
			const inputId = useId();
			const busy = busyProp !== undefined ? !!busyProp : innerBusy;
			useEffect(() => {
				if (!open) {
					setBusy(false);
					setError(null);
					setTyped("");
				}
			}, [open]);
			const needInput = confirmInput != null && confirmInput !== "";
			const matched = !needInput || typed.trim() === String(confirmInput).trim();
			const go = async () => {
				if (busy || !matched || confirmDisabled) return;
				setError(null);
				try {
					setBusy(true);
					await (onConfirm && onConfirm());
				} catch (e) {
					setError((e && e.message) || String(e));
				} finally {
					setBusy(false);
				}
			};
			const error = errorProp !== undefined && errorProp !== null && errorProp !== false ? errorProp : innerError;
			return h(
				Dialog,
				{
					open,
					title,
					width,
					className: cx("qu-confirm", className),
					scrimClassName,
					zIndex,
					palette,
					mode,
					onClose: busy ? undefined : onCancel,
					closable: false,
					footer: h(
						Fragment,
						null,
						h(Button, { onClick: onCancel, disabled: busy }, cancelText),
						h(
							Button,
							// confirmDisabled：确认先禁用（框里选好才可点）；这时焦点不放在它上面，落在框本身（Tab 进到框里的控件）
							{ variant: danger ? "danger" : "primary", loading: busy, disabled: !matched || !!confirmDisabled, onClick: go, "data-autofocus": needInput || confirmDisabled ? undefined : "" },
							busy && busyText ? busyText : confirmText
						),
						// 读屏：播报区一直在，进行中才填字（新出现的 live region 不一定会读）
						busyText ? h("span", { className: "qu-sr-only", role: "status" }, busy ? busyText : "") : null
					)
				},
				children,
				needInput
					? h(
							"div",
							{ className: "qu-confirm-input" },
							h("label", { htmlFor: inputId }, confirmInputLabel || t("typeToConfirm", { text: confirmInput })),
							h(Input, {
								id: inputId,
								value: typed,
								readOnly: busy,
								autoComplete: "off",
								spellCheck: false,
								"data-autofocus": "",
								onValueChange: setTyped,
								onKeyDown: (e) => {
									if (e.key === "Enter" && !composing(e)) {
										e.preventDefault();
										go();
									}
								}
							})
					  )
					: null,
				error ? h("div", { className: "qu-confirm-error", role: "alert" }, h(Icons.Error), h("span", null, error)) : null
			);
		}

		/* ------------------------------------------------------------ Tooltip */

		/**
		 * 悬停 / 聚焦提示。content、shortcut、delay（默认 400ms）。
		 * placement: top（默认）| bottom | left | right，放不下翻到对面。
		 * followCursor：跟着鼠标走（热力图格子这类小目标）。
		 * open + anchor：受控，anchor 是元素、ref 或带 getBoundingClientRect 的对象（虚拟锚点：一个 Tooltip 服务几百个格子）；这时可以不包 children。
		 * nativeTitle：不画浮层，只给子元素加原生 title（压在原生 WebView 上时，自绘浮层会让 WebView 截图闪一下）。
		 * 触屏不显示（长按 / 点按不弹提示）。子元素是开着的弹出菜单触发器（aria-haspopup + aria-expanded）时不显示，免得盖住菜单；
		 * 只有 aria-expanded（展开 / 收起开关）照常显示。
		 */
		/** 手机模式（bridge.tooltip === false）下不出文字提示，只画 children（名字在 aria-label 里，读屏照读）。 */
		function Tooltip(props) {
			const phone = usePhoneMode();
			if (phone && phone.tooltip === false) return props.children === undefined ? null : props.children;
			return h(DeskTooltip, props);
		}
		function DeskTooltip(props) {
			const { content, shortcut, children, delay = 400, placement = "top", followCursor, nativeTitle, anchor } = props;
			const controlled = props.open !== undefined;
			const [hover, setHover] = useState(false);
			const [pos, setPos] = useState(null);
			const [cursor, setCursor] = useState(null);
			const anchorRef = useRef(null);
			const tipRef = useRef(null);
			const timer = useRef(0);
			const lastTouch = useRef(0);
			const frame = useRef(0);
			const show = () => {
				if (Date.now() - lastTouch.current < 800 || hoverless()) return;
				clearTimeout(timer.current);
				timer.current = setTimeout(() => setHover(true), delay);
			};
			const hide = () => {
				clearTimeout(timer.current);
				setHover(false);
			};
			useEffect(
				() => () => {
					clearTimeout(timer.current);
					cancelAnimationFrame(frame.current);
				},
				[]
			);
			const child = children != null && children !== false ? React.Children.only(children) : null;
			const hp = child && child.props["aria-haspopup"];
			const expanded = !!child && child.props["aria-expanded"] === true && !!hp && hp !== "false";
			const open = (controlled ? !!props.open : hover) && !!content && !nativeTitle;
			const visible = open && !expanded;
			const resolveAnchor = () => {
				if (anchor) return anchor.getBoundingClientRect ? anchor : anchor.current || null;
				return anchorRef.current;
			};
			useLayoutEffect(() => {
				if (!visible || !tipRef.current) return;
				let r;
				if (followCursor && cursor) r = { left: cursor.x, right: cursor.x, top: cursor.y, bottom: cursor.y, width: 0, height: 0 };
				else {
					const a = resolveAnchor();
					if (!a) return;
					r = a.getBoundingClientRect();
				}
				const tb = tipRef.current;
				const next = placeBox(r, tb.offsetWidth, tb.offsetHeight, { side: placement, align: "center", gap: followCursor ? 12 : 6, box: viewportBox(6) });
				setPos((prev) => (prev && prev.top === next.top && prev.left === next.left && prev.side === next.side ? prev : { top: next.top, left: next.left, side: next.side }));
			});
			const themeFrom = { get current() { return resolveAnchor(); } };
			let tip = null;
			const pres = usePresence(visible, tipRef);
			if (!content) return children === undefined ? null : children;
			if (nativeTitle) {
				if (!child) return null;
				const text = typeof content === "string" || typeof content === "number" ? String(content) + (shortcut ? " (" + shortcut + ")" : "") : child.props.title;
				return React.cloneElement(child, { title: text });
			}
			if (pres.mounted)
				tip = portal(
					h(
						"div",
						{
							ref: tipRef,
							role: "tooltip",
							className: "qu-tip qu-scope",
							"data-state": pres.state,
							"data-side": pos ? pos.side : placement,
							"data-qu-palette": themeAttr("data-qu-palette", themeFrom),
							"data-qu-mode": themeAttr("data-qu-mode", themeFrom),
							style: pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999 }
						},
						content,
						shortcut ? h(Kbd, null, shortcut) : null
					)
				);
			if (!child) return tip;
			const call = (name, e) => child.props[name] && child.props[name](e);
			const handlers = {
				ref: (el) => {
					anchorRef.current = el;
					setRef(child.ref, el);
				},
				onPointerDown: (e) => {
					if (e.pointerType === "touch" || e.pointerType === "pen") {
						lastTouch.current = Date.now();
						hide();
					}
					call("onPointerDown", e);
				},
				onMouseDown: (e) => (hide(), call("onMouseDown", e))
			};
			if (!controlled) {
				handlers.onMouseEnter = (e) => {
					if (followCursor) setCursor({ x: e.clientX, y: e.clientY });
					show();
					call("onMouseEnter", e);
				};
				handlers.onMouseLeave = (e) => (hide(), call("onMouseLeave", e));
				handlers.onFocus = (e) => (show(), call("onFocus", e));
				handlers.onBlur = (e) => (hide(), call("onBlur", e));
			}
			if (followCursor)
				handlers.onMouseMove = (e) => {
					const x = e.clientX;
					const y = e.clientY;
					cancelAnimationFrame(frame.current);
					frame.current = requestAnimationFrame(() => setCursor({ x, y }));
					call("onMouseMove", e);
				};
			return h(Fragment, null, React.cloneElement(child, handlers), tip);
		}
		/** 设备没有悬停（纯触屏：两个条件都要，免得某些桌面环境误报 hover: none 时提示全没了）。 */
		function hoverless() {
			return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(hover: none) and (pointer: coarse)").matches;
		}

		/* ------------------------------------------------------------ Toast */

		const toastStore = { list: [], subs: new Set(), seq: 0, said: null };
		/**
		 * 读屏播报：宿主常驻两个看不见的播报区（礼貌 role=status、立即 role=alert），新 toast、改了文字 / 色调时
		 * 把这一句写进对应那个区，每句只播一次；看得见的那摞本身不是播报区（不嵌套、不重复播）。danger 走立即。
		 */
		function sayToast(item) {
			toastStore.said = { n: (toastStore.said ? toastStore.said.n : 0) + 1, message: item.message, alert: item.tone === "danger" };
		}
		function emitToasts() {
			toastStore.subs.forEach((f) => f(toastStore.list));
		}
		/**
		 * toast("已保存") / toast("删除失败", { tone: "danger" }) / toast("已移除", { action: { label: "撤销", onClick } })
		 *   actions：[{ label, onClick, keepOpen }] 多个操作（「查看」「撤销」）；点了默认收起这条（keepOpen 不收）
		 *   duration：毫秒，默认 2600；0 或 Infinity 常驻（带关闭按钮，closable: false 不要），用 dismissToast(id) / updateToast 收
		 *   anchor：元素（或 ref）——贴着它显示（默认在它上方居中，如输入框上方）；placement："top" | "bottom"（有 anchor 时相对它，没有时是整页顶部 / 底部，默认 bottom）
		 * 返回 id。updateToast(id, { message, tone, actions, duration … }) 改内容（「正在存…」→「已存到知识库」）。
		 */
		function toast(message, opts) {
			const o = opts || {};
			const id = ++toastStore.seq;
			const item = Object.assign(toastFields(o), { id, message });
			// 同一位置最多同时显示 3 条：只数还没离场的，多出来的最早那条改成离场
			const next = toastStore.list.concat([item]);
			const visible = next.filter((t) => !t.leaving && sameStack(t, item));
			const drop = new Set(visible.slice(0, Math.max(0, visible.length - 3)).map((t) => t.id));
			toastStore.list = next.map((t) => (drop.has(t.id) ? Object.assign({}, t, { leaving: true }) : t));
			sayToast(item);
			emitToasts();
			armToast(id, o.duration);
			return id;
		}
		function toastFields(o) {
			const out = {};
			if ("tone" in o || !("message" in o)) out.tone = o.tone || "neutral";
			if ("action" in o) out.action = o.action;
			if ("actions" in o) out.actions = o.actions;
			if ("anchor" in o) out.anchor = o.anchor;
			if ("placement" in o) out.placement = o.placement;
			if ("closable" in o) out.closable = o.closable;
			if ("duration" in o) out.persistent = o.duration === 0 || o.duration === Infinity;
			else if (!("message" in o)) out.persistent = false;
			return out;
		}
		const toastTimers = new Map();
		function armToast(id, duration) {
			clearTimeout(toastTimers.get(id));
			toastTimers.delete(id);
			if (duration === 0 || duration === Infinity) return;
			toastTimers.set(
				id,
				setTimeout(() => {
					toastTimers.delete(id);
					dismissToast(id);
				}, duration || 2600)
			);
		}
		/** 一摞的位置：有 anchor 时默认在它上方（top），整页默认底部（bottom）。 */
		function stackPlacement(t) {
			return t.placement === "top" || t.placement === "bottom" ? t.placement : t.anchor ? "top" : "bottom";
		}
		function sameStack(a, b) {
			return (a.anchor || null) === (b.anchor || null) && stackPlacement(a) === stackPlacement(b);
		}
		/** 改一条还在的 toast；给了 duration 就重新计时。 */
		function updateToast(id, patch) {
			const p = patch || {};
			let hit = false;
			toastStore.list = toastStore.list.map((t) => (t.id === id && !t.leaving ? ((hit = true), Object.assign({}, t, toastFields(Object.assign({ message: true }, p)), "message" in p ? { message: p.message } : null)) : t));
			if (!hit) return false;
			if ("message" in p || "tone" in p) sayToast(toastStore.list.find((t) => t.id === id));
			emitToasts();
			if ("duration" in p) armToast(id, p.duration);
			return true;
		}
		/** 先标记离场（播退场动画），ToastItem 播完后再从列表里删掉。 */
		function dismissToast(id) {
			let hit = false;
			clearTimeout(toastTimers.get(id));
			toastTimers.delete(id);
			toastStore.list = toastStore.list.map((t) => (t.id === id && !t.leaving ? ((hit = true), Object.assign({}, t, { leaving: true })) : t));
			if (hit) emitToasts();
		}
		function removeToast(id) {
			toastStore.list = toastStore.list.filter((t) => t.id !== id);
			emitToasts();
		}
		function ToastItem(props) {
			const t = useT();
			const { item } = props;
			const ref = useRef(null);
			const pres = usePresence(!item.leaving, ref);
			useEffect(() => {
				if (!pres.mounted) removeToast(item.id);
			}, [pres.mounted]); // eslint-disable-line
			if (!pres.mounted) return null;
			const I = TOAST_ICONS[item.tone];
			const actions = (item.actions || (item.action ? [item.action] : [])).filter(Boolean);
			const closable = item.closable != null ? item.closable : !!item.persistent;
			return h(
				"div",
				{ ref, className: "qu-toast", "data-tone": item.tone, "data-state": pres.state, inert: pres.state === "closed" ? "" : undefined },
				I ? h(I) : null,
				h("span", null, item.message),
				actions.map((a, i) =>
					h(
						"button",
						{
							key: i,
							type: "button",
							className: "qu-toast-action",
							disabled: a.disabled || undefined,
							onClick: () => {
								if (item.leaving) return;
								if (!a.keepOpen) dismissToast(item.id);
								if (a.onClick) a.onClick();
							}
						},
						a.label
					)
				),
				closable ? h("button", { type: "button", className: "qu-toast-close", "aria-label": t("close"), onClick: () => dismissToast(item.id) }, h(Icons.Close)) : null
			);
		}
		const TOAST_ICONS = { ok: Icons.Ok, danger: Icons.Error, warn: Icons.Warn, info: Icons.Info };
		/**
		 * 轻提示的宿主。toast 是全局的一份，所以整页只有一个宿主真正画（gap-global）：
		 * 最先挂上的那个画，其余的什么都不画；它卸了就轮到下一个。fallback 的宿主排在所有普通宿主后面
		 * （只在没有别的宿主时才画），给「不确定页面上有没有宿主」的插件兜底用。
		 */
		const toastHosts = [];
		function activeToastHost() {
			return toastHosts.find((x) => !x.fallback) || toastHosts[0] || null;
		}
		const anchorKeys = new WeakMap();
		let anchorSeq = 0;
		function anchorKey(a) {
			if (!a || typeof a !== "object") return String(a);
			if (!anchorKeys.has(a)) anchorKeys.set(a, ++anchorSeq);
			return anchorKeys.get(a);
		}
		/** 贴着元素的一摞 toast：跟着元素的位置走（滚动、窗口变化、元素变大小）。 */
		function AnchoredToasts(props) {
			const { anchor, placement, list, layerTheme } = props;
			const ref = useRef(null);
			const [pos, setPos] = useState(null);
			useLayoutEffect(() => {
				let frame = 0;
				const place = () => {
					const a = anchor && (anchor.getBoundingClientRect ? anchor : anchor.current);
					const box = ref.current;
					if (!a || !box || (a.isConnected === false)) return;
					const r = a.getBoundingClientRect();
					const vb = viewportBox();
					// 按自己的宽算左边、取整数像素，不用 translateX(-50%)：宽度是奇数或锚点在半像素上时，
					// 整摞落在半像素上，Mac 的 WebKit 把文字画糊（12-10 存到知识库的提示条）。
					const w = box.offsetWidth;
					const left = Math.round(Math.min(Math.max(vb.left, r.left + r.width / 2 - w / 2), Math.max(vb.left, vb.right - w)));
					const next = placement === "bottom" ? { top: Math.round(r.bottom + 8), left } : { bottom: Math.round(window.innerHeight - r.top + 8), left };
					setPos((prev) => (prev && prev.top === next.top && prev.bottom === next.bottom && prev.left === next.left ? prev : next));
				};
				const later = () => {
					cancelAnimationFrame(frame);
					frame = requestAnimationFrame(place);
				};
				place();
				window.addEventListener("resize", later);
				window.addEventListener("scroll", later, true);
				const a = anchor && (anchor.getBoundingClientRect ? anchor : anchor.current);
				const ro = typeof ResizeObserver === "function" && a && a.nodeType ? new ResizeObserver(later) : null;
				if (ro) ro.observe(a);
				// 提示条文字变了（「正在存…」→「已存到…」）宽度跟着变，要重新居中。
				if (ro && ref.current) ro.observe(ref.current);
				return () => {
					cancelAnimationFrame(frame);
					if (ro) ro.disconnect();
					window.removeEventListener("resize", later);
					window.removeEventListener("scroll", later, true);
				};
			}, [anchor, placement]);
			return h(
				"div",
				Object.assign({ ref, className: "qu-toasts qu-scope", "data-anchored": "", "data-placement": placement === "bottom" ? "bottom" : "top", style: pos || { top: -9999, left: -9999 } }, layerTheme),
				list.map((t) => h(ToastItem, { key: t.id, item: t }))
			);
		}
		/** 每个页面根部放一个 <ToastHost/>。 */
		function ToastHost(props) {
			const layerTheme = useLayerTheme(props);
			const [list, setList] = useState(toastStore.list);
			const [, bump] = useState(0);
			const me = useRef(null);
			// born：挂上时已经播过的最后一句的序号；宿主换手（新挂的宿主接班）时不把旧的那句再播一遍
			if (!me.current) me.current = { fallback: !!props.fallback, bump: () => bump((n) => n + 1), born: toastStore.said ? toastStore.said.n : 0 };
			me.current.fallback = !!props.fallback;
			useLayoutEffect(() => {
				const self = me.current;
				toastHosts.push(self);
				toastHosts.forEach((x) => x.bump());
				toastStore.subs.add(setList);
				setList(toastStore.list);
				return () => {
					toastStore.subs.delete(setList);
					const i = toastHosts.indexOf(self);
					if (i >= 0) toastHosts.splice(i, 1);
					toastHosts.forEach((x) => x.bump());
				};
			}, []);
			if (activeToastHost() !== me.current) return null;
			// 播报区常驻（先于内容存在，读屏才会播）；换一句就换一个 key 的节点，同一句再来也会再播一次
			const said = toastStore.said && toastStore.said.n > me.current.born ? toastStore.said : null;
			const sr = portal(
				h(
					"div",
					{ className: "qu-sr-only" },
					h("div", { role: "status" }, said && !said.alert ? h("span", { key: said.n }, said.message) : null),
					h("div", { role: "alert" }, said && said.alert ? h("span", { key: said.n }, said.message) : null)
				)
			);
			// 分摞：整页底部（默认）、整页顶部、每个 anchor 一摞
			const stacks = [];
			list.forEach((t) => {
				let s = stacks.find((x) => sameStack(x.list[0], t));
				if (!s) stacks.push((s = { list: [] }));
				s.list.push(t);
			});
			return h(
				Fragment,
				null,
				sr,
				stacks.map((st, i) => {
					const first = st.list[0];
					if (first.anchor)
						return h(Fragment, { key: "a" + anchorKey(first.anchor) + stackPlacement(first) }, portal(h(AnchoredToasts, { anchor: first.anchor, placement: stackPlacement(first), list: st.list, layerTheme })));
					return h(
						Fragment,
						{ key: first.placement === "top" ? "top" : "bottom" },
						portal(
							h(
								"div",
								Object.assign({ className: "qu-toasts qu-scope", "data-placement": first.placement === "top" ? "top" : undefined }, layerTheme),
								st.list.map((t) => h(ToastItem, { key: t.id, item: t }))
							)
						)
					);
				})
			);
		}

		/* ------------------------------------------------------------ Coachmark（gap-menu） */

		/**
		 * 带箭头的常驻提示气泡，指着某个元素（「点这里重新打开」）。点气泡任意处（或 ×、Esc）收起，收起时调 onDismiss。
		 *   open（默认 true）、anchor（元素或 ref）、placement: bottom（默认）| top | left | right（放不下翻到对面）
		 *   title、children（说明）、dismissLabel（× 的读屏文案，默认「知道了」）
		 * 不抢焦点、不挡点击别处；位置跟着锚点走。
		 */
		function Coachmark(props) {
			const t = useT();
			const { anchor, placement = "bottom", title, children, onDismiss, dismissLabel, className } = props;
			const open = props.open !== false;
			const ref = useRef(null);
			const [pos, setPos] = useState(null);
			const pres = usePresence(open, ref);
			const resolve = () => (anchor ? (anchor.getBoundingClientRect ? anchor : anchor.current) : null);
			useLayoutEffect(() => {
				if (!open) return undefined;
				let frame = 0;
				const place = () => {
					const a = resolve();
					const el = ref.current;
					if (!a || !el) return;
					const r = a.getBoundingClientRect();
					// 锚点在模态层（Dialog / Drawer / ActionSheet 的遮罩）里：浮到那一层上面；否则用 --qu-z-coach（在模态遮罩下面）
					const host = a.closest && a.closest(".qu-scrim");
					const hz = host ? parseInt(getComputedStyle(host).zIndex, 10) : NaN;
					el.style.zIndex = isFinite(hz) ? String(hz + 5) : "";
					const next = placeBox(r, el.offsetWidth, el.offsetHeight, { side: placement, align: "center", gap: 10 });
					// 箭头对准锚点中心（在气泡里的偏移，夹在圆角以内）
					const vertical = next.side === "top" || next.side === "bottom";
					const arrow = vertical
						? Math.min(Math.max(14, r.left + r.width / 2 - next.left), el.offsetWidth - 14)
						: Math.min(Math.max(12, r.top + r.height / 2 - next.top), el.offsetHeight - 12);
					setPos((prev) => (prev && prev.top === next.top && prev.left === next.left && prev.side === next.side && prev.arrow === arrow ? prev : { top: next.top, left: next.left, side: next.side, arrow }));
				};
				const later = () => {
					cancelAnimationFrame(frame);
					frame = requestAnimationFrame(place);
				};
				place();
				window.addEventListener("resize", later);
				window.addEventListener("scroll", later, true);
				const a = resolve();
				const ro = typeof ResizeObserver === "function" ? new ResizeObserver(later) : null;
				if (ro && a && a.nodeType) ro.observe(a);
				if (ro && ref.current) ro.observe(ref.current);
				return () => {
					cancelAnimationFrame(frame);
					if (ro) ro.disconnect();
					window.removeEventListener("resize", later);
					window.removeEventListener("scroll", later, true);
				};
			}, [open, anchor, placement]); // eslint-disable-line
			useEffect(() => {
				if (!open || !onDismiss) return undefined;
				const onKey = (e) => {
					if (e.key === "Escape" && ref.current && ref.current.contains(document.activeElement)) onDismiss();
				};
				document.addEventListener("keydown", onKey);
				return () => document.removeEventListener("keydown", onKey);
			}, [open]); // eslint-disable-line
			if (!pres.mounted) return null;
			const themeFrom = { get current() { return resolve(); } };
			const side = pos ? pos.side : placement;
			const vertical = side === "top" || side === "bottom";
			return portal(
				h(
					"div",
					{
						ref,
						role: "status",
						className: cx("qu-coach qu-scope", className),
						"data-state": pres.state,
						"data-side": side,
						inert: pres.state === "closed" ? "" : undefined,
						"data-qu-palette": themeAttr("data-qu-palette", themeFrom),
						"data-qu-mode": themeAttr("data-qu-mode", themeFrom),
						style: pos ? { top: pos.top, left: pos.left } : { top: -9999, left: -9999 },
						onClick: () => onDismiss && onDismiss()
					},
					h("span", { className: "qu-coach-arrow", "aria-hidden": true, style: pos ? (vertical ? { left: pos.arrow } : { top: pos.arrow }) : undefined }),
					h("div", { className: "qu-coach-body" }, title ? h("div", { className: "qu-coach-title" }, title) : null, children ? h("div", { className: "qu-coach-text" }, children) : null),
					onDismiss
						? h(
								"button",
								{
									type: "button",
									className: "qu-coach-close",
									"aria-label": dismissLabel || t("gotIt"),
									onClick: (e) => {
										e.stopPropagation();
										onDismiss();
									}
								},
								h(Icons.Close)
						  )
						: null
				)
			);
		}

		/* ------------------------------------------------------------ Progress / Skeleton */

		function Progress(props) {
			const { value, max = 100, size = "md", tone, className, style, "aria-label": ariaLabel } = props;
			const indeterminate = value == null;
			const pct = indeterminate ? 0 : Math.max(0, Math.min(100, (value / max) * 100));
			return h(
				"div",
				{
					className: cx("qu-progress", className),
					style,
					role: "progressbar",
					"aria-label": ariaLabel,
					"aria-valuemin": 0,
					"aria-valuemax": max,
					"aria-valuenow": indeterminate ? undefined : value,
					"data-size": size,
					"data-tone": tone,
					"data-indeterminate": flag(indeterminate)
				},
				h("div", { className: "qu-progress-bar", style: indeterminate ? undefined : { width: pct + "%" } })
			);
		}

		function Skeleton(props) {
			const { width = "100%", height = 12, radius, className, style } = props;
			return h("span", { className: cx("qu-skeleton", className), "aria-hidden": true, style: Object.assign({ width, height, borderRadius: radius }, style) });
		}

		function ShimmerText(props) {
			return h("span", { className: cx("qu-shimmer-text", props.className) }, props.children);
		}

		/* ------------------------------------------------------------ Slider */

		function Slider(props) {
			const { value, defaultValue = 0, onChange, min = 0, max = 100, step = 1, className, style, ...rest } = props;
			const [v, setV] = useControllable(value, defaultValue, onChange);
			const pct = ((v - min) / (max - min)) * 100;
			return h(
				"input",
				Object.assign({}, rest, {
					type: "range",
					min,
					max,
					step,
					value: v,
					className: cx("qu-slider", className),
					style: Object.assign({ "--qu-slider-pct": pct + "%" }, style),
					onChange: (e) => setV(Number(e.target.value))
				})
			);
		}

		/* ------------------------------------------------------------ Avatar / Kbd / Divider */

		function Avatar(props) {
			const { name = "", src, size = 28, square, color, className, style } = props;
			const initials = name.trim().slice(0, /^[一-鿿]/.test(name.trim()) ? 1 : 2).toUpperCase();
			return h(
				"span",
				{
					className: cx("qu-avatar", className),
					title: name || undefined,
					"data-square": flag(square),
					style: Object.assign({ "--qu-avatar": size + "px" }, color ? { background: color, color: "#fff" } : null, style)
				},
				src ? h("img", { src, alt: name }) : initials || h(Icons.User)
			);
		}
		/**
		 * 预设头像单选格（新建助手选头像）。options: [{ value, label, src, avatar, name, color, disabled }]
		 * 每格显示 avatar（任意元素，如动态头像）→ src 图片 → 按 name / label 生成的 Avatar。
		 * value / defaultValue / onChange；size：格子边长（默认 48）；rows：最多显示几行，多了滚动；
		 * actions: [{ key, label, icon, onClick }] 排在最后的操作格（如「随机生成」），不是单选项。
		 * 键盘：方向键在网格里移动并选中，Home / End。
		 */
		function AvatarPicker(props) {
			const { options, value, defaultValue, onChange, size = 48, rows, actions, disabled, className, style, "aria-label": ariaLabel } = props;
			const [current, setCurrent] = useControllable(value, defaultValue, onChange);
			const refs = useRef([]);
			const off = (o) => !!(disabled || o.disabled);
			const ok = (j) => options[j] && !off(options[j]);
			const index = options.findIndex((o) => o.value === current);
			const stop = index >= 0 && ok(index) ? index : options.findIndex((o) => !off(o));
			const gap = 6;
			const boxStyle = Object.assign({ "--qu-avpick": size + "px" }, rows ? { maxHeight: rows * size + (rows - 1) * gap + 10 } : null, style);
			return h(
				"div",
				{ role: "radiogroup", "aria-label": ariaLabel, "aria-disabled": disabled || undefined, className: cx("qu-avpick", className), style: boxStyle },
				options.map((o, i) =>
					h(
						"button",
						{
							key: String(o.value),
							ref: (el) => (refs.current[i] = el),
							type: "button",
							role: "radio",
							className: "qu-avpick-cell",
							"aria-checked": o.value === current,
							"aria-label": o.label || o.name || String(o.value),
							title: o.label || o.name || undefined,
							tabIndex: i === stop ? 0 : -1,
							disabled: off(o) || undefined,
							onClick: () => setCurrent(o.value),
							onKeyDown: (e) => {
								const j = gridStep(refs.current.slice(0, options.length), i, e.key, ok);
								if (j < 0) return;
								e.preventDefault();
								setCurrent(options[j].value);
								if (refs.current[j]) refs.current[j].focus();
							}
						},
						o.avatar || (o.src ? h("img", { src: o.src, alt: "", draggable: false }) : h(Avatar, { name: o.name || o.label || "", size, square: true, color: o.color }))
					)
				),
				(actions || []).map((a, i) =>
					h(
						"button",
						{ key: a.key || "a" + i, type: "button", className: "qu-avpick-cell", "data-action": "", "aria-label": a.label, title: a.label, disabled: disabled || a.disabled || undefined, onClick: a.onClick },
						a.icon || h(Icons.Plus)
					)
				)
			);
		}

		function AvatarStack(props) {
			return h("span", { className: "qu-avatar-stack" }, props.children);
		}

		/* ------------------------------------------------------------ Feature（卖点） */

		/**
		 * 一条卖点：图标小块 + 标题 + 说明（官网、引导页、功能介绍）。
		 * icon：图标元素；title；children 是说明；layout: "row"（默认，图标在左）| "stack"（图标在上）；
		 * accent：图标块颜色（CSS 颜色或 violet / indigo / blue / teal / green / amber / orange / pink / magenta），默认主题色。
		 */
		function accentColor(a) {
			if (!a) return undefined;
			return HERO_ACCENTS.indexOf(a) >= 0 ? "var(--qu-accent-" + a + ")" : a;
		}
		function Feature(props) {
			const { icon: ic, title, children, layout = "row", accent, className, style, ...rest } = props;
			const color = accentColor(accent);
			return h(
				"div",
				Object.assign({}, rest, { className: cx("qu-feature", className), "data-layout": layout, style: color ? Object.assign({ "--qu-feature-accent": color }, style) : style }),
				ic ? h("span", { className: "qu-feature-icon", "aria-hidden": true }, ic) : null,
				h("div", { className: "qu-feature-body" }, title ? h("div", { className: "qu-feature-title" }, title) : null, children ? h("div", { className: "qu-feature-desc" }, children) : null)
			);
		}

		/** 一组卖点。columns: 1–4（窄屏自动减列：≤900px 最多 2 列，≤600px 1 列）；gap 用组件自带。 */
		function FeatureGrid(props) {
			const { columns = 3, children, className, style, ...rest } = props;
			const n = Math.max(1, Math.min(4, Math.round(columns) || 3));
			return h("div", Object.assign({}, rest, { className: cx("qu-feature-grid", className), "data-cols": n, style }), children);
		}

		function Kbd(props) {
			return h("kbd", { className: cx("qu-kbd", props.className) }, props.children);
		}

		function Divider(props) {
			return props.label
				? h("div", { className: cx("qu-divider", props.className), role: "separator", "data-label": "", style: props.style }, props.label)
				: h("hr", { className: cx("qu-divider", props.className), style: props.style });
		}

		/* ------------------------------------------------------------ List */

		/** 列表容器。role 默认 list（可改 listbox 等）；aria-label / aria-* / id / data-* 和事件透传。 */
		function List(props) {
			const { className, role, style, children, ...rest } = props;
			return h("div", Object.assign({}, rest, { className: cx("qu-list", className), role: role || "list", style }), children);
		}

		/** 能带 aria-selected 的 role；其他 role（button、link、menuitem…）不写 aria-selected。 */
		const SELECTABLE_ROLES = { option: 1, tab: 1, row: 1, gridcell: 1, treeitem: 1 };

		/**
		 * 侧栏 / 列表行。actions 悬停时出现，同时隐藏 meta；没悬停时视觉上藏起来但仍在 Tab 顺序里，键盘聚焦到行或操作时显出（触屏上常显）。
		 * role：默认可点时 option、否则 listitem；可改成 button / link / menuitem / row 等。
		 * disabled：变灰、不响应点击、不能聚焦（aria-disabled）。
		 * wrap：标题和说明折行显示全，不省略。metaPlacement: "end"（默认，右侧）| "below"（说明下面一行，悬停不让位给 actions）。
		 * align：wrap / below 的多行行里，图标、右侧 meta 和 actions 默认贴顶（"start"）；"center" 垂直居中（右侧 › 箭头）。
		 * hit：和 onClick 一起用——整行鼠标可点，但行本身不加 role / tabindex：标题做成按钮（::after 盖住整行），
		 *   键盘只 Tab 到这个按钮，actions 里的按钮浮在上层各自可点，不会按钮套按钮；按钮的 aria-describedby 指向 desc。
		 *   selected 时按钮带 aria-current。行 role 默认 listitem。
		 * htmlTitle：原生悬停提示（title 属性；title prop 是行的标题文字）。其他没列出的 props（data-*、aria-*、id、事件）透传到行上。
		 */
		function ListItem(props) {
			const { icon: ic, title, desc, meta, actions, selected, onClick, className, style, role, disabled, wrap, metaPlacement = "end", align, hit, htmlTitle, onKeyDown, ...rest } = props;
			const descId = useId();
			const viaHit = !!(hit && onClick);
			const clickable = !!onClick && !viaHit;
			const r = role || (clickable ? "option" : "listitem");
			const below = metaPlacement === "below";
			const metaEl = meta != null ? h(below ? "div" : "span", { className: "qu-item-meta" }, meta) : null;
			const titleEl = viaHit
				? h(
						"button",
						{
							type: "button",
							className: "qu-item-hit",
							onClick,
							disabled: disabled || undefined,
							"aria-current": selected ? "true" : undefined,
							"aria-describedby": desc ? descId : undefined
						},
						title
				  )
				: title;
			return h(
				"div",
				Object.assign({}, rest, {
					className: cx("qu-item", className),
					style,
					title: htmlTitle,
					role: r,
					"aria-selected": SELECTABLE_ROLES[r] && (clickable || selected !== undefined) ? !!selected : rest["aria-selected"],
					"aria-disabled": disabled ? true : rest["aria-disabled"],
					"data-clickable": flag(clickable && !disabled),
					"data-selected": flag(selected),
					"data-disabled": flag(disabled),
					"data-wrap": flag(wrap),
					"data-meta": below ? "below" : undefined,
					"data-align": align === "center" ? "center" : undefined,
					"data-hit": flag(viaHit),
					tabIndex: clickable && !disabled ? 0 : rest.tabIndex,
					onClick: disabled || viaHit ? undefined : onClick,
					onKeyDown: (e) => {
						if (onKeyDown) onKeyDown(e);
						if (!clickable || disabled || e.defaultPrevented) return;
						if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
							e.preventDefault();
							onClick(e);
						}
					}
				}),
				ic ? h("span", { className: "qu-item-icon" }, ic) : null,
				h("div", { className: "qu-item-text" }, h("div", { className: "qu-item-title" }, titleEl), desc ? h("div", { className: "qu-item-desc", id: viaHit ? descId : undefined }, desc) : null, below ? metaEl : null),
				below ? null : metaEl,
				actions ? h("div", { className: "qu-item-actions", onClick: (e) => e.stopPropagation() }, actions) : null
			);
		}

		/* ------------------------------------------------------------ NavRow / NavSection（gap-layout） */

		/**
		 * 侧栏导航行（会话、助手、群聊）：头像 + 标题（可跟标签）+ 第二行说明 + 右上时间 / 未读 + 悬停菜单。
		 * 主体是一个按钮（aria-current="page" 表示正在看），菜单按钮在它旁边，不嵌套；菜单悬停或键盘聚焦到行时出现，盖住时间。
		 * avatar；title；tags（标题后面的小标签）；desc（第二行，单行省略）；status: "busy" | "waiting" | "error" | "offline"（第二行前面的状态点，busy 会呼吸，offline 灰点）；
		 * time；unread（数字，>0 时显示角标）；menu（Dropdown 的 items）或 actions（自定义元素）；menuLabel（菜单按钮读屏名，默认「更多」）；
		 * active；onClick；href（给了就是链接）；size: "md"（48 高，默认）| "lg"（56）；disabled。其他 props（data-*、aria-*、事件）透传到外层。
		 */
		function NavRow(props) {
			const { avatar, title, tags, desc, status, time, unread, menu, actions, menuLabel, active, onClick, href, size = "md", disabled, className, style, ...rest } = props;
			const t = useT();
			const hasUnread = typeof unread === "number" ? unread > 0 : !!unread;
			const side =
				menu && menu.length
					? h(Dropdown, { placement: "end", items: menu, trigger: h(IconButton, { className: "qu-nav-row-more", size: "sm", label: menuLabel || t("more"), tooltip: false, icon: h(Icons.More), disabled }) })
					: actions || null;
			const main = h(
				href ? "a" : "button",
				{
					className: "qu-nav-row-main",
					type: href ? undefined : "button",
					href: href && !disabled ? href : undefined,
					"aria-current": active ? "page" : undefined,
					"aria-disabled": href && disabled ? true : undefined,
					disabled: !href && disabled ? true : undefined,
					onClick: disabled ? undefined : onClick
				},
				avatar ? h("span", { className: "qu-nav-row-avatar" }, avatar) : null,
				h(
					"span",
					{ className: "qu-nav-row-copy" },
					h("span", { className: "qu-nav-row-title" }, h("span", { className: "qu-nav-row-name" }, title), tags || null),
					desc != null || status
						? h("span", { className: "qu-nav-row-desc" }, status ? h("span", { className: "qu-nav-row-dot", "data-status": status, "aria-hidden": true }) : null, desc != null ? h("span", { className: "qu-nav-row-desc-text" }, desc) : null)
						: null
				),
				time != null || hasUnread
					? h("span", { className: "qu-nav-row-meta" }, time != null ? h("span", { className: "qu-nav-row-time" }, time) : null, hasUnread ? h(Badge, { count: typeof unread === "number" ? unread : undefined, dot: typeof unread !== "number", tone: "primary" }) : null)
					: null
			);
			return h(
				"div",
				Object.assign({}, rest, {
					className: cx("qu-nav-row", className),
					style,
					"data-size": size,
					"data-active": flag(active),
					"data-disabled": flag(disabled),
					"data-has-side": flag(side)
				}),
				main,
				side ? h("span", { className: "qu-nav-row-side" }, side) : null
			);
		}

		/**
		 * 侧栏里可收起的一段（「助手」「群聊」）：标题行是折叠按钮（箭头 + 标题 + 收起时的数量），右边可放 action（如「新建」小按钮）。
		 * title；count（收起时标题旁显示）；open / defaultOpen（默认 true）/ onOpenChange；action；
		 * children：行；也可以是 (open) => 行，收起时只返回要留下的（正在看的、有未读的）。
		 */
		function NavSection(props) {
			const { title, count, open, defaultOpen = true, onOpenChange, action, children, className, style } = props;
			const [isOpen, setOpen] = useControllable(open, defaultOpen, onOpenChange);
			const id = useId();
			const body = typeof children === "function" ? children(!!isOpen) : isOpen ? children : null;
			return h(
				"div",
				{ className: cx("qu-nav-section", className), style, "data-open": flag(isOpen) },
				h(
					"div",
					{ className: "qu-nav-section-head" },
					h(
						"button",
						{ type: "button", className: "qu-nav-section-toggle", "aria-expanded": !!isOpen, "aria-controls": id, onClick: () => setOpen(!isOpen) },
						h(Icons.ChevronRight, { className: "qu-nav-section-chev" }),
						h("span", { className: "qu-nav-section-title" }, title),
						!isOpen && count != null && count !== 0 ? h("span", { className: "qu-nav-section-count" }, count) : null
					),
					action ? h("span", { className: "qu-nav-section-action" }, action) : null
				),
				h("div", { id, className: "qu-nav-section-body", role: "group", "aria-label": typeof title === "string" ? title : undefined }, body)
			);
		}

		/* ------------------------------------------------------------ Empty */

		/**
		 * 空状态。bordered: true | "solid" | "dashed"（虚线框，列表 / 页面里的空区域）。
		 * maxWidth：说明文字的最大宽（数字是 px，默认 320）。
		 */
		function Empty(props) {
			const { icon: ic, title, children, action, className, bordered, maxWidth, style } = props;
			const mw = maxWidth == null ? undefined : typeof maxWidth === "number" ? maxWidth + "px" : maxWidth;
			return h(
				"div",
				{
					className: cx("qu-empty", className),
					"data-bordered": bordered ? (bordered === "dashed" ? "dashed" : "solid") : undefined,
					style: mw ? Object.assign({ "--qu-empty-text-max": mw }, style) : style
				},
				h("div", { className: "qu-empty-icon" }, ic || h(Icons.Folder)),
				title ? h("div", { className: "qu-empty-title" }, title) : null,
				children ? h("div", { className: "qu-empty-text" }, children) : null,
				action ? h("div", { className: "qu-empty-action" }, action) : null
			);
		}

		/* ------------------------------------------------------------ Link */

		/** 文字链接。tone: primary（默认）| muted；external 时新窗口打开并带箭头。 */
		const Link = React.forwardRef(function Link(props, ref) {
			const { tone = "primary", external, children, className, href, onClick, ...rest } = props;
			const isButton = !href;
			return h(
				isButton ? "button" : "a",
				Object.assign({}, rest, {
					ref,
					href,
					onClick,
					type: isButton ? "button" : undefined,
					target: external ? "_blank" : rest.target,
					rel: external ? "noopener noreferrer" : rest.rel,
					className: cx("qu-link", className),
					"data-tone": tone
				}),
				children,
				external ? h(Icons.External, { className: "qu-link-ext" }) : null
			);
		});

		/* ------------------------------------------------------------ Banner */

		/** 通栏横条（贴在页面或面板顶部）。tone: info | ok | warn | danger | neutral */
		function Banner(props) {
			const { tone = "info", icon: ic, children, action, onClose, className, style } = props;
			const t = useT();
			const I = NOTICE_ICONS[tone] || Icons.Info;
			return h(
				"div",
				{ className: cx("qu-banner", className), style, "data-tone": tone, role: tone === "danger" ? "alert" : "status" },
				ic === null ? null : h("span", { className: "qu-banner-icon" }, ic || h(I)),
				h("div", { className: "qu-banner-text" }, children),
				action ? h("div", { className: "qu-banner-action" }, action) : null,
				onClose ? h(Button, { variant: "ghost", size: "sm", icon: h(Icons.Close), "aria-label": t("close"), className: "qu-banner-close", onClick: onClose }) : null
			);
		}

		/* ------------------------------------------------------------ Copy / Code */

		/**
		 * 复制文字，返回是否成功。依次试：navigator.clipboard → execCommand("copy") →
		 * Qiao 外壳的原生剪贴板（gap-global：WebView 里前两条都可能失败，外壳认 `qiao:copy:<文本>` 消息，
		 * WKWebView 走 webkit.messageHandlers.external，WebView2 走 chrome.webview）。
		 * opts.select：全部失败时把这个元素里的文字选中（输入框就全选），让用户自己按 ⌘C。
		 */
		async function copyText(text, opts) {
			const str = String(text);
			try {
				if (navigator.clipboard && window.isSecureContext !== false) {
					await navigator.clipboard.writeText(str);
					return true;
				}
			} catch (e) {
				/* 落到下面的兜底 */
			}
			try {
				const prev = document.activeElement;
				const ta = document.createElement("textarea");
				ta.value = str;
				ta.setAttribute("readonly", "");
				ta.style.cssText = "position:fixed;top:-1000px;opacity:0";
				document.body.appendChild(ta);
				ta.select();
				const ok = document.execCommand("copy");
				document.body.removeChild(ta);
				if (prev && prev !== document.body && prev.focus && document.contains(prev)) prev.focus({ preventScroll: true });
				if (ok) return true;
			} catch (e) {
				/* 继续 */
			}
			if (postShellCopy(str)) return true;
			if (opts && opts.select) selectText(opts.select);
			return false;
		}
		/** 交给 Qiao 外壳写系统剪贴板；没有外壳通道（普通浏览器）返回 false。 */
		function postShellCopy(str) {
			// 只有 Qiao 窗口自己的页面能发原生消息（qiao app.go frameGate）：在 iframe 里（工作台包的页面等）发了也会被丢掉，
			// 不能当成已复制（不然按钮显示「已复制」其实没复制）。
			try {
				if (window.top !== window.self) return false;
			} catch (e) {
				return false;
			}
			const msg = "qiao:copy:" + str;
			try {
				if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
					window.chrome.webview.postMessage(msg);
					return true;
				}
			} catch (e) {
				/* 继续 */
			}
			try {
				const wk = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.external;
				if (wk && typeof wk.postMessage === "function") {
					wk.postMessage(msg);
					return true;
				}
			} catch (e) {
				/* 没有外壳 */
			}
			return false;
		}
		/** 选中一个元素里的文字（输入框 / 文本框全选并聚焦），给「复制不了，请手动复制」用。 */
		function selectText(el) {
			if (!el || typeof document === "undefined") return;
			try {
				if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
					el.focus({ preventScroll: true });
					el.select();
					return;
				}
				const range = document.createRange();
				range.selectNodeContents(el);
				const sel = window.getSelection();
				sel.removeAllRanges();
				sel.addRange(range);
			} catch (e) {
				/* 选不了就算了 */
			}
		}
		function copyKeyHint() {
			const nav = typeof navigator !== "undefined" ? navigator : {};
			if (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches) return "touch";
			return /Mac|iPhone|iPad/.test(nav.platform || nav.userAgent || "") ? "⌘C" : "Ctrl+C";
		}

		/**
		 * 复制按钮：点了以后图标变对勾 1.5 秒。text 可以是函数（点击时再取）。label 给了就显示文字。
		 * gap-global：所有复制方式都失败时，按钮旁弹出一个小框，文字已全选，让用户自己复制（manualCopy={false} 关掉，只提示失败）。
		 */
		function CopyButton(props) {
			const { text, label, size = "sm", variant = "ghost", onCopied, className, manualCopy = true } = props;
			const t = useT();
			const [state, setState] = useState("idle");
			const [manual, setManual] = useState(null);
			const timer = useRef(0);
			const btnRef = useRef(null);
			const inputRef = useRef(null);
			useEffect(() => () => clearTimeout(timer.current), []);
			useEffect(() => {
				if (!manual) return undefined;
				const id = setTimeout(() => selectText(inputRef.current), 0);
				return () => clearTimeout(id);
			}, [manual]);
			const go = async (e) => {
				e.stopPropagation();
				const str = typeof text === "function" ? text() : String(text);
				const ok = await copyText(str);
				setState(ok ? "done" : "fail");
				if (ok && onCopied) onCopied();
				if (!ok && manualCopy) setManual(str);
				clearTimeout(timer.current);
				timer.current = setTimeout(() => setState("idle"), 1500);
			};
			const tip = state === "done" ? t("copied") : state === "fail" ? t("copyFailed") : t("copy");
			const ic = h(state === "done" ? Icons.Check : Icons.Copy, { className: state === "done" ? "qu-copy-ok" : undefined });
			const btn = label
				? h(Button, { ref: btnRef, size, variant, icon: ic, onClick: go, className }, state === "done" ? t("copied") : label)
				: h(Tooltip, { content: tip, delay: state === "idle" ? 400 : 0 }, h(Button, { ref: btnRef, size, variant, icon: ic, "aria-label": tip, onClick: go, className }));
			if (!manualCopy) return btn;
			const key = copyKeyHint();
			return h(
				Fragment,
				null,
				btn,
				h(
					Popover,
					{ open: manual != null, anchorRef: btnRef, onClose: () => setManual(null), role: "dialog", "aria-label": t("copyManual"), placement: "end", className: "qu-copy-manual" },
					h("div", { className: "qu-copy-manual-hint" }, key === "touch" ? t("copyManualTouch") : t("copyManualKey", { key })),
					h("input", {
						ref: inputRef,
						className: "qu-copy-manual-input",
						readOnly: true,
						value: manual || "",
						"aria-label": t("copyManual"),
						onFocus: (e) => e.target.select(),
						onKeyDown: (e) => {
							if (e.key === "Escape") setManual(null);
						}
					})
				)
			);
		}

		/** 行内代码。 */
		function Code(props) {
			return h("code", { className: cx("qu-code", props.className) }, props.children);
		}

		/** 统一 diff 的一行 → "add" | "del" | "hunk" | "meta" | "ctx"（CodeBlock diff 着色用）。 */
		function diffKind(line) {
			const s = String(line);
			if (/^(\+\+\+|---)( |$)/.test(s) || /^(diff |index |new file|deleted file|similarity |rename )/.test(s)) return "meta";
			if (s.startsWith("@@")) return "hunk";
			if (s.startsWith("+")) return "add";
			if (s.startsWith("-")) return "del";
			return "ctx";
		}
		/**
		 * 代码 / 命令 / 密钥块，右上角带复制。maxHeight 超出后滚动；wrap 自动换行。
		 * diff：code 是统一 diff，按行着色（+ 绿、- 红、@@ 淡）；复制的仍是原文。
		 * renderCopy({ code })：换掉复制按钮（移动端换成手机尺寸的按钮）；不给就是 CopyButton。
		 */
		function CodeBlock(props) {
			const { code, language, title, copyable = true, wrap, maxHeight, diff, renderCopy, className, style } = props;
			const copy = () => (renderCopy ? renderCopy({ code }) : h(CopyButton, { text: code }));
			const str = code == null ? "" : String(code);
			const body = diff
				? str.split("\n").map((ln, i) => h("span", { key: i, className: "qu-diff-line", "data-kind": diffKind(ln) }, ln === "" ? " " : ln))
				: code;
			return h(
				"div",
				{ className: cx("qu-codeblock", className), style },
				title || language ? h("div", { className: "qu-codeblock-head" }, h("span", null, title || language), copyable ? copy() : null) : null,
				h(
					"pre",
					{ className: "qu-codeblock-pre", "data-wrap": flag(wrap), "data-diff": flag(diff), style: maxHeight ? { maxHeight } : undefined },
					h("code", null, body)
				),
				copyable && !(title || language) ? h("div", { className: "qu-codeblock-float" }, copy()) : null
			);
		}

		/* ------------------------------------------------------------ Collapse */

		/** 单个折叠块。title 可点；受控用 open + onOpenChange。flush：正文不缩进（和标题行左边对齐）。 */
		function Disclosure(props) {
			const { title, extra, children, open, defaultOpen = false, onOpenChange, disabled, bordered, flush, className } = props;
			const [isOpen, setOpen] = useControllable(open, defaultOpen, onOpenChange);
			const id = useId();
			return h(
				"div",
				{ className: cx("qu-collapse-item", className), "data-open": flag(isOpen), "data-bordered": flag(bordered), "data-flush": flag(flush) },
				h(
					"button",
					{ type: "button", className: "qu-collapse-head", "aria-expanded": !!isOpen, "aria-controls": id, disabled, onClick: () => setOpen(!isOpen) },
					h(Icons.ChevronRight, { className: "qu-collapse-chev" }),
					h("span", { className: "qu-collapse-title" }, title),
					extra ? h("span", { className: "qu-collapse-extra", onClick: (e) => e.stopPropagation() }, extra) : null
				),
				h("div", { id, className: "qu-collapse-panel", role: "region", "aria-hidden": !isOpen, inert: isOpen ? undefined : "" }, h("div", { className: "qu-collapse-inner" }, children))
			);
		}

		/** 一组折叠块。items: [{ key, title, extra, content, disabled }]；accordion 时一次只开一个。value 是打开的 key 数组。 */
		function Collapse(props) {
			const { items, value, defaultValue = [], onChange, accordion, bordered = true, flush, className } = props;
			const [openKeys, setOpenKeys] = useControllable(value, defaultValue, onChange);
			const keys = openKeys || [];
			return h(
				"div",
				{ className: cx("qu-collapse", className), "data-bordered": flag(bordered) },
				items.map((it) =>
					h(
						Disclosure,
						{
							key: it.key,
							title: it.title,
							extra: it.extra,
							disabled: it.disabled,
							flush,
							open: keys.includes(it.key),
							onOpenChange: (o) => setOpenKeys(o ? (accordion ? [it.key] : keys.concat(it.key)) : keys.filter((k) => k !== it.key))
						},
						it.content
					)
				)
			);
		}

		/* ------------------------------------------------------------ Steps */

		/**
		 * 步骤条。items: [{ title, desc, status? }]；current 是进行中的下标。
		 * status 默认按 current 推：之前 done、当前 current、之后 wait；也可以单独写 error。
		 * direction: horizontal（默认）| vertical
		 */
		function Steps(props) {
			const { items, current = 0, direction = "horizontal", size = "md", className } = props;
			const t = useT();
			return h(
				"ol",
				{ className: cx("qu-steps", className), "data-direction": direction, "data-size": size },
				items.map((it, i) => {
					const status = it.status || (i < current ? "done" : i === current ? "current" : "wait");
					const mark = status === "done" ? h(Icons.Check) : status === "error" ? h(Icons.Close) : i + 1;
					const sr = status === "done" ? t("stepDone") : status === "current" ? t("stepCurrent") : status === "error" ? t("stepError") : null;
					return h(
						"li",
						{ key: i, className: "qu-step", "data-status": status, "aria-current": status === "current" ? "step" : undefined },
						h("span", { className: "qu-step-mark" }, mark),
						h(
							"div",
							{ className: "qu-step-text" },
							h("div", { className: "qu-step-title" }, it.title, sr ? h("span", { className: "qu-sr" }, " · " + sr) : null),
							it.desc ? h("div", { className: "qu-step-desc" }, it.desc) : null
						)
					);
				})
			);
		}

		/* ------------------------------------------------------------ Timeline */

		/**
		 * 时间线。items: [{ key, time, meta, title, desc, tone, icon }]；tone: neutral | primary | ok | warn | danger
		 * layout: "inline"（默认，时间在标题右边；放不下时折到下一行，不挤标题）| "stacked"（时间和 meta 在标题下面一行，适合长元信息）。
		 * meta：时间后面的补充（来源、操作人…），用 · 隔开；inline 时跟在时间后面。
		 */
		function Timeline(props) {
			const { items, className, layout = "inline" } = props;
			const stacked = layout === "stacked";
			return h(
				"ol",
				{ className: cx("qu-timeline", className), "data-layout": layout },
				items.map((it, i) => {
					const timeLine =
						it.time || it.meta
							? h(
									"span",
									{ className: "qu-tl-time" },
									it.time ? h("time", null, it.time) : null,
									it.time && it.meta ? h("span", { className: "qu-tl-sep", "aria-hidden": true }, " · ") : null,
									it.meta ? h("span", { className: "qu-tl-meta" }, it.meta) : null
							  )
							: null;
					return h(
						"li",
						{ key: it.key || i, className: "qu-tl-item", "data-tone": it.tone || "neutral" },
						h("span", { className: "qu-tl-dot", "data-icon": flag(it.icon) }, it.icon || null),
						h(
							"div",
							{ className: "qu-tl-body" },
							h("div", { className: "qu-tl-head" }, h("span", { className: "qu-tl-title" }, it.title), stacked ? null : timeLine),
							stacked ? timeLine : null,
							it.desc ? h("div", { className: "qu-tl-desc" }, it.desc) : null
						)
					);
				})
			);
		}

		/* ------------------------------------------------------------ Descriptions */

		/** 键值列表。items: [{ label, value, copy }]；copy 为 true 时值后面带复制按钮（复制 value 的文字或 copy 给的字符串）。columns: 1 | 2 | 3 */
		function Descriptions(props) {
			const { items, columns = 1, labelWidth = 96, bordered, className, style } = props;
			return h(
				"dl",
				{ className: cx("qu-desc", className), "data-bordered": flag(bordered), style: Object.assign({ "--qu-desc-cols": columns, "--qu-desc-label": typeof labelWidth === "number" ? labelWidth + "px" : labelWidth }, style) },
				items.map((it, i) =>
					h(
						"div",
						{ key: it.key || i, className: "qu-desc-item" },
						h("dt", null, it.label),
						h(
							"dd",
							null,
							h("span", { className: "qu-desc-value" }, it.value == null || it.value === "" ? "—" : it.value),
							it.copy && (typeof it.copy === "string" || typeof it.value === "string" || typeof it.value === "number") ? h(CopyButton, { text: typeof it.copy === "string" ? it.copy : String(it.value) }) : null
						)
					)
				)
			);
		}

		/* ------------------------------------------------------------ Table（gap-layout） */

		/**
		 * 基础表格。columns: [{ key, title, align: "left" | "center" | "right", width, minWidth, ellipsis, render(row, index), className }]；
		 * data: 行数组；rowKey：行的 key 字段名（默认 "key"）或 (row, i) => key；值默认取 row[column.key]。
		 * empty：没有行时显示的内容（默认「暂无数据」）；size: "md" | "sm"（紧凑）；bordered：外框；stickyHeader + maxHeight：表头吸顶、表体滚动；
		 * onRowClick(row, i)：整行可点（Enter 也行）。放不下时横向滚动（滚动区域可聚焦，方便键盘左右看）。
		 * aria-label / caption：表格名称（caption 只给读屏）。
		 * stackBelow：容器（不是视口）窄于这么多像素时改成卡片堆叠：每行一张卡，每格前面是列标题。插件页嵌在窗口里，按自己的宽度算。
		 *   列上可再给 stackLabel：false = 这一格不带标签、占满一行（名称、操作）；字符串 = 换一个标签文字。
		 */
		function Table(props) {
			const { columns = [], data = [], rowKey = "key", empty, size = "md", bordered, stickyHeader, maxHeight, onRowClick, caption, stackBelow, className, style } = props;
			const t = useT();
			const wrapRef = useRef(null);
			const [scrolls, setScrolls] = useState(false);
			const [stacked, setStacked] = useState(false);
			const stackRef = useRef(stackBelow);
			stackRef.current = stackBelow;
			useLayoutEffect(() => {
				const el = wrapRef.current;
				if (!el) return undefined;
				const check = () => {
					const lim = stackRef.current;
					const st = typeof lim === "number" && el.getBoundingClientRect().width < lim;
					setStacked(st);
					setScrolls(st ? el.scrollHeight > el.clientHeight + 1 : el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
				};
				check();
				if (typeof ResizeObserver === "undefined") return undefined;
				const ro = new ResizeObserver(check);
				ro.observe(el);
				if (el.firstChild) ro.observe(el.firstChild);
				return () => ro.disconnect();
			}, [stackBelow]);
			// 堆叠时表格元素改成 display: block，显式给 role 让读屏仍按表格读
			const r = (role) => (stacked ? role : undefined);
			const textOf = (v) => (typeof v === "string" || typeof v === "number" ? String(v) : null);
			const keyOf = (row, i) => (typeof rowKey === "function" ? rowKey(row, i) : row && row[rowKey] != null ? row[rowKey] : i);
			const cellStyle = (c) => {
				const st = {};
				if (c.width != null) st.width = c.width;
				if (c.minWidth != null) st.minWidth = c.minWidth;
				if (c.ellipsis) st.maxWidth = c.width != null ? c.width : 240;
				return st;
			};
			const label = props["aria-label"] || (typeof caption === "string" ? caption : undefined);
			return h(
				"div",
				{
					ref: wrapRef,
					className: cx("qu-table-wrap", className),
					style: maxHeight != null ? Object.assign({ maxHeight }, style) : style,
					"data-bordered": flag(bordered),
					"data-sticky": flag(stickyHeader),
					"data-stacked": flag(stacked),
					tabIndex: scrolls ? 0 : undefined,
					role: scrolls ? "region" : undefined,
					"aria-label": scrolls ? label : undefined
				},
				h(
					"table",
					{ className: "qu-table", "data-size": size, "aria-label": props["aria-label"], role: r("table") },
					caption ? h("caption", { className: "qu-sr" }, caption) : null,
					h(
						"thead",
						{ role: r("rowgroup") },
						h(
							"tr",
							{ role: r("row") },
							columns.map((c, ci) => h("th", { key: c.key != null ? c.key : ci, scope: "col", role: r("columnheader"), className: c.className, style: stacked ? undefined : cellStyle(c), "data-align": c.align || undefined }, c.title))
						)
					),
					h(
						"tbody",
						{ role: r("rowgroup") },
						data.length === 0
							? h("tr", { className: "qu-table-empty-row", role: r("row") }, h("td", { colSpan: Math.max(1, columns.length), className: "qu-table-empty", role: r("cell") }, empty != null ? empty : t("tableEmpty")))
							: data.map((row, ri) =>
									h(
										"tr",
										{
											key: keyOf(row, ri),
											role: r("row"),
											"data-clickable": flag(onRowClick),
											tabIndex: onRowClick ? 0 : undefined,
											onClick: onRowClick ? () => onRowClick(row, ri) : undefined,
											onKeyDown: onRowClick ? (e) => e.key === "Enter" && e.target === e.currentTarget && (e.preventDefault(), onRowClick(row, ri)) : undefined
										},
										columns.map((c, ci) => {
											const v = c.render ? c.render(row, ri) : row == null ? null : row[c.key];
											const body = c.ellipsis ? h("div", { className: "qu-table-ellipsis", title: textOf(v) || undefined }, v) : v;
											if (!stacked) return h("td", { key: c.key != null ? c.key : ci, className: c.className, style: cellStyle(c), "data-align": c.align || undefined }, body);
											// 堆叠：标签只给眼睛看（读屏按 columnheader 关联），没有标签的格占满一行
											const lab = c.stackLabel === false ? null : typeof c.stackLabel === "string" ? c.stackLabel : c.title;
											return h(
												"td",
												{ key: c.key != null ? c.key : ci, role: "cell", className: c.className, "data-align": c.align || undefined, "data-full": flag(lab == null) },
												lab != null ? h("span", { className: "qu-table-label", "aria-hidden": true }, lab) : null,
												h("div", { className: "qu-table-value" }, body)
											);
										})
									)
							  )
					)
				)
			);
		}

		/* ------------------------------------------------------------ Breadcrumb（gap-layout） */

		/**
		 * 路径。items: [{ key, label, href, onClick, icon, title, props, dropOver }]，最后一项是当前位置（默认不可点，aria-current="page"）。
		 * maxItems：超过时中间折成「…」菜单（保留第一项和最后 maxItems - 2 项）；separator：分隔符元素（默认 ›）。
		 * 每项最长 16em，超出省略（悬停看全名）。
		 * 项上 props：原样透传到这一项的元素上（a / button / span），比如当拖放目标的 onDragOver / onDragLeave / onDrop、data-*；
		 *   dropOver: true 画成「拖到这里」的高亮。
		 * lastClickable：最后一项有 href / onClick 时也做成可点（仍标 aria-current="page"，样式同当前位置，悬停有底色）；
		 * current={false}：最后一项不是当前位置（比如在搜索结果里），不标 aria-current，按普通项画。
		 */
		function Breadcrumb(props) {
			const { items = [], maxItems, separator, lastClickable, current = true, className, style } = props;
			const t = useT();
			const crumb = (it, i, last) => {
				const content = h(Fragment, null, it.icon || null, h("span", { className: "qu-crumb-text" }, it.label));
				const tip = it.title || (typeof it.label === "string" ? it.label : undefined);
				const extra = it.props || {};
				const isCur = last && current;
				const base = (cls) =>
					Object.assign({}, extra, {
						className: cx(cls, extra.className),
						title: tip,
						"aria-current": isCur ? "page" : undefined,
						"data-current": flag(isCur),
						"data-drop-over": flag(it.dropOver)
					});
				const clickable = !isCur || lastClickable;
				if (clickable && it.href) return h("a", Object.assign(base("qu-crumb-link"), { href: it.href, onClick: it.onClick }), content);
				if (clickable && it.onClick) return h("button", Object.assign(base("qu-crumb-link"), { type: "button", onClick: it.onClick }), content);
				return h("span", base(isCur ? "qu-crumb-current" : "qu-crumb-plain"), content);
			};
			let shown = items.map((it, i) => ({ it, i }));
			let hidden = null;
			if (maxItems && maxItems >= 3 && items.length > maxItems) {
				hidden = items.slice(1, items.length - (maxItems - 2));
				shown = [{ it: items[0], i: 0 }, { more: true }].concat(items.slice(items.length - (maxItems - 2)).map((it, k) => ({ it, i: items.length - (maxItems - 2) + k })));
			}
			const sep = h("span", { className: "qu-crumb-sep", "aria-hidden": true }, separator || h(Icons.ChevronRight));
			return h(
				"nav",
				{ className: cx("qu-breadcrumb", className), style, "aria-label": props["aria-label"] || t("breadcrumb") },
				h(
					"ol",
					null,
					shown.map((s, k) =>
						h(
							"li",
							{ key: s.more ? "…" : s.it.key != null ? s.it.key : s.i, className: "qu-crumb" },
							k > 0 ? sep : null,
							s.more
								? h(Dropdown, {
										items: hidden.map((it, hi) => ({ key: it.key != null ? String(it.key) : "h" + hi, label: it.label, icon: it.icon, onSelect: () => (it.onClick ? it.onClick() : it.href && typeof location !== "undefined" ? (location.href = it.href) : undefined) })),
										trigger: h("button", { type: "button", className: "qu-crumb-link qu-crumb-more", "aria-label": t("breadcrumbMore") }, "…")
								  })
								: crumb(s.it, s.i, s.i === items.length - 1)
						)
					)
				)
			);
		}

		/* ------------------------------------------------------------ Markdown（gap-layout） */

		/*
		 * 自己实现的 Markdown 安全子集，不依赖第三方库：标题（# 和下划线式）、段落、强调（* _ ** __ ~~）、行内代码、代码块（CodeBlock）、
		 * 链接 / 自动链接 / 裸网址、图片、列表（嵌套、有序起始号、任务列表）、引用、表格（Table 样式，含对齐）、分隔线、硬换行。
		 * 原始 HTML 一律当文字显示（只有 <br> 换成换行）；链接 / 图片地址按协议白名单过滤，不在白单的只显示文字。
		 */
		const MD_PROTOCOLS = ["http:", "https:", "mailto:", "tel:"];
		const MD_IMAGE_PROTOCOLS = ["http:", "https:"];
		function mdSafeUrl(url, kind, allowed) {
			if (url == null) return null;
			const raw = String(url).trim();
			if (!raw) return null;
			// 浏览器解析协议前会去掉控制字符和空白（"java\tscript:"），判断时也去掉
			const probe = raw.replace(/[\u0000- \u007f-\u009f]/g, "");
			const m = /^([a-z][a-z0-9+.\-]*):/i.exec(probe);
			if (!m) return raw;
			const proto = m[1].toLowerCase() + ":";
			if (kind === "image" && proto === "data:") return /^data:image\/(png|gif|jpe?g|webp|avif);/i.test(probe) ? raw : null;
			const list = allowed || (kind === "image" ? MD_IMAGE_PROTOCOLS : MD_PROTOCOLS);
			return list.indexOf(proto) >= 0 ? raw : null;
		}

		// 正则都避开会回溯成平方级的写法（「# a」+ 一万个空格 + 「b」这类）：能放到代码里做的 trim / 拆分都在代码里做
		const MD_FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
		const MD_FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
		const MD_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
		const MD_HR = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
		const MD_QUOTE = /^ {0,3}> ?(.*)$/;
		const MD_LIST = /^( {0,3})([-+*]|(\d{1,9})([.)]))( +|$)(.*)$/;
		const MD_SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
		const MD_DELIM_ROW = /^\|?:?-+:?(?:\|:?-+:?)*\|?$/;
		const MD_MAX_DEPTH = 24;

		function mdSplitRow(line) {
			let s = line.trim();
			if (s.charAt(0) === "|") s = s.slice(1);
			if (s.charAt(s.length - 1) === "|" && s.charAt(s.length - 2) !== "\\") s = s.slice(0, -1);
			const cells = [];
			let cur = "";
			let code = false;
			for (let k = 0; k < s.length; k++) {
				const c = s[k];
				if (c === "\\" && s[k + 1] === "|") {
					cur += "|";
					k++;
					continue;
				}
				if (c === "`") code = !code;
				if (c === "|" && !code) {
					cells.push(cur.trim());
					cur = "";
					continue;
				}
				cur += c;
			}
			cells.push(cur.trim());
			return cells;
		}
		function mdIsTable(lines, i) {
			const a = lines[i];
			const b = lines[i + 1];
			if (b == null || a.indexOf("|") < 0 || b.indexOf("-") < 0 || !MD_DELIM_ROW.test(b.replace(/[ \t]+/g, ""))) return false;
			if (b.indexOf("|") < 0 && a.trim().charAt(0) !== "|") return false;
			return mdSplitRow(a).length === mdSplitRow(b).length;
		}
		/** 围栏开头：``` 的 info 里不能有反引号（~~~ 可以）。返回 { indent, fence, lang } 或 null。 */
		function mdFence(line) {
			const m = MD_FENCE.exec(line);
			if (!m || (m[2][0] === "`" && m[3].indexOf("`") >= 0)) return null;
			const info = m[3].trim();
			const sp = info.search(/\s/);
			return { indent: m[1].length, fence: m[2], lang: sp < 0 ? info : info.slice(0, sp) };
		}
		/** 标题行的文字：去掉首尾空白和结尾的一串 #（前面要有空白，或整行只有 #）。不用正则，免得长空白回溯。 */
		function mdHeadingText(raw) {
			let t = (raw || "").trim();
			let e = t.length;
			while (e > 0 && t[e - 1] === "#") e--;
			if (e < t.length && (e === 0 || t[e - 1] === " " || t[e - 1] === "\t")) t = t.slice(0, e).trim();
			return t;
		}
		/** 能打断段落的块开头。 */
		function mdStartsBlock(line) {
			if (mdFence(line) || MD_HEADING.test(line) || MD_HR.test(line) || MD_QUOTE.test(line)) return true;
			const m = MD_LIST.exec(line);
			return !!(m && m[6].trim() && (!m[3] || m[3] === "1"));
		}

		function mdBlocks(lines, depth) {
			const out = [];
			let i = 0;
			while (i < lines.length) {
				const line = lines[i];
				if (!line.trim()) {
					i++;
					continue;
				}
				let m;
				const fm = mdFence(line);
				if (fm) {
					const ind = fm.indent;
					const fence = fm.fence;
					const body = [];
					i++;
					while (i < lines.length) {
						const c = MD_FENCE_CLOSE.exec(lines[i]);
						if (c && c[1][0] === fence[0] && c[1].length >= fence.length) {
							i++;
							break;
						}
						let l = lines[i];
						for (let k = 0; k < ind && l[0] === " "; k++) l = l.slice(1);
						body.push(l);
						i++;
					}
					out.push({ t: "code", lang: fm.lang, text: body.join("\n") });
					continue;
				}
				if ((m = MD_HEADING.exec(line))) {
					out.push({ t: "h", level: m[1].length, text: mdHeadingText(m[2]) });
					i++;
					continue;
				}
				if (MD_HR.test(line)) {
					out.push({ t: "hr" });
					i++;
					continue;
				}
				if (MD_QUOTE.test(line) && depth < MD_MAX_DEPTH) {
					const body = [];
					while (i < lines.length) {
						const l = lines[i];
						const q = MD_QUOTE.exec(l);
						if (q) body.push(q[1]);
						else if (l.trim() && body.length && body[body.length - 1].trim() && !mdStartsBlock(l)) body.push(l);
						else break;
						i++;
					}
					out.push({ t: "quote", children: mdBlocks(body, depth + 1) });
					continue;
				}
				if (MD_LIST.test(line) && depth < MD_MAX_DEPTH) {
					i = mdList(lines, i, out, depth);
					continue;
				}
				if (mdIsTable(lines, i)) {
					const head = mdSplitRow(line);
					const align = mdSplitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : /^:-/.test(c) ? "left" : undefined));
					const rows = [];
					i += 2;
					while (i < lines.length && lines[i].trim() && !mdStartsBlock(lines[i])) {
						const r = mdSplitRow(lines[i]);
						rows.push(head.map((_, k) => (r[k] != null ? r[k] : "")));
						i++;
					}
					out.push({ t: "table", head, align, rows });
					continue;
				}
				const para = [line.replace(/^ +/, "")];
				i++;
				let level = 0;
				while (i < lines.length && lines[i].trim()) {
					const st = MD_SETEXT.exec(lines[i]);
					if (st) {
						level = st[1][0] === "=" ? 1 : 2;
						i++;
						break;
					}
					if (mdStartsBlock(lines[i]) || mdIsTable(lines, i)) break;
					para.push(lines[i].replace(/^ +/, ""));
					i++;
				}
				out.push(level ? { t: "h", level, text: para.join("\n").trim() } : { t: "p", text: para.join("\n") });
			}
			return out;
		}

		function mdList(lines, i, out, depth) {
			const first = MD_LIST.exec(lines[i]);
			const ordered = !!first[3];
			const mark = ordered ? first[4] : first[2];
			const items = [];
			let cur = null;
			let blank = false;
			let loose = false;
			while (i < lines.length) {
				const l = lines[i];
				const m = MD_LIST.exec(l);
				const same = m && !!m[3] === ordered && (ordered ? m[4] : m[2]) === mark && !MD_HR.test(l);
				if (same && (!cur || m[1].length < cur.indent)) {
					const spaces = m[5].length;
					const empty = m[6] === "";
					const width = m[1].length + m[2].length + (empty ? 1 : spaces > 4 ? 1 : spaces);
					if (blank && cur) loose = true;
					cur = { indent: width, lines: [spaces > 4 ? " ".repeat(spaces - 1) + m[6] : m[6]], start: ordered ? parseInt(m[3], 10) : null };
					items.push(cur);
					blank = false;
					i++;
					continue;
				}
				if (!l.trim()) {
					blank = true;
					cur.lines.push("");
					i++;
					continue;
				}
				const ind = /^ */.exec(l)[0].length;
				if (ind >= cur.indent) {
					if (blank) loose = true;
					cur.lines.push(l.slice(cur.indent));
					blank = false;
					i++;
					continue;
				}
				if (!blank && !mdStartsBlock(l) && !MD_LIST.test(l)) {
					cur.lines.push(l.trim());
					i++;
					continue;
				}
				break;
			}
			// 末尾的空行不属于列表
			while (i > 0 && !lines[i - 1].trim() && cur && cur.lines.length && !cur.lines[cur.lines.length - 1].trim()) {
				cur.lines.pop();
				i--;
			}
			out.push({
				t: "list",
				ordered,
				start: items[0].start,
				loose,
				items: items.map((it) => {
					while (it.lines.length && !it.lines[it.lines.length - 1].trim()) it.lines.pop();
					let task = null;
					const tm = /^\[([ xX])\][ \t]+/.exec(it.lines[0] || "");
					if (tm) {
						task = tm[1] !== " ";
						it.lines[0] = it.lines[0].slice(tm[0].length);
					}
					return { task, children: mdBlocks(it.lines, depth + 1) };
				})
			});
			return i;
		}

		/** 找从 from 开始、正好 run 个反引号的一段（不是更长那段的一部分）。 */
		function mdFindRun(s, from, run) {
			let j = s.indexOf(run, from);
			while (j >= 0) {
				let e = j;
				while (s[e] === "`") e++;
				if (e - j === run.length) return j;
				j = s.indexOf(run, e);
			}
			return -1;
		}
		/**
		 * 一趟算出每个 [ 对应的 ]（跳过转义和成对的行内代码），没有就是 -1。
		 * 原来每个 [ 都往后扫一遍，一长串不闭合的 [ 是平方级。
		 */
		function mdBrackets(s) {
			const close = {};
			const stack = [];
			const noRun = {};
			for (let j = 0; j < s.length; j++) {
				const c = s[j];
				if (c === "\\") {
					j++;
					continue;
				}
				if (c === "`") {
					let e = j;
					while (s[e] === "`") e++;
					const len = e - j;
					const end = noRun[len] ? -1 : mdFindRun(s, e, s.slice(j, e));
					if (end < 0) noRun[len] = true;
					j = end >= 0 ? end + len - 1 : e - 1;
					continue;
				}
				if (c === "[") stack.push(j);
				else if (c === "]" && stack.length) close[stack.pop()] = j;
			}
			return close;
		}
		/** [文字](地址 "标题")：返回 { text, href, title, end }；不成立返回 null。br 是 mdBrackets 的结果；地址和标题只往后看 4000 字。 */
		function mdParseLink(s, i, br) {
			const j = br[i];
			if (j == null || s[j + 1] !== "(") return null;
			const lim = Math.min(s.length, j + 4000);
			const find = (ch, from) => {
				for (let x = from; x < lim; x++) if (s[x] === ch) return x;
				return -1;
			};
			const text = s.slice(i + 1, j);
			let k = j + 2;
			while (k < lim && (s[k] === " " || s[k] === "\n")) k++;
			let href = "";
			if (s[k] === "<") {
				const e = find(">", k);
				if (e < 0 || s.slice(k, e).indexOf("\n") >= 0) return null;
				href = s.slice(k + 1, e);
				k = e + 1;
			} else {
				let pd = 0;
				const st = k;
				for (; k < lim; k++) {
					const c = s[k];
					if (c === "\\" && k + 1 < lim) {
						k++;
						continue;
					}
					if (/\s/.test(c)) break;
					if (c === "(") pd++;
					else if (c === ")") {
						if (pd === 0) break;
						pd--;
					}
				}
				href = s.slice(st, k).replace(/\\([!-\/:-@\[-`{-~])/g, "$1");
			}
			while (k < lim && (s[k] === " " || s[k] === "\n")) k++;
			let title;
			const q = s[k];
			if (q === '"' || q === "'" || q === "(") {
				const e = find(q === "(" ? ")" : q, k + 1);
				if (e < 0) return null;
				title = s.slice(k + 1, e);
				k = e + 1;
				while (k < lim && (s[k] === " " || s[k] === "\n")) k++;
			}
			if (s[k] !== ")") return null;
			return { text, href, title, end: k + 1 };
		}

		const MD_PUNCT = /[!-\/:-@\[-`{-~]/;
		const MD_WORD = /[A-Za-z0-9À-￿]/;
		const MD_URL = /^(?:https?:\/\/|www\.)[^\s<>"'`　-〿＀-￯一-鿿]+/i;

		function mdInline(s, ctx) {
			const out = [];
			let buf = "";
			let i = 0;
			const failed = {};
			let br = null;
			const flush = () => {
				if (buf) out.push(buf);
				buf = "";
			};
			const push = (node) => {
				flush();
				out.push(React.isValidElement(node) && node.key == null ? React.cloneElement(node, { key: "k" + out.length }) : node);
			};
			while (i < s.length) {
				const c = s[i];
				if (c === "\\" && i + 1 < s.length) {
					const n = s[i + 1];
					if (n === "\n") {
						push(h("br"));
						i += 2;
						continue;
					}
					if (MD_PUNCT.test(n)) {
						buf += n;
						i += 2;
						continue;
					}
				}
				if (c === "\n") {
					// 只看末尾的空格；每行结束就把 buf 交出去，buf 只有一行长（对整段 buf 跑正则、拼接后再读都是平方级）
					let sp = 0;
					while (sp < buf.length && buf.charCodeAt(buf.length - 1 - sp) === 32) sp++;
					const hard = sp >= 2;
					if (sp) buf = buf.slice(0, buf.length - sp);
					if (hard || ctx.breaks) push(h("br"));
					else {
						buf += "\n";
						flush();
					}
					i++;
					continue;
				}
				if (c === "`") {
					let e = i;
					while (s[e] === "`") e++;
					const run = s.slice(i, e);
					const close = failed["`" + run.length] ? -1 : mdFindRun(s, e, run);
					if (close >= 0) {
						let code = s.slice(e, close).replace(/\n/g, " ");
						if (code.length > 2 && code[0] === " " && code[code.length - 1] === " " && code.trim()) code = code.slice(1, -1);
						push(h("code", { className: "qu-code" }, code));
						i = close + run.length;
						continue;
					}
					failed["`" + run.length] = true;
					buf += run;
					i = e;
					continue;
				}
				if ((c === "!" && s[i + 1] === "[") || (c === "[" && !ctx.inLink)) {
					const img = c === "!";
					if (!br) br = mdBrackets(s);
					const r = mdParseLink(s, img ? i + 1 : i, br);
					if (r) {
						if (img) {
							const src = mdSafeUrl(r.href, "image", ctx.imageProtocols);
							const alt = r.text.replace(/[\\*_`~\[\]]/g, "");
							if (src) push(ctx.renderImage ? h(Fragment, null, ctx.renderImage({ src, alt, title: r.title })) : h("img", { className: "qu-md-img", src, alt, title: r.title, loading: "lazy" }));
							else buf += alt;
						} else {
							const href = mdSafeUrl(r.href, "link", ctx.protocols);
							const kids = mdInline(r.text, Object.assign({}, ctx, { inLink: true }));
							push(href ? mdLink(href, r.title, kids, ctx) : h(Fragment, null, kids));
						}
						i = r.end;
						continue;
					}
				}
				if (c === "<") {
					const br = /^<br\s*\/?>/i.exec(s.slice(i, i + 8));
					if (br) {
						push(h("br"));
						i += br[0].length;
						continue;
					}
					const al = /^<([a-z][a-z0-9+.\-]{1,31}:[^\s<>]*)>/i.exec(s.slice(i));
					if (al && !ctx.inLink) {
						const href = mdSafeUrl(al[1], "link", ctx.protocols);
						if (href) {
							push(mdLink(href, undefined, [al[1]], ctx));
							i += al[0].length;
							continue;
						}
					}
				}
				if ((c === "h" || c === "H" || c === "w" || c === "W") && !ctx.inLink && (i === 0 || !/[A-Za-z0-9\/@.]/.test(s[i - 1]))) {
					const u = MD_URL.exec(s.slice(i));
					if (u) {
						let url = u[0].replace(/[?!.,:;*_~]+$/, "");
						// 末尾多出来的 ) 不算网址（「（见 https://a.com）」）
						while (url.charAt(url.length - 1) === ")" && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) url = url.slice(0, -1);
						const href = mdSafeUrl(/^www\./i.test(url) ? "https://" + url : url, "link", ctx.protocols);
						if (href && url.length > 4) {
							push(mdLink(href, undefined, [url], ctx));
							i += url.length;
							continue;
						}
					}
				}
				if (c === "*" || c === "_" || c === "~") {
					const r = mdEmphasis(s, i, ctx, failed);
					if (r) {
						buf += r.lead;
						push(r.node);
						i = r.end;
						continue;
					}
					let e = i;
					while (s[e] === c) e++;
					buf += s.slice(i, e);
					i = e;
					continue;
				}
				buf += c;
				i++;
			}
			flush();
			return out;
		}

		/** 强调：* / _ 一个是斜体、两个是粗体、三个两者都有；~~ 删除线。收尾的那串长度要和开头一样。 */
		function mdEmphasis(s, i, ctx, failed) {
			const d = s[i];
			let e = i;
			while (s[e] === d) e++;
			const n = e - i;
			const next = s[e];
			if (next == null || /\s/.test(next)) return null;
			if (d === "_" && i > 0 && MD_WORD.test(s[i - 1])) return null;
			if (d === "~" && n !== 2) return null;
			for (let need = Math.min(n, 3); need >= 1; need--) {
				if (d === "~" && need !== 2) continue;
				const memo = d + need;
				if (failed[memo]) continue;
				const close = mdFindClose(s, e, d, need);
				if (close < 0) {
					failed[memo] = true;
					continue;
				}
				const inner = mdInline(s.slice(e, close), ctx);
				let node;
				if (d === "~") node = h("del", null, inner);
				else if (need === 3) node = h("strong", null, h("em", null, inner));
				else if (need === 2) node = h("strong", null, inner);
				else node = h("em", null, inner);
				return { lead: s.slice(i, i + (n - need)), node, end: close + need };
			}
			return null;
		}
		function mdFindClose(s, from, d, need) {
			for (let j = from; j < s.length; j++) {
				const c = s[j];
				if (c === "\\") {
					j++;
					continue;
				}
				if (c === "`") {
					let e = j;
					while (s[e] === "`") e++;
					const close = mdFindRun(s, e, s.slice(j, e));
					j = close >= 0 ? close + (e - j) - 1 : e - 1;
					continue;
				}
				if (c !== d) continue;
				let e = j;
				while (s[e] === d) e++;
				const m = e - j;
				const prev = s[j - 1];
				const after = s[e];
				if (m === need && j > from && prev && !/\s/.test(prev) && !(d === "_" && after && MD_WORD.test(after))) return j;
				j = e - 1;
			}
			return -1;
		}
		function mdLink(href, title, kids, ctx) {
			if (ctx.renderLink) return h(Fragment, null, ctx.renderLink({ href, title, children: kids }));
			const external = /^(https?:)?\/\//i.test(href);
			return h(
				"a",
				{
					className: "qu-link qu-md-link",
					"data-tone": "primary",
					href,
					title,
					target: external ? ctx.linkTarget : undefined,
					rel: external ? "noopener noreferrer" : undefined,
					onClick: ctx.onLinkClick ? (e) => ctx.onLinkClick(href, e) : undefined
				},
				kids
			);
		}

		function mdRender(blocks, ctx, tight) {
			return blocks.map((b, i) => {
				switch (b.t) {
					case "p":
						return tight ? h(Fragment, { key: i }, mdInline(b.text, ctx)) : h("p", { key: i }, mdInline(b.text, ctx));
					case "h":
						return h("h" + b.level, { key: i, className: "qu-md-h" }, mdInline(b.text, ctx));
					case "hr":
						return h("hr", { key: i });
					case "code":
						return ctx.renderCode ? h(Fragment, { key: i }, ctx.renderCode({ code: b.text, language: b.lang })) : h(CodeBlock, { key: i, code: b.text, language: b.lang || undefined, className: "qu-md-code" });
					case "quote":
						return h("blockquote", { key: i }, mdRender(b.children, ctx));
					case "list": {
						const hasTask = b.items.some((it) => it.task != null);
						return h(
							b.ordered ? "ol" : "ul",
							{ key: i, start: b.ordered && b.start !== 1 ? b.start : undefined, "data-tasks": flag(hasTask) },
							b.items.map((it, k) =>
								h(
									"li",
									{ key: k, "data-task": it.task == null ? undefined : it.task ? "done" : "todo" },
									it.task != null ? h("span", { className: "qu-md-check", role: "checkbox", "aria-checked": it.task, "aria-readonly": true }, it.task ? h(Icons.Check) : null) : null,
									mdRender(it.children, ctx, !b.loose)
								)
							)
						);
					}
					case "table":
						return h(Table, {
							key: i,
							className: "qu-md-table",
							size: "sm",
							bordered: true,
							columns: b.head.map((cell, k) => ({ key: k, align: b.align[k], title: mdInline(cell, ctx), render: (row) => mdInline(row[k], ctx) })),
							data: b.rows,
							rowKey: (row, k) => k
						});
					default:
						return null;
				}
			});
		}

		/**
		 * Markdown 渲染（安全子集，见上）。text（或字符串 children）；breaks：单个换行也换行（默认按 CommonMark 当空格）；
		 * streaming：正在流式输出（未闭合的代码块照样显示）；protocols / imageProtocols：链接 / 图片允许的协议（默认 http https mailto tel / http https，另允许 data:image）；
		 * onLinkClick(href, event)：接管链接点击（要拦就 preventDefault）；linkTarget：外链的 target（默认 _blank）；
		 * renderLink({ href, title, children })、renderImage({ src, alt, title })、renderCode({ code, language })：自定义渲染（地址已过白名单）。
		 */
		function Markdown(props) {
			const { text, children, breaks, streaming, onLinkClick, renderLink, renderImage, renderCode, linkTarget = "_blank", protocols, imageProtocols, className, style } = props;
			const src = text != null ? String(text) : typeof children === "string" ? children : "";
			const blocks = useMemo(() => mdBlocks(src.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"), 0), [src]);
			const ctx = { breaks, onLinkClick, renderLink, renderImage, renderCode, linkTarget, protocols, imageProtocols };
			return h("div", { className: cx("qu-md", className), style, "data-streaming": flag(streaming) }, mdRender(blocks, ctx));
		}

		/* ------------------------------------------------------------ FileCard */

		/**
		 * 文件类型 → 角标色。颜色都是 tokens.css 里的 --qu-file-*（明暗、主题都不变的类别色）；
		 * tones 按扩展名细分（同属 doc 的 md / txt 用 text 色，code 里的 py / js / ts / html 各有语言色）。
		 */
		const FILE_KINDS = {
			doc: { exts: ["doc", "docx", "md", "txt", "rtf", "pages"], color: "var(--qu-file-word)", tones: { md: "text", txt: "text", rtf: "text" } },
			sheet: { exts: ["xls", "xlsx", "csv", "numbers"], color: "var(--qu-file-sheet)" },
			slide: { exts: ["ppt", "pptx", "key"], color: "var(--qu-file-slides)" },
			pdf: { exts: ["pdf"], color: "var(--qu-file-pdf)" },
			image: { exts: ["png", "jpg", "jpeg", "gif", "webp", "svg", "heic"], color: "var(--qu-file-image)" },
			video: { exts: ["mp4", "mov", "webm", "mkv"], color: "var(--qu-file-video)" },
			audio: { exts: ["mp3", "wav", "m4a", "aac", "flac"], color: "var(--qu-file-audio)" },
			archive: { exts: ["zip", "rar", "7z", "tar", "gz"], color: "var(--qu-file-archive)" },
			code: { exts: ["js", "ts", "py", "go", "json", "html", "css", "sh", "yaml", "yml"], color: "var(--qu-file-code)", tones: { py: "python", js: "js", ts: "ts", html: "html" } }
		};
		function fileKind(name) {
			const ext = (String(name).split(".").pop() || "").toLowerCase();
			for (const k in FILE_KINDS) {
				const fk = FILE_KINDS[k];
				if (fk.exts.includes(ext)) return { kind: k, ext, color: fk.tones && fk.tones[ext] ? "var(--qu-file-" + fk.tones[ext] + ")" : fk.color };
			}
			return { kind: "file", ext, color: "var(--qu-file-other)" };
		}
		function formatSize(bytes) {
			if (bytes == null) return null;
			if (bytes < 1024) return bytes + " B";
			const u = ["KB", "MB", "GB", "TB"];
			let v = bytes / 1024;
			let i = 0;
			while (v >= 1024 && i < u.length - 1) {
				v /= 1024;
				i++;
			}
			return (v >= 10 ? Math.round(v) : Math.round(v * 10) / 10) + " " + u[i];
		}

		/**
		 * 文件卡。name / size（字节）/ meta（额外说明，如「10:24」）/ thumb（图片地址）
		 * progress: 0–100 时显示上传进度；status: "error" 时显示失败 + onRetry。
		 * actions: 右侧按钮；onRemove: 带移除按钮；onClick: 整卡可点。
		 */
		function FileCard(props) {
			const { name, size, meta, thumb, progress, status, onRetry, actions, onRemove, onClick, compact, className, style } = props;
			const t = useT();
			const k = fileKind(name);
			const uploading = progress != null && progress < 100 && status !== "error";
			const sub = status === "error" ? h("span", { className: "qu-file-err" }, t("uploadFailed")) : uploading ? Math.round(progress) + "%" : [formatSize(size), meta].filter(Boolean).join(" · ");
			return h(
				"div",
				{
					className: cx("qu-file", className),
					style,
					"data-compact": flag(compact),
					"data-clickable": flag(onClick),
					"data-status": status,
					role: onClick ? "button" : undefined,
					tabIndex: onClick ? 0 : undefined,
					onClick,
					onKeyDown: onClick ? (e) => (e.key === "Enter" || e.key === " ") && e.target === e.currentTarget && (e.preventDefault(), onClick(e)) : undefined
				},
				thumb
					? h("span", { className: "qu-file-thumb" }, h("img", { src: thumb, alt: "" }))
					: h("span", { className: "qu-file-icon", style: { "--qu-file-c": k.color } }, h(Icons.File, { viewBox: FILE_CARD_BOX }), h("b", null, (k.ext || "?").slice(0, 4).toUpperCase())),
				h("div", { className: "qu-file-text" }, h("div", { className: "qu-file-name", title: name }, name), sub ? h("div", { className: "qu-file-sub" }, sub) : null),
				h(
					"div",
					{ className: "qu-file-actions", onClick: (e) => e.stopPropagation() },
					status === "error" && onRetry ? h(Button, { size: "sm", variant: "ghost", onClick: onRetry }, t("retry")) : null,
					actions || null,
					onRemove ? h(IconButton, { size: "sm", label: t("remove"), icon: h(Icons.Close), onClick: onRemove }) : null
				),
				uploading ? h("div", { className: "qu-file-progress", style: { width: progress + "%" } }) : null
			);
		}

		/* ------------------------------------------------------------ Upload / Dropzone */

		/**
		 * 拖放上传区。onFiles(File[]) 拿到文件，上传由页面自己做（配合 FileCard 显示进度）。
		 * accept / multiple 同 <input type=file>；children 可以替换默认文字。
		 */
		function Dropzone(props) {
			const { onFiles, accept, multiple = true, disabled, compact, children, className, style } = props;
			const t = useT();
			const [over, setOver] = useState(false);
			const inputRef = useRef(null);
			const depth = useRef(0);
			const take = (list) => {
				let files = Array.from(list || []);
				if (!multiple) files = files.slice(0, 1);
				if (files.length && onFiles) onFiles(files);
			};
			return h(
				"div",
				{
					className: cx("qu-drop", className),
					style,
					"data-over": flag(over),
					"data-compact": flag(compact),
					"data-disabled": flag(disabled),
					onDragEnter: (e) => {
						if (disabled) return;
						e.preventDefault();
						depth.current++;
						setOver(true);
					},
					onDragOver: (e) => {
						if (disabled) return;
						e.preventDefault();
						e.dataTransfer.dropEffect = "copy";
					},
					onDragLeave: () => {
						depth.current = Math.max(0, depth.current - 1);
						if (depth.current === 0) setOver(false);
					},
					onDrop: (e) => {
						if (disabled) return;
						e.preventDefault();
						depth.current = 0;
						setOver(false);
						take(e.dataTransfer.files);
					}
				},
				h("input", {
					ref: inputRef,
					type: "file",
					hidden: true,
					accept,
					multiple,
					onChange: (e) => {
						take(e.target.files);
						e.target.value = "";
					}
				}),
				h("span", { className: "qu-drop-icon" }, h(Icons.Upload)),
				children ||
					h(
						"div",
						{ className: "qu-drop-text" },
						over ? t("dropActive") : h(Fragment, null, t("dropTitle"), " ", h(Link, { onClick: () => inputRef.current && inputRef.current.click(), disabled }, t("dropAction")))
					)
			);
		}

		/* ------------------------------------------------------------ ContextMenu */

		/**
		 * 右键菜单：包住一块区域，右键（或键盘 ContextMenu 键 / Shift+F10）时在指针处弹出。items 同 Dropdown。
		 * shouldOpen(event)：返回 false 时这次不弹（交给系统菜单 / 别的处理），比如只在气泡正文上弹。
		 * onOpenChange(open, { x, y, event })：开、关时通知（给被右键的东西加高亮）；开着时包裹层带 data-open。
		 * 受控：给 point（{ x, y } 或 null）就由调用方决定开关和位置（open 可选，默认 !!point），关闭时调 onClose；
		 *   这时右键只调 onOpenChange(true, { x, y, event })，由调用方去设 point。可以不包 children（长按、按钮里用代码打开）。
		 */
		function ContextMenu(props) {
			const { items, children, onSelect, disabled, shouldOpen, onOpenChange, onClose } = props;
			const controlled = props.point !== undefined;
			const [innerPoint, setInnerPoint] = useState(null);
			const point = controlled ? (props.open === false ? null : props.point || null) : innerPoint;
			const targetRef = useRef(null);
			const open = !!point;
			// 每次打开换一个 key（重新定位）；关闭时 key 不变，退场动画才能播完；退场时沿用最后的位置
			const seq = useRef(0);
			const last = useRef(null);
			if (point && (!last.current || last.current.x !== point.x || last.current.y !== point.y)) seq.current++;
			if (point) last.current = point;
			const anchorRef = useMemo(
				() => ({
					get current() {
						const p = point || last.current;
						if (!p) return null;
						return {
							getBoundingClientRect: () => ({ left: p.x, right: p.x, top: p.y, bottom: p.y, width: 0, height: 0 }),
							contains: () => false,
							closest: (sel) => (targetRef.current ? targetRef.current.closest(sel) : null)
						};
					}
				}),
				[point]
			);
			// 受控时也告诉调用方开关（调用方自己关的不再回调）
			const wasOpen = useRef(open);
			useEffect(() => {
				if (wasOpen.current === open) return;
				wasOpen.current = open;
				if (!controlled && onOpenChange) onOpenChange(open, open ? point : null);
			}, [open]); // eslint-disable-line
			const close = () => {
				if (controlled) {
					if (onClose) onClose();
					if (onOpenChange) onOpenChange(false, null);
				} else {
					setInnerPoint(null);
					if (onClose) onClose();
				}
			};
			const resolved = (typeof items === "function" ? items() : items) || [];
			const menu = useMenu(resolved.filter(Boolean), open, close, onSelect);
			const onCtx = (e) => {
				if (disabled || e.defaultPrevented) return;
				if (shouldOpen && shouldOpen(e) === false) return;
				e.preventDefault();
				let x = e.clientX;
				let y = e.clientY;
				if (!x && !y && e.target && e.target.getBoundingClientRect) {
					const r = e.target.getBoundingClientRect();
					x = r.left + 8;
					y = r.top + 8;
				}
				if (controlled) {
					if (onOpenChange) onOpenChange(true, { x, y, event: e });
				} else setInnerPoint({ x, y, event: e });
			};
			const pop = h(Popover, { key: seq.current, open, anchorRef, onClose: close, autoFocus: true, onKeyDown: menu.onKeyDown, holdEscape: menu.subOpen }, menu.render());
			if (children === undefined || children === null) return pop;
			return h(Fragment, null, h("div", { ref: targetRef, className: "qu-ctx-target", "data-open": flag(open), onContextMenu: onCtx }, children), pop);
		}

		/* ------------------------------------------------------------ Combobox */

		/**
		 * 可搜索的选择器。options: [{ value, label, desc, icon, keywords, disabled }]
		 * filter(option, query) 可自定义匹配；默认匹配 label / desc / keywords，不区分大小写。
		 */
		function Combobox(props) {
			const { options, value, defaultValue, onChange, placeholder, size = "md", block, disabled, filter, emptyText, loading, className, style, "aria-label": ariaLabel } = props;
			const t = useT();
			const [current, setCurrent] = useControllable(value, defaultValue, onChange);
			const [open, setOpen] = useState(false);
			const [query, setQuery] = useState("");
			const anchorRef = useRef(null);
			const inputRef = useRef(null);
			const listId = useId();
			const selected = options.find((o) => o.value === current);
			const q = query.trim().toLowerCase();
			const match =
				filter ||
				((o, qq) =>
					!qq ||
					[o.label, o.desc, o.keywords]
						.flat()
						.filter(Boolean)
						.some((x) => String(x).toLowerCase().includes(qq)));
			const shown = options.filter((o) => match(o, q));
			const enabled = shown.filter((o) => !o.disabled);
			const close = () => {
				setOpen(false);
				setQuery("");
			};
			const pick = (i) => {
				const o = enabled[i];
				if (!o) return;
				setCurrent(o.value);
				close();
			};
			const [active, setActive, onKeyDown] = useRoving(enabled.length, open, pick, 0, { space: false });
			useEffect(() => {
				setActive(enabled.length ? 0 : -1);
			}, [q]); // eslint-disable-line
			return h(
				"div",
				{ className: cx("qu-select qu-combo", className), style, "data-size": size, "data-block": flag(block) },
				h(
					"div",
					{
						ref: anchorRef,
						className: "qu-input qu-combo-field",
						"data-size": size,
						"data-disabled": flag(disabled),
						onMouseDown: (e) => {
							focusInner(e, inputRef);
							if (!disabled) setOpen(true);
						}
					},
					selected && selected.icon && !open ? h("span", { className: "qu-input-affix" }, selected.icon) : open ? h("span", { className: "qu-input-affix" }, h(Icons.Search)) : null,
					h("input", {
						ref: inputRef,
						id: props.id,
						role: "combobox",
						"aria-expanded": open,
						"aria-controls": listId,
						"aria-autocomplete": "list",
						"aria-label": ariaLabel,
						disabled,
						value: open ? query : selected ? String(selected.label) : "",
						placeholder: open && selected ? String(selected.label) : placeholder || t("search"),
						onFocus: () => setOpen(true),
						onMouseDown: () => setOpen(true),
						onChange: (e) => {
							setQuery(e.target.value);
							setOpen(true);
						},
						onKeyDown: (e) => {
							if (composing(e)) return;
							if (e.key === "Escape") {
								if (open) {
									e.stopPropagation();
									close();
								}
								return;
							}
							if (!open && e.key === "ArrowDown") {
								setOpen(true);
								return;
							}
							onKeyDown(e);
						}
					}),
					h(Icons.ChevronDown, { className: "qu-select-chev", style: open ? { transform: "rotate(180deg)" } : undefined })
				),
				h(
					Popover,
					{ open, anchorRef, matchWidth: true, role: "listbox", id: listId, "aria-busy": loading || undefined, onClose: close },
					shown.length === 0
						? loading
							? menuLoadingRow(t)
							: h("div", { className: "qu-menu-empty" }, emptyText || t("noMatch"))
						: shown.map((o) => {
								const idx = enabled.indexOf(o);
								return h(
									"button",
									{
										key: String(o.value),
										type: "button",
										role: "option",
										tabIndex: -1,
										"aria-selected": o.value === current,
										className: "qu-menu-item",
										disabled: o.disabled,
										"data-active": flag(idx === active),
										onMouseEnter: () => idx >= 0 && setActive(idx),
										onMouseDown: (e) => e.preventDefault(),
										onClick: () => idx >= 0 && pick(idx)
									},
									o.icon || null,
									h("span", { className: "qu-menu-label" }, o.label, o.desc ? h("span", { className: "qu-menu-desc" }, o.desc) : null),
									o.value === current ? h("span", { className: "qu-menu-check" }, h(Icons.Check)) : null
								);
						  }),
					loading && shown.length ? menuLoadingRow(t) : null
				)
			);
		}

		/* ------------------------------------------------------------ TagInput */

		/**
		 * 标签输入：回车 / 逗号添加，退格删最后一个。value: string[]。
		 * validate(text) 返回 false 时不加；max 限制个数。
		 */
		function TagInput(props) {
			const { value, defaultValue = [], onChange, placeholder, max, validate, size = "md", disabled, invalid, className, style, "aria-label": ariaLabel } = props;
			const t = useT();
			const [tags, setTags] = useControllable(value, defaultValue, onChange);
			const [text, setText] = useState("");
			const inputRef = useRef(null);
			const list = tags || [];
			const full = max != null && list.length >= max;
			const add = (raw) => {
				const v = raw.trim();
				if (!v || list.includes(v) || full) return false;
				if (validate && validate(v) === false) return false;
				setTags(list.concat(v));
				return true;
			};
			return h(
				"div",
				{ className: cx("qu-input qu-taginput", className), style, "data-size": size, "aria-invalid": invalid || undefined, "data-disabled": flag(disabled), onMouseDown: (e) => focusInner(e, inputRef) },
				// 标签跟着输入框的大小：默认大小的输入框里用默认大小的标签（22px，和输入行一样高；用户 12-11「标签有点小」）。
				list.map((tag) => h(Tag, { key: tag, size: size === "sm" ? "sm" : "md", onClose: disabled ? undefined : () => setTags(list.filter((x) => x !== tag)) }, tag)),
				h("input", {
					ref: inputRef,
					id: props.id,
					value: text,
					disabled: disabled || full,
					"aria-label": ariaLabel,
					placeholder: list.length ? "" : placeholder || t("tagPlaceholder"),
					onChange: (e) => {
						const v = e.target.value;
						if (/[,，\n]/.test(v)) {
							const parts = v.split(/[,，\n]/);
							const rest = parts.pop();
							let next = list.slice();
							for (const p of parts) {
								const x = p.trim();
								if (x && !next.includes(x) && (max == null || next.length < max) && !(validate && validate(x) === false)) next.push(x);
							}
							if (next.length !== list.length) setTags(next);
							setText(rest);
						} else setText(v);
					},
					onKeyDown: (e) => {
						if (composing(e)) return;
						if (e.key === "Enter") {
							e.preventDefault();
							if (add(text)) setText("");
						} else if (e.key === "Backspace" && !text && list.length) {
							setTags(list.slice(0, -1));
						}
					},
					onBlur: () => {
						if (text && add(text)) setText("");
					}
				})
			);
		}

		/* ------------------------------------------------------------ Carousel */

		/** 当前是否减少动效：就近的 data-qu-motion 优先，其次跟随系统。 */
		function reducedMotion(el) {
			const m = el && el.closest ? el.closest("[data-qu-motion]") : null;
			const v = m ? m.getAttribute("data-qu-motion") : null;
			if (v === "reduced") return true;
			if (v === "full") return false;
			return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
		}
		function modn(a, n) {
			return ((a % n) + n) % n;
		}

		/**
		 * 轮播。每个子元素一页，全部叠在同一个网格格子里（高度取最高的一页），用 transform 摆位置。
		 * 每页的位置用「相对当前页的序号 r」表示（0 = 当前，1 = 下一页，-1 = 上一页，拖动时带小数）：
		 *   slide：沿轴平移 r × 100%；
		 *   stack：r > 0 的牌叠在后面（往 peek 方向错开、略窄、变淡，最多露两张），r < 0 的牌往反方向离开并淡出。
		 * 翻页只是把每页从旧 r 动画到新 r；跨度太大（循环时绕到另一头）的直接跳过去，不从画面中间穿过。
		 */
		function Carousel(props) {
			const { children, index, defaultIndex = 0, onIndexChange, direction = "horizontal", effect = "slide", autoplay = false, interval = 4000, loop = false, indicator = true, arrows = false, height, peek, className, style, "aria-label": ariaLabel } = props;
			const t = useT();
			const items = React.Children.toArray(children);
			const n = items.length;
			const vertical = direction === "vertical";
			const stack = effect === "stack";
			const [raw, setIdx] = useControllable(index, defaultIndex, onIndexChange);
			const idx = n ? Math.min(Math.max(raw || 0, 0), n - 1) : 0;
			const loopOn = loop && n > 1;
			// 翻页时当前页往哪边走：slide 都是往负方向；竖向 stack 的牌往下离开，后面的牌在上面露出
			const nextSign = stack && vertical ? 1 : -1;
			const DUR = stack ? 420 : 360;
			const rootRef = useRef(null);
			const viewRef = useRef(null);
			const slideRefs = useRef([]);
			const cur = useRef([]);
			const shown = useRef(idx);
			const pendingDir = useRef(0);
			const settleTimer = useRef(0);
			const drag = useRef(null);
			const dragged = useRef(false);
			const idxRef = useRef(idx);
			idxRef.current = idx;
			const [hover, setHover] = useState(false);
			const [focusIn, setFocusIn] = useState(false);
			const [dragging, setDragging] = useState(false);
			const [tick, setTick] = useState(0);

			const restRel = (i, base) => {
				if (!loopOn) return i - base;
				const r = modn(i - base, n);
				if (stack) return r;
				return r > n / 2 ? r - n : r;
			};
			const layout = (base, p, force) => {
				const out = [];
				for (let i = 0; i < n; i++) out.push(force && force.i === i ? force.r : restRel(i, base));
				return out.map((r) => r - p);
			};
			// 拖动 / 拖回时：循环模式下把拖向那一侧的邻页摆到那一侧（两页循环时两边是同一页）
			const dragForce = (p) => {
				if (!loopOn || !p) return null;
				const s = p > 0 ? 1 : -1;
				if (!stack) return { i: modn(idx + s, n), r: s };
				return s < 0 ? { i: modn(idx - 1, n), r: -1 } : null;
			};
			const sizeOf = () => {
				const v = viewRef.current;
				return v ? (vertical ? v.clientHeight : v.clientWidth) || 1 : 1;
			};
			const styleFor = (r, size, peekPx) => {
				if (!stack) {
					const v = r * 100 + "%";
					return { transform: vertical ? "translate3d(0," + v + ",0)" : "translate3d(" + v + ",0,0)", opacity: "", zIndex: "" };
				}
				let off, scale, op, z;
				if (r >= 0) {
					const k = Math.min(r, 2);
					off = -nextSign * peekPx * k;
					scale = 1 - 0.05 * k;
					op = r <= 2 ? 1 - 0.3 * r : Math.max(0, 0.4 * (3 - r));
					z = 20 - Math.ceil(r);
				} else {
					const k = -r;
					off = nextSign * size * 0.6 * Math.min(k, 1);
					scale = 1;
					op = Math.max(0, 1 - 1.25 * k);
					z = 30;
				}
				const tr = vertical ? "translate3d(0," + off + "px,0)" : "translate3d(" + off + "px,0,0)";
				return { transform: tr + " scale(" + scale + ")", opacity: String(op), zIndex: String(z) };
			};
			const peekOf = () => (stack && rootRef.current ? parseFloat(getComputedStyle(rootRef.current).getPropertyValue("--qu-carousel-peek")) || 12 : 12);
			// 摆一页。parked：叠牌里已经翻过去的牌（r ≤ -1）停好后收回原位并隐藏，不再把滚动区域撑大
			const place = (el, r, size, peekPx, parked) => {
				if (parked) {
					el.style.transform = "none";
					el.style.opacity = "0";
					el.style.zIndex = "0";
					el.style.visibility = "hidden";
					el.setAttribute("data-parked", "");
				} else {
					const st = styleFor(r, size, peekPx);
					el.style.transform = st.transform;
					el.style.opacity = st.opacity;
					el.style.zIndex = st.zIndex;
					el.style.visibility = "";
					el.removeAttribute("data-parked");
				}
				// 叠在后面的牌（给样式用：比如只露出空白卡面）
				if (stack) el.toggleAttribute("data-behind", r > 0.5);
			};
			// mode：snap 直接到位；anim 跨度 ≤ 1.5 的动画过去，其余跳；drag 跟手；settle 动画结束后归位
			const paint = (to, mode) => {
				const size = sizeOf();
				const peekPx = peekOf();
				for (let i = 0; i < n; i++) {
					const el = slideRefs.current[i];
					if (!el) continue;
					const from = cur.current[i];
					const dist = from == null ? Infinity : Math.abs(from - to[i]);
					const anim = mode === "anim" && dist > 0.001 && dist <= 1.5;
					const fade = stack && (mode === "anim" || mode === "settle") && from != null && dist > 0.001;
					const parked = stack && (mode === "snap" || mode === "settle") && to[i] <= -0.999;
					el.style.transition = anim
						? "transform " + DUR + "ms var(--qu-ease-spring), opacity " + DUR + "ms var(--qu-ease)"
						: fade && !parked
						? "opacity " + DUR + "ms var(--qu-ease)"
						: "none";
					place(el, to[i], size, peekPx, parked);
					cur.current[i] = to[i];
				}
			};
			const settleLater = (base) => {
				clearTimeout(settleTimer.current);
				settleTimer.current = setTimeout(() => paint(layout(base, 0, null), "settle"), DUR + 40);
			};
			const move = (a, b, s) => {
				clearTimeout(settleTimer.current);
				shown.current = b;
				// 焦点在翻走的那页里时还给轮播本身，不要掉进 inert 的页
				const ae = typeof document !== "undefined" ? document.activeElement : null;
				const out = slideRefs.current[a];
				if (a !== b && out && ae && out.contains(ae) && rootRef.current) rootRef.current.focus({ preventScroll: true });
				if (reducedMotion(rootRef.current)) {
					paint(layout(b, 0, null), "snap");
					return;
				}
				const force = a === b ? null : stack ? (s > 0 ? { i: a, r: -1 } : null) : { i: a, r: -s };
				const to = layout(b, 0, force);
				const size = sizeOf();
				const peekPx = peekOf();
				let reflow = false;
				// 停好的牌先无动画摆回离开的位置，动画才有起点
				for (let i = 0; i < n; i++) {
					const el = slideRefs.current[i];
					if (el && el.hasAttribute("data-parked") && cur.current[i] != null) {
						el.style.transition = "none";
						place(el, cur.current[i], size, peekPx, false);
						reflow = true;
					}
				}
				const el = slideRefs.current[b];
				const f = cur.current[b];
				// 目标页要从 s 那一侧进来：不在那边（或离得太远）就先无动画摆过去
				if (a !== b && el && !(f != null && f * s > 0 && Math.abs(f) <= 1.5)) {
					el.style.transition = "none";
					place(el, s, size, peekPx, false);
					cur.current[b] = s;
					reflow = true;
				}
				if (reflow && viewRef.current) void viewRef.current.offsetWidth;
				paint(to, "anim");
				settleLater(b);
			};

			useLayoutEffect(() => {
				clearTimeout(settleTimer.current);
				cur.current = [];
				shown.current = idx;
				paint(layout(idx, 0, null), "snap");
			}, [n, loopOn, stack, vertical, peek]); // eslint-disable-line
			useLayoutEffect(() => {
				if (idx === shown.current) return;
				const a = shown.current;
				let s = pendingDir.current;
				pendingDir.current = 0;
				if (!s) {
					let d = idx - a;
					if (loopOn && Math.abs(d) > n / 2) d -= Math.sign(d) * n;
					s = d < 0 ? -1 : 1;
				}
				move(a, idx, s);
			}, [idx]); // eslint-disable-line
			useEffect(() => () => clearTimeout(settleTimer.current), []);

			const goTo = (b, s) => {
				if (n < 2 || b === idxRef.current) return;
				pendingDir.current = s || 0;
				setIdx(b);
			};
			const go = (dir) => {
				const i = idxRef.current;
				let b = i + dir;
				if (loopOn) b = modn(b, n);
				else if (b < 0 || b > n - 1) return;
				goTo(b, dir);
			};
			const goRef = useRef(go);
			goRef.current = go;

			// 触控板 / 滚轮：一次手势（中间停顿不超过 200ms）只翻一页；不循环时到头了把滚动让给页面
			useEffect(() => {
				const el = viewRef.current;
				if (!el || n < 2) return undefined;
				const w = { acc: 0, last: 0, used: false };
				function onWheel(e) {
					const ax = Math.abs(e.deltaX);
					const ay = Math.abs(e.deltaY);
					let main = vertical ? (ay >= ax ? e.deltaY : 0) : ax > ay ? e.deltaX : e.shiftKey ? e.deltaY : 0;
					if (!main) return;
					if (e.deltaMode === 1) main *= 16;
					const now = performance.now();
					if (now - w.last > 200) {
						w.acc = 0;
						w.used = false;
					}
					w.last = now;
					const dir = main > 0 ? 1 : -1;
					const i = idxRef.current;
					if (!w.used && !loopOn && ((dir > 0 && i >= n - 1) || (dir < 0 && i <= 0))) return;
					e.preventDefault();
					if (w.used) return;
					w.acc += main;
					if (Math.abs(w.acc) >= 40) {
						w.used = true;
						goRef.current(dir);
					}
				}
				el.addEventListener("wheel", onWheel, { passive: false });
				return () => el.removeEventListener("wheel", onWheel);
			}, [n, vertical, loopOn]);

			// 自动播放：悬停、焦点在里面、拖动中、页面隐藏、减少动效时不翻
			useEffect(() => {
				if (!autoplay || n < 2 || hover || focusIn || dragging) return undefined;
				const timer = setTimeout(() => {
					if (reducedMotion(rootRef.current) || (typeof document !== "undefined" && document.hidden)) {
						setTick((x) => x + 1);
						return;
					}
					if (loopOn) goRef.current(1);
					else if (idxRef.current >= n - 1) goTo(0, -1);
					else goRef.current(1);
				}, interval);
				return () => clearTimeout(timer);
			}, [autoplay, interval, n, hover, focusIn, dragging, idx, loopOn, tick]); // eslint-disable-line

			const onPointerDown = (e) => {
				dragged.current = false;
				if (n < 2 || e.button !== 0) return;
				if (e.target.closest && e.target.closest("input,textarea,select,[contenteditable],.qu-carousel-ctrl")) return;
				drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, on: false, p: 0, v: 0, lt: e.timeStamp, lm: 0 };
			};
			const onPointerMove = (e) => {
				const d = drag.current;
				if (!d || d.id !== e.pointerId) return;
				const dx = e.clientX - d.x;
				const dy = e.clientY - d.y;
				const main = vertical ? dy : dx;
				const cross = vertical ? dx : dy;
				if (!d.on) {
					if (Math.abs(main) < 6 && Math.abs(cross) < 6) return;
					if (Math.abs(cross) > Math.abs(main)) {
						drag.current = null;
						return;
					}
					d.on = true;
					try {
						e.currentTarget.setPointerCapture(e.pointerId);
					} catch (err) {
						/* 已经松开 */
					}
					clearTimeout(settleTimer.current);
					if (typeof getSelection === "function") getSelection().removeAllRanges();
					setDragging(true);
				}
				dragged.current = true;
				const size = sizeOf();
				let p = (main * nextSign) / size;
				if (!loopOn && ((p > 0 && idx >= n - 1) || (p < 0 && idx <= 0))) p *= 0.3;
				p = Math.max(-1, Math.min(1, p));
				const dt = e.timeStamp - d.lt;
				if (dt > 0) d.v = d.v * 0.4 + (((main - d.lm) * nextSign) / dt) * 0.6;
				d.lt = e.timeStamp;
				d.lm = main;
				d.p = p;
				paint(layout(idx, p, dragForce(p)), "drag");
			};
			const onPointerEnd = (e) => {
				const d = drag.current;
				if (!d || d.id !== e.pointerId) return;
				drag.current = null;
				if (!d.on) return;
				setDragging(false);
				const px = d.p * sizeOf();
				let dir = 0;
				if (e.type !== "pointercancel") {
					if (d.p > 0.2 || (d.v > 0.3 && px > 20)) dir = 1;
					else if (d.p < -0.2 || (d.v < -0.3 && px < -20)) dir = -1;
				}
				const b = loopOn ? modn(idx + dir, n) : idx + dir;
				if (dir && b >= 0 && b < n) {
					goTo(b, dir);
					return;
				}
				// 拖回原位
				if (reducedMotion(rootRef.current)) paint(layout(idx, 0, null), "snap");
				else {
					paint(layout(idx, 0, dragForce(d.p)), "anim");
					settleLater(idx);
				}
			};

			const prevKey = vertical ? "ArrowUp" : "ArrowLeft";
			const nextKey = vertical ? "ArrowDown" : "ArrowRight";
			const atStart = !loopOn && idx <= 0;
			const atEnd = !loopOn && idx >= n - 1;
			const arrow = (dir) =>
				h(
					"button",
					{
						type: "button",
						className: "qu-carousel-arrow qu-carousel-ctrl",
						"data-dir": dir < 0 ? "prev" : "next",
						"aria-label": t(dir < 0 ? "prevSlide" : "nextSlide"),
						"aria-disabled": (dir < 0 ? atStart : atEnd) || undefined,
						onClick: () => go(dir)
					},
					h(dir < 0 ? (vertical ? Icons.ChevronUp : Icons.ChevronLeft) : vertical ? Icons.ChevronDown : Icons.ChevronRight)
				);
			return h(
				"div",
				{
					ref: rootRef,
					className: cx("qu-carousel", className),
					style: peek != null ? Object.assign({ "--qu-carousel-peek": peek + "px" }, style) : style,
					role: "region",
					"aria-roledescription": t("carousel"),
					"aria-label": ariaLabel,
					tabIndex: 0,
					"data-direction": vertical ? "vertical" : "horizontal",
					"data-effect": stack ? "stack" : "slide",
					"data-dragging": flag(dragging),
					// 触屏拖完不会有 click，标记留着会吞掉下一次点击（比如圆点）；每次按下先清掉
					onPointerDownCapture: () => {
						dragged.current = false;
					},
					onPointerEnter: (e) => e.pointerType === "mouse" && setHover(true),
					onPointerLeave: (e) => e.pointerType === "mouse" && setHover(false),
					onFocus: () => setFocusIn(true),
					onBlur: (e) => {
						if (!rootRef.current || !rootRef.current.contains(e.relatedTarget)) setFocusIn(false);
					},
					onClickCapture: (e) => {
						if (dragged.current) {
							dragged.current = false;
							e.stopPropagation();
							e.preventDefault();
						}
					},
					onKeyDown: (e) => {
						if (e.defaultPrevented) return;
						if (e.target !== rootRef.current && !(e.target.closest && e.target.closest(".qu-carousel-ctrl"))) return;
						if (e.key === nextKey) (e.preventDefault(), go(1));
						else if (e.key === prevKey) (e.preventDefault(), go(-1));
						else if (e.key === "Home") (e.preventDefault(), goTo(0));
						else if (e.key === "End") (e.preventDefault(), goTo(n - 1));
					}
				},
				h(
					"div",
					{
						ref: viewRef,
						className: "qu-carousel-view",
						style: height != null ? { height } : undefined,
						"aria-live": autoplay ? "off" : "polite",
						onPointerDown,
						onPointerMove,
						onPointerUp: onPointerEnd,
						onPointerCancel: onPointerEnd,
						onDragStart: (e) => e.preventDefault()
					},
					items.map((el, i) =>
						h(
							"div",
							{
								key: "s" + i,
								ref: (node) => (slideRefs.current[i] = node),
								className: "qu-carousel-slide",
								role: "group",
								"aria-roledescription": t("slideRole"),
								"aria-label": t("slide", { i: i + 1, n }),
								"aria-hidden": i !== idx ? true : undefined,
								inert: i !== idx ? "" : undefined
							},
							el
						)
					),
					arrows && n > 1 ? arrow(-1) : null,
					arrows && n > 1 ? arrow(1) : null
				),
				indicator && n > 1
					? h(
							"div",
							{ className: "qu-carousel-dots", "aria-hidden": true },
							items.map((_, i) =>
								h("button", { key: i, type: "button", tabIndex: -1, className: "qu-carousel-dot qu-carousel-ctrl", "data-active": flag(i === idx), onClick: () => goTo(i) })
							)
					  )
					: null
			);
		}

		/* ------------------------------------------------------------ WhatsNew */

		/**
		 * 新功能介绍：Dialog + 竖向叠牌 Carousel。items: [{ media, version, title, body }]。
		 * 卡片右侧一上一下两个圆按钮翻页，↑ ↓（← →、PageUp / PageDown）也能翻；右上角关闭。
		 */
		function WhatsNew(props) {
			const t = useT();
			const { open, onClose, width = 640, className } = props;
			return h(
				Dialog,
				{
					open,
					onClose,
					closable: false,
					dismissible: false,
					palette: props.palette,
					mode: props.mode,
					className: cx("qu-whatsnew", className),
					scrimClassName: "qu-whatsnew-scrim",
					width: "calc(" + (typeof width === "number" ? width + "px" : width) + " + 2 * var(--qu-whatsnew-gutter))",
					"aria-label": props["aria-label"] || t("whatsNew"),
					initialFocus: ".qu-carousel"
				},
				h(WhatsNewDeck, { items: props.items || [], index: props.index, defaultIndex: props.defaultIndex, onIndexChange: props.onIndexChange, onClose })
			);
		}
		/** 放在 Dialog 里面：每次打开都重新挂载，非受控时从 defaultIndex 开始。 */
		function WhatsNewDeck(props) {
			const t = useT();
			const { items, index, defaultIndex = 0, onIndexChange, onClose } = props;
			const [raw, setCur] = useControllable(index, defaultIndex, onIndexChange);
			const n = items.length;
			const i = n ? Math.min(Math.max(raw || 0, 0), n - 1) : 0;
			const go = (d) => {
				const j = i + d;
				if (j >= 0 && j < n) setCur(j);
			};
			// 最后一张时「下一张」换成关闭（有 onClose 时）：翻到底顺手就关，不用再去找右上角
			const nav = (d) => {
				const done = d > 0 && i >= n - 1 && !!onClose;
				return h(
					"button",
					{
						type: "button",
						className: "qu-whatsnew-nav-btn",
						"data-action": done ? "close" : undefined,
						"aria-label": t(done ? "close" : d < 0 ? "prevSlide" : "nextSlide"),
						"aria-disabled": (!done && (d < 0 ? i <= 0 : i >= n - 1)) || undefined,
						onClick: () => (done ? onClose() : go(d))
					},
					h(done ? Icons.Close : d < 0 ? Icons.ChevronUp : Icons.ChevronDown)
				);
			};
			return h(
				"div",
				{
					className: "qu-whatsnew-wrap",
					onKeyDown: (e) => {
						// 焦点在卡片内容里（句中选择、链接、输入框）时方向键归它们，不翻页
						if (e.defaultPrevented || (e.target.closest && e.target.closest(".qu-carousel-slide"))) return;
						if (e.key === "ArrowDown" || e.key === "ArrowRight" || e.key === "PageDown") (e.preventDefault(), go(1));
						else if (e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "PageUp") (e.preventDefault(), go(-1));
					}
				},
				h(
					Carousel,
					{ direction: "vertical", effect: "stack", index: i, onIndexChange: setCur, indicator: false, "aria-label": t("whatsNew") },
					items.map((it, k) =>
						h(
							"article",
							{ key: k, className: "qu-whatsnew-card" },
							it.media ? h("div", { className: "qu-whatsnew-media" }, it.media) : null,
							h(
								"div",
								{ className: "qu-whatsnew-text" },
								it.version ? h("div", { className: "qu-whatsnew-version" }, it.version) : null,
								it.title ? h("h3", { className: "qu-whatsnew-title" }, it.title) : null,
								it.body ? h("div", { className: "qu-whatsnew-body" }, it.body) : null
							)
						)
					)
				),
				onClose ? h(Button, { variant: "ghost", size: "sm", icon: h(Icons.Close), "aria-label": t("close"), className: "qu-whatsnew-close", onClick: onClose }) : null,
				n > 1 ? h("div", { className: "qu-whatsnew-nav" }, nav(-1), nav(1)) : null
			);
		}

		/* ------------------------------------------------------------ Drawer / Sheet */

		/**
		 * 侧滑面板。side: right（默认）| left | bottom（手机上的底部弹出）。
		 * width 只对左右生效；bottom 时高度随内容，最高 85vh。
		 * gap-global：
		 *   phoneSide  手机上（触屏为主 + 窄屏）改从哪边出，默认 "bottom"；给 false 就始终按 side
		 *   zIndex     见 Dialog
		 * 从底部出时顶上有抓手，按住抓手 / 标题栏往下拖超过一段（或快速下滑）就关上（要有 onClose）。
		 */
		const PHONE_QUERY = "(pointer: coarse) and (max-width: 640px)";
		function useMediaQuery(query) {
			const get = () => typeof matchMedia === "function" && !!query && matchMedia(query).matches;
			const [match, setMatch] = useState(get);
			useEffect(() => {
				if (typeof matchMedia !== "function" || !query) return undefined;
				const mq = matchMedia(query);
				const f = () => setMatch(mq.matches);
				f();
				if (mq.addEventListener) mq.addEventListener("change", f);
				else mq.addListener(f);
				return () => (mq.removeEventListener ? mq.removeEventListener("change", f) : mq.removeListener(f));
			}, [query]);
			return match;
		}
		/** 底部面板往下拖关闭。返回挂在抓手 / 标题栏上的 pointer 事件。 */
		function useSwipeClose(enabled, panelRef, onClose) {
			const drag = useRef(null);
			const closeRef = useRef(onClose);
			closeRef.current = onClose;
			const reset = (el) => {
				el.style.transform = "";
				el.style.transition = "";
				el.removeAttribute("data-dragging");
			};
			if (!enabled) return {};
			return {
				onPointerDown: (e) => {
					if (e.button !== 0 || (e.target.closest && e.target.closest("button,a,input,textarea,select,[role=button]"))) return;
					const el = panelRef.current;
					if (!el) return;
					drag.current = { id: e.pointerId, y: e.clientY, t: performance.now(), dy: 0 };
					try {
						e.currentTarget.setPointerCapture(e.pointerId);
					} catch (err) {
						/* 不支持就不抓 */
					}
				},
				onPointerMove: (e) => {
					const d = drag.current;
					const el = panelRef.current;
					if (!d || d.id !== e.pointerId || !el) return;
					d.dy = Math.max(0, e.clientY - d.y);
					el.setAttribute("data-dragging", "");
					el.style.transition = "none";
					el.style.transform = "translateY(" + d.dy + "px)";
				},
				onPointerUp: (e) => {
					const d = drag.current;
					const el = panelRef.current;
					drag.current = null;
					if (!d || d.id !== e.pointerId || !el) return;
					const v = d.dy / Math.max(1, performance.now() - d.t);
					const far = d.dy > Math.min(120, el.offsetHeight * 0.3) || (v > 0.6 && d.dy > 24);
					if (far && closeRef.current) {
						// 留着拖到的位置：退场动画没写 from，会从这里接着滑下去
						el.style.transition = "";
						el.removeAttribute("data-dragging");
						closeRef.current();
						// 调用方没真关（比如正忙）：弹回去
						setTimeout(() => {
							const scrim = el.parentElement;
							if (el.isConnected && !(scrim && scrim.getAttribute("data-state") === "closed")) {
								el.style.transition = "transform 220ms var(--qu-ease-spring)";
								el.style.transform = "";
								setTimeout(() => el.isConnected && reset(el), 260);
							}
						}, 80);
						return;
					}
					el.style.transition = reducedMotion(el) ? "none" : "transform 220ms var(--qu-ease-spring)";
					el.style.transform = "";
					el.removeAttribute("data-dragging");
					setTimeout(() => el.isConnected && !el.hasAttribute("data-dragging") && reset(el), 260);
				},
				onPointerCancel: () => {
					drag.current = null;
					if (panelRef.current) reset(panelRef.current);
				}
			};
		}
		/** 手机模式下换成 bridge.Drawer（移动端底部面板）。 */
		function Drawer(props) {
			const phone = usePhoneMode();
			return phone && phone.Drawer ? h(phone.Drawer, props) : h(DeskDrawer, props);
		}
		function DeskDrawer(props) {
			const { open, onClose, initialFocus } = props;
			const { title, children, footer, side: sideProp = "right", phoneSide = "bottom", width = 420, closable = true, className, zIndex } = useFrozen(open, props);
			const t = useT();
			const ref = useRef(null);
			const titleId = useId();
			const layerTheme = useLayerTheme(props);
			const scrimRef = useRef(null);
			const phone = useMediaQuery(phoneSide ? PHONE_QUERY : null);
			const side = phone && phoneSide ? phoneSide : sideProp;
			useModal(open, ref, onClose, initialFocus);
			const scrimStyle = useLayerZ(open, zIndex);
			const swipe = useSwipeClose(side === "bottom" && !!onClose && open, ref, onClose);
			const pres = usePresence(open, scrimRef);
			if (!pres.mounted) return null;
			return portal(
				h(
					"div",
					Object.assign(layerTheme, {
						ref: scrimRef,
						"data-state": pres.state,
						inert: pres.state === "closed" ? "" : undefined,
						className: "qu-scrim qu-drawer-scrim qu-scope",
						"data-side": side,
						style: scrimStyle,
						onMouseDown: (e) => {
							if (e.target === e.currentTarget && onClose) onClose();
						}
					}),
					h(
						"div",
						{
							ref,
							role: "dialog",
							"aria-modal": true,
							"aria-labelledby": title ? titleId : undefined,
							tabIndex: -1,
							className: cx("qu-drawer", className),
							"data-side": side,
							style: side !== "bottom" ? { "--qu-drawer-w": typeof width === "number" ? width + "px" : width } : undefined
						},
						side === "bottom" ? h("div", Object.assign({ className: "qu-drawer-grip", "aria-hidden": true }, swipe)) : null,
						title || closable
							? h(
									"div",
									Object.assign({ className: "qu-drawer-head" }, side === "bottom" ? swipe : null),
									h("h2", { id: titleId, className: "qu-drawer-title" }, title),
									closable && onClose ? h(Button, { variant: "ghost", size: "sm", icon: h(Icons.Close), "aria-label": t("close"), onClick: onClose }) : null
							  )
							: null,
						h("div", { className: "qu-drawer-body" }, children),
						footer ? h("div", { className: "qu-drawer-foot" }, footer) : null
					)
				)
			);
		}

		/* ------------------------------------------------------------ 内置主题 / ThemePicker */

		/** 内置主题色（顺序即设置页里的顺序；第一个是默认）。颜色只用于色块展示，真正的值在 tokens.css。 */
		const PALETTES = [
			{ value: "cocoa", light: "#96502c", dark: "#e0a07a" },
			{ value: "blue", light: "#165dff", dark: "#3c7eff" },
			{ value: "ink", light: "#1c1c1f", dark: "#ececef" },
			{ value: "sandal", light: "#a34a44", dark: "#d9938a" },
			{ value: "iris", light: "#5b5bd6", dark: "#8b8cf5" },
			{ value: "plum", light: "#7b3f9e", dark: "#c79be0" },
			{ value: "pink", light: "#cc2f6e", dark: "#f47aa6" },
			{ value: "amber", light: "#9a6700", dark: "#f5c043" },
			{ value: "cyan", light: "#0a7ea4", dark: "#4cc3e6" },
			{ value: "green", light: "#15803d", dark: "#4cc38a" }
		];
		const DEFAULT_PALETTE = "cocoa";

		/** 外观设置里的主题色色块。value / onChange 是主题 key；palettes 可传子集。 */
		function ThemePicker(props) {
			const { value = DEFAULT_PALETTE, onChange, palettes = PALETTES, mode, size = 28, className } = props;
			const t = useT();
			const refs = useRef([]);
			const theme = useTheme();
			const dark = (mode || theme.mode) === "dark";
			const move = (i, d) => {
				const n = palettes.length;
				const j = (i + d + n) % n;
				if (onChange) onChange(palettes[j].value);
				if (refs.current[j]) refs.current[j].focus();
			};
			return h(
				"div",
				{ role: "radiogroup", "aria-label": t("themeColor"), className: cx("qu-theme-picker", className), style: { "--qu-swatch": size + "px" } },
				palettes.map((p, i) => {
					const name = p.label || t("palette." + p.value);
					return h(
						Tooltip,
						{ key: p.value, content: name, delay: 200 },
						h(
							"button",
							{
								ref: (el) => (refs.current[i] = el),
								type: "button",
								role: "radio",
								"aria-checked": p.value === value,
								"aria-label": name,
								tabIndex: p.value === value ? 0 : -1,
								className: "qu-swatch",
								style: { "--qu-swatch-c": dark ? p.dark : p.light },
								onClick: () => onChange && onChange(p.value),
								onKeyDown: (e) => {
									if (e.key === "ArrowRight" || e.key === "ArrowDown") {
										e.preventDefault();
										move(i, 1);
									} else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
										e.preventDefault();
										move(i, -1);
									}
								}
							},
							p.value === value ? h(Icons.Check) : null
						)
					);
				})
			);
		}

		/**
		 * 外观设置里的主题色卡片：每个色板一张迷你窗口缩略图（顶部一条主色粗线 + 一条灰线，下面一张内卡片里两条灰线，
		 * 整体是该色板的浅底，跟着当前明暗），右上角单选圈，下面居中写色板名。一行排不下就换行。
		 * radiogroup：方向键换选中（并聚焦），Tab 只停在选中的那张。value / onChange 是主题 key；palettes 可传子集。
		 */
		function PaletteCards(props) {
			const { value = DEFAULT_PALETTE, onChange, palettes = PALETTES, mode, className, "aria-label": ariaLabel } = props;
			const t = useT();
			const refs = useRef([]);
			const theme = useTheme();
			const dark = (mode || theme.mode) === "dark";
			const move = (i, d) => {
				const n = palettes.length;
				const j = (i + d + n) % n;
				if (onChange) onChange(palettes[j].value);
				if (refs.current[j]) refs.current[j].focus();
			};
			return h(
				"div",
				{ role: "radiogroup", "aria-label": ariaLabel || t("themeColor"), className: cx("qu-pcards", className) },
				palettes.map((p, i) => {
					const name = p.label || t("palette." + p.value);
					const on = p.value === value;
					return h(
						"button",
						{
							key: p.value,
							ref: (el) => (refs.current[i] = el),
							type: "button",
							role: "radio",
							"aria-checked": on,
							tabIndex: on ? 0 : -1,
							className: "qu-pcard",
							style: { "--qu-pc": dark ? p.dark : p.light },
							onClick: () => onChange && onChange(p.value),
							onKeyDown: (e) => {
								if (e.key === "ArrowRight" || e.key === "ArrowDown") {
									e.preventDefault();
									move(i, 1);
								} else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
									e.preventDefault();
									move(i, -1);
								}
							}
						},
						h(
							"span",
							{ className: "qu-pcard-thumb", "aria-hidden": true },
							h("span", { className: "qu-pcard-bar" }),
							h("span", { className: "qu-pcard-line" }),
							h("span", { className: "qu-pcard-inner" }, h("span", { className: "qu-pcard-line" }), h("span", { className: "qu-pcard-line" })),
							h("span", { className: "qu-pcard-radio" })
						),
						h("span", { className: "qu-pcard-name" }, name)
					);
				})
			);
		}

		/** 外观里的明暗：light | dark | system。 */
		function ModePicker(props) {
			const t = useT();
			const { value = "system", onChange, size = "sm" } = props;
			return h(Segmented, {
				size,
				value,
				onChange,
				"aria-label": t("mode"),
				options: [
					{ value: "light", label: t("mode.light") },
					{ value: "dark", label: t("mode.dark") },
					{ value: "system", label: t("mode.system") }
				]
			});
		}

		/** 把外观设置应用到元素上（默认 <html>）：palette、mode（light | dark | system，system 跟随系统并监听）、motion（system | reduced | full）。返回取消监听的函数。 */
		function applyAppearance(opts) {
			const o = opts || {};
			const el = o.element || document.documentElement;
			const palette = PALETTES.some((p) => p.value === o.palette) ? o.palette : DEFAULT_PALETTE;
			el.setAttribute("data-qu-palette", palette);
			if (o.motion === "reduced" || o.motion === "full") el.setAttribute("data-qu-motion", o.motion);
			else el.removeAttribute("data-qu-motion");
			const mq = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
			const set = () => el.setAttribute("data-qu-mode", o.mode === "dark" || (o.mode !== "light" && mq && mq.matches) ? "dark" : "light");
			set();
			if (o.mode !== "light" && o.mode !== "dark" && mq) {
				mq.addEventListener("change", set);
				return () => mq.removeEventListener("change", set);
			}
			return () => {};
		}

		/* ------------------------------------------------------------ Presence */

		/**
		 * 给任意元素加进场 / 退场：h(Presence, { show }, h("div", { className: "qu-anim-fade" }, …))
		 * 子元素会拿到 data-state="open" | "closed"；配合 qu-anim-fade / qu-anim-scale / qu-anim-slide-up，
		 * 或自己写 [data-state="closed"] 的退场动画。children 也可以是 (state) => 元素。
		 */
		function Presence(props) {
			const ref = useRef(null);
			const pres = usePresence(props.show, ref);
			if (!pres.mounted) return null;
			const child = typeof props.children === "function" ? props.children(pres.state) : React.Children.only(props.children);
			return React.cloneElement(child, {
				ref: (el) => {
					ref.current = el;
					setRef(child.ref, el);
				},
				"data-state": pres.state
			});
		}

		/** 动效：system（跟随系统「减少动态效果」）| reduced | full。 */
		function MotionPicker(props) {
			const t = useT();
			const { value = "system", onChange, size = "sm" } = props;
			return h(Segmented, {
				size,
				value,
				onChange,
				"aria-label": t("motion"),
				options: [
					{ value: "system", label: t("mode.system") },
					{ value: "reduced", label: t("motion.reduced") },
					{ value: "full", label: t("motion.full") }
				]
			});
		}

		/* ------------------------------------------------------------ Theme root */

		/** 包住一块界面并给它主题。palette: cocoa | blue | ink | sandal | iris | plum | pink | amber | cyan | green；mode: light | dark */
		function ThemeRoot(props) {
			const { children, className, style, as = "div" } = props;
			const parent = useTheme();
			// 两个属性总是一起写：没给的那个沿用外层，避免一半继承一半覆盖
			const value = useMemo(() => ({ palette: props.palette || parent.palette || DEFAULT_PALETTE, mode: props.mode || parent.mode || "light" }), [props.palette, props.mode, parent.palette, parent.mode]);
			return h(ThemeContext.Provider, { value }, h(as, { className: cx("qu-scope", className), style, "data-qu-palette": value.palette, "data-qu-mode": value.mode }, children));
		}

		/* ------------------------------------------------------------ gap-global：DOM 版（非 React 页面用） */

		/**
		 * 给 dsh 自己的页面（不在本插件 React 树里）用：直接造 DOM 节点，类名和属性与 React 组件一致，样式自动对上。
		 *   dom.icon("ChevronLeft") → <svg>（Icons 里的名字）
		 *   dom.button({ variant, size, icon, iconRight, label, ariaLabel, title, onClick, disabled, round, block, className }) → <button>
		 * icon / iconRight 可以是 Icons 里的名字、Node，或 SVG 字符串。返回的按钮带 update(partial) 改文字 / 状态。
		 */
		const SVG_NS = "http://www.w3.org/2000/svg";
		function domIcon(name) {
			const C = typeof name === "function" ? name : Icons[name];
			if (!C || !C.paths || typeof document === "undefined") return null;
			const svg = document.createElementNS(SVG_NS, "svg");
			const vb = C.vb || 16;
			const attrs = { viewBox: C.box || "0 0 " + vb + " " + vb, width: 16, height: 16, fill: "none", stroke: "currentColor", "stroke-width": C.sw, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" };
			for (const k in attrs) svg.setAttribute(k, String(attrs[k]));
			C.paths.forEach((d) => {
				const tag = typeof d === "string" ? "path" : d[0];
				const el = document.createElementNS(SVG_NS, tag);
				const a = typeof d === "string" ? { d } : d[1];
				for (const k in a) el.setAttribute(k === "strokeWidth" ? "stroke-width" : k, String(a[k]));
				svg.appendChild(el);
			});
			return svg;
		}
		/**
		 * Icons 里一个图标的 SVG 文本（和 React 版同一份路径）。给 CSS 用：比如 mask-image 画到伪元素上，
		 * 别人画的元素（dsh 的设置行）塞不进图标节点时用。dom.iconMask(name) 直接给 `url("data:…")`。
		 * 颜色是 currentColor（当遮罩用时只看形状）。名字不对返回空串。
		 */
		function iconSvg(name) {
			const C = typeof name === "function" ? name : Icons[name];
			if (!C || !C.paths) return "";
			const vb = C.vb || 16;
			const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
			const attr = (k, v) => " " + (k === "strokeWidth" ? "stroke-width" : k) + '="' + esc(v) + '"';
			let out = '<svg xmlns="' + SVG_NS + '" viewBox="' + (C.box || "0 0 " + vb + " " + vb) + '" width="16" height="16" fill="none" stroke="currentColor" stroke-width="' + C.sw + '" stroke-linecap="round" stroke-linejoin="round">';
			C.paths.forEach((d) => {
				const tag = typeof d === "string" ? "path" : d[0];
				const a = typeof d === "string" ? { d } : d[1];
				out += "<" + tag;
				for (const k in a) out += attr(k, a[k]);
				out += "/>";
			});
			return out + "</svg>";
		}
		function iconMask(name) {
			const svg = iconSvg(name);
			return svg ? 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")' : "";
		}
		function domIconNode(ic) {
			if (ic == null || ic === false) return null;
			if (typeof Node !== "undefined" && ic instanceof Node) return ic;
			if (typeof ic === "string" && /^\s*</.test(ic)) {
				const wrap = document.createElement("span");
				wrap.innerHTML = ic.trim();
				return wrap.firstElementChild;
			}
			return domIcon(ic);
		}
		function domButton(opts) {
			const btn = document.createElement("button");
			btn.type = "button";
			let o = {};
			let handler = null;
			btn.addEventListener("click", (e) => {
				if (handler && !btn.disabled) handler(e);
			});
			btn.update = (next) => {
				o = Object.assign({}, o, next);
				const { variant = "secondary", size = "md", icon: ic, iconRight, label, ariaLabel, title, onClick, disabled, round, block, className } = o;
				const hasLabel = label != null && label !== "" && label !== false;
				btn.className = cx("qu-btn", className);
				btn.dataset.variant = variant;
				btn.dataset.size = size;
				const set = (k, on) => (on ? btn.setAttribute(k, "") : btn.removeAttribute(k));
				set("data-icon-only", !!ic && !hasLabel);
				set("data-round", !!round);
				set("data-block", !!block);
				btn.disabled = !!disabled;
				if (ariaLabel) btn.setAttribute("aria-label", ariaLabel);
				else btn.removeAttribute("aria-label");
				if (title) btn.title = title;
				else btn.removeAttribute("title");
				handler = onClick || null;
				btn.textContent = "";
				const left = domIconNode(ic);
				if (left) btn.appendChild(left);
				if (hasLabel) {
					const span = document.createElement("span");
					span.textContent = String(label);
					btn.appendChild(span);
				}
				const right = domIconNode(iconRight);
				if (right) btn.appendChild(right);
				return btn;
			};
			return btn.update(opts || {});
		}
		const dom = { button: domButton, icon: domIcon, iconSvg, iconMask };

		return {
			version: "0.10.2",
			addDicts,
			/** 给移动端组件库 / 扩展组件用的内部工具，插件不要直接用。 */
			_internal: { useFrozen, cx, flag, portal, setRef, composing, animMs, useControllable, useDismiss, usePlacement, useRoving, useListbox, useModal, reducedMotion, useLayerTheme, useTheme, themeAttr, trapTab, tabbables, useSlider, menuItems, actionableItems, diffKind },
			Presence,
			usePresence,
			MotionPicker,
			useTheme,
			LOCALE_NS,
			DICTS,
			setLocale,
			setTranslator,
			refreshLocale,
			getLocale,
			useT,
			Icons,
			PhoneModeContext,
			setPhoneMode,
			usePhoneMode,
			cx,
			toast,
			dismissToast,
			Button,
			IconButton,
			ButtonGroup,
			Feature,
			FeatureGrid,
			Input,
			SearchInput,
			Textarea,
			ResizeHandle,
			Field,
			Select,
			InlineSelect,
			Dropdown,
			SplitButton,
			Popover,
			Switch,
			SwitchField,
			Checkbox,
			RadioGroup,
			Segmented,
			Tabs,
			Card,
			SectionTitle,
			SettingsGroup,
			SettingsRow,
			PageHeader,
			Tag,
			Badge,
			Status,
			Notice,
			Dialog,
			ConfirmDialog,
			Tooltip,
			ToastHost,
			Progress,
			Skeleton,
			ShimmerText,
			Slider,
			Avatar,
			AvatarStack,
			Kbd,
			Divider,
			List,
			ListItem,
			Empty,
			Spinner,
			Loading,
			ThemeRoot,
			Link,
			Banner,
			CopyButton,
			copyText,
			Code,
			CodeBlock,
			Disclosure,
			Collapse,
			Steps,
			Timeline,
			Descriptions,
			FileCard,
			fileKind,
			formatSize,
			Dropzone,
			ContextMenu,
			Combobox,
			TagInput,
			Drawer,
			Carousel,
			WhatsNew,
			PALETTES,
			DEFAULT_PALETTE,
			ThemePicker,
			PaletteCards,
			ModePicker,
			applyAppearance,
			// gap-global
			dom,
			selectText,
			// gap-form
			RadioCards,
			AvatarPicker,
			// gap-layout
			HeroHeader,
			PageArt,
			PAGE_ART_KINDS,
			NavRow,
			NavSection,
			Table,
			Breadcrumb,
			Markdown,
			// gap-menu
			ActionSheet,
			Coachmark,
			updateToast
		};
	}

	/* ------------------------------------------------------------ skin */

	/**
	 * 外观套用：把 qiao-ui 某个外观的整套规则（含悬停、按下、展开、禁用……）换到别人的选择器上，
	 * 给我们拿不到组件、只能改外形的元素用（dsh 画的输入框按钮、气泡、过程行）。
	 *
	 *   const css = ui.skin.css("button", "[data-composer-card] button[aria-busy]", { variant: "secondary", size: "toolbar", iconOnly: true, tone: "primary" });
	 *
	 * 规则不另写：直接从 components.css 里挑出对应类（如 .qu-btn[data-variant="secondary"]）的规则，
	 * 只换选择器。所以改了 components.css，套用的地方跟着变。挑的时候只认「锚点 + 状态」：
	 * 伪类（:hover、:not(…)）、伪元素、[aria-*]、[disabled]、[open]，以及不含 .qu- 和 [data- 的后代（如 svg）；
	 * 带别的 data-* 的（[data-loading]、别的尺寸）和内部结构类都不带上。
	 *
	 * 选项都可省；base: false 只出选项那几层（比如计划模式时只给输入卡加青色：
	 *   ui.skin.css("composer", CARD + ":has([data-plan=on])", { base: false, tone: "teal" })）。
	 * 名字、选项值写错会直接抛错（挑不出规则），不会悄悄出空样式。
	 */
	const SKINS = {
		button: {
			base: [".qu-btn"],
			defaults: { variant: "secondary", size: "md" },
			opts: {
				size: (v) => ['.qu-btn[data-size="' + v + '"]'],
				iconOnly: (on, o) => (on ? [".qu-btn[data-icon-only]", '.qu-btn[data-icon-only][data-size="' + (o.size || "md") + '"]'] : []),
				variant: (v) => ['.qu-btn[data-variant="' + v + '"]'],
				tone: (v) => ['.qu-btn[data-tone="' + v + '"]'],
				round: (on) => (on ? [".qu-btn[data-round]"] : [])
			}
		},
		composer: { base: [".qu-composer"], opts: { tone: (v) => ['.qu-composer[data-tone="' + v + '"]'] } },
		"composer-body": { base: [".qu-composer-body"] },
		editable: { base: [".qu-editable"] },
		"editable-placeholder": { base: [".qu-editable-placeholder"] },
		bubble: { base: [".qu-bubble"] },
		"activity-row": { base: [".qu-activity-row"], opts: { tone: (v) => ['.qu-activity-row[data-tone="' + v + '"]'] } },
		"activity-guide": { base: [".qu-activity-guide"] },
		// 设置行（SettingsRow 的 .qu-row 及其各部分）：给 dsh 自己画的设置行套。divider 只出「下一行顶上一条线」那条
		// （.qu-row + .qu-row），配 base: false 套在「上面还有行」的元素上。
		"settings-row": {
			base: [".qu-row"],
			opts: {
				stacked: (on) => (on ? [".qu-row[data-stacked]"] : []),
				divider: (on) => (on ? [".qu-row + .qu-row"] : [])
			}
		},
		"settings-row-text": { base: [".qu-row-text"] },
		// 小节标题（SectionTitle 的标题那一行字）
		"section-title": { base: [".qu-section-title"] },
		"settings-row-title": { base: [".qu-row-title"] },
		"settings-row-desc": { base: [".qu-row-desc"] },
		"settings-row-control": {
			base: [".qu-row-control"],
			opts: {
				stacked: (on) => (on ? [".qu-row[data-stacked] > .qu-row-control"] : []),
				// 行左边有图标时，另起一行的控件和文字对齐（让出图标那一格）
				icon: (on) => (on ? [".qu-row[data-stacked] > .qu-row-icon ~ .qu-row-control"] : [])
			}
		},
		// 行左边的图标小方块（.qu-row-icon）：可以套在伪元素上（图标形状用 dom.iconMask 画进去）
		// withDesc：有说明的行里图标对着标题那一行（套在「有说明的行」的图标上）
		"settings-row-icon": { base: [".qu-row-icon"], opts: { withDesc: (on) => (on ? [".qu-row:has(> .qu-row-text > .qu-row-desc) > .qu-row-icon"] : []) } },
		// 设置卡片的框（SettingsGroup 里装行的那一层）
		"settings-box": { base: [".qu-settings-box"] },
		// 卡片（Card 的外框）：interactive 是可点卡片的悬停，selected 是选中（淡主题色边 + 很淡的主题色底），都套在对应状态的元素上
		card: {
			base: [".qu-card"],
			opts: {
				interactive: (on) => (on ? [".qu-card[data-interactive]"] : []),
				selected: (on) => (on ? [".qu-card[data-selected]", ".qu-card[data-interactive][data-selected]"] : [])
			}
		},
		// 标签（Tag）：tone、size、outline、round
		tag: {
			base: [".qu-tag"],
			opts: {
				tone: (v) => ['.qu-tag[data-tone="' + v + '"]'],
				size: (v) => ['.qu-tag[data-size="' + v + '"]'],
				outline: (on) => (on ? [".qu-tag[data-outline]"] : []),
				round: (on) => (on ? [".qu-tag[data-round]"] : [])
			}
		},
		// 输入框（.qu-input 那一层；里面的 <input> 跟着走）
		input: { base: [".qu-input"], opts: { size: (v) => ['.qu-input[data-size="' + v + '"]'] } },
		// 下拉的按钮（Select 的 .qu-select-trigger）和它的箭头；open 是展开时箭头转过来那条，套在展开态的箭头上。
		"select-trigger": { base: [".qu-select-trigger"], opts: { size: (v) => ['.qu-select[data-size="' + v + '"] .qu-select-trigger'] } },
		"select-chev": { base: [".qu-select-chev"], opts: { open: (on) => (on ? ['.qu-select-trigger[aria-expanded="true"] .qu-select-chev'] : []) } },
		// 列表（List / ListItem）：给别人画的列表行套。list-item 的 clickable 是可点行的悬停和焦点环，selected 是选中底色
		// （配 base: false 套在「选中」的元素上，如 [aria-expanded="true"]）；wrap 让说明折行显示全（图标贴顶）。
		list: { base: [".qu-list"] },
		"list-item": {
			base: [".qu-item"],
			opts: {
				clickable: (on) => (on ? [".qu-item[data-clickable]"] : []),
				selected: (on) => (on ? ['.qu-item[aria-selected="true"]'] : []),
				wrap: (on) => (on ? [".qu-item[data-wrap]"] : [])
			}
		},
		"list-item-icon": { base: [".qu-item-icon"], opts: { wrap: (on) => (on ? [".qu-item[data-wrap] .qu-item-icon"] : []) } },
		"list-item-text": { base: [".qu-item-text"] },
		"list-item-title": { base: [".qu-item-title"], opts: { wrap: (on) => (on ? [".qu-item[data-wrap] .qu-item-title"] : []) } },
		"list-item-desc": { base: [".qu-item-desc"], opts: { wrap: (on) => (on ? [".qu-item[data-wrap] .qu-item-desc"] : []) } },
		// 标签页（Tabs）：tabs 是那一排，tab 是每一项。variant: "pill" 胶囊筛选；selected 是选中那一项（配 base: false 套在
		// 选中的元素上，别人用 aria-pressed 之类表示选中时也能套）。
		tabs: { base: [".qu-tabs"], opts: { variant: (v) => ['.qu-tabs[data-variant="' + v + '"]'] } },
		tab: {
			base: [".qu-tab"],
			opts: {
				variant: (v) => ['.qu-tabs[data-variant="' + v + '"] .qu-tab'],
				selected: (on, o) =>
					on
						? ['.qu-tab[aria-selected="true"]'].concat(
								o.variant ? ['.qu-tabs[data-variant="' + o.variant + '"] .qu-tab[aria-selected="true"]'] : ['.qu-tabs:not([data-bar]) .qu-tab[aria-selected="true"]']
						  )
						: []
			}
		}
	};
	// 锚点后面允许跟的「状态」：一串伪类 / 伪元素 / [aria-*] / [disabled] / [open]
	const STATE_RE = /^(?:::?[a-zA-Z-]+(?:\((?:[^()]|\([^()]*\))*\))?|\[aria-[^\]]+\]|\[(?:disabled|open)\])*/;

	/** 把 CSS 文本拆成 { prelude, body } / { at, rules }（只处理本库用到的写法：普通规则、@media、@supports；@keyframes 等原样跳过）。 */
	function parseCss(text) {
		text = text.replace(/\/\*[\s\S]*?\*\//g, "");
		let i = 0;
		function block() {
			const out = [];
			while (i < text.length) {
				const open = text.indexOf("{", i);
				const close = text.indexOf("}", i);
				if (close !== -1 && (open === -1 || close < open)) {
					i = close + 1;
					return out;
				}
				if (open === -1) break;
				const prelude = text.slice(i, open).trim();
				i = open + 1;
				if (/^@(media|supports)\b/.test(prelude)) out.push({ at: prelude, rules: block() });
				else if (prelude.startsWith("@")) skip();
				else {
					const end = text.indexOf("}", i);
					out.push({ prelude, body: text.slice(i, end).trim() });
					i = end + 1;
				}
			}
			return out;
		}
		function skip() {
			let depth = 1;
			while (i < text.length && depth > 0) {
				const c = text[i++];
				if (c === "{") depth++;
				else if (c === "}") depth--;
			}
		}
		return block();
	}
	/** 按顶层逗号拆选择器列表（:not(a, b) 里的逗号不拆）。 */
	function splitSelectors(list) {
		const out = [];
		let depth = 0, from = 0;
		for (let k = 0; k < list.length; k++) {
			const c = list[k];
			if (c === "(" || c === "[") depth++;
			else if (c === ")" || c === "]") depth--;
			else if (c === "," && depth === 0) {
				out.push(list.slice(from, k).trim());
				from = k + 1;
			}
		}
		out.push(list.slice(from).trim());
		return out.filter(Boolean);
	}
	/** 选择器以锚点开头、后面只有状态和干净的后代时，返回换成 target 后的选择器；否则 null。 */
	function rebase(sel, anchor, target) {
		if (!sel.startsWith(anchor)) return null;
		const rest = sel.slice(anchor.length);
		if (rest !== "" && !/^[:\[\s>+~]/.test(rest)) return null; // .qu-btn-group 不算 .qu-btn
		const state = rest.match(STATE_RE)[0];
		const tail = rest.slice(state.length);
		if (tail !== "" && (!/^\s*[\s>+~]/.test(tail) || /\.qu-|\[data-/.test(tail))) return null;
		if (tail !== "" && target.includes("::")) return null; // 套在伪元素上时没有后代（::before svg 不成立）
		return target + rest;
	}

	function createSkin(cssText) {
		const tree = parseCss(cssText || "");
		const cache = new Map();
		function css(name, target, options) {
			const def = SKINS[name];
			if (!def) throw new Error('qiao-ui skin: 没有外观 "' + name + '"（可用：' + Object.keys(SKINS).join("、") + "）");
			if (typeof target !== "string" || target.trim() === "" || target.includes(",")) throw new Error("qiao-ui skin: 选择器要一个、不能带逗号（要套多处就调多次）");
			const o = Object.assign({}, def.defaults, options);
			const key = name + "\u0000" + target + "\u0000" + JSON.stringify(o);
			if (cache.has(key)) return cache.get(key);
			const groups = []; // 每组锚点都得挑出至少一条规则，否则是写错了
			if (o.base !== false) groups.push({ label: name, anchors: def.base });
			for (const k of Object.keys(o)) {
				if (k === "base") continue;
				const fn = def.opts && def.opts[k];
				if (!fn) throw new Error('qiao-ui skin: 外观 "' + name + '" 没有选项 ' + k);
				if (o[k] === undefined || o[k] === null || o[k] === false) continue;
				const anchors = fn(o[k], o);
				if (anchors.length) groups.push({ label: name + "." + k + "=" + o[k], anchors, optional: def.defaults && def.defaults[k] === o[k] && k === "size" });
			}
			const hit = new Set();
			function walk(rules) {
				let out = "";
				for (const r of rules) {
					if (r.at) {
						const inner = walk(r.rules);
						if (inner) out += r.at + "{" + inner + "}";
						continue;
					}
					const sels = [];
					for (const sel of splitSelectors(r.prelude)) {
						// 几组锚点都对得上时取最长的那个（tab 的「选中」比「胶囊」长：胶囊选中那条归选中，不按胶囊带上 [aria-selected]）
						let best = null;
						for (const g of groups) {
							for (const a of g.anchors) {
								if (best !== null && a.length <= best.a.length) continue;
								const next = rebase(sel, a, target);
								if (next !== null) best = { a, g, next };
							}
						}
						if (best !== null) {
							sels.push(best.next);
							hit.add(best.g);
						}
					}
					if (sels.length) out += sels.join(",") + "{" + r.body + "}";
				}
				return out;
			}
			// qiao-ui 的元素都是 border-box（components.css 开头对 [class^="qu-"] 的那条，按类名挑不出来）：套到别人的元素上时一起带上，
			// 否则 min-height / 宽高按内容盒算，加上 padding 就比组件本身高（设置行 52 → 72）。
			const result = (o.base !== false ? target + "{box-sizing: border-box;}" : "") + walk(tree);
			for (const g of groups) if (!hit.has(g) && !g.optional) throw new Error("qiao-ui skin: " + g.label + " 在 components.css 里挑不出规则（值写错了？）");
			cache.set(key, result);
			return result;
		}
		return { css, names: () => Object.keys(SKINS) };
	}

	root.createQiaoUI = createQiaoUI;
	root.createSkin = createSkin;
	if (typeof module === "object" && module && module.exports) module.exports = { createQiaoUI, createSkin };
})(typeof globalThis !== "undefined" ? globalThis : this);

		})(scope, undefined);
		const CSS = "/*\n * qiao-ui 设计令牌。\n *\n * 主题 = data-qu-palette × data-qu-mode，两个属性写在同一个元素上（<html> 或 ThemeRoot 的容器）：\n *   data-qu-palette = cocoa（默认巧克力）| blue 湛蓝 | ink 墨黑 | sandal 檀 | iris 靛蓝 | plum 绛紫 | pink 玫红 | amber 琥珀 | cyan 青蓝 | green 翠绿\n *   data-qu-mode    = light（默认）| dark\n *\n * 结构：浅色 / 深色基础（墨黑）各写全一整套；每个主题只覆盖和基础不同的值。\n * 默认主题是巧克力（小巧的「巧」）：没写 data-qu-palette 的元素也按巧克力算；要墨黑得明确写 data-qu-palette=\"ink\"。\n * 任何带主题属性的元素都会重新声明全套颜色，所以深色页面里嵌一块浅色主题也不会串色。\n * 组件 CSS 只读 --qu-* 变量，不再写「祖先是深色时」这类选择器。\n */\n\n/* ---------- 尺度（和明暗无关） ---------- */\n:root {\n  /* 圆角 */\n  --qu-r-xs: 2px;\n  --qu-r-sm: 4px;\n  --qu-r-md: 6px;\n  --qu-r-lg: 8px;\n  --qu-r-xl: 12px;\n  --qu-r-2xl: 16px;\n  --qu-r-pill: 9999px;\n\n  /* 间距（4 的倍数） */\n  --qu-s-1: 4px;\n  --qu-s-2: 8px;\n  --qu-s-3: 12px;\n  --qu-s-4: 16px;\n  --qu-s-5: 20px;\n  --qu-s-6: 24px;\n  --qu-s-8: 32px;\n\n  /* 尺寸：控件只有 32 / 28 两档 */\n  --qu-h-md: 32px;\n  --qu-h-sm: 28px;\n  --qu-h-lg: 44px; /* 只给营销页主按钮 */\n  /* 设置行标题那一行的行高：行左边的图标、单选点对着这一行的中线（margin-top = (行高 - 自身高) / 2） */\n  --qu-row-title-lh: 20px;\n\n  /* 字体 */\n  --qu-font: -apple-system, BlinkMacSystemFont, \"Segoe UI\", \"PingFang SC\", \"Hiragino Sans GB\",\n    \"Microsoft YaHei\", sans-serif;\n  --qu-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;\n  --qu-fs-xs: 11.5px;\n  --qu-fs-sm: 12.5px;\n  --qu-fs-md: 13px;\n  --qu-fs-lg: 15px;\n  --qu-fs-xl: 18px;\n  /* 行高：整数像素，跟着字号一一对应（--qu-lh-sm 给 --qu-fs-sm 的字，以此类推）。不用 1.5 这类倍数：\n     12.5px × 1.5 = 18.75，块的高度带小数，下面的内容会停在 .5 像素上，块出现、消失时跳半像素（Qiao 桌面录制 R8）。\n     -loose 给说明段落、提示卡、对话框正文这类读的字（原来 1.6–1.7）。 */\n  --qu-lh-xs: 17px;\n  --qu-lh-sm: 19px;\n  --qu-lh-sm-loose: 20px;\n  --qu-lh-md: 20px;\n  --qu-lh-md-loose: 21px;\n  --qu-lh-lg: 22px;\n  --qu-lh-xl: 24px;\n  --qu-fw-medium: 500;\n  --qu-fw-semibold: 600;\n\n  /* 动效 */\n  --qu-ease: cubic-bezier(0.2, 0.7, 0.3, 1);\n  --qu-ease-spring: cubic-bezier(0.16, 1, 0.3, 1);\n  --qu-ease-overshoot: cubic-bezier(0.2, 0.8, 0.2, 1);\n  --qu-dur-fast: 120ms;\n  --qu-dur: 160ms;\n  --qu-dur-slow: 220ms;\n}\n\n/* ---------- 浅色基础 ---------- */\n:root,\n[data-qu-mode=\"light\"],\n[data-qu-palette]:not([data-qu-mode=\"dark\"]) {\n  /* 面 */\n  --qu-bg: #ffffff;\n  --qu-surface: #ffffff;\n  --qu-surface-2: #f6f6f6;\n  --qu-fill: #efefef;\n  --qu-hover: rgba(0, 0, 0, 0.045);\n  --qu-press: rgba(0, 0, 0, 0.075);\n  --qu-border: #e6e6e6;\n  --qu-border-strong: #d6d6da;\n  --qu-control-border: #8e8e96; /* 勾选框 / 单选框外框，对底色 ≥ 3:1 */\n  /* 字：subtle 也要能当小字读（≥ 4.5:1） */\n  --qu-fg: #141414;\n  --qu-muted: #636261;\n  --qu-subtle: #71706e;\n  /* 主色（墨黑） */\n  --qu-primary: #1c1c1f;\n  --qu-primary-deep: #000000;\n  --qu-on-primary: #ffffff;\n  --qu-switch-thumb-on: #ffffff;\n  /* 状态：--qu-x 用于填充 / 图标，--qu-x-text 用于文字 */\n  --qu-danger: #d33a35;\n  --qu-danger-text: #c4322d;\n  --qu-on-danger: #ffffff;\n  --qu-danger-soft: #fdf2f0;\n  --qu-ok: #2f9e63;\n  --qu-ok-text: #1f7a4a;\n  --qu-ok-soft: #e9f6ef;\n  --qu-info: #3b81e9;\n  --qu-info-text: #2563c9;\n  --qu-warn: #8f5c00;\n  --qu-warn-dot: #efb041;\n  /* 指示色：进度条、状态点这类「填充表示状态」的地方，对底色和轨道 ≥ 3:1 */\n  --qu-ind-ok: #1f7a4a;\n  --qu-ind-warn: #a86b00;\n  --qu-ind-danger: #d33a35;\n  /* 轻提示是反色胶囊（浅色下深底），图标用亮一点的状态色 */\n  --qu-toast-ok: #3fb371;\n  --qu-toast-danger: #ff6b70;\n  --qu-toast-warn: #efb041;\n  --qu-toast-info: #75beff;\n  /* 移动端插入式分组页面的底色（浅色下用浅灰衬出白色分组） */\n  --qu-grouped-bg: var(--qu-surface-2);\n  /* 分段控件滑块、主题色块 */\n  --qu-seg-thumb: var(--qu-surface);\n  --qu-seg-thumb-shadow: 0 1px 2px rgba(0, 0, 0, 0.1), 0 0 0 1px rgba(0, 0, 0, 0.07);\n  --qu-swatch-check: #ffffff;\n  --qu-swatch-edge: rgba(0, 0, 0, 0.12);\n  /* 墨黑的主色是黑 / 白，链接要靠下划线认；有色主题去掉 */\n  --qu-link-underline: underline;\n  /* 投影 */\n  --qu-shadow-card: 0 1px 2px rgba(0, 0, 0, 0.04), 0 4px 16px rgba(0, 0, 0, 0.04);\n  --qu-shadow-pop: 0 8px 32px rgba(0, 0, 0, 0.12), 0 2px 8px rgba(0, 0, 0, 0.06);\n  --qu-shadow-raised: 0 1px 3px rgba(0, 0, 0, 0.04), inset 0 0 0 1px rgba(0, 0, 0, 0.06),\n    inset 0 -1px 0 rgba(0, 0, 0, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.15);\n  /* 主按钮：和 secondary 一样有一圈细边 + 顶亮底暗 + 外投影，深色实心底上也看得出凸起（用户 12-03：发送键比 ＋ 扁） */\n  --qu-shadow-primary: inset 0 0 0 1px rgba(0, 0, 0, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.3),\n    inset 0 -1px 0 rgba(0, 0, 0, 0.22), 0 1px 3px rgba(0, 0, 0, 0.12), 0 1px 1px rgba(0, 0, 0, 0.06);\n  /* 主按钮表面一层从上往下的淡高光 */\n  --qu-primary-sheen: linear-gradient(180deg, rgba(255, 255, 255, 0.14), rgba(255, 255, 255, 0) 65%);\n  --qu-scrim: rgba(20, 20, 20, 0.28);\n  /* 由上面算出来的（每个主题元素上重新计算，嵌套主题不会串） */\n  --qu-glass: color-mix(in srgb, var(--qu-surface) 92%, transparent);\n  --qu-selected: color-mix(in srgb, var(--qu-primary) 10%, transparent);\n  color-scheme: light;\n}\n\n/* ---------- 深色基础 ---------- */\n[data-qu-mode=\"dark\"] {\n  --qu-bg: #18181b;\n  --qu-surface: #1f1f23;\n  --qu-surface-2: #26262b;\n  --qu-fill: #2e2e34;\n  --qu-hover: rgba(255, 255, 255, 0.06);\n  --qu-press: rgba(255, 255, 255, 0.1);\n  --qu-border: #34343a;\n  --qu-border-strong: #4a4a52;\n  --qu-control-border: #71717b;\n  --qu-fg: #ececef;\n  --qu-muted: #b4b4bc;\n  --qu-subtle: #93939c;\n  --qu-primary: #ececef;\n  --qu-primary-deep: #ffffff;\n  --qu-on-primary: #18181b;\n  --qu-switch-thumb-on: #18181b;\n  --qu-danger: #cc3d43;\n  --qu-danger-text: #ff6b70;\n  --qu-on-danger: #ffffff;\n  --qu-danger-soft: #3a1c1d;\n  --qu-ok: #5fd08f;\n  --qu-ok-text: #5fd08f;\n  --qu-ok-soft: #14261c;\n  --qu-info: #75beff;\n  --qu-info-text: #75beff;\n  --qu-warn: #ffd666;\n  --qu-warn-dot: #faad14;\n  --qu-ind-ok: #5fd08f;\n  --qu-ind-warn: #ffd666;\n  --qu-ind-danger: #ff6b70;\n  /* 深色下轻提示是浅底，图标用深一点的状态色 */\n  --qu-toast-ok: #1f7a4a;\n  --qu-toast-danger: #c4322d;\n  --qu-toast-warn: #8f5c00;\n  --qu-toast-info: #2563c9;\n  --qu-grouped-bg: var(--qu-bg);\n  --qu-seg-thumb: color-mix(in srgb, var(--qu-fg) 14%, var(--qu-fill));\n  --qu-seg-thumb-shadow: 0 1px 2px rgba(0, 0, 0, 0.35), inset 0 0 0 1px rgba(255, 255, 255, 0.1);\n  --qu-swatch-check: #18181b;\n  --qu-swatch-edge: rgba(255, 255, 255, 0.14);\n  --qu-link-underline: underline;\n  --qu-shadow-card: 0 1px 2px rgba(0, 0, 0, 0.3), 0 4px 16px rgba(0, 0, 0, 0.2);\n  --qu-shadow-pop: 0 12px 36px rgba(0, 0, 0, 0.5), 0 2px 8px rgba(0, 0, 0, 0.3),\n    inset 0 0 0 1px rgba(255, 255, 255, 0.04);\n  --qu-shadow-raised: 0 1px 2px rgba(0, 0, 0, 0.3), inset 0 0 0 1px rgba(255, 255, 255, 0.08),\n    inset 0 1px 0 rgba(255, 255, 255, 0.06);\n  --qu-shadow-primary: inset 0 0 0 1px rgba(255, 255, 255, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.22),\n    inset 0 -1px 0 rgba(0, 0, 0, 0.28), 0 1px 3px rgba(0, 0, 0, 0.4);\n  --qu-primary-sheen: linear-gradient(180deg, rgba(255, 255, 255, 0.09), rgba(255, 255, 255, 0) 65%);\n  --qu-scrim: rgba(0, 0, 0, 0.5);\n  /* 由上面算出来的（每个主题元素上重新计算，嵌套主题不会串） */\n  --qu-glass: color-mix(in srgb, var(--qu-surface) 92%, transparent);\n  --qu-selected: color-mix(in srgb, var(--qu-primary) 10%, transparent);\n  color-scheme: dark;\n}\n\n/* ---------- 巧克力（默认）：白里透暖的纸面 + 偏红的牛奶巧克力主色（饱和度压低会发闷） ---------- */\n:root:not([data-qu-palette]):not([data-qu-mode=\"dark\"]),\n[data-qu-mode=\"light\"]:not([data-qu-palette]),\n[data-qu-palette=\"cocoa\"]:not([data-qu-mode=\"dark\"]) {\n  /* 收窄版（用户 12-03）：底色、填充、边框、文字是几乎不带色的暖灰，暖色只留在主色（按钮、链接、选中态）。 */\n  --qu-bg: #fcfcfb;\n  --qu-surface: #ffffff;\n  --qu-surface-2: #f6f5f4;\n  --qu-fill: #efedeb;\n  --qu-hover: rgba(0, 0, 0, 0.04);\n  --qu-press: rgba(0, 0, 0, 0.07);\n  --qu-border: #ebe9e6;\n  --qu-border-strong: #d8d5d1;\n  --qu-control-border: #8a8580;\n  --qu-fg: #1d1b1a;\n  --qu-muted: #57534f;\n  --qu-subtle: #6b6662;\n  /* 主色 #96502c：配白字 6.0:1 */\n  --qu-primary: #96502c;\n  --qu-primary-deep: #7e4223;\n  --qu-swatch-check: #ffffff;\n  --qu-link-underline: none;\n  --qu-scrim: rgba(29, 27, 26, 0.3);\n}\n:root:not([data-qu-palette])[data-qu-mode=\"dark\"],\n[data-qu-mode=\"dark\"]:not([data-qu-palette]),\n[data-qu-palette=\"cocoa\"][data-qu-mode=\"dark\"] {\n  --qu-bg: #161514;\n  --qu-surface: #1d1c1b;\n  --qu-surface-2: #252321;\n  --qu-fill: #2e2c2a;\n  --qu-hover: rgba(255, 255, 255, 0.06);\n  --qu-press: rgba(255, 255, 255, 0.1);\n  --qu-border: #34312f;\n  --qu-border-strong: #4b4744;\n  --qu-control-border: #7a746f;\n  --qu-fg: #eeebe8;\n  --qu-muted: #bdb7b2;\n  --qu-subtle: #948e89;\n  --qu-primary: #e0a07a;\n  --qu-primary-deep: #ebb593;\n  --qu-on-primary: #161514;\n  --qu-switch-thumb-on: #161514;\n  --qu-swatch-check: #161514;\n  --qu-link-underline: none;\n}\n\n/* ---------- 有色主题（浅色下按钮白字 ≥ 4.5:1） ---------- */\n[data-qu-palette]:not([data-qu-palette=\"ink\"]) {\n  --qu-link-underline: none;\n}\n[data-qu-palette=\"sandal\"]:not([data-qu-mode=\"dark\"]) {\n  /* 檀：红里带灰褐，底色带极淡的玫瑰调 */\n  --qu-bg: #fcfbfb;\n  --qu-surface-2: #f7f5f5;\n  --qu-fill: #efecec;\n  --qu-border: #ece8e8;\n  --qu-border-strong: #dcd5d5;\n  --qu-fg: #1e1a1a;\n  --qu-muted: #5d5656;\n  --qu-subtle: #6f6868;\n  --qu-primary: #a34a44;\n  --qu-primary-deep: #8c3d38;\n}\n[data-qu-palette=\"sandal\"][data-qu-mode=\"dark\"] {\n  --qu-bg: #171415;\n  --qu-surface: #1e1a1b;\n  --qu-surface-2: #272223;\n  --qu-fill: #312b2c;\n  --qu-border: #372f30;\n  --qu-border-strong: #4f4546;\n  --qu-fg: #f1eaea;\n  --qu-muted: #c3b6b6;\n  --qu-subtle: #968a8a;\n  --qu-primary: #d9938a;\n  --qu-primary-deep: #e4aaa2;\n  --qu-on-primary: #171415;\n  --qu-switch-thumb-on: #171415;\n  --qu-swatch-check: #171415;\n}\n[data-qu-palette=\"blue\"]:not([data-qu-mode=\"dark\"]) {\n  /* 湛蓝 #165dff：配白字 5.2:1 */\n  --qu-primary: #165dff;\n  --qu-primary-deep: #0e42d2;\n}\n[data-qu-palette=\"blue\"][data-qu-mode=\"dark\"] {\n  --qu-primary: #3c7eff;\n  --qu-primary-deep: #6aa1ff;\n  --qu-on-primary: #0d1530;\n  --qu-switch-thumb-on: #0d1530;\n  --qu-swatch-check: #0d1530;\n}\n[data-qu-palette=\"iris\"]:not([data-qu-mode=\"dark\"]) {\n  /* 靛蓝 */\n  --qu-primary: #5b5bd6;\n  --qu-primary-deep: #4a4ac2;\n}\n[data-qu-palette=\"iris\"][data-qu-mode=\"dark\"] {\n  --qu-primary: #8b8cf5;\n  --qu-primary-deep: #a5a6ff;\n  --qu-on-primary: #14142b;\n  --qu-switch-thumb-on: #14142b;\n}\n[data-qu-palette=\"plum\"]:not([data-qu-mode=\"dark\"]) {\n  /* 绛紫：补靛蓝和玫红之间的紫色 */\n  --qu-primary: #7b3f9e;\n  --qu-primary-deep: #67328a;\n}\n[data-qu-palette=\"plum\"][data-qu-mode=\"dark\"] {\n  --qu-primary: #c79be0;\n  --qu-primary-deep: #d9b6ee;\n  --qu-on-primary: #1f1029;\n  --qu-switch-thumb-on: #1f1029;\n}\n[data-qu-palette=\"pink\"]:not([data-qu-mode=\"dark\"]) {\n  /* 玫红 */\n  --qu-primary: #cc2f6e;\n  --qu-primary-deep: #b0245c;\n}\n[data-qu-palette=\"pink\"][data-qu-mode=\"dark\"] {\n  --qu-primary: #f47aa6;\n  --qu-primary-deep: #ff9cc0;\n  --qu-on-primary: #2b0d19;\n  --qu-switch-thumb-on: #2b0d19;\n}\n[data-qu-palette=\"amber\"]:not([data-qu-mode=\"dark\"]) {\n  /* 琥珀：浅色下压深一档，白字和小字都 ≥ 4.5:1 */\n  --qu-primary: #9a6700;\n  --qu-primary-deep: #805500;\n}\n[data-qu-palette=\"amber\"][data-qu-mode=\"dark\"] {\n  --qu-primary: #f5c043;\n  --qu-primary-deep: #ffd36b;\n  --qu-on-primary: #1f1600;\n  --qu-switch-thumb-on: #1f1600;\n}\n[data-qu-palette=\"cyan\"]:not([data-qu-mode=\"dark\"]) {\n  /* 青蓝 */\n  --qu-primary: #0a7ea4;\n  --qu-primary-deep: #086a8a;\n}\n[data-qu-palette=\"cyan\"][data-qu-mode=\"dark\"] {\n  --qu-primary: #4cc3e6;\n  --qu-primary-deep: #7dd5ee;\n  --qu-on-primary: #05222c;\n  --qu-switch-thumb-on: #05222c;\n}\n[data-qu-palette=\"green\"]:not([data-qu-mode=\"dark\"]) {\n  /* 翠绿（可选，不是默认） */\n  --qu-primary: #15803d;\n  --qu-primary-deep: #116a32;\n}\n[data-qu-palette=\"green\"][data-qu-mode=\"dark\"] {\n  --qu-primary: #4cc38a;\n  --qu-primary-deep: #74d6a6;\n  --qu-on-primary: #06210f;\n  --qu-switch-thumb-on: #06210f;\n}\n\n/* ---------- 类别色与固定色（gap-global） ----------\n * 不跟主题色变的颜色：页头 / 建议卡的强调色、文件类型角标、助手头像、二维码、品牌 logo 底、\n * 「AI 在操作」渐变、思考强度滑条、看大图 / 视频的黑底、Windows 关闭按钮。\n * 和明暗有关的写在下面两块（浅色 / 深色，选择器与基础层相同，所以每个主题 × 明暗都有值）；\n * 明暗都一样的放在 :root，各层继承。\n */\n:root {\n  /* 文件类型角标：底色是类别色，字固定白（--qu-file-on；--qu-on-file 是旧名，保留为别名） */\n  --qu-file-word: #2b6be0;\n  --qu-file-slides: #e0622b;\n  --qu-file-sheet: #1f9d57;\n  --qu-file-pdf: #d64545;\n  --qu-file-text: #6b7280;\n  --qu-file-archive: #8a6d3b;\n  --qu-file-video: #7c3aed;\n  --qu-file-audio: #db2777;\n  --qu-file-image: #0f9b8e;\n  --qu-file-code: #4d5866;\n  --qu-file-python: #3572a5;\n  --qu-file-js: #b59a12;\n  --qu-file-ts: #3178c6;\n  --qu-file-html: #e34c26;\n  --qu-file-other: #6e7078;\n  --qu-file-on: #ffffff;\n  --qu-on-file: var(--qu-file-on);\n  /* 头像首字 */\n  --qu-avatar-fg: #ffffff;\n  /* 二维码：必须保持白底深码 */\n  --qu-qr-bg: #ffffff;\n  --qu-qr-fg: #15161a;\n  --qu-qr-ok: #1e8e3e;\n  /* 第三方品牌 logo 底 */\n  --qu-brand-dingtalk: #1677ff;\n  --qu-brand-dingtalk-on: #ffffff;\n  --qu-brand-feishu-bg: #ffffff;\n  /* 「AI 在操作」渐变、输入预测星标 */\n  --qu-agent-blue: #4796e3;\n  --qu-agent-violet: #9177c7;\n  --qu-agent-indigo: #6c7be0;\n  --qu-agent-on: #ffffff;\n  /* 思考强度滑条 */\n  --qu-effort-low: #1fbf5a;\n  --qu-effort-mid: #12b39a;\n  --qu-effort-high: #1a8cff;\n  --qu-effort-knob: #ffffff;\n  --qu-shadow-knob: 0 1px 4px rgba(0, 0, 0, 0.3);\n  /* 看大图、视频、编辑器：黑底；照片上的说明条和字；远程浏览器的毛玻璃按钮与结束按钮 */\n  --qu-media-bg: #000000;\n  --qu-media-scrim: rgba(0, 0, 0, 0.55);\n  --qu-on-media: #ffffff;\n  --qu-media-glass: rgba(24, 24, 28, 0.58);\n  --qu-media-danger: #ff5a5f;\n  /* HTML 预览 iframe 的白纸 */\n  --qu-doc-bg: #ffffff;\n  /* Windows 标题栏关闭按钮 */\n  --qu-win-close: #c42b1c;\n  --qu-win-close-on: #ffffff;\n}\n:root,\n[data-qu-mode=\"light\"],\n[data-qu-palette]:not([data-qu-mode=\"dark\"]) {\n  /* 页头、建议卡、记忆分类的强调色 */\n  --qu-accent-violet: #7a5af8;\n  --qu-accent-indigo: #5e5ce6;\n  --qu-accent-blue: #2f6bff;\n  --qu-accent-teal: #1fa2b8;\n  --qu-accent-green: #16a37a;\n  --qu-accent-amber: #f29c11;\n  --qu-accent-orange: #e0661f;\n  --qu-accent-pink: #ec4f76;\n  --qu-accent-magenta: #c2569b;\n  /* 助手头像类别色（每个助手固定一种） */\n  --qu-avatar-0: #8ea1ff;\n  --qu-avatar-1: #d9a77c;\n  --qu-avatar-2: #f58fc0;\n  --qu-avatar-3: #6fd3a2;\n  --qu-avatar-4: #f7c25e;\n  --qu-avatar-5: #f88d95;\n  --qu-avatar-6: #79b8f7;\n  --qu-avatar-7: #b99ef8;\n  --qu-avatar-8: #62cfc2;\n  --qu-avatar-9: #fba76b;\n  --qu-avatar-10: #b2b7c0;\n  --qu-avatar-11: #5ecbe3;\n  /* AI 标签字 */\n  --qu-agent-text: #6e86dc;\n  /* 通用投影色：box-shadow: 0 8px 24px var(--qu-shadow-color) */\n  --qu-shadow-color: rgba(20, 20, 20, 0.16);\n  /* 黄底（--qu-warn-dot）上的字 */\n  --qu-on-warn: #3d2a00;\n}\n[data-qu-mode=\"dark\"] {\n  --qu-accent-violet: #9b85fa;\n  --qu-accent-indigo: #8b8af0;\n  --qu-accent-blue: #6b95ff;\n  --qu-accent-teal: #4cc3d6;\n  --qu-accent-green: #3cc496;\n  --qu-accent-amber: #f5b544;\n  --qu-accent-orange: #f08a4b;\n  --qu-accent-pink: #f27a98;\n  --qu-accent-magenta: #da7fb8;\n  --qu-avatar-0: #6a84ff;\n  --qu-avatar-1: #c08355;\n  --qu-avatar-2: #f0609f;\n  --qu-avatar-3: #22bd78;\n  --qu-avatar-4: #f0a52a;\n  --qu-avatar-5: #f2545f;\n  --qu-avatar-6: #4a9af5;\n  --qu-avatar-7: #9d76f5;\n  --qu-avatar-8: #20b9a9;\n  --qu-avatar-9: #fa8233;\n  --qu-avatar-10: #8f96a2;\n  --qu-avatar-11: #22b8d8;\n  --qu-agent-text: #8fa2ea;\n  --qu-shadow-color: rgba(0, 0, 0, 0.5);\n  --qu-on-warn: #2b1d00;\n}\n\n/* ---------- 层级（gap-global） ----------\n * dsh 自己的设置模态是 1000；组件库的模态层默认压在它上面，浮层 / 提示 / 轻提示再往上。\n * Dialog / Drawer 给了 zIndex 时，打开期间这几个值会被临时抬到它上面（见 qiao-ui.js useLayerZ）。\n */\n:root {\n  --qu-z-modal: 1010;\n  --qu-z-pop: 1020;\n  --qu-z-tip: 1100;\n  --qu-z-toast: 1200;\n  /* gap-menu：Coachmark 指着页面上的东西，任何模态层（含 dsh 设置 1000）打开时都该被盖住；锚点在模态层里时组件自己抬到那层上面 */\n  --qu-z-coach: 990;\n}\n\n/*\n * qiao-ui 组件样式。类名全部以 qu- 开头，只读 tokens.css 里的 --qu-* 变量。\n * 状态用属性表达：data-variant / data-size / data-tone / aria-*。\n */\n\n.qu-scope {\n  font-family: var(--qu-font);\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  color: var(--qu-fg);\n  -webkit-font-smoothing: antialiased;\n}\n.qu-scope *,\n.qu-scope *::before,\n.qu-scope *::after,\n[class^=\"qu-\"],\n[class*=\" qu-\"],\n[class^=\"qu-\"]::before,\n[class*=\" qu-\"]::before,\n[class^=\"qu-\"]::after,\n[class*=\" qu-\"]::after {\n  box-sizing: border-box;\n}\n\n.qu-focus:focus-visible,\n.qu-btn:focus-visible,\n.qu-switch:focus-visible,\n.qu-check:focus-visible,\n.qu-seg-item:focus-visible,\n.qu-tab:focus-visible,\n.qu-menu-item:focus-visible,\n.qu-select-trigger:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 2px;\n}\n\n/* ---------------- Button ---------------- */\n.qu-btn {\n  appearance: none;\n  border: 0;\n  margin: 0;\n  height: var(--qu-h-md);\n  padding: 0 14px;\n  border-radius: var(--qu-r-lg);\n  font: inherit;\n  font-size: var(--qu-fs-md);\n  font-weight: var(--qu-fw-medium);\n  line-height: 1;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  white-space: nowrap;\n  user-select: none;\n  cursor: pointer;\n  text-decoration: none;\n  transition: background var(--qu-dur-fast) var(--qu-ease), color var(--qu-dur-fast),\n    box-shadow var(--qu-dur-fast), opacity var(--qu-dur-fast);\n  flex: none;\n}\n.qu-btn svg {\n  width: 15px;\n  height: 15px;\n  flex: none;\n}\n.qu-btn:active:not(:disabled) {\n  transform: translateY(0.5px);\n}\n/* 按钮里包一层的文字（常见：限宽 + 省略号，overflow: hidden）：按钮行高是 1，这层只有一个字高，q、g、y 的下半截和\n   按下时的 0.5px 位移都会被裁掉（用户 12-03）。给它留 1.4 的行高；:where 不加优先级，插件自己写的行高照样生效。 */\n:where(.qu-btn > span) {\n  line-height: round(nearest, 1.4em, 1px);\n}\n.qu-btn[data-size=\"sm\"] {\n  height: var(--qu-h-sm);\n  padding: 0 10px;\n  font-size: var(--qu-fs-sm);\n  border-radius: var(--qu-r-md);\n  gap: 5px;\n}\n.qu-btn[data-size=\"sm\"] svg {\n  width: 14px;\n  height: 14px;\n}\n/* lg：官网 / 引导页的主按钮（插件界面只用 md / sm） */\n.qu-btn[data-size=\"lg\"] {\n  height: var(--qu-h-lg);\n  padding: 0 20px;\n  font-size: var(--qu-fs-lg);\n  border-radius: var(--qu-r-xl);\n  gap: 8px;\n}\n.qu-btn[data-size=\"lg\"] svg {\n  width: 16px;\n  height: 16px;\n}\n.qu-btn[data-size=\"lg\"][data-icon-only] {\n  width: var(--qu-h-lg);\n  padding: 0;\n}\n.qu-btn[data-icon-only] {\n  width: var(--qu-h-md);\n  padding: 0;\n}\n.qu-btn[data-icon-only][data-size=\"sm\"] {\n  width: var(--qu-h-sm);\n}\n.qu-btn[data-block] {\n  display: flex;\n  width: 100%;\n}\n.qu-btn[data-round] {\n  border-radius: var(--qu-r-pill);\n}\n.qu-btn:disabled,\n.qu-btn[aria-disabled=\"true\"] {\n  opacity: 0.45;\n  cursor: default;\n  pointer-events: none;\n}\n\n.qu-btn[data-variant=\"primary\"] {\n  background-color: var(--qu-primary);\n  background-image: var(--qu-primary-sheen, none);\n  color: var(--qu-on-primary);\n  box-shadow: var(--qu-shadow-primary);\n}\n/* 按钮的悬停色只给有鼠标的设备：触屏上点完 :hover 会粘住（手机「新对话」点完一直是深色，用户 12-03），按下照旧用 :active */\n@media (hover: hover) and (pointer: fine) {\n  .qu-btn[data-variant=\"primary\"]:hover {\n    background-color: color-mix(in srgb, var(--qu-primary) 88%, var(--qu-fg));\n  }\n}\n/* 按下：高光去掉、往里凹 */\n.qu-btn[data-variant=\"primary\"]:active {\n  background-image: none;\n  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.14), inset 0 2px 4px rgba(0, 0, 0, 0.18);\n}\n\n.qu-btn[data-variant=\"secondary\"] {\n  background: var(--qu-surface);\n  color: var(--qu-fg);\n  box-shadow: var(--qu-shadow-raised);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-btn[data-variant=\"secondary\"]:hover {\n    background: var(--qu-surface-2);\n  }\n}\n.qu-btn[data-variant=\"secondary\"]:active,\n.qu-btn[data-variant=\"secondary\"][aria-expanded=\"true\"] {\n  background: var(--qu-fill);\n  box-shadow: inset 0 1px 3px rgba(0, 0, 0, 0.1), inset 0 0 0 1px rgba(0, 0, 0, 0.06);\n}\n\n.qu-btn[data-variant=\"ghost\"] {\n  background: transparent;\n  color: var(--qu-muted);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-btn[data-variant=\"ghost\"]:hover {\n    background: var(--qu-hover);\n    color: var(--qu-fg);\n  }\n}\n.qu-btn[data-variant=\"ghost\"]:active,\n.qu-btn[data-variant=\"ghost\"][aria-pressed=\"true\"],\n.qu-btn[data-variant=\"ghost\"][aria-expanded=\"true\"] {\n  background: var(--qu-press);\n  color: var(--qu-fg);\n}\n\n/* IconButton pressedTone=\"primary\"：按下态带主题色 */\n.qu-btn[data-variant=\"ghost\"][data-pressed-tone=\"primary\"][aria-pressed=\"true\"] {\n  background: color-mix(in srgb, var(--qu-primary) 12%, transparent);\n  color: var(--qu-primary-deep);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-btn[data-variant=\"ghost\"][data-pressed-tone=\"primary\"][aria-pressed=\"true\"]:hover {\n    background: color-mix(in srgb, var(--qu-primary) 18%, transparent);\n  }\n}\n\n.qu-btn[data-variant=\"danger\"] {\n  background: var(--qu-danger);\n  color: var(--qu-on-danger);\n  box-shadow: var(--qu-shadow-primary);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-btn[data-variant=\"danger\"]:hover {\n    background: color-mix(in srgb, var(--qu-danger) 90%, #000);\n  }\n}\n.qu-btn[data-variant=\"danger-soft\"] {\n  background: color-mix(in srgb, var(--qu-danger) 10%, transparent);\n  color: var(--qu-danger-text);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-btn[data-variant=\"danger-soft\"]:hover {\n    background: color-mix(in srgb, var(--qu-danger) 16%, transparent);\n  }\n}\n.qu-btn[data-loading] {\n  pointer-events: none;\n}\n.qu-btn[data-loading] > :not(.qu-spinner) {\n  opacity: 0.6;\n}\n/* ---------------- SplitButton（分体按钮：按钮 + 菜单箭头，一个外框） ---------------- */\n.qu-split {\n  position: relative;\n  display: inline-flex;\n  align-items: stretch;\n  height: var(--qu-h-sm);\n  border-radius: var(--qu-r-md);\n  background: var(--qu-surface);\n  color: var(--qu-fg);\n  box-shadow: var(--qu-shadow-raised);\n  flex: none;\n  transition: background var(--qu-dur-fast) var(--qu-ease), box-shadow var(--qu-dur-fast);\n}\n.qu-split[data-size=\"md\"] {\n  height: var(--qu-h-md);\n  border-radius: var(--qu-r-lg);\n}\n.qu-split > button {\n  appearance: none;\n  border: 0;\n  margin: 0;\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  font-size: var(--qu-fs-sm);\n  font-weight: var(--qu-fw-medium);\n  line-height: 1;\n  display: inline-flex;\n  align-items: center;\n  cursor: pointer;\n  border-radius: inherit;\n  white-space: nowrap;\n}\n.qu-split[data-size=\"md\"] > button {\n  font-size: var(--qu-fs-md);\n}\n.qu-split-main {\n  padding: 0 10px;\n  gap: 5px;\n}\n.qu-split[data-size=\"md\"] > .qu-split-main {\n  padding: 0 14px;\n}\n.qu-split[data-menu] > .qu-split-main {\n  border-top-right-radius: 0;\n  border-bottom-right-radius: 0;\n  padding-right: 8px;\n}\n/* 菜单箭头：和按钮之间一条细线（上下留一点空，不顶到边） */\n.qu-split > .qu-split-menu {\n  position: relative;\n  width: 22px;\n  justify-content: center;\n  border-top-left-radius: 0;\n  border-bottom-left-radius: 0;\n  color: var(--qu-muted);\n}\n.qu-split-menu::before {\n  content: \"\";\n  position: absolute;\n  left: 0;\n  top: 6px;\n  bottom: 6px;\n  width: 1px;\n  background: var(--qu-border);\n}\n.qu-split-menu svg {\n  width: 12px;\n  height: 12px;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-split > button:hover {\n    background: var(--qu-hover);\n  }\n  .qu-split > .qu-split-menu:hover {\n    color: var(--qu-fg);\n  }\n}\n.qu-split > .qu-split-menu[aria-expanded=\"true\"] {\n  background: var(--qu-press);\n}\n.qu-split > button:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 1px;\n  position: relative;\n  z-index: 1;\n}\n/* 按下（选上了）：整个外框和次要按钮的按下态一样 */\n.qu-split[data-pressed] {\n  background: color-mix(in srgb, var(--qu-primary) 12%, var(--qu-surface));\n  color: var(--qu-primary-deep);\n  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--qu-primary) 45%, transparent);\n}\n.qu-split[data-pressed] .qu-split-menu::before {\n  background: color-mix(in srgb, var(--qu-primary) 35%, transparent);\n}\n/* 主按钮的样子（variant primary）：「开始」这类带几种开始方式的主操作 */\n.qu-split[data-variant=\"primary\"] {\n  background-color: var(--qu-primary);\n  background-image: var(--qu-primary-sheen, none);\n  color: var(--qu-on-primary);\n  box-shadow: var(--qu-shadow-primary);\n}\n.qu-split[data-variant=\"primary\"] > .qu-split-menu {\n  color: var(--qu-on-primary);\n}\n.qu-split[data-variant=\"primary\"] > .qu-split-menu::before {\n  background: color-mix(in srgb, var(--qu-on-primary) 35%, transparent);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-split[data-variant=\"primary\"] > button:hover {\n    background: color-mix(in srgb, var(--qu-on-primary) 12%, transparent);\n  }\n  .qu-split[data-variant=\"primary\"] > .qu-split-menu:hover {\n    color: var(--qu-on-primary);\n  }\n}\n/* 选上了的勾：挂在整个按钮的右下外角，不压住箭头 */\n.qu-split-check {\n  position: absolute;\n  right: -5px;\n  bottom: -5px;\n  width: 14px;\n  height: 14px;\n  border-radius: 50%;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  background: var(--qu-primary);\n  color: var(--qu-on-primary);\n  box-shadow: 0 0 0 2px var(--qu-bg);\n  pointer-events: none;\n}\n.qu-split-check svg {\n  width: 9px;\n  height: 9px;\n  stroke-width: 3;\n}\n.qu-split[data-disabled] {\n  opacity: 0.45;\n  pointer-events: none;\n}\n\n/* 切换按钮（pressed）：非 ghost 变体也有按下态——可取消的胶囊、星期几、成员多选 */\n.qu-btn[data-variant=\"secondary\"][aria-pressed=\"true\"] {\n  background: color-mix(in srgb, var(--qu-primary) 12%, var(--qu-surface));\n  color: var(--qu-primary-deep);\n  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--qu-primary) 45%, transparent);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-btn[data-variant=\"secondary\"][aria-pressed=\"true\"]:hover {\n    background: color-mix(in srgb, var(--qu-primary) 18%, var(--qu-surface));\n  }\n}\n.qu-btn[data-variant=\"primary\"][aria-pressed=\"true\"] {\n  background: color-mix(in srgb, var(--qu-primary) 80%, var(--qu-fg));\n  box-shadow: none;\n}\n.qu-btn[data-variant=\"danger-soft\"][aria-pressed=\"true\"] {\n  background: color-mix(in srgb, var(--qu-danger) 20%, transparent);\n  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--qu-danger) 40%, transparent);\n}\n/* 小档：22 / 20，主要给图标按钮（输入框里的小叉、气泡旁的编辑） */\n.qu-btn[data-size=\"xs\"],\n.qu-btn[data-size=\"xxs\"] {\n  height: 22px;\n  padding: 0 8px;\n  font-size: var(--qu-fs-xs);\n  border-radius: var(--qu-r-md);\n  gap: 4px;\n}\n.qu-btn[data-size=\"xxs\"] {\n  height: 20px;\n  padding: 0 6px;\n  border-radius: var(--qu-r-sm);\n}\n.qu-btn[data-size=\"xs\"] svg {\n  width: 13px;\n  height: 13px;\n}\n.qu-btn[data-size=\"xxs\"] svg {\n  width: 12px;\n  height: 12px;\n}\n.qu-btn[data-icon-only][data-size=\"xs\"] {\n  width: 22px;\n  padding: 0;\n}\n.qu-btn[data-icon-only][data-size=\"xxs\"] {\n  width: 20px;\n  padding: 0;\n}\n/* toolbar：26，嵌在卡片里的一排工具按钮（输入框的 ＋ / 权限 / 计划 / 模型 / 发送） */\n.qu-btn[data-size=\"toolbar\"] {\n  height: 26px;\n  padding: 0 8px;\n  font-size: var(--qu-fs-sm);\n  border-radius: var(--qu-r-md);\n  gap: 4px;\n}\n.qu-btn[data-size=\"toolbar\"] svg {\n  width: 14px;\n  height: 14px;\n}\n.qu-btn[data-icon-only][data-size=\"toolbar\"] {\n  width: 26px;\n  padding: 0;\n}\n/* tone=\"primary\"：图标 / 文字用主题色，底不变（secondary 的发送钮）；禁用时照常变淡 */\n.qu-btn[data-tone=\"primary\"] {\n  color: var(--qu-primary);\n}\n/* 压在照片 / 视频 / 网页上：毛玻璃底 + 浅色字。令牌由全局补，先带 fallback */\n.qu-btn[data-variant=\"on-media\"] {\n  background: var(--qu-media-glass, rgba(24, 24, 28, 0.58));\n  color: var(--qu-on-media, #fff);\n  -webkit-backdrop-filter: blur(12px) saturate(1.4);\n  backdrop-filter: blur(12px) saturate(1.4);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-btn[data-variant=\"on-media\"]:hover {\n    background: color-mix(in srgb, var(--qu-media-glass, rgba(24, 24, 28, 0.58)) 82%, var(--qu-on-media, #fff));\n  }\n}\n.qu-btn[data-variant=\"on-media\"]:active,\n.qu-btn[data-variant=\"on-media\"][aria-pressed=\"true\"],\n.qu-btn[data-variant=\"on-media\"][aria-expanded=\"true\"] {\n  background: color-mix(in srgb, var(--qu-media-glass, rgba(24, 24, 28, 0.58)) 68%, var(--qu-on-media, #fff));\n}\n.qu-btn[data-variant=\"on-media\"]:focus-visible {\n  outline-color: var(--qu-on-media, #fff);\n}\n\n/* ---------------- Spinner ---------------- */\n.qu-spinner {\n  display: inline-block;\n  width: 14px;\n  height: 14px;\n  border-radius: 50%;\n  background: conic-gradient(from 90deg, transparent 0 15%, currentColor);\n  -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 0);\n  mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 0);\n  animation: qu-spin 0.8s linear infinite;\n  flex: none;\n}\n/* 带文字的转圈：圆环 + 文字一行，次要色 */\n.qu-spin-text {\n  display: inline-flex;\n  align-items: center;\n  gap: 8px;\n  color: var(--qu-muted);\n  font-size: var(--qu-fs-sm);\n}\n/* 区域加载：在区域里居中 */\n.qu-loading {\n  display: grid;\n  place-items: center;\n  width: 100%;\n}\n/* 下拉列表里的「加载中」一行 */\n.qu-menu-loading {\n  display: flex;\n  padding: 8px 9px;\n}\n@keyframes qu-spin {\n  to {\n    transform: rotate(360deg);\n  }\n}\n\n/* ---------------- Input / Textarea ---------------- */\n.qu-input {\n  position: relative;\n  display: flex;\n  align-items: center;\n  gap: 7px;\n  width: 100%;\n  height: var(--qu-h-md);\n  padding: 0 10px;\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-lg);\n  background: var(--qu-surface);\n  color: var(--qu-fg);\n  transition: border-color var(--qu-dur-fast), box-shadow var(--qu-dur-fast);\n}\n.qu-input[data-size=\"sm\"] {\n  height: var(--qu-h-sm);\n  border-radius: var(--qu-r-md);\n  padding: 0 8px;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-input:hover {\n  border-color: var(--qu-border-strong);\n}\n}\n.qu-input:focus-within {\n  border-color: var(--qu-primary);\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--qu-primary) 14%, transparent);\n}\n.qu-input[aria-invalid=\"true\"] {\n  border-color: color-mix(in srgb, var(--qu-danger) 60%, var(--qu-border));\n}\n.qu-input[aria-invalid=\"true\"]:focus-within {\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--qu-danger) 14%, transparent);\n}\n.qu-input[data-disabled] {\n  background: var(--qu-surface-2);\n  opacity: 0.6;\n}\n.qu-input input,\n.qu-input textarea {\n  flex: 1;\n  min-width: 0;\n  height: 100%;\n  border: 0;\n  outline: 0;\n  padding: 0;\n  margin: 0;\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  font-size: var(--qu-fs-md);\n}\n.qu-input[data-size=\"sm\"] input {\n  font-size: var(--qu-fs-sm);\n}\n.qu-input input::placeholder,\n.qu-input textarea::placeholder {\n  color: var(--qu-subtle);\n}\n.qu-input-affix {\n  display: inline-flex;\n  align-items: center;\n  color: var(--qu-subtle);\n  flex: none;\n  font-size: var(--qu-fs-sm);\n}\n.qu-input-affix svg {\n  width: 14px;\n  height: 14px;\n}\n.qu-input[data-multiline] {\n  height: auto;\n  align-items: stretch;\n  padding: 8px 10px;\n}\n.qu-input textarea {\n  resize: vertical;\n  min-height: 64px;\n  line-height: var(--qu-lh-md);\n}\n.qu-input[data-resizable] {\n  position: relative;\n}\n.qu-input[data-resizable] textarea {\n  resize: none;\n}\n/* 大号（44）：命令面板 / 搜索页顶上的输入框 */\n.qu-input[data-size=\"lg\"] {\n  height: 44px;\n  padding: 0 14px;\n  gap: 10px;\n  border-radius: var(--qu-r-xl);\n}\n.qu-input[data-size=\"lg\"] input {\n  font-size: var(--qu-fs-lg);\n}\n.qu-input[data-size=\"lg\"] > .qu-input-affix > svg {\n  width: 16px;\n  height: 16px;\n}\n/* 无边框：嵌在面板里，靠面板自己的分隔线 */\n.qu-input[data-variant=\"borderless\"],\n.qu-input[data-variant=\"borderless\"]:focus-within {\n  border-color: transparent;\n  background: transparent;\n  box-shadow: none;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-input[data-variant=\"borderless\"]:hover {\n  border-color: transparent;\n  background: transparent;\n  box-shadow: none;\n}\n}\n/* SearchInput 的清空按钮：贴右边；有它时藏掉 WebKit 自带的小叉 */\n.qu-input-clear {\n  margin-right: -4px;\n}\n.qu-input:has(.qu-input-clear) input::-webkit-search-cancel-button {\n  -webkit-appearance: none;\n  display: none;\n}\n/* 触屏：没有悬停，拖动改高的抓手只会挡手指；原生右下角抓手也藏掉 */\n@media (hover: none) and (pointer: coarse) {\n  .qu-input textarea {\n    resize: none;\n  }\n  .qu-input[data-resizable] > .qu-resize {\n    display: none;\n  }\n}\n\n/* ---------------- ResizeHandle：贴边的抓手，容器悬停 / 聚焦 / 拖动时显出 ---------------- */\n.qu-resize {\n  position: absolute;\n  left: 50%;\n  z-index: 1;\n  width: 72px;\n  height: 12px;\n  transform: translateX(-50%);\n  display: grid;\n  place-items: center;\n  cursor: ns-resize;\n  touch-action: none;\n  border-radius: var(--qu-r-pill);\n  outline: none;\n}\n.qu-resize[data-edge=\"top\"] {\n  top: -6px;\n}\n.qu-resize[data-edge=\"bottom\"] {\n  bottom: -6px;\n}\n.qu-resize-bar {\n  width: 40px;\n  height: 4px;\n  border-radius: var(--qu-r-pill);\n  background: var(--qu-surface);\n  box-shadow: inset 0 0 0 1px var(--qu-border-strong);\n  opacity: 0;\n  transition: opacity var(--qu-dur) var(--qu-ease), width var(--qu-dur) var(--qu-ease), background var(--qu-dur) var(--qu-ease);\n}\n\n.qu-resize:focus-visible .qu-resize-bar,\n.qu-resize[data-dragging] .qu-resize-bar {\n  opacity: 1;\n}\n@media (hover: hover) and (pointer: fine) {\n  :hover > .qu-resize .qu-resize-bar {\n  opacity: 1;\n}\n}\n\n.qu-resize[data-dragging] .qu-resize-bar {\n  width: 56px;\n  background: var(--qu-fill);\n  box-shadow: inset 0 0 0 1px var(--qu-control-border);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-resize:hover .qu-resize-bar {\n  width: 56px;\n  background: var(--qu-fill);\n  box-shadow: inset 0 0 0 1px var(--qu-control-border);\n}\n}\n.qu-resize:focus-visible .qu-resize-bar {\n  box-shadow: 0 0 0 2px var(--qu-primary);\n}\n/* 拖动时整页不选字、光标保持上下箭头 */\n[data-qu-resizing],\n[data-qu-resizing] * {\n  cursor: ns-resize !important;\n  user-select: none !important;\n  -webkit-user-select: none !important;\n}\n/* 左右边：贴边一整条竖线，悬停 / 拖动 / 聚焦时显出主色 */\n.qu-resize[data-edge=\"left\"],\n.qu-resize[data-edge=\"right\"] {\n  top: 0;\n  bottom: 0;\n  left: auto;\n  width: 8px;\n  height: auto;\n  transform: none;\n  cursor: ew-resize;\n  border-radius: 0;\n}\n.qu-resize[data-edge=\"left\"] {\n  left: -4px;\n}\n.qu-resize[data-edge=\"right\"] {\n  right: -4px;\n}\n.qu-resize[data-edge=\"left\"] .qu-resize-bar,\n.qu-resize[data-edge=\"right\"] .qu-resize-bar {\n  width: 2px;\n  height: 100%;\n  border-radius: 0;\n  background: transparent;\n  box-shadow: none;\n  opacity: 1;\n  transition: background var(--qu-dur-fast) var(--qu-ease);\n}\n@media (hover: hover) and (pointer: fine) {\n  :hover > .qu-resize[data-edge=\"left\"] .qu-resize-bar,:hover > .qu-resize[data-edge=\"right\"] .qu-resize-bar {\n  background: transparent;\n}\n}\n\n.qu-resize[data-edge=\"left\"][data-dragging] .qu-resize-bar,\n.qu-resize[data-edge=\"right\"][data-dragging] .qu-resize-bar,\n.qu-resize[data-edge=\"left\"]:focus-visible .qu-resize-bar,\n.qu-resize[data-edge=\"right\"]:focus-visible .qu-resize-bar {\n  width: 2px;\n  background: var(--qu-primary);\n  box-shadow: none;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-resize[data-edge=\"left\"]:hover .qu-resize-bar,.qu-resize[data-edge=\"right\"]:hover .qu-resize-bar {\n  width: 2px;\n  background: var(--qu-primary);\n  box-shadow: none;\n}\n}\n[data-qu-resizing=\"x\"],\n[data-qu-resizing=\"x\"] * {\n  cursor: ew-resize !important;\n}\n\n/* ---------------- Field ---------------- */\n.qu-field {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  min-width: 0;\n}\n.qu-field-label {\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  color: var(--qu-muted);\n  font-weight: var(--qu-fw-medium);\n}\n.qu-field-error {\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  color: var(--qu-danger-text);\n}\n\n/* ---------------- 原生表单控件（普通 HTML 页面用：工作台、小窗） ----------------\n * 直接给 <input> / <select> / <textarea> 加 class=\"qu-control\"，或者给外层（form、div）加 class=\"qu-form\"，里面的原生控件都套上。\n * 样子和 .qu-input 一样（高度、边框、圆角、聚焦光圈），<select> 去掉系统外观、自画箭头（系统外观的 select 不认 min-height / padding）。\n * 全用 :where，优先级为 0：页面自己的样式照样能盖。data-size=\"sm\" / \"lg\" 换高度；aria-invalid=\"true\" 标红。\n */\n:where(.qu-control, .qu-form :is(input:not([type=\"checkbox\"], [type=\"radio\"], [type=\"range\"], [type=\"file\"], [type=\"color\"], [type=\"hidden\"]), select, textarea)) {\n  box-sizing: border-box;\n  width: 100%;\n  min-width: 0;\n  height: var(--qu-h-md);\n  margin: 0;\n  padding: 0 10px;\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-lg);\n  background-color: var(--qu-surface);\n  color: var(--qu-fg);\n  font: inherit;\n  font-size: var(--qu-fs-md);\n  line-height: normal;\n  outline: 0;\n  transition: border-color var(--qu-dur-fast), box-shadow var(--qu-dur-fast);\n}\n:where(select.qu-control, .qu-form select) {\n  appearance: none;\n  -webkit-appearance: none;\n  padding-right: 28px;\n  background-image: linear-gradient(45deg, transparent 50%, var(--qu-subtle) 50%), linear-gradient(135deg, var(--qu-subtle) 50%, transparent 50%);\n  background-position: calc(100% - 15px) 50%, calc(100% - 10px) 50%;\n  background-size: 5px 5px;\n  background-repeat: no-repeat;\n  cursor: pointer;\n}\n:where(select.qu-control[multiple], .qu-form select[multiple]) {\n  height: auto;\n  padding: 4px;\n  background-image: none;\n}\n:where(textarea.qu-control, .qu-form textarea) {\n  height: auto;\n  min-height: 72px;\n  padding: 8px 10px;\n  line-height: var(--qu-lh-md);\n  resize: vertical;\n}\n:where(.qu-control, .qu-form :is(input, select, textarea))::placeholder {\n  color: var(--qu-subtle);\n}\n@media (hover: hover) and (pointer: fine) {\n  :where(.qu-control, .qu-form :is(input, select, textarea)):hover:not(:disabled, :focus) {\n    border-color: var(--qu-border-strong);\n  }\n}\n:where(.qu-control, .qu-form :is(input, select, textarea)):focus {\n  border-color: var(--qu-primary);\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--qu-primary) 14%, transparent);\n}\n:where(.qu-control, .qu-form :is(input, select, textarea))[aria-invalid=\"true\"] {\n  border-color: color-mix(in srgb, var(--qu-danger) 60%, var(--qu-border));\n}\n:where(.qu-control, .qu-form :is(input, select, textarea)):disabled {\n  background-color: var(--qu-surface-2);\n  opacity: 0.6;\n  cursor: not-allowed;\n}\n:where(.qu-control[data-size=\"sm\"], .qu-form[data-size=\"sm\"] :is(input, select)) {\n  height: var(--qu-h-sm);\n  border-radius: var(--qu-r-md);\n  padding-left: 8px;\n  font-size: var(--qu-fs-sm);\n}\n:where(.qu-control[data-size=\"lg\"], .qu-form[data-size=\"lg\"] :is(input, select)) {\n  height: 40px;\n}\n:where(input.qu-control, .qu-form input):is([type=\"checkbox\"], [type=\"radio\"]) {\n  width: 16px;\n  height: 16px;\n  margin: 0;\n  accent-color: var(--qu-primary);\n  cursor: pointer;\n}\n:where(input.qu-control[type=\"range\"], .qu-form input[type=\"range\"]) {\n  accent-color: var(--qu-primary);\n}\n:where(.qu-form label) {\n  display: grid;\n  gap: 4px;\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  color: var(--qu-muted);\n}\n:where(.qu-form label):has(> input:is([type=\"checkbox\"], [type=\"radio\"])) {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  color: var(--qu-fg);\n  font-size: var(--qu-fs-md);\n}\n\n/* ---------------- Select ---------------- */\n.qu-select {\n  position: relative;\n  display: inline-flex;\n  min-width: 140px;\n}\n.qu-select[data-block] {\n  display: flex;\n  width: 100%;\n}\n.qu-select-trigger {\n  appearance: none;\n  width: 100%;\n  height: var(--qu-h-md);\n  padding: 0 8px 0 11px;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  border: 0;\n  border-radius: var(--qu-r-lg);\n  background: var(--qu-surface);\n  color: var(--qu-fg);\n  font: inherit;\n  font-size: var(--qu-fs-md);\n  box-shadow: var(--qu-shadow-raised);\n  cursor: pointer;\n  text-align: left;\n  transition: background var(--qu-dur-fast);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-select-trigger:hover {\n  background: var(--qu-surface-2);\n}\n}\n.qu-select[data-size=\"sm\"] .qu-select-trigger {\n  height: var(--qu-h-sm);\n  font-size: var(--qu-fs-sm);\n  border-radius: var(--qu-r-md);\n  padding: 0 6px 0 9px;\n}\n.qu-select-value {\n  flex: 1;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-select-value[data-placeholder] {\n  color: var(--qu-subtle);\n}\n.qu-select-chev {\n  width: 14px;\n  height: 14px;\n  color: var(--qu-subtle);\n  flex: none;\n  transition: transform var(--qu-dur) var(--qu-ease);\n}\n.qu-select-trigger[aria-expanded=\"true\"] .qu-select-chev {\n  transform: rotate(180deg);\n}\n.qu-select-trigger:disabled {\n  opacity: 0.45;\n  cursor: default;\n}\n\n/* ---------------- Popover / Menu ---------------- */\n.qu-pop {\n  position: fixed;\n  z-index: var(--qu-z-pop, 1020);\n  min-width: 160px;\n  max-width: 320px;\n  max-height: 320px;\n  overflow: auto;\n  padding: 5px;\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-lg);\n  background: var(--qu-glass);\n  -webkit-backdrop-filter: blur(16px) saturate(1.2);\n  backdrop-filter: blur(16px) saturate(1.2);\n  box-shadow: var(--qu-shadow-pop);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  color: var(--qu-fg);\n  animation: qu-pop-in var(--qu-dur) var(--qu-ease-spring);\n  transform-origin: top center;\n}\n@keyframes qu-pop-in {\n  from {\n    opacity: 0;\n    transform: translateY(-4px) scale(0.98);\n  }\n}\n.qu-menu-item {\n  display: flex;\n  align-items: center;\n  gap: 9px;\n  width: 100%;\n  min-height: 30px;\n  padding: 5px 9px;\n  border: 0;\n  border-radius: var(--qu-r-md);\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  text-align: left;\n  cursor: default;\n}\n.qu-menu-item[data-active] {\n  background: var(--qu-hover);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-menu-item:hover:not(:disabled) {\n  background: var(--qu-hover);\n}\n}\n.qu-menu-item:disabled {\n  opacity: 0.45;\n}\n.qu-menu-item svg {\n  width: 14px;\n  height: 14px;\n  color: var(--qu-muted);\n  flex: none;\n}\n.qu-menu-item[data-danger] {\n  color: var(--qu-danger-text);\n}\n.qu-menu-item[data-danger] svg {\n  color: var(--qu-danger-text);\n}\n.qu-menu-label {\n  flex: 1;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-menu-desc {\n  display: block;\n  color: var(--qu-subtle);\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n}\n.qu-menu-shortcut {\n  margin-left: auto;\n  color: var(--qu-subtle);\n  font-family: var(--qu-font-mono);\n  font-size: 10.5px;\n}\n.qu-menu-check {\n  margin-left: auto;\n  color: var(--qu-primary);\n}\n.qu-menu-check svg {\n  color: var(--qu-primary);\n}\n/* 两行的项（带 desc）：图标和右侧标记对齐第一行（标题），不放两行中间 */\n.qu-menu-item[data-desc] {\n  align-items: flex-start;\n}\n.qu-menu-item[data-desc] > .qu-menu-icon,\n.qu-menu-item[data-desc] > .qu-menu-shortcut,\n.qu-menu-item[data-desc] > .qu-menu-keys,\n.qu-menu-item[data-desc] > .qu-menu-check,\n.qu-menu-item[data-desc] > .qu-menu-trail {\n  height: 1lh;\n  align-items: center;\n}\n.qu-menu-item[data-desc] > .qu-menu-shortcut {\n  display: inline-flex;\n}\n/* 图标外包一层，方便挂小红点 */\n.qu-menu-icon {\n  position: relative;\n  display: inline-flex;\n  flex: none;\n}\n.qu-menu-icon[data-dot]::after {\n  content: \"\";\n  position: absolute;\n  top: -2px;\n  right: -3px;\n  width: 6px;\n  height: 6px;\n  border-radius: 50%;\n  background: var(--qu-ind-danger);\n  box-shadow: 0 0 0 1.5px var(--qu-surface);\n}\n/* 右侧小标记：↗ 外部链接、› 子菜单 */\n.qu-menu-trail {\n  display: inline-flex;\n  flex: none;\n  color: var(--qu-subtle);\n}\n.qu-menu-item .qu-menu-trail svg {\n  width: 12px;\n  height: 12px;\n  color: var(--qu-subtle);\n}\n/* 快捷键画成一格一格的键 */\n.qu-menu-keys {\n  display: inline-flex;\n  gap: 3px;\n  flex: none;\n}\n.qu-menu-keys .qu-kbd {\n  min-width: 18px;\n  height: 18px;\n  padding: 0 4px;\n  font-size: 10.5px;\n}\n/* 子菜单开着时，父项保持高亮 */\n.qu-menu-item[aria-expanded=\"true\"] {\n  background: var(--qu-hover);\n}\n\n/* 子菜单：顶部（搜索 / 自定义）+ 可滚动列表 + 固定底部 */\n.qu-pop.qu-submenu {\n  display: flex;\n  flex-direction: column;\n  overflow: hidden;\n  min-width: 200px;\n  max-width: 360px;\n}\n.qu-submenu-head {\n  flex: none;\n  padding: 1px 1px 5px;\n}\n.qu-submenu-list {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow: auto;\n}\n.qu-submenu-foot {\n  flex: none;\n  margin-top: 4px;\n  padding-top: 4px;\n  border-top: 1px solid var(--qu-border);\n}\n\n.qu-menu-sep {\n  height: 1px;\n  background: var(--qu-border);\n  margin: 4px 6px;\n}\n.qu-menu-group {\n  padding: 6px 9px 3px;\n  font-size: 10.5px;\n  color: var(--qu-subtle);\n  letter-spacing: 0.04em;\n}\n/* { group, desc }：组标题下一行说明 */\n.qu-menu-group[data-desc],\n.qu-as-group[data-desc] {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n.qu-menu-group-desc {\n  font-size: 11px;\n  letter-spacing: 0;\n  color: var(--qu-muted);\n  line-height: 15px;\n  text-wrap: pretty;\n}\n.qu-as-group .qu-menu-group-desc {\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n}\n/* Select 分组 / 层级缩进 */\n.qu-menu-groupbox + .qu-menu-groupbox,\n.qu-menu-item + .qu-menu-groupbox {\n  margin-top: 4px;\n}\n.qu-menu-item[data-level] {\n  padding-left: calc(9px + var(--qu-level, 1) * 16px);\n}\n\n/* gap-menu：往上弹的浮层从下往上长 */\n.qu-pop[data-side=\"top\"] {\n  transform-origin: bottom center;\n  animation-name: qu-pop-in-up;\n}\n.qu-pop[data-side=\"top\"][data-state=\"closed\"] {\n  animation-name: qu-pop-out-up;\n}\n@keyframes qu-pop-in-up {\n  from {\n    opacity: 0;\n    transform: translateY(4px) scale(0.98);\n  }\n}\n@keyframes qu-pop-out-up {\n  to {\n    opacity: 0;\n    transform: translateY(4px) scale(0.98);\n  }\n}\n/* gap-menu：Dropdown 的 header / content / footer（头尾固定，中间滚动） */\n.qu-pop.qu-menu-panel {\n  display: flex;\n  flex-direction: column;\n  overflow: hidden;\n  max-height: 480px;\n}\n.qu-menu-head {\n  flex: none;\n  padding: 2px 2px 6px;\n  margin-bottom: 4px;\n  border-bottom: 1px solid var(--qu-border);\n}\n.qu-menu-body {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow: auto;\n}\n.qu-menu-foot {\n  flex: none;\n  margin-top: 4px;\n  padding-top: 4px;\n  border-top: 1px solid var(--qu-border);\n}\n/* 右侧灰字（用时、数量） */\n.qu-menu-meta {\n  margin-left: auto;\n  flex: none;\n  color: var(--qu-subtle);\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  font-variant-numeric: tabular-nums;\n}\n/* item.metaTone：右侧那段字带强调色（「连接」这类可点提示） */\n.qu-menu-meta[data-tone=\"primary\"],\n.qu-as-meta[data-tone=\"primary\"] {\n  color: var(--qu-primary-deep);\n  font-weight: var(--qu-fw-medium);\n}\n.qu-menu-meta[data-tone=\"ok\"],\n.qu-as-meta[data-tone=\"ok\"] {\n  color: var(--qu-ok-text);\n}\n.qu-menu-meta[data-tone=\"warn\"],\n.qu-as-meta[data-tone=\"warn\"] {\n  color: var(--qu-warn);\n}\n.qu-menu-meta[data-tone=\"danger\"],\n.qu-as-meta[data-tone=\"danger\"] {\n  color: var(--qu-danger-text);\n}\n.qu-menu-item[data-desc] > .qu-menu-meta {\n  display: inline-flex;\n  height: 1lh;\n  align-items: center;\n}\n/* 带行内操作的行：整行一起高亮，按钮并排在右边 */\n.qu-menu-row {\n  display: flex;\n  align-items: center;\n  border-radius: var(--qu-r-md);\n}\n.qu-menu-row[data-active] {\n  background: var(--qu-hover);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-menu-row:hover {\n  background: var(--qu-hover);\n}\n}\n.qu-menu-row > .qu-menu-item {\n  flex: 1;\n  min-width: 0;\n}\n.qu-menu-row > .qu-menu-item[data-active] {\n  background: transparent;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-menu-row > .qu-menu-item:hover:not(:disabled) {\n  background: transparent;\n}\n}\n.qu-menu-actions {\n  display: inline-flex;\n  flex: none;\n  gap: 2px;\n  padding-right: 4px;\n}\n.qu-menu-act {\n  appearance: none;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  height: 24px;\n  min-width: 24px;\n  padding: 0 7px;\n  border: 0;\n  border-radius: var(--qu-r-md);\n  background: transparent;\n  color: var(--qu-muted);\n  font: inherit;\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  cursor: default;\n}\n.qu-menu-act[data-icon-only] {\n  width: 24px;\n  padding: 0;\n}\n.qu-menu-act svg {\n  width: 14px;\n  height: 14px;\n}\n\n.qu-menu-act[data-active] {\n  background: var(--qu-press);\n  color: var(--qu-fg);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-menu-act:hover:not(:disabled) {\n  background: var(--qu-press);\n  color: var(--qu-fg);\n}\n}\n.qu-menu-act[data-active] {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: -2px;\n}\n.qu-menu-act[data-danger] {\n  color: var(--qu-danger-text);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-menu-act[data-danger]:hover:not(:disabled) {\n  color: var(--qu-danger-text);\n}\n}\n.qu-menu-act:disabled {\n  opacity: 0.45;\n}\n.qu-menu-row:not(:hover):not([data-active]) .qu-menu-act[data-hover] {\n  display: none;\n}\n@media (hover: none) and (pointer: coarse) {\n  .qu-menu-row:not(:hover):not([data-active]) .qu-menu-act[data-hover] {\n    display: inline-flex;\n  }\n}\n/* 行内输入、确认块、自定义行 */\n.qu-menu-field {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 3px 4px 3px 9px;\n}\n.qu-menu-field > .qu-input {\n  flex: 1;\n  min-width: 0;\n}\n.qu-menu-confirm {\n  margin: 2px 0;\n  padding: 8px 9px;\n  border-radius: var(--qu-r-md);\n  background: var(--qu-hover);\n}\n.qu-menu-confirm[data-danger] {\n  background: var(--qu-danger-soft);\n}\n.qu-menu-confirm-text {\n  color: var(--qu-fg);\n  line-height: var(--qu-lh-sm);\n}\n.qu-menu-confirm-actions {\n  display: flex;\n  justify-content: flex-end;\n  gap: 6px;\n  margin-top: 6px;\n}\n\n/* ---------------- Switch ---------------- */\n.qu-switch {\n  appearance: none;\n  position: relative;\n  width: 34px;\n  height: 20px;\n  margin: 0;\n  padding: 0;\n  border: 0;\n  border-radius: var(--qu-r-pill);\n  background: var(--qu-fill);\n  box-shadow: inset 0 0 0 1px var(--qu-border-strong);\n  cursor: pointer;\n  transition: background var(--qu-dur) var(--qu-ease), box-shadow var(--qu-dur);\n  flex: none;\n}\n.qu-switch::after {\n  content: \"\";\n  position: absolute;\n  top: 3px;\n  left: 3px;\n  width: 14px;\n  height: 14px;\n  border-radius: var(--qu-r-pill);\n  background: #fff;\n  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);\n  transition: transform var(--qu-dur-slow) var(--qu-ease-overshoot),\n    width var(--qu-dur) var(--qu-ease-overshoot);\n}\n.qu-switch:active::after {\n  width: 18px;\n}\n.qu-switch[aria-checked=\"true\"] {\n  background: var(--qu-primary);\n  box-shadow: none;\n}\n.qu-switch[aria-checked=\"true\"]::after {\n  transform: translateX(14px);\n  background: var(--qu-switch-thumb-on, #fff);\n}\n.qu-switch[aria-checked=\"true\"]:active::after {\n  transform: translateX(10px);\n}\n.qu-switch[data-size=\"sm\"] {\n  width: 28px;\n  height: 16px;\n}\n.qu-switch[data-size=\"sm\"]::after {\n  top: 2px;\n  left: 2px;\n  width: 12px;\n  height: 12px;\n}\n.qu-switch[data-size=\"sm\"][aria-checked=\"true\"]::after {\n  transform: translateX(12px);\n}\n.qu-switch:disabled {\n  opacity: 0.45;\n  cursor: default;\n}\n\n/* ---------------- Checkbox / Radio ---------------- */\n.qu-choice {\n  display: inline-flex;\n  align-items: flex-start;\n  gap: 9px;\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  cursor: pointer;\n  user-select: none;\n  line-height: 18px;\n}\n.qu-choice[data-disabled] {\n  opacity: 0.45;\n  cursor: default;\n}\n.qu-check {\n  appearance: none;\n  margin: 1px 0 0;\n  width: 16px;\n  height: 16px;\n  display: grid;\n  place-items: center;\n  border: 1px solid var(--qu-control-border);\n  border-radius: var(--qu-r-sm);\n  background: var(--qu-surface);\n  color: var(--qu-on-primary);\n  cursor: inherit;\n  flex: none;\n  transition: background var(--qu-dur-fast), border-color var(--qu-dur-fast);\n  padding: 0;\n}\n.qu-check svg {\n  width: 10px;\n  height: 10px;\n}\n.qu-check[aria-checked=\"true\"],\n.qu-check[aria-checked=\"mixed\"] {\n  background: var(--qu-primary);\n  border-color: var(--qu-primary);\n}\n.qu-check[data-radio] {\n  border-radius: 50%;\n}\n.qu-check[data-radio][aria-checked=\"true\"] {\n  background: var(--qu-surface);\n  border: 5px solid var(--qu-primary);\n}\n.qu-choice-text {\n  display: flex;\n  flex-direction: column;\n}\n.qu-choice-desc {\n  color: var(--qu-muted);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n}\n.qu-radio-group {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n}\n.qu-radio-group[data-row] {\n  flex-direction: row;\n  gap: 18px;\n}\n\n/* ---------------- Segmented ---------------- */\n.qu-seg {\n  position: relative;\n  display: inline-flex;\n  padding: 2px;\n  gap: 2px;\n  border-radius: var(--qu-r-lg);\n  background: var(--qu-fill);\n  isolation: isolate;\n}\n.qu-seg-thumb {\n  position: absolute;\n  top: 2px;\n  bottom: 2px;\n  left: 0;\n  z-index: -1;\n  border-radius: var(--qu-r-md);\n  background: var(--qu-seg-thumb);\n  box-shadow: var(--qu-seg-thumb-shadow);\n  pointer-events: none;\n}\n.qu-seg-thumb[data-animate] {\n  transition: transform 260ms var(--qu-ease-spring), width 260ms var(--qu-ease-spring);\n}\n.qu-seg[data-block] {\n  display: flex;\n}\n.qu-seg-item {\n  appearance: none;\n  flex: 1;\n  height: 28px;\n  padding: 0 12px;\n  border: 0;\n  border-radius: var(--qu-r-md);\n  background: transparent;\n  color: var(--qu-muted);\n  font: inherit;\n  font-size: var(--qu-fs-sm);\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background var(--qu-dur-fast), color var(--qu-dur-fast), box-shadow var(--qu-dur-fast);\n}\n/* sm 字号和 sm 按钮一样（fs-sm）：原来用 fs-xs，放在 28px 按钮旁边显小（用户 12-06 侧栏 任务/助理） */\n.qu-seg[data-size=\"sm\"] .qu-seg-item {\n  height: 24px;\n  padding: 0 10px;\n  font-size: var(--qu-fs-sm);\n}\n.qu-seg-item svg {\n  width: 14px;\n  height: 14px;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-seg-item:hover {\n  color: var(--qu-fg);\n}\n}\n.qu-seg-item[aria-checked=\"true\"] {\n  background: var(--qu-seg-thumb);\n  color: var(--qu-fg);\n  font-weight: var(--qu-fw-medium);\n  box-shadow: var(--qu-seg-thumb-shadow);\n}\n.qu-seg[data-thumb] .qu-seg-item[aria-checked=\"true\"] {\n  background: transparent;\n  box-shadow: none;\n}\n/* role=\"tablist\" 时选中项用 aria-selected */\n.qu-seg-item[aria-selected=\"true\"] {\n  background: var(--qu-seg-thumb);\n  color: var(--qu-fg);\n  font-weight: var(--qu-fw-medium);\n  box-shadow: var(--qu-seg-thumb-shadow);\n}\n.qu-seg[data-thumb] .qu-seg-item[aria-selected=\"true\"] {\n  background: transparent;\n  box-shadow: none;\n}\n.qu-seg-item:disabled {\n  opacity: 0.45;\n  cursor: default;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-seg-item:disabled:hover {\n  color: var(--qu-muted);\n}\n}\n.qu-seg[data-disabled] {\n  opacity: 0.55;\n}\n.qu-seg[data-disabled] .qu-seg-item:disabled {\n  opacity: 1;\n}\n/* 超过 4 项：放不下就横向滚动（不显示滚动条），焦点框收进格子里免得被裁 */\n.qu-seg[data-many] {\n  max-width: 100%;\n  overflow-x: auto;\n  scrollbar-width: none;\n  overscroll-behavior-x: contain;\n}\n.qu-seg[data-many]::-webkit-scrollbar {\n  display: none;\n}\n.qu-seg[data-many] .qu-seg-item:focus-visible {\n  outline-offset: -2px;\n}\n/* labels=\"selected\"：只有选中项带文字，其余只剩图标；宽度由 JS 做 FLIP 过渡 */\n/* 只显示选中项文字：底色画在 ::before 上，切换时它和滑块一起用 transform 伸缩（useSegFlip），不动 width */\n.qu-seg[data-labels=\"selected\"] {\n  background: none;\n}\n.qu-seg[data-labels=\"selected\"]::before {\n  content: \"\";\n  position: absolute;\n  inset: 0;\n  z-index: -2;\n  border-radius: inherit;\n  background: var(--qu-fill);\n  transform-origin: 0 0;\n  pointer-events: none;\n}\n.qu-seg[data-labels=\"selected\"] .qu-seg-thumb {\n  transform-origin: 0 0;\n}\n.qu-seg[data-labels=\"selected\"] .qu-seg-item {\n  flex: none;\n  min-width: 0;\n  overflow: hidden;\n  padding: 0 9px;\n}\n.qu-seg[data-labels=\"selected\"][data-block] .qu-seg-item[aria-checked=\"true\"],\n.qu-seg[data-labels=\"selected\"][data-block] .qu-seg-item[aria-selected=\"true\"] {\n  flex: 1 0 auto;\n}\n/* 项上的角标（Segmented options[].badge）：有图标时贴图标右上角，描一圈轨道底色跟图标分开 */\n.qu-seg-icon {\n  position: relative;\n  display: inline-flex;\n  flex: none;\n}\n.qu-seg-icon > .qu-seg-badge {\n  position: absolute;\n  top: -4px;\n  left: calc(100% - 6px);\n  box-shadow: 0 0 0 1.5px var(--qu-bg);\n}\n.qu-seg-icon > .qu-seg-badge[data-dot] {\n  top: -2px;\n  left: calc(100% - 5px);\n  width: 7px;\n  min-width: 7px;\n  height: 7px;\n}\n.qu-seg-label {\n  min-width: 0;\n  overflow: hidden;\n  white-space: nowrap;\n}\n\n/* ---------------- Tabs ---------------- */\n.qu-tabs {\n  position: relative;\n  display: flex;\n  gap: 4px;\n  /* 底线画在里面（不是 border）：放不下时整排横向滚动，滚动框会裁掉框外的东西，下划线和底线都得在框内 */\n  box-shadow: inset 0 -1px 0 var(--qu-border);\n  overflow-x: auto;\n  overflow-y: hidden;\n  overscroll-behavior-x: contain;\n  scrollbar-width: none;\n}\n.qu-tabs::-webkit-scrollbar {\n  display: none;\n}\n.qu-tab {\n  appearance: none;\n  position: relative;\n  flex: none;\n  white-space: nowrap;\n  height: 34px;\n  padding: 0 10px;\n  border: 0;\n  background: transparent;\n  color: var(--qu-muted);\n  font: inherit;\n  font-size: var(--qu-fs-md);\n  cursor: pointer;\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-tab:hover {\n  color: var(--qu-fg);\n}\n}\n.qu-tab[aria-selected=\"true\"] {\n  color: var(--qu-fg);\n  font-weight: var(--qu-fw-medium);\n}\n/* 下划线：有滑块元素时用它（切换时滑过去），量不到时退回伪元素 */\n.qu-tabs-bar {\n  position: absolute;\n  left: 0;\n  bottom: 0;\n  height: 2px;\n  border-radius: 2px;\n  background: var(--qu-fg);\n  pointer-events: none;\n  clip-path: inset(0 10px);\n}\n.qu-tabs-bar[data-animate] {\n  transition: transform 260ms var(--qu-ease-spring), width 260ms var(--qu-ease-spring);\n}\n.qu-tabs:not([data-bar]) .qu-tab[aria-selected=\"true\"]::after {\n  content: \"\";\n  position: absolute;\n  left: 10px;\n  right: 10px;\n  bottom: 0;\n  height: 2px;\n  border-radius: 2px;\n  background: var(--qu-fg);\n}\n.qu-tab-count {\n  font-size: var(--qu-fs-xs);\n  color: var(--qu-subtle);\n  font-weight: 400;\n}\n/* variant=\"pill\"：胶囊筛选（原 qph-pill），选中项浅底加粗，没有下划线，放不下换行 */\n.qu-tabs[data-variant=\"pill\"] {\n  box-shadow: none;\n  overflow: visible;\n  flex-wrap: wrap;\n  gap: 4px;\n}\n.qu-tabs[data-variant=\"pill\"] .qu-tab {\n  height: var(--qu-h-md);\n  padding: 0 14px;\n  border-radius: var(--qu-r-lg);\n  white-space: nowrap;\n  transition: background var(--qu-dur-fast), color var(--qu-dur-fast);\n}\n.qu-tabs[data-variant=\"pill\"] .qu-tab[aria-selected=\"true\"] {\n  background: var(--qu-hover);\n  font-weight: var(--qu-fw-semibold);\n}\n.qu-tabs[data-variant=\"pill\"] .qu-tab[aria-selected=\"true\"]::after {\n  display: none;\n}\n.qu-tabs[data-variant=\"pill\"] .qu-tab:focus-visible {\n  outline-offset: -2px;\n}\n\n/* size=\"sm\"：紧凑档（面板底部一排筛选） */\n.qu-tabs[data-size=\"sm\"] .qu-tab {\n  height: 30px;\n  padding: 0 8px;\n  gap: 4px;\n  font-size: var(--qu-fs-sm);\n}\n.qu-tabs[data-size=\"sm\"] .qu-tabs-bar {\n  clip-path: inset(0 8px);\n}\n.qu-tabs[data-size=\"sm\"]:not([data-bar]) .qu-tab[aria-selected=\"true\"]::after {\n  left: 8px;\n  right: 8px;\n}\n.qu-tabs[data-variant=\"pill\"][data-size=\"sm\"] {\n  gap: 2px;\n}\n.qu-tabs[data-variant=\"pill\"][data-size=\"sm\"] .qu-tab {\n  height: var(--qu-h-sm);\n  padding: 0 10px;\n  border-radius: var(--qu-r-md);\n}\n\n/* ---------------- Card ---------------- */\n.qu-card {\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-xl);\n  background: var(--qu-surface);\n  padding: 16px;\n  min-width: 0;\n}\n.qu-card[data-elevated] {\n  box-shadow: var(--qu-shadow-card);\n}\n.qu-card[data-interactive] {\n  cursor: pointer;\n  transition: border-color var(--qu-dur-fast), box-shadow var(--qu-dur-fast), transform var(--qu-dur-fast) var(--qu-ease);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-card[data-interactive]:hover {\n  border-color: var(--qu-border-strong);\n  box-shadow: var(--qu-shadow-card);\n}\n}\n/* 选中：1px 淡主题色边框 + 一层很淡的主题色底；不加外圈描边、悬停也不叠阴影（用户 12-03：原来 2px 深色框加阴影很怪） */\n.qu-card[data-selected] {\n  border-color: color-mix(in srgb, var(--qu-primary) 45%, var(--qu-border));\n  background: color-mix(in srgb, var(--qu-primary) 4%, var(--qu-surface));\n  box-shadow: none;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-card[data-interactive][data-selected]:hover {\n  border-color: color-mix(in srgb, var(--qu-primary) 45%, var(--qu-border));\n  background: color-mix(in srgb, var(--qu-primary) 4%, var(--qu-surface));\n  box-shadow: none;\n}\n}\n.qu-card-head {\n  display: flex;\n  align-items: flex-start;\n  gap: 12px;\n}\n/* 只有标题、没有说明时，标题和 36px 的图标框上下居中（用户 12-03：提问卡标题贴在图标框顶上）。 */\n.qu-card-head:not(:has(.qu-card-desc)) {\n  align-items: center;\n}\n.qu-card-icon {\n  width: 36px;\n  height: 36px;\n  border-radius: var(--qu-r-lg);\n  background: var(--qu-surface-2);\n  box-shadow: inset 0 0 0 1px var(--qu-border);\n  display: grid;\n  place-items: center;\n  color: var(--qu-fg);\n  flex: none;\n}\n.qu-card-icon svg {\n  width: 18px;\n  height: 18px;\n}\n.qu-card-titles {\n  flex: 1;\n  min-width: 0;\n}\n.qu-card-title {\n  margin: 0;\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  font-weight: var(--qu-fw-semibold);\n  line-height: 20px;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n}\n.qu-card-desc {\n  margin: 2px 0 0;\n  color: var(--qu-muted);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n}\n.qu-card-extra {\n  flex: none;\n  display: flex;\n  align-items: center;\n  gap: 6px;\n}\n.qu-card-body {\n  margin-top: 12px;\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  color: var(--qu-muted);\n}\n.qu-card-foot {\n  margin-top: 14px;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  justify-content: flex-end;\n}\n/* 单行省略：标题、说明各一行 */\n.qu-card[data-ellipsis] .qu-card-title {\n  display: block;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-card[data-ellipsis] .qu-card-desc {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n/* 说明里的 Status（「出错：…」）也跟着单行省略 */\n.qu-card[data-ellipsis] .qu-card-desc .qu-status {\n  vertical-align: top;\n}\n.qu-card[data-ellipsis] .qu-card-desc .qu-status-text {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n/* 可点卡 + 独立 extra：标题里的按钮用 ::after 盖住整卡；extra、正文 / 底部里的控件浮在上面 */\n.qu-card[data-hit] {\n  position: relative;\n}\n.qu-card-hit {\n  appearance: none;\n  margin: 0;\n  padding: 0;\n  border: 0;\n  background: none;\n  font: inherit;\n  color: inherit;\n  text-align: inherit;\n  cursor: pointer;\n  outline: none;\n  display: inline;\n}\n.qu-card[data-ellipsis] .qu-card-hit {\n  display: block;\n  max-width: 100%;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-card-hit::after {\n  content: \"\";\n  position: absolute;\n  inset: -1px;\n  border-radius: var(--qu-r-xl);\n}\n.qu-card-hit:focus-visible::after {\n  box-shadow: 0 0 0 2px var(--qu-primary);\n}\n.qu-card-hit:disabled {\n  cursor: default;\n}\n.qu-card[data-disabled] {\n  opacity: 0.55;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-card[data-disabled]:hover {\n  border-color: var(--qu-border);\n  box-shadow: none;\n  cursor: default;\n}\n}\n/* extra 本身不挡点击（纯装饰的箭头、标签点了照样打开卡），只有里面的控件浮在覆盖按钮上面 */\n.qu-card[data-hit] .qu-card-extra {\n  pointer-events: none;\n}\n.qu-card[data-hit] .qu-card-extra :is(a, button, input, select, textarea, label, [tabindex]),\n.qu-card[data-hit] .qu-card-body :is(a, button, input, select, textarea, label, [tabindex]),\n.qu-card[data-hit] .qu-card-foot :is(a, button, input, select, textarea, label, [tabindex]) {\n  position: relative;\n  z-index: 1;\n  pointer-events: auto;\n}\n\n/* ---------------- RadioCards ---------------- */\n.qu-radio-cards {\n  display: grid;\n  gap: 8px;\n}\n.qu-radio-cards > .qu-card {\n  padding: 12px 14px;\n}\n.qu-radio-cards > .qu-card:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 2px;\n}\n.qu-radio-cards > .qu-card:disabled {\n  opacity: 0.45;\n  cursor: default;\n  pointer-events: none;\n}\n.qu-radio-card-mark {\n  width: 16px;\n  height: 16px;\n  border-radius: 50%;\n  border: 1px solid var(--qu-control-border);\n  background: var(--qu-surface);\n  color: var(--qu-on-primary);\n  display: grid;\n  place-items: center;\n  transition: background var(--qu-dur-fast), border-color var(--qu-dur-fast);\n}\n.qu-card[data-choice=\"check\"] .qu-radio-card-mark {\n  border-radius: var(--qu-r-sm);\n}\n.qu-card[aria-checked=\"true\"] .qu-radio-card-mark {\n  background: var(--qu-primary);\n  border-color: var(--qu-primary);\n}\n.qu-radio-card-mark svg {\n  width: 10px;\n  height: 10px;\n}\n\n/* ---------------- Settings ---------------- */\n.qu-settings {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n.qu-settings-title {\n  margin: 0 0 0 2px;\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  font-weight: var(--qu-fw-medium);\n  color: var(--qu-muted);\n}\n/* 小节标题：卡片上方那行加粗的字（SectionTitle；SettingsGroup strong 的组标题也是它），右边可以带按钮 */\n.qu-section-head {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  min-height: var(--qu-h-md);\n}\n.qu-section-title {\n  flex: 1;\n  min-width: 0;\n  margin: 0;\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  font-weight: var(--qu-fw-semibold);\n  line-height: 22px;\n  color: var(--qu-fg);\n}\n.qu-section-actions {\n  flex: none;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n}\n.qu-settings-box {\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-xl);\n  background: var(--qu-surface);\n  overflow: hidden;\n}\n/* 设置行：疏一点（用户 12-03「文本有点密集」）——上下 14、单行至少 56、标题和说明隔 3、说明行高 1.5 */\n.qu-row {\n  display: flex;\n  align-items: center;\n  gap: 12px;\n  min-height: 56px;\n  padding: 14px 16px;\n}\n.qu-row + .qu-row {\n  border-top: 1px solid var(--qu-border);\n}\n.qu-row[data-clickable] {\n  cursor: pointer;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-row[data-clickable]:hover {\n  background: var(--qu-hover);\n}\n}\n/* 行左边的图标：只有描边图标本身（没有底），和文字块上下居中。\n   中文字形在行框里视觉上偏下，几何居中的图标看着偏上：整体下移 1px（只是视觉补偿，不占位置） */\n.qu-row-icon {\n  color: var(--qu-muted);\n  display: inline-flex;\n  flex: none;\n  transform: translateY(1px);\n}\n.qu-row-icon svg {\n  width: 18px;\n  height: 18px;\n}\n/* 头像 / 设备图这类大块：和文字整体上下居中（不跟小图标一起对标题行） */\n.qu-row-avatar {\n  display: inline-flex;\n  flex: none;\n}\n/* 有说明的行：图标对着标题那一行（不在标题 + 说明两行中间）；只有标题的行照旧上下居中，右边控件始终居中 */\n.qu-row:has(> .qu-row-text > .qu-row-desc) > .qu-row-icon {\n  align-self: flex-start;\n  margin-top: calc((var(--qu-row-title-lh) - 18px) / 2);\n}\n.qu-row-text {\n  flex: 1;\n  min-width: 0;\n}\n.qu-row-title {\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  line-height: var(--qu-row-title-lh);\n  color: var(--qu-fg);\n}\n.qu-row-desc {\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  color: var(--qu-muted);\n  margin-top: 3px;\n}\n.qu-row-control {\n  flex: none;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  color: var(--qu-muted);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n}\n/* 行操作（SettingsRow actions）：悬停才出现，没悬停时只是看不见（仍在 Tab 顺序里，键盘聚焦时显出来）；触屏常显。同 .qu-item-actions */\n.qu-row-actions {\n  display: flex;\n  align-items: center;\n  gap: 2px;\n  position: absolute;\n  width: 1px;\n  height: 1px;\n  overflow: hidden;\n  clip-path: inset(50%);\n  white-space: nowrap;\n}\n.qu-row:hover .qu-row-actions,\n.qu-row:focus-within .qu-row-actions {\n  position: static;\n  width: auto;\n  height: auto;\n  overflow: visible;\n  clip-path: none;\n}\n@media (hover: none) {\n  .qu-row .qu-row-actions {\n    position: static;\n    width: auto;\n    height: auto;\n    overflow: visible;\n    clip-path: none;\n  }\n}\n.qu-row-control > svg {\n  width: 14px;\n  height: 14px;\n  color: var(--qu-subtle);\n}\n.qu-settings-desc {\n  margin: -4px 0 0 2px;\n  font-size: var(--qu-fs-sm);\n  color: var(--qu-subtle);\n  line-height: var(--qu-lh-sm);\n}\n/* 嵌进 dsh 列表：没有外框和底色，行不缩进，每行下面一条线 */\n.qu-settings[data-plain] .qu-settings-box {\n  border: 0;\n  border-radius: 0;\n  background: none;\n  overflow: visible;\n}\n.qu-settings[data-plain] .qu-settings-title,\n.qu-settings[data-plain] .qu-settings-desc {\n  margin-left: 0;\n}\n.qu-settings[data-plain] .qu-row,\n.qu-row[data-plain] {\n  padding-inline: 0;\n  border-top: 0;\n  border-bottom: 1px solid var(--qu-border);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-settings[data-plain] .qu-row[data-clickable]:hover,.qu-row[data-plain][data-clickable]:hover {\n  background: none;\n}\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-settings[data-plain] .qu-row[data-clickable]:hover .qu-row-title,.qu-row[data-plain][data-clickable]:hover .qu-row-title {\n  color: var(--qu-primary);\n}\n}\n.qu-row[data-clickable]:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: -2px;\n}\n/* 控件另起一整行（和文字左对齐，有图标时让出图标那一格） */\n.qu-row[data-stacked] {\n  flex-wrap: wrap;\n  row-gap: 8px;\n}\n.qu-row[data-stacked] > .qu-row-control {\n  flex: 1 1 100%;\n  min-width: 0;\n  flex-wrap: wrap;\n  color: var(--qu-fg);\n}\n.qu-row[data-stacked] > .qu-row-icon ~ .qu-row-control {\n  margin-left: 30px;\n}\n.qu-row[data-stacked] > .qu-row-icon {\n  align-self: flex-start;\n  margin-top: 1px;\n}\n.qu-row[data-invalid] {\n  align-items: flex-start;\n}\n.qu-row[data-invalid] > .qu-row-icon {\n  margin-top: 1px;\n}\n.qu-row-error {\n  display: flex;\n  align-items: flex-start;\n  gap: 4px;\n  margin-top: 4px;\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  color: var(--qu-danger);\n}\n.qu-row-error svg {\n  flex: none;\n  width: 13px;\n  height: 13px;\n  margin-top: 2.5px;\n}\n\n/* ---------------- PageHeader ---------------- */\n.qu-page-head {\n  display: flex;\n  align-items: center;\n  gap: 12px;\n  min-height: 40px;\n}\n.qu-page-head-icon {\n  width: 32px;\n  height: 32px;\n  border-radius: var(--qu-r-lg);\n  display: grid;\n  place-items: center;\n  background: var(--qu-surface-2);\n  box-shadow: inset 0 0 0 1px var(--qu-border);\n  color: var(--qu-fg);\n  flex: none;\n}\n.qu-page-head-icon svg {\n  width: 17px;\n  height: 17px;\n}\n.qu-page-head-titles {\n  flex: 1;\n  min-width: 0;\n}\n.qu-page-head-title {\n  margin: 0;\n  font-size: var(--qu-fs-xl);\n  line-height: var(--qu-lh-xl);\n  font-weight: var(--qu-fw-semibold);\n  letter-spacing: -0.01em;\n  line-height: 26px;\n}\n.qu-page-head-desc {\n  margin: 2px 0 0;\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  color: var(--qu-muted);\n}\n.qu-page-head-actions {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  flex: none;\n}\n\n/* ---------------- HeroHeader 大页头（gap-layout） ----------------\n * 两行大标题 + 荧光笔划过的页名 + 图标小卡；右边线稿插图（PageArt）。强调色读 --qu-accent-*，tokens 没定义时用兜底色。 */\n.qu-hero,\n.qu-hero-art {\n  --qu-hero-ill: var(--qu-border-strong);\n  --qu-hero-ill-bg: color-mix(in srgb, var(--qu-fg) 5%, var(--qu-bg));\n  --qu-hero-paper: var(--qu-bg);\n  --qu-hero-accent-bg: color-mix(in srgb, var(--qu-hero-accent, var(--qu-primary)) 13%, var(--qu-bg));\n}\n.qu-hero {\n  --qu-hero-accent: var(--qu-primary);\n  --qu-hero-hl: color-mix(in srgb, var(--qu-hero-accent) 24%, transparent);\n  container-type: inline-size;\n  margin-top: 10px;\n}\n/* 深色下荧光笔浓一点（不支持 light-dark() 的内核就用浅色那一档） */\n@supports (color: light-dark(#000, #fff)) {\n  .qu-hero {\n    --qu-hero-hl: light-dark(color-mix(in srgb, var(--qu-hero-accent) 24%, transparent), color-mix(in srgb, var(--qu-hero-accent) 38%, transparent));\n  }\n}\n.qu-hero[data-accent=\"violet\"],\n.qu-hero-art[data-accent=\"violet\"] {\n  --qu-hero-accent: var(--qu-accent-violet, #7a5af8);\n}\n.qu-hero[data-accent=\"indigo\"],\n.qu-hero-art[data-accent=\"indigo\"] {\n  --qu-hero-accent: var(--qu-accent-indigo, #5e5ce6);\n}\n.qu-hero[data-accent=\"blue\"],\n.qu-hero-art[data-accent=\"blue\"] {\n  --qu-hero-accent: var(--qu-accent-blue, #2f6bff);\n}\n.qu-hero[data-accent=\"teal\"],\n.qu-hero-art[data-accent=\"teal\"] {\n  --qu-hero-accent: var(--qu-accent-teal, #1fa2b8);\n}\n.qu-hero[data-accent=\"green\"],\n.qu-hero-art[data-accent=\"green\"] {\n  --qu-hero-accent: var(--qu-accent-green, #16a37a);\n}\n.qu-hero[data-accent=\"amber\"],\n.qu-hero-art[data-accent=\"amber\"] {\n  --qu-hero-accent: var(--qu-accent-amber, #f29c11);\n}\n.qu-hero[data-accent=\"orange\"],\n.qu-hero-art[data-accent=\"orange\"] {\n  --qu-hero-accent: var(--qu-accent-orange, #e0661f);\n}\n.qu-hero[data-accent=\"pink\"],\n.qu-hero-art[data-accent=\"pink\"] {\n  --qu-hero-accent: var(--qu-accent-pink, #ec4f76);\n}\n.qu-hero[data-accent=\"magenta\"],\n.qu-hero-art[data-accent=\"magenta\"] {\n  --qu-hero-accent: var(--qu-accent-magenta, #c2569b);\n}\n.qu-hero-main {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 24px;\n  min-height: 120px;\n}\n.qu-hero-title {\n  margin: 0;\n  min-width: 0;\n  color: var(--qu-fg);\n  font-size: 26px;\n  line-height: 42px;\n  font-weight: 650;\n  letter-spacing: 0.01em;\n}\n.qu-hero-k {\n  white-space: nowrap;\n}\n/* 页名不着色，下半截划一道强调色 */\n.qu-hero-mark {\n  padding: 0 3px;\n  border-radius: 2px;\n  background: linear-gradient(transparent 58%, var(--qu-hero-hl) 58%, var(--qu-hero-hl) 92%, transparent 92%);\n  color: inherit;\n}\n/* 图标小卡：后面垫一块斜 8° 的强调色浅底，白卡在上，图标最上；上下负边距不把这一行撑高 */\n.qu-hero-chip {\n  position: relative;\n  display: inline-grid;\n  place-items: center;\n  width: 38px;\n  height: 38px;\n  margin: -12px 0 -10px 12px;\n  vertical-align: middle;\n  color: var(--qu-hero-accent);\n}\n.qu-hero-chip::before {\n  content: \"\";\n  position: absolute;\n  inset: 3px -3px -3px 3px;\n  border-radius: 10px;\n  background: color-mix(in srgb, var(--qu-hero-accent) 14%, var(--qu-bg));\n  transform: rotate(8deg);\n  transition: transform 0.35s cubic-bezier(0.3, 1.5, 0.5, 1);\n}\n.qu-hero-chip::after {\n  content: \"\";\n  position: absolute;\n  inset: 0;\n  border-radius: 10px;\n  background: var(--qu-bg);\n  box-shadow: var(--qu-seg-thumb-shadow);\n  transition: transform 0.35s cubic-bezier(0.3, 1.5, 0.5, 1);\n}\n.qu-hero-chip > svg {\n  position: relative;\n  z-index: 1;\n  display: block;\n  width: 20px;\n  height: 20px;\n  transition: transform 0.35s cubic-bezier(0.3, 1.5, 0.5, 1);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-hero-k:hover .qu-hero-chip::before {\n  transform: rotate(16deg) translate(3px, 2px);\n}\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-hero-k:hover .qu-hero-chip::after {\n  transform: translateY(-2px) rotate(-4deg);\n}\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-hero-k:hover .qu-hero-chip > svg {\n  animation: qu-hero-wiggle 0.5s ease-in-out;\n  translate: 0 -2px;\n}\n}\n.qu-hero-bar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 12px;\n  margin: 26px 0 var(--qu-hero-bar-space, 4px);\n}\n/* top / tools：大标题上面一行工具行（默认 22px），Mac 窗口里再让出红绿灯那一截（--dsh-frame-top-clearance）。\n * 行高固定，里面的按钮比行高时上下溢出，大标题起始高度不变。 */\n.qu-hero[data-top] {\n  padding-top: var(--qu-hero-frame-top, 0px);\n}\n:root[data-platform=\"darwin\"] .qu-hero[data-top] {\n  --qu-hero-frame-top: var(--dsh-frame-top-clearance, 0px);\n}\n.qu-hero-tools {\n  position: relative;\n  z-index: 1;\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 8px;\n  height: var(--qu-hero-top, 22px);\n}\n/* drag：Mac 窗口里拖页头空白处移动窗口，可交互的元素照常点 */\n:root[data-platform=\"darwin\"] .qu-hero[data-window-drag] {\n  -webkit-app-region: drag;\n}\n:root[data-platform=\"darwin\"] .qu-hero[data-window-drag] :is(button, a, input, select, textarea, label, [role=\"tab\"], [tabindex], [contenteditable], [data-window-drag-recall]) {\n  -webkit-app-region: no-drag;\n}\n/* 插图：360×150，四块绝对定位；大标题贴上边，插图往上提一点和两行字居中 */\n.qu-hero-art {\n  position: relative;\n  flex: none;\n  display: block;\n  width: 360px;\n  height: 150px;\n}\n.qu-hero-main > .qu-hero-art {\n  margin-top: -24px;\n}\n.qu-hero-art > * {\n  position: absolute;\n}\n.qu-hero-badge {\n  display: grid;\n  place-items: center;\n}\n.qu-hero-shape {\n  position: absolute;\n  inset: 0;\n  width: 100%;\n  height: 100%;\n}\n.qu-hero-ico {\n  position: relative;\n  width: 22px;\n  height: 22px;\n}\n.qu-hero-b-left {\n  left: 0;\n  top: 52px;\n  width: 58px;\n  height: 58px;\n  animation: qu-hero-pop 0.55s cubic-bezier(0.3, 1.6, 0.5, 1) 0.18s both;\n}\n.qu-hero-b-acc {\n  left: 206px;\n  top: 84px;\n  width: 52px;\n  height: 52px;\n  animation: qu-hero-pop 0.55s cubic-bezier(0.3, 1.6, 0.5, 1) 0.32s both, qu-hero-sway 4s ease-in-out 1.1s infinite;\n}\n.qu-hero-b-right {\n  right: 6px;\n  top: 4px;\n  width: 62px;\n  height: 62px;\n  animation: qu-hero-pop 0.55s cubic-bezier(0.3, 1.6, 0.5, 1) 0.44s both;\n}\n.qu-hero-paper {\n  left: 74px;\n  top: 12px;\n  width: 150px;\n  height: 110px;\n  animation: qu-hero-paper-in 0.6s cubic-bezier(0.2, 0.9, 0.25, 1.1) both;\n}\n.qu-hero-b-left .qu-hero-ico {\n  animation: qu-hero-bob 3.2s ease-in-out 1.1s infinite;\n}\n.qu-hero-b-right .qu-hero-ico {\n  animation: qu-hero-bob 3.6s ease-in-out 1.9s infinite;\n}\n@keyframes qu-hero-paper-in {\n  from {\n    opacity: 0;\n    transform: translateY(-14px) rotate(-6deg);\n  }\n  to {\n    opacity: 1;\n    transform: none;\n  }\n}\n@keyframes qu-hero-pop {\n  from {\n    opacity: 0;\n    transform: scale(0.4) rotate(-30deg);\n  }\n  to {\n    opacity: 1;\n    transform: none;\n  }\n}\n@keyframes qu-hero-bob {\n  50% {\n    transform: translateY(-3px);\n  }\n}\n@keyframes qu-hero-sway {\n  0%,\n  100% {\n    transform: rotate(0);\n  }\n  25% {\n    transform: rotate(6deg);\n  }\n  75% {\n    transform: rotate(-6deg);\n  }\n}\n@keyframes qu-hero-wiggle {\n  30% {\n    transform: rotate(-14deg) scale(1.08);\n  }\n  60% {\n    transform: rotate(9deg);\n  }\n  100% {\n    transform: none;\n  }\n}\n@container (max-width: 700px) {\n  .qu-hero-main > .qu-hero-art {\n    display: none;\n  }\n}\n@container (max-width: 560px) {\n  .qu-hero-title {\n    font-size: 22px;\n    line-height: 36px;\n  }\n}\n\n/* ---------------- Tag / Badge ---------------- */\n.qu-tag {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  height: 22px;\n  padding: 0 8px;\n  border-radius: var(--qu-r-md);\n  background: var(--qu-fill);\n  color: var(--qu-muted);\n  font-size: var(--qu-fs-xs);\n  font-weight: var(--qu-fw-medium);\n  white-space: nowrap;\n  line-height: 1;\n  flex: none;\n}\n.qu-tag[data-size=\"sm\"] {\n  height: 18px;\n  padding: 0 6px;\n  font-size: 10.5px;\n  border-radius: var(--qu-r-sm);\n}\n.qu-tag[data-round] {\n  border-radius: var(--qu-r-pill);\n}\n.qu-tag[data-outline] {\n  background: transparent;\n  box-shadow: inset 0 0 0 1px var(--qu-border-strong);\n}\n.qu-tag svg {\n  width: 12px;\n  height: 12px;\n}\n.qu-tag-dot {\n  width: 6px;\n  height: 6px;\n  border-radius: 50%;\n  background: currentColor;\n}\n.qu-tag[data-tone=\"primary\"] {\n  background: color-mix(in srgb, var(--qu-primary) 10%, transparent);\n  color: var(--qu-primary-deep);\n}\n.qu-tag[data-tone=\"ok\"] {\n  background: color-mix(in srgb, var(--qu-ok) 12%, transparent);\n  color: var(--qu-ok-text);\n}\n.qu-tag[data-tone=\"warn\"] {\n  background: color-mix(in srgb, var(--qu-warn-dot) 18%, transparent);\n  color: var(--qu-warn);\n}\n.qu-tag[data-tone=\"danger\"] {\n  background: color-mix(in srgb, var(--qu-danger) 10%, transparent);\n  color: var(--qu-danger-text);\n}\n.qu-tag[data-tone=\"info\"] {\n  background: color-mix(in srgb, var(--qu-info) 10%, transparent);\n  color: var(--qu-info-text);\n}\n.qu-tag-close {\n  appearance: none;\n  border: 0;\n  padding: 0;\n  margin: 0 -3px 0 0;\n  width: 14px;\n  height: 14px;\n  border-radius: 3px;\n  display: grid;\n  place-items: center;\n  background: transparent;\n  color: inherit;\n  opacity: 0.7;\n  cursor: pointer;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-tag-close:hover {\n  opacity: 1;\n  background: var(--qu-hover);\n}\n}\n.qu-tag-close svg {\n  width: 10px;\n  height: 10px;\n}\n.qu-tag-close:focus-visible,\n.qu-tag-main:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 1px;\n}\n/* 可点的标签：里面一个按钮占满文字部分，关闭按钮在它旁边 */\n.qu-tag[data-clickable] {\n  padding: 0;\n}\n.qu-tag-main {\n  appearance: none;\n  border: 0;\n  margin: 0;\n  height: 100%;\n  padding: 0 8px;\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  border-radius: inherit;\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  line-height: 1;\n  cursor: pointer;\n  transition: background var(--qu-dur-fast);\n}\n.qu-tag[data-size=\"sm\"] .qu-tag-main {\n  padding: 0 6px;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-tag-main:hover {\n  background: var(--qu-hover);\n}\n}\n.qu-tag-main[aria-pressed=\"true\"] {\n  background: color-mix(in srgb, currentColor 14%, transparent);\n}\n/* disabled：变灰，点不了（不再有悬停底） */\n.qu-tag[data-disabled] {\n  opacity: 0.5;\n}\n.qu-tag-main:disabled,\n.qu-tag-close:disabled {\n  cursor: default;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-tag-main:disabled:hover,.qu-tag-close:disabled:hover {\n  background: transparent;\n}\n}\n.qu-tag[data-clickable] .qu-tag-main:not(:last-child) {\n  padding-right: 3px;\n}\n.qu-tag[data-clickable] .qu-tag-close {\n  margin-right: 5px;\n}\n/* 忙碌：圆点一明一暗（减少动效时不闪） */\n.qu-tag-dot[data-busy] {\n  animation: qu-tag-blink 1.2s ease-in-out infinite;\n}\n@keyframes qu-tag-blink {\n  50% {\n    opacity: 0.25;\n  }\n}\n\n.qu-badge {\n  display: inline-grid;\n  place-items: center;\n  min-width: 16px;\n  height: 16px;\n  padding: 0 4px;\n  border-radius: var(--qu-r-pill);\n  background: var(--qu-danger);\n  color: var(--qu-on-danger);\n  font-size: 10px;\n  font-weight: var(--qu-fw-semibold);\n  line-height: 1;\n  font-variant-numeric: tabular-nums;\n}\n.qu-badge[data-dot] {\n  min-width: 8px;\n  width: 8px;\n  height: 8px;\n  padding: 0;\n}\n.qu-badge[data-tone=\"primary\"] {\n  background: var(--qu-primary);\n  color: var(--qu-on-primary);\n}\n.qu-badge[data-tone=\"neutral\"] {\n  background: var(--qu-fill);\n  color: var(--qu-muted);\n}\n/* gap-global：小黄点 / 黄底数字（提醒，不是错误） */\n.qu-badge[data-tone=\"warn\"] {\n  background: var(--qu-warn-dot);\n  color: var(--qu-on-warn);\n}\n\n.qu-status {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  max-width: 100%;\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  color: var(--qu-muted);\n}\n.qu-status-text {\n  min-width: 0;\n}\n.qu-status-dot {\n  width: 7px;\n  height: 7px;\n  border-radius: 50%;\n  background: var(--qu-subtle);\n  flex: none;\n}\n.qu-status[data-tone=\"ok\"] .qu-status-dot {\n  background: var(--qu-ok);\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--qu-ok) 18%, transparent);\n}\n.qu-status[data-tone=\"warn\"] .qu-status-dot {\n  background: var(--qu-ind-warn);\n}\n.qu-status[data-tone=\"danger\"] .qu-status-dot {\n  background: var(--qu-danger);\n}\n.qu-status[data-tone=\"busy\"] .qu-status-dot {\n  background: var(--qu-primary);\n  animation: qu-pulse 1.4s ease-in-out infinite;\n}\n@keyframes qu-pulse {\n  50% {\n    box-shadow: 0 0 0 4px color-mix(in srgb, var(--qu-primary) 0%, transparent);\n    opacity: 0.55;\n  }\n}\n\n/* ---------------- Notice ---------------- */\n.qu-notice {\n  display: flex;\n  align-items: flex-start;\n  gap: 10px;\n  padding: 10px 12px;\n  border-radius: var(--qu-r-lg);\n  background: var(--qu-surface-2);\n  box-shadow: inset 0 0 0 1px var(--qu-border);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm-loose);\n  color: var(--qu-fg);\n}\n.qu-notice-icon {\n  display: inline-flex;\n  color: var(--qu-muted);\n  margin-top: 2px;\n  flex: none;\n}\n.qu-notice-icon svg {\n  width: 15px;\n  height: 15px;\n}\n.qu-notice-body {\n  flex: 1;\n  min-width: 0;\n}\n.qu-notice-title {\n  font-weight: var(--qu-fw-medium);\n}\n.qu-notice-text {\n  color: var(--qu-muted);\n}\n.qu-notice-action {\n  flex: none;\n  align-self: center;\n}\n.qu-notice[data-tone=\"info\"] {\n  background: color-mix(in srgb, var(--qu-info) 7%, var(--qu-surface));\n  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--qu-info) 22%, var(--qu-border));\n}\n.qu-notice[data-tone=\"info\"] .qu-notice-icon {\n  color: var(--qu-info);\n}\n.qu-notice[data-tone=\"ok\"] {\n  background: color-mix(in srgb, var(--qu-ok) 8%, var(--qu-surface));\n  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--qu-ok) 24%, var(--qu-border));\n}\n.qu-notice[data-tone=\"ok\"] .qu-notice-icon {\n  color: var(--qu-ok);\n}\n.qu-notice[data-tone=\"warn\"] {\n  background: color-mix(in srgb, var(--qu-warn-dot) 10%, var(--qu-surface));\n  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--qu-warn-dot) 30%, var(--qu-border));\n}\n.qu-notice[data-tone=\"warn\"] .qu-notice-icon {\n  color: var(--qu-warn);\n}\n.qu-notice[data-tone=\"danger\"] {\n  background: color-mix(in srgb, var(--qu-danger) 7%, var(--qu-surface));\n  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--qu-danger) 24%, var(--qu-border));\n}\n.qu-notice[data-tone=\"danger\"] .qu-notice-icon {\n  color: var(--qu-danger);\n}\n/* gap-global：onClose 的关闭按钮，贴右上 */\n.qu-notice-close.qu-btn {\n  flex: none;\n  margin: -4px -6px -4px 0;\n  color: var(--qu-subtle);\n}\n\n/* ---------------- Dialog ---------------- */\n.qu-scrim {\n  position: fixed;\n  inset: 0;\n  z-index: var(--qu-z-modal, 1010);\n  display: grid;\n  place-items: center;\n  padding: 24px;\n  background: var(--qu-scrim);\n  animation: qu-fade-in var(--qu-dur) ease-out;\n}\n@keyframes qu-fade-in {\n  from {\n    opacity: 0;\n  }\n}\n.qu-dialog {\n  width: min(100%, var(--qu-dialog-w, 420px));\n  max-height: calc(100vh - 48px);\n  display: flex;\n  flex-direction: column;\n  border-radius: var(--qu-r-2xl);\n  background: var(--qu-surface);\n  box-shadow: var(--qu-shadow-pop), inset 0 0 0 1px var(--qu-border);\n  animation: qu-dialog-in var(--qu-dur-slow) var(--qu-ease-spring);\n  outline: none;\n  position: relative;\n}\n@keyframes qu-dialog-in {\n  from {\n    opacity: 0;\n    transform: translateY(8px) scale(0.98);\n  }\n}\n.qu-dialog-head {\n  display: flex;\n  align-items: flex-start;\n  gap: 10px;\n  padding: 18px 18px 0 20px;\n}\n.qu-dialog-title {\n  flex: 1;\n  margin: 0;\n  font-size: var(--qu-fs-lg);\n  line-height: var(--qu-lh-lg);\n  font-weight: var(--qu-fw-semibold);\n  line-height: 24px;\n}\n.qu-dialog-close {\n  margin: -2px -4px 0 0;\n}\n.qu-dialog-body {\n  padding: 10px 20px 0;\n  overflow: auto;\n  font-size: var(--qu-fs-md);\n  color: var(--qu-muted);\n  line-height: var(--qu-lh-md-loose);\n}\n.qu-dialog-body > p {\n  margin: 0 0 10px;\n}\n.qu-dialog-foot {\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 8px;\n  padding: 18px 20px 18px;\n}\n/* 底部第一个不是按钮的元素（说明、状态）靠左，按钮留在右边 */\n.qu-dialog-foot > :first-child:not(:last-child):not(.qu-btn) {\n  margin-right: auto;\n}\n/* 设置行直接放在对话框正文里：和正文左右对齐，不再缩进 */\n.qu-dialog-body > .qu-row {\n  padding-left: 0;\n  padding-right: 0;\n  line-height: var(--qu-lh-md);\n}\n\n/* 头图区（活动 / 权益弹窗）：贴顶通栏，背景可由调用方覆盖 */\n.qu-dialog-cover {\n  position: relative;\n  flex: none;\n  min-height: 120px;\n  padding: 24px 56px 20px 24px;\n  display: flex;\n  flex-direction: column;\n  justify-content: flex-end;\n  gap: 4px;\n  border-radius: var(--qu-r-2xl) var(--qu-r-2xl) 0 0;\n  background: color-mix(in srgb, var(--qu-primary) 8%, var(--qu-surface));\n  background-size: cover;\n  background-position: center;\n  overflow: hidden;\n  color: var(--qu-fg);\n  font-size: var(--qu-fs-xl);\n  font-weight: var(--qu-fw-semibold);\n  line-height: var(--qu-lh-xl);\n}\n.qu-dialog-close-float {\n  position: absolute;\n  top: 12px;\n  right: 12px;\n  margin: 0;\n  z-index: 1;\n}\n.qu-dialog[data-cover] > .qu-dialog-head {\n  padding-top: 16px;\n}\n.qu-dialog-cover + .qu-dialog-body,\n.qu-dialog-close-float + .qu-dialog-body {\n  padding-top: 8px;\n}\n/* gap-global：没有 footer 时正文就是最后一块，补上底部留白 */\n.qu-dialog-body:last-child {\n  padding-bottom: 20px;\n}\n/* gap-global：ConfirmDialog 的输入确认、框内错误 */\n.qu-confirm-input {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  margin-top: 12px;\n}\n.qu-confirm-input > label {\n  color: var(--qu-fg);\n  font-size: var(--qu-fs-sm);\n}\n.qu-confirm-error {\n  display: flex;\n  align-items: flex-start;\n  gap: 6px;\n  margin-top: 12px;\n  color: var(--qu-danger-text);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n}\n.qu-confirm-error svg {\n  flex: none;\n  width: 14px;\n  height: 14px;\n  margin-top: 2px;\n}\n/* 只给读屏的文字 */\n.qu-sr-only {\n  position: absolute;\n  width: 1px;\n  height: 1px;\n  margin: -1px;\n  padding: 0;\n  overflow: hidden;\n  clip: rect(0 0 0 0);\n  white-space: nowrap;\n  border: 0;\n}\n\n/* ---------------- Tooltip ---------------- */\n.qu-tip-anchor {\n  display: inline-flex;\n}\n.qu-tip {\n  position: fixed;\n  z-index: var(--qu-z-tip, 1100);\n  max-width: 260px;\n  padding: 5px 8px;\n  border-radius: var(--qu-r-md);\n  background: var(--qu-fg);\n  color: var(--qu-bg);\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  pointer-events: none;\n  box-shadow: var(--qu-shadow-pop);\n  animation: qu-fade-in var(--qu-dur-fast) ease-out;\n  display: flex;\n  align-items: center;\n  gap: 6px;\n}\n.qu-tip .qu-kbd {\n  background: transparent;\n  color: inherit;\n  opacity: 0.7;\n  border-color: currentColor;\n}\n\n/* ---------------- Toast ---------------- */\n.qu-toasts {\n  position: fixed;\n  z-index: var(--qu-z-toast, 1200);\n  left: 0;\n  right: 0;\n  bottom: 24px;\n  padding: 0 16px;\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  gap: 8px;\n  pointer-events: none;\n}\n.qu-toast {\n  pointer-events: auto;\n  display: inline-flex;\n  align-items: center;\n  gap: 8px;\n  max-width: min(420px, 100%);\n  padding: 8px 14px;\n  border-radius: 18px;\n  background: var(--qu-fg);\n  color: var(--qu-bg);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  box-shadow: var(--qu-shadow-pop);\n  animation: qu-toast-in var(--qu-dur-slow) var(--qu-ease-spring);\n}\n.qu-toast svg {\n  width: 14px;\n  height: 14px;\n  flex: none;\n}\n.qu-toast[data-tone=\"ok\"] svg {\n  color: var(--qu-toast-ok);\n}\n.qu-toast[data-tone=\"danger\"] svg {\n  color: var(--qu-toast-danger);\n}\n.qu-toast[data-tone=\"warn\"] svg {\n  color: var(--qu-toast-warn);\n}\n.qu-toast[data-tone=\"info\"] svg {\n  color: var(--qu-toast-info);\n}\n.qu-toast-action {\n  appearance: none;\n  border: 0;\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  font-weight: var(--qu-fw-medium);\n  padding: 0 0 0 6px;\n  margin-left: 2px;\n  border-left: 1px solid color-mix(in srgb, currentColor 25%, transparent);\n  cursor: pointer;\n  opacity: 0.9;\n}\n@keyframes qu-toast-in {\n  from {\n    opacity: 0;\n    transform: translateY(10px) scale(0.96);\n  }\n}\n/* gap-menu：安全区、顶部 / 锚定的一摞、关闭按钮 */\n.qu-toasts {\n  bottom: max(24px, calc(env(safe-area-inset-bottom, 0px) + 12px));\n}\n.qu-toasts[data-placement=\"top\"] {\n  top: max(24px, calc(env(safe-area-inset-top, 0px) + 12px));\n  bottom: auto;\n}\n.qu-toasts[data-anchored] {\n  right: auto;\n  bottom: auto;\n  width: max-content;\n  max-width: min(420px, calc(100vw - 32px));\n  padding: 0;\n}\n.qu-toasts[data-anchored][data-placement=\"top\"] {\n  flex-direction: column-reverse;\n}\n.qu-toast .qu-toast-action + .qu-toast-action {\n  margin-left: 0;\n}\n.qu-toast-close {\n  appearance: none;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  width: 18px;\n  height: 18px;\n  margin-left: 2px;\n  margin-right: -6px;\n  padding: 0;\n  border: 0;\n  border-radius: 50%;\n  background: transparent;\n  color: inherit;\n  opacity: 0.7;\n  cursor: pointer;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-toast-close:hover {\n  opacity: 1;\n  background: color-mix(in srgb, currentColor 14%, transparent);\n}\n}\n.qu-toast .qu-toast-close svg {\n  width: 12px;\n  height: 12px;\n  color: inherit;\n}\n.qu-toast-action:focus-visible,\n.qu-toast-close:focus-visible {\n  outline: 2px solid currentColor;\n  outline-offset: 2px;\n  border-radius: var(--qu-r-sm);\n}\n\n/* ---------------- Coachmark（gap-menu） ---------------- */\n.qu-coach {\n  position: fixed;\n  z-index: var(--qu-z-coach, 990);\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n  max-width: 260px;\n  padding: 9px 8px 9px 12px;\n  border-radius: var(--qu-r-xl);\n  background: var(--qu-primary);\n  color: var(--qu-on-primary);\n  box-shadow: var(--qu-shadow-pop);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  cursor: pointer;\n  animation: qu-coach-in var(--qu-dur-slow) var(--qu-ease-spring);\n}\n.qu-coach-arrow {\n  position: absolute;\n  width: 10px;\n  height: 10px;\n  background: inherit;\n  border-radius: 2px;\n  transform: rotate(45deg);\n}\n.qu-coach[data-side=\"bottom\"] .qu-coach-arrow {\n  top: -4px;\n  margin-left: -5px;\n}\n.qu-coach[data-side=\"top\"] .qu-coach-arrow {\n  bottom: -4px;\n  margin-left: -5px;\n}\n.qu-coach[data-side=\"right\"] .qu-coach-arrow {\n  left: -4px;\n  margin-top: -5px;\n}\n.qu-coach[data-side=\"left\"] .qu-coach-arrow {\n  right: -4px;\n  margin-top: -5px;\n}\n.qu-coach-body {\n  position: relative;\n  flex: 1;\n  min-width: 0;\n}\n.qu-coach-title {\n  font-weight: var(--qu-fw-semibold);\n}\n.qu-coach-title + .qu-coach-text {\n  margin-top: 2px;\n  opacity: 0.86;\n}\n.qu-coach-close {\n  appearance: none;\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  width: 20px;\n  height: 20px;\n  padding: 0;\n  border: 0;\n  border-radius: 50%;\n  background: transparent;\n  color: inherit;\n  opacity: 0.75;\n  cursor: pointer;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-coach-close:hover {\n  opacity: 1;\n  background: color-mix(in srgb, currentColor 16%, transparent);\n}\n}\n.qu-coach-close:focus-visible {\n  outline: 2px solid currentColor;\n  outline-offset: 1px;\n}\n.qu-coach-close svg {\n  width: 12px;\n  height: 12px;\n}\n@keyframes qu-coach-in {\n  from {\n    opacity: 0;\n    transform: scale(0.94);\n  }\n}\n.qu-coach[data-state=\"closed\"] {\n  animation: qu-fade-out var(--qu-dur-fast) ease-in forwards;\n  pointer-events: none;\n}\n\n/* ---------------- ActionSheet（gap-menu，外观同移动端 ActionSheet） ---------------- */\n.qu-as-scrim {\n  /* 底部菜单多从浮层（Dropdown）里打开：和浮层同一层，Dialog 给了 zIndex 时跟着抬（useLayerZ） */\n  z-index: var(--qu-z-pop, 1020);\n  display: flex;\n  place-items: initial;\n  align-items: flex-end;\n  justify-content: center;\n  padding: 0;\n}\n.qu-as {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  width: min(100%, 480px);\n  max-height: 100%;\n  padding: 8px 8px max(8px, calc(env(safe-area-inset-bottom, 0px) + 4px));\n  box-sizing: border-box;\n  outline: none;\n  animation: qu-as-in 360ms var(--qu-ease-spring);\n}\n@keyframes qu-as-in {\n  from {\n    transform: translateY(100%);\n  }\n}\n@keyframes qu-as-out {\n  to {\n    transform: translateY(100%);\n  }\n}\n.qu-scrim[data-state=\"closed\"] .qu-as {\n  animation: qu-as-out 220ms var(--qu-ease) forwards;\n}\n.qu-as-block {\n  display: flex;\n  flex-direction: column;\n  flex: none;\n  overflow: hidden;\n  border-radius: var(--qu-r-2xl);\n  background: var(--qu-surface);\n  box-shadow: inset 0 0 0 1px var(--qu-border);\n}\n.qu-as-main {\n  flex: 0 1 auto;\n  min-height: 0;\n}\n.qu-as-scroll {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow: auto;\n  overscroll-behavior: contain;\n}\n.qu-as-head {\n  flex: none;\n  padding: 14px 20px;\n  text-align: center;\n  border-bottom: 1px solid var(--qu-border);\n}\n.qu-as-head[data-sub] {\n  display: grid;\n  grid-template-columns: 32px 1fr 32px;\n  align-items: center;\n  padding: 8px;\n}\n.qu-as-title {\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  font-weight: var(--qu-fw-semibold);\n  color: var(--qu-fg);\n}\n.qu-as-desc {\n  margin-top: 2px;\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  color: var(--qu-muted);\n}\n.qu-as-custom {\n  flex: none;\n  padding: 12px 16px;\n  border-bottom: 1px solid var(--qu-border);\n}\n.qu-as-section + .qu-as-section {\n  border-top: 6px solid var(--qu-surface-2);\n}\n.qu-as .qu-as-section > * + * {\n  border-top: 1px solid var(--qu-border);\n}\n.qu-as-item {\n  appearance: none;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  gap: 10px;\n  width: 100%;\n  min-height: 52px;\n  padding: 8px 16px;\n  border: 0;\n  background: none;\n  color: var(--qu-fg);\n  font: inherit;\n  font-size: var(--qu-fs-lg);\n  line-height: var(--qu-lh-lg);\n  text-align: center;\n  cursor: pointer;\n  -webkit-tap-highlight-color: transparent;\n}\n.qu-as-item:active:not(:disabled) {\n  background: var(--qu-press);\n}\n.qu-as-item:focus-visible,\n.qu-as-act:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: -2px;\n}\n.qu-as-item:disabled {\n  color: var(--qu-subtle);\n  opacity: 0.6;\n  cursor: default;\n}\n.qu-as-item[data-danger] {\n  color: var(--qu-danger-text);\n}\n.qu-as-label {\n  display: inline-flex;\n  flex-direction: column;\n  align-items: center;\n  min-width: 0;\n}\n.qu-as-sub {\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  color: var(--qu-muted);\n}\n.qu-as-icon {\n  position: relative;\n  display: inline-flex;\n  flex: none;\n  color: var(--qu-muted);\n}\n.qu-as-item[data-danger] .qu-as-icon {\n  color: inherit;\n}\n.qu-as-icon svg {\n  width: 20px;\n  height: 20px;\n}\n.qu-as-icon[data-dot]::after {\n  content: \"\";\n  position: absolute;\n  top: -2px;\n  right: -3px;\n  width: 7px;\n  height: 7px;\n  border-radius: 50%;\n  background: var(--qu-ind-danger);\n  box-shadow: 0 0 0 1.5px var(--qu-surface);\n}\n.qu-as-meta {\n  flex: none;\n  color: var(--qu-subtle);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n}\n.qu-as-check,\n.qu-as-trail {\n  display: inline-flex;\n  flex: none;\n}\n.qu-as-check svg {\n  width: 18px;\n  height: 18px;\n  color: var(--qu-primary);\n}\n.qu-as-trail svg {\n  width: 16px;\n  height: 16px;\n  color: var(--qu-subtle);\n}\n/* 有图标 / 说明 / 勾的菜单：左对齐 */\n.qu-as[data-align=\"start\"] .qu-as-item {\n  justify-content: flex-start;\n  text-align: left;\n}\n.qu-as[data-align=\"start\"] .qu-as-label {\n  flex: 1;\n  align-items: flex-start;\n}\n.qu-as[data-align=\"start\"] .qu-as-item.qu-as-cancel {\n  justify-content: center;\n}\n.qu-as-cancel {\n  font-weight: var(--qu-fw-semibold);\n}\n.qu-as-group {\n  padding: 10px 16px 4px;\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  color: var(--qu-subtle);\n  text-align: left;\n}\n.qu-as .qu-as-section > .qu-as-group + * {\n  border-top: 0;\n}\n.qu-as-row {\n  display: flex;\n  align-items: center;\n}\n.qu-as-row > .qu-as-item {\n  flex: 1;\n  min-width: 0;\n}\n.qu-as-act {\n  appearance: none;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: none;\n  min-width: 36px;\n  height: 36px;\n  margin-right: 10px;\n  padding: 0 12px;\n  border: 0;\n  border-radius: var(--qu-r-pill);\n  background: var(--qu-hover);\n  color: var(--qu-fg);\n  font: inherit;\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  cursor: pointer;\n}\n.qu-as-act + .qu-as-act {\n  margin-left: -4px;\n}\n.qu-as-act[data-danger] {\n  color: var(--qu-danger-text);\n}\n.qu-as-act svg {\n  width: 16px;\n  height: 16px;\n}\n.qu-as .qu-menu-field,\n.qu-as .qu-menu-confirm {\n  margin: 0;\n  padding: 10px 16px;\n  border-radius: 0;\n}\n.qu-as .qu-menu-custom {\n  padding: 10px 16px;\n}\n\n/* ---------------- Progress / Skeleton ---------------- */\n.qu-progress {\n  width: 100%;\n  height: 6px;\n  border-radius: var(--qu-r-pill);\n  background: var(--qu-fill);\n  overflow: hidden;\n  position: relative;\n}\n.qu-progress[data-size=\"sm\"] {\n  height: 4px;\n}\n.qu-progress-bar {\n  height: 100%;\n  border-radius: inherit;\n  background: var(--qu-primary);\n  transition: width var(--qu-dur-slow) var(--qu-ease);\n}\n.qu-progress[data-tone=\"danger\"] .qu-progress-bar {\n  background: var(--qu-ind-danger);\n}\n.qu-progress[data-tone=\"warn\"] .qu-progress-bar {\n  background: var(--qu-ind-warn);\n}\n.qu-progress[data-indeterminate] .qu-progress-bar {\n  position: absolute;\n  width: 40%;\n  background: linear-gradient(90deg, transparent, var(--qu-primary), transparent);\n  animation: qu-sweep 1.4s ease-in-out infinite;\n}\n@keyframes qu-sweep {\n  from {\n    left: -40%;\n  }\n  to {\n    left: 100%;\n  }\n}\n.qu-skeleton {\n  display: block;\n  height: 12px;\n  border-radius: var(--qu-r-md);\n  background: linear-gradient(90deg, var(--qu-fill) 25%, var(--qu-surface-2) 42%, var(--qu-fill) 60%);\n  background-size: 220% 100%;\n  animation: qu-shimmer 1.4s linear infinite;\n}\n@keyframes qu-shimmer {\n  from {\n    background-position: 120% 0;\n  }\n  to {\n    background-position: -80% 0;\n  }\n}\n.qu-shimmer-text {\n  background: linear-gradient(90deg, var(--qu-subtle) 0%, var(--qu-subtle) 35%, var(--qu-fg) 50%,\n      var(--qu-subtle) 65%, var(--qu-subtle) 100%);\n  background-size: 220% 100%;\n  -webkit-background-clip: text;\n  background-clip: text;\n  color: transparent;\n  animation: qu-shimmer 2.4s linear infinite;\n}\n\n/* ---------------- Avatar / Kbd / Divider ---------------- */\n.qu-avatar {\n  width: var(--qu-avatar, 28px);\n  height: var(--qu-avatar, 28px);\n  border-radius: 50%;\n  display: inline-grid;\n  place-items: center;\n  overflow: hidden;\n  background: color-mix(in srgb, var(--qu-primary) 16%, var(--qu-surface));\n  color: var(--qu-primary-deep);\n  font-size: calc(var(--qu-avatar, 28px) * 0.4);\n  font-weight: var(--qu-fw-semibold);\n  flex: none;\n  position: relative;\n}\n/* 没有名字（也没有图片）：通用人像图标 */\n.qu-avatar > svg {\n  width: 55%;\n  height: 55%;\n}\n.qu-avatar[data-square] {\n  border-radius: 28%;\n}\n.qu-avatar img {\n  width: 100%;\n  height: 100%;\n  object-fit: cover;\n}\n/* AvatarPicker：预设头像单选格 */\n.qu-avpick {\n  display: grid;\n  grid-template-columns: repeat(auto-fill, var(--qu-avpick, 48px));\n  grid-auto-rows: var(--qu-avpick, 48px);\n  gap: 6px;\n  justify-content: space-between;\n  padding: 6px;\n  overflow-y: auto;\n}\n.qu-avpick-cell {\n  appearance: none;\n  position: relative;\n  width: 100%;\n  height: 100%;\n  padding: 0;\n  margin: 0;\n  border: 0;\n  border-radius: var(--qu-r-xl);\n  overflow: hidden;\n  display: grid;\n  place-items: center;\n  background: var(--qu-surface-2);\n  color: var(--qu-muted);\n  cursor: pointer;\n  transition: outline-color var(--qu-dur-fast), box-shadow var(--qu-dur-fast);\n}\n.qu-avpick-cell::after {\n  content: \"\";\n  position: absolute;\n  inset: 0;\n  border-radius: inherit;\n  box-shadow: inset 0 0 0 1px var(--qu-border);\n  pointer-events: none;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-avpick-cell:hover:not(:disabled)::after {\n  box-shadow: inset 0 0 0 1px var(--qu-border-strong);\n}\n}\n.qu-avpick-cell > img {\n  display: block;\n  width: 100%;\n  height: 100%;\n  object-fit: cover;\n}\n.qu-avpick-cell > .qu-avatar {\n  width: 100%;\n  height: 100%;\n  border-radius: 0;\n}\n.qu-avpick-cell:not([data-action]) > * {\n  pointer-events: none;\n}\n.qu-avpick-cell[data-action] svg {\n  width: 18px;\n  height: 18px;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-avpick-cell[data-action]:hover:not(:disabled) {\n  color: var(--qu-fg);\n}\n}\n.qu-avpick-cell[aria-checked=\"true\"] {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 2px;\n}\n.qu-avpick-cell:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 2px;\n  box-shadow: 0 0 0 5px color-mix(in srgb, var(--qu-primary) 22%, transparent);\n}\n.qu-avpick-cell:disabled {\n  opacity: 0.5;\n  cursor: default;\n}\n.qu-avatar-stack {\n  display: inline-flex;\n}\n.qu-avatar-stack > .qu-avatar {\n  box-shadow: 0 0 0 2px var(--qu-surface);\n}\n.qu-avatar-stack > .qu-avatar + .qu-avatar {\n  margin-left: -6px;\n}\n.qu-kbd {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 18px;\n  height: 18px;\n  padding: 0 4px;\n  border-radius: var(--qu-r-sm);\n  border: 1px solid var(--qu-border-strong);\n  border-bottom-width: 2px;\n  background: var(--qu-surface-2);\n  color: var(--qu-muted);\n  font-family: var(--qu-font-mono);\n  font-size: 10.5px;\n  line-height: 1;\n}\n.qu-divider {\n  border: 0;\n  height: 1px;\n  margin: 0;\n  background: var(--qu-border);\n}\n.qu-divider[data-label] {\n  height: auto;\n  background: none;\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  color: var(--qu-subtle);\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n}\n.qu-divider[data-label]::before,\n.qu-divider[data-label]::after {\n  content: \"\";\n  flex: 1;\n  height: 1px;\n  background: var(--qu-border);\n}\n\n/* ---------------- List ---------------- */\n.qu-list {\n  display: flex;\n  flex-direction: column;\n  gap: 1px;\n}\n.qu-item {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  min-height: 32px;\n  padding: 5px 8px;\n  border-radius: var(--qu-r-lg);\n  color: var(--qu-fg);\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  cursor: default;\n  position: relative;\n}\n.qu-item[data-clickable] {\n  cursor: pointer;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-item[data-clickable]:hover {\n  background: var(--qu-hover);\n}\n}\n.qu-item[aria-selected=\"true\"] {\n  background: var(--qu-selected);\n  font-weight: var(--qu-fw-medium);\n}\n.qu-item-icon {\n  display: inline-flex;\n  color: var(--qu-muted);\n  flex: none;\n}\n.qu-item-icon svg {\n  width: 16px;\n  height: 16px;\n}\n.qu-item-text {\n  flex: 1;\n  min-width: 0;\n}\n.qu-item-title {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-item-desc {\n  color: var(--qu-muted);\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font-weight: 400;\n}\n.qu-item-meta {\n  flex: none;\n  color: var(--qu-subtle);\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n}\n.qu-item-actions {\n  flex: none;\n  gap: 2px;\n  /* 悬停才出现；伸进行的上下内边距里，28 高的小按钮不撑高 32 的行 */\n  margin-block: -5px;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-item:hover .qu-item-meta:has(+ .qu-item-actions) {\n  display: none;\n}\n}\n/* 没悬停时 actions 只是看不见（仍在 Tab 顺序里）：键盘 Tab 到行里的按钮时 focus-within 让它显出来 */\n.qu-item-actions {\n  display: flex;\n  position: absolute;\n  width: 1px;\n  height: 1px;\n  overflow: hidden;\n  clip-path: inset(50%);\n  white-space: nowrap;\n}\n\n.qu-item:focus-within .qu-item-actions {\n  position: static;\n  width: auto;\n  height: auto;\n  overflow: visible;\n  clip-path: none;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-item:hover .qu-item-actions {\n  position: static;\n  width: auto;\n  height: auto;\n  overflow: visible;\n  clip-path: none;\n}\n}\n.qu-item:focus-within .qu-item-meta:has(+ .qu-item-actions) {\n  display: none;\n}\n/* 没有悬停的设备（触屏）：操作常显 */\n@media (hover: none) {\n  .qu-item .qu-item-actions {\n    position: static;\n    width: auto;\n    height: auto;\n    overflow: visible;\n    clip-path: none;\n  }\n}\n.qu-item[data-selected]:not([aria-selected]) {\n  background: var(--qu-selected);\n  font-weight: var(--qu-fw-medium);\n}\n.qu-item[data-clickable]:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: -2px;\n}\n.qu-item[data-disabled] {\n  opacity: 0.45;\n  cursor: default;\n}\n.qu-item[data-wrap] .qu-item-title,\n.qu-item[data-wrap] .qu-item-desc {\n  white-space: normal;\n  overflow-wrap: anywhere;\n}\n.qu-item[data-wrap],\n.qu-item[data-meta=\"below\"] {\n  align-items: flex-start;\n}\n.qu-item[data-wrap] .qu-item-icon,\n.qu-item[data-meta=\"below\"] .qu-item-icon {\n  margin-top: 2px;\n}\n.qu-item[data-wrap] .qu-item-actions,\n.qu-item[data-meta=\"below\"] .qu-item-actions {\n  margin-block: -2px;\n}\n.qu-item[data-align=\"center\"] {\n  align-items: center;\n}\n.qu-item[data-align=\"center\"] .qu-item-icon {\n  margin-top: 0;\n}\n.qu-item-text > .qu-item-meta {\n  margin-top: 1px;\n  line-height: 16px;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font-weight: 400;\n}\n.qu-item[data-wrap] .qu-item-text > .qu-item-meta {\n  white-space: normal;\n}\n\n/* hit：标题是按钮，::after 盖住整行（鼠标点哪都开）；行本身不可聚焦，actions / 说明和 meta 里的控件浮在上层 */\n.qu-item[data-hit] {\n  cursor: pointer;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-item[data-hit]:not([data-disabled]):hover {\n  background: var(--qu-hover);\n}\n}\n.qu-item[data-hit][data-disabled] {\n  cursor: default;\n}\n.qu-item-hit {\n  appearance: none;\n  display: block;\n  max-width: 100%;\n  margin: 0;\n  padding: 0;\n  border: 0;\n  background: none;\n  font: inherit;\n  color: inherit;\n  text-align: inherit;\n  cursor: inherit;\n  outline: none;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-item[data-wrap] .qu-item-hit {\n  white-space: normal;\n  overflow-wrap: anywhere;\n}\n.qu-item-hit::after {\n  content: \"\";\n  position: absolute;\n  inset: 0;\n  border-radius: var(--qu-r-lg);\n}\n.qu-item-hit:focus-visible::after {\n  box-shadow: inset 0 0 0 2px var(--qu-primary);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-item[data-hit]:is(:hover, :focus-within) .qu-item-actions {\n  position: relative;\n  z-index: 1;\n}\n}\n.qu-item[data-hit] :is(.qu-item-desc, .qu-item-meta) :is(a, button, input, select, textarea, label, [tabindex]) {\n  position: relative;\n  z-index: 1;\n}\n@media (hover: none) {\n  .qu-item[data-hit] .qu-item-actions {\n    position: relative;\n    z-index: 1;\n  }\n}\n\n/* ---------------- NavRow / NavSection 侧栏导航行、可收起的一段（gap-layout） ---------------- */\n.qu-nav-row {\n  position: relative;\n  display: flex;\n  align-items: center;\n  border-radius: var(--qu-r-lg);\n  color: var(--qu-fg);\n}\n\n.qu-nav-row:focus-within {\n  background: var(--qu-hover);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-nav-row:hover {\n  background: var(--qu-hover);\n}\n}\n.qu-nav-row[data-active] {\n  background: var(--qu-selected);\n}\n.qu-nav-row-main {\n  appearance: none;\n  flex: 1;\n  min-width: 0;\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  min-height: 48px;\n  margin: 0;\n  padding: 6px 8px;\n  border: 0;\n  border-radius: inherit;\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  text-align: left;\n  text-decoration: none;\n  cursor: pointer;\n}\n.qu-nav-row[data-size=\"lg\"] .qu-nav-row-main {\n  min-height: 56px;\n}\n.qu-nav-row-main:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: -2px;\n}\n.qu-nav-row[data-disabled] {\n  opacity: 0.45;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-nav-row[data-disabled]:hover {\n  background: none;\n}\n}\n.qu-nav-row[data-disabled] .qu-nav-row-main {\n  cursor: default;\n}\n.qu-nav-row-avatar {\n  flex: none;\n  display: inline-flex;\n}\n.qu-nav-row-copy {\n  flex: 1;\n  min-width: 0;\n  display: grid;\n  gap: 1px;\n}\n.qu-nav-row-title {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  line-height: 20px;\n  font-weight: var(--qu-fw-medium);\n}\n.qu-nav-row-title > * {\n  flex: none;\n}\n.qu-nav-row-title > .qu-nav-row-name {\n  flex: 0 1 auto;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-nav-row-desc {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n  color: var(--qu-subtle);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  line-height: 18px;\n}\n.qu-nav-row-desc-text {\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-nav-row-dot {\n  flex: none;\n  width: 6px;\n  height: 6px;\n  border-radius: 50%;\n  background: var(--qu-subtle);\n}\n.qu-nav-row-dot[data-status=\"busy\"] {\n  background: var(--qu-primary);\n  animation: qu-pulse 1.4s ease-in-out infinite;\n}\n.qu-nav-row-dot[data-status=\"waiting\"] {\n  background: var(--qu-ind-warn);\n}\n.qu-nav-row-dot[data-status=\"error\"] {\n  background: var(--qu-danger);\n}\n/* 离线：灰点 */\n.qu-nav-row-dot[data-status=\"offline\"] {\n  background: var(--qu-subtle);\n}\n.qu-nav-row:has(.qu-nav-row-dot[data-status=\"busy\"]) .qu-nav-row-desc {\n  color: var(--qu-muted);\n}\n.qu-nav-row-meta {\n  flex: none;\n  align-self: flex-start;\n  display: flex;\n  flex-direction: column;\n  align-items: flex-end;\n  gap: 4px;\n  padding-top: 3px;\n}\n.qu-nav-row-time {\n  color: var(--qu-subtle);\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  line-height: 16px;\n  white-space: nowrap;\n  font-variant-numeric: tabular-nums;\n}\n/* 菜单按钮：盖在时间那一格（右上），悬停 / 键盘聚焦到行 / 菜单开着时出现；未读角标留着 */\n.qu-nav-row-side {\n  position: absolute;\n  right: 4px;\n  top: 4px;\n  display: flex;\n  align-items: center;\n  gap: 2px;\n  opacity: 0;\n  pointer-events: none;\n}\n\n.qu-nav-row:focus-within .qu-nav-row-side,\n.qu-nav-row-side:has([aria-expanded=\"true\"]) {\n  opacity: 1;\n  pointer-events: auto;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-nav-row:hover .qu-nav-row-side {\n  opacity: 1;\n  pointer-events: auto;\n}\n}\n\n.qu-nav-row[data-has-side]:focus-within .qu-nav-row-time,\n.qu-nav-row[data-has-side]:has([aria-expanded=\"true\"]) .qu-nav-row-time {\n  visibility: hidden;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-nav-row[data-has-side]:hover .qu-nav-row-time {\n  visibility: hidden;\n}\n}\n.qu-nav-row-side .qu-btn[data-size=\"sm\"] {\n  width: 24px;\n  height: 24px;\n}\n@media (hover: none) {\n  .qu-nav-row-side {\n    opacity: 1;\n    pointer-events: auto;\n  }\n  .qu-nav-row[data-has-side] .qu-nav-row-time {\n    visibility: hidden;\n  }\n}\n\n.qu-nav-section + .qu-nav-section {\n  margin-top: 4px;\n}\n.qu-nav-section-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 12px 8px 4px;\n  color: var(--qu-subtle);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  line-height: 18px;\n}\n.qu-nav-section-toggle {\n  appearance: none;\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  min-width: 0;\n  margin: 0 0 0 -4px;\n  padding: 2px 6px 2px 4px;\n  border: 0;\n  border-radius: var(--qu-r-md);\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  cursor: pointer;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-nav-section-toggle:hover {\n  background: var(--qu-hover);\n  color: var(--qu-muted);\n}\n}\n.qu-nav-section-toggle:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: -2px;\n}\n.qu-nav-section-chev {\n  flex: none;\n  width: 12px;\n  height: 12px;\n  transition: transform var(--qu-dur) var(--qu-ease);\n}\n.qu-nav-section[data-open] .qu-nav-section-chev {\n  transform: rotate(90deg);\n}\n.qu-nav-section-title {\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-nav-section-count {\n  color: var(--qu-subtle);\n  font-variant-numeric: tabular-nums;\n}\n.qu-nav-section-action {\n  flex: none;\n  display: flex;\n  align-items: center;\n  gap: 2px;\n  margin-block: -4px;\n}\n.qu-nav-section-body {\n  display: flex;\n  flex-direction: column;\n  gap: 1px;\n}\n\n/* ---------------- Empty ---------------- */\n.qu-empty {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  text-align: center;\n  gap: 6px;\n  padding: 36px 16px;\n  color: var(--qu-muted);\n}\n.qu-empty-icon {\n  width: 44px;\n  height: 44px;\n  border-radius: var(--qu-r-xl);\n  display: grid;\n  place-items: center;\n  background: var(--qu-surface-2);\n  box-shadow: inset 0 0 0 1px var(--qu-border);\n  color: var(--qu-subtle);\n  margin-bottom: 6px;\n}\n/* 独立网页用图标字体的 <i class=\"qu-i\">（工作台页面）也放大到 20px：qu-i 默认 1em */\n.qu-empty-icon :is(svg, .qu-i) {\n  width: 20px;\n  height: 20px;\n}\n.qu-empty-title {\n  color: var(--qu-fg);\n  font-weight: var(--qu-fw-medium);\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n}\n.qu-empty-text {\n  font-size: var(--qu-fs-sm);\n  max-width: var(--qu-empty-text-max, 320px);\n  line-height: var(--qu-lh-sm);\n}\n.qu-empty-action {\n  margin-top: 10px;\n}\n.qu-empty[data-bordered] {\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-xl);\n}\n.qu-empty[data-bordered=\"dashed\"] {\n  border-style: dashed;\n  border-color: var(--qu-border-strong);\n}\n\n/* ---------------- Slider ---------------- */\n.qu-slider {\n  appearance: none;\n  -webkit-appearance: none;\n  width: 100%;\n  height: 18px;\n  background: transparent;\n  margin: 0;\n  cursor: pointer;\n  --qu-slider-pct: 50%;\n}\n.qu-slider::-webkit-slider-runnable-track {\n  height: 4px;\n  border-radius: var(--qu-r-pill);\n  background: linear-gradient(90deg, var(--qu-primary) var(--qu-slider-pct), var(--qu-fill) var(--qu-slider-pct));\n}\n.qu-slider::-moz-range-track {\n  height: 4px;\n  border-radius: var(--qu-r-pill);\n  background: linear-gradient(90deg, var(--qu-primary) var(--qu-slider-pct), var(--qu-fill) var(--qu-slider-pct));\n}\n.qu-slider::-webkit-slider-thumb {\n  -webkit-appearance: none;\n  width: 16px;\n  height: 16px;\n  margin-top: -6px;\n  border-radius: 50%;\n  background: #fff;\n  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25), inset 0 0 0 1px rgba(0, 0, 0, 0.06);\n  transition: transform var(--qu-dur-fast);\n}\n.qu-slider::-moz-range-thumb {\n  width: 16px;\n  height: 16px;\n  border: 0;\n  border-radius: 50%;\n  background: #fff;\n  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);\n}\n.qu-slider:active::-webkit-slider-thumb {\n  transform: scale(1.12);\n}\n.qu-slider:focus-visible {\n  outline: none;\n}\n.qu-slider:focus-visible::-webkit-slider-thumb {\n  box-shadow: 0 0 0 2px var(--qu-bg), 0 0 0 4px var(--qu-primary);\n}\n\n\n/* ================================================================ 第一批补充 ================================================================ */\n\n.qu-sr {\n  position: absolute;\n  width: 1px;\n  height: 1px;\n  overflow: hidden;\n  clip: rect(0 0 0 0);\n  white-space: nowrap;\n}\n.qu-menu-empty {\n  padding: 10px 9px;\n  color: var(--qu-subtle);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n}\n\n/* ---------------- Link ---------------- */\n.qu-link {\n  appearance: none;\n  border: 0;\n  padding: 0;\n  margin: 0;\n  background: none;\n  font: inherit;\n  cursor: pointer;\n  color: var(--qu-primary);\n  text-decoration: none;\n  display: inline-flex;\n  align-items: center;\n  gap: 3px;\n  border-radius: 3px;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-link:hover {\n  text-decoration: underline;\n  text-underline-offset: 3px;\n  text-decoration-thickness: 1px;\n}\n}\n.qu-link[data-tone=\"muted\"] {\n  color: var(--qu-muted);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-link[data-tone=\"muted\"]:hover {\n  color: var(--qu-fg);\n}\n}\n.qu-link:disabled {\n  opacity: 0.45;\n  cursor: default;\n  text-decoration: none;\n}\n.qu-link:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 2px;\n}\n.qu-link-ext {\n  width: 11px;\n  height: 11px;\n  opacity: 0.75;\n}\n.qu-link[data-tone=\"primary\"] {\n  text-decoration: var(--qu-link-underline, none);\n  text-underline-offset: 3px;\n  text-decoration-color: color-mix(in srgb, currentColor 35%, transparent);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-link[data-tone=\"primary\"]:hover {\n  text-decoration: underline;\n}\n}\n\n/* ---------------- Banner ---------------- */\n.qu-banner {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  min-height: 40px;\n  padding: 6px 12px 6px 16px;\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  color: var(--qu-fg);\n  background: var(--qu-surface-2);\n  border-bottom: 1px solid var(--qu-border);\n}\n.qu-banner-icon {\n  display: inline-flex;\n  color: var(--qu-muted);\n  flex: none;\n}\n.qu-banner-icon svg {\n  width: 15px;\n  height: 15px;\n}\n.qu-banner-text {\n  flex: 1;\n  min-width: 0;\n}\n.qu-banner-action {\n  flex: none;\n  display: flex;\n  gap: 6px;\n}\n.qu-banner-close {\n  margin-right: -4px;\n}\n.qu-banner[data-tone=\"info\"] {\n  background: color-mix(in srgb, var(--qu-info) 9%, var(--qu-surface));\n  border-color: color-mix(in srgb, var(--qu-info) 20%, var(--qu-border));\n}\n.qu-banner[data-tone=\"info\"] .qu-banner-icon {\n  color: var(--qu-info);\n}\n.qu-banner[data-tone=\"ok\"] {\n  background: color-mix(in srgb, var(--qu-ok) 10%, var(--qu-surface));\n  border-color: color-mix(in srgb, var(--qu-ok) 22%, var(--qu-border));\n}\n.qu-banner[data-tone=\"ok\"] .qu-banner-icon {\n  color: var(--qu-ok);\n}\n.qu-banner[data-tone=\"warn\"] {\n  background: color-mix(in srgb, var(--qu-warn-dot) 13%, var(--qu-surface));\n  border-color: color-mix(in srgb, var(--qu-warn-dot) 30%, var(--qu-border));\n}\n.qu-banner[data-tone=\"warn\"] .qu-banner-icon {\n  color: var(--qu-warn);\n}\n.qu-banner[data-tone=\"danger\"] {\n  background: color-mix(in srgb, var(--qu-danger) 9%, var(--qu-surface));\n  border-color: color-mix(in srgb, var(--qu-danger) 22%, var(--qu-border));\n}\n.qu-banner[data-tone=\"danger\"] .qu-banner-icon {\n  color: var(--qu-danger);\n}\n\n/* ---------------- Copy / Code ---------------- */\n.qu-copy-ok {\n  color: var(--qu-ok);\n}\n/* gap-global：复制失败时的手动复制小框 */\n.qu-pop.qu-copy-manual {\n  width: 280px;\n  max-width: calc(100vw - 16px);\n  padding: 8px;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n.qu-copy-manual-hint {\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  color: var(--qu-muted);\n}\n.qu-copy-manual-input {\n  width: 100%;\n  box-sizing: border-box;\n  height: var(--qu-h-sm);\n  padding: 0 8px;\n  border: 1px solid var(--qu-border-strong);\n  border-radius: var(--qu-r-md);\n  background: var(--qu-surface);\n  color: var(--qu-fg);\n  font: var(--qu-fs-sm) / 1 var(--qu-font-mono);\n  outline: none;\n}\n.qu-copy-manual-input:focus-visible,\n.qu-copy-manual-input:focus {\n  border-color: var(--qu-primary);\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--qu-primary) 18%, transparent);\n}\n.qu-code {\n  font-family: var(--qu-font-mono);\n  font-size: 0.92em;\n  padding: 1px 5px;\n  border-radius: var(--qu-r-sm);\n  background: var(--qu-fill);\n  color: var(--qu-fg);\n}\n.qu-codeblock {\n  position: relative;\n  border-radius: var(--qu-r-lg);\n  background: var(--qu-surface-2);\n  box-shadow: inset 0 0 0 1px var(--qu-border);\n  overflow: hidden;\n  min-width: 0;\n}\n.qu-codeblock-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  height: 34px;\n  padding: 0 4px 0 12px;\n  border-bottom: 1px solid var(--qu-border);\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  color: var(--qu-muted);\n}\n.qu-codeblock-pre {\n  margin: 0;\n  padding: 10px 12px;\n  overflow: auto;\n  font-family: var(--qu-font-mono);\n  font-size: 12px;\n  line-height: 20px;\n  color: var(--qu-fg);\n  white-space: pre;\n  tab-size: 2;\n}\n.qu-codeblock-pre[data-wrap] {\n  white-space: pre-wrap;\n  word-break: break-all;\n}\n/* diff 着色（CodeBlock diff）：每行一块，底色铺满到最长那行 */\n.qu-codeblock-pre[data-diff] > code {\n  display: inline-block;\n  min-width: 100%;\n}\n.qu-diff-line {\n  display: block;\n  margin: 0 -12px;\n  padding: 0 12px;\n}\n.qu-diff-line[data-kind=\"add\"] {\n  background: color-mix(in srgb, var(--qu-ok) 9%, transparent);\n  color: color-mix(in srgb, var(--qu-ok) 70%, var(--qu-fg));\n}\n.qu-diff-line[data-kind=\"del\"] {\n  background: color-mix(in srgb, var(--qu-danger) 8%, transparent);\n  color: color-mix(in srgb, var(--qu-danger) 70%, var(--qu-fg));\n}\n.qu-diff-line[data-kind=\"hunk\"],\n.qu-diff-line[data-kind=\"meta\"] {\n  color: var(--qu-subtle);\n}\n.qu-codeblock-float {\n  position: absolute;\n  top: 4px;\n  right: 4px;\n  opacity: 0;\n  transition: opacity var(--qu-dur-fast);\n}\n\n.qu-codeblock:focus-within .qu-codeblock-float {\n  opacity: 1;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-codeblock:hover .qu-codeblock-float {\n  opacity: 1;\n}\n}\n.qu-codeblock-float .qu-btn {\n  background: var(--qu-surface);\n  box-shadow: var(--qu-shadow-raised);\n}\n\n/* ---------------- Collapse ---------------- */\n.qu-collapse[data-bordered] {\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-xl);\n  background: var(--qu-surface);\n  overflow: hidden;\n}\n.qu-collapse[data-bordered] > .qu-collapse-item + .qu-collapse-item {\n  border-top: 1px solid var(--qu-border);\n}\n.qu-collapse-item[data-bordered] {\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-lg);\n  background: var(--qu-surface);\n}\n.qu-collapse-head {\n  appearance: none;\n  width: 100%;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  min-height: 40px;\n  padding: 8px 14px 8px 12px;\n  border: 0;\n  background: transparent;\n  color: var(--qu-fg);\n  font: inherit;\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  text-align: left;\n  cursor: pointer;\n  border-radius: inherit;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-collapse-head:hover {\n  background: var(--qu-hover);\n}\n}\n.qu-collapse-head:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: -2px;\n}\n.qu-collapse-head:disabled {\n  opacity: 0.45;\n  cursor: default;\n}\n.qu-collapse-item:not([data-bordered]) .qu-collapse-head {\n  padding-left: 4px;\n  min-height: 32px;\n  border-radius: var(--qu-r-md);\n}\n.qu-collapse-chev {\n  width: 14px;\n  height: 14px;\n  color: var(--qu-subtle);\n  flex: none;\n  transition: transform var(--qu-dur) var(--qu-ease);\n}\n.qu-collapse-item[data-open] > .qu-collapse-head .qu-collapse-chev {\n  transform: rotate(90deg);\n}\n.qu-collapse-title {\n  flex: 1;\n  min-width: 0;\n  font-weight: var(--qu-fw-medium);\n}\n.qu-collapse-extra {\n  flex: none;\n  color: var(--qu-muted);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  display: flex;\n  align-items: center;\n  gap: 6px;\n}\n.qu-collapse-panel {\n  display: grid;\n  grid-template-rows: 0fr;\n  transition: grid-template-rows var(--qu-dur-slow) var(--qu-ease);\n}\n.qu-collapse-item[data-open] > .qu-collapse-panel {\n  grid-template-rows: 1fr;\n}\n.qu-collapse-inner {\n  overflow: hidden;\n  min-height: 0;\n  font-size: var(--qu-fs-sm);\n  color: var(--qu-muted);\n  line-height: var(--qu-lh-sm-loose);\n}\n.qu-collapse-item[data-open] > .qu-collapse-panel > .qu-collapse-inner {\n  padding: 0 14px 14px 34px;\n}\n.qu-collapse-item:not([data-bordered]) > .qu-collapse-panel > .qu-collapse-inner {\n  padding-left: 26px;\n  padding-right: 0;\n}\n.qu-collapse:not([data-bordered]) .qu-collapse-item[data-open] > .qu-collapse-panel > .qu-collapse-inner {\n  padding: 2px 0 10px 26px;\n}\n/* flush：正文不缩进，和标题行左边对齐 */\n.qu-collapse-item[data-flush][data-open] > .qu-collapse-panel > .qu-collapse-inner {\n  padding-left: 12px;\n}\n.qu-collapse-item[data-flush]:not([data-bordered]) > .qu-collapse-panel > .qu-collapse-inner,\n.qu-collapse:not([data-bordered]) .qu-collapse-item[data-flush][data-open] > .qu-collapse-panel > .qu-collapse-inner {\n  padding-left: 0;\n}\n\n/* ---------------- Steps ---------------- */\n.qu-steps {\n  list-style: none;\n  margin: 0;\n  padding: 0;\n  display: flex;\n  gap: 0;\n  counter-reset: none;\n}\n.qu-step {\n  position: relative;\n  flex: 1;\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n  min-width: 0;\n}\n.qu-steps[data-direction=\"horizontal\"] .qu-step:not(:last-child)::after {\n  content: \"\";\n  flex: 1;\n  height: 1px;\n  margin: 12px 10px 0 2px;\n  background: var(--qu-border-strong);\n  min-width: 16px;\n}\n.qu-steps[data-direction=\"horizontal\"] .qu-step[data-status=\"done\"]:not(:last-child)::after {\n  background: var(--qu-primary);\n}\n.qu-steps[data-direction=\"horizontal\"] .qu-step:last-child {\n  flex: none;\n}\n.qu-step-mark {\n  width: 24px;\n  height: 24px;\n  border-radius: 50%;\n  display: grid;\n  place-items: center;\n  flex: none;\n  font-size: 12px;\n  font-weight: var(--qu-fw-semibold);\n  font-variant-numeric: tabular-nums;\n  background: var(--qu-surface);\n  color: var(--qu-subtle);\n  box-shadow: inset 0 0 0 1px var(--qu-border-strong);\n  transition: background var(--qu-dur), color var(--qu-dur), box-shadow var(--qu-dur);\n}\n.qu-step-mark svg {\n  width: 12px;\n  height: 12px;\n}\n.qu-step[data-status=\"done\"] .qu-step-mark {\n  background: color-mix(in srgb, var(--qu-primary) 12%, var(--qu-surface));\n  color: var(--qu-primary);\n  box-shadow: none;\n}\n.qu-step[data-status=\"current\"] .qu-step-mark {\n  background: var(--qu-primary);\n  color: var(--qu-on-primary);\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--qu-primary) 16%, transparent);\n}\n.qu-step[data-status=\"error\"] .qu-step-mark {\n  background: var(--qu-danger);\n  color: var(--qu-on-danger);\n  box-shadow: none;\n}\n.qu-step-text {\n  min-width: 0;\n  padding-top: 2px;\n}\n.qu-step-title {\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  color: var(--qu-muted);\n  white-space: nowrap;\n  line-height: 20px;\n}\n.qu-step[data-status=\"current\"] .qu-step-title,\n.qu-step[data-status=\"done\"] .qu-step-title {\n  color: var(--qu-fg);\n}\n.qu-step[data-status=\"current\"] .qu-step-title {\n  font-weight: var(--qu-fw-medium);\n}\n.qu-step[data-status=\"error\"] .qu-step-title {\n  color: var(--qu-danger-text);\n}\n.qu-step-desc {\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  color: var(--qu-subtle);\n  margin-top: 1px;\n}\n.qu-steps[data-direction=\"vertical\"] {\n  flex-direction: column;\n}\n.qu-steps[data-direction=\"vertical\"] .qu-step {\n  padding-bottom: 18px;\n}\n.qu-steps[data-direction=\"vertical\"] .qu-step:not(:last-child)::before {\n  content: \"\";\n  position: absolute;\n  left: 11.5px;\n  top: 28px;\n  bottom: 4px;\n  width: 1px;\n  background: var(--qu-border-strong);\n}\n.qu-steps[data-direction=\"vertical\"] .qu-step[data-status=\"done\"]:not(:last-child)::before {\n  background: var(--qu-primary);\n}\n.qu-steps[data-direction=\"vertical\"] .qu-step:last-child {\n  padding-bottom: 0;\n}\n.qu-steps[data-direction=\"vertical\"] .qu-step-title {\n  white-space: normal;\n}\n.qu-steps[data-size=\"sm\"] .qu-step-mark {\n  width: 20px;\n  height: 20px;\n  font-size: 11px;\n}\n.qu-steps[data-size=\"sm\"] .qu-step-title {\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  line-height: 18px;\n}\n.qu-steps[data-size=\"sm\"][data-direction=\"horizontal\"] .qu-step:not(:last-child)::after {\n  margin-top: 10px;\n}\n\n/* ---------------- Timeline ---------------- */\n.qu-timeline {\n  list-style: none;\n  margin: 0;\n  padding: 0;\n}\n.qu-tl-item {\n  position: relative;\n  display: flex;\n  gap: 12px;\n  padding-bottom: 16px;\n}\n.qu-tl-item:not(:last-child)::before {\n  content: \"\";\n  position: absolute;\n  left: 7.5px;\n  top: 18px;\n  bottom: 0;\n  width: 1px;\n  background: var(--qu-border);\n}\n.qu-tl-item:last-child {\n  padding-bottom: 0;\n}\n.qu-tl-dot {\n  width: 16px;\n  height: 16px;\n  margin-top: 2px;\n  flex: none;\n  display: grid;\n  place-items: center;\n  position: relative;\n}\n.qu-tl-dot::after {\n  content: \"\";\n  width: 8px;\n  height: 8px;\n  border-radius: 50%;\n  background: var(--qu-subtle);\n  box-shadow: 0 0 0 3px var(--qu-bg);\n}\n.qu-tl-dot[data-icon]::after {\n  display: none;\n}\n.qu-tl-dot svg {\n  width: 14px;\n  height: 14px;\n  color: var(--qu-muted);\n  background: var(--qu-bg);\n}\n.qu-tl-item[data-tone=\"primary\"] .qu-tl-dot::after {\n  background: var(--qu-primary);\n}\n.qu-tl-item[data-tone=\"ok\"] .qu-tl-dot::after {\n  background: var(--qu-ok);\n}\n.qu-tl-item[data-tone=\"warn\"] .qu-tl-dot::after {\n  background: var(--qu-warn-dot);\n}\n.qu-tl-item[data-tone=\"danger\"] .qu-tl-dot::after {\n  background: var(--qu-danger);\n}\n.qu-tl-item[data-tone=\"primary\"] .qu-tl-dot svg {\n  color: var(--qu-primary);\n}\n.qu-tl-item[data-tone=\"ok\"] .qu-tl-dot svg {\n  color: var(--qu-ok);\n}\n.qu-tl-item[data-tone=\"danger\"] .qu-tl-dot svg {\n  color: var(--qu-danger);\n}\n.qu-tl-body {\n  flex: 1;\n  min-width: 0;\n}\n.qu-tl-head {\n  display: flex;\n  align-items: baseline;\n  gap: 10px;\n}\n.qu-tl-title {\n  flex: 1;\n  min-width: 0;\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  color: var(--qu-fg);\n}\n.qu-tl-time {\n  flex: none;\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  color: var(--qu-subtle);\n  font-variant-numeric: tabular-nums;\n}\n.qu-tl-desc {\n  margin-top: 2px;\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  color: var(--qu-muted);\n}\n/* 长时间 / 元信息：放不下时整段折到下一行，标题不被挤成一字一行 */\n.qu-tl-head {\n  flex-wrap: wrap;\n  row-gap: 0;\n}\n.qu-tl-title {\n  flex: 1 1 8em;\n  overflow-wrap: anywhere;\n}\n.qu-tl-time {\n  max-width: 100%;\n  overflow-wrap: anywhere;\n}\n.qu-tl-meta {\n  color: var(--qu-subtle);\n}\n.qu-timeline[data-layout=\"stacked\"] .qu-tl-body > .qu-tl-time {\n  display: block;\n  margin-top: 1px;\n  line-height: 18px;\n}\n\n/* ---------------- Descriptions ---------------- */\n.qu-desc {\n  margin: 0;\n  display: grid;\n  grid-template-columns: repeat(var(--qu-desc-cols, 1), minmax(0, 1fr));\n  column-gap: 24px;\n}\n.qu-desc-item {\n  display: grid;\n  grid-template-columns: var(--qu-desc-label, 96px) minmax(0, 1fr);\n  gap: 12px;\n  align-items: center;\n  min-height: 32px;\n  padding: 4px 0;\n}\n.qu-desc dt {\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  color: var(--qu-muted);\n}\n.qu-desc dd {\n  margin: 0;\n  display: flex;\n  align-items: center;\n  gap: 2px;\n  min-width: 0;\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  color: var(--qu-fg);\n}\n.qu-desc-value {\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-desc dd .qu-btn {\n  opacity: 0;\n  transition: opacity var(--qu-dur-fast);\n}\n\n.qu-desc dd .qu-btn:focus-visible {\n  opacity: 1;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-desc-item:hover dd .qu-btn {\n  opacity: 1;\n}\n}\n.qu-desc[data-bordered] {\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-xl);\n  background: var(--qu-surface);\n  padding: 4px 16px;\n}\n.qu-desc[data-bordered] .qu-desc-item {\n  min-height: 40px;\n}\n.qu-desc[data-bordered] .qu-desc-item + .qu-desc-item {\n  border-top: 1px solid var(--qu-border);\n}\n\n/* ---------------- Table 表格（gap-layout） ---------------- */\n.qu-table-wrap {\n  max-width: 100%;\n  overflow: auto;\n  min-width: 0;\n  border-radius: var(--qu-r-lg);\n}\n.qu-table-wrap[data-bordered] {\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-xl);\n  background: var(--qu-surface);\n}\n.qu-table-wrap:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 2px;\n}\n.qu-table {\n  width: 100%;\n  border-collapse: separate;\n  border-spacing: 0;\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  color: var(--qu-fg);\n  font-variant-numeric: tabular-nums;\n}\n.qu-table th,\n.qu-table td {\n  padding: 9px 12px;\n  text-align: left;\n  vertical-align: middle;\n  border-bottom: 1px solid var(--qu-border);\n  line-height: 20px;\n}\n.qu-table th {\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  font-weight: var(--qu-fw-medium);\n  color: var(--qu-muted);\n  white-space: nowrap;\n  background: var(--qu-surface);\n}\n.qu-table-wrap[data-bordered] th {\n  background: var(--qu-surface-2);\n}\n.qu-table[data-size=\"sm\"] th,\n.qu-table[data-size=\"sm\"] td {\n  padding: 6px 10px;\n  line-height: 18px;\n}\n.qu-table[data-size=\"sm\"] td {\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n}\n.qu-table tbody tr:last-child > td {\n  border-bottom: 0;\n}\n.qu-table [data-align=\"center\"] {\n  text-align: center;\n}\n.qu-table [data-align=\"right\"] {\n  text-align: right;\n}\n.qu-table tr[data-clickable] {\n  cursor: pointer;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-table tr[data-clickable]:hover > td {\n  background: var(--qu-hover);\n}\n}\n.qu-table tr[data-clickable]:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: -2px;\n}\n.qu-table-wrap[data-sticky] thead th {\n  position: sticky;\n  top: 0;\n  z-index: 1;\n}\n.qu-table-ellipsis {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-table-empty {\n  padding: 28px 12px;\n  text-align: center;\n  color: var(--qu-subtle);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n}\n\n/* stackBelow：容器窄时每行一张卡，每格「列标题 | 值」两栏；表头只留给读屏 */\n.qu-table-wrap[data-stacked] {\n  position: relative;\n  border: 0;\n  border-radius: 0;\n  background: none;\n}\n.qu-table-wrap[data-stacked] .qu-table,\n.qu-table-wrap[data-stacked] tbody,\n.qu-table-wrap[data-stacked] tr,\n.qu-table-wrap[data-stacked] td {\n  display: block;\n}\n.qu-table-wrap[data-stacked] thead {\n  position: absolute;\n  width: 1px;\n  height: 1px;\n  overflow: hidden;\n  clip-path: inset(50%);\n  white-space: nowrap;\n}\n.qu-table-wrap[data-stacked] tbody {\n  display: grid;\n  gap: 8px;\n}\n.qu-table-wrap[data-stacked] tbody tr {\n  padding: 6px 12px;\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-lg);\n  background: var(--qu-surface);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-table-wrap[data-stacked] tr[data-clickable]:hover {\n  background: var(--qu-hover);\n}\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-table-wrap[data-stacked] tr[data-clickable]:hover > td {\n  background: none;\n}\n}\n.qu-table-wrap[data-stacked] tbody td {\n  display: grid;\n  grid-template-columns: minmax(72px, 34%) minmax(0, 1fr);\n  align-items: baseline;\n  gap: 12px;\n  padding: 5px 0;\n  border-bottom: 0;\n  text-align: left;\n}\n.qu-table-wrap[data-stacked] tbody td[data-full] {\n  grid-template-columns: minmax(0, 1fr);\n}\n.qu-table-wrap[data-stacked] tbody td:first-child[data-full] {\n  font-weight: var(--qu-fw-medium);\n}\n.qu-table-wrap[data-stacked] .qu-table-empty-row {\n  border-style: dashed;\n}\n.qu-table-wrap[data-stacked] tbody td.qu-table-empty {\n  display: block;\n  padding: 20px 0;\n  text-align: center;\n}\n.qu-table-label {\n  min-width: 0;\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  color: var(--qu-muted);\n  overflow-wrap: anywhere;\n}\n.qu-table-value {\n  min-width: 0;\n  overflow-wrap: anywhere;\n}\n\n/* ---------------- Breadcrumb 路径（gap-layout） ---------------- */\n.qu-breadcrumb ol {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 2px 0;\n  margin: 0;\n  padding: 0;\n  list-style: none;\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  line-height: 20px;\n  min-width: 0;\n}\n.qu-crumb {\n  display: inline-flex;\n  align-items: center;\n  min-width: 0;\n}\n.qu-crumb-sep {\n  display: inline-flex;\n  color: var(--qu-subtle);\n  margin: 0 2px;\n}\n.qu-crumb-sep svg {\n  width: 12px;\n  height: 12px;\n}\n.qu-crumb-link,\n.qu-crumb-current,\n.qu-crumb-plain {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  max-width: 16em;\n  min-width: 0;\n  padding: 2px 4px;\n  border-radius: var(--qu-r-sm);\n}\n.qu-crumb-link {\n  appearance: none;\n  margin: 0;\n  border: 0;\n  background: none;\n  font: inherit;\n  color: var(--qu-muted);\n  text-decoration: none;\n  cursor: pointer;\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-crumb-link:hover {\n  color: var(--qu-fg);\n  background: var(--qu-hover);\n}\n}\n.qu-crumb-link:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: -2px;\n}\n.qu-crumb-plain {\n  color: var(--qu-muted);\n}\n.qu-crumb-link[data-current] {\n  color: var(--qu-fg);\n  font-weight: var(--qu-fw-medium);\n}\n.qu-crumb [data-drop-over] {\n  color: var(--qu-fg);\n  background: var(--qu-selected);\n  outline: 1px solid var(--qu-primary);\n  outline-offset: -1px;\n}\n.qu-crumb-current {\n  color: var(--qu-fg);\n  font-weight: var(--qu-fw-medium);\n}\n.qu-crumb-text {\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-crumb-link svg,\n.qu-crumb-current svg,\n.qu-crumb-plain svg {\n  flex: none;\n  width: 14px;\n  height: 14px;\n}\n.qu-crumb-more {\n  letter-spacing: 0.05em;\n}\n\n/* ---------------- Markdown 正文（gap-layout） ---------------- */\n.qu-md {\n  min-width: 0;\n  color: var(--qu-fg);\n  font-size: inherit;\n  line-height: var(--qu-lh-md-loose);\n  overflow-wrap: anywhere;\n}\n.qu-md > :first-child {\n  margin-top: 0;\n}\n.qu-md > :last-child {\n  margin-bottom: 0;\n}\n.qu-md p,\n.qu-md ul,\n.qu-md ol,\n.qu-md blockquote,\n.qu-md .qu-md-code,\n.qu-md .qu-md-table,\n.qu-md hr {\n  margin: 0 0 0.75em;\n}\n.qu-md .qu-md-h {\n  margin: 1.2em 0 0.5em;\n  line-height: round(nearest, 1.4em, 1px);\n  font-weight: var(--qu-fw-semibold);\n  color: var(--qu-fg);\n}\n.qu-md > .qu-md-h:first-child {\n  margin-top: 0;\n}\n.qu-md h1.qu-md-h {\n  font-size: 1.45em;\n}\n.qu-md h2.qu-md-h {\n  font-size: 1.25em;\n}\n.qu-md h3.qu-md-h {\n  font-size: 1.1em;\n}\n.qu-md h4.qu-md-h,\n.qu-md h5.qu-md-h,\n.qu-md h6.qu-md-h {\n  font-size: 1em;\n}\n.qu-md h6.qu-md-h {\n  color: var(--qu-muted);\n}\n.qu-md ul,\n.qu-md ol {\n  padding-left: 1.5em;\n}\n.qu-md li + li,\n.qu-md li > ul,\n.qu-md li > ol {\n  margin-top: 0.25em;\n}\n.qu-md li > ul,\n.qu-md li > ol,\n.qu-md li > :last-child {\n  margin-bottom: 0;\n}\n.qu-md li::marker {\n  color: var(--qu-subtle);\n}\n.qu-md li[data-task] {\n  position: relative;\n  list-style: none;\n}\n.qu-md-check {\n  position: absolute;\n  left: -1.4em;\n  top: calc(0.85em - 7px);\n  width: 14px;\n  height: 14px;\n  display: grid;\n  place-items: center;\n  border-radius: var(--qu-r-sm);\n  box-shadow: inset 0 0 0 1px var(--qu-border-strong);\n  background: var(--qu-surface);\n  color: var(--qu-on-primary);\n}\n.qu-md-check[aria-checked=\"true\"] {\n  background: var(--qu-primary);\n  box-shadow: none;\n}\n.qu-md-check svg {\n  width: 11px;\n  height: 11px;\n}\n.qu-md li[data-task=\"done\"] {\n  color: var(--qu-muted);\n}\n.qu-md blockquote {\n  padding: 0 0 0 12px;\n  border-left: 3px solid var(--qu-border-strong);\n  color: var(--qu-muted);\n}\n.qu-md hr {\n  border: 0;\n  border-top: 1px solid var(--qu-border);\n  margin-block: 1.2em;\n}\n.qu-md-link.qu-link {\n  display: inline;\n  text-decoration: underline;\n  text-decoration-color: color-mix(in srgb, currentColor 35%, transparent);\n  text-underline-offset: 3px;\n}\n.qu-md-img {\n  display: block;\n  max-width: 100%;\n  height: auto;\n  margin: 0.25em 0;\n  border-radius: var(--qu-r-lg);\n}\n.qu-md strong {\n  font-weight: var(--qu-fw-semibold);\n}\n.qu-md del {\n  color: var(--qu-muted);\n}\n.qu-md .qu-table td,\n.qu-md .qu-table th {\n  white-space: normal;\n}\n\n/* ---------------- FileCard ---------------- */\n.qu-file {\n  position: relative;\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  min-width: 0;\n  padding: 8px 8px 8px 10px;\n  border-radius: var(--qu-r-lg);\n  background: var(--qu-surface);\n  box-shadow: inset 0 0 0 1px var(--qu-border);\n  overflow: hidden;\n}\n.qu-file[data-clickable] {\n  cursor: pointer;\n  transition: box-shadow var(--qu-dur-fast), background var(--qu-dur-fast);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-file[data-clickable]:hover {\n  box-shadow: inset 0 0 0 1px var(--qu-border-strong), var(--qu-shadow-card);\n}\n}\n.qu-file[data-clickable]:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 2px;\n}\n.qu-file[data-status=\"error\"] {\n  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--qu-danger) 40%, var(--qu-border));\n}\n.qu-file-icon {\n  position: relative;\n  width: 40px;\n  height: 46px;\n  flex: none;\n  display: grid;\n  place-items: center;\n  color: var(--qu-file-c);\n}\n/* 大文件图标和右边两行（名字 + 大小）一样高，不显得挤（12-05） */\n.qu-file-icon svg {\n  width: 40px;\n  height: 46px;\n  --qu-icon-stroke: 1.25px;\n  fill: color-mix(in srgb, var(--qu-file-c) 10%, var(--qu-surface));\n}\n.qu-file-icon b {\n  position: absolute;\n  left: 50%;\n  bottom: 8px;\n  transform: translateX(-50%);\n  padding: 0 3px;\n  border-radius: 3px;\n  background: var(--qu-file-c);\n  color: var(--qu-file-on);\n  font-size: 8.5px;\n  line-height: 12px;\n  font-weight: 700;\n  letter-spacing: 0.02em;\n}\n.qu-file-thumb {\n  width: 44px;\n  height: 44px;\n  flex: none;\n  border-radius: var(--qu-r-md);\n  overflow: hidden;\n  background: var(--qu-fill);\n}\n.qu-file-thumb img {\n  width: 100%;\n  height: 100%;\n  object-fit: cover;\n  display: block;\n}\n.qu-file-text {\n  flex: 1;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n.qu-file-name {\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md);\n  color: var(--qu-fg);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.qu-file-sub {\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  color: var(--qu-subtle);\n  font-variant-numeric: tabular-nums;\n}\n.qu-file-err {\n  color: var(--qu-danger-text);\n}\n.qu-file-actions {\n  flex: none;\n  display: flex;\n  align-items: center;\n  gap: 2px;\n}\n.qu-file-progress {\n  position: absolute;\n  left: 0;\n  bottom: 0;\n  height: 2px;\n  background: var(--qu-primary);\n  transition: width var(--qu-dur-slow) var(--qu-ease);\n}\n.qu-file[data-compact] {\n  padding: 4px 6px 4px 8px;\n  gap: 8px;\n}\n.qu-file[data-compact] .qu-file-icon,\n.qu-file[data-compact] .qu-file-icon svg {\n  width: 22px;\n  height: 26px;\n}\n.qu-file[data-compact] .qu-file-icon b {\n  font-size: 6px;\n  line-height: 9px;\n  bottom: 4px;\n}\n.qu-file[data-compact] .qu-file-thumb {\n  width: 26px;\n  height: 26px;\n}\n.qu-file[data-compact] .qu-file-name {\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n}\n\n/* ---------------- Dropzone ---------------- */\n.qu-drop {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  justify-content: center;\n  gap: 8px;\n  padding: 24px 16px;\n  border: 1px dashed var(--qu-border-strong);\n  border-radius: var(--qu-r-xl);\n  background: var(--qu-surface);\n  color: var(--qu-muted);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  text-align: center;\n  transition: border-color var(--qu-dur-fast), background var(--qu-dur-fast);\n}\n.qu-drop[data-compact] {\n  flex-direction: row;\n  padding: 12px 16px;\n}\n.qu-drop[data-over] {\n  border-color: var(--qu-primary);\n  border-style: solid;\n  background: color-mix(in srgb, var(--qu-primary) 6%, var(--qu-surface));\n  color: var(--qu-fg);\n}\n.qu-drop[data-disabled] {\n  opacity: 0.5;\n}\n.qu-drop-icon {\n  width: 36px;\n  height: 36px;\n  border-radius: var(--qu-r-lg);\n  display: grid;\n  place-items: center;\n  background: var(--qu-surface-2);\n  box-shadow: inset 0 0 0 1px var(--qu-border);\n  color: var(--qu-muted);\n}\n.qu-drop[data-compact] .qu-drop-icon {\n  width: 28px;\n  height: 28px;\n}\n.qu-drop-icon svg {\n  width: 16px;\n  height: 16px;\n}\n.qu-drop[data-over] .qu-drop-icon {\n  color: var(--qu-primary);\n  transform: translateY(-2px);\n  transition: transform var(--qu-dur) var(--qu-ease-spring);\n}\n\n/* ---------------- Combobox / TagInput ---------------- */\n.qu-combo {\n  min-width: 180px;\n}\n.qu-combo-field {\n  width: 100%;\n  padding-right: 8px;\n}\n.qu-combo-field .qu-select-chev {\n  pointer-events: none;\n}\n.qu-taginput {\n  height: auto;\n  min-height: var(--qu-h-md);\n  flex-wrap: wrap;\n  gap: 4px;\n  padding: 4px 8px;\n}\n.qu-taginput[data-size=\"sm\"] {\n  min-height: var(--qu-h-sm);\n  padding: 3px 6px;\n}\n.qu-taginput input {\n  flex: 1 0 80px;\n  height: 22px;\n}\n\n/* ---------------- Drawer / Sheet ---------------- */\n.qu-drawer-scrim {\n  display: flex;\n  padding: 0;\n  place-items: initial;\n}\n.qu-drawer-scrim[data-side=\"right\"] {\n  justify-content: flex-end;\n}\n.qu-drawer-scrim[data-side=\"bottom\"] {\n  align-items: flex-end;\n}\n.qu-drawer {\n  display: flex;\n  flex-direction: column;\n  background: var(--qu-surface);\n  box-shadow: var(--qu-shadow-pop), inset 0 0 0 1px var(--qu-border);\n  outline: none;\n  max-width: 100vw;\n}\n.qu-drawer[data-side=\"right\"],\n.qu-drawer[data-side=\"left\"] {\n  width: min(100vw, var(--qu-drawer-w, 420px));\n  height: 100%;\n}\n.qu-drawer[data-side=\"right\"] {\n  border-radius: var(--qu-r-xl) 0 0 var(--qu-r-xl);\n  animation: qu-drawer-r var(--qu-dur-slow) var(--qu-ease-spring);\n}\n.qu-drawer[data-side=\"left\"] {\n  border-radius: 0 var(--qu-r-xl) var(--qu-r-xl) 0;\n  animation: qu-drawer-l var(--qu-dur-slow) var(--qu-ease-spring);\n}\n.qu-drawer[data-side=\"bottom\"] {\n  width: 100%;\n  max-height: 85vh;\n  border-radius: var(--qu-r-2xl) var(--qu-r-2xl) 0 0;\n  animation: qu-drawer-b 280ms var(--qu-ease-spring);\n  padding-bottom: env(safe-area-inset-bottom);\n}\n@keyframes qu-drawer-r {\n  from {\n    transform: translateX(24px);\n    opacity: 0;\n  }\n}\n@keyframes qu-drawer-l {\n  from {\n    transform: translateX(-24px);\n    opacity: 0;\n  }\n}\n@keyframes qu-drawer-b {\n  from {\n    transform: translateY(40%);\n    opacity: 0.4;\n  }\n}\n.qu-drawer-grip {\n  width: 36px;\n  height: 4px;\n  border-radius: 2px;\n  background: var(--qu-border-strong);\n  margin: 8px auto 0;\n  flex: none;\n}\n.qu-drawer-head {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  min-height: 52px;\n  padding: 10px 12px 6px 20px;\n  flex: none;\n}\n.qu-drawer-title {\n  flex: 1;\n  margin: 0;\n  font-size: var(--qu-fs-lg);\n  line-height: var(--qu-lh-lg);\n  font-weight: var(--qu-fw-semibold);\n}\n.qu-drawer-body {\n  flex: 1;\n  min-height: 0;\n  overflow: auto;\n  padding: 6px 20px 20px;\n}\n.qu-drawer-foot {\n  flex: none;\n  display: flex;\n  justify-content: flex-end;\n  gap: 8px;\n  padding: 12px 20px;\n  border-top: 1px solid var(--qu-border);\n}\n/* gap-global：底部面板按住抓手 / 标题栏下拉关闭——抓手周围留出好按的区域 */\n.qu-drawer[data-side=\"bottom\"] > .qu-drawer-grip {\n  box-sizing: content-box;\n  padding: 8px 40%;\n  margin: 0 auto;\n  background-clip: content-box;\n  touch-action: none;\n  cursor: grab;\n}\n.qu-drawer[data-side=\"bottom\"] > .qu-drawer-grip + .qu-drawer-head {\n  touch-action: none;\n}\n.qu-drawer[data-dragging],\n.qu-drawer[data-dragging] * {\n  cursor: grabbing;\n  user-select: none;\n  -webkit-user-select: none;\n}\n\n/* ---------------- ThemePicker ---------------- */\n.qu-theme-picker {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 10px;\n}\n.qu-swatch {\n  appearance: none;\n  width: var(--qu-swatch, 28px);\n  height: var(--qu-swatch, 28px);\n  padding: 0;\n  border: 0;\n  border-radius: 50%;\n  background: var(--qu-swatch-c);\n  color: var(--qu-swatch-check);\n  display: grid;\n  place-items: center;\n  cursor: pointer;\n  box-shadow: inset 0 0 0 1px var(--qu-swatch-edge);\n  transition: transform var(--qu-dur-fast) var(--qu-ease), box-shadow var(--qu-dur-fast);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-swatch:hover {\n  transform: scale(1.08);\n}\n}\n.qu-swatch[aria-checked=\"true\"] {\n  box-shadow: 0 0 0 2px var(--qu-bg), 0 0 0 4px var(--qu-swatch-c);\n}\n.qu-swatch:focus-visible {\n  outline: 2px solid var(--qu-swatch-c);\n  outline-offset: 4px;\n}\n.qu-swatch svg {\n  width: 14px;\n  height: 14px;\n}\n\n/* ---------------- PaletteCards ---------------- */\n.qu-pcards {\n  /* 撑满所在宽度（右边和行里的控件对齐），一行最多 --qu-pcards-cols 列，窄了按 112px 往下换行 */\n  --qu-pcards-cols: 5;\n  display: grid;\n  grid-template-columns: repeat(auto-fill, minmax(max(112px, calc((100% - (var(--qu-pcards-cols) - 1) * 12px) / var(--qu-pcards-cols))), 1fr));\n  gap: 12px;\n}\n.qu-pcard {\n  appearance: none;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  min-width: 0;\n  margin: 0;\n  padding: 0;\n  border: 0;\n  background: none;\n  color: var(--qu-muted);\n  font: inherit;\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  text-align: center;\n  cursor: pointer;\n}\n.qu-pcard-thumb {\n  position: relative;\n  display: block;\n  aspect-ratio: 150 / 95;\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-lg);\n  background: color-mix(in srgb, var(--qu-pc) 9%, var(--qu-surface));\n  overflow: hidden;\n  transition: border-color var(--qu-dur-fast), box-shadow var(--qu-dur-fast);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-pcard:hover .qu-pcard-thumb {\n  border-color: var(--qu-border-strong);\n}\n}\n.qu-pcard[aria-checked=\"true\"] .qu-pcard-thumb {\n  border-color: var(--qu-pc);\n  box-shadow: 0 0 0 1px var(--qu-pc);\n}\n.qu-pcard:focus-visible {\n  outline: none;\n}\n.qu-pcard:focus-visible .qu-pcard-thumb {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 2px;\n}\n.qu-pcard-bar,\n.qu-pcard-line {\n  position: absolute;\n  left: 11%;\n  border-radius: 3px;\n}\n.qu-pcard-bar {\n  top: 14%;\n  width: 46%;\n  height: 5px;\n  background: var(--qu-pc);\n}\n.qu-pcard-line {\n  top: 25%;\n  width: 32%;\n  height: 4px;\n  background: color-mix(in srgb, var(--qu-fg) 13%, transparent);\n}\n.qu-pcard-inner {\n  position: absolute;\n  left: 11%;\n  right: 8%;\n  top: 40%;\n  bottom: -8%;\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-md);\n  background: var(--qu-surface);\n}\n.qu-pcard-inner > .qu-pcard-line {\n  top: 24%;\n  left: 10%;\n  width: 50%;\n}\n.qu-pcard-inner > .qu-pcard-line + .qu-pcard-line {\n  top: 46%;\n  width: 34%;\n}\n.qu-pcard-radio {\n  position: absolute;\n  top: 9%;\n  right: 7%;\n  width: 16px;\n  height: 16px;\n  border: 1.5px solid var(--qu-border-strong);\n  border-radius: 50%;\n  background: var(--qu-surface);\n}\n.qu-pcard[aria-checked=\"true\"] .qu-pcard-radio {\n  border-color: var(--qu-pc);\n  background: var(--qu-pc);\n  box-shadow: inset 0 0 0 3px var(--qu-surface);\n}\n.qu-pcard[aria-checked=\"true\"] .qu-pcard-name {\n  color: var(--qu-fg);\n  font-weight: var(--qu-fw-medium);\n}\n.qu-ctx-target {\n  display: contents;\n}\n\n/* ---------------- Carousel ---------------- */\n.qu-carousel {\n  position: relative;\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  min-width: 0;\n  border-radius: var(--qu-r-xl);\n  outline: none;\n}\n.qu-carousel[data-direction=\"vertical\"] {\n  flex-direction: row;\n  align-items: center;\n}\n.qu-carousel:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 2px;\n}\n.qu-carousel-view {\n  position: relative;\n  display: grid;\n  flex: 1;\n  align-self: stretch;\n  min-width: 0;\n  overflow: hidden;\n  border-radius: inherit;\n  touch-action: pan-y;\n}\n.qu-carousel[data-direction=\"vertical\"] .qu-carousel-view {\n  touch-action: pan-x;\n}\n.qu-carousel-slide {\n  grid-area: 1 / 1;\n  min-width: 0;\n  min-height: 0;\n  will-change: transform;\n}\n.qu-carousel[data-effect=\"stack\"] .qu-carousel-view {\n  overflow: visible;\n}\n/* 普通页面里裁掉离开的牌，留出露出的牌和阴影的余量；不支持 overflow-clip-margin 的（Safari 18 以前）保持可见，\n * 停好的牌已经收回原位，不会撑大滚动区域。WhatsNew 里不裁。 */\n@supports (overflow-clip-margin: 1px) {\n  .qu-carousel[data-effect=\"stack\"] .qu-carousel-view {\n    overflow: clip;\n    overflow-clip-margin: 24px;\n  }\n  .qu-whatsnew-wrap .qu-carousel[data-effect=\"stack\"] .qu-carousel-view {\n    overflow: visible;\n  }\n}\n.qu-carousel[data-effect=\"stack\"][data-direction=\"vertical\"] .qu-carousel-view {\n  padding-top: calc(var(--qu-carousel-peek, 12px) * 2);\n}\n.qu-carousel[data-effect=\"stack\"][data-direction=\"vertical\"] .qu-carousel-slide {\n  transform-origin: 50% 0;\n}\n.qu-carousel[data-effect=\"stack\"][data-direction=\"horizontal\"] .qu-carousel-view {\n  padding-right: calc(var(--qu-carousel-peek, 12px) * 2);\n}\n.qu-carousel[data-effect=\"stack\"][data-direction=\"horizontal\"] .qu-carousel-slide {\n  transform-origin: 100% 50%;\n}\n.qu-carousel[data-dragging] {\n  user-select: none;\n  -webkit-user-select: none;\n  cursor: grabbing;\n}\n.qu-carousel-arrow {\n  appearance: none;\n  position: absolute;\n  z-index: 40;\n  width: 32px;\n  height: 32px;\n  padding: 0;\n  border: 0;\n  border-radius: var(--qu-r-pill);\n  display: grid;\n  place-items: center;\n  background: var(--qu-glass);\n  -webkit-backdrop-filter: blur(12px);\n  backdrop-filter: blur(12px);\n  color: var(--qu-fg);\n  box-shadow: var(--qu-shadow-raised);\n  cursor: pointer;\n  transition: background var(--qu-dur-fast), opacity var(--qu-dur-fast);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-carousel-arrow:hover {\n  background: var(--qu-surface);\n}\n}\n.qu-carousel-arrow:focus-visible,\n.qu-carousel-dot:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 2px;\n}\n.qu-carousel-arrow[aria-disabled=\"true\"] {\n  opacity: 0.35;\n  cursor: default;\n}\n.qu-carousel-arrow svg {\n  width: 16px;\n  height: 16px;\n}\n.qu-carousel[data-direction=\"horizontal\"] .qu-carousel-arrow {\n  top: 50%;\n  margin-top: -16px;\n}\n.qu-carousel[data-direction=\"horizontal\"] .qu-carousel-arrow[data-dir=\"prev\"] {\n  left: 10px;\n}\n.qu-carousel[data-direction=\"horizontal\"] .qu-carousel-arrow[data-dir=\"next\"] {\n  right: 10px;\n}\n.qu-carousel[data-direction=\"vertical\"] .qu-carousel-arrow {\n  right: 10px;\n}\n.qu-carousel[data-direction=\"vertical\"] .qu-carousel-arrow[data-dir=\"prev\"] {\n  top: calc(50% - 36px);\n}\n.qu-carousel[data-direction=\"vertical\"] .qu-carousel-arrow[data-dir=\"next\"] {\n  top: calc(50% + 4px);\n}\n.qu-carousel[data-effect=\"stack\"][data-direction=\"horizontal\"] .qu-carousel-arrow[data-dir=\"next\"] {\n  right: calc(var(--qu-carousel-peek, 12px) * 2 + 10px);\n}\n.qu-carousel-dots {\n  display: flex;\n  justify-content: center;\n  align-items: center;\n  gap: 2px;\n  flex: none;\n}\n.qu-carousel[data-direction=\"vertical\"] .qu-carousel-dots {\n  flex-direction: column;\n}\n.qu-carousel-dot {\n  appearance: none;\n  border: 0;\n  margin: 0;\n  padding: 4px;\n  background: none;\n  cursor: pointer;\n  display: grid;\n  place-items: center;\n}\n.qu-carousel-dot::before {\n  content: \"\";\n  display: block;\n  width: 6px;\n  height: 6px;\n  border-radius: var(--qu-r-pill);\n  background: var(--qu-border-strong);\n  transition: width var(--qu-dur) var(--qu-ease), height var(--qu-dur) var(--qu-ease), background var(--qu-dur);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-carousel-dot:hover::before {\n  background: var(--qu-subtle);\n}\n}\n.qu-carousel-dot[data-active]::before {\n  width: 16px;\n  background: var(--qu-primary);\n}\n.qu-carousel[data-direction=\"vertical\"] .qu-carousel-dot[data-active]::before {\n  width: 6px;\n  height: 16px;\n}\n\n/* ---------------- WhatsNew ---------------- */\n.qu-whatsnew-scrim {\n  -webkit-backdrop-filter: blur(8px);\n  backdrop-filter: blur(8px);\n}\n.qu-dialog.qu-whatsnew {\n  --qu-whatsnew-gutter: 60px;\n  --qu-carousel-peek: 12px;\n  background: transparent;\n  box-shadow: none;\n  max-height: none;\n  /* 入场比普通对话框慢、幅度大：从下面浮上来、略带回弹（用户 12-04「弹出太突然了」） */\n  animation: qu-whatsnew-in 560ms var(--qu-ease-spring) 60ms both;\n}\n.qu-scrim.qu-whatsnew-scrim {\n  animation: qu-fade-in 360ms ease-out;\n}\n/* 右侧翻页按钮晚一拍出来（容器只挂载一次，翻页不会重放） */\n.qu-whatsnew .qu-whatsnew-nav {\n  animation: qu-whatsnew-nav-in 320ms var(--qu-ease-spring) 380ms both;\n}\n.qu-whatsnew-scrim[data-state=\"closed\"] .qu-dialog.qu-whatsnew {\n  animation: qu-whatsnew-out 200ms ease-in forwards;\n}\n/* 遮罩的退场决定什么时候卸载（usePresence 等它的 animationend）：比卡片的长一点，卡片退场不被截断 */\n.qu-scrim.qu-whatsnew-scrim[data-state=\"closed\"] {\n  animation-duration: 220ms;\n}\n@keyframes qu-whatsnew-in {\n  from {\n    opacity: 0;\n    transform: translateY(40px) scale(0.92);\n  }\n}\n@keyframes qu-whatsnew-nav-in {\n  from {\n    opacity: 0;\n    transform: translateX(-8px);\n  }\n}\n@keyframes qu-whatsnew-out {\n  to {\n    opacity: 0;\n    transform: translateY(16px) scale(0.96);\n  }\n}\n.qu-whatsnew > .qu-dialog-body {\n  padding: 0;\n  overflow: visible;\n  color: var(--qu-fg);\n  line-height: var(--qu-lh-md);\n}\n.qu-whatsnew-wrap {\n  position: relative;\n  padding: 0 var(--qu-whatsnew-gutter);\n}\n/* 打开时焦点放在轮播上只是为了接 ↑ ↓ 翻页，不画焦点环（翻页按钮自己有） */\n.qu-whatsnew .qu-carousel:focus-visible {\n  outline: none;\n}\n.qu-whatsnew-wrap > .qu-carousel {\n  border-radius: var(--qu-r-2xl);\n}\n.qu-whatsnew-card {\n  display: flex;\n  flex-direction: column;\n  height: 100%;\n  padding: 12px;\n  border-radius: 20px;\n  background: var(--qu-surface);\n  box-shadow: var(--qu-shadow-pop), inset 0 0 0 1px var(--qu-border);\n}\n.qu-whatsnew-card > * {\n  transition: opacity var(--qu-dur-slow) var(--qu-ease);\n}\n/* 后面露出的牌只露空白卡面，翻到前面时内容淡入 */\n.qu-carousel-slide[data-behind] .qu-whatsnew-card > * {\n  opacity: 0;\n}\n.qu-whatsnew-media {\n  position: relative;\n  aspect-ratio: 16 / 9;\n  max-height: 46vh;\n  border-radius: var(--qu-r-xl);\n  overflow: hidden;\n  background: var(--qu-surface-2);\n}\n.qu-whatsnew-media > img,\n.qu-whatsnew-media > video,\n.qu-whatsnew-media > svg {\n  display: block;\n  width: 100%;\n  height: 100%;\n  object-fit: cover;\n}\n.qu-whatsnew-text {\n  padding: 16px 10px 8px;\n}\n.qu-whatsnew-version {\n  font-size: var(--qu-fs-xs);\n  line-height: var(--qu-lh-xs);\n  color: var(--qu-subtle);\n}\n.qu-whatsnew-title {\n  margin: 4px 0 6px;\n  font-size: var(--qu-fs-xl);\n  font-weight: var(--qu-fw-semibold);\n  line-height: var(--qu-lh-xl);\n  color: var(--qu-fg);\n}\n.qu-whatsnew-body {\n  font-size: var(--qu-fs-md);\n  line-height: var(--qu-lh-md-loose);\n  color: var(--qu-muted);\n}\n.qu-whatsnew-close.qu-whatsnew-close {\n  position: absolute;\n  z-index: 50;\n  top: calc(var(--qu-carousel-peek) * 2 + 20px);\n  right: calc(var(--qu-whatsnew-gutter) + 20px);\n  border-radius: var(--qu-r-pill);\n  /* 淡一点（用户 12-04）：平时半透明、没阴影，先看卡片；悬停 / 键盘聚焦时回到毛玻璃圆底 */\n  background: color-mix(in srgb, var(--qu-glass) 50%, transparent);\n  -webkit-backdrop-filter: blur(12px);\n  backdrop-filter: blur(12px);\n  box-shadow: none;\n  opacity: 0.55;\n  transition: opacity var(--qu-dur-fast), background var(--qu-dur-fast), box-shadow var(--qu-dur-fast);\n}\n.qu-whatsnew-close.qu-whatsnew-close:hover,\n.qu-whatsnew-close.qu-whatsnew-close:focus-visible {\n  opacity: 1;\n  background: var(--qu-glass);\n  box-shadow: var(--qu-shadow-raised);\n}\n.qu-whatsnew-nav {\n  position: absolute;\n  z-index: 50;\n  right: 0;\n  top: calc(var(--qu-carousel-peek) * 2);\n  bottom: 0;\n  width: var(--qu-whatsnew-gutter);\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  justify-content: center;\n  gap: 10px;\n  pointer-events: none;\n}\n.qu-whatsnew-nav-btn {\n  appearance: none;\n  pointer-events: auto;\n  width: 40px;\n  height: 40px;\n  padding: 0;\n  border: 0;\n  border-radius: var(--qu-r-pill);\n  display: grid;\n  place-items: center;\n  background: var(--qu-surface);\n  color: var(--qu-fg);\n  box-shadow: var(--qu-shadow-raised);\n  cursor: pointer;\n  transition: background var(--qu-dur-fast), opacity var(--qu-dur-fast);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-whatsnew-nav-btn:hover {\n  background: var(--qu-surface-2);\n}\n}\n.qu-whatsnew-nav-btn:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 2px;\n}\n.qu-whatsnew-nav-btn[aria-disabled=\"true\"] {\n  opacity: 0.4;\n  cursor: default;\n}\n.qu-whatsnew-nav-btn svg {\n  width: 18px;\n  height: 18px;\n}\n\n/* ---------------- InlineSelect ---------------- */\n.qu-inline-select {\n  appearance: none;\n  display: inline-flex;\n  align-items: baseline;\n  gap: 2px;\n  margin: 0 1px;\n  padding: 0 3px;\n  border: 0;\n  border-radius: var(--qu-r-sm);\n  background: transparent;\n  color: var(--qu-primary);\n  font: inherit;\n  line-height: inherit;\n  vertical-align: baseline;\n  cursor: pointer;\n  transition: background var(--qu-dur-fast);\n}\n.qu-inline-select-text {\n  text-underline-offset: 3px;\n  text-decoration-thickness: 1px;\n}\n\n.qu-inline-select[aria-expanded=\"true\"] {\n  background: color-mix(in srgb, var(--qu-primary) 10%, transparent);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-inline-select:hover {\n  background: color-mix(in srgb, var(--qu-primary) 10%, transparent);\n}\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-inline-select:hover .qu-inline-select-text {\n  text-decoration-line: underline;\n}\n}\n.qu-inline-select:focus-visible {\n  outline: 2px solid var(--qu-primary);\n  outline-offset: 1px;\n}\n.qu-inline-select[data-placeholder] {\n  color: var(--qu-subtle);\n}\n.qu-inline-select-chev {\n  width: 12px;\n  height: 12px;\n  align-self: center;\n  flex: none;\n  opacity: 0.8;\n  transition: transform var(--qu-dur) var(--qu-ease);\n}\n.qu-inline-select[aria-expanded=\"true\"] .qu-inline-select-chev {\n  transform: rotate(180deg);\n}\n.qu-inline-select:disabled {\n  opacity: 0.45;\n  cursor: default;\n}\n.qu-inline-select:disabled .qu-inline-select-text {\n  text-decoration: none;\n}\n\n/* ================================================================ 退场动画（配合 usePresence 的 data-state=\"closed\"） ================================================================ */\n\n@keyframes qu-fade-out {\n  to {\n    opacity: 0;\n  }\n}\n@keyframes qu-pop-out {\n  to {\n    opacity: 0;\n    transform: translateY(-4px) scale(0.98);\n  }\n}\n@keyframes qu-dialog-out {\n  to {\n    opacity: 0;\n    transform: translateY(6px) scale(0.98);\n  }\n}\n@keyframes qu-drawer-r-out {\n  to {\n    transform: translateX(100%);\n  }\n}\n@keyframes qu-drawer-l-out {\n  to {\n    transform: translateX(-100%);\n  }\n}\n@keyframes qu-drawer-b-out {\n  to {\n    transform: translateY(100%);\n  }\n}\n@keyframes qu-toast-out {\n  to {\n    opacity: 0;\n    transform: translateY(6px) scale(0.96);\n  }\n}\n.qu-pop[data-state=\"closed\"] {\n  animation: qu-pop-out 120ms ease-in forwards;\n  pointer-events: none;\n}\n.qu-tip[data-state=\"closed\"] {\n  animation: qu-fade-out 90ms ease-in forwards;\n}\n.qu-scrim[data-state=\"closed\"] {\n  animation: qu-fade-out 160ms ease-in forwards;\n  pointer-events: none;\n}\n.qu-scrim[data-state=\"closed\"] .qu-dialog {\n  animation: qu-dialog-out 160ms ease-in forwards;\n}\n.qu-drawer-scrim[data-state=\"closed\"] {\n  animation-duration: 220ms;\n}\n.qu-scrim[data-state=\"closed\"] .qu-drawer[data-side=\"right\"] {\n  animation: qu-drawer-r-out 220ms var(--qu-ease) forwards;\n}\n.qu-scrim[data-state=\"closed\"] .qu-drawer[data-side=\"left\"] {\n  animation: qu-drawer-l-out 220ms var(--qu-ease) forwards;\n}\n.qu-scrim[data-state=\"closed\"] .qu-drawer[data-side=\"bottom\"] {\n  animation: qu-drawer-b-out 220ms var(--qu-ease) forwards;\n}\n.qu-toast[data-state=\"closed\"] {\n  animation: qu-toast-out 160ms ease-in forwards;\n  pointer-events: none;\n}\n\n/* 给 Presence 用的几个现成效果 */\n@keyframes qu-scale-in {\n  from {\n    opacity: 0;\n    transform: scale(0.96);\n  }\n}\n@keyframes qu-scale-out {\n  to {\n    opacity: 0;\n    transform: scale(0.96);\n  }\n}\n@keyframes qu-slide-up-in {\n  from {\n    opacity: 0;\n    transform: translateY(8px);\n  }\n}\n@keyframes qu-slide-up-out {\n  to {\n    opacity: 0;\n    transform: translateY(8px);\n  }\n}\n.qu-anim-fade {\n  animation: qu-fade-in var(--qu-dur) ease-out both;\n}\n.qu-anim-fade[data-state=\"closed\"] {\n  animation: qu-fade-out var(--qu-dur-fast) ease-in both;\n}\n.qu-anim-scale {\n  animation: qu-scale-in var(--qu-dur-slow) var(--qu-ease-spring) both;\n}\n.qu-anim-scale[data-state=\"closed\"] {\n  animation: qu-scale-out var(--qu-dur-fast) ease-in both;\n}\n.qu-anim-slide-up {\n  animation: qu-slide-up-in var(--qu-dur-slow) var(--qu-ease-spring) both;\n}\n.qu-anim-slide-up[data-state=\"closed\"] {\n  animation: qu-slide-up-out var(--qu-dur-fast) ease-in both;\n}\n\n/* ================================================================ 减少动效 ================================================================\n * 跟随系统「减少动态效果」，除非 <html data-qu-motion=\"full\">；<html data-qu-motion=\"reduced\"> 时总是减少。\n * 动画变成瞬时完成（usePresence 读到的时长接近 0，会立刻卸载）。 */\n@media (prefers-reduced-motion: reduce) {\n  :root:not([data-qu-motion=\"full\"]) [class^=\"qu-\"],\n  :root:not([data-qu-motion=\"full\"]) [class*=\" qu-\"],\n  :root:not([data-qu-motion=\"full\"]) [class^=\"qu-\"]::before,\n  :root:not([data-qu-motion=\"full\"]) [class*=\" qu-\"]::before,\n  :root:not([data-qu-motion=\"full\"]) [class^=\"qu-\"]::after,\n  :root:not([data-qu-motion=\"full\"]) [class*=\" qu-\"]::after {\n    animation-duration: 1ms !important;\n    animation-delay: 0s !important;\n    animation-iteration-count: 1 !important;\n    transition-duration: 1ms !important;\n  }\n}\n[data-qu-motion=\"reduced\"] [class^=\"qu-\"],\n[data-qu-motion=\"reduced\"] [class*=\" qu-\"],\n[data-qu-motion=\"reduced\"] [class^=\"qu-\"]::before,\n[data-qu-motion=\"reduced\"] [class*=\" qu-\"]::before,\n[data-qu-motion=\"reduced\"] [class^=\"qu-\"]::after,\n[data-qu-motion=\"reduced\"] [class*=\" qu-\"]::after {\n  animation-duration: 1ms !important;\n  animation-delay: 0s !important;\n  animation-iteration-count: 1 !important;\n  transition-duration: 1ms !important;\n}\n/* 转圈表示「还在加载」，减少动效时也保留（不位移，只旋转） */\n@media (prefers-reduced-motion: reduce) {\n  :root:not([data-qu-motion=\"full\"]) .qu-spinner.qu-spinner {\n    animation-duration: 1.2s !important;\n    animation-iteration-count: infinite !important;\n  }\n}\n[data-qu-motion=\"reduced\"] .qu-spinner.qu-spinner {\n  animation-duration: 1.2s !important;\n  animation-iteration-count: infinite !important;\n}\n/* 不确定进度条同理：减少动效时改成整条慢慢明暗，不然会停在 40% 像是「完成了 40%」 */\n@keyframes qu-breathe {\n  50% {\n    opacity: 0.35;\n  }\n}\n@media (prefers-reduced-motion: reduce) {\n  :root:not([data-qu-motion=\"full\"]) .qu-progress[data-indeterminate] .qu-progress-bar.qu-progress-bar {\n    left: 0;\n    width: 100%;\n    background: var(--qu-primary);\n    animation: qu-breathe 1.6s ease-in-out infinite !important;\n  }\n}\n[data-qu-motion=\"reduced\"] .qu-progress[data-indeterminate] .qu-progress-bar.qu-progress-bar {\n  left: 0;\n  width: 100%;\n  background: var(--qu-primary);\n  animation: qu-breathe 1.6s ease-in-out infinite !important;\n}\n\n/* ------------------------------------------------------------ Feature 卖点 */\n.qu-feature {\n  --qu-feature-accent: var(--qu-primary);\n  display: flex;\n  gap: 12px;\n  align-items: flex-start;\n  min-width: 0;\n}\n.qu-feature[data-layout=\"stack\"] {\n  flex-direction: column;\n  gap: 10px;\n}\n.qu-feature-icon {\n  flex: none;\n  width: 32px;\n  height: 32px;\n  border-radius: var(--qu-r-lg);\n  display: grid;\n  place-items: center;\n  color: var(--qu-feature-accent);\n  background: color-mix(in srgb, var(--qu-feature-accent) 12%, transparent);\n}\n.qu-feature-icon svg {\n  width: 16px;\n  height: 16px;\n}\n.qu-feature-body {\n  min-width: 0;\n}\n.qu-feature-title {\n  font-size: var(--qu-fs-lg);\n  font-weight: var(--qu-fw-semibold);\n  color: var(--qu-fg);\n  line-height: var(--qu-lh-lg);\n  margin: 5px 0 2px;\n}\n.qu-feature[data-layout=\"stack\"] .qu-feature-title {\n  margin-top: 0;\n}\n.qu-feature-desc {\n  font-size: 14px;\n  line-height: 23px;\n  color: var(--qu-muted);\n}\n.qu-feature-grid {\n  display: grid;\n  gap: 16px 24px;\n  grid-template-columns: repeat(var(--qu-feature-cols, 3), minmax(0, 1fr));\n}\n.qu-feature-grid[data-cols=\"1\"] { --qu-feature-cols: 1; }\n.qu-feature-grid[data-cols=\"2\"] { --qu-feature-cols: 2; }\n.qu-feature-grid[data-cols=\"3\"] { --qu-feature-cols: 3; }\n.qu-feature-grid[data-cols=\"4\"] { --qu-feature-cols: 4; }\n@media (max-width: 900px) {\n  .qu-feature-grid[data-cols=\"3\"],\n  .qu-feature-grid[data-cols=\"4\"] { --qu-feature-cols: 2; }\n}\n@media (max-width: 600px) {\n  .qu-feature-grid { --qu-feature-cols: 1 !important; }\n}\n\n/* ============================================================ 对话外观\n * 对话页的几块外观：Qiao 自己的组件用这些类；别人画的元素（dsh 的输入框、气泡、过程行）\n * 用 ui.skin.css(名字, 选择器) 套同一份规则，不要在插件里抄。\n */\n\n/* 输入卡：一张带投影的圆角卡，聚焦时淡淡的主题色描边 + 一圈很淡的光（用户 12-03 收窄版）；tone=\"teal\" 是计划模式 */\n.qu-composer {\n  border: 1px solid var(--qu-border);\n  border-radius: var(--qu-r-2xl);\n  background: var(--qu-bg);\n  box-shadow: var(--qu-shadow-card);\n  transition: border-color var(--qu-dur), box-shadow var(--qu-dur);\n}\n.qu-composer:focus-within {\n  border-color: color-mix(in srgb, var(--qu-primary) 32%, var(--qu-border));\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--qu-primary) 7%, transparent), var(--qu-shadow-card);\n}\n.qu-composer[data-tone=\"teal\"] {\n  border-color: color-mix(in srgb, var(--qu-accent-teal) 40%, var(--qu-border));\n}\n.qu-composer[data-tone=\"teal\"]:focus-within {\n  box-shadow: 0 0 0 3px color-mix(in srgb, var(--qu-accent-teal) 8%, transparent), var(--qu-shadow-card);\n}\n/* 输入卡里文字区和工具行之间的细虚线 */\n.qu-composer-body {\n  border-bottom: 1px dashed var(--qu-border);\n}\n\n/* 可编辑文字区（contenteditable / textarea）：只管颜色，字号行高跟宿主 */\n.qu-editable {\n  color: var(--qu-fg);\n  caret-color: var(--qu-primary);\n}\n.qu-editable-placeholder {\n  color: var(--qu-subtle);\n}\n\n/* 消息气泡：用户消息，右侧浅灰底 */\n.qu-bubble {\n  background: var(--qu-fill);\n  color: var(--qu-fg);\n  border-radius: var(--qu-r-xl);\n  padding: 10px 14px;\n}\n\n/* 过程行：「读了 3 个文件」「已完成，用时 12 秒」这类一行灰字，可点开；tone=\"subtle\" 更淡（回合头） */\n.qu-activity-row {\n  color: var(--qu-muted);\n  font-size: var(--qu-fs-sm);\n  line-height: var(--qu-lh-sm);\n  transition: color var(--qu-dur-fast);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-activity-row:hover:not(:disabled) {\n  color: var(--qu-fg);\n}\n}\n.qu-activity-row[data-tone=\"subtle\"] {\n  color: var(--qu-subtle);\n}\n@media (hover: hover) and (pointer: fine) {\n  .qu-activity-row[data-tone=\"subtle\"]:hover:not(:disabled) {\n  color: var(--qu-muted);\n}\n}\n/* 过程行展开后的子项：挂在左侧一条细竖线下 */\n.qu-activity-guide {\n  margin-left: 7.5px;\n  padding-left: 14.5px;\n  border-left: 1px solid var(--qu-border);\n}\n\n/* 线条图标统一线宽（0.18.22，桌面 + 手机）：图标（qu-icon）的线按屏幕像素算，显示多大都一样粗，不随图标放大缩小变粗变细。\n   手机的令牌 --qum-icon-stroke（mobile/base.css）优先，桌面 --qu-icon-stroke，都没有就是 1.5px；要粗一点细一点在容器上改变量。\n   vector-effect 不继承，要写在里面的线上。插件里别再对图标写 stroke-width（会被当成屏幕像素），改变量 */\n.qu-icon {\n  stroke-width: var(--qum-icon-stroke, var(--qu-icon-stroke, 1.5px));\n}\n.qu-icon > * {\n  vector-effect: non-scaling-stroke;\n}\n\n/* 生成的文件：scripts/icons-css.mjs 从 src/qiao-ui.js 的 Icons 生成，别手改。 */\n/* 普通网页用：<i class=\"qu-i\" data-icon=\"close\"></i>。颜色跟文字，大小 1em。 */\n.qu-i {\n  display: inline-block;\n  flex: none;\n  width: 1em;\n  height: 1em;\n  vertical-align: -0.125em;\n  background-color: currentColor;\n  /* 拆成逐项写：简写 mask 带 var() 时 WebKit（Qiao 的 Mac 版）会整条作废，只剩一个方块（12-11 实测） */\n  -webkit-mask-image: var(--qu-i);\n  mask-image: var(--qu-i);\n  -webkit-mask-size: contain;\n  mask-size: contain;\n  -webkit-mask-position: center;\n  mask-position: center;\n  -webkit-mask-repeat: no-repeat;\n  mask-repeat: no-repeat;\n}\n.qu-i[data-icon=\"check\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M20%206L9%2017l-5-5%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"minus\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5%2012h14%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"close\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M18%206L6%2018M6%206l12%2012%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"chevron-down\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22m6%209l6%206l6-6%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"chevron-right\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22m9%2018l6-6l-6-6%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"chevron-left\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22m15%2018l-6-6l6-6%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"chevron-up\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22m18%2015l-6-6l-6%206%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"arrow-up\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22m5%2012l7-7l7%207m-7%207V5%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"arrow-down\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M12%205v14m7-7l-7%207l-7-7%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"arrow-right\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5%2012h14m-7-7l7%207l-7%207%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"plus\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5%2012h14m-7-7v14%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"menu\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M4%205h16M4%2012h16M4%2019h16%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"list-checks\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M13%205h8m-8%207h8m-8%207h8M3%2017l2%202l4-4M3%207l2%202l4-4%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"text\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M15%2018H3M17%206H3m18%206H3%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"grip\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%229%22%20cy%3D%2212%22%20r%3D%221%22%2F%3E%3Ccircle%20cx%3D%229%22%20cy%3D%225%22%20r%3D%221%22%2F%3E%3Ccircle%20cx%3D%229%22%20cy%3D%2219%22%20r%3D%221%22%2F%3E%3Ccircle%20cx%3D%2215%22%20cy%3D%2212%22%20r%3D%221%22%2F%3E%3Ccircle%20cx%3D%2215%22%20cy%3D%225%22%20r%3D%221%22%2F%3E%3Ccircle%20cx%3D%2215%22%20cy%3D%2219%22%20r%3D%221%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"search\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22m21%2021l-4.34-4.34%22%2F%3E%3Ccircle%20cx%3D%2211%22%20cy%3D%2211%22%20r%3D%228%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"info\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%2212%22%20cy%3D%2212%22%20r%3D%2210%22%2F%3E%3Cpath%20d%3D%22M12%2016v-4m0-4h.01%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"warn\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22m21.73%2018l-8-14a2%202%200%200%200-3.48%200l-8%2014A2%202%200%200%200%204%2021h16a2%202%200%200%200%201.73-3M12%209v4m0%204h.01%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"ok\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%2212%22%20cy%3D%2212%22%20r%3D%2210%22%2F%3E%3Cpath%20d%3D%22m16%209l-5.5%205.5L8%2012%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"error\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%2212%22%20cy%3D%2212%22%20r%3D%2210%22%2F%3E%3Cpath%20d%3D%22m15%209l-6%206m0-6l6%206%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"more\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%2212%22%20cy%3D%2212%22%20r%3D%221%22%2F%3E%3Ccircle%20cx%3D%2219%22%20cy%3D%2212%22%20r%3D%221%22%2F%3E%3Ccircle%20cx%3D%225%22%20cy%3D%2212%22%20r%3D%221%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"settings\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M9.671%204.136a2.34%202.34%200%200%201%204.659%200a2.34%202.34%200%200%200%203.319%201.915a2.34%202.34%200%200%201%202.33%204.033a2.34%202.34%200%200%200%200%203.831a2.34%202.34%200%200%201-2.33%204.033a2.34%202.34%200%200%200-3.319%201.915a2.34%202.34%200%200%201-4.659%200a2.34%202.34%200%200%200-3.32-1.915a2.34%202.34%200%200%201-2.33-4.033a2.34%202.34%200%200%200%200-3.831A2.34%202.34%200%200%201%206.35%206.051a2.34%202.34%200%200%200%203.319-1.915%22%2F%3E%3Ccircle%20cx%3D%2212%22%20cy%3D%2212%22%20r%3D%223%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"trash\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M10%2011v6m4-6v6m5-11v14a2%202%200%200%201-2%202H7a2%202%200%200%201-2-2V6M3%206h18M8%206V4a2%202%200%200%201%202-2h4a2%202%200%200%201%202%202v2%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"edit\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M21.174%206.812a1%201%200%200%200-3.986-3.987L3.842%2016.174a2%202%200%200%200-.5.83l-1.321%204.352a.5.5%200%200%200%20.623.622l4.353-1.32a2%202%200%200%200%20.83-.497zM15%205l4%204%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"copy\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20width%3D%2214%22%20height%3D%2214%22%20x%3D%228%22%20y%3D%228%22%20rx%3D%222%22%20ry%3D%222%22%2F%3E%3Cpath%20d%3D%22M4%2016c-1.1%200-2-.9-2-2V4c0-1.1.9-2%202-2h10c1.1%200%202%20.9%202%202%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"external\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M15%203h6v6m-11%205L21%203m-3%2010v6a2%202%200%200%201-2%202H5a2%202%200%200%201-2-2V8a2%202%200%200%201%202-2h6%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"folder\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M20%2020a2%202%200%200%200%202-2V8a2%202%200%200%200-2-2h-7.9a2%202%200%200%201-1.69-.9L9.6%203.9A2%202%200%200%200%207.93%203H4a2%202%200%200%200-2%202v13a2%202%200%200%200%202%202Z%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"file\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M6%2022a2%202%200%200%201-2-2V4a2%202%200%200%201%202-2h8a2.4%202.4%200%200%201%201.704.706l3.588%203.588A2.4%202.4%200%200%201%2020%208v12a2%202%200%200%201-2%202z%22%2F%3E%3Cpath%20d%3D%22M14%202v5a1%201%200%200%200%201%201h5%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"user\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M19%2021v-2a4%204%200%200%200-4-4H9a4%204%200%200%200-4%204v2%22%2F%3E%3Ccircle%20cx%3D%2212%22%20cy%3D%227%22%20r%3D%224%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"bell\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M10.268%2021a2%202%200%200%200%203.464%200m-10.47-5.674A1%201%200%200%200%204%2017h16a1%201%200%200%200%20.74-1.673C19.41%2013.956%2018%2012.499%2018%208A6%206%200%200%200%206%208c0%204.499-1.411%205.956-2.738%207.326%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"sparkle\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M11.017%202.814a1%201%200%200%201%201.966%200l1.051%205.558a2%202%200%200%200%201.594%201.594l5.558%201.051a1%201%200%200%201%200%201.966l-5.558%201.051a2%202%200%200%200-1.594%201.594l-1.051%205.558a1%201%200%200%201-1.966%200l-1.051-5.558a2%202%200%200%200-1.594-1.594l-5.558-1.051a1%201%200%200%201%200-1.966l5.558-1.051a2%202%200%200%200%201.594-1.594z%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"refresh\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M21%2012a9%209%200%201%201-9-9c2.52%200%204.93%201%206.74%202.74L21%208%22%2F%3E%3Cpath%20d%3D%22M21%203v5h-5%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"download\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M12%2015V3m9%2012v4a2%202%200%200%201-2%202H5a2%202%200%200%201-2-2v-4%22%2F%3E%3Cpath%20d%3D%22m7%2010l5%205l5-5%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"upload\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M12%203v12m5-7l-5-5l-5%205m14%207v4a2%202%200%200%201-2%202H5a2%202%200%200%201-2-2v-4%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"link\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22m11%206l1.5-1.5a5%205%200%200%201%208.415%203.51A5%205%200%200%201%2019.5%2011.5L18%2013m-5%205l-1.5%201.5a5%205%200%200%201-8.415-3.51A5%205%200%200%201%204.5%2012.5L6%2011m3%204l6-6%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"lock\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Crect%20width%3D%2218%22%20height%3D%2211%22%20x%3D%223%22%20y%3D%2211%22%20rx%3D%222%22%20ry%3D%222%22%2F%3E%3Cpath%20d%3D%22M7%2011V7a5%205%200%200%201%2010%200v4%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"globe\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%2212%22%20cy%3D%2212%22%20r%3D%2210%22%2F%3E%3Cpath%20d%3D%22M12%202a14.5%2014.5%200%200%200%200%2020a14.5%2014.5%200%200%200%200-20M2%2012h20%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"moon\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M20.985%2012.486a9%209%200%201%201-9.473-9.472c.405-.022.617.46.402.803a6%206%200%200%200%208.268%208.268c.344-.215.825-.004.803.401%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"sun\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Ccircle%20cx%3D%2212%22%20cy%3D%2212%22%20r%3D%224%22%2F%3E%3Cpath%20d%3D%22M12%202v2m0%2016v2M4.93%204.93l1.41%201.41m11.32%2011.32l1.41%201.41M2%2012h2m16%200h2M6.34%2017.66l-1.41%201.41M19.07%204.93l-1.41%201.41%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"plugin\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2228%22%20height%3D%2228%22%20viewBox%3D%22-2%20-2%2028%2028%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.625%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M15.39%204.39a1%201%200%200%200%201.68-.474%202.5%202.5%200%201%201%203.014%203.015%201%201%200%200%200-.474%201.68l1.683%201.682a2.414%202.414%200%200%201%200%203.414L19.61%2015.39a1%201%200%200%201-1.68-.474%202.5%202.5%200%201%200-3.014%203.015%201%201%200%200%201%20.474%201.68l-1.683%201.682a2.414%202.414%200%200%201-3.414%200L8.61%2019.61a1%201%200%200%200-1.68.474%202.5%202.5%200%201%201-3.014-3.015%201%201%200%200%200%20.474-1.68l-1.683-1.682a2.414%202.414%200%200%201%200-3.414L4.39%208.61a1%201%200%200%201%201.68.474%202.5%202.5%200%201%200%203.014-3.015%201%201%200%200%201-.474-1.68l1.683-1.682a2.414%202.414%200%200%201%203.414%200z%22%2F%3E%3C%2Fsvg%3E\"); }\n.qu-i[data-icon=\"play\"] { --qu-i: url(\"data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2224%22%20height%3D%2224%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23000%22%20stroke-width%3D%222.25%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22M5%205a2%202%200%200%201%203.008-1.728l11.997%206.998a2%202%200%200%201%20.003%203.458l-12%207A2%202%200%200%201%205%2019z%22%2F%3E%3C%2Fsvg%3E\"); }\n";
		if (typeof document !== "undefined" && !document.querySelector('style[data-plugin-css="dsh-qiao-ui/ui"]')) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-ui";
			tag.dataset.pluginCss = "dsh-qiao-ui/ui";
			tag.textContent = CSS;
			// 插到第一个用组件库的 Qiao 插件样式前面：插件里覆盖 .qu-* 的规则和组件库同权重时，靠后的插件样式赢。
			// 刚启动时组件库先加载，前面本来就没有插件样式，等于追加；dsh 热重载本插件时会摘掉旧 <style> 再跑这里，
			// 原来一律追加到 <head> 末尾，排到插件后面，插件的同权重覆盖就失效（12-03 输入框下上下文细条变成整宽压住统计项）。
			const users = document.head.querySelector('style[data-plugin^="dsh-qiao-"]:not([data-plugin="dsh-qiao-ui"])');
			document.head.insertBefore(tag, users);
		}
		const ui = scope.createQiaoUI(react, reactDom);
		// 不导出 default：dsh 的插件加载器会优先取 default，那样就找不到 apply
		Object.assign(exports, ui, { CSS, skin: scope.createSkin(CSS) });
		// 作为 dsh 插件挂载时：注册组件库自带文案，并跟随宿主语言（用它的插件不用再接）
		exports.inject = ["locale"];
		exports.apply = function apply(ctx) {
			ctx.effect(() => ctx.locale.register(ui.LOCALE_NS, ui.DICTS), "dsh-qiao-ui: dictionaries");
			ui.setTranslator(ctx.locale.bind(ui.LOCALE_NS));
			const stopTheme = followHostTheme();
			return () => {
				ui.setTranslator(null);
				stopTheme();
			};
		};
		/**
		 * 跟随宿主的明暗：dsh 深色时在 <body> 上挂 data-ds-dark-theme（明暗设置、跟随系统都由 dsh 算好）。
		 * 主题色没设过就用默认巧克力；外观设置里选的主题色用 setPalette 写到 <html>。
		 */
		function followHostTheme() {
			if (typeof document === "undefined" || typeof MutationObserver !== "function") return () => {};
			const root = document.documentElement;
			if (!root.hasAttribute("data-qu-palette")) root.setAttribute("data-qu-palette", ui.DEFAULT_PALETTE);
			const sync = () => {
				const mode = document.body && document.body.hasAttribute("data-ds-dark-theme") ? "dark" : "light";
				if (root.getAttribute("data-qu-mode") !== mode) root.setAttribute("data-qu-mode", mode);
			};
			sync();
			const mo = new MutationObserver(sync);
			if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
			return () => mo.disconnect();
		}
		/** 换主题色（外观设置用）：只写 <html> 的 data-qu-palette，明暗仍跟随宿主。 */
		exports.setPalette = function setPalette(palette) {
			if (typeof document === "undefined") return;
			const ok = ui.PALETTES.some((p) => p.value === palette);
			document.documentElement.setAttribute("data-qu-palette", ok ? palette : ui.DEFAULT_PALETTE);
		};
		return module.exports;
	}
});
