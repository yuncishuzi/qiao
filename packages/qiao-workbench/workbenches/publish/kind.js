/**
 * 自媒体分发的 kind：只做一件事——让 Bot 的命令行里有 ffmpeg / ffprobe（抽封面帧、给首图加字、按平台比例裁封面）。
 * 经 dsh-qiao-video 的 ensureFfmpeg（发布版下载钉住的版本，开发版用电脑上的），下载来的放进 PATH 前面。
 * 没有 open()：界面是 ui/ 里的静态页面，框架放在沙箱里（设计稿 §3.1、§3.8）。
 *
 * 只用 Node 标准库。
 */
import { delimiter, dirname } from "node:path";

/**
 * @param api.media.ensureFfmpeg - async ({ env }) => { ffmpeg, source }：source "qiao" 是 Qiao 下载的（要放进 PATH）。
 */
export function create({ env = process.env, media = {}, log = () => {} } = {}) {
  let dir = null;
  let ready = null;
  const applyPath = () => {
    if (dir === null) return;
    const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    const parts = String(env[key] ?? "").split(delimiter).filter((p) => p !== "" && p !== dir);
    env[key] = [dir, ...parts].join(delimiter);
  };
  const ensure = () => {
    if (typeof media.ensureFfmpeg !== "function") return Promise.resolve();
    ready ??= (async () => {
      const found = await media.ensureFfmpeg({ env });
      if (found?.source === "qiao" && typeof found.ffmpeg === "string" && found.ffmpeg !== "") {
        dir = dirname(found.ffmpeg);
        applyPath();
      }
    })().catch((error) => {
      ready = null;
      log(`ffmpeg: ${error instanceof Error ? error.message : String(error)}`);
    });
    return ready;
  };
  return {
    status: () => ({ ok: true }),
    setup: () => void ensure(),
    // 第一次没下成（没网）：之后每分钟再试一次，下好了就放进 PATH。
    tick: () => (dir === null ? ensure() : undefined),
    ffmpegDir: () => dir,
  };
}
