/**
 * 读 dsh-cua 的辅助功能树（getState 的 `tree` 文字），变成行；再按需要写回紧凑的文字给模型看，或算两次之间的差异。
 *
 * macOS 助手的格式（dsh-cua-macos AXTextFormatter）：每个节点一行，`  - [12] AXButton disabled "保存" = "值"
 * placeholder="…" description="…" actions=["…"]`。缩进两格一层；方括号里是这次快照的元素 id（没有的不可操作）；
 * 字符串是 Swift 的 String(reflecting:) 写法（\" \\ \n \t \r \u{…}）。认不出的行原样留着当文字。
 *
 * 纯函数，不碰 dsh。
 */

/** 解开一个 Swift 风格的带引号字符串，从 s[i]（是 `"`）开始；回 { text, end }，end 是收尾引号后一位。 */
export function readQuoted(s, i) {
  let out = "";
  let j = i + 1;
  while (j < s.length) {
    const c = s[j];
    if (c === "\"") return { text: out, end: j + 1 };
    if (c === "\\" && j + 1 < s.length) {
      const n = s[j + 1];
      if (n === "n") out += "\n";
      else if (n === "t") out += "\t";
      else if (n === "r") out += "\r";
      else if (n === "0") out += "\0";
      else if (n === "u" && s[j + 2] === "{") {
        const close = s.indexOf("}", j + 3);
        const code = close > 0 ? Number.parseInt(s.slice(j + 3, close), 16) : Number.NaN;
        if (Number.isFinite(code)) {
          out += String.fromCodePoint(code);
          j = close + 1;
          continue;
        }
        out += n;
      } else out += n;
      j += 2;
      continue;
    }
    out += c;
    j += 1;
  }
  return { text: out, end: j };
}

const FLAG_WORDS = new Set(["disabled", "focused", "selected"]);

/**
 * 一行节点的正文（去掉缩进、`- `、`[id] ` 之后）拆成字段。
 * @returns {{ role, subrole, name, value, valueState, placeholder, description, help, url, ident, flags: Set, writable, expanded, actions: string[] }}
 */
export function parseBody(body) {
  const row = { role: "", subrole: "", name: "", value: undefined, valueState: "", placeholder: "", description: "", help: "", url: "", ident: "", flags: new Set(), writable: undefined, expanded: undefined, actions: [] };
  let i = 0;
  const skipSpace = () => { while (body[i] === " ") i += 1; };
  const word = () => {
    const start = i;
    while (i < body.length && body[i] !== " " && body[i] !== "=" && body[i] !== "\"" && body[i] !== "[") i += 1;
    return body.slice(start, i);
  };
  // 角色可能自己带引号（多行角色名，很少见）。
  if (body[0] === "\"") {
    const q = readQuoted(body, 0);
    row.role = q.text;
    i = q.end;
  } else row.role = word();
  while (i < body.length) {
    skipSpace();
    if (i >= body.length) break;
    if (body[i] === "\"") {
      const q = readQuoted(body, i);
      i = q.end;
      if (!row.name) row.name = q.text;
      else if (!row.description) row.description = q.text;
      continue;
    }
    if (body[i] === "=" && body[i + 1] === " ") {
      i += 2;
      if (body[i] === "\"") {
        const q = readQuoted(body, i);
        row.value = q.text;
        i = q.end;
      }
      continue;
    }
    const key = word();
    if (body[i] === "=") {
      i += 1;
      if (body[i] === "\"") {
        const q = readQuoted(body, i);
        i = q.end;
        if (key === "value") row.value = q.text;
        else if (key === "placeholder") row.placeholder = q.text;
        else if (key === "description") row.description = q.text;
        else if (key === "help") row.help = q.text;
        else if (key === "url") row.url = q.text;
        else if (key === "id") row.ident = q.text;
        else if (key === "selectedText") row.selectedText = q.text;
        else if (key === "subrole") row.subrole = q.text;
        continue;
      }
      if (body[i] === "[") {
        const close = findListEnd(body, i);
        const inner = body.slice(i + 1, close);
        if (key === "actions") row.actions = splitQuotedList(inner);
        else if (key === "bounds") {
          const b = inner.split(",").map((x) => Number(x.trim()));
          if (b.length === 4 && b.every(Number.isFinite)) row.bounds = b;
        }
        i = close + 1;
        continue;
      }
      const v = word();
      if (key === "subrole") row.subrole = v;
      else if (key === "valueWritable") row.writable = v === "true" ? true : v === "false" ? false : undefined;
      else if (key === "expanded") row.expanded = v === "true";
      else if (key === "value") row.valueState = v; // value=unavailable
      continue;
    }
    if (FLAG_WORDS.has(key)) row.flags.add(key);
    if (key === "") i += 1; // 认不出的字符，跳过免得死循环
  }
  return row;
}

function findListEnd(s, i) {
  let j = i + 1;
  while (j < s.length && s[j] !== "]") {
    if (s[j] === "\"") j = readQuoted(s, j).end;
    else j += 1;
  }
  return j;
}

function splitQuotedList(inner) {
  const out = [];
  let i = 0;
  while (i < inner.length) {
    if (inner[i] === "\"") {
      const q = readQuoted(inner, i);
      out.push(q.text);
      i = q.end;
    } else i += 1;
  }
  return out;
}

// 值里可能有 U+2028 这类也算换行的字：点要认得，不然整行都读不出来。
const NODE = /^( *)- (?:\[([^\]]+)\] )?(.*)$/s;

/**
 * 整棵树的文字 → 行。每行 `{ id, depth, parent, ...parseBody }`；parent 是上一层节点在数组里的下标（-1 是根）。
 * 认不出的行（截断提示、读不了的子节点）记成 `{ note }`。
 */
export function parseTree(text) {
  const rows = [];
  const notes = [];
  const stack = []; // [depth, index]
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    const m = NODE.exec(line);
    if (!m) {
      notes.push(line.trim());
      continue;
    }
    const depth = m[1].length / 2;
    while (stack.length && stack[stack.length - 1][0] >= depth) stack.pop();
    const parent = stack.length ? stack[stack.length - 1][1] : -1;
    const row = { id: m[2] ?? null, depth, parent, ...parseBody(m[3]) };
    rows.push(row);
    stack.push([depth, rows.length - 1]);
  }
  return { rows, notes, truncated: notes.some((n) => n.startsWith("Accessibility tree truncated")) };
}

/** 角色的短名：AXButton → Button，AXTextField(AXSearchField) → SearchField。 */
export function shortRole(row) {
  const sub = row.subrole && row.subrole !== row.role ? row.subrole.replace(/^AX/, "") : "";
  const base = row.role.replace(/^AX/, "");
  if (sub && /SearchField|SecureTextField|Switch|Toggle|CloseButton|MinimizeButton|ZoomButton|FullScreenButton|Dialog|SystemDialog|Sheet|TabButton/.test(sub)) return sub;
  return base;
}

/** 这行有没有人能读的内容。 */
export function textOf(row) {
  return row.name || row.description || row.placeholder || (typeof row.value === "string" ? row.value : "") || row.help || "";
}

/** 不给模型看的空壳（没 id、也没字）：分组、滚动区之类。 */
function hollow(row) {
  return row.id === null && !textOf(row);
}

const q = (s) => JSON.stringify(s);

/** 紧凑的一行：`#12 Button "保存" = "值" disabled`。窗口控制按钮（关闭、最小化、缩放）不写。 */
export function compactLine(row, indent = true) {
  const parts = [];
  if (indent) parts.push(" ".repeat(Math.min(row.depth, 12)));
  parts.push(row.id !== null ? `#${row.id} ` : "· ");
  parts.push(shortRole(row));
  // 没名字的按钮用悬停提示当名字（网页画板的颜色、笔刷按钮只有 title）：模型照它写 find 粉色，match 也认 help。
  const name = row.name || row.description || (row.help && /Button|Image|Link|Cell|CheckBox|RadioButton|MenuItem|Group/.test(row.role) ? row.help : "");
  if (name) parts.push(" " + q(clip(name, 120)));
  // 宿主看截图给没名字的小按钮写的（色块的颜色，lib/icons.js）。
  if (row.looks) parts.push(`（${row.looks}）`);
  // 值里的换行留着（显示成 \n），模型才看得出是几行；其它空白并成一个空格。
  if (typeof row.value === "string" && row.value !== name) parts.push(" = " + q(clip(row.value, 200, true)));
  else if (row.valueState === "unavailable") parts.push(" = ?");
  if (row.placeholder && row.placeholder !== name) parts.push(" ph=" + q(clip(row.placeholder, 60)));
  if (row.description && row.name && row.description !== row.name) parts.push(" desc=" + q(clip(row.description, 80)));
  // 名字只是个符号（「✎」「⇩」，网页字体图标）或说不全时，悬停提示才是它的意思（12-17 找目标实验：
  // 「马克笔」只在 help 里，压掉后大模型 50 题里有 7 题答「没有」）。
  if (row.help && row.help !== name && row.help !== row.description) parts.push(" help=" + q(clip(row.help, 80)));
  if (row.url) parts.push(" url=" + q(clip(row.url, 80)));
  for (const f of row.flags) parts.push(" " + f);
  // 网页类应用（飞书、Electron）每个元素都报 expanded=false：「closed」只给真能展开的控件写。
  if (row.expanded === true) parts.push(" open");
  else if (row.expanded === false && EXPANDABLE.test(row.role)) parts.push(" closed");
  return parts.join("");
}

function clip(s, n, keepNewlines = false) {
  const flat = keepNewlines ? s.replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ") : s.replace(/\s+/g, " ");
  const chars = Array.from(flat);
  return chars.length > n ? chars.slice(0, n).join("") + "…" : chars.join("");
}

const CHROME = /^(CloseButton|MinimizeButton|ZoomButton|FullScreenButton)$/;

/** 能给模型看的行（去掉空壳和窗口控制按钮）。 */
const EXPANDABLE = /^AX(Button|MenuButton|PopUpButton|ComboBox|DisclosureTriangle|Row|OutlineRow|TreeItem|MenuItem|TabButton)$/;

/** 只是包一层的空壳：没名字、没值的分组、图片、网页里的通用块。显示时略掉（编号照旧能用）。 */
function wrapper(row) {
  return /^AX(Group|Unknown|Image|GenericElement|Section|LayoutArea|SplitGroup)$/.test(row.role) && !textOf(row);
}

export function visibleRows(rows) {
  return rows.filter((r) => !hollow(r) && !CHROME.test(shortRole(r)));
}

/** 每一行的子树到哪一行为止（不含）。 */
export function subtreeEnds(rows) {
  const e = new Int32Array(rows.length);
  const stack = [];
  for (let i = 0; i < rows.length; i += 1) {
    while (stack.length && rows[stack[stack.length - 1]].depth >= rows[i].depth) e[stack.pop()] = i;
    stack.push(i);
  }
  while (stack.length) e[stack.pop()] = rows.length;
  return e;
}

const boxOk = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[2] > 0 && b[3] > 0;
function meet(a, b) {
  const x0 = Math.max(a[0], b[0]);
  const y0 = Math.max(a[1], b[1]);
  const x1 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y1 = Math.min(a[1] + a[3], b[1] + b[3]);
  return x1 > x0 && y1 > y0 ? [x0, y0, x1 - x0, y1 - y0] : null;
}

/**
 * 每一行在不在屏幕上看得见的地方（设计稿 2026-12-21 §2.1）：`true` 在、`false` 不在（要滚动才看得到）、`null` 不知道（没带位置读）。
 * 看得见的范围：网页里的行按它所在网页区和外面那层滚动区（没有就是窗口）的重叠；别的按窗口。
 * 浏览器把屏幕外的元素压成宽或高 1 点、贴在可见区边上（12-21 阶段 0：京东一棵树里六成多的行是这样），当成不在。
 * 没框的行（网页里灰掉的按钮常常不带框）跟着上一层走；整棵树都没框就全是 null。
 */
export function onScreen(rows) {
  const out = new Array(rows.length).fill(null);
  if (!rows.some((r) => boxOk(r.bounds))) return out;
  const views = new Array(rows.length).fill(null);
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    const up = r.parent >= 0 ? views[r.parent] : null;
    let v = up;
    if (r.role === "AXWindow" && boxOk(r.bounds)) v = up ? meet(up, r.bounds) : r.bounds;
    else if (r.role === "AXWebArea" && boxOk(r.bounds)) v = up ? meet(up, r.bounds) ?? [0, 0, 0, 0] : r.bounds;
    else if (r.role === "AXScrollArea" && boxOk(r.bounds) && up) v = meet(up, r.bounds) ?? [0, 0, 0, 0];
    views[i] = v;
    const b = r.bounds;
    if (!boxOk(b)) {
      out[i] = r.parent >= 0 ? out[r.parent] : null;
      continue;
    }
    if (b[2] <= 1 || b[3] <= 1) {
      out[i] = false;
      continue;
    }
    const view = r.role === "AXWebArea" || r.role === "AXScrollArea" ? up : v;
    if (!view) {
      out[i] = true;
      continue;
    }
    // 露出一半以上（小控件）或者盖住可见区一成以上（大容器）才算看得见。
    const seen = meet(b, view);
    const part = seen ? seen[2] * seen[3] : 0;
    out[i] = part >= 0.5 * b[2] * b[3] || (view[2] * view[3] > 0 && part >= 0.1 * view[2] * view[3]);
  }
  return out;
}

/** 屏幕外的行按类别数一数，写成一行汇总。 */
function offSummary(rows) {
  const kinds = [
    ["输入框", (r) => /TextField|TextArea|SearchField|ComboBox/.test(r.role)],
    ["链接", (r) => r.role === "AXLink"],
    ["按钮", (r) => /^AX(Button|PopUpButton|MenuButton|CheckBox|RadioButton)$/.test(r.role)],
    ["文字", (r) => true],
  ];
  const n = new Map();
  for (const r of rows) {
    const k = kinds.find(([, f]) => f(r))[0];
    n.set(k, (n.get(k) ?? 0) + 1);
  }
  const parts = kinds.map(([k]) => k).filter((k) => n.get(k)).map((k) => `${k} ${n.get(k)} 个`);
  // 屏幕外前几个输入框、按钮叫什么（按树的顺序，同名的只写一次）：表单下半截的「提交」「备注」模型不用滚下去就知道有。
  const names = [];
  for (const r of rows) {
    if (names.length >= OFF_NAMES) break;
    if (!(kinds[0][1](r) || kinds[2][1](r))) continue;
    const name = String(r.name || r.placeholder || r.description || "").replace(/\s+/g, " ").trim();
    if (!name) continue;
    const short = Array.from(name).length > 16 ? `${Array.from(name).slice(0, 16).join("")}…` : name;
    if (!names.includes(short)) names.push(short);
  }
  return `…屏幕外（要滚动才看得到）还有 ${rows.length} 行：${parts.join("、")}${names.length ? `，其中有：${names.join("、")}` : ""}；按名字 find 照样找得到，要看就用 query 筛或往下滚`;
}
/** 屏幕外的汇总行最多写出这么多个输入框、按钮的名字。 */
const OFF_NAMES = 8;

/**
 * 树有这么多字以上才收起长列表（foldLists；约等于去掉位置字段后的字数，同 run.js BIG_TREE_CHARS）：
 * 12-21 测试版备忘录 282 条约 5 万字，平常的窗口几千字。
 */
export const FOLD_TREE_CHARS = 15000;

/** 树大概有多少字（不算位置这类字段）。 */
function treeChars(rows) {
  let n = 0;
  // 宿主自己拼的行（读不到树时只有窗口那一行）不一定每样都有
  for (const r of rows) n += String(r.role ?? "").length + String(r.name ?? "").length + String(r.description ?? "").length + (typeof r.value === "string" ? r.value.length : 0) + 8;
  return n;
}
/** 一层底下同一类的行有这么多个以上算长列表。 */
export const FOLD_MIN = 20;
/** 焦点、选中的行前后各留几行（哪怕在屏幕外）。 */
export const FOLD_NEAR = 2;

/**
 * 树太大时，长列表只收屏幕外的部分（定稿方案 §7「局部读」；驱动的 getState 只能整窗读，读本身少不了，只少交给模型的字）：
 * 一层底下同一类的行（列表的行、聊天消息、表格的格子）多到 FOLD_MIN 以上时，屏幕外的那些行连同底下的行都不列，
 * 在列表那里写一行有多少条在屏幕外、可以按名字用 query 找。屏幕上看得见的行、选中的行、焦点所在的行，
 * 以及它们前后各 FOLD_NEAR 行，一律照列（12-22 复审：不按开头几行收）。不知道在不在屏幕上（没带位置读）的不收。
 * 收起的行照样在树里：find、按名字点照样找得到，query 也照样筛得出来。
 * @param on - onScreen(rows) 的结果。
 * @returns {{ hide: Set<object>, notes: Map<object, { after: number, text: string }>, pin: Set<object> }} pin：在屏幕外也照列的行。
 */
export function foldLists(parsed, on, { min = FOLD_MIN, near = FOLD_NEAR } = {}) {
  const rows = parsed?.rows ?? [];
  const hide = new Set();
  const notes = new Map();
  const pin = new Set();
  if (!Array.isArray(on) || treeChars(rows) < FOLD_TREE_CHARS) return { hide, notes, pin };
  const hot = new Set();
  rows.forEach((r, i) => {
    if (!(r.flags?.has?.("focused") || r.flags?.has?.("selected"))) return;
    for (let j = i; j >= 0 && !hot.has(j); j = rows[j].parent) hot.add(j);
  });
  const kids = new Map();
  rows.forEach((r, i) => {
    if (r.parent < 0) return;
    if (!kids.has(r.parent)) kids.set(r.parent, []);
    kids.get(r.parent).push(i);
  });
  const ends = subtreeEnds(rows);
  for (const [i, list] of kids) {
    if (list.length < min || hide.has(rows[i])) continue;
    const roles = new Map();
    for (const k of list) roles.set(rows[k].role, (roles.get(rows[k].role) ?? 0) + 1);
    const [, n] = [...roles].sort((a, b) => b[1] - a[1])[0];
    if (n < min || n < list.length * 0.8) continue;
    // 照列的：屏幕上的（自己或底下有一行在屏幕上）、焦点和选中的，和它们前后 near 行
    const seen = list.map((k) => { for (let j = k; j < ends[k]; j += 1) if (on[j] !== false) return true; return false; });
    const keep = list.map((k, x) => seen[x] || hot.has(k));
    const wide = keep.map((_, x) => { for (let d = -near; d <= near; d += 1) if (list[x + d] !== undefined && hot.has(list[x + d])) return true; return keep[x]; });
    const folded = list.filter((_, x) => !wide[x]);
    if (!folded.length) continue;
    // 焦点、选中的行和它们前后几行在屏幕外的也照列（不进屏幕外的汇总）
    list.forEach((k, x) => { if (wide[x] && !seen[x]) for (let j = k; j < ends[k]; j += 1) pin.add(rows[j]); });
    for (const k of folded) for (let j = k; j < ends[k]; j += 1) hide.add(rows[j]);
    // 那句话写在列表开头那一行之后（收起的多半在前面：聊天往上翻，邮件往下翻）
    notes.set(rows[i], { after: i, text: `…这一栏共 ${list.length} 条，其中 ${folded.length} 条在屏幕外没列出；要找哪一条用 query 按名字筛，按名字 find、点照样找得到` });
  }
  return { hide, notes, pin };
}

/**
 * 紧凑的整棵树。query 给了就只留含这些词的行（空格分开，任一个命中）和它们的上一层，最多 maxLines 行。
 * screen：带位置读的树先列屏幕上看得见的行（按树的顺序），屏幕外的只给一行汇总（设计稿 2026-12-21 §2.1；没带位置的照旧）。
 * skip：不列的行（已经钉在最前面的弹层，lib/occlude.js topLayerText）。
 * @returns {{ text, shown, total, last, off }}
 */
export function compactTree(parsed, { query = "", maxLines = 400, screen = false, skip = null, fold = false } = {}) {
  const rows = parsed.rows;
  let keep = visibleRows(rows).filter((r) => !wrapper(r));
  if (skip?.size) keep = keep.filter((r) => !skip.has(r));
  // fold：树太大时长列表只收屏幕外的部分（foldLists）；筛 query 时不收（要找的就在列表里）；不知道在不在屏幕上的不收。
  let pin = null;
  if (fold && screen && !String(query).trim()) {
    const folded = foldLists(parsed, onScreen(rows));
    if (folded.hide.size) {
      keep = withNotes(rows, keep.filter((r) => !folded.hide.has(r)), folded.notes);
      pin = folded.pin;
    }
  }
  if (screen && !String(query).trim()) {
    const on = onScreen(rows);
    const at = new Map(rows.map((r, i) => [r, i]));
    const off = keep.filter((r) => on[at.get(r)] === false && !pin?.has(r));
    if (off.length) {
      const seen = keep.filter((r) => on[at.get(r)] !== false || pin?.has(r));
      const total = seen.length;
      const lines = seen.slice(0, maxLines).map(lineOf);
      if (total > maxLines) lines.push(`…屏幕上还有 ${total - maxLines} 行没列出；用 query 筛选`);
      lines.push(offSummary(off));
      if (parsed.truncated) lines.push("（窗口太大，树被截断了）");
      // last 同下：屏幕上的没列全时，列出的最后一行在树里排第几。
      return { text: lines.join("\n"), shown: Math.min(total, maxLines), total: keep.length, last: total > maxLines ? lastRow(rows, seen, maxLines) : null, off: off.length };
    }
  }
  const words = String(query).split(/\s+/).filter(Boolean).map(norm);
  if (words.length) {
    const hit = new Set();
    rows.forEach((r, i) => {
      // 悬停提示（色块只有「宝石蓝」这样的 help）和控件类型（query Slider）也算（12-17：query 蓝、Slider 都筛不出来）。
      const hay = norm(`${r.name} ${r.description} ${r.value ?? ""} ${r.placeholder} ${r.help ?? ""} ${r.looks ?? ""} ${shortRole(r)}`);
      if (words.some((w) => hay.includes(w))) {
        hit.add(i);
        if (r.parent >= 0) hit.add(r.parent);
      }
    });
    keep = rows.filter((r, i) => hit.has(i) && !hollow(r) && !wrapper(r));
  }
  const total = keep.length;
  const lines = keep.slice(0, maxLines).map(lineOf);
  if (total > maxLines) lines.push(`…还有 ${total - maxLines} 行没列出；用 query 筛选`);
  if (parsed.truncated) lines.push("（窗口太大，树被截断了）");
  // last：列出的最后一行在树里排第几（没列全时；排在它后面的行模型看不到）。
  return { text: lines.join("\n"), shown: Math.min(total, maxLines), total, last: total > maxLines ? lastRow(rows, keep, maxLines) : null, off: 0 };
}

/** 收起的长列表那句话（foldLists）当成一行插进要列的行里：它前面那一行收起前排在树里第几行之后。 */
function withNotes(rows, keep, notes) {
  if (!notes.size) return keep;
  const at = new Map(rows.map((r, i) => [r, i]));
  const pending = [...notes].map(([row, n]) => ({ after: n.after, line: { note: n.text, depth: row.depth + 1, parent: at.get(row) } })).sort((a, b) => a.after - b.after);
  const out = [];
  for (const r of keep) {
    while (pending.length && at.get(r) > pending[0].after) out.push(pending.shift().line);
    out.push(r);
  }
  for (const p of pending) out.push(p.line);
  return out;
}

/** 列出的前 n 行里最后一个真的行在树里排第几（收起长列表的那句话不算）。 */
function lastRow(rows, list, n) {
  for (let i = Math.min(n, list.length) - 1; i >= 0; i -= 1) if (!list[i].note) return rows.indexOf(list[i]);
  return -1;
}

/** 列出来的一行：收起长列表的那句话照它的层次缩进。 */
function lineOf(r) {
  return r.note ? `${" ".repeat(Math.min(r.depth, 12))}${r.note}` : compactLine(r);
}

/**
 * 两次观察之间的差异（按内容，不按 id：id 每次快照都可能变）。回 `- 行` / `+ 行`，不带缩进。
 * 只有一边有的内容算变化；内容一样、位置挪了不算。
 */
export function diffTrees(before, after, { maxLines = 60 } = {}) {
  const key = (r) => compactLine({ ...r, id: null }, false);
  const count = (rows) => {
    const m = new Map();
    for (const r of visibleRows(rows)) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
    return m;
  };
  const a = count(before.rows);
  const b = count(after.rows);
  const removed = [];
  const added = [];
  for (const [k, n] of a) for (let i = 0; i < n - (b.get(k) ?? 0); i += 1) removed.push(k);
  const addedRows = [];
  const seen = new Map();
  for (const r of visibleRows(after.rows)) {
    const k = key(r);
    seen.set(k, (seen.get(k) ?? 0) + 1);
    if (seen.get(k) > (a.get(k) ?? 0)) addedRows.push(r);
  }
  for (const r of addedRows) added.push(compactLine(r, false));
  const lines = [...removed.map((l) => "- " + l.replace(/^· /, "")), ...added.map((l) => "+ " + l)];
  const total = lines.length;
  return { text: lines.slice(0, maxLines).join("\n") + (total > maxLines ? `\n…还有 ${total - maxLines} 处变化` : ""), changed: total > 0, total };
}

/** 比较用的写法：去空格、标点、大小写，全角转半角。 */
export function norm(s) {
  return String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s​ …·•:：,，.。!！?？、;；'"“”‘’()（）\[\]【】<>《》]/g, "");
}

/** 整棵树里能看到的字（判断「界面上出现了某段文字」）。 */
export function treeText(parsed) {
  return parsed.rows.map((r) => `${r.name} ${r.description} ${r.value ?? ""} ${r.placeholder} ${r.help}`).join("\n");
}
