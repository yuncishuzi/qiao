window.__ModuleLoader__.load({
	id: "dsh-qiao-skills",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		const ui = require("dsh-qiao-ui");
		const h = react.createElement;
		const { useCallback, useEffect, useState, useSyncExternalStore } = react;
		//#region 文案
		const NS = "qiaoSkills";
		const DICTS = {
			zh: {
				title: "技能",
				createLong: "新建技能",
				prompt: "/skill-creator ",
				editPrompt: "/skill-creator 修改技能 {name}：",
				fixPrompt: "/skill-creator 技能 {name} 没有生效，原因：{reason}。请修复。",
				loading: "正在读取…",
				readError: "读不到技能：{message}",
				retry: "重新读取",
				intro: "停用的技能不再提供给助手，也不出现在 / 菜单里；文件留着，随时可以再启用。改动从下一条消息起生效。",
				"mine.title": "我的技能",
				"mine.emptyTitle": "还没有自己的技能",
				"mine.emptySub": "点「新建技能」，在对话里说说你常做的事，助手会帮你写成技能",
				"shared.title": "本机共享",
				"shared.meta": "本机其他 AI 工具也在用；这里关掉只是 Qiao 不用，别的工具照常",
				"shared.off": "Qiao 里不用",
				enabled: "已启用",
				disabled: "已停用",
				toggle: "启用",
				manualOnly: "只在输入 /{name} 时使用",
				hidden: "不在 / 菜单里",
				noDescription: "（没有描述）",
				"problem.missing-frontmatter": "SKILL.md 开头缺少 --- 包起来的 name 和 description",
				"problem.missing-fields": "说明里缺 name 或 description",
				"problem.invalid-name": "名字只能用小写英文字母、数字和连字符",
				"problem.camel-case": "字段要用连字符写法，如 user-invocable、disable-model-invocation",
				"problem.unreadable": "读不了 SKILL.md",
				"problem.shadowed": "和另一个同名的技能冲突，用的是那一个",
				"problem.shadowed.builtin": "和 Qiao 内置技能 {name} 同名，被它盖住了",
				"problem.not-loaded": "Qiao 没读到它，重启 Qiao 后再看；还不行就检查 SKILL.md 开头的写法",
				notActive: "没生效：{reason}",
				location: "位置：{path}",
				edit: "在对话里修改",
				fix: "让助手修复",
				close: "关闭",
				"error.conflict": "「{name}」没能启用：技能目录里已经有同名的一项。先改名或删掉其中一个。",
				"error.not_found": "「{name}」已经不在了，列表已刷新。",
				"error.other": "「{name}」没能切换：{message}",
				"team.title": "团队技能",
				"team.meta": "团队 · v{version}",
				"team.metaBy": "团队 · v{version} · {who} 发布",
				"team.emptyTitle": "团队还没有共享的技能",
				"team.empty": "管理员把自己的技能分享到团队后，全队成员的 Qiao 会自动装上",
				"team.emptyAdmin": "点开「我的技能」里的一个，选「分享到团队」，全队成员的 Qiao 会自动装上",
				"team.offline": "团队技能暂时同步不了：{message}",
				"team.note": "团队技能由工作区管理员发布，全队成员自动同步，不用各自安装。停用只影响你自己。",
				"team.shadowed.mine": "你自己有同名的技能，用的是你的",
				"team.usesMine": "本机用你自己的同名技能",
				"mine.inTeam": "已在团队技能里",
				share: "分享到团队",
				shareAgain: "更新团队版本",
				unshare: "从团队移除",
				"confirm.unshare": "所有成员的 Qiao 都会删掉它（各人自己的同名技能不受影响）。",
				"confirm.unshareTitle": "从团队移除「{name}」？",
				"confirm.unshareOk": "移除",
				"delete": "删除",
				"confirm.deleteTitle": "删除「{name}」？",
				"confirm.delete": "文件挪进回收站（{path}）。",
				"confirm.deleteSynced": "你在这个工作区的其他电脑和云电脑上也会删掉，文件挪进回收站（{path}）。",
				"error.delete": "「{name}」没能删除：{message}",
				"done.share": "「{name}」已分享到团队，成员的 Qiao 会在 10 分钟内装上。",
				"done.unshare": "「{name}」已从团队移除。",
				"error.insufficient_scope": "只有工作区管理员能分享或移除团队技能。",
				"error.team_skill_contains_secret": "「{name}」里的 {path} 像是有密钥，删掉后再分享。",
				"error.too_large": "「{name}」太大了：最多 200 个文件、5 MB。",
				"error.team_skill_too_large": "「{name}」太大了：最多 200 个文件、5 MB。",
				"error.single_file": "单文件技能不能分享：先把它放进同名文件夹（{name}/SKILL.md）。",
				"error.team_skill_invalid": "「{name}」不能分享：SKILL.md 开头要有 name 和 description，name 与文件夹名一致。",
				"error.team_skill_limit_reached": "团队技能已经到上限（100 个），先移除一些不用的。",
				"error.not_configured": "没连上知识库，团队技能暂时用不了。",
				"error.team": "「{name}」没能完成：{message}",
				"sync.on": "技能会同步到你在这个工作区的其他电脑和云电脑。{when}",
				"sync.when": "上次同步：{ago}。",
				"sync.off": "个人技能同步已关闭，技能只在这台电脑上。",
				"sync.error": "个人技能暂时同步不了：{message}",
				"sync.locked": "技能同步需要订阅。新技能只在这台电脑上，平台上已有的照常下载。",
				"sync.btnLocked": "需要订阅",
				"sync.subscribe": "开通订阅",
				"sync.now": "立即同步",
				"sync.btnOn": "已同步",
				"sync.btnBusy": "正在同步…",
				"sync.btnOff": "同步已关闭",
				"sync.btnError": "同步出错",
				"sync.descOn": "同步到这个工作区的其他电脑和云电脑。",
				"sync.descOff": "技能只在这台电脑上。",
				"sync.turnOff": "关闭同步",
				"sync.turnOn": "打开同步",
				"sync.confirmOff": "关闭后，这台电脑上的技能不再同步，别的设备上的也不会删掉。",
				"sync.confirmTitle": "关闭技能同步？",
				"cancel": "取消",
				"ago.now": "刚刚",
				"ago.min": "{n} 分钟前",
				"ago.hour": "{n} 小时前",
				"row.off": "只在这台电脑",
				"row.failed": "没同步：{reason}",
				"row.link": "链接到别处的技能，不同步",
				"row.too_large": "太大了（超过 200 个文件或 5 MB），不同步",
				"row.unreadable": "读不了，不同步",
				"row.synced": "已同步",
				"row.pending": "等待同步",
				"fail.personal_skill_contains_secret": "{path} 像是有密钥，删掉后会自动同步",
				"fail.personal_skill_too_large": "太大了（最多 200 个文件、5 MB）",
				"fail.personal_skill_invalid": "SKILL.md 开头的 name 要和技能名一致，还要有 description",
				"fail.personal_skill_limit_reached": "同步的技能已经到上限（200 个、共 50 MB）",
				"fail.other": "平台拒绝了（{code}）",
				"skill.syncOff": "不同步这个",
				"skill.syncOn": "恢复同步",
				"skill.syncNote": "「不同步」只影响这台电脑：别的设备上的这个技能不动。",
				"macOnly": "你的其他设备上还有只能在 Mac 上用的技能，没装到这里：",
				"macOnly.install": "装上 {name}",
				"event.conflict.here": "「{name}」在两台设备上都改过，留下了这台的；另一份放在 {backup}",
				"event.conflict.other": "「{name}」在两台设备上都改过，换成了另一台较新的；这台原来的放在 {backup}",
				"event.removed": "「{name}」在别的设备上删掉了，这台的已移到 {backup}",
				"event.restored": "这台电脑上一下少了好几个技能，已从云端装回「{name}」；真要删，请一个个删"
			},
			en: {
				title: "Skills",
				createLong: "New skill",
				prompt: "/skill-creator ",
				editPrompt: "/skill-creator Change the skill {name}: ",
				fixPrompt: "/skill-creator The skill {name} is not working, because: {reason}. Please fix it.",
				loading: "Reading…",
				readError: "Cannot read the skills: {message}",
				retry: "Read again",
				intro: "A skill that is turned off is not offered to the Bots and leaves the / menu; its files stay, so you can turn it back on any time. Changes apply from the next message.",
				"mine.title": "My skills",
				"mine.emptyTitle": "No skills of your own yet",
				"mine.emptySub": "Click New skill and describe something you do often; the assistant writes it up as a skill",
				"shared.title": "Shared on this computer",
				"shared.meta": "Other AI tools here use these too; turning one off here only stops Qiao using it",
				"shared.off": "Not used in Qiao",
				enabled: "On",
				disabled: "Off",
				toggle: "On",
				manualOnly: "Only when you type /{name}",
				hidden: "Not in the / menu",
				noDescription: "(no description)",
				"problem.missing-frontmatter": "SKILL.md does not start with a --- block holding name and description",
				"problem.missing-fields": "name or description is missing",
				"problem.invalid-name": "The name may only use lowercase letters, digits and hyphens",
				"problem.camel-case": "Use hyphenated keys such as user-invocable and disable-model-invocation",
				"problem.unreadable": "SKILL.md cannot be read",
				"problem.shadowed": "Another skill has the same name and is used instead",
				"problem.shadowed.builtin": "Qiao's built-in skill {name} has the same name and is used instead",
				"problem.not-loaded": "Qiao has not loaded it. Restart Qiao; if it persists, check the block at the top of SKILL.md",
				notActive: "Not working: {reason}",
				location: "Location: {path}",
				edit: "Change in a chat",
				fix: "Have the Bot fix it",
				close: "Close",
				"error.conflict": "Could not turn on \"{name}\": the skills folder already has an item with that name. Rename or remove one of them first.",
				"error.not_found": "\"{name}\" is gone; the list has been refreshed.",
				"error.other": "Could not switch \"{name}\": {message}",
				"team.title": "Team skills",
				"team.meta": "Team · v{version}",
				"team.metaBy": "Team · v{version} · by {who}",
				"team.emptyTitle": "No team skills yet",
				"team.empty": "When an admin shares one of their skills, everyone's Qiao installs it",
				"team.emptyAdmin": "Open one of My skills and choose Share with team; everyone's Qiao installs it",
				"team.offline": "Team skills cannot sync right now: {message}",
				"team.note": "Workspace admins publish team skills and everyone's Qiao syncs them, no installing. Turning one off only affects you.",
				"team.shadowed.mine": "You have a skill with the same name; yours is used",
				"team.usesMine": "Your own skill of this name is used here",
				"mine.inTeam": "Also a team skill",
				share: "Share with team",
				shareAgain: "Update team version",
				unshare: "Remove from team",
				"confirm.unshare": "Every member's Qiao deletes it (their own skills of that name stay).",
				"confirm.unshareTitle": "Remove \"{name}\" from the team?",
				"confirm.unshareOk": "Remove",
				"delete": "Delete",
				"confirm.deleteTitle": "Delete \"{name}\"?",
				"confirm.delete": "The files move to the trash ({path}).",
				"confirm.deleteSynced": "It is also deleted on your other computers and cloud computer in this workspace; the files move to the trash ({path}).",
				"error.delete": "Could not delete \"{name}\": {message}",
				"done.share": "\"{name}\" is shared with the team; members' Qiao installs it within 10 minutes.",
				"done.unshare": "\"{name}\" was removed from the team.",
				"error.insufficient_scope": "Only workspace admins can share or remove team skills.",
				"error.team_skill_contains_secret": "{path} in \"{name}\" looks like it holds a secret. Remove it, then share.",
				"error.too_large": "\"{name}\" is too large: at most 200 files and 5 MB.",
				"error.team_skill_too_large": "\"{name}\" is too large: at most 200 files and 5 MB.",
				"error.single_file": "A single-file skill cannot be shared: move it into a folder of its name ({name}/SKILL.md).",
				"error.team_skill_invalid": "\"{name}\" cannot be shared: SKILL.md needs name and description at the top, and the name must match the folder.",
				"error.team_skill_limit_reached": "The team has the maximum of 100 skills; remove some first.",
				"error.not_configured": "Not connected to the knowledge base, so team skills are unavailable.",
				"error.team": "Could not finish \"{name}\": {message}",
				"sync.on": "Skills sync to your other computers and cloud computer in this workspace. {when}",
				"sync.when": "Last synced {ago}.",
				"sync.off": "Skill sync is off; skills stay on this computer only.",
				"sync.error": "My skills cannot sync right now: {message}",
				"sync.locked": "Skill sync needs a subscription. New skills stay on this computer; ones already on the platform still download.",
				"sync.btnLocked": "Needs subscription",
				"sync.subscribe": "Subscribe",
				"sync.now": "Sync now",
				"sync.btnOn": "Synced",
				"sync.btnBusy": "Syncing…",
				"sync.btnOff": "Sync off",
				"sync.btnError": "Sync error",
				"sync.descOn": "Syncs to your other computers and cloud computer in this workspace.",
				"sync.descOff": "Skills stay on this computer only.",
				"sync.turnOff": "Turn off sync",
				"sync.turnOn": "Turn on sync",
				"sync.confirmOff": "Skills on this computer will stop syncing; copies on other devices stay.",
				"sync.confirmTitle": "Turn off skill sync?",
				"cancel": "Cancel",
				"ago.now": "just now",
				"ago.min": "{n} min ago",
				"ago.hour": "{n} h ago",
				"row.off": "This computer only",
				"row.failed": "Not synced: {reason}",
				"row.link": "Linked from elsewhere, not synced",
				"row.too_large": "Too large to sync (over 200 files or 5 MB)",
				"row.unreadable": "Cannot be read, not synced",
				"row.synced": "Synced",
				"row.pending": "Waiting to sync",
				"fail.personal_skill_contains_secret": "{path} looks like it holds a secret; remove it and it syncs by itself",
				"fail.personal_skill_too_large": "too large (at most 200 files and 5 MB)",
				"fail.personal_skill_invalid": "the name in SKILL.md must match the skill, and it needs a description",
				"fail.personal_skill_limit_reached": "you have the maximum of synced skills (200, 50 MB in all)",
				"fail.other": "refused by the server ({code})",
				"skill.syncOff": "Don't sync this one",
				"skill.syncOn": "Sync again",
				"skill.syncNote": "Not syncing only affects this computer; the copies on other devices stay.",
				"macOnly": "Your other devices have Mac-only skills that were not installed here:",
				"macOnly.install": "Install {name}",
				"event.conflict.here": "\"{name}\" changed on two devices; this computer's version was kept, the other is in {backup}",
				"event.conflict.other": "\"{name}\" changed on two devices; the newer one from the other device is used, this computer's is in {backup}",
				"event.removed": "\"{name}\" was deleted on another device; the copy here moved to {backup}",
				"event.restored": "Several skills vanished from this computer at once, so \"{name}\" was restored from the cloud; delete them one at a time if you meant it"
			}
		};
		//#endregion
		//#region 样式
		/** 扩展页（dsh-qiao-extensions）的 qex-* 版式是全局的；控件都是 qiao-ui，这里只补技能一块自己的版式。 */
		const CSS = ".qsk-tools{display:flex;align-items:center;gap:var(--qu-s-2);margin-left:auto}" +
			".qsk-span{grid-column:1/-1}" +
			".qsk-path{word-break:break-all}" +
			".qsk-sync{display:flex;flex-wrap:wrap;align-items:center;gap:var(--qu-s-1) var(--qu-s-2)}" +
			".qsk-sync>span{margin-right:auto}" +
			".qsk-syncwhen{color:var(--qu-subtle)}" +
			".qsk-syncdesc{padding:var(--qu-s-1) var(--qu-s-2) 0;font-size:var(--qu-fs-xs);line-height:18px;color:var(--qu-muted)}";
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-skills/page']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-skills";
			tag.dataset.pluginCss = "dsh-qiao-skills/page";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		//#endregion
		//#region 数据
		const API = "/qiao-skills/v1/";
		async function api(method, path) {
			const response = await fetch(API + path, {
				method,
				headers: method === "GET" ? { accept: "application/json" } : { accept: "application/json", "x-qiao-skills": "1" },
				credentials: "same-origin"
			});
			let body = null;
			try {
				body = JSON.parse(await response.text());
			} catch {
				body = null;
			}
			if (!response.ok) {
				const error = new Error(body?.error?.message ?? `HTTP ${response.status}`);
				error.code = body?.error?.code ?? "";
				error.details = body?.error?.details ?? null;
				throw error;
			}
			return body;
		}
		/** 卡片与子页共用一份列表（`{ list, error }`）：子页里切换完，回到总览时卡片上的数也是新的。 */
		/** qiao-bot 的接口（本机共享技能在 Qiao 里用不用：qiao-off / qiao-off-set，用户 12-12）。 */
		async function botCall(endpoint, payload = null) {
			const response = await fetch("/api/bot", {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ endpoint, payload })
			});
			let body = null;
			try {
				body = await response.json();
			} catch {
				body = null;
			}
			if (!response.ok || body?.ok !== true) throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
			return body.value;
		}
		/** `offSkills`：本机共享里在 Qiao 关掉的技能名。 */
		let store = { list: null, error: "", offSkills: [] };
		const listeners = new Set();
		function setStore(next) {
			store = { ...store, ...next };
			for (const listener of listeners) listener();
		}
		function useStore() {
			return useSyncExternalStore((listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			}, () => store);
		}
		let loading = null;
		function reload() {
			// 关掉的名单读不到不影响列表（当作都开着）。
			loading ??= Promise.all([api("GET", "list"), botCall("qiao-off").catch(() => null)]).then(([list, off]) => setStore({ list, error: "", offSkills: Array.isArray(off?.skills) ? off.skills : [] }), (error) => setStore({ error: String(error?.message ?? error) })).finally(() => {
				loading = null;
			});
			return loading;
		}
		/** 团队技能的一行：本机用的是自己的同名技能。 */
		function usesMine(row) {
			return row?.kind !== "mine" && row?.problem === "shadowed" && row?.shadowedBy === "mine";
		}
		/** 一行为什么没生效（行上、详情和「让助手修复」的提示词都用它）。 */
		function problemText(t, row) {
			if (!row?.problem) return "";
			if (row.problem === "shadowed" && row.shadowedBy === "builtin") return t("problem.shadowed.builtin", { name: row.name });
			// 团队技能被自己的同名技能盖住是预期的（个人的优先，分享出去的人本机也还留着自己那份），不算问题。
			if (usesMine(row)) return "";
			const key = `problem.${row.problem}`;
			const text = t(key);
			return text === key ? t("problem.shadowed") : text;
		}
		/** 一行的状态：没生效 > 已停用 > 描述。 */
		function rowStatus(t, row) {
			const problem = problemText(t, row);
			if (problem) return { tone: "attention", text: t("notActive", { reason: problem }), meta: false };
			if (!row.enabled) return { tone: "idle", text: t("disabled"), meta: false };
			return { tone: "idle", text: row.description || t("noDescription"), meta: true };
		}
		/** 「N 分钟前」。 */
		/**
		* 「新建技能」左边的同步状态按钮（设计稿 knowledge-base design/qiao-panel-header/skills-sync.html 方案 A）：
		* 按钮上写状态（已同步 · 刚刚 / 正在同步… / 同步已关闭 / 同步出错），前面一个颜色点；点开是菜单：
		* 第一行状态和一句说明（出错时是原因），下面「立即同步」「关闭同步」，关着时只有「打开同步」。替掉原来列表上面那一整条灰底提示。
		*/
		const SYNC_TONES = { busy: "busy", error: "danger", on: "ok", off: "idle", locked: "warn" };
		function SyncButton({ t, sync, busy, onNow, onOn, onOff }) {
			const syncing = busy.startsWith("sync:");
			// 需要订阅（知识库迁移 155：Free 不能上传）：开着同步时才说，关着时照旧是「同步已关闭」。
			const state = syncing ? "busy" : sync.enabled && sync.locked ? "locked" : sync.error ? "error" : sync.enabled ? "on" : "off";
			const label = t(state === "busy" ? "sync.btnBusy" : state === "locked" ? "sync.btnLocked" : state === "error" ? "sync.btnError" : state === "on" ? "sync.btnOn" : "sync.btnOff");
			const when = state === "on" && sync.lastSyncAt ? ago(t, sync.lastSyncAt) : "";
			const desc = state === "locked" ? t("sync.locked") : state === "error" ? t("sync.error", { message: sync.error }) : sync.enabled ? t("sync.descOn") : t("sync.descOff");
			const items = [];
			const subscribe = globalThis[Symbol.for("qiao.quota")]?.openSubscribe;
			if (state === "locked" && typeof subscribe === "function") items.push({ key: "subscribe", label: t("sync.subscribe"), onSelect: () => void subscribe() });
			if (sync.enabled) items.push({ key: "now", label: t("sync.now"), disabled: busy !== "", onSelect: onNow }, { key: "off", label: t("sync.turnOff"), disabled: busy !== "", onSelect: onOff });
			else items.push({ key: "on", label: t("sync.turnOn"), disabled: busy !== "", onSelect: onOn });
			return h(ui.Dropdown, {
				placement: "end",
				// 窄一点：说明折成两行也比一条宽菜单顺眼。
				width: 200,
				// 说明是一句话（出错时是原因），放菜单的 header 区，不当组标题（组标题是小号字距加宽的短标签）。
				header: h("div", { className: "qsk-syncdesc" }, desc),
				items,
				trigger: h(ui.Button, { size: "sm", iconRight: h(ui.Icons.ChevronDown) }, h(ui.Status, { tone: SYNC_TONES[state] }, label, when ? h("span", { className: "qsk-syncwhen" }, `· ${when}`) : null))
			});
		}
		function ago(t, iso) {
			const ms = Date.now() - Date.parse(iso ?? "");
			if (!Number.isFinite(ms) || ms < 60000) return t("ago.now");
			if (ms < 3600000) return t("ago.min", { n: Math.floor(ms / 60000) });
			if (ms < 86400000) return t("ago.hour", { n: Math.floor(ms / 3600000) });
			return new Date(iso).toLocaleDateString();
		}
		/** 我的技能一行的同步状态（没有同步功能时是空的）。`quiet` 时已同步、等待同步不写。 */
		function syncText(t, row, quiet) {
			const sync = row?.sync;
			if (!sync) return "";
			if (sync.status === "failed") {
				const key = `fail.${sync.code}`;
				const reason = t(key, { path: sync.path || "" });
				return t("row.failed", { reason: reason === key ? t("fail.other", { code: sync.code }) : reason });
			}
			if (quiet && (sync.status === "synced" || sync.status === "pending")) return "";
			const key = `row.${sync.status}`;
			const text = t(key);
			return text === key ? "" : text;
		}
		/** 最近一周的冲突、删除、装回来，最多三条。 */
		function recentEvents(t, sync) {
			const week = Date.now() - 7 * 86400000;
			return (Array.isArray(sync?.events) ? sync.events : []).filter((one) => Date.parse(one.at) > week).slice(0, 3).map((one) => {
				const key = one.kind === "conflict" ? `event.conflict.${one.kept === "here" ? "here" : "other"}` : `event.${one.kind}`;
				const text = t(key, { name: one.name, backup: one.backup ?? "" });
				return text === key ? "" : text;
			}).filter(Boolean);
		}
		//#endregion
		//#region 界面
		/** 技能的图标（20 格线性）：两颗星。 */
		/** 空状态（qiao-ui Empty 虚线框）：图标、一句标题、一行说明。`qex-empty` 是扩展页的记号：搜索时藏起来。 */
		function Empty({ title, sub }) {
			return h(ui.Empty, { className: "qex-empty", bordered: "dashed", maxWidth: 420, icon: h(SparkIcon), title }, sub || null);
		}
		/** 一段说明（qiao-ui Notice；中性的不带图标）。`qex-note` 是扩展页的记号：搜索时藏起来。 */
		function Note({ tone = "neutral", className = "", action, children }) {
			return h(ui.Notice, { tone, className: `qex-note ${className}`.trim(), action, ...tone === "neutral" ? { icon: null } : {} }, children);
		}
		function SparkIcon() {
			return h("svg", { width: 20, height: 20, viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M10 2.5l1.6 4.4 4.4 1.6-4.4 1.6L10 14.5l-1.6-4.4L4 8.5l4.4-1.6L10 2.5ZM15.5 13l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z" }));
		}
		/** 启用开关（qiao-ui Switch）。 */
		function Toggle({ t, row, busy, onToggle }) {
			return h(ui.Switch, {
				size: "sm",
				checked: row.enabled,
				disabled: busy,
				"aria-label": `${t("toggle")} ${row.name}`,
				onChange: (value) => onToggle(value === true)
			});
		}
		/** 技能详情弹窗：完整描述、没生效的原因、位置；我的技能可以「在对话里修改」或「让助手修复」。 */
		/** 团队技能卡片上的一行：版本与发布人。 */
		function teamMeta(t, row) {
			return row.updatedBy ? t("team.metaBy", { version: row.version, who: row.updatedBy }) : t("team.meta", { version: row.version });
		}
		function SkillDialog({ t, Dialog, Status, row, onClose, start, team, sync, busy, onShare, onUnshare, onSyncSkill, onDelete }) {
			const problem = problemText(t, row);
			const editable = row.kind === "mine";
			const isTeam = row.kind === "team";
			const actions = [];
			// 个人技能同步开着时：这一个在这台电脑上同步不同步。
			const syncable = editable && sync?.configured && sync?.available !== false && sync?.enabled && row.sync && row.sync.status !== "link" && row.sync.status !== "too_large" && row.sync.status !== "unreadable";
			if (syncable) actions.push(h(ui.Button, { key: "sync", disabled: busy, onClick: () => onSyncSkill(row, row.sync.status === "off") }, row.sync.status === "off" ? t("skill.syncOn") : t("skill.syncOff")));
			// 管理员：我的技能（文件夹形式、格式没问题的）可以分享到团队；团队技能可以从团队移除。
			if (editable && team?.canPublish && !row.id.endsWith(".md") && row.problem !== "missing-frontmatter" && row.problem !== "missing-fields" && row.problem !== "invalid-name") {
				const already = (team.skills ?? []).some((one) => one.name === row.name);
				actions.push(h(ui.Button, { key: "share", disabled: busy, onClick: () => onShare(row) }, already ? t("shareAgain") : t("share")));
			}
			if (isTeam && team?.canPublish) actions.push(h(ui.Button, { key: "unshare", variant: "danger-soft", disabled: busy, onClick: () => onUnshare(row) }, t("unshare")));
			if (editable) actions.push(h(ui.Button, { key: "delete", variant: "danger-soft", disabled: busy, onClick: () => onDelete(row) }, t("delete")));
			if (editable) actions.push(h(ui.Button, {
				key: "edit",
				variant: problem ? "primary" : "secondary",
				onClick: () => {
					onClose();
					start(problem ? t("fixPrompt", { name: row.name, reason: problem }) : t("editPrompt", { name: row.name }));
				}
			}, problem ? t("fix") : t("edit")));
			const note = editable ? t("intro") : isTeam ? t("team.note") : t("shared.meta");
			return h(Dialog, {
				t,
				title: row.name,
				onClose,
				actions: actions.length === 0 ? null : h(react.Fragment, null, actions)
			}, h("p", null, row.description || t("noDescription")), isTeam ? h("div", { className: "qex-caption" }, usesMine(row) ? `${teamMeta(t, row)} · ${t("team.usesMine")}` : teamMeta(t, row)) : null, problem ? h(Status, { tone: "attention", text: t("notActive", { reason: problem }) }) : null, row.enabled === false ? h(Status, { tone: "idle", text: t("disabled") }) : null, row.manualOnly ? h("div", { className: "qex-caption" }, t("manualOnly", { name: row.name })) : null, row.hidden ? h("div", { className: "qex-caption" }, t("hidden")) : null, editable && sync?.enabled && syncText(t, row, false) ? h("div", { className: "qex-caption" }, syncText(t, row, false)) : null, h(Note, null, note), syncable ? h(Note, null, t("skill.syncNote")) : null, row.path ? h(Note, { className: "qsk-path" }, t("location", { path: row.path })) : null);
		}
		/**
		 * 「能力」里的「技能」一块，与 MCP 服务器同级：标题右侧「新建技能」，下面每个技能一张卡片（两张一行）。
		 * 我的技能右侧是启用开关；本机共享的只读；Qiao 内置的收在最下面一行，展开只给名字。
		 */
		/** 只给开发版调试菜单用：罩在同步状态上的假字段（「需要订阅」），null 时不罩。 */
		let debugSync = null;
		const debugSyncListeners = new Set();
		const subscribeDebugSync = (fn) => {
			debugSyncListeners.add(fn);
			return () => debugSyncListeners.delete(fn);
		};
		function setDebugSync(patch) {
			debugSync = patch;
			for (const fn of [...debugSyncListeners]) fn();
		}
		/** 调试菜单「扩展」页：技能同步需要订阅（知识库迁移 155，Free 不能上传）。发布版没有 __qiaoDebug，什么都不做。 */
		function registerDebug(api = globalThis.__qiaoDebug) {
			if (!api || typeof api.register !== "function") return () => {};
			const KEY = "skills.sync.locked";
			return api.register("panel.plugins", () => {
				const on = api.has(KEY);
				return [{ label: `${on ? "✓ " : ""}技能同步需要订阅`, run: () => {
					if (on) return void api.restore(KEY);
					setDebugSync({ configured: true, available: true, enabled: true, locked: true, error: "" });
					api.remember(KEY, () => setDebugSync(null));
				} }];
			}, { label: "技能同步" });
		}
		function SkillsSection({ t, Card, Dialog, Status, start }) {
			const { list, error, offSkills: offList } = useStore();
			const debugPatch = useSyncExternalStore(subscribeDebugSync, () => debugSync);
			const [busy, setBusy] = useState("");
			const [notice, setNotice] = useState("");
			const [open, setOpen] = useState(null);
			// 确认框 { title, text, label, run }。不用 window.confirm：主窗口（Wails WKWebView）没实现确认面板，它直接返回 false。
			const [ask, setAsk] = useState(null);
			// 确认框收起时还要播完退场动画：这期间仍画上一次的文字。
			const lastAsk = react.useRef(null);
			if (ask !== null) lastAsk.current = ask;
			const shownAsk = ask ?? lastAsk.current;
			useEffect(() => {
				// 先给本机已有的，再同步一次团队技能（要连平台，慢一点）。
				reload().then(async () => {
					if (store.list?.team?.configured) await api("POST", "team/sync").then((next) => setStore({ list: next, error: "" }), () => {});
					if (store.list?.sync?.configured && store.list.sync.enabled) await api("POST", "sync/now").then((next) => setStore({ list: next, error: "" }), () => {});
				});
			}, []);
			/** 团队相关的一次操作：成功后换上新列表；失败按 code 挑文案。 */
			const teamAction = useCallback(async (name, path, done) => {
				setBusy(`team:${name}`);
				setNotice("");
				try {
					setStore({ list: await api("POST", path), error: "" });
					if (done) setNotice(done);
					return true;
				} catch (e) {
					const key = `error.${e?.code}`;
					const text = t(key, { name, path: e?.details?.path ?? "", message: String(e?.message ?? e) });
					setNotice(text === key ? t("error.team", { name, message: String(e?.message ?? e) }) : text);
					await reload();
					return false;
				} finally {
					setBusy("");
				}
			}, [t]);
			const share = useCallback(async (row) => {
				if (await teamAction(row.name, `team/publish/${encodeURIComponent(row.id)}`, t("done.share", { name: row.name }))) setOpen(null);
			}, [t, teamAction]);
			const unshare = useCallback(async (row) => {
				setOpen(null);
				setAsk({
					title: t("confirm.unshareTitle", { name: row.name }),
					text: t("confirm.unshare"),
					label: t("confirm.unshareOk"),
					run: async () => {
						await teamAction(row.name, `team/remove/${encodeURIComponent(row.name)}`, t("done.unshare", { name: row.name }));
					}
				});
			}, [t, teamAction]);
			/** 删除一项我的技能（本机挪进回收站；同步开着时别的设备跟着删）。 */
			const remove = useCallback((row) => {
				const sync = store.list?.sync;
				const synced = sync?.configured && sync.available !== false && sync.enabled && row.sync && row.sync.status !== "off";
				const trash = sync?.trash || "skills-sync-trash";
				// 先收起详情弹窗，不让两个弹窗叠着。
				setOpen(null);
				setAsk({
					title: t("confirm.deleteTitle", { name: row.name }),
					text: t(synced ? "confirm.deleteSynced" : "confirm.delete", { path: trash }),
					label: t("delete"),
					run: async () => {
						setBusy(`delete:${row.id}`);
						setNotice("");
						try {
							setStore({ list: await api("POST", `delete/${encodeURIComponent(row.id)}`), error: "" });
						} catch (e) {
							setNotice(t(e?.code === "not_found" ? "error.not_found" : "error.delete", { name: row.name, message: String(e?.message ?? e) }));
							await reload();
						} finally {
							setBusy("");
						}
					}
				});
			}, [t]);
			/** 个人技能同步的一次操作（立即同步、总开关、单个技能、装上 Mac 专用的）。 */
			const syncAction = useCallback(async (key, path) => {
				setBusy(`sync:${key}`);
				setNotice("");
				try {
					setStore({ list: await api("POST", path), error: "" });
				} catch (e) {
					setNotice(t("sync.error", { message: String(e?.message ?? e) }));
					await reload();
				} finally {
					setBusy("");
				}
			}, [t]);
			const syncSkill = useCallback(async (row, on) => {
				await syncAction(row.name, `sync/${on ? "skill-on" : "skill-off"}/${encodeURIComponent(row.name)}`);
				setOpen(null);
			}, [syncAction]);
			const toggle = useCallback(async (row, enabled) => {
				setBusy(row.id);
				setNotice("");
				try {
					setStore({ list: await api("POST", `${enabled ? "enable" : "disable"}/${encodeURIComponent(row.id)}`), error: "" });
				} catch (e) {
					const key = e?.code === "conflict" || e?.code === "not_found" ? `error.${e.code}` : "error.other";
					setNotice(t(key, { name: row.name, message: String(e?.message ?? e) }));
					await reload();
				} finally {
					setBusy("");
				}
			}, [t]);
			// 本机共享的技能：只在 Qiao 里关掉 / 打开，文件不动，别的 AI 工具照常用。
			const toggleShared = useCallback(async (row, enabled) => {
				setBusy(`shared:${row.name}`);
				setNotice("");
				try {
					const off = await botCall("qiao-off-set", { kind: "skill", name: row.name, off: !enabled });
					setStore({ offSkills: Array.isArray(off?.skills) ? off.skills : [] });
				} catch (e) {
					setNotice(t("error.other", { name: row.name, message: String(e?.message ?? e) }));
				} finally {
					setBusy("");
				}
			}, [t]);
			const newButton = h(ui.Button, { variant: "primary", size: "sm", onClick: () => start(t("prompt")) }, t("createLong"));
			const head = h("div", { className: "qex-section-head" }, h("h2", { className: "qex-section-title" }, t("title")), h("div", { className: "qsk-tools" }, newButton));
			if (list === null) {
				return h("section", { className: "qex-section" }, head, error
					? h(Note, { tone: "danger", action: h(ui.Button, { size: "sm", onClick: reload }, t("retry")) }, t("readError", { message: error }))
					: h(Note, null, h("span", { className: "qex-actions" }, h(ui.Spinner, { label: t("loading") }), t("loading"))));
			}
			const mine = Array.isArray(list.mine) ? list.mine : [];
			const shared = Array.isArray(list.shared) ? list.shared : [];
			const offSkills = Array.isArray(offList) ? offList : [];
			const team = list.team ?? { configured: false, canPublish: false, error: "", skills: [] };
			const teamSkills = Array.isArray(team.skills) ? team.skills : [];
			const sync = debugPatch === null ? list.sync ?? { configured: false } : { ...list.sync, ...debugPatch };
			// 同步一行：平台有这个功能才显示。开着：说明 + 上次同步 + 立即同步 / 关闭；关着：说明 + 打开。
			const syncShown = sync.configured && sync.available !== false;
			// 同步状态改成节头里「新建技能」左边的按钮（SyncButton）；原来这一整条灰底提示不要了。
			const syncButton = !syncShown ? null : h(SyncButton, {
				t,
				sync,
				busy,
				onNow: () => syncAction("now", "sync/now"),
				onOn: () => syncAction("on", "sync/on"),
				onOff: () => setAsk({ title: t("sync.confirmTitle"), text: t("sync.confirmOff"), label: t("sync.turnOff"), danger: false, run: () => syncAction("off", "sync/off") })
			});
			const headWithSync = syncButton === null ? head : h("div", { className: "qex-section-head" }, h("h2", { className: "qex-section-title" }, t("title")), h("div", { className: "qsk-tools" }, syncButton, newButton));
			const macOnly = syncShown && sync.enabled && Array.isArray(sync.macOnly) && sync.macOnly.length > 0 ? h(Note, { className: "qsk-span" }, h("div", { className: "qsk-sync" },
				h("span", null, t("macOnly")),
				sync.macOnly.map((name) => h(ui.Button, { key: name, variant: "ghost", size: "sm", disabled: busy !== "", onClick: () => syncAction(name, `sync/include/${encodeURIComponent(name)}`) }, t("macOnly.install", { name })))
			)) : null;
			const events = syncShown && sync.enabled ? recentEvents(t, sync).map((text, i) => h(Note, { key: `event:${i}`, className: "qsk-span qsk-path" }, text)) : [];
			const cards = [
				...mine.map((row) => {
					const s = rowStatus(t, row);
					const inTeam = s.meta && teamSkills.some((one) => one.name === row.name);
					// 同步上的情况（没同步的原因、只在这台）写在前面；已同步、等待同步不占地方。
					const synced = s.meta && sync.enabled ? syncText(t, row, true) : "";
					const prefix = [inTeam ? t("mine.inTeam") : "", synced].filter(Boolean).join(" · ");
					return h(Card, {
						key: `mine:${row.id}`,
						icon: h(SparkIcon),
						title: row.name,
						status: prefix ? `${prefix} · ${s.text}` : s.text,
						tone: s.tone,
						meta: s.meta,
						onOpen: () => setOpen({ ...row, kind: "mine" }),
						control: h(Toggle, { t, row, busy: busy !== "", onToggle: (enabled) => toggle(row, enabled) })
					});
				}),
				...shared.map((row) => {
					const on = !offSkills.includes(row.name);
					return h(Card, {
						key: `shared:${row.name}`,
						icon: h(SparkIcon),
						title: row.name,
						status: `${t("shared.title")} · ${on ? row.description || t("noDescription") : t("shared.off")}`,
						meta: true,
						onOpen: () => setOpen({ ...row, enabled: on, kind: "shared" }),
						control: h(Toggle, { t, row: { ...row, enabled: on }, busy: busy !== "", onToggle: (enabled) => toggleShared(row, enabled) })
					});
				})
			];
			const teamCards = teamSkills.map((row) => {
				const problem = problemText(t, row);
				return h(Card, {
					key: `team:${row.name}`,
					icon: h(SparkIcon),
					title: row.name,
					status: problem ? t("notActive", { reason: problem }) : !row.enabled ? `${teamMeta(t, row)} · ${t("disabled")}` : usesMine(row) ? `${teamMeta(t, row)} · ${t("team.usesMine")}` : `${teamMeta(t, row)} · ${row.description || t("noDescription")}`,
					tone: problem ? "attention" : "idle",
					meta: !problem,
					onOpen: () => setOpen({ ...row, kind: "team" }),
					control: h(Toggle, { t, row, busy: busy !== "", onToggle: (enabled) => teamAction(row.name, `team/${enabled ? "enable" : "disable"}/${encodeURIComponent(row.name)}`) })
				});
			});
			// 团队一块：接上平台才显示；没有团队技能时给一句说明（管理员与成员说法不同），同步失败时说原因。
			// 个人工作区没有团队技能（平台 enabled: false）：整块不显示。
			const teamBlock = team.configured && team.available !== false ? h("section", { className: "qex-section" },
				h("div", { className: "qex-section-head" }, h("h2", { className: "qex-section-title" }, t("team.title"))),
				team.error ? h(Note, { tone: "warn", className: "qex-gap" }, t("team.offline", { message: team.error })) : null,
				teamCards.length === 0 ? h(Empty, { title: t("team.emptyTitle"), sub: team.canPublish ? t("team.emptyAdmin") : t("team.empty") }) : h("div", { className: "qex-grid" }, teamCards)
			) : null;
			// 团队技能单独一节，标题与间距和页面上其他分区（MCP 服务器、技能）一样。
			return h(react.Fragment, null,
				h("section", { className: "qex-section" },
					headWithSync,
					cards.length === 0 && notice === "" && macOnly === null && events.length === 0 ?h(react.Fragment, null, h(Empty, { title: t("mine.emptyTitle"), sub: t("mine.emptySub") })) : h("div", { className: "qex-grid" }, macOnly, events, notice === "" ? null : h(Note, { className: "qsk-span" }, notice), cards)
				),
				teamBlock,
				open === null ? null : h(SkillDialog, { t, Dialog, Status, row: open, onClose: () => setOpen(null), start, team, sync, busy: busy !== "", onShare: share, onUnshare: unshare, onSyncSkill: syncSkill, onDelete: remove }),
				h(ui.ConfirmDialog, {
					open: ask !== null,
					danger: shownAsk?.danger !== false,
					title: shownAsk?.title,
					confirmText: shownAsk?.label,
					onCancel: () => setAsk(null),
					onConfirm: async () => {
						const run = ask.run;
						setAsk(null);
						await run();
					}
				}, shownAsk?.text)
			);
		}
		//#endregion
		/** Required services: the locale runtime and the UI slot registry. */
		const inject = ["locale", "slots"];
		/**
		 * 在扩展页（dsh-qiao-extensions）的「能力」里画「技能」一块（slot `qiao.extensions.section`，与 MCP 服务器同级）：
		 * 列出已安装的技能，「我的技能」可启用 / 停用（node 半边 lib/manage.js 的 `/qiao-skills/v1/*`）。
		 * 「新建 / 在对话里修改 / 让助手修复」= 新开对话并在输入框预填 `/skill-creator …`，
		 * 用 dsh 的 `uiWorkspace.startSession(undefined, { prompt })`（agent 预设的「新建」走的同一个口子）。
		 * @param ctx - client cordis context.
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-skills: dictionaries");
			installCss();
			const t = ctx.locale.bind(NS);
			ctx.effect(() => registerDebug(), "qiao-skills: debug menu");
			ctx.inject(["uiWorkspace"], (scope) => {
				// 经 qiao-chat 的预填（输入框里已经有字时不丢掉预填，见它的 createPrefill）。
				const start = (prompt) => void (globalThis[Symbol.for("qiao.chat.prefill")] ?? ((workspaceId, prompt) => scope.uiWorkspace.startSession(workspaceId, { prompt })))(void 0, prompt);
				function SkillsItem({ view, Card, Dialog, Status }) {
					if (view !== "section") return null;
					return h(SkillsSection, { t, Card, Dialog, Status, start });
				}
				scope.slots.inject("qiao.extensions.section", () => scope.slots.register({
					name: "qiao.extensions.section",
					id: "qiao-skills",
					order: 10,
					label: () => t("title"),
					locale: NS
				}, SkillsItem));
			});
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.problemText = problemText;
		exports.syncText = syncText;
		exports.reload = reload;
		return module.exports;
	}
});
