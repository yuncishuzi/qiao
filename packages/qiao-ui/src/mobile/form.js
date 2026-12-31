/*
 * qiao-ui 移动端：表单与输入。
 *
 *   Button、IconButton、Input、Textarea、SearchBar、CodeInput、Switch、
 *   Checkbox / Radio / RadioGroup / CheckboxGroup / CheckList、Selector、
 *   Picker / PickerSheet、DatePicker / TimePicker、Calendar、Stepper、Slider、
 *   Uploader、Form / Field（Form.Item）/ useForm
 *
 * 说明见 design/mobile/api-form.md。
 */
(function () {
	"use strict";

	qiaoMobileModule("form", (env) => {
		const { React, h, I, ui, useT, haptic, Icons } = env;
		const { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, useContext, createContext, forwardRef, Fragment } = React;
		const cx = I.cx;
		const flag = I.flag;

		ui.addDicts({
			zh: {
				"m.form.clear": "清除",
				"m.form.showPwd": "显示密码",
				"m.form.hidePwd": "隐藏密码",
				"m.form.search": "搜索",
				"m.form.cancel": "取消",
				"m.form.done": "完成",
				"m.form.code": "验证码",
				"m.form.decrease": "减少",
				"m.form.increase": "增加",
				"m.form.add": "添加",
				"m.form.remove": "删除",
				"m.form.retry": "重试",
				"m.form.failed": "上传失败，点按重试",
				"m.form.uploading": "正在上传",
				"m.form.preview": "查看第 {n} 个",
				"m.form.required": "请填写{label}",
				"m.form.requiredBare": "必填",
				"m.form.pattern": "格式不对",
				"m.form.invalid": "填写有误",
				"m.form.today": "今天",
				"m.form.tomorrow": "明天",
				"m.form.prevMonth": "上个月",
				"m.form.nextMonth": "下个月",
				"m.form.year": "年",
				"m.form.month": "月",
				"m.form.day": "日",
				"m.form.date": "日期",
				"m.form.hour": "时",
				"m.form.minute": "分"
			},
			en: {
				"m.form.clear": "Clear",
				"m.form.showPwd": "Show password",
				"m.form.hidePwd": "Hide password",
				"m.form.search": "Search",
				"m.form.cancel": "Cancel",
				"m.form.done": "Done",
				"m.form.code": "Verification code",
				"m.form.decrease": "Decrease",
				"m.form.increase": "Increase",
				"m.form.add": "Add",
				"m.form.remove": "Remove",
				"m.form.retry": "Retry",
				"m.form.failed": "Upload failed, tap to retry",
				"m.form.uploading": "Uploading",
				"m.form.preview": "View item {n}",
				"m.form.required": "{label} is required",
				"m.form.requiredBare": "Required",
				"m.form.pattern": "Invalid format",
				"m.form.invalid": "Invalid value",
				"m.form.today": "Today",
				"m.form.tomorrow": "Tomorrow",
				"m.form.prevMonth": "Previous month",
				"m.form.nextMonth": "Next month",
				"m.form.year": "Year",
				"m.form.month": "Month",
				"m.form.day": "Day",
				"m.form.date": "Date",
				"m.form.hour": "Hour",
				"m.form.minute": "Minute"
			}
		});

		/* ------------------------------------------------------------ 小工具 */

		// 密码框显示 / 隐藏：组件库的 Lucide 图标（eye / eye-off，12-05 手画的换掉）
		const Eye = Icons.Browse;
		const EyeOff = Icons.EyeOff;
		function ClearIcon() {
			return h(
				"svg",
				{ viewBox: "0 0 16 16", width: 18, height: 18, "aria-hidden": true, className: "qum-clear-ico" },
				h("circle", { cx: 8, cy: 8, r: 7, fill: "currentColor" }),
				h("path", { d: "M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8", stroke: "var(--qu-bg)", strokeWidth: 1.5, strokeLinecap: "round" })
			);
		}
		/** 统一用反馈模块的 Spinner（渲染时取）；没有时用自带的小转圈。 */
		// 放在按钮里：外面包一层 aria-hidden（按钮自己有 aria-busy），不要按钮里出现 role=status
		const Spin = (props) =>
			env.c.Spinner ? h("span", { className: "qum-spin-hide", "aria-hidden": true }, h(env.c.Spinner, { size: (props && props.size) || 18 })) : h("span", { className: "qum-fspin", "aria-hidden": true });
		const noBlur = (e) => e.preventDefault();
		/** 点输入框外壳空白处 → 聚焦输入框（外壳是 div，不是 label）。 */
		function focusInner(e, ref) {
			if (e.target.closest && e.target.closest("button,a,input,textarea,select,[role=button]")) return;
			e.preventDefault();
			if (ref.current && !ref.current.disabled) ref.current.focus();
		}
		function useMergedRef(inner, outer) {
			return useCallback(
				(el) => {
					inner.current = el;
					I.setRef(outer, el);
				},
				[outer] // eslint-disable-line
			);
		}
		const keyActivate = (fn) => (e) => {
			if (e.key === " " || e.key === "Enter") {
				e.preventDefault();
				fn(e);
			}
		};
		const norm = (o) => (o !== null && typeof o === "object" ? o : { label: String(o), value: o });
		const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
		const decimals = (n) => (String(n).split(".")[1] || "").length;

		/* 日期 */
		const pad2 = (n) => String(n).padStart(2, "0");
		const sod = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
		const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
		const dim = (y, m) => new Date(y, m + 1, 0).getDate();
		const sameDay = (a, b) => !!(a && b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate());
		function toDate(v) {
			if (v == null || v === "") return null;
			if (v instanceof Date) return v;
			if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
				const p = v.split("-");
				return new Date(+p[0], +p[1] - 1, +p[2]);
			}
			const d = new Date(v);
			return isNaN(d) ? null : d;
		}
		const clampDate = (d, lo, hi) => (lo && d < lo ? new Date(lo) : hi && d > hi ? new Date(hi) : d);
		const fmtCache = {};
		function dfmt(lang, opts, d) {
			const k = lang + JSON.stringify(opts);
			if (!fmtCache[k]) fmtCache[k] = new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-US", opts);
			return fmtCache[k].format(d);
		}

		/* ------------------------------------------------------------ Button */

		/**
		 * variant: primary | secondary（默认）| ghost | danger | danger-soft
		 * size: lg（50，默认撑满）| md（40，默认）| sm（32）
		 */
		const Button = forwardRef(function Button(props, ref) {
			const { variant = "secondary", size = "md", block, icon, loading, disabled, className, children, type = "button", onClick, ...rest } = props;
			const blk = block === undefined ? size === "lg" : block;
			const has = children !== undefined && children !== null && children !== false && children !== "";
			return h(
				"button",
				Object.assign({}, rest, {
					ref,
					type,
					className: cx("qum-btn", className),
					"data-variant": variant,
					"data-size": size,
					"data-block": flag(blk),
					"data-loading": flag(loading),
					"data-icon-only": flag(icon && !has),
					disabled: disabled || undefined,
					"aria-busy": loading || undefined,
					onClick: (e) => {
						if (loading) {
							e.preventDefault();
							return;
						}
						if (onClick) onClick(e);
					}
				}),
				loading ? h(Spin, { size: size === "sm" ? 14 : 18 }) : icon ? h("span", { className: "qum-btn-icon" }, icon) : null,
				has ? h("span", { className: "qum-btn-label" }, children) : null
			);
		});

		/** 图标按钮：触控区 44×44；label 必填（读屏用）。variant: ghost（默认）| secondary | primary | subtle（淡色小图标，行尾的移除、关闭） */
		const IconButton = forwardRef(function IconButton(props, ref) {
			const { label, icon, children, variant = "ghost", className, type = "button", disabled, ...rest } = props;
			return h(
				"button",
				Object.assign({}, rest, { ref, type, className: cx("qum-iconbtn", className), "data-variant": variant, "aria-label": label, disabled: disabled || undefined }),
				h("span", { className: "qum-iconbtn-face" }, icon || children)
			);
		});

		/* ------------------------------------------------------------ Input */

		/**
		 * 在 Cell 里的 flush 输入框（G15）：没有自己的名字（aria-label / aria-labelledby / <label for>）时用行标题当名字。
		 * on=false（不是 flush）不认；弹层里 CellContext 已被清掉（core.js usePortal）。
		 */
		function useCellLabel(rest, on, inner) {
			const cell = useContext(env.CellContext);
			const [labelled, setLabelled] = useState(false);
			useLayoutEffect(() => {
				if (!on) return;
				const el = inner.current;
				const v = !!(el && el.labels && el.labels.length);
				if (v !== labelled) setLabelled(v);
			});
			return on && !labelled && cell && cell.titleId && rest["aria-label"] == null && rest["aria-labelledby"] == null ? cell.titleId : undefined;
		}

		/**
		 * variant："box"（缺省，50 高的输入框）| "flush"（没有底和边框、右对齐，放在 Cell 的 extra 里做「字段名 | 输入框」的一行；
		 * 整行不可点时点行上别处会聚焦它，行标题当它的名字）。
		 */
		const Input = forwardRef(function Input(props, ref) {
			const { value, defaultValue, onValueChange, onChange, prefix, suffix, clearable, type = "text", invalid, disabled, readOnly, variant, className, style, onFocus, onBlur, onClear, ...rest } = props;
			const t = useT();
			const inner = useRef(null);
			const labelledBy = useCellLabel(rest, variant === "flush", inner);
			const setInner = useMergedRef(inner, ref);
			const [val, setVal] = I.useControllable(value, defaultValue === undefined ? "" : defaultValue, onValueChange);
			const [focus, setFocus] = useState(false);
			const [show, setShow] = useState(false);
			const isPwd = type === "password";
			const str = val == null ? "" : String(val);
			const clear = () => {
				setVal("");
				if (onChange) onChange({ type: "clear", target: { value: "" } });
				if (onClear) onClear();
				if (inner.current) inner.current.focus();
			};
			return h(
				"div",
				{
					className: cx("qum-input", className),
					style,
					"data-variant": variant === "flush" ? "flush" : undefined,
					"data-focus": flag(focus),
					"data-invalid": flag(invalid),
					"data-disabled": flag(disabled),
					onMouseDown: (e) => focusInner(e, inner)
				},
				prefix != null ? h("span", { className: "qum-input-prefix" }, prefix) : null,
				h(
					"input",
					Object.assign({}, rest, {
						ref: setInner,
						className: "qum-input-el",
						"aria-labelledby": labelledBy,
						type: isPwd && show ? "text" : type,
						value: str,
						disabled,
						readOnly,
						"aria-invalid": invalid || undefined,
						onChange: (e) => {
							setVal(e.target.value);
							if (onChange) onChange(e);
						},
						onFocus: (e) => {
							setFocus(true);
							if (onFocus) onFocus(e);
						},
						onBlur: (e) => {
							setFocus(false);
							if (onBlur) onBlur(e);
						}
					})
				),
				clearable && focus && str && !readOnly && !disabled
					? h("button", { type: "button", className: "qum-input-btn", "data-kind": "clear", "aria-label": t("m.form.clear"), onMouseDown: noBlur, onClick: clear }, h(ClearIcon))
					: null,
				isPwd
					? h(
							"button",
							{ type: "button", className: "qum-input-btn", "aria-label": t(show ? "m.form.hidePwd" : "m.form.showPwd"), "aria-pressed": show, disabled, onMouseDown: noBlur, onClick: () => setShow(!show) },
							h(show ? EyeOff : Eye, { width: 20, height: 20 })
					  )
					: null,
				suffix != null ? h("span", { className: "qum-input-suffix" }, suffix) : null
			);
		});

		/* ------------------------------------------------------------ Textarea */

		const Textarea = forwardRef(function Textarea(props, ref) {
			const { value, defaultValue, onValueChange, onChange, minRows = 3, maxRows = 8, resizable, showCount, maxLength, invalid, disabled, className, style, onFocus, onBlur, ...rest } = props;
			const inner = useRef(null);
			// resizable：底边拉手上下拖改高度；拖过以后就按拖的高度（不低于 minRows，不受 maxRows 限制），内容多了在框里滚
			const manual = useRef(null);
			const grip = useRef(null);
			const setInner = useMergedRef(inner, ref);
			const [val, setVal] = I.useControllable(value, defaultValue === undefined ? "" : defaultValue, onValueChange);
			const [focus, setFocus] = useState(false);
			const str = val == null ? "" : String(val);
			const fit = useCallback(() => {
				const el = inner.current;
				if (!el) return;
				const cs = getComputedStyle(el);
				const lh = parseFloat(cs.lineHeight) || 22;
				const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
				const lo = lh * minRows + pad;
				if (manual.current != null) {
					const fixed = Math.max(manual.current, lo);
					el.style.height = fixed + "px";
					el.style.overflowY = el.scrollHeight > fixed + 1 ? "auto" : "hidden";
					return;
				}
				el.style.height = "auto";
				const want = el.scrollHeight;
				const hi = lh * maxRows + pad;
				el.style.height = clampN(want, lo, hi) + "px";
				el.style.overflowY = want > hi + 1 ? "auto" : "hidden";
			}, [minRows, maxRows]);
			const dragFrom = useRef(0);
			env.useDrag(grip, {
				axis: "y",
				slop: 2,
				enabled: !!resizable && !disabled,
				onStart: () => {
					dragFrom.current = inner.current ? inner.current.getBoundingClientRect().height : 0;
				},
				onMove: ({ dy }) => {
					manual.current = Math.max(0, dragFrom.current + dy);
					fit();
				}
			});
			useLayoutEffect(fit, [str, fit]);
			useEffect(() => {
				const el = inner.current;
				if (!el || typeof ResizeObserver === "undefined") return undefined;
				let w = el.clientWidth;
				const ro = new ResizeObserver(() => {
					if (el.clientWidth !== w) {
						w = el.clientWidth;
						fit();
					}
				});
				ro.observe(el);
				return () => ro.disconnect();
			}, [fit]);
			return h(
				"div",
				{
					className: cx("qum-input qum-textarea", className),
					style,
					"data-focus": flag(focus),
					"data-invalid": flag(invalid),
					"data-disabled": flag(disabled),
					onMouseDown: (e) => focusInner(e, inner)
				},
				h(
					"textarea",
					Object.assign({}, rest, {
						ref: setInner,
						className: "qum-textarea-el",
						rows: minRows,
						value: str,
						maxLength,
						disabled,
						"aria-invalid": invalid || undefined,
						onChange: (e) => {
							setVal(e.target.value);
							if (onChange) onChange(e);
						},
						onFocus: (e) => {
							setFocus(true);
							if (onFocus) onFocus(e);
						},
						onBlur: (e) => {
							setFocus(false);
							if (onBlur) onBlur(e);
						}
					})
				),
				showCount ? h("div", { className: "qum-textarea-count", "aria-hidden": true }, maxLength ? str.length + "/" + maxLength : str.length) : null,
				resizable ? h("div", { ref: grip, className: "qum-textarea-grip", "aria-hidden": true, "data-disabled": flag(disabled) }) : null
			);
		});

		/* ------------------------------------------------------------ SearchBar */

		function SearchBar(props) {
			const { value, defaultValue, onChange, onSearch, onCancel, onFocus, onBlur, placeholder, showCancel = "auto", cancelText, autoFocus, disabled, invalid, className, style, inputRef, ...rest } = props;
			const t = useT();
			const inner = useRef(null);
			const setInner = useMergedRef(inner, inputRef);
			const [val, setVal] = I.useControllable(value, defaultValue === undefined ? "" : defaultValue, onChange);
			const [focus, setFocus] = useState(false);
			const str = val == null ? "" : String(val);
			const active = showCancel === true || (showCancel === "auto" && (focus || str !== ""));
			const cancel = () => {
				setVal("");
				if (inner.current) inner.current.blur();
				if (onCancel) onCancel();
			};
			return h(
				// 外层用 div（不是 form）：SearchBar 常放在 Form 里，form 不能嵌套；回车由 onKeyDown 处理，键盘「搜索」键靠 enterKeyHint
				"div",
				{ role: "search", className: cx("qum-search", className), style, "data-active": flag(active) },
				h(
					"div",
					{ className: "qum-search-field", "data-disabled": flag(disabled), "data-invalid": flag(invalid), onMouseDown: (e) => focusInner(e, inner) },
					h(Icons.Search, { width: 18, height: 18, className: "qum-search-ico" }),
					h(
						"input",
						Object.assign({}, rest, {
							ref: setInner,
							type: "search",
							enterKeyHint: "search",
							className: "qum-search-el",
							placeholder: placeholder == null ? t("m.form.search") : placeholder,
							"aria-label": rest["aria-label"] || placeholder || t("m.form.search"),
							value: str,
							disabled,
							autoFocus,
							"aria-invalid": invalid || undefined,
							onChange: (e) => setVal(e.target.value),
							onKeyDown: (e) => {
								if (rest.onKeyDown) rest.onKeyDown(e);
								if (e.key === "Enter" && !I.composing(e)) {
									e.preventDefault();
									if (onSearch) onSearch(str);
									e.currentTarget.blur();
								}
							},
							onFocus: (e) => {
								setFocus(true);
								if (onFocus) onFocus(e);
							},
							onBlur: (e) => {
								setFocus(false);
								if (onBlur) onBlur(e);
							}
						})
					),
					str && !disabled
						? h(
								"button",
								{
									type: "button",
									className: "qum-input-btn",
									"data-kind": "clear",
									"aria-label": t("m.form.clear"),
									onMouseDown: noBlur,
									onClick: () => {
										setVal("");
										if (inner.current) inner.current.focus();
									}
								},
								h(ClearIcon)
						  )
						: null
				),
				showCancel
					? h(
							"button",
							{ type: "button", className: "qum-search-cancel", tabIndex: active ? 0 : -1, "aria-hidden": active ? undefined : true, onMouseDown: noBlur, onClick: cancel },
							cancelText || t("m.form.cancel")
					  )
					: null
			);
		}

		/* ------------------------------------------------------------ CodeInput */

		function CodeInput(props) {
			const { length = 6, value, defaultValue, onChange, onComplete, error: errorProp, invalid, secure, autoFocus, disabled, className, style, ...rest } = props;
			const error = !!(errorProp || invalid);
			const t = useT();
			const inner = useRef(null);
			const [val, setVal] = I.useControllable(value, defaultValue === undefined ? "" : defaultValue, onChange);
			const [focus, setFocus] = useState(false);
			const [shake, setShake] = useState(0);
			const str = String(val == null ? "" : val).slice(0, length);
			// 只在 error 从 false 变成 true 时抖（挂载时就是 true 不抖）
			const prevErr = useRef(error);
			useEffect(() => {
				const was = prevErr.current;
				prevErr.current = error;
				if (!error || was) return;
				setShake((s) => s + 1);
				haptic("error");
			}, [error]);
			const accept = (next) => {
				if (next === str) return;
				setVal(next);
				if (next.length === length && onComplete) onComplete(next);
			};
			const toEnd = () => {
				const el = inner.current;
				if (el && el.selectionStart !== el.value.length) {
					try {
						el.setSelectionRange(el.value.length, el.value.length);
					} catch (e) {
						/* 部分类型不支持 */
					}
				}
			};
			const cur = Math.min(str.length, length - 1);
			const boxes = [];
			for (let i = 0; i < length; i++) {
				const ch = str[i];
				boxes.push(
					h(
						"span",
						{ key: i, className: "qum-code-box", "data-filled": flag(ch), "data-cur": flag(focus && !disabled && i === cur) },
						ch ? (secure ? h("i", { className: "qum-code-dot" }) : ch) : null
					)
				);
			}
			return h(
				"div",
				{ className: cx("qum-code", className), style, "data-error": flag(error), "data-disabled": flag(disabled) },
				h("div", { key: shake, className: "qum-code-boxes", "data-shake": flag(shake > 0), "aria-hidden": true }, boxes),
				h(
					"input",
					Object.assign({}, rest, {
						ref: inner,
						className: "qum-code-input",
						type: secure ? "password" : "text",
						inputMode: "numeric",
						autoComplete: "one-time-code",
						pattern: "[0-9]*",
						value: str,
						disabled,
						autoFocus,
						"aria-label": rest["aria-label"] || t("m.form.code"),
						"aria-invalid": error || undefined,
						onChange: (e) => accept(e.target.value.replace(/\D/g, "").slice(0, length)),
						// 粘贴「验证码：123456」：取里面的数字；够一整段就替换，不够就接在后面
						onPaste: (e) => {
							const text = (e.clipboardData && e.clipboardData.getData("text")) || "";
							const digits = text.replace(/\D/g, "");
							if (!digits) return;
							e.preventDefault();
							accept((digits.length >= length ? digits : str + digits).slice(0, length));
						},
						onFocus: () => {
							setFocus(true);
							setTimeout(toEnd, 0);
						},
						onBlur: () => setFocus(false),
						onSelect: toEnd,
						onClick: toEnd
					})
				)
			);
		}

		/* ------------------------------------------------------------ Switch */

		const Switch = forwardRef(function Switch(props, ref) {
			const { checked, defaultChecked = false, onChange, disabled, loading, label, className, onClick, value, invalid, ...rest } = props; // eslint-disable-line no-unused-vars
			const [on, set] = I.useControllable(checked, defaultChecked, onChange);
			return h(
				"button",
				Object.assign({}, rest, {
					ref,
					type: "button",
					role: "switch",
					"aria-checked": !!on,
					"aria-label": label || rest["aria-label"],
					"aria-busy": loading || undefined,
					disabled: disabled || undefined,
					className: cx("qum-switch", className),
					"data-loading": flag(loading),
					"data-invalid": flag(invalid),
					"aria-invalid": invalid || undefined,
					onClick: (e) => {
						if (onClick) onClick(e);
						if (loading || e.defaultPrevented) return;
						haptic("light");
						set(!on);
					}
				}),
				h("span", { className: "qum-switch-thumb" }, loading ? h(Spin, { size: 12 }) : null)
			);
		});

		/* ------------------------------------------------------------ Checkbox / Radio */

		const CheckCtx = createContext(null);
		const RadioCtx = createContext(null);

		function choiceBody(label, desc) {
			if (label == null && desc == null) return null;
			return h(
				"span",
				{ className: "qum-choice-text" },
				label != null ? h("span", { className: "qum-choice-label" }, label) : null,
				desc != null ? h("span", { className: "qum-choice-desc" }, desc) : null
			);
		}

		const Checkbox = forwardRef(function Checkbox(props, ref) {
			const g = useContext(CheckCtx);
			const { checked, defaultChecked = false, onChange, indeterminate, disabled, label, desc, value, children, className, invalid, ...rest } = props;
			const [own, setOwn] = I.useControllable(checked, defaultChecked, onChange);
			const inGroup = !!g && value !== undefined;
			const on = inGroup ? g.value.indexOf(value) >= 0 : !!own;
			const dis = !!(disabled || (g && g.disabled));
			const toggle = () => {
				if (dis) return;
				haptic("select");
				if (inGroup) g.toggle(value);
				else setOwn(!on);
			};
			return h(
				"div",
				Object.assign({}, rest, {
					ref,
					role: "checkbox",
					tabIndex: dis ? -1 : 0,
					"aria-checked": indeterminate && !on ? "mixed" : on,
					"aria-disabled": dis || undefined,
					className: cx("qum-choice", className),
					"data-kind": "checkbox",
					"data-invalid": flag(invalid || (g && g.invalid)),
					"aria-invalid": invalid || undefined,
					onClick: toggle,
					onKeyDown: keyActivate(toggle)
				}),
				h("span", { className: "qum-choice-mark" }, on ? h(Icons.Check) : indeterminate ? h(Icons.Minus) : null),
				choiceBody(label != null ? label : children, desc)
			);
		});

		const Radio = forwardRef(function Radio(props, ref) {
			const g = useContext(RadioCtx);
			const { checked, defaultChecked = false, onChange, disabled, label, desc, value, children, className, invalid, ...rest } = props;
			const [own, setOwn] = I.useControllable(checked, defaultChecked, onChange);
			const inGroup = !!g && value !== undefined;
			const on = inGroup ? g.value === value : !!own;
			const dis = !!(disabled || (g && g.disabled));
			const pick = () => {
				if (dis || on) return;
				haptic("select");
				if (inGroup) g.set(value);
				else setOwn(true);
			};
			return h(
				"div",
				Object.assign({}, rest, {
					ref,
					role: "radio",
					tabIndex: dis ? -1 : 0,
					"aria-checked": on,
					"aria-disabled": dis || undefined,
					className: cx("qum-choice", className),
					"data-kind": "radio",
					"data-invalid": flag(invalid || (g && g.invalid)),
					onClick: pick,
					onKeyDown: keyActivate(pick)
				}),
				h("span", { className: "qum-choice-mark" }, on ? h("i", { className: "qum-choice-dot" }) : null),
				choiceBody(label != null ? label : children, desc)
			);
		});

		function RadioGroup(props) {
			const { value, defaultValue, onChange, options, children, disabled, invalid, direction = "vertical", className, style, ...rest } = props;
			const [val, set] = I.useControllable(value, defaultValue, onChange);
			const ctx = useMemo(() => ({ value: val, set, disabled, invalid }), [val, set, disabled, invalid]);
			return h(
				"div",
				Object.assign({}, rest, { role: "radiogroup", "aria-invalid": invalid || undefined, className: cx("qum-choice-group", className), style, "data-direction": direction }),
				h(RadioCtx.Provider, { value: ctx }, options ? options.map(norm).map((o) => h(Radio, { key: String(o.value), value: o.value, label: o.label, desc: o.desc, disabled: o.disabled })) : children)
			);
		}

		function CheckboxGroup(props) {
			const { value, defaultValue, onChange, options, children, disabled, invalid, direction = "vertical", className, style, ...rest } = props;
			const [val, set] = I.useControllable(value, defaultValue === undefined ? [] : defaultValue, onChange);
			const arr = val || [];
			// 最新值放 ref：同一帧里连点两项时第二次基于第一次的结果
			const latest = useRef(arr);
			latest.current = arr;
			const ctx = useMemo(
				() => ({
					value: arr,
					disabled,
					invalid,
					toggle: (v) => {
						const cur = latest.current;
						const next = cur.indexOf(v) >= 0 ? cur.filter((x) => x !== v) : cur.concat([v]);
						latest.current = next;
						set(next);
					}
				}),
				[arr, set, disabled, invalid] // eslint-disable-line
			);
			return h(
				"div",
				Object.assign({}, rest, { role: "group", "aria-invalid": invalid || undefined, className: cx("qum-choice-group", className), style, "data-direction": direction }),
				h(CheckCtx.Provider, { value: ctx }, options ? options.map(norm).map((o) => h(Checkbox, { key: String(o.value), value: o.value, label: o.label, desc: o.desc, disabled: o.disabled })) : children)
			);
		}

		/**
		 * 整行可点的选择列表（放在底部面板里），右侧对勾。
		 * onReselect(value, option)：单选时点了已经选中的那项（不报 onChange）——面板里「点哪项都关」就接它。
		 * 选项里给 action（{ icon, label, onClick, disabled }）：对勾左边一颗只有图标的小按钮（比如「编辑」），点它不选这一项（0.18.18）。
		 */
		function CheckList(props) {
			const { options = [], value, defaultValue, onChange, onReselect, multiple, invalid, className, style, ...rest } = props;
			const [val, set] = I.useControllable(value, defaultValue !== undefined ? defaultValue : multiple ? [] : undefined, onChange);
			const isOn = (v) => (multiple ? (val || []).indexOf(v) >= 0 : val === v);
			const pick = (o) => {
				if (o.disabled) return;
				haptic("select");
				if (multiple) {
					const arr = val || [];
					set(arr.indexOf(o.value) >= 0 ? arr.filter((x) => x !== o.value) : arr.concat([o.value]));
				} else if (val !== o.value) set(o.value);
				else if (onReselect) onReselect(o.value, o);
			};
			return h(
				"div",
				Object.assign({}, rest, { role: "listbox", "aria-multiselectable": multiple || undefined, "aria-invalid": invalid || undefined, "data-invalid": flag(invalid), className: cx("qum-checklist", className), style }),
				options.map(norm).map((o) => {
					const on = isOn(o.value);
					return h(
						"div",
						{
							key: String(o.value),
							role: "option",
							"aria-selected": on,
							"aria-disabled": o.disabled || undefined,
							tabIndex: o.disabled ? -1 : 0,
							className: "qum-checklist-row",
							onClick: () => pick(o),
							onKeyDown: keyActivate(() => pick(o))
						},
						o.icon ? h("span", { className: "qum-checklist-icon" }, o.icon) : null,
						h(
							"span",
							{ className: "qum-checklist-text" },
							h("span", { className: "qum-checklist-label" }, o.label),
							o.desc != null ? h("span", { className: "qum-checklist-desc" }, o.desc) : null
						),
						o.action
							? h(
									"button",
									{
										type: "button",
										className: "qum-checklist-action",
										"aria-label": o.action.label,
										title: o.action.label,
										disabled: o.action.disabled || undefined,
										// 不往行上传：点它不选这一项；回车 / 空格也只触发它
										onClick: (e) => {
											e.stopPropagation();
											if (o.action.onClick) o.action.onClick(e);
										},
										onKeyDown: (e) => e.stopPropagation()
									},
									o.action.icon
								)
							: null,
						h("span", { className: "qum-checklist-tick" }, on ? h(Icons.Check, { width: 20, height: 20 }) : null)
					);
				})
			);
		}

		/* ------------------------------------------------------------ Selector */

		/**
		 * 选项块。options: [{ value, label, desc, disabled, color, image }]；multiple 多选；columns 列数（0 = 按内容换行）。
		 * onReselect(value, option)：单选时点了已经选中的那项。
		 * variant："block"（缺省，文字块）| "swatch"（圆色块 o.color，选中外圈 + 勾，名字在下面）
		 *        | "image"（圆形图像格 o.image：图片地址或任意节点，比如动画头像；选中外圈 + 右下角勾；名字只给读屏）。
		 * size：swatch / image 的直径（缺省 40 / 52）；renderOption(option, { selected })：自己画格子里的内容（换掉色块 / 图像 / 文字）。
		 */
		function Selector(props) {
			const { options = [], value, defaultValue, onChange, onReselect, multiple, columns: colsProp, variant = "block", size, renderOption, disabled, invalid, className, style, ...rest } = props;
			const round = variant === "swatch" || variant === "image";
			const columns = colsProp !== undefined ? colsProp : round ? 5 : 3;
			const [val, set] = I.useControllable(value, defaultValue !== undefined ? defaultValue : multiple ? [] : undefined, onChange);
			const isOn = (v) => (multiple ? (val || []).indexOf(v) >= 0 : val === v);
			const pick = (o) => {
				if (disabled || o.disabled) return;
				haptic("select");
				if (multiple) {
					const arr = val || [];
					set(arr.indexOf(o.value) >= 0 ? arr.filter((x) => x !== o.value) : arr.concat([o.value]));
				} else if (val !== o.value) set(o.value);
				else if (onReselect) onReselect(o.value, o);
			};
			const face = (o, on) => {
				if (renderOption) return h("span", { className: "qum-selector-custom" }, renderOption(o, { selected: on }));
				if (variant === "swatch") return h("span", { className: "qum-selector-swatch", style: o.color ? { "--qum-swatch": o.color } : undefined, "aria-hidden": true }, on ? h(Icons.Check) : null);
				if (variant === "image")
					return h(
						"span",
						{ className: "qum-selector-image", "aria-hidden": true },
						typeof o.image === "string" ? h("img", { src: o.image, alt: "", draggable: false }) : o.image || null,
						on ? h("span", { className: "qum-selector-tick" }, h(Icons.Check)) : null
					);
				return null;
			};
			return h(
				"div",
				Object.assign({}, rest, {
					role: multiple ? "group" : "radiogroup",
					className: cx("qum-selector", className),
					"data-variant": variant !== "block" ? variant : undefined,
					"data-custom": flag(renderOption && !round),
					"data-wrap": flag(!columns),
					"data-invalid": flag(invalid),
					"aria-invalid": invalid || undefined,
					style: Object.assign({ "--qum-sel-cols": columns || 1 }, size ? { "--qum-sel-size": size + "px" } : null, style)
				}),
				options.map(norm).map((o) => {
					const on = isOn(o.value);
					const f = face(o, on);
					const showLabel = variant !== "image" && o.label != null && o.label !== "";
					return h(
						"button",
						{
							key: String(o.value),
							type: "button",
							role: multiple ? undefined : "radio",
							"aria-pressed": multiple ? on : undefined,
							"aria-checked": multiple ? undefined : on,
							"aria-label": !showLabel && typeof o.label === "string" ? o.label : undefined,
							disabled: disabled || o.disabled || undefined,
							className: "qum-selector-item",
							"data-on": flag(on),
							onClick: () => pick(o)
						},
						f,
						showLabel && !(renderOption && !round) ? h("span", { className: "qum-selector-label" }, o.label) : null,
						o.desc != null && !round && !renderOption ? h("span", { className: "qum-selector-desc" }, o.desc) : null
					);
				})
			);
		}

		/* ------------------------------------------------------------ Picker（滚轮） */

		const ITEM_H = 44;
		const FlushCtx = createContext(null);
		/** PickerSheet 收「滚轮实际显示的值」（空值取第一项、级联补全、夹到范围、按步长取整之后的值）。 */
		const ReportCtx = createContext(null);
		function useReport(v) {
			const report = useContext(ReportCtx);
			useLayoutEffect(() => {
				if (report) report(v);
			});
		}

		function Wheel(props) {
			const { options, value, onPick, label, rows } = props;
			const ref = useRef(null);
			const idx = Math.max(0, options.findIndex((o) => o.value === value));
			const [live, setLive] = useState(idx);
			const liveRef = useRef(idx);
			const busy = useRef(false);
			const holding = useRef(false); // 手指还按在滚轮上
			const prog = useRef(false);
			const timer = useRef(0);
			const latest = useRef(null);
			latest.current = { options, value, onPick };
			const reg = useContext(FlushCtx);

			useLayoutEffect(() => {
				const el = ref.current;
				if (!el || busy.current || holding.current) return;
				liveRef.current = idx;
				setLive(idx);
				if (Math.abs(el.scrollTop - idx * ITEM_H) > 1) {
					prog.current = true;
					el.scrollTop = idx * ITEM_H;
				}
			}, [idx, options.length]);
			useEffect(() => () => clearTimeout(timer.current), []);

			const settle = (force) => {
				if (holding.current && !force) return; // 松手后再算
				busy.current = false;
				const o = latest.current;
				const opt = o.options[liveRef.current];
				if (opt && opt.value !== o.value) o.onPick(opt.value);
				// 上层没接受这个值（或改成了别的）时滚回上层的值
				requestAnimationFrame(() => {
					const el = ref.current;
					const cur = latest.current;
					if (!el || busy.current || holding.current) return;
					const want = Math.max(0, cur.options.findIndex((x) => x.value === cur.value));
					if (want !== liveRef.current) {
						liveRef.current = want;
						setLive(want);
						prog.current = true;
						el.scrollTop = want * ITEM_H;
					}
				});
			};
			const idleSettle = () => {
				clearTimeout(timer.current);
				timer.current = setTimeout(() => settle(false), 140);
			};
			useEffect(() => {
				if (!reg) return undefined;
				const f = () => {
					if (busy.current) {
						clearTimeout(timer.current);
						settle(true);
					}
				};
				reg.add(f);
				return () => reg.delete(f);
			}, [reg]); // eslint-disable-line

			const onScroll = () => {
				const el = ref.current;
				if (prog.current) {
					prog.current = false;
					return;
				}
				const n = latest.current.options.length;
				const i = clampN(Math.round(el.scrollTop / ITEM_H), 0, n - 1);
				if (i !== liveRef.current) {
					liveRef.current = i;
					setLive(i);
					haptic("select");
				}
				busy.current = true;
				idleSettle();
			};
			const touchEnd = () => {
				holding.current = false;
				if (busy.current) idleSettle();
			};
			const go = (i) => {
				const el = ref.current;
				if (!el) return;
				const n = latest.current.options.length;
				el.scrollTo({ top: clampN(i, 0, n - 1) * ITEM_H, behavior: "smooth" });
			};
			const pad = ((rows - 1) / 2) * ITEM_H;
			return h(
				"div",
				{
					ref,
					className: "qum-wheel",
					role: "listbox",
					"aria-label": label,
					tabIndex: 0,
					style: { height: rows * ITEM_H, paddingTop: pad, paddingBottom: pad },
					onScroll,
					onTouchStart: () => {
						holding.current = true;
						clearTimeout(timer.current);
					},
					onTouchEnd: touchEnd,
					onTouchCancel: touchEnd,
					onKeyDown: (e) => {
						if (e.key === "ArrowDown" || e.key === "ArrowUp") {
							e.preventDefault();
							go(liveRef.current + (e.key === "ArrowDown" ? 1 : -1));
						}
					}
				},
				options.map((o, i) =>
					h(
						"div",
						{ key: String(o.value), role: "option", "aria-selected": i === live, className: "qum-wheel-item", "data-dist": Math.min(3, Math.abs(i - live)), onClick: () => go(i) },
						o.label
					)
				)
			);
		}

		/** 把值数组解析成列：级联（options 树）或平铺（columns）。缺的值取该列第一项。 */
		function resolvePicker(columns, options, vals) {
			const cols = [];
			const out = [];
			const v = vals || [];
			if (options) {
				let level = options.map(norm);
				let i = 0;
				while (level && level.length) {
					cols.push(level);
					const found = level.find((o) => o.value === v[i]) || level[0];
					out.push(found.value);
					level = found.children ? found.children.map(norm) : null;
					i++;
				}
			} else {
				(columns || []).forEach((col, i) => {
					const list = col.map(norm);
					cols.push(list);
					const found = list.find((o) => o.value === v[i]) || list[0];
					out.push(found ? found.value : undefined);
				});
			}
			return { cols, vals: out };
		}

		function Picker(props) {
			const { columns, options, value, defaultValue, onChange, rows = 5, labels, invalid, className, style } = props;
			const [val, set] = I.useControllable(value, defaultValue, onChange);
			const r = resolvePicker(columns, options, val);
			const latest = useRef(r.vals);
			latest.current = r.vals;
			useReport(r.vals);
			const pick = (i, v) => {
				const base = latest.current.slice();
				base[i] = v;
				const next = options ? resolvePicker(null, options, base.slice(0, i + 1)).vals : base;
				latest.current = next;
				set(next);
			};
			return h(
				"div",
				{ className: cx("qum-picker", className), "data-invalid": flag(invalid), style: Object.assign({ height: rows * ITEM_H }, style) },
				h("div", { className: "qum-picker-band", "aria-hidden": true }),
				r.cols.map((col, i) => h(Wheel, { key: i, options: col, value: r.vals[i], rows, label: labels && labels[i], onPick: (v) => pick(i, v) }))
			);
		}

		/** 没有反馈模块的 Sheet 时的最小底部面板。 */
		function MiniSheet(props) {
			const { open, onClose, label, className, children } = props;
			const ref = useRef(null);
			const pres = env.usePresence(open, ref);
			const portal = env.usePortal();
			env.useBack(open, () => {
				onClose();
			});
			useEffect(() => {
				if (open && ref.current) ref.current.focus({ preventScroll: true });
			}, [open, pres.mounted]);
			return h(
				Fragment,
				null,
				h(env.c.Overlay, { show: open, onClick: onClose }),
				pres.mounted
					? portal(
							h(
								"div",
								{ ref, tabIndex: -1, role: "dialog", "aria-modal": true, "aria-label": label, className: cx("qum-fsheet", className), "data-state": pres.state, inert: pres.state === "closed" ? "" : undefined },
								children
							)
					  )
					: null
			);
		}

		/**
		 * 底部面板里的滚轮：取消 / 标题 / 完成。children 可以是 (draft, setDraft) => 节点（放 DatePicker 等），
		 * 否则按 columns / options 画 Picker。点「完成」→ onConfirm(draft)。
		 */
		function PickerSheet(props) {
			const { open, onClose, title, value, onConfirm, onCancel, children, cancelText, confirmText, columns, options, rows, labels } = props;
			const t = useT();
			const [draft, setDraftState] = useState(value);
			const draftRef = useRef(value);
			const setDraft = useCallback((v) => {
				draftRef.current = v;
				setDraftState(v);
			}, []);
			const reg = useMemo(() => new Set(), []);
			// 里面的 Picker / DatePicker / TimePicker 每次渲染报一次「实际显示的值」，「完成」交出去的就是它
			const report = useCallback((v) => {
				draftRef.current = v;
			}, []);
			// 打开的那一次渲染里就把草稿重置成 value（派生状态写法），之后子组件的 layout effect 再上报实际显示的值；
			// 不能放在本组件的 layout effect 里：它在子组件上报之后跑，会把上报的值盖回原始 value
			const [prevOpen, setPrevOpen] = useState(!!open);
			if (!!open !== prevOpen) {
				setPrevOpen(!!open);
				if (open) {
					draftRef.current = value;
					setDraftState(value);
				}
			}
			const cancel = () => {
				if (onCancel) onCancel();
				if (onClose) onClose();
			};
			const done = () => {
				reg.forEach((f) => f());
				haptic("light");
				if (onConfirm) onConfirm(draftRef.current);
				if (onClose) onClose();
			};
			const head = h(
				"div",
				{ className: "qum-pksheet-head" },
				h(Button, { variant: "ghost", size: "sm", onClick: cancel, className: "qum-pksheet-btn" }, cancelText || t("m.form.cancel")),
				h("div", { className: "qum-pksheet-title" }, title),
				h(Button, { variant: "ghost", size: "sm", onClick: done, className: "qum-pksheet-btn", "data-confirm": "" }, confirmText || t("m.form.done"))
			);
			const body = typeof children === "function" ? children(draft, setDraft) : children || h(Picker, { columns, options, rows, labels, value: draft, onChange: setDraft });
			const wrapped = h(FlushCtx.Provider, { value: reg }, h(ReportCtx.Provider, { value: report }, h("div", { className: "qum-pksheet-body", "data-no-drag": "" }, body)));
			const S = env.c.Sheet;
			if (S) {
				const SH = env.c.SheetHeader;
				const header = SH ? h(SH, { title, onCancel: cancel, onDone: done, cancelText: cancelText || t("m.form.cancel"), doneText: confirmText || t("m.form.done") }) : head;
				return h(S, { open: !!open, onClose: cancel, header, "aria-label": typeof title === "string" ? title : undefined, className: "qum-pksheet-host" }, wrapped);
			}
			return h(MiniSheet, { open: !!open, onClose: cancel, label: title }, h("div", { className: "qum-pksheet" }, head, wrapped));
		}

		/* ------------------------------------------------------------ DatePicker / TimePicker */

		function dayLabel(lang, t, d, today) {
			if (sameDay(d, today)) return t("m.form.today");
			if (sameDay(d, addDays(today, 1))) return t("m.form.tomorrow");
			return lang === "zh" ? d.getMonth() + 1 + "月" + d.getDate() + "日 " + dfmt(lang, { weekday: "short" }, d) : dfmt(lang, { weekday: "short", month: "short", day: "numeric" }, d);
		}

		/**
		 * mode: date（年月日，默认）| month（年月）| datetime（日期 + 时 + 分，日期列显示 今天 / 明天）
		 * value / onChange: Date
		 */
		function DatePicker(props) {
			const { value, defaultValue, onChange, mode = "date", min, max, minuteStep = 1, rows, invalid, className, style } = props;
			const t = useT();
			const lang = ui.getLocale() === "zh" ? "zh" : "en";
			const now = new Date();
			const today = sod(now);
			const lo = toDate(min) || (mode === "datetime" ? today : new Date(now.getFullYear() - 10, 0, 1));
			const hi = toDate(max) || (mode === "datetime" ? new Date(today.getFullYear(), today.getMonth(), today.getDate() + 60, 23, 59) : new Date(now.getFullYear() + 10, 11, 31, 23, 59));
			const [val, set] = I.useControllable(value, defaultValue, onChange);
			const cur = clampDate(toDate(val) || now, lo, hi);
			const Y = cur.getFullYear();
			const M = cur.getMonth();

			let cols;
			let vals;
			let keys;
			let labels;
			if (mode === "datetime") {
				const days = [];
				for (let d = sod(lo); d <= hi; d = addDays(d, 1)) days.push({ value: d.getTime(), label: dayLabel(lang, t, d, today) });
				const hours = [];
				for (let i = 0; i < 24; i++) hours.push({ value: i, label: pad2(i) });
				const mins = [];
				for (let i = 0; i < 60; i += minuteStep) mins.push({ value: i, label: pad2(i) });
				cols = [days, hours, mins];
				vals = [sod(cur).getTime(), cur.getHours(), Math.floor(cur.getMinutes() / minuteStep) * minuteStep];
				keys = ["day", "h", "min"];
				labels = [t("m.form.date"), t("m.form.hour"), t("m.form.minute")];
			} else {
				const years = [];
				for (let y = lo.getFullYear(); y <= hi.getFullYear(); y++) years.push({ value: y, label: lang === "zh" ? y + "年" : String(y) });
				const months = [];
				const m0 = Y === lo.getFullYear() ? lo.getMonth() : 0;
				const m1 = Y === hi.getFullYear() ? hi.getMonth() : 11;
				for (let m = m0; m <= m1; m++) months.push({ value: m, label: lang === "zh" ? m + 1 + "月" : dfmt(lang, { month: "short" }, new Date(2000, m, 1)) });
				const days = [];
				const d0 = Y === lo.getFullYear() && M === lo.getMonth() ? lo.getDate() : 1;
				const d1 = Y === hi.getFullYear() && M === hi.getMonth() ? hi.getDate() : dim(Y, M);
				for (let d = d0; d <= d1; d++) days.push({ value: d, label: lang === "zh" ? d + "日" : String(d) });
				const by = { y: years, m: months, d: days };
				const vy = { y: Y, m: M, d: cur.getDate() };
				const lb = { y: t("m.form.year"), m: t("m.form.month"), d: t("m.form.day") };
				keys = mode === "month" ? (lang === "zh" ? ["y", "m"] : ["m", "y"]) : lang === "zh" ? ["y", "m", "d"] : ["m", "d", "y"];
				cols = keys.map((k) => by[k]);
				vals = keys.map((k) => vy[k]);
				labels = keys.map((k) => lb[k]);
			}
			const build = (arr) => {
				const o = {};
				keys.forEach((k, i) => (o[k] = arr[i]));
				let next;
				if (mode === "datetime") {
					const d = new Date(o.day);
					next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), o.h, o.min);
				} else {
					const y = o.y;
					const m = o.m;
					const d = mode === "month" ? 1 : Math.min(o.d, dim(y, m));
					next = new Date(y, m, d, cur.getHours(), cur.getMinutes());
				}
				return clampDate(next, lo, hi);
			};
			useReport(build(resolvePicker(cols, null, vals).vals));
			return h(ReportCtx.Provider, { value: null }, h(Picker, { className: cx("qum-datepicker", className), style, invalid, columns: cols, value: vals, onChange: (arr) => set(build(arr)), rows, labels }));
		}

		/** value / onChange: "HH:mm" 字符串。 */
		function TimePicker(props) {
			const { value, defaultValue, onChange, minuteStep = 1, min, max, rows, invalid, className, style } = props;
			const t = useT();
			const [val, set] = I.useControllable(value, defaultValue, onChange);
			const parse = (s) => {
				const m = /^(\d{1,2}):(\d{2})$/.exec(s || "");
				return m ? +m[1] * 60 + +m[2] : null;
			};
			const lo = parse(min);
			const hi = parse(max);
			let cur = parse(val);
			if (cur == null) {
				const n = new Date();
				cur = n.getHours() * 60 + n.getMinutes();
			}
			if (lo != null) cur = Math.max(lo, cur);
			if (hi != null) cur = Math.min(hi, cur);
			const hours = [];
			for (let i = 0; i < 24; i++) if ((lo == null || i >= Math.floor(lo / 60)) && (hi == null || i <= Math.floor(hi / 60))) hours.push({ value: i, label: pad2(i) });
			const mins = [];
			for (let i = 0; i < 60; i += minuteStep) mins.push({ value: i, label: pad2(i) });
			const vals = [Math.floor(cur / 60), Math.floor((cur % 60) / minuteStep) * minuteStep];
			const build = (arr) => {
				let n = arr[0] * 60 + arr[1];
				if (lo != null) n = Math.max(lo, n);
				if (hi != null) n = Math.min(hi, n);
				return pad2(Math.floor(n / 60)) + ":" + pad2(n % 60);
			};
			useReport(build(resolvePicker([hours, mins], null, vals).vals));
			return h(
				ReportCtx.Provider,
				{ value: null },
				h(Picker, {
					className: cx("qum-timepicker", className),
					style,
					invalid,
					columns: [hours, mins],
					value: vals,
					rows,
					labels: [t("m.form.hour"), t("m.form.minute")],
					onChange: (arr) => set(build(arr))
				})
			);
		}

		/* ------------------------------------------------------------ Calendar */

		/** mode: single（value: Date）| range（value: [开始, 结束]，选到一半时结束是 null）。 */
		function Calendar(props) {
			const { value, defaultValue, onChange, mode = "single", min, max, defaultMonth, weekStartsOn, invalid, className, style } = props; // eslint-disable-line no-unused-vars
			const t = useT();
			const lang = ui.getLocale() === "zh" ? "zh" : "en";
			const [val, set] = I.useControllable(value, defaultValue, onChange);
			const range = mode === "range";
			const start = range ? toDate(val && val[0]) : toDate(val);
			const end = range ? toDate(val && val[1]) : null;
			const lo = toDate(min) ? sod(toDate(min)) : null;
			const hi = toDate(max) ? sod(toDate(max)) : null;
			const [month, setMonth] = useState(() => {
				const a = start || toDate(defaultMonth) || new Date();
				return new Date(a.getFullYear(), a.getMonth(), 1);
			});
			const [dx, setDx] = useState(0);
			const [dir, setDir] = useState(0);
			const ws = weekStartsOn != null ? weekStartsOn : lang === "zh" ? 1 : 0;
			const today = sod(new Date());
			const y = month.getFullYear();
			const m = month.getMonth();
			const canPrev = !lo || new Date(y, m, 0) >= lo;
			const canNext = !hi || new Date(y, m + 1, 1) <= hi;
			const go = (n) => {
				if ((n < 0 && !canPrev) || (n > 0 && !canNext)) return false;
				setDir(n);
				setMonth(new Date(y, m + n, 1));
				return true;
			};
			const grid = useRef(null);
			env.useDrag(grid, {
				axis: "x",
				onMove: ({ dx: d }) => setDx((d > 0 && !canPrev) || (d < 0 && !canNext) ? env.rubber(d, 300) : d),
				onEnd: ({ dx: d, vx }) => {
					setDx(0);
					if (d < -50 || vx < -0.4) go(1);
					else if (d > 50 || vx > 0.4) go(-1);
				}
			});
			const pickDay = (d) => {
				haptic("select");
				if (!range) set(d);
				else if (!start || end || d < start) set([d, null]);
				else set([start, d]);
			};
			const heads = [];
			for (let i = 0; i < 7; i++) {
				const wd = (ws + i) % 7;
				const ref = new Date(2024, 0, 7 + wd); /* 2024-01-07 是周日 */
				heads.push(h("div", { key: i, role: "columnheader", className: "qum-cal-wd", "aria-label": dfmt(lang, { weekday: "long" }, ref) }, dfmt(lang, { weekday: lang === "zh" ? "narrow" : "short" }, ref)));
			}
			const offset = (new Date(y, m, 1).getDay() - ws + 7) % 7;
			const n = dim(y, m);
			const cells = [];
			for (let i = 0; i < offset; i++) cells.push(h("div", { key: "b" + i, role: "gridcell", className: "qum-cal-cell" }));
			for (let d = 1; d <= n; d++) {
				const date = new Date(y, m, d);
				const dis = (lo && date < lo) || (hi && date > hi);
				let pos;
				if (range && start && end) {
					if (sameDay(date, start) && sameDay(date, end)) pos = "single";
					else if (sameDay(date, start)) pos = "start";
					else if (sameDay(date, end)) pos = "end";
					else if (date > start && date < end) pos = "mid";
				} else if (start && sameDay(date, start)) pos = "single";
				const sel = pos === "single" || pos === "start" || pos === "end";
				const col = (offset + d - 1) % 7;
				cells.push(
					h(
						"div",
						{ key: d, role: "gridcell", "aria-selected": sel || pos === "mid", className: "qum-cal-cell", "data-range": pos, "data-col": col === 0 ? "first" : col === 6 ? "last" : undefined },
						h(
							"button",
							{
								type: "button",
								className: "qum-cal-day",
								disabled: dis || undefined,
								"data-selected": flag(sel),
								"data-today": flag(sameDay(date, today)),
								"aria-current": sameDay(date, today) ? "date" : undefined,
								"aria-label": dfmt(lang, { year: "numeric", month: "long", day: "numeric", weekday: "long" }, date),
								onClick: () => pickDay(date)
							},
							h("span", { className: "qum-cal-num" }, d)
						)
					)
				);
			}
			const rowsEls = [];
			for (let i = 0; i < cells.length; i += 7) rowsEls.push(h("div", { key: i, role: "row", className: "qum-cal-row" }, cells.slice(i, i + 7)));
			const title = dfmt(lang, { year: "numeric", month: "long" }, month);
			return h(
				"div",
				{ className: cx("qum-cal", className), style },
				h(
					"div",
					{ className: "qum-cal-head" },
					h("div", { className: "qum-cal-title", "aria-live": "polite" }, title),
					h(IconButton, { label: t("m.form.prevMonth"), disabled: !canPrev, onClick: () => go(-1) }, h(Icons.ChevronLeft)),
					h(IconButton, { label: t("m.form.nextMonth"), disabled: !canNext, onClick: () => go(1) }, h(Icons.ChevronRight))
				),
				h("div", { className: "qum-cal-wds", role: "row" }, heads),
				h(
					"div",
					{ ref: grid, className: "qum-cal-grid-wrap" },
					h(
						"div",
						{
							key: y * 12 + m,
							role: "grid",
							"aria-label": title,
							className: "qum-cal-grid",
							"data-dir": dir > 0 ? "next" : dir < 0 ? "prev" : undefined,
							"data-dragging": flag(dx !== 0),
							style: dx ? { transform: "translateX(" + dx + "px)" } : undefined
						},
						rowsEls
					)
				)
			);
		}

		/* ------------------------------------------------------------ Stepper */

		function Stepper(props) {
			const { value, defaultValue = 0, onChange, min = -Infinity, max = Infinity, step = 1, disabled, invalid, format, className, style, ...rest } = props;
			const t = useT();
			const [val, set] = I.useControllable(value, defaultValue, onChange);
			const num = Number(val) || 0;
			const cur = useRef(num);
			cur.current = num;
			const dec = decimals(step);
			const rep = useRef(null);
			const repeated = useRef(false);
			const bump = (d) => {
				const n = +clampN(cur.current + d * step, min, max).toFixed(dec);
				if (n === cur.current) return false;
				cur.current = n;
				set(n);
				haptic("select");
				return true;
			};
			const stop = () => {
				if (rep.current) {
					clearTimeout(rep.current.t);
					clearInterval(rep.current.i);
				}
				rep.current = null;
			};
			useEffect(() => stop, []);
			const btn = (d) => {
				const off = disabled || (d < 0 ? num <= min : num >= max);
				return h(
					"button",
					{
						type: "button",
						className: "qum-stepper-btn",
						disabled: off || undefined,
						"aria-label": t(d < 0 ? "m.form.decrease" : "m.form.increase"),
						onPointerDown: () => {
							stop();
							repeated.current = false;
							const r = (rep.current = {});
							r.t = setTimeout(() => {
								r.i = setInterval(() => {
									repeated.current = true;
									if (!bump(d)) stop();
								}, 80);
							}, 420);
						},
						onPointerUp: stop,
						onPointerLeave: stop,
						onPointerCancel: stop,
						onContextMenu: (e) => e.preventDefault(),
						onClick: () => {
							if (repeated.current) {
								repeated.current = false;
								return;
							}
							bump(d);
						}
					},
					h(d < 0 ? Icons.Minus : Icons.Plus, { width: 18, height: 18 })
				);
			};
			return h(
				"div",
				{ className: cx("qum-stepper", className), style, "data-disabled": flag(disabled), "data-invalid": flag(invalid) },
				btn(-1),
				h(
					"span",
					Object.assign({}, rest, {
						className: "qum-stepper-value",
						role: "spinbutton",
						tabIndex: disabled ? -1 : 0,
						"aria-valuenow": num,
						"aria-valuemin": isFinite(min) ? min : undefined,
						"aria-valuemax": isFinite(max) ? max : undefined,
						"aria-disabled": disabled || undefined,
						"aria-invalid": invalid || undefined,
						onKeyDown: (e) => {
							if (disabled) return;
							if (e.key === "ArrowUp" || e.key === "ArrowRight") {
								e.preventDefault();
								bump(1);
							} else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
								e.preventDefault();
								bump(-1);
							}
						}
					}),
					format ? format(num) : num
				),
				btn(1)
			);
		}

		/* ------------------------------------------------------------ Slider */

		function Slider(props) {
			const { value, defaultValue = 0, onChange, onChangeEnd, min = 0, max = 100, step = 1, marks, disabled, invalid, format, className, style, ...rest } = props;
			const [val, set] = I.useControllable(value, defaultValue, onChange);
			const num = clampN(Number(val) || 0, min, max);
			const cur = useRef(num);
			cur.current = num;
			const track = useRef(null);
			const dec = decimals(step);
			const ms = (marks || []).map((x) => (typeof x === "object" ? x : { value: x }));
			const markVals = ms.map((x) => x.value);
			const pct = (v) => ((v - min) / (max - min || 1)) * 100;
			const snap = (v) => +clampN(Math.round((v - min) / step) * step + min, min, max).toFixed(dec);
			const update = (v) => {
				const prev = cur.current;
				if (v === prev) return;
				cur.current = v;
				set(v);
				if (markVals.some((mk) => (prev < mk && v >= mk) || (prev > mk && v <= mk))) haptic("select");
			};
			const fromX = (x) => {
				const r = track.current.getBoundingClientRect();
				return snap(min + clampN((x - r.left) / (r.width || 1), 0, 1) * (max - min));
			};
			const labeled = ms.some((x) => x.label != null);
			// 横向拖动走 useDrag（锁定横向后才接管；嵌在可左右滑的 Tabs 里时里层优先）
			const root = useRef(null);
			const gesture = useRef(null);
			env.useDrag(root, {
				axis: "x",
				enabled: !disabled,
				onStart: (e) => {
					gesture.current = { x: e.clientX, y: e.clientY, from: cur.current, dragged: false };
				},
				onMove: ({ e }) => {
					if (gesture.current) gesture.current.dragged = true;
					update(fromX(e.clientX));
				},
				onEnd: ({ cancelled }) => {
					const g = gesture.current;
					if (g) g.dragged = true;
					if (cancelled) {
						// 被系统收走（变成滚动等）：恢复到手势开始前的值
						if (g && cur.current !== g.from) {
							cur.current = g.from;
							set(g.from);
						}
						gesture.current = null;
						return;
					}
					if (onChangeEnd) onChangeEnd(cur.current);
				}
			});
			return h(
				"div",
				{
					ref: root,
					className: cx("qum-slider", className),
					style,
					"data-disabled": flag(disabled),
					"data-invalid": flag(invalid),
					"data-labeled": flag(labeled),
					onPointerUp: (e) => {
						// 没拖动的轻点：松手时跳到点的位置（按下时不改值，竖向滚页面不会误改）
						const g = gesture.current;
						gesture.current = null;
						if (!g || g.dragged || disabled) return;
						if (Math.abs(e.clientX - g.x) > 8 || Math.abs(e.clientY - g.y) > 8) return;
						update(fromX(e.clientX));
						if (onChangeEnd) onChangeEnd(cur.current);
					},
					onPointerCancel: () => {
						gesture.current = null;
					}
				},
				h(
					"div",
					{ ref: track, className: "qum-slider-track" },
					h("div", { className: "qum-slider-fill", style: { width: pct(num) + "%" } }),
					ms.map((x) => h("i", { key: x.value, className: "qum-slider-mark", "data-on": flag(x.value <= num), style: { left: pct(x.value) + "%" } })),
					h(
						"div",
						Object.assign({}, rest, {
							className: "qum-slider-thumb",
							role: "slider",
							tabIndex: disabled ? -1 : 0,
							"aria-valuenow": num,
							"aria-valuemin": min,
							"aria-valuemax": max,
							"aria-valuetext": format ? String(format(num)) : undefined,
							"aria-disabled": disabled || undefined,
							style: { left: pct(num) + "%" },
							onKeyDown: (e) => {
								if (disabled) return;
								const k = e.key;
								let n = null;
								if (k === "ArrowRight" || k === "ArrowUp") n = num + step;
								else if (k === "ArrowLeft" || k === "ArrowDown") n = num - step;
								else if (k === "Home") n = min;
								else if (k === "End") n = max;
								if (n == null) return;
								e.preventDefault();
								update(snap(n));
								if (onChangeEnd) onChangeEnd(cur.current);
							}
						})
					)
				),
				labeled
					? h(
							"div",
							{ className: "qum-slider-labels", "aria-hidden": true },
							ms.filter((x) => x.label != null).map((x) => h("span", { key: x.value, style: { left: pct(x.value) + "%" } }, x.label))
					  )
					: null
			);
		}

		/* ------------------------------------------------------------ Uploader */

		function useObjectURL(item) {
			const file = item.url ? null : item.file;
			const url = useMemo(() => (file && /^image\//.test(file.type || "") && typeof URL !== "undefined" ? URL.createObjectURL(file) : null), [file]);
			useEffect(() => () => url && URL.revokeObjectURL(url), [url]);
			return item.url || url;
		}

		function UpTile(props) {
			const { item, index, onRemove, onRetry, onPreview, disabled, strip } = props;
			const t = useT();
			const src = useObjectURL(item);
			const st = item.status || "done";
			const name = item.name || (item.file && item.file.name) || "";
			const bytes = item.size != null ? item.size : item.file && item.file.size != null ? item.file.size : null;
			// 横条（strip）里的文件：图标块 + 名字 + 大小的一块；宫格里是图标 + 名字
			const fileFace = strip
				? h(
						"span",
						{ className: "qum-up-chip" },
						h("span", { className: "qum-up-chip-icon" }, h(Icons.File, { width: 18, height: 18 })),
						h("span", { className: "qum-up-chip-text" }, h("span", { className: "qum-up-chip-name" }, name), bytes != null ? h("span", { className: "qum-up-chip-size" }, env.ui.formatSize(bytes)) : null)
				  )
				: h("span", { className: "qum-up-file" }, h(Icons.File, { width: 22, height: 22 }), name ? h("span", null, name) : null);
			const p = item.progress == null ? null : clampN(Math.round(item.progress), 0, 100);
			return h(
				"div",
				{ className: "qum-up-item", "data-status": st, "data-kind": src ? "image" : "file" },
				h(
					"button",
					{
						type: "button",
						className: "qum-up-face",
						disabled: disabled || undefined,
						"aria-label": st === "error" ? t("m.form.failed") : st === "uploading" ? t("m.form.uploading") + (p != null ? " " + p + "%" : "") : name || t("m.form.preview", { n: index + 1 }),
						onClick: () => {
							if (st === "error") {
								if (onRetry) onRetry(item);
							} else if (onPreview) onPreview(item, index);
						}
					},
					src ? h("img", { src, alt: "", draggable: false }) : fileFace,
					st === "uploading"
						? h(
								"span",
								{ className: "qum-up-veil" },
								p != null ? h("span", { className: "qum-up-pct" }, p + "%") : h(Spin, { size: 20 }),
								p != null ? h("span", { className: "qum-up-bar" }, h("i", { style: { width: p + "%" } })) : null
						  )
						: null,
					st === "error" ? h("span", { className: "qum-up-veil", "data-error": "" }, h(Icons.Refresh, { width: 20, height: 20 }), h("span", null, t("m.form.retry"))) : null
				),
				onRemove && !disabled
					? h("button", { type: "button", className: "qum-up-del", "aria-label": t("m.form.remove") + (name ? " " + name : ""), onClick: () => onRemove(item) }, h("span", null, h(Icons.Close, { width: 12, height: 12 })))
					: null
			);
		}

		function Uploader(props) {
			const { items = [], columns = 4, maxCount = Infinity, accept = "image/*", multiple = true, capture, disabled, invalid, onAdd, onRemove, onRetry, onPreview, showCount = true, layout = "grid", addable, className, style } = props;
			const t = useT();
			const inp = useRef(null);
			const strip = layout === "strip";
			// 横条默认没有添加格（输入框的「＋」负责加）；宫格默认有
			const canAdd = (addable != null ? !!addable : !strip) && !disabled && items.length < maxCount;
			return h(
				"div",
				{ className: cx("qum-uploader", className), "data-layout": strip ? "strip" : "grid", "data-invalid": flag(invalid), style: Object.assign({ "--qum-up-cols": columns }, style) },
				items.map((it, i) => h(UpTile, { key: it.id != null ? it.id : i, item: it, index: i, onRemove, onRetry, onPreview, disabled, strip })),
				canAdd
					? h(
							"button",
							{ type: "button", className: "qum-up-add", "aria-label": t("m.form.add"), onClick: () => inp.current && inp.current.click() },
							h(Icons.Plus, { width: 24, height: 24 }),
							showCount && isFinite(maxCount) ? h("span", null, items.length + "/" + maxCount) : null
					  )
					: null,
				h("input", {
					ref: inp,
					type: "file",
					hidden: true,
					tabIndex: -1,
					accept,
					multiple,
					capture,
					onChange: (e) => {
						const files = Array.from(e.target.files || []);
						e.target.value = "";
						const room = maxCount - items.length;
						if (files.length && onAdd) onAdd(isFinite(room) ? files.slice(0, room) : files);
					}
				})
			);
		}

		/* ------------------------------------------------------------ Form */

		const FormCtx = createContext(null);
		const isEmpty = (v) => v == null || v === "" || v === false || (Array.isArray(v) && v.length === 0);

		/** const form = useForm({ name: "" })：values / setValue / validate() → { ok, values, errors } / reset() */
		function useForm(initialValues) {
			const [, force] = useState(0);
			const ref = useRef(null);
			if (!ref.current) {
				const st = { values: Object.assign({}, initialValues), errors: {}, fields: {} };
				const run = (n) => {
					const fd = st.fields[n];
					if (!fd) return;
					const v = st.values[n];
					let err = null;
					const rules = (fd.required ? [{ required: true }] : []).concat(fd.rules || []);
					const req = rules.find((r) => r.required);
					if (isEmpty(v)) {
						if (req) err = req.message || { k: fd.label ? "m.form.required" : "m.form.requiredBare", p: { label: fd.label } };
					} else {
						for (const r of rules) {
							if (r.pattern && !r.pattern.test(String(v))) err = r.message || { k: "m.form.pattern" };
							else if (r.validator) {
								const out = r.validator(v, st.values);
								if (typeof out === "string") err = out;
								else if (out === false) err = r.message || { k: "m.form.invalid" };
							}
							if (err) break;
						}
					}
					if (err) st.errors[n] = err;
					else delete st.errors[n];
				};
				const f = {
					_st: st,
					get values() {
						return Object.assign({}, st.values);
					},
					get errors() {
						return Object.assign({}, st.errors);
					},
					getValue: (n) => st.values[n],
					getError: (n) => st.errors[n] || null,
					setValue(n, v) {
						st.values[n] = v;
						if (st.errors[n]) run(n);
						f._force();
					},
					setValues(obj) {
						Object.assign(st.values, obj);
						f._force();
					},
					validateField(n) {
						run(n);
						f._force();
						return !st.errors[n];
					},
					validate() {
						Object.keys(st.fields).forEach(run);
						f._force();
						const ok = Object.keys(st.errors).length === 0;
						return { ok, values: Object.assign({}, st.values), errors: Object.assign({}, st.errors) };
					},
					reset() {
						st.values = Object.assign({}, initialValues);
						st.errors = {};
						f._force();
					}
				};
				ref.current = f;
			}
			ref.current._force = () => force((x) => x + 1);
			return ref.current;
		}

		function Form(props) {
			const { form, onSubmit, onFail, children, className, style, ...rest } = props;
			return h(
				"form",
				Object.assign({}, rest, {
					noValidate: true,
					className: cx("qum-form", className),
					style,
					onSubmit: (e) => {
						e.preventDefault();
						if (!form) return onSubmit && onSubmit();
						const r = form.validate();
						if (r.ok) {
							if (onSubmit) onSubmit(r.values);
						} else {
							haptic("error");
							const root = e.currentTarget;
							setTimeout(() => {
								const el = root.querySelector('[data-has-error] input:not([type="file"]), [data-has-error] textarea, [data-has-error] [tabindex="0"], [data-has-error] button');
								if (el && el.focus) el.focus();
							}, 0);
							if (onFail) onFail(r.errors);
						}
					}
				}),
				h(FormCtx.Provider, { value: form || null }, children)
			);
		}

		const isEvent = (x) => !!(x && typeof x === "object" && !Array.isArray(x) && !(x instanceof Date) && x.target && "value" in x.target);

		function Field(props) {
			const { name, label, required, rules, children, error, valueProp = "value", className, style } = props;
			const t = useT();
			const form = useContext(FormCtx);
			const auto = React.useId ? React.useId() : "f";
			const bound = !!(form && name);
			// 每个 Field 实例一份登记；渲染时就登记（提交前一定在），卸载时只删自己的那份
			// （同名的新 Field 已经登记过时不能删掉它；StrictMode 的卸载 / 重挂也靠下面的 effect 补回）
			const entry = useRef(null);
			if (!entry.current) entry.current = {};
			Object.assign(entry.current, { rules, required, label: typeof label === "string" ? label : "" });
			if (bound) form._st.fields[name] = entry.current;
			useEffect(() => {
				if (!bound) return undefined;
				const mine = entry.current;
				form._st.fields[name] = mine;
				return () => {
					if (form._st.fields[name] === mine) {
						delete form._st.fields[name];
						delete form._st.errors[name];
					}
				};
			}, [bound, name, form]); // eslint-disable-line
			const raw = error != null ? error : bound ? form.getError(name) : null;
			const msg = raw == null ? null : typeof raw === "object" && raw.k ? t(raw.k, raw.p) : raw;
			const only = React.Children.count(children) === 1 && React.isValidElement(children) ? children : null;
			const id = (only && only.props.id) || auto;
			let child = children;
			if (only) {
				const extra = { id };
				if (msg) {
					extra.invalid = true;
					extra["aria-describedby"] = auto + "-err";
				}
				if (bound) {
					const v = form.getValue(name);
					if (v !== undefined) extra[valueProp] = v;
					extra.onChange = (x) => {
						form.setValue(name, isEvent(x) ? x.target.value : x);
						if (only.props.onChange) only.props.onChange(x);
					};
				}
				child = React.cloneElement(only, extra);
			}
			return h(
				"div",
				{ className: cx("qum-field", className), style, "data-has-error": flag(msg) },
				label != null
					? h("label", { className: "qum-field-label", htmlFor: id }, label, required ? h("span", { className: "qum-field-req", "aria-hidden": true }, " *") : null)
					: null,
				child,
				msg ? h("div", { id: auto + "-err", className: "qum-field-error", role: "alert" }, msg) : null
			);
		}
		Form.Item = Field;

		return {
			Button,
			IconButton,
			Input,
			Textarea,
			SearchBar,
			CodeInput,
			Switch,
			Checkbox,
			Radio,
			RadioGroup,
			CheckboxGroup,
			CheckList,
			Selector,
			Picker,
			PickerSheet,
			DatePicker,
			TimePicker,
			Calendar,
			Stepper,
			Slider,
			Uploader,
			Form,
			Field,
			useForm
		};
	});
})();
