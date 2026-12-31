/**
 * 网页上的调试菜单和 App 页面之间的中转（照手机开发服务器的 createDebugRelay，mobile/web/scripts/dev-server.mjs）。
 * 菜单、命令都在内存里：dsh 重启（或本插件热重载）就没了，App 页面下次来问时重发。
 *
 * 两头：
 * - App 页面（client.js）经 dsh 的同源接口 POST api/qiao-devmenu 调 `app(body)`：
 *   poll（报上自己、拿命令）、menu（菜单）、log（执行结果）、rec（调试记录）、size（改窗口宽度，转给外壳）、
 *   cap（录制的记录，带 end 时是录完了）。
 * - 电脑浏览器里的网页经 http://127.0.0.1:<端口>/__qiao_dev/debug 调 `web(req, res, url)`：
 *   网页本身、state（看）、send（发命令）、mark（标记：编号、截图、记一条）、capture（录制：开始 / 停止）。
 *
 * 录制（照手机的，用户 12-07「在调试页面加一个录制，然后你来分析」）：网页上点开始 → 给页面发 capture 命令，页面每帧记
 * 位置变化、DOM 变化、滚动（client.js 的 startCapture），经 cap 交过来存进 <记录目录>/cap-<n>.jsonl；同时这边一张接一张截
 * 窗口（shoot，Mac 由外壳截、Windows 走 CDP）存进 cap-<n>/<毫秒>.jpg。停了写一行 captures.jsonl。格式和手机的一样，
 * 看的工具：scripts/devmenu/debug-log.mjs cap <n>。
 *
 * 每个 App 页面一份：{ id, name, page, seen, menu, commands, log, timeline, dir }。
 * 调试记录存在 logDir：marks.jsonl（标记），<开始时间>-<名字>-<client>/events.jsonl、mark-<n>.jpg（截图），
 * 和手机的格式一样，看的工具是 scripts/devmenu/debug-log.mjs。
 */
import { appendFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

import { isBad, summarize as defaultSummarize } from "./summary.js";

/** 多久没来问算这个页面走了；网页多久没来问算关了（App 页面改回慢慢问）。 */
export const CLIENT_GONE_MS = 10000;
export const WEB_GONE_MS = 3000;
const LOG_KEEP = 30;
const TIMELINE_KEEP = 150;
const SESSIONS_KEEP = 60;
/** 录制：最长多久（页面那头也到点自己停）、截图最多几张、两张之间至少隔多久；网页点了停止、页面没回来时多久后这边收尾。 */
export const CAPTURE_MAX_MS = 120000;
const CAPTURE_FRAMES_MAX = 900;
const CAPTURE_FRAME_GAP_MS = 30;
const CAPTURE_END_WAIT_MS = 8000;
/** 一次 cap 最多收多少条。 */
const CAP_MAX = 20000;
/** 一次 rec 最多收多少条（页面那边也是这个数切）。 */
const REC_MAX = 2000;
/** 一个页面的 events.jsonl 最多写这么多（超了不再写，网页时间线照常显示）。 */
export const EVENTS_MAX_BYTES = 20 * 1024 * 1024;
/** 自己建的记录目录的名字（清理时只动这种）：<年月日-时分秒>-<名字>-<client>。 */
const OWN_DIR = /^\d{8}-\d{6}-[\p{L}\p{N}×_]{0,30}-[a-z0-9]{4,40}$/u;
/** 网页不让别的页面用框架嵌进去（防点击劫持）。 */
const PAGE_HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'" };

const stamp = (t) => {
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
};
const safe = (text) => String(text).replace(/[^\p{L}\p{N}×]+/gu, "_").slice(0, 30);
const text = (value, max = 300) => (typeof value === "string" ? value : value == null ? "" : String(value)).slice(0, max);

/**
 * 只认本机来的网页：Host 必须是 127.0.0.1 / localhost 的这个端口（防 DNS 重绑），带 Origin 的也得是它
 * （别的网站在浏览器里偷偷 POST 过来的不认）。
 */
export function sameMachine(headers, port) {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes(String(headers?.host ?? ""))) return false;
  const origin = headers?.origin;
  if (origin === undefined || origin === null || origin === "") return true;
  return hosts.some((host) => origin === `http://${host}`);
}

/**
 * @param now - 时钟（测试换）。
 * @param page - () => Promise<string>：网页（page.html）。
 * @param logDir - 调试记录存哪；null 不存（只在网页时间线上显示）。
 * @param shoot - (client, file) => Promise<void>：截 App 窗口（Mac 由外壳截、Windows 走 WebView2 的 CDP，lib/shot.js）；null 不截。
 * @param resize - ({ width } | { restore: true }) => Promise<{ width, height }>：改 App 窗口的大小（外壳做）；null 改不了。
 */
export function createRelay({ now = () => Date.now(), page = async () => "", logDir = null, shoot = null, resize = null, summarize = defaultSummarize } = {}) {
  const clients = new Map();
  let webSeen = -Infinity;
  let version = 0;
  let marks = null;

  const alive = () => {
    for (const [id, client] of clients)
      if (now() - client.seen > CLIENT_GONE_MS) {
        clients.delete(id);
        // 正在录时页面走了（刷新、关了）：录到的照样收尾
        if (client.capture) endCapture(client, "gone").catch(() => {});
        version += 1;
      }
    return [...clients.values()];
  };
  const clientOf = (body) => {
    const id = text(body?.client, 40);
    if (!/^[a-z0-9]{4,40}$/.test(id)) throw Object.assign(new Error("client"), { code: "devmenu/invalid" });
    const known = clients.has(id);
    if (!known) clients.set(id, { id, name: "", page: "", origin: "", seen: 0, menu: null, commands: [], log: [], timeline: [], dir: null, bytes: 0, capture: null });
    const client = clients.get(id);
    client.seen = now();
    return { client, known };
  };

  /** 这个页面的记录目录（第一次用时建；老的只留 SESSIONS_KEEP 个）。 */
  const dirOf = async (client) => {
    if (!logDir) return null;
    if (client.dir) return client.dir;
    client.dir = `${stamp(now())}-${safe(client.name || "桌面")}-${client.id}`;
    await mkdir(join(logDir, client.dir), { recursive: true });
    const all = (await readdir(logDir, { withFileTypes: true })).filter((item) => item.isDirectory() && OWN_DIR.test(item.name)).map((item) => item.name).sort();
    for (const old of all.slice(0, Math.max(0, all.length - SESSIONS_KEEP))) await rm(join(logDir, old), { recursive: true, force: true });
    return client.dir;
  };
  /** marks.jsonl / captures.jsonl 里最大的编号（dsh 重启也不重号）。 */
  const lastMark = async (file = "marks.jsonl") => {
    let last = 0;
    if (!logDir) return last;
    const body = await readFile(join(logDir, file), "utf8").catch(() => "");
    for (const row of body.split("\n").filter(Boolean)) {
      try {
        last = Math.max(last, JSON.parse(row).n ?? 0);
      } catch {
        // 坏行跳过。
      }
    }
    return last;
  };
  /** 记一个标记：编号、截图（截不了也记，写上为什么）。 */
  const mark = async (client, note) => {
    marks ??= await lastMark();
    marks += 1;
    const n = marks;
    const at = now();
    const dir = await dirOf(client);
    const row = { n, at, client: client.id, name: client.name, dir, text: note, page: client.page };
    if (dir && shoot) {
      try {
        await shoot(client, join(logDir, dir, `mark-${n}.jpg`));
        row.shot = `mark-${n}.jpg`;
      } catch (error) {
        row.shotError = text(error?.message ?? error, 200);
      }
    } else if (!shoot) row.shotError = "这台截不了图";
    if (logDir) {
      await mkdir(logDir, { recursive: true });
      await appendFile(join(logDir, "marks.jsonl"), `${JSON.stringify(row)}\n`);
    }
    client.timeline.push({ t: at, text: `★ 标记 #${n}${note ? `：${note}` : ""}${row.shot ? "（已截图）" : ""}`, mark: true });
    version += 1;
    return row;
  };

  let captures = null;
  /** 开始录第 n 段：给页面发命令，这边开始一张接一张截窗口。 */
  const startCapture = async (client) => {
    if (client.capture) await endCapture(client, "replaced");
    captures ??= await lastMark("captures.jsonl");
    captures += 1;
    const n = captures;
    const dir = await dirOf(client);
    const capture = { n, since: now(), dir, frames: 0, shotError: undefined, stopping: false, loop: null, endTimer: null };
    client.capture = capture;
    client.commands.push({ type: "capture", action: "start", n });
    client.timeline.push({ t: now(), text: `● 开始录制 R${n}`, mark: true });
    if (!dir || !shoot) capture.shotError = shoot ? "不存记录" : "这台截不了图";
    else {
      // 截图一张接一张（上一张存好再截下一张）：每张的文件名是截之前的时间。
      capture.loop = (async () => {
        while (client.capture === capture && !capture.stopping && capture.frames < CAPTURE_FRAMES_MAX && now() - capture.since < CAPTURE_MAX_MS) {
          const at = now();
          try {
            await shoot(client, join(logDir, dir, `cap-${n}`, `${at}.jpg`));
            capture.frames += 1;
          } catch (error) {
            capture.shotError = text(error?.message ?? error, 200);
            break;
          }
          const wait = CAPTURE_FRAME_GAP_MS - (now() - at);
          if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        }
      })();
    }
    version += 1;
    return capture;
  };
  /** 录完（页面报的，或网页上停了以后页面没回来）：停截图、写 captures.jsonl。 */
  const endCapture = async (client, reason) => {
    const capture = client.capture;
    if (!capture) return null;
    client.capture = null;
    capture.stopping = true;
    clearTimeout(capture.endTimer);
    await capture.loop?.catch(() => {});
    const row = { n: capture.n, client: client.id, name: client.name, dir: capture.dir, start: capture.since, stop: now(), reason, frames: capture.frames, castError: capture.shotError };
    if (logDir) {
      await mkdir(logDir, { recursive: true });
      await appendFile(join(logDir, "captures.jsonl"), `${JSON.stringify(row)}\n`);
    }
    client.timeline.push({ t: now(), text: `■ 录制 R${capture.n} 完了：${Math.round((row.stop - row.start) / 1000)} 秒，${capture.frames} 张截图${capture.shotError ? `（${capture.shotError}）` : ""}`, mark: true });
    version += 1;
    return row;
  };

  /** App 页面这一头。 */
  async function app(body) {
    const op = body?.op;
    const { client, known } = clientOf(body);
    if (op === "poll") {
      const name = text(body.name, 60);
      const at = text(body.page, 120);
      const origin = text(body.origin, 120);
      if (!known || name !== client.name || at !== client.page) version += 1;
      Object.assign(client, { name, page: at, origin });
      return { known, fast: now() - webSeen < WEB_GONE_MS, commands: client.commands.splice(0) };
    }
    if (op === "menu") {
      const menu = body.menu;
      if (menu === null || typeof menu !== "object" || !Array.isArray(menu.items)) throw Object.assign(new Error("menu"), { code: "devmenu/invalid" });
      client.menu = { on: true, title: text(menu.title, 120), items: menu.items };
      version += 1;
      return { ok: true };
    }
    if (op === "log") {
      client.log.push({ at: now(), text: text(body.text, 400), ok: body.ok !== false });
      client.log.splice(0, Math.max(0, client.log.length - LOG_KEEP));
      version += 1;
      return { ok: true };
    }
    if (op === "rec") {
      const events = Array.isArray(body.events) ? body.events.slice(-REC_MAX) : [];
      // 网页没开着（没人在看）：不写盘（页面那头这时也不记）
      if (events.length === 0 || now() - webSeen >= WEB_GONE_MS) return { ok: true };
      const dir = await dirOf(client);
      const lines = events.map((event) => `${JSON.stringify(event)}\n`).join("");
      const size = Buffer.byteLength(lines);
      if (dir && client.bytes + size <= EVENTS_MAX_BYTES) {
        client.bytes += size;
        await appendFile(join(logDir, dir, "events.jsonl"), lines);
      }
      for (const event of events) if (!event?.quiet) client.timeline.push({ t: Number(event?.t) || now(), text: summarize(event), bad: isBad(event) });
      client.timeline.splice(0, Math.max(0, client.timeline.length - TIMELINE_KEEP));
      version += 1;
      return { ok: true };
    }
    if (op === "cap") {
      const n = Number(body.n);
      const capture = client.capture;
      // 不是正在录的那一段（停了以后晚到的、换了一段）：只在还没收尾时收
      if (!capture || capture.n !== n) return { ok: true, ignored: true };
      const entries = Array.isArray(body.entries) ? body.entries.slice(0, CAP_MAX) : [];
      if (entries.length > 0 && capture.dir && logDir) await appendFile(join(logDir, capture.dir, `cap-${n}.jsonl`), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
      if (typeof body.end === "string") await endCapture(client, text(body.end, 20) || "web");
      return { ok: true };
    }
    if (op === "size") {
      if (!resize) throw Object.assign(new Error("这台改不了窗口大小"), { code: "devmenu/unsupported" });
      if (body.restore === true) return resize({ restore: true });
      const width = Number(body.width);
      if (!Number.isInteger(width) || width < 320 || width > 4000) throw Object.assign(new Error("width"), { code: "devmenu/invalid" });
      return resize({ width });
    }
    throw Object.assign(new Error(`Unknown op ${String(op)}`), { code: "devmenu/invalid" });
  }

  const json = (res, value, code = 200) => {
    res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(value));
    return true;
  };
  const readBody = (req) =>
    new Promise((resolve) => {
      let body = "";
      req.on("data", (part) => {
        body += part;
        if (body.length > 64 * 1024) req.destroy();
      });
      req.on("end", () => resolve(body));
      req.on("error", () => resolve(""));
    });

  /** 电脑浏览器这一头：是这里的请求就处理了回 true。 */
  async function web(req, res, url) {
    const match = /^\/__qiao_dev\/debug(\/[a-z]+)?$/.exec(url.pathname);
    if (!match) return false;
    const route = match[1] ?? "";
    if (route === "" && req.method === "GET") {
      res.writeHead(200, PAGE_HEADERS);
      res.end(await page());
      return true;
    }
    if (route === "/state" && req.method === "GET") {
      webSeen = now();
      const list = alive().map(({ id, name, page: at, menu, log, timeline, dir, capture }) => ({ id, name, page: at, on: true, menu, log, timeline, dir, capture: capture ? { n: capture.n, since: capture.since, frames: capture.frames, castError: capture.shotError } : null }));
      return json(res, { version, logDir, clients: list });
    }
    if ((route === "/send" || route === "/mark" || route === "/capture") && req.method === "POST") {
      // 只收 JSON：别的网站跨域发不了带这个类型的请求（要先问 OPTIONS，这里不答）
      if (!String(req.headers?.["content-type"] ?? "").startsWith("application/json")) return json(res, { error: "只收 JSON" }, 415);
      webSeen = now();
      let body = null;
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        body = null;
      }
      const client = clients.get(text(body?.client, 40));
      if (!client) return json(res, { error: "没有这个页面" }, 400);
      if (route === "/capture") {
        if (body.action === "start") {
          const capture = await startCapture(client);
          return json(res, { n: capture.n, castError: capture.shotError });
        }
        const capture = client.capture;
        if (!capture) return json(res, { error: "没在录" }, 400);
        capture.stopping = true;
        client.commands.push({ type: "capture", action: "stop", n: capture.n });
        // 页面交完会带 end；它要是不回来（关了、热重载了），过一会儿这边自己收尾
        capture.endTimer = setTimeout(() => {
          if (client.capture === capture) endCapture(client, "lost").catch(() => {});
        }, CAPTURE_END_WAIT_MS);
        version += 1;
        return json(res, { ok: true, n: capture.n });
      }
      if (route === "/mark") {
        const note = text(body.text, 300);
        const row = await mark(client, note);
        client.commands.push({ type: "mark", n: row.n, text: note });
        return json(res, { n: row.n, shot: Boolean(row.shot), shotError: row.shotError });
      }
      const command = body?.command;
      if (command === null || typeof command !== "object" || !["menu", "run", "reload"].includes(command.type)) return json(res, { error: "命令不对" }, 400);
      client.commands.push(command.type === "run" ? { type: "run", path: Array.isArray(command.path) ? command.path.map((part) => text(part, 120)).slice(0, 8) : [] } : { type: command.type });
      return json(res, { ok: true });
    }
    return json(res, { error: "not found" }, 404);
  }

  return { app, web, mark, endCapture, clients: () => alive(), version: () => version };
}
