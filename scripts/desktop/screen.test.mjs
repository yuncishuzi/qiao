// 屏幕上都有哪些窗口、谁压着谁（lib/screen.js）：observe screen: true，读一个应用时附的一句。
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(fileURLToPath(new URL(".", import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop");
const { aboveText, coveredBy, screenText, SCREEN_CHARS, SCREEN_MAX } = await import(join(PLUGIN, "lib/screen.js"));
const { descriptionFor, parametersFor } = await import(join(PLUGIN, "index.js"));
const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));

const win = (id, owner, title, bounds, more = {}) => ({ id, owner, title, bounds, layer: 0, onScreen: true, ...more });
const withRaised = (list, raised) => Object.defineProperty(list, "raised", { value: raised, enumerable: false });

test("screen list: front to back, who lies over whom, floating ones first; Qiao itself and the Dock's full-screen layer are left out", () => {
  const list = withRaised([
    win(9, "Qiao", "快捷输入", [0, 0, 1000, 1000], { bundleId: "app.qiao.community" }),
    win(1, "备忘录", "提醒", [100, 100, 300, 300]),
    win(2, "Safari", "天气", [0, 0, 1000, 800]),
    win(3, "访达", "", [150, 150, 100, 100]),
    win(4, "预览", "图", [1200, 0, 400, 400]),
  ], [win(20, "程序坞", "", [0, 0, 3440, 1440], { bundleId: "com.apple.dock" }), win(21, "某工具", "计时", [900, 0, 200, 100], { layer: 3 })]);
  assert.deepEqual(screenText(list).split("\n").slice(1, 6), [
    "1. 某工具「计时」（浮在所有窗口上面）",
    "2. 备忘录「提醒」（最前面）",
    "3. Safari「天气」（被备忘录「提醒」压着一部分）",
    "4. 访达（被备忘录「提醒」、Safari「天气」压着全部）",
    "5. 预览「图」",
  ]);
  assert.doesNotMatch(screenText(list), /Qiao|程序坞/);
  assert.equal(screenText(null), null, "could not list is not 'nothing open'");
  assert.match(screenText([]), /没有开着的窗口/);
  const many = Array.from({ length: SCREEN_MAX + 3 }, (_, i) => win(i, `应用${i}`, "", [i * 100, 0, 90, 90]));
  assert.match(screenText(many), /还有 3 个在更后面/);
});

test("covered share: two windows over the same part count once; missing bounds do not throw", () => {
  const t = win(1, "a", "", [0, 0, 100, 100]);
  assert.equal(coveredBy(t, [win(2, "b", "", [0, 0, 50, 100]), win(3, "c", "", [0, 0, 50, 100])]).share, 0.5);
  assert.deepEqual(coveredBy(t, [win(2, "b", "", null)]), { share: 0, by: [] });
  assert.deepEqual(coveredBy(t, [win(2, "b", "", [95, 95, 50, 50])]).by, [], "a corner is not worth a word");
});

test("above: only what lies over this window; behind it, beside it, or an unknown window says nothing", () => {
  const list = [win(1, "备忘录", "提醒", [100, 100, 300, 300]), win(2, "Safari", "天气", [0, 0, 600, 600]), win(3, "访达", "", [0, 0, 600, 600])];
  assert.equal(aboveText(list, "2"), "前面还压着别的窗口：备忘录「提醒」。", "says what is there, does not advise switching");
  assert.equal(aboveText(list, 1), "");
  assert.equal(aboveText(list, 77), "");
  assert.equal(aboveText(null, 1), "");
});

test("above: the app's own small windows and a see-through layer over the whole screen are not worth a word; a floating panel is", () => {
  const page = win(2, "Safari", "天气", [0, 0, 1000, 800], { bundleId: "com.apple.Safari" });
  assert.equal(aboveText([win(1, "Safari", "弹窗", [100, 100, 400, 400], { bundleId: "com.apple.Safari" }), page], 2), "");
  const layer = win(30, "取色工具", "", [0, 0, 1920, 1080], { layer: 101 });
  const panel = win(31, "某工具", "计时", [0, 0, 700, 700], { layer: 3 });
  assert.equal(aboveText(withRaised([page], [layer]), 2), "");
  assert.doesNotMatch(screenText(withRaised([page], [layer])), /取色工具/);
  assert.equal(aboveText(withRaised([page], [layer, panel]), 2), "前面还压着别的窗口：某工具「计时」。");
});

test("a pile of windows: at most three names a line, and the whole list has a length limit; titles can be left out", () => {
  const pile = Array.from({ length: 6 }, (_, i) => win(i, `应用${i}`, `标题${i}`, [0, 0, 500, 500]));
  const text = screenText(pile);
  assert.match(text, /6\. 应用5「标题5」（被应用0「标题0」、应用1「标题1」、应用2「标题2」 等 5 个压着全部）/);
  const long = Array.from({ length: SCREEN_MAX }, (_, i) => win(i, `应用${i}`, `${i}`.repeat(60), [0, 0, 500, 500]));
  assert.ok(screenText(long).length < SCREEN_CHARS + 200, `${screenText(long).length}`);
  assert.match(screenText(long), /还有 \d+ 个在更后面/);
  assert.doesNotMatch(screenText(pile, { titles: false }), /标题/);
  assert.match(screenText(pile, { titles: false }), /6\. 应用5（被应用0、应用1、应用2 等 5 个压着全部）/);
});

test("screen: true is only offered where windows can be listed", () => {
  assert.match(descriptionFor(true, "macos"), /screen: true/);
  assert.ok(parametersFor(true, "macos").properties.screen);
  assert.doesNotMatch(descriptionFor(true, "windows"), /screen: true/);
  assert.equal("screen" in parametersFor(true, "windows").properties, false);
});

function app(calls) {
  const windows = [{ windowId: "2", title: "天气", bounds: { x: 0, y: 0, width: 600, height: 600 } }];
  return async (m) => {
    calls.push(m);
    if (m === "getApp") return { appHandle: "h", name: "Safari", bundleId: "com.apple.Safari", running: true };
    if (m === "listWindows") return windows;
    if (m === "getState") return { appHandle: "h", windowId: "2", focusedWindowId: "2", snapshotId: "s1", tree: '- [1] AXWindow "天气"\n  - [2] AXButton "刷新"', windows };
    return { dispatched: true };
  };
}

test("reading an app says which other window lies over it, once; nothing over it, or no list: the result is as before", async () => {
  const over = win(1, "备忘录", "提醒", [100, 100, 300, 300]);
  const page = win(2, "Safari", "天气", [0, 0, 600, 600]);
  const read = async (screenWindows) => (await createRunner({ call: app([]), now: () => 0, sleep: async () => {}, ...(screenWindows ? { screenWindows } : {}) }).run(createAgentState(), { op: "observe", app: "Safari" })).text;
  const plain = await read();
  assert.match(plain, /刷新/);
  const text = await read(async () => [over, page]);
  assert.equal(text.split("前面还压着别的窗口：备忘录「提醒」").length, 2, text);
  assert.equal(await read(async () => [page, over]), plain);
  assert.equal(await read(async () => { throw new Error("busy"); }), plain);
});

test("the same words about what lies over it are said once a turn; another turn, or something else on top, is said again", async () => {
  const page = win(2, "Safari", "天气", [0, 0, 600, 600]);
  const state = createAgentState();
  const read = async (turn, over) => /前面还压着/.test((await createRunner({ call: app([]), now: () => 0, sleep: async () => {}, turn, screenWindows: async () => [over, page] }).run(state, { op: "observe", app: "Safari" })).text);
  const a = win(1, "备忘录", "提醒", [100, 100, 300, 300]), b = win(3, "预览", "图", [100, 100, 300, 300]);
  assert.deepEqual([await read(1, a), await read(1, a), await read(1, b), await read(2, b), await read(2, b)], [true, false, true, true, false]);
});

test("observe screen: true reads no app and leaves the app in use as it was; when it cannot list, it says so", async () => {
  const calls = [];
  const list = [win(1, "备忘录", "提醒", [100, 100, 300, 300])];
  const make = (screenWindows) => createRunner({ call: app(calls), now: () => 0, sleep: async () => {}, ...(screenWindows ? { screenWindows } : {}) });
  const state = createAgentState();
  const before = JSON.stringify(state);
  const out = await make(async () => list).run(state, { op: "observe", screen: true });
  assert.equal(out.ok, true);
  assert.match(out.text, /1\. 备忘录「提醒」（最前面）/);
  assert.deepEqual(calls, []);
  assert.equal(JSON.stringify(state), before);
  for (const bad of [undefined, async () => null, async () => { throw new Error("busy"); }]) {
    const no = await make(bad).run(createAgentState(), { op: "observe", screen: true });
    assert.equal(no.ok, false);
    assert.match(no.text, /列不出/);
  }
});
