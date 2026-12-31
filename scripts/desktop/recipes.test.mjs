// 做法（recipe）：常用应用的现成做法匹配得上、不误伤别的应用；给模型看的字数有上限；聊天类做法已经在会话里就不再搜。
//   cd /Volumes/Work/qiao-cua-recipes && vendor/dsh/node --test scripts/desktop/recipes.test.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { BUILTIN_RECIPES, recipesFor, forModel, recipesForApp, recipeNote, inChat, chatInput } = await import(join(PLUGIN, "lib/recipes.js"));
const { checkPack, mergeRecipes } = await import(join(PLUGIN, "lib/pack.js"));
const { parseLine, parseScript } = await import(join(PLUGIN, "lib/commands.js"));
const { parseTree } = await import(join(PLUGIN, "lib/tree.js"));
const { createRunner, createAgentState } = await import(join(PLUGIN, "lib/run.js"));

const pack = checkPack(JSON.parse(await readFile(join(PLUGIN, "packs/desktop-recipes.json"), "utf8"))).pack;
const ALL = mergeRecipes({ packs: [pack], builtin: BUILTIN_RECIPES });
// play 的只给宿主回放，不进模型的上下文
const ids = (text) => forModel(recipesFor(text, ALL)).map((r) => r.id).sort();

// 每个应用：一句用户会说的话 → 只应该带出这个应用的做法；bundle id → 操作这个应用时带出的做法。
const APPS = [
  { say: "在访达里找下载文件夹里最新的文件", app: { name: "访达", bundleId: "com.apple.finder" }, want: ["finder.downloads-newest", "finder.notes"] },
  { say: "open Finder and make a new folder", app: { name: "Finder", bundleId: "com.apple.finder" }, want: ["finder.downloads-newest", "finder.notes"] },
  { say: "用 Safari 搜一下明天的天气", app: { name: "Safari浏览器", bundleId: "com.apple.Safari" }, want: ["safari.open"] },
  { say: "在备忘录里记一下：周五交报告", app: { name: "备忘录", bundleId: "com.apple.Notes" }, want: ["notes.new-blank", "notes.new-note"] },
  { say: "加一条提醒事项：明早买牛奶", app: { name: "提醒事项", bundleId: "com.apple.reminders" }, want: ["reminders.new"] },
  { say: "在日历上看看下周三有什么安排", app: { name: "日历", bundleId: "com.apple.iCal" }, want: ["calendar.notes"] },
  { say: "打开系统设置把蓝牙关了", app: { name: "系统设置", bundleId: "com.apple.systempreferences" }, want: ["system-settings.notes"] },
  { say: "在微信里给同事发一句：收到", app: { name: "微信", bundleId: "com.tencent.xinWeChat" }, want: ["wechat.send-message"] },
  { say: "用飞书给项目群发个通知", app: { name: "飞书", bundleId: "com.bytedance.macos.feishu" }, want: ["feishu.send-message"] },
];

test("每个常用应用至少有一条做法：用户提到它、或者正在操作它时都带得出来，而且只带它自己的", () => {
  for (const a of APPS) {
    assert.deepEqual(ids(a.say), a.want, a.say);
    assert.deepEqual(forModel(recipesForApp(a.app, ALL)).map((r) => r.id).sort(), a.want, a.app.name);
    assert.deepEqual(forModel(recipesForApp({ name: "随便什么", bundleId: a.app.bundleId }, ALL)).map((r) => r.id).sort(), a.want, a.app.bundleId);
  }
});

test("不误伤：没提到应用的话、名字里只是含着这几个字的，不带做法", () => {
  for (const text of ["把这个表格整理一下", "release notes 写一下", "帮我想想周末做什么", "设置一个五分钟的计时器提醒我", "在企业微信里给同事发消息"]) {
    const hit = ids(text).filter((id) => !/^clock\./.test(id));
    assert.deepEqual(hit, [], text);
  }
  // 两个应用都提到才带两份
  assert.deepEqual(ids("把访达里的截图用微信发给同事"), ["finder.downloads-newest", "finder.notes", "wechat.send-message"]);
});

test("做法里的指令都合法，快捷键优先：访达去下载用 cmd+opt+l（12-20 按成 cmd+shift+l 进了「最近使用」），不按位置点", () => {
  for (const r of ALL) {
    for (const line of r.commands) {
      const c = parseLine(line.replace(/\{[^}]+\}/g, "x"));
      assert.ok(c && !c.error, `${r.id}: ${line}`);
      assert.ok(!c.point, `${r.id} 按位置点：${line}`);
    }
  }
  const newest = ALL.find((r) => r.id === "finder.downloads-newest");
  assert.equal(newest.commands[0], "key cmd+opt+l");
  const finder = ALL.find((r) => r.id === "finder.notes");
  assert.match(finder.notes[0], /下载 cmd\+opt\+l（不是 cmd\+shift\+l）/);
  assert.match(finder.notes.join("\n"), /cmd\+shift\+g/);
  // 系统设置：开关用 check / uncheck，确认框点同意的按钮、不点取消
  const settings = ALL.find((r) => r.id === "system-settings.notes").notes.join("\n");
  assert.match(settings, /check 开关名 \/ uncheck 开关名/);
  assert.match(settings, /不要点「取消」/);
});

test("给模型看的字数：只有匹配上的应用才给，每个应用一段有上限", (t) => {
  // 没提到应用：一个字都不加
  assert.equal(recipeNote(recipesFor("帮我把这段话翻译成英文", ALL)), "");
  const sizes = [];
  const bundles = [...new Set(APPS.map((a) => a.app.bundleId))];
  for (const b of bundles) {
    const note = recipeNote(recipesForApp({ name: "", bundleId: b }, ALL));
    sizes.push(`${b} ${note.length}`);
    assert.ok(note.length > 0 && note.length <= 900, `${b}：${note.length} 字`);
  }
  t.diagnostic(`每个应用的做法说明字数：${sizes.join("，")}`);
  t.diagnostic(`全部做法加起来 ${recipeNote(ALL).length} 字（只是总量，不会一起发）`);
});

// ── skip N if 会话 = X ───────────────────────────────────────────────────
test("skip 的写法：skip 5 if 会话 = 张三；写错了整批不做", () => {
  assert.deepEqual(parseLine("skip 5 if 会话 = 张三"), { raw: "skip 5 if 会话 = 张三", verb: "skip", count: 5, chat: "张三" });
  assert.equal(parseLine("skip 3 if chat = 「项目 群」").chat, "项目 群");
  for (const bad of ["skip 张三", "skip 0 if 会话 = 张三", "skip 5 if 会话 =", "skip 5 会话 = 张三"]) assert.ok(parseLine(bad).error, bad);
  assert.equal(parseScript("skip 2 if 会话 = 张三\nkey cmd+1").errors.length, 0);
});

test("inChat：只认完全一样的会话名（窗口标题、输入框的名字和提示字、聊天区顶部最上面的字）", () => {
  const tree = (lines, win = { windowId: "w1", title: "微信", bounds: { x: 0, y: 0, width: 1000, height: 800 } }) =>
    ({ ...parseTree(lines.join("\n")), windows: [win], focusedWindowId: "w1", readWindowId: "w1" });
  // 微信：输入框叫会话名
  assert.equal(inChat(tree(['- [1] AXWindow "微信"', '  - [2] AXTextArea "张三" valueWritable=true']), "张三"), true);
  assert.equal(inChat(tree(['- [1] AXWindow "微信"', '  - [2] AXTextArea "张三丰" valueWritable=true']), "张三"), false);
  assert.equal(inChat(tree(['- [1] AXWindow "微信"', '  - [2] AXTextArea "张三" valueWritable=true']), "张三丰"), false);
  // 飞书：输入框提示字「发送给 X」
  assert.equal(inChat(tree(['- [1] AXWindow "飞书"', '  - [2] AXTextArea "发送给 项目群" valueWritable=true']), "项目群"), true);
  assert.equal(inChat(tree(['- [1] AXWindow "飞书"', '  - [2] AXTextArea placeholder="发送给 项目群二组"']), "项目群"), false);
  // 搜索框里留着的字不算
  assert.equal(inChat(tree(['- [1] AXWindow "微信"', '  - [2] AXTextField subrole=AXSearchField "张三" = "张三"']), "张三"), false);
  assert.equal(inChat(tree(['- [1] AXWindow "微信"', '  - [2] AXTextField subrole=AXSearchField "搜索" = "张三"']), "张三"), false);
  // 单独的会话窗口：标题就是会话名；标题和应用名一样的不算
  assert.equal(inChat(tree(['- [1] AXWindow "张三"'], { windowId: "w1", title: "张三" }), "张三"), true);
  assert.equal(inChat(tree(['- [1] AXWindow "微信"'], { windowId: "w1", title: "微信" }), "微信", ["微信"]), false);
  // 聊天区顶部：右边那块最上面的字
  const header = (rows) => tree(['- [1] AXWindow "聊天"', ...rows]);
  assert.equal(inChat(header(['  - AXStaticText = "张三" bounds=[400,20,120,24]', '  - AXStaticText = "李四" bounds=[80,80,200,40]']), "张三"), true);
  // 左边会话列表里的「张三」不算
  assert.equal(inChat(header(['  - AXStaticText = "项目群" bounds=[400,20,120,24]', '  - AXStaticText = "张三" bounds=[80,80,200,40]']), "张三"), false);
  // 群里第一条消息上面的发言人名字不算（上面还有群名）
  assert.equal(inChat(header(['  - AXStaticText = "项目群" bounds=[400,20,120,24]', '  - AXStaticText = "张三" bounds=[400,90,60,20]']), "张三"), false);
  // 离上沿太远的不算
  assert.equal(inChat(header(['  - AXStaticText = "张三" bounds=[400,300,120,24]']), "张三"), false);
  assert.equal(inChat(null, "张三"), false);
  assert.equal(inChat(tree(['- [1] AXTextArea "张三"']), ""), false);
});

// ── 端到端：照微信的现成做法发消息 ─────────────────────────────────────────
/** 只够这几个测试用的假微信：搜索框、输入框（名字是当前会话）、发出去的消息。 */
function fakeChat(current, opts = {}) {
  const search = { role: "AXTextField", sub: "AXSearchField", name: "搜索", value: "" };
  // opts.focus = "search"：焦点一开始在搜索框；opts.stuck：点输入框焦点不过去；opts.onState：每次读界面时调一下（测试改界面用）。
  const input = { role: "AXTextArea", name: current, value: "", focused: opts.focus !== "search" };
  if (opts.focus === "search") search.focused = true;
  const app = { nodes: [{ role: "AXWindow", name: "微信" }, search, input], sent: [], calls: [], snapshot: 0, ids: new Map(), focus: opts.focus === "search" ? search : input, searched: false };
  const focus = (n) => { if (app.focus) app.focus.focused = false; app.focus = n; n.focused = true; };
  const render = () => {
    app.snapshot += 1;
    app.ids = new Map();
    return app.nodes.map((n, i) => {
      app.ids.set(String(i + 1), n);
      let line = `${i ? "  " : ""}- [${i + 1}] ${n.role}`;
      if (n.sub) line += ` subrole=${n.sub}`;
      if (n.focused) line += " focused";
      if (/TextField|TextArea/.test(n.role)) line += " valueWritable=true";
      if (n.name) line += ` ${JSON.stringify(n.name)}`;
      if (n.value !== undefined) line += n.value === "" ? ' value=""' : ` = ${JSON.stringify(n.value)}`;
      return line;
    }).join("\n");
  };
  app.call = async (method, params) => {
    app.calls.push({ method, ...params });
    switch (method) {
      case "getApp": return { appHandle: "app-1", name: params.selector, running: true };
      case "listWindows": return [{ windowId: "w1", appName: "微信", title: "微信", bounds: { x: 0, y: 0, width: 1000, height: 800 }, isOnScreen: true, onCurrentSpace: true }];
      case "show": case "activate": return { dispatched: true, foregroundChanged: true, windowId: "w1" };
      case "getState": opts.onState?.(app); return { appHandle: "app-1", windowId: params.windowId ?? null, focusedWindowId: "w1", snapshotId: `s${app.snapshot + 1}`, tree: render(), windows: [{ windowId: "w1", title: "微信", bounds: { x: 0, y: 0, width: 1000, height: 800 } }], truncated: false };
      case "setValue": {
        const n = app.ids.get(params.elementId);
        n.value = String(params.value);
        if (n === search) app.searched = true;
        return { dispatched: true };
      }
      case "invoke": case "click": {
        const n = app.ids.get(params.elementId);
        if (n && /TextField|TextArea/.test(n.role) && !(opts.stuck && n === input)) focus(n);
        return { dispatched: true };
      }
      case "typeText":
        app.focus.value += params.text;
        if (app.focus === search) app.searched = true;
        return { dispatched: true };
      case "pressKey":
        if (params.key === "a" && (params.modifiers ?? []).length) { app.focus.value = ""; return { dispatched: true }; }
        if (params.key === "return" && search.value) { input.name = search.value; search.value = ""; focus(input); }
        else if (params.key === "return" && input.value) { app.sent.push({ to: input.name, text: input.value }); app.nodes.push({ role: "AXStaticText", value: input.value }); input.value = ""; }
        return { dispatched: true };
      default: return { dispatched: true };
    }
  };
  return app;
}

async function sendBy(app, who, text) {
  const clock = { t: 0 };
  const r = createRunner({ call: app.call, now: () => clock.t, sleep: async (ms) => { clock.t += ms; } });
  const state = createAgentState();
  await r.run(state, { op: "observe", app: "微信" });
  const wx = BUILTIN_RECIPES.find((x) => x.id === "wechat.send-message");
  const commands = wx.commands.map((c) => c.replaceAll("{联系人}", who).replaceAll("{内容}", text)).join("\n");
  return r.run(state, { op: "act", app: "微信", commands });
}

const searched = (app) => app.searched;

test("当前会话就是要找的人：不搜索，直接打字发送", async () => {
  const app = fakeChat("张三");
  const out = await sendBy(app, "张三", "明天开会");
  assert.match(out.text, /✓ skip 5 if 会话 = 张三（已经在「张三」的会话里，跳过下面 5 行）/);
  assert.equal(searched(app), false);
  assert.ok(!app.calls.some((c) => c.method === "pressKey" && c.key === "1"), "没按 cmd+1");
  assert.deepEqual(app.sent, [{ to: "张三", text: "明天开会" }]);
});

test("当前会话是别人：照旧搜索", async () => {
  const app = fakeChat("李四");
  const out = await sendBy(app, "张三", "明天开会");
  assert.match(out.text, /✓ skip 5 if 会话 = 张三（当前不是这个会话，照常往下做）/);
  assert.equal(searched(app), true);
  assert.deepEqual(app.sent, [{ to: "张三", text: "明天开会" }]);
});

test("会话名只是相近（「张三丰」和「张三」）：照旧搜索，不发给张三丰", async () => {
  const app = fakeChat("张三丰");
  await sendBy(app, "张三", "明天开会");
  assert.equal(searched(app), true);
  assert.deepEqual(app.sent, [{ to: "张三", text: "明天开会" }]);
});

// ── 复审：已经在会话里判断错了会发错人 ─────────────────────────────────────
const chatTree = (lines, win = { windowId: "w1", title: "聊天", bounds: { x: 0, y: 0, width: 1000, height: 800 } }) =>
  ({ ...parseTree(lines.join("\n")), windows: [win], focusedWindowId: "w1", readWindowId: "w1" });

test("inChat 规则 3：会话名那一行没有位置时，不把第一条消息的发言人当成会话名", () => {
  // 群名读不到位置，消息列表里第一条消息的发言人「张三」最靠上
  assert.equal(inChat(chatTree([
    '- [1] AXWindow "聊天"',
    '  - AXStaticText = "项目群"',
    '  - AXScrollArea bounds=[300,60,700,600]',
    '    - AXList bounds=[300,60,700,600]',
    '      - AXRow bounds=[300,70,700,60]',
    '        - AXStaticText = "张三" bounds=[400,70,60,20]',
  ]), "张三"), false);
  // 消息没放在列表里（平铺）也一样：前面有一行没位置的字，拿不准
  assert.equal(inChat(chatTree([
    '- [1] AXWindow "聊天"',
    '  - AXStaticText = "项目群"',
    '  - AXStaticText = "张三" bounds=[400,70,60,20]',
  ]), "张三"), false);
  // 消息列表里的字（发言人、时间）按结构排除：就算列表里只有它、位置也靠上
  assert.equal(inChat(chatTree([
    '- [1] AXWindow "聊天"',
    '  - AXScrollArea bounds=[300,10,700,600]',
    '    - AXStaticText = "张三" bounds=[400,20,60,20]',
  ]), "张三"), false);
  // 真正的会话名有位置、不在消息列表里：照认
  assert.equal(inChat(chatTree([
    '- [1] AXWindow "聊天"',
    '  - AXStaticText = "张三" bounds=[400,20,120,24]',
    '  - AXScrollArea bounds=[300,60,700,600]',
    '    - AXList bounds=[300,60,700,600]',
    '      - AXRow bounds=[300,70,700,60]',
    '        - AXStaticText = "李四" bounds=[400,70,60,20]',
  ]), "张三"), true);
  // 网页做的应用：整页网页本身就在滚动区里，网页以内不在列表里的会话名照认
  assert.equal(inChat(chatTree([
    '- [1] AXWindow "聊天"',
    '  - AXScrollArea bounds=[0,0,1000,800]',
    '    - AXWebArea bounds=[0,0,1000,800]',
    '      - AXStaticText = "张三" bounds=[400,20,120,24]',
  ]), "张三"), true);
});

test("inChat 规则 3：滚到顶栏下面、被裁掉的消息行不算，也不拿来比谁在最上面", () => {
  // 「张三」这一行在外层（消息区）上沿以上：被顶栏挡着；真正的会话名是「项目群」
  assert.equal(inChat(chatTree([
    '- [1] AXWindow "聊天"',
    '  - AXStaticText = "项目群" bounds=[400,20,120,24]',
    '  - AXGroup bounds=[300,60,700,600]',
    '    - AXStaticText = "张三" bounds=[400,5,60,20]',
  ]), "张三"), false);
  // 被裁掉的行挡不住真正的会话名
  assert.equal(inChat(chatTree([
    '- [1] AXWindow "聊天"',
    '  - AXStaticText = "项目群" bounds=[400,20,120,24]',
    '  - AXGroup bounds=[300,60,700,600]',
    '    - AXStaticText = "张三" bounds=[400,5,60,20]',
  ]), "项目群"), true);
});

test("inChat 规则 2：输入框要能写；焦点在某个能打字的框里时只认那一个", () => {
  // 只读的消息气泡（AXTextArea、不可写）名字是「张三」：不算
  assert.equal(inChat(chatTree(['- [1] AXWindow "微信"', '  - [2] AXTextArea "张三"']), "张三"), false);
  assert.equal(inChat(chatTree(['- [1] AXWindow "微信"', '  - [2] AXTextArea "张三" valueWritable=false']), "张三"), false);
  assert.equal(inChat(chatTree(['- [1] AXWindow "飞书"', '  - [2] AXTextArea placeholder="发送给 项目群"']), "项目群"), false);
  // 焦点在另一个能打字的框里：不认没焦点的那个
  assert.equal(inChat(chatTree(['- [1] AXWindow "微信"', '  - [2] AXTextArea focused valueWritable=true "李四"', '  - [3] AXTextArea valueWritable=true "张三"']), "张三"), false);
  assert.equal(inChat(chatTree(['- [1] AXWindow "微信"', '  - [2] AXTextArea focused valueWritable=true "张三"', '  - [3] AXTextArea valueWritable=true "李四"']), "张三"), true);
  // 焦点在搜索框里不算「在别的框里」：照认会话输入框
  assert.equal(inChat(chatTree(['- [1] AXWindow "微信"', '  - [2] AXTextField subrole=AXSearchField focused valueWritable=true "搜索"', '  - [3] AXTextArea valueWritable=true "张三"']), "张三"), true);
});

test("chatInput：找要放焦点的会话输入框，分不清回 null", () => {
  const t1 = chatTree(['- [1] AXWindow "微信"', '  - [2] AXTextField subrole=AXSearchField focused valueWritable=true "搜索"', '  - [3] AXTextArea valueWritable=true "张三"']);
  assert.equal(chatInput(t1, "张三")?.id, "3");
  assert.equal(chatInput(t1, "李四"), null);
  // 顶部会话名认出来、只有一个能打字的框：就是它
  const t2 = chatTree(['- [1] AXWindow "聊天"', '  - AXStaticText = "张三" bounds=[400,20,120,24]', '  - [5] AXTextArea valueWritable=true bounds=[300,700,700,80]']);
  assert.equal(chatInput(t2, "张三")?.id, "5");
  // 有两个能打字的框、都没焦点：分不清
  const t3 = chatTree(['- [1] AXWindow "聊天"', '  - AXStaticText = "张三" bounds=[400,20,120,24]', '  - [5] AXTextArea valueWritable=true bounds=[300,700,700,80]', '  - [6] AXTextArea valueWritable=true bounds=[300,600,700,80]']);
  assert.equal(chatInput(t3, "张三"), null);
});

test("跳过搜索时焦点在搜索框里：宿主先把焦点放进会话输入框，字不打进搜索框", async () => {
  const app = fakeChat("张三", { focus: "search" });
  const out = await sendBy(app, "张三", "明天开会");
  assert.match(out.text, /跳过下面 5 行/);
  assert.equal(searched(app), false);
  assert.deepEqual(app.sent, [{ to: "张三", text: "明天开会" }]);
});

test("焦点放不进会话输入框：不跳过，照旧搜索", async () => {
  const app = fakeChat("张三", { focus: "search", stuck: true });
  const out = await sendBy(app, "张三", "明天开会");
  assert.match(out.text, /光标没能放进这个会话的输入框，照常往下做/);
  assert.equal(searched(app), true);
  assert.deepEqual(app.sent, [{ to: "张三", text: "明天开会" }]);
});

test("被跳过的行不算「上一行」：跳过的 fill 之后的 wait 不按「刚打过字」提前结束", async () => {
  // 等的时候界面动了一下，之后不再动。上一行真打过字时焦点还在输入框里就算等好了；fill 被跳过了，没打过字，要等满。
  const clock = { t: 0 };
  let armed = null;
  let changed = false;
  let typedAt = null;
  const app = fakeChat("张三", { onState: (a) => { if (armed !== null && !changed && clock.t > armed) { changed = true; a.nodes.push({ role: "AXStaticText", value: "对方正在输入" }); } } });
  const call = async (method, params) => { if (method === "typeText" && armed !== null && typedAt === null) typedAt = clock.t; return app.call(method, params); };
  const r = createRunner({ call, now: () => clock.t, sleep: async (ms) => { clock.t += ms; } });
  const state = createAgentState();
  await r.run(state, { op: "observe", app: "微信" });
  armed = clock.t;
  const out = await r.run(state, { op: "act", app: "微信", commands: "skip 1 if 会话 = 张三\nfill 搜索 = 张三\nwait 2s\ntype 你好" });
  assert.match(out.text, /跳过下面 1 行/);
  assert.equal(searched(app), false);
  assert.ok(changed, "等的时候界面动过");
  assert.ok(typedAt !== null && typedAt - armed >= 2000, `等满 2 秒再打字（实际 ${typedAt - armed} ms）`);
});
