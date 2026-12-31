// node --test scripts/devchat/devchat.test.mjs
// dsh-qiao-devchat (the dev-only 「调试剧本」 model): keyword picking, the per-request state
// machine over the message history, the chunk sequences of every scenario (fake clock, no
// real sleeps), stopping, and that nothing registers without QIAO_DEV_TOOLS=1.
// With QIAO_RT set to a dsh runtime the chunks also go through dsh's own BlockAssembler and
// the adapter extends dsh's own LlmAdapter.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-devchat");
const script = await import(pathToFileURL(join(PLUGIN, "script.js")).href);
const plugin = await import(pathToFileURL(join(PLUGIN, "index.js")).href);
const { DEMO_DIR, DRAFT_LINE, EDITED_LINE, PROVIDER, MODEL, pickScenario, readTurn, planStep, run, pickReadTarget, answerOf, sleep } = script;

// ── helpers ─────────────────────────────────────────────────────────────────

const TOOLS = ["read", "write", "edit", "glob", "grep", "bash", "ask_user_question", "web_search"].map((name) => ({ name, description: name, parameters: { type: "object", properties: {} } }));
const toolsWithout = (...names) => TOOLS.filter((tool) => !names.includes(tool.name));

let seq = 0;
const user = (text, extra = {}) => ({ id: `u${++seq}`, role: "user", content: [{ type: "text", text }], source: { kind: "user" }, ...extra });
const system = () => ({ id: "s", role: "system", content: [{ type: "text", text: "你是一个助手。" }], source: { kind: "system-prompt" } });
const assistant = (calls, text = "") => ({
  id: `a${++seq}`,
  role: "assistant",
  content: [...(text ? [{ type: "text", text }] : []), ...calls.map((call) => ({ type: "tool-call", id: call.id, name: call.name, arguments: JSON.stringify(call.args) }))],
  source: { kind: "model", provider: PROVIDER, model: MODEL },
});
const toolResult = (id, text, isError = false) => ({ id: `t${++seq}`, role: "tool", toolCallId: id, content: [{ type: "text", text }], isError, source: { kind: "tool", callId: id } });

/** A fake clock: records every wait, never really sleeps. */
function fakeClock() {
  const waits = [];
  return { waits, sleep: async (ms) => { waits.push(ms); return true; }, total: () => waits.reduce((a, b) => a + b, 0) };
}
const NOW = () => Date.UTC(2026, 11, 2, 7, 8, 9);

async function collect(options, deps = {}) {
  const clock = deps.clock ?? fakeClock();
  const chunks = [];
  for await (const chunk of run(options, { sleep: clock.sleep, now: NOW, memory: deps.memory, callId: (i) => `call-${i}` })) chunks.push(chunk);
  return { chunks, clock };
}

/** Checks the StreamChunk protocol and assembles the blocks, like dsh's BlockAssembler. */
function assemble(chunks) {
  const open = new Map();
  const blocks = [];
  let usage;
  let finish;
  for (const [i, chunk] of chunks.entries()) {
    assert.equal(finish, undefined, `nothing after finish (chunk ${i}: ${chunk.type})`);
    switch (chunk.type) {
      case "block-start":
        assert.ok(!open.has(chunk.index), "a block starts once");
        open.set(chunk.index, { type: chunk.blockType, text: "", args: "" });
        break;
      case "text-delta":
      case "reasoning-delta": {
        const block = open.get(chunk.index);
        assert.equal(block?.type, chunk.type === "text-delta" ? "text" : "reasoning");
        assert.ok(chunk.text.length > 0);
        block.text += chunk.text;
        break;
      }
      case "tool-call-delta": {
        const block = open.get(chunk.index);
        assert.equal(block?.type, "tool-call");
        block.args += chunk.argumentsDelta;
        block.id = chunk.id;
        block.name = chunk.name;
        break;
      }
      case "block-end": {
        const block = open.get(chunk.index);
        assert.equal(block?.type, chunk.block.type);
        if (block.type === "tool-call") {
          assert.equal(chunk.block.arguments, block.args, "streamed arguments add up to the final ones");
          assert.equal(chunk.block.id, block.id);
          assert.equal(chunk.block.name, block.name);
          JSON.parse(chunk.block.arguments);
        } else {
          assert.equal(chunk.block.text, block.text, "streamed text adds up to the final block");
        }
        open.delete(chunk.index);
        blocks.push(chunk.block);
        break;
      }
      case "usage":
        usage = chunk.usage;
        break;
      case "finish":
        finish = chunk.reason;
        break;
      default:
        assert.fail(`unknown chunk ${chunk.type}`);
    }
  }
  assert.ok(finish, "the stream ends with finish");
  return { blocks, usage, finish, open: [...open.values()] };
}

// ── keywords ────────────────────────────────────────────────────────────────

test("keywords pick the scenario; the first one in the list wins; 快速 is separate", () => {
  assert.deepEqual(pickScenario("你好"), { scenario: "full", fast: false });
  assert.deepEqual(pickScenario("演示一下并行"), { scenario: "parallel", fast: false });
  assert.deepEqual(pickScenario("长文 快速"), { scenario: "long", fast: true });
  assert.equal(pickScenario("出错").scenario, "error");
  assert.equal(pickScenario("额度用完").scenario, "quota");
  assert.equal(pickScenario("网络断了").scenario, "network");
  assert.equal(pickScenario("截断").scenario, "cut");
  assert.equal(pickScenario("帮助").scenario, "help");
  assert.equal(pickScenario("并行时出错").scenario, "error", "出错 comes before 并行");
  assert.equal(pickScenario("帮助：出错是什么").scenario, "help");
  assert.equal(pickScenario(undefined).scenario, "full");
});

// ── the turn ────────────────────────────────────────────────────────────────

test("the turn starts at the last user message with text; injected and empty user messages do not move it", () => {
  const first = user("第一条");
  const anchor = user("出错");
  const messages = [
    system(), first, assistant([], "好的"),
    anchor,
    { id: "x", role: "user", content: [{ type: "text", text: "<memory>注入的上下文</memory>" }], source: { kind: "qiao-kb" } },
    assistant([{ id: "c1", name: "glob", args: { pattern: "*.md" } }]),
    toolResult("c1", "README.md"),
    { id: "y", role: "user", content: [], source: { kind: "user" } },
  ];
  const turn = readTurn(messages);
  assert.equal(turn.anchor, anchor);
  assert.equal(turn.text, "出错");
  assert.equal(turn.steps, 1);
  assert.deepEqual(turn.calls.map((call) => call.name), ["glob"]);
  assert.equal(turn.results.get("c1").text, "README.md");
  assert.equal(turn.continued, true, "the empty user message is 继续生成");
  assert.equal(turn.earlier, true);
  assert.equal(readTurn([]).anchor, null);
});

test("glob's result: README first, then the shallowest file; node_modules and .git are skipped", () => {
  assert.equal(pickReadTarget("/w/node_modules/x/README.md\n/w/docs/guide.md\n/w/README.md\n/w/a/b/README.md"), "/w/README.md");
  assert.equal(pickReadTarget("docs/deep/guide.md\nCHANGELOG.md"), "CHANGELOG.md");
  assert.equal(pickReadTarget("No files found"), null);
  assert.equal(pickReadTarget(".git/HEAD.md\n"), null);
  assert.equal(pickReadTarget(undefined), null);
});

// ── the full flow, step by step ─────────────────────────────────────────────

/** Plays the full flow: each step's calls get a result, like dsh would. */
function playFull(tools, results = {}) {
  const messages = [system(), user("你好，演示一下")];
  const steps = [];
  for (let i = 0; i < 20; i++) {
    const step = planStep({ messages, tools }, { now: NOW, memory: new Set() });
    steps.push(step);
    if (step.calls.length === 0) break;
    const calls = step.calls.map((call, n) => ({ ...call, id: `c${i}-${n}` }));
    messages.push(assistant(calls, step.text));
    for (const call of calls) messages.push(toolResult(call.id, results[call.name] ?? "ok", results[`${call.name}:error`] === true));
  }
  return steps;
}

test("full flow: glob → read (glob's README) → grep (in that file) → bash → write → edit (same file) → ask → rich answer", () => {
  const steps = playFull(TOOLS, {
    glob: "/w/docs/a.md\n/w/README.md",
    ask_user_question: JSON.stringify({ answers: [{ id: "ending", selected: ["完整总结（推荐）"] }] }),
  });
  const names = steps.map((step) => step.calls.map((call) => call.name).join("+") || "answer");
  assert.deepEqual(names, ["glob", "read", "grep", "bash", "write", "edit", "ask_user_question", "answer"]);
  assert.ok(steps.slice(0, -1).every((step) => step.finish === "tool-calls"));
  assert.equal(steps.at(-1).finish, "stop");

  const [glob, read, grep, bash, write, edit, ask, answer] = steps;
  // Step 1 carries the three-paragraph plan.
  assert.equal(glob.reasoning.split("\n\n").length, 3);
  assert.match(glob.text, /^好的，我来完整演示一遍。/);
  assert.deepEqual(glob.calls[0].args, { pattern: "*.md" });
  assert.equal(read.calls[0].args.file_path, "/w/README.md");
  assert.equal(read.text, "", "read and grep follow glob without words: dsh groups the three calls (「执行工具 3 次」)");
  assert.equal(grep.text, "");
  assert.ok(bash.text.length > 0, "the command step speaks again, so a new group starts");
  assert.deepEqual(grep.calls[0].args, { pattern: "^#{1,3} ", path: "/w/README.md" });
  assert.match(bash.calls[0].args.command, /^echo .* && ls$/);
  assert.ok(bash.calls[0].args.description);
  const file = write.calls[0].args.file_path;
  assert.ok(file.startsWith(`${DEMO_DIR}/demo-`) && file.endsWith(".md"), file);
  assert.equal(write.calls[0].args.content.split(DRAFT_LINE).length, 2, "the edited line occurs exactly once");
  assert.deepEqual(edit.calls[0].args, { file_path: file, old_string: DRAFT_LINE, new_string: EDITED_LINE });
  const question = ask.calls[0].args.questions[0];
  assert.equal(question.multi_select, false);
  assert.ok(question.options.length >= 2 && question.options.length <= 3);
  // The final answer: heading, bullets, numbered list, table, ts and diff fences, inline code, link, bold.
  for (const pattern of [/^## /m, /^- /m, /^1\. /m, /^\| --- \|/m, /^```ts$/m, /^```diff$/m, /`[^`\n]+`/, /\[[^\]]+\]\(https:\/\/[^)]+\)/, /\*\*[^*]+\*\*/]) {
    assert.match(answer.text, pattern);
  }
  assert.match(answer.text, /你选了「完整总结（推荐）」/);
  assert.ok(answer.text.includes(file));
});

test("full flow skips the tools dsh does not offer; edit needs the write before it", () => {
  const names = (tools) => playFull(tools).map((step) => step.calls.map((call) => call.name).join("+") || "answer");
  assert.deepEqual(names(toolsWithout("bash", "write")), ["glob", "read", "grep", "ask_user_question", "answer"]);
  assert.deepEqual(names(toolsWithout("glob")), ["read", "grep", "bash", "write", "edit", "ask_user_question", "answer"]);
  assert.deepEqual(names([]), ["answer"]);
  // Without glob, read falls back to README.md.
  assert.equal(playFull(toolsWithout("glob"))[0].calls[0].args.file_path, "README.md");
});

test("full flow goes on when a call fails or is denied (each tool is called once)", () => {
  const steps = playFull(TOOLS, { "bash:error": true, bash: "用户拒绝了这条命令", "glob:error": true, glob: "boom" });
  assert.deepEqual(steps.map((step) => step.calls[0]?.name ?? "answer"), ["glob", "read", "grep", "bash", "write", "edit", "ask_user_question", "answer"]);
  assert.equal(steps[1].calls[0].args.file_path, "README.md", "a failed glob gives no file to read");
  assert.match(steps.at(-1).text, /跑命令（失败）/);
});

test("「简短一句」 ends with one line", () => {
  const steps = playFull(TOOLS, { ask_user_question: JSON.stringify({ answers: [{ id: "ending", selected: ["简短一句"] }] }) });
  assert.equal(steps.at(-1).text, "好的，演示到此结束。");
  assert.equal(answerOf(JSON.stringify({ answers: [{ id: "x", selected: [], custom: " 自己写的 " }] })), "自己写的");
  assert.equal(answerOf("not json"), null);
});

test("a new user message starts the script over", () => {
  const messages = [system(), user("你好"), assistant([{ id: "c", name: "glob", args: {} }]), toolResult("c", "a.md"), user("再来")];
  const step = planStep({ messages, tools: TOOLS }, { now: NOW });
  assert.equal(step.calls[0].name, "glob");
  assert.equal(step.reasoning.split("\n\n").length, 3);
});

// ── chunk sequences ─────────────────────────────────────────────────────────

test("full flow, first step: reasoning, text, one tool call, usage, finish tool-calls", async () => {
  const { chunks, clock } = await collect({ messages: [system(), user("你好")], tools: TOOLS });
  const { blocks, usage, finish } = assemble(chunks);
  assert.deepEqual(blocks.map((block) => block.type), ["reasoning", "text", "tool-call"]);
  assert.equal(blocks[2].name, "glob");
  assert.equal(blocks[2].id, "call-0");
  assert.deepEqual(finish, { kind: "tool-calls" });
  assert.equal(chunks.at(-2).type, "usage", "usage comes right before finish");
  assert.ok(usage.inputTokens > 0 && usage.outputTokens > 0 && usage.reasoningTokens > 0);
  assert.equal(usage.cacheReadTokens, 0, "a first request has nothing cached");
  assert.equal(usage.totalTokens, usage.inputTokens + usage.cacheReadTokens + usage.outputTokens);
  // Text arrives in small pieces at a realistic pace.
  const deltas = chunks.filter((chunk) => chunk.type === "text-delta");
  assert.ok(deltas.every((chunk) => [...chunk.text].length >= 1 && [...chunk.text].length <= 6));
  assert.ok(deltas.length > 5);
  assert.ok(clock.total() > 1000, `about a few seconds in all (${clock.total()} ms)`);
  assert.ok(clock.waits.every((ms) => ms > 0 && ms <= 450));
});

test("later steps count cached input", async () => {
  const messages = [system(), user("你好"), assistant([{ id: "c", name: "glob", args: { pattern: "*.md" } }]), toolResult("c", "README.md")];
  const { usage } = assemble((await collect({ messages, tools: TOOLS })).chunks);
  assert.ok(usage.cacheReadTokens > 0 && usage.inputTokens > 0);
});

test("「并行」: three tool calls in one step, then a summary", async () => {
  const messages = [system(), user("并行")];
  const first = assemble((await collect({ messages, tools: TOOLS })).chunks);
  assert.deepEqual(first.blocks.filter((block) => block.type === "tool-call").map((block) => block.name), ["glob", "grep", "read"]);
  assert.deepEqual(new Set(first.blocks.filter((block) => block.type === "tool-call").map((block) => block.id)).size, 3);
  assert.deepEqual(first.finish, { kind: "tool-calls" });
  const calls = first.blocks.filter((block) => block.type === "tool-call").map((block) => ({ id: block.id, name: block.name, args: JSON.parse(block.arguments) }));
  messages.push(assistant(calls), ...calls.map((call) => toolResult(call.id, "ok", call.name === "read")));
  const second = assemble((await collect({ messages, tools: TOOLS })).chunks);
  assert.deepEqual(second.finish, { kind: "stop" });
  assert.match(second.blocks.at(-1).text, /读文件（失败）/);
});

test("「连续」: one read-only tool per step with no text after the first, six in a row, then a summary (one group 「执行工具 6 次」)", () => {
  assert.deepEqual(pickScenario("连续调用几次工具"), { scenario: "chain", fast: false });
  const messages = [system(), user("连续调用")];
  const steps = [];
  for (let i = 0; i < 12; i++) {
    const step = planStep({ messages, tools: TOOLS }, { now: NOW, memory: new Set() });
    steps.push(step);
    if (step.calls.length === 0) break;
    const calls = step.calls.map((call, n) => ({ ...call, id: `k${i}-${n}` }));
    messages.push(assistant(calls, step.text));
    for (const call of calls) messages.push(toolResult(call.id, "ok"));
  }
  const toolSteps = steps.filter((step) => step.calls.length > 0);
  assert.equal(toolSteps.length, 6);
  assert.deepEqual(toolSteps.map((step) => step.calls.length), [1, 1, 1, 1, 1, 1], "one call per step");
  assert.ok(toolSteps[0].text.length > 0 && toolSteps[0].reasoning, "the first step says what it is doing");
  assert.ok(toolSteps.slice(1).every((step) => step.text === "" && step.reasoning === null), "no words between the calls, so dsh keeps them in one group");
  assert.ok(toolSteps.every((step) => ["glob", "grep", "read"].includes(step.calls[0].name)), "read-only: nothing asks for approval");
  const last = steps.at(-1);
  assert.equal(last.finish, "stop");
  assert.match(last.text, /连着调了 6 次工具/);
});

test("「长文」: about 1,500 characters of markdown, no tools", async () => {
  const { blocks, finish } = assemble((await collect({ messages: [user("来一段长文")], tools: TOOLS })).chunks);
  const text = blocks.find((block) => block.type === "text").text;
  assert.ok(text.length >= 1200 && text.length <= 2000, `${text.length} chars`);
  assert.ok((text.match(/^## /gm) ?? []).length >= 4);
  assert.ok(!blocks.some((block) => block.type === "tool-call"));
  assert.deepEqual(finish, { kind: "stop" });
});

test("「抖动」: markdown that renders wrong half-written (list right after a paragraph, table, open bold/link, fenced code in a list), no tools", async () => {
  const { blocks, finish } = assemble((await collect({ messages: [user("抖动")], tools: TOOLS })).chunks);
  const text = blocks.find((block) => block.type === "text").text;
  assert.match(text, /要点如下：\n- /, "a list right under a paragraph line");
  assert.match(text, /\n\| 写法 .*\n\| --- /, "a table");
  assert.match(text, /\n  ```bash\n/, "a fenced block inside a list");
  assert.match(text, /\*\*.+\*\*/);
  assert.ok(!blocks.some((block) => block.type === "tool-call"));
  assert.deepEqual(finish, { kind: "stop" });
});

test("「帮助」 lists every keyword", async () => {
  const { blocks, finish } = assemble((await collect({ messages: [user("帮助")], tools: TOOLS })).chunks);
  const text = blocks.map((block) => block.text ?? "").join("");
  for (const [word] of script.KEYWORDS) assert.ok(text.includes(word), word);
  assert.ok(text.includes(script.FAST_WORD));
  assert.deepEqual(finish, { kind: "stop" });
});

for (const [word, code, kind] of [["出错", "SERVER", "service"], ["额度", "QUOTA", "quota"], ["网络", "TRANSPORT", "network"]]) {
  test(`「${word}」: some text, then a ${code} failure; generating again ends normally`, async () => {
    const memory = new Set();
    const anchor = user(word);
    const { chunks } = await collect({ messages: [anchor], tools: TOOLS }, { memory });
    const { blocks, finish, usage } = assemble(chunks);
    assert.ok(blocks.some((block) => block.type === "text" && block.text.length > 0), "text streams before the failure");
    assert.equal(finish.kind, "error");
    assert.equal(finish.failure.code, code);
    assert.ok(finish.failure.message.length > 0);
    assert.ok(usage, "usage before the error finish");
    // dsh-qiao-chat's error card classifies by code (and message): check the card kind it would pick.
    assert.equal(classify(finish.failure.code, finish.failure.message), kind);
    // 继续生成 on the same message: the failure is simulated once.
    const again = assemble((await collect({ messages: [anchor], tools: TOOLS }, { memory })).chunks);
    assert.deepEqual(again.finish, { kind: "stop" });
    // Or after dsh's empty retry message (继续生成), without the memory.
    const resumed = assemble((await collect({ messages: [user(word), { id: "e", role: "user", content: [], source: { kind: "retry" } }], tools: TOOLS })).chunks);
    assert.deepEqual(resumed.finish, { kind: "stop" });
  });
}

test("「截断」: stops mid-sentence with max-tokens; the next step finishes the sentence", async () => {
  const messages = [user("截断")];
  const { blocks, finish } = assemble((await collect({ messages, tools: TOOLS })).chunks);
  assert.deepEqual(finish, { kind: "max-tokens" });
  const text = blocks.find((block) => block.type === "text").text;
  assert.doesNotMatch(text, /[。！？]$/, "cut mid-sentence");
  messages.push(assistant([], text));
  const next = assemble((await collect({ messages, tools: TOOLS })).chunks);
  assert.deepEqual(next.finish, { kind: "stop" });
  assert.match(next.blocks.at(-1).text, /^接着刚才的说/);
  // dsh offers no 继续生成 after max-tokens: the user sends 「继续」 and the script picks the sentence up.
  const resumed = assemble((await collect({ messages: [user("截断"), assistant([], text), user("继续")], tools: TOOLS })).chunks);
  assert.match(resumed.blocks.at(-1).text, /^接着刚才的说/);
  // 「继续」 after anything else is an ordinary message (the full flow).
  const plain = planStep({ messages: [user("你好"), assistant([], "好的。"), user("继续")], tools: TOOLS }, { now: NOW });
  assert.equal(plain.calls[0].name, "glob");
});

test("「快速」 paces four times faster", async () => {
  const slow = (await collect({ messages: [user("长文")], tools: TOOLS })).clock.total();
  const fast = (await collect({ messages: [user("长文 快速")], tools: TOOLS })).clock.total();
  assert.ok(Math.abs(slow / fast - 4) < 0.6, `slow ${slow} ms, fast ${fast} ms`);
});

test("auxiliary requests (session title, compaction) answer at once with plain text", async () => {
  const title = await collect({ messages: [user("并行")], purpose: "session-title" });
  assert.equal(title.clock.waits.length, 0);
  const { blocks, finish } = assemble(title.chunks);
  assert.equal(blocks[0].text, "调试剧本 · 并行");
  assert.deepEqual(finish, { kind: "stop" });
  const compaction = assemble((await collect({ messages: [user("x")], purpose: "compaction" })).chunks);
  assert.match(compaction.blocks[0].text, /摘要/);
});

// ── stopping ────────────────────────────────────────────────────────────────

test("the stop button ends the stream at once with an aborted finish", async () => {
  const controller = new AbortController();
  let waited = 0;
  const clock = { sleep: async () => { if (++waited === 12) controller.abort(); return !controller.signal.aborted; } };
  const chunks = [];
  for await (const chunk of run({ messages: [user("长文")], tools: TOOLS, signal: controller.signal }, { sleep: clock.sleep, now: NOW })) chunks.push(chunk);
  const last = chunks.at(-1);
  assert.equal(last.type, "finish");
  assert.equal(last.reason.kind, "aborted");
  assert.equal(last.reason.failure.code, "ABORTED");
  assert.ok(!chunks.some((chunk) => chunk.type === "usage"));
  assert.equal(waited, 12, "no more waits after the stop");
  // Already stopped: nothing but the aborted finish.
  const stopped = new AbortController();
  stopped.abort();
  const early = [];
  for await (const chunk of run({ messages: [user("你好")], tools: TOOLS, signal: stopped.signal }, { sleep: async () => assert.fail("no wait"), now: NOW })) early.push(chunk);
  assert.deepEqual(early.map((chunk) => chunk.type), ["finish"]);
});

test("the real sleep returns as soon as the signal aborts", async () => {
  const controller = new AbortController();
  const began = Date.now();
  setTimeout(() => controller.abort(), 20);
  assert.equal(await sleep(10_000, controller.signal), false);
  assert.ok(Date.now() - began < 1000);
  assert.equal(await sleep(1), true);
});

// ── registration ────────────────────────────────────────────────────────────

function fakeCtx() {
  const registered = [];
  const effects = [];
  const service = { saved: [], saveSelection(next) { this.saved.push(next); return Promise.resolve(); } };
  const ctx = {
    llm: { registerAdapter: (providers, adapter) => { registered.push({ providers, adapter }); return () => {}; } },
    inject: (names, fn) => fn({ agentDefaultModel: service, effect: (fn) => effects.push(fn()) }),
  };
  return { ctx, registered, effects, service };
}

class FakeBase {
  prepareCall() { return "base"; }
}

test("nothing registers without QIAO_DEV_TOOLS=1", async () => {
  for (const env of [{}, { QIAO_DEV_TOOLS: "0" }, { QIAO_DEV_TOOLS: "true" }]) {
    const { ctx, registered } = fakeCtx();
    let loaded = false;
    assert.equal(await plugin.install(ctx, { env, loadLlm: async () => { loaded = true; return {}; } }), false);
    assert.equal(registered.length, 0);
    assert.equal(loaded, false, "dsh-llm is not even loaded");
  }
  assert.equal(plugin.devToolsOn({ QIAO_DEV_TOOLS: "1" }), true);
});

test("with QIAO_DEV_TOOLS=1: qiao-debug/script 「调试剧本」 with a context window, no retries, kept out of the default", async () => {
  const { ctx, registered, effects, service } = fakeCtx();
  const policies = [];
  const llm = { LlmAdapter: FakeBase, resolveRetryPolicy: (config, path) => (policies.push({ config, path }), { mode: "normal", maxRetries: config.maxRetries }) };
  assert.equal(await plugin.install(ctx, { env: { QIAO_DEV_TOOLS: "1" }, loadLlm: async () => llm }), true);
  assert.equal(registered.length, 1);
  const [{ providers, adapter }] = registered;
  assert.deepEqual(providers, ["qiao-debug"]);
  assert.ok(adapter instanceof FakeBase, "extends dsh's LlmAdapter");
  assert.equal(adapter.prepareCall(), "base", "inherits what it does not override");
  assert.deepEqual(adapter.providerInfo("qiao-debug"), { id: "qiao-debug", name: "调试" });
  assert.deepEqual(adapter.providerRetryPolicy("qiao-debug"), { mode: "normal", maxRetries: 0 });
  const models = await adapter.listModels("qiao-debug");
  assert.deepEqual(models.map((model) => [model.provider, model.id, model.name]), [["qiao-debug", "script", "调试剧本"]]);
  const info = await adapter.resolveModel("qiao-debug", "script");
  assert.equal(info.context.contextWindow, 131072);
  await assert.rejects(adapter.resolveModel("qiao-debug", "other"), /only has "script"/);
  const chunks = [];
  for await (const chunk of adapter.stream({ messages: [user("帮助 快速")], purpose: "session-title" })) chunks.push(chunk);
  assert.equal(chunks.at(-1).type, "finish");
  // Picking 调试剧本 is not saved as the default model; other picks are.
  await service.saveSelection({ provider: "qiao-debug", model: "script" });
  await service.saveSelection({ provider: "qiao", model: "flash" });
  assert.deepEqual(service.saved, [{ provider: "qiao", model: "flash" }]);
  effects[0]();
  assert.equal(Object.hasOwn(service, "saveSelection"), true, "the service's own method is put back");
  await service.saveSelection({ provider: "qiao-debug", model: "script" });
  assert.equal(service.saved.length, 2);
});

test("keepOutOfDefault puts a prototype method back by deleting the wrapper", () => {
  class Defaults { saveSelection() { return "saved"; } }
  const target = new Defaults();
  const restore = plugin.keepOutOfDefault(target);
  assert.ok(Object.hasOwn(target, "saveSelection"));
  restore();
  assert.ok(!Object.hasOwn(target, "saveSelection"));
  assert.equal(target.saveSelection(), "saved");
  assert.equal(plugin.keepOutOfDefault({}), undefined);
});

test("qiao.patch.yml: the qiao-devchat row is disabled unless QIAO_DEV_TOOLS=1", () => {
  const patch = readFileSync(join(ROOT, "internal/app/qiao.patch.yml"), "utf8");
  const row = patch.match(/- id: qiao-devchat\n\s+name: '\{\{QIAO_PLUGINS\}\}\/dsh-qiao-devchat\/index\.js'\n\s+disabled: !!js '([^']+)'/);
  assert.ok(row, "the row is there with a disabled expression");
  const disabled = (env) => new Function("process", `return (${row[1]});`)({ env });
  assert.equal(disabled({}), true);
  assert.equal(disabled({ QIAO_DEV_TOOLS: "0" }), true);
  assert.equal(disabled({ QIAO_DEV_TOOLS: "1" }), false);
});

// ── against the real dsh runtime (QIAO_RT) ──────────────────────────────────

const RT = process.env.QIAO_RT;
const dshLlm = RT && existsSync(join(RT, "node_modules/@deepseek-ai/dsh-llm/package.json"))
  ? await import(pathToFileURL(join(RT, "node_modules/@deepseek-ai/dsh-llm/lib/index.js")).href)
  : null;

test("dsh's BlockAssembler and LlmAdapter accept the script (QIAO_RT)", { skip: dshLlm === null && "set QIAO_RT to a dsh runtime" }, async () => {
  const { BlockAssembler, LlmAdapter, resolveRetryPolicy } = dshLlm;
  const Adapter = plugin.createAdapterClass(LlmAdapter, { resolveRetryPolicy, sleep: async () => true, now: NOW });
  const adapter = new Adapter();
  assert.ok(adapter instanceof LlmAdapter);
  assert.equal(adapter.providerRetryPolicy("qiao-debug").maxRetries, 0);
  const prepared = await adapter.prepareCall("qiao-debug", "script");
  assert.equal(prepared.model.context.contextWindow, 131072);
  for (const [text, kind, blocks] of [["你好", "tool-calls", ["reasoning", "text", "tool-call"]], ["并行", "tool-calls", ["reasoning", "text", "tool-call", "tool-call", "tool-call"]], ["截断", "max-tokens", ["reasoning", "text"]], ["出错", "error", ["reasoning", "text"]]]) {
    const assembler = new BlockAssembler();
    for await (const chunk of run({ messages: [user(text)], tools: TOOLS }, { sleep: async () => true, now: NOW })) assembler.push(chunk);
    assert.equal(assembler.finish.kind, kind, text);
    assert.deepEqual(assembler.blocks().map((block) => block.type), blocks, text);
    assert.ok(assembler.usage.outputTokens > 0);
  }
});

// dsh-qiao-chat's classify, read from its client.js so the check follows the card.
function classify(code, message) {
  const source = readFileSync(join(ROOT, "internal/app/plugins/dsh-qiao-chat/client.js"), "utf8");
  const body = source.match(/function classify\(code, message\) \{([\s\S]*?)\n\t\t\}/);
  assert.ok(body, "dsh-qiao-chat still has classify(code, message)");
  return new Function("code", "message", body[1])(code, message);
}

// ── Bot mode (bot.js) ───────────────────────────────────────────────────────

const BOT_TOOLS = ["read", "write", "glob", "grep", "present", "list_bots", "message_bot", "ask_user", "show_view", "wait_for_user", "remember", "request_secret"]
  .map((name) => ({ name, description: name, parameters: { type: "object", properties: {} } }));
const relay = (header, body) => user(`${header}\n${body}`, { source: { kind: "bot", form: "relay", role: "request", exchangeId: `x${seq}`, senderName: "x" } });
const botPlan = (messages, tools = BOT_TOOLS) => planStep({ messages, tools }, { now: NOW, memory: new Set() });
const ROSTER = [
  "Bots:",
  "- 小巧 (助理, model qiao/flash, Main Bot, you)",
  "- 若溪 (调研, model qiao/flash)",
  "  now: idle",
  "- 阿调 (model qiao-debug/script)",
  "  now: idle",
  "",
  "Group chats:",
  '- "周会" — members: 小巧 (admin) (you), 若溪; plain messages go to the admin first',
].join("\n");

test("bot: the default run goes glob → read → write → present → ask_user, and the answer closes it", () => {
  let p = botPlan([system(), user("你好")]);
  assert.equal(p.scenario, "full");
  assert.deepEqual(p.calls.map((call) => call.name), ["glob"]);
  assert.ok(p.reasoning);
  const anchor = user("你好");
  const history = [system(), anchor];
  const names = [];
  for (let i = 0; i < 6; i++) {
    p = botPlan(history);
    if (p.calls.length === 0) break;
    const call = { ...p.calls[0], id: `c${i}` };
    names.push(call.name);
    history.push(assistant([call], p.text), toolResult(call.id, call.name === "glob" ? "README.md\ndocs/a.md" : "ok"));
  }
  assert.deepEqual(names, ["glob", "read", "write", "present", "ask_user"]);
  const write = history.find((m) => m.role === "assistant" && m.content.some((b) => b.name === "write"));
  assert.match(JSON.parse(write.content.find((b) => b.name === "write").arguments).file_path, new RegExp(`^${DEMO_DIR}/bot-demo-`));
  // dsh's present takes files: [{ path, description? }]; a bare string fails its schema and no file card shows.
  const present = JSON.parse(history.find((m) => m.role === "assistant" && m.content.some((b) => b.name === "present")).content.find((b) => b.name === "present").arguments);
  assert.deepEqual(present.files, [{ path: JSON.parse(write.content.find((b) => b.name === "write").arguments).file_path }]);
  const reply = user(JSON.stringify({ kind: "answer_to_pending_question", tool: "ask_user", callId: "c4", questions: [{ question: "演示快结束了：最后的回答想看哪种样子？" }], answers: [{ selected: ["简短一句"] }] }), { source: { kind: "user-question-reply", callId: "c4" } });
  p = botPlan([...history, reply]);
  assert.equal(p.scenario, "answer");
  assert.equal(p.text, "好的，演示到此结束。");
  assert.equal(p.finish, "stop");
});

test("bot: 派活 lists the team, hands work to a debug teammate, and the reply closes it", () => {
  const anchor = user("派活");
  let p = botPlan([anchor]);
  assert.deepEqual(p.calls.map((call) => call.name), ["list_bots"]);
  const history = [anchor, assistant([{ id: "l", name: "list_bots", args: {} }]), toolResult("l", ROSTER)];
  p = botPlan(history);
  assert.equal(p.calls[0].name, "message_bot");
  assert.equal(p.calls[0].args.to, "阿调", "a teammate on the debug model first");
  history.push(assistant([{ id: "m", ...p.calls[0] }]), toolResult("m", "Sent"));
  p = botPlan(history);
  assert.equal(p.calls.length, 0);
  assert.match(p.text, /阿调/);
  p = botPlan([...history, relay("[Reply from 阿调]", "看了 README.md")]);
  assert.equal(p.scenario, "report");
  assert.match(p.text, /阿调 交回来了/);
  assert.match(p.text, /> 看了 README.md/);
});

test("bot: work from another Bot is done with two read-only calls and answered; its text has no keyword", () => {
  const anchor = relay("[Message from 小巧]", "调试剧本派来的一件小活：看看你工作文件夹里有哪些 Markdown 文件，挑一个读一读，回我一句话。");
  let p = botPlan([anchor]);
  assert.equal(p.scenario, "request");
  assert.deepEqual(p.calls.map((c) => c.name), ["glob"]);
  const history = [anchor, assistant([{ id: "g", name: "glob", args: {} }]), toolResult("g", "README.md\nb.md")];
  p = botPlan(history);
  assert.equal(p.calls[0].name, "read");
  assert.equal(p.calls[0].args.file_path, "README.md");
  history.push(assistant([{ id: "r", ...p.calls[0] }]), toolResult("r", "# hi"));
  p = botPlan(history);
  assert.match(p.text, /小巧 交来的活做完了：工作文件夹里有 2 个 Markdown 文件/);
});

test("bot: a message from You keeps its keywords; host notes and turn notes are not anchors", () => {
  assert.equal(botPlan([relay("[Message from You · the user sees your reply here]", "长文")]).scenario, "long");
  const note = user("[Qiao] rules", { source: { kind: "qiao-turn-note" } });
  assert.equal(botPlan([user("视图"), note]).scenario, "view");
  assert.equal(botPlan([relay("[Qiao · nothing is at work on this request any more]", "")]).scenario, "note");
});

test("bot: group chat — the user's last line picks the scenario; 点名 calls another member without a keyword", () => {
  const head = '[Group chat "周会" · new message]';
  const anchor = relay(head, "若溪: 早\nYou: 点名");
  let p = botPlan([anchor]);
  assert.equal(p.scenario, "mention");
  const history = [anchor, assistant([{ id: "l", name: "list_bots", args: {} }]), toolResult("l", ROSTER)];
  p = botPlan(history);
  assert.equal(p.calls.length, 0);
  assert.match(p.text, /^@若溪 /);
  for (const [word] of [["派活"], ["点名"], ["出错"], ["视图"]]) assert.ok(!p.text.slice(4).includes(word) || word === "点名");
  // The called member, also on the debug model, answers without calling back.
  const called = botPlan([relay(head, `小巧: ${p.text}`)]);
  assert.equal(called.scenario, "group-bot");
  assert.ok(!called.text.includes("@"));
  // A shared scenario in a group reads the user's words, not the header.
  assert.equal(botPlan([relay(head, "You: 长文 快速")]).fast, true);
});

test("bot: cards — 视图, 提问, 等待, 文件, 记忆, 密钥", () => {
  assert.equal(botPlan([user("视图")]).calls[0].name, "show_view");
  const form = botPlan([user("表单")]).calls[0];
  assert.equal(form.name, "show_view");
  assert.ok(form.args.view.children.some((node) => node.type === "choice") && form.args.view.children.some((node) => node.type === "submit"));
  const ask = botPlan([user("提问")]).calls[0];
  assert.equal(ask.name, "ask_user");
  assert.equal(ask.args.multiSelect, true);
  assert.equal(botPlan([user("等待")]).calls[0].name, "wait_for_user");
  const files = botPlan([user("文件")]);
  assert.deepEqual(files.calls.map((c) => c.name), ["write", "write"]);
  const wrote = [assistant(files.calls.map((call, i) => ({ id: `w${i}`, ...call }))), toolResult("w0", "ok"), toolResult("w1", "ok")];
  const present = botPlan([user("文件"), ...wrote]).calls[0];
  assert.equal(present.name, "present");
  assert.deepEqual(present.args.files, files.calls.map((call) => ({ path: call.args.file_path })));
  assert.equal(botPlan([user("记忆")]).calls[0].args.scope, "own");
  assert.equal(botPlan([user("密钥")]).calls[0].name, "request_secret");
  const view = user(JSON.stringify({ kind: "answer_to_pending_view", tool: "show_view", views: [{ title: "调试剧本 · 视图卡" }], answers: [{ action: "submit", values: { selected: ["看起来不错"] } }] }), { source: { kind: "user-question-reply" } });
  assert.match(botPlan([view]).text, /看起来不错/);
});

test("bot: 截断 then Qiao's cut-off retry goes on; error scenarios reuse Agent mode", async () => {
  const cut = botPlan([user("截断")]);
  assert.equal(cut.finish, "max-tokens");
  const retry = relay("[Your last reply was cut off at the output limit]", "");
  assert.equal(botPlan([user("截断"), assistant([], cut.text), retry]).finish, "stop");
  const err = botPlan([user("出错")]);
  assert.equal(typeof err.finish, "object");
  const { blocks, finish } = assemble((await collect({ messages: [user("派活")], tools: BOT_TOOLS })).chunks);
  assert.equal(finish.kind, "tool-calls");
  assert.equal(blocks.at(-1).name, "list_bots");
});

test("Bot 会话里「抖动」走 Agent 模式的剧本", () => {
  assert.equal(botPlan([relay("[Message from You · the user sees your reply here]", "抖动")]).scenario, "jitter");
});

// 浏览器 scenarios: dsh-qiao-devmenu's test pages (lib/browser-fixtures.js).
const BROWSER_TOOLS = [...BOT_TOOLS, ...["browser_tab_open", "browser_tab_observe", "browser_tab_act", "browser_tab_credential"].map((name) => ({ name, description: name, parameters: { type: "object", properties: {} } }))];
const browserRun = (text, answers) => {
  const history = [user(text)];
  const calls = [];
  for (let i = 0; i < 8; i++) {
    const p = botPlan(history, BROWSER_TOOLS);
    if (p.calls.length === 0) return { calls, text: p.text, scenario: p.scenario };
    const call = { ...p.calls[0], id: `b${i}` };
    calls.push(call);
    history.push(assistant([call], p.text), toolResult(call.id, answers(call, calls) ?? "ok"));
  }
  throw new Error("did not finish");
};

test("bot: 浏览器 — 登录框 opens the same-site page and asks by hand only when Qiao did not pop the card", () => {
  const run = browserRun("登录框", () => "ok");
  assert.equal(run.scenario, "login-frame");
  assert.deepEqual(run.calls.map((c) => c.name), ["browser_tab_open", "browser_tab_credential"]);
  assert.match(run.calls[0].args.url, /^http:\/\/127\.0\.0\.1:\d+\/__qiao_dev\/browser\/login$/);
  assert.equal(run.calls[1].args.kind, "password");
  // 查登录框 is its own scenario, not 登录框.
  assert.equal(botPlan([user("查登录框")], BROWSER_TOOLS).calls[0].name, "browser_tab_observe");
});

test("bot: 浏览器 — 别站登录 opens the page on localhost and says whether the framed form was mentioned", () => {
  const clean = browserRun("别站登录", (call) => (call.name === "browser_tab_observe" ? "url: http://localhost:5190/__qiao_dev/browser/other\niframe (跨域，文字读不到…) http://127.0.0.1:5191/x" : "ok"));
  assert.match(clean.calls[0].args.url, /^http:\/\/localhost:\d+\/__qiao_dev\/browser\/other$/);
  assert.match(clean.text, /^✓/);
  const leak = browserRun("别站登录", (call) => (call.name === "browser_tab_observe" ? "🔑 登录框在内嵌的 127.0.0.1 页面里" : "ok"));
  assert.match(leak.text, /^✗/);
});

test("bot: 浏览器 — 分格 / 逐格 open the code page and ask for a code; 上传必选 uploads, picks, uploads again", () => {
  const boxes = browserRun("分格", () => "ok");
  assert.match(boxes.calls[0].args.url, /otp\?advance=1$/);
  assert.equal(boxes.calls[1].args.kind, "code");
  assert.match(browserRun("逐格", () => "ok").calls[0].args.url, /otp\?advance=0$/);
  const up = browserRun("上传必选", (call, calls) => (call.args?.action === "upload" && calls.filter((c) => c.args?.action === "upload").length === 1 ? "点了，但页面没有打开选文件。点完页面上出现了：「请先选择使用场景」。" : "ok"));
  assert.deepEqual(up.calls.map((c) => c.args?.action ?? c.name), ["write", "browser_tab_open", "upload", "click", "upload"]);
  assert.equal(up.calls[2].args.files[0], up.calls[0].args.file_path);
  assert.match(up.text, /✓ 第一次的报错带上了页面的提示/);
  assert.match(up.text, /✓ 选好再传，传上去了/);
});

test("bot: 浏览器 — a card the tool could not put up is reported as a failure, not as 卡在上面", () => {
  const run = browserRun("登录框", (call) => (call.name === "browser_tab_credential" ? "There is no account or password box on this page." : "ok"));
  assert.match(run.text, /^✗ 手动要卡也没成/);
  assert.match(run.text, /There is no account/);
  const otp = browserRun("分格", (call) => (call.name === "browser_tab_credential" ? "There is no box for a code on this page." : "ok"));
  assert.match(otp.text, /^✗/);
});

test("bot: 浏览器 — a card the shell could not show is a failure too", () => {
  const run = browserRun("登录框", (call) => (call.name === "browser_tab_credential" ? "The card could not be shown: json: cannot unmarshal number. Use browser_tab_handoff instead." : "ok"));
  assert.match(run.text, /^✗ 手动要卡也没成/);
});
