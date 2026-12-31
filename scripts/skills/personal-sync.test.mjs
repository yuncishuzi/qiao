// Unit tests for personal skill sync (dsh-qiao-skills lib/personal.js): three-way
// compare against kb /v1/personal-skills, conflicts, deletes, guards, Mac-only skills.
// Run on the Mac: cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/skills/personal-sync.test.mjs
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-skills");
const { createPersonalSync, skillSha256, looksMacOnly } = await import(`${PLUGIN}/lib/personal.js`);
const { listSkills, createRoutes } = await import(`${PLUGIN}/lib/manage.js`);

const b64 = (text) => Buffer.from(text, "utf8").toString("base64");
const md = (name, body = "# 周报\n") => `---\nname: ${name}\ndescription: 按模板写 ${name}。\n---\n\n${body}`;

/** 假的平台：与 kb services/personal-skills.ts 同样的 base_sha256 规则。 */
function fakeKb({ missing = false } = {}) {
  const skills = new Map();
  const calls = [];
  /** 知识库迁移 155：这个工作区不能上传（Free），PUT 回 403 feature_not_available；列表、下载照旧。 */
  const plan = { locked: false };
  let clock = Date.parse("2026-11-24T00:00:00Z");
  const reply = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });
  const fail = (status, code, details) => reply(status, { error: { code, message: code, ...(details ? { details } : {}) } });
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    const name = decodeURIComponent(u.pathname.replace(/^\/v1\/personal-skills\/?/, ""));
    calls.push(`${method} ${name || "/"}`);
    assert.equal(init.headers.authorization, "Bearer kb_live_test");
    if (missing) return fail(404, "not_found");
    const summary = (n, one) => ({ name: n, sha256: one.sha256, version: one.version, updated_at: new Date(one.at).toISOString() });
    if (method === "GET" && name === "") return reply(200, { skills: [...skills].map(([n, one]) => summary(n, one)) });
    const current = skills.get(name);
    if (method === "GET") return current ? reply(200, { ...summary(name, current), files: current.files }) : fail(404, "personal_skill_not_found");
    if (method === "PUT") {
      if (plan.locked) return fail(403, "feature_not_available", { feature: "feature.cloud_sync", plan: "free" });
      const body = JSON.parse(init.body);
      if (body.files.some((file) => Buffer.from(file.content, "base64").toString("utf8").includes("sk-secret"))) {
        return fail(400, "personal_skill_contains_secret", { path: body.files.find((file) => Buffer.from(file.content, "base64").toString("utf8").includes("sk-secret")).path });
      }
      const sha256 = skillSha256(body.files);
      if (body.base_sha256 !== undefined && (current?.sha256 ?? null) !== body.base_sha256 && current?.sha256 !== sha256) {
        return fail(409, "personal_skill_conflict", { sha256: current?.sha256 ?? null });
      }
      const files = [...body.files].map((file) => ({ ...file, executable: file.executable === true })).sort((a, b) => (a.path < b.path ? -1 : 1));
      skills.set(name, { sha256, files, version: (current?.version ?? 0) + 1, at: (clock += 1000) });
      return reply(current ? 200 : 201, summary(name, skills.get(name)));
    }
    if (method === "DELETE") {
      if (!current) return fail(404, "personal_skill_not_found");
      const base = u.searchParams.get("base_sha256");
      if (base && base !== current.sha256) return fail(409, "personal_skill_conflict", { sha256: current.sha256 });
      skills.delete(name);
      return reply(204);
    }
    return fail(404, "not_found");
  };
  /** 模拟别的设备直接改了平台上的。 */
  const put = (name, files, at) => {
    const normalized = files.map((file) => ({ executable: false, ...file })).sort((a, b) => (a.path < b.path ? -1 : 1));
    skills.set(name, { sha256: skillSha256(normalized), files: normalized, version: (skills.get(name)?.version ?? 0) + 1, at: at ?? (clock += 1000) });
  };
  return { fetch, calls, skills, put, plan };
}

function device(kb, { platform = "darwin", home = mkdtempSync(join(tmpdir(), "qiao-psync-")), extra = {} } = {}) {
  const warnings = [];
  const sync = createPersonalSync({ home, baseUrl: "https://kb.example", apiKey: "kb_live_test", platform, fetch: kb.fetch, warn: (m) => warnings.push(m), ...extra });
  const skills = join(home, "skills");
  const write = (rel, text, mode) => {
    const path = join(skills, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    if (mode) chmodSync(path, mode);
    return path;
  };
  return { home, skills, sync, write, warnings, read: (rel) => readFileSync(join(skills, rel), "utf8"), state: () => JSON.parse(readFileSync(join(home, "skills-sync.json"), "utf8")) };
}

test("a new skill uploads once, with its scripts; the other device installs it", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  mac.write("weekly-report/scripts/run.sh", "echo hi\n", 0o755);
  mac.write("weekly-report/node_modules/x/index.js", "skip me\n");
  mac.write("daily.md", md("daily-log"));
  await mac.sync.sync();
  assert.deepEqual([...kb.skills.keys()].sort(), ["daily-log", "weekly-report"]);
  assert.deepEqual(kb.skills.get("weekly-report").files.map((f) => [f.path, f.executable]), [["SKILL.md", false], ["scripts/run.sh", true]]);
  assert.deepEqual(kb.skills.get("daily-log").files.map((f) => f.path), ["SKILL.md"]);

  kb.calls.length = 0;
  await mac.sync.sync();
  assert.deepEqual(kb.calls, ["GET /"], "nothing changed, nothing sent");
  assert.equal(mac.sync.snapshot().skills["weekly-report"].status, "synced");

  const cloud = device(kb, { platform: "linux" });
  await cloud.sync.sync();
  assert.equal(cloud.read("weekly-report/scripts/run.sh"), "echo hi\n");
  assert.equal(statSync(join(cloud.skills, "weekly-report/scripts/run.sh")).mode & 0o111, 0o111);
  assert.equal(cloud.read("daily-log/SKILL.md"), md("daily-log"));
  assert.ok(!existsSync(join(cloud.skills, "weekly-report/node_modules")));
  kb.calls.length = 0;
  await cloud.sync.sync();
  assert.deepEqual(kb.calls, ["GET /"]);
});

test("an edit on one side goes over; the other side updates in place and keeps its own dependencies", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  mac.write("weekly-report/old.txt", "old\n");
  await mac.sync.sync();
  const cloud = device(kb, { platform: "linux" });
  await cloud.sync.sync();
  cloud.write("weekly-report/node_modules/dep/index.js", "installed here\n");
  cloud.write("weekly-report/.cache", "hidden\n");

  mac.write("weekly-report/SKILL.md", md("weekly-report", "# v2\n"));
  rmSync(join(mac.skills, "weekly-report/old.txt"));
  await mac.sync.sync();
  assert.equal(kb.skills.get("weekly-report").version, 2);

  await cloud.sync.sync();
  assert.equal(cloud.read("weekly-report/SKILL.md"), md("weekly-report", "# v2\n"));
  assert.ok(!existsSync(join(cloud.skills, "weekly-report/old.txt")), "file dropped on the other side is removed");
  assert.equal(cloud.read("weekly-report/node_modules/dep/index.js"), "installed here\n");
  assert.equal(cloud.read("weekly-report/.cache"), "hidden\n");

  // 云电脑上改，Mac 收到。
  cloud.write("weekly-report/SKILL.md", md("weekly-report", "# v3 from cloud\n"));
  await cloud.sync.sync();
  await mac.sync.sync();
  assert.equal(mac.read("weekly-report/SKILL.md"), md("weekly-report", "# v3 from cloud\n"));
});

test("both sides changed: the newer one stays, the other goes to the sync trash", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  await mac.sync.sync();

  // 平台上被另一台在「将来」改了；Mac 上的改动更早。
  mac.write("weekly-report/SKILL.md", md("weekly-report", "# mac\n"));
  const past = new Date("2026-01-01T00:00:00Z");
  utimesSync(join(mac.skills, "weekly-report/SKILL.md"), past, past);
  kb.put("weekly-report", [{ path: "SKILL.md", content: b64(md("weekly-report", "# cloud\n")) }], Date.parse("2026-11-24T12:00:00Z"));
  await mac.sync.sync();
  assert.equal(mac.read("weekly-report/SKILL.md"), md("weekly-report", "# cloud\n"));
  const [event] = mac.sync.snapshot().events;
  assert.equal(event.kind, "conflict");
  assert.equal(event.kept, "other");
  assert.equal(readFileSync(join(event.backup, "SKILL.md"), "utf8"), md("weekly-report", "# mac\n"));

  // 这次 Mac 上的更新：留 Mac 的，平台上那份进回收站。
  mac.write("weekly-report/SKILL.md", md("weekly-report", "# mac again\n"));
  kb.put("weekly-report", [{ path: "SKILL.md", content: b64(md("weekly-report", "# cloud again\n")) }], Date.parse("2026-01-02T00:00:00Z"));
  await mac.sync.sync();
  const kept = Buffer.from(kb.skills.get("weekly-report").files[0].content, "base64").toString("utf8");
  assert.equal(kept, md("weekly-report", "# mac again\n"));
  const latest = mac.sync.snapshot().events[0];
  assert.equal(latest.kept, "here");
  assert.equal(readFileSync(join(latest.backup, "SKILL.md"), "utf8"), md("weekly-report", "# cloud again\n"));
});

test("a delete on one side follows to the other; the local copy goes to the trash, not away", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  mac.write("daily-log/SKILL.md", md("daily-log"));
  await mac.sync.sync();
  const cloud = device(kb, { platform: "linux" });
  await cloud.sync.sync();

  rmSync(join(cloud.skills, "weekly-report"), { recursive: true });
  await cloud.sync.sync();
  assert.ok(kb.calls.some((call) => call === "DELETE weekly-report"));
  assert.ok(!kb.skills.has("weekly-report"));

  await mac.sync.sync();
  assert.ok(!existsSync(join(mac.skills, "weekly-report")));
  const event = mac.sync.snapshot().events[0];
  assert.equal(event.kind, "removed");
  assert.equal(readFileSync(join(event.backup, "SKILL.md"), "utf8"), md("weekly-report"));
  assert.ok(existsSync(join(mac.skills, "daily-log")));
});

test("a delete does not win over an edit made elsewhere", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  await mac.sync.sync();
  const cloud = device(kb, { platform: "linux" });
  await cloud.sync.sync();
  // 云电脑删了，Mac 同时改了：Mac 先上传，云电脑的删除被平台挡回（base 对不上），再装回来。
  rmSync(join(cloud.skills, "weekly-report"), { recursive: true });
  mac.write("weekly-report/SKILL.md", md("weekly-report", "# edited\n"));
  await mac.sync.sync();
  await cloud.sync.sync();
  assert.equal(cloud.read("weekly-report/SKILL.md"), md("weekly-report", "# edited\n"));
});

test("many skills gone at once, or the whole folder gone: restore instead of deleting everywhere", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  for (const name of ["a-one", "b-two", "c-three", "d-four"]) mac.write(`${name}/SKILL.md`, md(name));
  await mac.sync.sync();
  for (const name of ["a-one", "b-two", "c-three"]) rmSync(join(mac.skills, name), { recursive: true });
  await mac.sync.sync();
  assert.equal(kb.skills.size, 4);
  assert.ok(!kb.calls.some((call) => call.startsWith("DELETE")));
  assert.ok(existsSync(join(mac.skills, "a-one/SKILL.md")));
  assert.equal(mac.sync.snapshot().events[0].kind, "restored");

  rmSync(mac.skills, { recursive: true });
  await mac.sync.sync();
  assert.equal(kb.skills.size, 4);
  assert.ok(existsSync(join(mac.skills, "d-four/SKILL.md")));

  // 一次删一个照常删。
  rmSync(join(mac.skills, "a-one"), { recursive: true });
  await mac.sync.sync();
  assert.ok(!kb.skills.has("a-one"));
});

test("not syncing one skill leaves it alone here and elsewhere; turning it back on compares fresh", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  await mac.sync.sync();
  await mac.sync.setSkill("weekly-report", false);
  mac.write("weekly-report/SKILL.md", md("weekly-report", "# local only\n"));
  rmSync(join(mac.skills, "weekly-report"), { recursive: true });
  await mac.sync.sync();
  assert.ok(kb.skills.has("weekly-report"), "an excluded skill is never deleted from the cloud");
  assert.equal(mac.sync.snapshot().skills["weekly-report"], undefined);

  mac.write("weekly-report/SKILL.md", md("weekly-report", "# local only\n"));
  await mac.sync.sync();
  assert.equal(mac.sync.snapshot().skills["weekly-report"].status, "off");
  assert.equal(Buffer.from(kb.skills.get("weekly-report").files[0].content, "base64").toString("utf8"), md("weekly-report"));

  await mac.sync.setSkill("weekly-report", true);
  // 两边不一样、没有 base：按冲突处理，本机的更新（刚写的）留下。
  assert.equal(Buffer.from(kb.skills.get("weekly-report").files[0].content, "base64").toString("utf8"), md("weekly-report", "# local only\n"));
});

test("sync turned off sends nothing; turned on syncs", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  await mac.sync.setEnabled(false);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  await mac.sync.sync();
  assert.deepEqual(kb.calls, []);
  assert.equal(mac.sync.snapshot().enabled, false);
  await mac.sync.setEnabled(true);
  assert.ok(kb.skills.has("weekly-report"));
});

test("Mac-only skills are not installed on other systems until asked; a Mac installs them", async () => {
  const kb = fakeKb();
  kb.put("screen-note", [{ path: "SKILL.md", content: b64(md("screen-note", "运行 `osascript -e 'tell app \"Notes\"'`\n")) }]);
  kb.put("weekly-report", [{ path: "SKILL.md", content: b64(md("weekly-report")) }]);
  assert.equal(looksMacOnly(kb.skills.get("screen-note").files), true);
  assert.equal(looksMacOnly(kb.skills.get("weekly-report").files), false);

  const cloud = device(kb, { platform: "linux" });
  await cloud.sync.sync();
  assert.ok(!existsSync(join(cloud.skills, "screen-note")));
  assert.ok(existsSync(join(cloud.skills, "weekly-report")));
  assert.deepEqual(cloud.sync.snapshot().macOnly, ["screen-note"]);
  kb.calls.length = 0;
  await cloud.sync.sync();
  assert.deepEqual(kb.calls, ["GET /"], "a known Mac-only skill is not fetched again");
  assert.ok(kb.skills.has("screen-note"), "and it is not deleted from the cloud");

  await cloud.sync.include("screen-note");
  assert.ok(existsSync(join(cloud.skills, "screen-note/SKILL.md")));
  assert.deepEqual(cloud.sync.snapshot().macOnly, []);

  const mac = device(kb, { platform: "darwin" });
  await mac.sync.sync();
  assert.ok(existsSync(join(mac.skills, "screen-note/SKILL.md")));
});

test("a refused upload is remembered until the skill changes", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  mac.write("weekly-report/config.env", "KEY=sk-secret\n");
  await mac.sync.sync();
  assert.deepEqual(mac.sync.snapshot().skills["weekly-report"], { status: "failed", code: "personal_skill_contains_secret", path: "config.env" });
  kb.calls.length = 0;
  await mac.sync.sync();
  assert.deepEqual(kb.calls, ["GET /"]);
  rmSync(join(mac.skills, "weekly-report/config.env"));
  await mac.sync.sync();
  assert.equal(mac.sync.snapshot().skills["weekly-report"].status, "synced");
});

test("a workspace that cannot upload (Free, migration 155): uploads stop for half an hour, downloads go on, the page says locked; then it tries again", async () => {
  const kb = fakeKb();
  let now = Date.parse("2026-12-08T00:00:00Z");
  const mac = device(kb, { extra: { now: () => now } });
  kb.plan.locked = true;
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  mac.write("draft/SKILL.md", md("draft"));
  await mac.sync.sync();
  assert.equal(mac.sync.snapshot().locked, true);
  // One refused upload; the other is not even tried. Nothing is recorded as a broken skill.
  assert.equal(kb.calls.filter((call) => call.startsWith("PUT")).length, 1);
  assert.notEqual(mac.sync.snapshot().skills["weekly-report"].status, "failed");
  // What is already on the platform still comes down.
  kb.put("from-elsewhere", [{ path: "SKILL.md", content: Buffer.from(md("from-elsewhere")).toString("base64") }]);
  kb.calls.length = 0;
  await mac.sync.sync();
  assert.deepEqual(kb.calls.filter((call) => call.startsWith("PUT")), []);
  assert.match(mac.read("from-elsewhere/SKILL.md"), /from-elsewhere/);
  // Subscribed again; half an hour later the uploads go through.
  kb.plan.locked = false;
  now += 31 * 60 * 1000;
  await mac.sync.sync();
  assert.equal(mac.sync.snapshot().locked, false);
  assert.ok(kb.skills.has("weekly-report") && kb.skills.has("draft"));
});

test("linked skills and duplicate names are not synced; an old server without the API is quiet", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  const elsewhere = mkdtempSync(join(tmpdir(), "qiao-psync-link-"));
  mkdirSync(join(elsewhere, "brainstorm"));
  writeFileSync(join(elsewhere, "brainstorm/SKILL.md"), md("brainstorm"));
  mkdirSync(mac.skills, { recursive: true });
  symlinkSync(join(elsewhere, "brainstorm"), join(mac.skills, "brainstorm"));
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  mac.write("weekly-report-copy/SKILL.md", md("weekly-report", "# copy\n"));
  await mac.sync.sync();
  assert.deepEqual([...kb.skills.keys()], ["weekly-report"]);
  assert.equal(Buffer.from(kb.skills.get("weekly-report").files[0].content, "base64").toString("utf8"), md("weekly-report"));
  assert.equal(mac.sync.snapshot().skills.brainstorm.status, "link");

  const old = fakeKb({ missing: true });
  const other = device(old);
  other.write("weekly-report/SKILL.md", md("weekly-report"));
  await other.sync.sync();
  const snap = other.sync.snapshot();
  assert.equal(snap.available, false);
  assert.equal(snap.error, "");
});

test("a disabled skill keeps syncing in place, in skills-disabled", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  await mac.sync.sync();
  mkdirSync(join(mac.home, "skills-disabled"));
  const { renameSync } = await import("node:fs");
  renameSync(join(mac.skills, "weekly-report"), join(mac.home, "skills-disabled/weekly-report"));
  kb.calls.length = 0;
  await mac.sync.sync();
  assert.deepEqual(kb.calls, ["GET /"], "moving between on and off is not a change");
  kb.put("weekly-report", [{ path: "SKILL.md", content: b64(md("weekly-report", "# v2\n")) }]);
  await mac.sync.sync();
  assert.equal(readFileSync(join(mac.home, "skills-disabled/weekly-report/SKILL.md"), "utf8"), md("weekly-report", "# v2\n"));
  assert.ok(!existsSync(join(mac.skills, "weekly-report")));
});

test("Windows keeps the executable bit the cloud copy has", async () => {
  const kb = fakeKb();
  kb.put("weekly-report", [
    { path: "SKILL.md", content: b64(md("weekly-report")) },
    { path: "run.sh", content: b64("echo\n"), executable: true },
  ]);
  const win = device(kb, { platform: "win32" });
  await win.sync.sync();
  kb.calls.length = 0;
  await win.sync.sync();
  assert.deepEqual(kb.calls, ["GET /"]);
});

test("routes and the list carry the sync state", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  await mac.sync.sync();
  const deps = { dir: mac.skills, list: async () => [], personal: mac.sync, reject: () => undefined };
  const listed = await listSkills(deps);
  assert.equal(listed.mine[0].sync.status, "synced");
  assert.equal(listed.sync.enabled, true);
  assert.equal(listed.sync.skills, undefined);

  const handler = createRoutes(deps);
  const call = (method, path) =>
    new Promise((resolve) => {
      const res = {
        writeHead(status) {
          this.status = status;
        },
        end(body) {
          resolve({ status: this.status ?? this.statusCode, body: body ? JSON.parse(body) : null });
        },
      };
      handler({ method, url: `/qiao-skills/v1/${path}`, headers: { "x-qiao-skills": "1" } }, res);
    });
  const off = await call("POST", "sync/skill-off/weekly-report");
  assert.equal(off.status, 200);
  assert.equal(off.body.mine[0].sync.status, "off");
  const bad = await call("POST", "sync/skill-off/Bad%20Name");
  assert.equal(bad.status, 404);
  const disabled = await call("POST", "sync/off");
  assert.equal(disabled.body.sync.enabled, false);
  assert.deepEqual(readdirSync(mac.home).sort(), ["skills", "skills-sync.json"]);
});

const text = (kb, name) => Buffer.from(kb.skills.get(name).files.find((f) => f.path === "SKILL.md").content, "base64").toString("utf8");

test("an update is written whole and swapped in: a file turning into a directory works, local dependencies come along", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  mac.write("weekly-report/refs", "was a file\n");
  await mac.sync.sync();
  mac.write("weekly-report/node_modules/dep/index.js", "installed here\n");
  mac.write("weekly-report/.env.local", "hidden\n");
  kb.put("weekly-report", [{ path: "SKILL.md", content: b64(md("weekly-report", "# v2\n")) }, { path: "refs/x.md", content: b64("x\n") }]);
  await mac.sync.sync();
  assert.equal(mac.read("weekly-report/refs/x.md"), "x\n");
  assert.equal(mac.read("weekly-report/SKILL.md"), md("weekly-report", "# v2\n"));
  assert.equal(mac.read("weekly-report/node_modules/dep/index.js"), "installed here\n");
  assert.equal(mac.read("weekly-report/.env.local"), "hidden\n");
  assert.deepEqual(readdirSync(mac.skills), ["weekly-report"], "no temp or old directory left");
  assert.equal(mac.sync.snapshot().skills["weekly-report"].status, "synced");
});

test("an update that cannot be written leaves the old skill whole and does not upload it over the platform", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  await mac.sync.sync();
  // 一个路径既是文件又是目录：写不出来。
  kb.put("weekly-report", [{ path: "SKILL.md", content: b64(md("weekly-report", "# v2\n")) }, { path: "a", content: b64("f") }, { path: "a/b", content: b64("g") }]);
  const remoteSha = kb.skills.get("weekly-report").sha256;
  kb.calls.length = 0;
  await mac.sync.sync();
  assert.equal(mac.read("weekly-report/SKILL.md"), md("weekly-report"));
  assert.deepEqual(readdirSync(mac.skills), ["weekly-report"]);
  assert.notEqual(mac.sync.snapshot().error, "");
  assert.equal(kb.skills.get("weekly-report").sha256, remoteSha);
  await mac.sync.sync();
  assert.ok(!kb.calls.some((call) => call.startsWith("PUT")), "the old copy is never uploaded over the newer remote one");
});

test("a synced skill whose SKILL.md cannot be read for a moment is not deleted on the platform", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  mac.write("daily.md", md("daily-log"));
  await mac.sync.sync();
  mac.write("weekly-report/SKILL.md", "---\nname: [broken\n");
  mac.write("daily.md", "no frontmatter at all\n");
  kb.calls.length = 0;
  await mac.sync.sync();
  assert.ok(!kb.calls.some((call) => call.startsWith("DELETE") || call.startsWith("PUT")));
  assert.equal(mac.sync.snapshot().skills["weekly-report"].status, "unreadable");
  assert.equal(mac.sync.snapshot().skills["daily-log"].status, "unreadable");
  assert.ok(kb.skills.has("weekly-report") && kb.skills.has("daily-log"));
  mac.write("weekly-report/SKILL.md", md("weekly-report", "# fixed\n"));
  await mac.sync.sync();
  assert.equal(text(kb, "weekly-report"), md("weekly-report", "# fixed\n"));
});

test("symlinks inside a skill are neither uploaded nor written through", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  const outside = mkdtempSync(join(tmpdir(), "qiao-psync-out-"));
  writeFileSync(join(outside, "secret.txt"), "private\n");
  mkdirSync(join(outside, "dir"));
  writeFileSync(join(outside, "dir/inner.txt"), "private too\n");
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  symlinkSync(join(outside, "secret.txt"), join(mac.skills, "weekly-report/notes.txt"));
  symlinkSync(join(outside, "dir"), join(mac.skills, "weekly-report/linked"));
  await mac.sync.sync();
  assert.deepEqual(kb.skills.get("weekly-report").files.map((f) => f.path), ["SKILL.md"]);

  // 平台上新版本带一个同名文件：不会写进软链指向的位置，软链本身也留着。
  kb.put("weekly-report", [{ path: "SKILL.md", content: b64(md("weekly-report", "# v2\n")) }, { path: "linked/inner.txt", content: b64("overwrite\n") }]);
  await mac.sync.sync();
  assert.equal(readFileSync(join(outside, "dir/inner.txt"), "utf8"), "private too\n");
  assert.equal(readFileSync(join(outside, "secret.txt"), "utf8"), "private\n");
  assert.equal(mac.read("weekly-report/SKILL.md"), md("weekly-report", "# v2\n"));
  assert.equal(mac.read("weekly-report/linked/inner.txt"), "overwrite\n", "the real directory from the platform takes the place");
  assert.ok(lstatSync(join(mac.skills, "weekly-report/notes.txt")).isSymbolicLink());
  assert.equal(readFileSync(join(outside, "dir/inner.txt"), "utf8"), "private too\n");
});

test("a list that is not the expected JSON aborts the round; an empty list does not trash the local skills", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  for (const name of ["a-one", "b-two", "c-three", "d-four"]) mac.write(`${name}/SKILL.md`, md(name));
  await mac.sync.sync();
  let mode = "html";
  const wrapped = device(kb, {
    home: mac.home,
    extra: {
      fetch: async (url, init) => {
        if ((init?.method ?? "GET") === "GET" && new URL(url).pathname.replace(/\/$/, "") === "/v1/personal-skills") {
          if (mode === "html") return new Response("<html>proxy</html>", { status: 200 });
          if (mode === "empty") return new Response(JSON.stringify({ skills: [] }), { status: 200 });
        }
        return kb.fetch(url, init);
      },
    },
  });
  await wrapped.sync.sync();
  assert.equal(readdirSync(mac.skills).length, 4);
  assert.match(wrapped.sync.snapshot().error, /expected format/);
  mode = "empty";
  await wrapped.sync.sync();
  assert.equal(readdirSync(mac.skills).length, 4, "nothing moved to the trash");
  assert.ok(!existsSync(join(mac.home, "skills-sync-trash")));
  assert.match(wrapped.sync.snapshot().hold, /kept them here/);
  assert.notEqual(wrapped.sync.snapshot().error, "");
  // 平台上少一个照常跟着删。
  mode = "normal";
  kb.skills.delete("a-one");
  await wrapped.sync.sync();
  assert.ok(!existsSync(join(mac.skills, "a-one")));
  assert.equal(wrapped.sync.snapshot().hold, "");
});

test("sync state belongs to one account: another account starts as a first sync", async () => {
  const kb = fakeKb();
  const mac = device(kb, { extra: { account: "org_1|a@b.c" } });
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  await mac.sync.sync();
  assert.equal(mac.state().account, "org_1|a@b.c");
  // 换到另一个账号（平台上没有这个技能）：不是「别的设备删了」，本机的不动、重新上传。
  const other = fakeKb();
  const again = device(other, { home: mac.home, extra: { account: "org_2|x@y.z" } });
  await again.sync.sync();
  assert.ok(existsSync(join(mac.skills, "weekly-report/SKILL.md")));
  assert.ok(other.skills.has("weekly-report"));
  assert.equal(again.state().account, "org_2|x@y.z");
});

test("a toggle made while a sync runs is not overwritten when it ends", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  mac.write("daily-log/SKILL.md", md("daily-log"));
  let toggle;
  const slow = device(kb, {
    home: mac.home,
    extra: {
      fetch: async (url, init) => {
        const response = await kb.fetch(url, init);
        if ((init?.method ?? "GET") === "PUT" && url.endsWith("weekly-report")) await toggle();
        return response;
      },
    },
  });
  toggle = () => slow.sync.setSkill("daily-log", false);
  await slow.sync.sync();
  assert.deepEqual(slow.state().excluded, ["daily-log"]);
  assert.equal(slow.state().skills["daily-log"], undefined, "what this round recorded for it is dropped");
  assert.equal(slow.sync.snapshot().skills["daily-log"].status, "off");
});

test("an installed skill never takes over the directory of another local skill", async () => {
  const kb = fakeKb();
  const mac = device(kb);
  mac.write("weekly-report/SKILL.md", md("daily-log", "# mine\n"));
  kb.put("weekly-report", [{ path: "SKILL.md", content: b64(md("weekly-report")) }]);
  await mac.sync.sync();
  assert.equal(mac.read("weekly-report/SKILL.md"), md("daily-log", "# mine\n"));
  assert.equal(mac.read("weekly-report-1/SKILL.md"), md("weekly-report"));
  assert.ok(!existsSync(join(mac.home, "skills-sync-trash")));
  assert.equal(text(kb, "daily-log"), md("daily-log", "# mine\n"));
  assert.ok(kb.skills.has("weekly-report"));
  // 单文件技能变成文件夹：新的装好才删旧的文件。
  const file = device(kb);
  file.write("solo.md", md("solo-note"));
  await file.sync.sync();
  kb.put("solo-note", [{ path: "SKILL.md", content: b64(md("solo-note", "# 2\n")) }, { path: "extra.txt", content: b64("e") }]);
  await file.sync.sync();
  assert.ok(!existsSync(join(file.skills, "solo.md")));
  assert.equal(file.read("solo-note/extra.txt"), "e");
});

test("a platform error is recorded and retried after an hour or on a manual sync; a conflict backs up once", async () => {
  const kb = fakeKb();
  let clock = Date.parse("2026-11-24T08:00:00Z");
  let failWith = 429;
  const wrapped = (home) =>
    device(kb, {
      home,
      extra: {
        now: () => clock,
        fetch: async (url, init) => {
          if (failWith && (init?.method ?? "GET") === "PUT") return new Response("<html>busy</html>", { status: failWith });
          return kb.fetch(url, init);
        },
      },
    });
  const mac = wrapped(mkdtempSync(join(tmpdir(), "qiao-psync-")));
  mac.write("weekly-report/SKILL.md", md("weekly-report"));
  await mac.sync.sync();
  assert.match(mac.sync.snapshot().error, /429/);
  assert.equal(mac.sync.snapshot().skills["weekly-report"].status, "failed");
  assert.equal(mac.sync.snapshot().skills["weekly-report"].code, "http_429");
  const puts = () => mac.warnings.length;
  const before = puts();
  clock += 10 * 60 * 1000;
  await mac.sync.sync();
  assert.equal(puts(), before, "not tried again within the hour");
  clock += 60 * 60 * 1000;
  failWith = 0;
  await mac.sync.sync();
  assert.ok(kb.skills.has("weekly-report"), "retried after an hour");
  assert.equal(mac.sync.snapshot().skills["weekly-report"].status, "synced");

  // 冲突：上传失败的几轮里备份只留一份；手动同步再试。
  mac.write("weekly-report/SKILL.md", md("weekly-report", "# mac\n"));
  kb.put("weekly-report", [{ path: "SKILL.md", content: b64(md("weekly-report", "# cloud\n")) }], Date.parse("2020-01-01T00:00:00Z"));
  failWith = 500;
  await mac.sync.sync();
  const trash = () => (existsSync(join(mac.home, "skills-sync-trash")) ? readdirSync(join(mac.home, "skills-sync-trash")).length : 0);
  assert.equal(trash(), 1);
  clock += 2 * 60 * 60 * 1000;
  await mac.sync.sync();
  await mac.sync.sync({ manual: true });
  assert.equal(trash(), 1, "the same conflict is backed up once");
  failWith = 0;
  await mac.sync.sync({ manual: true });
  assert.equal(text(kb, "weekly-report"), md("weekly-report", "# mac\n"));
  assert.equal(trash(), 1);
  assert.equal(mac.sync.snapshot().events[0].kind, "conflict");
});
