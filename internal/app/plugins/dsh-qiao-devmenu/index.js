/**
 * dsh-qiao-devmenu：桌面开发版的「调试菜单」（照手机开发版的网页调试菜单）。在电脑浏览器里打开
 * http://127.0.0.1:5190/__qiao_dev/debug，就能把 App 切到各个页面、各种状态（假数据只在页面显示这一层），
 * 打标记（#n，带截图）让 Claude「看 #n」。菜单栏「开发 → 调试菜单」打开它（Windows：Ctrl+Shift+F12）。
 *
 * 只在开发版里有：Qiao 的开发构建（Go 的 !production，devtools.go）给 dsh 进程设 `QIAO_DEV_TOOLS=1`，发布版不设；
 * qiao.patch.yml 的 qiao-devmenu 行没有它时是 disabled。这里再查一次，没有就什么都不做（不开端口、不往页面里写东西）。
 *
 * node 半边做三件事：
 * 1. 往页面 <head> 里写登记处 `__qiaoDebug`（bootstrap.js，比所有插件的前端都早），各插件的前端往里登记自己的调试动作；
 * 2. 同源接口 POST api/qiao-devmenu：App 页面（client.js）报菜单、拿命令、交调试记录（不让 WebView 直接连 127.0.0.1:5190，
 *    免得撞 CSP / 混合内容）；
 * 3. 只听 127.0.0.1 的小网页服务（默认 5190，本行 config 的 port）：网页本身和它的 state / send / mark（lib/relay.js），
 *    还有浏览器调试剧本的测试页（lib/browser-fixtures.js）；端口 +1 放测试页里的跨域登录框。
 *
 * 调试记录、标记存在 logDir（默认 Mac 上 /Volumes/Work/tmp/qiao-debug-log/desktop/，和手机的分开），
 * 看的工具是 scripts/devmenu/debug-log.mjs。截图、改窗口宽度经外壳（lib/shot.js）。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { FIXTURE_HEADERS, frameFixture, topFixture } from "./lib/browser-fixtures.js";
import { createRelay, sameMachine } from "./lib/relay.js";
import { createCdpShooter, createHost } from "./lib/shot.js";

export const name = "qiao-devmenu";
export const inject = ["connection"];
export const ROUTE = "/api/qiao-devmenu";
export const DEFAULT_PORT = 5190;

const HERE = dirname(fileURLToPath(import.meta.url));
export const BOOTSTRAP_FILE = join(HERE, "bootstrap.js");
export const PAGE_FILE = join(HERE, "page.html");

/** 开发版才有的开关（Qiao 的 !production 构建设它）。 */
export function devToolsOn(env = process.env) {
  return env?.QIAO_DEV_TOOLS === "1";
}

/** 调试记录存哪：config 给的；Mac 上 Work 宗卷的 tmp（和手机的记录挨着）；都没有就系统临时目录。 */
export function logDirOf(config = {}, env = process.env, exists = existsSync) {
  if (typeof config.logDir === "string" && config.logDir !== "") return config.logDir;
  if (typeof env.QIAO_DEBUG_LOG_DIR === "string" && env.QIAO_DEBUG_LOG_DIR !== "") return env.QIAO_DEBUG_LOG_DIR;
  if (exists("/Volumes/Work/tmp")) return "/Volumes/Work/tmp/qiao-debug-log/desktop";
  return join(tmpdir(), "qiao-debug-log", "desktop");
}

/** 页面 <head> 里的登记处脚本（不能带 `</script`，不然会把 script 元素提前关掉）。 */
export function bootstrapScript(read = () => readFileSync(BOOTSTRAP_FILE, "utf8")) {
  const text = read();
  if (/<\/script/i.test(text)) throw new Error("dsh-qiao-devmenu: bootstrap.js must not contain </script");
  return text;
}

/**
 * 装上（测试里换掉 env、服务器）。
 * @returns 装了没有。
 */
export function install(ctx, config = {}, deps = {}) {
  const env = deps.env ?? process.env;
  if (!devToolsOn(env)) return false;
  const warn = deps.warn ?? ((message) => console.warn(`dsh-qiao-devmenu: ${message}`));
  const script = bootstrapScript(deps.readBootstrap);
  ctx.on("webserver/index-inject", (table) => {
    table.push({ kind: "script", placement: "head", text: script });
  });

  const host = createHost({ api: env.QIAO_DEV_HOST, token: env.QIAO_DEV_HOST_TOKEN, fetchImpl: deps.fetch });
  const cdp = createCdpShooter({ port: env.QIAO_DEV_CDP_PORT, fetchImpl: deps.fetch });
  const relay = createRelay({
    page: deps.page ?? (() => readFile(PAGE_FILE, "utf8")),
    logDir: deps.logDir !== undefined ? deps.logDir : logDirOf(config, env),
    shoot: cdp ?? host?.shoot ?? null,
    resize: host?.resize ?? null,
  });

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
        return reply({ ok: true, value: await relay.app(body) });
      } catch (error) {
        const code = typeof error?.code === "string" && error.code.startsWith("devmenu/") ? error.code : "devmenu/failed";
        if (code === "devmenu/failed") warn(`api: ${error instanceof Error ? error.message : String(error)}`);
        return reply({ ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } });
      }
    },
  }), "qiao-devmenu: api route");

  const port = Number.isInteger(Number(config.port)) && Number(config.port) > 0 ? Number(config.port) : DEFAULT_PORT;
  ctx.effect(() => {
    const server = (deps.createServer ?? createServer)((req, res) => {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      if (!sameMachine(req.headers, port)) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("forbidden");
        return;
      }
      const fixture = topFixture(url, port + 1);
      if (fixture !== null) {
        res.writeHead(200, FIXTURE_HEADERS);
        res.end(fixture);
        return;
      }
      relay.web(req, res, url).then((handled) => {
        if (handled) return;
        res.writeHead(302, { location: "/__qiao_dev/debug" });
        res.end();
      }, (error) => {
        warn(`web: ${error instanceof Error ? error.message : String(error)}`);
        if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end("error");
      });
    });
    server.on("error", (error) => warn(`127.0.0.1:${port} 开不了（${error?.code ?? error?.message ?? error}）：网页调试菜单这次用不了，可能另一个开发版 Qiao 占着`));
    server.listen(port, "127.0.0.1", () => console.info(`dsh-qiao-devmenu: http://127.0.0.1:${port}/__qiao_dev/debug`));
    // 浏览器调试剧本（dsh-qiao-devchat bot.js）从这里知道测试页在哪。
    env.QIAO_DEV_BROWSER_BASE = `http://127.0.0.1:${port}`;
    // 热重载时马上让出端口：网页的长连接也断掉，新的一份才能接着听。
    return () => {
      server.close();
      server.closeAllConnections?.();
    };
  }, "qiao-devmenu: web page");

  // 测试页里的跨域登录框：另一个端口就是另一个源（同一个 IP，所以还是同一网站）。
  ctx.effect(() => {
    const framePort = port + 1;
    const server = (deps.createServer ?? createServer)((req, res) => {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${framePort}`);
      const body = sameMachine(req.headers, framePort) ? frameFixture(url) : null;
      res.writeHead(body === null ? 404 : 200, body === null ? { "content-type": "text/plain; charset=utf-8" } : FIXTURE_HEADERS);
      res.end(body ?? "not found");
    });
    server.on("error", (error) => warn(`127.0.0.1:${framePort} 开不了（${error?.code ?? error?.message ?? error}）：浏览器调试剧本的跨域登录框这次用不了`));
    server.listen(framePort, "127.0.0.1");
    return () => {
      server.close();
      server.closeAllConnections?.();
    };
  }, "qiao-devmenu: browser fixture frame");
  return true;
}

export function apply(ctx, config = {}) {
  install(ctx, config);
}
