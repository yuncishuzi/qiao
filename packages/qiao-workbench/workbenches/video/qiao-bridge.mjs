/**
 * 给 OpenFilm 用 Qiao 的 AI 开的本机口子（用户 12-10：剪辑里保留的 AI 功能都用 Qiao 的，不用连 OpenFilm 的服务）。
 * 用的人：openfilm-plugins/qiao（OpenFilm 的服务：转写、生图）和 studio-launch.mjs（Studio 的「智能体」：让 AI 设计封面、
 * 翻译字幕）。
 *
 * 只听 127.0.0.1，口令随机（每个 Qiao 进程一个），地址和口令写进 `file`（0600），用的人每次调用前读：Qiao 重启或热更新后
 * 端口变了，开着的 Studio 也能找到新的。
 *
 *   POST /asr    正文是要转写的声音（Studio 抽好的）  → { segments: [{ from, to, text, lang, chars: [[字, 起点秒], …] }] }
 *   POST /ask    { text, system?, images?: [{ data, mediaType }], light? }  → { text }
 *   POST /image  { prompt, aspect?, quality?, transparent?, references?: [{ data, mediaType }] }  → { data, mediaType, width, height }
 *   POST /cutout { image: { data, mediaType } }  → 同 /image（透明背景的 PNG）
 *   头都要 x-qiao-bridge: <口令>。错误：{ error }（503 模型在下载，401 口令不对，413 太大，4xx/5xx 其他）。
 *
 * 只用 Node 标准库。
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

/** 声音一次最多收多少（一小时的 16k 单声道 WAV 约 115 MB）。 */
export const MAX_AUDIO_BYTES = 1024 * 1024 * 1024;
/** /ask、/image 的 JSON 最多多大（几张图的 base64）。 */
export const MAX_JSON_BYTES = 40 * 1024 * 1024;

/** dsh-qiao-kb 生图的原因码 → 给用户看的一句（OpenFilm 原样显示）。 */
const IMAGE_REASONS = {
  "not-connected": "还没登录 Qiao 账号，登录后才能用 AI 处理图片",
  trial: "试用期不能用 AI 处理图片，开通订阅后就能用",
  "not-enabled": "当前的套餐不能用 AI 处理图片",
  source: "这张图读不了（要 PNG、JPEG 或 WebP，10 MB 以内）",
  credits: "Qiao 的额度不够了",
  "daily-limit": "今天的 AI 生图次数用完了，明天再来",
  moderation: "这张图没能生成（描述可能不合适），换个说法试试",
  busy: "生图的人太多了，稍后再试",
  "too-large": "参考图太大了",
  invalid: "生图的参数不对",
  unavailable: "Qiao 的生图服务暂时用不了，稍后再试",
  cancelled: "取消了",
};

/**
 * @param file - 地址和口令写在这里。
 * @param tmpDir - 收到的声音先写到这里（转写完删）。
 * @param media - 工作台框架给的：`transcribe({ file, signal })`、`ask(request)`、`generateImage(request)`，有几个开几个。
 */
export function createQiaoBridge({ file, tmpDir, media, log = () => {}, maxAudio = MAX_AUDIO_BYTES, maxJson = MAX_JSON_BYTES }) {
  const token = randomBytes(24).toString("hex");
  let server = null;
  let ready = null;
  let n = 0;

  const send = (res, status, body) => {
    if (res.headersSent) return;
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };
  const tokenOk = (given) => {
    const a = Buffer.from(String(given ?? ""));
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const tooBig = () => Object.assign(new Error("内容太大了"), { status: 413 });

  /** 正文写到文件（声音）。 */
  const saveBody = (req, to) =>
    new Promise((resolve, reject) => {
      let size = 0;
      const out = createWriteStream(to, { mode: 0o600 });
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > maxAudio) {
          req.destroy();
          reject(tooBig());
        }
      });
      req.on("error", reject);
      out.on("error", reject);
      out.on("finish", resolve);
      req.pipe(out);
    });
  /** 正文读成 JSON。 */
  const readJson = (req) =>
    new Promise((resolve, reject) => {
      const parts = [];
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > maxJson) {
          req.destroy();
          reject(tooBig());
        } else parts.push(chunk);
      });
      req.on("error", reject);
      req.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(parts).toString("utf8")));
        } catch {
          reject(Object.assign(new Error("不是 JSON"), { status: 400 }));
        }
      });
    });
  const images = (list) => (Array.isArray(list) ? list.filter((i) => typeof i?.data === "string" && typeof i?.mediaType === "string").map(({ data, mediaType }) => ({ data, mediaType })) : []);

  const routes = {
    async asr(req, signal) {
      mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
      const tmp = join(tmpDir, `${process.pid}-${++n}-${randomBytes(4).toString("hex")}.audio`);
      try {
        await saveBody(req, tmp);
        const result = await media.transcribe({ file: tmp, signal });
        return { segments: Array.isArray(result?.segments) ? result.segments : [] };
      } finally {
        rmSync(tmp, { force: true });
      }
    },
    async ask(req, signal) {
      const body = await readJson(req);
      const text = await media.ask({ text: String(body?.text ?? ""), ...(typeof body?.system === "string" ? { system: body.system } : {}), images: images(body?.images), light: body?.light === true, signal });
      return { text: String(text ?? "") };
    },
    async cutout(req, signal) {
      const body = await readJson(req);
      const [image] = images([body?.image]);
      if (image === undefined) throw Object.assign(new Error("没有要抠的图"), { status: 400 });
      return pictureOf(() => media.removeBackground({ image, signal }));
    },
    async image(req, signal) {
      const body = await readJson(req);
      return pictureOf(() => media.generateImage({
          prompt: String(body?.prompt ?? ""),
          ...(typeof body?.aspect === "string" ? { aspect: body.aspect } : {}),
          ...(typeof body?.quality === "string" ? { quality: body.quality } : {}),
          transparent: body?.transparent === true,
          references: images(body?.references),
          signal,
        }));
    },
  };
  /** 一张图的结果；dsh-qiao-kb 的原因码换成一句人话。 */
  async function pictureOf(make) {
    try {
      const made = await make();
      return { data: made.data, mediaType: made.mediaType ?? "image/png", width: made.width ?? null, height: made.height ?? null };
    } catch (error) {
      const reason = typeof error?.code === "string" ? IMAGE_REASONS[error.code] : undefined;
      throw reason === undefined ? error : Object.assign(new Error(reason), { status: error.code === "invalid" || error.code === "too-large" || error.code === "source" ? 400 : 502 });
    }
  }
  const has = { asr: typeof media?.transcribe === "function", ask: typeof media?.ask === "function", image: typeof media?.generateImage === "function", cutout: typeof media?.removeBackground === "function" };

  async function handle(req, res) {
    const name = req.method === "POST" && /^\/(asr|ask|image|cutout)$/.test(req.url ?? "") ? req.url.slice(1) : null;
    if (name === null || !has[name]) return send(res, 404, { error: "没有这个接口" });
    if (!tokenOk(req.headers["x-qiao-bridge"])) return send(res, 401, { error: "口令不对" });
    const limit = name === "asr" ? maxAudio : maxJson;
    if (Number(req.headers["content-length"] ?? 0) > limit) return send(res, 413, { error: "内容太大了" });
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) abort.abort(new Error("对方不等了"));
    });
    try {
      send(res, 200, await routes[name](req, abort.signal));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = Number.isInteger(error?.status) ? error.status : error?.name === "AsrPreparingError" ? 503 : 500;
      if (status >= 500 && status !== 503) log(`bridge ${name}: ${message}`);
      send(res, status, { error: message });
    }
  }

  return {
    file,
    /** 有没有能开的接口。 */
    get useful() {
      return has.asr || has.ask || has.image || has.cutout;
    },
    has,
    /** 开起来（只开一次），地址写进 file。 */
    ensure() {
      ready ??= new Promise((resolve, reject) => {
        server = createServer((req, res) => void handle(req, res));
        server.once("error", (error) => {
          ready = null;
          reject(error);
        });
        server.listen(0, "127.0.0.1", () => {
          const { port } = server.address();
          writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${port}/`, token }), { mode: 0o600 });
          server.unref();
          resolve(port);
        });
      });
      return ready;
    },
    /** 关掉；file 还是自己写的就删掉（热更新后新的那个可能已经写了自己的）。 */
    close() {
      server?.close();
      server = null;
      ready = null;
      try {
        if (JSON.parse(readFileSync(file, "utf8")).token === token) rmSync(file, { force: true });
      } catch {}
    },
  };
}
