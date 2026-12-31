// dsh-qiao-brand's prompt parts (Agent spec 2026-11-25 §A1, §A2).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/brand/brand.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const brand = await import(join(ROOT, "internal/app/plugins/dsh-qiao-brand/index.js"));
const { AGENT_PERSONA, PERSONA_SECTION, RULES_PROMPT, RULES_SECTION, STOCK_PERSONA, rewriteAssembly } = brand;

const assembly = (persona = STOCK_PERSONA) => ({
  sections: [
    { name: PERSONA_SECTION, text: persona },
    { name: "qiao:identity", text: "You work inside Qiao", interpolate: false },
    { name: RULES_SECTION, text: RULES_PROMPT, interpolate: false },
  ],
  contexts: [],
  variables: { model: "deepseek-v4.1-flash" },
});

test("the how-to-work rules stay under 1.5 KB with one level of emphasis", () => {
  assert.ok(Buffer.byteLength(RULES_PROMPT) <= 1536, `${Buffer.byteLength(RULES_PROMPT)} bytes`);
  assert.doesNotMatch(RULES_PROMPT, /IMPORTANT|CRITICAL|MUST|NEVER/);
  // Five rules, each with a counter-example.
  const rules = RULES_PROMPT.split("\n").filter((line) => line.startsWith("- "));
  assert.equal(rules.length, 5);
  for (const rule of rules) assert.match(rule, /Not: /);
});

test("an Agent session gets the assistant persona in place of dsh's coding agent", () => {
  const out = rewriteAssembly(assembly());
  assert.equal(out.sections[0].text, AGENT_PERSONA);
  assert.match(AGENT_PERSONA, /\{\{model\}\}/);
  assert.ok(out.sections.some((section) => section.name === RULES_SECTION));
});

test("Creator mode's own persona and an expert persona are kept or used as given", () => {
  const creator = "You are a coding agent powered by the {{model}} model. You help the user customize DeepSeek Harness itself.";
  assert.equal(rewriteAssembly(assembly(creator)).sections[0].text, creator);
  assert.equal(rewriteAssembly(assembly(), { persona: "You write reports." }).sections[0].text, "You write reports.");
});

test("a subagent a Bot started counts as the Bot's", () => {
  const isBotId = (id) => id === "bot-1";
  assert.equal(brand.isBotAgent({ id: "bot-1", session: { id: "bot-1", header: {} } }, isBotId), true);
  assert.equal(brand.isBotAgent({ id: "c", session: { id: "c", header: { origin: "subagent", parentSession: "bot-1" } } }, isBotId), true);
  assert.equal(brand.isBotAgent({ id: "c", session: { id: "c", header: { origin: "subagent", parentSession: "a-1" } } }, isBotId), false);
  assert.equal(brand.isBotAgent({ id: "a-1", session: { id: "a-1", header: {} } }, isBotId), false);
});

test("a Bot session keeps dsh's persona and gets no Agent rules", () => {
  const out = rewriteAssembly(assembly(), { bot: true });
  assert.equal(out.sections[0].text, STOCK_PERSONA);
  assert.ok(!out.sections.some((section) => section.name === RULES_SECTION));
});

test("qiao.patch.yml's fallback persona is the same assistant line", () => {
  const patch = readFileSync(join(ROOT, "internal/app/qiao.patch.yml"), "utf8");
  const block = patch.split("- id: system-prompt\n")[1].split("\n\n")[0];
  const folded = block.split("personaPrefix: >-\n")[1].split("\n").map((line) => line.trim()).filter(Boolean).join(" ");
  assert.equal(folded, AGENT_PERSONA);
});
