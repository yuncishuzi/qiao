// 手机聊天里的对外动作卡（dsh-qiao-bot client.js 的 OutwardCard mui 分支，P3）：答了以后结果「已同意」/「已取消」留一会儿。
// 审批答完会从 live 里没了，卡跟着没了；heldOutward 按审批 id 先记下结果（乐观，答之前就记），PendingCards 在这个私聊里再画 1.5 秒；
// 还在 live 里的那张直接画成结果（不再出按钮）；没答成就撤掉；留完 60 秒以后下次记的时候删掉。
// Run with the runtime's Node: "$RT/node" --test scripts/bot/outward-held.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");

/** 手机上的 client（__QIAO_PHONE__），React 换成只搭树的替身，移动端组件库给个只认名字的假的（ConfirmCard 就是字符串类型）。 */
function loadPhoneClient() {
  let exported;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    Fragment: "fragment",
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useRef: (value = null) => ({ current: value }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: (make) => make(),
    useCallback: (fn) => fn,
    useContext: (context) => context?._current ?? context?._defaultValue,
    createContext: (value) => ({ _defaultValue: value, Provider: "provider" }),
    useSyncExternalStore: (_, read) => read(),
  };
  const mobile = { ConfirmCard: "ConfirmCard", ChatMessage: "ChatMessage" };
  const saved = globalThis.__QIAO_PHONE__;
  globalThis.__QIAO_PHONE__ = true;
  try {
    const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? react : name === "dsh-qiao-ui-mobile" ? mobile : {})); } } };
    new Function("window", readFileSync(CLIENT, "utf8"))(window);
  } finally {
    globalThis.__QIAO_PHONE__ = saved;
  }
  return exported;
}

const client = loadPhoneClient();
const { DICTS, createHeldOutward, HELD_OUTWARD_MS, HELD_PRUNE_MS, OutwardCard, PendingCards } = client.__test;
const fill = (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ""));
const t = (key, values) => fill(DICTS.zh[key] ?? key, values);

/** 假时钟 + 手动跑的定时器。 */
function clock() {
  let at = 0;
  const timers = [];
  return {
    now: () => at,
    schedule: (fn, ms) => timers.push({ at: at + ms, fn }),
    advance(ms) {
      at += ms;
      for (const timer of timers.splice(0).sort((a, b) => a.at - b.at)) {
        if (timer.at <= at) timer.fn();
        else timers.push(timer);
      }
    },
  };
}

const bot = { id: "b1", name: "文书" };
const approval = (id, extra = {}) => ({ id, reason: "send mail", display: { zh: "把这封邮件发给华信李总？", en: "Send it?" }, outward: { kind: "email" }, ...extra });
const envWith = (answer) => ({ team: { actions: { answerApproval: answer } } });
const noCards = { approvals: [], secrets: [], relayedQuestions: [], remote: [], learning: [], lead: [], question: null, view: null };
const card = (props) => OutwardCard({ t, owner: "b1", bot, ...props });
const confirmIn = (tree) => {
  const out = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.type === "ConfirmCard") out.push(node);
    // 只展开这几层（别的函数组件，比如头像，不跑）
    if (typeof node.type === "function") return ["Message", "ApprovalCard", "OutwardCard"].includes(node.type.name) ? walk(node.type({ ...node.props, children: node.children })) : undefined;
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return out;
};

test("同意：答之前就记下「已同意」，同一张（还在 live 里）直接画成结果、没有按钮；1.5 秒内在这个私聊里留着，到时间就不再留", async () => {
  const time = clock();
  const held = createHeldOutward(time);
  const answered = [];
  const a = approval("a1");
  const env = envWith((id, choice) => (answered.push([id, choice]), Promise.resolve()));
  const first = card({ env, approval: a, held });
  assert.equal(first.type, "ConfirmCard");
  assert.equal(first.props.title, "把这封邮件发给华信李总？");
  assert.equal(first.props.head, t("approval.subExternal", { name: "文书" }));
  assert.equal(first.props.state, undefined);
  const [cancel, agree] = first.props.actions;
  assert.equal(agree.label, "同意");
  assert.equal(cancel.cancel, true);
  const done = agree.onClick();
  // 乐观：还没等答完就记上了
  assert.equal(held.of("a1")?.state, "done");
  assert.equal(await done, "已同意");
  assert.deepEqual(answered, [["a1", "allow"]]);
  // 还在 live 里：画成结果
  const again = card({ env, approval: a, held });
  assert.equal(again.props.state, "done");
  assert.equal(again.props.result, "已同意");
  // 从 live 里没了：这个私聊的 PendingCards 还画它（1.5 秒内）
  time.advance(HELD_OUTWARD_MS - 1);
  let shown = confirmIn(PendingCards({ t, env, bot, cards: noCards, held }));
  assert.equal(shown.length, 1);
  assert.equal(shown[0].props.result, "已同意");
  // 别的私聊里没有
  assert.equal(confirmIn(PendingCards({ t, env, bot: { id: "b2", name: "小满" }, cards: noCards, held })).length, 0);
  // 到时间：不再留（PendingCards 返回 null）
  time.advance(1);
  assert.equal(PendingCards({ t, env, bot, cards: noCards, held }), null);
  // 但还在 live 里的那张仍是结果，不会又变回两颗按钮
  assert.equal(card({ env, approval: a, held }).props.state, "done");
});

test("改一下：记「已取消」，答的是 reject", async () => {
  const held = createHeldOutward(clock());
  const answered = [];
  const env = envWith((id, choice) => (answered.push(choice), Promise.resolve()));
  const [cancel] = card({ env, approval: approval("a2"), held }).props.actions;
  assert.equal(await cancel.onClick(), "已取消");
  assert.deepEqual(answered, ["reject"]);
  assert.equal(held.of("a2")?.state, "cancelled");
});

test("没答成：记下的撤掉（按钮回来、卡上出错由 ConfirmCard 画），PendingCards 不留它", async () => {
  const held = createHeldOutward(clock());
  const env = envWith(() => Promise.reject(new Error("offline")));
  const [, agree] = card({ env, approval: approval("a3"), held }).props.actions;
  await assert.rejects(agree.onClick(), /offline/);
  assert.equal(held.of("a3"), null);
  assert.equal(PendingCards({ t, env, bot, cards: noCards, held }), null);
  assert.equal(card({ env, approval: approval("a3"), held }).props.state, undefined);
});

test("别处才能答的（answerable: false）：没有按钮，下面一句去哪答", () => {
  const held = createHeldOutward(clock());
  const out = card({ env: envWith(() => Promise.resolve()), approval: approval("a4", { answerable: false }), held });
  assert.equal(out.type, "fragment");
  const [confirm, note] = out.children;
  assert.equal(confirm.props.actions, undefined);
  assert.equal(note.props.className, "qbt-confirm-note");
  assert.deepEqual(note.children, [t("approval.elsewhere")]);
});

test("留完的不一直占着：留完 60 秒以后，下一次记的时候删掉", async () => {
  const time = clock();
  const held = createHeldOutward(time);
  const env = envWith(() => Promise.resolve());
  await card({ env, approval: approval("old"), held }).props.actions[1].onClick();
  time.advance(HELD_OUTWARD_MS);
  assert.equal(held.size(), 1);
  time.advance(HELD_PRUNE_MS - 1);
  await card({ env, approval: approval("mid"), held }).props.actions[1].onClick();
  assert.ok(held.of("old"), "还没到 60 秒，不删");
  time.advance(2);
  await card({ env, approval: approval("new"), held }).props.actions[1].onClick();
  assert.equal(held.of("old"), null);
  assert.ok(held.of("mid") && held.of("new"));
});

test("宿主慢、审批还挂在 live 里：留完 60 秒以后也不删，那张还是结果、不会又出按钮；不在 live 了才删", async () => {
  const time = clock();
  const held = createHeldOutward(time);
  const env = envWith(() => Promise.resolve());
  const slow = approval("slow");
  await card({ env, approval: slow, held }).props.actions[1].onClick();
  // PendingCards 画的时候报：这个私聊里 slow 还在
  PendingCards({ t, env, bot, cards: { ...noCards, approvals: [slow] }, held });
  time.advance(HELD_OUTWARD_MS);
  time.advance(HELD_PRUNE_MS + 10);
  await card({ env, approval: approval("other"), held }).props.actions[1].onClick();
  assert.ok(held.of("slow"), "还在 live 里，不删");
  assert.equal(card({ env, approval: slow, held }).props.state, "done");
  // 宿主终于收走了
  PendingCards({ t, env, bot, cards: noCards, held });
  await card({ env, approval: approval("third"), held }).props.actions[1].onClick();
  assert.equal(held.of("slow"), null);
});
