window.__ModuleLoader__.load({
	id: "dsh-qiao-composer",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		/*
		 * Qiao 的 Agent 模式输入框（对话页 P2）。方案：knowledge-base docs/superpowers/specs/2026-12-02-qiao-agent-chat-design.md §2.4。
		 * 路线 A：dsh 的 InputBar（conversation.composer.bar）照旧当宿主——编辑器、@ / 指令芯片、IME、粘贴、Enter / ⌘Enter /
		 * Esc Esc、发送按钮全是它的；这里只往它声明的子 slot 里用更低的 priority / 同 id 顶替，加上只认 data-* 的外形 CSS：
		 *
		 *  - 权限（conversation.input.permission，priority -1）：qiao-ui Dropdown；预设、文案、危险预设的确认和 dsh 的
		 *    PermissionSelect 一致（文案就用 dsh 的 permission.access 命名空间），切换发 `/permission <preset>`。
		 *  - 计划（conversation.input.plan，priority -1）：只在计划模式开着时出现「计划模式 ×」，点了 `/plan off`；关着时什么都不画
		 *    （用户 12-03：工具行不放计划按钮），进计划模式走「+」菜单里 dsh 自己的「计划」。
		 *  - 附件条（conversation.input.attachments，priority -1）：qiao-ui FileCard，拖文件时的整页提示是 Dropzone 的样子；
		 *    owner props 原样接上（加、删、重试、拒收原因、拖放限制）。
		 *  - 排队条（conversation.input.dock，同 id queue，priority -1）：插话发送、删除、编辑，和 dsh 的 QueueDock 同一套操作。
		 *  - 上下文用量（conversation.composer.dock，id qiao-context）：qiao-ui 的 Progress + 面板；dsh 卡片下面自带的圆环（不是 slot）
		 *    用 CSS 藏起来，只留这一个。
		 *  - 卡片外形、编辑区、发送 / 停止按钮：[data-composer-card] 等 data-* 锚点上的 CSS，不碰结构。
		 *
		 * 没有开关（用户 12-02 决定）：apply 时就注册，写在 ctx.effect 里，插件卸载时一起释放。缺某个服务时只少那一块，
		 * 其余照常（各块各自 ctx.inject）。
		 */
		const react = require("react");
		const reactDom = require("react-dom");
		const ui = require("dsh-qiao-ui");
		/** dsh 的界面基础件：只借看原图的 ImageLightbox（qiao-ui 还没有）。拿不到时图片附件不能点开看大图。 */
		let primitives = null;
		try {
			primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		} catch {
			primitives = null;
		}
		const h = react.createElement;
		const { useEffect, useMemo, useRef, useState, useSyncExternalStore } = react;
		const I = ui.Icons;

		//#region 文案
		const NS = "qiaoComposer";
		/** dsh 自己的命名空间：权限用 PermissionSelect 的那份，附件 / 排队 / 用量用 InputBar 的那份，文字和 dsh 一致。 */
		const PERMISSION_NS = "permission.access";
		const CONVERSATION_NS = "conversation";
		const DICTS = {
			zh: {
				"plan": "计划模式",
				"ref.remove": "移除引用",
				"plan.off": "退出计划模式",
				"plan.enterFailed": "没能进入计划模式",
				"plan.exitFailed": "没能退出计划模式",
				"context": "上下文 {percent}%",
				"context.compact": "现在压缩",
				"context.compactFailed": "没能压缩，稍后再试",
				"resize": "拖动调整输入框高度，双击恢复自动",
				"resize.hint": "拖动调整输入框高度",
				"stats.tokens": "{count} tok",
				"stats.speed": "{tps} tok/s",
				"stats.cacheHit": "缓存命中 {percent}%",
				"stats.tokensTitle": "Token 用量",
				"stats.total": "合计",
				"stats.input": "未缓存输入",
				"stats.cacheRead": "缓存读取",
				"stats.cacheWrite": "缓存写入",
				"stats.output": "输出",
				"stats.hit": "缓存命中",
				"stats.sessionTitle": "会话统计",
				"stats.rounds": "轮次",
				"stats.counts": "{turns} 轮 {steps} 步",
				"stats.llm": "模型用时",
				"stats.tool": "工具调用用时",
				"stats.ttft": "首 token 平均",
				"stats.speedLabel": "输出速度",
				"stats.sec": "{n} 秒",
				"stats.minSec": "{m} 分 {s} 秒",
				"debug.section": "调试剧本",
				"debug.help": "列出所有场景的说明",
				"debug.error": "说到一半服务出错",
				"debug.quota": "额度用完",
				"debug.network": "网络断开",
				"debug.cut": "说到一半达到输出上限",
				"debug.parallel": "一步里同时找文件、搜内容、读文件",
				"debug.chain": "连着调 6 次只读工具，收成一组",
				"debug.long": "约一千五百字的长回答，不调工具",
				"debug.jitter": "流式吐一篇 Markdown，专挑写到一半容易画错的地方",
				"debug.workbench": "调 workbench_open 在右栏打开剪辑工作台，看工具卡片和右栏",
				"debug.resume": "截断之后接着写完",
				"debug.fast": "节奏快四倍，可以叠在别的前面"
			},
			en: {
				"plan": "Plan mode",
				"ref.remove": "Remove reference",
				"plan.off": "Leave plan mode",
				"plan.enterFailed": "Couldn't turn on plan mode",
				"plan.exitFailed": "Couldn't leave plan mode",
				"context": "Context {percent}%",
				"context.compact": "Compact now",
				"context.compactFailed": "Couldn't compact; try again later",
				"resize": "Drag to resize the input box; double-click for auto",
				"resize.hint": "Drag to resize the input box",
				"stats.tokens": "{count} tok",
				"stats.speed": "{tps} tok/s",
				"stats.cacheHit": "Cache hit {percent}%",
				"stats.tokensTitle": "Token usage",
				"stats.total": "Total",
				"stats.input": "Uncached input",
				"stats.cacheRead": "Cache read",
				"stats.cacheWrite": "Cache write",
				"stats.output": "Output",
				"stats.hit": "Cache hit",
				"stats.sessionTitle": "Session stats",
				"stats.rounds": "Rounds",
				"stats.counts": "{turns} turns, {steps} steps",
				"stats.llm": "Model time",
				"stats.tool": "Tool time",
				"stats.ttft": "Avg. first token",
				"stats.speedLabel": "Output speed",
				"stats.sec": "{n}s",
				"stats.minSec": "{m}m {s}s",
				"debug.section": "Debug script",
				"debug.help": "Explain every scenario",
				"debug.error": "Service error midway",
				"debug.quota": "Out of credits",
				"debug.network": "Network drops",
				"debug.cut": "Hit the output limit midway",
				"debug.parallel": "Find, search and read in one step",
				"debug.chain": "Six read-only tools in a row, one group",
				"debug.long": "A long answer, about 1,500 characters, no tools",
				"debug.jitter": "Streams Markdown that is easy to draw wrong half-written",
				"debug.workbench": "Calls workbench_open to open the video workbench on the right",
				"debug.resume": "Finish the text after a cut-off",
				"debug.fast": "Four times faster; stacks with others"
			}
		};
		//#endregion

		//#region 指令
		/**
		 * 在会话里执行一行指令，和 dsh 的 `session.command(line)`、计划插件的 `remote.commands.execute` 是同一个调用。
		 * @param execute - `ctx.remote.commands.execute`。
		 * @returns 认得这条指令时 resolve；出错（含没有这条指令）时 reject。
		 */
		async function runCommand(execute, sessionId, line) {
			const result = await execute(sessionId, line, []);
			if (!result?.ok) throw new Error(`${line}: ${result?.error?.code ?? "failed"}: ${result?.error?.message ?? ""}`);
			if (result.value === undefined) throw new Error(`unknown command: ${line}`);
			return result.value;
		}
		//#endregion

		//#region 权限
		/** dsh presentation.ts：要用户确认风险才能切过去的两个预设。 */
		const FULL_ACCESS = "danger-full-access";
		const AUTO_REVIEW = "auto";
		const PRESET_LABEL_KEYS = { "read-only": "preset.readOnly", "workspace-write": "preset.workspaceWrite", [FULL_ACCESS]: "preset.fullAccess" };
		const DEFAULT_PRESET_LABELS = { "preset.readOnly": "Read Only", "preset.workspaceWrite": "Workspace Write", "preset.fullAccess": "Full access" };
		/** dsh displayPresetName：kebab-case 名字转成每词首字母大写，别的原样。 */
		function displayPresetName(name) {
			if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) return name;
			return name.split("-").map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
		}
		/**
		 * 选择器上显示的名字，和 dsh PermissionSelect 的 permissionLabel 一致：自动审查用词典，内置三个在宿主没改名时用词典，
		 * 别的用宿主给的名字。
		 */
		function permissionLabel(value, name, t) {
			if (value === AUTO_REVIEW) return t("auto.label");
			const key = PRESET_LABEL_KEYS[value];
			if (key !== undefined && (name === value || name === DEFAULT_PRESET_LABELS[key])) return t(key);
			return displayPresetName(name);
		}
		/** 悬停说明：自动审查用词典，别的用宿主写的说明（没有就不给）。 */
		function permissionDescription(option, t) {
			return option.value === AUTO_REVIEW ? t("auto.description") : option.description;
		}
		/**
		 * 点了某一项之后怎么办（dsh PermissionSelect.choose）。
		 * @returns "none"（就是当前这项）| "confirm"（完全权限、自动审查要先确认）| "submit"。
		 */
		function permissionChoice(id, currentValue) {
			if (id === currentValue) return "none";
			if (id === FULL_ACCESS || id === AUTO_REVIEW) return "confirm";
			return "submit";
		}
		/** 确认框的文案，按 dsh 的键取。 */
		function confirmationCopy(id, t) {
			const auto = id === AUTO_REVIEW;
			return {
				title: t(auto ? "auto.confirm.title" : "confirm.title"),
				description: t(auto ? "auto.confirm.description" : "confirm.description"),
				acknowledge: t(auto ? "auto.confirm.acknowledge" : "confirm.acknowledge"),
				enable: t(auto ? "auto.confirm.enable" : "confirm.enable"),
				cancel: t("confirm.cancel")
			};
		}
		const PERMISSION_ICONS = { "read-only": "Lock", "workspace-write": "Edit", [FULL_ACCESS]: "Warn", [AUTO_REVIEW]: "Shield" };
		function permissionIcon(value) {
			const name = PERMISSION_ICONS[value];
			return name === undefined || I[name] === undefined ? undefined : h(I[name]);
		}

		/**
		 * 进程级的预设目录（dsh PermissionCatalogDirectory 的简化版）：第一次有人看时读，宿主说目录变了、连接换代时重读；
		 * 只认最后一次读的结果。dsh 那份目录是它自己注册条目的 inject，跨插件拿不到，所以这里另读一份（同一个 remote 调用）。
		 * @param deps.read - `() => remote.permissionPresets.catalog()`。
		 * @param deps.onChanged - 订阅「目录变了」，返回退订。
		 * @param deps.generation - 连接代数（{ getSnapshot, subscribe }），可省。
		 */
		function createPermissionCatalog({ read, onChanged, generation }) {
			let value = null;
			let epoch = 0;
			let started = false;
			let lastGeneration = generation?.getSnapshot?.()?.id;
			const listeners = new Set();
			const publish = (next) => {
				value = next;
				for (const listener of [...listeners]) listener();
			};
			const load = () => {
				const mine = ++epoch;
				Promise.resolve().then(read).then((result) => {
					if (mine !== epoch) return;
					publish(result?.ok ? result.value : null);
				}, () => {
					if (mine === epoch) publish(null);
				});
			};
			const stopChanged = onChanged(() => load());
			const stopGeneration = generation?.subscribe?.(() => {
				const id = generation.getSnapshot()?.id;
				if (id === lastGeneration) return;
				lastGeneration = id;
				publish(null);
				if (id !== undefined) load();
			});
			return {
				getSnapshot: () => value,
				subscribe(listener) {
					listeners.add(listener);
					if (!started) {
						started = true;
						load();
					}
					return () => listeners.delete(listener);
				},
				dispose() {
					epoch++;
					listeners.clear();
					stopChanged?.();
					stopGeneration?.();
				}
			};
		}

		/**
		 * `conversation.input.permission` 的顶替件。props：owner `{ locked }` + 标准的 useProjection + 注册时 inject 的
		 * `catalog`、`select` + permission.access 命名空间的 `t`。
		 */
		function QiaoPermission({ locked, useProjection, catalog, select, t }) {
			const selection = useProjection("permissions");
			const options = useSyncExternalStore(catalog.subscribe, catalog.getSnapshot);
			const [pick, setPick] = useState(null);
			const [confirmation, setConfirmation] = useState(null);
			const [acknowledged, setAcknowledged] = useState(false);
			useEffect(() => {
				if (!locked && selection !== undefined && options !== null && (confirmation === null || options.options.some((option) => option.value === confirmation))) return;
				setAcknowledged(false);
				setConfirmation(null);
			}, [options, confirmation, locked, selection]);
			if (selection === undefined || options === null) return null;
			const currentValue = pick !== null && options.options.some((option) => option.value === pick) ? pick : selection.currentValue;
			const current = options.options.find((option) => option.value === currentValue);
			const currentLabel = permissionLabel(currentValue, current?.name ?? currentValue, t);
			const busy = pick !== null || confirmation !== null;
			const submit = (id) => {
				setPick(id);
				void select(id).catch(() => false).then(() => setPick(null));
			};
			const choose = (id) => {
				const choice = permissionChoice(id, selection.currentValue);
				if (choice === "none") return;
				if (choice === "confirm") {
					setAcknowledged(false);
					setConfirmation(id);
					return;
				}
				submit(id);
			};
			const close = () => {
				setAcknowledged(false);
				setConfirmation(null);
			};
			const items = options.options.map((option) => {
				const label = permissionLabel(option.value, option.name, t);
				return {
					key: option.value,
					label: option.value === AUTO_REVIEW ? h("span", { className: "qcm-opt" }, label, h(ui.Tag, { size: "sm" }, t("auto.badge"))) : label,
					icon: permissionIcon(option.value),
					radio: true,
					checked: option.value === currentValue
				};
			});
			const copy = confirmation === null ? null : confirmationCopy(confirmation, t);
			return h(react.Fragment, null,
				h(ui.Dropdown, {
					side: "top",
					items,
					onSelect: choose,
					trigger: h(ui.Button, {
						variant: "ghost",
						size: "toolbar",
						className: "qcm-perm",
						"data-qcm-permission": currentValue,
						icon: permissionIcon(currentValue),
						iconRight: h(I.ChevronDown),
						"aria-label": t("mode", { name: currentLabel }),
						title: current === undefined ? undefined : permissionDescription(current, t),
						disabled: locked || busy
					}, h("span", { className: "qcm-perm-text" }, currentLabel))
				}),
				copy === null ? null : h(ui.ConfirmDialog, {
					open: true,
					danger: true,
					title: copy.title,
					confirmText: copy.enable,
					cancelText: copy.cancel,
					confirmDisabled: !acknowledged || locked,
					onCancel: close,
					onConfirm: () => {
						const id = confirmation;
						close();
						submit(id);
					}
				},
				h("p", { className: "qcm-confirm-text" }, copy.description),
				h(ui.Checkbox, { checked: acknowledged, onChange: setAcknowledged }, copy.acknowledge))
			);
		}
		//#endregion

		//#region 计划
		/** dsh PlanChip：有挂起的切换时，看它要切到哪边（pending 时取反）。projection 不在（没装计划模式）时 undefined。 */
		function planTarget(plan) {
			if (plan === undefined || plan === null) return undefined;
			return plan.pending ? !plan.active : plan.active;
		}
		/** 点一下发哪条指令：开着发 `/plan off`，关着发 `/plan`。 */
		function planCommand(target) {
			return target ? "/plan off" : "/plan";
		}
		/** 压缩上下文的图标（Lucide fold-vertical 的样子，qiao-ui 没有）。 */
		function CompactGlyph() {
			return h("svg", { viewBox: "0 0 24 24", width: 15, height: 15, fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
				h("path", { d: "M12 22v-6" }),
				h("path", { d: "M12 8V2" }),
				h("path", { d: "M4 12H2" }),
				h("path", { d: "M10 12H8" }),
				h("path", { d: "M16 12h-2" }),
				h("path", { d: "M22 12h-2" }),
				h("path", { d: "m15 19-3-3-3 3" }),
				h("path", { d: "m15 5-3 3-3-3" }));
		}
		/** 计划模式的小图标（Lucide list-todo，qiao-ui 没有）。 */
		function PlanGlyph() {
			return h("svg", { viewBox: "0 0 24 24", width: 16, height: 16, fill: "none", stroke: "currentColor", strokeWidth: 2.25, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
				h("rect", { x: 3, y: 5, width: 6, height: 6, rx: 1 }),
				h("path", { d: "m3 17 2 2 4-4" }),
				h("path", { d: "M13 6h8" }),
				h("path", { d: "M13 12h8" }),
				h("path", { d: "M13 18h8" }));
		}
		/**
		 * `conversation.input.plan` 的顶替件：开着时是按下的「计划模式 ×」，点了退出；关着时不画（顶替掉 dsh 的按钮，
		 * 工具行不放计划按钮，进计划模式用「+」菜单的「计划」）。
		 * @param own - 本插件的 t。
		 */
		function createPlanToggle(own) {
			return function QiaoPlan({ locked, useProjection, run }) {
				const plan = useProjection("plan");
				const [busy, setBusy] = useState(false);
				const [error, setError] = useState(null);
				const alive = useRef(true);
				useEffect(() => {
					alive.current = true;
					return () => {
						alive.current = false;
					};
				}, []);
				const target = planTarget(plan);
				// target：计划模式现在算不算开着（含刚点过、还在路上的）。关着就不画。
				if (target !== true) return null;
				const toggle = () => {
					setBusy(true);
					setError(null);
					run(planCommand(target)).then(() => {
						if (alive.current) setBusy(false);
					}, () => {
						if (!alive.current) return;
						setBusy(false);
						setError("plan.exitFailed");
					});
				};
				const button = h(ui.Button, { variant: "ghost", size: "toolbar", pressed: true, className: "qcm-plan", "data-qcm-plan": "on", icon: h(PlanGlyph), iconRight: h(I.Close), "aria-label": own("plan.off"), title: own("plan.off"), disabled: locked || busy, onClick: toggle }, own("plan"));
				return error === null ? button : h("span", { className: "qcm-plan-wrap" }, button, h("span", { className: "qcm-err", role: "status" }, own(error)));
			};
		}
		//#endregion

		//#region 附件
		const FILE_DRAG_TOKEN_TYPE = "application/x-dsh-file";
		/** 一个附件上传到哪一步了，给 FileCard 用。和 dsh ComposerAttachments 的判断一致。 */
		function attachmentView(attachment, uploads, t, uploadFailureText) {
			const upload = uploads?.[attachment.id];
			const progress = upload?.status === "uploading" && typeof upload.total === "number" && upload.total > 0 ? Math.min(100, Math.max(0, upload.loaded / upload.total * 100)) : undefined;
			if (attachment.kind === "file") {
				const uploading = upload === undefined || upload.status === "uploading";
				return {
					kind: "file",
					name: attachment.file?.name || t("file.label"),
					size: attachment.file?.size,
					uploading,
					progress: uploading ? progress : undefined,
					failed: upload?.status === "error",
					// 文件：失败了就能重试（dsh 的 FileCard 不分拒收）。
					retryable: upload?.status === "error",
					refusal: undefined
				};
			}
			const refusal = upload?.status === "error" && upload.reason !== undefined ? uploadFailureText(upload.reason) : undefined;
			return {
				kind: "image",
				name: attachment.file?.name || t("image.pending"),
				size: attachment.file?.size,
				thumb: attachment.previewUrl,
				uploading: upload?.status === "uploading",
				progress,
				failed: upload?.status === "error",
				// 图片：宿主拒收的（有 reason）只能移除，说明原因；别的失败可以重试。
				retryable: upload?.status === "error" && refusal === undefined,
				refusal
			};
		}
		/** dsh drop-events.ts droppedDirectories：拖进来的哪些是文件夹（只有 entry API 分得出来）。 */
		function droppedDirectories(dataTransfer, files) {
			const directories = new Set();
			let index = 0;
			for (const item of dataTransfer.items ?? []) {
				if (item.kind !== "file") continue;
				const file = files[index++];
				if (typeof item.webkitGetAsEntry !== "function") continue;
				if (item.webkitGetAsEntry()?.isDirectory !== true) continue;
				if (file !== undefined) directories.add(file);
			}
			return directories;
		}
		/**
		 * 整页的拖放监听，和 dsh 的 installDocumentDropEvents 一样：外面拖进来的文件整页都收；从 Qiao 里拖的文件（dsh 的
		 * file-drag 令牌）只认落在输入框卡片上的。
		 * `depth` 是嵌套 dragenter 计数，要跨重装保留（dsh 也是 ref）：拖到一半归零的话，之后每换一个元素都是
		 * 先 enter 后 leave，计数一碰到 0 就把整页提示收掉，于是拖到输入框上没反应、出窗口再进来又有了。
		 * `latest` 给的是最新的 canAcceptDrop / onAddFiles / readFileDrag，组件拿它只装一次监听，不跟着重渲染重装。
		 * @returns 卸载函数。
		 */
		function installDropEvents({ doc, win, canAcceptDrop, onAddFiles, setDragActive, readFileDrag, depth = { current: 0 }, latest }) {
			const live = () => latest?.current ?? { canAcceptDrop, onAddFiles, readFileDrag };
			const transferOf = (event) => {
				const data = event.dataTransfer;
				if (data === null || data === undefined) return null;
				const types = [...(data.types ?? [])];
				if (!types.includes("Files") && !types.includes(FILE_DRAG_TOKEN_TYPE)) return null;
				if (types.includes(FILE_DRAG_TOKEN_TYPE) && (typeof event.target?.closest !== "function" || event.target.closest("[data-composer-card]") === null)) return null;
				return data;
			};
			const reset = () => {
				depth.current = 0;
				setDragActive(false);
			};
			const onEnter = (event) => {
				const data = transferOf(event);
				if (data === null) return;
				event.preventDefault();
				depth.current += 1;
				if (![...data.types].includes(FILE_DRAG_TOKEN_TYPE)) setDragActive(true);
			};
			const onOver = (event) => {
				const data = transferOf(event);
				if (data === null) return;
				event.preventDefault();
				data.dropEffect = live().canAcceptDrop ? "copy" : "none";
			};
			const onLeave = (event) => {
				if (transferOf(event) === null) return;
				depth.current = Math.max(0, depth.current - 1);
				if (depth.current === 0) setDragActive(false);
				const left = event.clientX <= 0 || event.clientY <= 0 || event.clientX >= win.innerWidth || event.clientY >= win.innerHeight;
				if ((event.target === doc.documentElement || event.target === doc.body) && left) reset();
			};
			const onDrop = (event) => {
				const data = transferOf(event);
				if (data === null) return;
				event.preventDefault();
				reset();
				const now = live();
				if (!now.canAcceptDrop) return;
				const image = [...data.types].includes(FILE_DRAG_TOKEN_TYPE) ? now.readFileDrag?.(data) : undefined;
				const files = image === undefined ? [...(data.files ?? [])] : [image];
				if (files.length > 0) now.onAddFiles(files, droppedDirectories(data, files));
			};
			doc.addEventListener("dragenter", onEnter);
			doc.addEventListener("dragover", onOver);
			doc.addEventListener("dragleave", onLeave);
			doc.addEventListener("drop", onDrop);
			win.addEventListener("dragend", reset);
			return () => {
				doc.removeEventListener("dragenter", onEnter);
				doc.removeEventListener("dragover", onOver);
				doc.removeEventListener("dragleave", onLeave);
				doc.removeEventListener("drop", onDrop);
				win.removeEventListener("dragend", reset);
			};
		}

		const cardOf = (element) => typeof element?.closest === "function" ? element.closest("[data-composer-card]") : null;

		//#region 拖动调高
		/**
		 * 输入框上边缘的拖动条：往上拖文字区变高，往下拖变矮，拖到比 MIN_HEIGHT 还矮就回到自动高度（dsh 原样：随内容长，
		 * 最高 --dsh-composer-text-max-height）；双击、Home 键也回到自动。拖出来的高度是文字区的最小高度，内容再多时
		 * 还能长到 max(这个高度, dsh 的上限) 再滚动。对话页的输入框一个高度（新会话页不能拖、也不用它），存在宿主
		 * （POST api/qiao-composer，index.js），localStorage 每次启动会清空。
		 * 拖动条放在附件条这个 slot 里（卡片里最上面一个，卡片是 position: relative），绝对定位压在卡片上边缘，不占位。
		 */
		const PREFS_ROUTE = "api/qiao-composer";
		const MIN_HEIGHT = 48;
		const MAX_HEIGHT = 900;
		const KEY_STEP = 16;
		/** 对外的高度 store（Bot 输入框用），见 apply。 */
		const HEIGHT_GLOBAL = Symbol.for("qiao.composer.height");
		/** 新会话页：dsh 在对话内容外层写 data-content-phase="hero"。 */
		const HERO = '[data-content-phase="hero"]';
		/** 能拖到的最高：不超过窗口的六成，免得把对话挤没。 */
		const maxHeight = (win) => Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.floor((win?.innerHeight ?? 1000) * 0.6)));
		/**
		 * 拖动中的一个值 → 存的值：比 MIN_HEIGHT 矮是自动（null），比上限高按上限。
		 * @param value - 像素。
		 * @param max - 上限。
		 */
		function clampHeight(value, max) {
			if (!Number.isFinite(value) || value < MIN_HEIGHT) return null;
			return Math.min(Math.round(value), max);
		}
		/**
		 * 高度的唯一来源：写到 <html> 上的 --qcm-input-h 和 data-qcm-input-h（CSS 见样式区），并在需要时存到宿主。
		 * @param opts.root - 挂变量的元素（document.documentElement）。
		 * @param opts.post - (body) => Promise，发到 PREFS_ROUTE；没有时只在这次启动里记。
		 */
		function createHeightStore({ root, post }) {
			let height = null;
			const subs = new Set();
			function paint() {
				if (root === null || root === undefined) return;
				if (height === null) {
					root.style?.removeProperty?.("--qcm-input-h");
					root.removeAttribute?.("data-qcm-input-h");
				} else {
					root.style?.setProperty?.("--qcm-input-h", `${height}px`);
					root.setAttribute?.("data-qcm-input-h", "");
				}
			}
			const store = {
				get: () => height,
				subscribe(fn) {
					subs.add(fn);
					return () => subs.delete(fn);
				},
				set(next) {
					if (next === height) return;
					height = next;
					paint();
					for (const fn of subs) fn();
				},
				/** 把现在的值存到宿主；失败只是下次启动不记得，不打扰用户。 */
				save() {
					if (post === undefined) return Promise.resolve();
					return post({ op: "set", inputHeight: height }).catch(() => {});
				},
				/** 启动时读一次宿主存的值。用户在读回来之前已经拖过就不覆盖。 */
				load() {
					if (post === undefined) return Promise.resolve();
					const before = height;
					return post({ op: "prefs" }).then((value) => {
						const saved = value?.inputHeight;
						if (height === before && (saved === null || (Number.isInteger(saved) && saved >= MIN_HEIGHT && saved <= MAX_HEIGHT))) store.set(saved);
					}, () => {});
				},
				/** 插件卸载：变量从 <html> 上拿掉，dsh 的输入框回到原样。 */
				clear() {
					height = null;
					paint();
				}
			};
			return store;
		}
		async function postPrefs(body) {
			const response = await fetch(PREFS_ROUTE, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const result = await response.json();
			if (!result?.ok) throw new Error(result?.error?.message ?? "Request failed");
			return result.value;
		}
		/**
		 * 文字区现在按 min-height 的算法有多高：min-height 只管内容框（box-sizing 是 content-box 时不含内边距和边框，
		 * 文字区下面有 6px 内边距和 1px 虚线）。拿整体高度去设会一按下就长出这 7px，卡片往上跳（用户 12-03）。
		 * @param el - [data-input-scroll]。
		 */
		function contentHeight(el) {
			const height = el.getBoundingClientRect().height;
			const cs = typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
			if (cs === null || cs.boxSizing === "border-box") return height;
			const px = (v) => parseFloat(v) || 0;
			return height - px(cs.paddingTop) - px(cs.paddingBottom) - px(cs.borderTopWidth) - px(cs.borderBottomWidth);
		}
		/** 上下调整的图标（Lucide move-vertical 的样子，qiao-ui 没有）。 */
		const RESIZE_GLYPH = '<svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18"/><path d="m8 7 4-4 4 4"/><path d="m8 17 4 4 4-4"/></svg>';
		/**
		 * 拖动中消息列表藏起来后，空出来的地方中间放一个提示（图标 + 一行字），不让那块白得奇怪（用户 12-03）。
		 * 直接挂在 body 上的固定定位元素，不经 React：拖动中只改它的高度，跟着卡片上沿。
		 * @param doc - document。
		 * @param text - 那行字。
		 * @param box - 消息区的范围 { top, left, width }；高度另给。
		 */
		function createResizeHint(doc, text, box) {
			const el = doc.createElement("div");
			el.className = "qcm-resize-hint";
			el.setAttribute("aria-hidden", "true");
			el.innerHTML = RESIZE_GLYPH;
			const label = doc.createElement("span");
			label.textContent = text;
			el.appendChild(label);
			el.style.top = `${box.top}px`;
			el.style.left = `${box.left}px`;
			el.style.width = `${box.width}px`;
			doc.body.appendChild(el);
			return {
				height(px) {
					el.style.height = `${Math.max(0, px)}px`;
				},
				remove: () => el.remove()
			};
		}
		/**
		 * 拖动条本身：role=separator，能用键盘（↑ ↓ 一次 16px，Home 回到自动）。
		 * @param props.store - createHeightStore 的结果。
		 * @param props.label - 无障碍名称。
		 */
		function InputGrip({ store, label, hint }) {
			const ref = useRef(null);
			const height = useSyncExternalStore(store.subscribe, store.get, store.get);
			/** 现在文字区实际多高（自动时也量得到），拖动和按键都从这里起算。 */
			const measured = () => {
				const scroll = cardOf(ref.current)?.querySelector?.("[data-input-scroll]");
				return scroll ? contentHeight(scroll) : (height ?? MIN_HEIGHT);
			};
			/**
			 * 拖动：过程中只改文字区这一个元素的内联高度，每帧最多一次（requestAnimationFrame）；松手再写进 store
			 * （<html> 上的变量，一次）并存到宿主。每次 pointermove 都改 <html> 变量会让整页重算样式，拖起来很卡。
			 * 卡片长高多少就给它多少负的上边距：卡片往上浮在对话上面，输入框座位（[data-composer-seat]）的高度不变，
			 * dsh 量座位高度的 ResizeObserver 不触发，对话列表拖动中一次都不重排；松手才真的变一次。
			 * 拖动中消息列表先藏起来（用户 12-03），松手再显示。新会话页（hero）的输入框不能拖（用户 12-03）。
			 */
			function onPointerDown(event) {
				if (event.button !== 0) return;
				const el = ref.current;
				const card = cardOf(el);
				const scroll = card?.querySelector?.("[data-input-scroll]") ?? null;
				if (scroll === null || card.closest?.(HERO) != null) return;
				event.preventDefault();
				const startY = event.clientY;
				const startH = contentHeight(scroll);
				const cardBox = card.getBoundingClientRect();
				const startCard = cardBox.height;
				// 提示盖在消息区（卡片上沿以上那块）中间；找不到消息区就用卡片的宽、窗口顶。
				const region = card.closest?.("[data-conversation-content]")?.getBoundingClientRect?.() ?? null;
				const top = region?.top ?? 0;
				// 横向按滚动区的内容宽居中（不含滚动条），和输入框、「回到底部」对齐（用户 12-03：差了半条滚动条）。
				const scroller = card.closest?.("[data-conversation-scroll]");
				const left = scroller?.getBoundingClientRect?.().left ?? region?.left ?? cardBox.left;
				const width = scroller?.clientWidth ?? region?.width ?? cardBox.width;
				const tip = hint ? createResizeHint(document, hint, { top, left, width }) : null;
				tip?.height(cardBox.top - top);
				const max = maxHeight(window);
				const fallbackMax = getComputedStyle(scroll).getPropertyValue("--dsh-composer-text-max-height").trim() || "336px";
				let next = height;
				let frame = 0;
				const paint = () => {
					frame = 0;
					if (next === null) {
						// 自动：压过 <html> 变量那条规则，回到 dsh 原样（随内容长，最高 dsh 的上限）。
						scroll.style.minHeight = "0px";
						scroll.style.maxHeight = fallbackMax;
					} else {
						scroll.style.minHeight = `${next}px`;
						scroll.style.maxHeight = `max(${next}px, ${fallbackMax})`;
					}
					// 只有卡片自己要重排（边距不影响它自己的高度），量完把增高量抵掉。
					const grow = card.getBoundingClientRect().height - startCard;
					card.style.marginTop = grow === 0 ? "" : `${-grow}px`;
					tip?.height(cardBox.top - grow - top);
				};
				el?.setPointerCapture?.(event.pointerId);
				el?.setAttribute?.("data-dragging", "");
				document.documentElement.setAttribute("data-qcm-resizing", "");
				const move = (e) => {
					next = clampHeight(startH + (startY - e.clientY), max);
					if (frame === 0) frame = requestAnimationFrame(paint);
				};
				const end = () => {
					el?.removeEventListener("pointermove", move);
					el?.removeEventListener("pointerup", end);
					el?.removeEventListener("pointercancel", end);
					if (frame !== 0) cancelAnimationFrame(frame);
					el?.removeAttribute?.("data-dragging");
					document.documentElement.removeAttribute("data-qcm-resizing");
					// 交还给 <html> 上的变量（同一个值，所以不会跳），内联的拿掉。
					store.set(next);
					scroll.style.minHeight = "";
					scroll.style.maxHeight = "";
					card.style.marginTop = "";
					tip?.remove();
					void store.save();
				};
				el?.addEventListener("pointermove", move);
				el?.addEventListener("pointerup", end);
				el?.addEventListener("pointercancel", end);
			}
			function onDoubleClick() {
				store.set(null);
				void store.save();
			}
			function onKeyDown(event) {
				const max = maxHeight(window);
				let next;
				if (event.key === "ArrowUp") next = clampHeight(Math.max(height ?? measured(), MIN_HEIGHT - KEY_STEP) + KEY_STEP, max);
				else if (event.key === "ArrowDown") next = clampHeight((height ?? measured()) - KEY_STEP, max);
				else if (event.key === "Home") next = null;
				else return;
				event.preventDefault();
				store.set(next);
				void store.save();
			}
			return h("div", {
				ref,
				className: "qcm-grip",
				role: "separator",
				"aria-orientation": "horizontal",
				"aria-label": label,
				"aria-valuemin": MIN_HEIGHT,
				"aria-valuemax": MAX_HEIGHT,
				"aria-valuenow": height ?? undefined,
				tabIndex: 0,
				onPointerDown,
				onDoubleClick,
				onKeyDown
			});
		}
		//#endregion

		/**
		 * `conversation.input.attachments` 的顶替件。owner props 和 dsh 的 ComposerAttachments 一样用：
		 * attachments、canAcceptDrop、onAddFiles、onRemoveAttachment、uploads、onRetryFile、uploadFailureText、dropLimits；
		 * `t` 是 dsh 的 conversation 命名空间（拖放、移除、重试这些字和 dsh 一致）。
		 */
		function createAttachments(grip) {
			return function QiaoAttachments({ attachments, canAcceptDrop, onAddFiles, onRemoveAttachment, uploads, onRetryFile, uploadFailureText, dropLimits, readFileDrag, t }) {
				const rootRef = useRef(null);
				const [dragActive, setDragActive] = useState(false);
				const [preview, setPreview] = useState(null);
				const list = attachments ?? [];
				useEffect(() => {
					if (preview !== null && !list.some((attachment) => attachment.id === preview.id)) setPreview(null);
				}, [list, preview]);
				const dragDepth = useRef(0);
				const latestDrop = useRef(null);
				latestDrop.current = { canAcceptDrop, onAddFiles, readFileDrag };
				useEffect(() => installDropEvents({ doc: document, win: window, setDragActive, depth: dragDepth, latest: latestDrop }), []);
				const cards = list.map((attachment) => {
					const view = attachmentView(attachment, uploads, t, uploadFailureText);
					const card = h(ui.FileCard, {
						key: attachment.id,
						className: "qcm-file",
						name: view.name,
						size: view.size,
						thumb: view.thumb,
						progress: view.progress,
						meta: view.uploading && view.progress === undefined ? t("file.uploading") : undefined,
						status: view.failed ? "error" : undefined,
						onRetry: view.retryable ? () => onRetryFile(attachment.id) : undefined,
						onClick: view.kind === "image" && !view.failed && primitives?.ImageLightbox !== undefined ? () => setPreview(attachment) : undefined,
						onRemove: () => onRemoveAttachment(attachment.id)
					});
					return view.refusal === undefined ? card : h(ui.Tooltip, { key: attachment.id, content: view.refusal }, h("span", { className: "qcm-file-wrap" }, card));
				});
				const labels = canAcceptDrop
					? { title: t("attachment.dropTitle"), desc: dropLimits === undefined ? undefined : t("attachment.dropDesc", dropLimits) }
					: { title: t("attachment.dropBlocked") };
				const rail = h("div", { key: "rail", ref: rootRef, className: "qcm-att", role: list.length > 0 ? "group" : undefined, "aria-label": list.length > 0 ? t("attachment.pending") : undefined },
					cards.length > 0 ? cards : null,
					dragActive ? reactDom.createPortal(h("div", { className: "qcm-drop-mask", role: "status" },
						h(ui.Dropzone, { className: "qcm-drop", disabled: !canAcceptDrop, multiple: true, onFiles: () => {} },
							h("div", { className: "qu-drop-text" }, labels.title, labels.desc === undefined ? null : h("div", { className: "qcm-drop-desc" }, labels.desc)))), document.body) : null,
					preview === null ? null : h(primitives.ImageLightbox, {
						src: preview.previewUrl,
						alt: preview.file?.name || t("image.original"),
						labels: { dialog: t("image.preview"), close: t("image.closePreview") },
						onClose: () => setPreview(null)
					}));
				// 拖动条绝对定位，不是卡片里的一行（不吃卡片的 gap）。
				return grip === undefined ? rail : [h(InputGrip, { key: "grip", store: grip.store, label: grip.label, hint: grip.hint }), rail];
			};
		}

		//#endregion

		//#region 排队
		const QUEUE_TEXT_FACTS = { collapseWhitespace: true, trimWhitespace: true };
		/** dsh QueueDock.textOf：全是文字时拼起来（能编辑），有别的内容时 null。 */
		function queueText(content) {
			if (!Array.isArray(content) || !content.every((block) => block.type === "text")) return null;
			return content.map((block) => block.text).join("");
		}
		/** 一条排队消息带的图片 / 文件引用（没有引用的块跳过）。 */
		function queueAttachments(content) {
			const out = [];
			for (const block of content ?? []) {
				if ((block.type === "image" || block.type === "file") && block.attachment !== undefined) out.push({ type: block.type, attachment: block.attachment });
			}
			return out;
		}
		/**
		 * 排队条上的行，和 dsh QueueDock 同一套拆法：宿主已收下的（inbox 的 next-turn，去掉已经在对话里回显的那几条），
		 * 加上还在路上、宿主还没收下的排队提交。
		 */
		function queueRows(inbox, pendingSubmissions) {
			const rows = inbox?.["next-turn"] ?? [];
			const pending = pendingSubmissions ?? [];
			const inChat = new Set(pending.filter((item) => item.placement === "transcript").map((item) => item.requestId));
			const queue = inChat.size === 0 ? rows : rows.filter(({ source }) => source?.kind !== "user" || !("rpcId" in source) || !inChat.has(source.rpcId));
			const admitted = new Set(queue.flatMap(({ source }) => source?.kind === "user" && "rpcId" in source ? [source.rpcId] : []));
			const pendingQueue = pending.filter((submission) => submission.placement === "queued" && !admitted.has(submission.requestId));
			return { queue, pendingQueue };
		}
		/** 编辑后的内容：只有文字（宿主只收非空的纯文字替换）。 */
		function editAction(text) {
			return { kind: "edit", content: [{ type: "text", text }] };
		}
		/**
		 * 执行一个排队操作，失败时用 dsh 的文案提示（输入框里的错误提示条）。
		 * @returns 成功 true。
		 */
		async function applyQueueAction({ updateQueue, notify }, id, action, failure) {
			try {
				await updateQueue(id, action);
				return true;
			} catch {
				notify("error", failure);
				return false;
			}
		}
		/** 排队消息里的一张图（宿主那边的引用，按需换成网址）。 */
		function QueueThumb({ attachment, loadImage, label }) {
			const [url, setUrl] = useState(null);
			useEffect(() => {
				let alive = true;
				loadImage(attachment).then((resolved) => {
					if (alive) setUrl(resolved);
				}, () => {});
				return () => {
					alive = false;
				};
			}, [attachment, loadImage]);
			return url === null ? h("span", { className: "qcm-q-thumb", "aria-hidden": true }) : h("img", { className: "qcm-q-thumb", src: url, alt: label });
		}
		/**
		 * `conversation.input.dock` 里 id `queue` 的顶替件（dsh QueueDock 的同一套行为）：一条直接显示，多条默认收成「N 条排队消息」；
		 * 每条可以插话发送（运行中）、删除、编辑（纯文字的）。宿主还没收下的显示「发送中…」，按钮都不能点。
		 * `t` 是 dsh 的 conversation 命名空间。
		 */
		function QiaoQueue({ useSession, useProjection, updateQueue, notify, loadImage, renderFactorySlot, t }) {
			const inbox = useProjection("inbox");
			const pendingSubmissions = useSession((s) => s.pendingSubmissions);
			const { queue, pendingQueue } = useMemo(() => queueRows(inbox, pendingSubmissions), [inbox, pendingSubmissions]);
			const count = queue.length + pendingQueue.length;
			const running = useSession((s) => s.running) === true;
			const mutable = useSession((s) => s.subagent === null || s.subagent?.address?.mode === "continuable") === true;
			const [editing, setEditing] = useState(null);
			const [busy, setBusy] = useState(null);
			const [collapsed, setCollapsed] = useState(true);
			useEffect(() => {
				if (count === 0 && !collapsed) setCollapsed(true);
				if (editing !== null && (!mutable || !queue.some((row) => row.id === editing.id))) setEditing(null);
			}, [collapsed, editing, queue, mutable, count]);
			if (count === 0) return null;
			const interacting = mutable && (editing !== null || busy !== null);
			const expanded = !collapsed || interacting;
			const listVisible = count === 1 || expanded;
			const act = async (id, action, failure) => {
				setBusy(id);
				try {
					return await applyQueueAction({ updateQueue, notify }, id, action, failure);
				} finally {
					setBusy((current) => current === id ? null : current);
				}
			};
			const saveEdit = async () => {
				if (editing === null || editing.text.trim() === "") return;
				if (await act(editing.id, editAction(editing.text), t("queue.editFailed"))) setEditing(null);
			};
			const preview = (text) => h("span", { className: "qcm-q-text" }, renderFactorySlot("conversation.user.text", { text, facts: QUEUE_TEXT_FACTS, interactive: false, ellipsis: true }));
			const files = (items, key) => items.length === 0 ? null : h("span", { className: "qcm-q-files" }, items.map((item, index) => item.type === "image"
				? (item.preview !== undefined
					? h("img", { key: `${key}:${index}`, className: "qcm-q-thumb", src: item.preview, alt: t("queue.image") })
					: h(QueueThumb, { key: `${key}:${index}`, attachment: item.attachment, loadImage, label: t("queue.image") }))
				: h(ui.FileCard, { key: `${key}:${index}`, compact: true, className: "qcm-q-file", name: item.attachment.name, size: item.attachment.bytes })));
			const rows = [];
			if (listVisible) {
				for (const row of queue) {
					const text = queueText(row.content);
					const isEditing = editing?.id === row.id;
					rows.push(h("li", { key: row.id, className: "qcm-q-row" },
						count === 1 ? h("span", { className: "qcm-q-lead", "aria-hidden": true }, h(QueueGlyph)) : null,
						isEditing
							? h(ui.Input, {
								size: "sm",
								className: "qcm-q-edit",
								value: editing.text,
								autoFocus: true,
								"aria-label": t("queue.edit"),
								onValueChange: (value) => setEditing({ id: row.id, text: value }),
								onKeyDown: (event) => {
									if (event.nativeEvent?.isComposing || event.isComposing) return;
									if (event.key === "Enter") {
										event.preventDefault();
										void saveEdit();
									} else if (event.key === "Escape") {
										event.preventDefault();
										event.stopPropagation();
										setEditing(null);
									}
								}
							})
							: h(react.Fragment, null, files(queueAttachments(row.content), row.id), preview((row.content ?? []).filter((block) => block.type === "text").map((block) => block.text).join(""))),
						!mutable ? null : h("span", { className: "qcm-q-acts" }, isEditing
							? [
								h(ui.IconButton, { key: "save", size: "xs", label: t("queue.save"), icon: h(I.Check), disabled: busy !== null || editing.text.trim() === "", onClick: () => void saveEdit() }),
								h(ui.IconButton, { key: "cancel", size: "xs", label: t("queue.cancelEdit"), icon: h(I.Close), disabled: busy !== null, onClick: () => setEditing(null) })
							]
							: [
								h(ui.IconButton, { key: "edit", size: "xs", label: text === null ? t("queue.edit.unsupported") : t("queue.edit"), icon: h(I.Edit), disabled: busy !== null || text === null, onClick: () => text !== null && setEditing({ id: row.id, text }) }),
								h(ui.IconButton, { key: "remove", size: "xs", label: t("queue.remove"), icon: h(I.Trash), disabled: busy !== null, onClick: () => void act(row.id, { kind: "remove" }, t("queue.removeFailed")) }),
								h(ui.Button, { key: "steer", size: "sm", variant: "ghost", icon: h(I.Send), title: running ? undefined : t("queue.steer.unavailable"), disabled: busy !== null || !running, onClick: () => void act(row.id, { kind: "steer" }, t("queue.steerFailed")) }, t("queue.steer"))
							])));
				}
				for (const submission of pendingQueue) {
					const items = (submission.attachments ?? []).map((attachment) => attachment.type === "image" ? { type: "image", preview: attachment.value?.previewUrl } : { type: "file", attachment: attachment.value });
					rows.push(h("li", { key: submission.requestId, className: "qcm-q-row", "data-pending": "", "data-submission-echo": "" },
						count === 1 ? h("span", { className: "qcm-q-lead", "aria-hidden": true }, h(QueueGlyph)) : null,
						files(items, submission.requestId),
						preview(submission.text ?? ""),
						h("span", { className: "qcm-q-status", role: "status" }, t("queue.sending"))));
				}
			}
			return h("div", { className: "qcm-queue", "data-queue-dock": "" },
				count > 1 ? h(ui.Button, {
					variant: "ghost",
					size: "sm",
					className: "qcm-q-head",
					icon: h(QueueGlyph),
					iconRight: h(expanded ? I.ChevronDown : I.ChevronUp),
					"aria-expanded": expanded,
					disabled: interacting,
					onClick: () => setCollapsed((value) => !value)
				}, t("queue.count", { n: count }), !listVisible && pendingQueue.length > 0 ? h("span", { className: "qcm-q-status", role: "status" }, t("queue.sending")) : null) : null,
				listVisible ? h("ul", { className: "qcm-q-list" }, rows) : null);
		}
		function QueueGlyph() {
			return h("svg", { viewBox: "0 0 16 16", width: 14, height: 14, fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", "aria-hidden": true }, h("path", { d: "M3 4h10M3 8h10M3 12h6" }));
		}
		//#endregion

		//#region 上下文用量
		/** dsh context-occupancy.ts：用了多少（优先 projectedTokens）、窗口多大、百分比（最多 100）。缺一个就是 null。 */
		function contextOccupancy(pressure) {
			const used = pressure?.projectedTokens ?? pressure?.pressureTokens;
			if (used === undefined || used === null || pressure?.contextWindow === undefined || !(pressure.contextWindow > 0)) return null;
			return { percent: Math.min(100, Math.round(used / pressure.contextWindow * 100)), usedTokens: used, contextWindow: pressure.contextWindow };
		}
		/** 用到多少算「快满了」（标成提醒色）。dsh 的自动压缩在这之后不远。 */
		const CONTEXT_WARN_AT = 85;
		/** dsh ContextMeter.formatTokens：千 / 百万缩写，按 dsh 的 number.* 模板。 */
		function formatTokens(value, t) {
			const scaled = (candidate) => candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10);
			if (value < 1000) return String(value);
			if (value < 1000000) return t("number.thousand", { value: scaled(value / 1000) });
			return t("number.million", { value: scaled(value / 1000000) });
		}
		//#region 统计行
		/** 输出速度：10 以上取整，以下留一位（同 dsh formatTokensPerSecond）。 */
		function formatSpeed(tps) {
			const v = Math.max(0, tps);
			return v >= 10 ? String(Math.round(v)) : String(Math.round(v * 10) / 10);
		}
		/** 缓存命中百分比：整数不到 100 就用整数；没全中又四舍五入成 100 时多留小数（最多 3 位）；没计费输入时 null（同 dsh）。 */
		function cacheHitPercent(read, billed) {
			if (!(billed > 0)) return null;
			if (read >= billed) return "100";
			const p = (read / billed) * 100;
			for (let d = 0; d <= 3; d++) {
				const text = p.toFixed(d);
				if (Number(text) < 100) return String(Number(text));
			}
			return "99.999";
		}
		/** dsh 设置「性能与用量」（ui-chat 命名空间的 performanceUsage：compact 简洁 / detailed 详细，默认详细）。 */
		const STATS_SETTINGS_NS = "ui-chat";
		const DEFAULT_STATS_MODE = "detailed";
		function statsModeOf(form) {
			const mode = form?.getSnapshot?.()?.value?.performanceUsage;
			return mode === "compact" || mode === "detailed" ? mode : DEFAULT_STATS_MODE;
		}
		/**
		 * 统计行要显示的几段：本会话总 token、输出速度、缓存命中（用户 12-03：不要「几轮几步」）；「简洁」时不出总 token
		 * （和 dsh 简洁档一样只留速度、缓存命中）。数据和 dsh 自带的两项同源：tokenUsage（整段记录的计费分桶，翻页、压缩都不变）
		 * 和 sessionStats（解码 token / 解码耗时）。哪段没有就不出那段。
		 */
		function statsParts(usage, stats, t, own, mode = DEFAULT_STATS_MODE) {
			const parts = [];
			if (usage && typeof usage === "object") {
				const billed = (usage.uncachedInputTokens || 0) + (usage.cacheReadTokens || 0) + (usage.cacheWriteTokens || 0);
				const total = billed + (usage.outputTokens || 0);
				if (total > 0 && mode !== "compact") parts.push(own("stats.tokens", { count: formatTokens(total, t) }));
				if (stats && stats.decodeMs > 0 && stats.decodeTokens > 0) parts.push(own("stats.speed", { tps: formatSpeed(stats.decodeTokens / (stats.decodeMs / 1000)) }));
				const hit = cacheHitPercent(usage.cacheReadTokens || 0, billed);
				if (total > 0 && hit !== null) parts.push(own("stats.cacheHit", { percent: hit }));
			}
			return parts;
		}
		/** 用时：1 分钟以下按秒（10 秒以下留一位），往上「几分几秒」。 */
		function formatDuration(ms, own) {
			const sec = Math.max(0, ms) / 1000;
			if (sec < 60) return own("stats.sec", { n: sec >= 10 ? String(Math.round(sec)) : String(Math.round(sec * 10) / 10) });
			const whole = Math.round(sec);
			return own("stats.minSec", { m: String(Math.floor(whole / 60)), s: String(whole % 60) });
		}
		/**
		 * 点开统计行的明细（同手机「用量」面板）：Token 用量（合计、未缓存输入、缓存读写、输出、缓存命中）和会话统计
		 * （轮次、模型 / 工具用时、首 token 平均、输出速度）。哪组没数据就不出那组；不跟「简洁」走，点开就是要看全的。
		 */
		function statsSections(usage, stats, t, own) {
			const sections = [];
			if (usage && typeof usage === "object") {
				const input = usage.uncachedInputTokens || 0, read = usage.cacheReadTokens || 0, write = usage.cacheWriteTokens || 0, output = usage.outputTokens || 0;
				const billed = input + read + write;
				const hit = cacheHitPercent(read, billed);
				sections.push({ key: "tokens", title: own("stats.tokensTitle"), rows: [
					{ key: "total", label: own("stats.total"), value: formatTokens(billed + output, t) },
					{ key: "input", label: own("stats.input"), value: formatTokens(input, t) },
					{ key: "cacheRead", label: own("stats.cacheRead"), value: formatTokens(read, t) },
					{ key: "cacheWrite", label: own("stats.cacheWrite"), value: formatTokens(write, t) },
					{ key: "output", label: own("stats.output"), value: formatTokens(output, t) },
					...(hit === null ? [] : [{ key: "hit", label: own("stats.hit"), value: `${hit}%` }])
				] });
			}
			if (stats && typeof stats === "object") {
				const rows = [];
				if (stats.turns > 0 || stats.steps > 0) rows.push({ key: "rounds", label: own("stats.rounds"), value: own("stats.counts", { turns: String(stats.turns || 0), steps: String(stats.steps || 0) }) });
				if (stats.llmMs > 0) rows.push({ key: "llm", label: own("stats.llm"), value: formatDuration(stats.llmMs, own) });
				if (stats.toolMs > 0) rows.push({ key: "tool", label: own("stats.tool"), value: formatDuration(stats.toolMs, own) });
				if (stats.ttftSteps > 0 && stats.ttftMs > 0) rows.push({ key: "ttft", label: own("stats.ttft"), value: formatDuration(stats.ttftMs / stats.ttftSteps, own) });
				if (stats.decodeMs > 0 && stats.decodeTokens > 0) rows.push({ key: "speed", label: own("stats.speedLabel"), value: own("stats.speed", { tps: formatSpeed(stats.decodeTokens / (stats.decodeMs / 1000)) }) });
				if (rows.length > 0) sections.push({ key: "session", title: own("stats.sessionTitle"), rows });
			}
			return sections;
		}
		/**
		 * 分支会话（侧边对话、「分支到新对话」）只算自己那段：host 的 qiaoBranchUsage（branch-usage.js）有值时，token 四项、
		 * 轮次、步数、模型 / 工具用时换成它的；首 token、输出速度仍用 dsh 的整段平均。没有值（不是分支，或 host 半边没加载）
		 * 时原样用 dsh 的两份。
		 */
		function branchFigures(usage, stats, branch) {
			if (!branch || typeof branch !== "object") return { usage, stats };
			return {
				usage: { uncachedInputTokens: branch.uncachedInputTokens, outputTokens: branch.outputTokens, cacheReadTokens: branch.cacheReadTokens, cacheWriteTokens: branch.cacheWriteTokens },
				stats: { ...(stats && typeof stats === "object" ? stats : {}), turns: branch.turns, steps: branch.steps, llmMs: branch.llmMs, toolMs: branch.toolMs }
			};
		}
		/** 顶掉 dsh 的 activity（几轮几步 · 速度）：一行「总 token · 速度 · 缓存命中」，太窄时省略号，悬停看全；点开是明细。 */
		function createStatsReading(own, form = null) {
			const subscribe = (listener) => {
				const off = form?.subscribe?.(listener);
				return typeof off === "function" ? off : () => {};
			};
			const read = () => statsModeOf(form);
			return function QiaoStatsReading({ useProjection, t }) {
				const mode = useSyncExternalStore(subscribe, read, read);
				const { usage, stats } = branchFigures(useProjection("tokenUsage"), useProjection("sessionStats"), useProjection("qiaoBranchUsage"));
				const parts = statsParts(usage, stats, t, own, mode);
				if (parts.length === 0) return null;
				const text = parts.join(" · ");
				const sections = statsSections(usage, stats, t, own);
				// 明细的样子同右边「上下文」的面板：组标题一行，名称在左、数字靠右。
				const panel = h("div", { className: "qcm-ctx-panel" }, sections.map((section) => h(react.Fragment, { key: section.key },
					h("div", { className: "qcm-ctx-head" }, h("span", null, section.title)),
					h("dl", { className: "qcm-ctx-rows" }, section.rows.map((row) => h("div", { key: row.key, className: "qcm-ctx-row" },
						h("dt", null, row.label),
						h("dd", null, row.value)))))));
				return h("span", { className: "qcm-stat-root", "data-composer-stat": "activity", title: text }, h(ui.Dropdown, {
					side: "top",
					placement: "start",
					width: 260,
					content: panel,
					trigger: h(ui.Button, { variant: "ghost", size: "xs", className: "qcm-stat", "aria-label": own("stats.tokensTitle") },
						h(I.Database, { "aria-hidden": true }),
						h("span", { className: "qcm-stat-text" }, parts.map((part, i) => h(react.Fragment, { key: i }, i > 0 ? h("span", { className: "qcm-stat-sep", "aria-hidden": true }, "·") : null, part))))
				}));
			};
		}
		/** 顶掉 dsh 的 usage（总 token · 缓存命中）：已经并进上面那一行。 */
		function NoStat() {
			return null;
		}
		//#endregion

		/**
		 * `conversation.composer.dock` 里的上下文用量：一条细进度条 +「上下文 42%」，点开是明细（系统提示词 / 工具定义 /
		 * 对话消息）和「现在压缩」（发 `/compact`）。数据和 dsh 自带的圆环同一个 projection（contextPressure / contextBreakdown）。
		 * `t` 是 dsh 的 conversation 命名空间。
		 */
		function createContextMeter(own) {
			return function QiaoContextMeter({ useProjection, useSession, run, t }) {
				const pressure = useProjection("contextPressure");
				const breakdown = useProjection("contextBreakdown");
				const running = useSession?.((s) => s.running) === true;
				const [state, setState] = useState("idle");
				const context = contextOccupancy(pressure);
				if (context === null) return null;
				const high = context.percent >= CONTEXT_WARN_AT;
				const compact = () => {
					setState("busy");
					run("/compact").then(() => setState("idle"), () => setState("failed"));
				};
				const rows = breakdown === undefined || breakdown === null ? [] : [
					{ key: "system", label: t("context.system"), value: `~${formatTokens(breakdown.systemTokens, t)}` },
					{ key: "tools", label: t("context.tools"), value: `~${formatTokens(breakdown.toolsTokens, t)}` },
					{ key: "messages", label: t("context.messages"), value: `~${formatTokens(breakdown.messageTokens, t)}` }
				];
				const panel = h("div", { className: "qcm-ctx-panel" },
					h("div", { className: "qcm-ctx-head" },
						h("span", null, t("context.aria", { percent: `${context.percent}%` })),
						h("span", { className: "qcm-ctx-fig" }, `~${formatTokens(context.usedTokens, t)} / ${formatTokens(context.contextWindow, t)}`)),
					h(ui.Progress, { value: context.percent, size: "sm", tone: high ? "warn" : undefined }),
					// 明细：名称在左、数字靠右，和标题行右边的总数对齐（用户 12-03：Descriptions 的值靠左、字大，挤在中间）。
					rows.length === 0 ? null : h("dl", { className: "qcm-ctx-rows" }, rows.map((row) => h("div", { key: row.key, className: "qcm-ctx-row" },
						h("dt", null, row.label),
						h("dd", null, row.value)))),
					// 「现在压缩」通栏、带图标（用户 12-03：原来的小按钮太小）；失败的那句在它上面。
					state === "failed" ? h("span", { className: "qcm-err", role: "status" }, own("context.compactFailed")) : null,
					h(ui.Button, { block: true, icon: h(CompactGlyph), loading: state === "busy", disabled: running || state === "busy", onClick: compact }, own("context.compact")));
				return h("span", { className: "qcm-ctx-root" }, h(ui.Dropdown, {
					side: "top",
					placement: "end",
					width: 280,
					content: panel,
					trigger: h(ui.Button, { variant: "ghost", size: "xs", className: "qcm-ctx", "data-high": high ? "" : undefined, "aria-label": t("context.aria", { percent: `${context.percent}%` }) },
						h(ui.Progress, { value: context.percent, size: "sm", tone: high ? "warn" : undefined, className: "qcm-ctx-bar", "aria-label": t("context.used") }),
						own("context", { percent: context.percent }))
				}));
			};
		}
		//#endregion

		//#region 引用（qiao.refs）
		/*
		 * 输入框的「引用」（用户 12-11）：别的插件把「这个东西」交给某个对话的输入框——工作台的编辑器里「在聊天里引用」一个片段、
		 * 一个素材，以后别的面板也一样。输入框里是一张卡片（可以删），用户接着打字、自己发送；发出去的消息里是一段
		 *
		 *   <qiao-ref kind="video.clip" label="shot1" detail="0.0–3.0 秒" link="/…/剪辑/项目/film.html#shot1">给模型看的一行</qiao-ref>
		 *
		 * 模型读的就是这段；聊天里显示成卡片（Agent：userText 规则 + conversation.user.text.node；Bot：dsh-qiao-bot 的气泡下面），
		 * 点卡片发 `qiao:ref-open`（detail { ref, where, handled }），认得这个 kind 的插件打开它、把 handled 设成 true。
		 *
		 * 对外是 globalThis[Symbol.for("qiao.refs")]（dsh-qiao-bot、各工作台用；拿不到时就是没有这个功能）：
		 *   add(where, refs, { text, send }?) → 放进去了没有（send：替用户发出去，回 "sent" / "draft" / false，见 addRefs）。where 是 { session }（Agent 会话）或 { chat: "bot:<id>" | "room:<id>" }（Bot 页、群页）。
		 *   clean(ref) / format(ref) / find(text, from) / split(text) / RefChip / open(ref, where)
		 * 引用：{ kind（a-z0-9.-）, label, detail?, link?, icon?（video、image、audio、text、page、file）, text（给模型看的一行）}。
		 * Bot 的输入框归 dsh-qiao-bot：add 发 `qiao:ref`（detail { draftKey, refs, text, handled }）由它接。
		 */
		const REF_KEYS = ["kind", "label", "detail", "link", "icon"];
		const REF_MAX = { kind: 40, label: 120, detail: 120, link: 1000, icon: 20, text: 1500 };
		const refLine = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
		/** 收拾一个引用：字段都是一行、有长度上限；kind 不合格或者既没 label 也没 text 时回 null。 */
		function cleanRef(ref) {
			if (ref === null || typeof ref !== "object") return null;
			const out = {};
			for (const key of [...REF_KEYS, "text"]) {
				const value = refLine(ref[key], REF_MAX[key]);
				if (value !== "") out[key] = value;
			}
			if (!/^[a-z][a-z0-9.-]{0,39}$/.test(out.kind ?? "")) return null;
			if (out.label === undefined && out.text === undefined) return null;
			return out;
		}
		const escRefAttr = (value) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
		const escRefText = (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
		const unescRef = (value) => value.replace(/&(lt|gt|quot|amp);/g, (_m, name) => ({ lt: "<", gt: ">", quot: "\"", amp: "&" })[name]);
		/** 引用 → 消息里的那一段；不合格回空串。 */
		function formatRef(ref) {
			const r = cleanRef(ref);
			if (r === null) return "";
			const attrs = REF_KEYS.filter((key) => r[key] !== undefined).map((key) => ` ${key}="${escRefAttr(r[key])}"`).join("");
			return `<qiao-ref${attrs}>${escRefText(r.text ?? "")}</qiao-ref>`;
		}
		// 前面可以有引用块的「> 」（Agent 的输入框把卡片当引用块发出去）。属性只认 REF_KEYS 里的、双引号的。
		const REF_RE = /(^[ \t]{0,3}>[ \t]?)?<qiao-ref((?:[ \t]+[a-z]+="[^"<>]*")*)[ \t]*>([^<]*)<\/qiao-ref>/gm;
		/** 从 from 起找下一段引用：{ start, end, ref }；没有回 undefined。 */
		function findRef(text, from = 0) {
			if (typeof text !== "string") return void 0;
			REF_RE.lastIndex = from;
			for (let m = REF_RE.exec(text); m !== null; m = REF_RE.exec(text)) {
				const raw = { text: unescRef(m[3]) };
				for (const a of m[2].matchAll(/([a-z]+)="([^"]*)"/g)) if (REF_KEYS.includes(a[1])) raw[a[1]] = unescRef(a[2]);
				const ref = cleanRef(raw);
				if (ref !== null) return { start: m.index, end: m.index + m[0].length, ref };
			}
			return void 0;
		}
		/** 一条消息拆成正文和引用：{ body, refs }（引用拿掉后多出来的空行收掉）。 */
		function splitRefs(text) {
			const value = typeof text === "string" ? text : "";
			const refs = [];
			let body = "";
			let at = 0;
			for (let found = findRef(value, 0); found !== undefined; found = findRef(value, found.end)) {
				body += value.slice(at, found.start);
				refs.push(found.ref);
				at = found.end;
			}
			if (refs.length === 0) return { body: value, refs };
			body = (body + value.slice(at)).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
			return { body, refs };
		}
		/** 卡片的图标（qiao-ui）：引用自己说的 icon，认不出来用链接。 */
		function refIcon(icon) {
			const I = ui.Icons;
			const C = { video: I.Video, image: I.Image, audio: I.Mic, text: I.Type, page: I.Doc, file: I.File, folder: I.Folder }[icon] ?? I.Link;
			return C ? h(C, { size: 14 }) : null;
		}
		/** 点卡片：交给认得这个 kind 的插件（qiao:ref-open）。没人认就什么都不做。 */
		function openRef(ref, where) {
			const detail = { ref, where, handled: false };
			try {
				window.dispatchEvent(new CustomEvent("qiao:ref-open", { detail }));
			} catch {}
			return detail.handled;
		}
		/** 引用卡片（输入框里、消息里共用）：图标、标题、补充说明；悬停看给模型的那一行。onRemove 有就带 ×。 */
		function RefChip({ item, onOpen, onRemove, removeLabel }) {
			const body = [h("span", { key: "i", className: "qcm-ref-icon" }, refIcon(item.icon)), h("span", { key: "l", className: "qcm-ref-label" }, item.label ?? item.text), item.detail ? h("span", { key: "d", className: "qcm-ref-detail" }, item.detail) : null];
			const title = item.text ?? item.label;
			const main = onOpen ? h("button", { type: "button", className: "qcm-ref-main", title, onClick: onOpen }, body) : h("span", { className: "qcm-ref-main", title }, body);
			return h("span", { className: "qcm-ref", "data-qiao-ref": item.kind }, main, onRemove ? h("button", { type: "button", className: "qcm-ref-x", "aria-label": removeLabel, title: removeLabel, onClick: onRemove }, h(ui.Icons.Close, { size: 12 })) : null);
		}
		/** 一排卡片（消息下面那排）。 */
		function RefRow({ refs, where }) {
			if (!Array.isArray(refs) || refs.length === 0) return null;
			return h("span", { className: "qcm-ref-row" }, refs.map((item, index) => h(RefChip, { key: index, item, onOpen: () => openRef(item, where) })));
		}
		/** Agent 的输入框：conversation.input.overlay 里一个看不见的锚点登记每个会话的 inputActions。 */
		const agentInputs = new Map();
		function RefInputAnchor({ sessionId, inputActions }) {
			useEffect(() => {
				if (!sessionId || typeof inputActions?.insertQuote !== "function") return;
				const set = agentInputs.get(sessionId) ?? new Set();
				const entry = { actions: inputActions };
				set.add(entry);
				agentInputs.set(sessionId, set);
				return () => {
					set.delete(entry);
					if (set.size === 0 && agentInputs.get(sessionId) === set) agentInputs.delete(sessionId);
				};
			}, [sessionId, inputActions]);
			return null;
		}
		/** 卡片在 Agent 输入框里的样子（dsh 的引用块：label 是块上的字，title / detail / body 是悬停卡）。 */
		const refSummary = (ref) => ({ label: [ref.label ?? ref.text, ref.detail].filter(Boolean).join(" · "), title: ref.label ?? ref.text, detail: ref.detail, body: ref.text ?? "" });
		/** 放进 Agent 会话的输入框：每个引用一个引用块，text 接在后面。 */
		function addToSession(sessionId, refs, text) {
			const entry = [...(agentInputs.get(sessionId) ?? [])].at(-1);
			if (entry === undefined) return false;
			let added = false;
			for (const ref of refs) if (entry.actions.insertQuote(formatRef(ref), refSummary(ref))) added = true;
			if (text !== "" && typeof entry.actions.captureInsertion === "function" && typeof entry.actions.insertText === "function") {
				if (entry.actions.insertText(text, entry.actions.captureInsertion())) added = true;
			}
			return added;
		}
		/**
		 * 放进 Agent 会话的输入框并发出去。输入框里原来有字（光标不在开头）时只放进去、不发：dsh 的 submit 发的是整个草稿，
		 * 不能把用户没写完的话一起发了；这时回 "draft"，用户自己点发送。
		 */
		function sendToSession(sessionId, refs, text) {
			const entry = [...(agentInputs.get(sessionId) ?? [])].at(-1);
			if (entry === undefined) return false;
			const span = typeof entry.actions.captureInsertion === "function" ? entry.actions.captureInsertion() : null;
			const empty = span !== null && span.start === 0 && span.end === 0;
			if (!addToSession(sessionId, refs, text)) return false;
			if (!empty || typeof entry.actions.submit !== "function") return "draft";
			entry.actions.submit();
			return "sent";
		}
		/** 放进 Bot 页、群页的输入框：dsh-qiao-bot 接 qiao:ref。send 时它直接发出去，不动输入框里的草稿（detail.sent）。 */
		function addToChat(chat, refs, text, send = false) {
			const detail = { draftKey: chat, refs, text, send: send === true, handled: false, sent: false };
			try {
				window.dispatchEvent(new CustomEvent("qiao:ref", { detail }));
			} catch {}
			if (!send) return detail.handled === true;
			return detail.handled !== true ? false : detail.sent === true ? "sent" : "draft";
		}
		/** 对外的 add：where { session } | { chat }；refs 一个或几个；text 是跟着的一段话（「问问这是怎么做的」）。 */
		/**
		 * send：放进去以后替用户发出去（工作台的动作，比如「发布到 3 个平台」：用户在工作台里点了按钮、确认过）。
		 * 回 "sent"（发出去了）、"draft"（只放进了输入框：Agent 输入框里原来有字，不替用户把没写完的话一起发）或 false。
		 * 不带 send 时照旧回 true / false。
		 */
		function addRefs(where, refs, { text = "", send = false } = {}) {
			const list = (Array.isArray(refs) ? refs : [refs]).map(cleanRef).filter(Boolean).slice(0, 20);
			const said = typeof text === "string" ? text.trim().slice(0, 4000) : "";
			if (list.length === 0 && said === "") return false;
			if (typeof where?.session === "string" && where.session !== "") return send ? sendToSession(where.session, list, said) : addToSession(where.session, list, said);
			if (typeof where?.chat === "string" && /^(bot|room):/.test(where.chat)) return addToChat(where.chat, list, said, send);
			return false;
		}
		/** 消息里的规则（dsh-client-ui-conversation 的 userText 规则表）：一段 <qiao-ref> 是一个节点。 */
		const refRule = {
			id: "qiao-ref",
			order: 4,
			match(text, from) {
				const found = findRef(text, from);
				return found === undefined ? void 0 : { id: "qiao-ref", start: found.start, end: found.end, data: found.ref };
			}
		};
		const REF_CSS =
			".qcm-ref-row{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0}" +
			".qcm-ref{display:inline-flex;align-items:center;max-width:100%;vertical-align:middle;border-radius:var(--qu-r-md);background:color-mix(in srgb,var(--qu-fg) 6%,transparent);color:var(--qu-fg);font-size:var(--qu-fs-sm);line-height:round(nearest, 1.4em, 1px)}" +
			".qcm-ref-main{display:inline-flex;align-items:center;gap:6px;min-width:0;padding:3px 8px;border:0;background:none;color:inherit;font:inherit;text-align:left}" +
			"button.qcm-ref-main{cursor:pointer;border-radius:inherit}button.qcm-ref-main:hover{background:var(--qu-hover)}" +
			".qcm-ref-icon{display:inline-flex;flex:none;color:var(--qu-muted)}" +
			".qcm-ref-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:var(--qu-fw-medium)}" +
			".qcm-ref-detail{flex:none;color:var(--qu-muted)}" +
			".qcm-ref-x{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;margin-right:4px;padding:0;border:0;border-radius:var(--qu-r-sm);background:none;color:var(--qu-muted);cursor:pointer}" +
			".qcm-ref-x:hover{background:var(--qu-hover);color:var(--qu-fg)}";
		const refsService = { version: 1, add: addRefs, clean: cleanRef, format: formatRef, find: findRef, split: splitRefs, open: openRef, RefChip, RefRow };
		//#endregion
		//#region 样式
		// 只认 dsh 的 data-* 属性（不认哈希类名），只改外形不碰结构；颜色都是 qiao-ui 令牌。属性写两遍是为了压过 dsh
		// CSS module 里同等的单类选择器，不靠样式表的先后。
		const CARD = "[data-composer-card][data-composer-card]";
		/** dsh 画的几块（卡片、编辑区、＋、发送、停止）拿不到组件，外观用 ui.skin.css 从 qiao-ui 取，不在这里抄样式值。 */
		const SKIN_BTN = { variant: "secondary", size: "toolbar", iconOnly: true };
		const PRIMARY_BTN = { variant: "primary", size: "toolbar", iconOnly: true };
		const CSS =
			// 卡片：qiao-ui 输入卡（描边、卡片投影、2xl 圆角、聚焦光圈）；计划模式换青色。新会话页（hero）同一张。
			ui.skin.css("composer", CARD) +
			ui.skin.css("composer", `${CARD}:has([data-qcm-plan=on])`, { base: false, tone: "teal" }) +
			// 宿主那边的：去掉 dsh 自己的描边色，留出顶部和行距。
			`${CARD}{--dsw-elevation-stroke-color:transparent;padding-top:10px;gap:8px}` +
			// 还没选项目时整张卡是「选项目」的按钮，dsh 用 ::after 画一圈虚线：这时去掉实线描边和光圈，虚线跟着新圆角。
			`${CARD}::after{border-radius:inherit}` +
			`${CARD}:has([data-composer-input][aria-haspopup=menu]){border-color:transparent;box-shadow:none}` +
			// 编辑区：字号、行高仍跟「设置 → 字号」（dsh 的 --dsh-content-font-*）；颜色、占位、下方虚线走 qiao-ui。
			ui.skin.css("editable", `${CARD} [data-input-scroll] [contenteditable]`) +
			ui.skin.css("editable-placeholder", `${CARD} [data-composer-placeholder]`) +
			ui.skin.css("composer-body", `${CARD} [data-input-scroll]`) +
			// 上下对称（用户 12-03：虚线偏上、工具行没居中）：卡片顶到文字 = 文字到虚线 = 14（顶 10 + 文字区上 4；文字区下补 6 +
			// dsh 自带 8）；工具行在虚线下的带子里上下各 8（卡片 gap 8 + 行顶 0，行底 8；dsh 原来是 2 / 6）。
			`${CARD}>[data-input-scroll]{padding-bottom:6px}` +
			`${CARD}>[data-input-scroll]+div{padding-top:0;padding-bottom:8px}` +
			// 拖出来的高度（<html> 上的 --qcm-input-h）：文字区至少这么高，内容多时还能长到 max(它, dsh 的上限)。新会话页不用。
			`html[data-qcm-input-h] ${CARD}:not(${HERO} *) [data-input-scroll]{min-height:var(--qcm-input-h);max-height:max(var(--qcm-input-h),var(--dsh-composer-text-max-height,336px))}` +
			// 上边缘的拖动条：压在卡片上沿、不占位，只有鼠标形状；拖动时整页都是这个形状、不选中文字。
			".qcm-grip{position:absolute;top:-4px;left:16px;right:16px;height:9px;z-index:1;cursor:ns-resize;touch-action:none;outline:none}" +
			".qcm-grip:focus-visible{border-radius:var(--qu-r-sm);box-shadow:0 0 0 2px var(--qu-primary)}" +
			"html[data-qcm-resizing],html[data-qcm-resizing] *{cursor:ns-resize!important;user-select:none!important}" +
			// 拖动中消息列表先藏（只是不画，排版和滚动位置都不动），松手再显示。
			"html[data-qcm-resizing] [data-chat-flow]{visibility:hidden}" +
			// 轨迹、统计这些铺满整页、输入框浮在上面的视图（dsh 给根元素打 data-conversation-composer-overlay）也一起藏，
			// 不然提示压在轨迹表上（用户 12-03）。
			"html[data-qcm-resizing] [data-conversation-composer-overlay]{visibility:hidden}" +
			// 「回到底部」也一起藏（用户 12-03）。选择器同 dsh-qiao-chat 的 TO_BOTTOM_SLOT（dsh ChatView 的按钮，不是 slot）。
			"html[data-qcm-resizing] [data-conversation-scroll] div:has(>div>[data-chat-turn-spacer])+div>button{visibility:hidden}" +
			// 空出来那块中间的提示：图标 + 一行灰字，不接鼠标。
			".qcm-resize-hint{position:fixed;z-index:var(--qu-z-pop,1020);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:var(--qu-s-2);color:var(--qu-subtle);font-size:var(--qu-fs-sm);pointer-events:none}" +
			// 新会话页（hero）的输入框不能拖，拖出来的高度也不用在它身上。
			`${HERO} .qcm-grip{display:none}` +
			// InputBar 里直接画的三颗按钮（不是 slot）：qiao-ui secondary 凸起图标钮，toolbar 26 档。
			// 左下「＋」（dsh 的指令菜单按钮，aria-haspopup=listbox）
			ui.skin.css("button", `${CARD} button[aria-haspopup="listbox"]:not(.qu-btn)`, SKIN_BTN) +
			// 发送 / 继续生成（InputBar 的主按钮，总带 aria-busy）：qiao-ui primary 实心钮，主题色底、浅色箭头（用户 12-03：
			// 深色底浅色图标）；空输入时照常变淡。dsh 按下时有缩放，先清掉，按下效果用 qiao-ui 的。
			`${CARD} button[aria-busy]:not(.qu-btn){transform:none}` +
			ui.skin.css("button", `${CARD} button[aria-busy]:not(.qu-btn)`, PRIMARY_BTN) +
			// 发送中的转圈不用 dsh 自己那张图：发送中和平时是同一个 <svg>（React 复用节点，只摘掉转圈的 class 换成箭头），
			// WebKit 合成层上的旋转动画有时摘不掉，箭头就一直转，切会话重建输入框才好（看桌面 #35）。
			// 改成按钮的伪元素来画，data-sending 一去伪元素整个没了；按钮里的图永远不带动画，发送中先藏起来。
			`${CARD} button[aria-busy]:not(.qu-btn)>svg{animation:none}` +
			`${CARD} button[data-sending]:not(.qu-btn){position:relative}` +
			`${CARD} button[data-sending]:not(.qu-btn)>svg{visibility:hidden}` +
			`${CARD} button[data-sending]:not(.qu-btn)::after{content:"";position:absolute;inset:0;margin:auto;width:14px;height:14px;border-radius:50%;background:conic-gradient(from 90deg,transparent 0 15%,currentColor);-webkit-mask:radial-gradient(farthest-side,transparent calc(100% - 2px),currentColor 0);mask:radial-gradient(farthest-side,transparent calc(100% - 2px),currentColor 0);animation:qu-spin .8s linear infinite}` +
			// 停止（运行中主按钮变成方块，或子任务旁单独那颗）：和发送同一种实心钮，发送→停止不换底色。
			`${CARD} button:not(.qu-btn):has(>svg>rect[rx="3"]){transform:none}` +
			ui.skin.css("button", `${CARD} button:not(.qu-btn):has(>svg>rect[rx="3"])`, PRIMARY_BTN) +
			// 右边「模型 ↔ 发送」多出来的一截：dsh 的 activity 盒子里总有个 display:contents 的槽位锚点，没有语音输入时
			// 锚点是空的，但盒子本身不算 :empty，零宽还占一个 12px 的 gap（dsh 的 .activity:empty 永远不生效）。
			// 锚点空着就把盒子收掉，模型到发送就和左边 ＋ 到下一颗一样是一个 gap。
			`${CARD} div:has(>[data-slot="conversation.input.activity"]:empty){display:none}` +
			// 左边的权限按钮、开着时的「计划模式 ×」：toolbar 26 档的 ghost 灰字小按钮（和模型按钮一样）；完全权限是红字。
			".qcm-perm,.qcm-plan{color:var(--qu-muted)}" +
			".qcm-perm[data-qcm-permission=danger-full-access]{color:var(--qu-danger-text)}" +
			// 对话页窄了（dsh 的工具行是尺寸容器）：权限只留图标和小箭头，名字在悬停提示和读屏文字里（用户 12-14）。
			"@container (max-width:480px){.qcm-perm-text{display:none}}" +
			".qcm-plan[data-qcm-plan=on]{color:var(--qu-fg);background:color-mix(in srgb,var(--qu-accent-teal) 14%,transparent)}" +
			".qcm-opt{display:inline-flex;align-items:center;gap:var(--qu-s-2)}" +
			".qcm-plan-wrap{display:inline-flex;align-items:center;gap:var(--qu-s-1)}" +
			".qcm-err{color:var(--qu-danger-text);font-size:var(--qu-fs-xs);white-space:nowrap}" +
			".qcm-confirm-text{margin:0 0 var(--qu-s-3)}" +
			// 附件条：卡片顶上一排，放不下横向滚。
			".qcm-att{display:flex;gap:var(--qu-s-2);padding:0 12px;overflow-x:auto;scrollbar-width:none}" +
			".qcm-att:empty{display:none}" +
			".qcm-att::-webkit-scrollbar{display:none}" +
			".qcm-file{flex:none;width:200px}" +
			".qcm-file-wrap{display:inline-flex;flex:none}" +
			// 拖文件进窗口时的整页提示（Dropzone 的样子，只是提示，不接事件：落点由整页监听收）。
			".qcm-drop-mask{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:var(--qu-s-6,24px);background:color-mix(in srgb,var(--qu-bg) 72%,transparent);pointer-events:none}" +
			".qcm-drop{width:min(420px,100%);background:var(--qu-bg);box-shadow:var(--qu-shadow-pop)}" +
			".qcm-drop-desc{margin-top:var(--qu-s-1);color:var(--qu-subtle);font-size:var(--qu-fs-xs)}" +
			// 排队条：输入框正上方，和输入卡同宽（出错卡、额度横幅、专家条、批注条同一算法，用户 12-03）。
			".qcm-queue{box-sizing:border-box;width:calc(100% - 2 * var(--dsh-composer-side-clearance,0px));max-width:var(--dsh-composer-card-max-width,776px);margin:0 auto var(--qu-s-2);padding:var(--qu-s-1) var(--qu-s-2);border:1px solid var(--qu-border);border-radius:var(--qu-r-xl);background:var(--qu-surface);display:flex;flex-direction:column;gap:2px}" +
			".qcm-q-head{align-self:flex-start;color:var(--qu-muted)}" +
			".qcm-q-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}" +
			".qcm-q-row{display:flex;align-items:center;gap:var(--qu-s-2);min-height:28px;padding:0 var(--qu-s-1);font-size:var(--qu-fs-sm);color:var(--qu-fg)}" +
			".qcm-q-row[data-pending]{color:var(--qu-muted)}" +
			".qcm-q-lead{display:inline-flex;color:var(--qu-subtle)}" +
			".qcm-q-text{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}" +
			".qcm-q-edit{flex:1;min-width:0}" +
			".qcm-q-files{display:inline-flex;gap:var(--qu-s-1);flex:none}" +
			".qcm-q-thumb{display:inline-block;width:24px;height:24px;border-radius:var(--qu-r-sm);object-fit:cover;background:var(--qu-fill)}" +
			".qcm-q-file{max-width:160px}" +
			".qcm-q-acts{display:inline-flex;align-items:center;gap:2px;flex:none}" +
			".qcm-q-status{color:var(--qu-subtle);font-size:var(--qu-fs-xs);white-space:nowrap}" +
			// 上下文用量：卡片下面一行灰字 + 28px 的细条；快满时条变成提醒色。
			".qcm-ctx-root{display:inline-flex;flex:none}" +
			// 统计行（顶掉 dsh 的两项）：图标 + 一行灰字，等宽数字；窄了省略号。
			// 字号跟右边「上下文」（qiao-ui xs 按钮）一样（用户 12-03：原来沿用外层正文字号，比上下文大一号）。
			// 整行是个 xs 幽灵按钮（点开明细），外面那层只是给 dock 裁剪用的壳；按钮可以缩，文字省略号。
			".qcm-stat-root{display:inline-flex;min-width:0}" +
			".qcm-stat.qcm-stat{min-width:0;max-width:100%;gap:6px;color:var(--qu-subtle);font-size:var(--qu-fs-xs);font-variant-numeric:tabular-nums}" +
			".qcm-stat>svg{flex:none;width:12px;height:12px}" +
			".qcm-stat-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
			".qcm-stat-sep{margin:0 6px}" +
			// 卡片下面统计那一行固定高（用户 12-03：数字变了、上下文按钮出现时行变高，把上面的编辑器往上挤）：dsh 只给了
			// 最低 22px；这里定死 22px（跟「设置 → 字号」的次要字号差一起变），各项不折行，放不下就截掉。新会话页不管。
			`${CARD}:not(${HERO} *)+[data-composer-dock]{height:calc(22px + var(--dsh-content-font-delta-secondary,0px));min-height:0;overflow:hidden;flex-wrap:nowrap}` +
			`${CARD}:not(${HERO} *)+[data-composer-dock]>*{flex-wrap:nowrap;white-space:nowrap;min-width:0}` +
			// 窄了先压 dsh 的统计项（轮数、tok/s、缓存命中），超出的裁掉、文字省略号（dsh 的 label 自带，悬停看全）；右边「上下文」
			// 不压。原来只给了 min-width:0 没裁，「缓存命中 80%」溢出去压在上下文细条上（用户 12-03）。
			`${CARD}:not(${HERO} *)+[data-composer-dock]>:not(.qcm-ctx-root){overflow:hidden}` +
			`${CARD}:not(${HERO} *)+[data-composer-dock] [data-composer-stat],${CARD}:not(${HERO} *)+[data-composer-dock] [data-composer-stat] *{min-width:0}` +
			// 上一条只裁到 dsh 的 slot 外壳（display:contents，overflow 不生效），统计项照样溢出压在细条上（用户 12-03「又重叠了」）。
			// 裁在每个统计项自己身上。
			`${CARD}:not(${HERO} *)+[data-composer-dock] [data-composer-stat]{overflow:hidden;flex:0 1 auto}` +
			".qcm-ctx{color:var(--qu-subtle);font-size:var(--qu-fs-xs);font-variant-numeric:tabular-nums;gap:6px}" +
			".qcm-ctx[data-high]{color:var(--qu-muted)}" +
			// 细条定宽：类名写两遍。只写一个类时和 qiao-ui 的 .qu-progress{width:100%} 一样重，谁赢看 <style> 的先后；dsh 热重载
			// dsh-qiao-ui 时会把它的样式摘掉再追加到 <head> 末尾，排到本插件后面，细条就变成 100%（按钮内容宽），按钮居中排布
			// 溢出两边，细条往左伸出去压在「缓存命中」上（用户 12-03，之前两次只裁统计项，没找到这个根因）。
			".qcm-ctx-bar.qcm-ctx-bar{width:28px;flex:none}" +
			".qcm-ctx-panel{display:flex;flex-direction:column;gap:var(--qu-s-2);padding:var(--qu-s-3);font-size:var(--qu-fs-sm)}" +
			".qcm-ctx-head{display:flex;align-items:baseline;gap:var(--qu-s-2);color:var(--qu-fg)}" +
			".qcm-ctx-fig{margin-left:auto;color:var(--qu-subtle);font-size:var(--qu-fs-xs);font-variant-numeric:tabular-nums}" +
			".qcm-ctx-rows{display:flex;flex-direction:column;gap:2px;margin:0}" +
			".qcm-ctx-row{display:flex;align-items:center;justify-content:space-between;gap:var(--qu-s-3);min-height:24px}" +
			".qcm-ctx-row dt{color:var(--qu-muted)}" +
			".qcm-ctx-row dd{margin:0;color:var(--qu-fg);font-variant-numeric:tabular-nums}" +
			// dsh 卡片下面自带的上下文圆环（InputBar 里直接画，不是 slot）：用上面这个替掉，只留一个。认法：卡片下方那排里、
			// 不是我们的、按钮带 aria-haspopup=dialog 且图标是两个圆的那一格。
			"[data-composer-dock]>:not(.qcm-ctx-root):has(button[aria-haspopup=dialog]>svg>circle+circle){display:none}";
		const STYLE = "style[data-plugin-css='dsh-qiao-composer/main']";
		function installCss() {
			if (document.querySelector(STYLE) !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-composer";
			tag.dataset.pluginCss = "dsh-qiao-composer/main";
			tag.textContent = CSS + REF_CSS;
			document.head.appendChild(tag);
		}
		function removeCss() {
			document.querySelector(STYLE)?.remove();
		}
		//#endregion

		//#region 调试剧本的「/」命令
		/**
		 * 开发版的「调试剧本」模型（提供方 qiao-debug，dsh-qiao-devchat 注册，正式版没有）认的关键词。前面一段同
		 * dsh-qiao-devchat/script.js 的 KEYWORDS，顺序也一样（scripts/composer 的测试对着查，改了剧本测试会提醒）；
		 * 后面两个不换场景：「继续」是截断之后接着写，「快速」是修饰词（节奏快四倍）。「全流程」是什么关键词都不带，不列。
		 * 这个插件拿不到 devchat 的模块，所以放一份。
		 */
		const DEBUG_PROVIDER = "qiao-debug";
		const DEBUG_KEYWORDS = [
			{ word: "帮助", id: "help" },
			{ word: "出错", id: "error" },
			{ word: "额度", id: "quota" },
			{ word: "网络", id: "network" },
			{ word: "截断", id: "cut" },
			{ word: "并行", id: "parallel" },
			{ word: "连续", id: "chain" },
			{ word: "长文", id: "long" },
			{ word: "抖动", id: "jitter" },
			{ word: "工作台", id: "workbench" },
			{ word: "继续", id: "resume" },
			{ word: "快速", id: "fast", modifier: true }
		];
		/** 按「/」后面打的字过滤：关键词里有它，或场景名（英文）以它开头。 */
		function debugMatches(query) {
			const lower = query.toLowerCase();
			return DEBUG_KEYWORDS.filter((entry) => entry.word.includes(query) || entry.id.startsWith(lower));
		}
		/**
		 * 选中一条：把「/xxx」换成关键词本身（不带斜杠，剧本按关键词认）。「快速」换成「快速 /」，
		 * 光标停在新的「/」后面，dsh 重新认出光标处的「/」把菜单弹出来，接着选一个场景
		 * （rc.5 的 input-trigger 不看 continue，facade.ts 里是 void keepCompleting；留着给以后的版本）。
		 */
		function debugPickText(entry) {
			return entry.modifier === true ? { text: `${entry.word} /`, continue: true } : { text: `${entry.word} ` };
		}
		/**
		 * 往 dsh 的「/」菜单（ctx.inputTriggers，dsh-client-ui-input-trigger）加一组来源：会话当前的模型是调试剧本时才有候选，
		 * 否则返回空、菜单里不出这一组。dsh 自己的指令（command）、技能（skill）照旧，这一组排在它们后面（order 100），
		 * 不参与 Space / Enter 的指令判定（没有 matchSpace / matchEnter），不会把指令盖掉。
		 * @param isDebug - (sessionId) => 这个会话现在选的是不是调试剧本。
		 * @param t - 本插件的文案（debug.*）。
		 */
		function createDebugSource(isDebug, t) {
			return {
				trigger: "/",
				name: "qiao-debug",
				order: 100,
				// 每条候选自己带分组名（debug.section）；不让 dsh 再画来源名「qiao-debug」那一行标题（等待时、漏了 section 时会露出来）。
				showGroupTitle: false,
				candidates: async (session, request) => {
					if (!isDebug(session.sessionId)) return [];
					return debugMatches(request.query).map((entry) => ({ name: entry.word, value: entry.id, description: t(`debug.${entry.id}`), section: t("debug.section") }));
				},
				onPick: ({ candidate }) => {
					const entry = DEBUG_KEYWORDS.find((item) => item.id === candidate.value);
					return entry === undefined ? undefined : debugPickText(entry);
				}
			};
		}
		/** 会话当前的模型（ui-model-selection 的目录，和模型按钮显示的是同一个）的提供方是不是调试剧本；拿不到就当不是。 */
		function debugSessionOf(models) {
			return (sessionId) => {
				try {
					return models.directoryFor(sessionId).store.getSnapshot().current?.provider === DEBUG_PROVIDER;
				} catch {
					return false;
				}
			};
		}
		//#endregion

		const inject = ["locale", "slots"];
		/**
		 * 各块各自等自己要的服务（ctx.inject）：没装计划模式、权限预设这类时只少那一块。每块的注册都在一个 effect 里，
		 * 插件或服务卸载时一起释放。
		 * @param ctx - 客户端上下文。
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-composer: dictionaries");
			const own = ctx.locale.bind(NS);
			ctx.effect(() => {
				installCss();
				return removeCss;
			}, "qiao-composer: composer CSS");

			// 权限、计划、上下文用量里的「现在压缩」：都是在会话里执行一行指令。
			ctx.inject(["slots", "remote", "remote.commands"], (scope) => {
				const execute = (sessionId, line) => runCommand((...args) => scope.remote.commands.execute(...args), sessionId, line);
				const Plan = createPlanToggle(own);
				const ContextMeter = createContextMeter(own);
				scope.effect(() => {
					const live = [
						scope.slots.inject("conversation.input.plan", () => scope.slots.register({
							name: "conversation.input.plan",
							priority: -1,
							inject: (sessionId) => ({ run: (line) => execute(sessionId, line) })
						}, Plan)),
						scope.slots.inject("conversation.composer.dock", () => scope.slots.register({
							name: "conversation.composer.dock",
							id: "qiao-context",
							order: 10,
							locale: CONVERSATION_NS,
							inject: (sessionId) => ({ run: (line) => execute(sessionId, line) })
						}, ContextMeter))
					];
					return () => {
						for (const dispose of live.reverse()) dispose();
					};
				}, "qiao-composer: plan toggle and context meter");
			});

			// 统计行：同 id、priority -1 顶掉 dsh 自带的两项（dsh-client-ui-chat 的 activity / usage），跟着设置「性能与用量」
			// 的简洁 / 详细走。拿不到设置服务时不顶，dsh 自带的两项照旧。
			ctx.inject(["slots", "configForms"], (scope) => {
				const StatsReading = createStatsReading(own, scope.configForms.get?.(STATS_SETTINGS_NS) ?? null);
				scope.effect(() => {
					const live = [
						scope.slots.inject("conversation.composer.dock", () => scope.slots.register({
							name: "conversation.composer.dock",
							id: "activity",
							order: 0,
							priority: -1,
							locale: CONVERSATION_NS
						}, StatsReading)),
						scope.slots.inject("conversation.composer.dock", () => scope.slots.register({
							name: "conversation.composer.dock",
							id: "usage",
							order: 1,
							priority: -1
						}, NoStat))
					];
					return () => {
						for (const dispose of live.reverse()) dispose();
					};
				}, "qiao-composer: stats row");
			});

			ctx.inject(["slots", "remote", "remote.commands", "remote.permissionPresets", "connection"], (scope) => {
				const catalog = createPermissionCatalog({
					read: () => scope.remote.permissionPresets.catalog(),
					onChanged: (listener) => scope.remote.$on("permission-presets/catalog-changed", listener),
					generation: scope.connection.generation
				});
				scope.effect(() => {
					const dispose = scope.slots.inject("conversation.input.permission", () => scope.slots.register({
						name: "conversation.input.permission",
						priority: -1,
						locale: PERMISSION_NS,
						inject: (sessionId) => ({
							catalog,
							select: (preset) => runCommand((...args) => scope.remote.commands.execute(...args), sessionId, `/permission ${preset}`).then(() => true)
						})
					}, QiaoPermission));
					return () => {
						dispose();
						catalog.dispose();
					};
				}, "qiao-composer: permission picker");
			});

			ctx.inject(["slots", "fileDrag"], (scope) => {
				const heights = createHeightStore({ root: document.documentElement, post: postPrefs });
				void heights.load();
				scope.effect(() => () => heights.clear(), "qiao-composer: input height");
				// Bot 模式的输入框（dsh-qiao-bot）用同一个高度：拿这个 store 画自己的拖动条（get / set / save / subscribe）。
				scope.effect(() => {
					const shared = { get: heights.get, set: heights.set, save: heights.save, subscribe: heights.subscribe, min: MIN_HEIGHT, max: () => maxHeight(window) };
					globalThis[HEIGHT_GLOBAL] = shared;
					return () => {
						if (globalThis[HEIGHT_GLOBAL] === shared) delete globalThis[HEIGHT_GLOBAL];
					};
				}, "qiao-composer: shared input height");
				const Attachments = createAttachments({ store: heights, label: own("resize"), hint: own("resize.hint") });
				scope.effect(() => {
					const live = [
						scope.slots.inject("conversation.input.attachments", () => scope.slots.register({
							name: "conversation.input.attachments",
							priority: -1,
							locale: CONVERSATION_NS,
							inject: () => ({ readFileDrag: (transfer) => scope.fileDrag.read(transfer) })
						}, Attachments))
					];
					return () => {
						for (const dispose of live.reverse()) dispose();
					};
				}, "qiao-composer: attachments");
			});

			ctx.inject(["slots", "conversation", "sessions", "uiConversation"], (scope) => {
				scope.effect(() => scope.slots.inject("conversation.input.dock", () => scope.slots.register({
					name: "conversation.input.dock",
					id: "queue",
					order: 20,
					priority: -1,
					locale: CONVERSATION_NS,
					inject: (sessionId) => {
						const actx = scope.sessions.scope(sessionId);
						if (actx === undefined) throw new Error(`qiao-composer queue: session "${sessionId}" resolved no scope`);
						const conversation = actx.get("conversation");
						if (conversation === undefined) throw new Error("qiao-composer queue: conversation service unavailable");
						return {
							updateQueue: (itemId, action) => conversation.updateQueue(itemId, action),
							notify: (level, text) => conversation.input.for(actx).notify(level, text),
							loadImage: (attachment) => scope.uiConversation.imageUrl(sessionId, attachment)
						};
					}
				}, QiaoQueue)), "qiao-composer: queue strip");
			});

			// 引用（qiao.refs）：对外的服务、Agent 输入框的锚点、消息里的卡片。
			ctx.effect(() => {
				const key = Symbol.for("qiao.refs");
				globalThis[key] = refsService;
				return () => {
					if (globalThis[key] === refsService) delete globalThis[key];
				};
			}, "qiao-composer: refs service");
			ctx.inject(["slots"], (scope) => {
				scope.effect(() => scope.slots.inject("conversation.input.overlay", () => scope.slots.register({
					name: "conversation.input.overlay",
					id: "qiao-refs",
					order: 95,
					locale: NS
				}, RefInputAnchor)), "qiao-composer: refs input anchor");
			});
			ctx.inject(["slots", "uiConversation"], (scope) => {
				if (typeof scope.uiConversation?.userText?.register !== "function") return;
				scope.effect(() => scope.uiConversation.userText.register(refRule), "qiao-composer: refs message rule");
				// 消息里：卡片单独一行（「消息下面带引用卡片」，用户 12-11）；队列预览这类不能点的地方也是卡片，只是不能点。
				function RefNode({ node, interactive, sessionId }) {
					const item = node.data;
					return h("span", { className: "qcm-ref-row" }, h(RefChip, { item, onOpen: interactive ? () => openRef(item, { session: sessionId }) : undefined }));
				}
				scope.effect(() => scope.slots.inject("conversation.user.text.node", () => scope.slots.register({
					name: "conversation.user.text.node",
					key: "qiao-ref",
					locale: NS,
					inject: (sessionId) => ({ sessionId })
				}, RefNode)), "qiao-composer: refs message card");
			});

			// 调试剧本的「/」命令：并进 dsh 自己的「/」菜单（另一组），不自己画菜单。directoryFor 读 ctx.remote.session，
			// 所以同 dsh-qiao-model 一起等 sessions、remote、remote.session。
			ctx.inject(["inputTriggers", "modelDirectories", "sessions", "remote", "remote.session"], (scope) => {
				const source = createDebugSource(debugSessionOf(scope.modelDirectories), own);
				scope.effect(() => scope.inputTriggers.registerSource(source), "qiao-composer: debug-script slash commands");
			});
		}
		exports.apply = apply;
		exports.inject = inject;
		/** 只给 scripts/composer/*.test.mjs 用。 */
		exports.__test = {
			DICTS, CSS, runCommand,
			FULL_ACCESS, AUTO_REVIEW, displayPresetName, permissionLabel, permissionDescription, permissionChoice, confirmationCopy, createPermissionCatalog, QiaoPermission,
			planTarget, planCommand, createPlanToggle,
			attachmentView, droppedDirectories, installDropEvents, createAttachments,
			MIN_HEIGHT, MAX_HEIGHT, clampHeight, createHeightStore, InputGrip,
			queueText, queueAttachments, queueRows, editAction, applyQueueAction, QiaoQueue,
			contextOccupancy, CONTEXT_WARN_AT, formatTokens, createContextMeter,
			formatSpeed, cacheHitPercent, statsParts, formatDuration, statsSections, branchFigures, createStatsReading, statsModeOf,
			DEBUG_PROVIDER, DEBUG_KEYWORDS, debugMatches, debugPickText, createDebugSource, debugSessionOf,
			cleanRef, formatRef, findRef, splitRefs, addRefs, refRule, refSummary, agentInputs, REF_CSS
		};
		return module.exports;
	}
});
