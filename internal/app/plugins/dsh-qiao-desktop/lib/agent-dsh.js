/**
 * agent-host 的 dsh 一侧（手机直连 Agent 设计稿 2026-12-03 §7，P0 实测过的入口，都不改 dsh）：
 *   Peer     dsh-client-connection 的 Peer，principal owner、interactions answer（审批、提问才答得了）
 *   一元调用  Connection 的 /api 共享处理（createSharedFetchHandler），信封 { type: "client-request", rpcId, method, payload: { args } }
 *   流       Gateway 的 wireStream.open（$events 也走这里）
 * `ctx` 要有 connection、typertGateway。
 */
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { dshImport } from "./dsh.js";

const empty = { async *[Symbol.asyncIterator]() {} };

/** 手机要分开说的 dsh 错误。 */
const DSH_CODES = { "session/attachment-invalid": "remote/attachment-invalid", "session/model-unavailable": "remote/model-unavailable" };

/** 一层文件夹最多列多少个（大目录别把整个列表经中转发过去）。 */
export const LIST_MAX = 500;

/** 新建文件夹的名字：一层、不空、不以 . 开头，没有 Windows 也不认的字符，不超过 255。 */
export function validDirName(name) {
  return typeof name === "string" && name !== "" && name.length <= 255 && !name.startsWith(".") && !/[\\/<>:"|?*\u0000-\u001f]/.test(name) && !/[. ]$/.test(name);
}

/**
 * 手机新建会话时选电脑上的文件夹（设计稿 §2.4）：本机文件系统，只列子文件夹的名字（不读文件内容），隐藏的不列。
 * 手机是同一个人配对过的设备，范围同 dsh 自己的 browse 选择器（整个文件系统，从家目录开始）。
 */
export function createLocalFiles({ home = homedir() } = {}) {
  const absolute = (path) => (typeof path === "string" && path !== "" && isAbsolute(path) ? resolve(path) : null);
  return {
    home: () => home,
    async isDir(path) {
      const full = absolute(path);
      if (full === null) return false;
      try {
        return (await stat(full)).isDirectory();
      } catch {
        return false;
      }
    },
    /**
     * 读一个文件给手机下载（交付的文件）：{ name, size, body: ReadableStream }；不是普通文件、读不到回 null。
     * signal abort 时关掉文件（没读完也关，不留着打开的文件）。
     */
    async open(path, signal) {
      const full = absolute(path);
      if (full === null || signal?.aborted) return null;
      const info = await stat(full).catch(() => null);
      if (info === null || !info.isFile()) return null;
      return { name: basename(full), size: info.size, body: Readable.toWeb(createReadStream(full, signal ? { signal } : {})) };
    },
    /**
     * 手机在任务模式里选的电脑上的文件（发的时候本机自己读，不经过手机）：{ name, size, data（base64） }；
     * 不是普通文件、读不到回 null，比 max 大回 { name, size, tooLarge: true }（不读内容）。
     */
    async readFile(path, max) {
      const full = absolute(path);
      if (full === null) return null;
      const info = await stat(full).catch(() => null);
      if (info === null || !info.isFile()) return null;
      if (info.size > max) return { name: basename(full), size: info.size, tooLarge: true };
      const bytes = await readFile(full).catch(() => null);
      if (bytes === null) return null;
      // 读的时候还在变大（日志之类）：照样按太大算
      if (bytes.length > max) return { name: basename(full), size: bytes.length, tooLarge: true };
      return { name: basename(full), size: bytes.length, data: bytes.toString("base64") };
    },
    /**
     * 手机选文件夹时在当前这层新建一个（用户 12-11 #57）：只建一层、名字就是一层（不带分隔符、不以 . 开头——隐藏的列不出来）。
     * 回 { name, path }；名字不行 throw code folder-name，已经有了 throw EEXIST，上一层不在 throw ENOENT。
     */
    async makeDir(parent, name) {
      const full = absolute(parent);
      const clean = typeof name === "string" ? name.trim() : "";
      if (full === null || !validDirName(clean)) throw Object.assign(new Error("bad folder name"), { code: "folder-name" });
      const path = join(full, clean);
      await mkdir(path);
      return { name: clean, path };
    },
    async listDirs(path) {
      const full = absolute(path) ?? home;
      const entries = await readdir(full, { withFileTypes: true });
      const dirs = [];
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        let isDir = entry.isDirectory();
        // 链接到文件夹的也算（同 dsh browse：跟着链接走）
        if (!isDir && entry.isSymbolicLink()) isDir = await stat(join(full, entry.name)).then((info) => info.isDirectory(), () => false);
        if (isDir) dirs.push({ name: entry.name, path: join(full, entry.name) });
      }
      dirs.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
      const parent = dirname(full);
      return { path: full, ...(parent !== full ? { parent } : {}), dirs: dirs.slice(0, LIST_MAX), ...(dirs.length > LIST_MAX ? { more: dirs.length - LIST_MAX } : {}) };
    },
  };
}

/**
 * 手机经这里调 dsh 用的 Peer，登记在 globalThis[PHONE_PEERS]（WeakSet，插件之间不互相 import）：别的插件据此分出手机的调用，
 * 比如 dsh-qiao-desktop 只在桌面侧栏藏快捷输入的会话，手机照样列。
 */
export const PHONE_PEERS = Symbol.for("qiao.remote.peers");
export function phonePeers() {
  const have = globalThis[PHONE_PEERS];
  if (have instanceof WeakSet) return have;
  const made = new WeakSet();
  globalThis[PHONE_PEERS] = made;
  return made;
}

export function createAgentDsh(ctx, { load = dshImport } = {}) {
  let PeerClass = null;
  const handler = () => ctx.connection.createSharedFetchHandler("/api");
  return {
    async peer() {
      PeerClass ??= (await load("@deepseek-ai/dsh-client-connection")).Peer;
      const peer = new PeerClass(ctx, { principal: { kind: "owner" }, interactions: "answer" });
      phonePeers().add(peer);
      return peer;
    },
    dispose: (peer) => peer?.dispose?.(),
    async call(peer, endpoint, args, signal) {
      const body = { type: "client-request", rpcId: randomUUID(), method: endpoint, payload: { args } };
      const request = new Request(`http://127.0.0.1/api/${endpoint}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
      const response = await handler().fetch(request, peer);
      const text = await response.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw Object.assign(new Error(`${endpoint}: HTTP ${response.status}`), { code: "remote/failed" });
      }
      const result = parsed?.result ?? {};
      // dsh 的错误码大多原样不往外说（remote/failed）；手机要据此换说法的几个换成 remote/ 下的
      if (result.ok === false) throw Object.assign(new Error(String(result.error?.message ?? endpoint)), { code: DSH_CODES[result.error?.code] ?? "remote/failed", dsh: result.error?.code });
      return result.value;
    },
    /**
     * GET 一个 dsh 插件注册的精确路由（connection.fetch.register，只认 owner；如 /api/changes.summary）→ 解析好的 JSON；
     * 404 回 null（dsh 不再有这份），别的失败报错。
     */
    async get(peer, path, signal) {
      const response = await handler().fetch(new Request(`http://127.0.0.1${path}`, { method: "GET", signal }), peer);
      if (response.status === 404) {
        await response.body?.cancel().catch(() => {});
        return null;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw Object.assign(new Error(`${path}: HTTP ${response.status}`), { code: "remote/failed" });
      }
      return response.json();
    },
    open: (peer, endpoint, args, signal) => ctx.typertGateway.wireStream.open(endpoint, { args }, empty, peer, signal),
  };
}
