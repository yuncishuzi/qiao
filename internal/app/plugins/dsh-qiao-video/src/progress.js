/**
 * progress.js — 每次工具调用的进度，给聊天里的进度卡读（client.js 轮询 /qiao-video/v1/progress）。
 *
 * dsh 的工具运行时没有"上报进度"的接口，所以插件自己按 callId 记，卡片按 callId 来取。
 * 卡片只显示一行（2026-11-05 用户定）：
 *   - 第一次用、要下载 ffmpeg / yt-dlp 时：「准备视频组件」+ 进度；
 *   - 其余时候：「正在看视频」，有标题带上标题，+ 进度。
 *
 * 进度怎么算（单调递增，不倒退）：
 *   链接：下载 0–40%，找切点 40–70%，取帧拼图 70–97%，收尾到 100%
 *   本地文件：找切点 0–55%，取帧拼图 55–97%
 * 转写和扫描并行跑（台词通常几秒就完），不单独占进度。
 */

/** callId → { kind:'prepare'|'watch'|'done'|'error', title, percent, at } */
const calls = new Map();
const KEEP_MS = 10 * 60 * 1000;

const RANGES = {
  link: { download: [0, 40], scan: [40, 70], frames: [70, 97] },
  file: { download: [0, 0], scan: [0, 55], frames: [55, 97] },
};

function prune(now = Date.now()) {
  for (const [id, p] of calls) if (now - p.at > KEEP_MS) calls.delete(id);
}

/** 进度卡读的样子（找不到就是 null） */
export function readProgress(callId) {
  const p = calls.get(String(callId ?? ''));
  return p ? { kind: p.kind, title: p.title, percent: Math.round(p.percent) } : null;
}

const clamp01 = (x) => (Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0);

/**
 * 给一次调用建进度记录。callId 缺了（测试、老宿主）就返回什么都不做的记录器。
 *
 * @param {string|undefined} callId
 * @param {{link?:boolean}} [o]  是不是视频链接（决定有没有下载这一段）
 */
export function startProgress(callId, { link = false } = {}) {
  const noop = { prepare() {}, title() {}, stage() {}, finish() {}, fail() {} };
  if (!callId) return noop;
  prune();
  const id = String(callId);
  const ranges = link ? RANGES.link : RANGES.file;
  const state = { kind: 'watch', title: null, percent: 0, prepare: 0, at: Date.now() };
  calls.set(id, state);
  const touch = () => { state.at = Date.now(); };
  return {
    /** 准备组件（第一次下载 ffmpeg / yt-dlp）：fraction 0–1 */
    prepare(fraction) {
      state.kind = 'prepare';
      state.prepare = Math.max(state.prepare, clamp01(fraction) * 100);
      state.percent = state.prepare;
      touch();
    },
    title(text) {
      if (typeof text === 'string' && text.trim()) state.title = text.trim().slice(0, 120);
      touch();
    },
    /** 某一段做到了几成：stage = 'download' | 'scan' | 'frames' */
    stage(name, fraction) {
      if (state.kind === 'prepare') {
        state.kind = 'watch';
        state.percent = 0;
      }
      const [lo, hi] = ranges[name] ?? [0, 0];
      const value = lo + (hi - lo) * clamp01(fraction);
      state.percent = Math.max(state.percent, value);
      touch();
    },
    finish() {
      state.kind = 'done';
      state.percent = 100;
      touch();
    },
    fail() {
      state.kind = 'error';
      touch();
    },
  };
}

/**
 * Bot 页面也要显示进度：qiao-bot（qiao/video-progress.js）按 callId 来读，挂在一个全局位置上
 * （两个插件在同一个 dsh 进程里，互相 import 不到对方，和 qiao-bot ↔ dsh-qiao-remote 的做法一样）。
 */
globalThis[Symbol.for('qiao.video.progress')] = { read: readProgress };

/** 测试用 */
export function __resetProgress() {
  calls.clear();
}
