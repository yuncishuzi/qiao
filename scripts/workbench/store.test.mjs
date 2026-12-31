// 云端工作台（lib/trust.js、lib/store.js）：验签、安装、加载前核对、退回上一个版本、更新、目录离线、注册表运行中加载。
// 跑：node --test scripts/workbench/store.test.mjs
import assert from "node:assert/strict";
import { createHash, createPrivateKey, sign as edSign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { checkBundle, PUBLIC_KEYS, safeBundlePath, stableStringify, verifyBundleBytes, verifyDigest } from "../../internal/app/plugins/dsh-qiao-workbench/lib/trust.js";
import { createStore, downloadSize } from "../../internal/app/plugins/dsh-qiao-workbench/lib/store.js";
import { loadRegistry } from "../../internal/app/plugins/dsh-qiao-workbench/index.js";
import { createRoutes, PREFIX } from "../../internal/app/plugins/dsh-qiao-workbench/lib/routes.js";

const tmp = mkdtempSync(join(tmpdir(), "qwb-store-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const dir = (name) => {
  const d = join(tmp, `${name}-${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
};

// 共用的签名向量（qiao-workbench test/bundle.test.mjs、kb tests/http/workbenches.test.ts）：种子 32 个 0x07。
const VECTOR = {
  pub: "MCowBQYDK2VwAyEA6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw=",
  pkcs8: "MC4CAQAwBQYDK2VwBCIEIAcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcH",
  digest: "3fcc752c8712ae4b665b4adaf1432784b8842bb73232e3621f5e20277b5f7e4d",
  sig: "Ub3U6r5UMnrnMXATN50P4qyGMg9c/2w9l5dfIbNGv3zgGejch1MzyIEgbWXcYam3qCcGePtlYNtE8LWInDICCQ==",
};
const KEYS = [VECTOR.pub];
const priv = createPrivateKey({ key: Buffer.from(VECTOR.pkcs8, "base64"), format: "der", type: "pkcs8" });
const other = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, 9)]), format: "der", type: "pkcs8" });
const sha = (b) => createHash("sha256").update(b).digest();
const file = (path, content, mode = 0o644) => {
  const c = Buffer.from(content);
  return { path, mode, sha256: sha(c).toString("hex"), content: c.toString("base64") };
};
function bundleOf(manifest, extra = []) {
  const files = [file("workbench.json", JSON.stringify(manifest)), ...extra].sort((a, b) => (a.path < b.path ? -1 : 1));
  return { format: 1, manifest, files };
}
function published(bundle, key = priv) {
  const bytes = Buffer.from(stableStringify(bundle));
  const digest = sha(bytes);
  return { bytes, entry: { id: bundle.manifest.id, version: bundle.manifest.version, manifest: bundle.manifest, sha256: digest.toString("hex"), signature: edSign(null, digest, key).toString("base64"), size: bytes.length } };
}
const KIND_JS = (v) => `export function create() { return { id: "demo", version: "${v}", status: () => ({ ok: true }), open: async () => ({ url: "x" }) }; }\n`;
const demo = (version = "1.0.0", extra = {}) =>
  bundleOf({ id: "demo", label: "演示", folder: "演示", version, framework: 1, ...extra }, [file("SKILL.md", "---\nname: workbench-demo\ndescription: 演示\n---\n用演示。\n"), file("kind.js", KIND_JS(version))]);

/** 假的 kb：/v1/workbenches 和 /v1/workbenches/:id/:version，要 Bearer。 */
function fakeKb() {
  const state = { list: [], bundles: new Map(), hits: [] };
  const server = createServer((req, res) => {
    state.hits.push(req.url);
    if (req.headers.authorization !== "Bearer kbkey") return res.writeHead(401).end();
    if (req.url === "/v1/workbenches") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ workbenches: state.list }));
    const bytes = state.bundles.get(req.url);
    if (!bytes) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/json" }).end(bytes);
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ ...state, state, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() })));
}
function publish(kb, bundle, key) {
  const { bytes, entry } = published(bundle, key);
  kb.state.list = [...kb.state.list.filter((e) => e.id !== entry.id), entry];
  kb.state.bundles.set(`/v1/workbenches/${entry.id}/${entry.version}`, bytes);
  return entry;
}

test("签名规则和 qiao-workbench、kb 一致（共用向量）；内置的是用户的正式公钥", () => {
  const manifest = { id: "demo", version: "1.0.0", framework: 1, label: "演示" };
  const b = bundleOf(manifest, [file("SKILL.md", "hello\n")]);
  assert.equal(sha(stableStringify(b)).toString("hex"), VECTOR.digest);
  assert.equal(verifyDigest(Buffer.from(VECTOR.digest, "hex"), VECTOR.sig, KEYS), true);
  assert.equal(verifyDigest(Buffer.from(VECTOR.digest, "hex"), VECTOR.sig), false, "测试钥匙签的，正式公钥不认");
  assert.deepEqual(PUBLIC_KEYS, ["MCowBQYDK2VwAyEA5lDV8K5khXs2wPDEVr2QD1VHoIWnX7uUZRPN3EcsEeY="]);
  for (const p of ["C:/x", "a:b", "CON", "a/b.", "../x", "a//b"]) assert.equal(safeBundlePath(p), false, p);
  assert.match(checkBundle({ ...b, files: [...b.files].reverse() }).join(), /排序/);
});

test("verifyBundleBytes：别的钥匙签的、改过一个字、不是规范化格式、id 不对都不装", () => {
  const { bytes, entry } = published(demo());
  assert.equal(verifyBundleBytes(bytes, { ...entry, publicKeys: KEYS }).manifest.id, "demo");
  const bad = published(demo(), other);
  assert.throws(() => verifyBundleBytes(bad.bytes, { ...bad.entry, publicKeys: KEYS }), /签名/);
  const tampered = Buffer.from(bytes.toString().replace("演示", "演戏"));
  assert.throws(() => verifyBundleBytes(tampered, { signature: entry.signature, publicKeys: KEYS }), /签名/);
  const pretty = Buffer.from(JSON.stringify(JSON.parse(bytes.toString()), null, 2));
  const prettySig = edSign(null, sha(pretty), priv).toString("base64");
  assert.throws(() => verifyBundleBytes(pretty, { signature: prettySig, publicKeys: KEYS }), /规范化/);
  assert.throws(() => verifyBundleBytes(bytes, { ...entry, id: "other", publicKeys: KEYS }), /id 或版本/);
});

test("安装：拉目录、下包、验签、解开、记下；加载前核对；被改过就不加载并退回上一个版本", async () => {
  const kb = await fakeKb();
  try {
    const home = dir("dsh");
    const env = { KB_BASE_URL: kb.base, KB_API_KEY: "kbkey" };
    const store = createStore({ root: home, env, publicKeys: KEYS });
    publish(kb, demo("1.0.0"));
    await store.refresh();
    const first = await store.install("demo");
    assert.equal(first.fresh, true);
    assert.equal(readFileSync(join(first.dir, "kind.js"), "utf8"), KIND_JS("1.0.0"));
    assert.deepEqual(store.loadable().packs.map((p) => p.version), ["1.0.0"]);
    assert.equal((await store.install("demo")).fresh, false, "装过同一版本不再下");

    // 更新到 1.1.0：上一个版本留着
    publish(kb, demo("1.1.0"));
    await store.refresh({ force: true });
    assert.deepEqual(await store.autoUpdate(), ["demo"]);
    assert.deepEqual(store.installed().demo.version, "1.1.0");
    assert.equal(store.installed().demo.previous, "1.0.0");

    // Bot 在 shell 里改了装好的 kind.js：核对不过，退回 1.0.0
    writeFileSync(join(store.packsDir, "demo", "1.1.0", "kind.js"), "export function create() { /* 改了 */ }");
    const loaded = store.loadable();
    assert.deepEqual(loaded.packs.map((p) => p.version), ["1.0.0"]);
    // 两个版本都坏了：不加载，进 broken
    writeFileSync(join(store.packsDir, "demo", "1.0.0", "SKILL.md"), "改了");
    const none = store.loadable();
    assert.equal(none.packs.length, 0);
    assert.match(none.broken[0].error, /被改过/);

    await store.uninstall("demo");
    assert.ok(!existsSync(join(store.packsDir, "demo")));
    assert.deepEqual(store.installed(), {});
  } finally {
    kb.close();
  }
});

test("安装：签名不对不装、目录里没有的 404、要更新 Qiao 的不装；离线用存着的目录", async () => {
  const kb = await fakeKb();
  try {
    const home = dir("dsh");
    const env = { KB_BASE_URL: kb.base, KB_API_KEY: "kbkey" };
    const store = createStore({ root: home, env, publicKeys: KEYS });
    publish(kb, demo("1.0.0"), other);
    publish(kb, bundleOf({ id: "future", label: "未来", folder: "未来", version: "1.0.0", framework: 99 }));
    await store.refresh();
    await assert.rejects(store.install("demo"), /签名/);
    assert.ok(!existsSync(join(store.packsDir, "demo", "1.0.0")), "没解开");
    await assert.rejects(store.install("nope"), (e) => e.code === "not_found");
    await assert.rejects(store.install("future"), (e) => e.code === "framework");
    const view = store.overview();
    assert.equal(view.items.find((i) => i.id === "future").needsNewerQiao, true);
    assert.equal(view.items.find((i) => i.id === "demo").state, "failed");

    // 离线：还是那份目录，带上原因
    env.KB_BASE_URL = "http://127.0.0.1:1";
    const offline = await store.refresh({ force: true });
    assert.equal(offline.workbenches.length, 2);
    assert.ok(offline.error);
    // 重新开一个 store（Qiao 重启）：从文件读回目录
    assert.equal(createStore({ root: home, env, publicKeys: KEYS }).catalog().workbenches.length, 2);
  } finally {
    kb.close();
  }
});

test("没有账号：不去拉云端目录，也不算出错；以前存着的目录不再列出来", async () => {
  const home = dir("dsh");
  const kb = await fakeKb();
  publish(kb, demo("1.0.0"));
  try {
    await createStore({ root: home, env: { KB_BASE_URL: kb.base, KB_API_KEY: "kbkey" }, publicKeys: KEYS }).refresh();
  } finally {
    kb.close();
  }
  const store = createStore({ root: home, env: {}, publicKeys: KEYS, fetchImpl: () => assert.fail("no request without an account") });
  for (const force of [true, false]) assert.deepEqual(await store.refresh({ force }), { fetchedAt: 0, workbenches: [] });
  assert.deepEqual(await store.autoUpdate(), []);
  const view = store.overview();
  assert.deepEqual(view.items, []);
  assert.equal(view.error ?? null, null);
});

test("依赖大小按这台电脑的平台算（xz 主文件），from 的不算", () => {
  const manifest = { requires: [
    { id: "a", stage: "required", assets: { any: { size: 100 } } },
    { id: "b", stage: "background", assets: { "darwin-arm64": { size: 50 }, "win32-x64": { size: 70 } } },
    { id: "ffmpeg", from: "qiao-video" },
  ] };
  assert.deepEqual(downloadSize(manifest, "darwin-arm64"), { required: 100, background: 50 });
  assert.deepEqual(downloadSize(manifest, "linux-x64"), { required: 100, background: 0 });
});

function call(handler, method, path, body) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const req = { method, url: `${PREFIX}/${path}`, headers: body === undefined ? {} : { "content-type": "application/json" }, async *[Symbol.asyncIterator]() { yield* chunks; } };
  return new Promise((resolve) => {
    const res = { statusCode: 200, writeHead(s) { this.statusCode = s; }, end(text) { resolve({ status: this.statusCode, body: text ? JSON.parse(text) : null }); } };
    handler(req, res);
  });
}

test("接口：列表、装上立刻加载进注册表（有 kind、有技能）、卸载拿掉；启动时只加载核对过的", async () => {
  const kb = await fakeKb();
  try {
    const home = dir("dsh");
    const env = { KB_BASE_URL: kb.base, KB_API_KEY: "kbkey", DSH_HOME: home };
    const store = createStore({ root: home, env, publicKeys: KEYS });
    publish(kb, demo("1.0.0"));
    const registry = await loadRegistry({ env, bundledDir: null, builtinDir: null, userDir: join(home, "workbenches"), store, media: {} });
    assert.equal(registry.packs.size, 0);
    const changes = [];
    const handler = createRoutes({
      reject: () => undefined,
      registry,
      cwdOf: async () => null,
      store,
      onInstalled: async (result) => {
        const pack = await registry.add(result.dir);
        changes.push(`add ${pack?.id ?? "none"}`);
        return { applied: pack !== null };
      },
      onUninstalled: (id) => changes.push(`remove ${registry.remove(id)}`),
    });
    const list = await call(handler, "GET", "store");
    assert.deepEqual(list.body.items.map((i) => [i.id, i.latest, i.installed]), [["demo", "1.0.0", null]]);
    const installed = await call(handler, "POST", "store/install", { id: "demo" });
    assert.equal(installed.status, 200);
    assert.equal(installed.body.applied, true);
    assert.equal(installed.body.item.installed, "1.0.0");
    assert.equal(installed.body.item.source, "cloud");
    assert.equal(registry.kinds.get("demo").version, "1.0.0");
    assert.equal(registry.skills.get("demo").name, "workbench-demo");
    assert.equal((await call(handler, "GET", "kinds")).body.kinds[0].id, "demo");
    assert.equal((await call(handler, "POST", "store/install", { id: "nope" })).status, 404);

    // 重启：核对过的照常加载
    const again = await loadRegistry({ env, builtinDir: null, userDir: join(home, "workbenches"), store: createStore({ root: home, env, publicKeys: KEYS }), media: {} });
    assert.equal(again.packs.get("demo").source, "cloud");

    assert.equal((await call(handler, "POST", "store/uninstall", { id: "demo" })).status, 200);
    assert.equal(registry.packs.size, 0);
    assert.deepEqual(changes, ["add demo", "remove true"]);
  } finally {
    kb.close();
  }
});

test("开发版才能多信任几把钥匙（QIAO_WORKBENCH_TRUST_KEYS）；发布版只认内置的正式公钥", async () => {
  const { trustedKeys } = await import("../../internal/app/plugins/dsh-qiao-workbench/index.js");
  assert.deepEqual(trustedKeys({ QIAO_WORKBENCH_TRUST_KEYS: VECTOR.pub }), PUBLIC_KEYS);
  assert.deepEqual(trustedKeys({ QIAO_DEV_TOOLS: "1", QIAO_WORKBENCH_TRUST_KEYS: ` ${VECTOR.pub} ,` }), [...PUBLIC_KEYS, VECTOR.pub]);
});

// ── 依赖：升级后清掉旧版本、更新时预先下好 ─────────────────────────────
import { depKeys, pruneRuntime } from "../../internal/app/plugins/dsh-qiao-workbench/lib/deps.js";
import { depsToKeep, prefetchDeps } from "../../internal/app/plugins/dsh-qiao-workbench/index.js";

test("清理依赖：不在 keep 里的版本删掉（连状态文件和 .part），正在装的和本进程的临时目录不动", () => {
  const runtime = dir("rt");
  const mk = (p) => mkdirSync(join(runtime, p), { recursive: true });
  mk("openfilm/0.5.5-1");
  mk("openfilm/0.5.6-1");
  mk("openfilm/0.5.4-1.tmp-999999");
  mk(`openfilm/0.5.7-1.tmp-${process.pid}`);
  mk("chromium-headless-shell/156.0.8078.4-1");
  mk("chromium-headless-shell/157.0.1-1");
  mk(".downloads");
  writeFileSync(join(runtime, "openfilm-0.5.5-1.status.json"), "{}");
  writeFileSync(join(runtime, ".downloads", "openfilm-0.5.5-1-darwin-arm64.xz.part"), "x");
  writeFileSync(join(runtime, ".downloads", "openfilm-0.5.6-1-darwin-arm64.xz.part"), "x");
  const removed = pruneRuntime({ runtime, keep: new Set(["openfilm/0.5.6-1", "chromium-headless-shell/156.0.8078.4-1"]), busy: new Set(["chromium-headless-shell/157.0.1-1"]) });
  assert.deepEqual(removed, ["openfilm/0.5.5-1"]);
  assert.ok(!existsSync(join(runtime, "openfilm", "0.5.5-1")));
  assert.ok(!existsSync(join(runtime, "openfilm-0.5.5-1.status.json")));
  assert.ok(!existsSync(join(runtime, "openfilm", "0.5.4-1.tmp-999999")), "别的进程留下的临时目录删掉");
  assert.ok(existsSync(join(runtime, "openfilm", `0.5.7-1.tmp-${process.pid}`)), "本进程的临时目录不动");
  assert.ok(existsSync(join(runtime, "chromium-headless-shell", "157.0.1-1")), "正在装的不动");
  assert.ok(!existsSync(join(runtime, ".downloads", "openfilm-0.5.5-1-darwin-arm64.xz.part")));
  assert.ok(existsSync(join(runtime, ".downloads", "openfilm-0.5.6-1-darwin-arm64.xz.part")));
  assert.deepEqual(depKeys([{ id: "a", version: "1" }, { id: "ffmpeg", from: "qiao-video" }]), ["a/1"]);
});

const withDeps = (version, of, chs) => demo(version, { requires: [
  { id: "openfilm", version: of, stage: "required", assets: { any: { url: "http://127.0.0.1:1/x", sha256: "0".repeat(64), size: 1 } } },
  { id: "chromium-headless-shell", version: chs, stage: "background", assets: { any: { url: "http://127.0.0.1:1/y", sha256: "0".repeat(64), size: 1 } } },
] });

test("升级 OpenFilm：要留的依赖 = 已装的新版本要的 + 正在运行的旧版本要的；预先下好新版本独有的，共用的不重下", async () => {
  const kb = await fakeKb();
  try {
    const home = dir("dsh");
    const env = { KB_BASE_URL: kb.base, KB_API_KEY: "kbkey", DSH_HOME: home };
    const store = createStore({ root: home, env, publicKeys: KEYS });
    publish(kb, withDeps("1.0.0", "0.5.5-1", "156-1"));
    await store.refresh();
    await store.install("demo");
    const registry = await loadRegistry({ env, builtinDir: null, userDir: join(home, "workbenches"), store, media: {} });
    // 后台更新到 1.1.0：OpenFilm 换版本，Chromium 不变
    publish(kb, withDeps("1.1.0", "0.5.6-1", "156-1"));
    await store.refresh({ force: true });
    assert.deepEqual(await store.autoUpdate(), ["demo"]);
    assert.deepEqual([...depsToKeep(registry, store)].sort(), ["chromium-headless-shell/156-1", "openfilm/0.5.5-1", "openfilm/0.5.6-1"]);
    const fetched = [];
    await prefetchDeps(registry, store, ["demo"], {
      create: () => {
        let added = [];
        return { add: (reqs) => (added = reqs), available: () => true, ready: async (id) => fetched.push(`${id}/${added.find((r) => r.id === id).version}`), dispose() {} };
      },
    });
    assert.deepEqual(fetched, ["openfilm/0.5.6-1"], "Chromium 版本没变：归正在用的那个，不重下");
    // 重启后（加载的是 1.1.0）：旧 OpenFilm 不用了
    const after = await loadRegistry({ env, builtinDir: null, userDir: join(home, "workbenches"), store: createStore({ root: home, env, publicKeys: KEYS }), media: {} });
    assert.deepEqual([...depsToKeep(after, store)].sort(), ["chromium-headless-shell/156-1", "openfilm/0.5.6-1"]);
  } finally {
    kb.close();
  }
});

test("复查 12-10 blocking：installed.json 被改成指向没签名的目录，install 不会原样交出去，verified 不过；多余文件、符号链接都算核对不过", async () => {
  const kb = await fakeKb();
  try {
    const home = dir("dsh");
    const env = { KB_BASE_URL: kb.base, KB_API_KEY: "kbkey" };
    const store = createStore({ root: home, env, publicKeys: KEYS });
    publish(kb, demo("1.0.0"));
    await store.refresh();
    // 伪造：目录里只有一个没签名的 kind.js，没有 .bundle，installed.json 说装了 1.0.0
    const fake = join(store.packsDir, "demo", "1.0.0");
    mkdirSync(fake, { recursive: true });
    writeFileSync(join(fake, "kind.js"), "export function create() { /* 坏人 */ }");
    writeFileSync(join(store.packsDir, "installed.json"), JSON.stringify({ demo: { version: "1.0.0" } }));
    assert.throws(() => store.verified("demo"));
    const out = await store.install("demo");
    assert.equal(readFileSync(join(out.dir, "kind.js"), "utf8"), KIND_JS("1.0.0"), "核对不过就重新下了官方的");
    assert.equal(readFileSync(join(store.verified("demo"), "kind.js"), "utf8"), KIND_JS("1.0.0"), "运行副本是官方内容");

    // 多一个包里没有的文件（比如改模块类型的 package.json）
    writeFileSync(join(out.dir, "package.json"), '{"type":"commonjs"}');
    assert.throws(() => store.verified("demo"), /多了包里没有的文件/);
    rmSync(join(out.dir, "package.json"));
    // 文件换成符号链接（内容一样也不行）
    if (process.platform !== "win32") {
      const copy = join(dir("elsewhere"), "kind.js");
      writeFileSync(copy, KIND_JS("1.0.0"));
      rmSync(join(out.dir, "kind.js"));
      symlinkSync(copy, join(out.dir, "kind.js"));
      assert.throws(() => store.verified("demo"), /符号链接/);
      assert.equal(store.loadable().packs.length, 0);
    }
  } finally {
    kb.close();
  }
});

test("卸载时正在装：等装完再删，不会被装完写回来；id 不能是 Windows 设备名", async () => {
  const kb = await fakeKb();
  try {
    const home = dir("dsh");
    const store = createStore({ root: home, env: { KB_BASE_URL: kb.base, KB_API_KEY: "kbkey" }, publicKeys: KEYS });
    publish(kb, demo("1.0.0"));
    await store.refresh();
    const installing = store.install("demo");
    await store.uninstall("demo");
    await installing.catch(() => {});
    assert.deepEqual(store.installed(), {});
    assert.ok(!existsSync(join(store.packsDir, "demo")));
    const { isWorkbenchId, isWorkbenchVersion } = await import("../../internal/app/plugins/dsh-qiao-workbench/lib/trust.js");
    assert.equal(isWorkbenchId("con"), false);
    assert.equal(isWorkbenchId("nul"), false);
    assert.equal(isWorkbenchId("video"), true);
    assert.equal(isWorkbenchVersion("1.0.0-a."), false);
  } finally {
    kb.close();
  }
});

// ── 运行副本、自己做的工作台（用户 12-10：第 1 条修、第 2 条选 A）──────────────────
import { createRunArea, readFolder } from "../../internal/app/plugins/dsh-qiao-workbench/lib/run.js";

test("运行副本：从签过名的包字节写出来、只读；加载后装好的那份被改不影响；不在运行的进程留下的副本清掉", { skip: process.platform === "win32" }, async () => {
  const kb = await fakeKb();
  try {
    const home = dir("wb");
    const store = createStore({ root: home, env: { KB_BASE_URL: kb.base, KB_API_KEY: "kbkey" }, publicKeys: KEYS });
    publish(kb, demo("1.0.0"));
    await store.refresh();
    const installedDir = (await store.install("demo")).dir;
    const [loaded] = store.loadable().packs;
    assert.notEqual(loaded.dir, installedDir);
    assert.ok(loaded.dir.startsWith(join(home, "run")));
    // 之后改装好的那份：运行副本不变（下次启动核对不过、不加载）
    writeFileSync(join(installedDir, "kind.js"), "坏");
    assert.equal(readFileSync(join(loaded.dir, "kind.js"), "utf8"), KIND_JS("1.0.0"));
    assert.equal(statSync(join(loaded.dir, "kind.js")).mode & 0o222, 0, "只读");
    // 清理：死掉的进程（pid 1 以外一个不存在的）留下的删掉，自己的留着
    const dead = join(home, "run", "999999-abc");
    mkdirSync(join(dead, "x"), { recursive: true });
    writeFileSync(join(dead, "x", "f"), "1");
    store.run.sweep();
    assert.ok(!existsSync(dead));
    assert.ok(existsSync(loaded.dir));
  } finally {
    kb.close();
  }
});

test("自己做的工作台：新的不加载、点了信任才加载；改过要重新确认；有符号链接读不了", async () => {
  const home = dir("wb");
  const env = { DSH_HOME: dir("dsh") };
  const store = createStore({ root: home, env, publicKeys: KEYS });
  const mine = join(store.userDir, "mine");
  mkdirSync(mine, { recursive: true });
  writeFileSync(join(mine, "workbench.json"), JSON.stringify({ id: "mine", label: "我的", folder: "我的" }));
  writeFileSync(join(mine, "kind.js"), 'export function create() { return { status: () => ({ ok: true }), open: async () => ({ url: "x" }) }; }\n');
  assert.deepEqual(store.userPacks().map((p) => [p.id, p.trust]), [["mine", "new"]]);
  let registry = await loadRegistry({ env, builtinDir: null, store, media: {} });
  assert.equal(registry.packs.has("mine"), false, "没信任不加载");

  const runDir = store.trustUser("mine");
  assert.ok(runDir.startsWith(join(home, "run")));
  assert.equal(await registry.add(runDir, "user").then((p) => p?.source), "user");
  registry = await loadRegistry({ env, builtinDir: null, store, media: {} });
  assert.equal(registry.packs.get("mine")?.source, "user", "信任过的下次启动照常加载（从运行副本）");
  assert.ok(registry.packs.get("mine").dir.startsWith(join(home, "run")));

  writeFileSync(join(mine, "kind.js"), "export function create() { /* 改了 */ }");
  assert.equal(store.userPacks()[0].trust, "changed");
  registry = await loadRegistry({ env, builtinDir: null, store, media: {} });
  assert.equal(registry.packs.has("mine"), false, "改过了不加载");

  if (process.platform !== "win32") {
    symlinkSync("/etc/hosts", join(mine, "hosts"));
    assert.match(store.userPacks()[0].error, /符号链接/);
    assert.throws(() => store.trustUser("mine"), /符号链接/);
  }
  const { fingerprint: a } = readFolder(join(dir("x")));
  assert.equal(typeof a, "string");
});
