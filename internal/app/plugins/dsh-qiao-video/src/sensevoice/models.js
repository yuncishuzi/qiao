/**
 * sensevoice/models.js — 检查和下载 SenseVoice 模型（和 dsh 语音输入共用的那一份）。
 *
 * 版本、大小、sha256 全部来自运行时里 sensevoice 包的 `runtime/assets.json`，和 dsh 自己下载的
 * 是同一批文件。下载源顺序同 dsh 的默认：huggingface.co、hf-mirror.com（换掉 URL 的 origin，
 * 路径里带固定 revision，不会拿到别的版本）。
 *
 * - 检查：大小对得上就算在；sha256 每个进程只算一次（239MB 的文件每次都算太慢），按 mtime+size 记住。
 * - 下载：先写 `<name>.qiao-video-<pid>.part`，校验通过再 rename。dsh 语音输入同时在下也不冲突：
 *   临时文件名不同，最后 rename 的那个赢，内容一样。
 */

import { rm, stat } from 'node:fs/promises';

import { downloadVerified, sha256Of } from '../download.js';
import { modelFiles } from './paths.js';

export const MODEL_ORIGINS = ['https://huggingface.co', 'https://hf-mirror.com'];

/** path → `${mtimeMs}:${size}`，sha256 已经验过的文件 */
const verified = new Map();

/**
 * 这个文件在不在、对不对。
 * @returns {Promise<'ok'|'missing'|'bad'>}
 */
export async function checkFile(file, { deep = true } = {}) {
  let st;
  try {
    st = await stat(file.path);
  } catch {
    return 'missing';
  }
  if (st.size !== file.asset.bytes) return 'bad';
  if (!deep) return 'ok';
  const stamp = `${st.mtimeMs}:${st.size}`;
  if (verified.get(file.path) === stamp) return 'ok';
  const digest = await sha256Of(file.path);
  if (digest !== file.asset.sha256) return 'bad';
  verified.set(file.path, stamp);
  return 'ok';
}

/**
 * 三个文件（模型、词表、VAD）都在吗。只比大小，不算 sha256（给"要不要开始下载"用）。
 * @returns {Promise<{ready:boolean, missingBytes:number, files:object[]}>}
 */
export async function modelStatus(assets, env = process.env) {
  const files = modelFiles(assets, env);
  let missingBytes = 0;
  for (const file of files) {
    if (await checkFile(file, { deep: false }) !== 'ok') missingBytes += file.asset.bytes;
  }
  return { ready: missingBytes === 0, missingBytes, files };
}

function withOrigin(url, origin) {
  const u = new URL(url);
  const o = new URL(origin);
  u.protocol = o.protocol;
  u.host = o.host;
  return u.toString();
}

/**
 * 先问一下哪个源连得上，最先答应的排前面。huggingface.co 在有的网络里连不上，每个文件都要等十几秒才换下一个。
 * 都没答应时按原来的顺序试。
 */
export async function orderOrigins(url, origins, { signal, fetchImpl = fetch, timeoutMs = 6000 } = {}) {
  if (origins.length < 2) return origins;
  const stop = new AbortController();
  const signals = [stop.signal, AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
  try {
    const first = await Promise.any(origins.map(async (origin) => {
      const res = await fetchImpl(withOrigin(url, origin), { method: 'HEAD', redirect: 'follow', signal: AbortSignal.any(signals) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return origin;
    }));
    return [first, ...origins.filter((origin) => origin !== first)];
  } catch {
    return origins;
  } finally {
    stop.abort();
  }
}

async function downloadOne(file, { origins, signal, onProgress, fetchImpl }) {
  await downloadVerified({
    urls: origins.map((origin) => withOrigin(file.asset.url, origin)),
    dest: file.path,
    sha256: file.asset.sha256,
    signal,
    fetchImpl,
    onProgress: ({ done }) => onProgress?.({ kind: file.kind, done, total: file.asset.bytes }),
  });
  const st = await stat(file.path);
  verified.set(file.path, `${st.mtimeMs}:${st.size}`);
}

/**
 * 把缺的文件下齐并校验。已经对的文件不重下。
 *
 * @param {object} assets
 * @param {{signal?:AbortSignal, onProgress?:Function, origins?:string[], env?:object, fetchImpl?:Function}} [o]
 */
export async function ensureModels(assets, {
  signal, onProgress, origins = MODEL_ORIGINS, env = process.env, fetchImpl = fetch,
} = {}) {
  let ordered = null;
  for (const file of modelFiles(assets, env)) {
    const state = await checkFile(file);
    if (state === 'ok') continue;
    if (state === 'bad') await rm(file.path, { force: true });
    ordered ??= await orderOrigins(file.asset.url, origins, { signal, fetchImpl });
    await downloadOne(file, { origins: ordered, signal, onProgress, fetchImpl });
  }
}
