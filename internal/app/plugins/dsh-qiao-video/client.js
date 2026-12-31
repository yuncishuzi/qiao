// dsh-qiao-video 的网页半边：video_storyboard / video_zoom 在聊天里的那一行（dsh 的 tool.call.toolview 插槽，按工具名替换通用行）。
//
// 只显示一行（2026-11-05 用户定）：
//   运行中  「正在看视频 · <标题>」+ 进度条；第一次要下载 ffmpeg / yt-dlp 时是「准备视频组件」+ 进度条
//   完成后  「看完了 · <标题>」，点开是模型看到的那几张宫格图
//   出错    「没看成」，点开是原因
// 进度从插件 node 半边的 GET /qiao-video/v1/progress?callId=… 轮询（dsh 的工具运行时没有进度接口）。
window.__ModuleLoader__.load({
	id: "dsh-qiao-video",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const react = require("react");
		const runtime = require("react/jsx-runtime");
		const primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		const jsx = runtime.jsx;
		const jsxs = runtime.jsxs;

		//#region 文案
		const NS = "qiaoVideo";
		const DICTS = {
			zh: {
				watching: "正在看视频",
				preparing: "准备视频组件",
				preparingHint: "第一次使用，只需下载一次",
				done: "看完了",
				failed: "没看成",
				stopped: "已停止",
				images: "共 {n} 张宫格图"
			},
			en: {
				watching: "Watching the video",
				preparing: "Getting the video tools ready",
				preparingHint: "first use only",
				done: "Watched",
				failed: "Couldn't watch it",
				stopped: "Stopped",
				images: "{n} storyboard images"
			}
		};
		//#endregion

		//#region 样式
		const CSS_ID = "qiao-video-css";
		const CSS = [
			".qvd-line{display:inline-flex;align-items:center;gap:8px;min-width:0;color:var(--dsw-alias-label-secondary)}",
			".qvd-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:28em}",
			".qvd-bar{flex:none;width:96px;height:4px;border-radius:2px;background:var(--dsw-alias-border-l2);overflow:hidden}",
			".qvd-bar>i{display:block;height:100%;background:var(--dsw-alias-state-business-primary);transition:width .4s ease}",
			".qvd-pct{flex:none;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}",
			".qvd-hint{flex:none;color:var(--dsw-alias-label-tertiary)}",
			".qvd-body{display:flex;flex-direction:column;gap:8px;padding:8px 0 4px}",
			".qvd-sheets{display:flex;flex-wrap:wrap;gap:8px}",
			".qvd-sheets img{max-width:min(100%,400px);height:auto;border-radius:var(--dsw-radius-md);border:1px solid var(--dsw-alias-border-l2);cursor:zoom-in}",
			".qvd-meta{color:var(--dsw-alias-label-tertiary)}",
			".qvd-error{white-space:pre-wrap;color:var(--dsw-alias-state-error-primary)}"
		].join("");
		function installCss() {
			if (document.getElementById(CSS_ID)) return;
			const style = document.createElement("style");
			style.id = CSS_ID;
			style.textContent = CSS;
			document.head.appendChild(style);
		}
		//#endregion

		//#region 数据
		const API = "/qiao-video/v1/progress";
		const POLL_MS = 1000;

		/** 运行中每秒取一次进度；拿不到（插件刚起、老版本）就只显示一行字，不报错 */
		function useProgress(callId, active) {
			const [progress, setProgress] = react.useState(null);
			react.useEffect(() => {
				if (!active || !callId) return void 0;
				let stopped = false;
				const tick = async () => {
					try {
						const res = await fetch(API + "?callId=" + encodeURIComponent(callId), {
							credentials: "same-origin",
							headers: { accept: "application/json" }
						});
						if (!stopped && res.ok) setProgress(await res.json());
					} catch {
						/* 下一秒再试 */
					}
				};
				tick();
				const timer = setInterval(tick, POLL_MS);
				return () => {
					stopped = true;
					clearInterval(timer);
				};
			}, [callId, active]);
			return progress;
		}

		/** 从清单文字里认标题：链接是 `video: "标题" · …`，本地文件取 `<storyboard path="…">` 的文件名 */
		function titleOf(text) {
			const quoted = /^video: "([^"\n]+)"/m.exec(text);
			if (quoted) return quoted[1];
			const path = /<storyboard(?:-plan)? path="([^"]+)"/.exec(text);
			if (!path) return "";
			const parts = path[1].split(/[\\/]/);
			return parts[parts.length - 1] || "";
		}

		const textOf = (content) => (content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
		const imagesOf = (content) => (content ?? []).filter((c) => c.type === "image" && c.attachment);
		//#endregion

		//#region 组件
		function Line({ label, title, percent, hint }) {
			return jsxs("span", {
				className: "qvd-line",
				children: [
					jsx("span", { className: "qvd-title", children: title ? label + " · " + title : label }),
					typeof percent === "number" ? jsx("span", { className: "qvd-bar", children: jsx("i", { style: { width: Math.max(2, Math.min(100, percent)) + "%" } }) }) : null,
					typeof percent === "number" ? jsx("span", { className: "qvd-pct", children: percent + "%" }) : null,
					hint ? jsx("span", { className: "qvd-hint", children: hint }) : null
				]
			});
		}

		/** 宫格图：用聊天给的 loadImage 取地址，自己画（tool.call.images 只能由一个工具卡声明，已被 read_image 占了） */
		function Sheet({ attachment, loadImage }) {
			const [src, setSrc] = react.useState(() => loadImage?.peek?.(attachment) ?? null);
			react.useEffect(() => {
				if (src || !loadImage) return void 0;
				let alive = true;
				loadImage(attachment).then((url) => { if (alive) setSrc(url); }, () => {});
				return () => { alive = false; };
			}, [attachment, loadImage, src]);
			if (!src) return null;
			return jsx("img", {
				src,
				alt: attachment.name ?? "",
				onClick: () => window.open(src, "_blank", "noopener")
			});
		}

		function VideoToolRow(props) {
			const { phase, block, callId, loadImage, t } = props;
			const running = phase !== "result";
			const progress = useProgress(callId, phase === "start");
			const [open, setOpen] = react.useState(false);
			const icon = jsx(primitives.IconPlayOutlineRegular, { size: 14 });

			if (running) {
				const preparing = progress?.kind === "prepare";
				return jsx("div", {
					"data-tool": "qiao-video",
					"data-state": "running",
					children: jsx(primitives.DisclosureRow, {
						title: jsx(Line, {
							label: preparing ? t("preparing") : t("watching"),
							title: preparing ? "" : progress?.title ?? "",
							percent: progress ? progress.percent : void 0,
							hint: preparing ? t("preparingHint") : ""
						}),
						icon,
						open: false,
						expandable: false,
						onToggle: () => {},
						running: true
					})
				});
			}

			const text = textOf(block.content);
			const images = imagesOf(block.content);
			const stopped = block.error?.code === "interrupted";
			const failed = !stopped && (block.isError || Boolean(block.error));
			const title = titleOf(text);
			const label = stopped ? t("stopped") : failed ? t("failed") : t("done");
			const body = failed
				? jsx("div", { className: "qvd-error", children: text || (block.error ? block.error.name + ": " + block.error.code : "") })
				: images.length > 0
					? jsxs("div", {
						className: "qvd-body",
						children: [
							jsx("div", { className: "qvd-sheets", children: images.map((img, i) => jsx(Sheet, { attachment: img.attachment, loadImage }, i)) }),
							jsx("div", { className: "qvd-meta", children: t("images", { n: images.length }) })
						]
					})
					: null;
			return jsx("div", {
				"data-tool": "qiao-video",
				"data-state": stopped ? "stopped" : failed ? "error" : "ok",
				children: jsx(primitives.DisclosureRow, {
					title: jsx(Line, { label, title: failed ? "" : title }),
					icon,
					open: open && body !== null,
					expandable: body !== null,
					expandOnRowClick: true,
					keepContentWhenOpen: true,
					onToggle: () => setOpen((v) => !v),
					children: body
				})
			});
		}
		//#endregion

		const inject = ["locale", "slots"];
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-video: dictionaries");
			installCss();
			for (const key of ["video_storyboard", "video_zoom"]) {
				ctx.slots.inject("tool.call.toolview", () => ctx.slots.register({
					name: "tool.call.toolview",
					key,
					locale: NS
				}, VideoToolRow));
			}
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.titleOf = titleOf;
		return module.exports;
	}
});
