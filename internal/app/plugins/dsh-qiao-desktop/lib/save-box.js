/**
 * save-box.js — 认「没保存的内容怎么办」这种框（lib/run.js guardDiscard 点之前核对）。
 *
 * 只看确认框样子的小框（confirmShape），不看整个窗口的正文、编辑器里的字。认得宽、不求准：框里或按钮上有保存、更改、放弃、丢失这类字就算
 * （asksAbout），点了会不会真丢内容、用户是不是要这样，交给决策模型。问不到决策模型时只靠两样：名字本身就说明会丢的按钮（discards），
 * 和刚关窗口、退出引出来的框（run.js 记着）。
 */
import { shortRole } from "./tree.js";
import { dialogSig } from "./window.js";

const SAVE = new Set(["保存", "存储", "储存", "儲存", "保存更改", "保存修改", "存储更改", "保存并关闭", "保存并退出", "save", "save changes", "save and close"]);
/** 名字本身就说明会丢内容。这份名单是底线，不用补全：别的叫法由决策模型判断。 */
const DISCARD = new Set(["不保存", "不存储", "不储存", "不儲存", "不要保存", "不要存储", "全部不保存", "不保存并关闭", "不保存并退出", "放弃更改", "放弃修改", "放弃所有更改", "don't save", "don't save all", "discard changes", "discard all changes", "close without saving", "exit without saving"]);
const CANCEL = new Set(["取消", "继续编辑", "返回编辑", "cancel", "keep editing"]);
const BOX = /Sheet|Dialog|Alert/;

/** 按钮上的字：去掉省略号、快捷键标注（「不保存(N)」「Save (⌘S)」），大小写、引号写法算一样。 */
export function buttonLabel(name) {
  return String(name ?? "").replace(/\s*[（(](?:[A-Za-z]|[⌘⌥⌃⇧]+\S)[)）]/gu, "").replace(/[\s.…]+$/u, "").replace(/’/g, "'").replace(/\s+/g, " ").trim();
}
const lower = (name) => buttonLabel(name).toLowerCase();
export const rowLabel = (row) => String(row?.name ?? "").trim() || String(row?.description ?? "").trim() || String(row?.help ?? "").trim();
/** 认得出是「保存」「取消」：点了不丢内容。 */
export const cancels = (name) => CANCEL.has(lower(name));
export const keeps = (name) => SAVE.has(lower(name)) || cancels(name);
export const discards = (name) => DISCARD.has(lower(name));
/** 用户这一句只有按钮上那几个字：不删字、不猜意思，句尾的句号、感叹号不算。 */
export function saysLabel(said, name) {
  const tidy = (s) => String(s ?? "").replace(/’/g, "'").replace(/\s+/g, " ").trim().replace(/[。.!！]+$/u, "").toLowerCase();
  const want = tidy(buttonLabel(name));
  return want !== "" && tidy(said) === want;
}

const WORDS = /保存|存储|储存|儲存|存盘|更改|修改|改动|變更|放弃|放棄|丢失|丢弃|丢掉|遗失|遺失|保留|草稿|\b(?:un)?sav(?:e|ed|ing)\b|\bchanges?\b|\bdiscard\b|\blos[et]\b|\bkeep\b|\bdrafts?\b/iu;
const QUESTION = /[？?吗嗎]/u;
/** 引号里的是文件名、标题：不拿来认字。 */
const unquoted = (s) => String(s ?? "").replace(/“[^”]*”|"[^"]*"|「[^」]*」|『[^』]*』|《[^》]*》|‘[^’]*’|(?<![A-Za-z])'[^']*'(?![A-Za-z])/gu, " ");
const spoken = (b) => [b.text, ...b.buttons].map(unquoted).join(" ");
/** 框里、按钮上有保存、更改、放弃、丢失这类字。 */
export const wordy = (b) => WORDS.test(spoken(b));

/** 问句，说的是保留、更改：没有决策模型可问时也值得先问用户。 */
export const asksKeep = (b) => { const t = unquoted(b.text); return QUESTION.test(t) && /保留|更改|修改|改动|\bchanges\b|\bkeep\b/iu.test(t); };

export const isBox = (r) => BOX.test(shortRole(r)) || BOX.test(r?.role ?? "") || BOX.test(r?.subrole ?? "");
export const isButton = (r) => /Button/.test(r?.role ?? "") && !/RadioButton|PopUpButton|MenuButton/.test(r.role) && !/^AX(Close|Minimize|FullScreen|Zoom)Button$/.test(r.subrole ?? "");

const SHAPE_ROWS = 60;
/** 能写一段字的地方、网页、表格：里面是正文，不是在问话。 */
const CONTENT = /^AX(TextArea|WebArea|Table|Outline)$/;
/** 第 at 行当一个框看：`{ at, row, sig, text, buttons, rows }`。 */
export function boxAt(tree, at) {
  const rows = tree.rows;
  // 树按先后排：框里的行紧跟在它后面，碰到挂在它前面的那一行就完了。
  const inside = [];
  for (let i = at + 1; i < rows.length && rows[i].parent >= at; i += 1) inside.push(rows[i]);
  const text = [rows[at], ...inside.filter((r) => /StaticText|Heading/.test(r.role ?? ""))].flatMap((r) => [r.name, r.value, r.description]).filter((t) => typeof t === "string" && t.trim()).join(" ");
  return { at, row: rows[at], sig: dialogSig(rows[at]), text, buttons: inside.filter(isButton).map(rowLabel).filter(Boolean), rows: inside };
}
/** 里面有正文（编辑器、网页）的不是确认框。 */
export const hasContent = (b) => b.rows.some((r) => CONTENT.test(r.role));
/** 像个确认框：小、按钮不多、没有正文。带着位置选择的存储表单可以大。 */
export function confirmShape(b) {
  if (!b.buttons.length) return false;
  if (/Sheet/.test(b.row.role) && b.buttons.some(keeps) && b.rows.some((r) => /TextField/.test(r.role))) return true;
  const f = b.row.bounds;
  return b.rows.length <= SHAPE_ROWS && b.buttons.length <= 8 && b.text.length <= 600 && !hasContent(b) && !(f && f[2] * f[3] > 700 * 500);
}
/** 确认框，又说到保存、更改、丢失这类：点之前值得问一句。 */
export const asksAbout = (b) => confirmShape(b) && wordy(b);
/** 在问要不要丢：有明说会丢的按钮，或者是个问句（没有决策模型可问的地方用：cua）。 */
export const asksNow = (b) => asksAbout(b) && (b.buttons.some(discards) || QUESTION.test(unquoted(b.text)));
/** 按键会落在这个框上：焦点在它里面，或者它挡着窗口（表单、焦点所在的对话框窗口）。 */
export function takesKeys(tree, b, windowId) {
  const elsewhere = tree.focusedWindowId != null && windowId && String(tree.focusedWindowId) !== String(windowId);
  if (elsewhere) return false;
  return /Sheet/.test(b.row.role) || b.row.role === "AXWindow" || b.row.flags?.has("focused") || b.rows.some((r) => r.flags?.has("focused"));
}
/** 树里的对话框、表单。 */
export function boxesIn(tree) {
  return (tree?.rows ?? []).flatMap((r, i) => (isBox(r) ? [boxAt(tree, i)] : []));
}
/**
 * 网页自己画的弹层没有标成对话框：这一行外面最近的一小块（最多 25 行）里写着问句、说有没保存的改动、又有两个以上按钮，就当成框。
 * 状态栏上写着「未保存」的不是在问，不算。
 */
export function askingBlock(tree, row) {
  const rows = tree?.rows ?? [];
  let i = rows.indexOf(row);
  if (i < 0 && row?.id != null) i = rows.findIndex((r) => r.id === row.id && r.name === row.name);
  for (let p = i < 0 ? -1 : rows[i].parent, n = 0; p >= 0 && n < 4; p = rows[p].parent, n += 1) {
    if (/^AX(Window|WebArea|Application)$/.test(rows[p].role)) return null;
    const b = boxAt(tree, p);
    if (b.rows.length > 25) return null;
    if (b.buttons.length >= 2 && QUESTION.test(unquoted(b.text)) && asksAbout(b)) return b;
  }
  return null;
}
/** 读不出内容的窗口：除了窗口自己什么都没有。 */
export const hollow = (tree) => !(tree?.rows ?? []).some((r) => !/Window/.test(r.role) && (r.name || r.description || r.value));

/** 强制退出：直接结束应用，不问没保存的（「强制退出其他设备」不是）。按钮上的字（系统的强制退出面板、确认框），和按键（Mac ⌘⌥⇧Esc）。 */
export const forceName = (name) => /^(?:强制退出|強制結束|force quit)(?:\s*[“"「].*)?$/iu.test(buttonLabel(name));
export function forceKey(c, platform = "macos") {
  if (platform === "windows" || !/^esc(ape)?$/i.test(String(c?.key ?? ""))) return false;
  const has = (re) => (c.modifiers ?? []).some((m) => re.test(String(m)));
  return has(/^(cmd|command|meta)$/i) && has(/^(alt|option)$/i) && has(/^shift$/i);
}

/** 「文件」菜单里会丢掉没保存的改动的：还原到存过的样子、不保存就关。别的菜单里的「还原」是撤销、还原窗口大小，不算。 */
export function revertItem(path, row) {
  if (row?.ident === "revertDocumentToSaved:") return true;
  const [top, ...rest] = path.map((p) => buttonLabel(p));
  return /^(?:文件|檔案|file)$/iu.test(top ?? "") && rest.some((p) => /^(?:还原|複原|复原|還原|revert)|不(?:保存|存储|储存|儲存)|without saving/iu.test(p));
}

const BOX_LINE = /^\s*(?:-\s*)?(?:#\S+\s+|\[[^\]]*\]\s+)*(?:AX)?(?:(?:Sheet|Dialog|SystemDialog|Alert)\b|(?:Window|Group)\b[^"]*subrole=AX(?:System|Application|ApplicationAlert)?Dialog\b)/;
/** cua 结果的文字里（一行一个控件，里层的往右缩）有没有开着的这种框。 */
export function saveBoxInText(text) {
  const lines = String(text ?? "").split(/\n|\\n/);
  lines[0] = lines[0].replace(/^.*?"(?=\s*- )/, "");
  const indent = (s) => /^\s*/.exec(s)[0].length;
  return lines.some((line, i) => {
    if (!BOX_LINE.test(line)) return false;
    const inside = [];
    for (let j = i + 1; j < lines.length && indent(lines[j]) > indent(line); j += 1) inside.push(lines[j]);
    const rows = inside.map((s) => ({ role: `AX${/^\s*(?:-\s*)?(?:#\S+\s+|\[[^\]]*\]\s+)*(?:AX)?(\w+)/.exec(s)?.[1] ?? ""}`, name: /"((?:[^"\\]|\\[^"])*)\\?"/.exec(s)?.[1] ?? "" }));
    const of = (re) => rows.filter((r) => re.test(r.role)).map((r) => r.name).filter(Boolean);
    return asksNow({ row: { role: line.includes("Sheet") ? "AXSheet" : "AXGroup" }, rows, text: of(/StaticText|Heading/).join(" "), buttons: of(/^AXButton/).concat(rows.some((r) => /^AXButton/.test(r.role)) ? [] : [""]) }); // 截短了、没带按钮的也看
  });
}
