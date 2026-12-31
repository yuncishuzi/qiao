/**
 * dsh-qiao-heatmap 的 node 半边：Agent 新会话页输入框下面那张会话热力图的数据和开关。
 *
 * 接口：POST api/qiao-heatmap，body `{ op, ... }`，回 `{ ok: true, value }` 或 `{ ok: false, error: { code, message } }`。
 *  - `counts`：`{ enabled, expanded, today, days }`，days 是本地日期 → 当天新开的会话数，最近 53 周；关着时 days 为空。
 *  - `settings` `{ enabled?, expanded? }`：读或改开关（默认开）和展开（默认收起：只画近 30 天一行），
 *    存在本行 config 的 `stateFile`（`$DSH_HOME/qiao-heatmap.json`）。
 *
 * 数据是这台电脑会话存储里每个会话的 header（`sessionPersistence.list()` 只读 header，不读对话），按 createdAt 数。
 * Agent 模式和 Bot 模式的会话都算，只有子 Agent 派生的会话不算（见 core.js 的 countedSessions）。
 * 数出来的结果留着，直到有新会话建出来（`session/created`）或开关变了。
 *
 * 登录了（config 的 kbBaseUrl、kbApiKey 都有）时还和知识库同步（sync.js，按工作区：key 所在的工作区）：启动后、新会话建出来后（去抖
 * SYNC_DELAY_MS）和每次 `counts` 之前，把还没传过的会话按（会话 id 的 SHA-256，本地日期）传上去；`counts` 显示的每天数 =
 * 云端合计 + 本机这天还没确认上传的会话数。读不到云端（没登录、断网、kb 报错）就只用本机的，和不同步时一样。
 * 热力图关着时不传也不读。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { countByDay, countedSessions, dayKey, windowStart } from "./core.js";
import { createCloud, sha256 } from "./sync.js";
export { MAX_DAYS, countByDay, countedSessions, countedTimes, dayKey, windowStart } from "./core.js";
export { createCloud, sha256 } from "./sync.js";

export const name = "qiao-heatmap";
export const inject = ["connection", "sessionPersistence"];

export const ROUTE = "/api/qiao-heatmap";
/** 启动后、新会话建出来后等多久再传：一会儿开好几个会话只传一次。 */
export const SYNC_DELAY_MS = 5000;
/** `counts` 最多等云端（先传后读）多久；到点就先回本机的数，云端的活在后台接着干，下一次 `counts` 用上。 */
export const CLOUD_BUDGET_MS = 3000;

export async function readSettings(file) {
  try {
    const value = JSON.parse(await readFile(file, "utf8"));
    return { enabled: value?.enabled !== false, expanded: value?.expanded === true };
  } catch {
    return { enabled: true, expanded: false };
  }
}

export async function writeSettings(file, settings) {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify({ enabled: settings.enabled !== false, expanded: settings.expanded === true }, null, 2) + "\n");
  await rename(temp, file);
}

const invalid = (message) => Object.assign(new Error(message), { code: "heatmap/invalid" });

/**
 * 按天合并：云端合计（只留统计窗口里的日子）加本机没在 confirmed 里的会话。
 * @param sessions - 本机算数的会话 `[{ createdAt, hash }]`。
 * @param cloud - `{ days, confirmed }`，null 时只用本机。
 * @param now - 现在。
 * @returns `{ today, days }`，同 countByDay。
 */
export function mergeDays(sessions, cloud, now) {
  if (cloud === null) return countByDay(sessions.map((session) => session.createdAt), now);
  const local = countByDay(sessions.filter((session) => session.hash === null || !cloud.confirmed.has(session.hash)).map((session) => session.createdAt), now);
  const first = dayKey(windowStart(now));
  const days = { ...local.days };
  for (const [key, count] of Object.entries(cloud.days)) {
    if (key < first || key > local.today) continue;
    days[key] = (days[key] ?? 0) + count;
  }
  return { today: local.today, days };
}

/**
 * 接口本体，与 dsh 解耦，方便测试。
 * @param deps.file - 开关文件，null 时只在内存里。
 * @param deps.listHeaders - async () => 会话 header 数组。
 * @param deps.now - () => Date。
 * @param deps.cloud - createCloud 的结果，没登录时 null（只用本机）。
 * @param deps.syncDelayMs - 去抖多久再传。
 * @param deps.cloudBudgetMs - counts 最多等云端多久。
 * @returns `{ handle(body), invalidate(), sessionCreated(), schedule(), sync(), dispose() }`。
 */
export function createHandler({ file, listHeaders, now = () => new Date(), cloud = null, syncDelayMs = SYNC_DELAY_MS, cloudBudgetMs = CLOUD_BUDGET_MS }) {
  let settings = { enabled: true, expanded: false };
  const loaded = file === null ? Promise.resolve() : readSettings(file).then((value) => {
    settings = value;
  });
  let cached = null;
  let timer = null;
  let disposed = false;
  let syncing = null; // 正在跑的上传，同一时间只有一个
  let again = false; // 跑的时候又有人要传：跑完再来一遍
  let cloudWork = null; // counts 正在等的「先传后读」

  /** 本机算数的会话，带会话 id 的哈希（没有 id 的为 null，只在本机算）。 */
  function local() {
    if (cached === null) {
      const pending = listHeaders().then((headers) => countedSessions(headers).map((session) => ({ createdAt: session.createdAt, hash: session.id === null ? null : sha256(session.id) })));
      cached = pending;
      pending.catch(() => {
        if (cached === pending) cached = null;
      });
    }
    return cached;
  }

  async function counts() {
    if (!settings.enabled) return { enabled: false, expanded: settings.expanded, today: null, days: {} };
    const remote = cloud === null ? null : await cloudCounts(dayKey(windowStart(now())));
    const sessions = await local();
    // 每次按现在重新分天：过了零点，「今天」要跟着变。
    return { enabled: true, expanded: settings.expanded, ...mergeDays(sessions, remote, now()) };
  }

  /**
   * 先把还没传的传上去再读：从备份恢复过来、云端已经有的会话，传一下（服务端去重）就算确认了，不会数两次。
   * 最多等 cloudBudgetMs：网络卡住时先回 null（只用本机，不掺云端的数，也就不会重复），活在后台接着干。
   */
  async function cloudCounts(since) {
    if (cloudWork === null) {
      const work = (async () => {
        await sync();
        return cloud.snapshot(since);
      })();
      cloudWork = work;
      work.finally(() => {
        if (cloudWork === work) cloudWork = null;
      }).catch(() => {});
    }
    let budget;
    const late = new Promise((resolve) => {
      budget = setTimeout(() => resolve(null), cloudBudgetMs);
      budget.unref?.();
    });
    try {
      return await Promise.race([cloudWork, late]);
    } catch {
      return null;
    } finally {
      clearTimeout(budget);
    }
  }

  /** 把统计窗口里还没传过的会话传上去；不抛错。正在传时不另起一个，跑完再补一遍。 */
  function sync() {
    if (syncing !== null) {
      again = true;
      return syncing;
    }
    const run = (async () => {
      let uploaded = false;
      do {
        again = false;
        uploaded = (await syncOnce()) || uploaded;
      } while (again && !disposed);
      return uploaded;
    })();
    syncing = run;
    run.finally(() => {
      if (syncing === run) syncing = null;
    }).catch(() => {});
    return run;
  }

  async function syncOnce() {
    await loaded;
    if (cloud === null || !settings.enabled || disposed) return false;
    try {
      const sessions = await local();
      const time = now();
      const start = windowStart(time);
      const end = time.getTime();
      return await cloud.upload(sessions.filter((session) => session.hash !== null && session.createdAt >= start && session.createdAt <= end).map((session) => ({ id: session.hash, day: dayKey(session.createdAt) })));
    } catch {
      return false;
    }
  }

  function schedule() {
    if (cloud === null || disposed) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void sync();
    }, syncDelayMs);
    timer.unref?.();
  }

  return {
    invalidate() {
      cached = null;
    },
    sessionCreated() {
      cached = null;
      schedule();
    },
    schedule,
    sync,
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
    async handle(body) {
      await loaded;
      const op = body?.op;
      if (op === "settings") {
        if (body.enabled !== undefined && typeof body.enabled !== "boolean") throw invalid("enabled is true or false");
        if (body.expanded !== undefined && typeof body.expanded !== "boolean") throw invalid("expanded is true or false");
        if (body.enabled !== undefined || body.expanded !== undefined) {
          const wasEnabled = settings.enabled;
          settings = { enabled: body.enabled ?? settings.enabled, expanded: body.expanded ?? settings.expanded };
          if (file !== null) await writeSettings(file, settings);
          if (settings.enabled && !wasEnabled) schedule();
        }
        return { enabled: settings.enabled, expanded: settings.expanded };
      }
      if (op === "counts") return counts();
      throw invalid(`Unknown op ${String(op)}`);
    },
  };
}

export function apply(ctx, config) {
  const text = (value) => (typeof value === "string" ? value : "");
  const file = text(config?.stateFile) !== "" ? config.stateFile : null;
  const baseUrl = text(config?.kbBaseUrl).replace(/\/+$/, "");
  const apiKey = text(config?.kbApiKey);
  const cloud = baseUrl === "" || apiKey === "" ? null : createCloud({
    baseUrl,
    apiKey,
    file: text(config?.syncFile) !== "" ? config.syncFile : null,
    warn: (message) => console.warn(message),
  });
  const handler = createHandler({
    file,
    cloud,
    listHeaders: async () => (await ctx.sessionPersistence.list()).map((snapshot) => snapshot?.header),
  });
  ctx.on("session/created", () => handler.sessionCreated());
  ctx.effect(() => {
    handler.schedule();
    return () => handler.dispose();
  }, "qiao-heatmap: cloud sync");
  const reply = (value) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE,
    methods: ["POST"],
    requestBody: "buffered",
    fetch: async (request) => {
      let body;
      try {
        body = await request.json();
      } catch {
        body = {};
      }
      try {
        return reply({ ok: true, value: await handler.handle(body) });
      } catch (error) {
        const code = typeof error?.code === "string" && error.code.startsWith("heatmap/") ? error.code : "heatmap/failed";
        if (code === "heatmap/failed") console.warn("dsh-qiao-heatmap: counting sessions failed:", error instanceof Error ? error.message : error);
        return reply({ ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } });
      }
    },
  }), "qiao-heatmap: api route");
}
