/**
 * 看屏里和「一盘块」有关的部分（从 lib/run.js 搬出来）：什么时候值得认块、整窗看屏时顺带认块、点 #t 之前重认核对。
 *
 * 认块（lib/tiles.js、cmd/qiao-see 的 tiles）只对画出来的块状盘面有用；平时操作的普通应用不该为它付时间。
 * 所以先过一道门（tilesWorth）：一局在进行、程序或快模型在做、点击保护还在、窗口画面在变（控件树没变）、
 * 或者窗口里有一大片既没有控件也没有读到字的地方（画出来的区域），才认块；别的情况不认。
 */
import { controlMatrix, controlStack, onControls, stillThere, tileOf, tilesFrom, verifyShortRow } from "./tiles.js";
import { centreOf, SEE_TIMEOUT_MS } from "./see.js";

/** 看屏时认块最多等多久（平时）；一局在进行时放宽到 TILES_GAME_MS。 */
const TILES_MS = 60;
const TILES_MAX_MS = 300;
const TILES_GAME_MS = 400;
/** 一批连着点块时，后面那块核对对不上最多再等多久（前一块点完的动画）。 */
const TILE_SETTLE_MS = 700;

/** 量「空着的一片」时把窗口切成几乘几的格子。 */
const OPEN_CELLS = 16;
/** 没有控件、没有读到字的最大一块长方形占窗口多少（比例）以上，才算窗口里有画出来的区域。 */
export const OPEN_SHARE = 0.3;
/** 这些角色是装别的东西的框，不算占地方（画布、网页游戏多半就是一个空的 Group / WebArea）。 */
const HOLDER = /^(?:AX)?(?:Window|Group|ScrollArea|SplitGroup|SplitPane|WebArea|Sheet|Dialog|Unknown|LayoutArea|LayoutItem|Pane|Application|Document|Custom|Splitter|TabGroup|Toolbar|Canvas|Image)$/;
/** 读到的字不到这么多个字（块上的字母、数字牌）不算占地方。 */
const TEXT_MIN_CHARS = 3;
/** 控件树里的静态字（name，没有就 value）不到 TEXT_MIN_CHARS 个字。 */
const shortText = (row) => Array.from(String(row.name || (typeof row.value === "string" ? row.value : "") || "").replace(/\s/g, "")).length < TEXT_MIN_CHARS;

/**
 * 窗口里最大的一块「没有控件、没有读到字」的长方形：占窗口多少（0–1）、在哪（窗口里的点）。
 * @param rows - 带位置的控件树（屏幕上的点）。装东西的框（Group、WebArea…）不算；比窗口四分之一还大的普通控件也不算
 *   （铺满的大图、大画布）。列表、表格、文本区这类内容控件多大都算。
 * @param items - 看屏读到的字（lib/see.js sightItems，窗口里的点）；两个字以内的不算。
 * @param win - 窗口边框（点）。
 * @returns `{ share, rect }`；窗口不对回 share 0。没有带位置的控件也没有字时 share 是 1（看不出来，当画出来的）。
 */
export function openArea(rows, items, win) {
  if (!win || !(win.width > 0) || !(win.height > 0)) return { share: 0, rect: null };
  const n = OPEN_CELLS;
  const cw = win.width / n;
  const ch = win.height / n;
  const full = Array.from({ length: n }, () => new Uint8Array(n));
  const mark = (x, y, w, h) => {
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return;
    const c0 = Math.max(0, Math.floor(x / cw));
    const c1 = Math.min(n - 1, Math.floor((x + w - 0.01) / cw));
    const r0 = Math.max(0, Math.floor(y / ch));
    const r1 = Math.min(n - 1, Math.floor((y + h - 0.01) / ch));
    for (let r = r0; r <= r1; r += 1) for (let c = c0; c <= c1; c += 1) full[r][c] = 1;
  };
  const area = win.width * win.height;
  for (const row of rows ?? []) {
    const b = row?.bounds;
    if (!Array.isArray(b) || b.length !== 4) continue;
    const content = /^(?:AX)?(?:List|Table|Outline|TextArea|Browser|Grid|DataGrid|Tree)$/.test(row.role ?? "");
    if (!content && (HOLDER.test(row.role ?? "") || b[2] * b[3] > area / 4)) continue;
    // 很短的静态字（一两个字：网页盘面格子里的数、牌上的字母）和读到的短字一样不算占地方
    // （日常基准：格子是 div、里面写着数的盘面，一大片 StaticText 把空地全占了，第一眼不认块）。
    if (/^(?:AX)?StaticText$/.test(row.role ?? "") && shortText(row)) continue;
    mark(b[0] - win.x, b[1] - win.y, b[2], b[3]);
  }
  for (const it of items ?? []) {
    if (!Array.isArray(it?.box) || Array.from(String(it.text ?? "").replace(/\s/g, "")).length < TEXT_MIN_CHARS) continue;
    mark(...it.box);
  }
  // 全是 0/1 的格子里最大的全 0 长方形：逐行累计「往上连着几格是空的」，每行按柱状图求最大长方形。
  const height = new Array(n).fill(0);
  let best = 0;
  let rect = null;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) height[c] = full[r][c] ? 0 : height[c] + 1;
    const stack = [];
    for (let c = 0; c <= n; c += 1) {
      const h = c < n ? height[c] : 0;
      while (stack.length && height[stack[stack.length - 1]] >= h) {
        const top = height[stack.pop()];
        const left = stack.length ? stack[stack.length - 1] + 1 : 0;
        if (top * (c - left) > best) {
          best = top * (c - left);
          rect = [left * cw, (r - top + 1) * ch, (c - left) * cw, top * ch];
        }
      }
      stack.push(c);
    }
  }
  return { share: best / (n * n), rect };
}

/** 空着的那一片里不一样的像素少于这么多（比例）：一片空白（白底、纯色背景），不是画出来的东西。 */
export const INK_SHARE = 0.08;

/**
 * 空着的那一片里画了多少东西：缩略图（deps.pixels 的回包：data、width、height、channels，铺满整个窗口）上这块长方形里，
 * 亮度和最多的那一档差得远的像素占多少；不到 INK_SHARE 时再看最密的一块里边占多少（edgeShare），取大的。
 * 拿不到像素回 null（看不出来）。
 */
export function inkShare(px, rect, win) {
  if (!px?.data || !(px.width > 0) || !(px.height > 0) || !rect || !(win?.width > 0) || !(win?.height > 0)) return null;
  const ch = px.channels || Math.round(px.data.length / (px.width * px.height)) || 1;
  const sx = px.width / win.width;
  const sy = px.height / win.height;
  const x0 = Math.max(0, Math.floor(rect[0] * sx)), x1 = Math.min(px.width, Math.ceil((rect[0] + rect[2]) * sx));
  const y0 = Math.max(0, Math.floor(rect[1] * sy)), y1 = Math.min(px.height, Math.ceil((rect[1] + rect[3]) * sy));
  if (x1 <= x0 || y1 <= y0) return null;
  // 亮度分 32 档，数最多的那一档 ±1 档以外的像素。
  const bins = new Uint32Array(32);
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * px.width + x) * ch;
      const v = ch >= 3 ? (px.data[i] * 3 + px.data[i + 1] * 6 + px.data[i + 2]) / 10 : px.data[i];
      bins[Math.min(31, v >> 3)] += 1;
    }
  }
  let top = 0;
  for (let b = 1; b < 32; b += 1) if (bins[b] > bins[top]) top = b;
  const total = (x1 - x0) * (y1 - y0);
  const flat = bins[top] + (top > 0 ? bins[top - 1] : 0) + (top < 31 ? bins[top + 1] : 0);
  const spread = (total - flat) / total;
  // 整片平均下来画得不多（小盘面居中、四周大片空白）：再按块看最密的一处（edgeShare），取大的。
  return spread >= INK_SHARE ? spread : Math.max(spread, edgeShare(px, rect, win) ?? 0);
}

/** 亮度差过这么多算一条边。 */
const EDGE_STEP = 24;

/**
 * 空着的那一片里最「密」的一块：四分之一窗口宽 × 四分之一窗口高的框在这一片里挪，边的像素占得最多的那一处占多少。
 * 盘面不大、四周大片空白时（日常基准：网页盘面居中、只占窗口一成），整片平均下来画得不多，按块看才看得出；
 * 白底的对话框、纯色的卡片只有一圈边，不算密。拿不到像素回 null。
 */
export function edgeShare(px, rect, win) {
  if (!px?.data || !(px.width > 1) || !(px.height > 1) || !rect || !(win?.width > 0) || !(win?.height > 0)) return null;
  const ch = px.channels || Math.round(px.data.length / (px.width * px.height)) || 1;
  const W = px.width;
  const sx = W / win.width;
  const sy = px.height / win.height;
  const x0 = Math.max(0, Math.floor(rect[0] * sx)), x1 = Math.min(W - 1, Math.ceil((rect[0] + rect[2]) * sx));
  const y0 = Math.max(0, Math.floor(rect[1] * sy)), y1 = Math.min(px.height - 1, Math.ceil((rect[1] + rect[3]) * sy));
  if (x1 <= x0 || y1 <= y0) return null;
  const lum = (x, y) => { const i = (y * W + x) * ch; return ch >= 3 ? (px.data[i] * 3 + px.data[i + 1] * 6 + px.data[i + 2]) / 10 : px.data[i]; };
  // 积分图：sum[(y - y0) * w1 + (x - x0)] 是 (x0, y0) 到 (x - 1, y - 1) 的边数。
  const w = x1 - x0, h = y1 - y0, w1 = w + 1;
  const sum = new Uint32Array(w1 * (h + 1));
  for (let y = 0; y < h; y += 1) {
    let row = 0;
    for (let x = 0; x < w; x += 1) {
      const v = lum(x0 + x, y0 + y);
      if (Math.abs(v - lum(x0 + x + 1, y0 + y)) > EDGE_STEP || Math.abs(v - lum(x0 + x, y0 + y + 1)) > EDGE_STEP) row += 1;
      sum[(y + 1) * w1 + x + 1] = sum[y * w1 + x + 1] + row;
    }
  }
  const bw = Math.min(w, Math.max(1, Math.round(W / 4)));
  const bh = Math.min(h, Math.max(1, Math.round(px.height / 4)));
  const stepX = Math.max(1, Math.round(bw / 4));
  const stepY = Math.max(1, Math.round(bh / 4));
  let best = 0;
  for (let ty = 0; ty + bh <= h; ty += stepY) {
    for (let tx = 0; tx + bw <= w; tx += stepX) {
      const e = sum[(ty + bh) * w1 + tx + bw] - sum[ty * w1 + tx + bw] - sum[(ty + bh) * w1 + tx] + sum[ty * w1 + tx];
      if (e > best) best = e;
    }
  }
  return best / (bw * bh);
}

/**
 * 这次整窗看屏值不值得认块。平时操作的普通应用（控件多、画面没在自己变）不认，省下认块的时间。
 * @param o.shown - "fast"：快模型、程序这一轮看的（已经在玩了）。
 * @param o.playing - 程序接手的那盘（tileScope）。
 * @param o.lastSeen - 同一窗口同一标题上一次认出过块（一局在进行）。
 * @param o.guarded - 这个窗口有块盘面的点击保护（要靠认块来判断还是不是块盘面、能不能清掉）。
 * @param o.drawn - 这一轮这个窗口控件树没变、画面变了（画出来的内容；run.js markDrawn / isDrawn）。
 * @param o.open - openArea 的 share（不给就不按它判）。
 * @param o.ink - inkShare 的结果：那一片里画了多少；null 是看不出来（只按 open 判）。
 * @returns 为什么认（写进开发日志）；不值得回 null。
 */
export function tilesWorth({ shown = false, playing = false, lastSeen = false, guarded = false, drawn = false, open = 0, ink = null } = {}) {
  if (shown === "fast" || playing) return "在玩";
  if (lastSeen) return "一局在进行";
  if (guarded) return "点击保护";
  if (drawn) return "画面在变";
  if (open >= OPEN_SHARE && (ink == null || ink >= INK_SHARE)) return `没有控件的一片 ${Math.round(open * 100)}%${ink == null ? "" : `，画了 ${Math.round(ink * 100)}%`}`;
  return null;
}

/** 包回的块像不像样：tiles 是数组、每块有四个数的外框，unit 是两个数。 */
export function checkBoard(b) {
  return Boolean(b && typeof b === "object" && Array.isArray(b.tiles) && Array.isArray(b.unit) && b.unit.length === 2 &&
    b.tiles.every((t) => t && typeof t === "object" && Array.isArray(t.box) && t.box.length === 4 && t.box.every(Number.isFinite)));
}

/** 包回的话（why、hint）：去掉控制字符和换行，最多 120 字。 */
export function checkNote(text) {
  if (typeof text !== "string") return "";
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

/** 认出的块交给解法包：去掉写不进 JSON 的（行列表用的 Map）。 */
export function plainTiles(board) {
  if (!board) return null;
  const { lattice, ...rest } = board;
  return { ...rest, lattice: null };
}

/**
 * 看屏里认块的那一套（每个 runner 一份：记着这台电脑最近几次认块用了多久）。
 * @param env - run.js 给的：deps、now、sleep、within、orAbort、StepError，以及 runner 里的 shootRef、regionCall、regionAsk、
 *   askCheck、objectPixels、seenRow、isDrawn（这一轮这个窗口记成了画出来的）。
 */
export function createBoardSight(env) {
  const { deps, now, sleep, within, orAbort, StepError } = env;
  /** 这台电脑最近几次认块用了多久（毫秒），定看屏认块的限时。 */
  const tileMs = [];

  /** 认这张截图上的块（lib/tiles.js），最多等 SEE_TIMEOUT_MS；用户点了停止不等。认不了回 null。 */
  async function tilesOf(ref, signal, extra = {}) {
    const read = (opts) => orAbort(within(Promise.resolve(deps.tiles(ref, { timeoutMs: SEE_TIMEOUT_MS, ...opts })).catch(() => null), SEE_TIMEOUT_MS + 500, null), signal);
    const first = await read(extra);
    if (!extra.playing || extra.priorUnit) return first;
    return verifyShortRow(first, priorUnit => read({ ...extra, priorUnit }));
  }

  /**
   * 整窗看屏（run.js sight）里和块有关的那段：控件树里排成网格的按钮当一盘、过了门才认块、按结果清点击保护、
   * 定哪些读到的字在块上（确定在玩时不再当 #v 写）。
   * @param o - sight 里已经有的：tree、win、windowId、pageTitle、grid（要不要找格子）、g（找到的格子）、shown、playing、
   *   ref（这次的截图）、items（读到的字）、px（找格子时解出来的缩略图，没有是 null）、signal。
   * @returns `{ grid, tiles, onTile }`：grid 是认出成片的块以后可能被换掉的格子；onTile(item) 说这段字在不在确定的块上。
   */
  async function look(st, { tree, win, windowId, pageTitle, grid, g, shown, playing, ref, items, px = null, signal }) {
    // 要给模型看的那次（grid）顺带认块（图块游戏：lib/tiles.js）。识字回来再问：小程序一次做一件，先问认块会把识字挤到超时
    // （12-18 复审）。有字的格子（合并数字的格子这类）已经按行列写了数，不再认块。块的位置上多半是控件树里的控件（工具栏、调色板）的，
    // 是普通界面，不算一盘。
    let tl = shown && grid && !tree?.cut && !tree?.truncated ? controlMatrix(tree?.rows, win) ?? (playing ? controlStack(tree?.rows, win, [st.sightShown, st.sight].find((x) => x?.windowId === windowId && x.tiles?.stack)?.tiles) : null) : null;
    if (tl) g = null;
    // 网格里有字（日历、表格、数字方块）就不再认块；一格字都没有的网格可能是平铺的块（白底卡片、中间彩色图标），
    // 认一次块，认出成片排开的块（lattice）就用块（12-19 复审：只认网格的话这类盘面成了「格子全空」）。
    // 这次整窗看完能不能说「已经不是块盘面」：认块回了话却没认出块，或者是有字的网格（点击保护跟着清掉）。
    // 门没过、没认块：不知道是不是块盘面，点击保护不动（门里有「点击保护」这一条，有保护的窗口照样认）。
    let notBlocks = Boolean(shown && grid && !tl && g?.cells.some((c) => c.text));
    // 同一个窗口上一次给模型看时认出过块：一局还在进行，剩得少也认（lib/tiles.js MIN_TILES_LEFT）。
    const lastSeen = [st.sightShown, st.sight].find((x) => x?.windowId === windowId && x.pageTitle === pageTitle && x.tiles) ?? null;
    let worth = null;
    if (!tl && shown && grid && deps.tiles && !g?.cells.some((c) => c.text)) {
      const gate = { shown, playing, lastSeen: Boolean(lastSeen), guarded: st.pointGuard?.windowId === windowId,
        drawn: Boolean(env.isDrawn?.(st)) };
      worth = tilesWorth(gate);
      // 前面几条都不是才量空着的一片（要走一遍控件树）；树被截断（控件太多）的是普通界面。
      // 一片空白（白底、纯色背景）不算：拿缩略图看那一片里画了东西没有（px：sight 找格子时解出来的，没有就只按控件和字判）。
      if (!worth && !tree?.cut && !tree?.truncated) {
        const open = openArea(tree?.rows, items, win);
        worth = tilesWorth({ open: open.share, ink: open.share >= OPEN_SHARE ? inkShare(px, open.rect, win) : null });
      }
      if (!worth) deps.timing?.("tiles: 普通界面，不认块");
    }
    if (worth) {
      const tT = now();
      // 认块限时（认块是给游戏的，平时每次看屏都跑，不能拖慢平时操作；满屏条码那种图曾要 0.7 秒）：超时这一次当没认出块。
      // 一局在进行（上次认出过块、或程序在做）时放宽。
      // 限时按这台电脑自己的快慢定（用户 12-19：别的电脑慢，固定 60 ms 就永远认不出）：记下最近几次认块用了多久
      // （超时的也等它回来记上），平时取中位数的 4 倍，最少 TILES_MS、最多 TILES_MAX_MS；一局在进行时再放宽。
      const usual = tileMs.length ? [...tileMs].sort((x, y) => x - y)[Math.floor(tileMs.length / 2)] : null;
      const base = usual == null ? TILES_MAX_MS : Math.min(TILES_MAX_MS, Math.max(TILES_MS, usual * 4));
      // 在做任务（快模型、程序这一轮看的）：已经在玩了，不限时（用户 12-19：调了策略就说明一直在玩，不该再按快慢掐）。
      const limit = shown === "fast" ? SEE_TIMEOUT_MS : lastSeen ? Math.max(TILES_GAME_MS, base) : base;
      let timer = null;
      const asking = tilesOf(ref, signal, playing ? { playing: true } : {});
      asking.then(() => { tileMs.push(now() - tT); if (tileMs.length > 20) tileMs.shift(); }, () => {});
      const rawTiles = await Promise.race([
        asking,
        new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), limit); }),
      ]).finally(() => clearTimeout(timer));
      if (rawTiles === undefined) deps.timing?.(`tiles: 超过 ${limit} ms，这一次不认块`);
      tl = tilesFrom(rawTiles, win, { prev: lastSeen?.tiles ?? null });
      const covered = Boolean(tl && onControls(tl, tree?.rows, win));
      if (covered) tl = null;
      if (g && tl?.lattice) g = null;
      else if (g) tl = null;
      // 认块真的回了结果（对象）却没认出块才算「不是块盘面」；超时、出错（undefined、null）不清点击保护（12-20 第四轮复审）。
      notBlocks = rawTiles !== null && typeof rawTiles === "object" && !tl;
      // 开发版：整窗认块回了什么（12-19 叠层的块：整窗一块都没交给程序，看不出是没回、没认出还是被当成控件）。
      deps.timing?.(`tiles: ${rawTiles ? `${rawTiles.tiles?.length ?? 0} 块` : "没回"} → ${tl ? tl.tiles.length : 0}${covered ? "（压着控件，不算）" : ""}，${Math.round(now() - tT)} ms（${worth}）`);
    }
    if (notBlocks && st.pointGuard?.windowId === windowId) st.pointGuard = null;
    // 块上的字（字母、数字牌）在块那一段里，不再当成 #v 写一遍。
    // 只有确定在玩（同一窗口连着认出差不多的一盘，或程序在做）才拿掉块上的字：普通界面万一被误认，按钮和字不能从模型眼前消失。
    const prevTl = lastSeen?.tiles ?? null;
    const sure = Boolean(tl) && (shown === "fast" || Boolean(prevTl && Array.isArray(prevTl.unit) && Array.isArray(tl.unit)
      && Math.abs(prevTl.unit[0] - tl.unit[0]) <= 0.15 * tl.unit[0] && Math.abs(prevTl.unit[1] - tl.unit[1]) <= 0.15 * tl.unit[1]
      && Math.abs(prevTl.tiles.length - tl.tiles.length) <= Math.max(6, 0.3 * tl.tiles.length)));
    const onTile = (it) => sure && tl?.tiles.some((t) => { const cx = it.box[0] + it.box[2] / 2, cy = it.box[1] + it.box[3] / 2; return cx >= t.box[0] && cx <= t.box[0] + t.box[2] && cy >= t.box[1] && cy <= t.box[1] + t.box[3]; });
    return { grid: g, tiles: tl, onTile };
  }

  /** #t3 / 块 2,3：模型看到的那一盘里的一块；被压着的不点，换了窗口不点。 */
  async function tileRef(cmd, lctx) {
    const { shootRef, regionCall, regionAsk, askCheck, objectPixels, seenRow } = env;
    const st = lctx.state;
    const shown = st.sightShown;
    const got = tileOf(shown?.tiles, cmd.target);
    if (got?.error) throw new StepError(got.error);
    if (!/^(find|click|submit)$/.test(cmd.verb)) throw new StepError("界面上的块只能点（click #t3、click 块 2,3）");
    const tree = await lctx.fresh();
    const windowId = st.windowId ?? tree.focusedWindowId;
    if (windowId !== shown.windowId) throw new StepError("这些块是另一个窗口里看到的，没点；先 observe shot: true 这个窗口");
    if (shown.pageTitle && shown.pageTitle !== tree.windows?.find((w) => w.windowId === windowId)?.title)
      throw new StepError("窗口内容已切换，没点，请重新确认目标");
    const { tile } = got;
    const what = tile.cell ? `第 ${tile.cell[0]} 行第 ${tile.cell[1]} 列的块（${tile.type ?? "?"}）` : `块 #${tile.id}（${tile.type ?? "?"}）`;
    // 点之前核对（12-18 复审：弹出结算框、换了一关、窗口拉窄以后照旧位置点，点在了别的东西上还报 ✓）：窗口大小没变，
    // 重截一张再认，原处还有一块上面没压着的才点。一批连着点几块照样行（点掉一块不动别处）；弹框、换关、连锁消掉都会停下。
    const win = (tree.windows ?? []).find((w) => w.windowId === windowId)?.bounds;
    st.drew = windowId;
    if (!win || Math.abs(win.width - shown.win.width) > 1 || Math.abs(win.height - shown.win.height) > 1) throw new StepError("窗口大小变了，块的位置对不上了，没点；先 observe shot: true 再写");
    // 程序这一轮的块是截一块认的（planFeed）：核对也只截那一块（12-19：一轮点三块就多截三张整窗）；截不到再截整窗。
    // 一批里后面几块：前一块还在飞走的半路，截到的画面对不上（12-19 实测：点完第一块马上核对第二块，报「不在原来的地方」，
    // 一批只点成一块）。对不上就隔 80 ms 再截，最多等 TILE_SETTLE_MS。
    if (shown.tiles.controls) {
      const freshTree = await lctx.read();
      const current = freshTree.windows.find((w) => w.windowId === windowId);
      const matrix = current && !freshTree.cut && !freshTree.truncated && (shown.tiles.stack ? controlStack(freshTree.rows, current.bounds, shown.tiles) : controlMatrix(freshTree.rows, current.bounds));
      const hit = shown.tiles.stack ? matrix?.tiles.find((x) => x.label === tile.label && stillThere({ ...matrix, tiles: [x] }, tile))
        : matrix?.lattice?.cells.get(tile.cell.map((n) => n - 1).join(","));
      if (!hit || (current.title ?? "") !== shown.pageTitle || hit.label !== tile.label ||
          !stillThere({ ...matrix, tiles: [hit] }, tile)) throw new StepError("控件内容或位置变了，没点，请重新确认");
      const row = seenRow(hit.box, what, { ...shown, win: current.bounds }, what);
      row.sighted.tile = true;
      row.sighted.verified = matrix;
      return row;
    }
    const until = now() + (st.tileBatch ? TILE_SETTLE_MS : 0);
    let now2 = null;
    let verified = false;
    // 交给包核对的盘面：每次点之前把刚认出的块交给包（verify），包说能点才点；包没回话就不点。
    const guard = cmd.verb !== "find" ? st.checkGuard : null;
    if (guard?.broken) throw new StepError("无法确认目标，没点。请等界面稳定后再确认");
    let reply = null;
    for (;;) {
      const part = shown.region ? await regionCall(st, shown.region.rg, windowId, regionAsk(shown.region.rg, "tiles", shown.region.rect), lctx.signal) : null;
      const ref = part?.tiles?.ok || !deps.tiles ? null : await shootRef(st, windowId, lctx.signal);
      // 点的是上次认出的那一局里的块：剩得少（不到 6 块）也认（lib/tiles.js MIN_TILES_LEFT）。
      now2 = part?.tiles?.ok ? tilesFrom(part.tiles, win, { prev: shown.tiles }) : ref ? tilesFrom(await tilesOf(ref, lctx.signal, shown.playing ? { playing: true } : {}), win, { prev: shown.tiles }) : null;
      verified = stillThere(now2, tile);
      if (guard) {
        const current = now2?.tiles.find((x) => stillThere({ tiles: [x], unit: now2.unit }, tile));
        const raw = guard.pixels && ref ? await objectPixels(ref) : null;
        const t0 = now();
        reply = await askCheck(guard.pol, { check: "verify", scope: guard.scope, target: { id: tile.id }, current: current?.id ?? null, present: verified,
          fresh: now2 ? plainTiles(now2) : null, strict: Boolean(deps.accuracyFirst), width: win.width, accuracy: guard.pixels }, { raw, width: win.width, ref }, lctx.signal);
        deps.timing?.(`check verify ${Math.round((now() - t0) * 10) / 10} ms`);
        if (checkBoard(reply?.board)) now2 = { ...reply.board, lattice: now2?.lattice ?? null };
        verified = reply?.ok === true;
        if (reply?.final) break;
      }
      if (verified || now() >= until) break;
      await sleep(80, lctx.signal);
    }
    st.tileBatch = true;
    if (!verified && checkNote(reply?.why)) throw new StepError(checkNote(reply.why));
    if (!verified && stillThere(now2, tile)) throw new StepError("目标或已选内容发生变化，先重新确认，没点");
    if (!stillThere(now2, tile)) throw new StepError(`画面变了，${what}不在原来的地方了（或者被压住了），没点；先 observe shot: true 再写`);
    const row = seenRow(tile.box, what, shown, what);
    row.sighted.tile = true;
    row.sighted.verified = now2;
    // 开发时：每块点在哪、核对时认到的是什么（12-19 第二关点下去的不是想点的那种）。
    const seenNow = (now2?.tiles ?? []).find((x) => stillThere({ tiles: [x], unit: now2.unit }, tile));
    deps.timing?.(`tile click #${tile.id} ${tile.type ?? "?"} box ${tile.box.map(Math.round).join(",")} → ${centreOf(row.sighted.box).map(Math.round).join(",")}；核对认成 ${seenNow?.type ?? "?"}${seenNow ? ` box ${seenNow.box.map(Math.round).join(",")}` : ""}`);
    return row;
  }

  return { tilesOf, look, tileRef };
}
