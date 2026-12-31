# 常见界面的写法

下面的代码都假设开头有：

```js
const react = require("react");
const ui = require("dsh-qiao-ui");
const h = react.createElement;
const { useState, Fragment } = react;
const I = ui.Icons;
// t 来自 ctx.locale.bind(NS)，插件自己的文字都经过它
```

slot 名字、`ctx.slots.register` 的参数、清单和打包，看 dsh-doc 的 `references/ui-plugin.md`。这里只管界面。

## client.js 骨架

```js
window.__ModuleLoader__.load({
	id: "my-plugin",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		const react = require("react");
		const ui = require("dsh-qiao-ui");
		const h = react.createElement;

		const NS = "myPlugin";
		const DICTS = {
			zh: { title: "我的插件", save: "保存", saved: "已保存" },
			en: { title: "My plugin", save: "Save", saved: "Saved" }
		};

		function makePage(t) {
			return function Page() {
				return h(
					"div",
					{ style: { display: "flex", flexDirection: "column", gap: "var(--qu-s-5)", padding: "var(--qu-s-6)" } },
					h(ui.PageHeader, { title: t("title"), actions: h(ui.Button, { variant: "primary", onClick: () => ui.toast(t("saved"), { tone: "ok" }) }, t("save")) }),
					/* …页面内容… */
					h(ui.ToastHost)
				);
			};
		}

		exports.inject = ["locale", "slots"];
		exports.apply = function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "my-plugin: dictionaries");
			const t = ctx.locale.bind(NS);
			// 按 dsh-doc 选好 slot 后注册 makePage(t)
		};
		return module.exports;
	}
});
```

`package.json`：

```json
"dsh": { "client": { "platform": "web", "inject": ["dsh-qiao-ui"] } }
```

## 设置页

```js
h(ui.SettingsGroup, { title: t("general") },
	h(ui.SettingsRow, { icon: h(I.Bell), title: t("notify"), control: h(ui.Switch, { checked: on, onChange: setOn, "aria-label": t("notify") }) }),
	h(ui.SettingsRow, { icon: h(I.Globe), title: t("region"), control: h(ui.Select, { size: "sm", value: region, onChange: setRegion, options: regions }) }),
	h(ui.SettingsRow, { icon: h(I.Lock), title: t("password"), control: t("set"), onClick: openPassword })
),
h(ui.SettingsGroup, { title: t("danger") },
	h(ui.SettingsRow, { title: t("reset"), desc: t("resetDesc"), control: h(ui.Button, { size: "sm", variant: "danger-soft", onClick: () => setConfirm(true) }, t("reset")) })
),
h(ui.ConfirmDialog, { open: confirm, danger: true, title: t("resetTitle"), confirmText: t("reset"), onCancel: () => setConfirm(false), onConfirm: async () => { await reset(); setConfirm(false); ui.toast(t("done")); } }, t("resetConsequence"))
```

## 扩展页上的能力卡

```js
h(ui.Card, {
	icon: h(MyIcon),
	title: t("title"),
	desc: t("summary"),
	extra: h(ui.Switch, { size: "sm", checked: on, onChange: toggle, "aria-label": t("title") }),
	footer: h(ui.Button, { size: "sm", onClick: () => setOpen(true) }, t("settings"))
})
```

点开的详情放 `Dialog` 或右侧 `Drawer`，不要在卡片里堆说明文字。

## 列表 + 详情面板

```js
h(ui.List, { role: "listbox" },
	items.map((it) => h(ui.ContextMenu, { key: it.id, items: [{ label: t("rename"), icon: h(I.Edit), onSelect: () => rename(it) }, "-", { label: t("delete"), icon: h(I.Trash), danger: true, onSelect: () => askDelete(it) }] },
		h(ui.ListItem, { icon: h(I.File), title: it.name, meta: it.time, selected: sel === it.id, onClick: () => setSel(it.id),
			actions: h(ui.IconButton, { size: "sm", label: t("delete"), icon: h(I.Trash), onClick: () => askDelete(it) }) })
	))
),
items.length === 0 ? h(ui.Empty, { title: t("empty"), action: h(ui.Button, { size: "sm", icon: h(I.Plus) }, t("create")) }) : null,
h(ui.Drawer, { open: !!sel, title: current?.name, onClose: () => setSel(null) },
	h(ui.Descriptions, { items: [{ label: t("size"), value: current?.size }, { label: t("id"), value: current?.id, copy: true }] })
)
```

## 表单弹窗

```js
h(ui.Dialog, {
	open, title: t("invite"), onClose: close,
	footer: h(Fragment, null, h(ui.Button, { onClick: close }, t("cancel")), h(ui.Button, { variant: "primary", loading: busy, onClick: submit }, t("send")))
},
	h("div", { style: { display: "flex", flexDirection: "column", gap: "var(--qu-s-4)" } },
		h(ui.Field, { label: t("emails"), error }, h(ui.TagInput, { value: emails, onChange: setEmails, validate: (v) => /@/.test(v) })),
		h(ui.Field, { label: t("role") }, h(ui.Segmented, { block: true, value: role, onChange: setRole, options: roles }))
	)
)
```

`Dialog` 的取消 / 关闭文字自带中英文；插件里自己的按钮文字照常走 `t`。

## 上传

```js
h(ui.Dropzone, { onFiles: upload }),
files.map((f) => h(ui.FileCard, { key: f.id, name: f.name, size: f.size, progress: f.progress, status: f.error ? "error" : undefined, onRetry: () => retry(f), onRemove: () => remove(f) }))
```

## 结果反馈

- 成功、复制、撤销：`ui.toast(t("saved"), { tone: "ok" })`；可撤销的删除：`ui.toast(t("deleted"), { action: { label: t("undo"), onClick: undo } })`。
- 失败且用户要处理：`Notice tone="danger"` 带「重试」按钮，放在出错的地方。
- 整页的状态（离线、已移除）：页面顶部一条 `Banner`。

## 不要这样写

```js
// ✗ 自己写按钮样式
h("button", { style: { height: 30, background: "#4d6bfe", color: "#fff", borderRadius: 6 } }, "保存")
// ✗ 猜宿主的哈希类名
document.querySelector("[class*='_button_']")
// ✗ 写死颜色 / 判断深浅色
{ color: isDark ? "#ddd" : "#333" }
// ✗ 列表下面加解释
h("p", { className: "hint" }, "提示：你可以随时在设置里改回来")
```

```js
// ✓
h(ui.Button, { variant: "primary" }, t("save"))
{ color: "var(--qu-muted)" }
```
