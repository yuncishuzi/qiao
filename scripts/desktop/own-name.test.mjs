// dsh-qiao-desktop: 说到 Qiao 自己的名字（lib/own-name.js，用户 12-23：自己软件的名字自己听不出来）。
import assert from "node:assert/strict";
import { test } from "node:test";

const LIB = "../../internal/app/plugins/dsh-qiao-desktop/lib/";
const { IS_OWN, NOT_OWN, ownNamed, ownQuestion, ownSpots } = await import(`${LIB}own-name.js`);
const { createQuick, OWN_WAIT_MS } = await import(`${LIB}quick.js`);

const answer = (...a) => ({ answers: Object.fromEntries(a.map(([choice, confidence], n) => [`own${n}`, { choice, confidence }])) });

test("asked only of words read qiao; 小巧 and 乔 never", () => {
  assert.deepEqual(ownSpots("打开桥"), [2]);
  for (const t of ["打开微信", "小巧你好", "告诉乔会议取消了", ""]) assert.equal(ownQuestion(t), null, t);
  assert.match(ownQuestion("打开桥").questions.own0.instructions, /打开【桥】/);
});

test("replaced only when sure; each one by its own answer", () => {
  assert.equal(ownNamed("打开桥。", answer([IS_OWN, 0.95])), "打开Qiao。");
  assert.equal(ownNamed("打开桥。", answer([IS_OWN, 0.7])), "打开桥。");
  assert.equal(ownNamed("打开桥。", null), "打开桥。");
  assert.equal(ownNamed("用巧搜一下赵州桥", answer([IS_OWN, 0.99], [NOT_OWN, 0.99])), "用Qiao搜一下赵州桥");
});

function quick(ownGate) {
  const off = async (_u, { signal } = {}) => new Promise((_r, reject) => signal?.addEventListener("abort", () => reject(new Error("off"))));
  return createQuick({ api: "http://x/quick/agent", token: "t", dsh: { connect: off }, hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {}, fetchImpl: off, ownGate });
}

test("in the box: one question for the same words (other end marks), nothing asked without such a word, an error or no answer leaves the words", async () => {
  const asked = [];
  const box = quick(async (t) => { asked.push(t); return t.replace("桥", "Qiao"); });
  const bad = quick(async () => { throw new Error("no"); });
  const slow = quick(() => new Promise(() => {}));
  try {
    assert.equal(await box.ownName("打开桥"), "打开Qiao");
    assert.equal(await box.ownName("打开桥。"), "打开Qiao。");
    assert.equal(await box.ownName("打开微信"), "打开微信");
    assert.deepEqual(asked, ["打开桥"]);
    assert.equal(await bad.ownName("打开桥"), "打开桥");
    const t0 = Date.now();
    assert.equal(await slow.ownName("打开桥"), "打开桥");
    assert.ok(Date.now() - t0 < OWN_WAIT_MS + 400);
  } finally {
    for (const b of [box, bad, slow]) b.stop();
  }
});
