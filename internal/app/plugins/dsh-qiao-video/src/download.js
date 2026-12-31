/**
 * download.js — 下载一个文件并校验 sha256，可选边下边 gunzip；SenseVoice 模型、ffmpeg、yt-dlp 共用。
 *
 * - 按顺序试每个地址，失败换下一个（取消就立即停）；
 * - 先写 `<dest>.qiao-video-<pid>.part`，校验通过再 rename，半截文件永远不会出现在 dest；
 * - `sha256` 校验的是**下载下来的字节**（.gz 就是压缩包本身，和 SHA256SUMS 里写的一致）；
 * - `mode` 给可执行文件用（0o755）。
 */

import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

export async function sha256Of(path) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(path), hash);
  return hash.digest('hex');
}

/**
 * @param {{urls:string[], dest:string, sha256:string, gunzip?:boolean, mode?:number,
 *   signal?:AbortSignal, onProgress?:(p:{done:number,total:number|null})=>void, fetchImpl?:Function}} o
 */
export async function downloadVerified({
  urls, dest, sha256, gunzip = false, mode, signal, onProgress, fetchImpl = fetch,
}) {
  if (!sha256) throw new Error(`下载 ${dest} 没有校验值，拒绝下载`);
  await mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.qiao-video-${process.pid}.part`;
  let lastError = null;
  for (const url of urls) {
    try {
      const res = await fetchImpl(url, { signal, redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}（${new URL(url).host}）`);
      const total = Number(res.headers.get('content-length')) || null;
      const hash = createHash('sha256');
      let done = 0;
      const tap = new Transform({
        transform(chunk, _enc, cb) {
          done += chunk.length;
          hash.update(chunk);
          onProgress?.({ done, total });
          cb(null, chunk);
        },
      });
      const stages = [Readable.fromWeb(res.body), tap];
      if (gunzip) stages.push(createGunzip());
      stages.push(createWriteStream(part));
      await pipeline(...stages, { signal });
      const digest = hash.digest('hex');
      if (digest !== sha256) throw new Error(`校验不对（${new URL(url).host}）`);
      if (mode !== undefined) await chmod(part, mode);
      await rename(part, dest);
      return;
    } catch (error) {
      await rm(part, { force: true }).catch(() => {});
      if (signal?.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new Error(`下载 ${dest} 失败`);
}

/** 读 `sha256  name` 格式的 SHA256SUMS → Map(name → sha256) */
export function parseSums(text) {
  const out = new Map();
  for (const line of String(text).split('\n')) {
    const m = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/i.exec(line.trim());
    if (m) out.set(m[2], m[1].toLowerCase());
  }
  return out;
}
