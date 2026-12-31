/* 移动端预览：列表与容器（src/mobile/list.js） */
(function () {
	"use strict";
	const G = "列表";
	const h = React.createElement;
	const { useState, useRef } = React;

	const COLORS = ["#3d4a5c", "#56718a", "#86684d", "#76688c", "#5b6b8c", "#4f7a6a", "#8a5a62"];
	function Av(props) {
		const size = props.size || 48;
		return h(
			"span",
			{
				style: {
					width: size,
					height: size,
					borderRadius: "50%",
					display: "grid",
					placeItems: "center",
					background: props.color || COLORS[0],
					color: "#fff",
					fontWeight: 600,
					fontSize: size >= 48 ? 17 : 15,
					flex: "none",
					position: "relative"
				}
			},
			props.children,
			props.online ? h("span", { style: { position: "absolute", right: 0, bottom: 0, width: 12, height: 12, borderRadius: "50%", background: "var(--qu-ok)", boxShadow: "0 0 0 2px var(--qu-bg)" } }) : null
		);
	}
	/** 开关：表单模块有 Switch 就用它，没有就用个简单的占位。 */
	function Sw(props) {
		const { m, on, set, label } = props;
		if (m.Switch) return h(m.Switch, { checked: on, value: on, onChange: (x) => set(typeof x === "boolean" ? x : !on), "aria-label": label });
		return h(
			"button",
			{
				type: "button",
				role: "switch",
				"aria-checked": on,
				"aria-label": label,
				onClick: () => set(!on),
				style: {
					width: 48,
					height: 28,
					border: 0,
					borderRadius: 14,
					position: "relative",
					padding: 0,
					background: on ? "var(--qu-primary)" : "var(--qu-fill)",
					boxShadow: on ? "none" : "inset 0 0 0 1px var(--qu-border-strong)"
				}
			},
			h("span", { style: { position: "absolute", top: 3, left: on ? 23 : 3, width: 22, height: 22, borderRadius: "50%", background: on ? "var(--qu-switch-thumb-on)" : "#fff", boxShadow: "0 1px 3px rgba(0,0,0,.25)", transition: "left .2s" } })
		);
	}
	function Bdg(props) {
		return h("span", { className: "qum-li-badge" }, props.children);
	}
	function Tag(props) {
		return h("span", { style: { flex: "none", height: 20, padding: "0 6px", borderRadius: 6, fontSize: 12, lineHeight: "20px", background: "var(--qu-fill)", color: "var(--qu-muted)" } }, props.children);
	}

	/** 页面骨架：顶部安全区 + 左对齐大标题 + 滚动区（滚动区由 body 自己决定）。grouped = 灰底。 */
	function Shell(props) {
		const { m, title, grouped, children, right } = props;
		const inner = h(
			"div",
			{ style: { position: "absolute", inset: 0, display: "flex", flexDirection: "column", paddingTop: "var(--qum-safe-top)" } },
			h("div", { className: "mg-page-title", style: { display: "flex", alignItems: "center" } }, h("span", { style: { flex: 1 } }, title), right || null),
			h("div", { style: { flex: 1, minHeight: 0, position: "relative" } }, children)
		);
		return grouped ? h(m.CellGroup.Page, { style: { position: "absolute", inset: 0 } }, inner) : inner;
	}
	const bottomPad = { height: "calc(var(--qum-safe-bottom) + 16px)" };

	/* ------------------------------------------------------------ 1 设置页 */
	function Settings(props) {
		const { m, ui } = props;
		const I = ui.Icons;
		const [notify, setNotify] = useState(true);
		const [sync, setSync] = useState(false);
		const [log, setLog] = useState("");
		const tap = (x) => () => setLog(x);
		return h(
			Shell,
			{ m, title: "我", grouped: true },
			h(
				m.PullRefresh,
				null,
				h(m.CellGroup, null, h(m.Cell, { avatar: h(Av, { color: COLORS[4] }, "N"), title: h("b", { style: { fontSize: 17 } }, "Alex"), desc: "个人版 · 剩 12 天", size: "lg", onClick: tap("账号") })),
				h(
					m.CellGroup,
					{ title: "通用" },
					h(m.Cell, { icon: h(I.Bell), title: "完成后通知我", extra: h(Sw, { m, on: notify, set: setNotify, label: "完成后通知我" }) }),
					h(m.Cell, { icon: h(I.Moon), title: "外观", value: "跟随系统", onClick: tap("外观") }),
					h(m.Cell, { icon: h(I.Globe), title: "语言", value: "简体中文", onClick: tap("语言") }),
					h(m.Cell, { icon: h(I.Lock), title: "隐私与安全", extra: h(Bdg, null, "1"), onClick: tap("隐私与安全") }),
					h(m.Cell, { icon: h(I.Refresh), iconTile: "primary", title: "多设备同步", desc: "电脑和手机共用助手记忆", extra: h(Sw, { m, on: sync, set: setSync, label: "多设备同步" }) })
				),
				h(
					m.CellGroup,
					{ title: "账号", footer: log ? "点了：" + log : "退出后本机的会话记录仍会保留。" },
					h(m.Cell, { title: "切换工作区", value: "我的团队", onClick: tap("切换工作区") }),
					h(m.Cell, { title: "导出数据", value: "仅管理员", disabled: true, onClick: tap("导出") }),
					h(m.Cell, { title: "退出登录", center: true, danger: true, onClick: tap("退出登录") })
				),
				h("div", { style: bottomPad })
			)
		);
	}
	qiaoMobileDemo({ id: "list-settings", group: G, title: "设置页：CellGroup + Cell", desc: "灰底插入式分组；图标块、右值、开关、角标、禁用、居中危险行。", render: (ctx) => h(Settings, ctx) });

	/* ------------------------------------------------------------ 2 会话列表 */
	const NAMES = ["小巧", "文书", "数据", "周会筹备", "设计", "财务", "运营日报", "合同审阅", "招聘", "客服", "门店巡检", "翻译"];
	const PREVIEWS = ["周报写好了，放在「交付」文件夹里", "合同第三条我改成了……", "门店人流图表已更新", "小巧：议程已经发到群里了", "海报第二版好了，你看看", "十一月报销单已汇总", "今天新增 32 位用户", "有两处条款需要你确认", "简历筛完了，留了 5 位", "昨晚的工单都回复了", "西湖店照片已上传", "英文版说明书翻好了"];
	const TIMES = ["10:24", "09:51", "昨天", "昨天", "周一", "周一", "11-28", "11-27", "11-26", "11-25", "11-24", "11-23"];
	function mk(i) {
		return { id: "c" + i, name: NAMES[i % NAMES.length] + (i >= NAMES.length ? " " + (Math.floor(i / NAMES.length) + 1) : ""), text: PREVIEWS[i % PREVIEWS.length], time: TIMES[i % TIMES.length], unread: i === 0 ? 2 : i === 3 ? 12 : i === 5 ? 1 : 0, color: COLORS[i % COLORS.length], done: i === 2 };
	}
	/** 会话列表本体（PullRefresh + SwipeRow + LoadMore）；inPage 时放在 nav 的 Page 里（底部安全区由 TabBar 管）。 */
	function ChatFeed(props) {
		const { m, inPage, text = true } = props;
		const [rows, setRows] = useState(() => Array.from({ length: 8 }, (_, i) => mk(i)));
		const [pinned, setPinned] = useState({});
		const [page, setPage] = useState(1);
		const failed = useRef(false);
		const next = useRef(8);
		const [note, setNote] = useState("");
		const load = () =>
			new Promise((res, rej) =>
				setTimeout(() => {
					if (page === 2 && !failed.current) {
						failed.current = true;
						rej(new Error("net"));
						return;
					}
					const add = Array.from({ length: 6 }, (_, k) => mk(next.current + k));
					next.current += 6;
					setRows((r) => r.concat(add));
					setPage((p) => p + 1);
					res();
				}, 900)
			);
		// 每第 3 次下拉刷新失败（看红色感叹号）
		const pulls = useRef(0);
		const refresh = () =>
			new Promise((res, rej) =>
				setTimeout(() => {
					if (++pulls.current % 3 === 0) {
						rej(new Error("刷新失败"));
						return;
					}
					setRows((r) => [Object.assign(mk(next.current++), { name: "新的助手消息", text: "刚刚收到的一条更新", time: "刚刚", unread: 1 })].concat(r));
					res();
				}, 1200)
			);
		const sorted = rows.slice().sort((a, b) => (pinned[b.id] ? 1 : 0) - (pinned[a.id] ? 1 : 0));
		return h(
				m.PullRefresh,
				{ onRefresh: refresh, text },
				note ? h("div", { style: { padding: "0 16px 8px", fontSize: 13, color: "var(--qu-muted)" } }, note) : null,
				sorted.map((c) =>
					h(
						m.SwipeRow,
						{
							key: c.id,
							actions: [
								{ key: "pin", label: pinned[c.id] ? "取消置顶" : "置顶", color: "muted", onClick: () => setPinned((p) => Object.assign({}, p, { [c.id]: !p[c.id] })) },
								{
									key: "del",
									label: "删除",
									color: "danger",
									onClick: () => {
										setRows((r) => r.filter((x) => x.id !== c.id));
										setNote("已删除「" + c.name + "」");
									}
								}
							]
						},
						h(m.ListItem, {
							avatar: h(Av, { color: c.color, online: c.id === "c0" }, c.name[0]),
							title: c.name,
							time: c.time,
							desc: c.text,
							badge: c.unread,
							muted: c.id === "c5",
							tag: pinned[c.id] ? h(Tag, null, "置顶") : c.done ? h(Tag, null, "已完成") : null,
							onClick: () => setNote("打开「" + c.name + "」")
						})
					)
				),
				h(m.LoadMore, { onLoad: load, hasMore: page < 4 }),
				inPage ? null : h("div", { style: bottomPad })
			);
	}
	function ChatList(props) {
		return h(Shell, { m: props.m, title: "会话" }, h(ChatFeed, { m: props.m }));
	}
	qiaoMobileDemo({ id: "list-chat", group: G, title: "会话列表：ListItem + SwipeRow + 下拉刷新 + 触底加载", desc: "72 高行；左滑置顶 / 删除，滑到底直接删；下拉刷新带文字；第二次加载会失败，点重试。", render: (ctx) => h(ChatList, ctx) });

	/* ------------------------------------------------------------ 2b 根页面：大标题 + 标签栏 + 下拉刷新 */
	function ChatRoot(props) {
		const { m, ui } = props;
		const I = ui.Icons;
		const [tab, setTab] = useState("chat");
		if (!m.Page || !m.NavBar || !m.TabBar) return h("div", { className: "mg-missing" }, "需要 nav 模块（Page / NavBar / TabBar）");
		return h(
			m.Page,
			{
				scroll: false,
				nav: h(m.NavBar, { large: true, title: "小巧", right: [h(m.NavBar.Button, { key: "p", label: "新建", icon: h(I.Plus, { width: 22, height: 22 }) })] }),
				tabbar: h(m.TabBar, {
					value: tab,
					onChange: setTab,
					items: [
						{ value: "chat", label: "小巧", icon: h(I.Sparkle, { width: 25, height: 25 }), badge: 3 },
						{ value: "pc", label: "电脑", icon: h(I.Globe, { width: 25, height: 25 }), dot: true },
						{ value: "me", label: "我", icon: h(I.User, { width: 25, height: 25 }) }
					]
				})
			},
			h(ChatFeed, { m, inPage: true, text: false })
		);
	}
	qiaoMobileDemo({ id: "list-root", group: G, title: "根页面：大标题 + 标签栏 + 下拉刷新列表", desc: "Page scroll={false} 里放 PullRefresh（Qiao 主页的结构）；往上滚大标题收起，下拉刷新只有图形：转圈 → 成功滑成绿勾，每第 3 次失败滑成红感叹号。", render: (ctx) => h(ChatRoot, ctx) });

	/* ------------------------------------------------------------ 2c 可左右滑的 Tabs 里的 SwipeRow */
	function SwipeInTabs(props) {
		const { m } = props;
		const [tab, setTab] = useState("all");
		const [log, setLog] = useState("");
		if (!m.Page || !m.NavBar || !m.Tabs) return h("div", { className: "mg-missing" }, "需要 nav 模块（Page / NavBar / Tabs）");
		const pane = (from, n) =>
			h(
				"div",
				{ key: from },
				log ? h("div", { style: { padding: "8px 16px", fontSize: 13, color: "var(--qu-muted)" } }, log) : null,
				Array.from({ length: n }, (_, k) => mk(from + k)).map((c) =>
					h(
						m.SwipeRow,
						{ key: c.id, actions: [{ key: "done", label: "完成", color: "primary", onClick: () => setLog("完成「" + c.name + "」") }, { key: "del", label: "删除", color: "danger", onClick: () => setLog("删除「" + c.name + "」") }] },
						h(m.ListItem, { avatar: h(Av, { color: c.color }, c.name[0]), title: c.name, time: c.time, desc: c.text, onClick: () => {} })
					)
				)
			);
		// 页面自己滚（标签页面板是普通列表），小屏也能滚到最后一行
		return h(
			m.Page,
			{ nav: h(m.NavBar, { back: true, title: "任务" }) },
			h(m.Tabs, { swipeable: true, stretch: true, sticky: true, value: tab, onChange: setTab, items: [{ value: "all", label: "全部" }, { value: "todo", label: "进行中" }, { value: "done", label: "已完成" }] }, pane(0, 9), pane(3, 5), pane(6, 4))
		);
	}
	qiaoMobileDemo({ id: "list-swipe-tabs", group: G, title: "Tabs 里的 SwipeRow", desc: "外层标签页能左右滑，行上左滑只打开这一行的操作，不切标签。", render: (ctx) => h(SwipeInTabs, ctx) });

	/* ------------------------------------------------------------ 3 卡片 + 宫格 */
	function CardGrid(props) {
		const { m, ui } = props;
		const I = ui.Icons;
		const [log, setLog] = useState("");
		return h(
			Shell,
			{ m, title: "工作台", grouped: true },
			h(
				m.PullRefresh,
				null,
				h(
					"div",
					{ style: { padding: "8px 16px 0", display: "flex", flexDirection: "column", gap: 12 } },
					h(
						m.Card,
						{ padded: false },
						h(
							m.Grid,
							{ columns: 4 },
							h(m.Grid.Item, { icon: h(I.Folder), text: "文件", onClick: () => setLog("文件") }),
							h(m.Grid.Item, { icon: h(I.Sparkle), text: "任务", badge: 3, onClick: () => setLog("任务") }),
							h(m.Grid.Item, { icon: h(I.Globe), text: "电脑", badge: true, onClick: () => setLog("电脑") }),
							h(m.Grid.Item, { icon: h(I.User), text: "助手", onClick: () => setLog("助手") }),
							h(m.Grid.Item, { icon: h(I.Download), text: "下载", onClick: () => setLog("下载") }),
							h(m.Grid.Item, { icon: h(I.Copy), text: "模板", onClick: () => setLog("模板") }),
							h(m.Grid.Item, { icon: h(I.Bell), text: "提醒", onClick: () => setLog("提醒") }),
							h(m.Grid.Item, { icon: h(I.Settings), text: "设置", disabled: true })
						)
					),
					h(
						m.Card,
						{ title: "周报整理", extra: h("span", { style: { color: "var(--qu-ok-text)", fontWeight: 500 } }, "已完成"), footer: h("span", null, "小巧 · 10:24"), onClick: () => setLog("周报整理卡片") },
						"汇总了本周 4 个项目的进展，生成了周报草稿和一张进度表，放在「交付」文件夹里。"
					),
					h(
						m.Card,
						{ title: "门店巡检", extra: "3 / 5" },
						h("div", { style: { height: 6, borderRadius: 3, background: "var(--qu-fill)", overflow: "hidden" } }, h("div", { style: { width: "60%", height: "100%", background: "var(--qu-primary)" } })),
						h("div", { style: { marginTop: 8, color: "var(--qu-muted)" } }, "西湖店、滨江店已上传照片")
					),
					h("div", { style: { fontSize: 13, color: "var(--qu-muted)", padding: "4px 16px 0" } }, "正方形宫格（带底块）"),
					h(
						m.Card,
						{ padded: false, style: { padding: 8 } },
						h(
							m.Grid,
							{ columns: 3, square: true, gap: 4 },
							h(m.Grid.Item, { icon: h(I.File), iconTile: true, text: "合同.docx", onClick: () => setLog("合同.docx") }),
							h(m.Grid.Item, { icon: h(I.File), iconTile: true, text: "报价单.xlsx", onClick: () => setLog("报价单.xlsx") }),
							h(m.Grid.Item, { icon: h(I.Folder), iconTile: true, text: "交付", badge: 2, onClick: () => setLog("交付") })
						)
					),
					log ? h("div", { style: { fontSize: 13, color: "var(--qu-muted)", padding: "0 16px" } }, "点了：" + log) : null
				),
				h("div", { style: bottomPad })
			)
		);
	}
	qiaoMobileDemo({ id: "list-card-grid", group: G, title: "Card + Grid", desc: "实色卡片（标题、右侧、页脚、整卡可点）；4 列宫格带角标；3 列正方形宫格。", render: (ctx) => h(CardGrid, ctx) });

	/* ------------------------------------------------------------ 4 折叠 */
	function CollapseDemo(props) {
		const { m, ui } = props;
		const I = ui.Icons;
		const [open, setOpen] = useState(["q1"]);
		return h(
			Shell,
			{ m, title: "帮助", grouped: true },
			h(
				m.PullRefresh,
				null,
				h(
					m.CellGroup,
					{ title: "常见问题（一次只开一个）" },
					h(
						m.Collapse,
						{ accordion: true, value: open, onChange: setOpen },
						h(m.Collapse.Panel, { name: "q1", title: "助手能操作我的电脑吗？" }, "可以。电脑上装好 Qiao 并保持登录，手机上就能让助手在那台电脑上打开文件、整理表格、跑脚本。"),
						h(m.Collapse.Panel, { name: "q2", title: "会话记录存在哪里？" }, "存在你自己的电脑上，云端只保留同步需要的摘要。"),
						h(m.Collapse.Panel, { name: "q3", title: "怎么邀请同事？", extra: "团队版" }, "在「我」→「团队」里生成邀请链接，发给同事即可。"),
						h(m.Collapse.Panel, { name: "q4", title: "导出全部数据", disabled: true }, "—")
					)
				),
				h(
					m.CellGroup,
					{ title: "任务详情（可同时展开）" },
					h(
						m.Collapse,
						{ defaultValue: ["s2"] },
						h(m.Collapse.Panel, { name: "s1", icon: h(I.File), title: "读取合同", desc: "3 个文件 · 12 秒" }, "合同.docx、附件一.pdf、报价单.xlsx"),
						h(m.Collapse.Panel, { name: "s2", icon: h(I.Edit), title: "改写第三条", desc: "进行中" }, "把付款期限从 30 天改为 45 天，并同步修改了附件一里的对应条款。"),
						h(m.Collapse.Panel, { name: "s3", icon: h(I.Upload), title: "上传到知识库", desc: "等待中" }, "完成后放到「合同 / 2026」文件夹。")
					)
				),
				h("div", { style: bottomPad })
			)
		);
	}
	qiaoMobileDemo({ id: "list-collapse", group: G, title: "Collapse 折叠", desc: "手风琴（受控）、可多开、带图标和说明、禁用项；高度动画。", render: (ctx) => h(CollapseDemo, ctx) });

	/* ------------------------------------------------------------ 5 吸顶 */
	function StickyDemo(props) {
		const { m, ui } = props;
		const I = ui.Icons;
		const days = [
			["今天", ["周报草稿.docx", "门店人流.xlsx", "海报第二版.png", "会议纪要.md"]],
			["昨天", ["合同修订.docx", "报价单.xlsx", "访谈录音.m4a", "需求清单.md", "竞品截图.zip"]],
			["本周", ["十一月报销.xlsx", "招聘 JD.docx", "产品手册.pdf", "用户反馈.csv", "logo.svg", "演示稿.pptx"]],
			["更早", ["年度计划.docx", "预算.xlsx", "品牌规范.pdf", "旧版合同.docx"]]
		];
		const [stuck, setStuck] = useState("");
		return h(
			Shell,
			{ m, title: "文件", right: stuck ? h("span", { style: { fontSize: 13, fontWeight: 400, color: "var(--qu-muted)" } }, "吸住：" + stuck) : null },
			h(
				m.PullRefresh,
				null,
				h(
					m.Sticky,
					{ offsetTop: 0, zIndex: 6, style: { padding: "4px 16px 8px" } },
					h("div", { style: { height: 36, borderRadius: 10, background: "var(--qu-fill)", display: "flex", alignItems: "center", gap: 8, padding: "0 10px", color: "var(--qu-subtle)" } }, h(I.Search), "搜索文件")
				),
				days.map(([d, files]) =>
					h(
						"section",
						{ key: d },
						h(m.Sticky, { offsetTop: 48, onChange: (on) => setStuck((cur) => (on ? d : cur === d ? "" : cur)), style: { padding: "6px 16px", fontSize: 13, color: "var(--qu-muted)" } }, d + " · " + files.length),
						h(
							m.CellGroup,
							{ plain: true, style: { marginTop: 0 } },
							files.map((f) => h(m.Cell, { key: f, icon: h(I.File), title: f, value: "2.1 MB", onClick: () => {} }))
						)
					)
				),
				h("div", { style: bottomPad })
			)
		);
	}
	qiaoMobileDemo({ id: "list-sticky", group: G, title: "Sticky 吸顶", desc: "搜索框吸在顶上，日期分组标题吸在它下面（offsetTop 48）；吸住时出细线。", render: (ctx) => h(StickyDemo, ctx) });

	/* ------------------------------------------------------------ 6 长列表 */
	const BIG = Array.from({ length: 5000 }, (_, i) => ({ id: i, name: "会话 #" + (i + 1), text: PREVIEWS[i % PREVIEWS.length], time: TIMES[i % TIMES.length], color: COLORS[i % COLORS.length] }));
	function VirtualDemo(props) {
		const { m } = props;
		const ref = useRef(null);
		const [count, setCount] = useState(0);
		const [variable, setVariable] = useState(false);
		React.useEffect(() => {
			const t = setTimeout(onScroll, 50);
			return () => clearTimeout(t);
		}, [variable]); // eslint-disable-line
		const onScroll = () => {
			const el = ref.current && ref.current.element;
			setCount(el ? el.childElementCount : 0);
		};
		return h(
			Shell,
			{
				m,
				title: "5,000 条",
				right: h(
					"button",
					{ type: "button", onClick: () => ref.current && ref.current.scrollToIndex(2499, "center"), style: { height: 32, padding: "0 12px", border: 0, borderRadius: 10, background: "var(--qu-fill)", color: "var(--qu-fg)", font: "inherit", fontSize: 14, fontWeight: 400 } },
					"跳到 #2500"
				)
			},
			h(
				"div",
				{ style: { position: "absolute", inset: 0, display: "flex", flexDirection: "column" } },
				h(
					"div",
					{ style: { padding: "0 16px 6px", fontSize: 13, color: "var(--qu-muted)", display: "flex", gap: 12, alignItems: "center" } },
					h("span", { style: { flex: 1 } }, "渲染中的行：" + (count || "—")),
					h("button", { type: "button", onClick: () => setVariable(!variable), style: { border: 0, background: "none", color: "var(--qu-fg)", font: "inherit", textDecoration: "underline", minHeight: 32 } }, variable ? "改成固定行高" : "改成不定行高")
				),
				h(
					m.PullRefresh,
					{ onScroll, style: { flex: 1, height: "auto", minHeight: 0 } },
					h(m.VirtualList, {
						ref,
						key: variable ? "v" : "f",
						items: BIG,
						itemKey: (it) => it.id,
						itemHeight: 72,
						dynamic: variable,
						renderItem: (it, i) =>
							variable && i % 3 === 1
								? h(m.Cell, { avatar: h(Av, { color: it.color, size: 40 }, "#"), title: it.name, desc: "这一行比较长：" + it.text + "。" + it.text + "，" + it.text + "。" })
								: h(m.ListItem, { avatar: h(Av, { color: it.color }, String((it.id % 9) + 1)), title: it.name, time: it.time, desc: it.text, badge: it.id % 7 === 0 ? (it.id % 120) + 1 : 0, onClick: () => {} })
					}),
					h("div", { style: bottomPad })
				)
			)
		);
	}
	qiaoMobileDemo({ id: "list-virtual", group: G, title: "VirtualList 长列表", desc: "5,000 行只渲染看得见的几十行；跟着外层 PullRefresh 滚动；可切换不定行高（按实际高度量）。", render: (ctx) => h(VirtualDemo, ctx) });

	/* ------------------------------------------------------------ 7 分隔线 + 加载状态 */
	function DividerDemo(props) {
		const { m } = props;
		return h(
			Shell,
			{ m, title: "分隔线" },
			h(
				m.PullRefresh,
				null,
				h(
					"div",
					{ style: { padding: "0 16px" } },
					h("p", { style: { margin: "8px 0", fontSize: 15 } }, "助手已经整理完今天的任务。"),
					h(m.Divider),
					h(m.Divider, null, "以下是更早的消息"),
					h(m.Divider, { align: "left" }, "11 月 28 日"),
					h(m.Divider, { dashed: true }, "未读"),
					h(m.Divider, { dashed: true })
				),
				h(
					m.CellGroup,
					{ title: "通栏列表（plain）", plain: true },
					h(m.Cell, { title: "西湖店", desc: "在线 · 3 台电脑", value: "杭州", onClick: () => {} }),
					h(m.Cell, { title: "滨江店", desc: "离线", value: "杭州", onClick: () => {} })
				),
				h("div", { style: { padding: "16px 16px 0", fontSize: 13, color: "var(--qu-muted)" } }, "LoadMore 三种状态"),
				h(m.LoadMore, { status: "loading" }),
				h(m.LoadMore, { status: "error", onLoad: () => {} }),
				h(m.LoadMore, { hasMore: false }),
				h("div", { style: bottomPad })
			)
		);
	}
	qiaoMobileDemo({ id: "list-divider", group: G, title: "Divider + 通栏列表 + 加载状态", desc: "细线、带文字（居中 / 靠左）、虚线；plain 分组；LoadMore 加载中 / 失败 / 没有更多。", render: (ctx) => h(DividerDemo, ctx) });

	/* ---------- G5 / G6 / G15：单选行、第二点按区、行内输入（qiao-ui-mobile-gaps） ---------- */
	qiaoMobileDemo({
		id: "list-cell-more",
		group: G,
		title: "Cell：checked 单选行、action 第二点按区、行内输入",
		desc: "电脑列表：整行点了连接、右边「更多」单独一个按钮（回车不连带）；正在看的打勾（role=radio）；字段行点哪都聚焦输入框。",
		render({ m, ui, h, React, phoneId }) {
			const I = ui.Icons;
			function Demo() {
				const [cur, setCur] = React.useState("mac");
				const [name, setName] = React.useState("写作助手");
				const pcs = [["mac", "我的 MacBook", "在线"], ["win", "办公室 Windows", "在线"], ["cloud", "云电脑", "休眠"]];
				return h(
					m.CellGroup.Page,
					{ style: { paddingTop: 48 } },
					h(
						m.CellGroup,
						{ title: "电脑", role: "radiogroup" },
						pcs.map((p) => h(m.Cell, { key: p[0], icon: h(I.Laptop), title: p[1], desc: p[2], checked: cur === p[0], onClick: () => (setCur(p[0]), m.toast("连接「" + p[1] + "」", { scope: phoneId })), action: p[0] === "cloud" ? undefined : { icon: h(I.More), label: "更多", onClick: () => m.toast("「" + p[1] + "」的更多", { scope: phoneId }) } }))
					),
					h(
						m.CellGroup,
						{ title: "资料" },
						h(m.Cell, { title: "名字", extra: h(m.Input, { variant: "flush", value: name, onValueChange: setName, placeholder: "写个名字" }) }),
						h(m.Cell, { title: "一句话", extra: h(m.Input, { variant: "flush", defaultValue: "", placeholder: "可以不写" }) }),
						h(m.Cell, { title: "编号", extra: h(m.Input, { variant: "flush", defaultValue: "bot-1024", disabled: true }) })
					),
					h(m.FeedbackHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});
})();
