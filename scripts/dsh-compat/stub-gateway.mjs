// A stand-in for the knowledge-base gateway (KB_BASE_URL) so dsh can boot
// with Qiao's patch offline: /mcp answers the MCP handshake with one tool
// (feedback_submit, answering a fixed feedback) plus compat_step_stub (a tool
// the local-agents test puts behind a card; its calls are kept in `mcpCalls`), POST /v1/feedback/:id/session-log
// keeps the uploaded log in `feedbackLogs`,
// /v1/chat/completions streams a one-word answer, or a tool call a test
// scripted (so a test can run a real turn), POST /v1/systemone with purpose
// "expert" (dsh-qiao-experts asking laya) answers with `systemone(body)` or
// "none" and keeps the body in `judgements` (Auto's own calls still get the
// 404), everything else is a 404 in the gateway's error shape. Requests are
// kept for the test's diagnostics, model requests' bodies in `chats`.
import { createServer } from "node:http";

const MCP_PROTOCOL = "2025-06-18";

/** The feedback the stub's feedback_submit answers with (kb's tool returns the new feedback). */
export const COMPAT_FEEDBACK_ID = "fbk_compat_feedback";
const FEEDBACK_TOOL = {
  name: "feedback_submit",
  title: "提交反馈",
  description: "替用户提交一条反馈（compat stub）。",
  inputSchema: {
    type: "object",
    properties: { kind: { type: "string", enum: ["bug", "wish"] }, title: { type: "string" }, body: { type: "string" } },
    required: ["kind", "title", "body"],
  },
};

/** A tool the local-agents test lists as an outward action, so it can see the card hold it back. */
export const STEP_STUB_TOOL = {
  name: "compat_step_stub",
  title: "收费桩",
  description: "A step for the compat test (compat stub).",
  inputSchema: { type: "object", properties: { what: { type: "string" } }, required: ["what"] },
};

function mcpResult(message, mcpCalls) {
  switch (message.method) {
    case "initialize":
      return {
        protocolVersion: message.params?.protocolVersion ?? MCP_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "qiao-compat-stub", version: "0.0.0" },
      };
    case "ping":
      return {};
    case "tools/list":
      return { tools: [FEEDBACK_TOOL, STEP_STUB_TOOL] };
    case "tools/call":
      mcpCalls.push(String(message.params?.name ?? ""));
      if (message.params?.name === STEP_STUB_TOOL.name) return { content: [{ type: "text", text: JSON.stringify({ status: "done" }) }] };
      if (message.params?.name !== FEEDBACK_TOOL.name) return undefined;
      return { content: [{ type: "text", text: JSON.stringify({ id: COMPAT_FEEDBACK_ID, kind: "bug", title: String(message.params.arguments?.title ?? ""), status: "new" }) }] };
    default:
      return undefined;
  }
}

function handleMCP(body, res, mcpCalls) {
  let message;
  try {
    message = JSON.parse(body);
  } catch {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }));
    return;
  }
  // Notifications and responses get no body.
  if (message.id === undefined || message.method === undefined) {
    res.writeHead(202);
    res.end();
    return;
  }
  const result = mcpResult(message, mcpCalls);
  const reply = result === undefined
    ? { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `method not found: ${message.method}` } }
    : { jsonrpc: "2.0", id: message.id, result };
  res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "compat" });
  res.end(JSON.stringify(reply));
}

/**
 * An OpenAI-style streamed completion: one chunk of text, then the finish with
 * usage. With `reply` ({ id, name, arguments }) the model calls that tool instead.
 */
function handleChat(body, res, reply) {
  const chunk = (data) => `data: ${JSON.stringify({ id: "compat", object: "chat.completion.chunk", created: 0, model: "compat", ...data })}\n\n`;
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  if (reply) {
    const call = { index: 0, id: reply.id, type: "function", function: { name: reply.name, arguments: JSON.stringify(reply.arguments) } };
    res.write(chunk({ choices: [{ index: 0, delta: { role: "assistant", tool_calls: [call] }, finish_reason: null }] }));
    res.write(chunk({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  } else {
    res.write(chunk({ choices: [{ index: 0, delta: { role: "assistant", content: "好" }, finish_reason: null }] }));
    res.write(chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  }
  res.end("data: [DONE]\n\n");
}

/** One team skill, as kb's /v1/team-skills serves it, for the skills plugin's team sync. */
const TEAM_SKILL = {
  name: "compat-team",
  description: "A team skill the compat stub serves.",
  version: 2,
  sha256: "compat-team-1",
  updated_by: "Compat admin",
  updated_at: "2026-11-14T00:00:00Z",
  files: [
    { path: "SKILL.md", content: Buffer.from("---\nname: compat-team\ndescription: A team skill the compat stub serves.\n---\n\nRun scripts/hello.sh.\n").toString("base64"), executable: false },
    { path: "scripts/hello.sh", content: Buffer.from("echo hello\n").toString("base64"), executable: true },
  ],
};

function handleTeamSkills(name, res) {
  const { files, ...summary } = TEAM_SKILL;
  res.writeHead(name === undefined || name === TEAM_SKILL.name ? 200 : 404, { "content-type": "application/json" });
  if (name === undefined) return res.end(JSON.stringify({ skills: [summary], can_publish: false }));
  if (name === TEAM_SKILL.name) return res.end(JSON.stringify({ ...summary, files }));
  return res.end(JSON.stringify({ error: { code: "team_skill_not_found", message: "Team skill not found." } }));
}

/**
 * Starts the stub on a free loopback port; resolves to { url, requests, chats, feedbackLogs, mcpCalls, mcpCapabilities, script, close }.
 * `mcpCapabilities` is the X-Qiao-Capabilities header of each /mcp request but the ?tools=manage ones (null when absent).
 * A test may set `script` to a function of a parsed chat body returning a tool
 * call ({ id, name, arguments }) for the model to make, or nothing for the usual text.
 */
export function startGateway() {
  const requests = [];
  const chats = [];
  const feedbackLogs = [];
  const judgements = [];
  const mcpCalls = [];
  const mcpCapabilities = [];
  let gateway;
  const server = createServer((req, res) => {
    const parts = [];
    req.on("data", (chunk) => { parts.push(chunk); });
    req.on("end", () => {
      const raw = Buffer.concat(parts);
      const body = raw.toString("utf8");
      requests.push(`${req.method} ${req.url}`);
      const log = /^\/v1\/feedback\/([^/]+)\/session-log$/.exec(req.url.split("?")[0]);
      if (req.method === "POST" && log !== null) {
        feedbackLogs.push({ id: decodeURIComponent(log[1]), type: req.headers["content-type"], auth: req.headers.authorization, bytes: raw });
        res.writeHead(201, { "content-type": "application/json" });
        return res.end(JSON.stringify({ id: decodeURIComponent(log[1]), session_log: { bytes: raw.length } }));
      }
      const team = /^\/v1\/team-skills(?:\/([a-z0-9-]+))?$/.exec(req.url.split("?")[0]);
      if (req.method === "GET" && team !== null) return handleTeamSkills(team[1], res);
      if (req.url.split("?")[0] === "/mcp") {
        // The on-demand management half (?tools=manage) has no generate_image and sends no capabilities.
        if (!/[?&]tools=manage(&|$)/.test(req.url)) mcpCapabilities.push(req.headers["x-qiao-capabilities"] ?? null);
        if (req.method === "POST") return handleMCP(body, res, mcpCalls);
        res.writeHead(405, { allow: "POST" });
        return res.end();
      }
      if (req.method === "POST" && req.url.split("?")[0] === "/v1/systemone") {
        let parsed;
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = {};
        }
        if (parsed?.purpose === "expert") {
          judgements.push(parsed);
          const probabilities = gateway?.systemone?.(parsed) ?? { none: 0.9 };
          res.writeHead(200, { "content-type": "application/json" });
          return res.end(JSON.stringify({ answers: { expert: { probabilities } } }));
        }
      }
      if (req.method === "POST" && req.url.split("?")[0] === "/v1/chat/completions") {
        let parsed;
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = { unparsed: body };
        }
        chats.push(parsed);
        return handleChat(body, res, gateway?.script?.(parsed));
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "not_found", message: "qiao compat stub", request_id: "compat" } }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve(gateway = {
        url: `http://127.0.0.1:${port}`,
        requests,
        chats,
        feedbackLogs,
        judgements,
        mcpCalls,
        mcpCapabilities,
        script: undefined,
        systemone: undefined,
        close: () => new Promise((done) => {
          server.close(() => done());
          server.closeAllConnections();
        }),
      });
    });
  });
}
