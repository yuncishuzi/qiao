/**
 * untar.js — 把 .tar.gz 流式解到一个目录（Node 标准库没有 tar / zip）。
 *
 * 只给 yt-dlp 的 macOS 目录版用：scripts/publish-yt-dlp.sh 用 Python tarfile 以 USTAR 格式重新打包，
 * 只有普通文件和目录。这里只认这两种（还有 USTAR 的 prefix 字段），别的类型直接报错，
 * 绝对路径和带 `..` 的路径拒绝（不让包里的东西写到目录外面）。保留可执行位。
 */

import { createWriteStream } from 'node:fs';
import { chmod, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, sep } from 'node:path';
import { createGunzip } from 'node:zlib';

const BLOCK = 512;

function field(header, start, length) {
  const raw = header.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf8');
}

const octal = (header, start, length) => {
  const text = field(header, start, length).trim();
  return text ? parseInt(text, 8) : 0;
};

function safeTarget(root, name) {
  const clean = normalize(name).replace(/[\\/]+$/, '');
  if (!clean || clean === '.' || isAbsolute(clean) || clean.split(/[\\/]/).includes('..')) {
    throw new Error(`压缩包里有不安全的路径：${name}`);
  }
  const target = join(root, clean);
  if (target !== root && !target.startsWith(root + sep)) throw new Error(`压缩包里有不安全的路径：${name}`);
  return target;
}

/**
 * @param {import('node:stream').Readable} input  .tar.gz 的字节流
 * @param {string} root  解到哪（要先存在或可创建）
 * @returns {Promise<{files:number, dirs:number}>}
 */
export async function extractTarGz(input, root) {
  await mkdir(root, { recursive: true });
  let buf = Buffer.alloc(0);
  let current = null;          // { out, remaining, padding, target, mode }
  let skip = 0;                // 文件内容之后的填充字节
  let ended = false;
  let files = 0;
  let dirs = 0;

  const writeChunk = (out, chunk) => new Promise((resolve, reject) => {
    out.write(chunk, (error) => (error ? reject(error) : resolve()));
  });
  const closeFile = (f) => new Promise((resolve, reject) => {
    f.out.end((error) => (error ? reject(error) : resolve()));
  });

  for await (const chunk of input.pipe(createGunzip())) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (ended) { buf = Buffer.alloc(0); break; }
      if (skip > 0) {
        const n = Math.min(skip, buf.length);
        buf = buf.subarray(n);
        skip -= n;
        if (skip > 0) break;
      }
      if (current) {
        const n = Math.min(current.remaining, buf.length);
        if (n > 0) await writeChunk(current.out, buf.subarray(0, n));
        buf = buf.subarray(n);
        current.remaining -= n;
        if (current.remaining > 0) break;
        await closeFile(current);
        await chmod(current.target, current.mode & 0o777);
        skip = current.padding;
        current = null;
        continue;
      }
      if (buf.length < BLOCK) break;
      const header = buf.subarray(0, BLOCK);
      buf = buf.subarray(BLOCK);
      if (header.every((b) => b === 0)) { ended = true; continue; }
      if (!field(header, 257, 6).startsWith('ustar')) throw new Error('不是 USTAR 格式的 tar');
      const prefix = field(header, 345, 155);
      const name = (prefix ? `${prefix}/` : '') + field(header, 0, 100);
      const type = String.fromCharCode(header[156] || 48);
      const size = octal(header, 124, 12);
      const mode = octal(header, 100, 8) || 0o644;
      const target = safeTarget(root, name);
      if (type === '5') {
        await mkdir(target, { recursive: true });
        dirs += 1;
      } else if (type === '0') {
        await mkdir(dirname(target), { recursive: true });
        const out = createWriteStream(target, { mode: 0o600 });
        current = { out, remaining: size, padding: (BLOCK - (size % BLOCK)) % BLOCK, target, mode };
        files += 1;
        if (size === 0) {
          await closeFile(current);
          await chmod(target, mode & 0o777);
          current = null;
        }
      } else {
        throw new Error(`压缩包里有不支持的条目类型 ${JSON.stringify(type)}：${name}`);
      }
    }
  }
  if (current) throw new Error('压缩包不完整（文件内容没读完）');
  return { files, dirs };
}
