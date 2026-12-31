/* 移动端预览：导航类演示（nav.js）。 */
(function () {
	"use strict";
	const G = "导航";

	/* ---------- 演示用的小零件（不属于组件库） ---------- */
	function icon(h, paths, size) {
		return h(
			"svg",
			{ viewBox: "0 0 24 24", width: size || 22, height: size || 22, fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
			paths.map((d, i) => (typeof d === "string" ? h("path", { key: i, d }) : h(d[0], Object.assign({ key: i }, d[1]))))
		);
	}
	const IC = {
		chat: ["M5 18.5l1-3.2A7.5 7.5 0 1 1 9 18.6z"],
		chatOn: ["M5 18.5l1-3.2A7.5 7.5 0 1 1 9 18.6z", "M9 11.5h.01M12 11.5h.01M15 11.5h.01"],
		pc: [["rect", { x: 3.5, y: 5, width: 17, height: 11, rx: 2 }], "M9 20h6M12 16v4"],
		me: [["circle", { cx: 12, cy: 8.5, r: 3.8 }], "M4.5 20c1.3-3.6 4.2-5.3 7.5-5.3s6.2 1.7 7.5 5.3"],
		task: [["rect", { x: 4.5, y: 4, width: 15, height: 16.5, rx: 2.5 }], "M8.5 9.5l1.5 1.5 3-3M8.5 15.5h7"],
		plus: ["M12 5v14M5 12h14"],
		more: [["circle", { cx: 5, cy: 12, r: 1.2 }], ["circle", { cx: 12, cy: 12, r: 1.2 }], ["circle", { cx: 19, cy: 12, r: 1.2 }]],
		search: [["circle", { cx: 11, cy: 11, r: 6.5 }], "M16 16l4 4"],
		chev: ["M9 6l6 6-6 6"],
		file: ["M6 3.5h8l4 4v13H6z", "M14 3.5v4h4"],
		bell: ["M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z", "M10 20.5a2 2 0 0 0 4 0"]
	};
	const S = {
		row: { boxSizing: "border-box", position: "relative", display: "flex", alignItems: "center", gap: 12, minHeight: 60, padding: "8px 16px", background: "var(--qu-bg)", width: "100%", border: 0, font: "inherit", color: "inherit", textAlign: "left" },
		sep: { position: "absolute", left: 68, right: 0, top: 0, height: 0, borderTop: "var(--qum-hair) solid var(--qu-border)" },
		av: { width: 40, height: 40, borderRadius: 12, display: "grid", placeItems: "center", background: "var(--qu-fill)", color: "var(--qu-fg)", flex: "none", fontWeight: 600 },
		title: { fontSize: 16, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
		desc: { fontSize: 13, color: "var(--qu-muted)", marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
		label: { padding: "18px 16px 6px", fontSize: 13, color: "var(--qu-muted)" },
		pad: { padding: "12px 16px" },
		btn: { height: 50, width: "100%", border: 0, borderRadius: 14, background: "var(--qu-primary)", color: "var(--qu-on-primary)", font: "inherit", fontSize: 17, fontWeight: 600 },
		btn2: { height: 50, width: "100%", border: 0, borderRadius: 14, background: "var(--qu-fill)", color: "var(--qu-fg)", font: "inherit", fontSize: 17, fontWeight: 600 },
		card: { margin: "0 16px 12px", padding: 16, borderRadius: 16, background: "var(--qu-surface-2)" }
	};
	function Row(h, p, i) {
		return h(
			p.onClick ? "button" : "div",
			{ key: p.key != null ? p.key : i, type: p.onClick ? "button" : undefined, className: p.onClick ? "qum-press" : undefined, style: S.row, onClick: p.onClick },
			i > 0 ? h("span", { style: S.sep }) : null,
			h("span", { style: Object.assign({}, S.av, p.avStyle) }, p.av || icon(h, IC.file, 20)),
			h("span", { style: { flex: 1, minWidth: 0 } }, h("div", { style: S.title }, p.title), p.desc ? h("div", { style: S.desc }, p.desc) : null),
			p.right != null ? h("span", { style: { fontSize: 13, color: "var(--qu-muted)", flex: "none" } }, p.right) : null,
			p.onClick ? h("span", { style: { color: "var(--qu-subtle)", display: "flex" } }, icon(h, IC.chev, 16)) : null
		);
	}
	const CHATS = [
		["小巧", "好的，周报已经整理好放在「文档」里了", "09:41"],
		["写作助手", "第二版大纲改完了，你看看第三节", "09:12"],
		["数据分析", "上周的销售数据有 3 处异常，已标出", "昨天"],
		["设计助手", "海报换了两种配色，挑一个", "昨天"],
		["法务助手", "合同第 7 条的违约金比例偏高", "周一"],
		["翻译", "英文版已同步到共享文件夹", "周一"],
		["日程助手", "明天 10:00 和设计组开会", "周日"],
		["客服助手", "今天回复了 42 条咨询", "周六"],
		["财务助手", "11 月报销单已汇总", "11/28"],
		["招聘助手", "新到 6 份简历，2 份比较合适", "11/27"],
		["运营助手", "公众号推文排期已更新", "11/26"],
		["研究助手", "竞品调研报告初稿完成", "11/25"]
	];
	function chatRows(h, n, onClick) {
		return CHATS.slice(0, n || CHATS.length).map((c, i) => Row(h, { key: i, av: c[0].slice(0, 1), title: c[0], desc: c[1], right: c[2], onClick: onClick ? () => onClick(c) : undefined }, i));
	}

	/* ---------- 根页面：大标题 + 标签栏 ---------- */
	qiaoMobileDemo({
		id: "nav-root",
		group: G,
		title: "根页面 · 大标题 + 标签栏",
		desc: "Page + NavBar large + TabBar；往上滚，大标题收成居中小标题",
		render({ m, h, React }) {
			function Demo() {
				const [tab, setTab] = React.useState("chat");
				const titles = { chat: "小巧", pc: "电脑", task: "任务", me: "我" };
				return h(
					m.Page,
					{
						nav: h(m.NavBar, { large: true, title: titles[tab], right: [h(m.NavBar.Button, { key: "s", label: "搜索", icon: icon(h, IC.search) }), h(m.NavBar.Button, { key: "p", label: "新建", icon: icon(h, IC.plus) })] }),
						tabbar: h(m.TabBar, {
							value: tab,
							onChange: setTab,
							items: [
								{ value: "chat", label: "小巧", icon: icon(h, IC.chat, 25), activeIcon: icon(h, IC.chatOn, 25), badge: 3 },
								{ value: "pc", label: "电脑", icon: icon(h, IC.pc, 25), dot: true },
								{ value: "task", label: "任务", icon: icon(h, IC.task, 25), badge: 128 },
								{ value: "me", label: "我", icon: icon(h, IC.me, 25) }
							]
						})
					},
					chatRows(h)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 根页面：浮着的胶囊标签栏（只放图标） ---------- */
	qiaoMobileDemo({
		id: "nav-tabbar-float",
		group: G,
		title: "根页面 · 胶囊标签栏",
		desc: "TabBar variant=\"float\"：离屏幕边 16 的实色胶囊，只放图标（名字在读屏 / 长按提示里），选中项后面一块圆角浅灰底；角标照旧",
		render({ m, h, React }) {
			function Demo() {
				const [tab, setTab] = React.useState("chat");
				const titles = { chat: "小巧", pc: "电脑", task: "任务", me: "我" };
				return h(
					m.Page,
					{
						nav: h(m.NavBar, { large: true, title: titles[tab] }),
						tabbar: h(m.TabBar, {
							variant: "float",
							value: tab,
							onChange: setTab,
							items: [
								{ value: "chat", label: "小巧", icon: icon(h, IC.chat, 26), activeIcon: icon(h, IC.chatOn, 26), badge: 3 },
								{ value: "pc", label: "电脑", icon: icon(h, IC.pc, 26), dot: true },
								{ value: "task", label: "任务", icon: icon(h, IC.task, 26) },
								{ value: "me", label: "我", icon: icon(h, IC.me, 26) }
							]
						})
					},
					chatRows(h)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 根页面：一排图标的标签栏（没有底色、外框） ---------- */
	qiaoMobileDemo({
		id: "nav-tabbar-plain",
		group: G,
		title: "根页面 · 一排图标的标签栏",
		desc: "TabBar variant=\"plain\" labels：没有底色、细线、外框，图标下面写字（一行 50），图标（22）直接放在页面底色上；选中的是实心深色图标（activeIcon），没选中的是线条灰色；角标照旧",
		render({ m, h, React }) {
			function Demo() {
				const [tab, setTab] = React.useState("chat");
				const titles = { chat: "小巧", pc: "电脑", task: "任务", me: "我" };
				return h(
					m.Page,
					{
						nav: h(m.NavBar, { large: true, title: titles[tab] }),
						tabbar: h(m.TabBar, {
							variant: "plain",
							labels: true,
							value: tab,
							onChange: setTab,
							items: [
								{ value: "chat", label: "小巧", icon: icon(h, IC.chat, 22), activeIcon: icon(h, IC.chatOn, 22), badge: 3 },
								{ value: "pc", label: "电脑", icon: icon(h, IC.pc, 22), dot: true },
								{ value: "task", label: "任务", icon: icon(h, IC.task, 22) },
								{ value: "me", label: "我", icon: icon(h, IC.me, 22) }
							]
						})
					},
					chatRows(h)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 分段器式标签栏（0.16.6） ---------- */
	qiaoMobileDemo({
		id: "nav-tabbar-segmented",
		group: G,
		title: "根页面 · 分段器式标签栏",
		desc: "TabBar variant=\"segmented\"：离左右 16 的灰底槽，选中项下面一块白滑块，换项时滑过去（只动 transform）；图标 20 + 字 11，选中实心深色、其余线条灰；角标、红点照旧；再点当前项报 onReselect",
		render({ m, h, React, phoneId }) {
			function Demo() {
				const [tab, setTab] = React.useState("chat");
				const titles = { chat: "小巧", pc: "电脑", task: "任务", me: "我" };
				return h(
					m.Page,
					{
						nav: h(m.NavBar, { large: true, title: titles[tab] }),
						tabbar: h(m.TabBar, {
							variant: "segmented",
							value: tab,
							onChange: setTab,
							onReselect: () => m.toast("再点了「" + titles[tab] + "」", { scope: phoneId }),
							items: [
								{ value: "chat", label: "小巧", icon: icon(h, IC.chat, 20), activeIcon: icon(h, IC.chatOn, 20), badge: 3 },
								{ value: "pc", label: "电脑", icon: icon(h, IC.pc, 20), dot: true },
								{ value: "task", label: "任务", icon: icon(h, IC.task, 20) },
								{ value: "me", label: "我", icon: icon(h, IC.me, 20) }
							]
						})
					},
					chatRows(h),
					h(m.FeedbackHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 大标题 + 下拉刷新（内容自己滚，用 usePageScroller 登记） ---------- */
	qiaoMobileDemo({
		id: "nav-large-ptr",
		group: G,
		title: "大标题 + 下拉刷新",
		desc: "Page scroll={false} + PullRefresh：滚动后大标题收成小标题",
		render({ m, h, React }) {
			const list = chatRows(h).concat(chatRows(h).map((r, j) => React.cloneElement(r, { key: "b" + j })));
			return h(
				m.Page,
				{ scroll: false, nav: h(m.NavBar, { large: true, title: "电脑", right: [h(m.NavBar.Button, { key: "p", label: "新建", icon: icon(h, IC.plus) })] }), float: h(m.BackTop, null) },
				m.PullRefresh ? h(m.PullRefresh, { onRefresh: () => new Promise((r) => setTimeout(r, 1200)), safeBottom: true }, list) : h("div", { style: { overflow: "auto", height: "100%" } }, list)
			);
		}
	});

	/* ---------- 推入页：返回 + 大标题收起 + 底部操作 ---------- */
	qiaoMobileDemo({
		id: "nav-pushed",
		group: G,
		title: "推入页 · 返回 + 底部主操作",
		desc: "居中标题 + 带文字的返回；滚开后出细线；bottom 贴底、留出底部安全区",
		render({ m, h }) {
			const rows = ["名字", "头像", "模型", "技能", "记忆", "定时任务", "可用的电脑", "知识库", "群聊", "通知", "权限", "导出记录"];
			return h(
				m.Page,
				{
					nav: h(m.NavBar, { back: "电脑", title: "写作助手", subtitle: "在 MacBook Pro 上工作", right: [h(m.NavBar.Button, { key: "m", label: "更多", icon: icon(h, IC.more) })] }),
					bottom: h("button", { type: "button", style: S.btn }, "开始对话")
				},
				h("div", { style: S.label }, "设置"),
				rows.map((t, i) => Row(h, { key: t, title: t, av: icon(h, IC.file, 20), onClick: () => {} }, i))
			);
		}
	});

	/* ---------- 页面栈 ---------- */
	qiaoMobileDemo({
		id: "nav-stack",
		group: G,
		title: "Stack · 推入 / 返回 / 左边缘右滑",
		desc: "点一行推入；从左边缘往右拖返回（过 1/3 或甩一下）；Esc / 安卓返回键退一页",
		render({ m, h, React }) {
			function Detail(props) {
				const nav = m.useStack();
				const level = props.level;
				return h(
					m.Page,
					{
						nav: h(m.NavBar, { back: true, title: props.title, right: [h(m.NavBar.Button, { key: "b", label: "通知", icon: icon(h, IC.bell), dot: true })] }),
						bottom: h(
							React.Fragment,
							null,
							h("button", { type: "button", style: S.btn2, onClick: () => nav.reset() }, "回到首页"),
							h("button", { type: "button", style: S.btn, onClick: () => nav.replace(h(Detail, { title: "替换的页面", level })) }, "替换本页")
						)
					},
					h("div", { style: S.card }, h("div", { style: { fontSize: 15, fontWeight: 600 } }, props.title), h("div", { style: { fontSize: 14, color: "var(--qu-muted)", marginTop: 4 } }, "这是推入的第 " + level + " 页。")),
					chatRows(h, 8, (c) => nav.push(h(Detail, { title: c[0], level: level + 1 })))
				);
			}
			function Root() {
				const nav = m.useStack();
				return h(
					m.Page,
					{ nav: h(m.NavBar, { large: true, title: "消息", right: [h(m.NavBar.Button, { key: "p", label: "新建", icon: icon(h, IC.plus) })] }) },
					chatRows(h, 12, (c) => nav.push(h(Detail, { title: c[0], level: 1 })))
				);
			}
			return h(m.Stack, null, h(Root));
		}
	});

	/* ---------- Tabs：少量、吸顶、左右滑 ---------- */
	qiaoMobileDemo({
		id: "nav-tabs",
		group: G,
		title: "Tabs · 吸顶 + 左右滑切换",
		desc: "下划线滑动；sticky 吸在导航栏下；swipeable 内容可左右滑",
		render({ m, h, React }) {
			function Demo() {
				const [v, setV] = React.useState("doing");
				return h(
					m.Page,
					{ nav: h(m.NavBar, { back: true, title: "任务" }) },
					h("div", { style: S.card }, h("div", { style: { fontSize: 13, color: "var(--qu-muted)" } }, "本周"), h("div", { style: { fontSize: 28, fontWeight: 700, marginTop: 2 } }, "18 个任务")),
					h(
						m.Tabs,
						{
							sticky: true,
							swipeable: true,
							stretch: true,
							value: v,
							onChange: setV,
							items: [
								{ value: "doing", label: "进行中", badge: 4 },
								{ value: "done", label: "已完成" },
								{ value: "all", label: "全部" }
							]
						},
						h("div", null, chatRows(h, 12)),
						h("div", null, chatRows(h, 5)),
						h("div", null, chatRows(h, 9))
					)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- Tabs：很多项，横向滚动 ---------- */
	qiaoMobileDemo({
		id: "nav-tabs-many",
		group: G,
		title: "Tabs · 很多项横向滚动",
		desc: "选中项自动滚到中间；禁用项；带红点",
		render({ m, h, React }) {
			function Demo() {
				const items = ["推荐", "写作", "办公", "数据分析", "设计", "编程", "翻译", "法务", "财务", "招聘", "运营", "教育"].map((l, i) => ({ value: l, label: l, dot: i === 3, disabled: i === 7 }));
				const [v, setV] = React.useState("推荐");
				return h(
					m.Page,
					{ nav: h(m.NavBar, { back: true, title: "技能市场", border: true }) },
					h(m.Tabs, { items, value: v, onChange: setV }),
					h("div", { style: S.label }, v),
					chatRows(h, 6)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- Segmented ---------- */
	qiaoMobileDemo({
		id: "nav-segmented",
		group: G,
		title: "Segmented 分段",
		desc: "滑块滑动；block 撑满；可带图标",
		render({ m, h, React }) {
			function Demo() {
				const [a, setA] = React.useState("tpl");
				const [b, setB] = React.useState("week");
				return h(
					m.Page,
					{ nav: h(m.NavBar, { back: true, title: "新建助手", border: true }) },
					h("div", { style: S.pad }, h(m.Segmented, { block: true, value: a, onChange: setA, "aria-label": "创建方式", options: [{ value: "tpl", label: "从模板" }, { value: "blank", label: "空白" }] })),
					h("div", { style: S.label }, "用量"),
					h("div", { style: S.pad }, h(m.Segmented, { block: true, value: b, onChange: setB, options: [{ value: "day", label: "日" }, { value: "week", label: "周" }, { value: "month", label: "月" }, { value: "year", label: "年", disabled: true }] })),
					h("div", { style: S.label }, "不撑满、带图标"),
					h(
						"div",
						{ style: S.pad },
						h(m.Segmented, {
							defaultValue: "list",
							"aria-label": "显示方式",
							options: [
								{ value: "list", label: "列表", icon: icon(h, ["M8 7h11M8 12h11M8 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01"], 16) },
								{ value: "grid", label: "宫格", icon: icon(h, [["rect", { x: 4, y: 4, width: 7, height: 7, rx: 1.5 }], ["rect", { x: 13, y: 4, width: 7, height: 7, rx: 1.5 }], ["rect", { x: 4, y: 13, width: 7, height: 7, rx: 1.5 }], ["rect", { x: 13, y: 13, width: 7, height: 7, rx: 1.5 }]], 16) }
							]
						})
					)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- Steps ---------- */
	qiaoMobileDemo({
		id: "nav-steps",
		group: G,
		title: "Steps 步骤条",
		desc: "横向 / 竖向；完成、进行中、等待、出错",
		render({ m, h }) {
			return h(
				m.Page,
				{ nav: h(m.NavBar, { back: true, title: "连接电脑", border: true }) },
				h("div", { style: { padding: "20px 8px 8px" } }, h(m.Steps, { current: 1, items: [{ title: "下载" }, { title: "登录" }, { title: "配对" }, { title: "完成" }] })),
				h("div", { style: { padding: "12px 8px 8px" } }, h(m.Steps, { current: 2, items: [{ title: "下载" }, { title: "登录" }, { title: "配对", status: "error" }, { title: "完成" }] })),
				h("div", { style: S.label }, "任务进度"),
				h(
					"div",
					{ style: { padding: "8px 20px" } },
					h(m.Steps, {
						direction: "vertical",
						current: 2,
						items: [
							{ title: "读取需求文档", desc: "09:12 · 3 个文件" },
							{ title: "整理大纲", desc: "09:20 · 写作助手" },
							{ title: "撰写初稿", desc: "进行中，预计 5 分钟" },
							{ title: "交给你确认" }
						]
					})
				)
			);
		}
	});

	/* ---------- IndexBar ---------- */
	qiaoMobileDemo({
		id: "nav-indexbar",
		group: G,
		title: "IndexBar 字母索引",
		desc: "点或上下拖右侧字母跳到分段，拖动时显示大字母；分段标题吸顶",
		render({ m, h }) {
			const names = {
				A: ["安然", "艾米"],
				B: ["白露", "包子", "贝贝"],
				C: ["陈晨", "程远", "崔颖"],
				D: ["丁一", "杜若"],
				F: ["方圆", "冯程"],
				G: ["高山", "顾北", "郭嘉"],
				H: ["韩梅", "何夕", "胡桃"],
				J: ["江南", "蒋欣"],
				L: ["李雷", "林夕", "刘洋", "陆离"],
				M: ["马良", "孟夏"],
				Q: ["钱多", "秦川"],
				S: ["沈默", "宋词", "苏醒"],
				W: ["王五", "魏来", "吴桐"],
				X: ["夏至", "许诺"],
				Y: ["杨帆", "叶青", "于是"],
				Z: ["张三", "赵四", "周舟", "朱砂"]
			};
			return h(
				m.Page,
				{ nav: h(m.NavBar, { back: true, title: "团队成员", border: true }), scroll: false },
				h(
					m.IndexBar,
					null,
					Object.keys(names).map((k) => h(m.IndexBar.Anchor, { key: k, index: k }, names[k].map((n, i) => Row(h, { key: n, av: n.slice(0, 1), title: n, desc: i === 0 ? "管理员" : "成员" }, i))))
				)
			);
		}
	});

	/* ---------- SideBar ---------- */
	qiaoMobileDemo({
		id: "nav-sidebar",
		group: G,
		title: "SideBar 侧边分类",
		desc: "左侧分类（选中有指示条），右侧内容",
		render({ m, h }) {
			const cats = [
				{ value: "write", label: "写作" },
				{ value: "office", label: "办公", badge: 2 },
				{ value: "data", label: "数据分析" },
				{ value: "design", label: "设计", dot: true },
				{ value: "code", label: "编程" },
				{ value: "lang", label: "翻译" },
				{ value: "law", label: "法务", disabled: true },
				{ value: "fin", label: "财务" }
			];
			const skills = {
				write: ["周报", "公众号文章", "会议纪要", "演讲稿", "朋友圈文案"],
				office: ["Word 排版", "PPT 生成", "Excel 公式", "邮件回复"],
				data: ["销售分析", "异常检测", "图表", "SQL 查询"],
				design: ["海报", "配色", "Logo 草图"],
				code: ["代码审查", "写单元测试", "解释报错"],
				lang: ["中英互译", "日语", "术语表"],
				fin: ["报销汇总", "发票识别"]
			};
			return h(
				m.Page,
				{ nav: h(m.NavBar, { back: true, title: "技能", border: true }), scroll: false },
				h(m.SideBar, { items: cats, defaultValue: "write", "aria-label": "技能分类" }, (v) =>
					h("div", null, h("div", { style: S.label }, cats.find((c) => c.value === v).label), (skills[v] || []).map((s, i) => Row(h, { key: s, title: s, desc: "技能", av: icon(h, IC.file, 20) }, i)))
				)
			);
		}
	});

	/* ---------- BackTop ---------- */
	qiaoMobileDemo({
		id: "nav-backtop",
		group: G,
		title: "BackTop 回到顶部",
		desc: "滚过 400px 出现，点了回到顶部（演示已经滚到中间）",
		render({ m, h, React }) {
			function Demo() {
				const body = React.useRef(null);
				React.useEffect(() => {
					if (body.current) body.current.scrollTop = 600;
				}, []);
				const rows = [];
				for (let i = 0; i < 3; i++) rows.push.apply(rows, chatRows(h).map((r, j) => React.cloneElement(r, { key: i + "-" + j })));
				return h(m.Page, { nav: h(m.NavBar, { back: true, title: "文件" }), bodyRef: body, float: h(m.BackTop, null) }, rows);
			}
			return h(Demo);
		}
	});

	/* ---------- 跳到最新 ---------- */
	qiaoMobileDemo({
		id: "nav-latest",
		group: G,
		title: "BackTop · 跳到最新",
		desc: "mode=\"bottom\"：离底部远时出现，带新消息数，点了滚到底",
		render({ m, h, React }) {
			function Demo() {
				const [n, setN] = React.useState(5);
				const msgs = [];
				for (let i = 0; i < 30; i++) {
					const mine = i % 3 === 1;
					msgs.push(
						h(
							"div",
							{ key: i, style: { display: "flex", justifyContent: mine ? "flex-end" : "flex-start", padding: "4px 16px" } },
							h("div", { style: { maxWidth: "75%", padding: "9px 13px", borderRadius: 18, fontSize: 15, background: mine ? "var(--qu-primary)" : "var(--qu-fill)", color: mine ? "var(--qu-on-primary)" : "var(--qu-fg)" } }, mine ? "帮我看看第 " + (i + 1) + " 段" : "好的，第 " + (i + 1) + " 段我改了两处措辞。")
						)
					);
				}
				return h(
					m.Page,
					{
						nav: h(m.NavBar, { back: true, title: "写作助手", subtitle: "正在输入…", border: true }),
						float: h(m.BackTop, { mode: "bottom", threshold: 200, count: n, onClick: () => setN(0) })
					},
					h("div", { style: { padding: "8px 0" } }, msgs)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- G1 文字钮、可点标题（qiao-ui-mobile-gaps） ---------- */
	qiaoMobileDemo({
		id: "nav-text-buttons",
		group: G,
		title: "NavBar.Button 文字钮 + 可点标题",
		desc: "右上角「完成」；任务胶囊（图标 + 一句，等确认时提醒色）；工作区名 + 箭头；标题带头像能点。",
		render({ m, ui, h, React, phoneId }) {
			const I = ui.Icons;
			function Demo() {
				const [need, setNeed] = React.useState(true);
				const [who, setWho] = React.useState("我的团队");
				const av = h(m.Avatar, { name: "巧", size: 26 });
				const page = (nav, body) => h(m.Page, { nav }, body);
				return h(
					"div",
					{ style: { display: "flex", flexDirection: "column", height: "100%" } },
					h("div", { style: { flex: "none", height: 104 } }, h(m.NavBar, { title: "电脑", large: false, border: true, right: [h(m.NavBar.Button, { key: "t", icon: h(I.Tasks), text: need ? "2 件等你确认" : "整理周报", tone: need ? "warn" : "neutral", fill: true, label: "任务板", onClick: () => setNeed(!need) })] })),
					h("div", { style: { flex: "none", height: 100 } }, h(m.NavBar, { title: "技能", back: true, onBack() {}, border: true, right: [h(m.NavBar.Button, { key: "p", avatar: av, text: "小巧", chevron: "down", tone: "neutral" })] })),
					h("div", { style: { flex: "none", height: 100 } }, h(m.NavBar, { title: "助手", border: true, right: [h(m.NavBar.Button, { key: "t", variant: "secondary", icon: h(I.Tasks), label: "任务", dot: true }), h(m.NavBar.Button, { key: "s", variant: "secondary", icon: h(I.Sliders), label: "设置" }), h(m.NavBar.Button, { key: "n", variant: "secondary", icon: h(I.Plus), text: "新建" })] })),
					h("div", { style: { flex: "none", height: 100 } }, h(m.NavBar, { title: "小巧", titleIcon: h(m.Avatar, { name: "巧", size: 28 }), onTitleClick: () => m.toast("点了标题", { scope: phoneId }), back: true, onBack() {}, border: true, right: [h(m.NavBar.Button, { key: "d", text: "完成" })] })),
					h("div", { style: { flex: 1, minHeight: 0 } }, page(h(m.NavBar, { title: "开始", large: true, right: [h(m.NavBar.Button, { key: "w", text: who, chevron: "right", tone: "neutral", onClick: () => setWho(who === "我的团队" ? "远山项目组" : "我的团队") })] }), h("div", { style: { padding: 16, color: "var(--qu-muted)" } }, "点右上角换工作区名"))),
					h(m.FeedbackHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	/* ---------- G2 聊天页头 variant="float" ---------- */
	qiaoMobileDemo({
		id: "nav-float",
		group: G,
		title: "NavBar variant=float 聊天页头",
		desc: "浮着的实色圆角方钮（返回、地球、更多），正中头像 + 名字块；点地球开关看进出场，点头像换状态。",
		render({ m, ui, h, React }) {
			const I = ui.Icons;
			const states = [null, ["工作中", "busy"], ["等你确认", "wait"], ["离线", "offline"], ["连不上", "danger"]];
			function Demo() {
				const [globe, setGlobe] = React.useState(true);
				const [k, setK] = React.useState(1);
				const st = states[k % states.length];
				const nav = h(m.NavBar, {
					variant: "float",
					title: "小巧",
					avatar: h(m.Avatar, { name: "巧", size: 52, status: st && st[1] === "busy" ? "working" : undefined }),
					status: st ? st[0] : undefined,
					statusTone: st ? st[1] : undefined,
					back: true,
					onBack() {},
					onTitleClick: () => setK(k + 1),
					right: [h(m.NavBar.Button, { key: "g", icon: h(I.Globe), label: "浏览器", visible: globe }), h(m.NavBar.Button, { key: "m", icon: h(I.More), label: "更多" })]
				});
				return h(
					m.Page,
					{ nav },
					h("div", { style: { padding: "8px 16px 24px", display: "grid", gap: 12 } }, h(m.Button, { onClick: () => setGlobe(!globe) }, globe ? "收起地球" : "出现地球"), Array.from({ length: 14 }, (_, i) => h("div", { key: i, style: { padding: "10px 14px", borderRadius: 14, background: i % 2 ? "var(--qu-fill)" : "var(--qu-surface)", alignSelf: i % 2 ? "end" : "start", maxWidth: "80%" } }, i % 2 ? "帮我看看这周的周报" : "好的，周报在「文档」里，第三节数据有两处要核对。")))
				);
			}
			return h(Demo);
		}
	});

	/* ---------- G7 Breadcrumb ---------- */
	qiaoMobileDemo({
		id: "nav-breadcrumb",
		group: G,
		title: "Breadcrumb 面包屑",
		desc: "文件夹路径：一行横滑，末项是当前这层；点前面一段回到那层，进下一层自动滚到最右。",
		render({ m, ui, h, React }) {
			const I = ui.Icons;
			function Demo() {
				const [path, setPath] = React.useState(["我的电脑", "文稿", "2026", "周报", "十二月"]);
				return h(
					m.Page,
					{ nav: h(m.NavBar, { title: "选文件夹", back: true, onBack() {}, right: [h(m.NavBar.Button, { key: "c", text: "选这里" })] }) },
					h(m.Breadcrumb, { items: path.map((p, i) => ({ key: path.slice(0, i + 1).join("/"), label: p, icon: i === 0 ? h(I.Laptop) : undefined })), onSelect: (it, i) => setPath(path.slice(0, i + 1)) }),
					h(m.CellGroup, null, ["第一周", "第二周", "第三周"].map((n) => h(m.Cell, { key: n, icon: h(I.Folder), title: n, onClick: () => setPath(path.concat(n)) })))
				);
			}
			return h(Demo);
		}
	});
})();
