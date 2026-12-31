/**
 * 网页里盖在控件上面的弹层（设计稿 knowledge-base 2026-12-18-qiao-cua-vision-design.md §4.3：树里有、像素上没露出来的不去点）。
 *
 * 12-21 真机：网页弹出登录层盖住整页，控件树里搜索框、搜索按钮都还在，click / type / click 三步都报 ✓，页面没动。
 * 网页的弹层在控件树里多半不是一个「对话框」：遮罩是没内容的 div（树里没有），弹层里的标题、输入框、按钮直接排在页面
 * 正文后面。所以按结构认：
 *
 * - 弹层（overlaysIn）：网页区里写明是对话框的（subrole 是对话框一类）；或者一块叠在它前面兄弟节点上面的内容
 *   （排在后面、框和前面的兄弟重叠——正常排版里兄弟不重叠，叠上去的是浮层），整块在网页可见区里（随页面滚动的正文
 *   会伸出可见区，固定在可见区里的才是浮层），里面有字或按钮。同一层里挨着的几块叠上去的算一块。
 * - 挡没挡住某个控件（coverOf）：只认结构上确定的层——写明是对话框的，或者几乎盖满可见区、有一层空遮罩的——它的框盖住控件中心
 *   才算挡住。别的层（没有遮罩的叠层、居中的大块）不拦，新出现时只报给模型（newOverlays）。不看像素明暗
 *   （12-21 第五次复审：和亮度基准比的路在滚动、轮播、倒计时、单页应用换视图、视频上一再误判，整条拿掉）。
 *
 * 纯函数：读树、问决策模型由 run.js 做。位置：控件树的行是屏幕上的点 [x, y, w, h]。
 */
import { norm, textOf } from "./tree.js";

const DIALOG_SUB = /^AX(ApplicationDialog|ApplicationAlertDialog|Dialog|SystemDialog)$/;
const DIALOG_ROLE = /^AX(Sheet|Dialog)$/;
/** 控件树里标明了是弹框的那一行（系统的、网页做的都算）。 */
export const isDialogRow = (r) => DIALOG_SUB.test(r.subrole ?? "") || DIALOG_ROLE.test(r.role);
const PRESSABLE = /^AX(Button|Link|MenuItem|MenuButton|PopUpButton|RadioButton|CheckBox)$/;
/** 和前面的兄弟重叠多少算叠上去（按自己面积算）：只擦到一点边的（阴影、负边距）不算。 */
export const LAYER_SHARE = 0.25;
/** 一层里最多和前面多少个看得见的兄弟比（正常排版里只有挨着的会碰到）。 */
const SIBLINGS_MAX = 200;
/** 弹层可以比可见区多出这么几点（边框、阴影）。 */
const SLACK = 2;

const valid = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) && b[2] > 0 && b[3] > 0;
/**
 * 真的摆在屏幕上的框：浏览器把屏幕外的元素压成宽或高 1 点、贴在可见区边上（12-21 阶段 0：一棵树里六成多的行是这样），
 * 当成屏幕外。
 */
const placed = (b) => valid(b) && b[2] > 1 && b[3] > 1;
const area = (b) => b[2] * b[3];
function clip(b, v) {
  const x0 = Math.max(b[0], v[0]);
  const y0 = Math.max(b[1], v[1]);
  const x1 = Math.min(b[0] + b[2], v[0] + v[2]);
  const y1 = Math.min(b[1] + b[3], v[1] + v[3]);
  return x1 > x0 && y1 > y0 ? [x0, y0, x1 - x0, y1 - y0] : null;
}
function overlap(a, b) {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  return w > 0 && h > 0 ? w * h : 0;
}
const inside = (b, outer, s = SLACK) => b[0] >= outer[0] - s && b[1] >= outer[1] - s && b[0] + b[2] <= outer[0] + outer[2] + s && b[1] + b[3] <= outer[1] + outer[3] + s;
const hits = (b, [x, y]) => x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3];
function union(boxes) {
  const bs = boxes.filter(valid);
  if (!bs.length) return null;
  const x0 = Math.min(...bs.map((b) => b[0]));
  const y0 = Math.min(...bs.map((b) => b[1]));
  const x1 = Math.max(...bs.map((b) => b[0] + b[2]));
  const y1 = Math.max(...bs.map((b) => b[1] + b[3]));
  return [x0, y0, x1 - x0, y1 - y0];
}

/** 每一行的子树到哪一行为止（不含）：整棵树一次算好、按 rows 缓存（12k 行的树逐行往后找是平方级）。 */
const ENDS = new WeakMap();
function endsOf(rows) {
  let e = ENDS.get(rows);
  if (e) return e;
  e = new Int32Array(rows.length);
  const stack = [];
  for (let i = 0; i < rows.length; i += 1) {
    while (stack.length && rows[stack[stack.length - 1]].depth >= rows[i].depth) e[stack.pop()] = i;
    stack.push(i);
  }
  while (stack.length) e[stack.pop()] = rows.length;
  ENDS.set(rows, e);
  return e;
}
const end = (rows, i) => endsOf(rows)[i];

/** 行 i 所在的网页区（AXWebArea）的下标；不在网页里回 -1。 */
export function webAreaOf(rows, i) {
  for (let p = rows[i]?.parent ?? -1; p >= 0; p = rows[p].parent) if (rows[p].role === "AXWebArea") return p;
  return -1;
}

/**
 * 网页区 w 在屏幕上看得见的那一块：网页区的框是整页（长页面比窗口高得多），和外面那层滚动区（没有就是窗口）取重叠。
 */
export function viewOf(rows, w) {
  let b = rows[w]?.bounds;
  if (!valid(b)) return null;
  for (let p = rows[w].parent; p >= 0; p = rows[p].parent) {
    const pb = rows[p].bounds;
    if (!/^AX(ScrollArea|Window)$/.test(rows[p].role) || !valid(pb)) continue;
    const x0 = Math.max(b[0], pb[0]);
    const y0 = Math.max(b[1], pb[1]);
    const x1 = Math.min(b[0] + b[2], pb[0] + pb[2]);
    const y1 = Math.min(b[1] + b[3], pb[1] + pb[3]);
    if (x1 > x0 && y1 > y0) b = [x0, y0, x1 - x0, y1 - y0];
    break;
  }
  return b;
}

/** 一块（几棵子树）的框：有框的行并起来。 */
function chunkBox(rows, roots) {
  const boxes = [];
  for (const r of roots) for (let j = r; j < end(rows, r); j += 1) if (placed(rows[j].bounds)) boxes.push(rows[j].bounds);
  return union(boxes);
}

/** 写明是对话框的那一块，自己的框在可见区里横、竖各至少露出这么大一份（比可见区大的按可见区算），才算真摆在页面上（shownDialog）。 */
export const SHOWN_SHARE = 0.5;
/** 自己的框宽或高不到这么多点：压扁的外壳（零高的外壳、折起来的面板、细条），要看里面的内容摆在哪儿。 */
const FLAT = 40;
/** 对话框里自己会滚动的那几类容器：里面滚出去的行在框外是正常的，不拿来判对话框摆没摆出来。 */
const SCROLLER = /^AX(ScrollArea|List|Table|Outline|Browser)$/;
const hasBox = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite);
/** 横、竖两个方向各露出 SHOWN_SHARE 以上（比可见区还长的那一边按可见区算）：分开看，不按面积（比可见区高的长弹窗面积只露一半也是摆出来了）。 */
const shownEnough = (b, seen, view) => Boolean(seen) && seen[2] >= SHOWN_SHARE * Math.min(b[2], view[2]) && seen[3] >= SHOWN_SHARE * Math.min(b[3], view[3]);

/**
 * 写明是对话框的那一行（下标 k）是不是真摆在网页可见区里，只看结构（12-21 真机：网页顶栏折起来的产品面板一直带着对话框角色挂在树里，
 * 自己的框只剩一条，里面的按钮报着窗口外、顶栏上的位置，被当成盖在页面上的弹层，页面上的点击全被拦下）：
 * - 自己的框不扁（宽、高都有 FLAT 以上）：横、竖各露出 SHOWN_SHARE 以上就算（挪到窗口外、只露出一条边的抽屉不算）；
 *   里面的行在不在框里不管（长表单、中间一段自己在滚的偏好中心，大半内容在框外是正常的）。
 * - 自己的框是零大小、压扁的：里面有位置的字和按钮（自己会滚动的列表里的不算）大多落在它露出来的那一块里，就是一条真摆着的细条；
 *   不然看内容本身摆在哪儿——并起来居中、够大（centredBig：零高外壳里居中的确认框）算，贴着可见区边的（折起来的顶栏面板、侧边）不算。
 * 回 false：不算弹层；回判盖没盖住用的那一块（露在可见区里的框，或居中的内容）；没带位置读（自己没有框）或不知道可见区回 null，照旧。
 * 透明度、点击穿透这类控件树里看不到，不管。
 */
function shownDialog(rows, k, view) {
  const b = rows[k]?.bounds;
  if (!hasBox(b)) return null;
  if (!valid(view)) return null;
  const seen = valid(b) ? clip(b, view) : null;
  if (b[2] >= FLAT && b[3] >= FLAT) return shownEnough(b, seen, view) ? seen : false;
  const boxes = [];
  let shown = 0;
  const e = end(rows, k);
  for (let j = k + 1; j < e; j += 1) {
    const r = rows[j];
    if (SCROLLER.test(r.role)) {
      j = end(rows, j) - 1;
      continue;
    }
    if (!placed(r.bounds)) continue;
    if (!((r.id !== null && PRESSABLE.test(r.role)) || Array.from(norm(textOf(r))).length >= 2)) continue;
    boxes.push(r.bounds);
    if (placed(b) && seen && inside(r.bounds, seen)) shown += 1;
  }
  // 一条真摆着的细条（提示条）：自己露得够，里面的内容大多就在它里面。
  if (placed(b) && shownEnough(b, seen, view) && boxes.length && shown >= SHOWN_SHARE * boxes.length) return seen;
  const u = union(boxes);
  const inView = u && clip(u, view);
  return inView && centredBig({ box: inView, content: inView }, view) ? inView : false;
}

/** 盖住可见区这么大一份（含）以上、排在网页后半段、子树不到网页一半的容器：直接算弹层（12-21 阶段 0：6 棵真树只命中两个真弹层）。 */
export const FULL_SHARE = 0.9;

/**
 * 网页区 w 里几乎盖满可见区的那一层（遮罩、弹层的外壳）：排在网页后半段、子树不到网页一半、和可见区重叠 ≥ FULL_SHARE。
 * 正文的大容器（子树大、排在前面）不算；还要盖着它前面已经摆在可见区里的内容（真叠上去了：只是接在顶栏下面的正文不算）。
 * 取最外面那个。inner 是里面真正的内容那一块（比可见区小的行并起来），认新层（newOverlays）按它。
 */
function fullLayers(rows, w, view) {
  if (!valid(view)) return [];
  const e = end(rows, w);
  const total = e - w;
  const out = [];
  const big = FULL_SHARE * area(view);
  // 前半段不可能（要排在网页后半段），直接从中间找起。
  for (let j = w + Math.ceil(total / 2); j < e; j += 1) {
    const r = rows[j];
    // 套着的网页区（iframe）是它自己的那一份，不在这里找。
    if (r.role === "AXWebArea") {
      j = end(rows, j) - 1;
      continue;
    }
    if (!placed(r.bounds) || area(r.bounds) < big || end(rows, j) - j >= 0.5 * total) continue;
    const seen = clip(r.bounds, view);
    if (!seen || area(seen) < big || !hasContent(rows, [j]) || !coversEarlier(rows, w, j, seen, view)) continue;
    const inner = [];
    let dialog = false;
    // 空遮罩也可能是外壳紧挨在前面的兄弟（遮罩和外壳平级，对话框角色不在外壳上：第五次复审低 1）。
    const prev = prevSibling(rows, j);
    let masked = prev >= 0 && maskRow(rows, prev, view);
    const ej = end(rows, j);
    for (let k = j; k < ej; k += 1) {
      const b = rows[k].bounds;
      if (isDialogRow(rows[k])) dialog = true;
      if (k > j && !masked && maskRow(rows, k, view)) masked = true;
      if (placed(b) && area(b) < FULL_SHARE * area(view)) inner.push(b);
    }
    const ov = { roots: [j], boxes: [seen], box: seen, inner: union(inner), dialog, full: true, masked: false };
    // 只靠遮罩认定的：还得是遮罩上面一块居中的内容、像登录框提示框（有能填的框或像关掉它的按钮）。
    // 深色首屏的空背景、播放器的空点击层、地图的空手势层、整页空水印都是盖满的空分组，不算（第六次复审高 1）。
    const centred = masked && centredInner(ov, view);
    ov.masked = centred && formLike(rows, ov);
    // 有遮罩、内容居中，只是不像登录框提示框的：不拦不钉，「点了没变化」时提一句（veiled，第七次复审）。
    ov.veiled = centred && !ov.masked;
    out.push(ov);
    j = end(rows, j) - 1;
  }
  return out;
}

/** 行 j 紧挨在前面的兄弟（同一个上级），没有回 -1。 */
function prevSibling(rows, j) {
  const p = rows[j]?.parent;
  if (!(p >= 0)) return -1;
  let prev = -1;
  for (let k = p + 1; k < j; k = end(rows, k)) prev = k;
  return prev;
}

/**
 * 遮罩那一行：自己没内容、空的（没有下级，或标明是空分组 AXEmptyGroup）、同样几乎盖满可见区。
 * 几乎盖满的层里有这一行、或者有对话框角色，才算确定是弹层（12-21 真树：两个真弹层都满足；单页应用的整页新视图、
 * 全屏地图、全屏播放器都没有）。
 */
function maskRow(rows, k, view) {
  const r = rows[k];
  // 只认分组：地图、视频画面、画布是一张盖满的图，不是遮罩。
  if (r.role !== "AXGroup" || !(r.subrole === "AXEmptyGroup" || end(rows, k) === k + 1) || !placed(r.bounds) || hasContent(rows, [k])) return false;
  const seen = clip(r.bounds, view);
  return Boolean(seen) && area(seen) >= FULL_SHARE * area(view);
}

/** 网页区 w 里排在 j 前面（不是 j 的祖先）、摆在可见区里、有内容的行，有没有被 box 盖住的。 */
function coversEarlier(rows, w, j, box, view) {
  for (let k = w + 1; k < j; k += 1) {
    if (end(rows, k) > j) continue;
    const r = rows[k];
    if (!placed(r.bounds) || !overlap(r.bounds, view)) continue;
    if (!(textOf(r) || (r.id !== null && PRESSABLE.test(r.role)))) continue;
    if (overlap(r.bounds, box) >= LAYER_SHARE * area(r.bounds)) return true;
  }
  return false;
}

/** 这一块里有内容（有字或能按）的行并起来的框：空的大容器（卡片上透明的一层）不算进来。 */
function contentBox(rows, roots) {
  const boxes = [];
  for (const r of roots) {
    for (let j = r; j < end(rows, r); j += 1) {
      const row = rows[j];
      if (placed(row.bounds) && (textOf(row) || (row.id !== null && PRESSABLE.test(row.role)) || /TextField|TextArea|ComboBox/.test(row.role))) boxes.push(row.bounds);
    }
  }
  return union(boxes);
}

/** 这一块里有没有内容（有字或能按的）。 */
function hasContent(rows, roots) {
  for (const r of roots) {
    for (let j = r; j < end(rows, r); j += 1) {
      const row = rows[j];
      if (row.id !== null && PRESSABLE.test(row.role)) return true;
      if (Array.from(norm(textOf(row))).length >= 2) return true;
    }
  }
  return false;
}

/**
 * 网页区 w 里的弹层：`[{ roots: [行下标], box, dialog }]`（roots 是几棵挨着的子树）。
 * @param rows - parseTree 的行（带 details 读的才有框；没框的认不出叠没叠，只认写明是对话框的）。
 */
export function overlaysIn(rows, w) {
  const view = viewOf(rows, w);
  const out = [];
  const add = (roots, dialog, mask = null) => {
    if (!roots.length || !hasContent(rows, roots)) return;
    let box = chunkBox(rows, roots);
    // 写明是对话框的要和可见区相交（关着的抽屉、挪到屏幕外的对话框不算）；没框的认不出在哪，也不算。
    if (dialog && (!box || (valid(view) && !overlap(box, view)))) return;
    if (!box) return;
    // 写明是对话框的还要真摆在可见区里（shownDialog）：折起来、挪到窗口外、只露出一条边的不算弹层，不拦、不钉、不列按钮。
    // 盖没盖住按它自己的框露在可见区里的那一块算，不按里面各行并起来的大框（折起来的面板里的行还报着原来的位置）。
    let own = null;
    if (dialog) {
      own = shownDialog(rows, roots[0], view);
      if (own === false) return;
      if (own) box = own;
    }
    // 不在可见区里的（随正文滚动、伸出可见区的）不是浮层。
    if (!dialog && valid(view) && !inside(box, view)) return;
    // 每一棵自己的框：判盖没盖住按各自的框，不按并起来的大框（左上角一块、右下角一块并起来能盖住整页）。
    const ov = { roots: roots.slice(), boxes: own ? [own] : roots.map((r) => chunkBox(rows, [r])), box, content: contentBox(rows, roots), dialog, decor: roots.some((r) => decor.has(r)) };
    // 叠在一块几乎盖满可见区、自己没内容的遮罩上（网页把弹层拍平成兄弟时就是这样）：和几乎盖满的那种层一样算。
    // 对话框角色以外，叠上去的这一串要是居中的大块、像登录框提示框（有能填的框或像关掉它的按钮）；
    // 贴边的客服按钮、提示条叠在整页空水印上不算（第六次复审高 1）。
    const centred = Boolean(mask) && !dialog && centredBig(ov, view);
    if (mask && (dialog || (centred && formLike(rows, ov)))) Object.assign(ov, { full: true, masked: true, inner: box, box: mask, boxes: [...ov.boxes, mask] });
    // 有遮罩、居中的大块，只是不像登录框提示框的：同上（veiled）。
    else if (centred) ov.veiled = true;
    out.push(ov);
  };
  const decor = new Set();
  // 几乎盖满可见区、自己没内容的一行（遮罩）：在可见区里的那一块，不是回 null。
  // 和几乎盖满的那种层一样：排在网页后半段、盖着前面已经摆在可见区里的内容（页面的大背景不算）。
  const maskOf = (i) => {
    if (!valid(view) || !maskRow(rows, i, view)) return null;
    const seen = clip(rows[i].bounds, view);
    return i - w >= 0.5 * (end(rows, w) - w) && coversEarlier(rows, w, i, seen, view) ? seen : null;
  };
  const scan = (p) => {
    const kids = [];
    // 套在里面的网页区（iframe）单独算一遍（topLayers 这些按每个网页区各找一次），这里不进去，免得同一层算两遍。
    for (let j = p + 1; j < end(rows, p); j = end(rows, j)) if (rows[j].role !== "AXWebArea") kids.push(j);
    let run = [];
    let mask = null;
    const flush = () => {
      add(run, false, mask);
      run = [];
      mask = null;
    };
    const inRun = new Set();
    // 前面那些看得见的兄弟（框和可见区相交的）：只和它们比。长列表里排在后面的弹层，叠的是页面顶上那几块，
    // 离它几千个兄弟远；看不见的兄弟（滚出去的）不会被它盖着。
    const shown = [];
    // 紧挨在前面的兄弟是一层空遮罩：它的可见部分（对话框前面单独一层遮罩时，对话框也算有遮罩）。
    let lastMask = null;
    kids.forEach((k) => {
      const row = rows[k];
      const prevMask = lastMask;
      lastMask = null;
      if (isDialogRow(row)) {
        flush();
        inRun.clear();
        add([k], true, prevMask);
        return;
      }
      // 遮罩自己不进哪一串：后面叠在它上面的才是弹层（flush 时按 mask 算）。
      const m = maskOf(k);
      if (m) {
        flush();
        inRun.clear();
        shown.push(k);
        lastMask = m;
        return;
      }
      const b = row.bounds;
      let layered = false;
      if (placed(b) && (!valid(view) || inside(b, view))) {
        for (let m = shown.length - 1; m >= 0 && m >= shown.length - SIBLINGS_MAX && !layered; m -= 1) {
          // 和这一串里已经算成叠上去的几块重叠不算（同一个弹层里的几行）。
          if (inRun.has(shown[m])) continue;
          const sb = rows[shown[m]].bounds;
          if (overlap(b, sb) >= LAYER_SHARE * area(b)) {
            layered = true;
            if (!run.length) mask = maskOf(shown[m]);
            // 和前面那块一样大、摆在同一个地方：是那一块自己的另一层（商品卡片上的链接、悬停才显示的小菜单），不是弹层。
            if (b.every((v, q) => Math.abs(v - sb[q]) <= SLACK)) decor.add(k);
          }
        }
      }
      if (placed(b) && (!valid(view) || overlap(b, view) > 0)) shown.push(k);
      if (layered) {
        run.push(k);
        inRun.add(k);
        return;
      }
      // 没叠上去：叠上去的那一串到这儿断开；再往里找（弹层可能套在页面根节点里面）。
      flush();
      inRun.clear();
      scan(k);
    });
    flush();
  };
  if (w < 0) return out;
  scan(w);
  // 几乎盖满可见区的那一层（没有对话框角色的登录弹层就是这样：12-21 阶段 0）：算一层，它里面找出来的几块不再单列。
  const full = fullLayers(rows, w, view);
  if (!full.length) return out;
  const inF = (f, i) => i >= f.roots[0] && i < end(rows, f.roots[0]);
  // 里面找出来的几块已经认出叠在空遮罩上的：遮罩带到替换它们的这一层上。
  for (const f of full) if (!f.masked && centredInner(f, view) && out.some((ov) => ov.masked && ov.roots.some((r) => inF(f, r)))) f.masked = true;
  for (const f of full) if (!f.masked && !f.veiled && centredInner(f, view) && out.some((ov) => ov.veiled && ov.roots.some((r) => inF(f, r)))) f.veiled = true;
  return [...out.filter((ov) => !ov.roots.some((r) => full.some((f) => inF(f, r)))), ...full].sort((a, b) => a.roots[0] - b.roots[0]);
}

/**
 * 居中、占可见区 BIG_SHARE 以上（登录框、提示框的样子）：顶栏、侧栏、下拉、角落的小窗不是。只看不盖满的层（盖满的看 centredInner）。
 * 贴着可见区边的（固定条、侧边工具条）、和前面一块一样大摆在同一处的（卡片自己的另一层）也不是（12-21 真树）。
 * 用来认「新出现的层」（newOverlays）、只报告的那一类（softLayer）、叠在遮罩上的那一串（overlaysIn）。
 */
export const BIG_SHARE = 0.05;
const CENTRE_SLACK = 0.2;
export function centredBig(ov, view) {
  if (!valid(view) || !valid(ov?.box) || ov.decor || atEdge(ov.box, view)) return false;
  // 有内容的那几行只占框的一点点（卡片上透明的一层空容器，内容是个小图标）：不算大块。
  if (!valid(ov.content) || area(ov.content) < 0.1 * area(ov.box)) return false;
  const b = ov.box;
  if (area(b) < BIG_SHARE * area(view)) return false;
  const dx = Math.abs(b[0] + b[2] / 2 - (view[0] + view[2] / 2));
  const dy = Math.abs(b[1] + b[3] / 2 - (view[1] + view[3] / 2));
  return dx <= CENTRE_SLACK * view[2] && dy <= CENTRE_SLACK * view[3];
}

/** 弹层的钥匙：同一个弹层前后几次读认得出（框取整到 8 点、前几段字）。 */
export function overlayKey(rows, ov) {
  const words = [];
  for (const r of ov.roots) for (let j = r; j < end(rows, r) && words.length < 6; j += 1) { const t = textOf(rows[j]); if (t) words.push(norm(t)); }
  return `${ov.dialog ? "d" : "l"}|${ov.box.map((v) => Math.round(v / 8)).join(",")}|${words.join("|")}`;
}

function inOverlay(rows, ov, i) {
  return ov.roots.some((r) => i >= r && i < end(rows, r));
}

function isAncestor(rows, a, i) {
  for (let p = rows[i]?.parent ?? -1; p >= 0; p = rows[p].parent) if (p === a) return true;
  return false;
}

/**
 * 行 i（要点、要打字的控件）被网页里哪一层挡着（只看控件树）。只认结构上确定的层：写明是对话框的，或者有空遮罩的
 * （几乎盖满可见区）；它有一棵自己的框盖住控件中心、又比控件大，才算挡住。别的层不拦（第五次复审）。
 * @returns `null`（不在网页里、没框、没被确定的层盖住、它就在那层里、那层在它里面）或 `{ how: "cover", overlay, key, web }`。
 *   有好几层时取最后一个（排在最后的在最上面）。
 */
export function coverOf(tree, i) {
  const rows = tree?.rows ?? [];
  const row = rows[i];
  // 压成 1 点的是屏幕外的（浏览器这样给），不在这里判。
  if (!row || !placed(row.bounds)) return null;
  const w = webAreaOf(rows, i);
  if (w < 0) return null;
  // 不算：目标就在这层里、这层套着目标（祖先）、这层在目标里面（卡片链接里的字、按钮里的图标叠在上面）。
  const all = overlaysIn(rows, w).filter((ov) => (ov.dialog || ov.masked) && !inOverlay(rows, ov, i) && !ov.roots.some((r) => isAncestor(rows, r, i) || isAncestor(rows, i, r)));
  if (!all.length) return null;
  const c = [row.bounds[0] + row.bounds[2] / 2, row.bounds[1] + row.bounds[3] / 2];
  // 盖住中心、又比它大的才算（卡片上的角标盖着图片中心，比图片小，不算）；按每一棵自己的框。
  const covers = (ov) => ov.boxes.some((b) => valid(b) && hits(b, c) && area(b) >= area(row.bounds));
  const ov = all.filter(covers).at(-1);
  return ov ? { how: "cover", overlay: ov, key: overlayKey(rows, ov), web: w } : null;
}

/**
 * 控件树没带位置时，网页区 w 里有没有可疑的弹层（值不值得补一次带位置读）：只认写明是对话框的
 * （只有符号名字的按钮在普通页面上到处都是，12-21 复审）。
 */
export function suspectLayer(rows, w) {
  if (w < 0) return false;
  for (let j = w + 1; j < end(rows, w); j += 1) {
    const r = rows[j];
    if (isDialogRow(r)) return true;
  }
  return false;
}

/** 弹层里的字（按树的顺序，去重；密码框不写）和能按的（有编号的按钮、链接）。 */
export function overlayParts(tree, ov) {
  const rows = tree?.rows ?? [];
  const texts = [];
  const buttons = [];
  const marks = [];
  const seen = new Set();
  for (const r of ov.roots) {
    for (let j = r; j < end(rows, r); j += 1) {
      const row = rows[j];
      if (/Secure/.test(row.subrole ?? "") || /Secure/.test(row.role)) continue;
      if (row.id !== null && PRESSABLE.test(row.role)) {
        buttons.push(row);
        continue;
      }
      // 没名字的小图（关闭的「×」常常是一张图：12-21 阶段 0 的登录弹层）：只给 closeLike 按位置挑。
      if (row.id !== null && row.role === "AXImage" && unnamed(row) && placed(row.bounds) && row.bounds[2] <= 64 && row.bounds[3] <= 64) marks.push(row);
      // 按钮、链接下面的字（链接里的静态字）已经算在按钮名里。
      if (rows[row.parent] && buttons.includes(rows[row.parent])) continue;
      // 图片的说明只是文件路径（「/92bf66f9.png」）：不是给人看的字（12-21 阶段 1 京东树：弹层的话里一半是文件名）。
      if (row.role === "AXImage" && unnamed(row)) continue;
      const t = textOf(row);
      if (t && !/TextField|TextArea|ComboBox/.test(row.role) && !seen.has(norm(t))) {
        seen.add(norm(t));
        texts.push(t);
      }
    }
  }
  return { texts, buttons, marks };
}

/** 没名字：名字、说明都空，或者说明只是图片的文件路径（「/a1b2.png」这样，没有空格、没有汉字）。 */
function unnamed(row) {
  if (norm(row.name ?? "")) return false;
  const d = norm(row.description ?? "");
  return !d || (/^[\w\-./:?=&%~]+$/.test(d) && /[./]/.test(d));
}

/**
 * 名字像「关掉」的符号：没名字、只有符号（×、✕，没有字母、数字、汉字），或者单个 x。「注册」「同意」「OK」都不是。
 */
function closeName(b) {
  if (unnamed(b)) return true;
  const n = norm(b.name || b.description || "");
  if (n.toLowerCase() === "x") return true;
  return Array.from(n).length <= 2 && !/[\p{L}\p{N}]/u.test(n);
}

/**
 * 弹层里像「关掉」的那个按钮（只按位置和样子认，不按字认）：名字是符号或没名字（closeName）、在弹层右上角附近
 * （离右上角不超过弹层宽、高较小者的四分之一，至少 36 点），取最近的。没有回 null。
 * 几乎盖满可见区的那种层按里面内容那一块（ov.inner）的右上角；marks 是没名字的小图（关闭的「×」常常是一张图）。
 */
export function closeLike(ov, buttons, marks = []) {
  const box = valid(ov.inner) ? ov.inner : ov.box;
  const [x, y, w] = box;
  const reach = Math.max(36, Math.min(w, box[3]) / 4);
  let best = null;
  let bestD = Infinity;
  for (const b of [...buttons, ...marks]) {
    if (!placed(b.bounds)) continue;
    if (!closeName(b)) continue;
    const cx = b.bounds[0] + b.bounds[2] / 2;
    const cy = b.bounds[1] + b.bounds[3] / 2;
    const d = Math.hypot(x + w - cx, cy - y);
    if (d <= reach && d < bestD) {
      best = b;
      bestD = d;
    }
  }
  return best;
}

const clipText = (s, n) => (Array.from(s).length > n ? `${Array.from(s).slice(0, n - 1).join("")}…` : s);

/**
 * 一句话说清挡住它的是什么，给模型一步就能关掉：弹层里的字、按钮编号（像关闭的那个排在最前、标出来）。
 */
export function overlayNote(tree, ov, { maxTexts = 6, maxButtons = 6, word = "弹层" } = {}) {
  const { texts, buttons, marks } = overlayParts(tree, ov);
  // 没名字的小图只在确定是弹层的层里按位置认（侧边工具条上的图标不是关闭）。
  const close = closeLike(ov, buttons, ov.dialog || ov.masked || ov.sure ? marks : []);
  const listed = [close, ...buttons.filter((b) => b !== close)].filter(Boolean).slice(0, maxButtons);
  const btn = (b) => `#${b.id}${!unnamed(b) ?`「${clipText(b.name || b.description, 12)}」` : `（${b.role.replace(/^AX/, "")}）`}${b === close ? "（右上角，像是关掉它的）" : ""}`;
  const parts = [];
  if (texts.length) parts.push(`${word}里写着：${texts.slice(0, maxTexts).map((t) => clipText(t, 24)).join("｜")}`);
  if (listed.length) parts.push(`${word}里的按钮：${listed.map(btn).join("、")}`);
  return parts.join("；");
}

/**
 * 整棵树里网页的弹层（给宿主的「新弹出的框」用，lib/run.js tidy）：写明是对话框的，或者有空遮罩的。
 * 只叠在上面、没有遮罩的浮层（聊天小窗、下拉提示、回到顶部、居中的卡片）不算，不为它们问决策模型。
 * @returns `[{ key, overlay, title, text }]`
 */
export function webPopups(tree) {
  const rows = tree?.rows ?? [];
  const out = [];
  rows.forEach((r, w) => {
    if (r.role !== "AXWebArea") return;
    for (const ov of overlaysIn(rows, w)) {
      const key = overlayKey(rows, ov);
      if (!ov.dialog && !ov.masked) continue;
      const { texts, buttons } = overlayParts(tree, ov);
      const lines = [...texts, ...buttons.map((b) => `按钮 ${b.name || b.description || "（没名字）"}`)];
      out.push({ key, overlay: ov, title: clipText(texts[0] ?? "", 30), text: lines.join("\n").slice(0, 1500) });
    }
  });
  return out;
}

/** 弹层里能按的按钮，按 names 的顺序找第一个名字一样的（同 run.js popupButton）。 */
export function overlayButton(tree, ov, names) {
  const { buttons } = overlayParts(tree, ov);
  const live = buttons.filter((b) => !b.flags?.has("disabled"));
  for (const n of names) {
    const hit = live.find((b) => norm(b.name || b.description) === norm(n));
    if (hit) return hit;
  }
  return null;
}

/** 最上面一层算多大：没写明是对话框的叠层，至少占网页可见区这么大一份（登录框、提示框；小浮层不算）。 */
// 12-21 测试页：360 点宽的登录框在 1346×998 的可见区里只占 6%。
export const TOP_SHARE = 0.04;
/** 贴着可见区某一边（这么多点以内）：固定的顶栏、底栏、侧边工具条，不是居中的弹层。 */
const EDGE = 20;
function atEdge(b, view) {
  if (!valid(b) || !valid(view)) return false;
  return b[0] <= view[0] + EDGE || b[1] <= view[1] + EDGE || b[0] + b[2] >= view[0] + view[2] - EDGE || b[1] + b[3] >= view[1] + view[3] - EDGE;
}

/**
 * 整棵树里最上面的那一层（写明是对话框的，或够大的叠层），最上面的在前。没带位置读的树只认写明是对话框的。
 * 12-21：网页的登录层排在源码最后，结果里整个窗口只写前 250 行，弹层和它的按钮全在没列出的那部分里。
 */
export function topLayers(tree) {
  const rows = tree?.rows ?? [];
  const out = [];
  // 已经算进几乎盖满的那一层的行（里面套的网页区不再单找一遍）。
  const fulls = [];
  const covered = (i) => fulls.some((f) => i >= f && i < end(rows, f));
  rows.forEach((r, w) => {
    if (r.role !== "AXWebArea" || covered(w)) return;
    const view = viewOf(rows, w);
    for (const ov of overlaysIn(rows, w)) {
      if (!ov.dialog && valid(view) && area(ov.box) < TOP_SHARE * area(view)) continue;
      // 确定是盖在上面的弹层：写明是对话框的、几乎盖满可见区又有一层空遮罩的。
      // 几乎盖满却没有遮罩的（单页应用换了整页、全屏地图、全屏播放器、遮罩被剪掉的登录层）、居中的大块（轮播、卡片悬停层）都不确定。
      ov.sure = ov.dialog || Boolean(ov.masked);
      // 不确定的里面，只留只报告的那一类（softLayer：像登录框提示框，居中）。
      ov.soft = !ov.sure && softLayer(rows, ov, view);
      if (!ov.sure && !ov.soft) continue;
      if (ov.full) fulls.push(ov.roots[0]);
      out.push(ov);
    }
  });
  // 后出现的在上面；确定是弹层的排最前。
  return out.reverse().sort((a, b) => Number(b.sure) - Number(a.sure));
}

/**
 * 层里有能填的框，或者右上角有像关掉它的按钮（登录框、提示框的样子）。整页的背景、播放器、地图、水印、轮播都没有（第六次复审）。
 */
export function formLike(rows, ov) {
  for (const r of ov.roots) for (let j = r; j < end(rows, r); j += 1) if (/TextField|TextArea|ComboBox|SearchField/.test(rows[j].role)) return true;
  const { buttons, marks } = overlayParts({ rows }, ov);
  return Boolean(closeLike(ov, buttons, marks));
}

/**
 * 只报告、不拦的那一类层：没有对话框角色、没有确定的遮罩；几乎盖满的要内容是居中的一小块（centredInner），不盖满的要是居中的大块
 * （centredBig）；而且像登录框、提示框（formLike）。
 */
export function softLayer(rows, ov, view) {
  if (ov.dialog || ov.masked) return false;
  return (ov.full ? centredInner(ov, view) : centredBig(ov, view)) && formLike(rows, ov);
}

/**
 * 行 i 的中心落在只报告的那一类层（softLayer）的框里：回那一层，不然 null。照常点，结果里说一句它上面可能盖着什么（run.js）。
 */
export function softCover(tree, i) {
  const rows = tree?.rows ?? [];
  const row = rows[i];
  if (!row || !placed(row.bounds)) return null;
  const w = webAreaOf(rows, i);
  if (w < 0) return null;
  const view = viewOf(rows, w);
  const c = [row.bounds[0] + row.bounds[2] / 2, row.bounds[1] + row.bounds[3] / 2];
  const under = (b) => valid(b) && hits(b, c) && area(b) >= area(row.bounds);
  // 按整块的框（只报告的这类本来就是居中的一块）；几乎盖满的按里面内容那一块（没有遮罩，块外面的页面露着）。
  const hit = overlaysIn(rows, w).filter((ov) => !inOverlay(rows, ov, i) && !ov.roots.some((r) => isAncestor(rows, r, i) || isAncestor(rows, i, r))
    && under(ov.full ? ov.inner : ov.box) && softLayer(rows, ov, view));
  return hit.at(-1) ?? null;
}

/**
 * 点了没变化时值得提一句的那一层：只报告的那一类（softLayer），或有遮罩、内容居中、只是不像登录框提示框的（veiled）；
 * 而且点的目标离它的那一块（几乎盖满的按里面内容那一块）不到 NEAR_PT，或者目标在树里排在它后面。没有回 null。
 * @param i - 目标在 tree.rows 里的下标。
 */
export const NEAR_PT = 80;
export function nearLayer(tree, i) {
  const rows = tree?.rows ?? [];
  const row = rows[i];
  if (!row) return null;
  const w = webAreaOf(rows, i);
  if (w < 0) return null;
  const view = viewOf(rows, w);
  const c = placed(row.bounds) ? [row.bounds[0] + row.bounds[2] / 2, row.bounds[1] + row.bounds[3] / 2] : null;
  const gap = (b) => Math.hypot(Math.max(b[0] - c[0], 0, c[0] - b[0] - b[2]), Math.max(b[1] - c[1], 0, c[1] - b[1] - b[3]));
  const list = overlaysIn(rows, w).filter((ov) => {
    if (inOverlay(rows, ov, i) || ov.roots.some((r) => isAncestor(rows, r, i) || isAncestor(rows, i, r))) return false;
    if (!ov.veiled && !softLayer(rows, ov, view)) return false;
    const b = ov.full ? ov.inner : ov.box;
    return i > ov.roots[0] || (c && valid(b) && gap(b) <= NEAR_PT);
  });
  return list.at(-1) ?? null;
}

/**
 * 写在整个窗口最前面的那几层（最多两层）：确定的弹层；loose 时加上几乎盖满的只报告那一类；
 * beyond（列出的最后一行在树里排第几）时加上排在它后面、模型看不到的不盖满的只报告那一类（第六次复审中 2）。
 */
export function pinnedLayers(tree, { loose = false, beyond = null } = {}) {
  return topLayers(tree).filter((ov) => ov.sure || (ov.soft && ((loose && ov.full) || (beyond != null && !ov.full && ov.roots[0] > beyond)))).slice(0, 2);
}

/**
 * 写在结果最前面的「最上面有一个弹层」：一句话（弹层里的字、按钮编号，像关掉的那个标出来），再列出弹层里的行（有编号的、有字的，
 * 用 line 写成和整个窗口一样的行）。不管整个窗口列到第几行，弹层和它的按钮都在这里。
 * 写哪几层见 pinnedLayers：确定的叫「弹层」；只报告的那一类不叫弹层，几乎盖满的说「有一块盖在页面上面」，排在列出的行外面的说
 * 「有一块叠在页面上面」。别的不钉（它们照样在整个窗口的清单里）。
 * @param line - 一行怎么写（lib/tree.js compactLine）。
 */
export function topLayerText(tree, line, { maxRows = 40, loose = false, beyond = null } = {}) {
  const parts = [];
  const shown = pinnedLayers(tree, { loose, beyond });
  for (const ov of shown) {
    const note = overlayNote(tree, ov, { word: ov.sure ? "弹层" : "这一块" });
    const { listed, close, rest } = layerRows(tree, ov, maxRows);
    const lines = listed.map((row) => `  ${layerLine(row, line, close)}`);
    if (rest) lines.push(`  …${ov.sure ? "弹层" : "这一块"}里还有 ${rest} 行没在这里列出（下面整个窗口的清单里接着列）；用 query 筛`);
    // 确定是弹层的：带遮罩或盖满窗口才说「盖着下面的页面」（同 pinnedBlocks）；普通对话框说「叠在页面上面」。
    const head = ov.sure ? `最上面有一个弹层，${ov.masked || ov.full ? "盖着下面的页面" : "叠在页面上面"}` : ov.full ? "有一块盖在页面上面" : "有一块叠在页面上面";
    parts.push(`${head}${note ? `（${note}）` : ""}：\n${lines.join("\n")}`);
  }
  return parts.join("\n");
}

/** 层里排在 maxRows 外面的按钮最多补列这么多个。 */
const LAYER_EXTRA_BUTTONS = 8;

/**
 * 钉在最前面的一层里列哪几行：按树的顺序列到 maxRows 行；排在外面的、像关掉它的那个（京东登录层的「×」是层里最后一行）
 * 和按钮（一长串选项后面的「确定」）照样补列（按钮最多 LAYER_EXTRA_BUTTONS 个），模型才有编号点。
 * rest：层里还有几行没列出（没字的空容器不算）。
 */
function layerRows(tree, ov, maxRows) {
  const rows = tree?.rows ?? [];
  const { buttons, marks } = overlayParts(tree, ov);
  const close = closeLike(ov, buttons, ov.dialog || ov.masked || ov.sure ? marks : []);
  const listed = [];
  const extra = [];
  let rest = 0;
  for (const r of ov.roots) {
    for (let j = r; j < end(rows, r); j += 1) {
      const row = rows[j];
      if (row.id === null && !textOf(row)) continue;
      // 没字的空容器不占行（几乎盖满的层套了好几层容器，关闭那张图排在后面）。
      if (!textOf(row) && /^AX(Group|List|WebArea|ScrollArea)$/.test(row.role) && j !== r) continue;
      if (listed.length < maxRows) listed.push(row);
      else if (row.id !== null && (row === close || (row.role === "AXButton" && extra.length < LAYER_EXTRA_BUTTONS))) extra.push(row);
      else rest += 1;
    }
  }
  return { listed: [...listed, ...extra], close, rest };
}

/**
 * 钉在最前面的层里的一行：说明只是文件路径的图不写文件名和网址（模型看不懂，又长），写成「没名字的图」；
 * 像关掉它的那个标出来（按位置认的，closeLike）。
 */
function layerLine(row, line, close) {
  const mark = row === close ? "右上角，像是关掉它的" : "";
  if (row.role === "AXImage" && unnamed(row)) return `${row.id !== null ? `#${row.id}` : "·"} Image（没名字的图${mark ? `，${mark}` : ""}）`;
  return `${line(row, false)}${mark ? `（${mark}）` : ""}`;
}

/**
 * 钉在最前面的那几层（pinnedLayers，参数同 topLayerText）里实际列出来的行：整个窗口的清单里不再重复列（lib/tree.js
 * compactTree skip）。层里没列出来的照旧留在整个窗口的清单里。
 */
export function pinnedRows(tree, { maxRows = 40, ...opts } = {}) {
  const out = new Set();
  for (const ov of pinnedLayers(tree, opts)) for (const row of layerRows(tree, ov, maxRows).listed) out.add(row);
  return out;
}

/**
 * 钉在最前面的层里有确定挡着下面页面的（参数同 topLayerText）：确定是弹层、又带遮罩或几乎盖满整个窗口。
 * 只是一个普通对话框（没遮罩、没盖满）的不算：下面的页面多半还点得到。
 */
export function pinnedBlocks(tree, opts = {}) {
  return pinnedLayers(tree, opts).some((ov) => ov.sure && (ov.masked || ov.full));
}

/** 空着的大块算多大：占窗口这么大一份以上。 */
export const BLANK_SHARE = 0.25;
/** 空着的大块里最多这么多个字（字母数字汉字）。 */
const BLANK_CHARS = 8;
const BLANK_ROLE = /^AX(WebArea|Group|ScrollArea|LayoutArea|Unknown|SplitGroup)$/;

/**
 * 控件树里有没有一大块区域几乎没有内容（画布、画出来的网页、自己画界面的应用）：网页区、分组、滚动区占窗口 BLANK_SHARE 以上，
 * 下面的字不到 BLANK_CHARS 个、能按的不到 3 个。没带位置读的树只看网页区（整块网页区几乎没字）。
 * 给「主动带上屏幕信息」判断用（lib/run.js）。
 */
export function blankArea(tree) {
  const rows = tree?.rows ?? [];
  const winId = tree?.readWindowId ?? tree?.focusedWindowId ?? null;
  const win = (tree?.windows ?? []).find((w) => w.windowId === winId)?.bounds ?? null;
  const winArea = win?.width > 0 && win?.height > 0 ? win.width * win.height : 0;
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (!BLANK_ROLE.test(r.role)) continue;
    const b = r.bounds;
    if (valid(b) && winArea) {
      if (area(b) < BLANK_SHARE * winArea) continue;
    } else if (r.role !== "AXWebArea") continue;
    let chars = 0;
    let press = 0;
    const e = end(rows, i);
    for (let j = i + 1; j < e && chars < BLANK_CHARS && press < 3; j += 1) {
      chars += Array.from(textOf(rows[j])).filter((c) => /[\p{L}\p{N}]/u.test(c)).length;
      if (rows[j].id !== null && PRESSABLE.test(rows[j].role)) press += 1;
    }
    if (chars < BLANK_CHARS && press < 3) return true;
  }
  return false;
}

/** 没有遮罩的盖满层里，内容那一块占可见区不到这么大一份才像弹层（登录框、提示框）；再大就是整页的视图。 */
export const INNER_SHARE = 0.5;

/** 几乎盖满的层里真正的内容（inner）是居中的一块、明显比可见区小、不贴边（newOverlays、topLayers 用）。 */
function centredInner(ov, view) {
  const b = ov?.inner;
  if (!valid(b) || !valid(view) || atEdge(b, view) || area(b) >= INNER_SHARE * area(view)) return false;
  const dx = Math.abs(b[0] + b[2] / 2 - (view[0] + view[2] / 2));
  const dy = Math.abs(b[1] + b[3] / 2 - (view[1] + view[3] / 2));
  return dx <= CENTRE_SLACK * view[2] && dy <= CENTRE_SLACK * view[3];
}

/** 这棵树里有没有新出现的大块浮层（和 before 比，钥匙不一样的）：给「主动带上屏幕信息」判断用。 */
export function newOverlays(before, after) {
  const keys = (t, all) => {
    const rows = t?.rows ?? [];
    const out = new Map();
    rows.forEach((r, w) => {
      if (r.role !== "AXWebArea") return;
      const view = viewOf(rows, w);
      for (const ov of overlaysIn(rows, w)) {
        // 只算像弹层的：写明是对话框的、有遮罩的、居中的大块（固定顶栏、侧栏、下拉、角落的小窗不算）；
        // 几乎盖满却没有遮罩的（遮罩可能被剪掉了，12-21 第三次复审中 2）只在里面的内容是居中的一块、明显比可见区小的时候算——
        // 单页应用的整页详情视图、全屏地图这类铺满或贴边的不报，也就不为它读一次字（第四次复审中 2）。
        if (!all && !ov.dialog && !ov.masked && !(ov.full ? centredInner(ov, view) : centredBig(ov, view))) continue;
        out.set(overlayKey(rows, ov), ov);
      }
    });
    return out;
  };
  const was = keys(before, true);
  // 同一个位置原来就有一层、只是里面换了（轮播翻页、计时器跳字）：不算新出现。
  const near8 = (a, b) => a.every((v, k) => Math.abs(v - b[k]) <= 8);
  const boxes = [...was.values()].map((ov) => ov.box);
  // 同样的字、差不多大的一层原来就有，只是换了位置（页面滚动了）：也不算。钥匙去掉框那一段比，宽高都差不到 30%。
  const words = (k) => k.split("|").filter((_, q) => q !== 1).join("|");
  const alike = (a, b) => [2, 3].every((q) => Math.abs(a[q] - b[q]) <= 0.3 * Math.max(a[q], b[q]));
  const moved = (k, ov) => [...was].some(([k0, o0]) => words(k0) === words(k) && alike(o0.box, ov.box));
  return [...keys(after, false)].filter(([k, ov]) => !was.has(k) && !boxes.some((b) => near8(b, ov.box)) && !moved(k, ov)).map(([, ov]) => ov);
}
