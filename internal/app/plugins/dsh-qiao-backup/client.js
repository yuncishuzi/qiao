window.__ModuleLoader__.load({
	id: "dsh-qiao-backup",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		const ui = require("dsh-qiao-ui");
		const jsx = react_jsx_runtime.jsx;
		const jsxs = react_jsx_runtime.jsxs;
		const { useEffect, useRef, useState } = react;
		//#region 文案
		// 设置分区的命名空间按宿主惯例以 `settings.` 开头。
		const NS = "settings.qiaoBackup";
		const DICTS = {
			zh: {
				nav: "备份与恢复",
				backupTitle: "备份",
				backupHow: "把对话、Bot 和设置存成一个文件，换电脑时恢复",
				totalSize: "备份大小：{size}",
				withFiles: "一起备份工作文件（{size}）",
				aboutSize: "约 {size}",
				underOneMb: "不到 1 MB",
				backupAction: "备份到文件…",
				backupStarted: "正在生成备份，完成后会出现在下载里。数据多时要等一会儿，期间可以照常使用。",
				restoreTitle: "从备份恢复",
				restoreHow: "用备份替换本机数据，换下的旧数据会归档保留",
				restoreAction: "选择备份文件…",
				confirmTitle: "用这个备份替换当前数据？",
				confirmDesc: "「{file}」里有的部分（Agent 会话、Bot 团队）会替换这台电脑上对应的部分，备份里没有的部分保持不变。被换掉的数据会移到归档文件夹，不会删除。读取完成后需要重启 Qiao 才生效。",
				confirmAction: "继续",
				cancel: "取消",
				reading: "正在读取备份… {percent}",
				readingNoPercent: "正在读取备份…",
				staged: "备份已准备好：{date}备份的「{workspace}」。重启 Qiao 后生效。",
				stagedNoWorkspace: "备份已准备好：{date}的备份。重启 Qiao 后生效。",
				"stagedParts.agent": "将替换这台电脑上的 Agent 会话，Bot 团队保持不变。",
				"stagedParts.bot": "将替换这台电脑上的 Bot 团队，Agent 会话保持不变。",
				"stagedParts.both": "将替换这台电脑上的 Agent 会话和 Bot 团队。",
				secretsAgain: "这台电脑上没有这些密钥，恢复后要在「团队设置 → 密钥」里重新填写：{names}",
				modelKeysAgain: "模型密钥不在备份里，恢复后到「设置 → 自定义模型」重新填写。",
				imAgain: "IM 机器人需要重新绑定。",
				localKept: "这台电脑上已有的密钥、IM 机器人绑定和浏览器登录状态会保留。",
				missingFolders: "这些项目文件夹在这台电脑上找不到，相关的会话会保留，用之前把文件夹放回原处：",
				restartAction: "重启并恢复",
				restartManual: "请退出并重新打开 Qiao 完成恢复。",
				cancelRestore: "取消恢复",
				restoring: "正在重启并恢复…",
				restored: "已从{date}的备份恢复。被换掉的数据移到了：",
				restoredHow: "确认一切正常后，可以自己删掉这个文件夹。",
				restoredFailed: "这些工作文件夹没能放回原处，还在归档里：",
				gotIt: "知道了",
				loading: "正在读取…",
				loadFailed: "读不到备份信息：{message}",
				"error.other_workspace": "这是商业版的备份，社区版不能恢复它。",
				"error.not_a_backup": "这不是 Qiao 的备份文件，或者文件已经损坏。",
				"error.unsupported_version": "这份备份是更新版本的 Qiao 生成的，请先更新 Qiao。",
				"error.busy": "另一个备份或恢复正在进行，请稍后再试。",
				"error.failed": "没能完成：{message}",
				listSeparator: "、"
			},
			en: {
				nav: "Backup & restore",
				backupTitle: "Back up",
				backupHow: "Save conversations, Bots and settings to one file to restore on another computer",
				totalSize: "Backup size: {size}",
				withFiles: "Include work files ({size})",
				aboutSize: "about {size}",
				underOneMb: "under 1 MB",
				backupAction: "Back up to a file…",
				backupStarted: "Creating the backup. It will show up in your downloads when done. With a lot of data this takes a while; you can keep working.",
				restoreTitle: "Restore from a backup",
				restoreHow: "Replace this computer's data with a backup; the old data is archived, not deleted",
				restoreAction: "Choose a backup file…",
				confirmTitle: "Replace the current data with this backup?",
				confirmDesc: "What “{file}” holds (Agent sessions, the Bot team) replaces the same on this computer; anything it doesn't hold stays as it is. Replaced data moves to an archive folder and is not deleted. Qiao needs a restart after the file is read.",
				confirmAction: "Continue",
				cancel: "Cancel",
				reading: "Reading the backup… {percent}",
				readingNoPercent: "Reading the backup…",
				staged: "The backup is ready: “{workspace}” as of {date}. It takes effect when Qiao restarts.",
				stagedNoWorkspace: "The backup from {date} is ready. It takes effect when Qiao restarts.",
				"stagedParts.agent": "It replaces the Agent sessions on this computer; the Bot team stays as it is.",
				"stagedParts.bot": "It replaces the Bot team on this computer; Agent sessions stay as they are.",
				"stagedParts.both": "It replaces both the Agent sessions and the Bot team on this computer.",
				secretsAgain: "These secrets aren't on this computer; after restoring, enter them in Team settings → Secrets: {names}",
				modelKeysAgain: "Model keys are not in the backup. After restoring, enter them again in Settings → Custom models.",
				imAgain: "IM bots need to be connected again.",
				localKept: "Secrets, IM bot connections and browser sign-ins already on this computer are kept.",
				missingFolders: "These project folders aren't on this computer. Their sessions are kept; put the folders back before using them:",
				restartAction: "Restart and restore",
				restartManual: "Quit and reopen Qiao to finish restoring.",
				cancelRestore: "Cancel restore",
				restoring: "Restarting to restore…",
				restored: "Restored from the backup of {date}. The replaced data moved to:",
				restoredHow: "Once everything looks right, you can delete that folder yourself.",
				restoredFailed: "These work folders couldn't be put back and are still in the archive:",
				gotIt: "Got it",
				loading: "Loading…",
				loadFailed: "Couldn't read backup info: {message}",
				"error.other_workspace": "This backup is from the commercial edition and can’t be restored here.",
				"error.not_a_backup": "This isn't a Qiao backup file, or the file is damaged.",
				"error.unsupported_version": "This backup was made by a newer Qiao. Update Qiao first.",
				"error.busy": "Another backup or restore is running. Try again in a moment.",
				"error.failed": "Couldn't finish: {message}",
				listSeparator: ", "
			}
		};
		//#endregion
		//#region 接口
		const API = "/qiao-backup/v1/";
		async function readJson(response) {
			try {
				return JSON.parse(await response.text());
			} catch {
				return null;
			}
		}
		async function getInfo() {
			const response = await fetch(API + "info", { headers: { accept: "application/json" }, credentials: "same-origin" });
			const body = await readJson(response);
			if (!response.ok) throw Object.assign(new Error(body?.error?.message ?? `HTTP ${response.status}`), { code: body?.error?.code });
			return body;
		}
		async function post(path) {
			const response = await fetch(API + path, { method: "POST", headers: { accept: "application/json", "x-qiao-backup": "1" }, credentials: "same-origin" });
			const body = await readJson(response);
			if (!response.ok) throw Object.assign(new Error(body?.error?.message ?? `HTTP ${response.status}`), body?.error ?? {});
			return body;
		}
		/** 上传备份（XHR 才有上传进度）。onProgress(0..1 或 null)。 */
		function uploadBackup(file, onProgress) {
			return new Promise((resolve, reject) => {
				const xhr = new XMLHttpRequest();
				xhr.open("POST", API + "restore");
				xhr.setRequestHeader("x-qiao-backup", "1");
				xhr.setRequestHeader("content-type", "application/octet-stream");
				xhr.upload.onprogress = (event) => onProgress(event.lengthComputable ? event.loaded / event.total : null);
				xhr.onload = () => {
					let body = null;
					try {
						body = JSON.parse(xhr.responseText);
					} catch {}
					if (xhr.status >= 200 && xhr.status < 300) resolve(body);
					else reject(Object.assign(new Error(body?.error?.message ?? `HTTP ${xhr.status}`), body?.error ?? {}));
				};
				xhr.onerror = () => reject(Object.assign(new Error("network"), { code: "failed" }));
				xhr.send(file);
			});
		}
		/** 发给 Qiao 外壳的消息（与 dsh-qiao-account 的 postShell 相同）。没有外壳通道时返回 false。 */
		function postShell(msg) {
			try {
				if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === "function") {
					window.chrome.webview.postMessage(msg);
					return true;
				}
			} catch {}
			try {
				window.webkit.messageHandlers.external.postMessage(msg);
				return true;
			} catch {}
			return false;
		}
		//#endregion
		//#region 设置导航的图标
		/**
		 * 设置导航里自己那一行的图标：登记到 dsh 的 `settings.section.icon`（dsh 0.2.2 起有），id 与分区的 id 相同。
		 * 没登记的分区 dsh 画齿轮。线条随文字颜色，尺寸由导航给（16px）。
		 * @param children - 24×24 画布上的线条。
		 */
		const navIcon = (children) => function NavIcon({ size }) {
			return jsx("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, children });
		};
		//#endregion
		//#region 显示
		function sizeText(t, bytes) {
			if (!Number.isFinite(bytes) || bytes < 1024 * 1024) return t("underOneMb");
			return t("aboutSize", { size: bytes < 1024 ** 3 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB` });
		}
		function dateText(iso) {
			const date = new Date(iso);
			if (Number.isNaN(date.getTime())) return "";
			const lang = document.documentElement.lang || void 0;
			try {
				return date.toLocaleString(lang, { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
			} catch {
				return date.toLocaleString();
			}
		}
		/** 选了哪些部分时备份有多大：数据、工作文件（Agent 的「文稿/qiao」和 Bot 的团队文件夹）、两部分都选时的共用设置。 */
		function backupSizes(info, parts, withFiles) {
			const chosen = ["agent", "bot"].filter((part) => parts[part]);
			const dataBytes = chosen.reduce((sum, part) => sum + (info[part]?.dataBytes ?? 0), 0);
			const filesBytes = chosen.reduce((sum, part) => sum + (info[part]?.filesBytes ?? 0), 0);
			const otherBytes = chosen.length === 2 ? info.otherBytes ?? 0 : 0;
			return { none: chosen.length === 0, filesBytes, totalBytes: dataBytes + otherBytes + (withFiles ? filesBytes : 0) };
		}
		/** 暂存的恢复换哪几部分（旧备份没写就是两部分）。 */
		function stagedPartsKey(parts) {
			const list = Array.isArray(parts) ? parts : ["agent", "bot"];
			return list.includes("agent") && list.includes("bot") ? "both" : list.includes("bot") ? "bot" : "agent";
		}
		/** 接口错误 → 一句话。 */
		function errorText(t, error) {
			const code = typeof error?.code === "string" ? error.code : "failed";
			if (code === "other_workspace") return t("error.other_workspace");
			if (["not_a_backup", "unsupported_version", "busy"].includes(code)) return t(`error.${code}`);
			return t("error.failed", { message: error?.message ?? String(error) });
		}
		// 卡片、勾选框、按钮、提示、进度由 qiao-ui 画；这里只排版，数值只用 --qu-* 令牌。
		const CSS = ".qiao-backup{display:flex;flex-direction:column;gap:var(--qu-s-4);padding:var(--qu-s-2) 0;font-size:var(--qu-fs-md);line-height:var(--qu-lh-md)}" +
			".qiao-backup-sec{display:flex;flex-direction:column;gap:8px}" +
			".qiao-backup-stack{display:flex;flex-direction:column;gap:var(--qu-s-3);color:var(--qu-fg)}" +
			".qiao-backup-stack p{margin:0}" +
			".qiao-backup-muted{color:var(--qu-muted)}" +
			".qiao-backup-foot{font-size:var(--qu-fs-sm);display:flex;align-items:center;justify-content:space-between;gap:var(--qu-s-3);flex-wrap:wrap;width:100%}" +
			".qiao-backup-path{font-family:var(--qu-font-mono);font-size:var(--qu-fs-sm);word-break:break-all;color:var(--qu-muted)}" +
			".qiao-backup-list{margin:0;padding-left:var(--qu-s-5)}";
		/** 存档盒加一个往下的箭头：备份与恢复。 */
		const BackupNavIcon = navIcon([
			jsx("rect", { x: 3.5, y: 4, width: 17, height: 4.5, rx: 1.2 }, "lid"),
			jsx("path", { d: "M5 8.5v9.3a1.7 1.7 0 0 0 1.7 1.7h10.6a1.7 1.7 0 0 0 1.7-1.7V8.5" }, "box"),
			jsx("path", { d: "M12 11v5.5M9.5 14l2.5 2.5 2.5-2.5" }, "arrow")
		]);
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-backup']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-backup";
			tag.dataset.pluginCss = "dsh-qiao-backup";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		/** 暂存好、等重启换上的恢复：摘要、要重填的密钥、找不到的文件夹，和「重启并恢复」「取消恢复」。 */
		function StagedRestore({ t, staged, onCancel }) {
			const [restarting, setRestarting] = useState(false);
			const [manual, setManual] = useState(false);
			const date = dateText(staged.backupCreatedAt);
			const restart = () => {
				if (postShell("qiao:restore")) setRestarting(true);
				else setManual(true);
			};
			return jsx(ui.Notice, { tone: "info", children: jsxs("div", { className: "qiao-backup-stack", children: [
				jsx("p", { children: staged.workspace ? t("staged", { date, workspace: staged.workspace }) : t("stagedNoWorkspace", { date }) }),
				jsx("p", { children: t(`stagedParts.${stagedPartsKey(staged.parts)}`) }),
				staged.secrets?.length > 0 ? jsx("p", { children: t("secretsAgain", { names: staged.secrets.join(t("listSeparator")) }) }) : null,
				staged.modelKeysMissing ? jsx("p", { children: t("modelKeysAgain") }) : null,
				staged.imKept ? jsx("p", { className: "qiao-backup-muted", children: t("localKept") }) : jsx("p", { className: "qiao-backup-muted", children: t("imAgain") }),
				staged.missingFolders?.length > 0 ? jsxs(react.Fragment, { children: [jsx("p", { children: t("missingFolders") }), jsx("ul", { className: "qiao-backup-list", children: staged.missingFolders.map((path) => jsx("li", { className: "qiao-backup-path", children: path }, path)) })] }) : null,
				manual ? jsx("p", { children: t("restartManual") }) : null,
				jsxs(ui.ButtonGroup, { children: [
					jsx(ui.Button, { size: "sm", variant: "primary", loading: restarting, onClick: restart, children: restarting ? t("restoring") : t("restartAction") }),
					jsx(ui.Button, { size: "sm", disabled: restarting, onClick: onCancel, children: t("cancelRestore") })
				] })
			] }) });
		}
		/** 刚从备份恢复完：说一次旧数据去了哪里。 */
		function RestoredNotice({ t, restored, onDismiss }) {
			const failed = restored.failedMoves?.length > 0;
			return jsx(ui.Notice, { tone: failed ? "warn" : "ok", children: jsxs("div", { className: "qiao-backup-stack", children: [
				jsx("p", { children: t("restored", { date: dateText(restored.backupCreatedAt) }) }),
				restored.archivedTo ? jsx("p", { className: "qiao-backup-path", children: restored.archivedTo }) : null,
				jsx("p", { className: "qiao-backup-muted", children: t("restoredHow") }),
				restored.modelKeysMissing ? jsx("p", { children: t("modelKeysAgain") }) : null,
				failed ? jsxs(react.Fragment, { children: [jsx("p", { children: t("restoredFailed") }), jsx("ul", { className: "qiao-backup-list", children: restored.failedMoves.map((path) => jsx("li", { className: "qiao-backup-path", children: path }, path)) })] }) : null,
				jsx(ui.ButtonGroup, { children: jsx(ui.Button, { size: "sm", onClick: onDismiss, children: t("gotIt") }) })
			] }) });
		}
		function BackupSettings({ t }) {
			const [info, setInfo] = useState({ phase: "loading" });
			const [attempt, setAttempt] = useState(0);
			const [withFiles, setWithFiles] = useState(true);
			const [started, setStarted] = useState(false);
			const [picked, setPicked] = useState(null);
			const [upload, setUpload] = useState(null);
			const [error, setError] = useState(null);
			const input = useRef(null);
			// 确认框关上时还在播退场动画，文件名留着别闪掉。
			const shownFile = useRef("");
			if (picked) shownFile.current = picked.name;
			useEffect(() => {
				let cancelled = false;
				getInfo().then((value) => {
					if (!cancelled) setInfo({ phase: "ready", ...value });
				}, (reason) => {
					if (!cancelled) setInfo({ phase: "failed", message: reason?.message ?? String(reason) });
				});
				return () => {
					cancelled = true;
				};
			}, [attempt]);
			const reload = () => setAttempt((n) => n + 1);
			const restore = async () => {
				const file = picked;
				setPicked(null);
				setError(null);
				setUpload({ progress: 0 });
				try {
					const summary = await uploadBackup(file, (progress) => setUpload({ progress }));
					setUpload(null);
					setInfo((current) => ({ ...current, pending: summary }));
				} catch (reason) {
					setUpload(null);
					setError(errorText(t, reason));
				}
			};
			const cancelStaged = async () => {
				try {
					await post("cancel");
				} catch (reason) {
					setError(errorText(t, reason));
				}
				reload();
			};
			const dismiss = async () => {
				await post("dismiss").catch(() => {});
				reload();
			};
			if (info.phase === "loading") return jsx("section", { className: "qiao-backup", "aria-label": t("nav"), "aria-busy": true, children: jsx(ui.Spinner, { label: t("loading") }) });
			if (info.phase === "failed") return jsx("section", { className: "qiao-backup", "aria-label": t("nav"), children: jsx(ui.Notice, { tone: "danger", action: jsx(ui.Button, { size: "sm", onClick: reload, children: t("gotIt") }), children: t("loadFailed", { message: info.message }) }) });
			const reading = upload !== null && upload.progress != null && upload.progress < 1;
			// 只能整份备份（Agent 会话 + Bot 团队 + 共用设置）；Bot 的设定和记忆已经云同步，单备份 Bot 的选项去掉了。
			const sizes = backupSizes(info, { agent: true, bot: true }, withFiles);
			return jsxs("section", { className: "qiao-backup", "aria-label": t("nav"), children: [
				info.restored ? jsx(RestoredNotice, { t, restored: info.restored, onDismiss: dismiss }) : null,
				// 一节一个 qiao-ui 小节标题（卡片上方），卡片里只有说明和操作，和设置页其他页一个样子
				jsxs("div", { className: "qiao-backup-sec", children: [jsx(ui.SectionTitle, { children: t("backupTitle") }), jsx(ui.Card, {
					desc: t("backupHow"),
					footer: jsxs("div", { className: "qiao-backup-foot", children: [
						jsx("span", { className: "qiao-backup-muted", children: t("totalSize", { size: sizeText(t, sizes.totalBytes) }) }),
						jsx(ui.Button, { size: "sm", disabled: info.busy != null, href: `${API}backup?${new URLSearchParams({ parts: "agent,bot", files: withFiles ? "1" : "0" })}`, download: "", onClick: () => { if (info.busy == null) setStarted(true); }, children: t("backupAction") })
					] }),
					children: jsxs("div", { className: "qiao-backup-stack", children: [
						jsx(ui.Checkbox, { checked: withFiles, onChange: setWithFiles, children: t("withFiles", { size: sizeText(t, sizes.filesBytes) }) }),
						started ? jsx("p", { className: "qiao-backup-muted", role: "status", children: t("backupStarted") }) : null
					] })
				})] }),
				jsxs("div", { className: "qiao-backup-sec", children: [jsx(ui.SectionTitle, { children: t("restoreTitle") }), jsx(ui.Card, {
					desc: t("restoreHow"),
					children: jsxs("div", { className: "qiao-backup-stack", children: [
						info.pending ? jsx(StagedRestore, { t, staged: info.pending, onCancel: cancelStaged }) : upload ? jsxs("div", { className: "qiao-backup-stack", role: "status", children: [
							jsx("p", { children: reading ? t("reading", { percent: `${Math.round(upload.progress * 100)}%` }) : t("readingNoPercent") }),
							jsx(ui.Progress, { size: "sm", value: reading ? Math.round(upload.progress * 100) : void 0, "aria-label": t("readingNoPercent") })
						] }) : jsx(ui.ButtonGroup, { children: jsx(ui.Button, { size: "sm", icon: jsx(ui.Icons.Upload, {}), onClick: () => input.current?.click(), children: t("restoreAction") }) }),
						jsx("input", { ref: input, type: "file", accept: ".qiaobackup", hidden: true, onChange: (event) => {
							const file = event.target.files?.[0] ?? null;
							event.target.value = "";
							if (file) setPicked(file);
						} }),
						error ? jsx(ui.Notice, { tone: "danger", children: error }) : null
					] })
				})] }),
				jsx(ui.ConfirmDialog, {
					open: picked !== null,
					title: t("confirmTitle"),
					confirmText: t("confirmAction"),
					cancelText: t("cancel"),
					onCancel: () => setPicked(null),
					onConfirm: () => void restore(),
					children: t("confirmDesc", { file: shownFile.current })
				})
			] });
		}
		//#endregion
		const inject = ["locale", "slots"];
		/** 设置里「Agent 预设」下面的一个分区：备份与恢复。 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-backup: dictionaries");
			installCss();
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "qiao-backup",
				// Agent 预设（agent-presets，order 20）下面。
				order: 25,
				label: () => ctx.locale.bind(NS)("nav"),
				locale: NS
			}, BackupSettings));
			ctx.slots.inject("settings.section.icon", () => ctx.slots.register({ name: "settings.section.icon", id: "qiao-backup" }, BackupNavIcon));
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.__test = { sizeText, errorText, backupSizes, stagedPartsKey, DICTS };
		return module.exports;
	}
});
