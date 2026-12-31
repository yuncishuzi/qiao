/**
 * 个人技能同步：本工作区「我的技能」（`$DSH_HOME/skills` 与 `skills-disabled`）经知识库平台（kb `/v1/personal-skills`，
 * 迁移 109）同步到本人在同一工作区的其他电脑和云电脑（kb spec §37.11 第 4 条，用户 2026-11-24 定：上云同步、默认开）。
 *
 * 三方比对：本机的摘要 L、平台上的 R、上次同步时两边一致的 B（记在 `$DSH_HOME/skills-sync.json`）。摘要与平台同一算法
 * （按路径排序，`path \0 executable \0 base64 \0`），同样跳过隐藏文件和依赖、缓存目录（team.js collectSkillFiles）。
 *
 * - L = R：记下 B。
 * - 只有一边变了（另一边还是 B）：把变了的那边带过去（上传带 `base_sha256`，平台上被别的设备抢先改了就回 409，下一轮再比）。
 * - 两边都变了：修改时间新的那份留下，另一份的文件存到 `skills-sync-trash/<名字>-<时间>/`，页面上说一声。
 * - 一边删了、另一边还是 B：删除跟过去。本机这边不直接删，整项挪进 `skills-sync-trash`。一边删了、另一边改过：留改过的。
 *   一轮里要删平台上一大半（≥3 个）、或整个 skills 目录都没了：当成出事了（存档没恢复、目录被清），不删平台上的，从平台装回来。
 * - 本机更新是整份换：平台给的文件先全写进旁边的临时目录，再把旧目录换下来、新目录换上去，中途出错旧的原样不动。
 *   同步范围外的东西（`node_modules`、`.venv` 之类本机装的依赖、隐藏文件、技能里的软链）从旧目录挪进新目录。
 * - 技能里的软链不跟：不上传，也不顺着它写。平台返回的列表不是预期的格式（代理页之类）当出错，整轮不动；
 *   一轮里要把本机 ≥3 个且过半的技能挪进回收站，也当出事了，一个都不挪。同步状态按账号记，换了账号当第一次同步。
 * - 平台报错（限流、5xx、路径太长）的那一版记下来，隔 1 小时或手动同步时再试，不是每一轮都重传；冲突的备份每个版本只留一次。
 *
 * 不同步的：软链进来的技能（指向本机别处的安装，比如 superpowers）、名字重复的第二项、格式不对的、超过 200 个文件或 5 MB 的、
 * 本机设成「不同步」的（只是这台不参与，平台和别的设备不动）。不是 Mac 的设备上，看起来只能在 Mac 上用的技能
 * （osascript、pbcopy、/Applications/ 等）新出现时不装，页面上列出来，可以「仍然装到这里」。
 *
 * 平台还没上线这个接口（404）时安静地当没有这个功能。
 *
 * 只用 Node 标准库。
 */
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { readFrontmatter } from "./manage.js";
import { collectSkillFiles, isSkippedName } from "./team.js";

const REQUEST_TIMEOUT_MS = 20_000;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** 页面上最近的几件事（冲突、删除、装回来）。 */
const MAX_EVENTS = 20;
/** 回收站里最多留几份。 */
const MAX_TRASH = 30;
/** 平台报错的那一版隔多久再试（手动同步不等）。 */
const RETRY_MS = 60 * 60 * 1000;
/** 同步范围外多出来的名字最多找几个空位（<名字>-1、-2 …）。 */
const MAX_SUFFIX = 20;
/** 看起来只能在 Mac 上用：AppleScript、剪贴板、Spotlight、打开 .app、本机用户目录等。 */
const MAC_ONLY = /\bosascript\b|\bpbcopy\b|\bpbpaste\b|\bmdfind\b|\bopen\s+-a\s|\/Applications\/|~\/Library\/|\/Users\/[^/\s]+\/|\bdefaults\s+(?:read|write)\b|\bscreencapture\b/;

export class PersonalSyncError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = "PersonalSyncError";
    this.code = code;
    this.details = details;
  }
}

/** 与平台 prepareTeamSkill 同一算法。 */
export function skillSha256(files) {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const hash = createHash("sha256");
  for (const file of sorted) hash.update(`${file.path}\0${file.executable ? 1 : 0}\0${file.content}\0`);
  return hash.digest("hex");
}

/** 文件里有没有只能在 Mac 上用的写法（只看文本文件）。 */
export function looksMacOnly(files) {
  for (const file of files) {
    const bytes = Buffer.from(file.content, "base64");
    if (bytes.includes(0)) continue;
    if (MAC_ONLY.test(bytes.toString("utf8"))) return true;
  }
  return false;
}

function readState(file) {
  let raw = {};
  try {
    raw = JSON.parse(readFileSync(file, "utf8")) ?? {};
  } catch {
    raw = {};
  }
  const strings = (value) => (Array.isArray(value) ? value.filter((one) => typeof one === "string") : []);
  const object = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
  return {
    enabled: raw.enabled !== false,
    skills: object(raw.skills),
    excluded: strings(raw.excluded),
    included: strings(raw.included),
    failed: object(raw.failed),
    macOnly: object(raw.macOnly),
    backedUp: object(raw.backedUp),
    account: typeof raw.account === "string" && raw.account !== "" ? raw.account : null,
    events: Array.isArray(raw.events) ? raw.events.slice(0, MAX_EVENTS) : [],
    lastSyncAt: typeof raw.lastSyncAt === "string" ? raw.lastSyncAt : null,
  };
}

function writeState(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(tmp, file);
}

/** 一个相对路径落到 root 里面（写盘前不信任任何输入）。 */
function inside(root, path) {
  if (typeof path !== "string" || path === "" || path.startsWith("/") || path.includes("\\")) return undefined;
  const target = join(root, ...path.split("/"));
  const rel = relative(root, target);
  if (rel === "" || rel.startsWith("..") || rel.split(sep).includes("..")) return undefined;
  return target;
}

/** 同步状态属于哪个账号：外壳给的工作区 id 与账号名（`QIAO_ACCOUNT`）；都没有就不比。 */
export function accountKey(raw) {
  try {
    const value = JSON.parse(raw ?? "");
    const org = typeof value?.orgId === "string" ? value.orgId : "";
    const name = typeof value?.name === "string" ? value.name : "";
    return org === "" && name === "" ? null : `${org}|${name}`;
  } catch {
    return null;
  }
}

function stamp(now) {
  return new Date(now).toISOString().replace(/[:.]/g, "-");
}

/**
 * @param deps.home - 本工作区的 `$DSH_HOME`。
 * @param deps.baseUrl / deps.apiKey - 知识库平台地址（不带 `/v1`）与用户的 Key；缺一个就不同步。
 * @param deps.platform - 默认 process.platform（测试替身用）。
 * @param deps.account - 当前账号的标识（默认读 `QIAO_ACCOUNT`）；和状态文件里记的不一样就当第一次同步。
 * @param deps.fetch / deps.now / deps.warn - 测试替身、记日志。
 */
export function createPersonalSync({ home, baseUrl, apiKey, platform = process.platform, fetch = globalThis.fetch, now = Date.now, warn = () => {}, account = accountKey(process.env.QIAO_ACCOUNT) }) {
  const skillsDir = join(home, "skills");
  const disabledDir = join(home, "skills-disabled");
  const stateFile = join(home, "skills-sync.json");
  const trashDir = join(home, "skills-sync-trash");
  const configured = typeof baseUrl === "string" && baseUrl !== "" && typeof apiKey === "string" && apiKey !== "";
  /** 平台有没有这个接口；没同步过之前当有。 */
  let available = true;
  let lastError = "";
  let syncing = null;
  let again = false;
  /** 下一轮不等重试间隔（手动同步、刚改了开关）。 */
  let retryNow = false;
  let retryThisRound = false;
  /** 这一轮要让页面看到的问题（第一条放进 lastError）。 */
  let notes = [];
  let holdNote = "";
  /**
   * 平台说这个工作区不能上传（feature_not_available / feature.cloud_sync，知识库迁移 155：Free）的时刻；之后半小时不再上传，
   * 只从平台下载（列表、下载照旧）。半小时后再试一次（开了订阅就恢复）；重启也会再试。
   */
  let lockedAt = 0;
  const LOCKED_RETRY_MS = 30 * 60 * 1000;
  const uploadsLocked = () => lockedAt !== 0 && now() - lockedAt < LOCKED_RETRY_MS;
  /** 名字 → 上一轮扫到的本机状态（页面用；还没同步过时页面第一次要时扫一遍）。 */
  let lastLocal = null;

  async function request(method, path, body) {
    const response = await fetch(`${baseUrl}/v1/personal-skills${path}`, {
      method,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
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
      throw new PersonalSyncError(code, json?.error?.message ?? `HTTP ${response.status}`, { ...(json?.error?.details ?? {}), status: response.status });
    }
    return json;
  }

  /**
   * 扫本机：名字 → `{ name, root, id, path, kind: "dir" | "file", files, sha256, mtime }`，
   * 或不同步的 `{ name, skip: "link" | "too_large" | "unreadable" }`。格式不对、没有合法名字的、同名的第二项不列。
   */
  function scanLocal(state) {
    const items = new Map();
    for (const root of [skillsDir, disabledDir]) {
      let names = [];
      try {
        names = readdirSync(root).sort((a, b) => a.localeCompare(b));
      } catch {
        continue;
      }
      for (const id of names) {
        if (id.startsWith(".")) continue;
        // 上次同步过的项这次读不出名字（正在改、frontmatter 暂时坏了）：留在原名下，不上传也不算删掉。
        const known = Object.entries(state.skills).find(([key, one]) => (typeof one?.id === "string" ? one.id : key) === id)?.[0];
        const unreadable = (path) => {
          if (known !== undefined && !items.has(known)) items.set(known, { name: known, root, id, path, skip: "unreadable" });
        };
        const path = join(root, id);
        let link;
        let stat;
        try {
          link = lstatSync(path);
          stat = statSync(path);
        } catch {
          continue;
        }
        const kind = stat.isDirectory() ? "dir" : stat.isFile() && id.endsWith(".md") ? "file" : null;
        if (kind === null) continue;
        const skillFile = kind === "dir" ? join(path, "SKILL.md") : path;
        let name;
        try {
          const parsed = readFrontmatter(readFileSync(skillFile, "utf8"));
          name = parsed.ok ? parsed.data.name : undefined;
        } catch {
          unreadable(path);
          continue;
        }
        if (typeof name !== "string" || !NAME.test(name) || name.length > 64) {
          unreadable(path);
          continue;
        }
        // 同名的第二项 dsh 本来就不用（目录里后面的被盖住），也不同步。
        if (items.has(name)) continue;
        if (link.isSymbolicLink()) {
          items.set(name, { name, root, id, path, skip: "link" });
          continue;
        }
        let mtime = 0;
        let files;
        try {
          if (kind === "dir") {
            files = collectSkillFiles(path, (_rel, fileStat) => {
              mtime = Math.max(mtime, fileStat.mtimeMs);
            });
          } else {
            mtime = stat.mtimeMs;
            files = [{ path: "SKILL.md", content: readFileSync(path).toString("base64"), executable: false }];
          }
        } catch (error) {
          items.set(name, { name, root, id, path, skip: error?.code === "too_large" ? "too_large" : "unreadable" });
          continue;
        }
        // Windows 没有可执行位：按上次同步时平台说的算，免得和 Mac 来回改。
        if (platform === "win32") {
          const exec = new Set(Array.isArray(state.skills[name]?.exec) ? state.skills[name].exec : []);
          files = files.map((file) => ({ ...file, executable: exec.has(file.path) }));
        }
        items.set(name, { name, root, id, path, kind, files, sha256: skillSha256(files), mtime });
      }
    }
    return items;
  }

  function event(state, kind, name, extra = {}) {
    state.events.unshift({ kind, name, at: new Date(now()).toISOString(), ...extra });
    state.events = state.events.slice(0, MAX_EVENTS);
  }

  function pruneTrash() {
    let entries;
    try {
      entries = readdirSync(trashDir).sort();
    } catch {
      return;
    }
    for (const old of entries.slice(0, Math.max(0, entries.length - MAX_TRASH))) rmSync(join(trashDir, old), { recursive: true, force: true });
  }

  /** 把一份文件写进回收站（冲突时留下没被选中的那份）。 */
  function backupFiles(name, files) {
    const target = join(trashDir, `${stamp(now())}-${name}`);
    writeFiles(target, files);
    pruneTrash();
    return target;
  }

  /** 整项挪进回收站（别的设备删掉了它）。 */
  function moveToTrash(local) {
    mkdirSync(trashDir, { recursive: true });
    const target = join(trashDir, `${stamp(now())}-${local.id}`);
    try {
      renameSync(local.path, target);
    } catch {
      // 跨卷之类挪不动：复制一份再删。
      cpSync(local.path, target, { recursive: true });
      rmSync(local.path, { recursive: true, force: true });
    }
    pruneTrash();
    return target;
  }

  function writeFiles(root, files) {
    mkdirSync(root, { recursive: true });
    const realRoot = realpathSync(root);
    for (const file of files) {
      const target = inside(root, file.path);
      if (target === undefined) throw new Error(`unsafe path ${JSON.stringify(file.path)}`);
      mkdirSync(dirname(target), { recursive: true });
      // 不顺着软链写出去：上一级的真实位置要还在 root 里，目标本身也不能是软链。
      const parent = realpathSync(dirname(target));
      if (parent !== realRoot && !parent.startsWith(realRoot + sep)) throw new Error(`unsafe path ${JSON.stringify(file.path)}`);
      try {
        if (lstatSync(target).isSymbolicLink()) throw new Error(`unsafe path ${JSON.stringify(file.path)}`);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      writeFileSync(target, Buffer.from(file.content, "base64"));
      if (platform !== "win32") chmodSync(target, file.executable ? 0o755 : 0o644);
    }
  }

  /** 旧目录里同步范围外的东西（本机装的依赖、隐藏文件、软链）挪进新目录；新目录那个位置已有东西的不动。 */
  function carryOver(from, to, rel, tracked, moved) {
    for (const name of readdirSync(join(from, ...rel))) {
      const path = [...rel, name];
      const source = join(from, ...path);
      const target = join(to, ...path);
      try {
        const stat = lstatSync(source);
        const real = !stat.isSymbolicLink() && stat.isDirectory();
        if (real && !isSkippedName(name)) {
          carryOver(from, to, path, tracked, moved);
          continue;
        }
        if (!real && !isSkippedName(name) && tracked.has(path.join("/"))) continue;
        let taken = true;
        try {
          lstatSync(target);
        } catch {
          taken = false;
        }
        if (taken) continue;
        mkdirSync(dirname(target), { recursive: true });
        renameSync(source, target);
        moved.push([source, target]);
      } catch {
        // 这一项挪不动（新目录那个位置是文件之类）：不带过去。
      }
    }
  }

  /** 旧目录挪到一边，新目录换上去；换不成就原样放回。 */
  function swapDir(target, tmp, tracked) {
    const old = `${tmp}.old`;
    rmSync(old, { recursive: true, force: true });
    renameSync(target, old);
    const moved = [];
    try {
      carryOver(old, tmp, [], tracked, moved);
      renameSync(tmp, target);
    } catch (error) {
      for (const [source, dest] of moved.reverse()) {
        try {
          renameSync(dest, source);
        } catch {
          // 放不回去的留在临时目录里，下面整个删之前旧目录先复位。
        }
      }
      try {
        renameSync(old, target);
      } catch {
        // 复位不了就留着 .old，不删。
        throw error;
      }
      throw error;
    }
    rmSync(old, { recursive: true, force: true });
  }

  /** 名字对应的目录已经有东西（别的技能、格式不对的）：换一个空位，不挪开别人的。 */
  function freeDir(root, name) {
    const used = (id) => [skillsDir, disabledDir].some((dir) => existsSyncLink(join(dir, id)));
    for (let n = 0; n <= MAX_SUFFIX; n += 1) {
      const id = n === 0 ? name : `${name}-${n}`;
      if (!used(id)) return join(root, id);
    }
    throw new Error(`no free directory for ${name}`);
  }

  function existsSyncLink(path) {
    try {
      lstatSync(path);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 把平台上的一份装到本机：全写进临时目录再换上，出错旧的不动；返回装在哪个目录名下。
   * 单文件技能（`x.md`）平台上只有 SKILL.md 时照旧写回单文件，多了别的文件就改成文件夹。
   */
  function installRemote(name, files, local) {
    if (files.length === 0 || !files.some((file) => file.path === "SKILL.md")) throw new Error("no SKILL.md");
    for (const file of files) if (inside(join(skillsDir, name), file.path) === undefined) throw new Error(`unsafe path ${JSON.stringify(file.path)}`);
    if (local?.kind === "file" && files.length === 1) {
      const tmp = `${local.path}.${process.pid}.tmp`;
      try {
        writeFileSync(tmp, Buffer.from(files[0].content, "base64"));
        renameSync(tmp, local.path);
      } catch (error) {
        rmSync(tmp, { force: true });
        throw error;
      }
      return local.id;
    }
    const root = local?.root ?? skillsDir;
    const target = local?.kind === "dir" ? local.path : freeDir(root, name);
    const tmp = join(dirname(target), `.incoming-${basename(target)}-${process.pid}`);
    rmSync(tmp, { recursive: true, force: true });
    try {
      writeFiles(tmp, files);
      if (local?.kind === "dir") swapDir(target, tmp, new Set(local.files.map((file) => file.path)));
      else renameSync(tmp, target);
    } catch (error) {
      rmSync(tmp, { recursive: true, force: true });
      throw error;
    }
    // 单文件改成了文件夹：新的装好了才删旧的那个文件。
    if (local?.kind === "file") unlinkSync(local.path);
    return basename(target);
  }

  function record(state, name, sha256, files, id) {
    state.skills[name] = { sha256, exec: files.filter((file) => file.executable).map((file) => file.path), ...(id !== undefined ? { id } : state.skills[name]?.id !== undefined ? { id: state.skills[name].id } : {}) };
    delete state.failed[name];
  }

  /** 上次被拒的那一版现在还不该再传：内容没变，且不是「过一阵再试」的那种错（限流、5xx、额度），或还没到时间。 */
  function blocked(state, local) {
    const failed = state.failed[local.name];
    if (failed?.sha256 !== local.sha256) return false;
    const code = String(failed.code ?? "");
    const transient = !code.startsWith("personal_skill_") || code === "personal_skill_limit_reached";
    if (!transient) return true;
    return !(retryThisRound || now() - (Number(failed.at) || 0) >= RETRY_MS);
  }

  /** 这一版没传上去：记下版本与原因（页面显示），到点再试。 */
  function fail(state, local, error) {
    const code = String(error?.code ?? "") || "network_error";
    state.failed[local.name] = { sha256: local.sha256, code, at: now(), ...(error?.details?.path ? { path: error.details.path } : {}) };
    return code;
  }

  async function upload(state, local, base) {
    if (blocked(state, local)) return false;
    if (uploadsLocked()) return false;
    try {
      const saved = await request("PUT", `/${encodeURIComponent(local.name)}`, { files: local.files, base_sha256: base ?? null });
      record(state, local.name, saved?.sha256 ?? local.sha256, local.files, local.id);
      return true;
    } catch (error) {
      const code = String(error?.code ?? "");
      if (code === "insufficient_scope") throw error;
      if (code === "feature_not_available") {
        lockedAt = now();
        return false;
      }
      if (code === "personal_skill_conflict") return false; // 别的设备刚改过：下一轮重新比
      const recorded = fail(state, local, error);
      if (!recorded.startsWith("personal_skill_")) {
        notes.push(`${local.name}: ${error?.message ?? recorded}`);
        warn(`personal skill ${local.name}: ${error?.message ?? recorded}`);
      }
      return false;
    }
  }

  async function fetchRemote(name) {
    const detail = await request("GET", `/${encodeURIComponent(name)}`);
    return { sha256: detail?.sha256, files: Array.isArray(detail?.files) ? detail.files : [], updatedAt: detail?.updated_at };
  }

  async function syncOnce() {
    const state = readState(stateFile);
    notes = [];
    holdNote = "";
    if (!configured || !state.enabled) {
      lastLocal = scanLocal(state);
      return;
    }
    // 换了账号：另一个账号的 B 不能用，当第一次同步（两边不一样按冲突处理，不会当成谁删了）。
    if (account !== null && state.account !== null && state.account !== account) {
      state.skills = {};
      state.failed = {};
      state.macOnly = {};
      state.backedUp = {};
      state.events = [];
    }
    if (account !== null) state.account = account;
    let list;
    try {
      list = await request("GET", "");
    } catch (error) {
      if (error.details?.status === 404) {
        available = false; // 平台还没有这个接口
        lastLocal = scanLocal(state);
        return;
      }
      throw error;
    }
    // 不是 `{ skills: [...] }`（代理的错误页、空响应）：不能当成平台上一个都没有。
    if (list === null || typeof list !== "object" || !Array.isArray(list.skills)) throw new PersonalSyncError("bad_response", "The skills list from the platform is not in the expected format");
    available = true;
    const remote = new Map(list.skills.filter((one) => NAME.test(one?.name ?? "")).map((one) => [one.name, one]));
    const local = scanLocal(state);
    lastLocal = local;
    const excluded = new Set(state.excluded);
    const startExcluded = new Set(state.excluded);
    const startIncluded = new Set(state.included);

    // 本机一下少了一大片（或 skills 目录整个没了）：不把删除带到平台上。
    const deletions = [...remote.values()].filter((one) => !excluded.has(one.name) && !local.has(one.name) && state.skills[one.name]?.sha256 === one.sha256);
    const based = Object.keys(state.skills).length;
    const hold = deletions.length > 0 && (!existsSync(skillsDir) || (deletions.length >= 3 && deletions.length * 2 > based));
    if (hold) warn(`personal skills: ${deletions.length} of ${based} synced skills are gone here; restoring them instead of deleting`);
    // 反过来：平台上一下少了一大片，也不把本机的挪进回收站。
    const removals = [...local.values()].filter((one) => !one.skip && !excluded.has(one.name) && !remote.has(one.name) && state.skills[one.name]?.sha256 === one.sha256);
    const holdTrash = removals.length >= 3 && removals.length * 2 > based;
    if (holdTrash) {
      holdNote = `${removals.length} of ${based} synced skills are gone on the platform; kept them here instead of moving them to the trash`;
      warn(`personal skills: ${holdNote}`);
      notes.push(holdNote);
    }

    for (const name of new Set([...local.keys(), ...remote.keys()])) {
      if (excluded.has(name)) continue;
      const L = local.get(name);
      const R = remote.get(name);
      const B = state.skills[name]?.sha256;
      if (L?.skip) continue;
      try {
        if (L && R) {
          if (L.sha256 === R.sha256) record(state, name, R.sha256, L.files, L.id);
          else if (L.sha256 === B) {
            const got = await fetchRemote(name);
            const id = installRemote(name, got.files, L);
            record(state, name, got.sha256, got.files, id);
          } else if (R.sha256 === B) await upload(state, L, B);
          else if (!blocked(state, L)) {
            // 两边都改过：新的留下，另一份进回收站。
            const got = await fetchRemote(name);
            const key = `${L.sha256}:${got.sha256}`;
            if (L.mtime >= Date.parse(got.updatedAt ?? R.updated_at ?? 0)) {
              // 同一对版本只备份一次：上传失败后下一轮再来不再多存一份。
              const backup = state.backedUp[name]?.key === key ? state.backedUp[name].backup : backupFiles(name, got.files);
              state.backedUp[name] = { key, backup };
              if (await upload(state, L, got.sha256)) {
                event(state, "conflict", name, { kept: "here", backup });
                delete state.backedUp[name];
              }
            } else {
              const backup = backupFiles(name, L.files);
              const id = installRemote(name, got.files, L);
              record(state, name, got.sha256, got.files, id);
              event(state, "conflict", name, { kept: "other", backup });
            }
          }
        } else if (L) {
          if (B !== undefined && L.sha256 === B) {
            // 别的设备删掉了，这里没改过：挪进回收站（一下少一大片时不动，见上面）。
            if (holdTrash) continue;
            const backup = moveToTrash(L);
            delete state.skills[name];
            event(state, "removed", name, { backup });
          } else await upload(state, L, null);
        } else if (R) {
          if (B !== undefined && R.sha256 === B && !hold) {
            // 这里删掉了，平台上还是上次那份：平台上也删。
            try {
              await request("DELETE", `/${encodeURIComponent(name)}?base_sha256=${R.sha256}`);
            } catch (error) {
              if (error.code !== "personal_skill_not_found" && error.code !== "personal_skill_conflict") throw error;
            }
            delete state.skills[name];
          } else {
            const known = state.macOnly[name];
            const included = state.included.includes(name);
            if (platform !== "darwin" && B === undefined && !included && known === R.sha256) continue;
            const got = await fetchRemote(name);
            if (platform !== "darwin" && B === undefined && !included && looksMacOnly(got.files)) {
              state.macOnly[name] = got.sha256;
              continue;
            }
            delete state.macOnly[name];
            const id = installRemote(name, got.files, undefined);
            record(state, name, got.sha256, got.files, id);
            if (hold) event(state, "restored", name);
          }
        }
      } catch (error) {
        if (error?.code === "insufficient_scope") throw error;
        notes.push(`${name}: ${error?.message ?? error}`);
        warn(`personal skill ${name}: ${error?.message ?? error}`);
      }
    }
    for (const name of Object.keys(state.skills)) if (!local.has(name) && !remote.has(name)) delete state.skills[name];
    for (const name of Object.keys(state.macOnly)) if (!remote.has(name) || local.has(name)) delete state.macOnly[name];
    for (const name of Object.keys(state.failed)) if (!local.has(name)) delete state.failed[name];
    for (const name of Object.keys(state.backedUp)) if (!local.has(name)) delete state.backedUp[name];
    state.lastSyncAt = new Date(now()).toISOString();
    // 这一轮进行中页面又改了开关（update）：以磁盘上的为准，别盖掉；刚设成不同步/仍然装的，这一轮记下的结果作废。
    const fresh = readState(stateFile);
    for (const name of fresh.excluded) {
      if (startExcluded.has(name)) continue;
      delete state.skills[name];
      delete state.failed[name];
      delete state.backedUp[name];
    }
    for (const name of fresh.included) if (!startIncluded.has(name)) delete state.macOnly[name];
    state.enabled = fresh.enabled;
    state.excluded = fresh.excluded;
    state.included = fresh.included;
    writeState(stateFile, state);
    lastLocal = scanLocal(state);
  }

  /** 同步一次；进行中又被叫到（比如刚写完一个技能）就在这一轮之后再来一轮。 */
  function sync(options) {
    if (options?.manual === true) retryNow = true;
    if (syncing) {
      again = true;
      return syncing;
    }
    syncing = (async () => {
      do {
        again = false;
        retryThisRound = retryNow;
        retryNow = false;
        try {
          await syncOnce();
          lastError = notes[0] ?? "";
        } catch (error) {
          lastError = String(error?.message ?? error);
          warn(`personal skills sync: ${lastError}`);
        }
      } while (again);
    })().finally(() => {
      syncing = null;
    });
    return syncing;
  }

  function update(change) {
    const state = readState(stateFile);
    change(state);
    writeState(stateFile, state);
  }

  return {
    configured,
    sync,
    /**
     * 页面用：总开关、上次同步、每个技能的同步状态（名字 → `synced | pending | off | link | too_large | unreadable | failed`）、
     * 没装到这里的只能在 Mac 上用的技能、最近的冲突与删除。
     */
    snapshot() {
      const state = readState(stateFile);
      lastLocal ??= scanLocal(state);
      const skills = {};
      for (const [name, item] of lastLocal) {
        if (state.excluded.includes(name)) skills[name] = { status: "off" };
        else if (item.skip) skills[name] = { status: item.skip };
        else if (state.failed[name]?.sha256 === item.sha256) skills[name] = { status: "failed", code: state.failed[name].code, path: state.failed[name].path ?? "" };
        else if (state.skills[name]?.sha256 === item.sha256) skills[name] = { status: "synced" };
        else skills[name] = { status: "pending" };
      }
      return {
        configured,
        available,
        enabled: state.enabled,
        error: lastError,
        hold: holdNote,
        // 不能上传（需要订阅）：页面说「技能同步需要订阅」、给「开通订阅」。
        locked: uploadsLocked(),
        lastSyncAt: state.lastSyncAt,
        skills,
        macOnly: Object.keys(state.macOnly).sort(),
        events: state.events,
        trash: trashDir,
      };
    },
    /** 总开关（这台设备）。关掉只是不再同步，本机和平台上的都不动。 */
    async setEnabled(enabled) {
      update((state) => {
        state.enabled = enabled === true;
      });
      if (enabled) await sync({ manual: true });
    },
    /** 这一个在这台设备上同步不同步。不同步只是这台不参与，平台和别的设备上的不动。 */
    async setSkill(name, on) {
      if (!NAME.test(name)) throw new PersonalSyncError("not_found", `No skill ${name}`);
      update((state) => {
        state.excluded = state.excluded.filter((one) => one !== name);
        if (!on) {
          state.excluded.push(name);
          // 恢复同步时当第一次见：两边不一样就按冲突处理，不会把哪边当成删掉了。
          delete state.skills[name];
          delete state.failed[name];
        }
      });
      if (on) await sync({ manual: true });
    },
    /** 只能在 Mac 上用的技能，仍然装到这里。 */
    async include(name) {
      if (!NAME.test(name)) throw new PersonalSyncError("not_found", `No skill ${name}`);
      update((state) => {
        if (!state.included.includes(name)) state.included.push(name);
        delete state.macOnly[name];
      });
      await sync({ manual: true });
    },
  };
}
