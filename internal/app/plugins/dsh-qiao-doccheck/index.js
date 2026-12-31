/**
 * dsh-qiao-doccheck：Agent 会话交 .docx / .pptx 之前，宿主跑一遍确定性检查（宿主兜底规格 2026-11-25 §2）。
 *
 * 靠框架，不靠模型记得：这一轮写出了（新建或覆盖）Word / PowerPoint 文件——会话工作目录里这一轮之后改过的，
 * 加上这一轮工具参数里点名的——回合要结束时（`agent/turn-stopping`）逐个查（lib/check.js，不调模型）。
 *
 *  - 过关：不打扰，界面上什么也不加。
 *  - 不过关：把问题清单作为一条宿主消息（steer，界面上是一行折叠的上下文）交给模型，让它改一次；
 *    改完回合再要结束时再查一次。第二次还不过关就停：再给一条消息，让模型在最后的回复里如实列出没过的项，
 *    不再改、不再循环。
 *
 * 不绑定专家，任何能写文件的 Agent 会话都查（「只读」模式不查）。子代理自己的回合不查：它写的文件由父会话这一轮结束时一起查。
 *
 * Bot 会话（qiao-bot 在 globalThis[Symbol.for("qiao.bot")] 上回答）：成员在做任务单的一行时也查（Bot 规格 §41.3），
 * 一样改一次、再查一次就停；第二次还没过的项交给 qiao-bot（docCheckUnresolved），写进这一行的结果，验收和派活的
 * Bot 都看得到。不在一行上的 Bot 回合（闲聊、小巧自己汇报）不查。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { randomUUID } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";

import { checkFile } from "./lib/check.js";

export const name = "qiao-doccheck";
export const SOURCE_KIND = "qiao-doc-check";

/** 扫工作目录的范围：几层、最多看多少个目录项；跳过隐藏目录和依赖目录。 */
const SCAN_DEPTH = 4;
const SCAN_LIMIT = 4000;
const SKIP_DIRS = new Set(["node_modules", "__pycache__", "venv", ".venv", "dist", "build", "target", "Library"]);
/** 文件系统的 mtime 精度和时钟误差：这一轮开始前这么久之内改的也算。 */
const SLACK_MS = 2000;

const OFFICE = new Set([".docx", ".pptx"]);

const botHost = () => globalThis[Symbol.for("qiao.bot")];

function isBotSession(sessionId) {
  if (sessionId === undefined) return false;
  try {
    return botHost()?.isBotSession?.(sessionId) === true;
  } catch {
    return false;
  }
}

/** Bot 会话这次不查的项（qiao-bot 轻框架里关着的格式习惯）；不是 Bot 会话、老的 qiao-bot 都是空的。 */
function skipFor(sessionId) {
  if (!isBotSession(sessionId)) return [];
  try {
    const skip = botHost()?.docCheckSkip?.(sessionId);
    return Array.isArray(skip) ? skip : [];
  } catch {
    return [];
  }
}

/** 这个 Bot 会话现在在做任务单的一行（qiao-bot 回答；老的 qiao-bot 不认识就当不在）。 */
function onBotRow(sessionId) {
  try {
    return botHost()?.docCheckRow?.(sessionId) === true;
  } catch {
    return false;
  }
}

function isOffice(path) {
  return OFFICE.has(extname(path).toLowerCase()) && !basename(path).startsWith("~$");
}

/** 工作目录里 since 之后改过的 docx / pptx（有界：层数、目录项数）。 */
export function recentOfficeFiles(root, since) {
  const out = [];
  if (typeof root !== "string" || root === "") return out;
  let seen = 0;
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (++seen > SCAN_LIMIT) return;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < SCAN_DEPTH && !entry.name.startsWith(".") && !SKIP_DIRS.has(entry.name)) walk(path, depth + 1);
      } else if (entry.isFile() && isOffice(entry.name)) {
        try {
          if (statSync(path).mtimeMs >= since) out.push(path);
        } catch { /* 刚被删掉 */ }
      }
    }
  };
  walk(root, 0);
  return out;
}

/** 工具参数里点名的 docx / pptx 路径（任何一层的字符串值）。 */
export function officePathsIn(value, cwd, into = new Set(), depth = 0) {
  if (depth > 6 || value === null || value === undefined) return into;
  if (typeof value === "string") {
    const text = value.trim();
    if (text.length < 300 && !text.includes("\n") && isOffice(text)) {
      if (isAbsolute(text)) into.add(text);
      else if (typeof cwd === "string" && cwd !== "") into.add(resolve(cwd, text));
    }
    return into;
  }
  if (Array.isArray(value)) {
    for (const item of value) officePathsIn(item, cwd, into, depth + 1);
    return into;
  }
  if (typeof value === "object") for (const item of Object.values(value)) officePathsIn(item, cwd, into, depth + 1);
  return into;
}

function label(path, cwd) {
  if (typeof cwd === "string" && cwd !== "") {
    const rel = relative(cwd, path);
    if (!rel.startsWith("..") && !isAbsolute(rel)) return rel;
  }
  return path;
}

function listing(results, cwd) {
  return results.map(({ path, issues }) => `${label(path, cwd)}:\n${issues.map((item) => `- ${item.message}`).join("\n")}`).join("\n");
}

export function fixMessage(results, cwd) {
  return "Qiao checked the Word / PowerPoint files written in this turn before delivery and found problems:\n" +
    `${listing(results, cwd)}\n` +
    "Fix these in the files now (one round), then finish your reply as usual. If an item is intended, leave it and say why in your reply.";
}

export function reportMessage(results, cwd) {
  return "Qiao checked the files again after your fix and these items still fail:\n" +
    `${listing(results, cwd)}\n` +
    "Do not change the files again. In your final reply, list these unresolved items plainly for the user.";
}

/** 宿主消息：一条带来源的 user 消息（dsh-llm 的 createUserMessage 同样的形状），界面上是一行折叠的上下文。 */
export function hostMessage(text) {
  const message = {
    role: "user",
    content: [{ type: "text", text }],
    source: { kind: SOURCE_KIND, form: "snapshot", sections: [{ name: SOURCE_KIND, text }] },
    id: randomUUID(),
  };
  const freeze = (value) => {
    if (value !== null && typeof value === "object") {
      for (const item of Object.values(value)) freeze(item);
      Object.freeze(value);
    }
    return value;
  };
  return freeze(message);
}

/**
 * 一个会话一轮的检查状态。纯逻辑，测试直接调。
 * @param deps.check - (path) => issues | undefined（默认 lib/check.js）。
 * @param deps.now - 时钟。
 */
export function createDocCheck({ check = checkFile, now = () => Date.now() } = {}) {
  const turns = new Map();
  const state = (id, turn) => {
    let current = turns.get(id);
    if (current === undefined || current.turn !== turn) {
      current = { turn, since: now() - SLACK_MS, paths: new Set(), round: 0 };
      turns.set(id, current);
    }
    return current;
  };
  return {
    /** 这一轮开始（取到一条消息）。 */
    begin(id, turn) {
      state(id, turn);
    },
    /** 一次工具调用的参数。 */
    noteArguments(id, args, cwd) {
      const current = turns.get(id);
      if (current !== undefined) officePathsIn(args, cwd, current.paths);
    },
    /**
     * 回合要结束了。
     * @param skip - 这次不查的项：issue 的 code，或只对一种文件的「code:.扩展名」（qiao-bot 轻框架关着的格式习惯，docCheckSkip）。
     * @returns 要交给模型的消息文字，或 undefined（不打扰）。
     */
    stopping(id, turn, cwd, skip = []) {
      const current = state(id, turn);
      if (current.round >= 2) return undefined;
      const candidates = new Set(recentOfficeFiles(cwd, current.since));
      for (const path of current.paths) {
        try {
          if (statSync(path).mtimeMs >= current.since) candidates.add(path);
        } catch { /* 没写出来 */ }
      }
      const results = [];
      for (const path of [...candidates].sort()) {
        const found = check(path);
        const ext = extname(path).toLowerCase();
        const issues = Array.isArray(found) && skip.length > 0 ? found.filter((item) => !skip.includes(item.code) && !skip.includes(`${item.code}:${ext}`)) : found;
        if (Array.isArray(issues) && issues.length > 0) results.push({ path, issues });
      }
      if (results.length === 0) {
        if (current.round === 1) current.round = 2;
        return undefined;
      }
      current.round += 1;
      if (current.round === 2) current.unresolved = results;
      return current.round === 1 ? fixMessage(results, cwd) : reportMessage(results, cwd);
    },
    /** 第二次还没过的那些（{ path, issues }[]），没有就是 undefined。 */
    unresolved(id) {
      return turns.get(id)?.unresolved;
    },
    forget(id) {
      turns.delete(id);
    },
  };
}

export function apply(ctx) {
  const warn = (message) => ctx.logger?.warn?.(`qiao-doccheck: ${message}`);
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
  const checks = createDocCheck();
  // `starting`：回合开头取到消息时。Bot 会话那时还认不出在做哪一行（qiao-bot 读到开头那条消息、
  // pre-step 认领触发之后才知道），先照常记下这一轮从什么时候起、写了哪些文件；查不查到回合要结束时再问。
  const skip = (agent, starting = false) => {
    const session = agent?.session;
    if (session === undefined) return true;
    if (session.header?.origin === "subagent") return true;
    // Bot 会话只在做一行时查（Bot 规格 §41.3）。
    if (isBotSession(session.id ?? agent.id)) return starting ? false : !onBotRow(session.id ?? agent.id);
    // 改不了文件的会话（「只读」模式，dsh-qiao-guard 会拒 write）：这一轮改过的 docx / pptx 不是它写的
    // （用户自己在 Word 里存的），也没法让它改。
    try {
      if (globalThis[Symbol.for("qiao.guard")]?.denies?.({ name: "write", agent }) === true) return true;
    } catch { /* 问不到就照常查 */ }
    return false;
  };
  ctx.on("agent/inbox/claimed", ({ agent, turn }) => {
    if (!skip(agent, true)) checks.begin(agent.session.id, turn);
  });
  ctx.on("tools/result", (exec) => {
    try {
      const agent = exec?.agent;
      if (agent === undefined) return;
      // 子代理写的文件记到父会话（同一个工作目录时扫描本来也能看到）。
      const session = agent.session;
      const owner = session?.header?.origin === "subagent" ? session.header.parentSession : session?.id;
      if (typeof owner === "string") checks.noteArguments(owner, exec.arguments, cwdOf(session));
    } catch (error) {
      warn(`arguments: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  ctx.on("agent/turn-stopping", ({ agent, turn, signal }) => {
    if (skip(agent) || signal?.aborted) return;
    let text;
    try {
      text = checks.stopping(agent.session.id, turn, cwdOf(agent.session), skipFor(agent.session.id));
    } catch (error) {
      warn(`check: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (text === undefined) return;
    agent.steer(hostMessage(text));
    // 第二次还没过：Bot 的这一行记下没过的项。
    const left = checks.unresolved(agent.session.id);
    if (left !== undefined && isBotSession(agent.session.id)) {
      try {
        botHost()?.docCheckUnresolved?.(agent.session.id, left.map(({ path, issues }) => ({ path, file: label(path, cwdOf(agent.session)), issues: issues.map((item) => item.message) })));
      } catch (error) {
        warn(`row: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });
  ctx.on("agent/disposed", ({ agent }) => checks.forget(agent?.session?.id));
}
