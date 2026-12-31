// Test-only dsh plugin (boot.test.mjs inserts it; never part of Qiao): Agent sessions
// without a browser. POST /api/compat-agent { op, ... } → { ok, value } | { ok: false, error }.
//   create { cwd, preset?, fullAccess? } → { sessionId, agentPreset }
//   prompt { sessionId, text }        → { accepted }
//   model { sessionId, provider, model } → the session's selected model (sessionController.selectModel)
//   records { sessionId, type }       → the session's events of that type (plugin records included)
//   events { sessionId, last? }       → { status, events }: the Agent's status and its last events, one line each (for failures)
//   skill { name }                    → the global catalog's skill of that name (no body), or null
//   llm { provider, model, messages }  → { modalities, finish }: one ctx.llm.stream call (llm/stream listeners included)
//   ask { sessionId, questions, timeoutMs? } → { asked }: a dsh user question in that session (as dsh-cua asks), not awaited
//   ask-result                         → the last ask's outcome: { pending } | { ok, result } | { ok: false, error }
import { randomUUID } from "node:crypto";

export const name = "qiao-compat-agent-driver";
export const inject = ["connection", "sessionController", "workspaceRegistry"];

let lastAsk = null;

export function apply(ctx) {
  const reply = (value) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
  const handle = async (body, signal) => {
    if (body.op === "workspaces") {
      return { items: ctx.workspaceRegistry.list().map(({ id, path }) => ({ workspaceId: id, path })) };
    }
    if (body.op === "create") {
      const made = await ctx.sessionController.create({ cwd: body.cwd, ...(body.preset ? { agentPreset: body.preset } : {}) });
      if (body.fullAccess) {
        const resolved = await ctx.sessionController.resolveAgent(made.sessionId);
        ctx.get("permissionPresets")?.set(resolved.agent.session, "danger-full-access");
      }
      return made;
    }
    if (body.op === "prompt") {
      return ctx.sessionController.prompt({ requestId: randomUUID(), sessionId: body.sessionId, mode: "queue", content: [{ type: "text", text: body.text }] }, signal);
    }
    if (body.op === "model") {
      return ctx.sessionController.selectModel({ sessionId: body.sessionId, provider: body.provider, model: body.model });
    }
    if (body.op === "records") {
      const resolved = await ctx.sessionController.resolveAgent(body.sessionId);
      if (resolved === undefined || "error" in resolved) throw new Error("no such session");
      return resolved.agent.session.snapshotEvents().filter((event) => event.type === body.type).map((event) => event.data);
    }
    if (body.op === "events") {
      const resolved = await ctx.sessionController.resolveAgent(body.sessionId);
      if (resolved === undefined || "error" in resolved) throw new Error("no such session");
      return { status: resolved.agent.status, events: resolved.agent.session.snapshotEvents().slice(-(body.last ?? 20)).map((event) => `${event.seq} ${event.type} ${JSON.stringify(event.data ?? null).slice(0, 300)}`) };
    }
    if (body.op === "skill") {
      const skill = await ctx.get("skills")?.get(body.name, { signal });
      if (skill === undefined) return null;
      const { content = "", ...rest } = skill;
      return { ...rest, contentLength: content.length, pythonSection: content.includes("## Python environment") };
    }
    if (body.op === "ask") {
      const resolved = await ctx.sessionController.resolveAgent(body.sessionId);
      if (resolved === undefined || "error" in resolved) throw new Error("no such session");
      const questions = ctx.get("userQuestions");
      if (!questions) throw new Error("no userQuestions service");
      lastAsk = { pending: true };
      questions.ask({ agent: resolved.agent, signal: AbortSignal.timeout(body.timeoutMs ?? 30000), questions: body.questions })
        .then((result) => { lastAsk = { ok: true, result }; }, (error) => { lastAsk = { ok: false, error: String(error?.code ?? error?.message ?? error) }; });
      return { asked: true };
    }
    if (body.op === "ask-result") return lastAsk;
    if (body.op === "llm") {
      const llm = ctx.get("llm");
      const info = await llm.resolveModelInfo(body.provider, body.model).catch(() => undefined);
      let finish = null;
      for await (const chunk of llm.stream({ provider: body.provider, model: body.model, messages: body.messages, maxTokens: 256, signal })) if (chunk.type === "finish") finish = chunk;
      return { modalities: info?.inputModalities ?? null, finish };
    }
    throw new Error(`unknown op ${body.op}`);
  };
  ctx.effect(() => ctx.connection.fetch.register({
    path: "/api/compat-agent",
    methods: ["POST"],
    requestBody: "buffered",
    fetch: async (request) => {
      try {
        return reply({ ok: true, value: await handle(await request.json(), request.signal) });
      } catch (error) {
        return reply({ ok: false, error: { message: String(error?.stack ?? error) } });
      }
    },
  }), "compat: agent driver");
}
