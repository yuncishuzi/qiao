// 客户跟进的数据层（界面在 app.js）。
// 文件：每位客户一个 clients/<id>.json（资料 + logs 跟进记录）；index.json 是列表、看板要用的摘要，每次改客户都顺手同步。
// 所有修改都走「读最新的 → 改 → 写回」：写的时候遇到 CONFLICT（这期间 Agent 或别处改过）就重新读了再改一遍。

const STAGES = ["线索", "沟通中", "报价", "成交", "流失"];
const CLOSED = new Set(["成交", "流失"]); // 结束了的阶段：不再提醒跟进
const METHODS = ["电话", "微信", "邮件", "见面", "其他"];
const INDEX = "index.json";
const DIR = "clients/";
const clientPath = (id) => `${DIR}${id}.json`;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// ---------- 日期（都用本地日期 YYYY-MM-DD，字符串能直接比大小） ----------
const pad = (n) => String(n).padStart(2, "0");
const dateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => dateStr(new Date());
function addDays(base, n) {
  const d = base ? new Date(`${base}T00:00:00`) : new Date();
  d.setDate(d.getDate() + n);
  return dateStr(d);
}
// 本周日（一周按周一到周日算）
function weekEnd() {
  const d = new Date();
  d.setDate(d.getDate() + ((7 - d.getDay()) % 7));
  return dateStr(d);
}
const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`)) / 864e5);

// ---------- 数据形状 ----------
const newId = () => `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const cleanDate = (v) => (typeof v === "string" && DATE.test(v.trim()) ? v.trim() : "");
const cleanTags = (v) => [...new Set((Array.isArray(v) ? v : String(v ?? "").split(/[,，;；、|\s]+/)).map((t) => String(t).trim()).filter(Boolean))];
const cleanAmount = (v) => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[¥￥,，元\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};

/** 把读到的客户文件收拾成完整的样子（缺的字段补上，Agent 手写的也能用）。 */
function normalizeClient(raw, id) {
  const c = raw && typeof raw === "object" ? raw : {};
  return {
    id: String(c.id || id),
    name: String(c.name ?? "").trim(),
    company: String(c.company ?? ""),
    contact: String(c.contact ?? ""),
    stage: STAGES.includes(c.stage) ? c.stage : STAGES[0],
    next: cleanDate(c.next),
    amount: cleanAmount(c.amount),
    closeDate: cleanDate(c.closeDate),
    tags: cleanTags(c.tags ?? []),
    note: String(c.note ?? ""),
    createdAt: String(c.createdAt || c.updatedAt || new Date().toISOString()),
    updatedAt: String(c.updatedAt || ""),
    logs: (Array.isArray(c.logs) ? c.logs : []).filter((l) => l && l.content).map((l) => ({
      date: cleanDate(l.date) || today(),
      method: METHODS.includes(l.method) ? l.method : "其他",
      content: String(l.content),
    })),
  };
}

/** index.json 里的一条：列表、看板、筛选、汇总只用这些，不用把每个客户文件都读一遍。 */
const summary = (c) => ({ id: c.id, name: c.name, company: c.company, contact: c.contact, stage: c.stage, next: c.next, amount: c.amount, closeDate: c.closeDate, tags: c.tags, lastLog: c.logs.reduce((m, l) => (l.date > m ? l.date : m), ""), updatedAt: c.updatedAt });

const toJson = (data) => JSON.stringify(data, null, 2) + "\n";

// ---------- CSV（导入、导出） ----------
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const sep = (text.split("\n")[0].match(/\t/g) || []).length > (text.split("\n")[0].match(/,/g) || []).length ? "\t" : ",";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}
const csvCell = (v) => (/[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const toCsv = (rows) => "﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n"; // 带 BOM：Excel 打开不乱码

// 表头认这些写法（导入别处导出的表也能对上）
const COLUMNS = {
  name: ["名字", "姓名", "客户", "客户名", "客户名称", "联系人", "name"],
  company: ["公司", "单位", "公司名称", "company"],
  contact: ["联系方式", "电话", "手机", "手机号", "微信", "邮箱", "contact", "phone", "email"],
  stage: ["阶段", "状态", "stage"],
  next: ["下次跟进", "下次跟进日期", "next"],
  amount: ["金额", "预计金额", "成交金额", "amount"],
  closeDate: ["预计成交", "预计成交日期", "closedate"],
  tags: ["标签", "tags"],
  note: ["备注", "说明", "note"],
};
const EXPORT_HEAD = ["名字", "公司", "联系方式", "阶段", "下次跟进", "金额", "预计成交", "标签", "备注", "最近跟进", "最近跟进内容"];

/** 把表格的行变成客户（第一行是表头）。没有名字列时回 null。 */
function rowsToClients(rows) {
  const head = (rows[0] || []).map((h) => h.trim().toLowerCase());
  const col = {};
  for (const [key, names] of Object.entries(COLUMNS)) {
    const at = head.findIndex((h) => names.includes(h));
    if (at >= 0) col[key] = at;
  }
  if (col.name === undefined) return null;
  const cell = (r, key) => (col[key] === undefined ? "" : String(r[col[key]] ?? "").trim());
  const dateOf = (v) => cleanDate(v.replace(/[/.年月]/g, "-").replace(/日$/, "").replace(/-(\d)(?=-|$)/g, "-0$1"));
  return rows.slice(1).map((r) => ({
    name: cell(r, "name"),
    company: cell(r, "company"),
    contact: cell(r, "contact"),
    stage: STAGES.includes(cell(r, "stage")) ? cell(r, "stage") : STAGES[0],
    next: dateOf(cell(r, "next")),
    amount: cleanAmount(cell(r, "amount")),
    closeDate: dateOf(cell(r, "closeDate")),
    tags: cleanTags(cell(r, "tags")),
    note: cell(r, "note"),
  })).filter((c) => c.name);
}

/** 读 Excel 存的 CSV：先按 UTF-8，不是就按 GBK（中文 Windows 的 Excel 默认）。 */
function decodeText(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("gb18030").decode(bytes);
  }
}

// ---------- 读写 ----------
function createStore(wb) {
  let list = []; // index.json 的 clients

  const readJson = async (path) => JSON.parse(await wb.files.read(path));

  /** 读最新的 → fn 改 → 写回；CONFLICT 就重来（最多 4 次）。fn 拿到 null 表示文件还没有。 */
  async function mutate(path, fn) {
    for (let attempt = 0; ; attempt++) {
      let data = null;
      let exists = true;
      try {
        data = await readJson(path);
      } catch (error) {
        if (error.code === "NOT_FOUND") exists = false;
        // index.json 坏了可以重写（它只是摘要）；客户文件坏了不能盖掉
        else if (!(error instanceof SyntaxError) || path !== INDEX) throw error instanceof SyntaxError ? new Error(`${path} 不是合法的 JSON`) : error;
      }
      const next = fn(data);
      if (next === undefined) return data; // 不用写
      try {
        // 读过的写回去自动带版本防覆盖；还没有的文件用 ifMtime: null，期间别人建了也会 CONFLICT
        await wb.files.write(path, toJson(next), exists ? {} : { ifMtime: null });
        return next;
      } catch (error) {
        if (error.code !== "CONFLICT" || attempt >= 3) throw error;
      }
    }
  }

  /** 改 index.json：fn 拿到条目数组，原地改；回 false 表示没变、不用写。 */
  async function mutateIndex(fn) {
    const data = await mutate(INDEX, (raw) => {
      const entries = Array.isArray(raw?.clients) ? raw.clients : [];
      return fn(entries) === false ? undefined : { ...(raw && typeof raw === "object" ? raw : {}), clients: entries };
    });
    list = Array.isArray(data?.clients) ? data.clients : [];
  }
  const upsert = (entries, c) => {
    const at = entries.findIndex((e) => e.id === c.id);
    if (at >= 0) entries[at] = summary(c);
    else entries.push(summary(c));
  };

  /** 读 index.json。没有它、但有客户文件（比如 Agent 只写了客户文件）就重建。 */
  async function load() {
    try {
      const data = await readJson(INDEX);
      list = Array.isArray(data?.clients) ? data.clients : [];
    } catch (error) {
      if (error.code !== "NOT_FOUND" && !(error instanceof SyntaxError)) throw error;
      list = [];
    }
    await reconcile();
    return list;
  }

  /**
   * 对一遍 clients/ 和 index.json：多出来的客户文件加进来、没了的去掉、
   * 文件比摘要新（Agent 改了客户文件没同步 index）的重读。回有变化的 id。
   */
  async function reconcile() {
    let entries;
    try {
      entries = (await wb.files.list(DIR)).filter((e) => !e.dir && e.name.endsWith(".json"));
    } catch (error) {
      if (error.code !== "NOT_FOUND") throw error;
      entries = [];
    }
    const byId = new Map(list.map((e) => [e.id, e]));
    const fresh = [];
    for (const e of entries) {
      const id = e.name.slice(0, -5);
      const known = byId.get(id);
      if (!known || e.mtime > Date.parse(known.updatedAt || 0) + 3000) {
        try {
          fresh.push(normalizeClient(await readJson(clientPath(id)), id));
        } catch {} // 正在被改、坏了：下次再说
      }
    }
    const ids = new Set(entries.map((e) => e.name.slice(0, -5)));
    const gone = list.filter((e) => !ids.has(e.id)).map((e) => e.id);
    if (fresh.length === 0 && gone.length === 0) return [];
    await mutateIndex((all) => {
      for (const c of fresh) {
        if (!c.updatedAt) c.updatedAt = new Date().toISOString();
        upsert(all, c);
      }
      for (let i = all.length - 1; i >= 0; i--) if (!ids.has(all[i].id)) all.splice(i, 1);
    });
    return [...fresh.map((c) => c.id), ...gone];
  }

  async function get(id) {
    return normalizeClient(await readJson(clientPath(id)), id);
  }

  /** 改一位客户：fn(client) 原地改。create 给初始数据时文件没有就新建。改完同步 index.json。 */
  async function update(id, fn, create = null) {
    let saved = null;
    await mutate(clientPath(id), (raw) => {
      if (raw === null && !create) throw Object.assign(new Error("这位客户已经删掉了"), { code: "NOT_FOUND" });
      const c = normalizeClient(raw ?? { ...create, id }, id);
      fn(c);
      c.updatedAt = new Date().toISOString();
      saved = c;
      return c;
    });
    await mutateIndex((all) => upsert(all, saved));
    return saved;
  }

  const add = (fields) => {
    const id = newId();
    return update(id, () => {}, { ...fields, createdAt: new Date().toISOString() });
  };

  /** 一次加很多（导入）：先写各自的文件，最后只改一次 index.json。 */
  async function addMany(items) {
    const made = [];
    for (const fields of items) {
      const now = new Date().toISOString();
      const c = normalizeClient({ ...fields, id: newId(), createdAt: now, updatedAt: now });
      await wb.files.write(clientPath(c.id), toJson(c), { ifMtime: null });
      made.push(c);
    }
    await mutateIndex((all) => { for (const c of made) upsert(all, c); });
    return made;
  }

  async function remove(id) {
    await wb.files.remove(clientPath(id));
    await mutateIndex((all) => {
      const at = all.findIndex((e) => e.id === id);
      if (at < 0) return false;
      all.splice(at, 1);
    });
  }

  /** 按名字或 id 找客户（页面工具用）：先 id，再完全同名，再包含。找不到、有好几个都抛错。 */
  function find(key) {
    const k = String(key ?? "").trim();
    const exact = list.filter((e) => e.id === k || sameName(e.name, k));
    if (exact.length === 1) return exact[0];
    const many = exact.length ? exact : list.filter((e) => k && (e.name.includes(k) || e.company?.includes(k)));
    if (many.length === 1) return many[0];
    if (many.length === 0) throw new Error(`没有叫「${k}」的客户`);
    throw new Error(`「${k}」对上了好几位，请用 id：${many.slice(0, 8).map((e) => `${e.name}${e.company ? `（${e.company}）` : ""}=${e.id}`).join("、")}`);
  }

  /** 导出全部客户（要读每个客户文件，只在用户点导出时用）。回写到的路径。 */
  async function exportCsv() {
    const rows = [EXPORT_HEAD];
    for (const e of list) {
      let c;
      try { c = await get(e.id); } catch { continue; }
      const last = [...c.logs].sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      rows.push([c.name, c.company, c.contact, c.stage, c.next, c.amount ?? "", c.closeDate, c.tags.join("、"), c.note, last?.date ?? "", last?.content ?? ""]);
    }
    const d = new Date();
    const path = `exports/客户-${dateStr(d)}-${pad(d.getHours())}${pad(d.getMinutes())}.csv`;
    await wb.files.write(path, toCsv(rows), { force: true });
    return { path, count: rows.length - 1 };
  }

  return { get list() { return list; }, load, reconcile, get, update, add, addMany, remove, find, exportCsv };
}

window.ClientStore = { STAGES, CLOSED, METHODS, INDEX, DIR, clientPath, today, addDays, weekEnd, daysBetween, sameName, cleanDate, cleanTags, cleanAmount, parseCsv, rowsToClients, decodeText, createStore };
