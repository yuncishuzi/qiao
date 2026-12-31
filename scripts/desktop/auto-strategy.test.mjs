import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDesktopTool, descriptionFor } from "../../internal/app/plugins/dsh-qiao-desktop/index.js";
import { createStrategyStore } from "../../internal/app/plugins/dsh-qiao-desktop/lib/auto-strategy.js";
import { compilePlan, simulate } from "../../internal/app/plugins/dsh-qiao-desktop/lib/selection-plan.js";

const goal = "勾选列表里的所有项目";
const plan = { size: 1, effect: "check", order: ["first"], aliases: [], layout: null };
async function run(store, opts = {}) {
  let snapshot = 0, writes = 0, decisions = 0, fast = 0;
  const picked = new Set([1]), hits = [];
  const win = { windowId: "1", title: "个人清单", isOnScreen: true, bounds: { x: 0, y: 0, width: 500, height: 500 } };
  const driver = { call: async (method, params) => {
    if (method === "getApp") return { appHandle: "app", name: "列表", running: true };
    if (method === "listWindows") return [win];
    if (method === "activate" || method === "show") return { dispatched: true, windowId: "1" };
    if (method === "getState") {
      snapshot++;
      const rows = Array.from({ length: 8 }, (_, i) =>
        '    - [' + (snapshot * 10 + i) + '] AXCheckBox "条目' + i + '" value="' + Number(picked.has(i)) + '"');
      if (picked.size === 8 && !opts.unconfirmed) rows.push('  - AXStaticText "全部完成"');
      return { appHandle: "app", windowId: "1", focusedWindowId: "1", snapshotId: String(snapshot), windows: [win],
        tree: ['- AXWindow "个人清单"', '  - AXGroup "列表"', ...rows].join("\n") };
    }
    if (method === "click" || method === "invoke") {
      const i = Number(params.elementId) - snapshot * 10;
      hits.push(i);
      if (!opts.frozen) picked.add(i);
      return { dispatched: true };
    }
    throw Error(method);
  }};
  const messages = [];
  const tool = createDesktopTool({ sayFor:()=>text=>messages.push(text), driverFor: () => driver, askedFor: () => goal, turnFor: () => 1, strategyStore: store,
    incognitoFor: () => !!opts.private, decide: async () => {
      decisions++;
      if (opts.decideThrows) throw Error("timeout");
      return { answers: { action: { choice: opts.choice ?? "check", confidence: opts.confidence ?? 1 } } };
    }, planFor: () => ({ sees: () => false, ...(opts.lines ? { async *lines() { fast++; yield* opts.lines; } } : {}), text: async (_, input, signal, settings) => {
      writes++;
      assert.equal(settings.isolated, true);
      if (opts.changed) win.title = "其他列表";
      if (opts.nullPlan) return "null";
      return JSON.stringify(opts.invalid || (opts.retry && writes === 1) ? { ...plan, command: "click #5" } : plan);
    } }) });
  const out = await tool.execute({ op: "task", app: "列表", goal, seconds: 20, until: "全部完成" }, { agent: { session: { id: "test" } } });
  return { out, hits, writes, decisions, messages, fast };
}

test("foreground task repairs an invalid draft, verifies each checkbox, saves privately and reuses after restart", async t => {
  const dir = await mkdtemp(join(tmpdir(), "qiao-rules-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "rules.json");
  for (const expected of [2, 0]) {
    const { out, hits, writes, decisions, messages } = await run(createStrategyStore(file), { retry: true });
    assert.equal(out.ok, true, out.text);
    assert.equal(out.stats.confirmed, true);
    assert.deepEqual(hits, [0,2,3,4,5,6,7]);
    assert.deepEqual(messages.filter(t=>["先试一下","准备好了"].includes(t)),["先试一下","准备好了"]);
    assert.equal(writes, expected);
    assert.equal(decisions, 1);
  }
  assert.doesNotMatch(await readFile(file, "utf8"), /个人清单|条目|勾选|click/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});

test("no learning on stale windows, rejected drafts, no progress, uncertain intent or missing confirmation", async () => {
  let saves = 0, reads = 0;
  const store = { async put() { saves++; }, async get() { reads++; } };
  for (const [options, count] of [[{changed:true},0],[{invalid:true},0],[{frozen:true},1],[{confidence:.5},0],[{unconfirmed:true},7]]) {
    // 不启用策略的（意图没把握、规则写不出）交回快模型；这里快模型直接说做不到。
    const { out, hits } = await run(store, { ...options, lines: ["fail 不做"] });
    assert.equal(hits.length, count, out.text);
    assert.equal(out.ok, false);
  }
  const before = reads;
  assert.equal((await run(store, {private:true})).out.ok, true);
  assert.equal(reads, before);
  assert.equal(saves, 0);
});

test("relative dependencies must agree with every visible status and yield a complete path", () => {
  const names = ["A","B","C"];
  const set = { labels: new Map(names.map((n,i) => [n,i])), items: [0,1,2,2].map((group,i) =>
    ({ group, box: [i%2*100,Math.floor(i/2)*50,50,50], available: i < 2, selected:false })) };
  const raw = { size:2, effect:"remove", order:["unlock"], aliases:[[0,1]],
    layout:{overlap:[.5,.5],offset:[0,0],requires:[[[-.1,.1,-1.1,-.9,0,0]]]} };
  const p = compilePlan(raw, names);
  assert.deepEqual(simulate(set,p),[0,1,2,3]);
  assert.equal(compilePlan({...raw, command:"click #4"}, names),null);
  assert.equal(compilePlan({...raw, aliases:[[0,3]]}, names),null);
  assert.equal(simulate(set,p,{budgetMs:0}),null);
  set.items[2].available = true;
  assert.equal(simulate(set,p),null);
  assert.doesNotMatch(descriptionFor(), /解法/);
});

test("a cached grouping must match the new request and each selected state before the next click", async () => {
  const { automaticStrategy } = await import("../../internal/app/plugins/dsh-qiao-desktop/lib/auto-strategy.js");
  const { parseTree } = await import("../../internal/app/plugins/dsh-qiao-desktop/lib/tree.js");
  const { scopeOf } = await import("../../internal/app/plugins/dsh-qiao-desktop/lib/routine.js");
  const state = { app: "a", windowId: "1" }, request = "按相同名称分组练习直到完成";
  const tree = { ...parseTree(['- AXGroup "练习"', ...Array.from({length:6}, (_,i) =>
    '  - ['+(10+i)+'] AXCheckBox "名称'+(i%3)+'，可点" value="0" bounds=['+(50*i)+',0,50,50]')].join("\n")),
    windows:[{windowId:"1",title:"练习"}] };
  const cached = {...plan, effect:"remove", size:2};
  let match = "other", writes = 0;
  const auto = automaticStrategy({ planner:{text:async()=>{ writes++; return "null"; }},
    decide:async()=>({answers:{action:{choice:"remove",confidence:1},match:{choice:match,confidence:1}}}),
    asked:request,goal:request,turn:1,privateMode:()=>false,store:{get:async()=>cached} });
  assert.equal(await auto.prepare(tree,state), null);
  match = "yes";
  const policy = await auto.prepare(tree,state);
  assert.equal(writes,1);
  const step = async () => (await policy.run({},undefined,{tree,scope:scopeOf(tree,state,1)})).stdout;
  assert.equal(await step(),"click #10");
  tree.rows[1].value = "1";
  tree.rows[4].id = "300";
  assert.equal(await step(),"click #300");
  assert.match(await step(),/^fail/);
});

// 12-19 复审：普通窗口里一组勾选框，决策没把握、答 other、超时，或规则写不出（null），都不该让任务失败，交给快模型照常做。
test("a plain checkbox window: an unsure or declined strategy hands the task back to the fast model", async () => {
  const lines = [0, 2, 3, 4, 5, 6, 7].map(i => "click 条目" + i).concat(["expect 全部完成", "done"]);
  for (const options of [{ choice: "other", confidence: .6 }, { choice: "other", confidence: 1 }, { confidence: .5 }, { decideThrows: true }, { nullPlan: true }]) {
    const { out, hits, fast } = await run(undefined, { ...options, lines });
    assert.equal(out.ok, true, JSON.stringify(options) + " " + out.text);
    assert.doesNotMatch(out.text, /无法验证选择策略/);
    assert.equal(fast, 1);
    assert.deepEqual(hits, [0, 2, 3, 4, 5, 6, 7]);
  }
});
