import { adjacentCells, directionPanel } from "./board.mjs";
// Recover periodic surface geometry from voting scan lines. All distances
// are measured from this surface. No absolute positions or known palette.

const distance = (a,b) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);
const median = a => a.sort((x,y)=>x-y)[a.length>>1];
const color = samples => [0,1,2].map(k=>median(samples.map(s=>s[k])));

export function axis({width,height,data}, vertical, threshold) {
  const length = vertical ? height : width, across = vertical ? width : height;
  const delta = vertical ? width*3 : 3;
  const votes = new Map();
  for (let k=2; k<across; k+=Math.max(3,Math.floor(across/240))) {
    let edges=[0], peak=0;
    for (let j=1, i=(vertical?k:k*width)*3+delta; j<length; j++, i+=delta) {
      const diff = Math.max(Math.abs(data[i]-data[i-delta]), Math.abs(data[i+1]-data[i-delta+1]), Math.abs(data[i+2]-data[i-delta+2]));
      if (diff<threshold) continue;
      if (j-edges.at(-1)>3) { edges.push(j); peak=diff; }
      else if (diff>peak && edges.length>1) { edges[edges.length-1]=j; peak=diff; }
    }
    if (length-edges.at(-1)>3) edges.push(length);
    for (let a=0; a+5<edges.length; a++) {
      const pitch=edges[a+1]-edges[a];
      if (pitch<8 || pitch>180) continue;
      let b=a+1;
      while (b+1<edges.length && Math.abs(edges[b+1]-edges[b]-pitch)<=2) b++;
      if (b-a<5) continue;
      const count=b-a, start=edges[a], end=edges[b];
      const step=(end-start)/count;
      if (count<=64 && edges.slice(a,b+1).every((x,i)=>Math.abs(x-start-i*step)<=2)) {
        const key=[start,end,count].join("/");
        const v=votes.get(key) ?? {start,end,count,step,n:0,innerStart:edges[a+1],innerEnd:edges[b-1]};
        v.n++;
        votes.set(key,v);
      }
      a=b-1;
    }
  }
  const ranked = [...votes.values()].filter(v=>v.n>=3).sort((a,b)=>b.n-a.n).slice(0,12);
  return ranked.filter((v,i)=>!ranked.slice(0,i).some(p=>p.start<=v.start+2 &&
    p.end>=v.end-2 && Math.abs(p.step-v.step)<1)).slice(0,4);
}

function crop(px, [x,y,w,h]) {
  const data = new Uint8Array(w*h*3);
  for(let r=0;r<h;r++) {
    const i=((y+r)*px.width+x)*3;
    data.set(px.data.subarray(i,i+3*w),r*w*3);
  }
  return {width:w,height:h,channels:3,data};
}

// Return an ordered open polyline only if there is exactly one simple path
// (up to reversal). Touching segments need the temporal tracker to disambiguate.
export function polyline(cells, cols, wrapRows=0) {
  const set = new Set(cells);
  if (set.size!==cells.length || cells.length<2) return null;
  const neighbors = i => [...new Set(Object.values(adjacentCells(i,cols,wrapRows)))].filter(j=>set.has(j));
  const ends=cells.filter(i=>neighbors(i).length===1);
  if (ends.length!==2) return null;
  const path=[ends[0]];
  while (path.length<cells.length) {
    const next=neighbors(path.at(-1)).filter(i=>i!==path.at(-2));
    if (next.length!==1) return null;
    path.push(next[0]);
  }
  return path.at(-1)===ends[1] ? path : null;
}

// Window padding can be exactly one unit wide. Exclude a uniform edge
// strip only when the next strip has a repeated alternating pattern.
function trimMargin(px, axis, cross, vertical) {
  let {start,end,step,count}=axis;
  function varies(at) {
    const samples=[];
    for(let k=0;k<cross.count;k++){
      const across=Math.floor(cross.start+(k+.5)*cross.step);
      const along=Math.floor(at);
      const i=(vertical ? along*px.width+across : across*px.width+along)*3;
      samples.push([px.data[i],px.data[i+1],px.data[i+2]]);
    }
    return samples.slice(1).filter((s,i)=>distance(s,samples[i])>=7).length>=cross.count*.5;
  }
  if(start===0 && !varies(start+step*.5) && varies(start+step*1.5)) { start=axis.innerStart;count--; }
  if(end===(vertical?px.height:px.width) && !varies(end-step*.5) && varies(end-step*1.5)) { end=axis.innerEnd;count--; }
  return {start,end,count,step:(end-start)/count};
}

function measure(px,x,y,wrap) {
  x=trimMargin(px,x,y,false);
  y=trimMargin(px,y,x,true);
  if(Math.min(x.count,y.count)<5) return null;
  const cols=x.count, rows=y.count, rect=[x.start,y.start,x.end-x.start,y.end-y.start];
  const panel=directionPanel(crop(px,rect));
  const cells=[], backgrounds=[[],[]];
  for(let r=0;r<rows;r++) for(let c=0;c<cols;c++) {
    if(panel && (c+1)/cols>panel[0] && c/cols<panel[0]+panel[2] &&
       (r+1)/rows>panel[1] && r/rows<panel[1]+panel[3]) continue;
    const samples=[];
    for(const dy of [.3,.5,.7]) for(const dx of [.3,.5,.7]) {
      const i=(Math.floor(y.start+(r+dy)*y.step)*px.width+Math.floor(x.start+(c+dx)*x.step))*3;
      samples.push([px.data[i],px.data[i+1],px.data[i+2]]);
    }
    const rgb=color(samples), parity=(c+r)%2;
    backgrounds[parity].push(rgb);
    cells.push({rgb,parity,samples,id:r*cols+c});
  }
  if (cells.length<rows*cols*.6) return null;
  const base=backgrounds.map(color);
  if (distance(...base)<7) return null;
  const groups=[];
  let aligned=0;
  for(const a of cells) {
    const d=distance(base[a.parity],a.rgb);
    if (d<32) {
      if (d<distance(base[1-a.parity],a.rgb)) aligned++;
      continue;
    }
    if (Math.min(...base.map(b=>distance(a.rgb,b)))<65) return null;
    let g=groups.find(g=>distance(g[0].rgb,a.rgb)<48);
    if (!g) { g=[]; groups.push(g); }
    g.push(a);
    if(groups.length>2) return null;
  }
  const partial = !!panel && groups.length===1 && groups[0].length>=2;
  if(aligned<cells.length*.7 || (!partial && groups.length!==2)) return null;
  if (partial) groups.push([]);
  const [point,line]=groups.sort((a,b)=>a.length-b.length);
  if((!partial && point.length!==1) || line.length<2) return null;
  const path=polyline(line.map(a=>a.id),cols,wrap?rows:0);
  const stroke=color(line.map(a=>a.rgb)), target=point[0]?.rgb ?? null;
  if(!path || (target && distance(stroke,target)<75)) return null;
  // Check that each inferred class survives the live reader's majority vote.
  const palette=target ? [...base,stroke,target] : [...base,stroke];
  for(const a of cells) {
    const expected=line.includes(a)?2:point.includes(a)?3:0;
    const matches=a.samples.filter(s=>{
      const ds=palette.map(p=>distance(p,s)), min=Math.min(...ds);
      const best=ds.indexOf(min);
      return min<=60 && (best<2?0:best)===expected;
    });
    if(matches.length<5) return null;
  }
  return {rect,rows,cols,path,point:point[0]?.id ?? -1,base,stroke,target,panel};
}

export function spatialModel(px, threshold=7, prior, wrap=false) {
  if(!px || px.channels!==3 || px.data?.length!==px.width*px.height*3 || Math.max(px.width,px.height)>4096) return null;
  const xs=axis(px,false,threshold), ys=axis(px,true,threshold);
  const fits=[];
  for(const x of xs) for(const y of ys) {
    if(Math.abs(x.step-y.step)>1.5) continue;
    const fit=measure(px,x,y,wrap);
    if(fit) fits.push(fit);
  }
  if(fits.length===1) return fits[0];
  if(prior && fits.length>1) {
    const same=fits.filter(f=>f.rows===prior.rows && f.cols===prior.cols);
    if(same.length===1 && fits.every(f=>Math.abs(f.rect[0]-same[0].rect[0])<=2 && Math.abs(f.rect[1]-same[0].rect[1])<=2)) return same[0];
  }
  return null;
}

// A new leading endpoint must extend the previous line by one step. An
// unchanged tail is consistent with growth only at the previous target.
export function motionTracker(cols,wrapRows=0) {
  let previous, lastTime, head, period;
  // .wrap(rows)：中途认出四边相通，之后按环绕连链。
  return Object.assign((cells, point, time) => {
    const path=polyline(cells,cols,wrapRows);
    if (!path) return null;
    const current={path,point};
    const prev=previous;
    if (!prev) { previous=current; return null; }
    const added=path.filter(p=>!prev.path.includes(p));
    if (!added.length) return null;
    if (added.length!==1 || ![path[0],path.at(-1)].includes(added[0])) return null;
    if (path[0]!==added[0]) path.reverse();
    const before=prev.path[0]===path[1] ? prev.path : [...prev.path].reverse();
    const grew=added[0]===prev.point;
    if (path.length!==before.length+Number(grew) || !path.slice(1).every((v,i)=>v===before[i]) ||
        (head!=null && head!==path[1])) return null;
    previous=current;
    head=path[0];
    if (lastTime!=null && time>lastTime) period=period==null?time-lastTime:.75*period+.25*(time-lastTime);
    lastTime=time;
    return {path,head,tail:path.at(-1),point,grew,period};
  }, { wrap: (rows) => { wrapRows=rows; } });
}

// Compare independent measurements. Retry a noisy sample at most twice.
// A stored shape can rank candidates but never bypass current evidence.
export async function measureSurface({capture, signal, prior, retry, wrap}) {
  let prev;
  const levels=[...new Set([prior?.threshold,7,5,10].filter(n=>[5,7,10].includes(n)))];
  for(let i=0;i<3;i++) {
    signal?.throwIfAborted();
    if (i===2) retry?.();
    const pixels=await capture();
    signal?.throwIfAborted();
    const m=spatialModel(pixels, levels[i], prior, wrap);
    if (!m) continue;
    if (prev && m.rows===prev.rows && m.cols===prev.cols &&
        m.rect.every((v,j)=>Math.abs(v-prev.rect[j])<=2) &&
        distance(m.stroke,prev.stroke)<36 && ((!m.target && !prev.target) || (m.target && prev.target && distance(m.target,prev.target)<36)) &&
        m.point===prev.point && m.path.join()===prev.path.join())
      return {...m,threshold:prev.threshold};
    prev={...m,threshold:levels[i]};
  }
  return null;
}

// When an instruction layer clears, require two independent observations of
// a single newly visible point. Never infer its color from the dimmed panel.
export function revealedPoint(px, model) {
  if (!px || px.channels!==3 || px.data?.length!==px.width*px.height*3 || !model.panel || directionPanel(px)) return null;
  const {rows,cols,base,stroke,panel:[x,y,w,h]}=model;
  let result=null;
  for(let r=0;r<rows;r++) for(let c=0;c<cols;c++) {
    if ((c+1)/cols<=x || c/cols>=x+w || (r+1)/rows<=y || r/rows>=y+h) continue;
    const samples=[];
    for(const dy of [.3,.5,.7]) for(const dx of [.3,.5,.7]) {
      const i=(Math.floor((r+dy)*px.height/rows)*px.width+Math.floor((c+dx)*px.width/cols))*3;
      samples.push([px.data[i],px.data[i+1],px.data[i+2]]);
    }
    const rgb=color(samples);
    if ([...base,stroke].some(b=>distance(rgb,b)<65)) continue;
    if (result || samples.filter(s=>distance(s,rgb)<=60).length<5) return null;
    result={point:r*cols+c,rgb};
  }
  return result;
}
