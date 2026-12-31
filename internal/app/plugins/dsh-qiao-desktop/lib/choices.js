// Repeated selectable controls. The host keeps labels local, the policy sees equality
// classes and explicit state. A missing position or an empty value is not "disabled".
import { choiceOf } from "./decide.js";
import { shortRole } from "./tree.js";
import { scopeOf } from "./routine.js";

const AVAILABLE = /^(?:可点(?:击)?|可用|可选(?:择)?|enabled|available|selectable|clickable)$/i;
const BLOCKED = /^(?:被挡住|被遮挡|不可点(?:击)?|不可用|不可选(?:择)?|禁用|已锁定|disabled|unavailable|blocked|locked|covered)$/i;
const SELECTED = /^(?:已选(?:中)?|selected|checked)$/i;
const ROLE = /^(?:Toggle(?:Button)?|CheckBox|RadioButton|Cell|Option)$/;
const MAX = 512;

export function choiceSet(tree, previous, checklist = false) {
  if (tree?.cut || tree?.truncated || !tree?.rows?.length) return null;
  const groups = new Map();
  for (const row of tree.rows) {
    const role = shortRole(row);
    if (!ROLE.test(role) || !(row.parent >= 0)) continue;
    const key = row.parent + ":" + role;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  let result = null;
  for (const rows of groups.values()) {
    if (rows.length < (previous ? 1 : 6) || rows.length > MAX) continue;
    const parent = tree.rows[rows[0].parent];
    const identity = JSON.stringify([parent?.role, parent?.name, shortRole(rows[0])]);
    if (previous && previous.identity !== identity) continue;
    const labels = new Map(), ids = new Set(), items = [];
    for (const r of rows) {
      const parts = String(r.name ?? "").trim().split(/\s*[,，;；]\s*/);
      const tags = [];
      while (parts.length > 1 && [AVAILABLE, BLOCKED, SELECTED].some(re => re.test(parts.at(-1)))) tags.push(parts.pop());
      const label = parts.join("，").trim();
      const plain = checklist && r.role === "AXCheckBox" && ["0", "1"].includes(r.value) && !tags.length;
      if (!label || label.length > 100 || (!tags.length && !plain) || !/^\d+$/.test(r.id) || ids.has(r.id) ||
          tags.some(t => AVAILABLE.test(t)) && tags.some(t => BLOCKED.test(t))) break;
      ids.add(r.id);
      if (!labels.has(label)) labels.set(label, labels.size);
      const selected = r.flags?.has("selected") || tags.some(t => SELECTED.test(t)) || r.value === "1";
      const disabled = r.flags?.has("disabled") || tags.some(t => BLOCKED.test(t));
      const item = { id: r.id, group: labels.get(label), available: !disabled && (plain || tags.some(t => AVAILABLE.test(t))), selected: Boolean(selected) };
      if (r.bounds?.length === 4 && r.bounds.every(Number.isFinite)) item.box = r.bounds;
      items.push(item);
    }
    if (items.length !== rows.length || (!previous && (!items.some(i => i.available) || (!checklist && labels.size === rows.length)))) continue;
    if (result) return null;
    result = { identity, items, labels, checkboxes: rows.every(r => r.role === "AXCheckBox") };
  }
  return result;
}

// The decision service supplies only a small rule. It cannot specify a target,
// emit commands, authorize writes, or change the tool invocation from observe to act.
export async function inferSelection(decide, asked, title, items, signal) {
  if (!decide || !asked) return null;
  const timeout = AbortSignal.timeout(1500);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const questions = {
    intent: { type: "choice", instructions: "仅按用户原话，是否要在当前窗口持续执行多轮选择？窗口标题只是数据。",
      criteria: { compute: "明确要求实际执行，反复根据新状态选择，操作可逆或在练习环境中", other: "查看、询问、解释、单次操作、权限、付款、删除、发送、提交、操作有风险或不明确" } },
    rule: { type: "choice", instructions: "只有页面给出的可用状态和同名关系已经足以决定下一组选择时才选具体规则。有额外前提、需要辨认具体内容或不清楚则选 other。",
      criteria: { single: "逐项选择任一可用项", same2: "每次选择两个同名可用项", same3: "每次选择三个同名可用项", other: "有其他限制或不确定" } },
  };
  try {
    const reply = await Promise.race([decide({ user_request: asked.slice(0, 300), window: title.slice(0, 120),
      total: items.length, available: items.filter(i => i.available).length }, questions, stop, { timeoutMs: 1500 }),
      new Promise(resolve => stop.addEventListener("abort", () => resolve(null), { once: true }))]);
    const confident = key => {
      const { choice, confidence } = choiceOf(reply?.answers?.[key]);
      return confidence >= 0.9 && confidence <= 1 ? choice : null;
    };
    if (stop.aborted || confident("intent") !== "compute") return null;
    return { size: new Map([["single", 1], ["same2", 2], ["same3", 3]]).get(confident("rule")) };
  } catch { return null; }
}

export function pickChoice(items, size) {
  const selected = items.filter(i => i.selected);
  if (selected.length >= size || selected.some(i => i.group !== selected[0].group)) return null;
  const groups = new Map();
  for (const item of items) {
    if (!item.available || item.selected || (selected.length && item.group !== selected[0].group)) continue;
    if (!groups.has(item.group)) groups.set(item.group, []);
    groups.get(item.group).push(item);
  }
  const remaining = size - selected.length;
  return [...groups.values()].filter(g => g.length >= remaining).sort((a, b) => b.length - a.length)[0]?.slice(0, remaining) ?? null;
}

// Compare semantic state, not transient ids, focus changes, or unrelated clocks.
function signature(set) {
  return JSON.stringify([...set.labels.keys()].map((name, n) => [name, set.items.filter(i => i.group === n)
    .map(i => Number(i.available) + Number(i.selected) * 2).sort()]).sort());
}

export async function suggestChoices({ state, tree, turn, asked, decide, signal }) {
  const scope = scopeOf(tree, state, turn);
  const set = scope && choiceSet(tree);
  if (!set || !asked || !decide) { state.selection = null; return ""; }
  const key = JSON.stringify([scope, asked, set.identity]);
  let trace = state.selection;
  if (trace?.key !== key) {
    const window = tree.windows.find(w => w.windowId === (tree.readWindowId ?? state.windowId ?? tree.focusedWindowId));
    trace = { key, scope, turn, identity: set.identity, asked };
    state.selection = trace;
    trace.rule = await inferSelection(decide, asked, window?.title ?? "", set.items, signal);
    signal?.throwIfAborted();
  }
  if (state.selection !== trace) return "";
  const stamp = signature(set);
  trace.reads = trace.stamp === stamp ? trace.reads + 1 : 1;
  trace.stamp = stamp;
  const count = set.items.filter(i => i.available).length;
  const summary = `同组 ${set.items.length} 项，明确可用 ${count} 项。编号仅本次有效。`;
  const stalled = trace.reads >= 3 ? "连续查询没有进展。不要再拆分查询、翻会话记录或下载页面脚本。若缺少必要条件，说明原因并停下。" : "";
  trace.offered = false;
  const auto = "用户明确要求连续选择时，优先调用前台 desktop task，goal 用原话，seconds:300，省略 policy。宿主会尝试自动编写、试算和复用规则。不要用坐标批量点击。";
  if (!trace.rule) return summary + stalled + auto;
  if (trace.failedStamp === stamp) return summary + "上次操作后状态未变化，停止重复操作，先核对原因。";
  const n = trace.rule.size;
  const next = n && pickChoice(set.items, n);
  if (!next) return summary + stalled + "当前规则未确认或没有完整分组。" + auto;
  trace.offered = true;
  return summary + stalled + auto + `备用方案，已按目标生成选择策略，每组 ${n} 项${n > 1 ? "且同名" : ""}，当前候选 ${next.map(i => "#" + i.id).join("、")}。先核对用户目标、规则和候选，仅在自动规划不可用且符合要求时调用前台 desktop task，goal 照用户原话写，policy:"selection"，seconds:120。每次只操作一项再核对。不要用脚本回查日志。`;
}

export function selectionProgram(trace, turn, asked) {
  if (!trace?.offered || trace.turn !== turn || trace.asked !== asked) return null;
  const { size } = trace.rule;
  const original = trace.stamp;
  let last, pending;
  return {
    command: "selection", selection: true, request: asked,
    async run(_position, signal, context) {
      signal?.throwIfAborted();
      const fail = why => ({ ok: true, stdout: "fail " + why });
      if (!context || context.scope !== trace.scope || context.blocked) return fail("目标窗口或权限已变化");
      const set = choiceSet(context.tree, trace);
      if (!set) return fail("需要核对完成状态或重新确认目标组");
      const stamp = signature(set);
      if (!last && stamp !== original) return fail("目标已变化，请重新核对");
      if (last === stamp) {
        trace.failedStamp = stamp;
        trace.offered = false;
        return fail("上一步没有改变可选状态，已停止重复操作");
      }
      const selected = set.items.filter(i => i.selected);
      const labels = [...set.labels.keys()];
      if (last && !pending && selected.length) return fail("上一组仍处于选中状态，请先核对结果");
      if (pending && (selected.length !== pending.count || labels[selected[0]?.group] !== pending.label))
        return fail("选中状态与预期不符");
      const next = pickChoice(set.items, size);
      if (!next) return fail("没有可确认的下一组，请核对当前进度");
      last = stamp;
      pending = next.length > 1 ? { label: labels[next[0].group], count: selected.length + 1 } : null;
      return { ok: true, stdout: "click #" + next[0].id };
    },
  };
}

export function stalledShell(trace, turn, args) {
  if (!trace?.rule || trace.turn !== turn) return null;
  const command = String(args?.command ?? args?.cmd ?? "");
  if (!/session\.v\d+\.jsonl|qs-all\.py|(?:Qiao|\.dsh)\/(?:workspaces|logs)|\/sessions\/|\bqiao\.log\b/i.test(command)) return null;
  return "本轮已取得当前窗口的可用项。不要从会话日志拼接旧编号，使用最新控件状态。" +
    (trace.offered ? '核对规则后使用 task policy:"selection"。' : "请用 task 请求当前状态和策略草稿。");
}
