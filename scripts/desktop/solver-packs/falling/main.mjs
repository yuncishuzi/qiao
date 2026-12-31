// 落块拼行（实时盘面，frames 喂法，宿主协议见插件的 lib/live.js）：每轮拿到井里的像素，按格子认出占没占，
// 选好旋转和横移，换成方向键和空格。
// 只在顶端有独立四格连通块时落子。枚举旋转和横移，模拟消行后再评价井面。
function rotate(shape) {
  const bottom = Math.max(...shape.map(([r]) => r));
  return shape.map(([r, c]) => [c, bottom - r]);
}
export function plan(grid) {
  const w = grid[0].length,
    h = grid.length;
  const top = grid.findIndex((row) => row.some(Boolean));
  if (top < 0 || top > 4) return null;
  const start = [top, grid[top].findIndex(Boolean)],
    cells = [start];
  for (const [r, c] of cells) {
    for (const [y, x] of [
      [r + 1, c],
      [r - 1, c],
      [r, c + 1],
      [r, c - 1],
    ]) {
      if (grid[y]?.[x] && !cells.some(([i, j]) => y === i && x === j)) cells.push([y, x]);
      if (cells.length > 4) return null;
    }
  }
  if (cells.length !== 4) return null;
  const left = Math.min(...cells.map(([, c]) => c));
  const board = grid.map((row) => row.slice());
  for (const [r, c] of cells) board[r][c] = 0;
  let shape = cells.map(([r, c]) => [r - top, c - left]),
    best;
  const fits = (y, x) => shape.every(([r, c]) => board[r + y]?.[c + x] === 0);
  for (let rot = 0; rot < 4; rot++, shape = rotate(shape)) {
    if (!fits(top, left)) break;
    for (let x = 0; x < w; x++) {
      const dx = x - left,
        direction = Math.sign(dx);
      if (!fits(top, x)) continue;
      let reachable = true;
      for (let i = left; i !== x; i += direction) if (!fits(top, i)) reachable = false;
      if (!reachable) continue;
      let y = top;
      while (fits(y + 1, x)) y++;
      const copy = board.map((row) => row.slice());
      for (const [r, c] of shape) copy[y + r][x + c] = 1;
      const after = copy.filter((row) => row.includes(0));
      let height = 0,
        holes = 0,
        rough = 0,
        prev = 0,
        peak = 0;
      for (let c = 0; c < w; c++) {
        let high = 0;
        for (let r = 0; r < after.length; r++) {
          if (after[r][c]) high ||= after.length - r;
          else if (high) holes++;
        }
        if (c) rough += Math.abs(high - prev);
        prev = high;
        height += high;
        peak = Math.max(peak, high);
      }
      const cost =
        9 * holes + 0.55 * height + 0.8 * rough + 1.2 * peak - 4 * (h - after.length) + 0.01 * (rot + Math.abs(dx));
      if (!best || cost < best.cost) best = { rot, dx, cost };
    }
  }
  return best;
}
export function decide({ grid }) {
  if (!grid) return "wait";
  const p = plan(grid);
  return p ? "drop " + p.rot + " " + p.dx : "wait";
}

const diff = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
/** 每格中心和左上格的底色差得多就算占着。 */
export function readWell({ width, height, data }, rows, cols) {
  const at = (x, y) => {
    const k = 3 * (Math.floor(y) * width + Math.floor(x));
    return [data[k], data[k + 1], data[k + 2]];
  };
  const w = width / cols, h = height / rows;
  const bg = at(w / 2, h / 2);
  return Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => Number(diff(bg, at((c + 0.5) * w, (r + 0.5) * h)) > 18)));
}

/** decide 的 drop 旋转 横移 → 键。横移超出井宽回 null。 */
export function keysFor(line, cols) {
  if (!/^drop [0-3] -?\d{1,2}$/.test(line)) return null;
  const [, rot, dx] = line.split(" ").map(Number);
  if (Math.abs(dx) >= cols) return null;
  return [...Array(rot).fill("up"), ...Array(Math.abs(dx)).fill(dx < 0 ? "left" : "right"), "space"];
}

let live;
export function step(msg) {
  if (msg?.live !== "frame" || !msg.pixels || !msg.rows) return "wait";
  if (msg.round === 1) live = { last: null, changed: msg.t, acted: null };
  const grid = readWell({ ...msg.pixels, data: Buffer.from(msg.pixels.data, "base64") }, msg.rows, msg.cols);
  const sig = JSON.stringify(grid);
  if (live.last !== sig) {
    live.changed = msg.t;
    live.last = sig;
    live.acted = null;
  } else if (msg.t - live.changed > 3000) return "stuck 当前区域没有变化，请核对启动提示和操作范围";
  if (live.acted === sig) return "wait";
  const line = decide({ grid });
  if (line === "wait") return line;
  const keys = keysFor(line, msg.cols);
  if (!keys) return "fail 操作策略指令无效";
  live.acted = sig;
  return "key " + keys.join(" ");
}
