// A bounded program for sets of UI controls. The writer can specify grouping,
// ordering and dependencies. Only the host resolves live ids and issues a click.
import { createHash } from "node:crypto";
export const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const exact = (o, keys) => o && typeof o === "object" && !Array.isArray(o) &&
  Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
const tuple = (a, n, max) => Array.isArray(a) && a.length === n && a.every(x => Number.isFinite(x) && Math.abs(x) <= max);
const list = (a, max) => Array.isArray(a) && a.length > 0 && a.length <= max;
const orders = ["first", "last", "largest", "smallest", "front", "unlock", "left", "top"];

export function validPlan(p) {
  if (!exact(p, ["effect", "size", "aliases", "order", "layout"]) || !["remove", "check"].includes(p.effect) ||
      !Number.isInteger(p.size) || p.size < 1 || p.size > 5 || !list(p.order, 4) ||
      !p.order.every(k => orders.includes(k)) || new Set(p.order).size !== p.order.length ||
      !Array.isArray(p.aliases) || p.aliases.length > 16) return false;
  const keys = new Set();
  for (const group of p.aliases) {
    if (!list(group, 16) || group.length < 2) return false;
    for (const key of group) {
      if (typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key) || keys.has(key)) return false;
      keys.add(key);
    }
  }
  if (p.effect === "check" && (p.size !== 1 || p.aliases.length || p.layout)) return false;
  const l = p.layout;
  if (l === null) return !p.order.some(k => k === "front" || k === "unlock");
  return exact(l, ["overlap", "offset", "requires"]) && tuple(l.overlap, 2, 1) && l.overlap.every(x => x > 0) &&
    tuple(l.offset, 2, 1) && list(l.requires, 6) && l.requires.every(clause => list(clause, 4) &&
      clause.every(r => tuple(r, 6, 512) && r[0] <= r[1] && r[2] <= r[3] && r[4] <= r[5]));
}

export function compilePlan(raw, labels) {
  if (!Array.isArray(raw?.aliases) || raw.aliases.length > 16) return null;
  const aliases = [];
  for (const group of raw.aliases) {
    if (!list(group, 16) || !group.every(i => Number.isInteger(i) && i >= 0 && i < labels.length)) return null;
    aliases.push(group.map(i => digest(labels[i])));
  }
  const plan = { ...raw, aliases };
  return validPlan(plan) ? plan : null;
}

export function describeSet(set, plan) {
  const classes = new Map();
  for (const group of plan.aliases) for (const key of group) classes.set(key, group[0]);
  const names = [...set.labels.keys()].map(digest);
  return set.items.map((item, index) => {
    const key = names[item.group];
    return { ...item, index, key, category: classes.get(key) ?? key };
  });
}

// A requirement is a disjunction of empty neighborhoods. All requirements must
// hold. Ranges are relative to control size rather than window coordinates.
function dependencies(items, layout) {
  if (items.some(i => !i.box || i.box[2] <= 0 || i.box[3] <= 0)) return false;
  for (const a of items) {
    const [x, y, w, h] = a.box;
    a.depth = 0;
    for (let i = 0; i < a.index; i++) {
      const b = items[i];
      if (Math.abs(x - b.box[0]) < w * layout.overlap[0] && Math.abs(y - b.box[1]) < h * layout.overlap[1])
        a.depth = Math.max(a.depth, b.depth + 1);
    }
  }
  for (const a of items) {
    const [x, y, w, h] = a.box;
    a.requires = layout.requires.map(clause => clause.map(() => []));
    for (const b of items) {
      if (a === b) continue;
      const dz = b.depth - a.depth;
      const dx = (b.box[0] - x) / w + dz * layout.offset[0];
      const dy = (b.box[1] - y) / h + dz * layout.offset[1];
      layout.requires.forEach((clause, i) => clause.forEach(([x0,x1,y0,y1,z0,z1], j) => {
        if (dx >= x0 && dx <= x1 && dy >= y0 && dy <= y1 && dz >= z0 && dz <= z1)
          a.requires[i][j].push(b.index);
      }));
    }
  }
  return true;
}

const free = (a, removed) => a.requires.every(clause => clause.some(ids => ids.every(i => removed[i])));
function rank(items, removed, plan, random) {
  const groups = new Map(), ready = [];
  for (const item of items) {
    if (removed[item.index] || !(plan.layout ? free(item, removed) : item.available)) continue;
    if (!groups.has(item.category)) groups.set(item.category, []);
    groups.get(item.category).push(item);
    ready.push(item);
  }
  const choices = [];
  for (const g of groups.values()) {
    if (g.length < plan.size) continue;
    // Limit combinatorics of large equal groups. Subsequent trials sample a
    // different ordering, never executing a partial simulation.
    const pool = g.slice();
    if (random) for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const limit = plan.size === 1 ? pool.length : Math.min(pool.length, 10);
    const visit = (at, batch) => {
      if (batch.length < plan.size) {
        for (let i = at; i <= limit - plan.size + batch.length; i++) visit(i + 1, [...batch, pool[i]]);
        return;
      }
      const sum = f => batch.reduce((total, a) => total + f(a), 0);
      const score = plan.order.map(k => {
        if (k === "largest") return g.length;
        if (k === "smallest") return -g.length;
        if (k === "front") return sum(a => a.depth);
        if (k === "unlock") {
          for (const a of batch) removed[a.index] = 1;
          const count = items.filter(a => !removed[a.index] && free(a, removed)).length;
          for (const a of batch) removed[a.index] = 0;
          return count - ready.length + batch.length;
        }
        if (k === "left" || k === "top") return -sum(a => a.box?.[k === "left" ? 0 : 1] ?? a.index);
        return sum(a => k === "first" ? -a.index : a.index);
      });
      choices.push({ batch, score });
    };
    visit(0, []);
  }
  choices.sort((a,b) => {
    for (let i = 0; i < a.score.length; i++) if (a.score[i] !== b.score[i]) return b.score[i] - a.score[i];
    return 0;
  });
  return choices[random ? Math.floor(random() * Math.min(4, choices.length)) : 0]?.batch;
}

// Dry run. Live-only sources can prove the next batch, not future availability.
export function simulate(set, plan, { signal, budgetMs = 800 } = {}) {
  if (!validPlan(plan) || !set?.items.length || set.items.length > 512) return null;
  signal?.throwIfAborted();
  const items = describeSet(set, plan);
  if (items.some(i => i.selected) && plan.effect !== "check") return null;
  const removed = Uint8Array.from(items, i => Number(i.selected));
  if (plan.effect === "remove") {
    const counts = new Map();
    for (const a of items) counts.set(a.category, (counts.get(a.category) ?? 0) + 1);
    if ([...counts.values()].some(n => n % plan.size)) return null;
  }
  if (!plan.layout) return rank(items, removed, plan)?.map(a => a.index) ?? null;
  if (items.length > 240 || items.length % plan.size || !dependencies(items, plan.layout) ||
      items.some(i => free(i, removed) !== i.available)) return null;
  const deadline = performance.now() + budgetMs;
  let seed = 1;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  for (let trial = 0; trial < 128; trial++) {
    removed.fill(0);
    const path = [];
    while (path.length < items.length) {
      signal?.throwIfAborted();
      if (performance.now() >= deadline) return null;
      const batch = rank(items, removed, plan, trial ? random : null);
      if (!batch) break;
      for (const item of batch) { removed[item.index] = 1; path.push(item.index); }
    }
    if (path.length === items.length) return path;
  }
  return null;
}
