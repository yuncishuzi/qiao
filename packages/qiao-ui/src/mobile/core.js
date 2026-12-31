/*
 * qiao-ui 移动端：核心。
 *
 *   const ui = createQiaoUI(React, ReactDOM);          // 桌面库（多语言、主题、Presence、图标都在这里）
 *   const m  = createQiaoMobile(React, ReactDOM, ui);   // 移动端组件
 *   h(m.MobileRoot, null, h(m.NavBar, …), …)
 *
 * 各类组件分文件写，每个文件用 qiaoMobileModule(name, (env) => ({ 组件… })) 注册；
 * createQiaoMobile 按加载顺序把它们合进一个对象。组件之间互相引用用 env.c.X（渲染时再取，不依赖加载顺序）。
 *
 * 样式：类名 qum-*，只读 --qu-*（颜色，和桌面同一套主题）和 --qum-*（移动端尺寸，见 mobile/base.css）。
 */
(function (root) {
	"use strict";

	const modules = (root.__QUM_MODULES__ = root.__QUM_MODULES__ || []);
	/** 注册一个移动端组件模块。factory(env) 返回 { 组件名: 组件 }。 */
	root.qiaoMobileModule = function (name, factory) {
		modules.push({ name, factory });
	};

	root.createQiaoMobile = function createQiaoMobile(React, ReactDOM, ui) {
		if (!ui || !ui._internal) throw new Error("createQiaoMobile: 需要传入 createQiaoUI 的结果");
		const h = React.createElement;
		const { useState, useEffect, useLayoutEffect, useRef, useCallback, useContext, createContext } = React;
		const I = ui._internal;
		const c = {};

		/* ------------------------------------------------------------ 弹层挂载点 */

		const LayerContext = createContext(null);
		/**
		 * Cell 给它那一行的 flush 输入框：{ titleId }（Input variant="flush" 没有自己的名字时 aria-labelledby 指向行标题）。
		 * 弹层（usePortal）里一律清成 null：从行里打开的面板里的输入框不会拿到行标题。
		 */
		const CellContext = createContext(null);
		/** MobileRoot 的 keyboardInset：false 时外壳已经按键盘把根容器缩矮了，弹层不再自己让键盘。 */
		const KeyboardInsetContext = createContext(true);
		/**
		 * 移动端根容器：整页（真实 App）或一个手机框（预览）。弹层（Sheet、Toast、Dialog…）渲染到它里面的层容器，
		 * 所以位置、主题、安全区都跟着它。
		 * keyboardInset（默认 true）：弹层按软键盘高度往上让（useKeyboard().height）。宿主自己已经把根容器缩到键盘上面
		 * （比如 Qiao 手机 App 的 --qm-vh）时传 false：useKeyboard 照样报 open，height 一直是 0，不会让两遍。
		 */
		function MobileRoot(props) {
			const { children, className, style, keyboardInset = true } = props;
			const [layer, setLayer] = useState(null);
			// 弹层容器就绪后再渲染内容：否则第一帧的弹层会先挂到 body，下一帧再搬进来，手势会绑在旧节点上
			return h(
				"div",
				{ className: I.cx("qum-root qum-scope", className), style },
				layer ? h(KeyboardInsetContext.Provider, { value: keyboardInset !== false }, h(LayerContext.Provider, { value: layer }, children)) : null,
				h("div", { className: "qum-layers", ref: setLayer })
			);
		}
		/** 把弹层内容挂到最近的 MobileRoot（没有就挂到 body）。 */
		function usePortal() {
			const host = useContext(LayerContext);
			return (node) => {
				const target = host || (typeof document !== "undefined" ? document.body : null);
				return target ? ReactDOM.createPortal(h(CellContext.Provider, { value: null }, node), target) : null;
			};
		}

		/* ------------------------------------------------------------ 返回键栈 */

		/**
		 * 安卓返回键 / 鸿蒙返回 / iOS 原生返回手势发来的 `qiao:back`（可取消的 window 事件）和 Esc：
		 * 交给最后登记、仍然生效的处理函数（最上面的弹层先关，再退页面）；没人处理就不拦，让原生壳处理。
		 */
		// 全局唯一的返回栈（热更新重建实例后也是同一个）。两级：先问弹层，再问页面。
		const backStack = (root.__QUM_BACK_STACK__ = root.__QUM_BACK_STACK__ || []);
		function handleBack() {
			for (const level of ["layer", "page"]) {
				for (let i = backStack.length - 1; i >= 0; i--) {
					const entry = backStack[i];
					if (entry.level === level && entry.active && entry.fn() !== false) return true;
				}
			}
			return false;
		}
		if (typeof window !== "undefined" && !root.__QUM_BACK_BOUND__) {
			root.__QUM_BACK_BOUND__ = true;
			window.addEventListener("qiao:back", (e) => {
				if (handleBack()) e.preventDefault();
			});
			window.addEventListener("keydown", (e) => {
				if (e.key === "Escape" && !e.defaultPrevented && handleBack()) e.preventDefault();
			});
		}
		/**
		 * 登记一个返回处理：active 为 true 时，按返回先调 fn；fn 返回 false 表示不处理、交给下一个。
		 * opts.page = true 表示页面级（页面栈退一页）：所有弹层都处理完了才轮到它。
		 */
		function useBack(active, fn, opts) {
			const entry = useRef(null);
			if (!entry.current) entry.current = { active: false, level: "layer", fn: () => false };
			entry.current.fn = fn;
			entry.current.active = !!active;
			entry.current.level = opts && opts.page ? "page" : "layer";
			useEffect(() => {
				if (!active) return undefined;
				const e = entry.current;
				backStack.push(e);
				return () => {
					const i = backStack.indexOf(e);
					if (i >= 0) backStack.splice(i, 1);
				};
			}, [active]);
		}

		/* ------------------------------------------------------------ 手势 */

		/** 阻尼：超过边界后越拉越难。 */
		function rubber(over, size) {
			const d = size || 400;
			return (over * d * 0.55) / (d + 0.55 * Math.abs(over));
		}

		/**
		 * 拖动手势（pointer 事件，触摸和鼠标都行）：
		 *   useDrag(ref, { axis: "x" | "y" | "both", enabled, slop = 6,
		 *                  onStart(e) -> false 表示不接这次拖动, onMove({ dx, dy, e }), onEnd({ dx, dy, vx, vy, e }) })
		 * axis 锁定方向：先按 slop 判断方向，方向不对就放弃（让页面滚动）。vx / vy 是松手前的速度（px/ms）。
		 * 嵌套时最里层先锁定的接管手势，外层自动放弃。被系统取消（pointercancel）时 onEnd 收到 cancelled: true、速度为 0。
		 * 注意：触摸拖动要在元素上设 touch-action（例如横向拖动设 pan-y），否则浏览器会接管成滚动并发 pointercancel。
		 */
		function useDrag(ref, opts) {
			const o = useRef(opts);
			o.current = opts;
			// ref 指向的节点换了（重新挂载）就重新绑定
			const [el, setEl] = useState(null);
			useEffect(() => {
				if (ref.current !== el) setEl(ref.current);
			});
			useEffect(() => {
				if (!el) return undefined;
				let st = null;
				const down = (e) => {
					const cur = o.current;
					if (cur.enabled === false || (e.pointerType === "mouse" && e.button !== 0)) return;
					if (cur.onStart && cur.onStart(e) === false) return;
					st = { x: e.clientX, y: e.clientY, id: e.pointerId, locked: false, active: false, pts: [{ x: e.clientX, y: e.clientY, t: e.timeStamp }] };
				};
				const move = (e) => {
					if (!st || e.pointerId !== st.id) return;
					// 嵌套拖动：里层已经接管了这次手势（事件冒泡先到里层），外层放弃
					if (!st.active && e.__qumDragged) {
						st = null;
						return;
					}
					const cur = o.current;
					const dx = e.clientX - st.x;
					const dy = e.clientY - st.y;
					if (!st.locked) {
						const slop = cur.slop == null ? 6 : cur.slop;
						if (Math.abs(dx) < slop && Math.abs(dy) < slop) return;
						const horiz = Math.abs(dx) > Math.abs(dy);
						const axis = cur.axis || "both";
						if ((axis === "x" && !horiz) || (axis === "y" && horiz)) {
							st = null;
							return;
						}
						st.locked = true;
						st.active = true;
						try {
							el.setPointerCapture(e.pointerId);
						} catch (err) {
							/* 合成指针（测试）会抛错 */
						}
					}
					st.pts.push({ x: e.clientX, y: e.clientY, t: e.timeStamp });
					if (st.pts.length > 6) st.pts.shift();
					e.__qumDragged = true;
					if (e.cancelable) e.preventDefault();
					if (cur.onMove) cur.onMove({ dx, dy, e });
				};
				const up = (e) => {
					if (!st || e.pointerId !== st.id) return;
					const s = st;
					st = null;
					if (!s.active) return;
					const a = s.pts[0];
					const b = s.pts[s.pts.length - 1];
					const dt = Math.max(1, b.t - a.t);
					const cur = o.current;
					// pointercancel 的坐标不可靠（常是 0），按最后一次移动的位置算；cancelled 让调用方决定是否回弹
					const cancelled = e.type === "pointercancel";
					const ex = cancelled ? b.x : e.clientX;
					const ey = cancelled ? b.y : e.clientY;
					if (cur.onEnd) cur.onEnd({ dx: ex - s.x, dy: ey - s.y, vx: cancelled ? 0 : (b.x - a.x) / dt, vy: cancelled ? 0 : (b.y - a.y) / dt, cancelled, e });
				};
				el.addEventListener("pointerdown", down);
				el.addEventListener("pointermove", move, { passive: false });
				el.addEventListener("pointerup", up);
				el.addEventListener("pointercancel", up);
				return () => {
					el.removeEventListener("pointerdown", down);
					el.removeEventListener("pointermove", move);
					el.removeEventListener("pointerup", up);
					el.removeEventListener("pointercancel", up);
				};
			}, [el]);
		}

		/**
		 * 长按：返回要展开到元素上的事件 props。默认 500ms、移动超过 10px 取消；长按后吞掉随后的 click 和系统菜单。
		 */
		function useLongPress(onLongPress, opts) {
			const o = opts || {};
			const ms = o.ms || 500;
			const slop = o.slop || 10;
			const st = useRef(null);
			const fired = useRef(false);
			const clear = () => {
				if (st.current) clearTimeout(st.current.timer);
				st.current = null;
			};
			useEffect(() => clear, []);
			return {
				onPointerDown: (e) => {
					fired.current = false;
					const x = e.clientX;
					const y = e.clientY;
					const target = e.currentTarget;
					clear();
					st.current = {
						x,
						y,
						timer: setTimeout(() => {
							fired.current = true;
							haptic("select");
							onLongPress({ x, y, target });
						}, ms)
					};
				},
				onPointerMove: (e) => {
					if (st.current && Math.hypot(e.clientX - st.current.x, e.clientY - st.current.y) > slop) clear();
				},
				onPointerUp: clear,
				onPointerCancel: clear,
				onContextMenu: (e) => e.preventDefault(),
				onClickCapture: (e) => {
					if (fired.current) {
						e.stopPropagation();
						e.preventDefault();
						fired.current = false;
					}
				}
			};
		}

		/* ------------------------------------------------------------ 键盘 */

		/**
		 * 键盘挡住的高度 → { open, height }。inset=false（宿主已经让过键盘）：open 照算，height 报 0。
		 */
		function keyboardState(height, inset) {
			const hgt = Math.max(0, Math.round(height) || 0);
			return { open: hgt > 80, height: inset === false ? 0 : hgt };
		}
		/**
		 * 软键盘：{ open, height }。优先用原生壳发来的 `qiao:keyboard`（detail: { height, duration }），
		 * 否则用 visualViewport 估算。所在 MobileRoot 的 keyboardInset 为 false 时 height 一直是 0（见 MobileRoot）。
		 */
		function useKeyboard() {
			const inset = useContext(KeyboardInsetContext);
			const [kb, setKb] = useState({ open: false, height: 0 });
			useEffect(() => {
				if (typeof window === "undefined") return undefined;
				const set = (height) =>
					setKb((prev) => {
						const next = keyboardState(height, inset);
						return prev.open === next.open && prev.height === next.height ? prev : next;
					});
				const onNative = (e) => set(Math.max(0, (e.detail && e.detail.height) || 0));
				const vv = window.visualViewport;
				const onVV = () => vv && set(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)));
				window.addEventListener("qiao:keyboard", onNative);
				if (vv) vv.addEventListener("resize", onVV);
				return () => {
					window.removeEventListener("qiao:keyboard", onNative);
					if (vv) vv.removeEventListener("resize", onVV);
				};
			}, [inset]);
			return kb;
		}

		/* ------------------------------------------------------------ 原生桥（震动等） */

		const bridge = { haptic: null };
		/** 接原生能力：setBridge({ haptic(kind) })。kind: "select" | "light" | "success" | "warning" | "error"。 */
		function setBridge(b) {
			Object.assign(bridge, b || {});
		}
		function haptic(kind) {
			try {
				if (bridge.haptic) bridge.haptic(kind || "light");
				else if (typeof navigator !== "undefined" && navigator.vibrate && kind !== "select") navigator.vibrate(kind === "error" || kind === "warning" ? [10, 40, 10] : 8);
			} catch (e) {
				/* 没有震动能力就算了 */
			}
		}

		/* ------------------------------------------------------------ Overlay 遮罩 */

		/** 半透明遮罩（带进出场）。点击时调 onClick。弹层组件自己用它，页面一般不用直接用。 */
		function Overlay(props) {
			const { show, onClick, className, children, zIndex } = props;
			const ref = useRef(null);
			const pres = ui.usePresence(show, ref);
			const portal = usePortal();
			if (!pres.mounted) return null;
			return portal(
				h(
					"div",
					{
						ref,
						className: I.cx("qum-overlay", className),
						"data-state": pres.state,
						inert: pres.state === "closed" ? "" : undefined,
						style: zIndex ? { zIndex } : undefined,
						onClick: (e) => {
							if (e.target === e.currentTarget && onClick) onClick(e);
						}
					},
					children
				)
			);
		}

		/* ------------------------------------------------------------ 汇总 */

		const env = {
			React,
			ReactDOM,
			h,
			ui,
			I,
			c,
			Icons: ui.Icons,
			useT: ui.useT,
			usePresence: ui.usePresence,
			usePortal,
			useBack,
			handleBack,
			useDrag,
			rubber,
			useLongPress,
			useKeyboard,
			haptic,
			LayerContext,
			CellContext
		};
		Object.assign(c, { MobileRoot, Overlay, usePortal, useBack, handleBack, useDrag, rubber, useLongPress, useKeyboard, keyboardState, haptic, setBridge });
		for (const m of modules) {
			const out = m.factory(env);
			for (const k in out) {
				if (k in c) throw new Error("createQiaoMobile: 组件名重复 " + k + "（模块 " + m.name + "）");
				c[k] = out[k];
			}
		}
		c.version = ui.version;
		return c;
	};
})(typeof globalThis !== "undefined" ? globalThis : this);
