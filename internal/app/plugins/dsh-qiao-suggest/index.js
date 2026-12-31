/**
 * dsh-qiao-suggest 的 node 半边：输入预测。一轮回复结束、输入框空着时，网页半边来问「用户接下来大概会说什么」，
 * 这里拿最近几条对话问一次轻量模型（网关里的 flash），回一句话；网页把它灰着显示在输入框里，按 → 或 Tab 采用（或点后面的 → 按钮）。
 *
 * 接口：POST api/qiao-suggest，body `{ op, ... }`，回 `{ ok: true, value }` 或 `{ ok: false, error: { code, message } }`。
 *  - `predict` `{ sessionId }`：Agent 模式，从这个会话的消息里取最近几条；
 *  - `predict` `{ key, transcript: [{ role: "user" | "assistant", name?, text }] }`：Bot 模式（私聊、群聊），对话由页面给；
 *    两种都回 `{ text }`，猜不出时 text 为空字符串。同一个 sessionId / key 的新请求会取消还在等的旧请求。
 *  - `settings` `{ enabled? }`：读或改开关（默认开），存在本行 config 的 `stateFile`（`$DSH_HOME/qiao-suggest.json`）。
 *  - `ideas` `{ refresh? }`：Agent 新会话页顶上的「今天试试这个」（习惯预测，规则和手机小巧共用 ideas.js）。
 *    回 `{ at, list }`（list 为 [{ title, sub, prompt, kind }]，没有时为空）。不带 refresh 只回存着的；带 refresh 时
 *    该重写就先问一次模型（同一时间只问一次）再回。记录是这台电脑上用户自己的会话（Bot 的、子 Agent 的不算）的
 *    标题和开始时间；写好的存在 `ideasFile`（`$DSH_HOME/qiao-ideas.json`）。开关和输入预测是同一个。
 *
 * 不复用会话的请求头和工具：会话多半用的是别的模型（自动、Pro），前缀缓存按模型算，用不上；只发文字的最近几条
 * （总共约 8000 字）给 flash，一次在一两千 token，积分照常从用户账上扣。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { SYSTEM, cleanTranscript, endsWithReply, promptFor, cleanSuggestion } from "./core.js";
import { DAYS, activityText, cleanIdeas, ideasRequest, shouldRefresh } from "./ideas.js";
export { MAX_LINES, MAX_LINE_CHARS, MAX_TOTAL_CHARS, MAX_SUGGESTION_CHARS, SYSTEM, cleanTranscript, endsWithReply, promptFor, cleanSuggestion } from "./core.js";

export const name = "qiao-suggest";
export const inject = ["llm", "connection", "sessionController"];

export const ROUTE = "/api/qiao-suggest";
/** 给同一个 dsh 里别的插件（qiao-bot）用的 `{ handle(body, signal) }`，和 ROUTE 收的 body 一样。 */
export const HOST = Symbol.for("qiao.suggest.host");
const MAX_TOKENS = 400;
const TIMEOUT_MS = 20_000;

/** 小任务用用户自己的哪个模型（dsh-qiao-local lib/roles.js）；没有为 null。 */
export const ownModel = async () => (await globalThis[Symbol.for("qiao.own-models")]?.background?.()) ?? null;

/**
 * dsh 会话消息（`session.deriveMessages()`）里的文字部分；工具调用、工具结果、图片、dsh 自己插的上下文不要。
 * @param messages - dsh 的消息数组。
 * @returns [{ role, text }]，旧的在前。
 */
export function transcriptFromMessages(messages) {
  if (!Array.isArray(messages)) return [];
  const lines = [];
  for (const message of messages) {
    if (message?.role !== "user" && message?.role !== "assistant") continue;
    // 用户自己打的话 source.kind 是 "user"；运行环境、时间、工作目录这些 dsh 插进来的 user 消息各有自己的 kind，不要。
    if (message.role === "user" && message.source !== undefined && message.source?.kind !== "user") continue;
    const content = message.content;
    const text = typeof content === "string"
      ? content
      : Array.isArray(content) ? content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n") : "";
    if (text.trim() !== "") lines.push({ role: message.role, text });
  }
  return lines;
}

/**
 * 问一次轻量模型，回它写的全部文字。
 * @param llm - dsh 的 llm 服务（prepareCall）。
 * @param model - 轻量模型 id。
 * @param request - `{ system, text, purpose, maxTokens }`。
 * @param signal - 取消。
 */
export async function complete(llm, model, { system, text, purpose, maxTokens = MAX_TOKENS }, signal) {
  const route = await model();
  if (!route) throw new Error("no model for small tasks");
  const call = await llm.prepareCall({ provider: route.provider, model: route.model, maxTokens }, signal, (controls, info) => {
    // 最低的思考档：猜一句话、列几条建议，不值得多想，也要快。
    const effort = info?.reasoning?.efforts?.[0]?.id;
    return effort === undefined ? controls : { ...controls, reasoningEffort: effort };
  });
  let out = "";
  let finish;
  for await (const chunk of call.stream({
    ...call.config,
    system,
    messages: [{ role: "user", content: [{ type: "text", text }] }],
    purpose,
    signal,
  })) {
    if (chunk?.type === "text-delta" && typeof chunk.text === "string") out += chunk.text;
    else if (chunk?.type === "finish") finish = chunk.reason;
  }
  if (finish?.kind === "error" || finish?.kind === "aborted") throw new Error(finish.failure?.message ?? finish.kind);
  return out;
}

/**
 * 问一次模型：用户接下来大概会说什么。
 * @param lines - cleanTranscript 之后的对话。
 * @returns 那句话或空字符串。
 */
export async function predict(llm, model, lines, signal) {
  return cleanSuggestion(await complete(llm, model, { system: SYSTEM, text: promptFor(lines), purpose: "qiao-input-suggest" }, signal));
}

//#region 习惯预测（新会话页）
/** 电脑这边的类别，和网页上的颜色一一对应。 */
export const IDEA_KINDS = ["code", "files", "office", "kb", "web", "write"];
const IDEAS_TIMEOUT_MS = 45_000;
const IDEAS_MAX_TOKENS = 2400;
/** 问失败了（出错、超时、回的不成数组）以后，隔多久才再问：免得每进一次新会话页都扣一次积分。 */
export const IDEAS_RETRY_MS = 30 * 60 * 1000;
/** 一次最多拿多少个会话的标题给模型看。 */
const MAX_SESSIONS = 80;

export const IDEAS_SYSTEM = `你是电脑上的 AI 助手 Qiao 的 Agent。用户打开新会话时，你要预测他这会儿多半想交给你做的事，放在新会话页上，他点一条就把提示词填进输入框。
你能做的（只在这些里面挑，做不到的不要写）：
- code：在他的项目里写代码、改 bug、跑测试、读懂代码；
- files：整理、改名、批量处理电脑上的文件，读文件讲重点；
- office：做 PPT、表格、Word 文档、报价单，改现成的 Office 文件；
- kb：查公司知识库里的资料（制度、报价、合同……，答案带出处）；
- web：联网搜新闻和公开信息，读网页；
- write：周报、邮件、方案的起草、润色、翻译。

只根据他的记录找规律，不推荐他没做过的新用法：
- 反复做的事（同一类事做过两次以上）；
- 有固定时间的事（每周一上午写周报、每天早上看行业新闻、月底对账），结合现在是星期几、几点，排在最前面；
- 最近在做、还没做完、多半要接着做的事。
找不到有依据的就少写，可以一条都不写，不要凑数。

只输出一个 JSON 数组，不要别的字。每项：
{"title": 要做的事，8 到 16 个字，"sub": 依据，10 到 20 个字，说清规律（比如「你每周一上午都会写」「这周问了三次」），"prompt": 点了填进输入框的那句话，用他平时的说法和口吻，带上他常用的具体对象（哪个项目、哪份文件、哪个库），能直接开始做，"kind": 属于哪一类，${IDEA_KINDS.join(" / ")} 之一}
不要编造记录里没出现过的人名、公司名、数字。用他提问用的语言写。`;

/**
 * 记录：用户自己的会话（不要子 Agent 的、Bot 的），最近 DAYS 天、最多 MAX_SESSIONS 个，按开始时间旧的在前。
 * @param records - sessionQuery.listSessions() 的结果（{ header }，新的在前）。
 * @param titleOf - async (ids) => Map(id → 标题)。
 * @param hidden - 不算的会话 id（Bot 的）。
 * @returns [{ t, text }]。
 */
export async function sessionLog(records, titleOf, hidden = new Set(), now = Date.now()) {
  const picked = [];
  for (const record of records ?? []) {
    const header = record?.header;
    if (header === null || typeof header !== "object" || typeof header.id !== "string") continue;
    if (header.origin === "subagent" || hidden.has(header.id)) continue;
    if (typeof header.createdAt !== "number" || now - header.createdAt > DAYS * 24 * 60 * 60 * 1000 || header.createdAt > now) continue;
    picked.push(header);
  }
  picked.sort((a, b) => b.createdAt - a.createdAt);
  const recent = picked.slice(0, MAX_SESSIONS);
  const titles = await titleOf(recent.map((header) => header.id));
  return recent
    .map((header) => ({ t: header.createdAt, text: String(titles.get(header.id) ?? "").replace(/\s+/g, " ").trim().slice(0, 120) }))
    .filter((entry) => entry.text !== "")
    .reverse();
}

/** 读存着的：`{ saved: { at, list } | null, failedAt: 上次问失败的时间或 0 }`。 */
export async function readIdeas(file) {
  try {
    const value = JSON.parse(await readFile(file, "utf8"));
    const saved = typeof value?.at === "number" && Array.isArray(value.list) ? { at: value.at, list: value.list } : null;
    return { saved, failedAt: Number.isFinite(value?.failedAt) ? value.failedAt : 0 };
  } catch {
    return { saved: null, failedAt: 0 };
  }
}

async function writeJson(file, value) {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2) + "\n");
  await rename(temp, file);
}

/**
 * 习惯预测本体，与 dsh 解耦，方便测试。
 * @param deps.file - 存写好的建议，null 时只在内存里。
 * @param deps.log - async () => 记录 [{ t, text }]。
 * @param deps.write - async (text, signal) => 模型回的文字。
 * @returns `{ get(), refresh() }`，都回 `{ at, list }`（还没写过时 at 为 0、list 为空）。
 * 问失败了记下时间（也存进文件，重启后照样算），IDEAS_RETRY_MS 之内不再问。
 */
export function createIdeas({ file, log, write, now = () => Date.now() }) {
  let saved = null;
  let failedAt = 0;
  const loaded = file === null ? Promise.resolve() : readIdeas(file).then((value) => {
    saved = value.saved;
    failedAt = value.failedAt;
  });
  const persist = async () => {
    if (file === null) return;
    try {
      await writeJson(file, { ...(saved ?? {}), ...(failedAt > 0 ? { failedAt } : {}) });
    } catch (error) {
      console.warn("dsh-qiao-suggest: saving ideas failed:", error instanceof Error ? error.message : error);
    }
  };
  let flight = null;
  const view = () => (saved === null ? { at: 0, list: [] } : saved);
  return {
    async get() {
      await loaded;
      return view();
    },
    async refresh() {
      await loaded;
      if (flight !== null) return flight;
      flight = (async () => {
        const entries = await log();
        const at = now();
        if (!shouldRefresh(saved, entries, at)) return view();
        if (failedAt > 0 && at - failedAt < IDEAS_RETRY_MS) return view();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), IDEAS_TIMEOUT_MS);
        let raw;
        try {
          raw = await write(ideasRequest(activityText(entries, [], at), { now: at }), controller.signal);
        } catch (error) {
          console.warn("dsh-qiao-suggest: writing ideas failed:", error instanceof Error ? error.message : error);
          raw = null;
        } finally {
          clearTimeout(timer);
        }
        // 回的不是数组（出错、超时、被截断）就不算写过，记下失败，过一阵再试；是数组但空的，就是没找到规律。
        if (raw === null || !/\[[\s\S]*\]/.test(String(raw))) {
          failedAt = at;
          await persist();
          return view();
        }
        saved = { at, list: cleanIdeas(raw, IDEA_KINDS) };
        failedAt = 0;
        await persist();
        return view();
      })().finally(() => {
        flight = null;
      });
      return flight;
    },
  };
}
//#endregion

export async function readSettings(file) {
  try {
    const value = JSON.parse(await readFile(file, "utf8"));
    return { enabled: value?.enabled !== false };
  } catch {
    return { enabled: true };
  }
}

export async function writeSettings(file, settings) {
  await mkdir(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify({ enabled: settings.enabled !== false }, null, 2) + "\n");
  await rename(temp, file);
}

const invalid = (message) => Object.assign(new Error(message), { code: "suggest/invalid" });

/**
 * 接口本体，与 dsh 解耦，方便测试。
 * @param deps.model - 轻量模型 id 或 null。
 * @param deps.file - 开关文件，null 时只在内存里。
 * @param deps.llm - prepareCall 所在的服务。
 * @param deps.messagesOf - async (sessionId) => dsh 消息数组。
 */
export function createHandler({ model, file, llm, messagesOf, ideas = null }) {
  let settings = { enabled: true };
  const loaded = file === null ? Promise.resolve() : readSettings(file).then((value) => {
    settings = value;
  });
  const flights = new Map();

  async function run(key, lines, signal) {
    flights.get(key)?.abort();
    const controller = new AbortController();
    flights.set(key, controller);
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const stop = () => controller.abort();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      return await predict(llm, model, lines, controller.signal);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (flights.get(key) === controller) flights.delete(key);
    }
  }

  return async function handle(body, signal) {
    await loaded;
    const op = body?.op;
    if (op === "settings") {
      if (body.enabled !== undefined) {
        if (typeof body.enabled !== "boolean") throw invalid("enabled is true or false");
        settings = { enabled: body.enabled };
        if (file !== null) await writeSettings(file, settings);
      }
      return { enabled: settings.enabled, available: (await model()) !== null };
    }
    if (op === "ideas") {
      if (!settings.enabled || ideas === null || (await model()) === null) return { at: 0, list: [] };
      return body.refresh === true ? ideas.refresh() : ideas.get();
    }
    if (op !== "predict") throw invalid(`Unknown op ${String(op)}`);
    if (!settings.enabled || (await model()) === null) return { text: "" };
    let key;
    let raw;
    if (typeof body.sessionId === "string" && body.sessionId !== "") {
      key = `session:${body.sessionId}`;
      raw = transcriptFromMessages(await messagesOf(body.sessionId));
    } else if (typeof body.key === "string" && body.key !== "" && Array.isArray(body.transcript)) {
      key = `page:${body.key.slice(0, 200)}`;
      raw = body.transcript.slice(-50);
    } else {
      throw invalid("predict needs sessionId, or key and transcript");
    }
    const lines = cleanTranscript(raw);
    if (!endsWithReply(lines)) return { text: "" };
    return { text: await run(key, lines, signal) };
  };
}

export function apply(ctx, config) {
  const model = ownModel;
  const file = typeof config?.stateFile === "string" && config.stateFile !== "" ? config.stateFile : null;
  const ideasFile = typeof config?.ideasFile === "string" && config.ideasFile !== "" ? config.ideasFile : null;
  const botSessionsFile = typeof config?.botSessionsFile === "string" && config.botSessionsFile !== "" ? config.botSessionsFile : null;
  // sessionQuery 不在时（别的 dsh 版本）就没有习惯预测，输入预测照常。
  let sessionQuery = null;
  ctx.inject(["sessionQuery"], (scope) => {
    sessionQuery = scope.sessionQuery;
    scope.effect(() => () => {
      sessionQuery = null;
    }, "qiao-suggest: session query");
  });
  const titles = new Map();
  const ideas = createIdeas({
    file: ideasFile,
    write: (text, signal) => complete(ctx.llm, model, { system: IDEAS_SYSTEM, text, purpose: "qiao-home-ideas", maxTokens: IDEAS_MAX_TOKENS }, signal),
    log: async () => {
      const query = sessionQuery;
      if (query === null) return [];
      let hidden = new Set();
      if (botSessionsFile !== null) {
        try {
          const owned = JSON.parse(await readFile(botSessionsFile, "utf8"));
          hidden = new Set(Array.isArray(owned?.sessionIds) ? owned.sessionIds : []);
        } catch {
          // 没有 Bot 团队：都是用户自己的会话。
        }
      }
      return sessionLog(await query.listSessions(), async (ids) => {
        // 标题要读整个会话的记录：读过的记住，只读新的；还没起好标题的下次再读。
        const missing = ids.filter((id) => !titles.has(id));
        if (missing.length > 0) {
          const results = await query.readTitleSnapshots(missing);
          results.forEach((result, i) => {
            const title = result?.status === "fulfilled" ? result.value?.title?.title : void 0;
            if (typeof title === "string" && title.trim() !== "") titles.set(missing[i], title);
          });
        }
        return titles;
      }, hidden);
    },
  });
  const handle = createHandler({
    model,
    file,
    llm: ctx.llm,
    ideas,
    messagesOf: async (sessionId) => {
      const resolved = await ctx.sessionController.resolveAgent(sessionId);
      if ("error" in resolved) throw Object.assign(new Error(resolved.error?.message ?? "Session unavailable"), { code: "suggest/session" });
      return resolved.agent.session.deriveMessages();
    },
  });
  // 同一个 dsh 里的 qiao-bot 经这里替手机问（手机只够得着经远程通道转来的 api/bot，见 qiao-bot 的 qiao/suggest-remote.js）。
  const host = { handle };
  ctx.effect(() => {
    globalThis[HOST] = host;
    return () => {
      if (globalThis[HOST] === host) delete globalThis[HOST];
    };
  }, "qiao-suggest: host api");
  const reply = (value) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
  ctx.effect(() => ctx.connection.fetch.register({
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
        return reply({ ok: true, value: await handle(body, request.signal) });
      } catch (error) {
        const aborted = error?.name === "AbortError" || request.signal?.aborted;
        const code = typeof error?.code === "string" && error.code.startsWith("suggest/") ? error.code : aborted ? "suggest/aborted" : "suggest/failed";
        if (code === "suggest/failed") console.warn("dsh-qiao-suggest: prediction failed:", error instanceof Error ? error.message : error);
        return reply({ ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } });
      }
    },
  }), "qiao-suggest: api route");
}
