// 左侧栏「工作台」页的「最近打开」（lib/recents.js）
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createRecents } from "../../internal/app/plugins/dsh-qiao-workbench/lib/recents.js";

test("最近打开：同一项目只留最新一条，最新的在前，有上限，存盘后读得回来", () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-recents-"));
  const a = join(dir, "work", "记账", "家里");
  const b = join(dir, "work", "看板", "装修");
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });
  let clock = 1;
  const file = join(dir, "recent.json");
  const r = createRecents({ file, max: 3, now: () => clock++ });
  r.add({ kind: "ledger", folder: a, session: "s1" });
  r.add({ kind: "board", folder: b, session: "s2" });
  r.add({ kind: "ledger", folder: a, session: "s3" });
  assert.deepEqual(r.list().map((x) => [x.kind, x.session, x.name]), [["ledger", "s3", "家里"], ["board", "s2", "装修"]]);
  assert.equal(r.list()[0].cwd, join(dir, "work"));
  // 缺字段的不记
  r.add({ kind: "ledger", folder: a });
  r.add({ kind: "", folder: a, session: "s9" });
  assert.equal(r.list().length, 2);
  for (let i = 0; i < 5; i++) {
    const f = join(dir, "work", "待办", `p${i}`);
    mkdirSync(f, { recursive: true });
    r.add({ kind: "todo", folder: f, session: `t${i}` });
  }
  assert.equal(r.list().length, 3);
  const again = createRecents({ file, max: 3 });
  assert.deepEqual(again.list().map((x) => x.session), ["t4", "t3", "t2"]);
});

test("最近打开：文件夹不在了的不列，文件坏了当空的", () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-recents-"));
  const file = join(dir, "recent.json");
  const r = createRecents({ file });
  r.add({ kind: "ledger", folder: join(dir, "gone"), session: "s1" });
  assert.deepEqual(r.list(), []);
  writeFileSync(file, "{oops");
  assert.deepEqual(createRecents({ file }).list(), []);
  writeFileSync(file, JSON.stringify({ items: [{ kind: "x" }, null] }));
  assert.deepEqual(createRecents({ file }).list(), []);
  assert.ok(readFileSync(file, "utf8").length > 0);
});
