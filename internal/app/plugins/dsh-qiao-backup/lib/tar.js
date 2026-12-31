/**
 * 备份文件的打包格式：gzip 压缩的 tar（POSIX ustar + PAX 扩展头）。只用到普通文件和目录两种条目。
 * 名字超过 ustar 的 100 字节、含非 ASCII 字符（中文文件名）或文件超过 8 GiB 时，前面加一个 PAX 头写全名和大小。
 * 读写都在这里，备份和恢复两头用同一套规则，不依赖系统的 tar。
 */
import { createReadStream } from "node:fs";

const BLOCK = 512;
const ZERO = Buffer.alloc(BLOCK);
const USTAR_NAME = 100;
const MAX_OCTAL_SIZE = 0o77777777777;

function octal(value, width) {
  return value.toString(8).padStart(width - 1, "0") + "\0";
}

function header({ name, size, type, mtime, mode }) {
  const block = Buffer.alloc(BLOCK);
  block.write(name, 0, USTAR_NAME, "utf8");
  block.write(octal(mode, 8), 100, 8, "ascii");
  block.write(octal(0, 8), 108, 8, "ascii");
  block.write(octal(0, 8), 116, 8, "ascii");
  block.write(octal(Math.min(size, MAX_OCTAL_SIZE), 12), 124, 12, "ascii");
  block.write(octal(Math.floor(mtime / 1000), 12), 136, 12, "ascii");
  block.fill(" ", 148, 156);
  block.write(type, 156, 1, "ascii");
  block.write("ustar\0", 257, 6, "ascii");
  block.write("00", 263, 2, "ascii");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(octal(sum, 7) + " ", 148, 8, "ascii");
  return block;
}

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  // 记录长度按字节算，包含长度数字本身：先按不含它算，位数变了再补一位。
  const bytes = Buffer.byteLength(body);
  let length = bytes + String(bytes).length;
  if (String(length).length !== String(bytes).length) length = bytes + String(length).length;
  return `${length}${body}`;
}

function needsPax(name, size) {
  return Buffer.byteLength(name) >= USTAR_NAME || !/^[\x20-\x7e]*$/.test(name) || size > MAX_OCTAL_SIZE;
}

function padding(size) {
  const rest = size % BLOCK;
  return rest === 0 ? null : Buffer.alloc(BLOCK - rest);
}

/**
 * 往一个可写流（通常是 gzip）里写 tar。每个方法等写入被接受（背压）后才返回。
 * @param out - 可写流。
 */
export function createTarWriter(out) {
  const write = (chunk) => new Promise((resolve, reject) => {
    if (out.write(chunk)) return resolve();
    const onDrain = () => {
      out.off("error", onError);
      resolve();
    };
    const onError = (error) => {
      out.off("drain", onDrain);
      reject(error);
    };
    out.once("drain", onDrain);
    out.once("error", onError);
  });
  const writeHeader = async (entry) => {
    if (needsPax(entry.name, entry.size)) {
      const records = paxRecord("path", entry.name) + (entry.size > MAX_OCTAL_SIZE ? paxRecord("size", String(entry.size)) : "");
      const body = Buffer.from(records, "utf8");
      await write(header({ name: "PaxHeader", size: body.length, type: "x", mtime: entry.mtime, mode: 0o644 }));
      await write(body);
      const pad = padding(body.length);
      if (pad) await write(pad);
      // ustar 头里放一个截短的 ASCII 名字，读的一方以 PAX 里的为准。
      entry = { ...entry, name: entry.name.replace(/[^\x20-\x7e]/g, "_").slice(-99) };
    }
    await write(header(entry));
  };
  return {
    /** 一个目录条目（`name` 以 / 结尾）。 */
    async directory(name, mtime = Date.now()) {
      await writeHeader({ name: name.endsWith("/") ? name : `${name}/`, size: 0, type: "5", mtime, mode: 0o755 });
    },
    /** 内存里的一段内容。 */
    async buffer(name, data, mtime = Date.now()) {
      await writeHeader({ name, size: data.length, type: "0", mtime, mode: 0o644 });
      await write(data);
      const pad = padding(data.length);
      if (pad) await write(pad);
    },
    /**
     * 磁盘上的一个文件，按 `size` 读：文件在读的时候变长只取前 `size` 字节，变短补零，tar 的结构不会坏。
     */
    async file(name, path, size, mtime = Date.now()) {
      await writeHeader({ name, size, type: "0", mtime, mode: 0o644 });
      let written = 0;
      if (size > 0) {
        for await (const chunk of createReadStream(path, { start: 0, end: size - 1 })) {
          written += chunk.length;
          await write(chunk);
        }
      }
      while (written < size) {
        const fill = Buffer.alloc(Math.min(64 * 1024, size - written));
        written += fill.length;
        await write(fill);
      }
      const pad = padding(size);
      if (pad) await write(pad);
    },
    /** tar 的结尾（两个全零块）。不关闭 `out`。 */
    async finish() {
      await write(ZERO);
      await write(ZERO);
    }
  };
}

function parseOctal(block, start, length) {
  const text = block.toString("ascii", start, start + length).replace(/\0.*$/s, "").trim();
  return text === "" ? 0 : parseInt(text, 8);
}

function parsePax(body) {
  const out = {};
  let at = 0;
  while (at < body.length) {
    const space = body.indexOf(0x20, at);
    if (space < 0) break;
    const length = Number(body.toString("ascii", at, space));
    if (!Number.isInteger(length) || length <= space - at) break;
    const record = body.subarray(space + 1, at + length - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    at += length;
  }
  return out;
}

/**
 * 逐个读出 tar 里的条目。`onEntry({ name, size, type })` 返回一个可写流就把内容写进去（写完会 end），返回 null 就跳过。
 * @param input - tar 数据的异步可迭代（解压后的流）。
 */
export async function readTar(input, onEntry) {
  let buffered = Buffer.alloc(0);
  let state = { kind: "header" };
  let pax = null;
  const take = (n) => {
    const out = buffered.subarray(0, n);
    buffered = buffered.subarray(n);
    return out;
  };
  const writeTo = (sink, chunk) => new Promise((resolve, reject) => {
    if (sink.write(chunk)) return resolve();
    sink.once("drain", resolve);
    sink.once("error", reject);
  });
  const endSink = (sink) => new Promise((resolve, reject) => {
    sink.once("error", reject);
    sink.end(resolve);
  });
  for await (const chunk of input) {
    buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);
    while (true) {
      if (state.kind === "header") {
        if (buffered.length < BLOCK) break;
        const block = take(BLOCK);
        if (block.every((byte) => byte === 0)) continue;
        let name = block.toString("utf8", 0, USTAR_NAME).replace(/\0.*$/s, "");
        const prefix = block.toString("utf8", 345, 500).replace(/\0.*$/s, "");
        if (prefix) name = `${prefix}/${name}`;
        let size = parseOctal(block, 124, 12);
        const type = String.fromCharCode(block[156] || 48);
        if (type === "x") {
          state = { kind: "pax", size, left: size + (size % BLOCK ? BLOCK - size % BLOCK : 0), parts: [] };
          continue;
        }
        if (pax) {
          if (pax.path) name = pax.path;
          if (pax.size) size = Number(pax.size);
          pax = null;
        }
        const sink = type === "0" || type === "\0" || type === "5" ? await onEntry({ name, size, type: type === "5" ? "directory" : "file" }) : null;
        state = { kind: "body", size, left: size, pad: size % BLOCK ? BLOCK - size % BLOCK : 0, sink };
        if (size === 0) {
          if (sink) await endSink(sink);
          state = { kind: "pad", left: 0 };
        }
        continue;
      }
      if (state.kind === "pax") {
        if (buffered.length === 0) break;
        const part = take(Math.min(state.left, buffered.length));
        state.parts.push(part);
        state.left -= part.length;
        if (state.left > 0) break;
        pax = parsePax(Buffer.concat(state.parts).subarray(0, state.size));
        state = { kind: "header" };
        continue;
      }
      if (state.kind === "body") {
        if (buffered.length === 0) break;
        const part = take(Math.min(state.left, buffered.length));
        state.left -= part.length;
        if (state.sink) await writeTo(state.sink, part);
        if (state.left > 0) break;
        if (state.sink) await endSink(state.sink);
        state = { kind: "pad", left: state.pad };
        continue;
      }
      if (state.kind === "pad") {
        const n = Math.min(state.left, buffered.length);
        take(n);
        state.left -= n;
        if (state.left > 0) break;
        state = { kind: "header" };
        continue;
      }
    }
  }
  if (state.kind !== "header" && !(state.kind === "pad" && state.left === 0)) throw new Error("The backup file ends in the middle of an entry.");
}
