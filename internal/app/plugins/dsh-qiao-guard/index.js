/**
 * dsh-qiao-guard：宿主拦截危险删除（Agent 规格 2026-11-25 §A3）。
 *
 * 靠框架，不靠提示词：bash / pwsh（批量模式 run_code 里的子调用也走同一条 `tools/pre-execute`）执行前判一次，
 * 递归删除或清空主目录、桌面、下载、文稿、系统目录本身，或这些目录里的宽通配删除，直接 deny，理由里说清
 * 拦了什么、让模型把清单列给用户、用户同意后放进废纸篓。完全权限下 dsh 不弹审批，这一层是最后一道，照样拦。
 * 不改写命令、不自动换别的删法；只认明确的模式（lib/guard.js），宁可漏判也不误伤项目里的清理。
 *
 * Bot 会话（助手私聊、群里的座位、Bot 开的子代理）也拦（Bot 规格 §41.3），完全权限下也拦；判断是不是 Bot 用
 * dsh-qiao-brand 的 isBotAgent，拦下时理由里多一句 Bot 该怎么办（问用户，或在交回的结果里说明没删）。
 * Bot 会话里丢弃没提交改动的 git 命令（restore、checkout --、reset --hard、clean -f、stash drop）也拦（Bot 规格 §39.16，
 * lib/guard.js judgeDiscard）：那些改动可能是用户的；理由里让它先用 ask_user 问用户；
 * git stash push 也要用户对这几个文件点过头才放行（实验室里它被拦了 checkout 就直接 stash，没问）。Agent 模式不拦。
 * 发内容（规格 §11，12-09）：名字像发版脚本、但命令目录、会话目录、脚本所在目录都确定不在 git 仓库里的，是在发内容
 * （publish.sh 发一篇笔记），不是 dev 发版：交给 qiao-bot 的是 kind "publish"，对象是脚本 + 稿子（outwardOf、outwardInfo）。
 * 认不出、或有一处在仓库里，照旧按发版判。
 * 发版、推送、打 tag、本地提交（对外动作拦截规格 2026-11-27 §2、§6）：这里只认动作（lib/guard.js judgeOutward，
 * 补出仓库、远端、分支 / tag / 版本，outwardInfo），交给 qiao-bot 的 host.outwardGate 去判用户要没要求过、
 * 拿不准时由宿主出「执行 / 先不」卡并挂起这次调用（qiao-bot qiao/outward.js），完全权限下也一样。这里不再按正则认
 * 用户的话、不再直接拒（原来的 releaseGate 开关和 taskAsksChange / taskAsksCommit 那套已去掉）。宿主不在、抛错、答得认不出时
 * 一律拒（理由是宿主没法问用户），绝不放行。
 * 丢弃改动被拦以后的点头：用户在卡片上点的选项（私聊里是 questionReply 拼的那条消息，群里座位的卡片由 qiao-bot 的
 * answer-question 记下），或 Bot 问过以后用户打的很短的一句（lib/asks.js saysYes）；只放行被拦的那一样、那一个对象，
 * 只在同一件事里；离问的时候超过 30 分钟的回答（打字、卡片都一样）不算，再拦时让 Bot 重新问。
 * 被拦的事和点过的头记在 qiao-bot 的那一本里（host.consent，qiao/user-changes.js）。
 * 写文件类工具（write / edit）不会删目录，不在这里判。
 *
 * 「只读」模式（预设 readonly，宿主兜底规格 2026-11-25 §3）也在这里兜：模型只看得到白名单里的工具
 * （lib/readonly.js，agent 自己 scope 上的 tools.restrict({ allow })），白名单以外的调用在 pre-execute 里直接拒。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖（同目录下的 dsh-qiao-brand 也只用标准库）。
 */
import { execFile } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, posix, win32 } from "node:path";

import { isBotAgent } from "../dsh-qiao-brand/index.js";
import { LATE_NOTE, cardAnswer, cardQuestion, consentBook } from "./lib/asks.js";
import { SUB_MARK, denyReason, discardReason, judgeCommand, judgeDiscard, judgeOutward, trustsDirs } from "./lib/guard.js";
import { READONLY_PRESET, allowList, decideReadonly, stripReadonlySections } from "./lib/readonly.js";
import { hideUserinfo, redact } from "./lib/redact.js";
import { toolNames } from "../qiao-bot/src/dsh/tool-names.js";

export const name = "qiao-guard";
export const GUARD = Symbol.for("qiao.guard");
const BOT_MARK = Symbol.for("qiao.bot");

const SHELLS = new Map([["bash", "bash"], ["pwsh", "pwsh"]]);

/** 拦给 Bot 的那句：它可能在给别的 Bot 干活，用户不在它的对话里。 */
export const BOT_NOTE =
  " You are one of the user's Bots: ask the user with ask_user before anything is removed, or, if you are working on a part for another Bot, leave it undeleted and say in what you hand back what you did not remove and why.";

/** 丢弃改动被拦时给 Bot 的那句。 */
export const BOT_DISCARD_NOTE =
  " You are one of the user's Bots: ask the user with ask_user first, or, if you are working on a part for another Bot, leave the changes as they are and say in what you hand back which files have uncommitted changes and that you did not touch them.";

/**
 * 一次工具调用要不要拦。纯函数，测试直接调。
 * @param exec - { name, arguments }。
 * @param options.cwd - 会话的工作目录。
 * @param options.home - 用户主目录。
 * @param options.windows - 按 Windows 路径规则。
 * @param options.bot - 是 Bot 会话（含 Bot 开的子代理）。下面几项只对 Bot 有用。
 * @param options.grants - 被拦之后用户点过头的事（这件事里的）：[{ kind: "changes", key }]。
 * @param options.botWrote - 给一个绝对路径，说这个文件是不是 Bot 自己写出来的（撤自己写的文件不拦）。
 * @param options.exists - 给一个绝对路径，说它是不是现有的文件（判 `git checkout <文件>`）。
 * @returns 拦下时的 deny 决定（带 pending：用户点头以后放行的是哪一件），否则 undefined。
 */
export function decide(exec, { cwd, home, windows = process.platform === "win32", bot = false, grants = [], botWrote, exists }) {
  const shell = SHELLS.get(String(exec?.name ?? ""));
  if (shell === undefined) return undefined;
  const args = exec.arguments ?? {};
  const command = typeof args.command === "string" ? args.command : undefined;
  if (command === undefined) return undefined;
  // dsh 把相对的 workdir 接在会话目录后面（dsh-tool-bash 的 resolveWorkdir），这里同样，不按本进程的目录解析。
  const workdir = typeof args.workdir === "string" && args.workdir !== "" ? args.workdir : undefined;
  const path = windows ? win32 : posix;
  const base = workdir === undefined ? cwd : path.isAbsolute(workdir) ? workdir : cwd === undefined ? undefined : path.join(cwd, workdir);
  const hit = judgeCommand(command, { cwd: base ?? null, home, shell, windows });
  if (hit !== undefined) return { kind: "deny", reason: denyReason(hit, { windows }) + (bot ? BOT_NOTE : ""), info: { code: "qiao-guard/dangerous-delete" }, hit };
  if (!bot) return undefined;
  // 命令里的文件 judge* 已按 cd、git -C 解析成绝对路径；认不出目录的是 null。
  const full = (file) => (typeof file !== "string" ? undefined : path.isAbsolute(file) ? path.normalize(file) : base === undefined || base === null ? undefined : path.join(base, file));
  const granted = (kind, match) => grants.some((grant) => grant.kind === kind && match(grant.key));
  const where = { shell, cwd: base ?? undefined, home, windows };

  // 丢弃没提交的改动（Bot 规格 §39.16）：那可能是用户自己的改动。命令里点了名的文件全是 Bot 自己写的，放行；
  // 丢弃的写法用户点头也不放行（让它收起来）；收起来要用户对这几个文件点过头。
  const discard = judgeDiscard(command, { ...where, exists: typeof exists === "function" ? (file) => { const at = full(file); return at !== undefined && exists(at) === true; } : undefined });
  if (discard !== undefined) {
    const files = (discard.paths ?? []).map(full);
    const own = files.length > 0 && typeof botWrote === "function" && files.every((file) => file !== undefined && botWrote(file) === true);
    const okayed = discard.kind === "stash" && granted("changes", (key) => Array.isArray(key) && (key.length === 0 || (files.length > 0 && files.every((file) => key.includes(file)))));
    if (!own && !okayed) {
      return { kind: "deny", reason: discardReason(discard) + BOT_DISCARD_NOTE, info: { code: "qiao-guard/discard-changes" }, hit: { ...discard, dir: discard.what }, pending: { kind: "changes", key: files.filter((file) => file !== undefined), group: "stash" } };
    }
  }
  return undefined;
}

/** 推送那一侧最长解析多长的命令；更长的看着像对外动作就整条认不出。 */
export const MAX_OUTWARD = 8000;
/**
 * 超过 MAX_OUTWARD 的命令看着像不像对外动作（第六轮复查 B3：宁可多出卡）。先去掉续行、反斜杠和引号
 * （`gi""t pu''sh`、`g\it`），然后：有 git 又有 push / tag / commit（不论隔多远），或有 publish / release /
 * deploy，或有发版脚本的名字。纯函数。
 */
export function looksOutward(command) {
  // 整行注释（# 或 // 开头）不会执行，先去掉（实验室 12-16：一段写 PPT 的脚本里一行「# Slide 6 Deployment &
  // timeline」，整条被认成发版，弹了「可能直接发到生产」的卡）。行尾的注释不去：`git push # x` 照样认。
  const code = String(command ?? "").split(/\r?\n/).filter(line => !/^\s*(?:#(?!!)|\/\/)/.test(line)).join("\n");
  const plain = code.replace(/\\\r?\n/g, "").replace(/[\\'"]/g, "");
  return (/\bgit\b/i.test(plain) && /\b(?:push|tag|commit)\b/i.test(plain)) || /(?<![a-z0-9])(?:publish|release|deploy)/i.test(plain) || /(?:release|publish)[\w.-]{0,100}\.(?:sh|bash|mjs|cjs|js|ts|py|ps1|cmd|bat)\b/i.test(plain);
}

/**
 * 一个目录在不在 git 仓库里：从它往上找 `.git`（文件或目录），写出来的那条路和解开链接以后的真实那条路都找
 * （复查 3：链接进仓库的目录不算在仓库外）。目录不存在、不是绝对路径、读不了、解不开链接：undefined（认不出）。
 * 只看文件系统，不跑 git（git 不在、超时都不会把「认不出」当成「不在仓库里」）。
 */
export function inGitRepo(dir, { windows = process.platform === "win32" } = {}) {
  const path = windows ? win32 : posix;
  if (typeof dir !== "string" || dir === "" || !path.isAbsolute(dir)) return undefined;
  const walk = (from) => {
    for (let at = path.normalize(from); ; at = path.dirname(at)) {
      if (existsSync(path.join(at, ".git"))) return true;
      if (path.dirname(at) === at) return false;
    }
  };
  try {
    if (!statSync(dir).isDirectory()) return undefined;
    if (walk(dir)) return true;
    return walk(realpathSync(dir));
  } catch {
    return undefined;
  }
}

// 改了 git 认哪个仓库的写法：有这些就不认成内容发布（规格 §11）。
const GIT_REWIRED = /\bGIT_(?:DIR|WORK_TREE|COMMON_DIR)\b|--git-dir|--work-tree/;
// 只查语法、不执行的跑法（bash -n publish.sh）：内容发布这一侧不算运行。
const NO_EXEC = new Set(["bash", "sh", "zsh", "dash"]);

/**
 * 发版脚本那一件是不是在发内容（规格 §11）：脚本文件存在，命令跑的目录（`guess`：cd 之后的，认不出是 null）、会话目录、
 * 脚本所在的目录都确定不在 git 仓库里，命令里也没改 git 认的仓库。是：脚本的绝对路径；不是或认不出：undefined。
 */
function contentScript(hit, { base, command, windows, inRepo }) {
  if (typeof hit.script !== "string" || typeof hit.guess !== "string" || typeof base !== "string") return undefined;
  if (GIT_REWIRED.test(command)) return undefined;
  const path = windows ? win32 : posix;
  if (!path.isAbsolute(hit.guess) || !path.isAbsolute(base)) return undefined;
  if (/^~|[$`]/.test(hit.script)) return undefined;
  const script = path.resolve(hit.guess, hit.script);
  // 脚本本身是链接时，它真正所在的目录也看（复查 3）；解不开：认不出。
  let real;
  try {
    if (!statSync(script).isFile()) return undefined;
    real = realpathSync(script);
  } catch {
    return undefined;
  }
  for (const dir of new Set([hit.guess, base, path.dirname(script), path.dirname(real)])) if (inRepo(dir, { windows }) !== false) return undefined;
  return script;
}

/**
 * 一次 shell 调用里的对外动作和本地提交（对外动作拦截规格 §2.2 第 1 条、§6），按命令里的先后。
 * 发版脚本那一件要是在发内容（规格 §11，contentScript），带上 `publish`（脚本的绝对路径），`dir` 是命令跑的目录。
 * @param options.inRepo - 给一个目录，说它在不在 git 仓库里（true / false / undefined 认不出）；默认看文件系统（inGitRepo）。
 * @returns [{ kind: "release" | "commit", what, out?, remote?, refs?, dir, command, publish? }]；不是 shell、认不出的是 []。
 */
export function outwardOf(exec, { cwd, home, windows = process.platform === "win32", inRepo = inGitRepo, scripts } = {}) {
  const shell = SHELLS.get(String(exec?.name ?? ""));
  const args = exec?.arguments ?? {};
  if (shell === undefined || typeof args.command !== "string") return [];
  const workdir = typeof args.workdir === "string" && args.workdir !== "" ? args.workdir : undefined;
  const path = windows ? win32 : posix;
  const base = workdir === undefined ? cwd : path.isAbsolute(workdir) ? workdir : cwd === undefined ? undefined : path.join(cwd, workdir);
  // 太长的命令不解析（第五轮复查第 4 条）：看着像推送、发版、提交的，整条按一件认不出的推送交给 qiao-bot 出卡。
  if (args.command.length > MAX_OUTWARD) {
    return looksOutward(args.command) ? [{ kind: "release", what: "a long command", out: "push", refs: [], dir: null, command: "a long command", full: args.command }] : [];
  }
  // 目录只信 trustsDirs 认可的写法（第五轮复查第 1 条），别的结构里一律 null（认不出、出卡）。
  const trusted = shell === "bash" && trustsDirs(args.command);
  // `full`：整条原始命令（卡上显示它，第三轮复查跟进 2）。
  const hits = judgeOutward(args.command, { shell, cwd: base ?? undefined, home, windows, scripts });
  return hits.flatMap((hit) => {
    // 发内容（规格 §11）：目录按命令走一遍认（不论 trustsDirs），但三处都得确定不在仓库里。
    const publish = hit.kind === "release" && typeof hit.script === "string" ? contentScript({ ...hit, guess: hit.dir }, { base, command: args.command, windows, inRepo }) : undefined;
    if (publish !== undefined) {
      // bash -n 只查语法，不发。
      if (NO_EXEC.has(String(hit.runner ?? "")) && (hit.flags ?? []).some((flag) => /^-[A-Za-z]*n[A-Za-z]*$/.test(flag))) return [];
      return [{ ...hit, publish, full: args.command }];
    }
    return [{ ...hit, ...(trusted ? {} : { dir: null }), full: args.command }];
  });
}

/**
 * 给 qiao-bot 的那一件（规格 §2.1 的 key）：类、仓库、远端、分支 / tag / 版本，和判「同一件」的 `key`。纯函数。
 * `facts` 是 gitFacts 从仓库里读的（顶层目录、当前分支、upstream、远端地址），读不到的项空着：没写远端的 push 按
 * upstream（没有就 origin），没写分支的、写 HEAD 的按 upstream 的分支或当前分支。
 * @returns { kind: "push" | "tag" | "release" | "commit", what, command, dir, repo, repoName, remote?, refs, url?, key }
 */
export function outwardInfo(hit, facts = {}) {
  if (typeof hit.publish === "string") return publishInfo(hit);
  const kind = hit.kind === "commit" ? "commit" : hit.out === "push" || hit.out === "tag" ? hit.out : "release";
  const repo = facts.top ?? hit.dir ?? null;
  const repoName = typeof repo === "string" && repo !== "" ? basename(repo) : null;
  const up = typeof facts.upstream === "string" && facts.upstream.includes("/") ? { remote: facts.upstream.slice(0, facts.upstream.indexOf("/")), branch: facts.upstream.slice(facts.upstream.indexOf("/") + 1) } : undefined;
  let remote;
  let refs = Array.isArray(hit.refs) ? [...hit.refs] : [];
  // 认不出的分支（读不到当前分支、detached HEAD）记成 "?"，不拿 HEAD 当对象。
  const branch = typeof facts.branch === "string" && facts.branch !== "HEAD" ? facts.branch : undefined;
  if (kind === "push") {
    remote = hit.remote ?? up?.remote ?? "origin";
    const current = up !== undefined && (hit.remote === undefined || hit.remote === up.remote) ? up.branch : branch;
    // `@` 是 HEAD 的简写（第二轮复查 B2）。
    refs = refs.length === 0 ? [current ?? "?"] : refs.map((ref) => (ref === "HEAD" || ref === "@" ? branch ?? "?" : ref));
  }
  // 认不出是哪个仓库、哪个分支（审查 H4：cd "$X"、循环变量、git 读不到、超时）：qiao-bot 按「可能发到生产」处理，
  // 不走快速通道的 asked、不查也不存长期授权、每次出卡。分支写成变量、命令替换，或 main~0、@{u} 这类表达式的
  // 也算（第二轮复查 B2）。
  // 控制字符、双向控制符（看着是 main，其实不是）也算（第四轮复查跟进 5）。
  const odd = (text) => /[$`~^{}@\u0000-\u001f\u007f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/.test(text);
  // 兜底（第三轮复查 P1）：推送、tag、发版这一段命令里有命令替换（lib/guard.js 留下的 SUB_MARK），认不出。
  // 只看这一段（第四轮复查跟进 1）：`git commit -m "$(cat <<EOF…)" && git push origin main` 里的推送照常认；
  // 替换落在目录上时（cd "$(…)"、-C "$(…)"）dir 已经是 null。提交不兜底：替换多半只在说明里。
  const substituted = kind !== "commit" && String(hit.command ?? "").includes(SUB_MARK);
  // 提交不因为目录认不出而算 unknown（第七轮复查）：它不出本机，照旧按「用户要没要求改东西」判、在请求里记住；
  // `git commit -m "$(cat <<'EOF' …)"`、`cd /repo && git commit -m "fix $x"` 是 Bot 最常用的写法。
  const unknown = kind !== "commit" && (typeof facts.top !== "string" || facts.top === "" || refs.includes("?") || refs.some(odd) || (kind === "push" && /[$`]/.test(remote ?? "")) || substituted);
  const key = kind === "commit" ? `commit|${repo ?? ""}` : [kind, repo ?? "", kind === "release" ? hit.what : remote ?? "", refs.join(",")].join("|");
  // 密钥在这里就去掉（lib/redact.js）：命令整条打码；远端、地址、key 只去掉 userinfo，别的原样留着，
  // 免得不同的对象打码以后撞成同一个 key（第五轮复查 F4）。卡上、长期授权的 label 由 qiao-bot 再整条打码。
  return { kind, ...(typeof hit.pack === "string" && kind === "release" ? { label: hit.pack } : {}), what: hit.what, command: redact(hit.full ?? hit.command), dir: hit.dir ?? null, repo, repoName, ...(remote !== undefined ? { remote: hideUserinfo(remote) } : {}), refs, ...(typeof facts.url === "string" && facts.url !== "" ? { url: hideUserinfo(facts.url) } : {}), key: hideUserinfo(key), ...(unknown ? { unknown: true } : {}) };
}

/**
 * 发内容的那一件（规格 §11）：脚本 + 稿子。
 * - `refs`：给人看的，脚本后面不是选项的词（重定向不算）。
 * - `objects`：判「同一篇」用的（复查 1）：像文件的词（带 / 或扩展名）按命令跑的目录解析成绝对路径；一个文件也没有时
 *   用标题，`--opt 值` 的值不算。宿主按每一篇记、有一篇重了就算重跑。
 * - 认不出（unknown：不记；qiao-bot 把整条命令给模型读、两次都说要了才放）：写成变量、命令替换、通配符的；一篇也没点名的（`publish.sh`、
 *   `… | publish.sh -`、`--all`，复查 4）。纯函数。
 * @returns { kind: "publish", what, script, scriptPath, command, dir, folder, folderName, repo: null, repoName: null, refs, objects, key, unknown? }
 */
export function publishInfo(hit) {
  const windows = /^[a-zA-Z]:[\\/]/.test(hit.publish);
  const path = windows ? win32 : posix;
  const redirect = (word) => /^(?:\d*|&)[<>]/.test(word) || /^&\d/.test(word);
  const words = [];
  const given = Array.isArray(hit.args) ? hit.args.map(String) : (Array.isArray(hit.refs) ? hit.refs.map(String) : []);
  for (let i = 0; i < given.length; i++) {
    if (redirect(given[i])) { if (/^(?:\d*|&)[<>]+&?$/.test(given[i])) i++; continue; }
    words.push(given[i]);
  }
  const option = (word) => word.startsWith("-") && word !== "-";
  const refs = words.filter((word) => !option(word)).slice(0, 20);
  // 换行、制表符是正文自己的字（多行的通知），不算藏起来的字（lab 12-17）；别的控制字符、零宽和方向字符照旧认不出。
  const odd = (text) => /[$`*?[\]{}~\u0000-\u0008\u000b-\u001f\u007f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/.test(text);
  const fileLike = (text) => text !== "-" && (/[/\\]/.test(text) || /\.[A-Za-z0-9]{1,8}$/.test(text));
  // `--opt 值` 的值不算稿子（复查 2026-12-09：`--config c.yaml`、`--platform xhs.com` 像文件），点名一篇的选项
  //（`--file 待发/01.md`）除外。布尔选项后面跟着稿子（`--dry-run 01.md`）因此认不出、每次出卡：只会更严。
  const namedOption = (word) => /^--?(?:title|name|post|note|article|file|draft)$/i.test(word);
  const valueOf = (i) => i > 0 && option(words[i - 1]) && !words[i - 1].includes("=");
  const files = words.filter((word, i) => !option(word) && (!valueOf(i) || namedOption(words[i - 1])) && !odd(word) && fileLike(word)).slice(0, 20).map((ref) => (typeof hit.dir === "string" ? path.resolve(hit.dir, ref) : ref));
  // 没有文件时的标题：不是选项、也不是 `--opt 值` 里的值（`--opt=值` 本身是一个词，已经是选项）。
  const titles = words.filter((word, i) => !option(word) && word !== "-" && !(i > 0 && option(words[i - 1]) && !words[i - 1].includes("=")));
  // 都没有时，`--title 值` 这类点名一篇的选项的值（`--platform xhs` 的不算）。
  const named = words.filter((word, i) => i > 0 && !option(word) && namedOption(words[i - 1]));
  const objects = [...new Set(files.length > 0 ? files : titles.length > 0 ? titles : named)].sort();
  const substituted = String(hit.command ?? "").includes(SUB_MARK);
  // A file-like value after an option that does not name a post may itself be a post (`--dry-run 01.md`,
  // `-f 01.md`): it is not taken as one, so the command is one it cannot tell (fourth review, 2026-12-09).
  const hidden = words.some((word, i) => valueOf(i) && !namedOption(words[i - 1]) && fileLike(word));
  const unknown = substituted || hidden || refs.some(odd) || objects.length === 0 || refs.includes("-") || words.some((word) => /^--?all$/i.test(word));
  const key = ["publish", hit.publish, objects.join(",")].join("|");
  return { kind: "publish", ...(typeof hit.pack === "string" ? { label: hit.pack } : {}), what: hit.what, script: basename(hit.publish), scriptPath: hideUserinfo(hit.publish), command: redact(hit.full ?? hit.command), dir: hit.dir ?? null, folder: hit.dir ?? null, folderName: typeof hit.dir === "string" ? basename(hit.dir) : null, repo: null, repoName: null, refs: refs.map(hideUserinfo), objects: objects.map(hideUserinfo), key: hideUserinfo(key), ...(unknown ? { unknown: true } : {}) };
}

const git = (dir, args) => new Promise((done) => {
  execFile("git", ["-C", dir, ...args], { timeout: 2000, windowsHide: true }, (error, stdout) => done(error ? undefined : String(stdout ?? "").trim() || undefined));
});

/** 一个目录所在仓库的事实（outwardInfo 用）：读不到的项是 undefined。`remote` 给了就读它的地址，没给读 upstream 的。 */
export async function gitFacts(dir, remote) {
  if (typeof dir !== "string" || dir === "") return {};
  const [top, branch, upstream] = await Promise.all([
    git(dir, ["rev-parse", "--show-toplevel"]),
    git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]),
    git(dir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]),
  ]);
  const name = remote ?? (upstream?.includes("/") ? upstream.slice(0, upstream.indexOf("/")) : "origin");
  const url = top === undefined ? undefined : await git(dir, ["remote", "get-url", name]);
  return { top, branch, upstream, url };
}

/** 宿主没法问用户时给 Bot 的理由。 */
export const NO_HOST_REASON = "Not run: this sends work out (a push, a tag, a release) or commits, and the host could not ask the user about it here. Do not do it another way. Say in your report what is ready and that it waits for the user's go-ahead.";

/**
 * 逐件交给 qiao-bot 判。宿主不在（没有 outwardGate）、它抛错、答得认不出：一律拒（规格 §1：出错、认不出绝不放行）。
 * 只有每件都答 allow 才返回 undefined（放行）。
 */
async function gateOutward(host, exec, hits, logger) {
  const refuse = (why) => {
    logger?.warn?.(`qiao-guard: outward gate: ${why}`);
    return { kind: "deny", reason: NO_HOST_REASON, info: { code: "qiao-guard/outward-error" } };
  };
  if (typeof host?.outwardGate !== "function") return refuse("no host");
  for (const hit of hits) {
    let verdict;
    try {
      const info = outwardInfo(hit, typeof hit.dir === "string" && typeof hit.publish !== "string" ? await gitFacts(hit.dir, hit.remote) : {});
      verdict = await host.outwardGate(exec, info);
    } catch (error) {
      return refuse(error instanceof Error ? error.message : String(error));
    }
    if (verdict?.kind === "cancel") return { kind: "cancel" };
    if (verdict?.kind === "deny") return { kind: "deny", reason: String(verdict.reason ?? NO_HOST_REASON), info: { code: verdict.code ?? "qiao-guard/outward-declined" } };
    if (verdict?.kind !== "allow") return refuse(`answer ${JSON.stringify(verdict)}`);
  }
  return undefined;
}

export function apply(ctx) {
  const home = homedir();
  // 被拦的事（每个会话可以有几件，等用户回答）和用户点过头的事（按类、按对象、按事情记，lib/asks.js consentBook）。
  // 有 qiao-bot 时记在它那一本里（host.consent）：用户的回答它都看得到，私聊卡片、群里座位的卡片、打字的回答，
  // 也知道哪句回答只是点头、不该再算成这件事里的要求。没有时（只在测试里）用这里自己的一本，自己看会话事件。
  const book = consentBook();
  const consentOf = (host) => (typeof host?.consent?.stopped === "function" && typeof host.consent.grants === "function" ? host.consent : book);
  let cwdOf = (session) => session?.header?.cwd;
  ctx.inject(["workingDirectory"], (scope) => {
    const service = scope.workingDirectory;
    cwdOf = (session) => {
      try {
        return service.get(session);
      } catch {
        return session?.header?.cwd;
      }
    };
  });
  let presetOf = () => undefined;
  ctx.inject(["agentPresets"], (scope) => {
    presetOf = (session) => {
      try {
        return scope.agentPresets.presetForSession(session) ?? undefined;
      } catch {
        return undefined;
      }
    };
  });
  // 只读会话：白名单当 restrict 的 allow，变了才换（restrict 本身会发 tools/change）。
  const applied = new WeakMap();
  const rescope = (tools, agent) => {
    if (typeof agent?.ctx?.tools?.restrict !== "function") return;
    const current = applied.get(agent);
    if (presetOf(agent.session) !== READONLY_PRESET) {
      if (current !== undefined) {
        current.dispose();
        applied.delete(agent);
      }
      return;
    }
    let known;
    try {
      known = new Set(toolNames(tools, agent));
    } catch {
      known = new Set();
    }
    const allow = allowList(known);
    const key = allow.join(",");
    if (current?.key === key) return;
    current?.dispose();
    applied.delete(agent);
    try {
      applied.set(agent, { key, dispose: agent.ctx.tools.restrict({ allow }) });
    } catch (error) {
      // 拦不住模型看到，执行时照样拒（下面的 pre-execute）。
      ctx.logger?.warn?.(`qiao-guard: read-only tool list: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  // 给别的插件先问一句：这次调用会不会被这里拒（dsh-qiao-doccheck 用）。
  // 只读会话：restrict 管不到的工具（dsh 0.3 电脑操作的 cua_run_code）的长说明不放进系统提示（lib/readonly.js）。
  ctx.inject(["systemPrompt"], (child) => {
    child.on("system-prompt/assemble", async (_assembly, context, next) => {
      const assembly = await next();
      let readonly = false;
      try { readonly = context?.agent?.session !== undefined && presetOf(context.agent.session) === READONLY_PRESET; } catch { readonly = false; }
      return readonly ? stripReadonlySections(assembly) : assembly;
    });
  });
  const api = { denies: (exec) => exec?.agent?.session !== undefined && decideReadonly(exec, presetOf(exec.agent.session)) !== undefined };
  ctx.effect(() => {
    globalThis[GUARD] = api;
    return () => {
      if (globalThis[GUARD] === api) delete globalThis[GUARD];
    };
  }, "qiao-guard: host api");
  ctx.inject(["tools"], (scope) => {
    scope.on("agent/created", ({ agent }) => rescope(scope.tools, agent));
    scope.on("agent/inbox/claimed", ({ agent }) => rescope(scope.tools, agent));
  });
  // 被拦过以后，用户在这个会话里的回答：卡片的回答（ask_user 一调用回合就结束，回答是下一条消息，带着 questionReply
  // 拼的 JSON）只看选中的选项和自己写的；打字的只在 Bot 被拦后问过用户时才算回答。只有点头才放行，只放行被拦的
  // 那一样、那一个对象；别的话、否定的话都不算，下次照样拦（lib/asks.js）。
  const textOf = (content) => (Array.isArray(content) ? content : []).map((block) => (block?.type === undefined || block.type === "text" ? block?.text ?? "" : "")).join("\n");
  ctx.on("session/event", (session, event) => {
    const id = session?.id;
    if (id === undefined || !book.waiting(id)) return;
    // 只有自己这一本里有等着的事才走到这里（qiao-bot 在时等着的事记在它那一本里）。
    if (event?.type === "assistant/message") { book.botSaid(id, textOf(event.data?.message?.content)); return; }
    if (event?.type !== "user/message") return;
    const kind = event.data?.source?.kind;
    const text = textOf(event.data?.content);
    if (kind === "user") book.typed(id, text);
    else if (kind === "user-question-reply") {
      const picks = cardAnswer(text);
      if (picks !== undefined) book.card(id, picks, cardQuestion(text));
    }
  });
  const NEXT = Symbol("next");
  // 一次调用的判定；返回 NEXT 表示交给后面的。
  const check = async (exec) => {
    const session = exec?.agent?.session;
    const readonly = session === undefined ? undefined : decideReadonly(exec, presetOf(session));
    if (readonly !== undefined) return readonly;
    if (!SHELLS.has(String(exec?.name ?? ""))) return NEXT;
    // Bot 开的子代理用派它的那个会话来认：这件事的话、点过的头都记在那个会话上。
    const sid = session?.header?.parentSession ?? session?.id ?? exec?.agent?.id;
    const bot = isBotAgent(exec?.agent);
    let task;
    let botWrote;
    let consent = book;
    const host = bot ? globalThis[BOT_MARK] : undefined;
    if (bot) {
      consent = consentOf(host);
      try { task = host?.taskKey?.(sid); } catch { task = undefined; }
      if (typeof host?.botWrote === "function") botWrote = (file) => { try { return host.botWrote(file) === true; } catch { return false; } };
    }
    const exists = (file) => { try { return statSync(file).isFile(); } catch { return false; } };
    const grants = sid === undefined ? [] : consent.grants(sid).filter((grant) => grant.task === task);
    const cwd = cwdOf(session);
    const blocked = decide(exec, { cwd, home, bot, grants, botWrote, exists });
    if (blocked === undefined) {
      // 推送、打 tag、发版、本地提交：交给 qiao-bot 判、出卡、等用户点（规格 §7）；宿主不在或出错时拒。
      // 规则包的撤不回清单（qiao-bot 规则包规格 §12）：宿主给，出错或认不出就当没有（只是少一份清单，内置的照旧拦）。
      let scripts = [];
      try {
        const given = bot ? host?.outwardScripts?.(sid) : undefined;
        if (Array.isArray(given)) scripts = given.filter((entry) => typeof entry?.word === "string" && /^[\p{L}\p{N}_-]{2,40}$/u.test(entry.word) && typeof entry.label === "string").slice(0, 200);
      } catch { scripts = []; }
      const hits = bot ? outwardOf(exec, { cwd, home, scripts }) : [];
      const gated = hits.length > 0 ? await gateOutward(host, exec, hits, ctx.logger) : undefined;
      return gated ?? NEXT;
    }
    ctx.logger?.warn?.(blocked.pending !== undefined ? `qiao-guard: blocked ${blocked.hit.what}` : `qiao-guard: blocked ${blocked.hit.kind} delete of ${blocked.hit.dir}`);
    // 上一个回答离问的时候太久没算（lib/asks.js ANSWER_IDLE_MS）：告诉 Bot 重新问。先看再记，记的时候会清掉。
    const late = blocked.pending !== undefined && sid !== undefined && consent.late?.(sid, task) === true;
    if (blocked.pending !== undefined && sid !== undefined) consent.stopped(sid, { ...blocked.pending, task });
    const { hit: _hit, pending: _pending, ...decision } = blocked;
    if (late) decision.reason += LATE_NOTE;
    return decision;
  };
  // 判定本身出错（第二轮复查第 5 条）：Bot 会话一律拒；别的会话照旧交给后面，但危险删除那一项单独再判一次，
  // 判不了也拒。后面的 next() 不在 try 里：它出的错照常往外抛。
  const CHECK_FAILED = "Qiao could not check this command before it ran, so it was not run. Do not run it another way; say what you meant to do and ask the user.";
  ctx.on("tools/pre-execute", async (exec, next) => {
    let decision;
    try {
      decision = await check(exec);
    } catch (error) {
      ctx.logger?.warn?.(`qiao-guard: check failed: ${error instanceof Error ? error.message : String(error)}`);
      let bot = true;
      try { bot = isBotAgent(exec?.agent); } catch { bot = true; }
      if (bot) return { kind: "deny", reason: CHECK_FAILED, info: { code: "qiao-guard/check-failed" } };
      // 只读会话（或说不清是不是只读）：一律拒，不交给后面执行（第三轮复查跟进 3）。
      let readonly = true;
      try { readonly = exec?.agent?.session !== undefined && presetOf(exec.agent.session) === READONLY_PRESET; } catch { readonly = true; }
      if (readonly) return { kind: "deny", reason: CHECK_FAILED, info: { code: "qiao-guard/check-failed" } };
      try {
        const command = exec?.arguments?.command;
        const hit = typeof command === "string" ? judgeCommand(command, { cwd: null, home, shell: SHELLS.get(String(exec?.name ?? "")) ?? "bash", windows: process.platform === "win32" }) : undefined;
        if (hit !== undefined) return { kind: "deny", reason: denyReason(hit, { windows: process.platform === "win32" }), info: { code: "qiao-guard/dangerous-delete" } };
      } catch {
        return { kind: "deny", reason: CHECK_FAILED, info: { code: "qiao-guard/check-failed" } };
      }
      decision = NEXT;
    }
    return decision === NEXT ? next() : decision;
  }, { prepend: true });
}
