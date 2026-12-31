/**
 * dsh-qiao-account 的 node 半边（本机版，没有账号）：外壳状态的接口和默认项目目录。网页那半边在 client.js：侧栏底部的设置按钮。
 *
 * - `GET /qiao-account/v1/update`：外壳下载好的新版、手动检查更新的进度、更新说明；
 * - `GET /qiao-account/v1/autostart | ui-zoom | backdrop`：「设置」里几个外壳开关现在的状态，改开关由页面发消息给外壳；
 * - `GET /qiao-account/v1/crash`、`POST …/crash/dismiss`：上次意外退出的记录；
 * - `GET` / `POST /qiao-account/v1/prefs`：本机的界面偏好；
 * - `GET /qiao-account/v1/shell/busy`：只给外壳问，现在有没有会话在跑；
 * - 第一次使用时默认项目建在 `<文稿>/qiao/…`。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { timingSafeEqual } from "node:crypto";
import { access, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { requestRejection } from "../qiao-bot/src/dsh/connection.js";

export const name = "qiao-account";

export const PREFIX = "/qiao-account/v1";

/** dsh 写死的默认目录上一级（dsh-api-workspace-controller 的 defaultWorkspaceDirectory）。 */
const HARNESS_DIR = "deepseek-harness";
const QIAO_DIR = "qiao";
/** 与 Qiao 外壳（workspace.go）同一口径：工作区 id 要能直接当目录名。 */
const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;

function text(value) {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
 * @param raw - `QIAO_ACCOUNT` 的原文（外壳给的本机工作区 id）。
 * @returns `{ name, workspace }`（各自可为 null），原文缺失或不是 JSON 对象时为 null。
 */
export function parseAccount(raw) {
  if (typeof raw !== "string" || raw === "") return null;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const orgId = text(value.orgId);
  const accountId = text(value.accountId);
  return {
    name: text(value.name),
    workspace: text(value.workspace),
    orgId: orgId !== null && ORG_ID.test(orgId) ? orgId : null,
    accountId: accountId !== null && ORG_ID.test(accountId) ? accountId : null,
  };
}

/**
 * 把 dsh 算出的 `<文稿>/deepseek-harness/<叶子>` 换成 `<文稿>/qiao/<工作区 id>/<叶子>`。叶子名
 * （`default-workspace`）保留：dsh 按它认出这是自动建的默认项目，界面上显示本地化的名字。
 * 给了 `accountId`（home 在外壳的 `accounts/<账号>/<工作区>` 下）时是 `<文稿>/qiao/<账号 id>/<工作区 id>/<叶子>`：
 * 同一台电脑上两个账号进同一个团队，各用各的文件夹。旧的共用 home 已经建过默认项目，不经过这里。
 * dsh 改了目录形状、或不知道工作区时原样返回。
 */
export function qiaoDefaultDirectory(path, orgId, accountId = null) {
  const parent = dirname(path);
  if (orgId === null || basename(parent) !== HARNESS_DIR) return path;
  if (accountId !== null) return join(dirname(parent), QIAO_DIR, accountId, orgId, basename(path));
  return join(dirname(parent), QIAO_DIR, orgId, basename(path));
}

/** home 是外壳按账号分的新布局（`accounts/<账号>/<工作区>`）时给账号 id，旧的 `workspaces/<工作区>` 给 null。 */
export function perAccountId(home, account) {
  if (typeof home !== "string" || home === "" || account?.accountId == null) return null;
  return basename(dirname(dirname(home))) === "accounts" && basename(dirname(home)) === account.accountId ? account.accountId : null;
}

/** 默认项目处理过的标记，放在 dsh home 里：之后用户删掉默认项目，不再自动建回来。 */
export const DEFAULT_PROJECT_MARK = "qiao-default-project.json";

/**
 * 注册表 initializeDefault 的替身。先照 dsh 的规则建；dsh 不建时，若登记的都在 dsh home 里（助手自己的工作区）且没处理过，补建一个。
 * @returns 同 dsh：建好（或已有）的 Workspace，不该建时 undefined。
 */
export function defaultProject({ registry, initializeDefault, home, directory }) {
  const inHome = typeof home === "string" && home !== "";
  const mark = inHome ? join(home, DEFAULT_PROJECT_MARK) : null;
  const remember = async () => {
    if (mark !== null) await writeFile(mark, '{"done":true}\n', { mode: 0o600 });
  };
  let last = Promise.resolve();
  const run = async (self, resolveDirectory) => {
    const target = async () => directory(await resolveDirectory());
    const made = await initializeDefault.call(self, target);
    if (made !== undefined) {
      await remember();
      return made;
    }
    if (mark === null || await access(mark).then(() => true, () => false)) return undefined;
    const root = await realpath(home).catch(() => home);
    const own = (path) => [home, root].some((base) => path === base || path.startsWith(base + sep));
    if (registry.list().some((workspace) => !own(workspace.path))) {
      await remember();
      return undefined;
    }
    const path = await target();
    await mkdir(path, { recursive: true });
    const first = registry.list()[0];
    const workspace = await registry.resolveByPath(path) ?? await registry.create(path, basename(path));
    await remember();
    if (first !== undefined && first.id !== workspace.id) await registry.insertBefore?.(workspace.id, first.id);
    return workspace;
  };
  // 启动时后台和界面可能同时来，排队做，免得建两次。
  return function (resolveDirectory) {
    const next = last.then(() => run(this, resolveDirectory));
    last = next.catch(() => {});
    return next;
  };
}

/**
 * @param file - ready.json 的路径。
 * @param current - 正在运行的 Qiao 版本（`QIAO_VERSION`）。
 * @param demo - `QIAO_DEMO_UPDATE`：演示用的版本号，非空且与当前版本不同时直接当成已下载。
 * @returns `{ version }`；没有下载好的新版、文件读不了或就是当前版本时为 `{}`。
 */
export async function readUpdate(file, current, demo) {
  if (typeof demo === "string" && demo !== "" && demo !== current) return { version: demo };
  if (typeof file !== "string" || file === "") return {};
  let value;
  try {
    value = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return {};
  }
  const version = text(value?.version);
  return version === null || version === current ? {} : { version };
}

function cleanGroups(groups) {
  if (!Array.isArray(groups)) return [];
  const out = [];
  for (const g of groups.slice(0, 8)) {
    const type = text(g?.type);
    const items = Array.isArray(g?.items) ? g.items.filter((i) => typeof i === "string" && i.trim() !== "").slice(0, 60).map((i) => i.trim().slice(0, 600)) : [];
    if (type !== null && items.length > 0) out.push({ type: type.slice(0, 20), items });
  }
  return out;
}

/**
 * 更新说明（外壳 notes.go 写的 update-notes.json，env `QIAO_UPDATE_NOTES_FILE` → config `notesFile`）：
 * `{ notes: { staged?: { version, from, groups }, updated?: { from, to, groups }, recent?: [{ version, versions?, date, groups }] } }`。
 * recent 是关于页「更新日志」弹窗（dsh-qiao-brand）的数据，versions 是这一条覆盖的全部版本（新的在前）。
 * staged 只在等于 ready.json 里那个版本时留下；updated 只在 `to` 就是正在运行的版本时留下（旧文件不会误报）。
 * 文件不在、读不了或内容不认得时为 `{}`。
 */
/** recent 最多几条：和外壳 notes.go 的 recentNotesCount 一致。 */
const RECENT_NOTES_MAX = 10;

export async function readUpdateNotes(file, current, stagedVersion) {
  if (typeof file !== "string" || file === "") return {};
  let value;
  try {
    value = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return {};
  }
  const notes = {};
  const staged = value?.staged;
  const stagedGroups = cleanGroups(staged?.groups);
  if (text(staged?.version) !== null && staged.version === stagedVersion && stagedGroups.length > 0) {
    notes.staged = { version: staged.version, from: text(staged.from) ?? current ?? "", groups: stagedGroups };
  }
  const updated = value?.updated;
  const updatedGroups = cleanGroups(updated?.groups);
  if (text(updated?.from) !== null && text(updated?.to) !== null && updated.to === current && updatedGroups.length > 0) {
    notes.updated = { from: updated.from, to: updated.to, groups: updatedGroups };
  }
  if (Array.isArray(value?.recent)) {
    const versionsOf = (r) => (Array.isArray(r?.versions) ? r.versions.filter((v) => text(v) !== null).slice(0, 20) : []);
    const recent = value.recent.slice(0, RECENT_NOTES_MAX).map((r) => {
      const versions = versionsOf(r);
      return { version: text(r?.version), ...(versions.length > 0 ? { versions } : {}), date: text(r?.date) ?? "", groups: cleanGroups(r?.groups) };
    }).filter((r) => r.version !== null && r.groups.length > 0);
    if (recent.length > 0) notes.recent = recent;
  }
  return Object.keys(notes).length > 0 ? { notes } : {};
}

/** 手动「检查更新」的几个状态（外壳 updatecheck.go 写 update-check.json）。 */
const CHECK_STATES = new Set(["checking", "current", "downloading", "ready", "failed", "unavailable"]);

/**
 * 最近一次手动「检查更新」进行到哪一步，给「设置 → 关于 Qiao」轮询。
 * @param file - update-check.json 的路径（env `QIAO_UPDATE_CHECK_FILE` → config `checkFile`）。
 * @returns `{ check: { id, state, version?, bytes?, total? } }`；文件不在、读不了或内容不认得时为 `{}`。
 */
export async function readUpdateCheck(file) {
  if (typeof file !== "string" || file === "") return {};
  let value;
  try {
    value = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return {};
  }
  const id = text(value?.id);
  const state = text(value?.state);
  if (id === null || state === null || !CHECK_STATES.has(state)) return {};
  const check = { id, state };
  const version = text(value?.version);
  if (version !== null) check.version = version;
  if (Number.isSafeInteger(value?.total) && value.total > 0 && Number.isSafeInteger(value?.bytes) && value.bytes >= 0) {
    check.bytes = Math.min(value.bytes, value.total);
    check.total = value.total;
  }
  return { check };
}

/**
 * 开机时在后台启动的状态（外壳写的 autostart.json）。
 * @returns `{ available, enabled }`；文件不在、读不了时 `{ available: false, enabled: false }`（设置里不显示这一行）。
 */
export async function readAutostart(file) {
  const none = { available: false, enabled: false };
  if (typeof file !== "string" || file === "") return none;
  let value;
  try {
    value = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return none;
  }
  if (value === null || typeof value !== "object" || value.available !== true) return none;
  return { available: true, enabled: value.enabled === true };
}

/** 「界面大小」的档位（百分比），与外壳 uizoom.go 的 uiZoomLevels 一致。 */
export const UI_ZOOM_LEVELS = [100, 110, 125];

/**
 * 界面大小的档位（外壳 shell-prefs.json 里的 `ui-zoom`）。
 * @returns `{ available, level }`：没配文件路径（没有外壳）时 `{ available: false, level: 100 }`（设置里不显示这一行）；
 *   文件不在、读不了、没存过或不是认得的档位时 level 是 100。
 */
export async function readUIZoom(file) {
  if (typeof file !== "string" || file === "") return { available: false, level: 100 };
  let value;
  try {
    value = JSON.parse(await readFile(file, "utf8"));
  } catch {
    value = null;
  }
  const level = Number(value !== null && typeof value === "object" ? value["ui-zoom"] : NaN);
  return { available: true, level: UI_ZOOM_LEVELS.includes(level) ? level : 100 };
}

/**
 * 「模糊与玻璃效果」开关（外壳 shell-prefs.json 里的 `win-backdrop`，默认开）。
 * @returns `{ available, enabled }`：没配文件路径时 `{ available: false, enabled: true }`；文件不在、读不了、没存过时是开。
 */
export async function readBackdrop(file) {
  if (typeof file !== "string" || file === "") return { available: false, enabled: true };
  let value;
  try {
    value = JSON.parse(await readFile(file, "utf8"));
  } catch {
    value = null;
  }
  const stored = value !== null && typeof value === "object" ? value["win-backdrop"] : undefined;
  return { available: true, enabled: stored !== "off" };
}

/** 外壳（crashwatch.go crashRecordID）给崩溃记录起的名字。 */
export const CRASH_ID = /^crash-\d{8}-\d{6}-\d+$/;

/**
 * 还没处理的崩溃记录，新的在前。
 * @returns `{ id, ended, version, exitText, exception, hasDump }[]`；目录不在、读不了时为 `[]`。
 */
export async function listCrashes(dir) {
  if (typeof dir !== "string" || dir === "") return [];
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const id = name.endsWith(".json") ? name.slice(0, -5) : "";
    if (!CRASH_ID.test(id)) continue;
    let value;
    try {
      value = JSON.parse(await readFile(join(dir, name), "utf8"));
    } catch {
      continue;
    }
    if (value === null || typeof value !== "object" || value.id !== id) continue;
    let hasDump = false;
    if (text(value.dump) === `${id}.dmp`) {
      hasDump = await stat(join(dir, `${id}.dmp`)).then((s) => s.isFile() && s.size > 0, () => false);
    }
    out.push({
      id,
      ended: text(value.ended),
      version: text(value.version),
      exitText: text(value.exit_text),
      exception: text(value.exception),
      hasDump,
    });
  }
  // id 里带着时间：按它倒排就是新的在前。
  return out.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

/** 删掉这几条崩溃记录和它们的 dmp；不认得的 id 不碰。@returns 删掉的条数。 */
export async function dismissCrashes(dir, ids) {
  if (typeof dir !== "string" || dir === "" || !Array.isArray(ids)) return 0;
  let removed = 0;
  for (const id of new Set(ids)) {
    if (typeof id !== "string" || !CRASH_ID.test(id)) continue;
    await rm(join(dir, `${id}.dmp`), { force: true }).catch(() => {});
    if (await rm(join(dir, `${id}.json`)).then(() => true, () => false)) removed += 1;
  }
  return removed;
}

/** 偏好里认得的键与类型；别的键读时丢掉、写时拒绝。 */
/** `teamImportPromptSeen`：这个团队第一次打开时「从个人工作区导入」的提示看过了（个人内容带到团队设计稿 §4.2）。 */
// noticesDismissed：账号上方关掉的提醒 id，换行分隔（client.js accountNoticesOf）。
// updateToastSeen：「已更新到 x」提示已经出过的版本。
const PREF_KEYS = { improveNoticeSeen: "boolean", teamImportPromptSeen: "boolean", noticesDismissed: "string", updateToastSeen: "string" };

/** @returns 文件里认得的那几项；文件不在、读不了或不是对象时为 `{}`。 */
export async function readPrefs(file) {
  if (typeof file !== "string" || file === "") return {};
  let value;
  try {
    value = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return {};
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key, v]) => typeof v === PREF_KEYS[key]));
}

/**
 * 把 `patch` 里认得的键并进文件（先写临时文件再改名，写一半不会留下坏文件）。
 * @returns 合并后的偏好；`patch` 有不认得的键或类型不对时为 null，什么都不写。
 */
export async function writePrefs(file, patch) {
  if (typeof file !== "string" || file === "") return null;
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return null;
  if (Object.entries(patch).some(([key, v]) => typeof v !== PREF_KEYS[key])) return null;
  const next = { ...(await readPrefs(file)), ...patch };
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(next, null, 2) + "\n");
  await rename(temp, file);
  return next;
}

async function readJson(req, limit = 4096) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return undefined;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return undefined;
  }
}

/** 外壳带来的 `x-qiao-shell` 头是否等于本次启动的密钥（等长比较，不因长短提前返回内容）。 */
export function shellSecretMatches(header, secret) {
  if (typeof secret !== "string" || secret.length < 16 || typeof header !== "string") return false;
  const a = Buffer.from(header);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** `sessionController.list` 的结果里有没有正在跑的会话。 */
export function anyRunning(items) {
  return Array.isArray(items) && items.some((item) => item?.running === true);
}

/**
 * 正在跑的会话 id（最多 max 个），外壳记进 qiao.log：12-14 装好 Office 后外壳一直等「忙」，却查不到是哪个会话在跑。
 * 只有 id，不带标题和内容。
 */
export function runningIds(items, max = 5) {
  if (!Array.isArray(items)) return [];
  return items.filter((item) => item?.running === true && typeof item.sessionId === "string").slice(0, max).map((item) => item.sessionId);
}

/**
 * @param deps.reject - (req) => 拒绝用的状态码或 undefined。
 * @param deps.update - () => Promise<`{ version?, check? }`>：下载好的新版，和最近一次手动检查更新的进度。
 * @param deps.prefsFile - 偏好文件路径；未设时 `/prefs` 读到 `{}`、写返回 404。
 * @param deps.autostartFile - 外壳写的 autostart.json。
 * @param deps.shellPrefsFile - 外壳的 shell-prefs.json（界面大小、模糊与玻璃效果）。
 * @param deps.shellSecret - 外壳的密钥（`/shell/busy` 用）。
 * @param deps.crashDir - 外壳崩溃看门狗写记录的目录；未设时 `/crash` 读到空列表。
 * @param deps.busy - () => Promise<boolean | undefined>：有没有会话在跑；undefined 是还问不了。
 */
export function createRoutes(deps) {
  return async (req, res) => {
    if ((req.url ?? "").split("?")[0] === `${PREFIX}/shell/busy`) {
      const reply = (status, body) => {
        res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify(body));
      };
      if ((req.method ?? "GET") !== "GET" || !shellSecretMatches(req.headers["x-qiao-shell"], deps.shellSecret)) {
        return reply(404, { error: { code: "not_found", message: "Not found." } });
      }
      // deps.busy 答 true / false，或 { busy, running: [会话 id] }。
      const answer = await deps.busy?.().catch(() => undefined);
      const busy = typeof answer === "boolean" ? answer : answer?.busy;
      if (typeof busy !== "boolean") return reply(503, { error: { code: "unavailable", message: "Sessions are not known yet." } });
      const running = Array.isArray(answer?.running) ? answer.running : [];
      return reply(200, running.length > 0 ? { busy, running } : { busy });
    }
    const rejection = deps.reject(req);
    if (rejection !== undefined) {
      res.statusCode = rejection;
      res.end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const notFound = { error: { code: "not_found", message: "Not found." } };
    if (method === "GET" && url.pathname === `${PREFIX}/update`) return send(200, await deps.update());
    if (method === "GET" && url.pathname === `${PREFIX}/autostart`) return send(200, await readAutostart(deps.autostartFile));
    if (method === "GET" && url.pathname === `${PREFIX}/ui-zoom`) return send(200, await readUIZoom(deps.shellPrefsFile));
    if (method === "GET" && url.pathname === `${PREFIX}/backdrop`) return send(200, await readBackdrop(deps.shellPrefsFile));
    if (method === "GET" && url.pathname === `${PREFIX}/crash`) return send(200, { crashes: await listCrashes(deps.crashDir) });
    if (method === "POST" && url.pathname === `${PREFIX}/crash/dismiss`) {
      if (req.headers["x-qiao-account"] !== "1") return send(403, { error: { code: "forbidden", message: "Missing x-qiao-account header." } });
      const body = await readJson(req);
      if (!Array.isArray(body?.ids)) return send(400, { error: { code: "invalid_filter", message: "ids must be a list." } });
      return send(200, { removed: await dismissCrashes(deps.crashDir, body.ids) });
    }
    if (url.pathname === `${PREFIX}/prefs`) {
      if (method === "GET") return send(200, await readPrefs(deps.prefsFile));
      if (method === "POST") {
        if (req.headers["x-qiao-account"] !== "1") return send(403, { error: { code: "forbidden", message: "Missing x-qiao-account header." } });
        if (typeof deps.prefsFile !== "string" || deps.prefsFile === "") return send(404, notFound);
        const next = await writePrefs(deps.prefsFile, await readJson(req));
        return next === null ? send(400, { error: { code: "invalid_filter", message: "Unknown preference." } }) : send(200, next);
      }
    }
    send(404, notFound);
  };
}

/** 外壳的密钥，第一次 apply 时从 config 记下（环境变量随即删掉）。 */
let rememberedShellSecret = null;

export function apply(ctx, config) {
  const account = parseAccount(config?.account);
  const updateFile = text(config?.updateFile);
  const checkFile = text(config?.checkFile);
  const current = text(config?.version);
  const demoUpdate = text(config?.demoUpdate);
  const prefsFile = text(config?.prefsFile);
  const notesFile = text(config?.notesFile);
  const autostartFile = text(config?.autostartFile);
  const shellPrefsFile = text(config?.shellPrefsFile);
  const crashDir = text(config?.crashDir);
  // 读到就从环境里删掉：模型跑的工具、shell 都是 dsh 的子进程，不该继承它。再次 apply（插件重载）时
  // config 里已经读不到了，用模块里记下的那份。
  const shellSecret = text(config?.shellSecret) ?? rememberedShellSecret;
  rememberedShellSecret = shellSecret;
  delete process.env.QIAO_SHELL_SECRET;
  // 会话列表单独注入：没有 sessionController 时其余路由照常，/shell/busy 答 503（外壳当作忙，不重启）。
  let listSessions = null;
  ctx.inject(["sessionController"], (scope) => {
    const controller = scope.sessionController;
    if (typeof controller?.list !== "function") return;
    scope.effect(() => {
      listSessions = (signal) => controller.list({}, signal);
      return () => {
        listSessions = null;
      };
    }, "qiao-account: session list for the shell");
  });
  const busy = async () => {
    if (listSessions === null) return undefined;
    const listed = await listSessions(AbortSignal.timeout(10000));
    return { busy: anyRunning(listed?.items), running: runningIds(listed?.items) };
  };
  ctx.inject(["webServer", "connection"], (scope) => {
    const handler = createRoutes({
      reject: (req) => requestRejection(scope.connection, req),
      update: async () => {
        const ready = await readUpdate(updateFile, current, demoUpdate);
        return { ...ready, ...(await readUpdateCheck(checkFile)), ...(await readUpdateNotes(notesFile, current, ready.version)) };
      },
      prefsFile,
      autostartFile,
      shellPrefsFile,
      shellSecret,
      busy,
      crashDir,
    });
    scope.effect(() => scope.webServer.register({ kind: "prefix", path: PREFIX, handler }), `qiao-account: ${PREFIX}`);
  });
  ctx.on("webserver/index-inject", (table) => {
    table.push({
      kind: "global",
      name: "__QIAO_ACCOUNT__",
      value: account === null ? null : { name: account.name, workspace: account.workspace },
    });
  });
  // 包住注册表的 initializeDefault：dsh 只在注册表与会话都为空时建默认项目，而社区版不用登录，助手一启动就先登记了
  // 自己的工作区，等界面来建时条件已经不成立。所以这里放宽成「除了数据目录里的（助手自己的）没有别的项目」，并且只补一次。
  // dsh 升级改了这个方法时退回 dsh 的默认目录，不会报错。
  ctx.inject(["workspaceRegistry"], (child) => {
    const registry = child.workspaceRegistry;
    const initializeDefault = registry?.initializeDefault;
    if (typeof initializeDefault !== "function") {
      console.warn("dsh-qiao-account: workspaceRegistry has no initializeDefault; default directory left as is");
      return;
    }
    child.effect(() => {
      registry.initializeDefault = defaultProject({
        registry,
        initializeDefault,
        home: process.env.DSH_HOME,
        directory: (path) => qiaoDefaultDirectory(path, account?.orgId ?? null, perAccountId(process.env.DSH_HOME, account)),
      });
      return () => {
        registry.initializeDefault = initializeDefault;
      };
    }, "qiao-account: default workspace directory");
    // 界面看到助手的工作区后不会再来请求，由这里请求一次。没有账号信息（测试、单独跑 dsh）时不动用户的文稿文件夹。
    if (account === null) return;
    child.inject(["workspaceController"], (scope) => {
      const stop = new AbortController();
      scope.effect(() => () => stop.abort(), "qiao-account: default project at launch");
      Promise.resolve(scope.workspaceController.initializeDefault?.(stop.signal)).catch((error) => {
        if (!stop.signal.aborted) console.warn(`dsh-qiao-account: the default project was not made: ${error?.message ?? error}`);
      });
    });
  });
}
