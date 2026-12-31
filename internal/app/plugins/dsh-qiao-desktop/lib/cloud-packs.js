/**
 * 从知识库拉快捷输入的包（用户 2026-12-23：优化完不用等发版；每次启动都拉一次最新的）：`GET /v1/client/quick-packs`。
 *
 * - recipes 做法包：按 id 盖在自带的做法上（lib/pack.js mergeRecipes）；tuning：决策题的字和门槛（lib/tuning.js）。
 * - 启动时先用上次存下的（不等网络），马上拉一次；没拉到隔 RETRY_MS 再试；之后每 EVERY_MS 一次。拉到就生效，不用重启。
 * - 云端说没有（收回了、这个版本不给）：去掉，回到自带的。连不上、出错：留着手里的。
 * - 换了客户端版本，存下的 tuning 先不用（它是照上一版的题写的），等拉到再说；做法包按版本号和自带的比，不受影响。
 * - 存在 <DSH_HOME>/qiao-desktop/cloud-packs.json（按账号分开）。QIAO_QUICK_CLOUD=0 不拉也不用。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkPack } from "./pack.js";
import { applyTuning, tuningProblems } from "./tuning.js";

export const PACKS_FILE = "cloud-packs.json";
export const PACKS_PATH = "/v1/client/quick-packs";
export const RETRY_MS = [15_000, 60_000, 5 * 60_000];
export const EVERY_MS = 3600_000;
const KINDS = ["recipes", "tuning"];

/** 云端来的做法不许动的应用：终端类（等于执行命令）、钥匙串、系统设置、Qiao 自己。 */
const OFF_LIMITS = /terminal|iterm|warp|ghostty|kitty|alacritty|keychain|systempreferences|systemsettings|script ?editor|automator|shortcuts|passwords?|powershell|\bcmd\b|regedit|qiao|终端|钥匙串|系统设置|偏好设置|脚本编辑器|自动操作|快捷指令|密码|命令提示符|注册表/i;

/** 云端的做法包 → 能用的：每条过 checkPack，再去掉碰 OFF_LIMITS 的。 */
export function cloudRecipes(entry) {
  const { pack, dropped, why } = checkPack({ ...entry?.body, version: entry?.version });
  if (!pack) return { pack: null, dropped, why };
  const recipes = [];
  for (const r of pack.recipes) {
    if (r.commands.length && [...r.app.names, ...r.app.bundleIds].some((n) => OFF_LIMITS.test(n))) dropped.push({ id: r.id, why: "这个应用的做法不能下发" });
    else recipes.push(r);
  }
  const remove = Array.isArray(entry.body.remove) ? entry.body.remove.filter((id) => typeof id === "string") : [];
  return { pack: { ...pack, recipes, remove }, dropped };
}

export function createCloudPacks({ dir, env = process.env, fetch = (...a) => globalThis.fetch(...a), log = () => {}, later = setTimeout } = {}) {
  const file = join(dir, PACKS_FILE);
  const client = String(env.QIAO_VERSION ?? "dev").slice(0, 40);
  /** 手里的：{ recipes: { version, body } | null, tuning: … } */
  let held = { recipes: null, tuning: null };
  let recipes = null;

  function use(kind) {
    const entry = held[kind];
    if (kind === "tuning") {
      for (const p of entry ? tuningProblems(entry.body) : []) log(`cloud tuning ${entry.version}: ${p}`);
      applyTuning(entry?.body ?? null);
      return;
    }
    if (!entry) { recipes = null; return; }
    const { pack, dropped, why } = cloudRecipes(entry);
    if (!pack) log(`cloud recipes ${entry.version}: ${why}`);
    for (const d of dropped) log(`cloud recipes ${entry.version}: dropped ${d.id} (${d.why})`);
    recipes = pack;
  }
  const good = (e) => e && Number.isInteger(e.version) && e.version > 0 && e.body && typeof e.body === "object" ? { version: e.version, body: e.body } : null;

  async function load() {
    try {
      const saved = JSON.parse(await readFile(file, "utf8"));
      held = { recipes: good(saved?.recipes), tuning: saved?.client === client ? good(saved?.tuning) : null };
    } catch { return; /* 没有、坏了：等拉到 */ }
    for (const kind of KINDS) use(kind);
  }

  /** 拉一次。拉到了（包括「没有」）回 true。 */
  async function pull() {
    const base = String(env.KB_BASE_URL ?? "").trim().replace(/\/+$/, "");
    const token = String(env.KB_API_KEY ?? "").trim();
    if (!base || !token) return false;
    const query = new URLSearchParams({ client, ...Object.fromEntries(KINDS.filter((k) => held[k]).map((k) => [k, String(held[k].version)])) });
    let got;
    try {
      const res = await fetch(`${base}${PACKS_PATH}?${query}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) return false;
      got = await res.json();
    } catch { return false; }
    if (!got || typeof got !== "object" || !KINDS.every((k) => Object.hasOwn(got, k))) return false;
    const changed = [];
    for (const kind of KINDS) {
      const entry = got[kind];
      if (entry?.same === true && entry.version === held[kind]?.version) continue;
      const next = entry === null ? null : good(entry);
      if (entry !== null && !next) continue; // 回得不对：留着手里的
      if (next === null && held[kind] === null) continue;
      held = { ...held, [kind]: next };
      use(kind);
      changed.push(`${kind} ${next?.version ?? "none"}`);
    }
    if (changed.length) {
      log(`cloud packs: ${changed.join(", ")}`);
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(`${file}.tmp`, JSON.stringify({ client, ...held }), { mode: 0o600 });
        await rename(`${file}.tmp`, file);
      } catch (error) { log(`cloud packs: not saved (${error?.code ?? error?.name})`); }
    }
    return true;
  }

  return {
    load,
    pull,
    /** 现在能用的云端做法包（没有是 null）。 */
    recipes: () => recipes,
    /** 用着哪一版（0 是没有），跟用时记录一起记：比较发布前后。 */
    versions: () => ({ recipes: held.recipes?.version ?? 0, tuning: held.tuning?.version ?? 0 }),
    start() {
      if (env.QIAO_QUICK_CLOUD === "0") return () => {};
      let timer = null;
      let stopped = false;
      let misses = 0;
      const next = async () => {
        const ok = await pull();
        if (stopped) return;
        const wait = ok ? EVERY_MS : RETRY_MS[misses] ?? EVERY_MS;
        misses = ok ? 0 : misses + 1;
        timer = later(() => void next(), wait);
        timer?.unref?.();
      };
      void load().then(() => (stopped ? undefined : next()));
      return () => { stopped = true; clearTimeout(timer); };
    },
  };
}
