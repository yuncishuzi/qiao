// 待办清单的界面。数据层在 store.js（文件格式、操作、归档规则都在那里）。
// 改数据一律走 mutate(op)：先改内存、马上重画，再排队写文件（persist 一个接一个写，不和自己打架）。
// Agent 改了文件（watch）就重读；页面工具 todo_add_item / todo_complete_item 也走同一个队列。
const $ = (id) => document.getElementById(id);
const viewBtn = $("viewBtn"); // 改清单名时会被输入框换下来，先留住
const S = Store;
let wb = null;
let todo = S.emptyTodo();

// 界面状态（不存文件）
const ui = {
  view: { type: "smart", id: "all" }, // smart: today / upcoming / all / done；list: 清单 id；tag: 标签
  sort: "manual",
  q: "",
  selected: null, // 选中的待办 id（已完成视图里是归档条目的 id）
  drawer: false,
  addingList: false,
  renaming: false,
  month: null, // 已完成视图看哪个月
  months: [],
  doneItems: [],
};

const SMART = [
  { id: "today", name: "今天" },
  { id: "upcoming", name: "即将到期" },
  { id: "all", name: "全部" },
  { id: "done", name: "已完成" },
];

// ---------- 小工具 ----------
/** 换掉一个节点的子节点：跳过 null / false（原生 replaceChildren 会把 null 当成文字「null」放进去）。 */
const fill = (node, ...kids) => node.replaceChildren(...kids.flat().filter((c) => c != null && c !== false));

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k in node && k !== "list") node[k] = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) node.append(c);
  return node;
}
// icon: true = 只有图标的按钮（qu-btn data-icon-only），title 当 aria-label
const btn = (text, onclick, { variant = "ghost", size = "sm", title, cls, icon: iconOnly } = {}) =>
  el("button", { class: `qu-btn${cls ? " " + cls : ""}`, type: "button", title, "aria-label": title, "data-icon-only": !!iconOnly, onclick, dataset: { variant, size } }, text);
/** qiao-ui 的复选框（qu-check）：勾上时里面放 check 图标。 */
const checkMark = () => el("i", { class: "qu-i", "data-icon": "check", "aria-hidden": "true" });
/** qiao-ui 的图标（__qiao/qiao-ui/icons.css）：颜色跟文字。 */
const icon = (name) => el("i", { class: "qu-i", "data-icon": name, "aria-hidden": "true" });

const listName = (id) => todo.lists.find((l) => l.id === id)?.name ?? "收件箱";
const PRIO_RANK = { 高: 0, 中: 1, 低: 2 };
const PRIO_TONE = { 高: "danger", 中: "warn", 低: "neutral" };
const WEEK = "日一二三四五六";

// 截止日显示成「今天」「明天」「周五」「12月20日」
function dueLabel(due) {
  const t = S.today();
  if (due === t) return "今天";
  if (due === S.addDays(t, 1)) return "明天";
  if (due === S.addDays(t, -1)) return "昨天";
  const d = S.parseDay(due);
  if (due > t && due <= S.addDays(t, 6)) return `周${WEEK[d.getDay()]}`;
  const sameYear = due.slice(0, 4) === t.slice(0, 4);
  return `${sameYear ? "" : d.getFullYear() + "年"}${d.getMonth() + 1}月${d.getDate()}日`;
}
const timeLabel = (at) => (at ? `${dueLabel(at.slice(0, 10))} ${at.slice(11, 16)}` : "");

// ---------- 写文件的队列 ----------
let chain = Promise.resolve();
let pending = 0;
let reloadAfter = false;

// task 返回 Store.change 的结果；队列空了就换成文件里最新的那份
function persist(task, { silent = false } = {}) {
  pending++;
  const run = chain.then(task);
  chain = run.then(
    (r) => { if (pending === 1 && r?.path === S.TODO) adopt(r.doc); },
    (error) => {
      reloadAfter = true;
      if (!silent) wb.toast(error.code === "BAD_JSON" ? "todo.json 格式不对，没存上" : `没存上：${error.message}`, { tone: "danger" });
    },
  ).finally(() => {
    pending--;
    if (pending === 0 && reloadAfter) { reloadAfter = false; void load(); }
  });
  return run;
}

// 改一处：内存先改、重画，再写文件。detail=false：正在详情里打字，不重画详情（免得光标跳）
function mutate(op, { detail = true } = {}) {
  const local = structuredClone(todo);
  let value;
  try { value = op(local); } catch (error) { wb.toast(error.message, { tone: "warning" }); return null; }
  if (value === false) return null;
  todo = local;
  render({ detail });
  void persist(() => S.change(S.TODO, op));
  return value;
}

function adopt(doc) {
  todo = doc;
  render({ detail: !detailFocused() });
}
const detailFocused = () => $("detail").contains(document.activeElement);

async function load() {
  if (pending) { reloadAfter = true; return; }
  try {
    todo = await S.read(S.TODO);
  } catch (error) {
    // Agent 正写到一半时 JSON 可能短暂不完整：留着现在的，等它写完 watch 会再来
    wb.toast(error.code === "BAD_JSON" ? "todo.json 格式不对，先显示上次的" : `读不了待办：${error.message}`, { tone: "warning" });
  }
  if (ui.view.type === "list" && !todo.lists.some((l) => l.id === ui.view.id)) ui.view = { type: "smart", id: "all" };
  if (ui.view.id === "done") await loadDone();
  if (ui.selected && !currentItem()) select(null, { quiet: true });
  render({ detail: !detailFocused() });
}

async function loadDone() {
  try {
    ui.months = await S.months();
    const thisMonth = S.today().slice(0, 7);
    if (!ui.months.includes(thisMonth)) ui.months.unshift(thisMonth);
    if (!ui.months.includes(ui.month)) ui.month = ui.months[0];
    const doc = await S.read(`${S.DONE_DIR}${ui.month}.json`);
    ui.doneItems = doc.items.slice().sort((a, b) => String(b.doneAt).localeCompare(String(a.doneAt)));
  } catch (error) {
    wb.toast(`读不了已完成：${error.message}`, { tone: "warning" });
    ui.doneItems = [];
  }
}

// ---------- 视图里有哪些条目 ----------
const open = () => todo.items.filter((x) => !x.done);
const inToday = (x) => S.isDay(x.due) && x.due <= S.today();
const inUpcoming = (x) => S.isDay(x.due) && x.due > S.today() && x.due <= S.addDays(S.today(), 7);

function matches(x) {
  const q = ui.q.trim().toLowerCase();
  if (!q) return true;
  const hay = [x.title, x.note, ...(x.tags ?? []), ...(x.subtasks ?? []).map((s) => s.title)].join(" ").toLowerCase();
  return q.split(/\s+/).every((w) => hay.includes(w.replace(/^#/, "")));
}

function visibleItems() {
  const v = ui.view;
  if (v.id === "done" && v.type === "smart") return ui.doneItems.filter(matches);
  let items = open();
  if (v.type === "list") items = items.filter((x) => x.list === v.id);
  else if (v.type === "tag") items = items.filter((x) => x.tags.includes(v.tag));
  else if (v.id === "today") items = items.filter(inToday);
  else if (v.id === "upcoming") items = items.filter(inUpcoming);
  items = items.filter(matches);
  const byDue = (a, b) => (a.due || "9999").localeCompare(b.due || "9999");
  const byPrio = (a, b) => (PRIO_RANK[a.priority] ?? 3) - (PRIO_RANK[b.priority] ?? 3);
  if (ui.sort === "due") items.sort((a, b) => byDue(a, b) || byPrio(a, b));
  if (ui.sort === "priority") items.sort((a, b) => byPrio(a, b) || byDue(a, b));
  return items;
}

const isDoneView = () => ui.view.type === "smart" && ui.view.id === "done";
const canDrag = () => ui.sort === "manual" && !ui.q.trim() && !isDoneView();
const currentItem = () => (isDoneView() ? ui.doneItems : todo.items).find((x) => x.id === ui.selected);

function viewTitle() {
  const v = ui.view;
  if (v.type === "smart") return SMART.find((s) => s.id === v.id).name;
  if (v.type === "list") return listName(v.id);
  return `#${v.tag}`;
}

// ---------- 画 ----------
function render({ detail = true } = {}) {
  renderSide();
  renderHead();
  renderList();
  if (detail) renderDetail();
}

function renderSide() {
  const items = open();
  const tags = new Map();
  for (const x of items) for (const t of x.tags) tags.set(t, (tags.get(t) ?? 0) + 1);
  const same = (v) => v.type === ui.view.type && v.id === ui.view.id && v.tag === ui.view.tag;
  // 一行 = qiao-ui 的列表行（qu-item）；当前视图 data-selected
  const row = (view, name, count, extra = {}) => el("button", {
    class: "qu-item nav", type: "button", "data-clickable": true, "data-selected": same(view), "aria-current": same(view) ? "page" : null,
    onclick: () => go(view),
  }, el("span", { class: "qu-item-text" }, el("span", { class: "qu-item-title", textContent: name })),
  count ? el("span", { class: `qu-item-meta nav-count${extra.over ? " over" : ""}`, textContent: String(count) }) : null);
  const head = (title, action) => el("div", { class: "qu-section-head group-head" }, el("h2", { class: "qu-section-title", textContent: title }), action ? el("div", { class: "qu-section-actions" }, action) : null);

  const counts = { today: items.filter(inToday).length, upcoming: items.filter(inUpcoming).length, all: items.length };
  const overdue = items.some((x) => S.isDay(x.due) && x.due < S.today());
  const lists = todo.lists.map((l) => row({ type: "list", id: l.id }, l.name, items.filter((x) => x.list === l.id).length));
  const addList = ui.addingList
    ? el("form", { class: "new-list qu-form", "data-size": "sm", onsubmit: (e) => { e.preventDefault(); createList(e.target.elements.name.value); } },
      el("input", { name: "name", placeholder: "清单名", "aria-label": "新清单名", onkeydown: (e) => { if (e.key === "Escape") { ui.addingList = false; renderSide(); } }, onblur: (e) => { if (!e.target.value.trim()) { ui.addingList = false; renderSide(); } } }))
    : null;
  fill($("side"), 
    el("nav", { class: "qu-list group" }, SMART.map((s) => row({ type: "smart", id: s.id }, s.name, counts[s.id], { over: s.id === "today" && overdue }))),
    head("清单", btn(icon("plus"), () => { ui.addingList = true; renderSide(); $("side").querySelector(".new-list input")?.focus(); }, { title: "新建清单", icon: true })),
    el("nav", { class: "qu-list group" }, lists, addList),
    tags.size ? head("标签") : null,
    tags.size ? el("nav", { class: "qu-list group tags" }, [...tags].sort((a, b) => b[1] - a[1]).map(([t, n]) => row({ type: "tag", tag: t }, `#${t}`, n))) : null,
  );
  $("app").classList.toggle("drawer-open", ui.drawer);
}

function renderHead() {
  const title = viewTitle();
  const head = viewBtn;
  if (ui.renaming) {
    if ($("renameInput")) return;
    let finished = false;
    const finish = (save) => {
      if (finished) return;
      finished = true;
      ui.renaming = false;
      const name = input.value.trim();
      if (save && name && name !== title) mutate(S.ops.renameList(ui.view.id, name), { detail: false });
      else render({ detail: false });
    };
    const input = el("input", { class: "rename qu-control", "data-size": "sm", value: title, "aria-label": "清单名",
      onkeydown: (e) => { if (e.isComposing) return; if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); },
      onblur: () => finish(true),
    });
    head.replaceWith(input);
    input.id = "renameInput";
    input.focus();
    input.select();
    return;
  }
  const renameInput = $("renameInput");
  if (renameInput) renameInput.replaceWith(head);
  const count = isDoneView() ? ui.doneItems.length : visibleItems().length;
  fill(head, el("span", { class: "burger" }, icon("menu")), el("span", { class: "view-title", textContent: title }), el("span", { class: "qu-page-head-desc view-count", textContent: count ? String(count) : "" }));
  const customList = ui.view.type === "list" && ui.view.id !== S.INBOX;
  $("menuBtn").parentElement.hidden = !customList;
  if (!customList) $("menu").hidden = true;
  $("add").hidden = isDoneView();
  $("sort").hidden = isDoneView();
  const month = $("month");
  month.hidden = !isDoneView();
  if (isDoneView()) fill(month, ...ui.months.map((m) => el("option", { value: m, textContent: `${Number(m.slice(0, 4))}年${Number(m.slice(5))}月`, selected: m === ui.month })));
}

function renderList() {
  const items = visibleItems();
  const done = isDoneView();
  const drag = canDrag();
  const list = $("list");
  if (!items.length) {
    const empty = ui.q.trim() ? "没有搜到" : done ? "这个月还没有完成的" : ui.view.id === "today" ? "今天没有要做的" : ui.view.id === "upcoming" ? "接下来 7 天没有到期的" : "没有待办";
    fill(list, el("div", { class: "qu-empty" },
      el("div", { class: "qu-empty-icon" }, icon(ui.q.trim() ? "search" : "list-checks")),
      el("div", { class: "qu-empty-title", textContent: empty })));
    return;
  }
  fill(list, ...items.map((x) => (done ? doneRow(x) : openRow(x, drag))));
}

function metaOf(x, { showList }) {
  const parts = [];
  // 过期的日期用危险色字，今天的用正文色；优先级是 qu-tag（高 danger / 中 warn / 低 neutral），其余是淡色文字
  if (x.due) parts.push(el("span", { class: "chip due", "data-when": x.due < S.today() ? "over" : x.due === S.today() ? "today" : null, textContent: dueLabel(x.due) }));
  if (x.priority) parts.push(el("span", { class: "qu-tag", "data-size": "sm", "data-tone": PRIO_TONE[x.priority], textContent: x.priority }));
  if (x.repeat) parts.push(el("span", { class: "chip", title: "重复" }, icon("refresh"), x.repeat));
  if (x.subtasks?.length) parts.push(el("span", { class: "chip", title: "子任务" }, icon("list-checks"), `${x.subtasks.filter((s) => s.done).length}/${x.subtasks.length}`));
  if (showList && x.list !== S.INBOX) parts.push(el("span", { class: "chip", textContent: listName(x.list) }));
  for (const t of x.tags ?? []) parts.push(el("span", { class: "chip tag", textContent: `#${t}` }));
  if (x.note) parts.push(el("span", { class: "chip note", textContent: x.note.split("\n")[0] }));
  return parts.length ? el("div", { class: "qu-item-desc meta" }, parts) : null;
}

function openRow(x, drag) {
  const title = el("div", { class: "qu-item-title title", textContent: x.title, title: "双击改标题", ondblclick: (e) => { e.stopPropagation(); editTitle(title, x); } });
  // 一条 = qu-item（data-wrap：标题换行）；选中 data-selected；勾选框是 qu-check
  const row = el("div", { class: "qu-item row", "data-clickable": true, "data-wrap": true, "data-selected": x.id === ui.selected, role: "listitem", dataset: { id: x.id }, onclick: (e) => { if (!e.target.closest("button, input")) select(x.id); } },
    drag ? el("span", { class: "grip", "aria-hidden": "true", onpointerdown: (e) => startDrag(e, row) }, icon("grip")) : null,
    el("button", { class: "qu-check check", type: "button", role: "checkbox", "aria-checked": "false", "aria-label": `完成「${x.title}」`, onclick: (e) => { e.currentTarget.setAttribute("aria-checked", "true"); e.currentTarget.append(checkMark()); row.classList.add("leaving"); setTimeout(() => complete(x.id), 260); } }),
    el("div", { class: "qu-item-text body" }, title, metaOf(x, { showList: ui.view.type !== "list" })),
  );
  return row;
}

function doneRow(x) {
  return el("div", { class: "qu-item row done", "data-clickable": true, "data-wrap": true, "data-selected": x.id === ui.selected, role: "listitem", dataset: { id: x.id }, onclick: (e) => { if (!e.target.closest("button")) select(x.id); } },
    el("button", { class: "qu-check check", type: "button", role: "checkbox", "aria-checked": "true", "aria-label": `恢复「${x.title}」`, onclick: () => restore(x) }, checkMark()),
    el("div", { class: "qu-item-text body" }, el("div", { class: "qu-item-title title", textContent: x.title }),
      el("div", { class: "qu-item-desc meta" }, el("span", { class: "chip", textContent: `${timeLabel(x.doneAt)} 完成` }), el("span", { class: "chip", textContent: listName(x.list) }))),
    el("div", { class: "qu-item-actions" }, btn("删除", () => void removeDone(x), { cls: "row-del" })),
  );
}

// 双击标题：原地改
function editTitle(node, x) {
  const input = el("input", { class: "title-edit qu-control", "data-size": "sm", value: x.title, "aria-label": "标题" });
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (save && v && v !== x.title) mutate(S.ops.patch(x.id, { title: v }));
    else renderList();
  };
  input.onkeydown = (e) => { if (e.isComposing) return; if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); };
  input.onblur = () => finish(true);
  node.replaceWith(input);
  input.focus();
  input.select();
}

// ---------- 详情 ----------
let typing = null; // 打字时停 0.5 秒再写文件
function typed(op) {
  clearTimeout(typing?.timer);
  const flush = () => { clearTimeout(typing?.timer); typing = null; mutate(op, { detail: false }); };
  typing = { flush, timer: setTimeout(flush, 500) };
}
const flushTyping = () => typing?.flush();

function renderDetail() {
  const box = $("detail");
  const x = isDoneView() ? null : currentItem();
  box.hidden = !x;
  $("app").classList.toggle("has-detail", !!x);
  if (!x) { fill(box, ); return; }
  // 详情是一张 qu-form：原生控件自动是 Qiao 的样式，字段名用 <label> 包住
  const field = (label, control) => el("label", { class: "field" }, el("span", { class: "field-label", textContent: label }), control);
  const group = (label, ...kids) => el("div", { class: "field" }, el("span", { class: "field-label", textContent: label }), ...kids);
  const seg = el("div", { class: "qu-seg", "data-size": "sm", role: "radiogroup", "aria-label": "优先级" },
    ["", "低", "中", "高"].map((p) => el("button", { class: "qu-seg-item", type: "button", role: "radio", "aria-checked": String((x.priority ?? "") === p), textContent: p || "无", onclick: () => mutate(S.ops.patch(x.id, { priority: p || null })) })));

  const subs = el("div", { class: "subs" }, x.subtasks.map((s) => el("div", { class: `sub${s.done ? " done" : ""}` },
    el("button", { class: "qu-check", type: "button", role: "checkbox", "aria-checked": String(!!s.done), "aria-label": "完成子任务", onclick: () => mutate(S.ops.patchSub(x.id, s.id, { done: !s.done })) }, s.done ? checkMark() : null),
    el("input", { class: "sub-title", value: s.title, "aria-label": "子任务", oninput: (e) => { const v = e.target.value.trim(); if (v) typed(S.ops.patchSub(x.id, s.id, { title: v })); } }),
    btn(icon("close"), () => mutate(S.ops.removeSub(x.id, s.id)), { title: "删除子任务", icon: true, cls: "sub-del" }),
  )));
  const addSub = el("input", { placeholder: "添加子任务", "aria-label": "添加子任务", onkeydown: (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    const v = addSub.value.trim();
    if (!v) return;
    mutate(S.ops.addSub(x.id, v, S.newId("s")));
    $("detail").querySelector(".add-sub")?.focus();
  }, class: "add-sub" });

  const tagInput = el("input", { placeholder: "加标签", "aria-label": "加标签", class: "tag-input", onkeydown: (e) => {
    if ((e.key !== "Enter" && e.key !== ",") || e.isComposing) return;
    e.preventDefault();
    const t = tagInput.value.replace(/^#/, "").trim();
    if (t && !x.tags.includes(t)) mutate(S.ops.patch(x.id, { tags: [...x.tags, t] }));
    $("detail").querySelector(".tag-input")?.focus();
  } });

  fill(box, 
    el("div", { class: "detail-head" },
      btn(icon("close"), () => select(null), { title: "关闭", icon: true }),
      el("span", { class: "spacer" }),
      btn("引用", () => wb.point({ file: S.TODO, at: `#${x.id}`, label: `「${x.title}」` }), { title: "在聊天里引用这条" }),
      btn("拆成小步", () => void ask("breakdown", { id: x.id }), { title: "让 AI 把它拆成子任务" }),
    ),
    el("div", { class: "detail-body qu-form", "data-size": "sm" },
      el("textarea", { class: "detail-title", value: x.title, rows: 1, "aria-label": "标题", oninput: (e) => { const v = e.target.value.replace(/\n/g, " ").trim(); if (v) typed(S.ops.patch(x.id, { title: v })); }, onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } } }),
      el("div", { class: "grid" },
        field("清单", el("select", { onchange: (e) => mutate(S.ops.patch(x.id, { list: e.target.value })) }, todo.lists.map((l) => el("option", { value: l.id, textContent: l.name, selected: l.id === x.list })))),
        field("截止日", el("input", { type: "date", value: x.due ?? "", onchange: (e) => mutate(S.ops.patch(x.id, { due: e.target.value || null })) })),
        field("重复", el("select", { onchange: (e) => mutate(S.ops.patch(x.id, { repeat: e.target.value || null })) }, ["", ...S.REPEATS].map((r) => el("option", { value: r, textContent: r || "不重复", selected: (x.repeat ?? "") === r })))),
        group("优先级", seg),
      ),
      group("标签",
        el("div", { class: "tags-edit" }, x.tags.map((t) => el("span", { class: "qu-tag" }, `#${t}`, el("button", { type: "button", class: "qu-tag-close", "aria-label": `去掉标签 ${t}`, onclick: () => mutate(S.ops.patch(x.id, { tags: x.tags.filter((y) => y !== t) })) }, icon("close")))), tagInput)),
      group(`子任务${x.subtasks.length ? ` ${x.subtasks.filter((s) => s.done).length}/${x.subtasks.length}` : ""}`, subs, addSub),
      field("备注", el("textarea", { value: x.note ?? "", rows: 4, oninput: (e) => typed(S.ops.patch(x.id, { note: e.target.value })) })),
    ),
    el("div", { class: "detail-foot" },
      el("span", { class: "field-label", textContent: `创建于 ${timeLabel(x.createdAt)}` }),
      btn("删除", () => void removeItem(x), { variant: "danger-soft" }),
    ),
  );
  const t = box.querySelector(".detail-title");
  requestAnimationFrame(() => { t.style.height = "auto"; t.style.height = `${t.scrollHeight}px`; });
}

// ---------- 动作 ----------
function go(view) {
  flushTyping();
  ui.view = view;
  ui.drawer = false;
  ui.renaming = false;
  select(null, { quiet: true });
  if (isDoneView()) void loadDone().then(() => render());
  render();
}

// 点一条：选中（Agent 下一轮就知道用户说的「这个」是哪条），宽屏旁边打开详情
function select(id, { quiet = false } = {}) {
  flushTyping();
  ui.selected = ui.selected === id ? null : id;
  const x = currentItem();
  if (!x) ui.selected = null;
  const file = isDoneView() ? `${S.DONE_DIR}${ui.month}.json` : S.TODO;
  const text = x ? [x.due && `截止 ${x.due}`, x.priority && `优先级${x.priority}`, x.note].filter(Boolean).join("；") : "";
  wb.select(x ? { label: `「${x.title}」这条待办`, file, at: `#${x.id}`, ...(text ? { text: text.slice(0, 1000) } : {}) } : null);
  if (!quiet) render();
}

function add(title) {
  const v = ui.view;
  const fields = { id: S.newId("t"), title };
  if (v.type === "list") fields.list = v.id;
  if (v.type === "tag") fields.tags = [v.tag];
  if (v.id === "today") fields.due = S.today();
  if (v.id === "upcoming") fields.due = S.addDays(S.today(), 1);
  mutate(S.ops.add(fields));
}

function complete(id) {
  if (ui.selected === id) select(null, { quiet: true });
  const local = structuredClone(todo);
  const r = S.ops.complete(id)(local);
  if (!r) return;
  todo = local;
  render();
  void persist(() => S.complete(id)).then((res) => {
    if (res.value.next) wb.toast(`下一次：${dueLabel(res.value.next.due)}`);
  }, () => {});
}

async function restore(x) {
  const file = `${S.DONE_DIR}${ui.month}.json`;
  ui.doneItems = ui.doneItems.filter((y) => y.id !== x.id);
  if (ui.selected === x.id) select(null, { quiet: true });
  render();
  await persist(() => S.restore(x, file)).catch(() => {});
}

async function removeDone(x) {
  if (!(await wb.confirm({ title: "删除这条记录？", text: `「${x.title}」`, ok: "删除", danger: true }))) return;
  const file = `${S.DONE_DIR}${ui.month}.json`;
  ui.doneItems = ui.doneItems.filter((y) => y.id !== x.id);
  if (ui.selected === x.id) select(null, { quiet: true });
  render();
  await persist(() => S.change(file, S.ops.unarchive(x.id))).catch(() => {});
}

async function removeItem(x) {
  if (!(await wb.confirm({ title: "删除这条待办？", text: `「${x.title}」`, ok: "删除", danger: true }))) return;
  select(null, { quiet: true });
  mutate(S.ops.remove(x.id));
}

function createList(name) {
  name = name.trim();
  ui.addingList = false;
  if (!name) return renderSide();
  const id = S.newId("l");
  mutate(S.ops.addList(id, name));
  go({ type: "list", id });
}

async function deleteList() {
  const id = ui.view.id;
  const n = open().filter((x) => x.list === id).length;
  const ok = await wb.confirm({ title: `删除清单「${listName(id)}」？`, text: n ? `里面的 ${n} 条待办会移到收件箱` : "", ok: "删除", danger: true });
  if (!ok) return;
  mutate(S.ops.removeList(id));
  go({ type: "smart", id: "all" });
}

// 请 AI 帮忙（清单 actions）：confirm none 的动作只放进输入框，用户按发送才发
async function ask(action, args) {
  try {
    const r = await wb.request(action, args);
    if (r.cancelled) return false;
    if (r.draft) wb.toast("已放进输入框，发送后 AI 开始");
    return true;
  } catch (error) {
    wb.toast(error.message, { tone: "danger" });
    return false;
  }
}

// ---------- 拖动排序（按住左边的 ⋮⋮） ----------
function startDrag(e, row) {
  if (e.button !== 0) return;
  e.preventDefault();
  flushTyping();
  const rows = [...$("list").querySelectorAll(".row")];
  const from = rows.indexOf(row);
  const rects = rows.map((r) => r.getBoundingClientRect());
  const h = rects[from].height;
  let to = from;
  row.classList.add("dragging");
  row.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const dy = ev.clientY - e.clientY;
    row.style.transform = `translateY(${dy}px)`;
    const mid = rects[from].top + h / 2 + dy;
    to = rects.filter((r, i) => i !== from && r.top + r.height / 2 < mid).length;
    rows.forEach((r, i) => {
      if (i === from) return;
      const shift = from < i && i <= to ? -h : to <= i && i < from ? h : 0;
      r.style.transform = shift ? `translateY(${shift}px)` : "";
    });
  };
  const up = () => {
    row.removeEventListener("pointermove", move);
    row.removeEventListener("pointerup", up);
    row.removeEventListener("pointercancel", up);
    for (const r of rows) r.style.transform = "";
    row.classList.remove("dragging");
    if (to === from) return;
    const ids = rows.map((r) => r.dataset.id);
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    mutate(S.ops.reorder(ids));
  };
  row.addEventListener("pointermove", move);
  row.addEventListener("pointerup", up);
  row.addEventListener("pointercancel", up);
}

// ---------- 页面工具（workbench.json 的 tools）：Agent 调，直接写文件，回结果 ----------
async function toolAdd({ title, list, due, priority, tags, note, repeat }) {
  const r = await persist(() => S.change(S.TODO, S.ops.add({ title, list, due, priority, tags, note, repeat })), { silent: true });
  if (!r.value) throw new Error("没加上");
  return { id: r.value.id, list: listName(r.value.list) || r.value.list, due: r.value.due };
}
async function toolComplete({ id }) {
  const r = await persist(() => S.complete(String(id)), { silent: true });
  if (isDoneView()) void loadDone().then(() => render());
  return { archivedTo: r.value.file, ...(r.value.next ? { nextId: r.value.next.id, nextDue: r.value.next.due } : {}) };
}

// ---------- 启动 ----------
function wire() {
  $("add").onsubmit = (e) => {
    e.preventDefault();
    const v = $("addInput").value.trim();
    if (!v) return;
    $("addInput").value = "";
    add(v);
  };
  $("search").oninput = (e) => { ui.q = e.target.value; renderList(); renderHead(); };
  $("sort").onchange = (e) => { ui.sort = e.target.value; renderList(); };
  $("month").onchange = async (e) => { ui.month = e.target.value; select(null, { quiet: true }); await loadDone(); render(); };
  viewBtn.onclick = () => { ui.drawer = !ui.drawer; renderSide(); };
  $("scrim").onclick = () => { ui.drawer = false; renderSide(); };
  $("menuBtn").onclick = (e) => { e.stopPropagation(); const m = $("menu"); m.hidden = !m.hidden; $("menuBtn").setAttribute("aria-expanded", String(!m.hidden)); };
  document.addEventListener("click", (e) => { if (!e.target.closest(".menu-wrap")) $("menu").hidden = true; });
  $("menu").onclick = (e) => {
    const cmd = e.target.closest("button")?.dataset.cmd;
    $("menu").hidden = true;
    if (cmd === "rename") { ui.renaming = true; renderHead(); }
    if (cmd === "delete") void deleteList();
  };
  $("planBtn").onclick = () => { const box = $("planBox"); box.hidden = !box.hidden; if (!box.hidden) $("planNote").focus(); };
  $("planCancel").onclick = () => { $("planBox").hidden = true; };
  $("planBox").onsubmit = async (e) => {
    e.preventDefault();
    if (await ask("plan", { day: S.today(), note: $("planNote").value })) { $("planNote").value = ""; $("planBox").hidden = true; }
  };
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && ui.selected && !e.target.closest("input, textarea, select")) select(null); });
}

(async () => {
  wb = await Workbench.connect();
  S.use(wb);
  wire();
  wb.onTool("add_item", toolAdd);
  wb.onTool("complete_item", toolComplete);
  await load();
  wb.files.watch([S.TODO, S.DONE_DIR], (changed) => {
    if (changed.includes(S.TODO)) void load();
    else if (isDoneView()) void loadDone().then(() => render({ detail: false }));
  });
})();
