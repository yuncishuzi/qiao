/**
 * 两行字是不是同一行认字抖了一下（watch-center.js、inbox.js 共用）。
 */

/**
 * 两行差的字（编辑距离）是不是不超过 limit。先去掉两头一样的，差别只在中间几个字的长行很快。
 * meter：`{ left }`，可选，每比一格减一；减到 0 以下就不比了，回 null（没比完，不能当成不一样）。
 */
export function editsWithin(a, b, limit, meter = null) {
  if (Math.abs(a.length - b.length) > limit) return false;
  let from = 0, x = a.length, y = b.length;
  while (from < x && from < y && a[from] === b[from]) from++;
  while (x > from && y > from && a[x - 1] === b[y - 1]) { x--; y--; }
  const m = x - from, n = y - from;
  if (!m || !n) return Math.max(m, n) <= limit;
  let prev = new Uint16Array(n + 1), row = new Uint16Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    if (meter && (meter.left -= n) < 0) return null;
    row[0] = i;
    let low = i;
    for (let j = 1; j <= n; j++) {
      const v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[from + i - 1] === b[from + j - 1] ? 0 : 1));
      row[j] = v;
      if (v < low) low = v;
    }
    if (low > limit) return false;
    [prev, row] = [row, prev];
  }
  return prev[n] <= limit;
}

/** 一行里的数字（按先后）：数字不一样的不算抖动。 */
export const digitsOf = s => s.replace(/\D+/g, " ").trim();

/**
 * 都至少 4 个字，数字一模一样，差的字不超过长的那行的四分之一。更短的行只认完全一样。
 * 数字不一样的不算抖动（「第 1 条」→「第 2 条」、订单号、金额、时间多半是真的新内容）。
 */
export function jitter(a, b) {
  if (a === b) return true;
  const n = Math.max(a.length, b.length);
  if (Math.min(a.length, b.length) < 4 || n > 400) return false;
  return digitsOf(a) === digitsOf(b) && editsWithin(a, b, Math.floor(n / 4));
}
