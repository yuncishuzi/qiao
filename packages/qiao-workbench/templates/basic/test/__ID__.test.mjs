import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");

test("清单读得出来", () => {
  const manifest = JSON.parse(readFileSync(join(HERE, "workbench.json"), "utf8"));
  assert.equal(manifest.id, "__ID__");
});
