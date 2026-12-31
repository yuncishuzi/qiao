/**
 * cloud-hear.js — 快捷输入整句录音的另一路识别（用户 12-21：边说边识别用本机的，说完以后那一整句交给后台再识别一遍）。
 *
 * 经知识库 `POST {KB_BASE_URL}/v1/audio/transcriptions`：请求体就是输入框录好的 WAV（16 kHz、单声道、16 位），
 * `Content-Type: audio/wav`，用登录账号的 key（KB_API_KEY）。和 lib/decide.js 走知识库的那一路一样，每次调用时从环境变量读
 * （换账号、换工作区 Qiao 会带着新的环境变量重启 dsh）。知识库回 `{ text, duration_ms }`；不扣积分，音频和文字都不落日志、
 * 不落库（只记次数、耗时、音频时长），所以无痕会话照样走这一路。
 *
 * 知识库的约定：请求体最多 8 MiB（超了 413），每人每分钟 30 次、每天 2 小时音频，超了回 429（error.details.retry_after 秒）；
 * 上游出错、超时回 503；没开这个接口回 404。这里：连续两次 404 记「后台没开」，10 分钟内不再传；429 按 retry_after 停一阵
 * （最多一小时）；401 / 403 停 5 分钟。都和 decide.js 的记法一样，只是各记各的。超时、5xx、连不上连着两次停 3 分钟
 * （12-21 复审：后台慢、不通时不能每句都白等满）。等多久按录音长度封顶（cloudWaitMs）。
 *
 * 不传：QIAO_QUICK_CLOUD_ASR=0、没登录（没有 KB_BASE_URL / KB_API_KEY）、录音不是 16 kHz 单声道 16 位 WAV、太短（0.35 秒）、
 * 太安静（峰值 0.015，和输入框的门槛一样）、超过 8 MiB。没传、超时、出错、回空的，调用的地方用本机识别的字。
 * 日志只记字数、耗时、原因（why），不记识别出来的字；key 不进日志。
 */

export const ASR_PATH = "/v1/audio/transcriptions";
/** 知识库收的最大请求体。 */
export const CLOUD_MAX_BYTES = 8 * 1024 * 1024;
/** 比这短、比这安静的不传（输入框自己已经按同样的门槛挡掉了，这里兜底）。 */
export const CLOUD_MIN_SECONDS = 0.35;
export const CLOUD_MIN_PEAK = 0.015;
/**
 * 从开始传到回来最多等多久（和本机识别同时开始，所以多等的是这一路比本机慢的那一截）：超过这么久的不等，用本机的字。
 * 本机整句识别一般一两百毫秒；知识库那边自己等上游最多 10 秒，这里取 2.5 秒（12-21 定的起点，还没有线上实测，
 * 开发版 timing 行里的 cloud 耗时攒够了再调）。
 */
export const CLOUD_WAIT_MS = 2500;
/**
 * 但按录音长度封顶（12-21 复审）：最多等 CLOUD_WAIT_BASE_MS + 每秒录音 CLOUD_WAIT_PER_S，再多也不超过 CLOUD_WAIT_MS。
 * 一两秒的短句不用为一个慢的后台白等 2.5 秒。12-21 预览版实测后台一般 0.85～1 秒回来（5.7 秒的话 1021 ms、2.7 秒 862 ms），
 * 600 起步时 1.4 秒、3.3 秒的话在 766、999 ms 就超时了：起步改成 1100（1 秒的话等 1220 ms，3 秒 1460 ms，12 秒以上 2.5 秒）。
 */
export const CLOUD_WAIT_BASE_MS = 1100;
export const CLOUD_WAIT_PER_S = 120;
/** 只有这一路时（本机没有模型）最多等多久：知识库自己等上游最多 10 秒，再多一点路上的。 */
export const CLOUD_ALONE_MS = 11_000;
export function cloudWaitMs(seconds, max = CLOUD_WAIT_MS) {
  const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  // 取整毫秒：AbortSignal.timeout 只收整数，录音长度几乎都不是整秒，给小数直接抛 RangeError（12-21 预览版每句都没用上后台识别）
  return Math.max(1, Math.round(Math.min(max, CLOUD_WAIT_BASE_MS + CLOUD_WAIT_PER_S * s)));
}

/**
 * 出错时日志里记的那一小段：错误的种类和消息开头（最多 60 字），不带 key（`Bearer …`、`kb_…` 换掉），不带识别的字
 * （这里的错都不是从识别结果来的）。lib/quick.js 的兜底也用它。
 */
export function errorNote(error) {
  const name = String(error?.name ?? typeof error).slice(0, 30);
  const message = String(error?.message ?? error ?? "")
    .replace(/bearer\s+\S+/gi, "Bearer ?")
    .replace(/\bkb_[\w-]+/g, "kb_?")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return message ? `${name}: ${message}` : name;
}
/** 超时、5xx、连不上连着这么多次：先停 CLOUD_FAIL_MS 不传（不然后台慢、不通时每句都白等）。 */
export const CLOUD_FAIL_AFTER = 2;
export const CLOUD_FAIL_MS = 3 * 60_000;
/**
 * 超时只在这一次最多等了这么久以上时才算「后台慢」，连着两次就停；上限不到它的（起步 1100 以后是不到 3.3 秒的话，
 * 上限 1.1～1.5 秒，只比后台平常的 0.85～1 秒多一两百到五六百毫秒，网络抖一下就会超）另数，连着三次才停。
 */
export const CLOUD_FAIL_TIMEOUT_MS = 1500;
/** 上限不到 CLOUD_FAIL_TIMEOUT_MS 的超时连着这么多次：同样停 CLOUD_FAIL_MS。 */
export const CLOUD_SHORT_FAIL_AFTER = 3;
const DOWN_AFTER = 2;
const DOWN_MS = 10 * 60_000;
const RETRY_S = 30;
const RETRY_MAX_S = 3600;
const DENIED_MS = 5 * 60_000;

const RATE = 16000;

/** 「后台没开」「先别传」的记录：按知识库地址，整个进程一份（热更新重新加载插件也接着用）。 */
const cloudState = (globalThis.__qiaoCloudHear ??= new Map());

/**
 * 输入框录的 WAV（hear-worker.mjs samplesOf 认的那种：16 kHz、单声道、16 位 PCM，头 44 字节）有多长、多响。
 * 不是这种格式回 null（不传，用本机的）。
 */
export function wavInfo(bytes) {
  if (!bytes || bytes.length < 46 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE"
    || bytes.toString("ascii", 12, 16) !== "fmt " || bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1
    || bytes.readUInt32LE(24) !== RATE || bytes.readUInt16LE(34) !== 16 || bytes.toString("ascii", 36, 40) !== "data") return null;
  const count = Math.floor(Math.min(bytes.readUInt32LE(40), bytes.length - 44) / 2);
  let peak = 0;
  for (let i = 0; i < count; i += 1) {
    const v = Math.abs(bytes.readInt16LE(44 + i * 2));
    if (v > peak) peak = v;
  }
  return { seconds: count / RATE, peak: peak / 32768 };
}

async function retryAfterS(res) {
  const json = await Promise.resolve().then(() => res.json?.()).catch(() => null);
  const v = Number(json?.error?.details?.retry_after ?? json?.retry_after);
  return Number.isFinite(v) && v > 0 ? Math.min(Math.ceil(v), RETRY_MAX_S) : RETRY_S;
}

/**
 * @param deps.env - 读 KB_BASE_URL / KB_API_KEY / QIAO_QUICK_CLOUD_ASR（默认 process.env，每次调用时读）。
 * @param deps.fetch - 默认 globalThis.fetch。
 * @param deps.waitMs - 从开始传到回来最多等多久，默认 CLOUD_WAIT_MS。
 * @param deps.state - 「后台没开」「先别传」的记录（测试用）。
 * @param deps.log - 停一阵、后台没开时记一行（只有状态、停多久）。
 * @returns `hear(wavBase64, signal) → { text, ms, seconds, why }`，从不抛错：text 是去掉首尾空白的字（没有是 ""），
 *   ms 是传了多久（没传是 0），seconds 是录音多长（读不出是 undefined），why 是没用上的原因（用上了是 ""）：
 *   off / no-key / paused / down / format / short / quiet / too-large / timeout / http-<状态码> / empty / bad-reply / network / aborted /
 *   error（意外抛了，日志记一行错误种类）。
 *   `hear.ready()`：现在会不会传（开着、登录了、后台没停）。
 */
export function createCloudHearing({ env = process.env, fetch = globalThis.fetch, waitMs = CLOUD_WAIT_MS, now = () => performance.now(), clock = Date.now, state = cloudState, log } = {}) {
  const baseOf = () => String(env.KB_BASE_URL ?? "").trim().replace(/\/+$/, "");
  /** 这一次传不传：`{ base, token }`，或 `{ why }`。 */
  function route() {
    if (String(env.QIAO_QUICK_CLOUD_ASR ?? "").trim() === "0") return { why: "off" };
    const base = baseOf();
    const token = String(env.KB_API_KEY ?? "").trim();
    if (!base || !token) return { why: "no-key" };
    const s = state.get(base);
    if (clock() < (s?.downUntil ?? -Infinity)) return { why: "down" };
    // 停着是因为账号被拒（401 / 403）：denied（调用的地方当成没有识别手段）；别的（429、连着失败）：paused
    if (clock() < (s?.pauseUntil ?? -Infinity)) return { why: s.denied ? "denied" : "paused" };
    return { base, token };
  }
  /** 知识库回了什么就记什么：404 数次数，429 / 401 / 403 停一阵。 */
  async function saw(base, res) {
    const status = res.status;
    const s = { misses: 0, downUntil: -Infinity, pauseUntil: -Infinity, ...state.get(base) };
    if (status === 404) {
      s.misses += 1;
      if (s.misses >= DOWN_AFTER) {
        log?.(`cloud hearing: knowledge base has no ${ASR_PATH} (404 ×${s.misses}), skipped for ${DOWN_MS / 60_000} min`);
        s.misses = 0;
        s.downUntil = clock() + DOWN_MS;
      }
    } else s.misses = 0;
    if (status === 429) {
      const wait = await retryAfterS(res);
      s.pauseUntil = clock() + wait * 1000;
      s.denied = false;
      log?.(`cloud hearing: knowledge base 429, paused ${wait} s`);
    } else if (status === 401 || status === 403) {
      // 403 insufficient_scope（免费版拿的是助手的 key）：和当天用完一样停一小时再试（复审 12-21：换账号、升级能恢复）
      const code = status === 403 ? await Promise.resolve().then(() => res.json?.()).then((j) => j?.error?.code, () => "") : "";
      const scope = code === "insufficient_scope";
      s.pauseUntil = clock() + (scope ? RETRY_MAX_S * 1000 : DENIED_MS);
      s.denied = true;
      log?.(`cloud hearing: knowledge base ${status}${scope ? ` insufficient_scope, paused ${RETRY_MAX_S / 60} min` : `, paused ${DENIED_MS / 60_000} min`}`);
    } else if (res.ok) {
      s.denied = false;
    }
    state.set(base, s);
  }
  /**
   * 记这一次是不是「后台慢、不通」。
   * kind：bad（超时、5xx、连不上）数 fails，到 CLOUD_FAIL_AFTER 停；short（上限不到 CLOUD_FAIL_TIMEOUT_MS 的超时）另数 shorts，
   * 到 CLOUD_SHORT_FAIL_AFTER 同样停（只说短句的用户也不会每句白等），两个计数互不清零；ok（拿到字、别的不算失败的结果）两个一起清零。
   */
  function failed(base, kind, why) {
    const s = { misses: 0, downUntil: -Infinity, pauseUntil: -Infinity, ...state.get(base) };
    if (kind === "ok") {
      s.fails = 0;
      s.shorts = 0;
    } else if (kind === "bad") s.fails = (s.fails ?? 0) + 1;
    else if (kind === "short") s.shorts = (s.shorts ?? 0) + 1;
    const pause = s.fails >= CLOUD_FAIL_AFTER ? `${CLOUD_FAIL_AFTER} failures` : s.shorts >= CLOUD_SHORT_FAIL_AFTER ? `${CLOUD_SHORT_FAIL_AFTER} short timeouts` : "";
    if (pause) {
      s.fails = 0;
      s.shorts = 0;
      s.pauseUntil = Math.max(s.pauseUntil, clock() + CLOUD_FAIL_MS);
      log?.(`cloud hearing: ${pause} in a row (last ${why}), paused ${CLOUD_FAIL_MS / 60_000} min`);
    }
    state.set(base, s);
  }
  /** 真的从不抛错：下面哪一步意外抛了（12-21：AbortSignal.timeout 收到小数），记一行种类，回 why "error"，用本机的字。 */
  /** alone：本机那一路不能用（没有模型，lib/hear.js HearOff），只有这一路：等到 CLOUD_ALONE_MS，不按本机的快慢封顶。 */
  async function hear(wavBase64, signal, { alone = false } = {}) {
    try {
      return await attempt(wavBase64, signal, alone);
    } catch (error) {
      try { log?.(`cloud hearing: failed before or after the upload (${errorNote(error)})`); } catch { /* 记不了也不抛 */ }
      return { text: "", ms: 0, why: "error" };
    }
  }
  async function attempt(wavBase64, signal, alone = false) {
    const r = route();
    if (!r.base) return { text: "", ms: 0, why: r.why };
    let bytes;
    try {
      bytes = Buffer.from(String(wavBase64 ?? ""), "base64");
    } catch {
      return { text: "", ms: 0, why: "format" };
    }
    if (bytes.length > CLOUD_MAX_BYTES) return { text: "", ms: 0, why: "too-large" };
    const info = wavInfo(bytes);
    if (!info) return { text: "", ms: 0, why: "format" };
    const seconds = info.seconds;
    if (seconds < CLOUD_MIN_SECONDS) return { text: "", ms: 0, seconds, why: "short" };
    if (info.peak < CLOUD_MIN_PEAK) return { text: "", ms: 0, seconds, why: "quiet" };
    const t0 = now();
    const limit = alone ? Math.max(CLOUD_ALONE_MS, cloudWaitMs(seconds, waitMs)) : cloudWaitMs(seconds, waitMs);
    const timer = AbortSignal.timeout(limit);
    const both = signal ? AbortSignal.any([signal, timer]) : timer;
    const done = (text, why) => {
      // 调用的地方不要了（aborted）不算后台的错，也不清零；短句本来就等得短，上限不到 CLOUD_FAIL_TIMEOUT_MS 的超时另数
      if (why !== "aborted") {
        const kind = why === "timeout" ? (limit >= CLOUD_FAIL_TIMEOUT_MS ? "bad" : "short")
          : why === "network" || /^http-5\d\d$/.test(why) ? "bad" : "ok";
        failed(r.base, kind, why);
      }
      return { text, ms: Math.round(now() - t0), seconds, why };
    };
    try {
      const res = await fetch(`${r.base}${ASR_PATH}`, {
        method: "POST",
        headers: { authorization: `Bearer ${r.token}`, "content-type": "audio/wav" },
        body: bytes,
        signal: both,
      });
      await saw(r.base, res);
      if (!res.ok) return done("", `http-${res.status}`);
      const json = await res.json().catch(() => null);
      if (typeof json?.text !== "string") return done("", signal?.aborted ? "aborted" : timer.aborted ? "timeout" : "bad-reply");
      const text = json.text.trim();
      return done(text, text ? "" : "empty");
    } catch {
      return done("", signal?.aborted ? "aborted" : timer.aborted ? "timeout" : "network");
    }
  }
  hear.ready = () => Boolean(route().base);
  return hear;
}
