import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { flight, displacement, frameAge } from "./solver-packs/snake/timing.mjs";
import { liveClock, PRESS_GUESS_MS } from "../../internal/app/plugins/dsh-qiao-desktop/lib/live-clock.js";
import { choose as step, step as snake } from "./solver-packs/snake/main.mjs";
import { playLive, parseReply } from "../../internal/app/plugins/dsh-qiao-desktop/lib/live.js";
import { checkLive } from "../../internal/app/plugins/dsh-qiao-desktop/lib/solvers.js";

// 像贪吃蛇那样喂计时：每步回 tick，转到按过的方向回 seen。
function snakeClock() {
  const clock=liveClock();
  let heading=null;
  return {
    clock,
    observe(dir,t) {
      clock.frame(t);
      clock.tick(t);
      let ack=null;
      if (heading && dir!==heading) ack=clock.seen(dir,t);
      heading=dir;
      clock.expire(t);
      return ack;
    },
    sent:(key,t)=>clock.sent(key,t),
    lead:()=>clock.view().lead,
  };
}

const STREAM = checkLive(JSON.parse(readFileSync(new URL("./solver-packs/snake/solver.json", import.meta.url), "utf8")).match.live);

test("capture age includes queueing; a single slow input does not trigger prediction; one fast one does not undo it",()=>{
  const age=frameAge();
  assert.equal(age.capture({t:60000,cap:8,ms:2},100),10);
  assert.equal(age.capture({t:60030,cap:8,ms:2},155),35);
  const c=snakeClock();
  c.observe("right",60000);
  c.sent("down",60000);
  c.observe("right",60200);
  const ack=c.observe("down",60400);
  assert.equal(ack.elapsed,400);
  assert.equal(ack.lead,0);
  c.sent("left",60400);
  c.observe("down",60600);
  assert.equal(c.observe("left",60800).lead,1);
  c.sent("up",60800);
  const f=flight(c.clock.view(),c.clock.view().pending,60800);
  assert.equal(f.canSend("up"),false);
  assert.equal(f.queued,"up");
  assert.deepEqual(f.ahead,[{key:"up",at:2}]); // 先走定的那一步之后
  // up 下一步就生效了：一次快了不算，提前量还是 1
  const fast=c.observe("up",61000);
  assert.equal(fast.lo,0);
  assert.equal(fast.lead,1);
  assert.equal(c.clock.view().periodMs,200);
});

test("a stalled frame keeps the learned lead; a key that never shows is given up",()=>{
  const c=snakeClock();
  c.observe("right",0);
  c.observe("right",200);
  c.sent("up",200);
  c.observe("right",400);
  c.observe("up",600);
  c.sent("left",600);
  c.observe("up",800);
  c.observe("left",1000);
  assert.equal(c.lead(),1);
  c.sent("down",1000);
  c.observe("down",1400); // 卡了一下，一下走了两格
  assert.equal(c.lead(),1);
  assert.equal(c.clock.view().periodMs,200);
  c.sent("left",1400);
  for(let t=1600;t<=2600;t+=200) c.observe("down",t); // 按了没起作用
  assert.equal(c.clock.view().pending.length,0);
  const observe=displacement(6);
  assert.equal(observe([2,3,4]),undefined);
  assert.equal(observe([3,4]),undefined);
  assert.equal(observe([3,4,5]),"right");
  assert.equal(observe([4,5,6]),undefined);
});

test("continuous motion: the delay window is the gap between two frames",()=>{
  const clock=liveClock();
  for(let t=0;t<=1000;t+=16) clock.frame(t);
  clock.sent("left",1000);
  for(let t=1016;t<=1096;t+=16) clock.frame(t);
  const ack=clock.seen("left",1096);
  assert.equal(ack.elapsed,96);
  assert.equal(ack.lo,80);
  clock.sent("right",1096);
  for(let t=1112;t<=1192;t+=16) clock.frame(t);
  clock.seen("right",1192);
  assert.equal(clock.view().delayMs,88);
  assert.equal(clock.view().periodMs,null);
  assert.equal(clock.view().lead,0);
});

test("before the delay is learned the turn is planned two steps ahead, so a one-step delay does not overshoot",async()=>{
  for(const delay of [0,1]) {
    const queue=[], body=[94,93,92,91], records=[], totals=[];
    const width=15, target=112;
    let tick=0,dir=1,ate=false;
    const out=await playLive({
      args:{board:"0 0 300 320 16 15 000000 00ff00 ff0000 -"},state:{app:"demo"},stats:{},
      read:async()=>({focusedWindowId:"w",windows:[{windowId:"w",bounds:{width:300,height:320}}]}),
      front:async()=>true,region:async(_,{rect})=>({ok:true,rect,scale:1}),
      policy:{liveSpec:STREAM,run:async m=>({ok:true,stdout:snake(m)})},
      call:async(_,p)=>queue.push({due:tick+delay,delta:{up:-width,down:width,left:-1,right:1}[p.key]}),
      liveLog:r=>records.push(r),timing:s=>totals.push(s),
      live:async(_,req,feed)=>{
        for(tick=1;tick<=36;tick++){
          const cells=Array(240).fill(".");
          for(const i of body) cells[i]="S";
          cells[target]="F";
          feed({t:tick*200,cap:7,ms:.1,grid:{rows:cells.join("").match(/.{15}/g)}});
          await new Promise(resolve=>setImmediate(resolve));
          if(queue[0]?.due===tick) dir=queue.shift().delta;
          body.unshift(body[0]+dir);
          body.pop();
          if(body[0]===target){ate=true;break}
        }
        return {ok:true};
      },
    });
    assert.ok(out.ok,out.text);
    assert.ok(ate);
    assert.equal(tick,4); // 还没学到延迟时先当作提前 2 步：延迟一格也不冲过头
    assert.ok(records.some(r=>r.lead===2)); // 没学到延迟时按提前 2 步规划
    assert.ok(records.some(r=>r.kind==="input" && Number.isFinite(r.captureToInputMs))); // 这里帧时间是模拟的（每帧 +200 ms），只看记了
    if(delay) assert.ok(totals.some(t=>t.startsWith("live feedback ")));
    for(const tag of ["step","dispatch","input","timing"])
      assert.ok(totals.some(t=>t.startsWith("live "+tag+" ")),tag);
    assert.doesNotMatch(totals.join(""),/"(grid|key|out|queued)":/);
    assert.match(totals.at(-1),/"periodMs":200/);
  }
});

import { wrapsEdges } from "../../internal/app/plugins/dsh-qiao-desktop/lib/grid-boundary.js";
import { adjacentCells } from "./solver-packs/snake/board.mjs";
import { parseTree } from "../../internal/app/plugins/dsh-qiao-desktop/lib/tree.js";
import { steer, chainTracker } from "./solver-packs/snake/track.mjs";

test("read the live boundary switch even when locked during play, ignore help text and conflicting controls",()=>{
  const mode=text=>wrapsEdges(parseTree(text));
  const on='- AXCheckBox subrole="AXSwitch" "无边墙" value="1" disabled';
  assert.equal(mode(on),true);
  assert.equal(mode(on.replace('"1"','"0"')),false);
  assert.equal(mode('- AXStaticText "无边墙" value="1"'),false);
  assert.equal(mode(on+'\n- AXSwitch "穿墙" value="0"'),false);
  assert.equal(mode('- AXSwitch "穿墙" value="1"'),true);
});

test("periodic exits preserve the perpendicular coordinate, including heading and the first predicted turn",()=>{
  const grid=[".....",".....","HSS.F",".....","....."];
  assert.equal(steer(grid,[10,11,12],true).key,"left");
  assert.notEqual(steer(grid,[10,11,12],false).key,"left");
  assert.notEqual(steer([".....","....F","HSS.#",".....","....."],[10,11,12],true).key,"left");
  assert.equal(steer(["..H..","..S..","..S..",".....","..F.."],[2,7,12],true).key,"up");
  assert.equal(steer([".....",".....","SS..H",".....","...F."],[14,10,11],true).straight,true);
  assert.equal(step({round:1,grid:[".....","....F","HSS..",".....","....."],hasHead:true,lead:1,wrap:true}),"key up");
  for(const [from,to,dir] of [[10,14,"left"],[14,10,"right"],[2,22,"up"],[22,2,"down"]]){
    assert.equal(adjacentCells(from,5,5)[dir],to);
    const observe=displacement(5,5);
    observe([from]);
    assert.equal(observe([from,to]),dir);
  }
  const tracker=chainTracker({cols:5,rows:5,wrap:true,head:"H"});
  tracker.feed({rows:grid,diff:[]});
  const after=tracker.feed({rows:[".....",".....","SSS.H",".....","....."],diff:[[2,0,"H","S"],[2,4,"F","H"]]});
  assert.deepEqual(after.chain,[14,10,11,12]);
});

test("first turn reserves one tick at a hard edge while latency is unknown",()=>{
  for(const cautious of [false,true]) {
    const decisions=[];
    for(let n=0;n<=7;n++) {
      const g=Array(240).fill(".");
      g[75]="F";
      for(let i=0;i<3;i++) g[(13+Math.max(i-n,0))*15+7-Math.max(n-i,0)]="S";
      decisions.push(step({grid:g.join("").match(/.{15}/g),round:n+1,cautious}));
    }
    // 正对着墙那一步之前就转（一样近）：不管学没学到延迟，都不把转弯留到最后一格（按键晚一步就撞）
    assert.equal(decisions.indexOf("key up"),6);
  }
  // 还没学到延迟、没有在路上的键：cautious；第一个样本就是第一步生效：不用提前，也不再 cautious
  const clock=liveClock();
  assert.equal(flight(clock.view(),[],600).cautious,true);
  clock.tick(600);clock.frame(600);
  clock.sent("up",800);
  clock.tick(800);clock.frame(800);
  clock.tick(1000);clock.frame(1000);
  clock.seen("up",1000);
  assert.equal(flight(clock.view(),[],1000).cautious,false);
});

test("lead follows the game's speed: fixed latency in ms, period changes mid-game",()=>{
  const c=snakeClock();
  let t=0, P=200, dir="right", due=null, next=null;
  const leads=[], keys=["down","left","up","right"];
  for(let i=0;i<80;i++){
    if(i===40) P=100;
    t+=P;
    if(due!=null && t>=due){ dir=next; due=null; }
    c.observe(dir,t);
    if(due==null && i%3===0){ next=keys[(keys.indexOf(dir)+1)%4]; c.sent(next,t); due=t+300; }
    leads.push(c.lead());
  }
  assert.equal(leads[35],1);
  // 300 ms 在每格 100 ms 时落在第 3 格：先走的 2 格已经定了
  assert.equal(leads.at(-1),2);
  assert.ok(leads.slice(10).every(l=>l>=1),leads.join(""));
  assert.equal(c.clock.view().periodMs,100);
});

test("a stall counts as the ticks it spans; a new speed is picked up within five ticks",()=>{
  const clock=liveClock();
  let t=0;
  for(let i=0;i<6;i++) clock.tick(t+=200);
  clock.tick(t+=450);
  clock.tick(t+=200);
  assert.ok(Math.abs(clock.view().periodMs-200)<20,String(clock.view().periodMs));
  for(let i=0;i<5;i++) clock.tick(t+=100);
  assert.equal(clock.view().periodMs,100);
});

test("two ticks of latency: the turn is planned two moves ahead and lands on the target",async()=>{
  const queue=[], body=[94,93,92,91], records=[];
  const width=15, target=112;
  let tick=0,dir=1,ate=false;
  const out=await playLive({
    args:{board:"0 0 300 320 16 15 000000 00ff00 ff0000 -"},state:{app:"demo"},stats:{},
    read:async()=>({focusedWindowId:"w",windows:[{windowId:"w",bounds:{width:300,height:320}}]}),
    front:async()=>true,region:async(_,{rect})=>({ok:true,rect,scale:1}),
    policy:{liveSpec:STREAM,run:async m=>({ok:true,stdout:snake(m)})},
    call:async(_,p)=>queue.push({due:tick+2,delta:{up:-width,down:width,left:-1,right:1}[p.key]}),
    liveLog:r=>records.push(r),timing:()=>{},
    live:async(_,req,feed)=>{
      for(tick=1;tick<=60;tick++){
        const cells=Array(240).fill(".");
        for(const i of body) cells[i]="S";
        cells[target]="F";
        feed({t:tick*200,cap:7,ms:.1,grid:{rows:cells.join("").match(/.{15}/g)}});
        await new Promise(resolve=>setImmediate(resolve));
        while(queue[0]?.due<=tick) dir=queue.shift().delta;
        body.unshift(body[0]+dir);
        body.pop();
        if(body[0]===target){ate=true;break}
        if(body[0]<0||body[0]>=240||body.slice(1).includes(body[0])) break;
      }
      return {ok:true};
    },
  });
  assert.ok(out.ok,out.text);
  assert.ok(ate,"never reached the target");
  assert.ok(records.some(r=>r.lead===2));
});

test("keys in flight land by step count, not by a ms estimate that frame jitter can push a step early",()=>{
  const c=snakeClock();
  // 100 ms a step, a key shows about 1.8 steps after it is sent → lead 1
  let t=0;
  for (let i=0;i<6;i++) { c.observe("right",t); t+=100; }
  for (const key of ["up","right"]) {
    const was=key==="up"?"right":"up";
    c.sent(key,t-30);
    c.observe(was,t); t+=100;
    c.observe(was,t); t+=100;
    c.observe(key,t); t+=100;
  }
  const v=c.clock.view();
  assert.equal(v.lead,1);
  // sent just after a step: it lands on step n+lead+1 whatever the ms midpoint says
  c.sent("down",t-99);
  const view=c.clock.view();
  const p=view.pending.at(-1);
  assert.equal(p.n,view.n);
  const f=flight(view,view.pending,t+40);
  assert.deepEqual(f.ahead,[{key:"down",at:2}]);
});

test("forget drops the probe key so a later real key of the same name is the one matched",()=>{
  const clock=liveClock();
  clock.sent("up",0);
  clock.forget("up");
  clock.sent("up",500);
  assert.deepEqual(clock.view().pending.map((p)=>p.t),[500]);
});

test("before the delay is learned, a key that never shows is dropped after a few steps, not seconds",()=>{
  const clock=liveClock();
  let t=0;
  for (let i=0;i<6;i++) { clock.frame(t); clock.tick(t); t+=100; }
  clock.sent("up",t);
  for (let i=0;i<7;i++) { t+=100; clock.frame(t); clock.tick(t); clock.expire(t); }
  assert.equal(clock.view().pending.length,0);
});

test("backup keys: pressed when no new decision comes, kept across in-between frames, dropped by a new decision",async()=>{
  // after: 第 5 帧（带 then）之后紧接着来的那一帧回什么；null 是不来
  for (const [after,want] of [[null,["right","down"]],["dot",["down"]],["wait",["right","down"]],["then -",[]],["key up",["up"]]]) {
    const pressed=[], totals=[];
    let n=0;
    const out=await playLive({
      args:{board:"0 0 300 320 16 15 000000 00ff00 ff0000 -"},state:{app:"demo"},stats:{},
      read:async()=>({focusedWindowId:"w",windows:[{windowId:"w",bounds:{width:300,height:320}}]}),
      front:async()=>true,region:async(_,{rect})=>({ok:true,rect,scale:1}),
      policy:{liveSpec:STREAM,run:async m=>{
        if (m.live==="end") return {ok:true,stdout:"done 好"};
        if (m.live!=="frame") return {ok:true,stdout:snake(m)};
        n++;
        assert.equal(m.then,3);
        const plan=after==="dot"?"\nthen .\nthen down":"\nthen right\nthen down";
        return {ok:true,stdout:n<=5?"tick "+m.t+(n===5?plan:""):after};
      }},
      call:async(_,p)=>{ pressed.push(p.key); },
      timing:s=>totals.push(s),
      live:async(_,req,feed)=>{
        const rows=Array(16).fill(".".repeat(15));
        for (let i=0;i<5;i++) { feed({t:performance.now(),cap:1,ms:.1,grid:{rows}}); await new Promise(r=>setTimeout(r,40)); }
        if (after && after!=="dot") feed({t:performance.now(),cap:1,ms:.1,grid:{rows}});
        await new Promise(r=>setTimeout(r,200));
        return {ok:true};
      },
    });
    assert.ok(out.ok,out.text);
    assert.deepEqual(pressed,want,String(after));
    assert.equal(totals.some(t=>t.startsWith("live backup ")),after!=="key up"&&want.length>0,String(after));
  }
});

test("a backup key that can no longer land in its step is not pressed",async()=>{
  const pressed=[];
  let n=0;
  const out=await playLive({
    args:{board:"0 0 300 320 16 15 000000 00ff00 ff0000 -"},state:{app:"demo"},stats:{},
    read:async()=>({focusedWindowId:"w",windows:[{windowId:"w",bounds:{width:300,height:320}}]}),
    front:async()=>true,region:async(_,{rect})=>({ok:true,rect,scale:1}),
    policy:{liveSpec:STREAM,run:async m=>{
      if (m.live==="end") return {ok:true,stdout:"done 好"};
      if (m.live!=="frame") return {ok:true,stdout:snake(m)};
      n++;
      // 第 5 帧想了很久（超过 2.25 格）才回：主键照按，两个备用键都赶不上了
      if (n===5) await new Promise(r=>setTimeout(r,140));
      return {ok:true,stdout:"tick "+m.t+(n===5?"\nkey up\nthen right\nthen down":"")};
    }},
    call:async(_,p)=>{ pressed.push(p.key); },
    live:async(_,req,feed)=>{
      const rows=Array(16).fill(".".repeat(15));
      for (let i=0;i<5;i++) { feed({t:performance.now(),cap:1,ms:.1,grid:{rows}}); await new Promise(r=>setTimeout(r,40)); }
      await new Promise(r=>setTimeout(r,300));
      return {ok:true};
    },
  });
  assert.ok(out.ok,out.text);
  assert.deepEqual(pressed,["up"]);
});

test("a then line is only taken in stream mode and only for declared keys",()=>{
  assert.equal(parseReply("then right",{mode:"stream",spec:{keys:["up","down","left","right"]}}).then[0],"right");
  assert.equal(parseReply("then jump",{mode:"stream",spec:{keys:["up","down","left","right"]}}),null);
  assert.equal(parseReply("then right",{mode:"frames",spec:{keys:["up","down","left","right"]}}),null);
  assert.equal(parseReply("then up\nthen up\nthen up\nthen up",{mode:"stream",spec:{keys:["up","down","left","right"]}}),null);
  assert.deepEqual(parseReply("then -",{mode:"stream",spec:{keys:["up"]}}).then,[]);
  assert.equal(parseReply("wait",{mode:"stream",spec:{keys:["up"]}}).then,null);
  assert.equal(parseReply("then up\nthen -",{mode:"stream",spec:{keys:["up"]}}),null);
  assert.deepEqual(parseReply("then .\nthen up",{mode:"stream",spec:{keys:["up"]}}).then,[null,"up"]);
  assert.equal(parseReply("then up\nlook",{mode:"stream",spec:{keys:["up"]},area:[0,0,300,320]}),null);
});

test("clock.lagMs: frame to key-out is there from the first frame and then follows what was measured",async()=>{
  const c=liveClock();
  assert.equal(c.view().lagMs,PRESS_GUESS_MS);
  c.decided(1000,1012);
  c.pressed(140);
  assert.equal(c.view().lagMs,152);
  // frames 喂法：按前核对读界面约 20 ms、发键约 10 ms，几帧以后 lagMs 就是实测的，不再是猜的
  const lags=[],keys=[];
  const spec=checkLive({feed:"frames",keys:["space"],tick:10});
  const out=await playLive({
    args:{board:"0 0 40 40",seconds:5},state:{app:"demo"},stats:{},
    read:async()=>{await sleep(20);return {focusedWindowId:"w",windows:[{windowId:"w",title:"t",bounds:{width:40,height:40}}]};},
    region:async()=>({ok:true,rect:[0,0,40,40],pixels:{width:40,height:40,data:Buffer.alloc(4800)},scale:1}),
    front:async()=>true,guard:()=>{},
    call:async(_,p)=>{await sleep(10);keys.push(p.key);},
    policy:{liveSpec:spec,run:async m=>{
      if(m.live!=="frame")return {ok:true,stdout:"wait"};
      lags.push(m.clock.lagMs);
      return {ok:true,stdout:m.round>=6?"done 好了":"key space"};
    }},
  });
  assert.ok(out.ok,out.text);
  assert.equal(keys.length,5);
  assert.equal(lags[0],PRESS_GUESS_MS);
  assert.ok(lags.at(-1)>=25&&lags.at(-1)<100,String(lags));
});

test("stream frame times on the capture process's own clock are moved onto the host clock: lagMs stays small, backup keys still land",async()=>{
  // 连续截屏进程的 t 从它自己起来算（这里从 0 起，或比宿主钟大 1e6 ms），宿主这边都用 performance.now()
  for (const base of [0,1e6]) {
    const pressed=[], lags=[], start=performance.now();
    let n=0;
    const out=await playLive({
      args:{board:"0 0 300 320 16 15 000000 00ff00 ff0000 -"},state:{app:"demo"},stats:{},
      read:async()=>({focusedWindowId:"w",windows:[{windowId:"w",bounds:{width:300,height:320}}]}),
      front:async()=>true,region:async(_,{rect})=>({ok:true,rect,scale:1}),
      policy:{liveSpec:STREAM,run:async m=>{
        if (m.live==="end") return {ok:true,stdout:"done 好"};
        if (m.live!=="frame") return {ok:true,stdout:snake(m)};
        n++;
        lags.push(m.clock.lagMs);
        assert.ok(Math.abs(m.t-performance.now())<200,`t ${m.t} 不在宿主钟上`);
        return {ok:true,stdout:"tick "+m.t+(n===5?"\nthen right\nthen down":"")};
      }},
      call:async(_,p)=>{ pressed.push(p.key); },
      live:async(_,req,feed)=>{
        const rows=Array(16).fill(".".repeat(15));
        for (let i=0;i<5;i++) { feed({t:base+performance.now()-start,cap:1,ms:.1,grid:{rows}}); await new Promise(r=>setTimeout(r,40)); }
        await new Promise(r=>setTimeout(r,200));
        return {ok:true};
      },
    });
    assert.ok(out.ok,out.text);
    assert.deepEqual(pressed,["right","down"],String(base));
    assert.ok(lags.every(l=>l<500),String(lags));
  }
});

test("backup keys wait while a newer frame is being decided, so the two keys do not land in the same step",async()=>{
  // 每格 40 ms；第 5 帧带备用键，第 6 帧 45 ms 后就来了（没断帧），但程序想了 60 ms：备用键的窗口（50～70 ms）落在它想的时候
  for (const [answer,want] of [["key up",["up"]],["then -",[]]]) {
    const pressed=[];
    let n=0;
    const out=await playLive({
      args:{board:"0 0 300 320 16 15 000000 00ff00 ff0000 -"},state:{app:"demo"},stats:{},
      read:async()=>({focusedWindowId:"w",windows:[{windowId:"w",bounds:{width:300,height:320}}]}),
      front:async()=>true,region:async(_,{rect})=>({ok:true,rect,scale:1}),
      policy:{liveSpec:STREAM,run:async m=>{
        if (m.live==="end") return {ok:true,stdout:"done 好"};
        if (m.live!=="frame") return {ok:true,stdout:snake(m)};
        n++;
        if (n<=5) return {ok:true,stdout:"tick "+m.t+(n===5?"\nthen right\nthen down":"")};
        await sleep(60);
        return {ok:true,stdout:"tick "+m.t+"\n"+answer};
      }},
      call:async(_,p)=>{ pressed.push(p.key); },
      live:async(_,req,feed)=>{
        const rows=Array(16).fill(".".repeat(15));
        for (let i=0;i<5;i++) { feed({t:performance.now(),cap:1,ms:.1,grid:{rows}}); await sleep(i<4?40:45); }
        feed({t:performance.now(),cap:1,ms:.1,grid:{rows}});
        await sleep(250);
        return {ok:true};
      },
    });
    assert.ok(out.ok,out.text);
    assert.deepEqual(pressed,want,answer);
  }
});
