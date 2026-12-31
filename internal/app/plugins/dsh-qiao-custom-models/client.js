window.__ModuleLoader__.load({
	id: "dsh-qiao-custom-models",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		const ui = require("dsh-qiao-ui");
		const jsx = react_jsx_runtime.jsx;
		const jsxs = react_jsx_runtime.jsxs;
		const { useEffect, useState } = react;
		// 设置 → 自定义模型：按协议接入用户自己的模型服务（地址、Key、模型都由用户填）。不列任何服务商。
		// 模型目录的编辑照 dsh 模型页的「自定义模型 API」：每个模型一张卡（ID、显示名称，展开后上下文窗口、最大输出、
		// 输入类型、推理等级的档位表）。设计稿 knowledge-base 2026-12-07-qiao-custom-models。宿主半边见 index.js。
		//#region 文案
		const NS = "settings.qiaoCustomModels";
		const DICTS = {
			zh: {
				"provider.title": "模型名前显示服务商",
				"provider.error": "保存失败，请重试",
				nav: "自定义模型",
				add: "添加",
				edit: "编辑",
				addTitle: "添加模型服务",
				editTitle: "编辑模型服务",
				name: "名称",
				protocol: "API 协议",
				"protocol.openai-completions": "OpenAI Chat Completions",
				"protocol.openai-responses": "OpenAI Responses",
				"protocol.anthropic-messages": "Anthropic Messages",
				baseURL: "API 地址",
				key: "API 密钥",
				keyKeep: "不修改就留空",
				models: "模型目录",
				fetchModels: "获取可用模型",
				pickTitle: "选择要添加的模型",
				pickSearch: "搜索模型",
				pickAll: "全选",
				pickAdd: "添加 {count} 个",
				pickNone: "没有读到模型",
				addModel: "添加模型",
				modelId: "模型 ID",
				modelName: "显示名称",
				contextWindow: "上下文窗口",
				maxTokens: "最大输出 token 数",
				input: "输入类型",
				"input.text": "文本",
				"input.image": "图片",
				sees: "能看图",
				reasoning: "推理等级",
				level: "档位",
				levelValue: "API 参数值",
				offValue: "关闭思考",
				addLevel: "添加档位",
				expand: "展开",
				collapse: "收起",
				removeModel: "删除模型",
				removeLevel: "删除档位",
				modelCount: "{count} 个模型",
				noKey: "缺少 API 密钥",
				save: "保存",
				cancel: "取消",
				remove: "删除",
				removeTitle: "删除「{name}」？",
				removeDesc: "删除后，用到这些模型的会话和 Bot 需要重新选择模型。",
				deepseek: "DeepSeek 官方",
				deepseekNone: "填一个 API 密钥就能用，联网搜索也用它",
				deepseekOn: "{models}，联网搜索也用它",
				deepseekTitle: "DeepSeek API 密钥",
				deepseekRemove: "删除 DeepSeek 的密钥？",
				deepseekRemoveDesc: "删除后，用到 DeepSeek 的会话和 Bot 需要重新选择模型，联网搜索也会停用。",
				others: "其他模型服务",
				"error.custom/deepseek-key": "DeepSeek 不认这个密钥，请检查后重填。",
				small: "小任务模型",
				smallDesc: "输入预测、首页建议、发消息前的检查、整理做过的操作",
				smallAuto: "自动",
				smallAutoNamed: "自动（{name}）",
				bailian: "快捷输入",
				bailianKey: "百炼 API 密钥",
				bailianNone: "快捷输入主要靠它：用决策模型快速判断下一步做什么，语音识别也更快更准。不填也能用，会慢一些、没那么准",
				bailianOff: "{kind}，打开下面的开关才会用上",
				bailianPlan: "套餐密钥",
				bailianPaid: "按量付费密钥",
				bailianFill: "填写",
				bailianTitle: "百炼 API 密钥",
				space: "业务空间 ID（用决策模型时填）",
				decide: "决策模型",
				decideDesc: "操作电脑更快、更准。窗口文字和截图会发给百炼",
				decideSpace: "还要填业务空间 ID",
				voice: "实时语音识别",
				voiceDesc: "边说边出字。录音、应用名和屏幕上的人名会发给百炼",
				voicePlan: "套餐密钥不支持，要用按量付费的密钥",
				"error.bailian/key": "密钥不对：百炼的密钥以 sk- 开头，不要带引号或空格。",
				"error.bailian/space": "业务空间 ID 不对，在百炼控制台的「业务空间管理」里复制。",
				"error.bailian/plan": "套餐密钥不支持实时语音识别。",
				"error.models/gone": "这个模型已经不在了，请重新选。",
				empty: "接入别的服务，或自己搭的模型。",
				loading: "正在读取…",
				loadFailed: "读取失败：{message}",
				retry: "重试",
				"error.custom/key": "API 密钥不对：粘贴密钥本身，不要带引号、空格或「名称=」。",
				"error.custom/url": "API 地址要以 http:// 或 https:// 开头。",
				"error.custom/models": "至少填一个模型 ID。",
				"error.custom/efforts": "推理等级没填完整：除了 off，每个档位都要填 API 参数值，并且至少有一个 off 以外的档位。",
				"error.custom/name": "填一个名称。",
				"error.custom/protocol": "选择一种协议。",
				"error.custom/missing": "这个服务已经不在了，请重新打开设置。",
				"error.custom/limit": "服务太多了，先删掉不用的。",
				"error.custom/discover": "读不到模型列表：{message}",
				"error.failed": "没能完成：{message}"
			},
			en: {
				"provider.title": "Show the provider before the model name",
				"provider.error": "Couldn't save. Please try again.",
				nav: "Custom models",
				add: "Add",
				edit: "Edit",
				addTitle: "Add a model service",
				editTitle: "Edit model service",
				name: "Name",
				protocol: "API protocol",
				"protocol.openai-completions": "OpenAI Chat Completions",
				"protocol.openai-responses": "OpenAI Responses",
				"protocol.anthropic-messages": "Anthropic Messages",
				baseURL: "API address",
				key: "API key",
				keyKeep: "Leave empty to keep the current key",
				models: "Models",
				fetchModels: "Get available models",
				pickTitle: "Choose models to add",
				pickSearch: "Search models",
				pickAll: "Select all",
				pickAdd: "Add {count}",
				pickNone: "No models found",
				addModel: "Add model",
				modelId: "Model ID",
				modelName: "Display name",
				contextWindow: "Context window",
				maxTokens: "Max output tokens",
				input: "Input",
				"input.text": "Text",
				"input.image": "Images",
				sees: "sees images",
				reasoning: "Reasoning levels",
				level: "Level",
				levelValue: "API value",
				offValue: "Thinking off",
				addLevel: "Add level",
				expand: "Expand",
				collapse: "Collapse",
				removeModel: "Remove model",
				removeLevel: "Remove level",
				modelCount: "{count} models",
				noKey: "API key missing",
				save: "Save",
				cancel: "Cancel",
				remove: "Delete",
				removeTitle: "Delete “{name}”?",
				removeDesc: "Sessions and Bots that use these models will need another model.",
				deepseek: "DeepSeek",
				deepseekNone: "One API key is all it needs; web search uses it too",
				deepseekOn: "{models}; web search uses this key too",
				deepseekTitle: "DeepSeek API key",
				deepseekRemove: "Delete the DeepSeek key?",
				deepseekRemoveDesc: "Sessions and Bots that use DeepSeek will need another model, and web search stops.",
				others: "Other model services",
				"error.custom/deepseek-key": "DeepSeek doesn't accept this key. Check it and try again.",
				small: "Small-task model",
				smallDesc: "Next-message guesses, home suggestions, checks before sending, notes on finished operations",
				smallAuto: "Automatic",
				smallAutoNamed: "Automatic ({name})",
				bailian: "Quick input",
				bailianKey: "Bailian API key",
				bailianNone: "Mainly for quick input: a decision model picks the next step fast, and speech recognition is quicker and more accurate. Optional; without it, both are slower and less accurate",
				bailianOff: "{kind}. Turn on a switch below to use it",
				bailianPlan: "Token Plan key",
				bailianPaid: "Pay-as-you-go key",
				bailianFill: "Add",
				bailianTitle: "Bailian API key",
				space: "Workspace ID (for the decision model)",
				decide: "Decision model",
				decideDesc: "Faster, more accurate computer use. Window text and screenshots are sent to Bailian",
				decideSpace: "Add the workspace ID first",
				voice: "Live speech recognition",
				voiceDesc: "Words appear as you speak. Audio, app names and names on screen are sent to Bailian",
				voicePlan: "Token Plan keys don't support it; use a pay-as-you-go key",
				"error.bailian/key": "Check the key: Bailian keys start with sk-, without quotes or spaces.",
				"error.bailian/space": "Check the workspace ID; copy it from the Bailian console.",
				"error.bailian/plan": "Token Plan keys don't support live speech recognition.",
				"error.models/gone": "This model is gone. Pick another one.",
				empty: "Connect another service, or a model you host.",
				loading: "Loading…",
				loadFailed: "Couldn't load: {message}",
				retry: "Retry",
				"error.custom/key": "That API key doesn't look right: paste the key itself, without quotes, spaces or NAME=.",
				"error.custom/url": "The address must start with http:// or https://.",
				"error.custom/models": "Add at least one model ID.",
				"error.custom/efforts": "Reasoning levels are incomplete: every level except off needs an API value, and there must be a level other than off.",
				"error.custom/name": "Enter a name.",
				"error.custom/protocol": "Pick a protocol.",
				"error.custom/missing": "This service is gone. Reopen Settings.",
				"error.custom/limit": "Too many services. Delete ones you don't use first.",
				"error.custom/discover": "Couldn't read the model list: {message}",
				"error.failed": "Couldn't finish: {message}"
			}
		};
		//#endregion
		//#region 数据
		const API = "api/qiao-custom-models";
		const PROTOCOLS = ["openai-completions", "openai-responses", "anthropic-messages"];
		/** llm-pi-ai 认的推理档位（同宿主 THINKING_LEVELS）。 */
		const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
		/** 打开推理等级时先给的档位（同 dsh 模型页）。 */
		const STARTER_LEVELS = [["off", ""], ["low", "low"], ["medium", "medium"], ["high", "high"]];
		/** 宿主的缺省（index.js DEFAULT_CONTEXT_WINDOW / DEFAULT_MAX_TOKENS），上下文窗口、最大输出没填时用，作占位。 */
		const DEFAULT_CONTEXT_WINDOW = 128000;
		const DEFAULT_MAX_TOKENS = 8192;
		class CustomError extends Error {
			constructor(code, message) {
				super(message);
				this.code = code;
			}
		}
		async function post(op, body = {}, fetchImpl = (...args) => fetch(...args)) {
			const response = await fetchImpl(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op, ...body }) });
			const result = await response.json();
			if (!result?.ok) throw new CustomError(result?.error?.code ?? "failed", result?.error?.message ?? `HTTP ${response.status}`);
			return result.value;
		}
		/** 错误 → 给人看的一句话（认得的错误码有自己的话，其余带上原文）。 */
		function errorText(t, error) {
			const code = error?.code;
			const key = `error.${code}`;
			if (typeof code === "string" && key in DICTS.zh) return t(key, { message: error.message });
			return t("error.failed", { message: error?.message ?? String(error) });
		}
		let rowSeq = 0;
		/** 宿主的模型 → 表单里的一行（数字都存成字符串，空串 = 没填）。 */
		function rowOf(model = {}) {
			const efforts = model.reasoningEfforts && typeof model.reasoningEfforts === "object" ? model.reasoningEfforts : null;
			return {
				key: `m${++rowSeq}`,
				id: model.id ?? "",
				name: model.name ?? "",
				contextWindow: model.contextWindow ? String(model.contextWindow) : "",
				maxTokens: model.maxTokens ? String(model.maxTokens) : "",
				image: Array.isArray(model.input) && model.input.includes("image"),
				reasoning: efforts !== null,
				levels: efforts === null ? [] : LEVELS.filter((level) => level in efforts).map((level) => ({ level, value: efforts[level] ?? "" })),
				open: false,
				/** 手填的新行：填好 ID 后按本机目录补空着的项（fillKnown）；补过、或用户自己勾过图片，就不再动。 */
				fresh: model.id === undefined
			};
		}
		/** 手填的行里，目录认得的模型补上看图、上下文、最大输出；用户填了的不动。 */
		function fillRows(rows, known) {
			return rows.map((row) => {
				const found = row.fresh ? known[row.id.trim()] : void 0;
				if (found === void 0) return row;
				return {
					...row,
					image: found.input?.includes("image") === true,
					contextWindow: row.contextWindow || (found.contextWindow ? String(found.contextWindow) : ""),
					maxTokens: row.maxTokens || (found.maxTokens ? String(found.maxTokens) : ""),
					fresh: false
				};
			});
		}
		/** 去问宿主再补；没有要补的、问不到时原样还回。 */
		async function fillKnown(rows, ask = post) {
			const ids = rows.filter((row) => row.fresh && row.id.trim() !== "").map((row) => row.id.trim());
			if (ids.length === 0) return rows;
			try {
				return fillRows(rows, (await ask("known", { ids })).models);
			} catch {
				return rows;
			}
		}
		/** 表单里的一行 → 宿主的模型（id 空的行不发）。 */
		function modelOf(row) {
			return {
				id: row.id.trim(),
				...row.name.trim() ? { name: row.name.trim() } : {},
				...row.contextWindow ? { contextWindow: Number(row.contextWindow) } : {},
				...row.maxTokens ? { maxTokens: Number(row.maxTokens) } : {},
				input: row.image ? ["text", "image"] : ["text"],
				...row.reasoning && row.levels.length > 0 ? { reasoningEfforts: Object.fromEntries(row.levels.map(({ level, value }) => [level, level === "off" && value.trim() === "" ? null : value.trim()])) } : {}
			};
		}
		/** 表单 → 保存的请求体。 */
		function draftBody(draft) {
			return {
				...draft.id ? { id: draft.id } : {},
				name: draft.name.trim(),
				api: draft.api,
				baseURL: draft.baseURL.trim(),
				...draft.key.trim() ? { key: draft.key.trim() } : {},
				models: draft.models.filter((row) => row.id.trim() !== "").map(modelOf)
			};
		}
		/** 选中的模型并进目录：已有的（同 ID）不动，新的加在后面，空行去掉。 */
		function mergeDiscovered(rows, models) {
			const kept = rows.filter((row) => row.id.trim() !== "");
			const have = new Set(kept.map((row) => row.id.trim()));
			return [...kept, ...models.filter((model) => !have.has(model.id)).map((model) => rowOf(model))];
		}
		/** 选择框里 ID 后面的灰字：另有名称的写名称，能看图的写「能看图」。 */
		function pickNote(t, model) {
			return [model.name !== model.id ? model.name : "", model.input?.includes("image") ? t("sees") : ""].filter(Boolean).map((part) => ` · ${part}`).join("");
		}
		/** 选择框的过滤：ID 或名称里有这段字（不分大小写）。 */
		function matches(model, query) {
			const q = query.trim().toLowerCase();
			return q === "" || model.id.toLowerCase().includes(q) || (model.name ?? "").toLowerCase().includes(q);
		}
		const emptyDraft = () => ({ id: null, name: "", api: PROTOCOLS[0], baseURL: "", key: "", models: [{ ...rowOf(), open: true }] });
		const draftOf = (service) => ({
			id: service.id,
			name: service.name,
			api: PROTOCOLS.includes(service.api) ? service.api : PROTOCOLS[0],
			baseURL: service.baseURL ?? "",
			key: "",
			models: (service.models ?? []).map((model) => rowOf(model))
		});
		const digits = (value) => value.replace(/[^0-9]/g, "");
		//#endregion
		//#region 界面
		/** 推理等级的档位表：档位（下拉）→ API 参数值；off 可以不填（不发参数）。 */
		function LevelTable({ t, row, update }) {
			const setLevels = (levels) => update({ levels });
			const used = new Set(row.levels.map((item) => item.level));
			return jsxs("div", { className: "qcm-levels", children: [
				jsxs("div", { className: "qcm-level-head", children: [jsx("span", { children: t("level") }), jsx("span", { children: t("levelValue") }), jsx("span", {})] }),
				row.levels.map((item, index) => jsxs("div", { className: "qcm-level", children: [
					jsx(ui.Select, {
						size: "sm",
						value: item.level,
						"aria-label": t("level"),
						options: LEVELS.map((level) => ({ value: level, label: level, disabled: level !== item.level && used.has(level) })),
						onChange: (level) => setLevels(row.levels.map((other, i) => (i === index ? { level, value: level === "off" ? "" : other.value || level } : other)))
					}),
					jsx(ui.Input, { size: "sm", value: item.level === "off" ? "" : item.value, disabled: item.level === "off", placeholder: item.level === "off" ? t("offValue") : "", onValueChange: (value) => setLevels(row.levels.map((other, i) => (i === index ? { ...other, value } : other))), spellCheck: false }),
					jsx(ui.IconButton, { size: "sm", label: t("removeLevel"), icon: jsx(ui.Icons.Trash, {}), onClick: () => setLevels(row.levels.filter((_, i) => i !== index)) })
				] }, `${item.level}-${index}`)),
				used.size < LEVELS.length ? jsx("div", { children: jsx(ui.Button, { size: "sm", icon: jsx(ui.Icons.Plus, {}), onClick: () => {
					const level = LEVELS.find((candidate) => !used.has(candidate));
					setLevels([...row.levels, { level, value: level === "off" ? "" : level }]);
				}, children: t("addLevel") }) }) : null
			] });
		}
		/** 模型目录里的一张卡：ID、显示名称、展开 / 收起、删除；展开后是上下文窗口、最大输出、输入类型、推理等级。 */
		function ModelCard({ t, row, update, remove, onIdDone }) {
			return jsxs("div", { className: "qcm-model", "data-open": row.open ? "" : void 0, children: [
				jsxs("div", { className: "qcm-model-head", children: [
					jsx(ui.Input, { size: "sm", value: row.id, placeholder: t("modelId"), "aria-label": t("modelId"), onValueChange: (id) => update({ id }), onBlur: onIdDone, spellCheck: false, autoComplete: "off" }),
					jsx(ui.Input, { size: "sm", value: row.name, placeholder: t("modelName"), "aria-label": t("modelName"), onValueChange: (name) => update({ name }) }),
					jsx(ui.IconButton, { size: "sm", label: row.open ? t("collapse") : t("expand"), icon: row.open ? jsx(ui.Icons.ChevronDown, {}) : jsx(ui.Icons.ChevronRight, {}), onClick: () => update({ open: !row.open }) }),
					jsx(ui.IconButton, { size: "sm", label: t("removeModel"), icon: jsx(ui.Icons.Trash, {}), onClick: remove })
				] }),
				row.open ? jsxs("div", { className: "qcm-model-body", children: [
					jsxs("div", { className: "qcm-pair", children: [
						jsx(ui.Field, { label: t("contextWindow"), children: jsx(ui.Input, { size: "sm", value: row.contextWindow, placeholder: String(DEFAULT_CONTEXT_WINDOW), inputMode: "numeric", onValueChange: (value) => update({ contextWindow: digits(value) }) }) }),
						jsx(ui.Field, { label: t("maxTokens"), children: jsx(ui.Input, { size: "sm", value: row.maxTokens, placeholder: String(DEFAULT_MAX_TOKENS), inputMode: "numeric", onValueChange: (value) => update({ maxTokens: digits(value) }) }) })
					] }),
					jsx(ui.Field, { label: t("input"), children: jsxs("div", { className: "qcm-inputs", children: [
						jsx(ui.Checkbox, { checked: true, disabled: true, children: t("input.text") }),
						jsx(ui.Checkbox, { checked: row.image, onChange: (image) => update({ image, fresh: false }), children: t("input.image") })
					] }) }),
					jsxs("div", { className: "qcm-reasoning", children: [
						jsx("span", { className: "qcm-label", children: t("reasoning") }),
						jsx(ui.Switch, { size: "sm", checked: row.reasoning, "aria-label": t("reasoning"), onChange: (reasoning) => update(reasoning && row.levels.length === 0 ? { reasoning, levels: STARTER_LEVELS.map(([level, value]) => ({ level, value })) } : { reasoning }) })
					] }),
					row.reasoning ? jsx(LevelTable, { t, row, update }) : null
				] }) : null
			] });
		}
		/**
		 * 「获取可用模型」读到之后的选择框：勾上的才加进目录。已经在目录里的显示为勾上、不能改；
		 * 一开始一个都不勾（读到的常有几十上百个）。
		 */
		function ModelPicker({ t, models, have, onCancel, onAdd }) {
			const [query, setQuery] = useState("");
			const [picked, setPicked] = useState(() => new Set());
			const shown = (models ?? []).filter((model) => matches(model, query));
			const pickable = shown.filter((model) => !have.has(model.id));
			const allOn = pickable.length > 0 && pickable.every((model) => picked.has(model.id));
			const toggle = (id, on) => setPicked((current) => {
				const next = new Set(current);
				if (on) next.add(id);
				else next.delete(id);
				return next;
			});
			return jsx(ui.Dialog, {
				open: models !== null,
				onClose: onCancel,
				title: t("pickTitle"),
				width: 480,
				footer: jsxs(ui.ButtonGroup, { children: [
					jsx(ui.Button, { onClick: onCancel, children: t("cancel") }),
					jsx(ui.Button, { variant: "primary", disabled: picked.size === 0, onClick: () => onAdd((models ?? []).filter((model) => picked.has(model.id))), children: t("pickAdd", { count: picked.size }) })
				] }),
				children: models === null ? null : models.length === 0 ? jsx("p", { className: "qcm-muted", children: t("pickNone") }) : jsxs("div", { className: "qcm-pick", children: [
					models.length > 8 ? jsx(ui.Input, { size: "sm", value: query, onValueChange: setQuery, placeholder: t("pickSearch"), "aria-label": t("pickSearch"), "data-autofocus": true }) : null,
					jsx(ui.Checkbox, { checked: allOn, disabled: pickable.length === 0, onChange: (on) => setPicked((current) => {
						const next = new Set(current);
						for (const model of pickable) if (on) next.add(model.id); else next.delete(model.id);
						return next;
					}), children: t("pickAll") }),
					jsx("div", { className: "qcm-pick-list", children: shown.map((model) => jsx(ui.Checkbox, {
						checked: have.has(model.id) || picked.has(model.id),
						disabled: have.has(model.id),
						onChange: (on) => toggle(model.id, on),
						children: jsxs("span", { children: [model.id, jsx("span", { className: "qcm-muted", children: pickNote(t, model) })] })
					}, model.id)) })
				] })
			});
		}
		function ServiceDialog({ t, draft, setDraft, onClose, onSaved, onRemove }) {
			const [busy, setBusy] = useState(null);
			const [error, setError] = useState(null);
			const [found, setFound] = useState(null);
			const editing = draft?.id != null;
			const set = (patch) => setDraft((current) => ({ ...current, ...patch }));
			const setRows = (fn) => setDraft((current) => (current === null ? null : { ...current, models: fn(current.models) }));
			const fetchModels = async () => {
				setBusy("fetch");
				setError(null);
				try {
					const { models } = await post("discover", { api: draft.api, baseURL: draft.baseURL.trim(), key: draft.key.trim(), ...editing ? { id: draft.id } : {} });
					setFound(models);
				} catch (reason) {
					setError(errorText(t, reason));
				} finally {
					setBusy(null);
				}
			};
			const save = async () => {
				setBusy("save");
				setError(null);
				try {
					onSaved(await post("save", draftBody({ ...draft, models: await fillKnown(draft.models) })));
				} catch (reason) {
					setError(errorText(t, reason));
				} finally {
					setBusy(null);
				}
			};
			const ready = draft !== null && draft.name.trim() !== "" && draft.baseURL.trim() !== "" && draft.models.some((row) => row.id.trim() !== "") && (editing || draft.key.trim() !== "");
			return jsx(ui.Dialog, {
				open: draft !== null,
				onClose: busy ? void 0 : onClose,
				title: editing ? t("editTitle") : t("addTitle"),
				width: 600,
				footer: jsxs("div", { className: "qcm-foot", children: [
					editing ? jsx(ui.Button, { variant: "danger", disabled: busy !== null, onClick: onRemove, children: t("remove") }) : jsx("span", {}),
					jsxs(ui.ButtonGroup, { children: [
						jsx(ui.Button, { disabled: busy !== null, onClick: onClose, children: t("cancel") }),
						jsx(ui.Button, { variant: "primary", loading: busy === "save", disabled: !ready || busy !== null, onClick: () => void save(), children: t("save") })
					] })
				] }),
				children: draft === null ? null : jsxs("div", { className: "qcm-form", children: [
					jsx(ui.Field, { label: t("name"), children: jsx(ui.Input, { value: draft.name, onValueChange: (name) => set({ name }), maxLength: 60, "data-autofocus": true }) }),
					jsx(ui.Field, { label: t("baseURL"), children: jsx(ui.Input, { value: draft.baseURL, onValueChange: (baseURL) => set({ baseURL }), placeholder: "https://", inputMode: "url", spellCheck: false, autoComplete: "off" }) }),
					jsx(ui.Field, { label: t("protocol"), children: jsx("div", { className: "qcm-protocol", children: jsx(ui.Select, { value: draft.api, onChange: (api) => set({ api }), "aria-label": t("protocol"), options: PROTOCOLS.map((value) => ({ value, label: t(`protocol.${value}`) })) }) }) }),
					jsx(ui.Field, { label: t("key"), children: jsx(ui.Input, { type: "password", value: draft.key, onValueChange: (key) => set({ key }), placeholder: editing ? t("keyKeep") : "", spellCheck: false, autoComplete: "off" }) }),
					jsxs("div", { className: "qcm-catalog", children: [
						jsxs("div", { className: "qcm-catalog-head", children: [
							jsx("span", { className: "qcm-label", children: t("models") }),
							jsx("span", { className: "qcm-spacer" }),
							jsx(ui.Button, { size: "sm", variant: "ghost", loading: busy === "fetch", disabled: busy !== null || draft.baseURL.trim() === "" || (!editing && draft.key.trim() === ""), onClick: () => void fetchModels(), children: t("fetchModels") })
						] }),
						draft.models.map((row) => jsx(ModelCard, {
							t,
							row,
							update: (patch) => setRows((rows) => rows.map((other) => (other.key === row.key ? { ...other, ...patch } : other))),
							onIdDone: () => {
								const { id } = row;
								if (row.fresh && id.trim() !== "") void post("known", { ids: [id.trim()] }).then(({ models }) => setRows((rows) => fillRows(rows, models)), () => {});
							},
							remove: () => setRows((rows) => rows.filter((other) => other.key !== row.key))
						}, row.key)),
						jsx("div", { children: jsx(ui.Button, { size: "sm", icon: jsx(ui.Icons.Plus, {}), onClick: () => setRows((rows) => [...rows.map((other) => ({ ...other, open: false })), { ...rowOf(), open: true }]), children: t("addModel") }) })
					] }),
					error ? jsx(ui.Notice, { tone: "danger", children: error }) : null,
					jsx(ModelPicker, {
						t,
						models: found,
						have: new Set(draft.models.map((row) => row.id.trim()).filter(Boolean)),
						onCancel: () => setFound(null),
						onAdd: (models) => {
							setRows((rows) => mergeDiscovered(rows.map((row) => ({ ...row, open: false })), models));
							setFound(null);
						}
					}, found === null ? "closed" : "open")
				] })
			});
		}
		/**
		 * 调试菜单「本页」（设置 · 自定义模型）：「当作还没配置」——页面按空列表画（看那句灰字），
		 * 真的服务不动；离开这页或还原时放回。发布版没有 __qiaoDebug，什么都不做。
		 */
		let debugEmpty = false;
		const debugListeners = new Set();
		const setDebugEmpty = (value) => {
			debugEmpty = value;
			for (const listener of debugListeners) listener();
		};
		function registerDebug(api = globalThis.__qiaoDebug) {
			if (!api || typeof api.register !== "function") return () => {};
			const KEY = "page.customModels.empty";
			return api.register("settings.qiao-custom-models", () => {
				const on = api.has(KEY);
				return [{ label: `${on ? "✓ " : ""}当作还没配置`, desc: "按空列表画；真的服务不动", run: () => {
					if (on) return void api.restore(KEY);
					setDebugEmpty(true);
					api.remember(KEY, () => setDebugEmpty(false));
					api.bindPage?.(KEY, "settings.qiao-custom-models");
				} }];
			}, { label: "自定义模型" });
		}
		/** 密钥那行的说明：没填时说它管什么；填了但两个开关都没开，提醒还没用上。 */
		function bailianDesc(bailian, t) {
			if (!bailian.key) return t("bailianNone");
			const kind = t(bailian.plan ? "bailianPlan" : "bailianPaid");
			return bailian.decide || bailian.voice ? kind : t("bailianOff", { kind });
		}
		/** 小任务用哪个模型、电脑操作用的百炼（宿主半边：dsh-qiao-local 的 api/qiao-own-models）。 */
		async function postOwn(body, fetchImpl = (...args) => fetch(...args)) {
			const response = await fetchImpl("api/qiao-own-models", {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json", "x-qiao-own-models": "1" },
				body: JSON.stringify(body)
			});
			const result = await response.json().catch(() => null);
			if (result?.ok !== true) throw Object.assign(new Error(result?.error?.message ?? `HTTP ${response.status}`), { code: result?.error?.code });
			return result.value;
		}
		const routeValue = (route) => (route ? JSON.stringify([route.provider, route.model]) : "");
		function smallOptions(state, t) {
			return [{ value: "", label: state.auto ? t("smallAutoNamed", { name: state.auto.name }) : t("smallAuto") }, ...state.models.map((model) => ({ value: routeValue({ provider: model.provider, model: model.id }), label: model.name, group: model.providerName }))];
		}
		function OwnModels({ t, services }) {
			const [state, setState] = useState(null);
			const [busy, setBusy] = useState(false);
			const [failed, setFailed] = useState(null);
			const [draft, setDraft] = useState(null);
			useEffect(() => {
				let live = true;
				postOwn({ op: "get" }).then((value) => { if (live) setState(value); }, () => {});
				return () => { live = false; };
			}, [services]);
			if (state === null) return null;
			const send = async (where, body) => {
				setBusy(true);
				setFailed(null);
				try {
					setState(await postOwn(body));
					return true;
				} catch (reason) {
					setFailed({ where, text: errorText(t, reason) });
					return false;
				} finally {
					setBusy(false);
				}
			};
			const error = (where) => (failed?.where === where ? failed.text : void 0);
			const { bailian } = state;
			const saveKey = async () => {
				if (await send("dialog", { op: "bailian", ...(draft.key.trim() === "" ? {} : { key: draft.key }), space: draft.space })) setDraft(null);
			};
			return jsxs(react.Fragment, { children: [
				state.models.length === 0 ? null : jsx(ui.SettingsGroup, { children: jsx(ui.SettingsRow, {
					title: t("small"),
					desc: t("smallDesc"),
					error: error("small"),
					control: jsx(ui.Select, {
						size: "sm",
						"aria-label": t("small"),
						disabled: busy,
						value: routeValue(state.small),
						options: smallOptions(state, t),
						onChange: (value) => {
							const [provider, model] = value === "" ? [] : JSON.parse(value);
							void send("small", { op: "small", route: value === "" ? null : { provider, model } });
						}
					})
				}) }),
				jsxs(ui.SettingsGroup, { title: t("bailian"), children: [
					jsx(ui.SettingsRow, {
						title: t("bailianKey"),
						desc: bailianDesc(bailian, t),
						error: error("key"),
						control: jsxs(ui.ButtonGroup, { children: [
							bailian.key ? jsx(ui.Button, { size: "sm", disabled: busy, onClick: () => void send("key", { op: "bailian", key: null }), children: t("remove") }) : null,
							jsx(ui.Button, { size: "sm", disabled: busy, onClick: () => { setFailed(null); setDraft({ key: "", space: bailian.space }); }, children: t(bailian.key ? "edit" : "bailianFill") })
						] })
					}),
					bailian.key ? jsx(ui.SettingsRow, {
						title: t("decide"),
						desc: t(bailian.decideReady ? "decideDesc" : "decideSpace"),
						error: error("decide"),
						control: jsx(ui.Switch, { "aria-label": t("decide"), checked: bailian.decide, disabled: busy || !bailian.decideReady, onChange: (decide) => void send("decide", { op: "bailian", decide }) })
					}) : null,
					bailian.key ? jsx(ui.SettingsRow, {
						title: t("voice"),
						desc: t(bailian.voiceReady ? "voiceDesc" : "voicePlan"),
						error: error("voice"),
						control: jsx(ui.Switch, { "aria-label": t("voice"), checked: bailian.voice, disabled: busy || !bailian.voiceReady, onChange: (voice) => void send("voice", { op: "bailian", voice }) })
					}) : null
				] }),
				jsx(ui.Dialog, {
					open: draft !== null,
					onClose: () => setDraft(null),
					title: t("bailianTitle"),
					width: 420,
					footer: jsxs(ui.ButtonGroup, { children: [
						jsx(ui.Button, { onClick: () => setDraft(null), children: t("cancel") }),
						jsx(ui.Button, { variant: "primary", loading: busy, disabled: busy || (!bailian.key && draft?.key.trim() === ""), onClick: () => void saveKey(), children: t("save") })
					] }),
					children: draft === null ? null : jsxs("div", { className: "qcm-form", children: [
						jsx(ui.Field, { label: t("key"), children: jsx(ui.Input, { type: "password", value: draft.key, onValueChange: (key) => setDraft((old) => ({ ...old, key })), placeholder: bailian.key ? t("keyKeep") : "sk-", spellCheck: false, autoComplete: "off", "data-autofocus": true }) }),
						/^sk-sp-/i.test(draft.key.trim()) || (draft.key.trim() === "" && bailian.plan) ? null : jsx(ui.Field, { label: t("space"), children: jsx(ui.Input, { value: draft.space, onValueChange: (space) => setDraft((old) => ({ ...old, space })), placeholder: "ws-", spellCheck: false, autoComplete: "off" }) }),
						error("dialog") ? jsx(ui.Notice, { tone: "danger", children: error("dialog") }) : null
					] })
				})
			] });
		}
		/** DeepSeek 官方：一行，填一个密钥就能用（宿主半边 deepseek.js）。 */
		function DeepSeekRow({ t, state, onChange }) {
			const [key, setKey] = useState(null);
			const [busy, setBusy] = useState(false);
			const [failed, setFailed] = useState(null);
			const [removing, setRemoving] = useState(false);
			const save = async () => {
				setBusy(true);
				setFailed(null);
				try {
					onChange(await post("deepseek", { key }));
					setKey(null);
				} catch (reason) {
					setFailed(errorText(t, reason));
				} finally {
					setBusy(false);
				}
			};
			return jsxs(react.Fragment, { children: [
				jsx(ui.SettingsGroup, { children: jsx(ui.SettingsRow, {
					title: t("deepseek"),
					desc: state.key && state.models.length > 0 ? t("deepseekOn", { models: state.models.join("、") }) : t("deepseekNone"),
					control: jsxs(ui.ButtonGroup, { children: [
						state.key ? jsx(ui.Button, { size: "sm", onClick: () => setRemoving(true), children: t("remove") }) : null,
						jsx(ui.Button, { size: "sm", variant: state.key ? void 0 : "primary", onClick: () => { setFailed(null); setKey(""); }, children: t(state.key ? "edit" : "bailianFill") })
					] })
				}) }),
				jsx(ui.Dialog, {
					open: key !== null,
					onClose: () => setKey(null),
					title: t("deepseekTitle"),
					width: 420,
					footer: jsxs(ui.ButtonGroup, { children: [
						jsx(ui.Button, { onClick: () => setKey(null), children: t("cancel") }),
						jsx(ui.Button, { variant: "primary", loading: busy, disabled: busy || (key ?? "").trim() === "", onClick: () => void save(), children: t("save") })
					] }),
					children: key === null ? null : jsxs("div", { className: "qcm-form", children: [
						jsx(ui.Field, { label: t("key"), children: jsx(ui.Input, { type: "password", value: key, onValueChange: setKey, placeholder: "sk-", spellCheck: false, autoComplete: "off", "data-autofocus": true }) }),
						failed ? jsx(ui.Notice, { tone: "danger", children: failed }) : null
					] })
				}),
				jsx(ui.ConfirmDialog, {
					open: removing,
					danger: true,
					title: t("deepseekRemove"),
					confirmText: t("remove"),
					cancelText: t("cancel"),
					onCancel: () => setRemoving(false),
					onConfirm: async () => {
						onChange(await post("deepseek", { key: null }));
						setRemoving(false);
					},
					children: t("deepseekRemoveDesc")
				})
			] });
		}
		/** 模型名前显示服务商：存在 dsh-qiao-settings（api/qiao-settings），当场生效（dsh-qiao-model 听这个事件），存不上就换回去。 */
		const PROVIDER_EVENT = "qiao:model-provider";
		async function sendProvider(value, fetchImpl = (...args) => fetch(...args)) {
			const response = await fetchImpl("api/qiao-settings", {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ op: "model-provider", value })
			});
			const result = await response.json().catch(() => null);
			if (result?.ok !== true) throw new Error(result?.error?.message ?? `HTTP ${response.status}`);
		}
		function ProviderRow({ t, send = sendProvider }) {
			const [on, setOn] = useState(() => globalThis.__QIAO_SETTINGS__?.modelProvider !== "off");
			const [busy, setBusy] = useState(false);
			const [failed, setFailed] = useState(false);
			const show = (next) => {
				setOn(next);
				(globalThis.__QIAO_SETTINGS__ ??= {}).modelProvider = next ? "on" : "off";
				window.dispatchEvent(new Event(PROVIDER_EVENT));
			};
			return jsx(ui.SettingsGroup, { children: jsx(ui.SettingsRow, {
				title: t("provider.title"),
				error: failed ? t("provider.error") : void 0,
				control: jsx(ui.Switch, {
					checked: on,
					disabled: busy,
					"aria-label": t("provider.title"),
					onChange: (next) => {
						setFailed(false);
						setBusy(true);
						show(next);
						void Promise.resolve().then(() => send(next ? "on" : "off")).catch(() => {
							show(!next);
							setFailed(true);
						}).finally(() => setBusy(false));
					}
				})
			}) });
		}
		function CustomModels({ t }) {
			const [state, setState] = useState({ phase: "loading" });
			const [attempt, setAttempt] = useState(0);
			const [draft, setDraft] = useState(null);
			const [removing, setRemoving] = useState(null);
			const [, setDebugTick] = useState(0);
			useEffect(() => {
				const listener = () => setDebugTick((n) => n + 1);
				debugListeners.add(listener);
				return () => void debugListeners.delete(listener);
			}, []);
			useEffect(() => {
				let cancelled = false;
				post("list").then((value) => {
					if (!cancelled) setState({ phase: "ready", ...value });
				}, (reason) => {
					if (!cancelled) setState({ phase: "failed", message: reason?.message ?? String(reason) });
				});
				return () => {
					cancelled = true;
				};
			}, [attempt]);
			if (state.phase === "loading") return jsx("section", { className: "qcm", "aria-label": t("nav"), "aria-busy": true, children: jsx(ui.Spinner, { label: t("loading") }) });
			if (state.phase === "failed") return jsx("section", { className: "qcm", "aria-label": t("nav"), children: jsx(ui.Notice, { tone: "danger", action: jsx(ui.Button, { size: "sm", onClick: () => setAttempt((n) => n + 1), children: t("retry") }), children: t("loadFailed", { message: state.message }) }) });
			const services = debugEmpty ? [] : state.services;
			const deepseek = debugEmpty && state.deepseek ? { ...state.deepseek, key: false, models: [] } : state.deepseek;
			return jsxs("section", { className: "qcm", "aria-label": t("nav"), children: [
				deepseek ? jsx(DeepSeekRow, { t, state: deepseek, onChange: (value) => setState({ phase: "ready", ...value }) }) : null,
				services.length > 0 ? jsx(ui.SettingsGroup, { title: deepseek ? t("others") : void 0, children: services.map((service) => jsx(ui.SettingsRow, {
					title: service.name,
					desc: [t(`protocol.${service.api}`), service.baseURL, t("modelCount", { count: service.models.length })].join(" · "),
					error: service.key ? void 0 : t("noKey"),
					control: jsx(ui.Button, { size: "sm", onClick: () => setDraft(draftOf(service)), children: t("edit") })
				}, service.id)) }) : jsx("p", { className: "qcm-muted", children: t("empty") }),
				jsx(ui.ButtonGroup, { children: jsx(ui.Button, { size: "sm", icon: jsx(ui.Icons.Plus, {}), onClick: () => setDraft(emptyDraft()), children: t("add") }) }),
				jsx(OwnModels, { t, services: [deepseek?.models.join(), ...services.map((service) => `${service.id}:${service.models.map((model) => model.id).join()}`)].join("|") }),
				jsx(ProviderRow, { t }),
				jsx(ServiceDialog, {
					t,
					draft,
					setDraft,
					onClose: () => setDraft(null),
					onSaved: (value) => {
						if (debugEmpty) globalThis.__qiaoDebug?.restore?.("page.customModels.empty");
						setState({ phase: "ready", ...value });
						setDraft(null);
					},
					onRemove: () => setRemoving(draft)
				}),
				jsx(ui.ConfirmDialog, {
					open: removing !== null,
					danger: true,
					title: t("removeTitle", { name: removing?.name ?? "" }),
					confirmText: t("remove"),
					cancelText: t("cancel"),
					onCancel: () => setRemoving(null),
					onConfirm: async () => {
						const value = await post("remove", { id: removing.id });
						setState({ phase: "ready", ...value });
						setRemoving(null);
						setDraft(null);
					},
					children: t("removeDesc")
				})
			] });
		}
		//#endregion
		const CSS = ".qcm{display:flex;flex-direction:column;gap:var(--qu-s-3)}" +
			".qcm-form{display:flex;flex-direction:column;gap:var(--qu-s-3)}" +
			".qcm-protocol{max-width:260px}" +
			".qcm-label{font-size:var(--qu-fs-sm);font-weight:var(--qu-fw-medium);color:var(--qu-fg)}" +
			".qcm-muted{color:var(--qu-muted);font-size:var(--qu-fs-sm)}" +
			".qcm>.qcm-muted{margin:0}" +
			".qcm-spacer{flex:1}" +
			".qcm-catalog{display:flex;flex-direction:column;gap:var(--qu-s-2);padding-top:var(--qu-s-3);border-top:1px solid var(--qu-border)}" +
			".qcm-catalog-head{display:flex;align-items:center;gap:var(--qu-s-2)}" +
			".qcm-model{display:flex;flex-direction:column;gap:var(--qu-s-2);padding:var(--qu-s-2);border:1px solid var(--qu-border);border-radius:var(--qu-r-lg)}" +
			".qcm-model-head{display:grid;grid-template-columns:1fr 1fr auto auto;gap:var(--qu-s-2);align-items:center}" +
			".qcm-model-body{display:flex;flex-direction:column;gap:var(--qu-s-2);padding:0 var(--qu-s-1) var(--qu-s-1)}" +
			".qcm-pair{display:grid;grid-template-columns:1fr 1fr;gap:var(--qu-s-2)}" +
			".qcm-inputs{display:flex;gap:var(--qu-s-4)}" +
			".qcm-reasoning{display:flex;align-items:center;justify-content:space-between}" +
			".qcm-levels{display:flex;flex-direction:column;gap:var(--qu-s-2)}" +
			".qcm-level-head,.qcm-level{display:grid;grid-template-columns:1fr 1fr 28px;gap:var(--qu-s-2);align-items:center}" +
			".qcm-level-head{font-size:var(--qu-fs-sm);color:var(--qu-muted)}" +
			".qcm-pick{display:flex;flex-direction:column;gap:var(--qu-s-2)}" +
			".qcm-pick-list{display:flex;flex-direction:column;gap:var(--qu-s-2);max-height:360px;overflow:auto;padding:var(--qu-s-1) 0}" +
			".qcm-foot{display:flex;justify-content:space-between;align-items:center;width:100%}";
		function installCss() {
			if (typeof document === "undefined" || document.querySelector("style[data-plugin-css='dsh-qiao-custom-models']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-custom-models";
			tag.dataset.pluginCss = "dsh-qiao-custom-models";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		/** 设置导航里这一行的图标（lucide:cpu，原样照抄，线宽随导航 1.6）；不登记时 dsh 画齿轮。 */
		function CustomModelsNavIcon({ size }) {
			return jsxs("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, children: [
				jsx("path", { d: "M12 20v2m0-20v2m5 16v2m0-20v2M2 12h2m-2 5h2M2 7h2m16 5h2m-2 5h2M20 7h2M7 20v2M7 2v2" }),
				jsx("rect", { width: 16, height: 16, x: 4, y: 4, rx: 2 }),
				jsx("rect", { width: 8, height: 8, x: 8, y: 8, rx: 1 })
			] });
		}
		const inject = ["locale", "slots"];
		/** 设置里最后一个分区（「关于」1000 之前）：不常用，不和账号、通用这些排在一起。 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-custom-models: dictionaries");
			ctx.effect(() => registerDebug(), "qiao-custom-models: debug menu");
			installCss();
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "qiao-custom-models",
				order: 999,
				label: () => ctx.locale.bind(NS)("nav"),
				locale: NS
			}, CustomModels));
			ctx.slots.inject("settings.section.icon", () => ctx.slots.register({ name: "settings.section.icon", id: "qiao-custom-models" }, CustomModelsNavIcon));
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.__test = { DICTS, ProviderRow, sendProvider, PROTOCOLS, LEVELS, DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS, draftBody, draftOf, emptyDraft, errorText, matches, mergeDiscovered, fillRows, fillKnown, pickNote, modelOf, rowOf, post, postOwn, routeValue, smallOptions, OwnModels };
		return module.exports;
	}
});
