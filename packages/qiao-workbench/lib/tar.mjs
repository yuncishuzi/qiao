// 生成 tar（依赖包用；压缩见 lib/compress.mjs）：自己写 ustar，不用系统 tar（macOS 的 bsdtar 会写 pax 扩展头、AppleDouble 文件和扩展属性）。
// 路径超过 ustar 能放的（name 100 + prefix 155）时加一个 pax 扩展头（type 'x'，只放 path）。不收符号链接。
// 客户端 dsh-qiao-workbench/lib/untar.js 认这两种。
const BLOCK = 512;

function octal(value, width) {
  return `${value.toString(8).padStart(width - 1, "0")}\0`;
}

function header({ name, prefix = "", mode, size, type, mtime = 0 }) {
  const h = Buffer.alloc(BLOCK);
  h.write(name, 0, 100, "utf8");
  h.write(octal(mode, 8), 100, 8, "ascii");
  h.write(octal(0, 8), 108, 8, "ascii");
  h.write(octal(0, 8), 116, 8, "ascii");
  h.write(octal(size, 12), 124, 12, "ascii");
  h.write(octal(mtime, 12), 136, 12, "ascii");
  h.fill(0x20, 148, 156);
  h.write(type, 156, 1, "ascii");
  h.write("ustar\0", 257, 6, "ascii");
  h.write("00", 263, 2, "ascii");
  h.write(prefix, 345, 155, "utf8");
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return h;
}

/** 能放进 ustar 的 name/prefix；放不下回 null。 */
function split(path) {
  if (Buffer.byteLength(path) <= 100) return { name: path, prefix: "" };
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) {
    const prefix = parts.slice(0, i).join("/");
    const name = parts.slice(i).join("/");
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { name, prefix };
  }
  return null;
}

const pad = (n) => Buffer.alloc((BLOCK - (n % BLOCK)) % BLOCK);

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (Buffer.byteLength(`${len}${body}`) !== len) len = Buffer.byteLength(`${len}${body}`);
  return `${len}${body}`;
}

/**
 * @param entries - [{ path, mode, content: Buffer }]（只有普通文件；目录由路径隐含），按 path 排序后写，内容确定。
 * @returns tar 的 Buffer（没压缩）。
 */
export function createTar(entries) {
  const chunks = [];
  for (const e of [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    if (e.path.startsWith("/") || e.path.split("/").some((p) => p === "" || p === "." || p === "..")) throw new Error(`路径不安全：${e.path}`);
    const fit = split(e.path);
    if (fit === null) {
      const pax = Buffer.from(paxRecord("path", e.path), "utf8");
      chunks.push(header({ name: "PaxHeader", mode: 0o644, size: pax.length, type: "x" }), pax, pad(pax.length));
    }
    const { name, prefix } = fit ?? { name: e.path.slice(-100).replace(/^[^/]*\//, "") || "x", prefix: "" };
    chunks.push(header({ name, prefix, mode: e.mode & 0o777, size: e.content.length, type: "0" }), e.content, pad(e.content.length));
  }
  chunks.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(chunks);
}
