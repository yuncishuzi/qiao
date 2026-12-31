// 图案取样和比对（通用）：同一窗口里一块块图案的取样、两张样本的差别、一组样本和当前格子一一配对、
// 弹层盖住时窗口两侧变暗的检测，以及从截图里切一块交给解法包。
// 解法包在自己的进程里也用这几样（lib/solver-host.mjs 把它们交给包的 step），宿主和包的取样一模一样。

// 对比同一窗口内的图案。取中心区域，避开边框和阴影，按各自大小归一化。
export function sample(raw, pointsWide, [x, y, w, h]) {
  if (!raw?.data || !(raw.channels >= 3) || !(pointsWide > 0)) return null;
  const scale = raw.width / pointsWide;
  const a = new Uint8Array(12 * 12 * 3);
  let p = 0;
  for (let j = 0; j < 12; j++)
    for (let i = 0; i < 12; i++) {
      const u = Math.floor((x + w * (0.14 + 0.06 * (i + 0.5))) * scale);
      const v = Math.floor((y + h * (0.14 + 0.06 * (j + 0.5))) * scale);
      if (u < 1 || v < 1 || u >= raw.width - 1 || v >= raw.height - 1) return null;
      const k = (v * raw.width + u) * raw.channels;
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) sum += raw.data[k + c + (dx + dy * raw.width) * raw.channels];
        a[p++] = sum / 9;
      }
    }
  return a;
}

export function difference(a, b) {
  if (!a || !b) return Infinity;
  let best = Infinity;
  for (let y = -1; y <= 1; y++)
    for (let x = -1; x <= 1; x++) {
      let sum = 0;
      const d = (12 * y + x) * 3;
      for (let j = 1; j < 11; j++) for (let i = j * 36 + 3; i < j * 36 + 33; i++) sum += Math.abs(a[i] - b[i + d]);
      best = Math.min(best, sum / 300);
    }
  return best;
}

// 一组样本和当前格子一一配对：格子可能自动重排，不能让两张样本共用一个格子。
// view.cells：[{ images: [样本…] }]；expected：样本数组（null 表示不核对这一张）。不给 expected 算对上。
export function matchesExpected(view, expected) {
  if (!expected) return true;
  if (view?.cells?.length !== expected.length) return false;
  // 先选最近的一项可能占掉另一张样本唯一能用的位置。沿可替代的配对重新分配。
  const options = expected.filter(Boolean).map((patch) =>
    view.cells.flatMap((cell, i) => cell.images.some((image) => difference(patch, image) < 32) ? [i] : []),
  );
  const owners = [];
  function assign(index, visited) {
    for (const i of options[index]) {
      if (visited.has(i)) continue;
      visited.add(i);
      if (owners[i] === undefined || assign(owners[i], visited)) {
        owners[i] = index;
        return true;
      }
    }
    return false;
  }
  return options.every((_, i) => assign(i, new Set()));
}

// 只保存窗口两侧的亮度。居中弹层出现时，原窗口两侧通常同时变暗。
// 单有变暗不足以放行，调用方还要复核弹层上的文字和位置。
export function margins(raw) {
  if (!(raw?.channels >= 3 && raw.width > 0 && raw.height > 0)) return null;
  const values = [];
  for (const x of [0.06, 0.94])
    for (let j = 1; j <= 12; j++) {
      const k = (Math.floor((raw.height * j) / 13) * raw.width + Math.floor(raw.width * x)) * raw.channels;
      values.push((raw.data[k] + raw.data[k + 1] + raw.data[k + 2]) / 3);
    }
  return values;
}

export function dimmedBehind(previous, raw) {
  const current = margins(raw);
  if (!current || !previous) return false;
  return [0, 12].every(
    (start) =>
      current.slice(start, start + 12).filter((v, j) => {
        const old = previous[start + j];
        return old > 60 && v < old * 0.84 && v > old * 0.15;
      }).length >= 7,
  );
}

/** 块的取样按外框记：同一个外框（取整到点）一张样本。 */
export const boxKey = (box) => box.map((v) => Math.round(v)).join(",");

/**
 * 从截图（raw，宽 pointsWide 点）里切一块交给解法包：外框按像素对齐，切出来的块和原图逐像素一样，
 * 包在切块上取样和在整张图上取样结果相同。回 `{ box（点）, scale（每点几像素）, width, height, channels, data（base64）}`，切不出回 null。
 */
export function cropOf(raw, pointsWide, [x, y, w, h]) {
  if (!raw?.data || !(raw.channels >= 3) || !(pointsWide > 0) || !(w > 0) || !(h > 0)) return null;
  const scale = raw.width / pointsWide;
  const x0 = Math.max(0, Math.floor(x * scale));
  const y0 = Math.max(0, Math.floor(y * scale));
  const x1 = Math.min(raw.width, Math.ceil((x + w) * scale));
  const y1 = Math.min(raw.height, Math.ceil((y + h) * scale));
  if (x1 - x0 < 3 || y1 - y0 < 3) return null;
  const cw = x1 - x0, ch = y1 - y0, c = raw.channels;
  const out = Buffer.alloc(cw * ch * c);
  for (let j = 0; j < ch; j++) {
    const from = ((y0 + j) * raw.width + x0) * c;
    out.set(raw.data.subarray(from, from + cw * c), j * cw * c);
  }
  return { box: [x0 / scale, y0 / scale, cw / scale, ch / scale], scale, width: cw, height: ch, channels: c, data: out.toString("base64") };
}

/** 样本转成能写进 JSON 的字（base64）和转回来。 */
export const packPatch = (patch) => (patch ? Buffer.from(patch.buffer, patch.byteOffset, patch.length).toString("base64") : null);
export const unpackPatch = (text) => (typeof text === "string" && text ? new Uint8Array(Buffer.from(text, "base64")) : null);
