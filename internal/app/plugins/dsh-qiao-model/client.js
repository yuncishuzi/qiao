window.__ModuleLoader__.load({
	id: "dsh-qiao-model",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		const ui = require("dsh-qiao-ui");
		const h = react.createElement;
		const { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } = react;
		//#region 文案
		/**
		 * 通用文案（模型、加载中、出错、重试）借 dsh 的 `model` 命名空间，与 /model 命令同一套说法；只有滑条自己的
		 * 两句放在本插件的命名空间。
		 */
		const NS = "qiao.model";
		const MODEL_NS = "model";
		/** pi-ai 的档位名只是把 id 首字母大写（Off、Xhigh），这里按 id 给中英文名；不认识的 id 用 pi-ai 的名字。 */
		const LEVEL_NAMES = {
			off: { zh: "关闭", en: "Off" },
			minimal: { zh: "最低", en: "Minimal" },
			low: { zh: "低", en: "Low" },
			medium: { zh: "中", en: "Medium" },
			high: { zh: "高", en: "High" },
			xhigh: { zh: "很高", en: "Extra high" },
			max: { zh: "最高", en: "Max" }
		};
		const DICTS = {
			zh: {
				addModel: "添加模型",
				effort: "思考强度",
				noEffort: "这个模型不支持调节思考强度",
				effortAria: "思考强度：{level}",
				debugGroup: "调试",
				teamOn: "智能体团队协作已开启"
			},
			en: {
				addModel: "Add model",
				effort: "Thinking effort",
				noEffort: "This model has no thinking effort to adjust",
				effortAria: "Thinking effort: {level}",
				debugGroup: "Debug",
				teamOn: "Agent teamwork is on"
			}
		};
		//#endregion
		//#region 滑条参数
		/** 原型定稿的参数（knowledge-base/design/思考强度滑条.html）。 */
		const KNOB = 24;
		/** 每 260px 轨道的粒子数。 */
		const PARTICLE_DENSITY = 23;
		/** 漂移速度：最低档与最高档，中间按位置插值；只有一档时取最高。 */
		const SPEED_MIN = 3;
		const SPEED_MAX = 5;
		const GLOW = 0.9;
		const SNAP_MS = 220;
		//#endregion
		//#region 样式
		/**
		 * 按钮是 qiao-ui 的 ghost 小按钮，这里只管里面的排版；浮窗用 qiao-ui 浮层的令牌（底色、描边、投影、圆角）。
		 * 滑条的渐变是 Qiao 自己的绿到蓝，两种主题相同。
		 */
		const CSS = `
/* flex：不让里面的按钮落在文字基线上。block 时这一层按行高 24 + 字体下伸算出 26.703px，带着整个输入框座位高出小数，
   滚到底再上下滚时输入框、统计行跳 0.3px（用户 12-03，预览包实测定位）。 */
.qm-root { position: relative; min-width: 0; display: flex; align-items: center; }
.qm-trigger { min-width: 0; max-width: 220px; max-width: min(360px, 45cqw); padding: 0 4px 0 8px; gap: 4px; font-weight: 400; }
.qm-trigger-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: var(--dsh-composer-model-text-display, block); }
.qm-trigger-effort { flex-shrink: 1000; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--qu-subtle); display: var(--dsh-composer-model-text-display, block); }
/* 宽度只跟新内容走：滚出的那份绝对定位、被裁掉，不撑宽度，滚动开始那一刻按钮就是新宽度，没有宽度动画。 */
.qm-roll { position: relative; display: flex; min-width: 0; height: 20px; overflow: hidden; }
.qm-roll-item { display: flex; align-items: center; gap: 4px; min-width: 0; }
.qm-roll-item[data-roll="out"] { position: absolute; left: 0; top: 0; height: 100%; white-space: nowrap; animation: qm-roll-out .28s var(--qu-ease-overshoot) forwards; }
.qm-roll-item[data-roll="in"] { animation: qm-roll-in .28s var(--qu-ease-overshoot); }
@keyframes qm-roll-out { from { transform: translateY(0); opacity: 1; } to { transform: translateY(-100%); opacity: 0; } }
@keyframes qm-roll-in { from { transform: translateY(100%); opacity: 0; } to { transform: translateY(0); opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .qm-roll-item[data-roll] { animation: none; } .qm-roll-item[data-roll="out"] { visibility: hidden; } }
.qm-trigger-icon { display: var(--dsh-composer-model-icon-display, none); flex: 0 0 auto; }
.qm-chevron { flex: 0 0 auto; width: 12px; height: 12px; color: var(--qu-subtle); transition: transform var(--qu-dur); }
.qm-chevron[data-open] { transform: rotate(180deg); }

/* 浮窗是 qiao-ui 的 Dropdown 面板（.qu-pop，外观、开合动画、定位都是组件库的），这里只给宽度和字号；
   换模型时宽高由脚本做过渡。 */
.qu-pop.qm-panel { width: min(264px, calc(100vw - 32px)); font-size: var(--qu-fs-md); }
/* 过渡期间浮窗比内容矮，列表不出滚动条（否则滚动条一闪而过，看着像跳了一下）。 */
.qm-panel[data-resizing] .qu-menu-body { overflow: hidden; }
.qm-body { display: flex; flex-direction: column; gap: 2px; }
.qm-section { padding: 6px 8px 4px; font-size: var(--qu-fs-xs); color: var(--qu-subtle); }
.qm-models { display: grid; gap: 1px; }
.qm-group { padding: 6px 8px 2px; font-size: var(--qu-fs-xs); color: var(--qu-subtle); }
/* 服务商的组名：颜色深一级、中粗。 */
.qm-provider { color: var(--qu-muted); font-weight: var(--qu-fw-medium); }
/* 模型一行：选中用浅色底标出（--qu-selected），右侧只放标签。 */
.qm-model {
  display: flex; align-items: center; gap: 8px; width: 100%; min-height: 34px; padding: 5px 8px; border: none;
  border-radius: var(--qu-r-md); background: transparent; color: inherit; font: inherit; font-weight: var(--qu-fw-medium);
  text-align: left; cursor: pointer;
}
.qm-model:hover:not(:disabled), .qm-model:focus-visible { background: var(--qu-hover); outline: none; }
.qm-model[aria-checked="true"] { background: var(--qu-selected); }
.qm-model[aria-checked="true"]:hover:not(:disabled) { background: color-mix(in srgb, var(--qu-primary) 16%, transparent); }
.qm-model:disabled { cursor: default; }
.qm-model-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.qm-mode-check { margin-left: auto; flex: 0 0 auto; }
/* conversation.input.model.options（dsh 的团队开关等）：贴在最底部，上面一条分隔线；槽位里没有可操作的东西
   （团队插件没开、子会话）时整块不占地方，分隔线也不画。 */
.qm-options { flex: 0 0 auto; display: grid; gap: 1px; }
.qm-options::before { content: ""; height: 1px; margin: 4px; background: var(--qu-border); }
.qm-options:not(:has(button, input)) { display: none; }
.qm-team { display: flex; align-items: center; justify-content: space-between; gap: var(--qu-s-2); min-height: var(--qu-h-md); padding: 0 var(--qu-s-1) 0 var(--qu-s-2); }
/* 槽位里 dsh 的 Tooltip（团队开关旁的说明）挂在 body 上、z-index 只有 100，会被浮层（--qu-z-pop）盖住；面板开着时把它抬到面板上面。 */
body:has(.qm-panel) [role="tooltip"]:not(.qu-tip) { z-index: var(--qu-z-tip, 1100); }
.qm-pending { flex: 0 0 auto; display: inline-flex; }
.qm-note { padding: 6px 8px; font-size: var(--qu-fs-xs); color: var(--qu-subtle); }
.qm-alert { display: flex; gap: 8px; align-items: flex-start; padding: 6px 8px; font-size: var(--qu-fs-xs); color: var(--qu-danger-text); }
.qm-alert span { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
.qm-alert[data-tone="warning"] { color: var(--qu-warn); }
.qm-retry { flex: 0 0 auto; }
.qm-divider { height: 1px; margin: 4px; background: var(--qu-border); flex: 0 0 auto; }

/* 有没有滑条都一样高（标题 20 + 间距 10 + 滑条 ${KNOB} + 上下内边距 20），换模型时浮窗不变高。 */
.qm-effort { box-sizing: border-box; min-height: ${54 + KNOB}px; border-radius: var(--qu-r-md); padding: 8px 8px 12px; transition: background-color var(--qu-dur); flex: 0 0 auto; }
.qm-effort-head { min-height: 20px; }
.qm-effort:hover, .qm-effort[data-dragging] { background: var(--qu-hover); }
.qm-effort-head { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.qm-effort-label { font-size: var(--qu-fs-xs); color: var(--qu-subtle); }
.qm-effort-value { font-weight: var(--qu-fw-semibold); font-size: var(--qu-fs-md); }
/* 思考强度滑条：粒子画布 + 渐变 + 档位刻度，qiao-ui 的 Slider 做不出来，自己画；渐变是固定的品牌色（绿→青→蓝，不随主题色变），写成 qiao-ui 令牌 + 原色后备。 */
.qm-slider { position: relative; height: ${KNOB}px; touch-action: none; cursor: pointer; outline: none; user-select: none; -webkit-user-select: none; }
.qm-slider[aria-disabled="true"] { cursor: default; }
.qm-slider:focus-visible .qm-knob { box-shadow: 0 0 0 3px var(--qu-primary), var(--qu-shadow-raised); }
.qm-track { position: absolute; inset: 0; border-radius: var(--qu-r-pill); overflow: hidden; background: var(--qu-fill); }
.qm-fill { position: absolute; inset: 0 auto 0 0; border-radius: var(--qu-r-pill); overflow: hidden; }
.qm-fill::before { content: ""; position: absolute; inset: 0 auto 0 0; width: var(--qm-track-w, 260px); background: linear-gradient(90deg, var(--qu-effort-low, #1fbf5a) 0%, var(--qu-effort-mid, #12b39a) 55%, var(--qu-effort-high, #1a8cff) 100%); }
.qm-track canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.qm-ticks { position: absolute; inset: 0; pointer-events: none; }
.qm-ticks i { position: absolute; top: 50%; width: 4px; height: 4px; margin: -2px 0 0 -2px; border-radius: 50%; background: var(--qu-subtle); opacity: .7; }
/* 把手压在固定色的渐变上，两种主题都是白色（同 qiao-ui 开关打开时的圆钮在浅色主题下的颜色），投影也一样。 */
.qm-knob { position: absolute; top: 0; width: ${KNOB}px; height: ${KNOB}px; border-radius: 50%; background: var(--qu-effort-knob, #fff); box-shadow: var(--qu-shadow-knob, 0 1px 4px rgba(0, 0, 0, .3)); transform: translateX(-50%); transition: transform .12s; }
.qm-slider[data-dragging] .qm-knob { transform: translateX(-50%) scale(1.06); }
`;
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-model/picker']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-model";
			tag.dataset.pluginCss = "dsh-qiao-model/picker";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		//#endregion
		//#region 数据
		/** 开发版的「调试剧本」（dsh-qiao-devchat，只在 QIAO_DEV_TOOLS=1 时注册）：放在最后，单独一组「调试」，不算进「有几个提供方」。 */
		const DEBUG_PROVIDER = "qiao-debug";
		/** 本机 Agent（qiao-bot 的 qiao/local-agents.js）：只给助手用，Agent 模式里不列（local-agents 设计稿 §3.1）。 */
		const LOCAL_AGENT_PROVIDER = "local-agent";
		/**
		 * 用户在「设置 → 自定义模型」里加的服务商各一组，保持目录顺序；调试在最后。本机 Agent 不列。
		 */
		function orderProviders(groups) {
			const rank = (group) => group.id === DEBUG_PROVIDER ? 1 : 0;
			return groups.filter((group) => group.id !== LOCAL_AGENT_PROVIDER).sort((a, b) => rank(a) - rank(b));
		}
		/** 用户在「设置 → 自定义模型」里加的服务商：不是调试。 */
		function isCustomProvider(id) {
			return id !== DEBUG_PROVIDER;
		}
		/** 按钮上的模型名：自定义服务商的模型写「服务商 · 模型」（用户 12-08），分得清走的是哪家。 */
		function modelTitle(group, model, provider = true) {
			return provider && group !== void 0 && isCustomProvider(group.id) && group.name ? `${group.name} · ${model.name}` : model.name;
		}
		/** 设置 → 自定义模型「模型名前显示服务商」（dsh-qiao-settings 存着，改了发 PROVIDER_EVENT）：没设过是显示。 */
		const PROVIDER_EVENT = "qiao:model-provider";
		const showsProvider = () => globalThis.__QIAO_SETTINGS__?.modelProvider !== "off";
		function watchProvider(listener) {
			window.addEventListener(PROVIDER_EVENT, listener);
			return () => window.removeEventListener(PROVIDER_EVENT, listener);
		}
		/** 滑条的档位：模型目录里的 efforts 依次排开（off 在最左）。 */
		function effortStops(reasoning, levelName) {
			if (reasoning === undefined) return [];
			return reasoning.efforts.map((level) => ({ effort: level.id, label: levelName(level) }));
		}
		/**
		 * 没选过档位时用的档：会思考的档位里的倒数第二档。最高档思考太久，日常用不着；off 不算在内，
		 * 免得只有 off 与一档思考的模型（如 kimi-k3 的 off / max）默认就关掉思考。只有一档会思考时用那一档。
		 * 模型目录自己给了默认档（defaultEffort）时以目录为准，不走这里。
		 * @returns 档位 id；模型不支持调节时为 undefined。
		 */
		function fallbackEffort(reasoning) {
			if (reasoning === undefined || reasoning.efforts.length === 0) return void 0;
			const thinking = reasoning.efforts.filter((level) => level.id !== "off");
			if (thinking.length === 0) return reasoning.efforts[reasoning.efforts.length - 1].id;
			return thinking[Math.max(0, thinking.length - 2)].id;
		}
		/**
		 * 换模型时的选择：新模型也有当前档位就带上，没有就用它的默认档（fallbackEffort）。
		 * 都显式写进选择里，请求不会落到「不带 reasoning_effort、由模型自己决定」。
		 */
		function selectionFor(group, model, currentEffort) {
			const keep = currentEffort !== undefined && model.reasoning?.efforts.some((level) => level.id === currentEffort);
			const effort = keep ? currentEffort : fallbackEffort(model.reasoning);
			return { provider: group.id, model: model.id, ...effort === undefined ? {} : { reasoningEffort: effort } };
		}
		/** 当前界面语言是不是中文：本插件字典里「默认」的译文就是答案，不必另读语言设置。 */
		function isZh(t) {
			return t("effort") === DICTS.zh.effort;
		}
		function errorText(tm, error) {
			return error.code === "session/writer-held" ? tm("error.sessionInUse") : tm("error.action", { message: `${error.code}: ${error.message}` });
		}
		//#endregion
		//#region 滑条
		const reduceMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
		/**
		 * 思考强度滑条：拖动时把手跟手、松手吸附到最近的档位并提交；点轨道直接跳到那一档；方向键、Home/End 也能调。
		 * 填充是按整条轨道铺的绿到蓝渐变，低档只露出绿色；填充区里的粒子从把手一侧往左漂，越高档越快；
		 * 换档时从把手处迸出一小撮。系统开了「减少动态效果」时不画粒子、不做吸附动画。
		 */
		function EffortSlider({ stops, index, revert, disabled, label, onCommit, onShown }) {
			const sliderRef = useRef(null);
			const fillRef = useRef(null);
			const knobRef = useRef(null);
			const ticksRef = useRef(null);
			const canvasRef = useRef(null);
			const live = useRef({ pos: index, dragging: false, anim: 0, sparks: [], committed: index });
			const [shown, setShown] = useState(index);
			const [dragging, setDragging] = useState(false);
			const onShownRef = useRef(onShown);
			onShownRef.current = onShown;
			const n = stops.length;
			const geometry = useCallback(() => {
				const w = sliderRef.current?.clientWidth ?? 0;
				const span = Math.max(1, w - KNOB);
				return { w, span, xOf: (p) => KNOB / 2 + (n <= 1 ? span : p / (n - 1) * span) };
			}, [n]);
			const paint = useCallback(() => {
				const { w, xOf } = geometry();
				live.current.pos = Math.min(Math.max(0, n - 1), Math.max(0, live.current.pos));
				const x = xOf(live.current.pos);
				if (fillRef.current !== null) {
					fillRef.current.style.width = `${x + KNOB / 2}px`;
					fillRef.current.style.setProperty("--qm-track-w", `${w}px`);
				}
				if (knobRef.current !== null) knobRef.current.style.left = `${x}px`;
				if (ticksRef.current !== null) [...ticksRef.current.children].forEach((tick, i) => {
					tick.style.left = `${xOf(i)}px`;
					tick.style.opacity = i <= live.current.pos ? "0" : "1";
				});
				const rounded = Math.round(live.current.pos);
				setShown((prev) => prev === rounded ? prev : rounded);
				onShownRef.current?.(rounded, live.current.dragging);
			}, [geometry, n]);
			const stopAnim = () => {
				if (live.current.anim !== 0) cancelAnimationFrame(live.current.anim);
				live.current.anim = 0;
			};
			const animateTo = useCallback((target) => {
				stopAnim();
				const from = live.current.pos;
				const start = performance.now();
				const dur = reduceMotion.matches ? 0 : SNAP_MS;
				const step = (now) => {
					const t = dur === 0 ? 1 : Math.min(1, (now - start) / dur);
					live.current.pos = from + (target - from) * (1 - Math.pow(1 - t, 3));
					paint();
					live.current.anim = t < 1 ? requestAnimationFrame(step) : 0;
				};
				live.current.anim = requestAnimationFrame(step);
			}, [paint]);
			const burst = useCallback((level) => {
				const canvas = canvasRef.current;
				if (canvas === null || reduceMotion.matches) return;
				const x = geometry().xOf(level);
				for (let i = 0; i < 10; i += 1) {
					const a = Math.random() * Math.PI * 2;
					const s = 20 + Math.random() * 50;
					live.current.sparks.push({ x, y: canvas.clientHeight / 2, vx: Math.cos(a) * s, vy: Math.sin(a) * s * .5, life: 1, r: .8 + Math.random() });
				}
			}, [geometry]);
			// 外部改了档位（/model 命令、另一个窗口）或提交失败（revert 变了，档位还是原来那个）：没在拖时回到 index。
			useEffect(() => {
				live.current.committed = index;
				if (!live.current.dragging) animateTo(index);
			}, [index, revert, animateTo]);
			useLayoutEffect(() => {
				paint();
				const slider = sliderRef.current;
				if (slider === null || typeof ResizeObserver !== "function") return;
				const observer = new ResizeObserver(() => paint());
				observer.observe(slider);
				return () => observer.disconnect();
			}, [paint, n]);
			useEffect(() => () => stopAnim(), []);
			// 粒子：面板打开期间（本组件挂载期间）才跑。
			useEffect(() => {
				const canvas = canvasRef.current;
				if (canvas === null) return;
				const ctx = canvas.getContext("2d");
				if (ctx === null) return;
				let particles = [];
				let frame = 0;
				let last = performance.now();
				const spawn = (fillW, anywhere, ch) => ({
					x: anywhere ? Math.random() * fillW : fillW + 2,
					y: 4 + Math.random() * Math.max(0, ch - 8),
					r: .6 + Math.random() * 1.1,
					vx: -(4 + Math.random() * 10),
					phase: Math.random() * Math.PI * 2,
					tw: 1.2 + Math.random() * 2.2,
					wob: .6 + Math.random() * 1.4
				});
				const tick = (now) => {
					const dt = Math.min(.05, (now - last) / 1e3);
					last = now;
					const dpr = Math.min(2, window.devicePixelRatio || 1);
					const cw = canvas.clientWidth;
					const ch = canvas.clientHeight;
					if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
						canvas.width = Math.round(cw * dpr);
						canvas.height = Math.round(ch * dpr);
					}
					ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
					ctx.clearRect(0, 0, cw, ch);
					if (!reduceMotion.matches && n > 0) {
						const fillW = parseFloat(fillRef.current?.style.width ?? "0") || 0;
						const want = Math.round(PARTICLE_DENSITY * cw / 260);
						while (particles.length < want) particles.push(spawn(fillW, true, ch));
						if (particles.length > want) particles.length = want;
						const speed = n <= 1 ? SPEED_MAX : SPEED_MIN + (SPEED_MAX - SPEED_MIN) * (live.current.pos / (n - 1));
						ctx.save();
						ctx.beginPath();
						ctx.rect(0, 0, Math.max(0, fillW - 6), ch);
						ctx.clip();
						for (const p of particles) {
							p.x += p.vx * speed * dt;
							p.phase += p.tw * dt;
							if (p.x < -2) Object.assign(p, spawn(fillW, false, ch));
							const alpha = GLOW * (.35 + .65 * (.5 + .5 * Math.sin(p.phase)));
							ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
							ctx.beginPath();
							ctx.arc(p.x, p.y + Math.sin(p.phase * .7) * p.wob, p.r, 0, Math.PI * 2);
							ctx.fill();
						}
						ctx.restore();
						for (const s of live.current.sparks) {
							s.x += s.vx * dt;
							s.y += s.vy * dt;
							s.vx *= .92;
							s.vy *= .92;
							s.life -= dt * 1.8;
							if (s.life <= 0) continue;
							ctx.fillStyle = `rgba(255, 255, 255, ${(s.life * GLOW).toFixed(3)})`;
							ctx.beginPath();
							ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
							ctx.fill();
						}
						live.current.sparks = live.current.sparks.filter((s) => s.life > 0);
					}
					frame = requestAnimationFrame(tick);
				};
				frame = requestAnimationFrame(tick);
				return () => cancelAnimationFrame(frame);
			}, [n]);
			const posFromEvent = (event) => {
				const rect = sliderRef.current.getBoundingClientRect();
				const { span } = geometry();
				if (n <= 1) return 0;
				return Math.min(n - 1, Math.max(0, (event.clientX - rect.left - KNOB / 2) / span * (n - 1)));
			};
			const commit = (level) => {
				if (level === live.current.committed) return;
				live.current.committed = level;
				burst(level);
				onCommit(level);
			};
			const interactive = !disabled && n > 1;
			const onPointerDown = (event) => {
				if (!interactive || event.button !== 0) return;
				event.preventDefault();
				stopAnim();
				live.current.dragging = true;
				setDragging(true);
				sliderRef.current.setPointerCapture(event.pointerId);
				sliderRef.current.focus({ preventScroll: true });
				live.current.pos = posFromEvent(event);
				paint();
			};
			const onPointerMove = (event) => {
				if (!live.current.dragging) return;
				live.current.pos = posFromEvent(event);
				paint();
			};
			const onPointerEnd = () => {
				if (!live.current.dragging) return;
				live.current.dragging = false;
				setDragging(false);
				const level = Math.round(live.current.pos);
				animateTo(level);
				commit(level);
			};
			const onKeyDown = (event) => {
				if (!interactive) return;
				let to = Math.round(live.current.pos);
				if (event.key === "ArrowRight" || event.key === "ArrowUp") to += 1;
				else if (event.key === "ArrowLeft" || event.key === "ArrowDown") to -= 1;
				else if (event.key === "Home") to = 0;
				else if (event.key === "End") to = n - 1;
				else return;
				event.preventDefault();
				event.stopPropagation();
				to = Math.min(n - 1, Math.max(0, to));
				animateTo(to);
				commit(to);
			};
			const current = stops[Math.min(n - 1, Math.max(0, shown))];
			return h("div", {
				ref: sliderRef,
				className: "qm-slider",
				role: "slider",
				tabIndex: interactive ? 0 : -1,
				"aria-label": label,
				"aria-valuemin": 0,
				"aria-valuemax": Math.max(0, n - 1),
				"aria-valuenow": shown,
				"aria-valuetext": current?.label,
				"aria-disabled": interactive ? void 0 : "true",
				"data-dragging": dragging ? "" : void 0,
				onPointerDown,
				onPointerMove,
				onPointerUp: onPointerEnd,
				onPointerCancel: onPointerEnd,
				onKeyDown
			}, h("div", { className: "qm-track" }, h("div", { ref: fillRef, className: "qm-fill" }), h("canvas", { ref: canvasRef, "aria-hidden": "true" }), h("div", {
				ref: ticksRef,
				className: "qm-ticks",
				"aria-hidden": "true"
			}, stops.slice(0, -1).map((stop, i) => h("i", { key: i })))), h("div", { ref: knobRef, className: "qm-knob" }));
		}
		//#endregion
		//#region 按钮文字的滚动切换
		/**
		 * 按钮文字换内容时向上滚动：旧内容滚出、新内容从下方滚入。`id` 变了才算换内容（同一内容的重新渲染不滚）。
		 */
		function RollingLabel({ id, children }) {
			const [prev, setPrev] = useState(null);
			const last = useRef({ id, children });
			// 绘制前比较：内容换了就把上一份留作滚出的那份，同一帧里重新渲染，不会先闪出新内容。
			useLayoutEffect(() => {
				if (last.current.id !== id) {
					const outgoing = last.current;
					last.current = { id, children };
					if (!reduceMotion.matches) setPrev(outgoing);
				} else last.current.children = children;
			});
			return h("span", { className: "qm-roll" }, prev === null ? null : h("span", {
				key: `out:${prev.id}`,
				className: "qm-roll-item",
				"data-roll": "out",
				"aria-hidden": "true",
				onAnimationEnd: () => setPrev(null)
			}, prev.children), h("span", {
				key: `in:${id}`,
				className: "qm-roll-item",
				"data-roll": prev === null ? void 0 : "in"
			}, children));
		}
		//#endregion
		//#region 模型按钮与面板
		/**
		 * 输入框旁的模型座位（遮盖 ui-model-selection 的 ModelSelect，数据与提交走同一个 per-session ModelDirectory）。
		 * 按钮与 dsh 原样：模型名 + 档位。点开是单层面板：上面是按提供方分组的模型列表，下面是思考强度滑条。
		 * 选模型、换档位都不关面板；点面板外或按 Esc 关闭，Esc 把焦点还给按钮。
		 */
		function createModelSeat(tm, tTeam, openModelsPage = () => false) {
			return function QiaoModelSeat({ locked, available, directory, load, select, setTeam, t, useProjection }) {
				const state = useSyncExternalStore((fn) => directory.subscribe(fn), () => directory.getSnapshot());
				const provider = useSyncExternalStore(watchProvider, showsProvider);
				const [open, setOpen] = useState(false);
				const [failure, setFailure] = useState(null);
				const [revert, setRevert] = useState(0);
				/** 换模型前浮窗的宽高：换完从这里过渡到新的宽高。 */
				const fromSize = useRef(null);
				const triggerRef = useRef(null);
				/** 浮窗正文里的一个节点；浮窗本身（qiao-ui Dropdown 的 .qu-pop）从它往上找。 */
				const bodyRef = useRef(null);
				const panelOf = () => bodyRef.current?.closest(".qu-pop") ?? null;
				/** 这次关闭是按 Esc 关的：焦点还给按钮（点外面关时不抢焦点）。 */
				const viaEscape = useRef(false);
				const groups = useMemo(() => orderProviders(state.groups), [state.groups]);
				// 智能体团队协作（dsh-agent-team 的会话投影）；没装团队插件时为 undefined。useProjection 每个座位都有，
				// typeof 只防旧运行时，结果在组件一生里不变，不会打乱 hook 顺序。
				const teamMode = typeof useProjection === "function" ? useProjection("agentTeam") : void 0;
				const teamOn = teamMode?.enabled === true;
				// 中途停用团队要先确认：dsh 的规则是这个会话已经用过模型（modelSelection.lastUsed 不为 null）。
				const modelSelection = typeof useProjection === "function" ? useProjection("modelSelection") : void 0;
				const [teamPending, setTeamPending] = useState(false);
				const [teamConfirm, setTeamConfirm] = useState(null);
				const currentGroup = state.current === null ? void 0 : groups.find((group) => group.id === state.current.provider);
				const currentModel = currentGroup?.models.find((model) => model.id === state.current.model);
				const reasoning = currentModel?.reasoning;
				const chosenEffort = state.current?.reasoningEffort ?? reasoning?.defaultEffort;
				// 没选过档位时按 fallbackEffort 显示，下面的 effect 会把它真正选上。
				const effectiveEffort = chosenEffort ?? fallbackEffort(reasoning);
				const levelName = useCallback((level) => LEVEL_NAMES[level.id]?.[isZh(t) ? "zh" : "en"] ?? level.name, [t]);
				const stops = useMemo(() => effortStops(reasoning, levelName), [reasoning, levelName]);
				const found = stops.findIndex((stop) => stop.effort === effectiveEffort);
				const stopIndex = Math.max(0, found);
				const effortLabel = currentModel === void 0 ? void 0 : reasoning === void 0 ? state.retainedEffort : found >= 0 ? stops[found].label : effectiveEffort;
				const busy = state.pending !== null;
				const waiting = currentModel === void 0 && state.status === "loading";
				const modelLabel = waiting ? tm("trigger.loading") : (currentModel === void 0 ? void 0 : modelTitle(currentGroup, currentModel, provider)) ?? tm("trigger.fallback");
				const triggerAria = waiting ? tm("trigger.loading") : currentModel === void 0 ? tm("trigger.selectAria") : effortLabel === void 0 ? tm("trigger.aria", { model: modelLabel }) : tm("trigger.ariaEffort", {
					model: modelLabel,
					effort: effortLabel
				});
				// 打开期间按钮停在打开前的「模型 · 档位」，浮窗里的选择先不上按钮；关闭（确认）时选择变了才滚动换成新的。
				const [frozen, setFrozen] = useState(null);
				const close = useCallback((refocus) => {
					setOpen(false);
					setFrozen(null);
					setFailure(null);
					if (refocus) triggerRef.current?.focus();
				}, []);
				const show = () => {
					setFrozen({ model: modelLabel, effort: effortLabel });
					setFailure(null);
					fromSize.current = null;
					scrollPending.current = true;
					setOpen(true);
					load();
				};
				useEffect(() => {
					if (locked && open) close(false);
				}, [locked, open, close]);
				// 会话还没选过档位（新会话、/model 换了模型）：替它选上 fallbackEffort，请求才真的用这一档。
				// 每个「会话的模型」只试一次，失败不重试（下次用户自己调档时再提交）。
				const autoTried = useRef(new Set());
				useEffect(() => {
					const current = state.current;
					if (!available || locked || current === null || state.status !== "ready" || state.pending !== null) return;
					if (chosenEffort !== void 0 || effectiveEffort === void 0 || currentModel === void 0) return;
					const key = `${current.provider}/${current.model}`;
					if (autoTried.current.has(key)) return;
					autoTried.current.add(key);
					select({ provider: current.provider, model: current.model, reasoningEffort: effectiveEffort });
				}, [available, locked, state.current, state.status, state.pending, chosenEffort, effectiveEffort, currentModel, select]);
				// Esc 由 Dropdown 在捕获阶段收走：在 window 上先记一笔，关的时候知道要不要把焦点还给按钮。
				useEffect(() => {
					if (!open) return;
					viaEscape.current = false;
					const onKey = (event) => {
						if (event.key === "Escape") viaEscape.current = true;
					};
					window.addEventListener("keydown", onKey, true);
					return () => window.removeEventListener("keydown", onKey, true);
				}, [open]);
				// 打开时把选中的那一行滚进视野（只在打开那一下，之后用户自己滚不打扰）。
				const scrollPending = useRef(false);
				useLayoutEffect(() => {
					if (!open || !scrollPending.current) return;
					const row = panelOf()?.querySelector(".qm-model[aria-checked=\"true\"]");
					if (row === null || row === void 0) return;
					scrollPending.current = false;
					row.scrollIntoView?.({ block: "nearest" });
				});
				// 换了模型（底部的思考强度出现或换样子）：宽高从旧尺寸过渡到新尺寸（浮窗贴着
				// 按钮的那条边不动），换掉的内容随后淡入。
				const currentKey = state.current === null ? "" : `${state.current.provider}/${state.current.model}`;
				useLayoutEffect(() => {
					const panel = panelOf();
					const from = fromSize.current;
					fromSize.current = null;
					if (!open || panel === null || from === null || reduceMotion.matches || typeof panel.animate !== "function") return;
					const to = { width: panel.offsetWidth, height: panel.offsetHeight };
					if (to.width === from.width && to.height === from.height) return;
					const resize = panel.animate([{ width: `${from.width}px`, height: `${from.height}px` }, { width: `${to.width}px`, height: `${to.height}px` }], { duration: 220, easing: "cubic-bezier(.2, .8, .2, 1)" });
					panel.setAttribute("data-resizing", "");
					const done = () => panel.removeAttribute("data-resizing");
					resize.addEventListener("finish", done);
					resize.addEventListener("cancel", done);
					const faded = [...panel.querySelectorAll(".qm-effort")];
					for (const child of faded) child.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 180, delay: 60, easing: "ease-out", fill: "backwards" });
				}, [open, currentKey]);
				const submit = (selection) => {
					setFailure(null);
					select(selection).then((result) => {
						if (result !== void 0 && !result.ok) {
							setFailure(errorText(tm, result.error));
							setRevert((n) => n + 1);
						}
					});
				};
				const chooseModel = (group, model) => {
					if (state.current?.provider === group.id && state.current.model === model.id) return;
					const panel = panelOf();
					if (panel !== null) fromSize.current = { width: panel.offsetWidth, height: panel.offsetHeight };
					submit(selectionFor(group, model, effectiveEffort));
				};
				const chooseEffort = (index) => {
					const stop = stops[index];
					if (state.current === null || stop === void 0 || stop.effort === effectiveEffort) return;
					submit({ provider: state.current.provider, model: state.current.model, ...stop.effort === void 0 ? {} : { reasoningEffort: stop.effort } });
				};
				const shownModel = frozen?.model ?? modelLabel;
				const shownEffort = frozen === null ? effortLabel : frozen.effort;
				// 输入框工具行里的模型按钮：qiao-ui 的 ghost 小按钮（toolbar 26 档），里面是滚动切换的「模型 · 档位」。
				const trigger = h(ui.Button, {
					ref: triggerRef,
					variant: "ghost",
					size: "toolbar",
					className: "qm-trigger",
					"aria-label": teamOn ? `${triggerAria}, ${t("teamOn")}` : triggerAria,
					title: (effortLabel === void 0 ? modelLabel : `${modelLabel} · ${effortLabel}`) + (teamOn ? ` · ${t("teamOn")}` : ""),
					"aria-busy": busy,
					disabled: locked || !available
				}, h(ui.Icons.Sparkle, { className: "qm-trigger-icon" }), h(RollingLabel, { id: `${shownModel}|${shownEffort ?? ""}` }, h("span", { className: "qm-trigger-label" }, shownModel), shownEffort === void 0 ? null : h("span", { className: "qm-trigger-effort" }, shownEffort)), busy ? h(ui.Spinner, { size: 12 }) : h(ui.Icons.ChevronDown, {
					className: "qm-chevron",
					"data-open": open ? "" : void 0
				}));
				const listGroups = groups;
				// 除调试之外只有一个提供方时，不出组名（调试那组总有自己的组名）。
				// 「启用智能体团队协作」：dsh 把它注册在 ModelSelect 声明的子槽位 conversation.input.model.options 里，
				// 子槽位只能有一个声明者，我们的座位不能再声明也渲染不了它（之前重复声明会报 already declared、开关挂不上）。
				// 所以这里自己画开关，走 dsh 同一个服务 remote.agentTeams.setEnabled，文案用 dsh 的 agent-team 命名空间，
				// 规则照 dsh 的 RootTeamModeToggle：会话已用过模型时，停用先弹确认；保存失败写在面板底部。
				const runTeam = (enabled) => {
					setTeamPending(true);
					setFailure(null);
					return setTeam(enabled).then((message) => {
						if (message !== null) setFailure(tTeam("mode.failed", { message }));
						return message;
					}, (error) => {
						const message = error instanceof Error ? error.message : String(error);
						setFailure(tTeam("mode.failed", { message }));
						return message;
					}).finally(() => setTeamPending(false));
				};
				const pickTeam = (enabled) => {
					if (!enabled && modelSelection !== void 0 && modelSelection.lastUsed !== null) {
						close(true);
						setTeamConfirm({ error: null, busy: false });
						return;
					}
					runTeam(enabled);
				};
				const options = teamMode === void 0 || typeof setTeam !== "function" ? null : h("div", { className: "qm-options" }, h("div", { className: "qm-team" },
					h(ui.SwitchField, {
						label: tTeam("mode.label"),
						checked: teamOn,
						disabled: locked || busy || teamPending || modelSelection === void 0,
						onChange: pickTeam
					}),
					h(ui.Tooltip, { content: tTeam("mode.description"), placement: "right" }, h(ui.IconButton, { size: "sm", label: tTeam("mode.infoLabel"), icon: h(ui.Icons.Info), tooltip: false }))));
				const teamDialog = teamConfirm === null ? null : h(ui.ConfirmDialog, {
					open: true,
					title: tTeam("disable.title"),
					confirmText: tTeam("disable.confirm"),
					cancelText: tTeam("disable.cancel"),
					busy: teamConfirm.busy,
					error: teamConfirm.error,
					onCancel: () => setTeamConfirm(null),
					onConfirm: () => {
						setTeamConfirm({ error: null, busy: true });
						return runTeam(false).then((message) => {
							if (message === null) setTeamConfirm(null);
							else setTeamConfirm({ error: tTeam("mode.failed", { message }), busy: false });
						});
					}
				}, h("p", null, tTeam("disable.description")), h("p", null, tTeam("disable.warning")));
				const failureNote = failure === null ? null : h("div", { className: "qm-alert", role: "alert" }, h("span", null, failure));
				const check = h(ui.Icons.Check, { className: "qm-mode-check" });
				const list = h(react.Fragment, null, h("div", { className: "qm-section" }, tm("menu.model")), state.status === "loading" && groups.length === 0 ? h("div", { className: "qm-note", role: "status" }, tm("status.loading")) : null, state.error !== null && state.status === "error" && failure === null ? h("div", { className: "qm-alert", role: "alert" }, h("span", null, tm("error.action", { message: state.error })), h(ui.Link, { className: "qm-retry", onClick: load }, tm("retry"))) : null, state.failures.map((item) => h("div", {
						key: item.id,
						className: "qm-alert",
						"data-tone": "warning"
					}, h("span", null, tm("warning.groupLoad", {
						name: item.name,
						message: item.message
					})), h(ui.Link, { className: "qm-retry", onClick: load }, tm("retry")))), h("div", {
						className: "qm-models",
						role: "group",
						"aria-label": tm("menu.model")
					}, listGroups.map((group) => h(react.Fragment, { key: group.id },
						group.id === DEBUG_PROVIDER ? h("div", { className: "qm-group" }, t("debugGroup")) : h("div", { className: "qm-group qm-provider" }, group.name), group.models.map((model) => {
						const selected = state.current?.provider === group.id && state.current.model === model.id;
						const pending = state.pending?.provider === group.id && state.pending.model === model.id && !selected;
						return h("button", {
							key: model.id,
							type: "button",
							className: "qm-model",
							role: "menuitemradio",
							"aria-checked": selected,
							title: model.name,
							disabled: busy,
							onClick: () => chooseModel(group, model)
						}, h("span", { className: "qm-model-name" }, model.name), pending ? h("span", { className: "qm-pending" }, h(ui.Spinner, { size: 12 })) : null);
					})))), state.status === "ready" && listGroups.every((group) => group.models.length === 0) ? h("div", { className: "qm-note", role: "status" }, tm("empty.models")) : null);
				// 列表的底部（固定不滚）：思考强度、会话选项、保存失败。
				const foot = currentModel === void 0 ? null : h(react.Fragment, null, h(EffortBlock, {
					key: `${state.current.provider}/${state.current.model}`,
					t,
					revert,
					stops,
					stopIndex,
					disabled: busy,
					effortLabel,
					onCommit: chooseEffort
				}), options, failureNote);
				// 浮窗是 qiao-ui 的 Dropdown 面板（只有 content、没有菜单项：role=dialog，打开时焦点进去，点外面、Esc 关，往上弹、放不下翻下面）：
				// 列表放 content（中间滚），思考强度放 footer（底部固定）。
				// 按钮在右半边就贴右边（挨着发送键，不随名字长短跳）。
				const toRight = () => {
					const rect = triggerRef.current?.getBoundingClientRect();
					return rect !== void 0 && rect.left + rect.width / 2 > window.innerWidth / 2;
				};
				// 一个模型都还没有：按钮直接去「设置 → 自定义模型」，不开一个空面板。
				if (available && !open && state.status === "ready" && groups.every((group) => group.models.length === 0)) {
					return h("div", { className: "qm-root" }, h(ui.Button, {
						variant: "primary",
						size: "toolbar",
						disabled: locked,
						onClick: () => {
							if (!openModelsPage()) show();
						}
					}, t("addModel")));
				}
				return h("div", { className: "qm-root" }, h(ui.Dropdown, {
					open,
					onOpenChange: (next) => {
						if (next) show();
						else close(viaEscape.current);
					},
					side: "top",
					placement: open && toRight() ? "end" : "start",
					maxHeight: 440,
					className: "qm-panel",
					"aria-label": tm("menu.aria"),
					trigger,
					// 还没读到模型（没有底部）时，会话选项和失败提示放在列表下面。
					content: h("div", { ref: bodyRef, className: "qm-body" }, list, foot === null ? options : null, foot === null ? failureNote : null),
					footer: foot
				}), teamDialog);
			};
		}
		/**
		 * 思考强度一栏：标题写当前档位；拖动中和吸附动画里写把手所在的档位，落定后回到目录里的值（没选过档位时是「默认」）。
		 */
		function EffortBlock({ t, stops, stopIndex, revert, disabled, effortLabel, onCommit }) {
			const [dragging, setDragging] = useState(false);
			const [preview, setPreview] = useState(null);
			const onShown = useCallback((index, held) => {
				setPreview(held || index !== stopIndex ? index : null);
			}, [stopIndex]);
			const shownLabel = stops.length === 0 ? null : preview === null ? effortLabel : stops[preview]?.label ?? effortLabel;
			return h("div", {
				className: "qm-effort",
				"data-dragging": dragging ? "" : void 0,
				onPointerDown: () => setDragging(true),
				onPointerUp: () => setDragging(false),
				onPointerCancel: () => setDragging(false),
				onLostPointerCapture: () => setDragging(false)
			}, h("div", { className: "qm-effort-head" }, h("span", { className: "qm-effort-label" }, t("effort")), shownLabel === null ? null : h("span", { className: "qm-effort-value" }, shownLabel)), stops.length === 0 ? h("div", { className: "qm-note" }, t("noEffort")) : h(EffortSlider, {
				stops,
				index: stopIndex,
				revert,
				disabled,
				label: t("effortAria", { level: shownLabel ?? "" }),
				onCommit,
				onShown
			}));
		}
		//#endregion
		/**
		 * Required services: the locale runtime and the slot registry; modelDirectories comes from ui-model-selection.
		 * `directoryFor` runs with the caller's context and reads `ctx.remote.session` (ModelDirectoryResolver's own
		 * inject is sessions, remote, remote.session), so this plugin injects the same three.
		 */
		const inject = ["locale", "slots", "sessions", "remote", "remote.session"];
		/**
		 * 往 `conversation.input.model` 注册一个 priority -1 的座位：single 槽位里 priority 最低的那条渲染，原来的
		 * ModelSelect 留在原处但不显示（/model 命令照常用它的目录）。注入面与 ModelSelect 相同。
		 * @param ctx - client cordis context.
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-model: dictionaries");
			installCss();
			const tm = ctx.locale.bind(MODEL_NS);
			/** 打开设置里的「自定义模型」；没有设置壳、没登记这一页时回 false。 */
			const openModelsPage = () => {
				if (!ctx.slots.entries("settings.section").some((entry) => entry.options?.id === "qiao-custom-models")) return false;
				const shell = ctx.slots.entries("sidebar.settings").find((entry) => typeof entry.store?.create === "function")?.store.create();
				if (typeof shell?.actions?.openSection !== "function") return false;
				shell.actions.openSection("qiao-custom-models");
				return true;
			};
			const Seat = createModelSeat(tm, ctx.locale.bind("agent-team"), openModelsPage);
			// 团队协作开关用的服务；没装 dsh-agent-team 时没有，座位就不画开关（projection agentTeam 也会是 undefined）。
			let setTeamEnabled = null;
			ctx.inject(["remote", "remote.agentTeams"], (scope) => {
				setTeamEnabled = async (sessionId, enabled) => {
					const response = await scope.remote.agentTeams.setEnabled(sessionId, enabled);
					return response.ok ? null : response.error.message;
				};
				return () => {
					setTeamEnabled = null;
				};
			});
			ctx.inject(["slots", "modelDirectories"], (scope) => {
				const models = scope.modelDirectories;
				const sessions = scope.sessions;
				scope.slots.inject("conversation.input.model", () => scope.slots.register({
					name: "conversation.input.model",
					priority: -1,
					locale: NS,
					// 不声明子槽位：conversation.input.model.options 由 ModelSelect 声明，子槽位只能有一个声明者（见座位里的团队开关）。
					inject: (sessionId) => {
						const directory = models.directoryFor(sessionId);
						const available = sessions.subagentAddress(sessionId) === void 0;
						return {
							available,
							directory: directory.store,
							load: () => {
								if (available) directory.load().catch(() => {});
							},
							select: (selection) => available ? directory.select(selection) : Promise.resolve(void 0),
							setTeam: (enabled) => setTeamEnabled === null ? Promise.resolve("unavailable") : setTeamEnabled(sessionId, enabled)
						};
					}
				}, Seat));
			});
		}
		exports.apply = apply;
		exports.inject = inject;
		exports.effortStops = effortStops;
		exports.selectionFor = selectionFor;
		exports.orderProviders = orderProviders;
		exports.isCustomProvider = isCustomProvider;
		exports.modelTitle = modelTitle;
		return module.exports;
	}
});
