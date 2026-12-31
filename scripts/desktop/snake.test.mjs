import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
// 贪吃蛇解法包（连续画面喂法）和宿主的实时盘面（lib/live.js）连在一起测：包的 step 在本进程里跑，或真装、真起常驻进程。
import { step as snake, choose as step, steer, calibration } from "./solver-packs/snake/main.mjs";
import { createDesktopTool } from "../../internal/app/plugins/dsh-qiao-desktop/index.js";
import { createSolverStore, checkLive } from "../../internal/app/plugins/dsh-qiao-desktop/lib/solvers.js";
import { createResident } from "../../internal/app/plugins/dsh-qiao-desktop/lib/resident.js";
import { playLive } from "../../internal/app/plugins/dsh-qiao-desktop/lib/live.js";
import { EDGE_MEMORY_MS, rememberEdges, rememberedEdges } from "../../internal/app/plugins/dsh-qiao-desktop/lib/grid-boundary.js";

const STREAM = checkLive(JSON.parse(await fs.readFile(new URL("./solver-packs/snake/solver.json", import.meta.url), "utf8")).match.live);
const spec = "20 30 200 120 3 5 101010 00ff00 ff0000 ffffff";
/** 头身同色、画面里却有头色：包认不出链，一直 wait（看宿主和包怎么判断卡住）。 */
const headless = "20 30 200 120 3 5 101010 00ff00 ff0000 -";
const CFG = { rect: [0, 0, 200, 120], rows: 3, cols: 5, classes: [{ k: ".", rgb: [16, 16, 16] }, { k: "S", rgb: [0, 255, 0] }, { k: "F", rgb: [255, 0, 0] }, { k: "H", rgb: [255, 255, 255] }] };
/** 设置照 CFG 回，每帧按 answer 回：只看宿主怎么处理回话。 */
const scripted = (answer) => ({ liveSpec: STREAM, run: async (m, signal) => ({ ok: true, stdout: m.live === "setup" ? "start " + JSON.stringify(CFG) : m.live === "frame" ? await answer(m, signal) : "done 结束" }) });
const packed = () => ({ liveSpec: STREAM, run: async (m) => ({ ok: true, stdout: snake(m) }) });

test("calibration: alternate backgrounds, walls, bad sizes and ambiguous colors", () => {
  assert.equal(calibration(3, 5, "101010,202020 00ff00 ff0000 ffffff 777777").classes.length, 6);
  assert.equal(calibration(3, 5, "ff0000 00ff00 ff0000 ffffff"), null);
  assert.equal(calibration(3, 80, "101010 00ff00 ff0000"), null);
  assert.equal(calibration(3, 5, ""), null);
});

test("same-color head needs motion, duplicate and uncertain frames do not turn twice", () => {
  const play = (round, body) => step({ round, grid: ["...F.",body,"....."] });
  assert.equal(play(1,"SSS.."), "wait");
  assert.equal(play(2,".SSS."), "key up");
  assert.equal(play(3,".SSS."), "wait");
  assert.equal(play(4,"..SS?"), "wait");
});

test("avoid food in a cul-de-sac and never reverse into a two-cell tail", () => {
  assert.notEqual(steer(["##F##","..H..","..S..","..S.."], [7,12,17]).key, "up");
  assert.equal(steer(["SH#","###"],[1,0]), undefined);
});

test("simulate games from visible cells, including growth and turns", t => {
  const width = 16;
  const delta = { right: 1, left: -1, up: -width, down: width };
  for (let seed = 1; seed <= 5; seed++) {
    let rand = seed, food = null, dir = 1;
    const snake = [83,82,81];
    for (let round = 1; round <= 400 && snake.length < 33; round++) {
      while (food == null || snake.includes(food)) {
        rand = (1664525 * rand + 1013904223) >>> 0;
        food = rand >>> 24;
      }
      const cells = Array(256).fill(".");
      for (const p of snake) cells[p] = "S";
      cells[snake[0]] = "H";
      cells[food] = "F";
      const grid = cells.join("").match(/.{16}/g);
      const line = step({ round, grid, hasHead: true });
      if (line.startsWith("key ")) {
        const next = delta[line.slice(4)];
        assert.notEqual(next, -dir);
        dir = next;
      }
      const head = snake[0] + dir;
      assert.ok(head >= 0 && head < 256 && Math.abs(head % width - snake[0] % width) <= 1, "wall at " + round);
      if (head !== food) snake.pop();
      assert.ok(!snake.includes(head), "self at " + round);
      snake.unshift(head);
    }
    t.diagnostic("seed " + seed + " ate " + (snake.length - 3));
    assert.ok(snake.length >= 23);
  }
});

test("installed solver through desktop task: Retina, actual resident, focus loss", async t => {
  const home = await fs.mkdtemp(join(tmpdir(),"qiao-snake-"));
  const residents = [];
  t.after(async () => {
    for (const r of residents) r.close();
    await fs.rm(home, { recursive: true, force: true });
  });
  execFileSync(process.execPath, [join(import.meta.dirname,"solver-packs/install.mjs"), home, "snake"]);
  const solvers = createSolverStore({ dir: join(home,"solvers"), fs });
  assert.equal((await solvers.load()).length, 1);
  assert.deepEqual(solvers.matching({ seen:true, grid:[[2]] }), []);
  let focus = "1", lose = false;
  const keys = [];
  const call = async (method, p) => {
    if (method === "getApp") return { appHandle:"app", name:"Snake", running:true };
    if (method === "activate") return { dispatched:true, foregroundChanged:false };
    if (method === "getState") return { appHandle:"app", focusedWindowId:focus, snapshotId:"s",
      tree:'- AXWindow "Snake"', windows:[{ windowId:"1", title:"Snake", bounds:{ x:0,y:0,width:400,height:400 } }] };
    if (method === "pressKey") { keys.push(p.key); return { dispatched:true }; }
    throw Error(method);
  };
  const tool = createDesktopTool({
    driverFor: () => ({ call, shell: () => assert.fail("shell") }),
    solvers, residentFor: sol => {
      const resident = createResident(sol);
      residents.push(resident);
      return resident;
    },
    region: async (id, {rect}) => ({ ok:true, rect, scale:2 }),
    watchLive: async (id, req, feed) => {
      assert.deepEqual(req.grid.b,[0,0,400,240]);
      if (lose) focus = "2";
      feed({ t:50000, scale:2, grid:{ rows:["..F..","SSH..","....."] } });
      await sleep(70);
      feed({ t:50100, grid:{ rows:["..H.F","SSS..","....."] } });
      await sleep(70);
      return { ok:true, done:"seconds" };
    },
  });
  const args = { op:"task", goal:"玩贪吃蛇", app:"Snake", policy:"solver snake", board:spec, seconds:2 };
  const out = await tool.execute(args, {agent:{}});
  assert.match(out.text,/操作 2 次/);
  assert.deepEqual(keys,["up","right"]);
  lose = true;
  const stopped = await tool.execute(args, {agent:{}});
  assert.match(stopped.text,/焦点窗口变了/);
  assert.equal(keys.length,2);
});

function replay(live, answer, signal, board = spec, policy = scripted(answer)) {
  const keys = [];
  const result = playLive({
    args: { board }, state: { app: "game" }, stats: {}, signal,
    read: async () => ({ focusedWindowId: "1", windows: [{ windowId: "1", bounds: { width: 400, height: 400 } }] }),
    front: async () => true,
    region: async (_, { rect }) => ({ ok: true, rect, scale: 1 }),
    call: async (_, { key }) => keys.push(key),
    policy,
    live: async (_, req, feed) => {
      await live((t, rows) => feed({ t, grid: { rows } }));
      return { ok: true, done: "seconds" };
    },
  });
  return { keys, result };
}

const first = ["..F..", "SSH..", "....."];
const second = ["..H.F", "SSS..", "....."];
test("discard obsolete directions when the board advances and send only the latest turn", async () => {
  const { keys, result } = replay(async feed => {
    feed(0, first);
    feed(120, second);
    feed(153, second);
    await sleep(5);
  }, ({ round }) => round === 1 ? "key up" : "key right");
  assert.equal((await result).ok, true);
  assert.deepEqual(keys, ["right"]);
});

test("stop on frozen board, reject extra commands, cancel in-flight turn", async () => {
  const frozen = replay(async feed => {
    feed(19000, first);
    await sleep(2);
    feed(21100, first);
    await sleep(5);
  }, null, undefined, headless, packed());
  assert.match((await frozen.result).text, /连续两秒/);
  const bad = replay(async feed => {
    feed(0, first);
    await sleep(5);
  }, () => "key up\nkey return");
  assert.match((await bad.result).text, /无效指令/);
  assert.deepEqual(bad.keys, []);
  const control = new AbortController();
  const aborted = replay(async feed => {
    feed(0, first);
    control.abort();
  }, () => "key up", control.signal);
  await assert.rejects(aborted.result, { name: "AbortError" });
  assert.deepEqual(aborted.keys, []);
});

test("an active strategy distinguishes missing calibration, stationary controls and motion without a direction", async () => {
  for (const [a,b,reason] of [[first,first,/位置未变化/],[first,second,/位置有变化/],[first.map(()=>"....."),first,/行列和配色/]]) {
    const {result,keys} = replay(async feed => {
      for (const [t,rows] of [[0,a],[200,b],[2100,b]]) { feed(t,rows); await sleep(2); }
    }, null, undefined, headless, packed());
    const out = await result;
    assert.match(out.text,/操作策略已启动/);
    assert.match(out.text,reason);
    assert.deepEqual(keys,[]);
  }
});

test("a stationary same-color segment gets one safe initial direction, then the regular tracker takes over", async () => {
  for (const [row, expected] of [["..SSS..",["up"]],["..SS?..",[]],["..S.S..",[]]]) {
    const keys = [];
    const rows = ["F......",".......",row,".......","......."];
    await playLive({
      args:{board:"0 0 140 100 5 7 101010 00ff00 ff0000 -"}, state:{app:"a"},stats:{},
      read:async()=>({focusedWindowId:"w",windows:[{windowId:"w",bounds:{width:140,height:100}}]}),
      region:async (_, {rect})=>({ok:true,rect,scale:1}),front:async()=>true,
      call:async (_,p)=>keys.push(p.key),
      policy:packed(),
      live:async (_,req,feed)=>{
        for (const t of [9000,9700,9900,10500]) { feed({t,grid:{rows}}); await sleep(3); }
        return {ok:true};
      },
    });
    assert.deepEqual(keys,expected);
  }
});

test("a frame arriving during focus validation gets a new decision and a single fresh check",async()=>{
  for(const mode of ["fast","slow","focus","dialog"]) {
    let feed,checks=0;
    const keys=[],telemetry=[];
    const tree={focusedWindowId:"w",windows:[{windowId:"w",title:"demo",bounds:{width:400,height:400}}]};
    const out=await playLive({args:{board:spec},state:{app:"test"},stats:{},initialTree:tree,
      front:async()=>true,region:async(_,{rect})=>({ok:true,rect,scale:1}),
      read:async()=>{
        if(++checks===1)feed({t:33,grid:{rows:second}});
        if(mode==="focus")return {...tree,focusedWindowId:"x"};
        if(mode==="dialog")return {...tree,rows:[{role:"AXDialog"}]};
        return tree;
      },
      timing:m=>telemetry.push(m),call:async(_,{key})=>keys.push(key),
      policy:scripted(async b=>{
        if(mode==="slow"&&b.round===2)await sleep(15);
        return b.round===1?"key up":"key right";
      }),
      live:async(_,req,onFrame,signal)=>{
        feed=onFrame;
        feed({t:0,grid:{rows:first}});
        for(let i=0;i<100&&!signal.aborted&&!keys.length;i++)await sleep(1);
        return {ok:true};
      }});
    const safe=mode==="fast"||mode==="slow";
    assert.equal(out.ok,safe,out.text);
    assert.deepEqual(keys,safe?["right"]:[]);
    assert.equal(checks,mode==="slow"?2:1);
    if(safe)assert.equal(telemetry.some(m=>m.includes('"reused":true')),mode==="fast");
  }
});

test("a frame arriving during the pre-press check with the same board keeps the decision; a changed one still voids it; safety checks still apply",async()=>{
  for(const [mode,arrivals,want,ok] of [["same",[first],["up"],true],["same then moved",[first,second],["right"],true],["same but focus lost",[first],[],false],["same but dialog",[first],[],false]]) {
    let feed,checks=0;
    const keys=[],sent=[];
    const tree={focusedWindowId:"w",windows:[{windowId:"w",title:"demo",bounds:{width:400,height:400}}]};
    const out=await playLive({args:{board:spec},state:{app:"test"},stats:{},initialTree:tree,
      front:async()=>true,region:async(_,{rect})=>({ok:true,rect,scale:1}),
      read:async()=>{
        if(++checks===1) arrivals.forEach((rows,i)=>feed({t:33*(i+1),grid:{rows}}));
        if(mode.includes("focus"))return {...tree,focusedWindowId:"x"};
        if(mode.includes("dialog"))return {...tree,rows:[{role:"AXDialog"}]};
        return tree;
      },
      timing:()=>{},call:async(_,{key})=>keys.push(key),
      policy:scripted(async b=>{
        if(b.sent)sent.push(b.sent);
        assert.ok(Number.isFinite(b.clock.lagMs)); // stream 也一上来就有截帧到发键的估计
        if(b.round===1)return "key up";
        return b.rows.join()===second.join()?"key right":"wait";
      }),
      live:async(_,req,onFrame,signal)=>{
        feed=onFrame;
        feed({t:0,grid:{rows:first}});
        for(let i=0;i<30&&!signal.aborted;i++)await sleep(1);
        return {ok:true};
      }});
    assert.equal(out.ok,ok,mode+": "+out.text);
    assert.deepEqual(keys,want,mode);
    if(mode==="same") assert.deepEqual(sent.map(s=>[s.key,s.ok]),[["up",true]]);
    if(mode==="same then moved") assert.deepEqual(sent.map(s=>[s.key,s.ok]),[["up",false]]);
  }
});

test("an early-landing turn into the body waits a cell only when going on one more cell still leaves a way out",()=>{
  // 往上走、提前 1 步：要在上面那格往右转；早一步生效会转进右边折回来的身子。
  // 再直走一格就进了左上角的死角（右边、右上是墙）：这时照转，不等。
  const corner=[".#....",".#....","...F..","HSSSS.","SS....","......"];
  assert.equal(step({round:1,grid:corner,hasHead:true,lead:1}),"key right");
  // 角上开着（从那格还能往右转）：这一帧先直走，下一格再转
  const open=["......","......","...F..","HSSSS.","SS....","......"];
  assert.equal(step({round:1,grid:open,hasHead:true,lead:1}),"straight");
});

test("edge wrap switch: seen earlier in the session it still counts after the settings panel closes; the switch going away is no change, flipping it is", async () => {
  const sw = (value) => ({ role: "AXCheckBox", subrole: "AXSwitch", name: "穿墙", value });
  const win = { focusedWindowId: "w", windows: [{ windowId: "w", title: "demo", bounds: { width: 400, height: 400 } }] };
  const run = async (state, initialTree, later) => {
    const keys = [], setups = [];
    const out = await playLive({
      args: { board: spec }, state, stats: {}, initialTree,
      read: async () => later, front: async () => true, region: async (_, { rect }) => ({ ok: true, rect, scale: 1 }),
      call: async (_, { key }) => keys.push(key),
      policy: { liveSpec: STREAM, run: async (m) => {
        if (m.live === "setup") setups.push(m.wrap);
        return { ok: true, stdout: m.live === "setup" ? "start " + JSON.stringify(CFG) : m.live === "frame" ? (m.round === 1 ? "key up" : "wait") : "done 结束" };
      } },
      live: async (_, req, feed) => { feed({ t: 0, grid: { rows: first } }); await sleep(5); return { ok: true, done: "seconds" }; },
    });
    return { out, keys, setups };
  };
  // 之前读到的树里开关开着（设置弹层里），现在弹层关了、树里没有开关：按开着交给解法，按键前也不当成变了
  const state = { app: "game" };
  rememberEdges(state, { ...win, rows: [sw("1")] });
  const kept = await run(state, win, win);
  assert.equal(kept.out.ok, true, kept.out.text);
  assert.deepEqual(kept.setups, [true]);
  assert.deepEqual(kept.keys, ["up"]);
  // 别的窗口标题（换了页面）不沿用
  const other = await run(state, { ...win, windows: [{ ...win.windows[0], title: "another" }] }, { ...win, windows: [{ ...win.windows[0], title: "another" }] });
  assert.deepEqual(other.setups, [false]);
  // 开关又出现在树里、值和开始时不一样：停
  const flipped = await run(state, win, { ...win, rows: [sw("0")] });
  assert.match(flipped.out.text, /边界设置发生变化/);
  assert.deepEqual(flipped.keys, []);
  // 当前树里有开关时以当前值为准（之前记的是开着）
  const now = await run(state, { ...win, rows: [sw("0")] }, win);
  assert.deepEqual(now.setups, [false]);
});

test("edge wrap switch: what was seen only counts in the same tool call or for 2 minutes; after that the walls are back", async () => {
  const sw = (value) => ({ role: "AXCheckBox", subrole: "AXSwitch", name: "穿墙", value });
  const win = { focusedWindowId: "w", windows: [{ windowId: "w", title: "demo", bounds: { width: 400, height: 400 } }] };
  const old = Date.now() - EDGE_MEMORY_MS - 1000;
  const state = { app: "game" };
  rememberEdges(state, { ...win, rows: [sw("1")] }, "w", old);
  assert.equal(rememberedEdges(state, "w", "demo"), null);
  // 过期了：交给解法的按有墙
  const setups = [];
  await playLive({
    args: { board: spec }, state, stats: {}, initialTree: win,
    read: async () => win, front: async () => true, region: async (_, { rect }) => ({ ok: true, rect, scale: 1 }), call: async () => {},
    policy: { liveSpec: STREAM, run: async (m) => {
      if (m.live === "setup") setups.push(m.wrap);
      return { ok: true, stdout: m.live === "setup" ? "start " + JSON.stringify(CFG) : m.live === "frame" ? "wait" : "done 结束" };
    } },
    live: async (_, req, feed) => { feed({ t: 0, grid: { rows: first } }); await sleep(3); return { ok: true, done: "seconds" }; },
  });
  assert.deepEqual(setups, [false]);
  // 同一轮工具调用里看到的：隔得再久也算；换了一轮就按时间算
  state.edgeCall = {};
  rememberEdges(state, { ...win, rows: [sw("1")] }, "w", old);
  assert.equal(rememberedEdges(state, "w", "demo"), true);
  state.edgeCall = {};
  assert.equal(rememberedEdges(state, "w", "demo"), null);
  rememberEdges(state, { ...win, rows: [sw("1")] }, "w", Date.now() - EDGE_MEMORY_MS + 5000);
  state.edgeCall = {};
  assert.equal(rememberedEdges(state, "w", "demo"), true);
});

test("edge wrap from motion: once the chain leaves one edge and re-enters on the opposite one, every later frame tells the pack wrap: true; the next game starts with walls again", async () => {
  const win = { focusedWindowId: "w", windows: [{ windowId: "w", title: "demo", bounds: { width: 400, height: 400 } }] };
  const row = (cells) => { const g = Array(15).fill("."); for (const p of cells) g[p] = "S"; return g.join("").match(/.{5}/g); };
  const state = { app: "game" };
  const game = async (frames) => {
    const msgs = [], logs = [], setups = [];
    const out = await playLive({
      args: { board: spec }, state, stats: {}, initialTree: win, liveLog: (o) => logs.push(o), timing: () => {},
      read: async () => win, front: async () => true, region: async (_, { rect }) => ({ ok: true, rect, scale: 1 }),
      call: async () => {},
      policy: { liveSpec: STREAM, run: async (m) => {
        if (m.live === "setup") setups.push(m.wrap);
        if (m.live === "frame") msgs.push({ rows: m.rows.join("|"), wrap: m.wrap === true });
        return { ok: true, stdout: m.live === "setup" ? "start " + JSON.stringify(CFG) : m.live === "frame" ? "wait" : "done 结束" };
      } },
      live: async (_, req, feed) => {
        for (const [i, cells] of frames.entries()) { feed({ t: i * 200, grid: { rows: row(cells) } }); await sleep(3); }
        return { ok: true, done: "seconds" };
      },
    });
    return { out, msgs, logs, setups };
  };
  const one = await game([[5, 6], [5, 6, 7], [6, 7, 8], [7, 8, 9], [8, 9, 5], [9, 5, 6], [5, 6, 7]]);
  assert.equal(one.out.ok, true, one.out.text);
  const at = one.msgs.findIndex((m) => m.wrap);
  assert.equal(one.msgs[at]?.rows, row([9, 5, 6]).join("|"));
  assert.ok(one.msgs.slice(at).every((m) => m.wrap) && one.msgs.slice(0, at).every((m) => !m.wrap), JSON.stringify(one.msgs));
  assert.deepEqual(one.logs.filter((l) => l.kind === "wrap").map(({ dir, from, to, at: next }) => [dir, from, to, next]), [["right", 9, 5, 6]]);
  // 从移动认出的只管这一局：不记进窗口状态，下一局开局按有墙，没再穿过去就一直不带 wrap
  assert.equal(rememberedEdges(state, "w", "demo"), null);
  const two = await game([[5, 6], [5, 6, 7], [6, 7, 8], [7, 8, 9], [8, 9, 4], [9, 4, 3]]);
  assert.deepEqual(two.setups, [false]);
  assert.ok(two.msgs.length && two.msgs.every((m) => !m.wrap), JSON.stringify(two.msgs));
});
