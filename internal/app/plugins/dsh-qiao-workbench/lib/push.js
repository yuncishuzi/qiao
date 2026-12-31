/**
 * 推给页面的消息（GET events，text/event-stream）：页面不用再每 1.5 / 2 秒问一次 ui-orphans、changes（看桌面 #35 后，用户 12-15）。
 *
 *   event: hello    连上（重连）时先发一条，带 { version }：页面据此把断开期间漏掉的补问一遍
 *   event: orphans  有页面工具的调用排了 1 秒没人领：页面去 GET ui-orphans 拿要在后台打开的页面
 *   event: changes  自己做的工作台变了 / 开关了，带 { version }：页面重拉种类表
 *
 * 桌面端经外壳的通道读（lane_stream.go 的 laneStreamPaths），不占 WebView 的 6 条连接。
 */

/** 隔多久发一行注释，免得中间哪层把不说话的连接掐掉。 */
export const KEEPALIVE_MS = 25_000;

/**
 * @param options.hello - () => 连上时 hello 带的内容。
 * @returns { open(req, res), publish(event, data), size }
 */
export function createPush({ hello = () => ({}), keepaliveMs = KEEPALIVE_MS, timers = globalThis } = {}) {
  const clients = new Set();
  const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data ?? {})}\n\n`;
  const write = (client, text) => {
    try {
      client.res.write(text);
    } catch {
      drop(client);
    }
  };
  const drop = (client) => {
    if (!clients.delete(client)) return;
    timers.clearInterval(client.keepalive);
    try {
      client.res.end();
    } catch {}
  };
  return {
    /** 接住一个 GET events：一直开着，页面走了（连接关了）才放掉。 */
    open(req, res) {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
      const client = { res, keepalive: null };
      clients.add(client);
      client.keepalive = timers.setInterval(() => write(client, ": keepalive\n\n"), keepaliveMs);
      client.keepalive?.unref?.();
      const gone = () => drop(client);
      req.on?.("close", gone);
      res.on?.("close", gone);
      write(client, frame("hello", hello()));
    },
    /** 发给所有开着的页面；一个都没有回 false。 */
    publish(event, data) {
      if (clients.size === 0) return false;
      const text = frame(event, data);
      for (const client of [...clients]) write(client, text);
      return true;
    },
    get size() {
      return clients.size;
    },
    /** 插件卸掉时：全关掉（页面会自己重连到新的那份）。 */
    close() {
      for (const client of [...clients]) drop(client);
    },
  };
}
