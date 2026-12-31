// 前台连续操作的通用核对：窗口能不能接收按键、卡住后怎么收手、结果面板出现了没有。

// 只有焦点在这个窗口、标题没变、没有对话框和正在输入的框时才发键。
export function keyboardReady(tree, id, title) {
  const win = tree.windows?.find(w => w.windowId === id);
  if (!win || win.title !== title || tree.focusedWindowId !== id || tree.cut || tree.broken) return false;
  return !tree.rows?.some(r => /^AX(Sheet|Dialog|SystemDialog)$/.test(r.role) ||
    /^AX(Dialog|SystemDialog)$/.test(r.subrole) ||
    (/^AX(TextField|TextArea|SecureTextField|ComboBox)$/.test(r.role) && r.flags?.has("focused")));
}

// Scope retry limits to the same user request and window. A fresh observation
// permits one more attempt. Passive reads never reset the failure count.
// observe 以后（observed、retry 一起记上）：下一次 task 必然放行（没到两次失败时）；中间放行的开始、继续的 act 只用掉 observed，
// 不用掉 retry。task 的结果出来时 recordRecovery 换掉整条记录。
/** 没重新看过画面、连着这么多次没放行，或者一共这么多次：不再让它换着法子试，停下来说明（12-24 贪吃蛇：转了三分钟）。 */
const BLOCKED_MAX = 4, BLOCKED_ALL = 8;
const GIVE_UP = "已经连着几次没放行，停在这里。请告诉用户卡在哪、现在画面是什么样，不要再试。";
/** 没放行记一次；到了上限就按没进展收手，回要说的话，没到回 ""。 */
export function blockedOnce(trace) {
  if (!trace || trace.ended) return "";
  trace.blocked = (trace.blocked ?? 0) + 1;
  trace.blockedAll = (trace.blockedAll ?? 0) + 1;
  if (trace.blocked < BLOCKED_MAX && trace.blockedAll < BLOCKED_ALL) return "";
  trace.gaveUp = true;
  trace.failures = Math.max(2, trace.failures);
  return GIVE_UP;
}

export function taskRecovery(state, turn, scope) {
  const prior = state.recovery;
  const same = prior && prior.turn === turn && prior.scope === scope;
  if (same && prior.ended) return "本次操作已结束，请报告当前结果。等待用户下一条指令，不要重新启动。";
  if (same && prior.gaveUp) return GIVE_UP;
  if (same && (prior.failures >= 2 || !(prior.observed || prior.retry))) {
    return prior.failures >= 2 ? "连续两次没有进展，已停止。请说明当前卡点，不要再试参数或搜索本机文件。" :
      "上次操作未生效。先用 observe 核对当前窗口的启动提示、焦点和遮挡，再决定是否重试。不要自行重开或更改设置、外观。";
  }
  return null;
}

/** task 过了锁：observe 换来的机会用掉（一次 observe 只换一次 task；这次 task 之后的 act 也要重新 observe）。 */
export function spendRetry(state, turn, scope) {
  const prior = state.recovery;
  if (prior && prior.turn === turn && prior.scope === scope) { prior.retry = prior.observed = false; prior.blocked = 0; }
}

/** 过了锁、又什么都没做就退回去了（要它补个参数）：observe 换来的机会还给它。 */
export function refundRetry(state, turn, scope) {
  const prior = state.recovery;
  if (prior && prior.turn === turn && prior.scope === scope && prior.failures < 2) prior.retry = prior.observed = true;
}

/** 宿主开局和程序没衔接上时附给大模型的话。 */
export const HOST_SLIP = "这次是宿主先按页面上写的开了局，程序还没来得及操作就停了，是两边没衔接上，不算这次操作的失败。画面可能已经变了，可以直接再交一次 task，会重新看现在怎么开始。这是给你用的，回复里别跟用户提程序。";

/**
 * 宿主开局和程序没衔接上：这一次 task 宿主按页面开过局（stats.hostStarted），程序一下都没按（acted 为 0）就停了。
 * 不是大模型做错了，不记失败。同一轮、同一窗口只宽限一次（再这样就照常记）。
 */
export function hostSlip(out) {
  return Boolean(out && !out.ok && out.stats?.hostStarted && !out.stats?.ended && out.acted === 0);
}

/**
 * task 做完记一笔。回 "host"：宿主开局和程序没衔接上，没记失败（调用方把记下的开局准备作废）；别的回 undefined。
 */
export function recordRecovery(state, turn, scope, out) {
  const prior=state.recovery;
  const same=prior && prior.turn===turn && prior.scope===scope;
  if (out.stats?.ended) {
    state.recovery={turn,scope,ended:true,observed:false,failures:0};
    return;
  }
  if (out.ok) {
    if (same) state.recovery=null;
    return;
  }
  if (hostSlip(out)) {
    const slip=state.hostSlip;
    if (!(slip && slip.turn===turn && slip.scope===scope)) {
      state.hostSlip={turn,scope};
      // 已有的记录不收紧：这次 task 是放行进来的，下一次照样放行。
      if (same) prior.retry=true;
      out.text += "\n" + HOST_SLIP;
      return "host";
    }
  }
  // A rejected parameter set is not evidence of progress.
  if (!out.stats?.stalled && !same) return;
  const failures=same ? prior.failures+1 : 1;
  state.recovery={turn,scope,failures,observed:false};
  out.text += "\n" + taskRecovery(state,turn,scope);
}

export function recoveryGate(trace, turn, name, args) {
  if (!trace || turn !== trace.turn || !/^(bash|shell|exec|run_command|read|read_file|glob|grep)$/i.test(name)) return null;
  const target = [args?.command,args?.cmd,args?.file_path,args?.path,args?.pattern].filter(Boolean).join(" ");
  if (!/Qiao\.app|Application\\? Support\/Qiao|qiao[^/\s]*[-/]runtime|qiao-desktop\/solvers|dsh-runtime|solver\.json|\.dsh\/|\b(?:ls|find)\s+\/Applications\/?(?:\s|$)/i.test(target)) return null;
  // Recorded window attachments are still valid input for local analysis.
  if (/\/attachments\/v1\/objects\//.test(target) && !/\b(?:find|grep|rg|ls)\b/.test(target)) return null;
  return "操作策略已运行。请在当前窗口核对启动条件，不搜索安装目录、运行代码或本地记录。";
}

// A result heading and its nearby retry control distinguish an ended
// interaction from a stationary surface or an always-visible restart button.
// 回找到的每一处 { key（标题|按钮，认同一处用）, label, button }；树不完整回 []。
export function resultPanels(tree) {
  if (!tree?.rows || tree.broken || tree.cut) return [];
  const label = row => String(row.name || row.value || "").trim();
  const out = [];
  tree.rows.forEach((row,i) => {
    if (!/^(AXStaticText|AXHeading)$/.test(row.role) ||
      !/^(?:本(?:次|轮|局)结果|最终结果|操作完成|任务已完成|已结束|final results?|session (?:ended|complete)|game over|task completed)$/i.test(label(row))) return;
    const button = tree.rows.slice(i+1,i+7).find(b => b.role==="AXButton" &&
      !b.flags?.has("disabled") && /^(?:再来一(?:次|局)|重新开始|重试|再试一次|try again|restart|play again|retry)$/i.test(label(b)));
    if (button) out.push({ key: label(row) + "|" + label(button), label: row, button });
  });
  return out;
}

export function resultPanel(tree) {
  return resultPanels(tree).length > 0;
}

/**
 * 结果面板看不看得见：标题和按钮都有位置、有大小、在窗口里（窗口按 windowId 找）。
 * 回 true / false；树里没带位置（不是带位置读的）回 null（不知道）。透明度为 0 这类读不出来的隐藏分不出。
 */
export function panelShown(hit, tree, windowId) {
  const win = tree?.windows?.find(w => w.windowId === windowId)?.bounds;
  const box = row => Array.isArray(row?.bounds) ? row.bounds : null;
  const a = box(hit.label), b = box(hit.button);
  if (!a || !b || !win) return null;
  return [a, b].every(([x, y, w, h]) => w > 0 && h > 0 &&
    x + w > (win.x ?? 0) && y + h > (win.y ?? 0) && x < (win.x ?? 0) + win.width && y < (win.y ?? 0) + win.height);
}
