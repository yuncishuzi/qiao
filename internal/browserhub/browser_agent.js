// The agent half of a Browser tab: runs inside the tab's page, in the
// "qiao-agent" content world (browser_darwin.go), so the page's own scripts
// can neither see nor replace these functions or the ref table. The shell
// calls it as the body of an async function that ends with
//   return await __qiaoAgent(op, args);
// and gets back plain JSON. Element refs ("e12") live on the content world's
// global, so they last until the next document.
//
// The ref table holds its elements strongly. WebKit collects a DOM node's JS
// wrapper once nothing in JS holds it, so a WeakRef to the element (or a
// WeakMap keyed by it) comes back empty by the next call even though the
// node is still on the page; the document object is not a stable key either.
// A document is told apart by performance.timeOrigin, which changes only on
// a real navigation.
//
// Ops: observe, resolve (scroll a ref into view, report its centre for a
// virtual click; with arm, watch for the click), clicked (did a trusted
// click reach it), click (script fallback), fill, prepareType (focus and
// select a field for virtual typing), matches (does a field hold a value),
// select, focus, press (script fallback), scroll, waitText, extract (read
// rows by CSS selectors).

function __qiaoState() {
  const g = globalThis;
  const page = String(performance.timeOrigin);
  if (!g.__qiaoAgentState || g.__qiaoAgentState.page !== page) {
    g.__qiaoAgentState = { page, next: 1, byId: new Map(), ids: new Map(), observed: false };
  }
  return g.__qiaoAgentState;
}

function __qiaoRef(el) {
  const s = __qiaoState();
  let id = s.ids.get(el);
  if (id === undefined) {
    id = "e" + s.next++;
    s.ids.set(el, id);
    s.byId.set(id, el);
  }
  return id;
}

// Drops refs to elements that left the page, so a long session on one
// single-page app does not keep every node it ever saw.
function __qiaoPrune() {
  const s = __qiaoState();
  if (s.byId.size < 4000) return;
  for (const [id, el] of s.byId) {
    if (!el.isConnected) {
      s.byId.delete(id);
      s.ids.delete(el);
    }
  }
}

function __qiaoLookup(ref) {
  const id = String(ref || "").replace(/^@/, "");
  const s = __qiaoState();
  if (!s.byId.has(id) && !s.observed) __qiaoRebuild();
  const el = s.byId.get(id);
  if (el === undefined) {
    const n = /^e(\d+)$/.exec(id);
    if (n === null) throw new Error("「" + ref + "」不是引用号：引用号形如 @e12，来自 browser_tab_observe 的结果");
    // [ref-missing] / [ref-gone]: the shell retries once by what it knows of
    // the ref (role, name, place) before the message reaches the agent.
    throw new Error("[ref-missing]这个页面没有发过 @" + id + "：引用只在读到它的那个页面里有效，页面跳转或刷新后要重新 observe（也可能是写错了）");
  }
  if (!el.isConnected) {
    throw new Error("[ref-gone]@" + id + " 已经不在页面上了（页面局部更新换掉了它），重新 observe 拿新的引用");
  }
  return el;
}

const __QIAO_SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "META", "LINK", "svg", "SVG", "PATH"]);
const __QIAO_BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DETAILS|DIALOG|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TBODY|TD|TFOOT|TH|THEAD|TR|UL|BR|SUMMARY)$/;
const __QIAO_ROLES = new Set(["button", "link", "checkbox", "radio", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "switch", "combobox", "textbox", "searchbox", "slider", "spinbutton", "treeitem"]);

function __qiaoHidden(el) {
  if (el.hidden || el.getAttribute("aria-hidden") === "true") return true;
  const style = el.ownerDocument.defaultView.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return true;
  if (style.display === "contents") return false;
  return el.getClientRects().length === 0 && el.tagName !== "OPTION";
}

function __qiaoRole(el) {
  const explicit = (el.getAttribute("role") || "").trim().split(/\s+/)[0];
  if (__QIAO_ROLES.has(explicit)) return explicit;
  const tag = el.tagName;
  if (tag === "A" && el.hasAttribute("href")) return "link";
  if (tag === "BUTTON" || tag === "SUMMARY") return "button";
  if (tag === "SELECT") return el.multiple ? "listbox" : "combobox";
  if (tag === "TEXTAREA") return "textbox";
  if (tag === "INPUT") {
    const type = (el.getAttribute("type") || "text").toLowerCase();
    if (type === "hidden") return null;
    if (["button", "submit", "reset", "image"].includes(type)) return "button";
    if (type === "checkbox") return "checkbox";
    if (type === "radio") return "radio";
    if (type === "range") return "slider";
    if (type === "number") return "spinbutton";
    if (type === "search") return "searchbox";
    if (type === "file") return "file";
    return "textbox";
  }
  if (el.isContentEditable && (el.parentElement === null || !el.parentElement.isContentEditable)) return "textbox";
  if (el.hasAttribute("onclick")) return "button";
  // Single-page apps attach click handlers in script, so a pointer cursor is
  // the sign. The cursor is inherited, so a whole menu or upload panel shows
  // it: such a group (two or more children with text of their own) is not
  // one target, the walk goes inside and its items become the targets.
  const style = el.ownerDocument.defaultView.getComputedStyle(el);
  if (style.cursor === "pointer") {
    const text = el.innerText || "";
    if ((text.trim() || el.getAttribute("aria-label") || el.querySelector("img[alt],svg")) && text.length <= 200 && __qiaoTextChildren(el) < 2) return "clickable";
  }
  return null;
}

const __QIAO_NATIVE = /^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/;

// Children of el that carry their own text and are not native controls
// (those get refs of their own anyway). Up to 30 children are looked at.
function __qiaoTextChildren(el) {
  let n = 0;
  const kids = el.children;
  for (let i = 0; i < kids.length && i < 30; i++) {
    const kid = kids[i];
    if (__QIAO_NATIVE.test(kid.tagName)) continue;
    if ((kid.innerText || "").trim() !== "") n++;
    if (n >= 2) break;
  }
  return n;
}

// The first n UTF-16 units of s without splitting a surrogate pair: a lone
// half of an emoji makes the whole reply impossible to encode as JSON
// (Foundation refuses it), and one long post with an emoji at the cut broke
// every observe of the page (Qiao's report 2026-11-02, emoji-encode).
function __qiaoCut(s, n) {
  let cut = s.slice(0, n);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut;
}

function __qiaoClip(text, max) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  return t.length > max ? __qiaoCut(t, max - 1) + "…" : t;
}

function __qiaoName(el) {
  const doc = el.ownerDocument;
  const aria = el.getAttribute("aria-label");
  if (aria && aria.trim()) return __qiaoClip(aria, 100);
  const by = el.getAttribute("aria-labelledby");
  if (by) {
    const text = by.split(/\s+/).map((id) => doc.getElementById(id)?.innerText || "").join(" ");
    if (text.trim()) return __qiaoClip(text, 100);
  }
  if (el.labels && el.labels.length > 0) {
    const text = Array.from(el.labels).map((l) => l.innerText).join(" ");
    if (text.trim()) return __qiaoClip(text, 100);
  }
  if (el.tagName === "INPUT" && ["button", "submit", "reset"].includes((el.type || "").toLowerCase()) && el.value) return __qiaoClip(el.value, 100);
  if (el.tagName === "INPUT" && el.type === "image" && el.alt) return __qiaoClip(el.alt, 100);
  // An editor's own text is its value, not its name (it is shown as value=).
  const own = el.tagName === "SELECT" || el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.isContentEditable ? "" : el.innerText;
  if (own && own.trim()) return __qiaoClip(own, 100);
  const img = el.querySelector?.("img[alt]");
  if (img && img.alt.trim()) return __qiaoClip(img.alt, 100);
  for (const attr of ["placeholder", "data-placeholder", "title", "name"]) {
    const v = el.getAttribute(attr);
    if (v && v.trim()) return __qiaoClip(v, 100);
  }
  return "";
}

function __qiaoDescribe(el, role) {
  let line = role + ' "' + __qiaoName(el).replace(/"/g, "'") + '" [@' + __qiaoRef(el) + "]";
  const tag = el.tagName;
  if (role === "link") {
    const href = el.getAttribute("href") || "";
    if (href && !href.startsWith("javascript:")) line += " → " + __qiaoClip(href, 120);
  }
  if (role === "checkbox" || role === "radio" || role === "switch") {
    const checked = tag === "INPUT" ? el.checked : el.getAttribute("aria-checked") === "true";
    line += checked ? " (checked)" : " (unchecked)";
  }
  if (tag === "INPUT" || tag === "TEXTAREA") {
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (type === "password") line += el.value ? " value=(已填，不显示)" : "";
    else if (role !== "checkbox" && role !== "radio" && role !== "button" && el.value) line += ' value="' + __qiaoClip(el.value, 200) + '"';
  }
  if (tag === "SELECT") {
    const chosen = Array.from(el.selectedOptions).map((o) => o.label || o.text);
    line += ' value="' + __qiaoClip(chosen.join(", "), 120) + '"';
    const opts = Array.from(el.options).slice(0, 30).map((o) => __qiaoClip(o.value, 40) + (o.label && o.label !== o.value ? "=" + __qiaoClip(o.label, 40) : ""));
    line += " options: " + opts.join(" | ") + (el.options.length > 30 ? " | …" : "");
  }
  if (el.isContentEditable && el.innerText.trim()) line += ' value="' + __qiaoClip(el.innerText, 200) + '"';
  if (el.disabled || el.getAttribute("aria-disabled") === "true") line += " (disabled)";
  if (el.getAttribute("aria-expanded") === "true") line += " (expanded)";
  return line;
}

// Walks the readable page in reading order: text, interactive elements
// (which get refs, in this order), headings, images, same-origin iframes and
// open shadow roots; hidden subtrees are skipped. observe and the ref
// rebuild share it, so a rebuild numbers elements exactly as observe did.
function __qiaoWalk(root, on) {
  for (let node = root.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 3) {
      on.text?.(node.data, node);
      continue;
    }
    if (node.nodeType !== 1) continue;
    const el = node;
    if (__QIAO_SKIP.has(el.tagName)) continue;
    if (__qiaoHidden(el)) continue;
    const tag = el.tagName;
    if (tag === "IFRAME" || tag === "FRAME") {
      let inner = null;
      try {
        inner = el.contentDocument;
      } catch (e) {}
      if (inner && inner.body) {
        on.frameStart?.(el);
        __qiaoWalk(inner.body, on);
        on.frameEnd?.(el);
      } else {
        on.crossFrame?.(el);
      }
      continue;
    }
    const role = __qiaoRole(el);
    if (role !== null) {
      // A link or button's own text is its name; inputs have none worth reading.
      on.interactive?.(el, role);
      continue;
    }
    if (/^H[1-6]$/.test(tag)) {
      on.heading?.(el);
      continue;
    }
    if (tag === "IMG") {
      on.image?.(el);
      continue;
    }
    const block = __QIAO_BLOCK.test(tag);
    if (block) on.block?.();
    if (el.shadowRoot) __qiaoWalk(el.shadowRoot, on);
    __qiaoWalk(el, on);
    if (block) on.block?.();
  }
}

// Numbers the page's interactive elements as a fresh observe would. Used
// when a ref is asked for and this world has not observed the page: the ref
// table was lost (a new content world), while the page, and so the
// numbering, is what the agent last read.
function __qiaoRebuild() {
  const s = __qiaoState();
  s.observed = true;
  if (document.body) __qiaoWalk(document.body, { interactive: (el) => __qiaoRef(el) });
}

function __qiaoNorm(text) {
  return String(text || "").replace(/\s+/g, "").toLowerCase();
}

// Parts of the viewport the DOM cannot read: cross-origin iframes, canvases
// and embedded objects, clipped to the viewport (CSS pixels). The shell reads
// those parts off a screenshot instead (text recognition, browser_agent.go).
function __qiaoBlindSpots() {
  const spots = [];
  for (const el of document.querySelectorAll("iframe, frame, canvas, embed, object")) {
    if (__qiaoHidden(el)) continue;
    const tag = el.tagName;
    if (tag === "IFRAME" || tag === "FRAME") {
      let readable = false;
      try {
        readable = !!el.contentDocument?.body;
      } catch (e) {}
      if (readable) continue;
    }
    const r = el.getBoundingClientRect();
    const x = Math.max(0, r.left);
    const y = Math.max(0, r.top);
    const w = Math.min(innerWidth, r.right) - x;
    const h = Math.min(innerHeight, r.bottom) - y;
    if (w < 60 || h < 30) continue;
    spots.push({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), kind: tag.toLowerCase() });
  }
  return spots;
}

// The element a visible text names, the most specific first: an interactive
// element named exactly that; else the element holding exactly that text
// (or its interactive ancestor when that one is not much more); else the
// smallest interactive element whose name contains it. Gets a ref.
function __qiaoFindText(args) {
  const want = __qiaoNorm(args.text);
  if (want === "") throw new Error("text 不能为空");
  let exact = null;
  let partial = null;
  let partialLen = Infinity;
  if (document.body) {
    __qiaoWalk(document.body, {
      interactive: (el) => {
        if (exact) return;
        const name = __qiaoNorm(__qiaoName(el));
        if (name === want) exact = el;
        else if (name.includes(want) && name.length < partialLen) {
          partial = el;
          partialLen = name.length;
        }
      },
    });
  }
  let el = exact;
  if (!el && document.body) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (__qiaoNorm(node.data) !== want) continue;
      const host = node.parentElement;
      if (!host || __qiaoHidden(host)) continue;
      el = host;
      for (let up = host; up && up !== document.body; up = up.parentElement) {
        if (__qiaoRole(up) !== null) {
          if (__qiaoNorm(up.innerText).length <= want.length * 2 + 8) el = up;
          break;
        }
      }
      break;
    }
  }
  el = el || partial;
  return el ? { ref: __qiaoRef(el) } : { ref: null };
}

// What the shell keeps about a ref to find its element again when the ref
// table is gone or the page re-rendered it: role, name and a tag path from
// the document's body (null inside frames and shadow trees).
function __qiaoPath(el) {
  if (el.ownerDocument !== document || el.getRootNode() !== document) return null;
  const parts = [];
  for (let node = el; node && node !== document.body; node = node.parentElement) {
    const parent = node.parentElement;
    if (!parent) return null;
    let i = 1;
    for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) {
      if (sib.tagName === node.tagName) i++;
    }
    parts.unshift(node.tagName.toLowerCase() + ":nth-of-type(" + i + ")");
    if (parts.length > 40) return null;
  }
  return "body > " + parts.join(" > ");
}

function __qiaoDescriptor(el, role) {
  return { role, name: __qiaoClip(__qiaoName(el), 100), path: __qiaoPath(el) };
}

// Finds the element a lost ref named and gives it that ref again.
function __qiaoRelocate(args) {
  const id = String(args.ref || "").replace(/^@/, "");
  const want = { role: args.role, name: __qiaoNorm(args.name) };
  const fits = (el) => el && el.isConnected && !__qiaoHidden(el) && __qiaoRole(el) === want.role && __qiaoNorm(__qiaoClip(__qiaoName(el), 100)) === want.name;
  let el = null;
  if (args.path) {
    try {
      const found = document.querySelector(args.path);
      if (fits(found)) el = found;
    } catch (e) {}
  }
  if (!el && document.body) {
    const same = [];
    __qiaoWalk(document.body, {
      interactive: (cand) => {
        if (fits(cand)) same.push(cand);
      },
    });
    if (same.length === 1) el = same[0];
  }
  if (!el) return { ok: false };
  const s = __qiaoState();
  const old = s.ids.get(el);
  if (old !== undefined) s.byId.delete(old);
  s.byId.set(id, el);
  s.ids.set(el, id);
  const n = Number(id.slice(1));
  if (n >= s.next) s.next = n + 1;
  s.observed = true;
  return { ok: true };
}

// Interactive elements on screen with their refs and boxes (viewport CSS
// pixels), for labelling a screenshot.
function __qiaoMarks() {
  const marks = [];
  if (!document.body) return marks;
  __qiaoWalk(document.body, {
    interactive: (el) => {
      if (marks.length >= 150) return;
      const r = el.getBoundingClientRect();
      const off = __qiaoFrames(el);
      const x = r.left + off.x;
      const y = r.top + off.y;
      if (r.width < 4 || r.height < 4 || x + r.width < 0 || y + r.height < 0 || x > innerWidth || y > innerHeight) return;
      marks.push({ ref: __qiaoRef(el), x: Math.round(x), y: Math.round(y), w: Math.round(r.width), h: Math.round(r.height) });
    },
  });
  return marks;
}

// Buttons that publish, submit, pay or delete: a page with one (or with a
// password field) gets careful steps. Same words as the shell's publishWords.
const __QIAO_PUBLISH = /发布|发表|投稿|提交|发送|付款|支付|购买|下单|结算|确认订单|转账|删除|注销|publish|post|submit|send|pay|buy|purchase|checkout|place order|delete/i;

function __qiaoObserve(args) {
  __qiaoPrune();
  __qiaoState().observed = true;
  const max = Math.max(2000, Math.min(Number(args?.maxChars) || 12000, 60000));
  // Each line remembers whether what it shows is in the viewport: when the
  // page is too long, lines off screen go first, so a dropdown or a footer
  // button on screen is not cut for a menu nobody can see.
  const lines = [];
  const refs = {};
  let text = "";
  let textEl = null;
  let interactive = 0;
  let chars = 0;
  let sensitive = false;
  // 页面上看得到密码框：Bot 插件据此自己弹出密码卡（qiao-bot qiao/browser-credential.js）。
  let password = false;
  const onScreen = (el) => {
    if (!el) return true;
    const r = el.getBoundingClientRect();
    const off = __qiaoFrames(el);
    return r.bottom + off.y > 0 && r.top + off.y < innerHeight && r.right + off.x > 0 && r.left + off.x < innerWidth;
  };
  const push = (line, el) => lines.push({ line, seen: onScreen(el) });
  const flush = () => {
    const t = text.replace(/\s+/g, " ").trim();
    if (t) push("text: " + __qiaoClip(t, 600), textEl);
    chars += t.length;
    text = "";
    textEl = null;
  };
  if (document.body) {
    __qiaoWalk(document.body, {
      text: (data, node) => {
        text += data;
        if (!textEl && node && data.trim()) textEl = node.parentElement;
      },
      block: flush,
      frameStart: (el) => {
        flush();
        push("iframe " + __qiaoClip(el.getAttribute("title") || el.getAttribute("src") || "", 80) + ":", el);
      },
      frameEnd: (el) => {
        flush();
        push("end iframe", el);
      },
      crossFrame: (el) => {
        flush();
        // 读不到不等于点不了：虚拟键鼠发的是系统级事件，不分哪个 frame（2026-12-06 发版 Bot 以为
        // 「iframe 里点不了」，绕了 15 分钟去试脚本、接口）。
        push("iframe (跨域，文字读不到；里面照样能操作：browser_tab_screenshot 看位置，按 x/y 用 click / type / upload) " + __qiaoClip(el.getAttribute("src") || "", 120), el);
      },
      interactive: (el, role) => {
        flush();
        interactive++;
        const isPassword = el.tagName === "INPUT" && (el.getAttribute("type") || "").toLowerCase() === "password";
        if (isPassword) password = true;
        if (!sensitive && (isPassword || __QIAO_PUBLISH.test(__qiaoName(el)))) sensitive = true;
        const line = __qiaoDescribe(el, role);
        refs[__qiaoRef(el)] = __qiaoDescriptor(el, role);
        push(line, el);
      },
      heading: (el) => {
        flush();
        push("heading" + el.tagName[1] + " " + __qiaoClip(el.innerText, 200), el);
      },
      image: (el) => {
        const alt = el.getAttribute("alt");
        if (alt && alt.trim()) text += " [图片: " + __qiaoClip(alt, 80) + "] ";
      },
    });
  }
  flush();
  const head = [
    "url: " + __qiaoClip(location.href, 300),
    "title: " + document.title,
    "scroll: " + Math.round(scrollY) + "/" + Math.max(0, Math.round(document.documentElement.scrollHeight - innerHeight)) + "px",
  ];
  let out = head.join("\n") + "\n\n";
  const total = lines.reduce((n, l) => n + l.line.length + 1, out.length);
  let keep = lines;
  let hidden = 0;
  if (total > max) {
    keep = lines.filter((l) => l.seen);
    hidden = lines.length - keep.length;
  }
  let truncated = hidden > 0;
  for (const { line } of keep) {
    if (out.length + line.length + 1 > max) {
      truncated = true;
      out += "…（屏幕上的内容也太多，后面的截掉了；用 maxChars 调大）\n";
      break;
    }
    out += line + "\n";
  }
  if (hidden > 0) out += "…（页面太长：屏幕外还有 " + hidden + " 项没列出，滚动后再 observe，或用 maxChars 调大）\n";
  // Little to read in a page that fills the screen: probably drawn (canvas,
  // images, a closed shadow tree), so the shell reads the screen as well.
  const sparse = interactive < 3 && chars < 200 && innerWidth * innerHeight > 40000;
  return { url: location.href, title: document.title, text: out, truncated, blind: __qiaoBlindSpots(), sparse, refs, risk: __qiaoRisk(), sensitive, password };
}

function __qiaoFrames(el) {
  // Offset of el's document inside the top document, through same-origin iframes.
  let x = 0;
  let y = 0;
  let win = el.ownerDocument.defaultView;
  while (win && win !== win.top) {
    const frame = win.frameElement;
    if (!frame) break;
    const r = frame.getBoundingClientRect();
    const style = win.parent.getComputedStyle(frame);
    x += r.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
    y += r.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
    win = win.parent;
  }
  return { x, y };
}

function __qiaoFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

// Watches the element for trusted mousedown / click events, so the shell can
// tell whether its virtual click reached the page or fall back to a script
// click. One element is armed at a time.
function __qiaoArm(el) {
  const s = __qiaoState();
  s.armed = { el, down: false, clicked: false };
  s.armedDocs = s.armedDocs || new Set();
  const doc = el.ownerDocument;
  if (s.armedDocs.has(doc)) return;
  s.armedDocs.add(doc);
  const on = (event) => {
    const armed = __qiaoState().armed;
    const target = armed?.el;
    if (!armed || !target || !event.isTrusted) return;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (event.target === target || target.contains(event.target) || path.includes(target)) {
      if (event.type === "click") armed.clicked = true;
      else armed.down = true;
    }
  };
  // On the window, capture phase: the first place a page can see the event.
  doc.defaultView.addEventListener("mousedown", on, true);
  doc.defaultView.addEventListener("click", on, true);
}

function __qiaoClicked() {
  const s = __qiaoState();
  const armed = s.armed;
  s.armed = null;
  // Never armed in this world: the arming call ran in a world that is gone,
  // so whether the click landed cannot be told. Say so rather than "no",
  // which would make the shell click a second time by script.
  if (armed === undefined) return { unknown: true };
  return { down: !!armed?.down, clicked: !!armed?.clicked };
}

function __qiaoTextTarget(args) {
  const el = __qiaoLookup(args.ref);
  if (el.disabled || el.readOnly) throw new Error("@" + args.ref + " 不能输入（禁用或只读）");
  if (el.tagName === "INPUT") {
    const type = (el.getAttribute("type") || "text").toLowerCase();
    if (["checkbox", "radio", "file", "button", "submit", "reset", "image", "range", "color", "date", "time", "datetime-local", "month", "week"].includes(type)) {
      throw new Error("@" + args.ref + " 是 " + type + "，不能逐字输入");
    }
    return el;
  }
  if (el.tagName === "TEXTAREA" || el.isContentEditable) return el;
  throw new Error("@" + args.ref + " 不是输入框");
}

// Focuses a field and selects what is in it, so typed text replaces it.
// Pastes text into what has focus, as a paste event carrying it (no
// clipboard is touched): code and rich-text editors (CodeMirror, Monaco,
// ProseMirror…) insert a paste as one block, with no auto-closed brackets
// or added indentation. ok is false when nothing took it (a plain field
// ignores a paste it did not get from the user; a cross-origin frame cannot
// be reached): the caller then inserts the text natively.
function __qiaoPaste(args) {
  let doc = document;
  let el = doc.activeElement;
  for (;;) {
    if (el && (el.tagName === "IFRAME" || el.tagName === "FRAME")) {
      let inner = null;
      try {
        inner = el.contentDocument;
      } catch (e) {}
      if (!inner) return { ok: false, reason: "frame" };
      doc = inner;
      el = doc.activeElement;
      continue;
    }
    if (el && el.shadowRoot && el.shadowRoot.activeElement) {
      el = el.shadowRoot.activeElement;
      continue;
    }
    break;
  }
  if (!el || el === doc.body || el === doc.documentElement) return { ok: false, reason: "no-focus" };
  let ev;
  try {
    const data = new DataTransfer();
    data.setData("text/plain", String(args.text ?? ""));
    ev = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true, composed: true });
  } catch (e) {
    return { ok: false, reason: "unsupported" };
  }
  el.dispatchEvent(ev);
  return { ok: ev.defaultPrevented };
}

function __qiaoPrepareType(args) {
  const el = __qiaoTextTarget(args);
  const doc = el.ownerDocument;
  if (doc.activeElement !== el) el.focus({ preventScroll: true });
  if (el.isContentEditable) {
    const range = doc.createRange();
    range.selectNodeContents(el);
    const sel = doc.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  } else {
    el.select();
  }
  return { ok: doc.activeElement === el };
}

function __qiaoMatches(args) {
  const el = __qiaoLookup(args.ref);
  const want = String(args.value ?? "");
  const got = el.isContentEditable ? el.innerText.replace(/\n$/, "") : el.value;
  return { match: got === want };
}

async function __qiaoResolve(args) {
  const el = __qiaoLookup(args.ref);
  if (args.arm) __qiaoArm(el);
  // stay (drag's second end, or an end next to a point read off the screen):
  // leave the page where it is, a scroll would move the other end.
  if (!args.stay) {
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    await __qiaoFrame();
  }
  const rects = el.getClientRects();
  const r = rects.length > 0 ? rects[0] : el.getBoundingClientRect();
  const off = __qiaoFrames(el);
  const cx = r.left + Math.min(r.width / 2, Math.max(1, r.width - 1));
  const cy = r.top + Math.min(r.height / 2, Math.max(1, r.height - 1));
  const x = off.x + cx;
  const y = off.y + cy;
  let hit = false;
  if (r.width > 0 && r.height > 0 && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight) {
    const top = el.ownerDocument.elementFromPoint(cx, cy);
    hit = top !== null && (top === el || el.contains(top) || top.contains(el));
  }
  return { x, y, hit, vw: innerWidth, vh: innerHeight, disabled: !!el.disabled || el.getAttribute("aria-disabled") === "true", name: __qiaoClip(__qiaoName(el), 80) };
}

function __qiaoClick(args) {
  const el = __qiaoLookup(args.ref);
  if (el.disabled) throw new Error("@" + args.ref + " 是禁用状态，点不了");
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const r = el.getBoundingClientRect();
  const init = { bubbles: true, cancelable: true, composed: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, view: el.ownerDocument.defaultView };
  el.dispatchEvent(new PointerEvent("pointerdown", { ...init, pointerId: 1, pointerType: "mouse", isPrimary: true, buttons: 1 }));
  el.dispatchEvent(new MouseEvent("mousedown", { ...init, buttons: 1 }));
  if (typeof el.focus === "function") el.focus({ preventScroll: true });
  el.dispatchEvent(new PointerEvent("pointerup", { ...init, pointerId: 1, pointerType: "mouse", isPrimary: true }));
  el.dispatchEvent(new MouseEvent("mouseup", init));
  el.click();
  return { ok: true };
}

function __qiaoSetValue(el, value) {
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: value }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

function __qiaoFill(args) {
  const el = __qiaoLookup(args.ref);
  const value = String(args.value ?? "");
  const doc = el.ownerDocument;
  if (el.disabled || el.readOnly) throw new Error("@" + args.ref + " 不能输入（禁用或只读）");
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  el.focus({ preventScroll: true });
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
    const type = (el.getAttribute("type") || "text").toLowerCase();
    if (["checkbox", "radio", "file", "button", "submit", "reset", "image", "range", "color"].includes(type)) {
      throw new Error("@" + args.ref + " 是 " + type + "，不能填文字（勾选用 click，下拉用 select）");
    }
    if (["date", "time", "datetime-local", "month", "week", "number"].includes(type)) {
      __qiaoSetValue(el, value);
      return { ok: true, value: el.value };
    }
    // Typing through the editor gives trusted input events that frameworks
    // (React, Vue) listen to; fall back to the value setter when it is refused.
    el.select();
    let typed = false;
    try {
      typed = doc.execCommand("insertText", false, value);
    } catch (e) {}
    if (!typed || el.value !== value) __qiaoSetValue(el, value);
    return { ok: el.value === value, value: type === "password" ? "(已填)" : el.value };
  }
  if (el.isContentEditable) {
    const sel = doc.getSelection();
    const range = doc.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
    let typed = false;
    try {
      typed = doc.execCommand("insertText", false, value);
    } catch (e) {}
    if (!typed) {
      el.textContent = value;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: value }));
    }
    const flat = (t) => String(t || "").replace(/\s+/g, "");
    return { ok: flat(el.innerText) === flat(value), value: __qiaoClip(el.innerText, 200) };
  }
  throw new Error("@" + args.ref + " 不是输入框");
}

function __qiaoSelect(args) {
  const el = __qiaoLookup(args.ref);
  if (el.tagName !== "SELECT") throw new Error("@" + args.ref + " 不是下拉框（自定义下拉请 click 展开后再 click 选项）");
  const wanted = Array.isArray(args.value) ? args.value.map(String) : [String(args.value ?? "")];
  let matched = 0;
  for (const opt of el.options) {
    const on = wanted.includes(opt.value) || wanted.includes(opt.label) || wanted.includes(opt.text.trim());
    if (on) matched++;
    if (el.multiple) opt.selected = on;
    else if (on && matched === 1) opt.selected = true;
  }
  if (matched === 0) throw new Error("下拉框里没有 " + wanted.join(", ") + "；可选：" + Array.from(el.options).map((o) => o.value).join(", "));
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true, value: Array.from(el.selectedOptions).map((o) => o.value) };
}

function __qiaoFocus(args) {
  const el = __qiaoLookup(args.ref);
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  el.focus({ preventScroll: true });
  return { ok: el.ownerDocument.activeElement === el };
}

// Script fallback for keys when the native key event cannot be sent.
function __qiaoPress(args) {
  const key = String(args.key || "");
  const el = args.ref ? __qiaoLookup(args.ref) : document.activeElement || document.body;
  if (args.ref) el.focus({ preventScroll: true });
  const init = { key, bubbles: true, cancelable: true, composed: true };
  const proceed = el.dispatchEvent(new KeyboardEvent("keydown", init));
  if (proceed && key === "Enter") {
    const form = el.form || el.closest?.("form");
    if (el.tagName === "INPUT" && form) {
      if (typeof form.requestSubmit === "function") form.requestSubmit();
      else form.submit();
    } else if (el.tagName === "BUTTON" || el.tagName === "A" || el.getAttribute("role") === "button") {
      el.click();
    }
  }
  el.dispatchEvent(new KeyboardEvent("keyup", init));
  return { ok: true };
}

function __qiaoScroll(args) {
  if (args.ref) {
    const el = __qiaoLookup(args.ref);
    el.scrollIntoView({ block: "center", behavior: "instant" });
    return { ok: true, scroll: Math.round(scrollY) };
  }
  const page = Math.max(200, innerHeight * 0.85);
  const amount = Number(args.amount) > 0 ? Number(args.amount) : page;
  const dir = args.direction;
  if (dir === "top") scrollTo({ top: 0, behavior: "instant" });
  else if (dir === "bottom") scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
  // Sideways (a page wider than the phone watching it, §27; user 12-11).
  else if (dir === "left" || dir === "right") scrollBy({ left: dir === "left" ? -amount : amount, behavior: "instant" });
  else scrollBy({ top: dir === "up" ? -amount : amount, behavior: "instant" });
  return { ok: true, scroll: Math.round(scrollY), max: Math.max(0, Math.round(document.documentElement.scrollHeight - innerHeight)) };
}

// What a ref says, for deciding whether a click needs the user's OK.
function __qiaoDescribe2(args) {
  const el = __qiaoLookup(args.ref);
  return { name: __qiaoClip(__qiaoName(el), 80), role: __qiaoRole(el) };
}

// What is at a viewport point: the nearest interactive element's name, or
// the element's own text.
function __qiaoNameAt(args) {
  let el = document.elementFromPoint(Number(args.x), Number(args.y));
  for (let up = el; up && up !== document.body; up = up.parentElement) {
    if (__qiaoRole(up) !== null) {
      el = up;
      break;
    }
  }
  return { name: el ? __qiaoClip(__qiaoName(el) || el.innerText || "", 80) : "" };
}

// Risk-control prompts (sliders, "unusual traffic", security checks) on the
// visible page: the first phrase found, or "".
const __QIAO_RISK = /(拖动(下方)?滑块|滑动验证|安全验证|访问异常|访问受限|操作(太|过于)频繁|请完成(下列)?验证|人机验证|环境异常|账号存在风险|unusual traffic|verify (that )?you are (a )?human|are you a robot|security check|captcha)/i;

function __qiaoRisk() {
  const text = document.body ? __qiaoCut(document.body.innerText, 20000) : "";
  const m = __QIAO_RISK.exec(text);
  if (m) return m[0];
  if (document.querySelector('iframe[src*="captcha" i], iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="geetest" i], [class*="geetest" i], [id*="captcha" i]')) return "验证码";
  return "";
}

function __qiaoScrollInfo() {
  return { ok: true, scroll: Math.round(scrollY), max: Math.max(0, Math.round(document.documentElement.scrollHeight - innerHeight)) };
}

// What a user clicks to open a file input's chooser: the input itself when
// it is on screen, else its label, else the nearest visible ancestor big
// enough to be the upload button or area.
function __qiaoFileTrigger(args) {
  const el = __qiaoLookup(args.ref);
  const visible = (node) => {
    if (!node || __qiaoHidden(node)) return false;
    const r = node.getBoundingClientRect();
    return r.width * r.height >= 300;
  };
  if (visible(el)) return { ref: __qiaoRef(el) };
  for (const label of el.labels || []) {
    if (visible(label)) return { ref: __qiaoRef(label) };
  }
  let up = el.parentElement;
  for (let i = 0; up && i < 6; i++, up = up.parentElement) {
    if (visible(up)) return { ref: __qiaoRef(up) };
  }
  return { ref: null };
}

async function __qiaoWaitText(args) {
  const text = String(args.text || "");
  const gone = args.gone === true;
  const deadline = Date.now() + Math.max(100, Math.min(Number(args.timeoutMs) || 10000, 60000));
  for (;;) {
    const body = document.body ? document.body.innerText : "";
    const has = body.includes(text);
    if (has !== gone) return { found: true };
    if (Date.now() >= deadline) return { found: false };
    await new Promise((r) => setTimeout(r, 200));
  }
}

// extract: reads a list (or the page) by CSS selectors and returns rows of
// text and attributes. Read-only by construction: the agent gives selectors,
// never code; this only runs querySelectorAll and reads text, attributes and
// field values (never a password field's). Hidden rows are left out.
// args: list (selector of the rows; none = one row, the whole page), fields
// ({ name: "sel", "sel@attr", "@attr", "" for the row's own text; a trailing
// " *" takes every match, joined by " | " }), maxRows, maxChars.
function __qiaoExtractField(row, spec) {
  let sel = String(spec ?? "").trim();
  let all = false;
  if (/\s\*$/.test(sel)) {
    all = true;
    sel = sel.replace(/\s\*$/, "").trim();
  }
  let attr = "text";
  const at = sel.lastIndexOf("@");
  if (at >= 0 && /^[A-Za-z_][\w:-]*$/.test(sel.slice(at + 1))) {
    attr = sel.slice(at + 1).toLowerCase();
    sel = sel.slice(0, at).trim();
  }
  let els;
  try {
    els = sel === "" ? [row] : Array.from(row.querySelectorAll(sel));
  } catch (e) {
    throw new Error("选择器写错了：「" + sel + "」");
  }
  if (!all) els = els.slice(0, 1);
  const read = (el) => {
    if (attr === "text") return __qiaoClip(el.innerText ?? el.textContent, 2000);
    if (attr === "value") {
      if (el.tagName === "INPUT" && String(el.type).toLowerCase() === "password") return "";
      return __qiaoClip(el.value ?? el.getAttribute("value"), 2000);
    }
    const raw = el.getAttribute(attr);
    if (raw === null) return "";
    if (attr === "href" || attr === "src") {
      try {
        return new URL(raw, el.ownerDocument.baseURI).href;
      } catch (e) {}
    }
    return __qiaoClip(raw, 2000);
  };
  const values = els.map(read).filter((v) => v !== "");
  return all ? values.join(" | ") : (values[0] ?? "");
}

function __qiaoExtract(args) {
  const maxRows = Math.max(1, Math.min(Number(args.maxRows) || 100, 500));
  const maxChars = Math.max(500, Math.min(Number(args.maxChars) || 20000, 60000));
  const fields = args.fields && typeof args.fields === "object" ? Object.entries(args.fields) : [];
  const list = String(args.list || "").trim();
  let rows;
  if (list === "") rows = [document.documentElement];
  else {
    try {
      rows = Array.from(document.querySelectorAll(list));
    } catch (e) {
      throw new Error("选择器写错了：「" + list + "」");
    }
    rows = rows.filter((el) => !__qiaoHidden(el));
  }
  const found = rows.length;
  const out = [];
  let chars = 0;
  let cut = false;
  for (const row of rows) {
    if (out.length >= maxRows) {
      cut = true;
      break;
    }
    let item;
    if (fields.length === 0) item = { text: __qiaoClip(row.innerText ?? row.textContent, 2000) };
    else {
      item = {};
      for (const [name, spec] of fields) item[name] = __qiaoExtractField(row, spec);
    }
    const size = JSON.stringify(item).length;
    if (chars + size > maxChars && out.length > 0) {
      cut = true;
      break;
    }
    chars += size;
    out.push(item);
  }
  return { url: location.href, title: document.title, found, rows: out, truncated: cut };
}

// The login fields for Qiao's password card (browser_credentials.go): the
// first password box that shows, the account box before it (or, on the
// first page of a two-step sign-in, the account box alone), and a box for a
// one-time code. Same-origin frames count; refs as observe gives them.
function __qiaoCredFields() {
  const docs = [];
  const walk = (doc) => {
    docs.push(doc);
    for (const frame of doc.querySelectorAll("iframe, frame")) {
      try {
        if (frame.contentDocument) walk(frame.contentDocument);
      } catch (e) {}
    }
  };
  walk(document);
  const shown = (el) => {
    if (el.disabled || el.readOnly || __qiaoHidden(el)) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 2 && r.height >= 2;
  };
  const inputs = [];
  for (const doc of docs) for (const el of doc.querySelectorAll("input")) if (shown(el)) inputs.push(el);
  const type = (el) => (el.getAttribute("type") || "text").toLowerCase();
  const auto = (el) => (el.getAttribute("autocomplete") || "").toLowerCase();
  const words = (el) => [el.name, el.id, el.getAttribute("placeholder"), el.getAttribute("aria-label"), auto(el)].filter(Boolean).join(" ");
  const texty = (el) => ["text", "email", "tel", "number", "search", ""].includes(type(el));
  const CODE = /one-time-code|验证码|校验码|动态码|动态密码|短信|otp|sms|verif|captcha|(^|[^a-z])code([^a-z]|$)/i;
  const SMS = /one-time-code|短信|动态|sms|otp/i;
  const USER = /username|user|login|account|email|phone|mobile|tel|账号|帐号|用户名|手机|邮箱/i;
  // A code split into one box per digit (华为「需要验证您的身份」: six unlabeled boxes): the first box
  // stands for the code, boxes says how many; nothing else counts those boxes as an account box.
  const group = __qiaoBoxGroups(inputs)[0] || null;
  const inGroup = (el) => group !== null && group.includes(el);
  const pass = inputs.find((el) => type(el) === "password" && !inGroup(el)) || null;
  const codes = inputs.filter((el) => texty(el) && !inGroup(el) && (auto(el) === "one-time-code" || CODE.test(words(el))));
  const code = codes.find((el) => SMS.test(words(el))) || codes[0] || (group ? group[0] : null);
  const boxes = code !== null && inGroup(code) ? group.length : 0;
  const accounts = inputs.filter((el) => texty(el) && el !== code && !inGroup(el) && type(el) !== "search" && !/search|搜索/i.test(words(el)));
  let user = null;
  if (pass) {
    const before = accounts.filter((el) => el.ownerDocument === pass.ownerDocument && el.compareDocumentPosition(pass) & Node.DOCUMENT_POSITION_FOLLOWING).reverse();
    user = before.find((el) => auto(el) === "username" || USER.test(words(el))) || before[0] || null;
  } else {
    user = accounts.find((el) => auto(el) === "username" || USER.test(words(el))) || null;
  }
  const out = { user: user ? __qiaoRef(user) : "", pass: pass ? __qiaoRef(pass) : "", code: code ? __qiaoRef(code) : "" };
  if (boxes > 1) out.boxes = boxes;
  return out;
}

// Runs of one-character boxes that together take a code: 4 to 8 visible inputs next to each other
// (each one's parent or grandparent holds the next), as wide as each other, each taking one
// character (maxlength 1) or at most 64 px wide. inputs: the visible inputs in page order.
function __qiaoBoxGroups(inputs) {
  const kind = (el) => (el.getAttribute("type") || "text").toLowerCase();
  const box = (el) => ["text", "tel", "number", "password", ""].includes(kind(el)) && (el.maxLength === 1 || el.getBoundingClientRect().width <= 64);
  const near = (a, b) => {
    if (a.ownerDocument !== b.ownerDocument) return false;
    const up = (el) => [el.parentElement, el.parentElement && el.parentElement.parentElement].filter(Boolean);
    const ups = up(a);
    return up(b).some((p) => ups.includes(p));
  };
  const groups = [];
  let run = [];
  const close = () => {
    if (run.length >= 4 && run.length <= 8) groups.push(run);
    run = [];
  };
  for (const el of inputs) {
    if (!box(el)) {
      close();
      continue;
    }
    const last = run[run.length - 1];
    if (last && !(near(last, el) && Math.abs(last.getBoundingClientRect().width - el.getBoundingClientRect().width) <= 4)) close();
    run.push(el);
  }
  close();
  return groups;
}

// The box group the code box ref starts (credFields' boxes), in order.
function __qiaoBoxesOf(ref) {
  const first = __qiaoLookup(ref);
  const inputs = [...first.ownerDocument.querySelectorAll("input")].filter((el) => !el.disabled && !el.readOnly && !__qiaoHidden(el));
  const group = __qiaoBoxGroups(inputs).find((g) => g.includes(first));
  return group ? group.slice(group.indexOf(first)) : [first];
}

// fillBoxes: one character of value into each box of the group (the fallback when typing into
// the first box did not move along by itself); boxesValue: what the group holds now.
function __qiaoFillBoxes(args) {
  const boxes = __qiaoBoxesOf(args.ref);
  const chars = [...String(args.value ?? "")];
  boxes.forEach((el, i) => {
    el.focus({ preventScroll: true });
    __qiaoSetValue(el, chars[i] ?? "");
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: chars[i] ?? "" }));
  });
  return { ok: boxes.map((el) => el.value).join("") === chars.join("") };
}
function __qiaoBoxesValue(args) {
  return { value: __qiaoBoxesOf(args.ref).map((el) => el.value).join("") };
}

// Short visible text on the page and its same-origin frames, each line marked alert when it reads
// as a hint or an error (role alert, a live region, an error / tip class near it, red text). upload
// compares them before and after its click: a page that wants something first says so
// (2026-12-06 AGC: 「请先选择使用场景」 under the upload box, 14 failed uploads).
function __qiaoNotes() {
  const out = [];
  const seen = new Set();
  const HINT = /error|invalid|warn|danger|tip|notice|message|toast|help|提示|错误/i;
  const cls = (el) => (typeof el.className === "string" ? el.className : el.className?.baseVal) || "";
  const visit = (doc) => {
    const root = doc.body || doc.documentElement;
    if (!root) return;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n = 0;
    while (walker.nextNode() && n < 4000 && out.length < 400) {
      n += 1;
      const text = walker.currentNode.nodeValue.replace(/\s+/g, " ").trim();
      if (text.length < 2 || text.length > 60 || seen.has(text)) continue;
      const el = walker.currentNode.parentElement;
      if (!el || ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(el.tagName) || __qiaoHidden(el)) continue;
      seen.add(text);
      let alert = false;
      for (let a = el, i = 0; a && i < 4; a = a.parentElement, i += 1) {
        if (a.getAttribute("role") === "alert" || a.hasAttribute("aria-live") || HINT.test(cls(a)) || HINT.test(a.id || "")) {
          alert = true;
          break;
        }
      }
      if (!alert) {
        const c = (doc.defaultView.getComputedStyle(el).color.match(/\d+/g) || []).map(Number);
        alert = c.length >= 3 && c[0] > 170 && c[1] < 110 && c[2] < 110;
      }
      out.push({ text, alert });
    }
    for (const frame of doc.querySelectorAll("iframe, frame")) {
      try {
        if (frame.contentDocument) visit(frame.contentDocument);
      } catch (e) {}
    }
  };
  try {
    visit(document);
  } catch (e) {}
  return out;
}

// Where this script runs, for a frame the shell reached by itself (a cross-origin frame: the password
// card's sign-in box inside one). vw / vh: its viewport in CSS pixels.
function __qiaoWhere() {
  return { href: location.href, vw: innerWidth, vh: innerHeight };
}

// In the top document: the frame element showing a cross-origin document at href with a viewport of
// vw × vh, scrolled into view, and where its content starts in the top viewport (x, y) and how many
// top CSS pixels one of its pixels takes (scale). The virtual mouse clicks a point inside it there.
async function __qiaoFrameBox(args) {
  let want = null;
  try {
    want = new URL(String(args.href || ""));
  } catch (e) {}
  const found = [];
  const walk = (doc) => {
    for (const el of doc.querySelectorAll("iframe, frame")) {
      let inner = null;
      try {
        inner = el.contentDocument;
      } catch (e) {}
      if (inner) {
        walk(inner);
        continue;
      }
      if (__qiaoHidden(el)) continue;
      let score = 0;
      try {
        const src = new URL(el.getAttribute("src") || "", doc.baseURI);
        if (want && src.origin === want.origin) score += src.pathname === want.pathname ? 3 : 2;
      } catch (e) {}
      const scale = args.vw > 0 ? el.clientWidth / args.vw : 0;
      if (scale > 0 && Math.abs(el.clientHeight - args.vh * scale) <= 2) score += Math.abs(scale - 1) < 0.01 ? 2 : 1;
      if (score > 0) found.push({ el, score, scale });
    }
  };
  walk(document);
  found.sort((a, b) => b.score - a.score);
  const best = found[0];
  if (!best || (found[1] && found[1].score === best.score)) return { found: false };
  const r0 = best.el.getBoundingClientRect();
  if (r0.top < 0 || r0.left < 0 || r0.bottom > innerHeight || r0.right > innerWidth) {
    best.el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    await __qiaoFrame();
  }
  const r = best.el.getBoundingClientRect();
  const off = __qiaoFrames(best.el);
  const style = best.el.ownerDocument.defaultView.getComputedStyle(best.el);
  const x = off.x + r.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
  const y = off.y + r.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
  return { found: true, x, y, scale: best.scale || 1 };
}

async function __qiaoAgent(op, args) {
  switch (op) {
    case "observe":
      return __qiaoObserve(args);
    case "resolve":
      return await __qiaoResolve(args);
    case "click":
      return __qiaoClick(args);
    case "clicked":
      return __qiaoClicked();
    case "prepareType":
      return __qiaoPrepareType(args);
    case "paste":
      return __qiaoPaste(args);
    case "matches":
      return __qiaoMatches(args);
    case "findText":
      return __qiaoFindText(args);
    case "relocate":
      return __qiaoRelocate(args);
    case "scrollInfo":
      return __qiaoScrollInfo();
    case "clip":
      return __qiaoClip(args.text, args.max);
    case "describe":
      return __qiaoDescribe2(args);
    case "nameAt":
      return __qiaoNameAt(args);
    case "fileTrigger":
      return __qiaoFileTrigger(args);
    case "marks":
      return __qiaoMarks();
    case "fill":
      return __qiaoFill(args);
    case "fillBoxes":
      return __qiaoFillBoxes(args);
    case "boxesValue":
      return __qiaoBoxesValue(args);
    case "notes":
      return __qiaoNotes();
    case "where":
      return __qiaoWhere();
    case "frameBox":
      return await __qiaoFrameBox(args);
    case "select":
      return __qiaoSelect(args);
    case "focus":
      return __qiaoFocus(args);
    case "press":
      return __qiaoPress(args);
    case "scroll":
      return __qiaoScroll(args);
    case "waitText":
      return await __qiaoWaitText(args);
    case "extract":
      return __qiaoExtract(args);
    case "credFields":
      return __qiaoCredFields();
    default:
      throw new Error("unknown op " + op);
  }
}
