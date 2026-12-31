// 常驻跑一个解法（lib/resident.js 起它）：加载解法的程序，每读到一行局面 JSON 调一次它的 step(局面, 参数)，回一行 {out} 或 {err}。
// 起的时候带 node 的权限限制：只读得到解法自己的目录、这个文件和 lib/patch.mjs，不能写文件、起进程（lib/resident.js）。
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
// 宿主的取样和比对（通用）：交给解法的 step 当第三个参数，包里核对时和宿主取样一模一样。
import { boxKey, difference, matchesExpected, sample, unpackPatch } from "./patch.mjs";

const host = Object.freeze({ boxKey, difference, matchesExpected, sample, unpackPatch });

const [file, arg = null] = process.argv.slice(2);
const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
let mod;
try {
  mod = await import(pathToFileURL(file).href);
} catch (error) {
  send({ fatal: `加载不了：${String(error?.message ?? error).slice(0, 200)}` });
  process.exit(1);
}
if (typeof mod?.step !== "function") {
  send({ fatal: "没有 step" });
  process.exit(1);
}
send({ ready: true });
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  try {
    const out = await mod.step(JSON.parse(line), arg, host);
    send({ out: String(out ?? "") });
  } catch (error) {
    send({ err: String(error?.message ?? error).slice(0, 300) });
  }
}
