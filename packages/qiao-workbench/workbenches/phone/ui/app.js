/*
 * 「手机」面板：设备墙、单台（看 AI 做 / 自己操作）、添加手机。用 qiao-ui（React + createQiaoUI），和 Qiao 一个样子。
 * 数据都走本机接口（kind.js 起的，地址里的 key）。和宿主（Qiao 右栏）用 postMessage：一来说 ready（projectId 不能是 null，
 * 不然宿主当成没打开项目），收 theme 换明暗和主题色。
 */
(() => {
  "use strict";
  const { useEffect, useLayoutEffect, useRef, useState, Fragment } = React;
  const h = React.createElement;
  const ui = createQiaoUI(React, ReactDOM);
  const I = ui.Icons;

  const params = new URLSearchParams(location.search);
  const KEY = params.get("key") ?? "";
  const PARENT = params.get("parent") || "*";
  const root = document.documentElement;
  root.dataset.quMode = params.get("theme") === "dark" ? "dark" : "light";

  // ── 和宿主 ──────────────────────────────────────────────────────────────
  const toHost = (message) => window.parent?.postMessage({ qiaoWorkbench: 1, ...message }, PARENT);
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (data === null || typeof data !== "object" || data.qiaoWorkbench !== 1) return;
    if (PARENT !== "*" && event.origin !== PARENT) return;
    if (data.type !== "theme") return;
    root.dataset.quMode = data.mode === "dark" ? "dark" : "light";
    // Qiao 的主题色：跟着换 qiao-ui 的主色。
    if (data.accent) root.style.setProperty("--qu-primary", data.accent);
    if (data.onAccent) root.style.setProperty("--qu-on-primary", data.onAccent);
  });
  toHost({ type: "ready", projectId: "phone" });

  // qiao-ui 的 Icons 里没有「主屏」：lucide:house（ISC），body 原样取自 api.iconify.design。
  const HouseIcon = () => h("svg", { width: 16, height: 16, viewBox: "0 0 24 24", "aria-hidden": true, dangerouslySetInnerHTML: { __html: '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></g>' } });

  // ── 接口 ────────────────────────────────────────────────────────────────
  const api = async (method, path, body) => {
    const response = await fetch(`/api/${path}`, { method, headers: { "x-key": KEY, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  };

  /** 一部手机的画面：每隔一会儿取一帧（单台看得更勤），页面看不见时不取。 */
  function useFrame(name, every) {
    const [src, setSrc] = useState(null);
    useEffect(() => {
      if (name === null) return undefined;
      let live = true;
      let last = null;
      (async () => {
        while (live) {
          if (document.visibilityState === "visible") {
            try {
              const response = await fetch(`/api/frame?phone=${encodeURIComponent(name)}&key=${encodeURIComponent(KEY)}`, { cache: "no-store" });
              if (response.ok && live) {
                const url = URL.createObjectURL(await response.blob());
                setSrc(url);
                if (last) setTimeout((old) => URL.revokeObjectURL(old), 1000, last);
                last = url;
              }
            } catch {}
          }
          await new Promise((ok) => setTimeout(ok, every));
        }
      })();
      return () => {
        live = false;
        if (last) setTimeout((old) => URL.revokeObjectURL(old), 1000, last);
      };
    }, [name, every]);
    return src;
  }

  /**
   * 手机外形的框，画面按 contain 放在里面（四周可能有空）。量出画面实际占的那块：AI 的点按圈和用户的点按都按它算相对位置。
   * onGesture({ op, rx, ry, rx2?, ry2? }) 只在 live 时给（点按 / 长按 / 拖动）。
   */
  function Screen({ name, every, cover, tap, live, onGesture }) {
    const src = useFrame(cover ? null : name, every);
    const box = useRef(null);
    const [natural, setNatural] = useState(null);
    const [size, setSize] = useState(null);
    useLayoutEffect(() => {
      const el = box.current;
      if (!el) return undefined;
      const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
      ro.observe(el);
      return () => ro.disconnect();
    }, []);
    let rect = null;
    if (natural && size) {
      const scale = Math.min(size.w / natural.w, size.h / natural.h);
      const w = natural.w * scale;
      const hh = natural.h * scale;
      rect = { left: (size.w - w) / 2, top: (size.h - hh) / 2, width: w, height: hh };
    }
    const start = useRef(null);
    const rel = (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      return { rx: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), ry: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
    };
    const handlers = live && rect ? {
      onPointerDown: (e) => {
        start.current = { ...rel(e), x: e.clientX, y: e.clientY, t: Date.now() };
        e.currentTarget.setPointerCapture(e.pointerId);
      },
      onPointerUp: (e) => {
        const s = start.current;
        start.current = null;
        if (!s) return;
        const end = rel(e);
        const moved = Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10;
        if (moved) onGesture({ op: "drag", rx: s.rx, ry: s.ry, rx2: end.rx, ry2: end.ry });
        else onGesture({ op: Date.now() - s.t > 600 ? "press" : "tap", rx: s.rx, ry: s.ry });
      },
    } : {};
    return h("div", { className: "ph-screen", ref: box, "data-live": live ? "" : undefined },
      cover ?? null,
      !cover && src ? h("div", { className: "ph-frame", style: rect ?? { inset: 0 }, ...handlers },
        h("img", { src, alt: "", draggable: false, onLoad: (e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight }) }),
        tap ? h("span", { key: tap.at, className: "ph-tap", style: { left: `${tap.rx * 100}%`, top: `${tap.ry * 100}%` } }) : null) : null,
      !cover && !src ? h("div", { className: "ph-cover" }, h(ui.Spinner, { size: 16 })) : null);
  }

  /** 没连好时标签上的字。 */
  const NOT_READY = { not_mirroring: "没在投屏", unauthorized: "等你允许", offline: "断开了", no_input: "不让点按" };
  /** 设备墙上那一格的标签。 */
  const chipOf = (d) =>
    d.takeover ? h(ui.Tag, { size: "sm", tone: "warn", icon: h(I.Hand) }, "你在操作")
      : d.busy ? h(ui.Tag, { size: "sm", tone: "primary", dot: "busy" }, "AI 操作中")
        : d.claimed ? h(ui.Tag, { size: "sm", tone: "primary" }, "有对话占着")
        : !d.ready ? h(ui.Tag, { size: "sm", tone: "danger" }, NOT_READY[d.state] ?? "没连好")
          : h(ui.Tag, { size: "sm" }, "空闲");

  /** 没连好的那部：画面位置上写下一步做什么，给「重新连接」。 */
  function Cover({ d, run }) {
    const step = d.steps.find((s) => s.mark === "now" || s.mark === "fail") ?? d.steps.find((s) => s.mark !== "done");
    return h("div", { className: "ph-cover" },
      h("div", null, step ? step.text : "没连好"),
      step?.aside ? h("div", null, step.aside) : null,
      h(ui.Button, { size: "sm", variant: "on-media", onClick: (e) => (e.stopPropagation(), run(() => api("POST", "reconnect", { phone: d.name }))) }, "重新连接"));
  }

  /** AI 最近一次点按：新的才闪（同一次不重复闪）。 */
  const recentTap = (d) => (d.busy && d.act?.tap && Date.now() - d.act.at < 3000 ? { ...d.act.tap, at: d.act.at } : null);

  function Bar({ title, count, children }) {
    return h("div", { className: "ph-bar" }, h("div", { className: "ph-title" }, title, count ? h("span", { className: "ph-count" }, count) : null), children);
  }

  function Wall({ data, open, add, run, error }) {
    const list = data.devices;
    return h(Fragment, null,
      h(Bar, { title: "手机", count: list.length ? `${list.length} 部` : "" }, list.length ? h(ui.Button, { size: "sm", icon: h(I.Plus), onClick: add }, "添加手机") : null),
      h("div", { className: "ph-main" },
        data.error ? h(ui.Notice, { tone: "danger" }, data.error) : null,
        error ? h(ui.Notice, { tone: "danger" }, error) : null,
        list.length === 0
          ? h(ui.Empty, { icon: h(I.Phone), title: "还没连手机", action: h(ui.Button, { variant: "primary", icon: h(I.Plus), onClick: add }, "添加手机") })
          : h("div", { className: "ph-wall" },
            list.map((d) => h("button", { key: d.name, type: "button", className: "ph-tile", onClick: () => open(d.name) },
              h("div", { className: "ph-tile-head" }, h("b", null, d.label), chipOf(d)),
              h(Screen, { name: d.name, every: 330, cover: d.ready ? null : h(Cover, { d, run }), tap: recentTap(d) }),
              h("div", { className: "ph-act" }, d.takeover ? "" : d.busy && d.act ? `${d.holder ? `${d.holder}：` : ""}${d.act.text}` : ""))),
            h("button", { type: "button", className: "ph-add", onClick: add }, h(I.Plus), "添加手机"))));
  }

  function One({ d, back, run, error }) {
    const [typed, setTyped] = useState("");
    const act = (body) => run(() => api("POST", "act", { phone: d.name, ...body }));
    const mine = d.takeover;
    const send = () => {
      if (typed === "") return;
      const text = typed;
      setTyped("");
      void act({ op: "type", text });
    };
    const more = h(ui.Dropdown, {
      trigger: h(ui.IconButton, { label: "更多", icon: h(I.More) }),
      placement: "end",
      items: [
        { key: "rename", label: "改名", icon: h(I.Edit), children: [{ key: "name", input: { defaultValue: d.label, placeholder: "这部手机叫什么", maxLength: 20, onSubmit: (label) => run(() => api("POST", "rename", { phone: d.name, label })) } }] },
        ...(d.ready ? [] : [{ key: "reconnect", label: "重新连接", icon: h(I.Refresh), onSelect: () => run(() => api("POST", "reconnect", { phone: d.name })) }]),
        "-",
        { key: "remove", label: "移除", icon: h(I.Trash), danger: true, children: [{ key: "sure", confirm: { message: `移除「${d.label}」？之后要重新配对才能再用。`, confirmText: "移除", onConfirm: () => { back(); void run(() => api("POST", "remove", { phone: d.name })); } } }] },
      ],
    });
    const toggle = mine
      ? h(ui.Button, { size: "sm", variant: "primary", icon: h(I.Bot), onClick: () => run(() => api("POST", "takeover", { phone: d.name, on: false })) }, "交还给 AI")
      : h(ui.Button, { size: "sm", icon: h(I.Hand), disabled: !d.ready, onClick: () => run(() => api("POST", "takeover", { phone: d.name, on: true })) }, "我来操作");
    return h(Fragment, null,
      h(Bar, { title: h(Fragment, null, h(ui.IconButton, { label: "所有手机", icon: h(I.Grid), onClick: back }), d.label) }, toggle, more),
      h("div", { className: "ph-main" },
        error ? h(ui.Notice, { tone: "danger" }, error) : null,
        h("div", { className: "ph-one" },
          mine ? h(ui.Notice, { tone: "warn", icon: h(I.Hand) }, "你在操作这台，AI 先不动它。")
            : d.busy && d.act ? h(ui.Notice, { tone: "info", icon: h(I.Bot) }, `${d.holder ?? "AI"}：${d.act.text}`)
              : d.claimed ? h(ui.Notice, { tone: "info", icon: h(I.Bot), action: h(ui.Button, { size: "sm", onClick: () => run(() => api("POST", "release", { phone: d.name })) }, "放开") }, `${d.holder ?? "另一个对话"}占着这台，别的对话先动不了`) : null,
          h(Screen, { name: d.name, every: 180, cover: d.ready ? null : h(Cover, { d, run }), tap: mine ? null : recentTap(d), live: mine && d.ready, onGesture: act }),
          mine && d.ready ? h(Fragment, null,
            h("div", { className: "ph-row" },
              h(ui.Button, { size: "sm", icon: h(I.ChevronLeft), onClick: () => act({ op: "back" }) }, "返回"),
              h(ui.Button, { size: "sm", icon: h(HouseIcon), onClick: () => act({ op: "home" }) }, "主屏"),
              h(ui.Button, { size: "sm", icon: h(I.ArrowUp), onClick: () => act({ op: "swipe", direction: "up" }) }, "上滑"),
              h(ui.Button, { size: "sm", icon: h(I.ArrowDown), onClick: () => act({ op: "swipe", direction: "down" }) }, "下滑")),
            h("div", { className: "ph-type" },
              h(ui.Input, { size: "sm", value: typed, placeholder: "要输入的文字", onValueChange: setTyped, onKeyDown: (e) => e.key === "Enter" && send() }),
              h(ui.Button, { size: "sm", disabled: typed === "", onClick: send }, "输入"))) : null)));
  }

  /** qiao-ui Steps 的状态：done / current / wait / error。 */
  const stepItems = (steps, run) => steps.map((s) => ({
    status: s.mark === "done" ? "done" : s.mark === "now" ? "current" : s.mark === "fail" ? "error" : "wait",
    title: s.text,
    desc: h(Fragment, null,
      s.where === "mac" ? "这台电脑" : s.where === "android" ? "安卓手机" : "iPhone",
      s.aside ? ` · ${s.aside}` : null,
      s.pane && s.mark !== "done" ? h("div", { style: { marginTop: "var(--qu-s-2)" } }, h(ui.Button, { size: "sm", onClick: () => run(() => api("POST", "settings", { pane: s.pane })) }, "打开设置")) : null),
  }));

  /** 安卓不插线：开发者选项 → 无线调试 → 使用配对码配对，地址和码填这里；配好再连「无线调试」页上的地址。 */
  function Wireless({ run, disabled }) {
    const [pairAt, setPairAt] = useState("");
    const [code, setCode] = useState("");
    const [connectAt, setConnectAt] = useState("");
    return h(ui.Disclosure, { title: "不插线：无线调试" },
      h("div", { style: { display: "flex", flexDirection: "column", gap: "var(--qu-s-3)" } },
        h(ui.Field, { label: "「使用配对码配对设备」里的 IP 地址和端口" }, h(ui.Input, { size: "sm", value: pairAt, placeholder: "192.168.31.20:37099", onValueChange: setPairAt })),
        h(ui.Field, { label: "WLAN 配对码" }, h(ui.Input, { size: "sm", value: code, placeholder: "6 位数字", maxLength: 6, onValueChange: setCode })),
        h("div", null, h(ui.Button, { size: "sm", disabled: disabled || pairAt === "" || code.length !== 6, onClick: () => run(() => api("POST", "android/pair", { address: pairAt, code })) }, "配对")),
        h(ui.Field, { label: "「无线调试」页上的 IP 地址和端口" }, h(ui.Input, { size: "sm", value: connectAt, placeholder: "192.168.31.20:41235", onValueChange: setConnectAt })),
        h("div", null, h(ui.Button, { size: "sm", disabled: disabled || connectAt === "", onClick: () => run(() => api("POST", "android/connect", { address: connectAt })) }, "连接"))));
  }

  function Add({ data, close, run, error }) {
    const [label, setLabel] = useState("");
    const [platform, setPlatform] = useState("iphone");
    const [busy, setBusy] = useState(false);
    const head = h(Bar, { title: "添加手机" }, h(ui.IconButton, { label: "关闭", icon: h(I.Close), onClick: close }));
    if (data.adding === null) {
      return h(Fragment, null, head, h("div", { className: "ph-main" },
        h(ui.Segmented, { value: platform, onChange: setPlatform, options: [{ value: "iphone", label: "iPhone" }, { value: "android", label: "安卓" }] }),
        h(ui.Field, { label: "给这部手机起个名字" }, h(ui.Input, { value: label, placeholder: platform === "android" ? "比如：客服 小米" : "比如：客服 iPhone", maxLength: 20, onValueChange: setLabel })),
        error ? h(ui.Notice, { tone: "danger" }, error) : null,
        h("div", null, h(ui.Button, { variant: "primary", loading: busy, onClick: async () => {
          setBusy(true);
          await run(() => api("POST", "add", { label, platform }));
          setBusy(false);
        } }, "开始"))));
    }
    return h(Fragment, null, head, h("div", { className: "ph-main" },
      h("div", null, "按顺序做完这几步，做好一步会自动打勾。"),
      h(ui.Steps, { direction: "vertical", items: stepItems(data.adding.steps, run) }),
      data.adding.platform === "android" ? h(Wireless, { run, disabled: data.adding.steps.some((s) => s.key === "adb") }) : null,
      error ? h(ui.Notice, { tone: "danger" }, error) : null,
      h(ui.ButtonGroup, null,
        data.adding.platform === "android" ? null : h(ui.Button, { onClick: () => run(() => api("POST", "reconnect", { phone: data.adding.name })) }, "重新连接"),
        h(ui.Button, { variant: "ghost", onClick: close }, "取消"))));
  }

  function App() {
    const [data, setData] = useState({ devices: [], adding: null, error: null });
    /** "wall" | "add" | { one: 名字 } */
    const [view, setView] = useState("wall");
    const [error, setError] = useState(null);
    const run = async (task) => {
      setError(null);
      try {
        const next = await task();
        if (next && Array.isArray(next.devices)) setData(next);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    };
    useEffect(() => {
      let live = true;
      let timer = 0;
      const tick = async () => {
        try {
          const next = await api("GET", "state");
          if (live) setData(next);
        } catch (e) {
          if (live) setData((d) => ({ ...d, error: e instanceof Error ? e.message : String(e) }));
        }
        if (live) timer = setTimeout(tick, 1500);
      };
      void tick();
      return () => {
        live = false;
        clearTimeout(timer);
      };
    }, []);
    // 加好了（清单收起）就回到设备墙。
    const wasAdding = useRef(false);
    useEffect(() => {
      if (view === "add" && wasAdding.current && data.adding === null) setView("wall");
      wasAdding.current = data.adding !== null;
    }, [data.adding, view]);
    const go = (next) => {
      setError(null);
      setView(next);
    };
    let page;
    if (view === "add") page = h(Add, { data, run, error, close: () => (go("wall"), void run(() => api("POST", "add/cancel", {}))) });
    else if (typeof view === "object" && data.devices.some((d) => d.name === view.one)) page = h(One, { d: data.devices.find((d) => d.name === view.one), run, error, back: () => go("wall") });
    else page = h(Wall, { data, run, error, open: (name) => go({ one: name }), add: () => go("add") });
    return h(Fragment, null, page, h(ui.ToastHost));
  }

  ReactDOM.createRoot(document.getElementById("app")).render(h(App));
})();
