// Tests for dsh-qiao-browser's node half: the browser_tab_* tools post the
// right request to the shell and turn its answers into text for the model;
// the skill parses. The shell side is browser_agent_test.go.
// Run with the runtime's Node: "$RT/node" --test scripts/browser/tools.test.mjs
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-browser");
const { createTools, describeAction, TOOL_NAMES, SHELL_DOWN_ERROR, SHELL_STUCK_ERROR, botBrowserOf } = await import(join(PLUGIN, "lib/tools.js"));
const { parseSkill, apply } = await import(join(PLUGIN, "index.js"));

function harness(answer) {
  const sent = [];
  const fetch = async (url, init) => {
    // Every call is preceded by a liveness ping; the tests look at the real calls.
    if (JSON.parse(init.body).op === "ping") return { status: 200, json: async () => ({ ok: true, value: { pong: true } }) };
    sent.push({ url, auth: init.headers.Authorization, body: JSON.parse(init.body) });
    const value = answer(JSON.parse(init.body));
    return { status: 200, json: async () => value };
  };
  const tools = Object.fromEntries(createTools({ api: "http://127.0.0.1:1/browser", token: "tok", fetch }).map((t) => [t.name, t]));
  return { tools, sent };
}

const exec = { agent: { session: { id: "s1" } } };

test("the tool list matches the exported names", () => {
  const { tools } = harness(() => ({ ok: true, value: {} }));
  assert.deepEqual(Object.keys(tools), TOOL_NAMES);
  for (const tool of Object.values(tools)) {
    assert.equal(tool.parameters.type, "object");
    assert.equal(typeof tool.execute, "function");
    assert.equal(typeof tool.output.render, "function");
  }
});

test("a call carries the session, op and args with the token", async () => {
  const { tools, sent } = harness(() => ({ ok: true, value: { url: "https://a.com/", title: "A", text: "url: https://a.com/\n\nbutton \"OK\" [@e1]\n" } }));
  const value = await tools.browser_tab_open.execute({ url: "https://a.com/" }, exec);
  assert.deepEqual(sent[0], { url: "http://127.0.0.1:1/browser", auth: "Bearer tok", body: { session: "s1", op: "open", args: { url: "https://a.com/", allowCertError: false } } });
  await tools.browser_tab_open.execute({ url: "https://a.com/", profile: "工作号", newProfile: true }, exec);
  assert.equal(tools.browser_tab_open.parameters.properties.mode, undefined, "no modes to pick");
  assert.deepEqual(sent[1].body.args, { url: "https://a.com/", profile: "工作号", newProfile: true, allowCertError: false });
  // 证书有问题的站点要先带 allowCertError=true 打开一次，这个开关必须原样带给外壳，不能被丢掉
  await tools.browser_tab_open.execute({ url: "https://self-signed.test/", allowCertError: true }, exec);
  assert.deepEqual(sent[2].body.args, { url: "https://self-signed.test/", allowCertError: true });
  assert.deepEqual(tools.browser_tab_open.output.render({}, value), [{ type: "text", text: value.text }]);
});

test("only a literal true allows a certificate error site to open", async () => {
  const { tools, sent } = harness(() => ({ ok: true, value: {} }));
  // tools.js 的 open 只认严格 true（`args?.allowCertError === true`）：字符串 "true"、数字 1
  // 都不算，发给外壳的开关必须是 false —— 证书有问题默认不开，只有明确 true 才放行。
  await tools.browser_tab_open.execute({ url: "https://a.test/", allowCertError: "true" }, exec);
  await tools.browser_tab_open.execute({ url: "https://a.test/", allowCertError: 1 }, exec);
  assert.deepEqual(sent[0].body.args, { url: "https://a.test/", allowCertError: false });
  assert.deepEqual(sent[1].body.args, { url: "https://a.test/", allowCertError: false });
});

test("browser_tab_act sends the action as the op", async () => {
  const { tools, sent } = harness(() => ({ ok: true, value: { url: "https://a.com/next", title: "Next", method: "native" } }));
  const value = await tools.browser_tab_act.execute({ action: "click", ref: "@e1" }, exec);
  assert.deepEqual(sent[0].body, { session: "s1", op: "click", args: { ref: "@e1" } });
  assert.equal(tools.browser_tab_act.output.render({ action: "click" }, value)[0].text, "已点击（虚拟键鼠）。现在的页面：Next — https://a.com/next");
  assert.match(describeAction("click", { method: "script" }), /网页能看出不是真人操作/);
  assert.equal(describeAction("fill", { ok: true, method: "human" }), "已输入（虚拟键鼠，放慢）");
  assert.equal(tools.browser_tab_act.parameters.properties.human.type, "boolean");
  assert.equal(tools.browser_tab_run.parameters.properties.steps.items.properties.human.type, "boolean");
  await assert.rejects(tools.browser_tab_act.execute({ action: "eval" }, exec), /action 应为/);
});

test("errors from the shell reach the model as they are", async () => {
  const { tools } = harness(() => ({ ok: false, error: "这个会话还没有打开浏览器：先用 browser_open" }));
  await assert.rejects(tools.browser_tab_observe.execute({}, exec), /先用 browser_open/);
  await assert.rejects(tools.browser_tab_observe.execute({}, { agent: {} }), /只能在会话里使用/);
});

test("browser_tab_run renders each step, where it stopped, and the page", () => {
  const { tools } = harness(() => ({ ok: true }));
  const text = tools.browser_tab_run.output.render({}, {
    steps: [
      { step: 1, op: "fill", result: { ok: true, value: "张三" } },
      { step: 2, op: "click", error: "引用 @e9 已失效" },
    ],
    stopped: "第 2 步失败，后面的步骤没有执行",
    page: { text: "url: https://a.com/\n" },
  })[0].text;
  assert.equal(text, "1. fill：已输入\n2. click：失败——引用 @e9 已失效\n第 2 步失败，后面的步骤没有执行\n\nurl: https://a.com/\n");
});

test("describeAction covers the other ops", () => {
  assert.equal(describeAction("select", { value: ["sh"] }), '已选择 ["sh"]');
  assert.equal(describeAction("scroll", { scroll: 800, max: 2400 }), "已滚动到 800px / 2400px");
  assert.equal(describeAction("wait", { found: false }), "等到超时也没等到");
  assert.equal(describeAction("hover", { hovered: "@e20", method: "native", text: "page text" }), "已把鼠标移到 @e20（虚拟键鼠），停在那里没点。现在的页面：\npage text");
  assert.match(describeAction("fill", { ok: false, value: "x" }), /不一致/);
  assert.equal(describeAction("back", { url: "https://a.com/", title: "A", loading: true }), "已后退。现在的页面：A — https://a.com/（还在加载）");
});

test("the skill parses and names the tools it teaches", () => {
  const skill = parseSkill(join(PLUGIN, "skills/sidebar-browser/SKILL.md"));
  assert.equal(skill.name, "sidebar-browser");
  assert.match(skill.description, /browser-skill/);
  for (const name of ["browser_tab_open", "browser_tab_act", "browser_tab_run", "browser_tab_observe"]) assert.match(skill.content, new RegExp(name));
});

// Skills load in steps: the list shows the description, the body loads when used, and guides/ and
// platforms/ files are read only when the body sends the agent there. Every linked file must exist.
test("both skills link only files that exist, and their bodies stay small", () => {
  for (const id of ["sidebar-browser", "social-publish"]) {
    const skill = parseSkill(join(PLUGIN, `skills/${id}/SKILL.md`));
    const links = [...skill.content.matchAll(/\]\(((?:guides|platforms)\/[a-z-]+\.md)\)/g)].map((m) => m[1]);
    assert.ok(links.length > 0, id);
    for (const link of links) assert.ok(readFileSync(join(PLUGIN, `skills/${id}`, link), "utf8").length > 0, `${id}: ${link}`);
    // The body loads in full whenever the skill is used: rarely needed parts go to guides/.
    assert.ok(Buffer.byteLength(skill.content) < 10_000, `${id} body is ${Buffer.byteLength(skill.content)} bytes`);
    // The description shows in every session's skill list.
    assert.ok(skill.description.length < 260, `${id} description is ${skill.description.length} chars`);
  }
});

test("social-publish parses, links every platform file, and names the tools it relies on", () => {
  const skill = parseSkill(join(PLUGIN, "skills/social-publish/SKILL.md"));
  assert.equal(skill.name, "social-publish");
  assert.match(skill.description, /抖音/);
  assert.equal(skill.description.includes("\n"), false);
  const links = [...skill.content.matchAll(/\]\((platforms\/[a-z-]+\.md)\)/g)].map((m) => m[1]);
  const platforms = ["alipay", "baijiahao", "bilibili", "channels", "dayu", "douyin", "facebook", "hupu", "instagram", "kuaishou", "tiktok", "wechat-mp", "weibo", "xiaohongshu", "xueqiu", "youtube", "zhihu"];
  assert.deepEqual(links.sort(), platforms.map((p) => `platforms/${p}.md`));
  // Every platform file is linked from the table (none left out by mistake).
  assert.deepEqual(readdirSync(join(PLUGIN, "skills/social-publish/platforms")).sort(), platforms.map((p) => `${p}.md`));
  const dir = join(PLUGIN, "skills/social-publish");
  for (const link of links) {
    const text = readFileSync(join(dir, link), "utf8");
    // Every platform file names its publish page and its management page by URL, and how to sign in.
    assert.ok((text.match(/`https:\/\/[^`]+`/g) ?? []).length >= 2, `${link}: publish + manage URLs`);
    assert.match(text, /## 登录/, `${link}: sign-in section`);
    assert.match(text, /## 核对/, `${link}: check section`);
  }
  for (const name of ["browser_tab_open", "browser_tab_wait", "mcp__qiao__memory_recall", "sidebar-browser"]) assert.match(skill.content, new RegExp(name));
});

test("without the shell's variables nothing is registered", () => {
  const saved = [process.env.QIAO_BROWSER_API, process.env.QIAO_BROWSER_TOKEN];
  delete process.env.QIAO_BROWSER_API;
  delete process.env.QIAO_BROWSER_TOKEN;
  try {
    apply({ inject: () => assert.fail("injected without the shell") });
  } finally {
    if (saved[0] !== undefined) process.env.QIAO_BROWSER_API = saved[0];
    if (saved[1] !== undefined) process.env.QIAO_BROWSER_TOKEN = saved[1];
  }
});

test("with the shell's variables all seven tools and the skill register", () => {
  const saved = [process.env.QIAO_BROWSER_API, process.env.QIAO_BROWSER_TOKEN];
  process.env.QIAO_BROWSER_API = "http://127.0.0.1:1/browser";
  process.env.QIAO_BROWSER_TOKEN = "tok";
  const tools = [];
  const skills = [];
  const scope = {
    effect: (fn) => fn(),
    tools: { register: (tool) => { tools.push(tool.name); return () => {}; } },
    skills: { register: (skill) => skills.push(skill.name) },
  };
  try {
    const listening = [];
    apply({ inject: (_names, fn) => fn(scope), on: (name) => listening.push(name), get: () => undefined, logger: { warn: (m) => assert.fail(m) } });
    // session/event: which turns a schedule opened (lib/unattended.js); agent/pre-step: stale pages.
    assert.deepEqual(listening, ["session/event", "agent/pre-step"]);
  } finally {
    for (const [i, key] of ["QIAO_BROWSER_API", "QIAO_BROWSER_TOKEN"].entries()) {
      if (saved[i] === undefined) delete process.env[key];
      else process.env[key] = saved[i];
    }
  }
  assert.deepEqual(tools, TOOL_NAMES);
  assert.deepEqual(skills, ["sidebar-browser", "social-publish"]);
});

test("act can click by text or point and type into focus", async () => {
  const { tools, sent } = harness(() => ({ ok: true, value: { method: "native", target: "屏幕上的「上传图文」(130,110)", url: "https://a.com/", title: "A" } }));
  const value = await tools.browser_tab_act.execute({ action: "click", text: "上传图文" }, exec);
  assert.deepEqual(sent[0].body.args, { text: "上传图文" });
  assert.equal(tools.browser_tab_act.output.render({ action: "click" }, value)[0].text, "已点击 屏幕上的「上传图文」(130,110)（虚拟键鼠）。现在的页面：A — https://a.com/");
  await tools.browser_tab_act.execute({ action: "type", x: 10, y: 20, value: "你好" }, exec);
  assert.deepEqual(sent[1].body, { session: "s1", op: "type", args: { x: 10, y: 20, value: "你好" } });
  assert.equal(describeAction("type", { method: "human" }), "已打字（虚拟键鼠，放慢）");
  const props = tools.browser_tab_act.parameters.properties;
  assert.equal(props.x.type, "number");
  assert.ok(props.action.enum.includes("type"));
});

test("act can drag from one end to the other", async () => {
  const { tools, sent } = harness(() => ({ ok: true, value: { method: "human", from: "(40,60)", to: "(240,60)", url: "https://a.com/", title: "A" } }));
  const args = { action: "drag", from: { ref: "@e6" }, to: { x: 240, y: 60 }, steps: 10, durationMs: 600 };
  const value = await tools.browser_tab_act.execute(args, exec);
  assert.deepEqual(sent[0].body, { session: "s1", op: "drag", args: { from: { ref: "@e6" }, to: { x: 240, y: 60 }, steps: 10, durationMs: 600 } });
  assert.equal(tools.browser_tab_act.output.render({ action: "drag" }, value)[0].text, "已拖动 (40,60) → (240,60)（虚拟键鼠，放慢）。现在的页面：A — https://a.com/");
  const props = tools.browser_tab_act.parameters.properties;
  assert.ok(props.action.enum.includes("drag"));
  for (const end of [props.from, props.to]) {
    assert.equal(end.type, "object");
    assert.deepEqual(Object.keys(end.properties).sort(), ["ref", "x", "y"]);
    assert.match(end.description, /二选一/);
  }
  assert.equal(props.steps.type, "number");
  assert.equal(props.durationMs.type, "number");
  const step = tools.browser_tab_run.parameters.properties.steps.items.properties;
  assert.ok(step.op.enum.includes("drag"));
  assert.equal(step.from.type, "object");
});

test("upload follows the session's permission for files outside the workspace", async () => {
  const { mkdtempSync, writeFileSync, mkdirSync, realpathSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { uploadFiles, approveUpload } = await import(join(PLUGIN, "lib/tools.js"));
  const cwd = mkdtempSync(join(tmpdir(), "qiao-upload-"));
  writeFileSync(join(cwd, "cover.jpg"), "x");
  mkdirSync(join(cwd, "dir"));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "qiao-outside-")));
  writeFileSync(join(outside, "photo.png"), "p");
  const real = realpathSync(cwd);

  assert.deepEqual(uploadFiles(["cover.jpg"], cwd), { paths: [join(real, "cover.jpg")], outside: [] });
  assert.deepEqual(uploadFiles([join(outside, "photo.png")], cwd).outside, [join(outside, "photo.png")]);
  assert.throws(() => uploadFiles(["dir"], cwd), /不是文件/);
  assert.throws(() => uploadFiles(["nope.jpg"], cwd), /找不到文件/);
  assert.throws(() => uploadFiles(["cover.jpg"], undefined), /相对路径/);

  const session = { id: "s1", cwd };
  const exec = { agent: { session }, callId: "c1" };
  const asked = [];
  const approval = (policy, outcome) => ({ effectivePolicy: () => policy, request: async (req) => { asked.push(req); return outcome; } });

  // Inside the workspace: no question.
  assert.deepEqual(await approveUpload({ approval: approval("ask", "rejected"), exec, files: ["cover.jpg"], toolName: "t" }), [join(real, "cover.jpg")]);
  // Full access: anywhere, no question.
  assert.deepEqual(await approveUpload({ approval: approval("never", "rejected"), exec, files: [join(outside, "photo.png")], toolName: "t" }), [join(outside, "photo.png")]);
  assert.equal(asked.length, 0);
  // Otherwise the user is asked.
  assert.deepEqual(await approveUpload({ approval: approval("ask", "allowed-once"), exec, files: [join(outside, "photo.png")], toolName: "t" }), [join(outside, "photo.png")]);
  assert.equal(asked.length, 1);
  assert.match(asked[0].displayReason.zh, /工作目录外的文件/);
  await assert.rejects(approveUpload({ approval: approval("ask", "rejected"), exec, files: [join(outside, "photo.png")], toolName: "t" }), /没有同意/);
  await assert.rejects(approveUpload({ approval: undefined, exec, files: [join(outside, "photo.png")], toolName: "t" }), /没有审批渠道/);

  const { tools, sent } = harness(() => ({ ok: true, value: { ok: true, files: 1 } }));
  const value = await tools.browser_tab_act.execute({ action: "upload", ref: "@e11", files: ["cover.jpg"] }, exec);
  assert.deepEqual(sent[0].body.args, { ref: "@e11", files: [join(real, "cover.jpg")] });
  assert.equal(tools.browser_tab_act.output.render({ action: "upload" }, value)[0].text, "已上传 1 个文件");
  await assert.rejects(tools.browser_tab_run.execute({ steps: [{ op: "upload", ref: "@e1", files: [join(outside, "photo.png")] }] }, exec), /没有审批渠道/);
});

test("browser_tab_close closes the session's tab and says so", async () => {
  const { tools, sent } = harness(() => ({ ok: true, value: { closed: true } }));
  const value = await tools.browser_tab_close.execute({}, exec);
  assert.deepEqual(sent[0].body, { session: "s1", op: "close", args: {} });
  assert.deepEqual(tools.browser_tab_close.parameters.properties, {}, "close takes nothing");
  assert.deepEqual(tools.browser_tab_close.output.render({}, value), [
    { type: "text", text: "标签已关闭：页面已经结束，侧栏里那个标签也没了。还要用就重新 browser_tab_open。" },
  ]);
  assert.match(tools.browser_tab_close.description, /browser_tab_open/);
  assert.equal(describeAction("close", value), "已关闭标签");
  assert.ok(tools.browser_tab_run.parameters.properties.steps.items.properties.op.enum.includes("close"));
});

test("extract sends only selectors and renders one JSON row per line", async () => {
  const { tools, sent } = harness(() => ({ ok: true, value: { url: "https://a.com/", title: "A", found: 3, rows: [{ 标题: "一" }, { 标题: "二" }], truncated: true } }));
  const v = await tools.browser_tab_extract.execute({ list: ".item", fields: { 标题: "h3" }, maxRows: 2 }, { agent: { session: { id: "s1" } } });
  assert.deepEqual(sent.at(-1).body, { session: "s1", op: "extract", args: { list: ".item", fields: { 标题: "h3" }, maxRows: 2 } });
  assert.deepEqual(Object.keys(tools.browser_tab_extract.parameters.properties).sort(), ["fields", "list", "maxChars", "maxRows"]);
  const out = tools.browser_tab_extract.output.render({}, v)[0].text;
  assert.equal(out, 'A — https://a.com/\n匹配 3 行，取了 2 行（到上限截断了：调大 maxRows / maxChars，或翻页后再取）\n{"标题":"一"}\n{"标题":"二"}');
  assert.match(tools.browser_tab_extract.description, /不执行脚本/);
  const step = tools.browser_tab_run.parameters.properties.steps.items.properties;
  assert.ok(step.op.enum.includes("extract"));
  assert.ok(step.list && step.fields && step.maxRows);
  assert.match(describeAction("extract", v), /取了 2 行/);
});

test("the screenshot result says how to use the picture", () => {
  const { tools } = harness(() => ({ ok: true }));
  const render = tools.browser_tab_screenshot.output.render;
  assert.equal(render({}, { path: "/t/a.jpg", width: 2752, height: 2154, marked: 12, scale: 2 })[0].text,
    "截图已保存：/t/a.jpg（2752×2154 像素）\n图上框出了 12 个可操作的元素，标的是引用号：用 ref 操作（如 @e17）。\n截图 2 个像素 = 1 个 CSS 像素：要按坐标点时，把图上的坐标除以 2。");
  assert.match(render({}, { path: "/t/a.jpg", width: 10, height: 10, marked: 0, scale: 1 })[0].text, /一一对应/);
});

test("a publish click asks the user first", async () => {
  const { createTools, confirmPublish } = await import(join(PLUGIN, "lib/tools.js"));
  const asked = [];
  const sent = [];
  const make = (outcome) =>
    Object.fromEntries(
      createTools({
        api: "http://x/browser",
        token: "t",
        approval: () => ({ request: async (req) => (asked.push(req), outcome) }),
        fetch: async (_u, init) => {
          const body = JSON.parse(init.body);
          if (body.op === "ping") return { status: 200, json: async () => ({ ok: true, value: {} }) };
          sent.push(body);
          const value = body.args.confirmed ? { method: "human" } : { confirm: { label: "发布", title: "小红书创作服务平台", url: "https://creator.xiaohongshu.com/publish" } };
          return { status: 200, json: async () => ({ ok: true, value }) };
        },
      }).map((t) => [t.name, t]),
    );

  const yes = make("allowed-once");
  assert.deepEqual(await yes.browser_tab_act.execute({ action: "click", ref: "@e9" }, { agent: { session: { id: "s1" } }, callId: "c1" }), { method: "human" });
  assert.deepEqual(sent.map((b) => b.args.confirmed ?? false), [false, true]);
  assert.match(asked[0].displayReason.zh, /点「发布」：发布 \/ 提交后收不回/);

  sent.length = 0;
  const no = make("rejected");
  await assert.rejects(no.browser_tab_act.execute({ action: "click", ref: "@e9" }, { agent: { session: { id: "s1" } } }), /没有同意点「发布」/);
  assert.equal(sent.length, 1, "a refused publish is not clicked");

  await assert.rejects(confirmPublish({ approval: undefined, exec: { agent: {} }, confirm: { label: "提交" } }), /没有审批渠道/);

  // Full access (approval policy never): publish and delete click without a card; payment is still not clicked.
  const never = { effectivePolicy: () => "never", request: async () => assert.fail("no card under full access") };
  const fullExec = { agent: { session: { id: "s1" } } };
  await confirmPublish({ approval: never, exec: fullExec, confirm: { label: "删除" } });
  await confirmPublish({ approval: never, exec: fullExec, confirm: { label: "发布" } });
  await assert.rejects(confirmPublish({ approval: never, exec: fullExec, confirm: { label: "立即支付" } }), /付款由用户自己来/);
  await assert.rejects(confirmPublish({ approval: never, exec: fullExec, confirm: { label: "Checkout" } }), /付款由用户自己来/);

  // A batch the user confirmed in a workbench (qiao.outwardGrants) clicks without a card; payment never goes through a grant.
  const ask = { request: async () => assert.fail("granted publish asks no card") };
  const okGrants = { allow: ({ session, url }) => session === "s1" && url.startsWith("https://creator.douyin.com") };
  await confirmPublish({ approval: ask, exec: fullExec, confirm: { label: "发布", url: "https://creator.douyin.com/x" }, grants: okGrants });
  // Only publish-type buttons use a grant: delete / send / cancel account on the same site still ask.
  for (const label of ["删除作品", "发送", "注销账号", "Delete", "撤销发布", "撤销定时发布", "Unpublish", "发布评论", "发表评论", "取消发布"]) {
    const asks = [];
    await confirmPublish({ approval: { request: async (r) => (asks.push(r), "allowed-once") }, exec: fullExec, confirm: { label, url: "https://creator.douyin.com/x" }, grants: { allow: () => assert.fail(`${label} must not use a grant`) } });
    assert.equal(asks.length, 1, label);
  }
  await confirmPublish({ approval: ask, exec: fullExec, confirm: { label: "立即投稿", url: "https://creator.douyin.com/x" }, grants: okGrants });
  const asked2 = [];
  await confirmPublish({ approval: { request: async (r) => (asked2.push(r), "allowed-once") }, exec: fullExec, confirm: { label: "发布", url: "https://member.bilibili.com/x" }, grants: okGrants });
  assert.equal(asked2.length, 1, "not granted: ask as before");
  await assert.rejects(confirmPublish({ approval: { request: async () => "rejected" }, exec: fullExec, confirm: { label: "立即支付", url: "https://creator.douyin.com/x" }, grants: { allow: () => assert.fail("payment never asks grants") } }), /没有同意/);

  // With several profiles the card says which account publishes.
  const cards = [];
  await confirmPublish({
    approval: { request: async (req) => (cards.push(req), "allowed-once") },
    exec: { agent: {} },
    confirm: { label: "发布", title: "小红书", url: "https://x/", profile: "小号" },
  });
  assert.match(cards[0].displayReason.zh, /^用「小号」在「小红书 — https:\/\/x\/」点「发布」/);
  assert.match(cards[0].reason, /as profile "小号"/);
});

test("the session's working directory comes from its header", async () => {
  const { sessionCwd } = await import(join(PLUGIN, "lib/tools.js"));
  assert.equal(sessionCwd({ agent: { session: { header: { cwd: "/w" } } } }), "/w");
  assert.equal(sessionCwd({ agent: { session: { cwd: "/old" } } }), "/old");
  assert.equal(sessionCwd({}), undefined);
});


// 2026-11-16 feedback: with the shell wedged every browser_tab_* waited out
// dsh's 200 s and said only "tool call timed out". Now a dead shell fails in
// seconds, a stuck call before dsh's limit, both saying what to do.
function hanging(onCall) {
  return (_url, init) => {
    onCall?.(JSON.parse(init.body));
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
  };
}

test("a shell that does not answer the ping fails fast with advice", async () => {
  const ops = [];
  const tools = Object.fromEntries(
    createTools({ api: "http://x/browser", token: "t", fetch: hanging((b) => ops.push(b.op)), pingTimeoutMs: 30 }).map((t) => [t.name, t]),
  );
  const started = Date.now();
  await assert.rejects(tools.browser_tab_open.execute({ url: "https://a.com/" }, exec), (err) => err.message === SHELL_DOWN_ERROR);
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual(ops, ["ping"], "the real call is not sent to a dead shell");
  assert.match(SHELL_DOWN_ERROR, /退出 Qiao/);
  assert.match(SHELL_DOWN_ERROR, /定时任务/);
});

test("a refused connection reads as the shell being down", async () => {
  const fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const tools = Object.fromEntries(createTools({ api: "http://x/browser", token: "t", fetch }).map((t) => [t.name, t]));
  await assert.rejects(tools.browser_tab_observe.execute({}, exec), (err) => err.message === SHELL_DOWN_ERROR);
});

test("a call the shell never answers stops before dsh's limit with advice", async () => {
  const fetch = (url, init) =>
    JSON.parse(init.body).op === "ping" ? Promise.resolve({ status: 200, json: async () => ({ ok: true, value: {} }) }) : hanging()(url, init);
  const tools = Object.fromEntries(createTools({ api: "http://x/browser", token: "t", fetch, callTimeoutMs: 30 }).map((t) => [t.name, t]));
  await assert.rejects(tools.browser_tab_observe.execute({}, exec), (err) => err.message === SHELL_STUCK_ERROR);
});

test("the user stopping the turn is not reported as a dead shell", async () => {
  const ctl = new AbortController();
  const tools = Object.fromEntries(createTools({ api: "http://x/browser", token: "t", fetch: hanging() }).map((t) => [t.name, t]));
  const run = tools.browser_tab_observe.execute({}, { ...exec, signal: ctl.signal });
  ctl.abort(new Error("stopped"));
  await assert.rejects(run, (err) => err.message === "stopped");
});

// 2026-11-26: only a turn a schedule opened goes without asking; a background page alone does not.
test("unattended is sent only for turns a schedule opened", async () => {
  const { createUnattended } = await import(join(PLUGIN, "lib/unattended.js"));
  const u = createUnattended();
  const s = { id: "s1" };
  const msg = (kind, text = "x") => ({ type: "user/message", data: { source: { kind }, content: [{ type: "text", text }] } });
  u.note(s, { type: "turn/start" });
  u.note(s, msg("user"));
  assert.equal(u.is("s1"), false);
  u.note(s, { type: "turn/start" });
  u.note(s, msg("schedule", "[SCHEDULE REMINDER]\nreminder_prompt_json: \"发一篇\""));
  assert.equal(u.is("s1"), true);
  u.note(s, msg("runtime-context"));
  assert.equal(u.is("s1"), true, "host notes inside the turn do not change it");
  u.note(s, msg("user"));
  assert.equal(u.is("s1"), false, "the user said something: someone is there");
  u.note(s, { type: "turn/start" });
  u.note(s, msg("schedule", "[SCHEDULE CHANGE] 用户改了日程"));
  assert.equal(u.is("s1"), false, "a schedule change notice is not a scheduled run");
  u.note(s, { type: "turn/start" });
  u.note(s, msg("bot"));
  assert.equal(u.is("s1"), false, "work another Bot handed over still asks");

  const sent = [];
  const fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.op === "ping") return { status: 200, json: async () => ({ ok: true, value: { pong: true } }) };
    sent.push(body);
    return { status: 200, json: async () => ({ ok: true, value: { method: "human" } }) };
  };
  let on = false;
  const tools = Object.fromEntries(createTools({ api: "http://127.0.0.1:1/browser", token: "tok", fetch, unattended: (id) => on && id === "s1" }).map((t) => [t.name, t]));
  await tools.browser_tab_act.execute({ action: "click", ref: "e1" }, exec);
  await tools.browser_tab_run.execute({ steps: [{ op: "click", ref: "e1" }] }, exec);
  on = true;
  await tools.browser_tab_act.execute({ action: "click", ref: "e1" }, exec);
  await tools.browser_tab_run.execute({ steps: [{ op: "click", ref: "e1" }] }, exec);
  assert.deepEqual(sent.map((b) => b.args.unattended ?? false), [false, false, true, true]);
});


test("a Bot's Session sends its Bot's page key and where it is; other Sessions send none", async () => {
  const sent = [];
  const fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.op === "ping") return { status: 200, json: async () => ({ ok: true, value: { pong: true } }) };
    sent.push(body);
    return { status: 200, json: async () => ({ ok: true, value: { url: "https://a.com/", title: "A", text: "url: https://a.com/\n" } }) };
  };
  const browserOf = (id) => (id === "chat-1" ? { key: "bot:b1", place: "私聊" } : id === "seat-1" ? { key: "bot:b1", place: "群「周报」" } : null);
  const tools = Object.fromEntries(createTools({ api: "http://x/browser", token: "t", fetch, browserOf }).map((t) => [t.name, t]));
  for (const id of ["chat-1", "seat-1", "s1"]) await tools.browser_tab_observe.execute({}, { agent: { session: { id } } });
  assert.deepEqual(sent.map((b) => [b.session, b.key, b.place]), [
    ["chat-1", "bot:b1", "私聊"],
    ["seat-1", "bot:b1", "群「周报」"],
    ["s1", undefined, undefined],
  ]);
});

test("by default the page key comes from qiao-bot's bridge", () => {
  const mark = Symbol.for("qiao.bot");
  const before = globalThis[mark];
  try {
    delete globalThis[mark];
    assert.equal(botBrowserOf("seat-1"), null, "no Bot mode: no key");
    globalThis[mark] = { browserKeyOf: (id) => (id === "seat-1" ? "bot:b1" : undefined), browserPlaceOf: (id) => (id === "seat-1" ? "群「周报」" : undefined) };
    assert.deepEqual(botBrowserOf("seat-1"), { key: "bot:b1", place: "群「周报」" });
    assert.equal(botBrowserOf("s1"), null);
  } finally {
    if (before === undefined) delete globalThis[mark];
    else globalThis[mark] = before;
  }
});
