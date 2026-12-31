// desktop 读表格 + 本地计算（lib/table.js、op table、table 指令）：控件树表格、按 y 对齐的字、分隔符文本、各种算法、数字和日期解析、
// 读不准时宁可不算（合并格、币种混用、两种写法、时间认不出）、像合计的行照算并另给不算它的数、跨年、截断、速度。
//   cd /Volumes/Work/<仓库> && vendor/dsh/node --test scripts/desktop/table.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const T = await import(join(PLUGIN, "lib/table.js"));
const { parseTree } = await import(join(PLUGIN, "lib/tree.js"));
const { parseLine, parseScript } = await import(join(PLUGIN, "lib/commands.js"));
const { planLine } = await import(join(PLUGIN, "lib/plan.js"));
const { readOnlyCall } = await import(join(PLUGIN, "lib/listen.js"));
const { createRunner, createAgentState, fallbackMode } = await import(join(PLUGIN, "lib/run.js"));
const { parametersFor } = await import(join(PLUGIN, "index.js"));

const { parseNumber, readNumber, scanNumber, habitOf, parseDate, dateParts, structuredTable, alignedTable, delimitedTable, treeItems, tableSpec, parseTableLine, columnIndex, headerLike } = T;

// 现在：2026-12-20 中午（各时区都是 20 号）。
const NOW = Date.UTC(2026, 11, 20, 12);
const answer = (t, spec = tableSpec(), o = {}) => T.tableAnswer(t, spec, { now: NOW, ...o });
const dataRows = (t) => t.rows.filter((r) => r.kind === "data").map((r) => r.cells);

// ── 数字 ──
test("parseNumber: thousands, currency, negative brackets, percent, 万, units; spaces only as thousands", () => {
  const cases = [
    ["1,234.50", 1234.5], ["¥1,234", 1234], ["￥ 88.00", 88], ["$12", 12], ["-¥12.5", -12.5], ["¥-12.5", -12.5],
    ["(1,234.50)", -1234.5], ["（300）", -300], ["−7", -7], ["－7", -7], ["+3", 3], ["12.5%", 12.5], ["-3%", -3],
    ["1.234,56", 1234.56], ["12,5", 12.5], ["1'234", 1234], ["1.2万", 12000], ["3亿", 3e8], ["12 件", 12], ["128 CNY", 128],
    ["USD 1,000.00", 1000], ["100元", 100], ["0", 0], [".5", 0.5], ["1 234 567", 1234567], ["12 345", 12345], ["0.500", 0.5],
  ];
  for (const [s, want] of cases) assert.equal(parseNumber(s), want, s);
  for (const s of ["", "-", "—", "abc", "A1001", "2026-12-20", "12/20", "14:30", "1.2.3", "1,23,4", "v2", "第2名", "200 150", "3 4"]) assert.equal(parseNumber(s), null, s);
  assert.equal(readNumber("12.5%").unit, "%");
  assert.equal(readNumber("1,234.50").decimals, 2);
  assert.equal(readNumber("¥1,234").cur, "¥");
  assert.equal(readNumber("100元").cur, "¥");
  assert.equal(readNumber("USD 1").cur, "$");
  assert.equal(readNumber("3 KB").unit, "KB");
});

test("numbers with two readings follow the column's habit; both habits in one column → unreadable", () => {
  assert.equal(parseNumber("1.234"), 1.234);
  assert.equal(parseNumber("1,234"), 1234);
  assert.equal(parseNumber("1.234", "comma"), 1234);
  assert.equal(parseNumber("1,234", "comma"), 1.234);
  assert.deepEqual(scanNumber("1.234", "unsure"), { ambiguous: true });
  assert.equal(parseNumber("1,234.5", "unsure"), 1234.5);
  assert.equal(habitOf(["1,234.50", "88.5"]).num, "dot");
  assert.equal(habitOf(["1.234,50", "88,5"]).num, "comma");
  assert.equal(habitOf(["1,234.50", "88,5"]).num, "unsure");
  assert.equal(habitOf(["13/05", "02/03"]).date, "dm");
  assert.equal(habitOf(["05/13", "13/05"]).date, "unsure");
});

// ── 日期 ──
test("dates: full, Chinese, month-day, time only = today, no year = this year, slash order by habit, words not recognised", () => {
  assert.equal(parseDate("2026-12-20"), Date.UTC(2026, 11, 20));
  assert.equal(parseDate("2026/12/20 14:30"), Date.UTC(2026, 11, 20, 14, 30));
  assert.equal(parseDate("2026年12月20日"), Date.UTC(2026, 11, 20));
  assert.equal(parseDate("12/20/2026"), Date.UTC(2026, 11, 20));
  assert.equal(parseDate("14:30", { now: NOW }), Date.UTC(2026, 11, 20, 14, 30));
  assert.equal(parseDate("12-05", { now: NOW }), Date.UTC(2026, 11, 5));
  assert.equal(parseDate("12月3日", { now: NOW }), Date.UTC(2026, 11, 3));
  assert.equal(parseDate("05/12", { now: NOW }), Date.UTC(2026, 4, 12));
  assert.equal(parseDate("05/12", { now: NOW, habit: "dm" }), Date.UTC(2026, 11, 5));
  assert.equal(parseDate("05/12", { now: NOW, habit: "unsure" }), null);
  assert.equal(parseDate("25/12", { now: NOW, habit: "unsure" }), Date.UTC(2026, 11, 25));
  for (const s of ["2026-13-01", "abc", "1234", "25:00", "昨天", "刚刚", "3 天前"]) assert.equal(parseDate(s), null, s);
  assert.equal(dateParts("12-05").y, null);
});

// ── 1. 控件树里的表格 ──
const WIN = { x: 100, y: 50, width: 900, height: 700 };
const cellRow = (id, y, cells) => [`    - [${id}] AXRow bounds=[100, ${y}, 800, 20]`, ...cells.flatMap((c) => ["      - AXCell", `        - AXStaticText = ${JSON.stringify(c)}`])];
const ORDERS = [
  "- [1] AXWindow \"订单\"",
  "  - [2] AXTable \"订单列表\" bounds=[100, 100, 800, 400]",
  "    - AXColumn \"日期\"",
  "    - AXColumn \"单号\"",
  "    - AXColumn \"金额\"",
  "    - AXColumn \"状态\"",
  ...cellRow(3, 120, ["2026-12-01", "A1001", "¥1,200.00", "已付款"]),
  ...cellRow(4, 140, ["2026-12-05", "A1002", "¥80.50", "待付款"]),
  ...cellRow(5, 160, ["2026-12-03", "A1003", "(30.00)", "已退款"]),
  ...cellRow(6, 180, ["2026-12-04", "A1004", "¥450.25", "已付款"]),
].join("\n");

test("structuredTable: AX table rows + cells, header from columns, position of the table", () => {
  const t = structuredTable(parseTree(ORDERS).rows, { win: WIN });
  assert.deepEqual(t.header, ["日期", "单号", "金额", "状态"]);
  assert.equal(dataRows(t).length, 4);
  assert.deepEqual(dataRows(t)[1], ["2026-12-05", "A1002", "¥80.50", "待付款"]);
  assert.deepEqual(t.box, [0, 50, 800, 400]);
  assert.match(answer(t, tableSpec(), { place: (b) => b.join(",") }).text, /^表格：4 行 × 4 列，在窗口里 0,50,800,400/);
});

test("structuredTable: guessed header says so; area keeps only rows inside; rows below the window are counted as outside", () => {
  const tree = [
    "- [1] AXWebArea \"报表\"",
    "  - AXTable bounds=[100, 100, 600, 900]",
    "    - AXRow bounds=[100, 100, 600, 20]",
    "      - AXCell \"产品\"",
    "      - AXCell \"销量\"",
    "    - AXRow bounds=[100, 120, 600, 20]",
    "      - AXGroup",
    "        - AXCell",
    "          - AXLink \"苹果\"",
    "        - AXCell = \"12\"",
    "    - AXRow bounds=[100, 300, 600, 20]",
    "      - AXCell \"梨\"",
    "      - AXCell = \"7\"",
    "    - AXRow bounds=[100, 900, 600, 20]",
    "      - AXCell \"桃\"",
    "      - AXCell = \"5\"",
  ].join("\n");
  const t = structuredTable(parseTree(tree).rows, { win: WIN });
  assert.deepEqual(t.header, ["产品", "销量"]);
  assert.deepEqual(dataRows(t), [["苹果", "12"], ["梨", "7"], ["桃", "5"]]);
  assert.ok(t.notes.includes("第 1 行当作表头"));
  assert.equal(t.outside, 1);
  assert.match(answer(t).text, /^表格：3 行 × 2 列（含窗口外的 1 行）/);
  const part = structuredTable(parseTree(tree).rows, { win: WIN, rect: [0, 0, 900, 100] });
  assert.deepEqual(dataRows(part), [["苹果", "12"]]);
  const plainRows = structuredTable(parseTree("- AXTable\n  - AXRow\n    - AXCell = \"a\"\n    - AXCell = \"1\"\n  - AXRow\n    - AXCell = \"b\"\n    - AXCell = \"2\"").rows, {});
  assert.deepEqual(plainRows.header, ["列1", "列2"]);
  assert.ok(plainRows.notes.includes("没认出表头，第 1 行按数据算"));
});

test("structuredTable: colspan and missing cells — placed by the header's x ranges; spanning rows are left out and said", () => {
  const tree = [
    "- AXTable bounds=[100, 100, 600, 200]",
    "  - AXRow bounds=[100, 100, 600, 20]",
    "    - AXCell \"项目\" bounds=[100, 100, 200, 20]",
    "    - AXCell \"数量\" bounds=[300, 100, 200, 20]",
    "    - AXCell \"金额\" bounds=[500, 100, 200, 20]",
    "  - AXRow bounds=[100, 120, 600, 20]",
    "    - AXCell \"甲\" bounds=[100, 120, 200, 20]",
    "    - AXCell \"2\" bounds=[300, 120, 200, 20]",
    "    - AXCell \"100\" bounds=[500, 120, 200, 20]",
    // 合并了数量、金额两列的一格（colspan）
    "  - AXRow bounds=[100, 140, 600, 20]",
    "    - AXCell \"乙\" bounds=[100, 140, 200, 20]",
    "    - AXCell \"待定 300\" bounds=[300, 140, 400, 20]",
    // 数量空着、没有这一格：金额按位置放进第 3 列
    "  - AXRow bounds=[100, 160, 600, 20]",
    "    - AXStaticText = \"丙\" bounds=[110, 160, 40, 20]",
    "    - AXStaticText = \"50\" bounds=[600, 160, 40, 20]",
    // 一格的分组标题
    "  - AXRow bounds=[100, 180, 600, 20]",
    "    - AXCell \"其他\" bounds=[100, 180, 600, 20]",
  ].join("\n");
  const t = structuredTable(parseTree(tree).rows, { win: WIN });
  assert.deepEqual(t.header, ["项目", "数量", "金额"]);
  assert.deepEqual(dataRows(t), [["甲", "2", "100"], ["丙", "", "50"]]);
  const text = answer(t, tableSpec({ sum: "金额", count: true })).text;
  assert.match(text, /表格：2 行 × 3 列/);
  assert.match(text, /第 2 行的格子和表头对不上（合并的格子或空格），放不准，没参与计算/);
  assert.match(text, /另有 1 行只有一格，当作分组标题（第 4 行）/);
  assert.match(text, /合计 金额 = 150（2 个数）/);
  assert.match(text, /计数：2 行（分组标题 1 行没算）/);
});

test("structuredTable: header width not matching the data (no positions) — names not used, said", () => {
  const tree = [
    "- AXTable",
    "  - AXColumn \"名称\"",
    "  - AXColumn \"大小\"",
    "  - AXColumn \"类型\"",
    "  - AXRow",
    "    - AXStaticText = \"a.txt\"",
    "    - AXStaticText = \"3\"",
    "  - AXRow",
    "    - AXStaticText = \"b.txt\"",
    "    - AXStaticText = \"4\"",
  ].join("\n");
  const t = structuredTable(parseTree(tree).rows, {});
  assert.deepEqual(t.header, ["列1", "列2"]);
  assert.ok(t.notes.some((n) => /表头有 3 列，数据是 2 列，对不上/.test(n)));
});

test("structuredTable: list items with several texts become rows; picks the biggest table and says there are others", () => {
  const tree = [
    "- [1] AXWindow \"邮件\"",
    "  - AXList",
    ...[["张三", "周报", "12-18"], ["李四", "报价单", "12-19"], ["王五", "合同", "12-20"]].flatMap((r) => ["    - AXGroup", ...r.map((c) => `      - AXStaticText = "${c}"`)]),
    "  - AXTable",
    "    - AXRow",
    "      - AXCell = \"a\"",
    "      - AXCell = \"1\"",
    "    - AXRow",
    "      - AXCell = \"b\"",
    "      - AXCell = \"2\"",
  ].join("\n");
  const t = structuredTable(parseTree(tree).rows, {});
  assert.deepEqual(t.header, ["列1", "列2", "列3"]);
  assert.deepEqual(dataRows(t)[2], ["王五", "合同", "12-20"]);
  assert.ok(t.notes.some((n) => /还有 1 个表格/.test(n)));
  assert.ok(structuredTable(parseTree(tree).rows, { truncated: true }).notes.some((n) => /只读到一部分/.test(n)));
});

// ── 2. 分隔符文本 ──
test("delimitedTable: tabs, markdown pipes, CSV with quotes; prose is not a table", () => {
  const tab = delimitedTable("姓名\t部门\t工资\n张三\t销售\t8,000\n李四\t研发\t12,000");
  assert.deepEqual(tab.header, ["姓名", "部门", "工资"]);
  assert.equal(dataRows(tab).length, 2);
  const md = delimitedTable("| 项目 | 金额 |\n|---|---:|\n| 房租 | 3000 |\n| 水电 | 260.5 |");
  assert.deepEqual(md.header, ["项目", "金额"]);
  assert.deepEqual(dataRows(md), [["房租", "3000"], ["水电", "260.5"]]);
  const csv = delimitedTable("名称,备注,金额\n甲,\"含, 逗号\",10\n乙,无,20");
  assert.deepEqual(dataRows(csv)[0], ["甲", "含, 逗号", "10"]);
  assert.equal(delimitedTable("今天下雨，明天晴。\n记得带伞, 谢谢"), null);
  const t = structuredTable(parseTree("- AXWindow\n  - AXTextArea = \"a\\tb\\n1\\t2\\n3\\t4\"").rows, {});
  assert.equal(t.source, "text");
  assert.deepEqual(dataRows(t), [["1", "2"], ["3", "4"]]);
});

test("numeric headers (years, months) are the header, not data", () => {
  const years = delimitedTable("项目\t2024\t2025\n收入\t100\t120\n支出\t80\t90");
  assert.deepEqual(years.header, ["项目", "2024", "2025"]);
  assert.match(answer(years, tableSpec({ sum: "2024" })).text, /合计 2024 = 180（2 个数）/);
  const months = delimitedTable("城市\t1月\t2月\n北京\t10\t12\n上海\t8\t9");
  assert.deepEqual(months.header, ["城市", "1月", "2月"]);
  // 第一行和下面一样是普通的数：是数据。
  assert.equal(headerLike([["甲", "10"], ["乙", "20"]]), false);
  assert.equal(headerLike([["2024", "10"], ["2025", "20"]]), false);
});

// ── 3. 按 y 对齐 ──
const item = (text, x, y, w = 40, h = 14) => ({ text, box: [x, y, w, h] });

test("alignedTable: rows by y (±a few points), columns by x, right-aligned numbers, title line skipped, says numbers may be misread", () => {
  const items = [
    item("本月账单", 10, 5, 80, 18),
    item("日期", 10, 40), item("商户", 120, 40), item("金额", 260, 40),
    item("12-01", 10, 62), item("超市", 120, 63), item("58.00", 270, 61, 30),
    item("12-02", 10, 82), item("咖啡店", 120, 84, 50), item("1,203.50", 252, 82, 48),
    item("12-03", 10, 103), item("书店", 120, 102), item("(20.00)", 262, 103, 38),
  ];
  const t = alignedTable(items, {});
  assert.deepEqual(t.header, ["日期", "商户", "金额"]);
  assert.deepEqual(dataRows(t)[1], ["12-02", "咖啡店", "1,203.50"]);
  assert.equal(t.source, "layout");
  assert.deepEqual(t.box, [10, 40, 290, 77]);
  const text = answer(t, tableSpec({ sum: "金额" })).text;
  assert.match(text, /合计 金额 = 1241\.50（3 个数）/);
  assert.match(text, /列和数字都可能读错/);
});

test("alignedTable: empty cell stays empty, a one-text line is a group title, a cell across columns leaves the row out; '200 150' is not a number", () => {
  const items = [
    item("名称", 10, 10), item("数量", 200, 10), item("备注", 300, 10),
    item("甲", 10, 30), item("3", 210, 30, 10), item("加急", 300, 30),
    item("其他", 10, 50),
    item("乙", 10, 70), item("5", 210, 70, 10),
    item("丙", 10, 90), item("横跨两列的一大段说明", 190, 90, 160),
    item("丁", 10, 110), item("200 150", 200, 110, 40),
  ];
  const t = alignedTable(items, {});
  assert.deepEqual(dataRows(t), [["甲", "3", "加急"], ["乙", "5", ""], ["丁", "200 150", ""]]);
  const text = answer(t, tableSpec({ sum: "数量" })).text;
  assert.match(text, /另有 1 行只有一格/);
  assert.match(text, /第 4 行的格子和表头对不上/);
  assert.match(text, /合计 数量 = 8（2 个数，1 格不是数没算）/);
  const rows = parseTree("- AXWindow\n  - AXGroup\n    - AXStaticText = \"x\" bounds=[110, 60, 20, 10]").rows;
  assert.deepEqual(treeItems(rows, WIN), [{ text: "x", box: [10, 10, 20, 10] }]);
  assert.equal(alignedTable([item("a", 0, 0), item("b", 0, 30)], {}), null);
});

// ── 计算 ──
const sample = () => structuredTable(parseTree(ORDERS).rows, { win: WIN });

test("tableAnswer: where (= / > / contains / date), sum with currency, count, avg, max, min", () => {
  const paid = answer(sample(), tableSpec({ where: [{ col: "状态", op: "=", value: "已付款" }], sum: "金额", count: true })).text;
  assert.match(paid, /^表格：4 行 × 4 列/);
  assert.match(paid, /筛选 状态 = 已付款：剩 2 行/);
  assert.match(paid, /合计 金额 = ¥1650\.25（2 个数）/);
  assert.match(paid, /计数：2 行/);
  const big = answer(sample(), tableSpec({ where: [["金额", ">", "100"]], avg: "金额", max: "金额", min: "金额" })).text;
  assert.match(big, /剩 2 行/);
  assert.match(big, /平均 金额 = ¥825\.13/);
  assert.match(big, /最大 金额 = ¥1200\.00（第 1 行：2026-12-01｜A1001）/);
  assert.match(big, /最小 金额 = ¥450\.25（第 4 行/);
  assert.match(answer(sample(), tableSpec({ min: "金额" })).text, /最小 金额 = -¥30\.00（第 3 行/);
  assert.match(answer(sample(), tableSpec({ where: [{ col: 4, op: "contains", value: "付" }] })).text, /剩 3 行/);
  assert.match(answer(sample(), tableSpec({ where: [{ col: "日期", op: ">=", value: "12-04" }], count: true })).text, /计数：2 行/);
});

test("tableAnswer: sort, diff (filterable), latest (auto date column, by group), query", () => {
  const sorted = answer(sample(), tableSpec({ sort: { col: "金额", desc: true } })).text;
  assert.deepEqual([...sorted.matchAll(/^(\d)｜/gm)].map((m) => m[1]), ["1", "4", "2", "3"]);
  assert.match(answer(sample(), tableSpec({ latest: true })).text, /最新一行（按 日期）：第 2 行：2026-12-05｜A1002/);
  const t = delimitedTable("客户\t日期\t收入\t支出\n甲\t2026-12-01\t100\t30.5\n乙\t2026-12-02\t80\t100\n甲\t2026-12-09\t60\t10");
  const d = answer(t, tableSpec({ diff: { a: "收入", b: "支出", as: "结余" }, sum: "结余" })).text;
  assert.match(d, /加了一列 5 结余 = 收入 − 支出/);
  assert.match(d, /合计 结余 = 99\.5（3 个数）/);
  const pos = answer(t, parseTableLine("diff 收入 - 支出 as 结余; 结余 > 0; sum 结余; sort 结余 desc")).text;
  assert.match(pos, /筛选 结余 > 0：剩 2 行/);
  assert.match(pos, /合计 结余 = 119\.5（2 个数）/);
  assert.deepEqual([...pos.matchAll(/^(\d)｜/gm)].map((m) => m[1]), ["1", "3"]);
  const per = answer(t, tableSpec({ latest: { col: "日期", by: "客户" } })).text;
  assert.match(per, /每个「客户」最新的一行（按 日期）：2 行/);
  assert.match(per, /^3｜甲｜2026-12-09/m);
  assert.match(answer(t, tableSpec({}, { query: "乙" })).text, /含「乙」：剩 1 行/);
});

test("mixed time formats: time only = today, no year = this year, a condition without year is filled the same way for the whole column; unreadable times are counted", () => {
  const t = delimitedTable("事项\t时间\n甲\t2026-12-18 09:00\n乙\t12-19 10:00\n丙\t14:30\n丁\t昨天\n戊\t2025-12-25");
  const latest = answer(t, tableSpec({ latest: true })).text;
  assert.match(latest, /最新一行（按 时间）：第 3 行：丙｜14:30/);
  assert.match(latest, /1 行的时间认不出，最新一行可能不对/);
  // 条件「12-19」没写年：按这一列格子的年份里离它最近的补（2026-12-19），不跟着每格的年变；2025-12-25 不算。
  const since = answer(t, tableSpec({ where: [{ col: "时间", op: ">=", value: "12-19" }] })).text;
  assert.match(since, /剩 2 行/);
  assert.doesNotMatch(since, /不带年/);
  assert.match(since, /1 行这一列不是数或日期、或读不准/);
  const sorted = answer(t, tableSpec({ sort: { col: "时间", desc: true } })).text;
  assert.deepEqual([...sorted.matchAll(/^(\d)｜/gm)].map((m) => m[1]), ["3", "2", "1", "5", "4"]);
  assert.match(sorted, /1 行这一列认不出，排在最后/);
});

// 合计提示：主答案永远是所有行照算，提示只是附加的，每张表都断言主答案和提示里的数。
const sumOf = (tsv, spec) => answer(delimitedTable(tsv), tableSpec(spec)).text;

test("rows like totals never change the answer: bill with quantities 1, 1, 2 and a total row; shown rows marked", () => {
  const bill = "项目\t数量\t金额\n甲\t1\t10\n乙\t1\t15\n丙\t2\t30\n合计\t4\t55";
  const text = sumOf(bill, { sum: ["数量", "金额"], count: true });
  assert.match(text, /^表格：4 行/);
  assert.match(text, /合计 金额 = 110（4 个数）；第 4 行（合计）像合计；不算它是 55$/m);
  // 数量 1、1、2：第 3 行碰巧等于上面两行之和，不是小计（切不成整段），不报。
  assert.match(text, /合计 数量 = 8（4 个数）；第 4 行（合计）像合计；不算它是 4$/m);
  assert.match(text, /计数：4 行；第 4 行（合计）像合计；不算它是 3 行$/m);
  assert.match(text, /^4（像合计）｜合计｜4｜55$/m);
  assert.doesNotMatch(text, /^3（/m);
  assert.match(sumOf(bill, {}), /第 4 行像合计或小计，行数里算了它/);
  // 小计 + 总计，切得成整段：给不算小计的数、只算明细的数。
  const g = sumOf("区域\t门店\t销售额\n华东\t\t\n\t一店\t100\n\t二店\t200\n\t\t300\n华南\t\t\n\t三店\t50\n\t四店\t70\n\t\t120\n\t\t420", { sum: "销售额", max: "销售额" });
  assert.match(g, /合计 销售额 = 1260（7 个数）；第 4 行像小计；不算它是 960；第 8 行像小计；不算它是 1140；第 9 行像合计；不算它是 840；不算第 4、8 行是 840；只算明细 = 420$/m);
  assert.match(g, /最大 销售额 = 420（第 9 行）；第 9 行像合计；不算它最大是 300（第 4 行）$/m);
  assert.match(g, /当作分组标题（第 1、5 行）/);
  // 中间一行碰巧等于上面两行、后面的行切不成段：不报。
  const mid = "项目\t金额\n甲\t100\n乙\t200\n\t300\n丙\t50";
  assert.match(sumOf(mid, { sum: "金额" }), /合计 金额 = 650（4 个数）$/m);
  assert.match(sumOf(mid, { max: "金额" }), /最大 金额 = 300（第 3 行）$/m);
});

test("rows like totals: running balance, 10/20/30/60, refunds, total on the first row, after diff, rounding, two blocks", () => {
  const bal = sumOf("日期\t收入\t余额\n2026-12-01\t10\t10\n2026-12-02\t10\t20\n2026-12-03\t10\t30", { sum: ["收入", "余额"] });
  assert.match(bal, /合计 收入 = 30（3 个数）$/m);
  // 余额列 10、20、30 里 30 = 10 + 20，但同一行的收入没对上：不报。
  assert.match(bal, /合计 余额 = 60（3 个数）$/m);
  assert.match(sumOf("项目\t金额\na\t10\nb\t20\nc\t30\n合计\t60", { sum: "金额" }), /合计 金额 = 120（4 个数）；第 4 行（合计）像合计；不算它是 60$/m);
  assert.match(sumOf("项目\t金额\na\t100\nb\t(30)\nc\t50\n合计\t120", { sum: "金额" }), /合计 金额 = 240（4 个数）；第 4 行（合计）像合计；不算它是 120$/m);
  assert.match(sumOf("项目\t金额\n合计\t60\na\t10\nb\t20\nc\t30", { sum: "金额" }), /合计 金额 = 120（4 个数）；第 1 行（合计）像合计；不算它是 60$/m);
  assert.match(sumOf("项目\t收入\t支出\na\t100\t30\nb\t50\t20\n合计\t150\t50", { diff: { a: "收入", b: "支出", as: "结余" }, sum: "结余" }), /合计 结余 = 200（3 个数）；第 3 行（合计）像合计；不算它是 100$/m);
  assert.match(sumOf("项目\t占比\na\t33.33\nb\t33.33\nc\t33.33\n合计\t100.00", { sum: "占比" }), /合计 占比 = 199\.99（4 个数）；第 4 行（合计）像合计；不算它是 99\.99$/m);
  assert.match(sumOf("项目\t金额\na\t10\nb\t20\n小计\t30\n\nc\t5\nd\t15\n小计\t20", { sum: "金额" }), /合计 金额 = 100（6 个数）；第 3 行（小计）像小计；不算它是 70；第 6 行（小计）像小计；不算它是 80；不算第 3、6 行是 50$/m);
  // 倒排：小计写在每段上面。
  assert.match(sumOf("项目\t金额\n小计\t30\na\t10\nb\t20\n小计\t20\nc\t5\nd\t15", { sum: "金额" }), /合计 金额 = 100（6 个数）；第 1 行（小计）像小计；不算它是 70；第 4 行（小计）像小计；不算它是 80；不算第 1、4 行是 50$/m);
});

test("rows like totals: serial numbers are not compared; filtered rows decide; each column on its own", () => {
  const s = sumOf("序号\t名称\n1\t甲\n2\t乙\n3\t丙", { sum: "序号", count: true });
  assert.match(s, /合计 序号 = 6（3 个数）$/m);
  assert.match(s, /计数：3 行$/m);
  assert.doesNotMatch(s, /像/);
  const same = sumOf("项目\t数量\t金额\na\t1\t10\nb\t1\t10\nc\t2\t20", { sum: "金额", count: true });
  assert.match(same, /合计 金额 = 40（3 个数）；第 3 行（c）像合计；不算它是 20$/m);
  assert.match(same, /计数：3 行；第 3 行（c）像合计；不算它是 2 行/);
  assert.match(sumOf("日期\t金额\n2026-12-01\t100\n2026-12-02\t50\n2026-12-03\t150", { sum: "金额" }), /合计 金额 = 300（3 个数）；第 3 行像合计；不算它是 150$/m);
  // 按整张表判断（筛选之前），只列还在结果里的行；X 是主答案减这一行。
  const f = "类别\t项目\t金额\nA\t甲\t100\nB\t乙\t50\n\t合计\t150";
  assert.match(sumOf(f, { sum: "金额" }), /合计 金额 = 300（3 个数）；第 3 行（合计）像合计；不算它是 150$/m);
  const onlyA = sumOf(f, { where: [{ col: "类别", op: "=", value: "A" }], sum: "金额" });
  assert.match(onlyA, /合计 金额 = 100（1 个数）$/m);
  assert.doesNotMatch(onlyA, /像/);
  assert.match(sumOf(f, { where: [["金额", ">", "60"]], sum: "金额" }), /合计 金额 = 250（2 个数）；第 3 行（合计）像合计；不算它是 100$/m);
  // 单价 10、20、30：30 = 10 + 20，但同一行的数量、金额没对上：不报。
  const p = sumOf("项目\t数量\t单价\t金额\n甲\t1\t10\t10\n乙\t1\t20\t20\n丙\t3\t30\t90", { sum: ["单价", "金额"] });
  assert.match(p, /合计 单价 = 60（3 个数）$/m);
  assert.match(p, /合计 金额 = 120（3 个数）$/m);
});

test("rows like totals: random tables rarely flagged (≤ 8% each kind), real totals and subtotals all found (small run; the script runs 3 × 1000)", async () => {
  const { totalsRates, RATE_MAX } = await import(join(ROOT, "scripts/desktop/table-totals-rate.mjs"));
  const res = totalsRates({ seeds: [20261220], perSeed: 200, truthPer: 100 });
  for (const x of res.random) assert.ok(x.rate <= RATE_MAX, `${x.kind}: ${x.flagged}/${x.tables}`);
  for (const x of res.truth) assert.equal(x.found, x.tables, x.kind);
});

test("rows like totals: the shortest cut wins; a group with one entry between titles; multi-column real totals", () => {
  // 两组小计相等再加总计：5、5、小计 10 / 6、4、小计 10 / 合计 20。
  const eq = sumOf("项目\t金额\na\t5\nb\t5\n小计\t10\nc\t6\nd\t4\n小计\t10\n合计\t20", { sum: "金额", rows: 20 });
  assert.match(eq, /合计 金额 = 60（7 个数）；第 3 行（小计）像小计；不算它是 50；第 6 行（小计）像小计；不算它是 50；第 7 行（合计）像合计；不算它是 40；不算第 3、6 行是 40；只算明细 = 20$/m);
  assert.match(eq, /^3（像小计）｜/m);
  assert.match(eq, /^6（像小计）｜/m);
  assert.match(eq, /^7（像合计）｜/m);
  // 差旅 2 笔、餐费 1 笔、办公 2 笔，各带小计，最后一行合计。
  const one = sumOf("项目\t金额\n差旅\t\n机票\t800\n酒店\t400\n小计\t1200\n餐费\t\n工作餐\t90\n小计\t90\n办公\t\n纸\t30\n墨盒\t120\n小计\t150\n合计\t1440", { sum: "金额", rows: 20 });
  assert.match(one, /合计 金额 = 4320（9 个数）；/m);
  assert.match(one, /只算明细 = 1440$/m);
  for (const at of [4, 7, 11]) assert.match(one, new RegExp(`^${at}（像小计）｜`, "m"));
  assert.match(one, /^12（像合计）｜/m);
  // 分组标题下每组两笔同额：都是一笔加「小计」的切法，没有两笔以上的段、也没有最后的合计，不报。
  assert.doesNotMatch(sumOf("项目\t金额\n第一组\t\na\t50\nb\t50\n第二组\t\nc\t80\nd\t80\n第三组\t\ne\t20\nf\t20", { sum: "金额" }), /像/);
  // 没有标题夹着的一笔（中间一行碰巧等于上一行）：不报。
  assert.doesNotMatch(sumOf("项目\t金额\na\t7\nb\t7\nc\t3\nd\t9", { sum: "金额" }), /像/);
  // 发票：合计行写数量、金额的和，单价写均价，税率照抄。
  const inv = sumOf("品名\t数量\t单价\t金额\t税率\n纸\t2\t30\t60\t13%\n笔\t5\t4\t20\t13%\n夹\t3\t10\t30\t13%\n合计\t10\t11\t110\t13%", { sum: ["数量", "金额"], rows: 20 });
  assert.match(inv, /合计 金额 = 220（4 个数）；第 4 行（合计）像合计；不算它是 110$/m);
  assert.match(inv, /^4（像合计）｜/m);
  // 流水：合计行收入、支出写和，余额写期末余额。
  const led = sumOf("摘要\t收入\t支出\t余额\n工资\t5000\t\t6000\n房租\t\t2000\t4000\n报销\t300\t\t4300\n餐费\t\t100\t4200\n合计\t5300\t2100\t4200", { sum: ["收入", "支出"], rows: 20 });
  assert.match(led, /合计 收入 = 10600（3 个数[^）]*）；第 5 行（合计）像合计；不算它是 5300$/m);
  assert.match(led, /^5（像合计）｜/m);
  // 考勤：合计行应出勤、实出勤写和，出勤率写平均。
  const att = sumOf("姓名\t应出勤\t实出勤\t出勤率\n甲\t22\t22\t100.0%\n乙\t22\t20\t90.9%\n丙\t22\t21\t95.5%\n合计\t66\t63\t95.5%", { sum: ["应出勤", "实出勤"], rows: 20 });
  assert.match(att, /合计 实出勤 = 126（4 个数）；第 4 行（合计）像合计；不算它是 63$/m);
  assert.match(att, /^4（像合计）｜/m);
  // 占比：合计行只写了 100%（金额空着），普通列上没有数，就看百分比列。
  const share = sumOf("项目\t金额\t占比\na\t300\t30%\nb\t500\t50%\nc\t200\t20%\n合计\t\t100%", { sum: "占比", rows: 20 });
  assert.match(share, /合计 占比 = 200%（4 个数）；第 4 行（合计）像合计；不算它是 100%$/m);
  assert.match(share, /^4（像合计）｜/m);
  // 收入 10、5、10，余额 10、15、25：余额里 25 = 10 + 15，同一行的收入没对上，不报。
  assert.doesNotMatch(sumOf("日期\t收入\t余额\n2026-12-01\t10\t10\n2026-12-02\t5\t15\n2026-12-03\t10\t25", { sum: ["收入", "余额"] }), /像/);
});

test("dates without a year: always this year (cells and conditions); a line for 'nearest to today' only when results differ", () => {
  const at = (y, m, d) => ({ now: Date.UTC(y, m - 1, d, 12) });
  const lead = (text) => [...text.matchAll(/^(\d+)｜/gm)].map((m) => m[1]);
  const NEAR = "如果不带年的日期按离今天最近的年份算，结果是：";
  // 提示只在用得上时出：有按今年补会晚于今天一天以上的，而且按离今天最近补完前后不超过 183 天（年底年初跨年）。
  // 今年不写年、往年写年的倒序列表（今天 2026-12-20）：12-18 是今年的，最新一条是它，>=12-01 剩 1 行，不提示。
  const habit = delimitedTable("事项\t日期\nA\t12-18\nB\t11-30\nC\t10-02\nD\t03-15\nE\t2025-12-30\nF\t2025-03-01");
  const h1 = answer(habit, tableSpec({ latest: true })).text;
  assert.match(h1, /^最新一行（按 日期）：第 1 行：A｜12-18/m);
  assert.doesNotMatch(h1, /如果不带年/);
  const h2 = answer(habit, tableSpec({ where: [["日期", ">=", "12-01"]] })).text;
  assert.match(h2, /^筛选 日期 >= 12-01（12-01 按 2026 年算）：剩 1 行$/m);
  assert.doesNotMatch(h2, /如果不带年/);
  // 今天 2027-01-03，格子 12-20、12-28、12-30、01-02，条件 >12-25：主答案按今年 2 行，提示里 3 行。
  const a = T.tableAnswer(delimitedTable("事项\t日期\nA\t12-20\nB\t12-28\nC\t12-30\nD\t01-02"), tableSpec({ where: [["日期", ">", "12-25"]] }), at(2027, 1, 3)).text;
  assert.match(a, /^筛选 日期 > 12-25（12-25 按 2027 年算）：剩 2 行$/m);
  assert.match(a, new RegExp(`${NEAR}筛选 日期 > 12-25：剩 3 行；筛出的是第 2、3、4 行`));
  // 今天 2026-12-28 的日程，格子 12-29、12-31、01-05、01-20，条件 <01-10：主答案 1 行，提示里 3 行。
  const b = T.tableAnswer(delimitedTable("事项\t日期\nA\t12-29\nB\t12-31\nC\t01-05\nD\t01-20"), tableSpec({ where: [["日期", "<", "01-10"]] }), at(2026, 12, 28)).text;
  assert.match(b, /剩 1 行$/m);
  assert.match(b, new RegExp(`${NEAR}筛选 日期 < 01-10：剩 3 行；筛出的是第 1、2、3 行`));
  // 整列都是 2024 年、条件 >=03-01：条件按今年（筛选行写明 2026），一行都没筛出，模型看得出要写成 2024-03-01。
  const c = answer(delimitedTable("事项\t日期\nA\t2024-01-10\nB\t2024-02-20\nC\t2024-03-01\nD\t2024-07-15"), tableSpec({ where: [["日期", ">=", "03-01"]] })).text;
  assert.match(c, /^筛选 日期 >= 03-01（03-01 按 2026 年算）：剩 0 行$/m);
  assert.match(answer(delimitedTable("事项\t日期\nA\t2024-01-10\nB\t2024-02-20\nC\t2024-03-01\nD\t2024-07-15"), tableSpec({ where: [["日期", ">=", "2024-03-01"]] })).text, /剩 2 行/);
  // 2024 到 2026 每月 15 日，条件 >=06-01：按 2026 年算，筛选行写明。
  const months = ["事项\t日期", ...[2024, 2025, 2026].flatMap((y) => Array.from({ length: 12 }, (_, i) => `第${i + 1}期\t${y}-${String(i + 1).padStart(2, "0")}-15`))].join("\n");
  const m = answer(delimitedTable(months), tableSpec({ where: [["日期", ">=", "06-01"]] })).text;
  assert.match(m, /^筛选 日期 >= 06-01（06-01 按 2026 年算）：剩 7 行$/m);
  assert.doesNotMatch(m, /如果不带年/);
  // 一整年的账单里有一格 12-25 待付（今天 12-20）：「最新一条」是 12-25。
  const year = ["事项\t日期", ...Array.from({ length: 12 }, (_, i) => `账单${i + 1}\t${String(i + 1).padStart(2, "0")}-15`), "待付\t12-25"].join("\n");
  const yt = answer(delimitedTable(year), tableSpec({ latest: true })).text;
  assert.match(yt, /^最新一行（按 日期）：第 13 行：待付｜12-25/m);
  assert.doesNotMatch(yt, /如果不带年/);
  // 排序：主答案按今年，提示里 1 月算明年。
  const e = T.tableAnswer(delimitedTable("事项\t日期\nA\t12-31\nB\t01-03"), tableSpec({ sort: { col: "日期", desc: true } }), at(2026, 12, 28)).text;
  assert.deepEqual(lead(e), ["1", "2"]);
  assert.match(e, new RegExp(`${NEAR}排序后在前的是第 2、1 行`));
  const x = answer(delimitedTable("事项\t日期\nA\t12-15\nB\t12-28\nC\t01-03"), tableSpec({ sort: { col: "日期" } })).text;
  assert.deepEqual(lead(x), ["3", "1", "2"]);
  assert.match(x, new RegExp(`${NEAR}排序后在前的是第 1、2、3 行`));
  // 带年的格子两种都不变；不带年的照样按今年（2027-01-03 时 12-31 是 2027-12-31）。
  const t = delimitedTable("事项\t日期\nA\t2026-12-30\nB\t12-31\nC\t01-02");
  const y = T.tableAnswer(t, tableSpec({ latest: true }), at(2027, 1, 3)).text;
  assert.match(y, /最新一行（按 日期）：第 2 行：B｜12-31/);
  assert.match(y, new RegExp(`${NEAR}最新一行（按 日期）：第 3 行：C｜01-02`));
  // 两种一样的不说：带年的日程表、今年的流水、晚于今天几天的。
  const plan = answer(delimitedTable("事项\t日期\nA\t2026-12-22\nB\t2026-12-28\nC\t2026-12-30\nD\t2027-01-05"), tableSpec({ where: [["日期", "<", "12-31"]] })).text;
  assert.match(plan, /剩 3 行/);
  assert.doesNotMatch(plan, /如果不带年/);
  const flow = answer(delimitedTable("事项\t日期\nA\t11-01\nB\t12-10\nC\t12-18"), tableSpec({ where: [["日期", "<", "12-25"]] })).text;
  assert.match(flow, /剩 3 行/);
  assert.doesNotMatch(flow, /如果不带年/);
  assert.doesNotMatch(answer(delimitedTable("事项\t日期\nA\t12-01\nB\t12-25"), tableSpec({ latest: true })).text, /如果不带年/);
  assert.doesNotMatch(T.tableAnswer(t, tableSpec({ count: true }), at(2027, 1, 3)).text, /如果不带年/);
});

test("alignedTable: a bill grouped by date titles — a date alone on a line is a title, not a row; a lone number in a number column is", () => {
  const items = [
    item("商户", 10, 10), item("金额", 200, 10),
    item("12月20日", 10, 30),
    item("超市", 10, 50), item("58", 200, 50, 20),
    item("咖啡", 10, 70), item("30", 200, 70, 20),
    item("12月21日", 10, 90),
    item("书店", 10, 110), item("45", 200, 110, 20),
    item("99", 200, 130, 20),
    item("文具", 10, 150), item("12", 200, 150, 20),
    item("12-22", 200, 170, 30),
    item("花店", 10, 190), item("20", 200, 190, 20),
    item("7", 10, 210, 10),
    item("水果", 10, 230), item("8", 200, 230, 10),
  ];
  const t = alignedTable(items, {});
  assert.deepEqual(dataRows(t), [["超市", "58"], ["咖啡", "30"], ["书店", "45"], ["", "99"], ["文具", "12"], ["花店", "20"], ["水果", "8"]]);
  assert.equal(t.rows.filter((r) => r.kind === "group").length, 4);
  assert.match(answer(t, tableSpec({ count: true })).text, /计数：7 行/);
});

test("pivot tables: empty top-left corner is still a header; a unit only on the first row is not summed with the rest", () => {
  const p = delimitedTable("\t2024\t2025\n收入\t100\t120\n支出\t80\t90");
  assert.deepEqual(p.header, ["列1", "2024", "2025"]);
  assert.match(answer(p, tableSpec({ sum: "2025" })).text, /合计 2025 = 210（2 个数）/);
  assert.equal(headerLike([["", "10"], ["甲", "20"]]), false);
  // 没认出表头、第 1 行在数字列里都是年份：提示它可能是表头，并给不算它的数。
  const y = delimitedTable("\t\t2024\t2025\n华东\t甲\t100\t120\n华东\t乙\t80\t90");
  assert.ok(y.headless);
  assert.match(answer(y, tableSpec({ sum: "#3" })).text, /合计 列3 = 2204（3 个数）；第 1 行可能是表头；不算它是 180$/m);
  assert.doesNotMatch(answer(delimitedTable("年\t数\n甲\t2024\n乙\t2025\n丙\t2026"), tableSpec({ sum: "数" })).text, /表头；/);
  const u = delimitedTable("城市\t销量\n北京\t10 件\n上海\t8\n广州\t5");
  assert.match(answer(u, tableSpec({ sum: "销量" })).text, /只有第 1 行带单位（件），下面的都不带，没算在一起/);
  assert.match(answer(u, tableSpec({ where: [["城市", "!=", "北京"]], sum: "销量" })).text, /合计 销量 = 13（2 个数）/);
});

test("two currencies in one column are not added; two decimal habits make ambiguous cells unreadable; mixed units too", () => {
  const cur = delimitedTable("项目\t金额\n甲\t¥100\n乙\t$20\n丙\t30");
  assert.match(answer(cur, tableSpec({ sum: "金额" })).text, /这一列有 ¥、\$ 2 种钱，没加；先按币种筛/);
  assert.match(answer(cur, parseTableLine("金额 包含 ¥; sum 金额")).text, /合计 金额 = ¥100（1 个数）/);
  const mixed = delimitedTable("项目\t金额\n甲\t1,234.50\n乙\t12,5\n丙\t1.234\n丁\t2");
  assert.match(answer(mixed, tableSpec({ sum: "金额" })).text, /合计 金额 = 1249\.00（3 个数，1 格读不准（像 1\.234 \/ 1,234 有两种读法）没算）/);
  const units = delimitedTable("项目\t重量\n甲\t3 kg\n乙\t200 g");
  assert.match(answer(units, tableSpec({ sum: "重量" })).text, /kg、g 2 种单位，没算/);
  // 末尾三个大写字母都当币种；有的格子是钱、有的带单位，不加。
  assert.equal(readNumber("100 SGD").cur, "SGD");
  assert.equal(readNumber("100 SGD").unit, "");
  assert.equal(readNumber("12 KB").unit, "KB");
  const codes = delimitedTable("项目\t金额\n甲\t100 SGD\n乙\t$20");
  assert.match(answer(codes, tableSpec({ sum: "金额" })).text, /SGD、\$ 2 种钱，没加/);
  // 不认识的三字母码（15 PCS）：写在数后面；两种时说「币种或单位」。
  assert.match(answer(delimitedTable("项目\t数\n甲\t15 PCS\n乙\t5 PCS"), tableSpec({ sum: "数" })).text, /合计 数 = 20 PCS（2 个数）/);
  assert.match(answer(delimitedTable("项目\t数\n甲\t15 PCS\n乙\t3 BOX"), tableSpec({ sum: "数" })).text, /PCS、BOX 2 种币种或单位，没加/);
  const mix = delimitedTable("项目\t数\n甲\t¥100\n乙\t20 件\n丙\t5");
  assert.match(answer(mix, tableSpec({ sum: "数" })).text, /合计 数：这一列有的格子是钱（¥）、有的带单位（件），没算/);
});

test("aligned text: two pieces joined in one cell are not read as a space-thousands number", () => {
  const items = [
    item("名称", 10, 10), item("金额", 200, 10),
    item("甲", 10, 30), item("50", 200, 30, 20),
    item("乙", 10, 50), item("1", 200, 50, 8), item("234", 210, 50, 24),
    item("丙", 10, 70), item("30", 200, 70, 20),
  ];
  const t = alignedTable(items, {});
  assert.deepEqual(dataRows(t)[1], ["乙", "1 234"]);
  assert.match(answer(t, tableSpec({ sum: "金额" })).text, /合计 金额 = 80（2 个数，1 格读不准/);
  // 一段里本来就写着的 1 234 是千分位。
  assert.equal(parseNumber("1 234"), 1234);
  // 一行只有一个数（小计）：不是分组标题，按位置放进它那一列。
  const sub = alignedTable([
    item("名称", 10, 10), item("数量", 200, 10),
    item("甲", 10, 30), item("3", 200, 30, 10),
    item("9", 200, 50, 10),
    item("乙", 10, 70), item("5", 200, 70, 10),
  ], {});
  assert.deepEqual(dataRows(sub), [["甲", "3"], ["", "9"], ["乙", "5"]]);
});

test("pickTable: the laid-out table replaces the tree table only when it is bigger and clearly over the same place", () => {
  const small = T.makeTable({ header: ["a", "b"], rows: [{ kind: "data", cells: ["1", "x"] }], source: "tree", box: [0, 0, 100, 40] });
  const big = (box) => T.makeTable({ header: ["a", "b"], rows: [1, 2, 3].map((n) => ({ kind: "data", cells: [`x${n}`, `${n}`] })), source: "layout", box });
  // 树里的只有一列、位置表有两列以上：直接用位置表。
  const one = T.makeTable({ header: ["a"], rows: [{ kind: "data", cells: ["1"] }, { kind: "data", cells: ["2"] }], source: "tree", box: [0, 0, 100, 40] });
  const swapped = T.pickTable(one, big([0, 300, 800, 400]));
  assert.equal(swapped.table.source, "layout");
  assert.equal(swapped.other, one);
  // 树里的一列就在位置表那一块里：是同一个表，不说「还有另一个表」。
  const inside = T.pickTable(one, big([0, 0, 120, 60]));
  assert.equal(inside.table.source, "layout");
  assert.equal(inside.other, null);
  const apart = T.pickTable(small, big([0, 300, 800, 400]));
  assert.equal(apart.table, small);
  assert.equal(apart.other.source, "layout");
  const over = T.pickTable(small, big([0, 0, 120, 60]));
  assert.equal(over.table.source, "layout");
  assert.equal(over.other, small);
  assert.equal(T.pickTable(null, big(null)).table.source, "layout");
  assert.equal(T.pickTable(small, null).other, null);
});

test("speed: 10 000 rows read and computed within 300 ms, each cell parsed once", () => {
  const lines = ["日期\t单号\t客户\t数量\t金额\t状态"];
  for (let i = 1; i <= 10000; i += 1) lines.push(`2026-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}\tA${i}\t客户${i % 50}\t${i % 7 + 1}\t${(i * 13.37).toFixed(2)}\t${i % 3 ? "已付款" : "待付款"}`);
  const text = lines.join("\n");
  T.tableAnswer(delimitedTable(text), tableSpec({ sum: "金额" }), { now: NOW });
  let t0 = performance.now();
  const t = delimitedTable(text);
  const read = performance.now() - t0;
  const spec = tableSpec({ where: [{ col: "状态", op: "=", value: "已付款" }, { col: "金额", op: ">", value: "100" }], sum: "金额", avg: "数量", sort: { col: "日期", desc: true }, latest: { col: "日期", by: "客户" } });
  t0 = performance.now();
  const out = T.tableAnswer(t, spec, { now: NOW });
  const calc = performance.now() - t0;
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /^表格：10000 行 × 6 列/);
  assert.ok(read + calc < 300, `read ${read.toFixed(1)} ms + calc ${calc.toFixed(1)} ms`);
});

test("tableAnswer: column by number / #n, unknown and ambiguous columns explain, non-numbers are counted as skipped", () => {
  const header = ["日期", "金额", "金额备注"];
  assert.equal(columnIndex(header, 2), 1);
  assert.equal(columnIndex(header, "#3"), 2);
  assert.equal(columnIndex(header, "金额"), 1);
  assert.throws(() => columnIndex(header, "额"), /对得上好几列/);
  assert.throws(() => columnIndex(header, "客户"), /没有「客户」这一列；列有：1 日期、2 金额、3 金额备注/);
  assert.equal(answer(sample(), tableSpec({ sum: "客户" })).ok, false);
  const t = delimitedTable("项目\t金额\n甲\t10\n乙\t待定\n丙\t5");
  assert.match(answer(t, tableSpec({ sum: "金额" })).text, /合计 金额 = 15（2 个数，1 格不是数没算）/);
  assert.throws(() => tableSpec({ where: [{ col: "a", op: "like", value: "x" }] }), /比较符/);
  assert.throws(() => tableSpec({ calc: [{ fn: "median", col: "a" }] }), /sum \/ avg/);
  assert.equal(answer(null).ok, false);
});

test("tableAnswer: long tables are cut, saying how many rows are left", () => {
  const long = "很长的说明文字".repeat(6);
  const lines = ["编号\t名称\t说明1\t说明2\t说明3\t说明4"];
  for (let i = 1; i <= 300; i += 1) lines.push(`${i}\t名称${i}\t${long}\t${long}\t${long}\t${long}`);
  const t = delimitedTable(lines.join("\n"));
  const plain = answer(t).text;
  assert.match(plain, /300 行 × 6 列/);
  assert.ok(plain.includes(`${"很长的说明文字".repeat(4)}很…`), "cells are clipped");
  assert.match(plain, /前 10 行/);
  assert.match(plain, /…还有 290 行没列出/);
  const many = answer(t, tableSpec({ rows: 50 })).text;
  assert.ok(many.length <= T.TABLE_TEXT_MAX, String(many.length));
  // 列特别多、光列名就超长：也严格封顶。
  const wide = delimitedTable([Array.from({ length: 300 }, (_, i) => `很长的列名${i}`).join("\t"), Array.from({ length: 300 }, (_, i) => `${i}`).join("\t"), Array.from({ length: 300 }, (_, i) => `${i + 1}`).join("\t")].join("\n"));
  const w = answer(wide).text;
  assert.ok(w.length <= T.TABLE_TEXT_MAX, String(w.length));
  assert.match(w, /太长，截掉了/);
  assert.ok(Number(/…还有 (\d+) 行没列出/.exec(many)[1]) > 250);
  assert.match(answer(t, tableSpec({ sum: "编号" })).text, /合计 编号 = 45150（300 个数）/);
});

// ── 指令写法 ──
test("parseTableLine / table command: clauses split by ; (not inside quotes), Chinese keywords, column named like a keyword", () => {
  const s = parseTableLine("状态 = 已付款; 金额 >= 100; sum 金额; sort 日期 desc; rows 3");
  assert.deepEqual(s.where, [{ col: "状态", op: "=", value: "已付款" }, { col: "金额", op: ">=", value: "100" }]);
  assert.deepEqual(s.calc, [{ fn: "sum", col: "金额" }]);
  assert.deepEqual(s.sort, { col: "日期", desc: true });
  assert.equal(s.rows, 3);
  const z = parseTableLine("备注 包含 加急；合计 > 10；平均 #3；相减 收入 - 支出 as 结余；最新 日期 by 客户；area 0,100,400,300；备注 非空");
  assert.deepEqual(z.where.map((w) => w.op), ["contains", ">", "notempty"]);
  assert.equal(z.where[1].col, "合计");
  assert.deepEqual(z.calc, [{ fn: "avg", col: "#3" }]);
  assert.deepEqual(z.diff, { a: "收入", b: "支出", as: "结余" });
  assert.deepEqual(z.latest, { col: "日期", by: "客户" });
  assert.equal(z.area, "0,100,400,300");
  const q = parseTableLine("备注 包含 \"a;b\"; 名称 = 「x;y」; count");
  assert.deepEqual(q.where.map((w) => w.value), ["a;b", "x;y"]);
  assert.equal(q.calc[0].fn, "count");
  // ' 只在值的开头算引号；没闭合的按普通字符。
  const ap = parseTableLine("名称 = O'Brien; 备注 包含 'a;b'; 说明 包含 'abc; count");
  assert.deepEqual(ap.where.map((w) => w.value), ["O'Brien", "a;b", "'abc"]);
  assert.equal(ap.calc[0].fn, "count");
  assert.equal(parseTableLine("店名 = Joe's Bar; count").where[0].value, "Joe's Bar");
  assert.ok(parseLine("table 行数").error);
  assert.ok(parseLine("table rows 多").error);
  assert.equal(parseLine("table").verb, "table");
  assert.ok(parseLine("table 金额 大约 100").error);
  assert.equal(parseScript("table count").commands[0].spec.calc[0].fn, "count");
  assert.equal(planLine("table sum 金额").command.verb, "table");
});

test("op table and the table command are read-only (no app fallback risk, allowed while the user is still talking)", () => {
  assert.equal(fallbackMode({ op: "table" }).risky, false);
  assert.equal(fallbackMode({ op: "act", commands: "table sum 金额" }).risky, false);
  assert.equal(readOnlyCall("desktop", { op: "table" }), true);
  assert.equal(readOnlyCall("desktop", { op: "act", commands: "table sum 金额" }), true);
  assert.ok(parametersFor(false).properties.op.enum.includes("table"));
  assert.equal(parametersFor(false).properties.table.type, "object");
});

// ── 整条：runner ──
function fakeApp(tree) {
  const windows = [{ windowId: "w1", appName: "账单", title: "订单", bounds: { ...WIN }, isOnScreen: true, onCurrentSpace: true }];
  const calls = [];
  const call = async (method, params = {}) => {
    calls.push(method === "getState" ? `getState:${params.details ? "details" : "plain"}` : method);
    switch (method) {
      case "getApp": return { appHandle: "app-1", name: "账单", running: true };
      case "listWindows": return windows;
      case "getState": return { appHandle: "app-1", windowId: "w1", focusedWindowId: "w1", snapshotId: "s1", tree, windows, truncated: false };
      default: return { dispatched: true };
    }
  };
  return { call, calls };
}

test("runner: op table reads the window with positions and answers; the act table line carries the result; nothing is clicked or typed", async () => {
  const app = fakeApp(ORDERS);
  let t = 0;
  const runner = createRunner({ call: app.call, now: () => t, sleep: async (ms) => { t += ms; } });
  const out = await runner.run(createAgentState(), { op: "table", app: "账单", table: { where: [{ col: "状态", op: "=", value: "已付款" }], sum: "金额" } });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /表格：4 行 × 4 列，在窗口里 0,50,800,400/);
  assert.match(out.text, /合计 金额 = ¥1650\.25（2 个数）/);
  assert.ok(app.calls.includes("getState:details"));
  const bad = await runner.run(createAgentState(), { op: "table", app: "账单", table: { sum: "客户" } });
  assert.equal(bad.ok, false);
  assert.match(bad.text, /✗ 没有「客户」这一列/);
  const act = await runner.run(createAgentState(), { op: "act", app: "账单", commands: "table 金额 > 100; count" });
  assert.equal(act.ok, true, act.text);
  assert.match(act.text, /✓ table 金额 > 100; count（\n[\s\S]*计数：2 行/);
  assert.ok(!app.calls.some((m) => /click|press|type|invoke|performAction|setValue/i.test(m)), app.calls.join(","));
});
