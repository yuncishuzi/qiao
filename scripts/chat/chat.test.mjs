// node --test scripts/chat/chat.test.mjs
// dsh-qiao-chat (Qiao's Agent conversation page; spec knowledge-base 2026-12-02-qiao-agent-chat-design.md):
// that apply registers every entry under dsh's slot names / priorities / keys and unloading releases them all,
// that the approval and question cards answer through dsh's carriers with dsh's exact values and shape,
// how errors are sorted and worded, what each tool's activity row says (from its arguments and result),
// that user bubbles go through dsh's user.content factory, and the thinking / code-fence layers.
// The browser half is one ModuleLoader factory, loaded with a stub loader and a tiny hook runtime;
// nothing here touches the DOM.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-chat");
const host = await import(join(PLUGIN, "index.js"));

// ── a hook runtime just big enough to render one component again and again ──
function hooks() {
  let slots = [];
  let cursor = 0;
  const effects = [];
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children: children.flat() } }),
    Fragment: "Fragment",
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (value) => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useMemo(fn) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = fn();
      return slots[i];
    },
    useEffect(fn) {
      effects.push(fn);
    },
    useLayoutEffect(fn) {
      effects.push(fn);
    },
    useSyncExternalStore: (_subscribe, get) => get(),
  };
  return {
    react,
    effects,
    render(component, props) {
      cursor = 0;
      return component(props);
    },
    reset() {
      slots = [];
    },
  };
}

// ui.skin 用真的（dsh-qiao-ui 产物里的 createSkin + components.css）：外观名、选项写错会在加载时抛错，这里能测出来。
const SKIN = (() => {
  let ex;
  const loader = { __ModuleLoader__: { load: ({ factory }) => { ex = factory((name) => (name === "react" ? { createContext: () => ({}), forwardRef: (f) => f, memo: (f) => f } : {})); } } };
  new Function("window", "document", readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-ui/client.js"), "utf8"))(loader, undefined);
  return ex.skin;
})();
const UI = new Proxy({ skin: SKIN, Icons: new Proxy({}, { get: (_, name) => `Icon.${String(name)}` }) }, { get: (target, name) => (name in target ? target[name] : `ui.${String(name)}`) });

function loadClient(runtime = hooks()) {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? runtime.react : name === "dsh-qiao-ui" ? UI : {})); } } };
  const document = { querySelector: () => null, createElement: () => ({ dataset: {} }), head: { appendChild() {} } };
  new Function("window", "document", readFileSync(join(PLUGIN, "client.js"), "utf8"))(window, document);
  return exported;
}

/** Walks a rendered tree (plain objects from createElement, function components not expanded). */
function* walk(node) {
  if (node === null || node === undefined || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) yield* walk(child);
    return;
  }
  if (!("type" in node) || typeof node.props !== "object") return;
  yield node;
  for (const value of Object.values(node.props)) if (value !== null && typeof value === "object") yield* walk(value);
}
const textOf = (node) => [...walk(node)].flatMap((n) => n.props.children ?? []).filter((c) => typeof c === "string").join("");
const button = (tree, label) => [...walk(tree)].find((n) => n.type === "ui.Button" && (n.props.children ?? []).includes(label));

const t = (key, params) => (params ? `${key}${JSON.stringify(params)}` : key);
const settle = () => new Promise((resolve) => setImmediate(resolve));

// ── node half ──────────────────────────────────────────────────────────────

test("the node half is empty (no switch, no route since 2026-12-02)", () => {
  assert.equal(host.name, "qiao-chat");
  assert.equal(host.inject, undefined);
  assert.equal(host.apply({}), undefined);
});

// ── registrations: on at apply, released on unload ─────────────────────────

function fakeCtx() {
  const live = new Map();
  let next = 0;
  const teardowns = [];
  const ctx = {
    locale: { register: () => () => {}, bind: () => t, resolveText: (text) => text.zh ?? text.en },
    slots: {
      inject(_name, callback) {
        const dispose = callback();
        return () => dispose();
      },
      register(spec, component) {
        const id = next++;
        live.set(id, { spec, component });
        return () => live.delete(id);
      },
    },
    effect(fn) {
      teardowns.push(fn());
    },
  };
  const entries = () => [...live.values()].map((entry) => entry.spec);
  return { ctx, live, entries, unload: () => teardowns.forEach((teardown) => typeof teardown === "function" && teardown()) };
}

function applied() {
  const client = loadClient();
  const fake = fakeCtx();
  client.apply(fake.ctx);
  return { client, ...fake };
}

const TOOLVIEWS = ["read", "read_image", "grep", "glob", "edit", "write", "apply_patch", "bash", "pwsh", "web_search", "web_fetch", "subagent", "subagent_fork"];

test("apply registers everything at once with dsh's names, priorities and keys; no Settings row", () => {
  const { entries, client } = applied();
  const specs = entries();
  assert.deepEqual(specs.map((spec) => [spec.name, spec.priority ?? null, spec.key ?? spec.id ?? null, spec.order ?? null]), [
    ["conversation.composer", -2, null, null],
    ["conversation.composer", -2, null, null],
    ["conversation.input.dock", null, "qiao-chat-error", -5],
    ["conversation.input.right", null, "qiao-chat-continue", 100],
    ["conversation.chat.node", -1, "turn-error", null],
    ["conversation.chat.node", -1, "turn-max-tokens", null],
    ...TOOLVIEWS.map((key) => ["tool.call.toolview", -1, key, null]),
    ...Object.keys(client.__test.NAMED_TOOLS).map((key) => ["tool.call.toolview", -1, key, null]),
    ["conversation.chat.node", -1, "user", null],
    ["conversation.chat.node", -1, "steering", null],
    ["conversation.chat.reasoning.body", 50, null, null],
    ["conversation.chat.markdown.fence", null, "qiao-code", null],
    ["conversation.chat.markdown.fence", null, "qiao-code-diff", -10],
  ]);
  assert.ok(specs.slice(0, 2).every((spec) => typeof spec.select === "function"));
  assert.ok(specs.every((spec) => spec.children === undefined), "declares no child slots (a second declaration would throw)");
  assert.ok(!specs.some((spec) => spec.name === "settings.general.item"), "no preview switch any more");
});

test("unloading the plugin releases every registration", () => {
  const { entries, unload } = applied();
  assert.equal(entries().length, 6 + TOOLVIEWS.length + Object.keys(loadClient().__test.NAMED_TOOLS).length + 5);
  unload();
  assert.equal(entries().length, 0);
});

// ── chain selects ──────────────────────────────────────────────────────────

test("the chain selects take dsh's tool approvals and plain questions only", () => {
  const { selectApproval, selectQuestion } = loadClient().__test;
  const answer = () => Promise.resolve();
  const approval = Object.assign(Object.create({ answer }), { kind: "approval" });
  assert.equal(selectApproval({ pendingInteraction: approval }), approval, "answer lives on the prototype");
  assert.equal(selectApproval({ pendingInteraction: { kind: "approval" } }), null);
  assert.equal(selectApproval({ pendingInteraction: { kind: "paid", answer } }), null);
  assert.equal(selectApproval({ pendingInteraction: undefined }), null);
  const question = { kind: "question", answer, getSnapshot: () => ({}), review: undefined };
  assert.equal(selectQuestion({ pendingInteraction: question }), question);
  assert.equal(selectQuestion({ pendingInteraction: { ...question, kind: "plan-review" } }), null, "plan reviews stay dsh's");
  assert.equal(selectQuestion({ pendingInteraction: { ...question, review: [] } }), null, "read-only review cards stay dsh's");
  assert.equal(selectApproval({ pendingInteraction: question }), null);
});

// ── approval card ─────────────────────────────────────────────────────────

function approvalCarrier(extra = {}) {
  const answers = [];
  return {
    answers,
    matched: { kind: "approval", key: "approval:1", toolName: "bash", callId: "call_1", reason: "needs network", displayReason: undefined, answerable: true, answer: async (value) => { answers.push(value); }, ...extra },
  };
}
const CHAT = { nodes: new Map([["n1", { kind: "tool-call", data: { root: { callId: "call_1", phase: "start", name: "bash", argsRaw: JSON.stringify({ command: "rm -rf /tmp/x" }) } } }]]) };

test("approval card: the reason, the command by callId, and dsh's two answers", async () => {
  for (const [label, expected] of [["approval.allowOnce", "allowed-once"], ["approval.reject", "rejected"]]) {
    const runtime = hooks();
    const client = loadClient(runtime);
    const Card = client.__test.createApprovalCard({ t, resolveText: (text) => text.zh });
    const { matched, answers } = approvalCarrier();
    const outer = runtime.render(Card, { matched, useChat: (select) => select(CHAT) });
    const tree = runtime.render(outer.type, outer.props);
    assert.match(textOf(tree), /needs network/);
    const code = [...walk(tree)].find((n) => n.type === "ui.CodeBlock");
    assert.equal(code.props.code, "rm -rf /tmp/x");
    const labels = [...walk(tree)].filter((n) => n.type === "ui.Button").map((n) => n.props.children[0]);
    assert.deepEqual(labels, ["approval.reject", "approval.allowOnce"], "same options as dsh's tool approval card");
    button(tree, label).props.onClick();
    button(tree, label).props.onClick();
    await settle();
    assert.deepEqual(answers, [expected], "one answer, through the carrier");
  }
});

test("approval card: Enter allows, Esc rejects, not while typing in IME", async () => {
  const runtime = hooks();
  const Card = loadClient(runtime).__test.createApprovalCard({ t, resolveText: (text) => text.zh });
  const key = (k, extra = {}) => ({ key: k, target: { closest: () => null }, preventDefault() {}, stopPropagation() {}, nativeEvent: {}, ...extra });
  {
    const { matched, answers } = approvalCarrier();
    const outer = runtime.render(Card, { matched, useChat: (select) => select(CHAT) });
    const tree = runtime.render(outer.type, outer.props);
    tree.props.onKeyDown(key("Enter", { nativeEvent: { isComposing: true } }));
    await settle();
    assert.deepEqual(answers, []);
    tree.props.onKeyDown(key("Escape"));
    await settle();
    assert.deepEqual(answers, ["rejected"]);
  }
  {
    runtime.reset();
    const { matched, answers } = approvalCarrier({ key: "approval:2", reason: undefined, displayReason: { en: "x", zh: "要联网" } });
    const outer = runtime.render(Card, { matched, useChat: () => undefined });
    const tree = runtime.render(outer.type, outer.props);
    assert.match(textOf(tree), /要联网/, "displayReason in the UI language");
    tree.props.onKeyDown(key("Enter"));
    await settle();
    assert.deepEqual(answers, ["allowed-once"]);
  }
  {
    runtime.reset();
    const { matched, answers } = approvalCarrier({ key: "approval:3", answerable: false });
    const outer = runtime.render(Card, { matched });
    const tree = runtime.render(outer.type, outer.props);
    button(tree, "approval.allowOnce").props.onClick();
    await settle();
    assert.deepEqual(answers, [], "a settled request takes no answer");
  }
});

test("approval command: shell command, terminal_send text, nothing for other calls", () => {
  const { commandOf } = loadClient().__test;
  assert.equal(commandOf({ name: "bash", argsRaw: '{"command":"ls"}' }), "ls");
  assert.equal(commandOf({ name: "terminal_send", argsRaw: '{"text":"q"}' }), "q");
  assert.equal(commandOf({ name: "edit", argsRaw: '{"file_path":"a"}' }), undefined);
  assert.equal(commandOf({ name: "bash", argsRaw: "{" }), undefined);
});

// ── question card ─────────────────────────────────────────────────────────

test("answer shape is dsh's: skipped, single, multi, custom", () => {
  const { answerOf } = loadClient().__test;
  const questions = [{ id: "a" }, { id: "b", multiSelect: true }, { id: "c" }, { id: "d", multiSelect: true }, { id: "e" }];
  const drafts = [
    { selected: ["x"], custom: "", skipped: false },
    { selected: ["p", "q"], custom: " more ", skipped: false },
    { selected: [], custom: " mine ", skipped: false },
    { selected: [], custom: "", skipped: true },
    { selected: ["y"], custom: "", skipped: false },
  ];
  assert.deepEqual(answerOf(questions, drafts), { answers: [
    { id: "a", selected: ["x"] },
    { id: "b", selected: ["p", "q"], custom: "more" },
    { id: "c", selected: [], custom: "mine" },
    { id: "d", selected: [] },
    { id: "e", selected: ["y"] },
  ] });
});

test("recommended suffix: shown without it, still submitted with it, preselected like dsh", () => {
  const { parseRecommended, recommendedOptions, chooseDraft } = loadClient().__test;
  assert.deepEqual(parseRecommended("项目组（推荐）"), { label: "项目组", recommended: true });
  assert.deepEqual(parseRecommended("A (Recommended)"), { label: "A", recommended: true });
  assert.deepEqual(recommendedOptions({ options: [{ label: "A（推荐）" }, { label: "B" }] }), ["A（推荐）"]);
  assert.deepEqual(recommendedOptions({ options: [{ label: "A" }, { label: "B（推荐）" }] }), [], "single: only a recommended first option");
  assert.deepEqual(recommendedOptions({ multiSelect: true, options: [{ label: "A（推荐）" }, { label: "B（推荐）" }, { label: "C" }] }), ["A（推荐）", "B（推荐）"]);
  assert.deepEqual(chooseDraft({}, { selected: ["a"], custom: "x", skipped: false }, "b"), { selected: ["b"], custom: "", skipped: false });
  assert.deepEqual(chooseDraft({ multiSelect: true }, { selected: ["a"], custom: "x", skipped: false }, "a"), { selected: [], custom: "x", skipped: false });
});

function questionCarrier(questions, snapshot = { state: "open", waitState: "counting", countdown: undefined, channel: "waterfall", closed: false }) {
  const calls = [];
  const pending = {
    kind: "question", key: `question:s:${Math.random()}`, questions, dismissal: "hide",
    subscribe: () => () => {}, getSnapshot: () => snapshot,
    answer: async (value) => { calls.push(["answer", value]); },
    dismiss: async () => { calls.push(["dismiss"]); },
    takeTime: () => calls.push(["takeTime"]), engage: () => calls.push(["engage"]),
    holdFocus: () => {}, releaseFocus: () => {},
  };
  return { pending, calls };
}
function renderQuestion(runtime, Card, pending) {
  const outer = runtime.render(Card, { matched: pending });
  return () => runtime.render(outer.type, outer.props);
}
const radio = (tree) => [...walk(tree)].find((n) => n.type === "ui.RadioCards");

test("question card: single choice moves on, multi choice keeps checks, submit goes through PendingQuestion.answer", async () => {
  const runtime = hooks();
  const Card = loadClient(runtime).__test.createQuestionCard({ t });
  const questions = [
    { id: "who", question: "发给谁？", multiSelect: true, options: [{ label: "项目组（推荐）" }, { label: "部门负责人" }, { label: "客户" }] },
    { id: "when", question: "什么时候？", options: [{ label: "今天" }, { label: "明早" }] },
  ];
  const { pending, calls } = questionCarrier(questions);
  const draw = renderQuestion(runtime, Card, pending);
  let tree = draw();
  assert.equal(radio(tree).props.multiple, true);
  assert.deepEqual(radio(tree).props.value, ["项目组（推荐）"], "recommended preselected");
  radio(tree).props.onChange(["项目组（推荐）", "客户"]);
  tree = draw();
  button(tree, "question.next").props.onClick();
  tree = draw();
  assert.equal(radio(tree).props.multiple, false);
  radio(tree).props.onChange("明早");
  tree = draw();
  button(tree, "question.submit").props.onClick();
  await settle();
  assert.deepEqual(calls.filter((c) => c[0] === "answer"), [["answer", { answers: [{ id: "who", selected: ["项目组（推荐）", "客户"] }, { id: "when", selected: ["明早"] }] }]]);
});

test("question card: custom answer, skip, and close (hide) go through the carrier", async () => {
  const runtime = hooks();
  const Card = loadClient(runtime).__test.createQuestionCard({ t });
  const { pending, calls } = questionCarrier([{ id: "q", question: "?", options: [{ label: "A" }] }]);
  const draw = renderQuestion(runtime, Card, pending);
  let tree = draw();
  const input = [...walk(tree)].find((n) => n.type === "ui.Input");
  input.props.onValueChange("我自己的");
  tree = draw();
  button(tree, "question.submit").props.onClick();
  await settle();
  assert.deepEqual(calls.find((c) => c[0] === "answer")[1], { answers: [{ id: "q", selected: [], custom: "我自己的" }] });
  assert.ok(calls.some((c) => c[0] === "engage"), "typing freezes the countdown like dsh's card");

  runtime.reset();
  const second = questionCarrier([{ id: "q", question: "?", options: [{ label: "A" }] }]);
  const drawSkip = renderQuestion(runtime, Card, second.pending);
  button(drawSkip(), "question.skip").props.onClick();
  await settle();
  assert.deepEqual(second.calls.find((c) => c[0] === "answer")[1], { answers: [{ id: "q", selected: [] }] });

  runtime.reset();
  const third = questionCarrier([{ id: "q", question: "?", options: [{ label: "A" }] }]);
  const drawClose = renderQuestion(runtime, Card, third.pending);
  const close = [...walk(drawClose())].find((n) => n.type === "ui.IconButton" && n.props.label === "question.close");
  close.props.onClick();
  await settle();
  assert.deepEqual(third.calls, [["dismiss"]]);
});

test("question card: dsh-cua approval question shows intent.display text, no custom box, submits the original label", async () => {
  const runtime = hooks();
  const Card = loadClient(runtime).__test.createQuestionCard({ t, resolveText: (text) => text.zh });
  const question = {
    id: "cua-app-access",
    question: "Allow computer use to launch if needed, read, capture, and control Qiao?",
    detail: "Once allowed, the agent can view and operate this app.",
    options: [{ label: "Allow for this session" }, { label: "Deny" }, { label: "Always allow" }, { label: "Always deny" }],
    intent: {
      kind: "approval", approve: "Allow for this session", reject: "Deny",
      remember: { approve: "Always allow", reject: "Always deny" },
      display: { question: { en: "Allow?", zh: "允许智能体自动操作此应用吗？" }, detail: { en: "Once allowed…", zh: "允许后，智能体将能够查看并操作此应用。" } },
    },
  };
  const { pending, calls } = questionCarrier([question]);
  const draw = renderQuestion(runtime, Card, pending);
  let tree = draw();
  const texts = [...walk(tree)].flatMap((n) => (n.props?.children ?? []).filter((c) => typeof c === "string"));
  assert.ok(texts.includes("允许智能体自动操作此应用吗？"), "title from intent.display");
  assert.ok(texts.includes("允许后，智能体将能够查看并操作此应用。"), "detail from intent.display");
  assert.ok(!texts.some((x) => /Allow computer use|Once allowed/.test(x)), "no English fallback shown");
  assert.deepEqual(radio(tree).props.options.map((o) => o.title), ["question.allowSession", "question.deny", "question.alwaysAllow", "question.alwaysDeny"]);
  assert.deepEqual(radio(tree).props.options.map((o) => o.value), ["Allow for this session", "Deny", "Always allow", "Always deny"]);
  assert.equal([...walk(tree)].find((n) => n.type === "ui.Input"), undefined, "typed text would count as deny: no custom box");
  radio(tree).props.onChange("Always allow");
  tree = draw();
  button(tree, "question.submit").props.onClick();
  await settle();
  assert.deepEqual(calls.find((c) => c[0] === "answer")[1], { answers: [{ id: "cua-app-access", selected: ["Always allow"] }] });
});

test("question card: countdown with 慢慢回答, and no submit while no channel takes it", async () => {
  const runtime = hooks();
  const Card = loadClient(runtime).__test.createQuestionCard({ t });
  const { pending, calls } = questionCarrier([{ id: "q", question: "?", options: [{ label: "A" }] }], { state: "open", waitState: "counting", countdown: { remainingMs: 29_100, running: true }, channel: "none", closed: false });
  const tree = renderQuestion(runtime, Card, pending)();
  assert.match(textOf(tree), /question\.countdown\{"seconds":30\}/);
  button(tree, "question.takeTime").props.onClick();
  assert.deepEqual(calls, [["takeTime"]]);
  radio(tree).props.onChange("A");
  const after = renderQuestion(runtime, Card, pending)();
  assert.equal(button(after, "question.submit").props.disabled, true);
});

// ── error card ────────────────────────────────────────────────────────────

test("errors sort into service / network / quota / model / stopped by dsh-llm's codes and the text", () => {
  const { classify } = loadClient().__test;
  const cases = [
    ["SERVER", "503: {\"code\":\"server_error\"}", "service"],
    ["RATE_LIMIT", "429 rate limited", "service"],
    ["PI_AI_ERROR", "something odd", "service"],
    [null, "", "service"],
    ["TRANSPORT", "Connection error.: other side closed (UND_ERR_SOCKET)", "network"],
    ["TIMEOUT", "timed out", "network"],
    ["PI_AI_ERROR", "fetch failed: ECONNREFUSED", "network"],
    ["QUOTA", "429: quota_exceeded", "quota"],
    ["HTTP_402", "", "quota"],
    ["PI_AI_ERROR", "insufficient balance", "quota"],
    ["INVALID_REQUEST", "404: {\"message\":\"The model deepseek-v4.1-flash does not exist\"}", "model"],
    ["UNKNOWN_MODEL", "", "model"],
    ["MODEL_UNSUPPORTED", "", "model"],
    ["INTERRUPTED", "The DSH process exited before this turn finished.", "stopped"],
    ["ACCOUNT_SIGNED_OUT", "", "stopped"],
  ];
  for (const [code, message, kind] of cases) assert.equal(classify(code, message), kind, `${code} ${message}`);
});

test("the card's next step points at the input box's button; dsh's 继续生成 when it offers one, our 继续 otherwise; quota and model get their button", () => {
  const { presentation } = loadClient().__test;
  assert.deepEqual(presentation({ kind: "error", code: "SERVER", message: "" }, true), { kind: "service", title: "error.service.title", next: "error.service.retry", action: null, resume: "dsh" });
  assert.equal(presentation({ kind: "error", code: "SERVER", message: "" }, false).next, "error.service.again");
  assert.equal(presentation({ kind: "error", code: "SERVER", message: "" }, false).resume, "qiao", "dsh can't retry → our 继续 on the input box");
  assert.equal(presentation({ kind: "error", code: "INTERRUPTED", message: "" }, false).resume, "qiao", "process exit → 继续");
  assert.deepEqual(presentation({ kind: "stop" }, false), { kind: "stop", title: "error.stop.title", next: "error.stop.again", action: null, resume: "qiao" });
  assert.equal(presentation({ kind: "error", code: "TRANSPORT", message: "" }, true).next, "error.network.retry");
  assert.deepEqual(presentation({ kind: "error", code: "QUOTA", message: "" }, false), { kind: "quota", title: "error.quota.title", next: "error.quota.again", action: "topup", resume: null });
  assert.equal(presentation({ kind: "error", code: "UNKNOWN_MODEL", message: "" }, false).action, "switchModel");
  assert.equal(presentation({ kind: "error", code: "UNKNOWN_MODEL", message: "" }, false).resume, null);
  assert.deepEqual(presentation({ kind: "cut" }, false), { kind: "cut", title: "error.cut.title", next: "error.cut.again", action: null, resume: "qiao" });
  // 对话里有图、模型只能看文字（llm-pi-ai 发之前就拒了）：卡上直说是图片的事，按钮仍是换模型
  assert.deepEqual(presentation({ kind: "error", code: "UNSUPPORTED_CONTENT", message: 'pi-ai model "m" does not support image input' }, false), { kind: "model", title: "error.imageModel.title", next: "error.imageModel.again", action: "switchModel", resume: null });
  assert.equal(presentation({ kind: "error", code: "UNSUPPORTED_CONTENT", message: "something else" }, false).title, "error.model.title");
});

test("the card's copy points at the button on the right of the input box, never at a button on the card", () => {
  const { DICTS } = loadClient().__test;
  for (const key of ["service.again", "network.again", "cut.again", "stopped.again", "stop.again"]) assert.match(DICTS.zh[`error.${key}`], /输入框右边的「继续」/, key);
  for (const key of ["service.retry", "network.retry"]) assert.match(DICTS.zh[`error.${key}`], /输入框右边的「继续生成」/, key);
});

test("no copy shows codes, HTTP or internal names; zh and en have the same keys", () => {
  const { DICTS } = loadClient().__test;
  assert.deepEqual(Object.keys(DICTS.en).sort(), Object.keys(DICTS.zh).sort());
  for (const lang of ["zh", "en"]) {
    for (const [key, text] of Object.entries(DICTS[lang])) {
      assert.doesNotMatch(text, /HTTP|\b[45]\d\d\b|DSH|dsh|Harness|[A-Z]{3,}_[A-Z]+/, `${lang}.${key}`);
    }
  }
});

function chatWith(turns, ends = {}) {
  const nodes = new Map();
  const byTurn = new Map();
  for (const [turn, list] of turns) {
    byTurn.set(turn, list.map((node, i) => {
      const key = `${turn}:${i}`;
      nodes.set(key, node);
      return key;
    }));
  }
  const turnMap = new Map(turns.map(([turn]) => [turn, { turn, end: ends[turn] }]));
  return { timeline: { turnOrder: turns.map(([turn]) => turn), turns: turnMap }, locations: { getTurn: (turn) => byTurn.get(turn) ?? [] }, nodes };
}

test("only the latest turn's failure shows; a newer turn (next message, 继续生成) clears it", () => {
  const { latestFailure } = loadClient().__test;
  const error = { kind: "turn-error", data: { seq: 12, turn: 1, code: "SERVER", message: "503" } };
  assert.deepEqual(JSON.parse(latestFailure(chatWith([[1, [{ kind: "user" }, error]]]))), { kind: "error", turn: 1, seq: 12, code: "SERVER", message: "503" });
  assert.equal(latestFailure(chatWith([[1, [error]], [2, [{ kind: "user" }]]])), null);
  assert.equal(JSON.parse(latestFailure(chatWith([[3, [{ kind: "turn-max-tokens", data: { seq: 40, turn: 3 } }]]]))).kind, "cut");
  assert.equal(latestFailure(chatWith([])), null);
  assert.equal(latestFailure(undefined), null);
});

test("a turn the user stopped (turn/end aborted) gets a 已停止 card; an error node in the same turn wins", () => {
  const { latestFailure } = loadClient().__test;
  const aborted = { type: "turn/end", seq: 50, data: { turn: 4, reason: { kind: "aborted", reason: { kind: "user" } } } };
  assert.deepEqual(JSON.parse(latestFailure(chatWith([[4, [{ kind: "user" }]]], { 4: aborted }))), { kind: "stop", turn: 4, seq: 50, code: null, message: "" });
  const signedOut = { kind: "turn-error", data: { seq: 50, turn: 4, code: "ACCOUNT_SIGNED_OUT", message: "" } };
  assert.equal(JSON.parse(latestFailure(chatWith([[4, [signedOut]]], { 4: aborted }))).kind, "error");
  const completed = { type: "turn/end", seq: 51, data: { turn: 4, reason: { kind: "completed" } } };
  assert.equal(latestFailure(chatWith([[4, [{ kind: "user" }]]], { 4: completed })), null);
  for (const cause of [{ kind: "hook", reason: "ds-bot/overtime" }, { kind: "parent" }, { kind: "disposed" }]) {
    const byHost = { type: "turn/end", seq: 52, data: { turn: 4, reason: { kind: "aborted", reason: cause } } };
    assert.equal(latestFailure(chatWith([[4, [{ kind: "user" }]]], { 4: byHost })), null, `no card for ${cause.kind}`);
  }
  assert.equal(latestFailure(chatWith([[4, [{ kind: "user" }]], [5, [{ kind: "user" }]]], { 4: aborted })), null, "a newer turn clears it");
});

test("the card never carries 继续 itself (stop, cut, interrupted, errors dsh can't retry)", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const Dock = client.__test.createErrorDock({ t });
  const aborted = { type: "turn/end", seq: 60, data: { turn: 2, reason: { kind: "aborted", reason: { kind: "user" } } } };
  for (const chat of [chatWith([[2, [{ kind: "user" }]]], { 2: aborted }), chatWith([[3, [{ kind: "turn-max-tokens", data: { seq: 40, turn: 3 } }]]]), chatWith([[1, [{ kind: "turn-error", data: { seq: 12, turn: 1, code: "INTERRUPTED", message: "" } }]]])]) {
    runtime.reset();
    const props = { useChat: (select) => select(chat), useProjection: () => null, useSession: (select) => select({ sessionId: "s9", running: false }) };
    const notice = runtime.render(Dock, props).props.children[0];
    assert.equal(notice.props.action, null);
    assert.match(textOf(notice), /error\.(stop|cut|stopped)\.again/);
  }
});

// ── 「继续」 on the input box's main button ──────────────────────────────────

const IDLE = { phase: "plain", draft: "", attachmentIds: [], queue: [] };
function continueProps({ chat, continuation = null, session = {}, input = IDLE, access = true } = {}) {
  const snapshot = { sessionId: "s9", running: false, subagent: null, openState: "open", pendingSubmissions: [], ...session };
  return {
    useChat: (select) => select(chat),
    useProjection: () => continuation,
    useSession: (select) => select(snapshot),
    useInput: (select) => select(input),
    useAccess: (action) => (action === "session/prompt" ? access : true),
  };
}
const STOPPED = chatWith([[2, [{ kind: "user" }]]], { 2: { type: "turn/end", seq: 60, data: { turn: 2, reason: { kind: "aborted", reason: { kind: "user" } } } } });
const CUT = chatWith([[3, [{ kind: "turn-max-tokens", data: { seq: 40, turn: 3 } }]]]);
const RETRYABLE = chatWith([[1, [{ kind: "turn-error", data: { seq: 12, turn: 1, code: "SERVER", message: "503" } }]]]);

test("the input box's button turns into 继续 after a stop or a cut, while the box is empty, and sends 继续", async () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const sent = [];
  const Button = client.__test.createContinueButton({ t, send: async (id, text) => { sent.push([id, text]); }, notify: () => {} });
  for (const chat of [STOPPED, CUT]) {
    runtime.reset();
    const tree = runtime.render(Button, continueProps({ chat }));
    assert.equal(tree.props.className, "qch-go");
    const button = tree.props.children[0];
    assert.equal(button.type, "ui.IconButton");
    assert.equal(button.props.variant, "primary");
    assert.equal(button.props.label, "error.continue");
    await button.props.onClick();
  }
  assert.deepEqual(sent, [["s9", "error.continueText"], ["s9", "error.continueText"]]);
});

test("继续 stays away while typing, running, in child / read-only sessions, when dsh offers 继续生成, and for quota / model", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const Button = client.__test.createContinueButton({ t, send: async () => {}, notify: () => {} });
  const none = (props, why) => {
    runtime.reset();
    assert.equal(runtime.render(Button, props), null, why);
  };
  none(continueProps({ chat: STOPPED, input: { ...IDLE, draft: "接着改第二段" } }), "typing → plain Send");
  none(continueProps({ chat: STOPPED, input: { ...IDLE, attachmentIds: ["a1"] } }), "an attachment → plain Send");
  none(continueProps({ chat: STOPPED, input: { ...IDLE, phase: "sending" } }), "sending");
  none(continueProps({ chat: STOPPED, input: { ...IDLE, queue: [{}] } }), "something queued");
  none(continueProps({ chat: STOPPED, session: { running: true } }), "running");
  none(continueProps({ chat: STOPPED, session: { subagent: { address: { mode: "continuable" } } } }), "child session");
  none(continueProps({ chat: STOPPED, session: { openState: "opening" } }), "not open");
  none(continueProps({ chat: STOPPED, session: { pendingSubmissions: [{}] } }), "a submission pending");
  none(continueProps({ chat: STOPPED, access: false }), "read-only page");
  none(continueProps({ chat: RETRYABLE, continuation: 12 }), "dsh's own 继续生成");
  none(continueProps({ chat: chatWith([[1, [{ kind: "turn-error", data: { seq: 12, turn: 1, code: "QUOTA", message: "" } }]]]) }), "quota → 去充值");
  none(continueProps({ chat: chatWith([[1, [{ kind: "user" }]]]) }), "nothing failed");
  const byHost = chatWith([[4, [{ kind: "user" }]]], { 4: { type: "turn/end", seq: 52, data: { turn: 4, reason: { kind: "aborted", reason: { kind: "hook", reason: "ds-bot/overtime" } } } } });
  none(continueProps({ chat: byHost }), "a Bot's dispatch wound up → no 继续");
  runtime.reset();
  assert.notEqual(runtime.render(Button, continueProps({ chat: RETRYABLE, continuation: null })), null, "an error dsh can't retry → our 继续");
});

test("a 继续 that fails to send says so on the input box and can be pressed again", async () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const notes = [];
  const Button = client.__test.createContinueButton({ t, send: async () => { throw new Error("offline"); }, notify: (id, text) => notes.push([id, text]) });
  const props = continueProps({ chat: CUT });
  await runtime.render(Button, props).props.children[0].props.onClick();
  assert.deepEqual(notes, [["s9", 'error.continueFailed{"message":"offline"}']]);
  assert.equal(runtime.render(Button, props).props.children[0].props.disabled, false);
});

test("the CSS puts 继续 in the main button's seat and hides dsh's greyed Send only while 继续 shows", () => {
  const css = readFileSync(join(PLUGIN, "client.js"), "utf8");
  assert.match(css, /\.qch-go\{order:1;/);
  assert.match(css, /\[data-composer-card\]:has\(div:not\(\[hidden\]\)>\[data-slot=\\"conversation\.input\.right\\"\] \.qch-go\) button\[aria-busy\]:not\(\.qu-btn\)\{display:none\}/);
});

test("error card: Notice with title, next step, details; × hides just this error; hidden while running", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const Dock = client.__test.createErrorDock({ t });
  const chat = chatWith([[1, [{ kind: "turn-error", data: { seq: 12, turn: 1, code: "SERVER", message: "503: upstream" } }]]]);
  const props = (running = false) => ({ useChat: (select) => select(chat), useProjection: () => 37, useSession: (select) => select({ sessionId: "s1", running }) });
  const tree = runtime.render(Dock, props());
  assert.equal(tree.props.role, "alert");
  const notice = tree.props.children[0];
  assert.equal(notice.type, "ui.Notice");
  assert.equal(notice.props.title, "error.service.title");
  assert.equal(notice.props.action, null, "no retry button on the card");
  assert.match(textOf(notice), /error\.service\.retry/);
  assert.match(JSON.stringify(notice), /SERVER · 503: upstream/, "raw error only inside 详细信息");
  assert.equal(runtime.render(Dock, props(true)), null, "a running turn hides the card");
  notice.props.onClose();
  assert.equal(runtime.render(Dock, props()), null);
  client.__test.dismissStore.set("s1:1:12", false);
  assert.notEqual(runtime.render(Dock, props()), null, "the faint row can bring it back");
});

// ── P1: activity rows (tool.call.toolview) ───────────────────────────────

/** dsh's PartialArguments view: text() for strings only, value() for everything else (the P0 trap). */
function argsOf(object) {
  return {
    text: (key) => (typeof object[key] === "string" ? object[key] : undefined),
    value: (key) => (object[key] === undefined || typeof object[key] === "string" ? undefined : object[key]),
  };
}
const preparing = (name, args) => ({ phase: "preparing", name, args: argsOf(args) });
const started = (name, args) => ({ phase: "start", name, args: argsOf(args), argsRaw: JSON.stringify(args) });
const settled = (name, args, extra = {}) => ({ kind: "tool-result", name, args: argsOf(args), call: { name, argsRaw: JSON.stringify(args) }, content: [], isError: false, callTime: 1_000, time: 4_200, subCalls: [], ...extra });
const ENV = { cwd: "/w/proj", home: "/home/me" };
const text = (value) => [{ type: "text", text: value }];

test("only the common tools are taken over; everything else stays dsh's row", () => {
  const { TOOL_KINDS, toolModel } = loadClient().__test;
  assert.deepEqual(Object.keys(TOOL_KINDS), TOOLVIEWS);
  for (const name of ["ask_user_question", "todo_write", "document_render", "mcp__qiao__search_knowledge", "video_storyboard", "skill", "present", "str_replace_editor"]) {
    assert.equal(toolModel(name, started(name, {})), null, name);
  }
});

test("read: running / done wording, the file as a link with its line, lines in the details", () => {
  const { toolModel } = loadClient().__test;
  const args = { file_path: "/w/proj/src/OpsModels.tsx", offset: 40 };
  const running = toolModel("read", preparing("read", args), ENV);
  assert.equal(running.state, "running");
  assert.equal(running.line, "tool.read.running");
  assert.deepEqual(running.slots.file, { label: "OpsModels.tsx", title: "src/OpsModels.tsx", path: "/w/proj/src/OpsModels.tsx", line: 40 });
  const done = toolModel("read", settled("read", args, { meta: { path: "/w/proj/src/OpsModels.tsx", offset: 40, totalLines: 90, lines: [{ number: 40, text: "a" }, { number: 41, text: "b" }] } }), ENV);
  assert.equal(done.line, "tool.read.done");
  assert.equal(done.detail.type, "lines");
  assert.equal(done.detail.total, 90);
});

test("grep / glob: where (relative, or 「项目」), the pattern, counts and matches", () => {
  const { toolModel } = loadClient().__test;
  const grep = toolModel("grep", settled("grep", { pattern: "fileInputId|folderInputId", path: "/w/proj/src" }, { meta: { shape: "matches", total: 4, truncated: false, files: [{ path: "/w/proj/src/a.ts", matches: [{ lineNumber: 3, line: "x" }] }] } }), ENV);
  assert.equal(grep.line, "tool.grep.done");
  assert.deepEqual(grep.slots.where, { label: "src", path: "/w/proj/src" });
  assert.equal(grep.slots.query, "fileInputId|folderInputId");
  assert.deepEqual(grep.meta, { key: "tool.matches", count: 4 });
  assert.equal(grep.detail.type, "matches");
  const glob = toolModel("glob", settled("glob", { pattern: "**/*.ts" }, { meta: { shape: "paths", total: 2, truncated: false, paths: ["/w/proj/a.ts", "/w/proj/b.ts"] } }), ENV);
  assert.deepEqual(glob.slots.where, { key: "tool.where.project" });
  assert.deepEqual(glob.meta, { key: "tool.files", count: 2 });
  assert.deepEqual(glob.detail.paths, ["/w/proj/a.ts", "/w/proj/b.ts"]);
});

test("edit / write / apply_patch: file, +/- from the applied diff, created vs written, several files", () => {
  const { toolModel, lineDiff } = loadClient().__test;
  assert.deepEqual(lineDiff("a\nb\nc\n", "a\nB\nc\nd\n"), { lines: [" a", "-b", "+B", " c", "+d"], added: 2, removed: 1 });
  const edit = toolModel("edit", settled("edit", { file_path: "/w/proj/src/FilesTab.tsx", old_string: "x = 2", new_string: "x = 3\ny = 1" }, { meta: { path: "/w/proj/src/FilesTab.tsx", diffs: [{ path: "/w/proj/src/FilesTab.tsx", oldText: "x = 2", newText: "x = 3\ny = 1" }] } }), ENV);
  assert.equal(edit.line, "tool.edit.done");
  assert.equal(edit.slots.file.label, "FilesTab.tsx");
  assert.deepEqual(edit.meta, { added: 2, removed: 1 });
  assert.equal(edit.detail.type, "diff");
  const running = toolModel("edit", started("edit", { file_path: "/w/proj/a.ts", old_string: "a", new_string: "b" }), ENV);
  assert.equal(running.line, "tool.edit.running");
  assert.deepEqual(running.meta, { added: 1, removed: 1 }, "while running, from the arguments");
  const created = toolModel("write", settled("write", { file_path: "/w/proj/src/labels.ts", content: "a\nb\n" }, { meta: { diffs: [{ path: "/w/proj/src/labels.ts", oldText: null, newText: "a\nb\n" }] } }), ENV);
  assert.equal(created.line, "tool.write.created");
  assert.deepEqual(created.meta, { added: 2, removed: 0 });
  const patch = toolModel("apply_patch", started("apply_patch", { patch: "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-x\n+y\n*** Add File: src/b.ts\n+z\n*** End Patch" }), ENV);
  assert.equal(patch.line, "tool.patch.running");
  assert.deepEqual(patch.slots.file.list.map((file) => file.label), ["a.ts", "b.ts"]);
});

test("bash / pwsh: 终端命令 运行中 / 已运行 + its description (else the command), seconds, output in the details, a failing exit code in plain words", () => {
  const { toolModel } = loadClient().__test;
  const args = { command: "sed -n '1,5p' src/a.ts; wc -l src/*.tsx", description: "看文件开头" };
  const running = toolModel("bash", started("bash", args), ENV);
  assert.equal(running.line, "tool.shell.running");
  assert.equal(running.command, "sed -n '1,5p' src/a.ts; wc -l src/*.tsx");
  assert.equal(running.note, "看文件开头", "the row shows the model's one-line description, not the command");
  assert.equal(toolModel("bash", started("bash", { command: "ls" }), ENV).note, "", "no description: the row falls back to the command");
  assert.equal(toolModel("bash", started("bash", { command: "ls", description: " 第一行\n第二行" }), ENV).note, "第一行");
  assert.equal(running.state, "running");
  const ok = toolModel("bash", settled("bash", args, { content: text("12 src/a.tsx\n") }), ENV);
  assert.equal(ok.state, "done");
  assert.equal(ok.line, "tool.shell.done");
  assert.deepEqual(ok.meta, { key: "tool.seconds", seconds: 3.2 });
  assert.deepEqual(ok.detail, { type: "terminal", command: args.command, description: "看文件开头", output: "12 src/a.tsx" });
  const failed = toolModel("pwsh", settled("pwsh", args, { content: text("ls: cannot access 'x': No such file or directory\n[exit code: 2]") }), ENV);
  assert.equal(failed.state, "error");
  assert.deepEqual(failed.why, { why: "why.exit", params: { code: 2 } });
  assert.equal(failed.detail.output, "ls: cannot access 'x': No such file or directory");
});

test("read_image, web_search, web_fetch, subagent: what each row says", () => {
  const { toolModel } = loadClient().__test;
  const attachment = { attachmentId: "att_1", mediaType: "image/png", bytes: 10, width: 4, height: 3 };
  const image = toolModel("read_image", settled("read_image", { file_path: "/w/proj/shots/a.png" }, { meta: { path: "/w/proj/shots/a.png" }, content: [...text("<path>a</path>"), { type: "image", attachment }] }), ENV);
  assert.equal(image.line, "tool.image.done");
  assert.equal(image.slots.file.label, "a.png");
  assert.deepEqual(image.detail, { type: "images", images: [attachment] });
  const search = toolModel("web_search", settled("web_search", { queries: ["responsive table", "labels"] }, { meta: { truncated: false, sources: [{ url: "https://a.dev/x", title: "A" }] } }), ENV);
  assert.equal(search.slots.query, "responsive table / labels");
  assert.deepEqual(search.meta, { key: "tool.results", count: 1 });
  const fetch = toolModel("web_fetch", started("web_fetch", { url: "https://vitest.dev/api/vi.html" }), ENV);
  assert.deepEqual(fetch.slots.url, { label: "vitest.dev/api/vi.html", href: "https://vitest.dev/api/vi.html" });
  assert.equal(toolModel("web_fetch", started("web_fetch", { url: "javascript:alert(1)" }), ENV).slots.url.href, undefined, "only http(s) becomes a link");
  const sub = toolModel("subagent", settled("subagent", { description: "找出清 token 的地方\n细节", prompt: "..." }, { content: text("找到 3 处") }), ENV);
  assert.equal(sub.line, "tool.subagent.done");
  assert.equal(sub.slots.task, "找出清 token 的地方");
  assert.deepEqual(sub.detail, { type: "text", text: "找到 3 处" });
});

test("errors in plain words; the raw error goes only into the details", () => {
  const { toolModel } = loadClient().__test;
  const failed = (name, args, content, error) => toolModel(name, settled(name, args, { isError: true, content: text(content), ...(error ? { error } : {}) }), ENV);
  const cases = [
    [failed("read", { file_path: "/w/proj/x.ts" }, "File not found: /w/proj/x.ts", { name: "FsError", code: "FS_NOT_FOUND" }), "why.notFound"],
    [failed("edit", { file_path: "/w/proj/a.ts", old_string: "q", new_string: "r" }, 'old_string was not found in "/w/proj/a.ts"'), "why.editMissing"],
    [failed("edit", { file_path: "/w/proj/a.ts" }, "x", { name: "FsError", code: "FS_AMBIGUOUS_EDIT" }), "why.editAmbiguous"],
    [failed("write", { file_path: "/etc/x" }, "EACCES: permission denied, open '/etc/x'"), "why.permission"],
    [failed("bash", { command: "rm -rf x" }, "The user rejected this tool call."), "why.denied"],
    [failed("bash", { command: "sleep 99" }, "Tool call timed out after 120000ms", { name: "ToolTimeoutError", code: "TOOL_TIMEOUT" }), "why.timeout"],
    [failed("read_image", { file_path: "/w/a.png" }, "x", { name: "E", code: "IMAGE_UNSUPPORTED_MODEL" }), "why.imageModel"],
    [failed("grep", { pattern: "(" }, "x", { name: "E", code: "SEARCH_INVALID_PATTERN" }), "why.pattern"],
    [failed("web_fetch", { url: "https://example.invalid" }, "fetch failed: getaddrinfo ENOTFOUND example.invalid"), "why.web"],
    [failed("glob", { pattern: "*" }, "something odd"), "why.generic"],
  ];
  for (const [model, why] of cases) {
    assert.equal(model.state, "error");
    assert.equal(model.why.why, why, model.kind);
    assert.equal(model.line, `tool.${model.kind}.error`, "the verb stays; the reason is beside it");
    assert.equal(model.detail.type, "raw");
  }
  const stopped = toolModel("read", settled("read", { file_path: "/w/a" }, { isError: true, error: { name: "AbortError", code: "interrupted" } }), ENV);
  assert.equal(stopped.state, "stopped");
  assert.deepEqual(stopped.why, { why: "why.stopped" });
});

/** Strings anywhere in a rendered tree (function components are not expanded). */
const stringsOf = (node) => [...walk(node)].flatMap((n) => n.props.children ?? []).flat(Infinity).filter((c) => typeof c === "string");

test("the tool row: status circle + verb + file chip, no spinner or shimmer, no raw error text on the row, details only when opened", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const T = (key) => ({ "tool.read.error": "读取文件 {file}", "tool.read.running": "读取文件 {file}", "tool.read.done": "读取文件 {file}" })[key] ?? key;
  const Row = client.__test.createToolRow({ t: T, primitives: null });
  const opened = [];
  let expanded = false;
  const owner = (block) => ({ toolName: "read", block, cwd: "/w/proj", openFile: (path, options) => opened.push([path, options]), useDisclosure: () => ({ expanded, toggle: () => { expanded = !expanded; } }) });
  const running = runtime.render(Row, owner(preparing("read", { file_path: "/w/proj/src/a.ts" })));
  assert.equal(running.props["data-state"], "running");
  assert.ok(![...walk(running)].some((n) => n.type === "ui.Spinner" || n.type === "ui.ShimmerText"), "a hollow circle, not a spinner; no shimmer");
  const circle = [...walk(running)].find((n) => n.props.className === "qac-st");
  assert.equal(circle.props["data-state"], "running");
  assert.deepEqual(circle.props.children, [null], "the running circle is drawn by CSS");
  assert.match(stringsOf(running).join("|"), /读取文件 /);
  const chip = [...walk(running)].find((n) => n.type === "ui.Tag");
  assert.equal(chip.props.className, "qac-chip");
  assert.equal(chip.props.outline, true);
  assert.deepEqual(chip.props.children, ["a.ts"]);
  assert.equal(chip.props.title, "src/a.ts");
  chip.props.onClick({ stopPropagation() {} });
  assert.deepEqual(opened, [["/w/proj/src/a.ts", undefined]]);

  const ok = runtime.render(Row, owner(settled("read", { file_path: "/w/proj/src/a.ts" }, { meta: { path: "/w/proj/src/a.ts" } })));
  assert.equal([...walk(ok)].find((n) => n.props.className === "qac-st").props.children[0].type, "Icon.Ok", "done: qiao-ui's check-in-a-circle");

  const block = settled("read", { file_path: "/w/proj/src/a.ts" }, { isError: true, content: text("Error: ENOENT: no such file or directory, open '/w/proj/src/a.ts'"), error: { name: "FsError", code: "FS_NOT_FOUND" } });
  const closed = runtime.render(Row, owner(block));
  assert.equal(closed.props["data-state"], "error");
  const rowStrings = stringsOf(closed).join("|");
  assert.match(rowStrings, /读取文件 /);
  assert.match(rowStrings, /why\.notFound/);
  assert.doesNotMatch(rowStrings, /ENOENT|no such file/, "the raw English error is not on the row");
  assert.equal(closed.props.children[1], null, "collapsed");
  closed.props.children[0].props.onClick();
  const open = runtime.render(Row, owner(block));
  assert.notEqual(open.props.children[1], null, "details open");
});

test("the command row: 终端命令 已运行, a small diamond, then the command in grey mono with the full text as the tooltip", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const T = (key) => ({ "tool.shell.done": "终端命令 已运行", "tool.shell.running": "终端命令 运行中" })[key] ?? key;
  const Row = client.__test.createToolRow({ t: T, primitives: null });
  const owner = (block) => ({ toolName: "bash", block, cwd: "/w/proj", openFile() {}, useDisclosure: () => ({ expanded: false, toggle() {} }) });
  const command = "git diff internal/app/app.go internal/app/locale.go";
  const row = runtime.render(Row, owner(settled("bash", { command }, { content: text("diff --git\n") })));
  const cmd = [...walk(row)].find((n) => n.props.className === "qac-cmd");
  assert.equal(cmd.props.title, command);
  assert.ok(![...walk(cmd)].some((n) => n.props.className === "qac-cmd-mark"), "no marker before the command (user 12-03)");
  assert.deepEqual(stringsOf([...walk(cmd)].find((n) => n.props.className === "qac-cmd-tx")), [`· ${command}`]);
  assert.match(stringsOf(row).join("|"), /终端命令 已运行/);
  assert.ok(![...walk(row)].some((n) => n.type === "ui.Tag"), "no chip for a command");
});

test("grep / web_search / subagent rows: pattern as a chip, the folder and the task as grey asides, the project root left out", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const T = (key) => ({ "tool.grep.done": "搜索代码 {query}{where}", "tool.webSearch.done": "搜索网页 {query}", "tool.subagent.done": "子任务 {task}" })[key] ?? key;
  const Row = client.__test.createToolRow({ t: T, primitives: null });
  const owner = (name, block) => ({ toolName: name, block, cwd: "/w/proj", openFile() {}, useDisclosure: () => ({ expanded: false, toggle() {} }) });
  const inSrc = runtime.render(Row, owner("grep", settled("grep", { pattern: "TODO", path: "/w/proj/src" }, {})));
  assert.deepEqual([...walk(inSrc)].find((n) => n.type === "ui.Tag").props.children, ["TODO"]);
  assert.deepEqual(stringsOf([...walk(inSrc)].find((n) => n.props.className === "qac-aside")), ["· src"]);
  const atRoot = runtime.render(Row, owner("grep", settled("grep", { pattern: "TODO" }, {})));
  assert.ok(![...walk(atRoot)].some((n) => n.props.className === "qac-aside"), "the project root is not written out");
  const web = runtime.render(Row, owner("web_search", settled("web_search", { query: "qiao ui" }, {})));
  assert.deepEqual(stringsOf([...walk(web)].find((n) => n.props.className === "qac-aside")), ["· qiao ui"]);
  const sub = runtime.render(Row, owner("subagent", settled("subagent", { description: "找出清 token 的地方" }, { content: text("ok") })));
  assert.deepEqual(stringsOf([...walk(sub)].find((n) => n.props.className === "qac-aside")), ["· 找出清 token 的地方"]);
});

// ── P1: user messages, thinking, code blocks ─────────────────────────────

test("user / steering: rendered through dsh's conversation.chat.user.content factory, references, skills and files intact", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const User = client.__test.createUserMessage({ t });
  const calls = [];
  const attachment = { attachmentId: "a", mediaType: "image/png" };
  const node = { kind: "steering", data: { seq: 9, time: Date.UTC(2026, 11, 2, 4, 13), content: [{ type: "text", text: "看 " }, { type: "text", text: "@src/a.ts" }, { type: "image", attachment }, { type: "skill", name: "x" }], referenceLabels: ["会话 A"], skillNames: ["docx"], batchStart: true, source: null } };
  const tree = runtime.render(User, { node, loadImage: "loader", renderFactorySlot: (name, props) => { calls.push([name, props]); return "factory"; } });
  assert.equal(calls.length, 1);
  const [name, props] = calls[0];
  assert.equal(name, "conversation.chat.user.content");
  assert.deepEqual(props, {
    content: { text: "看 @src/a.ts", attachments: [{ type: "image", image: { attachment } }], extraBlocks: [{ type: "skill", name: "x" }], referenceLabels: ["会话 A"] },
    loadImage: "loader",
    facts: { sessionLabels: ["会话 A"], skillNames: ["docx"] },
    interactive: true,
  });
  assert.equal(tree.props["data-chat-steering-batch"], "start", "turn-tail placement still sees the batch start");
  assert.equal(tree.props.children[0], "factory");
  const copy = [...walk(tree)].find((n) => n.type === "ui.CopyButton");
  assert.equal(copy.props.text, "看 @src/a.ts");
});

test("a long user message folds to a fixed height with 「展开全部」; a short one, or one just over, does not", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const User = client.__test.createUserMessage({ t });
  const node = { kind: "user", data: { seq: 1, time: 0, content: [{ type: "text", text: "长" }] } };
  const props = { node, loadImage: null, renderFactorySlot: () => "factory" };
  const measure = (height) => {
    runtime.reset();
    runtime.effects.length = 0;
    let tree = runtime.render(User, props);
    const bubble = { scrollHeight: height, getBoundingClientRect: () => ({ left: 300, width: 500, bottom: 700 }) };
    tree.props.ref.current = { getBoundingClientRect: () => ({ left: 100, bottom: 728 }), querySelector: (sel) => (sel === "[data-message-bubble]" ? bubble : null) };
    for (const effect of runtime.effects) effect();
    return runtime.render(User, props);
  };
  const fold = (tree) => [...walk(tree)].find((n) => n.props?.className === "qac-user-fold");
  let tree = measure(200);
  assert.equal(tree.props["data-qac-fold"], undefined);
  assert.equal(fold(tree), undefined);
  assert.equal(measure(340).props["data-qac-fold"], undefined, "only a little over the folded height: not worth folding");
  tree = measure(1200);
  assert.equal(tree.props["data-qac-fold"], "closed");
  assert.deepEqual(tree.props.style, { "--qac-fold-x": "450px", "--qac-fold-y": "28px" }, "the toggle centres on the bubble and sits above its measured bottom edge");
  assert.equal(textOf(fold(tree)), "user.expand");
  assert.equal(fold(tree).props["aria-expanded"], false);
  fold(tree).props.onClick();
  tree = runtime.render(User, props);
  assert.equal(tree.props["data-qac-fold"], "open");
  assert.equal(textOf(fold(tree)), "user.collapse");
  const { CSS } = client.__test;
  assert.match(CSS, /\.qac-user\[data-qac-fold=closed\] \[data-message-bubble\]\[data-message-bubble\],[^{]*\{max-height:280px;overflow:hidden/);
  assert.match(CSS, /\.qac-user-fold\.qac-user-fold\{position:absolute/, "the toggle sits inside the bubble, not under it");
  assert.ok(!/mask-image/.test(CSS), "no mask: it faded the bubble background too");
});

test("the just-sent echo (dsh's own bubble) folds too when long, by an attribute the CSS reads; short ones are left alone", () => {
  const { foldEchoes, ECHO_FOLD_ATTR, CSS } = loadClient().__test;
  const row = (height) => {
    const attrs = new Map();
    return { attrs, hasAttribute: (n) => attrs.has(n), setAttribute: (n, v) => attrs.set(n, v), removeAttribute: (n) => attrs.delete(n), querySelector: () => ({ scrollHeight: height }) };
  };
  const long = row(1200);
  const short = row(120);
  short.attrs.set(ECHO_FOLD_ATTR, "");
  let asked = null;
  foldEchoes({ querySelectorAll: (sel) => { asked = sel; return [long, short]; } });
  assert.equal(asked, "[data-submission-echo],[data-pending-steering]");
  assert.equal(long.attrs.has(ECHO_FOLD_ATTR), true);
  assert.equal(short.attrs.has(ECHO_FOLD_ATTR), false, "no longer long: unfolded");
  assert.ok(CSS.includes(`[${ECHO_FOLD_ATTR}] [data-message-bubble][data-message-bubble]{max-height:280px`) || CSS.includes(`,[${ECHO_FOLD_ATTR}] [data-message-bubble][data-message-bubble]{max-height:280px`));
});

test("thinking body: the reasoning.content factory inside Qiao's frame", () => {
  const { QiaoThinking } = loadClient().__test;
  const calls = [];
  const tree = QiaoThinking({ text: "想", rawText: "想", running: true, renderFactorySlot: (name, props) => { calls.push([name, props]); return "md"; } });
  assert.deepEqual(calls, [["conversation.chat.reasoning.content", { text: "想", running: true }]]);
  assert.equal(tree.props["data-qiao-chat"], "thinking");
});

test("code fences: plain languages get the Qiao frame, math stays dsh's, the outer layer only wraps diff / patch", () => {
  const { createCodeFrame, createFenceLayer, createDiffFenceLayer, fenceLabel } = loadClient().__test;
  assert.equal(fenceLabel("ts", 'title="src/labels.ts"'), "src/labels.ts");
  assert.equal(fenceLabel("ts", "src/a.ts"), "src/a.ts");
  assert.equal(fenceLabel("bash", undefined), "bash");
  assert.equal(fenceLabel("", undefined), null);
  const DshCode = () => null;
  const Frame = createCodeFrame({ t, primitives: { CodeBlock: DshCode } });
  const inner = createFenceLayer(Frame);
  const outer = createDiffFenceLayer(Frame);
  assert.equal(inner({ lang: "math", code: "x", streaming: false, children: "dsh-math" }), "dsh-math");
  const ts = inner({ lang: "ts", code: "a\nb", streaming: false, meta: 'title="a.ts"', children: "dsh" });
  assert.equal(ts.type, Frame);
  assert.equal(outer({ lang: "ts", code: "a", children: "inner" }), "inner");
  const diff = outer({ lang: "diff", code: "-a\n+b", streaming: false, children: "dsh-diff" });
  assert.equal(diff.props.diff, true);
  const frame = Frame({ lang: "ts", code: "a\nb", streaming: false, meta: 'title="a.ts"' });
  const body = [...walk(frame)].find((n) => n.type === DshCode);
  assert.deepEqual({ ...body.props, children: undefined }, { code: "a\nb\n", lang: "ts", streaming: false, diff: false, showHeader: false, lineNumbers: true, children: undefined });
  assert.ok([...walk(frame)].some((n) => n.type === "ui.CopyButton" && n.props.text === "a\nb"));
  assert.ok(stringsOf(frame).includes("a.ts"));
});

test("group headers: dsh's chat wording swapped only while on, and handed back cleanly", () => {
  const { rewriteChatText, CHAT_TEXT } = loadClient().__test;
  const dicts = { chat: { "message.stepProcess.done.readImage": "已读取图片", "message.turnProcess.took": "已完成，用时 " }, qiaoChat: { "group.done.readImage": "已查看图像" } };
  class Runtime { lookup(ns, key) { return dicts[ns]?.[key]; } }
  const original = Runtime.prototype.lookup;
  const locale = new Runtime();
  const undo = rewriteChatText(locale);
  assert.equal(locale.lookup("chat", "message.stepProcess.done.readImage", ["zh"]), "已查看图像");
  assert.equal(locale.lookup("chat", "message.turnProcess.took", ["zh"]), "已完成，用时 ", "the turn line keeps dsh's words");
  undo();
  assert.equal(Runtime.prototype.lookup, original);
  assert.equal(locale.lookup("chat", "message.stepProcess.done.readImage", ["zh"]), "已读取图片");
  assert.equal(rewriteChatText({ register() {} }), null, "a runtime without lookup is left alone");
  for (const key of Object.values(CHAT_TEXT)) {
    assert.ok(key in loadClient().__test.DICTS.zh && key in loadClient().__test.DICTS.en, key);
  }
});

test("edit details: a unified diff with file headers, 3 lines of context and hunk counts dsh's diff parser can follow", () => {
  const { unifiedDiff, lineDiff } = loadClient().__test;
  const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n");
  const after = before.replace("line 5", "line five").replace("line 18", "line 18\nline 18b");
  const text = unifiedDiff("src/a.ts", lineDiff(before, after).lines);
  assert.deepEqual(text.split("\n"), [
    "--- src/a.ts", "+++ src/a.ts",
    "@@ -2,7 +2,7 @@", " line 2", " line 3", " line 4", "-line 5", "+line five", " line 6", " line 7", " line 8",
    "@@ -16,5 +16,6 @@", " line 16", " line 17", " line 18", "+line 18b", " line 19", " line 20",
  ]);
  assert.equal(unifiedDiff("a", [" same"]), "", "nothing changed, nothing shown");
  assert.equal(unifiedDiff("new.ts", lineDiff(null, "a\nb").lines).split("\n").slice(2).join("|"), "@@ -0,0 +1,2 @@|+a|+b");
});

// ── group headers and thinking rows: dsh draws them (no slot); Qiao writes data-qiao-title for CSS ::after ──

/** A stand-in element: attributes, plus answers to the exact selectors decorateGroups asks. */
function el(attrs = {}, answers = {}) {
  const map = new Map(Object.entries(attrs));
  return {
    previousElementSibling: null,
    hasAttribute: (name) => map.has(name),
    getAttribute: (name) => (map.has(name) ? map.get(name) : null),
    setAttribute: (name, value) => map.set(name, String(value)),
    removeAttribute: (name) => map.delete(name),
    querySelector: (selector) => (answers[selector] ?? [])[0] ?? null,
    querySelectorAll: (selector) => answers[selector] ?? [],
    attrs: map,
  };
}
const HEADER = ":scope > div > button[data-process-activity]";
const TOOLS = ":scope > [data-step-process-body] > [data-step-process-content] > [data-chat-flow-kind='tool-call']";
const tr = (key, params) => {
  const zh = loadClient().__test.DICTS.zh[key] ?? key;
  return params ? zh.replace(/\{(\w+)\}/g, (_, name) => String(params[name])) : zh;
};

test("group title: 正在执行中 · N秒 while running, 执行工具 N 次 once closed, dsh's own title for a thinking-only group", () => {
  const { groupTitle, formatElapsed } = loadClient().__test;
  assert.equal(groupTitle({ running: true, tools: 0, elapsedMs: 400 }, tr), "正在执行中", "no 0秒");
  assert.equal(groupTitle({ running: true, tools: 2, elapsedMs: 5200 }, tr), "正在执行中 · 5秒");
  assert.equal(groupTitle({ running: false, tools: 10, elapsedMs: 0 }, tr), "执行工具 10 次");
  assert.equal(groupTitle({ running: false, tools: 0, elapsedMs: 0 }, tr), null);
  assert.equal(formatElapsed(59_999, tr), "59秒");
  assert.equal(formatElapsed(65_000, tr), "1分5秒");
  assert.equal(formatElapsed(-5, tr), "0秒");
});

test("decorateGroups: counts the group's tool-call rows, ticks seconds from when it was first seen running, marks it running, and clears up when it closes", () => {
  const { decorateGroups } = loadClient().__test;
  const shimmer = el();
  const header = el({}, { "[data-shimmer]": [shimmer] });
  const tools = [el(), el(), el()];
  const root = el({ "data-chat-group-key": "g1" }, { [HEADER]: [header], [TOOLS]: tools });
  const scope = el({}, { "[data-step-process]": [root] });
  const starts = new Map();
  assert.deepEqual(decorateGroups(scope, { now: 1000, starts, t: tr }), { running: true });
  assert.equal(header.getAttribute("data-qiao-title"), "正在执行中");
  assert.equal(root.getAttribute("data-qiao-running"), "", "running: marked");
  decorateGroups(scope, { now: 8300, starts, t: tr });
  assert.equal(header.getAttribute("data-qiao-title"), "正在执行中 · 7秒", "seconds since first seen");
  // the shimmer goes away: the group closed
  const closedHeader = el();
  const closedRoot = el({ "data-chat-group-key": "g1" }, { [HEADER]: [closedHeader], [TOOLS]: tools });
  assert.deepEqual(decorateGroups(el({}, { "[data-step-process]": [closedRoot] }), { now: 9000, starts, t: tr }), { running: false });
  assert.equal(closedRoot.hasAttribute("data-qiao-running"), false, "finished: back to dsh's collapsed group");
  assert.equal(closedHeader.getAttribute("data-qiao-title"), "执行工具 3 次");
  assert.equal(starts.has("g1"), false, "a closed group forgets its start");
  // a thinking-only group keeps dsh's header
  const quiet = el({ "data-qiao-title": "old" });
  decorateGroups(el({}, { "[data-step-process]": [el({ "data-chat-group-key": "g2" }, { [HEADER]: [quiet] })] }), { now: 1, starts, t: tr });
  assert.equal(quiet.hasAttribute("data-qiao-title"), false);
  // no header (dsh changed its structure): left alone
  assert.deepEqual(decorateGroups(el({}, { "[data-step-process]": [el()] }), { now: 1, starts, t: tr }), { running: false });
});

test("decorateGroups: a running thinking row's title (and its shimmer copy) reads 思考中; a finished one goes back to dsh's 已思考", () => {
  const { decorateGroups } = loadClient().__test;
  const title = el();
  const copy = el();
  const sep = el();
  sep.previousElementSibling = title;
  const sepCopy = el();
  sepCopy.previousElementSibling = copy;
  const row = el({ "data-variant": "think", "data-state": "running" }, { "[data-disclosure-row] [data-shimmer-decoration]": [sep, sepCopy] });
  const scope = el({}, { "[data-variant='think']": [row] });
  decorateGroups(scope, { now: 0, starts: new Map(), t: tr });
  assert.equal(title.getAttribute("data-qiao-title"), "思考中");
  assert.equal(copy.getAttribute("data-qiao-title"), "思考中");
  row.setAttribute("data-state", "ok");
  decorateGroups(scope, { now: 0, starts: new Map(), t: tr });
  assert.equal(title.hasAttribute("data-qiao-title"), false);
});

test("工作步骤展示: standard / detailed running headers carry what dsh says is running (after the seconds); compact has none", () => {
  const { runningDetail, groupTitle, decorateGroups } = loadClient().__test;
  // dsh 只在 liveProcessDetail（标准、详细）时把正在跑的内容接在活动名后面（message.turnProcess.separator = " · "）
  assert.equal(runningDetail("正在执行中 · npm test -- --watch"), "npm test -- --watch");
  assert.equal(runningDetail("正在执行中 · git log · head"), "git log · head", "only the first separator splits");
  assert.equal(runningDetail("正在执行中"), "", "compact: dsh adds nothing");
  assert.equal(runningDetail(undefined), "");
  assert.equal(groupTitle({ running: true, tools: 1, elapsedMs: 5200, detail: "src/a.ts" }, tr), "正在执行中 · 5秒 · src/a.ts");
  assert.equal(groupTitle({ running: true, tools: 1, elapsedMs: 200, detail: "src/a.ts" }, tr), "正在执行中 · src/a.ts");
  assert.equal(groupTitle({ running: false, tools: 2, elapsedMs: 0, detail: "src/a.ts" }, tr), "执行工具 2 次", "finished: same in every mode (dsh's closed title does not vary by mode either)");
  // DOM: 流光层的第一个子元素是标题本身（后面是装饰复本）
  const header = (title) => el({}, { "[data-shimmer]": [Object.assign(el(), { firstElementChild: { textContent: title } })] });
  const standard = header("正在执行中 · npm test");
  decorateGroups(el({}, { "[data-step-process]": [el({ "data-chat-group-key": "s" }, { [HEADER]: [standard] })] }), { now: 0, starts: new Map(), t: tr });
  assert.equal(standard.getAttribute("data-qiao-title"), "正在执行中 · npm test");
  const compact = header("正在执行中");
  decorateGroups(el({}, { "[data-step-process]": [el({ "data-chat-group-key": "c" }, { [HEADER]: [compact] })] }), { now: 0, starts: new Map(), t: tr });
  assert.equal(compact.getAttribute("data-qiao-title"), "正在执行中");
});

test("工作步骤展示: 详细 opens dsh's own disclosure (so it stays capped, scrolls inside and can be folded) — no CSS forcing the body open", () => {
  const source = readFileSync(join(PLUGIN, "client.js"), "utf8");
  assert.equal(/"[^"]*\[data-qiao-running\][^"]*\{/.test(source), false, "no rule keyed on our running mark");
  assert.equal(/\[data-step-process-body\][^"]*\{[^"}]*max-height:none/.test(source), false, "dsh's min(400px,50vh) cap is left alone");
});

test("autoOpenRunning's click gives the focus back: dsh's group header focuses itself, the composer keeps typing", () => {
  const { clickKeepingFocus } = loadClient().__test;
  const doc = { activeElement: null, body: { tag: "body" } };
  const makeHeader = () => {
    const header = { ownerDocument: doc, clicks: 0, blurred: 0 };
    header.click = () => { header.clicks++; doc.activeElement = header; };
    header.blur = () => { header.blurred++; doc.activeElement = doc.body; };
    return header;
  };
  // Enter in the composer sends; the running group opens; the composer keeps the focus.
  const composer = { isConnected: true, focused: 0, focus(options) { this.focused++; this.options = options; doc.activeElement = composer; } };
  doc.activeElement = composer;
  const header = makeHeader();
  clickKeepingFocus(header);
  assert.equal(header.clicks, 1);
  assert.equal(doc.activeElement, composer);
  assert.deepEqual(composer.options, { preventScroll: true });
  // Nothing had the focus: the header lets it go instead of showing a ring.
  doc.activeElement = doc.body;
  const lone = makeHeader();
  clickKeepingFocus(lone);
  assert.equal(lone.blurred, 1);
  assert.equal(doc.activeElement, doc.body);
  // The user was on the header itself (Tab, Enter): left alone.
  const own = makeHeader();
  doc.activeElement = own;
  clickKeepingFocus(own);
  assert.equal(own.blurred, 0);
  assert.equal(doc.activeElement, own);
});

test("autoOpenRunning: clicks a running group open once on 详细, leaves a folded one folded, shuts what it opened when the group finishes", () => {
  const { autoOpenRunning } = loadClient().__test;
  const shimmer = el();
  const make = (live, expanded) => {
    const header = el({ "aria-expanded": String(expanded) }, live ? { "[data-shimmer]": [shimmer] } : {});
    header.clicks = 0;
    header.click = () => { header.clicks++; header.setAttribute("aria-expanded", String(header.getAttribute("aria-expanded") !== "true")); };
    return header;
  };
  const scopeOf = (header, key = "g1") => el({}, { "[data-step-process]": [el({ "data-chat-group-key": key }, { [HEADER]: [header] })] });
  const state = { seen: new Set(), opened: new Set(), shut: new Set() };
  // 标准 / 简洁: never opened
  const off = make(true, false);
  autoOpenRunning(scopeOf(off, "x"), state, false);
  assert.equal(off.clicks, 0);
  // 详细: opened once
  const h = make(true, false);
  autoOpenRunning(scopeOf(h), state, true);
  assert.equal(h.clicks, 1);
  assert.equal(h.getAttribute("aria-expanded"), "true");
  // the user folds it (dsh toggles; our listener forgets it): not reopened
  h.setAttribute("aria-expanded", "false");
  state.opened.delete("g1");
  autoOpenRunning(scopeOf(h), state, true);
  assert.equal(h.clicks, 1, "a folded running group stays folded");
  // a group we opened and the user left alone: shut when it finishes, reopened if it runs again
  const g = make(true, false);
  autoOpenRunning(scopeOf(g, "g2"), state, true);
  const done = make(false, true);
  autoOpenRunning(scopeOf(done, "g2"), state, true);
  assert.equal(done.clicks, 1);
  assert.equal(done.getAttribute("aria-expanded"), "false");
  const again = make(true, false);
  autoOpenRunning(scopeOf(again, "g2"), state, true);
  assert.equal(again.clicks, 1, "shimmer blinked off between steps: opened again");
  // already open when first seen (dsh opened it): nothing to do, and not shut later
  const pre = make(true, true);
  autoOpenRunning(scopeOf(pre, "g3"), state, true);
  const preDone = make(false, true);
  autoOpenRunning(scopeOf(preDone, "g3"), state, true);
  assert.equal(pre.clicks + preDone.clicks, 0);
});

test("watchGroups: nothing without a DOM; with one it observes only dsh's attributes, ticks while a group runs, and cleans up", async () => {
  const { watchGroups } = loadClient().__test;
  assert.equal(typeof watchGroups(tr, {}), "function", "no document: a no-op disposer");
  let observed;
  let disconnected = false;
  class Observer {
    constructor(fn) { this.fn = fn; }
    observe(target, options) { observed = { target, options }; }
    disconnect() { disconnected = true; }
  }
  const marked = el({ "data-qiao-title": "x" });
  const body = {};
  const doc = { body, querySelectorAll: (selector) => (selector === "[data-qiao-title]" ? [marked] : []) };
  const stop = watchGroups(tr, { document: doc, MutationObserver: Observer });
  assert.equal(observed.target, body);
  assert.deepEqual(observed.options.attributeFilter, ["data-shimmer", "data-state", "hidden"], "never its own data-qiao-* (no feedback loop)");
  await new Promise((resolve) => setTimeout(resolve, 150));
  stop();
  assert.ok(disconnected);
  assert.equal(marked.attrs.size, 0, "our attributes are taken off again");
});

test("watchGroups: a group added to the page is retitled inside the observer callback (before paint), other changes wait", async () => {
  const { watchGroups } = loadClient().__test;
  let callback;
  class Observer {
    constructor(fn) { callback = fn; }
    observe() {}
    disconnect() {}
  }
  let scans = 0;
  const doc = { body: {}, querySelectorAll: (selector) => { if (selector !== "[data-qiao-title]") scans++; return []; } };
  const stop = watchGroups(tr, { document: doc, MutationObserver: Observer });
  await new Promise((resolve) => setTimeout(resolve, 150));
  const before = scans;
  // 一个新挂上的组（元素里含组根）：当场扫，不等计时器
  const group = { nodeType: 1, matches: () => false, querySelector: () => ({}) };
  callback([{ type: "childList", addedNodes: [group] }]);
  assert.ok(scans > before, "scanned synchronously");
  // 只是文字节点 / 属性变化：不当场扫
  const after = scans;
  callback([{ type: "childList", addedNodes: [{ nodeType: 3 }] }, { type: "attributes", addedNodes: [] }]);
  assert.equal(scans, after, "debounced");
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.ok(scans > after, "then scanned once the timer fires");
  stop();
});

test("group header copy: every running activity reads 正在执行中, 思考 reads 已思考, and the masks come from qiao-ui's icon paths", () => {
  const { CHAT_TEXT, DICTS, iconMask } = loadClient().__test;
  for (const activity of ["thinking", "read", "commands", "edit", "tools"]) {
    assert.equal(CHAT_TEXT[`message.stepProcess.${activity}`], "group.running");
    if (activity !== "thinking") assert.equal(CHAT_TEXT[`message.stepProcess.prepare.${activity}`], "group.running");
  }
  assert.equal("message.stepProcess.prepare.thinking" in CHAT_TEXT, false, "dsh has no prepare.thinking (it uses prepare.tools)");
  assert.equal(CHAT_TEXT["message.stepProcess.questions"], "group.questions", "waiting on the user keeps its own words");
  assert.equal(CHAT_TEXT["message.think"], "think.done");
  assert.equal(DICTS.zh["think.done"], "已思考");
  assert.deepEqual(Object.keys(DICTS.zh).sort(), Object.keys(DICTS.en).sort());
  const Ok = Object.assign(() => null, { paths: [["circle", { cx: 8, cy: 8, r: 6 }], "M5.5 8.2l1.7 1.7 3.3-3.6"], sw: 1.5, vb: 16 });
  const svg = decodeURIComponent(iconMask(Ok).slice('url("data:image/svg+xml,'.length, -2));
  assert.match(svg, /<circle cx="8" cy="8" r="6"\/><path d="M5\.5 8\.2l1\.7 1\.7 3\.3-3\.6"\/>/);
  assert.match(svg, /stroke-width="1\.5"/);
  assert.match(svg, /viewBox="0 0 16 16"/, "qiao-ui keeps vb as one number");
  assert.equal(iconMask("Icon.Ok"), "none", "no paths (stub icon): no mask");
});

test("resumeFollow: for 1.5 s after a card is answered, whenever the list is not following and dsh shows 回到底部, press it (then wait 300 ms)", () => {
  const { resumeFollow } = loadClient().__test;
  let clock = 0;
  const queue = [];
  let clicked = 0;
  let following = true;
  let button = false;
  const env = {
    performance: { now: () => clock },
    requestAnimationFrame: (fn) => queue.push(fn),
    document: {
      querySelector: (sel) => {
        if (sel.includes("[data-chat-following-tail]")) return following ? {} : null;
        if (sel.endsWith(">button")) return button ? { click: () => { clicked++; } } : null;
        return null;
      },
    },
  };
  const frames = (n) => {
    for (let i = 0; i < n && queue.length > 0; i++) {
      clock += 16;
      queue.shift()();
    }
  };
  resumeFollow(env);
  frames(5);
  assert.equal(clicked, 0, "still following right after the answer: nothing to do");
  following = false;
  button = true;
  frames(1);
  assert.equal(clicked, 1, "dsh dropped the follow a few frames later: pressed 回到底部");
  frames(5);
  assert.equal(clicked, 1, "waits while dsh's return runs");
  frames(20);
  assert.equal(clicked, 2, "still not following after 300 ms: pressed again");
  frames(200);
  assert.equal(queue.length, 0, "stops looking after 1.5 s");
  assert.doesNotThrow(() => resumeFollow({}), "no browser APIs: no-op");
});


test("the forced scrollbar stays off full-page views under the composer (轨迹, 统计)", () => {
  const source = readFileSync(join(PLUGIN, "client.js"), "utf8");
  assert.ok(source.includes('"[data-conversation-scroll][data-conversation-scroll]:not(:has([data-conversation-composer-overlay])){overflow-y:scroll;overscroll-behavior-y:none}"'));
  assert.ok(!source.includes('"[data-conversation-scroll][data-conversation-scroll]{overflow-y:scroll'), "no unscoped copy left");
});

test("代码字体 / 代码字号: the tool rows' monospace content follows dsh's code font vars, scoped to this plugin's rows", () => {
  const source = readFileSync(join(PLUGIN, "client.js"), "utf8");
  const css = (selector) => {
    const i = source.indexOf(`"${selector}{`);
    assert.ok(i >= 0, selector);
    return source.slice(i, source.indexOf('" +', i));
  };
  const vars = css(".qac-act,.qac-code,.qac-think");
  assert.match(vars, /--qac-mono:var\(--ds-font-family-code,ui-monospace/);
  assert.match(vars, /--qac-code-size:var\(--dsw-font-markdown-code-block-small-font-size,var\(--dsh-code-font-size,11px\)\)/, "dsh's ToolRow size: code-block-small");
  assert.match(vars, /--qac-code-lh:var\(--dsw-font-markdown-code-block-small-line-height,/);
  assert.match(vars, /--qu-font-mono:var\(--qac-mono\)/, "qiao-ui's CodeBlock inside picks it up");
  assert.ok(!/--qac-mono:[^;]*--qu-font-mono/.test(vars), "no self-reference through --qu-font-mono");
  assert.match(css(".qac-act .qu-codeblock-pre"), /font-size:var\(--qac-code-size\);line-height:var\(--qac-code-lh\)/, "terminal output / read lines");
  for (const selector of [".qac-chip", ".qac-cmd-tx", ".qac-match", ".qac-path", ".qac-pre", ".qac-code-head", ".qac-match-file>.qac-link"]) {
    assert.match(css(selector), /font-family:var\(--qac-mono\);font-size:var\(--qac-code-size\)/, selector);
  }
  assert.ok(!/\.qac-[a-z-]+\{[^"]*font-family:var\(--qu-font-mono\)/.test(source), "no row still on qiao-ui's fixed mono");
  assert.ok(!/(^|")\s*:root[^"]*--qu-font-mono/.test(source), "qiao-ui stays untouched globally");
});

test("网页链接默认打开方式: web links in tool rows go through dsh's openExternalLink on a plain left click, like Agent markdown links", () => {
  const { externalLinkClick } = loadClient().__test;
  const opened = [];
  const click = externalLinkClick((url) => opened.push(url));
  const ev = (extra = {}) => ({ button: 0, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...extra });
  const plain = ev();
  click("https://example.com/a")(plain);
  assert.deepEqual(opened, ["https://example.com/a"]);
  assert.ok(plain.prevented && plain.stopped, "no target=_blank navigation, no row toggle");
  for (const mod of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
    const e = ev(mod);
    click("https://example.com/b")(e);
    assert.equal(e.prevented, false, JSON.stringify(mod));
  }
  const file = ev();
  click("file:///etc/passwd")(file);
  assert.equal(file.prevented, false, "only http(s), as dsh's markdown");
  assert.deepEqual(opened, ["https://example.com/a"]);
  const none = ev();
  externalLinkClick(undefined)("https://example.com/c")(none);
  assert.ok(!none.prevented && none.stopped, "outside dsh's chat: a plain _blank link");
});

test("网页链接默认打开方式: the web_fetch url chip and web_search sources use the delegate from dsh's ChatView", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const opened = [];
  const primitives = { useMarkdownDelegate: () => ({ openExternalLink: (url) => opened.push(url) }) };
  const Row = client.__test.createToolRow({ t: (key) => ({ "tool.webFetch.done": "打开网页 {url}" })[key] ?? key, primitives });
  const ev = { button: 0, preventDefault() { this.prevented = true; }, stopPropagation() {} };
  const fetchRow = runtime.render(Row, { toolName: "web_fetch", block: settled("web_fetch", { url: "https://example.com/doc" }, {}), useDisclosure: () => ({ expanded: false, toggle() {} }) });
  const chip = [...walk(fetchRow)].find((n) => n.type === "ui.Link");
  assert.equal(chip.props.href, "https://example.com/doc");
  chip.props.onClick(ev);
  assert.deepEqual(opened, ["https://example.com/doc"]);
  assert.ok(ev.prevented);
  runtime.reset();
  const sources = { sources: [{ url: "https://a.example/x", title: "A" }] };
  const searchRow = runtime.render(Row, { toolName: "web_search", block: settled("web_search", { query: "q" }, { meta: sources }), useDisclosure: () => ({ expanded: true, toggle() {} }) });
  const body = searchRow.props.children[1];
  const detail = body.props.children[0];
  const tree = detail.type(detail.props);
  const link = [...walk(tree)].find((n) => n.type === "ui.Link");
  assert.equal(link.props.href, "https://a.example/x");
  link.props.onClick({ ...ev });
  assert.deepEqual(opened, ["https://example.com/doc", "https://a.example/x"]);
});

test("a step toggle focused by a mouse click draws no ring; one reached by Tab does (WebKit treats dsh's focus() as keyboard focus)", () => {
  const listeners = {};
  const doc = { addEventListener: (type, fn) => { listeners[type] = fn; }, removeEventListener: (type) => { delete listeners[type]; } };
  const attrs = new Set();
  const button = { setAttribute: (name) => attrs.add(name), removeAttribute: (name) => attrs.delete(name), matches: (sel) => sel === "button[data-process-activity]", closest: (sel) => (sel === "button[data-process-activity]" ? button : null) };
  const dispose = loadClient().__test.watchPointerFocus(doc);
  listeners.pointerdown({ target: { closest: () => button } });
  assert.ok(attrs.has("data-qiao-pointer-focus"));
  listeners.focusout({ target: button });
  assert.ok(!attrs.has("data-qiao-pointer-focus"));
  listeners.pointerdown({ target: { closest: () => null } });
  assert.ok(!attrs.has("data-qiao-pointer-focus"), "clicks elsewhere mark nothing");
  dispose();
  assert.deepEqual(Object.keys(listeners), []);
});

test("用户消息：末尾的引用（qiao.refs 的 <qiao-ref>）从正文里拿出来另画；没有引用服务、没有引用时原样", () => {
  const { splitUserRefs } = loadClient().__test;
  const props = { content: { text: "> <qiao-ref kind=\"video.clip\" label=\"shot1\">clip</qiao-ref>\n\n往上挪", attachments: [], extraBlocks: [] }, facts: {}, interactive: true };
  const kit = { split: (text) => (text.includes("<qiao-ref") ? { body: "往上挪", refs: [{ kind: "video.clip", label: "shot1", text: "clip" }] } : { body: text, refs: [] }) };
  const got = splitUserRefs(props, kit);
  assert.equal(got.props.content.text, "往上挪");
  assert.deepEqual(got.refs, [{ kind: "video.clip", label: "shot1", text: "clip" }]);
  assert.equal(got.props.interactive, true);
  assert.equal(props.content.text.startsWith(">"), true, "不改原来的入参");
  assert.equal(splitUserRefs(props, null).props, props);
  const plain = { ...props, content: { ...props.content, text: "普通" } };
  assert.equal(splitUserRefs(plain, kit).props, plain);
});

test("Qiao 自己的工具写中文名：名字 + 一个参数做灰字，展开里留原名", () => {
  const { toolModel } = loadClient().__test;
  const open = toolModel("browser_tab_open", started("browser_tab_open", { url: "https://example.com/a" }), ENV);
  assert.equal(open.kind, "named");
  assert.equal(open.line, "tool.named");
  assert.equal(open.slots.title, "打开网页");
  assert.equal(open.slots.task, "https://example.com/a");
  const en = toolModel("recall", started("recall", { query: "定价" }), { ...ENV, lang: "en" });
  assert.equal(en.slots.title, "Recall");
  const done = toolModel("im_send", settled("im_send", { target: "运营群", text: "hi" }, { content: text("sent") }), ENV);
  assert.equal(done.slots.title, "发消息");
  assert.equal(done.slots.task, "运营群");
  assert.match(done.detail.text, /^im_send\n\n\{"target":"运营群"/);
  assert.match(done.detail.text, /sent$/);
});

test("Qiao 注册的工具都有中文名（别的插件画的除外）", () => {
  const { NAMED_TOOLS } = loadClient().__test;
  // 12-16 从真实 Agent / Bot 会话的工具清单里取的 Qiao 自己的工具（dsh 的、知识库、视频、workbench_open/install 另有行）
  const own = "ack add_mcp_server ask_user attach_capability browser_tab_act browser_tab_close browser_tab_credential browser_tab_extract browser_tab_handoff browser_tab_observe browser_tab_open browser_tab_run browser_tab_screenshot browser_tab_wait calendar_create calendar_delete calendar_list calendar_update create_bot create_group delete_bot delete_capability delete_group detach_capability dingtalk_cli dsh_im_group_file dsh_im_group_history dsh_im_return_file feishu_cli finalize_group forget im_send im_targets leave_running list_bot_models list_bots list_capabilities list_devices list_mcp_resource_templates list_mcp_resources load_tools load_workspace_dependencies message_bot message_remote_bot move_to_new_project my_activity oa_guide phone_act phone_list phone_screen phone_wait plugin_manager post_to_group qiao_search read_group_chat read_mcp_resource read_own_chat recall remember save_capability set_team_folder show_view stop timeline_pull timeline_read timeline_reply timeline_tree update_bot update_group wait_for_user workbench_inspect workbench_make working_directory".split(" ");
  assert.deepEqual(own.filter((name) => NAMED_TOOLS[name] === undefined), []);
});

test("工作台页面工具：按工作台清单登记，写「工作台名 · 工具名」；workbench_inspect 写工作台名和做什么", () => {
  const { toolModel, namedTitle, namedTools } = loadClient().__test;
  assert.equal(toolModel("board_add_card", started("board_add_card", {}), ENV), null, "not registered yet");
  namedTools.setPacks([{ id: "board", label: "看板" }]);
  namedTools.extra.set("board_add_card", { zh: "往看板加一张卡片", en: "往看板加一张卡片", pack: "看板" });
  assert.equal(namedTitle("board_add_card"), "看板 · 往看板加一张卡片");
  assert.equal(toolModel("board_add_card", started("board_add_card", { title: "x" }), ENV).slots.title, "看板 · 往看板加一张卡片");
  assert.equal(toolModel("workbench_inspect", started("workbench_inspect", { kind: "board", op: "act" }), ENV).slots.task, "「看板」 · 点按钮、填表");
});

test("预填：斜杠命令放最前面、用户先打的字接在后面；普通的话追加；空输入框照常", async () => {
  const { createPrefill } = loadClient().__test;
  const calls = [];
  let draft = "";
  const prefill = createPrefill({ startSession: (ws, options) => calls.push([ws, options]), draftIn: async (ws) => (assert.equal(ws, "w1"), draft), currentWorkspace: () => "w1" });
  await prefill("w1", "/create-workbench 帮我做一个工作台：");
  draft = "记账的，按月看";
  await prefill(undefined, "/create-workbench 帮我做一个工作台：");
  draft = "/skill-creator 旧的话";
  await prefill(undefined, "/skill-creator 修改技能 a：");
  draft = "x";
  await prefill(undefined, "/skill-creator 技能 a 没有生效。请修复。");
  await prefill(undefined, "我想添加一个 MCP 服务器");
  assert.deepEqual(calls, [
    ["w1", { prompt: "/create-workbench 帮我做一个工作台：", whenDraftExists: "replace" }],
    ["w1", { prompt: "/create-workbench 帮我做一个工作台：记账的，按月看", whenDraftExists: "replace" }],
    ["w1", { prompt: "/skill-creator 修改技能 a：旧的话", whenDraftExists: "replace" }],
    ["w1", { prompt: "/skill-creator 技能 a 没有生效。请修复。\n\nx", whenDraftExists: "replace" }],
    [undefined, { prompt: "我想添加一个 MCP 服务器", whenDraftExists: "append" }],
  ]);
});

test("预填：读不到草稿就照 dsh 原样（整段换成预填）", async () => {
  const { createPrefill } = loadClient().__test;
  const calls = [];
  const prefill = createPrefill({ startSession: (ws, options) => calls.push([ws, options]), draftIn: async () => { throw new Error("no"); }, currentWorkspace: () => undefined });
  await prefill(undefined, "/create-workbench ");
  assert.deepEqual(calls, [[undefined, { prompt: "/create-workbench ", whenDraftExists: "replace" }]]);
});
