// 对外动作的批准（dsh-qiao-workbench lib/grants.js，自媒体分发设计稿 §6.2）。
import assert from "node:assert/strict";
import { test } from "node:test";
import { canonical, contentHash, createGrants, hostMatches } from "../../internal/app/plugins/dsh-qiao-workbench/lib/grants.js";

const OMIT = ["status", "url", "note", "publishedAt", "grant"];

test("批准：内容哈希去掉状态字段、键顺序无关", () => {
  assert.equal(canonical({ b: 1, a: [1, { d: 2, c: null }] }), '{"a":[1,{"c":null,"d":2}],"b":1}');
  const files = { f: JSON.stringify({ common: { title: "t" }, platforms: { douyin: { on: true, status: "draft" } } }) };
  const read = (p) => files[p];
  const h1 = contentHash("f", OMIT, read);
  files.f = JSON.stringify({ platforms: { douyin: { status: "done", url: "https://x", on: true } }, common: { title: "t" } });
  assert.equal(contentHash("f", OMIT, read), h1, "发布中写状态和链接不算改内容");
  files.f = JSON.stringify({ common: { title: "改了" }, platforms: { douyin: { on: true } } });
  assert.notEqual(contentHash("f", OMIT, read), h1);
  files.f = "{坏的";
  assert.equal(contentHash("f", OMIT, read), null);
  assert.equal(hostMatches("creator.douyin.com", ["douyin.com"]), "douyin.com");
  assert.equal(hostMatches("evildouyin.com", ["douyin.com"]), null);
});

test("批准：同一个 Bot、列出的网站、内容没改、次数没用完才放行；别的会话、别的网站、过期都不放行", () => {
  let t = 1000;
  const files = { "/p/publish.json": JSON.stringify({ common: { title: "t" }, platforms: { xiaohongshu: { on: true, status: "draft" } } }) };
  const owners = { s1: "bot:b1", s2: "bot:b1", s3: "bot:b2" };
  const grants = createGrants({ ownerOf: (id) => owners[id] ?? `session:${id}`, now: () => t, read: (p) => files[p] });
  assert.throws(() => grants.add({ owner: "bot:b1", hosts: [] }), /网站/);
  assert.throws(() => grants.add({ owner: "x", hosts: ["a.com"] }), /归属/);
  assert.throws(() => grants.add({ owner: "bot:b1", hosts: ["a.com"], file: "/none" }), /读不了/);
  grants.add({ owner: "bot:b1", hosts: ["creator.xiaohongshu.com"], file: "/p/publish.json", omit: OMIT, uses: 2 });
  const url = "https://creator.xiaohongshu.com/publish/publish";
  assert.equal(grants.allow({ session: "s3", url }), false, "别的 Bot");
  assert.equal(grants.allow({ session: "s1", url: "https://creator.douyin.com/x" }), false, "没确认的平台");
  assert.equal(grants.allow({ session: "s1", url: "not a url" }), false);
  assert.equal(grants.allow({ session: "s1", url }), true);
  // Bot 在别的会话（群里）也是它：同一个 owner。
  files["/p/publish.json"] = JSON.stringify({ common: { title: "t" }, platforms: { xiaohongshu: { on: true, status: "publishing" } } });
  assert.equal(grants.allow({ session: "s2", url }), true);
  assert.equal(grants.allow({ session: "s1", url }), false, "次数用完");
  // 内容改过：作废。
  grants.add({ owner: "bot:b1", hosts: ["creator.xiaohongshu.com"], file: "/p/publish.json", omit: OMIT });
  files["/p/publish.json"] = JSON.stringify({ common: { title: "改了" }, platforms: { xiaohongshu: { on: true } } });
  assert.equal(grants.allow({ session: "s1", url }), false);
  assert.equal(grants.list().length, 1, "作废的那条删掉了");
  // 过期。
  grants.add({ owner: "session:a1", hosts: ["member.bilibili.com"], ttlMs: 60_000 });
  assert.equal(grants.allow({ session: "a1", url: "https://member.bilibili.com/platform/upload" }), true);
  t += 61_000;
  assert.equal(grants.allow({ session: "a1", url: "https://member.bilibili.com/platform/upload" }), false);
  grants.add({ owner: "session:a1", hosts: ["member.bilibili.com"] });
  grants.revoke("session:a1");
  // 确认卡打开时的哈希对不上：不记。
  files["/p/publish.json"] = JSON.stringify({ common: { title: "t" } });
  const now = contentHash("/p/publish.json", OMIT, (p) => files[p]);
  assert.throws(() => grants.add({ owner: "bot:b1", hosts: ["a.com"], file: "/p/publish.json", omit: OMIT, expectHash: "old" }), /重新确认/);
  const { id } = grants.add({ owner: "bot:b1", hosts: ["a.com"], file: "/p/publish.json", omit: OMIT, expectHash: now });
  assert.equal(grants.revokeId(id), true);
  assert.equal(grants.allow({ session: "s1", url: "https://a.com/x" }), false);
  assert.equal(grants.allow({ session: "a1", url: "https://member.bilibili.com/x" }), false);
});
