/**
 * 发消息、点菜单前的三条结构判断（12-21 真实会话：「发好了吗」只发了「好了」；说「撤回」点了「删除」；同一句发了两遍）。
 * 只看结构：用户原话里的位置、界面上的标签、这一批里别的指令，不列词表，不猜意思。拿不准就不拦。
 */
import { norm, textOf } from "./tree.js";

// 一段话的边界：句末、分句的标点，引号括号，空白。
const BOUND = /[\s。！？!?.;；,，、:：…~～「」『』"“”'‘’()（）[\]【】<>《》]/u;
const FIELD = /TextField|TextArea|SearchField|ComboBox/;
/** 原话里 X 后面最多还剩几个字没打进去才算「前半截」。 */
const CUT_MAX = 4;
/** 只剩这么几个字、又跟别处对不上才拦下（复审：剩两个字的多半是别的成分，「你好给他」）；更长的只附 ⚠。 */
const CUT_HARD = 1;
/** 同一个窗口里刚发过同样的字，多久之内再发要先看一眼界面。 */
export const RESEND_MS = 2 * 60 * 1000;

/** a 里有没有连着的两个字也出现在 b 里（「给张三」和「张三」）。 */
function sharesPair(a, b) {
  const chars = Array.from(a);
  const hay = norm(b);
  for (let k = 0; k + 1 < chars.length; k += 1) {
    const pair = norm(chars[k] + chars[k + 1]);
    if (Array.from(pair).length === 2 && hay.includes(pair)) return true;
  }
  return false;
}

/**
 * 要发的字 X 是不是用户原话里一段的严格前缀、后半截直接通到这一段的末尾（「发好了吗」打了「好了」）。
 * X 在原话里有一处后面紧跟着段尾：发的是整段，不管。后半截是这一批别的打字打过的（typed），或者有连着两个字
 * 出现在这一批别的指令、界面上（context：「发个你好给张三」的「给张三」是收件人）：是别的成分，不管。
 * @returns null，或 { rest, quote, hard }：hard 拦下，否则附 ⚠
 */
export function cutShort(asked, text, { typed = [], context = [] } = {}) {
  const x = String(text ?? "").trim();
  const said = String(asked ?? "");
  // 全是数字的（验证码、金额、编号）不管：后面跟着的是单位、别的成分。
  if (!x || !said || /^[\d\s.,，。:：+\-/]+$/.test(x)) return null;
  let found = null;
  for (let at = said.indexOf(x); at >= 0; at = said.indexOf(x, at + 1)) {
    const tail = Array.from(said.slice(at + x.length));
    let k = 0;
    while (k < tail.length && !BOUND.test(tail[k])) k += 1;
    if (k === 0) return null;
    if (k <= CUT_MAX && !found) found = { at, rest: tail.slice(0, k).join(""), end: tail[k] ?? "" };
  }
  if (!found) return null;
  const { rest } = found;
  if (typed.some((t) => norm(t).includes(norm(rest)))) return null;
  if (context.some((t) => sharesPair(rest, t))) return null;
  const before = Array.from(said.slice(0, found.at));
  const head = before.slice(-12).join("").replace(/^\s+/, "");
  // 硬拦只拦最确定的：只剩 1 个字，而且原话里这一段紧跟着问号（「发好了吗？」）。「我到了吧」「明天见哦」这类只附 ⚠。
  const hard = Array.from(rest).length <= CUT_HARD && /^[？?]$/.test(found.end);
  return { rest, quote: `${before.length > 12 ? "…" : ""}${head}${x}${rest}`, hard };
}

/** 界面上（正在写的输入框以外）有没有这段字：一行的字就是它，或者四个字以上时一行里含着它。
 *  只读的文本区（消息气泡常是只读的 AXTextArea）照算；只排除能写的框和带焦点的输入框。 */
export function sentShown(tree, text) {
  const want = norm(text);
  if (!want) return false;
  const long = Array.from(want).length >= 4;
  return (tree?.rows ?? []).some((r) => {
    if (r.writable === true || (FIELD.test(r.role ?? "") && r.flags?.has("focused"))) return false;
    const t = norm(textOf(r));
    return t === want || (long && t.includes(want));
  });
}

/**
 * 点的是弹出菜单里的一项：用户原话里有同一个菜单里另一项的完整文字、却没有点的这一项的文字，回 { said, picked, off }。
 * 拿界面上的标签比原话，不是词表。两个字以下的标签不比（太容易碰上）。只拦最确定的：
 * - 原话里那一项的标签是点的这一项的一部分（「打开」⊂「打开方式」）不算；
 * - 点的这一项是子菜单入口（下面还有一层菜单）不比；
 * - 带英文字母的标签按词比（「opened」里没有「Open」）。
 */
export function menuMismatch(tree, row, asked) {
  if (!row || !/MenuItem$/.test(row.role ?? "")) return null;
  const said = norm(asked);
  if (!said) return null;
  const label = (r) => norm(textOf(r));
  const words = ` ${String(asked).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const inSaid = (r) => {
    const raw = String(textOf(r)).normalize("NFKC").toLowerCase();
    if (!/[a-z]/.test(raw)) return said.includes(label(r));
    const w = raw.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    return Boolean(w) && words.includes(` ${w} `);
  };
  const picked = label(row);
  if (Array.from(picked).length < 2 || inSaid(row)) return null;
  const rows = tree?.rows ?? [];
  const holder = rows[row.parent];
  if (!holder || !/Menu$/.test(holder.role ?? "")) return null;
  const at = rows.indexOf(row);
  if (at >= 0 && rows.some((r) => r.parent === at && /Menu$/.test(r.role ?? ""))) return null;
  const hits = rows.filter((r) => r !== row && r.parent === row.parent && /MenuItem$/.test(r.role ?? "") && Array.from(label(r)).length >= 2
    && !picked.includes(label(r)) && inSaid(r));
  if (!hits.length) return null;
  const best = hits.reduce((a, b) => (label(b).length > label(a).length ? b : a));
  return { said: textOf(best).trim(), picked: textOf(row).trim(), off: Boolean(best.flags?.has("disabled")) };
}
