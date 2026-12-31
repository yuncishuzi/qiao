// 默认项目：助手先登记了自己的工作区时也要有；用户删掉后不再建回来。
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { defaultProject, qiaoDefaultDirectory } from "../../internal/app/plugins/dsh-qiao-account/index.js";

// dsh 的规则：有任何项目就不建。
function fakeRegistry(paths = []) {
  let n = 0;
  const items = paths.map((path) => ({ id: `w${++n}`, path, title: basename(path) }));
  return {
    items,
    list: () => [...items],
    resolveByPath: async (path) => items.find((item) => item.path === path),
    create: async (path, title) => { await stat(path); const item = { id: `w${++n}`, path, title }; items.push(item); return item; },
    insertBefore: async (id, before) => { const [item] = items.splice(items.findIndex((i) => i.id === id), 1); items.splice(items.findIndex((i) => i.id === before), 0, item); },
    async initializeDefault(resolve) { if (items.length > 0) return undefined; const path = await resolve(); await mkdir(path, { recursive: true }); return this.create(path, basename(path)); },
  };
}
async function setup(t, make) {
  const root = await mkdtemp(join(tmpdir(), "qiao-default-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "home"); await mkdir(home);
  const registry = fakeRegistry(make?.(home) ?? []);
  const open = () => { return defaultProject({ registry, initializeDefault: registry.dsh, home, directory: (path) => qiaoDefaultDirectory(path, "local") }); };
  registry.dsh = registry.initializeDefault;
  const resolve = async () => join(root, "docs", "deepseek-harness", "default-workspace");
  return { root, registry, run: () => { registry.initializeDefault = open(); return registry.initializeDefault(resolve); }, call: () => registry.initializeDefault(resolve), path: join(root, "docs", "qiao", "local", "default-workspace") };
}

test("助手的工作区先登记了，也建默认项目，排在最前", async (t) => {
  const s = await setup(t, (home) => [join(home, "bot", "workspace")]);
  assert.equal((await s.run()).path, s.path);
  assert.deepEqual(s.registry.items.map((i) => i.title), ["default-workspace", "workspace"]);
  assert.ok((await stat(s.path)).isDirectory());
});
test("什么都没有时照 dsh 的规则建，只建一个", async (t) => {
  const s = await setup(t);
  await Promise.all([s.run(), s.call(), s.call()]);
  assert.deepEqual(s.registry.items.map((i) => i.path), [s.path]);
});
test("用户删掉默认项目后，重新启动不再建", async (t) => {
  const s = await setup(t, (home) => [join(home, "bot", "workspace")]);
  await s.run();
  s.registry.items.splice(0, 1);
  assert.equal(await s.run(), undefined);
  assert.equal(s.registry.items.length, 1);
});
test("用户已有自己的项目时不建，之后也不建", async (t) => {
  const s = await setup(t, (home) => [join(home, "bot", "workspace"), "/somewhere/mine"]);
  assert.equal(await s.run(), undefined);
  s.registry.items.pop();
  assert.equal(await s.run(), undefined);
});
