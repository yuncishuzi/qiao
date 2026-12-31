// 编辑自己做的工作台：快照、保存、放弃（lib/edits.js）
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createEdits, sameTree } from "../../internal/app/plugins/dsh-qiao-workbench/lib/edits.js";

const base = mkdtempSync(join(tmpdir(), "qwb-edits-"));
after(() => rmSync(base, { recursive: true, force: true }));
const setup = (name) => {
  const userDir = join(base, name, "user");
  mkdirSync(join(userDir, "ledger", "ui"), { recursive: true });
  writeFileSync(join(userDir, "ledger", "workbench.json"), '{"id":"ledger"}');
  writeFileSync(join(userDir, "ledger", "ui", "app.js"), "v1");
  return { userDir, edits: createEdits({ root: join(base, name, "edits"), userDir, now: () => 42 }) };
};

test("放弃：换回点「编辑」之前的样子（AI 加的文件也没了），会话留着下次接着用", () => {
  const { userDir, edits } = setup("discard");
  assert.deepEqual(edits.start("ledger"), { at: 42, session: null });
  edits.remember("ledger", "s1");
  assert.deepEqual(Object.keys(edits.list()), ["ledger"]);
  writeFileSync(join(userDir, "ledger", "ui", "app.js"), "v2 坏了");
  writeFileSync(join(userDir, "ledger", "ui", "new.js"), "AI 加的");
  writeFileSync(join(userDir, "ledger", "ui", "app.js"), "v3");
  assert.deepEqual(edits.start("ledger").at, 42, "已经在编辑：不重拍快照");
  assert.deepEqual(edits.finish("ledger", { keep: false }), { restored: true, session: "s1", undo: false });
  assert.equal(readFileSync(join(userDir, "ledger", "ui", "app.js"), "utf8"), "v1");
  assert.equal(existsSync(join(userDir, "ledger", "ui", "new.js")), false);
  assert.deepEqual(edits.list(), {});
  assert.equal(edits.sessionOf("ledger"), "s1");
});

test("完成：改动留下、快照留着当「撤销上次改动」；没有的工作台、乱写的 id 都报 404；太大的不拍", () => {
  const { userDir, edits } = setup("keep");
  edits.start("ledger");
  writeFileSync(join(userDir, "ledger", "ui", "app.js"), "v2");
  assert.deepEqual(edits.finish("ledger", { keep: true }), { restored: false, session: null, undo: true });
  assert.deepEqual(Object.keys(edits.undos()), ["ledger"]);
  assert.equal(readFileSync(join(userDir, "ledger", "ui", "app.js"), "utf8"), "v2");
  assert.deepEqual(edits.list(), {});
  assert.throws(() => edits.start("nope"), (e) => e.status === 404);
  assert.throws(() => edits.start("../x"), (e) => e.status === 404);
  const small = createEdits({ root: join(base, "keep", "edits2"), userDir, limit: 3 });
  assert.throws(() => small.start("ledger"), (e) => e.status === 413);
});

test("审查 12-11：空的、../.. 这类 id 不能删到快照目录外面；AI 删了清单甚至整个文件夹，放弃照样换回", () => {
  const { userDir, edits } = setup("guard");
  assert.throws(() => edits.finish("", { keep: true }), (e) => e.status === 404);
  assert.throws(() => edits.finish("../..", { keep: true }), (e) => e.status === 404);
  assert.equal(existsSync(userDir), true);
  edits.start("ledger");
  rmSync(join(userDir, "ledger", "workbench.json"));
  assert.equal(edits.finish("ledger", { keep: false }).restored, true);
  assert.equal(existsSync(join(userDir, "ledger", "workbench.json")), true);
  edits.start("ledger");
  rmSync(join(userDir, "ledger"), { recursive: true });
  assert.equal(edits.finish("ledger", { keep: false }).restored, true);
  assert.equal(readFileSync(join(userDir, "ledger", "ui", "app.js"), "utf8"), "v1");
});

test("AI 改完自动结束（用户 12-12）：改了的能撤销上次改动，没改的不留；下一次编辑换成新快照；改着的时候不能撤销", () => {
  const { userDir, edits } = setup("undo");
  const app = join(userDir, "ledger", "ui", "app.js");
  const before = readFileSync(app, "utf8");
  // 没改东西：快照丢掉，没有撤销
  edits.start("ledger", { chat: "bot:xq" });
  assert.deepEqual(edits.finish("ledger", { keep: true, chat: "bot:xq" }), { restored: false, session: null, undo: false });
  assert.deepEqual(edits.undos(), {});
  // 改了：留着撤销；撤销换回去
  edits.start("ledger", { chat: "bot:xq" });
  writeFileSync(app, "v2");
  edits.finish("ledger", { keep: true, chat: "bot:xq" });
  assert.equal(edits.undos().ledger.chat, "bot:xq");
  // 又开始改：不能撤销（在改），快照换成新的
  edits.start("ledger", { chat: "bot:xq" });
  assert.deepEqual(edits.undos(), {});
  assert.throws(() => edits.undo("ledger"), (e) => e.status === 409);
  writeFileSync(app, "v3");
  edits.finish("ledger", { keep: true, chat: "bot:xq" });
  assert.deepEqual(edits.undo("ledger"), { restored: true, session: null });
  assert.equal(readFileSync(app, "utf8"), "v2", "撤销的是上一次（v2 → v3）");
  assert.deepEqual(edits.undos(), {});
  assert.notEqual(edits.restoredAt("ledger"), null);
  assert.throws(() => edits.undo("ledger"), (e) => e.status === 409, "撤销过就没有了");
  assert.notEqual(before, "v2");
});

test("用户点「编辑」的是 manual（出编辑栏）；AI 先改着、用户再点「编辑」变成 manual；Agent 的一律 manual", () => {
  const { edits } = setup("manual");
  edits.start("ledger", { chat: "bot:xq" });
  assert.equal(edits.list().ledger.manual, undefined);
  edits.start("ledger", { chat: "bot:xq", manual: true });
  assert.equal(edits.list().ledger.manual, true);
  edits.finish("ledger", { keep: true, chat: "bot:xq" });
  edits.start("ledger");
  assert.equal(edits.list().ledger.manual, true);
});

test("sameTree：文件内容、空文件夹、链接都算（复审 12-12）", () => {
  const a = join(base, "tree-a");
  const b = join(base, "tree-b");
  for (const d of [a, b]) {
    mkdirSync(join(d, "ui"), { recursive: true });
    writeFileSync(join(d, "ui", "x.js"), "1");
  }
  assert.equal(sameTree(a, b), true);
  mkdirSync(join(b, "empty"));
  assert.equal(sameTree(a, b), false, "多一个空文件夹");
  rmSync(join(b, "empty"), { recursive: true });
  symlinkSync("ui/x.js", join(b, "link"));
  assert.equal(sameTree(a, b), false, "多一个链接");
  rmSync(join(b, "link"));
  writeFileSync(join(b, "ui", "x.js"), "2");
  assert.equal(sameTree(a, b), false);
});

test("撤销前工作台又被改过（Agent、手改）：不撤（复审 12-12）", () => {
  const { userDir, edits } = setup("after");
  const app = join(userDir, "ledger", "ui", "app.js");
  edits.start("ledger", { chat: "bot:xq" });
  writeFileSync(app, "bot");
  edits.finish("ledger", { keep: true, chat: "bot:xq" });
  writeFileSync(app, "agent 后来改的");
  assert.throws(() => edits.undo("ledger"), (e) => e.status === 409 && /又被改过/.test(e.message));
  assert.equal(readFileSync(app, "utf8"), "agent 后来改的");
});
