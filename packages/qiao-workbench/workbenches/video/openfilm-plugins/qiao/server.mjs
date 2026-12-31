// @ts-check
/**
 * Qiao 作为 OpenFilm 的服务（用户 12-10：剪辑里保留的 AI 功能都用 Qiao 的，不用连 OpenFilm 的服务）：
 * - asr：字幕「智能识别」。Qiao 本地的 SenseVoice（和「看视频」共用模型），逐字时间。
 * - image：「AI 生成」画面。Qiao 的生图（知识库 /v1/images），用这台电脑登录的 Qiao 账号的额度。
 * - cutout：封面「抠出主体」。Qiao 的「移除背景」（同一个生图服务，透明背景）。视频的「智能抠像」本来就在本机跑，不经这里。
 *
 * 跑在 OpenFilm Studio 的插件宿主里（studio/server/service-programs.mjs）。剪辑工作台（kind.js）启动 Studio 时把它装进
 * Qiao 自己的 Studio 的插件目录、允许运行、设成默认的转写和生图服务。活都在 Qiao 里做：这里经本机口子
 * （bridge-client.mjs → ../../qiao-bridge.mjs）发过去。
 *
 * 宿主里拿不到 openfilm/service（插件文件夹没有 node_modules），只用 Node 自带的东西；`service` 导出的就是一个 Provider：
 * 有 run 就行（plugin-host-main.mjs serviceIn）。
 */
import { callBridge } from "./bridge-client.mjs";

const ID = "qiao";
const IMAGE_MODEL = "qiao-image";
const RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4"];
const MODELS = {
  asr: [{ id: "sensevoice", name: "SenseVoice" }],
  cutout: [{ id: "qiao-cutout", name: "Qiao 抠图" }],
  image: [{ id: IMAGE_MODEL, name: "Qiao 生图", spec: { ratios: RATIOS, refs: 4, qualities: ["low", "medium", "high"], sizes: ["1k"], transparent: true } }],
};
/** 一个字最长算多久（后面没有字时，到段尾为止，但不超过这个）。 */
const MAX_CHAR = 1.2;

const round = (/** @type {number} */ n) => Math.round(n * 1000) / 1000;
const HAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const PUNCT = /^[\p{P}\p{S}]+$/u;

/**
 * Qiao 给的段（每段 chars = [[字, 起点秒], …]）→ OpenFilm 的 words（`{ token, start, end }`）：
 * 中日韩一个字一个词；SentencePiece 的「▁」开头是英文等的新词；标点跟着前一个词；一个字的结束是下一个字的开始。
 * @param {{ from: number, to: number, chars?: [string, number][] }[]} segments @param {number | null} dur
 */
export function wordsOf(segments, dur = null) {
  /** @type {{ token: string, start: number, end: number }[]} */
  const words = [];
  const cut = (/** @type {number} */ t) => round(dur === null ? t : Math.min(t, dur));
  for (const seg of segments) {
    const chars = Array.isArray(seg.chars) ? seg.chars.filter((c) => Array.isArray(c) && typeof c[0] === "string" && Number.isFinite(c[1])) : [];
    /** @type {{ token: string, start: number, end: number } | null} */
    let word = null;
    chars.forEach(([piece, at], i) => {
      const next = chars[i + 1]?.[1] ?? Math.min(seg.to, at + MAX_CHAR);
      const start = cut(at);
      const end = cut(Math.max(at, next));
      const fresh = piece.startsWith("▁");
      const token = piece.replace(/▁/g, "");
      if (token === "") return;
      if (PUNCT.test(token)) {
        if (words.length > 0) {
          words[words.length - 1].token += token;
          words[words.length - 1].end = end;
        }
        word = null;
        return;
      }
      if (HAN.test(token)) {
        words.push({ token, start, end });
        word = null;
        return;
      }
      if (word && !fresh) {
        word.token += token;
        word.end = end;
      } else words.push((word = { token, start, end }));
    });
  }
  return words;
}

/** 整段文字：中日韩直接连，别的语言之间空一格。 @param {{ text?: string }[]} segments */
export function textOf(segments) {
  let out = "";
  for (const seg of segments) {
    const t = String(seg.text ?? "").trim();
    if (t === "") continue;
    out += out !== "" && !HAN.test(out.at(-1) ?? "") && !HAN.test(t[0]) ? ` ${t}` : t;
  }
  return out;
}

/** 一个文件的图片类型（看文件头）。 @param {Uint8Array} b */
function imageType(b) {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return "image/webp";
  return null;
}

/** OpenFilm 的 --out（一个名字，不带文件夹和扩展名）→ 落地路径；没给就起一个。 @param {unknown} out */
export function pictureLanding(out) {
  const name = (typeof out === "string" ? out.trim() : "").replace(/\.[a-z0-9]{2,4}$/i, "");
  if (name === "") return `assets/image/qiao-${Date.now().toString(36)}.png`;
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name) || name.startsWith(".") || Buffer.byteLength(`${name}.png`, "utf8") > 255) throw new Error("--out 是一个名字（不带文件夹和扩展名），比如 --out intro");
  return `assets/image/${name}.png`;
}

/** @param {Record<string, unknown>} args @param {any} ctx */
async function transcribe(args, ctx) {
  const src = typeof args?.src === "string" ? args.src : "";
  if (src === "") throw new Error("没有说要转写哪个文件（src）");
  const bytes = await ctx.read(src);
  const body = await callBridge("asr", bytes, { contentType: "application/octet-stream", signal: ctx.signal });
  const segments = Array.isArray(body?.segments) ? body.segments : [];
  const words = wordsOf(segments);
  const said = textOf(segments);
  return {
    files: [],
    index: [{ src, text: said, words, transcribed: true }],
    receipt: { provider: ID, model: "sensevoice", src, text: said, words: words.length },
  };
}

/** @param {Record<string, unknown>} args @param {any} ctx */
async function picture(args, ctx) {
  const prompt = typeof args?.prompt === "string" ? args.prompt.trim() : "";
  if (prompt === "") throw new Error("要说想要什么画面（--prompt）");
  const ratio = typeof args.ratio === "string" && args.ratio !== "" ? args.ratio : "16:9";
  if (!RATIOS.includes(ratio)) throw new Error(`--ratio 只能是 ${RATIOS.join("、")}`);
  if (args.format !== undefined && args.format !== "" && args.format !== "png") throw new Error("Qiao 生图只出 PNG");
  if (args.mask || args.markup) throw new Error("Qiao 生图还不能按蒙版或标记局部重画：用参考图（--ref）加描述");
  const refs = (Array.isArray(args.ref) ? args.ref : typeof args.ref === "string" && args.ref !== "" ? [args.ref] : []).map(String);
  if (refs.length > 4) throw new Error("参考图最多 4 张");
  const references = [];
  for (const ref of refs) {
    const bytes = await ctx.read(ref);
    const mediaType = imageType(bytes);
    if (mediaType === null) throw new Error(`${ref} 不是 PNG、JPEG 或 WebP 图片`);
    references.push({ data: Buffer.from(bytes).toString("base64"), mediaType });
  }
  const quality = ["low", "medium", "high"].includes(String(args.quality)) ? String(args.quality) : undefined;
  const transparent = Boolean(args.transparent);
  const path = pictureLanding(args.out);
  const made = await callBridge("image", { prompt, aspect: ratio, ...(quality ? { quality } : {}), transparent, references }, { signal: ctx.signal });
  const bytes = new Uint8Array(Buffer.from(String(made.data ?? ""), "base64"));
  if (bytes.length === 0) throw new Error("Qiao 没有给回图片");
  const w = Number(made.width) || null;
  const h = Number(made.height) || null;
  return {
    files: [{ path, bytes }],
    index: [{ src: path, kind: "image", ...(w && h ? { w, h } : {}), from: { mode: "generate", prompt, provider: ID, model: IMAGE_MODEL } }],
    receipt: { provider: ID, model: IMAGE_MODEL, images: [{ src: path, width: w, height: h, alpha: transparent }] },
  };
}

/** @param {Record<string, unknown>} args @param {any} ctx */
async function cutout(args, ctx) {
  const src = typeof args?.src === "string" ? args.src : "";
  if (src === "") throw new Error("没有说要抠哪张图（src）");
  const bytes = await ctx.read(src);
  const mediaType = imageType(bytes);
  if (mediaType === null) throw new Error(`${src} 不是 PNG、JPEG 或 WebP 图片`);
  const path = pictureLanding(args.out);
  const made = await callBridge("cutout", { image: { data: Buffer.from(bytes).toString("base64"), mediaType } }, { signal: ctx.signal });
  const out = new Uint8Array(Buffer.from(String(made.data ?? ""), "base64"));
  if (out.length === 0) throw new Error("Qiao 没有给回图片");
  const w = Number(made.width) || null;
  const h = Number(made.height) || null;
  return {
    files: [{ path, bytes: out }],
    index: [{ src: path, kind: "image", ...(w && h ? { w, h } : {}), from: { mode: "cutout", src, provider: ID, model: "qiao-cutout" } }],
    receipt: { provider: ID, model: "qiao-cutout", images: [{ src: path, width: w, height: h, alpha: true }] },
  };
}

export const service = {
  id: ID,
  name: "Qiao",
  env: "",
  key: {},
  keyless: true,
  keysUrl: "",
  billingUrl: "",
  verbs: ["asr", "image", "cutout"],
  models: MODELS,
  /** @param {string} verb @param {Record<string, unknown>} args @param {any} ctx */
  async run(verb, args, ctx) {
    if (verb === "asr") return transcribe(args, ctx);
    if (verb === "image") return picture(args, ctx);
    if (verb === "cutout") return cutout(args, ctx);
    throw new Error(`Qiao 的这个服务只做语音转写、生图和抠图，不做 ${verb}`);
  },
};
