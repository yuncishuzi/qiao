// 内置示例：只放一次、删了不回来、不覆盖用户的同名工作台、中途失败不留半截（lib/examples.js）
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { exampleSources, seedExamples } from "../../internal/app/plugins/dsh-qiao-workbench/lib/examples.js";
import { readPack } from "../../internal/app/plugins/dsh-qiao-workbench/lib/packs.js";

const base = mkdtempSync(join(tmpdir(), "qwb-examples-"));
after(() => rmSync(base, { recursive: true, force: true }));
const PLUGIN = new URL("../../internal/app/plugins/dsh-qiao-workbench/", import.meta.url).pathname;

const example = (root, id) => {
  const dir = join(root, id);
  mkdirSync(join(dir, "ui"), { recursive: true });
  writeFileSync(join(dir, "workbench.json"), JSON.stringify({ id }));
  writeFileSync(join(dir, "ui", "index.html"), id);
  return dir;
};

test("放一次；删了不回来；用户已有同名的不覆盖；新加的示例下次启动补上", () => {
  const src = join(base, "src");
  const userDir = join(base, "user");
  const stateFile = join(base, "examples.json");
  const a = example(src, "ledger");
  const b = example(src, "todo");
  mkdirSync(join(userDir, "todo"), { recursive: true });
  writeFileSync(join(userDir, "todo", "workbench.json"), '{"id":"todo","label":"我自己的"}');
  assert.deepEqual(seedExamples({ sources: [a, b], userDir, stateFile }), ["ledger"]);
  assert.equal(readFileSync(join(userDir, "ledger", "ui", "index.html"), "utf8"), "ledger");
  assert.match(readFileSync(join(userDir, "todo", "workbench.json"), "utf8"), /我自己的/);
  rmSync(join(userDir, "ledger"), { recursive: true });
  const c = example(src, "clients");
  assert.deepEqual(seedExamples({ sources: [a, b, c], userDir, stateFile }), ["clients"]);
  assert.equal(existsSync(join(userDir, "ledger")), false, "删了的不放回来");
  assert.deepEqual(readdirSync(userDir).filter((n) => n.startsWith(".")), [], "不留临时文件夹");
});

test("插件里的示例：每个都是合法的工作台包（清单、界面、技能都在）", { skip: !existsSync(join(PLUGIN, "examples")) }, () => {
  const sources = exampleSources(PLUGIN);
  for (const dir of sources) {
    const pack = readPack(dir, "user");
    assert.equal(pack.error, undefined, `${dir}: ${pack.error}`);
    assert.equal(existsSync(join(dir, "SKILL.md")), true, `${dir} 没有 SKILL.md`);
    assert.equal(existsSync(join(dir, "kind.js")), false, `${dir} 不能有 kind.js`);
  }
});

test("清单 unit：1–6 个字的叫法；太长、空的报清单问题", () => {
  const dir = join(base, "unit");
  const make = (unit) => {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(dir, "ui"), { recursive: true });
    writeFileSync(join(dir, "ui", "index.html"), "x");
    writeFileSync(join(dir, "workbench.json"), JSON.stringify({ id: "unit", label: "记账", folder: "记账本", ui: "ui/index.html", ...(unit === undefined ? {} : { unit }) }));
    return readPack(dir, "user");
  };
  assert.equal(make("账本").unit, "账本");
  assert.equal(make(undefined).unit, undefined);
  assert.match(String(make("一二三四五六七").error), /unit/);
  assert.match(String(make("  ").error), /unit/);
});

test("开关：关掉的记进 disabled.json、重开还在；自带示例按 examples.json 认；乱写的 id 报错", async () => {
  const { createToggles } = await import("../../internal/app/plugins/dsh-qiao-workbench/lib/toggles.js");
  const root = join(base, "toggles");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "examples.json"), JSON.stringify({ seeded: ["ledger", "todo"] }));
  const a = createToggles({ root });
  assert.equal(a.isDisabled("ledger"), false);
  assert.equal(a.set("ledger", false), true);
  assert.equal(createToggles({ root }).isDisabled("ledger"), true, "重开还记着");
  assert.equal(a.set("ledger", true), false);
  assert.equal(a.isExample("todo"), true);
  assert.equal(a.isExample("mine"), false);
  assert.throws(() => a.set("../x", false), (e) => e.status === 400);
});

test("跟着升级：原样的（当时放的、或以前发过的版本）换成新版；改过的、正在编辑的、删了的不动；中途不留临时文件夹", async () => {
  const { hashDir } = await import("../../internal/app/plugins/dsh-qiao-workbench/lib/examples.js");
  const src = join(base, "up-src");
  const userDir = join(base, "up-user");
  const stateFile = join(base, "up-examples.json");
  const v1 = example(src, "ledger");
  const t1 = example(src, "todo");
  const b1 = example(src, "board");
  seedExamples({ sources: [v1, t1, b1], userDir, stateFile });
  // 新版：三个都改了
  for (const id of ["ledger", "todo", "board"]) writeFileSync(join(src, id, "ui", "index.html"), `${id} v2`);
  // 用户改过 todo；board 在编辑中
  writeFileSync(join(userDir, "todo", "ui", "index.html"), "我自己改的");
  const updates = [];
  seedExamples({ sources: [v1, t1, b1], userDir, stateFile, isEditing: (id) => id === "board", log: (m) => updates.push(m) });
  assert.equal(readFileSync(join(userDir, "ledger", "ui", "index.html"), "utf8"), "ledger v2", "原样的换成新版");
  assert.equal(readFileSync(join(userDir, "todo", "ui", "index.html"), "utf8"), "我自己改的", "改过的不动");
  assert.equal(readFileSync(join(userDir, "board", "ui", "index.html"), "utf8"), "board", "编辑中的不动");
  assert.match(updates.join(" "), /ledger/);
  // 以前没记指纹（0.2.7 放进去的）：靠 history 认原样
  const hist = { board: [hashDir(join(userDir, "board"))] };
  writeFileSync(stateFile, JSON.stringify({ seeded: ["ledger", "todo", "board"] }));
  seedExamples({ sources: [v1, t1, b1], userDir, stateFile, history: hist });
  assert.equal(readFileSync(join(userDir, "board", "ui", "index.html"), "utf8"), "board v2", "history 里的旧版本算原样");
  assert.deepEqual(readdirSync(userDir).filter((n) => n.startsWith(".")), []);
  // 删了的不放回来
  rmSync(join(userDir, "ledger"), { recursive: true });
  seedExamples({ sources: [v1, t1, b1], userDir, stateFile });
  assert.equal(existsSync(join(userDir, "ledger")), false);
});
