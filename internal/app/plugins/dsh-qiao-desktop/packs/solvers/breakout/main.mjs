// 弹球打砖（实时盘面，frames 喂法，宿主协议见插件的 lib/live.js）：每轮拿到画布的像素，找球和挡板，左右键接球。
// 根据相邻画面估计球速，把越过侧墙的轨迹折回场内。上升时跟球，下降时提前接球。
// 按键要过一会儿才生效（宿主每帧给 clock.delayMs，插件 lib/live-clock.js）：球先按这段时间往前推，再定挡板往哪挪；
// 挡板朝按过的方向动了就回 seen，宿主拿来量这段时间。
let previous, velocity;
export function reflect(x, low, high) {
  const w = high - low;
  return low + w - Math.abs(((((x - low) % (2 * w)) + 2 * w) % (2 * w)) - w);
}
export function decide({ round, t, ball, paddle, width, delayMs = 0 }) {
  if (round === 1) previous = velocity = null;
  if (!ball || !paddle) return "wait";
  const { x, y, r } = ball;
  if (previous && t > previous.t && t - previous.t < 300 && Math.abs(y - previous.y) > 1) {
    const dx = x - previous.x,
      dy = y - previous.y;
    if (Math.hypot(dx, dy) < (t - previous.t) * 0.85 + 12) velocity = { dx, dy, dt: t - previous.t };
    else velocity = null;
  } else if (!previous || t - previous.t >= 300) velocity = null;
  previous = { x, y, t };
  // 按下去要 delayMs 才动：拿那时候球在哪来定（下降时不越过挡板那一行）。横坐标先不折回，算完落点再折回侧墙里。
  let ux = x, by = y;
  if (velocity && delayMs > 0) {
    const k = Math.min(delayMs, 500) / velocity.dt;
    by = velocity.dy > 0 ? Math.min(paddle.y - r, y + velocity.dy * k) : y + velocity.dy * k;
    ux = x + velocity.dx * (velocity.dy ? (by - y) / velocity.dy : k);
  }
  let target = reflect(ux, 12 + r, width - 12 - r);
  if (velocity?.dy > 0 && paddle.y > by) {
    const landing = ux + ((paddle.y - r - by) * velocity.dx) / velocity.dy;
    target = reflect(landing, 12 + r, width - 12 - r);
  }
  const diff = target - paddle.x;
  if (Math.abs(diff) < paddle.w * 0.21) return "wait";
  return diff < 0 ? "key left" : "key right";
}

// 找下半场近似圆形的球和细长挡板。按水平色段聚类，忽略砖阵和文字。
export function track({ data, width: w, height: h }) {
  const blobs = [];
  for (let y = Math.max(225, Math.floor(h * 0.3)); y < h; y++) {
    const bg = y * w * 3;
    let start = -1;
    for (let x = 0; x <= w; x++) {
      const i = bg + x * 3;
      if (
        x < w &&
        (Math.abs(data[i] - data[bg]) > 65 ||
          Math.abs(data[i + 1] - data[bg + 1]) > 65 ||
          Math.abs(data[i + 2] - data[bg + 2]) > 65)
      ) {
        if (start < 0) start = x;
      } else if (start >= 0) {
        if (x - start >= 4) {
          const prev = blobs.find((b) => b.bottom === y - 1 && b.left < x && b.right > start);
          if (prev) {
            prev.left = Math.min(prev.left, start);
            prev.right = Math.max(prev.right, x);
            prev.bottom = y;
          } else blobs.push({ left: start, right: x, top: y, bottom: y });
        }
        start = -1;
      }
    }
  }
  let paddle, ball;
  for (const b of blobs) {
    const width = b.right - b.left,
      height = b.bottom - b.top + 1,
      x = (b.left + b.right) / 2;
    if (width >= 50 && width > height * 3 && b.top > h * 0.65) paddle = { x, y: b.top, w: width };
    if (width >= 10 && width <= 26 && height >= 10 && height <= 26) ball = { x, y: b.top + height / 2, r: width / 2 };
  }
  return { ball: ball ?? null, paddle: paddle ?? null, width: w };
}

// 画面三秒没变就停（多半还没开始或已经结束）；按过键、画面还没变时不再按。
let live;
export function step(msg) {
  if (msg?.live !== "frame" || !msg.pixels) return "wait";
  if (msg.round === 1) live = { last: null, changed: msg.t, acted: null, round: 0, paddle: null };
  const view = track({ ...msg.pixels, data: Buffer.from(msg.pixels.data, "base64") });
  // 挡板朝按过、还没见效的方向动了：回 seen
  const marks = [];
  if (view.paddle && live.paddle != null && Math.abs(view.paddle.x - live.paddle) >= 2) {
    const dir = view.paddle.x < live.paddle ? "left" : "right";
    if ((msg.clock?.pending ?? []).some((p) => p.key === dir && p.t < msg.t)) marks.push(`seen ${dir} ${msg.t}`);
  }
  if (view.paddle) live.paddle = view.paddle.x;
  const reply = (line) => [...marks, line].join("\n");
  const sig = JSON.stringify(view);
  if (live.last !== sig) {
    live.changed = msg.t;
    live.last = sig;
    live.acted = null;
  } else if (msg.t - live.changed > 3000) return "stuck 当前区域没有变化，请核对启动提示和操作范围";
  if (live.acted === sig) return reply("wait");
  const line = decide({ ...view, round: ++live.round, t: msg.t, delayMs: msg.clock?.delayMs ?? 0 });
  if (line !== "wait") live.acted = sig;
  return reply(line);
}
