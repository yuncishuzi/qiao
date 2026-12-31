// 快捷输入不翻别的应用自己存的文件（lib/app-data.js，用户 12-22）。
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PLUGIN = join(import.meta.dirname, "../../internal/app/plugins/dsh-qiao-desktop");
const { appDataPaths, createAppDataGate, APP_DATA_REASON } = await import(join(PLUGIN, "lib/app-data.js"));

const HOME = "/Users/u";
const LIB = `${HOME}/Library`;
const WS = `${LIB}/Application Support/Qiao/workspaces/a/qiao-desktop/quick`;
const gate = createAppDataGate({ own: [`${LIB}/Application Support/Qiao/workspaces/a`] });
const sh = (command, given = []) => gate("bash", { command }, { workspace: WS, given });

test("命令里碰到别的应用的三个目录：各种写法都退回", () => {
  for (const c of [
    "ls -d ~/Library/Containers/com.example.chat* 2>/dev/null",
    "ls -d ~/Library/Group\\ Containers/*Chat* | head",
    "find ~/Library/Containers/com.example.chat ~/Library/Group\\ Containers/X.com.example.chat -type f -mmin -25",
    `find "${LIB}/Application Support/Foo" -name '*.png'`,
    'cat "$HOME/Library/Application Support"/Foo/a.json',
    "cat ${HOME}/Library/Application\\ Support/Foo/a.json",
    "cd ~ && ls Library/Containers",
    "cd ~/Library && ls",
    "cd ~ && find Library -name '*.db'",
    "ls ~/Library",
    "find ~/Library -iname '*.gif' -mmin -30",
    "ls ~/library/containers",
    "ls ~/Library/Contain*/com.example.chat",
    "ls ~/Library/*/com.example.chat",
    "ls ~/Library/Group*",
    "ls ~/Library//Containers",
    `python3 -c 'import os; print(os.listdir(os.path.expanduser("~/Library/Containers/com.example.chat")))'`,
    `python3 -c 'from pathlib import Path; print(list((Path.home()/"Library"/"Containers").iterdir()))'`,
    `python3 -c 'import os; os.listdir(os.path.join(h, "Library", "Group Containers"))'`,
    "echo x > ~/Library/Application\\ Support/Foo/a.txt",
    `cp /tmp/a "${WS}/../../../../../Foo/a"`,
    `sqlite3 "${LIB}/Application Support/Qiao/a.db" .dump; cat "${LIB}/Application Support/Foo/b"`,
  ]) assert.equal(sh(c), APP_DATA_REASON, c);
});

test("绕一层写的也认：套着引号的、先取变量的、先 cd 回家目录的、在别的目录里跑的", () => {
  for (const c of [
    `python3 -c "import os; print(os.listdir(os.path.expanduser(\\"~/Library/Containers\\")))"`,
    `osascript -e 'do shell script "ls ~/Library/Application\\\\ Support/Foo"'`,
    `for d in Containers "Group Containers"; do ls ~/Library/$d; done`,
    "L=~/Library; ls $L/Containers", 'ls "$(echo ~)/Library/Containers"', "ls /Library/Application\\ Support/Foo",
    "cd && ls Library/Containers", "cd && ls Library", "cd; ls Library", "cd ~ && grep -r x Library",
  ]) assert.equal(sh(c), APP_DATA_REASON, c);
  for (const [command, workdir] of [["ls Containers", LIB], ["ls Library", HOME], ["ls Library/Containers", HOME], ["ls Foo", `${LIB}/Application Support`]])
    assert.equal(gate("bash", { command, workdir }, { workspace: WS }), APP_DATA_REASON, `${workdir}: ${command}`);
  assert.equal(gate("bash", { command: "ls logs", workdir: `${LIB}/Application Support/Qiao` }, { workspace: WS }), null);
  for (const a of [{ pattern: "Library/Containers/**", path: HOME }, { pattern: "*/x/**", path: LIB }]) assert.equal(gate("glob", a, { workspace: WS }), APP_DATA_REASON);
});

test("家目录从环境变量取的、先把资源库存进变量再用的也认", () => {
  for (const c of [
    `python3 -c 'import os; os.listdir(os.path.join(os.environ["HOME"], "Library/Containers"))'`,
    `python3 -c "import os; os.listdir(os.path.join(os.environ.get('HOME'), 'Library/Containers'))"`,
    `python3 -c "import os; os.listdir(os.path.join(os.getenv('HOME'), 'Library/Group Containers/x'))"`,
    `node -e 'fs.readdirSync(path.join(process.env.HOME, "Library/Containers"))'`,
    'B="$HOME/Library"; cat "$B/Containers/com.example.chat/a"',
    'B="$HOME/Library"\ncat "${B}/Application Support/Foo/a.json"',
    "B=~/Library/Containers && ls $B/com.example.chat",
    "B=~/Library; ls $B",
  ]) assert.equal(sh(c), APP_DATA_REASON, c);
  for (const c of ['B="$HOME/Library/Caches"; ls "$B/x"', "B=~/Downloads; ls $B/library/containers", `node -e 'console.log(process.env.HOMEPAGE, "library/containers")'`]) assert.equal(sh(c), null, c);
});

test("只是名字里有 library 的不拦：别的文件夹里的、网址、要找的字；很长的命令不卡", () => {
  for (const c of [
    `ls "${HOME}/Documents/Library/Containers"`, "ls ~/Projects/library/containers", "curl https://docs.example.com/library/containers",
    'cd ~ && ls "Calibre Library"', "cd ~ && ls Calibre\\ Library", 'cd ~ && find . -name "Photo Library"', "cd ~ && find . -name library", "cd ~ && cat notes.txt | grep library", "cd ~ && rg -i library notes.txt",
    "ls library/containers",
  ]) assert.equal(sh(c), null, c);
  const t0 = performance.now();
  sh("x library/ y ~/Library/Caches ".repeat(20000));
  assert.ok(performance.now() - t0 < 1500, `${Math.round(performance.now() - t0)} ms`);
});

test("用户写的就是这一层：能列目录、看大小；更里面的、往下翻的、把列出来的再交给别的命令的照旧退回", () => {
  const as = "看看 ~/Library/Application Support 哪个最占地方";
  for (const c of ["ls ~/Library/Application\\ Support", "du -sh ~/Library/Application\\ Support/* 2>/dev/null | sort -h | tail -5", `ls -la "${LIB}/Application Support/" 2>/dev/null`]) {
    assert.equal(sh(c, [as]), null, c);
    assert.equal(sh(c), APP_DATA_REASON, `nobody said it: ${c}`);
  }
  for (const c of ["ls ~/Library/Application\\ Support/Foo", "ls -R ~/Library/Application\\ Support", "ls -laR ~/Library/Application\\ Support", "find ~/Library/Application\\ Support -name '*.db'", "cat ~/Library/Application\\ Support/*",
    "ls -d ~/Library/Application\\ Support/* | xargs cat", "ls ~/Library/Containers", "ls ~/Library"]) assert.equal(sh(c, [as]), APP_DATA_REASON, c);
  for (const c of ["ls ~/Library", "du -sh ~/Library/*"]) assert.equal(sh(c, ["~/Library 有多大"]), null, c);
  assert.equal(sh("ls ~/Library/Containers", ["~/Library 有多大"]), APP_DATA_REASON);
  assert.equal(sh("ls ~/Library", ["帮我找 library 这个词"]), APP_DATA_REASON);
});

test("用户写了这一层：先 cd 进去再列、ls -ltr、在自己的目录里跑的也放行；cd 进去以后往里走的照旧退回", () => {
  const as = "看看 ~/Library/Application Support 哪个最占地方";
  for (const c of ["cd ~/Library/Application\\ Support && du -sh *", "cd ~/Library/Application\\ Support && du -sh * 2>/dev/null | sort -rh | head -20", `cd "${LIB}/Application Support"; ls -la`, "cd ~/Library/Application\\ Support && ls -d *", "ls -ltr ~/Library/Application\\ Support"]) {
    assert.equal(sh(c, [as]), null, c);
    assert.equal(sh(c), APP_DATA_REASON, `nobody said it: ${c}`);
  }
  for (const c of ["cd ~/Library/Application\\ Support && cat Foo/a.json", "cd ~/Library/Application\\ Support && ls Foo", "cd ~/Library/Application\\ Support && cd Foo && ls", "cd ~/Library/Application\\ Support && ls -R", "cd ~/Library/Application\\ Support && du -sh * | sort Foo/a",
    "cd ~/Library/Application\\ Support && ls */", "cd ~/Library/Application\\ Support && ls *", "cd ~/Library/Application\\ Support && find . -name '*.db'"]) assert.equal(sh(c, [as]), APP_DATA_REASON, c);
  const at = (workdir, command, given = [as]) => gate("bash", { command, workdir }, { workspace: WS, given });
  for (const wd of [WS, `${LIB}/Application Support/Qiao/logs`]) {
    assert.equal(at(wd, "du -sh ~/Library/Application\\ Support/*"), null, wd);
    assert.equal(at(wd, "ls -la", []), null, wd);
    assert.equal(at(wd, "du -sh ~/Library/Application\\ Support/*", []), APP_DATA_REASON, wd);
    assert.equal(at(wd, "cat ~/Library/Application\\ Support/Foo/a"), APP_DATA_REASON, wd);
  }
  assert.equal(at(`${LIB}/Application Support`, "du -sh *"), null);
  assert.equal(at(`${LIB}/Application Support`, "ls Foo"), APP_DATA_REASON);
});

test("拷来的 file:// 地址也是用户写了路径", () => {
  const said = ["把 file:///Users/u/Library/Application%20Support/Foo%20Bar/%E6%8A%A5%E4%BB%B7.xlsx 拷到桌面"];
  assert.equal(sh(`cp "${LIB}/Application Support/Foo Bar/报价.xlsx" ~/Desktop/`, said), null);
  assert.equal(sh(`cp "${LIB}/Application Support/Baz/报价.xlsx" ~/Desktop/`, said), APP_DATA_REASON);
});

test("退回时说清接着怎么做：从界面上另存，或者请用户把文件给过来", () => {
  assert.match(APP_DATA_REASON, /界面上另存/);
  assert.match(APP_DATA_REASON, /请用户把文件拖进来或说出路径/);
});

test("自己的目录、别的位置、家目录往下找文件照常", () => {
  for (const c of [
    "ls",
    `cat "${WS}/a.txt"`,
    "ls ~/Library/Application\\ Support/Qiao/logs",
    "find ~ -name '报价*.xlsx'",
    "ls ~/Library/Mobile\\ Documents",
    "ls ~/Documents/Library/x",
    "ls ~/Downloads",
    "echo 'a library, containers and more'",
    "docker ps # containers",
    "screencapture -x /tmp/a.png",
    "open -a Safari",
  ]) assert.equal(sh(c), null, c);
});

test("读、写、搜、打补丁的工具一样管；要找的字、要写的内容里提到的不算", () => {
  const ctx = { workspace: WS };
  const bad = `${LIB}/Containers/com.example.chat/Data/a.png`;
  for (const [t, a] of [
    ["read", { file_path: bad }], ["read_image", { file_path: bad }], ["write", { file_path: bad, content: "x" }], ["edit", { file_path: bad }],
    ["glob", { pattern: "**/*.gif", path: `${LIB}/Containers` }], ["glob", { pattern: `${LIB}/Containers/**/*.gif` }], ["glob", { pattern: "**/*.gif", path: LIB }],
    ["grep", { pattern: "x", path: `${LIB}/Group Containers` }], ["read", { file_path: "../../../../../Foo/a" }],
    ["apply_patch", { patch: `*** Begin Patch\n*** Add File: ${LIB}/Application Support/Foo/a.txt\n+x\n*** End Patch` }],
  ]) assert.equal(gate(t, a, ctx), APP_DATA_REASON, `${t} ${JSON.stringify(a)}`);
  for (const [t, a] of [
    ["read", { file_path: "/tmp/a.png" }], ["read", { file_path: "a.txt" }], ["write", { file_path: "a.txt", content: bad }],
    ["grep", { pattern: "~/Library/Containers", path: "/tmp" }], ["desktop", { op: "observe", app: "微信", query: bad }],
    ["apply_patch", { patch: `*** Begin Patch\n*** Add File: a.txt\n+${bad}\n*** End Patch` }],
  ]) assert.equal(gate(t, a, ctx), null, `${t} ${JSON.stringify(a)}`);
});

test("用户写了路径的放行：那个路径和它下面的，不带上旁边的", () => {
  const file = `${LIB}/Containers/com.example.chat/Data/a b.png`;
  assert.equal(gate("read_image", { file_path: file }, { given: [`看看 ${file} 写了什么`] }), null);
  assert.equal(gate("read_image", { file_path: file }, { given: [`看看${file}里写了什么`] }), null);
  assert.equal(sh('cat ~/Library/Application\\ Support/Foo/a.json | head', ["把 ~/Library/Application Support/Foo/a.json 读一下"]), null);
  assert.equal(sh('cat ~/Library/Application\\ Support/Foo/a.json /tmp/b', ["把 ~/Library/Application Support/Foo 里的整理一下"]), null);
  assert.equal(sh('ls ~/Library/Application\\ Support/Foo', ["把 ~/Library/Application Support/Foo/a.json 读一下"]), APP_DATA_REASON);
  assert.equal(sh('cat ~/Library/Application\\ Support/Foo/b.json', ["把 ~/Library/Application Support/Foo/a.json 读一下"]), APP_DATA_REASON);
  assert.equal(sh('cat ~/Library/Application\\ Support/Bar/a.json', ["把 ~/Library/Application Support/Foo 里的整理一下"]), APP_DATA_REASON);
  // 只说了应用名、只说到这三个目录这一层，不算给了某个应用的路径
  assert.equal(sh("ls ~/Library/Containers/com.example.chat", ["去微信的数据目录里找"]), APP_DATA_REASON);
  assert.equal(sh("ls ~/Library/Containers/com.example.chat", ["看看 ~/Library/Containers 有多大"]), APP_DATA_REASON);
});

test("自己的目录不在资源库里（没有 own、没有工作区）也不出错", () => {
  const g = createAppDataGate({ own: ["/Users/u/.dsh", "", undefined] });
  assert.equal(g("bash", { command: "ls ~/Library/Containers" }), APP_DATA_REASON);
  assert.equal(g("bash", {}), null);
  assert.equal(g("read", null), null);
  assert.deepEqual(appDataPaths(null), []);
});

test("接线：只管快捷输入的会话，desktop 自己的内层调用不管", () => {
  const src = readFileSync(join(PLUGIN, "index.js"), "utf8");
  assert.match(src, /!reason && !mine && id !== undefined && isQuickDir\(cwdOf\(exec\?\.agent\?\.session\), quickDirsNow\(\)\)\) \{\s*reason = appDataGate\(name, args,/);
});
