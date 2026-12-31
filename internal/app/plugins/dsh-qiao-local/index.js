/**
 * dsh-qiao-local（只在社区版里有）：商业版里由知识库插件管、离线也得能用的两件事。
 *  1. 无痕：globalThis[Symbol.for("qiao.kb.scope")] 的 incognito / incognitoIds / forget。电脑操作、搜索、项目插件都来问它；
 *     没有它，电脑操作会把每个会话都当成无痕，按人盯消息、学到的做法就全停了。
 *  2. 任务模式里的记忆：会话开始时带上「关于用户」的记忆，并给模型一个 user_memory 工具。记忆本身由助手那边存在本机
 *     （qiao-bot/qiao/local-memory.js），两种模式用的是同一份。
 *  3. 用户自己的模型：小任务用哪个（lib/roles.js）、电脑操作用的百炼 Key（lib/bailian.js）。别的插件经
 *     globalThis[Symbol.for("qiao.own-models")] 问；设置页走 POST api/qiao-own-models。
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { createIncognitoSessions, printOf } from "./lib/incognito-sessions.js";
import { createAsk } from "./lib/ask.js";
import { createBailian } from "./lib/bailian.js";
import { createRoles, isLight, pairOf } from "./lib/roles.js";
import { registerToolWhen } from "../qiao-bot/src/dsh/tool-when.js";

export const name = "qiao-local";
export const MODELS = Symbol.for("qiao.own-models");
export const MODELS_ROUTE = "/api/qiao-own-models";
const SCOPE = Symbol.for("qiao.kb.scope");
const MEMORY = Symbol.for("qiao.user-memory");
const TYPES = ["constraint", "preference", "feedback", "project", "fact"];
const isSubagent = (session) => session?.header?.origin === "subagent";
const rootOf = (session) => (isSubagent(session) && typeof session.header.parentSession === "string" ? session.header.parentSession : session.id);
const service = (key) => globalThis[Symbol.for(key)];

function isBotSession(id) {
  try {
    const bot = service("qiao.bot");
    return bot === undefined ? false : bot.isBotSession?.(id) === true;
  } catch {
    return true;
  }
}

export function memoryTool(memory, allowed) {
  return {
    name: "user_memory",
    description: "What Qiao remembers about the user, kept on this computer and shared with the user's assistants. Save a lasting fact when the user states a preference, corrects how you work or gives long-term background; one short fact per entry, in the user's language. Never save keys, passwords or one-off details. Read before saving so a changed fact replaces the old entry.",
    parameters: {
      op: { type: "string", required: true, enum: ["read", "save", "forget"], description: "read lists every entry with its id" },
      text: { type: "string", description: "save: the entry" },
      type: { type: "string", enum: TYPES, description: "save: constraint is what must never be done; default fact" },
      id: { type: "string", description: "forget: the entry; save: the entry this one replaces" },
    },
    output: { schema: { type: "object", additionalProperties: true }, render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }] },
    async execute(args, exec) {
      const store = memory();
      if (store === undefined || !allowed(exec?.agent)) return { error: "Memory is not available in this conversation." };
      try {
        if (args.op === "read") return { entries: await store.list() };
        if (args.op === "forget") return await store.forget(String(args.id ?? ""));
        if (args.op === "save") return await store.save({ text: args.text, type: args.type, replaces: args.id });
        return { error: "op is read, save or forget." };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

/** 用户自己的模型怎么分工，和百炼的 Key。 */
export function installModels(ctx, home) {
  const file = join(home, "qiao-local", "models.json");
  let llm;
  let credentials;
  let defaults;
  let attachments;
  const current = () => { try { return defaults?.currentSelection?.(); } catch { return undefined; } };
  const roles = createRoles({ file, llm: () => llm, current });
  const bailian = createBailian({ file, credentials: () => credentials });
  const own = { small: roles.small, smallNow: roles.smallNow, background: roles.background, sight: roles.sight, ask: createAsk({ llm: () => llm, attachments: () => attachments, roles, current }), decide: () => bailian.decide(), voice: () => bailian.voice() };
  ctx.effect(() => {
    globalThis[MODELS] = own;
    return () => { if (globalThis[MODELS] === own) delete globalThis[MODELS]; };
  }, "qiao-local: own models");
  ctx.inject(["agentDefaultModel"], (scope) => {
    defaults = scope.agentDefaultModel;
    scope.effect(() => () => { defaults = undefined; }, "qiao-local: default model");
  });
  ctx.inject(["attachments"], (scope) => {
    attachments = scope.attachments;
    scope.effect(() => () => { attachments = undefined; }, "qiao-local: attachments");
  });
  ctx.inject(["llm"], (scope) => {
    llm = scope.llm;
    const load = () => void roles.list().catch(() => {});
    load();
    scope.on("llm/models-updated", load);
    scope.effect(() => () => { llm = undefined; }, "qiao-local: models");
  });
  const view = async () => {
    const list = await roles.list();
    const small = await roles.small();
    const chosen = roles.chosen();
    const has = chosen !== null && list.some((m) => m.provider === chosen.provider && m.id === chosen.model);
    const named = small && list.find((m) => m.provider === small.provider && m.id === small.model);
    return {
      models: list.map(({ provider, providerName, id, name: label }) => ({ provider, providerName, id, name: label })),
      small: has ? chosen : null,
      auto: has || !named ? null : { name: named.name, light: isLight(small) },
      bailian: await bailian.view(),
    };
  };
  ctx.inject(["connection", "credentials"], (scope) => {
    credentials = scope.credentials;
    scope.effect(() => () => { credentials = undefined; }, "qiao-local: credentials");
    const reply = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
    scope.effect(() => scope.connection.fetch.register({
      path: MODELS_ROUTE,
      methods: ["POST"],
      requestBody: "buffered",
      fetch: async (request) => {
        // 只认本插件页面发的：别的网页跨站发不出这个头
        if (request.headers.get("x-qiao-own-models") !== "1" || ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) return reply({ ok: false, error: { code: "models/forbidden" } }, 403);
        let body;
        try { body = await request.json(); } catch { body = {}; }
        try {
          if (body?.op === "small") {
            const route = body.route === null ? null : pairOf(body.route);
            if (body.route !== null && (route === null || !(await roles.list()).some((m) => m.provider === route.provider && m.id === route.model))) return reply({ ok: false, error: { code: "models/gone" } }, 400);
            roles.choose(route);
          } else if (body?.op === "bailian") {
            await bailian.save({ key: body.key, space: body.space, decide: body.decide, voice: body.voice });
            // 以前那把被拒过、连不上时记的「先别连」（dsh-qiao-desktop lib/realtime.js）不算在新的头上
            for (const why of ["dev", "dev-refused"]) globalThis.__qiaoRealtime?.delete(why);
          } else if (body?.op !== "get") return reply({ ok: false, error: { code: "models/op" } }, 400);
          return reply({ ok: true, value: await view() });
        } catch (error) {
          const code = typeof error?.code === "string" && error.code.startsWith("bailian/") ? error.code : "models/failed";
          return reply({ ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } });
        }
      },
    }), "qiao-local: own models route");
  });
}

export function apply(ctx, _config, { home = process.env.DSH_HOME || join(homedir(), ".dsh"), defineTool } = {}) {
  const warn = (message) => ctx.logger?.warn?.(`qiao-local: ${message}`);
  const marks = createIncognitoSessions(join(home, "qiao-local", "incognito-sessions.json"));
  if (marks.broken()) warn("the record of incognito sessions cannot be read; every session counts as incognito");
  const checked = new Set();

  const inProject = (session) => {
    const cwd = session.header?.cwd;
    if (typeof cwd !== "string" || cwd === "" || isBotSession(rootOf(session))) return false;
    try {
      return service("qiao.workspaces")?.incognitoOf?.(cwd) === true;
    } catch {
      return true;
    }
  };
  function inherit(session) {
    if (session.header?.isSeeded !== true || checked.has(session.id) || typeof session.snapshotEvents !== "function") return;
    checked.add(session.id);
    const end = Number.isInteger(session.inheritedEventCount) ? session.inheritedEventCount : Infinity;
    const copied = session.snapshotEvents(0).filter((event) => event.seq < end);
    const print = copied.map(printOf).find((item) => item !== null) ?? null;
    const latest = copied.reduce((max, event) => (Number.isFinite(event.time) ? Math.max(max, event.time) : max), -Infinity);
    if (marks.inherits(print, latest)) marks.mark(session.id, { print });
  }
  function incognito(session) {
    if (session?.id === undefined) return false;
    const root = rootOf(session);
    if (root === session.id) inherit(session);
    return marks.has(root) || inProject(session);
  }

  ctx.effect(() => {
    const own = { incognito, incognitoIds: () => marks.ids(), forget: (ids) => marks.forget(Array.isArray(ids) ? ids : []) };
    globalThis[SCOPE] = own;
    return () => { if (globalThis[SCOPE] === own) delete globalThis[SCOPE]; };
  }, "qiao-local: incognito");

  // 在无痕项目里真正干过活的会话，移出项目以后也还是无痕。只是点开看看不记。
  ctx.on("session/event", (session, event) => {
    if (event?.type !== "turn/start" && printOf(event) === null) return;
    if (!inProject(session)) return;
    try {
      const root = rootOf(session);
      const first = root === session.id && typeof session.snapshotEvents === "function" ? session.snapshotEvents(0).map(printOf).find((item) => item !== null) : null;
      marks.mark(root, { print: first ?? null, since: Number.isFinite(event.time) ? event.time : Date.now() });
    } catch (error) {
      warn(`an incognito session could not be recorded: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  installModels(ctx, home);

  const memory = () => globalThis[MEMORY];
  const allowed = (agent) => {
    const session = agent?.session;
    return session?.id !== undefined && memory() !== undefined && !isSubagent(session) && !isBotSession(session.id) && !incognito(session);
  };
  // 一个会话从头到尾用开始时那一份，提示词前面的部分才不会每轮都变。
  const begun = new Map();
  ctx.inject(["systemPrompt"], (scope) => {
    scope.effect(() => scope.systemPrompt.section({
      name: "qiao-local:user-memory",
      order: 9500,
      interpolate: false,
      text: (context) => {
        if (!allowed(context?.agent)) return "";
        const id = context.agent.session.id;
        if (!begun.has(id)) {
          const lines = memory().profile();
          if (lines === undefined) return "";
          begun.set(id, lines.length === 0 ? "" : `# What Qiao remembers about the user\n\nBackground only; what the user says now comes first.\n\n${lines.map((line) => `- ${line}`).join("\n")}`);
        }
        return begun.get(id);
      },
    }), "qiao-local: memory section");
  });
  ctx.on("agent/disposed", ({ agent } = {}) => { begun.delete(agent?.session?.id); });
  ctx.inject(["tools"], async (scope) => {
    const define = defineTool ?? (await (await import("../qiao-bot/src/dsh/load.js")).dshImport("@deepseek-ai/dsh-tools")).defineTool;
    scope.effect(() => registerToolWhen(scope, define(memoryTool(memory, allowed)), ({ agent }) => allowed(agent), warn), "qiao-local: user_memory");
  });
}
