/*
 * qiao-ui 移动端：反馈与弹层。
 *
 *   Sheet / SheetHeader     底部面板（抓手、标题、竖排按钮、下拉关闭、可叠加、半屏 / 全屏、跟随键盘）
 *   ActionSheet             操作菜单 / 删除确认（左对齐：顶部一句后果，危险项红字，取消单独一块居中）
 *   Dialog                  居中对话框（只用于必须打断的提示）
 *   Toast                   toast(message, opts) / dismissToast(id)，<ToastHost scope/> 放在 MobileRoot 里；anchor 贴着某个元素（输入框）上方
 *   showActionSheet / alert / confirm   命令式，返回 Promise；需要 MobileRoot 里有 <ModalHost scope/>
 *   FeedbackHost            = ToastHost + ModalHost，一个 MobileRoot 放一个
 *   Banner / NoticeBar      贴顶通栏；NoticeBar 一行，放不下就滚动
 *   Popover                 气泡菜单（导航栏「+」）
 *   LongPressMenu           长按菜单（按下的位置旁边弹出，空间不够改成底部菜单）
 *   Spinner / Skeleton / Progress / Empty / ErrorBlock / Result
 *
 * 弹层都通过 env.usePortal() 挂到最近的 MobileRoot，用 usePresence 播退场，用 useBack 接返回键。
 */
(function (root) {
	"use strict";

	root.qiaoMobileModule("feedback", (env) => {
		const { React, h, I, c, Icons, useT, usePresence, usePortal, useBack, useDrag, rubber, useKeyboard, haptic, LayerContext } = env;
		const { useState, useEffect, useLayoutEffect, useRef, useContext, Fragment } = React;
		const cx = I.cx;
		const flag = I.flag;

		env.ui.addDicts({
			zh: {
				"m.feedback.cancel": "取消",
				"m.feedback.done": "完成",
				"m.feedback.ok": "知道了",
				"m.feedback.confirm": "确定",
				"m.feedback.close": "关闭",
				"m.feedback.loading": "加载中",
				"m.feedback.retry": "重试",
				"m.feedback.menu": "菜单",
				"m.feedback.err.network": "网络连接失败",
				"m.feedback.err.network.desc": "检查网络后重试",
				"m.feedback.err.permission": "没有权限",
				"m.feedback.err.permission.desc": "请联系团队管理员",
				"m.feedback.err.notFound": "内容不存在",
				"m.feedback.err.notFound.desc": "可能已被删除",
				"m.feedback.err.generic": "出错了",
				"m.feedback.err.generic.desc": "请稍后再试"
			},
			en: {
				"m.feedback.cancel": "Cancel",
				"m.feedback.done": "Done",
				"m.feedback.ok": "OK",
				"m.feedback.confirm": "Confirm",
				"m.feedback.close": "Close",
				"m.feedback.loading": "Loading",
				"m.feedback.retry": "Retry",
				"m.feedback.menu": "Menu",
				"m.feedback.err.network": "Can't connect",
				"m.feedback.err.network.desc": "Check your network and retry",
				"m.feedback.err.permission": "No access",
				"m.feedback.err.permission.desc": "Ask your team admin",
				"m.feedback.err.notFound": "Not found",
				"m.feedback.err.notFound.desc": "It may have been deleted",
				"m.feedback.err.generic": "Something went wrong",
				"m.feedback.err.generic.desc": "Please try again later"
			}
		});

		/* ------------------------------------------------------------ 小工具 */

		const TONE_ICON = { ok: Icons.Ok, danger: Icons.Error, warn: Icons.Warn, info: Icons.Info };

		/** 元素 → 是不是 React 元素（不是 { label, onClick } 这种描述对象）。 */
		const isEl = (x) => React.isValidElement(x);

		/**
		 * 长按打开的菜单：松手那一下的 click（iOS 会真的发出来）可能落在菜单项或遮罩上。
		 * active 后要等一次新的按下（pointerdown）才认点击；键盘 / 读屏的 click（detail 为 0）照常。
		 */
		function useFreshPress(active, enabled) {
			const armed = useRef(!enabled);
			useEffect(() => {
				if (!enabled || !active) return undefined;
				armed.current = false;
				const arm = () => {
					armed.current = true;
				};
				document.addEventListener("pointerdown", arm, true);
				return () => document.removeEventListener("pointerdown", arm, true);
			}, [active, enabled]);
			return (e) => !enabled || armed.current || !e || e.detail === 0;
		}

		/** 弹层出现 / 消失后通知一次（afterClose：退场动画播完、已卸载）。 */
		function useAfterClose(mounted, afterClose) {
			const was = useRef(mounted);
			const cb = useRef(afterClose);
			cb.current = afterClose;
			useEffect(() => {
				if (mounted) was.current = true;
				else if (was.current) {
					was.current = false;
					if (cb.current) cb.current();
				}
			}, [mounted]);
		}

		/**
		 * 模态层的焦点：打开时把焦点移进去（[data-autofocus] 或面板本身），Tab 锁在最上面一层里；
		 * 关掉后还给原来的元素（原来是输入框就不还，免得把键盘又顶起来）。Esc / 返回键走 useBack。
		 */
		const focusStack = [];
		function useFocusLayer(active, ref, initial) {
			useEffect(() => {
				if (!active || typeof document === "undefined") return undefined;
				const token = {};
				focusStack.push(token);
				const prev = document.activeElement;
				const timer = setTimeout(() => {
					const el = ref.current;
					if (!el || el.contains(document.activeElement)) return;
					// initial：先给它（选择器 / ref / 元素，同桌面 Dialog 的 initialFocus），再 [data-autofocus]，再面板本身
					const want = typeof initial === "string" ? el.querySelector(initial) : initial && initial.current !== undefined ? initial.current : initial && initial.focus ? initial : null;
					const target = want || el.querySelector("[data-autofocus]") || el;
					try {
						target.focus({ preventScroll: true });
					} catch (e) {
						target.focus();
					}
				}, 0);
				const onKey = (e) => {
					if (e.key === "Tab" && focusStack[focusStack.length - 1] === token && ref.current) I.trapTab(e, ref.current);
				};
				document.addEventListener("keydown", onKey);
				return () => {
					clearTimeout(timer);
					document.removeEventListener("keydown", onKey);
					const i = focusStack.indexOf(token);
					if (i >= 0) focusStack.splice(i, 1);
					const typing = prev && prev.matches && prev.matches("input,textarea,select,[contenteditable]");
					if (prev && prev.focus && !typing && document.contains(prev)) {
						try {
							prev.focus({ preventScroll: true });
						} catch (e) {
							/* ignore */
						}
					}
				};
			}, [active]); // eslint-disable-line
		}

		/**
		 * keepSelection（不模态的面板用）：按在面板上不让系统把页面里选着的字点掉，也不抢焦点。
		 * 触摸按下（touchstart）和鼠标按下（mousedown）的默认动作会清选区、移焦点，这里拦掉（输入框、能滚的正文除外）；
		 * 触摸被拦后浏览器不再发 click，所以手指按下、抬起在同一处（没拖）时替它点一下按钮（click() 的 detail 是 0）。
		 */
		function useKeepSelection(on, ref) {
			useEffect(() => {
				const el = ref.current;
				if (!on || !el) return undefined;
				const field = (t) => t && t.closest && t.closest("input,textarea,select,[contenteditable]");
				const scrolls = (t) => {
					const b = t && t.closest && t.closest(".qum-sheet-body");
					return !!b && b.scrollHeight > b.clientHeight + 1;
				};
				const downs = new Map();
				let held = false;
				const onTouch = (e) => {
					held = false;
					if (field(e.target) || scrolls(e.target) || !e.cancelable) return;
					e.preventDefault();
					held = true;
				};
				const onMouse = (e) => {
					if (!field(e.target)) e.preventDefault();
				};
				const onDown = (e) => {
					if (e.pointerType !== "mouse") downs.set(e.pointerId, { x: e.clientX, y: e.clientY });
				};
				const onUp = (e) => {
					const d = downs.get(e.pointerId);
					downs.delete(e.pointerId);
					if (!d || !held || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10) return;
					const btn = e.target && e.target.closest && e.target.closest("button,[role=button],a[href]");
					if (btn && el.contains(btn) && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") btn.click();
				};
				const onCancel = (e) => downs.delete(e.pointerId);
				el.addEventListener("touchstart", onTouch, { passive: false });
				el.addEventListener("mousedown", onMouse);
				el.addEventListener("pointerdown", onDown);
				el.addEventListener("pointerup", onUp);
				el.addEventListener("pointercancel", onCancel);
				return () => {
					el.removeEventListener("touchstart", onTouch);
					el.removeEventListener("mousedown", onMouse);
					el.removeEventListener("pointerdown", onDown);
					el.removeEventListener("pointerup", onUp);
					el.removeEventListener("pointercancel", onCancel);
				};
			}, [on]); // eslint-disable-line
		}

		/** 菜单里上下键移动焦点。 */
		function menuKeys(e) {
			const items = Array.from(e.currentTarget.querySelectorAll('[role="menuitem"]:not([disabled]),[role="menuitemradio"]:not([disabled])'));
			if (!items.length) return;
			const i = items.indexOf(document.activeElement);
			const n = items.length;
			let next = -1;
			if (e.key === "ArrowDown") next = (i + 1) % n;
			else if (e.key === "ArrowUp") next = (i - 1 + n) % n;
			else if (e.key === "Home") next = 0;
			else if (e.key === "End") next = n - 1;
			if (next >= 0) {
				e.preventDefault();
				items[next].focus();
			}
		}

		/** 本模块内部的按钮（Empty、Result、Sheet 的 footer 描述对象用）。variant: primary | secondary | ghost | danger；size: lg | md | sm。 */
		function Btn(props) {
			const { variant = "secondary", size = "md", block, loading, disabled, className, children, onClick, autoFocus } = props;
			if (c.Button) return h(c.Button, { variant, size, block: !!block, loading, disabled, className, onClick, "data-autofocus": autoFocus ? "" : undefined }, children);
			return h(
				"button",
				{
					type: "button",
					className: cx("qum-fbtn", className),
					"data-variant": variant,
					"data-size": size,
					"data-block": flag(block),
					"data-autofocus": autoFocus ? "" : undefined,
					disabled: disabled || undefined,
					"aria-busy": loading || undefined,
					"aria-disabled": loading || undefined,
					onClick: loading ? undefined : onClick
				},
				loading ? h(Spinner, { size: "sm" }) : null,
				children
			);
		}
		/** 描述对象 { label, onClick, variant, disabled, loading } 或现成的元素 → 按钮。 */
		function actionButton(a, i, defaults) {
			if (a == null || a === false) return null;
			if (isEl(a)) return React.cloneElement(a, { key: a.key != null ? a.key : i });
			const d = defaults || {};
			return h(
				Btn,
				{
					key: a.key != null ? a.key : i,
					variant: a.variant || (a.danger ? "danger" : typeof d.variant === "function" ? d.variant(i) : d.variant),
					size: a.size || d.size,
					block: d.block,
					disabled: a.disabled,
					loading: a.loading,
					onClick: a.onClick
				},
				a.label
			);
		}

		/* ------------------------------------------------------------ Spinner */

		const SPIN_SIZE = { sm: 16, md: 22, lg: 32 };
		/**
		 * 全库唯一的转圈。size: "sm" 16 | "md" 22（默认）| "lg" 32 | 数字；颜色跟 currentColor（默认 --qu-muted）。
		 * children：旁边的文字（「加载中…」）；vertical：文字放在下面。
		 */
		function Spinner(props) {
			const t = useT();
			const { size = "md", label, children, vertical, className, style } = props;
			const px = typeof size === "number" ? size : SPIN_SIZE[size] || 22;
			const ring = h("span", {
				className: "qum-spinner",
				"data-size": typeof size === "string" ? size : undefined,
				style: { width: px, height: px, "--qum-spin-w": Math.max(2, Math.round(px / 10)) + "px" },
				"aria-hidden": children ? true : undefined,
				role: children ? undefined : "status",
				"aria-label": children ? undefined : label || t("m.feedback.loading")
			});
			if (!children) {
				if (!className && !style) return ring;
				return h("span", { className: cx("qum-spin-wrap", className), style }, ring);
			}
			return h("span", { className: cx("qum-spin-wrap", className), style, role: "status", "data-vertical": flag(vertical) }, ring, h("span", { className: "qum-spin-text" }, children));
		}

		/* ------------------------------------------------------------ Skeleton */

		/**
		 * 骨架。preset: "row"（头像 + 两行字，列表行）| "avatar" | "paragraph"（几行字）| "card"（图 + 两行）| 不填 = 一块。
		 * rows：row 预设重复几行 / paragraph 几行字。width / height / radius：单块尺寸。animated：闪光（默认开）。
		 */
		function Skeleton(props) {
			const { preset, rows, avatar = true, width, height, radius, animated = true, className, style } = props;
			const blk = (w, ht, r, key, extra) => h("i", { key, className: "qum-skel", style: Object.assign({ width: w, height: ht, borderRadius: r }, extra) });
			const common = { className: cx("qum-skel-box", className), style, "aria-hidden": true, "data-animated": flag(animated), "data-preset": preset };
			if (preset === "avatar") return h("span", common, blk(width || 40, height || width || 40, "50%"));
			if (preset === "row") {
				const n = rows || 1;
				const widths = [
					["45%", "80%"],
					["35%", "70%"],
					["52%", "86%"]
				];
				return h(
					"div",
					common,
					Array.from({ length: n }, (_, i) =>
						h(
							"div",
							{ key: i, className: "qum-skel-row" },
							avatar ? blk(44, 44, "50%") : null,
							h("div", { className: "qum-skel-lines" }, blk(widths[i % 3][0], 13, null, "a"), blk(widths[i % 3][1], 11, null, "b"))
						)
					)
				);
			}
			if (preset === "paragraph") {
				const n = rows || 3;
				return h(
					"div",
					Object.assign({}, common, { className: cx(common.className, "qum-skel-para") }),
					Array.from({ length: n }, (_, i) => blk(i === n - 1 && n > 1 ? "60%" : "100%", 12, null, i))
				);
			}
			if (preset === "card") {
				return h("div", Object.assign({}, common, { className: cx(common.className, "qum-skel-card") }), blk("100%", height || 140, "var(--qum-r-sm)"), blk("60%", 14, null, "t", { marginTop: 14 }), blk("85%", 11, null, "d", { marginTop: 8 }));
			}
			return h("span", common, blk(width || "100%", height || 12, radius));
		}

		/* ------------------------------------------------------------ Progress */

		/**
		 * 进度。type: "bar"（默认）| "circle"。value 不填 = 不确定进度（一直在动，减少动效时也会动）。
		 * tone: primary（默认）| ok | warn | danger。bar 的 size: "sm" 4 | "md" 6；circle 的 size 是直径（默认 40）。
		 * showValue：显示百分比（bar 在右边，circle 在中间）。
		 */
		function Progress(props) {
			const { type = "bar", value, max = 100, tone = "primary", size, showValue, className, style, "aria-label": ariaLabel, format } = props;
			const t = useT();
			const indeterminate = value == null;
			const pct = indeterminate ? 0 : Math.max(0, Math.min(100, (value / max) * 100));
			const text = indeterminate ? null : format ? format(pct) : Math.round(pct) + "%";
			const aria = {
				role: "progressbar",
				"aria-label": ariaLabel || (indeterminate ? t("m.feedback.loading") : undefined),
				"aria-valuemin": 0,
				"aria-valuemax": max,
				"aria-valuenow": indeterminate ? undefined : value,
				"aria-valuetext": text || undefined
			};
			if (type === "circle") {
				const d = typeof size === "number" ? size : 40;
				const sw = d >= 56 ? 5 : d >= 32 ? 4 : 3;
				const r = (d - sw) / 2;
				const len = 2 * Math.PI * r;
				return h(
					"div",
					Object.assign({ className: cx("qum-pcircle", className), style: Object.assign({ width: d, height: d }, style), "data-tone": tone, "data-indeterminate": flag(indeterminate) }, aria),
					h(
						"svg",
						{ viewBox: "0 0 " + d + " " + d, width: d, height: d, "aria-hidden": true },
						h("circle", { className: "qum-pcircle-track", cx: d / 2, cy: d / 2, r, strokeWidth: sw, fill: "none" }),
						h("circle", {
							className: "qum-pcircle-bar",
							cx: d / 2,
							cy: d / 2,
							r,
							strokeWidth: sw,
							fill: "none",
							strokeLinecap: "round",
							strokeDasharray: len,
							strokeDashoffset: indeterminate ? len * 0.72 : len * (1 - pct / 100),
							transform: "rotate(-90 " + d / 2 + " " + d / 2 + ")"
						})
					),
					showValue && text && d >= 40 ? h("span", { className: "qum-pcircle-text", style: { fontSize: Math.round(d * 0.26) } }, text) : null
				);
			}
			return h(
				"div",
				{ className: cx("qum-pbar-wrap", className), style },
				h(
					"div",
					Object.assign({ className: "qum-pbar", "data-tone": tone, "data-size": size === "sm" ? "sm" : "md", "data-indeterminate": flag(indeterminate) }, aria),
					h("div", { className: "qum-pbar-fill", style: indeterminate ? undefined : { width: pct + "%" } })
				),
				showValue && text ? h("span", { className: "qum-pbar-text", "aria-hidden": true }, text) : null
			);
		}

		/* ------------------------------------------------------------ Empty / ErrorBlock / Result */

		function bigIcon(Comp) {
			return h(Comp, { width: 30, height: 30, strokeWidth: 1.25 });
		}

		/**
		 * 空状态：图标块 64、标题、一句说明、一个按钮。
		 * icon：元素（默认文件图标）；action：{ label, onClick } 或元素。
		 */
		function Empty(props) {
			const { icon: ic, title, description, action, className, style, compact } = props;
			return h(
				"div",
				{ className: cx("qum-empty", className), style, "data-compact": flag(compact) },
				ic === false ? null : h("div", { className: "qum-empty-icon", "aria-hidden": true }, ic || bigIcon(Icons.File)),
				title ? h("div", { className: "qum-empty-title", role: "heading", "aria-level": 2 }, title) : null,
				description ? h("div", { className: "qum-empty-desc" }, description) : null,
				action ? h("div", { className: "qum-empty-action" }, actionButton(action, 0, { variant: "primary", size: "md" })) : null
			);
		}

		const ERROR_PRESETS = {
			network: { icon: Icons.WifiOff, title: "m.feedback.err.network", desc: "m.feedback.err.network.desc" },
			permission: { icon: Icons.Lock, title: "m.feedback.err.permission", desc: "m.feedback.err.permission.desc" },
			"not-found": { icon: Icons.Search, title: "m.feedback.err.notFound", desc: "m.feedback.err.notFound.desc" },
			generic: { icon: Icons.Warn, title: "m.feedback.err.generic", desc: "m.feedback.err.generic.desc" }
		};
		/**
		 * 出错：preset: "network" | "permission" | "not-found" | "generic"（默认）。
		 * 有 onRetry 时出「重试」按钮（retrying 时转圈）；action 可以换成别的按钮。title / description 可覆盖（description={false} 不要说明）。
		 */
		function ErrorBlock(props) {
			const t = useT();
			const { preset = "generic", title, description, onRetry, retrying, retryText, action, icon: ic, className, style, compact } = props;
			const p = ERROR_PRESETS[preset] || ERROR_PRESETS.generic;
			const act = action !== undefined ? action : onRetry ? { label: retryText || t("m.feedback.retry"), onClick: onRetry, loading: retrying, variant: "secondary" } : null;
			return h(Empty, {
				className: cx("qum-error", className),
				style,
				compact,
				icon: ic || bigIcon(p.icon),
				title: title || t(p.title),
				description: description === false ? null : description || t(p.desc),
				action: act
			});
		}

		const RESULT_ICONS = { success: Icons.Check, error: Icons.Close, waiting: Icons.Clock, info: Icons.Info };
		/**
		 * 结果整页：status: "success" | "error" | "waiting" | "info"；title、description；
		 * primary / secondary：{ label, onClick, loading } 或元素，竖排在底部（主按钮在上）。children：标题下的补充内容（订单信息等）。
		 */
		function Result(props) {
			const { status = "success", title, description, primary, secondary, icon: ic, children, className, style } = props;
			const Ic = RESULT_ICONS[status] || Icons.Info;
			return h(
				"div",
				{ className: cx("qum-result", className), style, "data-status": status },
				h(
					"div",
					{ className: "qum-result-main" },
					h("div", { className: "qum-result-icon", "aria-hidden": true }, ic || h(Ic, { width: 36, height: 36, strokeWidth: 1.6 })),
					title ? h("div", { className: "qum-result-title", role: "heading", "aria-level": 1 }, title) : null,
					description ? h("div", { className: "qum-result-desc" }, description) : null,
					children ? h("div", { className: "qum-result-extra" }, children) : null
				),
				primary || secondary
					? h("div", { className: "qum-result-foot" }, actionButton(primary, "p", { variant: "primary", size: "lg", block: true }), actionButton(secondary, "s", { variant: "ghost", size: "lg", block: true }))
					: null
			);
		}

		/* ------------------------------------------------------------ Banner / NoticeBar */

		function useClosable(props) {
			const [open, setOpen] = I.useControllable(props.open, props.defaultOpen !== undefined ? props.defaultOpen : true, props.onOpenChange);
			const close = () => {
				setOpen(false);
				if (props.onClose) props.onClose();
			};
			return [open, close];
		}
		function bannerParts(props, t, textNode) {
			const { tone = "warn", icon: ic, action, closable } = props;
			const Ic = TONE_ICON[tone];
			return [
				ic === false ? null : ic || (Ic ? h(Ic, { className: "qum-banner-icon", width: 18, height: 18 }) : null),
				textNode,
				action
					? isEl(action)
						? action
						: h("button", { type: "button", className: "qum-banner-action", onClick: action.onClick }, action.label)
					: null
			];
		}
		/**
		 * 贴顶通栏。tone: "warn"（默认）| "danger" | "ok" | "info" | "neutral"；icon（false 不要）；
		 * action：{ label, onClick } 或元素；closable：右边 ×（onClose）。open / defaultOpen / onOpenChange：受控 / 非受控显示。
		 */
		function Banner(props) {
			const t = useT();
			const ref = useRef(null);
			const [open, close] = useClosable(props);
			const pres = usePresence(open, ref);
			if (!pres.mounted) return null;
			const { tone = "warn", closable, children, className, style } = props;
			return h(
				"div",
				{ ref, className: cx("qum-banner", className), style, "data-tone": tone, "data-state": pres.state, role: props.role || "status" },
				...bannerParts(props, t, h("div", { className: "qum-banner-text" }, children)),
				closable ? h("button", { type: "button", className: "qum-banner-close", "aria-label": t("m.feedback.close"), onClick: close }, h(Icons.Close, { width: 16, height: 16 })) : null
			);
		}

		/**
		 * 一行通知条：和 Banner 一样的配色，只占一行；文字放不下时来回滚动（scrollable: "auto" 默认 | false），
		 * 减少动效时不滚、改成折行显示全文。speed：滚动速度 px/s（默认 40）。
		 */
		function NoticeBar(props) {
			const t = useT();
			const ref = useRef(null);
			const viewRef = useRef(null);
			const trackRef = useRef(null);
			const [open, close] = useClosable(props);
			const pres = usePresence(open, ref);
			const [dist, setDist] = useState(0);
			const { tone = "warn", closable, children, className, style, scrollable = "auto", speed = 40 } = props;
			useLayoutEffect(() => {
				const view = viewRef.current;
				const track = trackRef.current;
				if (!view || !track) return undefined;
				const measure = () => setDist(Math.max(0, Math.ceil(track.scrollWidth - view.clientWidth)));
				measure();
				if (typeof ResizeObserver !== "function") return undefined;
				const ro = new ResizeObserver(measure);
				ro.observe(view);
				ro.observe(track);
				return () => ro.disconnect();
			}, [pres.mounted, children]);
			if (!pres.mounted) return null;
			const marquee = scrollable !== false && dist > 4;
			// 关键帧：前 10% 停、中间 80% 滚到底、后 10% 停，再跳回开头
			const total = dist / Math.max(10, speed) / 0.8;
			return h(
				"div",
				{ ref, className: cx("qum-banner qum-notice", className), style, "data-tone": tone, "data-state": pres.state, role: props.role || "status" },
				...bannerParts(
					props,
					t,
					h(
						"div",
						{ ref: viewRef, className: "qum-notice-view", "data-marquee": flag(marquee) },
						h(
							"span",
							{
								ref: trackRef,
								className: "qum-notice-track",
								style: marquee ? { "--qum-nb-dist": -dist + "px", animationDuration: Math.max(3, total).toFixed(2) + "s" } : undefined
							},
							children
						)
					)
				),
				closable ? h("button", { type: "button", className: "qum-banner-close", "aria-label": t("m.feedback.close"), onClick: close }, h(Icons.Close, { width: 16, height: 16 })) : null
			);
		}

		/* ------------------------------------------------------------ Sheet */

		const CLOSE_PX = 110;
		const FLING_PX = 30;
		const FLING_SPEED = 0.5;

		/**
		 * 底部面板。
		 *   open, onClose：开关（下拉、点遮罩、返回键都调 onClose）
		 *   title, subtitle：居中标题和一句副标题；header：自定义顶栏（替换标题，比如 <SheetHeader 取消 / 标题 / 完成>）
		 *   children：正文（自己滚动）；padded：正文左右留 16
		 *   footer：竖排按钮，主按钮在上、撑满。元素数组，或 [{ label, onClick, variant, disabled, loading }]（第一项默认 primary，其余 ghost）
		 *   size："auto"（默认，跟内容，最高约 90%）| "half" | "full"
		 *   grabber（默认 true）、closeOnOverlay（默认 true）、dragToClose（默认 true）、afterClose（退场播完）
		 *   modal（默认 true）：false 时没有遮罩、不移焦点、不锁 Tab、下面的页面照常能点能滚（长按选字后的底部抽屉）
		 *   keepSelection：按在面板上不清页面里的系统选区、不抢焦点（按钮在手指抬起时触发），配 modal={false} 用
		 *   initialFocus：打开时先把焦点给谁（选择器 / ref / 元素），不给是 [data-autofocus] 或面板本身
		 */
		function Sheet(props) {
			const { open, onClose, afterClose } = props;
			const shown = I.useFrozen(!!open, props); // 退场时沿用打开时的标题、内容、按钮
			const panelRef = useRef(null);
			const pres = usePresence(open, panelRef);
			useAfterClose(pres.mounted, afterClose);
			useBack(open && !!onClose, () => {
				onClose();
				return true;
			});
			const closeOnOverlay = props.closeOnOverlay !== false;
			return h(
				Fragment,
				null,
				h(c.Overlay, { show: !!open && props.modal !== false, onClick: closeOnOverlay && onClose ? () => onClose() : undefined }),
				pres.mounted ? h(SheetPanel, Object.assign({}, shown, { open, panelRef, state: pres.state })) : null
			);
		}
		/**
		 * 手指按下的地方到正文（root）这一路上，有没有已经往下滚过的一层：正文里面再套一层自己滚的（定了高度的菜单、列表），
		 * 正文自己的 scrollTop 一直是 0，只看它会把「往下拉」当成收起面板，里面那层滚不回去（用户 12-04）。有就先让它滚，滚到顶才拉面板。
		 */
		function scrolledInside(target, root) {
			if (!root) return false;
			let el = target && target.nodeType === 1 ? target : target && target.parentElement;
			if (!el || !root.contains(el)) return root.scrollTop > 0;
			for (; el; el = el.parentElement) {
				if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight) return true;
				if (el === root) break;
			}
			return false;
		}
		function SheetPanel(props) {
			const { panelRef, state, onClose, title, subtitle, header, children, footer, size = "auto", grabber = true, dragToClose = true, padded, className, style, bodyClassName } = props;
			const portal = usePortal();
			const kb = useKeyboard();
			const topRef = useRef(null);
			const bodyRef = useRef(null);
			const titleId = React.useId ? React.useId() : undefined;
			const drag = useRef({ y: 0, crossed: false });
			const modal = props.modal !== false;
			useFocusLayer(state === "open" && modal, panelRef, props.initialFocus);
			useKeepSelection(!!props.keepSelection, panelRef);

			const canClose = () => dragToClose && !!onClose;
			const apply = (y, animate) => {
				const p = panelRef.current;
				if (!p) return;
				p.style.transition = animate ? "transform 320ms var(--qum-ease-sheet)" : "none";
				p.style.transform = y ? "translateY(" + y + "px)" : "";
			};
			const dragOpts = (fromBody) => ({
				axis: "y",
				onStart: (e) => {
					const p = panelRef.current;
					if (!p || p.getAttribute("data-state") === "closed") return false;
					if (e.target && e.target.closest && e.target.closest("input,textarea,select,[contenteditable],[data-no-drag]")) return false;
					if (fromBody && scrolledInside(e.target, bodyRef.current)) return false;
					drag.current = { y: 0, crossed: false };
					return undefined;
				},
				onMove: ({ dy }) => {
					let y;
					if (dy >= 0) y = dy;
					else if (fromBody) y = 0;
					else y = -rubber(-dy, 160) * 0.35;
					drag.current.y = y;
					const over = canClose() && y > CLOSE_PX;
					if (over !== drag.current.crossed) {
						drag.current.crossed = over;
						if (over) haptic("light");
					}
					apply(y, false);
				},
				onEnd: ({ vy }) => {
					const y = drag.current.y;
					if (canClose() && (y > CLOSE_PX || (vy > FLING_SPEED && y > FLING_PX))) {
						const p = panelRef.current;
						p.style.setProperty("--qum-sheet-drag", y + "px");
						p.style.transition = "";
						p.style.transform = "";
						onClose();
					} else apply(0, y !== 0);
				}
			});
			useDrag(topRef, dragOpts(false));
			useDrag(bodyRef, dragOpts(true));
			// 正文（连同手指下面套着的那层滚动）滚到顶时，手指往下拉交给面板（下拉关闭），往上推照常滚动；没到顶就先滚。手柄、标题那块（topRef）随时能拉。
			// Chromium 认 touch-action: pan-down；WebKit 不认，所以再用非被动 touchmove：一次手势开始时在顶部、第一下往下，
			// 这次手势剩下的 touchmove 都 preventDefault（不滚动，pointer 事件继续送给 useDrag）。
			useEffect(() => {
				const b = bodyRef.current;
				if (!b) return undefined;
				const sync = () => {
					b.style.touchAction = b.scrollTop <= 0 ? "pan-x pan-down" : "";
				};
				let touch = null;
				const onStart = (e) => {
					const tgt = e.target;
					const skip = tgt && tgt.closest && tgt.closest("input,textarea,select,[contenteditable],[data-no-drag]");
					touch = e.touches.length === 1 && !skip && !scrolledInside(tgt, b) ? { y: e.touches[0].clientY, x: e.touches[0].clientX, target: tgt, claim: null } : null;
				};
				const onMove = (e) => {
					if (!touch || e.touches.length !== 1) return;
					if (touch.claim === null) {
						const dy = e.touches[0].clientY - touch.y;
						const dx = e.touches[0].clientX - touch.x;
						if (Math.abs(dy) < 3 && Math.abs(dx) < 3) return;
						touch.claim = dy > 0 && Math.abs(dy) > Math.abs(dx) && !scrolledInside(touch.target, b);
					}
					if (touch.claim && e.cancelable) e.preventDefault();
				};
				const onEnd = () => {
					touch = null;
				};
				sync();
				b.addEventListener("scroll", sync, { passive: true });
				b.addEventListener("touchstart", onStart, { passive: true });
				b.addEventListener("touchmove", onMove, { passive: false });
				b.addEventListener("touchend", onEnd);
				b.addEventListener("touchcancel", onEnd);
				return () => {
					b.removeEventListener("scroll", sync);
					b.removeEventListener("touchstart", onStart);
					b.removeEventListener("touchmove", onMove);
					b.removeEventListener("touchend", onEnd);
					b.removeEventListener("touchcancel", onEnd);
				};
			}, []);
			useEffect(() => {
				if (state === "open" && panelRef.current) panelRef.current.style.removeProperty("--qum-sheet-drag");
			}, [state]); // eslint-disable-line
			// 跟着内容的面板（size="auto"）：正文变高变矮时面板高度过渡过去，不一下跳（用户 12-04：云电脑那一行少了「让云电脑现在休眠」，
			// 面板一帧里往下跳了 52px）。盯着正文里的那几块（不盯正文自己：面板定高时正文跟着变，ResizeObserver 会报循环）；
			// 内容高度变了，面板先定在「现在的高度 − 变化量」，下一帧过渡到现在的高度，播完放开（又跟着内容）。
			// 拖着、键盘开着、减少动态效果、面板顶到最高（正文要滚）时不动画。
			useEffect(() => {
				const p = panelRef.current;
				const b = bodyRef.current;
				if (!p || !b || size !== "auto" || typeof ResizeObserver !== "function") return undefined;
				const contentHeight = () => {
					const first = b.firstElementChild;
					const last = b.lastElementChild;
					return first && last ? last.getBoundingClientRect().bottom - first.getBoundingClientRect().top : 0;
				};
				let last = contentHeight();
				let timer = 0;
				const reduce = () =>
					document.documentElement.hasAttribute("data-reduce-motion") || (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
				const settle = () => {
					p.style.removeProperty("height");
					p.style.removeProperty("transition");
				};
				const ro = new ResizeObserver(() => {
					const now = contentHeight();
					const delta = now - last;
					last = now;
					if (Math.abs(delta) < 4 || p.getAttribute("data-state") !== "open" || p.hasAttribute("data-kb") || p.style.transform || reduce()) return;
					if (b.scrollHeight > b.clientHeight + 1) return;
					// 上一段还在过渡：从现在看到的高度接着走；不然从「现在 − 变化量」（变化前的高度）走。目标是放开定高后量到的高度
					const moving = !!p.style.height;
					const seen = p.getBoundingClientRect().height;
					p.style.transition = "none";
					p.style.removeProperty("height");
					const to = p.getBoundingClientRect().height;
					const from = moving ? seen : to - delta;
					p.style.height = from + "px";
					void p.offsetHeight;
					p.style.transition = "height 260ms var(--qum-ease-sheet)";
					p.style.height = to + "px";
					clearTimeout(timer);
					timer = setTimeout(settle, 300);
				});
				const watch = () => {
					ro.disconnect();
					for (const child of b.children) ro.observe(child);
				};
				watch();
				// 正文里的块换了（加、拿掉一整块）：重新盯，并按内容高度变化走一次
				const mo = new MutationObserver(() => watch());
				mo.observe(b, { childList: true });
				return () => {
					ro.disconnect();
					mo.disconnect();
					clearTimeout(timer);
				};
			}, [size]); // eslint-disable-line

			let foot = null;
			if (footer) {
				const list = Array.isArray(footer) ? footer : [footer];
				foot = h("div", { className: "qum-sheet-foot" }, list.map((a, i) => actionButton(a, i, { variant: (j) => (j === 0 ? "primary" : "ghost"), size: "lg", block: true })));
			}
			const head = header
				? header
				: title || subtitle
				? h("div", { className: "qum-sheet-head" }, title ? h("h2", { id: titleId, className: "qum-sheet-title" }, title) : null, subtitle ? h("div", { className: "qum-sheet-sub" }, subtitle) : null)
				: null;
			const kbOpen = !!kb.open;
			return portal(
				h(
					"div",
					{
						ref: panelRef,
						role: "dialog",
						"aria-modal": modal || undefined,
						"aria-labelledby": title && !header ? titleId : undefined,
						"aria-label": props["aria-label"],
						tabIndex: -1,
						className: cx("qum-sheet", className),
						"data-state": state,
						"data-modal": modal ? undefined : "false",
						"data-size": size,
						"data-kb": flag(kbOpen),
						inert: state === "closed" ? "" : undefined,
						style: Object.assign({ "--qum-kb": kb.height + "px" }, style)
					},
					h("div", { ref: topRef, className: "qum-sheet-top", "data-grabber": flag(grabber) }, grabber ? h("div", { className: "qum-sheet-grabber", "aria-hidden": true }) : null, head),
					h("div", { ref: bodyRef, className: cx("qum-sheet-body", bodyClassName), "data-padded": flag(padded) }, children),
					foot
				)
			);
		}

		/** 面板顶栏：左「取消」、中间标题、右「完成」（加粗）。 */
		function SheetHeader(props) {
			const t = useT();
			const { title, onCancel, onDone, cancelText, doneText, doneDisabled, doneLoading, className } = props;
			return h(
				"div",
				{ className: cx("qum-sheet-bar", className) },
				onCancel ? h("button", { type: "button", className: "qum-sheet-bar-btn", onClick: onCancel }, cancelText || t("m.feedback.cancel")) : h("span", { className: "qum-sheet-bar-gap" }),
				h("h2", { className: "qum-sheet-bar-title" }, title),
				onDone
					? h("button", { type: "button", className: "qum-sheet-bar-btn", "data-done": "", disabled: doneDisabled || undefined, "aria-busy": doneLoading || undefined, onClick: doneLoading ? undefined : onDone }, doneLoading ? h(Spinner, { size: "sm" }) : doneText || t("m.feedback.done"))
					: h("span", { className: "qum-sheet-bar-gap" })
			);
		}

		/* ------------------------------------------------------------ ActionSheet */

		/**
		 * 操作菜单 / 删除确认。
		 *   title、description：顶部（删除确认写一句后果）
		 *   actions：[{ key, label, danger, disabled, desc, icon, dot, onClick }] 或 "-"（分组线）；dot：图标右上角小红点；点了先调 onClick、onAction(key)，再 onClose("select")；
		 *     onClick 返回的恰好是 false（=== false）时不关（比如先把字换成「已复制」，自己过一会儿再关）；返回 undefined、Promise 等其他值照常关
		 *   cancelText：取消块的字（false 不要取消块）
		 *   onClose(reason)：reason "select" | "cancel"（取消块）| "outside"（点遮罩）| "escape"（返回键 / Esc）
		 *   modal / keepSelection：同 Sheet（不模态的底部菜单：不遮罩、不抢焦点、按着不清选区）
		 * 有危险项时打开会轻震（warning）。
		 */
		function ActionSheet(props) {
			const { open, onClose, afterClose } = props;
			const shown = I.useFrozen(!!open, props); // 退场时沿用打开时的标题、内容、按钮
			const panelRef = useRef(null);
			const pres = usePresence(open, panelRef);
			useAfterClose(pres.mounted, afterClose);
			useBack(open && !!onClose, () => {
				onClose("escape");
				return true;
			});
			const danger = (props.actions || []).some((a) => a && a.danger);
			useEffect(() => {
				if (open && danger) haptic("warning");
			}, [open]); // eslint-disable-line
			const fresh = useFreshPress(!!open, !!props.requireFreshPress);
			return h(
				Fragment,
				null,
				h(c.Overlay, { show: !!open && props.modal !== false, onClick: onClose ? (e) => fresh(e) && onClose("outside") : undefined }),
				pres.mounted ? h(ActionSheetPanel, Object.assign({}, shown, { open, panelRef, state: pres.state, fresh })) : null
			);
		}
		/** 菜单项里的 "-"（分组线）：开头、结尾、连着的不要。 */
		function asRows(actions) {
			const out = [];
			for (const a of actions) {
				if (!a) continue;
				if (a === "-") {
					if (out.length && out[out.length - 1] !== "-") out.push(a);
				} else out.push(a);
			}
			if (out[out.length - 1] === "-") out.pop();
			return out;
		}
		function ActionSheetPanel(props) {
			const t = useT();
			const { panelRef, state, title, description, actions = [], cancelText, onClose, onAction, className, style, fresh } = props;
			const portal = usePortal();
			const picked = useRef(false);
			const titleId = React.useId ? React.useId() : undefined;
			const modal = props.modal !== false;
			useFocusLayer(state === "open" && modal, panelRef);
			useKeepSelection(!!props.keepSelection, panelRef);
			useEffect(() => {
				if (state === "open") picked.current = false;
			}, [state]);
			const pick = (a, e) => {
				if (picked.current || a.disabled || state === "closed" || !fresh(e)) return;
				picked.current = true;
				if (a.danger) haptic("warning");
				const r = a.onClick ? a.onClick() : undefined;
				if (onAction) onAction(a.key);
				if (r === false) {
					picked.current = false;
					return;
				}
				if (onClose) onClose("select");
			};
			return portal(
				h(
					"div",
					{
						ref: panelRef,
						role: "dialog",
						"aria-modal": modal || undefined,
						"aria-labelledby": title ? titleId : undefined,
						"aria-label": title ? undefined : props["aria-label"] || t("m.feedback.menu"),
						tabIndex: -1,
						className: cx("qum-as", className),
						style,
						"data-state": state,
						"data-modal": modal ? undefined : "false",
						inert: state === "closed" ? "" : undefined
					},
					h(
						"div",
						{ className: "qum-as-block" },
						title || description
							? h("div", { className: "qum-as-head" }, title ? h("div", { id: titleId, className: "qum-as-title" }, title) : null, description ? h("div", { className: "qum-as-desc" }, description) : null)
							: null,
						asRows(actions).map((a, i) =>
							a === "-"
								? h("div", { key: "sep" + i, className: "qum-as-sep", role: "separator" })
								: h(
										"button",
										{
											key: a.key != null ? a.key : i,
											type: "button",
											className: "qum-as-item",
											"data-icon": flag(!!a.icon),
											"data-danger": flag(a.danger),
											disabled: a.disabled || undefined,
											onClick: (e) => pick(a, e)
										},
										h("span", { className: "qum-as-label" }, a.icon ? h("span", { className: "qum-as-icon", "aria-hidden": true, "data-dot": flag(a.dot) }, a.icon) : null, a.label),
										a.desc ? h("span", { className: "qum-as-sub" }, a.desc) : null
								  )
						)
					),
					cancelText === false
						? null
						: h("div", { className: "qum-as-block" }, h("button", { type: "button", className: "qum-as-item qum-as-cancel", onClick: (e) => onClose && fresh(e) && onClose("cancel") }, cancelText || t("m.feedback.cancel")))
				)
			);
		}

		/* ------------------------------------------------------------ Dialog */

		/**
		 * 居中对话框（288 宽，圆角 18），只用于必须打断的提示。role="alertdialog"。
		 *   title、content（或 children）
		 *   actions：[{ key, label, primary, danger, disabled, onClick }]；2 个并排，1 个或 3 个以上竖排；
		 *            onClick 返回 Promise 时按钮转圈、等它完成再关；返回 false 不关
		 *   onAction(key)、onClose；closeOnBack（默认 true：返回键 / Esc 调 onClose）；closeOnOverlay（默认 false）
		 */
		function Dialog(props) {
			const { open, onClose, afterClose, closeOnBack = true } = props;
			const shown = I.useFrozen(!!open, props); // 退场时沿用打开时的标题、内容、按钮
			const cardRef = useRef(null);
			const pres = usePresence(open, cardRef);
			useAfterClose(pres.mounted, afterClose);
			useBack(open, () => {
				if (closeOnBack && onClose) onClose();
				return true; // 不让返回键穿过对话框去退页面
			});
			return h(
				Fragment,
				null,
				h(c.Overlay, { show: !!open, onClick: props.closeOnOverlay && onClose ? () => onClose() : undefined }),
				pres.mounted ? h(DialogCard, Object.assign({}, shown, { open, cardRef, state: pres.state })) : null
			);
		}
		function DialogCard(props) {
			const { cardRef, state, title, content, children, actions = [], onAction, onClose, className, style } = props;
			const portal = usePortal();
			const [busy, setBusy] = useState(null);
			const done = useRef(false);
			const titleId = React.useId ? React.useId() : undefined;
			const descId = React.useId ? React.useId() : undefined;
			useFocusLayer(state === "open", cardRef);
			useEffect(() => {
				if (state === "open") done.current = false;
			}, [state]);
			const list = actions.filter(Boolean);
			const stacked = list.length !== 2;
			const run = async (a, key) => {
				if (done.current || busy != null || a.disabled) return;
				let r;
				if (a.onClick) {
					r = a.onClick();
					if (r && typeof r.then === "function") {
						setBusy(key);
						try {
							r = await r;
						} catch (e) {
							r = false;
						} finally {
							setBusy(null);
						}
					}
				}
				if (r === false) return;
				done.current = true;
				if (onAction) onAction(a.key);
				if (onClose) onClose();
			};
			const body = content != null ? content : children;
			return portal(
				h(
					"div",
					{
						ref: cardRef,
						role: "alertdialog",
						"aria-modal": true,
						"aria-labelledby": title ? titleId : undefined,
						"aria-describedby": body ? descId : undefined,
						tabIndex: -1,
						className: cx("qum-dialog", className),
						style,
						"data-state": state,
						inert: state === "closed" ? "" : undefined
					},
					title || body
						? h("div", { className: "qum-dialog-main" }, title ? h("h2", { id: titleId, className: "qum-dialog-title" }, title) : null, body ? h("div", { id: descId, className: "qum-dialog-content" }, body) : null)
						: null,
					list.length
						? h(
								"div",
								{ className: "qum-dialog-actions", "data-stacked": flag(stacked) },
								list.map((a, i) => {
									const key = a.key != null ? a.key : i;
									return h(
										"button",
										{
											key,
											type: "button",
											className: "qum-dialog-btn",
											"data-primary": flag(a.primary),
											"data-danger": flag(a.danger),
											"data-autofocus": a.primary && !a.danger ? "" : undefined,
											disabled: a.disabled || undefined,
											"aria-busy": busy === key || undefined,
											onClick: () => run(a, key)
										},
										busy === key ? h(Spinner, { size: "sm" }) : a.label
									);
								})
						  )
						: null
				)
			);
		}

		/* ------------------------------------------------------------ 命令式：showActionSheet / alert / confirm */

		const modalStore = { list: [], subs: new Set(), hosts: [], seq: 0 };
		const emitModals = () => modalStore.subs.forEach((f) => f());
		function pushModal(kind, opts, fallback) {
			return new Promise((resolve) => {
				const scope = opts.scope;
				if (!modalStore.hosts.some((x) => x.scope === scope)) {
					if (typeof console !== "undefined") console.warn("qiao-ui mobile: " + kind + " 需要 MobileRoot 里有 <ModalHost scope=" + JSON.stringify(scope) + "/>（或 <FeedbackHost/>）");
					resolve(fallback);
					return;
				}
				modalStore.list = modalStore.list.concat([{ id: ++modalStore.seq, kind, opts, resolve, open: true, fallback }]);
				emitModals();
			});
		}
		function settleModal(id, value) {
			const item = modalStore.list.find((x) => x.id === id);
			if (!item || !item.open) return;
			item.resolve(value);
			modalStore.list = modalStore.list.map((x) => (x.id === id ? Object.assign({}, x, { open: false }) : x));
			emitModals();
		}
		function removeModal(id) {
			modalStore.list = modalStore.list.filter((x) => x.id !== id);
			emitModals();
		}
		/** 命令式操作菜单：resolve 选中项的 key，取消 / 点遮罩 / 返回键 resolve null。opts 同 ActionSheet，外加 scope。 */
		function showActionSheet(opts) {
			return pushModal("sheet", opts || {}, null);
		}
		/** 命令式提示：alert("标题") 或 alert({ title, content, okText, scope })；点「知道了」后 resolve。 */
		function alert(opts) {
			const o = typeof opts === "string" ? { title: opts } : opts || {};
			return pushModal("alert", o, undefined);
		}
		/** 命令式确认：confirm({ title, content, okText, cancelText, danger, scope }) → Promise<boolean>。删除确认优先用 showActionSheet。 */
		function confirm(opts) {
			const o = typeof opts === "string" ? { title: opts } : opts || {};
			return pushModal("confirm", o, false);
		}

		/** 放在 MobileRoot 里，显示 showActionSheet / alert / confirm（只显示 scope 相同的；同一 scope 只有第一个 host 生效）。 */
		function ModalHost(props) {
			const t = useT();
			const scope = props.scope;
			const [, force] = useState(0);
			const token = useRef(null);
			if (!token.current) token.current = { scope };
			token.current.scope = scope;
			useEffect(() => {
				const f = () => force((x) => x + 1);
				modalStore.subs.add(f);
				modalStore.hosts.push(token.current);
				emitModals();
				return () => {
					modalStore.subs.delete(f);
					const i = modalStore.hosts.indexOf(token.current);
					if (i >= 0) modalStore.hosts.splice(i, 1);
					emitModals();
				};
			}, []);
			const mine = modalStore.hosts.find((x) => x.scope === scope) === token.current;
			if (!mine) return null;
			return h(
				Fragment,
				null,
				modalStore.list
					.filter((x) => x.opts.scope === scope)
					.map((x) => {
						const o = x.opts;
						const common = { key: x.id, open: x.open, afterClose: () => removeModal(x.id) };
						if (x.kind === "sheet")
							return h(
								ActionSheet,
								Object.assign({}, o, common, {
									onAction: (key) => settleModal(x.id, key === undefined ? null : key),
									onClose: () => settleModal(x.id, null)
								})
							);
						const actions =
							x.kind === "alert"
								? [{ key: "ok", label: o.okText || t("m.feedback.ok"), primary: true }]
								: [
										{ key: "cancel", label: o.cancelText || t("m.feedback.cancel") },
										{ key: "ok", label: o.okText || t("m.feedback.confirm"), primary: true, danger: !!o.danger }
								  ];
						return h(Dialog, {
							key: x.id,
							open: x.open,
							afterClose: common.afterClose,
							title: o.title,
							content: o.content,
							actions,
							closeOnBack: o.closeOnBack !== false,
							onAction: (key) => settleModal(x.id, x.kind === "alert" ? undefined : key === "ok"),
							onClose: () => settleModal(x.id, x.fallback)
						});
					})
			);
		}

		/* ------------------------------------------------------------ Toast */

		const toastStore = { list: [], subs: new Set(), seq: 0 };
		const emitToasts = () => toastStore.subs.forEach((f) => f(toastStore.list));
		/**
		 * toast(message, { tone, icon, action: { label, onClick }, duration, loading, mask, scope }) → id
		 *   tone: "neutral"（默认）| "ok" | "danger" | "warn" | "info"
		 *   普通 toast 同一 scope 同时只显示一条（新的顶掉旧的）；默认 2s，带 action 4s。
		 *   loading：居中方块 + 转圈，挡住下面的点按（mask 再加一层遮罩），默认不自动消失，用 dismissToast(id) 关。
		 *   anchor：元素或 ref——贴着它显示（默认在它上方 gap = 12px，比如输入框上面）；placement: "top" | "bottom"（相对 anchor）。
		 *   不给时用 ToastHost 的 anchor；都没有就是离底部 offset 的老位置。
		 */
		function toast(message, opts) {
			const o = opts || {};
			const id = ++toastStore.seq;
			const loading = !!o.loading;
			const item = { id, message, tone: o.tone || "neutral", icon: o.icon, action: o.action, loading, mask: !!o.mask, scope: o.scope, anchor: o.anchor || null, placement: o.placement, gap: o.gap, leaving: false, timer: 0 };
			toastStore.list = toastStore.list
				.map((x) => {
					if (x.scope === item.scope && x.loading === loading && !x.leaving) {
						clearTimeout(x.timer);
						return Object.assign({}, x, { leaving: true });
					}
					return x;
				})
				.concat([item]);
			const dur = o.duration != null ? o.duration : loading ? 0 : o.action ? 4000 : 2000;
			if (dur > 0) item.timer = setTimeout(() => dismissToast(id), dur);
			if (item.tone === "danger") haptic("error");
			else if (item.tone === "warn") haptic("warning");
			emitToasts();
			return id;
		}
		/** 关掉一条 toast（播完退场再移除）。 */
		function dismissToast(id) {
			let hit = false;
			toastStore.list = toastStore.list.map((x) => {
				if (x.id === id && !x.leaving) {
					hit = true;
					clearTimeout(x.timer);
					return Object.assign({}, x, { leaving: true });
				}
				return x;
			});
			if (hit) emitToasts();
		}
		function removeToast(id) {
			toastStore.list = toastStore.list.filter((x) => x.id !== id);
			emitToasts();
		}
		/**
		 * 贴着 anchor 的位置（相对弹层容器，px）：placement "top"（默认）→ { bottom }，toast 底边在 anchor 上沿往上 gap；
		 * "bottom" → { top }，在 anchor 下沿往下 gap。
		 */
		function anchoredToastOffset(anchorRect, layerRect, placement, gap) {
			const g = gap == null ? 12 : gap;
			if (placement === "bottom") return { top: Math.max(0, Math.round(anchorRect.bottom - layerRect.top + g)) };
			return { bottom: Math.max(0, Math.round(layerRect.bottom - anchorRect.top + g)) };
		}
		const anchorEl = (a) => (a && a.getBoundingClientRect ? a : a && a.current && a.current.getBoundingClientRect ? a.current : null);
		/** 量不到 anchor（ref 还空着、元素不在页面上、display:none 量出 0×0）：按没有 anchor 显示（老位置），不藏着。 */
		const NO_ANCHOR = { fallback: true };
		function measureAnchor(anchor, layer, placement, gap) {
			const a = anchorEl(anchor);
			if (!a || a.isConnected === false || !layer) return NO_ANCHOR;
			const r = a.getBoundingClientRect();
			if (!r || (!r.width && !r.height)) return NO_ANCHOR;
			return anchoredToastOffset(r, layer.getBoundingClientRect(), placement, gap);
		}
		/**
		 * 跟着 anchor 走（尺寸变了、滚动、窗口 / 键盘变化）。返回 null：ref 已经绑上、还没量（只藏这一帧）；
		 * { fallback: true }：量不到，按普通 toast 显示；否则 { top } / { bottom }。
		 */
		function useAnchoredOffset(anchor, layer, placement, gap) {
			const [pos, setPos] = useState(null);
			// anchor 是 ref 时它指的元素会变（晚一点才挂上、换了一个输入框）：每次提交后看一眼，变了就重新量、重新盯
			const [el, setEl] = useState(() => anchorEl(anchor));
			useLayoutEffect(() => {
				const now = anchorEl(anchor);
				if (now !== el) setEl(now);
			});
			useLayoutEffect(() => {
				if (!anchor) return undefined;
				let frame = 0;
				const place = () => {
					const next = measureAnchor(anchor, layer, placement, gap);
					setPos((p) => (p && p.top === next.top && p.bottom === next.bottom && p.fallback === next.fallback ? p : next));
				};
				place();
				if (typeof window === "undefined") return undefined;
				const later = () => {
					cancelAnimationFrame(frame);
					frame = requestAnimationFrame(place);
				};
				const a = el;
				const ro = typeof ResizeObserver === "function" && a ? new ResizeObserver(later) : null;
				if (ro) {
					ro.observe(a);
					if (layer) ro.observe(layer);
				}
				const vv = window.visualViewport;
				window.addEventListener("resize", later);
				window.addEventListener("scroll", later, true);
				window.addEventListener("qiao:keyboard", later);
				if (vv) vv.addEventListener("resize", later);
				return () => {
					cancelAnimationFrame(frame);
					if (ro) ro.disconnect();
					window.removeEventListener("resize", later);
					window.removeEventListener("scroll", later, true);
					window.removeEventListener("qiao:keyboard", later);
					if (vv) vv.removeEventListener("resize", later);
				};
			}, [anchor, el, layer, placement, gap]);
			if (!anchor) return null;
			// ref 空着（这一页没有输入框）：不用等量，直接按普通 toast
			if (!pos && !anchorEl(anchor)) return NO_ANCHOR;
			return pos;
		}
		function ToastItem(props) {
			const t = useT();
			const { item, layer, hostAnchor, hostGap } = props;
			const ref = useRef(null);
			const anchor = item.loading ? null : item.anchor || hostAnchor || null;
			const placed = useAnchoredOffset(anchor, layer, item.placement === "bottom" ? "bottom" : "top", item.gap != null ? item.gap : hostGap);
			const pres = usePresence(!item.leaving, ref);
			useEffect(() => {
				if (!pres.mounted) removeToast(item.id);
			}, [pres.mounted]); // eslint-disable-line
			if (!pres.mounted) return null;
			const closed = pres.state === "closed";
			if (item.loading) {
				return h(
					"div",
					{ ref, className: "qum-toast-block", "data-mask": flag(item.mask), "data-state": pres.state, inert: closed ? "" : undefined },
					h(
						"div",
						{ className: "qum-toast-loading", role: "status" },
						h(Spinner, { size: "lg", label: item.message || t("m.feedback.loading") }),
						item.message ? h("span", { className: "qum-toast-text", "aria-hidden": true }, item.message) : null
					)
				);
			}
			const Ic = item.icon !== undefined ? null : TONE_ICON[item.tone];
			const anchored = !!anchor && !(placed && placed.fallback);
			const slotStyle = !anchored ? undefined : placed ? (placed.top != null ? { top: placed.top, bottom: "auto" } : { bottom: placed.bottom }) : { visibility: "hidden" };
			return h(
				"div",
				{ ref, className: "qum-toast-slot", "data-state": pres.state, "data-anchored": anchored ? (item.placement === "bottom" ? "bottom" : "top") : undefined, style: slotStyle, inert: closed ? "" : undefined },
				h(
					"div",
					{ className: "qum-toast", "data-tone": item.tone, "data-action": item.action ? "" : undefined, role: item.tone === "danger" ? "alert" : "status" },
					item.icon ? h("span", { className: "qum-toast-icon", "aria-hidden": true }, item.icon) : Ic ? h(Ic, { className: "qum-toast-icon", width: 18, height: 18 }) : null,
					h("span", { className: "qum-toast-text" }, item.message),
					item.action
						? h(
								"button",
								{
									type: "button",
									className: "qum-toast-action",
									onClick: () => {
										// 离场中（已被顶掉 / 到时）不再响应，防止连点两次撤销
										const cur = toastStore.list.find((x) => x.id === item.id);
										if (!cur || cur.leaving) return;
										dismissToast(item.id);
										if (item.action.onClick) item.action.onClick();
									}
								},
								item.action.label
						  )
						: null
				)
			);
		}
		/**
		 * 放在 MobileRoot 里，显示 scope 相同的 toast（不传 scope 的配不传的）。
		 * offset：普通 toast 离底部的距离（默认 calc(var(--qum-safe-bottom) + 84px，高过带 lg 按钮的底栏)，也可以在外层设 --qum-toast-offset）。
		 * anchor（元素或 ref）/ gap：这个宿主的 toast 默认都贴在它上方（聊天页传输入框），单条 toast 的 anchor 优先。
		 */
		function ToastHost(props) {
			const layer = useContext(LayerContext);
			const portal = usePortal();
			const [list, setList] = useState(toastStore.list);
			useEffect(() => {
				toastStore.subs.add(setList);
				setList(toastStore.list);
				return () => toastStore.subs.delete(setList);
			}, []);
			if (!layer) return null;
			const scope = props.scope;
			const offset = props.offset;
			return portal(
				h(
					"div",
					{ className: "qum-toasts", "aria-live": "polite", style: offset != null ? { "--qum-toast-offset": typeof offset === "number" ? offset + "px" : offset } : undefined },
					list.filter((x) => x.scope === scope).map((x) => h(ToastItem, { key: x.id, item: x, layer, hostAnchor: props.anchor, hostGap: props.gap }))
				)
			);
		}

		/** ToastHost + ModalHost，一个 MobileRoot 放一个。 */
		function FeedbackHost(props) {
			return h(Fragment, null, h(ModalHost, { scope: props.scope }), h(ToastHost, { scope: props.scope, offset: props.offset, anchor: props.anchor, gap: props.gap }));
		}

		/* ------------------------------------------------------------ 气泡菜单（Popover / LongPressMenu 共用） */

		function MenuItems(props) {
			const { actions, onPick } = props;
			return actions.filter(Boolean).map((a, i) =>
				h(
					"button",
					{
						key: a.key != null ? a.key : i,
						type: "button",
						// checked（true / false）：单选菜单，选中的那项尾部打勾；不给就是普通菜单项
						role: a.checked === undefined ? "menuitem" : "menuitemradio",
						"aria-checked": a.checked === undefined ? undefined : !!a.checked,
						className: "qum-menu-item",
						"data-danger": flag(a.danger),
						disabled: a.disabled || undefined,
						onClick: (e) => onPick(a, e)
					},
					a.icon ? h("span", { className: "qum-menu-icon", "aria-hidden": true }, a.icon) : null,
					h("span", { className: "qum-menu-label" }, a.label),
					a.checked ? h(Icons.Check, { className: "qum-menu-check", "aria-hidden": true }) : null
				)
			);
		}

		/** 把气泡放进 layer 容器（坐标相对容器）；放不下就翻到另一边。point：{ x, y }（相对容器）或 anchorRect。 */
		function placeBubble(layerEl, pop, target, prefer, align) {
			const lr = layerEl.getBoundingClientRect();
			const W = lr.width;
			const H = lr.height;
			const cs = getComputedStyle(layerEl);
			const safeTop = parseFloat(cs.getPropertyValue("--qum-safe-top")) || 0;
			const safeBottom = parseFloat(cs.getPropertyValue("--qum-safe-bottom")) || 0;
			const pw = pop.offsetWidth;
			const ph = pop.offsetHeight;
			const gap = 8;
			const maxY = H - safeBottom - 6;
			const r = target.rect
				? { top: target.rect.top - lr.top, bottom: target.rect.bottom - lr.top, cx: target.rect.left - lr.left + target.rect.width / 2, l: target.rect.left - lr.left, r: target.rect.right - lr.left }
				: { top: target.y - lr.top, bottom: target.y - lr.top, cx: target.x - lr.left, l: target.x - lr.left, r: target.x - lr.left };
			// 往上弹也不压页面顶栏（App #36：列表第一行长按，菜单盖到顶栏上、贴着状态栏）：锚点上方、在屏幕里的顶栏，最低的那条底边算上界。
			// 锚点就在顶栏里（顶栏按钮的气泡）时那条顶栏不算
			let barBottom = 0;
			if (typeof document !== "undefined") {
				for (const bar of document.querySelectorAll(".qum-navbar-bar")) {
					const b = bar.getBoundingClientRect();
					if (b.width === 0 || b.height === 0 || b.right <= lr.left || b.left >= lr.right) continue;
					const bottom = b.bottom - lr.top;
					if (bottom <= r.top && bottom > barBottom) barBottom = bottom;
				}
			}
			const minY = Math.max(safeTop, barBottom) + 6;
			const roomBelow = maxY - (r.bottom + gap);
			const roomAbove = r.top - gap - minY;
			let side = prefer === "top" ? (roomAbove >= ph ? "top" : roomBelow >= ph ? "bottom" : null) : roomBelow >= ph ? "bottom" : roomAbove >= ph ? "top" : null;
			if (!side) return null;
			const top = side === "bottom" ? r.bottom + gap : r.top - gap - ph;
			// align：center 居中对锚点（默认）；start 左边和锚点左边齐；end 右边和锚点右边齐（顶栏右上角的钮）
			const want = align === "end" ? r.r - pw : align === "start" ? r.l : r.cx - pw / 2;
			const left = Math.min(Math.max(8, want), W - pw - 8);
			const arrow = Math.min(Math.max(16, r.cx - left), pw - 16);
			return { top, left, side, arrow };
		}

		function Bubble(props) {
			const { state, popRef, pos, label, actions, onPick, children, className, arrow = true } = props;
			return h(
				"div",
				{
					ref: popRef,
					role: actions ? "menu" : "dialog",
					"aria-label": label,
					className: cx("qum-bubble", className),
					"data-state": state,
					"data-side": pos ? pos.side : undefined,
					"data-arrow": flag(arrow),
					inert: state === "closed" ? "" : undefined,
					tabIndex: -1,
					onKeyDown: actions ? menuKeys : undefined,
					style: pos ? { top: pos.top, left: pos.left, "--qum-arrow-x": pos.arrow + "px", transformOrigin: pos.arrow + "px " + (pos.side === "bottom" ? "0" : "100%") } : { top: -9999, left: -9999, visibility: "hidden" }
				},
				// 项多时在里面这层滚（气泡本身不能 overflow，不然小箭头被裁掉）
				actions ? h("div", { className: "qum-menu-scroll" }, h(MenuItems, { actions, onPick })) : children
			);
		}

		/* ------------------------------------------------------------ Popover */

		/**
		 * 气泡菜单：贴着锚点弹出（默认在下面，放不下翻到上面），带小箭头。
		 *   trigger：触发元素（点它开关，自动加 aria-expanded）；或者用 anchorRef 自己管 open
		 *   open / defaultOpen / onOpenChange；actions：[{ key, label, icon, danger, disabled, onClick }]；onAction(key)
		 *   children：不用 actions 时放自定义内容；placement："bottom"（默认）| "top"
		 *   align："center"（默认，居中对锚点）| "start" | "end"（右边和锚点右边齐，顶栏右上角用）；arrow：false 不画小箭头
		 *   actions 里给 checked（true / false）是单选菜单：选中项尾部打勾；项多时气泡里面滚
		 * 点外面、按返回键、选了一项都会关。
		 */
		function Popover(props) {
			const t = useT();
			const { trigger, anchorRef: extAnchor, actions, onAction, children, placement = "bottom", align = "center", arrow = true, className, label } = props;
			const [open, setOpen] = I.useControllable(props.open, props.defaultOpen || false, props.onOpenChange);
			const innerAnchor = useRef(null);
			const anchorRef = extAnchor || innerAnchor;
			const popRef = useRef(null);
			const pres = usePresence(!!open, popRef);
			const close = () => {
				setOpen(false);
				if (props.onClose) props.onClose();
			};
			useBack(!!open, () => {
				close();
				return true;
			});
			const pick = (a) => {
				if (a.disabled) return;
				close();
				if (a.onClick) a.onClick();
				if (onAction) onAction(a.key);
			};
			let trig = null;
			if (trigger && isEl(trigger)) {
				trig = React.cloneElement(trigger, {
					ref: (el) => {
						innerAnchor.current = el;
						I.setRef(trigger.ref, el);
					},
					"aria-haspopup": actions ? "menu" : "dialog",
					"aria-expanded": !!open,
					onClick: (e) => {
						if (trigger.props.onClick) trigger.props.onClick(e);
						setOpen(!open);
					}
				});
			}
			return h(
				Fragment,
				null,
				trig,
				pres.mounted ? h(PopoverLayer, { state: pres.state, popRef, anchorRef, placement, align, arrow, actions, onPick: pick, close, className, label: label || t("m.feedback.menu") }, children) : null
			);
		}
		function PopoverLayer(props) {
			const { state, popRef, anchorRef, placement, align, arrow, actions, onPick, close, className, label, children } = props;
			const portal = usePortal();
			const layer = useContext(LayerContext);
			const [pos, setPos] = useState(null);
			useFocusLayer(state === "open", popRef);
			// 打开时量一次；开着时窗口 / 软键盘变了、页面滚了、锚点或气泡尺寸变了都重新放（下一帧，合并成一次）
			const place = () => {
				const a = anchorRef.current;
				const p = popRef.current;
				if (!a || !p || !layer || !a.isConnected) return;
				const r = { rect: a.getBoundingClientRect() };
				const next = placeBubble(layer, p, r, placement === "top" ? "top" : "bottom", align) || placeBubble(layer, p, r, "bottom", align) || { top: 8, left: 8, side: "bottom", arrow: 16 };
				setPos((o) => (o && o.top === next.top && o.left === next.left && o.side === next.side && o.arrow === next.arrow ? o : next));
			};
			useLayoutEffect(place, [layer]); // eslint-disable-line
			useEffect(() => {
				if (state !== "open" || typeof window === "undefined") return undefined;
				let frame = 0;
				const later = () => {
					cancelAnimationFrame(frame);
					frame = requestAnimationFrame(place);
				};
				later();
				const vv = window.visualViewport;
				const ro = typeof ResizeObserver === "function" ? new ResizeObserver(later) : null;
				if (ro) {
					if (anchorRef.current) ro.observe(anchorRef.current);
					if (popRef.current) ro.observe(popRef.current);
				}
				window.addEventListener("resize", later);
				window.addEventListener("scroll", later, true);
				window.addEventListener("qiao:keyboard", later);
				if (vv) vv.addEventListener("resize", later);
				return () => {
					cancelAnimationFrame(frame);
					if (ro) ro.disconnect();
					window.removeEventListener("resize", later);
					window.removeEventListener("scroll", later, true);
					window.removeEventListener("qiao:keyboard", later);
					if (vv) vv.removeEventListener("resize", later);
				};
			}, [state, layer]); // eslint-disable-line
			return portal(
				h(
					"div",
					{ className: "qum-pop-layer", "data-state": state },
					h("div", {
						className: "qum-pop-catch",
						"aria-hidden": true,
						// 关在 click 上（不是 pointerdown）：这一下点击被遮挡层接住，不会落到下面的元素；退场期间遮挡层也照样接
						onClick: () => state === "open" && close()
					}),
					h(Bubble, { state, popRef, pos, label, actions, onPick, className, arrow }, children)
				)
			);
		}

		/* ------------------------------------------------------------ LongPressMenu */

		/**
		 * 长按菜单：包住内容，长按（或右键）在按下的位置旁边弹出气泡菜单（先试上方，再试下方）；上下都放不下时改成底部操作菜单。
		 *   actions：[{ key, label, icon, danger, disabled, onClick }]；onAction(key)；onOpenChange(open)
		 *   disabled；as：外层标签（默认 div）；内容按住时外层带 data-held
		 */
		function LongPressMenu(props) {
			const { actions = [], onAction, onOpenChange, disabled, as = "div", className, style, children, mode: forceMode, label, rootProps } = props;
			const t = useT();
			const [held, setHeld] = useState(null); // { x, y, mode }
			const [open, setOpenState] = useState(false);
			const openRef = useRef(false);
			const setOpen = (v) => {
				if (openRef.current === v) return;
				openRef.current = v;
				setOpenState(v);
				if (onOpenChange) onOpenChange(v);
			};
			const start = (pt) => {
				if (disabled || !actions.length) return;
				setHeld({ x: pt.x, y: pt.y, mode: forceMode || null, n: (held ? held.n : 0) + 1 });
				setOpen(true);
			};
			const lp = env.useLongPress((pt) => start(pt));
			const close = () => setOpen(false);
			const pick = (a) => {
				if (a.disabled) return;
				close();
				if (a.onClick) a.onClick();
				if (onAction) onAction(a.key);
			};
			// rootProps：再放到外层元素上的属性（data-*、id、事件）；同名事件和长按的都调，className / style 用上面那两个
			const rp = rootProps || {};
			const both = Object.assign({}, lp);
			for (const k in rp) {
				if (k === "className" || k === "style") continue;
				if (/^on[A-Z]/.test(k) && typeof rp[k] === "function" && typeof lp[k] === "function") {
					const fa = rp[k];
					const fb = lp[k];
					both[k] = (e) => {
						fa(e);
						fb(e);
					};
				} else if (!(k in both)) both[k] = rp[k];
			}
			const wrapper = h(
				as,
				Object.assign(both, {
					className: cx("qum-lpm", className),
					style,
					"data-held": flag(open),
					onContextMenu: (e) => {
						if (rp.onContextMenu) rp.onContextMenu(e);
						e.preventDefault();
						if (!open) start({ x: e.clientX, y: e.clientY });
					},
					onKeyDown: (e) => {
						if (rp.onKeyDown) rp.onKeyDown(e);
						if ((e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && !open) {
							e.preventDefault();
							const r = e.currentTarget.getBoundingClientRect();
							start({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
						}
					}
				}),
				children
			);
			const drawer = held && held.mode === "drawer";
			return h(
				Fragment,
				null,
				wrapper,
				drawer
					? h(c.ActionSheet, {
							open,
							onClose: close,
							actions: actions.map((a, i) => (a ? Object.assign({}, a, { key: i, onClick: undefined }) : a)),
							onAction: (i) => actions[i] && pick(actions[i]),
							requireFreshPress: true,
							afterClose: () => setHeld(null)
					  })
					: held
					? h(LongPressBubble, {
							key: held.n,
							open,
							point: held,
							actions,
							pick,
							close,
							label: label || t("m.feedback.menu"),
							toDrawer: () => setHeld(Object.assign({}, held, { mode: "drawer" })),
							afterClose: () => setHeld((cur) => (cur && cur.mode !== "drawer" ? null : cur))
					  })
					: null
			);
		}
		function LongPressBubble(props) {
			const { open, point, actions, pick, close, label, toDrawer, afterClose } = props;
			const popRef = useRef(null);
			const pres = usePresence(open, popRef);
			useAfterClose(pres.mounted, afterClose);
			useBack(open, () => {
				close();
				return true;
			});
			if (!pres.mounted) return null;
			return h(LongPressLayer, { state: pres.state, popRef, point, actions, pick, close, label, toDrawer });
		}
		function LongPressLayer(props) {
			const { state, popRef, point, actions, pick, close, label, toDrawer } = props;
			const portal = usePortal();
			const fresh = useFreshPress(state === "open", true);
			const layer = useContext(LayerContext);
			const [pos, setPos] = useState(null);
			useFocusLayer(state === "open" && !!pos, popRef);
			useLayoutEffect(() => {
				const p = popRef.current;
				if (!p || !layer) return;
				// 手指在下面会挡住，先试上方
				const got = placeBubble(layer, p, { x: point.x, y: point.y - 12 }, "top") || placeBubble(layer, p, { x: point.x, y: point.y + 12 }, "bottom");
				if (got) setPos(got);
				else toDrawer();
			}, [layer]); // eslint-disable-line
			return portal(
				h(
					"div",
					{ className: "qum-pop-layer", "data-state": state },
					h("div", {
						className: "qum-pop-catch",
						"aria-hidden": true,
						onClick: (e) => state === "open" && fresh(e) && close()
					}),
					h(Bubble, { state, popRef, pos, label, actions, onPick: (a, e) => fresh(e) && pick(a), className: "qum-lpm-menu", arrow: false })
				)
			);
		}

		return {
			Sheet,
			SheetHeader,
			ActionSheet,
			showActionSheet,
			Dialog,
			alert,
			confirm,
			ModalHost,
			toast,
			dismissToast,
			anchoredToastOffset,
			ToastHost,
			FeedbackHost,
			Banner,
			NoticeBar,
			Popover,
			LongPressMenu,
			Spinner,
			Skeleton,
			Progress,
			Empty,
			ErrorBlock,
			Result
		};
	});

	/* ------------------------------------------------------------ 桌面库的手机模式（单独一个模块，G11） */

	/**
	 * 手机 App 里用到的桌面组件（ui.Dialog / ConfirmDialog / Drawer / ActionSheet / Dropdown 的底部菜单 / Tooltip）
	 * 打开手机模式后直接画成移动端的 Sheet / ActionSheet，不再靠宿主的 CSS 换皮：
	 *   m.enablePhoneMode()            全局打开（手机 App 启动时调一次；enablePhoneMode(false) 关）
	 *   h(m.PhoneMode, { on }, 子树)   只对一棵子树打开 / 关掉（优先于全局）
	 * 不在 MobileRoot 里画的桌面组件（插件页）会自己在 <body> 上挂一层 MobileRoot（.qum-bridge-root）放弹层。
	 */
	root.qiaoMobileModule("phone", function (env) {
		const { React, ReactDOM, h, ui, I, c } = env;
		const { useContext, useState, useEffect } = React;

		/** 弹层挂载点：在 MobileRoot 里就用它；不在（桌面组件画在插件页里）就在 body 上临时挂一层，关上并播完退场后拿掉。 */
		function BridgeRoot(props) {
			const layer = useContext(env.LayerContext);
			const [keep, setKeep] = useState(!!props.active);
			useEffect(() => {
				if (props.active) {
					setKeep(true);
					return undefined;
				}
				const timer = setTimeout(() => setKeep(false), 600);
				return () => clearTimeout(timer);
			}, [props.active]);
			if (layer) return props.children;
			if ((!props.active && !keep) || typeof document === "undefined") return null;
			return ReactDOM.createPortal(h(c.MobileRoot, { className: "qum-bridge-root" }, props.children), document.body);
		}

		/** 桌面的 footer（一排 Button）放进面板底部：一行平分。 */
		function bridgeFoot(footer) {
			return footer ? [h("div", { key: "foot", className: "qum-bridge-foot" }, footer)] : undefined;
		}

		/** 桌面的 width（数字 px 或 CSS 长度）→ 面板最宽这么多、居中（手机竖屏上一般撑满，横屏 / 平板上不会铺满一整条）。 */
		function maxWidth(width) {
			if (width == null || width === "") return undefined;
			return { maxWidth: typeof width === "number" ? width + "px" : width, marginLeft: "auto", marginRight: "auto" };
		}

		/** ui.Dialog（和用它的 ConfirmDialog）→ 底部 Sheet：标题、正文（左右留 16）、footer 一行；cover 放在正文最上面；width 当最宽，initialFocus 照用。 */
		function PhoneDialog(p) {
			return h(
				BridgeRoot,
				{ active: !!p.open },
				h(
					c.Sheet,
					{ open: !!p.open, onClose: p.onClose, title: p.title, "aria-label": p["aria-label"], className: I.cx("qum-bridge-sheet", p.className), style: maxWidth(p.width), initialFocus: p.initialFocus, padded: true, footer: bridgeFoot(p.footer) },
					p.cover ? h("div", { className: I.cx("qum-bridge-cover", p.coverClassName), style: p.coverStyle }, p.cover) : null,
					p.children
				)
			);
		}

		/** ui.Drawer → 底部 Sheet（不管 side，手机上一律从底部出）。 */
		function PhoneDrawer(p) {
			return h(
				BridgeRoot,
				{ active: !!p.open },
				h(c.Sheet, { open: !!p.open, onClose: p.onClose, title: p.title, className: I.cx("qum-bridge-sheet", p.className), initialFocus: p.initialFocus, padded: true, footer: bridgeFoot(p.footer) }, p.children)
			);
		}

		/** 移动端 ActionSheet 画得了的项：普通的一行（图标、文字、说明、危险、禁用、keepOpen）和 "-"。 */
		function simpleItem(it) {
			if (it === "-") return true;
			if (!it || typeof it !== "object") return false;
			return !it.group && !it.children && !it.input && !it.confirm && !it.render && !(it.actions && it.actions.length) && it.checked === undefined && !it.radio && it.meta == null;
		}
		/**
		 * ui.ActionSheet（Dropdown 在手机上也用它）→ 移动端 ActionSheet；有分组、子菜单、单选、行内操作 / 输入 / 确认、header / content / footer 时
		 * 返回 null，留给桌面库自己的底部菜单画（外观本来就照着移动端）。
		 */
		function phoneActionSheet(p) {
			const list = (p.items || p.actions || []).filter(Boolean);
			if (p.header || p.content || (p.footer && p.footer.length) || !list.every(simpleItem)) return null;
			const actions = list.map((it) =>
				it === "-"
					? it
					: {
					key: it.key,
					label: it.label,
					icon: it.icon,
					desc: it.desc,
					danger: it.danger,
					disabled: it.disabled,
					dot: it.dot,
					onClick: () => {
						if (p.items) {
							if (it.onSelect) it.onSelect(it);
						} else if (it.onClick) it.onClick();
						if (p.onSelect) p.onSelect(it.key, it);
						return it.keepOpen ? false : undefined;
					}
				}
			);
			return h(
				BridgeRoot,
				{ active: !!p.open },
				h(c.ActionSheet, { open: !!p.open, onClose: p.onClose, onAction: p.onAction, title: p.title, description: p.description, cancelText: p.cancelText, className: p.className, "aria-label": p["aria-label"], actions })
			);
		}

		/** ui.Switch（和 SwitchField）→ 移动端开关（40 × 24，点按区 44）；size 不管。 */
		function PhoneSwitch(p) {
			const rest = Object.assign({}, p);
			delete rest.size;
			return h(c.Switch, rest);
		}

		/** 交给桌面库（ui.setPhoneMode / PhoneModeContext）的那份：组件或函数。tooltip: false 表示手机上不出文字提示。 */
		const phoneBridge = { Dialog: PhoneDialog, Drawer: PhoneDrawer, Switch: PhoneSwitch, actionSheet: phoneActionSheet, tooltip: false };
		function enablePhoneMode(on) {
			if (ui.setPhoneMode) ui.setPhoneMode(on === false ? null : phoneBridge);
		}
		function PhoneMode(props) {
			const Ctx = ui.PhoneModeContext;
			if (!Ctx) return props.children;
			return h(Ctx.Provider, { value: props.on === false ? false : phoneBridge }, props.children);
		}

		return { phoneBridge, enablePhoneMode, PhoneMode };
	});
})(typeof globalThis !== "undefined" ? globalThis : this);
