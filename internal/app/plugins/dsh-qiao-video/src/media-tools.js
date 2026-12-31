/**
 * media-tools.js — ffmpeg / ffprobe / yt-dlp：第一次用到时从 Qiao 的 qiao-runtime 仓库下载。
 *
 * 不在启动时下载：大多数用户从不发视频，没必要每人后台拉 60–70MB。来源（设计稿 §6.2、§13）：
 *
 *   ffmpeg、ffprobe  release `video-tools-v<FFMPEG_PACK>`（scripts/publish-video-tools.sh 发布）：
 *                    现成的静态构建——macOS 用 Martin Riedl 的（Developer ID 签名，GPLv3），
 *                    Windows 用 BtbN 的 LGPL 版。版本钉死在这里，换版本要发新客户端。
 *   yt-dlp           release `yt-dlp-latest`（scripts/publish-yt-dlp.sh，网站改版、链接下不动时手动发新版）：
 *                    网站改版 yt-dlp 就得跟着更新，所以不钉版本，每天最多查一次 VERSION。
 *
 * 下载地址的根由 Qiao 外壳给（QIAO_RUNTIME_BASE_URL，正式版才有）。没有它（开发版、容器测试）
 * 就退回上游的查找顺序：DSH_FFMPEG_PATH / PATH 等（binaries.js）、PATH 上的 yt-dlp。
 *
 * 每个资产都是单个可执行文件的 .gz，对照同一 release 的 SHA256SUMS 校验后解压到
 * `<DSH_HOME>/qiao-video/bin/`。
 */

import { createReadStream, existsSync } from 'node:fs';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { resolveMediaBinary, useMediaBinaries } from './binaries.js';
import { downloadVerified, parseSums } from './download.js';
import { videoDataDir } from './user-config.js';
import { extractTarGz } from './untar.js';
import { useYtdlpPath, ytdlpVersion } from './ytdlp.js';

/** ffmpeg 包的版本（上游 ffmpeg 版本 - 我们的打包序号），和 publish-video-tools.sh 的 PACK 一致 */
export const FFMPEG_PACK = '9.1-1';
export const YTDLP_TAG = 'yt-dlp-latest';
const YTDLP_CHECK_MS = 24 * 60 * 60 * 1000;

/** 和 Qiao 外壳的 runtimeOSArch() 同一套命名（darwin-arm64 / darwin-amd64 / windows-amd64 / windows-arm64） */
export function osArch(platform = process.platform, arch = process.arch) {
  const os = platform === 'win32' ? 'windows' : platform;
  const a = arch === 'x64' ? 'amd64' : arch;
  return `${os}-${a}`;
}

const exe = (name, platform = process.platform) => (platform === 'win32' ? `${name}.exe` : name);

export function runtimeBase(env = process.env) {
  const base = String(env.QIAO_RUNTIME_BASE_URL ?? '').trim().replace(/\/+$/, '');
  return base || null;
}

export function binDir(env = process.env) {
  return join(videoDataDir(env), 'bin');
}

async function fetchText(url, fetchImpl, signal) {
  const res = await fetchImpl(url, { signal, redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status}：${url}`);
  return res.text();
}

const mb = (n) => Math.round(n / 1024 / 1024);

/** 这次调用要不要先下载组件（进度卡据此显示"准备视频组件"、并按要下的东西分配进度）。 */
export function pendingDownloads({ env = process.env, link = false } = {}) {
  if (!runtimeBase(env)) return { ffmpeg: false, ytdlp: false };
  const dir = join(binDir(env), `ffmpeg-${FFMPEG_PACK}`);
  return {
    ffmpeg: !(existsSync(join(dir, exe('ffmpeg'))) && existsSync(join(dir, exe('ffprobe')))),
    ytdlp: link && !existsSync(join(binDir(env), exe('yt-dlp'))),
  };
}

/* ------------------------------------------------------------------ ffmpeg */

let ffmpegReady = null;

/**
 * 确保 ffmpeg / ffprobe 可用，并让全插件的默认路径指向它们。
 * 有 Qiao 的下载地址就用钉死版本（没有就下载，阻塞这一次调用：没有 ffmpeg 什么都做不了）；
 * 没有下载地址就用本机能找到的。
 *
 * @returns {Promise<{ffmpeg:string, ffprobe:string, source:'qiao'|'system'}>}
 */
export function ensureFfmpeg({ env = process.env, fetchImpl = fetch, signal, onProgress } = {}) {
  ffmpegReady ??= (async () => {
    const base = runtimeBase(env);
    const dir = join(binDir(env), `ffmpeg-${FFMPEG_PACK}`);
    const target = { ffmpeg: join(dir, exe('ffmpeg')), ffprobe: join(dir, exe('ffprobe')) };
    if (existsSync(target.ffmpeg) && existsSync(target.ffprobe)) {
      useMediaBinaries(target);
      return { ...target, source: 'qiao' };
    }
    if (!base) {
      const system = {
        ffmpeg: resolveMediaBinary('ffmpeg', { env }) || 'ffmpeg',
        ffprobe: resolveMediaBinary('ffprobe', { env }) || 'ffprobe',
      };
      useMediaBinaries(system);
      return { ...system, source: 'system' };
    }
    const rel = `${base}/video-tools-v${FFMPEG_PACK}`;
    const sums = parseSums(await fetchText(`${rel}/SHA256SUMS`, fetchImpl, signal));
    for (const name of ['ffprobe', 'ffmpeg']) {
      const asset = `${name}-${osArch()}.gz`;
      const sha256 = sums.get(asset);
      if (!sha256) throw new Error(`视频组件 ${FFMPEG_PACK} 没有 ${osArch()} 的 ${name}`);
      await downloadVerified({
        urls: [`${rel}/${asset}`], dest: target[name], sha256, gunzip: true, mode: 0o755,
        signal, fetchImpl, onProgress: (p) => onProgress?.({ name, ...p }),
      });
    }
    useMediaBinaries(target);
    return { ...target, source: 'qiao' };
  })();
  // 失败了下次调用重试（网络抖一下不该让整次 Qiao 运行都没有视频）
  ffmpegReady.catch(() => { ffmpegReady = null; });
  return ffmpegReady;
}

/* ------------------------------------------------------------------ yt-dlp */

let ytdlpReady = null;

async function ytdlpLatest(base, fetchImpl, signal) {
  const rel = `${base}/${YTDLP_TAG}`;
  const [version, sumsText] = await Promise.all([
    fetchText(`${rel}/VERSION`, fetchImpl, signal),
    fetchText(`${rel}/SHA256SUMS`, fetchImpl, signal),
  ]);
  return { rel, version: version.trim(), sums: parseSums(sumsText) };
}

/** yt-dlp_macos 是 universal 的，一份管两种 Mac；Windows 分 x64 和 arm64 */
export function ytdlpAsset(platform = process.platform, arch = process.arch) {
  return platform === 'darwin' ? 'yt-dlp-darwin.gz' : `yt-dlp-${osArch(platform, arch)}.gz`;
}

async function downloadYtdlp({ rel, version, sums }, dest, { fetchImpl, signal, run, onProgress }) {
  const asset = ytdlpAsset();
  const sha256 = sums.get(asset);
  if (!sha256) throw new Error(`yt-dlp ${version} 没有 ${osArch()} 版`);
  // 先下到旁边、试跑通过再换上：后台更新时新版跑不起来，不能把能用的旧版覆盖掉
  const fresh = `${dest}.new`;
  await downloadVerified({ urls: [`${rel}/${asset}`], dest: fresh, sha256, gunzip: true, mode: 0o755, signal, fetchImpl, onProgress });
  // 第一次启动最慢（解压 + 系统扫描），在这里等掉，别让后面的调用超时
  try {
    await ytdlpVersion(fresh, run ? { run } : {});
  } catch (error) {
    await rm(fresh, { force: true }).catch(() => {});
    throw error;
  }
  await rename(fresh, dest);
  await writeFile(`${dest}.version`, `${version}\n`);
}

/** macOS 目录版（onedir）：装好后直接跑，不像单文件版每次启动都要解压（Mac 上一次 10–20 秒，2026-11-05） */
export const YTDLP_DIR_ASSET = 'yt-dlp-darwin-dir.tar.gz';
const YTDLP_DIR_EXE = 'yt-dlp_macos';

/** 下载目录版、解到旁边、试跑通过再换上（和单文件版一样：新版跑不起来不覆盖能用的旧版） */
async function installYtdlpDir({ rel, version, sums }, root, { fetchImpl, signal, run, onProgress }) {
  const sha256 = sums.get(YTDLP_DIR_ASSET);
  if (!sha256) throw new Error(`yt-dlp ${version} 没有 macOS 目录版`);
  const archive = `${root}.tar.gz`;
  const fresh = `${root}.new`;
  await downloadVerified({ urls: [`${rel}/${YTDLP_DIR_ASSET}`], dest: archive, sha256, signal, fetchImpl, onProgress });
  try {
    await rm(fresh, { recursive: true, force: true });
    await extractTarGz(createReadStream(archive), fresh);
    await ytdlpVersion(join(fresh, YTDLP_DIR_EXE), run ? { run } : {});
  } catch (error) {
    await rm(fresh, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    await rm(archive, { force: true }).catch(() => {});
  }
  await rm(root, { recursive: true, force: true });
  await rename(fresh, root);
  await writeFile(`${root}.version`, `${version}\n`);
}

let ytdlpBackground = null;
/** 后台做一件 yt-dlp 的事（换目录版、更新）；同一时间只做一件，失败就算了，下次再来 */
function inBackground(job) {
  if (ytdlpBackground) return;
  ytdlpBackground = job().catch(() => {}).finally(() => { ytdlpBackground = null; });
}

/**
 * 确保有 yt-dlp。没有就下载（阻塞：贴链接离不开它）；有了每天最多查一次新版本，
 * 有新版本就在后台换掉，这次先用旧的。没有 Qiao 的下载地址就交给 ytdlp.js 自己找（PATH 等）。
 *
 * macOS 用目录版（release 里有的话）。已经装了单文件版的，这次照用，后台换成目录版，下次就快了。
 *
 * @returns {Promise<string|null>}  yt-dlp 路径；null = 交给 discoverYtdlp 按上游顺序找
 */
export function ensureYtdlp({ env = process.env, fetchImpl = fetch, signal, run, onProgress, platform = process.platform } = {}) {
  ytdlpReady ??= (async () => {
    const base = runtimeBase(env);
    if (!base) return null;
    const bin = binDir(env);
    const dest = join(bin, exe('yt-dlp', platform));
    const dirRoot = join(bin, 'yt-dlp-dir');
    const dirExe = join(dirRoot, YTDLP_DIR_EXE);
    const wantDir = platform === 'darwin';
    const checkedFile = join(bin, 'yt-dlp.checked');
    const checkedAt = Number(await readFile(checkedFile, 'utf8').catch(() => '0')) || 0;
    const due = Date.now() - checkedAt > YTDLP_CHECK_MS;

    // 已经有目录版：直接用，到点了后台查新版本
    if (wantDir && existsSync(dirExe)) {
      useYtdlpPath(dirExe);
      if (due) {
        inBackground(async () => {
          await writeFile(checkedFile, String(Date.now()));
          const latest = await ytdlpLatest(base, fetchImpl);
          const have = (await readFile(`${dirRoot}.version`, 'utf8').catch(() => '')).trim();
          if (latest.version && latest.version !== have && latest.sums.has(YTDLP_DIR_ASSET)) {
            await installYtdlpDir(latest, dirRoot, { fetchImpl, run });
          }
        });
      }
      return dirExe;
    }

    if (!existsSync(dest)) {
      const latest = await ytdlpLatest(base, fetchImpl, signal);
      if (wantDir && latest.sums.has(YTDLP_DIR_ASSET)) {
        await installYtdlpDir(latest, dirRoot, { fetchImpl, signal, run, onProgress });
        await writeFile(checkedFile, String(Date.now()));
        useYtdlpPath(dirExe);
        return dirExe;
      }
      await downloadYtdlp(latest, dest, { fetchImpl, signal, run, onProgress });
      await writeFile(checkedFile, String(Date.now()));
      useYtdlpPath(dest);
      return dest;
    }

    // 有单文件版：这次照用；Mac 上后台换成目录版，其余平台到点了后台更新
    useYtdlpPath(dest);
    if (wantDir) {
      inBackground(async () => {
        const latest = await ytdlpLatest(base, fetchImpl);
        if (!latest.sums.has(YTDLP_DIR_ASSET)) return;
        await installYtdlpDir(latest, dirRoot, { fetchImpl, run });
        await writeFile(checkedFile, String(Date.now()));
        useYtdlpPath(dirExe);
        await rm(dest, { force: true }).catch(() => {});
        await rm(`${dest}.version`, { force: true }).catch(() => {});
      });
    } else if (due) {
      inBackground(async () => {
        await writeFile(checkedFile, String(Date.now()));
        const latest = await ytdlpLatest(base, fetchImpl);
        const have = (await readFile(`${dest}.version`, 'utf8').catch(() => '')).trim();
        if (latest.version && latest.version !== have) await downloadYtdlp(latest, dest, { fetchImpl, run });
      });
    }
    return dest;
  })();
  ytdlpReady.catch(() => { ytdlpReady = null; });
  return ytdlpReady;
}

/** 测试用：等后台的 yt-dlp 任务做完 */
export function __ytdlpBackground() {
  return ytdlpBackground ?? Promise.resolve();
}

/** 状态（清单 / 排错用） */
export async function mediaToolsStatus(env = process.env) {
  const dir = join(binDir(env), `ffmpeg-${FFMPEG_PACK}`);
  const size = async (p) => (await stat(p).catch(() => null))?.size ?? 0;
  return {
    base: runtimeBase(env),
    ffmpegMb: mb(await size(join(dir, exe('ffmpeg')))),
    ytdlp: existsSync(join(binDir(env), exe('yt-dlp'))) || existsSync(join(binDir(env), 'yt-dlp-dir', YTDLP_DIR_EXE)),
  };
}

/** 测试用：清掉进程内记住的结果。 */
export function __resetMediaTools() {
  ffmpegReady = null;
  ytdlpReady = null;
}
