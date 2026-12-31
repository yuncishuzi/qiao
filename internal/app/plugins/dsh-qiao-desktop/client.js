window.__ModuleLoader__.load({
  id: "dsh-qiao-desktop",
  factory: (require) => {
    const React = require("react");
    const ui = require("dsh-qiao-ui");
    const h = React.createElement;
    const { useEffect, useLayoutEffect, useRef, useState } = React;
    const NS = "qiaoWatch";
    const POLL_MS = 2500;
    const ROUTE = "api/qiao-watch";
    const DICTS = {
      zh: {
        each: "每次变化提醒", once: "等到变化后结束", still: "等到稳定后结束", continuous: "持续监听",
        doingOperate: "正在操作 {app}", doingBackground: "后台在做：{what}", doingWatch: "盯着 {what}", doingMore: "{text} 等 {count} 项",
        rowMark: "有事在做",
        title: "持续监听", source: "监听来源", archived: "已结束监听", area: "范围 · {area}", pending: "{count} 项记录",
        lastSeen: "最近检查 {time}", expires: "有效至 {time}", gap: "从 {time} 起可能有遗漏",
        listening: "监听中", degraded: "低频检查", recovering: "正在补查", interrupted: "已中断", stopped: "已停止",
        monitorMode: "仅监听",
        stop: "停止监听", dismiss: "移除任务和明细", stopAll: "停止本会话全部监听",
        stopProof: "停止本会话中的所有持续监听。重新监听前，期间的变化可能无法补查。",
        confirm: "确定", cancel: "取消",
        failedRequest: "更新失败，请稍后重试。", failedView: "连接中断，暂时无法确认监听状态。",
        directDoing: "在做…", directDone: "做好了", directFailed: "没做成",
        quickTitle: "快捷输入", quickLead: "开口就用", quickTail: "说一句，电脑替你动手", quickEmpty: "还没有记录", quickEarlier: "更早", quickFailed: "没能读取", quickRetry: "重试",
        quickAll: "全部", quickRunning: "在做", quickBroken: "没做成", quickSearch: "搜说过的话和结果", quickNone: "没有找到",
        quickToday: "今天", quickYesterday: "昨天", quickThen: "后来又说了 {n} 句", quickAgain: "再说一次",
      },
      en: {
        each: "Notify on each change", once: "Wait for a change", still: "Wait until stable", continuous: "Continuous monitoring",
        doingOperate: "Working in {app}", doingBackground: "In the background: {what}", doingWatch: "Watching {what}", doingMore: "{text} +{count}",
        rowMark: "Working on something",
        title: "Continuous monitoring", source: "Monitoring source", archived: "Finished monitor", area: "Scope · {area}", pending: "{count} records",
        lastSeen: "Last checked {time}", expires: "Expires {time}", gap: "Possible gap since {time}",
        listening: "Listening", degraded: "Checking less often", recovering: "Checking for missed changes", interrupted: "Interrupted", stopped: "Stopped",
        monitorMode: "Monitor only",
        stop: "Stop monitoring", dismiss: "Dismiss and clear details", stopAll: "Stop all monitoring in this chat",
        stopProof: "All continuous monitoring in this chat will stop. Changes before you restart may be missed.",
        confirm: "Confirm", cancel: "Cancel",
        failedRequest: "Couldn't update monitoring. Try again.", failedView: "Disconnected. Monitoring status is temporarily unavailable.",
        directDoing: "Working…", directDone: "Done", directFailed: "Couldn't do it",
        quickTitle: "Quick input", quickLead: "Just say it with", quickTail: "One sentence, and your computer does it", quickEmpty: "Nothing yet", quickEarlier: "Earlier", quickFailed: "Couldn't load", quickRetry: "Retry",
        quickAll: "All", quickRunning: "Working", quickBroken: "Not done", quickSearch: "Search what you said and the results", quickNone: "Nothing found",
        quickToday: "Today", quickYesterday: "Yesterday", quickThen: "{n} more after that", quickAgain: "Say it again",
      },
    };
    const monitorTone = { listening: "ok", degraded: "warn", recovering: "busy", interrupted: "danger", stopped: "idle" };
    const VALID_OPS = new Set(["view", "stop", "dismiss", "stopAll"]);
    const plain = (value, max) => typeof value === "string"
      ? value.replace(/[\u0000-\u0008\u000B-\u001F\u007F\u202A-\u202E\u2066-\u2069]/gu, "").slice(0, max)
      : "";
    const time = value => Number.isFinite(value) && value > 0 && value <= 8.64e15 ? value : null;
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    const id = value => typeof value === "string" && value.length > 0 && value.length <= 256 &&
      !/[\u0000-\u001F\u007F]/u.test(value) && plain(value, 256) === value;
    const showTime = value => new Date(value).toLocaleString(undefined, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

    const finished = row => row.closed || row.status === "stopped" || row.expires === null && row.status === "interrupted";

    function viewOf(input) {
      if (!Array.isArray(input)) return [];
      const seen = new Set();
      return input.filter(row => id(row?.id) && typeof row.status === "string" && Object.hasOwn(monitorTone, row.status)).flatMap(row => {
        if (seen.has(row.id)) return [];
        seen.add(row.id);
        return [{
          mode: ["once", "each", "continuous", "still"].includes(row.mode) ? row.mode : "",
          id: row.id, label: plain(row.label, 160), area: plain(row.area, 160), status: row.status, count: count(row.count),
          lastSeenAt: time(row.lastSeenAt), expires: time(row.expires), gapSince: time(row.gapSince),
          closed: row.closed === true,
        }];
      });
    }

    function requestOf(sessionId, op, row) {
      if (!id(sessionId) || !VALID_OPS.has(op)) throw new Error("Invalid monitoring operation");
      if (op === "view") return { sessionId, op };
      if (!id(row?.id)) throw new Error("Missing subscription");
      return { sessionId, op, id: row.id };
    }

    async function post(body, signal, fetchImpl = (...args) => fetch(...args)) {
      const response = await fetchImpl(ROUTE, {
        method: "POST", credentials: "same-origin", signal,
        headers: { "content-type": "application/json", "x-qiao-watch": "1" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error("Monitoring request failed");
      const result = await response.json();
      if (result?.ok !== true) throw new Error("Invalid monitoring response");
      if (!Array.isArray(result.value)) throw new Error("Invalid conversation");
      return viewOf(result.value);
    }

    // Every mounted conversation has its own request lifecycle. A stale read cannot replace a newer result.
    // 只在需要时定时刷新（want）：会话里没有在跑的监听、也没在回话时不查，免得每个会话一直轮询。
    function createFeed(sessionId, onView, onError, request = post, every = setInterval, clear = clearInterval) {
      const payload = (op, row) => requestOf(sessionId, op, row);
      let closed = false;
      let pending = null;
      let mutation = null;
      let tick = null;
      function poll() {
        if (closed || pending || mutation) return;
        const read = new AbortController();
        pending = read;
        void Promise.resolve().then(() => {
          read.signal.throwIfAborted();
          return request(payload("view"), read.signal);
        }).then(value => {
          if (!closed && pending === read) onView(value);
        }, () => {
          if (!closed && pending === read) onError("failedView");
        }).finally(() => { if (pending === read) pending = null; });
      }
      poll();
      return {
        refresh: poll,
        want(on) {
          if (closed) return;
          if (on && tick === null) tick = every(poll, POLL_MS);
          else if (!on && tick !== null) { clear(tick); tick = null; }
        },
        async act(op, row) {
          if (closed || mutation) return false;
          pending?.abort();
          pending = null;
          const change = new AbortController();
          mutation = change;
          try {
            const value = await request(payload(op, row), change.signal);
            if (closed) return false;
            onView(value);
            return true;
          } catch {
            if (!closed) onError("failedRequest");
            return false;
          } finally {
            mutation = null;
          }
        },
        dispose() {
          closed = true;
          if (tick !== null) clear(tick);
          tick = null;
          pending?.abort();
          mutation?.abort();
        },
      };
    }

    const CHANGED = "qiao:watch-changed";
    // lucide:workflow（Iconify，ISC）
    function WatchIcon({ size = 22 } = {}) {
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
        h("rect", { width: 8, height: 8, x: 3, y: 3, rx: 2 }), h("path", { d: "M7 11v4a2 2 0 0 0 2 2h4" }), h("rect", { width: 8, height: 8, x: 13, y: 13, rx: 2 }));
    }

    /**
     * 会话里的监听条（输入框上面）：盯着什么、停。Bot 顶栏、会话顶栏点开的框里也用它（opened：直接展开）。
     */
    function createDock(t, opened = false) {
      function WatchPanel({ sessionId, running = false }) {
        const [rows, setRows] = useState([]);
        const [expanded, setExpanded] = useState(opened);
        const [dialog, setDialog] = useState(null);
        const [busy, setBusy] = useState(false);
        const [failure, setFailure] = useState("");
        const feed = useRef(null);
        const seen = useRef("");
        useEffect(() => {
          const next = createFeed(sessionId, value => {
            setRows(value);
            setFailure(old => old === "failedView" ? "" : old);
          }, setFailure);
          feed.current = next;
          return () => { feed.current = null; next.dispose(); };
        }, [sessionId]);
        const activeRows = rows.filter(row => !finished(row));
        const active = activeRows.length;
        // 有在跑的监听、或者这一轮正在回话（可能刚开始盯）时才定时刷新；回完话再看一次。
        const wanted = running || active > 0;
        useEffect(() => { feed.current?.want(wanted); }, [wanted]);
        useEffect(() => { if (!running) feed.current?.refresh(); }, [running]);
        // 看到监听有变化：告诉顶栏和侧栏会话行的标记再查一次。
        useEffect(() => {
          const mark = rows.map(row => row.id + ":" + row.status ).join(",");
          if (mark !== seen.current) {
            seen.current = mark;
            globalThis.dispatchEvent?.(new Event(CHANGED));
          }
        }, [rows]);

        if (!rows.length) return null;
        const close = () => { if (!busy) setDialog(null); };
        const act = async (op, row) => {
          if (!feed.current || busy) return;
          setFailure("");
          setBusy(true);
          try {
            const ok = await feed.current.act(op, row);
            if (ok) setDialog(null);
            return ok;
          } finally {
            setBusy(false);
          }
        };
        const current = dialog?.row ? rows.find(row => row.id === dialog.row.id) : null;
        const allowed = current && !finished(current);
        const button = (label, click, props = {}) => h(ui.Button, { key: label, size: "sm", disabled: busy, onClick: click, ...props }, t(label));
        const lines = row => [finished(row) ? button("dismiss", () => act("dismiss", row), { variant: "ghost" }) :
          button("stop", () => act("stop", row), { variant: "ghost" })];
        const timeLabel = (key, value) => value ? t(key, { time: showTime(value) }) : null;
        const renderRow = row => h("li", { key: row.id, className: "qwatch-row" },
          h("div", { className: "qwatch-title" }, h("strong", null, row.label || t(finished(row) ? "archived" : "source") + " · " + row.id.slice(0, 8)),
            h(ui.Status, { tone: monitorTone[row.status] }, t(row.status))),
          h("div", { className: "qwatch-meta" }, [
            row.area && t("area", { area: row.area }), t(row.mode || "monitorMode"),
            t("pending", { count: row.count }), timeLabel("lastSeen", row.lastSeenAt), row.expires - Date.now() < 2 * 86_400_000 && timeLabel("expires", row.expires),
          ].filter(Boolean).join(" · ")),
          row.gapSince ? h("p", { className: "qwatch-warning" }, timeLabel("gap", row.gapSince)) : null,
          h("div", { className: "qwatch-actions" }, lines(row)));
        const footer = dialog ? [
          button("cancel", close, { variant: "ghost" }),
          button("confirm", () => act("stopAll", current), { disabled: busy || !allowed || failure === "failedView", variant: "danger" }),
        ] : null;
        const modal = dialog ? h(ui.Dialog, { open: true, title: t("stopAll"), onClose: close, footer, width: 460 },
          h("p", null, t("stopProof")), failure ? h("p", { role: "status", className: "qwatch-warning" }, t(failure)) : null) : null;
        return h("section", { className: "qwatch-dock", "aria-label": t("title") },
          h("div", { className: "qwatch-header" }, h(ui.Button, { size: "sm", variant: "ghost",
            "aria-expanded": expanded, iconRight: h(expanded ? ui.Icons.ChevronUp : ui.Icons.ChevronDown),
            onClick: () => setExpanded(value => !value) }, t("title"), " · ", active)),
          failure ? h("p", { className: "qwatch-warning", role: "status" }, t(failure)) : null,
          expanded ? h("ul", { className: "qwatch-list" }, rows.map(renderRow)) : null,
          expanded && active ? button("stopAll", () => setDialog({ type: "stopAll", row: activeRows[0] }), { variant: "danger-soft" }) : null,
          modal);
      }
      // session 是 dsh 输入区交给 conversation.input.dock 的会话快照（公开的 InputZone），running 表示这一轮在回话。
      return function Watching({ sessionId, session }) {
        return id(sessionId) ? h(WatchPanel, { key: sessionId, sessionId, running: session?.running === true }) : null;
      };
    }

    const CSS = [
      ".qwatch-rowmark{display:inline-grid;place-items:center;width:var(--qu-s-4);height:var(--qu-s-4);color:var(--qu-muted)}",
      ".qwatch-dock{flex:none;box-sizing:border-box;width:calc(100% - 2 * var(--dsh-composer-side-clearance,0px));max-width:var(--dsh-composer-card-max-width,776px);margin:0 auto var(--qu-s-1);padding:0 var(--dsh-composer-dock-inset,8px);font-size:var(--qu-fs-sm);overflow-wrap:anywhere}",
      ".qwatch-header,.qwatch-title,.qwatch-actions{display:flex;flex-wrap:wrap;align-items:center;gap:var(--qu-s-2)}",
      ".qwatch-list{margin:var(--qu-s-2) 0;padding:0;list-style:none;display:grid;gap:var(--qu-s-2);max-height:min(34vh,320px);overflow:auto}",
      ".qwatch-row{display:grid;gap:var(--qu-s-1);min-width:0;padding:var(--qu-s-2);border:1px solid var(--qu-border);border-radius:var(--qu-r-md)}",
      ".qwatch-meta{color:var(--qu-muted)}",
      ".qwatch-warning{margin:var(--qu-s-1) 0;color:var(--qu-danger-text)}",
      ".qdirect{display:flex;flex-direction:column;align-items:flex-end;gap:var(--qu-s-2);overflow-wrap:anywhere}",
      ".qdirect-said{max-width:min(70%,525px);padding:var(--qu-s-2) var(--qu-s-4);border-radius:var(--qu-r-lg);background:var(--qu-fill);white-space:pre-wrap}",
      ".qdirect-done{align-self:flex-start;color:var(--qu-muted)}.qdirect[data-state=error] .qdirect-done{color:var(--qu-danger-text)}",
      // 「快捷输入」页（用户 12-22 选的时间轴）：整页滚动，页头照扩展页；一件事一行：几点、轴上一个点、第一句话、后来说的（收着）、结果
      ".qquick{width:100%;height:100%;min-width:0;min-height:0;overflow-x:hidden;overflow-y:auto;scrollbar-gutter:stable;background:var(--qu-bg);color:var(--qu-fg);font-size:var(--qu-fs-md);line-height:var(--qu-lh-md-loose);container:qquick / inline-size}",
      ".qquick-in{box-sizing:border-box;width:100%;max-width:calc(776px + 2 * clamp(24px,4vw,48px));margin:0 auto;padding:22px clamp(24px,4vw,48px) var(--qu-s-8)}",
      "[data-platform='darwin'] .qquick-in{padding-top:calc(22px + var(--dsh-frame-top-clearance,0px))}",
      "[data-platform='darwin'] .qquick-top{-webkit-app-region:drag}[data-platform='darwin'] .qquick-top :is(button,input,label,[data-window-drag-recall]){-webkit-app-region:no-drag}",
      ".qquick-top .qu-hero-bar>.qu-tabs{flex:1 1 auto;min-width:0}.qquick-search{flex:none;width:260px}",
      "@container qquick (max-width:700px){.qquick-search{flex:1 1 100%;width:auto}}",
      ".qquick-list{display:flex;flex-direction:column;padding-top:var(--qu-s-4)}",
      ".qquick-more{align-self:center;margin-top:var(--qu-s-3)}",
      ".qquick-day{margin:var(--qu-s-5) 0 var(--qu-s-1);color:var(--qu-subtle);font-size:var(--qu-fs-xs);line-height:var(--qu-lh-xs);font-weight:var(--qu-fw-medium)}.qquick-day:first-child{margin-top:var(--qu-s-1)}",
      ".qquick-item{position:relative;display:grid;grid-template-columns:44px 20px minmax(0,1fr) auto;column-gap:var(--qu-s-2);padding:10px var(--qu-s-2) 14px 0;border-radius:var(--qu-r-lg);cursor:pointer;overflow-wrap:anywhere}",
      ".qquick-item:hover{background:var(--qu-hover)}",
      ".qquick-time{padding-top:2px;text-align:right;color:var(--qu-subtle);font-size:var(--qu-fs-xs);font-variant-numeric:tabular-nums}",
      // 点和竖线：线从这个点下面接到下一个点上面，一天的最后一件不画
      ".qquick-dot{position:relative;display:flex;justify-content:center;padding-top:6px}",
      ".qquick-dot::before{content:'';box-sizing:border-box;width:12px;height:12px;border:2px solid var(--qu-primary);border-radius:50%}",
      ".qquick-item[data-last=false] .qquick-dot::after{content:'';position:absolute;top:22px;bottom:-26px;left:50%;width:1px;margin-left:-.5px;background:var(--qu-border)}",
      ".qquick-item[data-state=failed] .qquick-dot::before{border-color:var(--qu-danger-text)}",
      ".qquick-item[data-state=running] .qquick-dot::before{border-style:dashed;animation:qquick-turn 3s linear infinite}@keyframes qquick-turn{to{transform:rotate(360deg)}}",
      "@media (prefers-reduced-motion:reduce){.qquick-item[data-state=running] .qquick-dot::before{animation:none}}",
      ".qquick-said{all:unset;cursor:pointer;font-weight:var(--qu-fw-medium);white-space:pre-wrap}.qquick-said:focus-visible{outline:2px solid var(--qu-primary);outline-offset:2px;border-radius:var(--qu-r-sm)}",
      ".qquick-then{color:var(--qu-muted);font-size:var(--qu-fs-sm);cursor:default}.qquick-then summary{display:inline-flex;align-items:center;gap:var(--qu-s-1);color:var(--qu-subtle);font-size:var(--qu-fs-xs);list-style:none;cursor:pointer}",
      ".qquick-then summary::-webkit-details-marker{display:none}.qquick-then summary:hover{color:var(--qu-fg)}.qquick-then summary svg{transition:transform .15s}.qquick-then[open] summary svg{transform:rotate(180deg)}",
      ".qquick-then ul{margin:2px 0 var(--qu-s-1);padding-left:var(--qu-s-4)}",
      ".qquick-reply{color:var(--qu-muted);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}.qquick-reply .qu-md{font:inherit;color:inherit}.qquick-reply .qu-md :is(p,ul,ol){margin-top:0;margin-bottom:0}.qquick-reply .qu-md strong{color:var(--qu-fg)}",
      ".qquick-item[data-full] .qquick-reply{display:block}",
      ".qquick-item[data-state=failed] .qquick-reply{color:var(--qu-danger-text)}",
      ".qquick-act{display:flex;align-self:start;opacity:0;transition:opacity .12s}.qquick-item:is(:hover,:focus-within) .qquick-act{opacity:1}@media (hover:none){.qquick-act{opacity:1}}",
    ].join("");
    /** 一个 Bot 的会话（当前那段在前，再加以前的几段），最多 ACTIVITY_MAX 个。 */
    const ACTIVITY_MAX = 50;
    function botSessions(bot) {
      const ids = [bot?.sessionId ?? bot?.id, ...(Array.isArray(bot?.parts) ? [...bot.parts].reverse() : [])];
      return [...new Set(ids.filter(id))].slice(0, ACTIVITY_MAX);
    }
    /**
     * Bot 顶栏那一个按钮上写什么：正在操作的应用 > 后台在做的事 > 盯着的应用；不止一件时加「等 N 项」。
     * 什么都没在做回 null（顶栏不放按钮）。纯函数。
     */
    function doingText(t, value) {
      const items = [
        ...(value?.operating ?? []).map(item => plain(item?.app, 60) ? t("doingOperate", { app: plain(item.app, 60) }) : ""),
        ...(value?.background ?? []).map(item => {
          const what = plain(item?.goal, 40) || plain(item?.app, 60);
          return what ? t("doingBackground", { what }) : "";
        }),
        ...(value?.watching ?? []).map(item => {
          const what = plain(item?.app, 60) || plain(item?.label, 40) || plain(item?.goal, 40);
          return what ? t("doingWatch", { what }) : "";
        }),
      ].filter(Boolean);
      if (!items.length) return null;
      return items.length === 1 ? items[0] : t("doingMore", { text: items[0], count: items.length });
    }
    async function readActivity(sessionIds, signal, fetchImpl = (...args) => fetch(...args)) {
      const response = await fetchImpl(ROUTE, {
        method: "POST", credentials: "same-origin", signal,
        headers: { "content-type": "application/json", "x-qiao-watch": "1" },
        body: JSON.stringify({ op: "activity", sessionIds }),
      });
      if (!response.ok) throw new Error("Monitoring request failed");
      const result = await response.json();
      if (result?.ok !== true) throw new Error("Invalid activity");
      return result.value;
    }
    /** 有事在做时 ACTIVE_MS 查一次（应用会换），没事时 IDLE_MS；窗口在后台不查，回到前台、监听有变化时马上查。 */
    const ACTIVE_MS = 3000, IDLE_MS = 8000;
    /** 这几个会话在做的事（操作哪个应用、后台在做、盯着什么）写成一句话，和有没有在盯的；都没有时 text 是 null。 */
    function useDoing(t, sessions) {
      const [doing, setDoing] = useState({ text: null, watching: false });
      useEffect(() => {
        let timer = null, pending = null, closed = false;
        const ids = sessions ? sessions.split("\n") : [];
        const read = async () => {
          if (timer !== null) { clearTimeout(timer); timer = null; }
          if (closed || pending || !ids.length) return;
          if (document.visibilityState === "hidden") return;
          const request = pending = new AbortController();
          let next = null, ok = false;
          try {
            const value = await readActivity(ids, request.signal);
            next = { text: doingText(t, value), watching: Boolean(value?.watching?.length) };
            ok = true;
          } catch { /* 读不到就先不改 */ } finally { pending = null; }
          if (closed) return;
          if (ok) setDoing(old => old.text === next.text && old.watching === next.watching ? old : next);
          timer = setTimeout(read, ok && next.text ? ACTIVE_MS : IDLE_MS);
        };
        const wake = () => { void read(); };
        void read();
        globalThis.addEventListener?.(CHANGED, wake);
        globalThis.addEventListener?.("focus", wake);
        document.addEventListener("visibilitychange", wake);
        return () => {
          closed = true;
          if (timer !== null) clearTimeout(timer);
          pending?.abort();
          globalThis.removeEventListener?.(CHANGED, wake);
          globalThis.removeEventListener?.("focus", wake);
          document.removeEventListener("visibilitychange", wake);
        };
      }, [sessions]);
      return doing;
    }
    /** 顶栏那个按钮：在盯着什么时点开是这几个会话的监听条，能停；只是在操作、后台在做时不用点。 */
    function DoingButton({ t, sessions, Dock, render }) {
      const { text, watching } = useDoing(t, sessions.join("\n"));
      const [open, setOpen] = useState(false);
      if (!text) return null;
      return h(React.Fragment, null, render(text, watching ? () => setOpen(true) : undefined),
        open && watching ? h(ui.Dialog, { open: true, title: text, onClose: () => setOpen(false), width: 520 },
          sessions.map(sessionId => h(Dock, { key: sessionId, sessionId }))) : null);
    }
    // Bot 顶栏：这个 Bot 正在操作某个应用、后台在做、或在盯着时才出现（用户 12-21），按钮上直接写在做什么。
    function BotDoing({ t, bot, Button, Dock }) {
      return h(DoingButton, { t, sessions: botSessions(bot), Dock,
        render: (text, onClick) => h(Button, { label: text, dot: true, onClick }, h(WatchIcon, { size: 16 })) });
    }
    // Agent 会话顶栏一样，提示写在做什么。
    function SessionDoing({ t, sessionId, Dock }) {
      return h(DoingButton, { t, sessions: id(sessionId) ? [sessionId] : [], Dock,
        render: (text, onClick) => h(ui.IconButton, { icon: h(WatchIcon, { size: 16 }), label: text, onClick, size: "sm" }) });
    }
    /**
     * 侧栏会话行前面的「在做事」图标（sidebar.session.row.leading，用户 12-21）：哪些会话有事在做。
     * 所有行共用一个轮询：挂着的行登记自己的会话 id，一次问 activeSessions（最多 50 个），有在跑的 ACTIVE_MS 再问，
     * 没有 IDLE_MS；没有行挂着、窗口在后台都不问。这一行在跑、有新消息时 dsh 把这一格让给状态点。
     */
    function createRowActivity(request = readActiveSessions, every = (fn, ms) => setTimeout(fn, ms), clear = id => clearTimeout(id), target = globalThis) {
      const wanted = new Map(); // sessionId -> 挂着的行数
      const listeners = new Set();
      let active = new Set(), timer = null, pending = null;
      const notify = () => { for (const listener of listeners) listener(); };
      async function refresh() {
        if (timer !== null) { clear(timer); timer = null; }
        if (pending || !wanted.size || target.document?.visibilityState === "hidden") return;
        const ids = [...wanted.keys()].slice(0, 50);
        const read = pending = new AbortController();
        let next = active;
        try {
          next = new Set(await request(ids, read.signal));
        } catch { /* 读不到先不改 */ } finally { if (pending === read) pending = null; }
        if (next.size !== active.size || [...next].some(id => !active.has(id))) { active = next; notify(); }
        if (wanted.size) timer = every(refresh, active.size ? ACTIVE_MS : IDLE_MS);
      }
      const wake = () => { void refresh(); };
      return {
        has: sessionId => active.has(sessionId),
        watch(sessionId, listener) {
          wanted.set(sessionId, (wanted.get(sessionId) ?? 0) + 1);
          listeners.add(listener);
          if (wanted.size === 1) {
            target.addEventListener?.(CHANGED, wake);
            target.addEventListener?.("focus", wake);
          }
          if (timer !== null) clear(timer);
          timer = every(refresh, 0); // 同一帧里挂上的行一起问
          return () => {
            listeners.delete(listener);
            const left = (wanted.get(sessionId) ?? 1) - 1;
            if (left > 0) wanted.set(sessionId, left); else wanted.delete(sessionId);
            if (!wanted.size) {
              if (timer !== null) { clear(timer); timer = null; }
              pending?.abort();
              target.removeEventListener?.(CHANGED, wake);
              target.removeEventListener?.("focus", wake);
            }
          };
        },
      };
    }
    async function readActiveSessions(sessionIds, signal, fetchImpl = (...args) => fetch(...args)) {
      const response = await fetchImpl(ROUTE, {
        method: "POST", credentials: "same-origin", signal,
        headers: { "content-type": "application/json", "x-qiao-watch": "1" },
        body: JSON.stringify({ op: "activeSessions", sessionIds }),
      });
      if (!response.ok) throw new Error("Monitoring request failed");
      const result = await response.json();
      if (result?.ok !== true || !Array.isArray(result.value?.active)) throw new Error("Invalid activity");
      return result.value.active.filter(id => typeof id === "string");
    }
    function RowMark({ t, sessionId, rows }) {
      const [on, setOn] = useState(false);
      useEffect(() => {
        if (typeof sessionId !== "string" || !sessionId) return undefined;
        const sync = () => setOn(rows.has(sessionId));
        sync();
        return rows.watch(sessionId, sync);
      }, [sessionId, rows]);
      return on ? h("span", { className: "qwatch-rowmark", title: t("rowMark"), "aria-label": t("rowMark") }, h(WatchIcon, { size: 14 })) : null;
    }
    /** 顶栏（Bot、Agent 会话）和侧栏会话行上「在做什么」的标记。 */
    function installMarks(ctx, t) {
      const key = "qiao-watch-doing";
      const Dock = createDock(t, true);
      const register = (name, component, options = {}) => ctx.slots.inject(name, () => ctx.slots.register({
        name, id: key, locale: NS, ...options,
      }, component));
      register("qiao.bot.head.tools", ({ kind, readOnly, Button, bot }) => kind === "bot" && !readOnly && bot ?
        h(BotDoing, { t, bot, Button, Dock }) : null, { order: 24 });
      register("conversation.session.header.actions", ({ sessionId }) => h(SessionDoing, { t, sessionId, Dock }),
        { order: 24, inject: sessionId => ({ sessionId }) });
      const rows = createRowActivity();
      register("sidebar.session.row.leading", ({ sessionId }) => h(RowMark, { t, sessionId, rows }), { order: 40 });
    }
    // 会话里的 /do 记录（快捷输入里宿主直接做的，或用户自己打的；12-21 以前叫 /window，旧记录一样显示）：只显示用户的原话
    // （右边，和用户的话一样）和结果一行，不显示命令名（dsh 的通用命令行会把命令名当标题）。
    function DirectCommandRow({ node, t }) {
      const said = String(node?.args ?? "").trim();
      const outcome = node?.outcome ?? null;
      const state = outcome === null ? "running" : outcome.kind === "error" ? "error" : "ok";
      const line = outcome === null ? t("directDoing") : (outcome.text || (state === "error" ? t("directFailed") : t("directDone")));
      return h("div", { className: "qdirect", "data-state": state },
        said ? h("div", { className: "qdirect-said" }, said) : null,
        h("div", { className: "qdirect-done" }, line));
    }
    // ── 「快捷输入」页（用户 12-21）：快捷输入的会话不在侧栏的项目里列，这里按时间排成一条（最新的在上面），一件事一行，
    // 用户说的话和最后的结果。node 半边 lib/quick-sessions.js（quickHistory）给数据，不列无痕的。
    const QUICK_PAGE = "qiao-quick";
    const QUICK_ROUTE = "api/qiao-quick";
    const QUICK_POLL_MS = 4000;
    // lucide:history（Iconify，ISC），原样
    const QUICK_ICON = '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M3 12a9 9 0 1 0 9-9a9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5m4-1v5l4 2"/></g>';
    function QuickIcon({ size = 16 } = {}) {
      return h("svg", { width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": true, dangerouslySetInnerHTML: { __html: QUICK_ICON } });
    }
    /**
     * 页头右边的线稿插图：和扩展、知识库那几页（qiao-ui 的 PageArt）同一套样子和动画——花边章、一张纸、强调色章，
     * 类名、颜色都用组件库的；PageArt 没有这一页的画，所以画在这里。纸上是一个窗口，底下一条快捷输入框，鼠标正点着。
     * 章里的图标：lucide 的 mic、check、mouse-pointer-click（ISC），原样。
     */
    function quickArt() {
      let edge = "";
      for (let i = 0; i <= 120; i++) {
        const a = i / 120 * Math.PI * 2, r = 26 + 3.2 * Math.cos(10 * a);
        edge += `${i ? "L" : "M"}${(30 + r * Math.cos(a)).toFixed(2)} ${(30 + r * Math.sin(a)).toFixed(2)}`;
      }
      const ill = 'stroke="var(--qu-hero-ill)"';
      const icons = {
        mic: '<path d="M12 19v3m7-12v2a7 7 0 0 1-14 0v-2"/><rect width="6" height="13" x="9" y="2" rx="3"/>',
        check: '<path d="M20 6L9 17l-5-5"/>',
        click: '<path d="M14 4.1L12 6M5.1 8l-2.9-.8M6 12l-1.9 2M7.2 2.2L8 5.1m1.037 4.59a.498.498 0 0 1 .653-.653l11 4.5a.5.5 0 0 1-.074.949l-4.349 1.041a1 1 0 0 0-.74.739l-1.04 4.35a.5.5 0 0 1-.95.074z"/>',
      };
      const badge = (side, icon, fill, line, color) => h("span", { key: side, className: `qu-hero-badge qu-hero-b-${side}`, dangerouslySetInnerHTML: { __html:
        `<svg class="qu-hero-shape" viewBox="0 0 60 60"><path d="${edge}Z" fill="${fill}" ${line}/></svg>` +
        `<svg class="qu-hero-ico" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[icon]}</svg>` } });
      const paper = '<g transform="rotate(-3 75 55)">' +
        `<rect x="18" y="10" width="114" height="86" rx="6" fill="var(--qu-hero-paper)" ${ill}/><path d="M18 24h114" ${ill}/>` +
        `<path d="M26 17h.01M32 17h.01M38 17h.01" ${ill} stroke-width="3" stroke-linecap="round"/>` +
        `<path d="M30 36h44M30 44h62M30 52h34" ${ill} stroke-width="1.6"/>` +
        '<rect x="32" y="66" width="86" height="18" rx="9" fill="var(--qu-hero-accent-bg)" stroke="var(--qu-hero-accent, var(--qu-primary))"/>' +
        '<path d="M42 71v8" stroke="var(--qu-hero-accent, var(--qu-primary))" stroke-width="1.6" stroke-linecap="round"/>' +
        `<path d="M48 75h34" ${ill} stroke-width="1.6"/></g>`;
      return [
        badge("left", "mic", "none", 'stroke="var(--qu-hero-ill)" stroke-width="1.3" stroke-dasharray="3 4"', "var(--qu-muted)"),
        h("svg", { key: "paper", className: "qu-hero-paper", viewBox: "0 0 150 110", fill: "none", strokeWidth: 1.2, dangerouslySetInnerHTML: { __html: paper } }),
        badge("right", "check", "var(--qu-hero-ill-bg)", 'stroke="var(--qu-hero-ill)" stroke-width="1"', "var(--qu-muted)"),
        badge("acc", "click", "var(--qu-hero-accent-bg)", "", "var(--qu-hero-accent, var(--qu-primary))"),
      ];
    }
    const clipText = (value, max) => typeof value === "string" ? value.slice(0, max) : "";
    /** 一条的键：固定会话里一句一条（id），以前一件事一个会话的就是会话 id。 */
    const quickKey = item => item.id ?? item.sessionId;
    /** 服务端给的一页 → 页面用的（字段不对的丢掉）。 */
    function quickView(value) {
      const items = (Array.isArray(value?.items) ? value.items : []).filter(item => id(item?.sessionId) && time(item.at)).map(item => ({
        ...id(item.id) && item.id !== item.sessionId ? { id: item.id } : {}, sessionId: item.sessionId, at: item.at, updatedAt: time(item.updatedAt) ? item.updatedAt : item.at,
        asks: (Array.isArray(item.asks) ? item.asks : []).map(a => clipText(a, 800)).filter(Boolean),
        reply: clipText(item.reply, 1600), running: item.running === true, failed: item.failed === true,
      }));
      const cursor = value?.cursor && time(value.cursor.at) && id(value.cursor.id) ? { at: value.cursor.at, id: value.cursor.id } : null;
      return { items, more: value?.more === true && cursor !== null, cursor };
    }
    async function quickPost(body, signal, fetchImpl = (...args) => fetch(...args)) {
      const response = await fetchImpl(QUICK_ROUTE, {
        method: "POST", credentials: "same-origin", signal,
        headers: { "content-type": "application/json", "x-qiao-quick": "1" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error("Quick input request failed");
      const result = await response.json();
      if (result?.ok !== true) throw new Error("Invalid quick input response");
      return quickView(result.value);
    }
    /** 新读到的最近一页并进已经有的（同一件事换成新的），按最后活动从旧到新。 */
    function quickMerge(have, fresh) {
      const byId = new Map(have.map(item => [quickKey(item), item]));
      for (const item of fresh) byId.set(quickKey(item), item);
      return [...byId.values()].sort((a, b) => (a.updatedAt - b.updatedAt) || (quickKey(a) < quickKey(b) ? -1 : 1));
    }
    /** 筛选（"" 全部、running 在做、failed 没做成）和搜索（说过的话、结果，不分大小写）。 */
    function quickPick(items, filter = "", query = "") {
      const q = query.trim().toLowerCase();
      return items.filter(item => (filter === "" || (filter === "running" ? item.running : item.failed && !item.running))
        && (q === "" || [...item.asks, item.reply].some(text => text.toLowerCase().includes(q))));
    }
    /** 还在做的那几件里要接着轮询的：running 状态（连同内容）QUICK_STALE_MS 内变过的，最多 QUICK_POLL_IDS 个（最新的）。 */
    const QUICK_STALE_MS = 10 * 60_000;
    const QUICK_POLL_IDS = 20;
    function quickNote(seen, items, now) {
      const live = new Set();
      for (const item of items) {
        live.add(quickKey(item));
        const mark = JSON.stringify([item.running, item.updatedAt, item.reply, item.asks.length, item.failed]);
        if (seen.get(quickKey(item))?.mark !== mark) seen.set(quickKey(item), { mark, at: now });
      }
      for (const id of [...seen.keys()]) if (!live.has(id)) seen.delete(id);
    }
    /** 每 QUICK_POLL_MS 跑一次 tick，只在窗口在前台时（visibilitychange 切到后台就停，回来接着）。返回停下的函数。 */
    function quickPoll(tick, doc = document, timers = globalThis) {
      let timer = null;
      const visible = () => doc.visibilityState === "visible";
      const start = () => { if (timer === null && visible()) timer = timers.setInterval(() => { if (visible()) tick(); }, QUICK_POLL_MS); };
      const halt = () => { if (timer !== null) timers.clearInterval(timer); timer = null; };
      const onVisible = () => (visible() ? start() : halt());
      start();
      doc.addEventListener("visibilitychange", onVisible);
      return () => {
        halt();
        doc.removeEventListener("visibilitychange", onVisible);
      };
    }
    function quickPollIds(items, seen, now) {
      return items.filter(item => item.running && now - (seen.get(quickKey(item))?.at ?? now) < QUICK_STALE_MS).map(quickKey).slice(-QUICK_POLL_IDS);
    }
    /** 哪一天：今天、昨天、几月几日（不是今年的带年）。 */
    function quickDay(at, t, now = new Date()) {
      const d = new Date(at);
      const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      if (d.toDateString() === now.toDateString()) return t("quickToday");
      if (d.toDateString() === before.toDateString()) return t("quickYesterday");
      return d.toLocaleDateString(document.documentElement.lang || undefined, { ...d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }, month: "long", day: "numeric" });
    }
    const quickClock = (at) => new Date(at).toLocaleTimeString(document.documentElement.lang || undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
    /** 小图标：lucide 的 chevron-down、rotate-cw（Iconify，ISC），原样。 */
    const QUICK_GLYPHS = {
      down: '<path d="m6 9l6 6l6-6"/>',
      again: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
    };
    const quickGlyph = (name, size) => h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, dangerouslySetInnerHTML: { __html: QUICK_GLYPHS[name] } });
    /** 发给 Qiao 外壳；没有外壳（浏览器里打开的页面）回 false。 */
    function quickShell(message) {
      const channel = typeof window.chrome?.webview?.postMessage === "function" ? window.chrome.webview : window.webkit?.messageHandlers?.external;
      if (typeof channel?.postMessage !== "function") return false;
      if (message !== undefined) channel.postMessage(message);
      return true;
    }
    /**
     * 再说一次：把这件事说过的话放进快捷输入框，用户看过、改过再回车——不直接做（发消息之类的不能点一下就又发一遍）。
     * 几句话连成一行，每句末尾的标点换成逗号。
     */
    const quickAgainText = (asks) => asks.map(ask => ask.replace(/\s+/gu, " ").trim().replace(/[。.！!；;，,]+$/u, "")).filter(Boolean).join("，");
    /**
     * 时间轴（用户 12-22 选的 A）：最新的在上面，按天分开；一件事一行：几点、第一句话、后来又说的（收着）、结果（在做的写「在做…」）。
     * 结果最多三行，点一行展开全文、再点收起；行里的按钮、链接、展开各做各的，选中了字也不动。
     * 不打开会话：快捷输入的会话不在页面的会话列表里（hideQuick），dsh 的 openSession 不认。
     * @param items - 从旧到新（quickMerge 的顺序）。
     * @param again - 没有外壳时是 null：不画「再说一次」。
     */
    function quickRows(items, t, { again = null, now = new Date() } = {}) {
      const rows = [];
      const newest = [...items].reverse();
      const dayOf = (item) => item === undefined ? null : new Date(item.updatedAt).toDateString();
      newest.forEach((item, index) => {
        if (index === 0 || dayOf(newest[index - 1]) !== dayOf(item)) rows.push(h("h2", { key: `d:${dayOf(item)}`, className: "qquick-day" }, quickDay(item.updatedAt, t, now)));
        const [first = "", ...then] = item.asks;
        const reply = item.reply || (item.running ? t("directDoing") : "");
        rows.push(h("article", {
          key: quickKey(item), className: "qquick-item",
          "data-state": item.running ? "running" : item.failed ? "failed" : "done",
          "data-last": dayOf(newest[index + 1]) !== dayOf(item),
          onClick: (event) => {
            if (event?.target?.closest?.("a,[data-own]") || String(globalThis.getSelection?.() ?? "")) return;
            event?.currentTarget?.toggleAttribute?.("data-full");
          },
        },
          h("time", { className: "qquick-time", dateTime: new Date(item.updatedAt).toISOString() }, quickClock(item.updatedAt)),
          h("span", { className: "qquick-dot", "aria-hidden": true }),
          h("div", null,
            h("button", { type: "button", className: "qquick-said" }, first),
            then.length ? h("details", { className: "qquick-then", "data-own": "" },
              h("summary", null, t("quickThen", { n: String(then.length) }), quickGlyph("down", 13)),
              h("ul", null, then.map((ask, i) => h("li", { key: i }, ask)))) : null,
            reply ? h("div", { className: "qquick-reply" }, item.reply ? h(ui.Markdown, { text: reply, breaks: true }) : reply) : null),
          h("div", { className: "qquick-act", "data-own": "" },
            again && item.asks.length ? h(ui.IconButton, { size: "sm", label: t("quickAgain"), icon: quickGlyph("again", 15), onClick: () => again(quickAgainText(item.asks)) }) : null)));
      });
      return rows;
    }
    function QuickPage({ t, request = quickPost }) {
      const [items, setItems] = useState(null);
      const [page, setPage] = useState({ more: false, cursor: null });
      const [error, setError] = useState(false);
      const [loadingEarlier, setLoadingEarlier] = useState(false);
      const scroller = useRef(null);
      const seenTop = useRef({ id: null, height: 0 }); // 上次画完最上面是哪件、列表多高
      const [filter, setFilter] = useState("");
      const [query, setQuery] = useState("");
      const load = (signal) => request({ op: "history" }, signal).then(got => {
        setItems(have => quickMerge(have ?? [], got.items));
        setPage(p => (p.cursor === null ? { more: got.more, cursor: got.cursor } : p));
        setError(false);
      }, () => { if (!signal?.aborted) setError(true); });
      useEffect(() => {
        const stop = new AbortController();
        void load(stop.signal);
        const again = () => { if (document.visibilityState === "visible") void load(stop.signal); };
        document.addEventListener("visibilitychange", again);
        window.addEventListener("focus", again);
        return () => {
          stop.abort();
          document.removeEventListener("visibilitychange", again);
          window.removeEventListener("focus", again);
        };
      }, []);
      // 有在做的事时隔一会儿再读，结果出来就换上：最近一页（新来的事）和在做的那几件（「更早」翻出来的也算）。
      // 窗口在后台不读；一件事 10 分钟没变化就不再跟着读它。
      const seen = useRef(new Map());
      const [, setTick] = useState(0);
      if (items !== null) quickNote(seen.current, items, Date.now());
      const pollKey = items === null ? "" : quickPollIds(items, seen.current, Date.now()).join("\n");
      useEffect(() => {
        if (!pollKey) return undefined;
        const ids = pollKey.split("\n");
        const stop = new AbortController();
        const end = quickPoll(() => {
          void load(stop.signal);
          void request({ op: "items", ids }, stop.signal).then(got => setItems(have => quickMerge(have ?? [], got.items)), () => {});
          setTick(n => n + 1);
        });
        return () => {
          end();
          stop.abort();
        };
      }, [pollKey]);
      useLayoutEffect(() => {
        const el = scroller.current;
        if (!el || items === null) return;
        // 往下翻着看时上面来了新的一件：眼前这一段不动（在顶上就让新的露出来）
        const top = { id: items.length ? quickKey(items.at(-1)) : null, height: el.scrollHeight };
        const was = seenTop.current;
        if (was.id !== null && was.id !== top.id && el.scrollTop > 40) el.scrollTop += top.height - was.height;
        seenTop.current = top;
      }, [items]);
      const earlier = () => {
        if (loadingEarlier || !page.cursor) return;
        setLoadingEarlier(true);
        void request({ op: "history", before: page.cursor }).then(got => {
          setItems(have => quickMerge(got.items, have ?? []));
          setPage({ more: got.more, cursor: got.cursor });
        }, () => setError(true)).finally(() => setLoadingEarlier(false));
      };
      // 在筛选、在搜：没读到的那几页也读进来找（最多一周的记录，见 KEEP_DAYS）；读不出就停，等用户点重试
      const finding = filter !== "" || query.trim() !== "";
      const reading = finding && page.more && !error;
      useEffect(() => {
        if (reading && !loadingEarlier) earlier();
      }, [reading, loadingEarlier]);
      const shown = quickPick(items ?? [], filter, query);
      const again = quickShell() ? (text) => quickShell(`qiao:quick-fill:${text}`) : null;
      let body;
      if (items === null) body = error ? null : h("div", { className: "qquick-more" }, h(ui.Spinner, null));
      else if (items.length === 0 && !error) body = h(ui.Empty, { icon: h(QuickIcon, { size: 28 }), title: t("quickEmpty") });
      else if (shown.length === 0 && !reading && !error) body = h(ui.Empty, { icon: h(QuickIcon, { size: 28 }), title: t("quickNone") });
      else body = quickRows(shown, t, { again });
      const tabs = [["", "quickAll"], ["running", "quickRunning"], ["failed", "quickBroken"]].map(([value, key]) => ({ value, label: t(key) }));
      return h("div", { className: "qquick", ref: scroller }, h("div", { className: "qquick-in" },
        h("div", { className: "qquick-top", "data-window-drag": true }, h(ui.HeroHeader, { lead: t("quickLead"), title: t("quickTitle"), tail: t("quickTail"), icon: h(QuickIcon, { size: 18 }), art: quickArt() },
          h(ui.Tabs, { items: tabs, value: filter, onChange: setFilter }),
          h("div", { className: "qquick-search", "data-window-drag-recall": "" }, h(ui.SearchInput, { value: query, placeholder: t("quickSearch"), "aria-label": t("quickSearch"), onValueChange: setQuery })))),
        h("div", { className: "qquick-list" },
          error ? h(ui.Notice, { tone: "warn", action: h(ui.Button, { size: "sm", onClick: () => void load() }, t("quickRetry")) }, t("quickFailed")) : null,
          body,
          reading ? h("div", { className: "qquick-more" }, h(ui.Spinner, null))
            : page.more ? h(ui.Button, { className: "qquick-more", size: "sm", variant: "ghost", disabled: loadingEarlier, onClick: earlier }, t("quickEarlier")) : null)));
    }
    // 入口默认收在侧栏的「更多」里（用户 12-21）。dsh 的侧栏把「哪些入口收进更多」记在内存里（panel-pins，刷新就回到
    // 全部摆在外面），改它的 setPinned 只交给侧栏自己的注册（sidebar 那一格的 inject）：这里读那份 inject 拿到它，
    // 每次侧栏（重新）注册时按记下的放好。用户在「更多」里把它固定到外面就记下来，以后不再收回去；从外面再收回
    // 「更多」就忘掉。记在插件后端（qiao-desktop/quick-entry.json）：页面的 localStorage 每次启动都清空。
    // 读到记下的之前先收在「更多」里，读到了再按记下的放；读不到按默认收着。没有「更多」菜单（entry-customization 关了）时 dsh 照样摆在外面。
    async function quickEntryCall(body, fetchImpl = (...args) => fetch(...args)) {
      const response = await fetchImpl(QUICK_ROUTE, {
        method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json", "x-qiao-quick": "1" },
        body: JSON.stringify(body),
      });
      const result = response.ok ? await response.json() : null;
      if (result?.ok !== true) throw new Error("Quick input request failed");
      return result.value?.pinned === true;
    }
    const quickEntryPrefs = {
      get: () => quickEntryCall({ op: "entry" }),
      set: (pinned) => quickEntryCall({ op: "pin", pinned }),
    };
    function foldQuickEntry(slots, id, prefs = quickEntryPrefs) {
      let pins = null;
      let off = null;
      let kept = null;
      let stopped = false;
      const find = () => {
        for (const entry of slots.entries("sidebar")) {
          let value;
          try { value = entry.inject?.(); } catch { value = undefined; }
          const store = value?.hooks?.entryPins;
          if (typeof value?.setPinned === "function" && typeof store?.getSnapshot === "function" && typeof store.subscribe === "function") return value;
        }
        return null;
      };
      const place = () => {
        off?.();
        off = null;
        if (pins === null) return;
        // 读到记下的之前先收着（不在侧栏外面露一下再收回去）
        pins.setPinned(id, kept === true);
        if (kept === null) return;
        const store = pins.hooks.entryPins;
        off = store.subscribe(() => {
          const now = !store.getSnapshot().includes(id);
          if (now === kept) return;
          kept = now;
          Promise.resolve().then(() => prefs.set(now)).catch(() => {});
        });
      };
      const sync = () => {
        const next = find();
        if (next === null || next.setPinned === pins?.setPinned) return;
        pins = next;
        place();
      };
      Promise.resolve().then(() => prefs.get()).catch(() => false).then((pinned) => {
        if (stopped) return;
        kept = pinned === true;
        place();
      });
      sync();
      const stop = slots.subscribe("sidebar", sync);
      return () => {
        stopped = true;
        stop();
        off?.();
        off = null;
        pins = null;
      };
    }
    function installQuick(ctx, t) {
      ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: QUICK_PAGE, locale: NS }, QuickPage));
      ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
        name: "sidebar.panellist", id: QUICK_PAGE, order: 8, label: () => t("quickTitle"), locale: NS,
      }, QuickIcon));
      ctx.effect(() => foldQuickEntry(ctx.slots, QUICK_PAGE), "qiao-quick: in the sidebar's More menu");
      ctx.effect(() => provideQuickTitle(), "qiao-quick: titles for notifications");
      ctx.effect(() => provideQuickCheck(), "qiao-quick: which sessions are quick input's");
    }
    /**
     * 快捷输入的会话侧栏不列，页面的会话列表里没有它的标题；通知（dsh-qiao-bot）找不到标题时来这里问：
     * `globalThis[QUICK_TITLE](会话 id) → Promise<标题 | "">`（插件之间不互相 import）。
     */
    const QUICK_TITLE = Symbol.for("qiao.quick.title");
    async function quickTitleOf(sessionId, fetchImpl = (...args) => fetch(...args)) {
      const response = await fetchImpl(QUICK_ROUTE, {
        method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json", "x-qiao-quick": "1" },
        body: JSON.stringify({ op: "title", sessionId }),
      });
      const result = response.ok ? await response.json() : null;
      return result?.ok === true && typeof result.value?.title === "string" ? result.value.title : "";
    }
    function provideQuickTitle(fetchImpl) {
      const titleOf = (sessionId) => quickTitleOf(sessionId, fetchImpl).catch(() => "");
      globalThis[QUICK_TITLE] = titleOf;
      return () => {
        if (globalThis[QUICK_TITLE] === titleOf) delete globalThis[QUICK_TITLE];
      };
    }
    /**
     * 是不是快捷输入的会话：`globalThis[QUICK_CHECK](会话 id) → Promise<boolean>`，没问到就报错。
     * Dock 图标（dsh-qiao-bot）用：快捷输入的提问已经出在输入框上，图标不为它跳（用户 12-22）。
     */
    const QUICK_CHECK = Symbol.for("qiao.quick.check");
    function provideQuickCheck(fetchImpl = (...args) => fetch(...args)) {
      const check = async (sessionId) => {
        const response = await fetchImpl(QUICK_ROUTE, {
          method: "POST", credentials: "same-origin",
          headers: { "content-type": "application/json", "x-qiao-quick": "1" },
          body: JSON.stringify({ op: "quick", sessionId }),
        });
        const result = response.ok ? await response.json() : null;
        if (result?.ok !== true) throw new Error("Quick session check failed");
        return result.value?.quick === true;
      };
      globalThis[QUICK_CHECK] = check;
      return () => {
        if (globalThis[QUICK_CHECK] === check) delete globalThis[QUICK_CHECK];
      };
    }
    // 命令名和 lib/direct.js 的 DIRECT_COMMAND、OLD_DIRECT_COMMANDS 一致
    const DIRECT_RECORDS = ["do", "window"];
    function installDirectRecord(ctx) {
      for (const key of DIRECT_RECORDS) {
        ctx.slots.inject("conversation.chat.commandview", () => ctx.slots.register({
          name: "conversation.chat.commandview", key, locale: NS,
        }, DirectCommandRow));
      }
    }
    // ── 设置 → 对话「快捷输入模型」（用户 12-21）：快捷输入用哪个模型，自己配的服务商的也能选。node 半边 api/qiao-quick-model ──
    const QM_NS = "qiaoQuickModel";
    const QM_DICTS = {
      zh: { title: "快捷输入模型", desc: "快捷输入用这个模型操作电脑", default: "默认", defaultNamed: "默认（{name}）", failed: "没保存上，再试一次" },
      en: { title: "Quick input model", desc: "The model quick input uses to work on your computer", default: "Default", defaultNamed: "Default ({name})", failed: "Could not save. Try again" },
    };
    const QM_DEFAULT = "";
    const qmValue = (c) => (c ? JSON.stringify([c.provider, c.model]) : QM_DEFAULT);
    async function qmPost(body, fetchImpl = (...args) => fetch(...args)) {
      const response = await fetchImpl("api/qiao-quick-model", {
        method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json", "x-qiao-quick-model": "1" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error("Quick model request failed");
      const result = await response.json();
      if (result?.ok !== true || !result.value || !Array.isArray(result.value.options)) throw new Error(result?.error?.message || "Invalid quick model response");
      return result.value;
    }
    /** 下拉的选项：「默认」在最前，其余按服务商分组（qiao-ui Select 的 group）。存的那个不在了就显示成默认。 */
    function qmOptions(state, t) {
      const first = { value: QM_DEFAULT, label: state.defaultName ? t("defaultNamed", { name: state.defaultName }) : t("default") };
      return [first, ...state.options.map((o) => ({ value: qmValue({ provider: o.provider, model: o.id }), label: o.name, group: o.providerName }))];
    }
    function qmSelected(state) {
      const value = qmValue(state.choice);
      return state.options.some((o) => qmValue({ provider: o.provider, model: o.id }) === value) ? value : QM_DEFAULT;
    }
    function createQuickModelRow(t) {
      return function QuickModelRow() {
        const [state, setState] = useState(null);
        const [failed, setFailed] = useState(false);
        const [busy, setBusy] = useState(false);
        // 每次打开设置页重读一次：刚配好的服务商、刚刷新的模型列表要能选到
        useEffect(() => { let live = true; qmPost({ op: "get" }).then((v) => { if (live) setState(v); }).catch(() => {}); return () => { live = false; }; }, []);
        // 没有快捷输入框（正式版、Windows）、还没读到：不画（设置页把空行藏起来）
        if (state?.available !== true) return null;
        return h(ui.SettingsRow, {
          title: t("title"),
          desc: t("desc"),
          error: failed ? t("failed") : undefined,
          control: h(ui.Select, {
            size: "sm",
            "aria-label": t("title"),
            disabled: busy,
            value: qmSelected(state),
            options: qmOptions(state, t),
            onChange: (value) => {
              let choice = null;
              if (value !== QM_DEFAULT) {
                try { const [provider, model] = JSON.parse(value); choice = { provider, model }; } catch { return; }
              }
              setFailed(false);
              setBusy(true);
              qmPost({ op: "set", choice }).then(setState, () => setFailed(true)).finally(() => setBusy(false));
            },
          }),
        });
      };
    }
    function installQuickModelRow(ctx) {
      ctx.effect(() => ctx.locale.register(QM_NS, QM_DICTS), "qiao-quick-model: dictionaries");
      const t = ctx.locale.bind(QM_NS);
      ctx.slots.inject("settings.general.item", () => ctx.slots.register({
        name: "settings.general.item",
        id: "qiao-quick-model",
        // 对话页里排在回车发送、工作步骤后面
        order: 30,
        locale: QM_NS,
      }, createQuickModelRow(t)));
    }
    function apply(ctx) {
      // 会话里的 /do（以前的 /window）记录：远程连着看会话时也照原话显示，放在下面的「只在本机」判断之前
      ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-watch: dictionaries");
      ctx.effect(() => {
        const sheet = document.createElement("style");
        sheet.dataset.pluginCss = "dsh-qiao-desktop/watch";
        sheet.textContent = CSS;
        document.head.appendChild(sheet);
        return () => sheet.remove();
      }, "qiao-watch: styles");
      installDirectRecord(ctx);
      if (globalThis.__QIAO_PHONE__ === true || !ctx.connection.isLoopback) return;
      installQuickModelRow(ctx);
      const t = ctx.locale.bind(NS);
      installMarks(ctx, t);
      // 「快捷输入」页：有快捷输入框时（node 半边写了 __QIAO_QUICK_HISTORY__）才有
      if (globalThis.__QIAO_QUICK_HISTORY__ === true) installQuick(ctx, t);
      ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
        name: "conversation.input.dock", id: "qiao-watch", order: 20, locale: NS, label: () => t("title"),
      }, createDock(t)));
    }
    return { apply, inject: ["locale", "slots", "connection"], __test: { createRowActivity, RowMark, doingText, botSessions, readActivity, qmOptions, qmSelected, qmValue, installMarks, installDirectRecord, DirectCommandRow, DICTS, viewOf, requestOf, post, createFeed, createDock, QuickPage, QuickIcon, quickView, quickPost, quickMerge, quickPick, quickDay, quickAgainText, quickRows, installQuick, quickArt, foldQuickEntry, quickEntryCall, quickNote, quickPollIds, quickPoll, quickTitleOf, provideQuickTitle, provideQuickCheck } };
  },
});
