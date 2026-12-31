/**
 * goto（打开网址）的解析和「页面加载完」的判断（设计稿 knowledge-base 2026-12-21-qiao-cua-arch-optimize-design.md §2.3、
 * 2026-12-21-qiao-cua-p2-plan.md 第 2 步）。这里只有纯函数，还没接进执行（run.js 的 step 里没有 goto；commands.js 也不认它）：
 * 执行要用 fix/cua-poll-shallow 的浅读，等它合进去再接（计划第 3 步）。
 *
 * 判断规则（阶段 0 实测 + 阶段 2 离线原型，Safari / Chrome 各 10 个常见网站）：
 * - 「新页面到了」：最外层网页区域的网址是网页（http(s)），而且和动手之前那一次不一样了（p50 0.3–0.4 秒）。只说明换到新页面了
 *   （约在 DOMContentLoaded），不说明加载完。
 * - 到了以后以「目标出现」为准（后面那条带目标的指令自己等）；找不到目标时用「整树行数连续两次不变」兜底（p50 1.9–2.2 秒，
 *   比 load 晚 0.5–0.9 秒；Safari 10 个里 2 个比 load 早），兜底最多等 GOTO_CAP_MS。
 * - 兜底之后界面还会变（20 个站里 9 个；京东的登录弹层就在这段时间出来）：goto ✓ 不等于页面稳了。
 * - 按名字找目标（「搜索」）只在网页区域里找、名字精确对上：浏览器地址栏叫「地址和搜索栏」「智能搜索栏」，不在网页区域里。
 *   登录只按结构认（密码框、盖住大块视口的跨域网页区域），不看字、不看网址里的词：先找目标，目标不在登录的那一块里就照常用它。
 */
import { norm } from "./tree.js";

/** 兜底最多等多久（从「新页面到了」算）。 */
export const GOTO_CAP_MS = 8000;
/** 行数少于这么多的整树读不算（页面还是空壳）。 */
export const SETTLE_MIN_ROWS = 50;

/** `goto 新标签 网址` 的「新标签」（指令写法本身，不是猜意思）。 */
const NEW_TAB = /^(新标签|新标签页|newtab|new-tab)$/i;
/** 主机名只收公网域名：ASCII 字母数字和连字符，至少两段，最后一段是字母。 */
const PUBLIC_HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * 一行 goto：`goto 网址`、`goto 新标签 网址`。网址只认 http(s):// 开头的和裸域名（jd.com、www.smzdm.com/p/1），裸域名补 https://；
 * 别的写法（搜索词、file:、javascript:、带空格）不猜，回 `{ error }`。
 * 故意不认的：localhost、IP 地址（本机、内网服务、路由器管理页这类，宿主自己打开容易动到用户的设备；要开照旧用地址栏）、
 * 中文域名（很少见，转成 punycode 以后和看上去的字对不上，容易被仿冒的域名骗；照旧用地址栏）。
 * @returns `{ verb: "goto", url, newTab, raw }` 或 `{ error }`
 */
export function parseGoto(line) {
  const raw = String(line ?? "").trim();
  const m = /^goto\s+(.+)$/i.exec(raw);
  if (!m) return { error: "不是 goto 这一行" };
  let rest = m[1].trim();
  let newTab = false;
  const parts = rest.split(/\s+/);
  if (parts.length === 2 && NEW_TAB.test(parts[0])) {
    newTab = true;
    rest = parts[1];
  } else if (parts.length !== 1) return { error: `goto 后面只写一个网址（要新开标签写「goto 新标签 网址」）：${raw}` };
  const notUrl = { error: `「${rest}」不是网址：goto 只打开公网网址（http(s):// 开头或者 jd.com 这样的域名），不替你搜索；本机、内网地址、中文域名照旧用地址栏` };
  const schemed = /^[a-z][a-z0-9+.-]*:/i.test(rest);
  if (schemed && !/^https?:\/\//i.test(rest)) return notUrl;
  let u;
  try {
    u = new URL(schemed ? rest : `https://${rest}`);
  } catch {
    return notUrl;
  }
  // 中文域名在 URL 里已经转成 xn--：按写的原文看主机名里有没有非 ASCII 的字。
  const written = (schemed ? rest.replace(/^https?:\/\//i, "") : rest).split(/[/?#:]/)[0];
  if (/[^\x00-\x7f]/.test(written) || !PUBLIC_HOST.test(u.hostname) || u.username || u.password) return notUrl;
  return { verb: "goto", url: u.href, newTab, raw };
}

const originOf = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin : ""; } catch { return ""; } };
const isWeb = (u) => /^https?:\/\//i.test(String(u ?? ""));

/**
 * 浅读的树文字（getState maxElements 40 左右）→ 窗口标题、最外层网页区域的网址、Safari 的 IsPageLoaded。
 * 网页区域只认网址是 http(s) 的（开发者工具、扩展页、空白页都不是网页内容），好几个时取缩进最浅的（嵌在里面的是 iframe）。
 * 读不到的回空字符串 / null。
 */
export function lightOf(tree) {
  const text = String(tree ?? "");
  const lines = text.split("\n");
  const indent = (l) => /^\s*/.exec(l)[0].length;
  const win = lines.find((l) => /AXWindow\b/.test(l)) ?? "";
  const title = /AXWindow[^"]*"((?:[^"\\]|\\.)*)"/.exec(win)?.[1] ?? "";
  const loaded = /IsPageLoaded=(true|false)/.exec(text)?.[1] ?? null;
  const webs = lines.filter((l) => /AXWebArea/.test(l)).map((l) => ({ l, url: /url="([^"]*)"/.exec(l)?.[1] ?? "" })).filter((w) => isWeb(w.url));
  const top = webs.reduce((a, w) => (!a || indent(w.l) < indent(a.l) ? w : a), null);
  return { title, url: top?.url ?? "", loaded: loaded === null ? null : loaded === "true" };
}

/**
 * 新页面到了没有。`light` 是 lightOf 的结果；`before` 是动手之前那一次浅读（`{ url }`；新开的空白标签就是空的）。
 * 最外层网页区域的网址是网页、而且和 before 不一样才算（还停在旧页面上的不算：旧页面的网址、标题都是好好的）。
 * 跳到了别的站（必应跳 cn.bing.com、登录跳 passport）也算到了：要找的目标在不在、是不是登录页，后面按结构看。
 * 打开的就是现在这个网址（before.url 和目标一样）时网址不会变，这里一直回 false，交给兜底（settledAt 的上限）。
 */
export function pageArrived(light, before = null) {
  if (!light || !isWeb(light.url)) return false;
  return !(before?.url && String(before.url) === String(light.url));
}

/**
 * 兜底：「新页面到了」以后，整树行数连续两次一样（都不少于 SETTLE_MIN_ROWS）的那一刻；过了 GOTO_CAP_MS 就按上限算。
 * reads：按时间排的整树读 `{ t, rows }`（rows 是行数）。还没稳、也没到上限回 null（接着等）。
 * now：现在的时刻（判断到没到上限）；不给就用最后一次读的时刻。
 */
export function settledAt(reads, arrivedAt, { now = null, cap = GOTO_CAP_MS } = {}) {
  if (arrivedAt == null) return null;
  const after = (reads ?? []).filter((r) => r.t > arrivedAt && r.rows >= SETTLE_MIN_ROWS);
  for (let i = 1; i < after.length; i += 1) {
    if (after[i].t - arrivedAt > cap) return arrivedAt + cap;
    if (after[i].rows === after[i - 1].rows) return after[i].t;
  }
  const t = now ?? (reads ?? []).at(-1)?.t ?? arrivedAt;
  return t - arrivedAt >= cap ? arrivedAt + cap : null;
}

// ── 网页区域里的结构 ─────────────────────────────────────────────

const FIELD = /^AX(TextField|TextArea|SearchField|ComboBox)$/;
const secure = (r) => /SecureTextField/.test(r.role) || /SecureTextField/.test(r.subrole ?? "");
const validBox = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite);
/** 能往里打字的框（读到 valueWritable=false 的不算）。 */
const inputBox = (r) => FIELD.test(r.role) && r.writable !== false;
const clipBox = (a, b) => {
  if (!validBox(a)) return b;
  if (!validBox(b)) return a;
  const x = Math.max(a[0], b[0]), y = Math.max(a[1], b[1]);
  return [x, y, Math.min(a[0] + a[2], b[0] + b[2]) - x, Math.min(a[1] + a[3], b[1] + b[3]) - y];
};

/** 下标 i 的上级链（不含自己，从近到远）。 */
function ancestors(rows, i) {
  const out = [];
  for (let p = rows[i]?.parent, hops = 0; p >= 0 && rows[p] && hops < 200; p = rows[p].parent, hops += 1) out.push(p);
  return out;
}
/** i 在 a 的子树里（含 a 自己）。 */
const within = (rows, i, a) => i === a || ancestors(rows, i).includes(a);
/** i 往上最近的网页区域（不含自己），没有回 -1。 */
const webOf = (rows, i) => ancestors(rows, i).find((p) => /WebArea$/.test(rows[p].role)) ?? -1;

/**
 * 视口：最外层网页区域的框和它上面有框的（滚动区、窗口）交起来。Safari 的网页区域是整页高（5000 多点），要用滚动区截；
 * Chrome 的网页区域本身就是可见的那块。读不到框回 null。
 */
function viewportOf(rows, top) {
  let box = rows[top].bounds;
  for (const p of ancestors(rows, top)) if (validBox(rows[p].bounds)) box = clipBox(box, rows[p].bounds);
  return validBox(box) && box[2] > 1 && box[3] > 1 ? box : null;
}

/**
 * 登录的那几块（行的下标，它的子树就是这一块）：
 * - 嵌在页面里、和外层页面不同源的网页区域，两条都占才算弹层（京东新访客的登录弹层：跨域网页区域，里面没有密码框，只有验证码框）：
 *   里面有可写的输入框；盖住了视口中心（盖在页面上面，不是排在页面里）。只是跨域不算：页面里嵌的视频、地图、子域名的办公系统都是跨域的；
 * - 网页区域里的密码框所在的表单（AXLandmarkForm / AXForm）；没有表单的，往上到第一个还包着别的输入框（账号框）的那一层；
 *   都没有就是它所在的整个网页区域（整页登录）。
 * 不看字、不看网址里的词（项目规定不靠词表猜）；网址只用来比是不是同源。
 */
export function loginBlocks(parsed) {
  const rows = parsed?.rows ?? [];
  const blocks = [];
  rows.forEach((r, i) => {
    if (!/WebArea$/.test(r.role)) return;
    const outer = webOf(rows, i);
    if (outer < 0) return;
    let top = outer;
    for (let p = webOf(rows, top); p >= 0; p = webOf(rows, p)) top = p;
    const view = viewportOf(rows, top);
    const own = r.bounds;
    if (!view || !validBox(own) || own[2] <= 1 || own[3] <= 1) return;
    const o1 = originOf(r.url), o2 = originOf(rows[outer].url);
    if (!o1 || !o2 || o1 === o2) return;
    const cx = view[0] + view[2] / 2, cy = view[1] + view[3] / 2;
    const center = own[0] <= cx && cx <= own[0] + own[2] && own[1] <= cy && cy <= own[1] + own[3];
    if (center && rows.some((x, k) => k !== i && inputBox(x) && webOf(rows, k) === i)) blocks.push(i);
  });
  rows.forEach((r, i) => {
    if (!secure(r) || webOf(rows, i) < 0) return;
    const ups = ancestors(rows, i);
    const stop = ups.indexOf(webOf(rows, i));
    const inPage = ups.slice(0, stop);
    const form = inPage.find((p) => rows[p].role === "AXForm" || /^AX(LandmarkForm|Form)$/.test(rows[p].subrole ?? ""));
    const group = inPage.find((p) => rows.some((x, k) => k !== i && FIELD.test(x.role) && !secure(x) && within(rows, k, p)));
    blocks.push(form ?? group ?? webOf(rows, i));
  });
  return [...new Set(blocks)];
}

/** 页面上有没有登录的那一块（loginBlocks 不空）。 */
export function webLogin(parsed) {
  return loginBlocks(parsed).length > 0;
}

/**
 * goto 之后按名字找要填的框（`fill 搜索 = …`）：只在网页区域里找输入框（不含密码框），名字（或提示字、说明）和写的一模一样
 * （不分大小写、不管空白）才算；包含关系不算（「地址和搜索栏」不是「搜索」）。
 * 先找目标：找到的框不在登录的那一块（loginBlocks）里就照常回（门户页页头有登录框、页面里另有搜索框）；框在任何一块登录
 * 区域里（包括跨域弹层）都回 `{ login: true }`。页面上有弹层类的登录区域（跨域网页区域）时，找到的页面自己的框带上
 * `login: true` 一起回（`{ login: true, row }`）：接线时看到 login 先停下，不往弹层下面的框里打字。
 * 回：一个 `{ row }`、几个一样的 `{ rows }`（交给原来的「问决策模型是哪一个」）；找不到、或者找到的都在登录的那一块里时，
 * 页面上有登录的那一块回 `{ login: true }`（停下报告），没有回 `{}`。
 */
export function webTarget(parsed, name) {
  const rows = parsed?.rows ?? [];
  const blocks = loginBlocks(parsed);
  const want = norm(name).replace(/\s+/g, "");
  const same = (s) => Boolean(s) && norm(s).replace(/\s+/g, "") === want;
  const hits = !want ? [] : rows.map((_, i) => i).filter((i) => {
    const r = rows[i];
    return FIELD.test(r.role) && !secure(r) && webOf(rows, i) >= 0 && (same(r.name) || same(r.placeholder) || same(r.description));
  });
  const free = hits.filter((i) => !blocks.some((b) => within(rows, i, b)));
  // 页面上有弹层类的登录区域（跨域网页区域）：页面自己的框可能被它盖着，带上 login，接线时先停下，不往弹层下面打字。
  const popup = blocks.some((b) => /WebArea$/.test(rows[b].role) && webOf(rows, b) >= 0);
  const found = free.length === 1 ? { row: rows[free[0]] } : free.length ? { rows: free.map((i) => rows[i]) } : null;
  if (found) return popup ? { login: true, ...found } : found;
  return blocks.length ? { login: true } : {};
}
