// 应用名听错了（lib/target.js）：什么时候问、回答怎么合成附给大模型的那句。决策模型的回答是写死的；真模型的对照集不在这里。
//   cd /Volumes/Work/<仓库> && vendor/dsh/node --test scripts/desktop/target.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const LIB = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop/lib");
const { soundsLike, targetAnswer, targetKept, targetNote, targetQuestion, withoutTargetNote, withTargetQuestions } = await import(join(LIB, "target.js"));

const APPS = [
  { id: "com.apple.Safari", name: "Safari浏览器", names: ["Safari浏览器", "Safari"] },
  { id: "com.apple.Siri", name: "Siri", names: ["Siri"] },
  { id: "com.apple.dt.Xcode", name: "Xcode", names: ["Xcode"] },
  { id: "dev.zed.Zed", name: "Zed", names: ["Zed"] },
  { id: "com.tencent.xinWeChat", name: "微信", names: ["微信", "WeChat"] },
  { id: "com.apple.freeform", name: "无边记", names: ["无边记", "Freeform"] },
];
const SF = { owner: "Safari浏览器", title: "起始页" }, WX = { owner: "微信", title: "" }, ZED = { owner: "Zed", title: "a.js" };
const ask = (said, o = {}) => targetQuestion({ said, windows: [SF, WX], apps: APPS, ...o });
const WINDOW = "弄一个已经开着的窗口", OPEN = "打开或使用一个应用";
const answers = (kind, more = {}) => ({ answers: Object.fromEntries(Object.entries({ t_kind: [kind, 0.95], ...more }).map(([k, [choice, confidence]]) => [k, { type: "choice", choice, confidence }])) });
const said = (q, res, o = { running: [] }) => targetNote(targetAnswer(res, q, o));

test("not asked: the app is written right and open, no words, no window list", () => {
  assert.equal(ask("关掉 Safari"), null, "「Safari」 is the open 「Safari浏览器」");
  assert.equal(ask("关掉微信"), null);
  assert.equal(ask("  "), null);
  assert.equal(ask("关掉 Siri", { windows: null }), null);
  assert.equal(ask("关掉 Siri", { windows: [] }), null);
});

test("heard twice, differently: named only when the whole sentence's answer is the same one; the half alone never decides", () => {
  const q = ask("关掉 Siri。", { half: "关掉撒发利" });
  assert.deepEqual([q.state.heard_first, q.state.said, Boolean(q.questions.t_first)], ["关掉撒发利", "关掉 Siri。", true]);
  assert.match(said(q, answers(WINDOW, { t_window: ["Safari浏览器", 0.4], t_first: ["Safari浏览器", 0.9] })), /说的应该是「Safari浏览器」（正开着）/);
  assert.doesNotMatch(said(q, answers(WINDOW, { t_window: ["没说名字", 0.4], t_first: ["Safari浏览器", 0.99] })), /应该是/);
  // 说到一半时写的就是开着的应用：不看那一题，也要整句那题选了它
  const early = ask("关掉 Siri。", { half: "关掉 Safari" });
  assert.match(said(early, answers(WINDOW, { t_window: ["Safari浏览器", 0.3], t_first: ["没说名字", 0.9] })), /说的应该是「Safari浏览器」（正开着）/);
  assert.doesNotMatch(said(early, answers(WINDOW, { t_window: ["没说名字", 0.9], t_first: ["没说名字", 0.9] })), /应该是/);
  const both = ask("关掉撒发利。", { half: "关掉威信" });
  assert.doesNotMatch(said(both, answers(WINDOW, { t_window: ["Safari浏览器", 0.8], t_first: ["微信", 0.9] })), /应该是/);
  assert.equal(ask("关掉 Siri。", { half: "关掉 Siri" }).questions.t_first, undefined, "only the full stop differs: heard the same");
});

test("asked while talking: used for the whole sentence only when not a word has changed", () => {
  const prior = (text) => ({ q: ask(text), res: answers(WINDOW, { t_window: ["Safari浏览器", 0.95] }) });
  assert.equal(targetKept(prior("关掉撒发利"), ask("关掉撒发利。")), true);
  assert.equal(targetKept(prior("帮我，关掉撒发利"), ask("帮我关掉撒发利！")), true, "only the marks differ");
  for (const [more, why] of [
    ["关掉撒发利，再把声音调小", "went on"],
    ["关掉撒发利，不对，是关掉后面那个", "changed their mind"],
    ["关掉撒发利，不对，关掉威心", "another open app"],
    ["关掉撒发利的听写", "completed"],
    ["关掉 Siri", "another name"],
  ]) assert.equal(targetKept(prior("关掉撒发利"), ask(more)), false, why);
  assert.equal(targetKept(prior("关掉撒发利"), ask("关掉撒发利。", { windows: [WX] })), false, "the windows changed");
  for (const none of [null, { note: "" }, { q: ask("关掉撒发利"), res: null }]) assert.equal(targetKept(none, ask("关掉撒发利。")), false);
});

test("what was said is right: a window's title is written, one app's name inside another's, the installed apps are not listed yet", () => {
  const sheet = [{ owner: "WPS Office", title: "2026 预算表.xlsx" }, SF];
  assert.equal(ask("关掉预算表", { windows: sheet }), null);
  assert.equal(ask("关掉 xlsx 那个", { windows: sheet }), null);
  assert.ok(ask("关掉撒发利", { windows: sheet }), "nothing of a title in it");
  assert.equal(ask("关掉微信", { windows: [{ owner: "企业微信" }, SF], apps: [...APPS, { id: "com.tencent.WeWorkMac", name: "企业微信", names: ["企业微信"] }] }), null);
  for (const apps of [null, undefined, []]) assert.equal(targetQuestion({ said: "关掉 Siri", windows: [SF, WX], apps }), null);
});

test("only the names of the open apps go to the decision model, no window titles", () => {
  const q = ask("关掉 Siri。", { windows: [{ owner: "Safari浏览器", title: "某某的私信" }, WX] });
  assert.deepEqual(q.state.windows_on_screen, ["Safari浏览器", "微信"]);
  assert.ok(!JSON.stringify([q.state, q.questions]).includes("私信"));
});

test("heard once: a sure one is named; an unsure one only says what is not open and what is", () => {
  const q = ask("关掉 Siri。");
  assert.equal(said(q, answers(WINDOW, { t_window: ["Safari浏览器", 0.7] })), "名字多半听错了：说的应该是「Safari浏览器」（正开着）。");
  const open = said(q, answers(WINDOW, { t_window: ["Safari浏览器", 0.69] }));
  assert.match(open, /^「Siri」现在没有开着，屏幕上开着的有：Safari浏览器、微信。/);
  assert.doesNotMatch(open, /应该是/);
  assert.match(said(ask("关掉撒撒瑞。"), answers(WINDOW, { t_window: ["Safari浏览器", 0.3] })), /^没有开着叫这个名字的窗口或应用，.*标签页、弹窗这类.*都不是就告诉用户没开着，别关别的应用。$/);
  assert.equal(said(ask("关掉这个"), answers(WINDOW, { t_window: ["没说名字", 0.9] })), "", "no name said");
});

test("a real app that is just not open is not taken for one that sounds nothing like it; one that is running without a window is left alone", () => {
  assert.equal(ask("退出 Xcode", { windows: [ZED, SF] }), null, "no open one sounds like it: it is what was said");
  // 有一个读起来近的开着：也只认近的那个
  const q = ask("退出 Siri", { windows: [ZED, SF] });
  assert.match(said(q, answers(WINDOW, { t_window: ["Zed", 0.99] })), /^「Siri」现在没有开着/);
  assert.match(said(q, answers(WINDOW, { t_window: ["Safari浏览器", 0.99] })), /说的应该是「Safari浏览器」/);
  assert.equal(said(q, answers(WINDOW, { t_window: ["Safari浏览器", 0.99] }), { running: ["com.apple.Siri"] }), "", "minimised: it is the one");
  assert.equal(said(q, answers(WINDOW, { t_window: ["Safari浏览器", 0.99] }), { running: null }), "", "not known whether it runs: nothing is said");
});

test("really about Siri: opening it or changing its settings adds nothing", () => {
  for (const [text, kind] of [["打开 Siri", OPEN], ["关闭 Siri 建议", "改设置里的一项"], ["Siri 是什么", "别的"]])
    assert.equal(said(ask(text), answers(kind, { t_window: ["Safari浏览器", 0.99], t_name: ["Safari浏览器", 0.99] })), "", text);
});

test("a name to open that no app has: an installed one that sounds like it, or the one said just before; a thing that exists adds nothing", () => {
  assert.ok(soundsLike("打开无变际", APPS).includes("无边记"));
  const q = ask("打开无变际", { before: ["打开那个网站"] });
  assert.equal(said(q, answers(OPEN, { t_name: ["无边记", 0.9] })), "名字多半听错了：说的应该是「无边记」。");
  assert.equal(said(q, answers(OPEN, { t_name: ["「打开那个网站」里说的", 0.9] })), "名字多半听错了：说的应该是前面「打开那个网站」里的那个。");
  assert.equal(said(q, answers(OPEN, { t_name: ["无边记", 0.6] })), "");
  assert.equal(said(q, answers(OPEN, { t_name: ["本来就有", 0.99] })), "");
});

test("no answer adds nothing; asked along with other questions, theirs stay as they were", () => {
  const q = ask("关掉 Siri。");
  assert.equal(said(q, null), "");
  assert.equal(said(q, { answers: {} }), "");
  const base = { state: { said: "关掉 Siri。", windows_on_screen: ["原来的"] }, questions: { kind: { type: "choice" } }, parts: {} };
  const both = withTargetQuestions(base, q);
  assert.deepEqual([both.state.windows_on_screen, both.questions.kind, both.parts], [["原来的"], base.questions.kind, {}]);
  assert.deepEqual(Object.keys(both.questions), ["kind", "t_kind", "t_window", "t_name"]);
  assert.equal(withTargetQuestions(base, null), base);
});

test("the note is taken off again before the words count as the user's; other notes and the user's own lines stay", () => {
  for (const hit of [{ name: "Zed", open: true }, { name: "打开那个", before: true }, { missing: "Siri", open: ["Zed"] }, { missing: "", open: ["Zed"] }])
    assert.equal(withoutTargetNote(`关掉它\n第二行\n[Qiao] ${targetNote(hit)}`), "关掉它\n第二行");
  for (const text of ["关掉它", "关掉它\n[Qiao] 别的说明", null]) assert.equal(withoutTargetNote(text), text);
});
