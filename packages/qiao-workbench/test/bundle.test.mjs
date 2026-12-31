// lib/bundle.mjs：规范化、哈希、签名、验签；scripts/new.mjs + check.mjs。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkBundle, digestOf, makeBundle, packDir, signBundle, stableStringify, verifyBundle } from "../lib/bundle.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "qwb-bundle-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const keys = () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { pub: publicKey.export({ type: "spki", format: "der" }).toString("base64"), priv: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64") };
};
const file = (path, text) => {
  const content = Buffer.from(text);
  return { path, mode: 0o644, sha256: createHash("sha256").update(content).digest("hex"), content: content.toString("base64") };
};

test("规范化：键顺序、文件顺序不同，摘要一样", () => {
  assert.equal(stableStringify({ b: 1, a: [2, { d: 3, c: 4 }] }), '{"a":[2,{"c":4,"d":3}],"b":1}');
  const m = { id: "x", version: "1.0.0" };
  const one = makeBundle(m, [file("b.txt", "B"), file("workbench.json", "{}"), file("a.txt", "A")]);
  const two = makeBundle({ version: "1.0.0", id: "x" }, [file("a.txt", "A"), file("b.txt", "B"), file("workbench.json", "{}")]);
  assert.equal(digestOf(one).toString("hex"), digestOf(two).toString("hex"));
});

test("签名：签了能验，改一个字节验不过，别的钥匙验不过；换钥匙时新旧公钥都认", () => {
  const k1 = keys();
  const k2 = keys();
  const bundle = makeBundle({ id: "x", version: "1.0.0" }, [file("workbench.json", "{}"), file("kind.js", "export const a = 1;")]);
  const sig = signBundle(bundle, k1.priv);
  assert.equal(verifyBundle(bundle, sig, [k1.pub]), true);
  assert.equal(verifyBundle(bundle, sig, [k2.pub]), false);
  assert.equal(verifyBundle(bundle, sig, [k2.pub, k1.pub]), true, "新旧公钥并存");
  const tampered = JSON.parse(JSON.stringify(bundle));
  tampered.files[0].content = Buffer.from("export const a = 2;").toString("base64");
  assert.equal(verifyBundle(tampered, sig, [k1.pub]), false);
  assert.equal(verifyBundle(bundle, "not-base64!!", [k1.pub]), false);
  assert.equal(verifyBundle(bundle, sig, ["garbage"]), false);
});

test("结构检查：路径逃出、重复、哈希不对、缺清单都挡住", () => {
  const bad = makeBundle({ id: "x", version: "1" }, [file("../evil.js", "x"), file("a/./b", "x"), file("/abs", "x"), file("c\\d", "x")]);
  const problems = checkBundle(bad);
  assert.ok(problems.filter((p) => p.startsWith("路径不安全")).length === 4);
  assert.ok(problems.includes("没有 workbench.json"));
  const wrong = makeBundle({ id: "x", version: "1" }, [{ ...file("workbench.json", "{}"), sha256: "00" }]);
  assert.ok(checkBundle(wrong).some((p) => p.startsWith("sha256 对不上")));
});

test("剪辑工作台能打包，结构没问题", () => {
  const bundle = packDir(join(ROOT, "workbenches", "video"));
  assert.deepEqual(checkBundle(bundle), []);
  assert.equal(bundle.manifest.id, "video");
  assert.ok(bundle.files.some((f) => f.path === "kind.js"));
  assert.ok(!bundle.files.some((f) => f.path.startsWith("test/") && f.path.includes("node_modules")));
});

test("new + check：新建的工作台直接能过检查；改坏清单检查报错", () => {
  const repo = join(tmp, "repo");
  cpSync(ROOT, repo, { recursive: true, filter: (p) => !p.includes("/.git") && !p.includes("/dist") && !p.includes("/node_modules") });
  const made = spawnSync(process.execPath, ["scripts/new.mjs", "sheet", "表格"], { cwd: repo, encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const ok = spawnSync(process.execPath, ["scripts/check.mjs", "sheet"], { cwd: repo, encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const p = join(repo, "workbenches", "sheet", "workbench.json");
  writeFileSync(p, readFileSync(p, "utf8").replace('"version": "0.1.0"', '"version": "v1"'));
  const bad = spawnSync(process.execPath, ["scripts/check.mjs", "sheet"], { cwd: repo, encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /语义化版本号/);
});

// 共用的签名向量：kb tests/http/workbenches.test.ts、Qiao 客户端 trust 测试里是同一组。改了签名规则这里会先坏。
test("共用向量：种子 32 个 0x07 的钥匙签固定的 demo 包", () => {
  const VECTOR = {
    pub: "MCowBQYDK2VwAyEA6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw=",
    pkcs8: "MC4CAQAwBQYDK2VwBCIEIAcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcH",
    digest: "3fcc752c8712ae4b665b4adaf1432784b8842bb73232e3621f5e20277b5f7e4d",
    sig: "Ub3U6r5UMnrnMXATN50P4qyGMg9c/2w9l5dfIbNGv3zgGejch1MzyIEgbWXcYam3qCcGePtlYNtE8LWInDICCQ==",
  };
  const file = (path, text) => {
    const c = Buffer.from(text);
    return { path, mode: 0o644, sha256: createHash("sha256").update(c).digest("hex"), content: c.toString("base64") };
  };
  const manifest = { id: "demo", version: "1.0.0", framework: 1, label: "演示" };
  const b = makeBundle(manifest, [file("workbench.json", JSON.stringify(manifest)), file("SKILL.md", "hello\n")]);
  assert.equal(digestOf(b).toString("hex"), VECTOR.digest);
  assert.equal(signBundle(b, VECTOR.pkcs8), VECTOR.sig);
  assert.equal(verifyBundle(b, VECTOR.sig, [VECTOR.pub]), true);
});
