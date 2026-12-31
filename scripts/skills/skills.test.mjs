// Unit tests for the dsh-qiao-skills plugin: every bundled skill passes dsh's
// own frontmatter rules (dsh-skill-filesystem) and gets the workspace's
// personal skill directory filled in, and skill changes reach the slash menu.
// Run with the runtime's Node: "$RT/node" --test scripts/skills/skills.test.mjs
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-skills");
const { forwardSkillChanges, parseSkill, presetSkillCatalog, userSkillsDir } = await import(`${PLUGIN}/index.js`);

// dsh-skill's SKILL_NAME.
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

test("userSkillsDir follows DSH_HOME", () => {
  assert.equal(userSkillsDir({ DSH_HOME: "/q/workspaces/org_1" }), join("/q/workspaces/org_1", "skills"));
  assert.match(userSkillsDir({}), /[\\/]\.dsh[\\/]skills$/);
});

test("bundled skills are valid and carry the skills directory", () => {
  const dirs = readdirSync(join(PLUGIN, "skills"));
  assert.ok(dirs.includes("skill-creator"));
  for (const dir of dirs) {
    const skill = parseSkill(join(PLUGIN, "skills", dir, "SKILL.md"), "/q/home/skills");
    assert.equal(skill.name, dir);
    assert.match(skill.name, SKILL_NAME);
    assert.ok(skill.description && skill.description.length > 20, `${dir}: description`);
    assert.ok(!skill.content.includes("{{"), `${dir}: placeholder left`);
    assert.ok(!skill.content.startsWith("---"), `${dir}: frontmatter left in content`);
  }
  const creator = parseSkill(join(PLUGIN, "skills", "skill-creator", "SKILL.md"), "/q/home/skills");
  assert.ok(creator.content.includes("/q/home/skills/<名字>/SKILL.md"));
});

test("forwardSkillChanges turns a burst of skills/change into one plugin-manager/changed", async () => {
  const listeners = new Map();
  const emitted = [];
  const ctx = {
    on(event, listener) {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
    emit(event, payload) {
      emitted.push([event, payload]);
    },
  };
  const stop = forwardSkillChanges(ctx, 10);
  for (let i = 0; i < 3; i += 1) listeners.get("skills/change")();
  await new Promise((done) => setTimeout(done, 30));
  assert.deepEqual(emitted, [["plugin-manager/changed", { reason: "qiao-skills" }]]);

  listeners.get("skills/change")();
  stop();
  await new Promise((done) => setTimeout(done, 30));
  assert.equal(emitted.length, 1);
  assert.equal(listeners.has("skills/change"), false);
});

test("forwardSkillChanges ignores the skills/change its own forward causes, and still forwards later ones", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // dsh-plugin-recommendations：收到 plugin-manager/changed 就同步让技能缓存失效，再发 skills/change。
  let onSkills;
  let forwarded = 0;
  let fail = false;
  const ctx = {
    on(_event, listener) {
      onSkills = listener;
      return () => {};
    },
    emit() {
      forwarded += 1;
      onSkills();
      if (fail) throw new Error("listener failed");
    },
  };
  forwardSkillChanges(ctx, 5);
  const settle = () => {
    for (let i = 0; i < 5; i += 1) t.mock.timers.tick(5);
  };
  onSkills();
  settle();
  assert.equal(forwarded, 1);
  onSkills();
  settle();
  assert.equal(forwarded, 2);

  // 监听方抛错也要恢复，之后的变化照样转发。
  fail = true;
  onSkills();
  assert.throws(() => t.mock.timers.tick(5), /listener failed/);
  fail = false;
  onSkills();
  settle();
  assert.equal(forwarded, 4);
});

// ---- 扩展页「技能」子页：列表与启用 / 停用（lib/manage.js） ----

const { createRoutes, disabledDir, formatProblem, generalSkills, listSkills, readFrontmatter, removeSkill, setEnabled } = await import(`${PLUGIN}/lib/manage.js`);
const { mkdtempSync, mkdirSync, writeFileSync, existsSync, symlinkSync, realpathSync } = await import("node:fs");
const { tmpdir } = await import("node:os");

function skillFile(name, description, extra = "") {
  return `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n正文\n`;
}

/** 一个工作区：skills/ 下几种情况，再给一份假的 dsh 目录（只收格式对、没被盖住的）。 */
function fixture() {
  const home = mkdtempSync(join(tmpdir(), "qiao-skills-"));
  const dir = join(home, "skills");
  mkdirSync(join(dir, "weekly-report"), { recursive: true });
  writeFileSync(join(dir, "weekly-report", "SKILL.md"), skillFile("weekly-report", "写周报", "disable-model-invocation: true\n"));
  mkdirSync(join(dir, "bad-name"));
  writeFileSync(join(dir, "bad-name", "SKILL.md"), skillFile("周报_v2", "新版周报"));
  mkdirSync(join(dir, "memory"));
  writeFileSync(join(dir, "memory", "SKILL.md"), skillFile("memory", "我的记忆方式"));
  writeFileSync(join(dir, "notes.md"), skillFile("notes", "单文件技能"));
  writeFileSync(join(dir, "README.txt"), "not a skill");
  mkdirSync(join(dir, ".system"));
  mkdirSync(join(disabledDir(dir), "old-one"), { recursive: true });
  writeFileSync(join(disabledDir(dir), "old-one", "SKILL.md"), skillFile("old-one", "停用了的"));
  const catalog = () => {
    const out = [
      { name: "memory", description: "Qiao 记忆", source: "bundled", path: "/app/memory/SKILL.md", invocation: { modelInvocable: true, userInvocable: true } },
      { name: "skill-creator", description: "写技能", source: "bundled", invocation: { modelInvocable: true, userInvocable: true } },
      { name: "shared-one", description: "别的工具的", source: "user-agents", path: "/home/u/.agents/skills/shared-one/SKILL.md", invocation: { modelInvocable: true, userInvocable: true } },
    ];
    for (const [id, file, name] of [["weekly-report", "weekly-report/SKILL.md", "weekly-report"], ["notes.md", "notes.md", "notes"], ["old-one", "old-one/SKILL.md", "old-one"]]) {
      if (existsSync(join(dir, file))) out.push({ name, description: id, source: "user-dsh", path: join(dir, file), invocation: { modelInvocable: name !== "weekly-report", userInvocable: true } });
    }
    return Promise.resolve(out);
  };
  return { dir, list: catalog };
}

test("readFrontmatter / formatProblem follow dsh's rules", () => {
  assert.deepEqual(readFrontmatter("no frontmatter"), { ok: false, problem: "missing-frontmatter" });
  const block = readFrontmatter("---\nname: a-b\ndescription: >\n  第一行\n  第二行\n---\n");
  assert.equal(block.data.description, "第一行 第二行");
  assert.equal(formatProblem(block), "");
  assert.equal(formatProblem(readFrontmatter("---\nname: a\n---\n")), "missing-fields");
  assert.equal(formatProblem(readFrontmatter(skillFile("Bad_Name", "x"))), "invalid-name");
  assert.equal(formatProblem(readFrontmatter(skillFile("ok", "x", "userInvocable: false\n"))), "camel-case");
});

test("listSkills: my skills with problems, shared and built-in", async () => {
  const deps = fixture();
  const body = await listSkills(deps);
  const byId = Object.fromEntries(body.mine.map((row) => [row.id, row]));
  assert.deepEqual(Object.keys(byId).sort(), ["bad-name", "memory", "notes.md", "old-one", "weekly-report"]);
  assert.equal(byId["weekly-report"].active, true);
  assert.equal(byId["weekly-report"].manualOnly, true);
  assert.equal(byId["weekly-report"].problem, "");
  assert.equal(byId["notes.md"].name, "notes");
  assert.equal(byId["notes.md"].path, join(deps.dir, "notes.md"));
  assert.equal(byId["bad-name"].problem, "invalid-name");
  assert.equal(byId.memory.problem, "shadowed");
  assert.equal(byId.memory.shadowedBy, "builtin");
  assert.equal(byId["old-one"].enabled, false);
  assert.equal(byId["old-one"].problem, "");
  assert.equal(byId["old-one"].description, "停用了的");
  assert.deepEqual(body.shared.map((one) => one.name), ["shared-one"]);
  assert.deepEqual(body.builtin.map((one) => one.name).sort(), ["memory", "skill-creator"]);
});

test("listSkills: a linked skill dsh loaded is active, not shadowed", async () => {
  // dsh 记的 path 是解析过软链的真实路径；目录里那一项是软链时，原来按字面比就成了「和另一个同名的技能冲突」。
  const home = mkdtempSync(join(tmpdir(), "qiao-skills-link-"));
  const dir = join(home, "skills");
  mkdirSync(dir);
  const real = mkdtempSync(join(tmpdir(), "qiao-skill-real-"));
  writeFileSync(join(real, "SKILL.md"), skillFile("dingtalk-trip-approval", "钉钉出差审批"));
  symlinkSync(real, join(dir, "dingtalk-trip-approval"), "dir");
  const list = () => Promise.resolve([
    { name: "dingtalk-trip-approval", description: "钉钉出差审批", source: "user-dsh", path: realpathSync(join(real, "SKILL.md")), invocation: { modelInvocable: true, userInvocable: true } },
  ]);
  const [row] = (await listSkills({ dir, list })).mine;
  assert.equal(row.active, true);
  assert.equal(row.problem, "");
});

test("listSkills: a skill dsh did not load, with no other of its name, is not called a conflict", async () => {
  const home = mkdtempSync(join(tmpdir(), "qiao-skills-unloaded-"));
  const dir = join(home, "skills");
  mkdirSync(join(dir, "trip"), { recursive: true });
  writeFileSync(join(dir, "trip", "SKILL.md"), skillFile("trip", "出差"));
  const [row] = (await listSkills({ dir, list: () => Promise.resolve([]) })).mine;
  assert.equal(row.active, false);
  assert.equal(row.problem, "not-loaded");
  assert.equal(row.shadowedBy, undefined);
});

test("presetSkillCatalog reads the default preset's layer and gives the lease back", async () => {
  // dsh 0.2.2 把 skill-filesystem 挂在预设里：全局层里没有个人技能。
  const key = {};
  const calls = [];
  let released = 0;
  const scope = {
    get: (name) => name === "agentPresets" ? { acquireScope: async (id) => { calls.push(id); return { key, [Symbol.asyncDispose]: async () => { released += 1; } }; } } : undefined,
    skills: { list: async (options) => options?.scope === key ? [{ name: "mine", source: "user-dsh" }] : [{ name: "global-only", source: "bundled" }] },
  };
  assert.deepEqual((await presetSkillCatalog(scope)).map((skill) => skill.name), ["mine"]);
  assert.deepEqual(calls, [undefined]);
  assert.equal(released, 1);
  // 没有预设服务、或默认预设坏了：退回全局层。
  assert.deepEqual((await presetSkillCatalog({ ...scope, get: () => undefined })).map((skill) => skill.name), ["global-only"]);
  const broken = { ...scope, get: () => ({ acquireScope: async () => { throw new Error("agent-preset/invalid"); } }) };
  assert.deepEqual((await presetSkillCatalog(broken)).map((skill) => skill.name), ["global-only"]);
});

test("setEnabled moves between skills and skills-disabled, refuses conflicts and paths", async () => {
  const { dir } = fixture();
  setEnabled(dir, "weekly-report", false);
  assert.ok(existsSync(join(disabledDir(dir), "weekly-report", "SKILL.md")));
  assert.ok(!existsSync(join(dir, "weekly-report")));
  setEnabled(dir, "weekly-report", false); // 已经停用：不报错
  setEnabled(dir, "weekly-report", true);
  assert.ok(existsSync(join(dir, "weekly-report", "SKILL.md")));
  setEnabled(dir, "notes.md", false);
  assert.ok(existsSync(join(disabledDir(dir), "notes.md")));

  mkdirSync(join(dir, "old-one"));
  assert.throws(() => setEnabled(dir, "old-one", true), { code: "conflict" });
  assert.throws(() => setEnabled(dir, "nope", true), { code: "not_found" });
  for (const bad of ["../skills", "a/b", ".system", "", ".."]) assert.throws(() => setEnabled(dir, bad, false), { code: "invalid" });

  // 软链挪的是链接本身。
  const target = mkdtempSync(join(tmpdir(), "qiao-skill-link-"));
  writeFileSync(join(target, "SKILL.md"), skillFile("linked", "软链"));
  symlinkSync(target, join(dir, "linked"));
  setEnabled(dir, "linked", false);
  assert.ok(existsSync(join(disabledDir(dir), "linked", "SKILL.md")));
  assert.ok(existsSync(join(target, "SKILL.md")));
});

test("removeSkill moves an enabled or disabled skill into the sync trash", () => {
  const { dir } = fixture();
  const trash = join(dirname(dir), "skills-sync-trash");
  const moved = removeSkill(dir, "weekly-report", Date.parse("2026-11-30T01:02:03.004Z"));
  assert.equal(moved, join(trash, "2026-11-30T01-02-03-004Z-weekly-report"));
  assert.ok(existsSync(join(moved, "SKILL.md")));
  assert.ok(!existsSync(join(dir, "weekly-report")));
  removeSkill(dir, "old-one");
  assert.ok(!existsSync(join(disabledDir(dir), "old-one")));
  assert.throws(() => removeSkill(dir, "nope"), { code: "not_found" });
  for (const bad of ["../skills", "a/b", ".system", ""]) assert.throws(() => removeSkill(dir, bad), { code: "invalid" });
});

function call(handler, method, path, headers = {}) {
  return new Promise((done) => {
    const res = {
      statusCode: 200,
      writeHead(status) {
        this.statusCode = status;
      },
      end(body) {
        done({ status: this.statusCode, body: body ? JSON.parse(body) : undefined });
      },
    };
    handler({ method, url: `/qiao-skills/v1/${path}`, headers }, res);
  });
}

test("routes: list, toggle, header guard and errors", async () => {
  const deps = fixture();
  const handler = createRoutes({ ...deps, reject: () => undefined, settleMs: 1, settleTries: 2 });
  const listed = await call(handler, "GET", "list");
  assert.equal(listed.status, 200);
  assert.equal(listed.body.mine.length, 5);

  assert.equal((await call(handler, "POST", "disable/weekly-report")).status, 403);
  const off = await call(handler, "POST", "disable/weekly-report", { "x-qiao-skills": "1" });
  assert.equal(off.status, 200);
  assert.equal(off.body.mine.find((row) => row.id === "weekly-report").enabled, false);
  const on = await call(handler, "POST", `enable/${encodeURIComponent("weekly-report")}`, { "x-qiao-skills": "1" });
  assert.equal(on.body.mine.find((row) => row.id === "weekly-report").active, true);

  mkdirSync(join(deps.dir, "old-one"));
  assert.equal((await call(handler, "POST", "enable/old-one", { "x-qiao-skills": "1" })).status, 409);
  assert.equal((await call(handler, "POST", "disable/..%2Fx", { "x-qiao-skills": "1" })).status, 400);
  assert.equal((await call(handler, "GET", "nope")).status, 404);

  // 删除：同步开着就马上同步一次。
  let synced = 0;
  const withSync = createRoutes({ ...deps, reject: () => undefined, personal: { sync: async () => { synced += 1; }, snapshot: () => undefined } });
  const removed = await call(withSync, "POST", "delete/memory", { "x-qiao-skills": "1" });
  assert.equal(removed.status, 200);
  assert.ok(!removed.body.mine.some((row) => row.id === "memory"));
  assert.equal(synced, 1);
  assert.equal((await call(handler, "POST", "delete/memory", { "x-qiao-skills": "1" })).status, 404);

  const rejected = createRoutes({ ...deps, reject: () => 401 });
  assert.equal((await call(rejected, "GET", "list")).status, 401);
});

// ---- 团队技能（lib/team.js）：同步到本机、注册、本机停用、发布 ----

const { createTeamSkills, collectSkillFiles, teamSkillDefinition } = await import(`${PLUGIN}/lib/team.js`);
const { statSync, readFileSync: readFile, chmodSync } = await import("node:fs");

const b64 = (text) => Buffer.from(text, "utf8").toString("base64");

/** 假的知识库平台：`skills` 是 name → { sha256, version, files }，记下每次请求。 */
function fakeKb(skills, { canPublish = false, enabled = true } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname.replace(/^\/v1\/team-skills/, "");
    calls.push(`${init.method ?? "GET"} ${path || "/"}`);
    assert.equal(init.headers.authorization, "Bearer kb_live_test");
    const reply = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });
    if ((init.method ?? "GET") === "GET" && path === "") {
      return reply(200, {
        can_publish: canPublish,
        enabled: typeof enabled === "function" ? enabled() : enabled,
        skills: (typeof enabled === "function" ? enabled() : enabled) === false ? [] : Object.entries(skills).map(([name, one]) => ({ name, description: one.description ?? name, version: one.version ?? 1, sha256: one.sha256, updated_by: "管理员", updated_at: "2026-11-14T00:00:00Z" })),
      });
    }
    const name = decodeURIComponent(path.slice(1));
    if ((init.method ?? "GET") === "GET" && skills[name]) {
      const one = skills[name];
      return reply(200, { name, description: one.description ?? name, version: one.version ?? 1, sha256: one.sha256, updated_by: "管理员", files: one.files });
    }
    if (init.method === "PUT") {
      const body = JSON.parse(init.body);
      calls.push(body);
      skills[name] = { sha256: `sha-${Object.keys(skills).length}-${body.files.length}`, files: body.files };
      return reply(201, { name, sha256: skills[name].sha256, version: 1 });
    }
    if (init.method === "DELETE" && skills[name]) {
      delete skills[name];
      return reply(204);
    }
    return reply(404, { error: { code: "team_skill_not_found", message: "Team skill not found." } });
  };
  return { fetch, calls };
}

function teamFixture(remote, options) {
  const home = mkdtempSync(join(tmpdir(), "qiao-team-"));
  const kb = fakeKb(remote, options);
  const registered = new Map();
  const disposed = [];
  const team = createTeamSkills({
    home,
    baseUrl: "https://kb.example",
    apiKey: "kb_live_test",
    fetch: kb.fetch,
    register: (definition) => {
      registered.set(definition.name, definition);
      return () => {
        disposed.push(definition.name);
        registered.delete(definition.name);
      };
    },
  });
  return { home, kb, team, registered, disposed };
}

const tripFiles = (description = "钉钉出差审批") => [
  { path: "SKILL.md", content: b64(`---\nname: dingtalk-trip-approval\ndescription: ${description}\ndisable-model-invocation: true\n---\n\n# 出差\n\n跑 scripts/build-request.py\n`), executable: false },
  { path: "scripts/build-request.py", content: b64("print('ok')\n"), executable: true },
];

test("team skills: sync installs the whole folder and registers it as a team skill", async () => {
  const remote = { "dingtalk-trip-approval": { sha256: "a1", version: 3, files: tripFiles() } };
  const { home, kb, team, registered } = teamFixture(remote);
  await team.sync();
  const dir = join(home, "team-skills", "dingtalk-trip-approval");
  assert.equal(readFile(join(dir, "scripts", "build-request.py"), "utf8"), "print('ok')\n");
  assert.ok((statSync(join(dir, "scripts", "build-request.py")).mode & 0o111) !== 0, "the script stays executable");
  const definition = registered.get("dingtalk-trip-approval");
  assert.equal(definition.source, "team");
  assert.equal(definition.description, "钉钉出差审批");
  assert.deepEqual(definition.resourceBase, { kind: "directory", path: dir });
  assert.deepEqual(definition.invocation, { modelInvocable: false, userInvocable: true });
  assert.match(definition.content, /^# 出差/);
  const snapshot = team.snapshot();
  assert.deepEqual(snapshot.skills.map((one) => [one.name, one.version, one.updatedBy, one.enabled]), [["dingtalk-trip-approval", 3, "管理员", true]]);

  // 摘要没变：不再取文件，也不重新注册。
  kb.calls.length = 0;
  await team.sync();
  assert.deepEqual(kb.calls, ["GET /"]);
});

test("team skills: an update replaces the files and the registration; a removal deletes both", async () => {
  const remote = { "dingtalk-trip-approval": { sha256: "a1", files: tripFiles() } };
  const { home, team, registered, disposed } = teamFixture(remote);
  await team.sync();
  remote["dingtalk-trip-approval"] = { sha256: "a2", version: 2, files: [tripFiles("新的说明")[0]] };
  await team.sync();
  const dir = join(home, "team-skills", "dingtalk-trip-approval");
  assert.equal(registered.get("dingtalk-trip-approval").description, "新的说明");
  assert.deepEqual(disposed, ["dingtalk-trip-approval"]);
  assert.ok(!existsSync(join(dir, "scripts")), "files dropped from the team version are gone");

  delete remote["dingtalk-trip-approval"];
  await team.sync();
  assert.ok(!existsSync(dir));
  assert.equal(registered.size, 0);
  assert.deepEqual(team.snapshot().skills, []);
});

test("team skills: turning one off on this computer survives updates", async () => {
  const remote = { "dingtalk-trip-approval": { sha256: "a1", files: tripFiles() } };
  const { team, registered } = teamFixture(remote);
  await team.sync();
  team.setEnabled("dingtalk-trip-approval", false);
  assert.equal(registered.size, 0);
  remote["dingtalk-trip-approval"] = { sha256: "a2", files: tripFiles("又改了") };
  await team.sync();
  assert.equal(registered.size, 0);
  assert.equal(team.snapshot().skills[0].enabled, false);
  team.setEnabled("dingtalk-trip-approval", true);
  assert.equal(registered.get("dingtalk-trip-approval").description, "又改了");
  assert.throws(() => team.setEnabled("nope", false), { code: "not_found" });
});

test("team skills: a path that leaves the folder is never written", async () => {
  const remote = { evil: { sha256: "e", files: [{ path: "SKILL.md", content: b64("---\nname: evil\ndescription: x\n---\n") }, { path: "../../escape.txt", content: b64("x") }] } };
  const { home, team, registered } = teamFixture(remote);
  await team.sync();
  assert.ok(!existsSync(join(home, "escape.txt")));
  assert.ok(!existsSync(join(home, "team-skills", "evil")));
  assert.equal(registered.size, 0);
});

test("team skills: without the knowledge base nothing is fetched; a failed sync keeps what is here", async () => {
  const home = mkdtempSync(join(tmpdir(), "qiao-team-off-"));
  let fetched = 0;
  const off = createTeamSkills({ home, baseUrl: "", apiKey: "", fetch: async () => { fetched += 1; }, register: () => () => {} });
  await off.sync();
  assert.equal(fetched, 0);
  assert.equal(off.snapshot().configured, false);

  const remote = { "dingtalk-trip-approval": { sha256: "a1", files: tripFiles() } };
  const { team, registered } = teamFixture(remote);
  await team.sync();
  // 平台挂了：保留本机已有的，并把原因交给页面。
  const failing = createTeamSkills({ home: team.dir.replace(/[\\/]team-skills$/, ""), baseUrl: "https://kb.example", apiKey: "kb_live_test", fetch: async () => { throw new Error("offline"); }, register: (d) => { registered.set(`again:${d.name}`, d); return () => {}; } });
  await failing.sync();
  assert.equal(failing.snapshot().error, "offline");
  assert.ok(registered.has("again:dingtalk-trip-approval"));
});

test("team skills: publish sends the folder without hidden files and caches, then syncs", async () => {
  const src = mkdtempSync(join(tmpdir(), "qiao-team-src-"));
  writeFileSync(join(src, "SKILL.md"), skillFile("weekly-report", "写周报"));
  mkdirSync(join(src, "scripts"));
  writeFileSync(join(src, "scripts", "run.sh"), "echo hi\n");
  chmodSync(join(src, "scripts", "run.sh"), 0o755);
  for (const skip of [".git", "node_modules", "__pycache__"]) {
    mkdirSync(join(src, skip));
    writeFileSync(join(src, skip, "x"), "x");
  }
  writeFileSync(join(src, ".DS_Store"), "x");
  assert.deepEqual(collectSkillFiles(src).map((one) => [one.path, one.executable]), [["SKILL.md", false], ["scripts/run.sh", true]]);

  const remote = {};
  const { team, kb, registered } = teamFixture(remote, { canPublish: true });
  await team.publish(src);
  const put = kb.calls.find((call) => typeof call === "object");
  assert.deepEqual(put.files.map((one) => one.path), ["SKILL.md", "scripts/run.sh"]);
  assert.ok(registered.has("weekly-report"), "synced right after publishing");
  assert.equal(team.snapshot().canPublish, true);
  await team.remove("weekly-report");
  assert.equal(registered.size, 0);
});

test("listSkills: team rows say whether they are in use, and a personal skill of the same name wins", async () => {
  const { dir, list } = fixture();
  const remote = {
    "weekly-report": { sha256: "w", files: [{ path: "SKILL.md", content: b64(skillFile("weekly-report", "团队周报")) }] },
    "dingtalk-trip-approval": { sha256: "a1", files: tripFiles() },
  };
  const { team } = teamFixture(remote);
  await team.sync();
  const withTeam = async () => {
    const out = await list();
    // 团队技能在全局层，个人的 weekly-report 在预设层盖住它。
    out.push({ name: "dingtalk-trip-approval", description: "钉钉出差审批", source: "team", path: "/x", invocation: { modelInvocable: false, userInvocable: true } });
    return out;
  };
  const body = await listSkills({ dir, list: withTeam, team });
  const rows = Object.fromEntries(body.team.skills.map((row) => [row.name, row]));
  assert.equal(rows["dingtalk-trip-approval"].active, true);
  assert.equal(rows["dingtalk-trip-approval"].problem, "");
  assert.equal(rows["weekly-report"].active, false);
  assert.equal(rows["weekly-report"].problem, "shadowed");
  assert.equal(rows["weekly-report"].shadowedBy, "mine");
  assert.ok(!body.builtin.some((one) => one.name === "dingtalk-trip-approval"), "team skills are not listed as built-in");
  assert.equal(body.team.configured, true);
});

test("teamSkillDefinition refuses a SKILL.md without name or description", () => {
  const dir = mkdtempSync(join(tmpdir(), "qiao-team-def-"));
  writeFileSync(join(dir, "SKILL.md"), "---\nname: x\n---\n");
  assert.throws(() => teamSkillDefinition(dir));
});

test("client: a team skill covered by your own of the same name is not a problem; other cover still is", async () => {
  const { readFileSync: read } = await import("node:fs");
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? { createElement: () => null } : {})); } } };
  new Function("window", read(join(PLUGIN, "client.js"), "utf8"))(window);
  const t = (key) => `T:${key}`;
  // 分享出去的人本机也还留着自己那份：团队那行盖住是预期的。
  assert.equal(exported.problemText(t, { kind: "team", problem: "shadowed", shadowedBy: "mine" }), "");
  assert.equal(exported.problemText(t, { kind: "team", problem: "shadowed", shadowedBy: "builtin", name: "x" }), "T:problem.shadowed.builtin");
  assert.equal(exported.problemText(t, { kind: "team", problem: "not-loaded" }), "T:problem.not-loaded");
});

test("team skills: a personal workspace has none, and what was synced before goes away", async () => {
  const remote = { "dingtalk-trip-approval": { sha256: "a1", files: tripFiles() } };
  let team = true;
  const kbState = { enabled: () => team };
  const { home, team: sync, registered } = teamFixture(remote, kbState);
  await sync.sync();
  assert.equal(registered.size, 1);
  assert.equal(sync.snapshot().available, true);
  team = false;
  await sync.sync();
  assert.equal(registered.size, 0);
  assert.ok(!existsSync(join(home, "team-skills", "dingtalk-trip-approval")));
  const snapshot = sync.snapshot();
  assert.equal(snapshot.available, false);
  assert.deepEqual(snapshot.skills, []);
});

test("generalSkills: Bot 模式的通用技能按来源分成个人、团队、自带，同名只算第一个", () => {
  const groups = generalSkills([
    { name: "skill-creator", description: "新建技能", source: "user-dsh" },
    { name: "shared-one", description: "", source: "user-agents" },
    { name: "expense-policy", description: "报销标准", source: "team" },
    { name: "office", description: "Word、Excel", source: "runtime" },
    { name: "kb-search", source: "bundled" },
    { name: "office", description: "dup", source: "user-dsh" },
    { description: "no name", source: "user-dsh" },
  ]);
  assert.deepEqual(groups.personal.map((row) => row.name), ["shared-one", "skill-creator"]);
  assert.deepEqual(groups.team, [{ name: "expense-policy", description: "报销标准" }]);
  assert.deepEqual(groups.builtin, [{ name: "kb-search", description: "" }, { name: "office", description: "Word、Excel" }]);
  assert.deepEqual(generalSkills(undefined), { personal: [], team: [], builtin: [] });
});
