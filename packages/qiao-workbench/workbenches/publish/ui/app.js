/*
 * 自媒体分发：导入成片或图片 → Bot 优化标题、描述、话题、封面 → 用户看、改、勾平台 → 发布（框架的确认卡）→ 各平台结果。
 * 设计稿 knowledge-base docs/superpowers/specs/2026-12-10-qiao-publish-workbench-design.md，样式稿 design/qiao-publish-workbench/index.html。
 *
 * 只用 qiao-ui 的组件；数据只在项目的 publish.json 里（model.js 管读法和改法）。
 * 和 Qiao 之间只走桥（Workbench.connect）：读写项目文件、请求动作（optimize / publish / retry，由框架发给 Bot）。
 */
(() => {
  "use strict";
  const { useEffect, useRef, useState, useCallback, Fragment } = React;
  const h = React.createElement;
  const ui = createQiaoUI(React, ReactDOM);
  const I = ui.Icons;
  const M = globalThis.PublishModel;
  const PLATFORMS = M.platformsOf(globalThis.PUBLISH_PLATFORMS);
  const DOC = "publish.json";
  const SAVE_MS = 500;

  // ── 小块 ────────────────────────────────────────────────────────────────
  const errText = (error) => (error instanceof Error ? error.message : String(error));
  const mark = (p, size = 20) => h(ui.Avatar, { name: p.mark, size, color: `var(--qu-avatar-${p.color})` });
  const fmtDur = (sec) => {
    const s = Math.max(0, Math.round(sec || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  const fmtSize = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
  const RATIO = { "3:4": [84, 112], "4:3": [112, 84], "16:9": [150, 84], "9:16": [63, 112] };

  /** 文件地址带上修改时间：Bot 重画了封面，图跟着换。 */
  function useUrl(wb, path, version) {
    return path ? `${wb.files.url(path)}${version ? `?v=${version}` : ""}` : null;
  }

  /** 读媒体的尺寸和时长（导入时记进 publish.json，界面显示用）。 */
  function probe(url, isVideo) {
    return new Promise((resolve) => {
      const done = (info) => resolve(info);
      if (isVideo) {
        const v = document.createElement("video");
        v.preload = "metadata";
        v.onloadedmetadata = () => done({ duration: Math.round(v.duration * 10) / 10, width: v.videoWidth, height: v.videoHeight });
        v.onerror = () => done({});
        v.src = url;
      } else {
        const img = new Image();
        img.onload = () => done({ w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => done({});
        img.src = url;
      }
      setTimeout(() => done({}), 8000);
    });
  }

  /** 输入框的草稿：打字时只改本地，停一会儿（或失焦）再写文件；文件被 Bot 改了、而用户没在打字时跟着换。 */
  function useDraft(value, commit) {
    const [draft, setDraft] = useState(value);
    const editing = useRef(false);
    const timer = useRef(null);
    useEffect(() => {
      if (!editing.current) setDraft(value);
    }, [value]);
    const flush = (v) => {
      clearTimeout(timer.current);
      editing.current = false;
      if (v !== value) commit(v);
    };
    const change = (v) => {
      editing.current = true;
      setDraft(v);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => flush(v), SAVE_MS);
    };
    useEffect(() => () => clearTimeout(timer.current), []);
    return [draft, change, () => flush(draft)];
  }

  // ── 看大图（点图片条里的图、封面右上角的放大镜） ─────────────────────────
  const preview = (() => {
    let state = null;
    const fns = new Set();
    return {
      get: () => state,
      subscribe: (fn) => (fns.add(fn), () => fns.delete(fn)),
      /** urls：这一组图的地址；index：先看哪张。 */
      open(urls, index = 0) {
        state = urls.length ? { urls, index: Math.max(0, Math.min(index, urls.length - 1)) } : null;
        fns.forEach((fn) => fn());
      },
      close() {
        state = null;
        fns.forEach((fn) => fn());
      },
    };
  })();
  function ImagePreview() {
    const state = React.useSyncExternalStore(preview.subscribe, preview.get, preview.get);
    useEffect(() => {
      if (state === null || state.urls.length < 2) return undefined;
      const on = (e) => {
        if (e.key === "ArrowLeft") preview.open(state.urls, (state.index - 1 + state.urls.length) % state.urls.length);
        if (e.key === "ArrowRight") preview.open(state.urls, (state.index + 1) % state.urls.length);
      };
      window.addEventListener("keydown", on);
      return () => window.removeEventListener("keydown", on);
    }, [state]);
    if (state === null) return null;
    const many = state.urls.length > 1;
    const go = (d) => preview.open(state.urls, (state.index + d + state.urls.length) % state.urls.length);
    return h(ui.Dialog, {
      open: true, onClose: () => preview.close(), width: 860, "aria-label": "看大图",
      title: many ? `${state.index + 1} / ${state.urls.length}` : undefined,
      footer: many ? h(ui.ButtonGroup, null, h(ui.Button, { icon: h(I.ChevronLeft), onClick: () => go(-1) }, "上一张"), h(ui.Button, { icon: h(I.ChevronRight), onClick: () => go(1) }, "下一张")) : null,
    }, h("img", { className: "pb-preview-img", src: state.urls[state.index], alt: "" }));
  }

  // ── 文档：读、监听、改（总是先读最新的再改一处） ─────────────────────────
  function useDoc(wb) {
    const [state, setState] = useState({ doc: undefined, error: null });
    const queue = useRef(Promise.resolve());
    const load = useCallback(async () => {
      try {
        const text = await wb.files.read(DOC);
        setState({ doc: JSON.parse(text), error: null });
      } catch (error) {
        // 没有 publish.json：新项目，导入那一屏。别的错（文件坏了、读不了）照实显示。
        let exists = true;
        try {
          const entries = await wb.files.list("");
          exists = (Array.isArray(entries) ? entries : entries?.entries ?? []).some((e) => (typeof e === "string" ? e : e?.name ?? e?.path) === DOC);
        } catch {}
        setState({ doc: null, error: exists ? errText(error) : null });
      }
    }, [wb]);
    useEffect(() => {
      void load();
      const off = wb.files.watch([DOC], () => void load());
      return () => (typeof off === "function" ? off() : undefined);
    }, [wb, load]);
    /** fn(最新的 doc) → 新 doc；排队执行，免得两次改动互相覆盖。 */
    const update = useCallback((fn) => {
      const run = queue.current.then(async () => {
        let latest = null;
        try {
          latest = JSON.parse(await wb.files.read(DOC));
        } catch {}
        const next = fn(latest);
        if (next === latest || next === undefined) return latest;
        await wb.files.write(DOC, `${JSON.stringify(next, null, 2)}\n`);
        setState({ doc: next, error: null });
        return next;
      });
      queue.current = run.catch(() => {});
      return run;
    }, [wb]);
    return { ...state, update, reload: load };
  }

  // ── 账号（共用文件夹 .shared/accounts.json，所有项目共用） ──────────────
  const ACCOUNTS = "accounts.json";
  function useAccounts(wb) {
    const [list, setList] = useState([]);
    const queue = useRef(Promise.resolve());
    const readList = useCallback(async () => {
      try {
        const parsed = JSON.parse(await wb.shared.read(ACCOUNTS));
        return Array.isArray(parsed?.accounts) ? parsed.accounts : [];
      } catch {
        return [];
      }
    }, [wb]);
    useEffect(() => {
      if (!wb.shared) return undefined;
      let live = true;
      const load = () => void readList().then((l) => live && setList(l));
      load();
      const off = wb.shared.watch([ACCOUNTS], load);
      return () => {
        live = false;
        if (typeof off === "function") off();
      };
    }, [wb, readList]);
    /** fn(最新的列表) → 新列表；排队，先读最新的再改。 */
    const update = useCallback((fn) => {
      const run = queue.current.then(async () => {
        const next = fn(await readList());
        await wb.shared.write(ACCOUNTS, `${JSON.stringify({ accounts: next }, null, 2)}\n`);
        setList(next);
        return next;
      });
      queue.current = run.catch(() => {});
      return run;
    }, [wb, readList]);
    return { list, update, supported: Boolean(wb.shared) };
  }

  const ACCOUNT_STATUS = { pending: ["idle", "还没登录"], ok: ["ok", "已登录"], expired: ["danger", "登录失效"] };

  function AccountsView({ wb, accounts, addFor = null, onBack }) {
    const [names, setNames] = useState({});
    const [busy, setBusy] = useState(null);
    const [error, setError] = useState(null);
    const run = (key, work) => {
      setError(null);
      setBusy(key);
      Promise.resolve().then(work).catch((e) => setError(errText(e))).finally(() => setBusy(null));
    };
    // 登录由用户自己来：在 Bot 页右边的浏览器里，用这个号自己的 profile（「抖音·工作号」）打开创作者后台，登好了点「登好了」。
    // 旧框架没有 wb.browse：退回让 Bot 去开（login 动作）。
    const openLogin = (acc) => loginAccount(wb, accounts, acc);
    // 顶上的「添加账号」：先选平台、再起名字（每张平台卡片底下也能直接加）。
    const [adding, setAdding] = useState(addFor ? { platform: addFor, name: "" } : null);
    const add = (p, given) => run(`add:${p.id}`, async () => {
      const label = String(given ?? names[p.id] ?? "").trim();
      if (label === "") throw new Error("先给这个号起个名字，比如「工作号」");
      if (M.accountsFor(accounts.list, p.id).some((a) => a.label === label)) throw new Error(`${p.name}已经有叫「${label}」的号了`);
      const acc = { ...M.newAccount(p.id, label), profile: M.profileName(p, { label }) };
      await accounts.update((list) => [...list, acc]);
      setNames((n) => { const { [p.id]: _gone, ...rest } = n; return rest; });
      await openLogin(acc);
    });
    const login = (acc) => run(`login:${acc.id}`, () => openLogin(acc));
    /**
     * 检查一个号登没登着（框架的 wb.checkLogin：在右边浏览器里用它的 profile 打开这个平台要登录才能看的页面，按清单的规则判断，不经过 Bot）。
     * 旧框架没有这个方法：「登好了」直接当登着，「检查登录状态」退回让 Bot 去看。
     */
    const checkOne = async (acc) => {
      const r = await wb.checkLogin(acc.platform, acc.profile || M.profileName(PLATFORMS.find((x) => x.id === acc.platform), acc));
      await accounts.update((list) => list.map((a) => (a.id === acc.id ? { ...a, status: r.loggedIn ? "ok" : a.status === "ok" ? "expired" : a.status, note: r.loggedIn ? null : r.reason, checkedAt: new Date().toISOString() } : a)));
      return r;
    };
    const loggedIn = (acc) => run(`ok:${acc.id}`, async () => {
      if (typeof wb.checkLogin !== "function") {
        await accounts.update((list) => list.map((a) => (a.id === acc.id ? { ...a, status: "ok", note: null, checkedAt: new Date().toISOString() } : a)));
        return;
      }
      const r = await checkOne(acc);
      if (!r.loggedIn) throw new Error(`还没登上：${r.reason}`);
    });
    const checkAll = () => run("check", async () => {
      if (typeof wb.checkLogin !== "function") return wb.request("check-accounts", {});
      // 一个一个来：都在同一个浏览器页面里开。
      for (const acc of accounts.list) {
        setBusy(`check:${acc.id}`);
        try {
          await checkOne(acc);
        } catch (e) {
          await accounts.update((list) => list.map((a) => (a.id === acc.id ? { ...a, note: errText(e) } : a)));
        }
      }
    });
    const remove = (acc) => run(`rm:${acc.id}`, () => accounts.update((list) => list.filter((a) => a.id !== acc.id)));
    return h("div", { className: "pb-scroll" },
      h("div", { className: "pb-bar" },
        h(ui.Button, { size: "sm", variant: "ghost", icon: h(I.ChevronLeft), onClick: onBack }, "返回"),
        h("span", { className: "pb-bar-title" }, "账号"),
        h("span", { className: "pb-sp" }),
        h(ui.Button, { size: "sm", icon: h(I.Refresh), loading: busy !== null && String(busy).startsWith("check"), disabled: accounts.list.length === 0 || busy !== null, onClick: checkAll }, "检查登录状态"),
        h(ui.Button, { size: "sm", variant: "primary", icon: h(I.Plus), onClick: () => setAdding({ platform: PLATFORMS[0].id, name: "" }) }, "添加账号")),
      adding !== null ? h(ui.Dialog, {
        open: true, title: "添加账号", width: 420, onClose: () => setAdding(null),
        footer: h(ui.ButtonGroup, null,
          h(ui.Button, { onClick: () => setAdding(null) }, "取消"),
          h(ui.Button, { variant: "primary", disabled: adding.name.trim() === "", loading: busy === `add:${adding.platform}`, onClick: () => {
            const p = PLATFORMS.find((x) => x.id === adding.platform);
            setNames((n) => ({ ...n, [p.id]: adding.name }));
            setAdding(null);
            add(p, adding.name);
          } }, "去登录")),
      },
        h("div", { className: "pb-stack" },
          h(ui.Segmented, { block: true, value: adding.platform, "aria-label": "平台", onChange: (v) => setAdding((a) => ({ ...a, platform: v })), options: PLATFORMS.map((p) => ({ value: p.id, label: p.name, icon: mark(p, 16) })) }),
          h(ui.Input, { value: adding.name, autoFocus: true, maxLength: 20, placeholder: "给这个号起个名字，比如 工作号", "aria-label": "账号名字", onValueChange: (v) => setAdding((a) => ({ ...a, name: v })) }))) : null,
      h("div", { className: "pb-acc-body" },
        error ? h(ui.Notice, { tone: "danger", onClose: () => setError(null) }, error) : null,
        // 卡片网格：一个平台一张卡，号一行一个（头像字 + 名字 + 昵称或状态），操作收在「⋯」里；没登好的直接露出「登好了」。
        h("div", { className: "pb-acc-grid" }, PLATFORMS.map((p) => {
          const mine = M.accountsFor(accounts.list, p.id);
          const adding = names[p.id] !== undefined;
          return h(ui.Card, { key: p.id, className: "pb-acc-card", icon: mark(p, 22), title: p.name, extra: mine.length ? h("span", { className: "pb-sub" }, `${mine.length} 个号`) : null },
            mine.length > 0 ? h("div", { className: "pb-acc-list" }, mine.map((acc) => {
              const [tone, text] = busy === `check:${acc.id}` ? ["busy", "正在检查"] : ACCOUNT_STATUS[acc.status] ?? ACCOUNT_STATUS.pending;
              return h("div", { key: acc.id, className: "pb-acc" },
                h(ui.Avatar, { name: acc.label, size: 28, color: `var(--qu-avatar-${p.color})` }),
                h("div", { className: "pb-acc-text" },
                  h("div", { className: "pb-acc-name" }, acc.label),
                  h("div", { className: "pb-acc-sub", title: acc.note || "" }, acc.status === "ok" && acc.nickname ? acc.nickname : h(ui.Status, { tone }, acc.note && acc.status !== "ok" ? acc.note : text))),
                acc.status === "ok" ? null : h(ui.Button, { size: "sm", variant: "primary", loading: busy === `ok:${acc.id}`, onClick: () => loggedIn(acc) }, "登好了"),
                h(ui.Dropdown, {
                  placement: "end",
                  trigger: h(ui.IconButton, { label: `${acc.label}：更多`, icon: h(I.More), size: "sm" }),
                  items: [
                    { key: "login", label: acc.status === "ok" ? "重新登录" : "打开登录页", icon: h(I.Globe), onSelect: () => login(acc) },
                    "-",
                    { key: "rm", label: "移除", icon: h(I.Trash), danger: true, onSelect: () => remove(acc) },
                  ],
                }));
            })) : null,
            adding
              ? h("div", { className: "pb-row pb-acc-add" },
                h(ui.Input, { size: "sm", value: names[p.id], autoFocus: true, placeholder: "名字，比如 工作号", "aria-label": `${p.name}账号名字`, maxLength: 20,
                  onValueChange: (v) => setNames((n) => ({ ...n, [p.id]: v })),
                  onKeyDown: (e) => {
                    if (e.key === "Enter") add(p);
                    if (e.key === "Escape") setNames((n) => { const { [p.id]: _gone, ...rest } = n; return rest; });
                  } }),
                h(ui.Button, { size: "sm", variant: "primary", loading: busy === `add:${p.id}`, onClick: () => add(p) }, "登录"))
              : h(ui.Button, { size: "sm", variant: "ghost", icon: h(I.Plus), className: "pb-acc-new", onClick: () => setNames((n) => ({ ...n, [p.id]: "" })) }, mine.length ? "再加一个号" : "添加账号"));
        }))));
  }

  // ── 顶栏的项目名：点一下改（框架的 wb.rename：文件夹改名，改完页面在新文件夹里重新打开） ──
  function ProjectName({ wb }) {
    const name = wb.project?.name ?? "";
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(name);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const done = useRef(false);
    const can = typeof wb.rename === "function";
    const start = () => {
      if (!can) return;
      done.current = false;
      setDraft(name);
      setError(null);
      setEditing(true);
    };
    const finish = (save) => {
      if (done.current) return;
      done.current = true;
      const next = draft.trim();
      if (!save || next === "" || next === name) {
        setEditing(false);
        return;
      }
      setBusy(true);
      wb.rename(next).then(() => setEditing(false), (e) => {
        setError(errText(e));
        done.current = false;
      }).finally(() => setBusy(false));
    };
    if (editing) {
      return h("span", { className: "pb-name-edit" },
        h(ui.Input, { size: "sm", value: draft, autoFocus: true, maxLength: 60, disabled: busy, invalid: Boolean(error), "aria-label": "项目名",
          onValueChange: setDraft,
          onFocus: (e) => e.target.select(),
          onKeyDown: (e) => {
            if (e.key === "Enter") finish(true);
            if (e.key === "Escape") finish(false);
          },
          onBlur: () => finish(true) }),
        error ? h("span", { className: "pb-name-error", title: error }, error) : null);
    }
    return h("button", { type: "button", className: "pb-name-btn", title: can ? "改名" : name, disabled: !can, onClick: start }, h("span", null, name), can ? h(I.Edit, { width: 13, height: 13 }) : null);
  }

  // ── 导入 ────────────────────────────────────────────────────────────────
  async function importFiles(wb, files, update, onProgress) {
    const kinds = M.classify(files.map((f) => f.name));
    if (kinds.error) throw new Error(kinds.error);
    const byName = new Map(files.map((f) => [f.name, f]));
    const total = files.reduce((n, f) => n + (kinds.kind === "video" && f.name !== kinds.video && !kinds.images.includes(f.name) ? 0 : f.size), 0);
    let sent = 0;
    const put = async (path, file) => {
      const before = sent;
      await wb.files.upload(path, file, (done) => onProgress(Math.min(1, (before + done) / Math.max(1, total))));
      sent += file.size;
      onProgress(Math.min(1, sent / Math.max(1, total)));
    };
    if (kinds.kind === "video") {
      const file = byName.get(kinds.video);
      const ext = (/\.[a-z0-9]+$/i.exec(file.name)?.[0] ?? ".mp4").toLowerCase();
      const path = `video${ext}`;
      await put(path, file);
      const covers = [];
      for (const [i, name] of kinds.images.entries()) {
        const p = `covers/import-${String(i + 1).padStart(2, "0")}-${M.safeName(name, `${i + 1}.jpg`)}`;
        await put(p, byName.get(name));
        covers.push(p);
      }
      const info = await probe(wb.files.url(path), true);
      await update(() => {
        const doc = M.emptyDoc("video", { file: path, size: file.size, name: file.name, ...info }, PLATFORMS);
        doc.common.covers = covers;
        return doc;
      });
    } else {
      const images = [];
      for (const [i, name] of kinds.images.entries()) {
        const p = `images/${String(i + 1).padStart(2, "0")}-${M.safeName(name, `${i + 1}.jpg`)}`;
        await put(p, byName.get(name));
        images.push({ file: p, ...(await probe(wb.files.url(p), false)) });
      }
      await update(() => M.emptyDoc("images", images, PLATFORMS));
    }
    // 不自动让 Bot 开始：用户可能还要加几张图，点「开始优化」再说（用户 12-11）。
  }

  function ImportView({ wb, update }) {
    const [busy, setBusy] = useState(null);
    const [error, setError] = useState(null);
    const run = (files) => {
      if (busy !== null || files.length === 0) return;
      setError(null);
      setBusy(0);
      importFiles(wb, files, update, setBusy).catch((e) => setError(errText(e))).finally(() => setBusy(null));
    };
    return h("div", { className: "pb-drop" }, h(ui.Dropzone, { onFiles: run, accept: "video/*,image/*", multiple: true, disabled: busy !== null },
      h("div", { className: "pb-drop-body" },
        h("div", { className: "pb-drop-title" }, "拖入成片或图片"),
        busy !== null ? h("div", { className: "pb-upload" }, h(ui.Progress, { value: Math.round(busy * 100), max: 100 })) : null,
        error ? h(ui.Notice, { tone: "danger" }, error) : null)));
  }

  // ── 顶部：成片 / 图片 ──────────────────────────────────────────────────
  function VideoTop({ wb, doc, children }) {
    const v = doc.video ?? {};
    const src = useUrl(wb, v.file);
    const sub = [v.duration ? fmtDur(v.duration) : null, v.width ? `${v.width}×${v.height}` : null, v.size ? fmtSize(v.size) : null].filter(Boolean).join(" · ");
    const [big, setBig] = useState(false);
    return h("div", { className: "pb-top" },
      h("div", { className: "pb-sec-h", title: v.name ?? v.file }, h("span", null, "成片"), sub ? h("span", { className: "pb-sub" }, sub) : null),
      h("div", { className: "pb-video-wrap" },
        h("video", { className: "pb-video", src, controls: true, preload: "metadata", playsInline: true }),
        src ? h("span", { className: "pb-zoom" }, h(ui.IconButton, { label: "放大看", icon: h(I.ZoomIn), size: "xs", variant: "on-media", onClick: () => setBig(true) })) : null),
      // 放大看整条成片：大播放器，自带进度条、声音、全屏。
      big ? h(ui.Dialog, { open: true, onClose: () => setBig(false), width: 860, title: v.name ?? "成片" },
        h("video", { className: "pb-video-big", src, controls: true, autoPlay: true, playsInline: true })) : null,
      children);
  }

  /**
   * 往项目里加图片（图片条的「＋」、整页拖进来的）：图文项目接在图片后面，视频项目进封面候选。
   * 文件名带时间戳，不会和已有的撞；顺序以 publish.json 为准。
   */
  async function addImages(wb, update, files) {
    const list = [...files].filter((f) => /\.(jpe?g|png|webp|heic|gif)$/i.test(f.name));
    if (list.length === 0) throw new Error("只能加图片（jpg、png、webp、heic、gif）");
    const stamp = Date.now().toString(36);
    const latest = await update((d) => d);
    const video = latest?.kind !== "images";
    const added = [];
    for (const [i, f] of list.entries()) {
      const p = `${video ? "covers/import" : "images"}/${stamp}-${String(i + 1).padStart(2, "0")}-${M.safeName(f.name, `${i}.jpg`)}`;
      await wb.files.upload(p, f, () => {});
      added.push(video ? p : { file: p, ...(await probe(wb.files.url(p), false)) });
    }
    await update((d) => (video
      ? { ...d, common: { ...(d.common ?? {}), covers: [...(d.common?.covers ?? []), ...added] } }
      : { ...d, images: [...(d.images ?? []), ...added], touched: { ...(d.touched ?? {}), images: true } }));
    return added.length;
  }

  /** 整页接外面拖进来的图片（只认文件，图片条里拖着排顺序不算）；拖进来时盖一层提示。 */
  function PageDrop({ wb, update, enabled, children }) {
    const [over, setOver] = useState(false);
    const [error, setError] = useState(null);
    const depth = useRef(0);
    const isFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
    const on = enabled ? {
      onDragEnter: (e) => { if (!isFiles(e)) return; e.preventDefault(); depth.current += 1; setOver(true); },
      onDragOver: (e) => { if (!isFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; },
      onDragLeave: (e) => { if (!isFiles(e)) return; depth.current = Math.max(0, depth.current - 1); if (depth.current === 0) setOver(false); },
      onDrop: (e) => {
        if (!isFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        setError(null);
        addImages(wb, update, e.dataTransfer.files).catch((err) => setError(errText(err)));
      },
    } : {};
    return h("div", { className: "pb-page", ...on },
      children,
      error ? h("div", { className: "pb-drop-error" }, h(ui.Notice, { tone: "danger", onClose: () => setError(null) }, error)) : null,
      over ? h("div", { className: "pb-drop-over" }, h(I.Upload, { width: 28, height: 28 }), h("span", null, "松开添加图片")) : null);
  }

  function ImagesTop({ wb, doc, update, editable, children }) {
    const [drag, setDrag] = useState(-1);
    const input = useRef(null);
    const images = doc.images ?? [];
    const add = (files) => addImages(wb, update, files).catch(() => {});
    return h("div", { className: "pb-top" },
      h("div", { className: "pb-sec-h" }, h("span", null, "图片"), h("span", { className: "pb-sub" }, `${images.length} 张`)),
      h("div", { className: "pb-strip" },
        images.map((img, i) => h("div", {
          key: img.file, className: "pb-thumb", draggable: editable, "data-drag": drag === i ? "" : undefined, title: img.file, role: "button", tabIndex: 0,
          onClick: () => preview.open(images.map((x) => wb.files.url(x.file)), i),
          onKeyDown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); preview.open(images.map((x) => wb.files.url(x.file)), i); } },
          onDragStart: () => setDrag(i), onDragEnd: () => setDrag(-1), onDragOver: (e) => e.preventDefault(),
          onDrop: () => { if (drag >= 0 && drag !== i) void update((d) => M.moveImage(d, drag, i)); setDrag(-1); },
        },
          h("img", { src: wb.files.url(img.file), alt: "", loading: "lazy" }),
          i === 0 ? h("span", { className: "pb-badge" }, h(ui.Tag, { size: "sm" }, "首图")) : null,
          // 悬停「设为首图」：挪到第一张（首图就是第一张）。
          editable && i > 0 ? h("span", { className: "pb-setfirst", onClick: (e) => e.stopPropagation() }, h(ui.Button, { size: "sm", variant: "on-media", onClick: () => void update((d) => M.setFirstImage(d, i)) }, "设为首图")) : null,
          editable ? h("span", { className: "pb-del", onClick: (e) => e.stopPropagation() }, h(ui.IconButton, { label: "删除", icon: h(I.Close), size: "xs", variant: "on-media", onClick: () => void update((d) => M.removeImage(d, i)) })) : null)),
        editable ? h(Fragment, null,
          h("button", { type: "button", className: "pb-add", "aria-label": "加图片", onClick: () => input.current?.click() }, h(I.Plus, { width: 22, height: 22, strokeWidth: 2 }), h("span", null, "加图片")),
          h("input", { ref: input, type: "file", accept: "image/*", multiple: true, hidden: true, onChange: (e) => { void add(e.target.files ?? []); e.target.value = ""; } })) : null),
      children);
  }

  function Top(props) {
    return props.doc.kind === "images" ? h(ImagesTop, props) : h(VideoTop, props);
  }

  // ── 字段 ────────────────────────────────────────────────────────────────
  function Count({ n, max }) {
    if (!max) return h("span", { className: "pb-count" }, `${n} 字`);
    return h("span", { className: "pb-count", "data-over": n > max ? "" : undefined }, `${n} / ${max}`);
  }

  function FieldHead({ label, owned, onReset, onRewrite, rewriteLabel = "重写", busy }) {
    return h("div", { className: "pb-field-head" },
      h("span", null, label),
      owned ? h(ui.Tag, { size: "sm" }, "单独改过") : null,
      h("span", { className: "pb-sp" }),
      owned ? h(ui.Button, { size: "sm", variant: "ghost", icon: h(I.Refresh), onClick: onReset }, "跟通用稿") : null,
      onRewrite ? h(ui.Button, { size: "sm", variant: "ghost", icon: h(I.Sparkle), disabled: busy, onClick: onRewrite }, rewriteLabel) : null);
  }

  function TitleField({ doc, pid, platform, update, rewrite, pending }) {
    const kind = doc.kind;
    const s = platform ? M.spec(platform, kind) : { title: 30 };
    const value = M.value(doc, pid, "title");
    const [draft, change, flush] = useDraft(value, (v) => void update((d) => M.setField(d, pid, "title", v)));
    if (platform && !s.title && s.title !== null) return null;
    const max = s.title || null;
    const bad = (max && M.len(draft) > max) || (s.titleMin && M.len(draft) > 0 && M.len(draft) < s.titleMin);
    const titles = Array.isArray(doc.common?.titles) ? doc.common.titles : [];
    return h("div", { className: "pb-field" },
      h(FieldHead, { label: s.titleLabel ?? "标题", owned: pid && M.own(doc, pid, "title"), onReset: () => void update((d) => M.resetField(d, pid, "title")) }),
      pending ? h(ui.Skeleton, { height: 36 }) : h(Fragment, null,
        h(ui.Input, { value: draft, invalid: Boolean(bad), "aria-label": "标题", onValueChange: change, onBlur: flush }),
        h(Count, { n: M.len(draft), max }),
        // 候选：输入框下一排小标签，点了就换成它；「再写几个」让 Bot 重写候选。
        !pid ? h("div", { className: "pb-cands" },
          titles.some((c) => c.text !== draft) ? h("span", { className: "pb-sub" }, "换成") : null,
          titles.filter((c) => c.text !== draft).map((c) => h(ui.Tag, { key: c.text, title: c.style ?? undefined, onClick: () => { change(c.text); void update((d) => M.setField(d, null, "title", c.text)); } }, c.text)),
          h(ui.Button, { size: "sm", variant: "ghost", icon: h(I.Sparkle), onClick: () => rewrite("titles") }, titles.length ? "再写几个" : "写几个候选")) : null));
  }

  function DescField({ doc, pid, platform, update, rewrite, pending }) {
    const s = platform ? M.spec(platform, doc.kind) : { desc: 1000 };
    const value = M.value(doc, pid, "desc");
    const [draft, change, flush] = useDraft(value, (v) => void update((d) => M.setField(d, pid, "desc", v)));
    const label = doc.kind === "images" ? "正文" : pid === "kuaishou" ? "作品描述" : pid === "bilibili" ? "简介" : "描述";
    return h("div", { className: "pb-field" },
      h(FieldHead, { label, owned: pid && M.own(doc, pid, "desc"), onReset: () => void update((d) => M.resetField(d, pid, "desc")), onRewrite: pid ? null : () => rewrite("text"), busy: pending }),
      pending ? h(ui.Skeleton, { height: 88 }) : h(Fragment, null,
        h(ui.Textarea, { value: draft, rows: doc.kind === "images" ? 8 : 4, resizable: true, invalid: Boolean(s.desc && M.len(draft) > s.desc), "aria-label": label, onValueChange: change, onBlur: flush }),
        h(Count, { n: M.len(draft), max: s.desc })));
  }

  function TagsField({ doc, pid, platform, update, pending }) {
    const s = platform ? M.spec(platform, doc.kind) : {};
    const field = Boolean(s?.tagMax);
    return h("div", { className: "pb-field" },
      h(FieldHead, { label: field ? `标签 ${M.value(doc, pid, "tags").length} / ${s.tagMax}` : "话题", owned: pid && M.own(doc, pid, "tags"), onReset: () => void update((d) => M.resetField(d, pid, "tags")) }),
      pending ? h(ui.Skeleton, { height: 36 }) : h(ui.TagInput, { value: M.value(doc, pid, "tags"), max: s?.tagMax ?? undefined, placeholder: "添加", onChange: (v) => void update((d) => M.setField(d, pid, "tags", v)) }));
  }

  function CoverField({ wb, doc, pid, platform, update, rewrite, pending }) {
    if (pending) return h("div", { className: "pb-field" }, h(FieldHead, { label: doc.kind === "images" ? "首图" : "封面" }), h("div", { className: "pb-covers" }, [0, 1, 2].map((i) => h(ui.Skeleton, { key: i, width: 84, height: 112 }))));
    if (doc.kind === "images") {
      return h(FirstImageField, { wb, doc, update, rewrite, pending });
    }
    if (!pid) {
      const covers = Array.isArray(doc.common?.covers) ? doc.common.covers : [];
      return h("div", { className: "pb-field" },
        h(FieldHead, { label: "封面", onRewrite: () => rewrite("cover-ai"), rewriteLabel: covers.some((f) => /cover-ai/.test(f)) ? "按标题重新生成" : "按标题生成封面", busy: pending }),
        h("div", { className: "pb-covers" },
          covers.map((file, i) => h("div", { key: file, className: "pb-cover-wrap" },
            h("button", { type: "button", className: "pb-cover pb-cover-pick", "aria-pressed": doc.common.cover === file, title: file, onClick: () => void update((d) => M.setField(d, null, "cover", file)) }, h("img", { src: wb.files.url(file), alt: "" })),
            h("span", { className: "pb-zoom" }, h(ui.IconButton, { label: "看大图", icon: h(I.ZoomIn), size: "xs", variant: "on-media", onClick: () => preview.open(covers.map((f) => wb.files.url(f)), i) }))))));
    }
    const ratios = M.spec(platform, "video")?.covers ?? [];
    return h("div", { className: "pb-field" },
      h(FieldHead, { label: "封面" }),
      h("div", { className: "pb-covers" }, ratios.map((r) => {
        const [w, hh] = RATIO[r] ?? [84, 112];
        const file = M.coverFile(doc, pid, r);
        return h("button", { key: r, type: "button", className: "pb-cover", style: { width: w, height: hh }, title: "看大图", disabled: !file, onClick: () => file && preview.open([wb.files.url(file)]) }, file ? h("img", { src: wb.files.url(file), alt: "" }) : null, h("span", { className: "pb-badge" }, h(ui.Tag, { size: "sm" }, r)));
      })));
  }

  /** 去登录一个号：右边浏览器里用它的 profile 打开创作者后台（框架的 wb.browse），用户自己登；旧框架让 Bot 开。 */
  async function loginAccount(wb, accounts, acc) {
    const p = PLATFORMS.find((x) => x.id === acc.platform);
    const profile = acc.profile || M.profileName(p, acc);
    if (!acc.profile) await accounts.update((list) => list.map((a) => (a.id === acc.id ? { ...a, profile } : a)));
    if (typeof wb.browse === "function") await wb.browse({ url: p.home, profile, create: true });
    else await wb.request("login", { account: acc.id });
  }

  /** 共用文件夹里的一个 JSON（组合这类小东西）：{ value, update(fn) }。 */
  function useSharedJson(wb, file, fallback) {
    const [value, setValue] = useState(fallback);
    const queue = useRef(Promise.resolve());
    const readNow = useCallback(async () => {
      try {
        return JSON.parse(await wb.shared.read(file));
      } catch {
        return fallback;
      }
    }, [wb, file]);
    useEffect(() => {
      if (!wb.shared) return undefined;
      let live = true;
      const load = () => void readNow().then((v) => live && setValue(v));
      load();
      const off = wb.shared.watch([file], load);
      return () => {
        live = false;
        if (typeof off === "function") off();
      };
    }, [wb, file, readNow]);
    const update = useCallback((fn) => {
      const run = queue.current.then(async () => {
        const next = fn(await readNow());
        await wb.shared.write(file, `${JSON.stringify(next, null, 2)}\n`);
        setValue(next);
        return next;
      });
      queue.current = run.catch(() => {});
      return run;
    }, [wb, file, readNow]);
    return { value, update, supported: Boolean(wb.shared) };
  }

  /** 图文的首图：原图 / 首图加字二选一；「换一张」从所有图片里挑一张当首图；右上角按标题生成带字的。 */
  function FirstImageField({ wb, doc, update, rewrite, pending }) {
    const [picking, setPicking] = useState(false);
    const images = doc.images ?? [];
    const first = images[0]?.file;
    const withText = doc.common?.cover ?? null;
    const options = [{ value: "raw", file: first, label: "原图" }].concat(withText ? [{ value: "text", file: withText, label: "首图加字" }] : []);
    return h("div", { className: "pb-field" },
      h(FieldHead, { label: "首图", onRewrite: () => rewrite("cover-ai"), rewriteLabel: withText ? "按标题重新生成" : "按标题生成首图", busy: pending }),
      h("div", { className: "pb-covers" },
        options.map((o, i) => h("div", { key: o.value, className: "pb-cover-wrap" },
          h("button", { type: "button", className: "pb-cover pb-cover-pick", "aria-pressed": (doc.common?.firstText ? "text" : "raw") === o.value, onClick: () => void update((d) => M.setField(d, null, "firstText", o.value === "text")) },
            o.file ? h("img", { src: wb.files.url(o.file), alt: o.label }) : null, h("span", { className: "pb-badge" }, h(ui.Tag, { size: "sm" }, o.label))),
          o.file ? h("span", { className: "pb-zoom" }, h(ui.IconButton, { label: "看大图", icon: h(I.ZoomIn), size: "xs", variant: "on-media", onClick: () => preview.open(options.filter((x) => x.file).map((x) => wb.files.url(x.file)), i) })) : null)),
        images.length > 1 ? h("button", { type: "button", className: "pb-add pb-swap", onClick: () => setPicking(true) }, h(I.Refresh, { width: 18, height: 18 }), h("span", null, "换一张")) : null),
      picking ? h(ui.Dialog, { open: true, title: "选一张当首图", width: 520, onClose: () => setPicking(false) },
        h("div", { className: "pb-pickgrid" }, images.map((img, i) => h("button", { key: img.file, type: "button", className: "pb-cover", "aria-pressed": i === 0, style: { width: 96, height: 128 }, onClick: () => {
          if (i > 0) void update((d) => M.setFirstImage(d, i));
          setPicking(false);
        } }, h("img", { src: wb.files.url(img.file), alt: "" }), i === 0 ? h("span", { className: "pb-badge" }, h(ui.Tag, { size: "sm" }, "现在的")) : null)))) : null);
  }

  function Settings({ wb, doc, platform, update, accounts, onAccounts }) {
    const p = doc.platforms?.[platform.id] ?? {};
    const set = (key, v) => void update((d) => M.setSetting(d, platform.id, key, v));
    const s = M.spec(platform, doc.kind) ?? {};
    const vis = platform.visibility;
    const mine = M.accountsFor(accounts.list, platform.id);
    const chosen = M.chosenAccounts(doc, accounts.list, platform.id).map((a) => a.id);
    // 账号：可以选几个（同一份内容发到几个号）；失效、没登录的旁边直接「重新登录」。
    const accountControl = mine.length === 0
      ? h(ui.Button, { size: "sm", icon: h(I.Plus), onClick: onAccounts }, "添加账号")
      : h("div", { className: "pb-acc-pick" }, mine.map((a) => h("div", { key: a.id, className: "pb-acc-pick-row" },
        h(ui.Checkbox, { checked: chosen.includes(a.id), onChange: () => void update((d) => M.toggleAccount(d, accounts.list, platform.id, a.id)) }, a.nickname ? `${a.label}（${a.nickname}）` : a.label),
        a.status === "ok" ? null : h(ui.Button, { size: "sm", variant: "ghost", icon: h(I.Globe), onClick: () => void loginAccount(wb, accounts, a) }, a.status === "expired" ? "重新登录" : "去登录"))));
    return h(ui.SettingsGroup, { title: "设置" },
      accounts.supported ? h(ui.SettingsRow, { title: "账号", stacked: mine.length > 0, control: accountControl }) : null,
      h(ui.SettingsRow, { title: "可见范围", control: vis ? h(ui.Select, { size: "sm", value: p.settings?.visibility ?? vis[0][0], options: vis.map(([value, label]) => ({ value, label })), onChange: (v) => set("visibility", v) }) : h("span", { className: "pb-sub" }, "发后在管理页改") }),
      s.declare ? h(ui.SettingsRow, { title: "创作声明", control: h(ui.Select, { size: "sm", value: p.settings?.declare ?? "original", options: [{ value: "original", label: "原创" }, { value: "repost", label: "转载" }], onChange: (v) => set("declare", v) }) }) : null,
      h(ui.SettingsRow, { title: "含 AI 生成内容", control: h(ui.Switch, { "aria-label": "含 AI 生成内容", checked: p.settings?.aigc === true, onChange: (v) => set("aigc", v) }) }));
  }

  // ── 编辑和优化中 ────────────────────────────────────────────────────────
  const PREFS = "prefs.json";
  function EditView({ wb, doc, update, stage, accounts, onAccounts, onAddAccount, focus }) {
    const [tab, setTab] = useState(focus ?? "common");
    const [error, setError] = useState(null);
    const [sending, setSending] = useState(false);
    const [saving, setSaving] = useState(null);
    const prefs = useSharedJson(wb, PREFS, { last: null, combos: [] });
    useEffect(() => {
      if (focus) setTab(focus);
    }, [focus]);
    const kind = doc.kind;
    const accList = accounts.supported ? accounts.list : undefined;
    const usable = PLATFORMS.filter((p) => M.spec(p, kind) !== null);
    const platform = tab === "common" ? null : usable.find((p) => p.id === tab) ?? null;
    const pid = platform?.id ?? null;
    const optimizing = stage === "optimize";
    const stepList = M.steps(doc);
    const pendingOf = (key) => optimizing && stepList.find((s) => s.key === key)?.state !== "done";
    const rewrite = (only) => {
      setError(null);
      // 「重写」就是用户让 Bot 重来这一项：页面这边先把这一项的「用户改过」标记拿掉。
      const keys = { titles: ["common.title"], text: ["common.desc", "common.tags"], covers: ["common.cover", "common.firstText", "images"], "cover-ai": ["common.cover"] }[only] ?? [];
      const step = only === "cover-ai" ? "covers" : only;
      void update((d) => ({ ...d, optimize: { step, done: (d.optimize?.done ?? []).filter((k) => k !== step), only }, touched: Object.fromEntries(Object.entries(d.touched ?? {}).filter(([k]) => !keys.includes(k))) }))
        .then(() => wb.request("optimize", { only }))
        .catch((e) => setError(errText(e)));
    };
    const chosen = M.selected(doc, usable, accounts.list, accounts.supported);
    const bad = chosen.filter((p) => M.issues(doc, p, accList).length > 0);
    /** 当前的选择（平台 → 号）：组合用。 */
    const selection = () => Object.fromEntries(usable.filter((p) => doc.platforms?.[p.id]?.on).map((p) => [p.id, M.chosenAccounts(doc, accounts.list, p.id).map((a) => a.id)]));
    const applySelection = (sel) => void update((d) => {
      let next = JSON.parse(JSON.stringify(d));
      for (const p of usable) {
        next.platforms[p.id] = { ...(next.platforms[p.id] ?? {}), on: Object.hasOwn(sel, p.id) };
        if (Array.isArray(sel[p.id]) && sel[p.id].length) next = M.setField(next, p.id, "accounts", sel[p.id].filter((id) => M.accountsFor(accounts.list, p.id).some((a) => a.id === id)));
      }
      return next;
    });
    const publish = async () => {
      setError(null);
      // 有问题的平台：不悄悄跳过，切到第一个出错的页签（页签顶上列着问题）。
      if (bad.length > 0) {
        setTab(bad[0].id);
        return;
      }
      setSending(true);
      const ids = chosen.map((p) => p.id);
      try {
        // 先排上队（页面马上换到发布中），用户在确认卡上取消了再退回。
        await update((d) => M.markQueued(d, ids, accounts.list));
        const result = await wb.request("publish", { platforms: ids, summary: summaryOf(doc, chosen, accounts.list) });
        if (result?.cancelled) await update((d) => M.unqueue(d, ids));
        else if (prefs.supported) void prefs.update((v) => ({ ...v, last: selection() })).catch(() => {});
      } catch (e) {
        await update((d) => M.unqueue(d, ids)).catch(() => {});
        setError(errText(e));
      } finally {
        setSending(false);
      }
    };
    const tabs = [{ value: "common", label: "通用" }].concat(usable.map((p) => ({ value: p.id, label: h("span", { className: "pb-tablabel" }, p.name, M.issues(doc, p, accList).length ? h(ui.Badge, { dot: true }) : null) })));
    const props = { wb, doc, pid, platform, update, rewrite };
    const steps = optimizing ? h(ui.Steps, { direction: "horizontal", size: "sm", current: Math.max(0, stepList.findIndex((s) => s.state !== "done")), items: stepList.map((s) => ({ title: s.label })) }) : null;
    const problems = platform ? M.issues(doc, platform, accList) : [];
    // 话题超过这个平台的上限：一键只留前 N 个（写成这个平台单独的话题）。
    const topicMax = platform ? M.spec(platform, kind)?.topicMax : null;
    const topicFix = topicMax && M.value(doc, pid, "tags").length > topicMax
      ? h(ui.Button, { size: "sm", onClick: () => void update((d) => M.setField(d, pid, "tags", M.value(d, pid, "tags").slice(0, topicMax))) }, `只留前 ${topicMax} 个`)
      : null;
    // 组合：上次用的、全部、存过的；把现在的选择存成组合。
    const combos = prefs.supported ? h(ui.Dropdown, {
      placement: "start",
      trigger: h(ui.IconButton, { label: "平台组合", icon: h(I.Layers), size: "sm" }),
      items: [
        { group: "平台组合" },
        { key: "last", label: "上次用的", disabled: !prefs.value?.last, onSelect: () => prefs.value?.last && applySelection(prefs.value.last) },
        { key: "all", label: "全部平台", onSelect: () => applySelection(Object.fromEntries(usable.map((p) => [p.id, null]))) },
        ...(prefs.value?.combos ?? []).map((c, i) => ({ key: `c${i}`, label: c.name, desc: Object.keys(c.sel ?? {}).map((id) => PLATFORMS.find((p) => p.id === id)?.name).filter(Boolean).join("、"), onSelect: () => applySelection(c.sel ?? {}) })),
        "-",
        { key: "save", label: "存成组合…", icon: h(I.Plus), onSelect: () => setSaving("") },
      ],
    }) : null;
    // 宽：左素材（成片 / 图片 + 封面 / 首图）、右文案，各自滚动；窄：一栏，素材在上。宽窄由 .pb-main 的容器宽度定（style.css）。
    return h(Fragment, null,
      h("div", { className: "pb-main" }, h("div", { className: "pb-cols" },
        h("div", { className: "pb-left" },
          h(Top, { wb, doc, update, editable: !optimizing }),
          h(CoverField, { ...props, pid: null, platform: null, pending: pendingOf("covers") })),
        h("div", { className: "pb-right" },
          h("div", { className: "pb-tabs" },
            h(ui.Tabs, { items: tabs, value: tab, onChange: setTab, "aria-label": "平台" })),
          h("div", { className: "pb-fields" },
            steps,
            error ? h(ui.Notice, { tone: "danger", onClose: () => setError(null) }, error) : null,
            problems.length ? h(ui.Notice, { tone: "danger", title: `${platform.name}还发不了`, action: topicFix }, problems.join("；")) : null,
            h(TitleField, { ...props, pending: pendingOf("titles") }),
            h(DescField, { ...props, pending: pendingOf("text") }),
            h(TagsField, { ...props, pending: pendingOf("text") }),
            // 视频在平台页签上看这个平台要的封面比例（通用的封面在左边）。
            kind !== "images" && platform ? h(CoverField, { ...props, pending: pendingOf("covers") }) : null,
            platform ? h(Settings, { wb, doc, platform, update, accounts, onAccounts }) : null)))),
      h("div", { className: "pb-foot" },
        combos,
        usable.map((p) => h(PlatformPick, { key: p.id, wb, doc, platform: p, update, accounts, onAccounts, onAddAccount })),
        h("span", { className: "pb-sp" }),
        h(ui.Button, { variant: "primary", icon: h(I.Send), loading: sending, disabled: optimizing || chosen.length === 0, onClick: () => void publish() }, `发布到 ${chosen.length} 个平台`)),
      saving !== null ? h(ui.Dialog, {
        open: true, title: "存成组合", width: 360, onClose: () => setSaving(null),
        footer: h(ui.ButtonGroup, null, h(ui.Button, { onClick: () => setSaving(null) }, "取消"), h(ui.Button, { variant: "primary", disabled: saving.trim() === "", onClick: () => {
          const name = saving.trim();
          void prefs.update((v) => ({ ...v, combos: [...(v?.combos ?? []).filter((c) => c.name !== name), { name, sel: selection() }].slice(-12) }));
          setSaving(null);
        } }, "保存")),
      }, h(ui.Input, { value: saving, autoFocus: true, maxLength: 20, placeholder: "比如 视频三件套", "aria-label": "组合名字", onValueChange: setSaving })) : null);
  }

  /**
   * 底栏的一个平台：分体按钮。字标 + 选中的号的头像；点了切换发不发（没选的整颗变淡），箭头里多选号、失效的号直接重新登录；
   * 选的号有失效 / 没登录的，按钮上一个红点。
   */
  function PlatformPick({ wb, doc, platform: p, update, accounts, onAccounts, onAddAccount }) {
    // 打勾 = 勾着并且选了号；没选号就不打勾、不算要发的。
    const on = M.isPicked(doc, p, accounts.list, accounts.supported);
    /** 点按钮：打着勾就取消；没打勾：这个平台一个号都没有就去添加，有号就勾上并选一个登着的号。 */
    const click = () => {
      if (on) return void update((d) => ({ ...d, platforms: { ...d.platforms, [p.id]: { ...(d.platforms?.[p.id] ?? {}), on: false } } }));
      if (accounts.supported && M.accountsFor(accounts.list, p.id).length === 0) return onAddAccount?.(p.id);
      void update((d) => M.pickPlatform(d, accounts.list, p.id));
    };
    const mine = M.accountsFor(accounts.list, p.id);
    const chosen = M.chosenAccounts(doc, accounts.list, p.id);
    const broken = chosen.filter((a) => a.status !== "ok");
    // 选的号都发过了：按钮上标「已发」，菜单里「再发一次」（作品删了要重发的时候）。
    const runs = M.runsOf(doc, p.id);
    const keys = M.runKeys(doc, accounts.list, p.id);
    const allDone = on && keys.length > 0 && keys.every((k) => runs[k]?.status === "done");
    const items = accounts.supported && mine.length > 0 ? [
      { group: `${p.name}账号` },
      ...mine.map((a) => ({
        key: a.id,
        label: a.label,
        desc: a.nickname || (ACCOUNT_STATUS[a.status] ?? ACCOUNT_STATUS.pending)[1],
        checked: chosen.some((c) => c.id === a.id),
        onSelect: () => void update((d) => M.toggleOn(M.toggleAccount(d, accounts.list, p.id, a.id), p.id)),
      })),
      ...(broken.length ? ["-", ...broken.map((a) => ({ key: `login:${a.id}`, label: `重新登录「${a.label}」`, icon: h(I.Globe), onSelect: () => void loginAccount(wb, accounts, a) }))] : []),
      ...(allDone ? ["-", { key: "again", label: "再发一次", icon: h(I.Refresh), onSelect: () => void update((d) => M.clearDone(d, p.id)) }] : []),
      "-",
      { key: "manage", label: "管理账号", icon: h(I.User), onSelect: onAccounts },
    ] : undefined;
    const faces = chosen.length ? h("span", { className: "pb-pick-faces" }, chosen.slice(0, 3).map((a) => h(ui.Avatar, { key: a.id, name: a.label, size: 16, color: `var(--qu-avatar-${p.color})` })), chosen.length > 3 ? h("span", { className: "pb-pick-more-n" }, `+${chosen.length - 3}`) : null) : null;
    const label = h("span", { className: "pb-pick-label" }, mark(p, 16), h("span", null, p.name), faces, broken.length ? h(ui.Badge, { dot: true }) : null, allDone ? h(ui.Tag, { size: "sm", tone: "ok" }, "已发") : null);
    const title = [p.name, ...chosen.map((a) => a.nickname || a.label)].join(" · ") + (broken.length ? `（${broken.map((a) => a.label).join("、")} 要重新登录）` : "");
    if (!ui.SplitButton) return h(ui.Button, { size: "sm", "aria-pressed": on, title, onClick: click }, label);
    return h(ui.SplitButton, { className: on ? undefined : "pb-pick-off", pressed: on, check: true, title, onClick: click, menuLabel: `换${p.name}的账号`, placement: "start", items }, label);
  }

  /** 确认卡上显示的（框架画在页面外面）：每个平台的字标、标题、首图、发到哪些号、可见范围。 */
  function summaryOf(doc, platforms, accounts = []) {
    return {
      title: `发布到 ${platforms.length} 个平台`,
      items: platforms.map((p) => {
        const s = M.spec(p, doc.kind);
        const vis = p.visibility?.find(([v]) => v === (doc.platforms[p.id]?.settings?.visibility ?? p.visibility[0][0]))?.[1] ?? "公开";
        const text = s.title ? M.value(doc, p.id, "title") : String(M.value(doc, p.id, "desc")).split("\n")[0];
        const accs = M.chosenAccounts(doc, accounts, p.id).map((a) => a.nickname || a.label).join("、");
        return { label: p.name, title: text.slice(0, 80), detail: [accs || null, vis].filter(Boolean).join(" · "), image: M.coverFile(doc, p.id, s.covers?.[0] ?? null) };
      }),
    };
  }

  // ── 发布中 / 结果 ───────────────────────────────────────────────────────
  const STATUS = {
    draft: ["idle", "没发"],
    queued: ["idle", "排队中"],
    publishing: ["busy", "正在发布"],
    "need-user": ["warn", "要你处理"],
    unknown: ["warn", "要核对"],
    done: ["ok", "已发布"],
    failed: ["danger", "没发出去"],
  };

  /** 结果页：一个平台、一个号一行。失败的「重试」「去修改」；原因放在悬停提示里。 */
  function RunsView({ wb, doc, update, stage, accounts, onEdit }) {
    const [error, setError] = useState(null);
    const usable = PLATFORMS.filter((p) => M.spec(p, doc.kind) !== null && doc.platforms?.[p.id]?.on);
    const rows = usable.flatMap((p) => Object.entries(M.runsOf(doc, p.id)).map(([key, run]) => ({ p, key, run, acc: accounts.list.find((a) => a.id === key) ?? null })));
    const ok = rows.filter((r) => r.run?.status === "done").length;
    const retry = (pid, key) => {
      setError(null);
      void update((d) => M.markQueued(d, [pid], accounts.list, key))
        .then(() => wb.request("retry", key === M.NO_ACCOUNT ? { platform: pid } : { platform: pid, account: key }))
        .catch((e) => {
          setError(errText(e));
          void update((d) => M.unqueue(d, [pid]));
        });
    };
    return h("div", { className: "pb-scroll" },
      h(Top, { wb, doc, update, editable: false }),
      h("div", { className: "pb-runs" },
        h(ui.SectionTitle, { actions: stage === "done" ? h(ui.Button, { size: "sm", icon: h(I.Edit), onClick: () => onEdit(null) }, "返回编辑") : null }, `${stage === "done" ? "发布结果" : "正在发布"} ${ok} / ${rows.length}`),
        error ? h(ui.Notice, { tone: "danger", onClose: () => setError(null) }, error) : null,
        h(ui.List, null, rows.map(({ p, key, run, acc }) => {
          const [tone, label] = STATUS[run?.status] ?? STATUS.draft;
          const s = M.spec(p, doc.kind);
          const who = run?.accountName || acc?.nickname || acc?.label || null;
          const act = run?.status === "done" && /^https?:\/\//.test(run.url ?? "") ? h(ui.Button, { size: "sm", icon: h(I.External), disabled: typeof wb.open !== "function", onClick: () => void wb.open(run.url).catch((e) => setError(errText(e))) }, "查看")
            : run?.status === "failed" ? h(Fragment, null,
              h(ui.Button, { size: "sm", variant: "ghost", icon: h(I.Edit), onClick: () => onEdit(p.id) }, "去修改"),
              h(ui.Button, { size: "sm", icon: h(I.Refresh), onClick: () => retry(p.id, key) }, "重试"))
            : null;
          return h(ui.ListItem, {
            key: `${p.id}:${key}`, icon: mark(p, 28), title: [p.name, who].filter(Boolean).join(" · "),
            desc: s.title ? M.value(doc, p.id, "title") : String(M.value(doc, p.id, "desc")).split("\n")[0],
            meta: h("span", { className: "pb-run-meta" }, h("span", { title: run?.note || "" }, h(ui.Status, { tone }, label)), act),
          });
        }))));
  }

  // ── 导入好了，等用户点「开始优化」 ─────────────────────────────────────
  function ReadyView({ wb, doc, update }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const empty = doc.kind === "images" ? !(doc.images?.length > 0) : !doc.video?.file;
    const start = async () => {
      setError(null);
      setBusy(true);
      try {
        await update((d) => ({ ...d, optimize: { step: "queued", done: [] } }));
        await wb.request("optimize", {});
      } catch (e) {
        await update((d) => ({ ...d, optimize: null })).catch(() => {});
        setError(errText(e));
      } finally {
        setBusy(false);
      }
    };
    const draftStart = async () => {
      setError(null);
      try {
        await wb.request("optimize", {}, { draft: true });
      } catch (e) {
        setError(errText(e));
      }
    };
    return h(Fragment, null,
      h("div", { className: "pb-scroll" },
        h(Top, { wb, doc, update, editable: true }),
        error ? h("div", { className: "pb-fields" }, h(ui.Notice, { tone: "danger", onClose: () => setError(null) }, error)) : null),
      h("div", { className: "pb-foot" },
        h("span", { className: "pb-sp" }),
        // 开始优化：点了直接开始；箭头里「先在聊天里说明再开始」把动作放进左边输入框（不发），用户补一句（比如「这是 WOA 游戏截图」）一起发。
        ui.SplitButton
          ? h(ui.SplitButton, { size: "md", variant: "primary", onClick: () => void start(), disabled: empty || busy, menuLabel: "更多开始方式", placement: "end",
            items: [{ key: "draft", label: "先在聊天里说明再开始", icon: h(I.Chat), onSelect: () => void draftStart() }] }, h(I.Sparkle), busy ? "正在开始…" : "开始优化")
          : h(ui.Button, { variant: "primary", icon: h(I.Sparkle), loading: busy, disabled: empty, onClick: () => void start() }, "开始优化")));
  }

  // ── 页面 ────────────────────────────────────────────────────────────────
  function App({ wb }) {
    const { doc, error, update, reload } = useDoc(wb);
    const accounts = useAccounts(wb);
    const [view, setView] = useState("main");
    const [addFor, setAddFor] = useState(null);
    const [editing, setEditing] = useState(false);
    const [focus, setFocus] = useState(null);
    const stageNow = doc ? M.stage(doc) : null;
    // 又发了一次：发完要回到结果页，不停在编辑页。
    useEffect(() => {
      if (stageNow === "publishing") setEditing(false);
    }, [stageNow]);
    if (view === "accounts") return h(AccountsView, { wb, accounts, addFor, onBack: () => {
      setView("main");
      setAddFor(null);
    } });
    if (doc === undefined) return h("div", { className: "pb-center" }, h(ui.Spinner));
    if (error) return h("div", { className: "pb-center" }, h(ui.Notice, { tone: "danger", action: h(ui.Button, { size: "sm", onClick: () => void reload() }, "重新读取") }, `publish.json 读不了：${error}`));
    const stage = M.stage(doc);
    const bar = h("div", { className: "pb-bar" },
      h(ProjectName, { wb }),
      h("span", { className: "pb-sp" }),
      accounts.supported ? h(ui.Button, { size: "sm", variant: "ghost", icon: h(I.User), onClick: () => setView("accounts") }, `账号${accounts.list.length ? ` ${accounts.list.length}` : ""}`) : null);
    // 导入那一屏有自己的拖放区；发布中不收。
    const dropOk = stage === "ready" || stage === "edit" || (stage === "done" && editing);
    const withBar = (body) => h(PageDrop, { wb, update, enabled: dropOk }, bar, body);
    if (stage === "import") return withBar(h(ImportView, { wb, update }));
    if (stage === "ready") return withBar(h(ReadyView, { wb, doc, update }));
    if (stage === "publishing" || (stage === "done" && !editing)) return withBar(h(RunsView, { wb, doc, update, stage, accounts, onEdit: (pid) => {
      // 「去修改」：回编辑页、切到这个平台；结果里失败和要处理的清掉（发出去的留着）。
      setFocus(pid);
      setEditing(true);
      void update((d) => M.clearResults(d));
    } }));
    return withBar(h(EditView, { wb, doc, update, stage, accounts, focus, onAccounts: () => setView("accounts"), onAddAccount: (pid) => {
      // 底栏点了一个还没有号的平台：去账号页，「添加账号」弹窗里平台已经选好。
      setAddFor(pid);
      setView("accounts");
    } }));
  }

  function Root() {
    const [wb, setWb] = useState(null);
    const [error, setError] = useState(null);
    useEffect(() => {
      Workbench.connect().then(setWb, (e) => setError(errText(e)));
    }, []);
    if (error) return h("div", { className: "pb-center" }, h(ui.Notice, { tone: "danger" }, error));
    if (wb === null) return h("div", { className: "pb-center" }, h(ui.Spinner));
    return h(Fragment, null, h(App, { wb }), h(ImagePreview), h(ui.ToastHost));
  }

  ReactDOM.createRoot(document.getElementById("app")).render(h(Root));
})();
