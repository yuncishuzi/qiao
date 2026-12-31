/**
 * dsh-qiao-heatmap 的云端同步：把这台电脑算数的会话按（会话 id 的 SHA-256，本地日期）传到知识库，
 * 读回本账号在这个工作区、所有电脑上的按天合计。只传哈希和日期，不传标题、内容、项目路径。
 *
 * 按工作区，不按账号：会话本来就按工作区分（每个工作区一个 $DSH_HOME），个人和团队工作区的热力图各数各的。
 * 知识库接口（kb `src/http/routes/client.ts`，user key，工作区就是 key 所在的工作区）：
 *  - `POST /v1/client/workspace-session-days` `{ sessions: [{ id, day }] }`，一次最多 UPLOAD_BATCH 条，回 204。
 *  - `GET /v1/client/workspace-session-days?since=YYYY-MM-DD` → `{ days: { "YYYY-MM-DD": n } }`。
 * 早先的 `/v1/client/session-days` 按账号合计（个人和团队工作区混在一起，切到个人工作区也显示团队的数），
 * 不再用。kb 还没有新接口时回 404：这期间只用本机的数，MISSING_MS（半小时）后再试，上传和读取都等。
 *
 * 传成功的哈希记在 `file`（`$DSH_HOME/qiao-heatmap-sync.json`，每个工作区一份），按 key 分开记：用
 * sha256(baseUrl + "\n" + key) 标识——外壳只给插件地址和 key，key 换了（换账号、重新登录、切换工作区）就当新的，
 * 重传一遍（服务端按主键去重，多传无害）。状态文件 version 2 起是新接口的；version 1（旧接口记的）整份不认，全部重传。
 *
 * kb 不收的日期（按 UTC 早于 399 天前、晚于明天，留一天余量）不传；某批回 4xx（401/403/408/429 除外，
 * 那是登录或限流，过会儿再试）就把这批记成「放弃」（也存进状态文件），以后不再传、只在本机算，接着传下一批，
 * 免得一批坏数据把后面的都堵住。放弃的不算已确认，合并时不从本机扣。
 *
 * 上传和读取排成一队，一次只跑一个：读取时记下当时已确认上传的哈希，合并时只扣这些，
 * 不会因为读和传同时在路上而把一个会话数两次。
 *
 * 只用 Node 标准库。
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const UPLOAD_BATCH = 1000;
/** 知识库接口：按 key 所在的工作区存、按工作区合计。 */
export const SESSION_DAYS_PATH = "/v1/client/workspace-session-days";
/** 状态文件版本：1 是旧的按账号接口记下的「已确认」，对新接口不算数。 */
const STATE_VERSION = 2;
/** 云端合计缓存多久；有新会话传成功就提前作废。 */
export const CACHE_MS = 5 * 60 * 1000;
/** 读或传失败后多久内不再试，免得断网时每次打开新会话页都等一次。 */
export const FAILURE_MS = 60 * 1000;
/**
 * kb 回 404/405/410（还没有这个接口：客户端比 kb 先发版）后多久内上传和读取都不再试。按 FAILURE_MS 的一分钟，
 * 每台电脑每分钟要白传一批（最多 UPLOAD_BATCH 条，约 85 KB）。
 */
export const MISSING_MS = 30 * 60 * 1000;
const MISSING_STATUSES = new Set([404, 405, 410]);
/** 状态文件里最多记几个账号，旧的丢掉（丢了只是那个账号下次重传）。 */
export const MAX_ACCOUNTS = 5;
const POST_TIMEOUT_MS = 10_000;
const GET_TIMEOUT_MS = 5_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * 只有这几个是「这批数据 kb 不收」：放弃这批，只在本机算。别的 4xx（401/403 登录、429 限流、
 * 404/405/410 这个 kb 还没有这个接口——客户端比 kb 先发版时就是这样）都不是数据的问题，和 5xx 一样过会儿再试，
 * 否则 kb 上线前跑过的电脑会把整段历史永久放弃。
 */
const GIVE_UP_STATUSES = new Set([400, 413, 422]);
const utcDay = (time) => new Date(time).toISOString().slice(0, 10);

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");

async function readState(file) {
  try {
    const value = JSON.parse(await readFile(file, "utf8"));
    return value !== null && typeof value === "object" && value.version === STATE_VERSION && value.accounts !== null && typeof value.accounts === "object" ? value : { version: STATE_VERSION, accounts: {} };
  } catch {
    return { version: STATE_VERSION, accounts: {} };
  }
}

async function writeState(file, state) {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(state) + "\n");
  await rename(temp, file);
}

/** 云端回的按天合计，只留格式对的。 */
function cleanDays(value) {
  const days = {};
  if (value === null || typeof value !== "object") return null;
  for (const [key, count] of Object.entries(value)) {
    if (DAY.test(key) && Number.isSafeInteger(count) && count > 0) days[key] = count;
  }
  return days;
}

/**
 * @param deps.baseUrl / deps.apiKey - 知识库地址（不带 /v1）和用户的 key，都不为空。
 * @param deps.file - 同步状态文件，null 时只记在内存里（每次启动重传）。
 * @param deps.fetch / deps.now / deps.warn - 测试替身、记日志。
 * @returns `{ account, upload(sessions), snapshot(since) }`。
 */
export function createCloud({ baseUrl, apiKey, file, fetch = globalThis.fetch, now = Date.now, warn = () => {} }) {
  const base = String(baseUrl).replace(/\/+$/, "");
  const account = sha256(`${base}\n${apiKey}`);
  let confirmed = null; // Set：本账号已确认上传的哈希
  let givenUp = null; // Set：kb 回过 4xx、不再传的哈希（只在本机算）
  let state = null;
  let cache = null; // { since, at, days, confirmed }
  let failedAt = null;
  let missingAt = null; // kb 上次说没有这个接口的时间（上传、读取共用）
  let uploadFailedAt = null;
  let chain = Promise.resolve();

  const queue = (task) => {
    const run = chain.then(task, task);
    chain = run.catch(() => {});
    return run;
  };

  async function load() {
    if (confirmed !== null) return;
    state = file === null ? { version: STATE_VERSION, accounts: {} } : await readState(file);
    const mine = state.accounts[account];
    const hashes = (list) => new Set(Array.isArray(list) ? list.filter((sid) => typeof sid === "string" && HEX64.test(sid)) : []);
    confirmed = hashes(mine?.sids);
    givenUp = hashes(mine?.gaveUp);
    for (const sid of confirmed) givenUp.delete(sid);
  }

  async function save() {
    state.version = STATE_VERSION;
    state.accounts[account] = { at: now(), sids: [...confirmed], gaveUp: [...givenUp] };
    const keys = Object.keys(state.accounts);
    if (keys.length > MAX_ACCOUNTS) {
      keys.sort((a, b) => (state.accounts[b]?.at ?? 0) - (state.accounts[a]?.at ?? 0));
      for (const key of keys.slice(MAX_ACCOUNTS)) delete state.accounts[key];
    }
    if (file !== null) await writeState(file, state);
  }

  const kb = (path, init) => fetch(`${base}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${apiKey}`, ...(init.body ? { "content-type": "application/json" } : {}) },
  });

  return {
    account,

    /**
     * 传还没传过的会话。失败就停，已传成功的批次照样记下，其余下次再传（失败后 FAILURE_MS 内不试）；不抛错。
     * @param sessions - 本机统计窗口里算数的全部会话 `[{ id: 哈希, day }]`；不在里面的哈希从状态里清掉。
     * @returns 这次有没有新传成功的。
     */
    upload: (sessions) => queue(async () => {
      await load();
      const time = now();
      const missing = missingAt !== null && time - missingAt < MISSING_MS;
      const retry = !missing && (uploadFailedAt === null || time - uploadFailedAt >= FAILURE_MS);
      const first = utcDay(time - 399 * DAY_MS);
      const last = utcDay(time + DAY_MS);
      const current = new Set();
      const pending = [];
      for (const session of sessions) {
        if (!HEX64.test(session.id) || !DAY.test(session.day) || current.has(session.id)) continue;
        current.add(session.id);
        if (confirmed.has(session.id) || givenUp.has(session.id)) continue;
        // kb 不收的日期（钟不准）：不传，只在本机算。
        if (session.day < first || session.day > last) continue;
        pending.push({ id: session.id, day: session.day });
      }
      // 本机已经没有（删掉了、出了统计窗口）的哈希不用再记：合并时只扣本机还在数的会话。
      let changed = false;
      for (const set of [confirmed, givenUp]) {
        for (const sid of set) {
          if (!current.has(sid)) {
            set.delete(sid);
            changed = true;
          }
        }
      }
      let uploaded = false;
      for (let i = 0; retry && i < pending.length; i += UPLOAD_BATCH) {
        const batch = pending.slice(i, i + UPLOAD_BATCH);
        try {
          const response = await kb(SESSION_DAYS_PATH, {
            method: "POST",
            body: JSON.stringify({ sessions: batch }),
            signal: AbortSignal.timeout(POST_TIMEOUT_MS),
          });
          try {
            await response.body?.cancel();
          } catch {}
          if (GIVE_UP_STATUSES.has(response.status)) {
            // 这批 kb 不收：不再传，只在本机算，接着传下一批。
            warn(`dsh-qiao-heatmap: upload answered ${response.status}, giving up ${batch.length} sessions`);
            for (const session of batch) givenUp.add(session.id);
            changed = true;
            continue;
          }
          if (!response.ok) {
            warn(`dsh-qiao-heatmap: upload answered ${response.status}`);
            uploadFailedAt = time;
            if (MISSING_STATUSES.has(response.status)) missingAt = time;
            break;
          }
          missingAt = null;
        } catch (error) {
          warn(`dsh-qiao-heatmap: upload failed: ${error instanceof Error ? error.message : error}`);
          uploadFailedAt = time;
          break;
        }
        uploadFailedAt = null;
        for (const session of batch) confirmed.add(session.id);
        uploaded = changed = true;
      }
      if (uploaded) cache = null;
      if (changed) {
        try {
          await save();
        } catch (error) {
          warn(`dsh-qiao-heatmap: saving sync state failed: ${error instanceof Error ? error.message : error}`);
        }
      }
      return uploaded;
    }),

    /**
     * 云端按天合计和读的那一刻已确认上传的哈希。
     * @param since - 最早的日期键。
     * @returns `{ days, confirmed }`，读不到（断网、kb 报错、回的不对）时 null；不抛错。
     */
    snapshot: (since) => queue(async () => {
      const time = now();
      if (cache !== null && cache.since === since && time - cache.at < CACHE_MS) return cache;
      if (failedAt !== null && time - failedAt < FAILURE_MS) return null;
      if (missingAt !== null && time - missingAt < MISSING_MS) return null;
      try {
        await load();
        const taken = new Set(confirmed);
        const response = await kb(`${SESSION_DAYS_PATH}?since=${encodeURIComponent(since)}`, { method: "GET", signal: AbortSignal.timeout(GET_TIMEOUT_MS) });
        if (MISSING_STATUSES.has(response.status)) missingAt = time;
        if (!response.ok) throw new Error(`answered ${response.status}`);
        missingAt = null;
        const days = cleanDays((await response.json())?.days);
        if (days === null) throw new Error("no days in the answer");
        cache = { since, at: time, days, confirmed: taken };
        failedAt = null;
        return cache;
      } catch (error) {
        warn(`dsh-qiao-heatmap: reading cloud counts failed: ${error instanceof Error ? error.message : error}`);
        failedAt = time;
        return null;
      }
    }),
  };
}
