/*
 * qiao-ui 移动端：聊天。照着电脑上的 Agent 对话页（qiao dsh-qiao-chat 的 qac-*、qiao-ui .qu-composer / .qu-bubble /
 * .qu-activity-*）做手机尺寸，换掉手机 App 里 chat.css 手写的那一套。
 *
 *   Composer        输入框：灰色实心、圆角 --qu-r-2xl；随字长高（有上限）；左边「＋」、右边麦克风，有字时换成发送，在答时换成停止；
 *                   上面放附件条 / 引用 / 编辑；suggestion 是卡上面的「下一句猜测」灰块，点了填进输入框；一行放不下、上面有东西时字在上、按钮在下
 *   ComposerDraft   输入框上面的一条：引用（左边主色竖线）/ 正在编辑，右边 ×
 *   ChatMessage     一条消息（也叫 MessageRow）：助手「头像 + 名字 + 时间」一行，下面细边淡底气泡（左上角收尖）；
 *                   用户主色气泡靠右（右上角收尖）；附件、操作、发送中 / 失败重试；长按菜单
 *   ThinkingRow     「正在思考」：小头像 + 细边胶囊里三个跳动的点
 *   ToolRunGroup    「执行工具 N 次」/「正在执行中」一行，点开是挂在左侧细竖线下的步骤（状态圈：完成勾、进行中空心圈、出错提醒）
 *   ToolStep        ToolRunGroup 里的一步（也是 ToolRunGroup.Step），有 detail 时点开
 *   CodeBlock       手机尺寸的代码块：就是桌面 CodeBlock（同一份逻辑），头部一直在（文件名 / 语言 / 「代码」），
 *                   复制换成手机按钮；file 显示成文件标签，diff 按行着色 + 增删数
 *
 * 另外：Uploader layout="strip"（form.js，一排横滑的缩略图 / 文件块）、toast 的 anchor（feedback.js，贴着输入框上面）、
 * JumpToLatest（nav.js，圆角方形的「跳到最新」）。说明见 design/mobile/api-chat.md。
 */
(function (root) {
	"use strict";

	root.qiaoMobileModule("chat", (env) => {
		const { React, h, I, c, ui, useT, useKeyboard, haptic } = env;
		const { useState, useEffect, useLayoutEffect, useRef, Fragment } = React;
		const cx = I.cx;
		const flag = I.flag;

		env.ui.addDicts({
			zh: {
				"m.chat.placeholder": "发消息",
				"m.chat.send": "发送",
				"m.chat.stop": "停止",
				"m.chat.add": "添加",
				"m.chat.mic": "语音输入",
				"m.chat.suggestUse": "填入：{text}",
				"m.chat.quoteRemove": "不引用了",
				"m.chat.editCancel": "不编辑了",
				"m.chat.editing": "编辑消息",
				"m.chat.thinking": "正在思考",
				"m.chat.toolsRunning": "正在执行中",
				"m.chat.toolsDone": "执行工具 {n} 次",
				"m.chat.done": "已完成",
				"m.chat.seconds": "{n} 秒",
				"m.chat.sending": "正在发送",
				"m.chat.failed": "没发出去",
				"m.chat.retry": "重发",
				"m.chat.code": "代码",
				"m.chat.copy": "复制",
				"m.chat.copied": "已复制",
				"m.chat.copyFailed": "复制失败",
				"m.chat.expand": "展开",
				"m.chat.collapse": "收起",
				"m.chat.state.running": "进行中",
				"m.chat.state.done": "完成",
				"m.chat.state.error": "出错",
				"m.chat.state.stopped": "已停止",
				"m.chat.mentions": "提到谁"
			},
			en: {
				"m.chat.mentions": "Mention",
				"m.chat.placeholder": "Message",
				"m.chat.send": "Send",
				"m.chat.stop": "Stop",
				"m.chat.add": "Add",
				"m.chat.mic": "Voice input",
				"m.chat.suggestUse": "Use: {text}",
				"m.chat.quoteRemove": "Remove quote",
				"m.chat.editCancel": "Cancel edit",
				"m.chat.editing": "Editing message",
				"m.chat.thinking": "Thinking",
				"m.chat.toolsRunning": "Working",
				"m.chat.toolsDone": "Ran {n} tools",
				"m.chat.done": "Done",
				"m.chat.seconds": "{n}s",
				"m.chat.sending": "Sending",
				"m.chat.failed": "Not sent",
				"m.chat.retry": "Resend",
				"m.chat.code": "Code",
				"m.chat.copy": "Copy",
				"m.chat.copied": "Copied",
				"m.chat.copyFailed": "Copy failed",
				"m.chat.expand": "Expand",
				"m.chat.collapse": "Collapse",
				"m.chat.state.running": "Running",
				"m.chat.state.done": "Done",
				"m.chat.state.error": "Error",
				"m.chat.state.stopped": "Stopped"
			}
		});

		/* ------------------------------------------------------------ 小工具 */

		/** 图标一律用组件库的 ui.Icons（桌面、移动同一份），这里只按像素给大小。 */
		const Ic = ui.Icons;
		const ic = (Comp, size, extra) => h(Comp, Object.assign({ width: size, height: size }, extra));

		/** 两份 props 的事件合起来（同名的 on* 都调，先 a 后 b），其余以 b 为准。 */
		function mergeHandlers(a, b) {
			const out = Object.assign({}, a, b);
			for (const k in a) {
				if (/^on[A-Z]/.test(k) && typeof a[k] === "function" && typeof b[k] === "function") {
					const fa = a[k];
					const fb = b[k];
					out[k] = (e) => {
						fa(e);
						fb(e);
					};
				}
			}
			return out;
		}

		/** 下一句猜测展开 / 收回的时长（同 chat.css .qum-composer-guess 的 transition）。 */
		const GUESS_MS = 240;
		/** 有没有要画的东西（null / false / "" / 空数组都算没有）。 */
		function present(node) {
			if (node == null || node === false || node === "") return false;
			if (Array.isArray(node)) return node.some(present);
			return true;
		}
		/** avatar：元素原样用；字符串 / 没给但有 name 时画一个 24 的 Avatar（首字）。 */
		function avatarNode(avatar, name, size) {
			if (avatar === false || avatar === null) return null;
			if (React.isValidElement(avatar)) return avatar;
			const label = typeof avatar === "string" ? avatar : name;
			if (!label) return null;
			return h(c.Avatar, { name: label, size: size || 24 });
		}

		/* ------------------------------------------------------------ Composer */

		/** 输入框的一行（字的行高 20 + 上下 8 = 36，和按钮一样高）：量不到计算样式时按它算。 */
		const LINE = 20;
		const PAD_Y = 16;

		/**
		 * @ 提到谁（Composer 的 mentions）。焦点一直留在输入框里：光标前面是「触发字符 + 一段不带空格的字」时，输入卡上面出一个列表，
		 * ↑ / ↓ 换高亮、回车 / Tab 选、Esc 收起（textarea 的 aria-activedescendant 指着高亮项）；手指点列表项也不让输入框失焦（键盘不收）。
		 * 选了：把「@字」换成 onPick 的返回值（字符串），没返回就是「@名字」，后面补一个空格，光标放在后面；onPick 返回 false 只收起不插入。
		 *   mentions: { items: [{ key, label, desc, avatar, keywords, disabled }], trigger = "@", filter(item, query), onPick(item, query), max = 6, label }
		 */
		function useMentions(cfg, area, text, setVal) {
			const t = useT();
			const [q, setQ] = useState(null); // { start, query }
			const [active, setActive] = useState(0);
			const dismissed = useRef(-1);
			const caretNext = useRef(null);
			const uid = (React.useId ? React.useId() : "qum-men").replace(/:/g, "");
			const trig = (cfg && cfg.trigger) || "@";
			// 「@」也认全角「＠」（中文输入法打出来的）
			const trigs = trig === "@" ? ["@", "＠"] : [trig];
			const find = (str, pos) => {
				const before = str.slice(0, pos);
				let at = -1;
				let len = 0;
				for (const tg of trigs) {
					const i = before.lastIndexOf(tg);
					if (i > at) {
						at = i;
						len = tg.length;
					}
				}
				if (at < 0) return null;
				// 前面紧挨着英文字母 / 数字 / 邮箱、网址里的符号时不算（a@b.com、x.com/@name、?a=@b）；中文、空格、中文标点后面都算（「你好@小巧」）
				if (at > 0 && /[A-Za-z0-9_.+\-\/:=&%?#]/.test(before[at - 1])) return null;
				const query = before.slice(at + len);
				if (/\s/.test(query) || query.length > 40) return null;
				return { start: at, len, query };
			};
			const sync = (el) => {
				if (!cfg || !el) return;
				const pos = el.selectionStart == null ? el.value.length : el.selectionStart;
				const m = el.selectionStart !== el.selectionEnd ? null : find(el.value, pos);
				if (m && m.start === dismissed.current) return setQ(null);
				if (!m) dismissed.current = -1;
				setQ((p) => (p && m && p.start === m.start && p.query === m.query ? p : m));
			};
			// 光标挪到插入的字后面（值更新、重画之后）
			useLayoutEffect(() => {
				const el = area.current;
				if (caretNext.current == null || !el) return;
				const at = caretNext.current;
				caretNext.current = null;
				try {
					el.setSelectionRange(at, at);
				} catch (e) {
					/* 不支持就算了 */
				}
			});
			const all = cfg && Array.isArray(cfg.items) ? cfg.items.filter(Boolean) : [];
			const ql = q ? q.query.toLowerCase() : "";
			const match = (it) => (cfg.filter ? cfg.filter(it, q.query) : [it.label].concat(it.keywords || []).some((s) => typeof s === "string" && s.toLowerCase().indexOf(ql) >= 0));
			const found = cfg && q ? all.filter(match).slice(0, cfg.max || 6) : [];
			const open = found.length > 0;
			const cur = Math.min(active, Math.max(0, found.length - 1));
			useEffect(() => setActive(0), [q && q.start, q && q.query]); // eslint-disable-line
			// Esc / 返回键：这个 @ 不再弹（删掉重打才弹）；失焦只是先藏起来，回来接着打照样弹
			const close = () => {
				if (q) dismissed.current = q.start;
				setQ(null);
			};
			const hide = () => setQ(null);
			// 安卓 / 鸿蒙的返回键（qiao:back）先收列表，不退页面
			env.useBack(open, () => {
				close();
				return true;
			});
			const pick = (it) => {
				if (!it || it.disabled || !q) return;
				const el = area.current;
				const end = q.start + q.len + q.query.length;
				const out = cfg.onPick ? cfg.onPick(it, q.query) : undefined;
				if (out === false) return close();
				const token = typeof out === "string" ? out : trig + (typeof it.label === "string" ? it.label : "");
				const rest = text.slice(end);
				const glue = rest.charAt(0) === " " ? "" : " ";
				caretNext.current = q.start + token.length + 1;
				dismissed.current = -1;
				setQ(null);
				setVal(text.slice(0, q.start) + token + glue + rest);
				haptic("select");
				if (el && document.activeElement !== el && el.focus) el.focus({ preventScroll: true });
			};
			const onKeyDown = (e) => {
				if (!open || I.composing(e)) return false;
				if (e.key === "ArrowDown" || e.key === "ArrowUp") {
					e.preventDefault();
					const d = e.key === "ArrowDown" ? 1 : -1;
					setActive((cur + d + found.length) % found.length);
					return true;
				}
				if (e.key === "Enter" || e.key === "Tab") {
					e.preventDefault();
					pick(found[cur]);
					return true;
				}
				if (e.key === "Escape") {
					e.preventDefault(); // 返回键栈看到 defaultPrevented 就不再关页面 / 弹层
					close();
					return true;
				}
				return false;
			};
			const listId = uid + "-list";
			const optId = (i) => uid + "-opt-" + i;
			const keep = (e) => e.preventDefault(); // 按在列表上不让输入框失焦（键盘不收）
			const list = open
				? h(
						"div",
						{ id: listId, className: "qum-mention", role: "listbox", "aria-label": cfg.label || t("m.chat.mentions"), onMouseDown: keep },
						found.map((it, i) =>
							h(
								"div",
								{
									key: it.key != null ? it.key : i,
									id: optId(i),
									role: "option",
									"aria-selected": i === cur,
									"aria-disabled": it.disabled || undefined,
									className: "qum-mention-item",
									onMouseDown: keep,
									onClick: () => pick(it)
								},
								it.avatar ? h("span", { className: "qum-mention-avatar" }, it.avatar) : null,
								h("span", { className: "qum-mention-text" }, h("span", { className: "qum-mention-label" }, it.label), present(it.desc) ? h("span", { className: "qum-mention-desc" }, it.desc) : null)
							)
						)
				  )
				: null;
			return { open, list, listId, activeId: open ? optId(cur) : undefined, sync, close, hide, onKeyDown };
		}

		/**
		 * 输入框（外形同桌面 .qu-composer 的圆角，手机上缺省灰色实心、无边框无投影；variant="float" 是白底 + 细边 + 柔和投影，
		 * 贴底时那一块不铺底色，和 TabBar variant="float" 配对）。只管外形、长高、按钮切换和回车；
		 * 附件、引用这些放进 top，选文件、录音由页面做（onAdd / onMic）。
		 * showSend：没字时也显示发送钮（灰着、点不了），不让位给麦克风以外的空位；有 right / onMic 时仍先显示它们。
		 */
		function Composer(props) {
			const {
				value,
				defaultValue = "",
				onValueChange,
				onSubmit,
				onStop,
				busy,
				sendable,
				showSend,
				disabled,
				readOnly,
				enterSends = false,
				placeholder,
				left,
				onAdd,
				right,
				onMic,
				top,
				above,
				suggestion,
				onAcceptSuggestion,
				mentions,
				layout = "auto",
				maxHeight = 160,
				blurOnSubmit = true,
				dock,
				variant,
				autoFocus,
				inputRef,
				cardRef,
				onFocus,
				onBlur,
				onKeyDown,
				maxLength,
				enterKeyHint,
				sendLabel,
				stopLabel,
				addLabel,
				micLabel,
				className,
				style
			} = props;
			const t = useT();
			const [val, setVal] = I.useControllable(value, defaultValue, onValueChange);
			const text = val == null ? "" : String(val);
			const area = useRef(null);
			const [rootEl, setRootEl] = useState(null);
			const [multi, setMulti] = useState(false);
			const kb = useKeyboard();
			const hasTop = present(top);
			const locked = !!disabled || !!readOnly;
			const canSend = !locked && (sendable != null ? !!sendable : text.trim() !== "");
			const stopping = !!busy && typeof onStop === "function";
			const stacked = layout === "stacked" || (layout === "auto" && (hasTop || multi));
			const men = useMentions(mentions && !locked ? mentions : null, area, text, setVal);

			const setArea = (el) => {
				area.current = el;
				I.setRef(inputRef, el);
			};
			// 随字长高：空着回到一行（不量，省一次强制排版）；超过 maxHeight 后里面滚
			const grow = () => {
				const el = area.current;
				if (!el) return;
				if (el.value === "") {
					el.style.height = "";
					el.style.overflowY = "";
					setMulti(false);
					return;
				}
				el.style.height = "auto";
				const sh = el.scrollHeight;
				el.style.height = Math.min(sh, maxHeight) + "px";
				el.style.overflowY = sh > maxHeight ? "auto" : "hidden";
				let line = LINE;
				let pad = PAD_Y;
				if (typeof getComputedStyle === "function") {
					try {
						const cs = getComputedStyle(el);
						line = parseFloat(cs.lineHeight) || LINE;
						pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
					} catch (e) {
						/* 量不到就按默认 */
					}
				}
				// 一行放不下就把字挪到上面整行；回到一行要等清空（字在上面时更宽，按宽度判断会来回跳）
				if (sh > line + pad + line / 2 || el.value.indexOf("\n") >= 0) setMulti(true);
			};
			useLayoutEffect(grow, [text, maxHeight, stacked]);
			// dock 放在 Page 的 bottom 里：给底栏打上 data-flush，让出它自己的内边距和细线（不靠 :has，老安卓 WebView 不认）
			useLayoutEffect(() => {
				const bar = dock && rootEl && rootEl.parentElement && rootEl.parentElement.closest ? rootEl.parentElement.closest(".qum-page-bottom") : null;
				if (!bar) return undefined;
				bar.setAttribute("data-flush", "");
				return () => bar.removeAttribute("data-flush");
			}, [dock, rootEl]);
			useEffect(() => {
				if (autoFocus && area.current && area.current.focus) area.current.focus({ preventScroll: true });
			}, []); // eslint-disable-line

			const letGo = () => {
				const el = area.current;
				if (blurOnSubmit && el && el.blur) el.blur();
			};
			const submit = () => {
				if (!canSend || stopping) return false;
				const out = onSubmit ? onSubmit(text.trim()) : undefined;
				if (out === false) return false;
				setVal("");
				letGo();
				haptic("light");
				return true;
			};
			const stop = () => {
				if (!stopping) return;
				onStop();
				letGo();
			};
			// 按发送 / 停止时不先让输入框失焦（失焦会先收键盘、页面跳一下，手指就点空了）
			const keep = (e) => {
				if (e && e.preventDefault) e.preventDefault();
			};

			const leftNode =
				left !== undefined
					? left
					: onAdd
					? h(ui.Button, { variant: "secondary", className: "qum-composer-btn", "data-role": "add", "aria-label": addLabel || t("m.chat.add"), title: addLabel || t("m.chat.add"), disabled: disabled || undefined, onClick: onAdd, icon: ic(Ic.Plus, 20) })
					: null;
			let action = "none";
			let rightNode = null;
			if (stopping) {
				action = "stop";
				rightNode = h(ui.Button, { variant: "primary", className: "qum-composer-send", "data-role": "stop", "aria-label": stopLabel || t("m.chat.stop"), title: stopLabel || t("m.chat.stop"), onPointerDown: keep, onMouseDown: keep, onClick: stop, icon: ic(Ic.StopFill, 18) });
			} else if (canSend) {
				action = "send";
				rightNode = h(ui.Button, { variant: "primary", className: "qum-composer-send", "data-role": "send", "aria-label": sendLabel || t("m.chat.send"), title: sendLabel || t("m.chat.send"), onPointerDown: keep, onMouseDown: keep, onClick: submit, icon: ic(Ic.ArrowUp, 20, { strokeWidth: 1.9 }) });
			} else if (right !== undefined && right !== null && right !== false) {
				action = "right";
				rightNode = right;
			} else if (onMic && !readOnly) {
				action = "mic";
				rightNode = h(ui.Button, { variant: "secondary", className: "qum-composer-btn", "data-role": "mic", "aria-label": micLabel || t("m.chat.mic"), title: micLabel || t("m.chat.mic"), disabled: disabled || undefined, onClick: onMic, icon: ic(Ic.Mic, 20) });
			} else if (showSend && !readOnly) {
				// showSend（用户 12-04「发送按钮默认显示」）：没字、没有 right / 麦克风时发送钮也在、点不了；
				// 样子是和 ＋ 一样的白色立体钮、灰箭头（用户 12-04「发送按钮没有加号按钮立体」：primary 禁用是 45% 透明，一块平的浅色），有字后换成主色
				action = "send-idle";
				rightNode = h(ui.Button, { variant: "secondary", className: "qum-composer-send", "data-role": "send", "data-idle": "", "aria-label": sendLabel || t("m.chat.send"), title: sendLabel || t("m.chat.send"), disabled: true, icon: ic(Ic.ArrowUp, 20, { strokeWidth: 1.9 }) });
			}

			// 下一句的猜测：输入框空着、上面没东西时，卡上面一个胶囊；点了填进输入框（不直接发）。
			// 占位置（不浮在别的东西上面，用户 12-05「叠在任务栏上方，还是换成原来那样」），出现 / 收起时高度从 0 展开、收回，
			// 外面量的输入框高度跟着一帧帧变，消息列表平滑让出 / 收回（不是一下跳）。外框一直在（空着高 0），这样出现时也有过渡；
			// 收起时留着最后那句字到动画完。
			const showGuess = typeof suggestion === "string" && suggestion.trim() !== "" && text === "" && !hasTop && !locked && !busy && !men.open;
			const [keptGuess, setKeptGuess] = useState(null);
			useEffect(() => {
				if (showGuess) {
					setKeptGuess(suggestion);
					return undefined;
				}
				const id = setTimeout(() => setKeptGuess(null), GUESS_MS + 60);
				return () => clearTimeout(id);
			}, [showGuess, suggestion]);
			const guessText = showGuess ? suggestion : keptGuess;
			const guess = h(
				"div",
				{ className: "qum-composer-guess", "data-open": flag(showGuess), "aria-hidden": showGuess ? undefined : true, inert: showGuess ? undefined : "" },
				h(
					"div",
					{ className: "qum-composer-guess-clip" },
					guessText !== null
						? h(
								"div",
								{ className: "qum-composer-guess-pad" },
								h(
									"button",
									{
										type: "button",
										className: "qum-composer-suggest",
										tabIndex: showGuess ? undefined : -1,
										"aria-label": t("m.chat.suggestUse", { text: guessText }),
										onMouseDown: keep,
										onClick: () => {
											if (!showGuess) return;
											setVal(guessText);
											if (onAcceptSuggestion) onAcceptSuggestion(guessText);
											// 在点按里同步聚焦：iOS 只在用户手势里弹键盘
											const el = area.current;
											if (el && el.focus) el.focus({ preventScroll: true });
										}
									},
									h("span", { className: "qum-composer-suggest-spark", "aria-hidden": true }, ic(Ic.Sparkle, 14)),
									h("span", { className: "qum-composer-suggest-text" }, guessText)
								)
						  )
						: null
				)
			);
			// above：猜测和输入卡之间的一块（Bot 聊天的任务条、提示横幅）；猜测在它上面，不夹在中间（用户 12-05）
			const aboveNode = present(above) ? h("div", { className: "qum-composer-above" }, above) : null;
			return h(
				"div",
				{
					ref: setRootEl,
					className: cx("qum-composer", className),
					style: dock ? Object.assign({ "--qum-kb": kb.height + "px" }, style) : style,
					"data-layout": stacked ? "stacked" : "inline",
					"data-action": action,
					"data-dock": flag(dock),
					"data-variant": variant === "float" ? "float" : undefined,
					"data-kb": flag(dock && kb.open),
					"data-disabled": flag(disabled),
					"data-readonly": flag(readOnly),
					"data-busy": flag(busy),
					"data-mentions": flag(men.open)
				},
				guess,
				aboveNode,
				men.list,
				h(
					"div",
					{ className: "qum-composer-card", ref: cardRef },
					hasTop ? h("div", { className: "qum-composer-top" }, top) : null,
					leftNode ? h("div", { className: "qum-composer-left" }, leftNode) : null,
					h("textarea", {
						ref: setArea,
						className: "qum-composer-input",
						rows: 1,
						value: text,
						placeholder: placeholder != null ? placeholder : t("m.chat.placeholder"),
						"aria-label": typeof placeholder === "string" && placeholder ? placeholder : t("m.chat.placeholder"),
						disabled: disabled || undefined,
						readOnly: readOnly || undefined,
						maxLength,
						enterKeyHint: enterKeyHint || (enterSends ? "send" : "enter"),
						"aria-autocomplete": mentions ? "list" : undefined,
						"aria-controls": men.open ? men.listId : undefined,
						"aria-activedescendant": men.open ? men.activeId : undefined,
						onChange: (e) => {
							setVal(e.target.value);
							men.sync(e.target);
						},
						onSelect: (e) => men.sync(e.target),
						onFocus,
						onBlur: (e) => {
							men.hide();
							if (onBlur) onBlur(e);
						},
						onKeyDown: (e) => {
							if (men.onKeyDown(e)) return;
							if (onKeyDown) onKeyDown(e);
							if (e.defaultPrevented || e.key !== "Enter" || I.composing(e)) return;
							// ⌘ / Ctrl + 回车总是发送（外接键盘）；enterSends 时回车发送、Shift + 回车换行
							const send = e.metaKey || e.ctrlKey || (enterSends && !e.shiftKey && !e.altKey);
							if (!send) return;
							e.preventDefault();
							// 在答（右边是停止）时键盘也不发
							if (!stopping) submit();
						}
					}),
					rightNode ? h("div", { className: "qum-composer-right" }, rightNode) : null
				)
			);
		}

		/** 输入框上面的一条：kind="quote"（引用，左边主色竖线）| "edit"（正在编辑，前面一支笔）。onClose 给了才有 ×。 */
		function ComposerDraft(props) {
			const { kind = "quote", children, onClose, closeLabel, className, style } = props;
			const t = useT();
			const edit = kind === "edit";
			return h(
				"div",
				{ className: cx("qum-composer-draft", className), style, "data-kind": edit ? "edit" : "quote" },
				edit ? h("span", { className: "qum-composer-draft-icon" }, ic(Ic.Edit, 16)) : null,
				h("span", { className: "qum-composer-draft-text" }, children != null ? children : edit ? t("m.chat.editing") : null),
				onClose
					? h(
							"button",
							{ type: "button", className: "qum-composer-draft-close", "aria-label": closeLabel || t(edit ? "m.chat.editCancel" : "m.chat.quoteRemove"), onClick: onClose },
							ic(Ic.Close, 16)
					  )
					: null
			);
		}

		/* ------------------------------------------------------------ ChatMessage */

		/**
		 * 一条消息。side: "assistant"（默认，也认 "bot"）| "user"。
		 * 内容：children，或 text（按 Markdown 画，streaming 时未闭合的代码块照样显示）。bubble=false 时内容不包气泡（卡片、文件）。
		 */
		function ChatMessage(props) {
			const {
				side = "assistant",
				avatar,
				name,
				time,
				meta,
				continued,
				children,
				text,
				streaming,
				markdownProps,
				bubble = true,
				tone,
				quote,
				attachments,
				actions,
				status,
				onRetry,
				retryLabel,
				statusText,
				bubbleProps,
				menu,
				onMenuAction,
				onLongPress,
				className,
				style,
				id
			} = props;
			const t = useT();
			const user = side === "user";
			const lp = env.useLongPress((pt) => onLongPress && onLongPress(pt));
			// Markdown 里的代码块换成手机尺寸的 CodeBlock（markdownProps.renderCode 可以再换）
			const content = text != null ? h(ui.Markdown, Object.assign({ text, streaming, renderCode: (p) => h(CodeBlock, { code: p.code, language: p.language }) }, markdownProps)) : children;
			const inner = h(Fragment, null, present(quote) ? h("div", { className: "qum-msg-quote" }, quote) : null, content);
			let body = null;
			if (bubble && (present(content) || present(quote))) {
				// bubbleProps：原样放到气泡元素上（data-*、className、事件），App 靠它给气泡打记号（长按选字找 [data-row]）
				const bp = bubbleProps || {};
				const own = Object.assign({}, bp, { className: cx("qum-msg-bubble", bp.className) });
				body =
					menu && menu.length
						? h(c.LongPressMenu, { actions: menu, onAction: onMenuAction, className: own.className, style: bp.style, rootProps: own }, inner)
						: h("div", onLongPress ? mergeHandlers(own, lp) : own, inner);
			} else if (!bubble) body = h("div", { className: "qum-msg-plain" }, inner);
			const head =
				!user && !continued
					? h(
							"div",
							{ className: "qum-msg-head" },
							avatarNode(avatar, name, 24),
							name ? h("span", { className: "qum-msg-name" }, name) : null,
							time ? h("span", { className: "qum-msg-time" }, time) : null,
							meta || null
					  )
					: null;
			const st =
				status === "sending"
					? h("div", { className: "qum-msg-status", "data-status": "sending" }, h(c.Spinner, { size: 14, label: t("m.chat.sending") }), h("span", null, present(statusText) ? statusText : t("m.chat.sending")))
					: status === "failed"
					? h(
							"div",
							{ className: "qum-msg-status", "data-status": "failed", role: "alert" },
							h(ui.Icons.Warn, { width: 16, height: 16 }),
							h("span", null, present(statusText) ? statusText : t("m.chat.failed")),
							onRetry ? h("button", { type: "button", className: "qum-msg-retry", onClick: onRetry }, retryLabel || t("m.chat.retry")) : null
					  )
					: null;
			return h(
				"div",
				{
					className: cx("qum-msg", className),
					style,
					id,
					"data-side": user ? "user" : "assistant",
					"data-tone": user ? (tone === "primary" ? "primary" : "fill") : undefined,
					"data-cont": flag(continued),
					"data-status": status || undefined
				},
				head,
				h(
					"div",
					{ className: "qum-msg-main" },
					body,
					present(attachments) ? h("div", { className: "qum-msg-atts" }, attachments) : null,
					st,
					present(actions) ? h("div", { className: "qum-msg-actions" }, actions) : null
				)
			);
		}

		/** 放进按钮里的头像：只当图（包一层 span，读屏不念、不接点按；头像自己的 onClick 去掉，不出嵌套按钮）。 */
		function quietAvatar(av) {
			if (!av) return null;
			const el = React.isValidElement(av) && av.props && av.props.onClick ? React.cloneElement(av, { onClick: undefined }) : av;
			return h("span", { className: "qum-thinking-av", "aria-hidden": true }, el);
		}

		/**
		 * 「正在思考」：小头像 + 细边胶囊（同助手气泡，左上角收尖）里三个跳动的点和一句话。
		 * onClick：整行是一颗按钮（点了看在做什么、展开过程）；读屏照样会播报（aria-live）。
		 */
		function ThinkingRow(props) {
			const { avatar, name, label, children, onClick, className, style } = props;
			const t = useT();
			const text = children != null ? children : label != null ? label : t("m.chat.thinking");
			return h(
				onClick ? "button" : "div",
				onClick
					? { type: "button", className: cx("qum-thinking", className), style, "aria-live": "polite", "data-clickable": "", onClick }
					: { className: cx("qum-thinking", className), style, role: "status" },
				onClick ? quietAvatar(avatarNode(avatar, name, 24)) : avatarNode(avatar, name, 24),
				h(
					"span",
					{ className: "qum-thinking-pill" },
					h("span", { className: "qum-dots", "aria-hidden": true }, h("i"), h("i"), h("i")),
					present(text) ? h("span", { className: "qum-thinking-text" }, text) : null
				)
			);
		}

		/* ------------------------------------------------------------ ToolRunGroup */

		/**
		 * 组头的那句话：在跑 → 「正在执行中 · 5 秒 · npm test」；跑完 → 「执行工具 N 次」（没有工具时「已完成」）。
		 */
		function toolRunSummary(o, t) {
			const n = o.count || 0;
			if (o.running) return [t("m.chat.toolsRunning"), o.seconds >= 1 ? t("m.chat.seconds", { n: Math.round(o.seconds) }) : null, o.current || null].filter(Boolean).join(" · ");
			return n > 0 ? t("m.chat.toolsDone", { n }) : t("m.chat.done");
		}

		/** 状态圈：完成是带勾的圈（绿）、进行中 / 停了是空心圈、出错是提醒（黄）。 */
		function StepMark(props) {
			const st = props.state || "done";
			const Ic = st === "done" ? ui.Icons.Ok : st === "error" ? ui.Icons.Warn : null;
			return h("span", { className: "qum-step-mark", "data-state": st, "aria-hidden": true }, Ic ? h(Ic, { width: 16, height: 16 }) : null);
		}

		/** 一步。state: running | done | error | stopped；title 一句话（可带元素）；meta 右侧灰字；detail 点开后显示。 */
		function ToolStep(props) {
			const { state = "done", title, meta, detail, open, defaultOpen = false, onOpenChange, className, style } = props;
			const t = useT();
			const [isOpen, setOpen] = I.useControllable(open, defaultOpen, onOpenChange);
			const can = present(detail);
			const head = [
				h(StepMark, { key: "m", state }),
				h("span", { key: "t", className: "qum-step-title" }, title, h("span", { className: "qum-sr" }, " · " + t("m.chat.state." + state))),
				present(meta) ? h("span", { key: "x", className: "qum-step-meta" }, meta) : null,
				can ? h("span", { key: "c", className: "qum-step-chev", "aria-hidden": true }, ic(Ic.ChevronRight, 14, { strokeWidth: 1.8 })) : null
			];
			return h(
				"li",
				{ className: cx("qum-step", className), style, "data-state": state, "data-open": flag(can && isOpen) },
				can
					? h("button", { type: "button", className: "qum-step-row", "aria-expanded": !!isOpen, onClick: () => setOpen(!isOpen) }, head)
					: h("div", { className: "qum-step-row" }, head),
				can && isOpen ? h("div", { className: "qum-step-detail" }, detail) : null
			);
		}

		/**
		 * 一组工具调用：一行「执行工具 N 次」（在跑时「正在执行中 · N 秒」），点开是挂在左侧细竖线下的步骤。
		 * items: [{ key, state, title, meta, detail }]（或 children 放 ToolStep）。open / defaultOpen（默认收着）/ onOpenChange。
		 */
		function ToolRunGroup(props) {
			const { items, children, count, running, seconds, current, summary, open, defaultOpen = false, onOpenChange, className, style } = props;
			const t = useT();
			const [isOpen, setOpen] = I.useControllable(open, defaultOpen, onOpenChange);
			// key 放在最后：项里 key 是 undefined 时不盖掉下标
			const list = items ? items.filter(Boolean).map((it, i) => h(ToolStep, Object.assign({}, it, { key: it.key != null ? it.key : i }))) : children;
			const n = count != null ? count : items ? items.length : React.Children.count(children);
			const label = summary != null ? summary : toolRunSummary({ count: n, running, seconds, current }, t);
			return h(
				"div",
				{ className: cx("qum-tools", className), style, "data-open": flag(isOpen), "data-running": flag(running) },
				h(
					"button",
					{ type: "button", className: "qum-tools-head", "aria-expanded": !!isOpen, onClick: () => setOpen(!isOpen) },
					h("span", { className: "qum-tools-chev", "aria-hidden": true }, ic(Ic.ChevronRight, 12, { strokeWidth: 2 })),
					h("span", { className: "qum-tools-summary" }, label)
				),
				isOpen ? h("ol", { className: "qum-tools-list" }, list) : null
			);
		}
		ToolRunGroup.Step = ToolStep;

		/* ------------------------------------------------------------ CodeBlock */

		/** 复制（手机尺寸的幽灵按钮，图标 + 字）：点了 1.5 秒里显示「已复制」。 */
		function CopyButton(props) {
			const { text } = props;
			const t = useT();
			const [st, setSt] = useState("idle");
			const timer = useRef(0);
			useEffect(() => () => clearTimeout(timer.current), []);
			return h(
				c.Button,
				{
					size: "sm",
					variant: "ghost",
					className: "qum-code-copy",
					"data-state": st,
					icon: st === "done" ? h(ui.Icons.Check, { width: 16, height: 16 }) : h(ui.Icons.Copy, { width: 16, height: 16 }),
					onClick: async (e) => {
						if (e && e.stopPropagation) e.stopPropagation();
						const ok = await ui.copyText(String(text == null ? "" : text));
						setSt(ok ? "done" : "fail");
						if (ok) haptic("success");
						clearTimeout(timer.current);
						timer.current = setTimeout(() => setSt("idle"), 1500);
					}
				},
				t(st === "done" ? "m.chat.copied" : st === "fail" ? "m.chat.copyFailed" : "m.chat.copy")
			);
		}

		/** diff 文本里加了几行、删了几行（不算 +++ / --- 头）。 */
		function diffStat(code) {
			let added = 0;
			let removed = 0;
			const kind = I.diffKind;
			String(code || "")
				.split("\n")
				.forEach((ln) => {
					const k = kind(ln);
					if (k === "add") added++;
					else if (k === "del") removed++;
				});
			return { added, removed };
		}

		/**
		 * 手机尺寸的代码块：内容是桌面 ui.CodeBlock（同一份结构、复制逻辑），这里只定头部和尺寸。
		 * 头部一直在：file（文件标签，前面文件图标）> title > language > 「代码」；diff（或 language 是 diff / patch）按行着色、头部带 +N −M。
		 */
		function CodeBlock(props) {
			const { code = "", language, title, file, diff, wrap, maxHeight = 360, copyable = true, className, style } = props;
			const t = useT();
			const isDiff = diff != null ? !!diff : language === "diff" || language === "patch";
			const stat = isDiff ? diffStat(code) : null;
			const label = file || title || language || t("m.chat.code");
			const head = h(
				"span",
				{ className: "qum-code-label", "data-file": flag(file) },
				file ? ic(Ic.File, 15) : null,
				h("span", { className: "qum-code-name" }, label),
				stat && (stat.added || stat.removed)
					? h(
							"span",
							{ className: "qum-code-stat" },
							stat.added ? h("span", { "data-kind": "add" }, "+" + stat.added) : null,
							stat.removed ? h("span", { "data-kind": "del" }, "−" + stat.removed) : null
					  )
					: null
			);
			return h(ui.CodeBlock, {
				code,
				language,
				title: head,
				wrap,
				maxHeight,
				diff: isDiff,
				copyable,
				renderCopy: () => h(CopyButton, { text: code }),
				className: cx("qum-code", className),
				style
			});
		}

		return { Composer, ComposerDraft, ChatMessage, MessageRow: ChatMessage, ThinkingRow, ToolRunGroup, ToolStep, CodeBlock, toolRunSummary };
	});
})(typeof globalThis !== "undefined" ? globalThis : this);
