// 客户跟进的界面。数据层在 store.js（ClientStore）：index.json 是摘要，clients/<id>.json 是每位客户的全部资料。
// 列表 / 看板只读 index.json；点开一位客户才读它自己的文件。Agent 改了文件（watch）就重读。
const S = window.ClientStore;
const $ = (id) => document.getElementById(id);
const app = $("app");
const detail = $("detail");

let wb = null;
let store = null;
const state = { view: "list", scope: "all", stage: "", tag: "", sort: "next", q: "" };
let current = null; // 打开的客户（完整资料，含 logs）；新建还没存时带 draft: true
let refreshLater = false; // 用户正在详情里打字时，外面来的更新等他离开输入框再刷新
let dragging = false;

// ---------- 小工具 ----------
/** 换掉一个节点的子节点：跳过 null / false（原生 replaceChildren 会把 null 当成文字「null」放进去）。 */
const fill = (node, ...kids) => node.replaceChildren(...kids.flat().filter((c) => c != null && c !== false));

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "text") node.textContent = v;
    else if (k === "className") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "value") node.value = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const child of children.flat()) if (child != null && child !== false) node.append(child);
  return node;
}
const btn = (text, onclick, variant = "ghost", size = "sm") => el("button", { className: "qu-btn", type: "button", "data-variant": variant, "data-size": size, onclick, text });
const tag = (text, tone) => el("span", { className: "qu-tag", "data-size": "sm", "data-tone": tone, text });
// 主题色只留给主按钮和选中项：阶段用灰、蓝、绿，流失只描边
const STAGE_TONE = { 线索: null, 沟通中: null, 报价: "info", 成交: "ok", 流失: null };
const stageTag = (stage) => {
  const t = tag(stage, STAGE_TONE[stage]);
  if (stage === "流失") t.setAttribute("data-outline", "");
  return t;
};
const WEEK = "日一二三四五六";
function fmtDate(d) {
  if (!d) return "";
  const date = new Date(`${d}T00:00:00`);
  const md = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === new Date().getFullYear() ? `${md} 周${WEEK[date.getDay()]}` : `${date.getFullYear()}年${md}`;
}
function money(n) {
  if (!n) return "";
  if (n >= 10000) return `¥${(n / 10000).toFixed(n >= 1e6 ? 0 : 1).replace(/\.0$/, "")}万`;
  return `¥${n.toLocaleString("zh-CN")}`;
}
const fail = (error, what = "没存上") => {
  console.warn(error);
  wb.toast(`${what}：${error.message}`, { tone: "danger" });
};

// 跟进到期情况：结束了的阶段不提醒
function due(e) {
  if (S.CLOSED.has(e.stage)) return { kind: "closed", label: e.next ? fmtDate(e.next) : "" };
  if (!e.next) return { kind: "none", label: "" };
  const t = S.today();
  if (e.next < t) return { kind: "overdue", label: `过期 ${S.daysBetween(e.next, t)} 天` };
  if (e.next === t) return { kind: "today", label: "今天跟进" };
  if (e.next <= S.weekEnd()) return { kind: "week", label: fmtDate(e.next) };
  return { kind: "later", label: fmtDate(e.next) };
}
// 过期、今天要跟进才用标签（红、黄）；其他日期只是一行淡字
const DUE_TONE = { overdue: "danger", today: "warn" };
function dueTag(e) {
  const d = due(e);
  if (!d.label) return null;
  if (!DUE_TONE[d.kind]) return el("span", { className: "qu-item-meta due", text: d.label });
  const t = tag(d.label, DUE_TONE[d.kind]);
  t.classList.add("due");
  return t;
}

// ---------- 筛选、排序 ----------
const inScope = (e, scope) => {
  if (scope === "all") return true;
  if (S.CLOSED.has(e.stage) || !e.next) return false;
  return e.next <= (scope === "today" ? S.today() : S.weekEnd());
};
function filtered({ ignoreStage = false } = {}) {
  const q = state.q.trim().toLowerCase();
  const rows = store.list.filter((e) =>
    inScope(e, state.scope)
    && (ignoreStage || !state.stage || e.stage === state.stage)
    && (!state.tag || (e.tags ?? []).includes(state.tag))
    && (!q || [e.name, e.company, e.contact, ...(e.tags ?? [])].some((v) => String(v ?? "").toLowerCase().includes(q))));
  const byName = (a, b) => a.name.localeCompare(b.name, "zh-CN");
  if (state.sort === "name") return rows.sort(byName);
  if (state.sort === "updated") return rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  // 按下次跟进：进行中的在前、日期早的在前，没定日期的、结束了的在后
  const rank = (e) => (S.CLOSED.has(e.stage) ? 2 : e.next ? 0 : 1);
  return rows.sort((a, b) => rank(a) - rank(b) || String(a.next).localeCompare(String(b.next)) || byName(a, b));
}
const GROUPS = [["overdue", "已过期"], ["today", "今天"], ["week", "本周"], ["later", "以后"], ["none", "没定日期"], ["closed", "已结束"]];

// ---------- 顶部的筛选条 ----------
function renderFilters() {
  const all = store.list;
  const count = (scope) => all.filter((e) => inScope(e, scope)).length;
  const scopes = [["all", "全部", all.length], ["today", "今天要跟进", count("today")], ["week", "本周要跟进", count("week")]];
  fill($("scope"), ...scopes.map(([value, label, n]) => el("button", {
    className: "qu-seg-item", type: "button", role: "radio", "aria-checked": String(state.scope === value),
    onclick: () => { state.scope = value; renderMain(); },
  }, label, n ? el("span", { className: "count", "data-alert": value !== "all" && n ? "" : null, text: String(n) }) : null)));

  const stageSel = $("stage");
  fill(stageSel, el("option", { value: "", text: "全部阶段" }), ...S.STAGES.map((s) => el("option", { value: s, text: `${s}（${all.filter((e) => e.stage === s).length}）` })));
  stageSel.value = state.stage;
  stageSel.hidden = state.view === "board";

  const freq = new Map();
  for (const e of all) for (const t of e.tags ?? []) freq.set(t, (freq.get(t) ?? 0) + 1);
  const tags = [...freq].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"));
  if (state.tag && !freq.has(state.tag)) state.tag = "";
  const tagSel = $("tag");
  fill(tagSel, el("option", { value: "", text: "全部标签" }), ...tags.map(([t, n]) => el("option", { value: t, text: `${t}（${n}）` })));
  tagSel.value = state.tag;
  tagSel.hidden = tags.length === 0;
  $("sort").hidden = state.view === "board";
  for (const b of $("view").children) b.setAttribute("aria-checked", String(b.dataset.value === state.view));
}

function renderMain() {
  if (dragging) return;
  app.dataset.view = state.view;
  renderFilters();
  if (state.view === "list") renderList();
  else renderBoard();
}

// ---------- 列表 ----------
function row(e) {
  const sub = [e.company, e.lastLog ? `上次跟进 ${fmtDate(e.lastLog).split(" ")[0]}` : ""].filter(Boolean).join(" · ");
  return el("div", {
    className: "qu-item row-item", "data-clickable": true, "data-selected": current?.id === e.id, role: "button", tabindex: "0", "data-id": e.id,
    onclick: () => void openClient(e.id),
    onkeydown: (ev) => { if (ev.key === "Enter") void openClient(e.id); },
  },
  el("div", { className: "qu-item-text" }, el("div", { className: "qu-item-title", text: e.name }), sub ? el("div", { className: "qu-item-desc", text: sub }) : null),
  el("div", { className: "r-tags" }, ...(e.tags ?? []).slice(0, 3).map((t) => tag(t))),
  el("span", { className: "qu-item-meta r-amount", text: money(e.amount) }),
  el("div", { className: "r-stage" }, stageTag(e.stage)),
  el("div", { className: "r-due" }, dueTag(e)));
}

// 空状态：一个图标 + 一句话（+ 一个动作）
const empty = (icon, title, action) => el("div", { className: "qu-empty" },
  el("div", { className: "qu-empty-icon" }, el("i", { className: "qu-i", "data-icon": icon, "aria-hidden": "true" })),
  el("div", { className: "qu-empty-title", text: title }),
  action ? el("div", { className: "qu-empty-action" }, action) : null);

function renderList() {
  const root = $("list");
  if (store.list.length === 0) return fill(root, empty("user", "还没有客户", btn("从表格导入", () => void importCsv(), "secondary")));
  const rows = filtered();
  if (rows.length === 0) return fill(root, empty("search", "没有符合条件的客户"));
  if (state.sort !== "next") return fill(root, el("div", { className: "qu-list" }, ...rows.map(row)));
  const out = [];
  for (const [kind, label] of GROUPS) {
    const part = rows.filter((e) => due(e).kind === kind);
    if (!part.length) continue;
    out.push(el("section", { className: "group" },
      el("div", { className: "qu-section-head" }, el("h2", { className: "qu-section-title" }, label, el("span", { className: "count", text: String(part.length) }))),
      el("div", { className: "qu-list" }, ...part.map(row))));
  }
  fill(root, ...out);
}

// ---------- 看板（按阶段分列，拖卡片换阶段） ----------
function renderBoard() {
  const rows = filtered({ ignoreStage: true });
  fill($("board"), ...S.STAGES.map((stage) => {
    const items = rows.filter((e) => e.stage === stage);
    const sum = items.reduce((n, e) => n + (e.amount || 0), 0);
    return el("section", { className: "col", "data-stage": stage },
      el("header", { className: "col-head qu-section-head" },
        el("h2", { className: "qu-section-title" }, stage, el("span", { className: "count", text: String(items.length) })),
        sum ? el("div", { className: "qu-section-actions qu-item-meta", text: money(sum) }) : null),
      el("div", { className: "col-cards" }, ...items.map((e) => el("div", { className: "qu-card card", "data-interactive": true, "data-selected": current?.id === e.id, "data-id": e.id, tabindex: "0", onpointerdown: (ev) => startDrag(ev, e), onkeydown: (ev) => { if (ev.key === "Enter") void openClient(e.id); } },
        el("div", { className: "qu-card-head" }, el("div", { className: "qu-card-titles" },
          el("h3", { className: "qu-card-title", text: e.name }),
          e.company ? el("p", { className: "qu-card-desc", text: e.company }) : null)),
        (e.amount || dueTag(e)) ? el("div", { className: "qu-card-foot" }, el("span", { className: "qu-item-meta", text: money(e.amount) }), dueTag(e)) : null))));
  }));
}

// 拖动用 pointer 事件：按下后挪过 5px 才算拖（否则是点开），松手时落在哪一列就换成那个阶段。
// move / up 挂在 window 上：鼠标挪得快、一下离开卡片也接得住
function startDrag(ev, entry) {
  if (ev.button !== 0) return;
  const card = ev.currentTarget;
  const board = $("board");
  const x0 = ev.clientX;
  const y0 = ev.clientY;
  let ghost = null;
  let target = null;
  const rect = card.getBoundingClientRect();
  const move = (e) => {
    if (!ghost) {
      if (Math.hypot(e.clientX - x0, e.clientY - y0) < 5) return;
      dragging = true;
      app.classList.add("is-dragging");
      ghost = card.cloneNode(true);
      ghost.classList.add("ghost");
      ghost.style.width = `${rect.width}px`;
      document.body.append(ghost);
      card.classList.add("dragging");
    }
    ghost.style.transform = `translate(${e.clientX - x0 + rect.left}px, ${e.clientY - y0 + rect.top}px) rotate(2deg)`;
    const col = document.elementFromPoint(e.clientX, e.clientY)?.closest(".col");
    if (col !== target) {
      target?.classList.remove("drop");
      target = col;
      target?.classList.add("drop");
    }
    // 拖到边上时把看板往那边滚
    const b = board.getBoundingClientRect();
    if (e.clientX < b.left + 40) board.scrollLeft -= 14;
    else if (e.clientX > b.right - 40) board.scrollLeft += 14;
  };
  const end = (e) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    if (!ghost) {
      if (e.type === "pointerup") void openClient(entry.id);
      return;
    }
    ghost.remove();
    card.classList.remove("dragging");
    target?.classList.remove("drop");
    dragging = false;
    app.classList.remove("is-dragging");
    const stage = target?.dataset.stage;
    if (e.type === "pointerup" && stage && stage !== entry.stage) void changeStage(entry.id, stage);
    else renderMain();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
}

async function changeStage(id, stage) {
  const entry = store.list.find((e) => e.id === id);
  if (entry) entry.stage = stage; // 先挪过去，写完再以文件为准
  renderMain();
  try {
    const c = await store.update(id, (c) => { c.stage = stage; });
    if (current?.id === id) { current = c; renderDetail(); }
  } catch (error) {
    fail(error);
  }
  renderMain();
}

// ---------- 打开、选中 ----------
function selectCurrent() {
  if (!current || current.draft) return wb.select(null);
  const c = current;
  const last = [...c.logs].sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  const text = [`${c.stage}${c.company ? `，${c.company}` : ""}`, c.next ? `下次跟进 ${c.next}` : "", last ? `最近跟进 ${last.date}（${last.method}）：${last.content}` : ""].filter(Boolean).join("；");
  wb.select({ label: `客户「${c.name}」`, file: S.clientPath(c.id), at: `#${c.id}`, text: text.slice(0, 1000) });
}

async function openClient(id) {
  try {
    current = await store.get(id);
  } catch (error) {
    if (error.code === "NOT_FOUND") { await refresh(); return wb.toast("这位客户已经删掉了", { tone: "warning" }); }
    return fail(error, "打不开");
  }
  selectCurrent();
  renderDetail();
  renderMain();
}

function closeDetail() {
  current = null;
  wb.select(null);
  renderDetail();
  renderMain();
}

function newClient() {
  current = { draft: true, name: "", company: "", contact: "", stage: state.stage || S.STAGES[0], next: "", amount: null, closeDate: "", tags: state.tag ? [state.tag] : [], note: "", logs: [] };
  wb.select(null);
  renderDetail();
  renderMain();
  detail.querySelector("input[name=name]")?.focus();
}

const sameNameOthers = (name, id) => store.list.filter((e) => e.id !== id && S.sameName(e.name, name));

// ---------- 详情 ----------
const FIELDS = [
  ["name", "名字", "text"], ["company", "公司", "text"], ["contact", "联系方式", "text"], ["stage", "阶段", "stage"],
  ["next", "下次跟进", "next"], ["amount", "金额（元）", "amount"], ["closeDate", "预计成交", "date"], ["tags", "标签", "tags"], ["note", "备注", "note"],
];

function renderDetail() {
  refreshLater = false;
  app.dataset.open = current ? "1" : "0";
  if (!current) return fill(detail, );
  const c = current;
  const head = el("header", { className: "d-head qu-section-head" },
    el("button", { className: "qu-btn back", type: "button", "data-variant": "ghost", "data-size": "sm", onclick: closeDetail },
      el("span", { className: "narrow-only", text: "返回" }),
      el("span", { className: "wide-only", text: "关闭" })),
    el("h2", { className: "qu-section-title d-title", text: c.draft ? "新客户" : c.name }),
    c.draft ? null : el("div", { className: "qu-section-actions" }, btn("写跟进建议", () => void suggest(), "secondary"), btn("删除", () => void removeClient())));
  const dup = sameNameOthers(c.name, c.id);
  const warn = !c.draft && dup.length ? el("div", { className: "qu-notice", "data-tone": "warn", role: "status" },
    el("span", { className: "qu-notice-icon" }, el("i", { className: "qu-i", "data-icon": "warn", "aria-hidden": "true" })),
    el("div", { className: "qu-notice-body", text: `还有一位同名客户${dup[0].company ? `（${dup[0].company}）` : ""}` }),
    el("div", { className: "qu-notice-action" }, btn("打开", () => void openClient(dup[0].id), "ghost", "xs"))) : null;
  const form = el("form", { className: "fields qu-form", onsubmit: (e) => e.preventDefault() }, ...FIELDS.map(([key, label, kind]) => el("label", { className: `f-${key}`, for: kind === "tags" ? "tag-input" : null }, label, fieldInput(key, kind))));
  fill(detail, head, el("div", { className: "d-body" }, warn, form, c.draft ? null : followSection()));
  detail.scrollTop = 0;
}

function fieldInput(key, kind) {
  const c = current;
  const onchange = (e) => void saveField(key, e.target.value);
  if (kind === "stage") return el("select", { name: key, onchange }, ...S.STAGES.map((s) => el("option", { value: s, text: s, selected: c.stage === s })));
  if (kind === "note") return el("textarea", { name: key, rows: "3", value: c.note, onchange });
  if (kind === "amount") return el("input", { name: key, type: "number", min: "0", step: "any", inputmode: "decimal", value: c.amount ?? "", onchange });
  if (kind === "date") return el("input", { name: key, type: "date", value: c[key], onchange });
  if (kind === "next") {
    // 下次跟进：日期 + 常用的几个快捷按钮
    const input = el("input", { name: key, type: "date", value: c.next, onchange });
    const quick = (text, days) => btn(text, () => { input.value = S.addDays(null, days); void saveField("next", input.value); }, "ghost", "xs");
    return el("div", { className: "inline" }, input, quick("明天", 1), quick("3 天后", 3), quick("下周", 7));
  }
  if (kind === "tags") return tagEditor();
  return el("input", { name: key, type: "text", value: c[key], autocomplete: "off", onchange });
}

// 标签：已有的显示成小标签（点 × 去掉），输入框回车或逗号加一个；候选是所有客户用过的标签
function tagEditor() {
  const all = [...new Set(store.list.flatMap((e) => e.tags ?? []))];
  const list = el("datalist", { id: "tag-options" }, ...all.map((t) => el("option", { value: t })));
  // id 给外面的 <label for>：点「标签」两个字聚焦输入框（不然 label 会去点第一个标签的 ×，把它删掉）
  const input = el("input", { id: "tag-input", type: "text", list: "tag-options", placeholder: "加标签", autocomplete: "off" });
  const add = () => {
    const more = S.cleanTags(input.value);
    input.value = "";
    if (more.length) void saveField("tags", [...current.tags, ...more]);
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === "," || e.key === "，") { e.preventDefault(); add(); }
    else if (e.key === "Backspace" && !input.value && current.tags.length) void saveField("tags", current.tags.slice(0, -1));
  });
  input.addEventListener("blur", add);
  const chips = current.tags.map((t) => el("span", { className: "qu-tag" }, t, el("button", { className: "qu-tag-close", type: "button", "aria-label": `去掉 ${t}`, onclick: () => void saveField("tags", current.tags.filter((x) => x !== t)) }, el("i", { className: "qu-i", "data-icon": "close", "aria-hidden": "true" }))));
  return el("div", { className: "qu-input qu-taginput tags-edit" }, ...chips, input, list);
}

async function saveField(key, raw) {
  const value = key === "amount" ? S.cleanAmount(raw) : key === "tags" ? S.cleanTags(raw) : key === "next" || key === "closeDate" ? S.cleanDate(raw) : String(raw).trim();
  if (current.draft) {
    current[key] = value;
    if (key === "tags") rerenderTags();
    if (key === "name" && value) await commitDraft();
    return;
  }
  if (key === "name" && !value) return renderDetail(); // 名字不能空：换回原来的
  const id = current.id;
  try {
    const saved = await store.update(id, (c) => { c[key] = value; });
    if (current?.id !== id) return renderMain();
    current = saved;
    if (key === "tags") rerenderTags();
    if (key === "name") detail.querySelector(".d-title").textContent = saved.name;
    if (key === "name" || key === "stage" || key === "next") selectCurrent();
  } catch (error) {
    if (error.code === "NOT_FOUND") { wb.toast(error.message, { tone: "warning" }); closeDetail(); await refresh(); return; }
    fail(error);
  }
  renderMain();
}

function rerenderTags() {
  const box = detail.querySelector(".tags-edit");
  const focused = box?.contains(document.activeElement);
  box?.replaceWith(tagEditor());
  if (focused) detail.querySelector(".tags-edit input")?.focus();
}

// 新客户第一次填了名字才建文件；同名的先问一句
async function commitDraft() {
  // 用户填完名字点去了哪个框（change 时焦点已经在那儿了）：建好、重画后回到它，不是一律跳到「公司」
  const next = document.activeElement?.getAttribute?.("name") || "company";
  const dup = sameNameOthers(current.name, null);
  if (dup.length) {
    const yes = await wb.confirm({ title: `已经有「${dup[0].name}」了`, text: dup[0].company ? `那位在${dup[0].company}。还要再建一位同名客户吗？` : "还要再建一位同名客户吗？", ok: "仍然新建" });
    if (!yes) return void openClient(dup[0].id);
  }
  const { draft, ...fields } = current;
  try {
    current = await store.add(fields);
  } catch (error) {
    return fail(error);
  }
  selectCurrent();
  renderDetail();
  renderMain();
  (detail.querySelector(`[name="${CSS.escape(next)}"]`) ?? detail.querySelector("input[name=company]"))?.focus();
}

async function removeClient() {
  const c = current;
  if (!(await wb.confirm({ title: `删除「${c.name}」？`, text: c.logs.length ? `连同 ${c.logs.length} 条跟进记录一起删，删了找不回。` : "删了找不回。", ok: "删除", danger: true }))) return;
  try {
    await store.remove(c.id);
  } catch (error) {
    return fail(error, "没删掉");
  }
  closeDetail();
}

// ---------- 跟进记录 ----------
function followSection() {
  const form = el("form", { className: "follow qu-form", onsubmit: (e) => { e.preventDefault(); void addLog(form); } },
    el("div", { className: "inline" },
      el("input", { name: "date", type: "date", value: S.today(), "aria-label": "日期" }),
      el("select", { name: "method", "aria-label": "方式" }, ...S.METHODS.map((m) => el("option", { value: m, text: m, selected: m === "微信" })))),
    el("textarea", { name: "content", rows: "2", placeholder: "聊了什么、对方怎么说", "aria-label": "跟进内容" }),
    el("div", { className: "inline" },
      el("label", { className: "next-label" }, "下次跟进", el("input", { name: "next", type: "date", "aria-label": "下次跟进" })),
      el("span", { className: "grow" }),
      el("button", { className: "qu-btn", type: "submit", "data-variant": "secondary", "data-size": "sm", text: "记一条" })));
  return el("section", { className: "logs" },
    el("div", { className: "qu-section-head" }, el("h3", { className: "qu-section-title" }, "跟进记录", el("span", { className: "count", text: current.logs.length ? String(current.logs.length) : "" }))),
    form, historyList());
}

function historyList() {
  // 新的在上面：按日期倒序，同一天的后记的在上
  const items = current.logs.map((l, i) => ({ ...l, i })).sort((a, b) => (a.date === b.date ? b.i - a.i : a.date < b.date ? 1 : -1));
  if (!items.length) return el("div", { className: "qu-empty history-empty" }, el("div", { className: "qu-empty-text", text: "还没有跟进记录" }));
  // qiao-ui 的时间线：日期 · 方式一行，下面是内容
  return el("ol", { className: "qu-timeline history" }, ...items.map((l) => el("li", { className: "qu-tl-item", "data-tone": "neutral" },
    el("span", { className: "qu-tl-dot" }),
    el("div", { className: "qu-tl-body" },
      el("div", { className: "qu-tl-head" },
        el("span", { className: "qu-tl-time" }, el("time", { datetime: l.date, text: fmtDate(l.date) }), el("span", { className: "qu-tl-sep", "aria-hidden": "true", text: " · " }), el("span", { className: "qu-tl-meta", text: l.method })),
        btn("删除", () => void removeLog(l), "ghost", "xs")),
      el("div", { className: "qu-tl-title h-text", text: l.content })))));
}

async function addLog(form) {
  const content = form.content.value.trim();
  if (!content) return form.content.focus();
  const log = { date: S.cleanDate(form.date.value) || S.today(), method: form.method.value, content };
  const next = S.cleanDate(form.next.value);
  const id = current.id;
  try {
    current = await store.update(id, (c) => {
      c.logs.push(log);
      if (next) c.next = next;
    });
  } catch (error) {
    return fail(error);
  }
  renderDetail();
  selectCurrent();
  renderMain();
}

async function removeLog(log) {
  if (!(await wb.confirm({ title: "删除这条跟进记录？", text: log.content.slice(0, 80), ok: "删除", danger: true }))) return;
  try {
    current = await store.update(current.id, (c) => {
      const at = c.logs.findIndex((l) => l.date === log.date && l.method === log.method && l.content === log.content);
      if (at >= 0) c.logs.splice(at, 1);
    });
  } catch (error) {
    return fail(error, "没删掉");
  }
  renderDetail();
  renderMain();
}

// ---------- 动作：请 AI 写跟进建议（只放进输入框，用户自己发） ----------
async function suggest() {
  try {
    const r = await wb.request("suggest", { id: current.id });
    if (r?.draft) wb.toast("已经放进输入框");
  } catch (error) {
    fail(error, "没放进去");
  }
}

// ---------- 导入、导出 CSV ----------
async function importCsv() {
  let paths;
  try {
    paths = await wb.files.pick({ to: "imports", multiple: false });
  } catch (error) {
    return fail(error, "没选上");
  }
  const path = paths?.[0];
  if (!path) return;
  if (!/\.(csv|txt|tsv)$/i.test(path)) return wb.toast("只能导入 CSV（在 Excel 里「另存为 CSV」）", { tone: "warning" });
  let items;
  try {
    items = S.rowsToClients(S.parseCsv(S.decodeText(await wb.files.readBytes(path))));
  } catch (error) {
    return fail(error, "读不了");
  }
  if (!items) return wb.toast("表头里要有「名字」或「客户」这一列", { tone: "warning" });
  // 和已有客户、表里前面的重名的跳过
  const seen = store.list.map((e) => e.name);
  const fresh = [];
  for (const c of items) {
    if (seen.some((n) => S.sameName(n, c.name))) continue;
    seen.push(c.name);
    fresh.push(c);
  }
  const skipped = items.length - fresh.length;
  if (!fresh.length) return wb.toast(items.length ? `${items.length} 位都已经有了` : "表里没有客户", { tone: "warning" });
  if (!(await wb.confirm({ title: `导入 ${fresh.length} 位客户？`, text: skipped ? `另有 ${skipped} 位和已有的重名，跳过。` : "", ok: "导入" }))) return;
  try {
    await store.addMany(fresh);
    wb.toast(`导入了 ${fresh.length} 位`, { tone: "success" });
  } catch (error) {
    fail(error, "导入到一半出错了");
    await refresh();
  }
  renderMain();
}

async function exportCsv() {
  if (!store.list.length) return wb.toast("还没有客户");
  try {
    const { path, count } = await store.exportCsv();
    wb.toast(`导出了 ${count} 位：${path}`, { tone: "success" });
  } catch (error) {
    fail(error, "没导出");
  }
}

// ---------- 页面工具（workbench.json 的 tools）：Agent 调，直接写文件 ----------
async function toolLogFollowup({ client, content, method, next, date }) {
  await store.load();
  const entry = store.find(client);
  const text = String(content ?? "").trim();
  if (!text) throw new Error("content 不能空");
  const when = S.cleanDate(date) || S.today();
  if (date && !S.cleanDate(date)) throw new Error("date 要是 YYYY-MM-DD");
  if (next && !S.cleanDate(next)) throw new Error("next 要是 YYYY-MM-DD");
  const how = S.METHODS.includes(method) ? method : "其他";
  const c = await store.update(entry.id, (c) => {
    c.logs.push({ date: when, method: how, content: text });
    if (next) c.next = S.cleanDate(next);
  });
  if (current?.id === c.id) { current = c; renderDetail(); }
  renderMain();
  return { id: c.id, name: c.name, logs: c.logs.length, next: c.next || null };
}

async function toolAddClient({ name, company, contact, stage, next, amount, tags, note }) {
  await store.load();
  const n = String(name ?? "").trim();
  if (!n) throw new Error("name 不能空");
  if (stage && !S.STAGES.includes(stage)) throw new Error(`stage 只能是 ${S.STAGES.join(" / ")}`);
  if (next && !S.cleanDate(next)) throw new Error("next 要是 YYYY-MM-DD");
  const dup = sameNameOthers(n, null).map((e) => e.id);
  const c = await store.add({ name: n, company, contact, stage, next, amount, tags, note });
  renderMain();
  return { id: c.id, file: S.clientPath(c.id), ...(dup.length ? { duplicateOf: dup } : {}) };
}

// ---------- 刷新（Agent 改了文件） ----------
async function refresh() {
  try {
    await store.load();
  } catch (error) {
    return fail(error, "读不了客户");
  }
  renderMain();
  if (!current || current.draft) return;
  const entry = store.list.find((e) => e.id === current.id);
  if (!entry) { wb.toast(`「${current.name}」被删掉了`, { tone: "warning" }); return closeDetail(); }
  if (entry.updatedAt === current.updatedAt) return;
  // 用户正在详情里打字：等他离开输入框再换成新的，免得吃掉正在输入的字
  if (detail.contains(document.activeElement) && document.activeElement.matches("input, textarea, select")) refreshLater = true;
  else await reloadCurrent();
}
async function reloadCurrent() {
  try {
    current = await store.get(current.id);
    renderDetail();
    selectCurrent();
  } catch (error) {
    if (error.code !== "NOT_FOUND") fail(error, "读不了");
  }
}

(async () => {
  wb = await Workbench.connect();
  store = S.createStore(wb);
  $("q").addEventListener("input", (e) => { state.q = e.target.value; renderMain(); });
  $("stage").addEventListener("change", (e) => { state.stage = e.target.value; renderMain(); });
  $("tag").addEventListener("change", (e) => { state.tag = e.target.value; renderMain(); });
  $("sort").addEventListener("change", (e) => { state.sort = e.target.value; renderMain(); });
  for (const b of $("view").children) b.addEventListener("click", () => { state.view = b.dataset.value; renderMain(); });
  $("add").addEventListener("click", newClient);
  $("import").addEventListener("click", () => void importCsv());
  $("export").addEventListener("click", () => void exportCsv());
  detail.addEventListener("focusout", () => setTimeout(() => {
    if (refreshLater && !detail.contains(document.activeElement)) void reloadCurrent();
  }, 0));
  wb.onTool("log_followup", toolLogFollowup);
  wb.onTool("add_client", toolAddClient);
  await refresh();
  wb.files.watch([S.INDEX, S.DIR], () => void refresh());
})();
