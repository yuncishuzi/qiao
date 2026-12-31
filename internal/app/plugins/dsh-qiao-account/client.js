window.__ModuleLoader__.load({
	id: "dsh-qiao-account",
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const react = require("react");
		const { jsx, jsxs } = require("react/jsx-runtime");
		const ui = require("dsh-qiao-ui");
		const NS = "qiaoAccount";
		const DICTS = {
			zh: { settings: "设置", restartToUpdate: "重启完成更新（{version}）", quickInput: "快捷输入", "quickKey.right": "右 {key}" },
			en: { settings: "Settings", restartToUpdate: "Restart to update ({version})", quickInput: "Quick input", "quickKey.right": "Right {key}" }
		};
		const UPDATE_POLL_MS = 10 * 60 * 1000;
		/** 发消息给 Qiao 外壳（Windows、macOS 两条通道）；不在外壳里时为 false。 */
		function postShell(message) {
			try {
				if (typeof window.chrome?.webview?.postMessage === "function") {
					window.chrome.webview.postMessage(message);
					return true;
				}
				window.webkit.messageHandlers.external.postMessage(message);
				return true;
			} catch {
				return false;
			}
		}
		/** 外壳下载好的新版的版本号，没有时为 null。 */
		function useUpdate() {
			const [version, setVersion] = react.useState(null);
			react.useEffect(() => {
				let cancelled = false;
				const load = async () => {
					try {
						const response = await fetch("/qiao-account/v1/update", { headers: { accept: "application/json" }, credentials: "same-origin" });
						const body = response.ok ? await response.json() : null;
						if (!cancelled) setVersion(typeof body?.version === "string" && body.version !== "" ? body.version : null);
					} catch {}
				};
				load();
				const timer = setInterval(load, UPDATE_POLL_MS);
				window.addEventListener("focus", load);
				return () => {
					cancelled = true;
					clearInterval(timer);
					window.removeEventListener("focus", load);
				};
			}, []);
			return version;
		}
		function QuickInputIcon() {
			return jsx("svg", {
				width: "16",
				height: "16",
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.8,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": "true",
				children: jsx("path", { d: "M14 4.1L12 6M5.1 8l-2.9-.8M6 12l-1.9 2M7.2 2.2L8 5.1m1.037 4.59a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z" })
			});
		}
		/** 外壳 quick-key.json 里的键 → 提示里的写法（键的写法见 dsh-qiao-settings 的 quickKeyCaps）；关了、注册不上是 ""。 */
		function quickKeyLabel(status, t, windows) {
			const key = status?.key;
			if (typeof key !== "string" || key === "" || key === "off" || status.error) return "";
			const mods = windows ? { Ctrl: "Ctrl", Option: "Alt", Shift: "Shift", Cmd: "Win" } : { Ctrl: "⌃", Option: "⌥", Shift: "⇧", Cmd: "⌘" };
			const solo = { RightOption: "Option", RightCommand: "Cmd", RightCtrl: "Ctrl" }[key];
			if (solo) return t("quickKey.right", { key: mods[solo] });
			return key.split("+").map((part) => mods[part] ?? part).join(windows ? "+" : " ");
		}
		/** 网页在 Qiao 外壳里（浏览器、手机远程打开的页面叫不出这台电脑的输入框）。 */
		function inShell() {
			return typeof window.chrome?.webview?.postMessage === "function" || typeof window.webkit?.messageHandlers?.external?.postMessage === "function";
		}
		/** 快捷输入现在的键（dsh-qiao-settings 的 `{ op: "quick-key" }`）；这一版外壳没有快捷输入时是 null。`refresh` 重读（在设置里改了键）。 */
		function useQuickInput() {
			const [status, setStatus] = (0, react.useState)(null);
			const alive = (0, react.useRef)(true);
			const refresh = (0, react.useCallback)(() => {
				if (!inShell()) return;
				fetch("api/qiao-settings", {
					method: "POST",
					credentials: "same-origin",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ op: "quick-key" })
				}).then((response) => response.ok ? response.json() : null).then((result) => {
					if (alive.current && result?.ok) setStatus(result.value?.available === true ? result.value : null);
				}).catch(() => {});
			}, []);
			(0, react.useEffect)(() => {
				alive.current = true;
				refresh();
				window.addEventListener("focus", refresh);
				return () => {
					alive.current = false;
					window.removeEventListener("focus", refresh);
				};
			}, [refresh]);
			return { status, refresh };
		}
		/** 设置按钮右边的快捷输入：点一下和按快捷键一样打开输入框，悬停的提示里写着现在的键。 */
		function QuickInput({ t, status, refresh }) {
			const label = quickKeyLabel(status, t, typeof window.chrome?.webview?.postMessage === "function");
			return jsx("span", {
				// 移上来时重读一次键：刚在设置里改过也对得上。
				onPointerEnter: refresh,
				children: jsx(ui.IconButton, {
					size: "md",
					label: t("quickInput"),
					...label === "" ? {} : { shortcut: label },
					icon: jsx(QuickInputIcon, {}),
					onClick: () => postShell("qiao:quick-open")
				})
			});
		}
		/** 侧栏底部：设置按钮，右边是快捷输入；有下载好的新版时上面多一个「重启完成更新」。 */
		function Launcher({ wide, openSettings, t }) {
			const version = useUpdate();
			const quick = useQuickInput();
			const quickButton = quick.status === null ? null : jsx(QuickInput, { t, ...quick });
			return jsxs("div", {
				style: { display: "flex", flexDirection: "column", gap: 4, minWidth: 0, flex: 1 },
				children: [version !== null && wide && jsx(ui.Button, {
					variant: "outline",
					size: "sm",
					block: true,
					onClick: () => postShell("qiao:apply-update"),
					children: t("restartToUpdate", { version })
				}), !wide && quickButton, wide ? jsxs("div", { style: { display: "flex", alignItems: "center", gap: 4 }, children: [jsx(ui.Button, {
					variant: "ghost",
					size: "md",
					block: true,
					style: { justifyContent: "flex-start", flex: 1, minWidth: 0 },
					icon: jsx(ui.Icons.Settings, {}),
					onClick: () => openSettings(),
					children: t("settings")
				}), quickButton] }) : jsx(ui.IconButton, {
					size: "md",
					label: t("settings"),
					icon: jsx(ui.Icons.Settings, {}),
					onClick: () => openSettings()
				})]
			});
		}
		exports.inject = ["locale", "slots"];
		exports.apply = (ctx) => {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-account: dictionaries");
			ctx.slots.inject("settings.launcher", () => ctx.slots.register({ name: "settings.launcher", locale: NS }, Launcher));
			// qiao-ui 的 toast 主宿主：整页只画一份，别的插件共用。
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({ name: "shell.overlay", id: "qiao-account-toasts", locale: NS }, () => jsx(ui.ToastHost, {})));
		};
		return module.exports;
	}
});
