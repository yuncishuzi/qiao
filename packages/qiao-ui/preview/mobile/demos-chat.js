/* 移动端预览：聊天（src/mobile/chat.js，外加 Uploader 横条、toast 贴着输入框、JumpToLatest）。 */
(function () {
	"use strict";
	const G = "聊天";
	const h = React.createElement;
	const { useState, useRef, useEffect } = React;

	const pic = (a, b) =>
		"data:image/svg+xml," +
		encodeURIComponent(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="' +
				a +
				'"/><circle cx="84" cy="34" r="14" fill="' +
				b +
				'"/><path d="M0 96l34-38 26 26 18-16 42 40H0z" fill="' +
				b +
				'" opacity=".7"/></svg>'
		);

	const REPLY =
		"好的，我把**门店周报**的数据整理了一下：\n\n- 本周营收 12.4 万，环比 +8%\n- 客单价 86 元\n\n算法在这里：\n\n```js\nconst growth = (cur - prev) / prev;\nconsole.log((growth * 100).toFixed(1) + \"%\");\n```\n\n要我顺手做成图表吗？";

	/** 演示用的头像：主色底首字（真实 App 用「巧仔」动画头像，传元素进去）。 */
	function Q(m) {
		return h(m.Avatar, { name: "巧", size: 24 });
	}

	/* ---------------- 1 一整页对话 ---------------- */
	qiaoMobileDemo({
		id: "chat-thread",
		group: G,
		title: "对话页 · 整页",
		desc: "助手头像行 + 细边气泡、用户主色气泡、执行工具折叠、正在思考、代码块；底部输入框（发出后转圈、可停止），离底部远时出现「跳到最新」。长按气泡出菜单。",
		render({ m, phoneId }) {
			function Demo() {
				const [msgs, setMsgs] = useState([
					{ id: 1, side: "user", text: "帮我看看这周门店的数据" },
					{ id: 2, side: "assistant", tools: true, text: REPLY, time: "10:24" },
					{ id: 3, side: "user", text: "做成图表发给店长", status: "failed" }
				]);
				const [busy, setBusy] = useState(false);
				const timer = useRef(0);
				const composer = useRef(null);
				useEffect(() => () => clearTimeout(timer.current), []);
				const send = (text) => {
					setMsgs((l) => l.concat({ id: Date.now(), side: "user", text }));
					setBusy(true);
					timer.current = setTimeout(() => {
						setBusy(false);
						setMsgs((l) => l.concat({ id: Date.now() + 1, side: "assistant", text: "收到：「" + text + "」。我这就去办。", time: "10:26" }));
					}, 2600);
				};
				const menu = [
					{ key: "copy", label: "复制" },
					{ key: "quote", label: "引用" },
					{ key: "del", label: "删除", danger: true }
				];
				return h(
					m.Page,
					{
						nav: h(m.NavBar, { title: "小巧", back: true }),
						float: h(m.JumpToLatest, { count: 2 }),
						bottom: h(m.Composer, {
								dock: true,
								cardRef: composer,
								busy,
								onStop: () => {
									clearTimeout(timer.current);
									setBusy(false);
									m.toast("已停止", { scope: phoneId, anchor: composer });
								},
								onSubmit: send,
								onAdd: () => m.toast("这里弹出选附件的菜单", { scope: phoneId, anchor: composer }),
								onMic: () => m.toast("按住说话", { scope: phoneId, anchor: composer })
							})
					},
					h(
						"div",
						{ style: { padding: "12px 14px 20px" } },
						msgs.map((x, i) => {
							const prev = msgs[i - 1];
							const cont = prev && prev.side === x.side && x.side === "assistant";
							if (x.side === "user")
								return h(m.ChatMessage, {
									key: x.id,
									side: "user",
									text: x.text,
									menu,
									onMenuAction: (k) => m.toast(k === "copy" ? "已复制" : k === "quote" ? "已引用" : "已删除", { scope: phoneId, anchor: composer }),
									status: x.status,
									onRetry: () => setMsgs((l) => l.map((y) => (y.id === x.id ? Object.assign({}, y, { status: undefined }) : y)))
								});
							return h(
								React.Fragment,
								{ key: x.id },
								x.tools
									? h(m.ToolRunGroup, {
											items: [
												{ key: 1, title: "读取 周报.xlsx", meta: "120 行" },
												{ key: 2, title: "搜索 「客单价」", meta: "3 处" },
												{ key: 3, title: "终端 · python stats.py", meta: "2 秒", detail: h(m.CodeBlock, { code: "$ python stats.py\nrevenue 124000\nprev    114800\ngrowth  8.0%", title: "终端" }) }
											]
									  })
									: null,
								h(m.ChatMessage, { avatar: Q(m), name: "小巧", time: x.time, continued: cont, text: x.text, menu, onMenuAction: (k) => m.toast(k, { scope: phoneId, anchor: composer }) })
							);
						}),
						busy ? h(m.ThinkingRow, { avatar: Q(m) }) : null,
						h("div", { style: { height: 480 } })
					)
				);
			}
			return h(React.Fragment, null, h(Demo), h(m.FeedbackHost, { scope: phoneId }));
		}
	});

	/* ---------------- 2 输入框的几种样子 ---------------- */
	qiaoMobileDemo({
		id: "chat-composer",
		group: G,
		title: "Composer · 输入框",
		desc: "灰色实心、圆角 16；空着右边是麦克风，有字换成发送，在答时是停止；字多了、上面有附件 / 引用时字在上、按钮在下（最高 160 后里面滚）。",
		render({ m, ui, Page }) {
			const L = (t) => h("div", { style: { margin: "18px 4px 8px", fontSize: 13, color: "var(--qu-muted)" } }, t);
			function Live() {
				const [v, setV] = useState("");
				const [sent, setSent] = useState(null);
				return h(
					React.Fragment,
					null,
					h(m.Composer, { value: v, onValueChange: setV, onSubmit: (t) => setSent(t), onAdd: () => {}, onMic: () => {} }),
					sent ? h("div", { style: { margin: "6px 4px 0", fontSize: 13, color: "var(--qu-muted)" } }, "发出：" + sent) : null
				);
			}
			const items = [
				{ id: "a", url: pic("#cfe0f5", "#5d86c4"), status: "done" },
				{ id: "b", name: "周报.xlsx", size: 48213, status: "done" }
			];
			return h(
				Page,
				{ title: "输入框", padded: true },
				L("可以打字（回车换行，点发送）"),
				h(Live),
				L("下一句的猜测（点了填进输入框）"),
				h(function Guess() {
					const [v, setV] = useState("");
					return h(m.Composer, { value: v, onValueChange: setV, suggestion: "帮我把周报做成图表", onAdd: () => {}, onMic: () => {}, onSubmit: () => setV("") });
				}),
				L("有字：发送"),
				h(m.Composer, { defaultValue: "帮我把这段话改得正式一点", onAdd: () => {}, onMic: () => {}, onSubmit: () => {} }),
				L("在答：停止"),
				h(m.Composer, { busy: true, onStop: () => {}, onAdd: () => {}, placeholder: "小巧正在回答…" }),
				L("多行：字在上、按钮在下"),
				h(m.Composer, { defaultValue: "第一行：这周的数据\n第二行：上周的数据\n第三行：帮我对比一下，看看哪几家店涨得最多，原因可能是什么", onAdd: () => {}, onSubmit: () => {} }),
				L("附件横条 + 引用"),
				h(m.Composer, {
					onAdd: () => {},
					sendable: true,
					onSubmit: () => {},
					top: [
						h(m.Uploader, { key: "u", layout: "strip", items, onRemove: () => {} }),
						h(m.ComposerDraft, { key: "q", onClose: () => {} }, "本周营收 12.4 万，环比 +8%")
					]
				}),
				L("正在编辑发过的一条"),
				h(m.Composer, { defaultValue: "做成图表发给店长", onAdd: () => {}, top: h(m.ComposerDraft, { kind: "edit", onClose: () => {} }), onSubmit: () => {} }),
				L("不能用（电脑离线）"),
				h(m.Composer, { disabled: true, placeholder: "电脑离线，暂时不能发", onAdd: () => {}, onMic: () => {} }),
				L("回车发送（enterSends）、自定义右边"),
				h(m.Composer, { enterSends: true, onSubmit: () => {}, left: null, right: h(m.Button, { size: "sm", variant: "ghost", icon: h(ui.Icons.Sparkle) }, "灵感") })
			);
		}
	});

	/* ---------------- 3 消息 ---------------- */
	qiaoMobileDemo({
		id: "chat-message",
		group: G,
		title: "ChatMessage · 消息",
		desc: "助手：头像 + 名字 + 时间一行，气泡细边淡底、左上角收尖；接着说的不再出头像行。用户：主色气泡靠右。附件、发送中、没发出去 + 重发、正在思考。",
		render({ m, ui, Page, phoneId }) {
			return h(
				React.Fragment,
				null,
				h(
					Page,
					{ title: "消息", padded: true },
					h(m.ChatMessage, { avatar: Q(m), name: "小巧", time: "09:12", text: "早上好！今天有 **3 件事**要跟进。" }),
					h(m.ChatMessage, { continued: true, text: "第一件：门店周报还没交。" }),
					h(m.ChatMessage, { side: "user", text: "先看周报", quote: "第一件：门店周报还没交。" }),
					h(m.ChatMessage, {
						side: "user",
						bubble: false,
						attachments: [
							h(m.Image, { key: 1, src: pic("#f4dccb", "#c7703f"), width: 120, height: 120, radius: 12 }),
							h(m.FileCard, { key: 2, name: "门店周报.xlsx", size: 48213 })
						]
					}),
					h(m.ChatMessage, { side: "user", text: "这张图也一起看", status: "sending" }),
					h(m.ChatMessage, { side: "user", text: "把它发给店长", status: "failed", onRetry: () => m.toast("重发中", { scope: phoneId }) }),
					h(m.ChatMessage, {
						avatar: Q(m),
						name: "小巧",
						time: "09:14",
						text: "周报我看完了，营收 12.4 万。",
						actions: [
							h(m.Button, { key: "c", size: "sm", variant: "ghost", icon: h(ui.Icons.Copy), "aria-label": "复制" }),
							h(m.Button, { key: "r", size: "sm", variant: "ghost", icon: h(ui.Icons.Refresh), "aria-label": "重新回答" })
						]
					}),
					h(m.ChatMessage, { side: "user", tone: "fill", text: "灰色气泡（tone=fill，同电脑）" }),
					h(m.ThinkingRow, { avatar: Q(m), label: "正在查资料：门店客单价" })
				),
				h(m.FeedbackHost, { scope: phoneId })
			);
		}
	});

	/* ---------------- 4 执行工具 ---------------- */
	qiaoMobileDemo({
		id: "chat-tools",
		group: G,
		title: "ToolRunGroup · 执行工具",
		desc: "「执行工具 N 次」一行，点开是挂在左侧细竖线下的步骤：完成勾、进行中空心圈、出错提醒；有内容的步骤再点开。在跑时组头「正在执行中 · N 秒」带流光。",
		render({ m, Page }) {
			function Running() {
				const [s, setS] = useState(3);
				useEffect(() => {
					const id = setInterval(() => setS((x) => x + 1), 1000);
					return () => clearInterval(id);
				}, []);
				return h(m.ToolRunGroup, {
					running: true,
					seconds: s,
					current: "npm test",
					defaultOpen: true,
					items: [
						{ key: 1, title: "读取 package.json" },
						{ key: 2, title: "终端 · npm test", state: "running" }
					]
				});
			}
			return h(
				Page,
				{ title: "执行工具", padded: true },
				h(m.ToolRunGroup, {
					items: [
						{ key: 1, title: "读取 OpsModels.tsx", meta: "240 行" },
						{ key: 2, title: "搜索 「price」", meta: "5 处" },
						{ key: 3, title: "编辑 pricing.ts", meta: h("span", { style: { color: "var(--qu-ok-text)" } }, "+12 −3") }
					]
				}),
				h(m.ChatMessage, { avatar: Q(m), name: "小巧", time: "14:02", text: "改好了，价格表换成新的三档。" }),
				h(m.ToolRunGroup, {
					defaultOpen: true,
					items: [
						{ key: 1, title: "读取 周报.xlsx", meta: "120 行" },
						{
							key: 2,
							title: "终端 · python stats.py",
							state: "error",
							meta: "退出码 1",
							detail: h(m.CodeBlock, { code: "$ python stats.py\nTraceback (most recent call last):\n  File \"stats.py\", line 3\nKeyError: 'revenue'", title: "终端" })
						},
						{ key: 3, title: "打开网页 qiao.bot/pricing", state: "stopped" }
					]
				}),
				h(Running),
				h(m.ToolRunGroup, { summary: "过程", items: [{ key: 1, title: "思考了 4 秒" }, { key: 2, title: "读取 2 个文件" }] })
			);
		}
	});

	/* ---------------- 5 代码块 ---------------- */
	qiaoMobileDemo({
		id: "chat-code",
		group: G,
		title: "CodeBlock · 代码块",
		desc: "桌面 CodeBlock 的手机尺寸：头部一直在（语言 / 文件标签 / 「代码」），复制是圆角方形按钮；长行横向滑；diff 按行着色、头部带增删数。",
		render({ m, Page }) {
			return h(
				Page,
				{ title: "代码块", padded: true },
				h("div", { style: { display: "flex", flexDirection: "column", gap: 14 } },
					h(m.CodeBlock, { language: "python", code: "import pandas as pd\n\ndf = pd.read_excel(\"周报.xlsx\")\nprint(df.groupby(\"门店\")[\"营收\"].sum().sort_values(ascending=False).head(10))" }),
					h(m.CodeBlock, { file: "src/pricing.ts", code: "export const PLANS = [\n  { id: \"pro\", price: 39 },\n  { id: \"team\", price: 149 },\n];" }),
					h(m.CodeBlock, {
						file: "pricing.ts",
						language: "diff",
						code: "@@ -1,4 +1,4 @@\n export const PLANS = [\n-  { id: \"pro\", price: 29 },\n-  { id: \"team\", price: 99 },\n+  { id: \"pro\", price: 39 },\n+  { id: \"team\", price: 149 },\n+  { id: \"biz\", price: 599 },\n ];"
					}),
					h(m.CodeBlock, { code: "npm run build && rsync -av dist/ prod:/srv/qiao/releases/2612031200/ --exclude node_modules" }),
					h(m.CodeBlock, { language: "text", wrap: true, code: "wrap=true 时长行折行，不横向滑：这一行特别长，用来看折行之后的样子，比如一段很长的错误信息。" })
				)
			);
		}
	});

	/* ---------------- 6 附件横条 ---------------- */
	qiaoMobileDemo({
		id: "chat-uploader-strip",
		group: G,
		title: "Uploader · 横条（layout=strip）",
		desc: "一排横着滑：图片 60 方块，文件是图标 + 名字 + 大小；右上角 ×（点按区 44）；上传中显示进度，失败点一下重试。默认没有添加格。",
		render({ m, Page }) {
			function Demo() {
				const [items, setItems] = useState([
					{ id: 1, url: pic("#cfe0f5", "#5d86c4"), status: "done" },
					{ id: 2, url: pic("#d7ecd9", "#4f9a5c"), status: "uploading", progress: 46 },
					{ id: 3, name: "门店周报-11月.xlsx", size: 1048576 * 2.4, status: "done" },
					{ id: 4, url: pic("#e6dcf3", "#7b5bb7"), status: "error" },
					{ id: 5, name: "合同.pdf", size: 320000, status: "uploading" },
					{ id: 6, url: pic("#f6e7b8", "#b8871d"), status: "done" }
				]);
				const remove = (it) => setItems((l) => l.filter((x) => x.id !== it.id));
				const retry = (it) => setItems((l) => l.map((x) => (x.id === it.id ? Object.assign({}, x, { status: "uploading", progress: 10 }) : x)));
				return h(
					React.Fragment,
					null,
					h(m.Uploader, { layout: "strip", items, onRemove: remove, onRetry: retry }),
					h("div", { style: { height: 20 } }),
					h(m.Composer, { onAdd: () => {}, sendable: items.length > 0, onSubmit: () => setItems([]), top: items.length ? h(m.Uploader, { layout: "strip", items, onRemove: remove, onRetry: retry }) : null })
				);
			}
			return h(Page, { title: "附件横条", padded: true }, h(Demo));
		}
	});

	/* ---------------- 7 贴着输入框的 toast + 跳到最新 ---------------- */
	qiaoMobileDemo({
		id: "chat-toast-anchor",
		group: G,
		title: "Toast 贴着输入框 · JumpToLatest",
		desc: "toast 传 anchor（或 ToastHost 的 anchor），显示在输入框上方 12px，输入框长高 / 键盘弹起时跟着走。「跳到最新」是圆角方形、居中，带新消息数。",
		render({ m, phoneId }) {
			function Demo() {
				const box = useRef(null);
				const say = (text, tone) => m.toast(text, { scope: phoneId, tone });
				return h(React.Fragment, null, h(m.ToastHost, { scope: phoneId, anchor: box }), h(
					m.Page,
					{
						nav: h(m.NavBar, { title: "助手", back: true }),
						float: h(m.JumpToLatest, { visible: true, count: 3 }),
						bottom: h(m.Composer, { dock: true, cardRef: box, onAdd: () => say("附件最多 9 个，多的没加上", "warn"), onSubmit: () => say("已发送", "ok") })
					},
					h(
						"div",
						{ style: { padding: "12px 14px", display: "flex", flexDirection: "column", gap: 10 } },
						h(m.Button, { onClick: () => say("新对话已开始") }, "普通提示"),
						h(m.Button, { onClick: () => say("引用的图取不到", "danger") }, "出错提示"),
						h(m.Button, { onClick: () => m.toast("已删除", { scope: phoneId, action: { label: "撤销", onClick: () => {} } }) }, "带撤销")
					)
				));
			}
			return h(Demo);
		}
	});

	/* ---------------- 0.16.2：@ 提到谁、失败原因、气泡记号、可点的「正在思考」 ---------------- */
	qiaoMobileDemo({
		id: "chat-mentions",
		group: G,
		title: "@ 提到谁 · 失败原因 · 可点的正在思考",
		desc: "输入框里打 @：上面出成员列表，焦点留在输入框（↑↓ 回车 / 点一项）；回答失败写原因（statusText）；气泡带 data-row（bubbleProps）；点「正在思考」看过程；「跳到最新」只带红点（dot）。",
		render({ m, ui, phoneId }) {
			const people = [
				["xq", "小巧", "助理"],
				["xz", "写作助手", "文案、周报"],
				["sj", "数据分析", "表格、图表"],
				["sj2", "设计助手", "海报、配色"]
			];
			function Demo() {
				const [value, setValue] = useState("");
				const [picked, setPicked] = useState([]);
				const [open, setOpen] = useState(false);
				return h(
					m.Page,
					{
						nav: h(m.NavBar, { title: "门店群", back: true, onBack() {} }),
						float: h(m.JumpToLatest, { visible: true, dot: true }),
						bottom: h(m.Composer, {
							dock: true,
							value,
							onValueChange: setValue,
							placeholder: "打 @ 提到谁",
							onSubmit: () => m.toast("发出去了，提到 " + (picked.length || 0) + " 位", { scope: phoneId }),
							mentions: { items: people.map((p) => ({ key: p[0], label: p[1], desc: p[2], avatar: h(m.Avatar, { name: p[1], size: 28 }) })), onPick: (it) => void setPicked((l) => l.concat(it.key)) }
						})
					},
					h(
						"div",
						{ style: { padding: "12px 16px", display: "grid", gap: 14 } },
						h(m.ChatMessage, { side: "user", text: "@数据分析 把这周的客单价做成图", bubbleProps: { "data-row": "r1" } }),
						h(m.ChatMessage, { avatar: "巧", name: "数据分析", time: "10:31", text: "好的，正在读这周的销售表。", bubbleProps: { "data-row": "r2" } }),
						h(m.ChatMessage, { avatar: "巧", name: "数据分析", continued: true, status: "failed", statusText: "电脑连不上了（已休眠）", onRetry: () => m.toast("重新回答", { scope: phoneId }), text: "图表画到一半……", bubbleProps: { "data-row": "r3" } }),
						h(m.ThinkingRow, { avatar: "巧", label: open ? "正在读：门店周报.xlsx（点了收起）" : "正在思考（点我看过程）", onClick: () => setOpen(!open) })
					),
					h(m.FeedbackHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});
})();
