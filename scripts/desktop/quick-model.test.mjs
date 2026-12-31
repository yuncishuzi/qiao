// dsh-qiao-desktop: which model quick input uses (lib/quick-model.js, Settings → 对话「快捷输入模型」) and its thinking gears
// (lib/gears.js: lowest by default, raised within a turn only after the host reports ✗ / 「⚠ 看起来没做成」 or the fast lane hands over, via agent.model.select).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/quick-model.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { baseLevel, checkChoice, levels, listOptions, quickRoute, readChoice, writeChoice } = await import(join(PLUGIN, "lib/quick-model.js"));
const { createGears, failedResult, raised } = await import(join(PLUGIN, "lib/gears.js"));
const { pickPlanner } = await import(join(PLUGIN, "lib/plan.js"));

const info = (...ids) => ({ reasoning: { efforts: ids.map((id) => ({ id })) } });

/** A fake dsh llm service: providers → models, model info by "provider/model". */
function fakeLlm(catalog, infos = {}) {
  return {
    listProviders: () => Object.keys(catalog).map((id) => ({ id, name: `${id} name` })),
    listModels: async (provider) => {
      if (!catalog[provider]) throw new Error("no such provider");
      return catalog[provider];
    },
    resolveModelInfo: async (provider, model) => infos[`${provider}/${model}`] ?? null,
  };
}

test("levels are ordered low to high, and the base is off when the model has it", () => {
  assert.deepEqual(levels(info("high", "off", "low")), ["off", "low", "high"]);
  assert.deepEqual(levels({ reasoning: { efforts: ["max", "low"] } }), ["low", "max"]);
  assert.deepEqual(levels(null), []);
  assert.equal(baseLevel(["off", "low", "high"]), "off");
  assert.equal(baseLevel(["low", "high", "max"]), "low");
  assert.equal(baseLevel([]), undefined);
});

test("the choice is stored per workspace file; broken or empty files mean default", () => {
  const dir = mkdtempSync(join(tmpdir(), "quick-model-"));
  try {
    const file = join(dir, "nested", "qiao-quick-model.json");
    assert.equal(readChoice(file), null);
    assert.deepEqual(writeChoice(file, { provider: "my-key", model: "gpt-x" }), { provider: "my-key", model: "gpt-x" });
    assert.deepEqual(readChoice(file), { provider: "my-key", model: "gpt-x" });
    assert.equal(writeChoice(file, null), null);
    assert.equal(readChoice(file), null);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), {});
    writeFileSync(file, "{not json");
    assert.equal(readChoice(file), null);
    assert.throws(() => writeChoice(file, { provider: "", model: "x" }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("settings options: every provider but debug and agents on this computer, text-only models left out", async () => {
  const llm = fakeLlm({
    "my-key": [{ id: "gpt-x", name: "GPT X" }, { id: "text-only", inputModalities: ["text"] }],
    "my-other": [{ id: "flash", name: "Flash", input: ["text", "image"] }],
    "qiao-debug": [{ id: "dbg" }],
    "local-agent": [{ id: "cli" }],
  });
  const options = await listOptions(llm);
  assert.deepEqual(options.map((o) => `${o.provider}/${o.id}`), ["my-key/gpt-x", "my-other/flash"]);
  assert.equal(options[0].providerName, "my-key name");
  assert.deepEqual(await listOptions(null), []);
});

test("route: the user's choice if it still qualifies, at its lowest thinking; else nothing (the default model stays)", async () => {
  const llm = fakeLlm(
    { "my-key": [{ id: "gpt-x" }, { id: "plain" }, { id: "blind", inputModalities: ["text"] }] },
    { "my-key/gpt-x": { reasoning: { efforts: [{ id: "low" }, { id: "high" }], defaultEffort: "high" } } },
  );
  const route = (model, provider = "my-key") => quickRoute({ choice: { provider, model }, llm });
  assert.deepEqual(await route("gpt-x"), { provider: "my-key", model: "gpt-x", reasoningEffort: "low", levels: ["low", "high"], defaultEffort: "high" });
  // a model without levels: no effort written
  assert.deepEqual(await route("plain"), { provider: "my-key", model: "plain", levels: [] });
  for (const gone of [await route("x", "gone"), await route("removed"), await route("blind"), await quickRoute({ choice: null, llm })]) assert.equal(gone, null);
});

test("checkChoice: the same rule as the settings list, so a stored choice that no longer qualifies counts as none", async () => {
  const llm = fakeLlm({ "my-key": [{ id: "gpt-x" }, { id: "text-only", inputModalities: ["text"] }], "qiao-debug": [{ id: "dbg" }] });
  assert.deepEqual(await checkChoice(llm, { provider: "my-key", model: "gpt-x" }), { provider: "my-key", model: "gpt-x" });
  for (const choice of [{ provider: "my-key", model: "text-only" }, { provider: "qiao-debug", model: "dbg" }, { provider: "gone", model: "x" }, { provider: "my-key", model: "removed" }, null]) assert.equal(await checkChoice(llm, choice), null);
});

test("failed results are the host's own ✗ lines and 「⚠ 看起来没做成」 only", () => {
  assert.equal(failedResult("✓ click 发送\n全部做完，已核对。"), false);
  assert.equal(failedResult("✓ click 发送\n✗ type: 找不到输入框"), true);
  // 批里没给权限、用户动了键盘：不算
  assert.equal(failedResult("✗ click 发送：SYSTEM_INPUT_DENIED: 用户没允许"), false);
  assert.equal(failedResult("✗ 画到一半停了：用户动了键盘或鼠标"), false);
  assert.equal(failedResult("✓ click 保存\n⚠ 看起来没做成（看了截图）：还弹着确认框"), true);
  // the user's hands on the keyboard / mouse: not about difficulty (like the fast lane's 「用户在操作」)
  assert.equal(failedResult("✗ click 发送；用户正在用键盘鼠标，没把窗口调到前面重做：跟用户说一声「先别动键盘鼠标」，再重试这一批"), false);
  // other warnings are hints, not failures
  assert.equal(failedResult("✓ click 好\n⚠ 这会儿读不出控件树，先看截图"), false);
  // the screen's own text that happens to contain ✗ is not a line the host wrote
  assert.equal(failedResult("界面：\n  按钮「✗ 关闭」"), false);
});

test("raised: one failure → low, two or more → high, nearest level above when missing, never lower, unknown current left alone", () => {
  const all = ["off", "low", "high", "max"];
  assert.equal(raised(all, 0, "off"), undefined);
  assert.equal(raised(all, 1, "off"), "low");
  assert.equal(raised(all, 2, "off"), "high");
  assert.equal(raised(all, 5, "off"), "high");
  assert.equal(raised(["off", "medium"], 1, "off"), "medium");
  assert.equal(raised(["low", "max"], 2, "low"), "max");
  assert.equal(raised(["off", "low"], 2, "off"), "low");
  assert.equal(raised(all, 1, "high"), undefined);
  assert.equal(raised([], 1, undefined), undefined);
  // no effort written = the model's default, which may well be high: not the lowest
  assert.equal(raised(all, 1, undefined), undefined);
  assert.equal(raised(all, 1, "weird"), undefined);
});

/**
 * A dsh-like Agent: model.current() / select() as dsh-agent's AgentModel (pending over last used), and one step's
 * preparation as dsh-agent-loop agent.ts prepareRequest: the selection is fixed first, then agent/request hooks run,
 * and a hook that proposes another reasoning effort throws.
 */
function fakeAgent(id, start) {
  let pending = null;
  let lastUsed = start;
  const selections = [];
  const hooks = [];
  let publishing = false;
  const agent = {
    session: { id },
    model: {
      current: () => ({ ...(pending ?? lastUsed) }),
      // dsh-session-store: a session/event observer cannot append to the session it is being told about
      select: (sel) => {
        if (publishing) throw new Error("session append cannot reenter");
        selections.push({ ...sel });
        pending = { ...sel };
      },
    },
    selections,
    /** Run fn as a session/event observer (e.g. turn/end). */
    publish(fn) {
      publishing = true;
      try { fn(); } finally { publishing = false; }
    },
    onRequest: (fn) => hooks.push(fn),
    /** One step: fix the selection, run agent/request, check like dsh 0.3.0, then "send" (pending becomes last used). */
    step() {
      const selection = agent.model.current();
      let config = { ...selection };
      for (const hook of hooks) config = hook(config);
      if (config.reasoningEffort !== selection.reasoningEffort) {
        throw new Error(`agent/request proposed reasoning effort "${config.reasoningEffort ?? "adapter default"}" after step preparation fixed "${selection.reasoningEffort ?? "adapter default"}"; use agent.model.select() before step preparation`);
      }
      lastUsed = selection;
      pending = null;
      return selection;
    },
  };
  return agent;
}

test("gears raise through agent.model.select before the next step, never through agent/request (dsh 0.3.0 rejects that)", async () => {
  const base = { provider: "qiao", model: "quick-1", reasoningEffort: "off" };
  const agent = fakeAgent("s1", base);
  const logs = [];
  // the real default: queueMicrotask
  const gears = createGears({ agentOf: (sid) => (sid === "s1" ? agent : undefined), log: (m) => logs.push(m) });
  // nothing to hook into agent/request any more
  assert.equal(gears.request, undefined);
  gears.setup("s1", { provider: "qiao", model: "quick-1", levels: ["off", "low", "high"], base: "off" });
  gears.turnStart("s1");
  assert.equal(agent.step().reasoningEffort, "off");
  gears.result("s1", "✓ click 好\n全部做完。");
  assert.equal(agent.step().reasoningEffort, "off");
  gears.result("s1", "✗ click: 没找到");
  assert.equal(agent.step().reasoningEffort, "low", "the next step runs on low, and the dsh check does not throw");
  gears.result("s1", "⚠ 看起来没做成：还弹着框");
  assert.equal(agent.step().reasoningEffort, "high");
  assert.equal(logs.length, 2);
  // turn end arrives as a session/event: a select there would throw; the restore runs after the notification
  agent.publish(() => gears.turnEnd("s1"));
  assert.equal(gears.count("s1"), 0);
  assert.equal(agent.model.current().reasoningEffort, "high", "not written inside the turn/end callback");
  await Promise.resolve();
  assert.equal(agent.step().reasoningEffort, "off");
  assert.deepEqual(agent.selections.map((s) => s.reasoningEffort), ["low", "high", "off"]);
});

test("gears: fast-lane handover counts only in the turn that takes it over; consent / the user's hands do not count", () => {
  const agent = fakeAgent("s1", { provider: "qiao", model: "quick-1", reasoningEffort: "off" });
  const gears = createGears({ agentOf: () => agent, defer: (fn) => fn() });
  gears.setup("s1", { provider: "qiao", model: "quick-1", levels: ["off", "low", "high"], base: "off" });
  gears.fastFailed("s1", "要确认");
  gears.fastFailed("s1", "用户在操作");
  gears.turnStart("s1", { fromHandoff: true });
  assert.equal(gears.count("s1"), 0);
  assert.equal(agent.step().reasoningEffort, "off");
  gears.turnEnd("s1");
  gears.fastFailed("s1", "卡住");
  gears.turnStart("s1", { fromHandoff: true });
  assert.equal(gears.count("s1"), 1);
  assert.equal(agent.step().reasoningEffort, "low");
  gears.turnEnd("s1");
  assert.equal(agent.step().reasoningEffort, "off");
  // two fast-lane runs before a turn takes over: still one failure (low, not high)
  gears.fastFailed("s1", "卡住");
  gears.fastFailed("s1", "出错");
  gears.turnStart("s1", { fromHandoff: true });
  assert.equal(gears.count("s1"), 1);
  gears.turnEnd("s1");
  // a fast-lane failure nobody took over is not carried into the next turn
  gears.fastFailed("s1", "出错");
  gears.turnStart("s1", { fromHandoff: false });
  assert.equal(gears.count("s1"), 0);
  assert.equal(agent.step().reasoningEffort, "off");
  // results outside a turn (a /do between turns, background work) do not count
  gears.result("s1", "✗ x", { inTurn: false });
  assert.equal(gears.count("s1"), 0);
});

test("gears leave alone: sessions quick input did not set up, a model the user switched to, an effort the user changed, unknown defaults", () => {
  const other = fakeAgent("s9", { provider: "qiao", model: "deepseek-v4.1-flash", reasoningEffort: "off" });
  const gears = createGears({ agentOf: (sid) => ({ s9: other })[sid], defer: (fn) => fn() });
  gears.result("s9", "✗ x");
  assert.equal(other.selections.length, 0, "not a quick-input session");
  gears.setup("s9", { provider: "qiao", model: "quick-1", levels: ["off", "low", "high"], base: "off" });
  gears.result("s9", "✗ x");
  assert.equal(other.selections.length, 0, "the user picked another model in the session");
  // no effort written and the model's default unknown: no raise; known default high: nothing to raise either
  const unset = fakeAgent("u", { provider: "my-key", model: "gpt-x" });
  const g3 = createGears({ agentOf: () => unset });
  g3.setup("u", { provider: "my-key", model: "gpt-x", levels: ["low", "high"] });
  g3.result("u", "✗ x");
  g3.setup("u", { provider: "my-key", model: "gpt-x", levels: ["low", "high"], defaultEffort: "high" });
  g3.result("u", "✗ x");
  assert.equal(unset.selections.length, 0);
  // the user changes the effort mid-turn: turn end does not put it back
  const mine = fakeAgent("m", { provider: "qiao", model: "quick-1", reasoningEffort: "off" });
  const g4 = createGears({ agentOf: () => mine, defer: (fn) => fn() });
  g4.setup("m", { provider: "qiao", model: "quick-1", levels: ["off", "low", "high"], base: "off" });
  g4.turnStart("m");
  g4.result("m", "✗ x");
  mine.model.select({ provider: "qiao", model: "quick-1", reasoningEffort: "high" });
  g4.turnEnd("m");
  assert.equal(mine.model.current().reasoningEffort, "high");
  // forget: archived sessions are dropped
  g4.forget("m");
  g4.result("m", "✗ x");
  assert.equal(g4.count("m"), 0);
});

test("planner: a quick-input session uses its own model even when the name does not look fast", () => {
  const current = { provider: "my-key", model: "gpt-x" };
  const small = { provider: "my-key", model: "small-flash" };
  assert.deepEqual(pickPlanner({ current, small, preferCurrent: true }), current);
  assert.deepEqual(pickPlanner({ current, small }), small);
});

test("desktop errors about the user's hands or a denied permission are not counted as failures", async () => {
  const { notHardError } = await import(join(PLUGIN, "index.js"));
  const { UserBusyError, StepError } = await import(join(PLUGIN, "lib/run.js"));
  assert.equal(notHardError(new UserBusyError("用户正在用键盘鼠标")), true);
  for (const code of ["USER_ACTIVE", "INPUT_GAP_TIMEOUT", "INPUT_BUSY", "APP_ACCESS_DENIED", "SYSTEM_INPUT_DENIED"]) {
    assert.equal(notHardError(Object.assign(new Error("x"), { code })), true, code);
    assert.equal(notHardError(Object.assign(new Error("x"), { info: { code } })), true, `${code} in info`);
  }
  assert.equal(notHardError(Object.assign(new Error("rejected"), { info: { name: "ApprovalError", code: "APPROVAL_REJECTED" } })), true);
  // 真实形状：driver.js 把 dsh 的审批被拒包成 DriverError(message, "APPROVAL_REJECTED")
  const { DriverError } = await import(join(PLUGIN, "lib/driver.js"));
  assert.equal(notHardError(new DriverError('the user rejected tool "cua_run_code"', "APPROVAL_REJECTED")), true);
  assert.equal(notHardError(new StepError("没找到窗口")), false);
  assert.equal(notHardError(Object.assign(new Error("x"), { code: "ELEMENT_NOT_FOUND" })), false);
});
