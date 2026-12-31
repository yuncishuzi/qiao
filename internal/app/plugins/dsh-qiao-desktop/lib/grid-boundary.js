// 窗口里「边缘环绕」开关的状态（lib/live.js 交给实时盘面的解法，中途变了就停），和从运动认出的环绕。
// Only explicit toggle state can establish a periodic surface. Help text,
// instructions and an inaccessible or mixed state never enable it.
const TOGGLE_ROLE = /^(?:AX)?(?:Switch|CheckBox|Toggle|ToggleButton)$/;
const TOGGLE_NAME = /^(?:无边墙|无墙|穿墙|边缘环绕|边界环绕|无边界|no walls?|wrap(?:[ -]?around| edges)?|wallless)(?:模式| mode)?$/i;

/**
 * 树里的「边缘环绕」开关：开着回 true，关着（或有几个这样的开关、值读不出）回 false，树里没有这个开关回 null。
 */
export function edgeToggle(tree) {
  const toggles = tree?.rows?.filter((r) => [r.role, r.subrole].some((role) => TOGGLE_ROLE.test(role)) && TOGGLE_NAME.test(r.name?.trim()));
  if (!toggles?.length) return null;
  return toggles.length === 1 && /^(?:1|true|on)$/i.test(String(toggles[0].value));
}

export function wrapsEdges(tree) {
  return edgeToggle(tree) === true;
}

const edgeKey = (windowId, title) => `${windowId}\n${title ?? ""}`;

/** 看到的开关状态沿用多久（ms）：同一轮工具调用里一直算，别的调用里记下后这么久之内算。 */
export const EDGE_MEMORY_MS = 120_000;

/**
 * 记下这棵树里看到的开关状态（记在 Agent 状态里；按窗口和窗口标题分开，换了页面不沿用）。
 * 12-21：模型在设置弹层里打开「穿墙」、关掉弹层再交实时盘面，那时树里已经没有这个开关，当成了有墙，蛇穿过去就跟丢了。
 * 只沿用一小会儿（rememberedEdges）：用户之后自己关了穿墙、同一个标签页换了标题一样的游戏，按环绕规划会一出边就撞墙，
 * 比按有墙走（最多跟丢两秒后停下）后果重。从运动认出的环绕不记在这里，只管那一局。
 */
export function rememberEdges(state, tree, windowId = tree?.readWindowId ?? tree?.focusedWindowId, now = Date.now()) {
  const value = edgeToggle(tree);
  if (value == null || !state || windowId == null) return;
  const title = tree.windows?.find((w) => w.windowId === windowId)?.title;
  (state.edgeToggles ??= new Map()).set(edgeKey(windowId, title), { value, at: now, call: state.edgeCall ?? null });
}

/** 这个窗口（同一标题）刚看到的开关状态：同一轮工具调用里，或记下后 EDGE_MEMORY_MS 之内；没有或过期回 null。 */
export function rememberedEdges(state, windowId, title, now = Date.now()) {
  const seen = state?.edgeToggles?.get(edgeKey(windowId, title));
  if (!seen) return null;
  const sameCall = seen.call != null && seen.call === state.edgeCall;
  return sameCall || now - seen.at <= EDGE_MEMORY_MS ? seen.value : null;
}

/**
 * 从运动认出边缘环绕（实时盘面的连续画面，每帧每格一个字）。一个动点沿一个方向走到一条边的最外一格，下一步出现在对边最外一格的
 * 同一行或同一列，那一帧别处没有它能走到的相邻格；再走一步还接着那一格（不是一帧的噪声），才认定环绕。
 * 不用知道谁是动点：底色取盘面上最多的那个字，从底色变成别的字的格算「新出现」，新出现的格紧挨着上一个新出现的格就是在走。
 * 认不出的格（?）当作没变。回一个函数：每帧交 rows（字符串数组），认定的那一帧回 { dir, from, to, at }（格子序号），其余回 null。
 */
export function edgeWrapWatch(rows, cols) {
  const n = rows * cols;
  let settled = null, chains = [], cand = null;
  const rc = (p) => [Math.floor(p / cols), p % cols];
  const dirOf = (a, b) => {
    const [ar, ac] = rc(a), [br, bc] = rc(b);
    if (ac === bc) return br === ar - 1 ? "up" : br === ar + 1 ? "down" : null;
    if (ar === br) return bc === ac - 1 ? "left" : bc === ac + 1 ? "right" : null;
    return null;
  };
  const near = (a, b) => dirOf(a, b) != null;
  // 从 a 往 dir 出边，进来的那一格（对边同一行或同一列）；a 不在这条边上回 -1。
  const across = (a, dir) => {
    const [r, c] = rc(a);
    if (dir === "right") return c === cols - 1 ? a - (cols - 1) : -1;
    if (dir === "left") return c === 0 ? a + (cols - 1) : -1;
    if (dir === "up") return r === 0 ? a + (rows - 1) * cols : -1;
    if (dir === "down") return r === rows - 1 ? c : -1;
    return -1;
  };
  return (grid) => {
    const cells = Array.isArray(grid) ? grid.join("") : "";
    if (cells.length !== n || rows < 3 || cols < 3) return null;
    if (!settled) { settled = [...cells].map((k) => (k === "?" ? null : k)); return null; }
    const next = settled.slice();
    for (let i = 0; i < n; i++) if (cells[i] !== "?") next[i] = cells[i];
    const count = new Map();
    for (const k of next) if (k != null) count.set(k, (count.get(k) ?? 0) + 1);
    let bg = null, most = 0;
    for (const [k, v] of count) if (v > most) { bg = k; most = v; }
    const appeared = [];
    let vanished = 0;
    for (let i = 0; i < n; i++) {
      if (settled[i] === bg && next[i] !== bg) appeared.push(i);
      else if (settled[i] != null && settled[i] !== bg && next[i] === bg) vanished++;
    }
    settled = next;
    // 一下冒出或没了好几格（撞了重开、换盘面）：不认，从头看。
    if (appeared.length > 3 || vanished > 2) { chains = []; cand = null; return null; }
    if (!appeared.length) return null;
    if (cand) {
      const ext = appeared.find((p) => near(cand.to, p));
      if (ext != null && settled[cand.to] !== bg) {
        const hit = { dir: cand.dir, from: cand.from, to: cand.to, at: ext };
        chains = [[cand.to, ext]];
        cand = null;
        return hit;
      }
      // 其实是在边上转了弯（接着原来那一格走了），或者过了几步也没接上：不算。
      if (appeared.some((p) => near(cand.from, p)) || ++cand.age > 3) cand = null;
    }
    for (const p of appeared) {
      const i = chains.findIndex((c) => near(c.at(-1), p));
      if (i >= 0) {
        const chain = [...chains[i].slice(-2), p];
        chains.splice(i, 1);
        chains.push(chain);
        continue;
      }
      if (!cand) {
        for (const c of chains) {
          if (c.length < 2) continue;
          const a = c.at(-1), dir = dirOf(c.at(-2), a);
          if (across(a, dir) !== p || appeared.some((o) => o !== p && near(a, o))) continue;
          cand = { from: a, to: p, dir, age: 0 };
          break;
        }
      }
      chains.push([p]);
    }
    if (chains.length > 6) chains = chains.slice(-6);
    return null;
  };
}
