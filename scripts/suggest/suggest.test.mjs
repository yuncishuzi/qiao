// node --test scripts/suggest/suggest.test.mjs
// dsh-qiao-suggest (input prediction): the node half's transcript, model call and
// switch; the browser half's prediction store and session-status reading. The
// browser half is one ModuleLoader factory, loaded with a stub loader and stub
// React; nothing here touches the DOM.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-suggest");
const host = await import(join(PLUGIN, "index.js"));

function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => (name === "react" ? { createElement: () => null } : {});
  new Function("window", readFileSync(join(PLUGIN, "client.js"), "utf8"))(window);
  return exported;
}
const client = loadClient();
/** The user's small-task model (dsh-qiao-local), asked for each time. */
const light = (model) => async () => (model === null ? null : { provider: "mine", model });

/** A fake llm whose stream yields the given text; records each call. */
function fakeLlm(answer, { efforts } = {}) {
  const calls = [];
  return {
    calls,
    async prepareCall(route, signal, configure) {
      const config = configure({ ...route }, { reasoning: efforts ? { efforts: efforts.map((id) => ({ id })) } : undefined });
      return {
        config,
        async *stream(options) {
          calls.push({ route, config, options });
          if (options.signal?.aborted) {
            yield { type: "finish", reason: { kind: "aborted" } };
            return;
          }
          const text = typeof answer === "function" ? await answer(options) : answer;
          for (const part of [text.slice(0, 3), text.slice(3)]) yield { type: "text-delta", index: 0, text: part };
          yield { type: "finish", reason: { kind: "stop" } };
        },
      };
    },
  };
}

const chat = [
  { role: "user", source: { kind: "runtime-context" }, content: [{ type: "text", text: "Current runtime context. …" }] },
  { role: "user", source: { kind: "user", rpcId: "r1" }, content: [{ type: "text", text: "帮我把这份周报整理一下" }] },
  { role: "user", source: { kind: "time-context" }, content: [{ type: "text", text: "Time sampled while preparing turn 1" }] },
  { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "read" }] },
  { role: "tool", toolCallId: "c1", content: [{ type: "text", text: "file contents" }] },
  { role: "assistant", content: [{ type: "text", text: "整理好了。要不要我再按项目拆成三段？" }] },
];

test("a session's messages become the text lines only, without the context dsh adds", () => {
  assert.deepEqual(host.transcriptFromMessages(chat), [
    { role: "user", text: "帮我把这份周报整理一下" },
    { role: "assistant", text: "整理好了。要不要我再按项目拆成三段？" },
  ]);
});

test("the transcript keeps the newest lines, clips long ones from the front and drops reminders", () => {
  const lines = Array.from({ length: 30 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", text: `line ${index}` }));
  const kept = host.cleanTranscript(lines);
  assert.equal(kept.length, host.MAX_LINES);
  assert.equal(kept.at(-1).text, "line 29");

  const long = host.cleanTranscript([{ role: "assistant", text: "a".repeat(5000) + "最后一句" }]);
  assert.equal(long[0].text.length, host.MAX_LINE_CHARS);
  assert.ok(long[0].text.startsWith("…") && long[0].text.endsWith("最后一句"), "the end of a reply is where the next step is");

  assert.deepEqual(host.cleanTranscript([{ role: "user", text: "<system-reminder>x</system-reminder>  继续" }, { role: "system", text: "no" }, { role: "assistant", name: " 小巧 ", text: "好" }]), [
    { role: "user", text: "继续" },
    { role: "assistant", name: "小巧", text: "好" },
  ]);

  const big = Array.from({ length: 10 }, () => ({ role: "assistant", text: "b".repeat(1200) }));
  assert.ok(host.cleanTranscript(big).reduce((sum, line) => sum + line.text.length, 0) <= host.MAX_TOTAL_CHARS);
});

test("the model's answer becomes one line the user could type, or nothing", () => {
  assert.equal(host.cleanSuggestion("好的，按项目拆成三段\n多余的解释"), "好的，按项目拆成三段");
  assert.equal(host.cleanSuggestion("“好的，继续”"), "好的，继续");
  assert.equal(host.cleanSuggestion("用户：好的"), "好的");
  assert.equal(host.cleanSuggestion("NONE"), "");
  assert.equal(host.cleanSuggestion("/compact"), "");
  assert.equal(host.cleanSuggestion("x".repeat(host.MAX_SUGGESTION_CHARS + 1)), "");
  assert.equal(host.cleanSuggestion(""), "");
  assert.equal(host.cleanSuggestion(undefined), "");
});

test("the kinds the prompt rules out are dropped even when the model writes them", () => {
  // Wrappers and labels around the answer are taken off.
  assert.equal(host.cleanSuggestion("<suggestion>发我看看</suggestion>"), "发我看看");
  assert.equal(host.cleanSuggestion("建议：存到知识库"), "存到知识库");
  assert.equal(host.cleanSuggestion("Suggestion: run the tests"), "run the tests");
  // Agreeing and specific next steps stay.
  for (const kept of ["好的", "继续", "按这个发出去", "把第三段改短一点", "好的，我先看看", "commit this"]) assert.equal(host.cleanSuggestion(kept), kept);
  // Evaluations, questions, the assistant's voice, more than one sentence, meta answers.
  for (const dropped of ["谢谢", "辛苦了！", "不错", "Looks good!", "thanks", "那周三的呢？", "what about tests?", "我来整理一下", "让我看看", "Let me check", "Here's the plan", "好的。再导出成 Word", "完成", "没有"]) {
    assert.equal(host.cleanSuggestion(dropped), "", dropped);
  }
});

test("the prompt keeps the rules taken from Claude Code's suggestion mode", () => {
  for (const part of ["THE TEST", "NEVER SUGGEST", "After an error or a misunderstanding", "Stay silent if the next step isn't obvious", "sensitive topic", "NONE"]) assert.ok(host.SYSTEM.includes(part), part);
});

test("the prompt frames the chat as JSON with group speakers named", () => {
  const prompt = host.promptFor([{ role: "user", text: 'say "}' }, { role: "assistant", name: "小巧", text: "好" }]);
  const json = prompt.slice(prompt.indexOf("["), prompt.lastIndexOf("]") + 1);
  assert.deepEqual(JSON.parse(json), [{ from: "user", text: 'say "}' }, { from: "assistant 小巧", text: "好" }]);
});

test("predict asks the light model at its lowest thinking level", async () => {
  const llm = fakeLlm("好的，拆成三段", { efforts: ["low", "high"] });
  const text = await host.predict(llm, light("deepseek-v4.1-flash"), host.cleanTranscript(host.transcriptFromMessages(chat)), new AbortController().signal);
  assert.equal(text, "好的，拆成三段");
  assert.equal(llm.calls.length, 1);
  const { route, config, options } = llm.calls[0];
  assert.deepEqual([route.provider, route.model], ["mine", "deepseek-v4.1-flash"]);
  assert.equal(config.reasoningEffort, "low");
  assert.equal(options.system, host.SYSTEM);
  assert.equal(options.tools, undefined, "no tools: it only writes a line");
});

test("the endpoint predicts for an Agent session and for a page transcript", async () => {
  const llm = fakeLlm("好的");
  const handle = host.createHandler({ model: light("deepseek-v4.1-flash"), file: null, llm, messagesOf: async (id) => (id === "s1" ? chat : []) });
  assert.deepEqual(await handle({ op: "predict", sessionId: "s1" }), { text: "好的" });
  assert.deepEqual(await handle({ op: "predict", key: "room:r1", transcript: [{ role: "user", text: "大家看看" }, { role: "assistant", name: "小巧", text: "看完了" }] }), { text: "好的" });
  assert.equal(llm.calls.length, 2);
  // The user spoke last (or nothing was said): no call.
  assert.deepEqual(await handle({ op: "predict", key: "bot:b1", transcript: [{ role: "user", text: "在吗" }] }), { text: "" });
  assert.deepEqual(await handle({ op: "predict", sessionId: "empty" }), { text: "" });
  assert.equal(llm.calls.length, 2);
  await assert.rejects(handle({ op: "predict" }), { code: "suggest/invalid" });
  await assert.rejects(handle({ op: "nope" }), { code: "suggest/invalid" });
});

test("a newer request for the same chat cancels the one still waiting", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let first = true;
  const llm = fakeLlm(async (options) => {
    if (first) {
      first = false;
      await gate;
      if (options.signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
      return "旧的";
    }
    return "新的";
  });
  const handle = host.createHandler({ model: light("m-flash"), file: null, llm, messagesOf: async () => chat });
  const older = handle({ op: "predict", sessionId: "s1" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await handle({ op: "predict", sessionId: "s1" }), { text: "新的" });
  release();
  await assert.rejects(older);
});

test("the switch is on by default, survives a restart, and off means no model call", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "qiao-suggest-")), "qiao-suggest.json");
  const llm = fakeLlm("好的");
  const handle = host.createHandler({ model: light("m-flash"), file, llm, messagesOf: async () => chat });
  assert.deepEqual(await handle({ op: "settings" }), { enabled: true, available: true });
  assert.deepEqual(await handle({ op: "settings", enabled: false }), { enabled: false, available: true });
  assert.equal(JSON.parse(readFileSync(file, "utf8")).enabled, false);
  assert.deepEqual(await handle({ op: "predict", sessionId: "s1" }), { text: "" });
  assert.equal(llm.calls.length, 0);
  await assert.rejects(handle({ op: "settings", enabled: "yes" }), { code: "suggest/invalid" });

  const again = host.createHandler({ model: light("m-flash"), file, llm, messagesOf: async () => chat });
  assert.deepEqual(await again({ op: "settings" }), { enabled: false, available: true });

  const noModel = host.createHandler({ model: light(null), file: null, llm, messagesOf: async () => chat });
  assert.deepEqual(await noModel({ op: "settings" }), { enabled: true, available: false });
  assert.deepEqual(await noModel({ op: "predict", sessionId: "s1" }), { text: "" });
  assert.equal(llm.calls.length, 0);
});

// ── browser half ───────────────────────────────────────────────────────────

const { DICTS, isAcceptKey, cssString, createSettings, createPredictions, statusChanges } = client.__test;

test("the plugin exports apply and its injected services", () => {
  assert.equal(typeof client.apply, "function");
  assert.deepEqual(client.inject, ["locale", "slots"]);
});

test("debug menu: the Agent page gets 输入预测 toggles that force a fake guess and put it back", () => {
  const { registerDebug, debugGuess } = client.__test;
  assert.equal(typeof registerDebug(undefined), "function", "no __qiaoDebug (release build): nothing registered");
  const restores = new Map();
  let entry = null;
  const api = {
    register(scope, actions, options) {
      entry = { scope, actions, options };
      return () => { entry = null; };
    },
    has: (key) => restores.has(key),
    remember(key, undo) { if (!restores.has(key)) restores.set(key, undo); },
    restore(key) {
      for (const [k, undo] of [...restores]) if (k === key || k.startsWith(`${key}.`)) { restores.delete(k); undo(); }
    }
  };
  const off = registerDebug(api);
  assert.equal(entry.scope, "agent");
  assert.equal(entry.options.label, "输入预测");
  const items = () => entry.actions();
  assert.equal(debugGuess.get(), null);
  items()[0].run();
  assert.match(debugGuess.get(), /\S/);
  assert.match(items()[0].label, /^✓ /);
  items()[1].run();
  assert.ok(debugGuess.get().length > 40, "long guess replaces the short one");
  assert.doesNotMatch(items()[0].label, /^✓ /);
  items()[1].run();
  assert.equal(debugGuess.get(), null, "clicking the ticked one puts it back");
  off();
  assert.equal(entry, null);
});

test("both languages have the same keys", () => {
  assert.deepEqual(Object.keys(DICTS.en).sort(), Object.keys(DICTS.zh).sort());
});

test("only a plain → accepts, not while an input method is composing", () => {
  assert.equal(isAcceptKey({ key: "ArrowRight" }), true);
  assert.equal(isAcceptKey({ key: "ArrowRight", shiftKey: true }), false);
  assert.equal(isAcceptKey({ key: "ArrowRight", metaKey: true }), false);
  assert.equal(isAcceptKey({ key: "ArrowRight", isComposing: true }), false);
  assert.equal(isAcceptKey({ key: "ArrowRight", keyCode: 229 }), false);
  assert.equal(isAcceptKey({ key: "Tab" }), true);
  assert.equal(isAcceptKey({ key: "Tab", shiftKey: true }), false);
  assert.equal(isAcceptKey({ key: "Enter" }), false);
});

test("the prediction is a quoted CSS string", () => {
  assert.equal(cssString('说 "好" \\ 吧'), '"说 \\"好\\" \\\\ 吧"');
});

test("a session that finishes a turn is predicted; one that stops to wait for the user is not", () => {
  const prev = new Map([["a", { running: true }], ["b", { running: true }], ["c", { running: false }]]);
  const next = new Map([["a", { running: false }], ["b", { running: false, pendingInteraction: "approval" }], ["c", { running: true }], ["d", { running: false }]]);
  assert.deepEqual(statusChanges(prev, next), { started: ["c"], finished: ["a"] });
});

async function settled() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

test("predictions are asked only for a composer on screen, and dropped when the session runs again", async () => {
  const posts = [];
  const settings = createSettings(async (body) => ({ enabled: body.enabled ?? true, available: true }));
  const predictions = createPredictions({ settings, postImpl: async (body) => { posts.push(body); return { text: `猜 ${body.sessionId}` }; } });
  predictions.finished("a");
  await settled();
  assert.equal(posts.length, 0, "the switch is not read yet");

  await settings.load();
  predictions.finished("hidden");
  await settled();
  assert.equal(posts.length, 0, "no composer for it: owed, not asked");

  const unmount = predictions.mount("hidden");
  await settled();
  assert.deepEqual(posts.map((body) => body.sessionId), ["hidden"], "asked once its composer shows");
  assert.equal(predictions.get("hidden"), "猜 hidden");

  predictions.finished("hidden");
  await settled();
  assert.equal(posts.length, 2);
  predictions.started("hidden");
  assert.equal(predictions.get("hidden"), null, "the user sent something");
  predictions.finished("hidden");
  await settled();
  predictions.take("hidden");
  assert.equal(predictions.get("hidden"), null, "used up once accepted");
  unmount();
  predictions.finished("hidden");
  await settled();
  assert.equal(posts.length, 3, "unmounted again: owed");

  await settings.setEnabled(false);
  const off = predictions.mount("hidden");
  await settled();
  assert.equal(posts.length, 3, "switched off: owed predictions are not asked");
  off();
});

test("an answer that comes back after the session started again is dropped", async () => {
  let resolve;
  const settings = createSettings(async () => ({ enabled: true, available: true }));
  await settings.load();
  const predictions = createPredictions({ settings, postImpl: () => new Promise((r) => { resolve = r; }) });
  const unmount = predictions.mount("a");
  predictions.finished("a");
  predictions.started("a");
  resolve({ text: "迟到的" });
  await settled();
  assert.equal(predictions.get("a"), null);
  unmount();
});

// ── 新会话页的「今天试试这个」（习惯预测） ─────────────────────────────────────────

const day = (d, h) => new Date(2026, 10, d, h, 0).getTime();

test("ideas: the log is the user's own sessions with titles, oldest first; Bot sessions and subagents left out", async () => {
  const records = [
    { header: { id: "s4", createdAt: day(30, 9) } },
    { header: { id: "bot", createdAt: day(30, 8) } },
    { header: { id: "sub", createdAt: day(29, 9), origin: "subagent" } },
    { header: { id: "s2", createdAt: day(23, 9) } },
    { header: { id: "untitled", createdAt: day(22, 9) } },
    { header: { id: "old", createdAt: day(30, 9) - 100 * 86_400_000 } },
  ];
  const asked = [];
  const log = await host.sessionLog(records, async (ids) => {
    asked.push(...ids);
    return new Map([["s4", "写这周的门店周报"], ["s2", "写上周的门店周报"]]);
  }, new Set(["bot"]), day(30, 10));
  assert.deepEqual(log, [{ t: day(23, 9), text: "写上周的门店周报" }, { t: day(30, 9), text: "写这周的门店周报" }]);
  assert.deepEqual(asked, ["s4", "s2", "untitled"], "titles read only for sessions that count");
});

test("ideas: written once per part of the day, kept in the file, read back after a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qiao-ideas-"));
  const file = join(dir, "qiao-ideas.json");
  let now = day(30, 9);
  const entries = [{ t: day(16, 9), text: "写周报" }, { t: day(23, 9), text: "写周报" }, { t: day(27, 15), text: "查华东区报价" }];
  const prompts = [];
  const answer = '[{"title":"写门店销售周报","sub":"你每周一上午都会写","prompt":"帮我写这周的门店销售周报","kind":"write"},{"title":"查报价","sub":"这周问了一次","prompt":"查华东区报价","kind":"nope"}]';
  const make = () => host.createIdeas({ file, log: async () => entries, write: async (text) => (prompts.push(text), answer), now: () => now });
  const ideas = make();
  assert.deepEqual(await ideas.get(), { at: 0, list: [] });
  const first = await ideas.refresh();
  assert.equal(first.at, day(30, 9));
  assert.deepEqual(first.list.map((idea) => [idea.title, idea.kind]), [["写门店销售周报", "write"], ["查报价", null]]);
  assert.match(prompts[0], /现在是 11-30 周一 09:00/);
  assert.match(prompts[0], /11-23 周一 09:00 写周报/);
  now = day(30, 10);
  await ideas.refresh();
  assert.equal(prompts.length, 1, "same part of the day: not written again");
  assert.deepEqual((await make().get()).list, first.list, "read back from the file");
  now = day(30, 14);
  await make().refresh();
  assert.equal(prompts.length, 2, "afternoon: written again");
});

test("ideas: too few sessions, or a broken answer, writes nothing; only one model call at a time", async () => {
  let calls = 0;
  let release;
  const few = host.createIdeas({ file: null, log: async () => [{ t: 1, text: "a" }], write: async () => (calls++, "[]"), now: () => day(30, 9) });
  assert.deepEqual(await few.refresh(), { at: 0, list: [] });
  assert.equal(calls, 0);
  const entries = [1, 2, 3].map((t) => ({ t, text: "x" }));
  const broken = host.createIdeas({ file: null, log: async () => entries, write: async () => (calls++, "出错了"), now: () => day(30, 9) });
  assert.deepEqual(await broken.refresh(), { at: 0, list: [] }, "not an array: not counted as written");
  const slow = host.createIdeas({ file: null, log: async () => entries, write: () => (calls++, new Promise((resolve) => (release = resolve))), now: () => day(30, 9) });
  const a = slow.refresh();
  const b = slow.refresh();
  await new Promise((resolve) => setTimeout(resolve, 0));
  release("[]");
  assert.deepEqual(await a, await b);
  assert.equal(calls, 2);
});

test("ideas endpoint: off or without a model gives nothing; refresh goes to the writer", async () => {
  const seen = [];
  const ideas = { get: async () => (seen.push("get"), { at: 1, list: [] }), refresh: async () => (seen.push("refresh"), { at: 2, list: [] }) };
  const dir = mkdtempSync(join(tmpdir(), "qiao-ideas-"));
  const handle = host.createHandler({ model: light("flash"), file: join(dir, "s.json"), llm: fakeLlm(""), messagesOf: async () => [], ideas });
  assert.deepEqual(await handle({ op: "ideas" }), { at: 1, list: [] });
  assert.deepEqual(await handle({ op: "ideas", refresh: true }), { at: 2, list: [] });
  await handle({ op: "settings", enabled: false });
  assert.deepEqual(await handle({ op: "ideas", refresh: true }), { at: 0, list: [] });
  assert.deepEqual(seen, ["get", "refresh"]);
  const none = host.createHandler({ model: light(null), file: null, llm: fakeLlm(""), messagesOf: async () => [], ideas });
  assert.deepEqual(await none({ op: "ideas" }), { at: 0, list: [] });
});

test("ideas prompt: the desktop's own kinds, same rules as the phone", () => {
  for (const kind of host.IDEA_KINDS) assert.match(host.IDEAS_SYSTEM, new RegExp(`- ${kind}：`));
  assert.match(host.IDEAS_SYSTEM, /不推荐他没做过的新用法/);
  // The card's accent follows the theme colour, whatever the kind (用户 12-03).
  assert.ok(client.__test.KIND_COLORS === undefined);
});

test("ideas store: shows what is saved first, then what the host rewrote", async () => {
  const calls = [];
  const store = client.__test.createIdeasStore(async (body) => {
    calls.push(body.refresh === true);
    return body.refresh ? { at: 2, list: [{ title: "新的", sub: "依据", prompt: "做新的" }] } : { at: 1, list: [{ title: "旧的", sub: "依据", prompt: "做旧的" }, { title: 3 }] };
  });
  const seen = [];
  store.subscribe(() => seen.push([store.getSnapshot().list.map((idea) => idea.title), store.getSnapshot().fresh]));
  await store.load();
  assert.deepEqual(calls, [false, true]);
  assert.deepEqual(seen, [[["旧的"], false], [["新的"], true]], "saved: no entrance; newly written and different: entrance; a bad item is dropped");
});

test("ideas store: a rewrite that comes back the same does not replay the entrance", async () => {
  const same = { at: 1, list: [{ title: "写周报", sub: "依据", prompt: "帮我写周报" }] };
  const store = client.__test.createIdeasStore(async (body) => (body.refresh ? { ...same, at: 2 } : same));
  await store.load();
  assert.equal(store.getSnapshot().fresh, false);
  assert.equal(store.getSnapshot().seq, 1);
});

test("ideas: after a failed or broken answer, no new model call for half an hour, even after a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qiao-ideas-"));
  const file = join(dir, "qiao-ideas.json");
  const entries = [1, 2, 3].map((t) => ({ t, text: "x" }));
  let now = day(30, 9);
  let calls = 0;
  let answer = () => {
    throw new Error("gateway 402");
  };
  const make = () => host.createIdeas({ file, log: async () => entries, write: async () => (calls++, answer()), now: () => now });
  assert.deepEqual(await make().refresh(), { at: 0, list: [] }, "an error is not thrown to the page");
  assert.equal(calls, 1);
  now += 10 * 60_000;
  await make().refresh();
  assert.equal(calls, 1, "within 30 minutes, also after a restart: not asked again");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).failedAt, day(30, 9));
  answer = () => "回答被截断了 [{";
  now = day(30, 9) + host.IDEAS_RETRY_MS;
  await make().refresh();
  assert.equal(calls, 2, "asked again after 30 minutes");
  now += 5 * 60_000;
  await make().refresh();
  assert.equal(calls, 2, "a broken answer counts as a failure too");
  answer = () => '[{"title":"写门店销售周报","sub":"你每周一上午都会写","prompt":"帮我写周报","kind":"write"}]';
  now += host.IDEAS_RETRY_MS;
  const ok = await make().refresh();
  assert.equal(calls, 3);
  assert.equal(ok.list.length, 1);
  assert.equal(JSON.parse(readFileSync(file, "utf8")).failedAt, undefined, "a success clears the failure");
});
