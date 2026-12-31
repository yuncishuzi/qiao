/**
 * 云端工作台：目录、安装、加载前核对、后台更新（云端设计稿 2026-12-10-qiao-workbench-cloud-design.md §5）。
 *
 * 都在工作台目录 root 下（Qiao 给的 QIAO_WORKBENCH_DIR：所有账号、工作区共用一份；没有时 `$DSH_HOME/qiao-workbench`）。
 * - 目录：kb `GET /v1/workbenches`（KB_BASE_URL / KB_API_KEY，每次现读：换工作区、重新登录后 key 会变），一天拉一次，
 *   存 `<root>/catalog.json`；离线、没登录用存着的。
 * - 安装：`GET /v1/workbenches/<id>/<version>` 下包 → lib/trust.js 验（sha256、内置公钥的签名、结构）→ 解到
 *   `<root>/packs/<id>/<version>/`（先解到临时目录再改名），包的原样字节和签名留在旁边
 *   （`<version>.bundle` / `<version>.sig`），记进 `packs/installed.json`。上一个版本留着（更新坏了退回去）。
 * - 加载前核对（loadable）：每次启动都对着留着的包再验一遍签名、逐个文件比 sha256；被改过（比如 Bot 在 shell 里改了
 *   kind.js）就不加载，退回上一个版本。
 * - 更新：目录里的版本和装的不一样 → 后台下新版本（不打断正在用的），下次启动 Qiao 时用新的。
 * - 加载用运行副本（lib/run.js）：核对过的包字节写一份到 `<root>/run/…` 再 import，之后装好的那份被改也不影响这次运行。
 * - 用户自己做的（`<root>/user/<id>/`，用户 12-10 选 A）：带 kind.js 的（会在本机跑程序）整个文件夹算指纹，和用户点
 *   「信任」时记下的（`<root>/trusted.json`）一样才加载（也从运行副本）；新的、改过的等用户在「工作台」页里确认。
 *   没有 kind.js 的（只有界面、技能，界面在沙箱里，lib/ui.js）不用信任，直接从 user/ 下加载（用户 12-11 定：Agent 边改
 *   边看，改了马上刷新，index.js 监听这个文件夹）。
 *
 * 只用 Node 标准库。
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import { platformKey } from "./deps.js";
import { createRunArea, readFolder } from "./run.js";
import { FRAMEWORK, isWorkbenchId, isWorkbenchVersion, MAX_BUNDLE_BYTES, PUBLIC_KEYS, sha256, verifyBundleBytes } from "./trust.js";

export const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
const SHA_RE = /^[0-9a-f]{64}$/;

class StoreError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function writeAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/** 目录里的一条：形状不对的丢掉（kb 给的也不全信）。 */
function cleanEntry(raw) {
  if (raw === null || typeof raw !== "object") return null;
  const { id, version, manifest, sha256: sum, signature, size } = raw;
  if (!isWorkbenchId(id) || !isWorkbenchVersion(version) || !SHA_RE.test(String(sum)) || typeof signature !== "string" || !Number.isFinite(size)) return null;
  if (manifest === null || typeof manifest !== "object" || manifest.id !== id || manifest.version !== version) return null;
  return { id, version, manifest, sha256: sum, signature, size, published_at: typeof raw.published_at === "string" ? raw.published_at : null };
}

/**
 * 一个工作台的依赖在这台电脑上要下多少：`{ required, background }`（字节，xz 主文件的大小；`from` 的不算）。
 * 没有这个平台的资产就不算（开发时依赖没发布）。
 */
export function downloadSize(manifest, platform = platformKey()) {
  const out = { required: 0, background: 0 };
  for (const req of Array.isArray(manifest?.requires) ? manifest.requires : []) {
    if (req?.from !== undefined) continue;
    const asset = req?.assets?.[platform] ?? req?.assets?.any;
    if (!Number.isFinite(asset?.size)) continue;
    out[req.stage === "background" ? "background" : "required"] += asset.size;
  }
  return out;
}

/** 一个文件夹占多大（不跟符号链接）。 */
export function folderSize(dir) {
  let total = 0;
  const walk = (at) => {
    let names;
    try {
      names = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of names) {
      const full = join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        try {
          total += statSync(full).size;
        } catch {}
      }
    }
  };
  walk(dir);
  return total;
}

/**
 * @param root - 工作台目录（index.js workbenchRoot）。
 * @param env - 读 KB_BASE_URL / KB_API_KEY（每次现读）。
 */
export function createStore({ root, env = process.env, fetchImpl = fetch, publicKeys = PUBLIC_KEYS, framework = FRAMEWORK, now = () => Date.now(), log = () => {}, platform = platformKey(), run = createRunArea(root) }) {
  const packsDir = join(root, "packs");
  const userDir = join(root, "user");
  const trustFile = join(root, "trusted.json");
  const catalogFile = join(root, "catalog.json");
  const installedFile = join(packsDir, "installed.json");
  const flights = new Map(); // id → Promise（安装 / 更新）
  const states = new Map(); // id → { state: "installing" | "failed", error }
  let catalog = readJson(catalogFile, null);
  let refreshing = null;

  const installed = () => {
    const raw = readJson(installedFile, {});
    return raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  };
  const versionDir = (id, version) => join(packsDir, id, version);
  /** packs/ 和 packs/<id>/ 必须是真目录（不是符号链接）：解包、清理、核对都先过这一关，免得被链到别处去删、去读。 */
  function realDirs(id) {
    for (const path of [packsDir, join(packsDir, id)]) {
      let st;
      try {
        st = lstatSync(path);
      } catch {
        continue;
      }
      if (st.isSymbolicLink() || !st.isDirectory()) throw new StoreError(`${path} 不是普通文件夹`, "not_dir");
    }
  }
  const kb = () => {
    const base = String(env.KB_BASE_URL ?? "").replace(/\/+$/, "");
    const key = String(env.KB_API_KEY ?? "");
    if (base === "" || key === "") throw new StoreError("没有登录，拉不到工作台目录", "not_signed_in");
    return { base, key };
  };

  const signedIn = () => String(env.KB_BASE_URL ?? "") !== "" && String(env.KB_API_KEY ?? "") !== "";

  async function refresh({ force = false } = {}) {
    // 没有账号（社区版一直是）：没有云端目录，不去拉，也不算出错，页面上就没有「可以装的」。
    if (!signedIn()) return (catalog = { fetchedAt: 0, workbenches: [] });
    if (!force && catalog !== null && now() - (catalog.fetchedAt ?? 0) < CATALOG_TTL_MS) return catalog;
    refreshing ??= (async () => {
      try {
        const { base, key } = kb();
        const res = await fetchImpl(`${base}/v1/workbenches`, { headers: { authorization: `Bearer ${key}`, accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) throw new StoreError(`拉工作台目录失败（HTTP ${res.status}）`, "http");
        const body = await res.json();
        const workbenches = (Array.isArray(body?.workbenches) ? body.workbenches : []).map(cleanEntry).filter(Boolean);
        catalog = { fetchedAt: now(), workbenches };
        writeAtomic(catalogFile, JSON.stringify(catalog));
      } catch (error) {
        // 离线、没登录：用存着的；记下原因给页面。
        catalog = { ...(catalog ?? { fetchedAt: 0, workbenches: [] }), error: error instanceof Error ? error.message : String(error) };
      } finally {
        refreshing = null;
      }
      return catalog;
    })();
    return refreshing;
  }

  const entryOf = (id) => catalog?.workbenches?.find((w) => w.id === id) ?? null;

  /** 下包：最多 MAX_BUNDLE_BYTES，边读边数。 */
  async function download(entry) {
    const { base, key } = kb();
    const res = await fetchImpl(`${base}/v1/workbenches/${encodeURIComponent(entry.id)}/${encodeURIComponent(entry.version)}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new StoreError(`下载工作台失败（HTTP ${res.status}）`, "http");
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX_BUNDLE_BYTES) throw new StoreError("工作台包太大", "too_large");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  /** 验过的包解到版本目录（先解到临时目录再改名），旁边留包的原样字节和签名。 */
  function extract(bundle, bytes, signature) {
    const { id, version } = bundle.manifest;
    mkdirSync(join(packsDir, id), { recursive: true });
    realDirs(id);
    const final = versionDir(id, version);
    const tmp = `${final}.tmp-${process.pid}`;
    rmSync(tmp, { recursive: true, force: true });
    for (const f of bundle.files) {
      const target = join(tmp, ...f.path.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, Buffer.from(f.content, "base64"), { mode: f.mode });
    }
    rmSync(final, { recursive: true, force: true });
    renameSync(tmp, final);
    writeFileSync(`${final}.bundle`, bytes);
    writeFileSync(`${final}.sig`, signature);
    return final;
  }

  /** 只留当前和上一个版本。 */
  function prune(id, keep) {
    try {
      realDirs(id);
    } catch {
      return;
    }
    let names;
    try {
      names = readdirSync(join(packsDir, id));
    } catch {
      return;
    }
    for (const name of names) {
      const tmp = /\.tmp-(\d+)$/.exec(name);
      // 解压的临时目录：本进程正在用的留着，别的（上次装到一半崩了）删掉。
      if (tmp) {
        if (Number(tmp[1]) !== process.pid) rmSync(join(packsDir, id, name), { recursive: true, force: true });
        continue;
      }
      const version = name.replace(/\.(bundle|sig)$/, "");
      if (!keep.includes(version)) rmSync(join(packsDir, id, name), { recursive: true, force: true });
    }
  }

  /**
   * 装（或更新到）目录里的当前版本。同一个 id 同时只装一次。
   * @returns `{ id, version, dir, fresh }`（fresh：以前没装过，框架要立刻把它加载进来）。
   */
  function install(id) {
    if (!isWorkbenchId(id)) return Promise.reject(new StoreError("工作台 id 不对", "bad_id"));
    if (!flights.has(id)) {
      const flight = (async () => {
        states.set(id, { state: "installing", error: null });
        if (entryOf(id) === null) await refresh({ force: true });
        const entry = entryOf(id);
        if (entry === null) throw new StoreError(`目录里没有「${id}」`, "not_found");
        if (Number.isInteger(entry.manifest.framework) && entry.manifest.framework > framework) throw new StoreError("这个工作台要更新的 Qiao 才能用", "framework");
        const before = installed()[id];
        // 已经装了这个版本：核对过才算（installed.json 可能被改过、文件可能被动过），核对不过就重新下。
        if (before?.version === entry.version) {
          try {
            return { id, version: entry.version, dir: verifyInstalled(id, entry.version, before.sha256).dir, fresh: false };
          } catch (error) {
            log(`${id} ${entry.version}: ${error instanceof Error ? error.message : String(error)}，重新安装`);
          }
        }
        const bytes = await download(entry);
        const bundle = verifyBundleBytes(bytes, { sha256: entry.sha256, signature: entry.signature, id, version: entry.version, publicKeys });
        const dir = extract(bundle, bytes, entry.signature);
        const all = installed();
        all[id] = { version: entry.version, sha256: entry.sha256, previous: before?.version && before.version !== entry.version ? before.version : before?.previous ?? null, at: now() };
        writeAtomic(installedFile, JSON.stringify(all, null, 2));
        prune(id, [entry.version, all[id].previous].filter(Boolean));
        log(`${id} ${entry.version} installed${before ? ` (was ${before.version})` : ""}`);
        return { id, version: entry.version, dir, fresh: before === undefined };
      })()
        .then((out) => {
          states.delete(id);
          return out;
        })
        .catch((error) => {
          states.set(id, { state: "failed", error: error instanceof Error ? error.message : String(error) });
          throw error;
        })
        .finally(() => flights.delete(id));
      flights.set(id, flight);
    }
    return flights.get(id);
  }

  /** 卸载：删掉装的所有版本和记录（不用的依赖由框架另外清）。正在装的先等它装完，免得装完又写回来。 */
  async function uninstall(id) {
    if (!isWorkbenchId(id)) throw new StoreError("工作台 id 不对", "bad_id");
    await flights.get(id)?.catch(() => {});
    realDirs(id);
    const all = installed();
    delete all[id];
    writeAtomic(installedFile, JSON.stringify(all, null, 2));
    rmSync(join(packsDir, id), { recursive: true, force: true });
    states.delete(id);
  }

  /**
   * 核对一个装好的版本：留着的包验签；版本目录里的东西必须和包里的一模一样（不多不少、没有符号链接、逐个比 sha256）。
   * 对不上抛错。回版本目录的真实路径（import 用它）。
   */
  function verifyInstalled(id, version, expectedSha) {
    realDirs(id);
    const dir = versionDir(id, version);
    for (const path of [dir, `${dir}.bundle`, `${dir}.sig`]) {
      if (lstatSync(path).isSymbolicLink()) throw new Error(`${relative(packsDir, path)} 是符号链接`);
    }
    const bytes = readFileSync(`${dir}.bundle`);
    const signature = readFileSync(`${dir}.sig`, "utf8").trim();
    const bundle = verifyBundleBytes(bytes, { sha256: expectedSha ?? undefined, signature, id, version, publicKeys });
    const expected = new Map(bundle.files.map((f) => [f.path, f.sha256]));
    const onDisk = [];
    const walk = (at, rel) => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
        const full = join(at, entry.name);
        if (entry.isSymbolicLink()) throw new Error(`${childRel} 是符号链接`);
        if (entry.isDirectory()) walk(full, childRel);
        else if (entry.isFile()) onDisk.push(childRel);
        else throw new Error(`${childRel} 不是普通文件`);
      }
    };
    walk(dir, "");
    const extra = onDisk.filter((path) => !expected.has(path));
    if (extra.length > 0) throw new Error(`多了包里没有的文件：${extra.slice(0, 3).join("、")}`);
    for (const [path, sum] of expected) {
      const full = join(dir, ...path.split("/"));
      if (!existsSync(full)) throw new Error(`${path} 不见了`);
      if (sha256(readFileSync(full)).toString("hex") !== sum) throw new Error(`${path} 被改过`);
    }
    const real = realpathSync(dir);
    const rel = relative(realpathSync(packsDir), real);
    if (rel.startsWith("..") || rel.split(sep)[0] !== id) throw new Error("版本目录不在 packs 里面");
    return { dir: real, bundle };
  }

  /** 核对过的包写运行副本：内容取自签过名的包字节，不再读装好的文件。 */
  const runCopy = (id, version, bundle) => run.put(`cloud-${id}-${version}`, bundle.files.map((f) => ({ path: f.path, content: Buffer.from(f.content, "base64"), mode: f.mode })));

  /** 现在装着的版本核对一遍，写运行副本，回副本目录（运行中装上后加载前用：装好到加载之间也可能被动过）。 */
  function verified(id) {
    const record = installed()[id];
    if (!isWorkbenchVersion(record?.version)) throw new StoreError(`「${id}」没有装`, "not_installed");
    const { bundle } = verifyInstalled(id, record.version, record.sha256);
    return runCopy(id, record.version, bundle);
  }

  /**
   * 能加载的云端包：`{ packs: [{ id, version, dir }], broken: [{ id, dir, source, error }] }`。
   * 当前版本核对不过就退回上一个（也核对）；都不行进 broken，不加载。
   */
  function loadable() {
    const packs = [];
    const broken = [];
    for (const [id, record] of Object.entries(installed())) {
      if (!isWorkbenchId(id) || !isWorkbenchVersion(record?.version)) continue;
      try {
        const { bundle } = verifyInstalled(id, record.version, record.sha256);
        packs.push({ id, version: record.version, dir: runCopy(id, record.version, bundle) });
        continue;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        log(`${id} ${record.version}: ${reason}`);
        if (isWorkbenchVersion(record.previous)) {
          try {
            const { bundle } = verifyInstalled(id, record.previous, null);
            packs.push({ id, version: record.previous, dir: runCopy(id, record.previous, bundle) });
            log(`${id}: fell back to ${record.previous}`);
            continue;
          } catch {}
        }
        broken.push({ id, dir: versionDir(id, record.version), source: "cloud", error: `核对没通过，没有加载：${reason}` });
      }
    }
    return { packs, broken };
  }

  // ── 用户自己做的 ──
  const trusted = () => {
    const raw = readJson(trustFile, {});
    return raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  };
  /**
   * `<root>/user/` 下的每个工作台：`{ id, label, dir, code, trust, error?, files?, fingerprint? }`。
   * code：有 kind.js（会在本机跑程序）。trust：没有 kind.js 的是 "free"（不用信任）；有的 "trusted" | "new" | "changed"。
   */
  function userPacks() {
    let names = [];
    try {
      names = readdirSync(userDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const marks = trusted();
    const out = [];
    for (const entry of names) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || !isWorkbenchId(entry.name)) continue;
      const dir = join(userDir, entry.name);
      if (!existsSync(join(dir, "workbench.json"))) continue;
      let label = entry.name;
      let idError = null;
      try {
        const manifest = JSON.parse(readFileSync(join(dir, "workbench.json"), "utf8"));
        label = manifest.label || label;
        // id 要和文件夹名一样：注册表按 id 记，监听文件变化按文件夹名找（审查 follow-up 2）。
        if (manifest.id !== entry.name) idError = `workbench.json 里的 id（${String(manifest.id)}）要和文件夹名 ${entry.name} 一样`;
      } catch {}
      try {
        const { fingerprint, files } = readFolder(dir);
        // 大小写不分（APFS、NTFS 默认不分：Kind.js 也会被当成 kind.js 加载）。
        const code = files.some((f) => f.path.toLowerCase() === "kind.js");
        const mark = marks[entry.name];
        out.push({ id: entry.name, label, dir, code, fingerprint, files, trust: !code ? "free" : mark?.fingerprint === fingerprint ? "trusted" : mark ? "changed" : "new", ...(idError ? { error: idError } : {}) });
      } catch (error) {
        out.push({ id: entry.name, label, dir, code: existsSync(join(dir, "kind.js")), trust: "new", error: error instanceof Error ? error.message : String(error) });
      }
    }
    return out;
  }
  /**
   * 能加载的：带 kind.js 的信任过、没改过，写运行副本；没有 kind.js 的直接用 user/ 下的文件夹（free）。
   * @returns `[{ id, dir, free, fingerprint }]`。
   */
  function loadableUser() {
    return userPacks()
      .filter((p) => (p.trust === "trusted" || p.trust === "free") && !p.error)
      .map((p) => (p.trust === "free" ? { id: p.id, dir: p.dir, free: true, fingerprint: p.fingerprint } : { id: p.id, dir: run.put(`user-${p.id}`, p.files), free: false, fingerprint: p.fingerprint }));
  }
  /** 只要不用信任的（没有 kind.js）：`[{ id, dir, free: true, fingerprint }]`，不写运行副本（文件一变就要重读，index.js）。 */
  function freeUser() {
    return userPacks()
      .filter((p) => p.trust === "free" && !p.error)
      .map((p) => ({ id: p.id, dir: p.dir, free: true, fingerprint: p.fingerprint }));
  }
  /** user/<name>/ 是一个工作台包（有 workbench.json）：监听文件变化时分辨是包还是试用的项目文件夹。 */
  const isUserPack = (name) => isWorkbenchId(name) && existsSync(join(userDir, name, "workbench.json"));
  /** 用户点了「信任」：记下现在的指纹，写运行副本，回副本目录。 */
  function trustUser(id) {
    const pack = userPacks().find((p) => p.id === id);
    if (pack === undefined) throw new StoreError(`没有自己做的工作台「${id}」`, "not_found");
    if (pack.error) throw new StoreError(pack.error, "bad_pack");
    // 不用信任的：没什么可信任的（回 null，调用方不加载：它本来就在用，而且不能拿 user/ 下的活文件夹去 import）。
    if (!pack.code) return null;
    const marks = trusted();
    marks[id] = { fingerprint: pack.fingerprint, at: now() };
    writeAtomic(trustFile, JSON.stringify(marks, null, 2));
    return run.put(`user-${id}`, pack.files);
  }

  /** 后台更新：装了的、目录里有新版本的、框架够新的，下新版本（下次启动 Qiao 时用）。回下了的 id。 */
  async function autoUpdate() {
    await refresh();
    const updated = [];
    for (const [id, record] of Object.entries(installed())) {
      const entry = entryOf(id);
      if (entry === null || entry.version === record?.version) continue;
      if (Number.isInteger(entry.manifest.framework) && entry.manifest.framework > framework) continue;
      try {
        await install(id);
        updated.push(id);
      } catch (error) {
        log(`update ${id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return updated;
  }

  /** 页面用：目录和装了的合在一起。 */
  function overview({ loaded = new Map() } = {}) {
    const mine = installed();
    const ids = new Set([...(catalog?.workbenches ?? []).map((w) => w.id), ...Object.keys(mine)]);
    const items = [...ids].sort().map((id) => {
      const entry = entryOf(id);
      const record = mine[id] ?? null;
      const manifest = entry?.manifest ?? null;
      const state = states.get(id) ?? null;
      return {
        id,
        label: manifest?.label ?? loaded.get(id)?.label ?? id,
        icon: manifest?.icon ?? loaded.get(id)?.icon ?? null,
        pitch: manifest?.pitch ?? loaded.get(id)?.pitch ?? null,
        hints: Array.isArray(manifest?.hints) ? manifest.hints.filter((x) => typeof x === "string").slice(0, 20) : [],
        latest: entry?.version ?? null,
        installed: record?.version ?? null,
        loaded: loaded.get(id)?.version ?? null,
        size: entry?.size ?? null,
        download: manifest ? downloadSize(manifest, platform) : null,
        disk: record ? folderSize(join(packsDir, id)) : null,
        needsNewerQiao: Number.isInteger(manifest?.framework) && manifest.framework > framework,
        state: state?.state ?? null,
        error: state?.error ?? null,
      };
    });
    return { items, fetchedAt: catalog?.fetchedAt ?? null, error: catalog?.error ?? null };
  }

  return { refresh, install, uninstall, loadable, verified, autoUpdate, overview, installed, userPacks: () => userPacks().map(({ files, fingerprint, ...rest }) => rest), loadableUser, freeUser, isUserPack, trustUser, catalog: () => catalog, packsDir, userDir, run };
}
