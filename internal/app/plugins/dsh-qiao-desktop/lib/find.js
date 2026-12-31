/**
 * 按意思找控件（用户 12-17：决策模型帮 AI 找东西，不只画画）。
 *
 * find / click 按名字字面对不上、或者对上好几个分不清时，问决策模型「要找的是哪一个」：每个候选控件写上
 * 它自己的样子、宿主算出的上下文（所在区域的标题、所在行 / 项的文字和第几个、所在列表或工具栏）和它在截图里
 * 的位置，再附上窗口截图。置信度够才用，不够就照旧报错交回模型（错的方向是安全的：拿不准答「没有」）。
 * 实验（spec 附三，50 题）：截图 + 位置 48 题对，约 0.5 秒；只给文字 42 题对，错的全是答「没有」。
 * 纯函数：组问题、读回答；截图和请求由 run.js 做。
 */
import { compactLine, shortRole } from "./tree.js";

/**
 * 置信度低于这个不点。12-18 组合实测（spec 视觉引擎 §10.2，先看屏再问它）：目标是画出来的、树里没有时，它会在树里硬挑一个像的，
 * 挑错时置信度 0.55～0.99、挑对时大多 0.9 以上。门槛 0.5 → 0.8：点错 14 → 9（剩下 6 个是题目本身分不清，三个一样的「申请退款」这类），
 * 点对 174 → 167。少点的那几个交回模型时写上猜的是哪个（FIND_GUESS），看截图一眼就能点。
 */
export const FIND_MIN = 0.8;
/** 不到 FIND_MIN、但不低于这个：不点，交回时写上猜的是哪一个、把握多少（主循环带截图，模型自己确认）。 */
export const FIND_GUESS = 0.5;
/**
 * 选中的是只有图标的按钮时的门槛（12-17 速写板：七支笔长得像，猜错的置信度 0.43～0.59，猜对的 0.45～0.79）。
 * 比 FIND_MIN 低是有意的：那次看的是放大的图标条，猜错的都不到 0.6；按 0.8 算，猜对的图标几乎都不点了。
 */
export const FIND_ICON_MIN = 0.7;
/** 决策模型一题最多 255 个选项，留出「没有」。 */
const MAX_OPTIONS = 250;
const SKIP = /^(WebArea|Window|ScrollArea|ScrollBar|MenuBar|MenuBarItem|Application|SplitGroup|Splitter|LayoutArea|Unknown)$/;
const CONTAINER = /^(List|Toolbar|TabGroup|Outline|Table|Group|RadioGroup)$/;

const labelOf = (row) => row.name || row.description || row.help || "";
const textOf = (row) => (shortRole(row) === "StaticText" ? (typeof row.value === "string" ? row.value : "") || row.name || "" : "");

/**
 * @param parsed - 带位置读的树（parseTree，rows 有 bounds 更好）。
 * @param want - 要找的东西（模型写的名字）。
 * @param opts.asked - 用户这一轮的话（同名的几个靠它分：「第二个订单的退款」）。
 * @param opts.win - 窗口在屏幕上的位置 `{x, y, width, height}`；opts.image - 截图的 `{width, height}`。两个都有才写位置。
 * @param opts.crop - 截图只是窗口里放大的一块时，这一块在屏幕上的位置 `{x, y, width, height}`（点）；image 是放大图的大小。
 * @returns `{ state, questions, options: Map<"#id", row> } | null`（没有候选）。
 */
export function findQuestion(parsed, want, { win, image, crop = null, app = "", asked = "" } = {}) {
  const rows = parsed.rows;
  const kids = rows.map(() => []);
  rows.forEach((r, i) => { if (r.parent >= 0) kids[r.parent].push(i); });
  const texts = (i, out = []) => {
    const t = textOf(rows[i]);
    if (t) out.push(t);
    for (const k of kids[i]) if (out.length < 12) texts(k, out);
    return out;
  };
  const context = (i) => {
    const out = [];
    for (let cur = i, hops = 0; rows[cur].parent >= 0 && hops < 12; cur = rows[cur].parent, hops += 1) {
      const p = rows[cur].parent;
      const sibs = kids[p];
      if (!out.some((x) => x.startsWith("区域"))) {
        const head = sibs.slice(0, sibs.indexOf(cur)).reverse().find((s) => shortRole(rows[s]) === "Heading");
        if (head !== undefined) out.push(`区域「${(labelOf(rows[head]) || texts(head).join(" ")).slice(0, 30)}」`);
      }
      const pr = shortRole(rows[p]);
      const listed = pr === "Row" || ((pr === "Group" || pr === "Cell") && /^(List|Outline|Table)$/.test(shortRole(rows[rows[p].parent] ?? {})));
      if (listed && !out.some((x) => x.startsWith("所在"))) {
        const same = rows[p].parent >= 0 ? kids[rows[p].parent].filter((s) => shortRole(rows[s]) === pr) : [p];
        const word = pr === "Row" ? "行" : "项";
        out.push(`所在${word}「${texts(p).join(" ").slice(0, 40)}」（第 ${same.indexOf(p) + 1} ${word}）`);
      }
      const nm = labelOf(rows[p]);
      if (CONTAINER.test(pr) && nm && !out.some((x) => x.includes(nm))) out.push(`在「${nm.slice(0, 20)}」里`);
    }
    return out.join("，");
  };
  const frame = crop ?? win;
  const sx = frame && image && frame.width > 0 ? image.width / frame.width : 0;
  const sy = frame && image && frame.height > 0 ? image.height / frame.height : 0;
  const place = (b) => {
    if (!sx || !sy || !b) return "";
    if (crop && (b[0] + b[2] <= crop.x || b[0] >= crop.x + crop.width || b[1] + b[3] <= crop.y || b[1] >= crop.y + crop.height)) return "；不在截图里（截图只放大了窗口的一块）";
    const x = Math.round((b[0] - frame.x) * sx), y = Math.round((b[1] - frame.y) * sy);
    return `；在截图 x=${x},y=${y},宽${Math.round(b[2] * sx)},高${Math.round(b[3] * sy)}`;
  };
  const visible = (r) => !r.bounds || !win || (r.bounds[2] > 0 && r.bounds[3] > 0
    && r.bounds[0] + r.bounds[2] > win.x && r.bounds[0] < win.x + win.width && r.bounds[1] + r.bounds[3] > win.y && r.bounds[1] < win.y + win.height);
  let picked = rows.map((r, i) => i).filter((i) => rows[i].id !== null && !SKIP.test(shortRole(rows[i])) && visible(rows[i]));
  // 太多：先丢掉纯文字行（它外面的按钮、行还在），还多就截断。
  if (picked.length > MAX_OPTIONS) picked = picked.filter((i) => shortRole(rows[i]) !== "StaticText");
  picked = picked.slice(0, MAX_OPTIONS);
  if (!picked.length) return null;
  const options = new Map();
  const criteria = {};
  for (const i of picked) {
    const r = rows[i];
    const c = context(i);
    criteria[`#${r.id}`] = `${compactLine(r, false).replace(/^#\d+\s*/, "")}${c ? `；${c}` : ""}${place(r.bounds)}`;
    options.set(`#${r.id}`, r);
  }
  criteria.other = "界面上没有要找的东西";
  const how = !sx ? "" : crop
    ? "截图是窗口里放大了的一块（工具栏、图标那一片）；在这块里的选项写了它在截图里的位置（像素，左上角为原点），对照截图看它长什么样（只有图标没名字的按钮看图标）。"
    : "每个选项写了它在截图里的位置（像素，左上角为原点），对照截图看它长什么样（只有图标没名字的按钮看图标）。";
  return {
    state: { task: `电脑操作 Agent 要在这个窗口里找「${want}」，好去点它或操作它。`, app, ...(asked ? { user_request: asked } : {}) },
    questions: { target: { type: "choice", instructions: `「${want}」是哪一个控件？选它的编号。说法可能和控件的名字不一样（近义词、只说用途）；同名的看所在区域、所在行${asked ? "，并对照 user_request 里用户的原话" : ""}。${how}界面上确实没有就选 other。`, criteria } },
    options,
  };
}
