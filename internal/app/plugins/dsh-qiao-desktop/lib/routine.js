// 只记动作类别和窗口范围，不保存输入内容。最多看最近三个周期，每周期最多三批。
export function scopeOf(tree, state, turn) {
  const id = tree?.readWindowId ?? state.windowId ?? tree?.focusedWindowId;
  const win = tree?.windows?.find(w => w.windowId === id);
  return win ? JSON.stringify([turn, state.app, id, win.title]) : null;
}

function kind(c, tree) {
  if (c.right || c.modifiers?.length || !/^(click|find|key|fill|check|uncheck)$/.test(c.verb)) return null;
  if (c.verb === "key") return /^(left|right|up|down|pageup|pagedown|tab)$/i.test(c.key) ? "navigate" : null;
  const row = tree.rows.find(r => r.id != null && (c.target?.ref != null
    ? String(r.id) === String(c.target.ref) : c.target?.name && r.name === c.target.name));
  return c.verb + "/" + (row?.role ?? (c.point ? "point" : "target"));
}

export function recordBatch(trace, scope, commands, tree, changed) {
  const actions = commands.filter(c => !["wait", "expect", "refresh", "table"].includes(c.verb));
  if (trace.scope !== scope || !scope || !changed || !trace.history) {
    trace.scope = scope;
    trace.history = [];
    trace.suggested = false;
  }
  if (!scope || !changed || !actions.length) return false;
  const batch = actions.map(c => kind(c, tree));
  if (batch.includes(null)) {
    trace.history = [];
    trace.suggested = false;
    return false;
  }
  trace.history = [...trace.history, batch.filter((v, i) => v !== batch[i - 1]).join(",")].slice(-9);
  return Boolean(nextKind(trace));
}

function nextKind({ history = [] }) {
  for (let size = 1; size <= 3; size++) {
    const tail = history.slice(-3 * size);
    if (tail.length === 3 * size && tail.every((v, i) => v === tail[i % size])) return tail[0].split(",")[0];
  }
  return null;
}

export function continues(trace, scope, command, tree) {
  const expected = nextKind(trace);
  return Boolean(scope && trace.scope === scope && expected && expected === kind(command, tree));
}

// 普通表单和列表只提供可操作控件的结构，不传名称、值或文本。
export function controlState(tree) {
  const controls = [];
  for (const r of tree.rows) {
    if (r.id == null || !/^AX(Button|Row|Cell|CheckBox|RadioButton|TextField|ComboBox|PopUpButton|Tab|Link)$/.test(r.role)
        || /Secure/.test(r.subrole)) continue;
    if (controls.length >= 120) return null;
    const c = { id: r.id, role: r.role };
    for (const flag of ["focused", "selected", "disabled"]) if (r.flags?.has(flag)) c[flag] = true;
    if (/^AX(CheckBox|RadioButton)$/.test(r.role) && /^[01]$/.test(r.value)) c.checked = r.value === "1";
    if (r.role === "AXTextField" && typeof r.value === "string") c.empty = r.value === "";
    controls.push(c);
  }
  return controls.length ? controls : null;
}

export const ROUTINE_HINT = "同一窗口已连续完成三次相似操作。先核对剩余目标，固定动作有明确终点就用 repeat。每轮需要判断时优先复用已有策略，否则从当前状态写只读程序，试跑后交给 task 的 policy。输入不足或需要人工判断时继续逐步核对，不要猜。不要重复已完成的操作。";
export const ROUTINE_SOFT_HINT = "同一窗口已连续做了三次相似操作。先核对还剩哪些没做，别重复做过的；固定动作有明确终点可以用 repeat。";
export const REPAIR_HINT = "策略未能继续。先核对已完成的操作和失败原因，修正后用当前状态试跑，再交给 task 的 policy 从当前进度继续。不要重做已完成的步骤，信息不足时先核实。";

// 前台在下次同类动作前返回，后台先通知并再留三轮给新程序接手。
// 相同会话轮次和窗口只暂停一次，输入不够时仍能逐步完成。
export function handoff({ trace, scope, state, tree, command, position, event, popups }) {
  if (trace.repair) {
    const { scope: original, rounds, why } = trace.repair;
    return original !== scope || rounds >= 2 ? why + " " + REPAIR_HINT : null;
  }
  if (popups || state.strategyAsked === scope || !continues(trace, scope, command, tree)) return null;
  // 只有格子、块这类盘面才交回去写程序；普通控件（逐条处理列表、一行行勾选）只在下一轮给快模型一句提示，
  // 不中止（12-19 复审：逐条处理列表，连着 3 轮动作一样就被强行停下）。
  // 后台在跑的照旧发一次建议（可以交程序接手），但也不中止。
  if (!position.grid && !position.blocks && !position.tiles) {
    if (!position.controls?.some(c => c.checked != null || c.empty != null || c.selected || c.focused)) return null;
    if (event) {
      if (!trace.suggested) {
        trace.suggested = true;
        event(ROUTINE_HINT + " 后台还在运行，用 observe 取当前状态，试跑后用 op policy 交给后台。");
      }
      return null;
    }
    state.strategyAsked = scope;
    trace.hint = ROUTINE_SOFT_HINT;
    return null;
  }
  if (event && !trace.suggested) {
    trace.suggested = true;
    trace.grace = 3;
    event(ROUTINE_HINT + " 后台还在运行，用 observe 取当前状态，试跑后用 op policy 交给后台。");
  }
  if (event && trace.grace > 0) return null;
  state.strategyAsked = scope;
  return ROUTINE_HINT;
}
