/**
 * 点按前要不要问、坐标换算（从 Qiao 连接器 dsh-qiao-connectors/lib/phone-tools.js 挪来，12-11 实测过）。
 *
 * 撤不回的点按先问用户（宿主判断，不靠提示词）：点之前找落点上的那段字（按字点时就是那段字），是「发送 / 支付 / 删除 …」
 * 这类就先审批。没有字的落点（图标）不问：主屏上点 App 图标都落在没有字的地方，问了就没法用。
 *
 * 只用 Node 标准库。
 */

/** 落点算「在这段字上」的余量（Manina 截图像素）。 */
const HIT_PAD = 6;
/** 比这更长的一段字是正文、消息气泡，不当按钮看。 */
const MAX_LABEL_CHARS = 16;
/** 交给模型的文字最多多少段。 */
const MAX_PIECES = 160;
/** Manina 截图的长边上限（packages/core/src/device/view.ts VIEW_MAX）。 */
export const VIEW_MAX = 1560;

const PAY_WORDS = [
  "支付", "付款", "购买", "立即购买", "下单", "提交订单", "结算", "去结算", "转账", "充值", "确认付款", "确认支付", "立即支付",
  "pay", "buy", "purchase", "checkout", "check out", "place order", "transfer", "subscribe",
];
const OUTWARD_WORDS = [
  "发送", "发布", "发表", "提交", "确认", "确定", "同意", "删除", "移除", "清空", "卸载", "注销", "拨打", "呼叫", "授权", "退出登录",
  "send", "post", "publish", "submit", "confirm", "delete", "remove", "erase", "uninstall", "call", "sign out", "log out",
];

/** @returns "pay"（钱）、"outward"（发出去、删掉、确认）或 null（不用问）。 */
export function tapRisk(label) {
  if (typeof label !== "string") return null;
  const text = label.trim().toLowerCase();
  if (text === "" || [...text].length > MAX_LABEL_CHARS) return null;
  const has = (words) => words.some((w) => (/^[a-z ]+$/.test(w) ? new RegExp(`(^|[^a-z])${w}([^a-z]|$)`).test(text) : text.includes(w)));
  if (has(PAY_WORDS)) return "pay";
  if (has(OUTWARD_WORDS)) return "outward";
  return null;
}

/** @returns 落在 (x, y) 上的那段字（框最小的那段），没有时 undefined。坐标是 Manina 截图像素。 */
export function labelAt(pieces, x, y) {
  let best;
  for (const piece of pieces ?? []) {
    if (x < piece.left - HIT_PAD || x > piece.right + HIT_PAD || y < piece.top - HIT_PAD || y > piece.bottom + HIT_PAD) continue;
    const area = (piece.right - piece.left) * (piece.bottom - piece.top);
    if (best === undefined || area < best.area) best = { text: piece.text, area };
  }
  return best?.text;
}

/** Manina 截图（view）的大小：画面本身，或长边缩到 1560（view.ts viewSize）。 */
export function viewSize(frameWidth, frameHeight) {
  const long = Math.max(frameWidth, frameHeight);
  if (long <= VIEW_MAX) return [frameWidth, frameHeight];
  return [Math.max(1, Math.round((frameWidth * VIEW_MAX) / long)), Math.max(1, Math.round((frameHeight * VIEW_MAX) / long))];
}

/** 模型给的坐标（它看到的那张图）→ Manina 截图像素。 */
export function toScreen(view, x, y) {
  return [Math.round((x * view.width) / view.shownWidth), Math.round((y * view.height) / view.shownHeight)];
}

/** 屏幕上的文字，一行一段，坐标换成模型看到的那张图的像素。 */
export function piecesText(view) {
  const sx = view.width / view.shownWidth;
  const sy = view.height / view.shownHeight;
  const all = view.text ?? [];
  const lines = all.slice(0, MAX_PIECES).map((p) => `${JSON.stringify(p.text)} @ ${Math.round(p.x / sx)},${Math.round(p.y / sy)}`);
  if (all.length > MAX_PIECES) lines.push(`…（还有 ${all.length - MAX_PIECES} 段没列出）`);
  return lines.length === 0 ? "（屏幕上没有认出文字）" : lines.join("\n");
}

/** JPEG 的宽高（找 SOF 段）：面板上点按时换算用（Manina 的 /iphone/screen 给的是画面本身）。读不出回 null。 */
export function jpegSize(bytes) {
  const b = bytes;
  if (!b || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    const length = (b[i + 2] << 8) | b[i + 3];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: (b[i + 7] << 8) | b[i + 8], height: (b[i + 5] << 8) | b[i + 6] };
    }
    i += 2 + length;
  }
  return null;
}
