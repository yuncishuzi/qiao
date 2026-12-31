/* 移动端预览：反馈与弹层（feedback.js）。 */
(function () {
	"use strict";
	const G = "反馈";

	/* 演示里用的小零件（只用 --qu-* / --qum-* 变量） */
	function kit(h) {
		const S = {
			nav: { display: "flex", alignItems: "center", gap: 4, minHeight: 52, padding: "var(--qum-safe-top) 6px 0 16px", boxSizing: "content-box", flex: "none" },
			navTitle: { flex: 1, fontSize: 26, fontWeight: 700 },
			iconBtn: { width: 44, height: 44, display: "grid", placeItems: "center", border: 0, background: "none", color: "var(--qu-fg)", borderRadius: 12, cursor: "pointer" },
			page: { position: "absolute", inset: 0, display: "flex", flexDirection: "column", background: "var(--qu-bg)" },
			body: { flex: 1, minHeight: 0, overflow: "auto", paddingBottom: "calc(var(--qum-safe-bottom) + 16px)" },
			label: { padding: "18px 16px 8px", fontSize: 13, color: "var(--qu-muted)" },
			group: { margin: "0 16px", borderRadius: 14, background: "var(--qu-surface-2)", overflow: "hidden" },
			row: { display: "flex", alignItems: "center", gap: 12, width: "100%", minHeight: 52, padding: "0 16px", border: 0, background: "none", font: "inherit", color: "var(--qu-fg)", textAlign: "left", cursor: "pointer" },
			hair: { borderTop: "var(--qum-hair) solid var(--qu-border)" },
			av: (bg) => ({ width: 36, height: 36, borderRadius: "50%", display: "grid", placeItems: "center", background: bg, color: "var(--qu-on-primary)", fontSize: 15, fontWeight: 600, flex: "none" }),
			chips: { display: "flex", flexWrap: "wrap", gap: 8, padding: "0 16px" },
			chip: { height: 40, padding: "0 14px", border: 0, borderRadius: 12, background: "var(--qu-fill)", color: "var(--qu-fg)", font: "inherit", fontSize: 15, cursor: "pointer" }
		};
		const Chip = (p) => h("button", { type: "button", style: S.chip, className: "qum-press", onClick: p.onClick }, p.children);
		const Row = (p) =>
			h(
				"button",
				{ type: "button", className: "qum-press", style: Object.assign({}, S.row, p.first ? null : S.hair), onClick: p.onClick, role: p.role, "aria-checked": p.checked },
				p.left || null,
				h("span", { style: { flex: 1, minWidth: 0 } }, h("span", { style: { display: "block" } }, p.title), p.desc ? h("span", { style: { display: "block", fontSize: 13, color: "var(--qu-muted)" } }, p.desc) : null),
				p.right || null
			);
		return { S, Chip, Row };
	}

	/* ---------------- Sheet：选择列表 + 竖排按钮 ---------------- */
	qiaoMobileDemo({
		id: "fb-sheet",
		group: G,
		title: "Sheet · 选择列表",
		desc: "抓手、标题、对勾；按钮竖排主按钮在上。下拉、点遮罩、返回键关闭。",
		render({ m, h, React, phoneId }) {
			const { S, Chip, Row } = kit(h);
			function Demo() {
				const [open, setOpen] = React.useState(true);
				const [pick, setPick] = React.useState("team");
				const [cur, setCur] = React.useState("team");
				const list = [
					["team", "我的团队", "3 位成员", "var(--qu-primary)", "我"],
					["me", "个人", null, "var(--qu-info)", "个"],
					["cq", "远山项目组", "8 位成员", "var(--qu-ok)", "远"]
				];
				return h(
					"div",
					{ style: S.page },
					h("div", { style: S.nav }, h("div", { style: S.navTitle }, "我")),
					h("div", { style: S.body }, h("div", { style: S.label }, "当前工作区：" + list.find((x) => x[0] === cur)[1]), h("div", { style: S.chips }, h(Chip, { onClick: () => setOpen(true) }, "切换工作区"))),
					h(
						m.Sheet,
						{
							open,
							onClose: () => setOpen(false),
							title: "切换工作区",
							subtitle: "切换后会话和助手都换成那边的",
							footer: [
								{ label: "切换", onClick: () => (setCur(pick), setOpen(false), m.toast("已切换到「" + list.find((x) => x[0] === pick)[1] + "」", { tone: "ok", scope: phoneId })) },
								{ label: "取消", onClick: () => setOpen(false) }
							]
						},
						h(
							"div",
							{ style: S.group, role: "radiogroup", "aria-label": "工作区" },
							list.map((x, i) =>
								h(Row, {
									key: x[0],
									first: i === 0,
									role: "radio",
									checked: pick === x[0],
									onClick: () => setPick(x[0]),
									left: h("span", { style: S.av(x[3]) }, x[4]),
									title: x[1],
									desc: x[2],
									right: pick === x[0] ? h("svg", { width: 20, height: 20, viewBox: "0 0 16 16", fill: "none", stroke: "var(--qu-primary)", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M3.5 8.5l3 3 6-7" })) : null
								})
							)
						)
					),
					h(m.FeedbackHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- Sheet：半屏 / 全屏 / 叠加 / 键盘 ---------------- */
	qiaoMobileDemo({
		id: "fb-sheet-more",
		group: G,
		title: "Sheet · 高度、叠加、表单",
		desc: "半屏、全屏；面板上再开一层；带输入框的面板跟着键盘抬起。",
		render({ m, h, React, phoneId }) {
			const { S, Chip, Row } = kit(h);
			function Demo() {
				const [which, setWhich] = React.useState("form");
				const [nested, setNested] = React.useState(false);
				const [name, setName] = React.useState("周报整理");
				const files = ["方案 v3.docx", "报价单.xlsx", "会议纪要 11-28.md", "产品截图.png", "合同扫描件.pdf", "需求清单.xlsx", "演示稿.pptx", "竞品分析.md", "访谈录音.m4a", "logo.svg", "Q4 规划.docx", "数据导出.csv"];
				const close = () => setWhich(null);
				const inp = { width: "100%", height: 50, padding: "0 14px", border: 0, borderRadius: 14, background: "var(--qu-fill)", color: "var(--qu-fg)", font: "inherit", fontSize: 16, boxSizing: "border-box" };
				return h(
					"div",
					{ style: S.page },
					h("div", { style: S.nav }, h("div", { style: S.navTitle }, "任务")),
					h(
						"div",
						{ style: S.body },
						h("div", { style: S.label }, "打开面板"),
						h("div", { style: S.chips }, h(Chip, { onClick: () => setWhich("half") }, "半屏"), h(Chip, { onClick: () => setWhich("full") }, "全屏"), h(Chip, { onClick: () => setWhich("form") }, "表单"))
					),
					h(
						m.Sheet,
						{ open: which === "half", onClose: close, size: "half", title: "最近文件" },
						h("div", { style: S.group }, files.map((f, i) => h(Row, { key: f, first: i === 0, title: f, desc: "来自 文书 · 今天", onClick: close })))
					),
					h(
						m.Sheet,
						{ open: which === "full", onClose: close, size: "full", header: h(m.SheetHeader, { title: "选择文件", onCancel: close, onDone: close }) },
						h(
							"div",
							{ style: S.group },
							files.concat(files).map((f, i) =>
								h(Row, {
									key: i,
									first: i === 0,
									title: f,
									desc: "更多操作",
									onClick: () => setNested(true)
								})
							)
						)
					),
					h(
						m.Sheet,
						{ open: nested, onClose: () => setNested(false), title: "文件操作" },
						h("div", { style: S.group }, ["发给助手", "存到知识库", "重命名"].map((t, i) => h(Row, { key: t, first: i === 0, title: t, onClick: () => setNested(false) })))
					),
					h(
						m.Sheet,
						{
							open: which === "form",
							onClose: close,
							header: h(m.SheetHeader, {
								title: "新建任务",
								onCancel: close,
								onDone: () => (close(), m.toast("已创建「" + name + "」", { tone: "ok", scope: phoneId })),
								doneDisabled: !name.trim()
							}),
							padded: true
						},
						h(
							"div",
							{ style: { display: "flex", flexDirection: "column", gap: 10, paddingBottom: 8 } },
							h("input", { style: inp, value: name, onChange: (e) => setName(e.target.value), placeholder: "任务名", "aria-label": "任务名" }),
							h("textarea", { style: Object.assign({}, inp, { height: 96, padding: 14, resize: "none" }), placeholder: "要做什么（可选）", "aria-label": "说明" })
						)
					),
					h(m.FeedbackHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- ActionSheet ---------------- */
	qiaoMobileDemo({
		id: "fb-actionsheet",
		group: G,
		title: "ActionSheet · 删除确认",
		desc: "顶部一句后果；危险项红字；取消单独一块。也可以命令式 showActionSheet()。",
		render({ m, h, React, phoneId }) {
			const { S, Chip } = kit(h);
			function Demo() {
				const [open, setOpen] = React.useState(true);
				const more = async () => {
					const key = await m.showActionSheet({
						scope: phoneId,
						actions: [
							{ key: "rename", label: "重命名" },
							{ key: "pin", label: "置顶", desc: "在列表最上面" },
							{ key: "move", label: "移到其他工作区", disabled: true },
							{ key: "del", label: "删除", danger: true }
						]
					});
					if (key) m.toast(key === "del" ? "已删除" : "选了：" + key, { scope: phoneId, tone: key === "del" ? "ok" : "neutral" });
				};
				return h(
					"div",
					{ style: S.page },
					h("div", { style: S.nav }, h("div", { style: S.navTitle }, "电脑")),
					h("div", { style: S.body }, h("div", { style: S.label }, "助手「文书」"), h("div", { style: S.chips }, h(Chip, { onClick: () => setOpen(true) }, "删除确认"), h(Chip, { onClick: more }, "更多操作"))),
					h(m.ActionSheet, {
						open,
						onClose: () => setOpen(false),
						title: "删除「文书」？",
						description: "它的记忆和文件会一起删除，无法恢复。",
						actions: [{ key: "del", label: "删除", danger: true, onClick: () => m.toast("已删除「文书」", { tone: "ok", scope: phoneId }) }]
					}),
					h(m.FeedbackHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- Dialog ---------------- */
	qiaoMobileDemo({
		id: "fb-dialog",
		group: G,
		title: "Dialog · 居中对话框",
		desc: "只用于必须打断的提示。2 个按钮并排，3 个竖排；alert / confirm 命令式。",
		render({ m, h, React, phoneId }) {
			const { S, Chip } = kit(h);
			function Demo() {
				const [which, setWhich] = React.useState("two");
				const close = () => setWhich(null);
				return h(
					"div",
					{ style: S.page },
					h("div", { style: S.nav }, h("div", { style: S.navTitle }, "小巧")),
					h(
						"div",
						{ style: S.body },
						h("div", { style: S.label }, "打开对话框"),
						h(
							"div",
							{ style: S.chips },
							h(Chip, { onClick: () => setWhich("two") }, "两个按钮"),
							h(Chip, { onClick: () => setWhich("three") }, "三个按钮"),
							h(Chip, { onClick: () => m.alert({ title: "登录已过期", content: "请重新登录后继续。", scope: phoneId }) }, "alert"),
							h(
								Chip,
								{
									onClick: async () => {
										const ok = await m.confirm({ title: "退出登录？", okText: "退出", danger: true, scope: phoneId });
										m.toast(ok ? "已退出" : "已取消", { scope: phoneId });
									}
								},
								"confirm"
							)
						)
					),
					h(m.Dialog, {
						open: which === "two",
						onClose: close,
						title: "需要更新 Qiao",
						content: "这台手机上的版本太旧，连不上你的电脑。更新后就能继续用。",
						actions: [
							{ key: "later", label: "稍后" },
							{ key: "go", label: "去更新", primary: true, onClick: () => new Promise((r) => setTimeout(r, 900)) }
						]
					}),
					h(m.Dialog, {
						open: which === "three",
						onClose: close,
						title: "电脑上有未保存的修改",
						content: "「方案 v3.docx」在电脑上改过还没保存。",
						actions: [
							{ key: "save", label: "保存后继续", primary: true },
							{ key: "drop", label: "不保存", danger: true },
							{ key: "cancel", label: "取消" }
						]
					}),
					h(m.FeedbackHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- Toast ---------------- */
	qiaoMobileDemo({
		id: "fb-toast",
		group: G,
		title: "Toast · 轻提示",
		desc: "底部居中深色胶囊，在标签栏之上；可带「撤销」；加载型居中、挡住点按。",
		render({ m, h, React, phoneId }) {
			const { S, Chip } = kit(h);
			function Demo() {
				React.useEffect(() => {
					const id = m.toast("已移到废纸篓", { tone: "ok", scope: phoneId, duration: 600000, action: { label: "撤销", onClick: () => m.toast("已恢复", { scope: phoneId }) } });
					return () => m.dismissToast(id);
				}, []);
				const tab = { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, fontSize: 11, color: "var(--qu-muted)" };
				return h(
					"div",
					{ style: S.page },
					h("div", { style: S.nav }, h("div", { style: S.navTitle }, "文件")),
					h(
						"div",
						{ style: S.body },
						h("div", { style: S.label }, "点一下看效果"),
						h(
							"div",
							{ style: S.chips },
							h(Chip, { onClick: () => m.toast("已保存", { tone: "ok", scope: phoneId }) }, "成功"),
							h(Chip, { onClick: () => m.toast("发送失败，电脑离线", { tone: "danger", scope: phoneId }) }, "失败"),
							h(Chip, { onClick: () => m.toast("额度快用完了", { tone: "warn", scope: phoneId }) }, "警告"),
							h(Chip, { onClick: () => m.toast("已复制链接", { scope: phoneId }) }, "普通"),
							h(Chip, { onClick: () => m.toast("已删除 3 个文件", { tone: "ok", scope: phoneId, action: { label: "撤销", onClick: () => m.toast("已恢复 3 个文件", { scope: phoneId }) } }) }, "带撤销"),
							h(
								Chip,
								{
									onClick: () => {
										const id = m.toast("正在同步…", { loading: true, scope: phoneId });
										setTimeout(() => {
											m.dismissToast(id);
											m.toast("同步完成", { tone: "ok", scope: phoneId });
										}, 1500);
									}
								},
								"加载中"
							)
						)
					),
					h(
						"div",
						{ style: { flex: "none", display: "flex", height: 50, paddingBottom: "var(--qum-safe-bottom)", boxSizing: "content-box", borderTop: "var(--qum-hair) solid var(--qu-border)", background: "var(--qu-bg)" } },
						h("div", { style: tab }, "小巧"),
						h("div", { style: tab }, "电脑"),
						h("div", { style: Object.assign({}, tab, { color: "var(--qu-fg)", fontWeight: 600 }) }, "文件"),
						h("div", { style: tab }, "我")
					),
					h(m.ToastHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- Banner / NoticeBar ---------------- */
	qiaoMobileDemo({
		id: "fb-banner",
		group: G,
		title: "Banner · NoticeBar",
		desc: "贴顶通栏，可关闭、可带操作；一行通知条放不下时滚动（减少动效时折行）。",
		render({ m, h, React, phoneId }) {
			const { S } = kit(h);
			return h(
				"div",
				{ style: S.page },
				h("div", { style: S.nav }, h("div", { style: S.navTitle }, "小巧")),
				h(m.Banner, { tone: "warn", action: { label: "查看", onClick: () => m.toast("打开电脑列表", { scope: phoneId }) } }, "电脑离线，消息会在它上线后送达"),
				h("div", { style: S.body },
					h("div", { style: S.label }, "Banner 各种语气"),
					h(m.Banner, { tone: "danger", closable: true }, "同步失败：知识库空间已满"),
					h(m.Banner, { tone: "ok", closable: true }, "已连上「工作室 Mac」"),
					h(m.Banner, { tone: "info", action: { label: "更新", onClick: () => {} } }, "新版本 0.1.84 可用"),
					h(m.Banner, { tone: "neutral", closable: true }, "这是团队共享的会话"),
					h("div", { style: S.label }, "NoticeBar"),
					h(m.NoticeBar, { tone: "info", closable: true }, "今晚 23:00–23:30 服务升级，期间手机端可能连不上电脑，电脑上的任务会照常运行。"),
					h(m.NoticeBar, { tone: "warn" }, "额度还剩 12%"),
					h(m.ToastHost, { scope: phoneId })
				)
			);
		}
	});

	/* ---------------- Popover ---------------- */
	qiaoMobileDemo({
		id: "fb-popover",
		group: G,
		title: "Popover · 气泡菜单",
		desc: "导航栏「+」弹出；点外面、返回键、选了一项都会关。",
		render({ m, ui, h, React, phoneId }) {
			const { S } = kit(h);
			const I = ui.Icons;
			function Demo() {
				const [open, setOpen] = React.useState(true);
				return h(
					"div",
					{ style: S.page },
					h(
						"div",
						{ style: S.nav },
						h("div", { style: S.navTitle }, "任务"),
						h(m.Popover, {
							open,
							onOpenChange: setOpen,
							trigger: h("button", { type: "button", style: S.iconBtn, className: "qum-press", "aria-label": "新建" }, h(I.Plus, { width: 22, height: 22 })),
							actions: [
								{ key: "task", label: "新任务", icon: h(I.Edit) },
								{ key: "timer", label: "定时任务", icon: h(I.Bell) },
								{ key: "import", label: "从文件导入", icon: h(I.Upload) }
							],
							onAction: (k) => m.toast("选了：" + k, { scope: phoneId })
						})
					),
					h(
						"div",
						{ style: Object.assign({}, S.body, { display: "flex", flexDirection: "column" }) },
						h(m.Empty, { title: "还没有任务", description: "点右上角「+」新建" }),
						h("div", { style: { display: "flex", justifyContent: "center", paddingBottom: 24, marginTop: "auto" } },
							h(m.Popover, {
								placement: "top",
								trigger: h("button", { type: "button", style: Object.assign({}, kit(h).S.chip), className: "qum-press" }, "排序方式"),
								actions: [
									{ key: "time", label: "按时间", icon: h(I.Check) },
									{ key: "name", label: "按名称" }
								]
							})
						)
					),
					h(m.ToastHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- LongPressMenu ---------------- */
	qiaoMobileDemo({
		id: "fb-longpress",
		group: G,
		title: "LongPressMenu · 长按菜单",
		desc: "长按气泡（或右键），菜单出在按下的位置旁边；上下都放不下时改成底部菜单。",
		render({ m, ui, h, React, phoneId }) {
			const { S } = kit(h);
			const I = ui.Icons;
			const actions = [
				{ key: "copy", label: "复制", icon: h(I.Copy) },
				{ key: "quote", label: "引用", icon: h(I.Link) },
				{ key: "kb", label: "存到知识库", icon: h(I.Folder) },
				{ key: "del", label: "删除", icon: h(I.Trash), danger: true }
			];
			const bubble = (mine) => ({
				maxWidth: "78%",
				padding: "10px 14px",
				borderRadius: 18,
				fontSize: 16,
				lineHeight: 1.45,
				background: mine ? "var(--qu-primary)" : "var(--qu-surface-2)",
				color: mine ? "var(--qu-on-primary)" : "var(--qu-fg)",
				alignSelf: mine ? "flex-end" : "flex-start"
			});
			const msgs = [
				[false, "下午好，今天的周报我已经整理好了，放在「文件」里。"],
				[true, "帮我把第三部分改短一点，再发给老周"],
				[false, "好的，改完了。第三部分从 6 段缩到 3 段，保留了数据和结论。已经发给老周。"],
				[true, "谢谢"]
			];
			return h(
				"div",
				{ style: S.page },
				h("div", { style: Object.assign({}, S.nav, { justifyContent: "center", minHeight: 44 }) }, h("div", { style: { fontSize: 17, fontWeight: 600 } }, "文书")),
				h(
					"div",
					{ style: Object.assign({}, S.body, { display: "flex", flexDirection: "column", gap: 10, padding: "12px 16px calc(var(--qum-safe-bottom) + 16px)" }) },
					msgs.map((x, i) =>
						h(
							m.LongPressMenu,
							{ key: i, actions, style: Object.assign({ display: "flex", flexDirection: "column" }), onAction: (k) => m.toast(k === "copy" ? "已复制" : k === "del" ? "已删除" : "选了：" + k, { tone: k === "copy" || k === "del" ? "ok" : "neutral", scope: phoneId }) },
							h("div", { style: bubble(x[0]) }, x[1])
						)
					)
				),
				h(m.FeedbackHost, { scope: phoneId })
			);
		}
	});

	/* ---------------- Spinner / Skeleton / Progress ---------------- */
	qiaoMobileDemo({
		id: "fb-loading",
		group: G,
		title: "Spinner · Skeleton · Progress",
		desc: "全库一种转圈；骨架行 / 段落 / 卡片；进度条和环，不确定进度一直在动。",
		render({ m, h, React, Page }) {
			const { S } = kit(h);
			function Demo() {
				const [v, setV] = React.useState(36);
				React.useEffect(() => {
					const t = setInterval(() => setV((x) => (x >= 100 ? 0 : x + 8)), 900);
					return () => clearInterval(t);
				}, []);
				const pad = { padding: "0 16px" };
				return h(
					Page,
					{ title: "加载" },
					h("div", { style: S.label }, "Spinner sm / md / lg · 带文字"),
					h("div", { style: Object.assign({ display: "flex", alignItems: "center", gap: 20 }, pad) }, h(m.Spinner, { size: "sm" }), h(m.Spinner), h(m.Spinner, { size: "lg" }), h(m.Spinner, null, "正在读取聊天记录")),
					h("div", { style: S.label }, "Progress"),
					h(
						"div",
						{ style: Object.assign({ display: "flex", flexDirection: "column", gap: 14 }, pad) },
						h(m.Progress, { value: v, showValue: true, "aria-label": "上传进度" }),
						h(m.Progress, { value: 82, tone: "warn", size: "sm", "aria-label": "额度" }),
						h(m.Progress, { value: 100, tone: "ok", size: "sm", "aria-label": "完成" }),
						h(m.Progress, { "aria-label": "同步中" })
					),
					h(
						"div",
						{ style: Object.assign({ display: "flex", alignItems: "center", gap: 20, marginTop: 16 }, pad) },
						h(m.Progress, { type: "circle", value: v, size: 56, showValue: true, "aria-label": "下载" }),
						h(m.Progress, { type: "circle", value: 64, tone: "danger", size: 40, showValue: true }),
						h(m.Progress, { type: "circle", size: 32 }),
						h(m.Progress, { type: "circle", value: 30, size: 24 })
					),
					h("div", { style: S.label }, "Skeleton row × 2"),
					h(m.Skeleton, { preset: "row", rows: 2 }),
					h("div", { style: S.label }, "Skeleton paragraph · card"),
					h("div", { style: pad }, h(m.Skeleton, { preset: "paragraph", rows: 3 })),
					h("div", { style: Object.assign({ marginTop: 14 }, pad) }, h(m.Skeleton, { preset: "card", height: 100 }))
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- Empty / ErrorBlock ---------------- */
	qiaoMobileDemo({
		id: "fb-empty",
		group: G,
		title: "Empty · ErrorBlock",
		desc: "空状态一句话 + 一个按钮；出错有网络 / 无权限 / 不存在 / 通用四种。",
		render({ m, ui, h, React, phoneId }) {
			const { S } = kit(h);
			const I = ui.Icons;
			function Demo() {
				const [preset, setPreset] = React.useState("network");
				const [busy, setBusy] = React.useState(false);
				const presets = ["network", "permission", "not-found", "generic"];
				return h(
					"div",
					{ style: S.page },
					h("div", { style: S.nav }, h("div", { style: S.navTitle }, "任务")),
					h(
						"div",
						{ style: S.body },
						h(m.Empty, { compact: true, icon: h(I.File, { width: 30, height: 30, strokeWidth: 1.25 }), title: "还没有任务", description: "在小巧那里说一句「帮我…」，任务就会出现在这里。", action: { label: "去找小巧", onClick: () => m.toast("去小巧", { scope: phoneId }) } }),
						h("div", { style: { margin: "4px 16px 0", borderTop: "var(--qum-hair) solid var(--qu-border)" } }),
						h("div", { style: Object.assign({}, S.chips, { paddingTop: 14 }) }, presets.map((p) => h("button", { key: p, type: "button", className: "qum-press", "aria-pressed": preset === p, onClick: () => setPreset(p), style: Object.assign({}, kit(h).S.chip, { height: 32, fontSize: 13, background: preset === p ? "var(--qu-fg)" : "var(--qu-fill)", color: preset === p ? "var(--qu-bg)" : "var(--qu-fg)" }) }, p))),
						h(m.ErrorBlock, {
							compact: true,
							preset,
							retrying: busy,
							onRetry: preset === "permission" ? undefined : () => (setBusy(true), setTimeout(() => setBusy(false), 1200))
						})
					),
					h(m.ToastHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	/* ---------------- Result ---------------- */
	qiaoMobileDemo({
		id: "fb-result",
		group: G,
		title: "Result · 结果页",
		desc: "支付、提交之后的整页结果：成功 / 失败 / 等待。",
		render({ m, h, React, phoneId }) {
			function Demo() {
				const [st, setSt] = React.useState("success");
				const next = { success: "error", error: "waiting", waiting: "success" };
				const copy = {
					success: ["开通成功", "Plus 会员已生效，额度已到账。", "完成", "查看订单"],
					error: ["支付没有完成", "钱没有扣，可以重新支付。", "重新支付", "换一种方式"],
					waiting: ["正在确认支付", "通常几秒钟，完成后自动跳转。", "刷新", "返回"]
				}[st];
				const detail = h(
					"div",
					{ style: { borderRadius: 14, background: "var(--qu-surface-2)", padding: "4px 16px", fontSize: 14 } },
					[["套餐", "Plus 月付"], ["金额", "¥39.00"], ["订单号", "2612011043"]].map((r, i) =>
						h("div", { key: i, style: { display: "flex", justifyContent: "space-between", padding: "10px 0", borderTop: i ? "var(--qum-hair) solid var(--qu-border)" : 0 } }, h("span", { style: { color: "var(--qu-muted)" } }, r[0]), h("span", null, r[1]))
					)
				);
				return h(
					"div",
					{ style: { position: "absolute", inset: 0, overflow: "auto" } },
					h(m.Result, {
						status: st,
						title: copy[0],
						description: copy[1],
						primary: { label: copy[2], onClick: () => setSt(next[st]) },
						secondary: { label: copy[3], onClick: () => setSt(next[st]) }
					}, st === "error" ? null : detail),
					h(m.ToastHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	/* ---------- G3 不模态 + 保选区的底部菜单（qiao-ui-mobile-gaps） ---------- */
	qiaoMobileDemo({
		id: "fb-keep-selection",
		group: G,
		title: "ActionSheet modal={false} keepSelection",
		desc: "长按气泡选字后底部出的菜单：没有遮罩、不抢焦点，按在菜单上不清选区；「复制全文」点了先变「已复制」再关（onClick 返回 false）。",
		render({ m, ui, h, React, phoneId }) {
			const I = ui.Icons;
			function Demo() {
				const [open, setOpen] = React.useState(true);
				const [copied, setCopied] = React.useState(false);
				const close = () => (setOpen(false), setCopied(false));
				return h(
					"div",
					{ style: { height: "100%", padding: "56px 16px 0", boxSizing: "border-box" } },
					h("p", { style: { margin: 0, padding: "12px 14px", borderRadius: 16, background: "var(--qu-surface)", lineHeight: 1.6, userSelect: "text", WebkitUserSelect: "text" } }, "周报已经整理好放在「文档」里了。第三节的销售数据有两处和上周对不上，我标成了黄色，你看一下要不要改。"),
					h("div", { style: { marginTop: 12 } }, h(m.Button, { size: "sm", onClick: () => setOpen(true) }, "再打开菜单")),
					h(m.ActionSheet, {
						open,
						modal: false,
						keepSelection: true,
						cancelText: false,
						onClose: close,
						actions: [
							{ key: "copy", icon: h(I.Copy), label: copied ? "已复制" : "复制全文", onClick: () => (setCopied(true), setTimeout(close, 600), false) },
							{ key: "quote", icon: h(I.Quote), label: "引用" },
							{ key: "note", icon: h(I.Library), label: "总结到知识库" }
						]
					}),
					h(m.FeedbackHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	/* ---------- G11 桌面库的手机模式 ---------- */
	qiaoMobileDemo({
		id: "fb-phone-mode",
		group: G,
		title: "桌面组件的手机模式（m.PhoneMode）",
		desc: "插件页里的 ui.Dialog / ConfirmDialog / Drawer / Dropdown 直接画成移动端底部面板、底部菜单；Tooltip 不出。",
		render({ m, ui, h, React, phoneId }) {
			function Demo() {
				const [dlg, setDlg] = React.useState(false);
				const [cfm, setCfm] = React.useState(false);
				const [drw, setDrw] = React.useState(false);
				const [picked, setPicked] = React.useState("");
				return h(
					m.PhoneMode,
					null,
					h(
						"div",
						{ style: { padding: "56px 16px", display: "grid", gap: 10 } },
						h(ui.Button, { onClick: () => setDlg(true) }, "ui.Dialog"),
						h(ui.Button, { variant: "danger", onClick: () => setCfm(true) }, "ui.ConfirmDialog"),
						h(ui.Button, { onClick: () => setDrw(true) }, "ui.Drawer"),
						h(ui.Dropdown, { trigger: h(ui.Button, null, "ui.Dropdown" + (picked ? "：" + picked : "")), onSelect: (k) => setPicked(k), items: [{ key: "重命名", label: "重命名", icon: h(ui.Icons.Edit) }, { key: "置顶", label: "置顶", icon: h(ui.Icons.Pin) }, "-", { key: "删除", label: "删除", danger: true, icon: h(ui.Icons.Trash) }] }),
						h(ui.Tooltip, { content: "手机上不出" }, h(ui.Button, { variant: "ghost" }, "有 Tooltip 的按钮"))
					),
					h(ui.Dialog, { open: dlg, onClose: () => setDlg(false), title: "新建助手", footer: h(React.Fragment, null, h(ui.Button, { onClick: () => setDlg(false) }, "取消"), h(ui.Button, { variant: "primary", onClick: () => setDlg(false) }, "创建")) }, h(ui.Input, { placeholder: "名字" })),
					h(ui.ConfirmDialog, { open: cfm, title: "删除「写作助手」？", danger: true, confirmText: "删除", onConfirm: () => setCfm(false), onCancel: () => setCfm(false) }, "它的记忆和技能一起删掉，找不回来。"),
					h(ui.Drawer, { open: drw, onClose: () => setDrw(false), title: "记忆" }, h("div", { style: { display: "grid", gap: 8 } }, ["喜欢简短的回答", "周报每周五发", "称呼「老板」"].map((x) => h("div", { key: x, style: { padding: 12, borderRadius: 12, background: "var(--qu-fill)" } }, x))))
				);
			}
			return h(Demo);
		}
	});
})();
