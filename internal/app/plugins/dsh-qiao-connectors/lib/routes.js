/**
 * 连接页的本机接口，挂在 dsh web server 的 `/qiao-connectors/v1/*`。
 *
 * 与 dsh-qiao-kb 的代理同一套防护：先过 dsh 自己的 Host/Origin 围栏与浏览器登录凭证（`connection.requestRejection`），
 * 写操作另要求自定义头 `x-qiao-connectors: 1`，跨站页面发不出不经预检的这类请求。
 *
 * GET  status                    两家的安装、连接与登录进度
 * POST connect/:provider         开始连接（装 CLI、扫码登录），立即返回，进度看 status
 * POST cancel/:provider          取消进行中的连接
 * POST disconnect/:provider      断开：CLI 登出，清掉本工作区的连接状态
 */
export const PREFIX = "/qiao-connectors/v1";

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function sendError(res, status, code, message) {
  send(res, status, { error: { code, message } });
}

/**
 * @param deps.reject - (req) => 拒绝用的状态码或 undefined。
 * @param deps.snapshot - () => status 的返回体。
 * @param deps.connect / cancel / disconnect - (provider) => void | Promise。
 */
export function createRoutes(deps) {
  return async (req, res) => {
    const rejection = deps.reject(req);
    if (rejection !== undefined) {
      res.statusCode = rejection;
      res.end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const rest = url.pathname.slice(PREFIX.length + 1);
    const method = req.method ?? "GET";
    if (method !== "GET" && req.headers["x-qiao-connectors"] !== "1") {
      sendError(res, 403, "forbidden", "Missing x-qiao-connectors header.");
      return;
    }
    try {
      if (method === "GET" && rest === "status") {
        send(res, 200, deps.snapshot());
        return;
      }
      const action = /^(connect|cancel|disconnect)\/(dingtalk|feishu|wecom|tmeet)$/.exec(rest);
      if (method === "POST" && action !== null) {
        await deps[action[1]](action[2]);
        send(res, 200, deps.snapshot());
        return;
      }
      sendError(res, 404, "not_found", "Not found.");
    } catch (error) {
      sendError(res, 502, error?.code ?? "upstream", error instanceof Error ? error.message : String(error));
    }
  };
}
