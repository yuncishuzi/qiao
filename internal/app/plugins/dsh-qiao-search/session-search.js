// Qiao's search tool replaces dsh's cross-session tools. The restriction is
// installed before each turn so restored Agents also lose the old schemas.
import { toolNames } from "../qiao-bot/src/dsh/tool-names.js";

export const SEARCH_TOOLS = ["session_search", "session_event_search", "session_trace", "session_event_trace", "session_event_read"];
export const SECTION = "tool:session-query";

export function searchToolAvailable(agent, presetOf, isBot = (id) => globalThis[Symbol.for("qiao.bot")]?.isBotSession?.(id) === true) {
  const session = agent?.session;
  if (!session || session.header?.origin === "subagent") return false;
  const preset = presetOf(session);
  if (preset === "cordis") return false;
  return isBot(session.id) || preset === "standard" || preset === "ptc";
}

export function installSessionSearch(ctx, warn) {
  const applied = new WeakSet();
  const rescope = (tools, agent) => {
    if (!agent?.ctx?.tools?.restrict || applied.has(agent)) return;
    try {
      const known = new Set(toolNames(tools, agent));
      const deny = SEARCH_TOOLS.filter((name) => known.has(name));
      if (deny.length === 0) return;
      agent.ctx.tools.restrict({ deny });
      applied.add(agent);
    } catch (error) {
      warn(`session search tools: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  ctx.inject(["tools"], (scope) => {
    scope.on("agent/created", ({ agent }) => rescope(scope.tools, agent));
    scope.on("agent/inbox/claimed", ({ agent }) => rescope(scope.tools, agent));
  });
  ctx.inject(["systemPrompt"], (scope) => {
    scope.on("system-prompt/assemble", async (_assembly, _context, next) => {
      const assembly = await next();
      const index = assembly?.sections?.findIndex((section) => section.name === SECTION) ?? -1;
      if (index >= 0) assembly.sections.splice(index, 1);
      return assembly;
    });
  });
}
