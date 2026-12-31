// 片段的结束点写成素材时长（`#t=5.424,7.232`）的检查（openfilm-run.mjs 在 film look / render / cut 之后跑）。
// ffprobe 的容器时长和浏览器里的视频长度能差几毫秒：Studio 预览按浏览器的算，说「结束点超出素材长度」不画；命令行的 look 照样画，
// Bot 看不出来（用户 12-10）。放到素材结尾就该只写开始（`#t=5.424`）。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** 一个本机素材的容器时长（ffprobe；没有 ffprobe、读不出来回 null）。 */
function formatDuration(file) {
  const out = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { encoding: "utf8", timeout: 10_000 });
  const value = Number.parseFloat(String(out.stdout ?? "").trim());
  return out.status === 0 && Number.isFinite(value) ? value : null;
}

/**
 * film.html 里结束点就是素材时长的片段：`! …` 一行一个。只看本机文件（src 不带协议），同一个文件只量一次。
 * durationOf 可换（测试）。
 */
export function clipEndWarnings(dir, durationOf = formatDuration) {
  const film = join(dir, "film.html");
  if (!existsSync(film)) return [];
  const html = readFileSync(film, "utf8");
  const lengths = new Map();
  const out = [];
  for (const [, src, from, to] of html.matchAll(/\bsrc="([^"#]+)#t=([0-9.]+),([0-9.]+)"/g)) {
    if (/^[a-z]+:/i.test(src)) continue;
    let path;
    try {
      path = resolve(dir, decodeURIComponent(src));
    } catch {
      continue;
    }
    if (!lengths.has(path)) lengths.set(path, existsSync(path) ? durationOf(path) : null);
    const length = lengths.get(path);
    if (length === null || Math.abs(Number(to) - length) > 0.005) continue;
    out.push(`! ${src}#t=${from},${to}：结束点就是素材时长 ${length}s，Studio 预览会说超出素材长度、不画。放到素材结尾就只写开始：#t=${from}`);
  }
  return out;
}
