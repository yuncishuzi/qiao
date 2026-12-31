import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { revealedPoint, spatialModel, measureSurface, motionTracker, polyline } from "./solver-packs/snake/surface.mjs";
import { layoutPriors } from "../../internal/app/plugins/dsh-qiao-desktop/lib/layout-priors.js";
import { createPointer } from "../../internal/app/plugins/dsh-qiao-desktop/lib/pointer.js";
import { playLive } from "../../internal/app/plugins/dsh-qiao-desktop/lib/live.js";
import { checkLive } from "../../internal/app/plugins/dsh-qiao-desktop/lib/solvers.js";
import { step as snake } from "./solver-packs/snake/main.mjs";

const STREAM = checkLive(JSON.parse(await readFile(new URL("./solver-packs/snake/solver.json", import.meta.url), "utf8")).match.live);
/** 包照常量盘面、跟移动；定方向的那一下只放行试探键，别的方向换成 wait（看起步和校准，不看走法）。 */
const trialOnly = { liveSpec: STREAM, run: async (m) => {
  const out = snake(m);
  return { ok: true, stdout: m.live === "frame" && !/say 先试一下/.test(out) ? out.replace(/^key \w+$/m, "wait") : out };
} };

function surface({width=350,height=270,x=32,y=30,pitch=20,cols=12,rows=10,points=[28],line=[78,90,102]}={}) {
  const data=Buffer.alloc(width*height*3,10);
  for(let r=0;r<rows;r++) for(let c=0;c<cols;c++) {
    const i=r*cols+c;
    const background=(c+r)%2?[124,132,146]:[160,164,175];
    const accent=line.includes(i)?[245,155,10]:points.includes(i)?[25,18,240]:null;
    for(let j=0;j<pitch;j++) for(let k=0;k<pitch;k++) {
      const p=3*((y+r*pitch+j)*width+(x+c*pitch+k));
      data.set(accent && Math.max(Math.abs(j-pitch/2),Math.abs(k-pitch/2))<pitch*.4 ? accent : background,p);
    }
  }
  return {width,height,channels:3,data};
}

test("measure a translated surface with unknown colors, infer line and isolated point; reject ambiguous targets",()=>{
  for(const pitch of [12,20,22]) {
    const m=spatialModel(surface({pitch,x:49,y:20}));
    assert.ok(m,String(pitch));
    assert.deepEqual(m.rect,[49,20,12*pitch,10*pitch]);
    assert.deepEqual(m.path,[78,90,102]);
    assert.equal(m.point,28);
    assert.deepEqual(m.stroke,[245,155,10]);
  }
  assert.equal(spatialModel(surface({points:[28,47]})),null);
  assert.equal(spatialModel(surface({line:[78,80]})),null);
  assert.equal(spatialModel(surface({line:[],points:[]})),null);
  assert.equal(polyline([11,12,13],12),null);
});

test("independent measurements tolerate one bad frame, refuse contradictory geometry and honor cancellation",async()=>{
  const a=surface(),b=surface({x:48}),c=surface({x:62});
  let n=0;
  const result=await measureSurface({capture:async()=>[null,a,a][n++]});
  assert.equal(result.cols,12);
  assert.equal(n,3);
  n=0;
  assert.equal(await measureSurface({capture:async()=>[a,b,c][n++]}),null);
  assert.equal(n,3);
  await assert.rejects(measureSurface({capture:async()=>a,signal:AbortSignal.abort()}),{name:"AbortError"});
});

test("track a polyline through a turn and growth, never infer an endpoint from a static line",()=>{
  const track=motionTracker(10);
  assert.equal(track([52,53,54],42,0),null);
  assert.equal(track([52,53,54],42,100),null);
  const turn=track([42,52,53,54],18,200);
  assert.deepEqual([turn.head,turn.tail,turn.grew],[42,54,true]);
  const next=track([32,42,52,53],18,350);
  assert.deepEqual([next.head,next.tail,next.period],[32,53,150]);
  assert.equal(track([88,87,86],18,500),null);
});

test("layout memory keeps only validated shape, isolates private windows and survives restart",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"layout-test-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,"priors.json");
  const open=(privateMode=false)=>layoutPriors(file)("app","private title",()=>privateMode);
  await open().save({rows:12,cols:10,threshold:7,stroke:[2,3,4],rect:[2,2,3,4]});
  assert.equal((await open().read()).rows,12);
  assert.equal(await open(true).read(),undefined);
  await open(true).save({rows:23,cols:18,threshold:5});
  assert.equal((await open().read()).rows,12);
  assert.doesNotMatch(await readFile(file,"utf8"),/private title|stroke|rect/);
  assert.equal((await stat(file)).mode&0o777,0o600);
});

test("auto trial announces readiness only after movement confirmed; never repeat a frozen probe", async()=>{
  for(const mode of ["frozen","wrong","confirmed"]){
    const confirmed=mode==="confirmed";
    const events=[],pixel=surface(), saved=[];
    const out=await playLive({args:{board:"auto"},state:{app:"demo"},stats:{},
      read:async()=>({focusedWindowId:"a",windows:[{windowId:"a",title:"demo",bounds:{width:350,height:270}}]}),
      progress:s=>events.push(s),call:async(_,p)=>events.push(p.key),front:async()=>true,
      layoutFor:()=>({read:async()=>null,save:async m=>saved.push(m.rows)}),
      region:async(_,{rect})=>({ok:true,rect,scale:1,pixels:rect[2]===350?pixel:null}),
      policy:trialOnly,
      live:async(_,req,feed)=>{
        assert.deepEqual(req.rect,[32,30,240,200]);
        const frame=async(t,ids)=>{
          const rows=Array.from({length:10},(_,r)=>Array.from({length:12},(_,c)=>ids.includes(12*r+c)?"S":12*r+c===28?"F":".").join(""));
          feed({t,grid:{rows}});
          await wait(2);
        };
        await frame(0,[78,90,102]); await frame(650,[78,90,102]);
        if(mode==="frozen") await frame(2800,[78,90,102]);
        else if(mode==="wrong") await frame(820,[79,78,90]);
        else { await frame(820,[77,78,90]); await frame(990,[76,77,78]); }
        return {ok:true};
      }});
    assert.equal(out.ok,confirmed,out.text);
    if(mode==="wrong") assert.match(out.text,/方向与预期不符/);
    assert.deepEqual(events,["确认操作范围","先试一下","left",...(confirmed?["准备好了"]:[])]);
    assert.equal(saved.length,Number(confirmed));
  }
});

test("a key event cannot immediately overwrite the pointer's trial and readiness messages",async()=>{
  const events=[];
  const p=createPointer({api:"mock",token:"test",fetchImpl:async(_,opts)=>{events.push(...JSON.parse(opts.body));return {ok:true}}});
  for(const text of ["先试一下","准备好了"]){
    p.say("session",text,{window:"w",w:300,h:240},"look");
    p.prepare({sessionId:"session",input:{type:"key",key:"left"}});
    await wait(1);
  }
  assert.deepEqual(events.map(e=>e.text),["先试一下","准备好了"]);
});

test("a cleared instruction panel must reveal one distinct point",()=>{
  const m={...spatialModel(surface()),panel:[.2,.1,.5,.45],target:null,point:-1};
  const sample=points=>revealedPoint(surface({width:240,height:200,x:0,y:0,points}),m);
  assert.equal(sample([28]).point,28);
  for(const points of [[],[28,29],[95]]) assert.equal(sample(points),null);
});

test("probe once under a direction hint, resume only after consistent target and movement",async()=>{
  function covered(x=32,y=30) {
    const px=surface(x?{}:{width:240,height:200,x,y});
    const fill=(left,top,w,h,v)=>{
      for(let j=0;j<h;j++){
        const off=((y+top+j)*px.width+x+left)*3;
        px.data.fill(v,off,off+w*3);
      }
    };
    fill(50,28,140,90,15);
    for(const [a,b] of [[80,62],[105,62],[130,62],[105,37]]) {
      fill(a,b,21,21,145);
      fill(a+8,b+5,4,11,15);
    }
    return px;
  }
  const full=covered(), crop=covered(0,0);
  const clear=points=>surface({width:240,height:200,x:0,y:0,points});
  for(const mode of ["confirmed","disagree","moved"]) {
    const events=[],samples=[full,full,crop,clear([28]),clear([mode==="disagree"?29:28])];
    const out=await playLive({args:{},state:{app:"demo"},stats:{},
      read:async()=>({focusedWindowId:"a",windows:[{windowId:"a",title:"demo",bounds:{width:350,height:270}}]}),
      progress:s=>events.push(s),call:async(_,p)=>events.push(p.key),front:async()=>true,
      region:async(_,{rect})=>({ok:true,rect,scale:1,pixels:samples.shift()}),
      policy:trialOnly,
      live:async(_,req,feed)=>{
        const frame=async(t,ids,d)=>{
          const cells=Array(120).fill(".");
          for(const i of ids) cells[i]="S";
          if(!req.areas) cells[mode==="moved"?29:28]="F";
          const stop=feed({t,grid:{rows:cells.join("").match(/.{12}/g)},areas:{hint:{d}}});
          await wait(1);
          return stop;
        };
        if(req.areas) {
          assert.ok(!req.grid.classes.some(c=>c.k==="F"));
          for(const t of [0,650,700]) await frame(t,[78,90,102],0);
          // 提示区变了：包要求重新看，宿主在下一帧停下连续截屏。
          await frame(750,[78,90,102],.8);
          assert.equal(await frame(760,[78,90,102],.8),true);
        } else {
          assert.ok(req.grid.classes.some(c=>c.k==="F"));
          await frame(820,[77,78,90]);
          await frame(990,[76,77,78]);
        }
        return {ok:true,done:"stop"};
      }});
    assert.equal(out.ok,mode==="confirmed",out.text);
    assert.deepEqual(events,["确认操作范围","先试一下","left",...(out.ok?["准备好了"]:[])]);
  }
});

// 宿主已经开过局（setup 带 started）：静止时量的路径和第一帧对不上是正常的，不因为「校准后目标变了」停下，
// 不再试探开局，看到移动再接手。没带 started 的照旧停（对照）。量盘面那两张之间链动了一格，带 started 时也量得出来。
test("a board the host already started: no stop on the first moved frame, no probe, takes over after motion",async()=>{
  for(const [started,shots] of [[false,[[78,90,102],[78,90,102]]],[true,[[78,90,102],[78,90,102]]],[true,[[78,90,102],[66,78,90]]]]){
    const events=[];
    let n=0;
    const out=await playLive({args:{board:"auto",seconds:2},state:{app:"demo"},stats:{},
      ...(started?{start:{keys:["up"],note:"",started:true}}:{}),
      read:async()=>({focusedWindowId:"a",windows:[{windowId:"a",title:"demo",bounds:{width:350,height:270}}]}),
      progress:s=>events.push(s),call:async(_,p)=>events.push(p.key),front:async()=>true,
      layoutFor:()=>({read:async()=>null,save:async()=>{}}),
      region:async(_,{rect})=>({ok:true,rect,scale:1,pixels:rect[2]===350?surface({line:shots[Math.min(n++,1)]}):null}),
      policy:{liveSpec:STREAM,run:async(m)=>({ok:true,stdout:snake(m)})},
      live:async(_,req,feed)=>{
        const frame=async(t,ids)=>{
          const rows=Array.from({length:10},(_,r)=>Array.from({length:12},(_,c)=>ids.includes(12*r+c)?"S":12*r+c===28?"F":".").join(""));
          feed({t,grid:{rows}});
          await wait(2);
        };
        await frame(0,[66,78,90]); await frame(160,[54,66,78]); await frame(320,[42,54,66]); await frame(480,[30,42,54]);
        return {ok:true};
      }});
    if(!started){
      assert.match(out.text,/校准后发生变化/);
      continue;
    }
    assert.doesNotMatch(out.text,/校准后发生变化|无法稳定确认/,out.text);
    assert.ok(!events.includes("先试一下"),events.join(","));
    assert.ok(events.includes("准备好了"),events.join(","));
  }
});
