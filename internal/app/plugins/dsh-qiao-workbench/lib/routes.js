/**
 * 页面用的接口，挂在 dsh web server 的 `/qiao-workbench/v1/*`（和 dsh 自己的页面同一个鉴权）：
 *
 *   GET  events                        → text/event-stream：hello / orphans / changes（lib/push.js），页面不用轮询
 *   GET  kinds                         → { kinds: [{ id, label, icon, ok, reason? }], broken: [{ id?, source, error }] }
 *   GET  projects?kind=&session=       → { root, projects: [{ name, folder, updated, duration?, poster? }] }
 *                                          会话工作目录下这个工作台的项目，最近改过的在前；duration（秒）、poster（有没有封面）
 *                                          由 kind.describe 给（剪辑：OpenFilm 的项目列表）
 *   GET  projects?kind=&bot=           → 同上，Bot 的工作目录下（Bot 页），另加 rooms: [{ roomId, name, root, projects }]
 *   POST create { kind, session|bot, name? } → { name, folder }                    新建一个项目
 *   GET  bot-events?since=&bot=        → { seq, events: [{ seq, botId, kind, folder, name }] }  Bot 刚打开的项目
 *        &scope=own：只要不在它任何群文件夹里的（Bot 私聊页）；&room=：只要在这个群文件夹里的（群页，各成员的都要）
 *   projects / create 带 room（和 bot 一起）：只看 / 建在这个 Bot 所在的这个群的文件夹里（群页的工作台）
 *   POST open { kind, folder, theme?, parent? } → { url }                         编辑器地址（带 Studio 的 key，只给页面）；
 *                                                                                theme 首帧主题，parent 页面自己的来源（编辑器和它 postMessage）
 *   POST alive { kind, folder? }       → { missing, restarted }                   有标签开着：别停 Studio，停了就拉起来；文件夹没了回 missing
 *
 * 项目卡片（folder 必须是这个会话 / Bot 能看到的某个项目根下面的一层文件夹，否则 404）：
 *   GET  poster?kind=&folder=&session=|bot=      → 封面图（kind.poster；没有 404）
 *   POST rename { kind, folder, name, session|bot }   → { name, folder }      改名（kind.rename 优先，比如 OpenFilm 的接口）
 *   POST duplicate { kind, folder, session|bot }      → { name, folder }      复制一份放在旁边（kind.duplicateSkip 定不拷的）
 *   POST trash { kind, folder, session|bot }          → {}                    移到废纸篓（kind.trash 优先）
 *   POST reveal { kind, folder, session|bot }         → {}                    在访达 / 资源管理器里显示
 *
 * 云端工作台（左侧栏「工作台」页的「全部」，lib/store.js）：
 *   GET  store                → { items: [{ id, label, icon, pitch, latest, installed, loaded, source, size, download, disk,
 *                                  needsNewerQiao, state, error, deps }], fetchedAt, error }   目录（一天拉一次）+ 装了的 + 依赖进度
 *   POST store/refresh {}     → 同上，现拉一次目录
 *   POST store/install { id } → { applied, item }   装（或更新到）目录里的版本；以前没装过的立刻能用（applied），更新下次启动生效
 *   POST store/uninstall { id } → { item }
 *   GET  install/pending?session=     → { tickets: [{ ticket, bot, id, label, size, pitch, why, state, error }] }
 *                                        这个会话里 workbench_install 等着用户点的安装卡（lib/install.js）
 *   POST install/decide { ticket, yes } → { state, error? }   用户点了「安装」/「不用」（装完才回）
 *   POST store/trust { id }   → { applied, item }   信任一个自己做的工作台（用户 12-10 选 A：带 kind.js 的新的、改过的都要点过才加载）
 *   POST store/user-reveal { id } → {}            在访达 / 资源管理器里显示自己做的工作台的文件夹
 *   POST store/user-trash { id }  → {}            把自己做的工作台移到废纸篓
 *
 * 只有界面的工作台（没有 kind.js，lib/ui.js，§3.8）：
 *   POST open { kind, folder, session? }  → { url, secret, sandbox: true }   url 是本接口下的 ui/<token>/…（token 现发，绑定项目文件夹）；
 *                                  带 session（Agent 会话右栏开的）就记进「最近打开」
 *   GET  recents                → { items: [{ kind, folder, name, cwd, session, at }] }   左侧栏「工作台」页的「最近打开」（lib/recents.js；cwd = 项目所在的工作目录）
 *   GET  ui/<token>/<路径>       → 界面文件（不走登录：凭 token；沙箱 CSP；.html 最前面插上桥的小库 __qiao/workbench.js）
 *   GET  ui/<token>/__qiao/qiao-ui/<文件> → 客户端带的 qiao-ui（tokens.css、components.css、qiao-ui.js、react、react-dom）
 *   GET  ui/<token>/__files/<路径> → 项目里的文件（wb.files.url：只读，支持 Range）
 *   POST ui-files { token, op, … } → lib/ui.js fileOp（外层转来的文件操作，只在这个项目文件夹里）
 *   POST ui-upload?token=&path=[&offset=&total=]   → { size, mtime }（分块没传完回 { received }）   原始字节流式写（wb.files.upload，大文件分块）
 *   GET  create-dir             → { dir }   「创建工作台」的会话的工作目录（自己做的工作台放的地方，没有就建）
 *   GET  changes                → { version, stamps: { [id]: 指纹前 12 位 } }   自己做的工作台变了（Agent 在改）：页面重拉种类表、
 *                                  开着的界面重新载入
 *
 * POST 只收 JSON：别的网站跨域发不了带这个类型的请求。
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

import { checkRoot, duplicateProject, listProjects, projectIn, projectsRoot, renameProject, resolveProject, reveal as revealFolder, sharedProject, trashFallback } from "./projects.js";
import { actionText, checkArgs, grantFor, ownerOfWhere } from "./actions.js";
import { contentHash } from "./grants.js";
import { checkLogin } from "./logins.js";
import { pageToolName, toolLabel } from "./pagetools.js";
import { bridgeScript, codeOf, createUiSessions, FILES_BODY_MAX, fileOp, importFiles, injectBridge, listWorkdir, looksLikeProject, serveProjectFile, typeOf, UI_HEADERS, UiError, uiAi, uiFile, uploadFile } from "./ui.js";

/** kind.describe 最多等多久（Studio 要拉起来时约 1 秒）：超了列表照样出，只是没有封面和时长。 */
const DESCRIBE_MS = 4000;
/** 真实路径（不存在就原样）：比两个项目根是不是同一个。 */
function realOrSame(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** 封面上限：再大就不是封面了。 */
export const POSTER_MAX_BYTES = 10 * 1024 * 1024;

/** 按文件头认图片（不信 kind 报的类型：用户设的封面可能是 Bot 放的符号链接，指着任意文件）。回 MIME 或 null。 */
export function pictureType(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (/^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6))) return "image/gif";
  return null;
}

export const PREFIX = "/qiao-workbench/v1";

/**
 * 给 dsh 0.3 webServer.register 的 auth：沙箱页面 ui/<token>/… 是不透明来源，子资源请求带不了 cookie，
 * 凭 token 放行（anonymous）；其余接口照常要登录。dsh 0.3 默认全要登录，不写这个页面的 css、js、桥全是 401。
 */
export const routeAuth = (request) => {
  const path = request?.url?.pathname ?? String(request?.url ?? "");
  return path.startsWith(`${PREFIX}/ui/`) ? "anonymous" : "required";
};

/**
 * 挂在 dsh 0.3 的 webserver/authorize 上（prepend，排在 dsh 连接层前面）：沙箱页面是不透明来源，它拿 css、js 时浏览器带
 * `Sec-Fetch-Site: cross-site`（有的还带 `Origin: null`），dsh 的来源检查对免登录的路由也一律 403。
 * 只管 ui/<token>/… 的 GET / HEAD：去掉这两个跨站标记后仍过 dsh 自己的 Host 检查（防 DNS 重绑定），过了放行，
 * 不过 403；别的请求回 undefined，照常交给 dsh。
 * @param isTrusted - (facts) => boolean：dsh 的 connection.isTrustedRequest。
 */
export function uiAuthorize(isTrusted) {
  return (request, policy) => {
    if (policy !== "anonymous") return undefined;
    const path = request?.url?.pathname;
    if (typeof path !== "string" || !path.startsWith(`${PREFIX}/ui/`)) return undefined;
    if (request.method !== "GET" && request.method !== "HEAD") return undefined;
    const headers = { ...(request.headers ?? {}) };
    delete headers.origin;
    delete headers["sec-fetch-site"];
    let trusted = false;
    try {
      trusted = isTrusted({ ...request, headers, url: request.url.href }) === true;
    } catch {
      trusted = false;
    }
    return trusted ? { kind: "allow" } : { kind: "deny", status: 403 };
  };
}
/** 沙箱页面能引用的 qiao-ui 文件（__qiao/qiao-ui/<名字>）。 */
const QIAO_UI_FILES = new Set(["tokens.css", "components.css", "icons.css", "qiao-ui.js", "react.production.min.js", "react-dom.production.min.js", "REACT-LICENSE"]);
const MAX_BODY = 16 * 1024;

class RouteError extends Error {
  constructor(status, message, code = codeOf(status)) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
/** 工作台页面已经关了（token 过期、Qiao 重启过）：外层看到 CLOSED 会自己重开一次。 */
const closed = (message = "这个界面已经关了，刷新一下") => new RouteError(410, message, "CLOSED");

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req, max = MAX_BODY) {
  if (!String(req.headers?.["content-type"] ?? "").startsWith("application/json")) throw new RouteError(415, "只收 JSON");
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new RouteError(413, "请求太大");
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body === null || typeof body !== "object") throw new Error();
    return body;
  } catch {
    throw new RouteError(400, "不是 JSON");
  }
}

/**
 * @param deps.reject - (req) => 拒绝的状态码或 undefined（dsh 的 connection.requestRejection）。
 * @param deps.registry - { packs: Map, broken: [], kinds: Map<id, kind> }。
 * @param deps.cwdOf - async (sessionId) => 会话的工作目录或 null。
 * @param deps.sharedBase - 不分项目的工作台（清单 project: false）的共用文件夹放在哪（`<工作台目录>/shared`）。
 */
export function createRoutes({ reject, registry, cwdOf, sharedBase = null, botDirOf = () => null, botRoomsOf = () => [], botEvents = null, reveal = revealFolder, trash = trashFallback, store = null, onInstalled = async () => ({ applied: false }), onUninstalled = () => {}, onTrusted = async () => ({ applied: false }), onUserChanged = () => {}, changes = () => ({ version: 0, stamps: {} }), qiaoUi = null, desk = null, debug = null, uiSessions = createUiSessions(), grants = null, activity = null, pageHub = null, edits = null, toggles = null, recents = null, onToggled = () => {}, botMade = () => false, onEditFinish = (_id, run) => run(), suggestions = null, push = null, browser = { api: process.env.QIAO_BROWSER_API, token: process.env.QIAO_BROWSER_TOKEN } }) {
  const packOf = (id) => {
    const pack = typeof id === "string" ? registry.packs.get(id) : undefined;
    if (pack === undefined) throw new RouteError(404, `没有「${id}」这种工作台`);
    return pack;
  };
  // 会话的工作目录；Bot 页没有会话，带 bot（Bot 的工作目录，私聊和群里共用一个工作台）。
  /** Bot 在某个群里干活的文件夹（群页的工作台）；不是这个群的成员 404。 */
  const roomDirFor = (bot, room) => {
    const found = botRoomsOf(bot).find((r) => r.roomId === room);
    if (!found?.dir) throw new RouteError(404, "这个 Bot 不在这个群里");
    return found.dir;
  };
  const cwdFor = async (session, bot, room) => {
    if (typeof bot === "string" && bot !== "" && typeof room === "string" && room !== "") return roomDirFor(bot, room);
    if (typeof bot === "string" && bot !== "") {
      const dir = botDirOf(bot);
      if (typeof dir !== "string" || dir === "") throw new RouteError(404, "找不到这个 Bot 的工作目录");
      return dir;
    }
    if (typeof session !== "string" || session === "") throw new RouteError(400, "要带 session 或 bot");
    const cwd = await cwdOf(session);
    if (typeof cwd !== "string" || cwd === "") throw new RouteError(404, "找不到这个会话的工作目录");
    return cwd;
  };

  /** 这个会话 / Bot 能看到的项目根：自己的工作目录下的，Bot 再加它在各群文件夹里的。 */
  const rootsFor = async (pack, session, bot) => {
    const roots = [projectsRoot(await cwdFor(session, bot), pack)];
    if (typeof bot === "string" && bot !== "") for (const r of botRoomsOf(bot)) roots.push(projectsRoot(r.dir, pack));
    return roots;
  };
  /** 页面要动的项目：必须在 rootsFor 里，否则 404。 */
  const projectFor = async (pack, folder, session, bot) => {
    const project = projectIn(await rootsFor(pack, session, bot), folder);
    if (project === null) throw new RouteError(404, "找不到这个项目");
    return project;
  };
  /** 列表里每个项目的补充信息（kind.describe）：出错或太慢就不要了。 */
  const describe = async (kind, folders) => {
    if (typeof kind?.describe !== "function" || folders.length === 0) return {};
    let timer;
    try {
      return (await Promise.race([kind.describe(folders), new Promise((ok) => (timer = setTimeout(() => ok({}), DESCRIBE_MS)))])) ?? {};
    } catch {
      return {};
    } finally {
      clearTimeout(timer);
    }
  };

  /** 「工作台」页的列表：store 的目录 + 注册表里加载着的（开发目录、用户自己做的也列出来）+ 依赖进度。 */
  const storeView = () => {
    const loaded = new Map([...registry.packs.values()].map((p) => [p.id, { version: p.version ?? null, label: p.label, icon: p.icon ?? null, pitch: p.pitch ?? null, source: p.source }]));
    const view = store.overview({ loaded });
    const seen = new Set(view.items.map((i) => i.id));
    for (const [id, p] of loaded) if (!seen.has(id)) {
      view.items.push({ id, label: p.label, icon: p.icon, pitch: p.pitch, latest: null, installed: null, loaded: p.version, size: null, download: null, disk: null, needsNewerQiao: false, state: null, error: null });
      seen.add(id);
    }
    // 用户自己做的：信任状态（trusted / new / changed）；还没信任的不在注册表里，也要列出来让用户点。
    for (const u of store.userPacks?.() ?? []) {
      const item = view.items.find((i) => i.id === u.id);
      // 不用信任的（free）清单坏了：在注册表的 broken 里（index.js reloadUser 跟着换），也当「读不了」显示。
      const bad = u.error ?? registry.broken.find((b) => b.source === "user" && b.dir === u.dir)?.error ?? null;
      const mine = { trust: u.trust, trustError: bad, userLabel: u.label };
      if (item) Object.assign(item, mine);
      else view.items.push({ id: u.id, label: u.label, icon: null, pitch: null, latest: null, installed: null, loaded: null, size: null, download: null, disk: null, needsNewerQiao: false, state: null, error: null, ...mine });
    }
    for (const item of view.items) {
      item.source = loaded.get(item.id)?.source ?? (item.installed ? "cloud" : item.trust ? "user" : null);
      // 开关、「Qiao 自带」（lib/toggles.js）
      item.disabled = toggles?.isDisabled(item.id) === true;
      item.example = item.source === "user" && toggles?.isExample(item.id) === true;
      const status = registry.kinds.get(item.id)?.status?.();
      item.ready = status ? status.ok !== false && status.source !== "pending" : item.loaded !== null;
      item.deps = registry.kinds.get(item.id)?.progress?.() ?? null;
    }
    view.items.sort((a, b) => a.label.localeCompare(b.label, "zh"));
    return view;
  };
  const itemOf = (id) => storeView().items.find((i) => i.id === id) ?? null;

  /** 只有界面的工作台：没有 kind（或 kind 不给 open）、清单里写了 ui。 */
  const isUiPack = (pack) => typeof pack.ui === "string" && typeof registry.kinds.get(pack.id)?.open !== "function";
  /** GET ui/<token>/<路径>：凭 token，不走登录（沙箱页面是不透明来源，带不了 cookie）。 */
  const serveUi = (req, res, rest) => {
    const cut = rest.indexOf("/");
    const token = cut === -1 ? rest : rest.slice(0, cut);
    const file = cut === -1 ? "" : rest.slice(cut + 1);
    const entry = uiSessions.get(token);
    const pack = entry === null ? undefined : registry.packs.get(entry.id);
    const HEADERS = UI_HEADERS;
    const notFound = () => {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8", ...HEADERS });
      res.end("not found");
    };
    if (req.method !== "GET" && req.method !== "HEAD") return notFound();
    if (pack === undefined || !isUiPack(pack)) return notFound();
    if (file === "__qiao/workbench.js") {
      const body = Buffer.from(bridgeScript(entry.secret, `${PREFIX}/ui/${token}/`));
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "content-length": body.length, ...HEADERS });
      res.end(req.method === "HEAD" ? undefined : body);
      return;
    }
    // 客户端带的 qiao-ui（dsh-qiao-ui/standalone）：沙箱页面用 __qiao/qiao-ui/<文件> 引用，只给那几个文件。
    if (file.startsWith("__qiao/qiao-ui/")) {
      const name = file.slice("__qiao/qiao-ui/".length);
      if (qiaoUi === null || !QIAO_UI_FILES.has(name)) return notFound();
      let bytes;
      try {
        bytes = readFileSync(join(qiaoUi, name));
      } catch {
        return notFound();
      }
      res.writeHead(200, { ...HEADERS, "content-type": typeOf(name), "content-length": bytes.length, "cache-control": "private, max-age=300" });
      res.end(req.method === "HEAD" ? undefined : bytes);
      return;
    }
    // 项目里的文件给 <img>/<video> 用（wb.files.url）：只读，支持 Range。
    if (file.startsWith("__files/")) {
      if (!serveProjectFile(req, res, entry.folder, file.slice("__files/".length), UI_HEADERS)) notFound();
      return;
    }
    const found = uiFile(pack, file);
    if (found === null) return notFound();
    let bytes = found.bytes;
    if (found.type.startsWith("text/html")) bytes = Buffer.from(injectBridge(bytes.toString("utf8"), `${PREFIX}/ui/${token}/__qiao/workbench.js`, cut === -1 ? { base: `${PREFIX}/ui/${token}/` } : {}));
    res.writeHead(200, { "content-type": found.type, "content-length": bytes.length, ...HEADERS });
    res.end(req.method === "HEAD" ? undefined : bytes);
  };

  return async (req, res) => {
    const path = String(req.url ?? "/").split("?")[0];
    if (path.startsWith(`${PREFIX}/ui/`)) {
      try {
        serveUi(req, res, path.slice(PREFIX.length + 4));
      } catch {
        res.writeHead(500, UI_HEADERS);
        res.end();
      }
      return;
    }
    const rejection = reject(req);
    if (rejection !== undefined) {
      res.statusCode = rejection;
      res.end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = `${req.method} ${url.pathname.slice(PREFIX.length + 1)}`;
    try {
      if (route === "GET kinds") {
        let editing = {};
        try {
          editing = edits?.list() ?? {};
        } catch {}
        const kinds = [...registry.packs.values()].map((pack) => {
          const status = registry.kinds.get(pack.id)?.status?.() ?? { ok: true };
          // 不分项目的（project: false）：页面直接打开共用文件夹，不列项目。
          // 只算路径不建文件夹（一个建不了不该让整张表出错；打开时 sharedProject 再建）。
          const shared = pack.project === false && sharedBase !== null ? { project: false, shared: join(sharedBase, pack.id) } : {};
          // 这个工作台注册给 Agent 的工具（页面工具、包自己的）：对话里那一行写「工作台名 · 工具名」（dsh-qiao-chat）。
          const tools = pack.source === "user"
            ? Object.entries(pack.tools ?? {}).map(([name, spec]) => ({ name: pageToolName(pack.id, name), label: toolLabel(spec) }))
            : (registry.kinds.get(pack.id)?.tools ?? []).filter((tool) => typeof tool?.name === "string").map((tool) => ({ name: tool.name, label: toolLabel(tool) }));
          return { id: pack.id, label: pack.label, icon: pack.icon ?? null, tools, folder: pack.folder ?? null, unit: pack.unit ?? null, ...(toggles?.isDisabled(pack.id) ? { disabled: true } : {}), ...(editing[pack.id] ? { editing: true, ...(editing[pack.id].manual === true ? { editManual: true } : {}), ...(typeof editing[pack.id].at === "number" ? { editAt: editing[pack.id].at } : {}), ...(typeof editing[pack.id].chat === "string" ? { editChat: editing[pack.id].chat } : {}) } : {}), ...(pack.source === "user" && pack.free === true ? { free: true } : {}), hints: pack.hints ?? [], pitch: pack.pitch ?? null, ok: status.ok !== false, ui: isUiPack(pack), user: pack.source === "user", ...(pack.source === "bundled" ? { bundled: true } : {}), actions: Object.fromEntries(Object.entries(pack.actions ?? {}).map(([name, a]) => [name, { label: a.label, confirm: a.confirm }])), ...shared, ...(status.reason ? { reason: status.reason } : {}) };
        });
        send(res, 200, { kinds, broken: registry.broken.map(({ id, source, error }) => ({ id, source, error })), ...changes() });
        return;
      }
      if (route === "POST edit-label") {
        // 编辑栏里改工作台的名字：写回自己做的工作台的 workbench.json 的 label（1–20 字）。
        if (store === null) throw new RouteError(501, "没有工作台目录");
        const body = await readJson(req);
        const id = String(body.kind ?? "");
        const label = String(body.label ?? "").replace(/\s+/g, " ").trim();
        if (label === "" || [...label].length > 20) throw new RouteError(400, "名字 1–20 个字");
        if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new RouteError(404, `没有自己做的工作台「${id}」`);
        const file = join(store.userDir, id, "workbench.json");
        let manifest;
        try {
          manifest = JSON.parse(readFileSync(file, "utf8"));
        } catch {
          throw new RouteError(404, `没有自己做的工作台「${id}」`);
        }
        manifest.label = label;
        writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
        onUserChanged();
        send(res, 200, { label });
        return;
      }
      if (route === "POST edit-start" || route === "POST edit-session" || route === "POST edit-finish") {
        // 编辑自己做的工作台（lib/edits.js）：用户点「编辑」开始（留快照、出编辑栏），「完成」留下改动，「撤销改动」换回快照
        // （用户 12-11、12-12）。上一次的改动要撤销：用户跟 Bot 说（workbench_make undo）。
        if (edits === null || store === null) throw new RouteError(501, "没有工作台目录");
        const body = await readJson(req);
        const id = String(body.kind ?? "");
        // Bot 页、群页的编辑栏（设计稿 §16 第 5 条）：编辑绑在那个聊天上，只有它能保存、放弃；Agent 的不带。
        const chat = typeof body.where?.chat === "string" && /^(bot|room):[A-Za-z0-9_.:-]{1,200}$/.test(body.where.chat) ? body.where.chat : null;
        try {
          if (route === "POST edit-start") {
            const state = edits.start(id, { chat, manual: true });
            onUserChanged();
            send(res, 200, { dir: store.userDir, packDir: join(store.userDir, id), session: chat === null ? edits.sessionOf(id) : null, at: state.at, ...(chat !== null ? { chat } : {}) });
          } else if (route === "POST edit-session") {
            edits.remember(id, String(body.session ?? ""));
            send(res, 200, {});
          } else {
            const out = await onEditFinish(id, () => edits.finish(id, { keep: body.keep === true, chat }));
            onUserChanged();
            send(res, 200, out);
          }
        } catch (error) {
          throw new RouteError(error?.status ?? 500, error instanceof Error ? error.message : String(error));
        }
        return;
      }
      if (route === "GET create-dir") {
        // 「创建工作台」的会话放在哪：自己做的工作台的文件夹（user/），Agent 在里面写，不用每次批准。
        if (store === null) throw new RouteError(501, "没有工作台目录");
        mkdirSync(store.userDir, { recursive: true });
        send(res, 200, { dir: store.userDir });
        return;
      }
      if (route === "GET events") {
        // 推送（lib/push.js）：有后台页面要开、自己做的工作台变了时告诉页面，页面不用一直问 ui-orphans、changes。
        if (push === null) throw new RouteError(501, "没有推送");
        push.open(req, res);
        return;
      }
      if (route === "GET ui-orphans") {
        // Agent 调了页面工具、却没有开着的页面来领：桌面端在后台打开看不见的工作台页面来跑（用户 12-11）。
        // 打开哪个：这个会话最近 workbench_open 的项目；Qiao 重启过忘了的，取这个会话工作目录下最近改过的项目；不分项目的是共用文件夹。
        const latest = new Map();
        for (const o of pageHub === null ? [] : pageHub.orphans({ folderFor: (packId, session) => `${packId}\0${session}` })) {
          const pack = registry.packs.get(o.packId);
          if (pack !== undefined) latest.set(o.folder, { pack, session: o.sessionId });
        }
        const list = [];
        for (const { pack, session } of latest.values()) {
          let folder = pageHub.rememberedProject(session, pack.id);
          if (pack.project === false) folder = sharedBase === null ? null : sharedProject(sharedBase, pack).folder;
          else if (folder === null) {
            try {
              const root = projectsRoot(await cwdOf(session), pack);
              folder = checkRoot(root) ? listProjects(root).sort((a, b) => b.mtime - a.mtime)[0]?.folder ?? null : null;
            } catch {
              folder = null;
            }
          }
          if (folder) list.push({ packId: pack.id, sessionId: session, folder, label: pack.label });
        }
        send(res, 200, { orphans: list });
        return;
      }
      if (route === "GET changes") {
        send(res, 200, changes());
        return;
      }
      if (route === "POST ui-upload") {
        // 原始字节（application/octet-stream：别的网站跨站发不了这种类型的请求，还要过登录）。
        if (!String(req.headers?.["content-type"] ?? "").startsWith("application/octet-stream")) throw new RouteError(415, "只收 application/octet-stream");
        const entry = uiSessions.get(url.searchParams.get("token"));
        if (entry === null || !registry.packs.has(entry.id)) throw closed();
        try {
          // 分块（offset、total）：页面把大文件切开一块块传（lib/ui.js uploadChunk）；不带就是整个文件一次传。
          const num = (name) => (url.searchParams.has(name) ? Number(url.searchParams.get(name)) : null);
          send(res, 200, await uploadFile(entry.folder, url.searchParams.get("path") ?? "", req, { offset: num("offset"), total: num("total"), key: url.searchParams.get("token") }));
        } catch (error) {
          if (error instanceof UiError) throw new RouteError(error.status, error.message, error.code);
          throw error;
        }
        return;
      }
      if (route === "POST ui-files") {
        const body = await readJson(req, FILES_BODY_MAX);
        const entry = uiSessions.get(body.token);
        if (entry === null || !registry.packs.has(entry.id)) throw closed();
        // scope "shared"：这个工作台所有项目共用的文件夹（<工作台文件夹>/.shared/，项目列表不列点开头的）。
        let folder = entry.folder;
        if (body.scope === "shared") {
          if (registry.packs.get(entry.id).project === false) throw new RouteError(400, "这个工作台不分项目，直接用项目文件夹");
          folder = join(dirname(entry.folder), ".shared");
          mkdirSync(folder, { recursive: true });
        } else if (body.scope !== undefined) throw new RouteError(400, "scope 只能是 shared");
        try {
          send(res, 200, fileOp(folder, body));
        } catch (error) {
          if (error instanceof UiError) throw new RouteError(error.status, error.message, error.code);
          throw new RouteError(error?.code === "ENOENT" ? 404 : 500, error instanceof Error ? error.message : String(error));
        }
        return;
      }
      if (route === "POST ui-pick" || route === "POST ui-import") {
        // 从工作目录导入（wb.files.pick）：外层（Qiao 画的选择框）列工作目录、用户点了再拷进项目。页面拿不到工作目录。
        const body = await readJson(req);
        const entry = uiSessions.get(body.token);
        if (entry === null || !registry.packs.has(entry.id)) throw closed();
        const where = body.where ?? {};
        const root = typeof where.session === "string" ? await cwdOf(where.session) : typeof where.chat === "string" && where.chat.startsWith("bot:") ? botDirOf(where.chat.slice(4)) : null;
        if (typeof root !== "string" || root === "") throw new RouteError(400, "这里没有工作目录（群里的工作台到项目列表里放文件）");
        try {
          send(res, 200, route === "POST ui-pick" ? { root: basename(root), ...listWorkdir(root, typeof body.path === "string" ? body.path : "") } : { paths: importFiles(root, body.paths, entry.folder, typeof body.to === "string" ? body.to : "") });
        } catch (error) {
          if (error instanceof UiError) throw new RouteError(error.status, error.message, error.code);
          throw error;
        }
        return;
      }
      if (route === "POST ui-bot") {
        // 页面看 Bot / Agent 在不在忙（lib/activity.js）：外层在页面开着时每秒问一次，变了推给页面。
        // 顺带领 Agent 调这个工作台的页面工具（lib/pagetools.js）：calls 交给页面跑。
        const body = await readJson(req);
        const entry = uiSessions.get(body.token);
        if (entry === null) throw closed();
        const state = activity === null ? { busy: false, turns: 0 } : activity.state(body.where ?? null);
        send(res, 200, { ...state, calls: pageHub === null ? [] : pageHub.take(entry.id, body.where ?? null) });
        return;
      }
      if (route === "POST ui-tool-result") {
        // 页面跑完一个页面工具：结果交回给在等的 Agent。
        const body = await readJson(req, 256 * 1024);
        const entry = uiSessions.get(body.token);
        if (entry === null) throw closed();
        const done = pageHub?.settle(entry.id, String(body.id ?? ""), { ok: body.ok === true, value: body.value, error: body.error }) ?? false;
        send(res, 200, { done });
        return;
      }
      if (route === "POST ui-log") {
        // 页面的 console、报错（lib/inspect.js → client.js 攒一秒交来）：存着给 workbench_inspect 的 logs；用户开着的页面报错，下一轮告诉 Agent。
        const body = await readJson(req, 512 * 1024);
        const entry = uiSessions.get(body.token);
        if (entry === null || !registry.packs.has(entry.id)) throw closed();
        const pack = registry.packs.get(entry.id);
        pageHub?.log(entry.id, pack.label, body.where ?? null, body.entries, { background: body.background === true, editable: pack.source === "user" });
        send(res, 200, {});
        return;
      }
      if (route === "POST ui-select") {
        // 页面里选中的内容（wb.select）：下一轮附给 Agent；null 清掉。
        const body = await readJson(req, 64 * 1024);
        const entry = uiSessions.get(body.token);
        if (entry === null || !registry.packs.has(entry.id)) throw closed();
        pageHub?.select(entry.id, registry.packs.get(entry.id).label, body.where ?? null, body.selection ?? null);
        send(res, 200, {});
        return;
      }
      if (route === "POST ui-ai") {
        // 页面问用户自己的模型（dsh-qiao-local lib/ask.js）。
        const body = await readJson(req, 64 * 1024);
        const entry = uiSessions.get(body.token);
        if (entry === null || !registry.packs.has(entry.id)) throw closed();
        try {
          send(res, 200, await uiAi(entry.folder, body, { key: body.token }));
        } catch (error) {
          if (error instanceof UiError) throw new RouteError(error.status, error.message, error.code);
          throw error;
        }
        return;
      }
      if (route === "GET recents") {
        // 还装着、没被关掉的工作台的才列
        const items = (recents?.list() ?? []).filter((x) => registry.packs.has(x.kind) && toggles?.isDisabled?.(x.kind) !== true).slice(0, 20);
        send(res, 200, { items });
        return;
      }
      if (route === "GET projects") {
        const pack = packOf(url.searchParams.get("kind"));
        const bot = url.searchParams.get("bot");
        if (pack.project === false) {
          // 不分项目：只有那一个共用文件夹。
          const { name, folder } = sharedProject(sharedBase, pack);
          send(res, 200, { root: folder, projects: [{ name, folder, updated: Date.now() }], rooms: [] });
          return;
        }
        const listIn = (dir) => {
          const root = projectsRoot(dir, pack);
          return { root, projects: checkRoot(root) ? listProjects(root).slice(0, 50).map(({ name, folder, mtime }) => ({ name, folder, updated: Math.round(mtime) })) : [] };
        };
        const room = url.searchParams.get("room");
        const own = listIn(await cwdFor(url.searchParams.get("session"), bot, room));
        // Bot 页：再按群列它在各群文件夹里的项目（群里的座位在群的文件夹里干活）。群的文件夹和 Bot 自己的工作目录是同一个
        // （或两个群共用一个文件夹）时只列一次（用户 12-10：同一个项目出现两遍）。
        const seenRoots = new Set([realOrSame(own.root)]);
        const rooms = [];
        for (const r of bot && !room ? botRoomsOf(bot) : []) {
          const group = { roomId: r.roomId, name: r.name, ...listIn(r.dir) };
          const key = realOrSame(group.root);
          if (seenRoots.has(key) || group.projects.length === 0) continue;
          seenRoots.add(key);
          rooms.push(group);
        }
        const all = [own, ...rooms].flatMap((group) => group.projects);
        const extra = await describe(registry.kinds.get(pack.id), all.map((p) => p.folder));
        for (const p of all) {
          const more = extra[p.folder];
          if (typeof more?.duration === "number" && Number.isFinite(more.duration)) p.duration = more.duration;
          if (more?.poster === true) p.poster = true;
        }
        send(res, 200, { ...own, rooms });
        return;
      }
      if (route === "GET poster") {
        const pack = packOf(url.searchParams.get("kind"));
        const project = await projectFor(pack, url.searchParams.get("folder"), url.searchParams.get("session"), url.searchParams.get("bot"));
        const kind = registry.kinds.get(pack.id);
        const picture = typeof kind?.poster === "function" ? await kind.poster(project.folder).catch(() => null) : null;
        const type = picture?.bytes && picture.bytes.length <= POSTER_MAX_BYTES ? pictureType(picture.bytes) : null;
        if (type === null) throw new RouteError(404, "没有封面");
        res.writeHead(200, { "content-type": type, "cache-control": "private, max-age=60", "content-length": picture.bytes.length, "x-content-type-options": "nosniff" });
        res.end(picture.bytes);
        return;
      }
      if (route === "POST rename" || route === "POST duplicate" || route === "POST trash" || route === "POST reveal") {
        const body = await readJson(req);
        const pack = packOf(body.kind);
        const project = await projectFor(pack, body.folder, body.session, body.bot);
        const kind = registry.kinds.get(pack.id);
        if (route === "POST rename") {
          if (typeof body.name !== "string") throw new RouteError(400, "要带 name");
          const move = typeof kind?.rename === "function" ? (from, name) => kind.rename(from, name) : null;
          send(res, 200, await renameProject(project, body.name, move));
        } else if (route === "POST duplicate") {
          send(res, 200, await duplicateProject(project, { skip: typeof kind?.duplicateSkip === "function" ? (rel) => kind.duplicateSkip(rel) : undefined }));
        } else if (route === "POST trash") {
          // kind 可能要先等 Studio（一秒多）：动手前再查一次，项目根这期间被换成符号链接就不删。
          const recheck = async () => {
            if ((await projectFor(pack, body.folder, body.session, body.bot)).folder !== project.folder) throw new RouteError(404, "找不到这个项目");
          };
          if (typeof kind?.trash === "function") await kind.trash(project.folder, { recheck });
          else {
            await recheck();
            await trashFallback(project.folder);
          }
          send(res, 200, {});
        } else {
          reveal(project.folder);
          send(res, 200, {});
        }
        return;
      }
      if (route === "POST store/user-reveal" || route === "POST store/user-trash") {
        if (store === null) throw new RouteError(501, "没有云端工作台");
        const body = await readJson(req);
        const mine = (store.userPacks?.() ?? []).find((u) => u.id === body.id);
        if (mine === undefined) throw new RouteError(404, `没有自己做的工作台「${body.id}」`);
        if (route === "POST store/user-reveal") reveal(mine.dir);
        else {
          await trash(mine.dir);
          // 正在编辑的：快照也不要了
          try {
            edits?.finish(mine.id, { keep: true });
          } catch {}
          onUserChanged();
        }
        send(res, 200, {});
        return;
      }
      if (route === "POST store/enable") {
        // 扩展里打开 / 关掉一个工作台（文件和数据不动）
        if (toggles === null) throw new RouteError(501, "没有开关");
        const body = await readJson(req);
        let disabled;
        try {
          disabled = toggles.set(String(body.id ?? ""), body.on === true);
        } catch (error) {
          throw new RouteError(error?.status ?? 500, error instanceof Error ? error.message : String(error));
        }
        onToggled();
        send(res, 200, { id: body.id, disabled });
        return;
      }
      if (route === "GET store" || route === "POST store/refresh" || route === "POST store/install" || route === "POST store/uninstall" || route === "POST store/trust") {
        if (store === null) throw new RouteError(501, "没有云端工作台");
        if (route === "GET store") {
          // 一天才真去拉一次；拉得慢（离线）也不让页面一直转：最多等 5 秒，之后用存着的。
          await Promise.race([store.refresh(), new Promise((ok) => setTimeout(ok, 5000).unref?.())]);
          send(res, 200, storeView());
          return;
        }
        const body = await readJson(req);
        if (route === "POST store/refresh") {
          await store.refresh({ force: true });
          send(res, 200, storeView());
          return;
        }
        if (typeof body.id !== "string") throw new RouteError(400, "要带 id");
        if (route === "POST store/install") {
          let result;
          try {
            result = await store.install(body.id);
          } catch (error) {
            const code = error?.code;
            throw new RouteError(code === "not_found" ? 404 : code === "framework" ? 409 : code === "not_signed_in" ? 401 : 502, error instanceof Error ? error.message : String(error));
          }
          const { applied } = await onInstalled(result);
          send(res, 200, { applied, item: itemOf(body.id) });
          return;
        }
        if (route === "POST store/trust") {
          // Bot 做的工作台（设计稿 §16）不跑 kind.js：不给信任。
          if (botMade(body.id)) throw new RouteError(403, "这个工作台是 Bot 做的，Bot 做的工作台不加载 kind.js。删掉 kind.js 就能直接用。");
          let dir;
          try {
            dir = store.trustUser(body.id);
          } catch (error) {
            throw new RouteError(error?.code === "not_found" ? 404 : 400, error instanceof Error ? error.message : String(error));
          }
          const { applied } = await onTrusted(dir);
          send(res, 200, { applied, item: itemOf(body.id) });
          return;
        }
        await store.uninstall(body.id);
        onUninstalled(body.id);
        send(res, 200, { item: itemOf(body.id) });
        return;
      }
      // 开发版调试菜单（dsh-qiao-devmenu）用：清掉不用的依赖、看已装的核对结果。发布版没有这两个。
      if (debug !== null && route === "POST debug/prune") {
        send(res, 200, { removed: debug.prune() });
        return;
      }
      if (debug !== null && route === "GET debug/verify") {
        send(res, 200, debug.verify());
        return;
      }
      if (route === "GET install/pending") {
        send(res, 200, { tickets: desk?.pending(url.searchParams.get("session")) ?? [] });
        return;
      }
      if (route === "POST install/decide") {
        const body = await readJson(req);
        const out = await desk?.decide(body.ticket, body.yes === true);
        if (!out) throw new RouteError(404, "这张卡已经处理过了");
        send(res, 200, out);
        return;
      }
      if (route === "GET suggest") {
        // Bot 主动提议做工作台（设计稿 §17，qiao-bot 的 qiao/work-patterns.js 判出来的）：这个 Bot 在忙时不给，等空下来。
        const bot = url.searchParams.get("bot") ?? "";
        if (suggestions === null || !/^[A-Za-z0-9_.:-]{1,200}$/.test(bot)) throw new RouteError(400, "bot 不对");
        const busy = activity?.state?.({ chat: `bot:${bot}` })?.busy === true;
        send(res, 200, { suggestion: busy ? null : (suggestions.get(bot) ?? null) });
        return;
      }
      if (route === "POST suggest-answer") {
        const body = await readJson(req);
        const bot = String(body.bot ?? "");
        const answer = String(body.answer ?? "");
        if (suggestions === null || !/^[A-Za-z0-9_.:-]{1,200}$/.test(bot) || !["make", "open", "no"].includes(answer)) throw new RouteError(400, "参数不对");
        send(res, 200, { ok: (await suggestions.answer(bot, answer)) === true });
        return;
      }
      if (route === "GET bot-events") {
        const bot = url.searchParams.get("bot");
        const room = url.searchParams.get("room");
        const scope = url.searchParams.get("scope");
        const out = botEvents ? botEvents.since(url.searchParams.get("since"), bot || undefined) : { seq: 0, events: [] };
        const under = (folder, dir) => typeof dir === "string" && dir !== "" && (resolve(folder) + sep).startsWith(resolve(dir) + sep);
        // 记着在哪个群里打开的（roomId）就按它分；老的、不知道的退回按文件夹（Bot 的工作目录可以就是群的文件夹，那样分不准）。
        const inRoom = (e, id) => (e.roomId !== undefined ? e.roomId === id : botRoomsOf(e.botId).some((r) => r.roomId === id && under(e.folder, r.dir)));
        const inAnyRoom = (e) => (e.roomId !== undefined ? e.roomId !== null : botRoomsOf(e.botId).some((r) => under(e.folder, r.dir)));
        if (room) out.events = out.events.filter((e) => inRoom(e, room));
        else if (scope === "own") out.events = out.events.filter((e) => !inAnyRoom(e));
        send(res, 200, out);
        return;
      }
      if (route === "POST create") {
        const body = await readJson(req);
        const pack = packOf(body.kind);
        const { name, folder } = pack.project === false ? sharedProject(sharedBase, pack) : resolveProject({ cwd: await cwdFor(body.session, body.bot, body.room), pack, project: typeof body.name === "string" ? body.name : "", fresh: true });
        send(res, 200, { name, folder });
        return;
      }
      if (route === "POST open") {
        const body = await readJson(req);
        const pack = packOf(body.kind);
        // 不分项目的（project: false）：开的就是共用文件夹，第一次打开时建（GET kinds 只算路径不建）。
        const folder = pack.project === false && sharedBase !== null ? sharedProject(sharedBase, pack).folder : body.folder;
        if (typeof folder !== "string" || !isAbsolute(folder) || !existsSync(folder) || !statSync(folder).isDirectory()) throw new RouteError(404, "项目文件夹不在了");
        // Agent 会话右栏开的：记进「最近打开」（左侧栏「工作台」页，用户 12-16）。后台、Bot 页开的不带 session，不记。
        if (typeof body.session === "string" && body.session !== "" && (pack.project === false || looksLikeProject(pack, folder))) recents?.add({ kind: pack.id, folder, session: body.session });
        if (isUiPack(pack)) {
          // 界面只拿得到真正的项目文件夹（<某处>/<pack.folder>/<名字>），拿不到随便哪个目录。
          // 不分项目的：上面已经换成了服务端自己算的共用文件夹。
          if (pack.project !== false && !looksLikeProject(pack, folder)) throw new RouteError(404, "这不是这个工作台的项目文件夹");
          const { token, secret } = uiSessions.open(pack.id, folder);
          send(res, 200, { url: `${PREFIX}/ui/${token}/`, token, secret, sandbox: true });
          return;
        }
        const kind = registry.kinds.get(pack.id);
        if (kind === undefined) throw new RouteError(501, `「${pack.label}」还没有界面`);
        const { url: address } = await kind.open({ folder, theme: body.theme, parent: body.parent });
        send(res, 200, { url: address });
        return;
      }
      if (route === "POST alive") {
        const body = await readJson(req);
        const pack = packOf(body.kind);
        // 项目文件夹被删了、挪走了：页面显示自己的「不在了」，不让编辑器退回 OpenFilm 的项目页。
        if (typeof body.folder === "string" && body.folder !== "" && !existsSync(body.folder)) {
          send(res, 200, { missing: true, restarted: false });
          return;
        }
        const restarted = await registry.kinds.get(pack.id)?.alive?.();
        send(res, 200, { missing: false, restarted: restarted === true });
        return;
      }
      // 工作台动作（lib/actions.js）：页面的 token 定是哪个工作台、哪个项目（不信页面传来的路径）。
      // check：校验动作和参数，回确认卡要显示的和发给 Bot 的那句话；grant：用户在确认卡上点了，记一条批准（lib/grants.js）。
      // 网站登录检查（lib/logins.js）：用 profile 在这个 Bot（或 Agent 会话）的浏览器页面打开清单里写的检查页，只回登没登着。
      if (route === "POST login-check") {
        const body = await readJson(req);
        const entry = uiSessions.get(body.token);
        if (entry === null) throw closed("工作台页面已经关了，重新打开再试");
        const pack = packOf(entry.id);
        const name = typeof body.site === "string" ? body.site : "";
        const site = Object.hasOwn(pack.logins ?? {}, name) ? pack.logins[name] : undefined;
        if (site === undefined) throw new RouteError(400, `「${pack.label}」没有「${name.slice(0, 40)}」的登录检查`);
        const profile = typeof body.profile === "string" ? body.profile.trim() : "";
        if (profile === "" || profile.length > 40 || /[\x00-\x1f]/.test(profile)) throw new RouteError(400, "要给账号的 profile 名字");
        let page;
        if (typeof body.where?.chat === "string" && /^bot:[A-Za-z0-9:_.-]{1,120}$/.test(body.where.chat)) page = body.where.chat;
        else if (typeof body.where?.session === "string" && /^[A-Za-z0-9:_.-]{1,128}$/.test(body.where.session)) page = body.where.session;
        else throw new RouteError(400, "要在 Bot 的私聊页或 Agent 会话里检查");
        const session = page.startsWith("bot:") ? `workbench:${pack.id}` : page;
        try {
          send(res, 200, await checkLogin({ ...browser, page, session, site, profile }));
        } catch (error) {
          throw new RouteError(Number.isInteger(error?.status) ? error.status : 500, error instanceof Error ? error.message : String(error));
        }
        return;
      }
      if (route === "POST action/revoke") {
        const body = await readJson(req);
        if (uiSessions.get(body.token) === null) throw closed("工作台页面已经关了");
        // 这次请求刚记的那条（id 随机，只回给了 Qiao 自己的页面，不进沙箱页面）。
        send(res, 200, { revoked: grants !== null && typeof body.id === "string" ? grants.revokeId(body.id) : false });
        return;
      }
      if (route === "POST action/check" || route === "POST action/grant") {
        const body = await readJson(req);
        const entry = uiSessions.get(body.token);
        if (entry === null) throw closed("工作台页面已经关了，重新打开再试");
        const pack = packOf(entry.id);
        const name = typeof body.action === "string" ? body.action : "";
        const action = Object.hasOwn(pack.actions ?? {}, name) ? pack.actions[name] : undefined;
        if (action === undefined) throw new RouteError(400, `「${pack.label}」没有「${name.slice(0, 40)}」这个动作`);
        let checked;
        try {
          checked = checkArgs(action, body.args);
        } catch (error) {
          throw new RouteError(400, error instanceof Error ? error.message : String(error));
        }
        const folder = entry.folder;
        if (route === "POST action/check") {
          // 要给批准的动作：顺便算好现在的内容哈希，grant 时比对（确认卡开着时内容变了就要重新确认）。
          const wanted = action.confirm === "outward" ? grantFor(action, checked.args, folder) : null;
          const hash = wanted?.file ? contentHash(wanted.file, wanted.omit) : null;
          // 配了内容文件却读不出来：不弹确认卡（确认了也绑不住内容）。
          if (wanted?.file && hash === null) throw new RouteError(409, "读不了要确认的内容文件，等它写好了再试");
          send(res, 200, { name, label: action.label, confirm: action.confirm, packLabel: pack.label, project: basename(folder), view: checked.view, text: actionText({ packLabel: pack.label, name, action, args: checked.args, folder, texts: checked.texts }), hash });
          return;
        }
        if (action.confirm !== "outward") throw new RouteError(400, "这个动作不用确认");
        const owner = ownerOfWhere(body.where);
        const wanted = owner === null || grants === null ? null : grantFor(action, checked.args, folder);
        if (wanted === null) {
          send(res, 200, { granted: false });
          return;
        }
        if (wanted.file !== null && typeof body.hash !== "string") throw new RouteError(400, "要带确认时的内容哈希");
        let added;
        try {
          added = grants.add({ owner, hosts: wanted.hosts, file: wanted.file, omit: wanted.omit, label: `${pack.label} ${action.label}`, expectHash: typeof body.hash === "string" ? body.hash : null });
        } catch (error) {
          throw new RouteError(409, error instanceof Error ? error.message : String(error));
        }
        send(res, 200, { granted: true, id: added.id });
        return;
      }
      send(res, 404, { error: "not found" });
    } catch (error) {
      const status = error instanceof RouteError ? error.status : Number.isInteger(error?.status) ? error.status : 500;
      // code：页面按它判断（NOT_FOUND、CONFLICT、TOO_LARGE、CLOSED…），不用对着中文找字。
      send(res, status, { error: error instanceof Error ? error.message : String(error), code: error instanceof RouteError ? error.code : codeOf(status) });
    }
  };
}
