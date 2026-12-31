// 模拟钟：这个进程里的时间不跟着真的走，手上的活（读写文件、问别的线程）都做完了，才跳到下一个要到点的。机器忙不忙都一样，同一个种子跑出来的先后也一样。
// jitter：真机上读写文件、定时器都会慢一点，慢多少随机；给了就照种子加，专门找谁先谁后没管好的地方。noise 换一组随机数。
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import timersPromises from "node:timers/promises";
import { Worker } from "node:worker_threads";

/** 现在用着的那一个；没用模拟钟是 null。 */
export let current = null;

/** @returns `{ real, skip, still, seed }`：still(fn) 做完之前钟不走；seed(n) 从头来：同一串随机数，早上十点。 */
export function simulate({ jitter = 0, start = new Date().setHours(10, 0, 0, 0) } = {}) {
  const real = { now: Date.now, set: globalThis.setTimeout, clear: globalThis.clearTimeout, clearEvery: globalThis.clearInterval };
  let now = start;
  let order = 0;
  let timers = []; // 按到点先后排好
  let going = false;
  let busy = 0; // 问了别的线程、还没回的，和 still 里的
  let a = 1;
  const rnd = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  let b = 1;
  let c = 1;
  const rnd1 = () => { c = (Math.imul(c, 1664525) + 1013904223) | 0; return (c >>> 8 & 0xffff) / 65536; };
  const rough = () => { b = (Math.imul(b, 1103515245) + 12345) | 0; return (b >>> 8 & 0xffff) / 65536; };
  /** 多数只慢一点，偶尔慢很多。 */
  const late = () => (jitter ? (rough() < 0.1 ? rough() * jitter : rough() * jitter * 0.05) : 0);

  class Timer {
    constructor(fn, ms, args, every) { Object.assign(this, { fn, ms: Math.max(1, Number(ms) || 0), args, every, kept: true, on: false }); this.arm(); }
    arm() {
      Object.assign(this, { at: now + this.ms + (this.every ? 0 : late()), n: order += 1, on: true });
      let [lo, hi] = [0, timers.length];
      while (lo < hi) { const mid = (lo + hi) >> 1; if (timers[mid].at <= this.at) lo = mid + 1; else hi = mid; }
      timers.splice(lo, 0, this);
      go();
    }
    stop() { if (this.on) { this.on = false; timers.splice(timers.indexOf(this), 1); } }
    ref() { this.kept = true; go(); return this; }
    unref() { this.kept = false; return this; }
    hasRef() { return this.kept; }
    refresh() { this.stop(); this.arm(); return this; }
    close() { this.stop(); }
    [Symbol.dispose]() { this.stop(); }
  }
  const working = () => busy > 0 || process.getActiveResourcesInfo().some((n) => /^FSReq|^FileHandleCloseReq/.test(n));
  let quiet = 0;
  let im = null;
  const alive = () => busy > 0 || timers.some((t) => t.kept);
  function go() {
    if (going) { if (alive()) im.ref(); return; }
    if (!timers.length) return;
    going = true;
    im = setImmediate(() => {
      going = false;
      if (working()) quiet = 0; else quiet += 1;
      if (quiet > 3) {
        quiet = 0;
        const t = timers.shift();
        if (t) {
          t.on = false;
          now = Math.max(now, t.at);
          if (t.every) t.arm();
          go();
          t.fn(...t.args);
        }
      }
      go();
    });
    if (!alive()) im.unref();
  }

  Date.now = () => Math.round(now);
  Math.random = rnd;
  // 编号、盐也照种子来：先后按它们排的地方，同一个种子才一样。
  const bytes = (n) => Buffer.from(Array.from({ length: n }, () => Math.floor(rnd1() * 256)));
  crypto.randomBytes = (n) => bytes(n);
  crypto.randomUUID = () => { const h = bytes(16).toString("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20)}`; };
  globalThis.setTimeout = (fn, ms = 0, ...args) => new Timer(fn, ms, args, false);
  globalThis.setInterval = (fn, ms = 0, ...args) => new Timer(fn, ms, args, true);
  globalThis.clearTimeout = (t) => (t instanceof Timer ? t.stop() : real.clear(t));
  globalThis.clearInterval = (t) => (t instanceof Timer ? t.stop() : real.clearEvery(t));
  timersPromises.setTimeout = (ms, value, { signal } = {}) => new Promise((ok, no) => {
    if (signal?.aborted) { no(signal.reason); return; }
    const off = () => { t.stop(); no(signal.reason); };
    const t = new Timer(() => { signal?.removeEventListener("abort", off); ok(value); }, ms, [], false);
    signal?.addEventListener("abort", off, { once: true });
  });
  AbortSignal.timeout = (ms) => { const c = new AbortController(); new Timer(() => c.abort(new DOMException("timeout", "TimeoutError")), ms, [], false).unref(); return c.signal; };
  const post = Worker.prototype.postMessage;
  const waits = new WeakMap();
  Worker.prototype.postMessage = function postMessage(m, ...rest) {
    if (!waits.has(this)) {
      const w = { n: 0 };
      waits.set(this, w);
      this.on("message", (r) => { if (w.n && (r?.call !== undefined || r?.id !== undefined)) { w.n -= 1; busy -= 1; } });
      this.on("exit", () => { busy -= w.n; w.n = 0; });
    }
    waits.get(this).n += 1;
    busy += 1;
    return post.call(this, m, ...rest);
  };
  if (jitter) for (const k of ["readFile", "writeFile", "open", "rename", "stat", "mkdir", "rm", "unlink", "readdir"]) {
    const own = fsp[k];
    fsp[k] = async (...x) => { const ms = late(); if (ms > 1) await new Promise((r) => new Timer(r, ms, [], false)); return own(...x); };
  }
  syncBuiltinESMExports();

  return current = {
    real: real.now,
    skip: (ms) => { now += ms; },
    still: async (fn) => { busy += 1; try { return await fn((ms) => new Promise((r) => real.set(r, ms))); } finally { busy -= 1; go(); } },
    // 每个种子都从早上十点开始：前面跑了多久不影响后面。
    seed: (n) => { while (now > start) start += 86_400_000; now = start; c = Math.imul(n, 69069) | 1; a = Math.imul(n, 2654435761) | 0; b = Math.imul(n, 40503) | 1; },
  };
}
