/**
 * 本地记忆（设计稿 §8.6）：desktop 在这台电脑上做成过的事，复盘成「做法」存下来，下次照着做。
 *
 * - 一轮做完（没被用户停下、不是无痕会话、只用了一个应用），宿主把这一轮的过程（用户的要求、每次 desktop 的指令和
 *   ✓/✗、其它工具的摘要）交给模型复盘：去掉弯路、找出失败的原因、把具体的值抽成参数，写出下次最快最稳的一批指令。
 * - 模型写的做法宿主再查一遍：每行都要是合法指令；控件名只能是这次过程里真出现过的（或参数），不认 #编号。
 * - 已有的做法一起交给复盘：同一件事就改进原来那份（发现问题、自己优化），不另存一份。
 * - 用过的做法记成败：照着做顺利（≤3 次请求、没有 ✗、没用 cua_run_code）只记一次成功，不再复盘；
 *   做的时候出了 ✗ 记一次失败并复盘改进，连续失败两次删掉。用户中途停下、下一句纠正，也记照着做的那份一次失败。
 * - 浏览器里按网站分开存（`site`：网页的主机名，不存路径和查询串；知道网站时默认带，复盘模型说换个网站也能用才不带）：同一个浏览器不同网站的做法不混用；
 *   没有 site 的（不是网页、看不出在哪个网站、旧数据）是这个应用通用的。取的时候同网站的排前面，其次通用的。
 *
 * 存在 `$DSH_HOME/qiao-desktop/memory.json`（这个工作区，不上云）。只用 Node 标准库。
 */

import { parseLine } from "./commands.js";
import { recipeProblem } from "./pack.js";
import { norm } from "./tree.js";

const MAX_PER_APP = 20; // 每个应用（浏览器里每个网站）
const MAX_APP_ALL = 60; // 每个应用连同它的各个网站
const MAX_ALL = 200;

// ── 存储 ──────────────────────────────────────────────────────────────────

/**
 * @param deps.file - JSON 文件路径；deps.fs - node:fs/promises；deps.now - () => ms。
 */
export function createMemoryStore({ file, fs, now = () => Date.now() }) {
  let cache = null;
  let reading = null;
  let readonly = false; // 文件在但读不了（权限、坏了）：这一次运行里不写，免得把原来的做法覆盖掉
  const load = () => {
    reading ??= (async () => {
      try {
        const data = JSON.parse(await fs.readFile(file, "utf8"));
        cache = Array.isArray(data?.memories) ? data.memories.filter(valid) : [];
      } catch (error) {
        if (error?.code !== "ENOENT") readonly = true;
        cache = [];
      }
      return cache;
    })();
    return reading;
  };
  let writing = Promise.resolve();
  const save = () => {
    if (readonly) return writing;
    writing = writing.then(async () => {
      const dir = file.replace(/[\\/][^\\/]+$/, "");
      await fs.mkdir(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ version: 1, memories: cache }, null, 2));
      await fs.rename(tmp, file);
    }).catch(() => {});
    return writing;
  };
  return {
    /** 这个平台上的全部做法（同步读缓存；没读过就先空着，load() 之后才有）。 */
    all: () => cache ?? [],
    load,
    /** 这个应用在这个网站上用得上的：同网站的在前，然后是应用通用的（没有 site）；别的网站的不给。 */
    async forApp(app, site) {
      const s = siteKey(site);
      const mine = (await load()).filter((m) => sameApp(m.app, app) && (!m.site || m.site === s));
      return [...mine.filter((m) => m.site), ...mine.filter((m) => !m.site)];
    },
    /** 存一份新的或改进原来的（`id` 对上就改）。site 只留主机名；没有（或认不出）就是应用通用的。 */
    async put(input) {
      const { site: rawSite, ...rest } = input;
      const site = siteKey(rawSite);
      const memory = site ? { ...rest, site } : rest;
      const list = await load();
      const at = list.findIndex((m) => m.id === memory.id);
      if (at >= 0) {
        const { site: _old, ...prev } = list[at];
        list[at] = { ...prev, ...memory, updated: now() };
      } else list.unshift({ ...memory, created: now(), updated: now(), uses: 0, fails: 0 });
      // 每个应用（浏览器里每个网站）最多 20 份、总共 200 份：多了丢最久没更新的。
      const perApp = list.filter((m) => sameApp(m.app, memory.app) && (m.site ?? null) === (memory.site ?? null));
      if (perApp.length > MAX_PER_APP) drop(list, perApp);
      // 一个浏览器走过很多网站：整个应用最多 60 份，多了在这个应用的网站做法里丢（通用的少、哪个网站都用得上，
      // 留着；没有网站做法才在全部里丢），不挤掉别的应用的。
      const appAll = list.filter((m) => sameApp(m.app, memory.app));
      if (appAll.length > MAX_APP_ALL) {
        const bySite = appAll.filter((m) => m.site);
        drop(list, bySite.length ? bySite : appAll);
      }
      if (list.length > MAX_ALL) drop(list, list);
      await save();
    },
    /** 用过一次：成功清零失败次数；失败加一，连续两次删掉。返回删了没有。 */
    async used(id, ok) {
      const list = await load();
      const m = list.find((x) => x.id === id);
      if (!m) return false;
      if (ok) { m.uses = (m.uses ?? 0) + 1; m.fails = 0; m.lastUsed = now(); } else m.fails = (m.fails ?? 0) + 1;
      if (m.fails >= 2) list.splice(list.indexOf(m), 1);
      await save();
      return m.fails >= 2;
    },
    flush: () => writing,
  };
}

/** 丢最久没碰过的一份：按改过（updated）和最近一次照着做成（lastUsed）里晚的那个算。 */
function drop(list, among) {
  const touched = (m) => Math.max(m.updated ?? 0, m.lastUsed ?? 0);
  const oldest = [...among].sort((a, b) => touched(a) - touched(b))[0];
  list.splice(list.indexOf(oldest), 1);
}

/** 文件里读出来的一条：形状对、而且过得了和做法包同样的检查（防手改、防以后同步来的坏数据）。 */
function valid(m) {
  if (!m || typeof m.id !== "string" || !m.app || typeof m.task !== "string" || !Array.isArray(m.commands)) return false;
  if (typeof m.app.name !== "string" && typeof m.app.bundleId !== "string") return false;
  if (m.params !== undefined && !Array.isArray(m.params)) return false;
  if (m.notes !== undefined && !Array.isArray(m.notes)) return false;
  if (m.site !== undefined && siteKey(m.site) !== m.site) return false;
  return !recipeProblem(asRecipe(m, "macos"));
}

/**
 * 网站的键（存、比都用它）：一律经 new URL 取主机名（中文域名转成 punycode），小写，去掉开头所有的 www.、末尾的点；
 * 路径、查询串都不要。端口只在本机、IP、单段主机名（内网、本地开发，一个端口一个网站）上留着。
 * 不是 http(s)、认不出（空、带空白、不是主机名的样子）是 null。幂等：siteKey(siteKey(x)) === siteKey(x)。
 */
export function siteKey(site) {
  if (typeof site !== "string") return null;
  const raw = site.trim();
  if (!raw || /\s/.test(raw)) return null;
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  let host = u.hostname.toLowerCase().replace(/\.+$/, "");
  while (host.startsWith("www.")) host = host.slice(4);
  const ipv6 = /^\[[0-9a-f:.]+\]$/.test(host);
  if (!ipv6 && !/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host)) return null;
  const local = ipv6 || host === "localhost" || /^\d+(\.\d+){3}$/.test(host) || !host.includes(".");
  const key = local && u.port ? `${host}:${u.port}` : host;
  return key.length <= 253 ? key : null;
}

export function sameApp(a, b) {
  if (!a || !b) return false;
  if (a.bundleId && b.bundleId) return a.bundleId === b.bundleId;
  return norm(a.name) === norm(b.name);
}

/** 记忆 → 和内置做法同样的形状（recipes.js 的 recipeNote / recipesFor 能直接用）。 */
export function asRecipe(m, platform) {
  return {
    id: m.id,
    app: { names: [m.app.name].filter(Boolean), bundleIds: [m.app.bundleId].filter(Boolean) },
    platform,
    task: m.task,
    params: [...(m.params ?? [])],
    commands: [...m.commands],
    notes: [...(m.notes ?? [])],
    local: true,
    uses: m.uses ?? 0,
    fails: m.fails ?? 0,
    ...(m.site ? { site: m.site } : {}),
  };
}

// ── 这一轮的过程 ──────────────────────────────────────────────────────────

/** 一轮的过程：用户的要求、步骤、请求次数、给过的做法。 */
export function createTrace(ask, now = Date.now()) {
  return { ask, started: now, requests: 0, steps: [], delivered: new Set(), ended: null };
}

/** desktop 一次调用的结果里留下的行：每条指令的 ✓/✗ 和宿主的说明，不要界面。 */
export function keptLines(text) {
  return String(text ?? "").split("\n").filter((l) => /^(✓|✗|⚠|↳|没做|全部做完)/.test(l));
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);
const ASK_MAX = 500;
const LINE_MAX = 160;
const STEPS_MAX = 40;
const TRACE_MAX = 8000;

/**
 * 交给复盘的过程文字（发到复盘模型，所以有上限、只给需要的）：用户的要求（截到 500 字）、最后 40 步、
 * desktop 每行截到 160 字；别的工具只给名字（cua_run_code 给代码开头，复盘要知道它做了什么）。
 */
export function traceText(trace) {
  const all = trace.steps.map((s, i) => {
    if (s.kind === "desktop") {
      const head = `${i + 1}. desktop ${s.args?.op ?? ""} ${s.app?.name ?? s.args?.app ?? ""}`.trimEnd();
      const body = s.args?.op === "observe" ? ["（看了一眼界面）"] : keptLines(s.text);
      return [head, ...body.map((l) => `   ${clip(l, LINE_MAX)}`)].join("\n");
    }
    return s.name === "cua_run_code" || s.name === "cua" ? `${i + 1}. ${s.name}：${clip(s.summary ?? "", LINE_MAX)}` : `${i + 1}. ${s.name}`;
  });
  const steps = all.length > STEPS_MAX ? ["（前面的步骤略）", ...all.slice(-STEPS_MAX)] : all;
  const sec = Math.round((trace.endedAt ?? Date.now()) - trace.started) / 1000;
  const text = `用户的要求：${clip(String(trace.ask ?? ""), ASK_MAX)}\n过程（模型请求 ${trace.requests} 次，${sec.toFixed(0)} 秒）：\n${steps.join("\n")}\n结局：做完了`;
  return clip(text, TRACE_MAX);
}

/** 这一轮 desktop 成功执行过的指令（✓ 行去掉标记）。 */
export function doneLines(trace) {
  // 名字只是部分对上、实际用的是别的控件的（「没有正好叫 X 的」）不算：照着学会写死成错的那个。
  return trace.steps.filter((s) => s.kind === "desktop").flatMap((s) => keptLines(s.text)).filter((l) => l.startsWith("✓ ") && !l.includes("没有正好叫")).map((l) => l.slice(2));
}

/** 这一轮 desktop 跑过的指令（✓ 和 ✗ 都算）。 */
function ranLines(trace) {
  return trace.steps.filter((s) => s.kind === "desktop").flatMap((s) => keptLines(s.text)).filter((l) => /^[✓✗] /.test(l)).map((l) => l.slice(2));
}

/**
 * 这一轮里填进去、打进去、核对过的具体值（fill / type / paste 的值、expect 的字）：这些是用户的东西（人名、内容），
 * 不能写死在做法里。从模型发的原始指令里取。
 */
export function typedValues(trace) {
  const out = new Set();
  for (const s of trace.steps) {
    if (s.kind !== "desktop") continue;
    // 模型写的指令，加上结果里执行过的行：task 和 act 没成后宿主接着做的那几行是快模型写的，不在 args 里
    // （12-18 审查）。执行过的行去掉宿主的说明（「（…）」「：…」）。
    const ran = keptLines(s.text).filter((l) => /^[✓✗] /.test(l)).map((l) => (l.startsWith("✓ ") ? l.slice(2).replace(/（[^（）]*）$/, "") : l.slice(2).split("：")[0]));
    const source = [...(typeof s.args?.commands === "string" ? s.args.commands.split("\n") : []), ...ran];
    for (const line of source) {
      const c = parseLine(line);
      if (!c || c.error) continue;
      const v = c.verb === "fill" ? c.value : /^(type|paste|expect)$/.test(c.verb) ? c.text : null;
      if (typeof v === "string" && v.trim().length >= 2 && norm(v)) out.add(v.trim());
      // 点的控件名出现在用户的话里（「给张三发…」里的「张三」）：也是用户的东西。
      const name = /^(find|click|submit|check|uncheck)$/.test(c.verb) ? c.target?.name : null;
      if (typeof name === "string" && Array.from(norm(name)).length >= 2 && norm(trace.ask ?? "").includes(norm(name))) out.add(name.trim());
    }
  }
  return out;
}

/** 做法里的一行（{参数} 当通配）能不能对上一行实际执行的指令（后面可以跟宿主的说明「（…」「：…」）。 */
export function lineMatches(template, ran) {
  // 不用正则：做法和做法包来自模型和网上，几个 {参数} 挨着时正则回溯会卡死宿主。按段 indexOf，线性。
  const parts = String(template).trim().toLowerCase().split(/\{[^{}]+\}/);
  const text = String(ran).trim().toLowerCase();
  const ends = (k) => k === text.length || text[k] === "（" || text[k] === "：";
  if (parts.length === 1) return text.startsWith(parts[0]) && ends(parts[0].length);
  if (!text.startsWith(parts[0])) return false;
  let at = parts[0].length;
  // 中间的段取最靠左的（每个参数至少一个字）；挨着的参数中间是空段，只占一个字。
  for (let k = 1; k < parts.length - 1; k += 1) {
    const found = parts[k] ? text.indexOf(parts[k], at + 1) : at + 1;
    if (found < 0 || found > text.length) return false;
    at = found + parts[k].length;
  }
  const last = parts[parts.length - 1];
  if (!last) return at + 1 <= text.length;
  for (let j = text.indexOf(last, at + 1); j >= 0; j = text.indexOf(last, j + 1)) if (ends(j + last.length)) return true;
  return false;
}

/** 一份做法要照着跑的指令（等一下、核对不算）。 */
const actionLines = (commands) => commands.filter((c) => !/^(wait|expect)\b/i.test(String(c).trim()));

/**
 * 这一轮是不是照着这份做法做的：做法的动作行按顺序在这一轮跑过的指令里对得上，第一行要对上、总共至少一半。
 * 只有照着做的那份才记成败（送过但没用的不算）。
 */
export function followed(recipe, trace) {
  const want = actionLines(recipe.commands ?? []);
  if (!want.length) return false;
  const ran = ranLines(trace);
  let at = 0;
  let hit = 0;
  let first = false;
  for (const [i, w] of want.entries()) {
    const j = ran.findIndex((r, k) => k >= at && lineMatches(w, r));
    if (j < 0) continue;
    if (i === 0) first = true;
    hit += 1;
    at = j + 1;
  }
  return first && hit * 2 >= want.length;
}

/** 这一轮开始照着这份做法做了：第一行动作跑过（✓ 或 ✗）。用户中途停下时只做了前几行，用它判断用没用上。 */
export function begun(recipe, trace) {
  const first = actionLines(recipe.commands ?? [])[0];
  return first !== undefined && ranLines(trace).some((r) => lineMatches(first, r));
}

/**
 * 这一轮在这个应用里真动手做事的网站（做成动作的那几步记下的 site，按先后、不重复）。
 * 只看了一眼（observe、find）的步骤不算：停在旧网站上看一眼不让整轮说不清是哪个网站的。
 */
export function sitesOf(trace, app) {
  const out = [];
  for (const s of trace.steps) {
    if (s.kind !== "desktop" || !s.site || (app && !sameApp(s.app, app)) || !actingStep(s)) continue;
    const k = siteKey(s.site);
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

/** 这一轮用到的应用（只看 desktop）。 */
export function appsOf(trace) {
  const apps = [];
  for (const s of trace.steps) if (s.kind === "desktop" && s.app && !apps.some((a) => sameApp(a, s.app))) apps.push(s.app);
  return apps;
}

/** 有没有走弯路：请求多、有 ✗、用了 cua_run_code。 */
export function wasteful(trace) {
  return trace.requests > 3
    || trace.steps.some((s) => s.kind === "desktop" && keptLines(s.text).some((l) => l.startsWith("✗")))
    || trace.steps.some((s) => s.kind === "tool" && (s.name === "cua_run_code" || s.name === "cua"));
}

/** desktop 真动过界面而且成功了（至少一条改界面的 ✓；find 只是找，不算）。 */
export function acted(trace) {
  return trace.steps.some((s) => s.kind === "desktop" && actingStep(s));
}

/** desktop 这一步有没有做成一条改界面的指令。 */
function actingStep(s) {
  return keptLines(s.text).some((l) => /^✓ (click|fill|check|uncheck|menu|key|type|paste|submit)\b/.test(l));
}

// ── 复盘 ──────────────────────────────────────────────────────────────────

export const REVIEW_SYSTEM = `你在为电脑操作工具 desktop 整理「做法」：看一次真实操作的全过程，写出下次做同样的事最快、最稳的一批 desktop 指令。

desktop 指令（一行一条，控件名照界面上的原文写）：
find 名字 / click 名字（点控件）｜ fill 名字 = 值（填框，读回核对；搜索框会点进去打字）｜ check 名字 / uncheck 名字 ｜ menu 文件 > 导出… ｜ window 右半 / window 铺满 / window 移到 100 80（摆窗口）｜ key cmd+s（按键）｜ type 文字（在当前焦点处打字）｜ paste 文字 ｜ submit 按钮（提交类按钮）｜ expect 文字（界面上要出现这段字）｜ wait 文字 8s ｜ wait 1s（只停一会儿）

要求：
- 去掉弯路：失败的、点了没反应的、重打一遍的、只是为了看界面的步骤都不要。但要想清楚每一步为什么失败：比如打字丢了，多半是前一步打开的界面还没出来，应当在前面加 wait 1s，而不是删掉打开那一步。
- 每一行（wait、expect 除外）都必须是过程里 desktop 成功执行过（✓）的指令，只能把具体值换成 {参数}；不要加过程里没有的步骤，不要自己编控件名；不要写 #编号（每次都会变）。
- 关键动作是 cua、cua_run_code、命令行或别的工具做成的（desktop 没做过），ok 写 false。
- 用户要求里的具体值（人名、群名、消息内容、文件名、数字）写成 {参数}，参数名用中文短词；task 用这些参数写，比如「给{联系人}发{内容}」。
- 关键的地方加 expect 核对（看得到的结果文字，不要用本来就在界面上的字）。
- notes：这次踩到的坑和对策，每条一句。只写对这个应用普遍成立、下次用得上的；不写这次的具体人名、内容。
- 下面会给出这个应用已有的做法。这次做的是其中同一件事，就在 same_as 写它的 id，并给出改进后的完整版本（这次过程暴露出的问题要改掉）；是新的事 same_as 写 null。
- 过程里看不出走通了，或者做法离不开坐标点击，ok 写 false。
- 只对用户要亲手完成的题目、关卡、练习、游戏：是用直接显示答案、自动解、代打这类功能做成的，ok 写 false。别的事照常。
- site_only：这次在浏览器的某个网页上做（下面会说是哪个网站）时，再加这个字段说这份做法是不是只在这个网站上对得上——
  控件名、步骤是这个网站的写 true；换个网站也一样能用（只用了地址栏、标签页、浏览器自己的菜单和快捷键）写 false。
只输出一个 JSON：{"ok":true,"same_as":null,"task":"给{联系人}发{内容}","params":["联系人","内容"],"commands":["…"],"notes":["…"]}（在网页上做的再加 site_only），或 {"ok":false,"why":"…"}`;

/** 复盘的输入：过程 + 在哪个网站上做的（trace.site，有才说）+ 已有做法。 */
export function reviewInput(trace, existing) {
  const old = existing.length
    ? existing.map((m) => `[${m.id}]${m.site ? "（只在这个网站）" : ""} ${m.task}\n${m.commands.map((c) => `  ${c}`).join("\n")}${m.notes?.length ? `\n${m.notes.map((n) => `  · ${n}`).join("\n")}` : ""}`).join("\n\n")
    : "（还没有）";
  const where = trace.site ? `\n\n这次是在网站 ${trace.site} 的网页上做的。` : "";
  return `${traceText(trace)}${where}\n\n这个应用已有的做法：\n${old}`;
}

/**
 * @param deps - `{ ask(system, user, signal) → Promise<string|null>, timeoutMs }`：用用户自己的模型问一次（没有能用的回 null）。
 * @returns `review(trace, existing) → 模型给的 JSON 或 null`（没模型、超时、出错、不是 JSON 都是 null）。
 */
export function createReviewer({ ask, timeoutMs = 30_000 }) {
  return async (trace, existing) => {
    try {
      const said = String((await ask(REVIEW_SYSTEM, reviewInput(trace, existing), AbortSignal.timeout(timeoutMs))) ?? "");
      // 各家模型不一定只写 JSON：外面套了代码框、前后有话，取第一个 { 到最后一个 }
      const [from, to] = [said.indexOf("{"), said.lastIndexOf("}")];
      return from < 0 || to < from ? null : JSON.parse(said.slice(from, to + 1));
    } catch {
      return null;
    }
  };
}

/**
 * 宿主查一遍模型写的做法。
 * @returns `{ recipe }` 或 `{ why }`。
 */
export function checkRecipe(out, trace) {
  if (!out || out.ok !== true) return { why: out?.why ? `模型说不记：${String(out.why).slice(0, 120)}` : "模型没给做法" };
  const commands = Array.isArray(out.commands) ? out.commands.filter((c) => typeof c === "string" && c.trim()).map((c) => c.trim()) : [];
  if (!commands.length || commands.length > 32 || commands.some((c) => c.length > 120)) return { why: "指令是空的或太长" };
  const params = Array.isArray(out.params) ? out.params.filter((p) => typeof p === "string" && p.trim()).map((p) => p.trim()) : [];
  const task = typeof out.task === "string" ? out.task.trim() : "";
  if (!task) return { why: "没写 task" };
  const used = new Set([...commands.join("\n").matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]));
  for (const p of used) if (!params.includes(p)) return { why: `指令里的 {${p}} 不在参数里` };
  for (const p of params) if (!task.includes(`{${p}}`)) return { why: `参数 {${p}} 没写进 task` };
  const done = doneLines(trace);
  const seen = norm(done.join("\n"));
  // 用户的值（人名、内容）不能写死：去掉 {参数} 后剩下的字里不能有这一轮填过、打过、核对过的值。
  const values = [...typedValues(trace)];
  const literal = (s) => norm(String(s).replace(/\{[^{}]+\}/g, " "));
  const leaked = (s) => values.find((v) => literal(s).includes(norm(v)));
  const leakTask = leaked(task);
  // 理由会写进日志（learn.js「没记：…」）：写死的值是用户的人名、内容，只记字数、第几行。
  const chars = (s) => `${[...String(s)].length} 字`;
  if (leakTask) return { why: `task 里写死了这次的值（${chars(leakTask)}）` };
  for (const [i, raw] of commands.entries()) {
    // 理由里只说第几行，不带原文：原文里可能有这次的值（写死值的检查在后面）。
    if (/#\d/.test(raw)) return { why: `第 ${i + 1} 行指令用了 #编号` };
    const c = parseLine(raw.replace(/\{([^{}]+)\}/g, "x"));
    if (!c || c.error) return { why: `第 ${i + 1} 行不是合法指令` };
    if (c.verb === "refresh") return { why: "做法里不该有 refresh" };
    const leak = leaked(raw);
    if (leak) return { why: `第 ${i + 1} 行指令写死了这次的值（${chars(leak)}）` };
    if (c.verb === "wait") continue;
    if (c.verb === "expect") {
      // 核对的字要么是参数，要么是这次界面上真核对到过的字。
      if (literal(raw.replace(/^expect\s+/i, "")).trim() && !seen.includes(literal(raw.replace(/^expect\s+/i, "")).trim())) return { why: `第 ${i + 1} 行核对的字这次没出现过` };
      continue;
    }
    // 别的每一行都要是这一轮真成功执行过的（模型会编出没做过的步骤）。
    if (!done.some((d) => lineMatches(raw, d))) return { why: `第 ${i + 1} 行这一轮没执行过` };
  }
  const notes = Array.isArray(out.notes) ? out.notes.filter((n) => typeof n === "string" && n.trim()).map((n) => n.trim().slice(0, 160)).slice(0, 6) : [];
  const recipe = { task, params, commands, notes, sameAs: typeof out.same_as === "string" ? out.same_as : null };
  const noteAt = notes.findIndex((n) => leaked(n));
  if (noteAt >= 0) return { why: `第 ${noteAt + 1} 条注意事项写了这次的值（${chars(leaked(notes[noteAt]))}）` };
  const problem = recipeProblem({ id: "check.recipe", app: { names: ["x"], bundleIds: [] }, platform: "macos", ...recipe });
  if (problem) return { why: problem };
  // 只对这个网页有效（复盘模型判断）：知道网站时默认按网站存，模型明说换个网站也能用（false）才存成通用的。
  return { recipe: { ...recipe, siteOnly: out.site_only !== false } };
}

let seq = 0;
export function newId(now = Date.now()) {
  seq += 1;
  return `m-${now.toString(36)}-${seq.toString(36)}`;
}
