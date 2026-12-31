import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { keyboardReady, taskRecovery, recordRecovery, recoveryGate } from "../../internal/app/plugins/dsh-qiao-desktop/lib/interaction-hints.js";
import { checkLive } from "../../internal/app/plugins/dsh-qiao-desktop/lib/solvers.js";
import { directionPanel, hintLayer, initialInput } from "./solver-packs/snake/board.mjs";
import { step as snake } from "./solver-packs/snake/main.mjs";

// 真用贪吃蛇包当实时盘面的解法（本进程里跑它的 step）。
const STREAM = checkLive(JSON.parse(readFileSync(new URL("./solver-packs/snake/solver.json", import.meta.url), "utf8")).match.live);
const livePolicy = () => ({ liveSpec: STREAM, run: async (m) => ({ ok: true, stdout: snake(m) }) });

function panel({ dark=false, shift=0, ordinary=false }={}) {
  const width=320, height=200, data=Buffer.alloc(width*height*3, dark ? 20 : 240);
  function fill(x,y,w,h,inside) {
    const color = inside === dark ? 20 : 240;
    for (let r=y;r<y+h;r++) data.fill(color,3*(r*width+x),3*(r*width+x+w));
  }
  fill(60+shift,40,140,90,false);
  for (const [x,y] of [[90,74],[115,74],[140,74],ordinary?[165,74]:[115,49]]) {
    fill(x+shift,y,21,21,true);
    fill(x+shift+8,y+5,4,11,false);
  }
  return {width,height,data,channels:3};
}

test("keyboard panel masks only covered cells, adapts to position and polarity and expires on change",()=>{
  for (const dark of [true,false]) {
    const p=panel({dark,shift:35});
    const layer=hintLayer(p,640,400);
    assert.deepEqual(layer.areas[0].b,[190,80,280,180]);
    const rows=Array(10).fill("................");
    const apply=d=>layer.apply({areas:{hint:{d}}},rows,"#");
    assert.equal(apply(0)[3],"....########....");
    assert.equal(apply(.02)[9],rows[9]);
    assert.equal(apply(.6),rows);
    assert.equal(apply(0),rows);
  }
  assert.equal(directionPanel(panel({ordinary:true})),null);
  assert.equal(directionPanel(null),null);
  assert.equal(directionPanel({...panel(), data:Buffer.alloc(1)}),null);
});

test("initial key needs a stable view and explicit safe proposal, at most once",()=>{
  const next=initialInput();
  assert.equal(next("a",0,()=> "left"),undefined);
  assert.equal(next("b",650,()=> "left"),undefined);
  assert.equal(next("b",1000,()=> "left"),undefined);
  assert.equal(next("b",1300,()=> "return"),undefined);
  assert.equal(next("b",1400,()=> "right"),"right");
  assert.equal(next("b",2500,()=> "right"),undefined);
  const tree={focusedWindowId:"a", windows:[{windowId:"a",title:"draft"}]};
  const ready=extra=>keyboardReady({...tree,...extra},"a","draft");
  assert.equal(ready({}),true);
  for(const extra of [{cut:true},{focusedWindowId:"b"},{rows:[{role:"AXSheet"}]},
    {rows:[{role:"AXWindow",subrole:"AXDialog"}]},{rows:[{role:"AXTextField",flags:new Set(["focused"])}]}])
    assert.equal(ready(extra),false);
});

test("a stalled task requires a new observation, limits retries and keeps unrelated work available",()=>{
  const state={};
  const fail=()=>recordRecovery(state,2,"a",{ok:false,text:"",stats:{stalled:true}});
  fail();
  assert.match(taskRecovery(state,2,"a"),/observe/);
  state.recovery.observed=true;
  assert.equal(taskRecovery(state,2,"a"),null);
  fail();
  state.recovery.observed=true;
  assert.match(taskRecovery(state,2,"a"),/两次/);
  assert.equal(taskRecovery(state,3,"a"),null);
  assert.equal(taskRecovery(state,2,"b"),null);
  for (const command of ["ls /Applications/Qiao.app","grep -r policy /tmp/qiao030-rc2-runtime","ls ~/Library/Application\\ Support/Qiao/bin"]) {
    assert.ok(recoveryGate(state.recovery,2,"bash",{command}),command);
    assert.equal(recoveryGate(state.recovery,3,"bash",{command}),null);
  }
  assert.ok(recoveryGate(state.recovery,2,"read",{file_path:"qiao-desktop/solvers/id/main.mjs"}));
  assert.equal(recoveryGate(state.recovery,2,"bash",{command:"ls ~/Documents"}),null);
  recordRecovery(state,2,"a",{ok:true,stats:{}});
  assert.equal(state.recovery,null);
});

test("desktop task does not restart a stalled controller just because its parameters changed",async()=>{
  const {createAgentState,createRunner}=await import("../../internal/app/plugins/dsh-qiao-desktop/lib/run.js");
  const state=createAgentState();
  let opened=0;
  const runner=createRunner({
    turn:5, policy:livePolicy(),
    call:async method=>{
      if(method==="getApp") return {appHandle:"demo",name:"demo",running:true};
      if(method==="getState") return {appHandle:"demo",focusedWindowId:"w",snapshotId:"s",
        windows:[{windowId:"w",title:"Demo",bounds:{width:400,height:400}}],tree:'- AXWindow "Demo"'};
      if(method==="activate"||method==="show") return {dispatched:true,windowId:"w"};
      assert.fail(method);
    },
    region:async (_, {rect})=>({ok:true,rect,scale:1}),
    live:async (_,req,feed)=>{
      opened++;
      for(const t of [0,2100]) feed({t,grid:{rows:["....","....","...."]}});
      return {ok:true};
    },
  });
  const task=(x)=>runner.run(state,{op:"task",app:"demo",goal:"完成练习",seconds:5,board:x+" 30 200 120 3 4 101010 00ff00 ff0000"});
  assert.match((await task(20)).text,/observe/);
  assert.match((await task(30)).text,/observe/);
  assert.equal(opened,1);
  await runner.run(state,{op:"observe",app:"demo"});
  for (const commands of ["click 皮肤","click @115,284","key down"]) {
    const out=await runner.run(state,{op:"act",app:"demo",commands});
    assert.match(out.text,/保留当前设置/);
    assert.equal(out.stats.repeatedFailure,true);
  }
  assert.match((await task(40)).text,/两次/);
  await runner.run(state,{op:"observe",app:"demo"});
  assert.match((await task(50)).text,/两次/);
  assert.equal(opened,2);
});

test("an invalid retry cannot clear a stalled session or open a third attempt",()=>{
  const state={};
  recordRecovery(state,3,"a",{stats:{stalled:true},ok:false,text:""});
  state.recovery.observed=true;
  recordRecovery(state,3,"a",{stats:{},ok:false,text:"invalid"});
  assert.match(taskRecovery(state,3,"a"),/两次/);
  recordRecovery(state,3,"b",{stats:{},ok:true});
  assert.match(taskRecovery(state,3,"a"),/两次/);
});

test("live tasks confirm a new result panel and stop recovery within this request only",async()=>{
  const {createAgentState,createRunner}=await import("../../internal/app/plugins/dsh-qiao-desktop/lib/run.js");
  for (const mode of ["result","button only","other window","truncated","already present"]) {
    const state=createAgentState();
    let done=false, opens=0;
    const runner=createRunner({turn:7,policy:livePolicy(),
      call:async(method,p)=>{
        if(method==="getApp")return {appHandle:"test",name:"test",running:true};
        if(method==="activate"||method==="show")return {dispatched:true,windowId:"w"};
        assert.equal(method,"getState");
        if(done&&!p.details)assert.equal(p.details,undefined);
        const panel=done||mode==="already present";
        return {focusedWindowId:done&&mode==="other window"?"x":"w",truncated:done&&mode==="truncated",
          windows:[{windowId:"w",title:"test",bounds:{width:400,height:400}}],
          tree:'- AXWindow "test"'+(panel?(mode==="button only"?"":'\n  - AXStaticText = "本局结果"\n  - AXStaticText = "1 个果子 · 最好成绩 5"')+'\n  - AXButton "再来一局"':"")};
      },
      region:async(_,{rect})=>({ok:true,rect,scale:1}),
      live:async(_,req,feed)=>{
        opens++;
        for(const t of [0,2100])feed({t,grid:{rows:["....","....","...."]}});
        done=true;
        return {ok:true};
      }});
    const args={op:"task",app:"test",goal:"完成练习",board:"20 30 200 120 3 4 101010 00ff00 ff0000"};
    const out=await runner.run(state,args);
    assert.equal(out.ok,mode==="result",mode+" "+out.text);
    if(!out.ok)continue;
    assert.equal(out.stats.ended,true);
    assert.equal(out.stats.stalled,false);
    await runner.run(state,{op:"observe",app:"test"});
    assert.match((await runner.run(state,{...args,board:"20 30 200 120 3 4"})).text,/已结束/);
    assert.match((await runner.run(state,{op:"act",app:"test",commands:"click @80,60"})).text,/已结束/);
    assert.equal(opens,1);
    assert.equal(taskRecovery(state,8,state.recovery.scope),null);
  }
});

// 12-20：结算层一直在树里（藏着），开局时读到的树又是截断的：不能一读到完整的树就当刚结束。
// 开局时不完整先补读；面板要新出现、带位置核对看得见才算结束。真的新出现、看得见的照旧判结束。
test("live end check: a hidden result layer with a truncated first read is not an end; a newly shown one is",async()=>{
  const {createAgentState,createRunner}=await import("../../internal/app/plugins/dsh-qiao-desktop/lib/run.js");
  for (const mode of ["hidden","shown later","hidden then shown"]) {
    const state=createAgentState();
    let reads=0, done=false;
    const runner=createRunner({turn:7,policy:livePolicy(),
      call:async(method,p)=>{
        if(method==="getApp")return {appHandle:"test",name:"test",running:true};
        if(method==="activate"||method==="show")return {dispatched:true,windowId:"w"};
        assert.equal(method,"getState");
        reads++;
        const first=reads===1;
        // 藏着的：带位置读时在窗口外面；看得见的：在窗口里。不带位置读时都没有位置。
        const present=mode!=="shown later"||done;
        const visible=done&&mode!=="hidden";
        const at=(y)=>p.details?` bounds=[20,${visible?y:-600},120,20]`:"";
        return {focusedWindowId:"w",truncated:first,
          windows:[{windowId:"w",title:"test",bounds:{width:400,height:400}}],
          tree:'- AXWindow "test"'+(present&&!first?`\n  - AXStaticText = "本局结果"${at(100)}\n  - AXButton "再来一局"${at(130)}`:"")};
      },
      region:async(_,{rect})=>({ok:true,rect,scale:1}),
      live:async(_,req,feed)=>{
        for(const t of [0,2100])feed({t,grid:{rows:["....","....","...."]}});
        done=true;
        return {ok:true};
      }});
    const out=await runner.run(state,{op:"task",app:"test",goal:"完成练习",board:"20 30 200 120 3 4 101010 00ff00 ff0000"});
    assert.equal(Boolean(out.stats?.ended),mode!=="hidden",mode+" "+out.text);
    if(mode==="hidden")assert.doesNotMatch(out.text,/已显示结果/,out.text);
  }
});

// 复审 12-20：结算面板的带位置补读在后台做，按键前不等它；程序停下后的收尾核对不受间隔限制。
// 结算层一直在树里（藏着），时钟不走（间隔一直没到），最后露出来：收尾照样判结束。
test("live end check: confirming reads run in the background, never before a key; the closing check ignores the interval",async()=>{
  const {createAgentState,createRunner}=await import("../../internal/app/plugins/dsh-qiao-desktop/lib/run.js");
  const CFG={rect:[0,0,200,120],rows:3,cols:5,classes:[{k:".",rgb:[16,16,16]},{k:"S",rgb:[0,255,0]},{k:"F",rgb:[255,0,0]},{k:"H",rgb:[255,255,255]}]};
  const state=createAgentState();
  const keys=[];
  let done=false, release, pressedBeforeRelease=-1, detailReads=0, heldOnce=false;
  const held=new Promise(r=>{release=r;});
  const runner=createRunner({turn:7,now:()=>0,
    policy:{liveSpec:STREAM,run:async(m)=>({ok:true,stdout:m.live==="setup"?"start "+JSON.stringify(CFG):m.live==="frame"?(m.round===1?"key up":"stuck 卡住了"):"done 结束"})},
    call:async(method,p)=>{
      if(method==="getApp")return {appHandle:"test",name:"test",running:true};
      if(method==="activate"||method==="show")return {dispatched:true,windowId:"w"};
      if(method==="pressKey"){keys.push(p.key);return {dispatched:true};}
      assert.equal(method,"getState");
      // 带位置的补读：开局时那几次照常回；按过键以后（玩的时候）的第一次一直不回，直到区域那边放行。
      // （读界面一律带位置以后，开局时的读也带 details，按「按过键」认玩的时候那次。）
      if(p.details){detailReads++;if(keys.length&&!heldOnce){heldOnce=true;await held;}}
      const at=(y)=>p.details?` bounds=[20,${done?y:-600},120,20]`:"";
      return {focusedWindowId:"w",windows:[{windowId:"w",title:"test",bounds:{width:400,height:400}}],
        tree:`- AXWindow "test"\n  - AXStaticText = "本局结果"${at(100)}\n  - AXButton "再来一局"${at(130)}`};
    },
    region:async(_,{rect})=>({ok:true,rect,scale:1}),
    live:async(_,req,feed)=>{
      feed({t:0,grid:{rows:["H....",".....","....."]}});
      await wait(30);
      pressedBeforeRelease=keys.length;
      release();
      await wait(5);
      feed({t:100,grid:{rows:["H....",".....","....."]}});
      await wait(5);
      done=true;
      return {ok:true};
    }});
  const out=await runner.run(state,{op:"task",app:"test",goal:"完成练习",board:"20 30 200 120 3 5 101010 00ff00 ff0000 ffffff"});
  assert.equal(pressedBeforeRelease,1,"按键没等后台补读");
  assert.equal(out.stats?.ended,true,out.text);
  assert.ok(detailReads>=3,String(detailReads));
});
