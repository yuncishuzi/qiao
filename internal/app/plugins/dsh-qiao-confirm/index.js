/**
 * dsh-qiao-confirm：宿主在对话里挂一张「确认 / 不」的卡，用户点了头才往下走。
 *
 * 别的插件经 `globalThis[Symbol.for("qiao.confirm")].ask(...)` 来问（现在是 qiao-bot 的 add_mcp_server：往能力库里加
 * 本地命令的 MCP）。不走 dsh 的审批：完全权限下 `approval.request()` 在问任何人之前就自动拒绝，所以自己挂卡，
 * client.js 经 POST api/qiao-confirm 长轮询取卡、交答案。没人点（默认 10 分钟）算 timeout，用户停掉这一轮算 cancel。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { randomUUID } from "node:crypto";

import { DEFAULT_TIMEOUT_MS, createCards } from "./lib/cards.js";

export const name = "qiao-confirm";
/** 确认卡的全局入口。 */
export const CONFIRM_KEY = Symbol.for("qiao.confirm");
export const ROUTE = "/api/qiao-confirm";

/** 卡挂在哪个会话：子代理挂到父会话（用户看得到的那个），能往上找就一直找。 */
export function displaySessionOf(agent, lookup = () => undefined) {
  let session = agent?.session;
  let id = session?.id ?? agent?.id;
  for (let depth = 0; depth < 8 && session?.header?.origin === "subagent" && typeof session.header.parentSession === "string"; depth++) {
    id = session.header.parentSession;
    session = lookup(id)?.session;
  }
  return id;
}

export function apply(ctx, config = {}) {
  const warn = (message) => ctx.logger?.warn?.(`qiao-confirm: ${message}`);
  const cards = createCards({ timeoutMs: Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : DEFAULT_TIMEOUT_MS, newId: randomUUID });
  let lookup = () => undefined;
  ctx.inject(["agents"], (scope) => {
    lookup = (id) => {
      try {
        return scope.agents.get(id);
      } catch {
        return undefined;
      }
    };
  });

  // 返回 "allow" | "deny" | "timeout" | "cancel"。
  ctx.effect(() => {
    const confirm = {
      ask: ({ agent, sessionId, topic, fields, signal } = {}) => cards.ask({
        sessionId: agent ? displaySessionOf(agent, (id) => lookup(id)) : sessionId,
        topic,
        fields,
        signal,
      }),
    };
    globalThis[CONFIRM_KEY] = confirm;
    return () => {
      if (globalThis[CONFIRM_KEY] === confirm) delete globalThis[CONFIRM_KEY];
    };
  }, "qiao-confirm: confirm cards");

  const handle = async (body) => {
    switch (body?.op) {
      case "wait":
        return cards.wait(Number.isInteger(body.since) ? body.since : -1);
      case "answer":
        cards.answer(body.id, body.choice);
        return cards.view();
      default:
        throw Object.assign(new Error(`Unknown op ${String(body?.op)}`), { code: "confirm/invalid" });
    }
  };
  const reply = (value) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
  ctx.inject(["connection"], (scope) => {
    scope.effect(() => scope.connection.fetch.register({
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
          return reply({ ok: true, value: await handle(body) });
        } catch (error) {
          const code = typeof error?.code === "string" && error.code.startsWith("confirm/") ? error.code : "confirm/failed";
          if (code === "confirm/failed") warn(`api: ${error instanceof Error ? error.message : String(error)}`);
          return reply({ ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } });
        }
      },
    }), "qiao-confirm: api route");
  });
}
