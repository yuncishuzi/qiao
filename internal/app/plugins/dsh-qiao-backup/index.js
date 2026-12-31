/**
 * dsh-qiao-backup 的 node 半边：备份与恢复的接口（逻辑在 lib/backup.js）。
 *
 *   GET  /qiao-backup/v1/info            工作区、数据与工作文件的大小、暂存中的恢复、刚恢复完的提示
 *   GET  /qiao-backup/v1/backup?parts=agent,bot&files=1  下载备份（gzip 的 tar，扩展名 .qiaobackup）；parts 缺省两部分都要
 *   POST /qiao-backup/v1/restore         上传备份，暂存好等重启换上；返回摘要
 *   POST /qiao-backup/v1/cancel          取消暂存的恢复
 *   POST /qiao-backup/v1/dismiss         关掉「已从备份恢复」的提示
 *   GET  /qiao-backup/v1/import?source=<个人 org>&target=<团队 org>  把个人工作区的本地内容带到团队：各类多少、Bot 团队怎么处理
 *   POST /qiao-backup/v1/import          { source, target, parts, im, kb, defaultTitle } 暂存导入，等团队的 dsh 拉起前换入（lib/team-import.js）
 *   POST /qiao-backup/v1/import-kb       { state } 进了团队后知识库那一步做到哪了（写回 qiao-import.json 的 kb）
 *
 * 写操作要带 `x-qiao-backup: 1`（挡跨站请求，与 dsh-qiao-sessions 同一做法）。真正换上数据在外壳里
 * （dshd.go applyStagedRestore）：页面上点「重启并恢复」发 `qiao:restore`，外壳关掉 dsh 再拉起，拉起前换。
 */
import { createGzip } from "node:zlib";
import { BackupError, backupInfo, cancelRestore, dismissRestoredNotice, pendingRestore, restoredNotice, stageRestore, writeBackup } from "./lib/backup.js";
import { homesFor, importInfo, lastImport, markKbImport, stageImport } from "./lib/team-import.js";
import { requestRejection } from "../qiao-bot/src/dsh/connection.js";

export const name = "qiao-backup";
export const PREFIX = "/qiao-backup/v1";

/** 外壳给的工作区（`QIAO_ACCOUNT`）：`{ orgId, workspace }`，读不到时都是 null。 */
export function accountOf(raw) {
  try {
    const value = JSON.parse(raw ?? "");
    const orgId = typeof value?.orgId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value.orgId) ? value.orgId : null;
    const workspace = typeof value?.workspace === "string" && value.workspace.trim() !== "" ? value.workspace.trim() : null;
    const accountId = typeof value?.accountId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value.accountId) ? value.accountId : null;
    return { orgId, workspace, accountId };
  } catch {
    return { orgId: null, workspace: null, accountId: null };
  }
}

/** 查询参数里的部分：`agent,bot`；缺省两部分都要。 */
export function partsParam(raw) {
  if (raw === null || raw === undefined || raw === "") return { agent: true, bot: true };
  const list = raw.split(",").map((part) => part.trim());
  return { agent: list.includes("agent"), bot: list.includes("bot") };
}

/** 备份的文件名：「Qiao 备份-<工作区>-年月日.qiaobackup」，只有一部分时写明（「Qiao Bot 备份-…」），文件名里不能有的字符换成 -。 */
export function backupFileName(workspace, now = new Date(), parts = { agent: true, bot: true }) {
  const pad = (n) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const label = (workspace ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").trim().slice(0, 40);
  const kind = parts.agent && parts.bot ? "" : parts.bot ? " Bot" : " Agent";
  return `Qiao${kind} 备份${label ? `-${label}` : ""}-${date}.qiaobackup`;
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/**
 * @param deps.reject - (req) => 拒绝用的状态码或 undefined（dsh 的连接鉴权）。
 * @param deps.home - dsh home；deps.account - `{ orgId, workspace, accountId }`；deps.roots - 外壳给的
 *   `{ workspaces, accountDir }`（QIAO_WORKSPACES_DIR、QIAO_ACCOUNT_DIR，可为空）；deps.qiaoVersion。
 */
export function createRoutes(deps) {
  let busy = null;
  return async (req, res) => {
    const rejection = deps.reject(req);
    if (rejection !== undefined) {
      res.statusCode = rejection;
      res.end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = `${req.method} ${url.pathname.slice(PREFIX.length + 1)}`;
    const { home, roots, workbenchDir = "" } = deps;
    const { orgId, workspace, accountId } = deps.account;
    try {
      if (typeof home !== "string" || home === "" || orgId === null) throw new BackupError(501, "unsupported", "No signed-in workspace to back up.");
      if (route === "GET info") {
        const [info, pending, restored, imported] = await Promise.all([backupInfo({ home, orgId, workbenchDir }), pendingRestore(home), restoredNotice(home), lastImport(home)]);
        send(res, 200, { ...info, workspace, pending, restored, imported, busy });
        return;
      }
      if (route === "GET import") {
        const pair = await importPair(home, { orgId, accountId }, url.searchParams.get("source"), url.searchParams.get("target"), roots);
        send(res, 200, await importInfo(pair));
        return;
      }
      if (route === "GET backup") {
        if (busy !== null) throw new BackupError(409, "busy", "Another backup or restore is running.");
        busy = "backup";
        const files = url.searchParams.get("files") !== "0";
        const parts = partsParam(url.searchParams.get("parts"));
        if (!parts.agent && !parts.bot) {
          busy = null;
          throw new BackupError(400, "nothing_selected", "Choose Agent sessions, the Bot team, or both.");
        }
        const fileName = backupFileName(workspace, new Date(), parts);
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "cache-control": "no-store",
          "content-disposition": `attachment; filename="qiao-backup.qiaobackup"; filename*=UTF-8''${encodeURIComponent(fileName)}`
        });
        const gzip = createGzip({ level: 6 });
        gzip.pipe(res);
        try {
          await writeBackup(gzip, { home, orgId, workbenchDir, workspace, files, parts, qiaoVersion: deps.qiaoVersion ?? null });
          gzip.end();
        } catch (error) {
          // 头已经发了，只能断开：下载会显示失败，不会留下一份看起来完整的坏文件。
          console.error("[qiao-backup] backup failed:", error);
          res.destroy(error);
        } finally {
          busy = null;
        }
        return;
      }
      if (req.method !== "POST" || !["restore", "cancel", "dismiss", "import", "import-kb"].includes(url.pathname.slice(PREFIX.length + 1))) {
        send(res, 404, { error: { code: "not_found", message: "Not found." } });
        return;
      }
      if (req.headers["x-qiao-backup"] !== "1") throw new BackupError(403, "forbidden", "Missing x-qiao-backup header.");
      if (route === "POST restore") {
        if (busy !== null) throw new BackupError(409, "busy", "Another backup or restore is running.");
        busy = "restore";
        try {
          send(res, 200, await stageRestore(req, { home, orgId, workbenchDir }));
        } finally {
          busy = null;
        }
        return;
      }
      if (route === "POST import") {
        if (busy !== null) throw new BackupError(409, "busy", "Another backup or restore is running.");
        busy = "import";
        try {
          const body = await readJsonBody(req);
          const pair = await importPair(home, { orgId, accountId }, body?.source, body?.target, roots);
          send(res, 200, await stageImport({ ...pair, sourceOrgId: body.source, targetOrgId: body.target, parts: body?.parts, im: body?.im === "keep" ? "keep" : "move", kb: body?.kb === true, defaultTitle: body?.defaultTitle }));
        } finally {
          busy = null;
        }
        return;
      }
      if (route === "POST import-kb") {
        const body = await readJsonBody(req);
        send(res, 200, await markKbImport(home, body?.state));
        return;
      }
      if (route === "POST cancel") {
        await cancelRestore(home);
        send(res, 200, { ok: true });
        return;
      }
      await dismissRestoredNotice(home);
      send(res, 200, { ok: true });
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof BackupError) {
        send(res, error.status, { error: { code: error.code, message: error.message, ...error.details } });
        return;
      }
      // 解不开的 gzip / tar 当成「不是备份文件」。
      const bad = error?.code === "Z_DATA_ERROR" || /ends in the middle|incorrect header|unexpected end/i.test(String(error?.message));
      send(res, bad ? 400 : 500, { error: { code: bad ? "not_a_backup" : "failed", message: error instanceof Error ? error.message : String(error) } });
    }
  };
}

/**
 * 导入的两头：都是这个账号在这台电脑上的 home；其中一头必须是现在登录的工作区（在个人工作区里建团队时它是来源，
 * 第一次打开团队时它是目标），不能拿这条路由去动两个都不相干的工作区。
 */
export async function importPair(home, account, source, target, roots) {
  if (source !== account.orgId && target !== account.orgId) throw new BackupError(400, "invalid_workspace", "One side of the import must be this workspace.");
  return homesFor(home, account, source, target, roots);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new BackupError(413, "too_large", "Request body too large.");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BackupError(400, "invalid_json", "Request body is not JSON.");
  }
}

export function apply(ctx) {
  ctx.inject(["webServer", "connection"], (scope) => {
    const handler = createRoutes({
      reject: (req) => requestRejection(scope.connection, req),
      home: process.env.DSH_HOME,
      account: accountOf(process.env.QIAO_ACCOUNT),
      roots: { workspaces: process.env.QIAO_WORKSPACES_DIR ?? "", accountDir: process.env.QIAO_ACCOUNT_DIR ?? "" },
      workbenchDir: process.env.QIAO_WORKBENCH_DIR ?? "",
      qiaoVersion: process.env.QIAO_VERSION ?? null
    });
    scope.effect(() => scope.webServer.register({ kind: "prefix", path: PREFIX, handler }), `qiao-backup: ${PREFIX}`);
  });
}
