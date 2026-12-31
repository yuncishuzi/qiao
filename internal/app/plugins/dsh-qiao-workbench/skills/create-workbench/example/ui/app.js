// 看板：数据都在项目的 board.json。界面读它、画出来；用户改了就写回去；Agent 改了（watch）就重读。
// 「让 Agent 整理」发一个动作（workbench.json 的 actions.tidy），等它回完。
const FILE = "board.json";
const EMPTY = { columns: [{ id: "todo", title: "要做", cards: [] }, { id: "doing", title: "在做", cards: [] }, { id: "done", title: "做完", cards: [] }] };
const root = document.getElementById("board");
let wb = null;
let data = EMPTY;
let selected = null; // 选中的卡片 id（点一下选中，再点取消）

async function load() {
  try {
    const parsed = JSON.parse(await wb.files.read(FILE));
    data = Array.isArray(parsed?.columns) ? parsed : EMPTY;
  } catch (error) {
    // 还没有这个文件（新项目）：用默认的三列。JSON 坏了（Agent 正在改时可能短暂出现）：提示一下，等它改完会再读。
    if (error.code !== "NOT_FOUND") wb.toast(`读不了看板：${error.message}`, { tone: "warning" });
    data = EMPTY;
  }
  render();
}

async function save() {
  render();
  try {
    // 读过的文件写回去时会自动核对版本：这期间 Agent 改过就不覆盖，抛 CONFLICT。
    await wb.files.write(FILE, JSON.stringify(data, null, 2) + "\n");
  } catch (error) {
    if (error.code === "CONFLICT") {
      wb.toast("Agent 刚改过看板，已经换成最新的，再改一次", { tone: "warning" });
      await load();
    } else wb.toast(`没存上：${error.message}`, { tone: "danger" });
  }
}

// el(标签, 属性, ...子节点)：data-*、aria-* 写成属性，其余当 DOM 属性
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("data-") || key.startsWith("aria-")) node.setAttribute(key, value === true ? "" : String(value));
    else node[key] = value;
  }
  for (const child of children) if (child != null) node.append(child);
  return node;
}
// qiao-ui 的图标（__qiao/qiao-ui/icons.css）：名字见 reference.md
const icon = (name) => el("i", { className: "qu-i", "data-icon": name, "aria-hidden": "true" });
// 卡片里的按钮：ghost、小号；只有图标的给 aria-label
const button = (content, onclick, label, extra = {}) =>
  el("button", { className: "qu-btn", type: "button", "data-variant": "ghost", "data-size": "sm", ...(typeof content === "string" ? { textContent: content } : { "data-icon-only": true, "aria-label": label, title: label }), onclick, ...extra }, typeof content === "string" ? null : content);

function move(card, from, step) {
  const to = data.columns[from + step];
  if (!to) return;
  data.columns[from].cards = data.columns[from].cards.filter((c) => c !== card);
  to.cards.push(card);
  void save();
}

async function remove(col, card) {
  const yes = await wb.confirm({ title: "删除这张卡片？", text: `「${card.title}」`, ok: "删除", danger: true });
  if (!yes) return;
  col.cards = col.cards.filter((c) => c !== card);
  void save();
}

// 一张卡片 = qiao-ui 的卡片（design.md）：标题是一个按钮、盖住整张卡（data-hit），点它选中；底部的按钮在它上面，各点各的。
// 选中用 data-selected，不加颜色竖条、不自己画描边。
function cardView(col, index, card) {
  const isSelected = card.id === selected;
  return el("div", { className: "qu-card", "data-interactive": true, "data-hit": true, "data-selected": isSelected },
    el("div", { className: "qu-card-head" },
      el("div", { className: "qu-card-titles" },
        el("h3", { className: "qu-card-title" }, el("button", { className: "qu-card-hit", type: "button", textContent: card.title, "aria-pressed": String(isSelected), onclick: () => select(card) })),
        card.note ? el("p", { className: "qu-card-desc", textContent: card.note }) : null,
      ),
    ),
    el("div", { className: "qu-card-foot" },
      index > 0 ? button(icon("chevron-left"), () => move(card, index, -1), "移到左边一列") : null,
      index < data.columns.length - 1 ? button(icon("chevron-right"), () => move(card, index, 1), "移到右边一列") : null,
      button("引用", () => wb.point({ file: FILE, at: `#${card.id}`, label: `「${card.title}」` }), undefined, { title: "在聊天里引用这张卡片" }),
      button(icon("trash"), () => void remove(col, card), "删除", { className: "qu-btn del" }),
    ),
  );
}

function render() {
  root.replaceChildren(...data.columns.map((col, index) => {
    const cards = el("div", { className: "cards" }, ...col.cards.map((card) => cardView(col, index, card)));
    const input = el("input", { placeholder: "加一张卡片", "aria-label": `在「${col.title}」里加卡片` });
    // 一屏只有一个主按钮（上面的「让 Agent 整理」），这里用普通按钮
    const add = el("button", { className: "qu-btn", type: "submit", textContent: "加", "data-variant": "secondary", "data-size": "sm" });
    const form = el("form", { className: "add qu-form", onsubmit: (event) => {
      event.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      col.cards.push({ id: `c${Date.now().toString(36)}`, title });
      input.value = "";
      void save();
    } }, input, add);
    // 列标题：qiao-ui 的区块标题，数量用中性标签
    const head = el("div", { className: "qu-section-head" },
      el("h2", { className: "qu-section-title", textContent: col.title }),
      el("div", { className: "qu-section-actions" }, el("span", { className: "qu-tag", "data-size": "sm", textContent: String(col.cards.length) })),
    );
    return el("section", { className: "col", "aria-label": col.title }, head, cards, form);
  }));
}

// 点一张卡片：选中它，Agent 下一轮就知道用户说的「这张」是哪张（wb.select）
function select(card) {
  selected = selected === card.id ? null : card.id;
  wb.select(selected === null ? null : { label: `「${card.title}」这张卡`, file: FILE, at: `#${card.id}`, ...(card.note ? { text: card.note } : {}) });
  render();
}

// 页面工具 board_add_card（workbench.json 的 tools）：Agent 要加卡片时调它，页面按看板的规则加、写回文件
async function addCard({ title, column = "todo", note }) {
  await load();
  const col = data.columns.find((c) => c.id === column || c.title === column);
  if (!col) throw new Error(`没有「${column}」这一列，有：${data.columns.map((c) => c.id).join("、")}`);
  const card = { id: `c${Date.now().toString(36)}`, title: String(title).trim(), ...(note ? { note: String(note) } : {}) };
  col.cards.push(card);
  render();
  // 直接写（不用 save：它把失败吞成提示条）：写不进去就把错误交给 Agent，别谎报成功
  await wb.files.write(FILE, JSON.stringify(data, null, 2) + "\n");
  return { id: card.id, column: col.id };
}

// Agent 在不在忙：「AI 正在处理…」由 Qiao 画在页面底部，页面只管逻辑——忙的时候先不让再点「整理」
function showBot(bot) {
  document.getElementById("tidy").disabled = bot.busy;
}

async function tidy() {
  const note = document.getElementById("note");
  try {
    // 动作在 workbench.json 的 actions 里声明过；note 是 text 参数（一段话，原样附给 Agent）
    const result = await wb.request("tidy", { note: note.value });
    if (result.cancelled) return;
    if (result.draft) {
      wb.toast("已经放进输入框，发出去后 Agent 才会开始");
      return;
    }
    note.value = "";
    await wb.waitIdle();
    wb.toast("整理好了", { tone: "success" });
  } catch (error) {
    wb.toast(error.message, { tone: "danger" });
  }
}

(async () => {
  wb = await Workbench.connect();
  document.getElementById("tidy-form").onsubmit = (event) => {
    event.preventDefault();
    void tidy();
  };
  wb.onTool("add_card", addCard);
  showBot(wb.bot);
  wb.onBot(showBot);
  await load();
  wb.files.watch([FILE], () => void load());
})();
