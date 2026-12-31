/**
 * 工作台页面里的检查器（用户 12-11：Agent 调试工作台不该自己搭模拟页、开浏览器去点；用户要能点一个元素直接发给 AI）。
 *
 * `installInspector` 不在 node 里跑：它的源码原样拼进桥（lib/ui.js 的 bridgeScript），在沙箱页面里跑。
 * 所以只能用页面里有的东西，不能引用这个文件外面的任何名字。
 *
 * - 一开始就接住报错：window error、unhandledrejection、资源加载失败、console.error / warn（最近 50 条）。
 * - `run(args)`：Agent 的 workbench_inspect 交来的活：
 *     { op: "look" }                                   页面结构（可交互的元素带编号 e1、e2…）+ 报错
 *     { op: "act", steps: [{ op, ref, value? }] }      click / fill / select / check / press（value 是键名），做完再看一次
 *     { op: "eval", code }                             在页面里跑一段脚本，回结果（沙箱页面，碰不到 Qiao）
 * - `pick(done)`：选元素模式：鼠标下的元素描边，点一下交出它的描述（选择器、文字、一小段 HTML），Esc 取消（交 null）。
 */
export function installInspector() {
  const errors = [];
  // 全部 console（log / info / debug 也要）攒一下交给 Qiao 存着（setSink 之前的先排着，最多 200 条）：Agent 用 workbench_inspect 的 logs 读。
  let outbox = [];
  let sink = null;
  let flushTimer = 0;
  const flush = () => {
    flushTimer = 0;
    if (!sink || outbox.length === 0) return;
    const batch = outbox;
    outbox = [];
    try {
      sink(batch);
    } catch (e) {}
  };
  const keep = (level, text) => {
    const entry = { level, text: String(text).slice(0, level === "error" || level === "warn" ? 2000 : 600), at: Date.now() };
    if (level === "error" || level === "warn") {
      errors.push(entry);
      if (errors.length > 50) errors.shift();
    }
    outbox.push(entry);
    if (outbox.length > 200) outbox.shift();
    if (sink && !flushTimer) flushTimer = setTimeout(flush, 300);
  };
  const show = (v) => {
    if (v instanceof Error) return v.stack || v.message;
    if (typeof v === "string") return v;
    try {
      return JSON.stringify(v);
    } catch (e) {
      return String(v);
    }
  };
  window.addEventListener("error", (e) => {
    const t = e.target;
    if (t && t !== window && t.tagName) keep("error", "加载失败：<" + t.tagName.toLowerCase() + "> " + (t.src || t.href || ""));
    else keep("error", (e.error && e.error.stack) || e.message + (e.filename ? " (" + e.filename.split("/").pop() + ":" + e.lineno + ")" : ""));
  }, true);
  // 每次载入记一条：日志里分得清是哪次载入之后的
  window.addEventListener("load", () => keep("info", "页面载入完成" + (typeof performance !== "undefined" ? "（" + Math.round(performance.now()) + " ms）" : "")));
  window.addEventListener("unhandledrejection", (e) => keep("error", "未处理的 Promise 失败：" + show(e.reason)));
  for (const level of ["error", "warn", "log", "info", "debug"]) {
    const orig = console[level];
    console[level] = function (...args) {
      keep(level, args.map(show).join(" "));
      return orig.apply(this, args);
    };
  }

  let refs = new Map();
  // Qiao 替页面画着的确认框（wb.confirm）：页面里看不到它，look 报出来，act 的 dialog 回答（桥 setDialog / setDialogAnswer）。
  let dialog = null;
  let answerDialog = null;
  const visible = (el) => {
    if (!(el instanceof Element)) return false;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0 || st.position === "fixed";
  };
  const INTERACTIVE = "a[href],button,input,select,textarea,summary,[role=button],[role=tab],[role=checkbox],[role=menuitem],[role=option],[tabindex]:not([tabindex='-1']),[contenteditable=''],[contenteditable=true],[onclick]";
  const clip = (s, n) => {
    s = String(s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
  };
  const nameOf = (el) => clip(el.getAttribute("aria-label") || (el.labels && el.labels[0] && el.labels[0].textContent) || el.getAttribute("placeholder") || el.getAttribute("title") || el.textContent || el.getAttribute("alt") || "", 80);
  const describe = (el) => {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute("role");
    let kind = role || tag;
    if (tag === "input") kind = "input[" + (el.type || "text") + "]";
    const bits = [kind, JSON.stringify(nameOf(el))];
    if ("value" in el && tag !== "button" && el.type !== "checkbox" && el.type !== "radio") bits.push("值=" + JSON.stringify(clip(el.value, 80)));
    if (tag === "select") bits.push("选项=" + JSON.stringify([...el.options].slice(0, 12).map((o) => o.value)));
    if (el.checked) bits.push("已勾选");
    if (el.disabled || el.getAttribute("aria-disabled") === "true") bits.push("不可用");
    if (el.getAttribute("aria-pressed") === "true" || el.getAttribute("aria-selected") === "true") bits.push("选中");
    return bits.join(" ");
  };
  /** 页面结构：可交互的带编号；其余只留有自己文字的元素（标题、段落、格子），按文档顺序，缩进表示层级。 */
  const look = () => {
    refs = new Map();
    const lines = [];
    let n = 0;
    let budget = 12000;
    const walk = (el, depth) => {
      if (budget <= 0 || !visible(el)) return;
      const tag = el.tagName.toLowerCase();
      if (tag === "script" || tag === "style" || tag === "template" || el.dataset.qiaoInspector) return;
      let line = null;
      if (el.matches(INTERACTIVE)) {
        const ref = "e" + ++n;
        const text = describe(el);
        refs.set(ref, { el, text });
        line = "[" + ref + "] " + text;
      } else {
        const own = [...el.childNodes].filter((c) => c.nodeType === 3).map((c) => c.textContent).join(" ");
        const text = clip(own, 160);
        if (text) line = (/^h[1-6]$/.test(tag) ? tag + " " : "") + JSON.stringify(text);
        else if (tag === "img") line = "img " + JSON.stringify(clip(el.getAttribute("alt") || el.getAttribute("src"), 80));
      }
      if (line !== null) {
        const out = "  ".repeat(Math.min(depth, 12)) + line;
        lines.push(out);
        budget -= out.length;
      }
      if (el.matches("input,select,textarea,button")) return;
      for (const child of el.children) walk(child, line === null ? depth : depth + 1);
    };
    walk(document.body, 0);
    if (budget <= 0) lines.push("…（太长，后面省略了）");
    let design = [];
    try {
      design = designIssues().map(({ text, n }) => text + (n > 1 ? "（" + n + " 处）" : ""));
    } catch (e) {}
    return {
      ...(dialog ? { dialog } : {}),
      title: document.title,
      size: innerWidth + "×" + innerHeight,
      scheme: document.documentElement.dataset.theme || "",
      tree: lines.join("\n"),
      errors: errors.slice(-20).map((e) => e.level + "：" + e.text),
      ...(design.length ? { design } : {}),
    };
  };
  // AI 套路样式（用户 12-16「太 AI 了」）：卡片一侧一道竖条（彩色、渐变，或和卡片底色反差大的，比如默认近黑的主题色）。
  // 写法都认：一边粗边框（含 border-image）、inset 阴影、贴边的 ::before / ::after、贴边的单根细条子元素。
  // 只查「卡片」（有圆角、另几边有边框或有外阴影、≥ 40px 高）：时间线、竖排导航、柱状图、分栏线、blockquote 不算。
  const nums = (s) => s.split(/[\s,/]+/).filter(Boolean).map((x) => (x.endsWith("%") ? parseFloat(x) / 100 : parseFloat(x)));
  /** 计算出来的颜色 → { l 亮度 0–1, c 彩度（约等于 rgb 最大减最小，0–255）, a 不透明度 }；认不出的当透明。 */
  const parseColor = (c) => {
    c = String(c || "").trim();
    let m = /^rgba?\(([^)]*)\)/.exec(c);
    if (m) {
      const v = nums(m[1]);
      return { l: (v[0] + v[1] + v[2]) / 765, c: Math.max(v[0], v[1], v[2]) - Math.min(v[0], v[1], v[2]), a: v.length >= 4 ? v[3] : 1 };
    }
    m = /^color\([\w-]+ ([^)]*)\)/.exec(c);
    if (m) {
      const v = nums(m[1]);
      return { l: (v[0] + v[1] + v[2]) / 3, c: (Math.max(v[0], v[1], v[2]) - Math.min(v[0], v[1], v[2])) * 255, a: v.length >= 4 ? v[3] : 1 };
    }
    m = /^(oklab|oklch|lab|lch)\(([^)]*)\)/.exec(c);
    if (m) {
      const v = nums(m[2]);
      const chroma = m[1].endsWith("lab") ? Math.hypot(v[1] || 0, v[2] || 0) : v[1] || 0;
      return { l: v[0] > 1 ? v[0] / 100 : v[0], c: chroma * (m[1].startsWith("ok") ? 600 : 2), a: v.length >= 4 ? v[3] : 1 };
    }
    return { l: 0, c: 0, a: 0 };
  };
  const px = (v) => parseFloat(v) || 0;
  const bgLightness = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const p = parseColor(getComputedStyle(e).backgroundColor);
      if (p.a >= 0.5) return p.l;
    }
    return document.documentElement.dataset.quMode === "dark" ? 0.1 : 1;
  };
  /** 竖条显眼：有颜色，或和卡片底色反差大（--qu-border 那种浅灰线不算）。 */
  const strong = (color, el) => {
    const p = parseColor(color);
    return p.a >= 0.3 && (p.c >= 40 || Math.abs(p.l - bgLightness(el)) >= 0.45);
  };
  const gradient = (st) => /gradient\(/.test(st.backgroundImage || "");
  const cardLike = (st) =>
    Math.max(px(st.borderTopLeftRadius), px(st.borderTopRightRadius), px(st.borderBottomLeftRadius), px(st.borderBottomRightRadius)) >= 4 ||
    (st.borderTopStyle !== "none" && px(st.borderTopWidth) >= 1) ||
    (st.borderBottomStyle !== "none" && px(st.borderBottomWidth) >= 1) ||
    (st.boxShadow && st.boxShadow !== "none" && st.boxShadow.split(/,(?![^(]*\))/).some((p) => !/inset/.test(p)));
  const nameOfEl = (el) => {
    const cls = [...el.classList].filter((c) => !c.startsWith("qiao-")).slice(0, 2);
    return el.tagName.toLowerCase() + (cls.length ? "." + cls.map((c) => CSS.escape(c)).join(".") : "");
  };
  /** 报给 Agent 的位置：tag.class，没有 class 带上父元素；不用 id（每张卡一个 id 就合并不起来）。 */
  const where = (el) => (el.classList.length || !el.parentElement || el.parentElement === document.body ? "" : nameOfEl(el.parentElement) + " > ") + nameOfEl(el);
  const edge = (v) => v !== "auto" && Math.abs(px(v)) <= 4;
  /** [{ text, n }]：text 不带数量（去重用），n 是几处。 */
  const designIssues = () => {
    const found = new Map();
    const add = (el, what) => {
      const text = where(el) + "：" + what;
      found.set(text, (found.get(text) || 0) + 1);
    };
    const all = document.body ? document.body.querySelectorAll("*") : [];
    for (let i = 0; i < all.length && i < 4000; i++) {
      const el = all[i];
      if (el.dataset && el.dataset.qiaoInspector) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === "blockquote" || tag === "script" || tag === "style") continue;
      const r = el.getBoundingClientRect();
      if (r.height < 40) continue;
      const st = getComputedStyle(el);
      if (st.visibility !== "visible") continue;
      // 单独一根细条子元素贴在卡片一边（一排细条是柱状图，不算）
      if (r.width >= 2 && r.width <= 8) {
        const parent = el.parentElement;
        if (!parent || el.children.length || !(strong(st.backgroundColor, parent) || gradient(st))) continue;
        const pr = parent.getBoundingClientRect();
        const pst = getComputedStyle(parent);
        // 贴着卡片的边，或贴着内边距的边（有 padding 的卡片里第一个 / 最后一个子元素）
        const atLeft = Math.abs(r.left - pr.left) <= 4 || Math.abs(r.left - (pr.left + px(pst.borderLeftWidth) + px(pst.paddingLeft))) <= 2;
        const atRight = Math.abs(r.right - pr.right) <= 4 || Math.abs(r.right - (pr.right - px(pst.borderRightWidth) - px(pst.paddingRight))) <= 2;
        if (pr.width < 80 || r.height < pr.height * 0.6 || !(atLeft || atRight) || !cardLike(pst)) continue;
        if ([...parent.children].some((c) => c !== el && c.getBoundingClientRect().width <= 8 && c.getBoundingClientRect().height >= 40)) continue;
        add(parent, "一侧 " + Math.round(r.width) + "px 的竖条（子元素 " + tag + "）");
        continue;
      }
      if (r.width < 80 || !cardLike(st)) continue;
      for (const [side, other] of [["Left", "Right"], ["Right", "Left"]]) {
        const w = px(st["border" + side + "Width"]);
        const style = st["border" + side + "Style"];
        if (w < 2 || style === "none" || style === "hidden" || px(st["border" + other + "Width"]) > w / 2) continue;
        if ((st.borderImageSource && st.borderImageSource !== "none") || strong(st["border" + side + "Color"], el)) add(el, (side === "Left" ? "左" : "右") + "边 " + Math.round(w) + "px 的竖条（border）");
      }
      if (st.boxShadow && st.boxShadow.includes("inset")) {
        for (const part of st.boxShadow.split(/,(?![^(]*\))/)) {
          const m = /^\s*(.*\))\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+([\d.]+)px(?:\s+-?[\d.]+px)?\s+inset/.exec(part) || /inset\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+([\d.]+)px(?:\s+-?[\d.]+px)?\s+(.*\))/.exec(part);
          if (!m) continue;
          const [color, x, y, blur] = m[1].includes("(") ? [m[1], m[2], m[3], m[4]] : [m[4], m[1], m[2], m[3]];
          if (Math.abs(px(x)) >= 2 && px(y) === 0 && px(blur) === 0 && strong(color, el)) add(el, (px(x) > 0 ? "左" : "右") + "边 " + Math.round(Math.abs(px(x))) + "px 的竖条（inset box-shadow）");
        }
      }
      for (const pseudo of ["::before", "::after"]) {
        const ps = getComputedStyle(el, pseudo);
        if (!ps || ps.content === "none" || ps.content === "normal" || ps.position !== "absolute") continue;
        const w = px(ps.width);
        if (w >= 2 && w <= 8 && px(ps.height) >= r.height * 0.6 && (edge(ps.left) || edge(ps.right)) && (strong(ps.backgroundColor, el) || gradient(ps))) add(el, "一侧 " + Math.round(w) + "px 的竖条（" + pseudo + "）");
      }
    }
    return [...found].slice(0, 6).map(([text, n]) => ({ text, n }));
  };
  // 页面画完、之后重画：自己查一遍，新出现的记一条 design 日志（用户自己做的工作台，下一轮开头附给 Agent，lib/pagetools.js）。
  // 变动停了 1.5 秒再查（一直在变的页面最多 8 秒查一次），空闲时跑，页面在后台不查。
  const reported = new Set();
  const checkDesign = () => {
    try {
      for (const { text } of designIssues()) {
        if (reported.has(text)) continue;
        reported.add(text);
        keep("design", text);
      }
    } catch (e) {}
  };
  let designTimer = 0;
  let designSince = 0;
  let designMissed = false;
  const runDesign = () => {
    designTimer = 0;
    designSince = 0;
    if (document.hidden) {
      designMissed = true;
      return;
    }
    // 空闲时跑；有的 WebView 里 requestIdleCallback 迟迟不来，3.5 秒后定时器兜底（先到的那个跑，另一个不跑）
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      checkDesign();
    };
    if (typeof requestIdleCallback === "function") requestIdleCallback(once, { timeout: 3000 });
    setTimeout(once, typeof requestIdleCallback === "function" ? 3500 : 0);
  };
  const scheduleDesign = () => {
    const now = Date.now();
    if (!designSince) designSince = now;
    clearTimeout(designTimer);
    designTimer = setTimeout(runDesign, now - designSince >= 8000 ? 0 : 1500);
  };
  // 这只是提醒，装不上也不能挡着检查器和页面
  try {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && designMissed) {
        designMissed = false;
        scheduleDesign();
      }
    });
    window.addEventListener("load", () => {
      scheduleDesign();
      if (typeof MutationObserver === "function" && document.body) new MutationObserver(scheduleDesign).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
    });
  } catch (e) {}
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const setValue = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  /**
   * 编号对应的元素。页面写完文件常会整块重画（文件变了再渲染一次），上次 look 记下的元素就不在页面上了：
   * 这时重新 look 一遍，同一个编号描述没变（同样的类型、名字、值）就用新的那个；变了才算找不到。
   */
  const resolve = (ref) => {
    const key = String(ref);
    const known = refs.get(key);
    if (known && known.el.isConnected) return known.el;
    if (!known) return null;
    look();
    const fresh = refs.get(key);
    return fresh && fresh.text === known.text && fresh.el.isConnected ? fresh.el : null;
  };
  const act = async (steps) => {
    const done = [];
    for (const step of Array.isArray(steps) ? steps.slice(0, 20) : []) {
      if (step && step.op === "dialog") {
        if (!dialog || !answerDialog) throw new Error("现在没有 Qiao 的确认框；做完的：" + (done.join("、") || "无"));
        const yes = step.value === "ok" || step.value === "确定" || step.value === "true";
        answerDialog(yes);
        dialog = null;
        done.push("dialog " + (yes ? "ok" : "cancel"));
        await wait(200);
        continue;
      }
      const el = resolve(step && step.ref);
      if (!el) throw new Error("找不到 " + (step && step.ref) + "（页面变了的话先 look 一次拿新编号）；做完的：" + (done.join("、") || "无"));
      el.scrollIntoView({ block: "nearest" });
      if (step.op === "click") el.click();
      else if (step.op === "fill") {
        el.focus();
        if (el.isContentEditable) {
          el.textContent = String(step.value ?? "");
          el.dispatchEvent(new Event("input", { bubbles: true }));
        } else setValue(el, String(step.value ?? ""));
      } else if (step.op === "select") setValue(el, String(step.value ?? ""));
      else if (step.op === "check") {
        if (Boolean(el.checked) !== (step.value !== false && step.value !== "false")) el.click();
      } else if (step.op === "press") {
        el.focus();
        const init = { key: String(step.value || "Enter"), bubbles: true, cancelable: true };
        el.dispatchEvent(new KeyboardEvent("keydown", init));
        el.dispatchEvent(new KeyboardEvent("keyup", init));
        if (init.key === "Enter" && el.form && el.tagName === "INPUT") el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
      } else throw new Error("不认识的 op：" + step.op + "（click / fill / select / check / press / dialog）");
      done.push(step.op + " " + step.ref);
      await wait(120);
    }
    await wait(400);
    return done;
  };
  /** 元素的实际样式 + 页面自己的样式表里命中它的规则（沙箱页面读不了 cssRules：取回文本自己解析）。 */
  const PROPS = ["display", "position", "box-sizing", "width", "height", "min-height", "max-width", "margin", "padding", "border", "border-radius", "background-color", "color", "font-size", "font-weight", "line-height", "appearance", "flex", "align-items", "justify-content", "gap", "grid-template-columns", "overflow", "opacity", "z-index", "visibility"];
  const sheetRules = async (sheet) => {
    try {
      return [...sheet.cssRules];
    } catch (e) {}
    if (!sheet.href) return [];
    try {
      const parsed = new CSSStyleSheet();
      parsed.replaceSync(await (await fetch(sheet.href)).text());
      return [...parsed.cssRules];
    } catch (e) {
      return [];
    }
  };
  const flatRules = (rules, media, out) => {
    for (const rule of rules) {
      if (rule.selectorText !== undefined) out.push({ rule, media });
      else if (rule.cssRules && (!rule.media || matchMedia(rule.media.mediaText).matches)) flatRules([...rule.cssRules], rule.media ? rule.media.mediaText : media, out);
    }
    return out;
  };
  const style = async (args) => {
    const el = args.ref ? resolve(args.ref) : args.selector ? document.querySelector(String(args.selector)) : null;
    if (!el) throw new Error(args.ref ? "找不到 " + args.ref + "（先 look 拿编号）" : "要给 ref 或 selector，或者选择器没找到元素");
    const cs = getComputedStyle(el);
    const computed = {};
    for (const p of PROPS) computed[p] = cs.getPropertyValue(p);
    const r = el.getBoundingClientRect();
    const matched = [];
    for (const sheet of document.styleSheets) {
      const name = sheet.href ? sheet.href.split("/").slice(-1)[0] : "<style>";
      for (const { rule, media } of flatRules(await sheetRules(sheet), null, [])) {
        let hit = false;
        try {
          hit = el.matches(rule.selectorText);
        } catch (e) {}
        if (hit) matched.push({ sheet: name, selector: rule.selectorText, media: media || undefined, css: clip(rule.style.cssText, 400) });
      }
    }
    const notes = [];
    if (el.tagName === "SELECT" && cs.appearance !== "none") notes.push("select 用的是系统外观（appearance: auto）：Qiao 的 WebKit 里 min-height、padding 不起作用，要 appearance: none（或用 qiao-ui 的 qu-control / qu-form）");
    return { element: describe(el), selector: selectorOf(el), box: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }, inline: el.getAttribute("style") || "", computed, matched: matched.slice(-40), notes };
  };
  const run = async (args) => {
    args = args || {};
    if (args.op === "style") return style(args);
    if (args.op === "act") {
      const done = await act(args.steps);
      return Object.assign({ done }, look());
    }
    if (args.op === "eval") {
      const before = errors.length;
      const value = await new Function("return (async () => {\n" + String(args.code || "") + "\n})()")();
      let out;
      try {
        out = JSON.parse(JSON.stringify(value === undefined ? null : value));
      } catch (e) {
        out = String(value);
      }
      return { value: out, errors: errors.slice(before).map((e) => e.level + "：" + e.text) };
    }
    return look();
  };

  /** 元素的选择器：有 id 用 id，否则一路往上拼 tag.class:nth-of-type，最多 5 层。 */
  const selectorOf = (el) => {
    const parts = [];
    for (let cur = el; cur && cur !== document.body && parts.length < 5; cur = cur.parentElement) {
      if (cur.id) {
        parts.unshift("#" + CSS.escape(cur.id));
        break;
      }
      let part = cur.tagName.toLowerCase();
      const cls = [...cur.classList].filter((c) => !c.startsWith("qiao-")).slice(0, 2);
      if (cls.length) part += "." + cls.map((c) => CSS.escape(c)).join(".");
      const same = cur.parentElement ? [...cur.parentElement.children].filter((c) => c.tagName === cur.tagName) : [];
      if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(cur) + 1) + ")";
      parts.unshift(part);
    }
    return parts.join(" > ");
  };
  let picking = null;
  /** 选中后留着的描边（用户在外面写批注时），unmark 去掉。 */
  let held = null;
  const unmark = () => {
    if (held) held.remove();
    held = null;
  };
  const pick = (done) => {
    if (picking) picking.stop(null);
    const box = document.createElement("div");
    box.dataset.qiaoInspector = "1";
    box.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;border:2px solid var(--qu-primary,#3b82f6);background:color-mix(in srgb,var(--qu-primary,#3b82f6) 12%,transparent);border-radius:4px;display:none;transition:all 60ms";
    document.documentElement.appendChild(box);
    const prevCursor = document.documentElement.style.cursor;
    document.documentElement.style.cursor = "crosshair";
    let target = null;
    const move = (e) => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (!el || el === box) return;
      target = el;
      const r = el.getBoundingClientRect();
      box.style.display = "block";
      box.style.left = r.left - 2 + "px";
      box.style.top = r.top - 2 + "px";
      box.style.width = r.width + 4 + "px";
      box.style.height = r.height + 4 + "px";
    };
    const swallow = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const click = (e) => {
      swallow(e);
      const el = target || e.target;
      if (!(el instanceof Element)) return stop(null);
      const r = el.getBoundingClientRect();
      // 描边留着，换成虚线：外面在写批注
      unmark();
      held = box.cloneNode();
      held.style.borderStyle = "dashed";
      held.style.transition = "none";
      document.documentElement.appendChild(held);
      stop({
        selector: selectorOf(el),
        tag: el.tagName.toLowerCase(),
        text: clip(el.innerText || el.textContent || el.getAttribute("aria-label") || "", 300),
        html: clip(el.outerHTML, 600),
        rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
        view: { w: innerWidth, h: innerHeight },
      });
    };
    const key = (e) => {
      if (e.key === "Escape") {
        swallow(e);
        stop(null);
      }
    };
    const stop = (result) => {
      picking = null;
      removeEventListener("mousemove", move, true);
      removeEventListener("click", click, true);
      removeEventListener("mousedown", swallow, true);
      removeEventListener("mouseup", swallow, true);
      removeEventListener("keydown", key, true);
      box.remove();
      document.documentElement.style.cursor = prevCursor;
      done(result);
    };
    addEventListener("mousemove", move, true);
    addEventListener("click", click, true);
    addEventListener("mousedown", swallow, true);
    addEventListener("mouseup", swallow, true);
    addEventListener("keydown", key, true);
    picking = { stop };
  };
  const cancelPick = () => {
    unmark();
    if (picking) picking.stop(null);
  };
  const setSink = (fn) => {
    sink = fn;
    flush();
  };
  return {
    run, pick, cancelPick, unmark, setSink, note: keep,
    setDialog: (d) => { dialog = d; },
    setDialogAnswer: (fn) => { answerDialog = fn; },
  };
}
