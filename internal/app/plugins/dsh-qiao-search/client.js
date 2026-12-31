window.__ModuleLoader__.load({
	id: "dsh-qiao-search",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		const ui = require("dsh-qiao-ui");
		/** dsh 的图标库：侧栏入口用它的搜索图标，和侧栏别的入口一样的 1px 细线（用户 12-03：原来那个偏粗）。拿不到就用自己画的。 */
		let primitives = null;
		try {
			primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		} catch {
			primitives = null;
		}
		const h = react.createElement;
		const { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } = react;
		//#region 文案
		const NS = "qiaoSearch";
		const DICTS = {
			zh: {
				entry: "搜索",
				placeholder: "搜索会话、文件、记忆…",
				clear: "清空",
				"tab.all": "全部",
				"tab.sess": "会话",
				"tab.file": "文件",
				"tab.mem": "记忆",
				"tab.kb": "知识库",
				"group.sess": "会话",
				"group.file": "文件",
				"group.mem": "记忆",
				"group.kb": "知识库",
				"group.ext": "扩展",
				"group.recentSess": "最近会话",
				"group.recentFile": "最近交付",
				more: "全部 {n} 个 ›",
				bot: "Bot",
				delivered: "交付",
				parsing: "解析中",
				withBot: "和 {name}",
				room: "群聊 · {n} 个 Bot",
				from: "来自「{from}」",
				missing: "已不在原位置 · 来自「{from}」",
				ownMemory: "{name} · Bot 记忆",
				groupMemory: "{name} · 群聊记忆",
				"layer.personal": "个人记忆",
				"layer.workspace": "工作区记忆",
				"layer.team": "工作区记忆",
				deep: "在知识库中深度检索「{q}」",
				deepCost: "计 1 次检索",
				deepBusy: "正在深度检索…",
				score: "相关度 {score}",
				skill: "技能",
				mcp: "MCP",
				"act.openSession": "打开会话",
				"act.open": "打开",
				"act.back": "回到会话",
				"act.memory": "在记忆里打开",
				"act.view": "查看",
				"act.newSession": "用它开新会话",
				"key.select": "选择",
				"key.open": "打开",
				"key.switch": "切换",
				empty: "没有找到「{q}」",
				archivedSearch: "在已归档会话中查找「{q}」",
				archivedBusy: "正在查找已归档会话…",
				archivedEmpty: "已归档会话里也没有「{q}」",
				archivedTag: "已归档",
				untitled: "未命名会话",
				justNow: "刚刚",
				minutes: "{n} 分钟前",
				hours: "{n} 小时前",
				yesterday: "昨天",
				date: "{m}-{d}"
			},
			en: {
				entry: "Search",
				placeholder: "Search sessions, files, memory…",
				clear: "Clear",
				"tab.all": "All",
				"tab.sess": "Sessions",
				"tab.file": "Files",
				"tab.mem": "Memory",
				"tab.kb": "Knowledge",
				"group.sess": "Sessions",
				"group.file": "Files",
				"group.mem": "Memory",
				"group.kb": "Knowledge base",
				"group.ext": "Extensions",
				"group.recentSess": "Recent sessions",
				"group.recentFile": "Recently delivered",
				more: "All {n} ›",
				bot: "Bot",
				delivered: "Delivered",
				parsing: "Parsing",
				withBot: "With {name}",
				room: "Group · {n} Bots",
				from: "From “{from}”",
				missing: "Moved or deleted · from “{from}”",
				ownMemory: "{name} · Bot memory",
				groupMemory: "{name} · Group memory",
				"layer.personal": "Personal memory",
				"layer.workspace": "Workspace memory",
				"layer.team": "Workspace memory",
				deep: "Deep search the knowledge base for “{q}”",
				deepCost: "Counts as 1 search",
				deepBusy: "Searching…",
				score: "Score {score}",
				skill: "Skill",
				mcp: "MCP",
				"act.openSession": "Open session",
				"act.open": "Open",
				"act.back": "Back to session",
				"act.memory": "Open in memory",
				"act.view": "View",
				"act.newSession": "New session with it",
				"key.select": "Select",
				"key.open": "Open",
				"key.switch": "Switch",
				empty: "No results for “{q}”",
				archivedSearch: "Search archived sessions for “{q}”",
				archivedBusy: "Searching archived sessions…",
				archivedEmpty: "No results for “{q}” in archived sessions either",
				archivedTag: "Archived",
				untitled: "Untitled session",
				justNow: "Just now",
				minutes: "{n} min ago",
				hours: "{n} h ago",
				yesterday: "Yesterday",
				date: "{m}/{d}"
			}
		};
		//#endregion
		//#region 接口
		const ROUTE = "api/qiao-search";
		const THUMB = "api/qiao-search/thumb";
		const FACE = "api/qiao-search/face";
		const KB_API = "/qiao-kb/v1/";
		/** 输入停多久发请求：本地 80 ms，云端 300 ms。 */
		const LOCAL_DELAY_MS = 80;
		const CLOUD_DELAY_MS = 300;
		/** 会话索引还在建时，多久再要一次本地结果。 */
		const POLL_MS = 1e3;
		/** 建索引时会话组里没有结果，先放几行骨架。 */
		const SKELETON_ROWS = 3;

		async function post(body, signal, fetchImpl = (...args) => fetch(...args)) {
			const response = await fetchImpl(ROUTE, {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
				...signal === void 0 ? {} : { signal }
			});
			if (!response.ok) throw new Error(`HTTP ${response.status}`);
			const result = await response.json();
			if (!result?.ok) throw Object.assign(new Error(result?.error?.message ?? "Request failed"), { code: result?.error?.code });
			return result.value;
		}
		/** 知识库的跨库语义检索（照常计次数），经 qiao-kb 的代理。 */
		async function deepSearch(q, fetchImpl = (...args) => fetch(...args)) {
			const response = await fetchImpl(`${KB_API}search`, {
				method: "POST",
				credentials: "same-origin",
				headers: { accept: "application/json", "content-type": "application/json", "x-qiao-kb": "1" },
				body: JSON.stringify({ query: q, mode: "hybrid" })
			});
			let body = null;
			try {
				body = await response.json();
			} catch {}
			if (!response.ok) throw Object.assign(new Error(typeof body?.error?.message === "string" && body.error.message !== "" ? body.error.message : `HTTP ${response.status}`), { code: body?.error?.code ?? "error" });
			return Array.isArray(body?.hits) ? body.hits : [];
		}
		//#endregion
		//#region 状态
		/**
		 * 面板的状态，一个 store。关掉再打开时保留输入和 tab。
		 * local：本地结果（会话、文件、Bot 记忆、扩展）；cloud：知识库文档和记忆（`unavailable` 时这两组不显示）；
		 * deep：深度检索（只在选中那一行按 ↵ 时发）。
		 */
		function createStore({ postImpl = post, deepImpl = deepSearch, schedule = (fn, ms) => setTimeout(fn, ms), cancel = (id) => clearTimeout(id) } = {}) {
			let state = {
				open: false,
				q: "",
				tab: "all",
				sel: 0,
				seq: 0,
				local: { q: null, data: null },
				cloud: { q: null, state: "idle", data: null },
				deep: { q: null, state: "idle", hits: [], error: null },
				// 「在已归档会话中查找」：点了以后这个 q 的本地查询带 archived: true（q 一变就回到不带）。
				archived: { q: null, busy: false }
			};
			const listeners = new Set();
			const set = (next) => {
				state = { ...state, ...next };
				for (const listener of listeners) listener();
			};
			let localTimer = null;
			let cloudTimer = null;
			let pollTimer = null;
			let localAbort = null;
			let cloudAbort = null;
			const runLocal = (q) => {
				localAbort?.abort();
				const abort = new AbortController();
				localAbort = abort;
				const withArchived = q !== "" && state.archived.q === q;
				postImpl(withArchived ? { op: "local", q, archived: true } : { op: "local", q }, abort.signal).then((data) => {
					if (abort.signal.aborted || state.q.trim() !== q) return;
					set({ local: { q, data }, ...(withArchived ? { archived: { q, busy: false } } : {}) });
					// 还在建索引：面板开着就每 POLL_MS 再要一次，建完（indexing 不再是 true）就停。同一时间只有一个。
					if (pollTimer !== null) cancel(pollTimer);
					pollTimer = null;
					if (data?.indexing === true && state.open) pollTimer = schedule(() => {
						pollTimer = null;
						if (state.q.trim() === q && state.open) runLocal(q);
					}, POLL_MS);
				}, () => {
					if (!abort.signal.aborted && state.q.trim() === q) set({ local: { q, data: state.local.data ?? { sessions: [], files: [], botMemories: [], extensions: [] } }, ...(withArchived ? { archived: { q, busy: false } } : {}) });
				});
			};
			const runCloud = (q) => {
				cloudAbort?.abort();
				const abort = new AbortController();
				cloudAbort = abort;
				postImpl({ op: "cloud", q }, abort.signal).then((data) => {
					if (abort.signal.aborted || state.q.trim() !== q) return;
					set({ cloud: { q, state: data?.unavailable ? "unavailable" : "done", data } });
				}, () => {
					if (!abort.signal.aborted && state.q.trim() === q) set({ cloud: { q, state: "failed", data: null } });
				});
			};
			const query = (raw) => {
				const q = raw.trim();
				if (localTimer !== null) cancel(localTimer);
				if (cloudTimer !== null) cancel(cloudTimer);
				localTimer = schedule(() => {
					localTimer = null;
					runLocal(q);
				}, q === "" ? 0 : LOCAL_DELAY_MS);
				if (q === "") {
					cloudAbort?.abort();
					cloudTimer = null;
					return;
				}
				if (state.cloud.q !== q) set({ cloud: { q, state: "loading", data: null } });
				cloudTimer = schedule(() => {
					cloudTimer = null;
					runCloud(q);
				}, CLOUD_DELAY_MS);
			};
			return {
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				getSnapshot: () => state,
				open(tab) {
					set({ open: true, seq: state.seq + 1, sel: 0, ...typeof tab === "string" ? { tab } : {} });
					query(state.q);
				},
				close() {
					if (pollTimer !== null) cancel(pollTimer);
					pollTimer = null;
					localAbort?.abort();
					cloudAbort?.abort();
					set({ open: false });
				},
				setQuery(q) {
					set({ q, sel: 0 });
					query(q);
				},
				setTab: (tab) => set({ tab, sel: 0 }),
				setSel: (sel) => set({ sel }),
				searchArchived() {
					const q = state.q.trim();
					if (q === "" || state.archived.q === q) return;
					set({ archived: { q, busy: true } });
					runLocal(q);
				},
				deep() {
					const q = state.q.trim();
					if (q === "" || state.deep.q === q && (state.deep.state === "loading" || state.deep.state === "done" || state.deep.state === "failed")) return;
					set({ deep: { q, state: "loading", hits: [], error: null } });
					deepImpl(q).then((hits) => {
						if (state.deep.q === q) set({ deep: { q, state: "done", hits, error: null } });
					}, (error) => {
						if (state.deep.q === q) set({ deep: { q, state: "failed", hits: [], error: error?.message ?? String(error) } });
					});
				}
			};
		}
		//#endregion
		//#region 结果
		const TABS = ["all", "sess", "file", "mem"]; // 社区版没有知识库
		/** 知识库文档还在解析：pending、processing（failed 是重新解析失败，旧内容还在，算好的）。没有 status 算好的。 */
		const parsing = (doc) => doc?.status === "pending" || doc?.status === "processing";
		/**
		 * 按状态排出各组：`{ sess, file, mem, kb, ext }`，每项 `{ k, ... }`。k：sess、file、mem（Bot 记忆）、kbmem（知识库记忆）、
		 * kb（文档）、hit（深度检索结果）、deep（深度检索那一行）、ext。
		 */
		function groupsOf(state) {
			const q = state.q.trim();
			const local = state.local.q === q ? state.local.data : null;
			const r = { sess: [], file: [], mem: [], kb: [], ext: [] };
			if (local !== null) {
				r.sess = (local.sessions ?? []).map((s) => ({ k: "sess", s }));
				r.file = (local.files ?? []).map((f) => ({ k: "file", f }));
				r.mem = (local.botMemories ?? []).map((m) => ({ k: "mem", m }));
				r.ext = (local.extensions ?? []).map((e) => ({ k: "ext", e }));
			}
			if (q === "") return r;
			const cloud = state.cloud.q === q && state.cloud.state === "done" ? state.cloud.data : null;
			if (cloud !== null) {
				r.mem.push(...(cloud.memories ?? []).map((m) => ({ k: "kbmem", m })));
				r.kb = (cloud.documents ?? []).map((d) => ({ k: "kb", d }));
			}
			if (state.cloud.q === q && state.cloud.state === "unavailable") return r;
			if (state.deep.q === q && state.deep.state === "done") r.kb.push(...state.deep.hits.map((hit) => ({ k: "hit", hit })));
			return r;
		}
		const real = (list) => list.filter((it) => it.k !== "deep" && it.k !== "hit");
		/**
		 * 画哪几组、每组哪几条（「全部」里每组最多 4 条，空输入时每组 4 / 3 条）。
		 * @returns `{ groups: [{ key, label, items, more, spin }], items, empty, counts, cloudLoading }`。
		 */
		function layoutOf(state) {
			const q = state.q.trim();
			const r = groupsOf(state);
			const cloudLoading = q !== "" && state.cloud.q === q && state.cloud.state === "loading" || q !== "" && state.cloud.q !== q;
			const indexing = state.local.data?.indexing === true;
			const order = q === "" ? [["sess", "group.recentSess"], ["file", "group.recentFile"]] : [["sess", "group.sess"], ["file", "group.file"], ["mem", "group.mem"], ["ext", "group.ext"]];
			const tab = state.tab;
			const groups = [];
			const items = [];
			for (const [key, label] of order) {
				if (tab !== "all" && key !== tab) continue;
				if (key === "ext" && tab !== "all") continue;
				const list = r[key];
				const rows = real(list);
				const spin = key === "mem" || key === "kb" ? cloudLoading : key === "sess" ? indexing : false;
				if (rows.length === 0 && !spin && !(key === "kb" && list.length > 0)) continue;
				const cap = tab !== "all" ? Infinity : q === "" ? (key === "sess" ? 4 : 3) : key === "ext" ? 5 : 4;
				const shown = rows.length > cap ? [...rows.slice(0, cap), ...list.filter((it) => it.k === "deep" || it.k === "hit")] : list;
				const more = tab === "all" && q !== "" && rows.length > cap && key !== "ext" ? rows.length : 0;
				const skeleton = key === "sess" && indexing && rows.length === 0 ? SKELETON_ROWS : 0;
				groups.push({ key, label, items: shown, more, spin, skeleton, start: items.length });
				items.push(...shown);
			}
			const counts = {};
			for (const key of ["sess", "file", "mem", "kb"]) counts[key] = q === "" ? 0 : real(r[key]).length;
			// 还在建索引时不说「没有找到」：会话组带转圈和骨架行顶着。
			const empty = q !== "" && state.local.q === q && !cloudLoading && !indexing && items.every((it) => it.k === "deep");
			// 没有结果时多一行「在已归档会话中查找」；查过了（这个 q）就不再给，空状态改说归档里也没有。
			const arch = state.archived ?? { q: null, busy: false };
			const archivedTried = arch.q === q && !arch.busy;
			const archivedItem = empty && !archivedTried ? { k: "arch", busy: arch.q === q } : null;
			if (archivedItem !== null) items.unshift(archivedItem);
			return { groups, items, empty, counts, cloudLoading, indexing, archivedItem, archivedTried };
		}
		//#endregion
		//#region 打开
		const fire = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));
		const openTarget = (target) => target && fire("qiao:notification-click", target);
		//#endregion
		//#region 小件
		function SearchIcon({ size = 16 }) {
			return h("svg", { width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", "aria-hidden": true, "data-qiao-search-icon": "" }, h("circle", { cx: 7, cy: 7, r: 4.5 }), h("path", { d: "M10.5 10.5 14 14" }));
		}
		/** 侧栏「搜索」入口的图标。 */
		function NavSearchIcon({ size = 16 }) {
			return primitives?.IconSearchOutlineRegular ? h(primitives.IconSearchOutlineRegular, { size }) : h(SearchIcon, { size });
		}
		const ICON_PATHS = {
			chat: ["M3 3.5h10v7H7l-3 2.5v-2.5H3z"],
			mem: ["M8 2.5a4 4 0 0 0-2.5 7.1V12h5V9.6A4 4 0 0 0 8 2.5zM6 14h4"],
			kb: ["M3.5 2.5h6l3 3v8h-9z", "M9.5 2.5v3h3"],
			deep: ["M10.5 10.5 14 14M5 7h4M7 5v4"],
			skill: ["M8 2l1.6 3.4L13 6l-2.5 2.4.6 3.6L8 10.3 4.9 12l.6-3.6L3 6l3.4-.6z"],
			plug: ["M6 2v3M10 2v3M4.5 5h7v3a3.5 3.5 0 0 1-7 0zM8 11.5V14"],
			file: ["M3.5 2.5h6l3 3v8h-9z"]
		};
		function Glyph({ name }) {
			return h("svg", { viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinejoin: "round", strokeLinecap: "round", "aria-hidden": true }, name === "deep" ? h("circle", { cx: 7, cy: 7, r: 4.5 }) : null, ICON_PATHS[name].map((d) => h("path", { key: d, d })));
		}
		/**
		* 文件类型角标：底色是各类文件约定俗成的颜色（Word 蓝、Excel 绿、PPT 橙……），有固定含义，不随主题色变。
		* 走 qiao-ui 的文件类型令牌（和组件库的文件卡同一套），后备值是组件库的值；角标上的字用 --qu-file-on。
		*/
		const FILE_COLOR = { word: "var(--qu-file-word, #2b6be0)", slides: "var(--qu-file-slides, #e0622b)", sheet: "var(--qu-file-sheet, #1f9d57)", pdf: "var(--qu-file-pdf, #d64545)", text: "var(--qu-file-text, #6b7280)", python: "var(--qu-file-python, #3572a5)", js: "var(--qu-file-js, #b59a12)", ts: "var(--qu-file-ts, #3178c6)", html: "var(--qu-file-html, #e34c26)", archive: "var(--qu-file-archive, #8a6d3b)", video: "var(--qu-file-video, #7c3aed)", audio: "var(--qu-file-audio, #db2777)" };
		const EXT = { doc: ["W", FILE_COLOR.word], docx: ["W", FILE_COLOR.word], ppt: ["P", FILE_COLOR.slides], pptx: ["P", FILE_COLOR.slides], key: ["K", FILE_COLOR.slides], xls: ["X", FILE_COLOR.sheet], xlsx: ["X", FILE_COLOR.sheet], csv: ["CSV", FILE_COLOR.sheet], numbers: ["N", FILE_COLOR.sheet], pdf: ["PDF", FILE_COLOR.pdf], md: ["MD", FILE_COLOR.text], txt: ["TXT", FILE_COLOR.text], py: ["PY", FILE_COLOR.python], js: ["JS", FILE_COLOR.js], ts: ["TS", FILE_COLOR.ts], html: ["HTML", FILE_COLOR.html], zip: ["ZIP", FILE_COLOR.archive], mp4: ["MP4", FILE_COLOR.video], mov: ["MOV", FILE_COLOR.video], mp3: ["MP3", FILE_COLOR.audio] };
		const extOf = (name) => {
			const dot = String(name).lastIndexOf(".");
			return dot < 0 ? "" : String(name).slice(dot + 1).toLowerCase();
		};
		function FileIcon({ f }) {
			if (f.image && !f.missing) return h("div", { className: "qsr-ic qsr-thumb" }, h("img", { src: `${THUMB}?path=${encodeURIComponent(f.path)}`, alt: "", loading: "lazy", onError: (event) => {
				event.currentTarget.style.visibility = "hidden";
			} }));
			const known = EXT[extOf(f.name)];
			if (!known) return h("div", { className: "qsr-ic qsr-plain" }, h(Glyph, { name: "file" }));
			const [label, color] = known;
			return h("div", { className: "qsr-ic", style: { background: color, fontSize: label.length > 2 ? 9 : 11 } }, label);
		}
		/** Bot 头像：名字的第一个字，底色同 Bot 页的头像色（--qbt-av-N，dsh-qiao-bot 定义的）。 */
		const COLOR_IDS = ["deepseek", "brown", "magenta", "green", "yellow", "red", "blue", "violet", "cyan", "orange", "gray", "aurora"];
		function colorSlot(bot) {
			const named = COLOR_IDS.indexOf(bot?.color);
			if (named >= 0) return named;
			let hash = 0;
			for (const char of String(bot?.id ?? "")) hash = hash * 31 + char.codePointAt(0) >>> 0;
			return hash % COLOR_IDS.length;
		}
		/**
		 * Bot 头像，同 Bot 页侧栏：上传的照片，否则巧仔头像的静止正脸（都由 node 半边画好，GET api/qiao-search/face，
		 * 结果里每个 Bot 带一个 face 键，头像换了键就变，浏览器按地址缓存）；没有 face、图加载不出来时是名字的第一个字，
		 * 底色同 Bot 页的头像色（--qbt-av-N，dsh-qiao-bot 定义的）。
		 */
		const faceUrl = (bot) => typeof bot?.face === "string" && bot.face !== "" && typeof bot.id === "string" ? `${FACE}?bot=${encodeURIComponent(bot.id)}&v=${encodeURIComponent(bot.face)}` : null;
		function Face({ bot, small = false }) {
			const name = [...String(bot?.name ?? "").trim()];
			const url = faceUrl(bot);
			const [failed, setFailed] = useState(null);
			const pic = url !== null && failed !== url;
			return h("div", { className: `qsr-av${small ? " qsr-av-sm" : " qsr-ic"}`, style: { background: `var(--qbt-av-${colorSlot(bot)},#9499a3)` } }, pic ? h("img", { src: url, alt: "", draggable: false, onError: () => setFailed(url) }) : (name[0] ?? "?").toUpperCase());
		}
		function BotFace({ bot }) {
			return h(Face, { bot });
		}
		/** 群的头像，同 Bot 页侧栏的群：前两个成员叠在一起；没有成员时是 #。 */
		function RoomFace({ room }) {
			const members = (room?.members ?? []).slice(0, 2);
			if (members.length === 0) return h("div", { className: "qsr-ic qsr-plain qsr-hash" }, "#");
			if (members.length === 1) return h(BotFace, { bot: members[0] });
			return h("div", { className: "qsr-ic qsr-stack" }, members.map((bot) => h(Face, { key: bot.id, bot, small: true })));
		}
		/** q 在 text 里第一次出现的地方标黄。 */
		function Hl({ text, q }) {
			const value = String(text ?? "");
			if (!q) return value;
			const at = value.toLowerCase().indexOf(q.toLowerCase());
			if (at < 0) return value;
			return h(react.Fragment, null, value.slice(0, at), h("mark", null, value.slice(at, at + q.length)), value.slice(at + q.length));
		}
		const Kbd = ({ children }) => h(ui.Kbd, null, children);
		const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
		const MOD = IS_MAC ? "⌘" : "Ctrl+";
		function whenText(t, time) {
			const at = Number(time);
			if (!Number.isFinite(at) || at <= 0) return "";
			const now = Date.now();
			const diff = now - at;
			if (diff < 6e4) return t("justNow");
			if (diff < 36e5) return t("minutes", { n: Math.floor(diff / 6e4) });
			const day = new Date(at);
			const today = new Date(now);
			if (day.toDateString() === today.toDateString()) return t("hours", { n: Math.floor(diff / 36e5) });
			const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
			if (day.toDateString() === yesterday.toDateString()) return t("yesterday");
			const pad = (n) => String(n).padStart(2, "0");
			return t("date", { m: pad(day.getMonth() + 1), d: pad(day.getDate()) });
		}
		const isoTime = (value) => {
			const at = typeof value === "string" ? Date.parse(value) : Number(value);
			return Number.isFinite(at) ? at : 0;
		};
		/**
		 * 交付文件的来源：会话标题，Bot / 群的会话再带上 Bot 或群名。qiao-bot 给自己的会话起的标题本来就是
		 * 「Bot 名」「Bot 名 · 群名」「群名」，名字已经在标题里时不再接一遍（否则成了「小满 · 迭代小组 · 迭代小组」）。
		 */
		function sourceText(t, f) {
			const title = String(f.sessionTitle ?? "").trim();
			const owner = String(f.bot?.name ?? f.room?.name ?? "").trim();
			if (owner === "") return title || t("untitled");
			if (title === "") return owner;
			return title.split(" · ").includes(owner) ? title : `${title} · ${owner}`;
		}
		//#endregion
		//#region 一行
		/** 骨架行：和会话行一样高，图标位和两行字换成灰条。 */
		function SkeletonRow({ i }) {
			return h("div", { className: "qsr-it qsr-sk", "aria-hidden": true }, h(ui.Skeleton, { width: 26, height: 26, radius: "var(--qu-r-md)" }), h("div", { className: "qsr-tx" }, h(ui.Skeleton, { className: "qsr-sk-t", width: `${[46, 34, 40][i % 3]}%`, height: 10 }), h(ui.Skeleton, { width: `${[22, 28, 18][i % 3]}%`, height: 8 })));
		}
		function Row({ t, it, q, on, index, onPick, onHover, deep }) {
			const props = { className: `qsr-it${on ? " on" : ""}`, "data-i": index, role: "option", "aria-selected": on, onMouseMove: () => !on && onHover(index), onMouseDown: (event) => event.preventDefault(), onClick: (event) => onPick(index, event.metaKey || event.ctrlKey) };
			const act = (...pairs) => h("span", { className: "qsr-act" }, pairs.flatMap(([key, label], i) => [h(Kbd, { key: `k${i}` }, key), h("span", { key: `l${i}` }, label)]));
			const right = (when, action) => h("div", { className: "qsr-rt" }, when ? h("span", { className: "qsr-when" }, when) : null, action);
			if (it.k === "sess") {
				const s = it.s;
				const title = s.title || (s.kind === "bot" ? s.bot?.name : s.kind === "room" ? s.room?.name : "") || t("untitled");
				const where = s.kind === "bot" ? t("withBot", { name: s.bot?.name ?? "" }) : s.kind === "room" ? t("room", { n: s.room?.members?.length ?? 0 }) : s.project ?? "";
				const face = s.kind === "bot" ? h(BotFace, { bot: s.bot }) : s.kind === "room" ? h(RoomFace, { room: s.room }) : h("div", { className: "qsr-ic qsr-plain" }, h(Glyph, { name: "chat" }));
				const sub = !s.titleHit && s.snippet ? h(react.Fragment, null, where ? `${where} · ` : "", h(Hl, { text: s.snippet, q })) : where;
				return h("div", props, face, h("div", { className: "qsr-tx" }, h("div", { className: "qsr-t" }, h(Hl, { text: title, q }), s.kind === "bot" ? h(ui.Tag, { size: "sm", className: "qsr-tag" }, t("bot")) : null, s.archived ? h(ui.Tag, { size: "sm", className: "qsr-tag" }, t("archivedTag")) : null), sub ? h("div", { className: "qsr-s" }, sub) : null), right(whenText(t, s.updatedAt), act(["↵", t("act.openSession")])));
			}
			if (it.k === "file") {
				const f = it.f;
				const from = f.delivered ? sourceText(t, f) : "";
				const sub = f.delivered ? h(Hl, { text: t(f.missing ? "missing" : "from", { from }), q }) : f.dir ?? f.path;
				const action = !f.delivered ? act(["↵", t("act.open")]) : f.missing ? act(["↵", t("act.back")]) : act(["↵", t("act.open")], [`${MOD}↵`, t("act.back")]);
				return h("div", { ...props, className: `${props.className}${f.missing ? " dim" : ""}`, title: f.path }, h(FileIcon, { f }), h("div", { className: "qsr-tx" }, h("div", { className: "qsr-t" }, h(Hl, { text: f.name, q }), f.delivered ? h(ui.Tag, { size: "sm", className: "qsr-tag" }, t("delivered")) : null), h("div", { className: "qsr-s" }, sub)), right(f.delivered ? whenText(t, f.time) : "", action));
			}
			if (it.k === "mem") {
				const m = it.m;
				const face = m.scope === "group" ? h(RoomFace, { room: m.room }) : h(BotFace, { bot: m.bot });
				const scope = m.scope === "group" ? t("groupMemory", { name: m.room?.name ?? "" }) : t("ownMemory", { name: m.bot?.name ?? "" });
				return h("div", props, face, h("div", { className: "qsr-tx" }, h("div", { className: "qsr-t" }, h(Hl, { text: m.text, q })), h("div", { className: "qsr-s" }, scope)), right("", act(["↵", t("act.memory")])));
			}
			if (it.k === "kbmem") {
				const m = it.m;
				const layer = t(`layer.${m.layer}`);
				return h("div", props, h("div", { className: "qsr-ic qsr-plain" }, h(Glyph, { name: "mem" })), h("div", { className: "qsr-tx" }, h("div", { className: "qsr-t" }, h(Hl, { text: m.content, q })), h("div", { className: "qsr-s" }, layer === `layer.${m.layer}` ? t("layer.personal") : layer)), right("", act(["↵", t("act.memory")])));
			}
			if (it.k === "kb") {
				const d = it.d;
				return h("div", props, h("div", { className: "qsr-ic qsr-plain" }, h(Glyph, { name: "kb" })), h("div", { className: "qsr-tx" }, h("div", { className: "qsr-t" }, h(Hl, { text: d.name, q }), parsing(d) ? h(ui.Tag, { size: "sm", className: "qsr-tag" }, t("parsing")) : null), h("div", { className: "qsr-s" }, d.library_name ?? "")), right(whenText(t, isoTime(d.updated_at)), act(["↵", t("act.open")])));
			}
			if (it.k === "hit") {
				const hit = it.hit;
				const score = typeof hit.score === "number" ? hit.score.toFixed(2) : null;
				return h("div", props, h("div", { className: "qsr-ic qsr-plain" }, h(Glyph, { name: "deep" })), h("div", { className: "qsr-tx" }, h("div", { className: "qsr-t" }, hit.file_name || hit.document_id, score === null ? null : h(ui.Tag, { size: "sm", className: "qsr-tag" }, t("score", { score }))), h("div", { className: "qsr-s qsr-multi" }, hit.library_name ? `${hit.library_name} · ` : "", h(Hl, { text: hit.citation?.text ?? "", q }))), right("", act(["↵", t("act.open")])));
			}
			if (it.k === "arch") return h("div", { ...props, className: `${props.className} qsr-deep` }, h("div", { className: "qsr-ic qsr-plain" }, it.busy ? h(ui.Spinner, { size: 12 }) : h(Glyph, { name: "chat" })), h("div", { className: "qsr-tx" }, h("div", { className: "qsr-t" }, it.busy ? t("archivedBusy") : t("archivedSearch", { q }))));
			if (it.k === "deep") {
				const busy = deep.q === q && deep.state === "loading";
				const failed = deep.q === q && deep.state === "failed";
				return h("div", { ...props, className: `${props.className} qsr-deep` }, h("div", { className: "qsr-ic qsr-plain" }, busy ? h(ui.Spinner, { size: 12 }) : h(Glyph, { name: "deep" })), h("div", { className: "qsr-tx" }, h("div", { className: "qsr-t" }, busy ? t("deepBusy") : failed ? deep.error : t("deep", { q }))), busy || failed ? null : h("div", { className: "qsr-rt qsr-cost" }, t("deepCost")));
			}
			if (it.k === "ext") {
				const e = it.e;
				const action = e.type === "skill" ? act(["↵", t("act.view")], [`${MOD}↵`, t("act.newSession")]) : act(["↵", t("act.view")]);
				return h("div", props, h("div", { className: "qsr-ic qsr-plain" }, h(Glyph, { name: e.type === "skill" ? "skill" : "plug" })), h("div", { className: "qsr-tx" }, h("div", { className: "qsr-t" }, h(Hl, { text: e.name, q }), h(ui.Tag, { size: "sm", className: "qsr-tag" }, t(e.type === "skill" ? "skill" : "mcp"))), e.description ? h("div", { className: "qsr-s" }, h(Hl, { text: e.description, q })) : null), right("", action));
			}
			return null;
		}
		//#endregion
		//#region 面板
		function createPalette({ store, t, actions }) {
			return function SearchPalette() {
				const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
				const input = useRef(null);
				const list = useRef(null);
				const q = state.q.trim();
				const view = useMemo(() => layoutOf(state), [state]);
				const sel = Math.min(state.sel, Math.max(0, view.items.length - 1));
				// 关的时候先放完退场动画（CLOSE_MS）再卸下；退场中又打开就直接回到打开（换回入场动画）。
				const [closing, setClosing] = useState(false);
				const wasOpen = useRef(state.open);
				useLayoutEffect(() => {
					if (state.open) {
						wasOpen.current = true;
						setClosing(false);
						return;
					}
					if (!wasOpen.current) return;
					wasOpen.current = false;
					setClosing(true);
					const timer = setTimeout(() => setClosing(false), CLOSE_MS);
					return () => clearTimeout(timer);
				}, [state.open]);
				useLayoutEffect(() => {
					if (!state.open) return;
					input.current?.focus();
					input.current?.select();
				}, [state.open, state.seq]);
				useEffect(() => {
					list.current?.querySelector(".qsr-it.on")?.scrollIntoView?.({ block: "nearest" });
				}, [sel, state.tab]);
				if (!state.open && !closing) return null;
				const pick = (index, alt) => {
					const it = view.items[index];
					if (!it) return;
					if (it.k === "deep") return store.deep();
					if (it.k === "arch") return store.searchArchived();
					if (actions.run(it, alt) !== false) store.close();
				};
				const onKey = (event) => {
					if (event.isComposing || event.keyCode === 229 || !store.getSnapshot().open) return;
					// 按住方向键连发时不等重画：从 store 里读当前选中的那一行。
					const sel = Math.min(store.getSnapshot().sel, Math.max(0, view.items.length - 1));
					if (event.key === "ArrowDown") {
						event.preventDefault();
						store.setSel(Math.min(view.items.length - 1, sel + 1));
					} else if (event.key === "ArrowUp") {
						event.preventDefault();
						store.setSel(Math.max(0, sel - 1));
					} else if (event.key === "Enter") {
						event.preventDefault();
						pick(sel, event.metaKey || event.ctrlKey);
					} else if (event.key === "Tab") {
						event.preventDefault();
						const at = TABS.indexOf(store.getSnapshot().tab);
						store.setTab(TABS[(at + (event.shiftKey ? TABS.length - 1 : 1)) % TABS.length]);
					} else if (event.key === "Escape") {
						event.preventDefault();
						event.stopPropagation();
						store.close();
					}
				};
				let body;
				if (view.empty) {
					const deepItem = view.items.find((it) => it.k === "deep");
					const deepAt = view.items.indexOf(deepItem);
					const archAt = view.archivedItem ? 0 : -1;
					body = h(react.Fragment, null, view.archivedItem ? [h("div", { key: "ah", className: "qsr-gh" }, t("group.sess")), h(Row, { key: "arch", t, it: view.archivedItem, q, on: sel === archAt, index: archAt, onPick: pick, onHover: store.setSel, deep: state.deep })] : null, deepItem ? [h("div", { key: "gh", className: "qsr-gh" }, t("group.kb")), h(Row, { key: "deep", t, it: deepItem, q, on: sel === deepAt, index: deepAt, onPick: pick, onHover: store.setSel, deep: state.deep })] : null, h("div", { className: "qsr-empty" }, h(ui.Empty, { icon: h(SearchIcon), title: t(view.archivedTried ? "archivedEmpty" : "empty", { q }) })));
				} else {
					body = view.groups.map((group) => h(react.Fragment, { key: group.key }, h("div", { className: "qsr-gh" }, t(group.label), group.spin ? h(ui.Spinner, { size: 12 }) : null, group.more > 0 ? h(ui.Link, { tone: "muted", className: "qsr-more", onMouseDown: (event) => event.preventDefault(), onClick: () => store.setTab(group.key) }, t("more", { n: group.more })) : null), group.items.map((it, i) => h(Row, { key: `${group.key}:${i}`, t, it, q, on: group.start + i === sel, index: group.start + i, onPick: pick, onHover: store.setSel, deep: state.deep })), Array.from({ length: group.skeleton ?? 0 }, (_, i) => h(SkeletonRow, { key: `sk${i}`, i }))));
				}
				return h("div", { className: `qsr-scrim${state.open ? "" : " out"}`, onMouseDown: (event) => {
					if (event.target === event.currentTarget) store.close();
				} }, h("div", { className: "qsr-pal", role: "dialog", "aria-modal": state.open, "aria-label": t("entry") },
					h("div", { className: "qsr-q" }, h(ui.SearchInput, {
						ref: input,
						size: "lg",
						variant: "borderless",
						value: state.q,
						placeholder: t("placeholder"),
						autoComplete: "off",
						spellCheck: false,
						"aria-label": t("entry"),
						prefix: h(SearchIcon),
						clearLabel: t("clear"),
						onChange: (event) => store.getSnapshot().open && store.setQuery(event.target.value),
						onKeyDown: onKey
					})),
					h("div", { className: "qsr-list", ref: list, role: "listbox" }, body),
					h("div", { className: "qsr-foot" }, h(ui.Tabs, {
						variant: "pill",
						"aria-label": t("key.switch"),
						value: state.tab,
						// 点了标签以后焦点回到搜索框：方向键、回车、Tab 都由搜索框接。
						onChange: (key) => {
							store.setTab(key);
							input.current?.focus();
						},
						items: TABS.map((key) => ({ value: key, label: t(`tab.${key}`), count: key !== "all" && view.counts[key] > 0 ? view.counts[key] : null }))
					}),
						h("div", { className: "qsr-keys" }, h(Kbd, null, "↑"), h(Kbd, null, "↓"), h("span", null, t("key.select")), h(Kbd, null, "↵"), h("span", null, t("key.open")), h(Kbd, null, "tab"), h("span", null, t("key.switch")), h(Kbd, null, "esc")))));
			};
		}
		//#endregion
		//#region 动作
		/**
		 * ↵ / ⌘↵ 做什么。返回 false 时面板不关。
		 * @param deps.openFile - async (path, reveal) => void。
		 * @param deps.selectPanel - (id) => void。
		 * @param deps.startSession - (prompt) => void，没有时 null。
		 */
		function createActions({ openFile = (path) => post({ op: "open", path }), selectPanel = () => {}, startSession = null } = {}) {
			return {
				run(it, alt) {
					if (it.k === "sess") return openTarget(it.s.open);
					if (it.k === "file") {
						const f = it.f;
						if (f.delivered && (alt || f.missing)) return openTarget(f.open);
						void openFile(f.path).catch(() => f.delivered && openTarget(f.open));
						return;
					}
					if (it.k === "mem") {
						const id = it.m.scope === "group" ? it.m.roomId : it.m.botId;
						return fire("qiao:bot-memory", { id, text: it.m.text });
					}
					if (it.k === "kbmem") return fire("qiao:kb-open", { memoryId: it.m.id });
					if (it.k === "kb") return fire("qiao:kb-open", { libraryId: it.d.library_id, documentId: it.d.id, name: it.d.name, libraryName: it.d.library_name ?? null });
					if (it.k === "hit") {
						const page = it.hit.location?.page ?? it.hit.location?.pageStart;
						return fire("qiao:kb-open", { libraryId: it.hit.library_id, documentId: it.hit.document_id, name: it.hit.file_name ?? null, libraryName: it.hit.library_name ?? null, page: typeof page === "number" ? page : null });
					}
					if (it.k === "ext") {
						if (it.e.type === "skill" && alt && startSession !== null) return startSession(`/${it.e.name} `);
						return selectPanel("plugins");
					}
				}
			};
		}
		//#endregion
		//#region 样式
		// 面板外壳（遮罩、弹出动画、结果行）是页面版式；输入框、按钮、分段、标签、键帽、骨架、空状态是 qiao-ui。颜色只用 --qu-* 令牌。
		/** 退场动画的时长；CSS 里 .qsr-scrim.out 的动画同长。 */
		const CLOSE_MS = 180;
		const CSS = ".qsr-scrim{animation:qsr-fade .15s ease-out;position:fixed;inset:0;z-index:1000;display:flex;justify-content:center;align-items:flex-start;padding:max(48px,12vh) 16px 24px;background:color-mix(in srgb,var(--qu-bg) 55%,transparent);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}" +
			".qsr-pal{width:700px;max-width:100%;height:560px;max-height:calc(100vh - 96px);display:flex;flex-direction:column;background:var(--qu-surface);color:var(--qu-fg);border-radius:var(--qu-r-2xl);box-shadow:var(--qu-shadow-pop),0 0 0 1px var(--qu-border);overflow:hidden;font-family:var(--qu-font);font-size:var(--qu-fs-md);line-height:var(--qu-lh-md)}" +
			// 入场从下往上弹出：以顶边为轴，起始时在下方 40px、往后仰（上宽下窄的倒梯形）、纵向压扁；顶边走得多、底边走得少，
			// 所以底边比顶边慢；弹簧曲线（linear()，阻尼比 .62）冲过约 3px 再慢慢收住，不是关键帧拼的回弹。设计稿 knowledge-base design/qiao-global-search/anim.html。
			".qsr-pal{transform-origin:50% 0;animation:qsr-in .45s cubic-bezier(.2,.9,.25,1),qsr-fade .16s ease-out;animation:qsr-in .6s linear(0,0.0136,0.0504,0.1051,0.1728,0.2493,0.3308,0.4144,0.4973,0.5776,0.6536,0.7242,0.7886,0.8462,0.8969,0.9406,0.9775,1.008,1.0324,1.0513,1.0653,1.0749,1.0807,1.0833,1.0832,1.0809,1.077,1.0718,1.0657,1.059,1.0521,1.0451,1.0383,1.0317,1.0256,1.02,1.0149,1.0105,1.0065,1.0032,1.0004,0.9982,0.9964,0.995,0.9941,0.9934,0.9931,0.993,1),qsr-fade .16s ease-out}" +
			".qsr-scrim.out{animation:qsr-fade-out .18s ease-in forwards;pointer-events:none}" +
			".qsr-scrim.out .qsr-pal{transform-origin:50% 50%;animation:qsr-out .18s cubic-bezier(.4,0,1,1) forwards}" +
			"@keyframes qsr-fade{from{opacity:0}}@keyframes qsr-fade-out{to{opacity:0}}" +
			"@keyframes qsr-in{from{transform:perspective(900px) translateY(40px) rotateX(-9deg) scaleY(.9)}}" +
			"@keyframes qsr-out{to{opacity:0;transform:translateY(24px) scale(.985)}}" +
			"@media (prefers-reduced-motion:reduce){.qsr-pal{animation:qsr-fade .15s ease-out}.qsr-scrim.out .qsr-pal{animation:none}}" +
			".qsr-q{flex:none;display:flex;align-items:center;height:52px;padding:0 var(--qu-s-3);border-bottom:1px solid var(--qu-border)}" +
			".qsr-list{flex:1;min-height:0;overflow-y:auto;padding:6px 8px 10px}" +
			".qsr-gh{display:flex;align-items:center;gap:6px;padding:10px var(--qu-s-2) var(--qu-s-1);font-size:var(--qu-fs-sm);color:var(--qu-subtle)}" +
			".qsr-more{margin-left:auto}" +
			".qsr-it{display:flex;align-items:center;gap:10px;min-height:40px;padding:5px var(--qu-s-2);border-radius:var(--qu-r-lg);cursor:pointer}" +
			".qsr-it.on{background:var(--qu-hover)}" +
			".qsr-it.dim{opacity:.5}" +
			".qsr-sk{cursor:default}" +
			".qsr-ic{width:26px;height:26px;flex:none;border-radius:var(--qu-r-md);display:grid;place-items:center;font-size:var(--qu-fs-xs);font-weight:var(--qu-fw-semibold);color:var(--qu-file-on);overflow:hidden}" +
			".qsr-ic svg{width:15px;height:15px}" +
			".qsr-plain{background:var(--qu-fill);color:var(--qu-muted)}" +
			".qsr-av{border-radius:50%;font-size:12px;display:grid;place-items:center;flex:none;overflow:hidden;color:var(--qu-on-primary);font-weight:var(--qu-fw-semibold)}" +
			".qsr-av>img{width:100%;height:100%;border-radius:50%;object-fit:cover;display:block;-webkit-user-drag:none}" +
			// 群：两个成员的小头像横着叠，同 Bot 页侧栏（AvatarStack），后一个描一圈面板底色。
			".qsr-stack{background:none;overflow:visible;display:flex;align-items:center;justify-content:flex-start}" +
			".qsr-av-sm{width:17px;height:17px;font-size:9px}" +
			".qsr-av-sm+.qsr-av-sm{margin-left:-6px;box-shadow:0 0 0 1.5px var(--qu-surface)}" +
			".qsr-it.on .qsr-av-sm+.qsr-av-sm{box-shadow:0 0 0 1.5px color-mix(in srgb,var(--qu-fg) 6%,var(--qu-surface))}" +
			".qsr-hash{border-radius:50%;font-size:13px}" +
			".qsr-thumb{width:34px;height:26px;border-radius:var(--qu-r-md);background:var(--qu-fill)}" +
			".qsr-thumb img{width:100%;height:100%;object-fit:cover;display:block}" +
			".qsr-tx{flex:1;min-width:0}" +
			".qsr-tag{margin-left:6px;vertical-align:1px}.qsr-sk-t{margin:3px 0 7px}" +
			".qsr-t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:var(--qu-fs-md);color:var(--qu-fg)}" +
			".qsr-s{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:var(--qu-fs-sm);color:var(--qu-subtle)}" +
			".qsr-s.qsr-multi{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}" +
			".qsr-rt{flex:none;display:flex;align-items:center;gap:6px;font-size:var(--qu-fs-xs);color:var(--qu-subtle)}" +
			".qsr-act{display:none;align-items:center;gap:4px}" +
			".qsr-it.on .qsr-act{display:flex}.qsr-it.on .qsr-when{display:none}" +
			".qsr-pal mark{background:color-mix(in srgb,var(--qu-warn) 30%,transparent);color:inherit;border-radius:var(--qu-r-xs);padding:0 1px}" +
			".qsr-empty{display:grid;place-items:center;height:70%}" +
			".qsr-foot{flex:none;display:flex;align-items:center;gap:var(--qu-s-1);height:44px;padding:0 var(--qu-s-2);border-top:1px solid var(--qu-border)}" +
			".qsr-keys{margin-left:auto;display:flex;align-items:center;gap:5px;font-size:var(--qu-fs-xs);color:var(--qu-subtle);white-space:nowrap}" +
			".qsr-keys span{margin-right:6px}" +
			"@media (max-width:640px){.qsr-keys{display:none}}" +
			// 侧栏「搜索」一行（sidebar.panellist）右边的 ⌘K。dsh 的面板行（dsh-client-ui-sidebar 的 PanelEntry）是
			// div（position:relative）> 行按钮 + 取消固定按钮（28px 见方，绝对定位在右上 top:2px right:0，悬停/聚焦才显示），
			// 宽侧栏的行按钮右边留了 38px 给它。提示放在取消固定按钮的位置上（相对整行绝对定位，垂直居中，⌘K 和图钉同一列），
			// 悬停、键盘聚焦这一行时让给图钉；没有悬停的设备上图钉一直在，有图钉时就不显示提示。按钮宽的时候才有文字（>span+span）。
			"button:has([data-qiao-search-icon]):has(>span+span)::after{content:var(--qsr-shortcut);position:absolute;right:2px;top:50%;transform:translateY(-50%);pointer-events:none;font:var(--qu-fs-xs)/1 var(--qu-font);padding:3px 5px;border-radius:var(--qu-r-sm);background:var(--qu-fill);color:var(--qu-muted);transition:opacity .12s}" +
			"@media (hover:hover){div:hover>button:has([data-qiao-search-icon]):has(>span+span):has(+button)::after,div:has(:focus-visible)>button:has([data-qiao-search-icon]):has(>span+span):has(+button)::after{opacity:0}}" +
			"@media not (hover:hover){button:has([data-qiao-search-icon]):has(>span+span):has(+button)::after{display:none}}" +
			`:root{--qsr-shortcut:"${IS_MAC ? "⌘K" : "Ctrl K"}"}` +
			// 新会话右边的搜索按钮：和 dsh 的新会话按钮同高、同底色同边框
			".qsr-newrow{display:flex;flex:auto;min-width:0;align-items:center;gap:6px}" +
			".qsr-newrow-search{flex:none;display:grid;place-items:center;box-sizing:border-box;width:38px;height:38px;margin:0;padding:0;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:var(--dsw-specific-sidebar-glass-fill,var(--dsw-alias-button-elevated-fill));color:var(--dsw-alias-label-secondary);cursor:pointer;-webkit-app-region:no-drag;transition:background-color var(--ds-transition-duration) var(--ds-ease-in-out)}" +
			".qsr-newrow-search:hover{background:var(--dsw-specific-sidebar-glass-hover,var(--dsw-alias-button-floating-hover));color:var(--dsw-alias-label-primary)}";
		function installCss() {
			// 已经有了就换内容（开发版热重载后样式跟着新代码）
			const existing = document.querySelector("style[data-plugin-css='dsh-qiao-search/main']");
			if (existing !== null) {
				if (existing.textContent !== CSS) existing.textContent = CSS;
				return;
			}
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-search";
			tag.dataset.pluginCss = "dsh-qiao-search/main";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		//#endregion
		/**
		 * ⌘K / Ctrl+K 要不要由面板接：屏幕上有别的模态框（MODAL_SELECTOR：aria-modal="true"、role=alertdialog、
		 * dsh Modal 的 data-shortcut-modal；面板自己的除外，看不见的不算）、焦点在终端（xterm）里时不接，
		 * 让给它们。面板开着时照常接（再按一次关掉）。
		 */
		/**
		 * 模态框：aria-modal="true"（dsh 的 Modal、Qiao 自己的对话框都写了）、role=alertdialog、dsh Modal 的 data-shortcut-modal。
		 * 只写 role=dialog 的是不挡操作的浮层（名片、任务、浏览器面板、标注、存到知识库），不算。
		 */
		const MODAL_SELECTOR = "[aria-modal='true'], [role='alertdialog'], [data-shortcut-modal]";
		/** 在屏幕上：有盒子（自己或祖先 display:none 时没有），且不是 visibility:hidden（会继承，看自己就够）。 */
		function shown(el, doc) {
			if (typeof el.getClientRects !== "function" || el.getClientRects().length === 0) return false;
			const style = doc.defaultView?.getComputedStyle?.(el);
			return !style || style.visibility !== "hidden" && style.display !== "none";
		}
		function shortcutAllowed(event, doc = document) {
			if (event.code !== "KeyK" || event.altKey || event.shiftKey) return false;
			if (!(IS_MAC ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return false;
			const active = doc.activeElement;
			if (active?.closest?.(".xterm, [data-terminal]")) return false;
			for (const modal of doc.querySelectorAll(MODAL_SELECTOR)) {
				if (modal.closest?.(".qsr-scrim") || !shown(modal, doc)) continue;
				return false;
			}
			return true;
		}
		/** 手机 App（宿主在加载前设 __QIAO_PHONE__）：手机上没有这台电脑的会话和文件，不放入口、不接快捷键。 */
		const PHONE = typeof globalThis !== "undefined" && globalThis.__QIAO_PHONE__ === true;
		const PANEL_ID = "qiao-search";
		const OPEN_EVENT = "qiao:search-open";
		const inject = ["locale", "slots", "layout"];
		/**
		 * 全局搜索面板（node 半边见 index.js）。
		 * - 面板挂在 shell.overlay；⌘K / Ctrl+K、侧栏「搜索」一行、window 事件 `qiao:search-open {tab?}` 打开。
		 * - 侧栏一行是 sidebar.panellist 的一项：dsh 的面板行只会 selectPanel(id)，这里包住 layout.selectPanel，
		 *   遇到本插件的 id 就打开面板、不换主区。Bot 模式藏起了这一列，那边的入口在 dsh-qiao-bot 自己的侧栏。
		 */
		function apply(ctx) {
			if (PHONE) return;
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-search: dictionaries");
			installCss();
			const t = ctx.locale.bind(NS);
			const store = createStore();
			let startSession = null;
			ctx.inject(["uiWorkspace"], (scope) => {
				startSession = (prompt) => void (globalThis[Symbol.for("qiao.chat.prefill")] ?? ((workspaceId, prompt) => scope.uiWorkspace.startSession(workspaceId, { prompt })))(void 0, prompt);
				scope.effect(() => () => {
					startSession = null;
				}, "qiao-search: start session");
			});
			const actions = createActions({
				selectPanel: (id) => {
					try {
						ctx.layout.selectPanel(id);
					} catch {}
				},
				startSession: (prompt) => startSession?.(prompt)
			});
			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "qiao-search",
				locale: NS
			}, createPalette({ store, t, actions })));
			// 搜索不再占侧栏一行：放在「新会话」右边一个方按钮（用户 12-21：侧栏太多）。收起的窄侧栏只留新会话，搜索用 ⌘K。
			// sidebar.session.action 是 dsh 包住新会话按钮的一层（hoc），children 就是它的按钮。
			ctx.slots.inject("sidebar.session.action", () => ctx.slots.register({
				name: "sidebar.session.action",
				id: PANEL_ID,
				locale: NS
			}, ({ wide, children }) => wide === false ? children : h("div", { className: "qsr-newrow" }, children, h(ui.Tooltip, { content: `${t("entry")} ${IS_MAC ? "⌘K" : "Ctrl K"}` }, h("button", {
				type: "button", className: "qsr-newrow-search", "aria-label": t("entry"), "aria-keyshortcuts": IS_MAC ? "Meta+K" : "Control+K", onClick: () => store.open()
			}, h(NavSearchIcon, { size: 16 }))))));
			ctx.effect(() => {
				const proto = Object.getPrototypeOf(ctx.layout);
				const target = typeof proto?.selectPanel === "function" ? proto : ctx.layout;
				const original = target.selectPanel;
				if (typeof original !== "function") return () => {};
				const wrapped = function(id, ...rest) {
					if (id === PANEL_ID) {
						store.open();
						return;
					}
					return original.call(this, id, ...rest);
				};
				target.selectPanel = wrapped;
				return () => {
					if (target.selectPanel === wrapped) target.selectPanel = original;
				};
			}, "qiao-search: sidebar row opens the palette");
			ctx.effect(() => {
				// ⌘K / Ctrl+K：dsh 的快捷键服务在 web 配置下不收「主键 + 一个字母」（unsupported-browser），所以直接听键盘。
				const onKey = (event) => {
					if (!shortcutAllowed(event)) return;
					event.preventDefault();
					event.stopImmediatePropagation();
					if (store.getSnapshot().open) store.close();
					else store.open();
				};
				const onOpen = (event) => store.open(typeof event.detail?.tab === "string" && TABS.includes(event.detail.tab) ? event.detail.tab : void 0);
				window.addEventListener("keydown", onKey, true);
				window.addEventListener(OPEN_EVENT, onOpen);
				return () => {
					window.removeEventListener("keydown", onKey, true);
					window.removeEventListener(OPEN_EVENT, onOpen);
				};
			}, "qiao-search: shortcut");
		}
		exports.apply = apply;
		exports.inject = inject;
		/** 只给 scripts/search/search.test.mjs 用。 */
		exports.__test = { Row, faceUrl, DICTS, createStore, groupsOf, layoutOf, createActions, parsing, whenText, colorSlot, sourceText, shortcutAllowed, IS_MAC };
		return module.exports;
	}
});
