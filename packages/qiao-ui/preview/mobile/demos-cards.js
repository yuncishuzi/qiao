/* 移动端预览：方向稿里的五种卡（src/mobile/cards.js）和状态点。 */
(function () {
	"use strict";
	const G = "卡片";
	const wait = (ms, fail) => new Promise((res, rej) => setTimeout(() => (fail ? rej(new Error("网络断了")) : res()), ms));

	qiaoMobileDemo({
		id: "cards-pending",
		group: G,
		title: "PendingCard 待处理 · ComputerBar 电脑条 · StatusDot",
		desc: "点「同意发送」先转圈再收成一行「已发送」；选项钮选了收成「已选：…」；第三条会失败（红字，可再点）。电脑条在线 / 离线 / 重连中。",
		render({ m, h, React, phoneId }) {
			function Demo() {
				const [pc, setPc] = React.useState("online");
				return h(
					"div",
					{ style: { height: "100%", overflowY: "auto", padding: "56px 16px 24px", boxSizing: "border-box", display: "grid", alignContent: "start", gap: 10 } },
					h(
						m.PendingCard,
						{ onAll: () => m.toast("全部待处理", { scope: phoneId }) },
						h(m.PendingCard.Item, { avatar: "文", name: "文书", kind: "发邮件", text: "发给华信李总，附报价对比表。", consequence: "发出后不可撤回", actions: [{ key: "look", label: "先看看", variant: "ghost", onClick: () => m.toast("打开邮件", { scope: phoneId }) }, { key: "send", label: "同意发送", variant: "primary", result: "已发送", onClick: () => wait(900) }] }),
						h(m.PendingCard.Item, { avatar: "满", name: "小满", kind: "提问", text: "周报按哪个口径写？", consequence: "选完就开始", consequenceInline: true, actions: [{ key: "a", label: "按上周", variant: "secondary", result: "已选：按上周" }, { key: "b", label: "按新季度", variant: "secondary", result: "已选：按新季度" }] }),
						h(m.PendingCard.Item, { avatar: "蓝", name: "阿蓝", kind: "发布", text: "把登录页发到正式环境。", actions: [{ key: "go", label: "发布", result: "已发布", onClick: () => wait(700, true) }] })
					),
					h(m.ComputerBar, { name: "MacBook Pro", state: pc, onAction: () => setPc(pc === "online" ? "reconnecting" : pc === "reconnecting" ? "offline" : "online") }),
					h(
						"div",
						{ style: { display: "flex", gap: 18, alignItems: "center", padding: "8px 2px", fontSize: "var(--qum-fs-sub)", color: "var(--qu-muted)" } },
						["working", "waiting", "offline", "done"].map((s) => h("span", { key: s, style: { display: "inline-flex", alignItems: "center", gap: 6 } }, h(m.StatusDot, { status: s, size: 12 }), { working: "在忙", waiting: "等你", offline: "离线", done: "完成" }[s]))
					),
					h(m.FeedbackHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});

	qiaoMobileDemo({
		id: "cards-chat",
		group: G,
		title: "ConfirmCard 确认 · HandoffCard 交接 · PushCard 推送",
		desc: "确认卡：同意后转圈 → 「已发送」，「改一下」→「已取消」；交接卡：进行中 / 完成 / 失败；推送卡：有用 / 没用，点头一行收起。",
		render({ m, h, React }) {
			function Demo() {
				const [p, setP] = React.useState(40);
				React.useEffect(() => {
					const timer = setInterval(() => setP((x) => (x >= 100 ? 10 : x + 9)), 600);
					return () => clearInterval(timer);
				}, []);
				return h(
					"div",
					{ style: { height: "100%", overflowY: "auto", padding: "56px 16px 24px", boxSizing: "border-box", display: "grid", alignContent: "start", gap: 10 } },
					h(m.ConfirmCard, {
						title: "把这封邮件发给华信李总？",
						fields: [{ label: "收件人", value: "李建国 · ljg@huaxin.cn" }, { label: "附件", value: "供应商报价对比.xlsx" }],
						actions: [{ key: "edit", label: "改一下", variant: "ghost", result: "已取消", cancel: true }, { key: "send", label: "同意发送", variant: "primary", result: "已发送", onClick: () => wait(900) }]
					}),
					h(m.ConfirmCard, { title: "把周报发到「门店群」？", fields: [{ label: "群", value: "门店群 · 18 人" }], actions: [{ key: "x", label: "不发了", variant: "ghost" }, { key: "send", label: "发送", result: "已发送", onClick: () => wait(700, true) }] }),
					h(m.HandoffCard, { avatar: "文", name: "文书", computer: "MacBook Pro", step: "正在排版《Q4 预算与排期》", stepIndex: 3, stepCount: 4, progress: p }),
					h(m.HandoffCard, { avatar: "满", name: "小满", computer: "云电脑", step: "周报写好了", state: "done" }),
					h(m.HandoffCard, { avatar: "蓝", name: "阿蓝", computer: "Mac mini", step: "打包登录页", progress: 62, state: "failed", error: "电脑休眠了" }),
					h(m.PushCard, { avatar: "巧", name: "小巧", time: "刚刚", collapsible: true }, "《周报模板》更新了，新版把结论放在第一屏。"),
					h(m.HandoffCard, { avatar: "数", name: "数据分析", computer: "MacBook Pro", step: "正在读三家报价表" }),
					h(m.PushCard, { avatar: "巧", name: "小巧", time: "09:00", feedback: false }, "今天 14:00 有和设计组的会。"),
					h(m.PushCard, { avatar: "巧", name: "小巧", time: "08:01", feedback: "useless", note: "不相关" }, "答过的样子：只留选中的「没用」，原因跟在同一排。"),
					h("div", { style: { display: "flex", gap: 8 } }, h(m.Tag, { tone: "primary", onClick() {} }, "只看等你的"), h(m.Tag, { onClick() {}, onClose() {} }, "文书"))
				);
			}
			return h(Demo);
		}
	});
})();
