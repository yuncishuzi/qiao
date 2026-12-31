// 叠层消除的核对（解法包 slot 的一部分）：宿主每轮把认出的块、点之前把要点的位置交过来，这里认收集槽、核对点了会不会满槽、
// 记下点进槽里的是什么样子。宿主只管取样和比对（host：sample、difference、matchesExpected、unpackPatch、boxKey），
// 槽怎么认、怎么核对、怎么记都在这里。
//
// 宿主发来的（都带 check 和 scope：同一窗口、同一页面、同一程序的一份记录）：
//   look：每轮一次。board 认出的块（tiles、unit、slot：{ box, boxes, types, cap }），width 窗口宽（点），
//         paused 程序暂停中，pixels（只在开着精确模式时给）：{ tiles: { 外框: 样本 }, crops: [截图切块] }。
//         回 { board（给宿主点的，按外观细分了种类），program（给程序的，去掉了盘外的孤立块），hint, limit, ready }。
//   verify：按编号点一块之前。target 要点的块，present 原处还在不在，fresh 刚认出的块，strict 精确模式。
//         回 { ok, why?, board?（细分过的 fresh）, final?（不用再等画面稳）}。
//   point：按位置点之前。point 窗口里的点，count 连点几下，batch 这一批有没有 look 过，verified 按编号核对过的，
//         fresh 重新认出的块（batch 为假时给），strict。回 { ok, why? }。
//   clicked：点成了以后，记下槽里应当是什么样子。
//   pause：程序把这一段交回宿主时。
// 缺切块时回 { want: [外框] }，宿主切好再发一次；要按记下的块大小重认时回 { retile: { unit, above } }。
// 每个回话带 token（进程代号）；宿主下次带回来，对不上就回 reset（进程重起过，expected、anchor 这些记录没了）。

const known = (t) => Boolean(t && t !== "?");
/** 收集槽默认几格（认不出格数时）。 */
const CAP = 7;
/** 槽连着几轮看不到就先玩起来（countedSlot）。 */
const BLIND_AFTER = 3;
/** 记录最多留几份（窗口、页面、程序各一份）。 */
const KEEP = 4;

const memories = new Map();
function memoryFor(scope) {
  const key = String(scope ?? "");
  let mem = memories.get(key);
  if (!mem) {
    mem = {};
    memories.set(key, mem);
    while (memories.size > KEEP) memories.delete(memories.keys().next().value);
  }
  return mem;
}

// 盘上沿之外的孤立按钮、标题也可能和块一样大。只在有足够同类块作参照时排除：
// 参照块至少横跨两列、纵跨两行；槽里有同类的单块始终保留。
export function slotView(board) {
  const types = board.slot?.types;
  const top = board.tiles.filter((x) => x.top && known(x.type));
  const counts = new Map();
  for (const x of top) counts.set(x.type, (counts.get(x.type) ?? 0) + 1);
  const repeated = top.filter((x) => counts.get(x.type) > 1);
  const excluded = new Set();
  // 尾盘不够量出主区域时，只排除远高于其余所有块、没有叠层关系的孤立单块。
  const [w, h] = board.unit;
  if (top.length >= 3 && repeated.length < 4) {
    const [first, second] = [...top].sort((a, b) => a.box[1] - b.box[1]);
    if (second.box[1] - first.box[1] > h * 2.5 && !first.under.length
      && counts.get(first.type) === 1 && !types?.includes(first.type)) excluded.add(first.id);
  }
  if (repeated.length >= 4) {
    const xs = repeated.map((x) => x.box[0]);
    const ys = repeated.map((x) => x.box[1]);
    const first = Math.min(...ys);
    if (Math.max(...xs) - Math.min(...xs) >= w && Math.max(...ys) - first >= h) {
      for (const x of top) {
        if (x.box[1] < first - 0.8 * h && counts.get(x.type) === 1 && !types?.includes(x.type)) excluded.add(x.id);
      }
    }
  }
  // 最后一层正好成行时也保留原编号。不要影响按行列操作的其他任务。
  return { ...board, lattice: null, tiles: board.tiles.filter((x) => !excluded.has(x.id)), excluded };
}

function settle(types) {
  const counts = new Map();
  for (const t of types) if (known(t)) counts.set(t, (counts.get(t) ?? 0) + 1);
  for (const [t, n] of counts) counts.set(t, n % 3);
  return types.filter((t) => {
    if (!known(t)) return true;
    if (!counts.get(t)) return false;
    counts.set(t, counts.get(t) - 1);
    return true;
  });
}

// 当前画面与本批推算各自使用自己的类名，不能跨帧比较字母。
export function advanceSlot(types, cap, type) {
  if (!types) return null;
  const next = settle([...types, type]);
  return next.length < cap ? next : null;
}

export function slotGuard(board, view = slotView(board)) {
  return { board, excluded: view.excluded, types: view.slot?.types, cap: view.slot?.cap ?? CAP };
}

const UNSURE = "无法确认目标或收集槽状态，没点。请等界面稳定后再确认";
const FULL = "收集槽会满，没点。请先检查能否腾出空间";

// 独立调用重新读同一窗口，绝不跨批沿用类别编号。连续操作还要推算尚未显示的占用。
export function checkSlotPoint(guard, x, y, count, requireTarget) {
  const tile = guard.board.tiles.find((t) => {
    const [bx, by, w, h] = t.box;
    return t.top && x >= bx && x < bx + w && y >= by && y < by + h;
  });
  if (!tile) return requireTarget ? UNSURE : null;
  if (guard.excluded.has(tile.id)) return "目标在图案区外，没点。请重新确认界面";
  if (!guard.types || count !== 1) return UNSURE;
  const next = advanceSlot(guard.types, guard.cap, tile.type);
  if (!next) return FULL;
  guard.types = next;
  return null;
}

/**
 * 宿主给的取样（pixels）：块的样本按外框找，别处在截图切块里现取。切块里没有的记下来（missed），
 * 一次核对做完后回 want 让宿主切好再发；最后一次（final）缺的就当取不到。
 */
export function pixelsOf(msg, host) {
  const p = msg.pixels;
  if (!p) return null;
  const patches = new Map(Object.entries(p.tiles ?? {}).map(([k, v]) => [k, host.unpackPatch(v)]));
  const crops = (p.crops ?? []).filter((c) => c && c.scale > 0).map((c) => ({
    ...c, raw: { width: c.width, height: c.height, channels: c.channels, data: Buffer.from(c.data, "base64") },
  }));
  const missed = [];
  const final = Boolean(msg.final);
  // 取样只读外框中间 14%～86% 一块，四周再留两个像素。
  const holds = (c, [x, y, w, h], inner = true) => {
    const m = 2 / c.scale;
    const [l, t, r, b] = inner ? [x + 0.14 * w, y + 0.14 * h, x + 0.86 * w, y + 0.86 * h] : [x, y, x + w, y + h];
    return l - m >= c.box[0] && t - m >= c.box[1] && r + m <= c.box[0] + c.box[2] && b + m <= c.box[1] + c.box[3];
  };
  const find = (box, inner) => {
    const c = crops.find((c) => holds(c, box, inner));
    if (!c && !final) missed.push(box);
    return c ?? null;
  };
  return {
    width: msg.width,
    missed,
    /** 一块的样本：宿主取好的优先。 */
    patch(box) {
      const k = host.boxKey(box);
      if (patches.has(k)) return patches.get(k);
      return this.sample(box);
    },
    sample(box) {
      const c = find(box, true);
      if (!c) return null;
      return host.sample(c.raw, c.width / c.scale, [box[0] - c.box[0], box[1] - c.box[1], box[2], box[3]]);
    },
    /** 一条横带的亮度：64 列、每列 5 个点的平均（同原来的 stripOf）。 */
    strip([x, y, w, h]) {
      const c = find([x, y, w, h], false);
      if (!c) return null;
      const s = c.scale, raw = c.raw;
      return Array.from({ length: 64 }, (_, i) => {
        let sum = 0;
        for (let j = 1; j <= 5; j++) {
          const u = Math.floor((x + (w * (i + 0.5)) / 64) * s - c.box[0] * s);
          const v = Math.floor((y + (h * j) / 6) * s - c.box[1] * s);
          const k = (Math.max(0, Math.min(raw.height - 1, v)) * raw.width + Math.max(0, Math.min(raw.width - 1, u))) * raw.channels;
          sum += raw.data[k] + raw.data[k + 1] + raw.data[k + 2];
        }
        return sum / 15;
      });
    },
  };
}

/** 缺的切块：缺的外框合起来，四周各放大一块的大小（下一次在同一块里取样不再缺）。 */
function wantOf(missed, unit) {
  const [uw, uh] = unit ?? [40, 40];
  const l = Math.min(...missed.map((b) => b[0])) - uw, t = Math.min(...missed.map((b) => b[1])) - uh;
  const r = Math.max(...missed.map((b) => b[0] + b[2])) + uw, b = Math.max(...missed.map((b) => b[1] + b[3])) + uh;
  return [[Math.max(0, l), Math.max(0, t), r - Math.max(0, l), b - Math.max(0, t)]];
}

// 相似颜色不足以说明图案相同。只拆开彼此不相似的完整目标，遮挡部分不猜。
export function refineObjects(board, px, host) {
  if (!px) return null;
  const groups = new Map();
  const refs = [];
  const tiles = board.tiles.map((t) => {
    if (!t.top || !t.type || t.type === "?") return t;
    const patch = px.patch(t.box);
    if (!patch) return t;
    const group = groups.get(t.type) ?? [];
    groups.set(t.type, group);
    let match = group.find((g) => g.images.every((s) => host.difference(patch, s) < 32));
    if (!match) {
      match = { type: group.length ? t.type + "-" + group.length : t.type, images: [] };
      group.push(match);
    }
    match.images.push(patch);
    const item = { ...t, type: match.type };
    refs.push({ item, patch });
    return item;
  });
  const slot = board.slot;
  if (!slot?.types || slot.boxes?.length !== slot.types.length) return { board: { ...board, tiles }, refs };
  const widths = slot.boxes.map((b) => b[2]).sort((a, b) => a - b);
  const typical = widths[Math.floor(widths.length / 2)];
  const cells = slot.boxes.map((box) => {
    const [x, y, w] = box;
    // 滑入后的图标可能更大，外框底边可能带有阴影。
    const images = [
      box,
      [x, y, w, (w * board.unit[1]) / board.unit[0]],
      [x - 0.04 * w, y, 1.08 * w, (1.08 * w * board.unit[1]) / board.unit[0]],
    ];
    // 相邻项粘连会撑宽外框。仅在同排有尺寸参照时，按原中心和上沿补采样。
    if (widths.length >= 3 && w > typical * 1.04 && w <= typical * 1.2) {
      images.push([x + (w - typical) / 2, y, typical, (typical * board.unit[1]) / board.unit[0]]);
    }
    const patches = images.map((b) => px.sample(b));
    let best = Infinity,
      hit = null;
    for (const ref of refs)
      for (const image of patches) {
        const d = host.difference(ref.patch, image);
        if (d < best) {
          best = d;
          hit = ref;
        }
      }
    return { images: patches, hit, best };
  });
  const types = slot.types.map((type, i) => {
    const { hit, best } = cells[i];
    if (best < 29) return hit.item.type;
    return groups.has(type) ? "?" : type;
  });
  return { board: { ...board, tiles, slot: { ...slot, types } }, refs, cells };
}

// 只保留本次任务的缩小样本。窗口、程序或尺寸变化时宿主换一份记录。
// 数组只记录实际执行后的预期结果。槽丢失或漏掉中间一项时，在原区域内
// 逐项找对应图案，未匹配的位置还必须与空槽相同。不能直接沿用上一轮的字母。
export function observeSelection(view, memory, px, host) {
  const slot = view.board.slot;
  const expected = memory.expected;
  if (slot?.types?.length === 0 && !expected?.length) {
    memory.empty = slot;
    memory.strip = px.strip(slot.box);
  }
  // 已执行的操作应当清空一组。只在同一位置与之前的空槽一致时恢复为空。
  if (expected?.length === 0 && !slot && memory.empty && memory.strip) {
    const strip = px.strip(memory.empty.box);
    if (strip && strip.every((value, i) => Math.abs(value - memory.strip[i]) < 12)) {
      view.board.slot = { ...memory.empty, cap: memory.cap ?? memory.empty.cap };
      view.cells = [];
      view.recovered = true;
    }
    return;
  }
  if (!expected?.length || host.matchesExpected(view, expected)) {
    if (slot?.boxes?.length) memory.first = slot.boxes[0];
    if (slot?.cap && slot.boxes?.length >= 2) memory.cap = slot.cap;
    return;
  }
  if (!memory.empty || !memory.strip || expected.length > 12 || expected.some((v) => !v)) return;
  if (slot?.types?.length >= expected.length) return;
  const [x, y, w, h] = memory.empty.box;
  const strip = px.strip(memory.empty.box);
  if (!strip) return;
  const shape = view.board.unit[1] / view.board.unit[0];
  if (!(shape > 0 && Number.isFinite(shape)) || w > h * 32 || shape > 4) return;
  const changed = strip.flatMap((v, i) =>
    Math.abs(v - memory.strip[i]) >= 28 ? [x + (w * (i + 0.5)) / strip.length] : [],
  );
  if (!changed.length) return;
  const candidates = [];
  const check = (box) => {
    const [left, , size] = box;
    const center = left + size / 2;
    if (!changed.some((u) => Math.abs(u - center) < size / 2)) return;
    const image = px.sample(box);
    if (!image) return;
    expected.forEach((patch, i) => {
      const score = host.difference(patch, image);
      if (score < 26) candidates.push({ i, center, box, image, score });
    });
  };
  if (memory.first) {
    const [left, top, size, height] = memory.first;
    for (let i = 0; i < expected.length; i++)
      for (const pitch of [size, size * 1.06, size * 0.96]) {
        for (const hh of [height, size, size * 1.08]) check([left + i * pitch, top, size, hh]);
      }
  }
  for (const factor of [1, 0.9, 0.8]) {
    const size = (h * factor) / shape;
    for (let offset = 0; offset + size <= w; offset += size / 12) {
      check([x + offset, y + (h * (1 - factor)) / 2, size, h * factor]);
    }
  }
  // 相同图案也必须分别占据不同位置，不能把一张当成两张。
  const found = [];
  for (const c of candidates.sort((a, b) => a.score - b.score)) {
    if (found.some((f) => f.i === c.i || Math.abs(f.center - c.center) < 0.78 * Math.max(f.box[2], c.box[2]))) continue;
    found.push(c);
    if (found.length === expected.length) break;
  }
  if (
    found.length !== expected.length ||
    changed.some((u) => !found.some((f) => Math.abs(u - f.center) <= f.box[2] * 0.7))
  )
    return;
  found.sort((a, b) => a.center - b.center);
  const types = found.map(({ i, image }) => {
    const hits = new Set(
      view.refs
        .filter((r) => host.difference(r.patch, expected[i]) < 29 || host.difference(r.patch, image) < 26)
        .map((r) => r.item.type),
    );
    return hits.size === 1 ? [...hits][0] : "?";
  });
  view.board.slot = { ...memory.empty, cap: memory.cap ?? memory.empty.cap, boxes: found.map((f) => f.box), types };
  view.cells = found.map((f) => ({ images: [f.image] }));
  view.recovered = true;
}

// 新画面里的同位置对象必须与选定对象一致。只剩一格时，两个已选对象
// 都要独立匹配，不能单凭同一个类别编号放行。
export function verifySelection(view, guard, tile, current, host) {
  const target = guard.view.refs.find((r) => r.item.id === tile.id);
  const fresh = view?.refs.find((r) => r.item.id === current?.id);
  if (!target || !fresh || host.difference(target.patch, fresh.patch) >= 30) return false;
  const types = view.board.slot?.types;
  if (!types || types.length !== guard.types?.length) return false;
  if (!host.matchesExpected(view, guard.memory.expected)) return false;
  if (types.length < Math.min(guard.cap, view.board.slot.cap ?? guard.cap) - 1) return true;
  const matches = view.cells?.filter(
    (c, i) => types[i] === fresh.item.type && c.images.some((s) => host.difference(s, fresh.patch) < 25),
  );
  return matches?.length === 2;
}

export function rememberSelection(guard) {
  const { memory, view } = guard;
  if (!memory || !view) return;
  if (!guard.types) return;
  const previous =
    guard.entries ??
    view.board.slot?.types?.map((type, i) => ({
      type,
      patch: view.cells?.[i]?.images[0] ?? null,
    })) ??
    [];
  guard.entries = guard.types.map((type) => {
    const index = previous.findIndex((item) => item.type === type);
    if (index >= 0) return previous.splice(index, 1)[0];
    const patch =
      guard.selected?.item.type === type ? guard.selected.patch : view.refs.find((r) => r.item.type === type)?.patch;
    return { type, patch: patch ?? null };
  });
  memory.expected = guard.entries.map((entry) => entry.patch);
}

// 满行移出一部分后，旁边新出现的短行可能比原来的对象更大。
// 仅在同一任务暂停期间记录原行，要求末尾有可核对的空位。
export function selectionAnchor(view, px, host) {
  const { boxes, cap, box } = view?.board.slot ?? {};
  if (!boxes || boxes.length < 2 || boxes.length !== cap - 1 || cap > 16 || !view.cells) return null;
  const first = boxes[0], pitch = (boxes.at(-1)[0] - first[0]) / (boxes.length - 1);
  if (pitch < first[2] * 0.85 || pitch > first[2] * 1.3 ||
      boxes.some((b, i) => Math.abs(b[0] - first[0] - i * pitch) > first[2] * 0.15)) return null;
  const last = [first[0] + boxes.length * pitch, ...first.slice(1)];
  if (last[0] + last[2] > box[0] + box[2]) return null;
  const empty = px.sample(last);
  if (!empty || view.cells.some((c) => host.difference(empty, c.images[0]) < 35)) return null;
  return { box, cap, boxes: [...boxes, last], empty, cells: view.cells, unit: view.board.unit };
}

// 暂存行与原行前缀逐个对上，余下内容必须确实移到了原行开头。
// 其后每次读数都重新核对空位，不把上一次的数量当成事实。
export function separatedSelection(anchor, board, px, host) {
  const { boxes, cells, empty, box, cap } = anchor;
  const h = boxes[0][3];
  const row = board.tiles.filter((t) => t.top && t.box[1] < box[1] && t.box[1] > box[1] - 1.6 * h &&
    t.box[1] + t.box[3] <= box[1] + h * 0.1 && t.box[0] >= box[0] && t.box[0] + t.box[2] <= box[0] + box[2])
    .sort((a, b) => a.box[0] - b.box[0]);
  if (row.length < 2 || row.length >= cells.length) return null;
  const same = (cell, image) => cell.images.some((p) => host.difference(p, image) < 25);
  for (const [i, t] of row.entries()) {
    if (Math.abs(t.box[1] - row[0].box[1]) > h / 6 ||
        (i && t.box[0] - row[i - 1].box[0] < t.box[2] * 0.75) ||
        !same(cells[i], px.patch(t.box))) return null;
  }
  const images = boxes.map((b) => px.sample(b));
  if (images.some((p) => !p)) return null;
  const scores = images.map((p) => host.difference(empty, p));
  const n = scores.findIndex((d) => d < 14);
  if (n < 0 || scores.slice(n).some((d) => d >= 14) || scores.slice(0, n).some((d) => d < 35)) return null;
  if (!anchor.confirmed && (n !== cells.length - row.length ||
      images.slice(0, n).some((p, i) => !same(cells[i + row.length], p)))) return null;
  return { box, cap, boxes: boxes.slice(0, n), types: Array(n).fill("?"), boundary: row[0].box[1] };
}

/**
 * 按外观细分种类、找回读漏的槽（只在宿主给了取样时）。缺切块回 { want }，要重认回 { retile }，
 * 看不了回 { board }（没有 view），看了回 { board, view }。
 */
function objectView(board, msg, px, memory, update, host) {
  const anchor = memory.anchor;
  if (anchor && !px) return { board: { ...board, slot: null } };
  if (anchor) {
    const slot = separatedSelection(anchor, board, px, host);
    if (slot) {
      if (!msg.retiled) return { retile: { unit: anchor.unit, above: slot.boundary } };
      // 仅用原尺寸筛选候选。坐标、图案、遮挡关系均从当前窗口重新获得。
      const main = msg.retiled;
      const targets = main?.tiles?.filter((t) => t.box[1] + t.box[3] <= slot.boundary);
      if (targets?.length && main.unit.every((v, i) => Math.abs(v - anchor.unit[i]) <= anchor.unit[i] * 0.08)) {
        board = { ...main, tiles: targets, lattice: null, slot };
        if (update && !anchor.confirmed) {
          anchor.confirmed = true;
          memory.expected = null;
        }
      } else board = { ...board, slot: null };
    } else if (anchor.confirmed || !board.slot || Math.abs(board.slot.box[1] - anchor.box[1]) > anchor.box[3] / 2) {
      board = { ...board, slot: null };
    }
  }
  const view = refineObjects(board, px, host);
  if (view) observeSelection(view, update ? memory : { ...memory }, px, host);
  return { board: view?.board ?? board, view };
}

/** 回给宿主的块：去掉 Set、Map 这些写不进 JSON 的。 */
const plain = (board) => (board ? { ...board, lattice: null, excluded: undefined } : board);

/** 跑一次核对；缺切块时把记录恢复成跑之前的样子，回 { want }，宿主补齐后重跑结果一样。 */
function attempt(msg, host, mem, run) {
  const px = pixelsOf(msg, host);
  const saved = px && !msg.final ? structuredClone(mem) : null;
  const out = run(px);
  if (px?.missed.length && !out.retile) {
    for (const k of Object.keys(mem)) delete mem[k];
    Object.assign(mem, saved);
    // 记录里的核对状态指回记录本身：恢复后接回这一份。
    if (mem.guard?.memory === saved) mem.guard.memory = mem;
    return { want: wantOf(px.missed, msg.board?.unit ?? msg.fresh?.unit) };
  }
  return out;
}

/**
 * 槽看不到也先玩（用户 12-23：不用玩之前就认出来，点一张就知道了；输了再看能放几个）：自己记着点进去过哪几块、消掉了哪几组，
 * 当作槽里现在有的交给程序（counted）。看得到槽时一律以看到的为准。
 * - 从来没见过槽：等 BLIND_AFTER 轮（开局动画、牌正飞着）；上次玩过记得它看不到的（prior）、名字写在按钮上的盘面不等。
 * - 见过、这几轮读不出：有记下的（expected）才接着，没有就回 null，照旧等。
 * - 块一下子多出好几块：换了一局，账清掉。上一局停在不到 CAP 块时，那就是槽能放的格数。
 */
function countedSlot(board, mem, view, prior, host) {
  const n = board.tiles.length;
  if (Number.isInteger(prior?.size) && prior.size >= 4 && prior.size < CAP) mem.size ??= prior.size;
  if (mem.tiles != null && n > mem.tiles + 3) {
    const left = mem.ledger?.length ?? 0;
    if (mem.blind && left >= 4 && left < CAP) mem.size = left;
    mem.ledger = [];
    if (mem.blind) mem.expected = [];
  }
  mem.tiles = n;
  if (board.slot?.types && !board.controls) {
    mem.missing = 0;
    // 真的读到了东西才算见过：空槽和一条普通的框分不清。
    if (board.slot.types.length) { mem.read = true; mem.blind = false; }
    return null;
  }
  mem.missing = (mem.missing ?? 0) + 1;
  if (!mem.blind && !board.controls && !(prior?.blind && !mem.read) && mem.missing < BLIND_AFTER) return null;
  let types;
  let entries = null;
  if (board.controls) types = mem.ledger ?? [];
  else {
    if (!view || (mem.read && !mem.expected)) return null;
    // 类名每一帧重新排：按样子找回这一帧的类名；盘上没有露着的同种，几块一样的给同一个临时名字。
    const lost = [];
    entries = (mem.expected ?? []).map((patch) => {
      let best = 30, type = null;
      for (const r of patch ? view.refs : []) {
        const d = host.difference(patch, r.patch);
        if (d < best) [best, type] = [d, r.item.type];
      }
      if (!type && patch) {
        let i = lost.findIndex((p) => host.difference(p, patch) < 30);
        if (i < 0) i = lost.push(patch) - 1;
        type = `m${i}`;
      }
      return { type: type ?? "?", patch };
    });
    types = entries.map((e) => e.type);
  }
  mem.blind = true;
  return { slot: { box: null, boxes: [], types, cap: mem.size ?? CAP, counted: true }, entries };
}

function look(msg, host) {
  const mem = memoryFor(msg.scope);
  return attempt(msg, host, mem, (px) => {
    let board = msg.board;
    let view = null;
    // accuracy：宿主开着精确模式（这一轮可能没取到样，px 为空）。
    if (!board.controls && (px || msg.accuracy)) {
      const o = objectView(board, msg, px, mem, true, host);
      if (o.retile) return o;
      view = o.view;
      board = o.board;
      if (view) {
        // 批内不一致立即停。下一轮等一次再以新的完整界面重新规划。
        if (view.cells && !host.matchesExpected(view, mem.expected)) view.board.slot = null;
        if (view.cells && !view.recovered && view.board.slot) mem.expected = null;
        board = view.board;
      }
    }
    const counted = countedSlot(board, mem, view, msg.prior, host);
    if (counted) board = { ...board, slot: counted.slot };
    const program = slotView(board);
    mem.guard = slotGuard(board, program);
    if (view) Object.assign(mem.guard, { view, memory: mem });
    if (counted) Object.assign(mem.guard, { counted: true, ...(counted.entries ? { entries: counted.entries } : {}) });
    const types = program.slot?.types ?? null;
    const cap = program.slot?.cap ?? CAP;
    // 暂停后能不能交还程序：盘上还有能点的、读得到槽，而且能消掉一组或者槽比暂停时空了。
    let ready = null;
    if (msg.paused) {
      const size = mem.pausedSize;
      const canClear = program.tiles.some((t) => t.top && known(t.type) && types?.filter((v) => v === t.type).length === 2);
      ready = Boolean(program.tiles.some((t) => t.top) && types && (canClear || !size || types.length < size));
    } else mem.pausedSize = undefined;
    return {
      board: plain(board),
      program: plain(program),
      hint: "过场先等。收集槽将满时检查能否移出、撤回或重新排列，不要填满最后一格。使用后先等界面更新。",
      // 精确模式下一批最多点几块：槽只剩一格时一块一块来。
      limit: board.controls || (types && types.length >= cap - 1) ? 1 : 3,
      ready,
      // 记下来下次直接用（宿主存，按应用和页面分）：这个界面的槽看不到，点了确实进得去；输过的话还有能放几格。
      ...(counted && types.length ? { keep: { blind: true, ...(mem.size ? { size: mem.size } : {}) } } : {}),
    };
  });
}

function verify(msg, host) {
  const mem = memoryFor(msg.scope);
  const guard = mem.guard;
  if (!guard) return { ok: false, why: UNSURE };
  return attempt(msg, host, mem, (px) => {
    let fresh = msg.fresh;
    let ok = Boolean(msg.present);
    if (guard.counted) {
      // 槽是记账得来的：只核对要点的还是那一块，剩一格时要能直接消掉。
      const tile = msg.target;
      if (ok && fresh && px) {
        const o = objectView(fresh, msg, px, {}, false, host);
        const want = guard.view?.refs.find((r) => r.item.id === tile.id);
        const got = o.view?.refs.find((r) => r.item.id === msg.current);
        ok = Boolean(want && got && host.difference(want.patch, got.patch) < 30);
        if (ok) guard.selected = want;
      }
      if (ok && guard.types.length >= guard.cap - 1) {
        const type = guard.board.tiles.find((t) => t.id === tile.id)?.type;
        if (guard.types.filter((t) => t === type).length !== 2) return { ok: false, final: true, why: FULL, board: plain(fresh) };
      }
      return { ok, board: plain(fresh) };
    }
    if (ok && msg.strict && !guard.view && guard.types?.length >= guard.cap - 1) ok = false;
    // target：要点的块（宿主上次给的编号）；current：刚认出的块里还在原处的那块的编号（宿主按位置对好的）。
    const tile = msg.target;
    const currentOf = (board) => board?.tiles?.find((x) => msg.current != null && String(x.id) === String(msg.current)) ?? null;
    if ((ok || guard.memory?.anchor?.confirmed) && fresh && guard.view) {
      const o = objectView(fresh, msg, px, guard.memory, false, host);
      if (o.retile) return o;
      if (o.view) fresh = o.view.board;
      ok = verifySelection(o.view, guard, tile, currentOf(fresh), host);
      if (ok) guard.selected = guard.view.refs.find((r) => r.item.id === tile.id);
    }
    if (!ok) return { ok: false, board: plain(fresh) };
    const seen = currentOf(fresh);
    const slot = fresh?.slot;
    if (slot && !advanceSlot(slot.types, slot.cap ?? guard.cap, seen?.type)) return { ok: false, final: true, why: FULL, board: plain(fresh) };
    return { ok: true, board: plain(fresh) };
  });
}

function point(msg, host) {
  const mem = memoryFor(msg.scope);
  const [x, y] = msg.point ?? [];
  const count = msg.count ?? 1;
  if (msg.batch) {
    const active = mem.guard;
    if (!active) return { ok: false, why: UNSURE };
    // 模型接手后也必须独立核实最后一格，不能用坐标点击绕开。
    if (msg.strict && !msg.verified && active.types?.length >= active.cap - 1) return { ok: false, why: "只剩一格，请按目标编号重新确认，没点" };
    const issue = checkSlotPoint(active, x, y, count, false);
    return issue ? { ok: false, why: issue } : { ok: true };
  }
  return attempt(msg, host, mem, (px) => {
    let current = msg.fresh;
    if (!current) return { ok: false, why: "无法确认目标，没点。请等界面稳定后再确认" };
    if (msg.strict && current.slot?.types?.length >= (current.slot?.cap ?? CAP) - 1) {
      const o = px ? objectView(current, msg, px, {}, true, host) : null;
      if (o?.retile) return o;
      const view = o?.view;
      const target = view?.refs.find(({ item: { box: [bx, by, w, h] } }) => x >= bx && x < bx + w && y >= by && y < by + h)?.item;
      if (!target || !verifySelection(view, { ...slotGuard(view.board), view, memory: {} }, target, target, host)) {
        return { ok: false, why: "只剩一格，无法确认能腾出空间，没点" };
      }
      current = view.board;
    }
    // 从来没见过槽：没有账可对，点得到就让点（输了能重来）。见过、只是这会儿读不出的照旧不点。
    if (!current.slot?.types && !mem.read) {
      const hit = current.tiles.some(({ top, box: [bx, by, w, h] }) => top && x >= bx && x < bx + w && y >= by && y < by + h);
      return hit && count === 1 ? { ok: true } : { ok: false, why: UNSURE };
    }
    const fresh = slotGuard(current);
    // 同一批后续操作也要同时满足本批推算和最新界面，不能用更新较慢的结果覆盖推算。
    if (mem.batchId !== msg.batchId || !mem.batch) { mem.batchId = msg.batchId; mem.batch = fresh; }
    if (fresh !== mem.batch) {
      const issue = checkSlotPoint(fresh, x, y, count, true);
      if (issue) return { ok: false, why: issue };
    }
    const issue = checkSlotPoint(mem.batch, x, y, count, true);
    return issue ? { ok: false, why: issue } : { ok: true };
  });
}

function pause(msg, host) {
  const mem = memoryFor(msg.scope);
  const guard = mem.guard;
  return attempt(msg, host, mem, (px) => {
    mem.pausedSize = guard?.types?.length ?? guard?.board?.slot?.types?.length;
    if (px && !mem.anchor && guard?.view && guard.board?.slot) mem.anchor = selectionAnchor(guard.view, px, host);
    return { ok: true };
  });
}

/** 这个进程的代号：每个回话都带着。宿主带来的代号对不上，说明进程重起过，记的核对状态没了。 */
const TOKEN = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const RESET = "核对状态已重置，没点。请等下一轮重新确认";

/** 宿主的核对回话。host：宿主交来的取样、比对（lib/patch.mjs）。回话都带 token；进程重起过的带 reset。 */
export function check(msg, host) {
  const reset = msg?.token != null && msg.token !== TOKEN;
  if (reset) memories.delete(String(msg.scope ?? ""));
  const out = reset && msg.check !== "look" ? { ok: false, why: RESET } : answer(msg, host);
  return { ...out, token: TOKEN, ...(reset ? { reset: true } : {}) };
}

function answer(msg, host) {
  switch (msg?.check) {
    case "look": return look(msg, host);
    case "verify": return verify(msg, host);
    case "point": return point(msg, host);
    case "clicked": {
      const guard = memoryFor(msg.scope).guard;
      if (guard) {
        rememberSelection(guard);
        const mem = memoryFor(msg.scope);
        if (guard.counted) mem.ledger = [...guard.types];
      }
      return { ok: true };
    }
    case "pause": return pause(msg, host);
    default: return { ok: false, why: "不认得的核对" };
  }
}
