// Bundled skills load in steps: every session's skill list carries each description, the body loads when
// the skill is used, and the files the body links (references/, guides/, platforms/) only when it sends the
// agent there. Keep the always-loaded parts small and the links whole.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGINS = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins");

function skillFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) skillFiles(path, out);
    else if (name === "SKILL.md") out.push(path);
  }
  return out;
}

const skills = skillFiles(PLUGINS).map((path) => {
  const raw = readFileSync(path, "utf8");
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(raw);
  const description = /^description:\s*(.*)$/m.exec(m?.[1] ?? "")?.[1]?.replace(/^"(.*)"$/, "$1") ?? "";
  return { path, name: relative(PLUGINS, path), description, body: m ? raw.slice(m[0].length) : raw };
});

test("bundled skills are found", () => {
  assert.ok(skills.length >= 10, `found ${skills.length}`);
});

for (const skill of skills) {
  test(`${skill.name}: description and body stay small`, () => {
    // The description shows in every session; dsh cuts it at about 500 characters anyway.
    assert.ok(skill.description.length > 0 && skill.description.length <= 420, `description is ${skill.description.length} chars`);
    // The body loads in full whenever the skill is used: rarely needed parts go to linked files.
    assert.ok(Buffer.byteLength(skill.body) < 10_000, `body is ${Buffer.byteLength(skill.body)} bytes`);
  });
  test(`${skill.name}: linked files exist`, () => {
    for (const [, link] of skill.body.matchAll(/\]\(([^)\s#]+\.md)\)/g)) {
      if (/^[a-z]+:/i.test(link)) continue;
      assert.ok(existsSync(join(dirname(skill.path), link)), `missing ${link}`);
    }
  });
}
