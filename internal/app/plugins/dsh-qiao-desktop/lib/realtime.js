/**
 * realtime.js — 快捷输入「连续听」的听法（用户 12-21）：边听边由流式语音识别断句、出字，省掉本机等停顿切句、整句再识别的那几秒。
 * 这里只管「用户说完了一句、原话是什么」：每句说完（服务端的 sentence_end）就像本机切句那样把这句交给 lib/quick.js 的 hand
 * （插话、撤回判断、收尾判断、宿主直接做、大模型都照原来那条路走，说「停」也是：dropGate 判成撤回就停）。
 * 说着的半句也送过去（partial），说到一半先开应用、边说边做和本机听一样。
 *
 * 开关：默认开（REALTIME_DEFAULT，正式版也开）；QIAO_QUICK_REALTIME=0 关掉（连续听、按住说话都和原来一样）。
 *
 * 按住说话（start 带 hold）：一样边听边出字（输入框上显示 partial、说到一半先开应用的半句用页面这次的 id），句子不一句一句交，
 * 攒起来；松手（end flush）补 FLUSH_SILENCE_MS 静音、发 finish-task，服务端交完后整次的字交给 holdText(id)（页面同时交来的整段录音
 * 由 lib/quick.js 照常收，用这里的字，不再识别）。连不上、拿不到 key、出错：holdText 回 null，照原来的办法听那段录音。
 *
 * 声音怎么来：输入框页面在连续听时把麦克风降到 16 kHz、16 位、单声道，有人说话时才送（带约 0.3 秒前导、说完再送约 1.5 秒），
 * 送给壳（POST /quick/pcm，同时只有一个在路上，没送出去的攒成下一块，不会一块一个往返地排队）；壳把它们原样写进一条一直开着的
 * 流（GET /quick/agent/audio，一行一个 JSON：`{ id, op: start | audio | end, pcm?, v?, others?, flush? }`），这里读（createAudioFeed）。
 * 音频从这里直接连百炼，不经过知识库（知识库出口只有 14 Mbps）。
 *
 * 用什么连（社区版：0. 用户在设置里填的百炼 Key，打开了实时语音才用；没有就本机听）：
 *   1. 开发版的 key 文件（devKey，只在 QIAO_DEV_PLUGINS 下读）：`$HOME/.qiao-dev/realtime-key`（QIAO_REALTIME_KEY_FILE 换路径），
 *      只有本人能读（0600 这类）的普通文件才用（命名管道这类不读），最多读 KEY_READ_MS；
 *   2. 没有就向知识库要临时 key：`POST {KB_BASE_URL}/v1/realtime/token`（QIAO_REALTIME_TOKEN_URL 换整个地址），body 带要用的模型，
 *      用登录账号的 KB_API_KEY，回 `{ key, expires_at, url, model }`；临时 key 只用来建这一次连接；
 *      免费版、试用期回 403（feature_not_available）：直接本机听，不提示，5 分钟内不再要；429 按 retry_after 停；
 *      临时 key 只能用来新建连接（连上以后过期不断线），所以每次连（包括断线重连）都现要一把；
 *   3. 都拿不到：退回本机听（告诉页面 talk-local，页面照原来那样自己切句、整句交，界面上什么都不出）。
 * key 只在内存里，不进日志、不进报错、不给页面和壳。
 *
 * 协议（wss://…/api-ws/v1/inference）：连上发 run-task（模型、16 kHz pcm、断句静音 SENTENCE_SILENCE_MS、VAD_MODEL、热词），
 * 等 task-started 后送二进制 PCM；服务端回 result-generated（sentence.text 是这一句目前听到的全部，sentence_end 真时是定下的整句），
 * 结束时发 finish-task，服务端交完剩下的回 task-finished；出错回 task-failed。
 *
 * 热词（words）：装了的应用的名字、最近读界面时看到的人名、群名（和 lib/names.js 修名字用的同一份），
 * 放进 run-task 的 vocabulary（权重 WORD_WEIGHT），按接口上限截（WORDS_MAX 个、每个 WORD_MAX_CHARS 个字以内）。日志只记个数。
 *
 * 一次连续听一个连接：开始时就连（等连上的这会儿送来的声音先攒着，最多 10 秒），每句说完不重开。
 * 结束、空闲（IDLE_CLOSE_MS 没声音，下次有声音再连）、出错时断开。断线（还有没说完的、刚有声音）马上重连一次，
 * 把上一句说完以后的声音重送（这一句不丢），还不行退回本机听；没声音时断了的（服务端闲着会断）等下次有声音再连。
 * 限流（知识库 429、百炼回限流的错）、知识库没有这个接口（404）、连不上：退回本机听，并记一阵「先别连」。
 *
 * 一句话（sentence）：第一次出字时记下开始说时输入框上正问着的提问（ask）、给它一个号（`<连续听 id>.<n>`）；
 * 中间结果送页面（talk-words）、每 PARTIAL_EVERY_MS 把目前听到的半句交给 quick（partial，前 PARTIAL_MAX_MS）；
 * sentence_end 来了才交整句（只看这个，半句不当整句交）：字按名字修（named）、先送 talk-said（页面认这个 id 是自己的），
 * 再 hand({ id, text, said: true, talk: true, ask })。没有字的不交（送过半句的作废）。
 *
 * 不卡在「以为连着、其实什么都不交」（看门狗）：最近 DOG_MS 里送了累计 DOG_MIN_VOICED_MS 以上有人说话的声音、服务端之后
 * DOG_MS 里什么都没回（半开的连接）：先重连一次（重送没人管的那段），之后还这样退回本机听；零星的咳嗽、提示音攒不到。
 * 退回以后页面还在送，再告诉它一次（一秒最多一次）。退回时带上最后多少毫秒还没人管（ms），页面只拿那一截照本机的办法交。
 * 按键结束（flush）时刚说完的那句不丢：补一点静音、发 finish-task，等服务端交完回 talk-over；等不到、服务端什么都不回
 * 回 talk-local，页面在这之前留着录音（见 end）。新的一次连续听开始时上一次还没交代的：回它一次 talk-local。
 * 不认识的 id 来结束（插件刚重新加载）：回不带 ms 的 talk-local，页面把留着的整段交出去。
 *
 * 日志（开发版、不是无痕会话才给 log）：只记时间、长度、个数、错误种类，不记用户说的话、转出来的字，不记 key、名字。
 */

import { constants as fsc } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { errorNote } from "./cloud-hear.js";
import { WAIT_MS as SCREEN_WAIT_MS } from "./screen-words.js";
import { together } from "./voice-owner.js";

export const ASR_MODEL = "qwen-audio-3.1-asr-flash-streaming";
export const ASR_URL = "wss://dashscope.aliyuncs.com/api-ws/v1/inference";
export const TOKEN_PATH = "/v1/realtime/token";
/** 不设 QIAO_QUICK_REALTIME 时开不开：正式版也默认开（12-21 用户定：语音都用流式识别）。和壳的 quickRealtimeDefault 一致（Go 测试对着看）。 */
export const REALTIME_DEFAULT = true;
/** 一句话后面静多久算说完（毫秒，接口 200～6000，默认 800）。 */
export const SENTENCE_SILENCE_MS = 400;
/** 断句用的 VAD（接口默认 far_field_meeting_16k；near_meeting_16k 在句中 0.5 秒的停顿就切开，12-21 冒烟）。 */
export const VAD_MODEL = "far_field_meeting_16k";
/** 热词：最多几个、每个最多几个字（不全是 ASCII 的）、权重（接口 1～5，建议 4）。 */
export const WORDS_MAX = 2000;
export const WORD_MAX_CHARS = 15;
export const WORD_WEIGHT = 4;
/** 要临时 key 最多等多久。 */
export const TOKEN_MS = 3000;
/** 读开发版 key 文件最多等多久。 */
export const KEY_READ_MS = 1000;
/** 从开始连到 task-started 最多等多久。 */
export const CONNECT_MS = 6000;
/** 连上之前攒着的声音、断线重送的声音最多这么多（10 秒）。 */
export const BUFFER_MAX_BYTES = 16000 * 2 * 10;
/** 这么久没有声音：先断开（下次有声音再连）。页面 30 秒没人说话就结束连续听，这里兜底。 */
export const IDLE_CLOSE_MS = 45_000;
/** 断线时最近这么久里还有声音（或还有没说完的）才马上重连；不然等下次有声音。 */
export const LIVE_MS = 2000;
/** 按键结束时还有没说完的：补这么长的静音再发 finish-task，最多等 FLUSH_WAIT_MS 收这一句。 */
export const FLUSH_SILENCE_MS = 300;
export const FLUSH_WAIT_MS = 4000;
/** 一次连续听最长（页面 2 小时封顶、只是保险，这里多留一点）。 */
export const TALK_MAX_MS = 121 * 60_000;
/** 看门狗：最近 DOG_MS 里送了累计 DOG_MIN_VOICED_MS 有人说话的声音、服务端之后 DOG_MS 里什么都没回：当连接半开。 */
export const DOG_MS = 4000;
export const DOG_MIN_VOICED_MS = 300;
/** 结束时还有这么多没被认的有声音的（毫秒）才等。 */
export const FLUSH_MIN_VOICED_MS = 80;
/** 结束时发了 finish-task，服务端这么久什么都没回：交回页面照本机的办法交。 */
export const FLUSH_ACK_MS = 3000;
/** 退回本机听以后还收到声音（页面没收到那句）：最多这么久再说一次。 */
export const LOCAL_RETELL_MS = 1000;
/** 说着的半句多久交一次给 quick（和页面本机听送半句录音一样），一句话只交前多久的。 */
export const PARTIAL_EVERY_MS = 450;
export const PARTIAL_MAX_MS = 30_000;
/** 一句开头往前多留这么久的声音去认是谁说的（服务端给的 begin_time 偏晚）。 */
const VOICE_LEAD_MS = 200;
/** 半句像是叫停：没认出是谁也送过去（谁说停都停，用户 12-23），早点停下。 */
const STOP_LIKE = /^(停|别|等|不|先|算|慢|stop|wait)/iu;
const STOP_LIKE_MAX = 6;
/**
 * 开关点（用户还没定）：免费版当天的语音识别临时 key 用完了（知识库 429，details.dimension = asr_token_per_day，
 * retry_after 到北京时间明天 0 点）时语音怎么办。以后定了退路或提示方式只改这里。
 *   "notice"（现在，用户 12-21 定）：提示 DAY_CAP_NOTICE（照用户原话），语音这段时间不能用（lib/quick.js 回 voiceOff 带这句，
 *     页面按失败的样子显示、再按键也只显示它、不录音），不退回经知识库的整句识别——那条路是给所有档位每天 2 小时的；
 *   "voice-off"：同样不能用，但不提示；
 *   "fallback"：和别的拿不到 key 一样，退回原来的兜底。
 * 别的失败（5xx、超时、没拿到 token、普通 429）照原来的兜底走。
 */
export const DAY_CAP_POLICY = "notice";
/** 403 的 error.code：这把 key 不能用这个接口（助手的 key），换不了，不再试。 */
export const SCOPE_CODE = "insufficient_scope";
export const DAY_CAP_NOTICE = "语音识别用完，请使用键盘输入吧";
export const DAY_DIMENSION = "asr_token_per_day";
const DAY_CAPPED = "token day cap";
/** 最多停这么久（秒）就再试一次（复审 12-21：retry_after 说到明天 0 点，但当天充值、升级的最晚一小时恢复；服务端会接着拒）。 */
const DAY_MAX_S = 3600;
/**
 * 一把临时 key 的连接用到它快过期（离 expires_at 不到 KEY_MARGIN_MS）就换（12-21：免费额度按把计，key 一直不换就卡不住时长）：
 * 在两句话之间换——说完一句（sentence_end）、没有在说的了才断，下一句有声音时再要一把；说着话不切（过期了也等这句说完）。
 * 有效期跟着知识库签出来的走（expires_at）；没写的按 KEY_LIFE_DEFAULT_MS。不预取：用户不说话时白白多用一把。开发版的 key 不换。
 */
export const KEY_MARGIN_MS = 10_000;
/** 看到新的人名、群名要带上，重新连：两次之间至少隔这么久。 */
export const WORDS_GAP_MS = 15_000;
/** 换的时候要安静了这么久；不行就过一会儿再看。 */
const WORDS_QUIET_MS = 600;
const WORDS_RETRY_MS = 1000;
export const KEY_LIFE_DEFAULT_MS = 60_000;
/** 签出来的有效期最多这么久（上游允许 1..1800 秒）。 */
export const KEY_LIFE_MAX_MS = 1_800_000;
/** key 过期过了这么久、这条连接还一直有人在说（两句之间没空档换）：硬换（reconnect，说着的那句接着听）。 */
export const KEY_OVER_MS = 60_000;
/**
 * 页面送的声音停了这么久、还有一句没说完：补 PAD_MS 静音，让服务端能断句（页面说完只多送约 0.4 秒）。
 * 那 0.4 秒里带着一点人声（外放没消干净、旁边有人说话）时服务端不当它是静音，只能靠补的这段：补 400 基本不断句，800 时断时不断，1000 以上每次都断（12-22 实测），留点余量。一次送过去，不多等。
 */
export const PAD_AFTER_MS = 250;
export const PAD_MS = 1200;
/**
 * 说着的那句这么久没有新的字、服务端还没断句（声音一直在送：杂音、旁边的说话声；或者补过一次没断）：也补 PAD_MS 静音，
 * 一句里字不变时最多补 SETTLED_TRIES 次。只是往声音里加静音，断不断还是服务端定；用户接着说的照常听，算下一句。
 */
export const SETTLED_MS = 1200;
export const SETTLED_TRIES = 3;
/** 服务端没给一句结束在哪（end_time）：待重送的声音留最后这么多。 */
export const TAIL_KEEP_MS = 300;
/** 按住说话松手后，这次的声音一直没到这里（没开始）：最多等这么久就照原来的办法听。 */
export const HOLD_UNKNOWN_MS = 1500;
/**
 * 别的应用从扬声器出声时听到的话（壳在那段声音上标 others）：从这句第一次出字前这么久起到交出去，送来的有人说话的声音里
 * 有标了的，这句（半句、整句）带 others: true 交给 quick——可能不是对 Qiao 说的。按住说话不标（按着键就是在对它说）。
 * 它只说明当时有别的进程开着输出，不等于真有声音（暂停了没关输出的播放器、USB 耳机、虚拟设备也会标上），只能当判断时的一条线索，
 * 不能只凭它把整句丢掉。
 */
export const OTHERS_LEAD_MS = 2000;
/**
 * 一句话中间停一下就被切成两句（「写一。」「段乘法表。」，用户 12-23）：说完一句先看它说完了没有（deps.unfinished），没说完就先不交，
 * CONTINUE_MS 内又开口的接成同一句（号不变，说到一半已经开始的那一轮接着用），没再开口就照原样交，不丢。
 * 静了 ASK_HUSH_MS 就先问，断句时多半已经有答案；断句以后最多再等 ASK_WAIT_MS，没回当说完了。一句最多接 JOINS_MAX 次。
 */
export const CONTINUE_MS = 1500;
export const ASK_HUSH_MS = 200;
export const ASK_WAIT_MS = 300;
export const JOINS_MAX = 3;
/** 到了 CONTINUE_MS 正有人在说、字还没出来：再等，从断句算起最多这么久。 */
const CONTINUE_MAX_MS = 3500;
/** 「开发版 key 被拒过」的记录名（这次运行不再用它）。 */
const DEV_REFUSED = "dev-refused";

const DOWN_MS = 10 * 60_000;
const DENIED_MS = 5 * 60_000;
const RETRY_S = 30;
const RETRY_MAX_S = 3600;
const FAIL_PAUSE_MS = 60_000;
const MARKS = /[\s。．.!！?？，,、；;：:…'"“”‘’「」（）()]/gu;

/** QIAO_QUICK_REALTIME=0 关；默认开（fallback）时都开，默认关时只在开发版设 1 才开。和壳的 quickRealtimeOn 一样。 */
export function realtimeOn(env = process.env, fallback = REALTIME_DEFAULT) {
  const v = String(env.QIAO_QUICK_REALTIME ?? "").trim();
  if (v === "0") return false;
  if (fallback) return true;
  return Boolean(String(env.QIAO_DEV_PLUGINS ?? "").trim()) && v === "1";
}

/** 热词表（run-task 的 vocabulary）：去重、去多余空白，1 个字的、太长的不要，按先后最多 WORDS_MAX 个。没有回 null。 */
export function vocabularyOf(words) {
  const out = {};
  let n = 0;
  for (const raw of Array.isArray(words) ? words : []) {
    if (n >= WORDS_MAX) break;
    if (typeof raw !== "string") continue;
    const w = raw.replace(/\s+/g, " ").trim();
    if ([...w].length < 2 || Object.hasOwn(out, w)) continue;
    // 全是 ASCII 的按空格分最多 7 段，别的最多 WORD_MAX_CHARS 个字（空格也算）
    if (/^[\x20-\x7e]+$/.test(w) ? w.split(" ").length > 7 : [...w].length > WORD_MAX_CHARS) continue;
    out[w] = WORD_WEIGHT;
    n += 1;
  }
  return n ? out : null;
}

/** run-task：模型、16 kHz 单声道 pcm、断句、热词。 */
export function runTask(taskId, model, words, { silenceMs = SENTENCE_SILENCE_MS, vad = VAD_MODEL } = {}) {
  const parameters = { format: "pcm", sample_rate: 16000, max_sentence_silence: silenceMs, vad_model: vad };
  const vocabulary = vocabularyOf(words);
  if (vocabulary) parameters.vocabulary = vocabulary;
  return {
    header: { action: "run-task", task_id: taskId, streaming: "duplex" },
    payload: { task_group: "audio", task: "asr", function: "recognition", model: model || ASR_MODEL, parameters, input: {} },
  };
}
export const finishTask = (taskId) => ({ header: { action: "finish-task", task_id: taskId, streaming: "duplex" }, payload: { input: {} } });

/**
 * 开发版的 key 文件（只在 QIAO_DEV_PLUGINS 下读）：第一行就是 key。不阻塞地打开（命名管道不卡），同一个句柄上看是不是普通文件、
 * 权限和属主（只给本人能读、属主是当前用户的才用），再从同一个句柄读（中间换不了文件）；整个最多 waitMs（KEY_READ_MS）。
 * 不合要求记一行（不带路径和内容）。没有、读不了、超时回 null。
 */
export async function devKey(env = process.env, { fsOpen = open, uid = process.getuid?.(), log, timers = globalThis, waitMs = KEY_READ_MS } = {}) {
  if (!String(env.QIAO_DEV_PLUGINS ?? "").trim()) return null;
  const file = String(env.QIAO_REALTIME_KEY_FILE ?? "").trim() || join(env.HOME || homedir(), ".qiao-dev", "realtime-key");
  let fh = null;
  let late = false;
  const read = (async () => {
    fh = await fsOpen(file, fsc.O_RDONLY | (fsc.O_NONBLOCK ?? 0));
    if (late) return null;
    const info = await fh.stat();
    if (!info.isFile()) return null;
    if ((info.mode & 0o077) !== 0) {
      log?.("realtime: the dev key file can be read by other users; not used");
      return null;
    }
    if (uid !== undefined && info.uid !== uid) {
      log?.("realtime: the dev key file belongs to another user; not used");
      return null;
    }
    const key = String(await fh.readFile("utf8")).split(/\r?\n/)[0].trim();
    return key || null;
  })().catch(() => null);
  let timer;
  const slow = new Promise((resolve) => {
    timer = timers.setTimeout(() => {
      late = true;
      log?.("realtime: the dev key file took too long to read; not used");
      resolve(null);
    }, waitMs);
  });
  try {
    return await Promise.race([read, slow]);
  } finally {
    timers.clearTimeout(timer);
    void read.finally(() => fh?.close().catch(() => {}));
  }
}

/** 连接地址：wss（测试时本机的 ws 也行）。不像样的回 null。 */
export function socketUrl(url) {
  let u;
  try {
    u = new URL(url || ASR_URL);
  } catch {
    return null;
  }
  const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
  if (u.protocol !== "wss:" && !(u.protocol === "ws:" && loopback)) return null;
  return u.toString();
}

/** 日志里的错误：种类和消息开头，key 换掉。 */
function scrub(error, ...keys) {
  let note = errorNote(error);
  for (const k of keys) if (k) note = note.split(k).join("?");
  return note;
}

/** 服务端错误码像限流（百炼的 Throttling…、429）。只看错误码，不看用户说的话。 */
function throttled(code) {
  return /throttl|rate.?limit|429|quota/i.test(String(code ?? ""));
}
/** 服务端错误码像 key 不对。 */
function keyRefused(code) {
  return /invalid.?api.?key|unauthori[sz]ed|access.?denied|401/i.test(String(code ?? ""));
}

/** 「先别连」的记录：整个进程一份（热更新重新加载插件也接着用）。键：知识库地址，或 "dev"（key 文件直连）。 */
const sharedState = (globalThis.__qiaoRealtime ??= new Map());

/**
 * 壳的声音流（GET <api>/audio）：一行一个 JSON，交给 onFrame。断了等一秒再连；壳没有这条（404）半分钟再看。
 */
export function createAudioFeed({ api, token, fetch = globalThis.fetch, onFrame, log, timers = globalThis }) {
  const life = new AbortController();
  void (async () => {
    while (!life.signal.aborted) {
      let wait = 1000;
      try {
        const res = await fetch(`${api}/audio`, { headers: { authorization: `Bearer ${token}` }, signal: life.signal });
        if (res.status === 404) wait = 30_000;
        else if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
        else {
          const dec = new TextDecoder();
          let buf = "";
          for await (const chunk of res.body) {
            buf += typeof chunk === "string" ? chunk : dec.decode(chunk, { stream: true });
            for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
              const line = buf.slice(0, i).trim();
              buf = buf.slice(i + 1);
              if (!line) continue;
              let frame;
              try {
                frame = JSON.parse(line);
              } catch {
                continue;
              }
              try {
                onFrame(frame);
              } catch (error) {
                log?.(`realtime: a sound frame failed (${errorNote(error)})`);
              }
            }
          }
        }
      } catch (error) {
        if (life.signal.aborted) return;
        log?.(`realtime: sound line: ${errorNote(error)}`);
      }
      if (life.signal.aborted) return;
      await new Promise((resolve) => timers.setTimeout(resolve, wait));
    }
  })();
  return { stop: () => life.abort() };
}


/**
 * @param deps.hand(req)        交一整句或半句（lib/quick.js 的 hand）：整句 `{ id, text, said: true, talk: true, ask? }`；
 *                              说着的半句 `{ id, partial: true, said: true, text }`；作废半句 `{ id, partial: true, drop: true }`
 * @param deps.tell(id, phase, extra) 回报给页面（talk-words / talk-said / talk-local / talk-over）
 * @param deps.askNow()         输入框上现在正问着的提问 id（lib/quick.js 的 openAsk）：一句话开始说时记下，交的时候带上（req.ask），
 *                              和本机切句时页面记的 micAsk 一样，说的是回答就按回答交
 * @param deps.named(text)      转出来的字按名字修、记下「可能是」（lib/quick.js 的 nameHeard，和本机识别一样）
 * @param deps.words()          热词（应用名、界面上的人名群名），每次连的时候取
 * @param deps.screen           屏幕上的字（lib/screen-words.js）：连的时候还在读就等它一下，开始听、听完告诉它；可选
 * @param deps.log              开发日志（不给就不记）；deps.quiet() 真时不记（无痕会话）
 * @param deps.readKey()        开发版 key（默认 devKey）；测试换掉
 * @param deps.probe            看开发版 key 被拒没有用的 fetch（默认 globalThis.fetch）
 * @param deps.task             run-task 的断句参数（{ silenceMs, vad }，冒烟比较用；不给用默认）
 * @param deps.stage(id, info)  这句识别各段的用时（lib/stage-times.js asr：时间戳、毫秒、次数、代号，没有字）
 * @param deps.silence(id, ms, text, { talk }) 声音停了 ms 毫秒（没人说话的块连起来算），id、text 是说着的那句和目前听到的字，talk：连续听的（不是按住说话）（lib/quick.js 的 silence）
 * @param deps.unfinished(text)  这句是不是没说完（断在半中间）：回 true / false 的 Promise；不给就不接（断一句交一句）
 * @param deps.voice             认是不是录过声音的那个人（lib/voice-owner.js）：没录过、不给就不认。连续听的整句带上 voice（"me" / "other" / "unsure"）交；
 *                              半句认出是他才交（叫停的除外），认出是别人就不再显示
 * @returns `{ begin(id), audio(id, bytes, voicedMs), end(id, flush), frame(f), dispose() }`
 */
export function createRealtime({ env = process.env, fetch = globalThis.fetch, probe = globalThis.fetch, WebSocket = globalThis.WebSocket, hand, unfinished = null, tell = async () => {}, askNow = () => "", named = (text) => text, words = () => [], screen = null, log, quiet = () => false, readKey, silence = null, task: taskOpts = {}, dayCap = DAY_CAP_POLICY, wordsGapMs = WORDS_GAP_MS, now = () => performance.now(), clock = Date.now, timers = globalThis, state = sharedState, stage, voice = null } = {}) {
  const say = (line) => {
    try {
      if (log && !quiet()) log(`realtime: ${line}`);
    } catch {
      // 记不了就算了
    }
  };
  /** 用时记录：t 这次听的（连接、开口），s 这一句的（第一个字、断句）。时刻换成时间戳。只是记一下，不抛错。 */
  const wall = (at) => (Number.isFinite(at) ? clock() - (now() - at) : undefined);
  function timed(t, s, why) {
    if (typeof stage !== "function") return;
    try {
      stage(s?.id ?? t.id, {
        listen: wall(t.startedAt), speech: wall(s?.speechAt ?? t.speechAt), first: wall(s?.firstAt), words: wall(s?.grewAt), quiet: wall(s?.quietAt ?? t.voiceAt), final: wall(s?.endAt),
        ...(why ? { src: "none", why } : { src: "stream" }), via: t.via || undefined, key: t.keyMs, conn: t.connMs, waiting: t.waitingMs, reused: t.reusedKey, retries: t.retries, hot: t.hotWords,
        updates: s?.grew, ...(s?.named === undefined ? {} : { named: s.named }), others: s ? Boolean(othersOf(t, s).others) : undefined,
      });
    } catch {
      // 只是记一下
    }
  }
  const keyOf = readKey ?? (async () => (await globalThis[Symbol.for("qiao.own-models")]?.voice?.().catch(() => null)) || devKey(env, { log: say }));
  /** 现在这次连续听（同时只有一次）。 */
  let talk = null;
  /** 按住说话的结果（id → { text, at }）和等着它的。 */
  const holds = new Map();
  const holdWaiters = new Map();

  function paused(name) {
    const s = state.get(name);
    return s && clock() < s.until ? s.why : "";
  }
  function pause(name, ms, why) {
    state.set(name, { until: clock() + ms, why });
    say(`${why}, not connecting for ${Number.isFinite(ms) ? `${Math.round(ms / 1000)} s` : "this run"}`);
  }

  /** 429 停多久（秒）和是不是当天的把数用完了（day：details.dimension = asr_token_per_day，停到 retry_after 说的明天 0 点）。 */
  async function retryOf(res) {
    const head = Number(res.headers?.get?.("retry-after"));
    const json = await Promise.resolve().then(() => res.json?.()).catch(() => null);
    const v = Number(json?.error?.details?.retry_after ?? json?.retry_after ?? head);
    const day = json?.error?.details?.dimension === DAY_DIMENSION;
    const s = Number.isFinite(v) && v > 0 ? Math.min(Math.ceil(v), day ? DAY_MAX_S : RETRY_MAX_S) : RETRY_S;
    return { s, day };
  }

  function tokenUrl() {
    const base = String(env.KB_BASE_URL ?? "").trim().replace(/\/+$/, "");
    return String(env.QIAO_REALTIME_TOKEN_URL ?? "").trim() || (base ? `${base}${TOKEN_PATH}` : "");
  }
  /** 用完时要给用户看的那句（开关点是 notice 时），不然 ""。 */
  function capWords() {
    return dayCap === "notice" && capped() > 0 ? DAY_CAP_NOTICE : "";
  }
  /** 当天的临时 key 用完了、按开关点（DAY_CAP_POLICY）语音这时不能用：还剩多少毫秒；不是回 0。 */
  function capped() {
    if (dayCap !== "voice-off" && dayCap !== "notice") return 0;
    const s = state.get(tokenUrl());
    return s && s.why === DAY_CAPPED && clock() < s.until ? s.until - clock() : 0;
  }

  /** 知识库签的、还在用的临时 key（connect 里在有效期内反复用）。 */
  let kept = null;
  /**
   * 这把临时 key 还能用多久（毫秒），换成本机的时钟算（复审 12-21：本机时钟快慢不准，不能拿 expires_at 直接和本机比）：
   * 回的有剩余秒数（expires_in）就用它；不然 expires_at 减去回包的 Date 头（服务端那时的时间）；都没有、或者算出来不像（≤ 0、
   * 超过 KEY_LIFE_MAX_MS）的按 KEY_LIFE_DEFAULT_MS。
   */
  function keyLeftMs(json, res) {
    const inS = Number(json?.expires_in);
    if (Number.isFinite(inS) && inS > 0) return Math.min(inS * 1000, KEY_LIFE_MAX_MS);
    const exp = typeof json?.expires_at === "number" ? json.expires_at * 1000 : Date.parse(String(json?.expires_at ?? ""));
    let served = NaN;
    try {
      served = Date.parse(String(res?.headers?.get?.("date") ?? ""));
    } catch {
      served = NaN;
    }
    const left = exp - served;
    return Number.isFinite(left) && left > 0 && left <= KEY_LIFE_MAX_MS ? left : KEY_LIFE_DEFAULT_MS;
  }

  /** 用什么连：`{ key, url, model, via, name }`，或 `{ why }`。开发版 key 被拒过（DEV_REFUSED）这次运行不再用，改要临时 key。 */
  async function credential() {
    if (!paused("dev") && !paused(DEV_REFUSED)) {
      let key = null;
      try {
        key = await keyOf();
      } catch {
        key = null;
      }
      if (key) return { key, url: String(env.QIAO_REALTIME_URL ?? "").trim() || ASR_URL, model: ASR_MODEL, via: "dev", name: "dev" };
    }
    const url = tokenUrl();
    const token = String(env.KB_API_KEY ?? "").trim();
    if (!url || !token) return { why: "no-key" };
    const held = paused(url);
    if (held) return { why: held };
    let res;
    try {
      res = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ model: ASR_MODEL }), signal: AbortSignal.timeout(TOKEN_MS) });
    } catch (error) {
      return { why: `token: ${scrub(error, token)}` };
    }
    if (res.status === 404) {
      pause(url, DOWN_MS, "token 404");
      return { why: "token 404" };
    }
    if (res.status === 429) {
      const { s, day } = await retryOf(res);
      pause(url, s * 1000, day ? DAY_CAPPED : "token 429");
      return { why: day ? DAY_CAPPED : "token 429" };
    }
    if (res.status === 401 || res.status === 403) {
      // 这把账号 key 根本不能签（免费版拿的是助手的 key：403 insufficient_scope，details.needed = user_key）：和当天用完一样，最多停 DAY_MAX_S 再试（复审 12-21：换账号、升级能恢复）
      const code = res.status === 403 ? await Promise.resolve().then(() => res.json?.()).then((j) => j?.error?.code, () => "") : "";
      if (code === SCOPE_CODE) {
        pause(url, DAY_MAX_S * 1000, "token 403 insufficient_scope");
        return { why: "token 403 insufficient_scope" };
      }
      pause(url, DENIED_MS, `token ${res.status}`);
      return { why: `token ${res.status}` };
    }
    if (!res.ok) return { why: `token ${res.status}` };
    const json = await res.json().catch(() => null);
    if (typeof json?.key !== "string" || !json.key) return { why: "token bad reply" };
    const expiresAt = clock() + keyLeftMs(json, res);
    return { key: json.key, url: typeof json.url === "string" ? json.url : "", model: typeof json.model === "string" && json.model ? json.model : ASR_MODEL, via: "kb", name: url, expiresAt };
  }

  function begin(id, { hold = false } = {}) {
    if (talk?.id === id) return;
    if (talk) {
      // 上一次还没交代完（按键结束在等最后一句、或者没收到结束）：回它一次 talk-local，页面把它没人管的那截（上一句说完以后的）
      // 照本机的办法交；已经 sentence_end 的句子照常交出去（replaced），说着的那句不交
      const old = talk;
      if (!old.hold) void tell(old.id, "talk-local", { ms: leftMs(old) });
      old.replaced = true;
      finish(old, "replaced");
    }
    const t = {
      id, hold, held: [], heldShown: "", replaced: false, carry: null, tailStartMs: 0, phase: "connecting", ws: null, gen: 0, taskId: "", pending: [], pendingBytes: 0, startedAt: now(), lastAudioAt: now(), readyAt: 0,
      retries: 0, reconnecting: false, sentences: new Map(), shown: "", seq: 0, work: Promise.resolve(), idle: null, cap: null,
      flushing: false, finishing: false, taskOver: false, ending: false, done: false, via: "", name: "", partialTimer: null,
      // 上一句说完（sentence_end）以后收到的声音：退回本机听时告诉页面最后多少毫秒还没人管（sinceStop 字节），断线重连时重送（tail）
      sinceStop: 0, tail: [], tailBytes: 0,
      // 送出去、服务端还没回过东西的有声音的毫秒数（结束时要不要等看它）；voiced：最近 DOG_MS 里送的有声音的（看门狗看它）
      wait: null, asked: null, unacked: 0, voiced: [], heardAt: -Infinity, dog: null, dogRetried: false, acting: 0, localToldAt: -Infinity, flushTimer: null, ackTimer: null,
    };
    talk = t;
    if (!hold) voice?.begin();
    screen?.listen?.(true);
    t.cap = timers.setTimeout(() => finish(t, "too long"), TALK_MAX_MS);
    armIdle(t);
    void connect(t);
  }

  function armIdle(t) {
    if (t.idle) timers.clearTimeout(t.idle);
    t.idle = timers.setTimeout(() => {
      t.idle = null;
      if (talk !== t || t.phase !== "ready" || t.flushing) return;
      say(`${t.id}: no sound for ${IDLE_CLOSE_MS / 1000} s, closed until there is`);
      sleep(t);
    }, IDLE_CLOSE_MS);
  }

  /** 断开但不结束：下次有声音再连。 */
  function sleep(t) {
    t.gen += 1;
    t.phase = "asleep";
    closeWs(t);
    abandon(t);
    // 这条连接上没出字的声音（杂音）：下一条连接不重送
    t.tail = [];
    t.tailBytes = 0;
    t.sinceStop = 0;
  }

  function closeWs(t) {
    const ws = t.ws;
    t.ws = null;
    clearDog(t);
    if (!ws) return;
    try {
      ws.onmessage = ws.onclose = ws.onerror = ws.onopen = null;
      ws.close();
    } catch {
      // 关不了就算了
    }
  }

  function sendJson(t, obj) {
    try {
      t.ws?.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }
  function sendPcm(t, bytes) {
    try {
      t.ws?.send(bytes);
      return true;
    } catch {
      return false;
    }
  }

  async function connect(t) {
    const gen = ++t.gen;
    t.phase = "connecting";
    t.taskOver = false;
    t.finishing = false;
    // 这条连接上的声音时间（毫秒，服务端的 end_time 按它算）：攒着的（pending）从 0 开始送；没说完的那截（tail）就是它的开头
    t.tailStartMs = 0;
    const t0 = now();
    // 知识库签的临时 key 在有效期里反复用（服务端空闲约 23 秒断开后、下一次听，都用同一把重连）；离过期不到 KEY_MARGIN_MS 才要新的
    const reused = Boolean(kept && kept.expiresAt - clock() > KEY_MARGIN_MS);
    const cred = reused ? kept : await credential();
    t.reusedKey = reused;
    t.keyMs = reused ? 0 : now() - t0;
    if (cred.via === "kb" && cred.key) kept = cred;
    if (talk !== t || t.gen !== gen || t.ending && !t.flushing) return;
    if (!cred.key) return local(t, cred.why);
    const url = socketUrl(cred.url);
    if (!url) return local(t, "bad url");
    const key = cred.key;
    t.via = cred.via;
    t.keyExpiresAt = cred.via === "kb" ? cred.expiresAt ?? clock() + KEY_LIFE_DEFAULT_MS : Infinity;
    t.name = cred.name;
    /** 开发版 key 建连没成：同一个地址用 https 问一次，401 / 403 就是 key 被拒了（握手失败时看不到状态码）。 */
    const refused = async () => {
      if (cred.via !== "dev") return false;
      try {
        const res = await probe(url.replace(/^ws/, "http"), { headers: { Authorization: `Bearer ${key}`, "x-dashscope-dataInspection": "disable" }, signal: AbortSignal.timeout(TOKEN_MS) });
        return res.status === 401 || res.status === 403;
      } catch {
        return false;
      }
    };
    let ws;
    let opened = false;
    try {
      ws = new WebSocket(url, { headers: { Authorization: `Bearer ${key}`, "x-dashscope-dataInspection": "disable" } });
    } catch (error) {
      return failed(t, gen, `connect: ${scrub(error, key)}`);
    }
    t.ws = ws;
    try {
      ws.binaryType = "arraybuffer";
    } catch {
      // 没有这个属性也行（只收文字）
    }
    const timer = timers.setTimeout(() => {
      if (kept === cred) kept = null; // 留着的 key 建连没成：不再用它
      failed(t, gen, "connect timeout");
    }, CONNECT_MS);
    ws.onopen = async () => {
      opened = true;
      t.keyRetried = false;
      // 屏幕上的字还在读：等它一下再开始（声音先攒着），不然这一句用不上
      const reading = screen?.ready?.();
      if (reading) await Promise.race([reading, new Promise((resolve) => timers.setTimeout(resolve, SCREEN_WAIT_MS))]);
      if (talk !== t || t.gen !== gen || t.ws !== ws) return;
      t.taskId = randomUUID().replace(/-/g, "");
      let list = [];
      try {
        list = words() ?? [];
      } catch {
        list = [];
      }
      const task = runTask(t.taskId, cred.model, list, taskOpts);
      const n = Object.keys(task.payload.parameters.vocabulary ?? {}).length;
      t.hotWords = n;
      say(`${t.id}: run-task, ${n} hot words`);
      sendJson(t, task);
    };
    ws.onmessage = (m) => onEvent(t, gen, m?.data, { t0, timer, denied: () => devDenied(t, gen) });
    ws.onerror = () => {}; // 后面跟着 close
    ws.onclose = (e) => {
      timers.clearTimeout(timer);
      // 留着的临时 key 建连没成（被拒、过期了）：不再用它；这次是复用的，马上要一把新的再连一次，不退回本机听（复审 12-21）
      if (!opened && kept === cred) kept = null;
      if (!opened && reused && !t.keyRetried && talk === t && t.gen === gen && t.phase === "connecting") {
        t.keyRetried = true;
        say(`${t.id}: the kept key was refused, a new one`);
        void connect(t);
        return;
      }
      if (talk !== t || t.gen !== gen || t.phase !== "connecting" || opened || cred.via !== "dev") return onClose(t, gen, e?.code);
      void refused().then((no) => (no ? devDenied(t, gen) : onClose(t, gen, e?.code)));
    };
  }

  /** 开发版 key 被拒（401）：这次运行不再用它，马上改要知识库的临时 key 再连。 */
  function devDenied(t, gen) {
    if (talk !== t || t.gen !== gen) return;
    pause(DEV_REFUSED, Infinity, "dev key refused");
    closeWs(t);
    void connect(t);
  }

  /** 这一次没连成（还没开始就出错、超时、断了）：退回本机听（第一次连、重连都不反复试）。 */
  function failed(t, gen, why) {
    if (talk !== t || t.gen !== gen || t.phase !== "connecting") return;
    if (throttled(why) && t.name) pause(t.name, FAIL_PAUSE_MS, "rate limited");
    local(t, t.reconnecting ? `reconnect failed: ${why}` : why);
  }

  /** 连着时断了（或服务端结束、出错）：还有没说完的、刚有声音的重连一次（重送上一句以后的声音），不然等下次有声音。 */
  function onClose(t, gen, code) {
    if (talk !== t || t.gen !== gen || t.ending && !t.flushing) return;
    // 按键结束、服务端已经交完（task-finished）以后断的：等交出去的交完就结束，不再连
    if (t.flushing && t.taskOver) return;
    if (t.phase === "connecting") return failed(t, gen, `closed ${code ?? ""}`.trim());
    if (t.phase !== "ready") return;
    // 稳了一阵（1 分钟）再断的，重新算一次
    if (t.readyAt && now() - t.readyAt > 60_000) t.retries = 0;
    if (!live(t) && !t.flushing) {
      say(`${t.id}: closed while quiet (${code ?? "?"}), connecting again when there is sound`);
      sleep(t);
      return;
    }
    reconnect(t, `dropped (${code ?? "?"})`);
  }

  /** 重连一次：没说完的那句作废（送过的半句作废），上一句说完以后的声音重送。已经重连过：退回本机听。 */
  function reconnect(t, why) {
    if (t.retries >= 1) return local(t, `${why} again`);
    t.retries += 1;
    t.reconnecting = true;
    t.gen += 1;
    closeWs(t);
    // 说着的那句：新连接上重送它的声音，听出来的第一句沿用它的号（说到一半开的应用、开始的这一轮不作废、不重来）
    const going = t.carry ? null : [...t.sentences.values()].filter((x) => !x.ended && !x.handed).at(-1);
    if (going) going.handed = true; // abandon 不作废它
    abandon(t);
    if (going) t.carry = going;
    t.pending = t.tail.slice();
    t.pendingBytes = t.tailBytes;
    say(`${t.id}: ${why}, connecting again with ${Math.round(t.tailBytes / 32)} ms of sound`);
    void connect(t);
  }

  /** 还有没交完的：说着的一句、有没被认的声音、在交的。 */
  function open(t) {
    return openSentences(t).some((s) => s.text) || t.unacked >= FLUSH_MIN_VOICED_MS || t.acting > 0;
  }
  function live(t) {
    return now() - t.lastAudioAt < LIVE_MS || open(t);
  }
  /** 退回本机听时页面要自己交的那一截：上一句说完以后收到的声音有多长（毫秒）。 */
  const leftMs = (t) => Math.round(t.sinceStop / 32);

  /**
   * 退回本机听：页面照原来那样切句（talk-local，带上最后多少毫秒还没人管，页面只留那一截再多一点），这次连续听不再连。
   * 正在等结束的那一句（flushing）：页面把留着的录音照本机的办法交。
   */
  function local(t, why) {
    if (talk !== t || t.phase === "local") return;
    t.localWhy = why;
    t.gen += 1;
    t.phase = "local";
    closeWs(t);
    release(t, true);
    abandon(t, true);
    t.pending = [];
    t.pendingBytes = 0;
    t.localToldAt = clock();
    say(`${t.id}: back to local listening (${why}), ${leftMs(t)} ms left to it`);
    // 按住说话：页面照常整段交，交的那边照原来的办法听（settleHold null），不用告诉页面
    if (!t.hold) void tell(t.id, "talk-local", { ms: leftMs(t) });
    settleHold(t, null);
    if (t.flushing) finish(t, "handed back");
  }

  function finish(t, why) {
    if (t.done) return;
    t.done = true;
    t.ending = true;
    t.gen += 1;
    if (talk === t) {
      talk = null;
      screen?.listen?.(false);
    }
    for (const timer of [t.idle, t.cap, t.flushTimer, t.ackTimer, t.padTimer, t.settledTimer]) if (timer) timers.clearTimeout(timer);
    closeWs(t);
    release(t);
    abandon(t);
    // 按住说话没等到结果就结束了（Esc、换了一次、卸下）：交的那边照原来的办法听
    if (!t.replaced) settleHold(t, null);
    else t.work = t.work.then(() => settleHold(t, null));
    say(`${t.id}: over (${why}), ${Math.round((now() - t.startedAt) / 1000)} s`);
  }

  /**
   * 这把临时 key 快过期了（KEY_MARGIN_MS 以内，或者已经过了）、刚说完一句、没有在说的：断开，下一句有声音时再要一把（connect 照常）。
   * 刚才那句结束以后收到的声音（tail）留着，下一条连接先送。开发版的 key 不换。
   */
  function rotate(t) {
    if (talk !== t || t.phase !== "ready" || t.flushing || t.finishing || t.via !== "kb") return;
    if (clock() < t.keyExpiresAt - KEY_MARGIN_MS || openSentences(t).some((s) => s.text)) return;
    t.gen += 1;
    t.phase = "asleep";
    closeWs(t);
    stopPartials(t);
    clearDog(t);
    if (t.padTimer) timers.clearTimeout(t.padTimer);
    t.pending = t.tail.slice();
    t.pendingBytes = t.tailBytes;
    t.retries = 0;
    say(`${t.id}: key used ${Math.round((now() - t.readyAt) / 1000)} s, a new one for the next sentence`);
  }
  /**
   * 界面上看到了新的人名、群名：热词只能在连的时候带，所以连续听时趁没人在说，马上重新连一次（同一把 key），下一句就认得。
   * 正说着、刚连上不久：过一会儿再看。声音照 rotate 的办法接上，不丢。按住说话每次都是新连的，不用。
   */
  function names() {
    const t = talk;
    if (!t || t.hold || t.ending || t.wordsTimer) return;
    const go = () => {
      t.wordsTimer = null;
      // 睡着、还在连：连的时候自然取到新的
      if (talk !== t || t.ending || t.flushing || t.finishing || t.phase !== "ready") return;
      if (open(t) || now() - t.readyAt < wordsGapMs || now() - (t.voiceAt ?? -Infinity) < WORDS_QUIET_MS) {
        t.wordsTimer = timers.setTimeout(go, WORDS_RETRY_MS);
        t.wordsTimer?.unref?.();
        return;
      }
      t.gen += 1;
      closeWs(t);
      stopPartials(t);
      clearDog(t);
      if (t.padTimer) timers.clearTimeout(t.padTimer);
      t.pending = t.tail.slice();
      t.pendingBytes = t.tailBytes;
      t.retries = 0;
      say(`${t.id}: new names on the screen, connecting again with them`);
      void connect(t);
    };
    go();
  }
  /**
   * 页面说完只多送约 0.4 秒：最后一块是说完以后的那截（voicedMs 0）、之后 PAD_AFTER_MS 没有声音、还有一句没说完：
   * 补 PAD_MS 静音（每停一次补一次），服务端才断得了句。最后一块有人说话（送的路上抖了一下）不补：不往一句中间塞静音。
   */
  function armPad(t, voicedMs = 0) {
    if (t.padTimer) timers.clearTimeout(t.padTimer);
    t.padTimer = null;
    if (voicedMs > 0) return;
    t.padTimer = timers.setTimeout(() => {
      t.padTimer = null;
      if (talk !== t || t.phase !== "ready" || !t.ws || t.finishing || t.hold) return;
      if (!openSentences(t).some((s) => s.text)) return;
      pad(t);
    }, PAD_AFTER_MS);
  }
  /** 往送的声音里加一段静音（重送用的那份也加，时间才对得上）。 */
  function pad(t) {
    const quiet = Buffer.alloc(32 * PAD_MS);
    sendPcm(t, quiet);
    t.tail.push(quiet);
    t.tailBytes += quiet.length;
  }
  /** 说着的这句的字变了：重新等 SETTLED_MS；到时候还是这些字、还没断句就补静音（见 SETTLED_MS）。按住说话不用（松手才算完）。 */
  function armSettled(t, s, tries = SETTLED_TRIES) {
    if (t.settledTimer) timers.clearTimeout(t.settledTimer);
    t.settledTimer = null;
    if (t.hold || tries <= 0) return;
    t.settledTimer = timers.setTimeout(() => {
      t.settledTimer = null;
      if (talk !== t || t.phase !== "ready" || !t.ws || t.finishing || s.ended || s.handed || s.gen !== t.gen) return;
      say(`${s.id}: no new words for ${SETTLED_MS} ms and not ended, quiet added`);
      pad(t);
      armSettled(t, s, tries - 1);
    }, SETTLED_MS);
  }

  // ── 看门狗 ──
  const recentVoiced = (t) => {
    const from = now() - DOG_MS;
    t.voiced = t.voiced.filter((v) => v.at >= from);
    return t.voiced.reduce((sum, v) => sum + v.ms, 0);
  };
  function armDog(t) {
    if (t.dog || t.phase !== "ready" || recentVoiced(t) < DOG_MIN_VOICED_MS) return;
    const armedAt = now();
    t.dog = timers.setTimeout(() => {
      t.dog = null;
      if (talk !== t || t.phase !== "ready" || t.heardAt >= armedAt) return;
      if (t.dogRetried) return local(t, `no answer to the sound for ${DOG_MS / 1000} s, again`);
      t.dogRetried = true;
      t.retries = 0;
      reconnect(t, `no answer to the sound for ${DOG_MS / 1000} s`);
    }, DOG_MS);
  }
  function clearDog(t) {
    if (t.dog) timers.clearTimeout(t.dog);
    t.dog = null;
  }
  /** 服务端回了东西（出字、交完）：送去的声音有人管了。 */
  function acked(t) {
    t.unacked = 0;
    t.voiced = [];
    t.heardAt = now();
    t.dogRetried = false;
    clearDog(t);
    if (t.ackTimer) timers.clearTimeout(t.ackTimer);
    t.ackTimer = null;
  }

  /** voicedMs：这一块里页面听到有人说话的毫秒数（0 = 说完后补的、前导里的安静）。 */
  function audio(id, bytes, voicedMs = 0, others = false) {
    if (!talk || talk.id !== id) begin(id); // 没收到开始（热更新以后）：当新的一次
    const t = talk;
    if (!t || t.ending || !bytes?.length) return;
    if (others) t.othersAt = now();
    if (t.phase === "local") {
      // 页面没收到退回的那句（还在送）：再说一次，最多一秒一次
      if (!t.hold && clock() - t.localToldAt >= LOCAL_RETELL_MS) {
        t.localToldAt = clock();
        void tell(t.id, "talk-local", { ms: leftMs(t) });
      }
      return;
    }
    t.lastAudioAt = now();
    armIdle(t);
    t.sinceStop += bytes.length;
    t.tail.push(bytes);
    t.tailBytes += bytes.length;
    while (t.tailBytes > BUFFER_MAX_BYTES && t.tail.length > 1) {
      const gone = t.tail.shift().length;
      t.tailBytes -= gone;
      t.tailStartMs += gone / 32;
    }
    if (voicedMs > 0) {
      t.speechAt ??= now();
      t.voiceAt = now();
      t.unacked += voicedMs;
      t.voiced.push({ at: now(), ms: voicedMs });
    }
    // 声音停了多久（页面判的没人说话的块连起来的毫秒数）：交给 silence（lib/quick.js 声音一停先判断），带这句话的号和目前听到的字
    t.hushMs = voicedMs > 0 ? 0 : (t.hushMs ?? 0) + bytes.length / 32;
    if (voicedMs === 0 && t.phase === "ready") {
      const going = openSentences(t).find((s) => s.text);
      const text = t.hold ? heldText(t, going?.text ?? "") : going ? fullOf(going) : "";
      if (going && !going.joining && t.hushMs >= ASK_HUSH_MS && mayJoin(t, going)) askDone(t, text);
      try {
        // 别的应用在外放时听到的（others）不先判断：多半不是对 Qiao 说的，整句到了再判。
        if (typeof silence === "function" && text && !going?.joining && going?.half !== "other" && !(going && othersOf(t, going).others)) silence(t.hold ? t.id : going.id, t.hushMs, text, { talk: !t.hold });
      } catch {
        // 只是先判断，出错不管
      }
    }
    // key 过期超过 KEY_OVER_MS 了还一直有人在说（两句之间没空档换）：硬换——重连（新 key），说着的那句沿用它的号、从它开头的声音重送，
    // 不丢字；不算一次断线（复审 12-21：免费额度按把数算，不能一条老连接一直用下去）
    if (t.phase === "ready" && t.ws && !t.finishing && !t.flushing && t.via === "kb" && clock() - t.keyExpiresAt > KEY_OVER_MS) {
      t.retries = 0; // 先清零：reconnect 一进来看 retries，之前断过一次的连接会被直接退到整句识别（复审 12-21）
      reconnect(t, "key expired over a minute ago");
      return;
    }
    if (t.phase === "ready" && t.ws && !t.finishing) {
      sendPcm(t, bytes);
      armDog(t);
      armPad(t, voicedMs);
      return;
    }
    t.pending.push(bytes);
    t.pendingBytes += bytes.length;
    while (t.pendingBytes > BUFFER_MAX_BYTES && t.pending.length > 1) t.pendingBytes -= t.pending.shift().length;
    if (t.phase === "asleep") {
      t.retries = 0;
      t.reconnecting = false;
      void connect(t);
    }
  }

  /**
   * 连续听结束。flush（用户按键、按钮结束，不是 Esc、关掉）：刚说完、还在说的那一句不能丢——
   * 还有没交完的（open）就补一点静音、发 finish-task（没连上的连上了再发），等服务端交完（task-finished）、交出去的都交了：
   * 回 talk-over（页面扔掉留着的录音）；服务端什么都不回（FLUSH_ACK_MS）、没连上、超时（FLUSH_WAIT_MS）回 talk-local
   * （页面把留着的录音照本机的办法交）。什么都没有：马上 talk-over。不是 flush：马上结束，说着的那句也不交（用户按了 Esc）。
   * 不认识的 id（插件刚重新加载、这次的开始没收到）：回不带 ms 的 talk-local，页面把留着的整段交出去。
   */
  function end(id, flush = false) {
    const t = talk;
    if (!t || t.id !== id) {
      if (flush) void tell(id, "talk-local");
      return;
    }
    if (!flush) return finish(t, "ended");
    release(t); // 等着接的那句：不等了，马上交
    if (t.phase === "local") {
      if (!t.hold) void tell(t.id, "talk-local", { ms: leftMs(t) });
      return finish(t, "ended, local");
    }
    if (!open(t)) {
      if (t.hold) settleHold(t, heldText(t));
      else void tell(t.id, "talk-over");
      return finish(t, "ended");
    }
    t.flushing = true;
    if (t.idle) timers.clearTimeout(t.idle);
    if (t.phase === "asleep") void connect(t);
    if (t.phase === "ready") closeOut(t);
    t.flushTimer = timers.setTimeout(() => {
      if (talk !== t || t.done) return;
      say(`${t.id}: the last sentence did not come in time`);
      local(t, "end timed out");
    }, FLUSH_WAIT_MS + (t.phase === "ready" ? 0 : CONNECT_MS));
  }
  /** 补静音、发 finish-task（一次）；服务端 FLUSH_ACK_MS 里什么都不回就交回页面。 */
  function closeOut(t) {
    if (t.finishing) return;
    t.finishing = true;
    sendPcm(t, Buffer.alloc(32 * FLUSH_SILENCE_MS));
    sendJson(t, finishTask(t.taskId));
    const since = now();
    t.ackTimer = timers.setTimeout(() => {
      t.ackTimer = null;
      if (talk === t && t.flushing && !(t.heardAt >= since)) local(t, "nothing came back after the end");
    }, FLUSH_ACK_MS);
  }
  /** 等结束的那一句：服务端交完了、交出去的都交了就结束。 */
  function flushed(t) {
    if (talk !== t || !t.flushing || t.done || !t.taskOver || t.acting > 0) return;
    if (t.hold) settleHold(t, t.holdCut ? null : heldText(t));
    else void tell(t.id, "talk-over");
    finish(t, "ended");
  }

  function frame(f) {
    if (screen?.frame?.(f)) return;
    const id = String(f?.id ?? "");
    if (!id) return;
    if (f.op === "start") begin(id, { hold: f.hold === true });
    else if (f.op === "audio" && typeof f.pcm === "string") audio(id, Buffer.from(f.pcm, "base64"), Number(f.v) || 0, f.others === true);
    else if (f.op === "end") end(id, f.flush === true);
  }

  // ── 一句话 ──

  /**
   * 一句话（服务端的 sentence_id，这一次连接里的）：第一次出字时记下开始说时输入框上正问着的提问（ask）、交的时候用的号。
   * text：目前听到的全部；ended：sentence_end 来了；handed：交了（或者作废了）；partials：送过半句。
   */
  function sentence(t, sid) {
    const k = `${t.gen}:${sid ?? "-"}`;
    let s = t.sentences.get(k);
    if (!s) {
      let ask = "";
      try {
        ask = String(askNow() ?? "");
      } catch {
        ask = "";
      }
      s = { id: `${t.id}.${++t.seq}`, gen: t.gen, text: "", ended: false, handed: false, partials: false, firstAt: now(), ask, speechAt: t.speechAt, grew: 0, prefix: "", joins: 0, joining: false };
      // 重连前说着的那句：沿用它的号、提问、送过的半句
      if (t.carry) {
        s = { ...s, id: t.carry.id, ask: t.carry.ask, partials: t.carry.partials, firstAt: t.carry.firstAt, speechAt: t.carry.speechAt, grew: t.carry.grew, who: t.carry.who, prefix: t.carry.prefix, joins: t.carry.joins, joining: t.carry.joining };
        if (t.wait?.next === t.carry) t.wait.next = s;
        t.carry = null;
        t.seq -= 1;
      } else if (t.wait) {
        // 前一句没说完、等着：接上。还没问出来说没说完：先记着，问到了再定
        if (t.wait.asking) {
          t.wait.next = s;
          s.joining = true;
        } else joinTo(t, t.wait, s);
      }
      t.sentences.set(k, s);
      while (t.sentences.size > 32) t.sentences.delete(t.sentences.keys().next().value);
    }
    return s;
  }
  /** 这句的全部的字：前面没说完接过来的（prefix，去掉句末自动加的标点）加上自己的。 */
  function fullOf(s) {
    if (!s.prefix) return s.text;
    const a = s.prefix.replace(/[\s。．.!！?？，,、；;：:…]+$/u, "");
    const b = s.text.trim();
    return !b ? s.prefix : `${a}${/[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b) ? " " : ""}${b}`;
  }
  /** 这句要不要看说完没有：连续听的、不是在答提问、还没接过太多次、没在结束。 */
  const mayJoin = (t, s) => typeof unfinished === "function" && !t.hold && !s.ask && s.joins < JOINS_MAX && !t.flushing && !t.ending && !t.finishing && t.phase !== "local";
  /** 问这些字说完了没有（字一样的只问一次）：回 Promise<true 没说完 | false>，从不 reject。 */
  function askDone(t, text) {
    const key = text.replace(MARKS, "");
    if (t.asked?.key !== key) t.asked = { key, p: key ? Promise.resolve().then(() => unfinished(text)).then((v) => v === true, () => false) : Promise.resolve(false) };
    return t.asked.p;
  }
  /** 一句断了：说完了就交；没说完先留着等下一句（t.wait）。 */
  function ended(t, s) {
    s.ended = true;
    if (s.joining) {
      s.endLater = true; // 前一句还没问出来：先不动
      return;
    }
    if (!mayJoin(t, s) || !fullOf(s).replace(MARKS, "")) {
      if (!openSentences(t).length) show(t, "");
      deliver(t, s);
      return;
    }
    const w = { s, asking: true, next: null, timer: null, over: false };
    t.wait = w;
    t.acting += 1;
    const late = new Promise((resolve) => {
      w.timer = timers.setTimeout(() => resolve(false), ASK_WAIT_MS);
    });
    void Promise.race([askDone(t, fullOf(s)), late]).then((more) => {
      if (w.over) return;
      timers.clearTimeout(w.timer);
      w.asking = false;
      if (!more) return release(t);
      say(`${s.id}: not finished, waiting for the rest`);
      if (w.next) return joinTo(t, w, w.next);
      const check = () => {
        w.timer = null;
        if (w.over) return;
        // 正有人在说、字还没出来：再等等
        if (now() - (t.voiceAt ?? -Infinity) < 500 && now() - s.endAt < CONTINUE_MAX_MS) w.timer = timers.setTimeout(check, 300);
        else release(t);
      };
      w.timer = timers.setTimeout(check, Math.max(0, CONTINUE_MS - (now() - s.endAt)));
    });
  }
  /** 下一句 next 接在等着的那句（w）后面，算同一句：沿用它的号、送过的半句、开口的时候。 */
  function joinTo(t, w, next) {
    w.over = true;
    if (w.timer) timers.clearTimeout(w.timer);
    if (t.wait === w) t.wait = null;
    t.acting -= 1;
    const a = w.s;
    a.handed = true;
    Object.assign(next, { id: a.id, ask: a.ask, prefix: fullOf(a), joins: a.joins + 1, partials: a.partials, firstAt: a.firstAt, speechAt: a.speechAt, grew: a.grew + next.grew, joining: false, who: [...(a.who ?? []), ...(next.who ?? [])] });
    say(`${a.id}: went on, joined`);
    if (next.endLater) ended(t, next);
    else if (next.text) {
      show(t, fullOf(next));
      startPartials(t);
    }
  }
  /** 等着的那句不等了，照原样交。keep：这次连续听接着就结束也要交。 */
  function release(t, keep = false) {
    const w = t.wait;
    if (!w) return;
    w.over = true;
    if (w.timer) timers.clearTimeout(w.timer);
    t.wait = null;
    t.acting -= 1;
    if (keep) w.s.keep = true;
    const next = w.next;
    if (next?.text && !next.endLater) show(t, next.text);
    else show(t, "");
    deliver(t, w.s);
    if (!next) return;
    next.joining = false;
    if (next.endLater) {
      if (keep) next.keep = true;
      ended(t, next);
    } else if (next.text) startPartials(t);
  }
  /** 说着的这句听不下去了（断线、退回本机、结束）：前面接过来的字照交，自己的作废。 */
  function lose(t, s, keep) {
    if (!s.prefix) return dropPartial(s);
    s.text = "";
    s.handed = false;
    if (keep) s.keep = true;
    deliver(t, s);
  }
  const openSentences = (t) => [...t.sentences.values()].filter((s) => !s.ended && !s.handed && s.gen === t.gen);
  /** 页面上正在说的字（还没说完的那句）。 */
  function show(t, text) {
    // 按住说话：输入框照本机听时那样显示这次说到现在的字（partial，前面说完的几句连着）
    if (t.hold) {
      const all = heldText(t, text);
      if (all && all !== t.heldShown) {
        t.heldShown = all;
        void tell(t.id, "partial", { text: all });
      }
      return;
    }
    if (text === t.shown || (text && openSentences(t).find((s) => s.text)?.half === "other")) return; // 别人说的不显示
    t.shown = text;
    if (text) void tell(t.id, "talk-words", { text });
  }
  /** 按住说话这次说到现在的字：说完的几句连着，加上说着的（more）。 */
  const heldText = (t, more = "") => `${t.held.join("")}${more}`.trim();
  /** 说着的半句：每 PARTIAL_EVERY_MS 交一次目前听到的（没变的也交：quick 靠两次一样认停顿，和本机听一样）。 */
  function partialTick(t) {
    if (talk !== t || t.phase !== "ready") return stopPartials(t);
    if (t.hold) {
      // 按住说话：一次按住是一个请求（页面的 id），说完的几句连着交
      const going = openSentences(t).find((x) => x.text)?.text ?? "";
      const all = heldText(t, going);
      if (!all || now() - t.startedAt > PARTIAL_MAX_MS) return;
      t.holdPartials = true;
      try {
        hand({ id: t.id, partial: true, said: true, text: all });
      } catch {
        // 交不了就算了
      }
      return;
    }
    const list = openSentences(t).filter((s) => s.text && !s.joining && now() - s.firstAt <= PARTIAL_MAX_MS);
    if (!list.length) return stopPartials(t);
    for (const s of list) {
      if (heeds(t)) {
        if (s.half !== "me") listenWho(t, s);
        const bare = fullOf(s).replace(MARKS, "");
        if (s.half !== "me" && !([...bare].length <= STOP_LIKE_MAX && STOP_LIKE.test(bare))) continue;
      }
      s.partials = true;
      try {
        hand({ id: s.id, partial: true, said: true, talk: true, text: fullOf(s), ...othersOf(t, s) });
      } catch {
        // 交不了就算了
      }
    }
  }
  function startPartials(t) {
    if (t.partialTimer) return;
    partialTick(t);
    if (talk === t && !t.partialTimer) t.partialTimer = timers.setInterval(() => partialTick(t), PARTIAL_EVERY_MS);
  }
  function stopPartials(t) {
    if (t.partialTimer) timers.clearInterval(t.partialTimer);
    t.partialTimer = null;
  }
  /** 送过半句、不会交了的那句：作废（说到一半开的指针收起来、说到一半开始的那一轮停下）。 */
  function dropPartial(s) {
    if (!s.partials) return;
    s.partials = false;
    try {
      hand({ id: s.id, partial: true, drop: true });
    } catch {
      // 作废不了就算了
    }
  }
  /** 没说完的都不要了（断线、Esc、退回本机）。 */
  function abandon(t, keep = false) {
    stopPartials(t);
    // 重连时留着的那句，后来没再听到（又断了、退回本机、结束）：作废
    if (t.carry && (t.phase !== "connecting" || t.done)) {
      const gone = t.carry;
      t.carry = null;
      lose(t, gone, keep);
    }
    for (const s of t.sentences.values()) {
      if (s.ended || s.handed) continue;
      if (s.prefix) lose(t, s, keep);
      else dropPartial(s);
      s.handed = true;
    }
    if (!t.wait) t.shown = "";
  }

  /**
   * 一句说完了：待重送、退回时交给页面的声音从这句真正结束的地方（服务端的 end_time，这条连接上的毫秒）算起，
   * 下一句的开头不清掉。没有 end_time：留最后 TAIL_KEEP_MS。
   */
  /**
   * 说着的这句（从 beginMs 起，服务端的时间；不知道就从上一句结束算）到 endMs 的声音，去认是谁说的。cutTail 之前取。
   * 声音留不到开头那么早的（一句超过 BUFFER_MAX_BYTES）只有后面那截。
   */
  function soundOf(t, beginMs, endMs) {
    const all = Buffer.concat(t.tail);
    const at = (ms) => Math.min(Math.max(Math.floor((ms - t.tailStartMs) * 16) * 2, 0), all.length);
    const to = Number.isFinite(endMs) && endMs > 0 ? at(endMs) : all.length;
    const from = Number.isFinite(beginMs) && beginMs > 0 ? at(beginMs - VOICE_LEAD_MS) : 0;
    return from < to ? all.subarray(from, to) : all;
  }
  const heeds = (t) => !t.hold && voice?.on() === true;
  /** 说着的这句目前听着是谁（s.half）：每次交半句之前问一次，问着就不再问。 */
  function listenWho(t, s) {
    if (s.asking) return;
    s.asking = true;
    void voice.check(soundOf(t, s.beginMs), { playing: Boolean(othersOf(t, s).others) }).then((who) => {
      s.asking = false;
      if (s.ended || s.handed) return;
      s.half = who ?? "me"; // 没认出来（出错、太慢）：照没录过办
    });
  }

  function cutTail(t, endMs) {
    const total = t.tailBytes / 32;
    let cut = Number.isFinite(endMs) && endMs > 0 ? endMs - t.tailStartMs : total - TAIL_KEEP_MS;
    cut = Math.min(Math.max(cut, 0), total);
    // 按字节截（整样本），截到块中间就留下那块的后半截
    let bytes = Math.floor((cut * 32) / 2) * 2;
    while (bytes > 0 && t.tail.length) {
      const c = t.tail[0];
      const gone = Math.min(c.length, bytes);
      if (gone === c.length) t.tail.shift();
      else t.tail[0] = c.subarray(gone);
      bytes -= gone;
      t.tailBytes -= gone;
      t.tailStartMs += gone / 32;
    }
    t.sinceStop = t.tailBytes;
  }

  /** 按住说话的结果：字（可能是 ""）或 null（没听成，照原来的办法听）。等着的拿走。 */
  function settleHold(t, text) {
    if (!t.hold || t.holdSettled) return;
    t.holdSettled = true;
    const [a, z] = [t.heldFirst, t.heldLast];
    timed(t, text === null || !a ? null : { ...z, id: t.id, speechAt: a.speechAt, firstAt: a.firstAt }, text === null ? t.localWhy ?? "nothing" : undefined);
    if (text === null && t.holdPartials) {
      try {
        hand({ id: t.id, partial: true, drop: true });
      } catch {
        // 作废不了就算了
      }
    }
    holds.set(t.id, { text, at: clock() });
    while (holds.size > 16) holds.delete(holds.keys().next().value);
    for (const w of holdWaiters.get(t.id) ?? []) w(text);
    holdWaiters.delete(t.id);
    say(`${t.id}: held, ${text === null ? "not heard here" : `${[...text].length} chars`}`);
  }
  /** 按住说话松手以后：等这次的字（最多 waitMs；还没开始的最多 HOLD_UNKNOWN_MS），回字或 null。 */
  function holdText(id, waitMs = FLUSH_WAIT_MS + CONNECT_MS) {
    const got = holds.get(id);
    if (got) return Promise.resolve(got.text);
    return new Promise((resolve) => {
      let done = false;
      const fin = (text) => {
        if (done) return;
        done = true;
        timers.clearTimeout(timer);
        timers.clearTimeout(early);
        const list = (holdWaiters.get(id) ?? []).filter((w) => w !== fin);
        if (list.length) holdWaiters.set(id, list);
        else holdWaiters.delete(id);
        resolve(text);
      };
      const timer = timers.setTimeout(() => fin(null), waitMs);
      // 这次按住的声音没送到这里（页面没开流式、壳刚重启）：不多等
      const early = timers.setTimeout(() => {
        if (talk?.id !== id && !holds.has(id)) fin(null);
      }, HOLD_UNKNOWN_MS);
      holdWaiters.set(id, [...(holdWaiters.get(id) ?? []), fin]);
    });
  }

  /** 这句说着时别的应用在出声（OTHERS_LEAD_MS）：{ others: true }。 */
  const othersOf = (t, s) => (!t.hold && t.othersAt >= s.firstAt - OTHERS_LEAD_MS ? { others: true } : {});

  /** 一句说完了（sentence_end）：交出去（一个接一个）。 */
  function deliver(t, s) {
    if (s.handed) return;
    s.ended = true;
    s.handed = true;
    t.acting += 1;
    t.work = t.work
      .then(() => handOver(t, s))
      .catch((error) => say(`${t.id}: a sentence failed (${errorNote(error)})`))
      .then(() => {
        t.acting -= 1;
        flushed(t);
      });
  }

  async function handOver(t, s) {
    // 用户按了 Esc（不是按键结束）：这句不交。换了一次新的连续听（replaced）：说完了的照常交
    if ((t.done || t.ending && !t.flushing) && !t.replaced && !s.keep) {
      dropPartial(s);
      return;
    }
    const whole = fullOf(s).trim();
    let text = whole;
    if (!text.replace(MARKS, "")) {
      dropPartial(s);
      say(`${t.id}: a sentence with no words, not handed over`);
      return;
    }
    // 和本机识别一样按名字修、记下「可能是」
    try {
      text = String((await named(text)) ?? text).trim() || text;
    } catch {
      // 修不了用原来的
    }
    const who = s.who?.length ? together(await Promise.all(s.who)) : null;
    say(`${t.id}: sentence, ${[...text].length} chars, ${Math.round(now() - s.firstAt)} ms from the first words`);
    s.named = text !== whole;
    timed(t, s);
    await tell(s.id, "talk-said", { text: who === "other" ? "" : text });
    if (t.done && !t.replaced && !s.keep) {
      dropPartial(s);
      return;
    }
    hand({ id: s.id, text, said: true, talk: true, ...(s.ask ? { ask: s.ask } : {}), ...(who ? { voice: who } : {}), ...othersOf(t, s) });
  }

  function onEvent(t, gen, raw, conn) {
    if (talk !== t || t.gen !== gen || typeof raw !== "string") return;
    let d;
    try {
      d = JSON.parse(raw);
    } catch {
      return;
    }
    switch (d?.header?.event) {
      case "task-started":
        if (t.phase !== "connecting") break;
        timers.clearTimeout(conn.timer);
        t.phase = "ready";
        t.readyAt = now();
        t.reconnecting = false;
        t.connMs = now() - conn.t0;
        t.waitingMs = t.pendingBytes / 32;
        say(`${t.id}: ready in ${Math.round(now() - conn.t0)} ms (${t.via}), ${t.pendingBytes} bytes waiting`);
        for (const b of t.pending.splice(0)) sendPcm(t, b);
        t.pendingBytes = 0;
        if (t.flushing) closeOut(t);
        else armDog(t);
        break;
      case "result-generated": {
        const sen = d.payload?.output?.sentence;
        if (!sen || sen.heartbeat) break;
        acked(t);
        const text = typeof sen.text === "string" ? sen.text : "";
        if (!text && !sen.sentence_end) break;
        const s = sentence(t, sen.sentence_id);
        if (s.handed) break;
        const grew = text !== s.text;
        if (Number(sen.begin_time) > 0) s.beginMs = Number(sen.begin_time);
        s.text = text;
        if (grew) {
          s.grew += 1;
          s.grewAt = now();
        }
        if (sen.sentence_end) {
          s.endAt = now();
          s.quietAt = t.voiceAt;
          t.speechAt = undefined; // 下一句从它自己开口算
          if (t.hold) t.heldFirst ??= s;
          if (t.hold) t.heldLast = s;
          if (heeds(t) && text.replace(MARKS, "")) (s.who ??= []).push(voice.check(soundOf(t, s.beginMs, Number(sen.end_time)), { final: true, playing: Boolean(othersOf(t, s).others) }));
          cutTail(t, Number(sen.end_time));
          if (t.hold) {
            // 按住说话：攒起来（当场，下一句的字马上要接在它后面显示），松手后整个一次交（holdText；名字由 quick.js 修）
            s.ended = true;
            s.handed = true;
            const w = text.trim();
            if (w.replace(MARKS, "")) t.held.push(w);
          }
          if (t.hold) show(t, "");
          else ended(t, s);
          if (!openSentences(t).length) stopPartials(t);
          rotate(t);
        } else {
          if (!s.joining) show(t, fullOf(s));
          if (grew) armSettled(t, s);
          if (!s.joining) startPartials(t);
        }
        break;
      }
      case "task-finished":
        acked(t);
        t.taskOver = true;
        if (t.flushing) {
          // 服务端交完了：没 sentence_end 的（不该有）也不交——只认 sentence_end
          // 按住说话还有没 sentence_end 的尾巴：交出去的字会缺一截，不用（holdText 回 null，整段照原来的办法听）
          if (t.hold && openSentences(t).some((x) => x.text)) t.holdCut = true;
          abandon(t);
          t.work = t.work.then(() => flushed(t));
        } else onClose(t, gen, "finished");
        break;
      case "task-failed": {
        const code = String(d.header?.error_code ?? "error").slice(0, 60);
        say(`${t.id}: failed ${code}`);
        if (t.phase === "connecting" && t.via === "dev" && keyRefused(code)) conn.denied();
        else if (t.phase === "connecting") failed(t, gen, code);
        else if (throttled(code)) {
          if (t.name) pause(t.name, FAIL_PAUSE_MS, "rate limited");
          local(t, code);
        } else onClose(t, gen, code);
        break;
      }
    }
  }

  return {
    begin,
    audio,
    end,
    frame,
    holdText,
    capped,
    capWords,
    names,
    /** 测试用：这次连续听现在怎样（connecting / ready / asleep / local），没有回 null。 */
    phase: () => talk?.phase ?? null,
    /** 测试用：手上的事做完。 */
    settled: () => talk?.work ?? Promise.resolve(),
    dispose() {
      if (talk) {
        talk.flushing = false;
        finish(talk, "unloaded");
      }
    },
  };
}
