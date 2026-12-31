/**
 * 欢迎窗（welcome.css 开头有说明）几页共用的部分：应用图标、标题和介绍的文案、Windows 的 — ✕、主题、页面切换。
 * 首次安装（install.html）和登录 / 准备（index.html）都用它。
 */

/** 应用图标（build/appicon.svg 的圆角方块，字母 Q 镂空），跟着文字颜色填充。 */
export const ICON_PATH = "M21 13C21 14.5603 20.9772 16.6595 20.9304 17.681C20.8837 18.7025 20.8146 18.7233 20.7194 19.1288C20.6243 19.5344 20.5069 19.83 20.3595 20.1144C20.2121 20.3987 20.0425 20.6274 19.835 20.835C19.6274 21.0425 19.3987 21.2121 19.1144 21.3595C18.83 21.5069 18.5344 21.6243 18.1288 21.7194C17.7233 21.8146 17.7025 21.8837 16.681 21.9304C15.6595 21.9772 13.5603 22 12 22C10.4397 22 8.3405 21.9772 7.319 21.9304C6.2975 21.8837 6.2767 21.8146 5.8712 21.7194C5.4656 21.6243 5.17 21.5069 4.8856 21.3595C4.6013 21.2121 4.3726 21.0425 4.165 20.835C3.9575 20.6274 3.7879 20.3987 3.6405 20.1144C3.4931 19.83 3.3757 19.5344 3.2806 19.1288C3.1854 18.7233 3.1163 18.7025 3.0696 17.681C3.0228 16.6595 3 14.5603 3 13C3 11.4397 3.0228 9.3405 3.0696 8.319C3.1163 7.2975 3.1854 7.2767 3.2806 6.8712C3.3757 6.4656 3.4931 6.17 3.6405 5.8856C3.7879 5.6013 3.9575 5.3726 4.165 5.165C4.3726 4.9575 4.6013 4.7879 4.8856 4.6405C5.17 4.4931 5.4656 4.3757 5.8712 4.2806C6.2767 4.1854 6.2975 4.1163 7.319 4.0696C8.3405 4.0228 10.4397 4 12 4C13.5603 4 15.6595 4.0228 16.681 4.0696C17.7025 4.1163 17.7233 4.1854 18.1288 4.2806C18.5344 4.3757 18.83 4.4931 19.1144 4.6405C19.3987 4.7879 19.6274 4.9575 19.835 5.165C20.0425 5.3726 20.2121 5.6013 20.3595 5.8856C20.5069 6.17 20.6243 6.4656 20.7194 6.8712C20.8146 7.2767 20.8837 7.2975 20.9304 8.319C20.9772 9.3405 21 11.4397 21 13ZM 12.000 6.701 Q 13.076 6.701 13.825 6.939 Q 14.574 7.178 15.030 7.736 Q 15.487 8.295 15.698 9.234 Q 15.909 10.174 15.909 11.577 Q 15.909 12.966 15.698 13.913 Q 15.487 14.860 15.030 15.418 Q 14.574 15.976 13.825 16.215 Q 13.076 16.453 12.000 16.453 Q 10.924 16.453 10.175 16.215 Q 9.426 15.976 8.969 15.418 Q 8.513 14.860 8.302 13.913 Q 8.091 12.966 8.091 11.577 Q 8.091 10.174 8.302 9.234 Q 8.513 8.295 8.969 7.736 Q 9.426 7.178 10.175 6.939 Q 10.924 6.701 12.000 6.701 ZM 11.373 16.794 Q 12.245 17.148 13.192 17.372 Q 14.138 17.597 15.241 17.761 L 14.751 19.300 Q 13.593 19.041 12.647 18.612 Q 11.700 18.183 10.951 17.720 L 11.373 16.794 ZM 12.000 8.090 Q 11.196 8.090 10.733 8.410 Q 10.270 8.731 10.079 9.486 Q 9.889 10.242 9.889 11.577 Q 9.889 12.912 10.079 13.668 Q 10.270 14.424 10.733 14.744 Q 11.196 15.064 12.000 15.064 Q 12.803 15.064 13.260 14.744 Q 13.716 14.424 13.913 13.668 Q 14.111 12.912 14.111 11.577 Q 14.111 10.242 13.913 9.486 Q 13.716 8.731 13.260 8.410 Q 12.803 8.090 12.000 8.090 Z";

/** label 给了就是有名字的图片（欢迎窗的应用图标：「Qiao」），没给就是装饰（读屏跳过）。 */
export const iconSVG = (cls = "appicon", label = "") =>
  `<svg class="${cls}" viewBox="2 3 20 20" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}><path fill-rule="evenodd" d="${ICON_PATH}"/></svg>`;

export const isWindows = /Windows/.test(navigator.userAgent);

/** 填好页面里留的 data-icon 占位。 */
export function fillBrand(root = document) {
  for (const el of root.querySelectorAll("[data-icon]")) el.outerHTML = iconSVG(el.dataset.icon || "appicon", el.dataset.label || "");
}

/**
 * 品牌块和平常登录页的标题、介绍（知识库 design/qiao-welcome-small/left.html 方案 2）。
 * 讲原因的页（登录过期、确认是你本人……）不用这个标题，标题就是原因。登录页标题固定用这一句。
 */
export const BRAND_COPY = {
  zh: { headline: "你好，我是 Qiao", lines: ["一支 AI 团队，帮你把工作做完。", "说一声，就开工。"] },
  en: { headline: "Hi, I'm Qiao", lines: ["An AI team that gets your work done.", "Just say it, and it starts."] },
};

/** 品牌块轮换的几组（left.html 方案 2、1、3，加 12-03 新想的「一个人，也像一支团队」「越用越懂你」），第一组就是 BRAND_COPY。 */
export const BRAND_ROTATION = [
  BRAND_COPY,
  {
    zh: { headline: "你的 AI 团队，已就位", lines: ["助手各管一摊，一起把活干完。", "记忆、文件、自动化，都在一个地方。"] },
    en: { headline: "Your AI team is ready", lines: ["Each assistant owns a lane, together they finish.", "Memory, files, automation, all in one place."] },
  },
  {
    zh: { headline: "早点干完，早点下班", lines: ["Qiao 组好了一支 AI 团队，", "会写、会查、会做表，还会记住你的习惯。"] },
    en: { headline: "Done sooner, off sooner", lines: ["Qiao has put together an AI team", "that writes, researches, and learns your habits."] },
  },
  {
    zh: { headline: "一个人，也像一支团队", lines: ["Qiao 帮你分好工：有人写，有人查，有人核对。", "你只管拿主意。"] },
    en: { headline: "One person, a whole team", lines: ["Qiao splits up the writing, digging and checking.", "You just make the calls."] },
  },
  {
    zh: { headline: "越用越懂你", lines: ["Qiao 会记住你的习惯和资料，", "下次不用再从头讲。"] },
    en: { headline: "Knows you better every day", lines: ["Qiao remembers your habits and files,", "so you never start from scratch."] },
  },
];

/** 每组停留的时间，和淡出 / 淡入各自的时长。 */
export const BRAND_ROTATE_MS = 6000;
const BRAND_FADE_MS = 260;

let brandIndex = 0;
let brandLang = "zh";
let brandTimer = 0;

/**
 * 标题文字：里面的「Qiao」画成 Exo 2 字标（welcome.css .qiao-word，和侧栏、关于页同一份），其余照常是文字。
 * 字标是带 aria-label 的 img 角色，读屏仍读出「Qiao」。
 */
export function setHeadline(el, text) {
  el.replaceChildren(...String(text).split(/\b(Qiao)\b/).filter((p) => p !== "").map((p) => {
    if (p !== "Qiao") return document.createTextNode(p);
    const w = document.createElement("span");
    w.className = "qiao-word";
    w.setAttribute("role", "img");
    w.setAttribute("aria-label", "Qiao");
    return w;
  }));
}

function paintBrand(root) {
  const b = BRAND_ROTATION[brandIndex][brandLang];
  for (const el of root.querySelectorAll(".headline")) setHeadline(el, b.headline);
  for (const el of root.querySelectorAll(".lines")) el.replaceChildren(...b.lines.map((t) => Object.assign(document.createElement("div"), { textContent: t })));
}

/**
 * 填品牌块：.headline 放标题，.lines 放两行介绍（一行一个 div），之后每 BRAND_ROTATE_MS 换下一组：
 * 整块淡出、换字、淡入。换语言时重填当前这组，不从头开始。系统开了减少动效就停在第一组不换。
 */
export function fillBrandCopy(lang, root = document) {
  brandLang = lang === "en" ? "en" : "zh";
  paintBrand(root);
  if (brandTimer || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  brandTimer = setInterval(() => {
    const blocks = [...root.querySelectorAll(".brandblock")].filter((el) => el.offsetParent !== null);
    if (blocks.length === 0) return;
    for (const el of blocks) el.classList.add("swapping");
    setTimeout(() => {
      brandIndex = (brandIndex + 1) % BRAND_ROTATION.length;
      paintBrand(root);
      for (const el of blocks) el.classList.remove("swapping");
    }, BRAND_FADE_MS);
  }, BRAND_ROTATE_MS);
}

/** 发给宿主的原生消息（window_caption.go 的 qiao:window:*）。 */
export function post(msg) {
  try {
    if (window.chrome?.webview?.postMessage) return window.chrome.webview.postMessage(msg);
  } catch {}
  try { window.webkit?.messageHandlers?.external?.postMessage(msg); } catch {}
}

/** Windows：窗口没有系统标题栏，右上角画 — ✕。macOS 用系统红绿灯，什么都不画。 */
export function mountCaption(labels) {
  if (!isWindows) return;
  document.documentElement.dataset.win = "";
  const caps = document.createElement("div");
  caps.className = "caps";
  caps.innerHTML =
    `<button type="button" class="min" tabindex="-1" aria-label="${labels.min}" title="${labels.min}"><svg viewBox="0 0 10 10"><path d="M0 5.5h10"/></svg></button>` +
    `<button type="button" class="close" tabindex="-1" aria-label="${labels.close}" title="${labels.close}"><svg viewBox="0 0 10 10"><path d="M.5.5l9 9M9.5.5l-9 9"/></svg></button>`;
  for (const b of caps.querySelectorAll("button")) b.addEventListener("mousedown", (ev) => ev.preventDefault());
  caps.querySelector(".min").addEventListener("click", () => post("qiao:window:minimise"));
  caps.querySelector(".close").addEventListener("click", () => post("qiao:window:close"));
  document.body.append(caps);
}

export function setTheme(pref) {
  document.documentElement.dataset.theme = pref === "dark" || pref === "light" ? pref : "system";
  syncMode();
}

export function isDark() {
  const t = document.documentElement.dataset.theme;
  return t === "dark" || (t !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
}

/**
 * 颜色来自 qiao-ui 的 tokens.css，它按 html 的 data-qu-mode 分深浅。这里把 data-theme（light / dark / system）换算过去：
 * system 跟系统 prefers-color-scheme，系统切换时跟着换；页面直接改 data-theme 也跟着换。导入本模块时就设一次。
 */
function syncMode() {
  const mode = isDark() ? "dark" : "light";
  if (document.documentElement.dataset.quMode !== mode) document.documentElement.dataset.quMode = mode;
}
syncMode();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncMode);
new MutationObserver(syncMode).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

/**
 * 换页（section.page）：旧页淡出上移、新页从下方淡入；同一页不动。第一次直接出现，不做动画（窗口刚显示时不要闪一下空白）。
 */
let current = null;
export function showPage(el) {
  if (!el || current === el) return;
  const old = current;
  current = el;
  document.body.dataset.page = el.id; // 角上的版本号按页显隐（welcome.css .cornerver）
  if (!old) {
    el.hidden = false;
    el.style.transition = "none";
    el.classList.add("on");
    void el.offsetWidth;
    el.style.transition = "";
    return;
  }
  old.classList.remove("on");
  old.classList.add("leaving");
  setTimeout(() => {
    old.classList.remove("leaving");
    if (current !== old) old.hidden = true;
  }, 160);
  el.classList.remove("leaving");
  el.hidden = false;
  void el.offsetWidth;
  setTimeout(() => { if (current === el) el.classList.add("on"); }, 90);
}
export const currentPage = () => current;

/*
 * qiao-ui 组件的小助手。这几个窗口没有 React，按组件库 React 版渲染出来的标记手写（类名、data-*、aria-* 一致），
 * 外观全在 qiao-ui.css（scripts/sync-qiao-ui.sh 从组件库同步），这里不另写样式。
 */

/** qiao-ui 的 Check 图标（Icons.Check）。 */
const CHECK_SVG =
  '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';

/** 勾选框（.qu-check）或选择卡的勾（.qu-radio-card-mark）：选中时写 aria-checked="true" 并画勾，不选时清空（同 React 版）。 */
export function setMark(el, on) {
  if (el.classList.contains("qu-check")) el.setAttribute("aria-checked", String(on));
  el.innerHTML = on ? CHECK_SVG : "";
}

/**
 * 选择卡（qiao-ui RadioCards 的一张卡）：<button class="qu-card" role="radio|checkbox" data-choice>，
 * 头部 = 可选的图标 + 标题 / 说明 + 右边的 extra（附加文字 + 勾）。选中状态用 setCard 改。
 */
export function choiceCard({ role, value, title, desc = "", icon = null, note = "" }) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "qu-card";
  card.setAttribute("role", role);
  card.dataset.choice = role === "checkbox" ? "check" : "radio";
  card.dataset.interactive = "";
  card.dataset.ellipsis = ""; // 名字太长时标题、说明各一行省略
  card.dataset.value = value;
  card.style.cssText = "text-align: left; font: inherit; color: inherit; width: 100%";
  const head = document.createElement("div");
  head.className = "qu-card-head";
  if (icon) head.append(icon);
  const titles = document.createElement("div");
  titles.className = "qu-card-titles";
  const h = document.createElement("h3");
  h.className = "qu-card-title";
  h.textContent = title;
  h.title = title;
  titles.append(h);
  if (desc) {
    const p = document.createElement("p");
    p.className = "qu-card-desc";
    p.textContent = desc;
    titles.append(p);
  }
  const extra = document.createElement("div");
  extra.className = "qu-card-extra";
  if (note) {
    const n = document.createElement("span");
    n.className = "card-note";
    n.textContent = note;
    extra.append(n);
  }
  const mark = document.createElement("span");
  mark.className = "qu-radio-card-mark";
  mark.setAttribute("aria-hidden", "true");
  extra.append(mark);
  head.append(titles, extra);
  card.append(head);
  return card;
}

/** 选择卡的选中状态：aria-checked、data-selected、勾。 */
export function setCard(card, on) {
  card.setAttribute("aria-checked", String(on));
  card.toggleAttribute("data-selected", on);
  setMark(card.querySelector(".qu-radio-card-mark"), on);
}

/** 一组选择卡里的方向键：上下左右换到前后一张并聚焦，单选时同时选中（onPick）。 */
export function cardKeys(box, onPick) {
  box.addEventListener("keydown", (ev) => {
    const cards = [...box.querySelectorAll(".qu-card")];
    const i = cards.indexOf(document.activeElement);
    if (i < 0) return;
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[ev.key];
    let j = step ? (i + step + cards.length) % cards.length : ev.key === "Home" ? 0 : ev.key === "End" ? cards.length - 1 : -1;
    if (j < 0) return;
    ev.preventDefault();
    cards[j].focus();
    if (onPick) onPick(cards[j]);
  });
}

/** 进度条（.qu-progress）：frac 是 0–1 时画到那里，null 时是来回走的那种（data-indeterminate）。 */
export function setProgress(bar, frac) {
  const fill = bar.querySelector(".qu-progress-bar");
  bar.toggleAttribute("data-indeterminate", frac === null);
  fill.style.width = frac === null ? "" : Math.max(0, Math.min(1, frac)) * 100 + "%";
}
