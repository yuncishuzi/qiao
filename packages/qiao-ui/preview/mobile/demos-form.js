/* 移动端预览：表单与输入（src/mobile/form.js） */
(function () {
	"use strict";
	const G = "表单";
	const h = React.createElement;
	const { useState, useEffect, useRef } = React;

	/* ---------- 演示用的小零件（不属于组件库） ---------- */

	/** 带底部固定按钮的页面：顶部安全区 + 可滚动正文 + 贴底操作条。 */
	function Shell(props) {
		return h(
			"div",
			{ style: { position: "absolute", inset: 0, display: "flex", flexDirection: "column", paddingTop: "var(--qum-safe-top)" } },
			props.top || null,
			h("div", { style: Object.assign({ flex: 1, minHeight: 0, overflow: "auto", padding: "4px 16px 24px" }, props.bodyStyle) }, props.children),
			props.bottom
				? h(
						"div",
						{ style: { flex: "none", padding: "12px 16px calc(var(--qum-safe-bottom) + 8px)", background: "var(--qu-bg)", borderTop: "var(--qum-hair) solid var(--qu-border)" } },
						props.bottom
				  )
				: null
		);
	}
	function Back(props) {
		const { m } = props;
		return h(
			"div",
			{ style: { display: "flex", alignItems: "center", height: 44, padding: "0 4px" } },
			h(m.IconButton, { label: "返回" }, h(props.ui.Icons.ChevronLeft)),
			h("div", { style: { flex: 1, textAlign: "center", fontSize: 17, fontWeight: 600 } }, props.title || ""),
			h("span", { style: { width: 44 } })
		);
	}
	function Label(props) {
		return h("div", { style: { fontSize: 13, color: "var(--qu-muted)", margin: "18px 4px 8px" } }, props.children);
	}
	function Row(props) {
		return h("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10 } }, props.children);
	}
	function Group(props) {
		return h("div", { style: Object.assign({ borderRadius: 14, background: "var(--qu-surface-2)", overflow: "hidden" }, props.style) }, props.children);
	}
	/** 设置行：标题 + 右侧控件或值。 */
	function Line(props) {
		return h(
			props.onClick ? "button" : "div",
			{
				type: props.onClick ? "button" : undefined,
				onClick: props.onClick,
				style: {
					display: "flex",
					alignItems: "center",
					gap: 12,
					width: "100%",
					minHeight: 52,
					padding: "6px 16px",
					border: 0,
					borderTop: props.first ? "0" : "var(--qum-hair) solid var(--qu-border)",
					background: "transparent",
					color: "var(--qu-fg)",
					font: "inherit",
					fontSize: 16,
					textAlign: "left",
					cursor: props.onClick ? "pointer" : undefined
				}
			},
			h("span", { style: { flex: 1, minWidth: 0 } }, props.title, props.desc ? h("div", { style: { fontSize: 13, color: "var(--qu-muted)", marginTop: 2 } }, props.desc) : null),
			props.value != null ? h("span", { style: { color: "var(--qu-muted)", fontSize: 15 } }, props.value) : null,
			props.children
		);
	}
	const shot = (a, b, kind) =>
		"data:image/svg+xml," +
		encodeURIComponent(
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="' +
				a +
				'"/>' +
				(kind === 1
					? '<rect x="14" y="18" width="92" height="12" rx="3" fill="' + b + '"/><rect x="14" y="40" width="70" height="8" rx="3" fill="' + b + '" opacity=".6"/><rect x="14" y="56" width="80" height="8" rx="3" fill="' + b + '" opacity=".6"/><rect x="14" y="78" width="92" height="28" rx="6" fill="' + b + '" opacity=".35"/>'
					: '<circle cx="84" cy="34" r="14" fill="' + b + '"/><path d="M0 96l34-38 26 26 18-16 42 40H0z" fill="' + b + '" opacity=".7"/>') +
				"</svg>"
		);

	/* ---------- 1 按钮 ---------- */

	qiaoMobileDemo({
		id: "form-buttons",
		group: G,
		title: "按钮 · 图标按钮",
		desc: "lg 50 撑满 / md 40 / sm 32；五种样式；加载中挡住点按。点任一按钮看加载态。",
		render({ m, ui, Page }) {
			function Demo() {
				const [busy, setBusy] = useState("");
				const run = (k) => () => {
					setBusy(k);
					setTimeout(() => setBusy(""), 1600);
				};
				const B = (k, p, label) => h(m.Button, Object.assign({ key: k, loading: busy === k, onClick: run(k) }, p), label);
				return h(
					Page,
					{ title: "按钮", padded: true },
					h(Label, null, "大按钮 · lg"),
					h("div", { style: { display: "flex", flexDirection: "column", gap: 8 } }, B("a", { variant: "primary", size: "lg" }, "派给小巧"), B("b", { size: "lg" }, "稍后再说"), B("c", { variant: "danger", size: "lg" }, "删除助手")),
					h(Label, null, "普通 · md"),
					h(Row, null, B("d", { variant: "primary" }, "保存"), B("e", {}, "取消"), B("f", { variant: "ghost" }, "查看全部"), B("g", { variant: "danger-soft" }, "移除")),
					h(Label, null, "小 · sm"),
					h(Row, null, B("h", { variant: "primary", size: "sm" }, "派活"), B("i", { size: "sm", icon: h(ui.Icons.Edit) }, "编辑"), B("j", { size: "sm", variant: "danger" }, "删除"), B("k", { size: "sm", variant: "ghost" }, "重命名")),
					h(Label, null, "加载中 · 不可用"),
					h(Row, null, h(m.Button, { variant: "primary", loading: true }, "正在同步"), h(m.Button, { loading: true }, "上传中"), h(m.Button, { variant: "primary", disabled: true }, "提交"), h(m.Button, { disabled: true }, "撤回")),
					h(Label, null, "图标按钮 · 44 触控区"),
					h(
						Row,
						null,
						h(m.IconButton, { label: "更多" }, h(ui.Icons.More)),
						h(m.IconButton, { label: "搜索" }, h(ui.Icons.Search)),
						h(m.IconButton, { label: "设置", variant: "secondary" }, h(ui.Icons.Settings)),
						h(m.IconButton, { label: "新任务", variant: "primary" }, h(ui.Icons.Plus)),
						h(m.IconButton, { label: "删除", disabled: true }, h(ui.Icons.Trash))
					)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 2 登录：手机号 ---------- */

	qiaoMobileDemo({
		id: "form-login",
		group: G,
		title: "登录 · 输入框",
		desc: "50 高、16 号字（iOS 不放大）；前缀、清除、密码显隐、错误态、字数上限。",
		render({ m, ui }) {
			function Demo() {
				const [phone, setPhone] = useState("138 0000 00");
				const [pwd, setPwd] = useState("qiao2026");
				const [mail, setMail] = useState("alex@qiao");
				const digits = phone.replace(/\D/g, "");
				const fmt = (v) => {
					const d = v.replace(/\D/g, "").slice(0, 11);
					return [d.slice(0, 3), d.slice(3, 7), d.slice(7)].filter(Boolean).join(" ");
				};
				return h(
					Shell,
					{ top: h(Back, { m, ui }), bottom: h(m.Button, { variant: "primary", size: "lg", disabled: digits.length !== 11 }, "获取验证码") },
					h("div", { style: { fontSize: 26, fontWeight: 700, margin: "8px 4px 20px" } }, "登录 Qiao"),
					h(
						"div",
						{ style: { display: "flex", flexDirection: "column", gap: 12 } },
						h(m.Input, {
							value: phone,
							onValueChange: (v) => setPhone(fmt(v)),
							prefix: h("span", { style: { color: "var(--qu-fg)", fontWeight: 500, paddingRight: 8, borderRight: "var(--qum-hair) solid var(--qu-border-strong)" } }, "+86"),
							placeholder: "手机号",
							inputMode: "tel",
							autoComplete: "tel",
							clearable: true,
							"aria-label": "手机号"
						}),
						h(m.Input, { type: "password", value: pwd, onValueChange: setPwd, placeholder: "密码", autoComplete: "current-password", "aria-label": "密码", prefix: h(ui.Icons.Lock) }),
						h(m.Input, { value: mail, onValueChange: setMail, invalid: true, placeholder: "邮箱", "aria-label": "邮箱", clearable: true, inputMode: "email" }),
						h("div", { style: { fontSize: 13, color: "var(--qu-danger-text)", margin: "-6px 4px 0" } }, "邮箱格式不对"),
						h(m.Input, { placeholder: "邀请码（选填）", maxLength: 8, suffix: h("span", { style: { fontSize: 13 } }, "8 位"), "aria-label": "邀请码" }),
						h(m.Input, { value: "公司电脑 · MacBook Pro", disabled: true, "aria-label": "设备" })
					)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 3 验证码 ---------- */

	qiaoMobileDemo({
		id: "form-code",
		group: G,
		title: "验证码",
		desc: "6 格、一个真输入框（短信自动填充、整段粘贴）；输入 000000 看错误抖动；右上切换密文。",
		render({ m, ui }) {
			function Demo() {
				const [code, setCode] = useState("48");
				const [err, setErr] = useState(false);
				const [secure, setSecure] = useState(false);
				const [left, setLeft] = useState(52);
				const [busy, setBusy] = useState(false);
				useEffect(() => {
					if (left <= 0) return undefined;
					const id = setTimeout(() => setLeft(left - 1), 1000);
					return () => clearTimeout(id);
				}, [left]);
				const check = (c) => {
					setBusy(true);
					setTimeout(() => {
						setBusy(false);
						if (c === "000000") {
							setErr(true);
						}
					}, 600);
				};
				return h(
					Shell,
					{
						top: h(
							"div",
							{ style: { display: "flex", alignItems: "center", height: 44, padding: "0 4px" } },
							h(m.IconButton, { label: "返回" }, h(ui.Icons.ChevronLeft)),
							h("span", { style: { flex: 1 } }),
							h(m.Button, { variant: "ghost", size: "sm", onClick: () => setSecure(!secure) }, secure ? "显示" : "密文")
						),
						bottom: h(m.Button, { variant: "primary", size: "lg", loading: busy, disabled: code.length < 6, onClick: () => check(code) }, "登录")
					},
					h("div", { style: { fontSize: 24, fontWeight: 700, margin: "8px 4px 4px" } }, "输入验证码"),
					h("div", { style: { fontSize: 14, color: "var(--qu-muted)", margin: "0 4px 28px" } }, "已发送到 138 **** 0000"),
					h(m.CodeInput, {
						value: code,
						secure,
						error: err,
						onChange: (v) => {
							setCode(v);
							if (err) setErr(false);
						},
						onComplete: check
					}),
					err ? h("div", { style: { fontSize: 14, color: "var(--qu-danger-text)", textAlign: "center", marginTop: 14 } }, "验证码不对，再试一次") : null,
					h(
						"div",
						{ style: { textAlign: "center", marginTop: err ? 6 : 20 } },
						left > 0 ? h("span", { style: { fontSize: 14, color: "var(--qu-muted)" } }, left + " 秒后重新获取") : h(m.Button, { variant: "ghost", size: "sm", onClick: () => setLeft(60) }, "重新获取")
					)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 4 新建助手（整表校验） ---------- */

	qiaoMobileDemo({
		id: "form-new-bot",
		group: G,
		title: "新建助手 · 表单",
		desc: "标签在上、错误在下；直接点「创建」看必填和格式校验。含 Textarea、Selector、Switch、Stepper、Slider。",
		render({ m, ui }) {
			function Demo() {
				const form = m.useForm({ name: "", skill: "", tags: ["写作"], tone: "brief", proactive: true, jobs: 2, creative: 40, handle: "" });
				const [done, setDone] = useState(null);
				const F = m.Field;
				return h(
					Shell,
					{
						top: h(Back, { m, ui, title: "新建助手" }),
						bottom: h(m.Button, { variant: "primary", size: "lg", type: "submit", form: "qum-demo-newbot" }, "创建")
					},
					h(
						m.Form,
						{ id: "qum-demo-newbot", form, onSubmit: (v) => setDone(v.name) },
						h(F, { name: "name", label: "名字", required: true }, h(m.Input, { placeholder: "比如：文书", maxLength: 12, clearable: true })),
						h(
							F,
							{ name: "handle", label: "@ 名", rules: [{ pattern: /^[a-z][a-z0-9_]{1,15}$/, message: "小写字母开头，2–16 位字母、数字或下划线" }] },
							h(m.Input, { placeholder: "wenshu", prefix: "@", autoCapitalize: "off", autoCorrect: "off" })
						),
						h(
							F,
							{ name: "skill", label: "擅长做什么", required: true, rules: [{ validator: (v) => (v.trim().length < 4 ? "多写几个字，至少 4 个" : true) }] },
							h(m.Textarea, { placeholder: "比如：写合同、改稿子、整理会议纪要", minRows: 3, maxRows: 6, maxLength: 200, showCount: true, resizable: true })
						),
						h(F, { name: "tags", label: "常用标签", required: true }, h(m.Selector, { multiple: true, columns: 0, options: ["写作", "合同", "会议", "翻译", "表格", "调研"] })),
						h(
							F,
							{ name: "tone", label: "回复风格" },
							h(m.Selector, {
								options: [
									{ value: "brief", label: "简洁", desc: "先给结论" },
									{ value: "detail", label: "详细", desc: "带步骤" },
									{ value: "casual", label: "口语", desc: "像聊天" }
								]
							})
						),
						h(
							Group,
							null,
							h(Line, { first: true, title: "主动发消息", desc: "有进展时在群里说一声" }, h(F, { name: "proactive", valueProp: "checked" }, h(m.Switch, { label: "主动发消息" }))),
							h(Line, { title: "同时进行的任务" }, h(F, { name: "jobs" }, h(m.Stepper, { min: 1, max: 5, "aria-label": "同时进行的任务" })))
						),
						h(
							F,
							{ name: "creative", label: "创意程度" },
							h(m.Slider, {
								step: 10,
								"aria-label": "创意程度",
								marks: [
									{ value: 0, label: "严谨" },
									{ value: 50, label: "平衡" },
									{ value: 100, label: "发散" }
								]
							})
						),
						done ? h("div", { style: { fontSize: 14, color: "var(--qu-ok-text)", textAlign: "center" } }, "已创建「" + done + "」") : null
					)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 5 搜索 ---------- */

	qiaoMobileDemo({
		id: "form-search",
		group: G,
		title: "搜索框",
		desc: "36 高；聚焦后右侧出现「取消」；回车搜索（输入法组字时不触发）。",
		render({ m, ui, Page }) {
			const ALL = ["周报 · 11 月第 4 周.docx", "合同审阅清单.xlsx", "会议纪要 11-28.md", "报价单 v3.pdf", "小巧的任务记录", "文书 · 改稿子", "公司电脑 · 日志"];
			function Demo() {
				const [q, setQ] = useState("");
				const [last, setLast] = useState("");
				const list = ALL.filter((x) => !q || x.toLowerCase().includes(q.toLowerCase()));
				return h(
					Page,
					{ title: "文件" },
					h("div", { style: { padding: "4px 16px 8px" } }, h(m.SearchBar, { value: q, onChange: setQ, placeholder: "搜索文件和会话", onSearch: setLast, onCancel: () => setLast("") })),
					last ? h("div", { style: { padding: "0 20px 6px", fontSize: 13, color: "var(--qu-muted)" } }, "搜索「" + last + "」") : null,
					list.map((x, i) =>
						h(
							"div",
							{ key: x, style: { display: "flex", alignItems: "center", gap: 12, minHeight: 52, padding: "0 16px", borderTop: i ? "var(--qum-hair) solid var(--qu-border)" : 0, marginLeft: i ? 0 : 0 } },
							h(ui.Icons.File, { width: 20, height: 20, style: { color: "var(--qu-muted)", flex: "none" } }),
							h("span", { style: { fontSize: 16 } }, x)
						)
					),
					list.length ? null : h("div", { style: { padding: 40, textAlign: "center", color: "var(--qu-muted)", fontSize: 14 } }, "没有找到"),
					h(Label, null, h("span", { style: { paddingLeft: 12 } }, "常驻「取消」· 不可用")),
					h("div", { style: { padding: "0 16px", display: "flex", flexDirection: "column", gap: 10 } }, h(m.SearchBar, { defaultValue: "合同", showCancel: true }), h(m.SearchBar, { disabled: true, placeholder: "离线时不能搜索", showCancel: false }))
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 6 勾选、单选、选择列表 ---------- */

	qiaoMobileDemo({
		id: "form-choices",
		group: G,
		title: "勾选 · 单选 · 选择列表",
		desc: "圆形 22 勾选，整行可点；CheckList 整行选择，右侧对勾（用在底部面板里）。",
		render({ m, Page }) {
			function Demo() {
				const [all, setAll] = useState(["mac"]);
				const devs = ["mac", "win", "cloud"];
				const [agree, setAgree] = useState(false);
				const [who, setWho] = useState("xq");
				return h(
					Page,
					{ title: "选择", padded: true },
					h(Label, null, "勾选"),
					h(m.Checkbox, { checked: agree, onChange: setAgree, label: "我已阅读并同意《用户协议》" }),
					h(m.Checkbox, {
						checked: all.length === devs.length,
						indeterminate: all.length > 0 && all.length < devs.length,
						onChange: (v) => setAll(v ? devs : []),
						label: "全部电脑"
					}),
					h(
						"div",
						{ style: { paddingLeft: 34 } },
						h(m.CheckboxGroup, {
							value: all,
							onChange: setAll,
							direction: "horizontal",
							options: [
								{ value: "mac", label: "MacBook" },
								{ value: "win", label: "办公室 PC" },
								{ value: "cloud", label: "云电脑" }
							]
						})
					),
					h(m.Checkbox, { disabled: true, defaultChecked: true, label: "同步到手机（需要登录）" }),
					h(Label, null, "单选"),
					h(m.RadioGroup, {
						defaultValue: "auto",
						options: [
							{ value: "auto", label: "自动", desc: "简单的事用快模型，难的换强模型" },
							{ value: "fast", label: "快" },
							{ value: "strong", label: "强", desc: "消耗更多额度" },
							{ value: "local", label: "本机模型", disabled: true }
						]
					}),
					h(Label, null, "选择列表 · 单选"),
					h(
						Group,
						{ style: { margin: "0 -4px" } },
						h(m.CheckList, {
							value: who,
							onChange: setWho,
							options: [
								{ value: "xq", label: "小巧", desc: "主助手" },
								{ value: "ws", label: "文书" },
								{ value: "zh", label: "账房", desc: "管报销和发票" }
							]
						})
					),
					h(Label, null, "选择列表 · 多选"),
					h(
						Group,
						{ style: { margin: "0 -4px 8px" } },
						h(m.CheckList, { multiple: true, defaultValue: ["files", "mem"], options: [{ value: "files", label: "文件" }, { value: "mem", label: "记忆" }, { value: "tasks", label: "任务记录" }, { value: "keys", label: "密码卡", disabled: true }] })
					)
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 7 滚轮面板 ---------- */

	qiaoMobileDemo({
		id: "form-pickers",
		group: G,
		title: "滚轮 · 日期 · 时间",
		desc: "底部面板里的滚轮，取消 / 完成；滚到新值轻震。日期列显示今天 / 明天。",
		render({ m, Page }) {
			const pad = (n) => String(n).padStart(2, "0");
			const fmtDT = (d) => {
				const t0 = new Date();
				t0.setHours(0, 0, 0, 0);
				const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - t0) / 864e5);
				const day = diff === 0 ? "今天" : diff === 1 ? "明天" : d.getMonth() + 1 + "月" + d.getDate() + "日";
				return day + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
			};
			const AREA = [
				{ value: "gd", label: "广东", children: [{ value: "sz", label: "深圳", children: [{ value: "ns", label: "南山区" }, { value: "ft", label: "福田区" }, { value: "la", label: "龙岗区" }] }, { value: "gz", label: "广州", children: [{ value: "th", label: "天河区" }, { value: "yx", label: "越秀区" }] }] },
				{ value: "zj", label: "浙江", children: [{ value: "hz", label: "杭州", children: [{ value: "xh", label: "西湖区" }, { value: "bj", label: "滨江区" }] }, { value: "nb", label: "宁波", children: [{ value: "yz", label: "鄞州区" }] }] },
				{ value: "bj", label: "北京", children: [{ value: "bjs", label: "北京", children: [{ value: "hd", label: "海淀区" }, { value: "cy", label: "朝阳区" }] }] }
			];
			const PCS = [
				{ value: "mac", label: "MacBook Pro" },
				{ value: "win", label: "办公室 PC" },
				{ value: "cloud", label: "云电脑" },
				{ value: "mini", label: "Mac mini" }
			];
			function Demo() {
				const tomorrow9 = new Date();
				tomorrow9.setDate(tomorrow9.getDate() + 1);
				tomorrow9.setHours(9, 30, 0, 0);
				const [open, setOpen] = useState("remind");
				const [remind, setRemind] = useState(tomorrow9);
				const [pc, setPc] = useState(["mac"]);
				const [area, setArea] = useState(["gd", "sz", "ns"]);
				const [birth, setBirth] = useState(new Date(1995, 5, 18));
				const [daily, setDaily] = useState("08:30");
				const label = (tree, vals) => {
					const out = [];
					let lv = tree;
					vals.forEach((v) => {
						const f = lv && lv.find((o) => o.value === v);
						if (f) {
							out.push(f.label);
							lv = f.children;
						}
					});
					return out.join(" ");
				};
				const close = () => setOpen("");
				return h(
					Page,
					{ title: "提醒" },
					h(
						"div",
						{ style: { padding: "0 16px" } },
						h(
							Group,
							null,
							h(Line, { first: true, title: "提醒时间", value: fmtDT(remind), onClick: () => setOpen("remind") }),
							h(Line, { title: "在哪台电脑上做", value: PCS.find((p) => p.value === pc[0]).label, onClick: () => setOpen("pc") }),
							h(Line, { title: "每天几点汇报", value: daily, onClick: () => setOpen("daily") })
						),
						h(Label, null, "个人资料"),
						h(
							Group,
							null,
							h(Line, { first: true, title: "地区", value: label(AREA, area), onClick: () => setOpen("area") }),
							h(Line, { title: "生日", value: birth.getFullYear() + "-" + pad(birth.getMonth() + 1) + "-" + pad(birth.getDate()), onClick: () => setOpen("birth") })
						),
						h(Label, null, "直接放在页面里"),
						h(Group, { style: { padding: "8px 0" } }, h(m.TimePicker, { value: daily, onChange: setDaily, minuteStep: 5, rows: 3 }))
					),
					h(m.PickerSheet, { open: open === "remind", onClose: close, title: "提醒时间", value: remind, onConfirm: setRemind }, (v, set) => h(m.DatePicker, { mode: "datetime", value: v, onChange: set, minuteStep: 5 })),
					h(m.PickerSheet, { open: open === "pc", onClose: close, title: "选择电脑", value: pc, onConfirm: setPc, columns: [PCS] }),
					h(m.PickerSheet, { open: open === "area", onClose: close, title: "地区", value: area, onConfirm: setArea, options: AREA }),
					h(m.PickerSheet, { open: open === "birth", onClose: close, title: "生日", value: birth, onConfirm: setBirth }, (v, set) => h(m.DatePicker, { value: v, onChange: set, min: new Date(1940, 0, 1), max: new Date() })),
					h(m.PickerSheet, { open: open === "daily", onClose: close, title: "每天几点汇报", value: daily, onConfirm: setDaily }, (v, set) => h(m.TimePicker, { value: v, onChange: set, minuteStep: 5 }))
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 8 日历 ---------- */

	qiaoMobileDemo({
		id: "form-calendar",
		group: G,
		title: "日历 · 单选 / 范围",
		desc: "中文周一开头、英文周日开头；今天带圆点；左右滑或点箭头换月；超出范围的日期不可选。",
		render({ m, Page }) {
			function Demo() {
				const now = new Date();
				const [day, setDay] = useState(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2));
				const [range, setRange] = useState([new Date(now.getFullYear(), now.getMonth(), now.getDate() + 6), new Date(now.getFullYear(), now.getMonth(), now.getDate() + 11)]);
				const f = (d) => (d ? d.getMonth() + 1 + "月" + d.getDate() + "日" : "…");
				return h(
					Page,
					{ title: "日历" },
					h(m.Calendar, { value: day, onChange: setDay, min: now }),
					h("div", { style: { padding: "2px 20px 10px", fontSize: 13, color: "var(--qu-muted)" } }, "截止：" + f(day)),
					h("div", { style: { height: 8, background: "var(--qu-surface-2)" } }),
					h("div", { style: { padding: "12px 20px 4px", fontSize: 13, color: "var(--qu-muted)" } }, "请假：" + f(range && range[0]) + " – " + f(range && range[1])),
					h(m.Calendar, { mode: "range", value: range, onChange: setRange })
				);
			}
			return h(Demo);
		}
	});

	/* ---------- 9 上传 ---------- */

	qiaoMobileDemo({
		id: "form-uploader",
		group: G,
		title: "上传宫格",
		desc: "上传中带进度、失败点按重试、右上角删除、满了不再显示添加格。上传本身由页面做。",
		render({ m, Page }) {
			function Demo() {
				const [items, setItems] = useState([
					{ id: 1, url: shot("#c9d3e6", "#6f86b3"), status: "done", name: "截图 1.png" },
					{ id: 2, url: shot("#e6d6c9", "#a9805f", 1), status: "uploading", progress: 35, name: "报价单.png" },
					{ id: 3, url: shot("#d4e3d6", "#5f8f6a"), status: "error", name: "白板.jpg" },
					{ id: 4, status: "uploading", name: "会议录音.m4a" },
					{ id: 5, status: "done", name: "合同 v3.pdf" }
				]);
				const [avatar, setAvatar] = useState([]);
				const [seen, setSeen] = useState("");
				const nextId = useRef(10);
				useEffect(() => {
					const id = setInterval(() => {
						setItems((list) => list.map((it) => (it.status === "uploading" && it.progress != null ? (it.progress >= 100 ? Object.assign({}, it, { status: "done" }) : Object.assign({}, it, { progress: Math.min(100, it.progress + 7) })) : it)));
					}, 400);
					return () => clearInterval(id);
				}, []);
				const add = (files) =>
					setItems((list) =>
						list.concat(
							files.map((f) => ({ id: nextId.current++, file: f, name: f.name, status: "uploading", progress: 0 }))
						)
					);
				return h(
					Page,
					{ title: "反馈", padded: true },
					h(Label, null, "截图和附件（" + items.length + "/9）"),
					h(m.Uploader, {
						items,
						maxCount: 9,
						accept: "image/*,.pdf,.m4a",
						onAdd: add,
						onRemove: (it) => setItems((l) => l.filter((x) => x.id !== it.id)),
						onRetry: (it) => setItems((l) => l.map((x) => (x.id === it.id ? Object.assign({}, x, { status: "uploading", progress: 0 }) : x))),
						onPreview: (it, i) => setSeen("查看第 " + (i + 1) + " 个：" + (it.name || ""))
					}),
					seen ? h("div", { style: { fontSize: 13, color: "var(--qu-muted)", margin: "10px 4px 0" } }, seen) : null,
					h(Label, null, "头像（最多 1 张，可拍照）"),
					h(m.Uploader, {
						items: avatar,
						maxCount: 1,
						capture: "user",
						multiple: false,
						onAdd: (fs) => setAvatar(fs.map((f) => ({ id: f.name, file: f, status: "done" }))),
						onRemove: () => setAvatar([])
					}),
					h(Label, null, "满了 · 不可删除"),
					h(m.Uploader, {
						items: [
							{ id: "a", url: shot("#dcd3e8", "#7c68a3"), status: "done" },
							{ id: "b", url: shot("#e8e2c9", "#a39558", 1), status: "done" },
							{ id: "c", url: shot("#c9e2e6", "#4f8f99"), status: "done" }
						],
						maxCount: 3,
						disabled: true
					})
				);
			}
			return h(Demo);
		}
	});

	/* ---------- G4 / G8：再点已选项、色块格 / 图像格 / 自定义格子（qiao-ui-mobile-gaps） ---------- */
	qiaoMobileDemo({
		id: "form-selector-custom",
		group: "表单",
		title: "Selector 色块 / 图像格 + onReselect",
		desc: "主题色圆色块（选中外圈 + 勾、名字在下）；预设头像图像格；再点已选中的模板会报 onReselect（重新填入）。",
		render({ m, ui, h, React, phoneId }) {
			const NAMES = { cocoa: "巧克力", blue: "湛蓝", ink: "墨黑", sandal: "檀", iris: "靛蓝", plum: "绛紫", pink: "玫红", amber: "琥珀", cyan: "青蓝", green: "翠绿" };
			const dark = document.documentElement.getAttribute("data-qu-mode") === "dark";
			const faces = ["#e8b4a0", "#a8c8e8", "#c8e0b0", "#e8d890", "#d0b8e8", "#f0c0d0", "#b8e0e0", "#e0c8a8"];
			function Demo() {
				const [pal, setPal] = React.useState("cocoa");
				const [face, setFace] = React.useState(0);
				const [tpl, setTpl] = React.useState("writer");
				const [n, setN] = React.useState(0);
				return h(
					m.CellGroup.Page,
					{ style: { paddingTop: 48 } },
					h(m.CellGroup, { title: "主题色" }, h("div", { style: { padding: "14px 8px 12px" } }, h(m.Selector, { variant: "swatch", value: pal, onChange: setPal, options: ui.PALETTES.map((p) => ({ value: p.value, label: NAMES[p.value], color: dark ? p.dark : p.light })) }))),
					h(
						m.CellGroup,
						{ title: "头像" },
						h("div", { style: { padding: 16 } }, h(m.Selector, { variant: "image", columns: 4, value: face, onChange: setFace, options: faces.map((c, i) => ({ value: i, label: "预设 " + (i + 1), image: h(m.Avatar, { size: 52, color: c, name: "巧" }) })) }))
					),
					h(
						m.CellGroup,
						{ title: "模板 · 重新填入 " + n + " 次" },
						h("div", { style: { padding: 16 } }, h(m.Selector, { value: tpl, onChange: setTpl, onReselect: () => (setN(n + 1), m.toast("重新填入模板", { scope: phoneId })), options: [{ value: "writer", label: "写作", desc: "周报、文案" }, { value: "data", label: "数据", desc: "表格、图表" }, { value: "blank", label: "空白" }] }))
					),
					h(m.FeedbackHost, { scope: phoneId })
				);
			}
			return h(Demo);
		}
	});
})();
