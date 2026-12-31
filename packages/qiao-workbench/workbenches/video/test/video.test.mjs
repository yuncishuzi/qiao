// 剪辑工作台（OpenFilm）：kind.js、包装脚本、技能改写成手册、编辑器页面和宿主脚本、Studio 进程管理（假的 OpenFilm 和 Studio）。
// 跑：node --test workbenches/video/test/*.test.mjs（仓库根目录 npm test 跑全部）
// 从 qiao scripts/workbench/workbench.test.mjs 挪来（2026-12-10，工作台移出客户端）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { buildEditor, create, duplicateSkip, LAUNCHER, locateOpenfilm, manualSection, MAX_RESTARTS, onPath, personKey, rewriteSkill, RUNNER, studioEnvOf, wrapperScripts, writeManuals } from "../kind.js";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "qwb-video-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const dir = (name = "d") => {
  const d = join(tmp, `${name}-${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
};

function fakeOpenfilm(version = "0.5.5") {
  const pkg = join(dir("pkg"), "openfilm");
  mkdirSync(join(pkg, "bin"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "openfilm", version }));
  writeFileSync(join(pkg, "bin", "openfilm.mjs"), "console.log('ARGS', JSON.stringify(process.argv.slice(2)))\n");
  mkdirSync(join(pkg, "studio", "ui", "dist", "assets"), { recursive: true });
  writeFileSync(join(pkg, "studio", "ui", "dist", "index.html"), "<!doctype html><html><head>\n<meta charset=utf-8>\n<script>/* theme */</script>\n<script type=module src=/assets/main.js></script></head><body></body></html>");
  writeFileSync(join(pkg, "studio", "ui", "dist", "assets", "main.js"), "// main");
  for (const name of ["film", "cut", "media", "canvas", "blender"]) {
    mkdirSync(join(pkg, "plugins", name, "skills", name), { recursive: true });
    writeFileSync(join(pkg, "plugins", name, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: About ${name}. Read openfilm/film first.\n---\n\n# ${name}\n\nUse \`npx -y openfilm@latest ${name}\`.\n`);
  }
  return pkg;
}

function runHost({ search = "?qtheme=light&qparent=http%3A%2F%2F127.0.0.1%3A61234", path = "/projects/P1" } = {}) {
  const posted = [];
  const listeners = [];
  const local = new Map();
  const session = new Map();
  const parent = { postMessage: (message, origin) => posted.push({ message: JSON.parse(JSON.stringify(message)), origin }) };
  const window = {
    parent,
    location: { search, pathname: path },
    sessionStorage: { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => session.set(k, String(v)) },
    addEventListener: (type, fn) => type === "message" && listeners.push(fn),
  };
  const styles = [];
  const document = { documentElement: { dataset: {} }, head: { appendChild: (el) => styles.push(el.textContent) }, createElement: () => ({ textContent: "" }) };
  const localStorage = { getItem: (k) => local.get(k) ?? null, setItem: (k, v) => local.set(k, String(v)) };
  vm.runInNewContext(readFileSync(join(HERE, "editor-host.js"), "utf8"), { window, document, localStorage, location: window.location, URLSearchParams, Promise, JSON, String });
  const deliver = (data, { source = parent, origin = "http://127.0.0.1:61234" } = {}) => listeners.forEach((fn) => fn({ source, origin, data }));
  return { window, document, local, session, posted, deliver, styles };
}

test("技能改写：命令换成 openfilm，技能名里的 / 换成 -，网址不动", () => {
  const out = rewriteSkill("Run `npx -y openfilm@latest film look 4.5`. Read `openfilm/film` first (after openfilm/media). See github.com/openfilm/openfilm.");
  assert.equal(out, "Run `openfilm film look 4.5`. Read `openfilm-film` first (after openfilm-media). See github.com/openfilm/openfilm.");
});

test("找 OpenFilm：环境变量、下载目录、npx 缓存里钉住的版本", () => {
  const pkg = fakeOpenfilm();
  assert.equal(locateOpenfilm({ env: { QIAO_OPENFILM_DIR: pkg, HOME: dir("h") } }).source, "env");
  const home = dir("home");
  mkdirSync(join(home, "pkg", "node_modules"), { recursive: true });
  const npxHome = dir("npxhome");
  const wrong = join(npxHome, ".npm", "_npx", "aaa", "node_modules");
  const right = join(npxHome, ".npm", "_npx", "bbb", "node_modules");
  mkdirSync(wrong, { recursive: true });
  mkdirSync(right, { recursive: true });
  symlinkSync(fakeOpenfilm("0.6.0"), join(wrong, "openfilm"));
  symlinkSync(pkg, join(right, "openfilm"));
  const found = locateOpenfilm({ env: { HOME: npxHome }, home });
  assert.equal(found.source, "npx");
  assert.equal(found.version, "0.5.5");
  assert.equal(locateOpenfilm({ env: { HOME: dir("empty") }, home }), null);
});

test("OpenFilm 技能改写成手册文件，不单独注册；workbench-video 末尾列出路径", () => {
  const out = dir("manual");
  const manuals = writeManuals(fakeOpenfilm(), out);
  assert.deepEqual(manuals.map((m) => m.name), ["film", "cut", "media"], "blender 等不要；画布先不给（用户 12-10）");
  const cut = readFileSync(join(out, "cut.md"), "utf8");
  assert.match(cut, /`openfilm cut`/);
  assert.ok(!cut.includes("openfilm-film") && !cut.includes("npx"), "互相引用换成路径，命令换成 openfilm");
  const section = manualSection(manuals);
  assert.match(section, /## OpenFilm 手册/);
  assert.equal(section.split("\n").filter((l) => l.startsWith("- ")).length, 3, "一份一行");
  assert.match(manualSection([]), /没准备好/);
  assert.ok(section.includes(join(out, "film.md")));
});

test("剪辑 kind：augmentSkill 给 workbench-video 补上手册，找不到 OpenFilm 时原样", () => {
  const env = { QIAO_OPENFILM_DIR: fakeOpenfilm(), PATH: "" };
  const home = dir("vhome");
  const skill = { name: "workbench-video", content: "正文" };
  const got = create({ home, dshHome: dir("dsh"), env }).augmentSkill(skill);
  assert.match(got.content, /^正文\n\n## OpenFilm 手册/);
  assert.equal(create({ home: dir("vhome"), dshHome: dir("dsh"), env: { HOME: dir("h"), PATH: "" } }).augmentSkill(skill), skill);
});

test("Bot 的 openfilm 命令：open 和 update 被拦下，其余原样交给 OpenFilm（退出码带回）", { skip: process.platform === "win32" }, () => {
  const pkg = fakeOpenfilm();
  const d = dir("bin");
  const { sh } = wrapperScripts();
  writeFileSync(join(d, "openfilm"), sh, { mode: 0o755 });
  const env = { ...process.env, QIAO_OPENFILM_NODE: process.execPath, QIAO_OPENFILM_RUN: RUNNER, QIAO_OPENFILM_CLI: join(pkg, "bin", "openfilm.mjs") };
  const blocked = spawnSync(join(d, "openfilm"), ["open", "demo"], { encoding: "utf8", env });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /workbench_open/);
  assert.equal(spawnSync(join(d, "openfilm"), ["update"], { encoding: "utf8", env }).status, 2);
  const passed = spawnSync(join(d, "openfilm"), ["film", "look", "it's 4.5"], { encoding: "utf8", env });
  assert.equal(passed.status, 0, passed.stderr);
  assert.equal(passed.stdout.trim(), `ARGS ${JSON.stringify(["film", "look", "it's 4.5"])}`);
  // OpenFilm 打印的地址里的 key 隐去
  writeFileSync(join(pkg, "bin", "openfilm.mjs"), "console.log('Studio http://127.0.0.1:4747/open?key=abc123DEF&to=%2F'); console.error('x?key=zz9'); process.exit(3)\n");
  const red = spawnSync(join(d, "openfilm"), ["film", "look"], { encoding: "utf8", env });
  assert.equal(red.status, 3, "退出码带回");
  assert.match(red.stdout, /open\?key=…&to=/);
  assert.ok(!red.stdout.includes("abc123DEF") && !red.stderr.includes("zz9"), "key 不出现");
});

test("Bot 的 openfilm 命令：截帧前渲染组件没装好就等（报进度），装好接着跑；一直失败就放弃并说清楚", async () => {
  const pkg = fakeOpenfilm();
  const render = dir("render");
  const statusFile = join(dir("st"), "chs.status.json");
  writeFileSync(statusFile, JSON.stringify({ state: "downloading", done: 50, total: 100 }));
  const env = { ...process.env, QIAO_OPENFILM_CLI: join(pkg, "bin", "openfilm.mjs"), QIAO_WB_RENDER_DIR: render, QIAO_WB_RENDER_STATUS: statusFile };
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, [RUNNER, "film", "look", "1"], { env });
  let err = "";
  let out = "";
  child.stderr.on("data", (c) => (err += c));
  child.stdout.on("data", (c) => (out += c));
  await new Promise((r) => setTimeout(r, 1500));
  assert.match(err, /渲染组件还在下载（50%）/);
  assert.equal(out, "", "还没跑 OpenFilm");
  writeFileSync(join(render, ".complete"), "{}");
  const code = await new Promise((r) => child.on("exit", r));
  assert.equal(code, 0);
  assert.match(out, /ARGS/);
  // 不需要渲染的命令不等
  const quick = spawnSync(process.execPath, [RUNNER, "cut", "add"], { encoding: "utf8", env: { ...env, QIAO_WB_RENDER_DIR: dir("never") } });
  assert.equal(quick.status, 0);
  // 等太久放弃
  const gave = spawnSync(process.execPath, [RUNNER, "film", "render"], { encoding: "utf8", env: { ...env, QIAO_WB_RENDER_DIR: dir("never"), QIAO_WB_WAIT_MS: "1200" } });
  assert.equal(gave.status, 1);
  assert.match(gave.stderr, /等渲染组件下载等太久/);
});

test("剪辑 kind：setup 写环境和 openfilm，open 拉起 Studio、登记项目（不用 /api/open），闲了请它退出", async () => {
  const pkg = fakeOpenfilm();
  const home = dir("vhome");
  const dshHome = dir("dsh");
  mkdirSync(join(dshHome, "qiao-video", "bin"), { recursive: true });
  const env = { QIAO_OPENFILM_DIR: pkg, PATH: "/usr/bin" };
  let clock = 1000;
  const calls = [];
  let up = false;
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body });
    if (url.endsWith("/api/health")) return { json: async () => (up ? { product: "openfilm-studio" } : {}) };
    if (url.endsWith("/api/projects")) return { ok: true, status: 200, json: async () => ({ project: { id: "P1" } }) };
    if (url.endsWith("/api/quit")) return { ok: true, status: 200, json: async () => ({}) };
    throw new Error(`unexpected ${url}`);
  };
  const spawned = [];
  const spawnImpl = (cmd, args, opts) => {
    const entry = { cmd, args, env: opts.env, stdio: opts.stdio, stdin: null };
    spawned.push(entry);
    mkdirSync(join(home, "studio"), { recursive: true });
    writeFileSync(join(home, "studio", "run.json"), JSON.stringify({ origin: "http://127.0.0.1:4999", key: "a".repeat(48), keyKind: "agent", pid: 1 }));
    up = true;
    return { once() {}, unref() {}, stdin: { end: (text) => (entry.stdin = text) } };
  };
  const ffmpeg = join(dshHome, "qiao-video", "bin", "ffmpeg-9.0.2-1", "ffmpeg");
  let ensured = 0;
  const media = { ensureFfmpeg: async () => (ensured++, { ffmpeg, ffprobe: ffmpeg + "probe", source: "qiao" }) };
  const kind = create({ home, dshHome, env, execPath: process.execPath, fetchImpl, spawnImpl, now: () => clock, media });
  assert.equal(kind.status().ok, true);
  assert.equal(kind.setup(), true);
  assert.equal(env.OPENFILM_HOME, join(home, "studio"));
  assert.equal(env.OPENFILM_NO_STATS, "1");
  assert.equal(env.OPENFILM_AGENT, "qiao", "Bot 的 openfilm 用智能体 key，打印出来的地址不带 Studio 的 key");
  assert.equal(env.PATH.split(delimiter)[0], join(home, "bin"));
  assert.ok(existsSync(join(home, "bin", "openfilm")) && existsSync(join(home, "bin", "openfilm.cmd")));
  kind.setup();
  assert.equal(env.PATH.split(delimiter).filter((p) => p === join(home, "bin")).length, 1, "PATH 不重复加");

  const folder = dir("proj");
  const opened = await kind.open({ folder, theme: "light", parent: "http://127.0.0.1:61234" });
  const key = personKey(home);
  assert.equal(opened.url, `http://127.0.0.1:4999/open?key=${key}&to=${encodeURIComponent("/projects/P1?qtheme=light&qparent=" + encodeURIComponent("http://127.0.0.1:61234"))}`);
  assert.doesNotMatch((await kind.open({ folder, theme: "x", parent: "javascript:alert(1)" })).url, /qtheme|qparent/, "主题和来源只认合法值");
  assert.equal(ensured, 1, "打开前先确保有 ffmpeg");
  assert.deepEqual(env.PATH.split(delimiter).slice(0, 2), [join(home, "bin"), dirname(ffmpeg)], "下载来的 ffmpeg 放进 PATH");
  assert.equal(spawned[0].env.PATH.split(delimiter)[1], dirname(ffmpeg), "Studio 也找得到 ffmpeg");
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0].args.slice(0, 2), [LAUNCHER, pkg], "用我们的启动脚本");
  assert.equal(spawned[0].stdin, `${key}\n`, "Studio 本身的 key 从 stdin 给");
  assert.ok(!JSON.stringify(spawned[0].args).includes(key) && !Object.values(spawned[0].env).includes(key), "key 不在命令行和环境变量里");
  assert.match(readFileSync(join(spawned[0].args[2], "index.html"), "utf8"), /openfilmHost/);
  assert.ok(Number(spawned[0].env.OPENFILM_STUDIO_PORT) > 0);
  assert.equal(spawned[0].env.OPENFILM_AGENT, undefined, "Studio 进程不带 OPENFILM_AGENT");
  assert.equal(readFileSync(join(home, "port"), "utf8"), spawned[0].env.OPENFILM_STUDIO_PORT);
  const register = calls.find((c) => c.url.endsWith("/api/projects"));
  assert.deepEqual(JSON.parse(register.body), { path: folder });
  assert.equal(register.headers["x-studio-key"], key);
  assert.ok(!calls.some((c) => c.url.endsWith("/api/open")), "不能用 /api/open：会把所有开着的页面切走");

  await kind.open({ folder });
  assert.equal(spawned.length, 1, "Studio 在就不再拉");

  clock += 10 * 60 * 1000;
  assert.equal(await kind.tick(), false);
  kind.alive();
  clock += 21 * 60 * 1000;
  assert.equal(await kind.tick(), true);
  assert.deepEqual(JSON.parse(calls.at(-1).body), { whenIdle: true });
});

test("剪辑 kind：标签开着时 Studio 停了，报活就把它拉起来；开发版热重载卸载时不停 Studio", async () => {
  const home = dir("vhome");
  let up = false;
  let quits = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith("/api/health")) return { json: async () => (up ? { product: "openfilm-studio" } : {}) };
    if (url.endsWith("/api/quit")) return (quits++, { ok: true, json: async () => ({}) });
    throw new Error(url);
  };
  let starts = 0;
  const spawnImpl = () => {
    starts++;
    mkdirSync(join(home, "studio"), { recursive: true });
    writeFileSync(join(home, "studio", "run.json"), JSON.stringify({ origin: "http://127.0.0.1:4998", key: "k", keyKind: "agent" }));
    up = true;
    return { once() {}, unref() {}, stdin: { end() {} } };
  };
  const env = { QIAO_OPENFILM_DIR: fakeOpenfilm(), PATH: "", QIAO_DEV_PLUGINS: "/dev/plugins" };
  const kind = create({ home, dshHome: dir("dsh"), env, fetchImpl, spawnImpl });
  kind.setup();
  assert.equal(await kind.alive(), true, "Studio 不在：拉起来");
  assert.equal(starts, 1);
  assert.equal(await kind.alive(), false, "在：不动");
  kind.dispose();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(quits, 0, "开发版热重载不停 Studio");
  delete env.QIAO_DEV_PLUGINS;
  kind.dispose();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(quits, 1, "Qiao 退出时请它空闲退出");
});

test("编辑器页面：宿主脚本放在 <head> 最前面，assets 链回原包，重建不出错", () => {
  const pkg = fakeOpenfilm();
  const home = dir("ehome");
  const d1 = buildEditor({ home, pkgDir: pkg, version: "0.5.5", hostScript: "window.openfilmHost={};</script><b>" });
  const html = readFileSync(join(d1, "index.html"), "utf8");
  assert.ok(html.indexOf("openfilmHost") < html.indexOf("/* theme */"), "宿主脚本在首帧主题脚本之前");
  assert.ok(!html.includes("</script><b>"), "脚本里的 </script> 被转义");
  assert.equal(readFileSync(join(d1, "assets", "main.js"), "utf8"), "// main");
  const d2 = buildEditor({ home, pkgDir: pkg, version: "0.5.5" });
  assert.equal(d1, d2);
  assert.match(readFileSync(join(d2, "index.html"), "utf8"), /qiaoWorkbench/);
  const other = fakeOpenfilm();
  writeFileSync(join(other, "studio", "ui", "dist", "assets", "main.js"), "// other");
  buildEditor({ home, pkgDir: other, version: "0.5.5" });
  assert.equal(readFileSync(join(d1, "assets", "main.js"), "utf8"), "// other", "包换了 assets 跟着换");
});

test("剪辑 kind：Bot 的命令行起的 Studio 正在忙时不杀它；报活、空闲回收都只「空闲时退出」（复审 blocking 1）", async () => {
  const home = dir("vhome");
  mkdirSync(join(home, "studio"), { recursive: true });
  writeFileSync(join(home, "studio", "run.json"), JSON.stringify({ origin: "http://127.0.0.1:4995", key: "cli" }));
  const quits = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith("/api/health")) return { json: async () => ({ product: "openfilm-studio" }) };
    if (url.endsWith("/api/quit")) return (quits.push(JSON.parse(init.body)), { ok: false, status: 409, json: async () => ({}) });
    throw new Error(url);
  };
  let clock = 0;
  const kind = create({ home, dshHome: dir("dsh"), env: { QIAO_OPENFILM_DIR: fakeOpenfilm(), PATH: "" }, fetchImpl, spawnImpl: () => assert.fail("忙的时候不该起第二个"), now: () => clock });
  await assert.rejects(kind.open({ folder: dir("p") }), /正在忙/);
  clock += 60 * 60 * 1000;
  await kind.tick();
  await assert.rejects(kind.alive(), /正在忙/);
  assert.ok(quits.length >= 3 && quits.every((b) => b.whenIdle === true), "都是空闲时退出，不强退");
});

test("剪辑 kind：用 OpenFilm 自己的方式起的旧 Studio（run.json 里是 Studio 本身的 key）请它退出，换我们的", async () => {
  const home = dir("vhome");
  mkdirSync(join(home, "studio"), { recursive: true });
  writeFileSync(join(home, "studio", "run.json"), JSON.stringify({ origin: "http://127.0.0.1:4997", key: "old" }));
  const quits = [];
  let ours = false;
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith("/api/health")) return { json: async () => ({ product: "openfilm-studio" }) };
    if (url.endsWith("/api/quit")) return (quits.push(init.headers["x-studio-key"]), { ok: true, json: async () => ({}) });
    if (url.endsWith("/api/projects")) return { ok: true, status: 200, json: async () => ({ project: { id: "P" } }) };
    throw new Error(url);
  };
  const spawnImpl = () => {
    ours = true;
    writeFileSync(join(home, "studio", "run.json"), JSON.stringify({ origin: "http://127.0.0.1:4996", key: "a", keyKind: "agent" }));
    return { once() {}, unref() {}, stdin: { end() {} } };
  };
  const kind = create({ home, dshHome: dir("dsh"), env: { QIAO_OPENFILM_DIR: fakeOpenfilm(), PATH: "" }, fetchImpl, spawnImpl });
  const { url } = await kind.open({ folder: dir("p") });
  assert.deepEqual(quits, ["old"]);
  assert.ok(ours);
  assert.match(url, /^http:\/\/127\.0\.0\.1:4996\/open\?key=[0-9a-f]{48}&/);
});

test("Studio 的环境：去掉凭据和 OPENFILM_AGENT，留下其余", () => {
  const out = studioEnvOf({ PATH: "/bin", HOME: "/h", KB_API_KEY: "k", QIAO_SHELL_SECRET: "s", GITHUB_TOKEN: "t", OPENFILM_AGENT: "qiao", OPENFILM_HOME: "/o" });
  assert.deepEqual(Object.keys(out).sort(), ["HOME", "OPENFILM_HOME", "PATH"]);
});

test("剪辑 kind：Studio 起不来时，报活连着失败几次就不再拉；spawn 报错不崩；打开时重新计数", async () => {
  const home = dir("vhome");
  let spawns = 0;
  const spawnImpl = () => {
    spawns++;
    const handlers = {};
    setTimeout(() => handlers.error?.(new Error("EACCES")), 0);
    return { once: (ev, fn) => (handlers[ev] = fn), unref() {}, kill() {}, stdin: { end() {} } };
  };
  const fetchImpl = async () => ({ json: async () => ({}) });
  const kind = create({ home, dshHome: dir("dsh"), env: { QIAO_OPENFILM_DIR: fakeOpenfilm(), PATH: "" }, fetchImpl, spawnImpl });
  kind.setup();
  for (let i = 0; i < MAX_RESTARTS; i++) await assert.rejects(kind.alive(), /没能启动/);
  assert.equal(await kind.alive(), false, "不再拉");
  assert.equal(spawns, MAX_RESTARTS);
  await assert.rejects(kind.open({ folder: dir("p") }), /没能启动/);
  assert.equal(spawns, MAX_RESTARTS + 1, "用户重开时再试");
});

test("Windows 的 openfilm.cmd：路径不写进文件，从环境变量取；setup 设好这些变量", () => {
  const { cmd } = wrapperScripts();
  assert.match(cmd, /"%QIAO_OPENFILM_NODE%" "%QIAO_OPENFILM_RUN%" %\*/);
  const env = { QIAO_OPENFILM_DIR: fakeOpenfilm(), PATH: "" };
  create({ home: dir("vhome"), dshHome: dir("dsh"), env, execPath: "/n/node" }).setup();
  assert.equal(env.QIAO_OPENFILM_NODE, "/n/node");
  assert.equal(env.QIAO_OPENFILM_RUN, RUNNER);
  assert.match(env.QIAO_OPENFILM_CLI, /openfilm\.mjs$/);
});

test("依赖（云端安装）：装好的用 runtime 里的；没装但能装算能用；打开前先装 required、后台装渲染组件；渲染目录进环境", async () => {
  const runtimeOf = dir("runtime");
  const ofDir = join(runtimeOf, "openfilm");
  const chsDir = join(runtimeOf, "chs");
  let installed = false;
  let prepared = 0;
  const deps = {
    has: () => true,
    available: () => true,
    installed: (id) => id === "openfilm" && installed,
    path: (id) => (id === "openfilm" ? ofDir : chsDir),
    statusFile: () => join(runtimeOf, "chs.status.json"),
    progress: (id) => ({ state: installed && id === "openfilm" ? "done" : "idle" }),
    prepare: async () => {
      prepared += 1;
      mkdirSync(join(ofDir, "node_modules"), { recursive: true });
      cpSync(fakeOpenfilm(), join(ofDir, "node_modules", "openfilm"), { recursive: true });
      installed = true;
    },
  };
  const env = { HOME: dir("h"), PATH: "" };
  const kind = create({ home: dir("vhome"), dshHome: dir("dsh"), env, deps, fetchImpl: async () => ({ json: async () => ({}) }), spawnImpl: () => ({ once() {}, unref() {}, stdin: { end() {} } }) });
  assert.deepEqual(kind.status(), { ok: true, version: null, source: "pending", progress: { state: "idle" } }, "没装但能装");
  await assert.rejects(kind.open({ folder: dir("p") }));
  assert.equal(prepared, 1, "打开前先 prepare");
  assert.equal(kind.status().source, "runtime");
  assert.equal(env.QIAO_OPENFILM_CLI, join(ofDir, "node_modules", "openfilm", "bin", "openfilm.mjs"));
  assert.equal(env.PLAYWRIGHT_BROWSERS_PATH, chsDir);
  assert.equal(env.QIAO_WB_RENDER_DIR, chsDir);
});

test("ffmpeg 只给了名字（开发版交给 PATH）：PATH 里有就算有", async () => {
  const binDir = dir("pathbin");
  writeFileSync(join(binDir, "ffmpeg"), "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(onPath("ffmpeg", { PATH: `/nope${delimiter}${binDir}` }), join(binDir, "ffmpeg"));
  assert.equal(onPath("ffmpeg", { PATH: "/nope" }), null);
});

test("剪辑 kind：电脑上没有 ffmpeg 时打开报错说清楚，下次再试", async () => {
  let calls = 0;
  const media = { ensureFfmpeg: async () => (calls++, { ffmpeg: "ffmpeg", ffprobe: "ffprobe", source: "system" }) };
  const kind = create({ home: dir("vhome"), dshHome: dir("dsh"), env: { QIAO_OPENFILM_DIR: fakeOpenfilm(), PATH: "" }, media, spawnImpl: () => assert.fail("不该启动 Studio") });
  await assert.rejects(kind.open({ folder: dir("p") }), /ffmpeg/);
  await assert.rejects(kind.open({ folder: dir("p") }), /ffmpeg/);
  assert.equal(calls, 2);
});

test("剪辑 kind：找不到 OpenFilm 时说清楚，不注册技能", () => {
  const kind = create({ home: dir("vhome"), dshHome: dir("dsh"), env: { HOME: dir("h"), PATH: "" } });
  assert.equal(kind.status().ok, false);
  assert.match(kind.status().reason, /npx -y openfilm@0\.5\.5/);
  assert.equal(kind.setup(), false);
});

test("宿主脚本：首帧用地址里的主题，只和给定的 Qiao 来源说话", () => {
  const { window, document, local, posted } = runHost();
  assert.equal(document.documentElement.dataset.theme, "light");
  assert.equal(local.get("openfilm.theme"), "light");
  assert.equal(window.openfilmHost.version, 1);
  assert.match(runHost().styles.join(""), /\[data-project-tabs\]\{display:none/, "藏掉 Studio 自己的应用标签栏");
  assert.deepEqual(posted[0], { message: { qiaoWorkbench: 1, type: "ready", projectId: "P1" }, origin: "http://127.0.0.1:61234" });
});

test("宿主脚本：回项目页、项目不在了、打开别的项目、指给 Bot 看都交给 Qiao", () => {
  const { window, posted } = runHost();
  const host = window.openfilmHost;
  host.tabs.report({ toProjects: true });
  host.tabs.report({ gone: true });
  host.tabs.openRequest("/");
  host.tabs.open("P2");
  host.refer({ kind: "clip", label: "c1" });
  assert.deepEqual(posted.slice(1).map((p) => p.message.type), ["report", "report", "open-request", "open-project", "refer"]);
  assert.ok(posted.every((p) => p.origin === "http://127.0.0.1:61234"));
});

test("宿主脚本：OpenFilm 的引用换成 Qiao 的引用（kind 加 video.、起止写成秒、facts 给模型）；ask 带上引用；认不出的不发", () => {
  const { window, posted } = runHost();
  const host = window.openfilmHost;
  // OpenFilm 0.5.5 时间轴片段「在聊天里引用」实际发的（12-11 抓的）。
  const clip = {
    id: "film.html#shot1", owner: "cut", kind: "clip", label: "shot1", icon: "video", link: "film.html#shot1",
    facts: "clip `shot1` (assets/a.mp4) · track 0 · 0.000–3.000 s of the film · in 0.000 s · speed 1 · film.html#0.0",
    image: { src: "/api/projects/P1/media?what=frame" }, card: { title: "Clip", rows: [["Clip", "shot1"]] },
    data: { kind: "clip", id: "shot1", label: "a.mp4", clipKind: "video", src: "assets/a.mp4", start: 0, end: 3, track: 0 },
  };
  host.refer(clip);
  assert.deepEqual(posted.at(-1).message, { qiaoWorkbench: 1, type: "refer", reference: { kind: "video.clip", label: "shot1", detail: "0.0–3.0 s", link: "film.html#shot1", icon: "video", text: clip.facts } });
  const before = posted.length;
  host.refer({ kind: "clip", id: "c1" });
  host.refer(null);
  assert.equal(posted.length, before, "没有 label 也没有 facts：不发");
  host.ask({ text: "讲讲这是怎么做的", refs: [{ kind: "example", label: "海边", facts: "example 海边", link: "https://openfilm.dev/e/1" }, { kind: "x" }] });
  assert.deepEqual(posted.at(-1).message, { qiaoWorkbench: 1, type: "ask", text: "讲讲这是怎么做的", refs: [{ kind: "video.example", label: "海边", detail: "", link: "https://openfilm.dev/e/1", icon: "", text: "example 海边" }] });
});

test("宿主脚本：只认 Qiao 页面发来的主题；SPA 换地址后从 sessionStorage 记得来源和主题", () => {
  const first = runHost();
  first.deliver({ qiaoWorkbench: 1, type: "theme", mode: "dark" }, { origin: "http://evil.example" });
  assert.equal(first.document.documentElement.dataset.theme, "light", "别的来源不认");
  first.deliver({ qiaoWorkbench: 1, type: "theme", mode: "dark" }, { source: {} });
  assert.equal(first.document.documentElement.dataset.theme, "light", "不是父页面不认");
  first.deliver({ qiaoWorkbench: 1, type: "theme", mode: "dark" });
  assert.equal(first.document.documentElement.dataset.theme, "dark");
  const { posted, window } = runHost({ search: "" });
  assert.equal(posted.length, 0, "没有来源时什么都不发");
  assert.equal(window.openfilmHost.name, "Qiao");
});

test("剪辑 kind：项目卡片走 OpenFilm——时长和封面、改名（PATCH，忙时 409）、删除进系统废纸篓再从列表去掉；复制跳过项目 id 和历史", async () => {
  const home = dir("vhome");
  mkdirSync(join(home, "studio"), { recursive: true });
  writeFileSync(join(home, "studio", "run.json"), JSON.stringify({ origin: "http://127.0.0.1:4990", key: "x", keyKind: "agent" }));
  const pkg = fakeOpenfilm();
  const trashLog = join(dir("trash"), "log");
  mkdirSync(join(pkg, "studio", "server"), { recursive: true });
  writeFileSync(join(pkg, "studio", "server", "trash.mjs"), `import { appendFileSync } from "node:fs"; export async function moveToTrash(p) { appendFileSync(${JSON.stringify(trashLog)}, p + "\\n"); }\n`);
  const root = dir("剪辑");
  const a = join(root, "发布会");
  const empty = join(root, "空的");
  mkdirSync(a);
  mkdirSync(empty);
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push(`${init.method ?? "GET"} ${u.pathname}${u.search}`);
    assert.equal(init.headers?.["x-studio-key"] !== undefined || u.pathname === "/api/health", true, "都带 Studio 的 key");
    if (u.pathname === "/api/health") return { json: async () => ({ product: "openfilm-studio" }) };
    if (u.pathname === "/api/projects") return { ok: true, json: async () => ({ projects: [{ id: "P1", path: a, duration: 42.5 }, { id: "P2", path: join(root, "挪走了"), missing: "folder" }] }) };
    if (u.pathname === "/api/projects/P1/poster") return { ok: true, headers: new Map([["content-type", "image/jpeg"]]), arrayBuffer: async () => new Uint8Array([0xff, 0xd8]).buffer };
    if (u.pathname === "/api/projects/P1" && init.method === "PATCH") {
      const { name } = JSON.parse(init.body);
      if (name === "忙") return { ok: false, status: 409, json: async () => ({ error: "agent-running" }) };
      return { ok: true, json: async () => ({ project: { id: "P1", path: join(root, name) } }) };
    }
    if (u.pathname === "/api/projects/P1/listing" && init.method === "DELETE") return { ok: true, json: async () => ({}) };
    throw new Error(`没想到的请求 ${url}`);
  };
  const kind = create({ home, dshHome: dir("dsh"), env: { QIAO_OPENFILM_DIR: pkg, PATH: "" }, fetchImpl, spawnImpl: () => assert.fail("Studio 在，不该再起") });
  assert.deepEqual(await kind.describe([a, empty]), { [a]: { poster: true, duration: 42.5 } }, "没登记过的空文件夹不给");
  const pic = await kind.poster(a);
  assert.equal(pic.type, "image/jpeg");
  assert.deepEqual([...pic.bytes], [0xff, 0xd8]);
  assert.equal(await kind.poster(empty), null);
  assert.equal(await kind.rename(a, "新品"), join(root, "新品"));
  await assert.rejects(kind.rename(a, "忙"), (e) => e.status === 409 && /正在生成素材|Bot 正在用/.test(e.message));
  assert.equal(await kind.rename(empty, "x"), null, "没登记过：交给框架改文件夹名");
  await kind.trash(a);
  assert.equal(readFileSync(trashLog, "utf8").trim(), a);
  assert.ok(calls.includes("DELETE /api/projects/P1/listing"));

  assert.equal(duplicateSkip(".openfilm/id"), true);
  assert.equal(duplicateSkip(".openfilm/history/x"), true);
  assert.equal(duplicateSkip(".openfilm/cache"), true);
  assert.equal(duplicateSkip("media/.git/HEAD"), true);
  assert.equal(duplicateSkip(".openfilm/cover.png"), false);
  assert.equal(duplicateSkip("film.html"), false);
});

test("剪辑 kind：OpenFilm 还没装（依赖没下）时，项目卡片不拉 Studio、不下载，只是没有封面", async () => {
  const kind = create({ home: dir("vhome"), dshHome: dir("dsh"), env: { PATH: "", HOME: dir("nohome") }, fetchImpl: async () => ({ json: async () => ({}) }), spawnImpl: () => assert.fail("不该起 Studio") });
  assert.deepEqual(await kind.describe([dir("p")]), {});
  assert.equal(await kind.poster(dir("p")), null);
});

test("片段结束点写成素材时长：film look 之后提醒只写开始（用户 12-10：预览说超出素材长度不画）", async () => {
  const { clipEndWarnings } = await import("../clip-ends.mjs");
  const d = dir("film");
  mkdirSync(join(d, "assets"), { recursive: true });
  writeFileSync(join(d, "assets", "飞书 1.mp4"), "x");
  writeFileSync(join(d, "film.html"), [
    '<video src="assets/%E9%A3%9E%E4%B9%A6%201.mp4#t=0,1.808"></video>',
    '<video src="assets/飞书 1.mp4#t=5.424,7.232"></video>',
    '<video src="assets/飞书 1.mp4#t=5.424"></video>',
    '<video src="https://x.test/a.mp4#t=0,7.232"></video>',
    '<video src="assets/没有.mp4#t=0,7.232"></video>',
  ].join("\n"));
  let probes = 0;
  const out = clipEndWarnings(d, () => (probes++, 7.232));
  assert.equal(out.length, 1);
  assert.match(out[0], /#t=5\.424,7\.232.*只写开始：#t=5\.424/);
  assert.equal(probes, 1, "同一个文件只量一次");
  assert.deepEqual(clipEndWarnings(dir("empty")), [], "没有 film.html");
});

test("Qiao 的 AI（用户 12-10）：插件装进 Studio 的插件目录、允许运行、设成默认转写和生图；本机口子认口令，转写、问模型、生图都经它", async () => {
  const pkg = fakeOpenfilm();
  const home = dir("bridgehome");
  const env = { QIAO_OPENFILM_DIR: pkg, PATH: "/usr/bin" };
  const calls = [];
  let up = false;
  const fetchImpl = async (url, init = {}) => {
    if (!String(url).startsWith("http://127.0.0.1:4999")) return fetch(url, init);
    calls.push({ url, method: init.method ?? "GET", body: init.body });
    if (url.endsWith("/api/health")) return { json: async () => (up ? { product: "openfilm-studio" } : {}) };
    if (url.endsWith("/api/projects")) return { ok: true, status: 200, json: async () => ({ project: { id: "P1" } }) };
    return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
  };
  const spawnImpl = () => {
    mkdirSync(join(home, "studio"), { recursive: true });
    writeFileSync(join(home, "studio", "run.json"), JSON.stringify({ origin: "http://127.0.0.1:4999", key: "a".repeat(48), keyKind: "agent", pid: 1 }));
    up = true;
    return { once() {}, unref() {}, stdin: { end() {} } };
  };
  const heard = [];
  let preparing = false;
  const asked = [];
  const media = {
    transcribe: async ({ file }) => {
      heard.push(readFileSync(file, "utf8"));
      if (preparing) throw Object.assign(new Error("语音识别模型正在下载（10/239 MB）"), { name: "AsrPreparingError" });
      return { segments: [{ from: 0.06, to: 1.2, text: "你好。", lang: "zh", chars: [["你", 0.06], ["好", 0.3], ["。", 0.6]] }] };
    },
    ask: async (request) => {
      asked.push(request);
      return "两版标题";
    },
    generateImage: async (request) => {
      if (request.prompt === "额度") throw Object.assign(new Error("credits"), { code: "credits" });
      asked.push(request);
      return { data: Buffer.from("PNGDATA").toString("base64"), mediaType: "image/png", width: 1536, height: 1024 };
    },
    removeBackground: async (request) => {
      asked.push({ cutout: request.image });
      return { data: Buffer.from("CUT").toString("base64"), mediaType: "image/png", width: 10, height: 10 };
    },
  };
  mkdirSync(join(home, "studio", "skills", "qiao-asr"), { recursive: true });
  const kind = create({ home, dshHome: dir("bridgedsh"), env, execPath: process.execPath, fetchImpl, spawnImpl, media });
  assert.equal(kind.setup(), true);
  assert.ok(!existsSync(join(home, "studio", "skills", "qiao-asr")), "换名前装的旧插件删掉");
  assert.equal(env.OPENFILM_SKILLS, join(home, "studio", "skills"), "不用用户自己的 ~/Movies/OpenFilm/Skills");
  assert.equal(env.QIAO_WB_BRIDGE_FILE, join(home, "bridge.json"));
  const installed = join(home, "studio", "skills", "qiao");
  assert.ok(existsSync(join(installed, "plugin.json")) && existsSync(join(installed, "server.mjs")) && existsSync(join(installed, "bridge-client.mjs")));
  assert.deepEqual(JSON.parse(readFileSync(join(installed, "plugin.json"), "utf8")).extensions["dev.openfilm"].service.verbs, ["asr", "image", "cutout"]);

  await kind.open({ folder: dir("bridgeproj") });
  const puts = calls.filter((c) => c.method === "PUT").map((c) => [c.url.replace("http://127.0.0.1:4999", ""), JSON.parse(c.body)]);
  assert.deepEqual(puts.slice(-5), [
    ["/api/skills/local%2Fqiao/runs", { on: true }],
    ["/api/providers/qiao/key", { key: "" }],
    ["/api/providers/use", { verb: "asr", provider: "qiao" }],
    ["/api/providers/use", { verb: "image", provider: "qiao" }],
    ["/api/providers/use", { verb: "cutout", provider: "qiao" }],
  ]);

  const bridge = JSON.parse(readFileSync(join(home, "bridge.json"), "utf8"));
  assert.match(bridge.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal((await fetch(`${bridge.url}asr`, { method: "POST", headers: { "x-qiao-bridge": "nope" }, body: "x" })).status, 401);
  assert.equal((await fetch(`${bridge.url}other`, { method: "POST", headers: { "x-qiao-bridge": bridge.token }, body: "{}" })).status, 404);
  assert.equal(heard.length, 0, "口令不对不转写");

  const saved = process.env.QIAO_WB_BRIDGE_FILE;
  process.env.QIAO_WB_BRIDGE_FILE = join(home, "bridge.json");
  try {
    // 插件本身：转写、生图。
    const { service, pictureLanding } = await import(join("..", "openfilm-plugins", "qiao", "server.mjs"));
    const out = await service.run("asr", { src: "assets/a.mp4" }, { read: async (p) => new TextEncoder().encode(`声音:${p}`) });
    assert.deepEqual(heard, ["声音:assets/a.mp4"]);
    assert.equal(out.index[0].text, "你好。");
    assert.deepEqual(out.index[0].words, [{ token: "你", start: 0.06, end: 0.3 }, { token: "好。", start: 0.3, end: 1.2 }]);
    preparing = true;
    await assert.rejects(service.run("asr", { src: "assets/a.mp4" }, { read: async () => new Uint8Array([1]) }), /正在下载/, "模型在下载：字幕那里显示进度");

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const pic = await service.run("image", { prompt: "海边日落", ratio: "9:16", quality: "high", ref: ["assets/a.png"], out: "cover" }, { read: async () => png });
    assert.deepEqual(asked.at(-1), { prompt: "海边日落", aspect: "9:16", quality: "high", transparent: false, references: [{ data: Buffer.from(png).toString("base64"), mediaType: "image/png" }], signal: asked.at(-1).signal });
    assert.equal(pic.files[0].path, "assets/image/cover.png");
    assert.equal(Buffer.from(pic.files[0].bytes).toString(), "PNGDATA");
    assert.deepEqual(pic.index[0].from, { mode: "generate", prompt: "海边日落", provider: "qiao", model: "qiao-image" });
    await assert.rejects(service.run("image", { prompt: "额度", ratio: "1:1" }, { read: async () => png }), /额度不够/, "kb 的原因码换成一句人话");
    await assert.rejects(service.run("image", { prompt: "x", ratio: "21:9" }, { read: async () => png }), /--ratio/);
    const cut = await service.run("cutout", { src: "assets/cover.png", out: "cover-cut" }, { read: async () => png });
    assert.deepEqual(asked.at(-1), { cutout: { data: Buffer.from(png).toString("base64"), mediaType: "image/png" } });
    assert.equal(cut.files[0].path, "assets/image/cover-cut.png");
    assert.equal(cut.index[0].from.mode, "cutout");
    await assert.rejects(service.run("cutout", { src: "a.txt" }, { read: async () => new TextEncoder().encode("hello") }), /不是 PNG/);
    assert.match(pictureLanding(undefined), /^assets\/image\/qiao-[a-z0-9]+\.png$/);
    assert.throws(() => pictureLanding("../x"), /名字/);

    // Studio 的智能体（studio-launch.mjs 的 askQiao 用的就是这个）。
    const { callBridge } = await import(join("..", "openfilm-plugins", "qiao", "bridge-client.mjs"));
    assert.deepEqual(await callBridge("ask", { text: "起个标题", images: [{ data: "AAAA", mediaType: "image/jpeg" }], light: false }), { text: "两版标题" });
    assert.deepEqual({ ...asked.find((r) => r.text === "起个标题"), signal: undefined }, { text: "起个标题", images: [{ data: "AAAA", mediaType: "image/jpeg" }], light: false, signal: undefined });
    await assert.rejects(callBridge("ask", {}, { file: join(home, "nope.json") }), /没准备好/);
  } finally {
    if (saved === undefined) delete process.env.QIAO_WB_BRIDGE_FILE;
    else process.env.QIAO_WB_BRIDGE_FILE = saved;
  }
  assert.equal(readdirSync(join(home, "tmp", "bridge")).length, 0, "收到的声音转写完就删");

  kind.dispose();
  assert.ok(!existsSync(join(home, "bridge.json")), "卸载时关掉口子、删掉地址");
});
