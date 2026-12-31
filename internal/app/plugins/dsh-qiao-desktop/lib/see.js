/**
 * 看屏（视觉层，设计稿 knowledge-base 2026-12-18-qiao-cua-vision-design.md）：把识字小程序（仓库 cmd/qiao-see）
 * 读到的字变成窗口里的东西，补控件树看不见的地方——画出来的棋盘、画布上的字、没位置的列表行。
 *
 * - 位置一律是窗口里的点（左上角 0,0）。识字给的是截图像素：除以「每点几像素」就是点。写给模型时（sightText 给了 frame）
 *   再换成模型拿到的那张截图上的像素（lib/coords.js），和 click @x,y 一样。
 * - 一行字按字间距拆成一段段（一排按钮被读成一句时，每个按钮一段）；挨着汉字、符号的空格一定拆开（中文不用空格隔词，
 *   识字读出空格就是画面上断开了），英文词之间的空格按空隙算。
 * - 按名字找只认整段一样的（或同一行挨着的几段连起来一样）：不认「包含着」——「Don't Send」里的「Send」、
 *   「发送给 王小明」里的「发送」都不是那个按钮（12-18 审查）。对不上的交给决策模型看图挑。
 * - 写给模型时（numbered / sightText）：同一句话里只隔着一点空隙断开的几段合成一段、一个编号（找字照样按原来的每一段找）；
 *   有一条竖缝上下贯穿很多排的（会话列表 | 聊天、文件夹 | 邮件列表 | 正文），各栏分开写，免得左边的人和右边的消息排成一行；
 *   只剩头像、时间、未读数的窄栏不单成一栏，写回名字那一排。
 * - 格子（数字方块、填数字的格子、日历这类）从像素里找：同样大小、排得整整齐齐的色块；格子里的字从识字结果里取。
 *
 * 纯函数：截图、识字进程、像素解码由 run.js / index.js 做。
 */
import { norm } from "./tree.js";
import { REPEAT_RISKY } from "./commands.js";
import { boxToShot, toShot } from "./coords.js";

/** 字间距超过字高的这么多倍：拆成两段（两个按钮）。按钮之间一般一个字高以上。 */
export const GAP_SPLIT = 0.6;
/** 读出了空格、空得又比这个多：也拆开（一排挨得近的按钮）。英文词之间的空格约 0.2 个字高，不拆。 */
export const GAP_SPACE_SPLIT = 0.35;
/** 识字一次最多等多久（含解码）；超时这次就当没读到，进程照样留着。 */
export const SEE_TIMEOUT_MS = 2500;

const median = (a) => {
  const s = a.filter((v) => Number.isFinite(v)).sort((x, y) => x - y);
  return s.length ? s[s.length >> 1] : 0;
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

const toPoints = (b, ppp) => (b ? b.map((v) => Math.round((v / ppp) * 10) / 10) : null);
const centre = (b) => [b[0] + b[2] / 2, b[1] + b[3] / 2];
const validBox = (b) => Array.isArray(b) && b.length === 4 && b.every((v) => Number.isFinite(v)) && b[2] > 0 && b[3] > 0;
const HAN = /[\p{Script=Han}]/u;
const WORDY = /[\p{L}\p{N}]/u;

/**
 * 识字结果 → 读到的一段段字（窗口里的点）。
 * @param ocr - 识字小程序的回复 `{ w, h, lines: [{ t, c, b, ch }] }`（截图像素）。
 * @param ppp - 每个窗口点几个截图像素（截图宽 ÷ 窗口宽）。
 * @returns `[{ text, box, chars: [{ c, box|null }], conf }]`，按从上到下、从左到右排好。
 */
export function sightItems(ocr, ppp) {
  if (!ocr || !Array.isArray(ocr.lines) || !(ppp > 0)) return [];
  const out = [];
  let lineNo = -1;
  const push = (chars, conf, cut = null) => {
    while (chars.length && !chars[chars.length - 1].box) chars.pop();
    const text = chars.map((x) => x.c).join("").replace(/\s+/g, " ").trim();
    const box = union(chars.map((x) => x.box));
    if (!box || !norm(text)) return;
    out.push(cut ? { text, box, chars, conf, line: lineNo, cut } : { text, box, chars, conf, line: lineNo });
  };
  for (const line of ocr.lines) {
    lineNo += 1;
    const t = Array.from(String(line?.t ?? ""));
    // 把握：识字小程序整行一个（cmd/qiao-see rec.go）；没给的记 null（plausibleItems 不按把握去）。
    const conf = line?.c != null && Number.isFinite(Number(line.c)) ? Number(line.c) : null;
    // 逐字的框：个数对得上、每个不是空格的字都有框才用；不然整行一段（缺了「不」的框，剩下的「保存」不能单独成一段）。
    const ch = Array.isArray(line?.ch) && line.ch.length === t.length && t.every((c, i) => /\s/.test(c) || validBox(line.ch[i])) ? line.ch : null;
    if (!ch) {
      // 没有逐字的框：整行一段。
      const box = toPoints(line?.b, ppp);
      if (box) push([{ c: t.join(""), box }], conf);
      continue;
    }
    const boxes = ch.map((b, i) => (/\s/.test(t[i]) ? null : toPoints(b, ppp)));
    const h = median(boxes.filter(Boolean).map((b) => b[3])) || (toPoints(line?.b, ppp)?.[3] ?? 0);
    let seg = [];
    let lastRight = null;
    let space = false;
    let lastChar = "";
    // 这一段和同一行前一段是怎么断开的：只隔着空隙（没读出空格）记 "gap"，numbered 按它把一句话里断开的几段合回去。
    let cut = null;
    for (let i = 0; i < t.length; i += 1) {
      const b = boxes[i];
      if (!b) {
        space = seg.length > 0;
        continue;
      }
      // 空格一边是汉字或符号（「勿扰模式 □」「声音 口」「打开 Safari」）：空得再少也拆开；两边都是字母、数字的
      // （「Don't Send」「Save As」）是一句话里的词，按空隙算。整句照样认得出（同一行挨着的几段连起来对得上）。
      const hanBreak = space && [lastChar, t[i]].some((c) => HAN.test(c) || !WORDY.test(c));
      if (seg.length && lastRight !== null && (hanBreak || b[0] - lastRight > (space ? GAP_SPACE_SPLIT : GAP_SPLIT) * h)) {
        push(seg, conf, cut);
        cut = space ? null : "gap";
        seg = [];
        space = false;
      }
      if (space && seg.length) seg.push({ c: " ", box: null });
      seg.push({ c: t[i], box: b });
      lastRight = b[0] + b[2];
      lastChar = t[i];
      space = false;
    }
    if (seg.length) push(seg, conf, cut);
  }
  return inReadingOrder(out);
}

/** 按阅读顺序排：一排一排从上到下（中心高低差不到半个字高算同一排），排里从左到右。 */
function inReadingOrder(items) {
  const byY = [...items].sort((a, b) => a.box[1] + a.box[3] / 2 - (b.box[1] + b.box[3] / 2));
  const rows = [];
  for (const it of byY) {
    const y = it.box[1] + it.box[3] / 2;
    const cur = rows[rows.length - 1];
    if (cur && y - cur.y <= Math.max(6, Math.min(cur.h, it.box[3]) / 2)) cur.items.push(it);
    else rows.push({ y, h: it.box[3], items: [it] });
  }
  return rows.flatMap((r) => r.items.sort((a, b) => a.box[0] - b.box[0]));
}

/** 比字用：norm 之外，横杠一类和「一」算一样（识字最常把「上一页」的「一」读成「-」）。 */
const fold = (s) => norm(s).replace(/[-－—–‐ー]/g, "一");

/**
 * 在读到的字里找 name：整段一样的；或者同一行里挨着的几段连起来正好一样（「Give Feedback」字距大被拆成了两段）。
 * @returns `[{ item, box }]`；没有回 []。
 */
export function findInSight(items, name) {
  const want = fold(name);
  // 只有一个英文字母、数字的不按画面找：太容易撞上别的（12-18 对比：找表格的加粗「B」点到了 B 列的列标题）。
  if (!want || /^[a-z0-9]$/.test(want)) return [];
  const hits = items.filter((it) => fold(it.text) === want).map((it) => ({ item: it, box: it.box }));
  const lines = new Map();
  for (const it of items) if (it.line !== undefined) lines.set(it.line, [...(lines.get(it.line) ?? []), it]);
  for (const segs of lines.values()) {
    segs.sort((a, b) => a.box[0] - b.box[0]);
    for (let i = 0; i < segs.length; i += 1) {
      let joined = fold(segs[i].text);
      for (let j = i + 1; j < segs.length && joined.length < want.length && want.startsWith(joined); j += 1) {
        joined += fold(segs[j].text);
        if (joined !== want) continue;
        const part = segs.slice(i, j + 1);
        const box = union(part.map((x) => x.box));
        hits.push({ item: { ...segs[i], text: part.map((x) => x.text).join(" "), box }, box });
        break;
      }
    }
  }
  return hits;
}

/**
 * 画面上有没有这段字（expect / wait 用：和控件树一样按「含着」算，不点东西）：同一行读到的几段连起来含着它。
 * 只有一个英文字母、数字的不认（太容易撞上别的）。
 */
export function sightHas(items, text) {
  const want = fold(text);
  if (!want || /^[a-z0-9]$/.test(want)) return false;
  const lines = new Map();
  for (const it of items) {
    const key = it.line ?? it;
    lines.set(key, [...(lines.get(key) ?? []), it]);
  }
  for (const segs of lines.values()) {
    if (segs.sort((a, b) => a.box[0] - b.box[0]).map((x) => fold(x.text)).join("").includes(want)) return true;
  }
  return false;
}

/**
 * 名字没对上时，读到的字里最像它的几段（差一两个字：「关王」之于「关于」、「报价单.x×|sx」之于「报价单.xlsx」）：
 * 换大一点的模型再读一遍这几段所在的那一行（run.js），多半就对上了。只挑差得少的；一个字的名字不挑。
 * @returns `[{ item, lineBox }]`（lineBox：这一行所有段并起来，窗口里的点），最像的在前。
 */
export function nearMisses(items, name, max = 2) {
  const want = Array.from(fold(name));
  if (want.length < 2) return [];
  const allow = want.length <= 6 ? 1 : 2;
  const lineBox = new Map();
  for (const it of items) lineBox.set(it.line, union([lineBox.get(it.line), it.box]));
  const out = [];
  for (const it of items) {
    const text = Array.from(fold(it.text));
    if (!text.length || text.join("") === want.join("") || text.length > want.length + 12) continue;
    // 名字和这段字里某一截最少差几个字（编辑距离，这段字从哪开始、到哪结束都行）。
    let prev = new Array(text.length + 1).fill(0);
    for (let i = 1; i <= want.length; i += 1) {
      const cur = [i];
      for (let j = 1; j <= text.length; j += 1) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (want[i - 1] === text[j - 1] ? 0 : 1));
      prev = cur;
    }
    const d = Math.min(...prev);
    if (d <= allow) out.push({ item: it, lineBox: lineBox.get(it.line) ?? it.box, d, extra: Math.abs(text.length - want.length) });
  }
  out.sort((a, b) => a.d - b.d || a.extra - b.extra);
  // 同一行只读一次。
  const seen = new Set();
  return out.filter((x) => !seen.has(x.item.line) && seen.add(x.item.line)).slice(0, max).map(({ item, lineBox }) => ({ item, lineBox }));
}

const rowText = (r) => [r.name, r.description, typeof r.value === "string" ? r.value : "", r.placeholder, r.help].filter(Boolean).join(" ");

/**
 * 控件树里没有的字（控件树看不见的地方）：有位置的行盖住这段字的中心、字也对得上，算控件树里有；
 * 没位置的行（没带 details 读、或者这类控件读不到位置）只要字完全一样也算有。
 * @param rows - 控件树的行（位置是屏幕上的点）。
 * @param win - 窗口在屏幕上的位置（把读到的字换成屏幕上的点来比）。
 */
export function blindItems(items, rows, win) {
  const ox = win?.x ?? 0;
  const oy = win?.y ?? 0;
  const texts = (rows ?? []).map((r) => ({ r, t: norm(rowText(r)), exact: [r.name, r.description, typeof r.value === "string" ? r.value : "", r.placeholder, r.help].filter(Boolean).map(norm) }));
  return items.filter((it) => {
    const want = norm(it.text);
    const [cx, cy] = centre(it.box);
    const sx = cx + ox;
    const sy = cy + oy;
    return !texts.some(({ r, t, exact }) => {
      if (!t) return false;
      const b = r.bounds;
      if (Array.isArray(b) && b[2] > 0 && b[3] > 0) {
        if (sx < b[0] - 2 || sx > b[0] + b[2] + 2 || sy < b[1] - 2 || sy > b[1] + b[3] + 2) return false;
        return t.includes(want) || (want.length >= 2 && want.includes(t));
      }
      return exact.includes(want);
    });
  });
}

/**
 * 画出来的控件（shapeItems 配了名字的那种）在新读到的 items 里还在不在原处：同一种形状、框中心离原来不超过半个框高（至少 6 点），
 * 有名字的名字也要一样；对不上回 null。
 */
export function sameShape(old, items) {
  if (!old?.shape) return null;
  const [ox, oy] = centre(old.box);
  const near = Math.max(6, old.box[3] / 2);
  const close = (items ?? []).filter((it) => it.shape === old.shape && Math.hypot(centre(it.box)[0] - ox, centre(it.box)[1] - oy) <= near);
  const named = old.text ? close.filter((it) => fold(it.text) === fold(old.text)) : close;
  if (named.length === 1) return named[0];
  // 名字有一边是空的（这次没配上、原来就没有）：原处附近只有这一个同种形状才算。名字不一样一律不认——
  // 读错一个字和邻居（每天 / 每周、启用 / 停用、选项1 / 选项2）分不开，宁可让模型重看（复审 12-21）。
  if (named.length || close.length !== 1) return null;
  return !fold(old.text ?? "") || !fold(close[0].text ?? "") ? close[0] : null;
}

/**
 * 两次看屏之间认同一段字：字一样、几乎还在原处（中心挪了不到半个字高，至少 6 点），而且那附近只有它一段。
 * old 是合成的一段（带 parts）时一段段认；再读时切法变了，按同一行连起来的整句认（中心还要在原处附近）。
 * 列表往下挪了一行时，原处是邻居那一行的同名按钮（「删除」「查看详情」）：挪得多了就不认，让模型重看（12-18 审查）。
 */
export function sameItem(old, items) {
  if (!old) return null;
  // 合成一段给模型看的（mergeNear）：原来的几段都还在原处才算，框重新并起来（点它点并起来的中心）。
  if (old.parts?.length > 1) {
    const now = old.parts.map((p) => sameItem(p, items));
    if (now.every(Boolean)) return { ...now[0], text: old.text, box: union(now.map((x) => x.box)), parts: now };
    // 再读一次切法变了（某个逗号后的空没拆开）：按同一行连起来的几段认整句，中心还在原处附近（半个字高，至少 6 点）。
    const [ox, oy] = centre(old.box);
    const near = Math.max(6, old.box[3] / 2);
    const whole = findInSight(items, old.text).filter((h) => {
      const [x, y] = centre(h.box);
      return Math.hypot(x - ox, y - oy) <= near;
    });
    return whole.length === 1 ? { ...whole[0].item, text: old.text, box: whole[0].box } : null;
  }
  const want = norm(old.text);
  const [ox, oy] = centre(old.box);
  const near = Math.max(6, old.box[3] / 2);
  const hits = items.filter((it) => {
    if (norm(it.text) !== want) return false;
    const [x, y] = centre(it.box);
    return Math.hypot(x - ox, y - oy) <= near;
  });
  return hits.length === 1 ? hits[0] : null;
}

/**
 * 从像素里找格子：同样大小、横竖对齐的色块（数字方块的格子、填数字的格子、日历的日子、计算器的键）。
 * 把颜色差不多、连在一起的像素圈成一块；够方正、大小相近的块凑成行列，空的格子也算（它本身是一块颜色）。
 * @param px - 整窗截图缩小后的像素 `{ data, width, height, channels }`（deps.pixels 的 thumb）。
 * @param pointsWide - 窗口宽（点）：把像素换回窗口里的点。
 * @param items - 读到的字（窗口里的点）：落在哪一格就是那一格的字。
 * @returns `{ rows, cols, box, cells: [{ r, c, box, text }] }`（r、c 从 1 数）；找不到回 null。
 */
/**
 * 照上一次找到的格子（同一个窗口、一样大）重新分字（12-19 格子盘面：一行全是彩色底白字的数时，按像素找不出格子，程序放弃了）。
 * 每格的字按这次识字的位置落进哪一格；回的样子和 gridFrom 一样。
 */
export function gridWith(prev, items = []) {
  const cells = prev.cells.map((c) => {
    const inside = items.filter((it) => {
      const [ix, iy] = centre(it.box);
      return ix >= c.box[0] && ix <= c.box[0] + c.box[2] && iy >= c.box[1] && iy <= c.box[1] + c.box[3];
    });
    return { ...c, text: cellText(inside) };
  });
  return { ...prev, cells };
}

export function gridFrom(px, pointsWide, items = [], { tol = 30, minSide = 14, maxSide = 260 } = {}) {
  if (!px?.data || !(px.width > 0) || !(px.height > 0) || !(pointsWide > 0)) return null;
  const { data, width: W, height: H } = px;
  const C = px.channels || Math.round(data.length / (W * H));
  if (!(C >= 3)) return null;
  const k = pointsWide / W; // 每个像素几个点
  const label = new Int32Array(W * H).fill(-1);
  const stack = new Int32Array(W * H);
  const blocks = [];
  for (let p = 0; p < W * H; p += 1) {
    if (label[p] >= 0) continue;
    const id = blocks.length;
    const r0 = data[p * C];
    const g0 = data[p * C + 1];
    const b0 = data[p * C + 2];
    let sp = 0;
    stack[sp++] = p;
    label[p] = id;
    let x0 = W, y0 = H, x1 = -1, y1 = -1, area = 0;
    while (sp > 0) {
      const q = stack[--sp];
      const x = q % W;
      const y = (q - x) / W;
      area += 1;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      const near = [x > 0 ? q - 1 : -1, x < W - 1 ? q + 1 : -1, y > 0 ? q - W : -1, y < H - 1 ? q + W : -1];
      for (const n of near) {
        if (n < 0 || label[n] >= 0) continue;
        const d = Math.abs(data[n * C] - r0) + Math.abs(data[n * C + 1] - g0) + Math.abs(data[n * C + 2] - b0);
        if (d > tol) continue;
        label[n] = id;
        stack[sp++] = n;
      }
    }
    blocks.push({ x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1, area });
  }
  // 像格子的块：不太小、不太大、够方正（字在格子里挖掉的不算多）。
  const cand = blocks.filter((b) => {
    const wp = b.w * k;
    const hp = b.h * k;
    return wp >= minSide && hp >= minSide && wp <= maxSide && hp <= maxSide && b.w / b.h <= 2.5 && b.h / b.w <= 2.5 && b.area / (b.w * b.h) >= 0.5;
  });
  if (cand.length < 9 || cand.length > 3000) return null;
  const clusters = (vals, gap) => {
    const s = [...vals].sort((a, b) => a - b);
    const out = [];
    for (const v of s) {
      const last = out[out.length - 1];
      if (last && v - last.max <= gap) {
        last.max = v;
        last.sum += v;
        last.n += 1;
      } else out.push({ max: v, sum: v, n: 1 });
    }
    return out.map((c) => c.sum / c.n);
  };
  const even = (centres) => {
    if (centres.length < 3) return false;
    const d = centres.slice(1).map((v, i) => v - centres[i]);
    return Math.max(...d) / Math.min(...d) <= 1.6;
  };
  let best = null;
  const tried = new Set();
  for (const ref of cand) {
    const key = `${Math.round(ref.w / 3)}x${Math.round(ref.h / 3)}`;
    if (tried.has(key)) continue;
    tried.add(key);
    const group = cand.filter((b) => Math.abs(b.w - ref.w) <= 0.15 * ref.w + 1 && Math.abs(b.h - ref.h) <= 0.15 * ref.h + 1);
    if (group.length < 9) continue;
    const cx = clusters(group.map((b) => b.x0 + b.w / 2), 0.3 * ref.w);
    const cy = clusters(group.map((b) => b.y0 + b.h / 2), 0.3 * ref.h);
    if (cx.length < 3 || cy.length < 3 || cx.length > 16 || cy.length > 16) continue;
    if (!even(cx) || !even(cy)) continue;
    const full = cx.length * cy.length;
    if (group.length < 0.7 * full || group.length > 1.05 * full) continue;
    if (!best || group.length > best.group.length) best = { group, cx, cy, w: ref.w, h: ref.h };
  }
  if (!best) return null;
  trimStrays(best);
  toBoard(best, label, blocks, W, H);
  const cells = [];
  for (let r = 0; r < best.cy.length; r += 1) {
    for (let c = 0; c < best.cx.length; c += 1) {
      const x = best.cx[c];
      const y = best.cy[r];
      const own = best.group.find((b) => Math.abs(b.x0 + b.w / 2 - x) <= 0.3 * best.w && Math.abs(b.y0 + b.h / 2 - y) <= 0.3 * best.h);
      const pxBox = own ? [own.x0, own.y0, own.w, own.h] : [x - best.w / 2, y - best.h / 2, best.w, best.h];
      const box = pxBox.map((v) => Math.round(v * k * 10) / 10);
      const inside = items.filter((it) => {
        const [ix, iy] = centre(it.box);
        return ix >= box[0] && ix <= box[0] + box[2] && iy >= box[1] && iy <= box[1] + box[3];
      });
      cells.push({ r: r + 1, c: c + 1, box, text: cellText(inside) });
    }
  }
  return { rows: best.cy.length, cols: best.cx.length, box: union(cells.map((c) => c.box)), cells };
}

/**
 * 盘外面大小碰巧差不多的块（分数框、按钮）会被凑成多出来的一行、一列：最边上那一行离得和别的行不一样远、又没有几个真的块，去掉。
 * 改 best.cx、best.cy、best.group。
 */
function trimStrays(best) {
  for (const [name, start, size, span] of [["cy", "y0", "h", best.h], ["cx", "x0", "w", best.w]]) {
    for (let n = 0; n < 4; n += 1) {
      const line = best[name];
      const across = best[name === "cy" ? "cx" : "cy"].length;
      if (line.length < 4) break;
      const steps = line.slice(1).map((v, i) => v - line[i]);
      const usual = [...steps].sort((a, b) => a - b)[Math.floor((steps.length - 1) / 2)];
      const real = (v) => best.group.filter((b) => Math.abs(b[start] + b[size] / 2 - v) <= 0.3 * span).length;
      const stray = (i, step) => Math.abs(step - usual) > 0.12 * usual && real(line[i]) <= across / 2;
      const drop = stray(0, steps[0]) ? 0 : stray(line.length - 1, steps[steps.length - 1]) ? line.length - 1 : -1;
      if (drop < 0) break;
      const [gone] = line.splice(drop, 1);
      best.group = best.group.filter((b) => Math.abs(b[start] + b[size] / 2 - gone) > 0.3 * span);
    }
  }
}

/**
 * 换一种读法：格子交给程序时形状、内容不合它的要求（ok 回 false），多半是把盘旁边的字、按钮也算成了一行一列。
 * 去掉最边上的几行几列（最少去几条就去几条）后正好合要求、而且只有一种去法，回去掉以后的格子；定不下来回 null。
 * @param grid - gridFrom 的结果；ok - 给去掉以后的格子，回合不合要求。
 */
export function regrid(grid, ok, max = 3) {
  if (!grid?.cells?.length) return null;
  const cut = (top, bottom, left, right) => {
    const cells = grid.cells.filter((c) => c.r > top && c.r <= grid.rows - bottom && c.c > left && c.c <= grid.cols - right).map((c) => ({ ...c, r: c.r - top, c: c.c - left }));
    return { ...grid, rows: grid.rows - top - bottom, cols: grid.cols - left - right, box: union(cells.map((c) => c.box)), cells };
  };
  for (let n = 1; n <= max; n += 1) {
    const hits = [];
    for (let top = 0; top <= n; top += 1) for (let bottom = 0; top + bottom <= n; bottom += 1) for (let left = 0; top + bottom + left <= n; left += 1) {
      const right = n - top - bottom - left;
      if (grid.rows - top - bottom < 3 || grid.cols - left - right < 3) continue;
      const g = cut(top, bottom, left, right);
      if (ok(g)) hits.push(g);
    }
    if (hits.length) return hits.length === 1 ? hits[0] : null;
  }
  return null;
}

/**
 * 有的格子圈不成一块（渐变的底上压着大白字的数），一整行、一整列都是这种时，按有字的那几格量就少了一行、一列。
 * 格子之间的底色（棋盘的底板）把所有格子围在里面：按格子的间距往外延，延到正好填满底板。
 * 只在底板紧紧包住格子时延（不碰截图边，四边留的边和格子间的缝差不多）；周围是整窗背景的（日历、键盘）不延。改 best.cx、best.cy。
 */
function toBoard(best, label, blocks, W, H) {
  const { cx, cy, w, h, group } = best;
  const px = (cx[cx.length - 1] - cx[0]) / (cx.length - 1);
  const py = (cy[cy.length - 1] - cy[0]) / (cy.length - 1);
  const gx = px - w;
  const gy = py - h;
  if (!(gx >= 2) || !(gy >= 2)) return;
  // 底板：格子右边、下边的缝里多数是同一块。
  const count = new Map();
  for (const b of group) {
    for (const [x, y] of [[b.x0 + b.w + Math.floor(gx / 2), b.y0 + (b.h >> 1)], [b.x0 + (b.w >> 1), b.y0 + b.h + Math.floor(gy / 2)]]) {
      if (x >= W || y >= H) continue;
      const l = label[y * W + x];
      count.set(l, (count.get(l) ?? 0) + 1);
    }
  }
  let board = -1;
  let n = 0;
  for (const [l, c] of count) if (c > n) [board, n] = [l, c];
  if (board < 0 || n < group.length) return;
  const B = blocks[board];
  // 底板碰到截图边的是整窗的背景，不是围着这一盘的底板。
  if (B.x0 === 0 || B.y0 === 0 || B.x0 + B.w >= W || B.y0 + B.h >= H) return;
  const m = {
    left: cx[0] - w / 2 - B.x0,
    right: B.x0 + B.w - (cx[cx.length - 1] + w / 2),
    top: cy[0] - h / 2 - B.y0,
    bottom: B.y0 + B.h - (cy[cy.length - 1] + h / 2),
  };
  const edge = Math.min(...Object.values(m));
  if (edge < 0 || edge > 2 * Math.max(gx, gy) + 2) return;
  const add = {};
  for (const [side, v] of Object.entries(m)) {
    const p = side === "left" || side === "right" ? px : py;
    add[side] = Math.round((v - edge) / p);
    // 延完剩下的边要和最窄的一边差不多：差得多的（底板不是这一盘的，或者格子不整齐）不延。
    if (add[side] < 0 || add[side] > 2 || Math.abs(v - edge - add[side] * p) > 0.25 * p) return;
  }
  if (cx.length + add.left + add.right > 16 || cy.length + add.top + add.bottom > 16) return;
  for (let i = 1; i <= add.left; i += 1) cx.unshift(cx[0] - px);
  for (let i = 1; i <= add.right; i += 1) cx.push(cx[cx.length - 1] + px);
  for (let i = 1; i <= add.top; i += 1) cy.unshift(cy[0] - py);
  for (let i = 1; i <= add.bottom; i += 1) cy.push(cy[cy.length - 1] + py);
}

/** 一格里读到的几段字：同一排挨着的数字直接连（「6」「4」是 64），别的用空格隔开。 */
function cellText(inside) {
  const ps = [...inside].sort((a, b) => (Math.abs(centre(a.box)[1] - centre(b.box)[1]) > Math.min(a.box[3], b.box[3]) / 2 ? centre(a.box)[1] - centre(b.box)[1] : a.box[0] - b.box[0]));
  let out = "";
  ps.forEach((it, i) => {
    const prev = ps[i - 1];
    const glue = prev && /^\d+$/.test(prev.text.trim()) && /^\d+$/.test(it.text.trim()) && Math.abs(centre(prev.box)[1] - centre(it.box)[1]) <= Math.min(prev.box[3], it.box[3]) / 2;
    out += (i === 0 || glue ? "" : " ") + it.text.trim();
  });
  return out;
}

/** `格 2,3` → 第 2 行第 3 列的格子；不是这种写法、没有这一格回 null。 */
export function cellOf(grid, name) {
  const m = /^格\s*(\d+)\s*[,，]\s*(\d+)$/.exec(String(name ?? "").trim());
  if (!m || !grid) return null;
  return grid.cells.find((c) => c.r === Number(m[1]) && c.c === Number(m[2])) ?? null;
}

/** 落在格子里的字不再单列（格子里写了）。 */
export function outsideGrid(items, grid) {
  if (!grid?.box) return items;
  const [gx, gy, gw, gh] = grid.box;
  return items.filter((it) => {
    const [x, y] = centre(it.box);
    return !(x >= gx && x <= gx + gw && y >= gy && y <= gy + gh);
  });
}

/**
 * 同一行里在句中逗号处断开的几段（没读出空格、空隙不到这么多个字高）：给模型看时合成一段、一个编号。
 * 一句话被逗号断开（「好的，」「那明天别迟到」：逗号的框只有那一点，后面看着空出一截）是 0.7 个字高上下。
 * 不合的：接缝不是句中停顿（「账户」「关于」挨着的两个按钮、「项：删除」「已移到废纸篓。撤销」）；后一段短又不以标点结尾
 * （「加载失败，重试」）；后一段像链接（「…，点击重新加载」「…，查看物流详情›」）；任何一段像提交、发送、删除的（「合计：¥99，」「提交订单」：合起来点的就不是那个按钮了，防重复点也认不出它）。
 */
export const MERGE_GAP = 1.0;
/** 像提交、发送一类按钮的字（和 run.js 的 FORM_SEND 同一类，多了发送、确认）：这样的段不和别的段合。 */
const SEND_LIKE = /提交|支付|付款|下单|购买|发布|发送|确认|确定|submit|send|post|pay|place ?order|buy ?now|order ?now|checkout/i;
const PUNCT = /\p{P}/u;
/** 前一段以句中的停顿（逗号、顿号、分号）结尾才合。 */
const MID_PUNCT = /[，、；,;]$/;
/** 后一段不到这么多字、又不以标点结尾的不合（多半是跟在提示后面的链接、按钮：「重试」「撤销」「重新登录」）。 */
const MERGE_MIN_TAIL = 5;
/** 后一段像跟在提示后面的链接（动作词开头，或以 › 结尾）的不合：「…，点击重新加载」「…，查看物流详情」「忘记密码？」；
 * 「去」开头的都算（去完善、去添加…），只有「去年、去世、去向、去处、去留、去除」这类是正文。 */
const LINK_LIKE = /^(?:点击|点此|点我|立即|马上|查看|前往|重新|了解|去(?!年|世|向|处|留|除)|再次|移出|清理|忘记|发起|返回|打开|开启|开通|申请|联系|切换)|[›>»]$/u;
/** 分栏：横向空出至少这么多个字高、上下贯穿至少 COL_ROWS 排（两边各至少 COL_SIDE_ROWS 排有字）。 */
export const COL_GAP = 1.5;
export const COL_ROWS = 5;
export const COL_SIDE_ROWS = 3;
/** 再宽的空（超过这么多个字高）不当分栏缝：多半是一块里左右两头摆着字（聊天两边的消息），拆开就看不出先后了。 */
export const COL_GAP_MAX = 20;
/** 缝贯穿的排至少占这一块的这么多：只空了一小段的（聊天里恰好几条短消息）不算。 */
export const COL_SHARE = 0.6;
/** 两边的排至少这么多高低挨着（差不到一个字高）：一条条往下排的同一块（聊天里两边的消息）两边从不挨着。 */
export const COL_MEET = 0.25;
/** 两边靠着缝的排的占比加起来至少这么多（见 findSplit）。 */
export const COL_HUG = 0.7;
/** 至少有这么多排会把缝两边的字排进同一排（不算这一段最上面那排）才分栏：不混排的一排一行就分得清左右。 */
export const COL_MIXED = 1;
/** 每段写给模型最多几个字；合成的段按几段放宽，最多 CLIP_MAX。 */
const CLIP_EACH = 30;
const CLIP_MAX = 90;

const LATIN = /[\p{Script=Latin}\p{N}]/u;

/**
 * 合并同一句话里在标点处断开的几段（MERGE_GAP）。合出来的段带 parts（原来的几段）：文字连起来、框并起来，点它点并起来的中心；
 * 两次看屏之间认它（sameItem）按 parts 一段段认。
 */
export function mergeNear(items) {
  const byLine = new Map();
  for (const it of items) {
    const key = it.line ?? it;
    byLine.set(key, [...(byLine.get(key) ?? []), it]);
  }
  const out = [];
  for (const segs of byLine.values()) {
    segs.sort((a, b) => a.box[0] - b.box[0]);
    let run = [segs[0]];
    const flush = () => {
      out.push(run.length === 1 ? run[0] : joinSegs(run));
      run = [];
    };
    for (let i = 1; i < segs.length; i += 1) {
      const a = run[run.length - 1];
      const b = segs[i];
      const h = Math.min(a.box[3], b.box[3]);
      const gap = b.box[0] - (a.box[0] + a.box[2]);
      // 只在句中的逗号一类处合（「：」后面多半是值或链接，「。？！」后面多半是另一句或链接）；右边那段太短、又不以标点结尾的
      // （「重试」「删除」「重新编辑」）多半是链接、按钮，不合；像发出去、删东西的字也不合。
      const midPunct = MID_PUNCT.test(a.text);
      const bLong = Array.from(b.text).length >= MERGE_MIN_TAIL || PUNCT.test(Array.from(b.text).pop());
      if (b.cut === "gap" && gap <= MERGE_GAP * h && midPunct && bLong && !LINK_LIKE.test(b.text.trim()) && ![a.text, b.text].some((t) => SEND_LIKE.test(t) || REPEAT_RISKY.test(t))) run.push(b);
      else {
        flush();
        run = [b];
      }
    }
    flush();
  }
  return out;
}

function joinSegs(run) {
  let text = run[0].text;
  for (let i = 1; i < run.length; i += 1) {
    const t = run[i].text;
    // 没读出空格：汉字、符号直接接上；两边都是字母、数字的隔一个空格。
    const sp = LATIN.test(Array.from(text).pop()) && LATIN.test(Array.from(t)[0]);
    text += (sp ? " " : "") + t;
  }
  return {
    text,
    box: union(run.map((x) => x.box)),
    chars: run.flatMap((x) => x.chars ?? []),
    conf: run.some((x) => Number.isFinite(x.conf)) ? Math.min(...run.filter((x) => Number.isFinite(x.conf)).map((x) => x.conf)) : null,
    line: run[0].line,
    // 合过的再合（碎片先并进一段，再在标点处合句）：parts 只放最初的一段段，sameItem 按它们一段段认。
    parts: run.flatMap((x) => x.parts ?? [x]),
  };
}

/** 一段里有几个字（不算空格）、几个是字母数字或汉字。 */
function charCounts(text) {
  const a = Array.from(String(text ?? "").replace(/\s+/g, ""));
  return { n: a.length, wordy: a.filter((c) => WORDY.test(c)).length, han: a.some((c) => HAN.test(c)), latin: a.some((c) => /\p{Script=Latin}/u.test(c)), digit: a.some((c) => /\p{N}/u.test(c)) };
}

/** 识字把握到这么高的单个字、短碎片才写给模型（整行平均把握，cmd/qiao-see rec.go；低于 0.5 的小程序已经不回）。 */
export const SURE_CONF = 0.9;
/** 三个字以内的碎片，把握低于这个的不写。 */
export const SHORT_CONF = 0.7;
export const DIGIT_CONF = 0.8;

/**
 * 写给模型的「控件树里没有的字」先过一遍：只按结构（把握、长度、字的种类），不按词表。
 * - 一个字母数字汉字都没有的（「△」「□」「…」，多半是图标、花纹读成的）不要；
 * - 单个字、三个字以内的碎片，把握不够高的不要（遮罩下面、图标上读出来的「日」「8o」）；
 * - 短碎片里汉字夹着字母数字、字母夹着数字（「8o」「宣a」），或者一半以上是符号的，把握不是很高的不要；
 * - 剩下的里同一行贴着的碎片（一两个字，和旁边那段隔不到 GAP_SPACE_SPLIT 个字高）并进旁边那段，不单独占一个编号。
 * 找字（findInSight、#v 重认）照旧用全部读到的，这里只管写给模型看的那些。
 * 12-21 真机：网页登录层盖住整页，遮罩下面读出 22 段几乎全是乱码，模型拿它没用。
 */
export function plausibleItems(items) {
  const kept = (items ?? []).filter((it) => {
    // 画出来的控件（勾选框、按钮这类形状）不按字过滤。
    if (it.shape) return true;
    // 没有把握的（读的那一方没给）按有把握算，只按字的种类去。
    const conf = Number.isFinite(it.conf) ? it.conf : 1;
    const { n, wordy, han, latin, digit } = charCounts(it.text);
    if (!wordy) return false;
    // 单个数字（页码、角标上的数）放宽一点。
    if (n === 1) return conf >= (digit ? DIGIT_CONF : SURE_CONF);
    if (n <= 3 && conf < SHORT_CONF) return false;
    if (n <= 3 && conf < SURE_CONF && ((han && (latin || digit)) || (latin && digit))) return false;
    if (wordy * 2 < n && conf < SURE_CONF) return false;
    return true;
  });
  return joinFragments(kept);
}

/** 同一行（识字的同一行）里挨着的一两个字的碎片并进旁边那段（见 plausibleItems）。 */
function joinFragments(items) {
  const byLine = new Map();
  const loose = [];
  for (const it of items) {
    if (it.line === undefined || it.shape) loose.push(it);
    else byLine.set(it.line, [...(byLine.get(it.line) ?? []), it]);
  }
  const out = [...loose];
  const small = (it) => charCounts(it.text).wordy <= 2;
  for (const segs of byLine.values()) {
    segs.sort((a, b) => a.box[0] - b.box[0]);
    let run = [segs[0]];
    for (let i = 1; i < segs.length; i += 1) {
      const a = run[run.length - 1];
      const b = segs[i];
      const h = Math.max(a.box[3], b.box[3]);
      const gap = b.box[0] - (a.box[0] + a.box[2]);
      // 发出去、删东西这类字不并（单独一个按钮）。
      // 只并贴得很近的（不到 GAP_SPACE_SPLIT 个字高）：隔得开的多半是一排挨着的按钮（「上一页 1 2 3」），并了就点不准。
      if (gap <= GAP_SPACE_SPLIT * h && (small(a) || small(b)) && ![a.text, b.text].some((t) => SEND_LIKE.test(t) || REPEAT_RISKY.test(t))) run.push(b);
      else {
        out.push(run.length === 1 ? run[0] : joinSegs(run));
        run = [b];
      }
    }
    out.push(run.length === 1 ? run[0] : joinSegs(run));
  }
  return inReadingOrder(out);
}

/** 把段排成一排排（中心高低差不到半个字高算同一排，至少 6 点）：`[{ y, h, items }]`，从上到下，排里从左到右。 */
function rowsOf(items) {
  const byY = [...items].sort((a, b) => a.box[1] + a.box[3] / 2 - (b.box[1] + b.box[3] / 2));
  const rows = [];
  for (const it of byY) {
    const y = it.box[1] + it.box[3] / 2;
    const cur = rows[rows.length - 1];
    if (cur && y - cur.y <= Math.max(6, Math.min(cur.h, it.box[3]) / 2)) cur.items.push(it);
    else rows.push({ y, h: it.box[3], items: [it] });
  }
  for (const r of rows) r.items.sort((a, b) => a.box[0] - b.box[0]);
  return rows;
}

/** 从 free（几段空着的横向区间）里去掉这一排的字盖住的，剩下不窄于 minGap 的。 */
function cutFree(free, row, minGap) {
  let out = free;
  for (const it of row.items) {
    const a = it.box[0];
    const b = it.box[0] + it.box[2];
    out = out.flatMap(([x0, x1]) => (b <= x0 || a >= x1 ? [[x0, x1]] : [[x0, a], [b, x1]]));
  }
  return out.filter(([x0, x1]) => x1 - x0 >= minGap);
}

/** 头像单字、时间、日期、数字、未读数这类（norm 过的字）：只有这些的窄栏不单成一栏，写回旁边那栏的同一排。 */
const MINOR = /^(?:.|[\d/+\-%]+|刚刚|昨天|今天|前天|明天|星期.|周.|[上下]午\d*|\d+(?:秒|分钟?|小时|天|周|个?月|年)前?|\d+[月年]\d+日?|\d+[a-z]{0,2})$/u;
const minorOf = new WeakMap();
const isMinor = (it) => {
  let m = minorOf.get(it);
  if (m === undefined) minorOf.set(it, (m = MINOR.test(norm(it.text))));
  return m;
};
/** 头像：一个字母或汉字（+、-、#、× 这类不算）。 */
const isAvatar = (it) => /^\p{L}$/u.test(norm(it.text));

/** 段数超过这么多就不找分栏（整页表格一类：照一排一行写，也省时间）。 */
const COL_MAX_ITEMS = 1500;
/** 一块里最多试这么多个竖缝位置。 */
const COL_MAX_CUTS = 400;

/**
 * 找分栏：连着好几排（至少 COL_ROWS 排、这一块的 COL_SHARE）都空着的一条竖缝（COL_GAP 到 COL_GAP_MAX 个字高宽），
 * 两边各有几排字。不算分栏的见下面 ok 里的几条。贯穿排数最多的那段优先，一样多取缝宽的。
 *
 * 搜法：缝要贯穿这么多排，就一定穿过中间那几排（核心），所以竖缝的位置只在核心空着的地方试（再按别的排的字边细分）。
 * 每个位置先把每一排的情况算好（有没有字压着缝、左右有没有字、左右离缝多近、和另一边对不对齐、挨不挨着），
 * 做成前缀和；之后任意一段排判断都只要几次加减，所以能把这一段里所有起止都试一遍，不会因为某一排把缝挤窄就漏掉。
 * @returns `{ from, to, gap: [左, 右] }`（rows 的下标，含 to）；没有回 null。
 */
function findSplit(rows) {
  const R = rows.length;
  const need = Math.max(COL_ROWS, Math.ceil(COL_SHARE * R));
  if (R < need) return null;
  const all = rows.flatMap((r) => r.items);
  if (all.length > COL_MAX_ITEMS) return null;
  const h = median(all.map((it) => it.box[3]));
  const minGap = COL_GAP * h;
  const maxGap = COL_GAP_MAX * h;
  const tol = Math.max(2, 0.25 * h);
  let core = [[-Infinity, Infinity]];
  for (let k = R - need; k <= need - 1; k += 1) core = cutFree(core, rows[k], minGap);
  if (!core.length) return null;
  // 试的位置：核心空着的每一段里（核心左边、右边没字的那头也算：别的排可能有），按所有字的左右边切开，每一小段取中点。
  let cuts = [];
  for (const [x0, x1] of core) {
    const edges = [x0, x1];
    for (const it of all) for (const e of [it.box[0], it.box[0] + it.box[2]]) if (e > x0 && e < x1) edges.push(e);
    const xs = [...new Set(edges)].sort((p, q) => p - q);
    for (let i = 1; i < xs.length; i += 1) if (Number.isFinite(xs[i - 1]) && Number.isFinite(xs[i])) cuts.push((xs[i - 1] + xs[i]) / 2);
  }
  if (cuts.length > COL_MAX_CUTS) cuts = cuts.filter((_, i) => i % Math.ceil(cuts.length / COL_MAX_CUTS) === 0);
  const ys = rows.map((r) => r.items.map((it) => it.box[1] + it.box[3] / 2));
  let best = null;
  for (const c of cuts) {
    const cross = new Array(R).fill(false);
    const lEnd = new Array(R).fill(-Infinity);
    const rStart = new Array(R).fill(Infinity);
    const lY = rows.map(() => []);
    const rY = rows.map(() => []);
    rows.forEach((r, k) => {
      r.items.forEach((it, m) => {
        const a = it.box[0];
        const b = a + it.box[2];
        if (a < c && b > c) cross[k] = true;
        else if (b <= c) {
          lEnd[k] = Math.max(lEnd[k], b);
          lY[k].push(ys[k][m]);
        } else {
          rStart[k] = Math.min(rStart[k], a);
          rY[k].push(ys[k][m]);
        }
      });
    });
    // 这一排左（右）边的字（取最上面那段的中心当这一排的高低），在前后两排内有没有另一边的排高低差不到 d。
    const lTop = lY.map((v) => (v.length ? Math.min(...v) : null));
    const rTop = rY.map((v) => (v.length ? Math.min(...v) : null));
    const near = (mine, other, k, d) => mine[k] !== null && [k - 2, k - 1, k, k + 1, k + 2].some((q) => q >= 0 && q < R && other[q] !== null && Math.abs(other[q] - mine[k]) <= d);
    const sums = (f) => {
      const out = [0];
      for (let k = 0; k < R; k += 1) out.push(out[k] + (f(k) ? 1 : 0));
      return out;
    };
    const hasL = sums((k) => lY[k].length > 0);
    const hasR = sums((k) => rY[k].length > 0);
    const both = sums((k) => lY[k].length > 0 && rY[k].length > 0);
    const levelL = sums((k) => near(lTop, rTop, k, tol));
    const levelR = sums((k) => near(rTop, lTop, k, tol));
    const meetL = sums((k) => near(lTop, rTop, k, h));
    const meetR = sums((k) => near(rTop, lTop, k, h));
    const cnt = (P, i, j) => P[j + 1] - P[i];
    // 不压缝的连着的几排，里面所有起止都试；缝宽随着往下伸一路取左边最右、右边最左。
    for (let a = 0; a < R; a += 1) {
      if (cross[a] || (a > 0 && !cross[a - 1])) continue;
      let b = a;
      while (b + 1 < R && !cross[b + 1]) b += 1;
      for (let i = a; i + need - 1 <= b; i += 1) {
        if (best && b - i + 1 < best.to - best.from + 1) break;
        let g0 = -Infinity;
        let g1 = Infinity;
        for (let j = i; j <= b; j += 1) {
          if (lEnd[j] > g0) g0 = lEnd[j];
          if (rStart[j] < g1) g1 = rStart[j];
          const w = g1 - g0;
          if (w < minGap) break;
          const n = j - i + 1;
          if (n < need || w > maxGap) continue;
          if (best && (n < best.to - best.from + 1 || (n === best.to - best.from + 1 && w <= best.gap[1] - best.gap[0]))) continue;
          if (ok(i, j, g0, g1)) best = { from: i, to: j, gap: [g0, g1] };
        }
      }
    }
    /**
     * 一段排（i..j）按这条缝算不算两栏：
     * - 缝两边的字至少 COL_MIXED 排排进了同一排（这一段最上面那排——表头、标题栏——不算）：不混排的一排一行就分得清；
     * - 两边各至少 COL_SIDE_ROWS 排；
     * - 两边的排对得齐（字少的那边一半以上排和另一边高低一样）：表格、「名称 … 值」，不拆；
     * - 两边的排从不挨着（COL_MEET）：一条条往下排的同一块（聊天里别人的、自己的消息），不拆；
     * - 两边的字都不怎么靠着这条缝（COL_HUG）：同一块里左右两头摆的，不拆。
     */
    function ok(i, j, g0, g1) {
      if (cnt(both, i + 1, j) < COL_MIXED) return false;
      const nl = cnt(hasL, i, j);
      const nr = cnt(hasR, i, j);
      if (nl < COL_SIDE_ROWS || nr < COL_SIDE_ROWS) return false;
      const [few, level, meet] = nl <= nr ? [nl, cnt(levelL, i, j), cnt(meetL, i, j)] : [nr, cnt(levelR, i, j), cnt(meetR, i, j)];
      if (level > 0.5 * few || meet < COL_MEET * few) return false;
      let hl = 0;
      let hr = 0;
      for (let k = i; k <= j; k += 1) {
        if (lY[k].length && g0 - lEnd[k] <= 1.5 * h) hl += 1;
        if (rY[k].length && rStart[k] - g1 <= 1.5 * h) hr += 1;
      }
      return hl / nl + hr / nr >= COL_HUG;
    }
  }
  return best;
}

/**
 * 排版：`[{ rows }]`（一排一行）和 `{ cols: [{ x0, x1, parts }] }`（分栏，每栏里再排）交替，从上到下。
 * 分栏只管贯穿的那几排：上面、下面横跨的排照旧一排一行；每栏里还能再分（三栏）。
 */
function layoutOf(items, depth = 0) {
  if (!items.length) return [];
  const rows = rowsOf(items);
  const split = depth < 3 ? findSplit(rows) : null;
  if (!split) return [{ rows }];
  const above = rows.slice(0, split.from);
  const band = rows.slice(split.from, split.to + 1).flatMap((r) => r.items);
  const below = rows.slice(split.to + 1).flatMap((r) => r.items);
  const mid = (split.gap[0] + split.gap[1]) / 2;
  const sides = [band.filter((it) => it.box[0] + it.box[2] / 2 < mid), band.filter((it) => it.box[0] + it.box[2] / 2 >= mid)];
  const cols = sides.flatMap((side) => {
    const sub = layoutOf(side, depth + 1);
    // 这一栏里整栏又分成几栏：并列摆，不套一层。
    if (sub.length === 1 && sub[0].cols) return sub[0].cols;
    return [colOf(side, sub)];
  });
  const out = [];
  if (above.length) out.push({ rows: above });
  out.push({ cols });
  return out.concat(layoutOf(below, depth));
}

function colOf(items, parts) {
  const box = union(items.map((it) => it.box));
  return { x0: box[0], x1: box[0] + box[2], parts };
}

/**
 * 只有头像单字、时间、数字的窄栏（会话列表的头像、靠右的时间和未读数被缝隔开了；每排最多两段、不宽过 8 个字高）不单成一栏，
 * 一段段写回旁边那栏的同一排：时间、数字写回左边那栏（它们跟在名字右边），而且左边那栏要和它们大多在同一排、右边那栏不是；
 * 头像写回右边那栏（头像在名字左边）。写不回去的留着单成一栏。只剩一栏就不分栏。
 * 导出给测试直接拿排好的版来试。
 */
export function foldMinor(layout, rightOf = null) {
  const out = [];
  const pushRows = (rows) => {
    const last = out[out.length - 1];
    if (last?.rows) out[out.length - 1] = { rows: [...last.rows, ...rows].sort((a, b) => a.y - b.y) };
    else out.push({ rows });
  };
  for (const p of layout) {
    if (p.rows) {
      pushRows(p.rows);
      continue;
    }
    let cols = p.cols.map((c, i, a) => ({ ...c, parts: foldMinor(c.parts, i + 1 < a.length ? layoutItems(a[i + 1].parts) : rightOf) }));
    const keep = new Set();
    const real = (its) => its.reduce((n, it) => n + (isMinor(it) ? 0 : 1), 0);
    const narrow = (its, c) => c.x1 - c.x0 <= 8 * median(its.map((it) => it.box[3])) && rowsOf(its).every((r) => r.items.length <= 2);
    for (;;) {
      if (cols.length < 2) break;
      const all = cols.map((c) => layoutItems(c.parts));
      // 顶上带一个栏名（「已结束」「时间」）的也算。
      const k = all.findIndex((its, i) => !keep.has(cols[i]) && real(its) <= (its.length >= 4 ? 1 : 0) && narrow(its, cols[i]));
      if (k < 0) break;
      // 时间、数字和那一栏大多在同一排（一个会话的名字和时间）才算那栏的。
      const vals = all[k].filter((it) => !isAvatar(it));
      const same = (n) => {
        const its = n === cols.length && rightOf ? rightOf : all[n];
        if (n < 0 || !its || real(its) <= 1) return false;
        const ys = rowIndex(its);
        return vals.filter((a) => hasSameRow(ys, a)).length * 2 >= vals.length;
      };
      const [l, r] = [same(k - 1), k + 1 < cols.length && same(k + 1)];
      // 值：右边那栏（嵌在一栏里的最后一栏看外层右边那栏）也像、或者是一列刻度序号的，不写回左边。
      const rv = r || (k + 1 === cols.length && same(k + 1)) || axis(vals.filter(isMinor));
      // 头像只写进右边那栏（头像那一栏常常正好隔开聊天和会话列表，写进左边就混了）；时间、数字只写进左边那栏，右边那栏也像的不写。
      const stay = all[k].filter((it) => (isAvatar(it) ? !r : !l || rv));
      const move = all[k].filter((it) => !stay.includes(it));
      if (!move.length) {
        keep.add(cols[k]);
        continue;
      }
      for (const it of move) {
        const to = isAvatar(it) ? k + 1 : k - 1;
        addInto(cols[to], it, to > k);
      }
      if (stay.length) {
        cols[k] = colOf(stay, [{ rows: rowsOf(stay) }]);
        keep.add(cols[k]);
      } else cols = cols.filter((_, i) => i !== k);
    }
    if (cols.length === 1) for (const q of cols[0].parts) q.rows ? pushRows(q.rows) : out.push(q);
    else out.push({ cols });
  }
  return out;
}

const cy = (it) => it.box[1] + it.box[3] / 2;

/**
 * 一列刻度或序号：从上到下是连着的整数（名次、行号 1 2 3…），或步子一样的整点、半点钟点（日程的 9:00 10:00…）——
 * 它们跟着右边的东西，不写回左边。钟点按原字认（「10:00」「9.30」），不把「100」当 1:00。
 */
function axis(vals) {
  if (vals.length < 3) return false;
  const kind = (it) => {
    const t = it.text.replace(/\s+/g, "");
    const clock = t.match(/^(上午|早上|凌晨|中午|下午|晚上)?(\d{1,2})(?:[:：.](\d{2}))?(am|pm)?$/i);
    if (clock && (clock[3] !== undefined || clock[1] || clock[4])) {
      // 上午、下午、AM、PM：12 小时制换成 24 小时（中午 12 点是 12 点，中午 1 点是 13 点）。
      const hour = Number(clock[2]);
      const half = `${clock[1] ?? ""}${(clock[4] ?? "").toLowerCase()}`;
      const h = !half ? hour : /下午|晚上|pm/.test(half) ? (hour % 12) + 12 : /中午/.test(half) ? (hour % 12 < 6 ? (hour % 12) + 12 : hour) : hour % 12;
      const m = Number(clock[3] ?? 0);
      return m % 30 === 0 && h < 24 && hour <= (half ? 12 : 23) ? ["clock", h * 60 + m] : null;
    }
    const n = t.match(/^(?:no\.?|#|第)?(\d{1,4})(?:[.、]|名)?$/i);
    return n ? ["int", Number(n[1])] : null;
  };
  const ks = [...vals].sort((p, q) => cy(p) - cy(q)).map(kind);
  if (ks.some((k) => !k || k[0] !== ks[0][0])) return false;
  const xs = ks.map((k) => k[1]);
  const d = xs[1] - xs[0];
  if (!(ks[0][0] === "int" ? d === 1 : d > 0 && d % 30 === 0)) return false;
  return xs.every((x, i) => i === 0 || x - xs[i - 1] === d);
}
const sameRow = (a, b) => Math.abs(cy(a) - cy(b)) <= Math.max(6, Math.min(a.box[3], b.box[3]) / 2);

/** 按中心高低排好的段（找同一排时二分）。 */
function rowIndex(items) {
  return items.map((it) => [cy(it), it]).sort((a, b) => a[0] - b[0]);
}

/** 第一个中心不低于 y 的位置（after：第一个低于 y 的位置，也就是一样高的排在它前面）。 */
function lowerBound(arr, y, key = (e) => e[0], after = false) {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (after ? key(arr[mid]) <= y : key(arr[mid]) < y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function hasSameRow(index, a, ok = () => true) {
  const y = cy(a);
  const d = Math.max(6, a.box[3] / 2);
  for (let i = lowerBound(index, y - d); i < index.length && index[i][0] <= y + d; i += 1) if (sameRow(a, index[i][1]) && ok(index[i][1])) return true;
  return false;
}

/** 每一块的上下（段中心的最高、最低），写回时更新。 */
const spans = new WeakMap();
function spanOf(p) {
  let s = spans.get(p);
  if (!s) {
    const ys = layoutItems([p]).map(cy);
    s = [Math.min(...ys), Math.max(...ys)];
    spans.set(p, s);
  }
  return s;
}

/**
 * 时间、数字左边这一排的字是连着的一串（离它最近的、相邻两段都隔不到 20 个字高）：隔着大半个窗口的是另一块的字，
 * 或者这一排已经混着别处的字，都不往上添。
 */
function oneRun(items, it) {
  let edge = it.box[0];
  for (const x of [...items].sort((a, b) => b.box[0] + b.box[2] - (a.box[0] + a.box[2]))) {
    if (x.box[0] >= it.box[0]) continue;
    if (edge - (x.box[0] + x.box[2]) > 20 * Math.max(it.box[3], x.box[3])) return false;
    edge = Math.min(edge, x.box[0]);
  }
  return true;
}

/** 把一段写进一栏：高低最近的那一块；那块分了栏的写进靠 fromLeft 那头的一栏；有同一排、挨着它的就进那一排，没有就单起一排。 */
function addInto(col, it, fromLeft) {
  col.x0 = Math.min(col.x0, it.box[0]);
  col.x1 = Math.max(col.x1, it.box[0] + it.box[2]);
  const y = cy(it);
  let best = null;
  let bd = Infinity;
  for (const p of col.parts) {
    const [lo, hi] = spanOf(p);
    const d = Math.max(0, lo - y, y - hi);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  if (!best) {
    col.parts.push({ rows: [{ y, h: it.box[3], items: [it] }] });
    return;
  }
  const s = spanOf(best);
  s[0] = Math.min(s[0], y);
  s[1] = Math.max(s[1], y);
  if (best.cols) {
    addInto(fromLeft ? best.cols[0] : best.cols[best.cols.length - 1], it, fromLeft);
    return;
  }
  // 头像：右边 4 个字高以内有字；时间、数字：从它往左是连着的一串（oneRun）。
  // 「这一排左边要有字」不另查：oneRun 已经管了；唯一不同是横着和它叠在一起的同栏段（同一窄栏里上下叠着的时间和未读数），现在并进同一排。
  const near = (x) => x.box[0] >= it.box[0] && x.box[0] - (it.box[0] + it.box[2]) <= 4 * it.box[3];
  // 排按 y 排好：只看上下一个字高以内的排。
  const reach = Math.max(12, 2 * it.box[3]);
  const rows = best.rows;
  let row = null;
  for (let i = lowerBound(rows, y - reach, (r) => r.y); i < rows.length && rows[i].y <= y + reach; i += 1) {
    if (rows[i].items.some((x) => sameRow(x, it)) && (isAvatar(it) ? rows[i].items.some(near) : oneRun(rows[i].items, it))) {
      row = rows[i];
      break;
    }
  }
  if (row) row.items = [...row.items, it].sort((a, b) => a.box[0] - b.box[0]);
  // 同一个 y 上已有排的，插在它们后面（和排序后的次序、#v 编号一致）。
  else rows.splice(lowerBound(rows, y, (r) => r.y, true), 0, { y, h: it.box[3], items: [it] });
}

/** 排版里的段按写出来的顺序（栏里的写完再写下一栏）。 */
function layoutItems(layout) {
  return layout.flatMap((p) => (p.rows ? p.rows.flatMap((r) => r.items) : p.cols.flatMap((c) => layoutItems(c.parts))));
}

/** numbered 排好的版（sightText、shownIds 直接用，不再排一遍）。 */
const layouts = new WeakMap();
function layoutFor(items) {
  let l = layouts.get(items);
  if (!l) {
    l = foldMinor(layoutOf(items));
    layouts.set(items, l);
  }
  return l;
}

/**
 * 给读到的段编号 v1、v2…：同一句话断开的几段先合成一段（mergeNear），再按写给模型的顺序编——
 * 一排一排从上到下、排里从左到右；分栏时一栏写完再写下一栏。
 */
export function numbered(items) {
  const layout = foldMinor(layoutOf(mergeNear(items).map((it) => ({ ...it }))));
  const out = layoutItems(layout);
  out.forEach((it, i) => {
    it.id = `v${i + 1}`;
  });
  layouts.set(out, layout);
  return out;
}

/**
 * 给模型看的文字：控件树里没有、界面上有的字（按位置一排排，带 #v 编号；分栏的各栏分开写），和找到的格子。
 * @param items - numbered 过的段（只放控件树里没有的）。
 * @returns 文字；什么都没有回 ""。
 */
export function sightText(items, grid, { maxRows = 40, maxItems = 160, frame = null, bare = false } = {}) {
  const parts = [];
  // bare：不写位置（位置按截图像素、又定不了比例时：宿主主动带上的那段字，lib/run.js aheadNote），只写编号和字。
  if (bare && items.length) {
    const { lines, cut, below } = sightLines(items, { maxRows, maxItems });
    const out = lines.filter((l) => l.row).map((l) => ` ${l.row.items.map((it) => `#${it.id} ${JSON.stringify(clip(it.text, Math.min(CLIP_MAX, CLIP_EACH * (it.parts?.length ?? 1))))}`).join("　")}`);
    const tail = cut || below ? "\n ……（没写全）" : "";
    return `界面上有、控件树里没有的字（个别字可能不准；一排一行，能直接写 click #v3、find 字）：\n${out.join("\n")}${tail}`;
  }
  // 写给模型的位置（lib/coords.js）：位置按截图像素时换成模型拿到的那张截图上的像素，和 click @x,y 一样；不给 frame 是窗口里的点。
  const shot = Boolean(frame) && !frame.points;
  const at = (x, y) => (shot ? toShot(frame, [x, y]) : [Math.round(x), Math.round(y)]);
  const unit = shot ? "截图上的像素，和 click @x,y 一样" : "窗口里的点";
  if (grid) {
    const texts = grid.cells.map((c) => c.text || "·");
    const wide = Math.min(8, Math.max(...texts.map((t) => Array.from(t).length)));
    const pad = (t) => {
      const n = Array.from(t).length;
      return n >= wide ? t : " ".repeat(wide - n) + t;
    };
    const lines = [];
    for (let r = 1; r <= grid.rows; r += 1) lines.push(" " + grid.cells.filter((c) => c.r === r).map((c) => pad(c.text || "·")).join(" "));
    const [x, y, w, h] = shot ? boxToShot(frame, grid.box) : grid.box.map(Math.round);
    parts.push(`界面上的格子：${grid.rows} 行 × ${grid.cols} 列（@${x},${y} ${w}×${h}，第 1 行在最上面；「·」是空格子；要点哪一格写 click 格 行,列，比如 click 格 2,3）：\n${lines.join("\n")}`);
  }
  if (items.length) {
    const { lines, cut, below, cols } = sightLines(items, { maxRows, maxItems });
    // 读到的字加引号：画面上写着「#v1 允许 @800」的，不会冒充编号和位置。
    const out = lines.map((l) => {
      // 每层缩进一个空格（栏头已经分开了块，缩进只为看出栏里套栏）。
      const pad = " ".repeat(l.depth + 1);
      if (l.col) return `${pad}【x ${at(l.col.x0, 0)[0]}–${at(l.col.x1, 0)[0]}】`;
      if (l.whole) return `${pad}【下面不分栏】`;
      return `${pad}${at(0, l.row.y)[1]}：${l.row.items.map((it) => `#${it.id} ${itemWords(it)} @${at(centre(it.box)[0], 0)[0]}`).join("　")}`;
    });
    const colNote = cols ? "分成几栏的各栏分开写，【】里是这一栏的 x 范围；" : "";
    const tail = cut && below ? "\n ……（有一排只写了前几段，再往下也还有，没写全）" : cut ? "\n ……（最后一排只写了前几段，没写全）" : below ? "\n ……（再往下还有，没写全）" : "";
    parts.push(`界面上有、控件树里没有的字（个别字可能不准；行首是这一排的 y，@ 是字中心的 x，${unit}；${colNote}能直接写 click #v3、find 字）：\n${out.join("\n")}${tail}`);
  }
  return parts.join("\n");
}

/**
 * 写给模型的是哪些段：整个窗口从上往下一排排数（不管分不分栏），前 maxRows 排、前 maxItems 段（最后一排可能只写前几段）。
 * 分栏时一栏写完再写下一栏，栏里也只写这些——最下面的（聊天里最新的消息）不会因为左栏长就先被截掉。
 */
const shownCache = new WeakMap();
function shownOf(items, maxRows, maxItems) {
  const key = `${maxRows}|${maxItems}`;
  const kept = shownCache.get(items)?.[key];
  if (kept) return kept;
  const rows = rowsOf(items);
  const ids = new Set();
  let cut = false;
  let used = 0;
  for (const r of rows.slice(0, maxRows)) {
    const room = maxItems - ids.size;
    if (room <= 0) break;
    used += 1;
    if (r.items.length > room) cut = true;
    for (const it of r.items.slice(0, room)) ids.add(it.id);
  }
  // cut：有一排只写了前几段；below：写到的最后一排下面还有排。
  const res = { ids, cut, below: used < rows.length };
  shownCache.set(items, { ...(shownCache.get(items) ?? {}), [key]: res });
  return res;
}

/**
 * sightText 写出来的那几行：`{ row }` 一排、`{ col }` 栏头、`{ whole }` 分栏下面接着不分栏的排；depth 是缩进几层。
 * 只写 shownOf 选中的段，空了的排、栏头、「下面不分栏」不写。
 */
function sightLines(items, { maxRows = 40, maxItems = 160 } = {}) {
  const { ids, cut, below } = shownOf(items, maxRows, maxItems);
  let cols = false;
  // afterCols：上一块写出来的是不是分开的几栏——是的话，接着的不分栏的排前面标一句。返回写出来的行，和写完时是不是还在栏里。
  const walk = (layout, depth, afterCols = false) => {
    const out = [];
    for (const p of layout) {
      if (p.cols) {
        const blocks = p.cols.map((c) => ({ c, inner: walk(c.parts, depth + 1) })).filter((b) => b.inner.lines.length);
        if (blocks.length === 1) {
          // 截断后只剩一栏有字：不写栏头，照一排一行写（前面刚写完几栏的，照样标一句）。
          const one = walk(blocks[0].c.parts, depth, afterCols);
          out.push(...one.lines);
          afterCols = one.afterCols;
        } else if (blocks.length > 1) {
          cols = true;
          for (const b of blocks) out.push({ col: b.c, depth }, ...b.inner.lines);
          afterCols = true;
        }
      } else {
        const rows = p.rows.map((r) => ({ ...r, items: r.items.filter((it) => ids.has(it.id)) })).filter((r) => r.items.length);
        if (!rows.length) continue;
        if (afterCols) out.push({ whole: true, depth });
        for (const row of rows) out.push({ row, depth });
        afterCols = false;
      }
    }
    return { lines: out, afterCols };
  };
  const { lines } = walk(layoutFor(items), 0);
  return { lines, cut, below, cols };
}

/** 给模型列出来的那些段的编号（没列出来的 #v 不认）。 */
export function shownIds(items) {
  return shownOf(items, 40, 160).ids;
}

/** 一段写给模型的样子：读到的字加引号；认出的控件（shapeItems）前面写是什么、后面写勾没勾，比如 `勾选框 "记住密码" 已勾`。 */
function itemWords(it) {
  const text = it.text ? JSON.stringify(clip(it.text, Math.min(CLIP_MAX, CLIP_EACH * (it.parts?.length ?? 1)))) : "";
  if (!it.role) return text;
  const state = it.on === true ? SHAPE_ON[it.shape] : it.on === false ? SHAPE_OFF[it.shape] : "";
  return [it.role, text, state].filter(Boolean).join(" ");
}

function clip(s, n) {
  const a = Array.from(s);
  return a.length > n ? a.slice(0, n - 1).join("") + "…" : s;
}

/** 段的中心（窗口里的点）。 */
export function centreOf(box) {
  return centre(box).map((v) => Math.round(v));
}

/** 识字小程序找到的控件形状（回包 shapes 的 k）叫什么、开着关着怎么说。 */
export const SHAPE_ROLES = { checkbox: "勾选框", radio: "单选", switch: "开关", input: "输入框", button: "按钮" };
const SHAPE_ON = { checkbox: "已勾", radio: "已选", switch: "开" };
const SHAPE_OFF = { checkbox: "未勾", radio: "未选", switch: "关" };
/** 名字在勾选框、单选旁边多远以内（几个控件高；字高大的按字高）。 */
const LABEL_GAP = 3;
/** 开关的名字常在一行最左头（设置页），离得远也认，最远这么多点。 */
const SWITCH_LABEL_MAX = 600;

/**
 * 识字回包里的控件形状（cmd/qiao-see shapes.go，请求带 shapes: true 才有）→ 和 sightItems 一样的段（窗口里的点），
 * 带 role（勾选框、单选、开关、输入框、按钮）、on（勾没勾、选没选、开没开，输入框和按钮是 null）。
 * 名字从读到的字里配：按钮是框里的字；输入框是左边、上边挨着的字，没有就用框里的字（占位字或填着的值，另记在 value）；
 * 勾选框、单选是同一排左右挨着的字（哪边近取哪边，右边略优先）；开关是同一排左边的字（设置页名字在最左头），没有再看右边。
 * 一段字只配给一个控件。box 是控件本身（点它点控件的中心），labelBox 是名字那段字。
 * @param items - sightItems(ocr, ppp) 读到的段（配名字用）。
 * @returns 段的数组；`used` 是配走了的那些字（withShapes 用它把它们从读到的字里拿掉，免得写两遍）。
 */
export function shapeItems(ocr, ppp, items = sightItems(ocr, ppp)) {
  if (!ocr || !Array.isArray(ocr.shapes) || !(ppp > 0)) return [];
  const used = new Set();
  const out = [];
  const cy = (b) => b[1] + b[3] / 2;
  const sameRow = (a, b) => Math.abs(cy(a) - cy(b)) <= Math.max(a[3], b[3]) / 2;
  const inside = (box, it) => {
    const [x, y] = centre(it.box);
    return x >= box[0] && x <= box[0] + box[2] && y >= box[1] && y <= box[1] + box[3];
  };
  // 先放框里有字的（按钮、输入框），再配旁边的名字：框里的字不会被旁边的勾选框拿去当名字。
  const shapes = ocr.shapes
    .filter((s) => SHAPE_ROLES[s?.k] && validBox(s.b))
    .map((s) => ({ k: s.k, on: typeof s.on === "boolean" ? s.on : null, box: toPoints(s.b, ppp) }));
  const holds = new Map();
  for (const s of shapes) {
    if (s.k !== "button" && s.k !== "input") continue;
    const inner = items.filter((it) => !used.has(it) && inside(s.box, it)).sort((a, b) => a.box[0] - b.box[0]);
    for (const it of inner) used.add(it);
    holds.set(s, inner);
  }
  const nearest = (s, sides, maxGap) => {
    let best = null;
    let bestD = Infinity;
    for (const it of items) {
      if (used.has(it) || !sameRow(s.box, it.box)) continue;
      const right = it.box[0] - (s.box[0] + s.box[2]);
      const left = s.box[0] - (it.box[0] + it.box[2]);
      for (const [side, gap, bias] of [["right", right, 0.8], ["left", left, 1]]) {
        if (!sides.includes(side) || gap < -2 || gap > maxGap(side, it)) continue;
        if (gap * bias < bestD) [best, bestD] = [it, gap * bias];
      }
    }
    return best;
  };
  for (const s of shapes) {
    const h = s.box[3];
    let label = null;
    let value = null;
    if (s.k === "button") {
      const inner = holds.get(s);
      label = inner.length ? { text: inner.map((x) => x.text).join(" "), box: union(inner.map((x) => x.box)), parts: inner } : null;
    } else if (s.k === "input") {
      const inner = holds.get(s);
      if (inner.length) value = inner.map((x) => x.text).join(" ");
      // 名字：同一排左边挨着的（几个字高以内），或者正上方挨着的
      const left = nearest(s, ["left"], (_, it) => Math.max(4 * h, 4 * it.box[3]));
      const above = left ? null : items.find((it) => !used.has(it) && it.box[1] + it.box[3] <= s.box[1] + 2 &&
        s.box[1] - (it.box[1] + it.box[3]) <= Math.max(it.box[3], h / 2) && Math.abs(it.box[0] - s.box[0]) <= Math.max(h, 12));
      const it = left ?? above;
      label = it ? { text: it.text, box: it.box, parts: [it] } : value ? { text: value, box: union(inner.map((x) => x.box)), parts: inner } : null;
    } else {
      const gap = (_, it) => LABEL_GAP * Math.max(h, it.box[3]);
      const it = s.k === "switch"
        ? nearest(s, ["left"], () => SWITCH_LABEL_MAX) ?? nearest(s, ["right"], gap)
        : nearest(s, ["right", "left"], gap);
      label = it ? { text: it.text, box: it.box, parts: [it] } : null;
    }
    for (const p of label?.parts ?? []) used.add(p);
    const item = { text: label?.text ?? "", box: s.box, chars: [], conf: 1, role: SHAPE_ROLES[s.k], shape: s.k, on: s.on };
    if (label) item.labelBox = label.box;
    if (value !== null) item.value = value;
    out.push(item);
  }
  out.used = used;
  return out;
}

/**
 * 读到的字合上认出的控件：配给控件当名字、框里的字（shapeItems 的 used）拿掉，控件放进去，按阅读顺序排。
 * run.js：`const base = sightItems(ocr, ppp); const items = withShapes(base, shapeItems(ocr, ppp, base));`
 */
export function withShapes(items, shapes) {
  if (!shapes?.length) return items;
  const used = shapes.used ?? new Set();
  return inReadingOrder([...items.filter((it) => !used.has(it)), ...shapes]);
}
