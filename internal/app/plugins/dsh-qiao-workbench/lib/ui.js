/**
 * 没有 kind.js、只有静态界面的工作台（设计稿 §3.8，用户 12-11 定：方案 A，这种不用点「信任」）：
 *
 * - 界面（包里的 `ui` 指的那个页面和它旁边的文件）由本插件的接口给出：`GET <PREFIX>/ui/<token>/<路径>`。token 是每次打开
 *   时现发的一次性地址（只在内存里，绑定工作台 id 和项目文件夹），不走 dsh 的登录：沙箱页面是不透明来源，带不了 Qiao 的
 *   cookie。页面 iframe 带 `sandbox="allow-scripts …"`（不给 allow-same-origin），响应头再加 CSP `sandbox`：就算有人把这个
 *   地址直接在顶层打开，它也拿不到 Qiao 的来源（cookie、localStorage、本机接口）。
 * - 每个 .html 进来时在最前面插一个小库（`__qiao/workbench.js`，见 bridgeScript）：页面用 `Workbench.connect()` 和外层
 *   （Qiao 的右栏）postMessage。外层只认带对了 secret 的消息（secret 只在这个小库里，页面跳到别的网站后那边拿不到）。
 * - 文件读写（fileOp）都由外层转给 `POST <PREFIX>/ui-files`（走 dsh 的登录），只能碰这个项目文件夹里面的普通文件：
 *   绝对路径、..、反斜杠、符号链接一律拒绝。
 *
 * 只用 Node 标准库。
 */
import { installInspector } from "./inspect.js";
import { createHash, randomBytes } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, isAbsolute } from "node:path";

/** HTTP 状态 → 给页面的错误码（页面按 error.code 判断，不用对着中文找字）。 */
const CODES = { 400: "BAD_REQUEST", 403: "FORBIDDEN", 404: "NOT_FOUND", 409: "CONFLICT", 410: "CLOSED", 413: "TOO_LARGE", 429: "TOO_MANY" };
export const codeOf = (status) => CODES[status] ?? "FAILED";

export class UiError extends Error {
  constructor(status, message, code = codeOf(status)) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** 一次最多读多大、写多大（字节，解码后；读写一样大，写得进去的都读得回来）。 */
export const READ_MAX = 16 * 1024 * 1024;
export const WRITE_MAX = 16 * 1024 * 1024;
/** list { recursive } 最多走几层、列多少个。 */
export const LIST_MAX = 1000;
export const LIST_DEPTH = 8;
/** 上传（POST ui-upload，原始字节流式写）：一个文件最大多少（成片可能几个 GB）。 */
export const UPLOAD_MAX = 20 * 1024 * 1024 * 1024;
/** POST ui-files 的请求体上限：base64 比原文大三分之一，再留点 JSON 的余量。 */
export const FILES_BODY_MAX = Math.ceil(WRITE_MAX / 3) * 4 + 64 * 1024;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};
export const typeOf = (name) => TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";

/** 界面页面的响应头：沙箱（不透明来源）、不带 Referer、不缓存（Agent 改了文件刷新就是新的）。 */
export const UI_HEADERS = {
  "content-security-policy": "sandbox allow-scripts allow-forms allow-modals allow-downloads",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "cache-control": "no-store",
  // 不透明来源加载 type=module 脚本、fetch 自己的 json 是跨域请求：要放行（内容本来就只凭 token 拿得到）。
  "access-control-allow-origin": "*",
  "cross-origin-resource-policy": "cross-origin",
};

/**
 * 打开过的界面：token → `{ id, folder, secret }`。只在内存里，最多留 maxEntries 个（最早的先丢；丢了的页面外层会自动重开）。
 */
export function createUiSessions({ maxEntries = 1000 } = {}) {
  const entries = new Map();
  return {
    open(id, folder) {
      const token = randomBytes(18).toString("base64url");
      const secret = randomBytes(18).toString("base64url");
      entries.set(token, { id, folder, secret });
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
      return { token, secret };
    },
    get(token) {
      return typeof token === "string" ? entries.get(token) ?? null : null;
    },
    get size() {
      return entries.size;
    },
  };
}

/** 一段相对路径拆成段：只认 / 分隔，空段去掉；有 . .. 反斜杠 控制字符 盘符、或是绝对路径时抛 400。 */
export function pathParts(rel, { allowEmpty = false } = {}) {
  if (typeof rel !== "string" || rel.length > 500 || /[\x00-\x1f\\]/.test(rel) || rel.startsWith("/") || /^[a-zA-Z]:/.test(rel)) throw new UiError(400, `路径不能用：${String(rel).slice(0, 80)}`);
  const parts = rel.split("/").filter((p) => p !== "");
  if (parts.some((p) => p === "." || p === "..")) throw new UiError(400, `路径里不能有 . 或 ..：${rel}`);
  if (parts.length === 0 && !allowEmpty) throw new UiError(400, "要给文件路径");
  return parts;
}

/**
 * 某个根下面的一个路径（逐段 lstat：中间和最后都不能是符号链接）。
 * @returns `{ path, exists, stat }`；还不存在的部分不查（写文件时再建）。
 */
export function underRoot(root, parts) {
  let base;
  try {
    const st = lstatSync(root);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error();
    base = realpathSync(root);
  } catch {
    throw new UiError(404, "项目文件夹不在了");
  }
  let at = base;
  let stat = statSync(base);
  for (const part of parts) {
    at = join(at, part);
    try {
      stat = lstatSync(at);
    } catch (error) {
      if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return { path: join(base, ...parts), exists: false, stat: null };
      throw error;
    }
    if (stat.isSymbolicLink()) throw new UiError(403, `${part} 是符号链接，不能用`);
  }
  return { path: at, exists: true, stat };
}

const decode = (content, encoding) => (encoding === "base64" ? Buffer.from(String(content), "base64") : Buffer.from(String(content), "utf8"));

/**
 * 界面要做的文件操作（外层转来的 POST ui-files）：都在 folder 里面。
 *   list { path? }                    → { entries: [{ name, dir, size, mtime }] }（不列符号链接，最多 1000 个）
 *   read { path, encoding? }          → { content, encoding, mtime }（encoding "utf8" 默认，"base64" 读二进制）
 *   write { path, content, encoding? } → { mtime }                   （没有的文件夹自动建；先写临时文件再改名）
 *   remove { path }                   → {}                          （只删文件）
 *   stat { paths: [...] }             → { mtimes: { [path]: mtime | null } }（watch 用）
 */
export function fileOp(folder, body) {
  const op = body?.op;
  if (op === "list") {
    const { path, exists, stat } = underRoot(folder, pathParts(body.path ?? "", { allowEmpty: true }));
    if (!exists) throw new UiError(404, "没有这个文件夹");
    if (!stat.isDirectory()) throw new UiError(400, "不是文件夹");
    // recursive：往下走（最多 LIST_DEPTH 层、LIST_MAX 个），name 是相对这个文件夹的路径（a/b.png）。点开头的不进。
    return { entries: listEntries(path, body.recursive === true) };
  }
  if (op === "read") {
    const { path, exists, stat } = underRoot(folder, pathParts(body.path));
    if (!exists) throw new UiError(404, `没有这个文件：${body.path}`);
    if (!stat.isFile()) throw new UiError(400, "不是文件");
    if (stat.size > READ_MAX) throw new UiError(413, "文件太大（最多 10 MB）");
    const bytes = readFileSync(path);
    const encoding = body.encoding === "base64" ? "base64" : "utf8";
    return { content: bytes.toString(encoding), encoding, mtime: Math.round(stat.mtimeMs) };
  }
  if (op === "write") {
    const parts = pathParts(body.path);
    if (typeof body.content !== "string") throw new UiError(400, "要带 content（字符串；二进制用 base64）");
    const bytes = decode(body.content, body.encoding);
    if (bytes.length > WRITE_MAX) throw new UiError(413, "太大了（最多 16 MB；大文件用 wb.files.upload）");
    const target = prepareWrite(folder, parts);
    // ifMtime：页面读到的那一版（读、写时拿到的 mtime；null = 当时还没有这个文件）。和现在的对不上，说明这期间别人
    // （Agent、用户在别处）改过：不覆盖，回 CONFLICT，页面重新读了再决定（用户 12-11）。不带就照写。
    if (body.ifMtime !== undefined) {
      let now = null;
      try {
        now = Math.round(statSync(target).mtimeMs);
      } catch {}
      if (now !== (body.ifMtime === null ? null : Number(body.ifMtime))) throw new UiError(409, `${body.path} 在你读了之后被改过了，重新读一下再写`, "CONFLICT");
    }
    const tmp = join(dirname(target), `.${basename(target)}.qwb-${process.pid}-${randomBytes(4).toString("hex")}`);
    writeFileSync(tmp, bytes);
    try {
      renameSync(tmp, target);
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
    return { mtime: Math.round(statSync(target).mtimeMs) };
  }
  if (op === "remove") {
    const { path, exists, stat } = underRoot(folder, pathParts(body.path));
    if (!exists) return {};
    // 文件夹：要带 recursive（连里面的一起删，免得手滑）；里面有符号链接也只删链接本身。
    if (stat.isDirectory()) {
      if (body.recursive !== true) throw new UiError(400, "这是文件夹：删文件夹要带 { recursive: true }");
      rmSync(path, { recursive: true });
      return {};
    }
    if (!stat.isFile()) throw new UiError(400, "只能删文件和文件夹");
    rmSync(path);
    return {};
  }
  if (op === "mkdir") {
    const parts = pathParts(body.path);
    const found = underRoot(folder, parts);
    if (found.exists) {
      if (!found.stat.isDirectory()) throw new UiError(409, "这里已经有同名文件", "CONFLICT");
      return {};
    }
    mkdirSync(found.path, { recursive: true });
    const again = underRoot(folder, parts);
    if (!again.exists || !again.stat.isDirectory()) throw new UiError(400, "建不了文件夹");
    return {};
  }
  if (op === "rename") {
    // 改名、移动（项目里面）：to 已经有了就不动，回 CONFLICT（要覆盖先删）。
    const from = underRoot(folder, pathParts(body.from));
    if (!from.exists) throw new UiError(404, `没有这个文件：${body.from}`);
    const toParts = pathParts(body.to);
    const to = underRoot(folder, toParts);
    if (to.exists) throw new UiError(409, `${body.to} 已经有了`, "CONFLICT");
    if (toParts.length > 1) {
      mkdirSync(dirname(to.path), { recursive: true });
      const parent = underRoot(folder, toParts.slice(0, -1));
      if (!parent.exists || !parent.stat.isDirectory()) throw new UiError(400, "建不了文件夹");
    }
    if (from.stat.isDirectory() && (to.path + "/").startsWith(from.path + "/")) throw new UiError(400, "不能把文件夹挪进它自己里面");
    renameSync(from.path, underRoot(folder, toParts).path);
    return {};
  }
  if (op === "stat") {
    const paths = Array.isArray(body.paths) ? body.paths.slice(0, 100) : [];
    const mtimes = {};
    for (const rel of paths) {
      try {
        const { path, exists, stat } = underRoot(folder, pathParts(rel, { allowEmpty: true }));
        // 文件夹（watch 给的路径以 / 结尾，或就是文件夹）：里面任何一处（往下 LIST_DEPTH 层）增、删、改都算变了。
        mtimes[rel] = !exists ? null : stat.isDirectory() ? dirSignature(path) : Math.round(stat.mtimeMs);
      } catch {
        mtimes[rel] = null;
      }
    }
    return { mtimes };
  }
  throw new UiError(400, `不认识的操作：${String(op).slice(0, 40)}`);
}

/** 列一个文件夹（recursive 时往下走）：不列符号链接和点开头的，最多 LIST_MAX 个。 */
function listEntries(root, recursive) {
  const entries = [];
  const walk = (dir, prefix, depth) => {
    let names;
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (entries.length >= LIST_MAX) return;
      if (recursive && name.startsWith(".")) continue;
      try {
        const st = lstatSync(join(dir, name));
        if (st.isSymbolicLink() || !(st.isDirectory() || st.isFile())) continue;
        entries.push({ name: prefix + name, dir: st.isDirectory(), size: st.isFile() ? st.size : 0, mtime: Math.round(st.mtimeMs) });
        if (recursive && st.isDirectory() && depth < LIST_DEPTH) walk(join(dir, name), `${prefix}${name}/`, depth + 1);
      } catch {}
    }
  };
  walk(root, "", 1);
  return entries;
}

/** 一个文件夹现在的样子（watch 比对用）：里面所有条目的名字、大小、mtime 合起来的摘要。 */
function dirSignature(dir) {
  const hash = createHash("sha1");
  for (const e of listEntries(dir, true)) hash.update(`${e.name}\0${e.size}\0${e.mtime}\n`);
  return hash.digest("hex").slice(0, 16);
}

/** 页面用 AI：每个界面每分钟最多几次（页面写错了一直调时别把用户的模型用量刷光）。 */
export const AI_PER_MINUTE = { ask: 20 };
const aiTimes = new Map();
const AI_IMAGE_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

/** 问模型出的错 → 页面的错误码。 */
function aiFailure(error) {
  const code = String(error?.code ?? "");
  if (code === "no-model") return new UiError(503, "还没有能用的模型，先在设置里加一个", "AI_UNAVAILABLE");
  if (code === "invalid" || code === "no-vision") return new UiError(400, error instanceof Error ? error.message : "请求不对");
  if (code === "cancelled") return new UiError(499, "已取消", "CANCELLED");
  return new UiError(502, `AI 没有回答：${error instanceof Error ? error.message : String(error)}`.slice(0, 200), "AI_FAILED");
}

/** 项目里的一张图 → { data (base64), mediaType }（AI 看图用；最多 5 MB）。 */
function projectImage(folder, rel) {
  const { path, exists, stat } = underRoot(folder, pathParts(rel));
  if (!exists || !stat.isFile()) throw new UiError(404, `没有这张图：${rel}`);
  const mediaType = AI_IMAGE_TYPES[extname(path).toLowerCase()];
  if (!mediaType) throw new UiError(400, `${rel} 不是图片（png / jpg / webp / gif）`);
  if (stat.size > 5 * 1024 * 1024) throw new UiError(413, `${rel} 太大（AI 看的图最多 5 MB）`);
  return { data: readFileSync(path).toString("base64"), mediaType };
}

/**
 * 页面用 AI（POST ui-ai）：ask { text, system?, light?, images?: [项目里的图] } → { text }
 * 用的是用户自己配置的模型（dsh-qiao-local lib/ask.js）；社区版不带画图。
 * @param services - 测试用：{ ask }；不给就用 dsh-qiao-local 放在全局上的。
 */
export async function uiAi(folder, body, { key = "", services = null, now = Date.now() } = {}) {
  const op = body?.op;
  if (op !== "ask") throw new UiError(400, `不认识的 AI 操作：${String(op).slice(0, 40)}`);
  const stamp = `${key}\0${op}`;
  const recent = (aiTimes.get(stamp) ?? []).filter((at) => now - at < 60_000);
  if (recent.length >= AI_PER_MINUTE[op]) throw new UiError(429, "用得太频繁了，过一会儿再试", "TOO_MANY");
  recent.push(now);
  aiTimes.set(stamp, recent);
  if (aiTimes.size > 500) aiTimes.delete(aiTimes.keys().next().value);
  const text = typeof body.text === "string" ? body.text : "";
  if (text.trim() === "" || text.length > 20_000) throw new UiError(400, "要问的话不能是空的，最长 20000 字");
  const system = typeof body.system === "string" ? body.system.slice(0, 4000) : undefined;
  const images = (Array.isArray(body.images) ? body.images : []).slice(0, 8).map((rel) => projectImage(folder, rel));
  const ask = services?.ask ?? globalThis[Symbol.for("qiao.own-models")]?.ask;
  if (typeof ask !== "function") throw new UiError(503, "还没有能用的模型，先在设置里加一个", "AI_UNAVAILABLE");
  try {
    return { text: String(await ask({ text, system, images, light: body.light === true })) };
  } catch (error) {
    throw aiFailure(error);
  }
}

/** 从工作目录导入（wb.files.pick）：一次最多几个、每个最大多少。 */
export const IMPORT_MAX_FILES = 20;
export const IMPORT_MAX_BYTES = 100 * 1024 * 1024;

/**
 * 工作目录里的一层（导入文件的选择框用）：不列点开头的、不列符号链接。路径不能出工作目录。
 * @returns `{ path, entries: [{ name, dir, size, mtime }] }`
 */
export function listWorkdir(root, rel = "") {
  const { path, exists, stat } = underRoot(root, pathParts(rel, { allowEmpty: true }));
  if (!exists || !stat.isDirectory()) throw new UiError(404, "没有这个文件夹");
  return { path: pathParts(rel, { allowEmpty: true }).join("/"), entries: listEntries(path, false).filter((e) => !e.name.startsWith(".")) };
}

/**
 * 把工作目录里选中的文件拷进项目（wb.files.pick；用户在 Qiao 画的选择框里点的，页面自己碰不到工作目录）。
 * @param to - 项目里的文件夹（"" 是项目根）；重名加 -2、-3。
 * @returns 拷进来的项目里的路径。
 */
export function importFiles(root, rels, folder, to = "") {
  const list = (Array.isArray(rels) ? rels : []).slice(0, IMPORT_MAX_FILES);
  if (list.length === 0) return [];
  const dirParts = pathParts(to, { allowEmpty: true });
  const out = [];
  for (const rel of list) {
    const src = underRoot(root, pathParts(rel));
    if (!src.exists || !src.stat.isFile()) throw new UiError(404, `工作目录里没有这个文件：${rel}`);
    if (src.stat.size > IMPORT_MAX_BYTES) throw new UiError(413, `${rel} 太大（导入最多 100 MB）`);
    const name = basename(src.path);
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let parts = [...dirParts, name];
    for (let n = 2; underRoot(folder, parts).exists && n < 1000; n += 1) parts = [...dirParts, `${stem}-${n}${ext}`];
    const target = prepareWrite(folder, parts);
    writeFileSync(target, readFileSync(src.path));
    out.push(parts.join("/"));
  }
  return out;
}

/**
 * 写文件之前：路径在项目里、不是文件夹，缺的上级文件夹建好（建完再查一遍，中间被换成符号链接就不写）。
 * @returns 目标的绝对路径。
 */
function prepareWrite(folder, parts) {
  const found = underRoot(folder, parts);
  if (found.exists && !found.stat.isFile()) throw new UiError(400, "这里是文件夹，不能写");
  if (!found.exists && parts.length > 1) {
    mkdirSync(dirname(found.path), { recursive: true });
    const again = underRoot(folder, parts.slice(0, -1));
    if (!again.exists || !again.stat.isDirectory()) throw new UiError(400, "建不了文件夹");
  }
  return underRoot(folder, parts).path;
}

/**
 * 上传（POST ui-upload?token=&path=，原始字节）：流式写到旁边的临时文件，写完改名（同名覆盖）。超过 UPLOAD_MAX 断开。
 * @param req - 请求（可异步迭代的字节流）。
 * @returns `{ size, mtime }`。
 */
/** 一个文件夹里中途放弃的分块临时文件（.<名字>.qwb-up-<标记>），超过 maxAge 没动过的删掉。 */
export function sweepChunks(dir, { maxAge = 60 * 60_000, now = Date.now() } = {}) {
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!/^\..+\.qwb-up-[0-9a-f]{16}$/.test(name)) continue;
    try {
      const st = lstatSync(join(dir, name));
      if (st.isFile() && now - st.mtimeMs > maxAge) rmSync(join(dir, name), { force: true });
    } catch {}
  }
}

/** 分块上传时一块最大多少（页面按 8 MB 切，留点余量）。 */
export const UPLOAD_CHUNK_MAX = 16 * 1024 * 1024;

/**
 * 分块上传（页面把大文件切成小块一块块传：WebKit 里一个请求传几百 MB 会断，断了也看不到原因）。
 * 临时文件按「这个界面 + 这个路径」起名，offset 0 新建，之后每块的 offset 要正好等于已经写的大小（不对回 409，从头再传）；
 * 写满 total 那一块写完再改成目标文件名。
 * @returns 没写完 `{ received }`；写完 `{ size, mtime }`。
 */
async function uploadChunk(folder, parts, req, { max, offset, total, key }) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(total) || offset < 0 || total < 0 || offset > total) throw new UiError(400, "分块的位置不对");
  if (total > max) throw new UiError(413, "文件太大");
  const target = prepareWrite(folder, parts);
  const tag = createHash("sha256").update(`${key}\0${parts.join("/")}`).digest("hex").slice(0, 16);
  const tmp = join(dirname(target), `.${basename(target)}.qwb-up-${tag}`);
  // 新开一次上传：顺手清掉这个文件夹里一小时没动过的分块临时文件（传到一半关掉了的）。
  if (offset === 0) sweepChunks(dirname(target));
  if (offset > 0) {
    let have = -1;
    try {
      const st = lstatSync(tmp);
      if (st.isFile()) have = st.size;
    } catch {}
    if (have !== offset) throw new UiError(409, "上传中断了，从头再传");
  }
  let got = 0;
  const limit = new Transform({
    transform(chunk, _encoding, done) {
      got += chunk.length;
      done(got > UPLOAD_CHUNK_MAX || offset + got > total ? new UiError(413, "这一块太大") : null, chunk);
    },
  });
  try {
    await pipeline(req, limit, createWriteStream(tmp, { flags: offset === 0 ? "w" : "a" }));
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  const received = offset + got;
  if (received < total) return { received };
  prepareWrite(folder, parts);
  renameSync(tmp, target);
  return { size: received, mtime: Math.round(statSync(target).mtimeMs) };
}

export async function uploadFile(folder, rel, req, { max = UPLOAD_MAX, offset = null, total = null, key = "" } = {}) {
  const parts = pathParts(rel);
  if (offset !== null) return uploadChunk(folder, parts, req, { max, offset, total, key });
  const declared = Number(req.headers?.["content-length"]);
  if (Number.isFinite(declared) && declared > max) throw new UiError(413, "文件太大");
  const target = prepareWrite(folder, parts);
  const tmp = join(dirname(target), `.${basename(target)}.qwb-${process.pid}-${randomBytes(4).toString("hex")}`);
  let size = 0;
  // 超过上限就断：pipeline 把错误（包括写文件的错，比如磁盘满、文件夹被删）都收回来，不会变成没人接的 error 事件（审查 blocking 1）。
  const limit = new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      done(size > max ? new UiError(413, "文件太大") : null, chunk);
    },
  });
  try {
    await pipeline(req, limit, createWriteStream(tmp, { flags: "wx" }));
    // 写的这段时间里目标被换成了文件夹或符号链接：不覆盖。
    prepareWrite(folder, parts);
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  return { size, mtime: Math.round(statSync(target).mtimeMs) };
}

/**
 * 项目里的一个文件给 <img>/<video> 直接用（GET ui/<token>/__files/<路径>）：只读、支持 Range（视频拖进度条）。
 * @returns 处理了回 true；没有这个文件回 false（调用方回 404）。
 */
export function serveProjectFile(req, res, folder, rest, headers = {}) {
  let found;
  try {
    found = underRoot(folder, pathParts(decodeURIComponent(rest)));
  } catch {
    return false;
  }
  if (!found.exists || !found.stat.isFile()) return false;
  const size = found.stat.size;
  const base = { "content-type": typeOf(found.path), "accept-ranges": "bytes", ...headers };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers?.range ?? ""));
  let start = 0;
  let end = size - 1;
  if (range !== null && (range[1] !== "" || range[2] !== "")) {
    if (range[1] === "") {
      start = Math.max(0, size - Number(range[2]));
    } else {
      start = Number(range[1]);
      end = range[2] === "" ? size - 1 : Math.min(size - 1, Number(range[2]));
    }
    if (start > end || start >= size) {
      res.writeHead(416, { ...base, "content-range": `bytes */${size}` });
      res.end();
      return true;
    }
    res.writeHead(206, { ...base, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
  } else {
    res.writeHead(200, { ...base, "content-length": size });
  }
  if (req.method === "HEAD" || size === 0) {
    res.end();
    return true;
  }
  // pipeline：对方中途断开（<video> 拖进度条时常有）也关掉读流，不漏文件句柄（审查 blocking 2）。
  pipeline(createReadStream(found.path, { start, end }), res).catch(() => {});
  return true;
}

/**
 * 界面的一个文件（GET ui/<token>/<rest>）：在包的界面目录（`ui` 那个页面所在的文件夹）里面。
 * @returns `{ bytes, type }`；没有回 null。
 */
export function uiFile(pack, rest) {
  if (typeof pack?.ui !== "string") return null;
  const uiParts = pathParts(pack.ui);
  const uiDir = uiParts.slice(0, -1);
  let parts;
  try {
    parts = pathParts(decodeURIComponent(rest), { allowEmpty: true });
  } catch {
    return null;
  }
  if (parts.length === 0) parts = [uiParts.at(-1)];
  let found;
  try {
    found = underRoot(pack.dir, [...uiDir, ...parts]);
  } catch {
    return null;
  }
  if (!found.exists || !found.stat.isFile() || found.stat.size > READ_MAX) return null;
  return { bytes: readFileSync(found.path), type: typeOf(found.path) };
}

/** 在 html 最前面（<head> 后面，没有就整个开头）插上小库：页面里的脚本一开始就有 Workbench。 */
/**
 * 工作台页面的滚动条：和 Qiao 内置浏览器给网页插的一样（internal/app/browser_scrollbar.js：8px、圆角、半透明）。
 * WebKit 默认的滚动条又粗又一直在，所有工作台页面统一在这里插（用户 12-11「右侧的滚动条太粗了」）；页面自己写了样式照样能盖。
 */
export const SCROLLBAR_CSS = "::-webkit-scrollbar{width:8px;height:8px}::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}::-webkit-scrollbar-thumb{border:2px solid transparent;border-radius:8px;background:rgba(128,128,128,.45) padding-box}::-webkit-scrollbar-thumb:hover{background:rgba(128,128,128,.7) padding-box}::-webkit-scrollbar-button{display:none}";

/**
 * 页面引用了 qiao-ui 的 components.css 时补上的底：字体、字号、文字颜色用 qiao-ui 的，原生控件跟着页面字体。
 * 模型常常只引 CSS、自己的样式又没写全，页面就成了宋体加系统字体的控件（用户 12-15 截图）。
 * 全用 :where，优先级 0，页面自己写了照样盖得住；字号放 body 上，不动 rem。没引 qiao-ui 的页面不加。
 * 不用 qu-scope / qu-form 类：qu-form 会把所有输入框设成 width:100%、label 变 grid，打乱现成页面的布局。
 */
export const QIAO_UI_BASE_CSS = ":where(html){font-family:var(--qu-font);color:var(--qu-fg);-webkit-font-smoothing:antialiased}:where(body){font-size:var(--qu-fs-md);line-height:var(--qu-lh-md)}:where(input,select,textarea,button){font:inherit;color:inherit}";
const USES_QIAO_UI = /__qiao\/qiao-ui\/components\.css/;

export function injectBridge(html, src) {
  const tag = `<script src="${src}"></script><style>${SCROLLBAR_CSS}</style>` + (USES_QIAO_UI.test(html) ? `<style>${QIAO_UI_BASE_CSS}</style>` : "");
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head !== null) return html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype !== null) return doctype[0] + tag + html.slice(doctype[0].length);
  return tag + html;
}

/**
 * 新项目的初始文件（包里的 template/）：复制进刚建的项目文件夹。符号链接和特殊文件跳过，最多 500 个文件、50 MB。
 * @returns 复制了几个文件。
 */
export function copyTemplate(packDir, folder, { maxFiles = 500, maxBytes = 50 * 1024 * 1024 } = {}) {
  const from = join(packDir, "template");
  try {
    const st = lstatSync(from);
    if (st.isSymbolicLink() || !st.isDirectory()) return 0;
  } catch {
    return 0;
  }
  let files = 0;
  let total = 0;
  let full = false;
  const walk = (src, dst) => {
    for (const name of readdirSync(src).sort()) {
      if (full) return;
      if (name === ".DS_Store") continue;
      const s = join(src, name);
      const d = join(dst, name);
      const st = lstatSync(s);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        mkdirSync(d, { recursive: true });
        walk(s, d);
      } else if (st.isFile()) {
        if (files >= maxFiles || total + st.size > maxBytes) {
          full = true;
          return;
        }
        if (existsSync(d)) continue;
        writeFileSync(d, readFileSync(s));
        files += 1;
        total += st.size;
      }
    }
  };
  walk(from, folder);
  return files;
}

/** 项目文件夹的结构核对：`<某处>/<pack.folder>/<项目名>`，是真文件夹（不是符号链接）。界面只能拿到这样的文件夹。 */
export function looksLikeProject(pack, folder) {
  if (typeof folder !== "string" || !isAbsolute(folder)) return false;
  if (basename(dirname(folder)) !== pack.folder) return false;
  try {
    const st = lstatSync(folder);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    const parent = lstatSync(dirname(folder));
    if (parent.isSymbolicLink()) return false;
  } catch {
    return false;
  }
  return true;
}

/**
 * 页面里的小库 `Workbench`（每个 .html 最前面插上的 `__qiao/workbench.js`）。secret 只在这里：外层只认带它的消息。
 *
 *   const wb = await Workbench.connect();
 *   wb.project                          // { name, folder }
 *   wb.theme                            // { mode: "light" | "dark", accent, onAccent }；变了触发 wb.onTheme(fn)
 *   wb.bot                              // { busy, turns }：Bot / Agent 在不在忙、回完几轮；wb.onBot(fn)；await wb.waitIdle()
 *   await wb.files.list("assets/")      // [{ name, dir, size, mtime }]
 *   await wb.files.read("data.json")    // 文本
 *   await wb.files.readBytes("a.png")   // Uint8Array
 *   await wb.files.write("data.json", text | Uint8Array | ArrayBuffer | Blob)   // 最多 16 MB
 *   await wb.files.upload("成片.mp4", file, (done, total) => …)   // 大文件（原始字节流式写，同名覆盖）
 *   wb.files.url("assets/a.mp4")        // 给 <img>/<video> 直接用的地址（只读，支持拖进度条）
 *   await wb.files.remove("old.json")
 *   const stop = wb.files.watch(["data.json"], (changed) => …)   // 别人（Bot、用户在别处）改了时回调
 *   wb.ask("把第 3 行改成 20", [ref…])   // 在输入框放一句话（不替用户发）
 *   wb.point({ file: "data.json", at: "#row3", label: "第 3 行" })  // 在输入框放一条引用
 *   await wb.open("https://…")          // 在浏览器里打开链接（只收 http/https；沙箱里不能自己开窗口）
 *   await wb.request(action, args)      // 交给别的插件提供的服务（globalThis[Symbol.for("qiao.workbench.request")]）
 *
 * 页面的 <html> 上会有 data-theme / data-qu-mode="light|dark" 和 CSS 变量 --wb-accent、--wb-on-accent（--qu-primary、
 * --qu-on-primary 同值），color-scheme 也跟着换。要用 qiao-ui：引用 __qiao/qiao-ui/ 下的 tokens.css、components.css、
 * react.production.min.js、react-dom.production.min.js、qiao-ui.js。
 * @param secret - 这次打开的 secret。
 * @param base - 这次打开的界面地址前缀（`<PREFIX>/ui/<token>/`）：files.url 用。
 */
export function bridgeScript(secret, base) {
  return `/* Qiao 工作台的桥（框架插进来的，不用自己引用） */
(() => {
  if (window.Workbench) return;
  // 一开始就记下外层：页面代码之后改 window.parent 也换不掉（安全审查 12-11）
  const PARENT = parent;
  const KEY = ${JSON.stringify(secret)};
  const BASE = ${JSON.stringify(base)};
  // 检查器（lib/inspect.js）：先接住报错；Agent 的 workbench_inspect、用户的「选元素」用它。
  const inspector = (${installInspector.toString()})();
  const pending = new Map();
  const progress = new Map();
  const themeFns = new Set();
  const botFns = new Set();
  const toolFns = new Map();
  let seq = 0;
  let hello = null;
  let connecting = null;
  const post = (message, transfer) => PARENT.postMessage({ qiaoWorkbench: 1, key: KEY, ...message }, "*", transfer || []);
  inspector.setSink((entries) => post({ type: "log", entries }));
  // workbench_inspect 的 act dialog：回答 Qiao 替这个页面画着的确认框（外层只认这个页面自己的 confirm）
  inspector.setDialogAnswer((ok) => post({ type: "dialogAnswer", ok: ok === true }));
  const applyTheme = (theme) => {
    if (!theme) return;
    const root = document.documentElement;
    root.dataset.theme = theme.mode === "dark" ? "dark" : "light";
    // qiao-ui（__qiao/qiao-ui/tokens.css）认 data-qu-mode 和 --qu-primary。
    root.dataset.quMode = root.dataset.theme;
    root.style.colorScheme = root.dataset.theme;
    // Tailwind / shadcn/ui / Element Plus 这类组件库认 <html class="dark">（用户 12-16：工作台能用这些库）
    root.classList.toggle("dark", root.dataset.theme === "dark");
    if (theme.accent) {
      root.style.setProperty("--wb-accent", theme.accent);
      root.style.setProperty("--qu-primary", theme.accent);
    }
    if (theme.onAccent) {
      root.style.setProperty("--wb-on-accent", theme.onAccent);
      root.style.setProperty("--qu-on-primary", theme.onAccent);
    }
  };
  const fire = (fns, value) => {
    for (const fn of fns) try { fn(value); } catch (e) { console.error(e); }
  };
  window.addEventListener("message", (event) => {
    if (event.source !== PARENT) return;
    const data = event.data;
    if (!data || data.qiaoWorkbench !== 1) return;
    if (data.type === "hello" && hello === null) {
      hello = data;
      applyTheme(data.theme);
    } else if (data.type === "result" && pending.has(data.id)) {
      const { ok, fail } = pending.get(data.id);
      pending.delete(data.id);
      progress.delete(data.id);
      if (data.ok) ok(data.value);
      // error.code：NOT_FOUND、CONFLICT（文件被别人改过）、TOO_LARGE、CLOSED、NOT_SIGNED_IN、QUOTA……页面按它判断
      else {
        // 失败的 Workbench 调用也进日志（页面自己没打日志时，编辑栏的「日志」、Agent 的 logs 也看得到）
        // NOT_FOUND 是常事（这个月还没有明细文件、新项目还没有数据），不记；CONFLICT 记成普通信息
        if (data.code !== "NOT_FOUND") inspector.note(data.code === "CONFLICT" ? "info" : "warn", "Workbench." + (pendingMethod.get(data.id) || "调用") + " 失败：" + (data.code || "FAILED") + " " + (data.error || ""));
        fail(Object.assign(new Error(data.error || "出错了"), { code: data.code || "FAILED" }));
      }
      pendingMethod.delete(data.id);
    } else if (data.type === "progress" && progress.has(data.id)) {
      try { progress.get(data.id)(data.done, data.total); } catch (e) { console.error(e); }
    } else if (data.type === "theme") {
      if (hello) hello.theme = data.theme;
      applyTheme(data.theme);
      fire(themeFns, data.theme);
    } else if (data.type === "pick") {
      // 用户点了「选元素」：选中的交回去（Esc 取消交 null）
      inspector.pick((item) => post({ type: "picked", item }));
    } else if (data.type === "pickCancel") {
      inspector.cancelPick();
    } else if (data.type === "unmark") {
      inspector.unmark();
    } else if (data.type === "tool") {
      // Agent 调了这个工作台的页面工具（清单 tools）：交给 wb.onTool 注册的函数，结果交回去
      // __inspect 是框架自己的（workbench_inspect：看结构、点、填、报错），不经页面的代码
      const fn = data.name === "__inspect" ? inspector.run : toolFns.get(data.name);
      const reply = (ok, value, error) => post({ type: "toolResult", id: data.id, ok, ...(ok ? { value: value === undefined ? null : value } : { error: String(error || "出错了") }) });
      if (!fn) reply(false, null, "这个页面没有处理 " + data.name + "（要用 wb.onTool 注册）");
      else Promise.resolve().then(() => fn(data.args || {})).then((value) => reply(true, value), (e) => reply(false, null, e && e.message ? e.message : e));
    } else if (data.type === "bot") {
      if (hello) hello.bot = data.bot;
      fire(botFns, data.bot);
      // 回完了一轮（turns 变多、不忙了）：waitIdle 在等的都放行
      if (data.bot && !data.bot.busy && lastTurns !== null && data.bot.turns > lastTurns) {
        const fns = [...idleFns];
        idleFns.clear();
        for (const fn of fns) try { fn(data.bot); } catch (e) { console.error(e); }
      }
      if (data.bot) lastTurns = data.bot.turns;
    }
  });
  const pendingMethod = new Map();
  const call = (method, args, { transfer, onProgress } = {}) => new Promise((ok, fail) => {
    const id = ++seq;
    pending.set(id, { ok, fail });
    pendingMethod.set(id, method);
    if (onProgress) progress.set(id, onProgress);
    post({ type: "call", id, method, args }, transfer);
  });
  const toBase64 = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const bytesOf = async (content) => {
    if (typeof Blob !== "undefined" && content instanceof Blob) return new Uint8Array(await content.arrayBuffer());
    if (content instanceof ArrayBuffer) return new Uint8Array(content);
    if (ArrayBuffer.isView(content)) return new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
    return null;
  };
  const clean = (path) => String(path).split("/").filter(Boolean).map(encodeURIComponent).join("/");
  /**
   * 文件操作：scope 不给是项目文件夹；"shared" 是这个工作台所有项目共用的文件夹（<工作台文件夹>/.shared/，放账号这类跨项目的东西）。
   * 每个 scope 各记一份 mtime（watch 用）。
   */
  const makeFiles = (scope) => {
    const S = scope ? { scope } : {};
    const known = new Map();
    const q = (op, args, opts) => call(op, { ...args, ...S }, opts);
    return {
      known,
      // recursive：往下走（name 是 a/b.png 这样的相对路径）
      list: (path = "", { recursive = false } = {}) => q("list", { path, ...(recursive ? { recursive: true } : {}) }).then((r) => r.entries),
      read: (path) => q("read", { path }).then((r) => (known.set(path, r.mtime), r.content)),
      readBytes: (path) => q("read", { path, encoding: "base64" }).then((r) => (known.set(path, r.mtime), fromBase64(r.content))),
      // 读过的文件写回去时自动带上读到的版本：这期间 Agent 或用户在别处改过，就不覆盖，抛 code CONFLICT（重新读了再决定）。
      // { force: true } 照写；{ ifMtime } 自己给版本（null = 应该还没有这个文件）。
      write: async (path, content, { force = false, ifMtime } = {}) => {
        const bytes = await bytesOf(content);
        const args = bytes ? { path, content: toBase64(bytes), encoding: "base64" } : { path, content: String(content) };
        const guard = ifMtime !== undefined ? ifMtime : !force && known.has(path) ? known.get(path) : undefined;
        if (guard !== undefined) args.ifMtime = guard;
        const r = await q("write", args);
        known.set(path, r.mtime);
        return { mtime: r.mtime };
      },
      // 文件夹要带 { recursive: true }
      remove: (path, { recursive = false } = {}) => q("remove", { path, ...(recursive ? { recursive: true } : {}) }).then(() => (known.set(path, null), undefined)),
      mkdir: (path) => q("mkdir", { path }).then(() => undefined),
      // 改名、移动（项目里面）；to 已经有了抛 CONFLICT
      rename: (from, to) => q("rename", { from, to }).then(() => {
        if (known.has(from)) { known.set(to, known.get(from)); known.set(from, null); }
      }),
      // 文件夹也能看（里面任何地方增、删、改都算变了）
      watch: (paths, fn, { every = 1000 } = {}) => {
        const list = (Array.isArray(paths) ? paths : [paths]).map(String).slice(0, 100);
        let stopped = false;
        let timer = 0;
        const tick = async () => {
          if (stopped) return;
          try {
            const { mtimes } = await q("stat", { paths: list });
            const changed = list.filter((p) => known.has(p) ? known.get(p) !== mtimes[p] : false);
            for (const p of list) known.set(p, mtimes[p]);
            if (changed.length && !stopped) fn(changed);
          } catch {}
          if (!stopped) timer = setTimeout(tick, document.hidden ? every * 3 : every);
        };
        q("stat", { paths: list }).then(({ mtimes }) => {
          for (const p of list) if (!known.has(p)) known.set(p, mtimes[p]);
        }, () => {}).finally(() => { timer = setTimeout(tick, every); });
        return () => { stopped = true; clearTimeout(timer); };
      },
    };
  };
  const { known, ...projectFiles } = makeFiles();
  const { known: _sharedKnown, ...shared } = makeFiles("shared");
  const files = {
    ...projectFiles,
    // 切成 8 MB 一块：在这个页面里读成字节（拖进来的文件归这个页面），一块块交给外层发（WebKit 里一个请求传大文件会断）。
    upload: async (path, blob, onProgress) => {
      if (!(typeof Blob !== "undefined" && blob instanceof Blob)) throw new Error("upload 要给 File 或 Blob");
      const total = blob.size;
      const CHUNK = 8 * 1024 * 1024;
      let r = null;
      for (let offset = 0; offset === 0 || offset < total; offset += CHUNK) {
        const bytes = await blob.slice(offset, Math.min(total, offset + CHUNK)).arrayBuffer();
        const n = bytes.byteLength;
        r = await call("upload", { path, offset, total, bytes }, { transfer: [bytes], onProgress: onProgress ? (done) => onProgress(offset + Math.min(done, n), total) : undefined });
        onProgress?.(offset + n, total);
        if (total === 0) break;
      }
      known.set(path, r.mtime);
      return r;
    },
    url: (path) => BASE + "__files/" + clean(path),
    // 从工作目录拿文件进项目：Qiao 弹一个选择框（页面自己看不到工作目录），用户选了才拷。回拷进来的路径（取消是 []）。
    pick: ({ to = "", multiple = true } = {}) => call("pick", { to: String(to), multiple: multiple !== false }),
  };
  const idleFns = new Set();
  let lastTurns = null;
  const connect = () => connecting ??= new Promise((ok) => {
    const ask = () => post({ type: "hello" });
    ask();
    const timer = setInterval(() => {
      if (hello) {
        clearInterval(timer);
        ok({
          project: hello.project,
          get theme() { return hello.theme; },
          // { busy, turns }：Bot / Agent 在不在忙、回完了几轮（变了触发 onBot）
          get bot() { return hello.bot || { busy: false, turns: 0 }; },
          // 等 Bot / Agent 回完下一轮（发了请求之后用）：超时（默认 10 分钟）抛 code TIMEOUT。
          waitIdle: ({ timeout = 600000 } = {}) => new Promise((ok, fail) => {
            let timer = 0;
            const done = (bot) => { clearTimeout(timer); ok(bot); };
            idleFns.add(done);
            timer = setTimeout(() => { idleFns.delete(done); fail(Object.assign(new Error("等太久了"), { code: "TIMEOUT" })); }, timeout);
          }),
          onTheme: (fn) => (themeFns.add(fn), () => themeFns.delete(fn)),
          onBot: (fn) => (botFns.add(fn), () => botFns.delete(fn)),
          files,
          shared,
          ask: (text, refs = []) => post({ type: "ask", text: String(text ?? ""), refs: Array.isArray(refs) ? refs : [] }),
          point: (ref) => post({ type: "point", ref: ref || {} }),
          // options.draft：只把动作放进输入框、不发（用户先补一句说明再发）；只有不用确认的动作能这样。
          request: (action, args, options) => call("request", { action: String(action), args: args ?? null, ...(options?.draft ? { draft: true } : {}) }),
          // 用户自己配置的模型：ask 回文字。
          ai: {
            ask: (text, { system, images, light } = {}) => call("ai", { op: "ask", text: String(text ?? ""), ...(system ? { system: String(system) } : {}), ...(Array.isArray(images) ? { images } : {}), ...(light ? { light: true } : {}) }).then((r) => r.text),
          },
          // 页面工具：Agent 调 <工作台 id>_<name> 时跑 fn(args)，回的值交给 Agent（清单 tools 里要声明）
          onTool: (name, fn) => { toolFns.set(String(name), fn); return () => toolFns.delete(String(name)); },
          // 用户现在选中了什么：下一轮附给 Agent（用户说「这个」时它知道指什么）；一项或一组 { label, text?, file?, at? }，null 清掉
          select: (selection) => post({ type: "select", selection: selection == null ? null : selection }),
          // Qiao 画的提示条（tone：info / success / warning / danger）
          toast: (text, { tone } = {}) => post({ type: "toast", text: String(text ?? "").slice(0, 200), ...(tone ? { tone: String(tone) } : {}) }),
          // Qiao 画的确认框：回 true / false
          confirm: ({ title, text, ok, danger } = {}) => {
            const info = { title: String(title ?? ""), text: String(text ?? ""), ...(ok ? { ok: String(ok) } : {}), ...(danger ? { danger: true } : {}) };
            inspector.setDialog({ kind: "confirm", title: info.title.slice(0, 80), text: info.text.slice(0, 300), ok: info.ok || "" });
            const done = () => inspector.setDialog(null);
            return call("confirm", info).then((v) => (done(), v), (e) => { done(); throw e; });
          },
          open: (url) => call("open", { url: String(url ?? "") }).then(() => undefined),
          // 项目改名（文件夹改名，和项目列表里的重命名一样）：{ name, folder }；改完页面会在新文件夹里重新打开。
          rename: (name) => call("rename", { name: String(name ?? "") }),
          // 网站登没登着（规则在 workbench.json 的 logins 里）：{ loggedIn, reason }。会在右栏浏览器里用这个 profile 打开检查页。
          checkLogin: (site, profile) => call("checkLogin", { site: String(site ?? ""), profile: String(profile ?? "") }),
          // 在 Qiao 的浏览器（Bot 页右栏）里打开；profile：用这个名字的 profile（create：没有就新建）。
          browse: ({ url, profile, create } = {}) => call("browse", { url: String(url ?? ""), ...(profile ? { profile: String(profile), create: create === true } : {}) }).then(() => undefined),
        });
      } else ask();
    }, 100);
  });
  window.Workbench = { connect };
  connect();
})();
`;
}
