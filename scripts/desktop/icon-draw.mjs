// 测试用：自己画的线段图标（24×24 视图框），四倍超采样抗锯齿画进 RGB 像素。icon-print.test.mjs、desktop.test.mjs 用。
// 折线：圆、弧用多段线段近似。
const arc = (cx, cy, r, a0, a1, n = 16) => Array.from({ length: n }, (_, i) => {
  const t0 = a0 + ((a1 - a0) * i) / n, t1 = a0 + ((a1 - a0) * (i + 1)) / n;
  return [cx + r * Math.cos(t0), cy + r * Math.sin(t0), cx + r * Math.cos(t1), cy + r * Math.sin(t1)];
});
const lens = [...arc(10, 10, 6, 0, 2 * Math.PI), [14.5, 14.5, 21, 21]];
const body = [[5, 11, 19, 11], [19, 11, 19, 21], [19, 21, 5, 21], [5, 21, 5, 11]];

export const SHAPES = {
  zoomin: [...lens, [7, 10, 13, 10], [10, 7, 10, 13]],
  zoomout: [...lens, [7, 10, 13, 10]],
  lock: [...body, [8, 11, 8, 7], ...arc(12, 7, 4, Math.PI, 2 * Math.PI, 8), [16, 7, 16, 11]],
  unlock: [...body, [8, 11, 8, 7], ...arc(12, 7, 4, Math.PI, 1.75 * Math.PI, 6)],
  plus: [[12, 4, 12, 20], [4, 12, 20, 12]],
  close: [[5, 5, 19, 19], [19, 5, 5, 19]],
  check: [[4, 12, 10, 18], [10, 18, 20, 6]],
  left: [[20, 12, 4, 12], [10, 6, 4, 12], [4, 12, 10, 18]],
  right: [[4, 12, 20, 12], [14, 6, 20, 12], [20, 12, 14, 18]],
  menu: [[4, 6, 20, 6], [4, 12, 20, 12], [4, 18, 20, 18]],
  box: [[4, 4, 20, 4], [20, 4, 20, 20], [20, 20, 4, 20], [4, 20, 4, 4]],
  download: [[12, 3, 12, 15], [7, 10, 12, 15], [12, 15, 17, 10], [4, 20, 20, 20]],
  trash: [[4, 6, 20, 6], [9, 6, 9, 3], [9, 3, 15, 3], [15, 3, 15, 6], [6, 6, 7, 21], [7, 21, 17, 21], [17, 21, 18, 6], [10, 10, 10, 17], [14, 10, 14, 17]],
};

export const segDist = (px, py, [x1, y1, x2, y2]) => {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(px - x1 - t * dx, py - y1 - t * dy);
};

/**
 * 一张 width × height 点、scale 倍的截图，浅底；icons：`[{ shape, box: [x, y, size, size]（点） }]`，按钮四周留 6 点。
 * 回 `{ data, width, height, channels: 3, left: 0, top: 0, fullWidth }`（和 deps.pixels 回的一样）。
 */
export function paintIcons(width, height, icons, { scale = 1, bg = [255, 255, 255], fg = [50, 50, 50] } = {}) {
  const W = Math.round(width * scale), H = Math.round(height * scale);
  const data = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i += 1) data.set(bg, i * 3);
  const S = 4;
  for (const { shape, box } of icons) {
    const [bx, by, bw] = box;
    const segs = SHAPES[shape];
    for (let y = Math.floor(by * scale); y < Math.ceil((by + bw) * scale); y += 1) {
      for (let x = Math.floor(bx * scale); x < Math.ceil((bx + bw) * scale); x += 1) {
        let cover = 0;
        for (let sy = 0; sy < S; sy += 1) {
          for (let sx = 0; sx < S; sx += 1) {
            const vx = ((x + (sx + 0.5) / S) / scale - bx - 6) * (24 / (bw - 12));
            const vy = ((y + (sy + 0.5) / S) / scale - by - 6) * (24 / (bw - 12));
            if (segs.some((s) => segDist(vx, vy, s) <= 1)) cover += 1;
          }
        }
        const a = cover / (S * S);
        const i = (y * W + x) * 3;
        for (let c = 0; c < 3; c += 1) data[i + c] = Math.round(bg[c] * (1 - a) + fg[c] * a);
      }
    }
  }
  return { data, width: W, height: H, channels: 3, left: 0, top: 0, fullWidth: W };
}
