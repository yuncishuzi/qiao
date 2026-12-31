// 依赖包的压缩（用户 12-10：用压缩率最高的格式）。量过的（tar 241 / 203 / 278 MB）：
//   gzip-9 78 / 95 / 121 MB，brotli-11 53 / 65 / 85，zstd-22 长窗口 49 / 68 / 88，xz -9e 46 / 61 / 82。
// 主文件用 xz（客户端 dsh-qiao-workbench 用 xz-embedded 的 WebAssembly 解码器解，241 MB 约 2.3 秒）；
// 另出一份 zstd 作后备（Node 自带解码器，WebAssembly 解码器加载不了时用）。
// xz 用 Python 自带的 lzma 压（Node 没有 xz 编码器；各平台的 Python 3 都带 lzma，不用另装 xz）。
import { spawnSync } from "node:child_process";
import { constants, zstdCompressSync } from "node:zlib";

/** xz -9e，校验用 CRC32（xz-embedded 一定支持）。 */
export function compressXz(buf) {
  const py = "import lzma,sys; sys.stdout.buffer.write(lzma.compress(sys.stdin.buffer.read(), format=lzma.FORMAT_XZ, check=lzma.CHECK_CRC32, preset=9 | lzma.PRESET_EXTREME))";
  const out = spawnSync(process.env.PYTHON ?? "python3", ["-c", py], { input: buf, maxBuffer: 2 * 1024 * 1024 * 1024 });
  if (out.status !== 0) throw new Error(`xz 压缩失败（要 python3 带 lzma 模块）：${out.stderr?.toString() ?? out.error?.message}`);
  return out.stdout;
}

/** zstd 22 级、长窗口（windowLog 27：解的时候 windowLogMax 要 ≥ 27）。 */
export function compressZstd(buf) {
  return zstdCompressSync(buf, { params: { [constants.ZSTD_c_compressionLevel]: 22, [constants.ZSTD_c_windowLog]: 27, [constants.ZSTD_c_enableLongDistanceMatching]: 1 } });
}

/** 两种都出：`{ xz, zstd }`（Buffer）。 */
export function compressBoth(tar) {
  return { xz: compressXz(tar), zstd: compressZstd(tar) };
}
