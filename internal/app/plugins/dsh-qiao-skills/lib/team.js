/**
 * 团队技能：工作区管理员发布到知识库平台（kb `/v1/team-skills`，迁移 081）的技能，每个成员的 Qiao 自动同步到本机，
 * 不用各自安装（用户 2026-11-14 提的需求与三条选择：管理员发布、重名时个人的优先、成员可在本机停用）。
 *
 * - 同步：列表按 `sha256` 比对，变了的整目录取回，写进 `$DSH_HOME/team-skills/<名字>/`（先写临时目录再换上），
 *   平台上没了的删掉。本机状态记在 `$DSH_HOME/team-skills.json`：每项的摘要与版本、本机停用了哪些。
 * - 注册：每个启用的团队技能用 `skills.register` 注册成 runtime 技能（source `team`），挂在全局层。dsh 0.2.2 起
 *   个人技能（`$DSH_HOME/skills`）在预设那一层，合并目录时后面的层覆盖前面的，所以同名时个人的优先，不用另写规则。
 *   技能目录（脚本、参考资料）按 `resourceBase` 交给 dsh，和个人技能一样能读到。
 * - 停用：只记在本机状态里、撤掉注册，文件留着；平台更新后照样停用。
 * - 发布（管理员）：把一个个人技能的整个目录读出来 PUT 上去，跳过隐藏文件和常见的缓存目录；删除同理。权限由平台判断，
 *   列表里的 `can_publish` 只用来决定页面上显不显示按钮。
 *
 * 只用 Node 标准库。
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { readFrontmatter } from "./manage.js";

export const TEAM_SOURCE = "team";
/** 平台没响应就别卡着页面。 */
const REQUEST_TIMEOUT_MS = 20_000;
/** 与平台的上限一致（services/team-skills.ts），超了直接在本机拦下，说清楚原因。 */
export const MAX_FILES = 200;
export const MAX_BYTES = 5 * 1024 * 1024;
/** 发布时不带上的：隐藏文件、依赖与缓存目录。 */
const SKIP = new Set(["node_modules", "__pycache__", ".git", ".DS_Store", ".venv", "venv"]);
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 带 code 的错误，路由原样交给网页挑文案。 */
export class TeamSkillError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "TeamSkillError";
    this.code = code;
    this.details = details;
  }
}

function readState(file) {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    return {
      skills: raw && typeof raw.skills === "object" && raw.skills !== null ? raw.skills : {},
      disabled: Array.isArray(raw?.disabled) ? raw.disabled.filter((name) => typeof name === "string") : [],
    };
  } catch {
    return { skills: {}, disabled: [] };
  }
}

function writeState(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file);
}

/** 一个相对路径落到 root 里面（平台已校验过，这里再挡一次，写盘前不信任任何输入）。 */
function inside(root, path) {
  if (typeof path !== "string" || path === "" || path.startsWith("/") || path.includes("\\")) return undefined;
  const target = join(root, ...path.split("/"));
  const rel = relative(root, target);
  if (rel === "" || rel.startsWith("..") || rel.split(sep).includes("..")) return undefined;
  return target;
}

/** SKILL.md → runtime 技能定义（与 index.js 的 parseSkill 同一写法，另外认调用方式的两个字段）。 */
export function teamSkillDefinition(dir) {
  const path = join(dir, "SKILL.md");
  const raw = readFileSync(path, "utf8");
  const parsed = readFrontmatter(raw);
  if (!parsed.ok || !parsed.data.name || !parsed.data.description) throw new Error(`${path}: missing name or description`);
  const body = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "");
  const modelOff = parsed.data["disable-model-invocation"] === "true";
  const userOff = parsed.data["user-invocable"] === "false";
  return {
    name: parsed.data.name,
    description: parsed.data.description,
    path,
    source: TEAM_SOURCE,
    resourceBase: { kind: "directory", path: dir },
    content: body.replace(/^\s+/, ""),
    ...(modelOff || userOff ? { invocation: { modelInvocable: !modelOff, userInvocable: !userOff } } : {}),
  };
}

/** 读技能目录时会跳过的名字（隐藏文件、依赖与缓存目录）：本机更新技能时这些要原样留着。 */
export function isSkippedName(name) {
  return name.startsWith(".") || SKIP.has(name);
}

/**
 * 读一个技能目录准备发布：`[{ path, content(base64), executable }]`。
 * @param onFile - 每个带上的文件的 (相对路径, stat)，个人技能同步用它取修改时间。
 */
export function collectSkillFiles(root, onFile) {
  const files = [];
  let bytes = 0;
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      if (isSkippedName(name)) continue;
      const full = join(dir, name);
      const stat = lstatSync(full);
      // 技能里的软链不跟：指到技能外面的文件不该被上传，之后的更新也不该顺着它写出去。
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        walk(full);
        continue;
      }
      if (!stat.isFile()) continue;
      const content = readFileSync(full);
      bytes += content.length;
      const path = relative(root, full).split(sep).join("/");
      onFile?.(path, stat);
      files.push({
        path,
        content: content.toString("base64"),
        executable: (stat.mode & 0o111) !== 0,
      });
      if (files.length > MAX_FILES) throw new TeamSkillError("too_large", `More than ${MAX_FILES} files`, { limit_files: MAX_FILES });
      if (bytes > MAX_BYTES) throw new TeamSkillError("too_large", `More than ${MAX_BYTES} bytes`, { limit_bytes: MAX_BYTES });
    }
  };
  walk(root);
  return files;
}

/**
 * @param deps.home - 本工作区的 `$DSH_HOME`。
 * @param deps.baseUrl / deps.apiKey - 知识库平台地址（不带 `/v1`）与用户的 Key；缺一个就不同步（列表照常，团队一块为空）。
 * @param deps.register - (definition) => disposer：注册一个 runtime 技能（`scope.skills.register`）。
 * @param deps.fetch - 测试替身用。
 * @param deps.warn - 记日志。
 */
export function createTeamSkills({ home, baseUrl, apiKey, register, fetch = globalThis.fetch, warn = () => {} }) {
  const dir = join(home, "team-skills");
  const stateFile = join(home, "team-skills.json");
  const configured = typeof baseUrl === "string" && baseUrl !== "" && typeof apiKey === "string" && apiKey !== "";
  /** name → { sha256, dispose } */
  const registered = new Map();
  let canPublish = false;
  /** 平台说这个工作区有没有团队技能（个人工作区没有）；没同步过之前当有，免得页面闪一下。 */
  let available = true;
  let lastError = "";
  let syncing = null;

  async function request(method, path, body) {
    if (!configured) throw new TeamSkillError("not_configured", "Not signed in to the knowledge base");
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const response = await fetch(`${baseUrl}/v1/team-skills${path}`, {
      method,
      signal,
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let json = null;
    try {
      json = text === "" ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    if (!response.ok) {
      const code = json?.error?.code ?? `http_${response.status}`;
      throw new TeamSkillError(code, json?.error?.message ?? `HTTP ${response.status}`, json?.error?.details);
    }
    return json;
  }

  /** 按本机状态把该注册的注册上、该撤的撤掉（摘要变了的重新注册）。 */
  function applyRegistrations(state = readState(stateFile)) {
    const wanted = new Map();
    for (const [name, info] of Object.entries(state.skills)) {
      if (state.disabled.includes(name) || !existsSync(join(dir, name, "SKILL.md"))) continue;
      wanted.set(name, info.sha256);
    }
    for (const [name, entry] of registered) {
      if (wanted.get(name) === entry.sha256) continue;
      try {
        entry.dispose?.();
      } catch (error) {
        warn(`team skill ${name}: unregister: ${error?.message ?? error}`);
      }
      registered.delete(name);
    }
    for (const [name, sha256] of wanted) {
      if (registered.has(name)) continue;
      try {
        registered.set(name, { sha256, dispose: register(teamSkillDefinition(join(dir, name))) });
      } catch (error) {
        warn(`team skill ${name}: ${error?.message ?? error}`);
      }
    }
  }

  /** 把一个技能的全部文件写到临时目录，再整个换上。 */
  function install(name, files) {
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.incoming-${name}-${process.pid}-${Date.now()}`);
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    try {
      for (const file of files) {
        const target = inside(tmp, file.path);
        if (target === undefined) throw new Error(`unsafe path ${JSON.stringify(file.path)}`);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, Buffer.from(file.content, "base64"));
        if (file.executable) chmodSync(target, 0o755);
      }
      const final = join(dir, name);
      rmSync(final, { recursive: true, force: true });
      renameSync(tmp, final);
    } catch (error) {
      rmSync(tmp, { recursive: true, force: true });
      throw error;
    }
  }

  async function syncOnce() {
    const state = readState(stateFile);
    if (!configured) {
      applyRegistrations(state);
      return;
    }
    const list = await request("GET", "");
    canPublish = list?.can_publish === true;
    available = list?.enabled !== false;
    const remote = Array.isArray(list?.skills) ? list.skills.filter((one) => NAME.test(one?.name ?? "")) : [];
    const names = new Set(remote.map((one) => one.name));
    for (const summary of remote) {
      const local = state.skills[summary.name];
      if (local?.sha256 === summary.sha256 && existsSync(join(dir, summary.name, "SKILL.md"))) {
        state.skills[summary.name] = { ...local, ...pick(summary) };
        continue;
      }
      try {
        const detail = await request("GET", `/${encodeURIComponent(summary.name)}`);
        install(summary.name, Array.isArray(detail?.files) ? detail.files : []);
        state.skills[summary.name] = pick(detail);
      } catch (error) {
        warn(`team skill ${summary.name}: ${error?.message ?? error}`);
      }
    }
    for (const name of Object.keys(state.skills)) {
      if (names.has(name)) continue;
      delete state.skills[name];
      rmSync(join(dir, name), { recursive: true, force: true });
    }
    // 平台上已删掉的，本机停用记录也一起清掉；以后再发布同名的，按新的算。
    state.disabled = state.disabled.filter((name) => names.has(name));
    writeState(stateFile, state);
    applyRegistrations(state);
  }

  /** 同步一次（并发的调用合并成一次）；失败时保留本机已有的，记下原因给页面。 */
  function sync() {
    syncing ??= syncOnce()
      .then(() => {
        lastError = "";
      })
      .catch((error) => {
        lastError = String(error?.message ?? error);
        warn(`team skills sync: ${lastError}`);
        applyRegistrations();
      })
      .finally(() => {
        syncing = null;
      });
    return syncing;
  }

  return {
    dir,
    configured,
    sync,
    /** 页面用：每个团队技能的版本、作者、本机启用与否。 */
    snapshot() {
      const state = readState(stateFile);
      return {
        configured,
        available,
        canPublish,
        error: lastError,
        skills: Object.entries(state.skills)
          .map(([name, info]) => ({ name, ...info, enabled: !state.disabled.includes(name), path: join(dir, name) }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    },
    /** 本机启用 / 停用一个团队技能。 */
    setEnabled(name, enabled) {
      const state = readState(stateFile);
      if (!(name in state.skills)) throw new TeamSkillError("not_found", `No team skill ${name}`);
      state.disabled = state.disabled.filter((one) => one !== name);
      if (!enabled) state.disabled.push(name);
      writeState(stateFile, state);
      applyRegistrations(state);
    },
    /** 把本机一个技能目录发布成团队技能（同名覆盖）；名字取 SKILL.md 里的 name。 */
    async publish(skillDir) {
      let stat;
      try {
        stat = lstatSync(skillDir);
      } catch {
        throw new TeamSkillError("not_found", `No skill at ${skillDir}`);
      }
      if (!stat.isDirectory() && !stat.isSymbolicLink()) throw new TeamSkillError("single_file", "Only a skill folder can be shared");
      const parsed = readFrontmatter(readFileSync(join(skillDir, "SKILL.md"), "utf8"));
      const name = parsed.ok ? parsed.data.name : undefined;
      if (!name || !NAME.test(name)) throw new TeamSkillError("team_skill_invalid", "SKILL.md has no valid name");
      const result = await request("PUT", `/${encodeURIComponent(name)}`, { files: collectSkillFiles(skillDir) });
      await sync();
      return result;
    },
    async remove(name) {
      if (!NAME.test(name)) throw new TeamSkillError("not_found", `No team skill ${name}`);
      await request("DELETE", `/${encodeURIComponent(name)}`);
      await sync();
    },
    dispose() {
      for (const [, entry] of registered) {
        try {
          entry.dispose?.();
        } catch {
          // 插件卸载时 dsh 自己也会撤掉
        }
      }
      registered.clear();
    },
  };
}

function pick(summary) {
  return {
    sha256: summary.sha256,
    version: summary.version,
    description: summary.description,
    updatedBy: summary.updated_by ?? null,
    updatedAt: summary.updated_at,
  };
}
