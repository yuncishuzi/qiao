// Tests for scripts/desktop/mouse-usage.mjs: counts of real-pointer use by reason, app and both,
// read from the dev log (lib/mouse-log.js).
import assert from "node:assert/strict";
import { promises as fsp } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const U = await import(join(HERE, "mouse-usage.mjs"));

const row = (reason, app, ms, extra = {}) => ({ at: 1_766_300_000_000, reason, app, kind: "click", tried: [], whyNot: null, ms, calls: 1, ok: true, error: null, userActive: false, ...extra });

test("summarize: counts and share by reason, top apps, reason × app, average time", () => {
  const rows = [
    row("menu-fallback", "com.example.sheet", 100, { tried: ["ax-press"], whyNot: "menu-still-open" }),
    row("menu-fallback", "com.example.sheet", 300, { tried: ["ax-press"], whyNot: "menu-still-open" }),
    row("drag", "com.example.sheet", 500, { kind: "drag" }),
    row("coord-click", "com.example.notes", 100, { ok: false, error: "USER_ACTIVE", userActive: true }),
    row("coord-click", null, 0),
  ];
  const s = U.summarize(rows);
  assert.equal(s.total, 5);
  assert.equal(s.avgMs, 200);
  assert.equal(s.failed, 1);
  assert.equal(s.userActive, 1);
  assert.deepEqual(s.byReason.map((t) => [t.key, t.count, t.avgMs]), [["coord-click", 2, 50], ["menu-fallback", 2, 200], ["drag", 1, 500]]);
  assert.deepEqual(s.byApp.map((t) => [t.key, t.count]), [["com.example.sheet", 3], ["(不知道)", 1], ["com.example.notes", 1]]);
  assert.equal(s.byReasonApp[0].key, "menu-fallback × com.example.sheet");
  assert.equal(s.byReasonApp[0].count, 2);
  assert.equal(s.byTried.find((t) => t.key === "ax-press → menu-still-open").count, 2);
  const text = U.format(s);
  assert.match(text, /共 5 次借用真鼠标/);
  assert.match(text, /menu-fallback\s+2\s+40\.0%\s+平均\s+200 ms/);
  assert.match(text, /按原因 × 应用（前 15）/);
});

test("summarize: only the top 15 apps and reason × app pairs", () => {
  const rows = Array.from({ length: 20 }, (_, i) => Array.from({ length: i + 1 }, () => row("coord-click", `com.example.app${i}`, 10))).flat();
  const s = U.summarize(rows);
  assert.equal(s.byApp.length, 15);
  assert.equal(s.byApp[0].key, "com.example.app19");
  assert.equal(s.byReasonApp.length, 15);
});

test("format: no rows says so", () => {
  assert.match(U.format(U.summarize([])), /没有借用真鼠标的记录/);
});

test("readRows + --days: reads every mouse-*.jsonl, skips bad lines and older rows", async () => {
  const dir = await fsp.mkdtemp(join(tmpdir(), "mouse-usage-"));
  try {
    await fsp.writeFile(join(dir, "mouse-2026-12-20.jsonl"), `${JSON.stringify(row("drag", "a.b", 1, { at: 1000 }))}\n{"at":\n`);
    await fsp.writeFile(join(dir, "mouse-2026-12-21.jsonl"), `${JSON.stringify(row("drag", "a.b", 1, { at: 5000 }))}\n`);
    await fsp.writeFile(join(dir, "rounds.jsonl"), `${JSON.stringify(row("drag", "a.b", 1, { at: 9000 }))}\n`);
    assert.equal((await U.readRows([dir, join(dir, "missing")])).length, 2);
    assert.equal((await U.readRows([dir], 2000)).length, 1);
    assert.deepEqual(U.parseArgs(["--days", "7", "--dir", dir]), { days: 7, dirs: [dir] });
    assert.throws(() => U.parseArgs(["--days", "0"]));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test("defaultDirs: DSH_HOME, ~/.dsh, every Qiao workspace and per-account org", async () => {
  const home = await fsp.mkdtemp(join(tmpdir(), "mouse-home-"));
  try {
    await fsp.mkdir(join(home, "Library", "Application Support", "Qiao", "workspaces", "org_a"), { recursive: true });
    await fsp.mkdir(join(home, "Library", "Application Support", "Qiao 测试版", "workspaces", "org_b"), { recursive: true });
    await fsp.mkdir(join(home, "Library", "Application Support", "Qiao", "accounts", "acct_1", "org_c"), { recursive: true });
    const dirs = await U.defaultDirs({ DSH_HOME: "/x" }, home);
    assert.ok(dirs.includes(join("/x", "qiao-desktop", "debug")));
    assert.ok(dirs.includes(join(home, ".dsh", "qiao-desktop", "debug")));
    assert.ok(dirs.includes(join(home, "Library", "Application Support", "Qiao", "workspaces", "org_a", "qiao-desktop", "debug")));
    assert.ok(dirs.includes(join(home, "Library", "Application Support", "Qiao 测试版", "workspaces", "org_b", "qiao-desktop", "debug")));
    assert.ok(dirs.includes(join(home, "Library", "Application Support", "Qiao", "accounts", "acct_1", "org_c", "qiao-desktop", "debug")));
  } finally {
    await fsp.rm(home, { recursive: true, force: true });
  }
});

test("summarize: 200 000 rows do not overflow the stack", () => {
  const rows = Array.from({ length: 200_000 }, (_, i) => row("coord-click", "com.example.notes", 1, { at: 1000 + i }));
  const s = U.summarize(rows);
  assert.equal(s.from, 1000);
  assert.equal(s.to, 200_999);
  assert.match(U.format(s), /共 200000 次/);
});
