// dsh-qiao-workspaces: a project's linked folders (lib/folders.js) and the grants that let its
// Sessions write them (lib/grants.js).
//
//   vendor/dsh/node --test scripts/workspaces/workspaces.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFolderStore, FILE, LEGACY_FILE, legacyFolders } from "../../internal/app/plugins/dsh-qiao-workspaces/lib/folders.js";
import { createGrants } from "../../internal/app/plugins/dsh-qiao-workspaces/lib/grants.js";

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), "qiao-ws-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("folders: carried over once from the multi-root plugin's store, then kept in Qiao's own file", (t) => {
  const home = tmp(t);
  const a = join(home, "a");
  const b = join(home, "b");
  mkdirSync(a);
  mkdirSync(b);
  mkdirSync(join(home, "storages"));
  writeFileSync(join(home, LEGACY_FILE), JSON.stringify({ unit: { name: "x", version: 1 }, tables: { roots: {
    "/p": { roots: [{ id: "1", path: a, recordedPath: a }, { id: "2", path: b }, { id: "3", path: "/p" }] },
    "/empty": { roots: [] },
  } } }));
  const store = createFolderStore({ home });
  assert.deepEqual(store.projects(), ["/p"]);
  assert.deepEqual(store.available("/p"), [a, b]);
  assert.deepEqual(JSON.parse(readFileSync(join(home, FILE), "utf8")).projects, { "/p": [a, b] });
  rmSync(b, { recursive: true });
  assert.deepEqual(store.list("/p"), [{ id: a, path: a, state: "available" }, { id: b, path: b, state: "missing" }]);
  assert.deepEqual(store.available("/p"), [a]);
  // Qiao's own file wins from then on; the legacy one is left as it was.
  store.remove("/p", a);
  assert.deepEqual(createFolderStore({ home }).list("/p").map((root) => root.path), [b]);
  assert.ok(readFileSync(join(home, LEGACY_FILE), "utf8").includes(a));
});

test("folders: legacyFolders tolerates junk", () => {
  assert.deepEqual(legacyFolders("{"), {});
  assert.deepEqual(legacyFolders("null"), {});
  assert.deepEqual(legacyFolders(JSON.stringify({ tables: { roots: { "/p": { roots: [{ path: 3 }, null, { path: "/q" }, { path: "/q" }] } } } })), { "/p": ["/q"] });
});

test("folders: projectOf finds the innermost project containing a path; add/remove notify", () => {
  const changes = [];
  const store = createFolderStore({ onChange: (primary) => changes.push(primary) });
  store.add("/w", "/x");
  store.add("/w/inner", "/y");
  store.add("/w", "/x");
  store.add("/w", "/w");
  assert.deepEqual(changes, ["/w", "/w/inner"]);
  assert.equal(store.projectOf("/w", "/"), "/w");
  assert.equal(store.projectOf("/w/src", "/"), "/w");
  assert.equal(store.projectOf("/w/inner/src", "/"), "/w/inner");
  assert.equal(store.projectOf("/wx", "/"), undefined);
  store.remove("/w", "/x");
  assert.deepEqual(store.projects(), ["/w/inner"]);
});

function fakePolicy(roots) {
  const grants = [];
  return {
    grants,
    policy: { resolve: ({ session }) => ({ workspaceRoot: roots.get(session) }) },
    grant: (policy, session, dir) => {
      const entry = { session, dir, live: true };
      grants.push(entry);
      return () => { entry.live = false; };
    },
    rootOf: (policy, session) => policy.resolve({ session }).workspaceRoot,
    live: () => grants.filter((entry) => entry.live).map(({ session, dir }) => `${session.id}:${dir}`).sort(),
  };
}

test("grants: a Session gets its project's linked folders, follows changes and cwd moves, and gives them back", (t) => {
  const home = tmp(t);
  const [x, y] = ["x", "y"].map((name) => join(home, name));
  mkdirSync(x);
  mkdirSync(y);
  let grants;
  const store = createFolderStore({ onChange: (primary) => grants?.projectChanged(primary) });
  store.add("/w", x);
  const s1 = { id: "s1" };
  const s2 = { id: "s2" };
  const roots = new Map([[s1, "/w"], [s2, "/elsewhere"]]);
  const fake = fakePolicy(roots);
  grants = createGrants({ store, policy: fake.policy, grant: fake.grant, rootOf: fake.rootOf, sep: "/" });
  const a1 = { session: s1 };
  const a2 = { session: s2 };
  grants.sync(a1);
  grants.sync(a2);
  assert.deepEqual(fake.live(), [`s1:${x}`]);
  grants.sync(a1);
  assert.equal(fake.grants.length, 1, "a second sync does not grant again");
  store.add("/w", y);
  assert.deepEqual(fake.live(), [`s1:${x}`, `s1:${y}`]);
  store.remove("/w", x);
  assert.deepEqual(fake.live(), [`s1:${y}`]);
  rmSync(y, { recursive: true });
  grants.sync(a1);
  assert.deepEqual(fake.live(), [], "a folder that is gone is not granted");
  mkdirSync(y);
  roots.set(s2, "/w/sub");
  grants.sync(a2);
  grants.sync(a1);
  assert.deepEqual(fake.live(), [`s1:${y}`, `s2:${y}`], "a Session that moved into the project gets its folders");
  grants.forget(a2);
  assert.deepEqual(fake.live(), [`s1:${y}`]);
  grants.dispose();
  assert.deepEqual(fake.live(), []);
});

test("grants: on Windows the command ACE is added per [sandbox root, folder], recorded, and taken back once unlinked", async (t) => {
  const home = tmp(t);
  const [x, y] = ["x", "y"].map((name) => join(home, name));
  mkdirSync(x);
  mkdirSync(y);
  let grants;
  const store = createFolderStore({ home, onChange: (primary) => grants?.projectChanged(primary) });
  store.add("/w", x);
  store.setWinGrants([["/old", y]]);
  const calls = [];
  const winGrant = async (root, dir, { revoke = false } = {}) => {
    if (dir === "/not-mine") throw new Error("Access is denied");
    calls.push(`${revoke ? "-" : "+"}${root}:${dir}`);
  };
  const s1 = { id: "s1" };
  const a1 = { session: s1 };
  const fake = fakePolicy(new Map([[s1, "/w"]]));
  const warnings = [];
  grants = createGrants({ store, policy: fake.policy, grant: fake.grant, rootOf: fake.rootOf, winGrant, sep: "/", warn: (m) => warnings.push(m) });
  await grants.start();
  assert.deepEqual(calls, [`-/old:${y}`], "a recorded ACE whose folder is no longer linked is taken back at start");
  grants.sync(a1);
  await grants.settled();
  assert.deepEqual(calls.slice(1), [`+/w:${x}`]);
  assert.deepEqual(store.winGrants(), [["/w", x]]);
  grants.sync(a1);
  await grants.settled();
  assert.equal(calls.length, 2, "an ACE already recorded is not added again");
  store.remove("/w", x);
  await grants.settled();
  assert.deepEqual(calls.slice(2), [`-/w:${x}`]);
  assert.deepEqual(store.winGrants(), []);
  assert.deepEqual(warnings, []);
  // A folder the ACE cannot go on: one warning, the file-tool grant stays.
  mkdirSync(join(home, "z"));
  const winFail = async () => { throw new Error("Access is denied"); };
  const fake2 = fakePolicy(new Map([[s1, "/w"]]));
  const store2 = createFolderStore({});
  store2.add("/w", join(home, "z"));
  const grants2 = createGrants({ store: store2, policy: fake2.policy, grant: fake2.grant, rootOf: fake2.rootOf, winGrant: winFail, sep: "/", warn: (m) => warnings.push(m) });
  grants2.sync(a1);
  await grants2.settled();
  grants2.sync(a1);
  await grants2.settled();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /commands cannot write .*z \(file tools still can\): Access is denied/);
  assert.deepEqual(fake2.live(), [`s1:${join(home, "z")}`]);
});

test("grants: no command ACE on a folder inside the sandbox root or holding it", async (t) => {
  const home = tmp(t);
  const root = join(home, "w");
  const inner = join(root, "inner");
  mkdirSync(inner, { recursive: true });
  const store = createFolderStore({});
  store.add(root, inner);
  store.add(root, home);
  const calls = [];
  const s1 = { id: "s1" };
  const fake = fakePolicy(new Map([[s1, root]]));
  const grants = createGrants({ store, policy: fake.policy, grant: fake.grant, rootOf: fake.rootOf, winGrant: async (r, d) => calls.push(d), sep: "/" });
  grants.sync({ session: s1 });
  await grants.settled();
  assert.deepEqual(calls, []);
});

test("instructions: each linked folder's AGENTS.md (or CLAUDE.md) and local file, rendered like dsh, within the budget", async (t) => {
  const { createInstructionReader } = await import("../../internal/app/plugins/dsh-qiao-workspaces/lib/instructions.js");
  const home = tmp(t);
  const [a, b, c] = ["a", "b", "c"].map((name) => join(home, name));
  for (const dir of [a, b, c]) mkdirSync(dir);
  writeFileSync(join(a, "AGENTS.md"), "Use tabs.\n");
  writeFileSync(join(a, "CLAUDE.md"), "never read: AGENTS.md comes first\n");
  writeFileSync(join(a, "AGENTS.local.md"), "Local note.\n");
  writeFileSync(join(b, "CLAUDE.md"), "B rules.\n");
  const render = createInstructionReader({ maxBytes: 60 });
  const text = render([a, b, c]);
  assert.match(text, /^The following instructions come from the project's linked folders/);
  assert.ok(text.includes(`Instructions from: ${join(a, "AGENTS.md")}\n\nUse tabs.`));
  assert.ok(text.includes(`Instructions from: ${join(a, "AGENTS.local.md")}\n\nLocal note.`));
  assert.ok(text.includes(`Instructions from: ${join(b, "CLAUDE.md")}\n\nB rules.`));
  assert.ok(!text.includes("never read"));
  assert.equal(render([c]), "");
  writeFileSync(join(c, "AGENTS.md"), "x".repeat(100));
  assert.match(render([a, b, c]), new RegExp(`Omitted to fit the byte budget .*${join(c, "AGENTS.md").replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`));
  // Changed on disk: the next render reads it again.
  writeFileSync(join(b, "CLAUDE.md"), "B rules, v2 with more.\n");
  assert.ok(render([b]).includes("B rules, v2 with more."));
});

test("files: @ search over linked folders, name matches first, files before folders, junk folders skipped", async (t) => {
  const { createFileSearch } = await import("../../internal/app/plugins/dsh-qiao-workspaces/lib/files.js");
  const home = tmp(t);
  const docs = join(home, "docs");
  mkdirSync(join(docs, "report", "old"), { recursive: true });
  mkdirSync(join(docs, "node_modules", "report"), { recursive: true });
  writeFileSync(join(docs, "report", "q4-report.md"), "");
  writeFileSync(join(docs, "report", "old", "summary.md"), "");
  writeFileSync(join(docs, "readme.md"), "");
  const search = createFileSearch();
  assert.deepEqual(await search([docs], ""), []);
  const hits = await search([docs], "report");
  assert.deepEqual(new Set(hits.map((hit) => hit.rel)), new Set(["report", "report/q4-report.md", "report/old", "report/old/summary.md"]));
  assert.equal(hits[0].rel, "report", "a name that starts with the query comes first");
  assert.equal(hits[0].kind, "directory");
  assert.ok(hits.some((hit) => hit.rel === "report/q4-report.md" && hit.path === join(docs, "report", "q4-report.md") && hit.folder === docs));
  assert.ok(!hits.some((hit) => hit.rel.includes("node_modules")));
  assert.deepEqual((await search([docs], "docs/readme")).map((hit) => hit.rel), ["readme.md"], "matches the folder name plus path too");
});

// ── 会话面板「目录」一节（client.js） ─────────────────────────────────────

test("session panel: dsh's 环境 row is shadowed and Qiao's 目录 section lists the working folder then the linked ones", async () => {
  const { readFileSync } = await import("node:fs");
  const CLIENT = new URL("../../internal/app/plugins/dsh-qiao-workspaces/client.js", import.meta.url);
  let state = { home: "/Users/a", folders: ["/Volumes/W/docs", "/Users/a/proj"] };
  const createElement = (type, props, ...children) => ({ type, props: { ...props, children: children.flat() } });
  const react = { createElement, Fragment: "Fragment", useEffect: () => {}, useId: () => "id", useState: () => [state, () => {}] };
  const primitives = { Tooltip: "Tooltip", IconFolderCloseRegular: "Icon" };
  const stubRequire = (name) => (name === "react" ? react : name === "@deepseek-ai/dsh-client-ui-primitives" ? primitives : { Icons: {} });
  let exported;
  new Function("window", readFileSync(CLIENT, "utf8"))({ __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } });
  const slots = [];
  const dict = {};
  const ctx = {
    effect: (fn) => { fn(); },
    locale: { register: (_ns, d) => Object.assign(dict, d.zh), bind: () => (key) => dict[key] ?? key },
    slots: { inject: (_name, fn) => fn(), register: (options, component) => slots.push({ options, component }) },
    inputTriggers: { registerSource: () => () => {} },
    remoteAccess: { whenAccess: () => {} },
    contextMenus: { register: () => () => {} },
    uiWorkspace: {},
  };
  globalThis.document ??= { createElement: () => ({ dataset: {}, remove() {} }), head: { append: () => {} } };
  exported.apply(ctx);
  const row = slots.find((s) => s.options.name === "conversation.session.panel.environment.row");
  assert.deepEqual([row.options.id, row.options.priority, row.component()], ["project", -1, null], "dsh's working-folder row is shadowed, so 环境 hides");
  const section = slots.find((s) => s.options.name === "conversation.session.panel.section");
  assert.equal(section.options.label(), "目录");
  const props = {
    ...section.options.inject(), t: (key) => dict[key], sessionId: "s1",
    useProjection: () => "/Users/a/proj", useSessions: () => undefined, useWorkspaces: () => undefined,
    useContextMenu: () => ({ getTriggerProps: (target) => ({ "data-target": target.value.path }) }),
    renderFactorySlot: (_name, { label }) => label,
  };
  const out = section.component(props);
  const rows = out.props.children.map((child) => child.type(child.props));
  const texts = rows.map((r) => JSON.stringify(r));
  assert.equal(rows.length, 2, "the working folder is not listed twice");
  assert.match(texts[0], /"data-target":"\/Users\/a\/proj"/);
  assert.match(texts[0], /工作目录\\n~\/proj/);
  assert.match(texts[1], /关联文件夹\\n\/Volumes\/W\/docs/);
  assert.match(texts[1], /"docs"/);
  assert.match(texts[1], /"\/Volumes\/W"/);
  state = { home: "/Users/a", folders: [] };
  assert.equal(section.component({ ...props, useProjection: () => undefined }), null, "no folder known yet: the section hides");
});
