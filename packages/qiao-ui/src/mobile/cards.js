/*
 * qiao-ui 移动端：手机 App 方向稿（OpenDesign qiao-mobile-direction，12-03 定）里现有组件装不下的五种卡。
 *
 *   PendingCard / PendingCard.Item   待处理：谁 + 要我做什么 + 做了会怎样 + 最多两个就地动作；做完收成一行结果（「已发送」）
 *   ComputerBar                      电脑状态条：44 高常驻一条，在线 / 离线 / 重连中，右边「切换 / 唤醒」
 *   ConfirmCard                      对外操作前的确认（聊天里）：标题、两三行字段、两个动作，处理后是结果态
 *   HandoffCard                      交接：哪个助手、哪台电脑、做到哪一步（进度环 + 进度条），进行中 / 完成 / 失败
 *   PushCard                         主动推送：有用 / 没用 反馈，可收起
 *
 * 里面用库里现成的 Avatar、Button、Spinner、StatusDot（渲染时取 env.c.X）。颜色只读 --qu-*，尺寸读 --qum-*。
 * 卡片统一：实色 --qu-surface、细边、圆角 --qum-r-card（16）；卡里的按钮 36 高、--qum-r-sm 圆角（页面级按钮才 44）。
 * 对外操作做完只给结果（「已发送」），不给撤销。
 */
(function (root) {
	"use strict";

	root.qiaoMobileModule("cards", (env) => {
		const { React, h, I, ui, c, useT, haptic } = env;
		const { useState, useEffect, useRef, Fragment } = React;
		const cx = I.cx;
		const flag = I.flag;
		const Icons = ui.Icons;

		ui.addDicts({
			zh: {
				"m.cards.pending": "待处理",
				"m.cards.all": "全部",
				"m.cards.online": "在线",
				"m.cards.offline": "离线",
				"m.cards.reconnecting": "正在重连",
				"m.cards.switch": "切换",
				"m.cards.wake": "唤醒",
				"m.cards.confirm": "发送前确认",
				"m.cards.done": "已完成",
				"m.cards.failed": "没成功",
				"m.cards.progress": "进度 {n}%",
				"m.cards.useful": "有用",
				"m.cards.useless": "没用",
				"m.cards.expand": "展开",
				"m.cards.collapse": "收起",
				"m.cards.push": "建议"
			},
			en: {
				"m.cards.pending": "Waiting for you",
				"m.cards.all": "All",
				"m.cards.online": "Online",
				"m.cards.offline": "Offline",
				"m.cards.reconnecting": "Reconnecting",
				"m.cards.switch": "Switch",
				"m.cards.wake": "Wake",
				"m.cards.confirm": "Confirm before sending",
				"m.cards.done": "Done",
				"m.cards.failed": "Didn't work",
				"m.cards.progress": "{n}% done",
				"m.cards.useful": "Useful",
				"m.cards.useless": "Not useful",
				"m.cards.expand": "Expand",
				"m.cards.collapse": "Collapse",
				"m.cards.push": "Suggestion"
			}
		});

		const present = (x) => x != null && x !== false && x !== "";
		function avatarOf(avatar, name, size) {
			if (React.isValidElement(avatar)) return avatar;
			const label = typeof avatar === "string" ? avatar : name;
			return label && c.Avatar ? h(c.Avatar, { name: label, size }) : null;
		}

		/* ------------------------------------------------------------ 就地动作 */

		/**
		 * 卡上的动作和它的结果态（PendingCard.Item、ConfirmCard 共用）。
		 *   动作：{ key, label, variant: "primary" | "secondary" | "ghost", disabled, result, onClick }
		 *   onClick 返回 Promise：按下的那颗转圈（其它的不能点），成了 → 「做完」，失败 → 「出错」（error 写原因，动作回来可以再点）；
		 *   做完的结果字：onClick 返回 / resolve 的字符串，否则动作的 result。都没有（比如「先看看」只是打开详情）就不收起。
		 *   受控：props.state（pending | working | done | error，也认 ConfirmCard 的 cancelled / failed）、props.result、props.error 优先。
		 */
		function useCardActions(props) {
			const [own, setOwn] = useState({ state: "pending", busy: null, result: null, error: null, key: null });
			const alive = useRef(true);
			useEffect(
				() => () => {
					alive.current = false;
				},
				[]
			);
			const state = props.state || own.state;
			const run = (a) => {
				if (state === "working" || a.disabled) return;
				haptic("light");
				const finish = (v) => {
					if (!alive.current) return;
					const text = typeof v === "string" ? v : a.result;
					if (present(text)) setOwn({ state: "done", busy: null, result: text, error: null, key: a.key });
					else setOwn({ state: "pending", busy: null, result: null, error: null, key: null });
				};
				let out;
				try {
					out = a.onClick ? a.onClick() : undefined;
				} catch (e) {
					setOwn({ state: "error", busy: null, result: null, error: (e && e.message) || String(e || ""), key: a.key });
					return;
				}
				if (out && typeof out.then === "function") {
					setOwn({ state: "working", busy: a.key, result: null, error: null, key: a.key });
					out.then(finish, (e) => alive.current && setOwn({ state: "error", busy: null, result: null, error: (e && e.message) || String(e || ""), key: a.key }));
				} else if (out !== false) finish(out);
			};
			return {
				state,
				busy: props.state === "working" ? props.busyKey || own.busy : own.busy,
				result: props.result != null ? props.result : own.result,
				error: props.error != null ? props.error : own.error,
				key: own.key,
				run
			};
		}
		/** 一排动作按钮（最多两个，36 高）。 */
		function ActionRow(props) {
			const { actions, st, className } = props;
			const list = (actions || []).filter(Boolean).slice(0, 2);
			if (!list.length) return null;
			return h(
				"div",
				{ className: cx("qum-xcard-actions", className) },
				list.map((a, i) =>
					h(
						c.Button,
						{
							key: a.key != null ? a.key : i,
							className: "qum-xcard-btn",
							variant: a.variant || (i === list.length - 1 ? "primary" : "secondary"),
							size: "sm",
							loading: st.state === "working" && st.busy === (a.key != null ? a.key : i),
							disabled: a.disabled || (st.state === "working" && st.busy !== (a.key != null ? a.key : i)),
							onClick: () => st.run(Object.assign({ key: i }, a))
						},
						a.label
					)
				)
			);
		}
		/** 出错那一行（红字，role=alert）。 */
		function ErrorLine(props) {
			const t = useT();
			return h("div", { className: "qum-xcard-error", role: "alert" }, h(Icons.Warn, { width: 14, height: 14 }), h("span", null, present(props.text) ? props.text : t("m.cards.failed")));
		}

		/* ------------------------------------------------------------ PendingCard */

		/**
		 * 待处理一组：上面一行「待处理 N · 全部 ›」，下面一张卡装几条 PendingCard.Item。
		 *   title（缺省「待处理」）、count（缺省子项个数）、onAll（给了才有「全部 ›」）、allLabel
		 */
		function PendingCard(props) {
			const { title, count, onAll, allLabel, children, className, style } = props;
			const t = useT();
			const items = React.Children.toArray(children).filter(Boolean);
			const n = count != null ? count : items.length;
			const name = title || t("m.cards.pending");
			return h(
				"section",
				{ className: cx("qum-pending", className), style, "aria-label": typeof name === "string" ? name : undefined },
				h(
					"div",
					{ className: "qum-pending-head" },
					h("h2", { className: "qum-pending-title" }, name),
					n > 0 ? h("span", { className: "qum-pending-count" }, n > 99 ? "99+" : n) : null,
					onAll ? h("button", { type: "button", className: "qum-pending-all", onClick: onAll }, allLabel || t("m.cards.all"), h(Icons.ChevronRight, { width: 14, height: 14 })) : null
				),
				items.length ? h("div", { className: "qum-xcard qum-pending-box" }, items) : null
			);
		}

		/**
		 * 一条待处理。avatar（元素或名字）、name、kind（种类小标签：发邮件 / 提问）、text（要我做什么）、
		 * consequence（做了会怎样，一行小字；consequenceInline 时接在 text 后面「· 选完就开始」）、
		 * actions（最多两个，见 useCardActions；问题选项就是两颗 secondary）、state / result / error（受控）、onStateChange(state)。
		 * 做完收成一行：小头像 + 名字 + 结果（「已发送」「已选：按上周」）+ 完成点。
		 */
		function PendingItem(props) {
			const { avatar, name, kind, text, consequence, consequenceInline, actions, onStateChange, className, style } = props;
			const st = useCardActions(props);
			const last = useRef(st.state);
			useEffect(() => {
				if (last.current !== st.state) {
					last.current = st.state;
					if (onStateChange) onStateChange(st.state);
				}
			}, [st.state]); // eslint-disable-line
			if (st.state === "done") {
				return h(
					"article",
					{ className: cx("qum-pending-item", className), style, "data-state": "done" },
					h(
						"div",
						{ className: "qum-pending-done", role: "status" },
						avatarOf(avatar, name, 24),
						h("span", { className: "qum-pending-done-name" }, name),
						h("span", { className: "qum-pending-done-result" }, st.result),
						c.StatusDot ? h(c.StatusDot, { status: "done", size: 16 }) : null
					)
				);
			}
			return h(
				"article",
				{ className: cx("qum-pending-item", className), style, "data-state": st.state, "aria-busy": st.state === "working" || undefined },
				h(
					"div",
					{ className: "qum-pending-main" },
					avatarOf(avatar, name, 36),
					h(
						"div",
						{ className: "qum-pending-text" },
						h("div", { className: "qum-pending-name" }, h("span", { className: "qum-pending-name-text" }, name), present(kind) ? h("span", { className: "qum-pending-kind" }, kind) : null),
						h(
							"p",
							{ className: "qum-pending-copy" },
							text,
							present(consequence) ? h("span", { className: "qum-pending-consequence", "data-inline": flag(consequenceInline) }, consequenceInline ? "· " : null, consequence) : null
						),
						st.state === "error" ? h(ErrorLine, { text: st.error }) : null
					)
				),
				h(ActionRow, { actions, st })
			);
		}
		PendingCard.Item = PendingItem;

		/* ------------------------------------------------------------ ComputerBar */

		/**
		 * 电脑状态条（44 高，--qu-surface-2 实底，12 圆角）：电脑图标、名字、状态点 + 一句，右边一个文字钮。
		 *   name、state: "online" | "offline" | "reconnecting"、stateText（换掉「在线 / 离线 / 正在重连」）
		 *   onAction + actionLabel（缺省 在线「切换」、离线「唤醒」，重连中不出）；icon 换掉电脑图标
		 */
		function ComputerBar(props) {
			const { name, state = "online", stateText, onAction, actionLabel, icon, className, style } = props;
			const t = useT();
			const label = present(stateText) ? stateText : t(state === "offline" ? "m.cards.offline" : state === "reconnecting" ? "m.cards.reconnecting" : "m.cards.online");
			const act = actionLabel || (state === "offline" ? t("m.cards.wake") : state === "online" ? t("m.cards.switch") : null);
			return h(
				"div",
				{ className: cx("qum-computer", className), style, "data-state": state, role: "group", "aria-label": [name, label].filter(Boolean).join(" · ") },
				h("span", { className: "qum-computer-icon", "aria-hidden": true }, icon || h(Icons.Laptop, { width: 18, height: 18 })),
				h("span", { className: "qum-computer-name" }, name),
				h(
					"span",
					{ className: "qum-computer-state" },
					state === "reconnecting" && c.Spinner ? h("span", { className: "qum-computer-spin", "aria-hidden": true }, h(c.Spinner, { size: 12 })) : c.StatusDot ? h(c.StatusDot, { status: state === "offline" ? "offline" : "online", size: 7 }) : null,
					h("span", null, label)
				),
				onAction && act ? h("button", { type: "button", className: "qum-computer-act", onClick: onAction }, act, h(Icons.ChevronRight, { width: 14, height: 14 })) : null
			);
		}

		/* ------------------------------------------------------------ ConfirmCard */

		/**
		 * 对外操作前的确认（放在聊天里）。head（缺省「发送前确认」）+ icon、title（「把这封邮件发给华信李总？」）、
		 * fields: [{ label, value }]（两三行）、actions（两个；同意的那个给 result「已发送」，取消的给 result「已取消」）。
		 * 状态：pending → working（按下那颗转圈）→ done（动作换成一行结果 + 完成点）/ error（红字一行，动作回来）。
		 * 受控：state（pending | working | done | cancelled | failed）、result、error。
		 */
		function ConfirmCard(props) {
			const { head, icon, title, fields, actions, className, style } = props;
			const t = useT();
			const mapped = Object.assign({}, props, { state: props.state === "failed" ? "error" : props.state === "cancelled" ? "done" : props.state });
			const st = useCardActions(mapped);
			const cancelled = props.state === "cancelled" || (st.state === "done" && st.key != null && (actions || []).some((a, i) => (a.key != null ? a.key : i) === st.key && a.cancel));
			const rows = (fields || []).filter(Boolean);
			return h(
				"section",
				{ className: cx("qum-xcard qum-confirm", className), style, "data-state": cancelled ? "cancelled" : st.state, "aria-busy": st.state === "working" || undefined, "aria-label": typeof title === "string" ? title : undefined },
				h("div", { className: "qum-confirm-head" }, h("span", { className: "qum-confirm-icon", "aria-hidden": true }, icon || h(Icons.Send, { width: 12, height: 12 })), h("span", null, head || t("m.cards.confirm"))),
				present(title) ? h("h3", { className: "qum-confirm-title" }, title) : null,
				rows.length
					? h(
							"dl",
							{ className: "qum-confirm-fields" },
							rows.map((f, i) => h("div", { key: i, className: "qum-confirm-field" }, h("dt", null, f.label), h("dd", null, f.value)))
					  )
					: null,
				st.state === "error" ? h(ErrorLine, { text: st.error }) : null,
				st.state === "done"
					? h(
							"div",
							{ className: "qum-confirm-result", role: "status", "data-cancelled": flag(cancelled) },
							c.StatusDot ? h(c.StatusDot, { status: cancelled ? "offline" : "done", size: 16 }) : null,
							h("span", null, present(st.result) ? st.result : t("m.cards.done"))
					  )
					: h(ActionRow, { actions, st })
			);
		}

		/* ------------------------------------------------------------ HandoffCard */

		/**
		 * 交接：哪个助手（avatar、name）、哪台电脑（computer）、做到哪一步（step，右边 stepIndex / stepCount「3/4」）、
		 * progress（0–100：进度环 34 + 进度条 4；不给就不画环和条，右上只有一个状态点：进行中在忙、失败红、完成绿勾）。state: "running"（缺省）| "done"（环换成完成点、条满、绿）| "failed"（红，error 一行）。
		 * onClick：整卡可点（打开那边的对话）。
		 */
		function HandoffCard(props) {
			const { avatar, name, computer, step, stepIndex, stepCount, progress, state = "running", error, onClick, className, style } = props;
			const t = useT();
			// 没给 progress（不知道做到几成）：不画进度环和进度条，进行中右上是一个在忙的状态点
			const known = progress != null && progress !== false;
			const p = state === "done" ? 100 : Math.max(0, Math.min(100, Math.round(progress || 0)));
			const pct = t("m.cards.progress", { n: p });
			const ring =
				state === "done" && c.StatusDot
					? h(c.StatusDot, { status: "done", size: known ? 34 : 16, label: t("m.cards.done") })
					: !known
					? c.StatusDot
						? h(c.StatusDot, { status: state === "failed" ? "error" : "working", size: 10, className: "qum-handoff-state" })
						: null
					: h("span", { className: "qum-handoff-ring", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": p, "aria-label": pct, style: { "--qum-p": p } });
			const body = [
				h(
					"div",
					{ key: "h", className: "qum-handoff-head" },
					avatarOf(avatar, name, 32),
					h(
						"div",
						{ className: "qum-handoff-id" },
						h("strong", null, name),
						present(computer) ? h("small", null, h(Icons.Laptop, { width: 12, height: 12 }), h("span", null, computer)) : null
					),
					ring
				),
				present(step)
					? h(
							"div",
							{ key: "s", className: "qum-handoff-step" },
							h("span", null, step),
							stepIndex != null && stepCount ? h("em", null, stepIndex + "/" + stepCount) : null
					  )
					: null,
				known ? h("div", { key: "b", className: "qum-handoff-bar", "aria-hidden": true }, h("i", { style: { width: p + "%" } })) : null,
				state === "failed" ? h(ErrorLine, { key: "e", text: error }) : null
			];
			return h(
				onClick ? "button" : "section",
				{ type: onClick ? "button" : undefined, className: cx("qum-xcard qum-handoff", onClick && "qum-press", className), style, "data-state": state, onClick },
				body
			);
		}

		/* ------------------------------------------------------------ PushCard */

		/**
		 * 小巧的主动推送：头一行（小头像、名字、时间）、正文、「有用 / 没用」两个反馈钮。
		 *   feedback / onFeedback("useful" | "useless")：点过的那颗按下（aria-pressed），另一颗收起（答过就只留选中的）；再点同一颗不变
 *   note：跟在选中那颗后面、同一排的一小段灰字（比如「没用」之后选的原因）；没答过时不出
		 *   feedback={false} 或 showFeedback={false}：不出「有用 / 没用」这一排（占位、还不能反馈时）
		 *   collapsible：头一行是一颗按钮，点了收起（只留头一行 + 正文第一行）/ 展开；collapsed / defaultCollapsed / onCollapsedChange
		 */
		function PushCard(props) {
			const { avatar, name, time, children, text, onFeedback, collapsible, showFeedback = props.feedback !== false, note, className, style } = props;
			const t = useT();
			const [fb, setFb] = I.useControllable(props.feedback === false ? undefined : props.feedback, null, onFeedback);
			const [closed, setClosed] = I.useControllable(props.collapsed, !!props.defaultCollapsed, props.onCollapsedChange);
			const uid = (React.useId ? React.useId() : "qum-push").replace(/:/g, "");
			const body = present(children) ? children : text;
			const headInner = [
				avatarOf(avatar, name, 20),
				h("strong", { key: "n" }, name),
				present(time) ? h("time", { key: "t" }, time) : null,
				collapsible ? h(closed ? Icons.ChevronDown : Icons.ChevronUp, { key: "c", width: 14, height: 14, className: "qum-push-chev" }) : null
			];
			const pick = (v) => {
				if (fb === v) return;
				haptic("select");
				setFb(v);
			};
			return h(
				"section",
				{ className: cx("qum-xcard qum-push", className), style, "data-collapsed": flag(collapsible && closed), "aria-label": typeof name === "string" ? name + " · " + t("m.cards.push") : undefined },
				collapsible
					? h("button", { type: "button", className: "qum-push-head", "aria-expanded": !closed, "aria-controls": uid, "aria-label": (closed ? t("m.cards.expand") : t("m.cards.collapse")) + (typeof name === "string" ? " · " + name : ""), onClick: () => setClosed(!closed) }, headInner)
					: h("div", { className: "qum-push-head" }, headInner),
				h("div", { id: uid, className: "qum-push-body" }, body),
				(collapsible && closed) || !showFeedback
					? null
					: h(
							"div",
							{ className: "qum-push-actions" },
							["useful", "useless"]
								.filter((v) => fb == null || fb === v)
								.map((v) =>
									h(
										"button",
										{ key: v, type: "button", className: "qum-push-btn", "aria-pressed": fb === v, onClick: () => pick(v) },
										h(v === "useful" ? Icons.ThumbUp : Icons.ThumbDown, { width: 16, height: 16 }),
										h("span", null, t(v === "useful" ? "m.cards.useful" : "m.cards.useless"))
									)
								),
							fb != null && present(note) ? h("span", { key: "note", className: "qum-push-note" }, note) : null
					  )
			);
		}

		return { PendingCard, PendingItem, ComputerBar, ConfirmCard, HandoffCard, PushCard };
	});
})(typeof globalThis !== "undefined" ? globalThis : this);
