/**
 * dsh-qiao-composer 的 node 半边：只存一个偏好——输入框拖出来的高度（界面全在 client.js：权限、计划、附件、排队条、
 * 上下文用量、卡片外形和上边缘的拖动条）。
 *
 * 接口：POST api/qiao-composer，body `{ op, ... }`，回 `{ ok: true, value }` 或 `{ ok: false, error: { code, message } }`。
 *  - `prefs`：回 `{ inputHeight }`（像素整数；没拖过或恢复了自动时为 null）。
 *  - `set` `{ inputHeight }`：存下再回同样的东西。null 表示恢复自动高度；其余要在 MIN_HEIGHT–MAX_HEIGHT 之间，否则拒。
 * 存在本行 config 的 `stateFile`（`$DSH_HOME/qiao-composer.json`）：Qiao 每次启动页面 origin 会变，localStorage 留不住。
 *
 * 另外注册 projection `qiaoBranchUsage`（branch-usage.js）：分支会话只算自己那段的用量。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { branchUsageProjection } from "./branch-usage.js";

export const name = "qiao-composer";
export const ROUTE = "/api/qiao-composer";
/** 和 client.js 的拖动范围一致：再矮就是自动高度，再高输入框会把对话挤没。 */
export const MIN_HEIGHT = 48;
export const MAX_HEIGHT = 900;

/**
 * 校验一个高度。
 * @param value - 页面送来的值。
 * @returns 整数像素或 null（自动）；不合法时 undefined。
 */
export function cleanHeight(value) {
  if (value === null) return null;
  if (!Number.isInteger(value) || value < MIN_HEIGHT || value > MAX_HEIGHT) return undefined;
  return value;
}

/**
 * 偏好文件：读坏了、没有都当没拖过；写先写临时文件再改名，半截写不坏旧的。
 * @param file - 文件路径；空字符串时只记在内存里（没有 DSH_HOME 的测试、开发环境）。
 */
export function createPrefsStore(file) {
  let cache;
  async function read() {
    if (cache !== undefined) return cache;
    let height = null;
    if (file) {
      try {
        const doc = JSON.parse(await readFile(file, "utf8"));
        height = cleanHeight(doc?.inputHeight) ?? null;
      } catch { /* 没有或读坏了：自动高度 */ }
    }
    cache = { inputHeight: height };
    return cache;
  }
  async function write(inputHeight) {
    cache = { inputHeight };
    if (file) {
      await mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(cache, null, 2) + "\n");
      await rename(tmp, file);
    }
    return cache;
  }
  return { read, write };
}

/**
 * 处理一次请求。
 * @param store - createPrefsStore 的结果。
 * @param body - 请求体。
 */
export async function handle(store, body) {
  switch (body?.op) {
    case "prefs":
      return store.read();
    case "set": {
      const height = cleanHeight(body.inputHeight);
      if (height === undefined) throw Object.assign(new Error(`inputHeight must be null or an integer ${MIN_HEIGHT}–${MAX_HEIGHT}`), { code: "composer/invalid" });
      return store.write(height);
    }
    default:
      throw Object.assign(new Error(`Unknown op ${String(body?.op)}`), { code: "composer/invalid" });
  }
}

export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || "";
  const store = createPrefsStore(config.stateFile || (home ? join(home, "qiao-composer.json") : ""));
  const reply = (value) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
  ctx.inject(["connection"], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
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
          return reply({ ok: true, value: await handle(store, body) });
        } catch (error) {
          const code = typeof error?.code === "string" && error.code.startsWith("composer/") ? error.code : "composer/failed";
          return reply({ ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } });
        }
      }
    }), "qiao-composer: prefs route");
  });
  // 分支会话自己的用量（branch-usage.js），输入框下面那行用量读它。register 回的就是注销函数，交给 effect 随插件卸载。
  ctx.inject(["sessionProjections"], (scope) => {
    scope.effect(() => scope.sessionProjections.register(branchUsageProjection), "qiao-composer: branch usage projection");
  });
}
