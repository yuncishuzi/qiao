window.__ModuleLoader__.load({
	id: "dsh-qiao-theme",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		/*
		 * 主题桥：dsh 自己的界面（对话区、侧栏、设置弹窗、菜单、提示……）跟随 qiao-ui 的主题色。
		 *
		 * 走 dsh 正式的主题接口 ctx.theme.overrideTokens(source, { "--dsw-…": { light, dark } })：dsh 按自己的明暗
		 * 挑 light 或 dark，写到 <body> 的行内样式上，盖过 design-platform.css 在 body 上定义的同名令牌。
		 * 不写 !important，也不改 dsh 的样式表；卸载插件（dispose）就回到 dsh 原样。
		 *
		 * 值不写死在这里：下面的 MAP 只写「哪个 --dsw-* 用哪个 qiao-ui 令牌（或基于令牌的 color-mix）」。
		 * 运行时在页面里放两个隐藏探针（data-qu-palette=当前主题色，data-qu-mode=light / dark），
		 * 由 qiao-ui 的 tokens.css 给它们算出全套 --qu-*，读回实际值组成 { light, dark }。
		 * 组件库以后改配色，这里不用跟着改。
		 *
		 * <html> 的 data-qu-palette 变了（dsh-qiao-ui 的 setPalette）就重算：先撤掉旧的一层再放新的。
		 * 明暗切换由 dsh 自己在 { light, dark } 里挑，这里不管。
		 */
		const ui = require("dsh-qiao-ui");

		/** overrideTokens 的层名：一个来源一层，同名再调用会顶替。 */
		const SOURCE = "dsh-qiao-theme";

		/**
		 * --dsw-* → qiao-ui 的表达式。三种写法：
		 *   "expr"                  两种明暗都用这个表达式（在各自的探针上求值，得到两个值）
		 *   { light, dark }         明暗各用各的表达式
		 *   { swap: "expr" }        反色表面上的字（提示条深底上的按钮字）：浅色取深色探针的值，深色取浅色探针的值
		 * 表达式也可以是函数 (q) => "expr"，q(name) 读同一个探针上某个 --qu-* 的值。
		 *
		 * 不在表里的 --dsw-* 保持 dsh 原样，理由见每一节的注释。dsh 里写成 var(另一个令牌) 的（button-primary-fill、
		 * turn-trigger-*、menu-icon 深色、illustration-inset……）不用列：它们在 body 上取值，自然跟着被换的那个走。
		 */
		const MAP = {
			// ── 背景层：主区 bg-base 用纸面 --qu-bg，卡片 layer-1 用 --qu-surface；深色下 dsh 一层比一层亮，对到 surface-2 / fill。
			"--dsw-alias-bg-base": "var(--qu-bg)",
			"--dsw-alias-bg-layer-1": "var(--qu-surface)",
			"--dsw-alias-bg-layer-2": { light: "var(--qu-surface)", dark: "var(--qu-surface-2)" },
			"--dsw-alias-bg-layer-3": { light: "var(--qu-surface)", dark: "var(--qu-fill)" },
			"--dsw-alias-bg-overlay": "var(--qu-fill)",
			"--dsw-alias-bg-module-platform": { light: "var(--qu-surface-2)", dark: "var(--qu-fill)" },
			"--dsw-alias-bg-multi-select": { light: "var(--qu-surface-2)", dark: "var(--qu-fill)" },
			"--dsw-alias-bg-document-preview": { light: "var(--qu-surface-2)", dark: "var(--qu-bg)" },
			"--dsw-alias-bg-document-selection": "color-mix(in srgb, var(--qu-primary) 30%, transparent)",
			"--dsw-alias-label-document-preview": "var(--qu-muted)",
			// 不换：bg-mask-*（遮罩，透明度有固定含义）、bg-skeleton（黑 / 白的极淡透明，任何纸面上都成立）。

			// ── 边框：dsh 是黑 / 白的透明叠色，换成 qiao-ui 的暖灰线；l1 保留透明，叠在毛玻璃上也不会变成实线块。
			"--dsw-alias-border-l1": "color-mix(in srgb, var(--qu-border) 60%, transparent)",
			"--dsw-alias-border-l2": "var(--qu-border)",
			"--dsw-alias-border-l2-darkmode-thin": { light: "var(--qu-border)", dark: "color-mix(in srgb, var(--qu-border) 60%, transparent)" },
			"--dsw-alias-border-l3": "color-mix(in srgb, var(--qu-border) 50%, var(--qu-border-strong))",
			"--dsw-alias-border-l4": "var(--qu-border-strong)",
			"--dsw-alias-border-selected": "var(--qu-control-border)",
			// 不换：border-inverted / inverted2（反色表面上的边，dsh 浅色下本来就是透明）。

			// ── 主色：dsh 有两个「主色」：brand-primary（近黑，主按钮、开关、勾选）和 state-business-primary（蓝，
			// 选中、页签下划线、焦点框、发送按钮……），都换成 qiao-ui 的 --qu-primary；压在主色上的字用 --qu-on-primary。
			"--dsw-alias-brand-primary": "var(--qu-primary)",
			"--dsw-alias-brand-text": "var(--qu-primary)",
			"--dsw-alias-brand-primary-invert": "var(--qu-on-primary)",
			"--dsw-alias-brand-primary-new-colorprimary-new-color": "var(--qu-primary)",
			"--dsw-alias-state-business-primary": "var(--qu-primary)",
			"--dsw-alias-state-business-tertiary": { light: "color-mix(in srgb, var(--qu-primary) 7%, var(--qu-surface))", dark: "color-mix(in srgb, var(--qu-primary) 12%, var(--qu-surface))" },

			// ── 按钮
			"--dsw-alias-button-primary-hover": "var(--qu-primary-deep)",
			"--dsw-alias-button-primary-dimmed": "var(--qu-fill)",
			"--dsw-alias-button-info-fill": "var(--qu-primary)",
			"--dsw-alias-button-info-hover": "var(--qu-primary-deep)",
			"--dsw-alias-button-contrast-fill": "color-mix(in srgb, var(--qu-fg) 72%, var(--qu-bg))",
			"--dsw-alias-button-elevated-fill": { light: "var(--qu-surface)", dark: "var(--qu-fill)" },
			"--dsw-alias-button-floating-fill": { light: "var(--qu-surface)", dark: "var(--qu-surface-2)" },
			"--dsw-alias-button-floating-hover": { light: "var(--qu-surface-2)", dark: "var(--qu-fill)" },
			"--dsw-alias-button-ghost-active-border": "var(--qu-control-border)",
			"--dsw-alias-button-ghost-active-fill": "var(--qu-fill)",
			"--dsw-alias-button-ghost-active-hover": "color-mix(in srgb, var(--qu-fill) 94%, var(--qu-fg))",
			// 不换：button-tool-bar-*（压在图片、视频上的深色半透明工具条，和纸面无关）。

			// ── 文字。正文 fg、次要 muted、三级 subtle 都按 qiao-ui 的 ≥ 4.5:1；caption、dimmed（占位、禁用）保持比三级淡。
			"--dsw-alias-label-primary": "var(--qu-fg)",
			"--dsw-alias-label-secondary": "var(--qu-muted)",
			"--dsw-alias-label-tertiary": "var(--qu-subtle)",
			"--dsw-alias-label-caption": "color-mix(in srgb, var(--qu-subtle) 80%, var(--qu-bg))",
			"--dsw-alias-label-dimmed": "color-mix(in srgb, var(--qu-fg) 30%, var(--qu-bg))",
			"--dsw-alias-label-primary-dimmed": "color-mix(in srgb, var(--qu-fg) 88%, var(--qu-bg))",
			"--dsw-alias-label-primary-bluish": "color-mix(in srgb, var(--qu-primary) 40%, var(--qu-fg))",
			"--dsw-alias-label-primary-foreground": "var(--qu-on-primary)",
			"--dsw-alias-label-on-color": "var(--qu-on-primary)",
			"--dsw-alias-label-primary-inverted": "var(--qu-bg)",
			"--dsw-alias-label-shimmer": { light: "color-mix(in srgb, var(--qu-fg) 30%, transparent)", dark: "color-mix(in srgb, var(--qu-fg) 45%, transparent)" },
			"--dsw-alias-label-deep-diving": "color-mix(in srgb, var(--qu-primary) 70%, var(--qu-fg))",
			"--dsw-alias-label-deep-diving-shimmer": "color-mix(in srgb, var(--qu-primary) 30%, var(--qu-bg))",
			"--dsw-alias-menu-icon": "color-mix(in srgb, var(--qu-fg) 85%, var(--qu-bg))",
			// 链接：有色主题用主色；墨黑的主色就是字色（qiao-ui 靠下划线区分），dsh 的链接不画下划线，改用 info 蓝。
			"--dsw-alias-link": (q) => (q("--qu-link-underline") === "underline" ? "var(--qu-info-text)" : "var(--qu-primary)"),

			// ── 悬停、按下、选中
			"--dsw-alias-interactive-bg-hover": "var(--qu-hover)",
			"--dsw-alias-interactive-bg-active": "var(--qu-press)",
			"--dsw-alias-interactive-bg-hover-accent": { light: "color-mix(in srgb, var(--qu-primary) 14%, transparent)", dark: "color-mix(in srgb, var(--qu-primary) 24%, transparent)" },
			"--dsw-alias-interactive-bg-hover-danger": { light: "color-mix(in srgb, var(--qu-danger) 6%, transparent)", dark: "color-mix(in srgb, var(--qu-danger) 15%, transparent)" },
			"--dsw-alias-interactive-bg-hover-solid": { light: "var(--qu-surface-2)", dark: "var(--qu-fill)" },

			// ── 状态：成功 / 警告 / 危险用 qiao-ui 的状态色（当字用的取 *-text，够 4.5:1）。
			"--dsw-alias-state-error-primary": "var(--qu-danger-text)",
			"--dsw-alias-state-error-secondary": "var(--qu-danger)",
			"--dsw-alias-state-success-primary": "var(--qu-ok-text)",
			"--dsw-alias-state-success-secondary": "var(--qu-ok)",
			"--dsw-alias-state-success-tertiary": "var(--qu-ok-soft)",
			"--dsw-alias-state-warn-primary": "var(--qu-ind-warn)",
			"--dsw-alias-state-warn-label": "var(--qu-warn)",
			"--dsw-alias-state-warn-secondary": "var(--qu-warn-dot)",
			"--dsw-alias-state-warn-tertiary": { light: "color-mix(in srgb, var(--qu-warn-dot) 16%, var(--qu-surface))", dark: "color-mix(in srgb, var(--qu-warn-dot) 14%, var(--qu-surface))" },
			"--dsw-alias-state-idle-primary": "var(--qu-border-strong)",
			// 不换：state-done-primary（紫色表示「已完成」，和 hovercard、图表里的同一个含义）。

			// ── 卡片
			"--dsw-alias-card-fill": "var(--qu-surface-2)",
			"--dsw-alias-card-fill-hover": "var(--qu-fill)",
			"--dsw-alias-card-tile-fill": { light: "color-mix(in srgb, var(--qu-surface) 50%, transparent)", dark: "color-mix(in srgb, var(--qu-fg) 5%, transparent)" },

			// ── Markdown（代码块底色跟纸面；代码的语法高亮 shiki 不动）
			"--dsw-alias-markdown-code-block": { light: "var(--qu-surface-2)", dark: "var(--qu-surface)" },
			"--dsw-alias-markdown-code-block-banner": "var(--qu-surface-2)",
			"--dsw-alias-markdown-code-segment-selected": { light: "var(--qu-surface)", dark: "var(--qu-fill)" },
			"--dsw-alias-markdown-code-segment-unselected": { light: "var(--qu-fill)", dark: "var(--qu-surface)" },
			"--dsw-alias-markdown-inline-code": "var(--qu-fill)",
			"--dsw-alias-markdown-citation": "var(--qu-fill)",
			"--dsw-alias-markdown-placeholder": "var(--qu-surface-2)",
			"--dsw-alias-markdown-tag": { light: "var(--qu-fill)", dark: "var(--qu-surface-2)" },

			// ── 菜单：半透明 + 模糊（MenuSurface），只换色调，透明度照 dsh（浅 70%、深 64%）。
			// Mac 上 dsh 把 --dsw-specific-menu 改成 94% 的近实色，见 PLATFORM.darwin。
			"--dsw-menu-surface-fill": { light: "color-mix(in srgb, var(--qu-surface) 70%, transparent)", dark: "color-mix(in srgb, var(--qu-fill) 64%, transparent)" },
			"--dsw-alias-menu-group-header-fill": { light: "color-mix(in srgb, var(--qu-surface-2) 94%, transparent)", dark: "color-mix(in srgb, var(--qu-fill) 94%, transparent)" },

			// ── 提示：tooltip、toast 按 qiao-ui 的做法反色（浅色下深底，深色下浅底）；toast 上的按钮字取另一种明暗的 primary-deep（比主色离底色更远，深浅两种下都 ≥ 4.5:1）。
			"--dsw-alias-tooltip-bg": "var(--qu-fg)",
			"--dsw-alias-tooltip-label": "var(--qu-bg)",
			"--dsw-alias-tooltip-key-bg": "color-mix(in srgb, var(--qu-fg) 82%, var(--qu-bg))",
			"--dsw-alias-toast-bg": "var(--qu-fg)",
			"--dsw-alias-toast-label": "var(--qu-bg)",
			"--dsw-alias-toast-action": { swap: "var(--qu-primary-deep)" },
			// 不换：hovercard-*（dsh 两种明暗都是深色卡，上面的状态色按深底调过）。

			// ── 开关：开着的轨道是 brand-primary（上面已换），开着的圆点是 label-primary-foreground；关着的圆点：
			"--dsw-alias-switch-thumb": { light: "var(--qu-surface)", dark: "var(--qu-muted)" },

			// ── 滚动条
			"--dsw-alias-scrollbar-bg-l1": "var(--qu-border-strong)",
			"--dsw-alias-scrollbar-bg-l2": "var(--qu-border-strong)",
			"--dsw-alias-scrollbar-hover-l1": "color-mix(in srgb, var(--qu-border-strong) 80%, var(--qu-fg))",
			"--dsw-alias-scrollbar-hover-l2": "color-mix(in srgb, var(--qu-border-strong) 80%, var(--qu-fg))",

			// ── dsh 的专用表面
			"--dsw-specific-bubble": "color-mix(in srgb, var(--qu-primary) 8%, var(--qu-surface-2))",
			"--dsw-specific-bubble-highlight": "color-mix(in srgb, var(--qu-primary) 18%, var(--qu-surface-2))",
			"--dsw-specific-input-major": { light: "var(--qu-surface)", dark: "var(--qu-surface-2)" },
			"--dsw-specific-login-input": { light: "var(--qu-surface-2)", dark: "var(--qu-surface)" },
			"--dsw-specific-selector": { light: "var(--qu-surface-2)", dark: "var(--qu-fill)" },
			"--dsw-specific-tip": { light: "var(--qu-surface-2)", dark: "var(--qu-fill)" },
			// 侧栏底色。Mac 上 dsh 自己按 90% 透明铺（毛玻璃），Windows 上 dsh-qiao-brand 在侧栏列上另给值，都不受这里影响。
			"--dsw-specific-sidebar-fill": { light: "var(--qu-surface-2)", dark: "var(--qu-surface)" },
			"--dsw-specific-sidebar-nav-item-active": "color-mix(in srgb, var(--qu-primary) 12%, transparent)",
			"--dsw-specific-sidebar-nav-item-active-accent": "color-mix(in srgb, var(--qu-primary) 16%, transparent)",

			// ── 形状：圆角、描边、阴影也跟 qiao-ui（用户 12-02：dsh 的圆角、描边、阴影和 qiao-ui 不统一，很出戏）。
			// dsh 圆角 4/8/12/16/20/28 比 qiao-ui 2/4/6/8/12/16 圆一档，按用途对：xs 小标签、sm 按钮 / 列表行 / 菜单项、
			// md 菜单 / 浮层 / 输入框、lg 卡片 / 面板、xl 气泡、panel 输入框卡片。dsh 里约 76% 的圆角、86% 的阴影走这些令牌，
			// 写死 px 的（日程、cordis、快捷键页为主）不受影响。
			"--dsw-radius-xs": "var(--qu-r-sm)",
			"--dsw-radius-sm": "var(--qu-r-md)",
			"--dsw-radius-md": "var(--qu-r-lg)",
			"--dsw-radius-lg": "var(--qu-r-xl)",
			"--dsw-radius-xl": "var(--qu-r-xl)",
			"--dsw-radius-panel": "var(--qu-r-2xl)",
			// 描边：dsh 是 0.5px 的透明黑环，换成 qiao-ui 的线色。投影（elevation-soft / panel / prominent）不在这里：
			// dsh 在 `body, body *` 上逐个元素重新声明它们，写在 body 上的覆盖传不到子元素，见下面的 ELEVATION_CSS。
			// 不用列 --dsw-elevation-stroke：dsh 在同一条规则里写成 0.5px var(--dsw-elevation-stroke-color)，描边色已换。
			"--dsw-elevation-stroke-color": "var(--qu-border)",

			// ── 焦点框和分隔点：dsh 引用了，却没在 body 上给值，不写时用 dsh 的回退值。
			// 焦点框：dsh 写 var(--dsw-focus-ring-color, state-business-primary)，回退值已经是 --qu-primary；这里写明，
			// 和 qiao-ui 控件的焦点框（2px --qu-primary）同一个颜色。指针操作时 dsh 在获焦元素自己身上把它设成 transparent，比 body 上的值优先，不受影响。
			"--dsw-focus-ring-color": "var(--qu-primary)",
			// 统计胶囊里「·」分隔点（StatsPills），dsh 哪里都没定义（REFERENCED_ONLY），所以跟着文字色；按分隔符的用途给三级字色。
			"--dsw-alias-separator-primary": "var(--qu-subtle)"
			// 不换：sidebar-glass-*（毛玻璃上的白色半透明高光，叠在任何色调上都成立）、sidebar-wash-*（Mac 上
			// dsh-qiao-brand 已清空）、sidebar-right-flash（浅色下就是 brand-primary-new-color，已跟着换）。
			// 不换（有固定含义）：chart-*、json-tree-*、code-diff-*、file-diff-*、illustration-*、trajectory-accent、
			// file-upload-track、guide-hero、hovercard-*、state-done-primary，以及 --dsw-static-* 原色。
		};

		/**
		 * 只在某个平台（<html data-platform>）上换的令牌。
		 * darwin：dsh 在 Mac 上把菜单底改成 94% 的近实色（没有 MenuSurface 底衬的浮层在原生毛玻璃上模糊不可靠），这里保持透明度只换色调。
		 * 侧栏毛玻璃的罩子（--dsw-specific-sidebar-tint，浅 75%、深 70%）只在这里写：dsh-qiao-brand 的 FLOAT_PANEL_CSS
		 * 只读这个令牌铺到整个 frame 上，自己不再写颜色和透明度。要调罩子的厚薄改这里。侧栏仍是半透明的，不会变成不透明的纸面。
		 */
		const PLATFORM = {
			darwin: {
				"--dsw-specific-menu": { light: "color-mix(in srgb, var(--qu-surface-2) 94%, transparent)", dark: "color-mix(in srgb, var(--qu-fill) 94%, transparent)" },
				"--dsw-specific-sidebar-tint": { light: "color-mix(in srgb, var(--qu-surface-2) 75%, transparent)", dark: "color-mix(in srgb, var(--qu-bg) 70%, transparent)" }
			}
		};

		/** 某个平台要换的全部令牌。 */
		function mapFor(platform) {
			return Object.assign({}, MAP, PLATFORM[platform] || {});
		}

		/** 探针上的临时变量名。 */
		const probeVar = (i) => `--qiao-theme-probe-${i}`;

		/**
		 * 用两个隐藏探针把 map 求成 overrideTokens 要的 { name: { light, dark } }。
		 * 探针挂在 <body> 下（要在文档里，getComputedStyle 才会算 --qu-*），读完马上拿掉。
		 * 求不出值的（qiao-ui 的样式还没进页面、令牌改名）跳过，那一项保持 dsh 原样；一项都没有时返回 null。
		 */
		function resolveTokens(doc, palette, map) {
			const host = doc.createElement("div");
			host.setAttribute("aria-hidden", "true");
			host.style.cssText = "display:none";
			const probe = {};
			for (const mode of ["light", "dark"]) {
				const el = doc.createElement("div");
				el.setAttribute("data-qu-palette", palette);
				el.setAttribute("data-qu-mode", mode);
				host.appendChild(el);
				probe[mode] = el;
			}
			(doc.body || doc.documentElement).appendChild(host);
			try {
				const style = { light: doc.defaultView.getComputedStyle(probe.light), dark: doc.defaultView.getComputedStyle(probe.dark) };
				const q = (mode) => (name) => style[mode].getPropertyValue(name).trim();
				const names = Object.keys(map);
				const exprs = names.map((name) => {
					const spec = map[name];
					const pick = (mode) => {
						const e = typeof spec === "string" || typeof spec === "function" ? spec : spec.swap !== undefined ? spec.swap : spec[mode];
						return typeof e === "function" ? e(q(mode)) : e;
					};
					return { light: pick("light"), dark: pick("dark"), swap: typeof spec === "object" && spec.swap !== undefined };
				});
				exprs.forEach((e, i) => {
					probe.light.style.setProperty(probeVar(i), e.light);
					probe.dark.style.setProperty(probeVar(i), e.dark);
				});
				const out = {};
				names.forEach((name, i) => {
					const light = q("light")(probeVar(i));
					const dark = q("dark")(probeVar(i));
					if (light === "" || dark === "" || /var\(/.test(light) || /var\(/.test(dark)) return;
					out[name] = exprs[i].swap ? { light: dark, dark: light } : { light, dark };
				});
				return Object.keys(out).length > 0 ? out : null;
			} finally {
				host.remove();
			}
		}

		/** Required services: dsh 的主题服务（dsh-client-ui-theme 提供）。 */
		const inject = ["theme"];

		/**
		 * 按 <html> 的 data-qu-palette（没写时用 qiao-ui 的默认）和 data-platform 算一层令牌交给 dsh；
		 * 两者变了就撤掉旧层、重算、重放。卸载时撤掉。
		 * @param ctx - client cordis context.
		 */
		/**
		 * 投影换成 qiao-ui 的卡片 / 浮层阴影（明暗由 --qu-* 自己切），保留 dsh 的 0.5px 描边环。
		 * dsh-client-ui-theme 在 `body, body *` 上声明这三个令牌（每个元素按自己的描边色重算），overrideTokens 写在 body 上
		 * 到不了子元素（12-02 形状令牌那次投影其实没生效，chat 第一步验证时发现）；这里用同样的选择器、高一级（:root）重新声明。
		 */
		const ELEVATION_CSS = ":root body,:root body *{" +
			"--dsw-elevation-soft:var(--dsw-elevation-stroke),var(--qu-shadow-card);" +
			"--dsw-elevation-panel:var(--dsw-elevation-stroke),var(--qu-shadow-card);" +
			"--dsw-elevation-prominent:var(--dsw-elevation-stroke),var(--qu-shadow-pop)}";

		function apply(ctx) {
			if (typeof document === "undefined" || typeof MutationObserver !== "function") return;
			ctx.effect(() => {
				const tag = document.createElement("style");
				tag.setAttribute("data-plugin", "dsh-qiao-theme");
				tag.setAttribute("data-plugin-css", "dsh-qiao-theme/elevation");
				tag.textContent = ELEVATION_CSS;
				(document.head || document.body).appendChild(tag);
				return () => tag.remove();
			}, "qiao-theme: elevation shadows");
			ctx.effect(() => {
				const root = document.documentElement;
				let dispose = null;
				let key = null;
				const sync = () => {
					const palette = root.getAttribute("data-qu-palette") || ui.DEFAULT_PALETTE;
					const platform = root.getAttribute("data-platform") || "";
					const next = palette + "|" + platform;
					if (next === key) return;
					const tokens = resolveTokens(document, palette, mapFor(platform));
					if (tokens === null) return;
					key = next;
					if (dispose !== null) dispose();
					dispose = ctx.theme.overrideTokens(SOURCE, tokens);
				};
				sync();
				const mo = new MutationObserver(sync);
				mo.observe(root, { attributes: true, attributeFilter: ["data-qu-palette", "data-platform"] });
				return () => {
					mo.disconnect();
					if (dispose !== null) dispose();
					dispose = null;
				};
			}, "qiao-theme: --dsw-* tokens follow the qiao-ui palette");
		}
		exports.apply = apply;
		exports.inject = inject;
		/** MAP 里 dsh 只引用、没在 dsh-client-ui-theme 里定义的令牌（dsh-compat 对它们只查「dsh 还在引用」）。 */
		const REFERENCED_ONLY = ["--dsw-alias-separator-primary"];
		exports.__test = { MAP, PLATFORM, SOURCE, REFERENCED_ONLY, mapFor, resolveTokens };
		return module.exports;
	}
});
