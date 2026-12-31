// Unit tests for bringing the personal workspace's local content into a team
// (dsh-qiao-backup lib/team-import.js): what is copied, how paths and session
// folders follow the team home, and what the plan tells the shell
// (team_import.go applies it).
// Run with the runtime's Node: "$RT/node" --test scripts/backup/team-import.test.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { constants, zstdCompressSync } from "node:zlib";

const lib = "../../internal/app/plugins/dsh-qiao-backup/lib";
const { projectKey, zstdLogText } = await import(`${lib}/backup.js`);
const { HOME_OWNER_FILE, botMode, homeOf, homesFor, importInfo, importSkipped, stageImport, unitOf } = await import(`${lib}/team-import.js`);
const { importPair } = await import("../../internal/app/plugins/dsh-qiao-backup/index.js");

const scratch = () => mkdtempSync(join(tmpdir(), "qiao-team-import-test-"));

function session(home, cwd, id) {
  const dir = join(home, "sessions", projectKey(cwd), id);
  mkdirSync(dir, { recursive: true });
  const frame = (text) => zstdCompressSync(Buffer.from(text), { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
  writeFileSync(join(dir, "session.v4.jsonl.zstd"), Buffer.concat([
    frame(`${JSON.stringify({ type: "session", version: 4, id, cwd })}\n`),
    frame(`${JSON.stringify({ type: "user/message", text: `看看 ${cwd}/周报.md` })}\n`)
  ]));
  writeFileSync(join(dir, "session.lock"), "");
}

// One computer: workspaces/org_home (personal) and workspaces/org_team (the new team).
function personalHome(root) {
  const home = join(root, "Qiao", "workspaces", "org_home");
  const team = join(home, "bot", "workspace");
  const docs = join(root, "Documents", "qiao", "org_home", "default-workspace");
  for (const dir of [team, docs, join(home, "storages"), join(home, "integrations", "dsh-im"), join(home, "integrations", "dsh-feishu", "bots"), join(home, "remote"), join(home, "skills", "weekly"), join(home, "profiles"), join(home, "qiao-kb")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, "bot", "state.json"), JSON.stringify({ version: 1, workspaceId: "w1", bots: [{ id: "b1", name: "阿岚" }], folder: team }));
  writeFileSync(join(home, "bot", "inflight.json"), "{}");
  writeFileSync(join(home, "bot", "secrets.json"), "{}");
  writeFileSync(join(team, "周报.md"), "bot 写的");
  writeFileSync(join(home, "integrations", "dsh-im", "settings.json"), "{}");
  writeFileSync(join(home, "integrations", "dsh-feishu", "config.json"), '{"app":"x"}');
  writeFileSync(join(home, "remote", "device.json"), "{}");
  writeFileSync(join(home, "skills", "weekly", "SKILL.md"), "---\nname: weekly\n---\n");
  writeFileSync(join(home, "profiles", "default.json"), JSON.stringify({ mcp: { servers: { fs: { cwd: home } } } }));
  writeFileSync(join(home, ".credentials.yaml"), "key: sk");
  writeFileSync(join(home, "qiao-account.json"), "{}");
  writeFileSync(join(home, "qiao-kb", "session-agent.json"), "{}");
  writeFileSync(join(home, "storages", "workspace.json"), JSON.stringify({ global: { workspaceIds: ["w1", "w2"], archivedSessionIds: [], pinnedSessionIds: ["session-agent"] }, tables: { workspaces: { w1: { path: team, sessionIds: ["session-bot"] }, w2: { path: docs, sessionIds: ["session-agent"] } } } }));
  session(home, team, "session-bot");
  session(home, docs, "session-agent");
  return { home, team, docs, teamHome: join(root, "Qiao", "workspaces", "org_team") };
}

test("what is left out and which unit each path goes in as", () => {
  for (const rel of ["remote/device.json", "bot/inflight.json", "sessions/p/s/session.lock", "bot/usage.sqlite-wal", "storages/workspace.json", "storages/session_projcache/x", "qiao-desktop/inbox.json", "qiao-desktop/quick-session.json", "qiao-desktop/debug/service-text-2026-12-22.jsonl", "qiao-desktop/debug/service-shots/a.webp"]) assert.equal(importSkipped(rel), true, rel);
  for (const rel of ["bot/secrets.json", ".credentials.yaml", "integrations/dsh-feishu/config.json", "bot/usage.sqlite", "qiao-desktop/memory.json", "qiao-desktop/watch-events.json"]) assert.equal(importSkipped(rel), false, rel);
  const parts = new Map([["sessions/p/s1", "bot"], ["id:s1", "bot"]]);
  assert.deepEqual(unitOf("bot/memory/a.md", parts), { category: "bot", unit: "bot" });
  assert.deepEqual(unitOf("integrations/dsh-im/group-history.sqlite", parts), { category: "bot", unit: "integrations/dsh-im" });
  assert.deepEqual(unitOf("integrations/dsh-qq/bots/x.json", parts), { category: "im", unit: "integrations/dsh-qq" });
  assert.deepEqual(unitOf("sessions/p/s1/log", parts), { category: "bot", unit: "sessions/p/s1" });
  assert.deepEqual(unitOf("sessions/p/s2/log", parts), { category: "sessions", unit: "sessions/p/s2" });
  assert.deepEqual(unitOf("qiao-kb/s1.json", parts), { category: "bot", unit: "qiao-kb/s1.json" });
  assert.deepEqual(unitOf("skills-disabled/x/SKILL.md", parts), { category: "skills", unit: "skills-disabled/x" });
  assert.deepEqual(unitOf("profiles/default.json", parts), { category: "extensions", unit: "profiles/default.json" });
  assert.deepEqual(unitOf("qiao-model.json", parts), { category: "prefs", unit: "qiao-model.json" });
});

test("the other home is this account's, and one side must be the signed-in workspace", async () => {
  const root = scratch();
  try {
    const q = join(root, "Qiao");
    const me = { orgId: "org_home", accountId: "acc_me" };
    // New layout: both under accounts/<account>/.
    const mine = join(q, "accounts", "acc_me", "org_home");
    assert.deepEqual(await homesFor(mine, me, "org_home", "org_team"), { sourceHome: mine, targetHome: join(q, "accounts", "acc_me", "org_team") });
    // An old shared home nobody owns yet is claimed; one another account owns is not this account's.
    const oldTeam = join(q, "workspaces", "org_team");
    mkdirSync(oldTeam, { recursive: true });
    assert.deepEqual(await homesFor(mine, me, "org_home", "org_team"), { sourceHome: mine, targetHome: oldTeam });
    assert.equal(readFileSync(join(oldTeam, HOME_OWNER_FILE), "utf8"), "acc_me\n");
    assert.equal(await homeOf(q, "acc_other", "org_team"), join(q, "accounts", "acc_other", "org_team"));
    // An empty owner file (a claim cut short) is nobody's: claimed, no temp files left.
    const cut = join(q, "workspaces", "org_cut");
    mkdirSync(cut, { recursive: true });
    writeFileSync(join(cut, HOME_OWNER_FILE), "");
    assert.equal(await homeOf(q, "acc_me", "org_cut"), cut);
    assert.equal(readFileSync(join(cut, HOME_OWNER_FILE), "utf8"), "acc_me\n");
    assert.deepEqual(readdirSync(cut), [HOME_OWNER_FILE]);
    assert.equal(await homeOf(q, "acc_other", "org_cut"), join(q, "accounts", "acc_other", "org_cut"));
    // An owner file that cannot be read: no guess.
    const odd = join(q, "workspaces", "org_odd");
    mkdirSync(join(odd, HOME_OWNER_FILE), { recursive: true });
    await assert.rejects(homeOf(q, "acc_me", "org_odd"), (e) => e.code === "home_owner");
    const oldHome = join(q, "workspaces", "org_home");
    assert.deepEqual(await homesFor(oldHome, me, "org_home", "org_team"), { sourceHome: oldHome, targetHome: oldTeam });
    // The signed-in side is the shell's home as given, even under workspaces/ owned by nobody.
    assert.deepEqual(await homesFor(join(q, "workspaces", "org_x"), { orgId: "org_x", accountId: "acc_me" }, "org_x", "org_y"), { sourceHome: join(q, "workspaces", "org_x"), targetHome: join(q, "accounts", "acc_me", "org_y") });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const me = { orgId: "org_home", accountId: "acc_me" };
  await assert.rejects(homesFor("/dev/home", me, "org_home", "org_team"), (e) => e.code === "shared_home");
  await assert.rejects(homesFor("/q/workspaces/org_home", me, "org_home", "../x"), (e) => e.code === "invalid_workspace");
  await assert.rejects(homesFor("/q/workspaces/org_home", { orgId: "org_home", accountId: null }, "org_home", "org_team"), (e) => e.code === "unsupported");
  await assert.rejects(importPair("/q/workspaces/org_a", { orgId: "org_a", accountId: "acc_me" }, "org_b", "org_c"), (e) => e.code === "invalid_workspace");
  await assert.doesNotReject(importPair("/q/accounts/acc_me/org_team", { orgId: "org_team", accountId: "acc_me" }, "org_home", "org_team"));
  assert.equal(importSkipped(HOME_OWNER_FILE), true);
});

test("the personal home is staged for the team: paths follow, sessions move, IM bindings move with the Bot team", async () => {
  const root = scratch();
  try {
    const p = personalHome(root);
    const info = await importInfo({ sourceHome: p.home, targetHome: p.teamHome });
    assert.equal(info.available, true);
    assert.equal(info.botMode, "add");
    assert.deepEqual(info.im, ["feishu"]);
    assert.equal(info.counts.sessions, 1);
    assert.equal(info.counts.skills, 1);

    const summary = await stageImport({ sourceHome: p.home, targetHome: p.teamHome, sourceOrgId: "org_home", targetOrgId: "org_team", parts: ["bot", "sessions", "skills", "extensions", "prefs"], im: "move" });
    assert.equal(summary.botMode, "add");
    assert.deepEqual(summary.imMoved, ["feishu"]);

    const staged = join(`${p.teamHome}.restore`, "home");
    const plan = JSON.parse(readFileSync(join(`${p.teamHome}.restore`, "restore.json"), "utf8"));
    assert.equal(plan.mode, "import");
    assert.equal(plan.sourceHome, p.home);
    // Left out.
    for (const rel of ["remote", "bot/inflight.json", "storages/workspace.json"]) assert.equal(existsSync(join(staged, rel)), false, rel);
    // Same computer: secrets and IM configuration come along.
    for (const rel of ["bot/secrets.json", ".credentials.yaml", "integrations/dsh-feishu/config.json", "bot/workspace/周报.md"]) assert.equal(existsSync(join(staged, rel)), true, rel);
    // Paths inside the personal home now point into the team home; the user's Documents folder stays.
    const state = JSON.parse(readFileSync(join(staged, "bot", "state.json"), "utf8"));
    assert.equal(state.folder, join(p.teamHome, "bot", "workspace"));
    const profile = JSON.parse(readFileSync(join(staged, "profiles", "default.json"), "utf8"));
    assert.equal(profile.mcp.servers.fs.cwd, p.teamHome);
    assert.equal(plan.registry.addWorkspaces.w2.path, p.docs);
    assert.deepEqual(plan.registry.addWorkspaces.w2.sessionIds, ["session-agent"]);
    assert.equal(plan.botRegistry.addWorkspaces.w1.path, join(p.teamHome, "bot", "workspace"));
    assert.deepEqual(plan.registry.pinnedSessionIds, ["session-agent"]);
    // The Bot session moved to the team home's project key, its log follows; the Agent session keeps its folder.
    const botKey = projectKey(join(p.teamHome, "bot", "workspace"));
    assert.deepEqual(readdirSync(join(staged, "sessions")).sort(), [botKey, projectKey(p.docs)].sort());
    const log = zstdLogText(readFileSync(join(staged, "sessions", botKey, "session-bot", "session.v4.jsonl.zstd")));
    assert.equal(JSON.parse(log.split("\n")[0]).cwd, join(p.teamHome, "bot", "workspace"));
    assert.ok(plan.botIncoming.includes(`sessions/${botKey}/session-bot`));
    assert.ok(plan.incoming.includes(`sessions/${projectKey(p.docs)}/session-agent`));
    assert.ok(plan.botIncoming.includes("bot"));
    assert.ok(plan.botIncoming.includes("integrations/dsh-feishu"));
    assert.deepEqual(plan.imMove, ["integrations/dsh-feishu"]);
    assert.ok(plan.incoming.includes("skills/weekly"));
    assert.ok(plan.incoming.includes("qiao-kb/session-agent.json"));
    // The personal home is untouched.
    assert.equal(existsSync(join(p.home, "integrations", "dsh-feishu", "config.json")), true);
    // A second staging while one is waiting is refused.
    await assert.rejects(stageImport({ sourceHome: p.home, targetHome: p.teamHome, sourceOrgId: "org_home", targetOrgId: "org_team", parts: ["skills"] }), (e) => e.code === "pending");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a Bot team the team already uses is skipped, with its IM bindings left in the personal workspace", async () => {
  const root = scratch();
  try {
    const p = personalHome(root);
    mkdirSync(join(p.teamHome, "bot"), { recursive: true });
    writeFileSync(join(p.teamHome, "bot", "state.json"), JSON.stringify({ workspaceId: "tw" }));
    assert.equal(await botMode(p.teamHome), "replace");
    mkdirSync(join(p.teamHome, "storages"), { recursive: true });
    writeFileSync(join(p.teamHome, "storages", "workspace.json"), JSON.stringify({ tables: { workspaces: { tw: { path: join(p.teamHome, "bot", "workspace"), sessionIds: ["team-chat"] } } } }));
    session(p.teamHome, join(p.teamHome, "bot", "workspace"), "team-chat");
    assert.equal(await botMode(p.teamHome), "skip");

    const summary = await stageImport({ sourceHome: p.home, targetHome: p.teamHome, sourceOrgId: "org_home", targetOrgId: "org_team", parts: ["bot", "sessions"], im: "move" });
    assert.equal(summary.botMode, "skip");
    assert.equal(summary.im, "keep");
    const staged = join(`${p.teamHome}.restore`, "home");
    for (const rel of ["bot", "integrations"]) assert.equal(existsSync(join(staged, rel)), false, rel);
    const plan = JSON.parse(readFileSync(join(`${p.teamHome}.restore`, "restore.json"), "utf8"));
    assert.deepEqual(plan.botIncoming, []);
    assert.deepEqual(Object.keys(plan.botRegistry.addWorkspaces), []);
    assert.deepEqual(Object.keys(plan.registry.addWorkspaces), ["w2"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("keeping IM bindings leaves the platform configuration out", async () => {
  const root = scratch();
  try {
    const p = personalHome(root);
    const summary = await stageImport({ sourceHome: p.home, targetHome: p.teamHome, sourceOrgId: "org_home", targetOrgId: "org_team", parts: ["bot"], im: "keep" });
    assert.equal(summary.im, "keep");
    const staged = join(`${p.teamHome}.restore`, "home");
    assert.equal(existsSync(join(staged, "integrations", "dsh-feishu")), false);
    assert.equal(existsSync(join(staged, "integrations", "dsh-im", "settings.json")), true);
    assert.equal(existsSync(join(staged, "skills")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the personal default project gets its own title, so it is not shown as the team's default", async () => {
  const root = scratch();
  try {
    const p = personalHome(root);
    const file = join(p.home, "storages", "workspace.json");
    const registry = JSON.parse(readFileSync(file, "utf8"));
    registry.tables.workspaces.w2.title = "default-workspace";
    writeFileSync(file, JSON.stringify(registry));
    await stageImport({ sourceHome: p.home, targetHome: p.teamHome, sourceOrgId: "org_home", targetOrgId: "org_team", parts: ["sessions"], defaultTitle: "Default workspace (personal)" });
    const plan = JSON.parse(readFileSync(join(`${p.teamHome}.restore`, "restore.json"), "utf8"));
    assert.equal(plan.registry.addWorkspaces.w2.title, "Default workspace (personal)");
    assert.equal(plan.registry.addWorkspaces.w2.path, p.docs);

    rmSync(`${p.teamHome}.restore`, { recursive: true, force: true });
    await stageImport({ sourceHome: p.home, targetHome: p.teamHome, sourceOrgId: "org_home", targetOrgId: "org_team", parts: ["sessions"], defaultTitle: "default-workspace" });
    const fallback = JSON.parse(readFileSync(join(`${p.teamHome}.restore`, "restore.json"), "utf8"));
    assert.equal(fallback.registry.addWorkspaces.w2.title, "默认工作区（个人）");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the knowledge base step is recorded back into qiao-import.json", async () => {
  const { markKbImport, lastImport } = await import(`${lib}/team-import.js`);
  const root = scratch();
  try {
    assert.deepEqual(await markKbImport(root, "done"), { ok: false });
    writeFileSync(join(root, "qiao-import.json"), JSON.stringify({ botMode: "add", kb: "pending" }));
    await assert.rejects(markKbImport(root, "whatever"), (e) => e.code === "invalid_state");
    assert.deepEqual(await markKbImport(root, "waiting_subscription"), { ok: true });
    assert.deepEqual(await lastImport(root), { botMode: "add", kb: "waiting_subscription" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Windows (外壳 layout.go)：迁移可能把 workspaces 留在 %APPDATA%\Qiao（改名失败时原地保留），accounts 在
// %LOCALAPPDATA%\Qiao。外壳给 QIAO_WORKSPACES_DIR / QIAO_ACCOUNT_DIR，另一头按它们找，不从 home 推。
test("homesFor follows the shell's folders when workspaces and accounts are apart", async () => {
  const roaming = join(scratch(), "Roaming", "Qiao");
  const local = join(scratch(), "Local", "Qiao");
  const me = { orgId: "org_home", accountId: "acc_me" };
  const mine = join(local, "accounts", "acc_me", "org_home");
  mkdirSync(mine, { recursive: true });
  const oldTeam = join(roaming, "workspaces", "org_team");
  mkdirSync(oldTeam, { recursive: true });
  const roots = { workspaces: join(roaming, "workspaces"), accountDir: join(local, "accounts", "acc_me") };
  // Without the roots the old team home in Roaming is not seen: a fresh one would be made next to mine.
  assert.deepEqual(await homesFor(mine, me, "org_home", "org_team"), { sourceHome: mine, targetHome: join(local, "accounts", "acc_me", "org_team") });
  assert.deepEqual(await homesFor(mine, me, "org_home", "org_team", roots), { sourceHome: mine, targetHome: oldTeam });
  assert.equal(readFileSync(join(oldTeam, HOME_OWNER_FILE), "utf8").trim(), "acc_me");
  // Another account's dir is never used for this one.
  const other = { workspaces: roots.workspaces, accountDir: join(local, "accounts", "acc_other") };
  assert.deepEqual(await homesFor(mine, me, "org_home", "org_new", other), { sourceHome: mine, targetHome: join(local, "accounts", "acc_me", "org_new") });
  assert.deepEqual(await importPair(mine, me, "org_home", "org_new", roots), { sourceHome: mine, targetHome: join(local, "accounts", "acc_me", "org_new") });
});
