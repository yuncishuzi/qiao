// Unit tests for the dsh-qiao-backup plugin: the tar format both ends share,
// what stays out of a backup, path rewriting, and a whole round trip from one
// computer's layout to another's (different user name), the way the shell then
// swaps the staged home in.
// Run with the runtime's Node: "$RT/node" --test scripts/backup/backup.test.mjs
import assert from "node:assert/strict";
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { constants, createGzip, zstdCompressSync } from "node:zlib";

const lib = "../../internal/app/plugins/dsh-qiao-backup/lib";
const { createTarWriter, readTar } = await import(`${lib}/tar.js`);
const { classify, backupInfo, modelKeyNames, partsOf, zstdFrames, zstdLogText, skipped, pathRewriter, projectKey, qiaoRoots, mapUnderHome, safeTarget, checkManifest, writeBackup, stageRestore, pendingRestore, cancelRestore, BackupError } = await import(`${lib}/backup.js`);
const { backupFileName, accountOf } = await import("../../internal/app/plugins/dsh-qiao-backup/index.js");

const scratch = () => mkdtempSync(join(tmpdir(), "qiao-backup-test-"));

async function collect(stream) {
  const parts = [];
  for await (const chunk of stream) parts.push(chunk);
  return Buffer.concat(parts);
}

test("tar round trip keeps long Chinese names, empty files, directories and sizes", async () => {
  const dir = scratch();
  try {
    const big = Buffer.alloc(70000, 7);
    writeFileSync(join(dir, "big.bin"), big);
    const out = new PassThrough();
    const done = collect(out);
    const tar = createTarWriter(out);
    const long = `home/${"很长的文件夹名字".repeat(12)}/周报 2026-11-01（终稿）.md`;
    await tar.directory("home/");
    await tar.buffer(long, Buffer.from("内容"));
    await tar.buffer("home/empty.txt", Buffer.alloc(0));
    await tar.file("home/big.bin", join(dir, "big.bin"), big.length);
    await tar.finish();
    out.end();
    const data = await done;
    const seen = [];
    await readTar([data.subarray(0, 1000), data.subarray(1000)], async (entry) => {
      seen.push([entry.name, entry.type, entry.size]);
      if (entry.type !== "file") return null;
      const sink = new PassThrough();
      collect(sink).then((body) => seen.push([`${entry.name}#body`, body.length, body.subarray(0, 6).toString()]));
      return sink;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(seen.filter((row) => !String(row[0]).endsWith("#body")), [["home/", "directory", 0], [long, "file", 6], ["home/empty.txt", "file", 0], ["home/big.bin", "file", 70000]]);
    assert.deepEqual(seen.find((row) => row[0] === `${long}#body`), [`${long}#body`, 6, "内容"]);
    assert.equal(seen.find((row) => row[0] === "home/big.bin#body")[1], 70000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a truncated tar is refused instead of restoring half", async () => {
  const out = new PassThrough();
  const done = collect(out);
  const tar = createTarWriter(out);
  await tar.buffer("home/a.txt", Buffer.alloc(2000, 1));
  await tar.finish();
  out.end();
  const data = await done;
  await assert.rejects(readTar([data.subarray(0, 1200)], async () => null), /ends in the middle/);
});

test("secrets, IM tokens, browser logins, logs, locks and caches stay out", () => {
  for (const rel of [".credentials.yaml", "bot/secrets.json", "bot/secrets.json.broken-1", "integrations/dsh-im/config.json", "bot/browser-profiles/b1/Cookies", "bot/logs/diagnostics.jsonl", "sessions/p/s/session.lock", "bot/state.lock", "bot/usage.sqlite-wal", "storages/session_projcache/sessions/s.json", "bot/inflight.json", "remote/identity.json", "remote/cache/dev_x/a.json", ".qiao-owner", "qiao-desktop/stage-times.jsonl", "qiao-desktop/stage-times.1.jsonl", "qiao-desktop/debug", "qiao-desktop/debug/service-2026-12-22.jsonl", "qiao-desktop/debug/service-text-2026-12-22.jsonl", "qiao-desktop/debug/service-shots/1-a.webp"]) {
    assert.equal(skipped(rel), true, rel);
  }
  for (const rel of ["bot/state.json", "bot/usage.sqlite", "sessions/p/s/session.v4.jsonl.zstd", "storages/workspace.json", "bot/memory/bots/b1/notes.md", "bot/workspace/报告.docx", "qiao-kb/session-1.json", "bot/workspace/package-lock.json"]) {
    assert.equal(skipped(rel), false, rel);
  }
  assert.equal(skipped("bot/workspace/报告.docx", { files: false }), true);
  // In a work folder only system litter stays out: the user's lock files and databases are theirs.
  assert.equal(skipped("bot/workspace/app/yarn.lock"), false);
  assert.equal(skipped("bot/workspace/data.db-wal"), false);
  assert.equal(skipped("bot/workspace/.DS_Store"), true);
  assert.equal(skipped("bot/workspace", { files: false }), false);
});

test("paths are rewritten whole segments only, longest first, JSON-escaped forms too", () => {
  const rewrite = pathRewriter([["/Users/bob/Library/Qiao/w/org_1", "/Users/ann/Library/Qiao/w/org_1"], ["/Users/bob", "/Users/ann"], ["C:\\Users\\bob", "C:\\Users\\ann"], ["/same", "/same"]]);
  assert.equal(rewrite('{"cwd":"/Users/bob/Library/Qiao/w/org_1/bot/workspace"}'), '{"cwd":"/Users/ann/Library/Qiao/w/org_1/bot/workspace"}');
  assert.equal(rewrite('"/Users/bob" "/Users/bobby/x" /Users/bob/Documents'), '"/Users/ann" "/Users/bobby/x" /Users/ann/Documents');
  assert.equal(rewrite('{"path":"C:\\\\Users\\\\bob\\\\Documents"}'), '{"path":"C:\\\\Users\\\\ann\\\\Documents"}');
  assert.equal(pathRewriter([["/a", "/a"]]), null);
});

test("projectKey names session folders the way dsh does", () => {
  assert.equal(projectKey("/Users/ann/Library/Application Support/Qiao/workspaces/org_1/bot/workspace"), "--Users-ann-Library-Application~0020Support-Qiao-workspaces-org_1-bot-workspace--");
  assert.equal(projectKey("/Users/ann/Documents/qiao/文稿"), "--Users-ann-Documents-qiao-~6587~7A3F--");
  assert.equal(projectKey("C:\\Users\\ann"), "--C-Users-ann--");
});

test("Qiao's own folders are the <Documents>/qiao/<org>/ parents; others are the user's", () => {
  assert.deepEqual(qiaoRoots(["/Users/ann/Documents/qiao/org_1/default-workspace", "/Users/ann/Documents/qiao/org_1/other", "/Users/ann/code/app", "/Users/ann/Documents/qiao/org_2/default-workspace"], "org_1"), ["/Users/ann/Documents/qiao/org_1"]);
  assert.deepEqual(qiaoRoots(["/Users/ann/Documents/qiao/acc_b/org_1/default-workspace", "/Users/ann/Documents/qiao/acc_b/org_2/default-workspace"], "org_1"), ["/Users/ann/Documents/qiao/acc_b/org_1"]);
  assert.equal(mapUnderHome("/Users/bob/Documents/qiao/org_1", "/Users/bob", "/Users/ann"), "/Users/ann/Documents/qiao/org_1");
  assert.equal(mapUnderHome("/Volumes/Data/x", "/Users/bob", "/Users/ann"), "/Volumes/Data/x");
});

test("names in a backup cannot leave the staging folder", () => {
  for (const name of ["../x", "home/../../x", "/etc/passwd", "home//x", "C:/x", "home\\..\\x"]) assert.equal(safeTarget("/tmp/stage", name), null, name);
  assert.equal(safeTarget("/tmp/stage", "home/a/b.txt"), "/tmp/stage/home/a/b.txt");
});

test("a backup must be Qiao's, this version, and this workspace", () => {
  const ok = { format: "qiao-backup", version: 1, orgId: "org_1" };
  assert.doesNotThrow(() => checkManifest(ok, "org_1"));
  assert.throws(() => checkManifest(null, "org_1"), (e) => e instanceof BackupError && e.code === "not_a_backup");
  assert.throws(() => checkManifest({ ...ok, version: 2 }, "org_1"), (e) => e.code === "unsupported_version");
  assert.throws(() => checkManifest({ ...ok, orgId: "org_2", workspace: "别的团队" }, "org_1"), (e) => e.code === "other_workspace" && e.status === 409 && e.details.workspace === "别的团队");
});

test("file names and the shell's account", () => {
  assert.equal(backupFileName("星辰/数字", new Date(2026, 10, 1, 9, 5)), "Qiao 备份-星辰-数字-20261101-0905.qiaobackup");
  assert.deepEqual(accountOf('{"orgId":"org_1","workspace":"星辰数字","accountId":"acc_1"}'), { orgId: "org_1", workspace: "星辰数字", accountId: "acc_1" });
  assert.deepEqual(accountOf('{"orgId":"org_1","workspace":"星辰数字","accountId":"../x"}'), { orgId: "org_1", workspace: "星辰数字", accountId: null });
  assert.deepEqual(accountOf("not json"), { orgId: null, workspace: null, accountId: null });
});

// One computer's layout: user bob, dsh home under his Library, a Qiao folder in Documents.
function oldComputer(root) {
  const user = join(root, "Users", "bob");
  const dsh = join(user, "Library", "Application Support", "Qiao", "workspaces", "org_1");
  const docs = join(user, "Documents", "qiao", "org_1", "default-workspace");
  const team = join(dsh, "bot", "workspace");
  for (const dir of [docs, team, join(dsh, "bot", "memory", "bots", "b1"), join(dsh, "integrations", "dsh-im"), join(dsh, "storages")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(docs, "方案.md"), "agent 写的");
  writeFileSync(join(team, "周报.md"), "bot 写的");
  writeFileSync(join(dsh, ".credentials.yaml"), "key: sk-secret");
  writeFileSync(join(dsh, "bot", "secrets.json"), JSON.stringify({ version: 1, secrets: [{ name: "GITHUB_TOKEN", value: "ghp_x", scope: "all" }] }));
  writeFileSync(join(dsh, "integrations", "dsh-im", "config.json"), '{"token":"wx"}');
  writeFileSync(join(dsh, "bot", "memory", "bots", "b1", "notes.md"), "- 用户喜欢简短");
  writeFileSync(join(dsh, "bot", "state.json"), JSON.stringify({ version: 1, workspaceId: "w1", bots: [{ id: "b1", name: "阿岚" }] }));
  // A Bot that works in the user's own project folder: its chat is listed there, and ds-bot hides it in Agent mode.
  writeFileSync(join(dsh, "bot", "qiao-ui.json"), JSON.stringify({ hide: { workspaceId: "w1", sessionIds: ["session-bot-in-app"] } }));
  writeFileSync(join(dsh, "storages", "workspace.json"), JSON.stringify({ global: { workspaceIds: ["w1", "w2", "w3"], archivedSessionIds: ["session-agent"], pinnedSessionIds: [] }, tables: { workspaces: { w1: { path: team, sessionIds: ["session-bot"] }, w2: { path: docs, sessionIds: ["session-agent"] }, w3: { path: join(user, "code", "app"), sessionIds: ["session-bot-in-app", "session-app"] } } } }));
  mkdirSync(join(dsh, "qiao-kb"), { recursive: true });
  writeFileSync(join(dsh, "qiao-kb", "session-bot.json"), "{}");
  writeFileSync(join(dsh, "qiao-kb", "session-agent.json"), "{}");
  writeFileSync(join(dsh, "qiao-model.json"), "{}");
  const session = (cwd, id, parentSession) => {
    const dir = join(dsh, "sessions", projectKey(cwd), id);
    mkdirSync(dir, { recursive: true });
    // As dsh writes it: one checksummed frame for the header, one per event batch, and a torn last batch.
    const frame = (text) => zstdCompressSync(Buffer.from(text), { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
    const header = frame(`${JSON.stringify({ type: "session", version: 4, id, cwd, ...(parentSession ? { parentSession } : {}) })}\n`);
    const first = frame(`${JSON.stringify({ type: "user/message", text: `看看 ${cwd}/周报.md` })}\n`);
    const second = frame(`${JSON.stringify({ type: "assistant/message", text: "好的" })}\n${JSON.stringify({ type: "turn/end" })}\n`);
    const torn = frame(`${JSON.stringify({ type: "user/message", text: "写到一半" })}\n`).subarray(0, 12);
    writeFileSync(join(dir, "session.v4.jsonl.zstd"), Buffer.concat([header, first, second, torn]));
    writeFileSync(join(dir, "session.lock"), "");
  };
  session(team, "session-bot");
  session(docs, "session-agent");
  session(docs, "session-agent-sub", "session-agent");
  session(join(user, "code", "app"), "session-bot-in-app");
  session(join(user, "code", "app"), "session-app");
  return { user, dsh, docs, team };
}

test("a backup from bob's computer restores onto ann's: paths, session folders and Qiao's files follow", async () => {
  const root = scratch();
  const savedHome = process.env.HOME;
  try {
    const old = oldComputer(join(root, "old"));
    const file = join(root, "team.qiaobackup");
    process.env.HOME = old.user;
    const gzip = createGzip();
    const written = new Promise((resolve, reject) => gzip.pipe(createWriteStream(file)).on("finish", resolve).on("error", reject));
    const manifest = await writeBackup(gzip, { home: old.dsh, orgId: "org_1", workspace: "星辰数字", files: true });
    gzip.end();
    await written;
    assert.deepEqual(manifest.secrets, ["GITHUB_TOKEN"]);
    assert.deepEqual(manifest.files.map((entry) => entry.path), [join(old.user, "Documents", "qiao", "org_1")]);

    // Ann's computer: another user name, an existing team that will be archived by the shell.
    const ann = join(root, "new", "Users", "ann");
    const newDsh = join(ann, "Library", "Application Support", "Qiao", "workspaces", "org_1");
    mkdirSync(newDsh, { recursive: true });
    process.env.HOME = ann;
    await assert.rejects(stageRestore(createReadStream(file), { home: newDsh, orgId: "org_2" }), (e) => e.code === "other_workspace");
    assert.equal(existsSync(`${newDsh}.restore`), false);
    const summary = await stageRestore(createReadStream(file), { home: newDsh, orgId: "org_1" });
    assert.deepEqual(summary.secrets, ["GITHUB_TOKEN"]);
    assert.deepEqual(summary.missingFolders, [join(ann, "code", "app")]);
    assert.equal(summary.workspace, "星辰数字");

    const staged = join(`${newDsh}.restore`, "home");
    const plan = JSON.parse(readFileSync(join(`${newDsh}.restore`, "restore.json"), "utf8"));
    assert.deepEqual(plan.moves, [{ from: join("files", "0"), to: join(ann, "Documents", "qiao", "org_1") }]);
    assert.equal(readFileSync(join(`${newDsh}.restore`, "files", "0", "default-workspace", "方案.md"), "utf8"), "agent 写的");
    // Left out.
    for (const rel of [".credentials.yaml", "bot/secrets.json", "integrations"]) assert.equal(existsSync(join(staged, rel)), false, rel);
    // Kept, with the team folder's files.
    assert.equal(readFileSync(join(staged, "bot", "workspace", "周报.md"), "utf8"), "bot 写的");
    assert.equal(readFileSync(join(staged, "bot", "memory", "bots", "b1", "notes.md"), "utf8"), "- 用户喜欢简短");
    // Paths now point at ann's computer.
    const registry = JSON.parse(readFileSync(join(staged, "storages", "workspace.json"), "utf8"));
    assert.deepEqual(Object.values(registry.tables.workspaces).map((w) => w.path), [join(newDsh, "bot", "workspace"), join(ann, "Documents", "qiao", "org_1", "default-workspace"), join(ann, "code", "app")]);
    // Session folders are under the new project keys; the logs' cwd and text follow; locks are gone.
    const teamKey = projectKey(join(newDsh, "bot", "workspace"));
    const agentKey = projectKey(join(ann, "Documents", "qiao", "org_1", "default-workspace"));
    assert.deepEqual(readdirSync(join(staged, "sessions")).sort(), [agentKey, teamKey, projectKey(join(ann, "code", "app"))].sort());
    const raw = readFileSync(join(staged, "sessions", teamKey, "session-bot", "session.v4.jsonl.zstd"));
    const log = zstdLogText(raw);
    // Every frame is kept (header, two batches) with the torn tail as it was; nothing is lost to a one-frame decode.
    const scan = zstdFrames(raw);
    assert.equal(scan.frames.length, 3);
    assert.equal(raw.length - scan.tornStart, 12);
    assert.deepEqual(log.split("\n").filter(Boolean).map((line) => JSON.parse(line).type), ["session", "user/message", "assistant/message", "turn/end"]);
    assert.equal(JSON.parse(log.split("\n")[0]).cwd, join(newDsh, "bot", "workspace"));
    assert.match(log, new RegExp(`看看 ${join(newDsh, "bot", "workspace").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/周报.md`));
    assert.doesNotMatch(log, /Users\/bob/);
    assert.equal(existsSync(join(staged, "sessions", teamKey, "session-bot", "session.lock")), false);

    assert.equal((await pendingRestore(newDsh)).workspace, "星辰数字");
    await cancelRestore(newDsh);
    assert.equal(await pendingRestore(newDsh), null);
  } finally {
    process.env.HOME = savedHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("without work files the team folder's files stay out and nothing is moved", async () => {
  const root = scratch();
  const savedHome = process.env.HOME;
  try {
    const old = oldComputer(join(root, "old"));
    process.env.HOME = old.user;
    const file = join(root, "b.qiaobackup");
    const gzip = createGzip();
    const written = new Promise((resolve) => gzip.pipe(createWriteStream(file)).on("finish", resolve));
    const manifest = await writeBackup(gzip, { home: old.dsh, orgId: "org_1", files: false });
    gzip.end();
    await written;
    assert.deepEqual(manifest.files, []);
    // Same user on the new computer: nothing to rewrite.
    const summary = await stageRestore(createReadStream(file), { home: old.dsh, orgId: "org_1" });
    assert.equal(summary.includesFiles, false);
    const staged = join(`${old.dsh}.restore`, "home");
    assert.equal(existsSync(join(staged, "bot", "workspace", "周报.md")), false);
    assert.equal(existsSync(join(staged, "bot", "workspace")), true);
    assert.deepEqual(JSON.parse(readFileSync(join(`${old.dsh}.restore`, "restore.json"), "utf8")).moves, []);
  } finally {
    process.env.HOME = savedHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("an open SQLite database in WAL mode is backed up with its latest rows", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const root = scratch();
  const savedHome = process.env.HOME;
  let db;
  try {
    const old = oldComputer(join(root, "old"));
    process.env.HOME = old.user;
    db = new DatabaseSync(join(old.dsh, "bot", "usage.sqlite"));
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1), (2), (3);");
    assert.equal(existsSync(join(old.dsh, "bot", "usage.sqlite-wal")), true);
    const file = join(root, "s.qiaobackup");
    const gzip = createGzip();
    const written = new Promise((resolve) => gzip.pipe(createWriteStream(file)).on("finish", resolve));
    await writeBackup(gzip, { home: old.dsh, orgId: "org_1", files: false });
    gzip.end();
    await written;
    const target = join(root, "restored");
    await stageRestore(createReadStream(file), { home: target, orgId: "org_1" });
    const copy = new DatabaseSync(join(`${target}.restore`, "home", "bot", "usage.sqlite"), { readOnly: true });
    assert.equal(copy.prepare("SELECT count(*) AS n FROM t").get().n, 3);
    copy.close();
    assert.equal(existsSync(join(`${target}.restore`, "home", "bot", "usage.sqlite-wal")), false);
  } finally {
    db?.close();
    process.env.HOME = savedHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("a file that is not a backup is refused", async () => {
  const root = scratch();
  try {
    writeFileSync(join(root, "x.qiaobackup"), "hello");
    await assert.rejects(stageRestore(createReadStream(join(root, "x.qiaobackup")), { home: join(root, "h"), orgId: "org_1" }));
    assert.equal(existsSync(join(root, "h.restore")), false);
    assert.equal(existsSync(join(root, "h.restore.tmp")), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the settings page has every Chinese key in English, with the same placeholders", async () => {
  const { readFileSync: read } = await import("node:fs");
  let mod;
  globalThis.window = { __ModuleLoader__: { load: (m) => { mod = m; } } };
  new Function(read(new URL("../../internal/app/plugins/dsh-qiao-backup/client.js", import.meta.url), "utf8"))();
  const client = mod.factory((name) => (name === "react" ? {} : name === "react/jsx-runtime" ? { jsx() {}, jsxs() {} } : {}));
  const { DICTS, sizeText, errorText, backupSizes, stagedPartsKey } = client.__test;
  const info = { agent: { dataBytes: 10, filesBytes: 100 }, bot: { dataBytes: 20, filesBytes: 200 }, otherBytes: 5 };
  assert.deepEqual(backupSizes(info, { agent: true, bot: true }, true), { none: false, filesBytes: 300, totalBytes: 335 });
  assert.deepEqual(backupSizes(info, { agent: false, bot: true }, false), { none: false, filesBytes: 200, totalBytes: 20 });
  assert.equal(backupSizes(info, { agent: false, bot: false }, true).none, true);
  assert.equal(stagedPartsKey(["bot"]), "bot");
  assert.equal(stagedPartsKey(undefined), "both");
  assert.deepEqual(Object.keys(DICTS.en).sort(), Object.keys(DICTS.zh).sort());
  const names = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const [key, text] of Object.entries(DICTS.zh)) assert.deepEqual(names(DICTS.en[key]), names(text), key);
  assert.deepEqual(client.inject, ["locale", "slots"]);
  const t = (key, vars = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, name) => vars[name]);
  assert.equal(sizeText(t, 500), "不到 1 MB");
  assert.equal(sizeText(t, 5 * 1024 * 1024), "约 5 MB");
  assert.equal(sizeText(t, 3.25 * 1024 ** 3), "约 3.3 GB");
  assert.equal(errorText(t, { code: "other_workspace", workspace: "星辰数字" }), "这是商业版的备份，社区版不能恢复它。");
  assert.equal(errorText(t, { code: "weird", message: "boom" }), "没能完成：boom");
  delete globalThis.window;
});

test("sessions split into Agent and Bot: team workspace, ds-bot's hidden list, and subagents follow their root", async () => {
  const root = scratch();
  try {
    const old = oldComputer(root);
    const { teamId, sessions, workspaceParts } = await classify(old.dsh);
    assert.equal(teamId, "w1");
    assert.deepEqual(Object.fromEntries(sessions.map((s) => [s.id, s.part]).sort()), {
      "session-agent": "agent", "session-agent-sub": "agent", "session-app": "agent", "session-bot": "bot", "session-bot-in-app": "bot"
    });
    assert.deepEqual(workspaceParts, { w1: "bot", w2: "agent", w3: "agent" });
    const info = await backupInfo({ home: old.dsh, orgId: "org_1" });
    assert.equal(info.agent.sessions, 3);
    assert.equal(info.bot.sessions, 2);
    assert.ok(info.bot.dataBytes > 0 && info.agent.dataBytes > 0 && info.otherBytes > 0);
    assert.equal(info.bot.filesBytes, Buffer.byteLength("bot 写的"));
    assert.equal(info.agent.filesBytes, Buffer.byteLength("agent 写的"));
    assert.deepEqual(partsOf({}), { agent: true, bot: true });
    assert.deepEqual(partsOf({ parts: ["bot"] }), { agent: false, bot: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function backupTo(file, options) {
  const gzip = createGzip();
  const written = new Promise((resolve) => gzip.pipe(createWriteStream(file)).on("finish", resolve));
  const manifest = await writeBackup(gzip, { orgId: "org_1", ...options });
  gzip.end();
  await written;
  return manifest;
}

/** Names in a backup file. */
async function namesIn(file) {
  const { createGunzip } = await import("node:zlib");
  const names = [];
  await readTar(createReadStream(file).pipe(createGunzip()), async ({ name }) => {
    names.push(name);
    return null;
  });
  return names;
}

test("a Bot-only backup carries the team and its chats, not Agent sessions or shared settings", async () => {
  const root = scratch();
  const savedHome = process.env.HOME;
  try {
    const old = oldComputer(join(root, "old"));
    process.env.HOME = old.user;
    const file = join(root, "bot.qiaobackup");
    const manifest = await backupTo(file, { home: old.dsh, files: true, parts: { agent: false, bot: true } });
    assert.deepEqual(manifest.parts, ["bot"]);
    assert.equal(manifest.teamWorkspaceId, "w1");
    assert.deepEqual(manifest.files, []);
    const names = await namesIn(file);
    const has = (fragment) => names.some((name) => name.includes(fragment));
    assert.ok(has("home/bot/state.json") && has("home/bot/workspace/周报.md") && has("/session-bot/") && has("/session-bot-in-app/") && has("home/qiao-kb/session-bot.json") && has("home/storages/workspace.json"));
    assert.ok(!has("/session-agent/") && !has("/session-app/") && !has("session-agent-sub") && !has("qiao-kb/session-agent.json") && !has("qiao-model.json") && !names.some((name) => name.startsWith("files/")));
  } finally {
    process.env.HOME = savedHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("restoring a Bot-only backup plans to swap only the Bot part on the new computer", async () => {
  const root = scratch();
  const savedHome = process.env.HOME;
  try {
    const old = oldComputer(join(root, "old"));
    process.env.HOME = old.user;
    const file = join(root, "bot.qiaobackup");
    await backupTo(file, { home: old.dsh, files: true, parts: { agent: false, bot: true } });
    // Ann's computer already has her own team and Agent sessions.
    const ann = oldComputer(join(root, "new"));
    process.env.HOME = ann.user;
    const summary = await stageRestore(createReadStream(file), { home: ann.dsh, orgId: "org_1" });
    assert.deepEqual(summary.parts, ["bot"]);
    // Ann already has that secret on this computer, and IM bindings: nothing to enter again.
    assert.deepEqual(summary.secrets, []);
    assert.equal(summary.imKept, true);
    const plan = JSON.parse(readFileSync(join(`${ann.dsh}.restore`, "restore.json"), "utf8"));
    assert.equal(plan.mode, "merge");
    const keyOf = (cwd) => `sessions/${projectKey(cwd)}`;
    assert.deepEqual([...plan.incoming].sort(), ["bot", `${keyOf(ann.team)}/session-bot`, `${keyOf(join(ann.user, "code", "app"))}/session-bot-in-app`, "qiao-kb/session-bot.json"].sort());
    assert.deepEqual([...plan.replace].sort(), ["bot", `${keyOf(ann.team)}/session-bot`, `${keyOf(join(ann.user, "code", "app"))}/session-bot-in-app`, "qiao-kb/session-bot.json"].sort());
    assert.deepEqual(plan.registry.removeWorkspaceIds, ["w1"]);
    assert.deepEqual([...plan.registry.removeSessionIds].sort(), ["session-bot", "session-bot-in-app"]);
    // The team workspace comes whole; the user's project folder only brings the Bot's chat in it.
    assert.deepEqual(Object.keys(plan.registry.addWorkspaces).sort(), ["w1", "w3"]);
    assert.deepEqual(plan.registry.addWorkspaces.w3.sessionIds, ["session-bot-in-app"]);
    assert.equal(plan.registry.addWorkspaces.w1.path, ann.team);
    assert.deepEqual(plan.registry.archivedSessionIds, []);
    assert.deepEqual(plan.moves, []);
    const pending = await pendingRestore(ann.dsh);
    assert.equal(pending.incoming, undefined);
    assert.equal(pending.mode, "merge");
  } finally {
    process.env.HOME = savedHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("an Agent-only backup brings Agent sessions and Qiao's Agent folder, and leaves the team alone", async () => {
  const root = scratch();
  const savedHome = process.env.HOME;
  try {
    const old = oldComputer(join(root, "old"));
    process.env.HOME = old.user;
    const file = join(root, "agent.qiaobackup");
    const manifest = await backupTo(file, { home: old.dsh, files: true, parts: { agent: true, bot: false } });
    assert.deepEqual(manifest.secrets, []);
    assert.equal(manifest.files.length, 1);
    const names = await namesIn(file);
    assert.ok(!names.some((name) => name.startsWith("home/bot/") || name.includes("session-bot")));
    assert.ok(names.some((name) => name.includes("/session-agent-sub/")));
    const ann = oldComputer(join(root, "new"));
    process.env.HOME = ann.user;
    await stageRestore(createReadStream(file), { home: ann.dsh, orgId: "org_1" });
    const plan = JSON.parse(readFileSync(join(`${ann.dsh}.restore`, "restore.json"), "utf8"));
    assert.ok(!plan.replace.includes("bot") && !plan.incoming.includes("bot"));
    assert.deepEqual([...plan.registry.removeWorkspaceIds].sort(), ["w2", "w3"]);
    assert.deepEqual([...plan.registry.removeSessionIds].sort(), ["session-agent", "session-agent-sub", "session-app"]);
    assert.deepEqual(plan.registry.addWorkspaces.w3.sessionIds, ["session-app"]);
    assert.ok(!("w1" in plan.registry.addWorkspaces));
    assert.deepEqual(plan.registry.archivedSessionIds, ["session-agent"]);
    assert.equal(plan.moves.length, 1);
  } finally {
    process.env.HOME = savedHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test("the user's own workbenches and which model keys are missing travel with a whole backup", async () => {
  const root = scratch();
  try {
    const bench = (dir, id, text, extra = {}) => {
      mkdirSync(join(dir, "user", id), { recursive: true });
      writeFileSync(join(dir, "user", id, "workbench.json"), JSON.stringify({ id, label: id }));
      writeFileSync(join(dir, "user", id, "index.html"), text);
      for (const [name, value] of Object.entries(extra)) writeFileSync(join(dir, "user", id, name), value);
    };
    const oldHome = join(root, "a", "org_1"), newHome = join(root, "b", "org_1"), oldBench = join(root, "wa"), newBench = join(root, "wb");
    for (const dir of [join(oldHome, "bot"), newHome, join(oldBench, "user", "no-manifest"), join(oldBench, "packs", "cloud")]) mkdirSync(dir, { recursive: true });
    bench(oldBench, "mine", "我做的", { ".DS_Store": "x" });
    bench(oldBench, "todo", "一样的");
    bench(oldBench, "ledger", "改过的");
    writeFileSync(join(oldBench, "trusted.json"), "{}");
    bench(newBench, "todo", "一样的");
    bench(newBench, "ledger", "这台的");
    writeFileSync(join(oldHome, ".credentials.yaml"), "version: 1\nrecords:\n  a/b:\n    payload:\n      secret: s\nrefs:\n  DEEPSEEK_API_KEY:\n    value: sk-secret\n  MY_A_API_KEY: sk-other\n");
    assert.deepEqual(await modelKeyNames(oldHome), ["DEEPSEEK_API_KEY", "MY_A_API_KEY"]);
    assert.deepEqual(await modelKeyNames(newHome), []);
    const save = async (name, options = {}) => {
      const file = join(root, name);
      const gzip = createGzip();
      const written = new Promise((resolve, reject) => gzip.pipe(createWriteStream(file)).on("finish", resolve).on("error", reject));
      const manifest = await writeBackup(gzip, { home: oldHome, orgId: "org_1", workbenchDir: oldBench, ...options });
      gzip.end();
      await written;
      return { file, manifest };
    };
    const { file, manifest } = await save("whole");
    assert.deepEqual([...manifest.workbenches].sort(), ["ledger", "mine", "todo"]);
    assert.ok(!JSON.stringify(manifest).includes("sk-"), "names only");
    const summary = await stageRestore(createReadStream(file), { home: newHome, orgId: "org_1", workbenchDir: newBench });
    assert.equal(summary.modelKeysMissing, true);
    const plan = JSON.parse(readFileSync(join(`${newHome}.restore`, "restore.json"), "utf8"));
    assert.deepEqual(plan.moves.map((move) => move.to).sort(), [join(newBench, "user", "ledger"), join(newBench, "user", "mine")], "the same one stays as it is");
    const mine = plan.moves.find((move) => move.to.endsWith("mine"));
    assert.deepEqual(readdirSync(join(`${newHome}.restore`, mine.from)).sort(), ["index.html", "workbench.json"]);
    // The keys are on this computer already.
    writeFileSync(join(newHome, ".credentials.yaml"), "refs:\n  DEEPSEEK_API_KEY: a\n  MY_A_API_KEY: b\n");
    assert.equal((await stageRestore(createReadStream(file), { home: newHome, orgId: "org_1", workbenchDir: newBench })).modelKeysMissing, false);
    // Part of the data only: neither.
    const part = await save("part", { parts: { agent: false, bot: true } });
    assert.deepEqual([part.manifest.workbenches, part.manifest.modelKeys], [[], []]);
    const sizes = [await backupInfo({ home: oldHome, orgId: "org_1" }), await backupInfo({ home: oldHome, orgId: "org_1", workbenchDir: oldBench })];
    assert.ok(sizes[1].otherBytes > sizes[0].otherBytes);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
