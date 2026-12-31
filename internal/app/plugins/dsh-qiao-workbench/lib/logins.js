/**
 * 网站登录检查（自媒体分发的账号：用户自己在右栏浏览器里登录，点「登好了」/「检查登录状态」时不经过 Bot 判断登没登上）。
 *
 * 规则写在 workbench.json 的 logins 里（页面只能说检查哪一个，规则不能从页面来）：
 *   "logins": {
 *     "douyin": {
 *       "check": "https://creator.douyin.com/creator-micro/content/upload",  // 要登录才能看的页面
 *       "hosts": ["creator.douyin.com"],          // 登着时停在这些网站上（子域名也算）
 *       "loggedOutUrl": ["/login"],               // 网址里有这些：没登录（跳到了登录页）
 *       "loggedOutText": ["扫码登录"]              // 页面上有这些字：没登录（网址不变、页面换成登录框的平台）
 *     }
 *   }
 * 检查：用账号的 profile 在 Bot 的浏览器页面里打开 check（和 Bot 打开网页同一个接口，Bot 正在用浏览器就排队等），
 * 按规则判断。**页面的文字不回给工作台页面**（不用信任的页面不能借它读 Bot 浏览器里的网站），只回登没登着和一句原因。
 *
 * 只用 Node 标准库。
 */
const NAME = /^[a-z][a-z0-9_-]{0,39}$/;
const HOST = /^[a-z0-9.-]+\.[a-z]{2,}$/;
const MAX_SITES = 20;

const strings = (v, max, each) => Array.isArray(v) && v.length <= max && v.every((x) => typeof x === "string" && x.length > 0 && x.length <= each);

/** 读清单里的 logins：{ logins, problems }。 */
export function parseLogins(raw) {
  if (raw === undefined) return { logins: {}, problems: [] };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { logins: {}, problems: ["logins 要是一个对象"] };
  const problems = [];
  const logins = {};
  const names = Object.keys(raw);
  if (names.length > MAX_SITES) problems.push(`logins 最多 ${MAX_SITES} 个`);
  for (const name of names.slice(0, MAX_SITES)) {
    const site = raw[name];
    const bad = (msg) => problems.push(`logins.${name}：${msg}`);
    if (!NAME.test(name)) {
      bad("名字要是小写字母开头的字母、数字、_ 和 -");
      continue;
    }
    let check;
    try {
      check = new URL(String(site?.check));
    } catch {
      bad("check 要是一个网址");
      continue;
    }
    if (check.protocol !== "https:") bad("check 要是 https 网址");
    if (!strings(site.hosts, 8, 100) || site.hosts.some((h) => !HOST.test(h))) bad("hosts 要是域名数组");
    if (site.loggedOutUrl !== undefined && !strings(site.loggedOutUrl, 10, 100)) bad("loggedOutUrl 要是字符串数组");
    if (site.loggedOutText !== undefined && !strings(site.loggedOutText, 10, 40)) bad("loggedOutText 要是字符串数组");
    if (problems.some((p) => p.startsWith(`logins.${name}：`))) continue;
    logins[name] = { check: check.href, hosts: site.hosts.map((h) => h.toLowerCase()), loggedOutUrl: site.loggedOutUrl ?? [], loggedOutText: site.loggedOutText ?? [] };
  }
  return { logins, problems };
}

const hostIn = (host, hosts) => hosts.some((h) => host === h || host.endsWith(`.${h}`));

/** 按规则判断打开后的页面：{ loggedIn, reason }。 */
export function judge(site, page) {
  let url;
  try {
    url = new URL(String(page?.url ?? ""));
  } catch {
    return { loggedIn: false, reason: "页面没打开" };
  }
  if (!hostIn(url.hostname.toLowerCase(), site.hosts)) return { loggedIn: false, reason: `跳到了 ${url.hostname}，还没登录` };
  const href = url.href;
  if (site.loggedOutUrl.some((part) => href.includes(part))) return { loggedIn: false, reason: "还停在登录页" };
  const text = String(page?.text ?? "");
  const word = site.loggedOutText.find((w) => text.includes(w));
  if (word !== undefined) return { loggedIn: false, reason: `页面上还是登录框（「${word}」）` };
  return { loggedIn: true, reason: null };
}

/**
 * 用 profile 在页面 page（Bot 是 "bot:<id>"，Agent 模式是会话 id）打开 site.check，判断登没登上。
 * @param opts.api / opts.token - 外壳的浏览器接口（QIAO_BROWSER_API / QIAO_BROWSER_TOKEN）。
 * @param opts.session - 发起的「会话」名（排队时报给别人看；合 [A-Za-z0-9:_.-]）。
 */
export async function checkLogin({ api, token, fetch = globalThis.fetch, page, session, site, profile, timeoutMs = 60_000 }) {
  if (!api || !token) throw Object.assign(new Error("这台电脑上的 Qiao 没有侧栏浏览器接口"), { status: 501 });
  const body = { session, ...(page !== session ? { key: page } : {}), op: "open", args: { url: site.check, profile, maxChars: 4000 } };
  let res;
  try {
    res = await fetch(api, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw Object.assign(new Error("浏览器没有回应（Bot 可能正在用浏览器），稍后再试"), { status: 503 });
  }
  let out;
  try {
    out = await res.json();
  } catch {
    throw Object.assign(new Error(`浏览器没有正常回应（HTTP ${res.status}）`), { status: 502 });
  }
  if (out?.ok !== true) {
    const message = String(out?.error ?? "");
    // 要的 profile 没有（被删了、还没建）：当成没登录，原因说清楚。
    if (/profile/i.test(message)) return { loggedIn: false, reason: "浏览器里没有这个号的 profile，点「打开登录页」重新登" };
    throw Object.assign(new Error(message.slice(0, 200) || "浏览器打开失败"), { status: 502 });
  }
  return judge(site, out.value);
}
