window.__ModuleLoader__.load({
  id: "dsh-qiao-workspaces",
  factory: (require) => {
    const { createElement: h, Fragment, useEffect, useId, useState } = require("react");
    const ui = require("dsh-qiao-ui");
    // dsh 菜单自带项（重命名、在 Finder 中显示、删除项目）用的那套图标；拿不到时退回 qiao-ui 的文件夹。
    const primitives = require("@deepseek-ai/dsh-client-ui-primitives");
    const NS = "qiao.workspaces";
    const messages = {
      zh: {
        manage: "管理项目目录", linkedSection: "关联文件夹", save: "保存", loading: "正在加载…", saveFailed: "保存项目目录失败，请重试。",
        title: "新建项目", name: "项目名称", folders: "项目目录",
        dropHint: "将文件夹拖到这里，或点击添加", limit: "添加的文件夹数量超过上限。",
        singleHint: "从这台电脑添加文件夹", add: "添加文件夹", primary: "主文件夹",
        makePrimary: "设为主要", remove: "移除", cancel: "取消", create: "创建项目",
        primaryOnce: "主文件夹创建后不能更改",
        working: "正在创建…", invalid: "请填写名称并选择文件夹。", duplicate: "这个文件夹已经添加。",
        folder: "有文件夹无法访问，请重新选择。", registered: "这个主文件夹已关联到其他工作区。",
        nameConflict: "这个工作区名称已被使用。", unavailable: "当前只能关联一个文件夹。",
        failed: "创建工作区失败，请重试。", pickFailed: "无法打开文件夹选择器，请重试。",
        panelSection: "目录", panelWorking: "工作目录", panelActions: "目录操作",
        incognito: "无痕项目", incognitoTip: "里面所有会话都不用你的记忆，也不会记下新的内容。不需要时，可以在项目的「…」菜单里连同会话一起删除。创建后不能更改。", incognitoInfo: "无痕项目说明",
        incognitoExisting: "这个项目已经有了，不能再设成无痕项目。", incognitoFolder: "主目录、Qiao 的数据目录和磁盘根目录不能设成无痕项目。",
        deleteMenu: "删除项目和会话", deleteTitle: "删除项目和会话？",
        deleteDesc: "“{name}”和里面的 {n} 个会话会被永久删除，无法恢复。", deleteDescEmpty: "“{name}”会从项目列表里删除。",
        deleteRunning: "其中 {n} 个会话还在工作，会先停掉。",
        trashMac: "同时把项目文件夹移到废纸篓", trashWin: "同时把项目文件夹移到回收站",
        deleteConfirm: "删除", deleting: "正在删除…",
        deleteFailed: "没能全部删掉，请再试一次。", deleteChanged: "项目里又多了会话，请再确认一次。", deleteUnavailable: "现在删不了会话，请重启 Qiao 后再试。",
        trashFailedMac: "项目已删除，但文件夹没能移到废纸篓。", trashFailedWin: "项目已删除，但文件夹没能移到回收站。",
      },
      en: {
        manage: "Manage project folders", linkedSection: "Linked folders", save: "Save", loading: "Loading…", saveFailed: "Could not save project folders. Try again.",
        title: "New project", name: "Project name", folders: "Project folders",
        dropHint: "Drop folders here or click Add folder", limit: "Too many folders selected.",
        singleHint: "Add folders from this computer", add: "Add folder", primary: "Primary",
        makePrimary: "Make primary", remove: "Remove", cancel: "Cancel", create: "Create project",
        primaryOnce: "The primary folder can't be changed later",
        working: "Creating…", invalid: "Enter a name and choose a folder.", duplicate: "This folder has already been added.",
        folder: "A folder is unavailable. Choose it again.", registered: "This primary folder already belongs to another workspace.",
        nameConflict: "This workspace name is already in use.", unavailable: "Only one folder can be linked right now.",
        failed: "Could not create the workspace. Try again.", pickFailed: "Could not open the folder picker. Try again.",
        panelSection: "Folders", panelWorking: "Working folder", panelActions: "Folder actions",
        incognito: "Incognito project", incognitoTip: "Sessions in it don't use your memory and save nothing to it. When you're done, delete the project together with its sessions from its ⋯ menu. This can't be changed after creation.", incognitoInfo: "About incognito projects",
        incognitoExisting: "This project already exists and can't become incognito.", incognitoFolder: "Your home folder, Qiao's data folder and drive roots can't be incognito projects.",
        deleteMenu: "Delete project and sessions", deleteTitle: "Delete project and sessions?",
        deleteDesc: "“{name}” and its {n} session(s) will be permanently deleted and can't be recovered.", deleteDescEmpty: "“{name}” will be removed from your projects.",
        deleteRunning: "{n} of them are still working and will be stopped first.",
        trashMac: "Also move the project folder to the Trash", trashWin: "Also move the project folder to the Recycle Bin",
        deleteConfirm: "Delete", deleting: "Deleting…",
        deleteFailed: "Some sessions couldn't be deleted. Try again.", deleteChanged: "New sessions appeared in the project. Please confirm again.", deleteUnavailable: "Sessions can't be deleted right now. Restart Qiao and try again.",
        trashFailedMac: "The project was deleted, but its folder couldn't be moved to the Trash.", trashFailedWin: "The project was deleted, but its folder couldn't be moved to the Recycle Bin.",
      },
    };
    const errorKeys = {
      invalid: "invalid", duplicate: "duplicate", folder: "folder", registered: "registered",
      name: "nameConflict", unavailable: "unavailable",
      incognitoExisting: "incognitoExisting", incognitoFolder: "incognitoFolder",
    };

    /** 关联文件夹改了（「管理项目目录」保存后）：会话面板「目录」一节重新读。 */
    const FOLDERS_CHANGED = "qiao:linked-folders-changed";

    // ── 无痕项目（用户 12-17） ───────────────────────────────────────────
    // 新建项目时打开（只在新建时定），里面的会话都是无痕的（dsh-qiao-kb 按会话的工作目录判断）。侧栏项目行文件夹那一格
    // 换成幽灵（悬停时 dsh 照常换成展开箭头）；「…」菜单多一项「删除项目和会话」：连会话一起永久删掉，文件夹可以顺手
    // 移到废纸篓。dsh 自己的「删除项目」不动（只从列表拿掉、会话留在「未分组」，那些会话仍是无痕的）。
    /** 无痕项目列表变了：detail.ids 是现在所有无痕项目的 id（dsh-qiao-kb 的开关、侧栏标记也听这个）。 */
    const INCOGNITO_CHANGED = "qiao:incognito-projects-changed";
    /** 别的插件整批删了会话：dsh-qiao-sessions 把还在 dsh 内存里的那几行藏起来。 */
    const SESSIONS_DELETED = "qiao:sessions-deleted";
    const OPEN_DELETE = "qiao:delete-incognito-project";
    /** MingCute mingcute:ghost-line（Apache-2.0），同 dsh-qiao-kb 的无痕图标。 */
    const GHOST_LINE = "M15.159 9.013C17.038 9.239 16.856 12 15 12c-1.506 0-2.069-2.044-.755-2.792c.278-.158.596-.234.914-.195m-6 0c1.411.17 1.853 2.063.596 2.779a1.5 1.5 0 0 1-.914.195c-1.411-.17-1.853-2.063-.596-2.779c.278-.158.596-.234.914-.195m3.538-6.986c3.565.253 6.761 2.765 7.856 6.166c.294.915.43 1.848.447 2.807v8.621c-.018.546-.18 1.057-.519 1.49c-.706.9-1.954 1.137-2.967.647c-.611-.295-1.159-.761-1.86-.808c-.824-.054-1.427.49-2.143.796c-.544.233-1.143.314-1.731.291c-.6-.024-1.168-.213-1.698-.484c-.581-.298-1.054-.648-1.736-.603a2.2 2.2 0 0 0-.87.263c-1.065.541-1.775 1.151-3.01.617c-.898-.389-1.435-1.242-1.466-2.209V11c.093-5.29 4.378-9.349 9.697-8.973m-1.272 1.997c-2.762.224-5.193 2.135-6.068 4.763c-.241.727-.342 1.47-.357 2.233v8.556c.007.114.02.21.095.3c.146.174.351.161.538.073l.904-.502c.865-.449 1.8-.603 2.759-.417c.413.08.799.243 1.168.44c.556.298 1.025.615 1.682.567c.534-.04.93-.321 1.39-.567c.712-.38 1.511-.591 2.323-.51c.387.038.773.117 1.134.266c.527.219.805.453 1.374.723c.125.059.238.094.372.043c.187-.07.249-.231.261-.416V11.02c-.015-.763-.116-1.506-.357-2.233c-1.016-3.051-4.017-5.022-7.218-4.763";
    function GhostIcon({ size = 16 }) {
      return h("svg", { viewBox: "0 0 24 24", width: size, height: size, "aria-hidden": true, focusable: "false" }, h("path", { fill: "currentColor", d: GHOST_LINE }));
    }
    const GHOST_MASK = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="${GHOST_LINE}"/></svg>`)}")`;
    /** 所有无痕项目的 id；菜单（contextMenus 的 observe）和侧栏样式跟着它。 */
    const ghostProjects = { ids: new Set(), version: 0, listeners: new Set() };
    const ghostStore = {
      getSnapshot: () => ghostProjects.version,
      subscribe: (listener) => {
        ghostProjects.listeners.add(listener);
        return () => ghostProjects.listeners.delete(listener);
      },
    };
    let ghostStyle = null;
    function setGhostProjects(ids) {
      ghostProjects.ids = new Set(ids);
      ghostProjects.version += 1;
      for (const listener of ghostProjects.listeners) listener();
      renderGhostRows();
    }
    /** 项目行第一格（dsh 的文件夹图标）换成幽灵：藏起图标，同一格里用遮罩画幽灵，颜色跟着那一格（当前项目是主题色）。 */
    function renderGhostRows() {
      if (ghostStyle === null) return;
      const cells = [...ghostProjects.ids].map((id) => `[data-row-key=${JSON.stringify(`workspace:${id}`)}]>span:first-child`);
      ghostStyle.textContent = deleteStyleText + (cells.length === 0 ? "" :
        `${cells.map((cell) => `${cell}>svg`).join(",")}{visibility:hidden}` +
        `${cells.join(",")}{position:relative}` +
        `${cells.map((cell) => `${cell}::after`).join(",")}{content:"";position:absolute;inset:0;margin:auto;width:16px;height:16px;background:currentColor;-webkit-mask:${GHOST_MASK} center/contain no-repeat;mask:${GHOST_MASK} center/contain no-repeat}`);
    }
    /** 重新读无痕项目，告诉别的插件。 */
    async function reloadGhostProjects(call) {
      const result = await call("incognito-list", {}).catch(() => null);
      if (!Array.isArray(result?.ids)) return;
      setGhostProjects(result.ids);
      document.dispatchEvent(new CustomEvent(INCOGNITO_CHANGED, { detail: { ids: result.ids } }));
    }

    /** 「删除项目和会话」的确认框（挂在 shell.overlay；菜单关上后它的组件就卸载了，靠 OPEN_DELETE 事件传话）。 */
    function DeleteProjectDialog({ call, ctx, t }) {
      const [target, setTarget] = useState(null);
      const [plan, setPlan] = useState(null);
      const [trash, setTrash] = useState(false);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState("");
      /** 删完没成时加一：重新预览，确认框里的数字和名单跟上项目现在的样子。 */
      const [round, setRound] = useState(0);
      useEffect(() => {
        const open = (event) => {
          setTarget(event.detail ?? null);
          setPlan(null);
          setTrash(false);
          setBusy(false);
          setError("");
        };
        document.addEventListener(OPEN_DELETE, open);
        return () => document.removeEventListener(OPEN_DELETE, open);
      }, []);
      useEffect(() => {
        if (target === null) return undefined;
        const controller = new AbortController();
        call("delete-preview", { workspaceId: target.workspaceId }, controller.signal).then((result) => {
          if (controller.signal.aborted) return;
          if (result?.ok) setPlan(result);
          else setError(t("deleteFailed"));
        }).catch(() => {
          if (!controller.signal.aborted) setError(t("deleteFailed"));
        });
        return () => controller.abort();
      }, [target, round]);
      const toasts = h(ui.ToastHost, { fallback: true });
      if (target === null) return toasts;
      const win = plan?.platform === "win32";
      const close = () => {
        if (!busy) setTarget(null);
      };
      const confirm = async () => {
        if (busy || plan === null) return;
        setBusy(true);
        setError("");
        try {
          // 先在页面这边归档（还在跑的先停掉）：当前打开的会话会被关掉，同「删除会话」。删不删在下面服务端那一步。
          const workspace = ctx.get("uiWorkspace");
          for (const id of plan.sessionIds) {
            try {
              await workspace?.archiveSession(id, { stopActivity: true });
            } catch {}
          }
          const result = await call("delete-incognito", { workspaceId: target.workspaceId, sessionIds: plan.sessionIds, trash: trash && plan.trash });
          if (Array.isArray(result?.deleted) && result.deleted.length) document.dispatchEvent(new CustomEvent(SESSIONS_DELETED, { detail: { ids: result.deleted } }));
          try {
            await ctx.get("sessions")?.refresh?.();
          } catch {}
          await reloadGhostProjects(call);
          if (!result?.ok) {
            setBusy(false);
            setError(t(result?.code === "unavailable" ? "deleteUnavailable" : result?.code === "changed" ? "deleteChanged" : "deleteFailed"));
            setRound((n) => n + 1);
            return;
          }
          if (result.trashFailed) ui.toast(t(win ? "trashFailedWin" : "trashFailedMac"), { tone: "danger" });
          setTarget(null);
        } catch {
          setBusy(false);
          setError(t("deleteFailed"));
        }
      };
      const name = typeof target.displayTitle === "string" && target.displayTitle.trim() !== "" ? target.displayTitle.trim() : "";
      const body = plan === null
        ? h("p", null, t("loading"))
        : h(Fragment, null,
          h("p", null, plan.sessions > 0 ? t("deleteDesc", { name, n: plan.sessions }) : t("deleteDescEmpty", { name })),
          plan.running > 0 ? h("p", null, t("deleteRunning", { n: plan.running })) : null,
          plan.trash ? h(ui.Checkbox, { checked: trash, onChange: setTrash, disabled: busy }, t(win ? "trashWin" : "trashMac")) : null);
      return h(Fragment, null, toasts, h(ui.ConfirmDialog, {
        open: true,
        danger: true,
        width: 420,
        title: t("deleteTitle"),
        confirmText: t("deleteConfirm"),
        cancelText: t("cancel"),
        busy,
        busyText: t("deleting"),
        error: error || null,
        confirmDisabled: plan === null,
        onCancel: close,
        onConfirm: confirm,
      }, h("div", { className: "qiao-workspace-delete" }, body)));
    }

    // ── 会话面板「目录」一节 ─────────────────────────────────────────────
    // dsh 0.3 的会话面板第一节「环境」只有工作目录一行（dsh 的 ProjectRow）。用户 12-14：换成「目录」，关联文件夹也列进来。
    // 做法只用面板公开的 slot：同 id「project」、更低的 priority 顶掉 dsh 那一行（「环境」没有行就整节不显示），
    // 再注册自己的一节；行用面板约定的 data-session-panel-row / data-row-part 结构，外观跟面板走，「…」菜单是 dsh 的
    // 目录菜单（在 Finder 中显示、复制路径）。下面这段样式同 ProjectRow：名字 · 上级目录，上级放不下 5em 就整个藏掉。
    const PANEL_CSS =
      ".qws-pf{display:flex;flex-wrap:wrap;align-items:baseline;min-width:0;height:1lh;overflow:hidden;white-space:nowrap}" +
      ".qws-pf-name{flex:0 1 auto;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis}" +
      ".qws-pf-parent{flex:1 1 0;min-width:5em;overflow:hidden;color:var(--dsw-alias-label-tertiary);text-overflow:ellipsis}" +
      ".qws-pf-parent::before{padding:0 4px;content:'·'}" +
      // dsh 的会话面板停靠在对话右边时是浮起的卡片（--dsw-elevation-panel 阴影）。Qiao 里改成平的：去掉阴影，加一圈 1px 描边
      // （用户 12-14）。用 outline：dsh 右边 2px 透明边框是留给滚动条的，不能动；outline 跟着圆角走。
      // 窗口窄、面板盖在对话上面时（overlay）它确实浮着，阴影留着。
      "[data-session-panel]:not([data-session-panel=overlay]){box-shadow:none;outline:1px solid var(--qu-border);outline-offset:-1px}";

    /** home 下的路径写成 ~ 开头（同 dsh 的 abbreviateHomePath）。 */
    function shortPath(path, home) {
      if (!home) return path;
      if (path === home) return "~";
      for (const sep of ["/", "\\"]) if (path.startsWith(home.endsWith(sep) ? home : home + sep)) return "~" + sep + path.slice(home.length).replace(/^[\\/]+/, "");
      return path;
    }

    /** 名字和上级目录。 */
    function pathParts(shown) {
      const trimmed = shown.length > 1 ? shown.replace(/[\\/]+$/, "") : shown;
      const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
      if (cut < 0 || trimmed.length === 1) return { name: trimmed, parent: "" };
      return { name: trimmed.slice(cut + 1) || trimmed, parent: cut === 0 ? trimmed.slice(0, 1) : trimmed.slice(0, cut) };
    }

    function FolderRow({ sessionId, path, home, label, actions, useContextMenu, renderFactorySlot }) {
      const { getTriggerProps } = useContextMenu();
      const target = { kind: "directory", value: { sessionId, path } };
      const shown = shortPath(path, home);
      const { name, parent } = pathParts(shown);
      const text = h("span", { className: "qws-pf", tabIndex: 0 },
        h("span", { className: "qws-pf-name" }, name),
        parent ? h("span", { className: "qws-pf-parent" }, parent) : null);
      const Tip = primitives?.Tooltip;
      const Icon = primitives?.IconFolderCloseRegular;
      return h("div", { ...getTriggerProps(target), "data-session-panel-row": "", "data-qiao-folder-row": "" },
        h("span", { "data-row-part": "body" },
          h("span", { "data-row-part": "icon", "aria-hidden": "true" }, Icon ? h(Icon, { size: 16 }) : h(ui.Icons.Folder, { size: 16 })),
          h("span", { "data-row-part": "content" }, Tip ? h(Tip, { label: `${label}\n${shown}`, side: "left", delayMs: 500 }, text) : text)),
        h("span", { "data-row-part": "menu" }, renderFactorySlot("contextMenu.button", { target, label: actions })));
    }

    /** 「目录」一节：工作目录在前（取法同 dsh 的 ProjectRow），后面是所在项目现在能用的关联文件夹。 */
    function FoldersSection({ call, t, sessionId, useProjection, useSessions, useWorkspaces, useContextMenu, renderFactorySlot }) {
      const current = useProjection("workingDirectory");
      const createdIn = useSessions((snapshot) => snapshot.byId[sessionId]?.cwd);
      const workspacePath = useWorkspaces((snapshot) => snapshot.items.find((item) => item.sessionIds.includes(sessionId))?.path);
      const primary = current ?? createdIn ?? workspacePath;
      const [linked, setLinked] = useState({ home: "", folders: [] });
      useEffect(() => {
        let alive = true;
        const load = () => call("session-folders", { sessionId }).then((result) => {
          if (alive && result?.ok) setLinked({ home: result.home ?? "", folders: Array.isArray(result.folders) ? result.folders : [] });
        }).catch(() => {});
        load();
        document.addEventListener(FOLDERS_CHANGED, load);
        return () => {
          alive = false;
          document.removeEventListener(FOLDERS_CHANGED, load);
        };
      }, [sessionId]);
      const common = { sessionId, home: linked.home, actions: t("panelActions"), useContextMenu, renderFactorySlot };
      const rows = [];
      if (primary !== undefined) rows.push(h(FolderRow, { key: `w:${primary}`, ...common, path: primary, label: t("panelWorking") }));
      for (const path of linked.folders) if (path !== primary) rows.push(h(FolderRow, { key: `l:${path}`, ...common, path, label: t("linkedSection") }));
      return rows.length ? h(Fragment, null, rows) : null;
    }

    function WorkspaceDialog({ pick, call, onPicked, onCancel, t, project }) {
      const foldersId = useId();
      const formId = useId();
      // The Mac host passes dropped paths to the page (hostpaths_darwin.go), the
      // same bridge the chat composer uses; without it folders can only be picked.
      const nativeDrop = typeof globalThis.__DSH_HOST_PATHS__?.directoryFor === "function";
      const [dragging, setDragging] = useState(false);
      const [title, setTitle] = useState(project?.displayTitle ?? "");
      const [original, setOriginal] = useState(null);
      const [paths, setPaths] = useState([]);
      const [multiple, setMultiple] = useState(false);
      const [operation, setOperation] = useState(project ? "load" : "");
      const [error, setError] = useState("");
      const [incognito, setIncognito] = useState(false);
      // 「无痕项目」：只在新建时有；没连知识库（没有记忆可关）时不画，同新会话页的无痕开关。
      const canIncognito = !project && globalThis.__QIAO_KB__ != null;
      const busy = operation !== "";

      useEffect(() => {
        const controller = new AbortController();
        call(project ? "folders" : "status", project, controller.signal).then((result) => {
          if (controller.signal.aborted) return;
          if (!project) {
            setMultiple(result.multiple === true);
          } else if (result.ok) {
            setTitle(result.title);
            setPaths(result.paths);
            setOriginal(result.paths);
            setMultiple(true);
          } else {
            setError("saveFailed");
          }
        }).catch(() => {
          if (project && !controller.signal.aborted) setError("saveFailed");
        }).finally(() => {
          if (project && !controller.signal.aborted) setOperation("");
        });
        return () => controller.abort();
      }, [call, project]);

      const canDrop = nativeDrop && !busy && (!project || original);

      function dropHasFiles(event) {
        return [...(event.dataTransfer?.types ?? [])].includes("Files");
      }

      function acceptDrop(event) {
        if (!dropHasFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setDragging(false);
        if (!canDrop) return;
        const bridge = globalThis.__DSH_HOST_PATHS__;
        const dropped = [];
        let invalid = false;
        for (const item of event.dataTransfer.items ?? []) {
          if (item.kind !== "file") continue;
          const entry = item.webkitGetAsEntry?.();
          const path = entry?.isDirectory ? bridge.directoryFor({ name: entry.name }) : "";
          if (path) dropped.push(path);
          else invalid = true;
        }
        const merged = [...new Set([...paths, ...dropped])];
        if (merged.length > (multiple ? 16 : 1)) {
          setError(multiple ? "limit" : "unavailable");
          return;
        }
        setPaths(merged);
        setError(invalid ? "folder" : merged.length === paths.length ? "duplicate" : "");
      }

      function dragOver(event) {
        if (!dropHasFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = canDrop ? "copy" : "none";
        setDragging(canDrop);
      }

      async function addFolder() {
        setOperation("pick");
        setError("");
        try {
          const path = await pick();
          if (typeof path !== "string" || !path) return;
          if (paths.includes(path)) {
            setError("duplicate");
          } else {
            setPaths([...paths, path]);
          }
        } catch {
          setError("pickFailed");
        } finally {
          setOperation("");
        }
      }

      async function submit(event) {
        event.preventDefault();
        if (busy || !title.trim() || !paths.length || (project && !original)) return;
        setError("");
        setOperation("create");
        try {
          const result = project
            ? await call("save-folders", { workspaceId: project.workspaceId, title, paths, original })
            : await call("create", { title, paths, ...(canIncognito && incognito ? { incognito: true } : {}) });
          if (result.ok) {
            if (result.incognito) await reloadGhostProjects(call);
            if (project) document.dispatchEvent(new CustomEvent(FOLDERS_CHANGED));
            if (project) onCancel();
            else onPicked(result.path);
            return;
          }
          setError(errorKeys[result.code] ?? (project ? "saveFailed" : "failed"));
        } catch {
          setError(project ? "saveFailed" : "failed");
        } finally {
          setOperation("");
        }
      }

      const canSubmit = !busy && title.trim() && paths.length && (!project || original);
      const empty = !paths.length && h("div", { className: "qiao-workspace-empty" },
        h("p", null, t(project ? operation === "load" ? "loading" : "saveFailed" : nativeDrop ? "dropHint" : "singleHint")),
        (!project || original) && h(ui.Button, { size: "sm", icon: h(ui.Icons.Plus), loading: operation === "pick", onClick: addFolder }, t("add")));
      // 每个文件夹一行：qiao-ui 的 SettingsRow（行高、分割线由组件定，框是外面的 .qiao-workspace-drop）
      const list = paths.length > 0 && h(Fragment, null,
        paths.map((path, index) => h(ui.SettingsRow, {
          key: path,
          icon: h(ui.Icons.Folder),
          // 名字悬停看完整路径。右边：「主文件夹」标识常显；「设为主文件夹」是行操作，悬停才出现（actions）；移除常显。
          title: h("span", { title: path }, path.split(/[\\/]/).filter(Boolean).at(-1) || path),
          actions: index > 0 && !project ? h(ui.Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => setPaths([path, ...paths.filter(item => item !== path)]) }, t("makePrimary")) : null,
          control: (index === 0 && multiple) || !project || index > 0 ? h(Fragment, null,
            index === 0 && multiple && h(ui.Tag, { size: "sm" }, t("primary")),
            (!project || index > 0) && h(ui.IconButton, { size: "sm", icon: h(ui.Icons.Close), label: `${t("remove")} ${path}`, disabled: busy,
              onClick: () => setPaths(paths.filter(item => item !== path)) })) : null,
        })),
        (!project || original) && multiple && paths.length < 16 && h("div", { className: "qiao-workspace-add" },
          h(ui.Button, { size: "sm", variant: "ghost", icon: h(ui.Icons.Plus), loading: operation === "pick", disabled: busy && operation !== "pick", onClick: addFolder }, t("add"))));
      return h(ui.Dialog, {
        open: true, width: 560, title: t(project ? "manage" : "title"),
        // 忙的时候（读目录、选文件夹、创建中）不让关，同原来的 Esc / × 行为。
        onClose: busy ? undefined : onCancel,
        initialFocus: project ? undefined : "input",
        footer: h(Fragment, null,
          h(ui.Button, { disabled: busy, onClick: onCancel }, t("cancel")),
          h(ui.Button, { variant: "primary", type: "submit", form: formId, disabled: !canSubmit && operation !== "create", loading: operation === "create" },
            t(project ? "save" : operation === "create" ? "working" : "create"))),
      }, h("form", { id: formId, className: "qiao-workspace-form", onSubmit: submit },
        h(ui.Input, { placeholder: t("name"), "aria-label": t("name"), value: title, maxLength: 120, required: true, disabled: busy,
          onValueChange: setTitle }),
        h("section", { className: "qiao-workspace-folders", "aria-labelledby": foldersId },
          h("h3", { id: foldersId, className: "qiao-workspace-label" }, t("folders")),
          h("div", { className: "qiao-workspace-drop", "data-drag": dragging ? "" : undefined, "aria-disabled": busy || undefined,
            onDragEnter: dragOver, onDragOver: dragOver, onDrop: acceptDrop,
            onDragLeave: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false); } },
            empty, list),
          // 主文件夹定了就不能换（项目按它认）：新建、管理都写同一句（用户 12-05，手机同）
          h("p", { className: "qiao-workspace-note" }, t("primaryOnce"))),
        canIncognito && h("div", { className: "qiao-workspace-box" }, h(ui.SettingsRow, {
          icon: h(GhostIcon),
          // 说明放在名字旁边的 ⓘ 上（同模型面板「Agent 团队」），不另起一行提示字。
          title: h("span", { className: "qiao-workspace-title" }, t("incognito"),
            h(ui.Tooltip, { content: t("incognitoTip"), placement: "top" },
              h(ui.IconButton, { size: "sm", label: t("incognitoInfo"), icon: h(ui.Icons.Info), tooltip: false }))),
          control: h(ui.Switch, { checked: incognito, onChange: setIncognito, disabled: busy, "aria-label": t("incognito") }),
        })),
        error && h(ui.Notice, { tone: "danger" }, t(error))));
    }
    function DirectoryFlow(props) {
      return props.open && !props.busy ? h(WorkspaceDialog, props) : null;
    }

    // 对话框、输入框、按钮、列表由 qiao-ui 画；这里只排版，颜色只用 --qu-* 令牌。
    const styleText = `
      .qiao-workspace-form { display: grid; gap: var(--qu-s-5); }
      .qiao-workspace-label { margin: 0 0 var(--qu-s-2); font-size: var(--qu-fs-md); font-weight: var(--qu-fw-semibold); color: var(--qu-fg); }
      .qiao-workspace-drop, .qiao-workspace-box { border: 1px solid var(--qu-border); border-radius: var(--qu-r-lg); overflow: hidden; }
      .qiao-workspace-title { display: inline-flex; align-items: center; gap: var(--qu-s-1); }
      .qiao-workspace-drop[data-drag] { outline: 2px solid var(--qu-primary); outline-offset: 2px; }
      .qiao-workspace-drop[aria-disabled] { opacity: .6; }
      .qiao-workspace-empty { display: flex; flex-direction: column; align-items: center; gap: var(--qu-s-3); padding: var(--qu-s-6) var(--qu-s-4); text-align: center; }
      .qiao-workspace-empty p { margin: 0; color: var(--qu-muted); }
      .qiao-workspace-note { margin: var(--qu-s-2) 0 0; font-size: var(--qu-fs-sm); color: var(--qu-muted); }
      .qiao-workspace-add { display: flex; justify-content: center; padding: var(--qu-s-1) var(--qu-s-2); border-top: 1px solid var(--qu-border); }
    `;
    // 删除确认框正文：几行之间的间距（确认框本身由 qiao-ui 画）。
    const deleteStyleText = ".qiao-workspace-delete{display:flex;flex-direction:column;gap:var(--qu-s-3)}.qiao-workspace-delete p{margin:0}";
    const MANAGE_MENU = "qiao.workspaces.manage-folders";
    const DELETE_MENU = "qiao.workspaces.delete-incognito";
    const OPEN_PROJECT = "qiao:manage-project-folders";

    function ProjectOverlay(props) {
      const [project, setProject] = useState(null);
      useEffect(() => {
        const open = (event) => setProject(event.detail);
        document.addEventListener(OPEN_PROJECT, open);
        return () => document.removeEventListener(OPEN_PROJECT, open);
      }, []);
      return project ? h(WorkspaceDialog, { ...props, project, onCancel: () => setProject(null) }) : null;
    }

    const inject = ["slots", "locale", "uiWorkspace", "remoteAccess", "contextMenus", "inputTriggers"];
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, messages));
      const pick = () => globalThis.__DSH_DIRECTORY_PICKER__?.pick
        ? globalThis.__DSH_DIRECTORY_PICKER__.pick() : ctx.uiWorkspace.pickDirectory();
      const call = async (method, payload, signal) => {
        const response = await fetch(new URL("api/qiao-workspaces", document.baseURI), {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ method, payload }), signal,
        });
        if (!response.ok) throw new Error("Workspace request failed");
        return response.json();
      };
      // 无痕项目：侧栏项目行的幽灵、「删除项目和会话」菜单和确认框（见 GhostIcon 上面的说明）。
      {
        ghostStyle = document.createElement("style");
        ghostStyle.dataset.plugin = "dsh-qiao-workspaces";
        ghostStyle.dataset.pluginCss = "dsh-qiao-workspaces/incognito";
        document.head.append(ghostStyle);
        renderGhostRows();
        ctx.effect(() => () => {
          ghostStyle?.remove();
          ghostStyle = null;
        });
        void reloadGhostProjects(call);
        const t = ctx.locale.bind(NS);
        ctx.slots.inject("contextMenu.icon", () => ctx.slots.register({ name: "contextMenu.icon", key: DELETE_MENU },
          (props) => h(primitives?.IconTrashOutlineRegular ?? ui.Icons.Close, props)));
        ctx.effect(() => ctx.contextMenus.register({
          id: DELETE_MENU,
          target: "workspace",
          // dsh 的「删除项目」是 300：紧跟在它下面。
          order: 310,
          observe: () => [ctx.locale, ghostStore],
          resolve: (workspace) => ghostProjects.ids.has(workspace?.workspaceId) ? [{
            id: "delete",
            label: t("deleteMenu"),
            icon: { key: DELETE_MENU },
            danger: true,
            run: () => document.dispatchEvent(new CustomEvent(OPEN_DELETE, { detail: workspace })),
          }] : [],
        }), "qiao: delete incognito project menu");
        ctx.slots.inject("shell.overlay", () => ctx.slots.register({
          name: "shell.overlay", id: "qiao-incognito-project-delete", locale: NS, inject: () => ({ call, ctx }),
        }, DeleteProjectDialog));
      }
      // 会话面板「目录」一节（见 FoldersSection 上面的说明）。
      {
        const style = document.createElement("style");
        style.textContent = PANEL_CSS;
        document.head.append(style);
        ctx.effect(() => () => style.remove());
        ctx.slots.inject("conversation.session.panel.environment.row", () => ctx.slots.register({
          name: "conversation.session.panel.environment.row", id: "project", priority: -1,
        }, () => null));
        const t = ctx.locale.bind(NS);
        ctx.slots.inject("conversation.session.panel.section", () => ctx.slots.register({
          name: "conversation.session.panel.section", id: "qiao-folders", order: 1, locale: NS,
          label: () => t("panelSection"), inject: () => ({ call }),
        }, FoldersSection));
      }
      // 输入框的「@」：除了 dsh 自己的（只搜工作目录），再列会话所在项目的关联文件夹里的文件（服务端 lib/files.js）。
      // 选中插入绝对路径的 @ 引用，和 dsh 的文件引用同一种写法，模型按 dsh 的说明当作用户点名的文件。
      {
        const t = ctx.locale.bind(NS);
        const SOURCE = "qiao-linked-folders";
        const mentionOf = (item) => {
          const path = (item.path.replaceAll("\\", "/")) + (item.kind === "directory" ? "/" : "");
          if (/[\u0000-\u001f\u007f-\u009f"]/u.test(path)) return undefined;
          return /\s/u.test(path) ? `@"${path}"` : `@${path}`;
        };
        ctx.effect(() => ctx.inputTriggers.registerSource({
          trigger: "@",
          name: SOURCE,
          order: 2,
          showGroupTitle: false,
          async candidates(session, { query, signal }) {
            if (!session?.sessionId || !String(query ?? "").trim()) return [];
            const result = await call("files", { sessionId: session.sessionId, query }, signal).catch(() => undefined);
            if (signal?.aborted || !result?.ok) return [];
            return result.items.flatMap((item) => {
              const mention = mentionOf(item);
              if (mention === undefined) return [];
              const slash = item.rel.lastIndexOf("/");
              const name = item.rel.slice(slash + 1);
              const top = item.folder.replaceAll("\\", "/").split("/").filter(Boolean).pop() ?? item.folder;
              return [{
                name: `${name}${item.kind === "directory" ? "/" : ""}`,
                description: slash < 0 ? top : `${top}/${item.rel.slice(0, slash)}`,
                icon: item.kind === "directory" ? "folder" : "file",
                section: t("linkedSection"),
                value: mention,
              }];
            });
          },
          onPick({ candidate }) {
            if (candidate?.value === undefined) return undefined;
            return { insert: { source: SOURCE, ref: candidate.value, label: candidate.name, appearance: candidate.icon === "folder" ? "folder" : "file", clipboardText: candidate.value } };
          },
          // dsh 的文件预览只开工作目录里的文件，关联文件夹的打不开，引用不做成可点开的。
          openReference: () => false,
          codec: { clipboardText: (ref) => ref, serialize: (ref) => Promise.resolve(ref) },
        }), "qiao: linked-folder @ files");
      }
      ctx.remoteAccess.whenAccess("directoryPicker/pick", () =>
        ctx.remoteAccess.whenAccess("workspace/create", () => {
          const style = document.createElement("style");
          style.textContent = styleText;
          document.head.append(style);
          ctx.effect(() => () => style.remove());
          ctx.slots.inject("shell.overlay", () => ctx.slots.register({
            name: "shell.overlay", id: "qiao-project-folders", locale: NS, inject: () => ({ pick, call }),
          }, ProjectOverlay));
          // 项目右键菜单的「管理项目目录」：Qiao 自己注册（以前借 multi-root 插件的那一项）。同 dsh-qiao-move：直接注册，不包在 inject 里。
          ctx.slots.inject("contextMenu.icon", () => ctx.slots.register({ name: "contextMenu.icon", key: MANAGE_MENU },
            // 用户 12-10：和同一菜单里 dsh 的图标粗细、画法一致（项目目录树，不和「在 Finder 中显示」的文件夹重复）。
            (props) => h(primitives?.IconWorkspaceTreeOutlineRegular ?? ui.Icons.Folder, props)));
          const t = ctx.locale.bind(NS);
          ctx.effect(() => ctx.contextMenus.register({
            id: MANAGE_MENU,
            target: "workspace",
            order: 150,
            observe: () => [ctx.locale],
            resolve: (workspace) => [{
              id: "manage",
              label: t("manage"),
              icon: { key: MANAGE_MENU },
              run: () => document.dispatchEvent(new CustomEvent(OPEN_PROJECT, { detail: workspace })),
            }],
          }), "qiao: manage project folders menu");
          for (const name of [
            "sidebar.workspaces.directoryFlow", "conversation.hero.workspace.directoryFlow", "workspace.picker.directoryFlow",
          ]) {
            ctx.slots.inject(name, () => ctx.slots.register({
              name, priority: -100, locale: NS, inject: () => ({ pick, call }),
            }, DirectoryFlow));
          }
        }));
    }

    return { apply, inject };
  },
});
