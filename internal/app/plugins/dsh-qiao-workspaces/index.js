import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { createFolderStore } from "./lib/folders.js";
import { canTrash, createIncognitoStore, inside, moveToTrash, trashBlocker } from "./lib/incognito.js";
import { createGrants } from "./lib/grants.js";
import { createInstructionReader } from "./lib/instructions.js";
import { createFileSearch } from "./lib/files.js";
import { grantWritableRoot, sandboxRoot, windowsWriteGrant } from "../qiao-bot/src/dsh/writable-root.js";

export const name = "qiao-workspaces";
export const inject = ["connection", "workspaceRegistry", "workspaceController"];

/** dsh-qiao-sessions 的删除服务（插件之间不互相 import）。 */
const SESSIONS_SERVICE = Symbol.for("qiao.sessions");
/** dsh-qiao-kb 的引用 / 无痕记录：删掉的会话从里面忘掉。 */
const KB_SCOPE_SERVICE = Symbol.for("qiao.kb.scope");
/** Bot 和群的会话（qiao-bot），过去的段也算：从不跟着项目删。问不到（qiao-bot 出错）时当作是，不删。 */
function isBotSession(id) {
  try {
    const bot = globalThis[Symbol.for("qiao.bot")];
    if (bot === undefined) return false;
    if (typeof bot.ownsSession === "function") return bot.ownsSession(id) === true;
    return bot.isBotSession?.(id) === true;
  } catch {
    return true;
  }
}

const ROUTE = "/api/qiao-workspaces";
const failure = (code) => ({ ok: false, code });

/**
 * 项目和它的关联文件夹（「管理项目目录」）。关联文件夹 Qiao 自己记（lib/folders.js），会话能读写它们靠 dsh 的
 * 运行时授权（lib/grants.js）；以前这两样来自 multi-root 插件，它只支持列出的 dsh 版本。关联文件夹根目录的 AGENTS.md
 * 进提示词（lib/instructions.js），输入框的「@」也能找到关联文件夹里的文件（lib/files.js，网页端注册 @ 来源）。
 * 「无痕项目」（lib/incognito.js）：建项目时打开，里面的会话都是无痕的；「删除项目和会话」连会话一起永久删掉。
 */
export function apply(ctx, _config, deps = {}) {
  let grants;
  const roots = createFolderStore({ home: process.env.DSH_HOME, onChange: (primary) => grants?.projectChanged(primary) });
  const incognito = createIncognitoStore({ home: process.env.DSH_HOME });
  const trash = deps.moveToTrash ?? moveToTrash;
  const platform = deps.platform ?? process.platform;

  ctx.inject(["sandboxPolicy"], (scope) => {
    const current = createGrants({
      store: roots,
      policy: scope.sandboxPolicy,
      grant: grantWritableRoot,
      rootOf: sandboxRoot,
      winGrant: process.platform === "win32" ? windowsWriteGrant : undefined,
    });
    grants = current;
    void current.start();
    const sync = ({ agent } = {}) => current.sync(agent);
    const offCreated = scope.on("agent/created", sync);
    const offClaimed = scope.on("agent/inbox/claimed", sync);
    const offDisposed = scope.on("agent/disposed", ({ agent } = {}) => current.forget(agent));
    return () => {
      offCreated?.();
      offClaimed?.();
      offDisposed?.();
      current.dispose();
      if (grants === current) grants = undefined;
    };
  });

  ctx.inject(["systemPrompt", "sandboxPolicy"], (scope) => {
    scope.systemPrompt.context({
      name: "qiao:workspace-folders",
      order: scope.systemPrompt.getContextOrder("SANDBOX_POLICY") + 2,
      text: ({ agent }) => {
        if (!agent?.session) return "";
        let root;
        try {
          root = sandboxRoot(scope.sandboxPolicy, agent.session);
        } catch {
          return "";
        }
        const primary = roots.projectOf(root);
        const linked = primary === undefined ? [] : roots.available(primary);
        if (!linked.length) return "";
        const folders = [
          { path: primary, role: "primary" },
          ...linked.map((path) => ({ path, role: "linked" })),
        ];
        return `Qiao workspace folders (peer directories in one workspace): ${JSON.stringify(folders)}.
The primary folder is the default starting directory for commands. When the user asks which folders belong to the workspace or asks for a workspace-wide overview, include every listed folder. To inspect a specific folder, use its absolute path. Follow the separately stated access policy for every folder.`;
      },
    });
    const instructions = createInstructionReader();
    scope.systemPrompt.context({
      name: "qiao:linked-folder-instructions",
      order: scope.systemPrompt.getContextOrder("SANDBOX_POLICY") + 3,
      text: ({ agent }) => (agent?.session ? instructions(linkedOf(scope.sandboxPolicy, agent.session)) : ""),
    });
  });

  /** 会话所在项目能用的关联文件夹。 */
  function linkedOf(policy, session) {
    let root;
    try {
      root = sandboxRoot(policy, session);
    } catch {
      return [];
    }
    const primary = roots.projectOf(root);
    return primary === undefined ? [] : roots.available(primary);
  }

  // 「@」找关联文件夹里的文件：按会话（活着的，或存着的那份记的工作目录）找到所在项目。
  let policyScope;
  ctx.inject(["sandboxPolicy"], (scope) => {
    policyScope = scope;
    return () => {
      if (policyScope === scope) policyScope = undefined;
    };
  });
  const search = createFileSearch();
  /** 会话所在项目现在能用的关联文件夹：活着的会话看沙箱根，存着的看它记的工作目录。 */
  async function sessionFolders(id) {
    const scope = policyScope;
    if (!id || scope === undefined) return [];
    const live = ctx.get("sessions")?.get(id);
    if (live !== undefined) return linkedOf(scope.sandboxPolicy, live);
    const stored = await ctx.get("sessionPersistence")?.stat(id).catch(() => undefined);
    const cwd = stored?.header?.cwd;
    const primary = typeof cwd === "string" ? roots.projectOf(cwd) : undefined;
    return primary === undefined ? [] : roots.available(primary);
  }
  async function files(payload) {
    const query = typeof payload?.query === "string" ? payload.query.slice(0, 200) : "";
    const id = typeof payload?.sessionId === "string" ? payload.sessionId : "";
    if (!query.trim() || !id) return { ok: true, items: [] };
    return { ok: true, items: await search(await sessionFolders(id), query) };
  }
  // 会话面板「目录」一节（client.js）：关联文件夹，和本机的主目录（页面把 home 下的路径写成 ~）。
  async function linkedFolders(payload) {
    const id = typeof payload?.sessionId === "string" ? payload.sessionId : "";
    return { ok: true, home: homedir(), folders: await sessionFolders(id) };
  }

  const workspaces = ctx.workspaceRegistry;
  let pending = Promise.resolve();
  async function create(payload) {
    const title = typeof payload?.title === "string" ? payload.title.trim() : "";
    const paths = payload?.paths;
    if (!title || title.length > 120 || !Array.isArray(paths) || paths.length < 1
      || paths.length > 16 || paths.some(path => typeof path !== "string" || !isAbsolute(path))) {
      return failure("invalid");
    }
    let folders;
    try {
      folders = await Promise.all(paths.map(async path => {
        const resolved = await realpath(path);
        if (!(await stat(resolved)).isDirectory()) throw new Error("Not a directory");
        return resolved;
      }));
    } catch {
      return failure("folder");
    }
    if (new Set(folders).size !== folders.length) return failure("duplicate");
    const [primary, ...additional] = folders;
    const existing = await workspaces.resolveByPath(primary);
    if (existing && existing.title !== title) return failure("registered");
    if (workspaces.list().some(workspace => workspace.path !== primary && workspace.title === title)) {
      return failure("name");
    }
    const wantIncognito = payload.incognito === true;
    // 已经有的项目不能改成无痕（只在新建时定）；主目录和它的上级、Qiao 自己的数据目录、磁盘根目录不能设成无痕项目
    // （会把装在里面、还没归到别的项目的会话都当成无痕）。
    if (wantIncognito && existing) return failure("incognitoExisting");
    const dataHome = process.env.DSH_HOME;
    const holdsData = typeof dataHome === "string" && dataHome !== "" && (inside(dataHome, primary, { platform }) || inside(primary, dataHome, { platform }));
    if (wantIncognito && (holdsData || ["root", "home", "data", "relative"].includes(trashBlocker(primary, { home: homedir(), dataHome, platform })))) {
      return failure("incognitoFolder");
    }
    const added = [];
    try {
      for (const path of additional) {
        if (roots.list(primary).some(root => root.path === path)) continue;
        roots.add(primary, path);
        added.push(path);
      }
      const workspace = await workspaces.create(primary, title);
      if (workspace.title !== title) throw new Error("Workspace already registered");
      // 「无痕项目」只在新建时定（用户 12-17），之后不能改。这个文件夹以前的无痕记录（那个项目已经不在了）不再算数。
      if (wantIncognito) {
        try {
          incognito.add(workspace.id, workspace.path);
        } catch (error) {
          // 记不下来：刚建的项目撤掉，免得用户以为建成了无痕项目，其实是个普通项目。
          console.warn("qiao-workspaces: cannot record the incognito project", error);
          await ctx.workspaceController.delete({ workspaceId: workspace.id }).catch(() => {});
          throw error;
        }
      } else if (!existing) {
        // 写不下来也不要紧：同一个文件夹上登记着的项目优先于留下的无痕记录（nearestProject）。
        try {
          incognito.forgetPath(workspace.path);
        } catch (error) {
          console.warn("qiao-workspaces: cannot forget an old incognito record", error);
        }
      }
      return { ok: true, path: workspace.path, ...(incognito.has(workspace.id) ? { incognito: true } : {}) };
    } catch {
      for (const path of added.reverse()) {
        try {
          roots.remove(primary, path);
        } catch (error) {
          console.warn("qiao-workspaces: folder rollback failed", error);
        }
      }
      return failure("create");
    }
  }

  async function manage(method, payload) {
    const workspace = workspaces.list().find(item => item.id === payload?.workspaceId);
    if (!workspace) return failure("registered");
    const primary = workspace.path;
    const current = roots.list(primary);
    if (method === "folders") return {
      ok: true, title: workspace.title, paths: [primary, ...current.map(root => root.path)],
    };
    const { paths, original } = payload;
    const title = typeof payload.title === "string" ? payload.title.trim() : "";
    if (!title || title.length > 120) return failure("invalid");
    if (workspaces.list().some(item => item.id !== workspace.id && item.title === title)) return failure("name");
    if (!Array.isArray(paths) || paths[0] !== primary || paths.length > 16
      || paths.some(path => typeof path !== "string" || !isAbsolute(path))
      || !Array.isArray(original) || original[0] !== primary) return failure("invalid");
    const desired = new Set(paths);
    if (desired.size !== paths.length) return failure("duplicate");
    const known = new Set(current.map(root => root.path));
    const additions = [];
    try {
      for (const path of paths.slice(1)) {
        if (known.has(path)) continue;
        const canonical = await realpath(path);
        if (canonical === primary || known.has(canonical)) throw new Error("Duplicate folder");
        roots.add(primary, canonical);
        additions.push(canonical);
        known.add(canonical);
      }
    } catch {
      for (const path of additions.reverse()) {
        try {
          roots.remove(primary, path);
        } catch (error) {
          console.warn("qiao-workspaces: folder rollback failed", error);
        }
      }
      return failure("folder");
    }
    for (const root of current) {
      if (original.includes(root.path) && !desired.has(root.path)) {
        roots.remove(primary, root.path);
      }
    }
    if (workspace.title !== title) {
      await ctx.workspaceController.rename({ workspaceId: workspace.id, title });
    }
    return { ok: true };
  }

  /**
   * 把会话记回项目（用户 12-05）：手机以前建会话只给 cwd、不给项目 id，dsh 没把它记进项目的会话表，电脑侧栏落在「未分组」。
   * attachSession 自己核对会话的 cwd 解析后就是项目主目录，对不上的跳过；返回记上了几个。
   */
  async function adopt(payload) {
    const workspace = workspaces.list().find(item => item.id === payload?.workspaceId);
    if (!workspace) return failure("registered");
    const ids = Array.isArray(payload?.sessionIds) ? payload.sessionIds.filter(id => typeof id === "string" && id !== "") : [];
    let adopted = 0;
    const failed = [];
    for (const id of ids.slice(0, 200)) {
      try {
        await workspace.attachSession(id);
        adopted += 1;
      } catch (error) {
        failed.push(`${id}: ${error?.message ?? error}`);
      }
    }
    return { ok: true, adopted, ...(failed.length ? { failed: failed.slice(0, 5) } : {}) };
  }

  // ── 无痕项目：删除项目和会话 ─────────────────────────────────────────────
  /**
   * 工作目录 cwd 属于哪个项目：包含它的项目里最里面的那个（登记着的项目，加上还记着的无痕项目——它可能被 dsh 的
   * 「删除项目」移走了）。无痕项目里套着的普通项目，它的会话归普通项目，不算无痕。
   */
  function nearestProject(cwd) {
    if (typeof cwd !== "string" || cwd === "") return undefined;
    let best;
    const consider = (id, path) => {
      if (typeof path === "string" && inside(cwd, path, { platform }) && (best === undefined || path.length > best.path.length)) best = { id, path };
    };
    // 先看登记着的项目：同一个文件夹上，登记着的（可能是后来建的普通项目）优先于还记着、但已被移走的无痕项目。
    for (const workspace of workspaces.list()) consider(workspace.id, workspace.path);
    for (const id of incognito.ids()) consider(id, incognito.entry(id)?.path);
    return best;
  }
  /** cwd 是不是在无痕项目里（离它最近的项目是无痕的）。 */
  function incognitoOf(cwd) {
    if (incognito.ids().length === 0) return false;
    const project = nearestProject(cwd);
    return project !== undefined && incognito.has(project.id);
  }

  /**
   * 要删的会话（顶层的；子 Agent 会话由 dsh-qiao-sessions 跟着删）：
   * - 项目记着的会话：项目打开无痕之后建的，或者已经记成无痕的（移进来以后在这里接着用过）。收编进来、没在这里用过的
   *   旧会话不删，项目删掉后它们在「未分组」。
   * - 存储里归这个项目（nearestProject）、还没记进别的项目的会话（比如手机建的）：只要项目打开无痕之后建的。
   * Bot 和群的会话从不算。存储读不出来就不删（宁可删不成，不多删）。
   */
  async function deletePlan(payload) {
    const workspace = workspaces.list().find(item => item.id === payload?.workspaceId);
    if (!workspace || !incognito.has(workspace.id)) return failure("registered");
    const since = incognito.entry(workspace.id).createdAt;
    const persistence = ctx.get("sessionPersistence");
    /** 存储里的会话：id → { header, createdAt } */
    const stored = new Map();
    let snapshots;
    try {
      snapshots = await persistence.list();
    } catch (error) {
      console.warn(`qiao-workspaces: list sessions for ${workspace.id}: ${error instanceof Error ? error.message : error}`);
      return failure("list");
    }
    if (!Array.isArray(snapshots)) return failure("list");
    for (const snapshot of snapshots) {
      const header = snapshot?.header;
      if (typeof header?.id !== "string") continue;
      stored.set(header.id, { header, createdAt: Number.isFinite(snapshot.createdAt) ? snapshot.createdAt : header.createdAt });
    }
    // 存储里没有的（从没写进去的空白会话）没什么可删，留在名单里只是归档时跳过。
    const fresh = (id) => !stored.has(id) || (Number.isFinite(stored.get(id).createdAt) && stored.get(id).createdAt >= since);
    const elsewhere = new Set(workspaces.list().filter(item => item.id !== workspace.id).flatMap(item => item.sessionIds));
    let marked = new Set();
    try {
      marked = globalThis[KB_SCOPE_SERVICE]?.incognitoIds?.() ?? new Set();
    } catch {}
    const ids = new Set(workspace.sessionIds.filter(id => !isBotSession(id) && (fresh(id) || marked.has(id))));
    for (const [id, { header }] of stored) {
      if (ids.has(id) || elsewhere.has(id) || isBotSession(id)) continue;
      if (typeof header.parentSession === "string" || header.origin === "subagent") continue;
      if (nearestProject(header.cwd)?.id === workspace.id && fresh(id)) ids.add(id);
    }
    let running = 0;
    for (const id of ids) {
      try {
        const activity = await ctx.waterfall("workspace/session-activity", { sessionId: id }, () => Promise.resolve([]));
        if (Array.isArray(activity) && activity.length > 0) running += 1;
      } catch {}
    }
    const others = [
      ...workspaces.list().filter(item => item.id !== workspace.id).map(item => item.path),
      ...roots.projects().flatMap(primary => roots.list(primary).map(root => root.path)),
    ];
    const blocker = canTrash(platform) ? trashBlocker(workspace.path, { home: homedir(), dataHome: process.env.DSH_HOME, others, platform }) : "unsupported";
    return { ok: true, workspace, ids: [...ids], running, folder: workspace.path, trash: blocker === null, platform };
  }

  async function deletePreview(payload) {
    const plan = await deletePlan(payload);
    if (!plan.ok) return plan;
    return { ok: true, sessionIds: plan.ids, sessions: plan.ids.length, running: plan.running, folder: plan.folder, trash: plan.trash, platform: plan.platform };
  }

  /**
   * 删除无痕项目：先归档（还在跑的工作先停掉，同 dsh 的「停止并归档」），再经 dsh-qiao-sessions 删掉会话文件夹
   * （连同子 Agent 会话），都删掉了才把项目从列表里拿掉；有删不掉的就停下，项目留着，可以再删一次。
   * 用户勾了「移到废纸篓」且文件夹能扔（trashBlocker）时，最后把项目主文件夹移到废纸篓；关联文件夹不动。
   */
  async function deleteIncognito(payload) {
    const service = globalThis[SESSIONS_SERVICE];
    if (typeof service?.delete !== "function") return failure("unavailable");
    const plan = await deletePlan(payload);
    if (!plan.ok) return plan;
    const { workspace } = plan;
    // 只删用户在确认框里看到的那些（预览时的名单）：两次之间多出来的会话留着，项目也先不删。
    const confirmed = Array.isArray(payload?.sessionIds) ? new Set(payload.sessionIds) : undefined;
    if (confirmed === undefined) return failure("invalid");
    const ids = plan.ids.filter(id => confirmed.has(id));
    const deleted = [];
    const failed = [];
    for (const id of ids) {
      try {
        await workspaces.archiveSession(id, { stopActivity: true });
      } catch (error) {
        // 从没写进存储的空白会话：没有可删的。
        if (error?.name === "WorkspaceUnknownSessionError") continue;
        failed.push(id);
        continue;
      }
      try {
        const result = await service.delete(id);
        deleted.push(id, ...(Array.isArray(result?.deleted) ? result.deleted : []));
      } catch (error) {
        console.warn(`qiao-workspaces: delete session ${id}: ${error instanceof Error ? error.message : error}`);
        failed.push(id);
      }
    }
    forgetSessions(deleted);
    if (failed.length) return { ok: false, code: "partial", deleted: [...new Set(deleted)] };
    // 预览之后项目里又多了会话：确认框重新预览、让用户再确认一次。
    if (ids.length < plan.ids.length) return { ok: false, code: "changed", deleted: [...new Set(deleted)] };
    try {
      await ctx.workspaceController.delete({ workspaceId: workspace.id });
    } catch (error) {
      console.warn(`qiao-workspaces: delete workspace ${workspace.id}: ${error instanceof Error ? error.message : error}`);
      return { ok: false, code: "partial", deleted: [...new Set(deleted)] };
    }
    // 项目已经从列表拿掉了：下面的记账出错只记日志，不能再报「没删完」（再删一次只会说项目不在）。
    try {
      incognito.remove(workspace.id);
    } catch (error) {
      console.warn(`qiao-workspaces: forget incognito ${workspace.id}: ${error instanceof Error ? error.message : error}`);
    }
    try {
      for (const root of roots.list(workspace.path)) roots.remove(workspace.path, root.path);
    } catch (error) {
      console.warn(`qiao-workspaces: forget linked folders of ${workspace.id}: ${error instanceof Error ? error.message : error}`);
    }
    let trashed = false;
    let trashFailed = false;
    if (payload.trash === true && plan.trash) {
      try {
        await trash(workspace.path);
        trashed = true;
      } catch (error) {
        console.warn(`qiao-workspaces: move ${workspace.path} to the trash: ${error instanceof Error ? error.message : error}`);
        trashFailed = true;
      }
    }
    return { ok: true, deleted: [...new Set(deleted)], trashed, ...(trashFailed ? { trashFailed: true } : {}) };
  }

  /** 删掉的会话在 dsh-qiao-kb 里的引用 / 无痕记录一起忘掉。 */
  function forgetSessions(ids) {
    if (!ids.length) return;
    try {
      globalThis[KB_SCOPE_SERVICE]?.forget?.(ids);
    } catch (error) {
      console.warn(`qiao-workspaces: forget kb scope: ${error instanceof Error ? error.message : error}`);
    }
  }

  function dispatch(method, payload) {
    switch (method) {
      case "create": return create(payload);
      case "adopt": return adopt(payload);
      case "delete-preview": return deletePreview(payload);
      case "delete-incognito": return deleteIncognito(payload);
      default: return manage(method, payload);
    }
  }

  function run(method, payload) {
    const result = pending.then(() => dispatch(method, payload)).catch(() => failure(method === "delete-incognito" ? "partial" : "create"));
    pending = result;
    return result;
  }

  const projectsKey = Symbol.for("qiao.workspaces");
  const projects = {
    supportsMultiple: () => true,
    folderCount: (primary) => 1 + roots.list(primary).length,
    /** 项目主文件夹关联的、现在能用的其他文件夹（dsh-qiao-move 搬会话时一起看）。 */
    linkedFolders: (primary) => roots.available(primary),
    create: (payload) => run("create", payload),
    // 编辑项目（手机长按项目，用户 12-05；同电脑「编辑项目」）：folders 读名字和目录（主目录在第一个），save 改名字、增删关联目录（主目录不能换）
    folders: (payload) => run("folders", payload),
    save: (payload) => run("save-folders", payload),
    adopt: (payload) => run("adopt", payload),
    /** 工作目录 cwd 是不是在某个无痕项目里（dsh-qiao-kb 问：这个会话要不要当无痕）。 */
    incognitoOf: (cwd) => incognitoOf(cwd),
    incognitoIds: () => incognito.ids(),
  };
  ctx.effect(() => {
    globalThis[projectsKey] = projects;
    return () => {
      if (globalThis[projectsKey] === projects) delete globalThis[projectsKey];
    };
  }, "qiao: remote project creation");

  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE,
    methods: ["POST"],
    requestBody: "buffered",
    fetch: async (request) => {
      if (!request.headers.get("content-type")?.startsWith("application/json")) {
        return Response.json(failure("invalid"), { status: 415 });
      }
      const body = await request.json().catch(() => null);
      if (body?.method === "status") return Response.json({ multiple: projects.supportsMultiple() });
      if (body?.method === "files") return Response.json(await files(body.payload).catch(() => ({ ok: true, items: [] })));
      if (body?.method === "session-folders") return Response.json(await linkedFolders(body.payload).catch(() => ({ ok: true, home: homedir(), folders: [] })));
      if (body?.method === "incognito-list") return Response.json({ ok: true, ids: incognito.ids() });
      if (body?.method === "delete-preview") return Response.json(await deletePreview(body.payload).catch(() => failure("registered")));
      if (!["create", "folders", "save-folders", "delete-incognito"].includes(body?.method)) return Response.json(failure("invalid"), { status: 400 });
      return Response.json(await run(body.method, body.payload));
    },
  }), "qiao: workspace creation");
}
