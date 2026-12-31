/**
 * 界面上的块（一块块的图标、卡片、格子，可能叠着放）：识字小程序的「认图块」（cmd/qiao-see/tiles.go）
 * 认出的块 → 窗口里的点、写给模型的一段字、按 #t3 / 块 行,列 找回要点的那一块。
 *
 * 只说哪些块的图案一样（同一个字母）、哪些上面没压着（能点）、谁压着谁；不说画的是什么，也不按哪个游戏的规则判断
 * （凑几个算消、能不能连上，模型按看到的游戏自己定）。位置一律是窗口里的点；写给模型时和 click @x,y 一样换算（lib/coords.js）。
 */
import { boxToShot, toShot } from "./coords.js";

/** 块少于这么多不算一局（几个圆角按钮、几张卡片）。 */
const MIN_TILES = 6;
/**
 * 一局正在进行（同一个窗口上一次认出过块）、块的大小也和上一次差不多时，少到这么多也算（12-19 复审：一局快消完、剩不到
 * 6 块时认不出来，解法以为消完了写 done，点剩下的块之前核对也过不去）。大小要对得上：结算框的几个按钮和块不一样大，不当成块。
 */
const MIN_TILES_LEFT = 2;
/** 和上一次的块算「差不多大」：宽、高各差不过这么多（比例）。 */
const UNIT_SLACK = 0.15;
/** 多过这么多不算一局：一页字被一个个当成块了（12-18 普通界面 130 张：认出的「块」都上千）。 */
const MAX_TILES = 400;
/** 每块至少这么大（窗口里的点）：字一个才 8–11 点，游戏的块 20 点往上（12-18 量的：普通界面 0/130 过这道）。 */
export const MIN_UNIT_PT = 20;
/**
 * 收集槽里有什么写不写给模型（也交不交给 policy 程序）。12-19 先关过一阵：小程序认槽的内容不准（开局空槽报了 2 块、
 * 槽里的块和盘上同图案的用了不同字母）；tiles.go 修好（空格子、闪光不算块，槽里的块按盘上的字母归类，带 cap）后打开。
 * 再出错的「槽里已有」会让模型按错的去凑，到时候关这里。
 */
const SLOT_CONTENTS = true;
/** 写给模型的「能点」最多列几块；再多的只写数。 */
const MAX_LISTED = 60;

/**
 * 小程序的回复 → 窗口里的点。
 * @param res - `{ ok, size: [w, h], unit, tiles: [{ id, b, vis, type, tc, top, z, under, dim }], slot? }`；
 *   slot 是收集槽（叠层消除这类：点了的块收进底下一排，凑够几个一样的消掉）：`{ b, tiles: [{ type, … }], cap? }`，
 *   槽里的块点不了，不在 tiles 里。
 * @param win - 窗口边框（点），宽对应截图的宽。
 * @param opts - `{ prev }`：同一个窗口上一次认出的块（tilesFrom 的结果）；有、块又一样大时，剩 MIN_TILES_LEFT 块也算一局。
 * @returns `{ unit, tiles, flat, lattice, slot }`（slot：`{ box, types, cap }`，types 按从左到右、SLOT_CONTENTS 关着是 null；没有槽 slot 是 null）；没有一局块回 null。
 */
export function tilesFrom(res, win, { prev = null } = {}) {
  if (!res?.ok || !Array.isArray(res.tiles) || !Array.isArray(res.size) || !(res.size[0] > 0) || !(win?.width > 0)) return null;
  if (!(res.unit?.[0] > 0) || !(res.unit?.[1] > 0)) return null;
  const ppp = res.size[0] / win.width;
  const pt = (v) => v / ppp;
  const near = (a, b) => a > 0 && b > 0 && Math.abs(a - b) <= UNIT_SLACK * Math.max(a, b);
  const going = Array.isArray(prev?.unit) && prev.tiles?.length > 0 && near(prev.unit[0], pt(res.unit[0])) && near(prev.unit[1], pt(res.unit[1]));
  if (res.tiles.length < (going ? MIN_TILES_LEFT : MIN_TILES)) return null;
  if (res.tiles.length > MAX_TILES || Math.min(pt(res.unit[0]), pt(res.unit[1])) < MIN_UNIT_PT) return null;
  const slot = slotOf(res.slot, pt);
  // 槽里的块小程序本来就不放进 tiles；万一还在（中心落在槽里），也不算能点的块。
  const inSlot = (b) => slot && b[0] + b[2] / 2 >= slot.box[0] && b[0] + b[2] / 2 <= slot.box[0] + slot.box[2] && b[1] + b[3] / 2 >= slot.box[1] && b[1] + b[3] / 2 <= slot.box[1] + slot.box[3];
  const tiles = res.tiles.filter((t) => Array.isArray(t.b) && !inSlot(t.b.map(pt))).map((t) => ({
    id: `t${t.id + 1}`,
    raw: t.id,
    box: t.b.map(pt),
    vis: t.vis ?? 1,
    type: typeof t.type === "string" && t.type ? t.type : null,
    top: t.top !== false,
    z: t.z ?? 0,
    under: (t.under ?? []).map((u) => `t${u + 1}`),
    dim: Boolean(t.dim),
  }));
  const flat = tiles.every((t) => t.z === 0 && !t.under.length);
  const unit = [pt(res.unit[0]), pt(res.unit[1])];
  const lattice = flat ? latticeOf(tiles, unit) : null;
  if (!lattice && tiles.length >= 16) {
    const area = alignedArea(tiles, unit);
    if (area) return { unit, ...area, flat: true, slot: null };
  }
  return { unit, tiles, flat, lattice, slot };
}

// 外围按钮、侧栏也可能和主体等大。先按两个方向找连续排列且有多项支持的行列，
// 再用矩形内的全部对象核对。区域内有遮挡、重叠或歪斜时不把它当成平铺布局。
function alignedArea(tiles, unit) {
  const mid = (t, d) => t.box[d] + t.box[d + 2] / 2;
  function span(items, d, minimum) {
    const lines = [];
    const size = unit[d];
    for (const v of items.map((t) => mid(t, d)).sort((a, b) => a - b)) {
      if (!lines.length || v - lines.at(-1)[0] > size * 0.2) lines.push([]);
      lines.at(-1).push(v);
    }
    let run = [], best = [];
    for (const line of lines) {
      if (line.length < minimum) continue;
      const v = line[Math.floor(line.length / 2)];
      const gap = (v - run.at(-1)) / size;
      if (gap < 0.85 || gap > 1.35) run = [];
      run.push(v);
      if (run.length > best.length) best = run;
    }
    if (best.length < 4) return null;
    return (t) => mid(t, d) >= best[0] - size / 2 && mid(t, d) <= best.at(-1) + size / 2;
  }
  const hidden = tiles.filter((t) => !t.top);
  const top = tiles.filter((t) => t.top && !t.z && !t.under.length &&
    !hidden.some((other) => Math.abs(mid(other, 0) - mid(t, 0)) < unit[0] * 2 && Math.abs(mid(other, 1) - mid(t, 1)) < unit[1] * 0.25));
  const inRows = span(top, 1, 4);
  if (!inRows) return null;
  const inCols = span(tiles.filter(inRows), 0, 1);
  if (!inCols) return null;
  const inside = tiles.filter((t) => inRows(t) && inCols(t));
  if (inside.length < Math.max(16, tiles.length * 0.4) || inside.some((t) => !t.top)) return null;
  const ids = new Set(inside.map((t) => t.id));
  if (inside.some((t) => t.under.some((id) => ids.has(id)))) return null;
  const core = inside.map((t) => ({ ...t, z: 0, under: [] }));
  const lattice = latticeOf(core, unit);
  if (!lattice || core.length < lattice.rows * lattice.cols * 0.6) return null;
  return { tiles: core, lattice };
}

/** 小程序回的收集槽 → `{ box, types, cap }`（窗口里的点；types 按从左到右）；没有或不像样回 null。 */
function slotOf(raw, pt) {
  if (!raw || !Array.isArray(raw.b) || raw.b.length !== 4 || !(raw.b[2] > 0) || !(raw.b[3] > 0)) return null;
  const inside = (Array.isArray(raw.tiles) ? raw.tiles : []).filter((t) => Array.isArray(t?.b)).sort((a, b) => a.b[0] - b.b[0]);
  const cap = Number.isInteger(raw.cap) && raw.cap > 0 ? raw.cap : null;
  return { box: raw.b.map(pt), boxes: inside.map((t) => t.b.map(pt)), types: SLOT_CONTENTS ? inside.map((t) => (typeof t.type === "string" && t.type ? t.type : "?")) : null, cap };
}

/** 收集槽那一行：槽里已有的块（字母和盘上的一样）、还空几格；没有槽回 ""。 */
function slotLine(slot) {
  if (!slot?.types) return "";
  const room = slot.cap ? `，一共 ${slot.cap} 格，还空 ${Math.max(0, slot.cap - slot.types.length)} 格` : "";
  return slot.types.length ? `  收集槽里已有（点不了；字母和上面的对应）：${slot.types.join(" ")}${room}` : `  收集槽是空的${room}`;
}

/**
 * 不分层的一盘块排成网格（图标格、卡片墙这类）：每块落在第几行第几列；排不成规整的网格回 null。
 * 行距、列距按最近的两条线定，整行、整列空着的照样留位置（「·」）：成对连线的盘面要看得出哪里是空的（12-18 复审：中间空一列写成少一列，
 * 「块 1,3」点到了第 4 列）。
 */
function latticeOf(tiles, unit) {
  const centres = tiles.map((t) => [t.box[0] + t.box[2] / 2, t.box[1] + t.box[3] / 2]);
  const lines = (vals, size) => {
    const out = [];
    for (const v of [...vals].sort((a, b) => a - b)) {
      if (out.length && v - out.at(-1).at(-1) < size / 2) out.at(-1).push(v);
      else out.push([v]);
    }
    return out.map((l) => l.reduce((a, b) => a + b, 0) / l.length);
  };
  const minGap = (at) => (at.length < 2 ? Infinity : Math.min(...at.slice(1).map((v, i) => v - at[i])));
  const onStep = (at, step) => at.every((v) => Math.abs((v - at[0]) / step - Math.round((v - at[0]) / step)) <= 0.25);
  const xs = lines(centres.map((c) => c[0]), unit[0]);
  const ys = lines(centres.map((c) => c[1]), unit[1]);
  if (xs.length < 2 && ys.length < 2) return null;
  // 行距、列距按最近的两条线定；只有两三条线、中间整行空着时看不出来，参考另一个方向（按块的长宽折算）：间距正好是它的整数倍
  // 就当中间空了几行。
  let sx = minGap(xs);
  let sy = minGap(ys);
  const hx = sy * (unit[0] / unit[1]);
  const hy = sx * (unit[1] / unit[0]);
  if (hx < sx * 0.95 && hx >= unit[0] * 0.8 && onStep(xs, hx)) sx = hx;
  if (hy < sy * 0.95 && hy >= unit[1] * 0.8 && onStep(ys, hy)) sy = hy;
  const axis = (at, step, size) => {
    if (at.length === 1) return { origin: at[0], step: Infinity, count: 1 };
    // 每条线都要落在「第一条 + 整数个行距」上；行距比一块还小的不是一格一块。
    if (step < size * 0.8 || !onStep(at, step)) return null;
    return { origin: at[0], step, count: Math.round((at.at(-1) - at[0]) / step) + 1 };
  };
  const ax = axis(xs, sx, unit[0]);
  const ay = axis(ys, sy, unit[1]);
  if (!ax || !ay || ax.count > 30 || ay.count > 30) return null;
  const cells = new Map();
  for (let i = 0; i < tiles.length; i += 1) {
    const c = ax.count === 1 ? 0 : Math.round((centres[i][0] - ax.origin) / ax.step);
    const r = ay.count === 1 ? 0 : Math.round((centres[i][1] - ay.origin) / ay.step);
    const key = `${r},${c}`;
    if (cells.has(key)) return null; // 两块落在同一格：不是规整的网格
    cells.set(key, tiles[i]);
    tiles[i].cell = [r + 1, c + 1];
  }
  return { rows: ay.count, cols: ax.count, cells, first: [ax.origin, ay.origin] };
}

/**
 * 认出的块大多就是控件树里的控件（工具栏一排按钮、调色板、表格的格子）：是普通界面，不是一盘块（12-18 复审：邮件、画图的
 * 工具栏也过了门槛）。rows 是带位置的控件树（屏幕上的点），win 是窗口边框。
 */
export function onControls(t, rows, win) {
  if (!t?.tiles?.length || !win) return false;
  const [uw, uh] = t.unit;
  const boxes = (rows ?? []).filter((r) => Array.isArray(r.bounds) && r.bounds[2] > uw * 0.6 && r.bounds[2] < uw * 1.6 && r.bounds[3] > uh * 0.6 && r.bounds[3] < uh * 1.6)
    .map((r) => [r.bounds[0] - win.x + r.bounds[2] / 2, r.bounds[1] - win.y + r.bounds[3] / 2]);
  if (!boxes.length) return false;
  let hit = 0;
  for (const x of t.tiles) {
    const cx = x.box[0] + x.box[2] / 2;
    const cy = x.box[1] + x.box[3] / 2;
    if (boxes.some(([bx, by]) => Math.abs(bx - cx) < uw / 3 && Math.abs(by - cy) < uh / 3)) hit += 1;
  }
  return hit >= Math.max(3, t.tiles.length / 4);
}

/** 认出的块连同盘外一起认出的区域（收集槽这类）的框：宿主定要截哪一块时用，不管那块区域是什么。 */
export function tileBoxes(t) {
  return [...(t?.tiles ?? []).map((x) => x.box), t?.slot?.box];
}

/** 点之前核对（12-18 复审）：重认的这一盘里，原来那块的位置上（差不到四分之一块）还有一块上面没压着的。 */
export function stillThere(now, tile) {
  if (!now?.tiles?.length) return false;
  const [uw, uh] = now.unit;
  const cx = tile.box[0] + tile.box[2] / 2;
  const cy = tile.box[1] + tile.box[3] / 2;
  return now.tiles.some((x) => x.top && Math.abs(x.box[0] + x.box[2] / 2 - cx) < uw / 4 && Math.abs(x.box[1] + x.box[3] / 2 - cy) < uh / 4);
}

/**
 * 写给模型的一段：块的图案一样就是同一个字母；能点的带 #t 编号和位置；不分层排成网格的按行列写。
 * @param frame - 位置写成截图像素时的换算（lib/coords.js）；不给是窗口里的点。
 * @returns 文字；没有块回 ""。
 */
export function tilesText(t, { frame = null } = {}) {
  if (!t?.tiles?.length) return "";
  const shot = Boolean(frame) && !frame.points;
  const atPoint = (px, py) => {
    const [x, y] = shot ? toShot(frame, [px, py]) : [Math.round(px), Math.round(py)];
    return `@${x},${y}`;
  };
  const at = (box) => atPoint(box[0] + box[2] / 2, box[1] + box[3] / 2);
  const size = (() => {
    const [w, h] = shot ? boxToShot(frame, [0, 0, t.unit[0], t.unit[1]]).slice(2) : t.unit;
    return `${Math.round(w)}×${Math.round(h)}`;
  })();
  const letter = (x) => x.type ?? "?";
  if (t.lattice) {
    const { rows, cols, cells, first } = t.lattice;
    const lines = [];
    for (let r = 0; r < rows; r += 1) {
      const row = [];
      for (let c = 0; c < cols; c += 1) {
        const x = cells.get(`${r},${c}`);
        row.push(x ? letter(x).padStart(2) : " ·");
      }
      lines.push(`  ${row.join(" ")}`);
    }
    return [`界面上的块：${rows} 行 × ${cols} 列，每块约 ${size}（第 1 行第 1 列在 ${atPoint(first[0], first[1])}；字母一样的图案一样，「?」看不清，「·」是空的；要点哪一块写 click 块 行,列，比如 click 块 2,3）：`, ...lines, slotLine(t.slot)].filter(Boolean).join("\n");
  }
  const open = t.tiles.filter((x) => x.top);
  const covered = t.tiles.filter((x) => !x.top);
  const byType = new Map();
  for (const x of open) {
    const k = letter(x);
    if (!byType.has(k)) byType.set(k, []);
    byType.get(k).push(x);
  }
  const order = [...byType.keys()].sort((a, b) => byType.get(b).length - byType.get(a).length || (a === "?") - (b === "?") || a.localeCompare(b));
  let listed = 0;
  const lines = [];
  for (const k of order) {
    const xs = byType.get(k);
    const shown = xs.slice(0, Math.max(0, MAX_LISTED - listed));
    listed += shown.length;
    const rest = xs.length - shown.length;
    lines.push(`    ${k} ×${xs.length}：${shown.map((x) => `#${x.id} ${at(x.box)}`).join("　")}${rest > 0 ? `　……还有 ${rest} 块` : ""}`);
  }
  const counts = new Map();
  for (const x of covered) counts.set(letter(x), (counts.get(letter(x)) ?? 0) + 1);
  const under = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}×${n}`).join("　");
  const deepest = Math.max(0, ...t.tiles.map((x) => x.z)) + 1;
  return [
    `界面上的块：共 ${t.tiles.length} 块、${deepest} 层，每块约 ${size}（字母一样的图案一样，「?」看不清；要点哪一块写 click #t3）：`,
    `  上面没压着的（能点）：`,
    ...lines,
    covered.length ? `  压着的：${under}` : "  没有压着的",
    slotLine(t.slot),
  ].filter(Boolean).join("\n");
}

/**
 * click #t3 / click 块 2,3 → 模型看到的那一盘里的那一块。
 * @returns `{ tile }`，或 `{ error }`（说清楚为什么没点）。
 */
export function tileOf(t, target) {
  if (!t?.tiles?.length) return { error: "最近一次看到的界面上没有块；先 observe shot: true" };
  const ref = String(target?.ref ?? "");
  if (/^t\d+$/.test(ref)) {
    const tile = t.tiles.find((x) => x.id === ref);
    if (!tile) return { error: `#${ref} 不是最近一次看到的块的编号；先 observe shot: true` };
    if (!tile.top) return { error: `#${ref} 被别的块压着，点不了` };
    return { tile };
  }
  const m = /^块\s*(\d+)\s*[,，]\s*(\d+)$/.exec(String(target?.name ?? "").trim());
  if (!m) return null;
  if (!t.lattice) return { error: "这一盘块不是排成网格的；按编号写 click #t3" };
  const [r, c] = [Number(m[1]), Number(m[2])];
  if (r < 1 || c < 1 || r > t.lattice.rows || c > t.lattice.cols) return { error: `块只有 ${t.lattice.rows} 行 × ${t.lattice.cols} 列` };
  const tile = t.lattice.cells.get(`${r - 1},${c - 1}`);
  if (!tile) return { error: `第 ${r} 行第 ${c} 列是空的` };
  return { tile };
}

// 网页的按钮也可以显式描述二维数据。只接受同一容器内、行列标注与实际位置一致的重复项。
// 名称只用于本帧分组和下次复核，不能作为指令交给程序。
export function controlMatrix(rows, win) {
  if (!win || !rows?.length) return null;
  const groups = new Map();
  for (const row of rows) {
    if (!/^(?:AX)?(?:Toggle|CheckBox|Button|Cell)$/.test(row.role) || row.parent < 0) continue;
    const m = /^(.{1,64}?)[，,、\s]+(?:第\s*(\d+)\s*行\s*第\s*(\d+)\s*列|row\s*(\d+)[, ]+col(?:umn)?\s*(\d+))$/i.exec(row.name?.trim());
    if (!m) continue;
    if (!groups.has(row.parent)) groups.set(row.parent, []);
    groups.get(row.parent).push({ row, label: m[1], r: +(m[2] ?? m[4]), c: +(m[3] ?? m[5]) });
  }
  const found = [];
  for (const group of groups.values()) {
    if (group.length < 6 || group.length > MAX_TILES || group.some(({ row }) => !row.bounds || row.flags?.has("disabled"))) continue;
    const names = new Map(), cells = new Map(), tiles = [];
    const [, , w, h] = group[0].row.bounds;
    if (Math.min(w, h) < MIN_UNIT_PT) continue;
    for (const { row, label, r, c } of group) {
      const [x, y, width, height] = row.bounds;
      const box = [x - win.x, y - win.y, width, height];
      if (r < 1 || c < 1 || r > 30 || c > 30 || Math.abs(width - w) > w / 8 || Math.abs(height - h) > h / 8 ||
          box[0] < 0 || box[1] < 0 || box[0] + width > win.width || box[1] + height > win.height) break;
      if (!names.has(label)) names.set(label, "C" + names.size);
      const t = { id: "t" + (tiles.length + 1), label, box, cell: [r, c], type: names.get(label), top: true, z: 0, under: [], vis: 1 };
      cells.set((r - 1) + "," + (c - 1), t);
      tiles.push(t);
    }
    if (cells.size !== group.length || names.size < 2 || names.size > tiles.length * 0.7) continue;
    const axis = (d, size) => {
      const ordered = [...tiles].sort((a, b) => a.cell[d] - b.cell[d]);
      const lo = ordered[0], hi = ordered.at(-1);
      const span = hi.cell[d] - lo.cell[d];
      const step = (hi.box[1 - d] - lo.box[1 - d]) / span;
      if (span < 1 || step < size * 0.85 || step > size * 1.5) return null;
      const start = lo.box[1 - d] - (lo.cell[d] - 1) * step;
      if (tiles.some((t) => Math.abs(t.box[1 - d] - start - (t.cell[d] - 1) * step) > size / 6)) return null;
      return { count: hi.cell[d], center: start + size / 2 };
    };
    const xs = axis(1, w), ys = axis(0, h);
    if (xs && ys) found.push({ unit: [w, h], tiles, flat: true, controls: true, slot: null,
      lattice: { rows: ys.count, cols: xs.count, cells, first: [xs.center, ys.center] } });
  }
  return found.length === 1 ? found[0] : null;
}

/**
 * 叠着的一盘按钮（12-23 真机：网页里每张牌就是一个按钮，名字写着是什么，被压住的标成不能点、不给位置）：能点的带位置算露在最上面，
 * 不能点的只知道种类、不知道在哪、被谁压着（under 空着），给程序数个数用。比看图准：不会认错图案，也不会把工具栏当成牌。
 * 只在程序正在做这种盘面时用（board-sight.js look 的 playing）：普通界面里一排同名按钮（每行一个「删除」）也长这样。
 * prev：同一个窗口上一眼认出的那一盘。残局剩几块、种类对不上批数时，和它一样大的照样认。
 * 名字只在这里分种类，不交给程序（同 controlMatrix）；字母跟着上一眼的，不随先后变。
 */
export function controlStack(rows, win, prev = null) {
  if (!win || !rows?.length) return null;
  const groups = new Map();
  for (const row of rows) {
    if (!/^(?:AX)?Button$/.test(row.role) || !(row.parent >= 0) || !row.name?.trim()) continue;
    if (!groups.has(row.parent)) groups.set(row.parent, []);
    groups.get(row.parent).push(row);
  }
  const found = [];
  for (const all of groups.values()) {
    const like = (r) => !prev?.stack || (Math.abs(r.bounds[2] - prev.unit[0]) <= prev.unit[0] / 8 && Math.abs(r.bounds[3] - prev.unit[1]) <= prev.unit[1] / 8);
    const open = all.filter((r) => !r.flags?.has("disabled") && Array.isArray(r.bounds) && like(r));
    if (!open.length || all.length > MAX_TILES) continue;
    // 一样大的才是同一盘里的块；一起放着的别的按钮（撤回、洗牌）大小不一样。
    const mid = (i) => open.map((r) => r.bounds[i]).sort((a, b) => a - b)[Math.floor(open.length / 2)];
    const w = mid(2), h = mid(3);
    if (Math.min(w, h) < MIN_UNIT_PT) continue;
    const top = open.filter((r) => Math.abs(r.bounds[2] - w) <= w / 8 && Math.abs(r.bounds[3] - h) <= h / 8);
    const inside = top.every(({ bounds: [x, y, bw, bh] }) => x >= win.x && y >= win.y && x + bw <= win.x + win.width && y + bh <= win.y + win.height);
    if (!inside || top.length < open.length * 0.75) continue;
    const covered = all.filter((r) => r.flags?.has("disabled") && (!prev?.stack || prev.tiles.some((t) => t.label === r.name.trim())));
    const n = top.length + covered.length;
    const now = new Set([...top, ...covered].map((r) => r.name.trim()));
    // 同一种要成批出现；全是不一样的名字、或只有一种名字的不是这种盘面。
    if (!prev?.stack && (n < 3 || now.size > Math.max(1, n / 2) || (n >= 6 && now.size < 2))) continue;
    // 一种牌消完了，别的牌的字母不变：点进去过哪几块是按字母记的。
    const names = [...new Set([...(prev?.names ?? []), ...now])];
    const type = (r) => `C${names.indexOf(r.name.trim())}`;
    const at = top.map((r) => [r.bounds[0] - win.x, r.bounds[1] - win.y, r.bounds[2], r.bounds[3]]);
    const tiles = top.map((r, i) => ({ id: `t${i + 1}`, label: r.name.trim(), box: at[i], type: type(r), top: true, z: 0, under: [], vis: 1 }));
    // 不知道位置的放在露着的第一块那里：top 是假的，不会去点。
    for (const r of covered) tiles.push({ id: `t${tiles.length + 1}`, label: r.name.trim(), box: at[0], type: type(r), top: false, z: 0, under: [], vis: 0 });
    found.push({ unit: [w, h], tiles, flat: true, controls: true, stack: true, names, slot: null, lattice: null });
  }
  return found.length === 1 ? found[0] : null;
}

/** 名字开头的整数：数字后面是名字结尾、空白或分隔的标点才算（「3×3」「10:00」「12.5」「1/2」这类不算）。 */
function leadingInt(name) {
  const m = /^(\d{1,4})(?=$|[\s，,、；;。])/.exec(String(name ?? "").trim());
  return m ? Number(m[1]) : null;
}

/**
 * 控件树里排成网格、每格是一个数的一组控件（网页里的数字方块盘：块就是按钮，名字开头是块上的数，空位没有控件）→ 格子，
 * 和 lib/see.js gridFrom 回的一个样子 `{ rows, cols, box, cells: [{ r, c, box, text }], controls: true }`（窗口里的点，r、c 从 1 数，
 * 空格 text 是 ""、box 按行距列距补上），click 格 r,c 照样按格子中心点。
 *
 * 只按结构认，不看名字里别的字（不认「第几行第几列」这类说明）：
 * - 同一个父控件下、同一种角色、名字开头能取出整数的控件，大小一致（差不过八分之一）、不太小；
 * - 中心排成等距的行列（行距、列距一致，0.85–1.6 倍块大小），至少 3×3，两块不落同一格，都在窗口里；
 * - 数互不重复，都在 0 到格数之间（是给格子编的号，不是价格、年份）；
 * - 最多空一格；同一个父控件下别的控件（不是数的按钮，比如小键盘的「*」「#」）落在格子里的，不算。
 * 按钮栏只有一行、日历一个月空好几格（或上月、下月的日子重复）、小键盘的「0」单出一行空两格或有「*」「#」：都不过。
 * 正好 1–9 排满 3×3 的小键盘会过，但它没有空格，配不上要空一格的解法（lib/solvers.js fits 的 oneEmpty）。
 * @param rows - 带位置的控件树（屏幕上的点）；win - 窗口边框。
 * @returns 格子；没有、或者不止一组像的，回 null。
 */
export function controlGrid(rows, win) {
  if (!win || !rows?.length) return null;
  const groups = new Map();
  rows.forEach((row, i) => {
    if (row.parent < 0 || !Array.isArray(row.bounds)) return;
    if (!groups.has(row.parent)) groups.set(row.parent, []);
    groups.get(row.parent).push({ row, i, v: leadingInt(row.name) });
  });
  const found = [];
  for (const kids of groups.values()) {
    const nums = kids.filter((k) => k.v !== null);
    if (nums.length < 8) continue;
    // 数最多的那一种角色。
    const roles = new Map();
    for (const k of nums) roles.set(k.row.role, (roles.get(k.row.role) ?? 0) + 1);
    const role = [...roles.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const own = nums.filter((k) => k.row.role === role);
    if (own.length < 8 || own.length > MAX_TILES) continue;
    const ws = own.map((k) => k.row.bounds[2]).sort((a, b) => a - b);
    const hs = own.map((k) => k.row.bounds[3]).sort((a, b) => a - b);
    const w = ws[ws.length >> 1];
    const h = hs[hs.length >> 1];
    if (Math.min(w, h) < MIN_UNIT_PT) continue;
    if (own.some((k) => Math.abs(k.row.bounds[2] - w) > w / 8 || Math.abs(k.row.bounds[3] - h) > h / 8)) continue;
    const at = own.map((k) => {
      const [x, y, bw, bh] = k.row.bounds;
      return { k, x: x - win.x + bw / 2, y: y - win.y + bh / 2, box: [x - win.x, y - win.y, bw, bh] };
    });
    if (at.some(({ box }) => box[0] < 0 || box[1] < 0 || box[0] + box[2] > win.width || box[1] + box[3] > win.height)) continue;
    // 一个方向上的等距排布：中心先按四分之一块聚成列（行），最小的间距当步长，每个都要落在步长的整数倍上。
    const axis = (vals, size) => {
      const s = [...vals].sort((a, b) => a - b);
      const cl = [];
      for (const v of s) {
        const last = cl[cl.length - 1];
        if (last && v - last.max <= size / 4) { last.max = v; last.sum += v; last.n += 1; } else cl.push({ max: v, sum: v, n: 1 });
      }
      const cs = cl.map((c) => c.sum / c.n);
      if (cs.length < 2) return null;
      const step = Math.min(...cs.slice(1).map((v, i) => v - cs[i]));
      if (step < size * 0.85 || step > size * 1.6) return null;
      const count = Math.round((cs[cs.length - 1] - cs[0]) / step) + 1;
      if (count > 30 || cs.some((v) => Math.abs((v - cs[0]) / step - Math.round((v - cs[0]) / step)) * step > size / 6)) return null;
      return { origin: cs[0], step, count };
    };
    const ax = axis(at.map((a) => a.x), w);
    const ay = axis(at.map((a) => a.y), h);
    if (!ax || !ay || ax.count < 3 || ay.count < 3) continue;
    const total = ax.count * ay.count;
    if (total - at.length > 1) continue;
    const cellAt = (x, y) => [Math.round((y - ay.origin) / ay.step), Math.round((x - ax.origin) / ax.step)];
    const cells = new Map();
    let bad = false;
    for (const a of at) {
      const [r, c] = cellAt(a.x, a.y);
      const key = `${r},${c}`;
      if (cells.has(key)) { bad = true; break; }
      cells.set(key, a);
    }
    if (bad) continue;
    const vals = at.map((a) => a.k.v);
    if (new Set(vals).size !== vals.length || vals.some((v) => v > total)) continue;
    // 同一个父控件下别的控件落在格子里（中心差不到四分之一块）：这一格其实有东西，不是一盘数。
    const mine = new Set(own.map((k) => k.i));
    const intruder = kids.some(({ row, i }) => {
      if (mine.has(i)) return false;
      const x = row.bounds[0] - win.x + row.bounds[2] / 2;
      const y = row.bounds[1] - win.y + row.bounds[3] / 2;
      const [r, c] = cellAt(x, y);
      if (r < 0 || c < 0 || r >= ay.count || c >= ax.count) return false;
      return Math.abs(x - (ax.origin + c * ax.step)) < w / 4 && Math.abs(y - (ay.origin + r * ay.step)) < h / 4;
    });
    if (intruder) continue;
    const out = [];
    for (let r = 0; r < ay.count; r += 1) {
      for (let c = 0; c < ax.count; c += 1) {
        const a = cells.get(`${r},${c}`);
        const box = a ? a.box : [ax.origin + c * ax.step - w / 2, ay.origin + r * ay.step - h / 2, w, h];
        out.push({ r: r + 1, c: c + 1, box: box.map((v) => Math.round(v * 10) / 10), text: a ? String(a.k.v) : "" });
      }
    }
    const x0 = Math.min(...out.map((c) => c.box[0]));
    const y0 = Math.min(...out.map((c) => c.box[1]));
    const x1 = Math.max(...out.map((c) => c.box[0] + c.box[2]));
    const y1 = Math.max(...out.map((c) => c.box[1] + c.box[3]));
    found.push({ rows: ay.count, cols: ax.count, box: [x0, y0, x1 - x0, y1 - y0], cells: out, controls: true });
  }
  return found.length === 1 ? found[0] : null;
}

// 紧贴项目的一小排无框对象也可能只是正文的一部分。用相邻中心间距再量一次，
// 只有原来那排在主区逐项找回、另有独立宽容器且对象明显更完整时才换用新结果。
export async function verifyShortRow(first, readAgain) {
  const row = first?.slot;
  const cells = row?.tiles;
  if (!first?.ok || !first.unit || !first.tiles?.length || row?.cap || !row?.b ||
      !cells || cells.length < 2 || cells.length > 3 || cells.some(t => !t.b)) return first;
  const [w, h] = first.unit;
  if (row.b[2] > w * (cells.length + 0.5) || row.b[3] > h * 1.25) return first;
  const centers = cells.map(t => t.b[0] + t.b[2] / 2).sort((a,b) => a - b);
  const dx = Math.round((centers.at(-1) - centers[0]) / (cells.length - 1));
  const dy = Math.round(cells.reduce((sum, t) => sum + t.b[3], 0) / cells.length);
  if (dx < w * 0.75 || dx > w * 0.95 || Math.abs(dy - h) > h * 0.25) return first;
  const next = await readAgain([dx, dy]);
  const box = next?.slot?.b;
  if (!next?.ok || !box || !next.unit || !Array.isArray(next.slot.tiles) ||
      next.size?.join() !== first.size?.join() || !(next.tiles?.length >= first.tiles.length * 1.5) ||
      box[2] < dx * 4 || box[3] > dy * 2 || Math.abs(box[1] - row.b[1]) < h * 2) return first;
  const matches = cells.every(({ b }) => next.tiles.some(({ b: t }) =>
    t && Math.abs(t[0] - b[0]) < dx / 4 && Math.abs(t[1] - b[1]) < dy / 4));
  return matches ? next : first;
}
