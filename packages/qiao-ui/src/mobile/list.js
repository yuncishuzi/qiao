/*
 * qiao-ui 移动端：列表与容器。
 *
 *   CellGroup（含 CellGroup.Page 灰底页面）、Cell、ListItem（72 高会话行）、SwipeRow 左滑操作、
 *   PullRefresh 下拉刷新（兼做可滚动容器）、LoadMore / InfiniteScroll 触底加载、Card、
 *   Collapse / Collapse.Panel、Grid / Grid.Item、Sticky、VirtualList、Divider
 *
 * 样式在 mobile/list.css，类名 qum-cell* / qum-swipe* / qum-ptr* …；文案键 m.list.*。
 */
(function (root) {
	"use strict";

	root.qiaoMobileModule("list", function (env) {
		const { React, h, I, Icons, useT, useDrag, rubber, haptic } = env;
		const { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useContext, createContext } = React;
		const cx = I.cx;
		const flag = I.flag;

		env.ui.addDicts({
			zh: {
				"m.list.pull": "下拉刷新",
				"m.list.release": "松开刷新",
				"m.list.refreshing": "正在刷新",
				"m.list.refreshed": "刷新完成",
				"m.list.refreshFailed": "刷新失败",
				"m.list.loading": "加载中",
				"m.list.noMore": "没有更多了",
				"m.list.failed": "加载失败，点击重试",
				"m.list.actions": "更多操作"
			},
			en: {
				"m.list.pull": "Pull to refresh",
				"m.list.release": "Release to refresh",
				"m.list.refreshing": "Refreshing",
				"m.list.refreshed": "Refreshed",
				"m.list.refreshFailed": "Refresh failed",
				"m.list.loading": "Loading",
				"m.list.noMore": "No more",
				"m.list.failed": "Couldn't load. Tap to retry",
				"m.list.actions": "More actions"
			}
		});

		/* ------------------------------------------------------------ 工具 */

		/** 最近的会滚动的祖先（找不到返回 null = 视口）。 */
		function scrollParent(el) {
			let p = el && el.parentElement;
			while (p && p !== document.body && p !== document.documentElement) {
				const oy = getComputedStyle(p).overflowY;
				if (oy === "auto" || oy === "scroll" || oy === "overlay") return p;
				p = p.parentElement;
			}
			return null;
		}
		/** 让 div 当按钮用：Enter / 空格触发。 */
		function keyActivate(fn) {
			return (e) => {
				if (e.target !== e.currentTarget || I.composing(e)) return;
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					fn(e);
				}
			};
		}
		/** 转圈：用反馈模块的 Spinner（全库一种）；没加载反馈模块时退回一个简单的圈。只做装饰，状态文字由调用处给。 */
		function Spin(props) {
			const S = env.c.Spinner;
			return h(
				"span",
				{ className: "qum-list-spinbox", "aria-hidden": true },
				S ? h(S, { size: props.size || 22 }) : h("span", { className: "qum-list-spin", style: props.size ? { width: props.size, height: props.size } : undefined })
			);
		}
		function noopHook() {}

		/* ------------------------------------------------------------ CellGroup / Cell */

		/**
		 * 一组列表行。默认插入式（左右留 16、圆角）；plain 是通栏列表。
		 * title 组标题（13 号灰字），footer 组尾说明。
		 */
		function CellGroup(props) {
			const { title, footer, plain, children, className, style, ...rest } = props;
			return h(
				"section",
				Object.assign({}, rest, { className: cx("qum-cellgroup", className), "data-plain": flag(plain), style }),
				title != null && title !== false ? h("div", { className: "qum-cellgroup-title" }, title) : null,
				h("div", { className: "qum-cellgroup-box" }, children),
				footer != null && footer !== false ? h("div", { className: "qum-cellgroup-footer" }, footer) : null
			);
		}
		/** 放插入式分组的页面底色：浅色下是浅灰（分组是白的），深色下同页面底色。 */
		CellGroup.Page = function CellGroupPage(props) {
			const { children, className, style, ...rest } = props;
			return h("div", Object.assign({}, rest, { className: cx("qum-grouped", className), style }), children);
		};

		/** 行可点时整行的点按函数（href 行由 <a> 自己处理，这里只管 onClick）。 */
		function press0(onClick, href, disabled) {
			return !disabled && !href && onClick ? onClick : null;
		}
		/** 行里能自己接点按的元素（点到它们时不当成「点整行」）。 */
		const OWN_TAP = "button,a[href],input,textarea,select,label,[contenteditable],[role=button],[role=switch],[role=checkbox],[role=radio],[role=link],[role=option],[role=menuitem],[role=menuitemradio]";
		/** 点整行要聚焦的输入框：缺省只认 flush 行内输入；focusField 时认行里任何能打字的框。只读、禁用、文件、滑块、勾选都不算。 */
		const NOT_TYPING = ":not([readonly]):not([disabled]):not([type=file]):not([type=range]):not([type=checkbox]):not([type=radio]):not([type=hidden])";
		const FIELD_FLUSH = '.qum-input[data-variant="flush"] > input' + NOT_TYPING;
		const FIELD_ANY = "input" + NOT_TYPING + ",textarea" + NOT_TYPING;
		/** 右侧独立按钮 action：描述对象 { icon, label, onClick, disabled, danger } 或现成元素。 */
		function cellAction(action) {
			if (React.isValidElement(action)) return h("span", { className: "qum-cell-action-slot" }, action);
			const a = action || {};
			return h(
				"button",
				{
					type: "button",
					className: "qum-cell-action",
					"aria-label": a.icon ? a.label : undefined,
					title: a.icon ? a.label : undefined,
					"data-danger": flag(a.danger),
					disabled: a.disabled || undefined,
					onClick: (e) => {
						// 不往外传：行外层（SwipeRow 等）收不到；它和整行的点按区本来就是兄弟，不嵌套
						e.stopPropagation();
						if (a.onClick) a.onClick(e);
					}
				},
				a.icon || a.label
			);
		}

		/**
		 * 列表行。
		 *   icon（默认放在 28 的圆角块里；iconTile=false 不要底块，"primary" 用主色底块）/ avatar（任意节点，原样放左边）
		 *   title、desc（第二行）、value（右侧灰字）、extra（右侧放开关 / 角标 / 按钮）
		 *   arrow：右箭头；有 onClick 时默认出现（center、arrow=false、checked 时不出）
		 *   danger 红字；center 居中的操作行（「退出登录」）；disabled；divider=false 不画分隔线
		 *   size="lg"：两行大行（72 高、48 头像）；会话行用 ListItem 更省事
		 *   checked：单选行（role="radio" + aria-checked，选中时右边打勾）；传了 role / aria-* 以传进来的为准
		 *   action：右侧第二个点按区（{ icon, label, onClick, disabled, danger } 或元素）。这时整行的点按区是行底下一颗铺满的按钮，
		 *     action 是它的兄弟（不嵌套），各自接键盘：在 action 上按回车只触发 action
		 *   行里放了 Input variant="flush"、整行又不可点时：点行上别处就聚焦它，行标题当它的名字（aria-labelledby，自己有名字 / <label> 的不改）；
		 *   focusField：行里放的是普通输入框（Input / Textarea）也要点行聚焦时打开（只管聚焦，不改名字）
		 */
		const Cell = React.forwardRef(function Cell(props, ref) {
			const {
				icon,
				iconTile = true,
				avatar,
				title,
				desc,
				value,
				extra,
				arrow,
				danger,
				center,
				disabled,
				divider = true,
				size,
				checked,
				action,
				focusField,
				onClick,
				href,
				children,
				className,
				style,
				...rest
			} = props;
			const uid = (React.useId ? React.useId() : "") || "qum-cell";
			const titleId = uid + "-t";
			const descId = uid + "-d";
			const checkable = checked !== undefined && checked !== null;
			const clickable = !!(onClick || href) && !disabled;
			const showArrow = arrow != null ? !!arrow : clickable && !center && !checkable;
			const hasAction = action != null && action !== false;
			// 有 action 的可点行（onClick 或 href）：点按区是铺满的一颗按钮 / 链接（在内容下面），根元素不再可交互
			const split = hasAction && !!(press0(onClick, href, disabled) || (href && !disabled));
			const tag = href && !disabled && !split ? "a" : "div";
			// 传进来的 role / aria-checked / tabIndex / onKeyDown 优先（G5）；勾选行缺省 role="radio"
			const role = rest.role || (checkable ? "radio" : "button");
			const ariaChecked = rest["aria-checked"] !== undefined ? rest["aria-checked"] : checkable ? !!checked : undefined;
			const press = clickable && !href ? onClick : null;
			const keyDown = (e) => {
				if (rest.onKeyDown) rest.onKeyDown(e);
				if (!e.defaultPrevented && press) keyActivate(press)(e);
			};
			const a11y = split
				? { role: rest.role === "button" ? undefined : rest.role && rest.role !== "radio" && rest.role !== "checkbox" ? rest.role : undefined, "aria-checked": undefined }
				: press
				? { role, tabIndex: rest.tabIndex !== undefined ? rest.tabIndex : 0, onKeyDown: keyDown, onClick: press, "aria-checked": ariaChecked }
				: href
				? { href: disabled ? undefined : href, onClick: disabled ? undefined : onClick }
				: checkable
				? { role, "aria-checked": ariaChecked }
				: {};
			// 不可点的行里有 flush 输入框（或 focusField）：点行上别处（标题、空白）聚焦它（同 <label>）；按下时不让输入框先失焦
			const FIELD = focusField ? FIELD_ANY : FIELD_FLUSH;
			const fieldTap =
				!press && !href && !disabled
					? {
							onMouseDown: (e) => {
								if (rest.onMouseDown) rest.onMouseDown(e);
								const el = e.currentTarget;
								if (e.defaultPrevented || (e.target.closest && e.target.closest(OWN_TAP))) return;
								const f = el.querySelector(FIELD);
								if (f && document.activeElement === f) e.preventDefault();
							},
							onClick: (e) => {
								if (rest.onClick) rest.onClick(e);
								if (e.defaultPrevented || (e.target.closest && e.target.closest(OWN_TAP))) return;
								const f = e.currentTarget.querySelector(FIELD);
								if (!f || document.activeElement === f) return;
								f.focus();
								try {
									const n = f.value.length;
									f.setSelectionRange(n, n);
								} catch (err) {
									/* number 这类不支持选区 */
								}
							}
					  }
					: null;
			const hit = split
				? h(href ? "a" : "button", {
						type: href ? undefined : "button",
						href: href || undefined,
						className: "qum-cell-hit",
						role: rest.role || (checkable ? "radio" : undefined),
						"aria-checked": ariaChecked,
						"aria-label": rest["aria-label"],
						"aria-labelledby": rest["aria-label"] || title == null ? undefined : titleId,
						"aria-describedby": desc != null && desc !== false ? descId : undefined,
						onClick: href ? onClick : press
				  })
				: null;
			const cellCtx = useMemo(() => ({ titleId: title != null ? titleId : undefined }), [title != null, titleId]); // eslint-disable-line
			return h(
				tag,
				Object.assign({}, rest, a11y, fieldTap, {
					ref,
					className: cx("qum-cell", clickable && !split && "qum-press", className),
					style,
					"data-size": size === "lg" ? "lg" : undefined,
					"data-clickable": flag(clickable),
					"data-split": flag(split),
					"data-danger": flag(danger),
					"data-center": flag(center),
					"data-disabled": flag(disabled),
					"data-divider": divider ? undefined : "none",
					"aria-disabled": disabled ? true : undefined
				}),
				hit,
				avatar ? h("span", { className: "qum-cell-avatar" }, avatar) : icon ? h("span", { className: "qum-cell-icon", "data-tile": iconTile === "primary" ? "primary" : iconTile ? "" : undefined }, icon) : null,
				h(
					env.CellContext.Provider,
					{ value: cellCtx },
					h(
					"div",
					{ className: "qum-cell-body" },
					h(
						"div",
						{ className: "qum-cell-main" },
						title != null ? h("div", { id: titleId, className: "qum-cell-title" }, title) : null,
						desc != null && desc !== false ? h("div", { id: descId, className: "qum-cell-desc" }, desc) : null,
						children
					),
					value != null && value !== false ? h("span", { className: "qum-cell-value" }, value) : null,
					extra != null && extra !== false ? h("span", { className: "qum-cell-extra", "data-field": flag(React.isValidElement(extra) && extra.props && extra.props.variant === "flush") }, extra) : null,
					checkable && checked ? h(Icons.Check, { className: "qum-cell-check", width: 20, height: 20 }) : null,
					showArrow ? h(Icons.ChevronRight, { className: "qum-cell-arrow" }) : null,
					hasAction ? cellAction(action) : null
					)
				)
			);
		});

		/** 角标数字：99+。 */
		function countText(n) {
			return n > 99 ? "99+" : String(n);
		}

		/**
		 * 会话 / 文件这类两行大行（72 高、48 头像）：
		 *   avatar、title、time（标题右边灰字）、desc（第二行摘要）、badge（数字或节点，在摘要右边）、
		 *   muted（免打扰：数字角标变灰）、tag（摘要右边的小标签等任意节点）、onClick
		 * 就是 Cell size="lg" 的预设，分隔线从文字起点开始。
		 */
		const ListItem = React.forwardRef(function ListItem(props, ref) {
			const { avatar, title, time, desc, badge, muted, tag, onClick, disabled, divider, className, style, ...rest } = props;
			const badgeNode =
				typeof badge === "number" ? (badge > 0 ? h("span", { className: "qum-li-badge", "data-muted": flag(muted) }, countText(badge)) : null) : badge === true ? h("span", { className: "qum-li-badge", "data-dot": "", "data-muted": flag(muted) }) : badge || null;
			return h(
				Cell,
				Object.assign({}, rest, {
					ref,
					size: "lg",
					avatar,
					onClick,
					disabled,
					divider,
					arrow: false,
					className: cx("qum-li", className),
					style,
					title: h("span", { className: "qum-li-line" }, h("span", { className: "qum-li-title" }, title), time != null ? h("span", { className: "qum-li-time" }, time) : null),
					desc:
						desc != null || badgeNode || tag
							? h("span", { className: "qum-li-line" }, h("span", { className: "qum-li-desc" }, desc), tag || null, badgeNode)
							: null
				})
			);
		});

		/* ------------------------------------------------------------ SwipeRow */

		// 同一时间只开一行：开着的那行登记在这里；按到别处 / 页面滚动就收起。
		let openRow = null;
		let swallowTimer = 0;
		function swallowClick(e) {
			e.stopPropagation();
			e.preventDefault();
			document.removeEventListener("click", swallowClick, true);
			clearTimeout(swallowTimer);
		}
		function onDocDown(e) {
			if (!openRow || openRow.el.contains(e.target)) return;
			const row = openRow;
			row.close();
			// 按的是另一行：这一下只用来收起，不当点击（同 iOS）
			if (e.target.closest && e.target.closest(".qum-swipe-main")) {
				document.addEventListener("click", swallowClick, true);
				clearTimeout(swallowTimer);
				swallowTimer = setTimeout(() => document.removeEventListener("click", swallowClick, true), 700);
			}
		}
		function onDocScroll(e) {
			if (openRow && !(e.target && e.target.nodeType === 1 && openRow.el.contains(e.target))) openRow.close();
		}
		function bindDoc(on) {
			const f = on ? "addEventListener" : "removeEventListener";
			document[f]("pointerdown", onDocDown, true);
			document[f]("scroll", onDocScroll, true);
		}

		const ACT_MIN = 76;
		/**
		 * 左滑露出操作：<SwipeRow actions={[{ key, label, color: "muted"|"primary"|"danger", onClick }]}>行</SwipeRow>
		 *   fullSwipe：一直滑到底直接执行最后一个操作；默认最后一个是 danger 时开启。
		 *   onOpenChange(open)；disabled。按到别处、页面滚动、点操作后都会收起。
		 */
		function SwipeRow(props) {
			const { actions = [], fullSwipe, disabled, onOpenChange, children, className, style } = props;
			const t = useT();
			const rootRef = useRef(null);
			const mainRef = useRef(null);
			const actsRef = useRef(null);
			const s = useRef({ x: 0, base: 0, open: false, armed: false, dragged: false, widths: [], total: 0, timer: 0 }).current;
			const [open, setOpenState] = useState(false);
			const full = fullSwipe != null ? !!fullSwipe : actions.length > 0 && actions[actions.length - 1].color === "danger";
			const cb = useRef(onOpenChange);
			cb.current = onOpenChange;

			const measure = () => {
				const btns = actsRef.current ? Array.from(actsRef.current.children) : [];
				s.widths = btns.map((b) => Math.max(ACT_MIN, Math.ceil((b.firstChild ? b.firstChild.offsetWidth : 0) + 32)));
				s.total = s.widths.reduce((a, b) => a + b, 0);
				btns.forEach((b, i) => (b.style.flexGrow = String(s.widths[i])));
			};
			const apply = (x, anim) => {
				s.x = x;
				const main = mainRef.current;
				const acts = actsRef.current;
				if (!main || !acts) return;
				const tr = anim ? "320ms var(--qum-ease-sheet)" : "0s";
				main.style.transition = "transform " + tr;
				main.style.transform = x ? "translate3d(" + x + "px,0,0)" : "";
				acts.style.transition = "width " + tr;
				acts.style.width = Math.max(0, -x) + "px";
			};
			const setArmed = (on) => {
				if (on === s.armed) return;
				s.armed = on;
				if (rootRef.current) rootRef.current.toggleAttribute("data-armed", on);
				if (on) haptic("warning");
			};
			const setOpen = useCallback((on, anim = true) => {
				if (!s.total) measure();
				setArmed(false);
				apply(on ? -s.total : 0, anim);
				if (on !== s.open) {
					s.open = on;
					setOpenState(on);
					if (cb.current) cb.current(on);
				}
			}, []); // eslint-disable-line

			// 登记「开着的那行」
			useEffect(() => {
				if (!open) return undefined;
				if (openRow && openRow.el !== rootRef.current) openRow.close();
				const me = { el: rootRef.current, close: () => setOpen(false) };
				openRow = me;
				bindDoc(true);
				return () => {
					if (openRow === me) {
						openRow = null;
						bindDoc(false);
					}
				};
			}, [open, setOpen]);
			useEffect(() => () => clearTimeout(s.timer), []); // eslint-disable-line
			// 开着时操作变了（「置顶」→「取消置顶」）：重新量宽度，露出的宽度跟着变
			const actSig = actions.map((a) => (a.key != null ? a.key : "") + "|" + (typeof a.label === "string" ? a.label : "") + "|" + (a.color || "")).join(",");
			useLayoutEffect(() => {
				measure();
				if (s.open) apply(-s.total, true);
			}, [actSig]); // eslint-disable-line

			const trigger = (a) => {
				const w = rootRef.current ? rootRef.current.offsetWidth : 400;
				apply(-w, true);
				clearTimeout(s.timer);
				s.timer = setTimeout(() => {
					if (a.onClick) a.onClick();
					s.timer = setTimeout(() => setOpen(false, false), 200);
				}, 180);
			};

			useDrag(mainRef, {
				axis: "x",
				enabled: !disabled && actions.length > 0,
				onStart: () => {
					clearTimeout(s.timer);
					s.dragged = false;
					measure();
					s.base = s.x;
				},
				onMove: ({ dx }) => {
					s.dragged = true;
					const W = s.total;
					const rowW = rootRef.current ? rootRef.current.offsetWidth : 375;
					let x = s.base + dx;
					if (x > 0) x = rubber(x, 120);
					else if (-x > W) x = full ? Math.max(x, -rowW) : -(W + rubber(-x - W, 120));
					setArmed(full && -x > Math.max(W + 48, rowW * 0.6));
					apply(x, false);
				},
				onEnd: ({ vx, cancelled }) => {
					if (cancelled) {
						setOpen(s.open);
						return;
					}
					if (s.armed) {
						trigger(actions[actions.length - 1]);
						return;
					}
					let on;
					if (vx < -0.35) on = true;
					else if (vx > 0.35) on = false;
					else on = -s.x > s.total / 2;
					setOpen(on);
				}
			});

			return h(
				"div",
				{ ref: rootRef, className: cx("qum-swipe", className), style, "data-open": flag(open) },
				h(
					"div",
					{
						className: "qum-swipe-acts",
						ref: actsRef,
						role: "group",
						"aria-label": t("m.list.actions"),
						onFocus: () => {
							if (!s.open) setOpen(true);
						}
					},
					actions.map((a, i) =>
						h(
							"button",
							{
								key: a.key != null ? a.key : i,
								type: "button",
								className: "qum-swipe-act",
								"data-color": a.color || "muted",
								onClick: () => {
									clearTimeout(s.timer);
									if (a.onClick) a.onClick();
									setOpen(false);
								}
							},
							h("span", { className: "qum-swipe-label" }, a.icon || null, a.label)
						)
					)
				),
				h(
					"div",
					{
						className: "qum-swipe-main",
						ref: mainRef,
						onClickCapture: (e) => {
							if (s.dragged || s.open) {
								e.stopPropagation();
								e.preventDefault();
								s.dragged = false;
								if (s.open) setOpen(false);
							}
						}
					},
					children
				)
			);
		}

		/* ------------------------------------------------------------ PullRefresh */

		/** 下拉刷新的尺寸（同手机端 shell.jsx Scroll）。 */
		const PTR_SPACE = 72;
		const PTR_TRIGGER = 56;
		const PTR_HOLD = 48;
		const PTR_PULLED = 16;
		const PTR_REST_MS = 120;
		/** 松手后至少转这么久（请求太快也不会一闪而过） */
		const PTR_MIN_SPIN = 500;
		/** 转圈滑成勾 / 感叹号的时长；落定后停多久（失败停两倍）；收起（缩小淡出 + 滚回去）的时长 */
		const PTR_MORPH_MS = 520;
		const PTR_RESULT_MS = 380;
		const PTR_EXIT_MS = 340;
		/** 过了触发点再往下拉：每多 1px，笔画沿圈往前走多少（图标一直跟手） */
		const PTR_OVER = 2.6;

		/**
		 * 指示器是一条 SVG 路径：前面两圈（r=10，周长 L），后面接勾或感叹号的竖。露出路径上的哪一截（dasharray + dashoffset）就是它的样子：
		 * 拉的时候从左边起沿圈长出来；转的时候那一截在圈上跑、长短呼吸；有结果时头尾顺着路径滑出圆、滑进勾（成功，绿）或竖（失败，红，
		 * 底下的点再弹出来）。始终是同一笔，没有换元素的跳变。两条路径前两圈相同，有结果那一刻换路径看不出来。
		 */
		const PTR_LOOPS = "M4 14A10 10 0 1 1 24 14A10 10 0 1 1 4 14A10 10 0 1 1 24 14A10 10 0 1 1 4 14";
		const PTR_D_OK = PTR_LOOPS + "C4 10.5 6.5 12 9 14.5L12.5 18L19.5 10";
		const PTR_D_FAIL = PTR_LOOPS + "C4 9 14 3 14 8L14 15.2";
		const PTR_L = 2 * Math.PI * 10;
		const PTR_END_OK = Math.hypot(3.5, 3.5) + Math.hypot(7, 8);
		const PTR_END_FAIL = 7.2;
		const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
		const easeOut3 = (x) => 1 - Math.pow(1 - x, 3);
		const easeInOut3 = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

		/**
		 * 可滚动容器 + 下拉刷新。给 onRefresh（返回 Promise）才能下拉。
		 * 用的是浏览器自己的滚动：内容上面藏着一段 72 高的区（指示器在里面），平时停在它下面，往下拉就是把它滚出来，
		 * 完全跟手、不拦滑动。松手时露出 ≥ 56 且手指真拉过才刷新（停在露出 48 处）。
		 * 从下拉到收起是一个连着的动画（见上面 PTR_LOOPS）：拉 → 转 → 成功滑成绿勾 / 失败（抛错或返回 false）滑成红感叹号 →
		 * 停一下 → 缩小淡出，同时内容滚回顶上。收起途中手指按下就交给手指。
		 *   text：true 在图标旁边显示「下拉刷新 / 松开刷新 / 正在刷新 / 刷新完成 / 刷新失败」，或传 { pull, release, refreshing, done, failed } 自定义；默认只有图形。
		 *   disabled；其余 props（onScroll、style…）给滚动容器。ref 拿到滚动容器。
		 */
		const PullRefresh = React.forwardRef(function PullRefresh(props, fref) {
			const { onRefresh, disabled, text, safeBottom, children, className, style, ...rest } = props;
			const t = useT();
			const ref = useRef(null);
			const markRef = useRef(null);
			(env.c.usePageScroller || noopHook)(ref); // 在 nav 的 Page 里：大标题收起、细线、回到顶部都跟着这个滚动容器
			const [phase, setPhase] = useState("idle"); // idle | pull | armed | refreshing | done | failed
			const refresh = useRef(onRefresh);
			refresh.current = onRefresh;
			const enabled = !!onRefresh && !disabled;
			const showText = !!text;
			const textRef = useRef(showText);
			textRef.current = showText;

			const wasEnabled = useRef(false);
			useLayoutEffect(() => {
				if (ref.current && (enabled || wasEnabled.current)) ref.current.scrollTop = enabled ? PTR_SPACE : 0;
				wasEnabled.current = enabled;
			}, [enabled]);

			useEffect(() => {
				const el = ref.current;
				const mark = markRef.current;
				if (!enabled || !el || !mark) return undefined;
				const svg = mark.firstChild;
				const track = svg.querySelector(".qum-ptr-track");
				const stroke = svg.querySelector(".qum-ptr-stroke");
				const dot = svg.querySelector(".qum-ptr-dot");
				const zone = mark.parentNode;
				const total = { ok: 0, fail: 0 };
				const measure = (d) => {
					stroke.setAttribute("d", d);
					try {
						return stroke.getTotalLength() || 0;
					} catch (e) {
						return 0;
					}
				};
				total.fail = measure(PTR_D_FAIL) || PTR_L * 2 + 18;
				total.ok = measure(PTR_D_OK) || PTR_L * 2 + 22.9;
				let curD = "ok";

				let touching = false;
				let busy = false;
				let idle = 0;
				let startTop = PTR_SPACE;
				let armed = false;
				let pulling = false;
				let alive = true;
				// 指示器的动画：mode pull（跟着滚动画）| spin | result | exit；一个 rAF 循环推着走
				let mode = "pull";
				let raf = 0;
				let t0 = 0, resultAt = 0, exitAt = 0, exitFrom = 0;
				let result = null; // null 还没回来 | "ok" | "fail"
				let relS = 0, relLen = 0, curS = 0, curLen = 0, atS = 0, atLen = 0;
				const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

				const show = (s0, len, d) => {
					const tot = total[d];
					stroke.setAttribute("stroke-dasharray", Math.max(len, 0.01) + " " + (tot + 10));
					stroke.setAttribute("stroke-dashoffset", String(-s0));
					// 长度几乎为 0 时圆头线帽会画出一个点：藏起来
					stroke.style.visibility = len < 0.3 ? "hidden" : "";
				};
				const useD = (d) => {
					if (d === curD) return;
					curD = d;
					stroke.setAttribute("d", d === "ok" ? PTR_D_OK : PTR_D_FAIL);
				};
				// 露出多少（0–72）→ 指示器的位置：露出不到 48 时贴着内容顶上（露一截看一截），多了就待在露出那段的正中
				const place = (revealed, extra) => {
					mark.style.transform = "translateY(" + Math.min(0, 24 - revealed / 2) + "px)" + (extra || "");
				};
				const revealedNow = () => Math.max(0, PTR_SPACE - el.scrollTop);
				const reset = () => {
					mode = "pull";
					result = null;
					zone.removeAttribute("data-result");
					useD("ok");
					track.style.opacity = "";
					dot.style.transform = "scale(0)";
					svg.style.transform = "";
					svg.style.opacity = "0";
				};
				const drawPull = () => {
					const revealed = revealedNow();
					const p = clamp01(revealed / PTR_TRIGGER);
					curS = (Math.max(0, revealed - PTR_TRIGGER) * PTR_OVER) % PTR_L;
					curLen = p * 0.8 * PTR_L;
					show(curS, curLen, "ok");
					place(revealed);
					// 收完后先藏着（不在原地变回圆圈），下次真拉出来才显示
					svg.style.opacity = revealed > 0.5 ? "" : "0";
				};

				const frame = () => {
					raf = 0;
					if (!alive || mode === "pull") return;
					const tm = now();
					const revealed = revealedNow();
					let scale = 1, opacity = 1, shake = 0;
					if (mode === "spin") {
						const q = (tm - t0) / 1000;
						const breath = 0.5 + 0.5 * Math.cos(q * Math.PI * 1.4);
						curS = (relS + q * 1.15 * PTR_L + (1 - Math.cos(q * Math.PI * 1.4)) * 0.3 * PTR_L) % PTR_L;
						curLen = 0.15 * PTR_L + (relLen - 0.15 * PTR_L) * breath;
						show(curS, curLen, "ok");
						if (result && tm - t0 >= PTR_MIN_SPIN) {
							mode = "result";
							resultAt = tm;
							atS = curS;
							atLen = curLen;
							useD(result);
							haptic(result === "ok" ? "light" : "error");
							if (textRef.current) setPhase(result === "ok" ? "done" : "failed");
						}
					}
					if (mode === "result" || mode === "exit") {
						const tot = total[result];
						const end = result === "ok" ? PTR_END_OK : PTR_END_FAIL;
						const m = clamp01((tm - resultAt) / PTR_MORPH_MS);
						const e = easeInOut3(m);
						// 头先走、尾后跟：中途笔画被拉长，像甩出去再收进勾里
						const head = atS + atLen + (tot - atS - atLen) * e;
						const tail = atS + (tot - end - atS) * Math.pow(e, 1.6);
						show(tail, head - tail, result);
						track.style.opacity = String(1 - e);
						// 笔画头滑进勾 / 竖那一段了才换颜色（还在圈上时不变色）
						if (head >= tot - end) zone.setAttribute("data-result", result);
						const k = clamp01((tm - resultAt - PTR_MORPH_MS) / 260);
						if (result === "ok") {
							if (m >= 1) scale = 1 + 0.12 * Math.sin(k * Math.PI);
						} else {
							const d = clamp01((tm - resultAt - PTR_MORPH_MS * 0.8) / 200);
							dot.style.transform = "scale(" + (d < 1 ? easeOut3(d) * 1.25 - 0.25 * Math.sin(d * Math.PI) : 1) + ")";
							if (m >= 1) shake = Math.sin(k * Math.PI * 4) * 3 * (1 - k);
						}
						if (mode === "result" && tm - resultAt >= PTR_MORPH_MS + PTR_RESULT_MS * (result === "ok" ? 1 : 2)) {
							mode = "exit";
							exitAt = tm;
							exitFrom = el.scrollTop;
						}
					}
					if (mode === "exit") {
						// 勾 / 感叹号原样淡出（不缩、不变回圆圈），同时内容用同一条曲线滚回顶上
						const x = clamp01((tm - exitAt) / PTR_EXIT_MS);
						const q = easeOut3(x);
						opacity = Math.max(0, 1 - x * 1.6);
						el.scrollTop = exitFrom + (PTR_SPACE - exitFrom) * q;
						if (x >= 1) {
							finish();
							return;
						}
					}
					svg.style.transform = scale !== 1 || shake ? "translateX(" + shake + "px) scale(" + scale + ")" : "";
					svg.style.opacity = opacity !== 1 ? String(opacity) : "";
					place(revealed);
					raf = requestAnimationFrame(frame);
				};
				const kick = () => {
					if (!raf) raf = requestAnimationFrame(frame);
				};
				// 收完（或收的途中手指按下）：回到平常
				const finish = () => {
					if (raf) cancelAnimationFrame(raf);
					raf = 0;
					busy = false;
					el.removeAttribute("data-busy");
					reset();
					setPhase("idle");
					drawPull();
				};

				const arm = (on) => {
					if (on === armed) return;
					armed = on;
					el.toggleAttribute("data-armed", on);
					if (on) haptic("select");
					if (textRef.current) setPhase(on ? "armed" : pulling ? "pull" : "idle");
				};
				const pull = (on) => {
					if (on === pulling) return;
					pulling = on;
					el.toggleAttribute("data-pulling", on);
					if (textRef.current && !busy) setPhase(on ? (armed ? "armed" : "pull") : "idle");
				};
				const back = () => {
					if (!busy && !touching && el.scrollTop < PTR_SPACE) el.scrollTo({ top: PTR_SPACE, behavior: "smooth" });
				};
				const down = (e) => {
					// 第二根手指按下：还是同一次下拉，不重记起点
					if (touching && e.touches && e.touches.length > 1) return;
					touching = true;
					startTop = el.scrollTop;
					clearTimeout(idle);
					// 正在收：交给手指
					if (mode === "exit") finish();
				};
				const up = (e) => {
					// 还有手指在屏幕上：没松手
					if (e && e.touches && e.touches.length > 0) return;
					touching = false;
					arm(false);
					pull(false);
					if (busy) return;
					const pulled = startTop - el.scrollTop;
					if (PTR_SPACE - el.scrollTop < PTR_TRIGGER || pulled < PTR_PULLED) {
						back();
						return;
					}
					busy = true;
					el.setAttribute("data-busy", "");
					setPhase("refreshing");
					// 从松手那一刻的样子接着转
					mode = "spin";
					t0 = now();
					relS = curS;
					relLen = curLen;
					result = null;
					kick();
					el.scrollTo({ top: PTR_SPACE - PTR_HOLD, behavior: "smooth" });
					let p;
					try {
						p = Promise.resolve(refresh.current && refresh.current());
					} catch (err) {
						p = Promise.resolve(false);
					}
					p.then((v) => v !== false, () => false).then((ok) => {
						if (!alive || mode !== "spin") return;
						result = ok ? "ok" : "fail";
					});
				};
				const scrolled = () => {
					const top = el.scrollTop;
					if (mode === "pull" && top < PTR_SPACE) drawPull();
					pull(touching && top < PTR_SPACE - 1);
					arm(touching && !busy && PTR_SPACE - top >= PTR_TRIGGER && startTop - top >= PTR_PULLED);
					clearTimeout(idle);
					if (!touching && top < PTR_SPACE) idle = setTimeout(back, PTR_REST_MS);
				};
				reset();
				drawPull();
				el.addEventListener("touchstart", down, { passive: true });
				el.addEventListener("touchend", up, { passive: true });
				el.addEventListener("touchcancel", up, { passive: true });
				el.addEventListener("scroll", scrolled, { passive: true });
				// 挂上时还没尺寸（不在当前标签页）：一有尺寸就停到藏着的那段下面
				let visible = el.clientHeight > 0;
				const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
					const nowVisible = el.clientHeight > 0;
					if (nowVisible && !visible && !touching && !busy && el.scrollTop < PTR_SPACE) el.scrollTop = PTR_SPACE;
					visible = nowVisible;
				}) : null;
				if (ro) ro.observe(el);
				return () => {
					alive = false;
					if (ro) ro.disconnect();
					if (raf) cancelAnimationFrame(raf);
					clearTimeout(idle);
					el.removeAttribute("data-armed");
					el.removeAttribute("data-pulling");
					el.removeAttribute("data-busy");
					el.removeEventListener("touchstart", down);
					el.removeEventListener("touchend", up);
					el.removeEventListener("touchcancel", up);
					el.removeEventListener("scroll", scrolled);
				};
			}, [enabled]);

			const texts = typeof text === "object" && text ? text : {};
			const label =
				phase === "armed"
					? texts.release || t("m.list.release")
					: phase === "refreshing"
					? texts.refreshing || t("m.list.refreshing")
					: phase === "done"
					? texts.done || t("m.list.refreshed")
					: phase === "failed"
					? texts.failed || t("m.list.refreshFailed")
					: texts.pull || t("m.list.pull");
			return h(
				"div",
				Object.assign({}, rest, {
					ref: (el) => {
						ref.current = el;
						I.setRef(fref, el);
					},
					className: cx("qum-ptr", className),
					style,
					"data-ptr": flag(enabled),
					// 内容上面藏着的那段：页面「在顶上」时 scrollTop 是这个值（nav 的 Page / BackTop 读它）
					"data-scroll-origin": enabled ? PTR_SPACE : undefined,
					"data-refreshing": flag(phase === "refreshing"),
					"aria-busy": phase === "refreshing" || undefined
				}),
				enabled
					? h(
							"div",
							{ className: "qum-ptr-zone", "data-phase": phase },
							h(
								"span",
								{ className: "qum-ptr-mark", ref: markRef, "aria-hidden": true },
								h(
									"svg",
									{ viewBox: "0 0 28 28", width: 24, height: 24, fill: "none" },
									h("circle", { className: "qum-ptr-track", cx: 14, cy: 14, r: 10, stroke: "currentColor", strokeWidth: 2.5 }),
									h("path", { className: "qum-ptr-stroke", stroke: "currentColor", strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round" }),
									h("circle", { className: "qum-ptr-dot", cx: 14, cy: 19.6, r: 1.6, fill: "currentColor" })
								)
							),
							showText ? h("span", { className: "qum-ptr-text" }, label) : null,
							h("span", { className: "qum-list-sr", role: "status" }, phase === "refreshing" ? t("m.list.refreshing") : phase === "done" ? t("m.list.refreshed") : phase === "failed" ? t("m.list.refreshFailed") : "")
					  )
					: null,
				h("div", { className: "qum-ptr-body", "data-safe-bottom": flag(safeBottom) }, children)
			);
		});

		/* ------------------------------------------------------------ LoadMore / InfiniteScroll */

		/**
		 * 触底加载：放在列表最后。滚到离底部 offset（默认 300）以内时调 onLoad()（返回 Promise）；
		 * 加载完如果还在可见范围会接着加载。hasMore=false 显示「没有更多了」；onLoad 失败显示「加载失败，点击重试」。
		 * status 可受控："idle" | "loading" | "done" | "error"。doneText / 不想显示「没有更多了」传 doneText={null}。
		 */
		function LoadMore(props) {
			const { onLoad, hasMore = true, status, offset = 300, doneText, className, style } = props;
			const t = useT();
			const ref = useRef(null);
			const [inner, setInner] = useState("idle");
			const state = status || (!hasMore ? "done" : inner);
			const busy = useRef(false);
			const alive = useRef(true);
			useEffect(() => () => void (alive.current = false), []);
			const load = useRef(null);
			load.current = () => {
				if (busy.current || state !== "idle" || !onLoad) return;
				busy.current = true;
				setInner("loading");
				let p;
				try {
					p = Promise.resolve(onLoad());
				} catch (err) {
					p = Promise.reject(err);
				}
				p.then(
					() => {
						busy.current = false;
						if (alive.current) setInner("idle");
					},
					() => {
						busy.current = false;
						if (alive.current) setInner("error");
					}
				);
			};
			useEffect(() => {
				if (state !== "idle" || typeof IntersectionObserver === "undefined") return undefined;
				const el = ref.current;
				if (!el) return undefined;
				const io = new IntersectionObserver(
					(ents) => {
						if (ents.some((e) => e.isIntersecting)) load.current();
					},
					{ root: scrollParent(el), rootMargin: "0px 0px " + offset + "px 0px" }
				);
				io.observe(el);
				return () => io.disconnect();
			}, [state, offset]);
			let body;
			if (state === "done") body = doneText === null ? null : h("span", { className: "qum-loadmore-text" }, doneText || t("m.list.noMore"));
			else if (state === "error")
				body = h(
					"button",
					{
						type: "button",
						className: "qum-loadmore-retry",
						onClick: () => {
							if (status) {
								if (onLoad) onLoad();
								return;
							}
							setInner("idle");
						}
					},
					t("m.list.failed")
				);
			else body = h(React.Fragment, null, h(Spin, { size: 18 }), h("span", { className: "qum-loadmore-text" }, t("m.list.loading")));
			return h("div", { ref, className: cx("qum-loadmore", className), style, "data-state": state, "aria-live": "polite" }, body);
		}

		/* ------------------------------------------------------------ Card */

		/**
		 * 实色卡片（圆角 16，不带大阴影）。title / extra（标题右侧）/ footer；onClick 时整卡可点。padded=false 去掉内边距。
		 * tone：默认 --qu-surface（放在灰底页面 CellGroup.Page 里）；白底页面上用 "fill"（浅灰）或 "outline"（细边）。
		 */
		function Card(props) {
			const { title, extra, footer, onClick, padded = true, tone, children, className, style, ...rest } = props;
			const clickable = !!onClick;
			return h(
				"div",
				Object.assign({}, rest, clickable ? { role: "button", tabIndex: 0, onClick, onKeyDown: keyActivate(onClick) } : null, {
					className: cx("qum-card", clickable && "qum-press", className),
					style,
					"data-clickable": flag(clickable),
					"data-padded": flag(padded),
					"data-tone": tone
				}),
				title != null || extra != null ? h("div", { className: "qum-card-head" }, h("div", { className: "qum-card-title" }, title), extra != null ? h("div", { className: "qum-card-extra" }, extra) : null) : null,
				children != null ? h("div", { className: "qum-card-body" }, children) : null,
				footer != null ? h("div", { className: "qum-card-footer" }, footer) : null
			);
		}

		/* ------------------------------------------------------------ Collapse */

		const CollapseCtx = createContext(null);
		/**
		 * 折叠面板组：<Collapse accordion defaultValue={["a"]}><Collapse.Panel name="a" title="…">…</Collapse.Panel></Collapse>
		 * value / defaultValue / onChange 是打开的 name 数组（accordion 时也是数组，最多一个）。
		 * 也可以用 items: [{ name, title, desc, extra, content, disabled }]。外面套 CellGroup 就是插入式。
		 */
		function Collapse(props) {
			const { value, defaultValue = [], onChange, accordion, items, children, className, style } = props;
			const [open, setOpen] = I.useControllable(value, defaultValue, onChange);
			const keys = open || [];
			const ctx = useMemo(
				() => ({
					isOpen: (name) => keys.indexOf(name) >= 0,
					toggle: (name) => {
						const on = keys.indexOf(name) >= 0;
						setOpen(on ? keys.filter((k) => k !== name) : accordion ? [name] : keys.concat(name));
					}
				}),
				[keys, accordion, setOpen]
			);
			return h(
				CollapseCtx.Provider,
				{ value: ctx },
				h(
					"div",
					{ className: cx("qum-collapse", className), style },
					items ? items.map((it, i) => h(CollapsePanel, Object.assign({ key: it.name != null ? it.name : i, name: it.name != null ? it.name : i }, it), it.content)) : children
				)
			);
		}
		function CollapsePanel(props) {
			const { name, title, desc, extra, icon, disabled, children, className, style } = props;
			const ctx = useContext(CollapseCtx);
			const id = React.useId();
			const [solo, setSolo] = useState(!!props.defaultOpen);
			const open = ctx ? ctx.isOpen(name) : solo;
			const toggle = () => {
				if (disabled) return;
				if (ctx) ctx.toggle(name);
				else setSolo(!solo);
			};
			return h(
				"div",
				{ className: cx("qum-collapse-panel", className), style, "data-open": flag(open) },
				h(
					"button",
					{ type: "button", className: "qum-collapse-head qum-press", "aria-expanded": open, "aria-controls": id, disabled, onClick: toggle },
					icon ? h("span", { className: "qum-cell-icon", "data-tile": "" }, icon) : null,
					h("span", { className: "qum-collapse-main" }, h("span", { className: "qum-collapse-title" }, title), desc ? h("span", { className: "qum-collapse-desc" }, desc) : null),
					extra != null ? h("span", { className: "qum-collapse-extra" }, extra) : null,
					h(Icons.ChevronDown, { className: "qum-collapse-chev" })
				),
				h(
					"div",
					{ id, className: "qum-collapse-wrap", role: "region", "aria-hidden": !open, inert: open ? undefined : "" },
					h("div", { className: "qum-collapse-clip" }, h("div", { className: "qum-collapse-content" }, children))
				)
			);
		}
		Collapse.Panel = CollapsePanel;

		/* ------------------------------------------------------------ Grid */

		/** 宫格入口：columns（默认 4）、square（每格正方形）、gap（格间距，默认 0）。 */
		function Grid(props) {
			const { columns = 4, square, gap, children, className, style } = props;
			return h(
				"div",
				{ className: cx("qum-grid", className), "data-square": flag(square), style: Object.assign({ "--qum-grid-cols": columns, "--qum-grid-gap": gap != null ? gap + "px" : undefined }, style) },
				children
			);
		}
		/** 宫格一项：icon、text、badge（数字 / true 红点 / 节点）、iconTile（图标放在 44 的底块里）、onClick、disabled。 */
		function GridItem(props) {
			const { icon, text, badge, iconTile, onClick, disabled, children, className, style } = props;
			const clickable = !!onClick && !disabled;
			const badgeNode = typeof badge === "number" ? (badge > 0 ? h("span", { className: "qum-li-badge" }, countText(badge)) : null) : badge === true ? h("span", { className: "qum-li-badge", "data-dot": "" }) : badge || null;
			return h(
				clickable ? "button" : "div",
				{
					type: clickable ? "button" : undefined,
					className: cx("qum-grid-item", clickable && "qum-press", className),
					style,
					onClick: clickable ? onClick : undefined,
					"data-disabled": flag(disabled),
					"aria-disabled": disabled ? true : undefined
				},
				icon ? h("span", { className: "qum-grid-icon", "data-tile": flag(iconTile) }, icon, badgeNode ? h("span", { className: "qum-grid-badge" }, badgeNode) : null) : null,
				text != null ? h("span", { className: "qum-grid-text" }, text) : null,
				children
			);
		}
		Grid.Item = GridItem;

		/* ------------------------------------------------------------ Sticky */

		/**
		 * 吸顶：在最近的滚动容器里滚到 offsetTop 处停住。吸住时带 data-stuck（底部出细线），onChange(stuck)。
		 * 背景默认页面底色，放在灰底页面里传 style={{ background: … }} 或 className。
		 */
		function Sticky(props) {
			const { offsetTop = 0, zIndex, onChange, children, className, style } = props;
			const ref = useRef(null);
			const sentinel = useRef(null);
			const [stuck, setStuck] = useState(false);
			const cb = useRef(onChange);
			cb.current = onChange;
			useEffect(() => {
				const s = sentinel.current;
				if (!s || !ref.current || typeof IntersectionObserver === "undefined") return undefined;
				// 实际停的位置 = --qum-sticky-top（Page 的导航栏下面）+ offsetTop
				const stop = parseFloat(getComputedStyle(ref.current).top) || offsetTop;
				const io = new IntersectionObserver(
					(ents) => {
						const e = ents[ents.length - 1];
						const top = e.rootBounds ? e.rootBounds.top : 0;
						const on = !e.isIntersecting && e.boundingClientRect.top < top - 0.5;
						setStuck((prev) => {
							if (prev !== on && cb.current) cb.current(on);
							return on;
						});
					},
					{ root: scrollParent(s), rootMargin: -stop + "px 0px 0px 0px", threshold: [0, 1] }
				);
				io.observe(s);
				return () => io.disconnect();
			}, [offsetTop]);
			return h(
				React.Fragment,
				null,
				h("div", { ref: sentinel, className: "qum-sticky-sentinel", "aria-hidden": true }),
				h("div", { ref, className: cx("qum-sticky", className), "data-stuck": flag(stuck), style: Object.assign({ top: "calc(var(--qum-sticky-top, 0px) + " + offsetTop + "px)", zIndex }, style) }, children)
			);
		}

		/* ------------------------------------------------------------ VirtualList */

		/**
		 * 长列表：只渲染看得见的行（上下各多 overscan 行）。
		 *   items、renderItem(item, index)、itemKey(item, index)
		 *   itemHeight：数字或 (item, index) => 数字；dynamic 为 true 时它只是估计值，行渲染后按实际高度量
		 *   height：给了就自己滚（数字或 "100%" 撑满父元素）；不给就跟着最近的滚动容器（比如 PullRefresh）
		 * ref.scrollToIndex(index, align = "start" | "center" | "end")。
		 */
		const VirtualList = React.forwardRef(function VirtualList(props, fref) {
			const { items = [], renderItem, itemKey, itemHeight = 52, dynamic, height, overscan = 6, className, style, ...rest } = props;
			const own = height != null;
			const outerRef = useRef(null);
			const nullRef = useRef(null);
			// 撑满父元素（height 不是固定数字）时才登记成页面的滚动容器；固定高度的小列表不接管页面标题
			const fills = own && typeof height !== "number" && !/^\d+(\.\d+)?px$/.test(String(height));
			(env.c.usePageScroller || noopHook)(fills ? outerRef : nullRef);
			const listRef = useRef(null);
			const measured = useRef(new Map());
			const [ver, setVer] = useState(0);
			const [range, setRange] = useState([0, Math.min(items.length, 24)]);
			const n = items.length;
			const keyOf = (i) => (itemKey ? itemKey(items[i], i) : i);
			const keyRef = useRef(keyOf);
			keyRef.current = keyOf;

			const offsets = useMemo(() => {
				const off = new Float64Array(n + 1);
				const fn = typeof itemHeight === "function";
				for (let i = 0; i < n; i++) {
					let hgt = dynamic ? measured.current.get(keyOf(i)) : undefined;
					if (hgt == null) hgt = fn ? itemHeight(items[i], i) : itemHeight;
					off[i + 1] = off[i] + hgt;
				}
				return off;
			}, [items, itemHeight, dynamic, ver]); // eslint-disable-line
			const offRef = useRef(offsets);
			offRef.current = offsets;

			const scroller = useRef(null);
			const view = () => {
				const sc = scroller.current;
				const list = listRef.current;
				if (!list) return null;
				if (sc) {
					const top = own ? sc.scrollTop : sc.getBoundingClientRect().top - list.getBoundingClientRect().top;
					return { top, h: sc.clientHeight };
				}
				return { top: -list.getBoundingClientRect().top, h: window.innerHeight };
			};
			const find = (off, y) => {
				let lo = 0;
				let hi = off.length - 2;
				if (hi < 0) return 0;
				while (lo < hi) {
					const mid = (lo + hi + 1) >> 1;
					if (off[mid] <= y) lo = mid;
					else hi = mid - 1;
				}
				return lo;
			};
			const update = useCallback(() => {
				const v = view();
				if (!v) return;
				const off = offRef.current;
				const cnt = off.length - 1;
				const a = Math.max(0, find(off, v.top) - overscan);
				const b = Math.min(cnt, find(off, v.top + v.h) + 1 + overscan);
				setRange((p) => (p[0] === a && p[1] === b ? p : [a, b]));
			}, [overscan]); // eslint-disable-line

			useLayoutEffect(() => {
				scroller.current = own ? outerRef.current : scrollParent(listRef.current);
				const sc = scroller.current;
				const target = sc || window;
				target.addEventListener("scroll", update, { passive: true });
				let ro = null;
				if (sc && typeof ResizeObserver !== "undefined") {
					ro = new ResizeObserver(update);
					ro.observe(sc);
				}
				update();
				return () => {
					target.removeEventListener("scroll", update);
					if (ro) ro.disconnect();
				};
			}, [own, update]);
			useLayoutEffect(update, [offsets, update]);

			// 动态高度：量已渲染的行
			const rowObs = useRef(null);
			useLayoutEffect(() => {
				if (!dynamic || typeof ResizeObserver === "undefined") return undefined;
				const ro = new ResizeObserver((ents) => {
					let changed = false;
					let shift = 0;
					const v = view();
					for (const e of ents) {
						const el = e.target;
						const i = +el.getAttribute("data-index");
						if (!(i < offRef.current.length - 1)) continue;
						const k = keyRef.current(i);
						const hgt = el.offsetHeight;
						const old = measured.current.has(k) ? measured.current.get(k) : offRef.current[i + 1] - offRef.current[i];
						if (Math.abs(old - hgt) < 0.5) {
							measured.current.set(k, hgt);
							continue;
						}
						measured.current.set(k, hgt);
						changed = true;
						if (v && offRef.current[i + 1] <= v.top) shift += hgt - old; // 在视口上面的行变高 / 变矮：把滚动位置跟着挪，内容不跳
					}
					if (shift && scroller.current) scroller.current.scrollTop += shift;
					if (changed) setVer((x) => x + 1);
				});
				rowObs.current = ro;
				return () => {
					ro.disconnect();
					rowObs.current = null;
				};
			}, [dynamic]); // eslint-disable-line

			// 每次渲染后改成只量现在这些行（滚出去的行不再观察）
			useLayoutEffect(() => {
				const ro = rowObs.current;
				const list = listRef.current;
				if (!ro || !list) return;
				ro.disconnect();
				for (const el of list.children) ro.observe(el);
			});

			React.useImperativeHandle(
				fref,
				() => ({
					scrollToIndex(i, align) {
						const sc = scroller.current;
						const off = offRef.current;
						const idx = Math.max(0, Math.min(off.length - 2, i));
						const v = view();
						if (!v) return;
						const itemTop = off[idx];
						const itemH = off[idx + 1] - off[idx];
						let want = itemTop;
						if (align === "center") want = itemTop - (v.h - itemH) / 2;
						else if (align === "end") want = itemTop - v.h + itemH;
						const delta = want - v.top;
						if (sc) sc.scrollTop += delta;
						else window.scrollBy(0, delta);
					},
					get element() {
						return listRef.current;
					}
				}),
				[]
			);

			const rows = [];
			const fnH = typeof itemHeight === "function";
			for (let i = range[0]; i < Math.min(range[1], n); i++) {
				rows.push(
					h(
						"div",
						{
							key: keyOf(i),
							className: "qum-vlist-row",
							"data-index": i,
							style: { transform: "translateY(" + offsets[i] + "px)", height: dynamic ? undefined : fnH ? itemHeight(items[i], i) : itemHeight }
						},
						renderItem(items[i], i)
					)
				);
			}
			const list = h("div", { ref: listRef, className: "qum-vlist", style: { height: offsets[n] } }, rows);
			if (own) return h("div", Object.assign({}, rest, { ref: outerRef, className: cx("qum-vlist-scroll", className), style: Object.assign({ height }, style) }), list);
			return h("div", Object.assign({}, rest, { ref: outerRef, className: cx("qum-vlist-wrap", className), style }), list);
		});

		/* ------------------------------------------------------------ Divider */

		/** 分隔线；children 是线中间的文字（align: "center" | "left" | "right"）。dashed 虚线。 */
		function Divider(props) {
			const { children, align = "center", dashed, className, style } = props;
			const hasText = children != null && children !== false && children !== "";
			return h(
				"div",
				{ role: "separator", className: cx("qum-divider", className), style, "data-text": flag(hasText), "data-align": hasText ? align : undefined, "data-dashed": flag(dashed) },
				hasText ? h("span", { className: "qum-divider-text" }, children) : null
			);
		}

		return {
			CellGroup,
			Cell,
			ListItem,
			SwipeRow,
			PullRefresh,
			LoadMore,
			InfiniteScroll: LoadMore,
			Card,
			Collapse,
			Grid,
			Sticky,
			VirtualList,
			Divider
		};
	});
})(typeof globalThis !== "undefined" ? globalThis : this);
