// 方向怎么定：链（头在前）怎么从格子画面里跟出来、下一步往哪走。main.mjs 每帧调 choose。
// 常驻解法和回放测试共用：用 live 每帧的 grid.rows 和 grid.diff 维护蛇身（头在前）。
//
// 链：第一帧把所有链格串成路（有头色就从头色那格起，没有就两头都试）。以后每帧，对每个候选链试
// 「头前面新长出 k 格（1～3，掉帧时一帧走两格）、尾巴去掉 r 格」，留下和这一帧的链格正好对上的。
// - 吃到点那一步尾巴不动，所以 k - r 不能多过这一帧被链盖掉的点（diff 里原来是点的格，或者链上次走以后点刚消失的格）。
// - 新长出的格得是 diff 里刚变成链的；例外是头走进了同一帧里尾巴刚空出来的格（一帧走两格时会有，那格一直是链色）。
// - 链格一格没变的帧：可能没走，也可能头挨着尾、一步步走进刚空出来的尾格（画面上分不出来）。两种都留着。
// - 画面上平滑移动时，头进新格和尾离旧格常常不在同一帧：允许链暂时长一格或短一格（debt，±1），下一帧补回来。
// 活着的候选只剩一条链才报「准」；还有别的链能解释到这一帧，就报「拿不准」（不猜），一个都不剩是「串不上」（从这一帧重新起）。
// 用到例外的解释记「代价」，只用来在候选太多时先丢贵的；丢过候选就从当帧重新串，免得把对的那条丢了还报准。

// Keep the navigation graph identical for reconstruction, routing and
// one-tick prediction. Internal obstacles are checked after wrapping.
function adjacent(p,w,n,wrap) {
  return [
    p>=w ? p-w : wrap ? p+n-w : -1,
    p+w<n ? p+w : wrap ? p+w-n : -1,
    p%w ? p-1 : wrap ? p+w-1 : -1,
    p%w<w-1 ? p+1 : wrap ? p-w+1 : -1,
  ];
}

/**
 * @param {{rows: number, cols: number, wrap?: boolean, body?: string, head?: string, food?: string, maxSteps?: number, maxCands?: number}} o
 *   body：链身的类（默认 "S"）；head：头另有颜色时它的类；food：点的类（默认 "F"）；first：头身同色时，第一帧已经知道头在哪一格。
 */
export function chainTracker(o) {
  const { cols, body = "S", head = null, food = "F", maxSteps = 3, maxCands = 64 } = o;
  const isChain = (ch) => ch === body || (head && ch === head);
  /** @type {{chain: number[], cost: number, debt: number}[] | null} 格子序号 r * cols + c，头在前；debt 见上 */
  let cands = null;
  // 点没了、链还没盖上去的格（画面上链平滑地滑过去时，点先消失、过一两帧链才占住那格）：到链下一次走为止都算点
  const gone = new Set();
  const adj = (a,b) => adjacent(a,cols,(o.rows ?? Infinity)*cols,o.wrap===true).includes(b);
  const cellsOf = (rows, pred) => {
    const out = [];
    rows.forEach((r, i) => {
      for (let j = 0; j < r.length; j++) if (pred(r[j])) out.push(i * cols + j);
    });
    return out;
  };
  const classAt = (rows, c) => rows[Math.floor(c / cols)][c % cols];

  /** 把一组格子串成路（头在前），最多 maxCands 条；太多回 null。 */
  function paths(cells, heads) {
    // 没有头色时每一格都可能是头（链盘起来时头也会挨着自己的身子，不能只从「只有一个邻居」的格起）
    const starts = heads.length ? heads : cells;
    const out = [];
    let budget = 200000;
    const walk = (p, seen) => {
      if (out.length > maxCands || --budget < 0) return;
      if (p.length === cells.length) return void out.push([...p]);
      for (const n of cells) {
        if (!seen.has(n) && adj(p.at(-1), n)) {
          seen.add(n);
          p.push(n);
          walk(p, seen);
          p.pop();
          seen.delete(n);
        }
      }
    };
    for (const s of starts) walk([s], new Set([s]));
    return budget < 0 || out.length > maxCands ? null : out;
  }

  /** 候选 C 在这一帧能变成哪些新链：[{chain, steps, extra, debt}]，extra 是用到例外的格数。 */
  function advance(C, debt, f) {
    const out = [];
    for (let r = 0; r <= Math.min(maxSteps, C.length - 1); r++) {
      const kept = C.slice(0, C.length - r);
      if (!kept.every((c) => f.now.has(c) || f.unknown.has(c))) continue;
      const keptSet = new Set(kept);
      const req = [...f.now].filter((c) => !keptSet.has(c));
      const k = req.length;
      if (k > maxSteps) continue;
      if (k === 0 && r === 0) {
        // 头色换了格（H↔S 互换）时旧链的头必须还在 H 上，不然是走进了刚空出来的尾格，交给下面「链格没变」那条路
        if (f.heads.size && ![...f.heads].every((c) => c === C[0])) continue;
        out.push({ chain: C, steps: 0, extra: 0, debt }); // 链格没多没少（只是头色、身色换了）
        continue;
      }
      const cut = new Set(C.slice(C.length - r));
      if (!req.every((c) => f.added.has(c) || cut.has(c))) continue;
      const extra = req.filter((c) => !f.added.has(c)).length;
      if (extra && extra === k) continue;
      const ate = req.filter((c) => f.prevClass(c) === food).length;
      const d = debt + k - r - ate;
      if (Math.abs(d) > 1) continue;
      if (k === 0) {
        out.push({ chain: kept, steps: 0, extra, debt: d });
        continue;
      }
      // 新长出的 k 格排成路：最后一格挨着原来的头
      const order = (p, left) => {
        if (!left.length) {
          const chain = [...p, ...kept];
          if (adj(p.at(-1), C[0]) && [...f.heads].every((c) => c === chain[0])) out.push({ chain, steps: k, extra, debt: d });
          return;
        }
        for (let i = 0; i < left.length; i++) {
          if (p.length && !adj(p.at(-1), left[i])) continue;
          order([...p, left[i]], [...left.slice(0, i), ...left.slice(i + 1)]);
        }
      };
      order([], req);
    }
    return out;
  }

  /** 只剩一条链是 ok，不然 unsure。 */
  function report(steps) {
    const n = new Set(cands.map((c) => c.chain.join(","))).size;
    if (n === 1) return { state: "ok", chain: cands[0].chain, steps };
    // 几条都对得上画面，但最省的只有一条（别的用到了例外：头钻进刚空出来的尾格、新格不在 diff 里）：按最省的走。
    // 代价只从上次「准」以后算（keep 里减掉最低的、只剩一条时归零），真链很久以前用过的例外不拖累它。
    // 那些例外的解释往后也一直对得上，等它们自己消失要等很久（12-20 模拟：吃完一个点后一直拿不准，直走撞死）。
    if (cands.length > 1 && cands[0].cost < cands[1].cost) return { state: "ok", chain: cands[0].chain, steps, likely: true };
    return { state: "unsure", why: `${n} 种串法`, steps };
  }

  /** 收下一批候选（去重、按代价排；太多就从当帧重新串）。回 false 表示要重新串。 */
  function keep(list) {
    const seen = new Map();
    for (const n of list) {
      const key = n.chain.join(",");
      const old = seen.get(key);
      if (!old || n.cost < old.cost || (n.cost === old.cost && Math.abs(n.debt) < Math.abs(old.debt))) seen.set(key, n);
    }
    const next = [...seen.values()].sort((a, b) => a.cost - b.cost);
    if (next.length > maxCands) return false;
    const low = next.length ? next[0].cost : 0;
    const one = new Set(next.map((c) => c.chain.join(","))).size === 1;
    for (const c of next) c.cost = one ? 0 : c.cost - low;
    cands = next;
    return true;
  }

  /**
   * 喂一帧（live 回的 grid：{rows, diff}）。回 {state: "ok"|"unsure"|"lost"|"none", chain?, steps, why?}
   *   steps：这一帧链走了几格（最可信的候选都同意时才有，不然 null）；chain 只有 ok 时有。
   */
  function feed({ rows, diff }) {
    const now = new Set(cellsOf(rows, isChain));
    const heads = head ? cellsOf(rows, (ch) => ch === head) : [];
    const restart = (why) => {
      cands = null;
      if (!now.size) return { state: why ? "lost" : "none", why: why || "没有链格", steps: null };
      const known = !heads.length && now.has(o.first) ? [o.first] : heads;
      o.first = null;
      const ps = paths([...now], known);
      if (ps && ps.length) cands = ps.map((chain) => ({ chain, cost: 0, debt: 0 }));
      if (why) return { state: "lost", why, steps: null };
      if (!cands) return { state: "unsure", why: ps ? "串不成一条" : "串法太多", steps: null };
      const r = report(0);
      return r.state === "ok" ? r : { ...r, why: `第一帧${r.why}`, steps: null };
    };
    // 这一帧刚消失的点留到链下一次走（同一帧里链也走了一步时，不能跟着这一步一起清掉：头要下一步才盖上去）
    const vanished = diff.filter(([, , a, b]) => a === food && !isChain(b)).map(([r, c]) => r * cols + c);
    for (const c of vanished) gone.add(c);
    if (!cands) return restart(null);
    if (!diff.some(([, , a, b]) => isChain(a) !== isChain(b))) {
      // 链格一格没变：可能没走；也可能头挨着尾，一步步走进刚空出来的尾格（链转了一圈里的几格），画面一样
      const list = [];
      for (const C of cands) {
        list.push({ ...C, steps: 0 });
        const L = C.chain.length;
        if (L < 4 || !adj(C.chain[L - 1], C.chain[0])) continue;
        for (let k = 1; k <= Math.min(maxSteps, L - 1); k++) {
          const chain = [...C.chain.slice(L - k), ...C.chain.slice(0, L - k)];
          if (heads.every((c) => c === chain[0])) list.push({ chain, cost: C.cost + k, debt: C.debt, steps: k });
        }
      }
      if (!keep(list)) return restart(null);
      const steps = new Set(cands.map((c) => c.steps));
      return report(steps.size === 1 ? [...steps][0] : null);
    }
    const was = new Map(diff.map(([r, c, a]) => [r * cols + c, a]));
    const f = {
      now,
      heads: new Set(heads),
      unknown: new Set(cellsOf(rows, (ch) => ch === "?")),
      added: new Set(diff.filter(([, , a, b]) => !isChain(a) && isChain(b)).map(([r, c]) => r * cols + c)),
      prevClass: (c) => (gone.has(c) ? food : was.get(c) ?? classAt(rows, c)),
    };
    const list = [];
    for (const C of cands) for (const n of advance(C.chain, C.debt, f)) list.push({ chain: n.chain, cost: C.cost + n.extra, steps: n.steps, debt: n.debt });
    gone.clear();
    for (const c of vanished) if (!now.has(c)) gone.add(c);
    if (!list.length) {
      const nNew = f.added.size;
      return restart(nNew > maxSteps ? `一帧多出 ${nNew} 格链` : "新链格接不上原来的头或尾");
    }
    if (!keep(list)) return restart(null);
    const steps = new Set(cands.map((c) => c.steps));
    return report(steps.size === 1 ? [...steps][0] : null);
  }
  return { feed };
}

// 对每个合法第一步，模拟走到食物，吃完还能通到尾巴才追。
// 没有安全路径时沿尾巴绕行，最后按可达空地大小选方向。
// 一步踩进尾巴正要让开的那格（追尾踩点）只在别处没有像样的路时才走：链认出来的长度会差一格（画面上尾巴先消失、头后出现），
// 按键也可能早一步生效，「尾巴恰好让开」常常差一格就是撞（12-20 真机：右边一大片空地，却贴着尾巴往上钻）。
// 四面都是身子也不放弃：往最快让开的那格走（离尾巴最近），撑到真撞为止。
export function steer(rows, snake, wrap=false) {
  const w = rows[0].length, cells = rows.join(""), food = cells.indexOf("F");
  const neighbors = p => adjacent(p,w,cells.length,wrap);
  const heading = neighbors(snake[1]).indexOf(snake[0]);
  function search(body, target, blockFood = false) {
    const prev = new Int32Array(cells.length).fill(-1);
    for (const p of body) prev[p] = -2;
    if (blockFood && food >= 0) prev[food] = -2;
    if (target === body.at(-1)) prev[target] = -1;
    const q = [body[0]];
    for (let i = 0; i < q.length; i++) {
      for (const p of neighbors(q[i])) {
        if (p < 0 || prev[p] !== -1 || cells[p] === "#") continue;
        prev[p] = q[i];
        q.push(p);
      }
    }
    const path = [];
    if (target >= 0 && prev[target] >= 0) {
      for (let p = target; p !== body[0]; p = prev[p]) path.push(p);
    }
    return { path, area: q.length };
  }
  const escape = (b, avoid) => search(b, b.at(-1), avoid);
  const moves = [];
  neighbors(snake[0]).forEach((p, i) => {
    if (p < 0 || cells[p] === "#" || p === snake[1] || snake.slice(0, -1).includes(p)) return;
    const ate = p === food;
    const next = [p, ...snake];
    if (!ate) next.pop();
    const route = ate ? [] : search(next, food).path;
    let score = 0;
    if (ate || route.length) {
      // 路按终点到起点存放；到食物的最后一步不收尾。
      const grown = [...route, ...next].slice(0, snake.length + 1);
      if (escape(grown, false).path.length || grown.length === cells.replaceAll("#", "").length) {
        score = 10 * cells.length - route.length;
      }
    }
    if (!score) {
      const { path, area } = escape(next, !ate);
      score = path.length ? 3 * cells.length + path.length : area;
    }
    // 追尾踩点：分数压到「通不到尾巴、但可走空地有一个身长」的档以下
    if (!ate && p === snake.at(-1)) score = Math.min(score, snake.length - 0.5);
    moves.push({ score, key: ["up", "down", "left", "right"][i], straight: i === heading });
  });
  if (!moves.length) neighbors(snake[0]).forEach((p, i) => {
    const at = snake.indexOf(p);
    if (p >= 0 && cells[p] !== "#" && p !== snake[1]) moves.push({ score: at - snake.length, key: ["up", "down", "left", "right"][i], straight: i === heading, last: true });
  });
  return moves.sort((a, b) => b.score - a.score || Number(b.straight) - Number(a.straight))[0];
}

let tracker, trackerOpts, previous, lastHead, lastChain;
/**
 * 备用键：照这一步的决定（line：straight 或 key 方向）走完以后，再往后 steps 步各往哪转（不转是 null）；推不下去就停。
 * 宿主在下一帧该到还没到时照它们一格一格按（then），卡一下不至于错过拐弯。参数同 choose，要紧跟在同一帧的 choose 后面调。
 */
export function backup({ grid, lead = 0, ahead, queued, wrap = false }, line, steps = 3) {
  const chain = lastChain;
  if (!chain || !(line === "straight" || line.startsWith("key "))) return [];
  const w = grid[0].length, n = grid.length * w, dirs = ["up","down","left","right"];
  let cells = grid.join("");
  let dir = queued && !ahead ? dirs.indexOf(queued) : adjacent(chain[1],w,n,wrap).indexOf(chain[0]);
  let future = chain;
  const step = (d) => {
    const next = adjacent(future[0],w,n,wrap)[d];
    if (next<0 || next>=n || future.slice(0,-1).includes(next) || cells[next]==="#") return false;
    const grow = cells[next]==="F";
    if (grow) cells = cells.slice(0, next) + "." + cells.slice(next + 1);
    future = [next, ...future];
    if (!grow) future.pop();
    return true;
  };
  const mine = line.startsWith("key ") ? dirs.indexOf(line.slice(4)) : null;
  for (let j = 1; j <= lead + 1; j++) {
    for (const a of ahead ?? []) if (a.at <= j) dir = dirs.indexOf(a.key);
    if (j === lead + 1 && mine != null) dir = mine;
    if (!step(dir)) return [];
  }
  const out = [];
  for (let k = 0; k < steps; k++) {
    const projected = [];
    const flat = cells.replace(/[HS]/g, ".");
    for (let r = 0; r < grid.length; r++) projected.push(flat.slice(r * w, r * w + w));
    const turn = steer(projected, future, wrap);
    if (!turn) break;
    const d = dirs.indexOf(turn.key);
    out.push(turn.straight ? null : turn.key);
    if (!step(d)) break;
  }
  while (out.length && out.at(-1) == null) out.pop();
  return out;
}
/**
 * 照现在的方向和还在路上的键（ahead）再走 lead + 1 步会不会撞上（盘外、墙、身子）。
 * main.mjs 拿它决定：还有键没生效、本来不该再按时，要撞了也照样按避让的键。参数同 choose，紧跟在同一帧的 choose 后面调。
 */
export function blocked({ grid, lead = 0, ahead, queued, wrap = false }) {
  const chain = lastChain;
  if (!chain) return false;
  const w = grid[0].length, n = grid.length * w, dirs = ["up","down","left","right"], cells = grid.join("");
  let dir = queued && !ahead ? dirs.indexOf(queued) : adjacent(chain[1],w,n,wrap).indexOf(chain[0]);
  let future = chain;
  for (let j = 1; j <= lead + 1; j++) {
    for (const a of ahead ?? []) if (a.at <= j) dir = dirs.indexOf(a.key);
    const next = adjacent(future[0],w,n,wrap)[dir];
    if (next<0 || next>=n || future.slice(0,-1).includes(next) || cells[next]==="#") return true;
    future = [next, ...future];
    if (cells[next] !== "F") future.pop();
  }
  return false;
}
/**
 * 直走一步以后正对着墙或身子（再下一步非转不可）：那一转的键晚一步生效就撞了（按键常落在换格的边上，晚一步不少见）。
 * 现在就转一样好（分数差不出两步路、也通得到尾巴）时现在转；直走是去吃点的另当别论（分数差得多，留着直走）。
 */
function roomy(rows, body, mv, wrap) {
  if (!mv?.straight) return mv;
  const w = rows[0].length, cells = rows.join(""), n = cells.length, d = ["up","down","left","right"].indexOf(mv.key);
  const next = adjacent(body[0],w,n,wrap)[d], beyond = next < 0 ? -1 : adjacent(next,w,n,wrap)[d];
  if (next < 0 || (beyond >= 0 && cells[beyond] !== "#" && !body.slice(0, -2).includes(beyond))) return mv;
  const shut = cells.slice(0, next) + "#" + cells.slice(next + 1);
  const alt = steer(shut.match(new RegExp(`.{${w}}`, "g")), body, wrap);
  return alt && !alt.straight && alt.score > 3 * n && alt.score >= mv.score - 2 ? alt : mv;
}
/**
 * 转弯键晚一步生效（多直走一格才转）还活得下来吗：那一格、转进去的那格都空着（尾巴那格也不算空，见 steer），
 * 从那里还通得到尾巴或能安全吃点。活不下来、又有别的走法晚一步也不要紧（直走本来就不怕晚）就换那个；
 * 都不行照原样（12-20 真机：点在身子围出的一格宽口袋里，往下拐的键晚了一格，进了口袋另一头被困）。
 */
function late(rows, body, key, wrap) {
  const w = rows[0].length, cells = rows.join(""), n = cells.length, dirs = ["up","down","left","right"];
  const heading = adjacent(body[1],w,n,wrap).indexOf(body[0]), d = dirs.indexOf(key);
  const on = adjacent(body[0],w,n,wrap)[heading];
  if (on < 0 || cells[on] === "#" || body.slice(0,-1).includes(on)) return true; // 直走就撞：晚了怎么都一样
  const further = cells[on] === "F" ? [on, ...body] : [on, ...body.slice(0,-1)];
  const later = adjacent(on,w,n,wrap)[d];
  if (later < 0 || cells[later] === "#" || further.includes(later)) return false;
  const after = cells[later] === "F" ? [later, ...further] : [later, ...further.slice(0,-1)];
  const left = cells[on] === "F" || cells[later] === "F" ? rows.map(r => r.replace("F", ".")) : rows;
  return (steer(left, after, wrap)?.score ?? 0) > 3 * n;
}
function firm(rows, body, mv, wrap) {
  if (mv.straight || late(rows, body, mv.key, wrap)) return mv;
  const n = rows.length * rows[0].length;
  const w = rows[0].length, cells = rows.join(""), dirs = ["up","down","left","right"];
  let best = null;
  adjacent(body[0],w,n,wrap).forEach((p, i) => {
    if (dirs[i] === mv.key || p < 0) return;
    // 只留第 i 个方向：把另外几个方向的格子都堵上，看 steer 给这一步打几分
    let only = cells;
    adjacent(body[0],w,n,wrap).forEach((q, j) => { if (j !== i && q >= 0 && !body.includes(q)) only = only.slice(0, q) + "#" + only.slice(q + 1); });
    const alt = steer(only.match(new RegExp(`.{${w}}`, "g")), body, wrap);
    if (!alt || alt.last || alt.key !== dirs[i] || alt.score <= 3 * n) return;
    // 换上的也得经得起晚一步：直走的「晚一步」就是再直走一格（前面得再空一格，不然下一步非转不可，那一键晚了一样撞）
    if (!late(rows, body, alt.key, wrap)) return;
    if (!best || alt.score > best.score) best = alt;
  });
  return best ?? mv;
}
export function choose({ round, grid, hasHead, lead=0, queued, ahead, wrap=false, cautious=false, again=false, first=null }) {
  if (round === 1) { tracker = null; lastChain = null; }
  if (!Array.isArray(grid) || grid.length < 2 || grid.length > 64 ||
      !grid.every(r => typeof r === "string" && r.length === grid[0].length && /^[.SHF#]{2,64}$/.test(r))) return "wait";
  const cells = grid.join("");
  if ((cells.match(/H/g) ?? []).length !== Number(!!hasHead) ||
      cells.indexOf("F") !== cells.lastIndexOf("F")) return "wait";
  if (!tracker) {
    trackerOpts = { rows:grid.length, cols: grid[0].length, wrap, head: hasHead ? "H" : null, first };
    tracker = chainTracker(trackerOpts);
    previous = null;
    lastHead = null;
  }
  // 中途认出四边相通（宿主帧里带 wrap）：已经跟住的链接着用，之后按环绕连（chainTracker 每次判相邻都看 o.wrap）
  trackerOpts.wrap = wrap;
  // 宿主忙时只保留最新帧，按实际收到的两帧重算 diff。
  const diff = [];
  if (previous) grid.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      if (previous[r][c] !== row[c]) diff.push([r, c, previous[r][c], row[c]]);
    }
  });
  previous = grid;
  const { chain } = tracker.feed({ rows: grid, diff });
  lastChain = null;
  // 头没换格就不重定方向；again（上一个决定宿主没按出去）时照这一帧再定一次
  if (!chain || chain.length < 2 || (chain[0] === lastHead && !again)) return "wait";
  lastHead = chain[0];
  lastChain = chain;
  // 提前 lead 格：按下去的键要走完 lead 格才生效，所以先把链往前推 lead 格（路上已经按了、还没生效的键
  // 按它们各自生效的那一步转），从推完的地方定方向。推的路上撞了就退回按眼前定。
  // 还不知道延迟时（cautious）：最后一刻才转弯不保险，能提前一格转就先转。
  let move = lead>=1 ? undefined : steer(grid, chain, wrap);
  if (lead >= 1 || (cautious && move?.straight && cells.includes("F"))) {
    const w = grid[0].length, n = cells.length, dirs = ["up","down","left","right"];
    let dir = queued && !ahead ? dirs.indexOf(queued) : adjacent(chain[1],w,n,wrap).indexOf(chain[0]);
    let future = chain, eaten = false, ok = true;
    for (let j = 1; j <= Math.max(1, lead); j++) {
      for (const a of ahead ?? []) if (a.at <= j) dir = dirs.indexOf(a.key);
      const next = adjacent(future[0],w,n,wrap)[dir];
      if (next<0 || next>=n || future.slice(0,-1).includes(next) || cells[next]==="#") { ok = false; break; }
      if (lead<1) {
        const beyond=adjacent(next,w,n,wrap)[dir];
        if (beyond>=0 && cells[beyond]!=="#" && !chain.slice(0,-1).includes(beyond)) return "straight";
      }
      const grow = !eaten && cells[next]==="F";
      if (grow) eaten = true;
      future = [next, ...future];
      if (!grow) future.pop();
    }
    if (ok) {
      const projected=grid.map(row=>row.replace(/[HS]/g,"."));
      if (eaten) projected.forEach((row,i)=>{ projected[i]=row.replace("F","."); });
      const turn=steer(projected,future,wrap);
      if (turn && !turn.last && lead>=1) { // 推完以后四面是身子（last）：照眼前重定，不照它按
        const mv=roomy(projected,future,turn,wrap);
        if (mv.straight) return "straight";
        // 按键常落在换格的边上，提前量取的是晚的那种；这一键也可能早一步生效。早一步转进墙、身子（或成了掉头）时，
        // 能再直走一格、而且从那一格还有不撞的走法（照样往这边转，或推进一格后还有通得到尾巴的走法）才这一帧先不转，
        // 下一格再定（那时早一步就是现在要转的地方）；直走进死角就照转，宁可赌早一步
        const back=future.slice(1), d=dirs.indexOf(mv.key), early=adjacent(back[0],w,n,wrap)[d];
        const heading=adjacent(future[1],w,n,wrap).indexOf(future[0]);
        const bad=early<0 || cells[early]==="#" || back.includes(early);
        const on=adjacent(future[0],w,n,wrap)[heading];
        if (bad && on>=0 && cells[on]!=="#" && !future.slice(0,-1).includes(on)) {
          const further=[on, ...future.slice(0,-1)], later=adjacent(on,w,n,wrap)[d];
          const turnable=later>=0 && cells[later]!=="#" && !further.includes(later);
          if (turnable || steer(projected,further,wrap)?.score > 3*n) return "straight";
        }
        return "key "+firm(projected,future,mv,wrap).key;
      }
      if (turn && !turn.last && !turn.straight) {
        const early=adjacent(chain[0],w,n,wrap)[dirs.indexOf(turn.key)];
        if (early>=0 && cells[early]!=="#" && !chain.includes(early)) return "key "+turn.key;
      }
    }
  }
  if (lead>=1) {
    move=steer(grid,chain,wrap);
    // 照提前量往前推就撞（前面不到 lead 格就是墙、身子）：直走等于等死，现在就转，指望这一键早生效
    // （12-20 模拟：提前量估成 2、实际 1，贴着墙直走了一格，转弯键还没生效就出了界）
    if (move?.straight) {
      const w=grid[0].length, n=cells.length, d=["up","down","left","right"].indexOf(move.key);
      let p=chain[0], hit=false;
      for (let j=0; j<lead && !hit; j++) { p=adjacent(p,w,n,wrap)[d]; hit=p<0 || cells[p]==="#" || chain.slice(0,-1-j).includes(p); }
      if (hit) {
        const next=adjacent(chain[0],w,n,wrap)[d];
        const shut=next<0 ? cells : cells.slice(0,next)+"#"+cells.slice(next+1);
        const alt=steer(shut.match(new RegExp(`.{${w}}`,"g")),chain,wrap);
        if (alt && !alt.last && !alt.straight) move=alt;
      }
    }
  }
  if (move) move=roomy(grid,chain,move,wrap);
  if (move && !move.straight) move=firm(grid.map(row=>row.replace(/[HS]/g,".")),chain,move,wrap);
  if (!move) return "straight"; // 四面是墙（steer 连身子都算上了）：没有键可按
  return move.straight ? "straight" : "key " + move.key;
}
