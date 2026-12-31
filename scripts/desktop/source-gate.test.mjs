// 电脑操作进行中不翻宿主自己的实现（lib/source-gate.js）：按路径结构判断，工作区里的、别的插件不拦。
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

const PLUGIN = join(import.meta.dirname, "../../internal/app/plugins/dsh-qiao-desktop");
const { createSourceGate, normPath, searchesIn, shellPaths, SOURCE_REASON } = await import(join(PLUGIN, "lib/source-gate.js"));

const HOME = "/Users/u";
const DATA = `${HOME}/Library/Application Support/App`;
/** 假的文件系统：装好的这个插件和别的插件、运行时（和旧版本）、两份源码副本、用户自己的文件。 */
const FILES = [
  `${DATA}/plugins/dsh-qiao-desktop/lib/live.js`,
  `${DATA}/plugins/other-skill/skill/references/x.md`, `${DATA}/plugins/other-skill/scripts/run.sh`,
  `${DATA}/rt/node_modules/pkg/index.js`, `${DATA}/rt/package.json`, `${DATA}/rt/node/bin/node`,
  `${DATA}/rt.prev/package.json`,
  `${DATA}/workspaces/org/attachments/v1/objects/a.png`,
  `${DATA}/office/runtime/python/bin/python3`,
  "/Volumes/Work/src-a/internal/app/plugins/dsh-qiao-desktop/lib/live.js",
  "/Volumes/Work/src-b/internal/app/plugins/dsh-qiao-desktop/lib/live.js",
  "/Volumes/Work/notes/todo.md",
  `${HOME}/Documents/report.md`,
];
const fakeFs = (files) => ({
  exists: async (p) => files.some((f) => f === p || f.startsWith(p + "/")),
  list: async (d) => {
    const names = new Set(files.filter((f) => f.startsWith(d + "/")).map((f) => f.slice(d.length + 1).split("/")[0]));
    if (!names.size) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return [...names];
  },
});
const gate = createSourceGate({ pluginDir: `${DATA}/plugins/dsh-qiao-desktop`, execPath: `${DATA}/rt/node/bin/node`, home: HOME, fs: fakeFs(FILES) });

test("this plugin, the runtime and its old copies are off limits; searching from any folder above them is too", async () => {
  assert.equal(await gate("read", { file_path: `${DATA}/plugins/dsh-qiao-desktop/lib/live.js` }), SOURCE_REASON);
  assert.equal(await gate("read", { file_path: `${DATA}/rt/node_modules/pkg/index.js` }), SOURCE_REASON);
  assert.equal(await gate("glob", { pattern: `${DATA}/rt/**/*.js` }), SOURCE_REASON);
  assert.equal(await gate("grep", { pattern: "x", path: `${DATA}/rt.prev` }), SOURCE_REASON);
  // 搜索的起点在上层（家目录下面的那几层）：插件目录、应用支持目录、~/Library。
  for (const path of [`${DATA}/plugins`, DATA, `${HOME}/Library/Application Support`, `${HOME}/Library`])
    assert.equal(await gate("grep", { pattern: "回了不认的指令", path }), SOURCE_REASON, path);
  assert.equal(await gate("bash", { command: `ls "${DATA}"` }), SOURCE_REASON);
  assert.equal(await gate("bash", { command: `grep -r x ${DATA.replace(/ /g, "\\ ")}/plugins` }), SOURCE_REASON);
  assert.equal(await gate("bash", { command: "find ~/Library -name live.js" }), SOURCE_REASON);
  // 家目录本身、根目录起搜放行（用户让找自己的文件）。
  for (const command of ["find ~ -name report.pdf", "grep -r 报销 ~", "find / -name x.pdf"]) assert.equal(await gate("bash", { command }), null, command);
  assert.equal(await gate("grep", { pattern: "x", path: HOME }), null);
  assert.equal(await gate("glob", { pattern: "/**/*.pdf" }), null);
  // 引号里的整段（bash -c、python -c）再扫一遍；赋值的值展开家目录。
  assert.equal(await gate("bash", { command: `bash -c "grep -rl live '${DATA}'"` }), SOURCE_REASON);
  assert.equal(await gate("bash", { command: "D=$HOME/Library; find $D -name x" }), SOURCE_REASON);
});

test("other plugins (skill references, scripts) and the runtime's own node stay usable", async () => {
  assert.equal(await gate("read", { file_path: `${DATA}/plugins/other-skill/skill/references/x.md` }), null);
  assert.equal(await gate("bash", { command: `bash "${DATA}/plugins/other-skill/scripts/run.sh"` }), null);
  assert.equal(await gate("grep", { pattern: "x", path: `${DATA}/plugins/other-skill` }), null);
  assert.equal(await gate("bash", { command: `"${DATA}/rt/node/bin/node" /tmp/live.mjs` }), null);
});

test("source copies outside the workspace are off limits; the same files inside the workspace are not", async () => {
  assert.equal(await gate("grep", { pattern: "pixels", path: "/Volumes/Work/src-a", include: "*.go" }), SOURCE_REASON);
  assert.equal(await gate("read", { file_path: "/Volumes/Work/src-b/cmd/see/live.go" }), SOURCE_REASON);
  assert.equal(await gate("bash", { command: "cd /Volumes/Work && rg -l pixels src-a" }), SOURCE_REASON, "a folder holding source copies");
  assert.equal(await gate("read", { file_path: "/Volumes/Work/src-a/README.md" }, { workspace: "/Volumes/Work/src-a" }), null);
  assert.equal(await gate("grep", { pattern: "x", path: "/Volumes/Work/src-a/internal" }, { workspace: "/Volumes/Work/src-a" }), null);
});

test("the user's own files, attachments, temp files and bundled tools stay readable; grep's pattern is not a path", async () => {
  assert.equal(await gate("read", { file_path: `${HOME}/Documents/report.md` }), null);
  assert.equal(await gate("grep", { pattern: "x", path: `${HOME}/Documents` }), null);
  assert.equal(await gate("read", { file_path: "/Volumes/Work/notes/todo.md" }), null);
  assert.equal(await gate("read_image", { file_path: `${DATA}/workspaces/org/attachments/v1/objects/a.png` }), null);
  assert.equal(await gate("bash", { command: `PY="${DATA}/office/runtime/python/bin/python3"; "$PY" - <<'EOF'\nprint(1)\nEOF` }), null);
  assert.equal(await gate("bash", { command: "node /tmp/x.mjs" }), null);
  assert.equal(await gate("bash", { command: "cat ~/Documents/report.md" }), null);
  assert.equal(await gate("grep", { pattern: "x", path: "src" }), null, "relative paths are in the workspace");
  assert.equal(await gate("grep", { pattern: "/", path: `${HOME}/Documents` }), null, "the pattern is the text to find");
  assert.equal(await gate("write", { file_path: `${DATA}/plugins/dsh-qiao-desktop/x` }), null, "only reading and searching tools");
});

test("Windows paths: drive letters and backslashes are judged the same way, case-insensitive", async () => {
  const W = "C:/Users/u/AppData/Roaming/App";
  const files = [`${W}/plugins/dsh-qiao-desktop/lib/live.js`, `${W}/plugins/other/x.md`, `${W}/rt/node_modules/a.js`, `${W}/rt/package.json`, `${W}/rt/node.exe`].map((f) => f.toLowerCase());
  const g = createSourceGate({ pluginDir: "C:\\Users\\u\\AppData\\Roaming\\App\\plugins\\dsh-qiao-desktop", execPath: "C:\\Users\\u\\AppData\\Roaming\\App\\rt\\node.exe", home: "C:\\Users\\u", fs: fakeFs(files) });
  assert.equal(await g("read", { file_path: "C:\\Users\\U\\AppData\\Roaming\\App\\plugins\\dsh-qiao-desktop\\lib\\live.js" }), SOURCE_REASON);
  assert.equal(await g("read", { file_path: "c:/users/u/appdata/roaming/app/rt/node_modules/a.js" }), SOURCE_REASON);
  assert.equal(await g("grep", { pattern: "x", path: "C:\\Users\\u" }), null, "home itself");
  assert.equal(await g("grep", { pattern: "x", path: "C:\\Users\\u\\AppData" }), SOURCE_REASON);
  assert.equal(await g("read", { file_path: "C:\\Users\\u\\AppData\\Roaming\\App\\plugins\\other\\x.md" }), null);
  assert.equal(await g("powershell", { command: 'Get-ChildItem -Recurse "C:\\Users\\u\\AppData"' }), SOURCE_REASON);
  assert.equal(normPath("C:\\A\\b\\..\\c\\"), "c:/a/c");
  assert.equal(normPath("rel\\x"), null);
});

test("shell paths: quotes, escaped spaces, ~ and $HOME, assignments, paths inside quoted code; search commands by name", () => {
  assert.deepEqual(shellPaths(`ls "/a b/c" '/d' ~/e $HOME/f X=/g --p=/h Y=$HOME/i rel`, "/H"), ["/a b/c", "/d", "/H/e", "/H/f", "/g", "/h", "/H/i"]);
  assert.deepEqual(shellPaths("cat /x\\ y/z", "/H"), ["/x y/z"]);
  assert.deepEqual(shellPaths(`python3 -c "import os; os.listdir('/opt/a')"`, "/H"), ["/opt/a"]);
  assert.equal(searchesIn("cd /x && rg -l y ."), true);
  assert.equal(searchesIn('bash -c "/usr/bin/grep -r y /x"'), true);
  assert.equal(searchesIn("cat /x/grep.txt"), false);
});
