window.__ModuleLoader__.load({
	id: "dsh-qiao-brand",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		const ui = require("dsh-qiao-ui");
		let reactDom = null;
		try {
			reactDom = require("react-dom");
		} catch {
			reactDom = null;
		}
		const jsx = react_jsx_runtime.jsx;
		const jsxs = react_jsx_runtime.jsxs;
		// dsh 的图标（「定时任务」入口用 dsh 原来的时钟）
		const primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		//#region 品牌文案
		/**
		 * 品牌替换规则，只作用于界面文案的模板：
		 * - 「DeepSeek Harness」与单独的词「Harness」→ Qiao；
		 * - 单独的大写「DSH」→ Qiao，但 `$DSH_HOME` 这类环境变量与小写的 `dsh` 命令不动；
		 * - 单独出现的「DeepSeek」是模型厂商名，不动。
		 */
		const RULES = [
			[/DeepSeek Harness/g, "Qiao"],
			[/(?<![\w$])Harness(?!\w)/g, "Qiao"],
			[/(?<![\w$])DSH(?!\w)/g, "Qiao"]
		];
		function rebrand(text) {
			if (typeof text !== "string") return text;
			let out = text;
			for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
			return out;
		}
		/**
		 * dsh 把 Agent 模式下的一组文件夹叫「工作区」，Qiao 叫「项目」；Qiao 自己的「工作区」是账号和团队
		 * （个人工作区、团队工作区），所以只换 dsh 各插件的文案，Qiao 插件的命名空间（qiao…、settings.qiao…）不动。
		 */
		function projectWords(ns, lang, text) {
			if (typeof text !== "string" || /^(settings\.)?qiao/.test(ns)) return text;
			if (lang === "zh") return text.replaceAll("工作区", "项目");
			if (lang === "en") return text.replace(/\b(w)orkspace(s?)\b/gi, (_, w, plural) => (w === "W" ? "Project" : "project") + plural);
			return text;
		}
		/** 关于页的数据，由本插件的 node 半边经 `webserver/index-inject` 写进页面。 */
		function aboutData() {
			const about = globalThis.__QIAO_ABOUT__;
			return about !== null && typeof about === "object" ? about : {};
		}
		/**
		 * 新对话空白页 logo 下的标语，替换 dsh 的「探索未至之境 / Into the Unknown」（conversation 的
		 * `hero.headline`）。每次空白页出现时随机换一句，尽量不与上一句相同。
		 * 2026-11-24 从知识库时期的文艺句（厚积薄发、温故知新……）换成口语的：Agent 模式是来交代一件事、让它做完的。
		 */
		const HERO_HEADLINES = [
			{ zh: "今天想搞定点什么？", en: "What are we getting done today?" },
			{ zh: "说一声，就开工", en: "Say the word, I'm on it" },
			{ zh: "你出主意，我来跑腿", en: "Your call, my legwork" },
			{ zh: "把麻烦事丢过来", en: "Toss me the tedious stuff" },
			{ zh: "早点干完，早点下班", en: "Done sooner, off sooner" },
			{ zh: "想到就做", en: "Think it, done" }
		];
		/** 空白页标题旁的「预览版」角标；类名带构建哈希前缀，按后缀匹配。它在页面上即说明空白页还开着。 */
		const HERO_BADGE_SELECTOR = "[class*='_previewBadge']";
		let heroHeadline;
		/**
		 * 空白页的标语。lookup 在每次渲染时都会调用：空白页已在页面上时是重新渲染，沿用当前这句；
		 * 不在时是新出现的空白页，另选一句。
		 */
		function heroHeadlineTemplate(chain) {
			if (heroHeadline === void 0 || document.querySelector(HERO_BADGE_SELECTOR) === null) {
				const choices = HERO_HEADLINES.filter((item) => item !== heroHeadline);
				heroHeadline = choices[Math.floor(Math.random() * choices.length)];
			}
			return chain[0] === "zh" ? heroHeadline.zh : heroHeadline.en;
		}
		/**
		 * 回答进行中的状态文案，替换 ui-chat 的「深度求索中」（chat 命名空间）。`{verb}` 从 RUNNING_VERBS 里挑，
		 * `{duration}` 仍由 ui-chat 代入。
		 */
		const RUNNING_TEXT = {
			"chat.deepDiving": { zh: "{verb}中", en: "{verb}" },
			"chat.deepDivingFor": { zh: "{verb}中，用时 {duration} ···", en: "{verb} for {duration} ···" }
		};
		/**
		 * 每次回答随机换一个，和空白页标语一个路数。2026-11-25 跟着标语从文艺词（琢磨、推敲、斟酌……）换成口语的；
		 * 每个词都要接得上「中」和「中，用时 …」。
		 */
		const RUNNING_VERBS = [
			{ zh: "动脑筋", en: "Thinking cap on" },
			{ zh: "想办法", en: "Figuring it out" },
			{ zh: "捋思路", en: "Connecting the dots" },
			{ zh: "翻资料", en: "Digging in" },
			{ zh: "开工", en: "On it" },
			{ zh: "脑暴", en: "Brainstorming" },
			{ zh: "冲刺", en: "Sprinting" },
			{ zh: "搬砖", en: "Grinding away" }
		];
		let runningVerb;
		/**
		 * 计时每秒刷新一次，lookup 跟着每秒调用：回答进行中那行已在页面上时沿用当前这个词，不在时是新的一次
		 * 回答，另选一个，尽量不与上一次相同。RUNNING_ICON 见下方运行图标一节。
		 */
		function runningTemplate(key, chain) {
			if (runningVerb === void 0 || document.querySelector(RUNNING_ICON) === null) {
				const choices = RUNNING_VERBS.filter((item) => item !== runningVerb);
				runningVerb = choices[Math.floor(Math.random() * choices.length)];
				pickRunVariant();
			}
			const zh = chain[0] === "zh";
			const text = RUNNING_TEXT[key];
			return (zh ? text.zh : text.en).replace("{verb}", zh ? runningVerb.zh : runningVerb.en);
		}
		//#endregion
		//#region 创造模式的「适合高级用户」标签
		/**
		 * 创造模式能让 agent 写插件、改配置，在模式菜单和「设置 → 模式」卡片的名称后面加一个「适合高级用户」
		 * 标签。名称在 dsh 里是普通字符串（对话框底部的模式按钮和页头也用它），改名会让按钮变长，所以不改文案，
		 * 而是给名称元素打上 `data-qiao-tag`，由 CSS 的 `::after` 画标签。只设属性不加节点，不扰动 React 的子树。
		 */
		const PRESET_NS = "settings.agentPreset";
		const TAG_NS = "qiaoBrand";
		const TAG_DICTS = {
			zh: {
				advancedPreset: "适合高级用户",
				widthDragHint: "拖动调整宽度",
				guideReadonlyIntro: "新建任务时选择「聊天模式」，直接提问、讨论想法，或者说明要查什么、看哪些文件。",
				guideReadonlyExplanation: [
					"### 能做什么",
					"Agent 可以读取文件和图片、搜索工作区、上网查资料、查知识库和记忆，然后回答你。它不会创建、修改或删除任何文件，也不运行终端命令、不操作外部服务。",
					"### 什么时候选",
					"想问问题、讨论想法，或让 Agent 帮你看懂资料、代码，又不希望它改动任何东西时选这个。需要修改时，Agent 会说明打算怎么改；换到标准模式新开一个任务再做。"
				].join("\n\n"),
				guideReadonlyUsage: [
					"### 看懂一段代码",
					"> 阅读 src/auth/ 下的代码，说明登录流程怎么走、每一步在哪个文件，以及哪些地方可能出问题。",
					"预期产出：带文件位置的流程说明，不改动任何文件。",
					"### 核对两份资料",
					"> 对比 docs/ 里的两份需求文档，列出不一致的地方，并注明各自的出处。",
					"预期产出：差异清单和对应位置，原文件保持不变。"
				].join("\n\n")
			},
			en: {
				advancedPreset: "For advanced users",
				widthDragHint: "Drag to resize",
				guideReadonlyIntro: "Choose Chat mode for a new task: ask a question, talk through an idea, or say what to look into and which files to read.",
				guideReadonlyExplanation: [
					"### What it can do",
					"The agent reads files and images, searches the workspace, looks things up on the web and in your knowledge bases and memory, then answers. It never creates, changes or deletes files, runs terminal commands or acts on outside services.",
					"### When to choose it",
					"Use it to ask questions, talk through ideas, or get help understanding documents or code, without anything being changed. If a change is needed, the agent says what it would change; start a new task in Standard mode to make it."
				].join("\n\n"),
				guideReadonlyUsage: [
					"### Understand some code",
					"> Read the code under src/auth/ and explain how sign-in works, which file each step is in, and where it could go wrong.",
					"Expected result: a walkthrough with file locations; no files are changed.",
					"### Compare two documents",
					"> Compare the two requirement documents in docs/, list where they disagree and cite where each point comes from.",
					"Expected result: a list of differences with their locations; the originals stay as they are."
				].join("\n\n")
			}
		};
		/** 模式菜单项与设置卡片里的名称；类名带构建哈希前缀，按后缀匹配，再按文字认出创造模式。 */
		const PRESET_NAME_SELECTOR = "[class*='_itemName'],[class*='_cardName']";
		/**
		 * 下面几个盯整页的 MutationObserver 不理只发生在这些地方的变化：会动的巧仔头像（每帧换一次 SVG）、关系图的标签层
		 * （每帧重写）、聊天内容（dsh 的对话轮；Bot 的气泡，.qbt-stream 是 Bot 整个聊天列表，流式输出也在里面）。它们里面没有要打标记的东西，原来每次都触发一遍
		 * 全页扫描，窗口开着 Bot 页就一直占 CPU（2026-12）。
		 */
		const QUIET_MUTATIONS = ".qbt-av-live,.qgr-labels,.qbt-bubble,.qbt-stream,[data-chat-turn]";
		function quietOnly(records) {
			for (const record of records) {
				const target = record.target;
				const el = target?.nodeType === 1 ? target : target?.parentElement ?? null;
				if (el === null || typeof el.closest !== "function" || el.closest(QUIET_MUTATIONS) === null) return false;
			}
			return true;
		}
		function tagAdvancedPresets(locale) {
			const name = locale.bind(PRESET_NS)("presetCordisName");
			const tag = locale.bind(TAG_NS)("advancedPreset");
			for (const el of document.querySelectorAll(PRESET_NAME_SELECTOR)) {
				if (el.textContent.trim() === name) {
					if (el.dataset.qiaoTag !== tag) el.dataset.qiaoTag = tag;
				} else if (el.dataset.qiaoTag !== void 0) delete el.dataset.qiaoTag;
			}
		}
		function watchAdvancedPresets(locale) {
			let frame = 0;
			const schedule = () => {
				if (frame === 0) frame = requestAnimationFrame(() => {
					frame = 0;
					tagAdvancedPresets(locale);
				});
			};
			const observer = new MutationObserver((records) => {
				if (!quietOnly(records)) schedule();
			});
			observer.observe(document.body, { childList: true, subtree: true, characterData: true });
			schedule();
			return () => {
				observer.disconnect();
				if (frame !== 0) cancelAnimationFrame(frame);
			};
		}
		//#endregion
		//#region Agent 右栏的标签栏能拖窗口
		/**
		 * Agent 模式右栏（dsh-client-ui-sidebar-right）的标签栏是窗口顶边的一部分，但 dsh 没给它拖窗口的标记，空白处按住拖不动
		 * （用户 12-11：工作台顶栏不能拖拽；Bot 模式的右栏标题栏是 Qiao 的，能拖）。补上 data-window-drag：外壳（immersive.go）
		 * 按它拖，标签（role=tab）、按钮、_stripTabs / _stripChrome 在它的不拖列表里，只有空白处能拖。只加属性，不动 dsh 的节点。
		 */
		const RIGHTBAR_HEADER = "[class*='_rightbarCol'] [class*='_tabHostHeader']:not([data-window-drag])";
		function markRightbarDrag(root = document) {
			for (const el of root.querySelectorAll(RIGHTBAR_HEADER)) el.setAttribute("data-window-drag", "true");
		}
		function watchRightbarDrag() {
			let frame = 0;
			const schedule = () => {
				if (frame === 0) frame = requestAnimationFrame(() => {
					frame = 0;
					markRightbarDrag();
				});
			};
			const observer = new MutationObserver((records) => {
				if (!quietOnly(records)) schedule();
			});
			observer.observe(document.body, { childList: true, subtree: true });
			schedule();
			return () => {
				observer.disconnect();
				if (frame !== 0) cancelAnimationFrame(frame);
			};
		}
		//#endregion
		//#region 只读模式归到「内置」
		/**
		 * 只读模式（id `readonly`）是 Qiao 自带的预设，但 dsh 只认 standard / ptc / minimal / cordis 为内置，
		 * 「设置 → Agent 预设」把它放进「自定义」。id 已经随 0.1.79 发出（会话记着它），不能改，所以在页面上处理：
		 * dsh 渲染的那张卡藏起来（`data-qiao-moved`），在「内置」列表末尾放一份副本，标签「自定义」换成「内置」；
		 * 副本上的点击转给原卡上对应的按钮，设默认、查看配置都走 dsh 自己的逻辑。原卡一变（设成默认等）就重新复制。
		 * 只加副本和属性，不移动 React 管的节点。
		 */
		const QIAO_BUILT_IN_PRESETS = ["readonly"];
		const DSH_BUILT_IN_PRESETS = ["standard", "ptc", "minimal", "cordis"];
		/**
		 * 只读模式的副本照内置卡片补上「模式说明 / 如何使用」：抄同一列表里任意一张卡的那组按钮（结构和样子都一样），
		 * 标上 data-qiao-guide-buttons，名字换成这张卡的。点它们由 watchPresetGuides 接走，打开 Qiao 的说明弹窗。
		 */
		function addGuideButtons(card, list) {
			if (card.querySelector("[data-qiao-guide-buttons]") !== null) return;
			const foot = card.querySelector(":scope>div");
			const template = list.querySelector(":scope>li:not([data-qiao-clone])>div>div");
			if (foot === null || template === null || foot.querySelector(":scope>div") !== null) return;
			const buttons = template.cloneNode(true);
			buttons.dataset.qiaoGuideButtons = "";
			const name = card.querySelector(PRESET_NAME_SELECTOR)?.textContent.trim() ?? "";
			for (const b of buttons.querySelectorAll("button")) {
				const label = b.textContent.trim();
				b.setAttribute("aria-label", name === "" ? label : `${label}: ${name}`);
			}
			foot.insertBefore(buttons, foot.firstChild);
		}
		function placeQiaoPresets(locale) {
			const t = locale.bind(PRESET_NS);
			const builtIn = document.querySelector(DSH_BUILT_IN_PRESETS.map((id) => `li[data-agent-preset-id='${id}']:not([data-qiao-clone])`).join(","))?.closest("ul") ?? null;
			for (const id of QIAO_BUILT_IN_PRESETS) {
				const original = document.querySelector(`li[data-agent-preset-id='${id}']:not([data-qiao-clone])`);
				let clone = document.querySelector(`li[data-agent-preset-id='${id}'][data-qiao-clone]`);
				if (original === null || builtIn === null || original.closest("ul") === builtIn) {
					clone?.remove();
					if (original?.dataset.qiaoMoved !== void 0) delete original.dataset.qiaoMoved;
					continue;
				}
				if (original.dataset.qiaoMoved === void 0) original.dataset.qiaoMoved = "";
				const signature = original.innerHTML + "|" + original.className;
				if (clone === null || clone.dataset.qiaoSource !== signature) {
					const next = original.cloneNode(true);
					delete next.dataset.qiaoMoved;
					next.dataset.qiaoClone = "";
					next.dataset.qiaoSource = signature;
					const custom = t("customGroup");
					const label = t("builtInGroup");
					for (const el of next.querySelectorAll("span")) {
						if (el.children.length === 0 && el.textContent.trim() === custom) el.textContent = label;
						if (el.getAttribute("aria-label")?.includes(custom)) el.setAttribute("aria-label", el.getAttribute("aria-label").replace(custom, label));
					}
					addGuideButtons(next, builtIn);
					// 副本上的点击转给原卡上对应的按钮（按序号；Qiao 加的「模式说明 / 如何使用」不算，它们由 watchPresetGuides 接走）
					next.addEventListener("click", (event) => {
						const button = event.target instanceof Element ? event.target.closest("button") : null;
						if (button === null || button.closest("[data-qiao-guide-buttons]") !== null) return;
						const live = document.querySelector(`li[data-agent-preset-id='${id}']:not([data-qiao-clone])`);
						const own = (root) => [...root.querySelectorAll("button")].filter((b) => b.closest("[data-qiao-guide-buttons]") === null);
						const index = own(next).indexOf(button);
						if (live) own(live)[index]?.click();
					});
					if (clone === null) builtIn.appendChild(next);
					else clone.replaceWith(next);
					clone = next;
				}
				// 排在批量模式后面、创造模式前面（没有创造模式就放最后）
				const before = builtIn.querySelector(":scope>li[data-agent-preset-id='cordis']:not([data-qiao-clone])");
				if (clone.parentNode !== builtIn || (before === null ? builtIn.lastElementChild !== clone : clone.nextElementSibling !== before)) builtIn.insertBefore(clone, before);
			}
		}
		//#region 预设说明弹窗
		/**
		 * 「设置 → Agent 预设」的「模式说明 / 如何使用」换成 qiao-ui 的弹窗（Dialog + 分段 + Markdown），只读模式也有一份。
		 * dsh 的按钮还在（样子由 dsh-qiao-settings 套），点击在 window 捕获阶段接走、不交给 dsh；文案照用 dsh 的
		 * settings.agentPreset 字典（guide<Id>Intro / Explanation / Usage，品牌替换照常），只读模式用本插件的 guideReadonly*。
		 * 认不出的预设（自定义的）不接，交回 dsh。弹窗挂在 shell.overlay（PresetGuideHost）。
		 */
		const GUIDE_KEYS = { standard: "Standard", ptc: "Ptc", minimal: "Minimal", cordis: "Cordis" };
		const GUIDE_BUTTONS = "li[data-agent-preset-id]>div>div>button";
		const guideState = { value: null, listeners: new Set() };
		function setGuide(value) {
			guideState.value = value;
			for (const listener of guideState.listeners) listener();
		}
		/** 一个预设的说明：{ intro, explanation, usage }；没有就 null。 */
		function guideText(id, locale) {
			if (id === "readonly") {
				const t = locale.bind(TAG_NS);
				return { intro: t("guideReadonlyIntro"), explanation: t("guideReadonlyExplanation"), usage: t("guideReadonlyUsage") };
			}
			const key = GUIDE_KEYS[id];
			if (key === void 0) return null;
			const t = locale.bind(PRESET_NS);
			return { intro: t(`guide${key}Intro`), explanation: t(`guide${key}Explanation`), usage: t(`guide${key}Usage`) };
		}
		/** 点到某张预设卡片的「模式说明 / 如何使用」：{ id, name, page }，别的点击 null。 */
		function guideRequest(target) {
			const button = target instanceof Element ? target.closest(GUIDE_BUTTONS) : null;
			if (button === null) return null;
			const card = button.closest("li[data-agent-preset-id]");
			const index = [...button.parentElement.querySelectorAll(":scope>button")].indexOf(button);
			if (card === null || index < 0 || index > 1) return null;
			return { id: card.dataset.agentPresetId, name: card.querySelector(PRESET_NAME_SELECTOR)?.textContent.trim() ?? "", page: index === 0 ? "explanation" : "usage" };
		}
		function watchPresetGuides(locale) {
			const onClick = (event) => {
				const request = guideRequest(event.target);
				if (request === null) return;
				const text = guideText(request.id, locale);
				if (text === null) return;
				event.preventDefault();
				event.stopPropagation();
				setGuide({ ...request, ...text, trigger: event.target.closest("button") });
			};
			window.addEventListener("click", onClick, true);
			return () => {
				window.removeEventListener("click", onClick, true);
				setGuide(null);
			};
		}
		/** 「如何使用」：每个 `### 标题` 一段——标题 + 「示例任务」标签，下面是示例（引用）和预期产出。 */
		function guideExamples(text) {
			return text.split(/(?=^### )/m).map((part) => {
				const end = part.indexOf("\n");
				return end < 0 ? { title: part.replace(/^### /, "").trim(), body: "" } : { title: part.slice(0, end).replace(/^### /, "").trim(), body: part.slice(end + 1).trim() };
			}).filter((part) => part.title !== "");
		}
		function PresetGuideDialog({ guide, t, onClose }) {
			const [page, setPage] = (0, react.useState)(guide.page);
			return jsx(ui.Dialog, {
				open: true,
				onClose,
				width: 600,
				className: "qiao-guide",
				title: guide.name,
				children: jsxs("div", { className: "qiao-guide-body", children: [
					jsx("p", { className: "qiao-guide-intro", children: guide.intro }),
					jsx(ui.Segmented, {
						block: true,
						role: "tablist",
						"aria-label": t("guideSections"),
						value: page,
						onChange: setPage,
						options: [{ value: "explanation", label: t("modeExplanation") }, { value: "usage", label: t("howToUse") }]
					}),
					jsx("div", { className: "qiao-guide-panel", "data-guide-page": page, role: "tabpanel", tabIndex: 0, children: page === "explanation"
						? jsx(ui.Markdown, { text: guide.explanation })
						: guideExamples(guide.usage).map((example) => jsxs("section", { className: "qiao-guide-example", children: [
							jsxs("div", { className: "qiao-guide-example-head", children: [jsx("h3", { children: example.title }), jsx(ui.Tag, { size: "sm", children: t("guideExampleTask") })] }),
							jsx(ui.Markdown, { text: example.body })
						] }, example.title)) }, page)
				] })
			});
		}
		function PresetGuideHost({ t }) {
			const guide = (0, react.useSyncExternalStore)((listener) => {
				guideState.listeners.add(listener);
				return () => guideState.listeners.delete(listener);
			}, () => guideState.value);
			if (guide === null) return null;
			const close = () => {
				const trigger = guide.trigger;
				setGuide(null);
				if (trigger?.isConnected) trigger.focus();
			};
			return jsx(PresetGuideDialog, { guide, t, onClose: close }, `${guide.id}:${guide.page}`);
		}
		//#endregion
		function watchQiaoPresets(locale) {
			let frame = 0;
			const schedule = () => {
				if (frame === 0) frame = requestAnimationFrame(() => {
					frame = 0;
					placeQiaoPresets(locale);
				});
			};
			const observer = new MutationObserver((records) => {
				if (!quietOnly(records)) schedule();
			});
			observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "disabled", "aria-pressed"] });
			schedule();
			return () => {
				observer.disconnect();
				if (frame !== 0) cancelAnimationFrame(frame);
				for (const el of document.querySelectorAll("li[data-qiao-clone]")) el.remove();
				for (const el of document.querySelectorAll("li[data-qiao-moved]")) delete el.dataset.qiaoMoved;
			};
		}
		//#endregion
		//#region 设置里 dsh 行的说明改短
		/**
		 * 设置页每行只一句、一行内的说明（用户规矩）：dsh 的几条过长或两句的说明按 key 整条替换（命名空间 → key → 中英）。
		 * 别的语言照旧用 dsh 的原文。
		 */
		const SETTINGS_TEXT = {
			conversation: {
				"settings.enter.description": { zh: "智能体运行时按 Enter 的发送方式", en: "What Enter does while the agent runs" }
			},
			"settings.agentPreset": {
				sectionIntro: { zh: "日常任务用标准模式，扩展 Qiao 用创造模式", en: "Standard mode for everyday tasks, Creator mode to extend Qiao" }
			}
		};
		function settingsText(ns, key, chain) {
			const entry = SETTINGS_TEXT[ns]?.[key];
			if (entry === void 0) return void 0;
			if (chain[0] === "zh") return entry.zh;
			if (chain[0] === "en") return entry.en;
			return void 0;
		}
		//#endregion
		//#region PTC 模式改叫「批量模式」
		/**
		 * dsh 的 PTC 模式（id `ptc`）在 Qiao 里叫「批量模式」，说明改成不带术语的大白话。名称、简介和「模式说明」
		 * 弹窗都在 settings.agentPreset 命名空间，按 key 整条替换；标准模式说明里提到 PTC 的那条也一并换掉。
		 * dsh 只在「显示代码工作视图」打开时列出这个模式（requiresCodingTools），这里不改。
		 */
		const BATCH_TEXT = {
			presetPtcName: { zh: "批量模式", en: "Batch mode" },
			presetPtcDescription: {
				zh: "适合文件多、步骤重复的任务：Agent 先写一段小程序，一口气跑完，再把结果汇总给你。",
				en: "For tasks with many files or repeated steps: the agent writes a small program that does it all in one go, then sums up the results."
			},
			guidePtcIntro: {
				zh: "新建任务时选「批量模式」，说清楚要处理哪些文件、怎么处理、结果要什么样。程序由 Agent 来写。",
				en: "Choose Batch mode when starting a new task. Say which files to process, what to do with them, and what the result should look like. The agent writes the program."
			},
			guidePtcExplanation: {
				zh: [
					"### 它怎么工作",
					"标准模式下，Agent 每读一个文件、改一处内容，都要停下来想一想再做下一步。批量模式下，Agent 先写一段小程序，把要做的事一次安排好，程序跑完再把结果交给它。",
					"### 什么时候选",
					"要在很多文件里做同样的修改、检查或整理时，可以试试批量模式。它不一定更快：多数任务用标准模式就好，简单的事批量模式要先写程序，反而更慢。",
					"### 安全吗",
					"程序里的每一步都会记录下来，也和标准模式一样受权限设置约束。"
				].join("\n\n"),
				en: [
					"### How it works",
					"In Standard mode the agent stops to think after every file it reads or change it makes. In Batch mode it first writes a small program that lays out all the steps, runs it, and then looks at the result.",
					"### When to choose it",
					"When the same change, check, or cleanup has to happen across many files, give Batch mode a try. It is not necessarily faster: Standard mode suits most tasks, and for small ones writing the program first makes Batch mode slower.",
					"### Is it safe",
					"Every step the program takes is recorded and follows the same permission settings as Standard mode."
				].join("\n\n")
			},
			guidePtcUsage: {
				zh: [
					"### 汇总一批表格",
					"> 把「报销」文件夹里所有 CSV 按部门汇总金额，列出金额最高的五个部门，完整结果另存为一个 CSV。读不了的文件记下来，别停。",
					"预期结果：一段汇总说明和一份汇总表。",
					"### 批量检查文档",
					"> 检查「制度」文件夹里所有 Markdown 文档，找出没有写生效日期的，列出文件名和标题。不要改动原文件。",
					"预期结果：一份问题清单，每条附上文件名。"
				].join("\n\n"),
				en: [
					"### Total a set of spreadsheets",
					"> Add up the amounts by department across all CSV files in the expenses folder. List the top five departments and save the full totals to a CSV. Note any file that can't be read and keep going.",
					"Expected result: a short summary and a totals table.",
					"### Check a set of documents",
					"> Check every Markdown document in the policies folder and find the ones without an effective date. List their file names and titles. Leave the files unchanged.",
					"Expected result: a list of issues, each with its file name."
				].join("\n\n")
			},
			guideStandardExplanation: {
				zh: [
					"### 工作方式",
					"Agent 直接调用工具来读写文件、检索资料和执行终端命令。包含 Skills、计划、目标、子 Agent、工作流和上下文压缩等能力。",
					"### 什么时候选",
					"日常编程、文件处理和资料整理可以从这里开始。标准模式也能写脚本、批量处理文件；文件很多、步骤重复时，可以试试批量模式。"
				].join("\n\n"),
				en: [
					"### How it works",
					"The agent calls tools directly to read and edit files, search, and run terminal commands. It includes Skills, planning, goals, subagents, workflows, and context compaction.",
					"### When to choose it",
					"Start here for everyday coding, file work, and research. Standard mode can also write scripts and process files in batches; when there are many files or repeated steps, try Batch mode."
				].join("\n\n")
			}
		};
		//#endregion
		//#region 关于 Qiao
		const ABOUT_NS = "settings.qiaoAbout";
		const ABOUT_DICTS = {
			zh: {
				nav: "关于 Qiao",
				tagline: "在你电脑上工作的 AI 助手（社区版）",
				version: "版本 {version}",
				updateTitle: "更新",
				website: "官网",
				websiteOpen: "打开",
				websiteGlobal: "国际站 qiao.bot",
				websiteChina: "国内站 qiao.iyunci.cn",
				websiteDesc: "qiao.bot 打不开时换国内站",
				changelogDesc: "最近几个版本改了什么",
				moreTitle: "更多",
				creditsDesc: "基于开源项目 {project} 构建",
				diagTitle: "诊断信息",
				diagDesc: "版本、系统和最近的运行日志，已去掉密钥",
				diagCopy: "复制",
				diagNoShell: "只能在 Qiao 客户端里复制",
				copyInfo: "复制",
				checkUpdate: "检查更新",
				checking: "正在检查更新…",
				downloading: "发现 {version}，正在下载…",
				downloadingPct: "发现 {version}，正在下载… {percent}%",
				upToDate: "已是最新版本",
				restartToUpdate: "重启以更新到 {version}",
				readyNote: "{version} 已下载好，重启 Qiao 就是新版",
				checkFailed: "检查更新没有成功：连不上更新服务器，请稍后再试",
				devBuild: "开发版不检查更新",
				noShell: "只能在 Qiao 客户端里检查更新",
				copied: "已复制",
				copyFailed: "复制失败",
				infoTitle: "版本信息",
				qiaoVersion: "Qiao",
				dshVersion: "运行时（dsh）",
				system: "系统",
				dataDir: "数据目录",
				creditsTitle: "开源与致谢",
				licenseTitle: "开源协议",
				licenseIntro: "AGPL-3.0 开源，另有商业授权。",
				licenseCan: "免费使用",
				licenseCanList: "个人、学校和公司都可以用|可以修改；只在自己或公司内部用，不用公开|可以转发，带上协议并保留署名",
				licenseCannot: "需要公开源码",
				licenseCannotList: "分发或售卖修改版、用了它代码的产品|给客户私有化部署、集成交付|用修改版对外提供联网服务",
				licenseCommercial: "商业授权",
				licenseContact: "不想公开源码，需要商业授权。扫码加这个微信，备注「商业授权」。",
				licenseFoot: "以上是大意，以协议原文为准：{license}",
				basedOn: "Qiao 基于开源项目 {project} 构建，按其 MIT 许可证使用。感谢下面这些开源项目。",
				shell: "客户端组件",
				licenses: "运行时组件",
				componentCount: "{count} 个",
				changelog: "更新日志",
				currentVersion: "当前版本",
				close: "关闭",
				unknown: "未知",
				archAppleSilicon: "Apple 芯片",
				archIntel: "Intel"
			},
			en: {
				nav: "About Qiao",
				tagline: "An AI assistant that works on your computer (community edition)",
				version: "Version {version}",
				updateTitle: "Updates",
				website: "Website",
				websiteOpen: "Open",
				websiteGlobal: "International site qiao.bot",
				websiteChina: "China site qiao.iyunci.cn",
				websiteDesc: "If qiao.bot won't load, use the China site",
				changelogDesc: "What changed in recent versions",
				moreTitle: "More",
				creditsDesc: "Built on the open-source project {project}",
				diagTitle: "Diagnostics",
				diagDesc: "Version, system and recent logs, secrets removed",
				diagCopy: "Copy",
				diagNoShell: "Can only be copied in the Qiao app",
				copyInfo: "Copy",
				checkUpdate: "Check for updates",
				checking: "Checking for updates…",
				downloading: "Found {version}, downloading…",
				downloadingPct: "Found {version}, downloading… {percent}%",
				upToDate: "Qiao is up to date",
				restartToUpdate: "Restart to update to {version}",
				readyNote: "{version} is downloaded; restart Qiao to use it",
				checkFailed: "Couldn't check for updates: the update server can't be reached. Try again later.",
				devBuild: "Development builds don't check for updates",
				noShell: "Updates can only be checked in the Qiao app",
				copied: "Copied",
				copyFailed: "Couldn't copy",
				infoTitle: "Version info",
				qiaoVersion: "Qiao",
				dshVersion: "Runtime (dsh)",
				system: "System",
				dataDir: "Data folder",
				creditsTitle: "Open source and thanks",
				licenseTitle: "License",
				licenseIntro: "Open source under AGPL-3.0, with a commercial license available.",
				licenseCan: "Free to use",
				licenseCanList: "For individuals, schools and companies|Change it; no need to publish changes used only by you or inside your company|Pass it on with the license and the author named",
				licenseCannot: "Source must be published",
				licenseCannotList: "When you distribute or sell a changed version or a product using its code|When you deploy or deliver it to clients|When you offer a changed version as an online service",
				licenseCommercial: "Commercial license",
				licenseContact: "To keep your source closed you need a commercial license. Scan to add this WeChat account with the note “Commercial license”.",
				licenseFoot: "This is a summary; the license itself prevails: {license}",
				basedOn: "Qiao is built on the open-source project {project}, used under its MIT license. Thanks to the open-source projects below.",
				shell: "Client components",
				licenses: "Runtime components",
				componentCount: "{count}",
				changelog: "Changelog",
				currentVersion: "Current version",
				close: "Close",
				unknown: "Unknown",
				archAppleSilicon: "Apple silicon",
				archIntel: "Intel"
			}
		};
		/** 官网：对外域名 qiao.bot；没备案、没有国内节点，有的网络打不开，「官网」那行的下拉里另有备案域名。 */
		const WEBSITE_URL = "https://qiao.bot";
		const WEBSITE_FALLBACK_URL = "https://qiao.iyunci.cn";
		/** 「诊断信息 → 复制」发给外壳的消息（external.go copyDiagnosticsMessage）。 */
		const COPY_DIAGNOSTICS_MESSAGE = "qiao:copy-diagnostics";
		/** 「新功能介绍」由 dsh-qiao-settings 画（WhatsNewHost 听这个事件打开）。 */
		const HARNESS = { name: "DeepSeek Harness", url: "https://github.com/deepseek-ai/deepseek-harness" };
		/** Qiao 外壳自己带的第三方组件（运行时里的由 node 半边扫出来）。 */
		const SHELL_COMPONENTS = [
			{ name: "Wails", license: "MIT", url: "https://wails.io" },
			{ name: "go-keyring", license: "MIT", url: "https://github.com/zalando/go-keyring" },
			{ name: "golang.org/x/sys", license: "BSD-3-Clause", url: "https://pkg.go.dev/golang.org/x/sys" },
			{ name: "Exo 2", license: "OFL-1.1", url: "https://github.com/googlefonts/Exo-2.0" },
			{ name: "Material Design Icons", license: "Apache-2.0", url: "https://pictogrammers.com/library/mdi/" },
			{ name: "DSH-IM", license: "MIT", url: "https://github.com/xmanrui/dsh-im" },
			{ name: "BrowserSkill", license: "MIT", url: "https://github.com/Tencent/BrowserSkill" }
		];
		/** build/appicon.svg（Go 测试核对两边一致）。 */
		const APP_ICON = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1024\" height=\"1024\" viewBox=\"0.815 1.815 22.37 22.37\">\n  <path fill=\"#000\" d=\"M21 13C21 14.5603 20.9772 16.6595 20.9304 17.681C20.8837 18.7025 20.8146 18.7233 20.7194 19.1288C20.6243 19.5344 20.5069 19.83 20.3595 20.1144C20.2121 20.3987 20.0425 20.6274 19.835 20.835C19.6274 21.0425 19.3987 21.2121 19.1144 21.3595C18.83 21.5069 18.5344 21.6243 18.1288 21.7194C17.7233 21.8146 17.7025 21.8837 16.681 21.9304C15.6595 21.9772 13.5603 22 12 22C10.4397 22 8.3405 21.9772 7.319 21.9304C6.2975 21.8837 6.2767 21.8146 5.8712 21.7194C5.4656 21.6243 5.17 21.5069 4.8856 21.3595C4.6013 21.2121 4.3726 21.0425 4.165 20.835C3.9575 20.6274 3.7879 20.3987 3.6405 20.1144C3.4931 19.83 3.3757 19.5344 3.2806 19.1288C3.1854 18.7233 3.1163 18.7025 3.0696 17.681C3.0228 16.6595 3 14.5603 3 13C3 11.4397 3.0228 9.3405 3.0696 8.319C3.1163 7.2975 3.1854 7.2767 3.2806 6.8712C3.3757 6.4656 3.4931 6.17 3.6405 5.8856C3.7879 5.6013 3.9575 5.3726 4.165 5.165C4.3726 4.9575 4.6013 4.7879 4.8856 4.6405C5.17 4.4931 5.4656 4.3757 5.8712 4.2806C6.2767 4.1854 6.2975 4.1163 7.319 4.0696C8.3405 4.0228 10.4397 4 12 4C13.5603 4 15.6595 4.0228 16.681 4.0696C17.7025 4.1163 17.7233 4.1854 18.1288 4.2806C18.5344 4.3757 18.83 4.4931 19.1144 4.6405C19.3987 4.7879 19.6274 4.9575 19.835 5.165C20.0425 5.3726 20.2121 5.6013 20.3595 5.8856C20.5069 6.17 20.6243 6.4656 20.7194 6.8712C20.8146 7.2767 20.8837 7.2975 20.9304 8.319C20.9772 9.3405 21 11.4397 21 13Z\"/>\n  <path fill=\"#fff\" transform=\"matrix(0.01362 0 0 0.01362 7.369 16.276)\" d=\"M340 -703Q419 -703 474 -685.5Q529 -668 562.5 -627Q596 -586 611.5 -517Q627 -448 627 -345Q627 -243 611.5 -173.5Q596 -104 562.5 -63Q529 -22 474 -4.5Q419 13 340 13Q261 13 206 -4.5Q151 -22 117.5 -63Q84 -104 68.5 -173.5Q53 -243 53 -345Q53 -448 68.5 -517Q84 -586 117.5 -627Q151 -668 206 -685.5Q261 -703 340 -703ZM294 38Q358 64 427.5 80.5Q497 97 578 109L542 222Q457 203 387.5 171.5Q318 140 263 106L294 38ZM340 -601Q281 -601 247 -577.5Q213 -554 199 -498.5Q185 -443 185 -345Q185 -247 199 -191.5Q213 -136 247 -112.5Q281 -89 340 -89Q399 -89 432.5 -112.5Q466 -136 480.5 -191.5Q495 -247 495 -345Q495 -443 480.5 -498.5Q466 -554 432.5 -577.5Q399 -601 340 -601Z\"/>\n</svg>";
		const LOGO_URL = "data:image/svg+xml," + encodeURIComponent(APP_ICON);
		/** 标志里的字母 Q（APP_ICON 第二条 path，字形坐标），和 Q 下面那条尾巴（Q 的第二段子路径）。 */
		const Q_PATH = APP_ICON.match(/transform="[^"]*" d="([^"]*)"/)?.[1] ?? "";
		const TAIL_PATH = "M294 38Q358 64 427.5 80.5Q497 97 578 109L542 222Q457 203 387.5 171.5Q318 140 263 106L294 38Z";
		/**
		 * 圈的遮罩只框住 Q（字形 x 53–627、y -703–222，四周略留白）；尾巴的遮罩同一个中心、边长大一半，配合
		 * ::after 的 inset:-25%，尾巴甩开时不出框。两层叠在一起就是完整的 Q。
		 */
		const qMaskUrl = (viewBox, d) => "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><path d="${d}"/></svg>`);
		const RING_MASK_URL = qMaskUrl("-140 -720.5 960 960", Q_PATH.replace(TAIL_PATH, ""));
		const TAIL_MASK_URL = qMaskUrl("-380 -960.5 1440 1440", TAIL_PATH);
		/**
		 * 回答进行中，对话末尾那行「深度求索中，用时 …」：鲸鱼尾巴是 ui-chat 的 RunningWhaleTail（一个 APNG 遮罩
		 * 加一张静态 SVG），没有插槽可换，只能用 CSS 藏起两个子元素，在图标框里画字母 Q：::before 是圈，::after
		 * 是尾巴。两层都用 currentColor 填色，颜色跟着运行状态的文字走。类名带构建哈希前缀，按后缀匹配；dsh 改了
		 * 结构时退回显示鲸鱼，不会坏。文案见 RUNNING_TEXT。
		 */
		const RUNNING_ICON = "[data-chat-running] [class*='_runningIcon']";
		const qLayer = (url, inset) => `content:"";position:absolute;inset:${inset};background:currentColor;` +
			`-webkit-mask:url("${url}") center/contain no-repeat;mask:url("${url}") center/contain no-repeat`;
		/**
		 * 运行中的 Q 有五种动法（设计稿 knowledge-base design/qiao-running-q）：每次回答开始随机挑一种（和上一次不同），
		 * 这次回答一直用它；每种动一遍就停 RUN_PAUSE 秒再动，不一直循环。挑中的写在 <html data-qiao-run-q>，没写时是摇摆。
		 * 每种：act 是动一遍的秒数，ring / tail 是那一遍的关键帧（[百分比, transform, 缓动?, 不透明度?]，百分比按这一遍算），
		 * origin 是两层的 transform-origin。动画时长 = act + 停顿，关键帧按比例压到前面，后面停在原样。
		 * 位置都按两层的框算：圈 960 见方，尾巴同中心 1440 见方（见 RING_MASK_URL / TAIL_MASK_URL）；
		 * Q 底部中点是字形 (340,222)，尾巴根部是字形 (278.5,72)。
		 */
		const RUN_PAUSE = 2.5;
		const BOTTOM_ORIGIN = { ring: "50% 98.18%", tail: "50% 82.12%" };
		const TAIL_ROOT_ORIGIN = "45.73% 71.70%";
		const ROOT_FROM_BOTTOM = { x: -4.27, y: -10.42 };
		const ROOT_FROM_CENTER = { x: -4.27, y: 21.7 };
		const RUN_EASE = { out: "cubic-bezier(.3,0,.2,1)", io: "cubic-bezier(.45,0,.4,1)", up: "cubic-bezier(.2,.6,.35,1)", down: "cubic-bezier(.6,0,.8,.4)" };
		/** 摇两下：Q 绕底部左右摇，尾巴绕根部慢四分之一拍甩；首尾都是 0，接得上停顿。 */
		const rockOnce = (tail) => Array.from({ length: 33 }, (_, i) => {
			const t = i / 32;
			const e = Math.sin(Math.PI * t);
			const theta = 11 * e * Math.sin(4 * Math.PI * t);
			const phi = -16 * e * Math.cos(4 * Math.PI * t) * Math.min(1, t * 6);
			const r = ROOT_FROM_BOTTOM;
			return [t * 100, `rotate(${theta.toFixed(2)}deg)` + (tail ? ` translate(${r.x}%,${r.y}%) rotate(${phi.toFixed(2)}deg) translate(${-r.x}%,${-r.y}%)` : "")];
		});
		/** 透视距离取图标边长的 4 倍（图标约 16px）。 */
		const flipRing = (ty, ry) => `perspective(64px) translateY(${ty}%) rotateY(${ry}deg)`;
		const flipTail = (ty, ry, rot) => {
			const c = ROOT_FROM_CENTER;
			return `perspective(64px) translateY(${ty}%) rotateY(${ry}deg) translate(${c.x}%,${c.y}%) rotate(${rot}deg) translate(${-c.x}%,${-c.y}%)`;
		};
		const RUN_VARIANTS = [
			{ id: "rock", act: 2.2, linear: true, origin: BOTTOM_ORIGIN, ring: rockOnce(false), tail: rockOnce(true) },
			{ id: "flick", act: 1.3, origin: { ring: "50% 50%", tail: TAIL_ROOT_ORIGIN }, tail: [
				[0, "rotate(0) scale(1)", RUN_EASE.out], [21, "rotate(32deg) scale(1.2)", RUN_EASE.io], [47, "rotate(-16deg) scale(1)", RUN_EASE.io],
				[67, "rotate(8deg)", RUN_EASE.io], [84, "rotate(-3deg)", "ease-out"], [100, "rotate(0) scale(1)"]
			] },
			{ id: "hop", act: 1.15, origin: { ring: "50% 50%", tail: TAIL_ROOT_ORIGIN }, ring: [
				[0, "translateY(0)", RUN_EASE.up], [34, "translateY(-28%)", RUN_EASE.down], [63, "translateY(0)", "ease-out"],
				[75, "translateY(-5%)", "ease-in"], [86, "translateY(0)"], [100, "translateY(0)"]
			], tail: [
				[0, "translateY(0) rotate(0)", RUN_EASE.up], [34, "translateY(-18.67%) rotate(26deg)", RUN_EASE.down], [63, "translateY(0) rotate(-18deg)", "ease-out"],
				[75, "translateY(-3.33%) rotate(8deg)", "ease-in"], [86, "translateY(0) rotate(-3deg)", "ease-out"], [100, "translateY(0) rotate(0)"]
			] },
			{ id: "write", act: 1.3, origin: { ring: "50% 50%", tail: TAIL_ROOT_ORIGIN }, tail: [
				[0, "scale(1)", "cubic-bezier(.5,0,.9,.4)", 1], [27, "scale(0)", null, 0], [40, "scale(0) rotate(-20deg)", "cubic-bezier(.2,.7,.3,1)", 0],
				[43, null, null, 1], [70, "scale(1.18) rotate(6deg)", "ease-in-out"], [87, "scale(.96) rotate(-2deg)", "ease-out"], [100, "scale(1) rotate(0)", null, 1]
			] },
			{ id: "flip", act: 1.15, origin: { ring: "50% 50%", tail: "50% 50%" }, ring: [
				[0, flipRing(0, 0), RUN_EASE.up], [34, flipRing(-28, 180), RUN_EASE.down], [63, flipRing(0, 360), "ease-out"],
				[75, flipRing(-5, 360), "ease-in"], [86, flipRing(0, 360)], [100, flipRing(0, 360)]
			], tail: [
				[0, flipTail(0, 0, 0), RUN_EASE.up], [34, flipTail(-18.67, 180, 26), RUN_EASE.down], [63, flipTail(0, 360, -18), "ease-out"],
				[75, flipTail(-3.33, 360, 8), "ease-in"], [86, flipTail(0, 360, -3), "ease-out"], [100, flipTail(0, 360, 0)]
			] }
		];
		let runVariant;
		/** 新的一次回答：另挑一种动法，写到 <html> 上。 */
		function pickRunVariant() {
			const choices = RUN_VARIANTS.filter((item) => item.id !== runVariant);
			runVariant = choices[Math.floor(Math.random() * choices.length)].id;
			document.documentElement.dataset.qiaoRunQ = runVariant;
		}
		function runKeyframes(name, list, scale) {
			const body = list.map(([at, transform, timing, opacity]) => {
				const parts = [];
				if (transform) parts.push(`transform:${transform}`);
				if (opacity !== void 0) parts.push(`opacity:${opacity}`);
				if (timing) parts.push(`animation-timing-function:${timing}`);
				return `${(at * scale).toFixed(2)}%{${parts.join(";")}}`;
			}).join("");
			return `@keyframes ${name}{${body}100%{transform:${list[list.length - 1][1] ?? "none"}}}`;
		}
		const RUN_VARIANT_CSS = RUN_VARIANTS.map((variant, index) => {
			const total = variant.act + RUN_PAUSE;
			// 摇摆是默认：<html> 还没写 data-qiao-run-q 时也用它。
			const scope = index === 0 ? `html:not([data-qiao-run-q]) ${RUNNING_ICON},html[data-qiao-run-q="${variant.id}"] ${RUNNING_ICON}` : `html[data-qiao-run-q="${variant.id}"] ${RUNNING_ICON}`;
			return ["ring", "tail"].map((layer) => {
				const pseudo = layer === "ring" ? "::before" : "::after";
				const selector = scope.split(",").map((part) => part + pseudo).join(",");
				const name = `qiao-run-${variant.id}-${layer}`;
				const animation = variant[layer] ? `;animation:${name} ${total}s ${variant.linear ? "linear" : "ease"} infinite` : "";
				return `${selector}{transform-origin:${variant.origin[layer]}${animation}}` + (variant[layer] ? runKeyframes(name, variant[layer], variant.act / total * 100 / 100) : "");
			}).join("");
		}).join("");
		// dsh 给图标框设了 contain:strict + overflow:hidden（14px 见方），跳起来、尾巴甩开都会被框裁掉：
		// 去掉 paint 包含和裁剪，保留 size/layout，占位和行高不变。
		const RUNNING_CSS = `${RUNNING_ICON}{overflow:visible;contain:size layout style}` +
			`${RUNNING_ICON}>*{display:none!important}` +
			`${RUNNING_ICON}::before{${qLayer(RING_MASK_URL, "0")}}` +
			`${RUNNING_ICON}::after{${qLayer(TAIL_MASK_URL, "-25%")}}` +
			RUN_VARIANT_CSS +
			`@media (prefers-reduced-motion:reduce){${RUNNING_ICON}::before,${RUNNING_ICON}::after{animation:none!important}}`;
		/** 关于页：标志 + 版本的页头，下面是和设置页其他页一样的小节标题 + 设置行卡片；更新日志、开源致谢是弹窗。 */
		// 「设置 → 关于 Qiao」：行、卡片、按钮、标签、对话框都是 qiao-ui 的；这里只排版，数值用 --qu-* 令牌。
		const ABOUT_CSS = ".qiao-about{max-width:760px;color:var(--qu-fg);display:flex;flex-direction:column;gap:var(--qu-s-6)}" +
			".qiao-about-id{display:flex;align-items:center;gap:var(--qu-s-4)}" +
			// 图标本身就是黑底圆角方块，外面不再套一层框。
			".qiao-about-logo{width:52px;height:52px;flex:none;display:block}" +
			".qiao-about-logo img{width:52px;height:52px;display:block}" +
			".qiao-about-name{display:flex;align-items:center;gap:var(--qu-s-2);flex-wrap:wrap;font-size:var(--qu-fs-xl);font-weight:var(--qu-fw-semibold);line-height:28px}" +
			// 「Qiao」用 Exo 2 字标（宿主 brand.go 画成路径的那份，跟着主题色）；宿主没注入时退回文字。
			".qiao-about-wordmark{display:inline-flex;align-items:center}" +
			".qiao-about-version{font-weight:400;font-variant-numeric:tabular-nums}" +
			".qiao-about-tagline{margin-top:2px;color:var(--qu-muted);font-size:var(--qu-fs-md);line-height:20px}" +
			// 一节：小节标题（带「复制」时自己画 SectionTitle）+ 设置行卡片，间距同 SettingsGroup 的 8。
			".qiao-about-sec{display:flex;flex-direction:column;gap:8px}" +
			".qiao-about-note{color:inherit}" +
			".qiao-about-value{max-width:min(440px,60cqw);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--qu-muted);font-family:var(--qu-font-mono);font-size:var(--qu-fs-xs);user-select:text}" +
			".qiao-about-info{container-type:inline-size}" +
			".qiao-about-btn{white-space:nowrap}" +
			// 开源与致谢弹窗
			".qiao-credits p{margin:0 0 var(--qu-s-3);color:var(--qu-muted);font-size:var(--qu-fs-md);line-height:21px}" +
			".qiao-credits a{color:inherit;text-decoration:underline}" +
			".qiao-credits h4{display:flex;align-items:baseline;gap:6px;margin:var(--qu-s-4) 0 var(--qu-s-1);font-size:var(--qu-fs-md);font-weight:var(--qu-fw-semibold)}" +
			".qiao-credits h4 span{color:var(--qu-subtle);font-size:var(--qu-fs-xs);font-weight:400}" +
			".qiao-credits ul{margin:0;padding:0;list-style:none;color:var(--qu-muted);font-family:var(--qu-font-mono);font-size:var(--qu-fs-xs);line-height:20px}" +
			// 更新日志弹窗：一个版本一块，分组标签（带色点的 Tag）下面是圆点列表。
			".qiao-log-rel{padding:var(--qu-s-3) 0;border-bottom:1px solid var(--qu-border);color:var(--qu-fg)}" +
			".qiao-log-rel:first-child{padding-top:0}" +
			".qiao-log-rel:last-child{border-bottom:0}" +
			".qiao-log-head{display:flex;align-items:center;gap:var(--qu-s-2)}" +
			".qiao-log-head b{font-size:var(--qu-fs-md);font-weight:var(--qu-fw-semibold);line-height:22px}" +
			".qiao-log-head time{margin-left:auto;color:var(--qu-subtle);font-size:var(--qu-fs-xs);font-variant-numeric:tabular-nums}" +
			".qiao-log-group{margin-top:var(--qu-s-2)}" +
			".qiao-log-group ul{margin:var(--qu-s-1) 0 0;padding:0 0 0 var(--qu-s-5);color:var(--qu-muted);font-size:var(--qu-fs-md);line-height:21px}";
		/**
		 * 页头上方的留白行：自动化任务、插件两页（本插件往 dsh 页面里插的 .qph-dsh-top）最上面一行 .qph-tools 空着只占高度，
		 * 让大标题和扩展、知识库、助手和设置几页（各自用 ui.HeroHeader + 自补的顶部留白）从同一高度开始。
		 * 原来给各插件用的 qph-hero / qph-pill / qph-search 兼容层已删：各页都换成了组件库的 HeroHeader、Tabs pill、SearchInput。
		 */
		const PAGE_HEAD_CSS = ".qph-tools{box-sizing:content-box!important;display:flex;justify-content:flex-end;align-items:center;gap:var(--qu-s-2);min-height:8px;padding-top:14px}" +
			"[data-platform='darwin'] .qph-tools{padding-top:calc(14px + var(--dsh-frame-top-clearance,0px))}" +
			// 搜索框整个框已经有聚焦样式，里面的输入框不再画一圈（知识库库内搜索框、dsh 自动化任务页的搜索框）。
			".qkb-page .qkb-search input:focus-visible,[data-qiao-page=schedules] [class*='_searchField'] input:focus-visible{outline:none!important;box-shadow:none!important}";
		// macOS 窗口：主面板做成悬浮卡片（上、右、下留 6px，圆角 12），侧栏保留毛玻璃但去掉 dsh 叠的蓝。
		// dsh 的侧栏 tint 掺了 3% 蓝，顶部还有一层蓝、底部一层蓝紫；去掉之后换成更厚的中性灰罩（75%），
		// 壁纸只透出一点影子（黑色壁纸下 ≈ #E9EBED）。罩子从侧栏挪到整个 frame 上，卡片四周的缝和侧栏连成一片。
		// :root 比 dsh 的 html[data-platform] 多一级，后加载也盖得住。抽屉侧栏（窄窗口）不动。
		const FRAME = ":root[data-platform=darwin] [class*='_frame']:not([data-sidebar-drawer]):has(>[data-rightbar-col])";
		// Windows 没有毛玻璃：dsh 的侧栏和标题栏是 #F9FAFB，跟白色主面板几乎分不出来。换成 Mac 上实测出来的中性灰
		// （#EDEEF0），主面板同样做成卡片：标题栏那一行本身就是上边的缝，右、下各留 6px；侧栏收起时（Windows 收起后宽 0）左边也留。
		// 只换 frame / 标题栏 / 侧栏三处的底色，不改 sidebar-fill 这个 token（不少卡片里的浅底在用它）。
		const WIN_FRAME = ":root[data-windows-titlebar] [class*='_frame']:has(>[data-rightbar-col])";
		// Windows 11 毛玻璃（宿主 backdrop.go）：窗口背后是系统的亚克力（或 Mica），WebView2 底色透明。宿主只在效果真的
		// 显示时给 html 挂 data-qiao-backdrop，没有这个属性就是上面的实色。为了省 GPU，窗口不在前台、用电池/省电模式、
		// 系统关了「透明效果」、设置里关了「模糊与玻璃效果」时宿主都换回实色：先挂 data-qiao-solid，罩子渐变到不透明的实色（就是实色布局的颜色），
		// 再摘掉 data-qiao-backdrop（屏幕上没有变化），宿主随后才关掉系统亚克力；回来时反过来，宿主先开亚克力，罩子再从实色渐变回半透明。
		// QIAO_WIN_BACKDROP_INACTIVE=keep 时失焦仍保留亚克力，只加 data-qiao-inactive，罩子加厚到接近实色（浅 96%、深 97%）。
		// 和 Mac 一样只铺一层半透明罩：罩子在 frame 上，标题栏（::before）、侧栏列和侧栏根节点都清空，缝、标题栏、侧栏连成一片；
		// html/body 透明只在主框架在的时候（登录、启动卡这些没有自己底色的页面保持不透明）。
		// 真机上亚克力比 Mac 的侧栏材质透得多，用户要「再实一点」：浅色 88%、深色 90%；Mica 本身就很实，罩子更薄。
		// 罩子颜色就是原来的实色，看起来和关掉效果时差不多，只是透出一点背后的颜色。QIAO_WIN_TINT 可以在真机上改透明度。
		// 侧栏里拿 sidebar-fill 当描边/角标圈的小元素仍用实色；侧栏底部那条渐隐（实色渐变）隐藏，和 Mac 一样。
		const WIN_GLASS = ":root[data-windows-titlebar][data-qiao-backdrop]:has([data-rightbar-col])";
		const WIN_GLASS_FRAME = `${WIN_GLASS} [class*='_frame']:has(>[data-rightbar-col])`;
		// data-qiao-glass：宿主的初始化脚本一直挂着，表示这个窗口能显示毛玻璃（不管现在开没开）；Windows 10 没有。
		const WIN_SOLID_OR_GLASS = ":root[data-windows-titlebar][data-qiao-glass]:has([data-rightbar-col])";
		const WIN_SOLID_OR_GLASS_FRAME = `${WIN_SOLID_OR_GLASS} [class*='_frame']:has(>[data-rightbar-col])`;
		const WIN_GLASS_CSS =
			`${WIN_GLASS},${WIN_GLASS} body{background:transparent}` +
			// 罩子 = 实色（--qiao-win-side-solid，跟主题）按透明度掺透明。宿主给的 --qiao-backdrop-alpha-* 是 0–1 的小数，乘 100% 当 color-mix 的比例。
			`${WIN_GLASS} body{--qiao-win-side:color-mix(in srgb,var(--qiao-win-side-solid) calc(var(--qiao-backdrop-alpha-light,.88)*100%),transparent)}` +
			`${WIN_GLASS} body[data-ds-dark-theme]{--qiao-win-side:color-mix(in srgb,var(--qiao-win-side-solid) calc(var(--qiao-backdrop-alpha-dark,.9)*100%),transparent)}` +
			`${WIN_GLASS}[data-qiao-backdrop=mica] body{--qiao-win-side:color-mix(in srgb,var(--qiao-win-side-solid) calc(var(--qiao-backdrop-alpha-light,.4)*100%),transparent)}` +
			`${WIN_GLASS}[data-qiao-backdrop=mica] body[data-ds-dark-theme]{--qiao-win-side:color-mix(in srgb,var(--qiao-win-side-solid) calc(var(--qiao-backdrop-alpha-dark,.5)*100%),transparent)}` +
			`${WIN_GLASS}[data-qiao-inactive] body{--qiao-win-side:color-mix(in srgb,var(--qiao-win-side-solid) calc(var(--qiao-backdrop-alpha-light-inactive,.96)*100%),transparent)}` +
			`${WIN_GLASS}[data-qiao-inactive] body[data-ds-dark-theme]{--qiao-win-side:color-mix(in srgb,var(--qiao-win-side-solid) calc(var(--qiao-backdrop-alpha-dark-inactive,.97)*100%),transparent)}` +
			// 换实色前后的过渡：罩子就是实色（和 WIN_FLOAT_CSS 的 --qiao-win-side-solid 同色），放在最后盖过上面几条。
			`${WIN_GLASS}[data-qiao-solid] body,${WIN_GLASS}[data-qiao-solid] body[data-ds-dark-theme]{--qiao-win-side:var(--qiao-win-side-solid)}` +
			`${WIN_GLASS_FRAME}::before{background:none}` +
			`${WIN_GLASS_FRAME}>[class*='_sidebarCol']{background:none;--dsw-specific-sidebar-fill:var(--qiao-win-side-solid)}` +
			`${WIN_GLASS_FRAME}:not([data-sidebar-drawer])>[class*='_sidebarCol']>[data-slot]>[class*='_root']{background:none}` +
			// 能开毛玻璃的窗口在实色布局下也藏起来，失焦、聚焦来回切时不会忽隐忽现。
			`${WIN_SOLID_OR_GLASS_FRAME}>[class*='_sidebarCol'] [class*='_scrollFade']{display:none}` +
			// 右侧面板这一列自己铺实底（同 dsh 在 Mac 上的做法）：展开、收起的动画和全屏时，缝里不会露出毛玻璃。
			`${WIN_GLASS_FRAME}>[data-rightbar-col]{background:var(--dsw-alias-bg-base)}` +
			// 新会话按钮：毛玻璃上用半透明白，不是一块实色。Windows 的罩子比 Mac 实（.88 对 .75），
			// 直接用 dsh 的 glass token（白 .55）会和底色分不开、只剩一圈边，所以这里白得更多一些。
			// 能开毛玻璃的窗口在实色布局下（失焦、电池时宿主会换过去）也用同一套，切换时按钮不跳色。
			// 浅色是白卡面（--qu-surface）掺透明，深色是浅色字（--qu-fg）掺透明，比例照原来的白 .8/.6、.22/.14。
			`${WIN_SOLID_OR_GLASS} body{--qiao-win-newsession:color-mix(in srgb,var(--qu-surface) 80%,transparent);--qiao-win-newsession-hover:color-mix(in srgb,var(--qu-surface) 60%,transparent)}` +
			`${WIN_SOLID_OR_GLASS} body[data-ds-dark-theme]{--qiao-win-newsession:color-mix(in srgb,var(--qu-fg) 22%,transparent);--qiao-win-newsession-hover:color-mix(in srgb,var(--qu-fg) 14%,transparent)}` +
			`${WIN_SOLID_OR_GLASS_FRAME}>[class*='_sidebarCol'] button[class*='_newSession']{background:var(--qiao-win-newsession)}` +
			`@media (hover:hover){${WIN_SOLID_OR_GLASS_FRAME}>[class*='_sidebarCol'] button[class*='_newSession']:hover{background:var(--qiao-win-newsession-hover)}}`;
		const WIN_FLOAT_CSS =
			// 侧栏实色跟主题：浅色用 --qu-fill（墨黑下 #efefef，≈ 原来的 #EDEEF0，比白色主面板深一档），深色用 --qu-surface
			// （墨黑下 #1f1f23，≈ 原来的 #1F1F21，比主面板 --qu-bg 亮一档）。
			":root[data-windows-titlebar] body{--qiao-win-side-solid:var(--qu-fill);--qiao-win-side:var(--qiao-win-side-solid)}" +
			":root[data-windows-titlebar] body[data-ds-dark-theme]{--qiao-win-side-solid:var(--qu-surface)}" +
			`${WIN_FRAME}{padding-right:6px;padding-bottom:6px;background:var(--qiao-win-side)}` +
			`${WIN_FRAME}::before{background:var(--qiao-win-side)}` +
			`${WIN_FRAME}[data-sidebar-collapsed]{padding-left:6px}` +
			// 侧栏里面 dsh 的内容根节点自己还铺一层 sidebar-fill（Mac 上是透明的），只在侧栏这一列里把 token 换掉：
			// 根节点和侧栏里拿它当底色描边的小元素（头像角标的圈等）一起变成新灰。
			`${WIN_FRAME}>[class*='_sidebarCol']{margin-bottom:-6px;background:var(--qiao-win-side);--dsw-specific-sidebar-fill:var(--qiao-win-side)}` +
			`${WIN_FRAME}>[class*='_centerCol']{border-radius:12px;box-shadow:var(--qiao-card-edge)}` +
			`${WIN_FRAME}:not([data-rightbar-collapsed])>[class*='_centerCol']{border-radius:12px 0 0 12px}` +
			`${WIN_FRAME}:not([data-rightbar-collapsed]):not([data-rightbar-fullscreen])>[data-rightbar-col]{border-radius:0 12px 12px 0;background:var(--dsw-alias-bg-base);box-shadow:var(--qiao-card-edge)}` +
			`${WIN_FRAME} [data-sidebar-right-panel=push]{border-radius:0 12px 12px 0}` +
			`${WIN_FRAME}>[data-side=rightbar]{margin-left:-10px}` +
			// 标题栏 32px 后，侧栏的 logo 行（dsh 固定 40px 高）往上收：行高 32、再上提 4px，下面的新会话等跟着上移。
			`${WIN_FRAME}:not([data-sidebar-collapsed]):not([data-sidebar-drawer])>[class*='_sidebarCol'] [class*='_logoRow']{height:32px;margin-top:-4px}` +
			// 失焦、聚焦时 data-qiao-backdrop 摘掉又挂上：罩子和实色之间渐变，不硬切。
			`${WIN_FRAME},${WIN_FRAME}::before,${WIN_FRAME}>[class*='_sidebarCol'],${WIN_FRAME}>[class*='_sidebarCol']>[data-slot]>[class*='_root']{transition:background-color .25s ease}` +
			WIN_GLASS_CSS;
		// macOS 关了「透明效果」（html[data-qiao-mac-solid]，见下面 #region 模糊与玻璃效果）：外框（侧栏、标题栏、卡片四周的缝）和 body
		// 直接铺实色，不去改 --dsw-specific-sidebar-tint（dsh-qiao-theme 经 dsh 写在 body 上，样式表不一定盖得过）。颜色和 Windows
		// 实色布局同一套、跟主题色走：浅色 --qu-fill，深色 --qu-surface。系统的毛玻璃（窗口创建时开的 NSVisualEffectView）还在下面，
		// 只是被盖住看不见。开关时渐变，不硬切。
		const MAC_SOLID = ":root[data-platform=darwin][data-qiao-mac-solid]";
		const MAC_SOLID_FRAME = `${MAC_SOLID} [class*='_frame']:not([data-sidebar-drawer]):has(>[data-rightbar-col])`;
		const MAC_SOLID_CSS =
			`${MAC_SOLID} body{--qiao-mac-solid:var(--qu-fill);background-color:var(--qiao-mac-solid)}` +
			`${MAC_SOLID} body[data-ds-dark-theme]{--qiao-mac-solid:var(--qu-surface)}` +
			`${MAC_SOLID_FRAME}{background-color:var(--qiao-mac-solid)}` +
			`${FRAME}{transition:background-color .25s ease}`;
		const FLOAT_PANEL_CSS =
			// 罩子的颜色和透明度（浅 75%、深 70%）只在 dsh-qiao-theme 的 PLATFORM.darwin 里写一处（--dsw-specific-sidebar-tint），这里只读它。
			":root[data-platform=darwin] body{--dsw-specific-sidebar-wash-top:transparent;--dsw-specific-sidebar-wash-top-clear:transparent;--dsw-specific-sidebar-wash-bottom:transparent;--dsw-specific-sidebar-wash-bottom-clear:transparent}" +
			MAC_SOLID_CSS +
			// 卡片下移 6px，入口页靠这个净空对齐窗口顶条，减掉同样的 6px，页面内容的绝对位置不变。
			":root[data-platform=darwin]:not([data-fullscreen]){--dsh-frame-top-clearance:42px}" +
			`${FRAME}{padding:6px 6px 6px 0;background:var(--dsw-specific-sidebar-tint)}` +
			`${FRAME}[data-sidebar-collapsed]{padding-left:6px}` +
			`${FRAME}>[class*='_sidebarCol']{margin:-6px 0;background:none}` +
			// 1px 细边 + 散开的淡阴影。圆角 --qiao-panel-radius 由宿主按窗口实际圆角减 6px 给出（26 上窗口圆得多），缺省 12。细边压在侧栏上只比侧栏深几级，
			// 卡片的边主要靠白卡和侧栏的明暗差；线和贴边阴影再深，左边贴着侧栏那一侧就显得硬。
			// 细边用字色掺透明（浅色下是黑 4.5%，深色下是白 9%），散开的淡阴影用 qiao-ui 的卡片投影（自带明暗两套）。
			":root:is([data-platform=darwin],[data-windows-titlebar]) body{--qiao-card-edge:0 0 0 1px color-mix(in srgb,var(--qu-fg) 4.5%,transparent),var(--qu-shadow-card)}" +
			":root:is([data-platform=darwin],[data-windows-titlebar]) body[data-ds-dark-theme]{--qiao-card-edge:0 0 0 1px color-mix(in srgb,var(--qu-fg) 9%,transparent),var(--qu-shadow-card)}" +
			`${FRAME}>[class*='_centerCol']{border-left:0;border-radius:var(--qiao-panel-radius,12px);box-shadow:var(--qiao-card-edge)}` +
			`${FRAME}:not([data-rightbar-collapsed])>[class*='_centerCol']{border-radius:var(--qiao-panel-radius,12px) 0 0 var(--qiao-panel-radius,12px)}` +
			`${FRAME}:not([data-rightbar-collapsed]):not([data-rightbar-fullscreen])>[data-rightbar-col]{border-radius:0 var(--qiao-panel-radius,12px) var(--qiao-panel-radius,12px) 0;box-shadow:var(--qiao-card-edge)}` +
			`${FRAME} [data-sidebar-right-panel=push]{border-radius:0 var(--qiao-panel-radius,12px) var(--qiao-panel-radius,12px) 0}` +
			// dsh 按窗口宽度算右侧拖拽条的位置，右边多了 6px 缝，往左挪回到真正的分界线上。
			`${FRAME}>[data-side=rightbar]{margin-left:-10px}` +
			// 红绿灯交给 AppKit 摆（见 immersive.go），比 dsh 设计时的 (16, 18) 低一点；顶栏的侧栏开关和收起时的那组按钮跟着下移 2px。
			// 用 translate 不占布局，也不和 dsh 给开关的 transform:translateX(4px) 打架。全屏时红绿灯不在，不挪。
			":root[data-platform=darwin]:not([data-fullscreen]) :is([class*='_leadingSeat'],[class*='_topStrip']>[class*='_toggle']){translate:0 2px}" +
			WIN_FLOAT_CSS;
		/**
		 * 整页不要橡皮筋回弹（用户 12-03：触控板拖到头，整个页面被拉开、底下露出空白，松手弹回）。Windows 在壳里关了
		 * Chromium 的 ElasticOverscroll（app.go）；WKWebView 没有这个开关，用 CSS 关最外层。里面各自的滚动区不受影响。
		 */
		const NO_PAGE_BOUNCE_CSS = "html,body{overscroll-behavior:none}";
		/**
		 * 能拖动调整的边缘（用户 12-03）：鼠标停上去或正在拖时，沿边缘亮一段 2px 的主题色细线，两头渐隐，跟着鼠标走。
		 * 覆盖：左右栏分隔（dsh AppFrame 的拖动条，只认 data-side）、对话宽度拖条（data-width-handle，dsh 原来是灰色光条，
		 * 这里换色、位置跟着走）、输入框上沿（.qcm-grip，横向）、浏览器侧栏（.qbr-side-handle）。
		 * 位置写在元素自己的 --qe-pos 上：只有鼠标在这条边上（或拖动中指针被它捕获）时才有 pointermove，平时不算。
		 */
		const EDGE_FRAME = ":has(>[data-rightbar-col])>:is([data-side=sidebar],[data-side=rightbar])";
		/** Bot 页右侧面板（任务 / 技能 / 记忆）左边的拖动条（qiao-ui ResizeHandle）。 */
		const BOT_PANEL_EDGE = ".qbt-bp-resize>.qu-resize";
		const EDGE_SELECTOR = `${EDGE_FRAME},[data-width-handle],.qcm-grip,.qbr-side-handle,.qbt-rb-handle,.qbt-step-resize,${BOT_PANEL_EDGE}`;
		/**
		 * 拖动时要藏消息的边：左右栏分隔、Bot 页右侧面板。对话宽度拖条（data-width-handle）不算：拖它就是要看消息
		 * 变多宽（用户 12-03），只亮线不藏。
		 */
		const WIDTH_EDGE_SELECTOR = `${EDGE_FRAME},${BOT_PANEL_EDGE}`;
		/** 正在进行的会话（不是新会话页）的消息列表。 */
		const ACTIVE_CONTENT = '[data-content-phase="active"]';
		/** Bot 模式的聊天页（dsh-qiao-bot）：拖动中顶栏、消息、输入框都藏起来（用户 12-03：顶栏也藏），右侧面板留着。 */
		const BOT_PAGE = ".qbt-page";
		const BOT_BODY = `${BOT_PAGE}>:not(.qbt-bp)`;
		/** 拖动时要藏、要冻住的页面：Agent 正在进行的会话，或 Bot 聊天页。 */
		const DRAG_PAGE = `${ACTIVE_CONTENT},${BOT_PAGE}`;
		/** 会话所在的中间栏（dsh AppFrame 的 centerCol，类名带构建哈希，按后缀认；只认里面开着会话 / Bot 页的）。 */
		const CENTER_COL = `[class*='_centerCol']:has(${ACTIVE_CONTENT},${BOT_PAGE})`;
		/** 左右调整的图标（Lucide move-horizontal 的样子，和输入框那个上下的配对），做遮罩用。 */
		const WIDTH_GLYPH_URL = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h18"/><path d="m7 8-4 4 4 4"/><path d="m17 8 4 4-4 4"/></svg>')}")`;
		// 颜色是半透明的主题色（用户 12-03：直接用主题色太深）。
		const EDGE_COLOR = "color-mix(in srgb,var(--qu-primary) 50%,transparent)";
		const EDGE_LINE = (dir) => `linear-gradient(${dir},transparent calc(var(--qe-pos,50%) - 48px),${EDGE_COLOR} calc(var(--qe-pos,50%) - 12px),${EDGE_COLOR} calc(var(--qe-pos,50%) + 12px),transparent calc(var(--qe-pos,50%) + 48px))`;
		/** 竖着的、由这里画线的边（dsh 宽度拖条自己画，只换色）。 */
		const EDGE_V = `${EDGE_FRAME},.qbr-side-handle,.qbt-rb-handle,.qbt-step-resize,${BOT_PANEL_EDGE}`;
		const EDGE_OWN = `${EDGE_V},.qcm-grip`;
		const EDGE_GLOW_CSS =
			`:is(${EDGE_OWN})::after{content:"";position:absolute;pointer-events:none;border-radius:2px}` +
			`:is(${EDGE_V})::after{top:0;bottom:0;left:calc(50% - 1px);width:2px}` +
			".qcm-grip::after{left:0;right:0;top:calc(50% - 1px);height:2px}" +
			// dsh 的宽度拖条自己画 ::after（位置、显隐都在 dsh），只换颜色和跟随的位置。
			`:is(${EDGE_V})::after,[data-width-handle][data-width-handle]::after{background:${EDGE_LINE("to bottom")}}` +
			`.qcm-grip::after{background:${EDGE_LINE("to right")}}` +
			// 掠过不闪：停 120ms 才亮；离开马上灭；拖动中、键盘聚焦时一直亮。
			`:is(${EDGE_OWN})::after{opacity:0;transition:opacity var(--qu-dur,.15s) ease}` +
			`:is(${EDGE_OWN}):hover::after,[data-width-handle][data-width-handle]:hover::after{opacity:1;transition-delay:.12s}` +
			`${EDGE_FRAME}[data-dragging]::after,[data-width-handle][data-dragging]::after,.qbt-step-resize:is([data-dragging],:focus-visible)::after,html[data-qcm-resizing] .qcm-grip::after,html[data-qbr-dragging] .qbr-side-handle::after,html[data-qbt-rb-dragging] .qbt-rb-handle::after,${BOT_PANEL_EDGE}[data-dragging]::after{opacity:1;transition-delay:0s}` +
			// qiao-ui 拖动条自己的竖线让给这里的细线。
			`${BOT_PANEL_EDGE}>.qu-resize-bar{display:none}` +
			`@media (prefers-reduced-motion:reduce){:is(${EDGE_OWN})::after{transition:none}}` +
			// 拖左右栏 / 对话宽度时（用户 12-03：右边有会话时很卡）：会话先藏起来，松手再一次排好；滚动位置由 watchEdgeGlow
			// 在按下时记住、松手放回。新会话页（hero）不受影响。「回到底部」在 dsh-qiao-chat 里另外藏。
			// 藏哪一层，两个内核相反（12-03 实测，Mac 是用户机器上的调试日志，Chromium 是容器里的无头浏览器）：
			// - WebKit（Mac）：整块会话区（消息 + 输入框）都藏、跳过排版，长帧 p95 38→26ms；只藏消息列表时 dsh 跟底部的
			//   滚动探测照旧每帧逼出同步排版。
			// - Chromium（Windows WebView2）：只藏消息列表最好（每帧 63→20ms）。整块跳过排版反而 104ms（探测读的滚动区
			//   在被跳过的子树里，逼它每帧整块重排）。
			`:is(${ACTIVE_CONTENT},${ACTIVE_CONTENT} [data-chat-flow]){contain-intrinsic-block-size:auto 0px}` +
			// 两边看起来一样（整块会话区不画）；跳过排版放的层不同。拖左右栏时还有下面的「冻住」，Chromium 上整块
			// visibility:hidden 已不再多花时间（12-03 复测 16.7ms/帧）。
			`html[data-qiao-width-drag] ${ACTIVE_CONTENT}{visibility:hidden}` +
			`html[data-qiao-width-drag][data-platform=darwin] ${ACTIVE_CONTENT}{content-visibility:hidden}` +
			`html[data-qiao-width-drag]:not([data-platform=darwin]) ${ACTIVE_CONTENT} [data-chat-flow]{content-visibility:hidden}` +
			// Bot 页（用户 12-03）：顶栏、消息、输入框都藏起来；消息区跳过排版（没有 dsh 那种滚动探测，两个内核一样）。
			`${BOT_PAGE}>.qbt-scroll{contain-intrinsic-block-size:auto 0px}` +
			`html[data-qiao-width-drag] ${BOT_BODY}{visibility:hidden}` +
			`html[data-qiao-width-drag] ${BOT_PAGE}>.qbt-scroll{content-visibility:hidden}` +
			// 拖左右栏时把会话那一栏「冻住」（用户 12-03：要输入框拖动那种丝滑）：中间栏里的主面板宽度定成窗口宽、靠右，
			// 中间栏变窄变宽只是把它左边裁掉多少，里面一次都不重排（顶栏、dsh 量宽度写 --dsh-conversation-column-width、
			// dockkit 的 ResizeObserver 都不动）；松手才按新宽度排一次。拖哪边就被哪边「盖住」：拖左栏时靠右（顶栏标题被盖
			// 一截、右边按钮不动），拖右栏时靠左（左边不动、右边被右栏盖住）。
			`html[data-qiao-frame-drag] ${CENTER_COL}>[class*='_mainPanel']{align-self:flex-end;flex:1 1 0%;width:var(--qiao-frozen-w);max-width:none;min-width:var(--qiao-frozen-w)}` +
			`html[data-qiao-frame-drag=rightbar] ${CENTER_COL}>[class*='_mainPanel']{align-self:flex-start}` +
			// 点按钮开 / 收左右栏时 dsh 让栏宽过渡约 0.3s（frame 上 data-animating），会话也每帧重排、掉帧（用户 12-03）。
			// 同样冻住，但宽度用开始时的宽（不跳），内容照常显示：开右栏时左边不动、右边被盖住，收起时右边先空出来，
			// 过渡完排一次。见 watchFrameAnimation。
			`html[data-qiao-frame-anim] ${CENTER_COL}>[class*='_mainPanel']{align-self:flex-end;flex:1 1 0%;width:var(--qiao-anim-w);max-width:none;min-width:var(--qiao-anim-w)}` +
			`html[data-qiao-frame-anim=rightbar] ${CENTER_COL}>[class*='_mainPanel']{align-self:flex-start}` +
			// 提示（左右箭头 + 一行字）画在中间栏自己的伪元素上，跟着栏走，不用每帧量位置。
			`html[data-qiao-width-drag] ${CENTER_COL}{position:relative}` +
			// 右边让出滚动条宽（按下时量的 --qiao-hint-sb），和输入框的中线对齐。
			`html[data-qiao-width-drag] ${CENTER_COL}::before,html[data-qiao-width-drag] ${CENTER_COL}::after{position:absolute;left:0;right:var(--qiao-hint-sb,0px);z-index:2;pointer-events:none;color:var(--qu-subtle)}` +
			`html[data-qiao-width-drag] ${CENTER_COL}::before{content:"";top:calc(50% - 36px);height:28px;background:currentColor;-webkit-mask:${WIDTH_GLYPH_URL} center/28px 28px no-repeat;mask:${WIDTH_GLYPH_URL} center/28px 28px no-repeat}` +
			`html[data-qiao-width-drag] ${CENTER_COL}::after{content:var(--qiao-width-hint,"");top:50%;text-align:center;font-size:var(--qu-fs-sm)}` +
			// 拖 Bot 侧栏时换成浮层（hintFloat）：样子同上，伪元素不画。
			`html[data-qiao-hint-float] ${CENTER_COL}::before,html[data-qiao-hint-float] ${CENTER_COL}::after{display:none}` +
			`.qiao-hint-float{position:fixed;z-index:2;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;pointer-events:none;color:var(--qu-subtle);font-size:var(--qu-fs-sm)}` +
			`.qiao-hint-float>i{width:28px;height:28px;background:currentColor;-webkit-mask:${WIDTH_GLYPH_URL} center/28px 28px no-repeat;mask:${WIDTH_GLYPH_URL} center/28px 28px no-repeat}`;
		/**
		 * dsh 开 / 收左右栏的过渡：frame 上 data-animating 出现时，量一次会话栏当前宽度写到 --qiao-anim-w，
		 * <html> 标 data-qiao-frame-anim=sidebar|rightbar（同一批里 data-rightbar-collapsed 变了算右栏，否则左栏）；
		 * data-animating 去掉时撤掉。只监听这三个属性，平时不跑。
		 * @returns 清理函数。
		 */
		function watchFrameAnimation(doc = globalThis.document) {
			if (typeof MutationObserver !== "function" || !doc?.body) return () => {};
			const root = doc.documentElement;
			let timer = 0;
			const end = () => {
				clearTimeout(timer);
				root.removeAttribute("data-qiao-frame-anim");
				root.style.removeProperty("--qiao-anim-w");
			};
			const observer = new MutationObserver((records) => {
				let frame = null;
				let side = "sidebar";
				for (const r of records) {
					if (r.attributeName === "data-animating") frame = r.target;
					else if (r.attributeName === "data-rightbar-collapsed") side = "rightbar";
				}
				if (frame === null) return;
				if (!frame.hasAttribute("data-animating")) return end();
				const main = frame.querySelector(`:scope>${CENTER_COL}>[class*='_mainPanel']`);
				if (main === null) return;
				root.style.setProperty("--qiao-anim-w", `${Math.round(main.getBoundingClientRect().width)}px`);
				root.setAttribute("data-qiao-frame-anim", side);
				// dsh 到时会去掉 data-animating；万一没去（窗口被盖住等），1s 后也撤。
				clearTimeout(timer);
				timer = setTimeout(end, 1000);
			});
			observer.observe(doc.body, { subtree: true, attributes: true, attributeFilter: ["data-animating", "data-sidebar-collapsed", "data-rightbar-collapsed"] });
			return () => {
				observer.disconnect();
				end();
			};
		}
		/**
		 * 给鼠标下的拖动边缘写 --qe-pos（竖边写 y、横边写 x），每帧最多一次；返回清理函数。
		 * 按下的是改对话宽度的边、并且开着一个会话时：<html> 上标 data-qiao-width-drag（CSS 藏消息列表），
		 * 会话区中间放「拖动调整宽度」提示，跟着会话区的位置走；松手都撤掉。
		 * @param hintText - 提示那行字（跟界面语言）。
		 */
		/**
		 * 拖 Bot 侧栏时的提示浮层：盖在中间栏上、右边到侧栏左沿为止，宽跟着侧栏的 ResizeObserver 改。
		 * @returns `{ float, watch }`，松手时 watch.disconnect()、float.remove()。
		 */
		function hintFloat(doc, col, panel, text) {
			const box = col.getBoundingClientRect();
			const float = doc.createElement("div");
			float.className = "qiao-hint-float";
			float.setAttribute("aria-hidden", "true");
			const label = doc.createElement("span");
			label.textContent = text;
			float.appendChild(doc.createElement("i"));
			float.appendChild(label);
			float.style.left = `${box.left}px`;
			float.style.top = `${box.top}px`;
			float.style.height = `${box.height}px`;
			const place = () => {
				float.style.width = `${Math.max(0, Math.round(panel.getBoundingClientRect().left - box.left))}px`;
			};
			place();
			doc.body.appendChild(float);
			const watch = new ResizeObserver(place);
			watch.observe(panel);
			return { float, watch };
		}
		function watchEdgeGlow(doc = document, hintText = () => "") {
			const live = new Map();
			const root = doc.documentElement;
			let dragging = false;
			let kept = null;
			// 拖的是 Bot 侧栏自己的左边：侧栏一路变宽变窄，提示跟着重新居中在聊天那块（用户 12-03：拖侧栏时提示不居中）。
			// 不能每帧改 <html> 上的变量（整页重算样式，拖起来卡）：这时提示换成挂在 body 上的一个浮层，侧栏的
			// ResizeObserver（排完版才回调，不逼额外排版）只改这个浮层的宽。
			let follow = null;
			const endWidthDrag = () => {
				if (!dragging) return;
				dragging = false;
				root.removeAttribute("data-qiao-width-drag");
				root.removeAttribute("data-qiao-frame-drag");
				root.style.removeProperty("--qiao-frozen-w");
				root.style.removeProperty("--qiao-width-hint");
				root.style.removeProperty("--qiao-hint-sb");
				root.removeAttribute("data-qiao-hint-float");
				if (follow !== null) {
					follow.watch.disconnect();
					follow.float.remove();
				}
				follow = null;
				// 藏起来时滚动区不排版，WebKit 可能把滚动位置丢掉：放回按下时的位置（只这一次读写）。
				if (kept !== null && kept.el.isConnected && kept.el.scrollTop !== kept.top) kept.el.scrollTop = kept.top;
				kept = null;
			};
			/** 按下时只读一次（滚动位置、窗口宽），之后整个拖动过程不再量任何东西。 */
			const startWidthDrag = (frameSide, edge = null) => {
				const content = doc.querySelector(DRAG_PAGE);
				if (content === null) return;
				dragging = true;
				const scroller = content.querySelector?.("[data-conversation-scroll],.qbt-scroll");
				kept = scroller ? { el: scroller, top: scroller.scrollTop } : null;
				// 提示右边让出的宽：滚动条；Bot 页开着右侧面板时让出面板（拖哪条边都一样，提示居中在聊天那块，按下时的位置；
				// 用户 12-03：开着面板拖左栏，提示偏右）。从中间栏右沿量：拖左栏时会话靠右冻住，面板离中间栏右沿的距离不变。
				const panel = edge?.closest?.(".qbt-bp") ?? content.querySelector?.(":scope>.qbt-bp");
				const right = (content.closest?.("[class*='_centerCol']") ?? content).getBoundingClientRect().right;
				if (panel && edge?.closest?.(".qbt-bp") === panel && typeof ResizeObserver === "function") follow = hintFloat(doc, content.closest?.("[class*='_centerCol']") ?? content, panel, hintText());
				if (follow !== null) root.setAttribute("data-qiao-hint-float", "");
				if (panel) root.style.setProperty("--qiao-hint-sb", `${Math.max(0, Math.round(right - panel.getBoundingClientRect().left))}px`);
				else if (scroller) root.style.setProperty("--qiao-hint-sb", `${Math.max(0, scroller.offsetWidth - scroller.clientWidth)}px`);
				root.style.setProperty("--qiao-width-hint", JSON.stringify(hintText()));
				if (frameSide) {
					root.style.setProperty("--qiao-frozen-w", `${doc.defaultView?.innerWidth ?? 0}px`);
					root.setAttribute("data-qiao-frame-drag", frameSide);
				}
				root.setAttribute("data-qiao-width-drag", "");
			};
			const detach = (el) => {
				const off = live.get(el);
				if (off === void 0) return;
				live.delete(el);
				off();
			};
			const attach = (el, first) => {
				let frame = 0;
				let last = first;
				// 边的位置在悬停开始和按下时各量一次；拖动中竖边只沿 x 移动（y 的起点不变）、输入框上沿只沿 y 移动，
				// 不用每帧再量（每帧量会在 dsh 改宽度前后各逼出一次排版）。
				let rect = el.getBoundingClientRect();
				const write = () => {
					frame = 0;
					const pos = rect.width > rect.height ? last.clientX - rect.left : last.clientY - rect.top;
					el.style.setProperty("--qe-pos", `${Math.round(pos)}px`);
				};
				const move = (event) => {
					last = event;
					if (frame === 0) frame = requestAnimationFrame(write);
				};
				// 拖动中指针被捕获，移出这条边也不算离开；松手（丢了捕获）且鼠标已不在上面时才停。
				const leave = (event) => {
					if (el.hasPointerCapture?.(event.pointerId)) return;
					detach(el);
				};
				const lost = () => {
					endWidthDrag();
					if (!el.matches(":hover")) detach(el);
				};
				const widthEdge = el.matches(WIDTH_EDGE_SELECTOR);
				const frameSide = el.matches(EDGE_FRAME) ? el.getAttribute?.("data-side") ?? "sidebar" : null;
				const down = (event) => {
					if (event.button !== 0) return;
					rect = el.getBoundingClientRect();
					if (widthEdge && !dragging) startWidthDrag(frameSide, el);
				};
				el.addEventListener("pointerdown", down);
				el.addEventListener("pointerup", endWidthDrag);
				el.addEventListener("pointercancel", endWidthDrag);
				el.addEventListener("pointermove", move);
				el.addEventListener("pointerleave", leave);
				el.addEventListener("lostpointercapture", lost);
				live.set(el, () => {
					if (frame !== 0) cancelAnimationFrame(frame);
					el.removeEventListener("pointerdown", down);
					el.removeEventListener("pointerup", endWidthDrag);
					el.removeEventListener("pointercancel", endWidthDrag);
					el.removeEventListener("pointermove", move);
					el.removeEventListener("pointerleave", leave);
					el.removeEventListener("lostpointercapture", lost);
				});
				write();
			};
			const over = (event) => {
				const el = event.target?.closest?.(EDGE_SELECTOR);
				if (el && !live.has(el)) attach(el, event);
			};
			doc.addEventListener("pointerover", over, { passive: true });
			return () => {
				doc.removeEventListener("pointerover", over);
				endWidthDrag();
				for (const el of [...live.keys()]) {
					detach(el);
					el.style.removeProperty("--qe-pos");
				}
			};
		}
		const CSS = NO_PAGE_BOUNCE_CSS + EDGE_GLOW_CSS + ABOUT_CSS + PAGE_HEAD_CSS + FLOAT_PANEL_CSS +
			// 「预览版」说的是 DeepSeek Harness 0.2 的预览状态，与 Qiao 无关；只隐藏不移除，标语靠它判断空白页还在。
			`${HERO_BADGE_SELECTOR}{display:none}` +
			RUNNING_CSS +
			// Agent 模式的步骤组（「已完成分析」那种）：dsh 给展开区设了 overflow-y:auto，横向跟着变成 auto，内容稍宽就出横向
			// 滚动条；WKWebView 在「始终显示滚动条」时，收起的组（高度 0）下面也剩一条灰轨。横向不需要滚：代码块、长命令各自有滚动。
			"[data-step-process-body]{overflow-x:hidden}" +
			// 只读模式的原卡藏起来（副本在「内置」里）；「自定义」里只剩它时，空列表也收起来。
			"li[data-qiao-moved]{display:none!important}ul:has(>li[data-qiao-moved]):not(:has(>li:not([data-qiao-moved]))){display:none}" +
			// 预设说明弹窗（PresetGuideDialog）：高度固定（切换两页不跳），说明 + 分段固定在上面，下面一块滚
			".qiao-guide{height:min(560px,calc(100vh - 48px))}" +
			// 右侧栏的标签（dsh dockkit）：关闭钮浮在标题最后 20px 上，选中 / 悬停时标题末尾 30px 渐隐给它让位，标签宽度又按
			// 标题算，短标题（「侧边对话」「浏览器」）最后一个字就被盖掉（用户 12-15）。标题右边一直留出关闭钮的位置（标签宽度不随
			// 悬停变），渐隐从文字区的末尾才开始：放得下的标题完整显示，放不下的文字伸进留出的那段，在关闭钮下面淡出。
			"[data-dockkit-tab]:not([data-dockkit-tab-quiet]){padding-right:4px}" +
			"[data-dockkit-tab]:not([data-dockkit-tab-quiet])>[data-dockkit-tab-title]{padding-right:22px;mask-image:linear-gradient(to right,black calc(100% - 22px),transparent calc(100% - 6px))!important}" +
			".qiao-guide .qu-dialog-body{display:flex;flex-direction:column;min-height:0;flex:1;overflow:hidden;padding-bottom:0}" +
			".qiao-guide-body{display:flex;flex-direction:column;gap:14px;min-height:0;flex:1}" +
			".qiao-guide-intro{margin:0;color:var(--qu-muted)}" +
			".qiao-guide-panel{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;margin:0 -20px;padding:4px 20px 20px;color:var(--qu-fg);font-size:var(--qu-fs-md);line-height:var(--qu-lh-md-loose);outline:none}" +
			".qiao-guide-panel .qu-md .qu-md-h{font-size:var(--qu-fs-md)}" +
			".qiao-guide-panel .qu-md blockquote{margin:6px 0 8px;padding:10px 12px;border:0;border-radius:var(--qu-r-lg);background:var(--qu-fill);color:var(--qu-fg)}" +
			".qiao-guide-panel .qu-md blockquote>*{margin:0}" +
			".qiao-guide-panel[data-guide-page=usage] .qu-md>p{color:var(--qu-muted)}" +
			".qiao-guide-example+.qiao-guide-example{margin-top:20px}" +
			".qiao-guide-example-head{display:flex;align-items:center;gap:8px;margin-bottom:4px}" +
			".qiao-guide-example-head h3{margin:0;font-size:var(--qu-fs-md);font-weight:var(--qu-fw-semibold);color:var(--qu-fg)}" +
			"[data-qiao-tag]::after{content:attr(data-qiao-tag);display:inline-block;margin-left:6px;padding:0 5px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-skeleton);color:var(--dsw-alias-label-secondary);font-size:10.5px;font-weight:500;line-height:16px;vertical-align:1px;white-space:nowrap}";
		// 深色主色原来在这里改成 deepseek-450；现在 state-business-primary、button-info-fill 由 dsh-qiao-theme 映射到 --qu-primary
		// （写在 body 行内样式上，样式表里的这条本来就盖不过），删掉。
		function installCss() {
			// 已有就只换内容：开发版热替换插件时，新版的样式要盖掉旧的。
			let tag = document.querySelector("style[data-plugin-css='dsh-qiao-brand/about']");
			if (tag === null) {
				tag = document.createElement("style");
				tag.dataset.plugin = "dsh-qiao-brand";
				tag.dataset.pluginCss = "dsh-qiao-brand/about";
				document.head.appendChild(tag);
			}
			// DSH_PAGES_CSS 定义在后面，这里用时模块已经跑完。
			tag.textContent = CSS + UI_ZOOM_DARWIN_CSS + DSH_PAGES_CSS + COMMERCIAL_CSS + COMMUNITY_CSS;
		}
		function link(item) {
			return jsx("a", { href: item.url, target: "_blank", rel: "noreferrer", children: item.name });
		}
		/** 系统一行：node 半边给的 process.platform / arch，写成用户认得的名字。 */
		function systemText(about, t) {
			const os = { darwin: "macOS", win32: "Windows", linux: "Linux" }[about.platform] ?? about.platform;
			if (typeof os !== "string") return null;
			const arch = about.platform === "darwin" ? { arm64: t("archAppleSilicon"), x64: t("archIntel") }[about.arch] : about.arch;
			return typeof arch === "string" ? `${os} · ${arch}` : os;
		}
		/** 外壳的 WebView 消息通道（与 dsh-qiao-account 同一做法）；没有外壳时为 false。 */
		function postShell(msg) {
			try {
				if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
					window.chrome.webview.postMessage(msg);
					return true;
				}
			} catch (e) {}
			try {
				window.webkit.messageHandlers.external.postMessage(msg);
				return true;
			} catch (e) {}
			return false;
		}
		/** 复制版本信息，给反馈问题时贴用：qiao-ui 的 copyText（剪贴板 API、execCommand 都不行时它自己交给外壳 qiao:copy:）。 */
		async function copyText(text) {
			try {
				return await ui.copyText(text);
			} catch (e) {
				return false;
			}
		}
		/**
		 * 「重启以更新」先让 dsh-qiao-account 开更新说明卡片（事件 `qiao:update-notes`，约定见它的 client.js）；
		 * 没人接（那个插件没挂载）就直接重启。
		 */
		function requestApplyUpdate() {
			const detail = { kind: "apply", handled: false };
			window.dispatchEvent(new CustomEvent("qiao:update-notes", { detail }));
			if (!detail.handled) postShell("qiao:apply-update");
		}
		/** 最近几个版本没取到（离线、开发版）时，「更新日志」打开 GitHub 上的发布页。 */
		const CHANGELOG_URL = "https://github.com/yuncishuzi/qiao/releases";
		/** 外壳下载好的新版与最近一次手动检查更新的进度（dsh-qiao-account 的 node 半边读外壳写的文件）。 */
		const UPDATE_URL = "/qiao-account/v1/update";
		async function fetchUpdate() {
			try {
				const response = await fetch(UPDATE_URL, { headers: { accept: "application/json" }, credentials: "same-origin" });
				return response.ok ? await response.json() : null;
			} catch (e) {
				return null;
			}
		}
		/** 发出请求后多久还没看到外壳接手（状态文件里没有这次的 id），就当没成功。 */
		const CHECK_PICKUP_TIMEOUT_MS = 120000;
		/**
		 * 关于页的「检查更新」：点了发 `qiao:check-update:<id>` 给外壳（updatecheck.go），再轮询
		 * `/qiao-account/v1/update` 的 `check`，等到这次的 id 有结果为止：已是最新、下载好了、失败、开发版。
		 * 已经有下载好的新版（打开页面时或检查完）就换成「重启以更新到 x」，发 `qiao:apply-update`，
		 * 和账号菜单、托盘里的「重启以更新」同一条路。
		 * @returns `{ button, note, releases, reload }`：按钮是「检查更新」那行的控件，note 是那行的说明（没有时 null）；releases 是最近几个版本的更新日志（notesToReleases）。
		 */
		function useUpdateControl(t) {
			const [ready, setReady] = (0, react.useState)(null);
			const [waiting, setWaiting] = (0, react.useState)(null);
			const [note, setNote] = (0, react.useState)(null);
			const [busy, setBusy] = (0, react.useState)(null);
			const [releases, setReleases] = (0, react.useState)([]);
			const reload = async () => {
				const next = notesToReleases((await fetchUpdate())?.notes?.recent);
				setReleases(next);
				return next;
			};
			(0, react.useEffect)(() => {
				let cancelled = false;
				fetchUpdate().then((body) => {
					if (!cancelled) setReleases(notesToReleases(body?.notes?.recent));
					if (cancelled || typeof body?.version !== "string" || body.version === "") return;
					setReady(body.version);
					setNote({ text: t("readyNote", { version: body.version }), tone: "ok" });
				});
				return () => {
					cancelled = true;
				};
			}, []);
			(0, react.useEffect)(() => {
				if (waiting === null) return;
				let cancelled = false;
				let timer;
				let seen = false;
				const finish = (check) => {
					setWaiting(null);
					setBusy(null);
					switch (check.state) {
						case "ready":
							setReady(check.version);
							setNote({ text: t("readyNote", { version: check.version }), tone: "ok" });
							break;
						case "current":
							setNote({ text: t("upToDate"), tone: "ok" });
							break;
						case "unavailable":
							setNote({ text: t("devBuild"), tone: null });
							break;
						default:
							setNote({ text: t("checkFailed"), tone: "warn" });
					}
				};
				const tick = async () => {
					const check = (await fetchUpdate())?.check;
					if (cancelled) return;
					if (check?.id === waiting.id) {
						seen = true;
						if (check.state === "downloading") {
							const percent = check.total > 0 ? Math.floor((check.bytes * 100) / check.total) : null;
							setBusy({ text: percent === null ? t("downloading", { version: check.version }) : t("downloadingPct", { version: check.version, percent }), spin: false });
						} else if (check.state !== "checking") {
							finish(check);
							return;
						}
					} else if (!seen && Date.now() - waiting.started > CHECK_PICKUP_TIMEOUT_MS) {
						finish({ state: "failed" });
						return;
					}
					timer = setTimeout(tick, 700);
				};
				timer = setTimeout(tick, 300);
				return () => {
					cancelled = true;
					clearTimeout(timer);
				};
			}, [waiting]);
			const check = () => {
				const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
				if (!postShell(`qiao:check-update:${id}`)) {
					setNote({ text: t("noShell"), tone: null });
					return;
				}
				setNote(null);
				setBusy({ text: t("checking"), spin: true });
				setWaiting({ id, started: Date.now() });
			};
			const button = ready !== null
				? jsx(ui.Button, { size: "sm", variant: "primary", className: "qiao-about-btn", onClick: requestApplyUpdate, children: t("restartToUpdate", { version: ready }) })
				: busy !== null
					? jsx(ui.Button, { size: "sm", disabled: true, loading: busy.spin, className: "qiao-about-btn", children: busy.text })
					: jsx(ui.Button, { size: "sm", className: "qiao-about-btn", onClick: check, children: t("checkUpdate") });
			return {
				button,
				releases,
				reload,
				note: note === null ? null : jsx("span", { className: "qiao-about-note", role: "status", "aria-live": "polite", children: note.tone === null ? note.text : jsx(ui.Status, { tone: note.tone === "ok" ? "ok" : "warn", children: note.text }) })
			};
		}
		function LogIcon() {
			return jsxs("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, children: [jsx("path", { d: "M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" }), jsx("path", { d: "M9 8h6M9 12h6M9 16h3" })] });
		}
		/** 更新日志分组 → 颜色：新增绿、优化蓝、修复琥珀；认不出的标签用默认色。 */
		const LOG_GROUP_KIND = { 新增: "add", 优化: "imp", 修复: "fix", Added: "add", Improved: "imp", Fixed: "fix" };
		/** 分组标签（qiao-ui Tag 带圆点）的色调。 */
		const LOG_GROUP_TONES = { add: "ok", imp: "info", fix: "warn" };
		/**
		 * 更新日志的数据：和「重启以更新」卡片、更新后的提示同一份——外壳从发版时由 CHANGELOG.md 生成的
		 * client-notes.json 取来、写进 update-notes.json 的 `recent`（外壳 notes.go），经
		 * `/qiao-account/v1/update` 的 `notes.recent` 读到：`[{ version, versions?, date, groups: [{ type, items }] }]`。
		 * 换成弹窗用的 `[{ date, versions: "0.1.81 / 0.1.80", list: [...], groups: [{ label, kind, items }] }]`，认不出的条目跳过。
		 */
		function notesToReleases(recent) {
			if (!Array.isArray(recent)) return [];
			const out = [];
			for (const entry of recent) {
				const list = (Array.isArray(entry?.versions) && entry.versions.length > 0 ? entry.versions : [entry?.version]).filter((v) => typeof v === "string" && v !== "");
				const groups = (Array.isArray(entry?.groups) ? entry.groups : []).map((g) => ({
					label: typeof g?.type === "string" ? g.type : "",
					kind: LOG_GROUP_KIND[g?.type] ?? null,
					items: Array.isArray(g?.items) ? g.items.filter((item) => typeof item === "string" && item.trim() !== "") : []
				})).filter((g) => g.label !== "" && g.items.length > 0);
				if (list.length === 0 || groups.length === 0) continue;
				out.push({ date: typeof entry.date === "string" ? entry.date : "", versions: list.join(" / "), list, groups });
			}
			return out;
		}
		/** 更新日志弹窗（qiao-ui Dialog，640 宽）：正文按版本一块块滚。 */
		function ChangelogDialog({ t, releases, current, onClose }) {
			return jsx(ui.Dialog, {
				open: true,
				onClose,
				width: 640,
				className: "qiao-log",
				title: t("changelog"),
				// 没有底部按钮：qiao-ui 的 Dialog 没有 footer 时正文自带底部留白。
				children: jsx("div", { className: "qiao-log-body", children: releases.map((release) => jsxs("div", {
					className: "qiao-log-rel",
					children: [
						jsxs("div", { className: "qiao-log-head", children: [
							jsx("b", { children: release.versions }),
							current !== null && release.list.includes(current) ? jsx(ui.Tag, { size: "sm", round: true, children: t("currentVersion") }) : null,
							jsx("time", { children: release.date })
						] }),
						...release.groups.map((group) => jsxs("div", {
							className: "qiao-log-group",
							children: [jsx(ui.Tag, { size: "sm", dot: true, tone: LOG_GROUP_TONES[group.kind] ?? "neutral", children: group.label }), jsx("ul", { children: group.items.map((item, index) => jsx("li", { children: item }, index)) })]
						}, group.label))
					]
				}, `${release.date}:${release.versions}`)) })
			});
		}
		/** 开源与致谢弹窗（qiao-ui Dialog，560 宽）：出处一段，外壳组件、运行时组件两张清单。 */
		function CreditsDialog({ t, licenses, onClose }) {
			const [before, after] = t("basedOn").split("{project}");
			const list = (title, items) => [
				jsxs("h4", { children: [title, jsx("span", { children: t("componentCount", { count: items.length }) })] }, `${title}:h`),
				jsx("ul", { children: items }, `${title}:l`)
			];
			return jsx(ui.Dialog, {
				open: true,
				onClose,
				width: 560,
				className: "qiao-credits",
				title: t("creditsTitle"),
				children: jsxs("div", { children: [
					jsxs("p", { children: [before, link(HARNESS), after ?? ""] }),
					...list(t("shell"), SHELL_COMPONENTS.map((item) => jsxs("li", { children: [link(item), " — ", item.license] }, item.name))),
					...(licenses.length === 0 ? [] : list(t("licenses"), licenses.map((item) => jsx("li", { children: `${item.name} ${item.version} — ${item.license}` }, `${item.name}@${item.version}`))))
				] })
			});
		}
		const LICENSE = { name: "AGPL-3.0", url: "https://www.gnu.org/licenses/agpl-3.0.html" };
		/** 开源协议：能免费做什么、什么时候要公开源码（和仓库的 LICENSE.zh-CN.md 说的一样，改一处两处都改），带原文链接。 */
		function LicenseDialog({ t, onClose }) {
			const [before, after] = t("licenseFoot").split("{license}");
			const list = (key) => [jsx("h4", { children: t(key) }, `${key}:h`), jsx("ul", { children: t(`${key}List`).split("|").map((line) => jsx("li", { children: line }, line)) }, `${key}:l`)];
			return jsx(ui.Dialog, {
				open: true,
				onClose,
				width: 560,
				className: "qiao-credits",
				title: t("licenseTitle"),
				children: jsxs("div", { children: [
					jsx("p", { children: jsx("strong", { children: t("licenseIntro") }) }, "intro"),
					...list("licenseCan"),
					...list("licenseCannot"),
					jsx("h4", { children: t("licenseCommercial") }, "commercial"),
					jsx("p", { children: t("licenseContact") }, "contact"),
					jsx("img", { src: COMMUNITY_GROUPS.find((group) => group.id === "wechat").qr, alt: t("licenseCommercial"), draggable: false, style: { display: "block", width: 160 } }, "qr"),
					jsxs("p", { style: { marginTop: 14 }, children: [before, link(LICENSE), after ?? ""] }, "foot"),
					jsx("p", { children: "Copyright © 2026 iyunci" }, "author")
				] })
			});
		}
		/**
		 * 「设置 → 关于 Qiao」：页头（标志、字标、版本、一句话介绍），下面三节和设置页其他页一样是小节标题 + 设置行：
		 * 更新（检查更新、更新日志）、版本信息（可复制）、更多（官网带国内站、诊断信息、开源协议、开源与致谢）。
		 * 项目名「DeepSeek Harness」不进文案模板，免得被上面的品牌替换改掉：这里要如实写出处。
		 */
		function AboutSection({ t }) {
			const about = aboutData();
			const licenses = Array.isArray(about.licenses) ? about.licenses : [];
			const [status, setStatus] = (0, react.useState)(null);
			const [logOpen, setLogOpen] = (0, react.useState)(false);
			const [creditsOpen, setCreditsOpen] = (0, react.useState)(false);
			const [licenseOpen, setLicenseOpen] = (0, react.useState)(false);
			const [diag, setDiag] = (0, react.useState)(null);
			const update = useUpdateControl(t);
			(0, react.useEffect)(() => {
				if (status === null) return;
				const timer = setTimeout(() => setStatus(null), 2500);
				return () => clearTimeout(timer);
			}, [status]);
			(0, react.useEffect)(() => {
				if (diag === null) return;
				const timer = setTimeout(() => setDiag(null), 2500);
				return () => clearTimeout(timer);
			}, [diag]);
			// 和启动准备页的「复制诊断信息」同一份（外壳 diagnostics.go：版本、系统、qiao.log / update.log 末尾，去掉密钥）。
			const copyDiagnostics = () => setDiag(postShell(COPY_DIAGNOSTICS_MESSAGE) ? { ok: true, key: Date.now() } : { ok: false, key: Date.now() });
			const unknown = t("unknown");
			// 测试版在版本号后面带「测试版 <日期> <提交短号>」（index.js buildAbout 的 flavor）。
			const version = typeof about.flavor === "string" && about.flavor !== "" ? `${about.version ?? unknown} ${about.flavor}` : about.version ?? unknown;
			const info = [
				[t("qiaoVersion"), version],
				[t("dshVersion"), about.dshVersion ?? unknown],
				[t("system"), systemText(about, t) ?? unknown],
				...typeof about.home === "string" && about.home !== "" ? [[t("dataDir"), about.home]] : []
			];
			const copy = async () => {
				const ok = await copyText(info.map(([label, value]) => `${label}: ${value}`).join("\n"));
				setStatus({ text: ok ? t("copied") : t("copyFailed"), ok, key: Date.now() });
			};
			const releases = update.releases;
			const openLog = async () => {
				if (releases.length > 0 || (await update.reload()).length > 0) setLogOpen(true);
				else window.open(CHANGELOG_URL, "_blank", "noreferrer");
			};
			const open = (url) => window.open(url, "_blank", "noreferrer");
			const [creditsBefore, creditsAfter] = t("creditsDesc").split("{project}");
			return jsxs("div", {
				className: "qiao-about",
				children: [
					logOpen && releases.length > 0 ? jsx(ChangelogDialog, { t, releases, current: typeof about.version === "string" ? about.version : null, onClose: () => setLogOpen(false) }) : null,
					licenseOpen ? jsx(LicenseDialog, { t, onClose: () => setLicenseOpen(false) }) : null,
					creditsOpen ? jsx(CreditsDialog, { t, licenses, onClose: () => setCreditsOpen(false) }) : null,
					jsxs("div", {
						className: "qiao-about-id",
						children: [jsx("span", { className: "qiao-about-logo", children: jsx("img", { src: LOGO_URL, alt: "" }) }), jsxs("div", {
							children: [
								jsxs("div", {
									className: "qiao-about-name",
									children: [jsx("span", { className: "qiao-about-wordmark", role: "img", "aria-label": "Qiao", "data-qiao-wordmark": "", children: "Qiao" }), jsx(ui.Tag, {
										round: true,
										className: "qiao-about-version",
										children: t("version", { version })
									})]
								}),
								jsx("div", { className: "qiao-about-tagline", children: t("tagline") })
							]
						})]
					}),
					jsxs(ui.SettingsGroup, { title: t("updateTitle"), strong: true, children: [
						// 测试版（有 flavor）不自动更新，不给「检查更新」。
						typeof about.flavor === "string" && about.flavor !== "" ? null : jsx(ui.SettingsRow, {
							icon: jsx(ui.Icons.Refresh, {}),
							title: t("checkUpdate"),
							desc: update.note ?? `${t("currentVersion")} ${version}`,
							control: update.button
						}),
						jsx(ui.SettingsRow, { icon: jsx(LogIcon, {}), title: t("changelog"), desc: t("changelogDesc"), onClick: openLog })
					] }),
					jsxs("section", {
						className: "qiao-about-sec",
						children: [
							jsx(ui.SectionTitle, { actions: [
								status === null ? null : jsx("span", { role: "status", children: jsx(ui.Status, { tone: status.ok ? "ok" : "danger", children: status.text }) }, status.key),
								jsx(ui.Button, { size: "sm", variant: "ghost", icon: jsx(ui.Icons.Copy, {}), onClick: copy, children: t("copyInfo") }, "copy")
							], children: t("infoTitle") }),
							jsx(ui.SettingsGroup, { className: "qiao-about-info", children: info.map(([label, value]) => jsx(ui.SettingsRow, {
								title: label,
								control: jsx("span", { className: "qiao-about-value", title: value, children: value })
							}, label)) })
						]
					}),
					jsxs(ui.SettingsGroup, { title: t("moreTitle"), strong: true, children: [
						jsx(ui.SettingsRow, {
							icon: jsx(ui.Icons.Globe, {}),
							title: t("website"),
							desc: t("websiteDesc"),
							control: jsx(ui.Dropdown, {
								placement: "end",
								trigger: jsx(ui.Button, { size: "sm", iconRight: jsx(ui.Icons.ChevronDown, {}), children: t("websiteOpen") }),
								items: [
									{ key: "global", label: t("websiteGlobal"), onSelect: () => open(WEBSITE_URL) },
									{ key: "china", label: t("websiteChina"), onSelect: () => open(WEBSITE_FALLBACK_URL) }
								]
							})
						}),
						jsx(ui.SettingsRow, {
							icon: jsx(ui.Icons.Info, {}),
							title: t("diagTitle"),
							desc: diag === null ? t("diagDesc") : jsx("span", { role: "status", children: diag.ok ? jsx(ui.Status, { tone: "ok", children: t("copied") }) : t("diagNoShell") }, diag.key),
							control: jsx(ui.Button, { size: "sm", icon: jsx(ui.Icons.Copy, {}), onClick: copyDiagnostics, children: t("diagCopy") })
						}),
						jsx(ui.SettingsRow, {
							icon: jsx(ui.Icons.File, {}),
							title: t("licenseTitle"),
							desc: LICENSE.name,
							onClick: () => setLicenseOpen(true)
						}),
						jsx(ui.SettingsRow, {
							icon: jsx(ui.Icons.Heart, {}),
							title: t("creditsTitle"),
							desc: [creditsBefore, HARNESS.name, creditsAfter ?? ""].join(""),
							onClick: () => setCreditsOpen(true)
						})
					] })
				]
			});
		}
		//#endregion
		//#region 开机时在后台启动
		/**
		 * 设置 → 通用里的「开机时在后台启动」（外壳 autostart.go）：Windows 写 Run 注册表、macOS 加登录项，
		 * 开机后 Qiao 不开窗口，只在托盘。状态由外壳写进 autostart.json，经 dsh-qiao-account 的
		 * `/qiao-account/v1/autostart` 读；改开关发 `qiao:autostart:on|off` 给外壳，再读回实际结果
		 * （macOS 可能要用户在系统设置里允许，那时开关回到关）。开发版、没有登录项的系统上不显示这一行。
		 */
		const AUTOSTART_NS = "settings.qiaoAutostart";
		const AUTOSTART_DICTS = {
			zh: { title: "开机启动" },
			en: { title: "Open at login" }
		};
		const AUTOSTART_URL = "/qiao-account/v1/autostart";
		/** 改开关后等外壳写回结果：每 400ms 读一次，最多 6 秒（macOS 登记登录项可能要一两秒）。 */
		const AUTOSTART_POLL_MS = 400;
		const AUTOSTART_WAIT_MS = 6000;
		async function fetchAutostart() {
			try {
				const response = await fetch(AUTOSTART_URL, { headers: { accept: "application/json" }, credentials: "same-origin" });
				const body = response.ok ? await response.json() : null;
				return body?.available === true ? { enabled: body.enabled === true } : null;
			} catch (e) {
				return null;
			}
		}
		// 这一行在 dsh 自己的「通用设置」页里：分隔线、字号贴合 dsh 的设置行（用 dsh 的令牌），开关是 qiao-ui 的。
		function AutostartRow({ t }) {
			const [state, setState] = (0, react.useState)(null);
			const [busy, setBusy] = (0, react.useState)(false);
			(0, react.useEffect)(() => {
				let cancelled = false;
				fetchAutostart().then((value) => {
					if (!cancelled) setState(value);
				});
				return () => {
					cancelled = true;
				};
			}, []);
			if (state === null) return null;
			const change = async (next) => {
				if (!postShell(`qiao:autostart:${next ? "on" : "off"}`)) return;
				setBusy(true);
				setState({ enabled: next });
				const started = Date.now();
				let value = null;
				while (Date.now() - started < AUTOSTART_WAIT_MS) {
					await new Promise((resolve) => setTimeout(resolve, AUTOSTART_POLL_MS));
					value = await fetchAutostart();
					if (value !== null && value.enabled === next) break;
				}
				if (value !== null) setState(value);
				setBusy(false);
			};
			// 设置 → 通用里的一行（settings.general.item，dsh-qiao-settings 排进卡片）：qiao-ui 的设置行 + 开关。
			return jsx(ui.SettingsRow, {
				title: t("title"),
				control: jsx(ui.Switch, {
					checked: state.enabled,
					disabled: busy,
					"aria-label": t("title"),
					onChange: (next) => void change(next)
				})
			});
		}
		//#endregion
		//#region 界面大小
		/**
		 * 设置 → 通用里的「界面大小」（外壳 uizoom.go）：整个主窗口按比例放大（文字、按钮、输入框、间距、图标一起），
		 * 用的是 WebView 自己的页面缩放（macOS 的 pageZoom、Windows 的 ZoomFactor），给觉得字小、按钮小的用户。
		 * 和 dsh 的「文字大小」（只管对话正文）各管各的，⌘+ / ⌘- 仍是 dsh 的。
		 * 档位存在外壳（localStorage 每次启动都清空），经 dsh-qiao-account 的 `/qiao-account/v1/ui-zoom` 读；
		 * 改档位发 `qiao:ui-zoom:<档位>` 给外壳，外壳存下并当场缩放。没有外壳（开发时直接开网页）时不显示这一行。
		 */
		const UI_ZOOM_NS = "settings.qiaoUIZoom";
		const UI_ZOOM_DICTS = {
			zh: { title: "界面大小", description: "整个窗口一起放大：文字、按钮、间距和图标", "level.100": "标准", "level.110": "大", "level.125": "特大" },
			en: { title: "Interface size", description: "Scale the whole window: text, buttons, spacing and icons", "level.100": "Default", "level.110": "Large", "level.125": "Larger" }
		};
		const UI_ZOOM_URL = "/qiao-account/v1/ui-zoom";
		/** 与外壳 uizoom.go 的 uiZoomLevels 一致。 */
		const UI_ZOOM_LEVELS = [100, 110, 125];
		async function fetchUIZoom() {
			try {
				const response = await fetch(UI_ZOOM_URL, { headers: { accept: "application/json" }, credentials: "same-origin" });
				const body = response.ok ? await response.json() : null;
				return body?.available === true && UI_ZOOM_LEVELS.includes(body.level) ? body.level : null;
			} catch (e) {
				return null;
			}
		}
		/**
		 * 只在桌面外壳的主窗口里显示：外壳的初始化脚本（brand.go）会设 window.__qiaoBrand。手机（__QIAO_PHONE__，
		 * 手机有自己的文字大小）和直接用浏览器打开的网页都没有它。macOS 上外壳脚本在页面加载完才跑，所以在渲染时判断。
		 */
		function inDesktopShell() {
			return typeof window !== "undefined" && window.__qiaoBrand === true && globalThis.__QIAO_PHONE__ !== true;
		}
		/**
		 * 把档位挂到根节点 data-qiao-ui-zoom（100 时摘掉），下面的 UI_ZOOM_DARWIN_CSS 靠它把顶栏跟红绿灯对齐。
		 * 插件启动时读一次（重载、换工作区后页面是新的），改档位时当场换。
		 */
		function markUIZoom(level) {
			const root = document.documentElement;
			if (level === null || level === 100) root.removeAttribute("data-qiao-ui-zoom");
			else root.setAttribute("data-qiao-ui-zoom", String(level));
		}
		/**
		 * macOS 的红绿灯是 AppKit 摆的原生按钮，不跟页面缩放。整页放大后，顶栏上和它们同一行的东西（展开时侧栏顶上的开关、
		 * 收起时的那组按钮、卡片顶上的净空）按 CSS 像素算的位置都跟着放大，就和红绿灯错开了。不缩放时它们的竖直中心都在
		 * 窗口顶下 27pt（侧栏开关：顶条 52px 去掉 2px 底边距的一半 25，加上面挪的 2px；那组按钮：top 11 加 28px 高的一半，
		 * 再加 2px）。这里按档位把它们挪回 27pt，按钮本身仍跟着放大：
		 * - 竖直：位移改成 27/z − 25 px（缩放后正好 27pt）；那组按钮用 top 11 和自身高度的一半算，不假定高度；
		 * - 水平：那组按钮离窗口左边 88pt 不变（88/z px），收起时给它留的宽度 160 = 88 + 72，只有 88 那段换算；
		 * - 卡片顶上的净空（Qiao 设成 42，加 6px 外边距）保持中心 27pt：54/z − 12 px。
		 * 全屏时没有红绿灯，不改。
		 */
		const ZOOMED_DARWIN = ":root[data-platform=darwin][data-qiao-ui-zoom]:not([data-fullscreen])";
		const UI_ZOOM_DARWIN_CSS = ":root[data-qiao-ui-zoom='110']{--qiao-ui-zoom:1.1}:root[data-qiao-ui-zoom='125']{--qiao-ui-zoom:1.25}" +
			`${ZOOMED_DARWIN}{--dsh-frame-top-clearance:calc(54px / var(--qiao-ui-zoom,1) - 12px)}` +
			`${ZOOMED_DARWIN} [class*='_topStrip']>[class*='_toggle']{translate:0 calc(27px / var(--qiao-ui-zoom,1) - 25px)}` +
			`${ZOOMED_DARWIN} [class*='_leadingSeat']{left:calc(88px / var(--qiao-ui-zoom,1));translate:0 calc(13px / var(--qiao-ui-zoom,1) - 11px + (1 / var(--qiao-ui-zoom,1) - 1) * 50%)}` +
			`${ZOOMED_DARWIN} [class*='_frame']:is([data-sidebar-collapsed],[data-sidebar-drawer]){--dsh-frame-leading-clearance:calc(88px / var(--qiao-ui-zoom,1) + 72px)}` +
			`${ZOOMED_DARWIN} [data-sidebar-right-panel=fullscreen] [data-dockkit-host=dock][data-dockkit-column='0']{--dsh-dockkit-strip-inline-start:calc(88px / var(--qiao-ui-zoom,1))}`;
		function UIZoomRow({ t }) {
			const [level, setLevel] = (0, react.useState)(null);
			(0, react.useEffect)(() => {
				let cancelled = false;
				fetchUIZoom().then((value) => {
					if (!cancelled) setLevel(value);
				});
				return () => {
					cancelled = true;
				};
			}, []);
			if (level === null || !inDesktopShell()) return null;
			const change = (next) => {
				const value = Number(next);
				if (!UI_ZOOM_LEVELS.includes(value) || value === level) return;
				// 外壳收到就存下并缩放；这里直接按选中的显示（缩放后页面重排，这一行还在原处）。
				if (postShell(`qiao:ui-zoom:${value}`)) {
					setLevel(value);
					markUIZoom(value);
				}
			};
			// 设置 → 外观里的一行：qiao-ui 的设置行 + 下拉（和主题模式、文字大小同款）。
			return jsx(ui.SettingsRow, {
				title: t("title"),
				desc: t("description"),
				control: jsx(ui.Select, {
					size: "sm",
					"aria-label": t("title"),
					value: String(level),
					options: UI_ZOOM_LEVELS.map((value) => ({ value: String(value), label: t(`level.${value}`) })),
					onChange: change
				})
			});
		}
		//#endregion
		//#region 模糊与玻璃效果
		/**
		 * 设置 → 外观里的「模糊与玻璃效果」（12-03 前叫「透明效果」，外壳 backdrop.go）：Windows 11 主窗口的亚克力毛玻璃，默认开；关掉就一直是实色，省 GPU。
		 * 开着时宿主也会在窗口不在前台、用电池时自动换回实色。开关存在外壳 shell-prefs.json 的 `win-backdrop`
		 * （localStorage 每次启动都清空），经 dsh-qiao-account 的 `/qiao-account/v1/backdrop` 读；改开关发
		 * `qiao:backdrop:on|off` 给外壳，外壳存下并当场切换。只在窗口能显示毛玻璃时出现：Windows 上宿主的初始化脚本这时才装
		 * window.__qiaoBackdrop（Windows 10、手机、直接开的网页都没有）；macOS 的桌面端一直有（主窗口创建时就开了毛玻璃）。
		 * macOS 上外壳只存开关，换色由页面自己做：关着时给 html 挂 data-qiao-mac-solid（启动时读一次，拨开关时当场换）。
		 */
		const BACKDROP_NS = "settings.qiaoBackdrop";
		const BACKDROP_DICTS = {
			zh: { title: "模糊与玻璃效果" },
			en: { title: "Blur and glass effects" }
		};
		const BACKDROP_URL = "/qiao-account/v1/backdrop";
		async function fetchBackdrop() {
			try {
				const response = await fetch(BACKDROP_URL, { headers: { accept: "application/json" }, credentials: "same-origin" });
				const body = response.ok ? await response.json() : null;
				return body?.available === true ? body.enabled !== false : null;
			} catch (e) {
				return null;
			}
		}
		function macShell() {
			return inDesktopShell() && typeof document !== "undefined" && document.documentElement?.getAttribute?.("data-platform") === "darwin";
		}
		function hasBackdrop() {
			return inDesktopShell() && (typeof window.__qiaoBackdrop === "function" || macShell());
		}
		function markMacSolid(solid) {
			const root = document.documentElement;
			if (solid) root.setAttribute("data-qiao-mac-solid", "");
			else root.removeAttribute("data-qiao-mac-solid");
		}
		function BackdropRow({ t }) {
			const [enabled, setEnabled] = (0, react.useState)(null);
			(0, react.useEffect)(() => {
				if (!hasBackdrop()) return;
				let cancelled = false;
				fetchBackdrop().then((value) => {
					if (!cancelled) setEnabled(value);
				});
				return () => {
					cancelled = true;
				};
			}, []);
			if (enabled === null || !hasBackdrop()) return null;
			const change = (next) => {
				if (!postShell(`qiao:backdrop:${next ? "on" : "off"}`)) return;
				setEnabled(next);
				if (macShell()) markMacSolid(!next);
			};
			// 设置 → 外观里的一行（dsh-qiao-settings 排在界面大小后面）：qiao-ui 的设置行 + 开关，和开机启动同款。
			return jsx(ui.SettingsRow, {
				title: t("title"),
				control: jsx(ui.Switch, {
					checked: enabled,
					"aria-label": t("title"),
					onChange: (next) => change(next)
				})
			});
		}
		//#endregion
		//#region 左侧栏默认最窄
		/**
		 * 左侧栏默认用 dsh 允许的最窄宽度（用户 2026-12-01 定）。dsh 的 ui-layout 把宽度放在它登记进 'root' 的 store
		 * 里：每次启动从 280（SIDEBAR_DEFAULT）起，收起再打开也回到 280，拖动的下限是 264（SIDEBAR_MIN），宽度不存盘。
		 * ctx.layout 只有 toggleSidebar，没有设宽度的口子；ui-layout 登记的 store 是 `{ ...handle, create: () => instance }`，
		 * 所以 'root' 那条登记的 `store.create()` 拿到的就是 AppFrame 用的同一个实例。
		 * - 'sidebar' 槽是 ui-layout 在登记 'root' 的同一个 register() 里声明的，slots.inject 的回调就在那里同步跑，
		 *   React 还没画第一帧：这时改成 264，界面一开始就是 264，不会先画 280。
		 * - 收起后再打开（宽度从 0 变回 280）：store 的订阅是同步的，在 React 重画之前改回 264。
		 * 用户在这次运行里拖宽的宽度不动；窄窗口（< 1024）下 dsh 只切展开与否，宽度仍是这里设的 264。
		 * dsh 改了这些常量或 store 的登记方式时，这里什么都不做，宽度回到 dsh 的默认（compat.test.mjs 有锚点）。
		 */
		const SIDEBAR_MIN = 264;
		const SIDEBAR_DEFAULT = 280;
		/**
		 * @param slots - ctx.slots（要 'root' 已经登记）。
		 * @returns 退订函数。
		 */
		function pinSidebarWidth(slots) {
			const layout = slots.entries("root").find((entry) => typeof entry.store?.create === "function")?.store.create();
			if (typeof layout?.actions?.setSidebar !== "function" || typeof layout.getSnapshot !== "function" || typeof layout.subscribe !== "function") {
				console.warn("dsh-qiao-brand: no layout store under 'root'; sidebar keeps dsh's default width");
				return () => {};
			}
			const width = () => layout.getSnapshot()?.layoutInfo?.sidebar;
			if (width() === SIDEBAR_DEFAULT) layout.actions.setSidebar(SIDEBAR_MIN);
			let last = width();
			return layout.subscribe(() => {
				const before = last;
				last = width();
				if (before === 0 && last === SIDEBAR_DEFAULT) layout.actions.setSidebar(SIDEBAR_MIN);
			});
		}
		//#endregion
		/**
		 * 「关于 Qiao」在设置导航里的图标：圆圈里一个 i。登记到 dsh 的 `settings.section.icon`（id 与分区相同），
		 * 不登记时 dsh 画齿轮，和「通用」撞了。线条随文字颜色，尺寸由导航给。
		 */
		//#region 设置 → 商业版（只在社区版里有）：两个版本差在哪、去哪看。只有这一页，别处不弹、不提醒；点了才打开网页。
		const COMMERCIAL_NS = "qiao-commercial";
		const COMMERCIAL_DICTS = {
			zh: {
				nav: "商业版",
				lead: "你在用社区版：按 AGPL-3.0 开源，免费用。商业版多了这些：",
				"kb.title": "知识库",
				"kb.desc": "公司的资料放进去，助手干活时自己查",
				"phone.title": "手机 App",
				"phone.desc": "出门也能交代事情、看进度",
				"team.title": "团队协作",
				"team.desc": "成员共用助手、群聊和技能",
				"remote.title": "指挥另一台电脑",
				"remote.desc": "在公司让家里那台接着干，内容端到端加密",
				"cloud.title": "云电脑",
				"cloud.desc": "自己的电脑关着，也能接着干活",
				"image.title": "AI 画图",
				"image.desc": "说一句就能画图、改图",
				"private.title": "私有化部署",
				"private.desc": "装在公司自己的服务器上",
				support: "觉得 Qiao 好用的话，欢迎用商业版支持我们，让我们能继续做下去。",
				open: "看看商业版",
				openChina: "国内站"
			},
			en: {
				nav: "Commercial edition",
				lead: "You're using the community edition: open source under AGPL-3.0 and free. The commercial edition adds:",
				"kb.title": "Knowledge base",
				"kb.desc": "Put your company's documents in; assistants look things up as they work",
				"phone.title": "Phone app",
				"phone.desc": "Hand out work and check progress on the go",
				"team.title": "Teamwork",
				"team.desc": "Members share assistants, group chats and skills",
				"remote.title": "Direct another computer",
				"remote.desc": "Have the one at home carry on from the office, end-to-end encrypted",
				"cloud.title": "Cloud computer",
				"cloud.desc": "Work carries on while your own computer is off",
				"image.title": "AI images",
				"image.desc": "Create and edit pictures by asking",
				"private.title": "Self-hosted",
				"private.desc": "Runs on your company's own servers",
				support: "If you find Qiao useful, choosing the commercial edition is a great way to support us and help us keep building it.",
				open: "See the commercial edition",
				openChina: "China site"
			}
		};
		const COMMERCIAL_POINTS = [["kb", "Library"], ["phone", "Phone"], ["remote", "Laptop"], ["cloud", "Cloud"], ["image", "Image"], ["team", "Users"], ["private", "Database"]];
		function CommercialSection({ t }) {
			const open = (url) => window.open(url, "_blank", "noreferrer");
			return jsxs("section", { className: "qiao-commercial", "aria-label": t("nav"), children: [
				jsx("p", { children: t("lead") }),
				jsx(ui.FeatureGrid, { columns: 2, children: COMMERCIAL_POINTS.map(([id, icon]) => jsx(ui.Feature, { icon: jsx(ui.Icons[icon], {}), title: t(`${id}.title`), children: t(`${id}.desc`) }, id)) }),
				jsx("p", { children: t("support") }),
				jsxs(ui.ButtonGroup, { children: [
					jsx(ui.Button, { variant: "primary", onClick: () => open(WEBSITE_URL), children: t("open") }),
					jsx(ui.Button, { onClick: () => open(WEBSITE_FALLBACK_URL), children: t("openChina") })
				] })
			] });
		}
		//#region 设置 → 社区（只在社区版里有）：交流群的二维码。图内联在这里，打开这一页不联网；加群或换图改 COMMUNITY_GROUPS。
		const COMMUNITY_NS = "qiao-community";
		const COMMUNITY_DICTS = {
			zh: {
				nav: "社区",
				lead: "用得不顺、想要新功能，或者想看看别人怎么用，都可以进群聊。",
				"feishu.title": "飞书交流群",
				"feishu.alt": "Qiao bot 交流群的飞书群二维码",
				"wechat.title": "微信讨论群",
				"wechat.alt": "加微信好友的二维码",
				"wechat.note": "扫码加这个微信，备注「Qiao」，拉你进群。"
			},
			en: {
				nav: "Community",
				lead: "Stuck, want a feature, or curious how others use Qiao? Join the group.",
				"feishu.title": "Feishu group",
				"feishu.alt": "QR code for the Qiao bot group on Feishu",
				"wechat.title": "WeChat group",
				"wechat.alt": "QR code for adding us on WeChat",
				"wechat.note": "Scan to add this WeChat account with the note “Qiao”, and we'll invite you to the group."
			}
		};
		const COMMUNITY_GROUPS = [{ id: "feishu", qr: "data:image/webp;base64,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" }, { id: "wechat", note: true, qr: "data:image/png;base64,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at3lK57iyNimoF/+8pfaHaAbbrih+Pvf/x7C4h//+If429/+FkpXExByZMstt1STKud77723NuQFngAef/zxkBzCWg0YMCCUribAdcMxxxyjJlXOzz77bDFlypRQukyI04n7Jow23XRTccUVV8is/OO9994rrr76av86eAKdkMPnmyCZdMbZizAkCM+lI+ADnIpAt99+u7jxxhu1plx77bVigw020PKkcZNGFoFwbWi3FJUjjSw5jzojsO6661ZCwG2yySal+rw9cOBAQQ5UY9GJ698Iu4fxE201jvbYYw9BE4PQbYoWIxDeL46g87777hOrrrpqiMU0HnXs2FHceeedITmEiaJoN6F0NYFeCAiKpqMmJTqnCZQ48MADtRghfBfergfpz3/+s6BJSjDZvwZGDz/8sGjVqpWfJk9MGJETeXHzzTdL9lSOKOfChQtj84prRwg3SZEetBiRc2BBjuRj8y7KjaaasBUFdLaDEWAEGAFGgBFgBBgBFwSaYg2bCyDMywgwAowAI8AIMAKMQNEQYO+KFjVC69jE888/r+Xs06ePWHPNNUM8+AxGa+JC6WrCUUcdpV5WzvGqm9YdhNLVBAouLyjupJqU2/nMmTPFSy+9pNW/1157RXpgv+WWW7RyuBmFkVFIw/Doo48KWgOk4Uhfp1YZ32QEGhQBjGMYz3SUdv/W6Wqke/hsfNddd2mLtPHGGwsKVh/iefbZZwWWlegIy0mWW245HUtm91BOlFdHUe2I1oeLe+65RydWWaqzzTbbaHkKcbPuq+RKrgAL46nBGxcu0vq1UEkvu+wyjxq7Ufass84KydoEgO/WrVsqwXVDyh0TaF2B1717d2M5t95661DOF198sVGOOop33nnnhWRrTcDi0tVWW82od//9969VBcsxAowAIXDbbbd5NoHRsaicyR2BXXbZxTiOde7c2XvjjTeqMn/55Ze9tdZayyjbu3fvKrm8Lmh9tIfNNvgt0P39/ve/D5mIjQg6Gdzr2rWr984774Rki5aAhXhMGgRoIaOxsmVjoIWWfk606N+zlQXfuHHjfFnaom+tE7J5k205gRMmv5ImTZpkXU7Ijh8/XoomOrrYO3To0ES6WJgRaFYEaKOBU/+mcGrNClVN5cbOefnbYzoGfydcxsD+/fvXZF9aQtOnT7cuJ3AYM2aMrxoeGEzYyPtBjPxMCnTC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8oadsHFnKmuTjLc770l4Hvq5Hce3hzTuML5poNiceeQxHjQn0lxqiUDDTti4M8kqjj+W7ccqb3vz0M/tOL79pnGH8U0DxcbIw7V/u/I3BkpcijwRaNgJG3cmc7Mq249V3vbmrd9co8zBCDACtSLg2r9d+Wu1i+UYAYlAw07YuDPJKm6cY96T8Lz1N05NckkYgfIjwONB+euwbCVo2Akbd6biN0V4w954442tDN1ggw2qAgKTbyArOTClFYILwYFbt25tpRce2NOgbt26CZTdhsjvmgCmkg477DB5ajwOHDjQyGPDQM5ZrYNF77777jZZ1pUHkTBsCREhykrBtqErBwJhr7766jqWut/r06ePtQ6T133bjDbddFPRqVMnK/atttpKtG3b1oq3iEwumKn91KVtbLfddmLllVcuYvHLaxO9iSo0EbJOjvokP0c6MFcrhQ6pCVtgnEakA1gID/s0udbagftRTipvueUWo9wJJ5zgIVpAWvTiiy8a7YW39M8//zwtld7bb79t1AmM3nnnnZDOa6+91ih7yimneEuXLg3J1powdepUo86ddtrJmzdvXq0qUpUbNWqUth2hvVNM4tJ7bZ85c6axXmgS4r3//vup4ltrZpMnTzbWy1577eUtXLiwVhUhuddee82IEU3qvA8//DAkW6YERIoBdvL3MuqIMQV1EKQZM2YYMeratWupI4MEy1yU64aNJUqRDsTNN99M7bA2ojBEgrzMCwr3U1sGdZZCnLaDDjooUaxU5EFhaGqyNM1YojUZwEKMACPACDACjEATIdCwn0RpRpyoGo855pjCTtZQMAoBJPbff3/x73//O1E5WZgRYAQYAUaAEWAEio9Aw07Y6HVuzehPnDhRjBs3rmb5rASfffZZce+992aljvUwAowAI8AIMAKMQE4INOyELckbtsMPPzyn6nBXizdttVKSSW2tOoNytK5GtGjRQsCWuD/cf/3114Oi4vrrr4+VQV6QO/bYYwWtYQvJZp0AG7BoPa6M0t7rrrsua9Mi9c2dO1f07NnTaC8eGopAtK7G2I5WXHFFQWshQ+b+9a9/1ZYTdXPqqaeKZcuWVclSYGvRvXt3rSza4PPPP18lh4snnnjCaO/Pfvaz0Bv0r776SvTv39+o86677grpfOWVV4w627VrJ2gtZEj2T3/6k1H2zDPPDMnlkbBo0SLRt29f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" }];
		function CommunitySection({ t }) {
			return jsxs("section", { className: "qiao-community", "aria-label": t("nav"), children: [
				jsx("p", { children: t("lead") }),
				jsx("div", { className: "qiao-community-groups", children: COMMUNITY_GROUPS.map(({ id, qr, note }) => jsxs("figure", { children: [
					jsx("figcaption", { children: t(`${id}.title`) }),
					jsx("img", { src: qr, alt: t(`${id}.alt`), draggable: false }),
					note ? jsx("p", { children: t(`${id}.note`) }) : null
				] }, id)) })
			] });
		}
		const COMMUNITY_CSS = ".qiao-community{display:flex;flex-direction:column;gap:var(--qu-s-4)}.qiao-community>p{margin:0;color:var(--qu-muted);font-size:var(--qu-fs-md);line-height:1.6}.qiao-community-groups{display:flex;flex-wrap:wrap;gap:var(--qu-s-4)}.qiao-community figure{margin:0;width:min(280px,100%)}.qiao-community figcaption{margin-bottom:8px;color:var(--qu-fg);font-size:var(--qu-fs-md);font-weight:var(--qu-fw-semibold)}.qiao-community figure p{margin:8px 0 0;color:var(--qu-muted);font-size:var(--qu-fs-md);line-height:1.6}.qiao-community img{display:block;width:100%;height:auto;border:1px solid var(--qu-border);border-radius:var(--qu-r-xl)}";
		//#endregion
		const COMMERCIAL_CSS = ".qiao-commercial{display:flex;flex-direction:column;gap:var(--qu-s-4)}.qiao-commercial>p{margin:0;color:var(--qu-muted);font-size:var(--qu-fs-md);line-height:1.6;user-select:text}";
		//#endregion
		function AboutNavIcon({ size }) {
			return jsxs("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, children: [
				jsx("circle", { cx: 12, cy: 12, r: 9 }),
				jsx("path", { d: "M12 11v5.5" }),
				jsx("path", { d: "M12 7.6v.01", strokeWidth: 2.2 })
			] });
		}
		/** Required services: the locale runtime (dsh-client-locale) and the UI slot registry. */
		const inject = ["locale", "slots"];
		/**
		 * 1) 包住文案运行时的 `lookup`（查字典模板）与 `resolveText`（插件包的多语言文本）做品牌替换。改的是
		 *    模板，不是 `translate` 的结果：模板里的 `{title}` 等参数会代入会话名之类的用户内容，那些不能改。
		 *    运行时是 dsh-client-locale 的 LocaleRuntime 实例，`bind(ns)` 出来的 t 每次都经 `this.translate`
		 *    → `this.lookup`，所以包原型上的方法就覆盖了已经拿到 t 的界面；注册本插件的字典会让已渲染的界面
		 *    刷新一次。dsh 升级改了这两个方法时，替换失效、界面显示原文，不会报错。
		 * 2) 在设置里加「关于 Qiao」分区，排在最后。
		 * 3) 左侧栏起始和收起再打开都用最窄的 264px（pinSidebarWidth）。
		 * @param ctx - client cordis context.
		 */

		//#region dsh 自带的两页换新页头（自动化任务、插件）
		/**
		 * 自动化任务页（dsh-client-ui-schedule）和插件页（ui-plugin-manager 的已安装列表）是 dsh 画的，没有可注册的页头位置。
		 * 这里在它们的 DOM 里插几个空的挂载点，由挂在 shell.overlay 的 DshPageHeads 经 portal 画 qiao-ui 的 HeroHeader（插图 PageArt）、
		 * Tabs（pill）、IconButton、SearchInput；dsh 的节点和按钮都不动：
		 *  - 自动化任务：内容区最前面插大标题和插图；dsh 的标题藏起来，「新建」分体按钮、状态筛选、搜索框、列表照旧，
		 *    用 CSS grid 排成「筛选 | 搜索 + 新建」一行；空状态改成虚线框。
		 *  - 插件：页面主体最前面插大标题（「‹ 扩展」那一行就是顶上那一行）；dsh 页头里的标题、说明藏起来，
		 *    换成按分组的胶囊、刷新和搜索框（按卡片文字筛），「添加插件」分体按钮照旧。页头吸顶、收起的动画照旧是 dsh 的。
		 * 都靠 dsh 的类名后缀和 data 属性（data-testid=task-manager-page、data-plugin-panel / body / bar / toolbar / group / item），
		 * 升级运行时要核对。dsh 重画把节点挤掉就再插回去；离开那一页（插件页进到某个插件的详情）就撤掉。
		 */
		const PAGE_NS = "qiaoBrandPages";
		const PAGE_DICTS = {
			zh: {
				"auto.lead": "定时交给",
				"auto.tail": "到点开工，做完告诉你",
				"plug.lead": "随手装上",
				"plug.tail": "用得着就装，不用就关",
				"plug.all": "全部",
				"plug.search": "搜索插件",
				"plug.refresh": "刷新"
			},
			en: {
				"auto.lead": "Hand it to",
				"auto.tail": "Starts on time, tells you when done",
				"plug.lead": "Add",
				"plug.tail": "Turn on what you need, off what you don't",
				"plug.all": "All",
				"plug.search": "Search plugins",
				"plug.refresh": "Refresh"
			}
		};
		// 页头强调色：各页都跟主题主色走（用户 12-02 定），HeroHeader 不给 accent 就是主题色。
		const lineIcon = (children) => () => jsx("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, children });
		const ClockIcon = lineIcon([jsx("circle", { cx: 12, cy: 12, r: 8 }, "c"), jsx("path", { d: "M12 7.5V12l3 2" }, "h")]);
		const PlugIcon = lineIcon(jsx("path", { d: "M9 3.5v4M15 3.5v4M6.5 7.5h11v3a5.5 5.5 0 0 1-11 0zM12 16v4.5" }));
		function el(tag, attrs = {}, html = "") {
			const node = document.createElement(tag);
			for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
			if (html) node.innerHTML = html;
			return node;
		}
		/**
		 * 两页的挂载点（dsh 的 DOM 里插的空节点）：`{ auto: { host, name }, plugTop: { host, name }, plugBar: { host, groups, signature } }`，
		 * 没在那一页时为 null。DshPageHeads 订阅它，经 portal 把组件画进去；页名用 dsh 页面自己的标题文字，换语言跟着走。
		 */
		let pageHeads = { auto: null, plugTop: null, plugBar: null };
		const headListeners = new Set();
		function setHead(key, value) {
			const prev = pageHeads[key];
			if (prev === value || prev !== null && value !== null && Object.keys(value).every((k) => prev[k] === value[k])) return;
			pageHeads = { ...pageHeads, [key]: value };
			for (const listener of headListeners) listener();
		}
		function subscribeHeads(listener) {
			headListeners.add(listener);
			return () => headListeners.delete(listener);
		}
		const sameText = (node, text) => node?.dataset.qiaoText === text;
		function decorateSchedules() {
			const page = document.querySelector("section[data-testid='task-manager-page']");
			const content = page?.querySelector("[class*='_pageContent']") ?? null;
			if (content === null) {
				setHead("auto", null);
				return;
			}
			// dsh 叫「自动化任务」，Qiao 叫「定时任务」（侧栏入口同名，见 installSchedulesEntry）
			const name = (content.querySelector("[class*='_pageHeading'] h1")?.textContent?.trim() ?? "").replace("自动化任务", "定时任务").replace(/^Automation tasks$/i, "Scheduled tasks");
			content.dataset.qiaoPage = "schedules";
			let top = content.querySelector(":scope > .qph-dsh-top");
			if (top !== null && !sameText(top, name)) {
				top.remove();
				top = null;
			}
			if (top === null) {
				top = el("div", { class: "qph-dsh-top", "data-window-drag": "true" });
				top.dataset.qiaoText = name;
				top.append(el("div", { class: "qph-tools" }), el("div", { class: "qph-dsh-hero" }));
			}
			if (content.firstChild !== top) content.insertBefore(top, content.firstChild);
			setHead("auto", { host: top.querySelector(":scope > .qph-dsh-hero"), name });
		}
		/** 插件页的筛选和搜索：按分组（data-plugin-group）和卡片文字给 dsh 的节点打 data-qiao-hide，CSS 藏起来。 */
		const pluginView = { group: "all", query: "" };
		/** 胶囊那一行 → 跟着 dsh 工具栏位置的 observer；那一行撤掉时断开。 */
		const barFollowers = new Map();
		function dropBar(bar) {
			barFollowers.get(bar)?.disconnect();
			barFollowers.delete(bar);
			bar.remove();
		}
		function applyPluginFilter(panel) {
			const words = pluginView.query.toLowerCase().split(/\s+/).filter(Boolean);
			for (const group of panel.querySelectorAll("section[data-plugin-group]")) {
				let shown = 0;
				for (const item of group.querySelectorAll("li[data-plugin-item]")) {
					const text = item.textContent.toLowerCase();
					const hit = words.every((word) => text.includes(word));
					if (hit) shown++;
					if (hit) item.removeAttribute("data-qiao-hide");
					else if (!item.hasAttribute("data-qiao-hide")) item.setAttribute("data-qiao-hide", "");
				}
				const keep = (pluginView.group === "all" || pluginView.group === group.dataset.pluginGroup) && (words.length === 0 || shown > 0);
				if (keep) group.removeAttribute("data-qiao-hide");
				else if (!group.hasAttribute("data-qiao-hide")) group.setAttribute("data-qiao-hide", "");
			}
		}
		function clearPlugins(section) {
			for (const node of document.querySelectorAll(".qph-dsh-top[data-qiao-for=plugins]")) node.remove();
			for (const node of document.querySelectorAll(".qph-dsh-bar[data-qiao-for=plugins]")) dropBar(node);
			for (const node of document.querySelectorAll("[data-qiao-hide]")) node.removeAttribute("data-qiao-hide");
			if (section) delete section.dataset.qiaoPage;
			setHead("plugTop", null);
			setHead("plugBar", null);
			pluginView.group = "all";
			pluginView.query = "";
		}
		function decoratePlugins() {
			// dsh 重画页头时旧的那一行跟着被丢掉：断开它的 observer。
			for (const old of [...barFollowers.keys()]) if (!old.isConnected) dropBar(old);
			const section = document.querySelector("section[data-plugin-panel]");
			const panel = section?.querySelector("[class*='_installedPanel']") ?? null;
			const body = section?.querySelector("[data-plugin-body]") ?? null;
			const head = section?.querySelector("[data-plugin-bar] header") ?? null;
			// 只在已安装列表那一层；进到某个插件、实验性插件等子页时撤掉。
			if (panel === null || body === null || head === null) {
				if (document.querySelector(".qph-dsh-top[data-qiao-for=plugins]") !== null) clearPlugins(section);
				return;
			}
			section.dataset.qiaoPage = "plugins";
			const name = head.querySelector("h1")?.textContent?.trim() ?? "";
			let top = body.querySelector(":scope > .qph-dsh-top");
			if (top !== null && !sameText(top, name)) {
				top.remove();
				top = null;
			}
			if (top === null) {
				top = el("div", { class: "qph-dsh-top", "data-qiao-for": "plugins", "data-window-drag": "true" });
				top.dataset.qiaoText = name;
				top.append(el("div", { class: "qph-dsh-hero" }));
			}
			// 有「‹ 扩展」那一行（dsh-qiao-extensions 插的 .qex-crumb-host）时它就是顶上那一行；没有时补一行空的工具行，起始高度和别的页一样。
			const crumb = section.querySelector(":scope > .qex-crumb-host");
			const tools = top.querySelector(":scope > .qph-tools");
			if (crumb !== null) tools?.remove();
			else if (tools === null) top.insertBefore(el("div", { class: "qph-tools" }), top.firstChild);
			const bar = head.querySelector(":scope > .qph-dsh-bar");
			if (body.firstChild !== top) body.insertBefore(top, body.firstChild);
			setHead("plugTop", { host: top.querySelector(":scope > .qph-dsh-hero"), name });
			// 胶囊：全部 + 每个分组（标题用 dsh 的分组标题），带卡片数。分组变了就重画。
			const groups = [...panel.querySelectorAll("section[data-plugin-group]")].map((group) => ({
				id: group.dataset.pluginGroup,
				label: group.querySelector("[class*='_groupTitle']")?.textContent?.trim() || group.dataset.pluginGroup,
				count: group.querySelectorAll("li[data-plugin-item]").length
			}));
			const signature = JSON.stringify(groups);
			if (bar === null || bar.dataset.qiaoGroups !== signature) {
				if (bar !== null) dropBar(bar);
				if (!groups.some((group) => group.id === pluginView.group)) pluginView.group = "all";
				const next = el("div", { class: "qph-dsh-bar", "data-qiao-for": "plugins" });
				next.dataset.qiaoGroups = signature;
				// 胶囊、刷新、搜索由 DshPageHeads 画进这一行（PluginBar）。
				head.insertBefore(next, head.firstChild);
				setHead("plugBar", { host: next, groups, signature });
				// 跟着 dsh 工具栏走：同一个 top（--plugin-part-y）、同一个 translate（吸顶收起时变），右边让出工具栏的宽度。
				// dsh 的「已安装 / 市场」标签吸顶收起（或页头窄）时会挪到工具栏同一行的最左边：那时左边也让出它的位置。
				const toolbar = head.querySelector("[data-plugin-toolbar]");
				const pageBar = head.closest("[data-plugin-bar]");
				if (toolbar !== null) {
					const sync = () => {
						next.style.top = toolbar.style.getPropertyValue("--plugin-part-y") || "";
						next.style.translate = toolbar.style.translate || "";
						const width = parseFloat(toolbar.style.getPropertyValue("--plugin-part-width")) || toolbar.offsetWidth;
						next.style.right = `${Math.ceil(width) + 16}px`;
						const tabs = pageBar?.querySelector("[data-plugin-header-part=tabs]") ?? null;
						let left = 0;
						if (tabs !== null && tabs.offsetWidth > 0) {
							const tab = tabs.getBoundingClientRect();
							const bar = toolbar.getBoundingClientRect();
							if (Math.abs(tab.top + tab.height / 2 - (bar.top + bar.height / 2)) < bar.height) left = Math.ceil(tab.right - head.getBoundingClientRect().left) + 12;
						}
						// 页头很窄时 dsh 把工具栏挪到左边（只剩图标）：这一行改成从工具栏右边开始、一直到最右。
						const box = head.getBoundingClientRect();
						const bar = toolbar.getBoundingClientRect();
						if (bar.width > 0 && bar.left - box.left < box.width / 2) {
							left = Math.max(left, Math.ceil(bar.right - box.left) + 12);
							next.style.right = "0px";
						}
						next.style.left = `${left}px`;
						};
					sync();
					const onToolbar = new MutationObserver(sync);
					onToolbar.observe(toolbar, { attributes: true, attributeFilter: ["style"] });
					const onBar = new MutationObserver(sync);
					if (pageBar !== null) onBar.observe(pageBar, { attributes: true, attributeFilter: ["data-compact", "data-natural"] });
					const onSize = typeof ResizeObserver === "function" ? new ResizeObserver(sync) : null;
					onSize?.observe(head);
					barFollowers.set(next, { disconnect: () => { onToolbar.disconnect(); onBar.disconnect(); onSize?.disconnect(); } });
				}
				}
			applyPluginFilter(panel);
		}
		/** 插件页当前的已安装列表（dsh 重画时会换节点，每次现找）。 */
		function pluginPanel() {
			return document.querySelector("section[data-plugin-panel] [class*='_installedPanel']");
		}
		/** 插件页页头下面那一行：分组胶囊（qiao-ui Tabs pill，带卡片数）、刷新（点 dsh 自己藏起来的「刷新」）、搜索（按卡片文字筛，Esc 清空）。 */
		function PluginBar({ t, groups }) {
			const [group, setGroup] = (0, react.useState)(pluginView.group);
			const [query, setQuery] = (0, react.useState)(pluginView.query);
			const filter = (patch) => {
				Object.assign(pluginView, patch);
				const panel = pluginPanel();
				if (panel !== null) applyPluginFilter(panel);
			};
			const search = (value) => {
				setQuery(value);
				filter({ query: value });
			};
			return jsxs(react.Fragment, { children: [
				jsx(ui.Tabs, {
					items: [{ value: "all", label: t("plug.all") }, ...groups.map((item) => ({ value: item.id, label: item.label, count: item.count }))],
					value: group,
					onChange: (value) => {
						setGroup(value);
						filter({ group: value });
					}
				}),
				jsxs("div", { className: "qph-actions", children: [
					jsx(ui.IconButton, {
						label: t("plug.refresh"),
						icon: jsx(ui.Icons.Refresh, {}),
						onClick: () => document.querySelector("section[data-plugin-panel] [data-plugin-toolbar]>button")?.click()
					}),
					jsx(ui.SearchInput, {
						value: query,
						placeholder: t("plug.search"),
						"aria-label": t("plug.search"),
						"data-window-drag-recall": "",
						onValueChange: search,
						onKeyDown: (event) => {
							if (event.key !== "Escape" || query === "") return;
							event.preventDefault();
							search("");
						}
					})
				] })
			] });
		}
		/** 挂在 shell.overlay：把两页的页头经 portal 画进 decorateSchedules / decoratePlugins 插的挂载点。 */
		function DshPageHeads({ t }) {
			const heads = (0, react.useSyncExternalStore)(subscribeHeads, () => pageHeads);
			if (typeof reactDom?.createPortal !== "function") return null;
			const out = [];
			if (heads.auto?.host) out.push(reactDom.createPortal(jsx(ui.HeroHeader, { lead: t("auto.lead"), title: heads.auto.name, tail: t("auto.tail"), icon: jsx(ClockIcon, {}), art: "auto" }), heads.auto.host, "auto"));
			if (heads.plugTop?.host) out.push(reactDom.createPortal(jsx(ui.HeroHeader, { lead: t("plug.lead"), title: heads.plugTop.name, tail: t("plug.tail"), icon: jsx(PlugIcon, {}), art: "plug" }), heads.plugTop.host, "plugTop"));
			// 分组变了这一行会整个重建（新的挂载点），key 跟着换，胶囊和搜索从 pluginView 重新取初值。
			if (heads.plugBar?.host) out.push(reactDom.createPortal(jsx(PluginBar, { t, groups: heads.plugBar.groups }, heads.plugBar.signature), heads.plugBar.host, "plugBar"));
			return out;
		}
		/** 盯着页面：dsh 换页、重画时补上；同一帧里多次变化只做一次。返回撤销函数。 */
		/** 五页里宿主 Button 画的按钮：只有一个图标加一行文字的打上 data-qiao-btn（统一大小用），别的（列表行、只有图标的）拿掉。 */
		const BUTTON_SCOPES = ".qex-page,.qkb-page,.qbt-team-desk,section[data-testid=task-manager-page],section[data-qiao-page=plugins]";
		function markTextButtons() {
			for (const scope of document.querySelectorAll(BUTTON_SCOPES)) {
				for (const button of scope.querySelectorAll("button[class*='_button_']")) {
					// 子元素只能是图标（宿主的 _icon_ 包装，或直接放的 svg，如知识库「上传 ▾」后面的小箭头）或只装文字的 span（如插件页的「添加插件」标签）；
					// 列表行里有 div 之类的块。
					const plain = button.textContent.trim() !== "" && [...button.children].every((child) => child.tagName.toLowerCase() === "svg" || /_icon_/.test(child.className?.baseVal ?? child.className ?? "") || (child.tagName === "SPAN" && child.children.length === 0));
					if (plain) {
						if (!button.hasAttribute("data-qiao-btn")) button.setAttribute("data-qiao-btn", "");
					} else if (button.hasAttribute("data-qiao-btn")) button.removeAttribute("data-qiao-btn");
				}
			}
		}
		function watchDshPages() {
			let frame = 0;
			const run = () => {
				frame = 0;
				try {
					markTextButtons();
					decorateSchedules();
					decoratePlugins();
				} catch (error) {
					console.warn("dsh-qiao-brand: page header", error);
				}
			};
			const schedule = () => {
				if (frame === 0) frame = requestAnimationFrame(run);
			};
			const observer = new MutationObserver((records) => {
				if (!quietOnly(records)) schedule();
			});
			observer.observe(document.body, { childList: true, subtree: true });
			schedule();
			return () => {
				observer.disconnect();
				if (frame !== 0) cancelAnimationFrame(frame);
				for (const node of document.querySelectorAll(".qph-dsh-top")) node.remove();
				for (const node of document.querySelectorAll(".qph-dsh-bar")) dropBar(node);
				clearPlugins(document.querySelector("section[data-plugin-panel]"));
				for (const node of document.querySelectorAll("[data-qiao-page]")) delete node.dataset.qiaoPage;
				for (const key of Object.keys(pageHeads)) setHead(key, null);
			};
		}
		/** 自动化任务页 dsh 画的筛选和任务行：只认结构（筛选那排的按钮、列表 ul > li > button 里的图标、文字块），样子全取 qiao-ui。 */
		const SCHEDULE_TABS = "[data-qiao-page=schedules] [class*='_filterTabs']";
		const SCHEDULE_TAB = `${SCHEDULE_TABS}>button`;
		const SCHEDULE_LIST = "[data-qiao-page=schedules] ul[class*='_listRows']";
		const SCHEDULE_ROW = `${SCHEDULE_LIST}>li>button`;
		/** 任务列表是卡片列表：外面一圈边框、行间分隔线、每行右边一个箭头（qiao-ui 的 ChevronRight 当遮罩画），同知识库的 qkb-framed。 */
		const SCHEDULE_CHEV = typeof ui.dom?.iconMask === "function" ? ui.dom.iconMask("ChevronRight") : "";
		const SCHEDULE_CARD_CSS =
			`${SCHEDULE_LIST}{gap:0;border:1px solid var(--qu-border);border-radius:var(--qu-r-lg);overflow:hidden;background:var(--qu-surface)}` +
			`${SCHEDULE_LIST}>li+li{border-top:1px solid var(--qu-border)}` +
			`${SCHEDULE_ROW}{border-radius:0;padding-top:12px;padding-bottom:12px;padding-right:36px;position:relative}` +
			(SCHEDULE_CHEV ? `${SCHEDULE_ROW}::after{content:"";position:absolute;right:12px;top:50%;width:16px;height:16px;margin-top:-8px;background:var(--qu-subtle);-webkit-mask:${SCHEDULE_CHEV} center/16px no-repeat;mask:${SCHEDULE_CHEV} center/16px no-repeat}` : "");
		const SCHEDULE_ROW_TITLE = `${SCHEDULE_ROW}>span>span:first-child`;
		const SCHEDULE_ROW_DESC = `${SCHEDULE_ROW}>span>span:nth-child(2)`;
		const SCHEDULE_SKIN_CSS = typeof ui.skin?.css !== "function" ? "" :
			// 筛选：和其他页一样的下划线 Tabs（qiao-ui 默认样子）。
			ui.skin.css("tabs", SCHEDULE_TABS) +
			ui.skin.css("tab", SCHEDULE_TAB) +
			ui.skin.css("tab", `${SCHEDULE_TAB}[aria-pressed="true"]`, { base: false, selected: true }) +
			ui.skin.css("list", SCHEDULE_LIST) +
			ui.skin.css("list-item", SCHEDULE_ROW, { clickable: true, wrap: true }) +
			ui.skin.css("list-item", `${SCHEDULE_ROW}[aria-expanded="true"]`, { base: false, selected: true }) +
			ui.skin.css("list-item-icon", `${SCHEDULE_ROW}>svg`, { wrap: true }) +
			ui.skin.css("list-item-text", `${SCHEDULE_ROW}>span`) +
			ui.skin.css("list-item-title", SCHEDULE_ROW_TITLE) +
			ui.skin.css("list-item-desc", SCHEDULE_ROW_DESC, { wrap: true }) +
			// 只清掉 dsh 自带、qiao-ui 那份规则不写的：标题的字重行高、说明的块级和上边距、说明里每段自己的字号行高
			`${SCHEDULE_ROW_TITLE}{font-weight:inherit;line-height:inherit}` +
			`${SCHEDULE_ROW_DESC}{display:block;margin:0;line-height:inherit}` +
			`${SCHEDULE_ROW_DESC}>span{font-size:inherit;line-height:inherit}`;
		/**
		 * sidebar.brand.mark（侧栏，收起和展开两处）、conversation.hero.brand.mark（新会话页标题前）的占位，不画东西：
		 * 标由 brand.go 画在外层的 ::before 上。
		 */
		function BrandMarkSpace() {
			return null;
		}
		const DSH_PAGES_CSS = "[data-qiao-hide]{display:none!important}" +
		// dsh 这两页没声明容器：给滚动层声明一个，页头样式里按宽度换行、藏插图的 @container 才生效（不加在 section 上，免得它成为 fixed 元素的包含块）。
		"section[data-testid=task-manager-page] [class*='_pageScroll'],section[data-qiao-page=plugins]>[data-plugin-body],.qbt-team-desk .qbt-scroll{container-type:inline-size}" +
		// 滚动条的位置一直留着（扩展、知识库页本来就是）：有没有滚动条内容都一样宽，切页时不会左右挪。
		"section[data-testid=task-manager-page] [class*='_pageScroll'],section[data-qiao-page=plugins]>[data-plugin-body],.qbt-team-desk .qbt-scroll{scrollbar-gutter:stable}" +
		// Qiao 的 WebKit 在「总是显示滚动条」时没按 scrollbar-gutter 留位置，团队设置切 tab 时头部还是左右跳：
		// 改成一直有滚动条（overflow-y:scroll）。浮动滚动条本来就不占宽度，看不出区别。
		"section[data-testid=task-manager-page] [class*='_pageScroll'],section[data-qiao-page=plugins]>[data-plugin-body],.qbt-team-desk .qbt-scroll{overflow-y:scroll!important}" +
		// 插件页吸顶的那一条：dsh 的标题位置被藏起来后是透明的，滚上去的内容会从里面露出来，给它底色。
		"section[data-qiao-page=plugins] [data-plugin-bar]{background:var(--dsw-alias-bg-base)}" +
			// 自动化任务：内容区 960 宽；dsh 的标题藏起来（「新建」分体按钮留着），筛选、搜索、新建排成一行，列表在下面。
			// dsh 0.3.0 起内容区 min-height:100%（撑满滚动层）：行从顶上排，多出来的高度留在最下面，不摊到各行之间。
			"[data-qiao-page=schedules]{display:grid!important;grid-template-columns:minmax(0,1fr) auto auto;column-gap:8px;align-items:center;align-content:start;box-sizing:border-box!important;margin-left:auto!important;margin-right:auto!important;max-width:calc(960px + 2 * clamp(24px,4vw,48px))!important;padding-left:clamp(24px,4vw,48px)!important;padding-right:clamp(24px,4vw,48px)!important}" +
			"[data-qiao-page=schedules]>.qph-dsh-top{grid-column:1/-1;grid-row:1}" +
			// 运行记录：「查看会话」按钮比时间那行高，把时间挤下去、和左边的钟表图标错开（用户 12-03）。标题行定成一行字高，
			// 按钮在里面上下居中溢出（不占高度），钟表图标对着这一行的中线（正文上内边距 2 + 半行 11 − 半个图标 8 = 5）。
			"section[data-testid=task-manager-page] [class*='_deliveryHead']{height:22px}" +
			"section[data-testid=task-manager-page] [class*='_deliveryGlyph']{margin-top:5px!important}" +
			"[data-qiao-page=schedules]>[class*='_pageHeading']{display:contents}" +
			"[data-qiao-page=schedules]>[class*='_pageHeading']>h1{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}" +
			"[data-qiao-page=schedules]>[class*='_pageHeading']>[class*='_creationActions']{grid-column:3;grid-row:2;margin:0}" +
			"[data-qiao-page=schedules]>[class*='_filters']{grid-column:1;grid-row:2;margin:26px 0 18px;padding:0!important}" +
			"[data-qiao-page=schedules]>[class*='_pageHeading']>[class*='_creationActions'],[data-qiao-page=schedules]>[class*='_searchTools']{margin-top:26px;margin-bottom:18px}" +
			"[data-qiao-page=schedules]>[class*='_searchTools']{grid-column:2;grid-row:2;width:260px;margin-left:auto}" +
			// dsh 的搜索框：边框和圆角画在外层，改成 32 高、8 圆角（接近 qiao-ui 的 SearchInput）。
			"[data-qiao-page=schedules] [class*='_searchField']{box-sizing:border-box;display:flex;align-items:center;height:32px;padding:0 10px;border-width:.5px;border-color:var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base)}" +
			"[data-qiao-page=schedules] [class*='_searchField']>span{flex:1;min-width:0;height:100%;padding:0;gap:6px}" +
			"[data-qiao-page=schedules] [class*='_searchField'] input{height:100%;font-size:13px}" +
			// dsh 的「新建」「添加插件」分体按钮：32 高、8 圆角、13 号字，左右两半接上。
			"[data-qiao-page=schedules] [class*='_createGroup']>button,[data-qiao-page=schedules] [class*='_createGroup']>span>button,section[data-qiao-page=plugins] [class*='_addGroup']>button,section[data-qiao-page=plugins] [class*='_addGroup']>span>button{height:32px;font-size:13px}" +
			"[data-qiao-page=schedules] [class*='_createPrimary'],section[data-qiao-page=plugins] [class*='_addPrimary']{border-radius:8px 0 0 8px!important}" +
			"[data-qiao-page=schedules] [class*='_createMore'],section[data-qiao-page=plugins] [class*='_addMore']{border-radius:0 8px 8px 0!important}" +
			// 页面上所有 dsh 按钮（宿主 primitives 的 Button，sm 28 高 / md 36 高）统一成 32 高、8 圆角、13 号字（2026-11-30 用户）；
			// 范围是这五页：扩展、知识库、助手和设置、自动化任务、插件（弹窗不在里面）。分体按钮右边那一半（只有箭头）保持 32 宽。
			// 只管普通文字按钮（可带一个图标）：watchDshPages 给它们打 data-qiao-btn。dsh 拿同一个 Button 画的列表行（自动化任务的任务行）、
			// 只有图标的按钮（右侧栏右上角）不动，不然行被压成 32 高叠在一起、图标被内边距挤没。
			":is(.qex-page,.qkb-page,.qbt-team-desk,section[data-testid=task-manager-page],section[data-qiao-page=plugins]) button[data-qiao-btn]{height:32px;border-radius:8px;font-size:13px;line-height:18px;padding:0 12px}" +
			"[data-qiao-page=schedules] [class*='_createMore'],section[data-qiao-page=plugins] [class*='_addMore']{width:32px;padding:0!important}" +
			// 页面里的输入框和下拉框也一样：32 高、8 圆角、13 号字（知识库库内的「搜索文件名」「全部状态」等）。
			".qkb-page .qkb-search,.qkb-page .qkb-select{box-sizing:border-box;height:32px;border-radius:8px;font-size:13px}" +
			".qkb-page .qkb-search{padding:0 10px;gap:6px;border-color:var(--dsw-alias-border-l2)}" +
			"[data-qiao-page=schedules]>:not(.qph-dsh-top):not([class*='_pageHeading']):not([class*='_filters']):not([class*='_searchTools']){grid-column:1/-1}" +
			// 状态筛选和任务列表是 dsh 画的（页面没有插槽可换组件），套 qiao-ui 的样子：筛选是下划线 Tabs，选中那项
			// dsh 用 aria-pressed 标；每个任务一行是 ListItem（钟表图标、标题、下面一行频率和下次时间，可点，展开详情时是选中底色）。
			SCHEDULE_SKIN_CSS + SCHEDULE_CARD_CSS +
			// 空状态：虚线框，按钮用主按钮的样子（dsh 给的是 outline）。
			"[data-qiao-page=schedules] [class*='_empty'][role=status]{padding:40px 20px;border:1px dashed var(--dsw-alias-border-l2);border-radius:12px}" +
			"[data-qiao-page=schedules] [class*='_empty'][role=status] h2{color:var(--dsw-alias-label-primary);font-size:14.5px;font-weight:600}" +
			"[data-qiao-page=schedules] [class*='_emptyAction']{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-label-primary));border-color:transparent;color:var(--dsw-alias-bg-base)}" +
			"@container (max-width:700px){[data-qiao-page=schedules]{grid-template-columns:minmax(0,1fr) auto}[data-qiao-page=schedules]>[class*='_pageHeading']>[class*='_creationActions']{grid-column:2}[data-qiao-page=schedules]>[class*='_searchTools']{grid-column:1/-1;grid-row:3;width:auto;margin:0 0 14px}}" +
			// 插件：两边留白让内容 960 宽；dsh 页头的标题和说明藏起来，换成胶囊 + 搜索；dsh 的「刷新」挪到右上角图标（藏原来的）。
			// 两边留白放在滚动层里面（放在 section 上会把滚动条也挤进来，别的页滚动条都贴边）；「‹ 扩展」那一行在滚动层外面，单独给同样的留白。
			"section[data-qiao-page=plugins]{--qph-side:max(clamp(24px,4vw,48px),calc((100% - 960px) / 2));padding-left:0!important;padding-right:0!important}" +
			// dsh 给滚动层 -48px 的左右外边距、宽度多 96px，去抵 section 的 48px 留白；section 留白改成 0 后都归零，滚动层正好贴边。
			"section[data-qiao-page=plugins]>[data-plugin-body]{width:100%!important;margin-left:0!important;margin-right:0!important;padding-left:var(--qph-side)!important;padding-right:var(--qph-side)!important}" +
			// border-box、占满整行：dsh 给 section 的直接子元素 max-width:960px，content-box 下加了两边留白会撑出版心。
			"section[data-qiao-page=plugins]>.qex-crumb-host{box-sizing:border-box;width:100%;max-width:none;padding-left:var(--qph-side);padding-right:var(--qph-side)}" +
			// 标题和说明只是看不见（还占着位置）：dsh 按它们量出工具栏的位置，拿掉会让「添加插件」跑到左边。
			"section[data-qiao-page=plugins] [data-plugin-bar] [class*='_pageHeading']{visibility:hidden!important}" +
			// 「‹ 扩展」那一行盖在页面主体上面：给它底色，滚上去的内容从它下面过。
			// 「‹ 扩展」那一行就是这一页的顶行（同别的页的空工具行），不再往下压住页面主体；大标题紧跟着它，不会被盖住。
			"section[data-qiao-page=plugins]>.qex-crumb-host{background:var(--dsw-alias-bg-base);padding-top:14px!important;margin-bottom:0!important}" +
			"[data-platform='darwin'] section[data-qiao-page=plugins]>.qex-crumb-host{padding-top:calc(14px + var(--dsh-frame-top-clearance,0px))!important}" +
			"section[data-qiao-page=plugins]>[data-plugin-body]{padding-top:0!important}" +
			// 有「可更新」提示时工具栏第一个子节点是提示（排在后面显示），所以按第一个 button 找。
			"section[data-qiao-page=plugins] [data-plugin-toolbar]>button:first-of-type{display:none}" +
			// dsh 的工具栏是绝对定位（top 取 --plugin-part-y，吸顶收起时改 translate）：胶囊和搜索那一行也绝对定位，位置由 JS 跟着它同步。
			".qph-dsh-bar{position:absolute;left:0;top:29px;height:32px;display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0}" +
			// 这一行不换行：胶囊按内容宽；刷新和搜索拿剩下的宽度，窄时先压搜索框（最窄 120px），再不够标签栏横向滚动（qiao-ui Tabs 自带），不压到 dsh 工具栏上。
			".qph-dsh-bar>.qu-tabs{flex:0 1 auto;min-width:0;flex-wrap:nowrap}" +
			".qph-dsh-bar>.qph-actions{display:flex;align-items:center;gap:8px;flex:1 1 0;min-width:158px;justify-content:flex-end;margin-left:0}" +
			".qph-dsh-bar .qu-input{flex:0 1 260px;width:auto;min-width:120px}" +
			// 「‹ 扩展」那一行加上 dsh 页面主体的上边距，比别的页的空工具行多 28px：大标题往上收回来，各页起始高度一样。
			// 下边距收回 dsh 页头里藏起来的标题那一截，大标题到胶囊那一行的距离和别的页一样。
			"section[data-qiao-page=plugins] .qph-dsh-top .qu-hero{margin:10px 0 -34px}" +
			// 这一页大标题贴着滚动层顶边，插图上面没有空行可借：只提 8px，不然右上那个章被滚动层截掉。
			"section[data-qiao-page=plugins] .qph-dsh-top .qu-hero-main>.qu-hero-art{margin-top:-8px}" +

			"[data-platform='darwin'] .qph-dsh-top{-webkit-app-region:drag}" +
			"[data-platform='darwin'] .qph-dsh-top button{-webkit-app-region:no-drag}";
		//#endregion

		//#region 侧栏的「定时任务」
		const SCHEDULES_NS = "qiaoSchedules";
		const DSH_SCHEDULES_PANEL = "schedules";
		const SCHEDULES_DICTS = { zh: { label: "定时任务" }, en: { label: "Scheduled tasks" } };
		/**
		 * dsh 的「自动化任务」入口改叫「定时任务」，还是 dsh 原来那一页（用户 12-21）。同一个 id、priority -1 盖住 dsh 那条
		 * （同一格里 priority 低的渲染），位置、图标照 dsh。
		 */
		function installSchedulesEntry(ctx) {
			ctx.effect(() => ctx.locale.register(SCHEDULES_NS, SCHEDULES_DICTS), "qiao-brand: schedules label");
			const t = ctx.locale.bind(SCHEDULES_NS);
			ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
				name: "sidebar.panellist", id: DSH_SCHEDULES_PANEL, order: 10, priority: -1, locale: SCHEDULES_NS, label: () => t("label")
			}, ({ size }) => jsx(primitives.IconClockOutlineRegular, { size })));
		}
		//#endregion

		function apply(ctx) {
			installSchedulesEntry(ctx);
			const locale = ctx.locale;
			const proto = Object.getPrototypeOf(locale);
			const lookup = proto.lookup;
			const resolveText = proto.resolveText;
			if (typeof lookup === "function" && typeof resolveText === "function") ctx.effect(() => {
				proto.lookup = function(ns, key, chain) {
					if (ns === "conversation" && key === "hero.headline") return heroHeadlineTemplate(chain);
					if (ns === "chat" && Object.hasOwn(RUNNING_TEXT, key)) return runningTemplate(key, chain);
					if (ns === PRESET_NS && Object.hasOwn(BATCH_TEXT, key)) return chain[0] === "zh" ? BATCH_TEXT[key].zh : BATCH_TEXT[key].en;
					const short = settingsText(ns, key, chain);
					if (short !== void 0) return short;
					return projectWords(ns, chain[0], rebrand(lookup.call(this, ns, key, chain)));
				};
				proto.resolveText = function(text) {
					return rebrand(resolveText.call(this, text));
				};
				return () => {
					proto.lookup = lookup;
					proto.resolveText = resolveText;
				};
			}, "qiao-brand: locale rebrand");
			else console.warn("dsh-qiao-brand: locale runtime has no lookup/resolveText; brand text left as is");
			ctx.effect(() => locale.register(ABOUT_NS, ABOUT_DICTS), "qiao-brand: about dictionaries");
			ctx.effect(() => locale.register(TAG_NS, TAG_DICTS), "qiao-brand: tag dictionaries");
			ctx.effect(() => watchAdvancedPresets(locale), "qiao-brand: advanced preset tag");
			ctx.effect(() => watchRightbarDrag(), "qiao-brand: right sidebar header drags the window");
			ctx.effect(() => watchQiaoPresets(locale), "qiao-brand: Qiao presets under 内置");
			ctx.effect(() => watchPresetGuides(locale), "qiao-brand: preset guide dialog");
			ctx.effect(() => locale.register(PAGE_NS, PAGE_DICTS), "qiao-brand: page header dictionaries");
			ctx.effect(() => watchDshPages(), "qiao-brand: automations and plugins page headers");
			const tagT = locale.bind(TAG_NS);
			ctx.effect(() => watchEdgeGlow(document, () => tagT("widthDragHint")), "qiao-brand: resize edge glow");
			ctx.effect(() => watchFrameAnimation(document), "qiao-brand: freeze the conversation while side panels animate");
			const pageT = locale.bind(PAGE_NS);
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "qiao-brand-page-heads",
				locale: PAGE_NS
			}, () => jsx(DshPageHeads, { t: pageT })));
			const presetT = locale.bind(PRESET_NS);
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "qiao-brand-preset-guide",
				locale: PRESET_NS
			}, () => jsx(PresetGuideHost, { t: presetT })));
			installCss();
			// dsh 的品牌标位置（侧栏收起时的小标 / 展开时的标、新会话页标题前的鱼）没人登记时，dsh 自己画鲸鱼当兜底。
			// 这里占住，画空：dsh 就不再画鲸鱼；Q 标照旧是宿主 brand.go 画在这几格的 ::before 上（页面一开始就在）。
			ctx.slots.inject("sidebar.brand.mark", () => ctx.slots.register({ name: "sidebar.brand.mark" }, BrandMarkSpace));
			ctx.slots.inject("conversation.hero.brand.mark", () => ctx.slots.register({ name: "conversation.hero.brand.mark" }, BrandMarkSpace));
			const t = locale.bind(ABOUT_NS);
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "qiao-about",
				order: 1000,
				label: () => t("nav"),
				locale: ABOUT_NS
			}, AboutSection));
			ctx.slots.inject("settings.section.icon", () => ctx.slots.register({ name: "settings.section.icon", id: "qiao-about" }, AboutNavIcon));
			ctx.effect(() => locale.register(COMMERCIAL_NS, COMMERCIAL_DICTS), "qiao-brand: commercial edition dictionaries");
			ctx.effect(() => locale.register(COMMUNITY_NS, COMMUNITY_DICTS), "qiao-brand: community dictionaries");
			const communityT = locale.bind(COMMUNITY_NS);
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "qiao-community",
				order: 980,
				label: () => communityT("nav"),
				locale: COMMUNITY_NS
			}, CommunitySection));
			ctx.slots.inject("settings.section.icon", () => ctx.slots.register({ name: "settings.section.icon", id: "qiao-community" }, ({ size }) => jsx(ui.Icons.Chat, { size })));
			const commercialT = locale.bind(COMMERCIAL_NS);
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "qiao-commercial",
				order: 990,
				label: () => commercialT("nav"),
				locale: COMMERCIAL_NS
			}, CommercialSection));
			ctx.slots.inject("settings.section.icon", () => ctx.slots.register({ name: "settings.section.icon", id: "qiao-commercial" }, ({ size }) => jsx(ui.Icons.Users, { size })));
			ctx.effect(() => locale.register(AUTOSTART_NS, AUTOSTART_DICTS), "qiao-brand: autostart dictionaries");
			const autostartT = locale.bind(AUTOSTART_NS);
			ctx.slots.inject("settings.general.item", () => ctx.slots.register({
				name: "settings.general.item",
				id: "qiao-autostart",
				// 通用设置最上方：dsh 最靠前的是权限（-20）。
				order: -100,
				locale: AUTOSTART_NS
			}, () => jsx(AutostartRow, { t: autostartT })));
			ctx.effect(() => locale.register(UI_ZOOM_NS, UI_ZOOM_DICTS), "qiao-brand: ui zoom dictionaries");
			ctx.effect(() => {
				let cancelled = false;
				if (globalThis.__QIAO_PHONE__ !== true) fetchUIZoom().then((level) => {
					if (!cancelled) markUIZoom(level);
				});
				return () => {
					cancelled = true;
					markUIZoom(null);
				};
			}, "qiao-brand: ui zoom mark");
			const uiZoomT = locale.bind(UI_ZOOM_NS);
			ctx.slots.inject("settings.general.item", () => ctx.slots.register({
				name: "settings.general.item",
				id: "qiao-ui-zoom",
				// 紧跟 dsh 的外观（10）和文字大小（11），在对话显示（12）之前。
				order: 11.5,
				locale: UI_ZOOM_NS
			}, () => jsx(UIZoomRow, { t: uiZoomT })));
			ctx.effect(() => locale.register(BACKDROP_NS, BACKDROP_DICTS), "qiao-brand: backdrop dictionaries");
			ctx.effect(() => {
				let cancelled = false;
				if (macShell()) fetchBackdrop().then((enabled) => {
					if (!cancelled) markMacSolid(enabled === false);
				});
				return () => {
					cancelled = true;
					markMacSolid(false);
				};
			}, "qiao-brand: macOS backdrop mark");
			const backdropT = locale.bind(BACKDROP_NS);
			ctx.slots.inject("settings.general.item", () => ctx.slots.register({
				name: "settings.general.item",
				id: "qiao-backdrop",
				// 紧跟界面大小（11.5）。
				order: 11.6,
				locale: BACKDROP_NS
			}, () => jsx(BackdropRow, { t: backdropT })));
			ctx.slots.inject("sidebar", () => pinSidebarWidth(ctx.slots));
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.rebrand = rebrand;
		exports.pinSidebarWidth = pinSidebarWidth;
		exports.__test = { installSchedulesEntry, SCHEDULES_DICTS, guideText, guideRequest, guideExamples, addGuideButtons, TAG_DICTS, notesToReleases, ABOUT_DICTS, AboutSection, CreditsDialog, LicenseDialog, watchEdgeGlow, watchFrameAnimation, EDGE_GLOW_CSS, EDGE_SELECTOR, WIDTH_EDGE_SELECTOR, EDGE_FRAME, UI_ZOOM_DICTS, UI_ZOOM_DARWIN_CSS, inDesktopShell, UIZoomRow, SETTINGS_TEXT, settingsText, BACKDROP_DICTS, hasBackdrop, quietOnly, macShell, markMacSolid, MAC_SOLID_CSS, markRightbarDrag, RIGHTBAR_HEADER };
		return module.exports;
	}
});
