// 翻牌配对（实时盘面，frames 喂法，宿主协议见插件的 lib/live.js）：每轮拿到整盘像素，每张牌取一块小样本比图案。
// 每张牌的背纹可能不同，分别保存。两张亮牌时记下图案，等游戏盖回或移走再点。
let backs, known, removed, pair, last;
function distance(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}
export function decide({ round, cards }) {
  if (!cards?.length) return "wait";
  cards = cards.map((c) => Buffer.from(c, "base64"));
  if (round === 1 || !backs) {
    backs = cards;
    known = new Map();
    removed = new Set();
    pair = last = null;
  }
  const available = cards.map((_, i) => i).filter((i) => !removed.has(i));
  const up = available.filter((i) => distance(cards[i], backs[i]) > 14);
  if (pair) {
    if (pair.some((i) => distance(cards[i], known.get(i)) < 3)) return "wait";
    if (pair.every((i) => up.includes(i))) for (const i of pair) removed.add(i);
    pair = last = null;
    return removed.size === cards.length ? "done" : "wait";
  }
  if (last !== null && !up.includes(last)) return "wait";
  if (up.length > 2) return "fail 请从全部盖住的牌开始";
  for (const i of up) known.set(i, cards[i]);
  if (up.length === 2) {
    pair = up;
    return "wait";
  }
  const down = available.filter((i) => !up.includes(i));
  const match = (i) => down.find((j) => j !== i && known.has(j) && distance(known.get(i), known.get(j)) < 4);
  let pick = up.length ? match(up[0]) : down.find((i) => known.has(i) && match(i) !== undefined);
  pick ??= down.find((i) => !known.has(i));
  if (pick === undefined) return "fail 牌面无法配对，请检查范围";
  last = pick;
  return "open " + pick;
}

/** 每张牌左上到中间取 12×12 个点，回 base64（decide 收的样子）。 */
export function readCards({ width, height, data }, rows, cols) {
  const at = (x, y) => {
    const k = 3 * (Math.floor(y) * width + Math.floor(x));
    return [data[k], data[k + 1], data[k + 2]];
  };
  const w = width / cols, h = height / rows;
  return Array.from({ length: rows * cols }, (_, i) => {
    const sample = [];
    for (let r = 0; r < 12; r++)
      for (let c = 0; c < 12; c++) sample.push(...at(((i % cols) + 0.17 + c * 0.06) * w, (Math.floor(i / cols) + 0.17 + r * 0.06) * h));
    return Buffer.from(sample).toString("base64");
  });
}

let live;
export function step(msg) {
  if (msg?.live !== "frame" || !msg.pixels || !msg.rows) return "wait";
  if (msg.round === 1) live = { last: null, changed: msg.t, acted: null, round: 0 };
  const cards = readCards({ ...msg.pixels, data: Buffer.from(msg.pixels.data, "base64") }, msg.rows, msg.cols);
  const sig = JSON.stringify(cards);
  if (live.last !== sig) {
    live.changed = msg.t;
    live.last = sig;
    live.acted = null;
  } else if (msg.t - live.changed > 3000) return "stuck 当前区域没有变化，请核对启动提示和操作范围";
  if (live.acted === sig) return "wait";
  const line = decide({ round: ++live.round, cards });
  if (line === "done") return "done 操作策略判断已完成，请核对画面";
  if (!line.startsWith("open ")) return line;
  live.acted = sig;
  return "click " + line.slice(5);
}
