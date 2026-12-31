/**
 * 截 App 窗口、改窗口大小：都要外壳帮忙（页面自己做不到）。
 *
 * - 外壳的开发小接口（Go，只在开发版里有，internal/app/devhost_dev.go）：env `QIAO_DEV_HOST`（http://127.0.0.1:<端口>）
 *   和 `QIAO_DEV_HOST_TOKEN`。POST /size `{ width }` | `{ restore: true }` 改主窗口宽度；POST /shot `{ file }`
 *   在 Mac 上截主窗口的网页（WKWebView 的 takeSnapshot，WKWebView 没有 CDP）存成 JPEG。
 * - Windows：WebView2 开了 CDP（外壳在开发版里给 WebView2 加 --remote-debugging-port，端口在 env `QIAO_DEV_CDP_PORT`），
 *   这里直接连上去 Page.captureScreenshot。按页面的 origin 认是哪个页面（Bot 浏览器的标签页另有自己的 WebView2 环境，不在这里）。
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** 外壳的开发小接口；没有时 null。 */
export function createHost({ api, token, fetchImpl = globalThis.fetch } = {}) {
  if (typeof api !== "string" || !/^http:\/\/127\.0\.0\.1:\d+$/.test(api) || typeof token !== "string" || token === "") return null;
  const post = async (path, body) => {
    const response = await fetchImpl(`${api}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const value = await response.json().catch(() => ({}));
    if (!response.ok || value?.error) throw new Error(value?.error || `HTTP ${response.status}`);
    return value;
  };
  return {
    resize: (arg) => post("/size", arg),
    shoot: async (_client, file) => {
      await mkdir(dirname(file), { recursive: true });
      await post("/shot", { file });
    },
  };
}

/**
 * 经 WebView2 的 CDP 截图（Windows 开发版）。
 * @param port - QIAO_DEV_CDP_PORT。
 * @returns (client, file) => Promise<void>；没有端口时 null。
 */
export function createCdpShooter({ port, fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, save = writeFile, timeoutMs = 10000 } = {}) {
  const at = Number(port);
  if (!Number.isInteger(at) || at <= 0 || typeof WebSocketImpl !== "function") return null;
  return async (client, file) => {
    const targets = await (await fetchImpl(`http://127.0.0.1:${at}/json/list`)).json();
    const pages = (Array.isArray(targets) ? targets : []).filter((target) => target?.type === "page" && typeof target.webSocketDebuggerUrl === "string");
    const origin = typeof client?.origin === "string" && client.origin !== "" ? client.origin : null;
    const target = (origin ? pages.find((item) => String(item.url).startsWith(origin)) : null) ?? (pages.length === 1 ? pages[0] : null);
    if (!target) throw new Error("没找到 App 页面的 WebView2（CDP）");
    const data = await new Promise((resolve, reject) => {
      const socket = new WebSocketImpl(target.webSocketDebuggerUrl);
      const timer = setTimeout(() => {
        reject(new Error("CDP 截图超时"));
        try {
          socket.close();
        } catch {
          // 关不掉就算了。
        }
      }, timeoutMs);
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: "Page.captureScreenshot", params: { format: "jpeg", quality: 80 } }));
      socket.onerror = () => {
        clearTimeout(timer);
        reject(new Error("连不上 CDP"));
      };
      socket.onmessage = (event) => {
        let message;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (message.id !== 1) return;
        clearTimeout(timer);
        socket.close();
        if (message.error) reject(new Error(message.error.message ?? "CDP 出错"));
        else resolve(message.result?.data);
      };
    });
    if (typeof data !== "string" || data === "") throw new Error("CDP 没给图");
    await mkdir(dirname(file), { recursive: true });
    await save(file, Buffer.from(data, "base64"));
  };
}
