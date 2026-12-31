/**
 * task 里控件的值怎么变的（12-20「把蓝牙关掉再打开」：快模型来回开关了十几次，用户按停止才停）：
 *
 * 每轮快模型只看现在的界面和「✓ click #39」这种字。目标是「先关再开」时，做完的界面和开始时一模一样，
 * 它分不清「还没关」和「已经关过又开了」；点开关弹出确认框、点了取消，这一步等于没做，它也看不出来。
 * 这里由宿主记下每个开关、勾选框、单选、滑块、弹出菜单的值在这件任务里怎么变过（不靠模型自己记）：
 *   - 结果行带上前后的值：「✓ click #39（开关「蓝牙」1→0）」，点了没变写「值没变」；
 *   - 弹出确认框、确认框关了写进那一行；
 *   - 每轮给快模型一份「宿主记下的变化」，照它判断做到哪一步；
 *   - 同一个控件来回改过 2 次，再要改就停下交回（runTask）。开关、勾选框只有两个值，改一次就算一次；滑块、弹出菜单、
 *     单选往一个方向分几次调不算来回，改回到这件任务里出现过的值才算一次（12-20 复审：分几轮调亮度被误停）。
 *
 * 纯函数：看树、记账、写给模型的话。什么时候读树、记在哪一行在 run.js。
 */
import { norm, shortRole } from "./tree.js";

/** 有值、会被改来改去的控件（开关是 CheckBox 的 subrole）。 */
const VALUED = /^AX(CheckBox|RadioButton|Slider|PopUpButton|Stepper|Incrementor)$/;
/** 确认框这类挡在前面的框。 */
const BOX = /^(Sheet|Dialog|SystemDialog|Alert)$/;
/** 同一个控件最多来回改几次；再要改就停下。 */
export const FLIP_LIMIT = 2;

/** 控件是哪一类（写给模型看）。 */
export function kindOf(row) {
  const r = shortRole(row);
  if (r === "Switch" || r === "Toggle") return "开关";
  if (r === "CheckBox") return "勾选框";
  if (r === "RadioButton") return "单选";
  if (r === "Slider") return "滑块";
  if (r === "PopUpButton") return "弹出菜单";
  return "步进器";
}

/** 这一行是不是要记值的控件。 */
export function valued(row) {
  return Boolean(row) && VALUED.test(row.role ?? "") && valueOf(row) !== undefined;
}

/** 控件现在的值：有 value 用 value；单选没有 value 看选没选中。 */
function valueOf(row) {
  if (typeof row.value === "string") return row.value;
  if (/RadioButton/.test(row.role ?? "")) return row.flags?.has("selected") ? "1" : "0";
  return undefined;
}

/**
 * 控件叫什么：自己的名字、说明、悬停提示；都没有就用紧挨在前面的那段字（系统设置的开关自己没名字，
 * 名字在前一行的 StaticText 里：「· StaticText = "蓝牙"」「#39 Switch = "1"」）。中间隔着别的控件就不借。
 */
export function labelOf(tree, row) {
  const own = row.name || row.description || row.help || "";
  if (own) return own;
  const rows = tree?.rows ?? [];
  const i = rows.indexOf(row);
  for (let k = i - 1; k >= 0 && k >= i - 4; k -= 1) {
    const r = rows[k];
    if (r.depth < row.depth - 1) break;
    if (r.id !== null && !/StaticText/.test(r.role)) break;
    if (/StaticText/.test(r.role)) {
      const t = r.name || (typeof r.value === "string" ? r.value : "") || r.description || "";
      if (t.trim()) return t.trim();
    }
  }
  return "";
}

/**
 * 树里要记值的控件：`[{ key, label, kind, value, row }]`。key 是「范围 | 角色 | 名字 | 同名第几个」，
 * 范围由调用的地方给（应用 + 窗口标题）：换了页面、同名的开关不混在一起。
 */
export function valuedRows(tree, scope = "") {
  const seen = new Map();
  const out = [];
  for (const row of tree?.rows ?? []) {
    if (!valued(row)) continue;
    const label = labelOf(tree, row);
    const base = `${scope}|${shortRole(row)}|${norm(label)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out.push({ key: `${base}|${n}`, label, kind: kindOf(row), value: valueOf(row), row });
  }
  return out;
}

/** 树里挡在前面的确认框：`{ text, buttons }`，没有回 null。text 是框里的头一两段字，buttons 是框里按钮的名字。 */
export function dialogIn(tree) {
  const rows = tree?.rows ?? [];
  const at = rows.findIndex((r) => BOX.test(shortRole(r)) || BOX.test((r.role ?? "").replace(/^AX/, "")));
  if (at < 0) return null;
  const inside = (k) => {
    for (let p = rows[k].parent; p >= 0; p = rows[p].parent) if (p === at) return true;
    return false;
  };
  const texts = [];
  const buttons = [];
  for (let k = at + 1; k < rows.length; k += 1) {
    if (!inside(k)) continue;
    const r = rows[k];
    if (/StaticText/.test(r.role)) {
      const t = (r.name || (typeof r.value === "string" ? r.value : "") || "").trim();
      if (t && texts.length < 2) texts.push(t);
    } else if (/Button/.test(r.role)) {
      const t = (r.name || r.description || "").trim();
      if (t) buttons.push(t);
    }
  }
  const head = rows[at].name || rows[at].description || "";
  return { text: clip([head, ...texts].filter(Boolean).join(" "), 40), buttons };
}

/** 新的账本：known 是每个控件最后一次看到的值，flips 是改过的（按 key），order 是先后。 */
export function newLedger() {
  return { known: new Map(), flips: new Map(), order: [] };
}

/**
 * 拿一棵新读的树对账：值和上次看到的不一样就记一次改动。树里没有的控件（换了窗口、弹出了框，读的是框那个窗口）不算变。
 * @returns 这次对出来的改动 `[{ key, label, kind, from, to }]`。
 */
export function noteChanges(ledger, tree, scope = "") {
  const changes = [];
  if (!ledger || !tree || tree.broken) return changes;
  for (const v of valuedRows(tree, scope)) {
    const was = ledger.known.get(v.key);
    ledger.known.set(v.key, v.value);
    if (was === undefined || was === v.value) continue;
    const f = ledger.flips.get(v.key) ?? { label: v.label, kind: v.kind, values: [was] };
    f.values.push(v.value);
    ledger.flips.set(v.key, f);
    const c = { key: v.key, label: v.label, kind: v.kind, from: was, to: v.value };
    ledger.order.push(c);
    changes.push(c);
  }
  return changes;
}

/**
 * 这个控件在这件任务里来回改过几次：开关、勾选框是改过几次；滑块、弹出菜单、单选是改回到出现过的值几次
 * （A → B → A 算一次，A → B → C 不算）。
 */
export function flipsOf(ledger, key) {
  const f = key ? ledger?.flips.get(key) : null;
  if (!f) return 0;
  if (twoValued(f)) return f.values.length - 1;
  const seen = new Set();
  let n = 0;
  for (const v of f.values) {
    if (seen.has(v)) n += 1;
    seen.add(v);
  }
  return n;
}

/** 「改过 2 次」「来回改了 2 次」：停下交回时说的次数，和 flipsOf 数的是一回事。 */
export function flipTimes(ledger, key) {
  const f = key ? ledger?.flips.get(key) : null;
  return `${f && !twoValued(f) ? "来回改了" : "改过"} ${flipsOf(ledger, key)} 次`;
}

/** 开关、勾选框：只有开和关两个值，每改一次都是在来回。 */
function twoValued(f) {
  return f.kind === "开关" || f.kind === "勾选框";
}

/** 「开关「蓝牙」」这样的叫法。 */
export function nameOf({ kind, label }) {
  return `${kind}${label ? `「${clip(label, 20)}」` : ""}`;
}

/**
 * 一步做完后附在结果行里的话：值从什么变成什么、点了没变、弹出了确认框、确认框关了。没什么可说回 ""。
 * @param p.changes - noteChanges 对出来的
 * @param p.target - 这一步点的、要改的那个控件 `{ key, label, kind, value }`（点的不是这类控件时为 null）
 * @param p.boxBefore / p.boxAfter - 这一步前后挡在前面的确认框（dialogIn）
 * @param p.pending - 这件任务里上一次点了、弹出确认框还没改成的那个控件（确认框关了时说它变没变）
 */
export function changeNote({ changes = [], target = null, boxBefore = null, boxAfter = null, pending = null }) {
  const parts = [];
  if (boxAfter && !boxBefore) parts.push(`弹出了确认框${boxAfter.text ? `「${boxAfter.text}」` : ""}${boxAfter.buttons.length ? `，框里的按钮：${boxAfter.buttons.map((b) => `「${clip(b, 12)}」`).join("")}` : ""}`);
  if (boxBefore && !boxAfter) parts.push("确认框关了");
  for (const c of changes) parts.push(`${nameOf(c)}${clip(c.from, 12)}→${clip(c.to, 12)}`);
  const changed = (key) => changes.some((c) => c.key === key);
  if (target && !changed(target.key)) parts.push(boxAfter && !boxBefore ? `${nameOf(target)}还没变（还是 ${clip(target.value, 12)}）` : `${nameOf(target)}值没变（还是 ${clip(target.value, 12)}）`);
  else if (!target && boxBefore && !boxAfter && pending && !changed(pending.key)) parts.push(`${nameOf(pending)}没变（还是 ${clip(pending.value, 12)}）`);
  return parts.join("；");
}

/**
 * 给快模型的进度：这件任务里宿主看到的每个控件的值怎么变过（按第一次改的先后）。没改过回 []。
 * 做完又回到开始的值的，明说「现在和开始时一样」：只看界面分不清没改过还是改过又改回来了。
 */
export function progressLines(ledger) {
  if (!ledger?.flips.size) return [];
  const out = ["宿主记下的这次任务里控件的变化（按先后；照这个判断做到哪一步了，做过的不要再做一遍）："];
  for (const f of ledger.flips.values()) {
    const n = f.values.length - 1;
    const back = n > 1 && f.values[0] === f.values.at(-1) ? "，现在和开始时一样" : "";
    out.push(`  ${nameOf(f)}：${f.values.map((v) => clip(v, 12)).join(" → ")}（改过 ${n} 次${back}）`);
  }
  out.push(`  开关、勾选框最多改 ${FLIP_LIMIT} 次；滑块、弹出菜单、单选改回到改过的值最多 ${FLIP_LIMIT} 次。再改宿主会停下交回。`);
  return out;
}

function clip(s, n) {
  const chars = Array.from(String(s ?? ""));
  return chars.length > n ? chars.slice(0, n).join("") + "…" : chars.join("");
}
