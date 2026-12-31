/* 移动端预览外壳：把注册的演示画进手机框。 */
(function () {
	"use strict";
	const h = React.createElement;
	const { useState, useEffect, Fragment } = React;
	const ui = window.createQiaoUI(React, ReactDOM);
	let m;
	try {
		m = window.createQiaoMobile(React, ReactDOM, ui);
	} catch (e) {
		document.body.textContent = "createQiaoMobile 失败：" + e.message;
		throw e;
	}
	const q = new URLSearchParams(location.search);
	const root = document.documentElement;
	root.setAttribute("data-qu-palette", q.get("palette") || "cocoa");
	root.setAttribute("data-qu-mode", q.get("mode") || "light");
	if (q.get("motion")) root.setAttribute("data-qu-motion", q.get("motion"));
	ui.setLocale(q.get("lang") || "zh");

	const NAMES = { cocoa: "巧克力", blue: "湛蓝", ink: "墨黑", sandal: "檀", iris: "靛蓝", plum: "绛紫", pink: "玫红", amber: "琥珀", cyan: "青蓝", green: "翠绿" };
	const GROUPS = ["导航", "列表", "展示", "表单", "反馈", "聊天", "卡片", "基础"];
	const only = q.get("only") ? q.get("only").split(",") : null;

	function Page(props) {
		return h(
			"div",
			{ className: "mg-page" },
			props.title ? h("div", { className: "mg-page-title" }, props.title) : null,
			h("div", { className: "mg-page-body", "data-padded": props.padded ? "" : undefined }, props.children)
		);
	}

	class Guard extends React.Component {
		constructor(p) {
			super(p);
			this.state = { err: null };
		}
		static getDerivedStateFromError(err) {
			return { err };
		}
		render() {
			return this.state.err ? h("div", { className: "mg-missing" }, "演示出错：" + this.state.err.message) : this.props.children;
		}
	}

	function Phone(props) {
		const d = props.demo;
		return h(
			"div",
			{ className: "mg-shot", id: d.id },
			h("b", null, d.title),
			h("span", null, d.desc || ""),
			h(
				"div",
				{ className: "mg-phone", "data-phone": d.id },
				h("div", { className: "mg-status" }, h("span", null, "9:41"), h("span", null, "●●●")),
				h(m.MobileRoot, null, h(Guard, null, d.render({ m, ui, h, React, Page, phoneId: d.id }))),
				h("div", { className: "mg-home" })
			)
		);
	}

	function App() {
		const [palette, setPalette] = useState(root.getAttribute("data-qu-palette"));
		const [mode, setMode] = useState(root.getAttribute("data-qu-mode"));
		const [lang, setLang] = useState(q.get("lang") || "zh");
		const [motion, setMotion] = useState(q.get("motion") || "system");
		useEffect(() => root.setAttribute("data-qu-palette", palette), [palette]);
		useEffect(() => root.setAttribute("data-qu-mode", mode), [mode]);
		useEffect(() => ui.setLocale(lang), [lang]);
		useEffect(() => (motion === "system" ? root.removeAttribute("data-qu-motion") : root.setAttribute("data-qu-motion", motion)), [motion]);
		const demos = (window.__QUM_DEMOS__ || []).filter((d) => !only || only.includes(d.id) || only.includes(d.group));
		const byGroup = GROUPS.map((g) => [g, demos.filter((d) => (d.group || "基础") === g)]).filter(([, l]) => l.length);
		return h(
			Fragment,
			null,
			h(
				"div",
				{ className: "mg-top" },
				h("h1", null, "qiao-ui 移动端"),
				h("span", { className: "grow" }),
				h("select", { value: palette, onChange: (e) => setPalette(e.target.value), "aria-label": "主题色" }, ui.PALETTES.map((p) => h("option", { key: p.value, value: p.value }, NAMES[p.value] || p.value))),
				h("button", { "aria-pressed": mode === "dark", onClick: () => setMode(mode === "dark" ? "light" : "dark") }, "深色"),
				h("button", { "aria-pressed": lang === "en", onClick: () => setLang(lang === "en" ? "zh" : "en") }, "EN"),
				h("button", { "aria-pressed": motion === "reduced", onClick: () => setMotion(motion === "reduced" ? "system" : "reduced") }, "减少动效")
			),
			h("div", { className: "mg-nav" }, demos.map((d) => h("a", { key: d.id, href: "#" + d.id }, d.title))),
			byGroup.length
				? byGroup.map(([g, list]) => h("section", { key: g, className: "mg-group" }, h("h2", null, g), h("div", { className: "mg-wall" }, list.map((d) => h(Phone, { key: d.id, demo: d })))))
				: h("div", { className: "mg-missing" }, "还没有演示。")
		);
	}

	ReactDOM.createRoot(document.getElementById("root")).render(h(App));
})();
