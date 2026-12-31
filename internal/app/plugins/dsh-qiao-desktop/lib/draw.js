/**
 * 画布上画图（设计稿 §11 画布提速）：`draw` 指令 → 几笔，每笔是一串点（画布坐标，左上角 0,0，单位和界面一样）。
 *
 *   draw line 10,10 200,10 200,80        折线
 *   draw curve 10,10 60,40 120,20        穿过这些点的平滑曲线
 *   draw loop 10,10 60,40 120,20         闭合的平滑曲线
 *   draw rect 20,20 100,60 [fill [3]]     左上角、宽高；fill 涂满（线距 3）
 *   draw ellipse 100,100 40,30 [fill]     中心、横竖半径
 *   draw path M10 10 C 40 0 80 0 100 30 Z   SVG 路径（M L H V C S Q T A Z，大小写都认）
 *
 * 纯函数：只算点，不碰界面。点数有上限（每笔、每条指令），宿主一个点一个点地移真实鼠标，点多了就慢。
 */

export const MAX_POINTS_PER_DRAW = 800;
const MAX_POINTS_PER_STROKE = 400;
const MAX_STROKES = 120;
const TOLERANCE = 1.5; // 抽稀：离直线不到这么多就丢掉（真实鼠标每个点都要等指针动画，点少画得快；1.5 像素肉眼看不出折线）

const NUM = /^-?\d+(?:\.\d+)?$/;

function pair(token) {
  const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(token);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/**
 * `draw` 后面的部分 → `{ shape, strokes: number[][][] }` 或 `{ error }`。
 */
export function parseDraw(rest) {
  const text = String(rest ?? "").trim();
  const sp = text.search(/\s/);
  const shape = (sp < 0 ? text : text.slice(0, sp)).toLowerCase();
  const args = sp < 0 ? "" : text.slice(sp + 1).trim();
  const tokens = args.split(/\s+/).filter(Boolean);
  const fillAt = tokens.findIndex((t) => t.toLowerCase() === "fill");
  let gap = 3;
  let fill = false;
  if (fillAt >= 0 && (shape === "rect" || shape === "ellipse")) {
    fill = true;
    const g = tokens[fillAt + 1];
    if (g !== undefined) {
      if (!NUM.test(g) || Number(g) < 1 || Number(g) > 50) return { error: "fill 后面的线距要是 1–50 的数" };
      gap = Number(g);
    }
    tokens.splice(fillAt, g !== undefined ? 2 : 1);
  }
  const points = () => {
    const pts = tokens.map(pair);
    if (pts.every(Boolean)) return pts;
    // 「x y x y」不带逗号（12-17 r38：模型照 path 的写法写了 draw curve 580 444 580 456）：两个一组。
    if (tokens.length >= 2 && tokens.length % 2 === 0 && tokens.every((t) => NUM.test(t))) {
      const out = [];
      for (let i = 0; i < tokens.length; i += 2) out.push([Number(tokens[i]), Number(tokens[i + 1])]);
      return out;
    }
    return null;
  };
  let strokes;
  switch (shape) {
    case "line": {
      const pts = points();
      if (!pts || pts.length < 2) return { error: "draw line 要写至少两个点：draw line 10,10 200,10" };
      strokes = [pts];
      break;
    }
    case "curve":
    case "loop": {
      const pts = points();
      if (!pts || pts.length < (shape === "loop" ? 3 : 2)) return { error: `draw ${shape} 要写至少 ${shape === "loop" ? 3 : 2} 个点：draw ${shape} 10,10 60,40 120,20` };
      strokes = [smooth(pts, shape === "loop")];
      break;
    }
    case "rect": {
      const [a, b] = [pair(tokens[0] ?? ""), pair(tokens[1] ?? "")];
      if (!a || !b || tokens.length !== 2 || b[0] <= 0 || b[1] <= 0) return { error: "draw rect 要写成：draw rect 左,上 宽,高 [fill]" };
      const [x, y] = a;
      const [w, h] = b;
      strokes = [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]];
      if (fill) strokes.push(zigzag(x, y, w, h, gap));
      break;
    }
    case "ellipse":
    case "circle": {
      const [c, r] = [pair(tokens[0] ?? ""), pair(tokens[1] ?? "")];
      if (!c || !r || tokens.length !== 2 || r[0] <= 0 || r[1] <= 0) return { error: "draw ellipse 要写成：draw ellipse 中心x,中心y 横半径,竖半径 [fill]" };
      strokes = [ellipse(c[0], c[1], r[0], r[1])];
      if (fill) strokes.push(spiral(c[0], c[1], r[0], r[1], gap));
      break;
    }
    case "path": {
      const out = svgPath(args);
      if (out.error) return out;
      strokes = out.strokes;
      break;
    }
    default:
      return { error: "draw 后面写 line / curve / loop / rect / ellipse / path" };
  }
  strokes = strokes.map(simplify).filter((s) => s.length >= 1);
  if (!strokes.length) return { error: "没有要画的" };
  if (strokes.length > MAX_STROKES) return { error: `一条 draw 最多 ${MAX_STROKES} 笔，分几条写` };
  const total = strokes.reduce((n, s) => n + s.length, 0);
  if (strokes.some((s) => s.length > MAX_POINTS_PER_STROKE) || total > MAX_POINTS_PER_DRAW) {
    return { error: `点太多（${total} 个），一条 draw 最多 ${MAX_POINTS_PER_DRAW} 个点、每笔 ${MAX_POINTS_PER_STROKE} 个；分几条写或少写几个点` };
  }
  return { shape, strokes };
}

/** 穿过每个点的平滑曲线（Catmull-Rom）。 */
export function smooth(pts, closed) {
  const n = pts.length;
  const out = [];
  const limit = closed ? n : n - 1;
  const at = (i) => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  for (let i = 0; i < limit; i += 1) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const steps = Math.max(2, Math.min(16, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 6)));
    for (let j = 0; j < steps; j += 1) {
      const t = j / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (k) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
      out.push([f(0), f(1)]);
    }
  }
  out.push(closed ? pts[0] : pts[n - 1]);
  return out;
}

function ellipse(cx, cy, rx, ry) {
  const steps = Math.max(16, Math.min(96, Math.ceil((2 * Math.PI * Math.max(rx, ry)) / 6)));
  const out = [];
  for (let i = 0; i <= steps; i += 1) {
    const a = (i / steps) * 2 * Math.PI;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}

/** 涂满椭圆：从外往里一圈圈转（一笔）。 */
function spiral(cx, cy, rx, ry, gap) {
  const turns = Math.max(1, Math.ceil(Math.max(rx, ry) / gap));
  const per = 32;
  const out = [];
  for (let i = 0; i <= turns * per; i += 1) {
    const k = 1 - i / (turns * per);
    const a = (i / per) * 2 * Math.PI;
    out.push([cx + rx * k * Math.cos(a), cy + ry * k * Math.sin(a)]);
  }
  return out;
}

/** 涂满矩形：来回折线（一笔）。 */
function zigzag(x, y, w, h, gap) {
  const out = [];
  let left = true;
  for (let yy = y; yy <= y + h + 1e-9; yy += gap) {
    out.push(left ? [x, yy] : [x + w, yy], left ? [x + w, yy] : [x, yy]);
    left = !left;
  }
  return out;
}

/** 抽稀（Ramer–Douglas–Peucker），去掉几乎在一条直线上的点。 */
export function simplify(pts) {
  if (pts.length <= 2) return pts.map(round);
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let far = -1;
    let dist = TOLERANCE;
    for (let i = a + 1; i < b; i += 1) {
      const d = lineDistance(pts[i], pts[a], pts[b]);
      if (d > dist) { dist = d; far = i; }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i += 1) {
    if (!keep[i]) continue;
    const p = round(pts[i]);
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1] || i === pts.length - 1) out.push(p);
  }
  return out;
}

const round = (p) => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10];

function lineDistance(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  // 首尾几乎重合（画一圈回到起点，浮点差一点点）：按到起点的距离算，不然除以极小的数会算出 NaN，整圈只剩两个点。
  if (len < 1e-6) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
}

/** SVG 路径 → 几笔（每个 M 开一笔）。 */
export function svgPath(d) {
  const tokens = String(d).match(/[MLHVCSQTAZmlhvcsqtaz]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) ?? [];
  if (!tokens.length || !/^[Mm]$/.test(tokens[0])) return { error: "draw path 要以 M 开头，比如：draw path M10 10 L100 10 Q150 50 100 90 Z" };
  if (tokens.length > 4000) return { error: "路径太长，分几条写" };
  const strokes = [];
  let cur = null;
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let cmd = "";
  let lastCtrl = null; // C/S 的第二个控制点、Q/T 的控制点（S、T 要镜像它）
  let lastKind = "";
  let i = 0;
  const num = () => {
    const t = tokens[i];
    if (t === undefined || /[A-Za-z]/.test(t)) throw new Error(`「${cmd}」后面的数不够`);
    i += 1;
    return Number(t);
  };
  const more = () => i < tokens.length && !/[A-Za-z]/.test(tokens[i]);
  const push = (px, py) => { cur.push([px, py]); x = px; y = py; };
  const cubic = (x1, y1, x2, y2, ex, ey) => {
    const n = Math.max(4, Math.min(24, Math.ceil((Math.hypot(x1 - x, y1 - y) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(ex - x2, ey - y2)) / 6)));
    const [ox, oy] = [x, y];
    for (let k = 1; k <= n; k += 1) {
      const t = k / n;
      const u = 1 - t;
      cur.push([u * u * u * ox + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * ex, u * u * u * oy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * ey]);
    }
    x = ex; y = ey;
  };
  const quad = (qx, qy, ex, ey) => cubic(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey);
  try {
    while (i < tokens.length) {
      if (/[A-Za-z]/.test(tokens[i])) { cmd = tokens[i]; i += 1; }
      else if (!cmd) throw new Error("路径开头要是 M");
      const rel = cmd === cmd.toLowerCase();
      const C = cmd.toUpperCase();
      const ox = rel ? x : 0;
      const oy = rel ? y : 0;
      if (C !== "Z" && !more()) throw new Error(`「${cmd}」后面要有数`);
      switch (C) {
        case "M": {
          const px = num() + ox;
          const py = num() + oy;
          cur = [];
          strokes.push(cur);
          push(px, py);
          sx = px; sy = py;
          cmd = rel ? "l" : "L"; // M 后面接着的坐标对当 L
          lastKind = "";
          break;
        }
        case "L": push(num() + ox, num() + oy); lastKind = ""; break;
        case "H": push(num() + ox, y); lastKind = ""; break;
        case "V": push(x, num() + oy); lastKind = ""; break;
        case "C": {
          const x1 = num() + ox; const y1 = num() + oy; const x2 = num() + ox; const y2 = num() + oy; const ex = num() + ox; const ey = num() + oy;
          cubic(x1, y1, x2, y2, ex, ey); lastCtrl = [x2, y2]; lastKind = "C";
          break;
        }
        case "S": {
          const [x1, y1] = lastKind === "C" ? [2 * x - lastCtrl[0], 2 * y - lastCtrl[1]] : [x, y];
          const x2 = num() + ox; const y2 = num() + oy; const ex = num() + ox; const ey = num() + oy;
          cubic(x1, y1, x2, y2, ex, ey); lastCtrl = [x2, y2]; lastKind = "C";
          break;
        }
        case "Q": {
          const qx = num() + ox; const qy = num() + oy; const ex = num() + ox; const ey = num() + oy;
          quad(qx, qy, ex, ey); lastCtrl = [qx, qy]; lastKind = "Q";
          break;
        }
        case "T": {
          const [qx, qy] = lastKind === "Q" ? [2 * x - lastCtrl[0], 2 * y - lastCtrl[1]] : [x, y];
          const ex = num() + ox; const ey = num() + oy;
          quad(qx, qy, ex, ey); lastCtrl = [qx, qy]; lastKind = "Q";
          break;
        }
        case "A": {
          const rx = Math.abs(num()); const ry = Math.abs(num()); const rot = num(); const large = num() !== 0; const sweep = num() !== 0;
          const ex = num() + ox; const ey = num() + oy;
          arc(rx, ry, rot, large, sweep, ex, ey);
          lastKind = "";
          break;
        }
        case "Z": push(sx, sy); lastKind = ""; break;
        default: throw new Error(`不认识「${cmd}」`);
      }
    }
  } catch (error) {
    return { error: `SVG 路径有错：${error.message}` };
  }
  return { strokes: strokes.filter((s) => s.length) };

  // 椭圆弧：端点式 → 中心式（SVG 规范附录 B.2.4），再按角度取点。
  function arc(rx, ry, rotDeg, large, sweep, ex, ey) {
    if (rx === 0 || ry === 0 || (x === ex && y === ey)) { push(ex, ey); return; }
    const phi = (rotDeg * Math.PI) / 180;
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);
    const dx = (x - ex) / 2;
    const dy = (y - ey) / 2;
    const x1p = cos * dx + sin * dy;
    const y1p = -sin * dx + cos * dy;
    const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if (lambda > 1) { rx *= Math.sqrt(lambda); ry *= Math.sqrt(lambda); }
    const num2 = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
    const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
    let k = Math.sqrt(Math.max(0, num2 / den));
    if (large === sweep) k = -k;
    const cxp = (k * rx * y1p) / ry;
    const cyp = (-k * ry * x1p) / rx;
    const cx = cos * cxp - sin * cyp + (x + ex) / 2;
    const cy = sin * cxp + cos * cyp + (y + ey) / 2;
    const angle = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    const t1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dt = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dt > 0) dt -= 2 * Math.PI;
    else if (sweep && dt < 0) dt += 2 * Math.PI;
    const n = Math.max(4, Math.min(64, Math.ceil((Math.abs(dt) * Math.max(rx, ry)) / 6)));
    for (let s = 1; s <= n; s += 1) {
      const t = t1 + (dt * s) / n;
      const px = cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin;
      const py = cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos;
      cur.push([px, py]);
    }
    x = ex; y = ey;
  }
}

/** 画布坐标是不是都在画布里（宽 w 高 h）：出界的点会点到工具栏、别的控件上，整条不画。 */
export function outside(strokes, w, h) {
  for (const s of strokes) for (const [px, py] of s) if (px < -0.5 || py < -0.5 || px > w + 0.5 || py > h + 0.5) return [px, py];
  return null;
}

/**
 * 一块区域里最大的空白矩形（网页画板的 canvas 常常不出现在控件树里，只是页面上一大片没有控件的地方）。
 * @param box - 外框 [x, y, w, h]。
 * @param boxes - 占地方的控件 [x, y, w, h]。
 * @returns 最大的空白矩形 [x, y, w, h]，或 null。按 cell 大小的格子算（直方图 + 单调栈），线性。
 */
export function emptyArea(box, boxes, cell = 16) {
  const [bx, by, bw, bh] = box;
  const cols = Math.max(1, Math.floor(bw / cell));
  const rows = Math.max(1, Math.floor(bh / cell));
  if (cols * rows > 200_000) return null;
  const used = new Uint8Array(cols * rows);
  for (const [x, y, w, h] of boxes) {
    const c0 = Math.max(0, Math.floor((x - bx) / cell));
    const c1 = Math.min(cols - 1, Math.floor((x + w - bx - 1e-6) / cell));
    const r0 = Math.max(0, Math.floor((y - by) / cell));
    const r1 = Math.min(rows - 1, Math.floor((y + h - by - 1e-6) / cell));
    for (let r = r0; r <= r1; r += 1) for (let c = c0; c <= c1; c += 1) used[r * cols + c] = 1;
  }
  const height = new Array(cols).fill(0);
  let best = null;
  let bestArea = 0;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) height[c] = used[r * cols + c] ? 0 : height[c] + 1;
    const stack = [];
    for (let c = 0; c <= cols; c += 1) {
      const hgt = c === cols ? 0 : height[c];
      let start = c;
      while (stack.length && stack[stack.length - 1][1] >= hgt) {
        const [s, sh] = stack.pop();
        const area = sh * (c - s);
        if (area > bestArea) { bestArea = area; best = [s, r - sh + 1, c - s, sh]; }
        start = s;
      }
      stack.push([start, hgt]);
    }
  }
  if (!best) return null;
  // 四边各收进半格，免得贴着旁边的控件。
  const [c, r, w, h] = best;
  return [bx + c * cell + cell / 2, by + r * cell + cell / 2, w * cell - cell, h * cell - cell];
}
