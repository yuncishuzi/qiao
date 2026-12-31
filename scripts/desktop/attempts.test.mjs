// 账本（lib/attempts.js）：同一个目的试了几次、换没换办法、什么时候该停下问用户。第一版只提醒，enforce 打开才拦。
//   cd /Volumes/Work/<仓库> && vendor/dsh/node --test scripts/desktop/attempts.test.mjs
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

const LIB = join(import.meta.dirname, "../../internal/app/plugins/dsh-qiao-desktop/lib");
const { ASKS_MAX, CAUSES, codeOf, createAttempts, DECISIONS, farOf, outcome, sameSpot, sameView, spotOf, TOO_LONG_MS, viewOf } = await import(join(LIB, "attempts.js"));
const { parseTree } = await import(join(LIB, "tree.js"));
const { safe } = await import(join(LIB, "stage-times.js"));

const read = (rows, win = "w1") => { const t = parseTree(['- [1] AXWindow "工作"', ...rows.map((r) => `  ${r}`)].join("\n")); t.readWindowId = win; return t; };
const page = (extra = [], clock = "14:10") => read([`- AXStaticText "${clock}"`, '- [3] AXButton "加入" bounds=[160,160,80,30]', '- [4] AXButton "设置" bounds=[260,160,80,30]',
  '- [5] AXTextArea "消息" bounds=[160,660,700,60]', '- [6] AXButton "发送" bounds=[880,670,60,30]', '- [7] AXTextField "搜索" bounds=[400,160,200,30]', '- [8] AXButton "已发送" bounds=[620,160,60,30]', ...extra]);
const WIN = { x: 100, y: 60 };
/** 对 tree 上名叫 name 的动手；at：按位置（窗口里的点）；press：按键。 */
const move = (name, more = {}, tree = page()) => ({ view: viewOf(tree), spot: spotOf(tree, more.at || more.press ? null : tree.rows.find((r) => r.name === name), { win: WIN, at: more.at, press: more.press }), way: more.press ? "key" : "control", step: more.press ? `key ${more.press}` : `click ${name}`, ...more });
const NONE = { result: "none" };
const UNKNOWN = { result: "unknown", cause: "no_shot" };
const YES = { result: "yes" };
const saysOf = (answers) => { const seen = []; return { seen, ask: async (state, questions) => { const k = Object.keys(questions)[0]; seen.push({ k, state }); const a = answers[k]; if (a instanceof Error) throw a; return a ? { answers: { [k]: { choice: a, confidence: 0.9 } } } : null; } }; };
const mk = (opts = {}) => { const c = { t: 0 }; return { c, book: createAttempts({ now: () => c.t, ...opts }) }; };
const go = async (book, a, r) => { const b = await book.begin(a); return b.ok ? { would: b.code, warn: b.say, id: b.id, ...book.end(b.id, r), ran: true } : { ...b, ran: false }; };
const run = async (book, list) => { const out = []; for (const [a, r] of list) out.push(await go(book, a, r)); return out; };

test("reminders only: every try runs; the codes say what would have been refused, and when that would have been wrong", async () => {
  const { book } = mk();
  const out = await run(book, [[move("加入"), NONE], [move("加入"), NONE], [move("加入"), NONE], [move("加入"), NONE], [move("加入"), YES]]);
  assert.deepEqual(out.map((o) => o.ran), [true, true, true, true, true]);
  assert.ok(out.every((o) => !o.stop));
  assert.equal(out[1].change, true);
  assert.match(out[1].say, /换一类办法（没试过的：后台点击、真鼠标/);
  assert.match(out[2].say, /拿不准就问用户/);
  assert.doesNotMatch(out[2].say, /不要再试/);
  assert.equal(out[4].say, "");
  assert.deepEqual(book.codes(), ["no_effect", "change_way:no_effect", "would:change_way", "stop_count:no_effect", "would:stop_count", "stop_count:no_effect", "would:stop_count", "worked:stop_count"]);
  assert.equal(book.stopped(), null);
});

test("enforce: the 2nd miss needs another kind of way, the 3rd stops; not listening stops too; elsewhere is not held", async () => {
  const { book } = mk({ enforce: true });
  await run(book, [[move("加入"), NONE], [move("加入"), NONE]]);
  assert.deepEqual([(await go(book, move("加入"), YES)).ran, (await go(book, move("加入", { at: [100, 115], way: "control" }), YES)).ran], [false, false]);
  const third = await go(book, move("加入", { way: "mouse" }), NONE);
  assert.deepEqual([third.ran, third.stop, third.code], [true, true, "stop_count:no_effect"]);
  assert.match(third.say, /直接按控件、真鼠标.*问用户/);
  assert.equal((await go(book, move("加入", { way: "key" }), YES)).ran, false);
  assert.equal((await go(book, move("设置"), YES)).ran, true);
  assert.equal(book.stopped(), null, "went on another way");
  const b2 = mk({ enforce: true }).book;
  await run(b2, [[move("加入"), NONE], [move("加入"), NONE]]);
  const codes = [];
  for (let i = 0; i < 4; i += 1) codes.push((await go(b2, move("加入"), NONE)).code.split(":")[0]);
  assert.deepEqual(codes, ["change_way", "change_way", "stop_count", "stop_count"]);
});

test("stopping is for the same place, or when the model says it is the same thing; without an answer it only adds up a reminder", async () => {
  for (const [answer, held] of [["same", true], ["other", false], ["unsure", false], [null, false], [new Error("down"), false]]) {
    const { ask, seen } = saysOf({ same_try: answer });
    const { book } = mk({ ask, enforce: true });
    await run(book, [[move("加入"), NONE], [move("加入", { way: "mouse" }), NONE], [move("加入", { way: "key" }), NONE]]);
    assert.equal((await go(book, move("设置", { goal: "加入会议", said: "帮我加入" }), NONE)).ran, !held, String(answer));
    assert.deepEqual(seen[0].state, { user_said: "帮我加入", goal: "加入会议", failed_steps: ["click 加入", "click 加入", "click 加入"], next_step: "click 设置" });
  }
  const { book } = mk({ enforce: true });
  const out = await run(book, ["加入", "设置", "已发送", "搜索", "消息"].map((n) => [move(n), NONE]));
  assert.ok(out.every((o) => o.ran && !o.stop));
  assert.equal(out[1].say, "没效果");
  assert.match(out[2].say, /连着 3 步都没成.*拿不准就问用户/);
});

test("at most two questions per sentence; none when the last step worked or was only unclear", async () => {
  const { ask, seen } = saysOf({ same_try: "other" });
  const { book } = mk({ ask });
  book.turn("m1");
  await run(book, ["加入", "设置", "加入", "设置"].map((n) => [move(n), UNKNOWN]));
  assert.equal(seen.length, 0);
  await run(book, [0, 1, 2, 3, 4, 5].map((i) => [move("", { at: [i * 60, 300], way: "mouse" }), NONE]));
  assert.equal(seen.length, ASKS_MAX);
  book.turn("m2");
  await run(book, ["加入", "设置"].map((n) => [move(n), NONE]));
  assert.equal(seen.length, ASKS_MAX + 1);
});

test("nobody found, six ways of writing the name: the screen changes every time, the goal is missed every time", async () => {
  for (const enforce of [false, true]) {
    const { book } = mk({ enforce });
    const out = [];
    for (const name of ["甲乙", "jiayi", "甲 乙", "甲乙丙", "小甲", "乙"]) out.push(await go(book, move("搜索", { step: `fill 搜索 ${name}` }), { ...YES, goal: "missed", cause: "not_found" }));
    assert.equal(out[1].code, "change_way:not_found");
    assert.match(out[1].say, /没达到目的/);
    assert.equal(out.filter((o) => o.ran).length, enforce ? 2 : 6);
  }
  // 先说有反应、读完结果才知道没找到：改过来照样数；有反应不清，达到了才清
  const { book } = mk();
  for (let i = 0; i < 3; i += 1) { const b = await book.begin(move("搜索")); book.end(b.id, YES); assert.equal(book.end(b.id, { ...YES, goal: "missed" }).misses, i + 1); }
  assert.equal(book.stopped().code, "stop_count:goal_missed");
  await go(book, move("搜索"), YES);
  assert.ok(book.stopped());
  await go(book, move("搜索"), { ...YES, goal: "met" });
  assert.equal(book.stopped(), null);
  assert.equal((await go(book, move("搜索"), NONE)).misses, 1);
});

test("miss(): what failed without being executed counts; the same instruction with no place is the same thing", async () => {
  const { book } = mk({ enforce: true });
  const a = { view: viewOf(page()), way: "control", step: "click 甲乙" };
  assert.deepEqual([(await book.miss(a)).misses, (await book.miss(a, "list_unread")).misses], [1, 2]);
  assert.equal((await book.begin(a)).code, "change_way:list_unread");
  assert.equal((await book.miss(a)).code, "stop_count:not_found");
});

test("a colour palette: opens unreadable, looked at or gone, then picking cells is not in the way — any model, with enforce", async () => {
  for (const answer of ["same", "other", null]) for (const seen of ["looked", "gone"]) {
    const { book } = mk({ enforce: true, ask: saysOf({ same_try: answer }).ask });
    const opened = outcome({ near: false, windows: true, unread: 9 });
    const first = await go(book, move("加入"), opened);
    assert.deepEqual([first.code, first.misses, first.unknown], ["look_first:popup_unread", 0, 1]);
    const again = await go(book, move("加入"), YES);
    assert.deepEqual([again.ran, again.look], [false, "9"]);
    book[seen](9);
    const cells = read([], "9");
    const out = await run(book, [[60, 150], [60, 180], [80, 180], [60, 150]].map((at) => [move("", { at, way: "picture" }, cells), outcome({ windows: false, picture: null })]));
    assert.ok(out.every((o) => o.ran && !o.change), `${answer} ${seen}`);
    const back = await go(book, move("加入"), YES);
    assert.equal(back.ran, true);
  }
  // looked：打开的那一下改成有效果
  const { book } = mk();
  await go(book, move("加入"), NONE);
  await go(book, move("加入"), outcome({ near: false, windows: true, unread: 9 }));
  book.looked("9");
  assert.equal((await go(book, move("加入"), NONE)).misses, 1);
});

test("adding to a quantity, turning pages: something that changed only after the press is an effect; numbers with nothing earlier to compare are 「不知道」 and never push for another way", async () => {
  for (const [name, text] of [["+", "数量"], ["下一页", "第"]]) {
    const at = (i, clock = "14:10") => read([`- [2] AXButton "${name}" bounds=[100,100,30,30]`, `- AXStaticText "${text} ${i}"`, `- AXStaticText "${clock}"`]);
    for (const withEarlier of [true, false]) {
      const { book } = mk({ enforce: true });
      for (let i = 1; i < 8; i += 1) {
        const far = farOf({ earlier: withEarlier ? at(i, "14:09") : null, before: at(i), after: at(i + 1, "14:11") });
        assert.equal(far, withEarlier ? true : "numbers");
        const out = await go(book, move(name, {}, at(i)), outcome({ near: false, windows: false, picture: false, far }));
        assert.deepEqual([out.ran, out.misses, out.change], [true, 0, false]);
      }
    }
  }
});

test("what was already moving by itself is no evidence: a clock, a live feed", async () => {
  const feed = (n) => page([`- AXStaticText "弹幕${"甲乙丙丁戊己庚"[n]}"`], `14:${10 + n}`);
  const far = farOf({ earlier: feed(0), before: feed(1), after: feed(2) });
  assert.equal(far, "moving");
  assert.equal(farOf({ before: feed(1), after: feed(1) }), false);
  assert.equal(farOf({ before: feed(1), after: null }), null);
  const row = page().rows.find((r) => r.name === "加入");
  assert.equal(farOf({ before: { rows: [row] }, after: { rows: [{ ...row, name: "已加入" }] }, row }), false, "the control itself is near, not far");
  const { book } = mk();
  // 直播一直在变，也不能当成迟到的效果
  for (let i = 1; i < 4; i += 1) {
    const b = await book.begin(move("加入", {}, feed(i)));
    assert.equal(book.end(b.id, { ...outcome({ near: false, windows: false, picture: false, far }), view: viewOf(feed(i + 1)) }).misses, i);
  }
});

test("game arrow keys: each key is its own place; walls on two sides do not push for another way, one wall over and over does", async () => {
  const none = outcome({ windows: false, scene: false });
  assert.equal(none.result, "none");
  assert.equal(outcome({ windows: false, scene: true }).result, "yes");
  for (const answer of ["same", "other", null]) {
    const { ask, seen } = saysOf({ same_try: answer });
    const { book } = mk({ ask, enforce: true });
    const out = await run(book, [["left", none], ["up", none], ["right", YES], ["down", YES], ["left", YES], ["up", none], ["right", YES]].map(([press, r]) => [move("", { press }), r]));
    assert.ok(out.every((o) => o.ran && !o.change && !o.stop));
    assert.equal(seen.length, 0);
  }
  const { book } = mk({ enforce: true });
  await run(book, [[move("", { press: "left" }), none], [move("", { press: "left" }), none]]);
  assert.equal((await go(book, move("", { press: "left" }), none)).ran, false);
  assert.equal((await go(book, move("", { press: "shift+left" }), YES)).ran, true);
});

test("slow software: only acting and reading count as time — not thinking, not a written wait; a late effect is not a miss", async () => {
  const slow = async (opts, acting, ways) => {
    const { c, book } = mk({ enforce: true });
    const codes = [];
    for (const way of ways) {
      const b = await book.begin(move("加入", { way, ...opts }));
      if (!b.ok) { codes.push(b.code); continue; }
      c.t += acting;
      codes.push(book.end(b.id, { ...NONE, waited: opts.waited }).code);
      c.t += 60_000;
    }
    return codes;
  };
  assert.deepEqual(await slow({}, 1000, ["control", "mouse"]), ["no_effect", "change_way:no_effect"], "a minute of thinking in between");
  assert.deepEqual(await slow({ waited: 20_000 }, 21_000, ["control", "mouse"]), ["no_effect", "change_way:no_effect"]);
  assert.deepEqual(await slow({}, TOO_LONG_MS, ["control", "mouse"]), ["change_time:no_effect", "stop_time:no_effect"], "one kind only: change; two kinds: stop");
  assert.deepEqual(await slow({ usualMs: 10_000 }, TOO_LONG_MS, ["control", "mouse"]), ["no_effect", "change_way:no_effect"], "this app is always slow");
  // 平时一步多久，从做成的那些里估，换了一句话也记得
  const { c, book } = mk({ enforce: true });
  book.turn("m1");
  for (let i = 0; i < 3; i += 1) { const b = await book.begin(move("设置", { app: "x" })); c.t += 10_000; book.end(b.id, YES); }
  book.turn("m2");
  const b = await book.begin(move("加入", { app: "x" })); c.t += TOO_LONG_MS;
  assert.equal(book.end(b.id, NONE).code, "no_effect");
  // 迟到的效果
  const late = mk().book;
  const one = await late.begin(move("加入"));
  late.end(one.id, { ...NONE, view: viewOf(page()) });
  const after = page(['- AXStaticText "导出完成"']);
  assert.equal((await go(late, move("加入", {}, after), NONE)).misses, 1);
  // 中间去看过别处的，界面变了不算它的
  const other = mk().book;
  const two = await other.begin(move("加入"));
  other.end(two.id, { ...NONE, view: viewOf(page()) });
  await other.begin(move("设置", { look: true }));
  assert.equal((await go(other, move("加入", {}, after), NONE)).misses, 2);
});

test("one instruction that tried several kinds itself is one miss", async () => {
  const { book } = mk({ enforce: true });
  const first = await go(book, move("加入"), { ...NONE, ways: ["control", "background", "mouse"] });
  assert.equal(first.misses, 1);
  const second = await go(book, move("加入"), NONE);
  assert.match(second.say, /没试过的：键盘、菜单、看着画面点）/);
  assert.equal((await go(book, move("加入", { way: "mouse" }), NONE)).ran, false);
});

test("what cannot be taken back: one 「不知道」 refuses the next one even with reminders only; looking is always let through", async () => {
  for (const enforce of [false, true]) for (const answer of ["same", null]) {
    const { book } = mk({ enforce, ask: saysOf({ same_try: answer }).ask });
    const send = move("发送", { final: true });
    const first = await go(book, send, UNKNOWN);
    assert.deepEqual([first.stop, first.code], [true, "stop_final:no_shot"]);
    assert.match(first.say, /不要再做一遍/);
    for (const a of [send, { ...send, way: "mouse" }, { ...send, look: true }, { ...send, way: "code" }, move("", { press: "return", final: true })]) assert.equal((await book.begin(a)).code, "stop_final:no_shot", a.step);
    assert.equal(book.stopped().code, "stop_final:no_shot");
    assert.equal((await book.begin(move("已发送", { look: true }))).ok, true);
    assert.equal((await go(book, move("设置"), YES)).ran, true);
    assert.deepEqual(book.pending(), [{ id: first.id, step: "click 发送" }]);
    book.end(first.id, NONE);
    assert.deepEqual(book.pending(), []);
    assert.equal((await go(book, send, YES)).ran, true, "it clearly did nothing: go on");
  }
});

test("a send that opened something unreadable: looking at that window, it closing or the page changing is not proof it was sent", async () => {
  for (const seen of ["looked", "gone"]) {
    const { book } = mk();
    await go(book, move("发送", { final: true }), outcome({ near: false, windows: true, unread: 9 }));
    book[seen](9);
    assert.equal((await book.begin(move("发送", { final: true }, page(['- AXStaticText "新的一行"'])))).ok, false, seen);
  }
});

test("a new sentence clears everything except an unclear send; only the user clearly asking to do it again lets it go, once", async () => {
  for (const [resend, ok] of [["yes", true], ["no", false], ["unsure", false], [null, false], [new Error("down"), false]]) {
    const { ask, seen } = saysOf({ resend, same_try: "same" });
    const { book } = mk({ ask });
    book.turn("m1");
    await run(book, [[move("加入"), NONE], [move("加入"), NONE], [move("发送", { final: true }), UNKNOWN]]);
    assert.equal((await book.begin(move("发送", { final: true, said: "再发一次" }))).ok, false, "not in the same sentence");
    assert.ok(seen.every((q) => q.k !== "resend"));
    book.turn("m2");
    assert.deepEqual(book.codes(), []);
    assert.equal((await go(book, move("加入"), NONE)).misses, 1);
    seen.length = 0;
    const again = await book.begin(move("发送", { final: true, said: "没发出去，再发一次" }));
    assert.equal(again.ok, ok, String(resend));
    assert.deepEqual(seen[0], { k: "resend", state: { user_said: "没发出去，再发一次", last_step: "click 发送", next_step: "click 发送" } });
    if (!ok) continue;
    book.end(again.id, UNKNOWN);
    assert.equal((await book.begin(move("发送", { final: true }))).ok, false, "once");
  }
  // 没有决策模型：「好了吗」不会让它再发一次
  const { book } = mk();
  book.turn("m1");
  await go(book, move("发送", { final: true }), UNKNOWN);
  book.turn("m2");
  assert.equal((await book.begin(move("发送", { final: true, said: "好了吗" }))).ok, false);
});

test("sent to someone else is another thing when the model says so; the same message through another button is not", async () => {
  const { book } = mk({ ask: saysOf({ same_try: "other" }).ask });
  await go(book, move("发送", { final: true, what: "甲|明天见" }), UNKNOWN);
  assert.equal((await book.begin(move("", { press: "return", final: true, what: "甲|明天见" }))).ok, false);
  assert.equal((await go(book, move("发送", { final: true, what: "乙|明天见" }), YES)).ran, true);
  assert.equal(book.pending().length, 1);
});

test("cancel: nothing was done, so nothing is counted — also for a send, and for an approved resend", async () => {
  const { book } = mk({ ask: saysOf({ resend: "yes" }).ask });
  const send = move("发送", { final: true });
  assert.equal(book.cancel((await book.begin(send)).id), true);
  assert.deepEqual(book.pending(), []);
  await go(book, move("加入"), NONE);
  book.cancel((await book.begin(move("加入"))).id);
  assert.equal((await go(book, move("加入"), NONE)).misses, 2);
  book.turn("m1");
  const first = await go(book, send, UNKNOWN);
  assert.equal(book.cancel(first.id), false, "already done");
  book.turn("m2");
  book.cancel((await book.begin(send)).id);
  assert.equal(book.pending().length, 1, "still unclear");
  // 忘了 end：按不知道算，用户说了新话也一样
  const b2 = mk().book;
  b2.turn("m1");
  await b2.begin(send);
  b2.turn("m2");
  assert.equal((await b2.begin(send)).code, "stop_final:no_result");
});

test("programs are not counted unless asked to be", async () => {
  const { ask, seen } = saysOf({ same_try: "same" });
  const { book } = mk({ ask, enforce: true });
  const out = await run(book, [1, 2, 3, 4, 5].map((i) => [{ way: "code", step: `程序 ${i}` }, UNKNOWN]));
  assert.ok(out.every((o) => o.ran && !o.stop && !o.say));
  assert.deepEqual([seen.length, book.codes().length], [0, 0]);
  assert.equal((await go(book, { way: "code", step: "程序", count: true }, NONE)).misses, 1);
});

test("outcome: no place is not the same as not read", () => {
  const still = { near: false, windows: false, picture: false };
  assert.deepEqual(outcome(still), { result: "none", cause: "no_effect" });
  for (const k of ["near", "windows", "picture", "far", "scene"]) assert.equal(outcome({ ...still, [k]: true }).result, "yes", k);
  for (const [more, cause] of [[{ near: null }, "tree_failed"], [{ far: null }, "tree_failed"], [{ windows: null }, "no_result"], [{ picture: null }, "no_shot"], [{ picture: undefined }, "no_shot"], [{ scene: null }, "no_shot"], [{ picture: "moving" }, "moving"], [{ scene: "moving" }, "moving"], [{ far: "numbers" }, "far_numbers"], [{ near: null, cause: "tree_cut" }, "tree_cut"]]) assert.deepEqual(outcome({ ...still, ...more }), { result: "unknown", cause }, JSON.stringify(more));
  assert.equal(outcome({ windows: false }).cause, "no_shot", "a key on a canvas nobody took a picture of");
  assert.equal(outcome({ windows: false, scene: false }).result, "none");
});

test("handing over: the same sentence keeps counts, questions used and the unclear send", async () => {
  const { ask, seen } = saysOf({ same_try: "same", resend: "yes" });
  const { book } = mk({ ask });
  book.turn("fast-1");
  await run(book, [[move("加入"), NONE], [move("设置"), NONE], [move("发送", { final: true }), UNKNOWN]]);
  assert.equal(book.carry("nope", "x"), false);
  assert.equal(book.carry("fast-1", "main-7"), true);
  book.turn("main-7");
  const other = createAttempts({ from: book, ask, now: () => 5e9, enforce: true });
  assert.equal((await other.begin(move("发送", { final: true }))).ok, false);
  assert.ok(seen.every((q) => q.k !== "resend"), "still the same sentence");
  assert.equal((await go(other, move("加入"), NONE)).code, "change_way:no_effect");
  const third = await go(other, move("加入", { way: "mouse" }), NONE);
  assert.equal(third.code, "stop_count:no_effect");
  assert.equal(book.stopped().code, "stop_final:no_shot", "the copy is on its own");
});

test("a user stop during a question is passed on", async () => {
  const stop = new AbortController();
  const { book } = mk({ ask: async () => { stop.abort(); throw new Error("aborted"); } });
  await go(book, move("加入"), NONE);
  await assert.rejects(book.begin(move("设置"), stop.signal), /aborted/);
});

test("codes: only fixed ones get out and all pass safe(); a run of no_effect does not push out the stops", async () => {
  for (const d of [null, ...DECISIONS]) for (const c of [null, ...CAUSES]) assert.equal(safe(codeOf(d, c)), codeOf(d, c), `${d} ${c}`);
  const out = [];
  const { book } = mk({ onCode: (x) => out.push(x), ask: saysOf({ same_try: "other" }).ask });
  const secret = "ZhangSan.xlsx";
  await run(book, [[move("加入", { goal: secret, step: secret, what: secret, app: secret }), { result: "none", cause: secret }], [move("加入", { step: secret }), { result: "none", cause: "小王" }], [move("加入"), { ...YES, goal: secret, cause: secret }]]);
  await book.miss(move("设置"), secret);
  assert.ok(out.length >= 4);
  for (const x of out) { assert.equal(safe(x), x); assert.doesNotMatch(x, /Zhang|小王/); }
  const { book: b2 } = mk();
  for (let i = 0; i < 30; i += 1) await go(b2, move("", { at: [i * 60, 300], way: "mouse" }), NONE);
  await go(b2, move("发送", { final: true }), UNKNOWN);
  assert.ok(b2.codes().includes("stop_final:no_shot"));
  assert.ok(b2.codes().length <= 20);
  const broken = createAttempts({ onCode: () => { throw new Error("log"); } });
  assert.equal((await go(broken, move("加入"), NONE)).misses, 1);
});

test("a long run keeps the unclear send", async () => {
  const { book } = mk();
  await go(book, move("发送", { final: true }), UNKNOWN);
  for (let i = 0; i < 60; i += 1) await go(book, move("", { at: [i * 60, 300], way: "mouse" }), YES);
  assert.equal((await book.begin(move("发送", { final: true }))).ok, false);
});

test("same spot, same view: by control first, then by the small area", () => {
  const t = page(['- [18] AXButton "删除" bounds=[160,260,60,30]', '- [19] AXButton "删除" bounds=[160,300,60,30]']);
  const [a, b] = t.rows.filter((r) => r.name === "删除").map((r) => spotOf(t, r, { win: WIN }));
  assert.equal(sameSpot(a, b), false, "two rows with the same name");
  assert.equal(sameSpot(a, a), true);
  assert.equal(sameSpot({ at: [70, 210] }, a), true);
  assert.equal(sameSpot({ at: [70, 260] }, a), false);
  assert.equal(sameSpot({ at: [10, 10] }, { at: [12, 11] }), true);
  assert.equal(sameSpot({ at: [10, 10] }, { at: [30, 10] }), false, "two colour cells");
  assert.equal(sameSpot(null, a), false);
  assert.equal(sameView(viewOf(page()), viewOf(page([], "15:59"))), true);
  assert.equal(sameView(viewOf(page()), viewOf(read(['- [2] AXButton "返回"', '- [3] AXStaticText "第二页"']))), false);
});
