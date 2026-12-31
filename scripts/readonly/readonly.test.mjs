// 只读 mode (agent preset readonly, host gates spec 2026-11-25 §3): the preset row, the whitelist, the host's denial.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/readonly/readonly.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parseYAML } from "../dsh-compat/runtime.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGINS = join(ROOT, "internal/app/plugins");
const { READONLY_HIDDEN_SECTIONS, READONLY_TOOLS, allowList, decideReadonly, isReadonlyTool, stripReadonlySections } = await import(join(PLUGINS, "dsh-qiao-guard/lib/readonly.js"));
const guard = await import(join(PLUGINS, "dsh-qiao-guard/index.js"));
const { STOCK_PERSONA } = await import(join(PLUGINS, "dsh-qiao-brand/index.js"));

const rows = parseYAML(readFileSync(join(ROOT, "internal/app/qiao.patch.yml"), "utf8"));
const preset = rows.flatMap((row) => row.insert ?? []).find((row) => row.id === "preset-readonly");

test("the preset is named 聊天模式 and sits beside Standard, Batch and Creator", () => {
  assert.ok(preset, "qiao.patch.yml inserts preset-readonly");
  assert.equal(preset.name, "@deepseek-ai/dsh-agent-preset");
  assert.equal(preset.config.id, "readonly");
  assert.equal(preset.config.name, "聊天模式");
  assert.ok(preset.config.order > 2 && preset.config.order < 4, "after Batch (2), before Creator (4)");
  assert.match(preset.config.description, /不会改动任何东西/);
});

test("the preset's rows carry only read-only tools", () => {
  const ids = preset.config.plugins.map((row) => row.id);
  assert.deepEqual(ids, ["persona", "agent-instructions", "time-context", "tool-fs", "tool-fs-search", "compaction", "tool-ask-user", "tool-web"]);
  const fs = preset.config.plugins.find((row) => row.id === "tool-fs").config;
  assert.deepEqual({ write: fs.write, edit: fs.edit, applyPatch: fs.applyPatch, read: fs.read, readImage: fs.readImage }, { write: false, edit: false, applyPatch: false, read: true, readImage: true });
  const names = JSON.stringify(preset.config.plugins);
  for (const banned of ["tool-bash", "tool-pwsh", "tool-subagent", "tool-skill", "tool-present", "tool-document", "tool-jobs", "tool-schedule", "tool-todo", "tool-executor-ptc", "plugin-manager"]) {
    assert.doesNotMatch(names, new RegExp(banned), banned);
  }
});

test("the persona names 聊天 mode as read-only, points to Standard mode, and is not the line dsh-qiao-brand swaps", () => {
  const prefix = preset.config.plugins.find((row) => row.id === "persona").config.prefix;
  assert.notEqual(prefix.trim(), STOCK_PERSONA);
  assert.match(prefix, /^You are an AI assistant powered by the \{\{model\}\} model/);
  assert.match(prefix, /聊天 \(Chat\) mode, which is read-only/);
  assert.match(prefix, /标准 \(Standard\) mode/);
  assert.match(prefix, /never say anything was saved or generated/);
});

test("the whitelist: reads, searches, kb lookups, memory lookups, session search; no writer", () => {
  for (const name of ["read", "read_image", "glob", "grep", "web_search", "web_fetch", "mcp__qiao__search_knowledge", "mcp__qiao__memory_recall", "session_search"]) assert.ok(isReadonlyTool(name), name);
  for (const name of ["write", "edit", "apply_patch", "bash", "pwsh", "run_code", "subagent", "present", "document_render", "mcp__qiao__write_document", "mcp__qiao__create_upload",
    "mcp__qiao__memory_remember", "mcp__qiao__memory_forget", "mcp__qiao__delete_document", "mcp__qiao__feedback_submit", "browser_click", "calendar_create", "brand_new_tool"]) {
    assert.equal(isReadonlyTool(name), false, name);
  }
  assert.ok(Object.isFrozen(READONLY_TOOLS));
  assert.deepEqual(allowList(new Set(["read", "write", "grep"])), ["read", "grep"]);
});

test("the host denies anything off the list in 只读, and nothing in other modes", () => {
  const denied = decideReadonly({ name: "write" }, "readonly");
  assert.equal(denied.kind, "deny");
  assert.equal(denied.info.code, "qiao-guard/readonly");
  assert.match(denied.reason, /聊天 \(Chat\) mode, which is read-only, so write was not run/);
  assert.equal(decideReadonly({ name: "grep" }, "readonly"), undefined);
  assert.equal(decideReadonly({ name: "write" }, "standard"), undefined);
  assert.equal(decideReadonly({ name: "write" }, undefined), undefined);
});

function fakeGuardCtx(presets) {
  const handlers = {};
  const restricts = [];
  let effects = [];
  const tools = { schemas: (scope) => (scope === undefined ? ["read", "grep", "write", "bash", "mcp__qiao__search_knowledge", "mcp__qiao__create_upload"] : ["read"]).map((name) => ({ name })) };
  const ctx = {
    logger: { warn() {} },
    effect: (fn) => { effects.push(fn()); },
    inject: (names, fn) => {
      if (names[0] === "agentPresets") fn({ agentPresets: { presetForSession: (session) => presets.get(session.id) } });
      if (names[0] === "tools") fn({ tools, on: (event, f) => { handlers[event] = f; } });
    },
    on: (event, fn) => { handlers[event] = fn; },
  };
  guard.apply(ctx);
  const agent = (id) => ({ id, session: { id, header: {} }, ctx: { tools: { restrict: (filter) => { restricts.push({ id, ...filter }); return () => restricts.push({ id, lifted: true }); } } } });
  return { handlers, restricts, agent, dispose: () => { for (const d of effects) d?.(); effects = []; } };
}

test("guard: a 只读 agent gets the whitelist as its allow list, once per change; leaving 只读 lifts it", async () => {
  const presets = new Map([["r", "readonly"], ["s", "standard"]]);
  const { handlers, restricts, agent, dispose } = fakeGuardCtx(presets);
  try {
    const r = agent("r");
    handlers["agent/created"]({ agent: r });
    handlers["agent/inbox/claimed"]({ agent: r });
    assert.deepEqual(restricts, [{ id: "r", allow: ["read", "grep", "mcp__qiao__search_knowledge"] }]);
    handlers["agent/created"]({ agent: agent("s") });
    assert.equal(restricts.length, 1, "Standard sessions are not restricted");
    presets.set("r", "standard");
    handlers["agent/inbox/claimed"]({ agent: r });
    assert.deepEqual(restricts.at(-1), { id: "r", lifted: true });
    const next = () => Promise.resolve({ kind: "allow" });
    presets.set("r", "readonly");
    assert.equal((await handlers["tools/pre-execute"]({ name: "bash", arguments: { command: "ls" }, agent: r }, next)).info.code, "qiao-guard/readonly");
    assert.deepEqual(await handlers["tools/pre-execute"]({ name: "grep", agent: r }, next), { kind: "allow" });
    // Other plugins can ask first whether the guard will deny a call.
    assert.equal(globalThis[guard.GUARD].denies({ name: "mcp__qiao__create_upload", agent: r }), true);
    assert.equal(globalThis[guard.GUARD].denies({ name: "web_search", agent: r }), false);
  } finally {
    dispose();
  }
  assert.equal(globalThis[guard.GUARD], undefined, "the host api goes away with the plugin");
});

test("聊天 mode drops the computer-use guide from the prompt (cua_run_code escapes restrict on dsh 0.3)", () => {
  assert.deepEqual(READONLY_HIDDEN_SECTIONS, ["computer-use:dsh-cua"]);
  const out = stripReadonlySections({ sections: [{ name: "qiao:identity", text: "a" }, { name: "computer-use:dsh-cua", text: "long" }] });
  assert.deepEqual(out.sections.map((s) => s.name), ["qiao:identity"]);
  assert.equal(stripReadonlySections(undefined), undefined);
});
