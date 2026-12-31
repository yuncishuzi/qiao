/**
 * work-desk.js — 小巧在自己聊天里做的活，快捷输入这边的一半（用户 12-23，方案 2026-12-23-qiao-quick-is-xiaoqiao-design.md）。
 *
 * 说的是她做过的哪件（lib/work-gate.js 判的）→ 原话交进她的聊天（qiao-bot quickWork）；分不清、文件开着就先问一句；
 * 改之前留原件（lib/work-keep.js）；做到哪、谁在做、做完了、要问用户的，都写在输入框上。
 * 不占鼠标键盘：和 lib/quick.js 正在做的那件（操作电脑）各管各的，用户照样说别的。
 *   - 当前这件（front）：刚说的、刚调回来的。停止按钮、单说「停」只停它。说了别的事（aside），它到后台。
 *   - 前面正忙（busy：在操作电脑、在说话）时，做完的、要问的排着，一次出一张。
 * 日志只记第几件、状态，不记用户的话和文件名。
 */
import { MISSING } from "./work-keep.js";
import { fileKind, fileStem, whenText } from "./work-gate.js";

export const DESK_POLL_MS = 1000;
export const DESK_MAX = 3;
const LOST_TIMES = 5;
/** 交过去这么久她还没开始，才说「排着」。 */
const QUEUED_MS = 4000;
const KEPT_ENDED = 20;
const OPEN = new Set(["waiting-turn", "sending", "queued", "working", "waiting"]);

const clip = (s, n) => { const c = [...String(s ?? "").replace(/\s+/g, " ").trim()]; return c.length > n ? `${c.slice(0, n - 1).join("")}…` : c.join(""); };
const book = (s) => `《${clip(fileStem(s) || s, 24)}》`;
/** 她最后说的话 → 卡片上的几句：去掉表格、标题、记号。 */
export function plainSaid(text) {
  const lines = String(text ?? "").replace(/```[\s\S]*?(```|$)/g, "").split("\n").map((l) => l.trim()).filter((l) => l && !/^(\||#{1,6}\s|[-*_]{3,}$|<)/.test(l));
  return clip(lines.join(" ").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|__|`|~~/g, ""), 160);
}

/**
 * @param bot - () => globalThis[Symbol.for("qiao.bot")]。
 * @param keep - createWorkKeep()。
 * @param tell - (id, phase, extra) 回报给输入框。
 * @param busy - () 前面正忙（在操作电脑、在说话、已经有提问）。
 * @param titles - async () 开着的窗口的标题。
 * @param open - (path) 用默认的应用打开。
 * @param again - (id, text) 这句还是照操作电脑走。
 * @param changed - 有一件做完了（最近做过的那份名单要重列）。
 * @param store - { read(), write(list) }：退出再开接着看。
 */
export function createWorkDesk({ bot, keep, tell, busy = () => false, titles = async () => [], open = async () => {}, again = () => {}, store = null, changed = () => {}, log = () => {}, now = Date.now, timers = globalThis }) {
  /** 每件 { id, box, title, path?, name?, text, note?, state, job?, task?, sessionId?, kept?, at, said?, files?, members?, shown? } */
  let jobs = [];
  let front = null;
  let asking = null; // { id, box, job?, questions, answer(label, custom) }
  let made = 0;
  let timer = null;
  let gone = false;
  const faces = new Map();
  const taken = new Set(); // 撤回了的那几句（输入框的编号）：还没交过去的不再交
  const ready = []; // 做完了、要问的，等前面空出来

  const work = () => { try { return bot()?.quickWork ?? null; } catch { return null; } };
  const byId = (id) => jobs.find((j) => j.id === id);
  const live = () => jobs.filter((j) => OPEN.has(j.state));
  /**
   * 能不能再交一件：她的聊天里一次只放一件（排着的一开始，前一件问的话就被顶掉了），
   * 已经派给别人的、在等别人交回来的不占。
   */
  const room = () => {
    const out = live().filter((o) => o.state !== "waiting-turn");
    // 刚停的那件还没停到（停下时她排着的会清空）：等它
    if (work()?.landing?.()) return false;
    return out.length < DESK_MAX && !out.some((o) => !(o.handed && o.state === "working"));
  };
  const save = () => { try { store?.write?.(jobs.filter((j) => OPEN.has(j.state) || j.kept?.after).slice(-KEPT_ENDED).map(({ members, adds, ...j }) => j)); } catch { /* 只是重开以后接不上 */ } };
  const face = (botId) => {
    if (!faces.has(botId)) {
      faces.set(botId, "");
      void Promise.resolve().then(() => bot()?.avatar?.(botId)).then((f) => { if (f) { faces.set(botId, `data:${f.type};base64,${Buffer.from(f.body).toString("base64")}`); push(); } }, () => {});
    }
    return faces.get(botId);
  };

  /** 一件写成一行：在改哪份、交回几份、在等什么。 */
  function lineOf(j) {
    const others = (j.members ?? []).filter((m) => !m.lead);
    if (j.state === "waiting") return `${j.title}：等你回答`;
    if (others.some((m) => m.state === "waiting-user")) return `${j.title}：等你点一下`;
    if (others.length) {
      const back = others.filter((m) => m.state === "done").length;
      return back ? `在做，交回 ${back} 份` : "在做";
    }
    return j.state === "working" ? j.line : j.state === "waiting-turn" || (j.state === "queued" && now() - j.at > QUEUED_MS) ? `${j.line}，排着` : ["queued", "sending"].includes(j.state) ? j.line : j.title;
  }
  const memberRow = (m, others) => {
    const mins = Math.max(1, Math.round((now() - (m.since || now())) / 60_000));
    return {
      name: `${m.lead ? "我" : m.name}${m.part ? ` · ${clip(m.part, 14)}` : ""}`, face: face(m.botId), done: m.state === "done", busy: ["working", "background"].includes(m.state),
      text: m.state === "done" ? "交回了" : m.state === "waiting-user" ? "等你" : m.state === "waiting" && m.lead && others ? "等他们" : ["working", "background"].includes(m.state) ? `${mins} 分钟` : "排着",
      ...(m.sessionId ? { session: m.sessionId } : {}),
    };
  };
  /** 输入框要画的整份：当前这件、后台几件。 */
  function view() {
    const draw = (j) => {
      const others = (j.members ?? []).some((m) => !m.lead);
      const rows = others ? j.members.map((m) => memberRow(m, others)) : [];
      const at = others ? j.members.filter((m) => ["working", "background"].includes(m.state) && !m.lead) : [];
      return { id: j.id, title: j.title, line: lineOf(j), ...(j.sessionId ? { session: j.sessionId } : {}), rows, faces: at.slice(0, 3).map((m) => face(m.botId)), more: Math.max(0, at.length - 3) };
    };
    const f = byId(front);
    const on = f && OPEN.has(f.state) ? f : null;
    return { front: on ? draw(on) : null, jobs: live().filter((j) => j !== on).map(draw) };
  }
  let pushed = "";
  function push(box = "", extra = {}) {
    if (gone) return Promise.resolve();
    const v = view();
    const key = JSON.stringify(v);
    if (!box && !Object.keys(extra).length && key === pushed) return Promise.resolve();
    pushed = key;
    return Promise.resolve(tell(box || "work", "work", { work: { ...v, ...extra } })).catch(() => {});
  }

  function poll() {
    if (timer || gone || !(live().length || ready.length)) return;
    timer = timers.setTimeout(async () => {
      timer = null;
      try { await look(); } catch (error) { log(`quick: work: ${error?.code ?? error?.name ?? "error"}`); }
      poll();
    }, DESK_POLL_MS);
    timer?.unref?.();
  }

  async function look() {
    const w = work();
    for (const j of live()) {
      if (j.state === "waiting-turn") {
        if (room()) await send(j).catch((error) => finish(j, "failed", { said: why(error) }));
        continue;
      }
      if (!w || !j.job || j.state === "sending") continue;
      const s = await w.status(j.job, { task: j.task, sessionId: j.sessionId }).catch(() => null);
      if (!s || !OPEN.has(j.state)) continue;
      if (s.state === "lost") {
        if ((j.lost = (j.lost ?? 0) + 1) < LOST_TIMES) continue;
        await finish(j, "failed", { said: "看不到它做到哪了，到我们的聊天里看看" });
        continue;
      }
      j.lost = 0;
      if (s.task && s.task !== j.task) { j.task = s.task; save(); }
      if (s.title && !j.path) { j.title = clip(s.title, 24); if (j.long) j.line = `在做${j.title}`; }
      j.members = s.members ?? [];
      j.handed = s.handed === true;
      const was = j.state;
      if (!OPEN.has(s.state)) {
        await finish(j, ["done", "stopped"].includes(s.state) ? s.state : "failed", s.state === "unanswered" ? { said: "问你的没等到回答，先放下了" } : s);
        continue;
      }
      j.state = s.state;
      if (s.question && s.question.id !== j.askedOf) { j.askedOf = s.question.id; ready.push({ job: j, question: s.question }); }
      if (was === "waiting" && j.state !== "waiting" && asking?.job === j) closeAsk(); // 在 Qiao 里答了
    }
    await push();
    next();
  }

  /** 一件有了结局：看文件动没动（能不能撤回）、存下来、排一张卡片。 */
  async function finish(j, state, { files = [], said = "" } = {}) {
    if (!OPEN.has(j.state)) return;
    j.state = state;
    j.endedAt = now();
    j.files = files;
    j.said = said;
    if (j.kept?.copy) j.kept.after = await keep.after(j.kept).catch(() => null);
    log(`quick: work ${j.id}: ${state}${j.kept?.after ? ", the file changed" : ""}`);
    if (asking?.job === j) closeAsk();
    if (front === j.id) front = null;
    // 在 Qiao 里停的：不出卡片
    if (state !== "stopped") ready.push({ job: j });
    save();
    try { changed(); } catch { /* 只是名单晚一点 */ }
  }

  /** 前面空着就出下一张（做完了、要问的）。 */
  function next() {
    if (gone || asking || !ready.length) return;
    let full = true;
    try { full = busy(); } catch { /* 当它忙着 */ }
    if (full) return;
    const { job: j, question } = ready.shift();
    if (question) {
      if (j.state !== "waiting" || j.askedOf !== question.id) return next();
      const who = (j.members ?? []).find((m) => m.lead);
      ask({ box: j.box, job: j, from: { job: j, question }, head: j.title, face: who ? face(who.botId) : "", question: question.question, detail: question.detail, options: question.options, multi: question.multiSelect, free: true,
        answer: async (labels, custom) => {
          j.state = "working";
          if (!(await work()?.answer(j.job, { selected: labels, ...(custom ? { custom } : {}) }).catch(() => false))) {
            log(`quick: work ${j.id}: the answer was not taken`);
            await card(j.box, { ok: false, text: "刚才的回答没送到，到我们的聊天里答吧", ...(j.sessionId ? { session: j.sessionId } : {}) });
          }
          await push();
        } });
      return;
    }
    void end(j);
  }

  /** 做完了的那张。 */
  async function end(j) {
    const file = (j.files ?? []).at(-1) ?? (j.path && j.state === "done" && j.kept?.after !== MISSING ? { path: j.path, name: j.name } : null);
    const shut = j.wasOpen && j.kept?.after ? "\n它还开着，关掉再打开才看得到改动。" : "";
    const text = j.state === "failed" ? `${j.title}没做成${j.said ? `：${plainSaid(j.said)}` : ""}` : `${plainSaid(j.said) || `${j.title}好了`}${shut}`;
    await card(j.box, { ok: j.state === "done", text, job: j.id, ...(j.sessionId ? { session: j.sessionId } : {}), open: Boolean(file), undo: Boolean(j.kept?.after) });
  }
  const card = (box, c) => { pushed = ""; return Promise.resolve(tell(box || "work", "work-end", { work: { ...view(), card: c } })).catch(() => {}); };

  function ask({ box, job = null, from = null, head = "", face: src = "", question, detail, options, multi = false, free = false, answer }) {
    // 她正等着的问题给别的让开：排回去，之后再问
    if (asking?.from) ready.unshift(asking.from);
    closeAsk();
    const id = `w${++made}`;
    asking = { id, box, job, from, free, question: { id: "q", question, options, multiSelect: multi }, answer };
    void Promise.resolve(tell(box || "work", "ask", { ask: { id, questions: [{ id: "q", question, ...(detail ? { detail } : {}), ...(head ? { header: head } : {}), ...(src ? { face: src } : {}), options, multiSelect: multi }] } })).catch(() => {});
  }
  function closeAsk() {
    if (!asking) return;
    const a = asking;
    asking = null;
    void Promise.resolve(tell(a.box || "work", "ask-gone", { ask: a.id })).catch(() => {});
  }
  async function answered(labels, custom = "") {
    const a = asking;
    if (!a) return;
    asking = null;
    await Promise.resolve(tell(a.box || "work", "ask-gone", { ask: a.id })).catch(() => {});
    try { await a.answer(labels, custom); } catch (error) { await failed(a.box, error); }
    poll();
  }
  const why = (error) => (error?.code === "ENOENT" ? "那份文件不在原来的地方了" : "现在接不上，到我们的聊天里说吧");
  async function failed(box, error) {
    log(`quick: work: not handed over: ${error?.code ?? error?.name ?? "error"}`);
    await card(box, { ok: false, text: why(error) });
  }
  async function openFile(box, path, name) {
    try { await open(path); } catch (error) {
      log(`quick: work: not opened: ${typeof error?.code === "number" ? `exit ${error.code}` : error?.code ?? "error"}`); // 不记原文：里面有路径
      return card(box, { ok: false, text: "没打开，那份文件可能不在原来的地方了" });
    }
    if (name) await card(box, { ok: true, text: `打开了${book(name)}` });
  }

  /** 交进她的聊天。这一会儿按了停止、撤回的（state 不再是 sending）：不交，已经交了就收回来。 */
  async function send(j) {
    j.state = "sending";
    if (j.path && !j.kept) {
      j.kept = await keep.take(j.path);
      if (j.kept.big) j.line = `${j.line}（文件太大，改了不能撤回）`;
    }
    if (j.state !== "sending") return;
    // 排着的时候文件可能又变过：她真开始做的那一刻再留一次，撤回回到那时候
    const began = () => {
      if (!j.kept?.copy) return;
      const old = j.kept;
      void keep.take(j.path).then((fresh) => {
        if (fresh.big || fresh.hash === old.hash || !OPEN.has(j.state)) return keep.forget(fresh);
        j.kept = fresh;
        save();
        return keep.forget(old);
      }).catch(() => {});
    };
    const got = await work().send({ text: j.text, note: j.note, began });
    j.job = got.id;
    j.sessionId = got.sessionId;
    if (j.state !== "sending") {
      await work()?.stop(j.job, {}).catch(() => false);
      return;
    }
    j.state = "queued";
    save();
  }

  /** 开一件：放到前面，交进她的聊天。 */
  async function start(j) {
    if (taken.has(j.box)) return;
    j.id = `j${now().toString(36)}${++made}`;
    j.at = now();
    j.state = "waiting-turn";
    jobs = [...jobs.filter((o) => OPEN.has(o.state)), ...jobs.filter((o) => !OPEN.has(o.state)).slice(-KEPT_ENDED), j];
    front = j.id;
    try {
      if (room()) await send(j);
    } catch (error) {
      jobs = jobs.filter((o) => o !== j);
      if (front === j.id) front = null;
      await failed(j.box, error);
      return;
    }
    log(`quick: work ${j.id}: handed over${j.path ? `, original ${j.kept?.big ? "too big to keep" : "kept"}` : ""}`);
    await push(j.box);
    poll();
  }

  const fileNote = (w) => `用户在快捷输入里说的这句，指的是这份文件：${w.path}。就在这份上改，改完还存回这个路径。`;

  /** 改做过的这份：开着就先问。 */
  async function edit(box, text, w) {
    const wasOpen = (await Promise.resolve().then(titles).catch(() => [])).some((t) => String(t).includes(w.name));
    const go = () => start({ box, text, path: w.path, name: w.name, title: book(w.name), line: `我来改${whenText(w.at, now())}的${book(w.name)}`, note: fileNote(w), wasOpen });
    if (!wasOpen) return go();
    // 有没有没保存的读不出来，一律先问
    ask({ box, question: `${book(w.name)}正开着，没保存的内容会被盖掉`, options: [{ label: "已经存好了，改吧" }, { label: "先不改" }], answer: async ([label]) => { if (label !== "先不改") await go(); else await push(box); } });
  }

  /** 接着正在做的那件说的：并进去。 */
  async function add(box, text, j) {
    for (let i = 0; i < 100 && j.state === "sending"; i++) await new Promise((r) => setTimeout(r, 50));
    if (!OPEN.has(j.state)) return start({ box, text, title: j.title, line: "我来做", ...(j.path ? { path: j.path, name: j.name, note: j.note, line: j.line } : {}) });
    // 记下是哪一句加的：撤回时只收回它（withdraw）
    const a = { box };
    j.adds = [...(j.adds ?? []).slice(-7), a];
    if (j.state === "waiting-turn") {
      a.text = text;
      j.text += `\n${text}`;
    } else {
      // 还是那一件：派出去的照样算在它头上
      a.sent = work().send({ text, into: j.job, task: j.task, note: `这句是接着「${clip(j.title, 40)}」说的。` });
      a.sent.catch(() => {});
      const got = await a.sent;
      // 她刚好做完了：当成新的一件，在同一份上接着改
      if (!got) return start({ box, text, title: j.title, line: "我来做", ...(j.path ? { path: j.path, name: j.name, note: j.note, line: j.line } : {}) });
    }
    front = j.id;
    save();
    await push(box);
    poll();
  }

  async function undo(box, j, force = false) {
    const r = await keep.undo(j.kept, { force }).catch((error) => { log(`quick: work ${j.id}: undo: ${error?.code ?? "error"}`); return "failed"; });
    log(`quick: work ${j.id}: undo ${r}`);
    if (r === "changed") {
      ask({ box, question: `${book(j.name)}后来又改过，撤回的话那些也没了`, options: [{ label: "撤回" }, { label: "不撤了" }], answer: async ([label]) => { if (label === "撤回") await undo(box, j, true); else await push(box); } });
      return;
    }
    if (r === "done") { j.kept = { ...j.kept, after: null }; save(); }
    await card(box, r === "done" ? { ok: true, text: `${book(j.name)}的改动已经撤回了` } : { ok: false, text: r === "gone" ? "原来那份已经不在了，撤不回来" : "没撤成，文件可能正被占着" });
  }

  async function halt(j) {
    if (["waiting-turn", "sending"].includes(j.state)) j.state = "stopped"; // sending：send 看到就不交、收回
    if (OPEN.has(j.state)) {
      const ok = await work()?.stop(j.job, { task: j.task }).catch(() => false);
      if (!ok) return false;
      j.state = "stopped";
      j.endedAt = now();
      if (j.kept?.copy) j.kept.after = await keep.after(j.kept).catch(() => null);
    }
    if (asking?.job === j) closeAsk();
    if (front === j.id) front = null;
    save();
    log(`quick: work ${j.id}: stopped`);
    return true;
  }
  async function stop(box, j) {
    if (!(await halt(j))) return card(box, { ok: false, text: "没停下来，到我们的聊天里停吧" });
    await card(box, { ok: true, stop: true, text: `${j.title}停下了`, job: j.id, undo: Boolean(j.kept?.after) });
  }
  const show = (box) => push(box, { list: true });

  /** 做过的一行对应手上哪件。 */
  const jobOf = (w) => live().find((j) => (w.path && j.path === w.path) || (j.task && w.id === `task:${j.task}`));
  const lastEdit = (path) => jobs.filter((j) => j.kept?.after && (!path || j.path === path)).sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0)).at(-1);
  /** 「改回去」：正在改的那份先停下再放回去；没有在改的就是最近改完的那份。 */
  const undoing = (path) => live().filter((j) => j.path && (!path || j.path === path)).at(-1) ?? lastEdit(path);
  async function takeBackEdit(box, j) {
    if (OPEN.has(j.state) && !(await halt(j))) return card(box, { ok: false, text: "没停下来，到我们的聊天里停吧" });
    if (j.kept?.after) return undo(box, j);
    await card(box, { ok: true, stop: true, text: `${j.title}停下了，还没改到` });
  }
  const pick = (w, t) => ({ label: clip(w.name ? fileStem(w.name) : w.title ?? w.what, 24), description: `${whenText(w.at, t)}${w.state === "doing" ? "，正在做" : "我做的"}` });

  return {
    /** 正在做的排最前，当前这件在第一个。 */
    order(works) {
      const f = byId(front);
      if (!f) return works;
      const i = works.findIndex((w) => jobOf(w) === f);
      return i > 0 ? [works[i], ...works.slice(0, i), ...works.slice(i + 1)] : works;
    },
    /** 判出来的（workVerdict）归不归这边管：归回 `{ run }`（调了才动手）；照操作电脑走、只给大模型带一句回 `{ note }`；不归回 null。 */
    plan({ id, text, verdict: v, works, front: win = "" }) {
      if (!v || !work()) return null;
      const w = v.at !== undefined ? works[v.at] : null;
      const j = w ? jobOf(w) : null;
      const t = now();
      if (v.op === "undo") {
        const e = w && !w.path && !j?.path ? null : undoing(w?.path ?? j?.path); // 点了名、那件没有文件：不去撤别的
        return e ? { run: () => takeBackEdit(id, e) } : null;
      }
      if (v.op === "stop") {
        if (v.to === "many") return live().length ? { run: async () => { let left = 0; for (const o of live().reverse()) if (!(await halt(o))) left++; await card(id, left ? { ok: false, text: `有 ${left} 件没停下来，到我们的聊天里停吧` } : { ok: true, stop: true, text: "都停下了" }); } } : null;
        return j ? { run: () => stop(id, j) } : null;
      }
      if (v.op === "list") return live().length ? { run: () => { if (j) front = j.id; return show(id); } } : null;
      if (v.to === "work" && v.op === "open") {
        if (j) return { run: () => { front = j.id; return show(id); } };
        return w.path ? { run: () => openFile(id, w.path, w.name) } : null;
      }
      if (v.to === "work" && v.op === "send") return w.path ? { note: `要发的是小巧做的这份：${w.path}` } : null;
      if (v.to === "work" && v.op === "edit") return j ? { run: () => add(id, text, j) } : w.path ? { run: () => edit(id, text, w) } : null;
      if (v.to === "long") return { run: () => start({ box: id, text, title: clip(text, 16), line: "我来做", long: true }) };
      // 拿不准的照操作电脑走，话里说到文件的把路径给大模型，免得它去屏幕上找。说不清是哪个、又不是要改的也一样：
      // 「点个赞」「往下滑」这种没说对象的短句也会判成说不清，问「改哪一份？」是打断（用户 12-23，7 分钟弹了 5 次）
      if (v.to === "unsure" || (v.to === "ask" && !["clash", "versions"].includes(v.why) && v.op !== "edit")) {
        if (!v.file) return null;
        const files = works.filter((x) => x.path).slice(0, 5);
        return files.length ? { note: `小巧最近做过这些文件，说的可能是其中一份，要用就用这些路径，不确定先问：${files.map((x) => `${whenText(x.at, t)} ${x.path}`).join("；")}` } : null;
      }
      if (v.to === "ask" && v.why === "versions") {
        const base = w ?? works.find((x) => x.name && works.filter((y) => y.name && fileStem(y.name) === fileStem(x.name)).length > 1);
        const all = base ? works.filter((x) => x.path && fileStem(x.name) === fileStem(base.name) && fileKind(x.name) === fileKind(base.name)).slice(0, 5) : [];
        if (all.length < 2) return null;
        const options = all.map((x, i) => ({ label: x.name, description: `${whenText(x.at, t)}做的${i === 0 ? "，最新" : ""}` }));
        return { run: () => ask({ box: id, question: "发哪一版？", options, answer: async ([label]) => {
          const x = all[options.findIndex((o) => o.label === label)];
          if (x) await again(id, text, `要发的是小巧做的这份：${x.path}`);
        } }) };
      }
      if (v.to === "ask") {
        // 撞车只列同一类的；说不清的列手上的几件
        const kind = v.why === "clash" ? fileKind(win) : "";
        const can = works.filter((x) => (x.path && (!kind || fileKind(x.name) === kind)) || (!kind && jobOf(x)));
        const seen = new Set();
        const mine = can.map((x) => ({ x, o: pick(x, t) })).filter(({ o }) => !seen.has(o.label) && seen.add(o.label)).slice(0, 3);
        if (!mine.length) return null;
        const screen = clip(fileStem(win.split(" — ").slice(1).join(" — ")), 24);
        const here = screen && !seen.has(screen) ? { label: screen, description: "现在开着的" } : { label: "都不是" };
        return { run: () => ask({ box: id, question: "改哪一份？", options: [...mine.map(({ o }) => o), here], answer: async ([label]) => {
          const hit = mine.find(({ o }) => o.label === label)?.x;
          if (!hit) await again(id, text, label === here.label && screen ? "用户说的是屏幕上现在开着的这份。" : "");
          else if (jobOf(hit)) await add(id, text, jobOf(hit));
          else await edit(id, text, hit);
        } }) };
      }
      return null;
    },
    touch: (box) => push(box),
    /** 交过去的这句撤回了（马上按了 Esc、说了「算了」）：开的那件停下，加的那句收回来，问着的收起来。没收回来的回一句怎么说。 */
    async withdraw(box) {
      taken.add(box);
      while (taken.size > 64) taken.delete(taken.values().next().value);
      if (asking?.box === box && !asking.from) closeAsk();
      let late = "";
      for (const j of live()) {
        if (j.box === box) {
          if (!(await halt(j))) late = "没停下来，到我们的聊天里停吧";
          continue;
        }
        const a = j.adds?.find((x) => x.box === box);
        if (!a) continue;
        j.adds = j.adds.filter((x) => x !== a);
        if (a.text !== undefined && j.state === "waiting-turn") { j.text = j.text.replace(`\n${a.text}`, ""); save(); continue; }
        const got = await Promise.resolve(a.sent).catch(() => null);
        if (a.sent && !got) continue;
        if (!(await work()?.unsay?.(j.job, got?.add ?? "").catch(() => false))) late = "这句已经看到了，收不回来";
      }
      await push();
      return late;
    },
    /** 说了和它不相干的事：到后台。 */
    aside() { if (front) { front = null; void push(); } },
    /** 输入框上正问着的（这边问的）：说的话对着它就当回答。 */
    openAsk: () => asking?.id ?? "",
    question: () => asking && { ...asking.question, free: asking.free },
    /** 说的、打的回答：选了哪个；没选中、能自己写的就当写的；都不是回 false（这句当新的说）。 */
    async said(label, text, isAnswer = false) {
      if (!asking) return false;
      if (typeof label === "string" && asking.question.options.some((o) => o.label === label)) { await answered([label]); return true; }
      if (!asking.free) { closeAsk(); return false; }
      if (!isAnswer) return false; // 说的是别的事：她的问题留着
      await answered([], text);
      return true;
    },
    /** 点的：提问的答案、卡片上的按钮、停止、看列表。认得回 true。 */
    clicked(value, box = "") {
      if (value?.ask) {
        if (asking?.id !== String(value.ask)) return false;
        const labels = (value.answers?.[0]?.selected ?? []).map(String).filter((l) => asking.question.options.some((o) => o.label === l));
        if (labels.length) void answered(labels);
        return true;
      }
      const act = value?.work;
      if (typeof act !== "string") return false;
      const j = byId(String(value.job ?? ""));
      const run = act === "list" ? () => show(box)
        : act === "front" && j && OPEN.has(j.state) ? () => { front = j.id; return show(box); }
          : act === "stop" ? () => { const f = byId(front); return f ? stop(box, f) : null; }
            : act === "undo" && j?.kept?.after ? () => undo(box, j)
              : act === "open" && j ? () => { const file = (j.files ?? []).at(-1) ?? { path: j.path }; return file.path ? openFile(box, file.path) : null; }
                : null;
      if (run) void Promise.resolve().then(run).then(poll).catch((error) => failed(box, error));
      return true;
    },
    /** 单说「停」、停止按钮：当前这件在做就停它，回 true。 */
    async stopFront(box) {
      const f = byId(front);
      if (!f || !OPEN.has(f.state)) return false;
      await stop(box, f);
      return true;
    },
    has: () => live().length > 0,
    undoable: () => Boolean(undoing()),
    /** 这一句（输入框的编号）开的、加的，是不是当前这件。 */
    frontOf: (box) => { const f = byId(front); return Boolean(f && OPEN.has(f.state) && (f.box === box || f.adds?.some((a) => a.box === box))); },
    /** 当前这件用户说的话；没有回空。 */
    frontAsk: () => { const f = byId(front); return f && OPEN.has(f.state) ? f.text : ""; },
    fronted: () => Boolean(byId(front) && OPEN.has(byId(front).state)),
    /** 起来时：上次没做完的接着看。 */
    async restore() {
      const list = await Promise.resolve().then(() => store?.read?.()).catch(() => null);
      jobs = [...(Array.isArray(list) ? list : []).filter((j) => j && typeof j.id === "string" && now() - (j.at ?? 0) < 7 * 86_400_000 && (j.state === "waiting-turn" || (OPEN.has(j.state) ? j.job : j.kept?.after))), ...jobs];
      void keep.sweep?.().catch(() => {});
      await push();
      poll();
    },
    look,
    dispose() { gone = true; if (timer) timers.clearTimeout(timer); timer = null; },
  };
}
