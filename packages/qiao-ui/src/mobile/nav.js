/*
 * qiao-ui 移动端：导航。
 *
 *   Page        页面骨架：导航栏 + 可滚动内容 + 底部操作栏 / 标签栏，处理安全区；大标题随滚动收起
 *   NavBar      导航栏：根页面左对齐大标题、推入页居中标题 + 返回；NavBar.Button 是右侧图标按钮
 *   TabBar      底部标签栏（贴底实色），键盘弹起时隐藏
 *   Tabs        顶部下划线标签页：滑动下划线、多了横向滚动、可吸顶、可左右滑内容
 *   Segmented   分段控件
 *   Stack       页面栈：push / pop / replace / reset，推入 / 返回动画，左边缘右滑返回，接 qiao:back
 *   useStack    在 Stack 里的页面拿到导航（push、pop…）
 *   Steps       步骤条
 *   IndexBar    字母索引（IndexBar.Anchor 是分段）
 *   SideBar     左侧分类 + 右侧内容
 *   BackTop     回到顶部 / 跳到最新（圆角方形；align="center" 居中）
 *   JumpToLatest  聊天「跳到最新」：圆角方形、居中的 BackTop mode="bottom"
 */
(function () {
	"use strict";

	qiaoMobileModule("nav", (env) => {
		const { React, ReactDOM, h, I, ui } = env;
		const { useState, useEffect, useLayoutEffect, useRef, useCallback, useContext, createContext, useMemo, Children } = React;
		const cx = I.cx;
		const flag = I.flag;

		ui.addDicts({
			zh: {
				"m.nav.back": "返回",
				"m.nav.backTop": "回到顶部",
				"m.nav.latest": "跳到最新",
				"m.nav.latestNew": "有新消息，跳到最新",
				"m.nav.unread": "{n} 条新消息",
				"m.nav.badge": "{n} 条未读",
				"m.nav.dot": "有新内容",
				"m.nav.index": "索引",
				"m.nav.stepDone": "已完成",
				"m.nav.stepCurrent": "进行中",
				"m.nav.stepError": "出错"
			},
			en: {
				"m.nav.back": "Back",
				"m.nav.backTop": "Back to top",
				"m.nav.latest": "Jump to latest",
				"m.nav.latestNew": "New messages, jump to latest",
				"m.nav.unread": "{n} new",
				"m.nav.badge": "{n} unread",
				"m.nav.dot": "New",
				"m.nav.index": "Index",
				"m.nav.stepDone": "Done",
				"m.nav.stepCurrent": "In progress",
				"m.nav.stepError": "Error"
			}
		});

		/* ------------------------------------------------------------ 小工具 */

		/** 图标一律用组件库的 ui.Icons（桌面、移动同一份）。 */
		const Icons = ui.Icons;

		function reducedMotion() {
			if (typeof document === "undefined") return false;
			const m = document.documentElement.getAttribute("data-qu-motion");
			if (m === "reduced") return true;
			if (m === "full") return false;
			return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
		}

		/** 角标：数字（超过 99 显示 99+）或红点。 */
		function badgeEl(badge, dot, t) {
			if (badge != null && badge !== false && badge !== 0) {
				const text = typeof badge === "number" && badge > 99 ? "99+" : String(badge);
				return h("span", { className: "qum-nav-badge", "aria-label": typeof badge === "number" ? t("m.nav.badge", { n: badge }) : undefined }, text);
			}
			if (dot) return h("span", { className: "qum-nav-badge", "data-dot": "", role: "img", "aria-label": t("m.nav.dot") });
			return null;
		}

		/** ref 对象 / 元素 / 返回元素的函数 → 元素。 */
		function resolveEl(target) {
			if (!target) return null;
			if (typeof target === "function") return target();
			if (target.current !== undefined) return target.current;
			return target;
		}

		/** 滚动位置，减去顶上藏着的那段（PullRefresh 的刷新区，data-scroll-origin）。 */
		function scrollOrigin(el) {
			return +(el && el.getAttribute && el.getAttribute("data-scroll-origin")) || 0;
		}
		function scrollPos(el) {
			return el.scrollTop - scrollOrigin(el);
		}

		const PageContext = createContext(null);
		const StackContext = createContext(null);

		/* ------------------------------------------------------------ Page */

		/** 大标题只给根页面：带 back / left 时按普通居中标题处理。 */
		function isLarge(p) {
			return !!(p && p.large && !p.back && !p.left);
		}

		/**
		 * 页面骨架。nav 放 NavBar；large 的 NavBar 放进滚动区，滚过大标题后收成居中小标题。
		 * bottom：贴底的主操作栏；tabbar：底部标签栏；float：浮在内容上的东西（BackTop）。
		 * scroll=false 时内容区不滚、撑满（里面放自己会滚的 IndexBar / SideBar / PullRefresh）。
		 * 内容里自己滚的组件用 usePageScroller(ref) 登记，大标题收起、顶栏渐变、BackTop 就跟着它。
		 */
		function Page(props) {
			const { nav, bottom, tabbar, float, children, scroll = true, className, style, bodyRef, bodyClassName, onScroll } = props;
			const bodyEl = useRef(null);
			const [own, setOwn] = useState(null);
			const [external, setExternal] = useState(null);
			const [st, setSt] = useState({ scrolled: false, collapsed: false });
			const large = !!nav && isLarge(nav.props);
			const floatNav = !!nav && nav.props.variant === "float";
			// inline：大标题在 Page 自己的滚动区里（吸顶小标题栏 + 跟着滚的大标题行）；head：在顶部，按登记的滚动元素收起
			const ext = scroll ? null : external;
			const largeMode = !large ? null : scroll ? "inline" : "head";
			const scroller = ext || (scroll ? own : null);
			const setBody = useCallback(
				(el) => {
					bodyEl.current = el;
					setOwn(el);
					I.setRef(bodyRef, el);
				},
				[bodyRef]
			);
			// 登记的滚动元素：只收这个 Page 里面的（context 会穿过 portal，Sheet 里的列表不算），Page 自己滚时不收；
			// 可以有多个，用最后登记、还挂着的那个
			const rootEl = useRef(null);
			const scrollOwn = useRef(scroll);
			scrollOwn.current = scroll;
			const regs = useRef([]);
			const sync = useCallback(() => {
				const root = rootEl.current;
				const ok = scrollOwn.current === false && root ? regs.current.filter((x) => x.isConnected && root.contains(x)) : [];
				setExternal(ok.length ? ok[ok.length - 1] : null);
			}, []);
			const register = useCallback(
				(el) => {
					regs.current = regs.current.filter((x) => x !== el).concat(el);
					sync();
					return () => {
						regs.current = regs.current.filter((x) => x !== el);
						sync();
					};
				},
				[sync]
			);
			// 子组件的登记早于 Page 自己的 ref：Page 提交后再核一遍
			useLayoutEffect(sync);
			useEffect(() => {
				const el = scroller;
				if (!el) {
					setSt((p) => (p.scrolled || p.collapsed ? { scrolled: false, collapsed: false } : p));
					return undefined;
				}
				const check = () => {
					const top = scrollPos(el);
					setSt((p) => {
						let collapsed = false;
						if (largeMode === "inline") {
							const row = el.querySelector(".qum-navbar-large");
							collapsed = top > (row ? row.offsetHeight - 10 : 42);
						} else if (largeMode === "head") {
							// 收起时顶部变矮、滚动区变高：留一段回差，不来回跳
							collapsed = p.collapsed ? top > 2 : top > 24;
						}
						const scrolled = top > 1;
						return p.scrolled === scrolled && p.collapsed === collapsed ? p : { scrolled, collapsed };
					});
				};
				check();
				el.addEventListener("scroll", check, { passive: true });
				return () => el.removeEventListener("scroll", check);
			}, [scroller, largeMode]);
			const scrollRef = useRef(null);
			scrollRef.current = scroller;
			const ctx = useMemo(() => ({ scrolled: st.scrolled, collapsed: st.collapsed, scroller, scrollRef, register, largeMode }), [st, scroller, register, largeMode]);
			return h(
				PageContext.Provider,
				{ value: ctx },
				h(
					"div",
					{ ref: rootEl, className: cx("qum-page", className), style, "data-large": flag(largeMode === "inline"), "data-float-nav": flag(floatNav) },
					nav && largeMode !== "inline" ? nav : null,
					h(
						"div",
						{ className: "qum-page-main", "data-end": flag(!bottom && !tabbar) },
						h(
							"div",
							{
								ref: setBody,
								className: cx("qum-page-body", bodyClassName),
								"data-scroll": flag(scroll),
								"data-top": flag(!nav),
								"data-end": flag(!bottom && !tabbar),
								onScroll: scroll ? onScroll : undefined
							},
							largeMode === "inline" ? nav : null,
							children
						),
						float || null
					),
					bottom ? h("div", { className: "qum-page-bottom", "data-end": flag(!tabbar) }, bottom) : null,
					tabbar || null
				)
			);
		}

		/**
		 * 在 Page 里登记自己的滚动元素（PullRefresh、VirtualList 这类自己滚的）：大标题收起、导航栏渐变、
		 * BackTop 默认目标都改跟它。每次渲染都调；不在 Page 里什么也不做。
		 */
		function usePageScroller(ref) {
			const page = useContext(PageContext);
			const reg = page ? page.register : null;
			const cur = useRef({ el: null, reg: null, off: null });
			useLayoutEffect(() => {
				const el = (ref && ref.current) || null;
				if (el === cur.current.el && reg === cur.current.reg) return;
				if (cur.current.off) cur.current.off();
				cur.current = { el, reg, off: el && reg ? reg(el) : null };
			});
			useLayoutEffect(
				() => () => {
					if (cur.current.off) cur.current.off();
					cur.current = { el: null, reg: null, off: null };
				},
				[]
			);
		}

		/* ------------------------------------------------------------ NavBar */

		/**
		 * 导航栏按钮。只给 icon 是 44×44 的图标钮（label 必填，读屏和 title 用）；
		 * 给了 text（或 children）是文字钮：文字显示出来，前面可放 icon 或 avatar，chevron 加尾部小箭头（"down" | "right"），
		 * tone："primary"（文字钮缺省，主色字）| "neutral"（正文色）| "warn"（提醒色）| "danger"；fill：填一块浅灰底（任务胶囊）。
		 * visible：给了就带进出场（false 时缩小淡出后卸掉，true 时弹出来）；不给就一直在、没有动画。
		 * variant="secondary"：和输入框的「＋」一样的按钮（桌面库 secondary：实色底、立体阴影、按下凹），36 高、圆角 12，图标钮 36 × 36。
		 */
		const NavButton = React.forwardRef(function NavButton(props, outerRef) {
			const { icon, label, text, children, avatar, chevron, tone, fill, variant, onClick, badge, dot, disabled, visible, className, style } = props;
			// variant="secondary"：同输入框的「＋」——桌面库 .qu-btn secondary 那套（--qu-surface 底、--qu-shadow-raised、按下 --qu-fill），36、圆角 12
			const desk = variant === "secondary";
			const t = env.useT();
			const ref = useRef(null);
			// ref 交给调用方（Popover 的 anchorRef 等），自己也留一份给进出场动画
			const setRef = useCallback(
				(el) => {
					ref.current = el;
					I.setRef(outerRef, el);
				},
				[outerRef]
			);
			const anim = visible !== undefined;
			const pres = env.usePresence(visible !== false, ref);
			if (!pres.mounted) return null;
			const shown = text !== undefined ? text : children;
			const hasText = shown != null && shown !== false && shown !== "";
			const closing = anim && pres.state === "closed";
			return h(
				"button",
				{
					ref: setRef,
					type: "button",
					className: cx("qum-navbar-btn", desk && "qu-btn", className),
					style,
					"data-variant": desk ? "secondary" : undefined,
					"data-icon-only": desk && !hasText ? "" : undefined,
					"data-lead": flag(hasText && Boolean(avatar || icon)),
					"aria-label": hasText ? label || undefined : label,
					title: hasText ? undefined : label,
					disabled: disabled || closing || undefined,
					onClick,
					"data-text": flag(hasText),
					"data-tone": tone || undefined,
					"data-fill": flag(fill),
					"data-anim": flag(anim),
					"data-state": anim ? pres.state : undefined
				},
				avatar ? h("span", { className: "qum-navbar-btn-avatar" }, avatar) : icon || null,
				hasText ? h("span", { className: "qum-navbar-btn-text" }, shown) : null,
				chevron ? h(chevron === "right" ? Icons.ChevronRight : Icons.ChevronDown, { width: 16, height: 16, strokeWidth: 1.8, className: "qum-navbar-btn-chev" }) : null,
				badgeEl(badge, dot, t)
			);
		});

		/** 标题：给了 titleIcon（头像）或 onTitleClick 时是一颗按钮（图标 + 文字），否则原样。 */
		function titleNode(title, titleIcon, onTitleClick, cls) {
			if (!titleIcon && !onTitleClick) return h("div", { className: cls }, title);
			return h(
				onTitleClick ? "button" : "div",
				{ type: onTitleClick ? "button" : undefined, className: cx(cls, "qum-navbar-titlebtn"), onClick: onTitleClick },
				titleIcon ? h("span", { className: "qum-navbar-titleicon" }, titleIcon) : null,
				h("span", { className: "qum-navbar-titletext" }, title)
			);
		}

		/**
		 * 聊天页头（variant="float"）：没有整条标题栏，左右是浮着的圆角方钮（返回、right 里的 NavBar.Button），
		 * 正中是头像（avatar）+ 名字胶囊（title）；给了 status 时胶囊里换成状态点 + 一句（statusTone：ok | busy | wait | offline | danger，busy 的点会呼吸）。
		 * onTitleClick：点头像 / 胶囊。内容从它后面滚过：放在 Page 的 nav 里时 Page 会给滚动区留出 --qum-nav-float-h。
		 */
		function FloatBar(props) {
			const { title, avatar, status, statusTone, onTitleClick, left, backBtn, rights, className, style } = props;
			const name = typeof title === "string" ? title : undefined;
			const center =
				avatar || title != null
					? h(
							onTitleClick ? "button" : "div",
							{
								type: onTitleClick ? "button" : undefined,
								className: "qum-navbar-float-center",
								onClick: onTitleClick,
								"aria-label": onTitleClick && name ? (status && typeof status === "string" ? name + " · " + status : name) : undefined
							},
							avatar ? h("span", { className: "qum-navbar-float-avatar" }, avatar) : null,
							title != null || status
								? h(
										"span",
										{ className: "qum-navbar-float-chip" },
										status
											? h("span", { key: "s", className: "qum-navbar-float-status", "data-tone": statusTone || undefined }, h("i", { "aria-hidden": true }), status)
											: h("b", { key: "n" }, title)
								  )
								: null
					  )
					: null;
			return h(
				"div",
				{ className: cx("qum-navbar-float", className), style },
				h("div", { className: "qum-navbar-float-fade", "aria-hidden": true }),
				h("div", { className: "qum-navbar-float-side", "data-side": "left" }, left || backBtn),
				center,
				h.apply(null, ["div", { className: "qum-navbar-float-side", "data-side": "right" }].concat(rights))
			);
		}

		/**
		 * 导航栏。large：根页面左对齐大标题（在 Page 里滚过后收成居中小标题），只给根页面用——带 back / left 时按居中标题处理；
		 * back：true 或返回文字；left 替换返回按钮；right 最多两个 NavBar.Button（传数组，大标题好留位置）。
		 * border：栏下面那条渐变（没有底色和细线，内容淡进栏里）——true 一直有 | false 没有 | "auto"（默认）在 Page 里滚开后出现。
		 * titleIcon：标题前的头像 / 图标；onTitleClick：标题可点（变成按钮）。
		 * variant="float"：聊天页头（见 FloatBar），另读 avatar、status、statusTone。
		 */
		function NavBar(props) {
			const { title, subtitle, back, onBack, left, right, border = "auto", transparent, titleIcon, onTitleClick, variant, className, style } = props;
			const large = isLarge(props);
			const t = env.useT();
			const page = useContext(PageContext);
			const stack = useContext(StackContext);
			const mode = large && page ? page.largeMode : null;
			const collapsed = large ? !!(page && page.collapsed) : true;
			const line = border === true || (border === "auto" && !!page && (large ? page.collapsed : page.scrolled));
			const goBack = () => {
				if (onBack) onBack();
				else if (stack && stack.depth > 1) stack.pop();
				else env.handleBack();
			};
			// 返回：立体圆钮（同顶栏右边的白底钮，用户 12-04「所有返回按钮都换成立体图标按钮」）；back 给字符串时只当读屏名字
			// 分栏右栏的第一页：左栏一直在，没有「返回」
			const showBack = back && !(stack && stack.splitFirst);
			const backBtn = showBack
				? h(NavButton, { variant: "secondary", className: "qum-navbar-back", icon: h(Icons.ChevronLeft, { width: 20, height: 20, strokeWidth: 1.8 }), label: typeof back === "string" ? back : t("m.nav.back"), onClick: goBack })
				: null;
			const rights = right == null || right === false ? [] : [].concat(right).filter(Boolean);
			if (variant === "float") {
				const fab = (back || onBack) && !(stack && stack.splitFirst) ? h(NavButton, { variant: "secondary", className: "qum-navbar-back", icon: h(Icons.ChevronLeft, { width: 20, height: 20, strokeWidth: 1.8 }), label: typeof back === "string" ? back : t("m.nav.back"), onClick: goBack }) : null;
				return h(FloatBar, Object.assign({}, props, { backBtn: fab, rights }));
			}
			const bar = h(
				"div",
				{ className: "qum-navbar-bar" },
				h("div", { className: "qum-navbar-side", "data-side": "left" }, left || backBtn),
				h(
					"div",
					{ className: "qum-navbar-title", "aria-hidden": large && !collapsed ? true : undefined },
					titleNode(title, titleIcon, onTitleClick, "qum-navbar-text"),
					subtitle && !large ? h("div", { className: "qum-navbar-sub" }, subtitle) : null
				),
				h.apply(null, ["div", { className: "qum-navbar-side", "data-side": "right" }].concat(rights)) // 展开：传进来的按钮不用带 key
			);
			const attrs = {
				className: cx("qum-navbar", className),
				style,
				"data-large": flag(large),
				"data-in-scroll": flag(mode === "inline"),
				"data-head": flag(large && mode !== "inline"),
				"data-collapsed": flag(large && collapsed),
				"data-line": flag(line),
				"data-transparent": flag(transparent)
			};
			if (!large) return h("div", attrs, bar);
			return h(
				"div",
				attrs,
				bar,
				h(
					"div",
					{ className: "qum-navbar-large", style: { "--qum-nav-right": rights.length } },
					h("h1", { className: "qum-navbar-large-title" }, titleIcon || onTitleClick ? titleNode(title, titleIcon, onTitleClick, "qum-navbar-large-btn") : title),
					subtitle ? h("div", { className: "qum-navbar-large-sub" }, subtitle) : null
				)
			);
		}
		NavBar.Button = NavButton;

		/* ------------------------------------------------------------ TabBar */

		function TabBarItem() {
			return null;
		}
		/**
		 * 底部标签栏。items: [{ value, label, icon, activeIcon, badge, dot }] 或 TabBar.Item 子元素。
		 * variant："bar"（缺省，贴底一整条，顶上细线）| "float"（离屏幕边一段的胶囊，选中项图标后面一块圆角底）
		 *        | "plain"（没有底色、细线、外框：一排图标直接放在页面底色上，选中的是实心深色图标）
		 *        | "segmented"（分段器：离左右 16 的一条灰底槽，选中项下面一块白滑块，换项时滑过去；图标 20 + 字 11，缺省写字）。
		 * labels：图标下面写字，"bar" 缺省 true、"float" / "plain" 缺省 false；不写字时名字放在 aria-label / title 上。
		 * note：标签栏底下一行居中灰色小字（比如「AI 生成，可能有误」），在底部安全区上面；给了时外面多包一层 .qum-tabbar-wrap
		 *       （className / style 仍在标签栏本身上），键盘弹起时一起藏。
		 */
		function TabBar(props) {
			const { items, children, value, defaultValue, onChange, onReselect, hideOnKeyboard = true, variant = "bar", note, className, style } = props;
			const float = variant === "float";
			const plain = variant === "plain";
			const seg = variant === "segmented";
			const rail = variant === "rail";
			const labels = props.labels != null ? props.labels !== false : !float && !plain && variant !== "rail";
			// segmented 缺省写字（上面那行对它是 true）
			const t = env.useT();
			const list = items || Children.toArray(children).filter((c) => c && c.props).map((c) => c.props);
			const [cur, setCur] = I.useControllable(value, defaultValue !== undefined ? defaultValue : list[0] && list[0].value, onChange);
			const kb = env.useKeyboard();
			// 竖排（rail）在左边，键盘弹起时不用藏
			const hidden = hideOnKeyboard && kb.open && variant !== "rail";
			// 分段器式（segmented）：一条底槽里一块滑块垫在选中项下面，换项时只动 transform（各段等宽，宽度不变）
			const trackRef = useRef(null);
			const itemRefs = useRef([]);
			const index = list.findIndex((it) => it.value === cur);
			// float 也用同一块滑块（用户 12-04「切换 tab 背景没有滑块动画」），选中底铺满一格、四周留 6
			const slide = seg || float;
			const [thumb, animate] = I.useSlider(slide ? index : -1, trackRef, itemRefs, [list.length, slide]);
			const tabs = list.map((it, i) => {
					const on = it.value === cur;
					return h(
						"button",
						{
							key: String(it.value),
							ref: slide ? (el) => (itemRefs.current[i] = el) : undefined,
							type: "button",
							role: "tab",
							"aria-selected": on,
							className: "qum-tabbar-item",
							"aria-label": labels ? undefined : typeof it.label === "string" ? it.label : undefined,
							title: labels ? undefined : typeof it.label === "string" ? it.label : undefined,
							disabled: it.disabled,
							onClick: () => {
								if (on) {
									if (onReselect) onReselect(it.value);
									return;
								}
								env.haptic("select");
								setCur(it.value);
							}
						},
						h("span", { className: "qum-tabbar-icon" }, (on && it.activeIcon) || it.icon, badgeEl(it.badge, it.dot, t)),
						labels ? h("span", { className: "qum-tabbar-label" }, it.label) : null
					);
				});
			const hasNote = note != null && note !== false && note !== "";
			const bar = h(
				"div",
				{ role: "tablist", className: cx("qum-tabbar", className), style, hidden: (!hasNote && hidden) || undefined, "data-variant": float || plain || seg || rail ? variant : undefined, "aria-orientation": rail ? "vertical" : undefined, "data-labels": flag(labels), "data-note": flag(hasNote), "aria-label": props["aria-label"] },
				slide
					? h(
							"div",
							{ ref: trackRef, className: "qum-tabbar-track" },
							thumb ? h("span", { className: "qum-tabbar-thumb", "aria-hidden": true, "data-animate": flag(animate), style: { width: thumb.w, transform: "translateX(" + thumb.x + "px)" } }) : null,
							tabs
					  )
					: tabs
			);
			if (!hasNote) return bar;
			return h("div", { className: "qum-tabbar-wrap", "data-variant": float || plain || seg ? variant : undefined, hidden: hidden || undefined }, bar, h("div", { className: "qum-tabbar-note" }, note));
		}
		TabBar.Item = TabBarItem;

		/* ------------------------------------------------------------ Tabs */

		/**
		 * 顶部标签页。items: [{ value, label, badge, dot, disabled }]。
		 * children：和 items 一一对应的内容；swipeable 时可以左右滑切换（否则只渲染当前那块）。
		 * sticky：在 Page 里吸顶；stretch：等分宽度（项少时）。
		 */
		function Tabs(props) {
			const { items, value, defaultValue, onChange, sticky, swipeable, stretch, children, className, style } = props;
			const t = env.useT();
			const [cur, setCur] = I.useControllable(value, defaultValue !== undefined ? defaultValue : items[0] && items[0].value, onChange);
			const index = Math.max(0, items.findIndex((it) => it.value === cur));
			const trackRef = useRef(null);
			const itemRefs = useRef([]);
			const [bar, animate] = I.useSlider(index, trackRef, itemRefs, [items.length, stretch]);
			const uid = React.useId ? React.useId() : "t";
			const panes = children != null ? Children.toArray(children) : null;
			const first = useRef(true);

			// 当前项滚进视野（居中）
			useEffect(() => {
				const tr = trackRef.current;
				const el = itemRefs.current[index];
				const was = first.current;
				first.current = false;
				if (!tr || !el || tr.scrollWidth <= tr.clientWidth + 1) return;
				const left = Math.max(0, el.offsetLeft - (tr.clientWidth - el.offsetWidth) / 2);
				if (tr.scrollTo) tr.scrollTo({ left, behavior: was || reducedMotion() ? "auto" : "smooth" });
				else tr.scrollLeft = left;
			}, [index, items.length]);

			const select = (i) => {
				const it = items[i];
				if (!it || it.disabled) return;
				if (it.value !== cur) {
					env.haptic("select");
					setCur(it.value);
				}
			};
			const focusTo = (i) => {
				const n = items.length;
				for (let k = 0; k < n; k++) {
					const j = (i + k * Math.sign(i - index || 1) + n * 2) % n;
					if (!items[j].disabled) {
						select(j);
						if (itemRefs.current[j]) itemRefs.current[j].focus();
						return;
					}
				}
			};

			// 左右滑内容
			const paneBox = useRef(null);
			const strip = useRef(null);
			const stripAt = (i, off) => "translateX(calc(" + -i * 100 + "% + " + (off || 0) + "px))";
			env.useDrag(paneBox, {
				axis: "x",
				enabled: !!(swipeable && panes && panes.length > 1),
				onMove: ({ dx }) => {
					const s = strip.current;
					if (!s) return;
					const w = paneBox.current.clientWidth;
					const edge = (index === 0 && dx > 0) || (index === items.length - 1 && dx < 0);
					s.style.transition = "none";
					s.style.transform = stripAt(index, edge ? env.rubber(dx, w) : dx);
				},
				onEnd: ({ dx, vx, cancelled }) => {
					const s = strip.current;
					if (!s) return;
					const w = paneBox.current.clientWidth;
					let next = index;
					if (cancelled) next = index;
					else if (dx < -w / 4 || (vx < -0.5 && dx < -20)) next = index + 1;
					else if (dx > w / 4 || (vx > 0.5 && dx > 20)) next = index - 1;
					while (next !== index && items[next] && items[next].disabled) next += next > index ? 1 : -1;
					if (!items[next]) next = index;
					s.style.transition = "";
					s.style.transform = stripAt(next);
					if (next !== index) select(next);
				}
			});

			const head = h(
				"div",
				{ className: "qum-tabs-head", "data-sticky": flag(sticky) },
				h(
					"div",
					{ ref: trackRef, role: "tablist", className: "qum-tabs-track", "data-stretch": flag(stretch), "aria-label": props["aria-label"] },
					bar ? h("span", { className: "qum-tabs-bar", "aria-hidden": true, "data-animate": flag(animate), style: { width: bar.w, transform: "translateX(" + bar.x + "px)" } }) : null,
					items.map((it, i) =>
						h(
							"button",
							{
								key: String(it.value),
								ref: (el) => (itemRefs.current[i] = el),
								type: "button",
								role: "tab",
								id: uid + "-tab-" + i,
								"aria-selected": i === index,
								"aria-controls": panes ? uid + "-pane-" + i : undefined,
								tabIndex: i === index ? 0 : -1,
								disabled: it.disabled,
								className: "qum-tab",
								"data-nobar": flag(!bar && i === index),
								onClick: () => select(i),
								onKeyDown: (e) => {
									if (e.key === "ArrowRight") (e.preventDefault(), focusTo(i + 1));
									else if (e.key === "ArrowLeft") (e.preventDefault(), focusTo(i - 1));
								}
							},
							it.label,
							badgeEl(it.badge, it.dot, t)
						)
					)
				)
			);
			if (!panes) return h("div", { className: cx("qum-tabs", className), style }, head);
			const pane = (child, i) =>
				h(
					"div",
					{
						key: i,
						id: uid + "-pane-" + i,
						role: "tabpanel",
						"aria-labelledby": uid + "-tab-" + i,
						className: "qum-tabs-pane",
						inert: i === index ? undefined : "",
						"aria-hidden": i === index ? undefined : true
					},
					child
				);
			return h(
				"div",
				{ className: cx("qum-tabs", className), style, "data-swipeable": flag(swipeable) },
				head,
				swipeable
					? h("div", { ref: paneBox, className: "qum-tabs-panes" }, h("div", { ref: strip, className: "qum-tabs-strip", style: { transform: stripAt(index) } }, panes.map(pane)))
					: h("div", { className: "qum-tabs-panes" }, pane(panes[index], index))
			);
		}

		/* ------------------------------------------------------------ Segmented */

		/** 分段控件。options: [{ value, label, icon, disabled }]；block 撑满。 */
		function Segmented(props) {
			const { options, value, defaultValue, onChange, block, className, style } = props;
			const [cur, setCur] = I.useControllable(value, defaultValue !== undefined ? defaultValue : options[0] && options[0].value, onChange);
			const rootRef = useRef(null);
			const itemRefs = useRef([]);
			const index = options.findIndex((o) => o.value === cur);
			const [thumb, animate] = I.useSlider(index, rootRef, itemRefs, [options.length, block]);
			const pick = (o) => {
				if (o.disabled || o.value === cur) return;
				env.haptic("select");
				setCur(o.value);
			};
			return h(
				"div",
				{ ref: rootRef, role: "radiogroup", "aria-label": props["aria-label"], "aria-labelledby": props["aria-labelledby"], className: cx("qum-seg", className), style, "data-block": flag(block), "data-thumb": flag(thumb) },
				thumb ? h("span", { className: "qum-seg-thumb", "aria-hidden": true, "data-animate": flag(animate), style: { width: thumb.w, transform: "translateX(" + thumb.x + "px)" } }) : null,
				options.map((o, i) =>
					h(
						"button",
						{
							key: String(o.value),
							ref: (el) => (itemRefs.current[i] = el),
							type: "button",
							role: "radio",
							"aria-checked": o.value === cur,
							"aria-label": o.label ? undefined : o.title,
							tabIndex: o.value === cur || (index < 0 && i === 0) ? 0 : -1,
							disabled: o.disabled,
							className: "qum-seg-item",
							onClick: () => pick(o),
							onKeyDown: (e) => {
								const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
								if (!d) return;
								e.preventDefault();
								for (let k = 1; k <= options.length; k++) {
									const j = (i + d * k + options.length * 2) % options.length;
									if (!options[j].disabled) {
										pick(options[j]);
										if (itemRefs.current[j]) itemRefs.current[j].focus();
										return;
									}
								}
							}
						},
						o.icon || null,
						o.label || null
					)
				)
			);
		}

		/* ------------------------------------------------------------ Stack */

		const PUSH_MS = 420;
		const POP_MS = 360;
		const DIM = 1;
		const EDGE_BACK_IGNORE_MS = 800;
		let stackSeq = 1;

		/**
		 * 页面栈。children 是根页面；push(element) 推入新页面（从右滑入，下面那页左移 20% 并变暗），
		 * pop() 返回，replace(element) 推入新页、滑入完后去掉原来顶上那页（在根页面上调就换掉根页面），reset() 回到最底下那页。
		 * 从左边缘 22px 内按下、第一下明显的移动是向右横移：页面跟手，过 1/3 宽或甩得快就返回；竖滑、点按照常。
		 * 安卓返回键 / qiao:back / Esc：弹层先处理（useBack 的 page 级），没有弹层再退页面。
		 * active=false：不接返回键（几个标签各有一个 Stack、只有当前标签的该退页时用）。
		 */
		function Stack(props) {
			const { children, className, style, apiRef, onDepthChange, active = true, split = false, splitWidth = 320, splitEmpty = null } = props;
			const [entries, setEntries] = useState(() => [{ key: stackSeq++, el: null, root: true, phase: "shown" }]);
			const ref = useRef(null);
			// 分栏（split，Pad / 折叠屏展开）：根页面常驻左栏，推进来的页面都在右栏里推、退。和单栏是同一份页面栈，
			// 只是摆法不同：宽窄来回切（转屏、折叠屏开合、分屏拖宽）时页面不重挂，草稿、滚动位置都在。
			const splitRef = useRef(split);
			splitRef.current = split;
			const entriesRef = useRef(entries);
			entriesRef.current = entries;
			const timers = useRef([]);
			const edgeAt = useRef(-Infinity);
			const dragRef = useRef(null);
			const focusBack = useRef(new Map()); // 页面 key → 推入它之前有焦点的元素
			const pointerNavigation = useRef(false);
			const [ignoring, setIgnoring] = useState(false);
			useEffect(() => () => timers.current.forEach(clearTimeout), []);
			const later = (fn, ms) => timers.current.push(setTimeout(fn, ms));

			/** 正在动的页面当前的位置：接着它往下动，不从头跳（连着推两页、推到一半就返回）。 */
			const snapshot = () => {
				const out = {};
				const el = ref.current;
				if (!el || typeof getComputedStyle !== "function") return out;
				Array.prototype.forEach.call(el.children, (n) => {
					const ph = n.getAttribute("data-phase");
					if (ph === "enter" || ph === "under" || ph === "leave" || ph === "back-in") {
						const tf = getComputedStyle(n).transform;
						if (tf && tf !== "none") out[n.getAttribute("data-key")] = tf;
					}
				});
				return out;
			};
			const withPhase = (e, phase, from) => Object.assign({}, e, { phase, from: from && from[e.key] ? from[e.key] : null });

			const settle = useCallback((key, phase) => {
				setEntries((list) => {
					const ent = list.find((e) => e.key === key);
					if (!ent || ent.phase !== phase) return list;
					if (phase === "enter") {
						let out = list.map((e) => (e.key === key ? { key: e.key, el: e.el, root: e.root, phase: "shown" } : e.phase === "under" ? withPhase(e, "hidden") : e));
						if (ent.clear) {
							// 从左栏选了一项：右栏原来的页面都去掉（根页面留着）
							out = out.filter((e) => e.key === key || e.root);
						} else if (ent.replace) {
							const i = out.findIndex((e) => e.key === key);
							const below = out.slice(0, i).filter((e) => e.phase !== "leave");
							const gone = below[below.length - 1];
							if (gone) out = out.filter((e) => e !== gone);
						}
						return out;
					}
					// leave 播完：去掉它，下面那页回到 shown
					return list.filter((e) => e.key !== key).map((e) => (e.phase === "back-in" ? withPhase(e, "shown") : e));
				});
			}, []); // eslint-disable-line

			const push = useCallback(
				(el, opts) => {
					const key = stackSeq++;
					const from = snapshot();
					// 触屏或鼠标打开的页面返回时，不恢复点击留下的焦点。
					if (!pointerNavigation.current && typeof document !== "undefined" && document.activeElement && ref.current && ref.current.contains(document.activeElement)) focusBack.current.set(key, document.activeElement);
					setEntries((list) => {
						const live = list.filter((e) => e.phase !== "leave");
						const top = live[live.length - 1];
						// clear（分栏时才算）：右栏换成这一页，淡入，不从右边滑进来；原来右栏的页面进来后去掉
						const clear = !!(opts && opts.clear) && splitRef.current;
						return list.map((e) => (e === top ? withPhase(e, "under", from) : e)).concat({ key, el, phase: "enter", replace: !!(opts && opts.replace), clear, swap: clear });
					});
					later(() => settle(key, "enter"), PUSH_MS + 120);
				},
				[settle] // eslint-disable-line
			);
			const slideOut = (list, top, under, from) => {
				later(() => settle(top.key, "leave"), POP_MS + 120);
				return list.map((e) => (e === top ? withPhase(e, "leave", from) : e === under ? withPhase(e, "back-in", from) : e));
			};
			// 正在滑走的那页不算在栈里：连按两次返回是退两页
			const pop = useCallback(() => {
				const from = snapshot();
				setEntries((list) => {
					const live = list.filter((e) => e.phase !== "leave");
					if (live.length < 2) return list;
					return slideOut(list, live[live.length - 1], live[live.length - 2], from);
				});
			}, []); // eslint-disable-line
			const replace = useCallback((el) => push(el, { replace: true }), [push]);
			const reset = useCallback(() => {
				const from = snapshot();
				setEntries((list) => {
					const live = list.filter((e) => e.phase !== "leave");
					if (live.length < 2) return list;
					const top = live[live.length - 1];
					const bottom = live[0];
					const rest = list.filter((e) => e === bottom || e === top || e.phase === "leave");
					return slideOut(rest, top, bottom, from);
				});
			}, []); // eslint-disable-line
			/**
			 * 去掉 test(element) 为真的页面（根页面一直留着）：顶上那页要去掉时滑回下面第一个留下的页面，夹在中间的直接去掉。
			 * 用于页面所属的东西没了（比如聊天对象被删）。
			 */
			const prune = useCallback((test) => {
				const from = snapshot();
				setEntries((list) => {
					const live = list.filter((e) => e.phase !== "leave");
					const keep = live.filter((e, i) => i === 0 || e.root || !test(e.el));
					if (keep.length === live.length) return list;
					const top = live[live.length - 1];
					const rest = list.filter((e) => e.phase === "leave" || keep.indexOf(e) >= 0 || e === top);
					return keep.indexOf(top) >= 0 ? rest : slideOut(rest, top, keep[keep.length - 1], from);
				});
			}, []); // eslint-disable-line
			/** 手势拖完：顶上那页已经在屏幕外，直接去掉。 */
			const drop = useCallback(() => {
				setEntries((list) => {
					const live = list.filter((e) => e.phase !== "leave");
					if (live.length < 2) return list;
					const top = live[live.length - 1];
					const under = live[live.length - 2];
					return list.filter((e) => e !== top).map((e) => (e === under ? withPhase(e, "shown") : e));
				});
			}, []); // eslint-disable-line

			const live = entries.filter((e) => e.phase !== "leave");
			const depth = live.length;
			const topKey = live[live.length - 1].key;
			const animating = entries.some((e) => e.phase === "enter" || e.phase === "leave");
			const api = useMemo(() => ({ push, pop, replace, reset, prune, depth, canGoBack: depth > 1 }), [push, pop, replace, reset, prune, depth]);
			if (apiRef) apiRef.current = api;
			const depthCb = useRef(onDepthChange);
			depthCb.current = onDepthChange;
			const firstDepth = useRef(true);
			useEffect(() => {
				if (firstDepth.current) {
					firstDepth.current = false;
					return;
				}
				if (depthCb.current) depthCb.current(depth);
			}, [depth]);

			// 焦点：推入时进新页面，返回时回到推入前点的那个元素
			const seen = useRef(new Set([topKey]));
			const prevTop = useRef(topKey);
			useEffect(() => {
				const prev = prevTop.current;
				prevTop.current = topKey;
				if (prev === topKey || !ref.current) return;
				const sec = ref.current.querySelector(':scope > [data-key="' + topKey + '"]');
				if (!seen.current.has(topKey)) {
					seen.current.add(topKey);
					if (sec && sec.focus) sec.focus({ preventScroll: true });
					return;
				}
				const back = focusBack.current.get(prev);
				focusBack.current.delete(prev);
				seen.current.delete(prev);
				if (back && back.isConnected && sec && sec.contains(back)) back.focus({ preventScroll: true });
				else if (sec && sec.focus) sec.focus({ preventScroll: true });
			}, [topKey]);

			// 系统返回（页面级：弹层都不处理时才轮到）。左边缘正在拖、或刚拖完（外壳会为同一个手势再发一次 qiao:back）：吞掉
			env.useBack(
				active !== false && (depth > 1 || ignoring),
				() => {
					if (dragRef.current || performance.now() - edgeAt.current < EDGE_BACK_IGNORE_MS) return true;
					if (entriesRef.current.filter((e) => e.phase !== "leave").length > 1) {
						pop();
						return true;
					}
					return false;
				},
				{ page: true }
			);

			// 左边缘右滑返回。触摸用 touch 事件（浏览器把平移交给滚动时会取消 pointer 流，touch 流不会断）：
			// 起点在左边缘 22px 内、第一下明显的移动是向右的横移才接管（之后 preventDefault 掉 touchmove）；
			// 否则什么也不做，竖着滑照常滚动 / 下拉刷新。鼠标用 pointer 事件。
			useEffect(() => {
				const el = ref.current;
				if (!el) return undefined;
				const EDGE = 22;
				let g = null; // { id, x, y, locked, pts, mouse }
				// 分栏时手势从右栏的左边缘起，右栏只有一页时不能拖（那一页没有「上一页」，左栏一直在）
				const splitLeft = () => {
					const root = splitRef.current ? el.querySelector(":scope > .qum-stack-page[data-root]") : null;
					return root ? root.offsetWidth : 0;
				};
				const canStart = (x) => {
					const list = entriesRef.current;
					if (list.filter((e) => e.phase !== "leave").length < (splitRef.current ? 3 : 2) || list.some((e) => e.phase === "enter" || e.phase === "leave")) return false;
					return x - el.getBoundingClientRect().left - splitLeft() <= EDGE && x - el.getBoundingClientRect().left - splitLeft() >= 0;
				};
				const lock = () => {
					const pages = Array.prototype.filter.call(el.children, (n) => n.classList.contains("qum-stack-page") && n.getAttribute("data-phase") !== "leave");
					if (pages.length < 2) return false;
					if (splitRef.current && pages.length < 3) return false;
					dragRef.current = { below: pages[pages.length - 2], top: pages[pages.length - 1], width: el.clientWidth - splitLeft(), dx: 0, under: splitRef.current ? 0 : 0.2 };
					dragRef.current.top.setAttribute("data-edge-drag", "");
					dragRef.current.below.setAttribute("data-edge-drag", "");
					dragRef.current.below.style.visibility = "visible";
					return true;
				};
				/** 返回 true 表示这一下归边缘手势（调用方 preventDefault）。 */
				const move = (x, y, t) => {
					if (!g) return false;
					const dx = x - g.x;
					const dy = y - g.y;
					if (!g.locked) {
						if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return false;
						if (dx <= 0 || Math.abs(dy) >= Math.abs(dx) || !lock()) {
							g = null;
							return false;
						}
						g.locked = true;
					}
					g.pts.push({ x, t });
					if (g.pts.length > 6) g.pts.shift();
					const d = dragRef.current;
					d.dx = Math.max(0, dx);
					edgeAt.current = performance.now();
					d.top.style.transform = "translateX(" + d.dx + "px)";
					d.below.style.transform = "translateX(" + -d.under * (d.width - d.dx) + "px)";
					d.below.style.setProperty("--qum-under-dim", (DIM * (1 - Math.min(1, d.dx / d.width))).toFixed(4));
					return true;
				};
				const end = (cancelled) => {
					const s = g;
					g = null;
					const d = dragRef.current;
					dragRef.current = null;
					if (!s || !s.locked || !d) return;
					const a = s.pts[0];
					const b = s.pts[s.pts.length - 1];
					const vx = (b.x - a.x) / Math.max(1, b.t - a.t);
					const done = !cancelled && (d.dx > d.width / 3 || (vx > 0.5 && d.dx > 30));
					const { top, below } = d;
					const ms = reducedMotion() ? 0 : 300;
					top.style.transition = below.style.transition = "transform " + ms + "ms var(--qum-ease-sheet)";
					below.removeAttribute("data-edge-drag");
					top.removeAttribute("data-edge-drag");
					top.style.transform = done ? "translateX(" + d.width + "px)" : "translateX(0)";
					below.style.transform = done ? "translateX(0)" : "translateX(" + -d.under * d.width + "px)";
					below.style.setProperty("--qum-under-dim", done ? "0" : String(DIM));
					if (done) env.haptic("light");
					edgeAt.current = performance.now();
					setIgnoring(true);
					later(() => setIgnoring(false), EDGE_BACK_IGNORE_MS);
					later(() => {
						if (done) ReactDOM.flushSync(() => drop());
						top.style.transform = top.style.transition = top.style.visibility = "";
						below.style.transform = below.style.transition = below.style.visibility = "";
						top.style.removeProperty("--qum-under-dim");
						below.style.removeProperty("--qum-under-dim");
					}, ms + 20);
				};
				const tStart = (e) => {
					if (g || e.touches.length !== 1) {
						if (g && !g.mouse) end(true);
						return;
					}
					const p = e.touches[0];
					if (!canStart(p.clientX)) return;
					g = { id: p.identifier, x: p.clientX, y: p.clientY, locked: false, pts: [{ x: p.clientX, t: e.timeStamp }] };
				};
				// 触摸：Chromium 先发 pointermove 再发 touchmove，接不接管在 pointermove（捕获）里就定下来，
				// 同一个事件上打 __qumDragged，里面的 useDrag（标签页左右滑、左滑行）才不会抢先锁定。touchmove 只负责 preventDefault。
				const tMove = (e) => {
					if (!g || g.mouse) return;
					const p = Array.prototype.find.call(e.changedTouches, (q) => q.identifier === g.id);
					if (!p) return;
					if (!e.cancelable) {
						// 浏览器已经在滚动：这次不是返回手势（接管了的话弹回去）
						end(true);
						return;
					}
					if (move(p.clientX, p.clientY, e.timeStamp)) e.preventDefault();
				};
				const tEnd = (e) => {
					if (!g || g.mouse) return;
					if (Array.prototype.some.call(e.changedTouches, (q) => q.identifier === g.id)) end(e.type === "touchcancel");
				};
				// 边缘手势接管后，里面的 useDrag（标签页左右滑、左滑行）不再接这一串 pointer 事件
				const pClaim = (e) => {
					if (g && g.locked) e.__qumDragged = true;
				};
				const pDown = (e) => {
					if (e.pointerType !== "mouse" || e.button !== 0 || g || !canStart(e.clientX)) return;
					g = { id: e.pointerId, mouse: true, x: e.clientX, y: e.clientY, locked: false, pts: [{ x: e.clientX, t: e.timeStamp }] };
				};
				const pMove = (e) => {
					if (g && !g.mouse && e.pointerType === "touch") {
						if (move(e.clientX, e.clientY, e.timeStamp)) e.__qumDragged = true;
						return;
					}
					pClaim(e);
					if (!g || !g.mouse || e.pointerId !== g.id) return;
					const was = g.locked;
					if (move(e.clientX, e.clientY, e.timeStamp)) {
						e.__qumDragged = true;
						if (!was) {
							try {
								el.setPointerCapture(e.pointerId);
							} catch (err) {
								/* 合成指针 */
							}
						}
					}
				};
				const pUp = (e) => {
					if (g && g.mouse && e.pointerId === g.id) end(e.type === "pointercancel");
				};
				const cap = { capture: true };
				const capActive = { capture: true, passive: false };
				el.addEventListener("touchstart", tStart, { capture: true, passive: true });
				el.addEventListener("touchmove", tMove, capActive);
				el.addEventListener("touchend", tEnd, cap);
				el.addEventListener("touchcancel", tEnd, cap);
				el.addEventListener("pointerdown", pDown, cap);
				el.addEventListener("pointermove", pMove, cap);
				el.addEventListener("pointerup", pUp, cap);
				el.addEventListener("pointercancel", pUp, cap);
				return () => {
					el.removeEventListener("touchstart", tStart, cap);
					el.removeEventListener("touchmove", tMove, cap);
					el.removeEventListener("touchend", tEnd, cap);
					el.removeEventListener("touchcancel", tEnd, cap);
					el.removeEventListener("pointerdown", pDown, cap);
					el.removeEventListener("pointermove", pMove, cap);
					el.removeEventListener("pointerup", pUp, cap);
					el.removeEventListener("pointercancel", pUp, cap);
				};
			}, []); // eslint-disable-line

			// 分栏时：根页面（左栏）一直能点；它推页面是「右栏换成这一页」（clear）。右栏第一页没有上一页（canGoBack false、
			// splitFirst：NavBar 不画返回）。
			const rootApi = useMemo(() => Object.assign({}, api, { push: (el, opts) => push(el, Object.assign({ clear: true }, opts)), isTop: true, splitRoot: true }), [api, push]);
			const firstKey = live.length > 1 ? live[1].key : null;
			const ctxFor = (e) => {
				if (split && e.root) return rootApi;
				const base = e.key === topKey ? api : Object.assign({}, api, { isTop: false });
				// 左栏刚选的一项淡入时旧页面还在下面（还不是 live[1]）：也当右栏第一页，返回钮不闪一下
				return split && (e.key === firstKey || e.swap) ? Object.assign({}, base, { canGoBack: false, splitFirst: true }) : base;
			};
			const reachable = (e) => e.key === topKey || (split && e.root);
			return h(
				"div",
				{
					ref,
					className: cx("qum-stack", className),
					style: split ? Object.assign({ "--qum-split-w": splitWidth + "px" }, style) : style,
					"data-split": flag(split),
					onPointerDownCapture: () => { pointerNavigation.current = true; },
					onKeyDownCapture: () => { pointerNavigation.current = false; },
					onClickCapture: (event) => { pointerNavigation.current = event.detail > 0; }
				},
				split ? h("div", { className: "qum-stack-empty", "aria-hidden": true }, splitEmpty) : null,
				entries.map((e) =>
					h(
						"section",
						{
							key: e.key,
							"data-key": e.key,
							tabIndex: -1,
							className: "qum-stack-page",
							"data-phase": e.phase,
							"data-root": flag(e.root),
							"data-swap": flag(e.swap && e.phase === "enter"),
							style: e.from ? { "--qum-from": e.from } : undefined,
							inert: reachable(e) ? undefined : "",
							"aria-hidden": reachable(e) ? undefined : true,
							onAnimationEnd: (ev) => {
								if (ev.target !== ev.currentTarget) return;
								if (e.phase === "enter" || e.phase === "leave") settle(e.key, e.phase);
							}
						},
						h(StackContext.Provider, { value: ctxFor(e) }, e.root ? children : e.el)
					)
				)
			);
		}
		/** 在 Stack 里的页面拿导航：{ push, pop, replace, reset, depth, canGoBack }；不在 Stack 里返回 null。 */
		function useStack() {
			return useContext(StackContext);
		}

		/* ------------------------------------------------------------ Steps */

		/** 步骤条。items: [{ title, desc, status }]，status 默认按 current 推（done / current / wait），也可写 error。 */
		function Steps(props) {
			const { items, current = 0, direction = "horizontal", className, style } = props;
			const t = env.useT();
			return h(
				"ol",
				{ className: cx("qum-steps", className), style, "data-direction": direction },
				items.map((it, i) => {
					const status = it.status || (i < current ? "done" : i === current ? "current" : "wait");
					const mark = status === "done" ? h(Icons.Check, { width: 14, height: 14, strokeWidth: 2.2 }) : status === "error" ? h(Icons.Close, { width: 14, height: 14, strokeWidth: 2.2 }) : i + 1;
					const sr = status === "done" ? t("m.nav.stepDone") : status === "current" ? t("m.nav.stepCurrent") : status === "error" ? t("m.nav.stepError") : null;
					return h(
						"li",
						{ key: i, className: "qum-step", "data-status": status, "aria-current": status === "current" ? "step" : undefined },
						h("span", { className: "qum-step-rail", "aria-hidden": true }, h("span", { className: "qum-step-mark" }, mark)),
						h(
							"div",
							{ className: "qum-step-text" },
							h("div", { className: "qum-step-title" }, it.title, sr ? h("span", { className: "qum-nav-sr" }, " · " + sr) : null),
							it.desc ? h("div", { className: "qum-step-desc" }, it.desc) : null
						)
					);
				})
			);
		}

		/* ------------------------------------------------------------ IndexBar */

		function IndexAnchor(props) {
			const { index, title, children, className, style } = props;
			return h(
				"div",
				{ className: cx("qum-index-anchor", className), style, "data-qum-index": index },
				h("div", { className: "qum-index-title" }, title != null ? title : index),
				children
			);
		}
		/**
		 * 字母索引列表：自己是滚动容器（撑满父元素高度）。children 里放 IndexBar.Anchor；
		 * 右侧索引点按或上下拖动跳到对应分段，拖动时显示大字母、每换一个字母轻震一下。
		 */
		function IndexBar(props) {
			const { index, children, onChange, className, style } = props;
			const t = env.useT();
			const letters = index || Children.toArray(children).filter((c) => c && c.type === IndexAnchor).map((c) => c.props.index);
			const scrollRef = useRef(null);
			const sideRef = useRef(null);
			const [active, setActive] = useState(letters[0]);
			const [touch, setTouch] = useState(null); // { letter, y }
			const last = useRef(null);
			const dragging = useRef(false);
			const changeCb = useRef(onChange);
			changeCb.current = onChange;

			const anchorsOf = () => (scrollRef.current ? Array.prototype.slice.call(scrollRef.current.querySelectorAll("[data-qum-index]")) : []);
			const jump = (letter) => {
				const sc = scrollRef.current;
				const a = anchorsOf().find((n) => n.getAttribute("data-qum-index") === String(letter));
				if (!sc || !a) return;
				sc.scrollTop += a.getBoundingClientRect().top - sc.getBoundingClientRect().top;
			};
			const raf = useRef(0);
			const onScroll = () => {
				if (dragging.current) return;
				cancelAnimationFrame(raf.current);
				raf.current = requestAnimationFrame(() => {
					const sc = scrollRef.current;
					if (!sc) return;
					const top = sc.getBoundingClientRect().top;
					let cur = null;
					for (const a of anchorsOf()) {
						if (a.getBoundingClientRect().top - top <= 1) cur = a.getAttribute("data-qum-index");
						else break;
					}
					setActive(cur != null ? cur : letters[0]);
				});
			};
			useEffect(() => () => cancelAnimationFrame(raf.current), []);

			const pickAt = (y) => {
				const side = sideRef.current;
				if (!side) return null;
				const els = side.querySelectorAll("[data-letter]");
				if (!els.length) return null;
				for (let i = 0; i < els.length; i++) {
					const r = els[i].getBoundingClientRect();
					if (y < r.bottom || i === els.length - 1) return { letter: els[i].getAttribute("data-letter"), y: r.top + r.height / 2 - side.parentNode.getBoundingClientRect().top };
				}
				return null;
			};
			const handle = (y) => {
				const p = pickAt(y);
				if (!p) return;
				setTouch(p);
				if (p.letter === last.current) return;
				last.current = p.letter;
				env.haptic("select");
				jump(p.letter);
				setActive(p.letter);
				if (changeCb.current) changeCb.current(p.letter);
			};
			const end = () => {
				dragging.current = false;
				last.current = null;
				setTouch(null);
			};
			return h(
				"div",
				{ className: cx("qum-indexbar", className), style },
				h("div", { ref: scrollRef, className: "qum-indexbar-scroll", onScroll }, children),
				h(
					"div",
					{
						ref: sideRef,
						className: "qum-indexbar-side",
						role: "toolbar",
						"aria-orientation": "vertical",
						"aria-label": t("m.nav.index"),
						onPointerDown: (e) => {
							if (e.pointerType === "mouse" && e.button !== 0) return;
							dragging.current = true;
							try {
								e.currentTarget.setPointerCapture(e.pointerId);
							} catch (err) {
								/* 合成指针 */
							}
							handle(e.clientY);
						},
						onPointerMove: (e) => {
							if (dragging.current) handle(e.clientY);
						},
						onPointerUp: end,
						onPointerCancel: end,
						onLostPointerCapture: () => dragging.current && end()
					},
					letters.map((l) =>
						h(
							"button",
							{
								key: l,
								type: "button",
								tabIndex: -1,
								className: "qum-indexbar-letter",
								"data-letter": l,
								"aria-current": String(l) === String(active) ? true : undefined,
								onClick: () => {
									jump(l);
									setActive(l);
								},
								onKeyDown: (e) => {
									if (e.key === "Enter" || e.key === " ") jump(l);
								}
							},
							l
						)
					)
				),
				touch ? h("div", { className: "qum-indexbar-pop", "aria-hidden": true, style: { top: touch.y } }, touch.letter) : null
			);
		}
		IndexBar.Anchor = IndexAnchor;

		/* ------------------------------------------------------------ SideBar */

		/** 左侧分类 + 右侧内容。items: [{ value, label, badge, dot, disabled }]；children 可以是函数 (value) => 内容。 */
		function SideBar(props) {
			const { items, value, defaultValue, onChange, children, className, style } = props;
			const t = env.useT();
			const [cur, setCur] = I.useControllable(value, defaultValue !== undefined ? defaultValue : items[0] && items[0].value, onChange);
			const uid = React.useId ? React.useId() : "s";
			const contentRef = useRef(null);
			const refs = useRef([]);
			const index = items.findIndex((it) => it.value === cur);
			useLayoutEffect(() => {
				if (contentRef.current) contentRef.current.scrollTop = 0;
			}, [cur]);
			const pick = (it) => {
				if (it.disabled || it.value === cur) return;
				env.haptic("select");
				setCur(it.value);
			};
			const move = (i, d) => {
				for (let k = 1; k <= items.length; k++) {
					const j = (i + d * k + items.length * 2) % items.length;
					if (!items[j].disabled) {
						pick(items[j]);
						if (refs.current[j]) refs.current[j].focus();
						return;
					}
				}
			};
			return h(
				"div",
				{ className: cx("qum-sidebar", className), style },
				h(
					"div",
					{ className: "qum-sidebar-nav", role: "tablist", "aria-orientation": "vertical", "aria-label": props["aria-label"] },
					items.map((it, i) =>
						h(
							"button",
							{
								key: String(it.value),
								ref: (el) => (refs.current[i] = el),
								type: "button",
								role: "tab",
								id: uid + "-side-" + i,
								"aria-selected": it.value === cur,
								"aria-controls": uid + "-content",
								tabIndex: it.value === cur || (index < 0 && i === 0) ? 0 : -1,
								disabled: it.disabled,
								className: "qum-sidebar-item",
								onClick: () => pick(it),
								onKeyDown: (e) => {
									if (e.key === "ArrowDown") (e.preventDefault(), move(i, 1));
									else if (e.key === "ArrowUp") (e.preventDefault(), move(i, -1));
								}
							},
							h("span", { className: "qum-sidebar-label" }, it.label, badgeEl(it.badge, it.dot, t))
						)
					)
				),
				h(
					"div",
					{ ref: contentRef, id: uid + "-content", className: "qum-sidebar-content", role: "tabpanel", "aria-labelledby": index >= 0 ? uid + "-side-" + index : undefined },
					typeof children === "function" ? children(cur) : children
				)
			);
		}

		/* ------------------------------------------------------------ BackTop */

		/**
		 * 回到顶部 / 跳到最新。target：滚动容器（ref / 元素 / 函数），不给就用所在 Page 的内容区。
		 * mode="top"：滚下去超过 threshold 出现，点了回到顶部；mode="bottom"：离底部超过 threshold 出现，点了到底（聊天「跳到最新」），count 显示新消息数；
		 * dot：有新消息但不数（顶上一个小红点，count 优先）。
		 * 放在 Page 的 float 里。
		 */
		function BackTop(props) {
			const { target, threshold = 400, mode = "top", count, dot, visible, onClick, icon, label, align = "end", className, style } = props;
			const t = env.useT();
			const page = useContext(PageContext);
			const [auto, setAuto] = useState(false);
			const ref = useRef(null);
			const getEl = () => resolveEl(target) || (page && page.scroller);
			useEffect(() => {
				const el = getEl();
				if (!el) return undefined;
				const check = () => {
					const d = mode === "bottom" ? el.scrollHeight - el.clientHeight - el.scrollTop : scrollPos(el);
					setAuto(d > threshold);
				};
				check();
				el.addEventListener("scroll", check, { passive: true });
				let ro = null;
				if (typeof ResizeObserver === "function") {
					ro = new ResizeObserver(check);
					ro.observe(el);
					if (el.firstElementChild) ro.observe(el.firstElementChild);
				}
				return () => {
					el.removeEventListener("scroll", check);
					if (ro) ro.disconnect();
				};
			}, [target, threshold, mode, page && page.scroller]); // eslint-disable-line
			const show = visible != null ? !!visible : auto;
			const pres = env.usePresence(show, ref);
			if (!pres.mounted) return null;
			const n = typeof count === "number" && count > 0 ? count : 0;
			const name = label || (mode === "bottom" ? (n ? t("m.nav.unread", { n }) : dot ? t("m.nav.latestNew") : t("m.nav.latest")) : t("m.nav.backTop"));
			return h(
				"button",
				{
					ref,
					type: "button",
					className: cx("qum-backtop", className),
					style,
					"data-state": pres.state,
					"data-mode": mode,
					"data-align": align === "center" ? "center" : undefined,
					inert: pres.state === "closed" ? "" : undefined,
					"aria-label": name,
					title: name,
					onClick: (e) => {
						if (onClick && onClick(e) === false) return;
						const el = getEl();
						if (!el) return;
						env.haptic("light");
						const top = mode === "bottom" ? el.scrollHeight : scrollOrigin(el);
						if (el.scrollTo) el.scrollTo({ top, behavior: reducedMotion() ? "auto" : "smooth" });
						else el.scrollTop = top;
					}
				},
				icon || h(mode === "bottom" ? Icons.ArrowDown : Icons.ArrowUp, { width: 22, height: 22 }),
				n ? h("span", { className: "qum-nav-badge qum-backtop-count", "aria-hidden": true }, n > 99 ? "99+" : n) : dot ? h("span", { className: "qum-nav-badge qum-backtop-count", "data-dot": "", "aria-hidden": true }) : null
			);
		}

		/**
		 * 聊天的「跳到最新」：BackTop mode="bottom"（BackTop 本来就是圆角方形），默认居中、离底 200 出现。
		 * 其余 props 同 BackTop（count 新消息数、target、visible、onClick…）。
		 */
		function JumpToLatest(props) {
			return h(BackTop, Object.assign({ mode: "bottom", threshold: 200, align: "center" }, props));
		}

		return { Page, usePageScroller, NavBar, NavButton, TabBar, Tabs, Segmented, Stack, useStack, Steps, IndexBar, SideBar, BackTop, JumpToLatest };
	});

	/* ------------------------------------------------------------ Breadcrumb（单独一个模块：和上面的导出分开，合并时少冲突） */

	qiaoMobileModule("nav-breadcrumb", (env) => {
		const { h, I, React } = env;
		const { useRef, useLayoutEffect } = React;
		const cx = I.cx;

		env.ui.addDicts({
			zh: { "m.nav.path": "路径" },
			en: { "m.nav.path": "Path" }
		});

		/**
		 * 面包屑（文件夹路径）：一行横着滑，末项是当前这层（正文色、不可点、aria-current），前面的是主色字按钮。
		 * items：[{ key, label, icon }]；onSelect(item, index) 点了前面某一段；separator 换分隔符（默认 ›）。
		 * 内容变了自动滚到最右（当前这层露出来）。
		 */
		function Breadcrumb(props) {
			const { items = [], onSelect, separator, className, style } = props;
			const t = env.useT();
			const ref = useRef(null);
			const list = items.filter(Boolean);
			const sig = list.map((it, i) => (it.key != null ? it.key : i) + ":" + (typeof it.label === "string" ? it.label : "")).join("/");
			useLayoutEffect(() => {
				const el = ref.current;
				if (el) el.scrollLeft = el.scrollWidth;
			}, [sig]);
			return h(
				"nav",
				{ className: cx("qum-crumbs", className), style, "aria-label": props["aria-label"] || t("m.nav.path") },
				h(
					"ol",
					{ ref, className: "qum-crumbs-list" },
					list.map((it, i) => {
						const last = i === list.length - 1;
						const body = [it.icon ? h("span", { key: "i", className: "qum-crumbs-icon", "aria-hidden": true }, it.icon) : null, h("span", { key: "t", className: "qum-crumbs-text" }, it.label)];
						return h(
							"li",
							{ key: it.key != null ? it.key : i, className: "qum-crumbs-item" },
							i > 0 ? h("span", { className: "qum-crumbs-sep", "aria-hidden": true }, separator || "\u203a") : null,
							last
								? h("span", { className: "qum-crumbs-cur", "aria-current": "page" }, body)
								: h("button", { type: "button", className: "qum-crumbs-btn", disabled: it.disabled || undefined, onClick: () => onSelect && onSelect(it, i) }, body)
						);
					})
				)
			);
		}

		return { Breadcrumb };
	});
})();
