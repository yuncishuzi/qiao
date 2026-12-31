// 画帧用的小工具：RGB 画布（每像素 3 字节）、矩形 / 圆角矩形 / 圆（边上按覆盖率混色），可复现的随机数。

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Canvas {
  constructor(w, h, bg = [0, 0, 0]) {
    this.w = w;
    this.h = h;
    this.pix = Buffer.alloc(w * h * 3);
    this.rect(0, 0, w, h, bg);
  }

  blend(x, y, c, a) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0) return;
    const i = (y * this.w + x) * 3;
    const p = this.pix;
    if (a >= 1) {
      p[i] = c[0];
      p[i + 1] = c[1];
      p[i + 2] = c[2];
      return;
    }
    p[i] = Math.round(p[i] * (1 - a) + c[0] * a);
    p[i + 1] = Math.round(p[i + 1] * (1 - a) + c[1] * a);
    p[i + 2] = Math.round(p[i + 2] * (1 - a) + c[2] * a);
  }

  /** 整像素的矩形（x、y、w、h 四舍五入）。 */
  rect(x, y, w, h, c, a = 1) {
    const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.w, Math.round(x + w)), y1 = Math.min(this.h, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) this.blend(xx, yy, c, a);
  }

  /** 按覆盖率画一个形状：inside(px, py) 判断一点在不在里面，每像素取 4×4 个点。 */
  shape(x0, y0, x1, y1, inside, c, a = 1) {
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.h, Math.ceil(y1)); y++) {
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(this.w, Math.ceil(x1)); x++) {
        let n = 0;
        for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) n++;
        if (n) this.blend(x, y, c, (a * n) / 16);
      }
    }
  }

  circle(cx, cy, r, c, a = 1) {
    this.shape(cx - r, cy - r, cx + r, cy + r, (px, py) => (px - cx) ** 2 + (py - cy) ** 2 <= r * r, c, a);
  }

  roundRect(x, y, w, h, r, c, a = 1) {
    r = Math.min(r, w / 2, h / 2);
    const inside = (px, py) => {
      const dx = Math.max(x + r - px, 0, px - (x + w - r));
      const dy = Math.max(y + r - py, 0, py - (y + h - r));
      return px >= x && px <= x + w && py >= y && py <= y + h && dx * dx + dy * dy <= r * r;
    };
    this.shape(x, y, x + w, y + h, inside, c, a);
  }
}

export const mix = (c1, c2, f) => c1.map((v, i) => Math.round(v * (1 - f) + c2[i] * f));
