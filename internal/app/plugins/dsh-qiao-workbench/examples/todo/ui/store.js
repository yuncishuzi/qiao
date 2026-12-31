// 待办清单的数据层：读写 todo.json（没做完的）和 done/<年-月>.json（做完的，按月归档）。
// 不碰界面。改数据都写成「操作」：一个改 doc 的函数（ops.*）。界面先拿它改内存里的一份、马上画出来，
// 再交给 change() 对着文件里最新的那份重做一遍写回去；别人（Agent）同时改过（CONFLICT）就重新读、再做一遍。
const Store = (() => {
  const TODO = "todo.json";
  const DONE_DIR = "done/";
  const INBOX = "inbox";
  const PRIORITIES = ["高", "中", "低"];
  const REPEATS = ["每天", "每周", "每月"];
  let wb = null;

  // ---------- 日期：一律用本地日期，截止日 YYYY-MM-DD，时间 YYYY-MM-DDTHH:mm ----------
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => ymd(new Date());
  const now = () => { const d = new Date(); return `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const isDay = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const parseDay = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return ymd(d); };
  // 加月：1 月 31 日的下个月是 2 月最后一天
  const addMonths = (s, n) => {
    const d = parseDay(s);
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + n);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
    return ymd(d);
  };
  const newId = (prefix) => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const doneFile = (doneAt) => `${DONE_DIR}${String(doneAt).slice(0, 7)}.json`;

  const emptyTodo = () => ({ lists: [{ id: INBOX, name: "收件箱" }, { id: "work", name: "工作" }, { id: "life", name: "生活" }], items: [] });
  const emptyDone = () => ({ items: [] });

  // 读进来的数据补齐（Agent 手写的可能少字段），不认识的字段原样留着
  function normalizeTodo(doc) {
    const out = doc && typeof doc === "object" ? doc : {};
    out.lists = Array.isArray(out.lists) ? out.lists.filter((l) => l && l.id && l.name) : [];
    if (!out.lists.some((l) => l.id === INBOX)) out.lists.unshift({ id: INBOX, name: "收件箱" });
    out.items = Array.isArray(out.items) ? out.items.filter((x) => x && x.id && typeof x.title === "string") : [];
    for (const it of out.items) {
      if (!Array.isArray(it.tags)) it.tags = [];
      if (!Array.isArray(it.subtasks)) it.subtasks = [];
      if (!it.list) it.list = INBOX;
    }
    return out;
  }
  const normalizeDone = (doc) => ({ ...doc, items: Array.isArray(doc?.items) ? doc.items.filter((x) => x && x.id) : [] });

  // ---------- 读写 ----------
  async function read(path) {
    const isTodo = path === TODO;
    let text;
    try {
      text = await wb.files.read(path);
    } catch (error) {
      if (error.code === "NOT_FOUND") return isTodo ? emptyTodo() : emptyDone();
      throw error;
    }
    let doc;
    try { doc = JSON.parse(text); } catch {
      throw Object.assign(new Error(`${path} 不是合法的 JSON`), { code: "BAD_JSON" });
    }
    return isTodo ? normalizeTodo(doc) : normalizeDone(doc);
  }

  // 读最新的 → op(doc) → 写回。op 回 false 表示不用改。CONFLICT 时重来（最多 3 次）。
  async function change(path, op) {
    for (let attempt = 0; ; attempt++) {
      const doc = await read(path);
      const value = op(doc);
      if (value === false) return { path, doc, value: null };
      try {
        await wb.files.write(path, JSON.stringify(doc, null, 2) + "\n");
        return { path, doc, value };
      } catch (error) {
        if (error.code !== "CONFLICT" || attempt >= 2) throw error;
      }
    }
  }

  // 归档有哪些月：done/ 下的 YYYY-MM.json，新的在前
  async function months() {
    try {
      const entries = await wb.files.list(DONE_DIR);
      return entries.filter((e) => !e.dir && /^\d{4}-\d{2}\.json$/.test(e.name)).map((e) => e.name.slice(0, 7)).sort().reverse();
    } catch (error) {
      if (error.code === "NOT_FOUND") return [];
      throw error;
    }
  }

  // ---------- 字段校验（页面工具收到 Agent 给的参数也走这里） ----------
  const PRIORITY_ALIAS = { high: "高", h: "高", medium: "中", mid: "中", m: "中", low: "低", l: "低" };
  const REPEAT_ALIAS = { daily: "每天", weekly: "每周", monthly: "每月" };
  function cleanPriority(v) {
    if (v == null || v === "" || v === "无") return null;
    const p = PRIORITIES.includes(v) ? v : PRIORITY_ALIAS[String(v).toLowerCase()];
    if (!p) throw new Error(`priority 只能是 ${PRIORITIES.join("、")}`);
    return p;
  }
  function cleanRepeat(v) {
    if (v == null || v === "" || v === "不重复") return null;
    const r = REPEATS.includes(v) ? v : REPEAT_ALIAS[String(v).toLowerCase()];
    if (!r) throw new Error(`repeat 只能是 ${REPEATS.join("、")}`);
    return r;
  }
  function cleanDue(v) {
    if (v == null || v === "") return null;
    const words = { 今天: 0, 明天: 1, 后天: 2 };
    if (v in words) return addDays(today(), words[v]);
    if (!isDay(v)) throw new Error("due 要写成 YYYY-MM-DD");
    return v;
  }
  const cleanTags = (v) => [...new Set((Array.isArray(v) ? v : v ? [v] : []).map((t) => String(t).replace(/^#/, "").trim()).filter(Boolean))];

  // 重复的待办做完后，下一条的截止日：从原截止日往后推，推到今天之后；没截止日就从今天推一次
  function nextDue(item) {
    const step = { 每天: (s) => addDays(s, 1), 每周: (s) => addDays(s, 7), 每月: (s) => addMonths(s, 1) }[item.repeat];
    if (!isDay(item.due)) return step(today());
    let next = step(item.due);
    while (next <= today()) next = step(next);
    return next;
  }

  // ---------- 操作（op(doc)，界面和文件各做一遍，所以只能按 id 找，不能依赖下标） ----------
  const find = (doc, id) => doc.items.find((x) => x.id === id);
  const ops = {
    // 新待办：list 给 id 或名字，没有这个清单就新建
    add: (fields) => (doc) => {
      const title = String(fields.title ?? "").trim();
      if (!title) throw new Error("title 不能为空");
      let list = doc.lists.find((l) => l.id === fields.list || l.name === fields.list);
      if (!list && fields.list) doc.lists.push(list = { id: newId("l"), name: String(fields.list).trim() });
      const item = {
        id: fields.id ?? newId("t"),
        list: list ? list.id : INBOX,
        title,
        done: false,
        due: cleanDue(fields.due),
        priority: cleanPriority(fields.priority),
        repeat: cleanRepeat(fields.repeat),
        tags: cleanTags(fields.tags),
        note: String(fields.note ?? "").trim(),
        subtasks: [],
        createdAt: now(),
        doneAt: null,
      };
      if (find(doc, item.id)) return false;
      doc.items.push(item);
      return item;
    },
    // 改字段（title、due、priority、repeat、tags、note、list）
    patch: (id, fields) => (doc) => {
      const it = find(doc, id);
      if (!it) return false;
      Object.assign(it, fields);
    },
    remove: (id) => (doc) => {
      const n = doc.items.length;
      doc.items = doc.items.filter((x) => x.id !== id);
      if (doc.items.length === n) return false;
    },
    // 做完：从 todo.json 拿掉，回要归档的那条；重复的原地换成下一条
    complete: (id) => (doc) => {
      const i = doc.items.findIndex((x) => x.id === id);
      if (i < 0) return false;
      const it = doc.items[i];
      const archived = { ...it, done: true, doneAt: now() };
      const next = REPEATS.includes(it.repeat)
        ? { ...it, id: newId("t"), due: nextDue(it), createdAt: now(), doneAt: null, subtasks: it.subtasks.map((s) => ({ ...s, done: false })) }
        : null;
      doc.items.splice(i, 1, ...(next ? [next] : []));
      return { archived, next };
    },
    // 按给的 id 顺序重排这些条目（只动它们原来占的位置，别的不动）
    reorder: (ids) => (doc) => {
      const byId = new Map(doc.items.map((x) => [x.id, x]));
      const order = ids.filter((id) => byId.has(id));
      const slots = [];
      doc.items.forEach((x, i) => { if (order.includes(x.id)) slots.push(i); });
      slots.forEach((slot, k) => { doc.items[slot] = byId.get(order[k]); });
    },
    // 子任务
    addSub: (id, title, subId) => (doc) => {
      const it = find(doc, id);
      if (!it || it.subtasks.some((s) => s.id === subId)) return false;
      it.subtasks.push({ id: subId, title, done: false });
    },
    patchSub: (id, subId, fields) => (doc) => {
      const s = find(doc, id)?.subtasks.find((x) => x.id === subId);
      if (!s) return false;
      Object.assign(s, fields);
    },
    removeSub: (id, subId) => (doc) => {
      const it = find(doc, id);
      if (!it) return false;
      it.subtasks = it.subtasks.filter((s) => s.id !== subId);
    },
    // 清单
    addList: (listId, name) => (doc) => {
      if (doc.lists.some((l) => l.id === listId)) return false;
      doc.lists.push({ id: listId, name });
    },
    renameList: (listId, name) => (doc) => {
      const l = doc.lists.find((x) => x.id === listId);
      if (!l) return false;
      l.name = name;
    },
    // 删清单：里面的待办挪到收件箱
    removeList: (listId) => (doc) => {
      if (listId === INBOX) return false;
      doc.lists = doc.lists.filter((l) => l.id !== listId);
      for (const it of doc.items) if (it.list === listId) it.list = INBOX;
    },
    // 归档文件里加一条 / 删一条
    archive: (item) => (doc) => {
      if (doc.items.some((x) => x.id === item.id)) return false;
      doc.items.push(item);
    },
    unarchive: (id) => (doc) => {
      const n = doc.items.length;
      doc.items = doc.items.filter((x) => x.id !== id);
      if (doc.items.length === n) return false;
    },
  };

  // 做完一条：先从 todo.json 拿掉（重复的生成下一条），再写进当月归档
  async function complete(id) {
    const r = await change(TODO, ops.complete(id));
    if (!r.value) throw Object.assign(new Error(`没有 id 为 ${id} 的待办`), { code: "NOT_FOUND" });
    await change(doneFile(r.value.archived.doneAt), ops.archive(r.value.archived));
    return { ...r, value: { ...r.value, file: doneFile(r.value.archived.doneAt) } };
  }

  // 撤销做完：先放回 todo.json，再从归档里删（中途失败最多多一条，不会丢）
  async function restore(item, file) {
    const back = { ...item, done: false, doneAt: null };
    const r = await change(TODO, (doc) => (find(doc, item.id) ? false : (doc.items.push(back), back)));
    await change(file, ops.unarchive(item.id));
    return r;
  }

  return {
    TODO, DONE_DIR, INBOX, PRIORITIES, REPEATS,
    use: (w) => { wb = w; },
    read, change, months, complete, restore, ops, doneFile, emptyTodo, normalizeTodo,
    today, now, addDays, isDay, parseDay, newId,
  };
})();
