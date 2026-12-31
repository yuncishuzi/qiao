import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { loadPacks, readPack } from "../../internal/app/plugins/dsh-qiao-workbench/lib/packs.js";
import { cleanName, defaultName, firstName, listProjects, resolveProject, sharedProject } from "../../internal/app/plugins/dsh-qiao-workbench/lib/projects.js";
import { createRoutes, PREFIX } from "../../internal/app/plugins/dsh-qiao-workbench/lib/routes.js";
import { createTool, parseResult, resultText } from "../../internal/app/plugins/dsh-qiao-workbench/lib/tool.js";
import { hostApi, loadRegistry, packTools, usableRegistry } from "../../internal/app/plugins/dsh-qiao-workbench/index.js";
import { createBotEvents, installToolGate, kindsOf } from "../../internal/app/plugins/dsh-qiao-workbench/lib/bot.js";
const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-workbench");
// 客户端不带工作台（都在 qiao-workbench 仓库）：框架的测试用这个假的剪辑工作台。
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "workbenches");
const tmp = mkdtempSync(join(tmpdir(), "qwb-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const dir = (name = "d") => {
  const d = join(tmp, `${name}-${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
};
const writePack = (root, id, manifest, files = {}) => {
  const d = join(root, id);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "workbench.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(d, name), text);
  return d;
};
// ── 工作台包 ──────────────────────────────────────────────────────────────
test("工作台包读得出来（测试用的剪辑包）", () => {
  const pack = readPack(join(FIXTURES, "video"), "builtin");
  assert.equal(pack.error, undefined);
  assert.equal(pack.id, "video");
  assert.equal(pack.folder, "剪辑");
  assert.ok(pack.skillPath && pack.kindPath);
});
test("清单坏了：不注册，记下原因", () => {
  const root = dir("packs");
  writePack(root, "a", "{not json");
  writePack(root, "b", { id: "Bad Id", label: "x", folder: "x" });
  writePack(root, "c", { id: "c", label: "C", folder: "../up" });
  writePack(root, "d", { id: "d", label: "D", folder: "D", ui: "../../etc/passwd" });
  const { packs, broken } = loadPacks({ builtinDir: root });
  assert.equal(packs.size, 0);
  assert.equal(broken.length, 4);
  assert.match(broken.find((b) => b.dir.endsWith("c")).error, /folder/);
  assert.match(broken.find((b) => b.dir.endsWith("d")).error, /ui/);
});
test("同一个 id：用户的优先", () => {
  const builtin = dir("builtin");
  const user = dir("user");
  writePack(builtin, "x", { id: "sheet", label: "表格", folder: "表格" });
  writePack(user, "y", { id: "sheet", label: "我的表格", folder: "我的表格" });
  const { packs } = loadPacks({ builtinDir: builtin, userDir: user });
  assert.equal(packs.get("sheet").label, "我的表格");
  assert.equal(packs.get("sheet").source, "user");
});
// ── 项目文件夹 ────────────────────────────────────────────────────────────
const pack = { id: "video", label: "剪辑", folder: "剪辑" };
test("项目名清理：分隔符换掉，.. 和空的不要", () => {
  assert.equal(cleanName("新品/发布:30秒"), "新品-发布-30秒");
  assert.equal(cleanName("  ..隐藏.  "), "隐藏");
  assert.equal(cleanName(".."), "");
  assert.equal(cleanName("   "), "");
  assert.equal(cleanName("a".repeat(100)).length, 60);
  assert.equal(defaultName(new Date(2026, 11, 10, 17, 5)), "未命名 2026-12-10 1705");
  assert.equal(firstName({ unit: "白板", label: "白板工作台" }), "我的白板", "自动建的第一个项目不叫「试用」（用户 12-12）");
  assert.equal(firstName({ label: "流水账" }), "我的流水账");
  assert.equal(firstName({}), "");
});
test("resolveProject：给名字就是它、不给开最近的、new 一定新建、重名加序号", () => {
  const cwd = dir("cwd");
  const now = new Date(2026, 11, 10, 17, 5);
  const a = resolveProject({ cwd, pack, project: "片子 A" });
  assert.deepEqual([a.name, a.created], ["片子 A", true]);
  assert.equal(a.folder, join(cwd, "剪辑", "片子 A"));
  const again = resolveProject({ cwd, pack, project: "片子 A" });
  assert.equal(again.created, false);
  const b = resolveProject({ cwd, pack, project: "片子 B" });
  utimesSync(a.folder, new Date(2020, 0, 1), new Date(2020, 0, 1));
  assert.equal(resolveProject({ cwd, pack }).name, "片子 B");
  const fresh1 = resolveProject({ cwd, pack, fresh: true, now });
  const fresh2 = resolveProject({ cwd, pack, fresh: true, now });
  assert.equal(fresh1.name, "未命名 2026-12-10 1705");
  assert.equal(fresh2.name, "未命名 2026-12-10 1705 2");
  assert.equal(listProjects(join(cwd, "剪辑")).length, 4);
  assert.ok(b.created);
});
test("resolveProject：空目录新建默认名；没有工作目录报错；名字不能用报错", () => {
  const cwd = dir("cwd");
  assert.match(resolveProject({ cwd, pack }).name, /^未命名 /);
  assert.throws(() => resolveProject({ cwd: undefined, pack }), /工作目录/);
  assert.throws(() => resolveProject({ cwd, pack, project: ".." }), /不能用作文件夹名/);
});
test("resolveProject：不给名字时，指到外面的符号链接不会被当成「最近的项目」（审查 blocking 1）", { skip: process.platform === "win32" }, () => {
  const cwd = dir("cwd");
  const outside = dir("outside");
  const real = resolveProject({ cwd, pack, project: "真项目" });
  utimesSync(real.folder, new Date(2020, 0, 1), new Date(2020, 0, 1));
  symlinkSync(outside, join(cwd, "剪辑", "素材"));
  const got = resolveProject({ cwd, pack });
  assert.equal(got.folder, real.folder);
  assert.ok(!listProjects(join(cwd, "剪辑")).some((p) => p.name === "素材"), "项目列表里也没有它");
});
test("resolveProject：项目根本身是符号链接时拒绝，外面不会多出目录（复审 blocking 2）", { skip: process.platform === "win32" }, () => {
  const cwd = dir("cwd");
  const outside = dir("outside");
  mkdirSync(join(outside, "secret"));
  symlinkSync(outside, join(cwd, "剪辑"));
  assert.throws(() => resolveProject({ cwd, pack }), /符号链接/);
  assert.throws(() => resolveProject({ cwd, pack, project: "new1" }), /符号链接/);
  assert.ok(!existsSync(join(outside, "new1")), "外面没有建出目录");
});
test("resolveProject：符号链接跑出项目根被拒", { skip: process.platform === "win32" }, () => {
  const cwd = dir("cwd");
  const outside = dir("outside");
  mkdirSync(join(cwd, "剪辑"), { recursive: true });
  symlinkSync(outside, join(cwd, "剪辑", "逃出去"));
  assert.throws(() => resolveProject({ cwd, pack, project: "逃出去" }), /不在/);
});
// ── workbench_open ───────────────────────────────────────────────────────
test("结果文字和页面读回的一致", () => {
  const value = { kind: "video", label: "剪辑", name: "片子", folder: "/a/剪辑/片子", created: true, skill: "workbench-video" };
  const text = resultText(value);
  assert.deepEqual(parseResult(text), { kind: "video", folder: "/a/剪辑/片子" });
  assert.match(text, /workbench-video/);
  assert.doesNotMatch(text, /key=/);
});
const fakeRegistry = (kind) => ({ packs: new Map([["video", pack]]), kinds: new Map(kind ? [["video", kind]] : []) });
test("workbench_open：按会话工作目录建项目、登记给 kind、不把地址给模型", async () => {
  const cwd = dir("cwd");
  const opened = [];
  const tool = createTool({ registry: fakeRegistry({ status: () => ({ ok: true }), open: async ({ folder }) => (opened.push(folder), { url: "http://127.0.0.1:1/open?key=secret" }) }), skillOf: () => "workbench-video" });
  const value = await tool.execute({ kind: "video", project: "发布会" }, { agent: { session: { id: "s1", header: { cwd } } } });
  assert.equal(value.folder, join(cwd, "剪辑", "发布会"));
  assert.deepEqual(opened, [value.folder]);
  assert.doesNotMatch(JSON.stringify(tool.output.render({}, value)), /secret/);
  // 说明、参数里不带名单：名单变了也不用重注册（12-16）
  assert.equal(tool.parameters.properties.kind.enum, undefined);
  assert.doesNotMatch(tool.description, /video|剪辑/);
});
test("workbench_open：kind 不能用时报出原因；不认识的种类报错", async () => {
  const cwd = dir("cwd");
  const tool = createTool({ registry: fakeRegistry({ status: () => ({ ok: false, reason: "运行环境还没装好" }), open: async () => assert.fail() }), skillOf: () => null });
  await assert.rejects(tool.execute({ kind: "video" }, { agent: { session: { header: { cwd } } } }), /运行环境还没装好/);
  await assert.rejects(tool.execute({ kind: "ppt" }, { agent: { session: { header: { cwd } } } }), /没有「ppt」/);
});
test("workbench_open：kind.js 没有 open（只有界面的工作台，kind 只准备环境）也能打开", async () => {
  const cwd = dir("cwd");
  const tool = createTool({ registry: fakeRegistry({ status: () => ({ ok: true }) }), skillOf: () => null });
  const value = await tool.execute({ kind: "video", project: "片子" }, { agent: { session: { id: "s1", header: { cwd } } } });
  assert.equal(value.folder, join(cwd, "剪辑", "片子"));
});
test("workbench_open：注册一次，执行时读最新的工作台（Bot 边写边重载时不重注册，12-12 预览）", async () => {
  const cwd = dir("cwd");
  let current = { packs: new Map(), kinds: new Map() };
  const tool = createTool({ registry: { get packs() { return current.packs; }, get kinds() { return current.kinds; } }, skillOf: () => null });
  await assert.rejects(tool.execute({ kind: "video" }, { agent: { session: { header: { cwd } } } }), /没有「video」这种工作台，可用的有：（还没有）/);
  current = fakeRegistry({ status: () => ({ ok: true }) });
  const value = await tool.execute({ kind: "video", project: "片子" }, { agent: { session: { id: "s1", header: { cwd } } } });
  assert.equal(value.folder, join(cwd, "剪辑", "片子"));
  await assert.rejects(tool.execute({ kind: "ppt" }, { agent: { session: { header: { cwd } } } }), /可用的有：video（剪辑）/, "error lists the current packs");
});
// ── 页面接口 ─────────────────────────────────────────────────────────────
function call(handler, method, path, body, { type = "application/json" } = {}) {
  const chunks = body === undefined ? [] : [Buffer.from(typeof body === "string" ? body : JSON.stringify(body))];
  const req = { method, url: PREFIX + "/" + path, headers: body === undefined ? {} : { "content-type": type }, async *[Symbol.asyncIterator]() { yield* chunks; } };
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      writeHead(status) { this.statusCode = status; },
      end(text) { resolve({ status: this.statusCode, body: text ? JSON.parse(text) : null }); },
    };
    handler(req, res);
  });
}
test("接口：鉴权、种类、项目、新建、打开、只收 JSON", async () => {
  const cwd = dir("cwd");
  const registry = { ...fakeRegistry({ status: () => ({ ok: true }), open: async () => ({ url: "http://127.0.0.1:9/open?key=k" }), alive() { this.alived = true; } }), broken: [{ dir: "/x", source: "user", id: "bad", error: "坏了" }] };
  const handler = createRoutes({ reject: (req) => (req.headers["x-deny"] ? 401 : undefined), registry, cwdOf: async (s) => (s === "s1" ? cwd : null) });
  assert.equal((await call(handler, "GET", "kinds", undefined)).body.kinds[0].label, "剪辑");
  assert.equal((await call(handler, "GET", "kinds")).body.broken[0].error, "坏了");
  const denied = await new Promise((resolve) => handler({ method: "GET", url: PREFIX + "/kinds", headers: { "x-deny": "1" } }, { end() { resolve(this.statusCode); } }));
  assert.equal(denied, 401);
  assert.deepEqual((await call(handler, "GET", "projects?kind=video&session=s1")).body.projects, []);
  assert.equal((await call(handler, "GET", "projects?kind=video&session=nope")).status, 404);
  const made = await call(handler, "POST", "create", { kind: "video", session: "s1" });
  assert.equal(made.status, 200);
  assert.ok(existsSync(made.body.folder));
  assert.equal((await call(handler, "GET", "projects?kind=video&session=s1")).body.projects.length, 1);
  assert.equal((await call(handler, "POST", "open", { kind: "video", folder: made.body.folder })).body.url, "http://127.0.0.1:9/open?key=k");
  assert.equal((await call(handler, "POST", "open", { kind: "video", folder: join(cwd, "没有") })).status, 404);
  assert.equal((await call(handler, "POST", "open", { kind: "video", folder: made.body.folder }, { type: "text/plain" })).status, 415);
  assert.equal((await call(handler, "POST", "open", { kind: "ppt", folder: made.body.folder })).status, 404);
  assert.deepEqual((await call(handler, "POST", "alive", { kind: "video" })).body, { missing: false, restarted: false });
  assert.deepEqual((await call(handler, "POST", "alive", { kind: "video", folder: join(cwd, "删掉了") })).body, { missing: true, restarted: false });
  assert.equal(registry.kinds.get("video").alived, true);
});
// ── 剪辑工作台：OpenFilm ─────────────────────────────────────────────────
test("运行环境没装好的种类不给 Bot 工具和技能", () => {
  const registry = { packs: new Map([["video", pack], ["notes", { ...pack, id: "notes" }]]), kinds: new Map([["video", { status: () => ({ ok: false, reason: "没装好" }) }]]) };
  assert.deepEqual([...usableRegistry(registry).packs.keys()], ["notes"]);
});
test("loadRegistry：用户的同 id 工作台坏了，退回开发目录里的", async () => {
  const user = dir("user");
  writePack(user, "my-video", { id: "video", label: "我的剪辑", folder: "我的剪辑" }, { "kind.js": "throw new Error('boom')" });
  const registry = await loadRegistry({ env: { DSH_HOME: dir("dsh"), HOME: dir("h"), PATH: "" }, builtinDir: FIXTURES, userDir: user });
  assert.equal(registry.packs.get("video")?.label, "剪辑");
  assert.ok(registry.kinds.has("video"));
  assert.ok(registry.broken.some((b) => b.id === "video" && /boom/.test(b.error)));
});
test("loadRegistry：开发目录里的剪辑装上，坏的 kind.js 不影响别的", async () => {
  const user = dir("user");
  writePack(user, "broken", { id: "broken", label: "坏", folder: "坏" }, { "kind.js": "throw new Error('boom')" });
  writePack(user, "notes", { id: "notes", label: "笔记", folder: "笔记" }, { "SKILL.md": "---\nname: workbench-notes\ndescription: 笔记\n---\n\n正文" });
  const env = { DSH_HOME: dir("dsh"), HOME: dir("h"), PATH: "" };
  const registry = await loadRegistry({ env, builtinDir: FIXTURES, userDir: user });
  assert.ok(registry.kinds.has("video"));
  assert.ok(registry.packs.has("notes") && !registry.kinds.has("notes"));
  assert.equal(registry.skills.get("notes").content, "正文");
  assert.ok(!registry.packs.has("broken"));
  assert.match(registry.broken.find((b) => b.id === "broken").error, /boom/);
});
// ── 页面半边 ─────────────────────────────────────────────────────────────
test("页面读工具结果和 node 半边写的一致", () => {
  let mod;
  const sandbox = {
    window: { __ModuleLoader__: { load: ({ factory }) => { mod = factory((name) => (name === "react" ? { createElement: () => null, useEffect() {}, useRef() {}, useState() {} } : {})); } } },
    document: undefined,
  };
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), sandbox);
  const text = resultText({ kind: "video", label: "剪辑", name: "x", folder: "C:\\work\\剪辑\\x", created: false, skill: null });
  assert.equal(JSON.stringify(mod.__test.parseResult(text)), JSON.stringify({ kind: "video", folder: "C:\\work\\剪辑\\x" }));
  assert.equal(mod.__test.baseName("C:\\work\\剪辑\\x"), "x");
  assert.equal(mod.__test.baseName("/a/剪辑/片子"), "片子");
});
test("右栏：同一个项目已开就切过去，没开就新开；右栏没准备好回 false", () => {
  let mod;
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window: { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } } } });
  const log = [];
  const sidebar = {
    actionsFor: (s) => (s === "s1" ? { setExpanded: () => log.push("expand"), focusTab: (_s, id) => log.push(`focus ${id}`) } : undefined),
    tabsIn: () => [{ id: "t1", kind: "workbench-video", navigation: { params: { folder: "/p/a" } } }],
    openTabIn: (_s, kind, opts) => log.push(`open ${kind} ${opts.params.folder}`),
  };
  assert.equal(mod.__test.openInSidebar(sidebar, "s1", "video", "/p/a"), true);
  assert.equal(mod.__test.openInSidebar(sidebar, "s1", "video", "/p/b"), true);
  assert.equal(mod.__test.openInSidebar(sidebar, "s2", "video", "/p/b"), false);
  assert.deepEqual(log, ["expand", "focus t1", "expand", "open workbench-video /p/b"]);
});
// ── 编辑器页面里的宿主脚本 ───────────────────────────────────────────────
test("右栏：工作台打开的右栏不要「开始」；用户自己开着别的标签时不动", () => {
  let mod;
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window: { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } } }, setTimeout: (fn) => fn() });
  const make = (tabs) => {
    const closed = [];
    const sidebar = {
      actionsFor: () => ({ setExpanded() {}, focusTab() {} }),
      tabsIn: () => tabs,
      openTabIn: (_s, kind, opts) => tabs.push({ id: `t${tabs.length}`, kind, navigation: { params: opts.params } }),
      closeIn: (_s, id) => closed.push(id),
    };
    return { sidebar, closed };
  };
  const a = make([{ id: "g", kind: "guide" }]);
  mod.__test.openInSidebar(a.sidebar, "s", "video", "/p");
  assert.ok(a.closed.includes("g"), "只有「开始」：关掉");
  const b = make([{ id: "g", kind: "guide" }, { id: "f", kind: "files" }]);
  mod.__test.openInSidebar(b.sidebar, "s", "video", "/p");
  assert.equal(b.closed.length, 0, "用户开着别的标签：不动");
});
// ── Bot 模式 ─────────────────────────────────────────────────────────────
test("Bot：只能开设置里打开了的工作台；打开后记一条给 Bot 页", async () => {
  const cwd = dir("botcwd");
  const opens = [];
  const bot = { botIdOf: (sid) => (sid === "bs" ? "b1" : null), kindsOf: (id) => (id === "b1" ? ["video"] : []), onOpen: (e) => opens.push(e) };
  const tool = createTool({ registry: fakeRegistry({ status: () => ({ ok: true }), open: async () => ({ url: "x" }) }), skillOf: () => null, bot });
  const value = await tool.execute({ kind: "video", project: "片子" }, { agent: { session: { id: "bs", header: { cwd } } } });
  assert.deepEqual(opens, [{ botId: "b1", kind: "video", folder: value.folder, name: "片子" }]);
  const off = { ...bot, kindsOf: () => [] };
  const tool2 = createTool({ registry: fakeRegistry({ status: () => ({ ok: true }), open: async () => ({ url: "x" }) }), skillOf: () => null, bot: off });
  await assert.rejects(tool2.execute({ kind: "video" }, { agent: { session: { id: "bs", header: { cwd } } } }), /没开「剪辑」/);
  await tool2.execute({ kind: "video" }, { agent: { session: { id: "agent-session", header: { cwd } } } });
});
test("Bot：在群里调 workbench_open，项目建在群的文件夹（座位的沙箱里）；Bot 页右栏按群列出来", async () => {
  const botDir = dir("botdir");
  const roomDir = dir("roomdir");
  const bot = { botIdOf: () => "b1", kindsOf: () => ["video"], workDirOf: () => botDir, onOpen() {} };
  const tool = createTool({ registry: fakeRegistry({ status: () => ({ ok: true }), open: async () => ({ url: "x" }) }), skillOf: () => null, bot });
  const value = await tool.execute({ kind: "video", project: "群里的片子" }, { agent: { session: { id: "seat", header: { cwd: roomDir } } } });
  assert.equal(value.folder, join(roomDir, "剪辑", "群里的片子"));
  const registry = { ...fakeRegistry({ status: () => ({ ok: true }), open: async () => ({ url: "u" }) }), broken: [] };
  const handler = createRoutes({ reject: () => undefined, registry, cwdOf: async () => null, botDirOf: () => botDir, botRoomsOf: () => [{ roomId: "r1", name: "短视频组", dir: roomDir }, { roomId: "r2", name: "空群", dir: dir("empty") }] });
  const listed = (await call(handler, "GET", "projects?kind=video&bot=b1")).body;
  assert.deepEqual(listed.projects, []);
  assert.deepEqual(listed.rooms.map((r) => [r.name, r.projects.map((p) => p.name)]), [["短视频组", ["群里的片子"]]], "没有项目的群不列");
});
test("Bot：工具开关走 qiao-bot 的排队，按 Bot 设置；qiao-bot 热重载后重新登记；卸载时撤掉", () => {
  const key = Symbol("pending-test");
  const gates = [];
  const settings = { b1: { kinds: ["video"] }, b2: { kinds: [] }, b3: { kinds: ["ppt"] } };
  const api = { registerToolGate: (g) => (gates.push(g), () => (g.off = true)), pluginSettingsOf: (id, ns) => (ns === "qiao-workbench" ? settings[id] : undefined) };
  const skillGates = [];
  api.registerSkillGate = (g) => (skillGates.push(g), () => (g.off = true));
  const off = installToolGate({ tool: "workbench_open", skills: [{ skill: "workbench-video", kind: "video" }, { skill: "workbench-ppt", kind: "ppt" }], usable: new Map([["video", {}], ["ppt", {}]]), pendingKey: key });
  assert.equal(globalThis[key].length, 1, "排上队了");
  globalThis[key][0](api);
  assert.deepEqual(["b1", "b2", "b3", "nobody"].map((botId) => gates[0].allow({ botId })), [true, false, true, false], "开了任何一种能用的工作台就有工具");
  assert.equal(skillGates[0].skill, "workbench-video");
  assert.deepEqual(["b1", "b2", "b3"].map((botId) => skillGates[0].allow({ botId })), [true, false, false], "技能也一样藏");
  assert.deepEqual(["b1", "b3"].map((botId) => skillGates[1].allow({ botId })), [false, true], "按种类：开了剪辑的看不到 PPT 的技能");
  globalThis[key][0](api);
  assert.equal(gates[0].off, true, "热重载后换掉上一次的");
  assert.equal(gates.length, 2);
  assert.equal(skillGates[0].off, true);
  off();
  assert.equal(gates[1].off, true);
  assert.ok(skillGates.slice(2).every((g) => g.off === true), "卸载时技能开关也撤掉");
  assert.equal(globalThis[key].length, 0);
  assert.deepEqual(kindsOf("b1", { pluginSettingsOf: () => { throw new Error("x"); } }), []);
});
test("Bot：Bot 页按 seq 取刚打开的项目；接口按 Bot 的工作目录列和建", async () => {
  const events = createBotEvents(3);
  events.push({ botId: "b1", kind: "video", folder: "/a", name: "a" });
  events.push({ botId: "b2", kind: "video", folder: "/b", name: "b" });
  const first = events.since(0, "b1");
  assert.equal(first.seq, 2);
  assert.deepEqual(first.events.map((e) => e.folder), ["/a"]);
  assert.deepEqual(events.since(2, "b1").events, []);
  const work = dir("botwork");
  const registry = { ...fakeRegistry({ status: () => ({ ok: true }), open: async () => ({ url: "u" }) }), broken: [] };
  const handler = createRoutes({ reject: () => undefined, registry, cwdOf: async () => null, botDirOf: (id) => (id === "b1" ? work : null), botEvents: events });
  const made = await call(handler, "POST", "create", { kind: "video", bot: "b1" });
  assert.ok(made.body.folder.startsWith(join(work, "剪辑")));
  assert.equal((await call(handler, "GET", "projects?kind=video&bot=b1")).body.projects.length, 1);
  assert.equal((await call(handler, "GET", "projects?kind=video&bot=nope")).status, 404);
  assert.equal((await call(handler, "GET", "bot-events?bot=b2&since=0")).body.events[0].folder, "/b");
});
test("Bot 主动提议：身份里有工作台的关键词才算对得上；pitch 校验", () => {
  let mod;
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window: { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } } } });
  const video = { id: "video", hints: ["剪辑", "视频"] };
  assert.equal(mod.__test.matchesBot(video, { name: "小剪", role: "短视频剪辑师" }), true);
  assert.equal(mod.__test.matchesBot(video, { name: "小巧", role: "助理", instructions: "帮用户整理文件" }), false);
  assert.equal(mod.__test.matchesBot({ id: "x", hints: [""] }, { name: "任何人" }), false, "空关键词不算");
  assert.equal(readPack(join(FIXTURES, "video"), "builtin").pitch, "在右边和你一起剪片子");
  const root = dir("packs");
  writePack(root, "p", { id: "p", label: "P", folder: "P", pitch: "x".repeat(41) });
  assert.match(loadPacks({ builtinDir: root }).broken[0].error, /pitch/);
});

test("开发目录只在开发版认：QIAO_DEV_TOOLS=1 且设了 QIAO_WORKBENCH_DEV_DIR", async () => {
  const { devDirOf } = await import("../../internal/app/plugins/dsh-qiao-workbench/index.js");
  assert.equal(devDirOf({ QIAO_WORKBENCH_DEV_DIR: FIXTURES }), null, "发布版不认");
  assert.equal(devDirOf({ QIAO_DEV_TOOLS: "1", QIAO_WORKBENCH_DEV_DIR: FIXTURES }), FIXTURES);
  assert.ok(!existsSync(join(PLUGIN, "workbenches")), "插件目录里没有别的工作台");
  const registry = await loadRegistry({ env: { DSH_HOME: dir("dsh"), HOME: dir("h"), PATH: "" }, userDir: dir("empty") });
  assert.deepEqual([...registry.packs.keys()], [], "没有自带的");
});
// ── 项目卡片（样式稿 design/qiao-workbench/projects.html）：封面、改名、复制、删除、在访达中显示 ─────────────
function callRaw(handler, method, path) {
  const req = { method, url: PREFIX + "/" + path, headers: {}, async *[Symbol.asyncIterator]() {} };
  return new Promise((resolve) => {
    const res = { statusCode: 200, headers: null, writeHead(status, headers) { this.statusCode = status; this.headers = headers; }, end(body) { resolve({ status: this.statusCode, headers: this.headers, body }); } };
    handler(req, res);
  });
}

test("项目卡片：只认这个会话 / Bot 能看到的项目；改名、复制、删除、在访达中显示", async () => {
  const cwd = dir("cwd");
  const other = dir("other");
  const trashed = [];
  const revealed = [];
  const kind = {
    status: () => ({ ok: true }),
    duplicateSkip: (rel) => rel === ".openfilm/id" || rel.startsWith(".openfilm/cache"),
    trash: async (folder, { recheck }) => {
      await recheck();
      trashed.push(folder);
      rmSync(folder, { recursive: true });
    },
  };
  const handler = createRoutes({ reject: () => undefined, registry: fakeRegistry(kind), cwdOf: async (s) => (s === "s1" ? cwd : s === "s2" ? other : null), reveal: (f) => revealed.push(f) });
  const a = (await call(handler, "POST", "create", { kind: "video", session: "s1", name: "发布会" })).body.folder;
  mkdirSync(join(a, ".openfilm", "cache"), { recursive: true });
  writeFileSync(join(a, ".openfilm", "id"), "abc");
  writeFileSync(join(a, ".openfilm", "cover.png"), "png");
  writeFileSync(join(a, ".openfilm", "cache", "x"), "x");
  writeFileSync(join(a, "film.html"), "<film>");
  const outside = (await call(handler, "POST", "create", { kind: "video", session: "s2", name: "别人的" })).body.folder;

  // 列表带 updated
  const listed = (await call(handler, "GET", "projects?kind=video&session=s1")).body.projects;
  assert.equal(typeof listed[0].updated, "number");

  // 别的会话的项目、根本身、根外面、相对路径：一律 404，不动
  for (const folder of [outside, join(cwd, "剪辑"), cwd, "剪辑/发布会", join(cwd, "剪辑", "发布会", "..", "..")]) {
    for (const route of ["rename", "duplicate", "trash", "reveal"]) {
      assert.equal((await call(handler, "POST", route, { kind: "video", session: "s1", folder, name: "x" })).status, 404, `${route} ${folder}`);
    }
  }
  assert.ok(existsSync(outside));
  assert.deepEqual(trashed, []);

  // 复制：放在旁边「发布会 副本」，项目 id 和缓存不拷，封面跟着走；再复制一次加序号
  const copy = (await call(handler, "POST", "duplicate", { kind: "video", session: "s1", folder: a })).body;
  assert.equal(copy.name, "发布会 副本");
  assert.equal(readFileSync(join(copy.folder, "film.html"), "utf8"), "<film>");
  assert.ok(existsSync(join(copy.folder, ".openfilm", "cover.png")));
  assert.ok(!existsSync(join(copy.folder, ".openfilm", "id")));
  assert.ok(!existsSync(join(copy.folder, ".openfilm", "cache")));
  assert.equal((await call(handler, "POST", "duplicate", { kind: "video", session: "s1", folder: a })).body.name, "发布会 副本 2");

  // 改名：重名 409、名字不能用 400、改成功回新路径
  assert.equal((await call(handler, "POST", "rename", { kind: "video", session: "s1", folder: a, name: "发布会 副本" })).status, 409);
  assert.equal((await call(handler, "POST", "rename", { kind: "video", session: "s1", folder: a, name: ".." })).status, 400);
  const renamed = (await call(handler, "POST", "rename", { kind: "video", session: "s1", folder: a, name: "新品发布会" })).body;
  assert.deepEqual(renamed, { name: "新品发布会", folder: join(cwd, "剪辑", "新品发布会") });
  assert.ok(existsSync(renamed.folder) && !existsSync(a));

  // 点开头的目录（复制的临时目录、.git）不是项目
  mkdirSync(join(cwd, "剪辑", ".copy-x"));
  assert.equal((await call(handler, "POST", "trash", { kind: "video", session: "s1", folder: join(cwd, "剪辑", ".copy-x") })).status, 404);
  // 在访达中显示、删除（kind.trash）
  assert.equal((await call(handler, "POST", "reveal", { kind: "video", session: "s1", folder: renamed.folder })).status, 200);
  assert.deepEqual(revealed, [renamed.folder]);
  assert.equal((await call(handler, "POST", "trash", { kind: "video", session: "s1", folder: renamed.folder })).status, 200);
  assert.deepEqual(trashed, [renamed.folder]);
});

test("项目卡片：改名交给 kind（OpenFilm 的接口），kind 没登记过回 null 时框架自己改；kind 报的错原样带回", async () => {
  const cwd = dir("cwd");
  const moves = [];
  const kind = {
    status: () => ({ ok: true }),
    async rename(folder, name) {
      moves.push(name);
      if (name === "忙") throw Object.assign(new Error("这个项目正在生成素材"), { status: 409 });
      if (name === "自己改") return null;
      const to = join(dirname(folder), name);
      (await import("node:fs")).renameSync(folder, to);
      return to;
    },
  };
  const handler = createRoutes({ reject: () => undefined, registry: fakeRegistry(kind), cwdOf: async () => cwd });
  const a = (await call(handler, "POST", "create", { kind: "video", session: "s", name: "a" })).body.folder;
  const busy = await call(handler, "POST", "rename", { kind: "video", session: "s", folder: a, name: "忙" });
  assert.equal(busy.status, 409);
  assert.match(busy.body.error, /生成素材/);
  const b = (await call(handler, "POST", "rename", { kind: "video", session: "s", folder: a, name: "b" })).body.folder;
  const c = (await call(handler, "POST", "rename", { kind: "video", session: "s", folder: b, name: "自己改" })).body.folder;
  assert.equal(c, join(cwd, "剪辑", "自己改"));
  assert.ok(existsSync(c));
  assert.deepEqual(moves, ["忙", "b", "自己改"]);
});

test("项目卡片：列表合并 kind.describe（时长、有没有封面）；describe 出错或太慢列表照样出；封面只给图片", async () => {
  const cwd = dir("cwd");
  let mode = "ok";
  const kind = {
    status: () => ({ ok: true }),
    async describe(folders) {
      if (mode === "throw") throw new Error("Studio 起不来");
      if (mode === "slow") return new Promise(() => {});
      return Object.fromEntries(folders.map((f) => [f, { duration: 42.5, poster: true }]));
    },
    async poster(folder) {
      if (folder.endsWith("坏")) return { type: "text/html", bytes: Buffer.from("<script>") };
      if (folder.endsWith("钥匙")) return { type: "image/jpeg", bytes: Buffer.from("-----BEGIN OPENSSH PRIVATE KEY-----\nabc") };
      return { type: "image/jpeg", bytes: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]) };
    },
  };
  const handler = createRoutes({ reject: () => undefined, registry: fakeRegistry(kind), cwdOf: async () => cwd });
  const a = (await call(handler, "POST", "create", { kind: "video", session: "s", name: "a" })).body.folder;
  const bad = (await call(handler, "POST", "create", { kind: "video", session: "s", name: "坏" })).body.folder;
  const list = (await call(handler, "GET", "projects?kind=video&session=s")).body.projects;
  assert.deepEqual(list.map((p) => [p.duration, p.poster]), [[42.5, true], [42.5, true]]);
  mode = "throw";
  assert.equal((await call(handler, "GET", "projects?kind=video&session=s")).body.projects[0].poster, undefined);
  mode = "slow";
  const started = Date.now();
  assert.equal((await call(handler, "GET", "projects?kind=video&session=s")).body.projects.length, 2);
  assert.ok(Date.now() - started < 6000);
  const pic = await callRaw(handler, "GET", `poster?kind=video&session=s&folder=${encodeURIComponent(a)}`);
  assert.equal(pic.status, 200);
  assert.equal(pic.headers["content-type"], "image/jpeg");
  assert.equal(pic.headers["x-content-type-options"], "nosniff");
  assert.equal((await callRaw(handler, "GET", `poster?kind=video&session=s&folder=${encodeURIComponent(bad)}`)).status, 404, "不是图片的不给");
  // 复查 12-10 blocking：kind 说是 jpeg、内容其实是私钥（Bot 把 cover.jpg 链到 ~/.ssh/id_rsa）→ 按文件头认，不给
  const key = (await call(handler, "POST", "create", { kind: "video", session: "s", name: "钥匙" })).body.folder;
  assert.equal((await callRaw(handler, "GET", `poster?kind=video&session=s&folder=${encodeURIComponent(key)}`)).status, 404);
  assert.equal((await callRaw(handler, "GET", `poster?kind=video&session=s&folder=${encodeURIComponent(join(cwd, "外面"))}`)).status, 404);
});

test("在访达中显示：各平台的命令（Windows 原样传 /select,\"路径\"）", async () => {
  const { revealCommand } = await import("../../internal/app/plugins/dsh-qiao-workbench/lib/projects.js");
  assert.deepEqual(revealCommand("/a b/c", "darwin"), ["open", ["-R", "/a b/c"]]);
  assert.deepEqual(revealCommand("C:\\a b\\c", "win32"), ["explorer.exe", ['/select,"C:\\a b\\c"'], { windowsVerbatimArguments: true }]);
});

test("删除：kind 等 Studio 的时候项目根被换成符号链接，动手前的再查一次挡住", { skip: process.platform === "win32" }, async () => {
  const cwd = dir("cwd");
  const outside = dir("outside");
  mkdirSync(join(outside, "同名"));
  let swapped = false;
  const kind = {
    status: () => ({ ok: true }),
    async trash(folder, { recheck }) {
      // 模拟：等 Studio 期间 Bot 把「剪辑」换成指到外面的链接
      rmSync(join(cwd, "剪辑"), { recursive: true });
      symlinkSync(outside, join(cwd, "剪辑"));
      swapped = true;
      await recheck();
      rmSync(folder, { recursive: true });
    },
  };
  const handler = createRoutes({ reject: () => undefined, registry: fakeRegistry(kind), cwdOf: async () => cwd });
  const made = (await call(handler, "POST", "create", { kind: "video", session: "s", name: "同名" })).body.folder;
  assert.equal((await call(handler, "POST", "trash", { kind: "video", session: "s", folder: made })).status, 404);
  assert.ok(swapped);
  assert.ok(existsSync(join(outside, "同名")), "外面的没删");
});

test("Bot 页：群的文件夹就是 Bot 的工作目录（或两个群共用）时，项目只列一次（用户 12-10）", async () => {
  const work = dir("botwork");
  const other = dir("roomwork");
  const handler = createRoutes({ reject: () => undefined, registry: fakeRegistry({ status: () => ({ ok: true }) }), cwdOf: async () => null, botDirOf: () => work, botRoomsOf: () => [{ roomId: "r1", name: "短视频组", dir: work }, { roomId: "r2", name: "另一个", dir: other }, { roomId: "r3", name: "同一个文件夹", dir: other }] });
  await call(handler, "POST", "create", { kind: "video", bot: "b1", name: "片子" });
  mkdirSync(join(other, "剪辑", "群里的"), { recursive: true });
  const body = (await call(handler, "GET", "projects?kind=video&bot=b1")).body;
  assert.deepEqual(body.projects.map((p) => p.name), ["片子"]);
  assert.deepEqual(body.rooms.map((r) => [r.name, r.projects.map((p) => p.name)]), [["另一个", ["群里的"]]]);
});

test("Bot 页点项目里的文件：开到这个 Bot 的右栏（文件打开器）；别的文件、没开的工作台不认领（用户 12-10）", () => {
  let mod;
  const store = new Map();
  const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window: { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } } }, localStorage, globalThis: { localStorage } });
  const T = mod.__test;
  T.kindsById.set("video", { id: "video", label: "剪辑", folder: "剪辑", ok: true });
  const opened = [];
  const page = { botId: "b1", kinds: ["video"], side: { open: (key) => opened.push(key) } };
  assert.equal(T.openProjectFile("/Volumes/Work/qiao-shorts/剪辑/未命名 2026-12-10 1931/film.html", page), true);
  assert.equal(opened.length, 1);
  assert.equal(T.openProjectFile("C:\\work\\剪辑\\片子\\assets\\a.mp4", page), true, "Windows 路径、项目里更深的文件也认");
  assert.equal(T.openProjectFile("/Volumes/Work/qiao-shorts/报告.md", page), false);
  assert.equal(T.openProjectFile("/Volumes/Work/qiao-shorts/剪辑", page), false, "项目根本身不是项目");
  assert.equal(T.openProjectFile("/x/剪辑/片子/film.html", { ...page, kinds: [] }), false, "这个 Bot 没开剪辑");
  assert.equal(T.openProjectFile("/x/剪辑/片子/film.html", null), false, "不在 Bot 页");
  // 带 #t= 的：记下来交给编辑器（OpenFilm 的 open 命令，时间线跳过去）；光是 film.html 不用
  assert.equal(T.openProjectFile("/Volumes/Work/qiao-shorts/剪辑/片子/film.html#t=2.3", page), true);
  assert.equal(T.editorLinks.take("/Volumes/Work/qiao-shorts/剪辑/片子"), "film.html#t=2.3");
  T.openProjectFile("/Volumes/Work/qiao-shorts/剪辑/片子/film.html", page);
  assert.equal(T.editorLinks.take("/Volumes/Work/qiao-shorts/剪辑/片子"), null);
  T.openProjectFile("/Volumes/Work/qiao-shorts/剪辑/片子/assets/a.mp4", page);
  assert.equal(T.editorLinks.take("/Volumes/Work/qiao-shorts/剪辑/片子"), "assets/a.mp4");
  // 群页：算到做这种工作台的成员名下（标签按「群 + 成员」记）
  const revealed = [];
  const roomPage = { kinds: ["video"], tabsKeyFor: () => "room:rA:b9", onReveal: (k) => revealed.push(k), side: { open: () => {} } };
  assert.equal(T.openProjectFile("/x/视频组/剪辑/片子/film.html", roomPage), true);
  assert.deepEqual(T.botTabs.get("room:rA:b9").active, "/x/视频组/剪辑/片子");
  assert.deepEqual(revealed, ["video"]);
  assert.equal(T.openProjectFile("/x/剪辑/片子/film.html", { ...roomPage, tabsKeyFor: () => null }), false, "群里没人做这种工作台");
  // 记得项目是谁打开的：tabsKeyFor 收到文件夹（按它找成员）
  T.projectOwners.set("/x/视频组/剪辑/剪辑师的", "editor");
  assert.equal(T.projectOwners.get("/x/视频组/剪辑/剪辑师的"), "editor");
  const asked = [];
  T.openProjectFile("/x/视频组/剪辑/剪辑师的/film.html", { ...roomPage, tabsKeyFor: (kind, folder) => (asked.push([kind, folder]), "room:rA:editor") });
  assert.deepEqual(asked, [["video", "/x/视频组/剪辑/剪辑师的"]]);
});

test("编辑器里「在聊天里引用」：link 接成项目里的完整路径，交给输入框的 qiao.refs（打开这个工作台的那个对话）；聊天里点卡片在右栏打开", () => {
  let mod;
  const added = [];
  const g = { [Symbol.for("qiao.refs")]: { add: (where, refs, options) => (added.push({ where, refs, options }), true) } };
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window: { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } } }, globalThis: g, setTimeout: () => 0 });
  const T = mod.__test;
  const plain = (value) => JSON.parse(JSON.stringify(value));
  T.kindsById.set("video", { id: "video", label: "剪辑", folder: "剪辑", ok: true });
  // 项目里的相对链接才接；带协议、绝对路径、.. 的不要
  assert.equal(T.projectLink("/p/剪辑/片子", "film.html#shot1"), "/p/剪辑/片子/film.html#shot1");
  assert.equal(T.projectLink("C:\\w\\剪辑\\片子", "assets/a.mp4#t=2"), "C:\\w\\剪辑\\片子\\assets\\a.mp4#t=2");
  for (const bad of ["https://x/y", "/etc/passwd", "../x", "a/../../b", "a\\..\\..\\x", "", "#t=1"]) assert.equal(T.projectLink("/p/剪辑/片子", bad), "", bad);
  const clip = { kind: "video.clip", label: "shot1", detail: "0.0–3.0 秒", link: "film.html#shot1", icon: "video", text: "clip `shot1`" };
  assert.equal(T.referFromEditor({ chat: "bot:b1" }, "/p/剪辑/片子", { type: "refer", reference: clip }), true);
  assert.deepEqual(plain(added.at(-1)), { where: { chat: "bot:b1" }, refs: [{ ...clip, link: "/p/剪辑/片子/film.html#shot1" }] });
  T.referFromEditor({ session: "s1" }, "/p/剪辑/片子", { type: "ask", text: "讲讲这是怎么做的", refs: [{ kind: "video.example", label: "示例", link: "https://openfilm.dev/x" }, null] });
  assert.deepEqual(plain(added.at(-1)), { where: { session: "s1" }, refs: [{ kind: "video.example", label: "示例" }], options: { text: "讲讲这是怎么做的" } });
  assert.equal(T.referFromEditor(null, "/p/剪辑/片子", { type: "refer", reference: clip }), false, "不知道是哪个对话");
  // 认路径
  assert.deepEqual(plain(T.projectPath("/p/剪辑/片子/film.html#shot1", ["video"])), { kind: "video", folder: "/p/剪辑/片子", link: "film.html#shot1" });
  assert.deepEqual(plain(T.projectPath("/p/剪辑/片子/film.html", ["video"])), { kind: "video", folder: "/p/剪辑/片子", link: "" });
  assert.equal(T.projectPath("/p/报告.md", ["video"]), null);
  // 点卡片：Agent 会话在它的右栏打开，跳到那个片段
  const log = [];
  const sidebar = {
    actionsFor: () => ({ setExpanded: () => log.push("expand"), focusTab: () => {} }),
    tabsIn: () => [],
    openTabIn: (s, kind, opts) => log.push(`open ${s} ${kind} ${opts.params.folder}`),
  };
  const detail = { ref: { kind: "video.clip", link: "/p/剪辑/片子/film.html#shot1" }, where: { session: "s1" }, handled: false };
  assert.equal(T.applyRefOpen(detail, sidebar), true);
  assert.equal(detail.handled, true);
  assert.deepEqual(plain(log), ["expand", "open s1 workbench-video /p/剪辑/片子"]);
  assert.equal(T.editorLinks.take("/p/剪辑/片子"), "film.html#shot1");
  assert.equal(T.applyRefOpen(detail, sidebar), false, "已经有人打开了");
  assert.equal(T.applyRefOpen({ ref: { kind: "x", link: "/p/报告.md" }, where: { session: "s1" } }, sidebar), false, "不是工作台项目里的");
  assert.equal(T.applyRefOpen({ ref: { kind: "video.clip", link: "/p/剪辑/片子/film.html" }, where: { chat: "bot:b1" } }, sidebar), false, "不在 Bot 页");
});

test("Bot 打开剪辑：工作台声明的按需工具组（toolGroups: video）给这个会话加载上；Agent 会话不用（用户 12-10：剪辑要能看视频）", async () => {
  const cwd = dir("botcwd");
  const loads = [];
  const withGroups = { ...pack, toolGroups: ["video"] };
  const registry = { packs: new Map([["video", withGroups]]), kinds: new Map([["video", { status: () => ({ ok: true }), open: async () => ({ url: "x" }) }]]) };
  const bot = { botIdOf: (sid) => (sid === "bs" ? "b1" : null), kindsOf: () => ["video"], onOpen: () => {}, loadToolGroups: (sid, groups) => loads.push([sid, groups]) };
  const tool = createTool({ registry, skillOf: () => null, bot });
  await tool.execute({ kind: "video" }, { agent: { session: { id: "bs", header: { cwd } } } });
  await tool.execute({ kind: "video" }, { agent: { session: { id: "agent", header: { cwd } } } });
  assert.deepEqual(loads, [["bs", ["video"]]]);
  const { readPack } = await import("../../internal/app/plugins/dsh-qiao-workbench/lib/packs.js");
  const d = writePack(dir("packs"), "x", { id: "x", label: "X", folder: "X", toolGroups: ["video"] });
  assert.deepEqual(readPack(d, "user").toolGroups, ["video"]);
  assert.match(readPack(writePack(dir("packs"), "y", { id: "y", label: "Y", folder: "Y", toolGroups: "video" }), "user").error, /toolGroups/);
});

test("群页的工作台：事件按群 / Bot 自己的分开取；项目可以只看、新建在这个 Bot 所在的这个群的文件夹（用户 12-10）", async () => {
  const work = dir("botwork");
  const roomA = dir("roomA");
  const roomB = dir("roomB");
  const events = createBotEvents();
  const rooms = { b1: [{ roomId: "rA", name: "视频组", dir: roomA }, { roomId: "rB", name: "别的", dir: roomB }], b2: [{ roomId: "rA", name: "视频组", dir: roomA }] };
  const handler = createRoutes({ reject: () => undefined, registry: fakeRegistry({ status: () => ({ ok: true }) }), cwdOf: async () => null, botDirOf: (id) => (id === "b1" || id === "b2" ? work : null), botRoomsOf: (id) => rooms[id] ?? [], botEvents: events });
  events.push({ botId: "b1", kind: "video", folder: join(work, "剪辑", "私聊的"), name: "私聊的" });
  events.push({ botId: "b1", kind: "video", folder: join(roomA, "剪辑", "群A的"), name: "群A的" });
  events.push({ botId: "b2", kind: "video", folder: join(roomA, "剪辑", "b2 在群A"), name: "b2 在群A" });
  events.push({ botId: "b1", kind: "video", folder: join(roomB, "剪辑", "群B的"), name: "群B的" });
  const names = async (q) => (await call(handler, "GET", `bot-events?${q}`)).body.events.map((e) => e.name);
  assert.deepEqual(await names("bot=b1&scope=own"), ["私聊的"], "Bot 私聊页不要群里的");
  assert.deepEqual(await names("room=rA"), ["群A的", "b2 在群A"], "群页要各成员在这个群里的");
  assert.deepEqual(await names("bot=b1"), ["私聊的", "群A的", "群B的"], "不带的照旧");

  const made = (await call(handler, "POST", "create", { kind: "video", bot: "b1", room: "rA", name: "群里新建" })).body;
  assert.equal(made.folder, join(roomA, "剪辑", "群里新建"));
  const listed = (await call(handler, "GET", "projects?kind=video&bot=b1&room=rA")).body;
  assert.deepEqual(listed.projects.map((p) => p.name), ["群里新建"]);
  assert.deepEqual(listed.rooms, [], "只看这个群");
  assert.equal((await call(handler, "POST", "create", { kind: "video", bot: "b2", room: "rB" })).status, 404, "不是这个群的成员");
});

test("Bot 的工作目录就是群的文件夹：按在哪个会话里打开的分私聊和群里的活，不按文件夹（用户 12-10）", async () => {
  const shared = dir("shared");
  const events = createBotEvents();
  const handler = createRoutes({ reject: () => undefined, registry: fakeRegistry({ status: () => ({ ok: true }) }), cwdOf: async () => null, botDirOf: () => shared, botRoomsOf: () => [{ roomId: "rA", name: "短视频组", dir: shared }], botEvents: events });
  events.push({ botId: "b1", kind: "video", folder: join(shared, "剪辑", "私聊里开的"), name: "私聊里开的", roomId: null });
  events.push({ botId: "b1", kind: "video", folder: join(shared, "剪辑", "群里开的"), name: "群里开的", roomId: "rA" });
  const names = async (q) => (await call(handler, "GET", `bot-events?${q}`)).body.events.map((e) => e.name);
  assert.deepEqual(await names("bot=b1&scope=own"), ["私聊里开的"]);
  assert.deepEqual(await names("room=rA"), ["群里开的"]);
  // workbench_open 记下在哪个群里
  const opens = [];
  const bot = { botIdOf: () => "b1", kindsOf: () => ["video"], roomIdOf: (sid) => (sid === "seat" ? "rA" : null), onOpen: (e) => opens.push(e.roomId) };
  const tool = createTool({ registry: fakeRegistry({ status: () => ({ ok: true }), open: async () => ({ url: "x" }) }), skillOf: () => null, bot });
  await tool.execute({ kind: "video" }, { agent: { session: { id: "seat", header: { cwd: shared } } } });
  await tool.execute({ kind: "video" }, { agent: { session: { id: "dm", header: { cwd: shared } } } });
  assert.deepEqual(opens, ["rA", null]);
});

test("工作台清单的 notes：每次 workbench_open 都附在结果后面（技能只读一次，用户 12-10：剪辑师不知道能看视频）", async () => {
  const cwd = dir("cwd");
  const withNotes = { ...pack, notes: ["看素材用 video_storyboard。", "看整片用 openfilm film watch。"] };
  const registry = { packs: new Map([["video", withNotes]]), kinds: new Map([["video", { status: () => ({ ok: true }), open: async () => ({ url: "x" }) }]]) };
  const tool = createTool({ registry, skillOf: () => "workbench-video" });
  const value = await tool.execute({ kind: "video" }, { agent: { session: { id: "s", header: { cwd } } } });
  const text = tool.output.render({}, value)[0].text;
  assert.match(text, /看素材用 video_storyboard。\n看整片用 openfilm film watch。$/);
  const { readPack } = await import("../../internal/app/plugins/dsh-qiao-workbench/lib/packs.js");
  assert.match(readPack(writePack(dir("packs"), "z", { id: "z", label: "Z", folder: "Z", notes: ["x".repeat(201)] }), "user").error, /notes/);
});

// ── 不分项目的工作台、包自己的工具（「手机」工作台，设计稿 design/qiao-workbench-phone） ──────────────
test("清单 project: false：读得出来，不是布尔值报错", () => {
  const root = dir("packs");
  assert.equal(readPack(writePack(root, "phone", { id: "phone", label: "手机", folder: "手机", project: false }), "builtin").project, false);
  assert.equal(readPack(writePack(root, "video2", { id: "video2", label: "剪辑", folder: "剪辑" }), "builtin").project, true);
  assert.match(readPack(writePack(root, "bad", { id: "bad", label: "坏", folder: "坏", project: "no" }), "builtin").error, /project 要是 true 或 false/);
});

test("不分项目：workbench_open、项目列表、新建都是同一个共用文件夹", async () => {
  const shared = dir("shared");
  const phone = { id: "phone", label: "手机", folder: "手机", project: false, source: "builtin" };
  const opened = [];
  const registry = { broken: [], packs: new Map([["phone", phone]]), kinds: new Map([["phone", { status: () => ({ ok: true }), open: async ({ folder }) => (opened.push(folder), { url: "http://127.0.0.1:2/" }) }]]) };
  const tool = createTool({ registry, skillOf: () => null, sharedBase: shared });
  const first = await tool.execute({ kind: "phone", project: "随便", new: true }, { agent: { session: { id: "s1", header: { cwd: dir("cwd") } } } });
  assert.equal(first.folder, join(shared, "phone"));
  assert.equal(first.name, "手机");
  const again = await tool.execute({ kind: "phone" }, { agent: { session: { id: "s2", header: { cwd: dir("cwd") } } } });
  assert.equal(again.folder, first.folder);
  assert.equal(again.created, false);
  const handler = createRoutes({ reject: () => undefined, registry, cwdOf: async () => null, sharedBase: shared });
  const kinds = (await call(handler, "GET", "kinds")).body.kinds;
  assert.deepEqual([kinds[0].project, kinds[0].shared], [false, first.folder]);
  // 会话找不到工作目录也照样列（不依赖工作目录）。
  assert.deepEqual((await call(handler, "GET", "projects?kind=phone&session=nope")).body.projects.map((p) => p.folder), [first.folder]);
  assert.equal((await call(handler, "POST", "create", { kind: "phone", session: "nope" })).body.folder, first.folder);
  assert.throws(() => sharedProject(null, phone), /没有共用文件夹/);
  // 第一次打开（共用文件夹还没建，GET kinds 只给路径）：打开时建好，不报「不在了」。
  const fresh = dir("shared2");
  const handler2 = createRoutes({ reject: () => undefined, registry, cwdOf: async () => null, sharedBase: fresh });
  const shared2 = (await call(handler2, "GET", "kinds")).body.kinds[0].shared;
  assert.equal(existsSync(shared2), false);
  const opened2 = await call(handler2, "POST", "open", { kind: "phone", folder: shared2 });
  assert.equal(opened2.status, 200);
  assert.ok(existsSync(shared2));
});

test("包自己的工具：用户自己做的包不给，坏的跳过", () => {
  const tool = { name: "phone_screen", execute: async () => ({}) };
  const registry = { kinds: new Map([["phone", { tools: [tool, { name: "no-exec" }, null] }], ["mine", { tools: [tool] }]]) };
  assert.deepEqual(packTools(registry, { id: "phone", source: "cloud" }).map((t) => t.name), ["phone_screen"]);
  assert.deepEqual(packTools(registry, { id: "mine", source: "user" }), []);
  assert.deepEqual(packTools({ kinds: new Map() }, { id: "x", source: "cloud" }), []);
});

test("宿主接口：会话归谁（Bot 的会话都算这个 Bot）、在哪儿、dsh 服务晚绑定", () => {
  let ctx = null;
  const rt = { browserKeyOf: (id) => (id === "botSeat" ? "bot:b1" : undefined), browserPlaceOf: (id) => (id === "botSeat" ? "小满 的私聊" : "") };
  const host = hostApi(() => ctx, () => rt);
  assert.equal(host.ownerOf("botSeat"), "bot:b1");
  assert.equal(host.ownerOf("agent1"), "session:agent1");
  assert.equal(host.placeOf("botSeat"), "小满 的私聊");
  assert.equal(host.placeOf("agent1"), null);
  assert.equal(host.approval(), undefined);
  ctx = { get: (name) => (name === "approval" ? "A" : undefined) };
  assert.equal(host.approval(), "A");
  // qiao-bot 不在。
  assert.equal(hostApi(() => null, () => null).ownerOf("x"), "session:x");
});

test("kind 拿到宿主接口：云端和开发目录的包有，用户自己做的没有", async () => {
  const builtin = dir("builtin");
  writePack(builtin, "phone", { id: "phone", label: "手机", folder: "手机", project: false }, { "kind.js": "export function create(api) { return { hasHost: api.host !== undefined, open: async () => ({ url: 'x' }) }; }" });
  const registry = await loadRegistry({ env: { HOME: dir("home") }, builtinDir: builtin, media: {}, host: { mark: 1 } });
  assert.equal(registry.kinds.get("phone").hasHost, true);
  const user = dir("user");
  writePack(user, "mine", { id: "mine", label: "我的", folder: "我的" }, { "kind.js": "export function create(api) { return { hasHost: api.host !== undefined, open: async () => ({ url: 'x' }) }; }" });
  const mine = await loadRegistry({ env: { HOME: dir("home") }, builtinDir: null, userDir: user, media: {}, host: { mark: 1 } });
  assert.equal(mine.kinds.get("mine").hasHost, false);
});

test("kind 拿得到独立网页用的 qiao-ui（客户端带的那份）", async () => {
  const { qiaoUiDir } = await import("../../internal/app/plugins/dsh-qiao-workbench/index.js");
  const dirOf = qiaoUiDir();
  assert.ok(dirOf !== null, "dsh-qiao-ui/standalone 要有 qiao-ui.js 和 React");
  for (const f of ["qiao-ui.js", "tokens.css", "components.css", "react.production.min.js", "react-dom.production.min.js"]) assert.ok(existsSync(join(dirOf, f)), f);
  assert.equal(qiaoUiDir(dir("none")), null);
});
