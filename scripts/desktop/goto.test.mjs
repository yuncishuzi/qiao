// goto（打开网址）的解析和「页面加载完」的判断：lib/goto.js 的纯函数（阶段 2 第 2 步，还没接进执行）。
//   cd /Volumes/Work/<仓库> && vendor/dsh/node --test scripts/desktop/goto.test.mjs
// 夹具（goto-fixtures/）来自阶段 0 的实测（knowledge-base 2026-12-21-qiao-cua-phase0-numbers.md 第 4 节），生成脚本 p2-fixtures.mjs：
//   sig-timelines.json：Safari、Chrome 各 10 个常见网站，开始导航后每 100 ms 一次浅读（网址、标题）、约 400 ms 一次整树读（行数），
//     时间是相对开始导航的毫秒；expect 是离线原型算出的「到了」「兜底」。另有一条合成的 chrome-from-page：同一条京东的时间线，
//     导航前的读数换成旧页面（百度）的网址和标题，before 也是它（从已有页面跳过去）。
//   *.txt：存下的完整树只留窗口、滚动区、网页区域（这三样带位置）、输入框、登录控件和它们的上级几行。
//   portal-login.txt：手写的门户页（页头有登录表单、页面里另有搜索框、角落一个跨域的小广告），实测树里没有这种页面。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { parseGoto, lightOf, pageArrived, settledAt, webTarget, webLogin, loginBlocks, GOTO_CAP_MS } = await import(join(PLUGIN, "lib/goto.js"));
const { parseTree } = await import(join(PLUGIN, "lib/tree.js"));
const { parseScript, VERBS } = await import(join(PLUGIN, "lib/commands.js"));

const fixture = (name) => readFileSync(join(HERE, "goto-fixtures", name), "utf8");
const timelines = JSON.parse(fixture("sig-timelines.json"));
const tree = (name) => parseTree(fixture(`${name}.txt`));

test("parseGoto: http(s) and bare public domains, an optional new tab; search words, other schemes, localhost, IPs and non-ASCII domains are not taken", () => {
  assert.deepEqual(parseGoto("goto https://www.jd.com"), { verb: "goto", url: "https://www.jd.com/", newTab: false, raw: "goto https://www.jd.com" });
  assert.equal(parseGoto("goto jd.com").url, "https://jd.com/");
  assert.equal(parseGoto("goto www.smzdm.com/p/1?x=2").url, "https://www.smzdm.com/p/1?x=2");
  assert.equal(parseGoto("goto http://example.com:8080/a").url, "http://example.com:8080/a");
  const tab = parseGoto("goto 新标签 smzdm.com");
  assert.equal(tab.newTab, true);
  assert.equal(tab.url, "https://smzdm.com/");
  for (const bad of ["goto 保温杯", "goto 京东 保温杯", "goto file:///etc/hosts", "goto javascript:alert(1)", "goto", "goto localhost",
    "goto http://localhost:3000", "goto 192.168.1.1", "goto http://127.0.0.1:8080/a", "goto 京东.中国", "goto https://例子.com", "goto https://user:pw@example.com"]) assert.ok(parseGoto(bad).error, bad);
});

test("goto is not wired in yet: commands.js does not take it (step 3 waits for the shallow reads)", () => {
  assert.ok(!VERBS.includes("goto"));
  assert.match(parseScript("goto jd.com").errors[0] ?? "", /不认识「goto」/);
});

test("lightOf: window title, the outermost http(s) web area's url and Safari's IsPageLoaded; iframes and devtools are not the page", () => {
  const t = [
    '- [0] AXWindow subrole=AXStandardWindow "百度一下，你就知道"',
    '  - AXGroup id="BrowserView?IsPageLoaded=false&WebViewProcessID=1"',
    '    - [1] AXWebArea description="开发者工具" url="devtools://devtools/bundled/inspector.html"',
    '    - [2] AXScrollArea',
    '      - [3] AXWebArea description="百度一下，你就知道" url="https://www.baidu.com/"',
    '        - [4] AXGroup',
    '          - [5] AXWebArea description="广告" url="https://ads.example.net/"',
  ].join("\n");
  assert.deepEqual(lightOf(t), { title: "百度一下，你就知道", url: "https://www.baidu.com/", loaded: false });
  assert.deepEqual(lightOf("- [0] AXWindow \"新标签页\""), { title: "新标签页", url: "", loaded: null });
});

test("pageArrived: the web area's url is a web page and differs from before; staying on the old page is not arriving", () => {
  assert.equal(pageArrived({ url: "https://www.jd.com/" }), true);
  assert.equal(pageArrived({ url: "" }), false);
  assert.equal(pageArrived({ url: "about:blank" }), false);
  const before = { url: "https://www.baidu.com/", title: "百度一下，你就知道" };
  assert.equal(pageArrived({ url: "https://www.baidu.com/", title: "百度一下，你就知道" }, before), false, "还是旧页面");
  assert.equal(pageArrived({ url: "https://passport.jd.com/new/login.aspx", title: "" }, before), true, "跳到了登录页也算到了");
});

test("settledAt on the 20 measured sites (and one jump from an existing page): same as the offline prototype; never before arriving; Chrome sina hits the cap", () => {
  assert.equal(timelines.length, 21);
  for (const s of timelines) {
    const arrived = s.light.find((e) => pageArrived(e, s.before ?? null))?.t ?? null;
    assert.equal(arrived, s.expect.arrived, `${s.browser} ${s.url} 到了`);
    const at = settledAt(s.full, arrived, { now: arrived + GOTO_CAP_MS + 1 });
    assert.equal(at, s.expect.settled, `${s.browser} ${s.url} 兜底`);
    assert.ok(at > arrived);
  }
  // 从已有页面跳过去：不带 before 时，旧页面一读就被当成「到了」（第一次读就到）。
  const jump = timelines.find((s) => s.browser === "chrome-from-page");
  assert.equal(jump.light[0].url, jump.before.url);
  assert.equal(jump.light.find((e) => pageArrived(e))?.t, jump.light[0].t);
  assert.ok(jump.expect.arrived > jump.light[0].t);
  const sina = timelines.find((s) => s.browser === "chrome" && /sina/.test(s.url));
  assert.equal(sina.expect.settled - sina.expect.arrived, GOTO_CAP_MS);
  // 原型的数字：Chrome 没有一个比 load 早 150 ms 以上；Safari 有 2 个（必应、GitHub），所以 goto ✓ 不等于页面稳了。
  const early = (b) => timelines.filter((s) => s.browser === b && s.load && s.expect.settled < s.load - 150).map((s) => new URL(s.url).hostname);
  assert.deepEqual(early("chrome"), []);
  assert.deepEqual(early("safari").sort(), ["cn.bing.com", "github.com"]);
});

test("settledAt: waits (null) while rows keep changing and the cap is not reached; ignores near-empty trees and reads before arriving", () => {
  const reads = [{ t: 100, rows: 300 }, { t: 500, rows: 300 }, { t: 900, rows: 10 }, { t: 1300, rows: 10 }, { t: 1700, rows: 400 }, { t: 2100, rows: 420 }];
  assert.equal(settledAt(reads, 600, { now: 2100 }), null);
  assert.equal(settledAt([...reads, { t: 2500, rows: 420 }], 600), 2500);
  assert.equal(settledAt(reads, 600, { now: 600 + GOTO_CAP_MS }), 600 + GOTO_CAP_MS);
  assert.equal(settledAt(reads, null), null);
});

test("webTarget: 「搜索」 binds to the page's own search box, never to the browser's address bar", () => {
  for (const [name, role] of [["chrome-jd-0s", "AXTextField"], ["jd-20s", "AXTextField"], ["smzdm-20s", "AXComboBox"], ["chrome-smzdm-10s", "AXComboBox"]]) {
    const t = tree(name);
    const hit = webTarget(t, "搜索");
    assert.ok(hit.row, name);
    assert.equal(hit.row.role, role, name);
    assert.equal(hit.row.name, "搜索", name);
    assert.equal(webLogin(t), false, name);
    // 地址栏（「地址和搜索栏」「智能搜索栏」）在网页区域外面、名字也只是包含：不算。
    assert.deepEqual(webTarget(t, "地址和搜索栏"), {}, name);
    assert.deepEqual(webTarget(t, "智能搜索栏"), {}, name);
  }
});

test("webTarget: on the jd full-page login (search redirected there) it stops — the only search-type box is the account box, inside the login form", () => {
  const t = tree("jd-search-20s");
  assert.equal(webLogin(t), true);
  assert.deepEqual(webTarget(t, "搜索"), { login: true });
  assert.deepEqual(webTarget(t, "账号名/手机号/邮箱"), { login: true });
});

test("webLogin by structure only: a header 「登录」 button is not a login; jd's login popup is found as a cross-origin web area with an input box over the viewport center", () => {
  const home = tree("smzdm-20s");
  assert.ok(home.rows.some((r) => r.role === "AXButton" && r.name === "登录"));
  assert.equal(webLogin(home), false);
  // Chrome 新访客打开京东，加载完几秒后自己弹出的登录弹层：跨域网页区域（1009×421，视口 1200×1279），里面没有密码框，只有验证码框。
  const popup = tree("chrome-jd-15s");
  const blocks = loginBlocks(popup);
  assert.equal(blocks.length, 1);
  assert.equal(popup.rows[blocks[0]].role, "AXWebArea");
  assert.equal(webLogin(popup), true);
  assert.equal(webLogin(tree("chrome-jd-0s")), false, "同一页弹层出来之前");
  // 首页自己的「搜索」不在弹层里：回它，但带上 login（弹层可能盖着它，接线时先停下）；弹层里的验证码框在登录那一块里。
  const under = webTarget(popup, "搜索");
  assert.equal(under.login, true);
  assert.equal(under.row?.name, "搜索");
  assert.deepEqual(webTarget(popup, "请输入验证码"), { login: true });
  // 同一块挪开视口中心（排在页面里），或者里面的框不可写，都不算弹层。
  const low = tree("chrome-jd-15s");
  low.rows[blocks[0]].bounds = [189, 1000, 1009, 400];
  assert.equal(webLogin(low), false);
  const ro = tree("chrome-jd-15s");
  for (const r of ro.rows) if (r.placeholder === "请输入验证码") r.writable = false;
  assert.equal(webLogin(ro), false);
  // 弹层挪到屏幕外（Chrome 压成 1 点）就不算。
  const gone = tree("chrome-jd-15s");
  gone.rows[blocks[0]].bounds = [189, 648, 1, 1];
  assert.equal(webLogin(gone), false);
});

test("webTarget on a portal page: the login form in the header does not stop the page's own search box; a small cross-origin ad is not a popup", () => {
  const t = tree("portal-login");
  assert.equal(webLogin(t), true);
  assert.equal(loginBlocks(t).length, 1, "只有页头的登录表单");
  assert.equal(webTarget(t, "搜索").row?.id, "8");
  assert.equal(webTarget(t, "搜索").login, undefined, "页头的登录表单不是弹层，页面自己的框不带 login");
  assert.deepEqual(webTarget(t, "用户名"), { login: true });
  // 没有表单标记的登录框：往上到第一个还包着账号框的那一层。
  const bare = parseTree(fixture("portal-login.txt").replace(" subrole=AXLandmarkForm", ""));
  assert.equal(webTarget(bare, "搜索").row?.id, "8");
  assert.deepEqual(webTarget(bare, "用户名"), { login: true });
});

test("cross-origin is not a login by itself: an embedded video player, a map with its own 「搜地点」 box, a subdomain OA form; the map's box is used as usual; a box under a popup comes back with login", () => {
  // 视频播放器盖住视口中心，但里面没有输入框；子域名办公系统的审批单盖住大半个视口，里面只有按钮。
  for (const name of ["video-iframe", "map-iframe", "oa-iframe"]) {
    const t = tree(name);
    assert.equal(webLogin(t), false, name);
    assert.deepEqual(loginBlocks(t), [], name);
    assert.equal(webTarget(t, "搜索").row?.id, "3", name);
  }
  // 地图里的「搜地点」：地图不算弹层，照常回（不带 login）。
  assert.deepEqual(webTarget(tree("map-iframe"), "搜地点"), { row: tree("map-iframe").rows.find((r) => r.id === "8") });
  // 地图挪到视口中心（盖住中心、里面有输入框）：按结构算弹层，框在里面回 login，页面自己的框带 login 回。
  const center = tree("map-iframe");
  center.rows.find((r) => r.id === "6").bounds = [0, 80, 1200, 820];
  assert.equal(webLogin(center), true);
  assert.deepEqual(webTarget(center, "搜地点"), { login: true });
  assert.equal(webTarget(center, "搜索").login, true);
  assert.equal(webTarget(center, "搜索").row?.id, "3");
});
