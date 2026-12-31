/**
 * 第一条消息让 laya 判断该套哪位专家（Agent 规格 2026-11-25 §B8）。
 *
 * 知识库的 `POST /v1/systemone`（集群里的 laya），本人的 kb key；
 * `questions` 里一道 `choice` 题，`criteria` = 每位专家（键是专家 id，值是它的 description）+ `none`（不用专家），
 * 用户的原话当纯文本 `state`。回答里 `answers.expert.probabilities` 按键给概率，取最高的那项。
 *
 * `purpose: "expert"` 让知识库别把这次判断记进 Auto 路由的 `routing_decisions`（那是选模型的训练数据），
 * 也不转给 laya；不带 `session_id`（那是给选模型对账用的）。
 *
 * 等待有上限（timeoutMs，缺省 1.5 s）；连不上、超时、回答不对、最高项把握不到 minProbability 时返回 null，
 * 由调用方回退关键词。失败一次后 BACKOFF_MS 内不再请求（离线或知识库没配 laya 时，不让每个新会话都多等一次）。
 * 纯逻辑，fetch 可替换，离线评测（scripts/experts/route-eval.mjs）也用它。
 */
export const ROUTE_QUESTION = "expert";
export const NONE_KEY = "none";
export const DEFAULT_TIMEOUT_MS = 1500;
export const DEFAULT_MIN_PROBABILITY = 0.5;
export const BACKOFF_MS = 2 * 60 * 1000;
/** laya 看开头就够；知识库也会截到 2000 字。 */
export const STATE_CHARS = 1000;

export const ROUTE_INSTRUCTIONS = "用户这条消息要做的是哪一类工作？";
export const NONE_DESCRIPTION = "不属于上面任何一类：写代码、修报错、查报错的来源、改程序、问候闲聊、翻译改写、简单问答、电脑和文件操作，以及其他任务。";

/** 发给 laya 的请求体。纯函数。 */
export function routeRequest(text, experts, { model } = {}) {
  const criteria = {};
  for (const expert of experts) criteria[expert.id] = expert.description;
  criteria[NONE_KEY] = NONE_DESCRIPTION;
  const chars = Array.from(String(text ?? "").trim());
  return {
    ...(model ? { model } : {}),
    purpose: "expert",
    state: chars.length > STATE_CHARS ? chars.slice(0, STATE_CHARS).join("") : chars.join(""),
    questions: { [ROUTE_QUESTION]: { type: "choice", instructions: ROUTE_INSTRUCTIONS, criteria } },
  };
}

/**
 * 读 laya 的回答：概率（键不分大小写，归一化），没有概率时退回 `choice` + `confidence`。纯函数。
 * @returns { key, probability, probabilities } 或 null（回答里没有能用的）。
 */
export function readRoute(data, keys) {
  const answer = data?.answers?.[ROUTE_QUESTION];
  const byLower = new Map(keys.map((key) => [key.toLowerCase(), key]));
  const raw = Object.fromEntries(keys.map((key) => [key, 0]));
  let matched = false;
  if (answer?.probabilities !== null && typeof answer?.probabilities === "object") {
    for (const [name, value] of Object.entries(answer.probabilities)) {
      const key = byLower.get(name.trim().toLowerCase());
      const number = Number(value);
      if (key === undefined || !Number.isFinite(number) || number <= 0) continue;
      raw[key] += number;
      matched = true;
    }
  }
  if (!matched) {
    const key = typeof answer?.choice === "string" ? byLower.get(answer.choice.trim().toLowerCase()) : undefined;
    if (key === undefined) return null;
    const confidence = Number(answer.confidence);
    raw[key] = Number.isFinite(confidence) && confidence > 0 ? Math.min(1, confidence) : 1;
    const rest = keys.length > 1 ? (1 - raw[key]) / (keys.length - 1) : 0;
    for (const other of keys) if (other !== key) raw[other] = rest;
  }
  const total = Object.values(raw).reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) return null;
  const probabilities = Object.fromEntries(keys.map((key) => [key, raw[key] / total]));
  let best = keys[0];
  for (const key of keys) if (probabilities[key] > probabilities[best]) best = key;
  return { key: best, probability: probabilities[best], probabilities };
}

/**
 * @param deps.baseUrl / deps.apiKey - 知识库地址和本人的 key（和计数上报同一套）。
 * @param deps.model - laya 的模型名；不给就用 laya 的缺省模型。
 * @param deps.timeoutMs / deps.minProbability - 等待上限、最高项至少要的把握。
 */
export function createLayaRoute({ baseUrl, apiKey, model, timeoutMs = DEFAULT_TIMEOUT_MS, minProbability = DEFAULT_MIN_PROBABILITY, fetchImpl = (...args) => fetch(...args), now = () => Date.now() }) {
  let downUntil = 0;
  const endpoint = `${String(baseUrl ?? "").replace(/\/+$/, "")}/v1/systemone`;
  return {
    /** laya 现在能不能问（有地址和 key、不在退避里）。 */
    usable: () => Boolean(baseUrl && apiKey) && now() >= downUntil,
    /**
     * 问一次。
     * @returns { result, reason, latencyMs, recorded, guess }：result = { expert: id | null, probability, probabilities }，
     *   expert 为 null 即 laya 判断不用专家；result 为 null 即没判断成，reason 说明为什么（offline、backoff、timeout、
     *   error、malformed、unsure；unsure 时 guess 是 laya 那个把握不够的判断）。recorded：知识库把这次记进了
     *   routing_decisions（回了决策 id，老服务端才会），评测用它停下。
     */
    async ask(text, experts) {
      if (!baseUrl || !apiKey) return { result: null, reason: "offline" };
      if (now() < downUntil) return { result: null, reason: "backoff" };
      const start = performance.now();
      let data;
      let recorded = false;
      try {
        const response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
          body: JSON.stringify(routeRequest(text, experts, { model })),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        recorded = typeof response.headers?.get === "function" && Boolean(response.headers.get("x-kb-decision-id"));
        data = await response.json();
      } catch (error) {
        downUntil = now() + BACKOFF_MS;
        const name = error instanceof Error ? error.name : "";
        return { result: null, reason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "error", latencyMs: Math.round(performance.now() - start), error };
      }
      const latencyMs = Math.round(performance.now() - start);
      const read = readRoute(data, [...experts.map((expert) => expert.id), NONE_KEY]);
      if (read === null) {
        downUntil = now() + BACKOFF_MS;
        return { result: null, reason: "malformed", latencyMs, recorded };
      }
      const result = { expert: read.key === NONE_KEY ? null : read.key, probability: read.probability, probabilities: read.probabilities };
      if (read.probability < minProbability) return { result: null, reason: "unsure", latencyMs, recorded, guess: result };
      return { result, latencyMs, recorded };
    },
  };
}
