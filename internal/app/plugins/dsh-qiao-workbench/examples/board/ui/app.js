// 看板：数据都在项目文件夹里，界面读它、画出来；用户改了写回去；别人（Agent）改了（watch）就重读。
//   board.json          列、卡片顺序、每张卡片的摘要（画看板只读它）
//   cards/<id>.json     一张卡片的全部内容（打开详情时读）
//   archive/<yyyy-mm>.json  归档的卡片，按归档的月份分文件
// 卡片的内容以 cards/<id>.json 为准，board.json 里的摘要跟着它；Agent 只改了卡片文件时，页面会把摘要补齐。

const BOARD = "board.json";
const COLORS = ["violet", "indigo", "blue", "teal", "green", "amber", "orange", "pink", "magenta"]; // 对应 --qu-accent-*
const PRIORITY = { high: "高", mid: "中", low: "低" };
const DEFAULT_BOARD = {
  labels: [{ name: "紧急", color: "pink" }, { name: "设计", color: "violet" }, { name: "开发", color: "blue" }, { name: "文档", color: "teal" }],
  columns: [{ id: "todo", title: "要做", cards: [] }, { id: "doing", title: "在做", limit: 3, cards: [] }, { id: "done", title: "做完", done: true, cards: [] }],
};

let wb = null;
let board = structuredClone(DEFAULT_BOARD);
let selected = null; // 选中的卡片 id
let detail = null; // 打开着的卡片详情：{ id, card, root }
let drag = null;
let renderLater = false; // 拖着的时候别重画，松手再画
const filter = { text: "", label: "", person: "", due: "" }; // due："overdue" | "soon" | ""
const cardMtimes = new Map(); // cards/ 下每个文件上次见到的 mtime：看哪些被别人改了
const $ = (id) => document.getElementById(id);

//#region 小工具

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === "dataset") { for (const [k, v] of Object.entries(value)) if (v != null) node.dataset[k] = v; }
    else if (key in node && key !== "list" && !key.startsWith("aria")) node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) if (child != null && child !== false) node.append(child);
  return node;
}
// qiao-ui 的按钮：variant = ghost（默认，行内、次要）| secondary | primary（一屏最多一个）；只有图标时给 title（也当 aria-label）
const btn = (text, onclick, { variant = "ghost", title, danger, iconOnly } = {}) =>
  el("button", { className: "qu-btn", type: "button", title, "aria-label": title, onclick, dataset: { variant: danger ? "danger-soft" : variant, size: "sm", iconOnly: iconOnly ? "" : null } }, text);
/** qiao-ui 的小标签：tone = neutral（默认）| primary | ok | warn | danger | info。 */
const tag = (text, { tone, title } = {}) => el("span", { className: "qu-tag", title, dataset: { size: "sm", tone } }, text);
const json = (value) => JSON.stringify(value, null, 2) + "\n";
/** qiao-ui 的图标（__qiao/qiao-ui/icons.css）：颜色跟文字。 */
const icon = (name) => el("i", { className: "qu-i", "data-icon": name, "aria-hidden": "true" });
const newId = (prefix) => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const cardPath = (id) => `cards/${id}.json`;
const pad = (n) => String(n).padStart(2, "0");
const dayString = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => dayString(new Date());
const isDay = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const daysFromToday = (day) => Math.round((Date.parse(day) - Date.parse(today())) / 86400000);
const labelColor = (name) => board.labels.find((l) => l.name === name)?.color;

// 截止日的状态：过期 / 3 天内到期（算作完成的列里不提醒）
function dueState(summary, col) {
  if (!summary.due || col?.done) return "";
  const n = daysFromToday(summary.due);
  return n < 0 ? "overdue" : n <= 2 ? "soon" : "";
}
function dueText(day) {
  const n = daysFromToday(day);
  if (n === 0) return "今天";
  if (n === 1) return "明天";
  if (n === -1) return "昨天";
  const [y, m, d] = day.split("-").map(Number);
  return y === new Date().getFullYear() ? `${m}月${d}日` : `${y}年${m}月${d}日`;
}

function findCard(id, data = board) {
  for (const col of data.columns) {
    const index = col.cards.findIndex((c) => c.id === id);
    if (index >= 0) return { col, index, summary: col.cards[index] };
  }
  return null;
}
function findColumn(ref, data = board) {
  const key = String(ref ?? "").trim();
  return data.columns.find((c) => c.id === key) ?? data.columns.find((c) => c.title === key) ?? null;
}

//#endregion
//#region 数据：读、写、合并

// 读来的 board.json 补齐字段（Agent 手改时可能少写），保证后面的代码不用到处判断
function normalizeBoard(raw) {
  const data = raw && Array.isArray(raw.columns) ? raw : structuredClone(DEFAULT_BOARD);
  data.labels = Array.isArray(data.labels) ? data.labels.filter((l) => l && l.name) : [];
  for (const col of data.columns) {
    col.id = String(col.id || newId("col"));
    col.title = String(col.title || "未命名");
    col.cards = Array.isArray(col.cards) ? col.cards.filter((c) => c && c.id) : [];
  }
  return data;
}

// 一张卡片的摘要（写进 board.json 的那份）：只留画卡片要用的，空的不写
function summaryOf(card) {
  const s = { id: card.id, title: card.title };
  if (card.labels?.length) s.labels = card.labels;
  if (card.assignee) s.assignee = card.assignee;
  if (card.due) s.due = card.due;
  if (card.priority) s.priority = card.priority;
  if (card.checklist?.length) s.checklist = [card.checklist.filter((i) => i.done).length, card.checklist.length];
  if (card.description) s.hasNote = true;
  return s;
}

function normalizeCard(raw, id) {
  const c = raw && typeof raw === "object" ? raw : {};
  return {
    id,
    title: String(c.title ?? "").trim() || "未命名",
    description: String(c.description ?? ""),
    assignee: String(c.assignee ?? "").trim(),
    due: isDay(c.due) ? c.due : "",
    priority: PRIORITY[c.priority] ? c.priority : "",
    labels: Array.isArray(c.labels) ? c.labels.map(String) : [],
    checklist: Array.isArray(c.checklist) ? c.checklist.filter((i) => i && i.text).map((i) => ({ text: String(i.text), done: Boolean(i.done) })) : [],
    created: c.created ?? "",
    updated: c.updated ?? "",
  };
}

async function loadBoard() {
  try {
    board = normalizeBoard(JSON.parse(await wb.files.read(BOARD)));
  } catch (error) {
    // 新项目还没有 board.json：用默认的三列。JSON 坏了（Agent 正在改时可能短暂出现）：提示一下，等它改完会再读。
    if (error.code === "NOT_FOUND") board = structuredClone(DEFAULT_BOARD);
    else if (error instanceof SyntaxError) wb.toast("board.json 格式不对，等改好了会自动重读", { tone: "warning" });
    else wb.toast(`读不了看板：${error.message}`, { tone: "danger" });
  }
}

// 写文件排队：一个接一个写，后一次读到的是前一次写完的（不然连着改两下，后一次会盖掉前一次）
function queue() {
  let tail = Promise.resolve();
  return (fn) => {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}
const boardQueue = queue();
const cardQueue = queue();

// 改 board.json：fn 在数据上原地改（只按 id 找东西，重来时还能再用一次）。
// 先画出来再写；写的时候别人改过（CONFLICT）就读最新的、再改一次。
async function updateBoard(fn) {
  fn(board);
  render();
  return boardQueue(() => writeBoard(fn));
}
async function writeBoard(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      await wb.files.write(BOARD, json(board));
      return;
    } catch (error) {
      if (error.code !== "CONFLICT" || attempt >= 3) throw error;
      await loadBoard();
      fn(board);
      render();
    }
  }
}

// 用户在界面里做的改动：失败了提示，不往外抛
async function commit(fn) {
  try {
    await updateBoard(fn);
  } catch (error) {
    wb.toast(`没存上：${error.message}`, { tone: "danger" });
    await loadBoard();
    render();
  }
}

async function readCard(id) {
  try {
    return normalizeCard(JSON.parse(await wb.files.read(cardPath(id))), id);
  } catch (error) {
    // 还没有卡片文件（只在 board.json 里写了摘要）：从摘要补一份
    if (error.code === "NOT_FOUND") return normalizeCard(findCard(id)?.summary, id);
    throw error;
  }
}

async function writeCard(card) {
  const { mtime } = await wb.files.write(cardPath(card.id), json(card));
  cardMtimes.set(`${card.id}.json`, mtime);
}

// 改一张卡片：读最新的 → fn 改 → 写回（CONFLICT 重来）→ 同步 board.json 里的摘要
function updateCard(id, fn) {
  return cardQueue(() => writeCardWith(id, fn));
}
async function writeCardWith(id, fn) {
  let card;
  for (let attempt = 0; ; attempt++) {
    card = await readCard(id);
    fn(card);
    card.updated = new Date().toISOString();
    try {
      await writeCard(card);
      break;
    } catch (error) {
      if (error.code !== "CONFLICT" || attempt >= 3) throw error;
    }
  }
  const summary = summaryOf(card);
  await updateBoard((b) => {
    const at = findCard(id, b);
    if (at) at.col.cards[at.index] = summary;
  });
  return card;
}

// 新卡片：先把摘要放进 board.json，再写卡片文件（反过来的话，中间那一下卡片文件会被当成「没登记的」）
async function createCard({ title, column, description = "", due = "", labels = [] }) {
  const id = newId("c");
  const now = new Date().toISOString();
  const card = normalizeCard({ title, description, due, labels, created: now, updated: now }, id);
  const summary = summaryOf(card);
  await updateBoard((b) => {
    const col = findColumn(column, b) ?? b.columns[0];
    if (!findCard(id, b)) col.cards.push(summary);
  });
  await writeCard(card);
  return { card, column: findCard(id)?.col };
}

// 把卡片挪到某一列：beforeId 是放在哪张前面，null 放最后
function moveInBoard(b, id, colId, beforeId) {
  const from = findCard(id, b);
  const to = b.columns.find((c) => c.id === colId);
  if (!from || !to) return;
  from.col.cards.splice(from.index, 1);
  const at = beforeId ? to.cards.findIndex((c) => c.id === beforeId) : -1;
  to.cards.splice(at >= 0 ? at : to.cards.length, 0, from.summary);
}

// 归档：卡片全文追加进 archive/<本月>.json，删卡片文件，最后从 board.json 拿掉
async function archiveCard(id) {
  const at = findCard(id);
  if (!at) return;
  const card = await readCard(id);
  const month = today().slice(0, 7);
  const path = `archive/${month}.json`;
  for (let attempt = 0; ; attempt++) {
    let file = { cards: [] };
    try {
      file = JSON.parse(await wb.files.read(path));
      if (!Array.isArray(file.cards)) file.cards = [];
    } catch (error) {
      if (error.code !== "NOT_FOUND") throw error;
    }
    file.cards = file.cards.filter((c) => c.id !== id);
    file.cards.push({ ...card, column: at.col.title, archived: today() });
    try {
      await wb.files.write(path, json(file));
      break;
    } catch (error) {
      if (error.code !== "CONFLICT" || attempt >= 3) throw error;
    }
  }
  await wb.files.remove(cardPath(id));
  cardMtimes.delete(`${id}.json`);
  await updateBoard((b) => {
    const found = findCard(id, b);
    if (found) found.col.cards.splice(found.index, 1);
  });
}

async function deleteCard(id) {
  await wb.files.remove(cardPath(id));
  cardMtimes.delete(`${id}.json`);
  await updateBoard((b) => {
    const found = findCard(id, b);
    if (found) found.col.cards.splice(found.index, 1);
  });
}

// cards/ 里有文件变了（Agent 直接改了卡片）：读变了的那几张，把 board.json 里的摘要补成一致；
// 有卡片文件、board.json 里却没有的，放进第一列。first：刚打开时只登记 mtime，不逐个读（摘要先信 board.json）。
async function syncCards(first = false) {
  let entries = [];
  try {
    entries = (await wb.files.list("cards/")).filter((e) => !e.dir && e.name.endsWith(".json") && !e.name.startsWith("."));
  } catch (error) {
    if (error.code !== "NOT_FOUND") console.warn("列不出 cards/", error);
    return;
  }
  const changed = [];
  for (const entry of entries) {
    const id = entry.name.slice(0, -5);
    const known = cardMtimes.get(entry.name);
    cardMtimes.set(entry.name, entry.mtime);
    if (!findCard(id)) changed.push(id);
    else if (!first && known !== entry.mtime) changed.push(id);
  }
  if (!changed.length) return;
  const cards = [];
  for (const id of changed) {
    try {
      cards.push(normalizeCard(JSON.parse(await wb.files.read(cardPath(id))), id));
    } catch {} // 正在写一半、刚被删：下次再说
  }
  const summaries = cards.map(summaryOf);
  const same = summaries.every((s) => JSON.stringify(findCard(s.id)?.summary) === JSON.stringify(s));
  if (same) return;
  await commit((b) => {
    for (const s of summaries) {
      const at = findCard(s.id, b);
      if (at) at.col.cards[at.index] = s;
      else b.columns[0]?.cards.push(s);
    }
  });
  if (detail && changed.includes(detail.id)) void openDetail(detail.id);
}

//#endregion
//#region 画看板

function matches(summary, col) {
  if (filter.label && !summary.labels?.includes(filter.label)) return false;
  if (filter.person && (summary.assignee || "") !== filter.person) return false;
  if (filter.due && dueState(summary, col) !== filter.due) return false;
  if (filter.text) {
    const hay = [summary.title, summary.assignee, ...(summary.labels ?? [])].join(" ").toLowerCase();
    if (!hay.includes(filter.text.toLowerCase())) return false;
  }
  return true;
}
const filtering = () => Boolean(filter.text || filter.label || filter.person || filter.due);

function render() {
  if (drag?.dragging) {
    renderLater = true;
    return;
  }
  renderToolbar();
  const root = $("board");
  const scroll = root.scrollLeft;
  root.replaceChildren(...board.columns.map(renderColumn), el("div", { className: "add-col" }, btn([icon("plus"), "加一列"], () => void addColumn())));
  root.scrollLeft = scroll;
  // 加卡片的输入框开着：重画后接着能打字（详情、对话框开着时不抢焦点）
  if (adding && document.activeElement === document.body && !document.querySelector(".qu-scrim")) root.querySelector(".add-card textarea")?.focus();
  if (detail) renderDetailColumnSelect();
}

function renderColumn(col, index) {
  const visible = col.cards.filter((c) => matches(c, col));
  const over = col.limit > 0 && col.cards.length > col.limit;
  const count = col.limit > 0 ? `${col.cards.length}/${col.limit}` : String(col.cards.length);
  // 列头：列名 + 张数（超了上限是黄色标签）；右边「完成」标签和 ⋯ 菜单
  const head = el("div", { className: "qu-section-head col-head" },
    el("h2", { className: "qu-section-title", title: "双击改名", ondblclick: () => void renameColumn(col.id) },
      el("span", { className: "col-name", textContent: col.title }),
      tag(count, { tone: over ? "warn" : null, title: over ? "超过了这一列的上限" : null })),
    el("div", { className: "qu-section-actions" },
      col.done ? tag("完成", { tone: "ok" }) : null,
      btn(icon("more"), (event) => openColumnMenu(event.currentTarget, col.id, index), { title: "这一列的操作", iconOnly: true })),
  );
  const list = el("div", { className: "cards" }, visible.map((s) => renderCard(s, col)));
  if (!visible.length) list.append(el("div", { className: "qu-empty col-empty", dataset: { bordered: "dashed" } }, el("div", { className: "qu-empty-text", textContent: filtering() && col.cards.length ? "没有符合筛选的卡片" : "还没有卡片" })));
  return el("section", { className: "col", dataset: { id: col.id } }, head, list, renderAddCard(col));
}

const PRIORITY_TONE = { high: "danger", mid: "warn", low: null };

// 一张卡片：qu-card（可点、选中用 data-selected）。标题 + 右上角优先级标签；下面标签、截止日、清单、负责人。
// 过期 / 快到期只把截止日那几个字染成红 / 黄（data-due），不给卡片加色条。
function renderCard(s, col) {
  const due = dueState(s, col);
  const meta = [];
  if (s.due) meta.push(el("span", { className: "due", dataset: { due: due || null }, textContent: (due === "overdue" ? "过期 · " : "") + dueText(s.due), title: `截止 ${s.due}` }));
  if (s.checklist) {
    const [done, total] = s.checklist;
    meta.push(el("span", { className: "check", dataset: { all: done === total ? "" : null }, title: "清单" }, icon("list-checks"), `${done}/${total}`));
  }
  if (s.hasNote) meta.push(el("span", { title: "有描述" }, icon("text")));
  if (s.assignee) meta.push(el("span", { className: "who", title: `负责人：${s.assignee}` }, icon("user"), el("span", { textContent: s.assignee })));
  return el("article", {
    className: "qu-card qu-focus card",
    tabIndex: 0,
    dataset: { id: s.id, interactive: "", selected: s.id === selected ? "" : null },
    onclick: () => void clickCard(s.id),
    onkeydown: (event) => { if (event.key === "Enter") void clickCard(s.id); },
  },
  el("div", { className: "qu-card-head" },
    el("div", { className: "qu-card-titles" }, el("h3", { className: "qu-card-title", textContent: s.title })),
    s.priority ? el("div", { className: "qu-card-extra" }, tag(PRIORITY[s.priority], { tone: PRIORITY_TONE[s.priority], title: `优先级：${PRIORITY[s.priority]}` })) : null),
  s.labels?.length || meta.length ? el("div", { className: "qu-card-body" },
    s.labels?.length ? el("div", { className: "labels" }, s.labels.map(labelTag)) : null,
    meta.length ? el("div", { className: "meta" }, meta) : null) : null);
}

// 标签：灰底小标签 + 一个小圆点，圆点用标签自己的颜色（--qu-accent-*）
const labelDot = (color) => el("span", { className: "qu-tag-dot", style: color ? `color: var(--qu-accent-${color})` : null });
function labelTag(name) {
  return tag([labelDot(labelColor(name)), name]);
}

// 列底下的「加卡片」：点了变成输入框，回车加一张、接着输下一张，Esc 收起。
// 开着的是哪一列、输了一半的字记在外面：重画（Agent 改了文件）时不丢。
let adding = null; // { col, text }
function renderAddCard(col) {
  if (adding?.col !== col.id) {
    return el("div", { className: "add-card" }, el("button", { className: "qu-btn add-card-btn", type: "button", dataset: { variant: "ghost", size: "sm", block: "" }, onclick: () => { adding = { col: col.id, text: "" }; render(); } }, icon("plus"), "加卡片"));
  }
  const input = el("textarea", { rows: 2, value: adding.text, placeholder: "卡片标题", "aria-label": `在「${col.title}」里加卡片` });
  const close = () => { adding = null; render(); };
  const add = async () => {
    const title = input.value.trim();
    if (!title) return;
    adding.text = "";
    try {
      await createCard({ title, column: col.id });
    } catch (error) {
      wb.toast(`没加上：${error.message}`, { tone: "danger" });
    }
  };
  input.oninput = () => { if (adding) adding.text = input.value; };
  input.onkeydown = (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); void add(); }
    if (event.key === "Escape") close();
  };
  return el("div", { className: "add-card qu-form" }, input,
    el("div", { className: "row" }, el("button", { className: "qu-btn", type: "button", textContent: "加", onclick: () => void add(), dataset: { variant: "primary", size: "sm" } }), btn("取消", close)));
}

function renderToolbar() {
  // 标签、负责人两个下拉：选项来自看板现有的
  const people = [...new Set(board.columns.flatMap((c) => c.cards.map((s) => s.assignee)).filter(Boolean))].sort();
  const fill = (select, first, values, value) => {
    select.replaceChildren(el("option", { value: "", textContent: first }), ...values.map((v) => el("option", { value: v, textContent: v })));
    select.value = values.includes(value) ? value : "";
  };
  fill($("filter-label"), "全部标签", board.labels.map((l) => l.name), filter.label);
  fill($("filter-person"), "全部负责人", people, filter.person);
  filter.label = $("filter-label").value;
  filter.person = $("filter-person").value;
  // 过期 / 即将到期：数字是全看板的，点一下只看这些
  let overdue = 0;
  let soon = 0;
  for (const col of board.columns) for (const s of col.cards) {
    const state = dueState(s, col);
    if (state === "overdue") overdue++;
    if (state === "soon") soon++;
  }
  const total = board.columns.reduce((n, c) => n + c.cards.length, 0);
  $("summary").textContent = `${board.columns.length} 列 · ${total} 张卡片`;
  for (const [id, n, key] of [["only-overdue", overdue, "overdue"], ["only-soon", soon, "soon"]]) {
    const b = $(id);
    b.querySelector("b").textContent = String(n);
    b.setAttribute("aria-pressed", String(filter.due === key));
    b.hidden = n === 0 && filter.due !== key;
  }
}

//#endregion
//#region 卡片：选中、详情

async function clickCard(id) {
  const at = findCard(id);
  if (!at) return;
  selected = id;
  // 选中：Agent 下一轮就知道用户说的「这张」是哪张
  wb.select({ label: `「${at.summary.title}」这张卡`, file: cardPath(id), at: `#${id}`, text: `在「${at.col.title}」列` });
  render();
  await openDetail(id);
}

function clearSelection() {
  if (!selected) return;
  selected = null;
  wb.select(null);
  render();
}

async function openDetail(id) {
  let card;
  try {
    card = await readCard(id);
  } catch (error) {
    wb.toast(`打不开这张卡片：${error.message}`, { tone: "danger" });
    return;
  }
  const keepScroll = detail?.id === id ? detail.root.querySelector(".qu-drawer-body")?.scrollTop : 0;
  closeDetail(false);
  detail = { id, card, root: null };
  const save = (fn) => void updateCard(id, fn).then((fresh) => { if (detail?.id === id) detail.card = fresh; }, (error) => wb.toast(`没存上：${error.message}`, { tone: "danger" }));

  const title = el("textarea", { className: "detail-title", rows: 1, value: card.title, "aria-label": "标题" });
  title.onkeydown = (event) => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); title.blur(); } };
  title.onchange = () => { const v = title.value.trim(); if (v) save((c) => { c.title = v; }); };

  const column = el("select", { id: "detail-column", "aria-label": "所在列" });
  column.onchange = () => void commit((b) => moveInBoard(b, id, column.value, null));

  const prio = el("select", { "aria-label": "优先级" }, el("option", { value: "", textContent: "不设" }), Object.entries(PRIORITY).map(([v, t]) => el("option", { value: v, textContent: t })));
  prio.value = card.priority;
  prio.onchange = () => save((c) => { c.priority = prio.value; });

  const people = [...new Set(board.columns.flatMap((c) => c.cards.map((s) => s.assignee)).filter(Boolean))];
  const who = el("input", { value: card.assignee, placeholder: "谁来做", "aria-label": "负责人", list: "people" });
  who.onchange = () => save((c) => { c.assignee = who.value.trim(); });

  const due = el("input", { type: "date", value: card.due, "aria-label": "截止日" });
  due.onchange = () => save((c) => { c.due = isDay(due.value) ? due.value : ""; });

  const desc = el("textarea", { rows: 5, value: card.description, placeholder: "补充说明", "aria-label": "描述" });
  desc.onchange = () => save((c) => { c.description = desc.value; });

  const fields = el("div", { className: "fields" },
    field("所在列", column), field("优先级", prio), field("负责人", who), field("截止", due),
    el("datalist", { id: "people" }, people.map((p) => el("option", { value: p }))));

  const body = el("div", { className: "qu-drawer-body qu-form" },
    fields,
    el("section", { className: "block" }, sectionHead("标签"), renderLabelPicker(card, save)),
    el("section", { className: "block" }, sectionHead("描述"), desc),
    el("section", { className: "block" }, renderChecklist(card, save)),
    card.created ? el("p", { className: "stamp", textContent: `创建于 ${card.created.slice(0, 10)}${card.updated ? ` · 改于 ${card.updated.slice(0, 16).replace("T", " ")}` : ""}` }) : null);

  const foot = el("div", { className: "qu-drawer-foot" },
    btn("在聊天里引用", () => wb.point({ file: cardPath(id), at: `#${id}`, label: `「${card.title}」这张卡` })),
    el("span", { className: "spacer" }),
    btn("删除", () => void removeCard(id, true), { danger: true }),
    btn("归档", () => void removeCard(id, false), { variant: "secondary" }));

  const drawer = el("div", { className: "qu-drawer detail", dataset: { side: "right" }, role: "dialog", "aria-label": "卡片详情" },
    el("div", { className: "qu-drawer-head qu-form" }, title, btn(icon("close"), () => closeDetail(), { title: "关闭", iconOnly: true })),
    body, foot);
  const scrim = el("div", { className: "qu-scrim qu-drawer-scrim", dataset: { side: "right" }, onclick: (event) => { if (event.target === scrim) closeDetail(); } }, drawer);
  scrim.onkeydown = (event) => { if (event.key === "Escape" && !event.isComposing) closeDetail(); };
  document.body.append(scrim);
  detail.root = scrim;
  renderDetailColumnSelect();
  body.scrollTop = keepScroll ?? 0;
  if (!keepScroll) title.focus();
  autoGrow(title);
  title.oninput = () => autoGrow(title);
}

function field(label, control) {
  return el("label", { className: "field" }, label, control);
}
function sectionHead(title, ...actions) {
  return el("div", { className: "qu-section-head" }, el("h3", { className: "qu-section-title", textContent: title }), actions.length ? el("div", { className: "qu-section-actions" }, actions) : null);
}
function autoGrow(area) {
  area.style.height = "auto";
  area.style.height = `${area.scrollHeight}px`;
}

function renderDetailColumnSelect() {
  const select = detail?.root?.querySelector("#detail-column");
  if (!select) return;
  select.replaceChildren(...board.columns.map((c) => el("option", { value: c.id, textContent: c.title })));
  select.value = findCard(detail.id)?.col.id ?? "";
}

function closeDetail(blur = true) {
  if (!detail) return;
  // 先让输入框失焦，把还没触发的 change 存掉
  if (blur && detail.root.contains(document.activeElement)) document.activeElement.blur();
  detail.root.remove();
  detail = null;
}

// 标签：点一下加上 / 去掉；「新标签」输名字、挑颜色
function renderLabelPicker(card, save) {
  const wrap = el("div", { className: "label-picker" });
  const draw = () => {
    wrap.replaceChildren(
      ...board.labels.map((l) => el("button", {
        type: "button",
        className: "qu-btn",
        dataset: { variant: "secondary", size: "sm" },
        "aria-pressed": String(card.labels.includes(l.name)),
        onclick: () => {
          card.labels = card.labels.includes(l.name) ? card.labels.filter((n) => n !== l.name) : [...card.labels, l.name];
          save((c) => { c.labels = card.labels; });
          draw();
        },
      }, labelDot(l.color), l.name)),
      btn([icon("plus"), "新标签"], () => newLabel()),
    );
  };
  const newLabel = () => {
    let color = COLORS.find((c) => !board.labels.some((l) => l.color === c)) ?? COLORS[0];
    const name = el("input", { placeholder: "标签名", "aria-label": "标签名", maxLength: 12 });
    const swatches = el("div", { className: "qu-theme-picker swatches", role: "radiogroup", "aria-label": "标签颜色" });
    const paint = () => swatches.replaceChildren(...COLORS.map((c) => el("button", { type: "button", role: "radio", className: "qu-swatch", style: `--qu-swatch-c: var(--qu-accent-${c})`, "aria-checked": String(c === color), "aria-label": c, onclick: () => { color = c; paint(); } }, c === color ? icon("check") : null)));
    paint();
    const ok = async () => {
      const n = name.value.trim();
      if (!n) return;
      if (!board.labels.some((l) => l.name === n)) await commit((b) => { if (!b.labels.some((l) => l.name === n)) b.labels.push({ name: n, color }); });
      card.labels = [...new Set([...card.labels, n])];
      save((c) => { c.labels = card.labels; });
      draw();
    };
    name.onkeydown = (event) => { if (event.key === "Enter" && !event.isComposing) void ok(); if (event.key === "Escape") { event.stopPropagation(); draw(); } };
    wrap.replaceChildren(el("div", { className: "new-label" }, name, swatches, el("div", { className: "row" }, el("button", { className: "qu-btn", type: "button", textContent: "加", onclick: () => void ok(), dataset: { variant: "primary", size: "sm" } }), btn("取消", draw))));
    name.focus();
  };
  draw();
  return wrap;
}

// 清单：勾选、改字、删、加
function renderChecklist(card, save) {
  const wrap = el("div", { className: "checklist" });
  const draw = () => {
    const done = card.checklist.filter((i) => i.done).length;
    const total = card.checklist.length;
    const add = el("input", { placeholder: "加一项", "aria-label": "加清单项" });
    add.onkeydown = (event) => {
      if (event.key !== "Enter" || event.isComposing || !add.value.trim()) return;
      card.checklist.push({ text: add.value.trim(), done: false });
      save((c) => { c.checklist = card.checklist; });
      draw();
      wrap.querySelector(".check-add input").focus();
    };
    wrap.replaceChildren(
      sectionHead("清单", total ? tag(`${done}/${total}`) : null),
      total ? el("div", { className: "qu-progress", dataset: { size: "sm" } }, el("div", { className: "qu-progress-bar", style: `width:${(done / total) * 100}%` })) : null,
      el("div", { className: "qu-list" }, card.checklist.map((item, i) => {
        const box = el("input", { type: "checkbox", checked: item.done, "aria-label": item.text });
        box.onchange = () => { item.done = box.checked; save((c) => { c.checklist = card.checklist; }); draw(); };
        const text = el("input", { value: item.text, "aria-label": "清单项" });
        text.onchange = () => {
          if (text.value.trim()) item.text = text.value.trim();
          else card.checklist.splice(i, 1);
          save((c) => { c.checklist = card.checklist; });
          draw();
        };
        // 一行：勾选框 + 无边框的输入框（做完的划掉）+ 悬停才出来的删除
        return el("div", { className: "qu-item check-item", dataset: { done: item.done ? "" : null } },
          el("span", { className: "qu-item-icon" }, box),
          el("div", { className: "qu-item-text" }, el("div", { className: "qu-input", dataset: { variant: "borderless", size: "sm" } }, text)),
          el("div", { className: "qu-item-actions" }, btn(icon("close"), () => { card.checklist.splice(i, 1); save((c) => { c.checklist = card.checklist; }); draw(); }, { title: "删掉这一项", iconOnly: true })));
      })),
      el("div", { className: "check-add" }, add),
    );
  };
  draw();
  return wrap;
}

async function removeCard(id, hard) {
  const title = findCard(id)?.summary.title ?? "";
  if (hard && !(await wb.confirm({ title: "删除这张卡片？", text: `「${title}」删了找不回；不想看到可以归档`, ok: "删除", danger: true }))) return;
  closeDetail();
  if (selected === id) clearSelection();
  try {
    if (hard) await deleteCard(id);
    else {
      await archiveCard(id);
      wb.toast(`已归档「${title}」`, { tone: "success" });
    }
  } catch (error) {
    wb.toast(`没做成：${error.message}`, { tone: "danger" });
    await loadBoard();
    render();
  }
}

//#endregion
//#region 列：加、改名、上限、挪、删

// 一个小对话框，回填的字（取消回 null）
function promptDialog({ title, value = "", placeholder = "", type = "text", ok = "好", multiline = false }) {
  return new Promise((resolve) => {
    const input = multiline ? el("textarea", { rows: 4, value, placeholder }) : el("input", { type, value, placeholder, min: type === "number" ? 0 : null });
    const done = (result) => { scrim.remove(); resolve(result); };
    const submit = (event) => { event.preventDefault(); done(input.value); };
    const form = el("form", { className: "qu-dialog qu-form", onsubmit: submit },
      el("div", { className: "qu-dialog-head" }, el("h2", { className: "qu-dialog-title", textContent: title })),
      el("div", { className: "qu-dialog-body" }, input),
      el("div", { className: "qu-dialog-foot" }, btn("取消", () => done(null)), el("button", { className: "qu-btn", type: "submit", textContent: ok, dataset: { variant: "primary", size: "sm" } })));
    const scrim = el("div", { className: "qu-scrim", onclick: (event) => { if (event.target === scrim) done(null); } }, form);
    scrim.onkeydown = (event) => {
      if (event.key === "Escape") done(null);
      if (multiline && event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit(event);
    };
    document.body.append(scrim);
    input.focus();
    input.select?.();
  });
}

async function addColumn() {
  const title = (await promptDialog({ title: "加一列", placeholder: "列名，比如「待审」", ok: "加" }))?.trim();
  if (!title) return;
  const id = newId("col");
  await commit((b) => { if (!b.columns.some((c) => c.id === id)) b.columns.push({ id, title, cards: [] }); });
  $("board").scrollLeft = $("board").scrollWidth;
}

async function renameColumn(colId) {
  const col = board.columns.find((c) => c.id === colId);
  const title = (await promptDialog({ title: "改列名", value: col?.title ?? "" }))?.trim();
  if (title) await commit((b) => { const c = b.columns.find((x) => x.id === colId); if (c) c.title = title; });
}

async function setLimit(colId) {
  const col = board.columns.find((c) => c.id === colId);
  const raw = await promptDialog({ title: `「${col?.title}」最多放几张`, value: col?.limit ? String(col.limit) : "", placeholder: "不限就留空", type: "number" });
  if (raw === null) return;
  const n = Math.max(0, Math.floor(Number(raw) || 0));
  await commit((b) => {
    const c = b.columns.find((x) => x.id === colId);
    if (!c) return;
    if (n) c.limit = n;
    else delete c.limit;
  });
}

async function deleteColumn(colId) {
  const col = board.columns.find((c) => c.id === colId);
  if (!col) return;
  if (board.columns.length === 1) return void wb.toast("至少要留一列", { tone: "warning" });
  const to = board.columns.find((c) => c.id !== colId);
  const text = col.cards.length ? `里面的 ${col.cards.length} 张卡片会挪到「${to.title}」` : "这一列是空的";
  if (!(await wb.confirm({ title: `删除「${col.title}」这一列？`, text, ok: "删除", danger: true }))) return;
  await commit((b) => {
    const i = b.columns.findIndex((c) => c.id === colId);
    if (i < 0 || b.columns.length === 1) return;
    const [gone] = b.columns.splice(i, 1);
    const target = b.columns.find((c) => c.id === to.id) ?? b.columns[0];
    target.cards.push(...gone.cards);
  });
}

// 列的「⋯」菜单
function openColumnMenu(anchor, colId, index) {
  document.querySelector(".qu-pop.col-menu")?.remove();
  const col = board.columns.find((c) => c.id === colId);
  const close = () => { menu.remove(); window.removeEventListener("pointerdown", outside, true); };
  const outside = (event) => { if (!menu.contains(event.target)) close(); };
  const item = (text, fn, { danger, disabled } = {}) => el("button", { className: "qu-menu-item", type: "button", textContent: text, disabled, dataset: danger ? { danger: "" } : {}, onclick: () => { close(); void fn(); } });
  const shift = (step) => commit((b) => {
    const i = b.columns.findIndex((c) => c.id === colId);
    const j = i + step;
    if (i < 0 || j < 0 || j >= b.columns.length) return;
    [b.columns[i], b.columns[j]] = [b.columns[j], b.columns[i]];
  });
  const menu = el("div", { className: "qu-pop col-menu", role: "menu" },
    item("改名", () => renameColumn(colId)),
    item(col.limit ? `上限：${col.limit} 张` : "设上限", () => setLimit(colId)),
    item(col.done ? "不再算作完成" : "算作完成", () => commit((b) => { const c = b.columns.find((x) => x.id === colId); if (c) c.done = !c.done || undefined; })),
    el("div", { className: "qu-menu-sep" }),
    item("往左挪", () => shift(-1), { disabled: index === 0 }),
    item("往右挪", () => shift(1), { disabled: index === board.columns.length - 1 }),
    el("div", { className: "qu-menu-sep" }),
    item("删除这一列", () => deleteColumn(colId), { danger: true }));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${r.bottom + 4}px`;
  menu.style.left = `${Math.max(8, Math.min(r.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 8))}px`;
  setTimeout(() => window.addEventListener("pointerdown", outside, true));
}

//#endregion
//#region 归档

async function openArchive() {
  let months = [];
  try {
    months = (await wb.files.list("archive/")).filter((e) => /^\d{4}-\d{2}\.json$/.test(e.name)).map((e) => e.name.slice(0, 7)).sort().reverse();
  } catch (error) {
    if (error.code !== "NOT_FOUND") return void wb.toast(`读不了归档：${error.message}`, { tone: "danger" });
  }
  const list = el("div", { className: "qu-list archive-list" });
  const pick = el("select", { "aria-label": "月份" }, months.map((m) => el("option", { value: m, textContent: m.replace("-", " 年 ") + " 月" })));
  const show = async () => {
    if (!pick.value) return void list.replaceChildren(el("div", { className: "qu-empty" }, el("div", { className: "qu-empty-title", textContent: "还没有归档的卡片" })));
    let cards = [];
    try {
      cards = JSON.parse(await wb.files.read(`archive/${pick.value}.json`)).cards ?? [];
    } catch (error) {
      if (error.code !== "NOT_FOUND") wb.toast(`读不了：${error.message}`, { tone: "danger" });
    }
    list.replaceChildren(...cards.slice().reverse().map((c) => el("div", { className: "qu-item", dataset: { wrap: "" } },
      el("div", { className: "qu-item-text" },
        el("div", { className: "qu-item-title", textContent: c.title }),
        el("div", { className: "qu-item-desc", textContent: `${c.archived ?? ""} 从「${c.column ?? "?"}」归档` }),
        c.labels?.length ? el("div", { className: "labels" }, c.labels.map(labelTag)) : null),
      btn("恢复", async () => { await restoreCard(pick.value, c.id); await show(); }, { variant: "secondary" }))));
    if (!cards.length) list.append(el("div", { className: "qu-empty" }, el("div", { className: "qu-empty-title", textContent: "这个月没有归档的卡片" })));
  };
  pick.onchange = () => void show();
  const close = () => scrim.remove();
  const drawer = el("div", { className: "qu-drawer", dataset: { side: "right" }, role: "dialog", "aria-label": "归档" },
    el("div", { className: "qu-drawer-head" }, el("h2", { className: "qu-drawer-title", textContent: "归档" }), btn(icon("close"), close, { title: "关闭", iconOnly: true })),
    el("div", { className: "qu-drawer-body qu-form" }, months.length ? pick : null, list));
  const scrim = el("div", { className: "qu-scrim qu-drawer-scrim", dataset: { side: "right" }, onclick: (event) => { if (event.target === scrim) close(); } }, drawer);
  scrim.onkeydown = (event) => { if (event.key === "Escape") close(); };
  document.body.append(scrim);
  await show();
}

// 恢复：放回原来那一列（找不到放第一列），从归档文件里拿掉
async function restoreCard(month, id) {
  const path = `archive/${month}.json`;
  try {
    const file = JSON.parse(await wb.files.read(path));
    const found = file.cards?.find((c) => c.id === id);
    if (!found) return;
    const { column, archived, ...rest } = found;
    const card = normalizeCard(rest, id);
    await updateBoard((b) => {
      if (findCard(id, b)) return;
      (findColumn(column, b) ?? b.columns[0]).cards.push(summaryOf(card));
    });
    await writeCard(card);
    file.cards = file.cards.filter((c) => c.id !== id);
    if (file.cards.length) await wb.files.write(path, json(file));
    else await wb.files.remove(path);
    wb.toast(`已恢复「${card.title}」`, { tone: "success" });
  } catch (error) {
    wb.toast(`没恢复成：${error.message}`, { tone: "danger" });
  }
}

//#endregion
//#region 页面工具（workbench.json 的 tools）：Agent 调 board_add_card、board_move_card

// 页面工具失败要抛给 Agent，不能吞成提示条
async function toolAddCard({ title, column, description, due, labels }) {
  await loadBoard();
  const name = String(title ?? "").trim();
  if (!name) throw new Error("title 不能空");
  if (due && !isDay(due)) throw new Error("due 要是 YYYY-MM-DD");
  if (column && !findColumn(column)) throw new Error(`没有「${column}」这一列，有：${board.columns.map((c) => `${c.title}（${c.id}）`).join("、")}`);
  const names = [...new Set((labels ?? []).map((l) => String(l).trim()).filter(Boolean))];
  const fresh = names.filter((n) => !board.labels.some((l) => l.name === n));
  if (fresh.length) {
    await updateBoard((b) => {
      for (const n of fresh) if (!b.labels.some((l) => l.name === n)) b.labels.push({ name: n, color: COLORS[b.labels.length % COLORS.length] });
    });
  }
  const { card, column: col } = await createCard({ title: name, column, description: description ?? "", due: due ?? "", labels: names });
  return { id: card.id, column: col?.id, file: cardPath(card.id) };
}

async function toolMoveCard({ card, to }) {
  await loadBoard();
  const key = String(card ?? "").trim();
  let at = findCard(key);
  if (!at) {
    const hits = board.columns.flatMap((c) => c.cards.filter((s) => s.title === key).map((s) => ({ col: c, summary: s })));
    if (hits.length > 1) throw new Error(`有 ${hits.length} 张叫「${key}」的卡片，用 id：${hits.map((h) => `${h.summary.id}（${h.col.title}）`).join("、")}`);
    if (!hits.length) throw new Error(`没有「${key}」这张卡片`);
    at = findCard(hits[0].summary.id);
  }
  const target = findColumn(to);
  if (!target) throw new Error(`没有「${to}」这一列，有：${board.columns.map((c) => `${c.title}（${c.id}）`).join("、")}`);
  const id = at.summary.id;
  const from = at.col.id;
  await updateBoard((b) => moveInBoard(b, id, target.id, null));
  return { id, from, to: target.id };
}

//#endregion
//#region 整理（workbench.json 的 actions.tidy）

async function tidy() {
  const note = await promptDialog({ title: "整理看板", placeholder: "想怎么整理（可以不写）", ok: "交给 AI", multiline: true });
  if (note === null) return;
  try {
    // confirm: none 的动作只放进输入框，用户按发送才发出去
    const result = await wb.request("tidy", note.trim() ? { note: note.trim() } : {});
    if (result.draft) wb.toast("已经放进输入框，发出去就开始整理");
  } catch (error) {
    wb.toast(error.message, { tone: "danger" });
  }
}

//#endregion

(async () => {
  wb = await Workbench.connect();
  drag = enableCardDrag($("board"), {
    onDrop: (id, colId, beforeId) => {
      const at = findCard(id);
      const to = board.columns.find((c) => c.id === colId);
      if (renderLater) renderLater = false;
      if (!at || !to) return render();
      if (at.col.id !== colId && to.limit > 0 && to.cards.length >= to.limit) wb.toast(`「${to.title}」超过上限 ${to.limit} 张了`, { tone: "warning" });
      void commit((b) => moveInBoard(b, id, colId, beforeId));
    },
  });
  // 工具栏
  $("search").oninput = () => { filter.text = $("search").value.trim(); render(); };
  $("filter-label").onchange = () => { filter.label = $("filter-label").value; render(); };
  $("filter-person").onchange = () => { filter.person = $("filter-person").value; render(); };
  $("only-overdue").onclick = () => { filter.due = filter.due === "overdue" ? "" : "overdue"; render(); };
  $("only-soon").onclick = () => { filter.due = filter.due === "soon" ? "" : "soon"; render(); };
  $("open-archive").onclick = () => void openArchive();
  $("tidy").onclick = () => void tidy();
  // 点看板空白处：取消选中
  $("board").addEventListener("click", (event) => { if (!event.target.closest(".card, button, textarea, input")) clearSelection(); });
  wb.onTool("add_card", toolAddCard);
  wb.onTool("move_card", toolMoveCard);

  await loadBoard();
  render();
  await syncCards(true);
  wb.files.watch([BOARD, "cards/"], async (changed) => {
    if (changed.includes(BOARD)) {
      await loadBoard();
      render();
      if (detail && !findCard(detail.id)) closeDetail(false);
    }
    if (changed.includes("cards/")) await syncCards();
  });
  // 跨过零点：过期、即将到期要重算
  setInterval(render, 10 * 60 * 1000);
})();
