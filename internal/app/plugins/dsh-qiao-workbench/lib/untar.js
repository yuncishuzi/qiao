/**
 * 解工作台依赖包（.tar.xz，后备 .tar.zst；老的 .tar.gz 也认）。包由 qiao-workbench 仓库的 lib/tar.mjs 生成：
 * ustar，路径太长时前面一个 pax 扩展头（type 'x'，path）。xz 用 vendor/xz-decompress.cjs（xz-embedded 的 WebAssembly），
 * zstd、gzip 用 Node 自带的。
 * 只解普通文件和目录；符号链接、硬链接、设备文件和跑出目标目录的路径一律拒绝（包是验过 sha256 的，这里再防一道）。
 * 只用 Node 标准库。
 */
import { createReadStream, createWriteStream } from "node:fs";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { chmod, mkdir } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { constants, createGunzip, createZstdDecompress } from "node:zlib";

const require = createRequire(import.meta.url);

/** 压缩格式 → 解出来的流。xz 的解码器第一次用时才加载（加载不了时抛错，安装器改用 zstd 后备）。 */
export function decompressed(file, format) {
  if (format === "xz") {
    const { XzReadableStream } = require("../vendor/xz-decompress.cjs");
    return Readable.fromWeb(new XzReadableStream(Readable.toWeb(createReadStream(file))));
  }
  if (format === "zstd") return createReadStream(file).pipe(createZstdDecompress({ params: { [constants.ZSTD_d_windowLogMax]: 31 } }));
  if (format === "gzip" || format === undefined) return createReadStream(file).pipe(createGunzip());
  throw new Error(`不认识的压缩格式 ${format}`);
}

const BLOCK = 512;

const field = (buf, at, len) => {
  const end = buf.indexOf(0, at);
  return buf.toString("utf8", at, end === -1 || end > at + len ? at + len : end);
};
const octal = (buf, at, len) => {
  const text = field(buf, at, len).trim();
  return text === "" ? 0 : parseInt(text, 8);
};

/** 包里的路径 → 目标目录下的绝对路径；不安全就抛错。 */
export function safeTarget(root, name) {
  const clean = name.replace(/\/+$/, "");
  if (clean === "" || isAbsolute(clean) || clean.includes("\\") || clean.split("/").some((p) => p === ".." || p === "")) throw new Error(`压缩包里的路径不安全：${name}`);
  const target = resolve(root, clean);
  const rel = relative(resolve(root), target);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`压缩包里的路径跑出了目标目录：${name}`);
  return target;
}

/** pax 扩展头里的记录（"<长度> key=value\n"…）。 */
export function parsePax(text) {
  const out = {};
  let at = 0;
  while (at < text.length) {
    const space = text.indexOf(" ", at);
    if (space === -1) break;
    const len = parseInt(text.slice(at, space), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = Buffer.from(text.slice(at)).subarray(0, len).toString("utf8");
    const body = record.slice(record.indexOf(" ") + 1).replace(/\n$/, "");
    const eq = body.indexOf("=");
    if (eq > 0) out[body.slice(0, eq)] = body.slice(eq + 1);
    at += Buffer.byteLength(record) === len ? record.length : len;
  }
  return out;
}

/**
 * 解压缩包到 root。
 * @param format - "xz" | "zstd" | "gzip"（默认 gzip）。
 * @returns `{ files, dirs, bytes }`。
 */
export async function extractTar(file, root, { format, onEntry } = {}) {
  await mkdir(root, { recursive: true });
  let buf = Buffer.alloc(0);
  let current = null;
  let skip = 0;
  let ended = false;
  let paxPath = null;
  let collecting = null; // { remaining, parts } 收 pax 扩展头的内容
  let files = 0;
  let dirs = 0;
  let bytes = 0;
  const write = (out, chunk) => new Promise((ok, fail) => out.write(chunk, (e) => (e ? fail(e) : ok())));
  const close = (out) => new Promise((ok, fail) => out.end((e) => (e ? fail(e) : ok())));

  for await (const chunk of decompressed(file, format)) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (ended) {
        buf = Buffer.alloc(0);
        break;
      }
      if (skip > 0) {
        const n = Math.min(skip, buf.length);
        buf = buf.subarray(n);
        skip -= n;
        if (skip > 0) break;
      }
      if (collecting) {
        const n = Math.min(collecting.remaining, buf.length);
        collecting.parts.push(buf.subarray(0, n));
        buf = buf.subarray(n);
        collecting.remaining -= n;
        if (collecting.remaining > 0) break;
        paxPath = parsePax(Buffer.concat(collecting.parts).toString("utf8")).path ?? null;
        skip = collecting.padding;
        collecting = null;
        continue;
      }
      if (current) {
        const n = Math.min(current.remaining, buf.length);
        if (n > 0) await write(current.out, buf.subarray(0, n));
        buf = buf.subarray(n);
        current.remaining -= n;
        if (current.remaining > 0) break;
        await close(current.out);
        await chmod(current.target, current.mode & 0o755);
        skip = current.padding;
        current = null;
        continue;
      }
      if (buf.length < BLOCK) break;
      const header = buf.subarray(0, BLOCK);
      buf = buf.subarray(BLOCK);
      if (header.every((b) => b === 0)) {
        ended = true;
        continue;
      }
      if (!field(header, 257, 6).startsWith("ustar")) throw new Error("不是 ustar 格式的 tar");
      const type = String.fromCharCode(header[156] || 48);
      const size = octal(header, 124, 12);
      const padding = (BLOCK - (size % BLOCK)) % BLOCK;
      if (type === "x") {
        collecting = { remaining: size, parts: [], padding };
        if (size === 0) {
          collecting = null;
          skip = padding;
        }
        continue;
      }
      if (type === "g") {
        skip = size + padding;
        continue;
      }
      const prefix = field(header, 345, 155);
      const name = paxPath ?? (prefix ? `${prefix}/` : "") + field(header, 0, 100);
      paxPath = null;
      const mode = octal(header, 100, 8) || 0o644;
      const target = safeTarget(root, name);
      if (type === "5") {
        await mkdir(target, { recursive: true });
        dirs += 1;
      } else if (type === "0" || type === "\0") {
        await mkdir(dirname(target), { recursive: true });
        const out = createWriteStream(target, { mode: 0o600 });
        current = { out, remaining: size, padding, target, mode };
        files += 1;
        bytes += size;
        onEntry?.({ name, size });
        if (size === 0) {
          await close(out);
          await chmod(target, mode & 0o755);
          current = null;
        }
      } else {
        throw new Error(`压缩包里有不收的条目（类型 ${JSON.stringify(type)}）：${name}`);
      }
    }
  }
  if (current || collecting) throw new Error("压缩包不完整");
  if (!ended) throw new Error("压缩包不完整（没有结尾）");
  return { files, dirs, bytes };
}


/** 老名字（gzip）。 */
export const extractTarGz = (file, root, options = {}) => extractTar(file, root, { ...options, format: "gzip" });
