// 自媒体分发工作台：清单、平台表、publish.json 的读法和改法（ui/model.js）、kind.js 的 PATH。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(HERE, "workbench.json"), "utf8"));

/** 在一个干净的上下文里跑 ui/ 的脚本（和页面里一样挂在 globalThis 上）。 */
function load(...files) {
  const ctx = vm.createContext({});
  for (const f of files) vm.runInContext(readFileSync(join(HERE, "ui", f), "utf8"), ctx, { filename: f });
  return ctx;
}
const ctx = load("platforms.js", "model.js");
const M = ctx.PublishModel;
const PLATFORMS = M.platformsOf(ctx.PUBLISH_PLATFORMS);
const plain = (x) => JSON.parse(JSON.stringify(x));

test("清单：id、名字、动作；发布要确认，批准的网站覆盖每个平台", () => {
  assert.equal(manifest.id, "publish");
  assert.equal(manifest.label, "自媒体分发");
  assert.equal(manifest.folder, "自媒体分发");
  assert.deepEqual(Object.keys(manifest.actions).sort(), ["check-accounts", "login", "optimize", "publish", "retry"]);
  assert.deepEqual(manifest.actions.login.args, { account: "string" });
  assert.equal(manifest.actions.publish.confirm, "outward");
  assert.equal(manifest.actions.optimize.confirm, "none");
  const hosts = manifest.actions.publish.grant.hosts;
  assert.deepEqual(Object.keys(hosts).sort(), plain(PLATFORMS.map((p) => p.id).sort()));
  for (const list of Object.values(hosts)) for (const h of list) assert.match(h, /^[a-z0-9.-]+\.[a-z]{2,}$/);
  // 发布中会变的字段不算内容（否则发完第一个平台批准就作废了）。
  for (const k of ["status", "url", "note", "accountName", "publishedAt", "optimize"]) assert.ok(manifest.actions.publish.grant.omit.includes(k), k);
  assert.ok(!manifest.actions.publish.grant.omit.includes("account"), "选哪个号是确认过的内容：改了要重新确认");
});

test("平台表：五个平台，视频和图文都能发；数值来自 social-publish", () => {
  assert.deepEqual(plain(PLATFORMS.map((p) => p.id)), ["douyin", "xiaohongshu", "channels", "kuaishou", "bilibili"]);
  for (const p of PLATFORMS) {
    assert.ok(p.video && p.images, `${p.id} 视频和图文都要有（用户 12-10）`);
    assert.ok(p.name && p.mark && Number.isInteger(p.color));
  }
  const by = Object.fromEntries(PLATFORMS.map((p) => [p.id, p]));
  assert.equal(by.xiaohongshu.video.title, 20);
  assert.equal(by.xiaohongshu.images.max, 18);
  assert.equal(by.channels.video.titleMin, 6);
  assert.equal(by.channels.video.title, 16);
  assert.equal(by.kuaishou.video.title, 0, "快手没有标题框");
  assert.equal(by.bilibili.video.tagMax, 10);
  assert.equal(by.bilibili.images.title, 0, "B站图片动态没有标题框");
});

test("页面只引用框架给的 qiao-ui 和包里自己的文件", () => {
  const html = readFileSync(join(HERE, "ui", "index.html"), "utf8");
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  const allowed = new Set(["tokens.css", "components.css", "react.production.min.js", "react-dom.production.min.js", "qiao-ui.js"].map((f) => `__qiao/qiao-ui/${f}`));
  for (const r of refs) {
    if (r.startsWith("__qiao/")) assert.ok(allowed.has(r), r);
    else assert.ok(existsSync(join(HERE, "ui", r)), r);
  }
  assert.ok(!/fetch\(|localStorage|document\.cookie/.test(readFileSync(join(HERE, "ui", "app.js"), "utf8")), "沙箱页面：不 fetch、不用 localStorage 和 cookie");
});

test("导入：分出视频还是图文；文件名收拾干净", () => {
  assert.deepEqual(plain(M.classify(["a.MP4", "封面.jpg"])), { kind: "video", video: "a.MP4", images: ["封面.jpg"] });
  assert.deepEqual(plain(M.classify(["1.jpg", "2.PNG"])), { kind: "images", images: ["1.jpg", "2.PNG"] });
  assert.match(M.classify(["a.mp4", "b.mov"]).error, /一条/);
  assert.match(M.classify(["a.pdf"]).error, /视频或图片/);
  assert.equal(M.safeName("../../x/a?b.jpg", "f"), "ab.jpg");
  assert.equal(M.safeName("..", "f"), "f");
});

test("新项目：平台全开，等用户点「开始优化」；屏幕按状态切换", () => {
  const doc = M.emptyDoc("video", { file: "video.mp4" }, PLATFORMS);
  assert.deepEqual(Object.keys(doc.platforms), ["douyin", "xiaohongshu", "channels", "kuaishou", "bilibili"]);
  assert.equal(M.stage(null), "import");
  assert.equal(M.stage({ kind: "images", images: [] }), "import");
  assert.equal(doc.optimize, null, "导入后不自动开始");
  assert.equal(M.stage(doc), "ready");
  doc.optimize = { step: "queued", done: [] };
  assert.equal(M.stage(doc), "optimize");
  assert.deepEqual(plain(M.steps(doc).map((s) => s.state)), ["wait", "wait", "wait", "wait", "wait"]);
  doc.optimize = { step: "covers", done: ["watch", "titles", "text"] };
  assert.deepEqual(plain(M.steps(doc).map((s) => s.state)), ["done", "done", "done", "run", "wait"]);
  doc.optimize.step = "done";
  assert.equal(M.stage(doc), "edit");
  const q = M.markQueued(doc, ["douyin"]);
  assert.equal(M.stage(q), "publishing");
  assert.equal(q.platforms.douyin.runs._.status, "queued", "没有账号的平台：键是 _");
  q.platforms.douyin.runs._.status = "need-user";
  assert.equal(M.stage(q), "done");
  // 没勾的平台的状态不算。
  const off = M.toggle(q, "douyin");
  assert.equal(M.stage(off), "edit");
});

test("字段：平台没单独改就用通用稿；改了记进 touched；回到通用稿", () => {
  let doc = M.emptyDoc("video", { file: "v.mp4" }, PLATFORMS);
  doc.common.title = "通用标题";
  doc.common.tags = ["a"];
  assert.equal(M.value(doc, "douyin", "title"), "通用标题");
  assert.deepEqual(plain(M.value(doc, "douyin", "tags")), ["a"]);
  doc = M.setField(doc, "xiaohongshu", "title", "小红书的");
  assert.equal(M.value(doc, "xiaohongshu", "title"), "小红书的");
  assert.equal(M.own(doc, "xiaohongshu", "title"), true);
  assert.equal(doc.touched["platforms.xiaohongshu.title"], true);
  doc = M.setField(doc, null, "desc", "正文");
  assert.equal(doc.touched["common.desc"], true);
  doc = M.resetField(doc, "xiaohongshu", "title");
  assert.equal(M.value(doc, "xiaohongshu", "title"), "通用标题");
  assert.equal(doc.touched["platforms.xiaohongshu.title"], undefined);
  doc = M.setSetting(doc, "douyin", "visibility", "private");
  assert.equal(doc.platforms.douyin.settings.visibility, "private");
});

test("超限：标题、短标题、正文、标签、图片张数；没限（null）不查", () => {
  const by = Object.fromEntries(PLATFORMS.map((p) => [p.id, p]));
  let doc = M.emptyDoc("video", { file: "v.mp4" }, PLATFORMS);
  doc.common.title = "一".repeat(22);
  assert.deepEqual(plain(M.issues(doc, by.xiaohongshu)), ["标题超出 2 字"]);
  assert.deepEqual(plain(M.issues(doc, by.douyin)), []);
  assert.deepEqual(plain(M.issues(doc, by.channels)), ["标题超出 6 字"]);
  doc = M.setField(doc, "channels", "title", "短");
  assert.deepEqual(plain(M.issues(doc, by.channels)), ["短标题少于 6 字"]);
  assert.deepEqual(plain(M.issues(doc, by.kuaishou)), [], "快手没有标题框，不查标题");
  doc.common.tags = Array.from({ length: 11 }, (_, i) => `t${i}`);
  assert.deepEqual(plain(M.issues(doc, by.bilibili)), ["标签超过 10 个"]);
  const imgs = M.emptyDoc("images", Array.from({ length: 19 }, (_, i) => ({ file: `images/${i}.jpg` })), PLATFORMS);
  assert.deepEqual(plain(M.issues(imgs, by.xiaohongshu)), ["图片超过 18 张"]);
  assert.deepEqual(plain(M.issues(imgs, by.douyin)), [], "抖音图文张数以页面为准");
  // 要发的：勾着、没发出去的。
  imgs.platforms.douyin.status = "done";
  imgs.platforms.kuaishou.on = false;
  assert.deepEqual(plain(M.selected(imgs, PLATFORMS).map((p) => p.id)), ["xiaohongshu", "channels", "bilibili"]);
});

test("图文：换顺序、删图记 touched.images；首图", () => {
  let doc = M.emptyDoc("images", [{ file: "a" }, { file: "b" }, { file: "c" }], PLATFORMS);
  doc = M.moveImage(doc, 2, 0);
  assert.deepEqual(plain(doc.images.map((i) => i.file)), ["c", "a", "b"]);
  assert.equal(doc.touched.images, true);
  assert.equal(M.coverFile(doc), "c");
  doc.common.cover = "covers/first-text.jpg";
  doc.common.firstText = true;
  assert.equal(M.coverFile(doc), "covers/first-text.jpg");
  doc = M.removeImage(doc, 0);
  assert.deepEqual(plain(doc.images.map((i) => i.file)), ["a", "b"]);
  assert.deepEqual(plain(M.moveImage(doc, 0, 9).images.map((i) => i.file)), ["a", "b"], "越界不动");
});

test("结果页返回编辑：失败和要处理的回到没发，发出去的留着", () => {
  const doc = M.emptyDoc("video", { file: "v.mp4" }, PLATFORMS);
  // 旧文件：平台级的 status 也认
  Object.assign(doc.platforms.douyin, { status: "done", url: "https://x" });
  doc.platforms.kuaishou.status = "failed";
  doc.platforms.channels.runs = { "acc-1": { status: "need-user" }, "acc-2": { status: "done" } };
  const next = M.clearResults(doc);
  assert.equal(M.runsOf(next, "douyin")._.status, "done");
  assert.equal(next.platforms.douyin.status, undefined, "收进 runs");
  assert.deepEqual(plain(M.runsOf(next, "kuaishou")), {});
  assert.deepEqual(plain(Object.keys(M.runsOf(next, "channels"))), ["acc-2"]);
});

test("kind.js：Qiao 下载的 ffmpeg 放进 PATH 最前面；电脑上自带的不动；没有视频插件也不报错", async () => {
  const { create } = await import(join(HERE, "kind.js"));
  const env = { PATH: ["/usr/bin", "/q/ffmpeg"].join(delimiter) };
  const kind = create({ env, media: { ensureFfmpeg: async () => ({ ffmpeg: "/q/ffmpeg/ffmpeg", source: "qiao" }) } });
  kind.setup();
  await kind.tick();
  assert.equal(env.PATH, ["/q/ffmpeg", "/usr/bin"].join(delimiter));
  assert.equal(kind.ffmpegDir(), "/q/ffmpeg");
  const env2 = { PATH: "/usr/bin" };
  const sys = create({ env: env2, media: { ensureFfmpeg: async () => ({ ffmpeg: "ffmpeg", source: "system" }) } });
  sys.setup();
  await sys.tick();
  assert.equal(env2.PATH, "/usr/bin");
  const logs = [];
  const bad = create({ env: {}, media: { ensureFfmpeg: async () => { throw new Error("没网"); } }, log: (m) => logs.push(m) });
  bad.setup();
  await bad.tick();
  assert.match(logs[0], /没网/);
  assert.equal(create({}).status().ok, true);
  assert.equal(typeof create({}).open, "undefined", "没有 open：界面走沙箱页面");
});

test("账号：按平台分；只有一个号默认用它，几个号要选；失效、没登录的号不让发；话题超限", () => {
  const by = Object.fromEntries(PLATFORMS.map((p) => [p.id, p]));
  const a1 = { ...plain(M.newAccount("douyin", " 工作号 ", () => "aa11")), status: "ok", nickname: "老周" };
  assert.equal(a1.id, "acc-douyin-aa11");
  assert.match(a1.id, /^[A-Za-z0-9_.:-]{1,60}$/, "动作参数只收短词");
  assert.equal(a1.label, "工作号");
  assert.equal(M.profileName(by.douyin, a1), "抖音·工作号", "一个 profile 放一个平台的一个号");
  const a2 = { ...plain(M.newAccount("douyin", "小号", () => "bb22")), status: "expired" };
  const x1 = { ...plain(M.newAccount("xiaohongshu", "主号", () => "cc33")), status: "pending" };
  const list = [a1, a2, x1];
  assert.deepEqual(plain(M.accountsFor(list, "douyin").map((a) => a.id)), ["acc-douyin-aa11", "acc-douyin-bb22"]);
  let doc = M.emptyDoc("video", { file: "v.mp4" }, PLATFORMS);
  doc.common.title = "标题";
  assert.equal(M.chosenAccount(doc, list, "douyin"), null, "两个号没选");
  assert.deepEqual(plain(M.issues(doc, by.douyin, list)), [], "没选号不报错：底栏不打勾、不算要发的");
  assert.equal(M.isPicked(doc, by.douyin, list, true), false);
  assert.deepEqual(plain(M.issues(doc, by.douyin)), [], "不给账号列表就不查账号");
  assert.equal(M.chosenAccount(doc, list, "xiaohongshu").id, "acc-xiaohongshu-cc33", "只有一个号就用它");
  assert.deepEqual(plain(M.issues(doc, by.xiaohongshu, list)), ["「主号」还没登录"]);
  doc = M.setField(doc, "douyin", "account", "acc-douyin-bb22");
  assert.deepEqual(plain(M.issues(doc, by.douyin, list)), ["「小号」登录失效了"]);
  doc = M.setField(doc, "douyin", "account", "acc-douyin-aa11");
  assert.deepEqual(plain(M.issues(doc, by.douyin, list)), []);
  assert.deepEqual(plain(M.issues(doc, by.kuaishou, list)), [], "没有号的平台照旧能发（用浏览器当前的）");
  doc = M.setField(doc, "douyin", "account", "acc-gone");
  assert.deepEqual(plain(M.issues(doc, by.douyin, list)), [], "选的号被删了：当没选");
  assert.equal(M.isPicked(doc, by.douyin, list, true), false);
  doc.common.tags = ["a", "b", "c", "d", "e", "f"];
  assert.ok(M.issues(doc, by.douyin).includes("话题超过 5 个（多出来的不会变成话题）"));
});

test("登录检查：每个平台都有规则，检查页是 https、在这个平台的网站上", () => {
  assert.deepEqual(Object.keys(manifest.logins).sort(), plain(PLATFORMS.map((p) => p.id).sort()));
  for (const [id, site] of Object.entries(manifest.logins)) {
    const u = new URL(site.check);
    assert.equal(u.protocol, "https:", id);
    assert.ok(site.hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`)), `${id} 检查页在 hosts 里`);
    assert.ok((site.loggedOutUrl?.length ?? 0) + (site.loggedOutText?.length ?? 0) > 0, `${id} 要有判断没登录的办法`);
  }
});

test("多个号：一个平台选几个号，按号排队、按号记结果；发完的号不再排；取消退回；旧的 account 也认", () => {
  const a1 = { id: "acc-douyin-a", platform: "douyin", label: "工作号", status: "ok" };
  const a2 = { id: "acc-douyin-b", platform: "douyin", label: "小号", status: "ok" };
  const list = [a1, a2];
  let doc = M.emptyDoc("video", { file: "v.mp4" }, PLATFORMS);
  doc.common.title = "t";
  assert.deepEqual(plain(M.runKeys(doc, list, "douyin")), [], "两个号一个没选：发不了");
  doc = M.toggleAccount(doc, list, "douyin", a1.id);
  doc = M.toggleAccount(doc, list, "douyin", a2.id);
  assert.deepEqual(plain(M.chosenAccounts(doc, list, "douyin").map((a) => a.id)), [a1.id, a2.id]);
  doc = M.toggleAccount(doc, list, "douyin", a1.id);
  assert.deepEqual(plain(doc.platforms.douyin.accounts), [a2.id]);
  doc = M.toggleAccount(doc, list, "douyin", a1.id);
  const q = M.markQueued(doc, ["douyin", "kuaishou"], list);
  assert.deepEqual(plain(Object.keys(q.platforms.douyin.runs)).sort(), [a1.id, a2.id].sort());
  assert.deepEqual(plain(Object.keys(q.platforms.kuaishou.runs)), ["_"]);
  q.platforms.douyin.runs[a2.id] = { status: "done", url: "https://x" };
  q.platforms.douyin.runs[a1.id] = { status: "failed", note: "上传失败" };
  q.platforms.kuaishou.runs._.status = "done";
  assert.equal(M.stage(q), "done");
  assert.deepEqual(plain(M.selected(q, PLATFORMS, list).map((p) => p.id)), ["douyin", "xiaohongshu", "channels", "bilibili"], "抖音还有一个号没发出去；快手发完了");
  const again = M.markQueued(q, ["douyin"], list);
  assert.equal(again.platforms.douyin.runs[a2.id].status, "done", "发出去的号不再排");
  assert.equal(again.platforms.douyin.runs[a1.id].status, "queued");
  const one = M.markQueued(q, ["douyin"], list, a1.id);
  assert.equal(one.platforms.douyin.runs[a1.id].status, "queued", "重试只排这一个号");
  assert.deepEqual(plain(Object.keys(M.unqueue(again, ["douyin"]).platforms.douyin.runs)), [a2.id], "取消：排队的拿掉");
  // 旧文件的单个 account
  const old = M.emptyDoc("video", { file: "v.mp4" }, PLATFORMS);
  old.platforms.douyin.account = a1.id;
  assert.deepEqual(plain(M.runKeys(old, list, "douyin")), [a1.id]);
});

test("底栏：要账号时，没选号不打勾、不算要发；点了自动选一个登着的号；没账号的平台不算", () => {
  const by = Object.fromEntries(PLATFORMS.map((p) => [p.id, p]));
  const list = [
    { id: "acc-xiaohongshu-x", platform: "xiaohongshu", label: "过期", status: "expired" },
    { id: "acc-xiaohongshu-y", platform: "xiaohongshu", label: "主号", status: "ok" },
  ];
  let doc = M.emptyDoc("images", [{ file: "images/a.jpg" }], PLATFORMS);
  doc.common.title = "t";
  assert.deepEqual(plain(M.selected(doc, PLATFORMS, list, true).map((p) => p.id)), [], "都没选号：一个也不发");
  assert.equal(M.selected(doc, PLATFORMS, [], false).length, 5, "老框架没有账号功能（列表是空的）：照旧");
  doc.platforms.xiaohongshu.on = false;
  doc = M.pickPlatform(doc, list, "xiaohongshu");
  assert.equal(doc.platforms.xiaohongshu.on, true);
  assert.deepEqual(plain(doc.platforms.xiaohongshu.accounts), ["acc-xiaohongshu-y"], "挑登着的号");
  assert.equal(M.isPicked(doc, by.xiaohongshu, list, true), true);
  assert.deepEqual(plain(M.selected(doc, PLATFORMS, list, true).map((p) => p.id)), ["xiaohongshu"]);
  assert.equal(M.isPicked(doc, by.douyin, list, true), false, "抖音没有号：不打勾");
});

test("首图：设为首图就是挪到第一张；第一张换了（挪、设、删）带字版本切回原图", () => {
  let doc = M.emptyDoc("images", [{ file: "a" }, { file: "b" }, { file: "c" }], PLATFORMS);
  doc.common.cover = "covers/cover-ai.png";
  doc.common.firstText = true;
  doc = M.setFirstImage(doc, 2);
  assert.deepEqual(plain(doc.images.map((i) => i.file)), ["c", "a", "b"]);
  assert.equal(doc.common.firstText, false, "按旧首图做的带字版本对不上了");
  doc.common.firstText = true;
  doc = M.moveImage(doc, 1, 2);
  assert.equal(doc.common.firstText, true, "第一张没变：不动");
  doc = M.removeImage(doc, 0);
  assert.equal(doc.common.firstText, false);
});
