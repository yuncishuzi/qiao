// 叠层消除的解法（解法包 slot）：只能点最上面的块，点了进收集槽，槽里三个一样的消掉，槽满就输。
// 标准输入读宿主的局面 JSON（tiles：[{id, type, top, box, under, z}]，under 是它直接压着的块；slot：槽里的字母，「?」看不清；
// slotCap：槽一共几格，不知道按 7），标准输出写一行或几行 click #id（几行是一次连着点，最多 6 行）。不用参数。只用 node 自带的东西，不读写文件。
// 有 under（或 box、z）时往后搜几步（拿掉哪块露出哪块；被压着看不出的块按「每种是 3 的倍数」猜几遍，投票），
// 没有或搜不出来时按种类计数挑。
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { check } from "./check.mjs";

const CAP = 7;
const STEP_MS = 200;
const BEAM = 120;
const DEPTH = 15;
const known = (t) => typeof t === "string" && t !== "" && t !== "?";

/** 每块能点的块打分，回分最高的那块（doubt：under 里说还被压着的，多半认错了，往后放）。 */
export function choose(tiles, slot, cap, doubt = new Set()) {
  const len = slot.length;
  const free = cap - len;
  const inSlot = new Map();
  for (const t of slot) if (known(t)) inSlot.set(t, (inSlot.get(t) ?? 0) + 1);
  const top = new Map();
  const all = new Map();
  let unknown = 0;
  for (const x of tiles) {
    if (!known(x.type)) { unknown += 1; continue; }
    all.set(x.type, (all.get(x.type) ?? 0) + 1);
    if (x.top) top.set(x.type, (top.get(x.type) ?? 0) + 1);
  }
  let pick = null;
  let best = -Infinity;
  for (const x of tiles) {
    if (!x.top) continue;
    let v;
    if (known(x.type)) {
      const k = (inSlot.get(x.type) ?? 0) % 3;
      const need = 3 - k;
      const avail = top.get(x.type) ?? 0;
      if (k === 2) v = 1000 + avail;
      // 露在上面的就够凑齐三个、槽也放得下：先凑这个，差得少的先。
      else if (avail >= need && need <= free) v = 500 - 50 * need + 5 * avail + (all.get(x.type) ?? 0);
      else {
        // 凑不齐的：先配成对的、总数多的；会把槽挤到只剩一格（或满）的往后放。
        v = 40 * k + 3 * (all.get(x.type) ?? 0) + avail;
        // 槽里的加上盘上的（被压着的也算）都凑不够三个：配它的在看不到的地方，先别放；盘上一块看不清的都没有时更别放。
        const short = 3 - k - (all.get(x.type) ?? 0);
        if (short > 0) v -= (unknown ? 60 : 200) * short;
        if (len + 1 >= cap) v -= 2000;
        else if (len + 1 >= cap - 1) v -= 300;
      }
    } else {
      // 看不清是什么的：没别的可点再点。
      v = 5;
      if (len + 1 >= cap) v -= 2000;
      else if (len + 1 >= cap - 1) v -= 300;
    }
    if (doubt.has(String(x.id))) v -= 5000;
    if (v > best) { best = v; pick = x; }
  }
  return pick;
}

/**
 * 往后搜的参数，离线模拟器（scripts/desktop/slot-bench）上按胜率调的。
 * beam：每一层留几个局面；depth：最多搜几层；ms：一步最多想多久；samples：看不出的块猜几遍；lazy：搜出来的一串里先走能早消掉的。
 * 局面的分：len 槽里每一块扣的；near 槽只剩一格扣的；moves 能点的块每块加的；
 * pair 槽里的种类、露着的够凑齐，每块加的；stuck 槽里的种类、露着的凑不齐，每块扣的；triple 槽里没有、露着就有三个的种类加的。
 */
export const K = { beam: 120, depth: 15, ms: STEP_MS, len: 8, near: 40, moves: 1, pair: 5, stuck: 6, triple: 2, lazy: 1, samples: 4, batch: 6 };

/**
 * 往后搜几步：拿掉的块都记着，一块压着它的块（coveredBy）全拿掉了就算露出来。
 * 每一层留分最高的 K.beam 个局面，到 K.depth 层或时间到为止；回接下来点的几块（一般一块，K.batch 大于 1 时开头几块现在就露着的一起回），搜不出来回 null。
 * 压着的关系：under 反过来，再加外框重叠、z 更高的。能不能点以 top 为准；top 但还有块压着它的（多半认错了）先不点。
 * 没有谁压着、又不是 top 的块（关系认漏了）不当会露出来。
 */
export function plan(tiles, slot, cap, ms = K.ms, batchLimit = K.batch) {
  const N = tiles.length;
  const index = new Map(tiles.map((x, i) => [String(x.id), i]));
  const coveredBy = Array.from({ length: N }, () => []);
  let edges = 0;
  tiles.forEach((x, i) => {
    for (const u of Array.isArray(x.under) ? x.under : []) {
      const j = index.get(String(u));
      if (j !== undefined && j !== i && !coveredBy[j].includes(i)) { coveredBy[j].push(i); edges += 1; }
    }
  });
  // 外框重叠、叠得更高的也当压着（under 认漏的补上；被压着却标成 top 的多半也能看出来）。
  const boxOf = (x) => (Array.isArray(x.box) && x.box.length === 4 && x.box.every(Number.isFinite) && Number.isFinite(x.z) ? x.box : null);
  const boxes = tiles.map(boxOf);
  for (let i = 0; i < N; i += 1) {
    const a = boxes[i];
    if (!a) continue;
    for (let j = 0; j < N; j += 1) {
      const b = boxes[j];
      if (!b || tiles[i].z <= tiles[j].z || coveredBy[j].includes(i)) continue;
      const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
      const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
      if (w > 0 && h > 0 && w * h > 0.1 * Math.min(a[2] * a[3], b[2] * b[3])) { coveredBy[j].push(i); edges += 1; }
    }
  }
  if (!edges) return null;
  const over = Array.from({ length: N }, () => []);
  coveredBy.forEach((c, j) => { for (const i of c) over[i].push(j); });
  const types = new Map();
  const seen = tiles.map((x) => {
    if (!known(x.type)) return -1;
    if (!types.has(x.type)) types.set(x.type, types.size);
    return types.get(x.type);
  });
  for (const t of slot) if (known(t) && !types.has(t)) types.set(t, types.size);
  const T0 = types.size;
  const root = tiles.map((x, i) => Boolean(x.top) && !coveredBy[i].length);
  const slotKnown = [];
  let fixed = 0;
  for (const t of slot) {
    if (known(t)) slotKnown.push(types.get(t));
    else fixed += 1;
  }
  // 组合哈希给局面去重（伪随机数是定的，结果每次一样）。
  let seed = 0x9e3779b9;
  const rnd = () => { seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0; return seed; };
  const zob = Array.from({ length: N }, rnd);
  const zob2 = Array.from({ length: N }, rnd);
  const deadline = Date.now() + ms;
  // 被压着、看不出是什么的块。
  const blind = [];
  seen.forEach((t, i) => { if (t < 0 && coveredBy[i].length) blind.push(i); });
  if (!K.samples || !blind.length) {
    const r = search(seen, T0, deadline);
    return r ? batch(r.seq) : null;
  }
  // 看不出的块猜几遍：每种块总数是 3 的倍数，看得到的（槽里 + 盘上）凑不满 3 的倍数的，差的那几块多半就在看不出的块里；
  // 剩下的看不出的块当成新的种类（三个一组）。每猜一遍搜一次，第一步投票（猜的块不会当第一步点）。
  const count = new Array(T0).fill(0);
  for (const t of slotKnown) count[t] += 1;
  for (const t of seen) if (t >= 0) count[t] += 1;
  const short = [];
  count.forEach((c, t) => { for (let k = (3 - (c % 3)) % 3; k > 0; k -= 1) short.push(t); });
  const votes = new Map();
  const seqs = new Map();
  let first = null;
  for (let s = 0; s < K.samples; s += 1) {
    const pool = short.slice();
    let T = T0;
    while (pool.length < blind.length) { pool.push(T, T, T); T += 1; }
    for (let i = pool.length - 1; i > 0; i -= 1) {
      const j = rnd() % (i + 1);
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const type = seen.slice();
    blind.forEach((i, k) => { type[i] = pool[k]; });
    // 每一遍分到的时间一样（最后一遍用到截止）。
    const end = s === K.samples - 1 ? deadline : Math.min(deadline, Date.now() + (deadline - Date.now()) / (K.samples - s));
    const r = search(type, T, end);
    if (!r) continue;
    if (first === null) first = r.i;
    votes.set(r.i, (votes.get(r.i) ?? 0) + 1);
    if (!seqs.has(r.i)) seqs.set(r.i, r.seq);
    // 平票沿用先出现的候选。剩余样本即使全投给别的目标也无法改变首选时，保留首次路径即可。
    const n = votes.get(r.i);
    if (2 * n > K.samples || (r.i === first && 2 * n === K.samples)) break;
    if (Date.now() > deadline) break;
  }
  if (first === null) return null;
  let pick = first;
  for (const [i, n] of votes) if (n > votes.get(pick)) pick = i;
  return batch(seqs.get(pick));

  /**
   * 一次点几块（用户 12-19：算好了一次点几下，不要每点一下都重新看画面）：沿着搜出来那一串的开头往后推槽，
   * 点的都得是现在就露在最上面、认得出种类的块（不靠前面点掉才露出来的、不是猜的），推的时候槽里始终至少空一格，最多 K.batch 块。
   * 停在哪一步：最后一步正好消掉一组、槽里至少空两格；够不上就只点第一块（和一块一块走一样）。
   */
  function batch(seq) {
    const sl = new Map();
    let len = fixed;
    for (const t of slotKnown) sl.set(t, (sl.get(t) ?? 0) + 1);
    for (const [t, n] of sl) { sl.set(t, n % 3); len += n % 3; }
    let stop = 1;
    for (let p = 0; p < seq.length && p < batchLimit; p += 1) {
      const i = seq[p];
      if (p > 0 && (!root[i] || seen[i] < 0)) break;
      const n = (sl.get(seen[i]) ?? 0) + 1;
      const cleared = n === 3;
      sl.set(seen[i], n % 3);
      len = cleared ? len - 2 : len + 1;
      if (len > cap - 1) break;
      // 只停在正好消掉一组的那一步：一批末尾放进去的单块，等看了新露出来的块再放（模拟器上：停在空两格处，难档胜率掉了一成）。
      if (cleared && cap - len >= 2) stop = p + 1;
    }
    return seq.slice(0, stop).map((i) => tiles[i]);
  }

  /** 照这份种类（type：每块的种类号，-1 是看不出的；T：种类数）往后搜，回第一步 {i, v}，搜不出来回 null。 */
  function search(type, T, end) {
    const slot0 = new Uint8Array(T);
    for (const t of slotKnown) slot0[t] += 1;
    for (let t = 0; t < T; t += 1) slot0[t] %= 3;
    const len0 = fixed + slot0.reduce((a, b) => a + b, 0);
    if (len0 >= cap) return null;
    const open = (st, i) => !st.gone[i] && type[i] >= 0 && (root[i] || (coveredBy[i].length > 0 && st.left[i] === 0));
    // 每个局面记着每种露着几块（avail）、能点的有几块（moves，露出来但看不出是什么的也算一条路），拿掉一块时跟着改。
    const score = (slot, avail, moves, len) => {
      let v = -K.len * len + K.moves * moves;
      if (len === cap - 1) v -= K.near;
      for (let t = 0; t < T; t += 1) {
        const k = slot[t];
        if (k) v += avail[t] >= 3 - k ? K.pair * k : -K.stuck * k;
        else if (avail[t] >= 3) v += K.triple;
      }
      return v;
    };
    const start = { gone: new Uint8Array(N), left: Int16Array.from(coveredBy, (c) => c.length), slot: slot0, avail: new Uint8Array(T), moves: 0, len: len0, hash: 0, hash2: 0, done: 0, prev: null, move: -1, first: -1 };
    for (let i = 0; i < N; i += 1) {
      if (open(start, i)) { start.avail[type[i]] += 1; start.moves += 1; }
      else if (type[i] < 0 && coveredBy[i].length && start.left[i] === 0) start.moves += 1;
    }
    // 拿掉一块以后的样子：先只在草稿上算分，进了这一层的 beam 才真的复制一份。
    const avail1 = new Uint8Array(T);
    const slot1 = new Uint8Array(T);
    const apply = (st, i, avail, slot) => {
      avail.set(st.avail);
      slot.set(st.slot);
      const t = type[i];
      avail[t] -= 1;
      slot[t] = (slot[t] + 1) % 3;
      let moves = st.moves - 1;
      for (const j of over[i]) {
        if (st.left[j] !== 1 || st.gone[j]) continue;
        moves += 1;
        if (type[j] >= 0) avail[type[j]] += 1;
      }
      return moves;
    };
    let beam = [start];
    let best = null;
    for (let depth = 0; depth < K.depth && beam.length; depth += 1) {
      const next = new Map();
      for (const st of beam) {
        for (let i = 0; i < N; i += 1) {
          if (!open(st, i)) continue;
          const len = st.slot[type[i]] === 2 ? st.len - 2 : st.len + 1;
          if (len >= cap) continue;
          // 拿掉了哪几块定了，槽里是什么也就定了：两个组合哈希拼起来当键。
          const hash = (st.hash ^ zob[i]) >>> 0;
          const hash2 = (st.hash2 ^ zob2[i]) >>> 0;
          const key = hash * 2097152 + (hash2 & 2097151);
          if (next.has(key)) continue;
          const moves = apply(st, i, avail1, slot1);
          const v = st.done + 1 === N ? Infinity : score(slot1, avail1, moves, len);
          next.set(key, { prev: st, move: i, len, hash, hash2, v, first: st.first < 0 ? i : st.first });
        }
        if (Date.now() > end) break;
      }
      const kids = [...next.values()];
      // 没有活路了，或者时间到了（第一层之外不再给这一层打分，用上一层的）。
      if (!kids.length || (best && Date.now() > end)) break;
      kids.sort((a, b) => b.v - a.v || a.first - b.first);
      beam = kids.slice(0, K.beam).map((k) => {
        const st = k.prev;
        const i = k.move;
        const avail = new Uint8Array(T);
        const slot = new Uint8Array(T);
        const moves = apply(st, i, avail, slot);
        const gone = st.gone.slice();
        gone[i] = 1;
        const left = st.left.slice();
        for (const j of over[i]) left[j] -= 1;
        return { ...k, gone, left, slot, avail, moves, done: st.done + 1 };
      });
      best = beam[0];
      if (best.v === Infinity || Date.now() > end) break;
    }
    if (!best) return null;
    const path = [];
    for (let s = best; s.prev; s = s.prev) path.push(s.move);
    path.reverse();
    if (!K.lazy) return { i: best.first, v: best.v, seq: path };
    const seq = lazyFirst(path, start);
    return { i: seq[0], v: best.v, seq };

    /**
     * 搜出来的这一串里先走哪一步：同一串换个次序，结果一样，可是先放进槽的块要等很久才凑齐（等的时候槽被占着，
     * 后面看清的块也用不上它）。按「多早能消掉」排：这一块自己凑齐消掉的那一步，或者它露出来的块里最早消掉的那一步，
     * 越早越先走；一直没消掉的放最后。换到最前面以后整串还要走得通（块露着、槽不满），不通就照原来的第一步。
     */
    function lazyFirst(path, st0) {
      const P = path.length;
      const done = new Array(P).fill(Infinity);
      const wait = Array.from({ length: T }, () => []);
      const sl = st0.slot.slice();
      path.forEach((i, p) => {
        const t = type[i];
        wait[t].push(p);
        sl[t] += 1;
        if (sl[t] === 3) {
          for (const q of wait[t]) done[q] = p;
          wait[t] = [];
          sl[t] = 0;
        }
      });
      const at = new Map(path.map((i, p) => [i, p]));
      const pr = done.slice();
      for (let p = P - 1; p >= 0; p -= 1) {
        for (const j of over[path[p]]) {
          const q = at.get(j);
          if (q !== undefined && q > p && pr[q] < pr[p]) pr[p] = pr[q];
        }
      }
      const order = path.map((_, p) => p).filter((p) => open(st0, path[p]) && seen[path[p]] >= 0).sort((a, b) => pr[a] - pr[b] || a - b);
      for (const p of order) {
        if (p === 0) return path;
        const seq = [path[p], ...path.slice(0, p), ...path.slice(p + 1)];
        if (walks(seq, st0)) return seq;
      }
      return path;
    }

    /** 照这个次序走得通吗：每一步的块都露着，槽不满。 */
    function walks(seq, st0) {
      const left = st0.left.slice();
      const gone = st0.gone.slice();
      const sl = st0.slot.slice();
      let len = st0.len;
      for (const i of seq) {
        if (!open({ gone, left }, i)) return false;
        gone[i] = 1;
        for (const j of over[i]) left[j] -= 1;
        sl[type[i]] += 1;
        len += 1;
        if (sl[type[i]] === 3) { sl[type[i]] = 0; len -= 3; }
        if (len >= cap) return false;
      }
      return true;
    }
  }
}

/** 连着几轮槽读不出来（常驻时跨轮记着）。 */
let blind = 0;
/** 这一局看到过的槽格数 → 次数（槽里有块时才记：空槽量不准）。 */
let caps = new Map();

/** 槽有几格：这一局槽里有块、还没满时读到过的格数取最常见的；没读到过按常见的 7 格，读到的比 7 多照用。 */
function capOf(board, slot) {
  const n = board.slotCap;
  // 格数不比槽里的块多的不记（12-19 实测：7 格的槽块挨着放时，量成和块一样多）。
  // 格数现在按槽长 ÷ 块间距量（量不准回 null），少于 7 格的也记（12-19：以前量不准才只记比 7 多的）。
  if (slot.length >= 1 && Number.isInteger(n) && n > slot.length && n >= 3 && n <= 12) caps.set(n, (caps.get(n) ?? 0) + 1);
  let best = 0;
  let seen = 0;
  for (const [k, v] of caps) if (v > seen || (v === seen && k > best)) [best, seen] = [k, v];
  // 学到的格数已经装满、画面还没输：学错了，至少还有一格。
  if (best) return Math.max(best, slot.length + 1);
  return Number.isInteger(n) && n > slot.length && n >= 3 && n <= 12 ? n : CAP;
}

/** 局面 → 下一步那一行。 */
/** 上一轮点过以后槽里可能剩几块（点成了前 0…k 块）：`Set` 或 null（不核对）。 */
let sizes = null;

/** 槽里的块依次放进 types 的前 0…k 个，每次消掉凑满三个的：可能剩的块数。 */
function after(slot, types, verify) {
  // 批次可能在中途被核对拦下。只接受实际执行前缀能产生的数量。
  const out = new Set();
  let cur = settled(slot);
  if (!verify) out.add(cur.length);
  for (const t of types) {
    if (!known(t)) return verify ? new Set([cur.length + 1, cur.length - 2]) : null;
    if (verify && cur.includes("?")) out.add(cur.length - 2);
    cur = settled([...cur, t]);
    out.add(cur.length);
  }
  return out;
}

/** 槽里每凑满三个同种的就拿掉（正在消的）；「?」不算。 */
function settled(slot) {
  const out = [...slot];
  const n = new Map();
  for (const t of out) if (t !== "?" && t != null) n.set(t, (n.get(t) ?? 0) + 1);
  for (const [t, k] of n) {
    for (let i = 0; i < Math.floor(k / 3) * 3; i += 1) out.splice(out.indexOf(t), 1);
  }
  return out;
}

function finishGroup(tiles, slot, doubt) {
  const counts = new Map();
  for (const t of slot) if (known(t)) counts.set(t, (counts.get(t) ?? 0) + 1);
  for (const [type, count] of [...counts].sort((a, b) => b[1] - a[1])) {
    const options = tiles.filter((x) => x.top && x.type === type && !doubt.has(String(x.id)));
    const need = 3 - count;
    if (options.length >= need) {
      return options.sort((a, b) => (b.under?.length ?? 0) - (a.under?.length ?? 0)).slice(0, need);
    }
  }
  return null;
}

export function step(board, arg, host) {
  // 宿主的核对回话（点完交给包核对，见 check.mjs）：回一行 JSON。
  if (board?.check) return JSON.stringify(check(board, host));
  if (!board?.seen) return "fail 这一轮没读到画面";
  // 新的一局（宿主从第 1 轮数起）：上一局记下的不算。
  if (board.round === 1 || board.resumed) {
    blind = 0;
    caps = new Map();
    sizes = null;
  }
  const tiles = board.tiles;
  if (tiles !== null && tiles !== undefined && !Array.isArray(tiles)) return "fail 块读得不对";
  // 没有块不等于消完了（12-19 复审）：块排成了网格（blocks）不是这种玩法；剩的块太少时宿主不给 tiles。
  // 写 done 会被当成做成了，写 fail 让宿主换回看画面的接着做、核对。
  if (!tiles?.length) {
    if (Array.isArray(board.blocks) && board.blocks.flat().some((v) => v)) return "fail 块排成了网格，不是叠层的局面";
    return "fail 没读到块（剩的块太少时读不出来），消完没有要看画面";
  }
  if (tiles.some((x) => !x || !/^[\w-]{1,20}$/.test(String(x.id ?? "")))) return "fail 有块没有编号";
  // 槽读不全（null：块正飞进去、三个正在消、弹层压着）：不当空槽乱点（12-19 用户：槽读成空，点到满），等一下再看；
  // 连着 3 轮都读不出才说做不下去。读到过（空槽也算）就清零。常驻时跨轮记着，命令行每次都是第一次。
  if (!Array.isArray(board.slot)) {
    blind += 1;
    return blind <= 3 ? "wait 0.3s" : "fail 收集槽读不出来，看画面";
  }
  // 槽里的块数对不上上一轮点的（12-19 实测：槽里摆着 3 块读成空槽，解法一直往里放单块直到放满）：
  // 上一轮槽里的块加上点的前几块，消掉凑满三个的，可能剩几块都算过；读到的不在里面就当没读准，等一下再看（最多 3 次）。
  // 只管读少了的（槽里的块被漏掉、读成空槽）：比最少可能的还少才不信；读多了照常（可能是别处放进去的）。
  if (board.slotCounted) sizes = null; // 槽是核对那边一下一下记着的，不用再按上一轮点的核
  if (board.accuracyFirst && sizes && !sizes.has(settled(board.slot).length)) {
    blind += 1;
    return blind <= 3 ? "wait 0.3s" : "fail 上一步的结果和预期不符，先核对收集槽";
  }
  if (!board.accuracyFirst && sizes && settled(board.slot).length < Math.min(...sizes) && blind < 3) {
    blind += 1;
    return "wait 0.3s";
  }
  // 槽里凑满三个的那种正在消（12-19 实测：截在消的动画前，槽里三只手套还摆着，解法当槽占了三格）：先拿掉。
  const slot = settled(board.slot);
  // 槽有几格：开局空槽量不准（12-19 实测：7 格认成 5、6 格），点进第一块后再从槽长算（用户 12-19）。
  const cap = capOf(board, slot);
  if (slot.length >= cap) return "fail 收集槽已经满了";
  const ids = new Set(tiles.map((x) => String(x.id)));
  const doubt = new Set();
  for (const x of tiles) for (const u of Array.isArray(x.under) ? x.under : []) if (ids.has(String(u)) && String(u) !== String(x.id)) doubt.add(String(u));
  // 只剩一格时，搜索无解不能退回到按分数硬选。等飞入和消除结束，再确认能否直接消掉。
  if (slot.length === cap - 1) {
    const clears = tiles.find((x) => x.top && !doubt.has(String(x.id)) && known(x.type)
      && slot.filter((t) => t === x.type).length === 2);
    if (!clears) {
      blind += 1;
      return blind === 1 ? "wait 0.3s" : "fail 收集槽只剩一格，没有能直接消除的块。先检查辅助工具，不能确认免费可用就先问用户";
    }
    blind = 0;
    sizes = after(slot, [clears.type], board.accuracyFirst);
    return `click #${clears.id}`;
  }
  blind = 0;
  // 优先收回已占用的空间。同等条件下先处理槽里较早出现的类别。
  // 仅用当前可操作的目标，不依赖揭开后猜测的类别。
  const picks = (board.accuracyFirst && finishGroup(tiles, slot, doubt))
    || plan(tiles, slot, cap, board.accuracyFirst ? K.ms * 2 : K.ms, board.accuracyFirst ? 3 : K.batch);
  const chosen = picks?.length ? picks : [choose(tiles, slot, cap, doubt)].filter(Boolean);
  if (!chosen.length) { sizes = null; return "fail 没有露在最上面能点的块"; }
  // 未知块也占格。若它恰好参与消除，连续几轮确认后仍会接受较小的读数。
  if (board.accuracyFirst) {
    // 最后一格的选择必须重新规划，不能沿用一批开始时的决定。
    let current = slot;
    for (let i = 0; i < chosen.length; i++) {
      if (i >= 3 || current.length >= cap - 1) { chosen.length = i; break; }
      current = settled([...current, chosen[i].type]);
    }
  }
  sizes = after(slot, chosen.map((x) => x.type), board.accuracyFirst);
  return chosen.map((x) => `click #${x.id}`).join("\n");
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => { raw += c; });
  process.stdin.on("end", () => {
    let board;
    try { board = JSON.parse(raw); } catch { process.stdout.write("fail 局面不是 JSON\n"); return; }
    process.stdout.write(`${step(board, process.argv[2] ?? null)}\n`);
  });
}
