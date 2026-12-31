/**
 * transcript-pass.js — "这一段的字从哪来"。
 *
 * 来源：dsh-video-storyboard 0.6.7 `src/storyboard/transcript-pass.js`（Apache-2.0），已修改：
 * ASR 只走本地 SenseVoice（`sensevoice/engine.js`，经 `localAsr` 传进来），去掉了 HTTP 转写、
 * 本地服务托管和给陪看用的 prefetchTranscript。
 *
 * 四条优先级不变：显式 transcriptFile > 站点字幕 > 内嵌字幕轨 > 本地 ASR。
 */

import {
  applyTermMap, explainFetchError, extractSubtitleTrack, filterSuspectSegments, resolveAsrConfig,
} from './asr.js';
import { cacheKey, withCache } from './cache.js';
import { countTextInSilence } from './format.js';
import { fetchRemoteSubtitles } from './subtitles.js';
import { loadTranscriptFile } from './transcript-file.js';
import { cachedTranscript, rememberTranscript } from './transcript-cache.js';

/**
 * 这一窗口的字从哪来（**决定，不扫图、不取帧**）。
 *
 * @returns {Promise<{transcriptInfo:object|null, textInSilence:number,
 *   asrSeconds:number|null, asrCached:boolean|null}>}
 */
export async function resolveTranscript({
  input, info, sourceInfo = null, fetchOptions = null,
  transcript = 'auto', transcriptFile = null,
  winStart = 0, winDur = 0, silences = [],
  ffmpegPath, cache = true, localAsr = null, signal,
}) {
  // 这次调用到底会不会真的转写：宿主 speechToText / 本机 HTTP 服务 / 云端 key 都算。
  // 判据必须和实际要走的门同源（见 asr.js 的 canTranscribe），否则清单会和实际行为相反。
  const willTranscribe = () => Boolean(localAsr?.available) && resolveAsrConfig().enabled;
  let transcriptInfo = null;
  // 站点有字幕轨但要登录 —— 清单要说明"现在用的是 ASR，不是这视频没字幕"
  let subtitleNeedsLogin = false;
  let asrSeconds = null;
  let asrCached = null;

  if (transcriptFile) {
    // 显式给了转写就只用它：不查字幕轨、不跑 ASR。
    // 接 B 站时这一步最省 —— 字幕本来就有，没必要再识别一遍（10 分钟口播省 60–120 秒）。
    // 也**不跑幻觉过滤**：那是给 ASR 兜底的，用户递进来的文件按可信处理。
    try {
      const loaded = await loadTranscriptFile(transcriptFile);
      const { segments: fixed, replaced } = applyTermMap(loaded.segments, resolveAsrConfig().terms);
      transcriptInfo = {
        ...(replaced > 0 ? { termsFixed: replaced } : {}),
        source: fixed.length > 0 ? 'file' : 'file-empty',
        model: `file:${loaded.format}`,
        segments: fixed,
        suspect: 0,
        suspectDetail: [],
      };
    } catch (error) {
      transcriptInfo = {
        segments: [],
        source: 'file-failed',
        error: String(error?.message ?? error).slice(0, 300),
      };
    }
  } else if (transcript !== 'off' && info.hasAudio) {
    // **先试站点字幕轨**（B 站 CC）：作者写的文本比 ASR 准，还不烧 CPU。
    // 以前只看"下载下来的 mp4 里有没有内嵌字幕流"，而 B 站的字幕是单独轨道，
    // 于是永远判成"没有字幕"，白白退回 ASR。
    // 站点字幕默认开（准、且省掉一次 ASR）；想省钱/想只走 ASR 时可以显式关：
    //   fetchOptions: { siteSubtitles: false }
    // -J 已经说了"字幕要登录"（B 站 need_login_subtitle）就不去取：每次都会白跑一遍 yt-dlp
    //（Qiao 版，2026-11-05：Mac 上每次调用因此多等几十秒，进度卡停在 70%）
    const knownLoginGate = Array.isArray(sourceInfo?.needLogin) && sourceInfo.needLogin.includes('subtitle')
      && !fetchOptions?.cookies;
    const remote = (sourceInfo?.url && fetchOptions?.siteSubtitles !== false && !knownLoginGate)
      ? await fetchRemoteSubtitles({ url: sourceInfo.url, cookies: fetchOptions?.cookies ?? null })
      : (knownLoginGate ? { ok: false, reason: 'needs-login' } : null);
    const subtitle = remote?.ok
      ? remote.segments
      : (info.hasSubtitle ? await extractSubtitleTrack({ input, ffmpegPath }) : null);
    if (remote && !remote.ok && remote.reason === 'needs-login') {
      // 有字幕但要登录：这个事实必须让用户看到，否则会以为"这视频没字幕"
      subtitleNeedsLogin = true;
    }
    if (subtitle) {
      transcriptInfo = {
        segments: subtitle,
        source: 'subtitle',
        model: remote?.ok ? `site-cc${remote.lang ? `:${remote.lang}` : ''}` : 'embedded',
      };
    } else if (!willTranscribe()) {
      // 不会转写：运行时没有 SenseVoice，或用户关掉了。和"跑了但没听到话"是两码事。
      transcriptInfo = {
        segments: [],
        source: 'no-asr',
        reason: localAsr?.available ? '本地语音识别已关闭（qiao-video.json 的 asr.enabled 或 QIAO_VIDEO_ASR=0）'
          : (localAsr?.reason ?? '本地语音识别不可用'),
      };
    } else {
      try {
        // 结果按 (文件, 窗口, 后端) 缓存 —— 否则 textOnly 分页每翻一页都要重跑 ASR。
        const asrCfg = resolveAsrConfig();
        const asrBackend = `asr3|${localAsr.id}|${asrCfg.language}`;
        const asrCacheKey = await cacheKey({
          input, start: winStart, end: winStart + winDur, threshold: asrBackend,
        });
        // **先看按片缓存**：已有一段完整覆盖这个窗口，就直接切出来用（zoom 到已转写段里不再转第二遍）。
        const covered = cache
          ? await cachedTranscript(input, { from: winStart, to: winStart + winDur, backend: asrBackend })
            .catch(() => null)
          : null;
        // 记下 ASR 花了几秒：清单要报"这次转写花了多久 / 命中缓存"。
        const asrStart = Date.now();
        const asr = covered
          ? { segments: covered.segments, empty: covered.segments.length === 0, cached: true }
          : await withCache(asrCacheKey, () => localAsr.transcribe({
            input, ffmpegPath, start: winStart, end: winStart + winDur,
            language: asrCfg.language, signal,
          }), { enabled: cache });
        asrSeconds = covered ? 0 : +((Date.now() - asrStart) / 1000).toFixed(1);
        asrCached = asr?.cached === true;
        if (asr && !covered && cache && asr.segments?.length) {
          // 落盘成"绝对时间的一段"，下次任何子窗口都能切出来（不用再跑 ASR）
          await rememberTranscript(input, {
            from: winStart, to: winStart + winDur, segments: asr.segments, backend: asrBackend,
          }).catch(() => {});
        }
        if (asr) {
          // 音乐段的幻觉句会命中多个格子、被复制好几遍，先过滤（结果里报出来，不静默丢）
          const { kept, dropped } = filterSuspectSegments(asr.segments);
          // 用户词典校正（确定性替换，替换次数会报出来）
          const { segments: fixed, replaced } = applyTermMap(kept, asrCfg.terms);
          transcriptInfo = {
            ...(replaced > 0 ? { termsFixed: replaced } : {}),
            ...asr,
            source: asr.empty || fixed.length === 0 ? 'asr-empty' : 'asr',
            segments: fixed,
            suspect: dropped.length,
            suspectDetail: dropped.slice(0, 3).map((d) => ({
              from: +d.from.toFixed(2), to: +d.to.toFixed(2),
              charsPerSec: d.charsPerSec, reason: d.reason,
            })),
          };
        }
      } catch (error) {
        transcriptInfo = error?.name === 'AsrPreparingError'
          // 模型第一次下载中：这次没有台词，画面照常
          ? { segments: [], source: 'asr-preparing', message: error.message }
          : {
            segments: [],
            source: 'asr-failed',
            error: `${explainFetchError(error).slice(0, 300)}  [本地 SenseVoice]`,
          };
      }
    }
  } else if (transcript !== 'off' && !info.hasAudio) {
    transcriptInfo = { segments: [], source: 'no-audio' };
  } else if (transcript === 'off') {
    // **主动关掉**也要有自己的标签。旧版这里什么都不留，清单于是和"没字幕轨、ASR 没跑成"
    // 长得一模一样，模型只能猜"这片子是不是没人说话"。
    transcriptInfo = { segments: [], source: 'off' };
  }
  // 一致性检查：台词落在"被判静音"的区间里 = 两种可能，轻声被吞了，或者 ASR 编的。
  const textInSilence = transcriptInfo?.source === 'asr'
    ? countTextInSilence(transcriptInfo.segments, silences)
    : 0;

  return {
    transcriptInfo: (transcriptInfo && subtitleNeedsLogin)
      ? { ...transcriptInfo, subtitleNeedsLogin: true }
      : transcriptInfo,
    textInSilence,
    asrSeconds,
    asrCached,
  };
}
