// 语音转字认名字（lib/names.js）：读音像已知名字、字不一样的片段——应用名直接换，屏幕上的名字只附「可能是」。名字都是虚构的。
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { bodyFrom, fixNames, hintOf, maybeNames, nameIndex, readingsOf, loose, noteScreen, screenNames, withNames, chatNames, chatWords, noteChats, onChatNames, privateNext, spokenParts } = await import(join(PLUGIN, "lib/names.js"));

// 常见的应用名，加几个虚构的群名、联系人
const APPS = ["时钟", "日历", "备忘录", "照片", "音乐", "地图", "提醒事项", "计算器", "访达", "系统设置", "邮件", "信息", "天气", "股市"];

test("names: 读音表认得常用字，口音混淆归一", () => {
  assert.deepEqual(readingsOf("磁"), ["ci"]);
  assert.deepEqual(readingsOf("词"), ["ci"]);
  assert.ok(readingsOf("长").includes("chang") && readingsOf("长").includes("zhang"));
  assert.equal(loose("zhang"), "zan");
  assert.equal(loose("nan"), "lan");
  assert.equal(loose("xing"), "xin");
});

test("names: 「星晨数字工作群」按已知名字纠正", () => {
  assert.equal(fixNames("打开星晨数字工作群", ["星辰数字工作群"]).text, "打开星辰数字工作群");
  // 说的是名字的一段：已知的是「星辰数字日常工作群」
  const r = fixNames("在星晨数字工作群里说一声明天开会", [...APPS, "星辰数字日常工作群"]);
  assert.equal(r.text, "在星辰数字工作群里说一声明天开会");
  assert.equal(r.changed, 1);
  assert.equal(r.spans, 1);
});

test("names: 只差一处口音混淆也能纠正（平翘舌、前后鼻音），差两处不换", () => {
  // 「森」sen 和「生」sheng：平翘舌 + 前后鼻音在同一个字上，归一后一样，算一处
  assert.equal(fixNames("给青森设计部发消息", ["青生设计部"]).text, "给青生设计部发消息");
  assert.equal(fixNames("给星河资讯组发消息", ["星禾知讯组"]).text, "给星河资讯组发消息"); // 两处不一样，不换
  // 3 个字的名字不认口音混淆，同音字照换；2 个字的名字不拿来换
  assert.equal(fixNames("打开无边际", ["无边记"]).text, "打开无边记");
  assert.equal(fixNames("问一下青禾森", ["青禾生"]).text, "问一下青禾森");
  assert.equal(fixNames("问一下陈森", ["陈生"]).text, "问一下陈森");
});

test("names: 普通的话不被乱换", () => {
  const index = nameIndex([...APPS, "星辰数字日常工作群", "林小雨", "周一航"]);
  for (const s of [
    "帮我算一下二十七乘十三",
    "打开时钟切到秒表",
    "帮我找十种水果的图片",
    "明天下午三点提醒我开会",
    "把这张图片放大一点",
    "今天天气怎么样",
    "我想听点音乐",
    "看一下数字工作的进度",
    "打开蓝牙",
    "帮我看看日立的股价",
    "时间不早了提醒我睡觉",
  ]) assert.equal(fixNames(s, index).text, s, s);
});

test("names: 两个读音一样的候选时不换", () => {
  const names = ["星辰工作群", "星沉工作群"];
  assert.equal(fixNames("打开星晨工作群", names).text, "打开星晨工作群");
  // 转出来的字本身就是一个已知名字：不动
  assert.equal(fixNames("打开星沉工作群", names).text, "打开星沉工作群");
});

test("names: 屏幕上读到的列表行、按钮标题当已知名字，只留最近一次", () => {
  noteScreen([
    { role: "AXStaticText", name: "青禾读书会" },
    { role: "AXButton", name: "发送" },
    { role: "AXStaticText", name: "这是一条很长的消息，里面有逗号，不当名字" },
    { role: "AXGroup", name: "分组不算" },
  ], 1000);
  assert.deepEqual(screenNames(2000), ["青禾读书会", "发送"]);
  assert.deepEqual(screenNames(1000 + 11 * 60_000), []);
  noteScreen([{ role: "AXRow", name: "晨光小分队" }], 3000);
  assert.deepEqual(screenNames(4000), ["晨光小分队"]);
});

test("names: 热词只要控件（列表行、按钮）的名字，不要 AXStaticText 的字；最多 100 个", () => {
  noteScreen([
    { role: "AXStaticText", name: "青禾读书会" },
    { role: "AXStaticText", value: "晚上一起吃饭" },
    { role: "AXButton", name: "发送" },
    { role: "AXRow", name: "晨光小分队" },
  ], 1000);
  assert.deepEqual(screenNames(2000, undefined, { controls: true }), ["发送", "晨光小分队"]);
  assert.deepEqual(screenNames(2000), ["青禾读书会", "晚上一起吃饭", "发送", "晨光小分队"], "「可能是」提示照旧都看");
  noteScreen(Array.from({ length: 300 }, (_, i) => ({ role: "AXRow", name: `联系人${i}号` })), 3000);
  assert.equal(screenNames(4000).length, 100);
  assert.equal(screenNames(4000, undefined, { controls: true }).length, 100);
});

test("names: 包在语音转字上：应用名直接换，屏幕上的名字原话不改、结果上附 hint；日志只记字数、换没换、附没附", async () => {
  const logs = [];
  const said = { A: "打开无边际画个流程图", B: "打开飞书，找到星晨数字工作群" };
  const hearing = withNames({ hear: async (wav) => ({ text: said[wav], seconds: 2 }), dispose() {} }, { names: () => ["无边记", "飞书"], screen: () => ["星辰数字日常工作群"], log: (m) => logs.push(m) });
  const a = await hearing.hear("A");
  assert.equal(a.text, "打开无边记画个流程图");
  assert.equal(a.seconds, 2);
  assert.equal(a.hint, undefined);
  const b = await hearing.hear("B");
  assert.equal(b.text, "打开飞书，找到星晨数字工作群", "a screen name changed the words");
  assert.match(b.hint, /「星晨数字」可能是屏幕上的「星辰数字日常工作群」/);
  assert.equal(logs.length, 2);
  assert.match(logs[0], /^names: 10 字，换了 1 处，[\d.]+ ms$/);
  assert.match(logs[1], /^names: 14 字，没换，附了 1 处可能是，[\d.]+ ms$/);
  assert.ok(!logs.some((m) => /[云无边]/.test(m)));
  // 名字表出错：照原样
  const broken = withNames({ hear: async () => ({ text: "星晨数字" }) }, { names: () => { throw new Error("x"); } });
  assert.equal((await broken.hear("A")).text, "星晨数字");
  const brokenScreen = withNames({ hear: async () => ({ text: "打开无边际" }) }, { names: () => ["无边记"], screen: () => { throw new Error("x"); } });
  assert.equal((await brokenScreen.hear("A")).text, "打开无边记");
});

test("names: 59 句真实语音回放里纠过的几处：无边际→无边记（应用名，直接换）；星岑、星晨→星辰（团队名、群名在屏幕上，原话不改，附「可能是」）", async () => {
  const apps = [...APPS, "无边记", "飞书", "微信"];
  const screen = ["星辰数字日常工作群", "星辰数字", "产品部"];
  const run = (text) => {
    const hearing = withNames({ hear: async () => ({ text }) }, { names: () => apps, screen: () => screen });
    return hearing.hear("x");
  };
  for (const [heard, want] of [["打开无边际画个流程图", "打开无边记画个流程图"], ["在无边际里新建一个白板", "在无边记里新建一个白板"]]) {
    const r = await run(heard);
    assert.equal(r.text, want, heard);
    assert.equal(r.hint, undefined, heard);
  }
  for (const [heard, part] of [["打开飞书，找到星岑数字工作群", "星岑数字"], ["打开飞书，找到星晨数字工作群", "星晨数字"], ["打开飞书找到星岑数字", "星岑数字"]]) {
    const r = await run(heard);
    assert.equal(r.text, heard, `${heard}: a screen name changed the words`);
    assert.ok(r.hint?.includes(`「${part}」可能是屏幕上的`), `${heard}: ${r.hint}`);
    assert.ok(r.hint.includes("「星辰数字」"), r.hint);
  }
});

test("names: 屏幕上的名字不改原话（复审 r5 2）：说的「王建国」听对了，屏幕上只有「汪建国」——原话不动，也不附（看得出来是个完整人名）", async () => {
  const hearing = withNames({ hear: async (t) => ({ text: t }) }, { names: () => APPS, screen: () => ["汪建国", "汪建国的群"] });
  const r = await hearing.hear("打开微信给王建国发你好");
  assert.equal(r.text, "打开微信给王建国发你好");
  assert.equal(r.hint, undefined);
  // 应用名的表里也一样：完整人名不换
  assert.equal(fixNames("给王建国发你好", ["汪建国"]).text, "给王建国发你好");
  assert.equal(fixNames("问一下林晓于", ["林晓雨"]).text, "问一下林晓于");
  assert.deepEqual(maybeNames("问一下林晓于", ["林晓雨"]), []);
  // 原话本身就是屏幕上的一个名字：不动，像别的应用名也不换
  assert.equal(fixNames("打开星沉工作群", ["星辰工作群"], { also: [["星沉工作群"]] }).text, "打开星沉工作群");
  assert.deepEqual(maybeNames("打开星沉工作群", ["星辰工作群", "星沉工作群"]), []);
});

test("names: 要发出去的内容不改也不附：「发」「说」这类动作后面、冒号引号后面；「发到」「说给」后面还是对象", () => {
  assert.equal(bodyFrom("给张三发明天见"), 4);
  assert.equal(bodyFrom("跟李四说：星晨数字工作群改名了"), 4);
  assert.equal(bodyFrom("把截图发到星晨数字工作群"), [..."把截图发到星晨数字工作群"].length);
  assert.equal(bodyFrom("打开飞书找到星岑数字"), [..."打开飞书找到星岑数字"].length);
  const group = ["星辰数字工作群"];
  // 内容里四个字以上、读音一样的：不换（应用名的表）、不附（屏幕上的表）
  assert.equal(fixNames("给张三发星晨数字工作群明天开会", group).text, "给张三发星晨数字工作群明天开会");
  assert.equal(fixNames("在微信里跟李四说「星晨数字工作群」改名了", group).text, "在微信里跟李四说「星晨数字工作群」改名了");
  assert.deepEqual(maybeNames("给张三发星晨数字工作群明天开会", group), []);
  // 发到、发给后面是对象：照常
  assert.equal(fixNames("把截图发到星晨数字工作群", group).text, "把截图发到星辰数字工作群");
  assert.deepEqual(maybeNames("把截图发到星晨数字工作群", group), [{ heard: "星晨数字工作群", names: ["星辰数字工作群"] }]);
  // 内容前面的对象照常：「在星晨数字工作群里说一声明天开会」的群名附上，后面的话不动
  assert.deepEqual(maybeNames("在星晨数字工作群里说一声明天开会", group).map((m) => m.heard), ["星晨数字工作群"]);
});

test("names: 给模型的那句参考", () => {
  assert.equal(hintOf([]), "");
  const h = hintOf([{ heard: "星晨数字", names: ["星辰数字日常工作群", "星辰数字"] }]);
  assert.equal(h, "语音转写可能写错同音字：「星晨数字」可能是屏幕上的「星辰数字日常工作群」或「星辰数字」。以用户的原话为准，原话里的名字找不到时再看这几个。");
});

test("names: 一次纠正的用时（几百个名字）", () => {
  const names = [...APPS];
  for (let i = 0; i < 300; i += 1) names.push(`虚构${"甲乙丙丁戊己庚辛壬癸"[i % 10]}${"子丑寅卯辰巳午未申酉戌亥"[i % 12]}项目组${i}`);
  names.push("星辰数字日常工作群");
  let t = performance.now();
  const index = nameIndex(names);
  const build = performance.now() - t;
  const text = "先在星晨数字工作群里说一声明天上午十点开会，然后打开日历把这个会加上，再提醒我九点半出发";
  t = performance.now();
  const runs = 50;
  let r;
  for (let i = 0; i < runs; i += 1) r = fixNames(text, index);
  const each = (performance.now() - t) / runs;
  assert.equal(r.changed, 1);
  console.log(`names: ${names.length} 个名字建索引 ${build.toFixed(1)} ms，${[...text].length} 字纠正一次 ${each.toFixed(2)} ms`);
  assert.ok(each < 50);
});

const WX = "com.tencent.xinWeChat";
const chatList = (...lines) => [{ role: "AXWindow", parent: -1 }, { role: "AXList", name: "会话", parent: 0 }, ...lines.map((name) => ({ role: "AXStaticText", name, parent: 1 }))];

test("names: 会话列表一行连着名字、消息、时间的，只取名字；聊天记录里的消息不取", () => {
  assert.deepEqual(chatNames(chatList(
    "青禾-华东读书会 晚上见 16:51 消息免打扰 ", "星辰科技陆小满 好了 昨天 09:20", "晨光小分队 [3条] 收到 10/26 ", "没有时间的一行",
  ), WX), ["青禾-华东读书会", "星辰科技陆小满", "晨光小分队"]);
  assert.deepEqual(chatNames(chatList("16:45", "好", "明天上午 10:30", "我把 图纸 发你了", "稍等", "现在试试"), WX), [], "消息，偶尔带个时间");
  assert.deepEqual(chatNames(chatList("青禾读书会 晚上见 16:51", "晨光小分队 收到 10/26"), WX), [], "两行太少，不当列表");
  // 一行里分成几段的
  const rows = [{ role: "AXTable", name: "聊天", parent: -1 }];
  for (const [name, when] of [["青禾读书会", "16:51"], ["晨光小分队", "昨天"], ["陆小满", "星期一"]]) {
    const at = rows.push({ role: "AXRow", parent: 0 }) - 1;
    rows.push({ role: "AXStaticText", name, parent: at }, { role: "AXStaticText", name: when, parent: at }, { role: "AXStaticText", name: "消息的字", parent: at });
  }
  assert.deepEqual(chatNames(rows, WX), ["青禾读书会", "晨光小分队", "陆小满"]);
});

test("names: 名字拆成人会说的短叫法", () => {
  assert.deepEqual(spokenParts(["青禾-华东读书会"]), ["青禾", "华东读书会"]);
  assert.deepEqual(spokenParts(["星辰科技陆小满", "星辰科技~杨工188"]), ["星辰科技陆小满", "陆小满", "星辰科技", "杨工"], "公司名开头一样，剩下的像人名");
  assert.deepEqual(spokenParts(["星辰科技陆小满"]), ["星辰科技陆小满"], "只有一个这样开头的，不猜");
  assert.deepEqual(spokenParts(["A", "12345", "好"]), []);
});

test("names: 会话名记到内存里，新的在前，12 小时后不算；有没见过的才叫一声", () => {
  let calls = 0;
  onChatNames(() => (calls += 1));
  const list = chatList("青禾读书会 晚上见 16:51", "晨光小分队 收到 10/26", "陆小满 好 昨天");
  noteChats(list, WX, 1000);
  noteChats(list, WX, 2000);
  assert.equal(calls, 1);
  noteChats([{ role: "AXButton", name: "发送", parent: -1 }], WX, 3000);
  assert.deepEqual(chatWords(4000), ["青禾读书会", "晨光小分队", "陆小满"], "看了别的界面还记着");
  assert.deepEqual(chatWords(2000 + 13 * 3600_000), []);
  onChatNames(null);
});

test("names: 认不准是会话列表的一个也不取（带时间的聊天记录、邮件、文件、账单）；未读数字不当名字", () => {
  const dated = ["报价低于八万不要接 老板说的 16:51", "明天去工地 记得带图纸 昨天 09:20", "合同先别签 等通知 10/26"];
  const as = (role, name) => [{ role: "AXWindow", parent: -1 }, { role, name, parent: 0 }, ...dated.map((t) => ({ role: "AXStaticText", name: t, parent: 1 }))];
  assert.deepEqual(chatNames(as("AXList", "消息"), WX), [], "聊天记录");
  assert.deepEqual(chatNames(as("AXList", ""), WX), [], "没名字的列表");
  assert.deepEqual(chatNames(as("AXGroup", "会话"), WX), [], "不是列表");
  for (const app of ["com.apple.mail", "com.apple.finder", "com.google.Chrome", "com.example.bills", "", undefined]) assert.deepEqual(chatNames(as("AXList", "会话"), app), [], String(app));
  // 聊天记录里一行分成几段的
  const rows = [{ role: "AXTable", name: "聊天记录", parent: -1 }];
  for (const t of dated) {
    const at = rows.push({ role: "AXRow", parent: 0 }) - 1;
    rows.push({ role: "AXStaticText", name: t, parent: at }, { role: "AXStaticText", name: "16:51", parent: at });
  }
  assert.deepEqual(chatNames(rows, WX), []);
  // 未读数字排在名字前面
  assert.deepEqual(chatNames(chatList("3 青禾读书会 晚上见 16:51", "[12条] 晨光小分队 收到 10/26", "99+ 陆小满 好 昨天"), WX), ["青禾读书会", "晨光小分队", "陆小满"]);
  const cells = [{ role: "AXTable", name: "会话", parent: -1 }];
  for (const [n, name] of [["3", "青禾读书会"], ["12", "晨光小分队"], ["1", "陆小满"]]) {
    const row = cells.push({ role: "AXRow", parent: 0 }) - 1;
    const cell = cells.push({ role: "AXCell", parent: row }) - 1;
    for (const t of [n, name, "16:51", "消息的字"]) cells.push({ role: "AXStaticText", name: t, parent: cell });
  }
  assert.deepEqual(chatNames(cells, WX), ["青禾读书会", "晨光小分队", "陆小满"]);
});

test("names: 下一句进的会话是不是无痕：都确定不是才算不是，认不出、没有会话按无痕", () => {
  const is = (sid) => ({ a: false, b: true }[sid]);
  assert.equal(privateNext(["a", null], is), false);
  assert.equal(privateNext(["a", "b"], is), true);
  assert.equal(privateNext(["a", "x"], is), true);
  assert.equal(privateNext([null, undefined], is), true);
  assert.equal(privateNext(["a"], () => { throw new Error("kb"); }), true);
});
