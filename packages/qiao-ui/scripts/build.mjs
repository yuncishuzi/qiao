// 把 src/ 包成 dsh 插件格式的 dist/client.js：注入 tokens.css + components.css，
// 导出 createQiaoUI(react, react-dom) 的结果。无依赖，Mac 上 `node scripts/build.mjs`。
// 另出 dist/mobile.js（移动端组件，见下面 buildMobile）。
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// 先从 Icons 生成 src/icons.css（普通网页用的同一套图标，<i class="qu-i" data-icon="…">）
await import("./icons-css.mjs");
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const css = (await readFile(join(root, "src/tokens.css"), "utf8")) + "\n" + (await readFile(join(root, "src/components.css"), "utf8")) + "\n" + (await readFile(join(root, "src/icons.css"), "utf8"));
const lib = await readFile(join(root, "src/qiao-ui.js"), "utf8");

const out = `window.__ModuleLoader__.load({
	id: ${JSON.stringify(pkg.name)},
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		const react = require("react");
		const reactDom = require("react-dom");
		const scope = {};
		(function (globalThis, module) {
${lib}
		})(scope, undefined);
		const CSS = ${JSON.stringify(css)};
		if (typeof document !== "undefined" && !document.querySelector('style[data-plugin-css="${pkg.name}/ui"]')) {
			const tag = document.createElement("style");
			tag.dataset.plugin = ${JSON.stringify(pkg.name)};
			tag.dataset.pluginCss = "${pkg.name}/ui";
			tag.textContent = CSS;
			// 插到第一个用组件库的 Qiao 插件样式前面：插件里覆盖 .qu-* 的规则和组件库同权重时，靠后的插件样式赢。
			// 刚启动时组件库先加载，前面本来就没有插件样式，等于追加；dsh 热重载本插件时会摘掉旧 <style> 再跑这里，
			// 原来一律追加到 <head> 末尾，排到插件后面，插件的同权重覆盖就失效（12-03 输入框下上下文细条变成整宽压住统计项）。
			const users = document.head.querySelector('style[data-plugin^="dsh-qiao-"]:not([data-plugin=${JSON.stringify(pkg.name)}])');
			document.head.insertBefore(tag, users);
		}
		const ui = scope.createQiaoUI(react, reactDom);
		// 不导出 default：dsh 的插件加载器会优先取 default，那样就找不到 apply
		Object.assign(exports, ui, { CSS, skin: scope.createSkin(CSS) });
		// 作为 dsh 插件挂载时：注册组件库自带文案，并跟随宿主语言（用它的插件不用再接）
		exports.inject = ["locale"];
		exports.apply = function apply(ctx) {
			ctx.effect(() => ctx.locale.register(ui.LOCALE_NS, ui.DICTS), "dsh-qiao-ui: dictionaries");
			ui.setTranslator(ctx.locale.bind(ui.LOCALE_NS));
			const stopTheme = followHostTheme();
			return () => {
				ui.setTranslator(null);
				stopTheme();
			};
		};
		/**
		 * 跟随宿主的明暗：dsh 深色时在 <body> 上挂 data-ds-dark-theme（明暗设置、跟随系统都由 dsh 算好）。
		 * 主题色没设过就用默认巧克力；外观设置里选的主题色用 setPalette 写到 <html>。
		 */
		function followHostTheme() {
			if (typeof document === "undefined" || typeof MutationObserver !== "function") return () => {};
			const root = document.documentElement;
			if (!root.hasAttribute("data-qu-palette")) root.setAttribute("data-qu-palette", ui.DEFAULT_PALETTE);
			const sync = () => {
				const mode = document.body && document.body.hasAttribute("data-ds-dark-theme") ? "dark" : "light";
				if (root.getAttribute("data-qu-mode") !== mode) root.setAttribute("data-qu-mode", mode);
			};
			sync();
			const mo = new MutationObserver(sync);
			if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
			return () => mo.disconnect();
		}
		/** 换主题色（外观设置用）：只写 <html> 的 data-qu-palette，明暗仍跟随宿主。 */
		exports.setPalette = function setPalette(palette) {
			if (typeof document === "undefined") return;
			const ok = ui.PALETTES.some((p) => p.value === palette);
			document.documentElement.setAttribute("data-qu-palette", ok ? palette : ui.DEFAULT_PALETTE);
		};
		return module.exports;
	}
});
`;
await mkdir(join(root, "dist"), { recursive: true });
await writeFile(join(root, "dist/client.js"), out);
console.log("dist/client.js", (out.length / 1024).toFixed(1) + " KB");

/** 移动端组件的源码文件，按加载顺序（同 preview/mobile/index.html）。 */
export const MOBILE_JS = ["core.js", "nav.js", "list.js", "display.js", "form.js", "feedback.js", "chat.js", "cards.js"];
export const MOBILE_CSS = ["base.css", "nav.css", "list.css", "display.css", "form.css", "feedback.css", "chat.css", "cards.css"];
export const MOBILE_ID = pkg.name + "-mobile";

/**
 * dist/mobile.js：移动端组件（src/mobile/），同样是模块加载器格式（window.__ModuleLoader__.load），id 是 dsh-qiao-ui-mobile，
 * require 「react」「react-dom」和桌面组件库「dsh-qiao-ui」（同一个实例：文案、主题、Presence 共用）。
 * 导出 createQiaoMobile(react, react-dom, ui) 的结果（MobileRoot、Stack、Page…），外加 CSS、version、createQiaoMobile。
 * 移动端样式（只用 --qu-* 令牌，令牌由 dsh-qiao-ui 注入）插一次 <style data-plugin-css="dsh-qiao-ui-mobile/ui">，
 * 放在桌面组件库样式后面、其它 Qiao 插件样式前面。手机 App（qiao 仓库 mobile/web）按插件脚本加载它。
 */
async function buildMobile() {
	const dir = join(root, "src/mobile");
	const css = (await Promise.all(MOBILE_CSS.map((f) => readFile(join(dir, f), "utf8")))).join("\n");
	const parts = await Promise.all(MOBILE_JS.map((f) => readFile(join(dir, f), "utf8")));
	// 各文件里的 globalThis 指向 scope（不碰真的全局）；nav.js、form.js 直接调 qiaoMobileModule，按参数给
	const [core, ...mods] = parts;
	const body = core + "\n" + mods.map((src) => "(function (qiaoMobileModule) {\n" + src + "\n})(globalThis.qiaoMobileModule);").join("\n");
	const id = JSON.stringify(MOBILE_ID);
	const mark = MOBILE_ID + "/ui";
	return `window.__ModuleLoader__.load({
	id: ${id},
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		const react = require("react");
		const reactDom = require("react-dom");
		const ui = require(${JSON.stringify(pkg.name)});
		const scope = {};
		(function (globalThis) {
${body}
		})(scope);
		const CSS = ${JSON.stringify(css)};
		if (typeof document !== "undefined" && !document.querySelector('style[data-plugin-css="${mark}"]')) {
			const tag = document.createElement("style");
			tag.dataset.plugin = ${id};
			tag.dataset.pluginCss = "${mark}";
			tag.textContent = CSS;
			// 同桌面组件库：插到第一个别的 Qiao 插件样式前面（插件覆盖 .qum-* 的同权重规则才赢）
			const users = document.head.querySelector('style[data-plugin^="dsh-qiao-"]:not([data-plugin=${JSON.stringify(pkg.name)}]):not([data-plugin=${id}])');
			document.head.insertBefore(tag, users);
		}
		const m = scope.createQiaoMobile(react, reactDom, ui);
		// 不导出 default（同 client.js）
		Object.assign(exports, m, { CSS, version: ${JSON.stringify(pkg.version)}, createQiaoMobile: scope.createQiaoMobile });
		return module.exports;
	}
});
`;
}
const mobile = await buildMobile();
await writeFile(join(root, "dist/mobile.js"), mobile);
console.log("dist/mobile.js", (mobile.length / 1024).toFixed(1) + " KB");
