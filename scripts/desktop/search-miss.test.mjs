// dsh-qiao-desktop: 往搜索框里填了一个名称，结果里有没有对得上的一项（lib/search-miss.js）。拿不准就放行。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/search-miss.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop");
const { parseTree } = await import(join(PLUGIN, "lib/tree.js"));
const { askNote, endNote, enteredNote, freshMatches, missNote, nameDistance, nameLike, pinyinOf, rowKind, searchOutcome, selectOutcome, soundHits, soundSearched } = await import(join(PLUGIN, "lib/search-miss.js"));

const q = JSON.stringify;
// 一个应用窗口：搜索框、左边最近的会话（表格：行 > 格 > 字）；results 给了就多出一层结果。
// 结果一项：字（平铺，像 IM 的搜索弹层）；{ row: [字…] } 表格的一行；{ field: 值 } 一行里的输入框；{ icon: true } 只有图标。
function tree({ recent = [], query = "", results = null, list = null } = {}) {
  const item = (r, d) => {
    const pad = "  ".repeat(d);
    if (typeof r === "string") return [`${pad}- AXStaticText ${q(r)}`];
    const head = [`${pad}- AXRow`, `${pad}  - AXCell`];
    if (r.row) return [...head, ...r.row.map((t) => `${pad}    - AXStaticText ${q(t)}`)];
    if (r.field) return [...head, `${pad}    - [9] AXTextField = ${q(r.field)}`];
    return [...head, `${pad}    - AXImage`];
  };
  return parseTree([
    ...(results ? ["- [1] AXDialog", '  - AXList id="search_list"', ...results.flatMap((r) => item(r, 2))] : []),
    '- [2] AXWindow "聊天"',
    `  - [3] AXTextField subrole=AXSearchField "搜索" = ${q(query)}${query ? " focused" : ""}`,
    '  - AXTable "会话"',
    ...(list ?? recent).flatMap((r) => item(typeof r === "string" ? { row: [r] } : r, 2)),
  ].join("\n"));
}
const field = { role: "AXTextField", name: "搜索", placeholder: "" };
const recent = ["文件传输助手", "产品部周会 张伟: 收到 10:02", "远山电气 报价单 昨天"];
const before = tree({ recent });
const look = (query, results, rec = recent) => searchOutcome({ before: rec === recent ? before : tree({ recent: rec }), after: tree({ recent: rec, query, results }), query, field });
const REAL = ["搜索网络结果", "黄晓明", "黄小明", "黄小明演员", "黄晓明电影", "黄晓鸣", "黄小名", "黄晓明简历"];

test("rowKind: holding the name counts, also after a space, brackets or a colon; only the name inside quotes is an echo", () => {
  for (const t of ["张三", "张三 产品部", "某某科技张三", "远山 张三", "【远山】张三", "昵称：张三", "搜一搜 张三", "李四: 张三说的"]) assert.equal(rowKind(t, "张三"), "match", t);
  assert.equal(rowKind("汤姆(Tom)", "Tom"), "match");
  assert.equal(rowKind("在网上搜索“张三”", "张三"), "echo");
  assert.equal(rowKind("「张三」", "张三"), "echo");
  assert.equal(rowKind('搜索 "张三"', "张三"), "echo");
  assert.equal(rowKind("“张三” 张三", "张三"), "match");
  assert.equal(rowKind("李四", "张三"), null);
});

test("nameLike: anything short with words in it; not several lines", () => {
  for (const s of ["张三", "星辰数字日常工作群", "某某科技有限公司", "Q4 预算.xlsx", "怎么重置密码"]) assert.ok(nameLike(s), s);
  for (const s of ["张", "", "a\nb"]) assert.ok(!nameLike(s), s);
});

test("nameDistance: same sound costs little, other characters cost more", () => {
  assert.equal(nameDistance("张三", "张三"), 0);
  assert.equal(nameDistance("张珊", "张三"), 1);
  assert.equal(nameDistance("章三", "张三"), 1);
  assert.ok(nameDistance("张四", "张三") >= 3);
});

test("real case: a run of suggestions with sound-alikes, the exact name inside it → missing; the recent look-alike is offered", () => {
  const o = look("黄晓明", REAL, ["黄小鸣", "产品部周会"]);
  assert.equal(o.state, "missing");
  assert.deepEqual(o.candidates(), ["黄小鸣"]);
  assert.ok(o.bad.includes("黄小明") && o.bad.includes("黄晓明") && !o.bad.includes("搜索网络结果"));
});

test("colleagues whose names sound alike, one per row, the searched one among them → found (not suggestions); without that one → missing", () => {
  const names = ["张伟", "张卫", "张维", "张威", "张薇", "张蔚"];
  assert.equal(look("张伟", names).state, "found");
  assert.equal(look("张伟", names.map((t) => ({ row: [t] }))).state, "found");
  assert.equal(look("张伟", names.slice(1)).state, "missing");
});

test("a table row holding the name → found; remark names with spaces, brackets, colons → found (person, group, company)", () => {
  assert.equal(look("张三", [{ row: ["张三", "产品部"] }]).state, "found");
  assert.equal(look("张三", [{ row: ["远山 张三"] }, { row: ["【远山】张三"] }]).state, "found");
  assert.equal(look("Tom", [{ row: ["汤姆(Tom)"] }]).state, "found");
  assert.equal(look("星辰数字工作群", [{ row: ["[群] 星辰数字工作群", "12 人"] }]).state, "found");
  assert.equal(look("远山电气", [{ row: ["客户：远山电气有限公司"] }]).state, "found");
});

test("a run where every row starts with the name (王伟 contacts, 报价单 files) → found, not suggestions", () => {
  assert.equal(look("王伟", ["王伟", "王伟（销售）", "王伟华", "王伟 产品部", "王伟明"].map((t) => ({ row: [t] }))).state, "found");
  assert.equal(look("报价单", ["报价单 1.xlsx", "报价单 2.xlsx", "报价单-终版.docx", "报价单(旧)", "报价单备份"].map((t) => ({ row: [t] }))).state, "found");
});

test("text fields other than the search box count as results (a file name in Finder); the search box itself does not", () => {
  assert.equal(look("报价单", [{ field: "报价单.xlsx" }]).state, "found");
  // 只有搜索框变了（里面的字就是填的）：什么都没变
  const o = searchOutcome({ before, after: tree({ recent, query: "报价单" }), query: "报价单", field });
  assert.equal(o.state, "unsure");
  assert.equal(o.changed, false);
});

test("new rows with only icons → unsure", () => {
  const o = searchOutcome({ before: tree({ list: ["甲"] }), after: tree({ list: ["甲", { icon: true }, { icon: true }], query: "报价单" }), query: "报价单", field });
  assert.equal(o.state, "unsure");
});

test("content search, pinyin letters, or a couple of look-alikes without a suggestion run → unsure (left alone)", () => {
  assert.equal(look("怎么重置密码", [{ row: ["重置密码的步骤"] }, { row: ["密码找回指南"] }]).state, "unsure");
  assert.equal(look("zhangsan", ["张三", "张珊", "章三", "张山", "张杉"].map((t) => ({ row: [t] }))).state, "unsure");
  assert.equal(look("张三", [{ row: ["张珊"] }, { row: ["章三"] }]).state, "unsure");
  assert.equal(look("张三", ["搜一搜 张三", "网络搜索"]).state, "found");
});

test("only the typed words in quotes → missing; person, group and company alike, with look-alikes from the recent list", () => {
  for (const [name, rec, want] of [["张三", "张珊", "张珊"], ["星晨数字工作群", "星辰数字工作群", "星辰数字工作群"], ["远三电气", "远山电气 报价单", "远山电气"]]) {
    const o = look(name, [{ row: [`在网上搜索“${name}”`] }], [rec, "产品部周会"]);
    assert.equal(o.state, "missing", name);
    assert.deepEqual(o.candidates(), [want], name);
  }
});

test("a list filtered in place: the row is still there → found; something else left → unsure; nothing changed → unsure", () => {
  const list = ["张三", "李四", "王五"];
  const b = tree({ list });
  assert.equal(searchOutcome({ before: b, after: tree({ list: ["张三"], query: "张三" }), query: "张三", field }).state, "found");
  assert.equal(searchOutcome({ before: b, after: tree({ list: ["没有结果"], query: "赵六" }), query: "赵六", field }).state, "unsure");
  assert.equal(searchOutcome({ before: b, after: tree({ list, query: "赵六" }), query: "赵六", field }).state, "unsure");
});

test("freshMatches counts only the new rows that hold the name", () => {
  const b = tree({ recent: ["张三的群"] });
  assert.equal(freshMatches({ before: b, after: tree({ recent: ["张三的群"], query: "张三", results: [{ row: ["张三"] }, { row: ["李四"] }] }), query: "张三", field }), 1);
});

test("3000-row trees are judged within 50 ms", () => {
  const many = Array.from({ length: 1000 }, (_, i) => `会话 ${i} 某某: 一段比较长的消息内容 ${i}`);
  const b = tree({ list: many });
  const a = tree({ list: many, query: "黄晓明", results: REAL });
  assert.ok(a.rows.length >= 3000, String(a.rows.length));
  searchOutcome({ before: b, after: a, query: "黄晓明", field }); // 热身
  const t0 = performance.now();
  const o = searchOutcome({ before: b, after: a, query: "黄晓明", field });
  o.candidates();
  const ms = performance.now() - t0;
  assert.equal(o.state, "missing");
  assert.ok(ms < 50, `${ms.toFixed(1)} ms`);
});

test("the notes say what was not found and to ask which one, with candidates, in words that fit any name", () => {
  const n = missNote("张三", ["张珊", "章三"]);
  assert.match(n, /没找到「张三」/);
  assert.match(n, /ask_user_question/);
  assert.match(n, /是哪一个？/);
  assert.match(n, /「张珊」「章三」/);
  assert.match(endNote("某某科技"), /只是按这几个字搜内容就照常往下做/);
  assert.doesNotMatch(askNote("某某科技"), /哪个人/);
});

// ── 12-21 第二个真实例子：语音把「萍小萍」听成「李小萍」，打开着的聊天就是她 ──
// 搜索弹层里是一行小标题加一串平铺的、没编号没位置的字（输入补全）；主窗口里聊天标题、输入框都是「萍小萍」。
function chatTree({ query = "", layer = null, chat = "萍小萍", extra = [] } = {}) {
  return parseTree([
    ...(layer ? ["- [1] AXDialog", ...layer.map((t) => `  - AXStaticText ${q(t)}`)] : []),
    '- [2] AXWindow "微信"',
    `  - [3] AXTextField subrole=AXSearchField "搜索" = ${q(query)}${query ? " focused" : ""}`,
    '  - AXTable "会话"',
    ...["文件传输助手", "产品部周会"].flatMap((t) => ["    - AXRow", "      - AXCell", `        - AXStaticText ${q(t)}`]),
    `  - AXStaticText ${q(chat)}`,
    `  - [4] AXTextArea ${q(chat)}`,
    ...extra.map((t) => `  - AXStaticText ${q(t)}`),
  ].join("\n"));
}
const LAYER = ["猜你想搜", "李小萍", "李小萍吖", "李小萍2088", "李小萍子", "李小萍呀"];

test("real case 2: a heading over a flat run of the name plus a few letters (input completion) → missing; the open chat's look-alike is offered", () => {
  const o = searchOutcome({ before: chatTree(), after: chatTree({ query: "李小萍", layer: LAYER }), query: "李小萍", field });
  assert.equal(o.state, "missing");
  assert.equal(o.soft, true, "only the completion shape: a ⚠ before picking, the stop comes after (selectOutcome)");
  assert.equal(look("黄晓明", REAL, ["黄小鸣"]).soft, false, "a sound-alike run still stops before picking");
  assert.ok(o.candidates().includes("萍小萍"), q(o.candidates()));
  assert.ok(o.bad.includes("李小萍") && o.bad.includes("李小萍2088") && !o.bad.includes("猜你想搜"));
});

test("a heading that says web search: the name and its look-alikes under it are not contacts → missing, not soft; a contact above it is found", () => {
  const web = ["搜索网络结果", "李小萍", "李筱萍", "李晓影", "李小萍吖", "李晓薇"];
  const at = (layer) => searchOutcome({ before: chatTree(), after: chatTree({ query: "李小萍", layer }), query: "李小萍", field });
  const o = at(web);
  assert.deepEqual([o.state, o.soft, o.web], ["missing", false, true]);
  assert.equal(at(["联系人", "李小萍", ...web]).state, "found");
});

test("by sound: pinyin and initials of a name; hits read the same, not under the web heading, not left over from the first search", () => {
  assert.deepEqual(pinyinOf("李小萍"), { full: "lixiaoping", initials: "lxp" });
  assert.equal(pinyinOf("Tom"), null);
  assert.equal(pinyinOf("李"), null);
  const hits = (typed, layer, more = {}) => soundHits({ before: chatTree(), after: chatTree({ query: typed, layer }), query: "李小萍", typed, field, ...more });
  assert.deepEqual(hits("lixiaoping", ["联系人", "李筱萍", "搜索网络结果", "李晓萍"]), ["李筱萍"]);
  assert.deepEqual(hits("lixiaoping", ["联系人", "王大明"]), []);
  const old = chatTree({ query: "李小萍", layer: ["李晓萍", "李筱萍"] });
  assert.deepEqual(hits("lixiaoping", ["李晓萍", "李筱萍"], { old }), [], "the first search's rows are still there");
  // 搜索框按拼音前缀找：最后一个字听短了（hua / huang）也是按读音搜到的；中间的字不一样、多了字的不算
  const short = (layer) => soundHits({ before: chatTree(), after: chatTree({ query: "lixiaohua", layer }), query: "李小花", typed: "lixiaohua", field });
  assert.deepEqual(short(["联系人", "黎晓煌", "搜索网络结果", "李晓黄"]), ["黎晓煌"]);
  assert.deepEqual(short(["联系人", "李大煌", "李小煌煌"]), []);
});

test("by sound: the heard name is only the start of a long group name → a hit with its full name; sure only when it is one, on top, read by full pinyin", () => {
  const at = (layer, more = {}) => soundSearched({ before: chatTree(), after: chatTree({ query: "xinao", layer }), query: "新澳", typed: "xinao", field, ...more });
  const flatName = "鑫澳-海外沟通群";
  assert.deepEqual(at(["群聊", flatName, "搜索网络结果", "鑫澳网吧"]).names, [flatName]);
  assert.equal(at(["群聊", flatName, "搜索网络结果", "鑫澳网吧"]).sure?.name, flatName);
  assert.deepEqual(at(["群聊", flatName, "搜索网络结果"]).sure?.heads, ["群聊"], "the row above has to be a heading");
  assert.deepEqual(at([flatName, "搜索网络结果"]).sure?.heads, []);
  assert.deepEqual(at(["群聊", flatName, "聊天记录", flatName]).sure?.heads, ["群聊", "聊天记录"], "listed again: only if both rows above are headings");
  assert.equal(at(["群聊", flatName, "王大明", "群聊", flatName]).sure, null, "the same heading twice");
  assert.equal(at(["群聊", flatName, flatName]).sure, null, "two rows of the same name");
  assert.deepEqual(at(["群聊", flatName, "鑫澳-华东群"]), { names: [flatName, "鑫澳-华东群"], sure: null });
  assert.equal(at(["群聊", flatName], { typed: "xa", near: true }).sure, null, "initials only: ask");
  assert.equal(at(["群聊", flatName, "查看全部 (8)"]).sure, null, "the section isn't listed in full");
  assert.equal(at(["群聊", `包含：${flatName}`]).sure, null, "not the row's own name");
  // 会话列表里一长行，开头读音一样：给成候选
  const row = `${flatName} 王大明: 您确认一下，没问题我们就出图纸，图纸核实后开始生产 16:51 消息免打扰`;
  const o = searchOutcome({ before: chatTree({ layer: [row] }), after: chatTree({ query: "新澳", layer: ["搜索网络结果", "新澳", "新澳网吧"] }), query: "新澳", field });
  assert.equal(o.state, "missing");
  assert.deepEqual(o.candidates(), [flatName]);
});

test("completion shape only: separators, no heading, rows / numbered items, or a short run are real results → found", () => {
  const at = (layer) => searchOutcome({ before: chatTree(), after: chatTree({ query: "李小萍", layer }), query: "李小萍", field }).state;
  // 带分隔符（部门、公司）的一项：真结果
  assert.equal(at(["联系人", "李小萍", "李小萍（研发部）", "李小萍 - 华为", "李小萍子"]), "found");
  // 没有小标题
  assert.equal(at(["李小萍", "李小萍吖", "李小萍子"]), "found");
  // 只有名称加一两项（不到 5 项）
  assert.equal(at(["联系人", "李小萍", "李小萍吖"]), "found");
  assert.equal(at(["联系人", "李小萍", "李小萍2", "李小萍A"]), "found");
  // 后缀超过 4 个字
  assert.equal(at(["联系人", "李小萍", "李小萍是我同学吗", "李小萍的电话号码"]), "found");
  // 有编号的一项（能点的结果）、在行里的：真结果
  const numbered = parseTree([
    "- [1] AXDialog", '  - AXStaticText "联系人"', '  - [5] AXStaticText "李小萍"', '  - AXStaticText "李小萍吖"', '  - AXStaticText "李小萍子"',
    '- [2] AXWindow "微信"', '  - [3] AXTextField subrole=AXSearchField "搜索" = "李小萍" focused',
  ].join("\n"));
  assert.equal(searchOutcome({ before: chatTree(), after: numbered, query: "李小萍", field }).state, "found");
  assert.equal(look("王伟", ["王伟", "王伟（销售）", "王伟华", "王伟 产品部", "王伟明"].map((t) => ({ row: [t] }))).state, "found");
});

// 窗口：w1 主窗口；opened 给了就多一个新窗口，焦点在它上面。
const withWins = (t, opened = null) => Object.assign(t, {
  windows: [{ windowId: "w1", title: "微信" }, ...(opened ? [{ windowId: "w2", title: opened }] : [])],
  focusedWindowId: opened !== null ? "w2" : "w1",
});

test("selectOutcome: return opened a new window whose title lacks the name (web search) → missed, candidates from before the search", () => {
  const searchBefore = withWins(chatTree());
  const stepBefore = withWins(chatTree({ query: "李小萍", layer: ["联系人", "李小萍"] }));
  const o = selectOutcome({ searchBefore, stepBefore, after: withWins(chatTree({ query: "李小萍" }), "微信 (窗口)"), query: "李小萍", field });
  assert.equal(o.state, "missed");
  assert.deepEqual(o.opened, ["w2"]);
  assert.match(o.why, /新开了窗口「微信 \(窗口\)」，焦点在它上面/);
  assert.ok(o.candidates().includes("萍小萍"));
  // 新窗口的标题就是这个名称（单独弹出的聊天窗口）、或者读音字形相近：进到了
  assert.equal(selectOutcome({ searchBefore, stepBefore, after: withWins(chatTree(), "李小萍"), query: "李小萍", field }).state, "ok");
  // 新窗口没有标题：说不准
  assert.equal(selectOutcome({ searchBefore, stepBefore, after: withWins(chatTree(), ""), query: "李小萍", field }).state, "unsure");
});

test("selectOutcome: same window — the chat title turned into the name → ok; results closed and the screen is back as before → missed; nothing changed yet → unsure (waiting)", () => {
  const searchBefore = withWins(chatTree());
  const stepBefore = withWins(chatTree({ query: "李小萍", layer: ["联系人", "李小萍"] }));
  const at = (after) => selectOutcome({ searchBefore, stepBefore, after: withWins(after), query: "李小萍", field });
  assert.equal(at(chatTree({ chat: "李小萍" })).state, "ok");
  const back = at(chatTree({ query: "李小萍" }));
  assert.equal(back.state, "missed");
  assert.match(back.why, /界面还是原来的样子/);
  const still = at(chatTree({ query: "李小萍", layer: ["联系人", "李小萍"] }));
  assert.equal(still.state, "unsure");
  assert.equal(still.waiting, true);
  // 出了别的新内容（商店、网页的结果页）：说不准，不拦
  assert.equal(at(chatTree({ extra: ["为你找到 12 个结果", "热门应用"] })).state, "unsure");
  // 要找的聊天本来就开着：回车后结果层关了、或者界面一点没变，都看不出进没进 → unsure，不判 missed
  const openBefore = withWins(chatTree({ chat: "李小萍" }));
  const openStep = withWins(chatTree({ chat: "李小萍", query: "李小萍", layer: ["联系人", "李小萍"] }));
  assert.equal(selectOutcome({ searchBefore: openBefore, stepBefore: openStep, after: withWins(chatTree({ chat: "李小萍" })), query: "李小萍", field }).state, "unsure");
  assert.equal(selectOutcome({ searchBefore: openBefore, stepBefore: openStep, after: withWins(chatTree({ chat: "李小萍", query: "李小萍", layer: ["联系人", "李小萍"] })), query: "李小萍", field }).state, "unsure");
});

test("selectOutcome: the picked result's own words count — searched 张三, picked 「老张 昵称：张三」, the new window is 「老张」 → ok", () => {
  const searchBefore = withWins(chatTree({ chat: "萍小萍" }));
  const stepTree = parseTree([
    "- [1] AXDialog", "  - [5] AXRow selected", "    - AXCell", '      - AXStaticText "老张"', '      - AXStaticText "昵称：张三"',
    '- [2] AXWindow "微信"', '  - [3] AXTextField subrole=AXSearchField "搜索" = "张三" focused',
    '  - AXTable "会话"', ...["文件传输助手", "产品部周会"].flatMap((t) => ["    - AXRow", "      - AXCell", `        - AXStaticText ${q(t)}`]),
    '  - AXStaticText "萍小萍"', '  - [4] AXTextArea "萍小萍"',
  ].join("\n"));
  const stepBefore = withWins(stepTree);
  // 回车：按选中的那一项算
  assert.equal(selectOutcome({ searchBefore, stepBefore, after: withWins(chatTree({ chat: "萍小萍" }), "老张"), query: "张三", field }).state, "ok");
  // 点的那一行
  const row = stepTree.rows.find((r) => r.name === "昵称：张三");
  assert.equal(selectOutcome({ searchBefore, stepBefore, after: withWins(chatTree({ chat: "萍小萍" }), "老张"), query: "张三", field, row }).state, "ok");
  // 打开的窗口和选中的项一段都对不上：照旧 missed
  assert.equal(selectOutcome({ searchBefore, stepBefore, after: withWins(chatTree({ chat: "萍小萍" }), "微信 (窗口)"), query: "张三", field }).state, "missed");
});

test("enteredNote: stopped → asks first, then close the stray window; soft → split by what is wanted", () => {
  const n = enteredNote("李小萍", "新开了窗口「微信 (窗口)」", ["萍小萍"], { opened: true });
  assert.match(n, /没进到「李小萍」[\s\S]*ask_user_question[\s\S]*「萍小萍」[\s\S]*问完再关掉刚才误开的窗口/);
  assert.match(enteredNote("李小萍", "x", [], { soft: true }), /只是按这几个字搜内容就照常往下做/);
});
