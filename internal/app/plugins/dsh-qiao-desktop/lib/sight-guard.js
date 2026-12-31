/**
 * 看屏的两道把关（设计稿 knowledge-base 2026-12-18-qiao-cua-vision-design.md §4.3）：
 *
 * 1. 密码框那一块读到的字不要：secretRects 从控件树里找出密码框的框，dropSecret 把落在里面的字去掉——
 *    整行大半在框里的整行去掉，只有几个字在框里的按每个字的框只去那几个字。去掉的字不进 #v 行、不进日志、不交给模型。
 * 2. 用读到的字判断控件露没露出来：visibleCheck 看控件框里读到的字和它的名字对不对得上——
 *    对上了 "shown"；框里读到了别的、明显压在它上面的字 "covered"（被弹层盖住了，不去点）；
 *    别的一律 "unknown"（照旧做，不能因为识字没读到就拦用户的操作）。
 *    obscuredClickPoint：dsh 报 WINDOW_OBSCURED 时能不能照读到的字的位置用真鼠标点。
 *
 * 位置：控件树的行是屏幕上的点 [x, y, w, h]；win 是窗口在屏幕上的位置 { x, y, width, height }；
 * 读到的字（lib/see.js sightItems）是窗口里的点；识字回包（cmd/qiao-see）是整窗截图的像素。
 *
 * 纯函数，不碰 dsh、不截图。
 */
import { findInSight, nearMisses, sightHas } from "./see.js";
import { norm } from "./tree.js";

/** 密码框四周再多去几点：框线、聚焦时的光圈上压着的字也算在框里。 */
export const SECRET_PAD = 2;
/** 一行字（一段字）和密码框重叠超过它自己面积的这一份：整行去掉。 */
export const SECRET_LINE_SHARE = 0.5;
/** 没有逐字的框、只能整行算的：和密码框重叠超过这一份就整行去掉（拆不开，宁可多去）。 */
export const SECRET_WHOLE_SHARE = 0.1;

const validBox = (b) => Array.isArray(b) && b.length === 4 && b.every((v) => Number.isFinite(v)) && b[2] > 0 && b[3] > 0;
const area = (b) => b[2] * b[3];
function overlap(a, b) {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? w * h : 0;
}
const share = (b, rects) => {
  const a = area(b);
  return a > 0 ? Math.max(0, ...rects.map((r) => overlap(b, r))) / a : 0;
};
const centreIn = (b, r, slack = 0) => {
  const cx = b[0] + b[2] / 2;
  const cy = b[1] + b[3] / 2;
  return cx >= r[0] - slack && cx <= r[0] + r[2] + slack && cy >= r[1] - slack && cy <= r[1] + r[3] + slack;
};
function union(boxes) {
  const bs = boxes.filter(Boolean);
  if (!bs.length) return null;
  const x0 = Math.min(...bs.map((b) => b[0]));
  const y0 = Math.min(...bs.map((b) => b[1]));
  const x1 = Math.max(...bs.map((b) => b[0] + b[2]));
  const y1 = Math.max(...bs.map((b) => b[1] + b[3]));
  return [x0, y0, x1 - x0, y1 - y0];
}

/**
 * 这一行是不是密码框。
 * - Mac：AXSecureTextField（网页里的密码框是 AXTextField + subrole AXSecureTextField），和 run.js fill 拦密码框同一条。
 * - Windows（UIA 的 IsPassword）：行上的 isPassword / IsPassword、flags 里的 password，或者角色名带 Password。
 *   现在 dsh-cua 的树文字里还没见过这个字段（lib/tree.js parseBody 也不留认不得的 key=值），这几种写法是推测。
 */
export function isSecretRow(row) {
  if (!row) return false;
  const role = String(row.role ?? "");
  const sub = String(row.subrole ?? "");
  if (/SecureTextField/.test(role) || /Secure/.test(sub)) return true;
  if (row.isPassword === true || row.IsPassword === true || row.isPassword === "true" || row.IsPassword === "true") return true;
  if (row.flags instanceof Set && (row.flags.has("password") || row.flags.has("isPassword"))) return true;
  return /Password/i.test(role) || /Password/i.test(sub);
}

/**
 * 控件树里密码框的框（窗口里的点，四周各多 SECRET_PAD 点）。没位置的密码框没法圈，不在里面。
 * @param rows - 控件树的行（parseTree 的 rows，bounds 是屏幕上的点 [x, y, w, h]）。
 * @param win - 窗口在屏幕上的位置；不给按 0,0。
 * @returns `[[x, y, w, h], …]`
 */
export function secretRects(rows, win) {
  const ox = win?.x ?? 0;
  const oy = win?.y ?? 0;
  const out = [];
  for (const r of rows ?? []) {
    if (!isSecretRow(r) || !validBox(r.bounds)) continue;
    const [x, y, w, h] = r.bounds;
    out.push([x - ox - SECRET_PAD, y - oy - SECRET_PAD, w + 2 * SECRET_PAD, h + 2 * SECRET_PAD]);
  }
  return out;
}

/**
 * 把落在密码框里的字去掉。两种都认：
 * - 识字回包 `{ w, h, lines: [{ t, c, b, ch }] }`（整窗截图的像素）：ppp 是每个窗口点几个像素，把框换成像素再比；
 *   回一个新的回包（lines 换了，别的字段照旧）。在框里的字换成空格、框换成 null（sightItems 照空格拆段），
 *   b 按剩下的字重算。
 * - 读到的字 `[{ text, box, chars: [{ c, box|null }] }]`（sightItems 的结果，窗口里的点）：ppp 不用；
 *   一段里中间的几个字去掉时拆成前后两段。
 * 规则：整行（整段）和密码框重叠超过一半，整行去掉；不然按逐字的框，中心落在框里的字去掉；
 * 没有逐字的框（拆不开）的，重叠超过一成就整行去掉。没有密码框原样回（同一个对象）。
 */
export function dropSecret(input, rects, ppp = 1) {
  if (!rects?.length || !input) return input;
  if (Array.isArray(input)) return dropFromItems(input, rects);
  if (!Array.isArray(input.lines)) return input;
  const k = ppp > 0 ? ppp : 1;
  const px = rects.map((r) => r.map((v) => v * k));
  return { ...input, lines: dropFromLines(input.lines, px) };
}

function dropFromLines(lines, rects) {
  const out = [];
  for (const line of lines) {
    const b = line?.b;
    if (!validBox(b)) {
      out.push(line);
      continue;
    }
    const s = share(b, rects);
    if (s > SECRET_LINE_SHARE) continue;
    if (s === 0) {
      out.push(line);
      continue;
    }
    const t = Array.from(String(line.t ?? ""));
    const ch = Array.isArray(line.ch) && line.ch.length === t.length && t.every((c, i) => /\s/.test(c) || validBox(line.ch[i])) ? line.ch : null;
    if (!ch) {
      if (s > SECRET_WHOLE_SHARE) continue;
      out.push(line);
      continue;
    }
    let cut = 0;
    const t2 = [];
    const ch2 = [];
    t.forEach((c, i) => {
      if (!/\s/.test(c) && rects.some((r) => centreIn(ch[i], r))) {
        cut += 1;
        t2.push(" ");
        ch2.push(null);
      } else {
        t2.push(c);
        ch2.push(/\s/.test(c) ? null : ch[i]);
      }
    });
    if (!cut) {
      out.push(line);
      continue;
    }
    const nb = union(ch2);
    if (!nb || !norm(t2.join(""))) continue;
    out.push({ ...line, t: t2.join(""), b: nb, ch: ch2 });
  }
  return out;
}

function dropFromItems(items, rects) {
  const out = [];
  for (const it of items) {
    if (!validBox(it?.box)) {
      out.push(it);
      continue;
    }
    const s = share(it.box, rects);
    if (s > SECRET_LINE_SHARE) continue;
    if (s === 0) {
      out.push(it);
      continue;
    }
    const chars = Array.isArray(it.chars) ? it.chars : [];
    // 只有一个「字」却是好几个字（没有逐字的框，整段一个框）：拆不开。
    const whole = !chars.length || chars.some((x) => x?.box && Array.from(String(x.c ?? "")).length > 1);
    if (whole) {
      if (s > SECRET_WHOLE_SHARE) continue;
      out.push(it);
      continue;
    }
    const hidden = chars.map((x) => Boolean(x?.box) && rects.some((r) => centreIn(x.box, r)));
    if (!hidden.some(Boolean)) {
      out.push(it);
      continue;
    }
    // 按去掉的字拆成几段；每段去掉两头的空格。
    const runs = [];
    let cur = [];
    chars.forEach((x, i) => {
      if (hidden[i]) {
        if (cur.length) runs.push(cur);
        cur = [];
      } else cur.push(x);
    });
    if (cur.length) runs.push(cur);
    let first = true;
    for (const run of runs) {
      while (run.length && !run[0].box) run.shift();
      while (run.length && !run[run.length - 1].box) run.pop();
      const text = run.map((x) => x.c).join("").replace(/\s+/g, " ").trim();
      const box = union(run.map((x) => x.box));
      if (!box || !norm(text)) continue;
      const piece = { ...it, text, box, chars: run };
      // 后面几段和前一段之间隔着去掉的字，不是「只隔着空隙」：不让 numbered 把它们合回一句。
      if (!first) delete piece.cut;
      out.push(piece);
      first = false;
    }
  }
  return out;
}

/** 本身是一大片、名字不画在框里的控件：窗口、分组、滚动区、网页区、表格列表、图片。只看框里的字下不了结论。 */
const NO_LABEL = /^(AX)?(Window|Group|ScrollArea|ScrollBar|WebArea|SplitGroup|SplitGroupSplitter|Splitter|Unknown|GenericElement|LayoutArea|Section|Image|Table|List|Outline|Browser|TabGroup|Toolbar|Application|Pane|Document|Custom|Tree|DataGrid)$/;
/** 只看一格、一个按钮这种小控件：大块（多半是容器）不比，同 run.js 按位置点的「小块」。 */
const SMALL_H = 80;
const SMALL_AREA = 0.25;

/** 盖住的字至少要盖住控件这么大一份（不盖住中心时）。 */
export const COVER_SHARE = 0.6;
/** 控件至少比盖上去的那行字高这么多倍，才按字判断盖没盖住。 */
export const COVER_TALLER = 1.5;

const namesOf = (row) => [row.name, row.description, typeof row.value === "string" ? row.value : "", row.placeholder, row.help].filter((s) => s && norm(s));

/**
 * 控件框里读到的字和它的名字（名字、描述、值、占位、悬停提示，任一个）对不对得上。
 * 对得上按 lib/see.js findInSight（整段一样，或同一行挨着的几段连起来一样），和按名字看屏找目标同一个标准。
 * @returns `{ state: "shown" | "covered" | "unknown", box? }`；shown 时 box 是对上的那段字（窗口里的点）。
 */
export function visibleHit(row, items, win) {
  const unknown = { state: "unknown" };
  if (!row || !validBox(row.bounds)) return unknown;
  const names = namesOf(row);
  if (!names.length) return unknown;
  // 名字只来自悬停提示（网页里 title 写的名字：色块、图标按钮）：块上本来不画字，框里读到的字不是它的。
  const help = row.help && norm(row.help);
  if (help && names.every((n) => norm(n) === help)) return unknown;
  if (NO_LABEL.test(String(row.role ?? ""))) return unknown;
  const ox = win?.x ?? 0;
  const oy = win?.y ?? 0;
  const box = [row.bounds[0] - ox, row.bounds[1] - oy, row.bounds[2], row.bounds[3]];
  if (win?.width > 0 && win?.height > 0) {
    // 整个在窗口外（滚出了可见区）：截图里本来就没有它，字说明不了什么；按钮点（不动鼠标）照样点得到，照旧。
    if (!overlap(box, [0, 0, win.width, win.height])) return unknown;
    if (box[3] > SMALL_H || area(box) > SMALL_AREA * win.width * win.height) return unknown;
  } else if (box[3] > SMALL_H) return unknown;
  const inside = (items ?? []).filter((it) => validBox(it?.box) && centreIn(it.box, box, 2));
  if (!inside.length) return unknown;
  for (const n of names) {
    const hits = findInSight(inside, n);
    if (hits.length) return { state: "shown", box: hits[0].box };
  }
  // 沾上一点就不下结论：名字只露出一截（「很长的文件名…」）、读错一两个字、字被拆成了几段。
  const related = names.some((n) => sightHas(inside, n) || nearMisses(inside, n, 1).length)
    || inside.some((it) => {
      const t = norm(it.text);
      return Array.from(t).length >= 2 && names.some((n) => norm(n).includes(t));
    });
  if (related) return unknown;
  // 盖住的证据要硬：两个字以上、和名字毫不相干的一段字，
  // - 盖住控件的中心，或者盖住控件一大半（只擦到边的不算：12-20 日常基准，缩小的页面上一排 22 点的色块，
  //   旁边读成「OO」的一段擦到块的框、伸出框外，四个露着的色块全判成了被盖住）；
  // - 控件比这行字高出一截（块比一行字还矮、差不多高的，名字多半不是画在上面的，字是旁边的）；
  // - 又伸出了框外：是压在它上面的别的东西（弹层、菜单、提示条上的字）。整段都在框里的（控件自己画的字和树里的名字
  //   不一样：图标按钮的角标、名字是英文标识、显示的是中文）不算。
  const [cx, cy] = [box[0] + box[2] / 2, box[1] + box[3] / 2];
  const over = inside.some((it) => {
    if (Array.from(norm(it.text)).length < 2) return false;
    const [x, y, w, h] = it.box;
    if (box[3] < COVER_TALLER * h) return false;
    const onCentre = cx >= x && cx <= x + w && cy >= y && cy <= y + h;
    if (!onCentre && overlap(it.box, box) < COVER_SHARE * area(box)) return false;
    const outX = Math.max(0, box[0] - x) + Math.max(0, x + w - (box[0] + box[2]));
    const outY = Math.max(0, box[1] - y) + Math.max(0, y + h - (box[1] + box[3]));
    return outX >= Math.max(4, 0.25 * w) || outY >= 0.5 * h;
  });
  return over ? { state: "covered" } : unknown;
}

/**
 * 控件露没露出来："shown"（框里读到了它的名字）、"covered"（框里读到了压在它上面的别的字）、"unknown"（下不了结论）。
 * 只有 covered 算看不见、不去点；unknown 一律照旧。
 * 注意：看屏截的是这个窗口自己（cmd/qiao-see 按窗口号截，别的窗口挡着也截得到它），所以 covered 只说得出
 * 窗口自己里面的弹层、菜单盖住了它；别的程序的窗口挡在上面，这里看不出来。
 */
export function visibleCheck(row, items, win) {
  return visibleHit(row, items, win).state;
}

/**
 * dsh 报 WINDOW_OBSCURED（真鼠标要点的地方被别的窗口挡着）时，能不能直接用真鼠标点读到的那段字的位置。
 * 要 visibleCheck 是 shown，而且读到的字来自屏幕上实际显示的画面（source: "screen"）：按窗口号截的图里，
 * 别的窗口挡着也照样有这个控件的字，拿它当「露着」的证据会让真鼠标点到挡在上面的那个窗口上。
 * @returns 屏幕上的点 `{ x, y }`（对上的那段字的中心）；不行回 null。
 */
export function obscuredClickPoint(row, items, win, { source = "window" } = {}) {
  if (source !== "screen") return null;
  const hit = visibleHit(row, items, win);
  if (hit.state !== "shown" || !hit.box) return null;
  return { x: (win?.x ?? 0) + hit.box[0] + hit.box[2] / 2, y: (win?.y ?? 0) + hit.box[1] + hit.box[3] / 2 };
}
