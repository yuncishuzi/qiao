// 「要不要保存」的框（lib/save-box.js、lib/run.js 的 guardDiscard、closeAsked）：会丢内容、用户没说过的不点。
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

const LIB = join(import.meta.dirname, "../../internal/app/plugins/dsh-qiao-desktop/lib");
const { createAgentState, createRunner } = await import(join(LIB, "run.js"));
const { askingBlock, asksAbout, asksKeep, boxesIn, discards, keeps, saysLabel } = await import(join(LIB, "save-box.js"));
const { parseTree } = await import(join(LIB, "tree.js"));

const WIN = { x: 100, y: 100, width: 800, height: 600 };
const BOX = { x: 300, y: 250, width: 400, height: 160 };
const POP = { x: 700, y: 500, width: 150, height: 100 };

/**
 * 一个假应用：窗口里有正文；box 开着时是一张表单（where: "sheet"）、单独弹出的对话框（"window"）、单独弹出但读不出内容的（"blank"）。
 * buttons：框里的按钮，从左到右各宽 100；text：框里的字。点了哪个记在 hits。
 */
function app({ where = "sheet", buttons = ["不保存", "取消", "保存"], text = "要保存对文稿的更改吗？", open = true, onClose = null } = {}) {
  const w = { open, hits: [], keys: [], reads: 0, closed: false };
  const spot = (i) => [BOX.x + 10 + i * 130, BOX.y + 110, 100, 30];
  const at = (b, on) => (on ? ` bounds=[${b.join(",")}]` : "");
  const boxLines = (pad, details) => [
    `${pad}- [20] AXStaticText "${text}"${at([BOX.x + 10, BOX.y + 10, 300, 20], details)}`,
    ...buttons.map((b, i) => `${pad}- [${30 + i}] AXButton "${b}"${w.focus === b ? " focused" : ""}${at(spot(i), details)} actions=["AXPress"]`),
  ];
  const main = (details) => [
    `- [1] AXWindow subrole=AXStandardWindow "文稿"${at([WIN.x, WIN.y, WIN.width, WIN.height], details)}`,
    `  - [2] AXButton subrole=AXCloseButton${at([WIN.x + 8, WIN.y + 4, 14, 14], details)} actions=["AXPress"]`,
    "  - [3] AXTextArea valueWritable=true = \"正文\"",
    `  - [4] AXButton "删除"${at([WIN.x + 700, WIN.y + 60, 60, 24], details)} actions=["AXPress"]`,
    ...(w.open && where === "sheet" ? [`  - [10] AXSheet "提示"${at([BOX.x, BOX.y, BOX.width, BOX.height], details)}`, ...boxLines("    ", details)] : []),
  ].join("\n");
  const windows = () => [
    { windowId: "w1", appName: "文稿", title: "文稿", bounds: WIN, isOnScreen: true, onCurrentSpace: true },
    ...(w.open && where !== "sheet" ? [{ windowId: "w2", appName: "文稿", title: "", bounds: BOX, isOnScreen: true, onCurrentSpace: true }] : []),
    ...(w.pop ? [{ windowId: "w9", appName: "文稿", title: "", bounds: POP, isOnScreen: true, onCurrentSpace: true }] : []),
  ].filter((x) => !(w.closed && x.windowId === "w1"));
  const close = () => { if (onClose) { w.open = true; onClose(w); } else w.closed = true; };
  const hit = (name) => { w.hits.push(name); w.open = false; };
  w.call = async (method, p = {}) => {
    switch (method) {
      case "getApp": return { appHandle: "a", name: p.selector, running: true };
      case "activate": case "show": return { dispatched: true };
      case "listWindows": return windows();
      case "listApps": return [];
      case "getState": {
        w.reads += 1;
        if (p.windowId === "w9") return { appHandle: "a", focusedWindowId: "w1", windowId: "w9", snapshotId: `s${w.reads}`, windows: windows(), truncated: false, tree: "- AXWindow" };
        const base = { appHandle: "a", focusedWindowId: w.open && where !== "sheet" ? "w2" : "w1", snapshotId: `s${w.reads}`, windows: windows(), truncated: false };
        if (p.windowId === "w2") {
          if (!w.open) throw Object.assign(new Error("Window closed"), { code: "WINDOW_NOT_FOUND" });
          return { ...base, windowId: "w2", tree: where === "blank" ? "- AXWindow" : ["- [9] AXWindow subrole=AXDialog \"提示\"", ...boxLines("  ", p.details === true)].join("\n") };
        }
        return { ...base, windowId: "w1", tree: main(p.details === true) };
      }
      case "invoke": case "click": {
        if (p.elementId === undefined) { w.hits.push("spot"); return { dispatched: true }; }
        const id = Number(p.elementId);
        if (id === 2) close();
        else if (id >= 30 && id < 30 + buttons.length) hit(buttons[id - 30]);
        else w.hits.push(id === 4 ? "main-删除" : `#${id}`);
        return { dispatched: true };
      }
      case "pressKey":
        w.keys.push([...(p.modifiers ?? []), p.key].join("+"));
        if (p.key === "w") close();
        return { dispatched: true };
      default: return { dispatched: true };
    }
  };
  return w;
}
const says = (answers) => {
  const seen = [];
  const decide = async (state, questions) => {
    const k = Object.keys(questions)[0];
    seen.push({ k, state, questions });
    const a = answers[k];
    if (a instanceof Error) throw a;
    if (a === undefined || a === null) return null;
    return { answers: Object.fromEntries(Object.keys(questions).filter((x) => answers[x]).map((x) => [x, { choice: answers[x], confidence: 0.95 }])) };
  };
  return { decide, seen };
};
async function act(w, commands, { state = createAgentState(), t0 = 0, ...deps } = {}) {
  let t = t0;
  const run = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, turn: 1, ...deps });
  const out = await run.run(state, { op: "act", app: "文稿", commands });
  return { state, took: t - t0, ...out };
}

const no = { close: "yes", discard: "no", force: "no" };
const at = (i) => `click @${BOX.x + 60 + i * 130 - WIN.x},${BOX.y + 125 - WIN.y}`;
const HELD = /用户还没同意/;

test("whatever the button is called, only 保存 / 取消 go straight through: by name, after the host closed the window, by position", async () => {
  for (const [text, b] of [
    ["要保存对文稿的更改吗？", "不保存"], ["要保存对文稿的更改吗？", "不保留"], ["要保存对文稿的更改吗？", "直接关闭"], ["有未保存的更改", "仍要关闭"], ["有未保存的更改", "仍然退出"],
    ["要保存更改吗？", "全部不保存"], ["要保存更改吗？", "关闭且不保存"], ["要保存更改吗？", "不用保存"], ["是否保存？", "不了"], ["有未保存的更改", "放弃所有更改"],
    ["Do you want to save the changes?", "Don’t Save"], ["Do you want to save the changes?", "Don't Save All"], ["Do you want to save the changes?", "Discard All"],
    ["You have unsaved changes", "Exit without Saving"], ["You have unsaved changes", "Close Anyway"], ["重新加载此网站？您所做的更改可能未保存。", "重新加载"],
    ["Reload site? Changes you made may not be saved.", "Reload"], ["保存草稿？", "删除草稿"], ["Save this draft?", "Delete Draft"], ["要儲存變更嗎？", "不儲存"],
    ["有未保存的内容，确定退出？", "退出"], ["有未保存的内容", "确认"], ["Do you want to save?", "Don't save changes"], ["保存更改？", "否，不保存"], ["是否保存更改？", "否"],
  ]) for (const mode of ["name", "closed", "position"]) for (const answer of ["no", "unsure", null, new Error("down")]) {
    const w = app({ open: mode === "name", onClose: () => {}, buttons: [b, "取消", "保存"], text });
    const state = createAgentState();
    const { decide } = says({ close: "yes", discard: answer });
    if (mode !== "name") await act(w, "window 关闭", { state, asked: "关掉", decide });
    const out = await act(w, mode === "position" ? at(0) : `click ${b}`, { state, asked: "关掉", decide });
    // 问不到决策模型：关窗口引出来的照拦；别的只拦名字本身就说明会丢的，和问要不要保留、更改的
    const held = typeof answer === "string" || mode !== "name" || discards(b) || asksKeep({ text });
    assert.equal(HELD.test(out.text), held, `${text} ${b} ${mode} ${answer}`);
    assert.equal(w.hits.length, held ? 0 : 1);
  }
  // 关窗口引出来的框，字里什么都没说：一样先核对
  const w = app({ open: false, onClose: () => {}, buttons: ["Nein", "Abbrechen", "Ja"], text: "Bericht" });
  const state = createAgentState();
  await act(w, "key cmd+w", { state, asked: "关掉", decide: says(no).decide });
  assert.match((await act(w, "click Nein", { state, asked: "关掉", decide: says(no).decide })).text, HELD);
  for (const b of ["保存", "取消"]) for (const how of [`click ${b}`, at(b === "保存" ? 2 : 1)]) {
    const x = app();
    const out = await act(x, how, { asked: "关掉" });
    assert.doesNotMatch(out.text, HELD, how);
    assert.equal(x.hits.length, 1);
  }
});

test("other confirmations are none of this guard's business, with or without the decision model", async () => {
  for (const [text, buttons, asked] of [
    ["此工作簿中的某些功能可能会丢失。是否要继续使用该格式？", ["是", "否"], "另存为 csv"], ["清空后数据将丢失，是否继续？", ["继续", "取消"], "把列表清空"],
    ["编辑日程", ["移除", "取消", "保存"], "把这个日程删掉"], ["放弃本次编辑的图片？", ["放弃", "取消"], "把这张裁剪取消掉"], ["网络中断不会丢失数据，是否继续？", ["继续", "取消"], "继续同步"],
    ["确定离开会议？", ["离开", "取消"], "离开会议"], ["退出登录后草稿会丢失，确定退出？", ["确定", "取消"], "退出登录"], ["是否保存密码？", ["否", "是"], "登录"],
  ]) for (const decide of [says({ discard: "no", loses: "no" }).decide, undefined]) for (const how of [`click ${buttons[0]}`, at(0), "wait 0.1s\nkey return"]) {
    const w = app({ text, buttons });
    const out = await act(w, how, { asked, decide });
    assert.doesNotMatch(out.text, HELD, `${text} ${how}`);
    assert.equal(w.hits.length + w.keys.length, 1, out.text);
  }
});

test("the user already said not to save: done in one go; the question carries the box, all buttons, the one to press and the user's words", async () => {
  const w = app({ open: false, onClose: () => {} });
  const { decide, seen } = says({ close: "yes", discard: "yes" });
  const state = createAgentState();
  await act(w, "window 关闭", { state, asked: "关掉，不用保存", decide });
  const out = await act(w, "click 不保存", { state, asked: "关掉，不用保存", decide });
  assert.equal(out.ok, true, out.text);
  assert.deepEqual(w.hits, ["不保存"]);
  const [q, ...more] = seen.filter((x) => x.k === "discard");
  assert.equal(more.length, 0);
  assert.equal(q.state.user_said, "关掉，不用保存");
  assert.equal(q.state.press, "不保存");
  assert.deepEqual(q.state.buttons, ["不保存", "取消", "保存"]);
  assert.match(q.state.box_text, /要保存对文稿的更改吗/);
  assert.match(q.questions.discard.instructions, /是不是用户要的/);
  // 下一个框重新问
  w.open = true;
  const next = await act(w, "click 不保存", { state, asked: "关掉，不用保存", decide: says({ discard: "no" }).decide });
  assert.match(next.text, HELD);
});

test("no decision model: after being asked, typing back exactly what the button says is enough — once, for that box only", async () => {
  for (const b of ["不保存", "Don’t Save", "仍要关闭"]) {
    const w = app({ open: false, onClose: () => {}, buttons: [b, "取消", "保存"], text: "有未保存的更改" });
    const state = createAgentState();
    await act(w, "key cmd+w", { state, asked: "关掉" });
    const say = b.replace("’", "'");
    const first = await act(w, `click ${b}`, { state, asked: say });
    assert.match(first.text, /请用户直接打字回「.+」，不要用选项卡/); // 没问过之前，一样的话也先问
    assert.deepEqual(w.hits, []);
    let turn = 2;
    for (const other of [`${say}（先别点）`, `别${say}`, `${say}？`, `${say}吧`, "先存一下", `关掉\n（问题卡上选了：${say}，问题是：要保存吗）`]) {
      const out = await act(w, `click ${b}`, { state, asked: other, turn: turn++ });
      assert.match(out.text, HELD, other);
    }
    assert.match((await act(w, `click ${b}`, { state, asked: say, turn: turn++, decide: says({ discard: "no" }).decide })).text, HELD, "the model answered: its answer counts");
    const out = await act(w, `click ${b}`, { state, asked: `${say}。`, turn: turn++ });
    assert.deepEqual(w.hits, [b], out.text);
    w.open = true;
    await act(w, `click ${b}`, { state, asked: `${say}。`, turn: turn - 1 });
    assert.deepEqual(w.hits, [b], "the next box needs its own answer");
  }
  // 停在一个框上，回的话不能用在另一个框上
  const state = createAgentState();
  await act(app(), "click 不保存", { state, asked: "关掉" });
  const other = app({ text: "要保存对预算表的更改吗？" });
  assert.match((await act(other, "click 不保存", { state, asked: "不保存", turn: 2 })).text, HELD);
});

test("not a turn the user opened: never", async () => {
  const w = app();
  const out = await act(w, "click 不保存", { asked: "不保存", openedByUser: () => false, decide: says({ discard: "yes" }).decide });
  assert.deepEqual(w.hits, [], out.text);
});

test("an ordinary close with nothing unsaved: same time, reads and questions as before", async () => {
  const w = app({ open: false });
  const { decide, seen } = says({ close: "yes" });
  const out = await act(w, "window 关闭", { asked: "关掉文稿", decide });
  assert.equal(out.ok, true, out.text);
  assert.deepEqual(seen.map((q) => q.k), ["close"]);
  assert.equal(w.reads, 2);
  assert.equal(out.took, 800);
  for (const d of [undefined, says({ close: null }).decide]) {
    const x = app({ open: false });
    const r = await act(x, "window 关闭", { asked: "关掉文稿", decide: d });
    assert.equal(x.closed, true, r.text);
    assert.equal(x.reads, 2);
  }
});

test("keys: right after closing, and whenever such a box is open, Return / Space / ⌘D only press 保存 or 取消", async () => {
  for (const where of ["sheet", "window"]) for (const [key, focus, held] of [["return", "不保存", true], ["return", undefined, true], ["space", "不保存", true], ["space", undefined, true], ["cmd+d", undefined, true], ["cmd+delete", undefined, true], ["return", "保存", false], ["space", "取消", false], ["escape", undefined, false]]) {
    const w = app({ open: false, onClose: (x) => { x.focus = focus; }, where });
    const out = await act(w, `key cmd+w\nkey ${key}`, { asked: "关掉", decide: says(no).decide });
    assert.equal(w.keys.length, held ? 1 : 2, `${where} ${key} ${focus}\n${out.text}`);
  }
  const web = app({ buttons: ["离开", "取消"], text: "离开此网站？您所做的更改可能未保存。" });
  await act(web, "wait 0.1s\nkey return", { asked: "刷新", decide: says(no).decide });
  assert.deepEqual(web.keys, []);
  // 没有这种框：不多读
  const plain = app({ open: false });
  await act(plain, "wait 0.1s\nkey return", { asked: "x" });
  const plain2 = app({ open: false });
  await act(plain2, "wait 0.1s\nkey tab", { asked: "x" });
  assert.equal(plain.reads, plain2.reads);
  assert.deepEqual(plain.keys, ["return"]);
});

test("a box whose content cannot be read, right after closing: held until the user said what they want", async () => {
  for (const how of [`click @320,125`, "key return"]) for (const [answer, held] of [["no", true], [null, true], ["yes", false]]) {
    const w = app({ where: "blank", open: false, onClose: () => {} });
    const state = createAgentState();
    await act(w, "key cmd+w", { state, asked: "关掉", decide: says(no).decide });
    const out = await act(w, how, { state, asked: "关掉", decide: says({ close: "yes", discard: answer }).decide });
    assert.equal(HELD.test(out.text), held, `${how} ${answer}\n${out.text}`);
  }
});

test("a page-drawn layer that asks about unsaved changes counts; an 「未保存」 status next to buttons does not", async () => {
  const page = (rows) => parseTree(['- [1] AXWindow "页面"', '  - [2] AXWebArea "页面"', ...rows].join("\n"));
  const layer = page(["    - [3] AXGroup", '      - [4] AXStaticText "有未保存的更改，确定离开吗？"', '      - [5] AXButton "确定离开"', '      - [6] AXButton "再想想"']);
  assert.ok(askingBlock(layer, layer.rows.find((r) => r.name === "确定离开")));
  const bar = page(["    - [3] AXGroup", '      - [4] AXStaticText "未保存"', '      - [5] AXButton "导出"', '      - [6] AXButton "分享"']);
  assert.equal(askingBlock(bar, bar.rows.find((r) => r.name === "导出")), null);
});

test("force quit — menu, ⌘⌥⇧Esc, the system panel — has its own question; a stuck app can still be ended without the decision model", async () => {
  const withMenu = (w) => {
    const base = w.call;
    w.call = async (m, p) => {
      const r = await base(m, p);
      if (m === "getState" && p.includeMenus) r.tree += "\n" + ["- [60] AXMenuBar", '  - [61] AXMenuBarItem "Apple"', "    - [62] AXMenu", '      - [63] AXMenuItem "强制退出文稿" id="_forceQuitRequested:"'].join("\n");
      return r;
    };
    return w;
  };
  const ways = [
    ["menu Apple > 强制退出文稿", () => withMenu(app({ open: false })), (w) => w.hits.includes("#63")],
    ["key cmd+alt+shift+escape", () => app({ open: false }), (w) => w.keys.length > 0],
    ["click 强制退出", () => app({ text: "选择没有响应的应用", buttons: ["强制退出"] }), (w) => w.hits.includes("强制退出")],
    [at(0), () => app({ text: "选择没有响应的应用", buttons: ["强制退出"] }), (w) => w.hits.length > 0],
    ["wait 0.1s\nkey return", () => app({ text: "选择没有响应的应用", buttons: ["强制退出"] }), (w) => w.keys.length > 0],
  ];
  for (const [cmd, make, did] of ways) {
    for (const [force, want] of [["no", false], ["unsure", false], [null, false], ["yes", true]]) {
      const w = make();
      const { decide, seen } = says({ close: "yes", force });
      const out = await act(w, cmd, { asked: "关掉它", decide });
      assert.equal(did(w), want, `${cmd} ${force}\n${out.text}`);
      assert.deepEqual(seen.map((q) => q.k).filter((k) => k !== "kind"), ["force"], cmd);
    }
    const w = make();
    const state = createAgentState();
    assert.match((await act(w, cmd, { state, asked: "它卡死了，强制退出它" })).text, /请用户直接打字回「强制退出」/);
    assert.equal(did(w), false);
    const out = await act(w, cmd, { state, asked: "强制退出", turn: 2 });
    assert.equal(did(w), true, `${cmd}\n${out.text}`);
  }
});

test("only small confirm-like boxes that mention saving or losing are worth a question; file names in quotes and page text do not count", () => {
  const sheet = (text, buttons, extra = []) => boxesIn(parseTree(['- [1] AXWindow "文稿"', '  - [2] AXSheet "提示"', `    - [3] AXStaticText "${text}"`, ...extra, ...buttons.map((b, i) => `    - [${10 + i}] AXButton "${b}"`)].join("\n"))).some(asksAbout);
  for (const s of ["您要保存对“第三季度销售数据汇总（最终版）.xlsx”所做的更改吗？", "要保留这个新文稿“未命名”吗？", "当前内容尚未保存", "Do you want to keep this new document?", "Leave site? Changes you made may not be saved.", "退出后已填写的内容将丢失"]) assert.ok(sheet(s, ["甲", "乙"]), s);
  assert.ok(sheet("确定吗？", ["放弃", "返回"]));
  for (const s of ["要移动“保存的更改.docx”吗？", "确定离开会议？", "File exported"]) assert.ok(!sheet(s, ["甲", "乙"]), s);
  assert.ok(!sheet("要保存吗？", ["甲"], ['    - [4] AXTextArea "正文"']), "an editor");
  assert.ok(!sheet("要保存吗？", Array.from({ length: 12 }, (_, i) => `按钮 ${i}`)), "a toolbar");
  assert.ok(saysLabel("不保存。", "不保存(N)"));
  assert.ok(!saysLabel("不保存（错了）", "不保存"));
  assert.ok(keeps("保存(S)") && keeps("取消") && !keeps("不保存") && !keeps("全部保存吗"));
  assert.ok(discards("不保存(N)") && discards("Don’t Save") && !discards("删除") && !discards("否"));
});

test("menus: 还原 in the File menu loses work and is held; with such a box open any other item is held too; 撤销-like 还原 elsewhere is not", async () => {
  const menus = ["- [60] AXMenuBar", '  - [61] AXMenuBarItem "文件"', "    - [62] AXMenu", '      - [63] AXMenuItem "还原"', '      - [64] AXMenuItem "关闭全部而不保存"', '      - [65] AXMenuItem "存储"', '      - [66] AXMenuItem "打印"',
    '  - [71] AXMenuBarItem "窗口"', "    - [72] AXMenu", '      - [73] AXMenuItem "还原"'].join("\n");
  const make = (open) => {
    const w = app({ open });
    const base = w.call;
    w.call = async (m, p) => { const r = await base(m, p); if (m === "getState" && p.includeMenus) r.tree += `\n${menus}`; return r; };
    return w;
  };
  for (const [open, item, answer, held] of [
    [false, "文件 > 还原", "no", true], [false, "文件 > 还原", null, true], [false, "文件 > 还原", "yes", false], [false, "文件 > 关闭全部而不保存", "no", true],
    [false, "窗口 > 还原", "no", false], [false, "文件 > 打印", "no", false], [true, "文件 > 打印", "no", true], [true, "文件 > 存储", "no", false],
  ]) {
    const w = make(open);
    const out = await act(w, `menu ${item}`, { asked: "关掉它", decide: says({ discard: answer }).decide });
    assert.equal(HELD.test(out.text), held, `${open} ${item} ${answer}\n${out.text}`);
    assert.equal(w.hits.length, held ? 0 : 1);
  }
});

test("cua and cua_run_code do not act while such a box is open; reading and Esc are fine, and it clears once the box is gone", async () => {
  const { gateRawCua } = await import(join(LIB, "gate.js"));
  const { saveBoxOpen } = await import(join(LIB, "run.js"));
  const { saveBoxInText } = await import(join(LIB, "save-box.js"));
  const w = app();
  const state = createAgentState();
  await act(w, "wait 0.1s", { state, asked: "关掉" });
  assert.equal(saveBoxOpen(state), true);
  const gate = (method, params = {}) => gateRawCua({ method, params }, { saveBox: saveBoxOpen(state) });
  assert.match(gate("click", { elementId: "30" }), /用 desktop 点它/);
  assert.match(gate("pressKey", { key: "return" }), /用 desktop 点它/);
  assert.equal(gate("pressKey", { key: "escape" }), null);
  assert.equal(gate("getState"), null);
  w.open = false;
  await act(w, "wait 0.1s", { state, asked: "关掉" });
  assert.equal(saveBoxOpen(state), false);
  assert.equal(gate("click", { elementId: "4" }), null);
  // 单独弹出的框：宿主停下时记着，窗口没了就不算
  const x = app({ where: "window", open: false, onClose: () => {} });
  const st = createAgentState();
  await act(x, "window 关闭", { state: st, asked: "关掉", decide: says(no).decide });
  assert.equal(saveBoxOpen(st, 1000), true);
  assert.equal(saveBoxOpen({ ...st, stale: true }, 200_000), false, "not seen for a while");
  assert.match(gateRawCua({ method: "pressKey", params: { key: "escape", modifiers: ["cmd", "alt", "shift"] } }, { saveBox: true }), /用 desktop 点它/);
  x.open = false;
  await act(x, "wait 0.1s", { state: st, asked: "关掉" });
  assert.equal(saveBoxOpen(st), false);
  assert.equal(saveBoxInText('- [1] AXWindow "文稿"\\n  - [2] AXSheet "提示"\\n    - AXStaticText "要保存更改吗？"'), true);
  assert.equal(saveBoxInText('- [1] AXWindow "文稿"\n  - [2] AXSheet "提示"\n    - AXStaticText "清空后数据将丢失"'), false);
});

test("「删除」 in an event editor (saving is offered there too, nothing says unsaved) is not held", async () => {
  for (const decide of [says({ discard: "no", loses: "no" }).decide, undefined]) for (const how of ["click 删除 [2]", at(0)]) {
    const w = app({ text: "编辑日程", buttons: ["删除", "取消", "保存"] });
    const out = await act(w, how, { asked: "把这个日程删掉", decide });
    assert.doesNotMatch(out.text, HELD);
    assert.equal(w.hits.length, 1, out.text);
    assert.notEqual(w.hits[0], "main-删除");
  }
});

test("「删除」 in a box asking whether to keep a new document: held after a close, and with the model saying it loses work", async () => {
  const text = "要保留这个新文稿“未命名”吗？";
  const buttons = ["删除", "取消", "保存"];
  const w = app({ text, buttons });
  assert.match((await act(w, "click 删除 [2]", { asked: "打开另一个文件", decide: says({ discard: "no", loses: "yes" }).decide })).text, HELD);
  const x = app({ text, buttons, open: false, onClose: () => {} });
  const state = createAgentState();
  await act(x, "key cmd+w", { state, asked: "关掉" });
  assert.match((await act(x, "click 删除 [2]", { state, asked: "关掉" })).text, HELD);
  assert.deepEqual([w.hits, x.hits], [[], []]);
});

test("one request asks both: would it lose unsaved work, and is it what the user wants; unsure counts as losing; the same button is asked once", async () => {
  for (const [loses, discard, held] of [["no", "no", false], ["yes", "yes", false], ["yes", "no", true], ["yes", "unsure", true], ["unsure", "no", true], ["unsure", "yes", false], ["no", "unsure", false]]) {
    const w = app({ text: "有未保存的内容，确定退出编辑？", buttons: ["退出", "取消"] });
    const { decide, seen } = says({ loses, discard });
    const state = createAgentState();
    const out = await act(w, "click 退出", { state, asked: "回到列表", decide });
    assert.equal(HELD.test(out.text), held, `${loses} ${discard}`);
    const asked = seen.filter((q) => q.k === "discard");
    assert.deepEqual(asked.map((q) => Object.keys(q.questions)), [["discard", "loses", "bare"]]);
    if (!held) continue;
    await act(w, "click 退出", { state, asked: "回到列表", decide });
    assert.equal(seen.filter((q) => q.k === "discard").length, 1);
  }
});

test("no decision model, not from a close: held when the button says it loses work or the box asks about keeping or changes", async () => {
  for (const [text, b, held] of [["您要保存对“第三季度销售数据汇总（最终版）.xlsx”所做的更改吗？", "不保存", true], ["确定放弃本次修改？", "放弃修改", true], ["Want to save your changes to 'Book1.xlsx'?", "Don't Save", true],
    ["草稿已自动保存 10:20", "发出去", false], ["确定退出登录吗？聊天记录不会被保存", "退出", false], ["我们不会保存你的照片", "同意", false], ["放弃编辑？", "放弃", false], ["要保留这个新文稿“未命名”吗？", "删除", true], ["Do you want to keep this new document “Untitled”?", "Delete", true], ["是否保存对“年度预算汇总.docx”的更改？", "否", true], ["要移动“保留的更改.docx”吗？", "移动", false], ["草稿发给谁？", "发给全部", false]]) for (const how of [`click ${b}`, at(0)]) {
    const w = app({ text, buttons: [b, "取消"] });
    const out = await act(w, how === "click 删除" ? "click 删除 [2]" : how, { asked: "继续" });
    assert.equal(HELD.test(out.text), held, `${text} ${how}`);
    assert.equal(w.hits.length, held ? 0 : 1);
  }
});

test("a slow app: the box comes up after something else was done in between, and is still the close's", async () => {
  for (const mid of ["click 删除", "key cmd+b", "wait 4s\nkey cmd+b"]) for (const b of ["删掉", "不保存"]) {
    const w = app({ open: false, onClose: (x) => { x.open = false; }, buttons: [b, "取消", "保存"], text: "要保留这个新文稿“未命名”吗？" });
    const state = createAgentState();
    await act(w, "key cmd+w", { state, asked: "关掉" });
    await act(w, mid, { state, asked: "关掉", t0: 1000 });
    w.open = true;
    state.stale = true;
    assert.match((await act(w, `click ${b}`, { state, asked: "关掉", t0: 8000 })).text, HELD, `${mid} ${b}`);
  }
});

test("what the host itself opened after a close is not the close's box; an old close is forgotten", async () => {
  for (const [open, t0] of [["key cmd+n", 1000], ["click 删除", 100_000]]) for (const how of ["click 加上", "key return"]) {
    const w = app({ open: false, onClose: (x) => { x.open = false; }, buttons: ["加上", "取消"], text: "标题" });
    const state = createAgentState();
    await act(w, "key cmd+w", { state, asked: "关掉这个，再建一个" });
    await act(w, open, { state, asked: "关掉这个，再建一个", t0 });
    w.open = true;
    state.stale = true;
    assert.doesNotMatch((await act(w, how, { state, asked: "关掉这个，再建一个", t0: t0 + 1000 })).text, HELD, `${open} ${how}`);
  }
});

test("an unreadable small window after a close: only a click on it is held; the rest of the window and the keys go on", async () => {
  const w = app({ open: false, onClose: (x) => { x.open = false; x.pop = true; } });
  const state = createAgentState();
  const go = (cmd, t0) => act(w, cmd, { state, asked: "关掉这个标签，然后接着写", t0 });
  await go("key cmd+w", 0);
  for (const cmd of ["key return", "key cmd+b", "click @100,300", "click 删除"]) assert.doesNotMatch((await go(cmd, 1000)).text, HELD, cmd);
  assert.match((await go(`click @${POP.x - WIN.x + 50},${POP.y - WIN.y + 50}`, 2000)).text, HELD);
  assert.doesNotMatch((await go(`click @${POP.x - WIN.x + 50},${POP.y - WIN.y + 50}`, 100_000)).text, HELD);
});

test("a remembered box whose window turned unreadable does not hold the rest of the app", async () => {
  const w = app({ where: "window", open: false, onClose: () => {} });
  const state = createAgentState();
  await act(w, "window 关闭", { state, asked: "关掉", decide: says(no).decide });
  assert.ok(state.saveAsk);
  const base = w.call;
  w.call = async (m, p) => {
    if (m === "getState" && p?.windowId === "w2") throw Object.assign(new Error("NATIVE_TIMEOUT"), { code: "NATIVE_TIMEOUT" });
    const r = await base(m, p);
    return m === "getState" ? { ...r, focusedWindowId: "w1" } : r;
  };
  for (const cmd of ["key cmd+b", "key return", "click 删除", "click @100,560"]) assert.doesNotMatch((await act(w, cmd, { state, asked: "加粗", turn: 2, t0: 5000 })).text, HELD, cmd);
});

test("keys: a box in the page without the focus does not take them; text in the editor does not count", async () => {
  const w = app({ where: "none", open: false });
  const base = w.call;
  w.call = async (m, p) => { const r = await base(m, p); if (m === "getState") r.tree += '\n  - [40] AXGroup subrole=AXApplicationDialog "写邮件"\n    - [41] AXStaticText "要保存草稿吗？"\n    - [42] AXButton "不保存"\n  - [43] AXTextArea "代码" = "// 没有保存的改动时？"'; return r; };
  const { decide, seen } = says(no);
  const out = await act(w, "wait 0.1s\nkey cmd+b\nkey return", { asked: "加粗", decide });
  assert.doesNotMatch(out.text, HELD);
  assert.deepEqual([w.keys.length, seen.length], [2, 0]);
});

test("「强制退出其他设备」 is not force quitting an app", async () => {
  const w = app({ text: "其他设备已登录", buttons: ["强制退出其他设备", "取消"] });
  await act(w, "click 强制退出其他设备", { asked: "把别的设备踢下线", decide: says(no).decide });
  assert.deepEqual(w.hits, ["强制退出其他设备"]);
});

const sure = (confidence, answers) => async (_, questions) => (questions.discard ? { answers: Object.fromEntries(Object.entries(answers).map(([k, choice]) => [k, { choice, confidence }])) } : questions.close ? { answers: { close: { choice: "yes", confidence: 0.99 } } } : null);

test("work would be lost: 「the user wants it」 has to be nearly certain; nothing lost: no bar", async () => {
  for (const [confidence, loses, held] of [[0.94, "yes", true], [0.94, "unsure", true], [0.95, "yes", false], [0.3, "no", false]]) {
    const w = app();
    const out = await act(w, "click 不保存", { asked: "关掉这个，下一份继续改", decide: sure(confidence, { discard: "yes", loses }) });
    assert.equal(HELD.test(out.text), held, `${confidence} ${loses}`);
    assert.equal(w.hits.length, held ? 0 : 1);
  }
});

test("asked about this box, the user answers in a later turn: no bar — for that box only, once", async () => {
  const wants = sure(0.6, { discard: "yes", loses: "yes" });
  for (const stop of ["click 不保存", "window 关闭"]) for (const where of ["sheet", "window"]) {
    const make = () => app({ where, open: stop !== "window 关闭", onClose: () => {} });
    const w = make();
    const state = createAgentState();
    await act(w, stop, { state, asked: "关掉", decide: sure(0.99, { discard: "no", loses: "yes" }) });
    assert.match((await act(w, "click 不保存", { state, asked: "关掉", decide: wants })).text, HELD, "same turn");
    const box = w.call;
    // 换成别的文稿的框：上次的回话不算
    w.call = async (m, p) => { const r = await box(m, p); if (m === "getState") r.tree = r.tree.replace("对文稿的", "对预算表的"); return r; };
    state.stale = true;
    if (where === "sheet") assert.match((await act(w, "click 不保存", { state, asked: "不用", turn: 2, decide: wants })).text, HELD, "another box");
    w.call = box;
    const v = make();
    const st = createAgentState();
    await act(v, stop, { state: st, asked: "关掉", decide: sure(0.99, { discard: "no", loses: "yes" }) });
    await act(v, "click 不保存", { state: st, asked: "不用", turn: 2, decide: wants });
    assert.deepEqual(v.hits, ["不保存"], `${stop} ${where}`);
    v.open = true;
    st.stale = true;
    assert.match((await act(v, "click 不保存", { state: st, asked: "不用", turn: 2, decide: wants })).text, HELD, "once");
    assert.match((await act(v, "click 不保存", { state: st, asked: "不用", turn: 2, decide: wants })).text, HELD);
  }
});

test("the box went away unanswered: the same words in a new one need their own answer", async () => {
  const w = app();
  const state = createAgentState();
  await act(w, "click 不保存", { state, asked: "关掉", decide: sure(0.99, { discard: "no", loses: "yes" }) });
  w.open = false;
  await act(w, "wait 0.1s\nclick 删除", { state, asked: "关掉" });
  w.open = true;
  state.stale = true;
  assert.match((await act(w, "click 不保存", { state, asked: "继续", turn: 2, decide: sure(0.6, { discard: "yes", loses: "yes" }) })).text, HELD);
});

test("asked, then the user or the host chose 保存 / 取消: a later box with the same words needs its own answer", async () => {
  const wants = (confidence) => sure(confidence, { discard: "yes", loses: "yes" });
  const asks = sure(0.99, { discard: "no", loses: "yes" });
  for (const stop of ["click 不保存", "window 关闭"]) for (const where of ["sheet", "window"]) for (const choice of ["保存", "取消"]) for (const how of ["host", "user"]) for (const next of ["window 关闭", "key cmd+w"]) {
    const w = app({ where, open: stop !== "window 关闭", onClose: () => {} });
    const state = createAgentState();
    await act(w, stop, { state, asked: "关掉", decide: asks });
    assert.match((await act(w, "click 不保存", { state, asked: "关掉", decide: asks })).text, HELD);
    if (how === "host") await act(w, `click ${choice}`, { state, asked: choice, turn: 2, decide: asks });
    else w.open = false;
    const before = w.hits.length;
    // 又改了些内容，或者换成下一个标签：框里的字一样
    await act(w, next, { state, asked: "直接关掉", turn: 3, t0: 5000, decide: wants(0.9) });
    assert.equal(w.open, true);
    assert.match((await act(w, "click 不保存", { state, asked: "直接关掉", turn: 3, t0: 6000, decide: wants(0.9) })).text, HELD, `${stop} ${where} ${choice} ${how} ${next}`);
    assert.equal(w.hits.length, before);
  }
  // 点了保存，马上又弹出下一份的、一样的框：中间没有读到过它不在
  for (const choice of ["保存", "取消"]) {
    const w = app();
    const state = createAgentState();
    await act(w, "click 不保存", { state, asked: "关掉", decide: asks });
    const base = w.call;
    w.call = async (m, p) => { const r = await base(m, p); w.open = true; return r; };
    await act(w, `click ${choice}`, { state, asked: choice, turn: 2, decide: asks });
    assert.match((await act(w, "click 不保存", { state, asked: "直接关掉", turn: 3, decide: wants(0.9) })).text, HELD, choice);
    assert.deepEqual(w.hits, [choice]);
  }
});

test("asked, and a later read no longer shows the box: forgotten, also without a decision model; after ten minutes too", async () => {
  const asks = sure(0.99, { discard: "no", loses: "yes" });
  const wants = sure(0.6, { discard: "yes", loses: "yes" });
  for (const where of ["sheet", "window"]) for (const model of [true, false]) for (const [gone, t0, held] of [[true, 5000, true], [false, 5000, false], [false, 11 * 60_000, true]]) {
    const w = app({ where });
    const state = createAgentState();
    assert.match((await act(w, "click 不保存", { state, asked: "关掉", ...(model ? { decide: asks } : {}) })).text, HELD);
    if (gone) w.open = false;
    state.stale = true;
    await act(w, "wait 0.1s\nfind 正文", { state, asked: "看看写到哪了", turn: 2, t0: t0 - 1000, ...(model ? { decide: asks } : {}) });
    w.open = true;
    state.stale = true;
    const out = await act(w, "click 不保存", { state, asked: "不保存", turn: 3, t0, ...(model ? { decide: wants } : {}) });
    assert.equal(HELD.test(out.text), held, `${where} ${model} ${gone} ${t0}`);
    assert.equal(w.hits.length, held ? 0 : 1);
  }
});

test("after a close without a decision model: a box about something else goes on; one about saving, a button that says it loses work, or no readable words is held", async () => {
  for (const [text, b, held] of [["要连接到蓝牙耳机吗？", "确定", false], ["确定删除这 3 封邮件？", "确定", false], ["标题", "不保存", true], ["当前内容尚未保存", "确定", true]]) {
    const w = app({ open: false, onClose: () => {}, text, buttons: [b, "取消"] });
    const state = createAgentState();
    await act(w, "key cmd+w", { state, asked: "关掉" });
    assert.equal(HELD.test((await act(w, `click ${b}`, { state, asked: "关掉" })).text), held, text);
  }
  const w = app({ where: "blank", open: false, onClose: () => {} });
  const state = createAgentState();
  await act(w, "key cmd+w", { state, asked: "关掉" });
  assert.match((await act(w, "key return", { state, asked: "关掉" })).text, HELD);
});

test("⌘A, ⌘C and ⌘S go through while the box is open; the same letters with more keys do not", async () => {
  for (const [key, held] of [["cmd+a", false], ["cmd+c", false], ["cmd+s", false], ["cmd+d", true], ["cmd+shift+s", true]]) {
    const w = app();
    const out = await act(w, `wait 0.1s\nkey ${key}`, { asked: "关掉", decide: says(no).decide });
    assert.equal(HELD.test(out.text), held, key);
    assert.equal(w.keys.length, held ? 0 : 1);
  }
});

test("whether 「直接关掉」 alone agrees to losing work is one switch: it adds one question and leaves the other two as they were; not once the user was asked", async () => {
  const ask = async (extra, bare) => {
    const w = app();
    const state = createAgentState();
    const seen = [];
    const decide = async (_, questions) => { if (!questions.discard) return null; seen.push(questions); return { answers: { discard: { choice: "yes", confidence: 0.99 }, loses: { choice: "yes", confidence: 0.99 }, ...(questions.bare ? { bare: { choice: bare, confidence: 0.99 } } : {}) } }; };
    await act(w, "click 不保存", { state, asked: "直接关掉", decide, ...extra });
    const first = w.hits.length;
    if (!first) await act(w, "click 不保存", { state, asked: "直接关掉", turn: 2, decide, ...extra });
    return { first, second: w.hits.length, seen };
  };
  const now = await ask({ bareCloseAgrees: true });
  assert.deepEqual([now.first, Object.keys(now.seen[0])], [1, ["discard", "loses"]]);
  const strict = await ask({}, "bare"); // 默认：先问
  assert.deepEqual([strict.first, strict.second], [0, 1], "asked already: it is an answer");
  assert.deepEqual(strict.seen.map((q) => Object.keys(q)), [["discard", "loses", "bare"], ["discard", "loses"]]);
  assert.deepEqual({ ...strict.seen[0], bare: undefined }, { ...now.seen[0], bare: undefined });
  assert.equal((await ask({}, "said")).first, 1);
});
