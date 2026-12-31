/*
 * 自媒体分发：publish.json 的读法和改法（设计稿 knowledge-base docs/superpowers/specs/2026-12-10-qiao-publish-workbench-design.md §3.2）。
 * 纯函数，不碰界面：页面（app.js）和测试（test/publish.test.mjs，node 里用 vm 跑）共用。
 *
 * publish.json 是唯一的真实来源，Bot 和页面都改它：
 *   kind        "video" | "images"
 *   video       { file, duration, width, height }               视频项目的成片
 *   images      [{ file, w, h }]                                 图文项目的图片，数组顺序就是发布顺序，第一张是封面
 *   optimize    { step, done: [] }                               Bot 优化到哪一步（step === "done" 是做完了）
 *   common      { titles: [{ text, style }], title, desc, tags: [], covers: [], cover, firstText }
 *   platforms   { <id>: { on, title?, desc?, tags?, cover?: { "<比例>": 文件 }, settings: {}, status, note, url, account, publishedAt } }
 *               title / desc / tags 是 null 或没有 = 跟通用稿
 *   touched     { "common.title": true, "platforms.douyin.desc": true }   用户在页面里改过的字段：Bot 不覆盖
 * 页面写文件前总是先读最新的再改一个字段（Bot 可能正在写），所以这里的改法都是「在给定的 doc 上改一处，回新 doc」。
 */
(function (root) {
  "use strict";

  const STATUS_ACTIVE = ["queued", "publishing"];
  const STATUS_RESULT = ["done", "failed", "need-user", "unknown"];
  const STEPS = {
    video: [["watch", "看片"], ["titles", "标题"], ["text", "描述和话题"], ["covers", "封面"], ["adapt", "各平台适配"]],
    images: [["watch", "看图"], ["titles", "标题"], ["text", "正文和话题"], ["covers", "首图"], ["adapt", "各平台适配"]],
  };
  const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv)$/i;
  const IMAGE_EXT = /\.(jpe?g|png|webp|heic|gif)$/i;

  const len = (s) => [...String(s ?? "")].length;
  const clone = (x) => JSON.parse(JSON.stringify(x ?? null));

  function platformsOf(data) {
    return Array.isArray(data?.platforms) ? data.platforms : [];
  }

  /** 平台在这种项目里的规则（没有 = 这种项目不发这个平台）。 */
  function spec(platform, kind) {
    return platform?.[kind === "images" ? "images" : "video"] ?? null;
  }

  /** 一个字段在某个平台上的实际值：平台单独改过就用平台的，否则用通用稿。pid 为 null 是通用稿本身。 */
  function value(doc, pid, key) {
    const own = pid ? doc?.platforms?.[pid]?.[key] : undefined;
    if (own !== undefined && own !== null) return own;
    const common = doc?.common?.[key];
    if (key === "tags") return Array.isArray(common) ? common : [];
    return common ?? "";
  }

  /** 平台单独改过这个字段没有。 */
  function own(doc, pid, key) {
    const v = pid ? doc?.platforms?.[pid]?.[key] : undefined;
    return v !== undefined && v !== null;
  }

  /** 发布这个平台时实际的标题（快手、B站图文没有标题框：标题并进正文开头，这里回空串）。 */
  function titleLimit(platform, kind) {
    const s = spec(platform, kind);
    return s === null ? null : s.title;
  }

  // ── 账号（工作台共用文件夹的 accounts.json：{ accounts: [{ id, platform, label, profile, nickname, status, note, checkedAt }] }）──
  // status：pending（加了还没登录）、ok（登着）、expired（登录失效）。profile 是 Qiao 浏览器的 profile 名，Bot 登录时建。

  function accountsFor(list, pid) {
    return (Array.isArray(list) ? list : []).filter((a) => a && a.platform === pid);
  }

  /**
   * 这个平台发到哪些号（可以几个）：选过的（platforms[pid].accounts，还在的）；旧文件的单个 account 也认；
   * 没选过且只有一个号就用它；否则 []。
   */
  function chosenAccounts(doc, list, pid) {
    const mine = accountsFor(list, pid);
    const p = doc?.platforms?.[pid] ?? {};
    const ids = Array.isArray(p.accounts) ? p.accounts : p.account ? [p.account] : null;
    if (ids !== null) return mine.filter((a) => ids.includes(a.id));
    return mine.length === 1 ? [mine[0]] : [];
  }
  /** 第一个选中的号（只要一个的地方用）。 */
  function chosenAccount(doc, list, pid) {
    return chosenAccounts(doc, list, pid)[0] ?? null;
  }
  /** 选上 / 取消一个号（多选）。写成 accounts 列表，旧的 account 字段拿掉。 */
  function toggleAccount(doc, list, pid, id) {
    const now = chosenAccounts(doc, list, pid).map((a) => a.id);
    const ids = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
    const next = setField(doc, pid, "accounts", ids);
    delete next.platforms[pid].account;
    return next;
  }
  /** 只选这一个号。 */
  function onlyAccount(doc, pid, id) {
    const next = setField(doc, pid, "accounts", [id]);
    delete next.platforms[pid].account;
    return next;
  }

  // ── 发布结果：每个平台、每个号一份（platforms[pid].runs[账号 id]；没有账号的平台用 "_"，浏览器当前的 profile） ──
  const NO_ACCOUNT = "_";
  /** 这个平台的结果表；旧文件只有平台级的 status 时当成一个 "_"。 */
  function runsOf(doc, pid) {
    const p = doc?.platforms?.[pid] ?? {};
    if (p.runs && typeof p.runs === "object") return p.runs;
    if (p.status && p.status !== "draft") return { [NO_ACCOUNT]: { status: p.status, note: p.note ?? null, url: p.url ?? null, accountName: p.accountName ?? p.account ?? null, publishedAt: p.publishedAt ?? null } };
    return {};
  }
  /** 这次要发的「号」：选了号就是这些号，平台没有号就是 "_"；有号却一个没选就是 []（发不了）。 */
  function runKeys(doc, list, pid) {
    if (accountsFor(list, pid).length === 0) return [NO_ACCOUNT];
    return chosenAccounts(doc, list, pid).map((a) => a.id);
  }

  /** 这个号的浏览器 profile 名：「平台名·名字」（一个 profile 只放一个平台的一个号）。 */
  function profileName(platform, acc) {
    return `${platform?.name ?? ""}·${String(acc?.label ?? "").trim()}`.slice(0, 40);
  }

  /** 新加一个号（等用户登录）。id 只用字母数字和 -：动作参数只收短词。 */
  function newAccount(pid, label, rand = () => Math.random().toString(16).slice(2, 10)) {
    return { id: `acc-${pid}-${rand()}`, platform: pid, label: String(label ?? "").trim().slice(0, 20), profile: null, nickname: null, status: "pending", note: null, checkedAt: null };
  }

  /** 一个平台现在的问题（超字数、短标题太短、图片太多、话题太多、没选账号），每条一句话；没有回 []。accounts 不给就不查账号。 */
  function issues(doc, platform, accounts) {
    const kind = doc?.kind === "images" ? "images" : "video";
    const s = spec(platform, kind);
    if (s === null) return [];
    const out = [];
    const t = value(doc, platform.id, "title");
    if (s.title && len(t) > s.title) out.push(`标题超出 ${len(t) - s.title} 字`);
    if (s.titleMin && len(t) > 0 && len(t) < s.titleMin) out.push(`${s.titleLabel ?? "标题"}少于 ${s.titleMin} 字`);
    const d = value(doc, platform.id, "desc");
    if (s.desc && len(d) > s.desc) out.push(`正文超出 ${len(d) - s.desc} 字`);
    if (s.tagMax && value(doc, platform.id, "tags").length > s.tagMax) out.push(`标签超过 ${s.tagMax} 个`);
    if (kind === "images" && s.max && (doc.images?.length ?? 0) > s.max) out.push(`图片超过 ${s.max} 张`);
    if (s.topicMax && value(doc, platform.id, "tags").length > s.topicMax) out.push(`话题超过 ${s.topicMax} 个（多出来的不会变成话题）`);
    if (accounts !== undefined) {
      // 没选号的平台本来就不算在要发的里（底栏不打勾），这里不报；只报选了的号登录有问题。
      const chosen = chosenAccounts(doc, accounts, platform.id);
      for (const a of chosen) {
        if (a.status === "expired") out.push(`「${a.label}」登录失效了`);
        else if (a.status === "pending") out.push(`「${a.label}」还没登录`);
      }
    }
    return out;
  }

  /** 有成片或图片了没有。 */
  function hasMedia(doc) {
    return Boolean(doc?.kind === "images" ? doc.images?.length : doc?.video?.file);
  }

  /**
   * 页面该显示哪一屏：import（还没导入）、ready（导入了、还没让 Bot 开始：用户可能还要加图）、optimize（Bot 在优化）、
   * edit（看和改）、publishing（发布中）、done（结果）。
   * done 之后用户点「返回编辑」由页面自己记着（这里不管）。
   */
  function stage(doc) {
    if (!hasMedia(doc)) return "import";
    const statuses = Object.keys(doc.platforms ?? {}).filter((pid) => doc.platforms[pid]?.on).flatMap((pid) => Object.values(runsOf(doc, pid)).map((r) => r?.status));
    if (statuses.some((s) => STATUS_ACTIVE.includes(s))) return "publishing";
    if (statuses.some((s) => STATUS_RESULT.includes(s))) return "done";
    if (!doc.optimize) return "ready";
    if (doc.optimize.step !== "done") return "optimize";
    return "edit";
  }

  /** 优化的几步和各自状态：done / run / wait。 */
  function steps(doc) {
    const list = STEPS[doc?.kind === "images" ? "images" : "video"];
    const done = new Set(doc?.optimize?.done ?? []);
    const at = doc?.optimize?.step;
    return list.map(([key, label]) => ({ key, label, state: done.has(key) || at === "done" ? "done" : key === at ? "run" : "wait" }));
  }

  /** 新项目的 publish.json：导入了什么就是什么项目，平台全开（跟平台规则走；这种项目不发的平台不放）。optimize 为 null：等用户点「开始优化」。 */
  function emptyDoc(kind, media, platforms) {
    const doc = { kind, video: null, images: null, optimize: null, common: { titles: [], title: "", desc: "", tags: [], covers: [], cover: null, firstText: false }, platforms: {}, touched: {} };
    if (kind === "images") doc.images = media;
    else doc.video = media;
    for (const p of platforms) if (spec(p, kind) !== null) doc.platforms[p.id] = { on: true, settings: {} };
    return doc;
  }

  /** 拖进来的文件是什么：{ kind, files } 或 { error }（视频和图片一起拖进来：视频项目，图片当封面候选）。 */
  function classify(names) {
    const videos = names.filter((n) => VIDEO_EXT.test(n));
    const images = names.filter((n) => IMAGE_EXT.test(n));
    if (videos.length > 1) return { error: "一次只能导入一条成片" };
    if (videos.length === 1) return { kind: "video", video: videos[0], images };
    if (images.length > 0) return { kind: "images", images };
    return { error: "只能导入视频或图片" };
  }

  /** 项目里放文件用的名字：去掉路径和奇怪的字符，保留扩展名。 */
  function safeName(name, fallback) {
    const base = String(name ?? "").split(/[\\/]/).pop().replace(/[\x00-\x1f<>:"|?*#%]/g, "").trim();
    return base === "" || base === "." || base === ".." ? fallback : base.slice(-80);
  }

  /** 改一个字段（pid 为 null 改通用稿），记进 touched。 */
  function setField(doc, pid, key, v) {
    const next = clone(doc);
    next.touched ??= {};
    if (pid) {
      next.platforms[pid] = { ...(next.platforms[pid] ?? {}), [key]: v };
      next.touched[`platforms.${pid}.${key}`] = true;
    } else {
      next.common[key] = v;
      next.touched[`common.${key}`] = true;
    }
    return next;
  }

  /** 平台的这个字段回到跟通用稿。 */
  function resetField(doc, pid, key) {
    const next = clone(doc);
    if (next.platforms?.[pid]) next.platforms[pid][key] = null;
    if (next.touched) delete next.touched[`platforms.${pid}.${key}`];
    return next;
  }

  /** 平台的一项设置（可见范围等）。 */
  function setSetting(doc, pid, key, v) {
    const next = clone(doc);
    next.platforms[pid] = { ...(next.platforms[pid] ?? {}), settings: { ...(next.platforms[pid]?.settings ?? {}), [key]: v } };
    return next;
  }

  function toggle(doc, pid) {
    const next = clone(doc);
    next.platforms[pid] = { ...(next.platforms[pid] ?? {}), on: !next.platforms[pid]?.on };
    return next;
  }

  /** 勾上这个平台（已经勾着就不动）。 */
  function toggleOn(doc, pid) {
    return doc?.platforms?.[pid]?.on ? doc : toggle(doc, pid);
  }

  /** 图片换顺序（from → to）。 */
  /** 第一张换了：之前按旧首图做的带字版本对不上了，切回原图（用户再按标题重新生成）。 */
  function firstChanged(before, next) {
    if (before?.images?.[0]?.file !== next?.images?.[0]?.file && next.common?.firstText) next.common.firstText = false;
    return next;
  }

  function moveImage(doc, from, to) {
    const next = clone(doc);
    const list = next.images ?? [];
    if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return next;
    const [x] = list.splice(from, 1);
    list.splice(to, 0, x);
    next.touched ??= {};
    next.touched.images = true;
    return firstChanged(doc, next);
  }

  /** 把第 index 张设为首图（挪到最前面）。 */
  function setFirstImage(doc, index) {
    return moveImage(doc, index, 0);
  }

  function removeImage(doc, index) {
    const next = clone(doc);
    next.images = (next.images ?? []).filter((_, i) => i !== index);
    next.touched ??= {};
    next.touched.images = true;
    return firstChanged(doc, next);
  }

  /**
   * 点了发布：这几个平台要发的号排上队（Bot 开始发时改成 publishing）。已经发出去的号不动。
   * only：只排这一个号（重试）。结果都写进 runs，旧的平台级 status 拿掉。
   */
  function markQueued(doc, pids, list = [], only = null) {
    const next = clone(doc);
    for (const pid of pids) {
      const p = next.platforms?.[pid];
      if (!p) continue;
      const runs = { ...runsOf(next, pid) };
      const keys = only !== null ? [only] : runKeys(next, list, pid);
      for (const k of keys.length ? keys : [NO_ACCOUNT]) if (runs[k]?.status !== "done") runs[k] = { ...(runs[k] ?? {}), status: "queued", note: null };
      p.runs = runs;
      for (const legacy of ["status", "note", "url", "accountName", "publishedAt"]) delete p[legacy];
    }
    return next;
  }
  /** 「再发一次」：这个平台已经发出去的结果清掉（作品删了要重发）。 */
  function clearDone(doc, pid) {
    const next = clone(doc);
    const p = next.platforms?.[pid];
    if (!p) return next;
    const runs = { ...runsOf(next, pid) };
    for (const k of Object.keys(runs)) if (runs[k]?.status === "done") delete runs[k];
    p.runs = runs;
    for (const legacy of ["status", "note", "url", "accountName", "publishedAt"]) delete p[legacy];
    return next;
  }

  /** 确认卡取消了 / 请求失败了：还在排队的退回没发。 */
  function unqueue(doc, pids) {
    const next = clone(doc);
    for (const pid of pids) {
      const runs = next.platforms?.[pid]?.runs;
      if (!runs) continue;
      for (const k of Object.keys(runs)) if (runs[k]?.status === "queued") delete runs[k];
    }
    return next;
  }

  /** 结果页「返回编辑」：没在发的平台的结果清掉（done 的留着链接，状态回 draft 不行：已经发出去了的要记着）。 */
  function clearResults(doc) {
    const next = clone(doc);
    for (const pid of Object.keys(next.platforms ?? {})) {
      const p = next.platforms[pid];
      const runs = { ...runsOf(next, pid) };
      for (const k of Object.keys(runs)) if (runs[k]?.status === "failed" || runs[k]?.status === "need-user" || runs[k]?.status === "unknown") delete runs[k];
      if (Object.keys(runs).length || p.runs) p.runs = runs;
      for (const legacy of ["status", "note", "url", "accountName", "publishedAt"]) delete p[legacy];
    }
    return next;
  }

  /** 要发的平台（勾着、这种项目能发、还没发出去）。 */
  /**
   * 要发的平台：勾着、这种项目能发、选了号（requireAccount：要先加号、选号；没有账号功能的老框架不要求）、要发的号还没全发出去。
   */
  function selected(doc, platforms, list = [], requireAccount = false) {
    const kind = doc?.kind === "images" ? "images" : "video";
    return platforms.filter((p) => isPicked(doc, p, list, requireAccount) && (() => {
      const runs = runsOf(doc, p.id);
      return runKeys(doc, list, p.id).some((k) => runs[k]?.status !== "done");
    })() && spec(p, kind) !== null);
  }
  /** 底栏这个平台打不打勾：勾着，并且（要账号时）选了号。 */
  function isPicked(doc, platform, list = [], requireAccount = false) {
    if (!doc?.platforms?.[platform.id]?.on) return false;
    if (!requireAccount) return true;
    return chosenAccounts(doc, list, platform.id).length > 0;
  }
  /** 点了底栏一个没打勾的平台：勾上；没选号就选第一个登着的号（都没登着就第一个）。 */
  function pickPlatform(doc, list, pid) {
    let next = toggleOn(doc, pid);
    if (chosenAccounts(next, list, pid).length === 0) {
      const mine = accountsFor(list, pid);
      const first = mine.find((a) => a.status === "ok") ?? mine[0];
      if (first) next = onlyAccount(next, pid, first.id);
    }
    return next;
  }

  /** 首图 / 封面文件（缩略图用）。 */
  function coverFile(doc, pid = null, ratio = null) {
    if (doc?.kind === "images") return doc.common?.firstText && doc.common?.cover ? doc.common.cover : doc.images?.[0]?.file ?? null;
    if (pid && ratio) return doc.platforms?.[pid]?.cover?.[ratio] ?? doc.common?.cover ?? null;
    return doc?.common?.cover ?? null;
  }

  const api = { clearDone, isPicked, pickPlatform, NO_ACCOUNT, runsOf, runKeys, chosenAccounts, toggleAccount, onlyAccount, unqueue, accountsFor, chosenAccount, newAccount, profileName, len, spec, value, own, titleLimit, issues, hasMedia, stage, steps, emptyDoc, classify, safeName, setField, resetField, setSetting, toggle, toggleOn, moveImage, setFirstImage, removeImage, markQueued, clearResults, selected, coverFile, platformsOf, STEPS };
  root.PublishModel = api;
})(globalThis);
