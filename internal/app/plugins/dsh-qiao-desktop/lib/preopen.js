/**
 * 消息一到就先把要用的应用打开（12-18）：和大模型想第一步（Auto 下 5–7 秒）同时进行，应用冷启动的几秒也藏进去。
 *
 * 要不要开、开哪个问决策模型，不靠句式规则（用户 12-18：「正则总会有遗漏的点」）。候选是消息里出现了名字的已装应用
 * （查字典：访达里显示的名字、.app 的文件名、run.js 的别名），每个候选一个选项，再加 none。
 * 对照实验（544 条：真实会话 219、造的 211、改问法前写好的留出集 114；要开的 232 条）：
 *   原来的规则（消息以「打开 / 启动 / 切到 xxx」开头）开对 62、误开 2（「打开钉钉的网页版」也开了钉钉）；
 *   决策模型置信度 ≥ 0.995 跑三遍（两遍原型、一遍本文件原样）开对 196–197、误开 0；一次约 0.18 秒（p90 0.2 秒，最慢 0.6 秒）。
 * 拿不准、没 key、超时、出错、没有候选都不开：少开一次只是慢一点，多开一次是替用户做了没让做的事。
 * 纯函数和可替换依赖：列应用、打开应用由 index.js 做。
 */
import { choiceOf } from "./decide.js";
import { mineAnswer, withMine } from "./talk-gate.js";

/**
 * 置信度到这个才开（实验里误开的最高 0.993：「打开微信公众号后台」选了微信）。
 * 是在这一版决策模型上量出来的：决策模型换了版本、问法改了，都要重跑对照实验再定。
 */
export const PREOPEN_MIN = 0.995;
/** 装了的应用多久重列一次：装新应用不常有，列一次约 0.1–0.3 秒。 */
export const APPS_TTL_MS = 30 * 60_000;
const RETRY_MS = 60_000;
/** 一题最多给几个候选（按在消息里出现的先后）。 */
const MAX_CANDIDATES = 8;
/**
 * 比这长的消息不提前开（12-18 审查）：贴进来的一大段，要做什么可能在最后（「…这教程对吗？别动我电脑」），
 * 只给开头会开错，整段给又慢又白送一大段字。
 */
const MAX_TEXT = 400;

const ALIAS_ID = /^[a-z][\w-]*(\.[\w-]+){2,}$/i;
/** Qiao 自己不开（开发版、预览版里会多开一个）。 */
const SELF_ID = /^app\.qiao\.community(\.|$)/i;
const SELF_NAME = /^(qiao|小巧)$/i;

/**
 * 列装了的应用（osascript -l JavaScript 跑，只读目录和 Info.plist，不打开任何应用、不发 Apple 事件，不会弹授权）。
 * 标准位置的 .app，/Applications 和 ~/Applications 往下多看一层（厂商的子文件夹），再加访达。
 * 名字用访达里显示的（跟系统语言：中文系统是「微信」「备忘录」），file 是 .app 的文件名（多是英文名）。
 * 实测（12-18，这台 Mac 115 个）：0.06–0.14 秒。Spotlight（mdfind）快一点但索引没建好、关了时会缺（缺过 News），逐个 mdls 要 2.7 秒。
 */
export const APPS_SCRIPT = `ObjC.import("Foundation");
function run() {
  const fm = $.NSFileManager.defaultManager;
  const out = [];
  const seen = {};
  function add(p) {
    const real = $(p).stringByResolvingSymlinksInPath.js;
    if (seen[real]) return;
    seen[real] = true;
    const b = $.NSBundle.bundleWithPath(p);
    if (!b || b.isNil()) return;
    const id = b.bundleIdentifier;
    if (!id || id.isNil()) return;
    const cat = b.objectForInfoDictionaryKey("LSApplicationCategoryType");
    out.push({ id: id.js, name: fm.displayNameAtPath(p).js.replace(/\\.app$/i, ""), file: p.split("/").pop().replace(/\\.app$/i, ""), path: real, category: cat && !cat.isNil() && cat.isKindOfClass($.NSString) ? String(cat.js) : "" });
  }
  function scan(d, depth) {
    const items = fm.contentsOfDirectoryAtPathError(d, null);
    if (!items || items.isNil()) return;
    for (let i = 0; i < items.count; i++) {
      const f = items.objectAtIndex(i).js;
      if (f.startsWith(".")) continue;
      if (/\\.app$/i.test(f)) add(d + "/" + f);
      else if (depth > 0) scan(d + "/" + f, depth - 1);
    }
  }
  scan("/Applications", 1);
  scan($.NSHomeDirectory().js + "/Applications", 1);
  scan("/System/Applications", 1);
  scan("/System/Library/CoreServices/Applications", 0);
  add("/System/Library/CoreServices/Finder.app");
  return JSON.stringify(out);
}`;

/**
 * APPS_SCRIPT 的输出 → `[{ id, name, file, path?, category? }]`；读不出回空数组。
 * category：Info.plist 的 LSApplicationCategoryType（「public.app-category.productivity」这类，没写的应用没有）。
 */
export function parseApps(text) {
  let list;
  try { list = JSON.parse(String(text ?? "").trim()); } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.filter((a) => a && typeof a.id === "string" && a.id && typeof a.name === "string")
    .map((a) => ({
      id: a.id, name: a.name, file: typeof a.file === "string" ? a.file : "",
      ...(typeof a.path === "string" && a.path ? { path: a.path } : {}),
      ...(typeof a.category === "string" && a.category ? { category: a.category } : {}),
    }));
}

/**
 * 窗口在哪（osascript -l JavaScript 跑，约 0.05 秒）：只读 CGWindowList 里窗口的编号、大小、属于哪个进程，不要屏幕录制授权、
 * 不发 Apple 事件。参数：bundle id（空：最前面的普通窗口，就是用户正看着的）、最多等几毫秒（等这个应用的窗口到最前面）。
 * 普通窗口：第 0 层、不透明、不小于 200×150（Qiao 的指针浮层在状态栏那一层，不算）。17 = 只要屏幕上的 | 不要桌面。
 */
export const WINDOW_SCRIPT = `ObjC.import("AppKit");
ObjC.import("CoreGraphics");
function run(argv) {
  const id = argv[0] || "";
  const until = Date.now() + (Number(argv[1]) || 0);
  for (;;) {
    let pid = null;
    if (id) {
      const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id);
      if (apps.count > 0) pid = Number(apps.objectAtIndex(0).processIdentifier);
    }
    if (!id || pid !== null) {
      const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0))) || [];
      for (const w of list) {
        const b = w.kCGWindowBounds || {};
        if (w.kCGWindowLayer !== 0 || w.kCGWindowAlpha === 0 || !(b.Width >= 200 && b.Height >= 150)) continue;
        if (!id || Number(w.kCGWindowOwnerPID) === pid) return JSON.stringify({ window: String(w.kCGWindowNumber), w: b.Width, h: b.Height });
        break;
      }
    }
    if (Date.now() >= until) return "";
    delay(0.15);
  }
}`;

/** WINDOW_SCRIPT 的输出 → `{ window, w, h }`（窗口编号、大小，点）；没有、读不出回 null。 */
export function parseWindow(text) {
  try {
    const w = JSON.parse(String(text ?? "").trim() || "null");
    return w && /^\d+$/.test(String(w.window)) && w.w > 0 && w.h > 0 ? { window: String(w.window), w: Number(w.w), h: Number(w.h) } : null;
  } catch {
    return null;
  }
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 名字 → 在消息里找它的正则：大小写、空格不计较（「iPhone 镜像」「FaceTime 通话」）。英文名要整词，
 * 前面也不能是「jspaint.app」「a-b」这种词里的一段；太短的不要（英文不到 3 个字母、中文不到 2 个字）。
 */
export function nameRe(name) {
  const s = String(name ?? "").trim();
  const latin = /^[A-Za-z0-9 .+-]+$/.test(s);
  if (!s || (latin ? s.replace(/\s/g, "").length < 3 : s.length < 2)) return null;
  const body = s.split(/\s+/)
    .map((w) => w.split(/(?<=[A-Za-z0-9])(?=[^\x00-\x7f])|(?<=[^\x00-\x7f])(?=[A-Za-z0-9])/).map(esc).join("\\s*"))
    .join("\\s*");
  const head = /^[A-Za-z0-9]/.test(s) ? "(?<![A-Za-z0-9_])(?<![A-Za-z0-9_][.@-])" : "";
  const tail = /[A-Za-z0-9]$/.test(s) ? "(?![A-Za-z0-9_])" : "";
  return new RegExp(head + body + tail, "gi");
}

/**
 * 装了的应用 → 带名字的字典。
 * @param apps - `[{ id, name, file }]`（parseApps）
 * @param aliases - run.js 的 APP_ALIASES（中文名 → [英文名…, bundle id]）：bundle id 对上装了的应用，就多几个叫法（WPS、Feishu）。
 */
export function appIndex(apps, aliases = {}) {
  // 同一个 bundle id 在两处（两个用默认 id 的 Electron 应用、两份拷贝）：open -b 开哪个由系统挑，可能开错，都不提前开（12-18 审查）。
  const paths = new Map();
  for (const a of apps ?? []) {
    if (!a?.id || typeof a.path !== "string" || !a.path) continue;
    if (!paths.has(a.id)) paths.set(a.id, new Set());
    paths.get(a.id).add(a.path);
  }
  const byId = new Map();
  for (const a of apps ?? []) {
    if (!a?.id || (paths.get(a.id)?.size ?? 0) > 1 || SELF_ID.test(a.id) || SELF_NAME.test(a.name ?? "") || byId.has(a.id)) continue;
    byId.set(a.id, { id: a.id, name: a.name || a.file, names: new Set([a.name, a.file].filter(Boolean)), category: a.category ?? "", path: typeof a.path === "string" ? a.path : "" });
  }
  for (const [key, list] of Object.entries(aliases ?? {})) {
    const app = list.filter((x) => ALIAS_ID.test(x)).map((id) => byId.get(id)).find(Boolean);
    if (!app) continue;
    for (const n of [key, ...list.filter((x) => !ALIAS_ID.test(x))]) app.names.add(n);
  }
  // 厂商名打头的英文名（Google Chrome、Microsoft Word）去掉厂商也是它：bundle id 第二段就是厂商。
  for (const app of byId.values()) {
    const vendor = app.id.split(".")[1]?.toLowerCase();
    for (const n of [...app.names]) {
      const words = n.split(/\s+/);
      if (words.length === 2 && words[0].toLowerCase() === vendor) app.names.add(words[1]);
    }
  }
  return [...byId.values()].map((app) => {
    const names = [...app.names].filter((n) => !SELF_NAME.test(n));
    // path：.app 的真实路径（只有一处时才有；B 路查应用授权时对可执行文件用，lib/fast.js alwaysAllowed）
    return { id: app.id, name: app.name, names, res: names.map(nameRe).filter(Boolean), ...(app.category ? { category: app.category } : {}), ...(app.path ? { path: app.path } : {}) };
  });
}

/**
 * 按名字找装了的应用（访达里显示的名字、.app 的文件名、别名；大小写、空格不计较）：正好一个就回它的 bundle id。
 * desktop 打开应用时 dsh-cua 按名字找不到（12-18「无边记」：系统里显示中文名，dsh-cua 只认英文名 Freeform）用它。
 */
export function installedIdOf(index, name) {
  const key = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const want = key(name);
  if (!want) return null;
  const hits = (index ?? []).filter((app) => app.names.some((n) => key(n) === want));
  return hits.length === 1 ? hits[0].id : null;
}

/**
 * 名字里套着别的应用名的常见应用，没装也算：「企业微信」里的「微信」、「QQ音乐」里的「音乐」说的不是那个短名字的应用
 * （12-18 审查：没装企业微信时，「打开企业微信看看审批」只剩「微信」一个候选）。装了的应用之间本来就按长名字算。
 */
const LONGER_NAMES = ["企业微信", "微信读书", "微信开发者工具", "微信输入法", "QQ音乐", "QQ邮箱", "QQ浏览器", "网易云音乐", "酷狗音乐", "酷我音乐",
  "腾讯视频", "腾讯会议", "腾讯文档", "腾讯地图", "优酷视频", "高德地图", "百度地图", "墨迹天气",
  "网易邮箱大师", "百度网盘", "夸克网盘", "阿里云盘", "Google Maps", "Google 地图"];
let longerRes = null;

/**
 * 消息里出现了名字的应用，按出现的先后。长名字里套着的短名字不算（「企业微信」里的「微信」、「语音备忘录」里的「备忘录」）。
 * @returns `[{ id, name, names }]`
 */
export function candidatesIn(text, index) {
  const s = String(text ?? "");
  const hits = [];
  for (const app of index ?? []) {
    for (const re of app.res) {
      re.lastIndex = 0;
      for (const m of s.matchAll(re)) hits.push({ app, start: m.index, end: m.index + m[0].length });
    }
  }
  longerRes ??= LONGER_NAMES.map((n) => [n, nameRe(n)]);
  const longer = [];
  for (const [name, re] of longerRes) for (const m of s.matchAll(re)) longer.push({ name, start: m.index, end: m.index + m[0].length });
  const inside = (h, o) => o.start <= h.start && o.end >= h.end && o.end - o.start > h.end - h.start;
  const kept = hits.filter((h) => !hits.some((o) => o.app !== h.app && inside(h, o)) && !longer.some((o) => !h.app.names.includes(o.name) && inside(h, o)));
  kept.sort((x, y) => x.start - y.start);
  const out = [];
  for (const h of kept) if (!out.some((a) => a.id === h.app.id)) out.push({ id: h.app.id, name: h.app.name, names: h.app.names });
  return out.slice(0, MAX_CANDIDATES);
}

// 问法（实验里的 v4）：只照规格写的那版（v1）把「打开 Safari 以后网页一直白屏」「帮我写一封请假邮件」都以 0.99 判成要开；
// 讲清「点名要用这个应用」「名字只是普通的词」之后误开只剩「微信公众号后台」一条（0.993），改问法前写好的留出集 114 条一条没误开。
const INSTRUCTIONS = [
  "这条消息是不是要助手现在就在这台电脑上打开或使用下面某个应用？",
  "选某个应用要同时满足：① 用户在让助手现在做事，不是提问、不是讲经过、不是抱怨出了问题、不是说别做；② 用户点名要用这个应用：说打开、启动、切到它，或者说在它里面、用它来做（给了链接又说在某个浏览器里打开、在里面操作，也算点名这个浏览器）；③ 消息里的这几个字确实指这个应用，不是写法一样的普通词（一封信、一张图、一首歌、找东西这个动作、天气好坏、一种文件格式）。",
  "要用好几个应用时，选最先用到的那个。",
  "很多应用的名字也是界面里按钮、菜单项、标签页、列表里一行的名字（设置里的「电池」、侧栏里的「下载」）。用户说的是对那个东西点一下、点击、双击、右键、选中、勾上，没说打开这个应用，选「点界面里的东西」；分不清说的是应用还是界面里的东西，也选它。先说打开、切到某个应用，再说点它里面的什么，照样选那个应用。",
  "这些都选 none：问怎么用、为什么、在哪、是什么、有没有；说打开它的时候或打开以后出了什么事；讲以前的事、别人的事；说不要、别、先不打开；只说要开关某个设置或功能（蓝牙、深色模式、勿扰）而没点名在哪个应用里做；打开文件、文件夹、链接、网页、网站（包括某个产品的网页版、后台网站），没说用这个应用打开；把应用接进助手（当工具、插件、MCP 服务器）；Qiao（小巧）自己。拿不准选 none。",
].join("\n");

// 已经开了一个以后再问（快捷输入说到一半，用户接着说「打开 B，打开 C」）：只认点名要现在打开的；之后在里面做事、
// 把东西放进去、发过去才用到的不开（开了会把正在用的那个挡到后面）。
const MORE_INSTRUCTIONS = [
  "助手已经把{opened}打开了（不在下面的选项里）。用户是不是还点名要现在把下面某个应用也打开？",
  "选某个应用要满足：用户说打开、启动、切到、换到它（包括改口：不用前面那个了、换成它），或者说也要用它、它也开一下。",
  "只是在已经打开的应用里做事时提到它、之后才把东西放进去、发到那里、存到那里、用它做后面一步，选 none：现在打开它会挡住正在用的那个。",
  "好几个都点名要打开时，选这几个里最先说到的那个。说不要、别开、不用它的，选 none。拿不准选 none。",
].join("\n");

/**
 * 选项之一：要点的是界面里的东西，名字正好和应用一样（12-22：设置里有一行，装着的应用里也有同名的，用户要点那一行，提前打开多弹出一个窗口，
 * 后面一分多钟都在说清是哪个窗口）。单给一个选项，不并进 none：43 句点界面的话，原来误开 9～10 句，加了以后一句不开；
 * 要开的 241 条开对 202～204（原来 197～202），造的「打开 X，点一下 Y」照开。
 */
export const CLICK_OPTION = "点界面里的东西";

/**
 * 决策模型的问题：每个候选一个选项（键是显示名，重名的加 bundle id），再加 none。
 * opened：这句话里已经提前开了的应用的名字（给了就换成「还要不要再开一个」的问法，候选里不要再放它们）。
 * @returns `{ state, questions, options: Map<选项, 应用> }`，没有候选回 null。
 */
export function preOpenQuestion(text, candidates, opened = []) {
  if (!candidates?.length) return null;
  const more = Array.isArray(opened) && opened.length > 0;
  const criteria = {};
  const options = new Map();
  for (const app of candidates) {
    let key = app.name;
    if (key === "none" || criteria[key] !== undefined) key = `${app.name}（${app.id}）`;
    const aka = app.names.filter((n) => n !== app.name).slice(0, 3);
    const also = aka.length ? `（也叫 ${aka.join("、")}）` : "";
    criteria[key] = more
      ? `用户点名要现在把「${app.name}」${also}也打开：说打开、启动、切到、换到它`
      : `用户要现在在这台电脑上打开或使用「${app.name}」这个应用${also}：说打开、启动、切到它，或者让助手在它里面、用它来做事`;
    options.set(key, app);
  }
  // options 里没有它：选了就是不开
  criteria[CLICK_OPTION] = "要点、选的是现在屏幕上看得到的一个按钮、菜单项、标签、列表里的一行，它的名字正好和应用一样，话里没让打开、切到哪个应用";
  criteria.none = more
    ? "不再打开别的：这些应用只是之后在里面做事、放东西、发过去、存进去才用到；或者说不要、别开；或者名字只是普通的词"
    : "现在不打开：在提问、讲经过、抱怨出了问题、说别打开；只是开关一个设置；要打开的是文件、链接、网页、网站；名字只是普通的词；或者不用应用的界面就能做（回答、写一段字、做个文件、查资料）";
  return {
    state: { task: "用户刚在电脑上的 AI 助手里发来 user_message。助手动手之前，宿主可以先在这台电脑上把一个应用打开，省得用户等。", user_message: String(text ?? "").slice(0, MAX_TEXT) },
    questions: { open: { type: "choice", instructions: more ? MORE_INSTRUCTIONS.replace("{opened}", opened.map((n) => `「${n}」`).join("、")) : INSTRUCTIONS, criteria } },
    options,
  };
}

// 比前面的字时不算的：空白、标点、引号括号（语音识别边说边改，常在「打开飞书找到」里补一个逗号、把句末的句号去掉）。
const LOOSE = /[\s。．.!！?？，,、；;：:…'"“”‘’「」『』（）()《》\-—~～]/gu;
const loose = (s) => String(s ?? "").normalize("NFKC").toLowerCase().replace(LOOSE, "");

/**
 * 说到一半问的那句（then）里点到的应用（app：`{ name, names }`），在最新听到的（now）里是不是还在、而且前面的字没被改掉：
 * then 从开头到这个应用名字（第一次出现的地方）为止的字，标点、空白不算，还是 now 的开头。
 * 决策模型回来时用户多半已经接着说了几个字，后面那截识别还会改（12-20：「找到云点」→「找到星岑书」→「找到星岑数字」，
 * 中间还补了个逗号）；只要「打开飞书」这几个字没变，选的飞书就还算数（以前要求整句都是最新那句的开头，一直改一直不开，
 * 5.5 秒认出的飞书拖到 8.3 秒才开）。
 */
export function keepsApp(now, then, app) {
  const s = String(then ?? "");
  let end = -1;
  for (const n of new Set([app?.name, ...(app?.names ?? [])])) {
    const re = nameRe(n);
    if (!re) continue;
    re.lastIndex = 0;
    const m = re.exec(s);
    if (m && (end < 0 || m.index + m[0].length < end)) end = m.index + m[0].length;
  }
  if (end < 0) return false;
  const stem = loose(s.slice(0, end));
  return stem !== "" && loose(now).startsWith(stem);
}

/** 决策模型的回答 → `{ app, confidence }`；选 none、不是给的选项、读不出时 app 是 null。 */
export function preOpenAnswer(result, options) {
  const { choice, confidence } = choiceOf(result?.answers?.open);
  return { app: (typeof choice === "string" && options?.get(choice)) || null, confidence };
}

/** 决策模型的回答 → 要开的应用；选 none、置信度不到 min、读不出都回 null。 */
export function pickPreOpen(result, options, min = PREOPEN_MIN) {
  const { app, confidence } = preOpenAnswer(result, options);
  return app && confidence >= min ? app : null;
}

/**
 * 装了的应用（字典）在后台列、缓存：get() 不等，拿现在有的（还没列好是 null），过期了就在后台重列。
 * @param list - `async () => [{ id, name, file }]`
 */
export function createAppIndex({ list, aliases = {}, ttlMs = APPS_TTL_MS, now = Date.now, log } = {}) {
  let index = null;
  let at = -Infinity;
  let pending = null;
  const refresh = () => {
    pending ??= Promise.resolve()
      .then(() => list())
      .then((apps) => {
        if (!Array.isArray(apps) || !apps.length) throw new Error("no apps listed");
        index = appIndex(apps, aliases);
        at = now();
      })
      .catch((error) => {
        // 列不出（osascript 出错、超时）：留着上一份，过一分钟再试，不是每条消息都去列。
        at = now() - ttlMs + RETRY_MS;
        try { log?.(`app list: ${error instanceof Error ? error.message : String(error)}`); } catch { /* 日志出错不影响 */ }
      })
      .finally(() => { pending = null; });
    return pending;
  };
  return {
    get() {
      if (now() - at > ttlMs) void refresh();
      return index;
    },
    refresh,
  };
}

/**
 * 这条消息能不能提前开应用（先看这个，再问决策模型）：太长的不开（MAX_TEXT）；不是用户自己的不开（own 是 false：IM、同事、
 * 别的 Bot 会话，宿主按来源认的）；没给 own 时正文里带 IM 转进来的标记（<dsh_im_…>）的不开（可能是群里别人说的，12-18 审查）。
 */
export function preOpenAllowed(text, own) {
  const s = String(text ?? "");
  // own：宿主按消息来源认的（index.js turnKind / openers.ownMessage，和关窗口、退出应用同一套）：不是用户自己的一律不开；
  // 没给时只能看正文里有没有 IM 转进来的标记。
  if (own === false) return false;
  return s.trim().length > 0 && s.length <= MAX_TEXT && !/<dsh_im_/.test(s);
}

/**
 * 消息一到调它（不用等）：有候选就问决策模型，选了应用、置信度够就 open(bundle id)。从不抛错。
 * @param decide - createDecider 的 ask（没 key、超时、出错回 null）
 * @param apps - createAppIndex 的结果
 * @param open - `(bundleId, note, { background }) => void`，note 是「名字，置信度 x」，打开的那一行日志用；
 *   background：在后台开，不调到前面（快捷输入框里用输入法的语音说着话：应用一到前面，输入框就没了键盘，后面的字写不进来，用户 12-21）
 * @param log - 选了应用但没开时记一行（只记应用、置信度和原因，不记用户的话）
 * @returns `(text, { still, before, after, answered, opened, skip, background }) => 打开的 bundle id 或 null`：
 *   background：交给 open，在后台开（不抢输入框的键盘）；
 *   opened（[{ id, name }]）：这句话里已经开了的，换成问「还要不要再开一个」（快捷输入连着说「打开 A，打开 B」）；
 *   skip(app)：选中的已经开过了，不再开（回它的 bundle id，不调 before / after）。
 *   answered(yes) 在问了决策模型之后调一次：yes 是问到了没有（没 key、超时、出错是没问到）；没候选、不问就不调。
 *   快捷输入说到一半时用它：没问到的同一句，下一段录音再问一次（12-18）。
 *   still(app) 是这条消息还算不算数（用户没又发一条、这一轮没结束、desktop 还没动手；app 是选中的应用 `{ id, name, names }`，
 *   快捷输入说到一半时拿它看最新听到的话里这个应用还在不在，keepsApp）：答案回来时、before 之后各看一次，
 *   晚到的答案不开（12-18 审查：用户改口「不对，用企业微信」，先问的「微信」后回来，两个都开了）；
 *   before(app) 在开之前（指针先出来、停一下），after(app, opened) 在开之后或决定不开之后（指针跟过去、收起来）。
 *   这两个出错不影响开不开。
 */
export function createPreOpener({ decide, apps, open, log, min = PREOPEN_MIN, timeoutMs = 1500 } = {}) {
  const note = (m) => { try { log?.(m); } catch { /* 日志出错不影响 */ } };
  const hook = async (f, ...args) => { try { await f?.(...args); } catch { /* 指针只是给人看的 */ } };
  return async (text, { still = () => true, before, after, answered, opened = [], skip, own, background = false, talk = false } = {}) => {
    try {
      await null; // 查字典也不占着收消息的那一下
      const s = String(text ?? "");
      if (!preOpenAllowed(s, own)) return null;
      const index = apps?.get?.();
      // opened：这句话里已经开了的（[{ id, name }]）：不再当候选，问「还要不要再开一个」
      const done = (Array.isArray(opened) ? opened : []).filter((a) => a?.id);
      const candidates = index ? candidatesIn(s, index).filter((a) => !done.some((o) => o.id === a.id)) : [];
      const q = index ? preOpenQuestion(s, candidates, done.map((a) => a.name ?? a.id)) : null;
      if (!q || typeof decide !== "function") return null;
      // talk：连续听的半句——同一次还问是不是对助手说的，判不出是就不开（lib/talk-gate.js withMine）
      const res = await Promise.resolve(decide(q.state, talk ? withMine(q, "user_message").questions : q.questions, undefined, { timeoutMs })).catch(() => null);
      await hook(answered, Boolean(res));
      const { app, confidence } = preOpenAnswer(res, q.options);
      if (!app) return null;
      const why = `${app.name}，置信度 ${Number.isFinite(confidence) ? confidence.toFixed(3) : "?"}`;
      if (talk && !mineAnswer(res)) {
        note(`pre-open 没开：${app.id}（听不出是对助手说的）`);
        return null;
      }
      if (!(confidence >= min)) {
        note(`pre-open 没开：${app.id}（${why} < ${min}）`);
        return null;
      }
      if (!still(app)) {
        note(`pre-open 没开：${app.id}（${why}；答案回来时这条消息已经不算数了）`);
        return null;
      }
      // 已经开过的（快捷输入说到一半开的）：不再开，不然会把后来开的挡到后面
      if (skip?.(app)) {
        note(`pre-open 不再开：${app.id}（${why}；已经开过了）`);
        return app.id;
      }
      await hook(before, app);
      if (!still(app)) {
        await hook(after, app, false);
        note(`pre-open 没开：${app.id}（${why}；要开时这条消息已经不算数了）`);
        return null;
      }
      open?.(app.id, why, { background: background === true });
      void hook(after, app, true);
      return app.id;
    } catch {
      return null;
    }
  };
}

/**
 * 说到的应用置信度到这个就算（没写 app 时兜底、每轮的应用状态用）：不开应用，只是认「这句话说的是它」，比提前打开（PREOPEN_MIN）松。
 */
export const MENTION_MIN = 0.9;
/**
 * 选了「点界面里的东西」到这个就算：43 句点界面的认出 38 句（0.9 只有 20），要打开、要用应用的 64 句一句没认错；
 * 认错了结果里也写着用的是哪个窗口、要应用怎么写。
 */
export const CLICK_MIN = 0.7;

/**
 * 这句话说到的已装应用（研究数据 12-20：模型常用 bash 查应用装没装、开没开，约占日常步时的一成，每次约 6 秒）。
 * 和提前打开同一问（候选查已装应用的字典，决策模型判断），问题一字不差：index.js 给 decide 套了一层缓存，提前打开问过的不再问。
 * 选 none、置信度不到 min、太长、IM 转进来的、没候选、没 key、出错都回 null。从不抛错。
 * @returns `{ app: { id, name, names }, confidence }` 或 null
 */
export async function mentionedApp(text, opts = {}) {
  const { app, confidence } = await saidAbout(text, opts);
  return app ? { app, confidence } : null;
}

/**
 * 同一问的完整答案：说到哪个应用（app），或者明确选了「点界面里的东西」（click：候选里那几个应用的 bundle id，名字正好和要点的一样）。
 * 都不是（none、置信度不够、没问成）时 app 是 null、click 是空的——「没认出来」和「要点界面」是两回事，不能并成一个。
 * @returns `{ app, confidence, click: [bundle id…] }`，从不抛错
 */
export async function saidAbout(text, { decide, apps, min = MENTION_MIN, timeoutMs = 1500, own } = {}) {
  const none = { app: null, confidence: 0, click: [] };
  try {
    const s = String(text ?? "");
    if (!preOpenAllowed(s, own) || typeof decide !== "function") return none;
    const index = apps?.get?.();
    const candidates = index ? candidatesIn(s, index) : [];
    const q = preOpenQuestion(s, candidates);
    if (!q) return none;
    const res = await Promise.resolve(decide(q.state, q.questions, undefined, { timeoutMs })).catch(() => null);
    const { choice, confidence } = choiceOf(res?.answers?.open);
    if (choice === CLICK_OPTION) return confidence >= CLICK_MIN ? { app: null, confidence, click: candidates.map((a) => a.id) } : none;
    if (!(confidence >= min)) return none;
    const app = (typeof choice === "string" && q.options.get(choice)) || null;
    return app ? { app, confidence, click: [] } : none;
  } catch {
    return none;
  }
}

/** Qiao 自己（开发版、预览版也算）。 */
export function selfApp(id, name = "") {
  return SELF_ID.test(String(id ?? "")) || SELF_NAME.test(String(name ?? ""));
}

/**
 * 在运行的应用和最前面的应用（osascript -l JavaScript 跑，约 0.05 秒）：只读 NSWorkspace，不发 Apple 事件、不要授权。
 * 只要普通应用（activationPolicy 0：有程序坞图标的），菜单栏小工具、后台进程不算。
 */
export const RUNNING_SCRIPT = `ObjC.import("AppKit");
function run() {
  const ws = $.NSWorkspace.sharedWorkspace;
  const list = ws.runningApplications;
  const running = [];
  for (let i = 0; i < list.count; i++) {
    const a = list.objectAtIndex(i);
    if (Number(a.activationPolicy) !== 0) continue;
    const id = a.bundleIdentifier;
    if (id && !id.isNil()) running.push(id.js);
  }
  const f = ws.frontmostApplication;
  const fid = f && !f.isNil() ? f.bundleIdentifier : null;
  const front = fid && !fid.isNil() ? { id: fid.js, name: f.localizedName.isNil() ? "" : f.localizedName.js } : null;
  return JSON.stringify({ running, front });
}`;

/** RUNNING_SCRIPT 的输出 → `{ running: [bundle id…], front: { id, name } | null }`；读不出回 null。 */
export function parseRunning(text) {
  try {
    const v = JSON.parse(String(text ?? "").trim());
    if (!v || !Array.isArray(v.running)) return null;
    const front = v.front && typeof v.front.id === "string" && v.front.id ? { id: v.front.id, name: typeof v.front.name === "string" ? v.front.name : "" } : null;
    return { running: v.running.filter((id) => typeof id === "string" && id), front };
  } catch {
    return null;
  }
}

/** 运行时上下文里列几个窗口、标题截到多少字。 */
export const CONTEXT_WINDOWS = 4;
const CONTEXT_TITLE = 40;

/**
 * 运行时上下文里的另一行：屏幕上从前到后的前几个窗口「应用名「标题」」（12-20 用户说「帮我玩这个……」没说应用，
 * 模型挨个应用去猜，5 步才找到开在浏览器标签页里的那个）。windows 是识字小程序 windows 的结果（从前到后）；
 * 去掉 Qiao 自己的（开发版、预览版的应用名带后缀）、没有应用名的；一个都没有回空字符串。只给这一轮的模型看，不写进日志。
 */
export function windowsContextLine(windows, max = CONTEXT_WINDOWS) {
  if (!Array.isArray(windows)) return "";
  const shown = windows
    .filter((w) => w && typeof w.owner === "string" && w.owner.trim() && !selfApp(w.bundleId, w.owner) && !/^qiao/i.test(w.owner.trim()))
    .slice(0, max)
    .map((w) => {
      const title = typeof w.title === "string" ? w.title.trim() : "";
      const clipped = [...title].length > CONTEXT_TITLE ? `${[...title].slice(0, CONTEXT_TITLE).join("")}…` : title;
      return `${w.owner.trim()}${clipped ? `「${clipped}」` : ""}`;
    });
  return shown.length ? `屏幕上的窗口（从前到后）：${shown.join("、")}。` : "";
}

/**
 * 每轮运行时上下文里的那一行：这句话说到的应用装没装、开没开，现在前台是哪个（前台是 Qiao 自己时不说）。
 * mention 是 mentionedApp 的结果；running 是 parseRunning 的结果（拿不到时只说装了）；opening：提前打开这会儿正在开它。
 * 没有说到的应用回空字符串（什么都不写）。
 */
export function appStatusLine(mention, running, { opening = false } = {}) {
  const app = mention?.app;
  if (!app?.id) return "";
  const name = app.name || app.id;
  const ids = running ? new Set(running.running.map((id) => id.toLowerCase())) : null;
  const front = running?.front && !selfApp(running.front.id, running.front.name) ? running.front : null;
  const atFront = front?.id.toLowerCase() === app.id.toLowerCase();
  const on = ids?.has(app.id.toLowerCase());
  const state = on ? (atFront ? "已装、在运行、在前台" : "已装、在运行") : opening ? "已装、正在打开" : ids ? "已装、没在运行" : "已装";
  const tail = front && !atFront && !(opening && !on) ? `；前台是「${front.name || front.id}」` : "";
  return `用户说到的应用「${name}」${state}${tail}。`;
}
