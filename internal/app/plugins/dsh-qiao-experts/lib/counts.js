/**
 * 专家的本地计数（Agent 规格 2026-11-25 §B7、§B8）：按本地日期，按专家 id 计自动套上、用户撤掉，各分来源
 * （autoLaya / autoKeyword、removedLaya / removedKeyword：laya 判断的、laya 没判断成时关键词命中的），另计
 * sessions（发了第一条消息的 Agent 会话）、none（第一条消息没套上专家）、fallback（laya 没判断成：连不上、超时、
 * 把握不够，退回关键词的次数，不论关键词命中没有）。没有手动选。只有计数，不带任何内容。
 * 存在 `$DSH_HOME/qiao-experts.json`。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const KEEP_DAYS = 8;
export const KINDS = ["autoLaya", "autoKeyword", "removedLaya", "removedKeyword"];
const TOTALS = ["sessions", "none", "fallback"];

const pad = (n) => String(n).padStart(2, "0");
export const localDay = (time = Date.now()) => {
  const d = new Date(time);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export function emptyDay() {
  return { sessions: 0, none: 0, fallback: 0, experts: {} };
}

const bySource = (prefix, source) => `${prefix}${source === "laya" ? "Laya" : "Keyword"}`;

/**
 * 一次选择变化记成哪几项计数。纯函数。
 * @param change - how = first：第一条消息判断完（to 为 null 即没套上；source 是 laya / keyword；fallback 为真即 laya
 *   没判断成）；how = removed：用户撤掉（from 是撤掉的专家，source 是它当初的来源；wasAuto 为假即老版本手选的，不算）。
 * @returns [[kind, id?]]
 */
export function countsOf({ how, from = null, to = null, source = null, fallback = false, wasAuto = true }) {
  if (how === "first") {
    const items = [["sessions"], to === null ? ["none"] : [bySource("auto", source), to]];
    if (fallback) items.push(["fallback"]);
    return items;
  }
  // 撤掉率 = 撤掉 / 自动套上：只算撤掉自动套上的。
  if (how === "removed" && from !== null && wasAuto) return [[bySource("removed", source), from]];
  return [];
}

export function createCounts(file, now = () => Date.now()) {
  let data = { days: {}, sent: {} };
  try {
    if (file) data = { days: {}, sent: {}, ...JSON.parse(readFileSync(file, "utf8")) };
  } catch {
    // 第一次用，或文件坏了：从头记。
  }
  const save = () => {
    if (!file) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(data));
      renameSync(temp, file);
    } catch {
      // 记不下不影响会话。
    }
  };
  const prune = () => {
    const cutoff = localDay(now() - KEEP_DAYS * 86_400_000);
    for (const key of ["days", "sent"]) for (const day of Object.keys(data[key])) if (day < cutoff) delete data[key][day];
  };
  return {
    data: () => data,
    save,
    add(change) {
      const items = countsOf(change);
      if (items.length === 0) return;
      const day = localDay(now());
      const counts = (data.days[day] ??= emptyDay());
      for (const [kind, id] of items) {
        if (TOTALS.includes(kind)) counts[kind] = (counts[kind] ?? 0) + 1;
        else if (KINDS.includes(kind) && typeof id === "string") {
          const row = (counts.experts[id] ??= {});
          row[kind] = (row[kind] ?? 0) + 1;
        }
      }
      prune();
      save();
    },
  };
}
