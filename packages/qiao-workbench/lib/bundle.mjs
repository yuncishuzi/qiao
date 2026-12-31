// 工作台包：规范化、哈希、签名、验签（设计稿 knowledge-base docs/superpowers/specs/2026-12-10-qiao-workbench-cloud-design.md §3、§6）。
// 客户端（qiao dsh-qiao-workbench/lib/trust.js）和 kb 用同样的规则验：改这里要三边一起改，test/bundle.test.mjs 的向量要一致。
//
// 包：{ format: 1, manifest, files: [{ path, mode, sha256, content(base64) }] }，files 按 path 排序。
// 摘要：sha256(stableStringify(包))。签名：ed25519(摘要的 32 字节)，base64。
import { createHash, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";

export const FORMAT = 1;
export const MAX_FILES = 200;
export const MAX_BYTES = 5 * 1024 * 1024;

/** 键排序、无空白的 JSON：同样的内容永远同样的字节。 */
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const sha256 = (data) => createHash("sha256").update(data).digest();

// 路径每一段：只收这些字符，不以 . 结尾，不是 Windows 保留名；大小写不同算重复。和 kb src/services/workbenches.ts、客户端 trust.js 一致。
const SEGMENT_RE = /^[A-Za-z0-9._@+-]+$/;
const RESERVED_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const FILE_KEYS = ["content", "mode", "path", "sha256"];
export function safeBundlePath(path) {
  if (typeof path !== "string" || path === "" || path.length > 300) return false;
  return path.split("/").every((seg) => SEGMENT_RE.test(seg) && seg !== "." && seg !== ".." && !seg.endsWith(".") && !RESERVED_RE.test(seg));
}
const canonicalBase64 = (text) => typeof text === "string" && text.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(text) && Buffer.from(text, "base64").toString("base64") === text;

/** 一个工作台目录 → 包（不含点开头的文件、node_modules）。 */
export function packDir(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, "workbench.json"), "utf8"));
  const files = [];
  const walk = (at) => {
    for (const name of readdirSync(at).sort()) {
      if (name.startsWith(".") || name === "node_modules") continue;
      const full = join(at, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) {
        const content = readFileSync(full);
        files.push({ path: relative(dir, full).split(sep).join(posix.sep), mode: st.mode & 0o111 ? 0o755 : 0o644, sha256: sha256(content).toString("hex"), content: content.toString("base64") });
      }
    }
  };
  walk(dir);
  return makeBundle(manifest, files);
}

export function makeBundle(manifest, files) {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { format: FORMAT, manifest, files: sorted };
}

/** 包的摘要（32 字节）。 */
export function digestOf(bundle) {
  return sha256(Buffer.from(stableStringify(bundle), "utf8"));
}

/** 检查包的结构：路径安全、文件数和大小、每个文件的 sha256 对得上内容。回问题列表（空 = 没问题）。 */
export function checkBundle(bundle) {
  const problems = [];
  if (bundle?.format !== FORMAT) problems.push(`format 不是 ${FORMAT}`);
  if (!bundle?.manifest || typeof bundle.manifest.id !== "string" || typeof bundle.manifest.version !== "string") problems.push("manifest 缺 id 或 version");
  const files = Array.isArray(bundle?.files) ? bundle.files : [];
  if (files.length === 0 || files.length > MAX_FILES) problems.push(`文件数要在 1–${MAX_FILES}`);
  let total = 0;
  const seen = new Set();
  for (const f of files) {
    const extra = Object.keys(f ?? {}).filter((k) => !FILE_KEYS.includes(k));
    if (extra.length > 0) problems.push(`文件条目里有多余的键：${extra.join(", ")}`);
    if (!safeBundlePath(f?.path)) {
      problems.push(`路径不安全：${String(f?.path)}`);
      continue;
    }
    if (seen.has(f.path.toLowerCase())) problems.push(`路径重复：${f.path}`);
    seen.add(f.path.toLowerCase());
    if (f.mode !== 0o644 && f.mode !== 0o755) problems.push(`mode 只能是 644 或 755：${f.path}`);
    if (!canonicalBase64(f.content)) {
      problems.push(`content 不是 base64：${f.path}`);
      continue;
    }
    const content = Buffer.from(f.content, "base64");
    total += content.length;
    if (sha256(content).toString("hex") !== f.sha256) problems.push(`sha256 对不上：${f.path}`);
  }
  if (total > MAX_BYTES) problems.push(`总大小超过 ${MAX_BYTES} 字节`);
  if (!seen.has("workbench.json")) problems.push("没有 workbench.json");
  return problems;
}

/** 用私钥（PKCS8 DER 的 base64，或 PEM）签。 */
export function signBundle(bundle, privateKey) {
  const key = typeof privateKey === "string" && !privateKey.includes("-----BEGIN") ? createPrivateKey({ key: Buffer.from(privateKey, "base64"), format: "der", type: "pkcs8" }) : createPrivateKey(privateKey);
  return edSign(null, digestOf(bundle), key).toString("base64");
}

/** 用公钥（SPKI DER 的 base64）验；任意一把对上就行（换钥匙时新旧并存）。 */
export function verifyBundle(bundle, signature, publicKeys) {
  const digest = digestOf(bundle);
  const sig = Buffer.from(String(signature ?? ""), "base64");
  return publicKeys.some((pub) => {
    try {
      return edVerify(null, digest, createPublicKey({ key: Buffer.from(pub, "base64"), format: "der", type: "spki" }), sig);
    } catch {
      return false;
    }
  });
}
