// 「无痕项目」（用户 12-17）：dsh-qiao-workspaces 记哪些项目是无痕的（lib/incognito.js），建项目时打开，
// 「删除项目和会话」连会话一起永久删掉、文件夹可以移到废纸篓。
//
//   node --test scripts/workspaces/incognito.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canTrash, createIncognitoStore, inside, INCOGNITO_FILE, moveToTrash, trashBlocker } from "../../internal/app/plugins/dsh-qiao-workspaces/lib/incognito.js";

function tmp(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "qiao-incog-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("store: kept across restarts; projectOf takes the innermost project; same folder replaces the old entry", (t) => {
  const home = tmp(t);
  const store = createIncognitoStore({ home, sep: "/", platform: "darwin" });
  store.add("w1", "/p/ghost", 100);
  store.add("w2", "/p/ghost/inner", 200);
  assert.equal(store.projectOf("/p/ghost"), "w1");
  assert.equal(store.projectOf("/p/ghost/src/a"), "w1");
  assert.equal(store.projectOf("/p/ghost/inner/x"), "w2");
  assert.equal(store.projectOf("/p/ghostly"), undefined);
  assert.equal(store.projectOf(undefined), undefined);
  const again = createIncognitoStore({ home, sep: "/", platform: "darwin" });
  assert.deepEqual(again.ids().sort(), ["w1", "w2"]);
  assert.deepEqual(again.entry("w1"), { path: "/p/ghost", createdAt: 100 });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(home, INCOGNITO_FILE), "utf8")).projects).sort(), ["w1", "w2"]);
  // 同一个文件夹又建成无痕项目（老项目被 dsh 的「删除项目」移走了）：老记录换掉。
  again.add("w3", "/p/ghost", 300);
  assert.deepEqual(again.ids().sort(), ["w2", "w3"]);
  // 同一个文件夹建成普通项目：老的无痕记录不再算数。
  again.forgetPath("/p/ghost");
  assert.deepEqual(again.ids(), ["w2"]);
  again.remove("w2");
  assert.deepEqual(createIncognitoStore({ home }).ids(), []);
});

test("store: Windows paths compare without case", () => {
  const store = createIncognitoStore({ sep: "\\", platform: "win32" });
  store.add("w", "C:\\Users\\a\\Ghost");
  assert.equal(store.projectOf("c:\\users\\A\\ghost\\src"), "w");
  assert.equal(store.projectOf("C:\\Users\\a\\Ghosts"), undefined);
  assert.equal(inside("/a/B", "/a/b", { sep: "/", platform: "darwin" }), false);
});

test("trash guard: never the home folder or above, system folders, Qiao's data, a folder holding another project, a drive root, a network path", () => {
  const opts = { home: "/Users/a", dataHome: "/Users/a/Library/Application Support/Qiao/ws/x", others: ["/Users/a/work/other", "/Volumes/X/linked"], sep: "/", platform: "darwin" };
  assert.equal(trashBlocker("/Users/a/work/ghost", opts), null);
  assert.equal(trashBlocker("/Users/a/work/other/ghost", opts), null, "inside another project is fine: only this folder goes");
  assert.equal(trashBlocker("/", opts), "root");
  assert.equal(trashBlocker("relative/x", opts), "relative");
  assert.equal(trashBlocker("/Users/a", opts), "home");
  assert.equal(trashBlocker("/Users", opts), "home");
  assert.equal(trashBlocker("/Users/a/Documents", opts), "system");
  assert.equal(trashBlocker("/Users/a/Desktop", opts), "system");
  assert.equal(trashBlocker("/Users/a/Desktop/ghost", opts), null);
  assert.equal(trashBlocker("/Users/a/Library/Application Support/Qiao", opts), "data");
  assert.equal(trashBlocker("/Users/a/Library/Application Support/Qiao/ws/x/default-workspace", opts), "data");
  assert.equal(trashBlocker("/Users/a/work", opts), "other");
  assert.equal(trashBlocker("/Volumes/X", opts), "other");
  const win = { home: "C:\\Users\\a", sep: "\\", platform: "win32", others: [] };
  assert.equal(trashBlocker("C:\\", win), "root");
  assert.equal(trashBlocker("\\\\server\\share\\ghost", win), "network");
  assert.equal(trashBlocker("c:\\users\\A", win), "home");
  assert.equal(trashBlocker("C:\\Users\\a\\Downloads", win), "system");
  assert.equal(trashBlocker("D:\\ghost", win), null);
  assert.equal(canTrash("darwin"), true);
  assert.equal(canTrash("win32"), true);
  assert.equal(canTrash("linux"), false);
});

test("moveToTrash: macOS through NSFileManager (path as an argument), Windows through SHFileOperation (path in the environment)", async (t) => {
  const gone = join(tmp(t), "already-moved");
  const calls = [];
  const run = async (file, args, options) => calls.push({ file, args, options });
  await moveToTrash(gone, { platform: "darwin", run });
  assert.equal(calls[0].file, "/usr/bin/osascript");
  assert.deepEqual(calls[0].args.slice(0, 3), ["-l", "JavaScript", "-e"]);
  assert.match(calls[0].args[3], /trashItemAtURLResultingItemURLError/);
  assert.equal(calls[0].args[4], gone);
  await moveToTrash(gone, { platform: "win32", run });
  assert.match(calls[1].file, /powershell\.exe$/);
  const script = Buffer.from(calls[1].args.at(-1), "base64").toString("utf16le");
  assert.match(script, /SHFileOperation/);
  assert.match(script, /0x0040/, "FOF_ALLOWUNDO: into the Recycle Bin");
  assert.match(script, /0x4000/, "FOF_WANTNUKEWARNING: ask before anything would be deleted for good");
  assert.match(script, /DriveType\]::Fixed/, "removable and network drives have no Recycle Bin: refused");
  assert.ok(!script.includes(gone), "the path is not spliced into the script");
  assert.equal(calls[1].options.env.QIAO_TRASH_PATH, gone);
  await assert.rejects(moveToTrash(gone, { platform: "linux", run }));
  // 命令说成功了、文件夹却还在：算失败。
  const still = tmp(t);
  await assert.rejects(moveToTrash(still, { platform: "darwin", run }), /still there/);
});

// ── 服务端：建项目、删除预览、删除项目和会话 ────────────────────────────────

async function boot(t, { sessions = [], running = [], unknown = [], failDelete = [], sessionsService = true, marked = [], listFails = false } = {}) {
  const home = tmp(t);
  const savedHome = process.env.DSH_HOME;
  process.env.DSH_HOME = join(home, "dsh");
  mkdirSync(process.env.DSH_HOME);
  t.after(() => {
    if (savedHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = savedHome;
  });
  let workspaces = [];
  let next = 1;
  const archived = [];
  const deletedWorkspaces = [];
  const removedSessions = [];
  const forgotten = [];
  const trashed = [];
  const registry = {
    list: () => workspaces,
    resolveByPath: async (path) => workspaces.find((w) => w.path === realpathSync(path)),
    create: async (path, title) => {
      const workspace = { id: `w${next++}`, path, title, sessionIds: [] };
      workspaces.push(workspace);
      return workspace;
    },
    archiveSession: async (id, options) => {
      archived.push([id, options]);
      if (unknown.includes(id)) throw Object.assign(new Error("unknown"), { name: "WorkspaceUnknownSessionError" });
    },
  };
  const controller = {
    delete: async ({ workspaceId }) => {
      deletedWorkspaces.push(workspaceId);
      workspaces = workspaces.filter((w) => w.id !== workspaceId);
    },
    rename: async () => {},
  };
  const persistence = {
    list: async () => {
      if (listFails) throw new Error("EIO");
      return sessions;
    },
  };
  const routes = {};
  const ctx = {
    workspaceRegistry: registry,
    workspaceController: controller,
    connection: { fetch: { register: ({ fetch }) => { routes.fetch = fetch; return () => {}; } } },
    effect: (fn) => fn(),
    inject: () => {},
    get: (name) => (name === "sessionPersistence" ? persistence : undefined),
    waterfall: async (_name, { sessionId }) => (running.includes(sessionId) ? [{ kind: "turn" }] : []),
  };
  const SESSIONS = Symbol.for("qiao.sessions");
  const KB = Symbol.for("qiao.kb.scope");
  const saved = [globalThis[SESSIONS], globalThis[KB]];
  globalThis[SESSIONS] = sessionsService ? {
    delete: async (id) => {
      if (failDelete.includes(id)) throw new Error("boom");
      removedSessions.push(id);
      return { deleted: [id, `${id}-child`] };
    },
  } : undefined;
  globalThis[KB] = { forget: (ids) => forgotten.push(...ids), incognitoIds: () => new Set(marked) };
  t.after(() => {
    globalThis[SESSIONS] = saved[0];
    globalThis[KB] = saved[1];
  });
  const { apply } = await import(`../../internal/app/plugins/dsh-qiao-workspaces/index.js?t=${Date.now()}-${Math.random()}`);
  apply(ctx, {}, { moveToTrash: async (path) => trashed.push(path), platform: "darwin" });
  const call = async (method, payload) => {
    const response = await routes.fetch(new Request("http://qiao.local/api/qiao-workspaces", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ method, payload }),
    }));
    return response.json();
  };
  const service = globalThis[Symbol.for("qiao.workspaces")];
  return { home, call, service, archived, deletedWorkspaces, removedSessions, forgotten, trashed, workspaces: () => workspaces };
}

const header = (id, cwd, createdAt, extra = {}) => ({ header: { id, cwd, createdAt, ...extra }, createdAt });

test("create: the incognito switch marks the new project; its sessions' folders count as incognito, others do not", async (t) => {
  const host = await boot(t);
  const ghost = join(host.home, "ghost");
  const plain = join(host.home, "plain");
  mkdirSync(ghost);
  mkdirSync(plain);
  const made = await host.call("create", { title: "无痕", paths: [ghost], incognito: true });
  assert.deepEqual([made.ok, made.incognito], [true, true]);
  assert.equal((await host.call("create", { title: "普通", paths: [plain] })).incognito, undefined);
  assert.deepEqual((await host.call("incognito-list", {})).ids, ["w1"]);
  assert.equal(host.service.incognitoOf(ghost), true);
  assert.equal(host.service.incognitoOf(join(ghost, "src")), true);
  assert.equal(host.service.incognitoOf(plain), false);
  // 已经有的项目再「建」一次、要无痕（同名同文件夹，dsh 返回原来那个）：说清楚不行，不会悄悄当成普通项目。
  assert.deepEqual(await host.call("create", { title: "普通", paths: [plain], incognito: true }), { ok: false, code: "incognitoExisting" });
  assert.equal(host.service.incognitoOf(plain), false);
  // 主目录不能设成无痕项目（会把里面没归到别的项目的会话都当成无痕）。
  assert.deepEqual(await host.call("create", { title: "家", paths: [homedir()], incognito: true }), { ok: false, code: "incognitoFolder" });
});

/** 同确认框：先预览，再只删预览里的那些。 */
async function confirmDelete(host, payload = {}) {
  const preview = await host.call("delete-preview", { workspaceId: "w1" });
  return host.call("delete-incognito", { workspaceId: "w1", sessionIds: preview.sessionIds, ...payload });
}

test("nearest project wins: a normal project nested inside an incognito one is not incognito, and none of its sessions are deleted with it", async (t) => {
  const sessions = [];
  const BOT = Symbol.for("qiao.bot");
  const savedBot = globalThis[BOT];
  // 过去的段（botPast）不再是「当前」的 Bot 会话，但仍归 Bot：ownsSession 认它。
  globalThis[BOT] = { isBotSession: (id) => id === "bot1", ownsSession: (id) => id === "bot1" || id === "botPast" };
  t.after(() => {
    if (savedBot === undefined) delete globalThis[BOT];
    else globalThis[BOT] = savedBot;
  });
  const host = await boot(t, { sessions });
  const ghost = join(host.home, "work");
  const inner = join(ghost, "app");
  mkdirSync(inner, { recursive: true });
  await host.call("create", { title: "无痕", paths: [ghost], incognito: true });
  await host.call("create", { title: "里面的普通项目", paths: [inner] });
  assert.equal(host.service.incognitoOf(join(ghost, "notes")), true);
  assert.equal(host.service.incognitoOf(inner), false);
  assert.equal(host.service.incognitoOf(join(inner, "src")), false);
  const [p, n] = host.workspaces();
  const since = JSON.parse(readFileSync(join(process.env.DSH_HOME, INCOGNITO_FILE), "utf8")).projects.w1.createdAt;
  p.sessionIds.push("mine", "before");
  n.sessionIds.push("normal");
  sessions.push(
    header("mine", ghost, since + 1),
    // 收进无痕项目的旧会话（比如手机把文件夹里没归属的会话收编进来）：建于打开无痕之前，不删。
    header("before", ghost, since - 1),
    header("normal", inner, since + 2),
    header("innerLoose", join(inner, "x"), since + 3),
    header("bot1", ghost, since + 4),
    header("loose", join(ghost, "notes"), since + 5),
    header("botPast", ghost, since + 6),
  );
  const preview = await host.call("delete-preview", { workspaceId: "w1" });
  assert.deepEqual(preview.sessionIds.sort(), ["loose", "mine"]);
  const result = await confirmDelete(host);
  assert.equal(result.ok, true);
  assert.deepEqual(host.removedSessions.sort(), ["loose", "mine"]);
  assert.deepEqual(host.workspaces().map((w) => w.id), ["w2"], "the nested normal project stays");
});

test("store: an unreadable record file is kept aside before it is overwritten", (t) => {
  const home = tmp(t);
  writeFileSync(join(home, INCOGNITO_FILE), "{ not json");
  const store = createIncognitoStore({ home });
  assert.deepEqual(store.ids(), []);
  assert.ok(readdirSync(home).some((name) => name.startsWith(`${INCOGNITO_FILE}.bad-`)));
  store.add("w", "/p");
  assert.deepEqual(createIncognitoStore({ home }).ids(), ["w"]);
});

test("delete preview: the project's sessions plus ones created in its folder since it became incognito; running ones counted", async (t) => {
  const sessions = [];
  const host = await boot(t, { sessions, running: ["s1"] });
  const ghost = join(host.home, "ghost");
  mkdirSync(ghost);
  await host.call("create", { title: "无痕", paths: [ghost], incognito: true });
  const workspace = host.workspaces()[0];
  workspace.sessionIds.push("s1", "s2");
  const since = JSON.parse(readFileSync(join(process.env.DSH_HOME, INCOGNITO_FILE), "utf8")).projects.w1.createdAt;
  // 存储里：手机建的、没记进项目的新会话算；项目开无痕之前就在这个文件夹里的旧会话不算；子 Agent 会话不单独算
  // （dsh-qiao-sessions 删父会话时跟着删）；别的文件夹里的不算。
  sessions.push(
    header("phone", join(ghost, "sub"), since + 5),
    header("old", ghost, since - 1000),
    header("child", ghost, since + 9, { parentSession: "phone" }),
    header("elsewhere", host.home, since + 9),
  );
  const preview = await host.call("delete-preview", { workspaceId: "w1" });
  assert.deepEqual([preview.ok, preview.sessions, preview.running, preview.folder], [true, 3, 1, workspace.path]);
  assert.deepEqual(preview.sessionIds.sort(), ["phone", "s1", "s2"]);
  assert.equal(typeof preview.trash, "boolean");
  assert.deepEqual(await host.call("delete-preview", { workspaceId: "nope" }), { ok: false, code: "registered" });
});

test("delete: archive (stopping work), delete every session, then the project; kb records forgotten; folder to the trash only when asked", async (t) => {
  const host = await boot(t, { unknown: ["blank"] });
  const ghost = join(host.home, "ghost");
  mkdirSync(ghost);
  await host.call("create", { title: "无痕", paths: [ghost], incognito: true });
  host.workspaces()[0].sessionIds.push("s1", "s2", "blank");
  const result = await confirmDelete(host, { trash: true });
  assert.equal(result.ok, true);
  assert.deepEqual(host.archived.map(([id, options]) => [id, options.stopActivity]), [["s1", true], ["s2", true], ["blank", true]]);
  assert.deepEqual(host.removedSessions, ["s1", "s2"], "a blank session that was never stored has nothing to delete");
  assert.deepEqual(result.deleted.sort(), ["s1", "s1-child", "s2", "s2-child"]);
  assert.deepEqual(host.forgotten.sort(), ["s1", "s1", "s1-child", "s2", "s2", "s2-child"].sort());
  assert.deepEqual(host.deletedWorkspaces, ["w1"]);
  assert.deepEqual(host.trashed, [realpathSync(ghost)]);
  assert.equal(result.trashed, true);
  assert.deepEqual((await host.call("incognito-list", {})).ids, []);
  assert.equal(host.service.incognitoOf(ghost), false);
});

test("delete: the folder stays unless asked; a session that won't delete keeps the project for another try", async (t) => {
  const host = await boot(t, { failDelete: ["s2"] });
  const ghost = join(host.home, "ghost");
  mkdirSync(ghost);
  await host.call("create", { title: "无痕", paths: [ghost], incognito: true });
  host.workspaces()[0].sessionIds.push("s1", "s2");
  const partial = await confirmDelete(host);
  assert.deepEqual([partial.ok, partial.code], [false, "partial"]);
  assert.deepEqual(host.deletedWorkspaces, [], "the project stays");
  assert.deepEqual((await host.call("incognito-list", {})).ids, ["w1"]);
  assert.deepEqual(host.trashed, []);

  const kept = await boot(t);
  const ghost2 = join(kept.home, "ghost");
  mkdirSync(ghost2);
  await kept.call("create", { title: "无痕", paths: [ghost2], incognito: true });
  const done = await confirmDelete(kept);
  assert.deepEqual([done.ok, done.trashed], [true, false]);
  assert.deepEqual(kept.trashed, []);
});

test("delete: refused for a project that is not incognito, and when the session delete service is missing", async (t) => {
  const host = await boot(t, { sessionsService: false });
  const plain = join(host.home, "plain");
  mkdirSync(plain);
  await host.call("create", { title: "普通", paths: [plain] });
  assert.deepEqual(await host.call("delete-incognito", { workspaceId: "w1" }), { ok: false, code: "unavailable" });
  const other = await boot(t);
  const plain2 = join(other.home, "plain");
  mkdirSync(plain2);
  await other.call("create", { title: "普通", paths: [plain2] });
  assert.deepEqual(await other.call("delete-incognito", { workspaceId: "w1" }), { ok: false, code: "registered" });
  assert.deepEqual(other.deletedWorkspaces, []);
});

test("delete: only what the dialog showed; a session that appeared since keeps the project until confirmed again; no list deletes nothing", async (t) => {
  const bare = await boot(t);
  mkdirSync(join(bare.home, "ghost"));
  await bare.call("create", { title: "无痕", paths: [join(bare.home, "ghost")], incognito: true });
  assert.deepEqual(await bare.call("delete-incognito", { workspaceId: "w1" }), { ok: false, code: "invalid" });
  assert.deepEqual(bare.deletedWorkspaces, []);
  const sessions = [];
  const host = await boot(t, { sessions });
  const ghost = join(host.home, "ghost");
  mkdirSync(ghost);
  await host.call("create", { title: "无痕", paths: [ghost], incognito: true });
  host.workspaces()[0].sessionIds.push("s1");
  const preview = await host.call("delete-preview", { workspaceId: "w1" });
  host.workspaces()[0].sessionIds.push("late");
  const result = await host.call("delete-incognito", { workspaceId: "w1", sessionIds: preview.sessionIds });
  assert.deepEqual([result.ok, result.code], [false, "changed"]);
  assert.deepEqual(host.removedSessions, ["s1"], "the new one is not deleted unseen");
  assert.deepEqual(host.deletedWorkspaces, []);
  // 重新预览、再确认：这次删完。
  const again = await host.call("delete-preview", { workspaceId: "w1" });
  assert.deepEqual(again.sessionIds, ["s1", "late"]);
  assert.equal((await host.call("delete-incognito", { workspaceId: "w1", sessionIds: again.sessionIds })).ok, true);
  assert.deepEqual(host.deletedWorkspaces, ["w1"]);
});

test("delete: an old session adopted into the project stays unless it was used there (marked incognito); unreadable storage deletes nothing", async (t) => {
  const sessions = [];
  const host = await boot(t, { sessions, marked: ["oldUsed"] });
  const ghost = join(host.home, "ghost");
  mkdirSync(ghost);
  await host.call("create", { title: "无痕", paths: [ghost], incognito: true });
  const since = JSON.parse(readFileSync(join(process.env.DSH_HOME, INCOGNITO_FILE), "utf8")).projects.w1.createdAt;
  host.workspaces()[0].sessionIds.push("oldIdle", "oldUsed");
  sessions.push(header("oldIdle", ghost, since - 5), header("oldUsed", ghost, since - 4));
  assert.deepEqual((await host.call("delete-preview", { workspaceId: "w1" })).sessionIds, ["oldUsed"]);

  const broken = await boot(t, { listFails: true });
  const ghost2 = join(broken.home, "ghost");
  mkdirSync(ghost2);
  await broken.call("create", { title: "无痕", paths: [ghost2], incognito: true });
  broken.workspaces()[0].sessionIds.push("s1");
  assert.deepEqual(await broken.call("delete-preview", { workspaceId: "w1" }), { ok: false, code: "list" });
  assert.deepEqual(await broken.call("delete-incognito", { workspaceId: "w1", sessionIds: ["s1"] }), { ok: false, code: "list" });
  assert.deepEqual([broken.archived, broken.removedSessions, broken.deletedWorkspaces], [[], [], []]);
});

test("store: a write that fails leaves the records as they were", (t) => {
  const home = tmp(t);
  const store = createIncognitoStore({ home });
  store.add("a", "/a");
  rmSync(home, { recursive: true, force: true });
  writeFileSync(home, "now a file, so the record can't be written");
  t.after(() => rmSync(home, { force: true }));
  assert.throws(() => store.add("b", "/b"));
  assert.deepEqual(store.ids(), ["a"]);
  assert.throws(() => store.remove("a"));
  assert.deepEqual(store.ids(), ["a"]);
});

test("create: a folder holding Qiao's data can't be an incognito project", async (t) => {
  const host = await boot(t);
  assert.deepEqual(await host.call("create", { title: "数据上级", paths: [host.home], incognito: true }), { ok: false, code: "incognitoFolder" });
  assert.deepEqual(host.workspaces(), []);
});
