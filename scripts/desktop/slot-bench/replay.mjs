// 拿真实对局记下的局面（每行 {board, solver, out}）比两版解法各挑哪块。
// 用法：node replay.mjs --a 旧版 main.mjs --b 新版 main.mjs 局面.jsonl [--from 行号] [--to 行号]
// 只看 solver 是 slot、有 tiles、槽读出来了的行。每一版各用一个新的模块实例（跨轮记的东西互不影响）。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const files = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && !all[i - 1]?.startsWith("--"));
const from = Number(arg("from", 0));
const to = Number(arg("to", Infinity));
const show = process.argv.includes("--all");
const load = async (p, tag) => import(`${pathToFileURL(resolve(p)).href}?${tag}`);
const A = await load(arg("a"), "a");
const B = await load(arg("b"), "b");

/** 挑的这块：种类、槽里已有几个、露着的同种几个、被压着认出来的同种几个。 */
function about(board, out) {
  const id = /^click #(\S+)/.exec(out)?.[1];
  const x = board.tiles.find((t) => String(t.id) === id);
  if (!x) return { out: out.trim() };
  const same = board.tiles.filter((t) => t !== x && t.type === x.type);
  return { id, type: x.type, inSlot: board.slot.filter((s) => s === x.type).length, top: same.filter((t) => t.top).length, covered: same.filter((t) => !t.top).length, z: x.z, over: board.tiles.filter((t) => (t.under ?? []).map(String).includes(id)).length, under: (x.under ?? []).length };
}

for (const f of files) {
  const rows = readFileSync(f, "utf8").trim().split("\n");
  let same = 0;
  let diff = 0;
  rows.forEach((line, n) => {
    if (n < from || n > to) return;
    let r;
    try { r = JSON.parse(line); } catch { return; }
    const b = r.board;
    if (r.solver !== "slot" || !b?.tiles?.length || !Array.isArray(b.slot)) return;
    const oa = A.step(structuredClone(b));
    const ob = B.step(structuredClone(b));
    // 比第一步；几行 click 的（一次连着点）另记点了几块。
    const batch = (o) => o.trim().split("\n").filter(Boolean);
    if (batch(oa)[0] === batch(ob)[0] && !show) { same += 1; if (batch(ob).length > 1) console.log(JSON.stringify({ line: n, round: b.round, slot: b.slot.join(""), first: about(b, ob).type, batch: batch(ob).map((l) => about(b, l).type).join("") })); return; }
    if (batch(oa)[0] === batch(ob)[0]) same += 1; else diff += 1;
    console.log(JSON.stringify({ line: n, round: b.round, slot: b.slot.join(""), a: about(b, oa), b: about(b, ob), batch: batch(ob).length }));
  });
  console.log(`${f}：第一步一样 ${same} 轮，不一样 ${diff} 轮`);
}
