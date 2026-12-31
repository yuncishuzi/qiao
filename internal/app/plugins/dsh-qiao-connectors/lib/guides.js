/**
 * 各家官方给 agent 写的子指南（参考 dsh 0.3.0 官方连接器包的做法），经 oa_guide 工具读。
 *
 * - 飞书：子指南编在 lark-cli 里，`lark-cli skills read <名字> [相对路径]` 读，跟着 CLI 的版本走。
 * - 钉钉、企业微信、腾讯会议：子指南在各家 CLI 仓库里（钉钉 skills/multi，另两家 skills），
 *   scripts/publish-oa-cli.sh guides 按钉住的版本转存到 qiao-runtime：`<名字>-guides.json.gz`
 *   （{ files: { "<子指南>/<路径>": 文本 } }，只有文档），旁边 SHA256SUMS。第一次读时下载、校验，
 *   存到 `<CLI 目录>/<名字>-guides/<版本>/guides.json`，之后读本地。
 *
 * 只用 Node 标准库。
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { gunzipSync } from "node:zlib";

import { CliError, checksumFor, cliLayout, fetchBytes } from "./cli.js";

/** 子指南名字：小写字母、数字、连字符。 */
const GUIDE_NAME = /^[a-z][a-z0-9-]*$/;

/** 一家子指南的落点（飞书没有：读 CLI 里的）。 */
export function guidesLayout(config, provider) {
  const layout = cliLayout(config, provider);
  const source = config[{ dingtalk: "dws", feishu: "lark", wecom: "wecom", tmeet: "tmeet" }[provider]];
  if (provider === "feishu" || !source?.guides) return null;
  const file = `${layout.name}-guides.json.gz`;
  return { url: `${source.guides}/${file}`, sums: `${source.guides}/SHA256SUMS`, file, path: join(config.dir, `${layout.name}-guides`, layout.version, "guides.json") };
}

/** 同一家同时只下载一次。 */
const loading = new Map();
/** 读过的（路径 → files），不用每次解析。 */
const cache = new Map();

/**
 * 一家的子指南文件表 { "<子指南>/<路径>": 文本 }，没下载过就下载。
 * @param fetchImpl - 测试替身。
 */
export async function guideFiles(config, provider, fetchImpl = globalThis.fetch) {
  const layout = guidesLayout(config, provider);
  if (layout === null) throw new CliError("not_found", "这一家没有可下载的子指南");
  if (cache.has(layout.path)) return cache.get(layout.path);
  if (!existsSync(layout.path)) {
    if (!loading.has(layout.path)) {
      const job = (async () => {
        const [sums, gz] = await Promise.all([fetchBytes(fetchImpl, layout.sums), fetchBytes(fetchImpl, layout.url)]);
        const want = checksumFor(sums.toString("utf8"), layout.file);
        const got = createHash("sha256").update(gz).digest("hex");
        if (!want || want !== got) throw new CliError("download_failed", `子指南校验没通过（${layout.file}）`);
        const text = gunzipSync(gz).toString("utf8");
        JSON.parse(text);
        mkdirSync(join(layout.path, ".."), { recursive: true });
        writeFileSync(`${layout.path}.tmp`, text);
        renameSync(`${layout.path}.tmp`, layout.path);
      })().finally(() => loading.delete(layout.path));
      loading.set(layout.path, job);
    }
    await loading.get(layout.path);
  }
  const files = JSON.parse(readFileSync(layout.path, "utf8")).files ?? {};
  cache.set(layout.path, files);
  return files;
}

/**
 * 子指南里一个文件的路径：`<名字>/<相对路径>`，相对路径缺省是 SKILL.md。子指南里写的 `../别的子指南/…`、
 * `references/…` 都按这个子指南自己的目录算；跑出根目录的不认。
 * @returns 规范化后的路径，不合法时 null。
 */
export function guidePath(name, path) {
  if (typeof name !== "string" || !GUIDE_NAME.test(name)) return null;
  const rel = typeof path === "string" && path.trim() !== "" ? path.trim().replace(/\\/g, "/") : "SKILL.md";
  if (rel.startsWith("/")) return null;
  const full = posix.normalize(posix.join(name, rel));
  if (full.startsWith("..") || full.startsWith("/")) return null;
  return full;
}

/**
 * 读一个子指南文件。飞书走 lark-cli（raw 是绑好路径与环境的 runRaw：args => Promise<{ exitCode, stdout, stderr }>），其余读下载的文件表。
 * @returns 文本；找不到时抛 CliError("not_found")，带上这一家有哪些子指南。
 */
export async function readGuide({ config, provider, name, path, raw, fetchImpl }) {
  const full = guidePath(name, path);
  if (full === null) throw new CliError("invalid_param", "子指南名字或路径不对");
  if (provider === "feishu") {
    // `lark-cli skills read <名字>[/<路径>]`（1.0.101 cmd/skill）：`../lark-foo/x.md` 规范化后就是 `lark-foo/x.md`。
    const [guide, ...rest] = full.split("/");
    const target = rest.join("/") === "SKILL.md" ? guide : full;
    const result = await raw(["skills", "read", target]);
    if (result.exitCode !== 0) throw new CliError("not_found", (result.stderr || result.stdout).trim().slice(0, 500) || "lark-cli 没有这个子指南");
    return result.stdout;
  }
  const files = await guideFiles(config, provider, fetchImpl);
  if (typeof files[full] === "string") return files[full];
  const names = [...new Set(Object.keys(files).map((key) => key.split("/")[0]))].sort();
  throw new CliError("not_found", `没有 ${full}。这一家的子指南有：${names.join("、")}`);
}
