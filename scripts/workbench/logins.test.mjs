// 网站登录检查（dsh-qiao-workbench lib/logins.js、routes 的 login-check、桥的 wb.checkLogin）。
// 跑：node --test scripts/workbench/logins.test.mjs
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { checkLogin, judge, parseLogins } from "../../internal/app/plugins/dsh-qiao-workbench/lib/logins.js";
import { readPack } from "../../internal/app/plugins/dsh-qiao-workbench/lib/packs.js";
import { createRoutes, PREFIX } from "../../internal/app/plugins/dsh-qiao-workbench/lib/routes.js";
import { createUiSessions } from "../../internal/app/plugins/dsh-qiao-workbench/lib/ui.js";

const tmp = mkdtempSync(join(tmpdir(), "qwb-login-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const LOGINS = {
  douyin: { check: "https://creator.douyin.com/creator-micro/content/upload", hosts: ["creator.douyin.com"], loggedOutText: ["扫码登录", "验证码登录"] },
  bilibili: { check: "https://member.bilibili.com/platform/upload/video/frame", hosts: ["member.bilibili.com"], loggedOutUrl: ["passport.bilibili.com", "/login"] },
};

test("规则：好的收下，坏的报出来", () => {
  const { logins, problems } = parseLogins(LOGINS);
  assert.deepEqual(problems, []);
  assert.deepEqual(logins.douyin.loggedOutUrl, []);
  assert.deepEqual(parseLogins(undefined), { logins: {}, problems: [] });
  const bad = parseLogins({ "X": { check: "https://a.com", hosts: ["a.com"] }, a: { check: "http://a.com", hosts: ["a.com"] }, b: { check: "nope", hosts: ["a.com"] }, c: { check: "https://a.com", hosts: ["not a host"] } });
  assert.deepEqual(Object.keys(bad.logins), []);
  for (const want of [/logins\.X/, /https/, /网址/, /域名/]) assert.ok(bad.problems.some((p) => want.test(p)), String(want));
});

test("判断：跳到别的网站、网址像登录页、页面是登录框都算没登录；否则登着", () => {
  const { logins } = parseLogins(LOGINS);
  assert.deepEqual(judge(logins.douyin, { url: "https://creator.douyin.com/creator-micro/content/upload", text: "上传视频 发布设置" }), { loggedIn: true, reason: null });
  assert.equal(judge(logins.douyin, { url: "https://creator.douyin.com/", text: "扫码登录 验证码登录" }).loggedIn, false, "网址不变、页面换成登录框");
  assert.match(judge(logins.bilibili, { url: "https://passport.bilibili.com/login?gourl=x", text: "" }).reason, /passport\.bilibili\.com/);
  assert.equal(judge(logins.bilibili, { url: "https://member.bilibili.com/login", text: "" }).loggedIn, false);
  assert.equal(judge(logins.douyin, { url: "about:blank" }).loggedIn, false);
});

test("检查：用 profile 在 Bot 的页面打开（带页面键），只回登没登着；profile 没了算没登录；没有接口报 501", async () => {
  const { logins } = parseLogins(LOGINS);
  const sent = [];
  let value = { url: "https://creator.douyin.com/creator-micro/content/upload", title: "抖音创作者中心", text: "上传视频" };
  const fetch = async (url, init) => (sent.push([url, init.headers.Authorization, JSON.parse(init.body)]), { status: 200, json: async () => ({ ok: true, value }) });
  const r = await checkLogin({ api: "http://h/browser", token: "TK", fetch, page: "bot:b1", session: "workbench:pub", site: logins.douyin, profile: "抖音·工作号" });
  assert.deepEqual(r, { loggedIn: true, reason: null });
  assert.deepEqual(sent[0], ["http://h/browser", "Bearer TK", { session: "workbench:pub", key: "bot:b1", op: "open", args: { url: logins.douyin.check, profile: "抖音·工作号", maxChars: 4000 } }]);
  value = { ok: true, value: { url: "https://creator.douyin.com/", text: "扫码登录" } };
  // 外壳回 { ok, value }
  const wrap = async (url, init) => (sent.push(JSON.parse(init.body)), { status: 200, json: async () => value });
  assert.equal((await checkLogin({ api: "a", token: "t", fetch: wrap, page: "s1", session: "s1", site: logins.douyin, profile: "p" })).loggedIn, false);
  assert.equal(sent.at(-1).key, undefined, "Agent 会话：页面就是会话本身");
  value = { ok: true, value: { url: "https://creator.douyin.com/creator-micro/content/upload", text: "上传" } };
  assert.equal((await checkLogin({ api: "a", token: "t", fetch: wrap, page: "s1", session: "s1", site: logins.douyin, profile: "p" })).loggedIn, true);
  value = { ok: false, error: "没有叫「抖音·小号」的 profile" };
  assert.match((await checkLogin({ api: "a", token: "t", fetch: wrap, page: "s1", session: "s1", site: logins.douyin, profile: "抖音·小号" })).reason, /profile/);
  value = { ok: false, error: "页面打不开" };
  await assert.rejects(checkLogin({ api: "a", token: "t", fetch: wrap, page: "s1", session: "s1", site: logins.douyin, profile: "p" }), /页面打不开/);
  await assert.rejects(checkLogin({ api: "", token: "", page: "s1", session: "s1", site: logins.douyin, profile: "p" }), (e) => e.status === 501);
});

test("接口：token 定工作台；规则只从清单来；页面文字不回给页面；群里不让检查", async () => {
  const hub = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    hub.last = body;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, value: { url: body.args.url, title: "T", text: "我的作品 秘密内容" } }));
  });
  await new Promise((ok) => hub.listen(0, "127.0.0.1", ok));
  after(() => hub.close());
  const packDir = join(tmp, "pub");
  mkdirSync(packDir, { recursive: true });
  writeFileSync(join(packDir, "workbench.json"), JSON.stringify({ id: "pub", label: "自媒体分发", folder: "自媒体分发", ui: "ui/index.html", logins: LOGINS }));
  const pack = readPack(packDir, "cloud");
  assert.equal(pack.error, undefined);
  const registry = { packs: new Map([[pack.id, pack]]), kinds: new Map(), broken: [] };
  const uiSessions = createUiSessions();
  const { token } = uiSessions.open("pub", join(tmp, "w", "自媒体分发", "片子"));
  const handler = createRoutes({ reject: () => undefined, registry, cwdOf: async () => null, uiSessions, browser: { api: `http://127.0.0.1:${hub.address().port}/browser`, token: "TK" } });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  after(() => server.close());
  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}${PREFIX}/login-check`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const ok = await post({ token, site: "douyin", profile: "抖音·工作号", where: { chat: "bot:b1" } });
  assert.deepEqual(await ok.json(), { loggedIn: true, reason: null }, "只回登没登着，不带页面文字");
  assert.equal(hub.last.key, "bot:b1");
  assert.equal(hub.last.session, "workbench:pub");
  assert.equal(hub.last.args.url, LOGINS.douyin.check, "网址来自清单");
  assert.equal((await post({ token, site: "weibo", profile: "x", where: { chat: "bot:b1" } })).status, 400, "清单里没有的不查");
  assert.equal((await post({ token, site: "douyin", profile: "", where: { chat: "bot:b1" } })).status, 400);
  assert.equal((await post({ token, site: "douyin", profile: "p", where: { chat: "room:r1" } })).status, 400, "群里谁的浏览器不确定");
  assert.equal((await post({ token: "nope", site: "douyin", profile: "p", where: { chat: "bot:b1" } })).status, 410);
});
