/* 移动端预览：展示类组件（display.js）的演示。 */
(function () {
	"use strict";
	const G = "展示";

	/* 演示用的假图片（SVG data URI，代替真实照片） */
	function pic(a, b, shape) {
		const s =
			'<svg xmlns="http://www.w3.org/2000/svg" width="900" height="' +
			(shape === "tall" ? 1400 : shape === "wide" ? 520 : 900) +
			'" viewBox="0 0 900 ' +
			(shape === "tall" ? 1400 : shape === "wide" ? 520 : 900) +
			'"><rect width="100%" height="100%" fill="' +
			a +
			'"/><circle cx="680" cy="220" r="110" fill="' +
			b +
			'" opacity=".85"/><path d="M0 760 L260 470 L470 690 L620 560 L900 820 V2000 H0Z" fill="' +
			b +
			'" opacity=".55"/></svg>';
		return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(s);
	}
	const PICS = [
		{ src: pic("#cfe0f5", "#5d86c4"), alt: "海边" },
		{ src: pic("#f4dccb", "#c7703f", "tall"), alt: "黄昏" },
		{ src: pic("#d7ecd9", "#4f9a5c"), alt: "山谷" },
		{ src: pic("#e6dcf3", "#7b5bb7", "wide"), alt: "门店图表" },
		{ src: pic("#f6e7b8", "#b8871d"), alt: "麦田" },
		{ src: "data:image/png;base64,broken", alt: "损坏的图片" }
	];
	const FACE = pic("#e8d5c4", "#a0674a");

	/* 演示里的小按钮（不依赖别的分类） */
	function Btn(h, props, label) {
		const primary = props.primary;
		return h(
			"button",
			{
				type: "button",
				onClick: props.onClick,
				disabled: props.disabled,
				style: Object.assign(
					{
						appearance: "none",
						border: 0,
						height: props.big ? 50 : 40,
						padding: "0 16px",
						borderRadius: 12,
						font: "inherit",
						fontSize: props.big ? 17 : 15,
						fontWeight: 600,
						background: primary ? "var(--qu-primary)" : "var(--qu-fill)",
						color: primary ? "var(--qu-on-primary)" : "var(--qu-fg)",
						opacity: props.disabled ? 0.5 : 1,
						width: props.block ? "100%" : undefined,
						whiteSpace: "nowrap"
					},
					props.style
				)
			},
			label
		);
	}
	const sec = (h, title) => h("div", { style: { fontSize: 13, color: "var(--qu-muted)", margin: "18px 0 10px" } }, title);
	const row = (h, children, style) => h("div", { style: Object.assign({ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }, style) }, children);

	/* ---------------- 头像、角标、标签、胶囊 ---------------- */
	qiaoMobileDemo({
		id: "display-avatar",
		group: G,
		title: "头像 · 角标 · 标签 · 胶囊",
		desc: "Avatar 状态点 / 角标 / 图片失败回首字；AvatarStack；Badge 贴角；Tag 六种色调；Chip 可选、可移除",
		render({ m, h, React, Page, ui }) {
			function Demo() {
				const [picked, setPicked] = React.useState(["写作", "会议"]);
				const [tags, setTags] = React.useState(["合同", "周报", "门店"]);
				const toggle = (k) => setPicked((p) => (p.includes(k) ? p.filter((x) => x !== k) : p.concat(k)));
				const I = ui.Icons;
				return h(
					Page,
					{ title: "展示", padded: true },
					sec(h, "头像"),
					row(h, [
						h(m.Avatar, { key: 1, name: "小巧", status: "online", size: 48 }),
						h(m.Avatar, { key: 2, name: "数据", color: "#86684d", status: "busy", size: 48 }),
						h(m.Avatar, { key: 3, name: "Lucy Chen", src: FACE, status: "offline", size: 48 }),
						h(m.Avatar, { key: 4, name: "Alex", src: "data:image/png;base64,x", status: "error", size: 48 }),
						h(m.Avatar, { key: 5, name: "合同助手", square: true, badge: 3, size: 48 }),
						h(m.Avatar, { key: 6, name: "设计", square: true, color: "#5b6fb3", badge: true, size: 48 })
					]),
					row(
						h,
						[
							h(m.AvatarStack, { key: 1, max: 4, size: 32 }, h(m.Avatar, { name: "小巧" }), h(m.Avatar, { name: "数据", color: "#86684d" }), h(m.Avatar, { name: "Lucy", src: FACE }), h(m.Avatar, { name: "文案", color: "#3f8a6b" }), h(m.Avatar, { name: "设计" }), h(m.Avatar, { name: "法务" })),
							h(m.Avatar, { key: 2, name: "小", size: 28 }),
							h(m.Avatar, { key: 3, name: "小巧", size: 36, onClick: () => ui.toast && null })
						],
						{ marginTop: 14 }
					),
					sec(h, "角标"),
					row(h, [
						h(m.Badge, { key: 1, count: 3 }),
						h(m.Badge, { key: 2, count: 128 }),
						h(m.Badge, { key: 3, count: 12, tone: "primary" }),
						h(m.Badge, { key: 4, count: 7, tone: "neutral" }),
						h(m.Badge, { key: 5, dot: true, label: "有新消息" }),
						h(m.Badge, { key: 6, count: 5 }, h("span", { style: { display: "grid", placeItems: "center", width: 40, height: 40, borderRadius: 12, background: "var(--qu-fill)" } }, h(I.Bell, { width: 20, height: 20 }))),
						h(m.Badge, { key: 7, dot: true }, h("span", { style: { display: "grid", placeItems: "center", width: 40, height: 40, borderRadius: 12, background: "var(--qu-fill)" } }, h(I.Settings, { width: 20, height: 20 })))
					]),
					sec(h, "标签"),
					row(
						h,
						[
							h(m.Tag, { key: 1 }, "已完成"),
							h(m.Tag, { key: 2, tone: "primary" }, "新"),
							h(m.Tag, { key: 3, tone: "ok", dot: true }, "在线"),
							h(m.Tag, { key: 4, tone: "warn" }, "等你确认"),
							h(m.Tag, { key: 5, tone: "danger" }, "失败"),
							h(m.Tag, { key: 6, tone: "info" }, "进行中"),
							h(m.Tag, { key: 7, tone: "primary", outline: true, round: true }, "Plus"),
							h(m.Tag, { key: 8, size: "sm", tone: "ok" }, "小"),
							h(m.Tag, { key: 9, size: "lg", tone: "info", icon: h(I.Sparkle) }, "自动模式")
						],
						{ gap: 8 }
					),
					row(
						h,
						tags.map((k) => h(m.Tag, { key: k, size: "lg", round: true, onClose: () => setTags((l) => l.filter((x) => x !== k)) }, k)),
						{ gap: 8, marginTop: 10 }
					),
					sec(h, "胶囊"),
					row(
						h,
						["写作", "合同", "会议", "数据"].map((k) => h(m.Chip, { key: k, selected: picked.includes(k), onClick: () => toggle(k) }, k)),
						{ gap: 8 }
					),
					row(h, [h(m.Chip, { key: 1, icon: h(I.Plus), onClick: () => {} }, "添加"), h(m.Chip, { key: 2, onClose: () => {} }, "门店周报"), h(m.Chip, { key: 3, disabled: true, selected: false }, "不可用")], { gap: 8, marginTop: 10 })
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- 图片 + 看图 ---------------- */
	qiaoMobileDemo({
		id: "display-image",
		group: G,
		title: "图片 · 看图",
		desc: "Image 懒加载、占位微光、失败兜底；点开 ImagePreview：左右滑、双指 / 双击缩放、下滑关闭",
		render({ m, h, React, Page, ui, phoneId }) {
			function Demo() {
				const [open, setOpen] = React.useState(false);
				const [index, setIndex] = React.useState(0);
				const [late, setLate] = React.useState(null);
				const [saved, setSaved] = React.useState("");
				const reload = () => {
					setLate(null);
					setTimeout(() => setLate(PICS[2].src), 2500);
				};
				React.useEffect(reload, []);
				const show = (i) => {
					setIndex(i);
					setOpen(true);
				};
				return h(
					Page,
					{ title: "相册", padded: true },
					h(
						"div",
						{ style: { display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 4, marginTop: 4 } },
						PICS.map((p, i) => h(m.Image, { key: i, src: p.src, alt: p.alt, aspect: 1, radius: 6, onClick: () => show(i) }))
					),
					sec(h, "加载中 / 圆角 / 比例"),
					h(
						"div",
						{ style: { display: "flex", gap: 10, alignItems: "flex-start" } },
						h(m.Image, { src: late, alt: "山谷", aspect: "4/3", radius: 12, style: { width: 160 } }),
						h(m.Image, { src: PICS[3].src, alt: "门店图表", aspect: "16/9", fit: "contain", radius: 12, style: { flex: 1 } })
					),
					h("div", { style: { marginTop: 10 } }, Btn(h, { onClick: reload }, "重新加载")),
					saved ? h("div", { style: { marginTop: 10, fontSize: 14, color: "var(--qu-ok-text)" } }, saved) : null,
					h(m.ImagePreview, {
						open,
						images: PICS,
						index,
						onIndexChange: setIndex,
						onClose: () => setOpen(false),
						actions: [
							{
								key: "save",
								label: "保存",
								icon: h(ui.Icons.Download),
								onClick: (img) => {
									setSaved("已保存「" + img.alt + "」");
									if (m.toast) m.toast("已保存到相册", { tone: "ok", scope: phoneId });
								}
							},
							{ key: "share", label: "发给小巧", icon: h(ui.Icons.Sparkle), onClick: () => setOpen(false) },
							{
								key: "more",
								label: "更多",
								icon: h(ui.Icons.More),
								onClick: () =>
									m.showActionSheet &&
									m.showActionSheet({ scope: phoneId, actions: [{ key: "copy", label: "复制图片" }, { key: "kb", label: "存到知识库" }, { key: "del", label: "删除", danger: true }] })
							}
						]
					}),
					m.FeedbackHost ? h(m.FeedbackHost, { scope: phoneId }) : null
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- 文件卡 ---------------- */
	qiaoMobileDemo({
		id: "display-file",
		group: G,
		title: "文件卡",
		desc: "按扩展名配色；长文件名中间省略保留扩展名；上传进度、失败重试、移除；卡片式 tile",
		render({ m, h, React, Page, ui }) {
			function Demo() {
				const [p, setP] = React.useState(12);
				const [failed, setFailed] = React.useState(true);
				React.useEffect(() => {
					const t = setInterval(() => setP((x) => (x >= 100 ? 8 : x + 4)), 300);
					return () => clearInterval(t);
				}, []);
				const files = [
					{ name: "2026 年第四季度门店经营分析报告（终版 - 给老板看）.docx", size: 284123, meta: "10:24" },
					{ name: "11 月销售明细.xlsx", size: 1820311, meta: "昨天" },
					{ name: "发布会.pptx", size: 23812000, meta: "周一" },
					{ name: "租赁合同扫描件.pdf", size: 912000 }
				];
				return h(
					Page,
					{ title: "文件", padded: true },
					h(
						"div",
						{ style: { display: "flex", flexDirection: "column", gap: 8 } },
						files.map((f) => h(m.FileCard, Object.assign({ key: f.name, onClick: () => {} }, f))),
						h(m.FileCard, { name: "门店照片-南京西路店-001.jpg", size: 2400000, thumb: PICS[0].src, meta: "小巧生成", onClick: () => {} }),
						h(m.FileCard, { name: "会议录音.m4a", size: p * 120000, progress: p, onRemove: () => {} }),
						failed
							? h(m.FileCard, { name: "产品演示视频-第三版-最终.mp4", size: 88000000, status: "error", onRetry: () => setFailed(false), onRemove: () => {} })
							: h(m.FileCard, { name: "产品演示视频-第三版-最终.mp4", size: 88000000, progress: 40 }),
						h(m.FileCard, {
							name: "数据导出.zip",
							size: 51200000,
							actions: h("button", { type: "button", className: "qum-file-btn", "aria-label": "下载" }, h(ui.Icons.Download, { width: 18, height: 18 }))
						})
					),
					sec(h, "卡片式"),
					h(
						"div",
						{ style: { display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8 } },
						h(m.FileCard, { layout: "tile", name: "部署脚本.sh", size: 2048, onClick: () => {} }),
						h(m.FileCard, { layout: "tile", name: "封面.png", thumb: PICS[4].src, size: 640000, onClick: () => {} }),
						h(m.FileCard, { layout: "tile", name: "Makefile", size: 3200, onClick: () => {} })
					)
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- 详情页：Ellipsis + Descriptions + Timeline ---------------- */
	qiaoMobileDemo({
		id: "display-detail",
		group: G,
		title: "详情页 · 省略 · 键值 · 时间线",
		desc: "Ellipsis 超出才出「展开」；Descriptions 可复制（震动 + 已复制）；Timeline 色调",
		render({ m, h, Page, ui }) {
			const I = ui.Icons;
			return h(
				Page,
				{ title: "任务详情", padded: true },
				h("div", { style: { display: "flex", gap: 8, alignItems: "center", margin: "2px 0 10px" } }, h(m.Tag, { tone: "info", dot: true }, "进行中"), h(m.Tag, null, "数据")),
				h(m.Ellipsis, {
					rows: 3,
					content:
						"整理 11 月南京西路店和静安寺店的销售明细，按周汇总客流、客单价和复购率，和 10 月对比，找出下滑最明显的三个品类，并给出可以在下周执行的调整建议。图表用门店统一模板，结论写在第一页，附上数据来源和口径说明。"
				}),
				h("div", { style: { height: 6 } }),
				h(m.Ellipsis, { rows: 2, content: "这一段很短，不会出现展开。" }),
				h("div", { style: { height: 18 } }),
				h(m.Descriptions, {
					bordered: true,
					items: [
						{ label: "负责助手", value: h("span", { style: { display: "inline-flex", alignItems: "center", gap: 6 } }, h(m.Avatar, { name: "数据", size: 22, color: "#86684d" }), "数据") },
						{ label: "电脑", value: "办公室的 MacBook Pro" },
						{ label: "任务编号", value: "T-20261201-0457", copy: true },
						{ label: "创建时间", value: "12月1日 09:12" },
						{ label: "截止", value: "" }
					]
				}),
				sec(h, "进度"),
				h(m.Timeline, {
					items: [
						{ title: "生成图表", time: "10:42", desc: "正在画第 3 张，共 5 张", tone: "primary" },
						{ title: "汇总数据", time: "10:20", desc: "读了 2 个表格、1,284 行", tone: "ok", icon: h(I.Ok) },
						{ title: "缺少 10 月数据", time: "10:05", desc: "已从知识库补齐", tone: "warn" },
						{ title: "上传失败一次", time: "09:58", tone: "danger" },
						{ title: "创建任务", time: "09:12", desc: "来自你在小巧里的一句话" }
					]
				})
			);
		}
	});

	/* ---------------- 欢迎页轮播 ---------------- */
	qiaoMobileDemo({
		id: "display-swiper",
		group: G,
		title: "欢迎页轮播",
		desc: "Swiper：拖动 / 甩动切换，循环，自动播放（按住和减少动效时暂停）",
		render({ m, h, React }) {
			const slides = [
				{ t: "交给小巧", d: "说一句话，电脑上的活它来做", c: "--qu-primary", icon: "巧" },
				{ t: "随时看进度", d: "任务在哪一步，手机上一眼看清", c: "--qu-ok", icon: "进" },
				{ t: "文件随手带走", d: "做好的表格、报告直接在手机上打开", c: "--qu-info", icon: "文" }
			];
			function Demo() {
				const [i, setI] = React.useState(0);
				return h(
					"div",
					{ style: { position: "absolute", inset: 0, display: "flex", flexDirection: "column", paddingTop: "var(--qum-safe-top)", paddingBottom: "calc(var(--qum-safe-bottom) + 16px)" } },
					h(
						m.Swiper,
						{ loop: true, autoplay: true, interval: 3500, index: i, onIndexChange: setI, style: { flex: 1 }, "aria-label": "欢迎" },
						slides.map((s) =>
							h(
								"div",
								{ key: s.t, style: { height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 18, padding: "0 32px 40px", textAlign: "center" } },
								h(
									"div",
									{ style: { width: 180, height: 180, borderRadius: 48, display: "grid", placeItems: "center", background: "color-mix(in srgb, var(" + s.c + ") 14%, var(--qu-bg))", color: "var(" + s.c + ")", fontSize: 72, fontWeight: 700 } },
									s.icon
								),
								h("div", { style: { fontSize: 26, fontWeight: 700 } }, s.t),
								h("div", { style: { fontSize: 16, color: "var(--qu-muted)" } }, s.d)
							)
						)
					),
					h("div", { style: { padding: "0 16px", display: "flex", flexDirection: "column", gap: 10 } }, Btn(h, { primary: true, big: true, block: true }, "手机号登录"), Btn(h, { big: true, block: true }, "扫码登录")),
					h("div", { style: { padding: "16px 16px 0" } }, h(m.Swiper, { indicator: true, style: { height: 92, borderRadius: 14, background: "var(--qu-surface-2)" } }, ["今天试试：整理本周会议纪要", "今天试试：把发票拍照记账", "今天试试：给客户写一封跟进邮件"].map((x) => h("div", { key: x, style: { height: "100%", display: "flex", alignItems: "center", padding: "0 18px 14px", fontSize: 15 } }, x))))
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- 数字滚动 + 倒计时 ---------------- */
	qiaoMobileDemo({
		id: "display-number",
		group: G,
		title: "数字滚动 · 倒计时",
		desc: "NumberRoll 每一位滚到新值；CountDown 验证码 / 活动倒计时，render prop 自定文字",
		render({ m, h, React, Page }) {
			function Demo() {
				const [credits, setCredits] = React.useState(12860);
				const [tasks, setTasks] = React.useState(7);
				const [sent, setSent] = React.useState(0);
				const [ended, setEnded] = React.useState(false);
				const until = React.useMemo(() => Date.now() + (2 * 3600 + 15 * 60 + 8) * 1000, []);
				return h(
					Page,
					{ title: "额度", padded: true },
					h(
						"div",
						{ style: { padding: 18, borderRadius: 16, background: "var(--qu-surface-2)" } },
						h("div", { style: { fontSize: 14, color: "var(--qu-muted)" } }, "剩余积分"),
						h("div", { style: { fontSize: 40, fontWeight: 700, margin: "4px 0 12px" } }, h(m.NumberRoll, { value: credits, format: (v) => v.toLocaleString("en-US") })),
						h("div", { style: { display: "flex", gap: 8 } }, Btn(h, { onClick: () => setCredits((c) => c + 1000 + Math.round(Math.random() * 400)) }, "充值"), Btn(h, { onClick: () => setCredits((c) => Math.max(0, c - 137)) }, "用掉 137"))
					),
					h(
						"div",
						{ style: { display: "flex", alignItems: "center", gap: 10, marginTop: 16, fontSize: 16 } },
						"进行中的任务",
						h("b", { style: { fontSize: 22 } }, h(m.NumberRoll, { value: tasks })),
						Btn(h, { onClick: () => setTasks((x) => x + 1), style: { marginLeft: "auto", height: 36 } }, "+1")
					),
					sec(h, "验证码"),
					h(
						"div",
						{ style: { display: "flex", gap: 8 } },
						h("div", { style: { flex: 1, height: 50, borderRadius: 14, background: "var(--qu-fill)", display: "flex", alignItems: "center", padding: "0 14px", color: "var(--qu-subtle)" } }, "6 位验证码"),
						sent
							? Btn(h, { disabled: true, big: true, style: { fontWeight: 500, fontSize: 15 } }, h(m.CountDown, { key: sent, seconds: 60, onEnd: () => setSent(0) }, (s) => s + " 秒后重新获取"))
							: Btn(h, { big: true, onClick: () => setSent(Date.now()), style: { fontSize: 15 } }, "获取验证码")
					),
					sec(h, "限时活动"),
					h(
						"div",
						{ style: { display: "flex", alignItems: "center", gap: 10, padding: "14px 16px", borderRadius: 14, boxShadow: "inset 0 0 0 1px var(--qu-border)" } },
						h(m.Tag, { tone: "danger" }, "Plus 首月 9.9"),
						h("span", { style: { marginLeft: "auto", fontSize: 14, color: "var(--qu-muted)" } }, ended ? "已结束" : h(React.Fragment, null, "还剩 ", h(m.CountDown, { until, format: "HH:mm:ss", onEnd: () => setEnded(true), style: { color: "var(--qu-fg)", fontWeight: 600 } })))
					),
					h("div", { style: { marginTop: 12, fontSize: 14, color: "var(--qu-muted)" } }, "短倒计时：", h(m.CountDown, { seconds: 5, format: "ss", onEnd: () => setEnded((x) => x) }, (s) => (s ? s + " 秒" : "时间到")))
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- 二维码：配对页 ---------------- */
	qiaoMobileDemo({
		id: "display-qrcode",
		group: G,
		title: "二维码 · 配对",
		desc: "QRCode 自带编码器（字节模式、纠错 M、版本 1–10）；中心可放 logo；深色下仍画在浅底上",
		render({ m, h, React, Page }) {
			function Demo() {
				const [code, setCode] = React.useState("8F3K-29QX");
				const [n, setN] = React.useState(1);
				const refresh = () => {
					const s = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
					let x = "";
					for (let i = 0; i < 8; i++) x += s[Math.floor(Math.random() * s.length)] + (i === 3 ? "-" : "");
					setCode(x);
					setN((v) => v + 1);
				};
				return h(
					Page,
					{ title: "连接电脑", padded: true },
					h(
						"div",
						{ style: { display: "flex", flexDirection: "column", alignItems: "center", gap: 14, padding: "24px 0 8px" } },
						h(
							"div",
							{ style: { padding: 14, borderRadius: 20, boxShadow: "inset 0 0 0 1px var(--qu-border)", background: "var(--qu-surface)" } },
							h(m.QRCode, {
								value: "https://qiao.bot/pair?code=" + code,
								size: 208,
								logo: h(m.Avatar, { name: "巧", size: 40, square: true }),
								label: "配对二维码"
							})
						),
						h("div", { style: { fontSize: 15, color: "var(--qu-muted)" } }, "在电脑上的 Qiao 扫这个码"),
						h("div", { style: { fontSize: 24, fontWeight: 700, letterSpacing: ".08em", fontFamily: "var(--qu-font-mono)" } }, code),
						h("div", { style: { fontSize: 14, color: "var(--qu-muted)" } }, h(m.CountDown, { key: n, seconds: 120, onEnd: refresh }, (s) => s + " 秒后刷新")),
						Btn(h, { onClick: refresh }, "换一个")
					),
					sec(h, "小尺寸 / 跟随主题"),
					h(
						"div",
						{ style: { display: "flex", gap: 16, alignItems: "center" } },
						h(m.QRCode, { value: "qiao", size: 72, margin: 1 }),
						h(m.QRCode, { value: "https://qiao.bot/app", size: 96, followTheme: true }),
						h(m.QRCode, { value: "x".repeat(400), size: 96 })
					)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- G9 / G10 / G12（qiao-ui-mobile-gaps） ---------- */
	qiaoMobileDemo({
		id: "display-avatar-custom",
		group: "展示",
		title: "Avatar 放外部内容 + 工作状态 + 右下角编辑笔",
		desc: "children 放任意元素（巧仔动画头像这类）：不垫底色、按圆裁切；status working（主色、呼吸）/ waiting（提醒色）；AvatarStack 照样叠。",
		render({ m, ui, h, React }) {
			function Face(props) {
				const ref = React.useRef(null);
				React.useEffect(() => {
					const c = ref.current;
					const g = c.getContext("2d");
					let t = 0;
					let raf = 0;
					const draw = () => {
						t += 0.05;
						const s = c.width;
						g.clearRect(0, 0, s, s);
						g.fillStyle = props.color;
						g.fillRect(0, 0, s, s);
						g.fillStyle = "#3a2a20";
						const y = s * 0.45 + Math.sin(t) * s * 0.03;
						g.beginPath();
						g.arc(s * 0.36, y, s * 0.06, 0, 7);
						g.arc(s * 0.64, y, s * 0.06, 0, 7);
						g.fill();
						raf = requestAnimationFrame(draw);
					};
					draw();
					return () => cancelAnimationFrame(raf);
				}, []);
				return h("canvas", { ref, width: props.size * 2, height: props.size * 2, style: { width: props.size, height: props.size, display: "block" } });
			}
			const row = { display: "flex", alignItems: "center", gap: 16, padding: "12px 16px" };
			return h(
				"div",
				{ style: { paddingTop: 56 } },
				h("div", { style: row }, h(m.Avatar, { size: 52, name: "巧", status: "working" }, h(Face, { size: 52, color: "#f1d3b8" })), h(m.Avatar, { size: 52, name: "写", status: "waiting" }, h(Face, { size: 52, color: "#c8dcf0" })), h(m.Avatar, { size: 52, name: "数", status: "offline" }, h(Face, { size: 52, color: "#d8e8c8" })), h(m.Avatar, { size: 52, name: "忙", status: "busy" }), h(m.Avatar, { size: 72, name: "新", badgePlacement: "bottom-right", badge: h("span", { style: { display: "grid", placeItems: "center", width: 24, height: 24, borderRadius: 8, background: "var(--qu-surface)", boxShadow: "var(--qum-shadow-float)" } }, h(ui.Icons.Edit, { width: 14, height: 14 })) })),
				h("div", { style: row }, h(m.AvatarStack, { size: 40 }, h(m.Avatar, { name: "巧" }, h(Face, { size: 40, color: "#f1d3b8" })), h(m.Avatar, { name: "写" }, h(Face, { size: 40, color: "#c8dcf0" })), h(m.Avatar, { name: "数" }, h(Face, { size: 40, color: "#d8e8c8" }))))
			);
		}
	});

	qiaoMobileDemo({
		id: "display-file-progress",
		group: "展示",
		title: "FileCard 下载进度 / 失败 + MediaCard 音视频",
		desc: "不知道总大小（来回走的一段 + 已下载多少）、百分比、失败一行红字；音频卡点「播放」先取文件（转圈 + 进度）再出播放器；视频卡；放不了时一句说明。",
		render({ m, ui, h, React }) {
			function Demo() {
				const [pct, setPct] = React.useState(0);
				const [audio, setAudio] = React.useState({ loading: false, progress: null, src: null });
				React.useEffect(() => {
					const timer = setInterval(() => setPct((p) => (p >= 100 ? 0 : p + 7)), 400);
					return () => clearInterval(timer);
				}, []);
				const play = () => {
					let p = 0;
					setAudio({ loading: true, progress: 0, src: null });
					const timer = setInterval(() => {
						p += 20;
						if (p >= 100) {
							clearInterval(timer);
							setAudio({ loading: false, progress: null, src: "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=" });
						} else setAudio({ loading: true, progress: p, src: null });
					}, 300);
				};
				return h(
					"div",
					{ style: { height: "100%", overflowY: "auto", boxSizing: "border-box", padding: "56px 16px 24px", display: "grid", alignContent: "start", gap: 10 } },
					h(m.FileCard, { name: "第三季度经营分析报告.pdf", progress: true, progressText: "已下载 1.2 MB", transfer: "download" }),
					h(m.FileCard, { name: "门店人流.xlsx", progress: pct, transfer: "download" }),
					h(m.FileCard, { name: "合同草稿.docx", size: 48211, error: "网络断了，点一下再试" }),
					h(m.FileCard, { name: "照片.zip", status: "error", transfer: "download", onRetry() {} }),
					h(m.MediaCard, { kind: "audio", name: "会议录音.m4a", size: 3820000, onPlay: play, loading: audio.loading, progress: audio.progress, src: audio.src, actions: h("button", { className: "qum-file-btn", "aria-label": "下载" }, h(ui.Icons.Download, { width: 18, height: 18 })) }),
					h(m.MediaCard, { kind: "video", name: "产品演示.mp4", size: 52000000, onPlay() {} }),
					h(m.MediaCard, { kind: "video", name: "超长录屏.mov", size: 2100000000, note: "文件太大（超过 200 MB），在电脑上打开" })
				);
			}
			return h(Demo);
		}
	});

	qiaoMobileDemo({
		id: "display-icons-new",
		group: "展示",
		title: "新增图标（桌面 Icons 同一份）",
		desc: "手机 App 原来自己画的 21 个线条图标，进了 ui.Icons（24 网格，粗细同其余图标）。",
		render({ ui, h }) {
			const names = ["NewChat", "Scan", "Sliders", "Quote", "Stop", "StopFill", "Tasks", "Chart", "Bot", "Swap", "UserOff", "LogOut", "Motion", "Share", "Feedback", "Handset", "Mail", "Image", "Camera", "Face", "Fingerprint"];
			return h(
				"div",
				{ style: { padding: "56px 12px 16px", display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8 } },
				names.map((n) => h("div", { key: n, style: { display: "flex", flexDirection: "column", alignItems: "center", gap: 6, padding: "10px 0", borderRadius: 12, background: "var(--qu-surface)", fontSize: 11, color: "var(--qu-muted)" } }, h(ui.Icons[n], { width: 24, height: 24, style: { color: "var(--qu-fg)" } }), n))
			);
		}
	});

	/* ---------- 0.16.2 ImagePreview 的口子：编辑钮、编辑时换顶栏 / 底栏、盖一层画布、锁住翻页 ---------- */
	qiaoMobileDemo({
		id: "display-ipv-edit",
		group: G,
		title: "ImagePreview · 编辑、存、分享（手机大图）",
		desc: "顶栏右边「编辑」（top）；编辑时换顶栏 / 底栏（topBar / bottom）、盖一层画布（overlay，gestures=false）、不翻页（locked）；返回键先退出编辑（onBack）。",
		render({ m, ui, h, React, phoneId }) {
			const imgs = [pic("#f3dccb", "#c0673f"), pic("#d6e4f2", "#4f7fb3", "tall"), pic("#e2efd9", "#5d9a4b", "wide")].map((src, i) => ({ src, alt: "图 " + (i + 1) }));
			function Demo() {
				const [open, setOpen] = React.useState(false);
				const [idx, setIdx] = React.useState(0);
				const [editing, setEditing] = React.useState(false);
				const [marks, setMarks] = React.useState([]);
				const btn = (label, onClick, variant) => h(m.Button, { size: "sm", variant: variant || "ghost", onClick }, label);
				return h(
					"div",
					{ style: { padding: "64px 16px", display: "grid", gap: 12 } },
					h(m.Button, { onClick: () => setOpen(true) }, "打开大图"),
					h(m.ImagePreview, {
						open,
						images: imgs,
						index: idx,
						onIndexChange: setIdx,
						onClose: () => (setOpen(false), setEditing(false), setMarks([])),
						locked: editing || marks.length > 0,
						gestures: !editing,
						onBack: () => (editing ? (setEditing(false), true) : false),
						top: editing ? null : h(m.IconButton, { label: "编辑", icon: h(ui.Icons.Edit), onClick: () => setEditing(true) }),
						topBar: editing ? h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", padding: "0 8px" } }, btn("取消", () => (setEditing(false), setMarks([]))), h("span", { style: { fontWeight: 600 } }, "标注"), btn("撤销", () => setMarks(marks.slice(0, -1)))) : undefined,
						overlay: editing
							? h(
									"div",
									{ style: { position: "absolute", inset: 0, touchAction: "none" }, onPointerDown: (e) => setMarks(marks.concat({ x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY })) },
									marks.map((p, i) => h("span", { key: i, style: { position: "absolute", left: p.x - 14, top: p.y - 14, width: 28, height: 28, borderRadius: "50%", border: "3px solid var(--qu-primary)" } }))
							  )
							: null,
						bottom: editing
							? h("div", { style: { display: "flex", justifyContent: "space-between", width: "100%", padding: "0 12px" } }, h("span", { style: { color: "var(--qu-muted)", fontSize: 13 } }, "点图片画圈（" + marks.length + "）"), btn("完成", () => setEditing(false), "primary"))
							: (ctx) => [
									{ key: "quote", label: "引用", icon: h(ui.Icons.Quote), onClick: () => m.toast("引用第 " + (ctx.index + 1) + " 张", { scope: phoneId }) },
									{ key: "save", label: "存到相册", icon: h(ui.Icons.Download), onClick: () => m.toast(marks.length ? "存改过的这张" : "已存", { scope: phoneId }) },
									{ key: "share", label: "分享", icon: h(ui.Icons.Share), onClick() {} }
							  ].map((a) => h("button", { key: a.key, type: "button", className: "qum-ipv-action", onClick: a.onClick }, h("span", { className: "qum-ipv-action-icon" }, a.icon), h("span", null, a.label)))
					}),
					h(m.FeedbackHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 0.16.3 字号七档 + 开关 ---------- */
	qiaoMobileDemo({
		id: "display-type-scale",
		group: G,
		title: "字号七档 · 开关 40×24",
		desc: "库里只用这七档（base.css --qum-fs-*）：大标题 26、大字 22、标题 17、正文 15、次要 13、注脚 12、角标 11。下面一行开关 40×24。",
		render({ m, h }) {
			const steps = [["title-lg", "大标题 26"], ["display", "大字 22"], ["title", "标题 17"], ["body", "正文 15：列表标题、输入框、按钮"], ["sub", "次要 13：说明、右侧值、时间"], ["cap", "注脚 12：标签、消息头"], ["badge", "角标 11"]];
			return h(
				"div",
				{ style: { padding: "56px 16px 16px", display: "grid", gap: 10 } },
				steps.map((s) => h("div", { key: s[0], style: { fontSize: "var(--qum-fs-" + s[0] + ")", lineHeight: 1.3 } }, s[1], h("span", { style: { marginLeft: 8, fontSize: "var(--qum-fs-cap)", color: "var(--qu-muted)" } }, "--qum-fs-" + s[0]))),
				h(m.CellGroup, { plain: true }, h(m.Cell, { title: "通知", extra: h(m.Switch, { defaultChecked: true, "aria-label": "通知" }) }), h(m.Cell, { title: "免打扰", extra: h(m.Switch, { "aria-label": "免打扰" }) }))
			);
		}
	});
})();
