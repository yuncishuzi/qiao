// dsh-qiao-desktop: 每一步的宿主核对结论（lib/steps.js），Auto 按它决定第一步等不等判断、下一步降不降思考档。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/steps.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const { createStepBoard, stepBoard, userSpliced, verifiedResult } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-desktop/lib/steps.js"));

const desktopOut = (lines, { ok = true, verified = true } = {}) => ({ value: { ok, text: lines.join("\n"), lines, stats: verified ? { verified: { did: ["click 确定"], app: "x" } } : {} } });

test("verifiedResult: only a host-checked desktop result with no ✗ / ⚠ lines counts", () => {
  assert.equal(verifiedResult(desktopOut(["✓ fill 名称 = 北京", "全部做完，已核对。"])), true);
  assert.equal(verifiedResult(desktopOut(["✔ 做成了：界面上出现了「已保存」。直接回复用户。"])), true);
  // 宿主没写做成（observe、没核对的）
  assert.equal(verifiedResult(desktopOut(["✓ find 确定"], { verified: false })), false);
  // act 有一行没成、按 goal 接着做成了：前面的 ✗ 还在
  assert.equal(verifiedResult(desktopOut(["✓ fill 名称 = 王芳", "✗ find 提交：没找到", "✔ 做成了"])), false);
  assert.equal(verifiedResult(desktopOut(["✓ type 你好", "⚠ 打的字没出现在界面上", "全部做完。"])), false);
  assert.equal(verifiedResult(desktopOut(["全部做完。"], { ok: false })), false);
  assert.equal(verifiedResult({ isError: true, value: desktopOut(["全部做完。"]).value }), false);
  assert.equal(verifiedResult(undefined), false);
});

test("a step counts as checked only when every call in it was a checked desktop result", () => {
  const b = createStepBoard();
  b.call("s"); b.result("s", { desktop: true, verified: true }); b.stepEnd("s");
  assert.equal(b.lastVerified("s"), true);
  // 有一行 ✗（verified false）
  b.call("s"); b.result("s", { desktop: true, verified: false }); b.stepEnd("s");
  assert.equal(b.lastVerified("s"), false);
  // 同一步里还调了别的工具
  b.call("s"); b.call("s"); b.result("s", { desktop: true, verified: true }); b.result("s", {}); b.stepEnd("s");
  assert.equal(b.lastVerified("s"), false);
  // 一个调用没走到结果（数对不上）
  b.call("s"); b.call("s"); b.result("s", { desktop: true, verified: true }); b.stepEnd("s");
  assert.equal(b.lastVerified("s"), false);
  // 被别的插件先拦下（desktop 没数到这次调用，只看到出错的结果）
  b.call("s"); b.result("s", { desktop: true, verified: true }); b.result("s", {}); b.stepEnd("s");
  assert.equal(b.lastVerified("s"), false);
  // 没调工具的一步
  b.stepEnd("s");
  assert.equal(b.lastVerified("s"), false);
});

test("a new user message and the end of a turn clear the step verdict", () => {
  const b = createStepBoard();
  b.call("s"); b.result("s", { desktop: true, verified: true }); b.stepEnd("s");
  assert.equal(b.lastVerified("s"), true);
  b.said("s");
  assert.equal(b.lastVerified("s"), false);
  b.call("s"); b.result("s", { desktop: true, verified: true }); b.stepEnd("s");
  b.turnEnd("s");
  assert.equal(b.lastVerified("s"), false);
  // 用户的话排进来（下一轮的、这一轮插进来的）才算新消息
  assert.equal(userSpliced({ type: "agent/inbox/spliced", data: { target: "next-step", inserted: [{ source: { kind: "user" } }] } }), true);
  assert.equal(userSpliced({ type: "agent/inbox/spliced", data: { target: "next-step", inserted: [{ source: { kind: "runtime-context" } }] } }), false);
  assert.equal(userSpliced({ type: "user/message", data: { source: { kind: "user" } } }), false);
});

test("a computer-use turn: from the quick box, or desktop was called in the previous turn (recomputed each turn)", () => {
  const b = createStepBoard();
  assert.equal(b.cuaTurn("s"), false);
  b.quick("s", true);
  assert.equal(b.cuaTurn("s"), true);
  b.quick("s", false);
  assert.equal(b.cuaTurn("s"), false);
  // 这一轮调过 desktop（不管做没做成）：这一轮和下一轮算
  b.turnStart("s");
  b.call("s"); b.result("s", { desktop: true, verified: false }); b.stepEnd("s");
  assert.equal(b.cuaTurn("s"), true);
  b.turnEnd("s");
  assert.equal(b.cuaTurn("s"), true, "上一轮调过 desktop");
  // 下一轮是纯聊天：再下一轮就不算了（不永久保留）
  b.turnStart("s"); b.call("s"); b.result("s", {}); b.stepEnd("s"); b.turnEnd("s");
  assert.equal(b.cuaTurn("s"), false);
  // 别的工具不算
  b.call("t"); b.result("t", {}); b.stepEnd("t");
  assert.equal(b.cuaTurn("t"), false);
  assert.equal(b.cuaTurn(undefined), false);
});

test("the quick-box mark is cleared at turn end; one queued while a turn runs applies to the next turn", () => {
  const b = createStepBoard();
  b.quick("s", true);
  b.turnStart("s");
  assert.equal(b.cuaTurn("s"), true);
  b.turnEnd("s");
  // 没有新用户消息的下一轮（后台任务做完、监听叫醒）不沿用
  b.turnStart("s");
  assert.equal(b.cuaTurn("s"), false);
  // 这一轮还在跑，快捷输入框又来一句：这一轮不变，下一轮开始才算
  b.quick("s", true);
  assert.equal(b.cuaTurn("s"), false);
  b.turnEnd("s");
  b.turnStart("s");
  assert.equal(b.cuaTurn("s"), true);
  b.turnEnd("s");
  // 一轮还在跑时排进来的是在 Qiao 里打的字：下一轮不算
  b.quick("s", true); b.turnStart("s"); b.quick("s", false); b.turnEnd("s"); b.turnStart("s");
  assert.equal(b.cuaTurn("s"), false);
});

test("stepBoard is one per process, on the shared symbol Auto reads", () => {
  const g = {};
  const one = stepBoard(g);
  assert.equal(stepBoard(g), one);
  assert.equal(g[Symbol.for("qiao.cua.steps")], one);
});
