/**
 * dsh-qiao-experts：专家包（Agent 规格 2026-11-25 §B）。
 *
 * 模式管「怎么做」（标准 / 批量 / 创造，dsh 的预设），专家管「做哪一行的活」，两者正交：专家不新建预设，
 * 只给会话换身份句、加一段专家正文（流程 + 交付前自查），不放宽权限、不加工具、不改危险操作规则。
 *
 *  - 专家包：`experts/<id>/EXPERT.md`（lib/experts.js）。
 *  - 挂到会话上：选择落进会话记录（一条 `plugin:qiao-experts/choice` 插件记录，恢复、分叉后一样）；
 *    `system-prompt/assemble` 时按会话当前的专家换身份句（标准 / 批量模式的助手句）、加 `qiao-experts:expert` 段。
 *    dsh 每一步都重新组装，换专家下一步起效（提示词缓存失效一次）。
 *  - 自动分配（§B8）：用户在会话里发第一条消息时（`agent/inbox/claimed`，早于这一步的组装）按本地关键词套，
 *    没命中就不套，不等任何东西。之后不悄悄换。没有手动选：用户只能撤掉（下一步起没有专家）。
 *    laya 判断（lib/route.js，问知识库的 `/v1/systemone`）留着但缺省关掉（config.route.laya = true 才开）：
 *    评测里 laya 只有 26% 对、P90 2 s，等有了针对这道题调过的检查点再开。开着时先问 laya，等待有上限，
 *    没判断成（连不上、超时、把握不够）退回关键词，这一步的组装等判断完。
 *  - 界面：套上专家时输入框上方的小标签（client.js），点开只有「不用」；经 POST api/qiao-experts 读、撤掉。
 *  - 计数只记在本地（lib/counts.js），社区版不上传。
 *
 * 只管 Agent 模式：Bot 会话（qiao-bot 在 globalThis[Symbol.for("qiao.bot")] 上回答）、子代理、创造模式不套。
 *
 * 插件用绝对路径加载，dsh 的包从 Qiao 启动的运行时载入（QIAO_DSH_PACKAGE，和 qiao-bot 的 src/dsh/load.js 同一套找法）。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { AGENT_PERSONA, PERSONA_SECTION, RULES_SECTION, STOCK_PERSONA } from "../dsh-qiao-brand/index.js";
import { createCounts } from "./lib/counts.js";
import { createLayaRoute } from "./lib/route.js";
import { expertPersona, expertSection, loadCatalog, routeExpert } from "./lib/experts.js";
import { placeSection, retireSection } from "../qiao-bot/src/dsh/system-prompt.js";

export const name = "qiao-experts";
export const inject = ["connection", "sessionController"];

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));
export const EXPERTS_DIR = join(PLUGIN_DIR, "experts");
export const RECORD = "plugin:qiao-experts/choice";
export const SECTION = "qiao-experts:expert";
export const ROUTE = "/api/qiao-experts";
/** 专家关掉后（或换了不带专家的模式）给模型的一句：之前那段专家做法不再适用。 */
export const RETIRED_NOTICE = "The expert instructions given earlier in this conversation no longer apply: work as the general assistant from here on.";
export const GLOBAL = Symbol.for("qiao.experts");

/** dsh 的插件记录接口（qiao-bot/src/dsh）；载入不了时（测试里的假 session）退回本机文件。 */
async function loadSessionRecords() {
  try {
    const mod = await import("../qiao-bot/src/dsh/dsh-session-store.js");
    if (typeof mod.appendPluginRecord === "function" && typeof mod.pluginRecordOf === "function") return mod;
  } catch {
    // 下面退回本机文件
  }
  return undefined;
}
const sessionRecords = await loadSessionRecords();

function isBotSession(sessionId) {
  if (sessionId === undefined) return false;
  try {
    return globalThis[Symbol.for("qiao.bot")]?.isBotSession?.(sessionId) === true;
  } catch {
    return false;
  }
}

const textOf = (content) => (Array.isArray(content) ? content.filter((part) => part?.type === "text").map((part) => part.text).join("\n") : typeof content === "string" ? content : "");

/**
 * 会话的专家选择：会话记录里最后一条 RECORD；没有 dsh-session 的记录接口时存在 fallbackFile。
 * @param options.records - { appendPluginRecord, pluginRecordOf } 或 undefined。
 */
export function createChoices({ records = sessionRecords, fallbackFile } = {}) {
  const cache = new Map();
  let fallback;
  const fallbackData = () => {
    if (fallback !== undefined) return fallback;
    try {
      fallback = JSON.parse(readFileSync(fallbackFile, "utf8"));
    } catch {
      fallback = {};
    }
    return fallback;
  };
  const read = (session) => {
    if (cache.has(session.id)) return cache.get(session.id);
    let choice = null;
    if (records !== undefined && typeof session.snapshotEvents === "function") {
      for (const event of session.snapshotEvents()) {
        const record = event.type === RECORD ? records.pluginRecordOf(event) : undefined;
        if (record !== undefined && record.data !== null && typeof record.data === "object") choice = record.data;
      }
    } else if (fallbackFile) {
      choice = fallbackData()[session.id] ?? null;
    }
    cache.set(session.id, choice);
    return choice;
  };
  return {
    /** { expert: id | null, how, at } 或 null（从没选过）。 */
    get: read,
    set(session, data) {
      const choice = { ...data, at: Date.now() };
      if (records !== undefined) records.appendPluginRecord(session, RECORD, choice);
      else if (fallbackFile) {
        const all = fallbackData();
        all[session.id] = choice;
        try {
          mkdirSync(dirname(fallbackFile), { recursive: true });
          writeFileSync(`${fallbackFile}.tmp`, JSON.stringify(all));
          renameSync(`${fallbackFile}.tmp`, fallbackFile);
        } catch {
          // 只在内存里
        }
      }
      cache.set(session.id, choice);
      return choice;
    },
    forget: (sessionId) => cache.delete(sessionId),
  };
}

/** 会话里已经有用户自己发的消息了吗（第一条消息之前才算「新会话」）。 */
export function hasUserMessage(session) {
  if (typeof session?.snapshotEvents !== "function") return false;
  return session.snapshotEvents().some((event) => event.type === "user/message" && (event.data?.source?.kind ?? "user") === "user");
}

/**
 * 按会话的专家改写组装好的提示词。纯函数。
 * @returns 改过的 assembly。
 */
export function applyExpert(assembly, expert) {
  if (!Array.isArray(assembly?.sections)) return assembly;
  const prefix = assembly.sections.find((section) => section.name === PERSONA_SECTION);
  if (expert === undefined) {
    // 专家关掉了，或换了不带专家的模式：dsh 0.3.0 起提示词按段记在会话日志里，之前加的专家段要明确撤掉。
    retireSection(assembly.sections, { name: SECTION, text: RETIRED_NOTICE }, assembly.sections.find((entry) => entry.name === RULES_SECTION) ?? prefix);
    return assembly;
  }
  if (prefix !== undefined && (prefix.text.trim() === STOCK_PERSONA || prefix.text === AGENT_PERSONA)) {
    prefix.text = expertPersona(expert, AGENT_PERSONA);
  }
  // 紧跟在规则段后面（没有规则段就在身份句后面）。
  placeSection(assembly.sections, { name: SECTION, text: expertSection(expert), interpolate: false }, assembly.sections.find((entry) => entry.name === RULES_SECTION) ?? prefix);
  return assembly;
}

/**
 * 宿主这边的全部逻辑，与 dsh 解耦（测试传假的 resolve / presetOf）。
 * @param deps.catalog - 专家列表。
 * @param deps.choices - createChoices()。
 * @param deps.counts - createCounts()。
 * @param deps.laya - lib/route.js 的 createLayaRoute()；不给（缺省，config.route.laya 没开）就只用关键词。
 * @param deps.presetOf - (session) => 预设 id。
 */
export function createExperts({ catalog, choices, counts, laya, presetOf = () => undefined }) {
  const byId = new Map(catalog.map((expert) => [expert.id, expert]));
  const presets = new Set(catalog.flatMap((expert) => expert.presets));
  const started = new Set();
  const pending = new Map();
  /** laya 判断成了用它（包括「不用」）；没判断成用关键词。 */
  const decideExpert = (judged, hit) => {
    if (judged) return { expert: judged.expert === null ? undefined : byId.get(judged.expert), source: judged.expert === null ? null : "laya" };
    return hit ? { expert: hit.expert, source: "keyword", keyword: hit.keyword } : { expert: undefined, source: null };
  };
  /** 这个会话能不能挂专家：Agent 模式、不是子代理、预设在专家的模式里。 */
  const eligible = (session) => session !== undefined
    && session.header?.origin !== "subagent"
    && !isBotSession(session.id)
    && presets.has(presetOf(session) ?? "standard");
  const current = (session) => {
    const choice = choices.get(session);
    const expert = choice?.expert ? byId.get(choice.expert) : undefined;
    return expert !== undefined && expert.presets.includes(presetOf(session) ?? "standard") ? expert : undefined;
  };
  return {
    catalog,
    eligible,
    current,
    /**
     * 第一条用户消息：没选过就判断一次，记下结果（没套上也记，之后不再判断）。laya 关着（缺省）只按关键词，
     * 当场做完；开着时先问 laya（§B8），没判断成（没连上、超时、把握不够）再按关键词。关键词也没命中就不套。
     * @returns 判断完的 promise（laya 开着时第一步的提示词组装等它，ready()）。
     */
    onFirstMessage(session, text) {
      if (!eligible(session) || started.has(session.id)) return pending.get(session.id) ?? Promise.resolve();
      started.add(session.id);
      // 已经判断过（老版本在第一条消息前手选的也算）：不再判断。
      if (choices.get(session) !== null) return Promise.resolve();
      const preset = presetOf(session) ?? "standard";
      const pool = catalog.filter((expert) => expert.presets.includes(preset));
      // laya 关着：只按关键词，同步做完，第一步的组装不等（ready() 马上好）。
      if (!laya) {
        const picked = decideExpert(null, routeExpert(text, catalog, preset));
        choices.set(session, { expert: picked.expert?.id ?? null, how: "auto", source: picked.source, ...(picked.keyword ? { keyword: picked.keyword } : {}) });
        counts?.add({ how: "first", to: picked.expert?.id ?? null, source: picked.source, fallback: false });
        return Promise.resolve();
      }
      const job = (async () => {
        // 只有图片、文件没有文字：laya 没东西可判断，不问也不等（不算 laya 没判断成）。
        const blank = String(text ?? "").trim() === "";
        const asked = blank ? { result: null, reason: "empty" }
          : laya.usable() && pool.length > 0 ? await laya.ask(text, pool).catch((error) => ({ result: null, reason: "error", error })) : { result: null, reason: "offline" };
        const picked = decideExpert(asked.result, routeExpert(text, catalog, preset));
        choices.set(session, {
          expert: picked.expert?.id ?? null,
          how: "auto",
          source: picked.source,
          ...(picked.keyword ? { keyword: picked.keyword } : {}),
          ...(asked.result ? { probability: Number(asked.result.probability.toFixed(3)) } : { laya: asked.reason }),
        });
        counts?.add({ how: "first", to: picked.expert?.id ?? null, source: picked.source, fallback: !asked.result && !blank });
      })();
      // 提示词组装和标签等的是 settled：判断或记录失败（比如等 laya 时会话关了、记录写不进）只是不套专家，
      // 不能让第一步的组装跟着失败。失败本身由 onFirstMessage 的调用方记日志。
      const settled = job.catch(() => {}).finally(() => pending.delete(session.id));
      pending.set(session.id, settled);
      return job;
    },
    /** 这个会话的第一条消息判断完了（没在判断就马上好；从不失败）。 */
    ready: (session) => (session === undefined ? Promise.resolve() : pending.get(session.id) ?? Promise.resolve()),
    /** 用户撤掉专家；下一步起生效。没有专家时什么都不做。 */
    remove(session) {
      if (!eligible(session)) throw Object.assign(new Error("experts are for Agent mode sessions"), { code: "experts/unavailable" });
      const before = choices.get(session);
      if (!before?.expert) return before;
      const choice = choices.set(session, { expert: null, how: "removed", from: before.expert });
      // 老版本的自动套上只有关键词，没记 source。
      counts?.add({ how: "removed", from: before.expert, source: before.source ?? "keyword", wasAuto: before.how === "auto" });
      return choice;
    },
    view(session) {
      const expert = current(session);
      return {
        available: eligible(session),
        expert: expert === undefined ? null : { id: expert.id, name: expert.name },
      };
    },
  };
}

export function apply(ctx, config) {
  const warn = (message) => ctx.logger?.warn?.(`qiao-experts: ${message}`);
  const catalog = loadCatalog(EXPERTS_DIR, warn);
  const home = process.env.DSH_HOME || "";
  const counts = createCounts(config?.stateFile || (home ? join(home, "qiao-experts.json") : ""));
  const choices = createChoices({ fallbackFile: home ? join(home, "qiao-experts", "choices.json") : "" });
  if (sessionRecords === undefined) warn("dsh-session plugin records unavailable; choices are kept in a local file");
  let presetOf = () => undefined;
  ctx.inject(["agentPresets"], (scope) => {
    presetOf = (session) => {
      try {
        return scope.agentPresets.presetForSession(session) ?? undefined;
      } catch {
        return undefined;
      }
    };
  });
  const baseUrl = typeof config?.baseUrl === "string" ? config.baseUrl.replace(/\/+$/, "") : "";
  const apiKey = typeof config?.apiKey === "string" ? config.apiKey : "";
  const route = config?.route ?? {};
  // laya 判断缺省关掉（§B8 / §6.7：评测不如关键词），route.laya = true 才开。
  const laya = route.laya !== true ? undefined : createLayaRoute({
    baseUrl,
    apiKey,
    ...(typeof route.model === "string" && route.model !== "" ? { model: route.model } : {}),
    ...(Number.isInteger(route.timeoutMs) && route.timeoutMs > 0 ? { timeoutMs: route.timeoutMs } : {}),
    ...(typeof route.minProbability === "number" && route.minProbability >= 0 && route.minProbability <= 1 ? { minProbability: route.minProbability } : {}),
  });
  const experts = createExperts({ catalog, choices, counts, laya, presetOf: (session) => presetOf(session) });

  ctx.on("agent/inbox/claimed", ({ agent, message }) => {
    const session = agent?.session;
    if (session === undefined || (message?.source?.kind ?? "user") !== "user" || hasUserMessage(session)) return;
    try {
      experts.onFirstMessage(session, textOf(message.content)).catch((error) => warn(`routing: ${error instanceof Error ? error.message : String(error)}`));
    } catch (error) {
      warn(`routing: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  ctx.on("agent/disposed", ({ agent }) => choices.forget(agent?.session?.id));

  ctx.inject(["systemPrompt"], (scope) => {
    scope.on("system-prompt/assemble", async (_assembly, context, next) => {
      const assembly = await next();
      const session = context?.agent?.session;
      if (session === undefined || !experts.eligible(session)) return assembly;
      await experts.ready(session);
      return applyExpert(assembly, experts.current(session));
    });
  });

  const api = { catalog: () => catalog.map(({ id, name, description }) => ({ id, name, description })), counts: () => counts.data() };
  ctx.effect(() => {
    globalThis[GLOBAL] = api;
    return () => {
      if (globalThis[GLOBAL] === api) delete globalThis[GLOBAL];
    };
  }, "qiao-experts: host api");

  const sessionOf = async (sessionId) => {
    if (typeof sessionId !== "string" || sessionId === "") throw Object.assign(new Error("sessionId is required"), { code: "experts/invalid" });
    const resolved = await ctx.sessionController.resolveAgent(sessionId);
    if (resolved === undefined || "error" in resolved) throw Object.assign(new Error("Session unavailable"), { code: "experts/session" });
    return resolved.agent.session;
  };
  const handle = async (body) => {
    if (body?.op === "list") return { experts: api.catalog() };
    if (body?.op === "get") {
      const session = await sessionOf(body.sessionId);
      await experts.ready(session);
      return experts.view(session);
    }
    if (body?.op === "remove") {
      const session = await sessionOf(body.sessionId);
      await experts.ready(session);
      experts.remove(session);
      return experts.view(session);
    }
    throw Object.assign(new Error(`Unknown op ${String(body?.op)}`), { code: "experts/invalid" });
  };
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
        return reply({ ok: true, value: await handle(body) });
      } catch (error) {
        const code = typeof error?.code === "string" && error.code.startsWith("experts/") ? error.code : "experts/failed";
        if (code === "experts/failed") warn(`api: ${error instanceof Error ? error.message : String(error)}`);
        return reply({ ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } });
      }
    },
  }), "qiao-experts: api route");
}
