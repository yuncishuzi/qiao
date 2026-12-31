// 方格盘面的邻接（可选上下左右环绕）和方向键提示层：surface.mjs、timing.mjs、main.mjs 共用。

export function adjacentCells(i, cols, wrapRows=0) {
  const x=i%cols, n=wrapRows*cols;
  return {
    up: i>=cols ? i-cols : wrapRows ? i+n-cols : -1,
    down: wrapRows && i+cols>=n ? i+cols-n : i+cols,
    left: x ? i-1 : wrapRows ? i+cols-1 : -1,
    right: x+1<cols ? i+1 : wrapRows ? i-cols+1 : -1,
  };
}

export function directionBetween(from,to,cols,wrapRows) {
  const around=adjacentCells(from,cols,wrapRows);
  return Object.keys(around).find(k=>around[k]===to);
}

// Detect a keyboard instruction panel using contrast and keycap geometry.
// No app titles, fixed coordinates, text or color palette. A panel cannot
// authorize a key. The caller must already own the relevant keyboard action.
export function directionPanel(pixels) {
  if (!pixels) return null;
  const { width, height, data, channels } = pixels;
  if (channels !== 3 || !data || data.length !== width * height * 3 || Math.min(width,height) < 48) return null;
  const stride = Math.ceil(Math.max(width,height) / 640);
  const w = Math.floor(width/stride), h = Math.floor(height/stride);
  const light = new Uint8Array(w*h);
  const border = [];
  for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
    const i = (y*width+x)*stride*3;
    const l = (data[i]+2*data[i+1]+data[i+2]) >> 2;
    light[y*w+x] = l;
    if (!x || !y || x===w-1 || y===h-1) border.push(l);
  }
  const base = border.sort((a,b)=>a-b)[border.length>>1];
  const mask = light.map(l=>Number(Math.abs(l-base)>70));
  const visited = new Uint8Array(w*h);
  const stack = new Int32Array(w*h);
  const panels = [], caps = [];
  for (let i=0; i<mask.length; i++) {
    if (visited[i]) continue;
    const value = mask[i];
    let n=0, size=0, left=w, right=0, top=h, bottom=0;
    const add = p => {
      if (!visited[p] && mask[p]===value) { visited[p]=1; stack[n++]=p; }
    };
    add(i);
    while (n) {
      const p=stack[--n], x=p%w, y=Math.floor(p/w);
      left=Math.min(left,x); right=Math.max(right,x);
      top=Math.min(top,y); bottom=Math.max(bottom,y);
      size++;
      if (x) add(p-1);
      if (x+1<w) add(p+1);
      if (y) add(p-w);
      if (y+1<h) add(p+w);
    }
    if (!left || !top || right===w-1 || bottom===h-1) continue;
    const a=right-left+1, b=bottom-top+1, fill=size/(a*b);
    if (value && a>=24 && b>=18 && a*b>=w*h*.015 && a*b<w*h*.55 && fill>.46 && fill<.95)
      panels.push({left,top,right,bottom});
    if (!value && a>=6 && b>=6 && a/b>.72 && a/b<1.4 && fill>.56 && fill<.99)
      caps.push({x:(left+right)/2,y:(top+bottom)/2,s:(a+b)/2});
    if (caps.length>100 || panels.length>10) return null;
  }
  const found = [];
  for (const {left,top,right,bottom} of panels) {
    const keys = caps.filter(k=>k.s>(bottom-top)*.14 && k.x>left && k.x<right && k.y>top && k.y<bottom);
    if (keys.length !== 4) continue;
    // Standard inverted-T layout. Reject ordinary button rows and dialogs.
    const match = keys.some(({x,y,s}) => [[-1,0],[1,0],[0,-1]].every(([dx,dy]) =>
      keys.some(k=>Math.abs(k.s/s-1)<.25 && Math.abs((k.x-x)/s-dx)<.38 && Math.abs((k.y-y)/s-dy)<.38)));
    if (match) found.push([left/w,top/h,(right-left+1)/w,(bottom-top+1)/h]);
  }
  return found.length===1 ? found[0] : null;
}

// A covered cell is unavailable, never inferred empty. Discard the mask
// when the measured panel changes, even if the surrounding grid is static.
export function hintLayer(pixels, width, height) {
  const panel = directionPanel(pixels);
  if (!panel) return null;
  const [x,y,w,h] = panel;
  let active = true;
  return {
    areas: [{name:"hint", b:panel.map((v,i)=>v*(i%2 ? height : width))}],
    apply(frame, rows, blocked) {
      if (!(frame.areas?.hint?.d < .08)) active=false;
      if (!active) return rows;
      return rows.map((row,r)=> (r+1)/rows.length<=y || r/rows.length>=y+h ? row :
        [...row].map((v,c)=>(c+1)/row.length>x && c/row.length<x+w ? blocked : v).join(""));
    },
  };
}

// Only an already authorized keyboard task may supply a candidate. Require a
// stable view before allowing its initial input and never send that input twice.
export function initialInput() {
  let first, since, sent = false;
  return (stamp, time, propose) => {
    if (sent || !Number.isFinite(time)) return;
    if (first !== stamp) { first = stamp; since = time; return; }
    if (time - since < 600 || !propose) return;
    const key = propose();
    if (!["left","right","up","down"].includes(key)) return;
    sent = true;
    return key;
  };
}
