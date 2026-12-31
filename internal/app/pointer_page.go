package app

// pointerPageHTML is the panel's page (pointer_overlay.go). Go calls
// window.qp(frame) for every event; positions are in the panel, in points.
//
// Look: design scheme A (kb design/qiao-cua-pointer/指针样式.html, user 12-17)
// in black and white: the arrow and the pill share a colour, white in light
// mode and black in dark mode.
// The pill starts with a small icon for the kind of step (keys, drawing, looking,
// done); a click step has none, so the pill shows no second arrow (user
// 12-17). A click presses the arrow in and sends out a ripple.
//
// - op: the pointer glides to (x, y). A short hop (a drawing's next point)
//   follows at once so the pointer trails the stroke; a longer one eases over
//   ~0.3 s. click adds a ripple; drag glides on to (toX, toY).
// - say: the pill shows text (what is being done now), with frame.icon. Each
//   text stays at least 1.2 s (longer for longer text, 3 s at most); texts
//   that come meanwhile wait, and only the newest is shown (user 12-21).
// - think: while the model reads what it got back and works out the next
//   step, the pill keeps changing its words so the pointer feels alive (user
//   12-18: 「在看」 all the time did not fit): a looking word, then two thinking
//   words, again and again, each picked at random from its list (never the
//   one just shown), every 3–4 s (user 12-21: 1.5–2.4 s read as too fast;
//   each stays 1.2 s at least before a step's words), with a still sparkle; the arrow breathes
//   a little. A think with text (「正在打开微信」) shows just that text.
// - done: how the turn ended, in a word (user 12-18: the result itself is in
//   the quick box and in Qiao, not on the pointer): 「做完了」 with a green
//   check when there is no text; frame.text 「停下了」 (icon stopped, a plain
//   stop mark) or 「没做成」 (icon failed, a red warning). A longer text still
//   wraps to three lines, up to 320 px (the panel around the arrow is narrow:
//   left to itself a wrapping pill shrank to three characters a line). Then
//   the pointer fades (the shell hides the panel). While the quick box
//   listens hands-free a turn done well comes as frame.text 「在听」 (icon
//   listen, pointerEndWhileListening): just the word, no check (user 12-21:
//   no 「做完了」 over and over while talking to it).
// - jump: the panel moved to another screen; the next place is not animated.
// - reset: another session took the pointer; words still waiting are dropped.
//
// Icons are Phosphor (MIT) from Iconify, bodies unchanged:
// ph:navigation-arrow-fill (the arrow, 22 px; its tip is at 41,41 of 256),
// ph:keyboard-fill, ph:pencil-simple-fill, ph:sparkle-fill,
// ph:check-circle-fill.
const pointerPageHTML = `<!doctype html>
<html><head><meta charset="utf-8">
<style>
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:transparent;pointer-events:none;
  font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Segoe UI","Microsoft YaHei",sans-serif;-webkit-user-select:none;user-select:none}
/* The arrow and the pill share a colour and follow the system (user 12-17):
   light mode a white arrow (thin dark edge) and a white pill; dark mode a
   black arrow (thin white edge) and a black pill. */
:root{--arrow:#fff;--edge:rgba(0,0,0,.7);--glow:rgba(124,108,240,.42);--edge-shadow:rgba(0,0,0,.3);--pill:#fff;--pill-ink:#1d1d1f;
  --pill-line:rgba(0,0,0,.08);--pill-shadow:rgba(20,20,40,.22);--icon:#5b5bd6;--ok:#22a06b;--bad:#d33a35;--ring:rgba(0,0,0,.55);--ring-fill:rgba(0,0,0,.12)}
@media (prefers-color-scheme: dark){:root{--arrow:#111113;--edge:#fff;--glow:rgba(140,124,255,.55);--edge-shadow:rgba(0,0,0,.6);--pill:#1c1c1e;--pill-ink:#f5f5f7;
  --pill-line:rgba(255,255,255,.14);--pill-shadow:rgba(0,0,0,.55);--icon:#9b98ff;--ok:#3fcf8e;--bad:#ff6b70;--ring:rgba(255,255,255,.7);--ring-fill:rgba(255,255,255,.16)}}
#p{position:absolute;left:0;top:0;opacity:0;transition:opacity .25s ease;will-change:transform}
#p.on{opacity:1}
#arrow{position:absolute;left:-3.5px;top:-3.5px;width:22px;height:22px;color:var(--arrow);transform-origin:3.5px 3.5px;
  filter:drop-shadow(0 0 1.4px var(--edge)) drop-shadow(0 0 .9px var(--edge)) drop-shadow(0 2px 4px var(--edge-shadow))}
/* The edge is a soft halo, as the first pointer had (user 12-17: a drawn
   stroke looked jagged on the dark arrow). */
/* a faint purple glow at the tip */
#glow{position:absolute;left:-13px;top:-13px;width:26px;height:26px;border-radius:50%;
  background:radial-gradient(circle,var(--glow) 0%,rgba(124,108,240,0) 70%)}
#p.think #glow{animation:glow 1.8s ease-in-out infinite}
@keyframes glow{0%,100%{opacity:.6;transform:scale(.9)}50%{opacity:1;transform:scale(1.25)}}
#p.think #arrow{animation:breathe 1.8s ease-in-out infinite}
@keyframes breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.1)}}
.ripple{position:absolute;left:0;top:0;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;
  background:var(--ring-fill);border:2px solid var(--ring);animation:ripple .6s ease-out forwards}
@keyframes ripple{from{transform:scale(.3);opacity:1}to{transform:scale(3.6);opacity:0}}
#p.press #arrow{animation:press .26s ease-out}
@keyframes press{0%{transform:scale(1)}35%{transform:scale(.78)}100%{transform:scale(1)}}
#b{position:absolute;left:16px;top:18px;max-width:340px;display:flex;align-items:center;gap:6px;
  padding:5px 11px 5px 9px;border-radius:999px;background:var(--pill);color:var(--pill-ink);font-size:13px;line-height:18px;
  border:1px solid var(--pill-line);box-shadow:0 1px 0 rgba(0,0,0,.04),0 4px 14px var(--pill-shadow);
  opacity:0;transform:translateY(3px);transition:opacity .18s ease,transform .18s ease}
#b.on{opacity:1;transform:none}
#b svg{width:14px;height:14px;flex:none;color:var(--icon)}
#p.done #b svg{color:var(--ok)}
#p.done #b.stopped svg{color:var(--icon)}
#p.done #b.failed svg{color:var(--bad)}
#b .t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#b.long{width:max-content;max-width:320px;border-radius:12px;align-items:flex-start}
#b.long svg{margin-top:2px}
#b.long .t{white-space:normal;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical}
#p.flipx #b{left:auto;right:12px}
#p.flipy #b{top:auto;bottom:16px}
#b .dots::after{content:"";display:inline-block;width:1.2em;text-align:left;animation:dots 1.2s steps(4,end) infinite}
@keyframes dots{0%{content:""}25%{content:"."}50%{content:".."}75%{content:"..."}}
</style></head>
<body>
<div id="p"><div id="glow"></div>
<svg id="arrow" viewBox="0 0 256 256" aria-hidden="true"><path fill="currentColor" d="M248 121.58a15.76 15.76 0 0 1-11.29 15l-.2.06l-78 21.84l-21.84 78l-.06.2a15.77 15.77 0 0 1-15 11.29h-.3a15.77 15.77 0 0 1-15.07-10.67L41 61.41a1 1 0 0 1-.05-.16a16 16 0 0 1 20.3-20.35l.16.05l175.92 65.26A15.78 15.78 0 0 1 248 121.58"/></svg>
<div id="b"></div></div>
<script>
(function(){
  var ICON={
    key:'<path fill="currentColor" d="M224 48H32a16 16 0 0 0-16 16v128a16 16 0 0 0 16 16h192a16 16 0 0 0 16-16V64a16 16 0 0 0-16-16M64 168H48a8 8 0 0 1 0-16h16a8 8 0 0 1 0 16m96 0H96a8 8 0 0 1 0-16h64a8 8 0 0 1 0 16m48 0h-16a8 8 0 0 1 0-16h16a8 8 0 0 1 0 16m0-32H48a8 8 0 0 1 0-16h160a8 8 0 0 1 0 16m0-32H48a8 8 0 0 1 0-16h160a8 8 0 0 1 0 16"/>',
    pen:'<path fill="currentColor" d="m227.31 73.37l-44.68-44.69a16 16 0 0 0-22.63 0L36.69 152A15.86 15.86 0 0 0 32 163.31V208a16 16 0 0 0 16 16h44.69a15.86 15.86 0 0 0 11.31-4.69L227.31 96a16 16 0 0 0 0-22.63M192 108.68L147.31 64l24-24L216 84.68Z"/>',
    look:'<path fill="currentColor" d="M208 144a15.78 15.78 0 0 1-10.42 14.94L146 178l-19 51.62a15.92 15.92 0 0 1-29.88 0L78 178l-51.62-19a15.92 15.92 0 0 1 0-29.88L78 110l19-51.62a15.92 15.92 0 0 1 29.88 0L146 110l51.62 19A15.78 15.78 0 0 1 208 144m-56-96h16v16a8 8 0 0 0 16 0V48h16a8 8 0 0 0 0-16h-16V16a8 8 0 0 0-16 0v16h-16a8 8 0 0 0 0 16m88 32h-8v-8a8 8 0 0 0-16 0v8h-8a8 8 0 0 0 0 16h8v8a8 8 0 0 0 16 0v-8h8a8 8 0 0 0 0-16"/>',
    done:'<path fill="currentColor" d="M128 24a104 104 0 1 0 104 104A104.11 104.11 0 0 0 128 24m45.66 85.66l-56 56a8 8 0 0 1-11.32 0l-24-24a8 8 0 0 1 11.32-11.32L112 148.69l50.34-50.35a8 8 0 0 1 11.32 11.32"/>',
    stopped:'<path fill="currentColor" d="M128 24a104 104 0 1 0 104 104A104.11 104.11 0 0 0 128 24m32 132a4 4 0 0 1-4 4h-56a4 4 0 0 1-4-4v-56a4 4 0 0 1 4-4h56a4 4 0 0 1 4 4Z"/>',
    failed:'<path fill="currentColor" d="M128 24a104 104 0 1 0 104 104A104.11 104.11 0 0 0 128 24m-8 56a8 8 0 0 1 16 0v56a8 8 0 0 1-16 0Zm8 104a12 12 0 1 1 12-12a12 12 0 0 1-12 12"/>'
  };
  var p=document.getElementById('p'), b=document.getElementById('b');
  var x=null, y=null, jump=true, doneTimer=0, dragTimer=0, thinkTimer=0, icon='';
  // Step words stay long enough to read (user 12-21: a batch sent four in one
  // second and each flashed by): at least 1.2 s, 60 ms more a character, 3 s
  // at most. What comes meanwhile waits, and only the newest: the pointer
  // itself moves at once, the words follow. Thinking words start once the
  // step words have had their time.
  var shownAt=0, holdMs=0, paceTimer=0, pend=null, thinking=false;
  function holdFor(text){ return Math.min(3000, 1200 + Array.from(text).length*60); }
  function unpace(){ clearTimeout(paceTimer); pend=null; thinking=false; shownAt=0; holdMs=0; }
  function pump(){
    clearTimeout(paceTimer);
    if(!pend && !thinking) return;
    var wait = shownAt + holdMs - Date.now();
    if(wait > 0){ paceTimer=setTimeout(pump, wait); return; }
    if(pend){
      var s=pend; pend=null;
      say(s.text, s.kind, s.dots);
      shownAt=Date.now(); holdMs=holdFor(s.text);
      if(thinking) paceTimer=setTimeout(pump, holdMs);
      return;
    }
    if(thinking){ thinking=false; think(); }
  }
  function step(text, kind, dots){ pend={text:text, kind:kind, dots:dots}; pump(); }
  // The pill's words while the model works out the next step (user 12-18: more of them, so the pointer feels alive).
  var LOOKING=['看一看','瞧一瞧','读一读','瞅一眼','看看这儿'];
  var THINKING=['想一想','琢磨一下','理一理','捋一捋','盘算一下','让我想想','研究一下','嗯'];
  function think(){
    var k=0, last='';
    var next=function(){
      var list = k%3===0 ? LOOKING : THINKING, w;
      do { w = list[Math.floor(Math.random()*list.length)]; } while (w===last && list.length>1);
      last=w; k++;
      say(w, 'look', true);
      // A thinking word is read too: the next step's words wait 1.2 s for it.
      shownAt=Date.now(); holdMs=1200;
      thinkTimer=setTimeout(next, 3000 + Math.random()*1000);
    };
    next();
  }
  function edges(){
    var w=window.innerWidth, h=window.innerHeight;
    p.classList.toggle('flipx', x!==null && x > w-360);
    p.classList.toggle('flipy', y!==null && y > h-70);
  }
  function go(nx, ny, ms){
    var far = x===null || jump ? 0 : Math.hypot(nx-x, ny-y);
    var t = ms!==undefined ? ms : (jump||x===null ? 0 : far < 48 ? 60 : Math.min(420, 180 + far*0.25));
    p.style.transition = 'opacity .25s ease, transform ' + t + 'ms ' + (far < 48 ? 'linear' : 'cubic-bezier(.2,.8,.2,1)');
    p.style.transform = 'translate(' + nx + 'px,' + ny + 'px)';
    x=nx; y=ny; jump=false; edges();
    return t;
  }
  function say(text, kind, dots){
    b.textContent='';
    if(!text){ b.classList.remove('on'); return; }
    var s=document.createElementNS('http://www.w3.org/2000/svg','svg');
    if(ICON[kind]){ s.setAttribute('viewBox','0 0 256 256'); s.innerHTML=ICON[kind]; b.appendChild(s); }
    var t=document.createElement('span'); t.className='t'; t.textContent=text;
    if(dots){ var d=document.createElement('span'); d.className='dots'; t.appendChild(d); }
    b.appendChild(t);
    b.classList.add('on');
  }
  function ripple(){
    var r=document.createElement('div'); r.className='ripple'; p.appendChild(r);
    setTimeout(function(){ r.remove(); }, 700);
    p.classList.remove('press'); void p.offsetWidth; p.classList.add('press');
    setTimeout(function(){ p.classList.remove('press'); }, 260);
  }
  window.qp=function(f){
    clearTimeout(doneTimer);
    if(f.kind==='jump'){ jump=true; return; }
    clearTimeout(thinkTimer);
    b.classList.remove('long','stopped','failed','listen');
    // The shell is hiding the panel: stop the word timer too (it kept rewriting a hidden page).
    if(f.kind==='hide'){ unpace(); p.classList.remove('think','done','on'); say(''); return; }
    // Another session took the pointer: words still waiting were the last one's.
    if(f.kind==='reset'){ unpace(); return; }
    if(f.kind==='done'){
      unpace();
      p.classList.remove('think'); p.classList.add('done');
      var end = f.icon==='stopped' || f.icon==='failed' || f.icon==='listen' ? f.icon : 'done';
      if(end!=='done') b.classList.add(end);
      if(f.text && Array.from(f.text).length > 12) b.classList.add('long');
      say(f.text || '做完了', end);
      // Longer text stays longer (the shell's pointerDoneHold keeps the panel a little past this).
      var hold = f.text ? Math.min(6000, 2200 + Array.from(f.text).length*90) : 1600;
      doneTimer=setTimeout(function(){ p.classList.remove('on'); say(''); }, hold);
      return;
    }
    p.classList.remove('done');
    if(f.kind==='think'){
      p.classList.add('think'); if(x!==null) p.classList.add('on');
      if(f.text){ thinking=false; step(f.text, 'look', true); return; }
      thinking=true; pump();
      return;
    }
    thinking=false;
    p.classList.remove('think');
    if(typeof f.x==='number' && typeof f.y==='number'){
      clearTimeout(dragTimer);
      var t=go(f.x, f.y);
      p.classList.add('on');
      if(f.gesture==='click') setTimeout(ripple, t);
      if(f.gesture==='drag' && typeof f.toX==='number'){
        dragTimer=setTimeout(function(){ ripple(); go(f.toX, f.toY, 400); }, t);
      }
    }
    if(f.icon) icon=f.icon;
    if(f.text) step(f.text, icon, false);
  };
  // This page has no Wails runtime, and Wails holds every ExecJS until a page
  // says "wails:runtime:ready" (12-17: the pointer never drew, every frame
  // stayed queued). Say it here, the way the runtime would.
  try {
    if (window.chrome && window.chrome.webview && window.chrome.webview.postMessage) window.chrome.webview.postMessage('wails:runtime:ready');
    else if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.external) window.webkit.messageHandlers.external.postMessage('wails:runtime:ready');
  } catch (e) {}
})();
</script></body></html>`
