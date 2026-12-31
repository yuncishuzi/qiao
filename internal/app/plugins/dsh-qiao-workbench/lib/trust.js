/**
 * 云端工作台包的信任（云端设计稿 2026-12-10-qiao-workbench-cloud-design.md §3、§6）。
 *
 * 规则和 qiao-workbench 仓库 lib/bundle.mjs、kb src/services/workbenches.ts 一致（改要三边一起改，测试共用一组向量）：
 * - 包：`{ format: 1, manifest, files: [{ path, mode, sha256, content(base64) }] }`，files 按 path 排序；
 * - 摘要：sha256(stableStringify(包))，kb 存的、客户端下到的就是 stableStringify 的字节；
 * - 签名：ed25519(摘要的 32 字节)，base64；公钥是 SPKI DER 的 base64，可以有多把（换钥匙时新旧并存一个发版周期）。
 *
 * 只用 Node 标准库。
 */
import { createHash, createPublicKey, verify as edVerify } from "node:crypto";

/** 官方签名公钥（用户 12-10 在 Mac 钥匙串里生成，私钥只在那里；kb 生产的 WORKBENCH_SIGNING_KEYS 是同一把）。 */
export const PUBLIC_KEYS = ["MCowBQYDK2VwAyEA5lDV8K5khXs2wPDEVr2QD1VHoIWnX7uUZRPN3EcsEeY="];
/**
 * 这个客户端框架的版本：清单的 framework 比它大就不装（目录里显示「需要更新 Qiao」）。
 * 2（12-11）：kind 能注册自己的工具（tools + host）、清单 project: false、kind 拿得到独立网页用的 qiao-ui（api.qiaoUi）。
 * 3（12-11）：清单 actions（页面 wb.request 请求动作，框架校验、确认、替用户发给 Bot；确认过的发布给浏览器一条批准）。
 */
export const FRAMEWORK = 3;
export const BUNDLE_FORMAT = 1;
export const MAX_FILES = 200;
export const MAX_CONTENT_BYTES = 5 * 1024 * 1024;
export const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;

const ID_RE = /^[a-z][a-z0-9-]{0,39}$/;
const VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]{1,40})?$/;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const SEGMENT_RE = /^[A-Za-z0-9._@+-]+$/;
const RESERVED_RE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const FILE_KEYS = ["content", "mode", "path", "sha256"];

// id、版本也是文件夹名：不能是 Windows 的设备名，版本不以 . 结尾。
export const isWorkbenchId = (id) => typeof id === "string" && ID_RE.test(id) && !RESERVED_RE.test(id);
export const isWorkbenchVersion = (v) => typeof v === "string" && VERSION_RE.test(v) && !v.endsWith(".");

/** 键排序、无空白的 JSON（undefined 的键跳过）。 */
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export const sha256 = (data) => createHash("sha256").update(data).digest();

const canonicalBase64 = (text) => typeof text === "string" && text.length % 4 === 0 && B64_RE.test(text) && Buffer.from(text, "base64").toString("base64") === text;

/** 包里的一个路径各平台都安全：字符白名单、不以 . 结尾、不是 Windows 保留名、没有 .. 和空段。 */
export function safeBundlePath(path) {
  if (typeof path !== "string" || path === "" || path.length > 300) return false;
  return path.split("/").every((seg) => SEGMENT_RE.test(seg) && seg !== "." && seg !== ".." && !seg.endsWith(".") && !RESERVED_RE.test(seg));
}

/** 摘要的签名对不对得上任意一把公钥。 */
export function verifyDigest(digest, signature, publicKeys = PUBLIC_KEYS) {
  if (typeof signature !== "string" || signature.length !== 88 || !canonicalBase64(signature)) return false;
  const sig = Buffer.from(signature, "base64");
  return publicKeys.some((pub) => {
    try {
      return edVerify(null, digest, createPublicKey({ key: Buffer.from(pub, "base64"), format: "der", type: "spki" }), sig);
    } catch {
      return false;
    }
  });
}

/** 包的结构（同 kb checkBundle）。回问题列表（空 = 没问题）。 */
export function checkBundle(bundle) {
  const problems = [];
  if (bundle === null || typeof bundle !== "object" || Array.isArray(bundle)) return ["包不是对象"];
  const extra = Object.keys(bundle).filter((k) => !["format", "manifest", "files"].includes(k));
  if (extra.length > 0) problems.push(`包里有多余的键：${extra.join(", ")}`);
  if (bundle.format !== BUNDLE_FORMAT) problems.push(`format 不是 ${BUNDLE_FORMAT}`);
  const manifest = bundle.manifest;
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest) || !isWorkbenchId(manifest.id) || !isWorkbenchVersion(manifest.version)) problems.push("manifest 的 id 或 version 不合格");
  const files = Array.isArray(bundle.files) ? bundle.files : [];
  if (files.length === 0 || files.length > MAX_FILES) problems.push(`文件数要在 1–${MAX_FILES}`);
  let total = 0;
  let previous = null;
  const seen = new Set();
  for (const f of files) {
    if (f === null || typeof f !== "object" || Array.isArray(f)) {
      problems.push("文件条目不是对象");
      continue;
    }
    const extraKeys = Object.keys(f).filter((k) => !FILE_KEYS.includes(k));
    if (extraKeys.length > 0) problems.push(`文件条目里有多余的键：${extraKeys.slice(0, 5).join(", ")}`);
    if (!safeBundlePath(f.path)) {
      problems.push(`路径不安全：${String(f.path).slice(0, 100)}`);
      continue;
    }
    if (seen.has(f.path.toLowerCase())) problems.push(`路径重复：${f.path}`);
    if (previous !== null && f.path < previous) problems.push(`files 没按 path 排序：${f.path}`);
    previous = f.path;
    seen.add(f.path.toLowerCase());
    if (f.mode !== 0o644 && f.mode !== 0o755) problems.push(`mode 只能是 644 或 755：${f.path}`);
    if (!canonicalBase64(f.content)) {
      problems.push(`content 不是 base64：${f.path}`);
      continue;
    }
    const content = Buffer.from(f.content, "base64");
    total += content.length;
    if (typeof f.sha256 !== "string" || sha256(content).toString("hex") !== f.sha256) problems.push(`sha256 对不上：${f.path}`);
    if (f.path === "workbench.json" && manifest !== null && typeof manifest === "object") {
      try {
        if (stableStringify(JSON.parse(content.toString("utf8"))) !== stableStringify(manifest)) problems.push("workbench.json 和 manifest 不一致");
      } catch {
        problems.push("workbench.json 不是 JSON");
      }
    }
  }
  if (total > MAX_CONTENT_BYTES) problems.push(`文件合计超过 ${MAX_CONTENT_BYTES} 字节`);
  if (!seen.has("workbench.json")) problems.push("没有 workbench.json");
  return problems;
}

/**
 * 验一份下到的包：字节的 sha256 = 期望的摘要、签名对得上、结构合格、id 和版本是期望的。
 * @param bytes - kb 给的规范化字节。
 * @returns 解析好的包；不对就抛错（不装）。
 */
export function verifyBundleBytes(bytes, { sha256: expected, signature, id, version, publicKeys = PUBLIC_KEYS }) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > MAX_BUNDLE_BYTES) throw new Error("工作台包的大小不对");
  const digest = sha256(bytes);
  if (typeof expected === "string" && digest.toString("hex") !== expected) throw new Error("工作台包的校验和对不上");
  if (!verifyDigest(digest, signature, publicKeys)) throw new Error("工作台包的签名验不过，没有安装");
  let bundle;
  try {
    bundle = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new Error("工作台包不是 JSON");
  }
  // 签的是规范化的字节：解析后再规范化一遍要一字不差（防同一份签名套不同的解析结果）。
  if (stableStringify(bundle) !== bytes.toString("utf8")) throw new Error("工作台包不是规范化的格式");
  const problems = checkBundle(bundle);
  if (problems.length > 0) throw new Error(`工作台包有问题：${problems.slice(0, 3).join("；")}`);
  if ((id !== undefined && bundle.manifest.id !== id) || (version !== undefined && bundle.manifest.version !== version)) throw new Error("工作台包的 id 或版本和目录里的不一样");
  return bundle;
}
