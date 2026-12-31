/**
 * 工作台依赖安装器（云端设计稿 2026-12-10-qiao-workbench-cloud-design.md §5）。
 *
 * 工作台清单的 `requires`：`{ id, version, stage: "required" | "background", assets: { "<平台>" | "any": asset } }`，
 * asset = `{ url, sha256, size, format: "xz" | "zstd" | "gzip", fallback?: 同样一份别的格式 }`：主文件 xz（压缩率最高，
 * WebAssembly 解码器），后备 zstd（Node 自带解码器）。xz 下好、校验过却解不开（解码器的问题），就改用后备。
 * `from` 的（别的插件提供的，比如 ffmpeg）不归这里管。
 *
 * - 装到 `<runtime>/<id>/<version>/`，装完写 `.complete`；先解到临时目录再整个改名，半截的不会被当成装好。
 * - 下载断点续传：`<runtime>/.downloads/<id>-<version>-<平台>.<格式>.part`，再来时带 Range 接着下；下完对 sha256 和大小。
 * - 同一个依赖同时只装一次（single flight）；失败退避重试（background 自动，required 由调用方再调）。
 * - 进度写 `<runtime>/<id>-<version>.status.json`（别的进程，比如 Bot shell 里的 openfilm，读它显示「还在下载 xx%」）。
 *
 * 只用 Node 标准库。
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { extractTar } from "./untar.js";

export const STAGES = ["required", "background"];
/** 失败后多久再试（background）：30 秒、2 分钟、10 分钟，之后每 30 分钟。 */
export const RETRY_MS = [30_000, 120_000, 600_000, 1_800_000];

export function platformKey(platform = process.platform, arch = process.arch) {
  return `${platform}-${arch}`;
}

async function sha256File(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * @param runtime - 装依赖的根（`<DSH_HOME>/qiao-workbench/runtime`）。
 * @param platform - 平台键（默认这台电脑的）。
 */
export function createDeps({ runtime, platform = platformKey(), fetchImpl = fetch, log = () => {}, now = () => Date.now(), setTimer = setTimeout, retryMs = RETRY_MS }) {
  const reqs = new Map(); // id → requirement
  const states = new Map(); // id → { state, done, total, error, attempts, at }
  const flights = new Map(); // id → Promise
  const timers = new Map();
  let disposed = false;

  const dirOf = (req) => join(runtime, req.id, req.version);
  const statusFile = (req) => join(runtime, `${req.id}-${req.version}.status.json`);
  const assetOf = (req) => req.assets?.[platform] ?? req.assets?.any ?? null;
  const installed = (req) => existsSync(join(dirOf(req), ".complete"));

  const state = (req) => states.get(req.id)?.state ?? "idle";

  function setState(req, patch, { flush = false } = {}) {
    const next = { ...(states.get(req.id) ?? { state: "idle", done: 0, total: null, error: null, attempts: 0 }), ...patch, at: now() };
    const before = states.get(req.id);
    states.set(req.id, next);
    // 状态文件：状态变了立刻写，进度每 0.5 秒最多写一次。
    if (flush || before?.state !== next.state || now() - (before?.written ?? 0) > 500) {
      next.written = now();
      try {
        mkdirSync(runtime, { recursive: true });
        writeFileSync(statusFile(req), JSON.stringify({ id: req.id, version: req.version, state: next.state, done: next.done, total: next.total, error: next.error }));
      } catch {}
    }
  }

  async function download(req, asset, signal) {
    const dir = join(runtime, ".downloads");
    mkdirSync(dir, { recursive: true });
    const part = join(dir, `${req.id}-${req.version}-${platform}.${asset.format ?? "gzip"}.part`);
    let have = existsSync(part) ? statSync(part).size : 0;
    if (asset.size && have > asset.size) {
      rmSync(part, { force: true });
      have = 0;
    }
    if (!(asset.size && have === asset.size)) {
      const res = await fetchImpl(asset.url, { headers: have > 0 ? { range: `bytes=${have}-` } : {}, redirect: "follow", signal });
      if (res.status === 416 && asset.size && have === asset.size) {
        // 已经下完了（服务器说范围不对）：直接校验。
      } else {
        if (!res.ok && res.status !== 206) throw new Error(`下载失败（HTTP ${res.status}）：${asset.url}`);
        const append = res.status === 206 && have > 0;
        if (!append) have = 0;
        const total = asset.size || (Number(res.headers.get("content-length")) || 0) + have || null;
        setState(req, { state: "downloading", done: have, total });
        const out = createWriteStream(part, { flags: append ? "a" : "w" });
        try {
          for await (const chunk of res.body) {
            if (disposed) throw new Error("已停止");
            await new Promise((ok, fail) => out.write(chunk, (e) => (e ? fail(e) : ok())));
            have += chunk.length;
            setState(req, { done: have });
          }
        } finally {
          await new Promise((ok) => out.end(ok));
        }
      }
    }
    const size = statSync(part).size;
    if (asset.size && size !== asset.size) throw new Error(`下载的大小不对（${size}，应为 ${asset.size}）`);
    const digest = await sha256File(part);
    if (digest !== asset.sha256) {
      rmSync(part, { force: true });
      throw new Error("下载的文件校验不对（sha256），已删掉，下次重新下");
    }
    return part;
  }

  async function installOnce(req, signal) {
    const asset = assetOf(req);
    if (asset === null) throw Object.assign(new Error(`${req.id} 没有这台电脑（${platform}）能用的版本`), { code: "unavailable" });
    const attempts = (states.get(req.id)?.attempts ?? 0) + 1;
    setState(req, { state: "downloading", error: null, attempts, done: 0, total: asset.size ?? null }, { flush: true });
    const final = dirOf(req);
    const tmp = `${final}.tmp-${process.pid}`;
    const fetchAndExtract = async (which) => {
      const part = await download(req, which, signal);
      setState(req, { state: "extracting" }, { flush: true });
      rmSync(tmp, { recursive: true, force: true });
      await extractTar(part, tmp, { format: which.format ?? "gzip" });
      return part;
    };
    let part;
    let used = asset;
    try {
      part = await fetchAndExtract(asset);
    } catch (error) {
      // 下好、校验过的 xz 解不开：解码器的问题（WebAssembly 加载不了之类），改用后备格式。下载失败、校验不对照常报错。
      if (asset.fallback === undefined || state(req) !== "extracting") throw error;
      log(`${req.id}: ${asset.format} 解不开（${error instanceof Error ? error.message : String(error)}），改用 ${asset.fallback.format}`);
      used = asset.fallback;
      rmSync(join(runtime, ".downloads", `${req.id}-${req.version}-${platform}.${asset.format ?? "gzip"}.part`), { force: true });
      setState(req, { state: "downloading", done: 0, total: used.size ?? null }, { flush: true });
      part = await fetchAndExtract(used);
    }
    writeFileSync(join(tmp, ".complete"), JSON.stringify({ id: req.id, version: req.version, sha256: used.sha256, format: used.format ?? "gzip", at: now() }));
    rmSync(final, { recursive: true, force: true });
    renameSync(tmp, final);
    rmSync(part, { force: true });
    setState(req, { state: "done", done: used.size ?? null, error: null }, { flush: true });
    log(`${req.id} ${req.version} installed`);
  }

  function scheduleRetry(req) {
    if (disposed || timers.has(req.id)) return;
    const attempts = states.get(req.id)?.attempts ?? 1;
    const wait = retryMs[Math.min(attempts - 1, retryMs.length - 1)];
    const timer = setTimer(() => {
      timers.delete(req.id);
      void ensure(req.id).catch(() => {});
    }, wait);
    timer?.unref?.();
    timers.set(req.id, timer);
  }

  /** 确保装好：装好了立刻回；正在装就等同一次；没装就装。失败抛错（background 的会自动排重试）。 */
  function ensure(id, { signal } = {}) {
    const req = reqs.get(id);
    if (req === undefined) return Promise.reject(new Error(`没有声明依赖 ${id}`));
    if (installed(req)) {
      if (states.get(id)?.state !== "done") setState(req, { state: "done", error: null }, { flush: true });
      return Promise.resolve(dirOf(req));
    }
    if (!flights.has(id)) {
      const flight = installOnce(req, signal)
        .then(() => dirOf(req))
        .catch((error) => {
          const unavailable = error?.code === "unavailable";
          setState(req, { state: unavailable ? "unavailable" : "failed", error: error instanceof Error ? error.message : String(error) }, { flush: true });
          if (!unavailable && req.stage === "background") scheduleRetry(req);
          throw error;
        })
        .finally(() => flights.delete(id));
      flights.set(id, flight);
    }
    return flights.get(id);
  }

  return {
    /** 登记一个工作台的依赖（`from` 的跳过）。 */
    add(requires = []) {
      for (const r of requires) {
        if (r?.from !== undefined || typeof r?.id !== "string" || typeof r?.version !== "string") continue;
        reqs.set(r.id, { id: r.id, version: r.version, stage: STAGES.includes(r.stage) ? r.stage : "required", assets: r.assets ?? {} });
      }
    },
    has: (id) => reqs.has(id),
    /** 正在装的：Set<"id/version">（清理时不动）。 */
    busy: () => new Set([...flights.keys()].map((id) => `${id}/${reqs.get(id)?.version}`)),
    /** 这台电脑有没有能装的版本（清单里没给这个平台的资产就没有：开发时依赖还没发布）。 */
    available: (id) => (reqs.has(id) ? assetOf(reqs.get(id)) !== null : false),
    installed: (id) => (reqs.has(id) ? installed(reqs.get(id)) : false),
    /** 装好的目录（没装好也给，路径固定：PLAYWRIGHT_BROWSERS_PATH 之类可以先指过去）。 */
    path: (id) => (reqs.has(id) ? dirOf(reqs.get(id)) : null),
    statusFile: (id) => (reqs.has(id) ? statusFile(reqs.get(id)) : null),
    progress: (id) => {
      const req = reqs.get(id);
      if (req === undefined) return null;
      if (installed(req)) return { state: "done", done: null, total: null, error: null };
      const s = states.get(id);
      return s ? { state: s.state, done: s.done, total: s.total, error: s.error } : { state: "idle", done: 0, total: assetOf(req)?.size ?? null, error: null };
    },
    ready: ensure,
    /** 先把 required 的都装好（并行），然后后台开始装 background 的（不等）。 */
    async prepare(ids = [...reqs.keys()]) {
      const list = ids.map((id) => reqs.get(id)).filter(Boolean);
      await Promise.all(list.filter((r) => r.stage === "required").map((r) => ensure(r.id)));
      for (const r of list.filter((x) => x.stage === "background")) void ensure(r.id).catch(() => {});
    },
    dispose() {
      disposed = true;
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    },
  };
}

/**
 * 清掉不再用的依赖版本：`<runtime>/<id>/<version>/` 不在 keep 里的删掉，连同它的状态文件、下了一半的 .part、
 * 别的进程留下的解压临时目录。工作台升级换了依赖版本（OpenFilm 0.5.5 → 0.5.6）后旧的那份不会一直占着（每份几百 MB）。
 * @param keep - Set<"id/version">：已装工作台的当前版本和这次运行中加载着的包声明的依赖。
 * @param busy - Set<"id/version">：正在下载 / 解压的，不动。
 * @returns 删掉的 `id/version` 列表。
 */
export function pruneRuntime({ runtime, keep, busy = new Set(), log = () => {} }) {
  const removed = [];
  const list = (dir) => {
    try {
      return readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  for (const dep of list(runtime)) {
    if (!dep.isDirectory() || dep.name.startsWith(".")) continue;
    for (const entry of list(join(runtime, dep.name))) {
      if (!entry.isDirectory()) continue;
      const tmp = /^(.+)\.tmp-(\d+)$/.exec(entry.name);
      const version = tmp ? tmp[1] : entry.name;
      const key = `${dep.name}/${version}`;
      if (busy.has(key)) continue;
      // 解压临时目录：本进程的可能正在用，别的进程（上次崩了）留下的删掉。
      if (tmp && Number(tmp[2]) === process.pid) continue;
      if (!tmp && keep.has(key)) continue;
      rmSync(join(runtime, dep.name, entry.name), { recursive: true, force: true });
      if (!tmp) {
        rmSync(join(runtime, `${dep.name}-${version}.status.json`), { force: true });
        removed.push(key);
      }
    }
  }
  // 下了一半的：名字是 <id>-<version>-<平台>.<格式>.part，不在 keep 里的删掉。
  for (const part of list(join(runtime, ".downloads"))) {
    const match = [...keep, ...busy].some((key) => part.name.startsWith(`${key.replace("/", "-")}-`));
    if (!match) rmSync(join(runtime, ".downloads", part.name), { force: true });
  }
  if (removed.length > 0) log(`removed unused: ${removed.join(", ")}`);
  return removed;
}

/** 一个包声明的、要自己下载的依赖：`["id/version", …]`。 */
export function depKeys(requires = []) {
  return (Array.isArray(requires) ? requires : []).filter((r) => r?.from === undefined && typeof r?.id === "string" && typeof r?.version === "string").map((r) => `${r.id}/${r.version}`);
}
