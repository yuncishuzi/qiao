// 快捷输入「只听我的声音」：把录好的几句存成声音特征（lib/voice-owner.js 读的 profile.json），或者关掉、打开、删掉。
//   node scripts/desktop/voice-owner-enroll.mjs <目录> <录音.pcm> <录音.json> <模型.onnx> <sherpa-onnx-node 目录>
//   node scripts/desktop/voice-owner-enroll.mjs <目录> on|off|delete
// 目录是账号目录下的 voice-owner。只存特征，不存录音。下一次开始听就生效，不用重启。
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
const lib = new URL("../../internal/app/plugins/dsh-qiao-desktop/lib/", import.meta.url);
const { createEmbedder, dot, ownerOf, samplesOf, voiced } = await import(new URL("voice-owner-core.mjs", lib));
const { MODEL } = await import(new URL("voice-owner.js", lib));

const [dir, what, meta, model, sherpa] = process.argv.slice(2);
if (!dir || !what || basename(dir) !== "voice-owner") {
  console.error(`用法见 ${fileURLToPath(import.meta.url)} 开头`);
  process.exit(1);
}
const file = join(dir, "profile.json");
const save = (p) => {
  writeFileSync(`${file}.tmp`, JSON.stringify(p), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
};
if (what === "delete") {
  rmSync(file, { force: true });
  console.log("删掉了");
} else if (what === "on" || what === "off") {
  save({ ...JSON.parse(readFileSync(file, "utf8")), on: what === "on" });
  console.log(what === "on" ? "打开了" : "关掉了");
} else {
  const bytes = readFileSync(model);
  if (bytes.length !== MODEL.size || createHash("sha256").update(bytes).digest("hex") !== MODEL.sha256) throw new Error("模型文件不对");
  const embed = createEmbedder({ sherpaEntry: sherpa, model });
  const pcm = readFileSync(what);
  const { marks } = JSON.parse(readFileSync(meta, "utf8"));
  const said = marks.slice(0, -1).map((from, i) => voiced(samplesOf(pcm.subarray(from * 2, marks[i + 1] * 2))));
  const vectors = said.filter((s) => s.secs >= 1.5).map((s) => embed(s.samples)).filter(Boolean);
  if (vectors.length < 3) throw new Error("至少要 3 句，每句 1.5 秒以上");
  const like = vectors.map((v) => dot(ownerOf(vectors), v));
  if (Math.min(...like) < 0.7) throw new Error(`几句不像同一个人说的：${like.map((x) => x.toFixed(2)).join(" ")}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  copyFileSync(model, join(dir, MODEL.file));
  save({ version: 1, model: MODEL.id, on: true, at: new Date().toISOString(), people: [{ id: 1, vectors: vectors.map((v) => [...v]) }] });
  console.log(`存好 ${vectors.length} 句，彼此像的程度 ${like.map((x) => x.toFixed(2)).join(" ")}`);
}
