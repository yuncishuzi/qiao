// 在原选区内微调规则网格。用重复出现的行列边缘核对外框，不扩大操作范围。
function axis(length, cross, count, stride, across, data) {
  if (count < 3 || length < count * 10) return null;
  const delta = Math.min(8, Math.floor(length / count / 5));
  const edges = new Float32Array(length);
  const step = Math.max(1, Math.floor(cross / 256));
  for (let i = 1; i < length; i++) {
    let sum = 0;
    for (let j = 0; j < cross; j += step) {
      const k = i * stride + j * across;
      for (let ch = 0; ch < 3; ch++) sum += Math.abs(data[k + ch] - data[k + ch - stride]);
    }
    edges[i] = sum / (3 * Math.ceil(cross / step));
  }
  const peak = (start, end) => {
    let best = start;
    for (let i = start + 1; i <= end; i++) if (edges[i] > edges[best]) best = i;
    return best;
  };
  const lo = peak(1, delta), hi = peak(length - delta, length - 1);
  if (Math.min(edges[lo], edges[hi]) < 24) return null;
  let hits = 0;
  for (let i = 1; i < count; i++) {
    const x = Math.round(lo + (hi - lo) * i / count);
    if (edges[peak(x - 1, x + 1)] >= 16) hits++;
  }
  return hits >= (count - 1) * 0.75 ? [lo, hi] : null;
}

export function alignGrid({ width, height, data }, { rect, rows, cols }) {
  if (width !== rect[2] || height !== rect[3] || data?.length !== width * height * 3 || !rows || !cols) return null;
  const x = axis(width, height, cols, 3, width * 3, data);
  const y = axis(height, width, rows, width * 3, 3, data);
  if (!x || !y) return null;
  return [rect[0] + x[0], rect[1] + y[0], x[1] - x[0], y[1] - y[0]];
}
