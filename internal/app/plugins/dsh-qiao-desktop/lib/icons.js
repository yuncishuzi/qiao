/**
 * 按任务先把要用的东西找好（用户 12-17：真人第一次打开画板网站，知道要画画，就去找笔、颜色、粗细，一眼认出来；
 * 第一次用一个社交软件找人发消息，快捷键不灵就去找搜索在哪）。
 *
 * 网页工具栏的按钮常常没有名字：名字是图标字（\uf304 这种），悬停提示被网页的提示插件藏起来了。模型读控件树什么都
 * 看不出，整窗截图里一个按钮只有十几个像素，于是去下载网页源码、用命令行裁图（12-17 三轮画画每轮 20～60 秒）。
 *
 * 宿主按任务带着目标找：
 * - 任务套件（TASK_KITS）：用户的话对上哪一种，就找那一套。画画：笔（用户点名了「铅笔」就找铅笔）、颜色、粗细、橡皮、
 *   撤销、清空；发消息：搜索、写消息的框、发送。
 * - 先按名字找（界面上写着「搜索」「发送」的，不花钱）；颜色不问模型：截图里纯色的小块按像素叫出颜色
 *   （`色块：橙色 #FF8040`，写进控件树），用户要的颜色对上哪块就是哪块。
 * - 剩下的每样单独问决策模型「是哪一个」，带放大的图标那一片（切成两三段），全部并发。速写板实测（8 样 × 2 段 = 16 个请求）：
 *   一共 0.5～0.75 秒，对 6 样；≥0.5 才写出来，写出来的错 1 个（铅笔的图标一头带橡皮，「橡皮」也指了它）——
 *   所以两样指到同一个按钮时，排在前面的（更要紧的）留下，后面的不写。
 * - 看图找到的按「网站 + 要找的东西」记在本机（icons.json），下次打开直接用。
 * - 也按图标的样子记（设计稿 2026-12-18 §4.4 第 2 条，lib/icon-print.js）：决策模型认出的图标，把那一小块像素的指纹和名字
 *   按应用或网站记下。按钮换了位置、窗口大小变了、换了倍屏或深浅色，下次还认得，不用再问模型（每次 0.5～0.75 秒）；
 *   截图上编了 #i 号的无字图标也拿它对名字（lib/marks.js namedIcons）。
 *
 * 纯函数和存储；截图、裁图、问模型由 run.js 做。
 */
import { iconLike } from "./zoom.js";
import { AMBIG_GAP, iconPrint, NAME_MAX, printDistance, SAME_MAX } from "./icon-print.js";

/** 一页最多给多少个小按钮看颜色（取色很便宜，只防极端的页面）。 */
export const ICONS_MAX = 400;
/** 记下的颜色多久以后重看一次（调色板翻页、换了一套颜色时，同一位置的颜色会变）。 */
export const LOOKS_TTL_MS = 60_000;
/** 比这大的不当图标（画布、图片）。 */
const ICON_MAX_SIDE = 120;

const glyph = (name) => /^[-\s]+$/u.test(name ?? "") && /\S/.test(name ?? "");

/** 一个按钮在这个窗口里的位置键（颜色按它记：几个色块可能共用一个图标字）。 */
export function placeKey(row, win) {
  const b = row.bounds;
  if (!b || !win) return null;
  return `p:${Math.round((b[0] - win.x) / 2)},${Math.round((b[1] - win.y) / 2)},${Math.round(b[2] / 2)},${Math.round(b[3] / 2)}`;
}

/** 一个图标在这个窗口里的键：图标字按字（跨会话也认得），其余按在窗口里的位置（只在这一次会话里用）。 */
export function iconKey(row, win) {
  if (glyph(row.name)) return `g:${row.name.trim()}`;
  const b = row.bounds;
  if (!b || !win) return null;
  return `p:${Math.round((b[0] - win.x) / 2)},${Math.round((b[1] - win.y) / 2)},${Math.round(b[2] / 2)},${Math.round(b[3] / 2)}`;
}

/** 要认的：只有图标、没名字的小按钮，整个在窗口里。 */
export function iconTodo(rows, win) {
  return rows.filter((r) => r.id !== null && iconLike(r) && r.bounds && r.bounds[2] > 4 && r.bounds[3] > 4
    && r.bounds[2] <= ICON_MAX_SIDE && r.bounds[3] <= ICON_MAX_SIDE
    && r.bounds[0] >= win.x && r.bounds[1] >= win.y && r.bounds[0] + r.bounds[2] <= win.x + win.width && r.bounds[1] + r.bounds[3] <= win.y + win.height);
}

/**
 * 一块是不是纯色（调色板的色块）：取中间六成，每个通道的标准差都很小就是。
 * @param raw - `{ data, width, height, channels }`（截图像素）。
 * @param box - 截图像素里的 `[x, y, w, h]`。
 * @returns `{ r, g, b }` 或 null。
 */
export function flatColor(raw, box) {
  const [bx, by, bw, bh] = box;
  const x0 = Math.max(0, Math.round(bx + bw * 0.2)), x1 = Math.min(raw.width, Math.round(bx + bw * 0.8));
  const y0 = Math.max(0, Math.round(by + bh * 0.2)), y1 = Math.min(raw.height, Math.round(by + bh * 0.8));
  if (x1 - x0 < 2 || y1 - y0 < 2) return null;
  const sum = [0, 0, 0], sq = [0, 0, 0];
  let n = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * raw.width + x) * raw.channels;
      for (let c = 0; c < 3; c += 1) { const v = raw.data[i + c]; sum[c] += v; sq[c] += v * v; }
      n += 1;
    }
  }
  const mean = sum.map((s) => s / n);
  const sd = sq.map((s, c) => Math.sqrt(Math.max(0, s / n - mean[c] * mean[c])));
  if (sd.some((d) => d > 10)) return null;
  return { r: Math.round(mean[0]), g: Math.round(mean[1]), b: Math.round(mean[2]) };
}

/**
 * 色块：中间是纯色，而且和外面一圈（按钮外 3 像素）不是同一个颜色——没勾的勾选框、空白按钮中间也是一片纯色，
 * 但和背景一样（12-17 审查）。
 */
export function swatchColor(raw, box) {
  const inner = flatColor(raw, box);
  if (!inner) return null;
  const [bx, by, bw, bh] = box;
  const pad = 3;
  const x0 = Math.round(bx - pad), x1 = Math.round(bx + bw + pad), y0 = Math.round(by - pad), y1 = Math.round(by + bh + pad);
  const sum = [0, 0, 0];
  let n = 0;
  const take = (x, y) => {
    if (x < 0 || y < 0 || x >= raw.width || y >= raw.height) return;
    const i = (y * raw.width + x) * raw.channels;
    for (let c = 0; c < 3; c += 1) sum[c] += raw.data[i + c];
    n += 1;
  };
  for (let x = x0; x <= x1; x += 1) { take(x, y0); take(x, y1); }
  for (let y = y0 + 1; y < y1; y += 1) { take(x0, y); take(x1, y); }
  if (!n) return inner;
  const ring = sum.map((s) => s / n);
  const dist = Math.hypot(ring[0] - inner.r, ring[1] - inner.g, ring[2] - inner.b);
  return dist < 18 ? null : inner;
}

/** RGB → 中文颜色名。 */
export function colorName({ r, g, b }) {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (l < 0.12) return "黑色";
  if (l > 0.93 && s < 0.5) return "白色";
  if (s < 0.15) return "灰色";
  let h = 0;
  if (d) h = max === R ? 60 * (((G - B) / d) % 6) : max === G ? 60 * ((B - R) / d + 2) : 60 * ((R - G) / d + 4);
  if (h < 0) h += 360;
  if (h >= 15 && h < 45 && l < 0.4) return "棕色";
  if (h < 12 || h >= 345) return l > 0.75 ? "粉色" : "红色";
  if (h < 42) return "橙色";
  if (h < 68) return "黄色";
  if (h < 165) return "绿色";
  if (h < 195) return "青色";
  if (h < 255) return "蓝色";
  if (h < 290) return "紫色";
  return "粉色";
}

/**
 * 名字本身就是颜色值的色块（12-17 无边记：颜色面板里的按钮叫「rgb 1 0.576372 0 1」，模型读不懂，按不中想要的颜色）：
 * 叫出颜色，写进 row.looks，和看图叫出的色块一样（find 橙色 能对上）。
 */
export function namedSwatches(rows) {
  for (const r of rows) {
    if (r.looks || typeof r.name !== "string") continue;
    const c = colorOfName(r.name.trim());
    if (c) r.looks = `色块：${colorName(c)} ${hex(c)}`;
  }
}

function colorOfName(name) {
  const m = /^(?:s?rgba?|RGBA?)[\s(]+([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,]+[\d.]+)?\)?$/.exec(name);
  if (m) {
    const v = m.slice(1, 4).map(Number);
    if (v.some((x) => !Number.isFinite(x))) return null;
    const unit = v.every((x) => x <= 1);
    const [r, g, b] = v.map((x) => Math.max(0, Math.min(255, Math.round(unit ? x * 255 : x))));
    return { r, g, b };
  }
  const h = /^#([0-9a-f]{6})$/i.exec(name);
  if (h) return { r: parseInt(h[1].slice(0, 2), 16), g: parseInt(h[1].slice(2, 4), 16), b: parseInt(h[1].slice(4, 6), 16) };
  return null;
}

export const hex = ({ r, g, b }) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;

const COLORS = ["红", "橙", "黄", "绿", "青", "蓝", "紫", "粉", "棕", "黑", "白", "灰"];
const TOOL_WORDS = /铅笔|钢笔|毛笔|马克笔|蜡笔|彩笔|画笔|刷子|喷枪|喷漆|荧光笔|水彩笔|签字笔/;

/** 用户让画画（不是「画面」「动画」「漫画」这类）。 */
export function drawingAsked(asked) {
  // 名词里的「画」先去掉（「画一幅油画」去掉「油画」还剩「画一幅」）。
  // 「笔画」只在说字的笔画时去掉（「用铅笔画一只猫」是画画，12-17 审查）。
  const said = String(asked ?? "")
    .replace(/(?<![铅钢毛蜡彩克光签字水])笔画(?=数|顺序|是|多少|怎么|有几)|的笔画/g, "")
    .replace(/画板|画布|动画|画像|漫画|插画|画中画|图画|画面|画质|画家|画廊|画册|画展|画风|画报|壁画|字画|名画|油画|国画|版画|画作|画幅|画框|画外音/g, "");
  return /画|涂鸦|素描|绘制|绘画|手绘|\b(draw|sketch|paint)\b/i.test(said);
}

/**
 * 用户让找人发消息（微信、飞书、网页聊天……）。「告诉我」「发给我」「跟我说说」是让 Agent 回话，不算
 * （12-17 审查：「告诉我，这个页面的价格是多少」「做好发给我」都误判成了发消息）。
 */
export function messageAsked(asked) {
  const said = String(asked ?? "");
  // 收件人是「我/你」本人（「做好发给我看看」「跟我讲讲」「告诉我结果」）不算；「我妈」「我同事」这类是别人，算（12-17 审查）。
  const someone = "(?:[我你](?:妈|爸|老婆|老公|媳妇|对象|爱人|同事|朋友|领导|老板|们|家|哥|姐|弟|妹|儿子|女儿|老师|同学|客户)|(?![我你]|自己))";
  return new RegExp(`发(一?条|个)?(消息|信息|私信|微信|短信)(?!给[我你](?!妈|爸|老婆|老公|同事|朋友|们))|发给${someone}|私信|跟${someone}.{0,12}说|告诉${someone}.{0,12}[：:，,]|回复.{0,12}消息|聊天框|\\bsend\\b.{0,20}\\bmessage\\b|\\bDM\\b`, "i").test(said);
}

/**
 * 画画要用到的东西。颜色单列（按像素找）。
 * names：界面上可能直接写着的名字（先按名字找，对上就不问模型）；fill：按「填值」找（标签「宽度」对到旁边的滑块）。
 * 排在前面的更要紧：两样指到同一个按钮时前面的留下。
 */
export function drawNeeds(asked) {
  const said = String(asked ?? "");
  const pen = TOOL_WORDS.exec(said)?.[0];
  const named = pen && pen !== "画笔";
  const tools = [
    { key: "pen", label: named ? pen : "笔", want: named ? pen : "画画用的笔（任意一支画笔）", names: named ? [pen] : ["画笔", "铅笔", "Pencil", "Brush", "Pen"] },
    { key: "size", label: "粗细", want: "调笔的粗细（宽度、大小）", names: ["粗细", "宽度", "笔触大小", "大小", "Size", "Width"], fill: true },
    { key: "eraser", label: "橡皮", want: "橡皮", names: ["橡皮", "橡皮擦", "Eraser"] },
    { key: "undo", label: "撤销", want: "撤销", names: ["撤销", "Undo"] },
    { key: "clear", label: "清空", want: "清空画布（全部擦掉）", names: ["清空画布", "清空画板", "清空", "Clear"] },
  ];
  const colors = [];
  for (const m of said.matchAll(/([红橙黄绿青蓝紫粉棕黑白灰])色/g)) if (!colors.includes(`${m[1]}色`)) colors.push(`${m[1]}色`);
  for (const c of COLORS) if (!colors.includes(`${c}色`) && new RegExp(`用${c}(?!色)`).test(said)) colors.push(`${c}色`);
  return { tools, colors };
}

/** 发消息要用到的东西。 */
export function messageNeeds() {
  return {
    tools: [
      { key: "search", label: "搜索", want: "搜索（找人、找聊天）", names: ["搜索", "Search", "查找"], fill: true },
      { key: "input", label: "写消息的框", want: "写消息的输入框", names: ["输入消息", "发消息", "写消息", "Message", "Type a message"], fill: true },
      { key: "send", label: "发送", want: "发送消息的按钮", names: ["发送", "Send"] },
    ],
    colors: [],
  };
}

/**
 * 任务套件：用户的话对上哪一套（画画在前：「画好发给他」是画画）。
 * when：什么时候找。画画在 canvas 时（选好画布，页面已经是画板）；发消息在看整个窗口时（observe）。
 */
export const TASK_KITS = [
  { kind: "draw", title: "画画", when: "canvas", match: drawingAsked, needs: drawNeeds },
  { kind: "message", title: "发消息", when: "observe", match: messageAsked, needs: messageNeeds },
];

export function taskKit(asked) {
  const kit = TASK_KITS.find((k) => k.match(asked));
  return kit ? { ...kit, ...kit.needs(asked) } : null;
}

/**
 * 图标样子的记忆按什么分（printSite）：网页按主机名；不是网页按 `app:应用名`。是网页、却读不到带主机名的网址
 * （没有 url、file:// 这种主机名空的、解析不了）回 null：不记、不认，免得所有网站共用浏览器那一份。
 */
export function printSite(parsed, app) {
  const web = (parsed?.rows ?? []).find((r) => /WebArea/.test(r.role ?? ""));
  if (web) {
    try {
      return new URL(web.url).host || null;
    } catch {
      return null;
    }
  }
  return app ? `app:${app}` : null;
}

/** 网站（网页的主机名）或应用：记忆按它分。 */
export function siteOf(parsed, app) {
  const url = parsed.rows.find((r) => /WebArea/.test(r.role) && r.url)?.url;
  if (url) {
    try {
      return new URL(url).host || app;
    } catch {
      // 不是网址
    }
  }
  return app ? `app:${app}` : null;
}

/** 每个网站、应用最多记多少个图标的样子（按最近用到的留）。 */
export const PRINTS_PER_SITE = 150;
/** 所有网站加起来最多记多少个（一条约 250 字节）。 */
export const PRINTS_MAX = 3000;
/** 同一个名字，离已记的每一条都超过这么远才另记一条（换了倍屏、主题、选中时的样子）；近的只更新时间。 */
const VARIANT_MIN = 0.12;
/** 两个位置（窗口里的点框）算不算同一处：中心差不到半个按钮。 */
const samePlace = (a, b) => Array.isArray(a) && Array.isArray(b)
  && Math.hypot(a[0] + a[2] / 2 - b[0] - b[2] / 2, a[1] + a[3] / 2 - b[1] - b[3] / 2) <= Math.max(a[2], a[3], b[2], b[3]) / 2;
/** 谁认的名字才记：决策模型、用户。猜的（按位置推的、按名字对的）不记。 */
const TRUSTED = new Set(["model", "user"]);
/** 文件格式版本：1 只有 sites；2 加了 prints。比这新的不认、不写（别把新版本的记忆写坏）。 */
export const ICONS_FILE_VERSION = 2;

/** 截图像素的一片（deps.pixels 回的 `{ data, width, height, channels, left, top }`）上，窗口里的点框 → 指纹。 */
export function printAt(raw, box, ppp, padPt = 2) {
  if (!raw || !Array.isArray(box) || !(ppp > 0)) return null;
  return iconPrint(raw, [box[0] * ppp - (raw.left ?? 0), box[1] * ppp - (raw.top ?? 0), box[2] * ppp, box[3] * ppp], { pad: padPt * ppp });
}

/** 盖住这些框（窗口里的点）的一片，四周多留 8 点，夹在窗口里；没有框回 null。 */
export function areaOf(boxes, win) {
  const bs = boxes.filter((b) => Array.isArray(b) && b[2] > 0 && b[3] > 0);
  if (!bs.length || !win) return null;
  const x = Math.max(0, Math.min(...bs.map((b) => b[0])) - 8);
  const y = Math.max(0, Math.min(...bs.map((b) => b[1])) - 8);
  const w = Math.min(win.width, Math.max(...bs.map((b) => b[0] + b[2])) + 8) - x;
  const h = Math.min(win.height, Math.max(...bs.map((b) => b[1] + b[3])) + 8) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** 控件（屏幕上的 bounds）→ 窗口里的点框。 */
export const rowBox = (row, win) => [row.bounds[0] - win.x, row.bounds[1] - win.y, row.bounds[2], row.bounds[3]];

/**
 * 任务套件里还没找到的几样，按图标的样子从记忆里认（不问模型）。比给 #i 起名还严：
 * - 这一页上离这个名字记下的样子最近的那个按钮要在 NAME_MAX 以内，而且记忆里没有别的名字也像它（recallIcon 不说分不清）；
 * - 这一页上还有别的按钮也在 SAME_MAX 以内像这个名字（成对的图标、同一个图标出现两次）就不用，问模型。
 * 认出的不算「用到」（不刷新时间）：模型真点了才刷新（store.confirmIcon）。
 * @param store - createIconStore 回的。
 * @param seen - `[{ row, print }]`：这一页没名字的小按钮和它们的指纹。
 * @param tools - 还没找到的几样（`{ key, label }`，按 label 记、按 label 认）。
 * @param taken - 已经被别的一样占了的控件（同一个按钮不给两样）。
 * @returns `Map(key → { row, d, print })`；`ambiguous`：分不清的几样的 label，给调用的地方写进日志。
 */
export function recallTools(store, site, seen, tools, taken = new Set()) {
  const out = new Map();
  out.ambiguous = [];
  if (!store?.recallIcon || !store.distanceTo || !site || !seen?.length) return out;
  for (const t of tools) {
    const near = seen.filter((s) => s.print && !taken.has(s.row)).map((s) => ({ ...s, d: store.distanceTo(site, s.print, t.label) }))
      .filter((s) => s.d <= SAME_MAX).sort((a, b) => a.d - b.d);
    if (!near.length) continue;
    const best = near[0];
    const hit = store.recallIcon(site, best.print);
    if (near.length > 1 || best.d > NAME_MAX || hit?.name !== t.label) { out.ambiguous.push(t.label); continue; }
    taken.add(best.row);
    out.set(t.key, { row: best.row, d: best.d, print: best.print });
  }
  return out;
}

/**
 * 找到的工具记在本机，不存截图、不存页面内容：
 * - sites：「要找的东西 → 控件的图标字或名字」（版本 1 就有，照旧用，按样子没认出时的后备）。
 * - prints：图标的样子 → 名字，按网站或应用分（`app:应用名` 或网页主机名，siteOf）。
 *   每条 `{ print, name, box: 上次在窗口里的位置（点，只做提示）, at, hits, by: "model" | "user" }`。
 * 文件：`{ version: 2, sites: { 网站: { "need:笔": { value: "g:\uf304", conf, at } } }, prints: { 网站: [ … ] } }`。
 * 版本 1 的文件照读（prints 为空），下次写成版本 2。上限：sites 网站 300 个、每个 400 条；prints 每个网站 PRINTS_PER_SITE、
 * 一共 PRINTS_MAX，最近没用到的先丢。
 */
export function createIconStore({ file, fs, now = () => Date.now() }) {
  let sites = null;
  let prints = null;
  let reading = null;
  let readonly = false;
  let writing = Promise.resolve();
  let timer = null;
  const load = () => {
    reading ??= (async () => {
      try {
        const data = JSON.parse(await fs.readFile(file, "utf8"));
        const version = Number(data?.version ?? 1);
        if (!(version <= ICONS_FILE_VERSION)) throw Object.assign(new Error("newer icons.json"), { code: "NEWER" });
        // 键是主机名、应用名：用没有原型的对象（主机名叫 constructor 时不出错）。
        sites = Object.create(null);
        if (data && typeof data.sites === "object" && data.sites) {
          for (const [site, kept] of Object.entries(data.sites)) if (kept && typeof kept === "object") sites[site] = Object.assign(Object.create(null), kept);
        }
        prints = Object.create(null);
        if (data && typeof data.prints === "object" && data.prints) {
          for (const [site, list] of Object.entries(data.prints)) {
            const ok = Array.isArray(list) ? list.filter((e) => e && typeof e.print === "string" && typeof e.name === "string" && e.name) : [];
            if (ok.length) prints[site] = ok.map((e) => ({ ...e, at: Number(e.at) || 0, hits: Number(e.hits) || 0 }));
          }
        }
      } catch (error) {
        if (error?.code !== "ENOENT") readonly = true;
        sites = Object.create(null);
        prints = Object.create(null);
      }
      return sites;
    })();
    return reading;
  };
  const save = () => {
    if (readonly) return writing;
    writing = writing.then(async () => {
      const dir = file.replace(/[\\/][^\\/]+$/, "");
      await fs.mkdir(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify({ version: ICONS_FILE_VERSION, sites, prints }, null, 1));
      await fs.rename(tmp, file);
    }).catch(() => {});
    return writing;
  };
  // 一次认一排：攒一下再写。
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { save(); }, 300);
    timer.unref?.();
  };
  const trim = (site) => {
    const list = prints[site];
    if (list.length > PRINTS_PER_SITE) {
      list.sort((a, b) => b.at - a.at);
      list.length = PRINTS_PER_SITE;
    }
    let total = 0;
    for (const l of Object.values(prints)) total += l.length;
    if (total <= PRINTS_MAX) return;
    const all = [];
    for (const [s, l] of Object.entries(prints)) for (const e of l) all.push([e.at, s, e]);
    all.sort((a, b) => a[0] - b[0]);
    const gone = new Set(all.slice(0, total - PRINTS_MAX).map((x) => x[2]));
    for (const [s, l] of Object.entries(prints)) {
      const keep = l.filter((e) => !gone.has(e));
      if (keep.length) prints[s] = keep;
      else delete prints[s];
    }
  };
  return {
    load,
    /** 同步：load() 之前回 undefined。 */
    get(site, key) {
      return sites?.[site]?.[key];
    },
    async put(site, key, value, conf) {
      await load();
      const icons = (sites[site] ??= Object.create(null));
      icons[key] = { value, conf: Math.round(conf * 100) / 100, at: now() };
      const keys = Object.keys(icons);
      if (keys.length > 400) for (const k of keys.sort((a, b) => icons[a].at - icons[b].at).slice(0, keys.length - 400)) delete icons[k];
      const names = Object.keys(sites);
      if (names.length > 300) {
        const last = (s) => Math.max(0, ...Object.values(sites[s]).map((v) => v.at ?? 0));
        for (const s of names.sort((a, b) => last(a) - last(b)).slice(0, names.length - 300)) delete sites[s];
      }
      later();
    },
    /**
     * 记下一个图标的样子叫什么。只记 by 是 "model"（决策模型认的）或 "user"（用户说的）；别的回 false 不记。
     * 同名字有很像的（VARIANT_MIN 以内）只更新时间、位置、次数。这次的名字顶掉同一个位置上（上次的位置和这次的差不到半个按钮）
     * 也像它的别的名字（以这次模型、用户说的为准）；只按样子不删：锁 / 解锁只差 0.07，按样子删会删掉对的那条。
     * @param box - 这次在窗口里的位置（点），只做提示。
     */
    async learnIcon(site, print, name, { box = null, by } = {}) {
      if (!site || typeof print !== "string" || !print || typeof name !== "string" || !name.trim() || !TRUSTED.has(by)) return false;
      await load();
      const at = now();
      let list = (prints[site] ??= []);
      if (Array.isArray(box)) list = prints[site] = list.filter((e) => e.name === name || !samePlace(e.box, box) || printDistance(e.print, print) > SAME_MAX);
      let near = null;
      let nearD = Infinity;
      for (const e of list) {
        if (e.name !== name) continue;
        const d = printDistance(e.print, print);
        if (d < nearD) [near, nearD] = [e, d];
      }
      const where = Array.isArray(box) ? box.map((v) => Math.round(v)) : null;
      if (near && nearD <= VARIANT_MIN) {
        near.at = at;
        near.hits = (near.hits ?? 0) + 1;
        if (where) near.box = where;
        if (by === "user") near.by = "user";
      } else {
        list.push({ print, name, box: where, at, hits: 1, by });
      }
      trim(site);
      later();
      return true;
    },
    /**
     * 把这个名字下像这个样子的条目删掉（模型这次看图说这个按钮是别的：以模型这次的为准）。回删了几条。
     */
    forgetIcon(site, print, name) {
      const list = prints?.[site];
      if (!list?.length || typeof print !== "string") return 0;
      const keep = list.filter((e) => e.name !== name || printDistance(e.print, print) > SAME_MAX);
      const gone = list.length - keep.length;
      if (gone) {
        if (keep.length) prints[site] = keep;
        else delete prints[site];
        later();
      }
      return gone;
    },
    /** 真点了按样子认出的那个按钮：刷新最像的那条（时间、次数），最近用到的不被丢。 */
    confirmIcon(site, print, name) {
      const list = prints?.[site];
      if (!list?.length) return false;
      let best = null, bestD = Infinity;
      for (const e of list) {
        if (e.name !== name) continue;
        const d = printDistance(e.print, print);
        if (d < bestD) [best, bestD] = [e, d];
      }
      if (!best || bestD > SAME_MAX) return false;
      best.at = now();
      best.hits = (best.hits ?? 0) + 1;
      later();
      return true;
    },
    /** 这个样子离这个名字记下的最近一条多远（没记过回 1）。 */
    distanceTo(site, print, name) {
      let d = 1;
      for (const e of prints?.[site] ?? []) if (e.name === name) d = Math.min(d, printDistance(e.print, print));
      return d;
    },
    /**
     * 按样子认名字（同步，load() 之前回 null）。
     * @returns `{ name, d, box }`（box 是上次的位置）；两种名字都像、分不出（次近的只差不到 AMBIG_GAP）回 `{ ambiguous: [名字…] }`；
     *   记下的两条不同名字的本身就很像时也算分不清；都不像回 null。不刷新时间（认错了的要能被丢掉）：真点了才 confirmIcon。
     */
    recallIcon(site, print) {
      const list = prints?.[site];
      if (!list?.length || typeof print !== "string") return null;
      const best = new Map();
      for (const e of list) {
        const d = printDistance(e.print, print);
        if (d <= SAME_MAX && d < (best.get(e.name)?.d ?? Infinity)) best.set(e.name, { d, e });
      }
      const c = [...best.values()].sort((a, b) => a.d - b.d);
      if (!c.length) return null;
      // 分不清：两种名字都在门槛里，而且离得差不多、或者记下的这两条本身就很像（同一个样子记过两种名字）。
      if (c.length > 1 && (c[1].d - c[0].d < AMBIG_GAP || printDistance(c[0].e.print, c[1].e.print) <= SAME_MAX)) return { ambiguous: c.map((x) => x.e.name) };
      const { d, e } = c[0];
      return { name: e.name, d: Math.round(d * 1000) / 1000, box: e.box ?? null };
    },
    /** 这个网站记了几个图标的样子（看日志、测试用）。 */
    printCount: (site) => prints?.[site]?.length ?? 0,
    flush: () => { clearTimeout(timer); return save(); },
  };
}
