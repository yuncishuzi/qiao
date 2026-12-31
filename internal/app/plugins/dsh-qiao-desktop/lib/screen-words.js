/**
 * screen-words.js — 说话时屏幕上的字，给语音识别当热词（用户 12-22：用户多半照着屏幕上的字说）。
 *
 * 壳在按下说话键时截一次屏、在本机读出字（internal/app/quick_screen.go），一行行送来（音频流里的 op "screen"；
 * 读着的时候先来一个 "reading"）。这里挑哪些能传、拆成人会照着念的短词，交给 lib/realtime.js 连的时候带上。
 *
 * - 只在内存里：听完、过了 KEEP_MS、来了新的一屏就丢；不写盘，不进日志（只记个数），不给模型。
 * - 像密码、验证码、密钥的不传。标签有无数种叫法、还会认漏，词表补不完（12-22 两次复审），所以英文、字母数字默认不传，
 *   只放行：和中文写在同一行、整屏又没有密码类标签的英文词；带常见扩展名的文件名。装着的应用名另外给（index.js）。
 *   单独占一格的英文词不传：英文按钮本来就认得。带数字、符号的一整串不传（文件名里的 - _ . 除外）。
 *   英文紧跟在「…码」「…号」「…钥」后面的行、「第 N 个」的行（逐个抄的助记词）也不传。
 * - 中文照传；写着标签的那行和它上下各一行不传。出现助记词、私钥，整屏都不传。
 *   认不出的：和中文写在同一行、没有标签的英文密码；离标签远的中文密码。
 * - 壳认得没把握的行、单字的行带 WEAK 记号：只用来认标签，不当热词。
 * - 无痕时一个字都不给（private）。
 * - 名字、按钮这类短的在前，整句话拆开的在后，最多 MAX 个。
 */
import { sensitive } from "./sensitive.js";
import { spokenParts } from "./names.js";

export const MAX = 800;
/** 读到以后多久没开始说就不要了。 */
export const KEEP_MS = 10_000;
/** 连的时候字还没读完，最多等这么久（声音先攒着，不丢）。 */
export const WAIT_MS = 400;
/** 听着的时候换了一屏：有这么多个没带过的、占到这个比例，才值得重新连一次。 */
const FRESH_MIN = 5;
const FRESH_SHARE = 0.3;
const SHORT = 6; // 这么短的多半是名字、按钮
const LONG = 15; // 热词最多几个字
const PIECE = 10; // 长句拆成的词组最多几个字
// 中文标签先去掉空格再认（「密 码」）；英文的按词认
const LABEL = /密[码碼钥鑰匙]|口令|金[钥鑰]|秘[钥鑰]|私[钥鑰]|[憑凭][证證][码碼]|(?:[验驗][证證]|校[验驗]|授[权權]|提取|激活|恢[复復]|登[录錄]|[动動][态態]|取件|安全|[识識][别別]|[邀][请請]|[兑兌][换換]|[备備]份|解[锁鎖]|支付|一次性)[码碼]/;
const LABEL_EN = /pass\s*(?:word|code|phrase|key)|(?:^|[^a-z])(?:pass|passwd|pwd|pin|otp|cvv|cvc|2fa|mfa|psk)(?![a-z])|secret|token|credential|(?:api|access|license|recovery|backup|security|verification|activation|private)[\s_-]*(?:key|code)/i;
const SEED = /助[记記](?:[词詞]|[单單][词詞]|短[语語])|(?:恢[复復]|[备備]份|种子|種子|[钱錢]包)(?:短[语語]|[词詞]|[单單][词詞])|私[钥鑰]|(?<!\d)(?:12|15|18|21|24|十二|二十四)[个個]?(?:英文)?[单單]?[词詞]/;
const SEED_EN = /mnemonic|(?:seed|recovery|secret|backup|wallet)\s*(?:phrase|words?)|private\s*key|(?<!\d)(?:12|15|18|21|24|twelve|twenty[\s-]*four)[\s-]*words?/i;
const WEAK = "\u0001";
const FILE = /\.(?:docx?|x[li1|]sx?|pptx?|pdf|csv|txt|wps|et|dps|pages|numbers|png|jpe?g|gif|webp|heic|svg|psd|mp[34]|mov|wav|m4a|zip|rar|7z|dmg|html?)$/i;
const squeeze = (t) => t.replace(/\s+/g, "");
const labelled = (t) => LABEL.test(squeeze(t)) || LABEL_EN.test(t);
const seeded = (t) => SEED.test(squeeze(t)) || SEED_EN.test(t);
const HAN = /\p{Script=Han}/u;
const PUNCT = /[\s,，.。!！?？;；:：、…"“”'‘’()（）[\]【】{}<>《》|｜/\\=+*&^%$#@~`·•→←↑↓]+/u;

let segmenter;
/** 一句话按词拆开，再拼成最多 PIECE 个字的几段。 */
function pieces(text) {
  segmenter ??= new Intl.Segmenter("zh", { granularity: "word" });
  const out = [];
  let cur = "";
  for (const { segment } of segmenter.segment(text)) {
    if ([...cur].length + [...segment].length > PIECE && cur) {
      out.push(cur);
      cur = "";
    }
    cur += segment;
  }
  if (cur) out.push(cur);
  return out;
}

/** 屏幕上的几行字 → 热词。 */
export function wordsOf(lines) {
  const short = new Set();
  const long = new Set();
  const names = [];
  const all = (lines ?? []).map((l) => {
    const t = String(l ?? "").normalize("NFKC");
    return { weak: t.startsWith(WEAK), text: t.replaceAll(WEAK, "").trim() };
  }).filter((l) => l.text);
  // 标签可能被拆成两行（「密」「码」）：连起来也认一次
  const whole = all.map((l) => l.text).join(" ");
  if (seeded(whole)) return [];
  const hanOnly = labelled(whole);
  const secret = all.map((l) => labelled(l.text) || sensitive(l.text));
  all.forEach(({ weak, text: line }, i) => {
    // 「密码：青山绿水」、上下行就是内容的：中文的也不要
    if (weak || secret[i] || secret[i - 1] || secret[i + 1]) return;
    // 一串小写英文词（四个起）前面带几个中文字的，不像人写的话：英文不要
    const mixed = !hanOnly && HAN.test(line) && (line.match(/(?<![A-Za-z])[a-z]{3,}(?![A-Za-z])/g) ?? []).length < 4;
    for (const raw of line.split(/(?:[:：](?!\/\/)|[\s,，。、;；!！?？|｜“”"'()（）[\]【】《》])+/u)) {
      const file = !hanOnly && FILE.test(raw);
      const name = file ? raw.replace(FILE, "") : raw;
      const latin = file ? !/[^\p{L}\-_—–.·]/u.test(name) : mixed && !/[码碼号號钥鑰]\s*(?:[:：]|是|为)?\s*[A-Za-z]/u.test(line) && !/第\s*\d+\s*[个個]/.test(line) && !/[^\p{L}]/u.test(name);
      for (const p of (latin ? name : name.replace(/[^\p{Script=Han}]+/gu, " ")).split(new RegExp(`${PUNCT.source}|[-_—–.]+`, "u"))) {
        if (!p) continue;
        if (HAN.test(p)) names.push(p.replace(/[A-Za-z0-9]{6,}/g, " "));
        else if (/^[A-Za-z]{3,15}$/.test(p)) (p.length <= 10 ? short : long).add(p);
      }
    }
  });
  for (const w of spokenParts(names)) ([...w].length <= SHORT ? short : long).add(w);
  for (const n of names) {
    for (const p of n.split(/[\s\-_]+/)) if ([...p].length > LONG) for (const w of pieces(p)) if ([...w].length > 1) long.add(w);
  }
  return [...short, ...[...long].filter((w) => !short.has(w))].slice(0, MAX);
}

/**
 * @param private 下一句进的是无痕会话：不留、不给、不等
 * @param onFresh 听着的时候换了一屏、值得重新连时叫一声
 * @param log 只记个数
 */
export function createScreenWords({ private: hidden = () => false, onFresh = () => {}, log = () => {}, now = Date.now, timers = globalThis } = {}) {
  let list = [];
  let at = -Infinity;
  let sent = new Set();
  let listening = false;
  let waiting = null; // { promise, done }
  let forget = null;
  const clear = () => {
    list = [];
    at = -Infinity;
  };
  const settle = () => {
    waiting?.done();
    waiting = null;
  };
  const later = () => {
    if (forget) timers.clearTimeout(forget);
    forget = timers.setTimeout(() => {
      forget = null;
      if (!listening) clear();
    }, KEEP_MS);
    forget?.unref?.();
  };
  return {
    /** 壳送来的一帧；不是屏幕的回 false。 */
    frame(f) {
      if (f?.op === "reading") {
        if (!waiting) {
          let done;
          const promise = new Promise((resolve) => (done = resolve));
          waiting = { promise, done };
        }
        return true;
      }
      if (f?.op !== "screen") return false;
      try {
        list = hidden() ? [] : wordsOf(f.words);
      } catch {
        list = [];
      }
      at = now();
      settle();
      later();
      if (listening) {
        const fresh = list.filter((w) => !sent.has(w)).length;
        if (fresh >= FRESH_MIN && fresh >= list.length * FRESH_SHARE) onFresh();
      }
      log(`screen: ${f.words?.length ?? 0} lines, ${list.length} words`);
      return true;
    },
    /** 要连了：字还在读的话等它一下。没有在读的回 null。 */
    ready: () => (hidden() ? null : waiting?.promise ?? null),
    /** 现在能带的（连的时候取）；记下带过哪些。 */
    take() {
      if (hidden() || (!listening && now() - at > KEEP_MS)) clear();
      sent = new Set(list);
      return list;
    },
    /** 开始听、听完：听完就丢。 */
    listen(on) {
      listening = on;
      if (!on) {
        clear();
        sent = new Set();
        settle();
      }
    },
    stop() {
      if (forget) timers.clearTimeout(forget);
      clear();
      settle();
    },
  };
}
