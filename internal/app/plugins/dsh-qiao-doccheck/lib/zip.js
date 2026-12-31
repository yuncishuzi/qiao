/**
 * 读 .docx / .pptx 用的最小 ZIP 读取：只认中央目录、存储（0）和 deflate（8）两种压缩，只用 Node 标准库。
 * Office 文件就是这两种；别的压缩方式、加密、ZIP64 一律当作「打不开」，由调用方报出来。
 */
import { inflateRawSync } from "node:zlib";

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
/**
 * 解压的上限：防压缩炸弹。几十 KB 的文件能解出几十 MB 的 XML，解析成节点树要占上 GB 内存（V8 内存不够时整个进程直接退出，
 * 接不住），也会把宿主卡上好几秒。单个条目、整个文件各有一个上限；正常的 document.xml、幻灯片远小于这两个数。
 */
export const MAX_ENTRY = 8 * 1024 * 1024;
export const MAX_TOTAL = 32 * 1024 * 1024;

/** 超过解压上限：不是坏文件，调用方按「太大、不查」处理，不报给模型。 */
export class ZipTooLargeError extends Error {
  constructor(message) {
    super(message);
    this.name = "ZipTooLargeError";
    this.code = "zip/too-large";
  }
}

function findEocd(buf) {
  const min = Math.max(0, buf.length - 0xffff - 22);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD) return i;
  }
  return -1;
}

/**
 * 打开一个 ZIP。
 * @param buf - 整个文件。
 * @param limits - { maxEntry, maxTotal }：单个条目、整个文件最多解压多少字节（默认 MAX_ENTRY / MAX_TOTAL）。
 * @returns { names, has(name), text(name), size(name) }；不是能读的 ZIP 时抛错，超过解压上限时抛 ZipTooLargeError。
 */
export function openZip(buf, { maxEntry = MAX_ENTRY, maxTotal = MAX_TOTAL } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error("not a zip file");
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  const dirSize = buf.readUInt32LE(eocd + 12);
  const dirOffset = buf.readUInt32LE(eocd + 16);
  if (dirOffset === 0xffffffff || count === 0xffff) throw new Error("zip64 is not supported");
  if (dirOffset + dirSize > buf.length) throw new Error("truncated zip");
  const entries = new Map();
  let p = dirOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL) throw new Error("broken zip directory");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    entries.set(name, { flags, method, compressed, size, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  const cache = new Map();
  let total = 0;
  const read = (name) => {
    const entry = entries.get(name);
    if (entry === undefined) return undefined;
    if (cache.has(name)) return cache.get(name);
    if ((entry.flags & 1) !== 0) throw new Error(`${name} is encrypted`);
    if (entry.local + 30 > buf.length || buf.readUInt32LE(entry.local) !== LOCAL) throw new Error(`broken zip entry ${name}`);
    const start = entry.local + 30 + buf.readUInt16LE(entry.local + 26) + buf.readUInt16LE(entry.local + 28);
    const raw = buf.subarray(start, start + entry.compressed);
    if (raw.length !== entry.compressed) throw new Error(`truncated zip entry ${name}`);
    if (entry.method !== 0 && entry.method !== 8) throw new Error(`unsupported compression in ${name}`);
    // 先按目录里写的大小拦，再给解压本身设上限（目录里的大小可以是假的）。
    const room = Math.min(maxEntry, maxTotal - total);
    if (entry.size > room) throw new ZipTooLargeError(`${name} is too large to check`);
    let data;
    if (entry.method === 0) data = raw;
    else {
      try {
        data = inflateRawSync(raw, { maxOutputLength: Math.max(1, room) });
      } catch (error) {
        if (error?.code === "ERR_BUFFER_TOO_LARGE" || error instanceof RangeError) throw new ZipTooLargeError(`${name} is too large to check`);
        throw error;
      }
    }
    if (data.length !== entry.size) throw new Error(`broken zip entry ${name}`);
    total += data.length;
    cache.set(name, data);
    return data;
  };
  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name),
    size: (name) => entries.get(name)?.size,
    data: read,
    text: (name) => read(name)?.toString("utf8"),
  };
}
