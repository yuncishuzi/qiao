// 动作之后弹出来、控件树里读不出内容的小窗口（自绘的色板、菜单、下拉）：看它自己的画面，下一下点在它上面。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/popup-sight.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop");
const { createRunner, createAgentState } = await import(join(PLUGIN, "lib/run.js"));

/** 读到的一行字（截图像素，每点 2 像素）。 */
const word = (text, x, y, h = 28) => { const ch = [...text].map((_, i) => [x + i * h, y, h, h]); return { t: text, c: 0.99, b: [x, y, ch.length * h, h], ch }; };

const MAIN = { x: 100, y: 60, width: 1000, height: 700 };
const PALETTE = { windowId: "9", title: "", bounds: { x: 420, y: 190, width: 249, height: 294 }, isOnScreen: true };
const HOLLOW_TREE = '- [0] AXWindow subrole=AXDialog actions=["Raise"]';

/**
 * 假的文字处理应用：点「字体颜色」弹出 pops 里的窗口，焦点留在主窗口。点弹窗：记下位置，closeOnPick 时关掉。
 * words：窗口号 → 画面上的字。
 */
function rig({ pops = [PALETTE], words = {}, trees = {}, focusPop = false, closeOnPick = true, behind = false, softWorks = true, frontKills = false, pixels = null, blank = () => false, see = true, screenshot = true, platform = "macos", failShot = false, extra = [] } = {}) {
  const app = { behind, pressed: [], logs: [], open: [], clicks: [], shots: [], reads: [], color: "黑色", snap: 0, onPick: null };
  const windows = () => [{ windowId: "1", title: "报告.docx", bounds: { ...MAIN }, isOnScreen: true }, ...extra, ...app.open];
  const mainTree = () => ['- [1] AXWindow "报告.docx"', '  - [2] AXButton "字体颜色"', '  - [3] AXButton "加粗"', '  - [5] AXButton "删除"', '  - [4] AXTextField "字号" = "12"', `  - AXStaticText "当前颜色 ${app.color}"`].join("\n");
  const call = async (method, params) => {
    switch (method) {
      case "getApp": return { appHandle: "a", name: params.selector, bundleId: "com.example.writer", running: true };
      case "listWindows": return windows();
      case "activate": if (app.behind) { app.behind = false; app.fronted = (app.fronted ?? 0) + 1; if (frontKills) app.open = []; return { dispatched: true, foregroundChanged: true, windowId: "1" }; }
        return { dispatched: false, foregroundChanged: false, windowId: focusPop && app.open.length ? app.open[0].windowId : "1" };
      case "show": return { dispatched: true, foregroundChanged: false, windowId: params.windowId ?? "1" };
      case "getState": {
        app.reads.push(params.windowId ?? null);
        const id = params.windowId ?? "1";
        if (!windows().some((w) => w.windowId === id)) throw Object.assign(new Error("WINDOW_UNAVAILABLE: Window closed or is unavailable"), { code: "WINDOW_UNAVAILABLE" });
        app.snap += 1;
        return { appHandle: "a", windowId: params.windowId ?? null, focusedWindowId: focusPop && app.open.length ? app.open[0].windowId : "1", snapshotId: `s${app.snap}`, tree: id === "1" ? mainTree() : trees[id] ?? HOLLOW_TREE, windows: windows() };
      }
      case "invoke":
      case "click": {
        if (!params.relative) { app.pressed.push(params.elementId); if (params.elementId === "2") app.open = [...pops]; return { dispatched: true }; }
        const w = windows().find((x) => x.windowId === params.windowId);
        app.clicks.push({ windowId: params.windowId, x: (params.x / 1000) * w.bounds.width, y: (params.y / 1000) * w.bounds.height, real: params.useSystemInput === true });
        if (params.windowId !== "1" && (softWorks || params.useSystemInput)) { app.onPick?.(app); app.color = "蓝色"; if (closeOnPick) app.open = []; }
        return { dispatched: true };
      }
      case "pressKey": if (params.key === "escape") app.open = []; return { dispatched: true };
      default: return { dispatched: true };
    }
  };
  let t = 0;
  const deps = {
    call, platform, pixelCoords: true, timing: (l) => app.logs.push(l), ...(pixels ? { pixels: async (bytes) => pixels(app, String(bytes).split("-")[1]) } : {}), now: () => (t += 10), sleep: async (ms) => { t += ms; },
    screenWindows: async () => [...(app.behind ? [{ id: "77", owner: "Other", bundleId: "com.example.other", title: "别的", bounds: [0, 0, 1400, 900] }] : []), ...[...app.open, { windowId: "1", title: "报告.docx", bounds: MAIN }].map((w) => ({ id: w.windowId, owner: "Writer", bundleId: "com.example.writer", title: w.title, bounds: [w.bounds.x, w.bounds.y, w.bounds.width, w.bounds.height] }))],
    ...(screenshot ? {
      screenshot: async ({ windowId }) => {
        app.shots.push(windowId);
        const w = windows().find((x) => x.windowId === windowId);
        if (!w || (failShot && windowId !== "1")) throw new Error("no such window");
        return { attachmentId: `shot-${windowId}-${app.shots.length}`, width: w.bounds.width * 2, height: w.bounds.height * 2 };
      },
      imageBytes: async (ref) => Buffer.from(ref.attachmentId),
      emptyShot: async (bytes) => blank(String(bytes).split("-")[1]),
    } : {}),
    ...(see ? { see: async (ref) => ({ ok: true, w: ref.width, h: ref.height, lines: words[ref.attachmentId.split("-")[1]] ?? [] }) } : {}),
  };
  app.runner = createRunner(deps);
  app.deps = deps;
  app.remake = () => createRunner(deps);
  app.state = createAgentState();
  app.act = (commands, more = {}) => app.runner.run(app.state, { op: "act", app: "Writer", commands, ...more });
  app.look = (more = {}) => app.runner.run(app.state, { op: "observe", app: "Writer", ...more });
  return app;
}
const of = (out) => String(out.image?.attachmentId ?? "").split("-")[1] ?? "";
const near = (c, x, y) => assert.ok(Math.abs(c.x - x) <= 0.6 && Math.abs(c.y - y) <= 0.6, `点在 ${c.x},${c.y}，要的是 ${x},${y}`);

test("动作之后弹出读不出内容的小窗口：说出来、附它自己的截图；接着按位置点落在它上面，关了以后回主窗口", async () => {
  const app = rig();
  await app.look();
  const out = await app.act("find 字体颜色");
  assert.match(out.text, /弹出了一个小窗口（249×294/, out.text);
  assert.equal(of(out), "9", "附的是小窗口的截图");
  assert.match(out.text, /498×588 像素/);
  // 色块没有字：截图上 (120, 300) 像素，就是小窗口里 (60, 150)。
  const pick = await app.act("click @120,300");
  assert.equal(pick.ok, true, pick.text);
  assert.equal(app.clicks.length, 1);
  assert.equal(app.clicks[0].windowId, "9");
  near(app.clicks[0], 60, 150);
  assert.match(pick.text, /当前颜色 蓝色/);
  // 关了：不留旧的，位置照主窗口的截图算。
  const after = await app.look({ shot: true });
  assert.equal(of(after), "1");
  assert.doesNotMatch(after.text, /小窗口/);
  await app.act("click @400,500");
  assert.equal(app.clicks[1].windowId, "1");
  near(app.clicks[1], 200, 250);
});

test("小窗口里认得出的字写给模型，按名字点在它上面；主窗口里也有同名的，先点小窗口里的", async () => {
  const app = rig({ words: { 9: [word("更多颜色", 60, 520), word("加粗", 60, 40)] } });
  await app.look();
  const out = await app.act("find 字体颜色");
  assert.match(out.text, /"更多颜色"@116,534/, out.text);
  const pick = await app.act("click 更多颜色");
  assert.equal(pick.ok, true, pick.text);
  assert.equal(app.clicks[0].windowId, "9");
  near(app.clicks[0], 58, 267);
  await app.act("find 字体颜色");
  await app.act("click 加粗");
  assert.equal(app.clicks[1].windowId, "9");
  near(app.clicks[1], 44, 27);
  // 主窗口里才有的照旧点主窗口的（按编号，不经过位置）。
  await app.act("find 字体颜色");
  const n = app.clicks.length;
  assert.equal((await app.act("find 加粗 [1]")).ok, true);
  assert.equal(app.clicks.length, n);
});

test("小窗口还开着：observe shot: true 看到的是它；写了 window 看主窗口，位置就照主窗口算", async () => {
  const app = rig();
  await app.look();
  await app.act("find 字体颜色");
  assert.equal(of(await app.look({ shot: true })), "9");
  const main = await app.look({ shot: true, window: "报告" });
  assert.equal(of(main), "1");
  assert.match(main.text, /这张是主窗口；弹出来的小窗口还开着/);
  await app.act("click @400,500");
  assert.equal(app.clicks[0].windowId, "1");
  assert.equal(of(await app.look({ shot: true })), "9");
  await app.act("click @120,300");
  assert.equal(app.clicks[1].windowId, "9");
});

test("小窗口没有标题：写 window 找不到时说清楚不写就看得到它", async () => {
  const app = rig();
  await app.look();
  await app.act("find 字体颜色");
  await assert.rejects(app.look({ window: "Writer" }), /没有标题含「Writer」的窗口[^\n]*小窗口没有标题[^\n]*不写 window/);
});

test("点之前小窗口已经关了：不拿它截图上的位置去点主窗口；下一次照主窗口", async () => {
  const app = rig();
  await app.look();
  await app.act("find 字体颜色");
  app.open = [];
  const out = await app.act("click @120,300");
  assert.equal(out.ok, false);
  assert.match(out.text, /小窗口已经关了/);
  assert.equal(app.clicks.length, 0);
  await app.look({ shot: true });
  await app.act("click @120,300");
  assert.equal(app.clicks[0].windowId, "1");
});

test("一批里连着点：第一下把小窗口点关了，第二个位置不落到主窗口上", async () => {
  const app = rig();
  await app.look();
  await app.act("find 字体颜色");
  const out = await app.act("click @120,300\nclick @200,300");
  assert.equal(out.ok, false);
  assert.deepEqual(app.clicks.map((c) => c.windowId), ["9"]);
});

test("只在真有新的小窗口时多截一张：没弹窗的一步不截；还开着、没动过它的不重复截；点过它、它还开着就再看一次", async () => {
  const app = rig({ closeOnPick: false });
  await app.look();
  await app.act("find 加粗");
  assert.deepEqual(app.shots, []);
  await app.act("find 字体颜色");
  assert.deepEqual(app.shots, ["9"]);
  const still = await app.act("find 加粗");
  assert.deepEqual(app.shots.filter((x) => x === "9"), ["9"]);
  assert.match(still.text, /小窗口还开着/);
  const again = await app.act("click @120,300");
  assert.equal(app.shots.filter((x) => x === "9").length, 2);
  assert.equal(of(again), "9");
});

test("不算的：批首就开着的、和主窗口一样大的水印层、一条提示气泡、整张透明的、不在主窗口上的、看之前就没了的", async () => {
  const old = { ...PALETTE, windowId: "5" };
  const cases = {
    "批首就开着的": rig({ pops: [], extra: [old] }),
    "水印层": rig({ pops: [{ ...PALETTE, bounds: { ...MAIN } }] }),
    "提示气泡": rig({ pops: [{ ...PALETTE, bounds: { x: 420, y: 190, width: 180, height: 26 } }] }),
    "两行的提示气泡": rig({ pops: [{ ...PALETTE, bounds: { x: 420, y: 190, width: 220, height: 44 } }] }),
    "整张透明的": rig({ blank: (id) => id === "9" }),
    "不在主窗口上的": rig({ pops: [{ ...PALETTE, bounds: { x: 1500, y: 190, width: 249, height: 294 } }] }),
    "不在屏幕上的": rig({ pops: [{ ...PALETTE, isOnScreen: false }] }),
  };
  for (const [name, app] of Object.entries(cases)) {
    await app.look();
    const out = await app.act("find 字体颜色");
    assert.equal(out.ok, true, name);
    assert.doesNotMatch(out.text, /弹出了一个小窗口/, name);
    assert.equal(out.image, undefined, name);
    assert.equal(app.state.pop ?? null, null, name);
  }
  // 一闪而过：截图的时候已经关了。
  const flash = rig();
  const shot = flash.runner;
  await flash.look();
  const real = flash.shots.push.bind(flash.shots);
  flash.shots.push = (id) => { if (id === "9") flash.open = []; return real(id); };
  const out = await shot.run(flash.state, { op: "act", app: "Writer", commands: "find 字体颜色" });
  assert.doesNotMatch(out.text, /弹出了一个小窗口/);
  assert.equal(flash.state.pop ?? null, null);
});

test("别的应用的窗口（指针、输入法候选窗）只在屏幕列表里，不在应用自己的窗口里：不看", async () => {
  const app = rig({ pops: [] });
  await app.look();
  const out = await app.act("find 字体颜色");
  assert.doesNotMatch(out.text, /小窗口/);
  assert.deepEqual(app.shots, []);
});

test("同时弹出几个：焦点在哪个就看哪个，都没有焦点看最大的，写明还有几个", async () => {
  const small = { windowId: "8", title: "", bounds: { x: 700, y: 190, width: 90, height: 80 }, isOnScreen: true };
  const app = rig({ pops: [small, PALETTE] });
  await app.look();
  const out = await app.act("find 字体颜色");
  assert.equal(of(out), "9");
  assert.match(out.text, /还弹出了 1 个/);
  const focused = rig({ pops: [small, PALETTE], focusPop: true });
  await focused.look();
  assert.equal(of(await focused.act("find 字体颜色")), "8");
});

test("焦点跟到了读不出内容的小窗口上：一样说出来、附截图，位置点在它上面", async () => {
  const app = rig({ focusPop: true });
  await app.look();
  const out = await app.act("find 字体颜色");
  assert.match(out.text, /弹出了一个小窗口/, out.text);
  assert.equal(of(out), "9");
  const pick = await app.act("click @120,300");
  assert.equal(pick.ok, true, pick.text);
  assert.equal(app.clicks[0].windowId, "9");
  near(app.clicks[0], 60, 150);
  assert.equal(app.state.windowId === "9", false);
});

test("读得出内容的小窗口照旧附在后面，不多截", async () => {
  const app = rig({ trees: { 9: '- [1] AXWindow subrole=AXDialog\n  - [2] AXMenuItem "红色"\n  - [3] AXMenuItem "蓝色"' } });
  await app.look();
  const out = await app.act("find 字体颜色");
  assert.match(out.text, /另外弹出的小窗口[\s\S]*红色/);
  assert.deepEqual(app.shots, []);
});

test("有一堆没名字的格子也算读不出内容", async () => {
  const app = rig({ trees: { 9: '- [1] AXWindow subrole=AXDialog\n  - [2] AXButton\n  - [3] AXButton\n  - AXImage' } });
  await app.look();
  const out = await app.act("find 字体颜色");
  assert.match(out.text, /弹出了一个小窗口/);
  assert.equal(of(out), "9");
});

test("没有识字、截不了图（Windows 上可能都没有）：照旧不报错，能给多少给多少", async () => {
  const noSee = rig({ see: false, platform: "windows" });
  await noSee.look();
  assert.equal(of(await noSee.act("find 字体颜色")), "9");
  await noSee.act("click @120,300");
  assert.equal(noSee.clicks[0].windowId, "9");
  const none = rig({ see: false, screenshot: false, platform: "windows" });
  await none.look();
  const out = await none.act("find 字体颜色");
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /弹出了一个小窗口（249×294/);
  assert.equal(out.image, undefined);
  const lost = rig({ failShot: true });
  await lost.look();
  const o2 = await lost.act("find 字体颜色");
  assert.equal(o2.ok, true, o2.text);
  assert.match(o2.text, /弹出了一个小窗口/);
});

test("写了 shot: false：不附图，字照给，位置还是照小窗口算", async () => {
  const app = rig({ words: { 9: [word("更多颜色", 60, 520)] } });
  await app.look();
  const out = await app.act("find 字体颜色", { shot: false });
  assert.equal(out.image, undefined);
  assert.match(out.text, /"更多颜色"@/);
  await app.act("click @116,534");
  assert.equal(app.clicks[0].windowId, "9");
});

test("窗口大小变了：截图上的位置对不上，不点", async () => {
  const app = rig();
  await app.look();
  await app.act("find 字体颜色");
  app.open = [{ ...PALETTE, bounds: { ...PALETTE.bounds, height: 420 } }];
  const out = await app.act("click @120,300");
  assert.equal(out.ok, false);
  assert.match(out.text, /大小和截图时不一样/);
  assert.equal(app.clicks.length, 0);
});

test("换了应用：上一个应用的小窗口、批首窗口不算到这个应用头上", async () => {
  const app = rig();
  await app.look();
  await app.act("find 字体颜色");
  assert.ok(app.state.pop);
  app.state.app = null; // 换一个句柄（像重新打开的另一个应用）
  app.state.selector = null;
  app.state.pop.app = "b";
  app.state.batchWinsApp = "b";
  const out = await app.look({ app: "Other" });
  assert.doesNotMatch(out.text, /小窗口/);
});

test("焦点在小窗口上、点了它还开着：里面可能变了，再看一次", async () => {
  const app = rig({ focusPop: true, closeOnPick: false });
  await app.look();
  await app.act("find 字体颜色");
  const out = await app.act("click @120,300");
  assert.equal(of(out), "9");
  assert.match(out.text, /弹出了一个小窗口/);
});

test("快循环（task）里弹出来：给它字，按名字点得到；做完附小窗口的截图", async () => {
  const app = rig({ words: { 9: [word("更多颜色", 60, 520)] }, closeOnPick: false });
  await app.look();
  const said = [];
  const rounds = ["find 字体颜色", "find 更多颜色\ndone"];
  app.deps.plan = { label: "fake:planner", async *lines(msg) { said.push(JSON.stringify(msg)); yield* (rounds.shift() ?? "done").split("\n"); } };
  const out = await app.remake().run(app.state, { op: "task", app: "Writer", goal: "打开更多颜色" });
  assert.equal(app.clicks[0]?.windowId, "9", out.text);
  assert.ok(said.some((m) => m.includes("更多颜色") && m.includes("小窗口")));
  assert.doesNotMatch(said.join(""), /更多颜色\\+"@/);
});

// ── 复查：小窗口上的点击不能落到主窗口还报 ✓ ──
const WORDS = () => ({ 9: [word("删除", 60, 40), word("更多颜色", 60, 520)] });
/** 主窗口的「删除」（编号 5）没被点，也没按位置点到主窗口。 */
const mainUntouched = (app, name) => {
  assert.equal(app.pressed.includes("5"), false, `${name}：点了主窗口的删除`);
  assert.equal(app.clicks.some((c) => c.windowId === "1"), false, `${name}：点到了主窗口`);
};

test("按字点：写给过模型的字在小窗口里找不到了，不点主窗口的同名按钮", async () => {
  const cases = {
    "点之前关了": async (app) => { app.open = []; return app.act("click 删除"); },
    "submit 也一样": async (app) => { app.open = []; return app.act("submit 删除"); },
    "同一批第一步点关了": (app) => app.act("click 更多颜色\nclick 删除"),
    "识字失败": (app) => { app.deps.see = async () => null; return app.remake().run(app.state, { op: "act", app: "Writer", commands: "click 删除" }); },
    "字换了": (app) => { app.words[9] = [word("更多颜色", 60, 520)]; return app.act("click 删除"); },
    "关了以后隔一次调用": async (app) => { app.open = []; await app.act("find 加粗"); return app.act("click 删除"); },
  };
  for (const focusPop of [false, true]) for (const [name, go] of Object.entries(cases)) {
    const words = WORDS();
    const app = rig({ words, focusPop });
    app.words = words;
    await app.look();
    await app.act("find 字体颜色");
    const out = await go(app);
    assert.equal(out.ok, false, name);
    assert.match(out.text, /小窗口里现在找不到它，没点；要主窗口的写 #编号/, name);
    mainUntouched(app, name);
  }
});

test("普通名字：主窗口的内容重新给过以后，按名字回到主窗口；之前要写 #编号", async () => {
  const app = rig({ words: { 9: [word("加粗", 60, 40)] } });
  await app.look();
  await app.act("find 字体颜色");
  app.open = [];
  assert.equal((await app.act("click 加粗")).ok, false);
  assert.equal((await app.act("click #3")).ok, true);
  await app.look();
  assert.equal((await app.act("click 加粗")).ok, true);
  assert.equal(app.pressed.filter((x) => x === "3").length, 2);
});

/** 换到用户的下一句（index.js 每次调用都按这一轮重新建 runner）。 */
const nextTurn = (app, turn) => { app.deps.turn = turn; app.runner = app.remake(); };

test("删除、发送这类收不回的：原样再写、写 [n]、observe（带不带 query）、看过主窗口的图，都只认 #编号", async () => {
  for (const [name, opts] of [["字写给过", { words: WORDS() }], ["图附了、字没认到", { words: { 9: [word("更多颜色", 60, 520)] } }], ["没有识字", { see: false }]]) {
    const app = rig(opts);
    nextTurn(app, "t1");
    await app.look();
    await app.act("find 字体颜色");
    app.open = [];
    const no = async (cmd, step) => {
      const out = await app.act(cmd);
      assert.equal(out.ok, false, `${name}：${step}`);
      assert.match(out.text, /小窗口里现在找不到它，没点；要主窗口的写 #编号/, `${name}：${step}`);
      mainUntouched(app, `${name}：${step}`);
    };
    await no("click 删除", "第一次");
    await no("click 删除", "原样再写");
    await no("submit 删除", "换成 submit");
    await no("click 删除 [1]", "写了 [n]");
    await app.look({ query: "加粗" });
    await no("click 删除", "带 query 看过");
    await app.look();
    await no("click 删除", "看过整个窗口");
    await app.look({ shot: true });
    await no("click 删除", "看过主窗口的图");
    assert.equal((await app.act("click #5")).ok, true);
    assert.deepEqual(app.pressed.slice(-1), ["5"]);
  }
});

test("一批里第一步点关、第二步的「删除」被拦：带回了整个主窗口，原样再写还是不点", async () => {
  const app = rig({ words: WORDS() });
  await app.look();
  await app.act("find 字体颜色");
  const out = await app.act("click 更多颜色\nclick 删除");
  assert.match(out.text, /Button "删除"/);
  assert.equal((await app.act("click 删除")).ok, false);
  mainUntouched(app, "再写一次");
});

test("用户说了新的一句：小窗口已经关了，开头就清（普通名字、收不回的都回到主窗口），它的图上的位置照旧作废；还开着、这一轮才关的不清", async () => {
  for (const name of ["删除", "加粗"]) {
    const words = { 9: [word(name, 60, 40), word("更多颜色", 60, 520)] };
    const gone = rig({ words });
    nextTurn(gone, "t1");
    await gone.look();
    await gone.act("find 字体颜色");
    gone.open = [];
    if (name === "删除") assert.equal((await gone.act(`click ${name}`)).ok, false);
    // 不是用户开的一轮（没有 turn）不算新的一句。
    nextTurn(gone, undefined);
    assert.equal((await gone.act("find 字号")).ok, true);
    nextTurn(gone, "t2");
    const out = await gone.act(`click ${name}`);
    assert.equal(out.ok, true, out.text);
    assert.deepEqual(gone.pressed.slice(-1), [name === "删除" ? "5" : "3"]);
    assert.equal((await gone.act("click @120,300")).ok, false);
    assert.equal(gone.clicks.length, 0);

    const open = rig({ words });
    nextTurn(open, "t1");
    await open.look();
    await open.act("find 字体颜色");
    nextTurn(open, "t2");
    assert.equal((await open.act(`click 更多颜色\nclick ${name}`)).ok, false);
    assert.equal(open.pressed.length, 1, "只点过字体颜色");
    assert.deepEqual(open.clicks.map((c) => c.windowId), ["9"]);
  }
});

test("小窗口里有两个同名的：说有两处，不猜，也不去点主窗口的", async () => {
  const app = rig({ words: { 9: [word("删除", 60, 40), word("删除", 60, 200)] } });
  await app.look();
  await app.act("find 字体颜色");
  const out = await app.act("click 删除");
  assert.equal(out.ok, false);
  assert.match(out.text, /有两处，没点：看它的截图按位置点/);
  assert.equal(app.clicks.length, 0);
  mainUntouched(app, "两处");
  // 照图点第二个。
  assert.equal((await app.act("click @88,214")).ok, true);
  assert.equal(app.clicks[0].windowId, "9");
});

test("焦点就在小窗口上：写给过的字点在它上面", async () => {
  const app = rig({ words: WORDS(), focusPop: true });
  await app.look();
  await app.act("find 字体颜色");
  assert.equal((await app.act("click 删除")).ok, true);
  assert.deepEqual(app.clicks.map((c) => c.windowId), ["9"]);
  mainUntouched(app, "焦点在小窗口上");
});

test("按位置点：小窗口关了、隔了一次调用再写位置，不落到主窗口；给过主窗口的图以后才照主窗口算", async () => {
  for (const focusPop of [false, true]) for (const between of [(a) => a.act("find 加粗"), (a) => a.look(), (a) => a.look({ query: "加粗" })]) {
    const app = rig({ focusPop });
    await app.look();
    await app.act("find 字体颜色");
    app.open = [];
    const told = await between(app);
    assert.match(told.text, /刚才的小窗口已经关了，它的截图和位置作废/);
    for (let i = 0; i < 2; i += 1) {
      const out = await app.act("click @120,300");
      assert.equal(out.ok, false);
      assert.match(out.text, /作废，没点/);
    }
    mainUntouched(app, "隔一次");
    assert.doesNotMatch((await app.look({ shot: true })).text, /作废/);
    assert.equal((await app.act("click @120,300")).ok, true);
    assert.equal(app.clicks[0].windowId, "1");
  }
});

test("按位置点：自己点关的那次就写明作废，下一次接着写位置不点", async () => {
  const app = rig();
  await app.look();
  await app.act("find 字体颜色");
  assert.match((await app.act("click @120,300")).text, /作废/);
  assert.equal((await app.act("click @200,300")).ok, false);
  assert.deepEqual(app.clicks.map((c) => c.windowId), ["9"]);
});

test("没附小窗口的图、也没写过带位置的字：位置还照模型手上的主窗口截图算", async () => {
  for (const [opts, more] of [[{}, { shot: false }], [{ failShot: true }, {}]]) {
    const app = rig(opts);
    await app.look({ shot: true });
    const out = await app.act("find 字体颜色", more);
    assert.doesNotMatch(out.text, /看附上的它的截图/);
    await app.act("click @400,500");
    assert.equal(app.clicks[0].windowId, "1");
    near(app.clicks[0], 200, 250);
  }
});

test("每步都冒出一个不同的小窗口：前两个附图，之后只给字；中间点进去用过的重新算", async () => {
  const run = async (use) => {
    const app = rig({ pops: [], words: Object.fromEntries([21, 22, 23, 24].map((id) => [id, [word("看看", 60, 40)]])) });
    const pics = [];
    await app.look();
    for (const id of ["21", "22", "23", "24"]) {
      const c = app.deps.call;
      app.deps.call = async (m, p) => { if (m === "invoke") app.open = [{ ...PALETTE, windowId: id }]; return c(m, p); };
      const r = app.remake();
      const out = await r.run(app.state, { op: "act", app: "Writer", commands: "find 加粗" });
      app.deps.call = c;
      pics.push(of(out));
      assert.match(out.text, /"看看"/);
      if (use) await app.act("click @120,300");
    }
    return { app, pics };
  };
  const ads = await run(false);
  assert.deepEqual(ads.pics, ["21", "22", "", ""]);
  assert.equal(of(await ads.app.look({ shot: true })), "24");
  assert.deepEqual((await run(true)).pics, ["21", "22", "23", "24"]);
});

/** 假的画面指纹：同一个窗口每次一样；bump(id) 之后变了 n 格。 */
const shades = () => {
  const n = {};
  return { bump: (id, k = 400) => { n[id] = k; }, pixels: async (app, id) => ({ data: Buffer.alloc(6400).fill(255, 0, n[id] ?? 0), width: 160, height: 40, channels: 1 }) };
};

test("应用在最前面：照旧用真实鼠标点一次，不先在后台点", async () => {
  const app = rig();
  await app.look();
  await app.act("find 字体颜色");
  await app.act("click @120,300");
  assert.deepEqual(app.clicks.map((c) => c.real), [true]);
  assert.ok(app.logs.some((l) => /popup click: 照常点，调前台 本来就在，点前 #9 在，点后 #9 不在了/.test(l)), app.logs.join("\n"));
  assert.ok(app.logs.some((l) => /popup look: 截图 \d+ ms \+ 识字 \d+ ms/.test(l)));
});

test("应用在后台：先直接发给小窗口，不调前台；点完它关了、或者画面变了就算点上", async () => {
  const shut = rig({ frontKills: true, pixels: shades().pixels });
  await shut.look();
  await shut.act("find 字体颜色");
  shut.behind = true;
  const out = await shut.act("click @120,300");
  assert.equal(out.ok, true, out.text);
  assert.deepEqual(shut.clicks.map((c) => [c.windowId, c.real]), [["9", false]]);
  assert.equal(shut.fronted, undefined);
  const s = shades();
  const stay = rig({ closeOnPick: false, pixels: s.pixels });
  stay.onPick = () => s.bump("9");
  await stay.look();
  await stay.act("find 字体颜色");
  stay.behind = true;
  assert.equal((await stay.act("click @120,300")).ok, true);
  assert.equal(stay.clicks.length, 1);
  assert.equal(stay.fronted, undefined);
});

test("应用在后台、看不出变化：一律只点一次，不调前台、不补，报 ⚠ 不说没点上", async () => {
  const W = { 9: [word("删除", 60, 40)] };
  const cases = [
    ["没字的图标", {}, "click @400,54"],
    ["「删除」左边的图标", { words: W }, "click @36,54"],
    ["「删除」那一行的空白", { words: W }, "click @300,54"],
    ["双击", {}, "doubleclick @400,54"],
    ["按名字", { words: W }, "click 删除"],
    ["普通名字", { words: { 9: [word("更多颜色", 60, 520)] } }, "click 更多颜色"],
    ["比不出画面", { pixels: null }, "click @400,54"],
  ];
  for (const softWorks of [true, false]) for (const [name, opts, cmd] of cases) {
    const app = rig({ closeOnPick: false, softWorks, pixels: shades().pixels, ...opts });
    await app.look();
    await app.act("find 字体颜色");
    app.behind = true;
    const out = await app.act(`${cmd}\nfind 加粗`);
    assert.deepEqual(app.clicks.map((c) => [c.windowId, c.real]), [["9", false]], name);
    assert.equal(app.fronted, undefined, name);
    assert.match(out.text, /⚠[^\n]*看不出点上没有，先看一眼再定；没点上就先把应用调到最前面再点/, `${name}: ${out.text}`);
    assert.doesNotMatch(out.text, /没反应|后台点的/, name);
    assert.equal(app.pressed.includes("3"), false, `${name}：后面的不接着做`);
  }
});

test("应用在后台：点上了、0.3 秒以后才关，也只点一次，照样报看不出", async () => {
  const app = rig({ closeOnPick: false, pixels: shades().pixels });
  await app.look();
  await app.act("find 字体颜色");
  app.behind = true;
  const sleep = app.deps.sleep;
  let waited = 0;
  // 关的动画：点了以后等过 0.3 秒、比完画面才关。
  app.deps.sleep = async (ms) => { await sleep(ms); if (app.clicks.length) waited += 1; };
  const shot = app.deps.screenshot;
  app.deps.screenshot = async (x) => { const r = await shot(x); if (waited && x.windowId === "1") app.open = []; return r; };
  app.runner = app.remake();
  const out = await app.act("click @120,300");
  assert.equal(app.color, "蓝色");
  assert.equal(app.clicks.length, 1);
  assert.equal(app.fronted, undefined);
  assert.match(out.text, /⚠[^\n]*看不出点上没有/, out.text);
  assert.ok(app.logs.some((l) => /先在后台点（看不出变化），调前台 没调，点前 #9 在，点后 #9 不在了/.test(l)), app.logs.join("\n"));
});

/** 主窗口里多几个按钮（编号 6 起）。 */
const withButtons = (app, names) => {
  const call = app.deps.call;
  app.deps.call = async (m, p) => {
    const r = await call(m, p);
    if (m === "getState" && (p.windowId ?? "1") === "1") r.tree += names.map((n, i) => `\n  - [${6 + i}] AXButton "${n}"`).join("");
    return r;
  };
  app.runner = app.remake();
  return app;
};

test("换了写法（「删 除」「删」）、按意思找到的，真要点的是主窗口那个「删除」：一样不点", async () => {
  for (const cmd of ["click 删 除", "click 删", "find 删", "doubleclick 删"]) for (const opts of [{ words: WORDS() }, {}]) {
    const app = rig(opts);
    await app.look();
    await app.act("find 字体颜色");
    app.open = [];
    if (opts.words) await app.look({ shot: true });
    for (let i = 0; i < 2; i += 1) {
      const out = await app.act(cmd);
      assert.equal(out.ok, false, cmd);
      assert.match(out.text, /要主窗口的写 #编号/, cmd);
    }
    mainUntouched(app, cmd);
  }
  // 普通的近似名字照旧点得到。
  const app = rig({ words: WORDS() });
  await app.look();
  await app.act("find 字体颜色");
  app.open = [];
  await app.look();
  assert.equal((await app.act("click 加")).ok, true);
  assert.deepEqual(app.pressed.slice(-1), ["3"]);
});

test("移到废纸篓、归档、付款、不保存也算收不回的：看过主窗口以后还是只认 #编号", async () => {
  for (const name of ["移到废纸篓", "归档", "购买", "放弃", "还原", "Discard", "不保存"]) for (const told of [true, false]) {
    const app = withButtons(rig({ words: told ? { 9: [word(name, 40, 40)] } : {} }), [name]);
    await app.look();
    await app.act("find 字体颜色");
    app.open = [];
    assert.equal((await app.act(`click ${name}`)).ok, false, name);
    await app.look();
    assert.equal((await app.act(`click ${name}`)).ok, false, name);
    assert.equal(app.pressed.includes("6"), false, name);
    const byRef = await app.act("click #6");
    // 明说会丢内容的，写编号也要用户先同意（save-box.js）
    if (name === "不保存") { assert.equal(byRef.ok, false); assert.match(byRef.text, /先问用户/); assert.equal(app.pressed.includes("6"), false); continue; }
    assert.equal(byRef.ok, true, name);
    assert.deepEqual(app.pressed.slice(-1), ["6"]);
  }
});

test("后台唤醒的一轮（bg:）不算用户说了新的一句，不清记录", async () => {
  const app = rig({ words: WORDS() });
  nextTurn(app, "t1");
  await app.look();
  await app.act("find 字体颜色");
  app.open = [];
  for (const turn of ["bg:2", "bg:3", "t1"]) {
    nextTurn(app, turn);
    assert.equal((await app.act("click 删除")).ok, false, turn);
  }
  mainUntouched(app, "后台的一轮");
  nextTurn(app, "t2");
  // 同一个目标连着没点成会停下（另一套规则），先看一眼。
  await app.look();
  const out = await app.act("click 删除");
  assert.equal(out.ok, true, out.text);
});

test("window 前台：应用到了最前面、最上面是它自己的小窗口，算调到了，同一批里接着点；不去提主窗口", async () => {
  for (const focusPop of [false, true]) for (const quiet of [false, true]) for (const behind of [true, false]) {
    const app = rig({ closeOnPick: false, softWorks: false, focusPop, pixels: shades().pixels });
    const calls = [];
    const call = app.deps.call;
    app.deps.call = async (m, p) => {
      calls.push(m === "performAction" ? `${m} ${p.action}` : m);
      const r = await call(m, p);
      // 有的系统上已经在前台时不回窗口号，只能看屏幕上的窗口次序。
      return m === "activate" && quiet && !r.dispatched ? { dispatched: false } : r;
    };
    app.runner = app.remake();
    await app.look();
    await app.act("find 字体颜色");
    app.behind = behind;
    calls.length = 0;
    const out = await app.act("window 前台\nclick @400,54");
    const what = JSON.stringify({ focusPop, quiet, behind });
    assert.equal(out.ok, true, `${what} ${out.text}`);
    assert.match(out.text, /窗口调到前台了/, what);
    assert.deepEqual(app.clicks.map((c) => [c.windowId, c.real]), [["9", true]], what);
    assert.equal(calls.some((c) => /AXRaise|AXMain/.test(c)), false, what);
  }
  // 最前面是别的应用的：照旧说没调到。
  const app = rig();
  await app.look();
  await app.act("find 字体颜色");
  app.behind = true;
  const call = app.deps.call;
  app.deps.call = async (m, p) => (m === "activate" ? { dispatched: true, foregroundChanged: false, windowId: "1" } : call(m, p));
  app.runner = app.remake();
  assert.match((await app.act("window 前台")).text, /没能调到前台/);
});

/** 屏幕列表里小窗口和主窗口之间夹一个窗口；提了主窗口（AXRaise / AXMain）以后，raised 时它就到了小窗口下面。 */
const between = (opts, mid, { raised = false } = {}) => {
  const app = rig({ closeOnPick: false, ...opts, extra: mid.id === "3" ? [{ windowId: "3", title: mid.title, bounds: { ...MAIN }, isOnScreen: true }] : [] });
  const { call, screenWindows } = app.deps;
  app.keys = [];
  let up = false;
  app.deps.call = async (m, p) => {
    if (m === "performAction" && /Raise|AXMain/.test(p.action)) up = raised;
    if (/^(typeText|pressKey)$/.test(m)) app.keys.push(m);
    return call(m, p);
  };
  app.deps.screenWindows = async () => {
    const list = (await screenWindows()).filter((w) => w.id !== mid.id);
    return app.open.length && !up ? [list[0], mid, ...list.slice(1)] : list;
  };
  app.runner = app.remake();
  return app;
};
const OTHER_APP = { id: "77", owner: "Other", bundleId: "com.example.other", title: "别的", bounds: [0, 0, 1400, 900] };
const OTHER_DOC = { id: "3", owner: "Writer", bundleId: "com.example.writer", title: "另一份.docx", bounds: [100, 60, 1000, 700] };
const READABLE = { 9: '- [0] AXWindow subrole=AXDialog "颜色"\n  - [90] AXButton "蓝色"\n  - [91] AXButton "红色"' };

for (const [name, mid] of [["别的应用", OTHER_APP], ["同一应用的另一份文稿", OTHER_DOC]]) {
  test(`window 前台：小窗口和主窗口之间夹着${name}，不算调到了，后面的打字、按键不做`, async () => {
    for (const opts of [{}, { focusPop: true }, { trees: READABLE }]) for (const next of ["type 你好", "key delete"]) {
      const app = between(opts, mid);
      await app.look();
      await app.act("find 字体颜色");
      const out = await app.act(`window 前台\n${next}`);
      const what = `${JSON.stringify(opts)} ${next}`;
      assert.equal(out.ok, false, `${what} ${out.text}`);
      assert.match(out.text, /没能调到前台：它的小窗口下面还夹着/, what);
      assert.deepEqual(app.keys, [], what);
    }
    // 提了主窗口以后它到了小窗口下面：算调到了。
    const app = between({}, mid, { raised: true });
    await app.look();
    await app.act("find 字体颜色");
    assert.equal((await app.act("window 前台\ntype 你好")).ok, true);
    assert.deepEqual(app.keys, ["typeText"]);
  });
}

test("window 前台：系统回了没切过去，小窗口列在最上面也不算，后面的打字不做", async () => {
  const app = rig({ closeOnPick: false });
  await app.look();
  await app.act("find 字体颜色");
  const call = app.deps.call;
  const keys = [];
  app.deps.call = async (m, p) => {
    if (/^(typeText|pressKey)$/.test(m)) keys.push(m);
    return m === "activate" ? { dispatched: true, foregroundChanged: false, windowId: "1", foreground: { targetPid: 1, after: { frontPid: 2 } } } : call(m, p);
  };
  app.runner = app.remake();
  const out = await app.act("window 前台\ntype 你好");
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /系统没让切到这个应用/);
  assert.deepEqual(keys, []);
});

test("window 前台：没弹过小窗口的，不多看屏幕、不多等", async () => {
  const app = rig();
  await app.look();
  app.behind = true;
  const { sleep, screenWindows } = app.deps;
  let slept = 0;
  let looks = 0;
  app.deps.sleep = async (ms) => { slept += ms; return sleep(ms); };
  app.deps.screenWindows = async () => { looks += 1; return screenWindows(); };
  app.runner = app.remake();
  assert.equal((await app.act("window 前台")).ok, true);
  assert.deepEqual([slept, looks], [80, 2]);
});
