/*
 * qiao-ui 移动端：展示类组件。
 *   Avatar / AvatarStack、Badge、Tag、Chip、Image、ImagePreview、FileCard、Ellipsis、Descriptions、
 *   Timeline、Swiper、NumberRoll、CountDown、QRCode（另导出 qrMatrix：二维码编码器）。
 * 样式见 display.css；属性说明见 design/mobile/api-display.md。
 */
(function (root) {
	"use strict";

	root.qiaoMobileModule("display", (env) => {
		const { React, h, ui, I, Icons, useT, usePresence, usePortal, useBack, useDrag, rubber, haptic } = env;
		const { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, Fragment } = React;
		const cx = I.cx;
		const flag = I.flag;

		ui.addDicts({
			zh: {
				"m.display.expand": "展开",
				"m.display.collapse": "收起",
				"m.display.copy": "复制",
				"m.display.copied": "已复制",
				"m.display.copyFailed": "复制失败",
				"m.display.retry": "重试",
				"m.display.uploadFailed": "上传失败",
				"m.display.remove": "移除",
				"m.display.close": "关闭",
				"m.display.imageFailed": "图片加载失败",
				"m.display.preview": "图片预览",
				"m.display.page": "{i} / {n}",
				"m.display.slide": "第 {i} 项，共 {n} 项",
				"m.display.carousel": "轮播",
				"m.display.slideRole": "幻灯片",
				"m.display.sep": "，",
				"m.display.online": "在线",
				"m.display.busy": "忙碌",
				"m.display.offline": "离线",
				"m.display.working": "工作中",
				"m.display.waiting": "等待中",
				"m.display.downloadFailed": "下载失败",
				"m.display.play": "播放",
				"m.display.mediaLoading": "正在加载",
				"m.display.error": "出错",
				"m.display.more": "还有 {n} 个",
				"m.display.showAll": "查看全部 {n} 个",
				"m.display.qrcode": "二维码",
				"m.display.qrTooLong": "内容太长，无法生成二维码"
			},
			en: {
				"m.display.expand": "More",
				"m.display.collapse": "Less",
				"m.display.copy": "Copy",
				"m.display.copied": "Copied",
				"m.display.copyFailed": "Copy failed",
				"m.display.retry": "Retry",
				"m.display.uploadFailed": "Upload failed",
				"m.display.remove": "Remove",
				"m.display.close": "Close",
				"m.display.imageFailed": "Image failed to load",
				"m.display.preview": "Image viewer",
				"m.display.page": "{i} / {n}",
				"m.display.slide": "{i} of {n}",
				"m.display.carousel": "Carousel",
				"m.display.slideRole": "slide",
				"m.display.sep": ", ",
				"m.display.online": "Online",
				"m.display.busy": "Busy",
				"m.display.offline": "Offline",
				"m.display.working": "Working",
				"m.display.waiting": "Waiting",
				"m.display.downloadFailed": "Download failed",
				"m.display.play": "Play",
				"m.display.mediaLoading": "Loading",
				"m.display.error": "Error",
				"m.display.more": "{n} more",
				"m.display.showAll": "Show all {n}",
				"m.display.qrcode": "QR code",
				"m.display.qrTooLong": "Too long for a QR code"
			}
		});

		/* ------------------------------------------------------------ 小工具 */

		const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
		// 图片坏了：组件库的 Lucide image-off（12-05 手画的换掉）
		const BrokenIcon = Icons.ImageOff;
		/** 当前是不是「减少动效」（系统设置或 <html data-qu-motion="reduced">）。 */
		function reducedMotion(el) {
			if (typeof document === "undefined") return false;
			const scoped = el && el.closest ? el.closest("[data-qu-motion]") : document.documentElement.closest("[data-qu-motion]");
			const m = scoped ? scoped.getAttribute("data-qu-motion") : null;
			if (m === "reduced") return true;
			if (m === "full") return false;
			return !!(typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
		}
		/** Enter / 空格当点击（自定义 role=button 用）。 */
		function keyClick(fn) {
			return (e) => {
				if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
					e.preventDefault();
					fn(e);
				}
			};
		}

		/* ------------------------------------------------------------ Badge */

		/**
		 * 数字角标 / 小红点。count 超过 max 显示 max+。包住子元素时贴在右上角：h(Badge, { count: 3 }, child)。
		 */
		function Badge(props) {
			const { count, max = 99, dot, tone = "danger", showZero, label, children, offset, className, style } = props;
			const show = dot || (count != null && (count > 0 || showZero) && count !== "");
			const text = dot ? null : typeof count === "number" && count > max ? max + "+" : count != null ? String(count) : null;
			const badge = show
				? h(
						"span",
						{
							className: cx("qum-badge", children == null && className),
							style: children == null ? style : offset ? { transform: "translate(calc(50% + " + (offset[0] || 0) + "px), calc(-50% + " + (offset[1] || 0) + "px))" } : undefined,
							"data-dot": flag(dot),
							"data-tone": tone,
							role: label ? "status" : undefined,
							"aria-label": label || undefined,
							"aria-hidden": dot && !label ? true : undefined
						},
						text
				  )
				: null;
			if (children == null) return badge;
			return h("span", { className: cx("qum-badge-wrap", className), style }, children, badge);
		}

		/* ------------------------------------------------------------ StatusDot */

		/**
		 * 状态点（全库一套，头像右下角、列表、电脑条、交接卡都用它）。不只靠颜色：
		 *   working 在干活：主色实心 + 一圈往外扩的呼吸环 | waiting 等你：琥珀实心 | offline 离线：空心圈 | done 完成：绿底 + 勾
		 *   online 在线：绿 | busy 勿扰：深琥珀 | error 出错：红
		 * size（px，缺省 8）；label 给了就念出来（role=img），不给只当装饰（读屏念旁边的字）。
		 */
		function StatusDot(props) {
			const { status = "online", size, label, className, style } = props;
			return h(
				"span",
				{
					className: cx("qum-dot", className),
					"data-status": status,
					role: label ? "img" : undefined,
					"aria-label": label || undefined,
					"aria-hidden": label ? undefined : true,
					style: size ? Object.assign({ "--qum-dot": size + "px" }, style) : style
				},
				status === "done" ? h(Icons.Check, { strokeWidth: 2.6 }) : null
			);
		}

		/* ------------------------------------------------------------ Avatar */

		const STATUS_KEYS = { online: "m.display.online", busy: "m.display.busy", offline: "m.display.offline", error: "m.display.error", working: "m.display.working", waiting: "m.display.waiting" };
		function initialsOf(name) {
			const s = String(name || "").trim();
			if (!s) return "";
			if (/^[㐀-鿿豈-﫿]/.test(s)) return s[0];
			const words = s.split(/\s+/).filter(Boolean);
			if (words.length > 1) return (words[0][0] + words[1][0]).toUpperCase();
			return Array.from(s).slice(0, 2).join("").toUpperCase();
		}

		/**
		 * 头像。name 取首字（中文 1 个字，英文 2 个字母）；src 图片加载失败时回到首字。
		 * size 默认 44；square 圆角方形；color 自定底色（字为白色）；badge: 数字 / true（红点）/ 元素；
		 * badgePlacement："top-right"（缺省，角标）| "bottom-right"（大头像右下角的编辑笔这类）。
		 * status: online | busy（勿扰，琥珀）| offline | error | working（在干活，主色、呼吸）| waiting（等人确认，提醒色）。
		 * children：换掉首字。元素（比如巧仔动画头像，按 size 画）时不垫底色、不设字号，只按圆形裁切。
		 */
		function Avatar(props) {
			const { name = "", src, alt, size = 44, square, color, status, badge, badgePlacement, children, onClick, className, style } = props;
			const t = useT();
			const [failed, setFailed] = useState(false);
			useEffect(() => setFailed(false), [src]);
			const showImg = src && !failed;
			const statusLabel = status && STATUS_KEYS[status] ? t(STATUS_KEYS[status]) : null;
			const label = [alt || name, statusLabel].filter(Boolean).join(t("m.display.sep")) || undefined;
			const dotSize = Math.max(8, Math.round(size * 0.26));
			const clickable = !!onClick;
			let badgeEl = null;
			if (badge != null && badge !== false) {
				const at = badgePlacement === "bottom-right" ? "bottom-right" : undefined;
				badgeEl = typeof badge === "object" ? h("span", { className: "qum-avatar-badge", "data-at": at }, badge) : h("span", { className: "qum-avatar-badge", "data-at": at }, h(Badge, badge === true ? { dot: true } : { count: badge }));
			}
			return h(
				clickable ? "button" : "span",
				{
					type: clickable ? "button" : undefined,
					className: cx("qum-avatar", clickable && "qum-avatar-btn", className),
					role: clickable ? undefined : "img",
					"aria-label": label,
					"data-square": flag(square),
					onClick,
					style: Object.assign({ "--qum-avatar": size + "px", "--qum-avatar-dot": dotSize + "px" }, style)
				},
				h(
					"span",
					{ className: "qum-avatar-face", "data-custom": flag(color && !showImg), "data-content": flag(!showImg && React.isValidElement(children)), style: color && !showImg ? { background: color } : undefined, "aria-hidden": true },
					showImg ? h("img", { src, alt: "", draggable: false, onError: () => setFailed(true) }) : children || initialsOf(name)
				),
				status ? h(StatusDot, { status, className: "qum-avatar-status" }) : null,
				badgeEl
			);
		}

		/** 叠在一起的一排头像。max 之后合成「+N」；size 统一传给没设 size 的子头像。 */
		function AvatarStack(props) {
			const { children, max, size = 32, total, className, style } = props;
			const t = useT();
			const list = React.Children.toArray(children).filter(Boolean);
			const shown = max && list.length > max ? list.slice(0, max) : list;
			const rest = (total != null ? total : list.length) - shown.length;
			return h(
				"span",
				{ className: cx("qum-avatar-stack", className), style: Object.assign({ "--qum-stack-size": size + "px" }, style) },
				shown.map((el) => (React.isValidElement(el) && el.props.size == null ? React.cloneElement(el, { size }) : el)),
				rest > 0 ? h("span", { className: "qum-avatar qum-avatar-more", role: "img", "aria-label": t("m.display.more", { n: rest }), style: { "--qum-avatar": size + "px" } }, h("span", { className: "qum-avatar-face", "aria-hidden": true }, "+" + rest)) : null
			);
		}

		/* ------------------------------------------------------------ Tag / Chip */

		/** 标签。tone: neutral | primary | ok | warn | danger | info；size: sm | md | lg；round、outline、dot、icon；onClose 带关闭。 */
		/**
		 * onClick：标签可点（筛选、跳去看）——外形不变（24 高），点按区扩到 44，键盘能走到、回车 / 空格触发；
		 * 带 onClose 时可点的部分和「×」是两颗并排的按钮（不嵌套）。
		 */
		function Tag(props) {
			const { tone = "neutral", size = "md", round, outline, dot, icon: ic, onClose, closable, onClick, disabled, children, className, style } = props;
			const t = useT();
			const lead = dot ? h("span", { className: "qum-tag-dot" }) : ic || null;
			const text = h("span", { className: "qum-tag-text" }, children);
			const close = onClose || closable ? h("button", { type: "button", className: "qum-tag-close", "aria-label": t("m.display.remove"), onClick: onClose }, h(Icons.Close)) : null;
			const attrs = { className: cx("qum-tag", onClick && "qum-tag-btn", className), style, "data-tone": tone, "data-size": size, "data-round": flag(round), "data-outline": flag(outline) };
			if (onClick && !close) return h("button", Object.assign(attrs, { type: "button", disabled: disabled || undefined, onClick }), lead, text);
			if (onClick) return h("span", attrs, h("button", { type: "button", className: "qum-tag-main", disabled: disabled || undefined, onClick }, lead, text), close);
			return h("span", attrs, lead, text, close);
		}

		/**
		 * 胶囊选项（34 高）。selected 给了就是可选的（aria-pressed）；onClick；icon 左侧图标；onClose 右侧移除。
		 */
		function Chip(props) {
			const { selected, onClick, icon: ic, onClose, disabled, children, className, style } = props;
			const t = useT();
			const selectable = selected !== undefined;
			const interactive = selectable || !!onClick;
			const tap = (e) => {
				if (disabled) return;
				if (selectable) haptic("select");
				if (onClick) onClick(e);
			};
			const body = [ic ? h("span", { key: "i", className: "qum-chip-icon" }, ic) : null, h("span", { key: "t", className: "qum-chip-text" }, children)];
			return h(
				"span",
				{ className: cx("qum-chip", className), style, "data-selected": flag(selected), "data-disabled": flag(disabled), "data-closable": flag(onClose) },
				interactive ? h("button", { type: "button", className: "qum-chip-main", disabled: disabled || undefined, "aria-pressed": selectable ? !!selected : undefined, onClick: tap }, body) : h("span", { className: "qum-chip-main" }, body),
				onClose ? h("button", { type: "button", className: "qum-chip-close", disabled: disabled || undefined, "aria-label": t("m.display.remove"), onClick: onClose }, h(Icons.Close)) : null
			);
		}

		/* ------------------------------------------------------------ Image */

		/**
		 * 图片：懒加载（进入视口附近才设 src）、加载中微光占位、失败兜底图标。
		 * fit: cover | contain | fill；radius；aspect（数字宽/高，或 "4/3"）；width / height；onClick 可点（如打开 ImagePreview）。
		 */
		function Image(props) {
			const { src, alt = "", fit = "cover", radius, aspect, width, height, lazy = true, onClick, fallback, onLoad, onError, className, style } = props;
			const t = useT();
			const wrap = useRef(null);
			const imgRef = useRef(null);
			const [near, setNear] = useState(!lazy || typeof IntersectionObserver === "undefined");
			const [status, setStatus] = useState("loading");
			useLayoutEffect(() => {
				setStatus("loading");
			}, [src]);
			useEffect(() => {
				if (near || !wrap.current) return undefined;
				const io = new IntersectionObserver(
					(es) => {
						if (es.some((e) => e.isIntersecting)) {
							setNear(true);
							io.disconnect();
						}
					},
					{ rootMargin: "240px" }
				);
				io.observe(wrap.current);
				return () => io.disconnect();
			}, [near]);
			useLayoutEffect(() => {
				const img = imgRef.current;
				if (img && img.complete && img.naturalWidth) setStatus("loaded");
			}, [near, src]);
			const ratio = typeof aspect === "string" ? aspect.replace(":", "/") : aspect;
			const clickable = !!onClick;
			return h(
				"div",
				{
					ref: wrap,
					className: cx("qum-img", clickable && "qum-press", className),
					"data-status": src ? status : "error",
					style: Object.assign({ aspectRatio: ratio || undefined, width, height, borderRadius: radius }, style),
					role: clickable ? "button" : alt ? "img" : undefined,
					"aria-label": alt || undefined,
					tabIndex: clickable ? 0 : undefined,
					onClick,
					onKeyDown: clickable ? keyClick(onClick) : undefined
				},
				near && src
					? h("img", {
							ref: imgRef,
							src,
							alt: "",
							loading: lazy ? "lazy" : undefined,
							decoding: "async",
							draggable: false,
							style: { objectFit: fit },
							onLoad: (e) => {
								setStatus("loaded");
								if (onLoad) onLoad(e);
							},
							onError: (e) => {
								setStatus("error");
								if (onError) onError(e);
							}
					  })
					: null,
				src && status === "loading" ? h("span", { className: "qum-img-shimmer", "aria-hidden": true }) : null,
				!src || status === "error" ? h("span", { className: "qum-img-fail", title: t("m.display.imageFailed") }, fallback || h(BrokenIcon)) : null
			);
		}

		/* ------------------------------------------------------------ ImagePreview */

		/**
		 * 全屏看图：左右滑切换、双指 / 双击缩放、放大后拖动、下滑关闭（背景随距离变淡）、单击关闭、「2 / 5」、底部操作栏。
		 * images: [{ src, alt }]；index / defaultIndex / onIndexChange；onClose；actions: [{ key, label, icon, onClick(image, index) }]、元素或 (ctx) => 元素。
		 * 给手机大图（编辑、引用、存、分享）留的口子，ctx = { image, index, count, close, go(step) }：
		 *   top：顶栏右边（编辑按钮）；topBar：整条顶栏换掉（编辑时「取消 / 撤销」）；bottom：整条底栏换掉（编辑工具栏、存 / 分享 + 一句状态）；
		 *   overlay：盖在图上面的一层（标注画布），都可以是元素或 (ctx) => 元素。它不跟着放大 / 拖动走；
		 *     gestures 开着时这一层不接点按（pointer-events: none，里面要点的元素自己设 auto），gestures=false 时整层接
		 *   locked：不翻页、不下滑关、单击不关（编辑中、处理中）；放大拖动照常。gestures=false：图上的手势全不接（overlay 自己接）
		 *   closeOnTap（默认 true）：单击关；onBack()：返回键 / Esc 先问它，返回 true 表示处理了（先退出编辑），不关
		 */
		function ImagePreview(props) {
			const { open, images = [], index, defaultIndex = 0, onIndexChange, onClose, actions, top, topBar, bottom, overlay, locked, gestures = true, closeOnTap = true, onBack, className } = props;
			const t = useT();
			const rootRef = useRef(null);
			const stageRef = useRef(null);
			const trackRef = useRef(null);
			const closeBtn = useRef(null);
			const pres = usePresence(open, rootRef);
			const portal = usePortal();
			const [idxRaw, setIdx] = useControllable(index, defaultIndex, onIndexChange);
			const n = images.length;
			const cur = clamp(idxRaw || 0, 0, Math.max(0, n - 1));
			const st = useRef({ s: 1, tx: 0, ty: 0 });
			const live = useRef({});
			live.current = { cur, n, setIdx, onClose, open, locked: !!locked, gestures: gestures !== false, closeOnTap: closeOnTap !== false };
			const close = useCallback(() => {
				if (live.current.onClose) live.current.onClose();
			}, []);
			useBack(open, () => {
				if (onBack && onBack() === true) return true;
				close();
				return true;
			});

			const zoomEl = () => stageRef.current && stageRef.current.querySelector('[data-i="' + live.current.cur + '"] .qum-ipv-zoom');
			const fade = (v, anim) => {
				const el = rootRef.current;
				if (!el) return;
				el.style.setProperty("--qum-ipv-fade", String(v));
				el.style.setProperty("--qum-ipv-fade-t", anim ? "240ms" : "0ms");
			};
			const setZoom = (anim, extraScale) => {
				const z = zoomEl();
				if (!z) return;
				const s = st.current;
				z.style.transition = anim ? "transform 280ms var(--qu-ease)" : "none";
				z.style.transform = "translate3d(" + s.tx + "px," + s.ty + "px,0) scale(" + s.s * (extraScale || 1) + ")";
			};
			const setTrack = (dx, anim) => {
				const tr = trackRef.current;
				if (!tr) return;
				tr.style.transition = anim ? "transform 320ms var(--qum-ease-sheet)" : "none";
				tr.style.transform = "translate3d(calc(" + -live.current.cur + " * (100% + 16px) + " + dx + "px),0,0)";
			};
			const fit = () => {
				const stage = stageRef.current;
				const z = zoomEl();
				const W = stage ? stage.clientWidth : 375;
				const H = stage ? stage.clientHeight : 700;
				const img = z && z.querySelector("img");
				const nw = (img && img.naturalWidth) || W;
				const nh = (img && img.naturalHeight) || H;
				const r = Math.min(W / nw, H / nh);
				return { fw: nw * r, fh: nh * r, W, H };
			};
			const bounds = (s) => {
				const f = fit();
				return { mx: Math.max(0, (f.fw * s - f.W) / 2), my: Math.max(0, (f.fh * s - f.H) / 2), W: f.W, H: f.H };
			};
			const settle = () => {
				const s = st.current;
				if (s.s < 1) Object.assign(s, { s: 1, tx: 0, ty: 0 });
				if (s.s > 5) {
					s.tx *= 5 / s.s;
					s.ty *= 5 / s.s;
					s.s = 5;
				}
				const b = bounds(s.s);
				s.tx = clamp(s.tx, -b.mx, b.mx);
				s.ty = clamp(s.ty, -b.my, b.my);
				setZoom(true);
			};

			// 换图：放大状态清零，轨道移到当前张
			const shown = useRef(false);
			useLayoutEffect(() => {
				if (!pres.mounted) {
					shown.current = false;
					return;
				}
				Object.assign(st.current, { s: 1, tx: 0, ty: 0 });
				if (stageRef.current) stageRef.current.querySelectorAll(".qum-ipv-zoom").forEach((z) => ((z.style.transition = "none"), (z.style.transform = "")));
				setTrack(0, shown.current);
				shown.current = true;
			}, [cur, pres.mounted]); // eslint-disable-line

			// 打开时：背景复原、焦点给关闭按钮；关上时焦点还回去
			useEffect(() => {
				if (!open) return undefined;
				const prev = typeof document !== "undefined" ? document.activeElement : null;
				fade(1, false);
				// 焦点给关闭钮；换了顶栏（topBar）没有关闭钮时给大图本身
				const first = closeBtn.current || rootRef.current;
				if (first && first.focus) first.focus({ preventScroll: true });
				const onKey = (e) => {
					const L = live.current;
					if (L.locked) return;
					if (e.key === "ArrowRight" && L.cur < L.n - 1) L.setIdx(L.cur + 1);
					else if (e.key === "ArrowLeft" && L.cur > 0) L.setIdx(L.cur - 1);
				};
				window.addEventListener("keydown", onKey);
				return () => {
					window.removeEventListener("keydown", onKey);
					if (prev && prev.focus && document.contains(prev)) prev.focus({ preventScroll: true });
				};
			}, [open]); // eslint-disable-line

			// 手势：一个手指 = 左右切换 / 下滑关闭 / 放大后拖动；两个手指 = 缩放；单击关闭，双击放大
			useEffect(() => {
				const el = stageRef.current;
				if (!pres.mounted || !el) return undefined;
				const pts = new Map();
				let g = null; // 单指：{ x, y, tx0, ty0, mode, samples }
				let pinch = null;
				let lastTap = null;
				let tapTimer = 0;
				const centre = () => {
					const r = el.getBoundingClientRect();
					return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
				};
				const startSingle = (p) => {
					g = { x: p.x, y: p.y, tx0: st.current.tx, ty0: st.current.ty, mode: null, samples: [{ x: p.x, y: p.y, t: performance.now() }], moved: false };
				};
				const startPinch = () => {
					const [a, b] = Array.from(pts.values());
					const c = centre();
					const mid = { x: (a.x + b.x) / 2 - c.x, y: (a.y + b.y) / 2 - c.y };
					const s = st.current;
					pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: s.s, cx: (mid.x - s.tx) / s.s, cy: (mid.y - s.ty) / s.s };
					if (g && g.mode === "swipe") setTrack(0, true);
					g = null;
					clearTimeout(tapTimer);
					lastTap = null;
				};
				const down = (e) => {
					if (!live.current.open || !live.current.gestures || (e.pointerType === "mouse" && e.button !== 0)) return;
					pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
					try {
						el.setPointerCapture(e.pointerId);
					} catch (err) {
						/* 合成指针 */
					}
					if (pts.size === 2) startPinch();
					else if (pts.size === 1) startSingle({ x: e.clientX, y: e.clientY });
				};
				const move = (e) => {
					if (!pts.has(e.pointerId)) return;
					pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
					if (e.cancelable) e.preventDefault();
					const s = st.current;
					if (pinch && pts.size >= 2) {
						const [a, b] = Array.from(pts.values());
						const c = centre();
						const mid = { x: (a.x + b.x) / 2 - c.x, y: (a.y + b.y) / 2 - c.y };
						s.s = clamp((pinch.s0 * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.d0, 0.6, 6);
						s.tx = mid.x - pinch.cx * s.s;
						s.ty = mid.y - pinch.cy * s.s;
						setZoom(false);
						return;
					}
					if (!g) return;
					const dx = e.clientX - g.x;
					const dy = e.clientY - g.y;
					g.samples.push({ x: e.clientX, y: e.clientY, t: performance.now() });
					if (g.samples.length > 6) g.samples.shift();
					if (!g.mode) {
						if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
						g.moved = true;
						if (s.s > 1.01) g.mode = "pan";
						else if (live.current.locked) g.mode = "idle";
						else if (Math.abs(dx) > Math.abs(dy)) g.mode = "swipe";
						else g.mode = dy > 0 ? "dismiss" : "idle";
					}
					const L = live.current;
					if (g.mode === "swipe") {
						const W = el.clientWidth;
						const atEdge = (L.cur === 0 && dx > 0) || (L.cur === L.n - 1 && dx < 0);
						setTrack(atEdge ? rubber(dx, W) : dx, false);
					} else if (g.mode === "pan") {
						const b = bounds(s.s);
						let tx = g.tx0 + dx;
						let ty = g.ty0 + dy;
						if (tx > b.mx) tx = b.mx + rubber(tx - b.mx, b.W);
						if (tx < -b.mx) tx = -b.mx + rubber(tx + b.mx, b.W);
						if (ty > b.my) ty = b.my + rubber(ty - b.my, b.H);
						if (ty < -b.my) ty = -b.my + rubber(ty + b.my, b.H);
						s.tx = tx;
						s.ty = ty;
						setZoom(false);
					} else if (g.mode === "dismiss") {
						const H = el.clientHeight;
						const y = dy > 0 ? dy : rubber(dy, H);
						s.tx = dx * 0.6;
						s.ty = y;
						const p = clamp(y / (H * 0.5), 0, 1);
						setZoom(false, 1 - p * 0.3);
						fade(1 - p, false);
					}
				};
				const up = (e) => {
					if (!pts.has(e.pointerId)) return;
					pts.delete(e.pointerId);
					const s = st.current;
					if (pinch) {
						if (pts.size < 2) {
							pinch = null;
							if (pts.size === 1) {
								const p = Array.from(pts.values())[0];
								startSingle(p);
								g.moved = true; // 松开一个手指后剩下那个抬起不算单击
								g.mode = s.s > 1.01 ? "pan" : "idle";
							} else settle();
						}
						return;
					}
					if (!g || pts.size) return;
					const cur = g;
					g = null;
					const L = live.current;
					const a = cur.samples[0];
					const z = cur.samples[cur.samples.length - 1];
					const dt = Math.max(1, z.t - a.t);
					const vx = (z.x - a.x) / dt;
					const vy = (z.y - a.y) / dt;
					const dx = e.clientX - cur.x;
					const dy = e.clientY - cur.y;
					if (!cur.moved) {
						// 单击 / 双击
						const now = performance.now();
						if (lastTap && now - lastTap.t < 300 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
							clearTimeout(tapTimer);
							lastTap = null;
							if (s.s > 1.01) Object.assign(s, { s: 1, tx: 0, ty: 0 });
							else {
								const c = centre();
								const px = e.clientX - c.x;
								const py = e.clientY - c.y;
								s.s = 2.5;
								s.tx = px - px * s.s;
								s.ty = py - py * s.s;
							}
							settle();
						} else {
							lastTap = { t: now, x: e.clientX, y: e.clientY };
							clearTimeout(tapTimer);
							tapTimer = setTimeout(() => {
								lastTap = null;
								if (live.current.open && live.current.closeOnTap && !live.current.locked) close();
							}, 300);
						}
						return;
					}
					if (cur.mode === "swipe") {
						const W = el.clientWidth;
						let next = L.cur;
						if ((dx < -W * 0.2 || (vx < -0.35 && dx < -20)) && L.cur < L.n - 1) next = L.cur + 1;
						else if ((dx > W * 0.2 || (vx > 0.35 && dx > 20)) && L.cur > 0) next = L.cur - 1;
						if (next !== L.cur) {
							haptic("select");
							L.setIdx(next);
						} else setTrack(0, true);
					} else if (cur.mode === "dismiss") {
						const H = el.clientHeight;
						if (dy > H * 0.15 || (vy > 0.5 && dy > 20)) {
							haptic("light");
							close();
						} else {
							Object.assign(s, { s: 1, tx: 0, ty: 0 });
							setZoom(true);
							fade(1, true);
						}
					} else settle();
				};
				el.addEventListener("pointerdown", down);
				el.addEventListener("pointermove", move, { passive: false });
				el.addEventListener("pointerup", up);
				el.addEventListener("pointercancel", up);
				return () => {
					clearTimeout(tapTimer);
					el.removeEventListener("pointerdown", down);
					el.removeEventListener("pointermove", move);
					el.removeEventListener("pointerup", up);
					el.removeEventListener("pointercancel", up);
				};
			}, [pres.mounted]); // eslint-disable-line

			if (!pres.mounted) return null;
			const image = images[cur] || {};
			const ctx = { image, index: cur, count: n, close, go: (step) => !locked && cur + step >= 0 && cur + step < n && setIdx(cur + step) };
			const slot = (x) => (typeof x === "function" ? x(ctx) : x);
			const acts = slot(actions);
			const actionEls = Array.isArray(acts)
				? acts.map((a, i) =>
						React.isValidElement(a)
							? h(Fragment, { key: i }, a)
							: h(
									"button",
									{ key: a.key || i, type: "button", className: "qum-ipv-action", onClick: () => a.onClick && a.onClick(image, cur) },
									a.icon ? h("span", { className: "qum-ipv-action-icon" }, a.icon) : null,
									h("span", null, a.label)
							  )
				  )
				: acts || null;
			const topEl = slot(top);
			const bottomEl = bottom !== undefined ? slot(bottom) : actionEls;
			return portal(
				h(
					"div",
					{
						ref: rootRef,
						className: cx("qum-ipv", className),
						"data-state": pres.state,
						inert: pres.state === "closed" ? "" : undefined,
						role: "dialog",
						"aria-modal": true,
						"aria-label": t("m.display.preview"),
						tabIndex: -1,
						"data-locked": flag(locked),
						"data-gestures": gestures === false ? "off" : undefined
					},
					h("div", { className: "qum-ipv-bg" }),
					h(
						"div",
						{ ref: stageRef, className: "qum-ipv-stage" },
						h(
							"div",
							{ ref: trackRef, className: "qum-ipv-track" },
							images.map((im, i) =>
								h(
									"div",
									{ key: i, className: "qum-ipv-slide", "data-i": i, "aria-hidden": i !== cur ? true : undefined },
									Math.abs(i - cur) <= 1 ? h("div", { className: "qum-ipv-zoom" }, h(PreviewImg, { src: im.src, alt: im.alt || "" })) : null
								)
							)
						)
					),
					overlay ? h("div", { className: "qum-ipv-overlay" }, slot(overlay)) : null,
					topBar !== undefined && topBar !== null && topBar !== false
						? h("div", { className: "qum-ipv-bar qum-ipv-top" }, slot(topBar))
						: h(
								"div",
								{ className: "qum-ipv-bar qum-ipv-top" },
								h("button", { ref: closeBtn, type: "button", className: "qum-ipv-close", "aria-label": t("m.display.close"), onClick: close }, h(Icons.Close)),
								n > 1 ? h("span", { className: "qum-ipv-count", "aria-live": "polite" }, t("m.display.page", { i: cur + 1, n })) : h("span"),
								topEl ? h("span", { className: "qum-ipv-top-end" }, topEl) : h("span", { className: "qum-ipv-spacer" })
						  ),
					bottomEl ? h("div", { className: "qum-ipv-bar qum-ipv-bottom" }, bottomEl) : null
				)
			);
		}
		function PreviewImg(props) {
			const t = useT();
			const [status, setStatus] = useState("loading");
			const ref = useRef(null);
			useLayoutEffect(() => {
				const img = ref.current;
				setStatus(img && img.complete && img.naturalWidth ? "loaded" : "loading");
			}, [props.src]);
			return h(
				Fragment,
				null,
				h("img", { ref, src: props.src, alt: props.alt, draggable: false, "data-status": status, onLoad: () => setStatus("loaded"), onError: () => setStatus("error") }),
				status === "loading" ? h("span", { className: "qum-ipv-loading" }, env.c.Spinner ? h(env.c.Spinner, { size: "lg" }) : h("span", { className: "qum-ipv-ring", "aria-hidden": true })) : null,
				status === "error" ? h("span", { className: "qum-ipv-fail" }, h(BrokenIcon), h("span", null, t("m.display.imageFailed"))) : null
			);
		}

		/* ------------------------------------------------------------ FileCard */

		/** 文件名中间省略：前半段可省略，末尾几个字 + 扩展名始终显示。 */
		function MiddleName(props) {
			const name = String(props.name || "");
			const dot = name.lastIndexOf(".");
			const base = dot > 0 ? name.slice(0, dot) : name;
			const ext = dot > 0 ? name.slice(dot) : "";
			const keep = Math.min(4, Math.max(0, base.length - 4));
			const head = base.slice(0, base.length - keep);
			const tail = base.slice(base.length - keep) + ext;
			return h("span", { className: "qum-file-name", title: name }, h("span", { className: "qum-file-name-head", "data-short": head.length <= 3 ? "" : undefined }, head), h("span", { className: "qum-file-name-tail" }, tail));
		}

		/** 进度条：0–100 是百分比，true 是不定长（来回走的一段）。 */
		function fileBar(progress, name) {
			const indet = progress === true;
			return h(
				"span",
				{
					className: "qum-file-progress",
					"data-indeterminate": flag(indet),
					role: "progressbar",
					"aria-valuemin": indet ? undefined : 0,
					"aria-valuemax": indet ? undefined : 100,
					"aria-valuenow": indet ? undefined : Math.round(progress),
					"aria-label": name
				},
				h("span", { style: indet ? undefined : { width: clamp(progress, 0, 100) + "%" } })
			);
		}
		/**
		 * 图标上横的那条标签里的扩展名（11px 粗体）：D、W、H、M 多的四个字母太宽（量过 DOCX 32、WEBP 32、HTML 31、YAML 30），
		 * 标签条比图标宽出一大截，这几种换成大家认得的三个字母；其余最多四个字母。
		 */
		const SHORT_EXT = { docx: "DOC", xlsx: "XLS", pptx: "PPT", html: "HTM", yaml: "YML", jpeg: "JPG", webp: "WEB", tiff: "TIF" };
		const extLabel = (ext) => SHORT_EXT[String(ext).toLowerCase()] ?? String(ext).slice(0, 4).toUpperCase();
		/** 文件卡 / 音视频卡都用的类型角标（扩展名 + 类别色）或缩略图。 */
		function fileIcon(name, thumb) {
			const k = ui.fileKind(name);
			const dotAt = String(name).lastIndexOf(".");
			const hasExt = dotAt > 0 && dotAt < String(name).length - 1 && !!k.ext;
			return thumb
				? h("span", { className: "qum-file-thumb" }, h("img", { src: thumb, alt: "", draggable: false }))
				: h("span", { className: "qum-file-icon", "data-generic": flag(!hasExt), style: { "--qum-file-c": k.color }, "aria-hidden": true }, hasExt ? h("span", { className: "qum-file-ext" }, extLabel(k.ext)) : h(Icons.File));
		}

		/**
		 * 文件卡。name / size（字节）/ meta / thumb；progress 0–100 显示进度条和百分比，true 是不知道总大小的进度（来回走的一段）；
		 * progressText：进度中第二行写什么（缺省百分比 / 「…」，比如「已下载 1.2 MB」）；
		 * status "error" 显示失败和重试（onRetry），transfer: "upload"（缺省）| "download" 决定失败的说法；
		 * error：卡片下面一行红字（原因）；actions 右侧按钮；onRemove 移除；onClick 整卡可点；layout: row（默认）| tile；plain 去掉卡片底和边框。
		 */
		function FileCard(props) {
			const { name = "", size, meta, thumb, progress, progressText, status, transfer, error, onRetry, actions, onRemove, onClick, layout = "row", plain, className, style } = props;
			const t = useT();
			const err = status === "error";
			const indet = progress === true;
			const busy = !err && (indet || (typeof progress === "number" && progress < 100));
			const failText = t(transfer === "download" ? "m.display.downloadFailed" : "m.display.uploadFailed");
			const hasError = error != null && error !== false && error !== "";
			// 失败了又给了原因：第二行直接写原因（「电脑上找不到这个文件了」），不再「下载失败」一行、原因又一行（用户 12-05 #40）
			const sub = err
				? h("span", { className: "qum-file-err", role: hasError ? "alert" : undefined }, hasError ? error : failText)
				: busy
				? progressText != null
					? progressText
					: indet
					? "…"
					: Math.round(progress) + "%"
				: [ui.formatSize(size), meta].filter((x) => x != null && x !== "").join(" · ");
			const clickable = !!onClick;
			const side =
				err && onRetry ? h("button", { type: "button", className: "qum-file-btn qum-file-retry", onClick: onRetry }, t("m.display.retry")) : null;
			const hasSide = side || actions || onRemove;
			const errorLine = hasError && !err;
			return h(
				"div",
				{
					className: cx("qum-file", clickable && "qum-press", className),
					style,
					"data-layout": layout,
					"data-plain": flag(plain),
					"data-status": status,
					"data-busy": flag(busy),
					"data-error": flag(errorLine),
					role: clickable ? "button" : undefined,
					tabIndex: clickable ? 0 : undefined,
					"aria-busy": busy || undefined,
					onClick,
					onKeyDown: clickable ? keyClick(onClick) : undefined
				},
				fileIcon(name, thumb),
				h("span", { className: "qum-file-text" }, h(MiddleName, { name }), sub ? h("span", { className: "qum-file-sub" }, sub) : null),
				hasSide
					? h(
							"span",
							{ className: "qum-file-side", onClick: (e) => e.stopPropagation(), onKeyDown: (e) => e.stopPropagation() },
							side,
							actions || null,
							onRemove ? h("button", { type: "button", className: "qum-file-btn qum-file-remove", "aria-label": t("m.display.remove"), onClick: onRemove }, h(Icons.Close)) : null
					  )
					: null,
				errorLine ? h("span", { className: "qum-file-error", role: "alert" }, error) : null,
				busy ? fileBar(progress, name) : null
			);
		}

		/**
		 * 一组文件（同一次交付、同一轮改动，用户 12-05「交付的文件改成改动卡那种风格」）：一张卡里一行一个，行之间细线（从文字起点起）。
		 * children：FileCard（在组里自动去掉各自的底和边框），或包着 FileCard 的元素（比如外面一层接长按的 div）。
		 * title：卡片上面一行灰字，extra 跟在它后面（比如「+8 −2」）；都不给就没有这一行。
		 * max + onMore：先列 max 个，多的最后一行「查看全部 N 个」（moreText 可换字），点了 onMore；不给 onMore 全列。
		 * flush：整页的列表（「查看全部」推进去的那页）：没有卡片底和边框，行左右留页边距。
		 */
		function FileGroup(props) {
			const { title, extra, max, onMore, moreText, flush, className, style, children } = props;
			const t = useT();
			const rows = React.Children.toArray(children).filter(Boolean);
			const cut = typeof onMore === "function" && typeof max === "number" && rows.length > max;
			const shown = cut ? rows.slice(0, Math.max(0, max)) : rows;
			const hasHead = (title != null && title !== "") || (extra != null && extra !== false);
			return h(
				"div",
				{ className: cx("qum-filegroup", className), style, "data-flush": flag(flush) },
				hasHead ? h("div", { className: "qum-filegroup-head" }, title != null && title !== "" ? h("span", { className: "qum-filegroup-title" }, title) : null, extra || null) : null,
				h(
					"div",
					{ className: "qum-filegroup-list" },
					shown.map((child, index) => h("div", { key: child.key ?? index, className: "qum-filegroup-row" }, child)),
					cut
						? h(
								"button",
								{ type: "button", className: "qum-filegroup-more qum-press", onClick: onMore },
								h("span", null, moreText ?? t("m.display.showAll", { n: rows.length })),
								h(Icons.ChevronRight, { className: "qum-filegroup-arrow", "aria-hidden": true })
						  )
						: null
				)
			);
		}

		/**
		 * 音视频卡（G12）：上面一行同文件卡（类型角标、名字、meta / 大小、actions 右侧按钮），下面是播放区：
		 *   src 有了：<audio> / <video controls>（kind: "audio" | "video"，poster 视频封面）；
		 *   还没有：一颗「播放」按钮，点了调 onPlay（调用方去取文件，取到后给 src；loading 时按钮转圈、不可点）；
		 *   note：放不了时写一句（太大、格式不支持），替换播放区。
		 * progress / progressText / error 同 FileCard（取文件的进度、失败原因）。
		 */
		function MediaCard(props) {
			const { kind = "audio", name = "", size, meta, src, poster, onPlay, loading, playText, note, progress, progressText, error, actions, className, style } = props;
			const t = useT();
			const busy = progress === true || (typeof progress === "number" && progress < 100);
			const sub = busy ? (progressText != null ? progressText : progress === true ? "…" : Math.round(progress) + "%") : [ui.formatSize(size), meta].filter((x) => x != null && x !== "").join(" · ");
			const Spin = env.c.Spinner;
			let body;
			if (note != null && note !== false && note !== "") body = h("div", { className: "qum-media-note" }, note);
			else if (src) body = h(kind === "video" ? "video" : "audio", { className: "qum-media-el", src, poster: kind === "video" ? poster : undefined, controls: true, preload: "metadata", playsInline: true });
			else
				body = h(
					"button",
					{ type: "button", className: "qum-media-play", disabled: loading || undefined, "aria-busy": loading || undefined, onClick: onPlay },
					loading && Spin ? h("span", { "aria-hidden": true, style: { display: "flex" } }, h(Spin, { size: "sm" })) : h(Icons.Play, { width: 18, height: 18 }),
					h("span", null, loading ? t("m.display.mediaLoading") : playText || t("m.display.play"))
				);
			const hasError = error != null && error !== false && error !== "";
			return h(
				"div",
				{ className: cx("qum-media", className), style, "data-kind": kind === "video" ? "video" : "audio", "aria-busy": busy || undefined },
				h(
					"div",
					{ className: "qum-media-head" },
					fileIcon(name),
					h("span", { className: "qum-file-text" }, h(MiddleName, { name }), sub ? h("span", { className: "qum-file-sub" }, sub) : null),
					actions ? h("span", { className: "qum-file-side" }, actions) : null
				),
				body,
				busy ? h("div", { className: "qum-media-bar" }, fileBar(progress, name)) : null,
				hasError ? h("span", { className: "qum-file-error", role: "alert" }, error) : null
			);
		}

		/* ------------------------------------------------------------ Ellipsis */

		/**
		 * 多行省略：超过 rows 行时收起，下面出「展开 / 收起」（没超出就不出）。
		 * expanded / defaultExpanded / onExpandedChange；expandText / collapseText 改文字。
		 */
		function Ellipsis(props) {
			const { children, content, rows = 2, expanded, defaultExpanded = false, onExpandedChange, expandText, collapseText, className, style } = props;
			const t = useT();
			const [open, setOpen] = useControllable(expanded, defaultExpanded, onExpandedChange);
			const ref = useRef(null);
			const [over, setOver] = useState(false);
			const measure = useCallback(() => {
				const el = ref.current;
				if (!el) return;
				const lh = parseFloat(getComputedStyle(el).lineHeight) || 22;
				setOver(el.scrollHeight > Math.ceil(lh * rows) + 2);
			}, [rows]);
			useLayoutEffect(measure, [measure, children, content, open]);
			useEffect(() => {
				if (typeof ResizeObserver === "undefined" || !ref.current) return undefined;
				const ro = new ResizeObserver(measure);
				ro.observe(ref.current);
				return () => ro.disconnect();
			}, [measure]);
			const clamped = !open;
			return h(
				"div",
				{ className: cx("qum-ellipsis", className), style },
				h("div", { ref, className: "qum-ellipsis-text", "data-clamped": flag(clamped), style: clamped ? { WebkitLineClamp: rows } : undefined }, content != null ? content : children),
				over
					? h(
							"button",
							{ type: "button", className: "qum-ellipsis-toggle", "aria-expanded": !!open, onClick: () => setOpen(!open) },
							open ? collapseText || t("m.display.collapse") : expandText || t("m.display.expand")
					  )
					: null
			);
		}
		function useControllable(v, d, fn) {
			return I.useControllable(v, d, fn);
		}

		/* ------------------------------------------------------------ Descriptions */

		function CopyValue(props) {
			const t = useT();
			const [st, setSt] = useState("idle");
			const timer = useRef(0);
			useEffect(() => () => clearTimeout(timer.current), []);
			const go = async () => {
				const ok = await ui.copyText(props.text);
				haptic(ok ? "success" : "error");
				setSt(ok ? "done" : "fail");
				clearTimeout(timer.current);
				timer.current = setTimeout(() => setSt("idle"), 1500);
			};
			const label = st === "done" ? t("m.display.copied") : st === "fail" ? t("m.display.copyFailed") : t("m.display.copy");
			return h(
				"button",
				{ type: "button", className: "qum-desc-copy", "data-state": st, "aria-label": label, onClick: go },
				h(st === "done" ? Icons.Check : Icons.Copy),
				st !== "idle" ? h("span", { className: "qum-desc-copied", role: "status" }, label) : null
			);
		}

		/**
		 * 键值列表（详情页）。items: [{ key, label, value, copy }]；copy: true（复制 value 的文字）或要复制的字符串。
		 * bordered: 分组卡片 + 细分隔线；layout: horizontal（默认，左标签右值）| vertical；labelWidth 默认 88；title 分组标题。
		 */
		function Descriptions(props) {
			const { items = [], bordered, layout = "horizontal", labelWidth = 88, title, className, style } = props;
			return h(
				"section",
				{ className: cx("qum-desc", className), style },
				title ? h("div", { className: "qum-desc-title" }, title) : null,
				h(
					"dl",
					{ className: "qum-desc-list", "data-bordered": flag(bordered), "data-layout": layout, style: { "--qum-desc-label": typeof labelWidth === "number" ? labelWidth + "px" : labelWidth } },
					items.map((it, i) => {
						const empty = it.value == null || it.value === "";
						const copyText = typeof it.copy === "string" ? it.copy : it.copy && (typeof it.value === "string" || typeof it.value === "number") ? String(it.value) : null;
						return h(
							"div",
							{ key: it.key || i, className: "qum-desc-item" },
							h("dt", null, it.label),
							h("dd", null, h("span", { className: "qum-desc-value", "data-empty": flag(empty) }, empty ? "—" : it.value), copyText ? h(CopyValue, { text: copyText }) : null)
						);
					})
				)
			);
		}

		/* ------------------------------------------------------------ Timeline */

		/** 时间线。items: [{ key, time, title, desc, tone, icon }]；tone: neutral | primary | ok | warn | danger | info。 */
		function Timeline(props) {
			const { items = [], className, style } = props;
			return h(
				"ol",
				{ className: cx("qum-timeline", className), style },
				items.map((it, i) =>
					h(
						"li",
						{ key: it.key || i, className: "qum-tl-item", "data-tone": it.tone || "neutral" },
						h("span", { className: "qum-tl-dot", "data-icon": flag(it.icon) }, it.icon || null),
						h(
							"div",
							{ className: "qum-tl-body" },
							h("div", { className: "qum-tl-head" }, h("span", { className: "qum-tl-title" }, it.title), it.time ? h("span", { className: "qum-tl-time" }, it.time) : null),
							it.desc ? h("div", { className: "qum-tl-desc" }, it.desc) : null
						)
					)
				)
			);
		}

		/* ------------------------------------------------------------ Swiper */

		/**
		 * 横向轮播：拖动 + 甩动切换，吸附；底部圆点；autoplay（interval 毫秒，按住时、减少动效时、页面隐藏时暂停）；loop 首尾相接。
		 * index / defaultIndex / onIndexChange；indicator: true | false；height。
		 */
		function Swiper(props) {
			const { children, index, defaultIndex = 0, onIndexChange, autoplay = false, interval = 4000, loop = false, indicator = true, height, className, style, "aria-label": ariaLabel } = props;
			const t = useT();
			const items = React.Children.toArray(children);
			const n = items.length;
			const [idxRaw, setIdx] = useControllable(index, defaultIndex, onIndexChange);
			const idx = clamp(idxRaw || 0, 0, Math.max(0, n - 1));
			const loopOn = loop && n > 1;
			const rootRef = useRef(null);
			const trackRef = useRef(null);
			const pos = useRef(loopOn ? idx + 1 : idx);
			const self = useRef(idx);
			const dragged = useRef(false);
			const [touching, setTouching] = useState(false);
			const [tick, setTick] = useState(0);
			const posOf = (i) => (loopOn ? i + 1 : i);
			const apply = (dx, anim) => {
				const tr = trackRef.current;
				if (!tr) return;
				tr.style.transition = anim ? "transform 380ms var(--qum-ease-sheet)" : "none";
				tr.style.transform = "translate3d(calc(" + -pos.current * 100 + "% + " + dx + "px),0,0)";
			};
			const fix = () => {
				// 循环：滑到克隆页后无动画跳回真页
				if (!loopOn) return;
				if (pos.current === 0) pos.current = n;
				else if (pos.current === n + 1) pos.current = 1;
				else return;
				apply(0, false);
			};
			const go = (p) => {
				fix();
				pos.current = loopOn ? clamp(p, 0, n + 1) : clamp(p, 0, n - 1);
				apply(0, true);
				const logical = loopOn ? (pos.current - 1 + n) % n : pos.current;
				self.current = logical;
				if (logical !== idx) setIdx(logical);
			};
			const goRef = useRef(go);
			goRef.current = go;
			useLayoutEffect(() => {
				apply(0, false);
			}, [n, loopOn]); // eslint-disable-line
			useLayoutEffect(() => {
				if (idx === self.current) return;
				self.current = idx;
				pos.current = posOf(idx);
				apply(0, true);
			}, [idx]); // eslint-disable-line
			useEffect(() => {
				const tr = trackRef.current;
				if (!tr) return undefined;
				const onEnd = (e) => e.target === tr && e.propertyName === "transform" && fix();
				tr.addEventListener("transitionend", onEnd);
				return () => tr.removeEventListener("transitionend", onEnd);
			}, [n, loopOn]); // eslint-disable-line
			useDrag(rootRef, {
				axis: "x",
				enabled: n > 1,
				onStart: () => {
					dragged.current = false;
					fix();
				},
				onMove: ({ dx }) => {
					dragged.current = true;
					const W = rootRef.current ? rootRef.current.clientWidth : 375;
					const atEdge = !loopOn && ((pos.current === 0 && dx > 0) || (pos.current === n - 1 && dx < 0));
					apply(atEdge ? rubber(dx, W) : clamp(dx, -W, W), false);
				},
				onEnd: ({ dx, vx, cancelled }) => {
					if (cancelled) {
						goRef.current(pos.current);
						return;
					}
					const W = rootRef.current ? rootRef.current.clientWidth : 375;
					let p = pos.current;
					if (dx < -W * 0.2 || (vx < -0.3 && dx < -20)) p += 1;
					else if (dx > W * 0.2 || (vx > 0.3 && dx > 20)) p -= 1;
					if (p !== pos.current) haptic("select");
					goRef.current(p);
				}
			});
			// 自动播放
			useEffect(() => {
				if (!autoplay || n < 2 || touching) return undefined;
				const timer = setTimeout(() => {
					if (reducedMotion(rootRef.current) || (typeof document !== "undefined" && document.hidden)) {
						// 不翻页，过一会再看
						setTick((x) => x + 1);
						return;
					}
					const g = goRef.current;
					if (loopOn) g(pos.current + 1);
					else g(pos.current >= n - 1 ? 0 : pos.current + 1);
				}, interval);
				return () => clearTimeout(timer);
			}, [autoplay, interval, n, touching, idx, loopOn, tick]); // eslint-disable-line
			const slides = loopOn ? [items[n - 1], ...items, items[0]] : items;
			return h(
				"div",
				{
					ref: rootRef,
					className: cx("qum-swiper", className),
					style: Object.assign({ height }, style),
					role: "region",
					"aria-roledescription": t("m.display.carousel"),
					"aria-label": ariaLabel,
					tabIndex: 0,
					onPointerDown: () => setTouching(true),
					onPointerUp: () => setTouching(false),
					onPointerCancel: () => setTouching(false),
					onPointerLeave: () => setTouching(false),
					onClickCapture: (e) => {
						if (dragged.current) {
							dragged.current = false;
							e.stopPropagation();
							e.preventDefault();
						}
					},
					onKeyDown: (e) => {
						if (e.target !== e.currentTarget) return;
						if (e.key === "ArrowRight") go(loopOn ? pos.current + 1 : Math.min(n - 1, pos.current + 1));
						else if (e.key === "ArrowLeft") go(loopOn ? pos.current - 1 : Math.max(0, pos.current - 1));
					}
				},
				h(
					"div",
					{ ref: trackRef, className: "qum-swiper-track", "aria-live": autoplay ? "off" : "polite" },
					slides.map((el, i) => {
						const clone = loopOn && (i === 0 || i === n + 1);
						const real = loopOn ? (i - 1 + n) % n : i;
						return h(
							"div",
							{
								key: clone ? "clone-" + i : "s-" + real,
								className: "qum-swiper-slide",
								role: "group",
								"aria-roledescription": t("m.display.slideRole"),
								"aria-label": t("m.display.slide", { i: real + 1, n }),
								"aria-hidden": clone || real !== idx ? true : undefined,
								inert: clone || real !== idx ? "" : undefined
							},
							el
						);
					})
				),
				indicator && n > 1
					? h(
							"div",
							{ className: "qum-swiper-dots", "aria-hidden": true },
							items.map((_, i) => h("span", { key: i, className: "qum-swiper-dot", "data-active": flag(i === idx) }))
					  )
					: null
			);
		}

		/* ------------------------------------------------------------ NumberRoll / CountDown */

		const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
		/** 数字变化时每一位滚动到新值。value 数字或字符串；format(value) 自定显示（如千分位）。 */
		function NumberRoll(props) {
			const { value, format, className, style } = props;
			const text = format ? String(format(value)) : String(value == null ? "" : value);
			const chars = Array.from(text);
			return h(
				"span",
				{ className: cx("qum-roll", className), style },
				h("span", { className: "qum-roll-sr" }, text),
				chars.map((ch, i) => {
					const key = chars.length - i;
					if (!/[0-9]/.test(ch)) return h("span", { key: "c" + key, className: "qum-roll-char", "aria-hidden": true }, ch);
					return h(
						"span",
						{ key: "d" + key, className: "qum-roll-col", "aria-hidden": true },
						h("span", { className: "qum-roll-sizer" }, "0"),
						h("span", { className: "qum-roll-strip", style: { transform: "translateY(" + -Number(ch) * 10 + "%)" } }, DIGITS.map((d) => h("span", { key: d }, d)))
					);
				})
			);
		}

		function pad2(v) {
			return v < 10 ? "0" + v : String(v);
		}
		/** 剩余秒数 → 按格式出字：DD / HH / mm / ss（大写或小写都行，没写的单位并到下一级）。 */
		function formatLeft(left, format) {
			const f = format || "mm:ss";
			const hasD = /D/i.test(f);
			const hasH = /H/i.test(f);
			const hasM = /m/.test(f) || /M/.test(f);
			let rest = left;
			const d = hasD ? Math.floor(rest / 86400) : 0;
			rest -= d * 86400;
			const hh = hasH ? Math.floor(rest / 3600) : 0;
			rest -= hh * 3600;
			const mm = hasM ? Math.floor(rest / 60) : 0;
			rest -= mm * 60;
			const parts = { days: d, hours: hh, minutes: mm, seconds: rest, total: left };
			const text = f.replace(/DD|D|HH|H|hh|h|mm|MM|ss|SS|s|S/g, (tok) => {
				const c = tok[0].toLowerCase();
				const v = c === "d" ? d : c === "h" ? hh : c === "m" ? mm : rest;
				return tok.length === 2 ? pad2(v) : String(v);
			});
			return { text, parts };
		}
		/**
		 * 倒计时。seconds（从挂载 / 改变时开始数）或 until（时间点：Date / 毫秒 / 字符串）；format 默认 "mm:ss"；
		 * paused；onEnd()；children(left, parts) 自定渲染，如 (s) => s + " 秒后重新获取"。
		 */
		function CountDown(props) {
			const { seconds, until, format, paused, onEnd, children, className, style } = props;
			const target = () => (until != null ? new Date(until).getTime() : Date.now() + (seconds || 0) * 1000);
			const [end, setEnd] = useState(target);
			const first = useRef(true);
			useEffect(() => {
				if (first.current) first.current = false;
				else setEnd(target());
			}, [seconds, until]); // eslint-disable-line
			const calc = (e) => Math.max(0, Math.ceil((e - Date.now()) / 1000));
			const [left, setLeft] = useState(() => calc(end));
			const remain = useRef(null);
			const endCb = useRef(onEnd);
			endCb.current = onEnd;
			const fired = useRef(false);
			useEffect(() => {
				fired.current = false;
			}, [end]);
			useEffect(() => {
				if (paused) {
					// 暂停：记下还剩多少，恢复时从这里接着数
					remain.current = end - Date.now();
					return undefined;
				}
				if (remain.current != null) {
					const r = remain.current;
					remain.current = null;
					setEnd(Date.now() + r);
					return undefined;
				}
				let timer = 0;
				const tick = () => {
					const v = calc(end);
					setLeft(v);
					if (v <= 0) {
						if (!fired.current) {
							fired.current = true;
							if (endCb.current) endCb.current();
						}
						return;
					}
					const ms = (end - Date.now()) % 1000;
					timer = setTimeout(tick, (ms <= 0 ? 1000 : ms) + 15);
				};
				tick();
				return () => clearTimeout(timer);
			}, [end, paused]); // eslint-disable-line
			const out = formatLeft(left, format);
			return h("span", { className: cx("qum-countdown", className), style, role: "timer", "aria-live": "off" }, typeof children === "function" ? children(left, out.parts) : out.text);
		}

		/* ------------------------------------------------------------ QRCode（编码器） */

		// 纠错 M，版本 1–10：[每块纠错码字数, [块数, 每块数据码字], [块数, 每块数据码字]]
		const QR_M = [null, [10, [1, 16]], [16, [1, 28]], [26, [1, 44]], [18, [2, 32]], [24, [2, 43]], [16, [4, 27]], [18, [4, 31]], [22, [2, 38], [2, 39]], [22, [3, 36], [2, 37]], [26, [4, 43], [1, 44]]];
		const QR_ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
		const GF_EXP = new Uint8Array(512);
		const GF_LOG = new Uint8Array(256);
		(function () {
			let x = 1;
			for (let i = 0; i < 255; i++) {
				GF_EXP[i] = x;
				GF_LOG[x] = i;
				x <<= 1;
				if (x & 0x100) x ^= 0x11d;
			}
			for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
		})();
		const gfMul = (a, b) => (a && b ? GF_EXP[GF_LOG[a] + GF_LOG[b]] : 0);
		function rsGenerator(deg) {
			let g = [1];
			for (let i = 0; i < deg; i++) {
				const next = new Array(g.length + 1).fill(0);
				for (let j = 0; j < g.length; j++) {
					next[j] ^= g[j];
					next[j + 1] ^= gfMul(g[j], GF_EXP[i]);
				}
				g = next;
			}
			return g;
		}
		function rsEncode(data, deg) {
			const gen = rsGenerator(deg);
			const res = new Array(deg).fill(0);
			for (const b of data) {
				const f = b ^ res.shift();
				res.push(0);
				for (let i = 0; i < deg; i++) res[i] ^= gfMul(gen[i + 1], f);
			}
			return res;
		}
		function utf8(str) {
			if (typeof TextEncoder !== "undefined") return Array.from(new TextEncoder().encode(str));
			return Array.from(unescape(encodeURIComponent(str)), (c) => c.charCodeAt(0));
		}
		function bch(value, poly, polyDeg) {
			let v = value << polyDeg;
			const msb = (x) => 31 - Math.clz32(x);
			while (v && msb(v) >= polyDeg) v ^= poly << (msb(v) - polyDeg);
			return (value << polyDeg) | v;
		}
		const MASKS = [
			(i, j) => (i + j) % 2 === 0,
			(i) => i % 2 === 0,
			(i, j) => j % 3 === 0,
			(i, j) => (i + j) % 3 === 0,
			(i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
			(i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
			(i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
			(i, j) => (((i * j) % 3) + ((i + j) % 2)) % 2 === 0
		];
		function penalty(m, size) {
			let p = 0;
			const at = (r, c) => m[r * size + c];
			for (let r = 0; r < size; r++) {
				// 规则 1：连续同色（行、列）
				let runR = 0;
				let runC = 0;
				let lastR = -1;
				let lastC = -1;
				let bitsR = 0;
				let bitsC = 0;
				for (let c = 0; c < size; c++) {
					const a = at(r, c);
					if (a === lastR) runR++;
					else {
						if (runR >= 5) p += 3 + runR - 5;
						lastR = a;
						runR = 1;
					}
					const b = at(c, r);
					if (b === lastC) runC++;
					else {
						if (runC >= 5) p += 3 + runC - 5;
						lastC = b;
						runC = 1;
					}
					// 规则 3：1:1:3:1:1 加 4 格浅色
					bitsR = ((bitsR << 1) & 0x7ff) | a;
					bitsC = ((bitsC << 1) & 0x7ff) | b;
					if (c >= 10) {
						if (bitsR === 0x5d0 || bitsR === 0x05d) p += 40;
						if (bitsC === 0x5d0 || bitsC === 0x05d) p += 40;
					}
				}
				if (runR >= 5) p += 3 + runR - 5;
				if (runC >= 5) p += 3 + runC - 5;
			}
			// 规则 2：2×2 同色块
			for (let r = 0; r < size - 1; r++)
				for (let c = 0; c < size - 1; c++) {
					const s = at(r, c) + at(r, c + 1) + at(r + 1, c) + at(r + 1, c + 1);
					if (s === 0 || s === 4) p += 3;
				}
			// 规则 4：深浅比例
			let dark = 0;
			for (let i = 0; i < m.length; i++) dark += m[i];
			p += Math.abs(Math.ceil((dark * 100) / m.length / 5) - 10) * 10;
			return p;
		}

		/**
		 * 二维码编码（字节模式，UTF-8，纠错 M，版本 1–10，自动选掩码）。
		 * 返回 { size, version, mask, modules: Uint8Array（行优先，1 = 深色） }；太长返回 null。
		 */
		function qrMatrix(text, opts) {
			const bytes = utf8(String(text == null ? "" : text));
			const o = opts || {};
			let version = 0;
			for (let v = o.minVersion || 1; v <= 10; v++) {
				const e = QR_M[v];
				const dataCw = e[1][0] * e[1][1] + (e[2] ? e[2][0] * e[2][1] : 0);
				const cc = v < 10 ? 8 : 16;
				if (4 + cc + bytes.length * 8 <= dataCw * 8) {
					version = v;
					break;
				}
			}
			if (!version) return null;
			const spec = QR_M[version];
			const groups = [spec[1]].concat(spec[2] ? [spec[2]] : []);
			const dataCw = groups.reduce((s, g) => s + g[0] * g[1], 0);
			// 比特流
			const bits = [];
			const put = (val, len) => {
				for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
			};
			put(4, 4);
			put(bytes.length, version < 10 ? 8 : 16);
			bytes.forEach((b) => put(b, 8));
			const cap = dataCw * 8;
			put(0, Math.min(4, cap - bits.length));
			while (bits.length % 8) bits.push(0);
			const data = [];
			for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
			for (let pad = 0; data.length < dataCw; pad++) data.push(pad % 2 ? 0x11 : 0xec);
			// 分块 + 纠错 + 交织
			const blocks = [];
			const ecs = [];
			let off = 0;
			for (const g of groups)
				for (let b = 0; b < g[0]; b++) {
					const blk = data.slice(off, off + g[1]);
					off += g[1];
					blocks.push(blk);
					ecs.push(rsEncode(blk, spec[0]));
				}
			const words = [];
			const maxLen = Math.max.apply(null, blocks.map((b) => b.length));
			for (let i = 0; i < maxLen; i++) blocks.forEach((b) => i < b.length && words.push(b[i]));
			for (let i = 0; i < spec[0]; i++) ecs.forEach((e) => words.push(e[i]));
			// 矩阵
			const size = version * 4 + 17;
			const mod = new Uint8Array(size * size);
			const res = new Uint8Array(size * size);
			const set = (r, c, v) => {
				mod[r * size + c] = v ? 1 : 0;
				res[r * size + c] = 1;
			};
			const finder = (r0, c0) => {
				for (let r = -1; r <= 7; r++)
					for (let c = -1; c <= 7; c++) {
						const rr = r0 + r;
						const cc = c0 + c;
						if (rr < 0 || cc < 0 || rr >= size || cc >= size) continue;
						const inRing = r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6);
						const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
						set(rr, cc, inRing || inCore);
					}
			};
			finder(0, 0);
			finder(0, size - 7);
			finder(size - 7, 0);
			for (let i = 8; i < size - 8; i++) {
				set(6, i, i % 2 === 0);
				set(i, 6, i % 2 === 0);
			}
			const al = QR_ALIGN[version];
			for (const r of al)
				for (const c of al) {
					if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue; // 和定位图形重叠
					for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
				}
			// 格式信息位置先占上（深色模块也在这里）
			for (let i = 0; i < 9; i++) {
				res[8 * size + i] = 1;
				res[i * size + 8] = 1;
			}
			for (let i = 0; i < 8; i++) {
				res[8 * size + (size - 1 - i)] = 1;
				res[(size - 1 - i) * size + 8] = 1;
			}
			set(size - 8, 8, 1);
			// 版本信息（7 及以上）
			if (version >= 7) {
				const vb = bch(version, 0x1f25, 12);
				for (let i = 0; i < 18; i++) {
					const bit = (vb >> i) & 1;
					const a = Math.floor(i / 3);
					const b = (i % 3) + size - 11;
					set(a, b, bit);
					set(b, a, bit);
				}
			}
			// 放数据：从右下角开始两列一组之字形
			let bitIdx = 0;
			const total = words.length * 8;
			let up = true;
			for (let col = size - 1; col > 0; col -= 2) {
				if (col === 6) col--;
				for (let k = 0; k < size; k++) {
					const r = up ? size - 1 - k : k;
					for (let d = 0; d < 2; d++) {
						const c = col - d;
						if (res[r * size + c]) continue;
						let v = 0;
						if (bitIdx < total) v = (words[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
						bitIdx++;
						mod[r * size + c] = v;
					}
				}
				up = !up;
			}
			// 格式信息：纠错 M = 00
			const writeFormat = (m, mask) => {
				const f = bch(mask, 0x537, 10) ^ 0x5412;
				for (let i = 0; i < 15; i++) {
					const bit = (f >> i) & 1;
					// 左上竖条 / 右上 + 左下
					if (i < 6) m[i * size + 8] = bit;
					else if (i < 8) m[(i + 1) * size + 8] = bit;
					else m[(size - 15 + i) * size + 8] = bit;
					if (i < 8) m[8 * size + (size - 1 - i)] = bit;
					else if (i < 9) m[8 * size + (15 - i)] = bit;
					else m[8 * size + (15 - i - 1)] = bit;
				}
				m[(size - 8) * size + 8] = 1;
			};
			let best = null;
			const masks = o.mask != null ? [o.mask] : [0, 1, 2, 3, 4, 5, 6, 7];
			for (const mk of masks) {
				const m = new Uint8Array(mod);
				const fn = MASKS[mk];
				for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (!res[r * size + c] && fn(r, c)) m[r * size + c] ^= 1;
				writeFormat(m, mk);
				const p = penalty(m, size);
				if (!best || p < best.p) best = { p, m, mk };
			}
			return { size, version, mask: best.mk, modules: best.m };
		}

		/**
		 * 二维码（SVG）。value；size 像素，默认 184；margin 静区模块数，默认 2；logo 中心放的元素；logoSize 占边长比例（默认 0.22）。
		 * 默认画在浅色底上（深色模式下反色码有些扫码器认不出）；followTheme 时用当前主题的 --qu-fg / --qu-bg。
		 */
		function QRCode(props) {
			const { value, size = 184, margin = 2, logo, logoSize = 0.22, followTheme, label, className, style } = props;
			const t = useT();
			const q = useMemo(() => qrMatrix(value), [value]);
			if (!q) return h("div", { className: cx("qum-qr", className), "data-error": "", style: Object.assign({ width: size, height: size }, style), role: "img", "aria-label": t("m.display.qrTooLong") }, t("m.display.qrTooLong"));
			const n = q.size;
			let d = "";
			for (let r = 0; r < n; r++) {
				let c = 0;
				while (c < n) {
					if (!q.modules[r * n + c]) {
						c++;
						continue;
					}
					let e = c;
					while (e < n && q.modules[r * n + e]) e++;
					d += "M" + (c + margin) + " " + (r + margin) + "h" + (e - c) + "v1h-" + (e - c) + "z";
					c = e;
				}
			}
			const vb = n + margin * 2;
			const lg = Math.round(size * logoSize);
			return h(
				"div",
				{
					className: cx("qum-qr", className),
					"data-qu-mode": followTheme ? undefined : "light",
					style: Object.assign({ width: size, height: size }, style),
					role: "img",
					"aria-label": label || t("m.display.qrcode")
				},
				h("svg", { viewBox: "0 0 " + vb + " " + vb, width: size, height: size, shapeRendering: "crispEdges", "aria-hidden": true }, h("rect", { className: "qum-qr-bg", width: vb, height: vb }), h("path", { className: "qum-qr-fg", d })),
				logo ? h("span", { className: "qum-qr-logo", style: { width: lg, height: lg } }, logo) : null
			);
		}

		return { StatusDot, Avatar, AvatarStack, Badge, Tag, Chip, Image, ImagePreview, FileCard, FileGroup, MediaCard, Ellipsis, Descriptions, Timeline, Swiper, NumberRoll, CountDown, QRCode, qrMatrix };
	});
})(typeof globalThis !== "undefined" ? globalThis : this);
