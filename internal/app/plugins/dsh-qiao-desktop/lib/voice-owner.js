/**
 * voice-owner.js — 快捷输入「只听我的声音」（用户 12-23：旁边的人说话不能操控）：连续听时每一句在本机认一次是不是录过声音的那个人。
 *
 * 录过才有（voiceDir 里的 profile.json，scripts/desktop/voice-owner-enroll.mjs 写）；没录过、关了、出错、超过 CHECK_MS：回 null，照没有这回事办，
 * 不挡话。声音和特征都不上传，不写日志；日志只有分数、时长。按住说话、打字不认。它只用来少误听，不能当解锁、授权的凭据（放录音防不住）。
 *
 * 结果（verdictOf）：
 *   "me"     是他；
 *   "other"  不是他：lib/quick.js 不交、不打断手上的事，只有叫停照停；
 *   "unsure" 认不准（在两条线中间、前后不像一个人、刚听到过他说话以后的短短一声）：说得明确是对助手说的才交，不能答授权。
 */
import { fork } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { locateRuntime } from "../../dsh-qiao-video/src/sensevoice/paths.js";

const WORKER = fileURLToPath(new URL("./voice-owner-worker.mjs", import.meta.url));
/** 算特征的模型：换了模型，录的要重来（profile.model 对不上就不用）。 */
export const MODEL = { id: "zh-16k-192-1", file: "model.onnx", size: 28281139, sha256: "e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25" };
/** 两条线：12-23 真人录音，本人最低 0.62，另一个人最高 0.21。 */
export const ME_MIN = 0.5;
export const OTHER_MAX = 0.35;
/** 别的应用在外放时，是本人的线提高这么多。 */
export const PLAYING_MORE = 0.05;
/** 长句里最不像的一段低于它：前后不像一个人。 */
export const PART_MIN = 0.35;
/** 人声不到这么长（秒）的一声认不准：刚听到过本人、刚开始听（RECENT_MS）才当认不准，不然当不是。 */
export const SHORT_S = 0.8;
export const RECENT_MS = 10_000;
/** 最多等这么久。 */
export const CHECK_MS = 400;
const LOAD_MS = 10_000;

export function verdictOf({ secs, score, low }, { recent = false, playing = false } = {}) {
  const me = ME_MIN + (playing ? PLAYING_MORE : 0);
  if (score !== null && score >= me) return low !== null && low < PART_MIN ? "unsure" : "me";
  if (score === null || secs < SHORT_S) return recent ? "unsure" : "other";
  return score < OTHER_MAX ? "other" : "unsure";
}

/** 一句里接起来的几段各是谁：都一样就是它，不一样是认不准；有没认出来的（null）不算它。 */
export function together(list) {
  const got = [...new Set(list.filter(Boolean))];
  return got.length === 0 ? null : got.length === 1 ? got[0] : "unsure";
}

/** 录的声音放哪：账号自己的目录（退出、换账号各是各的）；没有登录账号的放 dsh 的目录。 */
export function voiceDir(env = process.env) {
  if (env.QIAO_ACCOUNT_DIR) return join(env.QIAO_ACCOUNT_DIR, "voice-owner");
  return env.DSH_HOME ? join(env.DSH_HOME, "qiao-desktop", "voice-owner") : "";
}

/**
 * @returns {{ begin(): void, on(): boolean, check(pcm: Buffer, o?: { playing?: boolean, final?: boolean }): Promise<"me"|"other"|"unsure"|null>, dispose(): void }}
 *   begin：开始听了（重新看录过没有，录过就先把子进程拉起来）；check 从不 reject；final 是整句（只有整句认出是本人才算「刚听到过」）；半句还太短的只算认不准，不算别人
 */
export function createVoiceOwner({ env = process.env, dir = voiceDir(env), forkImpl = fork, locate = locateRuntime, idleMs = 5 * 60_000, checkMs = CHECK_MS, now = Date.now, log = () => {} } = {}) {
  let profile = null;
  let child = null;
  let ready = null;
  let idle = null;
  let seq = 0;
  let meAt = -Infinity;
  const waiting = new Map();

  function load() {
    if (!dir || env.QIAO_VOICE_OWNER === "0") return null;
    let p;
    try {
      p = JSON.parse(readFileSync(join(dir, "profile.json"), "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") log("voice: the saved voice cannot be read");
      return null;
    }
    if (p?.on === false) return null;
    const vectors = p?.people?.[0]?.vectors;
    const fits = p?.model === MODEL.id && Array.isArray(vectors) && vectors.length > 0 && vectors.every((v) => Array.isArray(v) && v.length === vectors[0].length && v.every(Number.isFinite));
    let size = 0;
    try {
      size = statSync(join(dir, MODEL.file)).size;
    } catch {
      size = 0;
    }
    if (fits && size === MODEL.size) return { vectors, key: JSON.stringify(vectors) };
    log(`voice: off (${fits ? "no model" : "saved voice does not fit"})`);
    return null;
  }

  function stop() {
    if (idle) clearTimeout(idle);
    idle = null;
    const c = child;
    child = null;
    ready = null;
    if (c) {
      c.removeAllListeners();
      c.on("error", () => {});
      c.kill("SIGKILL");
    }
    for (const done of [...waiting.values()]) done(null);
    waiting.clear();
  }
  function touch() {
    if (idle) clearTimeout(idle);
    idle = setTimeout(stop, idleMs);
    idle.unref?.();
  }

  /** 子进程起来了没有：Promise<boolean>，从不 reject。 */
  function start() {
    if (ready) return ready;
    ready = new Promise((resolve) => {
      const runtime = locate(env);
      if (!runtime.ok) {
        log("voice: off (no runtime)");
        return resolve(false);
      }
      const c = forkImpl(WORKER, [], { stdio: ["ignore", "ignore", "ignore", "ipc"], serialization: "advanced" });
      child = c;
      const fail = (why) => {
        clearTimeout(timer);
        resolve(false);
        if (child !== c) return;
        log(`voice: ${why}`);
        stop();
      };
      const timer = setTimeout(() => fail("took too long to start"), LOAD_MS);
      timer.unref?.();
      c.on("message", (m) => {
        if (m?.type === "ready") {
          clearTimeout(timer);
          resolve(true);
        } else if (m?.type === "error") fail("could not start");
        else waiting.get(m?.id)?.(m.type === "checked" ? m : null);
      });
      c.on("error", () => fail("could not run"));
      c.on("exit", () => fail("went away"));
      try {
        c.send({ type: "init", sherpaEntry: runtime.sherpaEntry, model: join(dir, MODEL.file), vectors: profile.vectors });
      } catch {
        fail("could not run");
      }
    });
    return ready;
  }

  function begin() {
    const was = profile;
    profile = load();
    if (was?.key !== profile?.key) stop();
    meAt = now(); // 刚按了快捷键开始听：开口的多半是他
    if (!profile) return;
    touch();
    void start();
  }

  async function check(pcm, { playing = false, final = false } = {}) {
    if (!profile || !pcm?.length) return null;
    touch();
    const t0 = now();
    const id = ++seq;
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), checkMs);
    });
    const got = (async () => {
      if (!(await start()) || !child) return null;
      return await new Promise((resolve) => {
        waiting.set(id, resolve);
        try {
          child.send({ type: "check", id, pcm });
        } catch {
          resolve(null);
        }
      });
    })();
    const r = await Promise.race([got, late]);
    clearTimeout(timer);
    waiting.delete(id);
    if (!r) {
      if (final) log(`voice: no answer in ${now() - t0} ms, not used`);
      return null;
    }
    const verdict = verdictOf(r, { recent: !final || now() - meAt < RECENT_MS, playing });
    if (final) {
      if (verdict === "me") meAt = now();
      log(`voice: ${verdict} ${r.score === null ? "-" : r.score.toFixed(2)}${r.low === null ? "" : ` (lowest part ${r.low.toFixed(2)})`}, ${r.secs.toFixed(1)} s, ${now() - t0} ms`);
    }
    return verdict;
  }

  return { begin, on: () => profile !== null, check, dispose: stop };
}
