package app

// quickPageHTML is the quick box (quick.go): a frosted pill at the bottom
// middle of the screen (user 2026-12-18, after Skydive's 「Control
// computer」 pill) — type, or talk with the mic (or by holding the shortcut);
// focused it gets an accent ring and a close button at its top-left. While
// a request is worked on the edge breathes and a shine runs over the words
// the user said or typed (just them, user 12-21);
// how it ended (done, failed, stopped) grows out of the pill itself into a
// card. A question, or a word about the microphone, shows in a bubble above
// it. Colours, type and controls are qiao-ui's (its tokens.css and
// components.css are put in where /*qiao-ui*/ stands, quickPage): the accent
// is the palette picked in 设置 → 外观, light or dark follows the system. The page talks
// only to the loopback endpoint that served it: events in over
// /quick/events, what the user typed or said out to /quick/submit, and its
// own size to /quick/size (the window is kept just around the pill).
// Icons: lucide:mic, lucide:x (Iconify, ISC); ph:stop-fill, ph:check-circle-fill,
// ph:warning-circle-fill (Iconify, MIT).
const quickPageHTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Qiao</title>
<script>(function(){var m=matchMedia('(prefers-color-scheme: dark)');function s(){document.documentElement.setAttribute('data-qu-mode',m.matches?'dark':'light')}s();m.addEventListener('change',s)})()</script>
<style>
/*qiao-ui*/
:root{
  --pill-glass:color-mix(in srgb,var(--qu-surface-2) 90%,transparent); --pill-edge:var(--qu-border);
  --pill-shadow:0 6px 20px rgba(0,0,0,.13),0 1px 3px rgba(0,0,0,.06),inset 0 1px 0 rgba(255,255,255,.35);
}
[data-qu-mode="dark"]{ --pill-glass:color-mix(in srgb,var(--qu-surface-2) 94%,transparent);
  --pill-shadow:0 6px 20px rgba(0,0,0,.36),0 1px 3px rgba(0,0,0,.2),inset 0 1px 0 rgba(255,255,255,.06); }
*{box-sizing:border-box}
html,body{margin:0;background:transparent;overflow:hidden;-webkit-user-select:none;user-select:none}
/* the window is kept just around #wrap; growing, it grows upward (quick.go resize). Its padding is the room --pill-shadow
   fades out in: less, and the window's edge cuts the shadow (a hard line on white). The bottom one goes with quickBottomGap. */
body{height:100vh;display:flex;align-items:flex-end;justify-content:center}
/* dragged to the upper half of the screen (quick_spot.go): it grows downward, the pill stays on top */
body.top{align-items:flex-start}
body.top #wrap{flex-direction:column-reverse}
body.dragging,body.dragging *{cursor:grabbing!important}
#wrap{display:inline-flex;flex-direction:column;align-items:center;gap:8px;padding:16px 24px 28px}
.glass{background:var(--pill-glass);border:1px solid var(--pill-edge);box-shadow:var(--pill-shadow)}
/* two sizes, none in between (user 12-22): a short line said at once is a small tag just around it (tip); all else is 360
   from the start, more words only wrap and grow it upward, then scroll: never wider and wider as they come */
#bubble{display:none;width:360px;border-radius:19px;padding:8px 16px;font-size:13px;line-height:20px}
#bubble.tip{width:max-content;max-width:360px;border-radius:14px;padding:4px 12px;font-size:12px;line-height:18px}
#bubble.tip.act{border-radius:19px;padding:5px 6px 5px 14px}
#bubble.asking{padding:16px;font-size:14px;line-height:22px}
#bubble.show{display:block}
/* what is done in her own chat (user 12-23): how each goes, who does what; or how one ended, with what to do about it */
#desk{display:none;width:360px;border-radius:19px;padding:10px 12px;font-size:13px;line-height:20px;max-height:340px;overflow:auto}
#desk.show{display:block}
/* how the key is used, once, the first time the box opens (user 12-30) */
#guide{display:none;width:360px;border-radius:19px;padding:14px 16px;font-size:13px;line-height:20px}
#guide.show{display:block}
#guide .head{font-weight:var(--qu-fw-medium)}
#guide .key{display:inline-block;margin:0 4px;padding:0 7px;border:1px solid var(--qu-border-strong);border-radius:6px;font-size:12px;line-height:20px}
#guide .way{display:flex;gap:12px;margin-top:6px}
#guide .way>b{flex:none;width:56px;font-weight:var(--qu-fw-medium)}
#guide .way>span{color:var(--qu-muted)}
#guide .acts{display:flex;justify-content:flex-end;margin-top:10px}
#desk .title{padding:2px 6px 4px;font-weight:var(--qu-fw-medium)}
#desk .line{box-sizing:border-box;display:flex;align-items:center;justify-content:flex-start;gap:8px;width:100%;min-height:34px;padding:6px;border-radius:10px}
#desk .line:hover{background:var(--qu-hover)}
#desk .name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#desk .state{flex:none;display:flex;align-items:center;gap:6px;color:var(--qu-muted);font-size:12px}
.spin{flex:none;width:12px;height:12px;box-sizing:border-box;border:2px solid var(--qu-border-strong);border-top-color:var(--qu-primary);border-radius:50%;animation:leadturn .9s linear infinite}
#desk .end{display:flex;gap:8px;padding:2px}
#desk .end>i{flex:none;display:block;width:16px;height:16px;margin-top:2px;color:var(--qu-ok-text)}
#desk .end>i.bad{color:var(--qu-danger-text)}
#desk .end>i.stop{color:var(--qu-subtle)}
#desk .said{white-space:pre-wrap;word-break:break-word;-webkit-user-select:text;user-select:text}
#desk .acts{display:flex;gap:8px;margin:10px 0 2px 26px}
.face{flex:none;width:20px;height:20px;border-radius:50%;object-fit:cover;background:var(--qu-hover)}
#faces{display:none;flex:none;align-items:center;font-size:12px;color:var(--qu-muted)}
#pill.job #faces.show{display:flex}
#faces .face{box-shadow:0 0 0 2px var(--qu-surface-2)}
#faces .face+.face{margin-left:-6px}
#behind{display:none;flex:none;align-items:center;gap:3px;height:28px;padding:0 5px;border-radius:8px;font-size:12px;color:var(--qu-muted);font-variant-numeric:tabular-nums}
#behind.show{display:inline-flex}
#behind:hover{color:var(--qu-fg);background:var(--qu-hover)}
#behind svg{width:16px;height:16px}
#row{display:flex;align-items:center;gap:14px}
#bubble.go{cursor:pointer}
#bubble.go:hover{background:var(--qu-hover)}
#say{flex:1;min-width:0;max-height:200px;overflow:auto;white-space:pre-wrap;word-break:break-word;-webkit-user-select:text;user-select:text}
#say.err{color:var(--qu-danger-text)}
#fix{display:none}
#fix.show{display:inline-flex}
#ask{display:none;margin-top:12px;flex-direction:column;align-items:stretch;gap:8px;max-height:300px;overflow:auto}
#ask.show{display:flex}
#ask .head{display:flex;align-items:center;gap:6px;font-size:var(--qu-fs-xs);line-height:var(--qu-lh-xs);color:var(--qu-subtle)}
#ask .opt{box-sizing:border-box;display:flex;flex:none;flex-direction:column;align-items:flex-start;justify-content:center;gap:1px;min-height:40px;padding:8px 13px;border-radius:12px;
  border:1px solid transparent;background:color-mix(in srgb,var(--qu-fg) 7%,transparent)}
#ask .opt:hover{background:color-mix(in srgb,var(--qu-fg) 13%,transparent)}
#ask .opt.on{border-color:var(--qu-primary);background:var(--qu-selected)}
#ask .opt b{font-weight:var(--qu-fw-medium)}
#ask .opt span{font-size:var(--qu-fs-sm);line-height:var(--qu-lh-sm);color:var(--qu-muted)}
#ask .go{align-self:flex-end}
#pill{position:relative;display:flex;align-items:center;gap:6px;height:38px;border-radius:19px;padding:0 5px 0 16px;width:240px;
  transition:width .2s ease .05s,box-shadow .12s ease} /* (.05s: the window is asked for the room first, boxTo) */
#pill.focus{box-shadow:var(--pill-shadow),0 0 0 2px var(--qu-primary)}
#text{flex:1;min-width:0;border:0;outline:0;background:transparent;color:var(--qu-fg);font:inherit;font-size:14px;line-height:var(--qu-lh-md);padding:0;
  -webkit-user-select:text;user-select:text}
#text::placeholder{color:var(--qu-subtle);text-overflow:ellipsis}
#pill.jobsmall #text::placeholder{color:var(--qu-muted)}
#note{display:none;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--qu-muted);font-size:14px;line-height:var(--qu-lh-md)}
#pill.noting #text{display:none}
#pill.noting #note{display:block}
#pill.gone #text{visibility:hidden}
#note.live{color:var(--qu-fg);direction:rtl;text-align:left}
/* what is worked on, in the box itself (user 12-22, after a line of its own above): a spinner and the words, a shine over
   them (job); while the user speaks or types, their own words, the work only the spinner before them (jobsmall) */
#jobtext{display:none}
#pill.job #jobtext{display:block;flex:1;min-width:0;font-size:14px;line-height:var(--qu-lh-md);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:default;
  -webkit-mask-image:linear-gradient(100deg,rgba(0,0,0,.55) 0 38%,#000 50%,rgba(0,0,0,.55) 62% 100%);
  mask-image:linear-gradient(100deg,rgba(0,0,0,.55) 0 38%,#000 50%,rgba(0,0,0,.55) 62% 100%);
  -webkit-mask-size:250% 100%;mask-size:250% 100%;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;animation:shine 2.2s linear infinite}
#pill.job.jobdone #jobtext{animation:none;-webkit-mask-image:none;mask-image:none}
#pill.job #note,#pill.job #text{display:none}
@keyframes shine{from{-webkit-mask-position:100% 0;mask-position:100% 0}to{-webkit-mask-position:0 0;mask-position:0 0}}
/* 减少动态效果: no shine; the card does not move */
@media (prefers-reduced-motion: reduce){
  #pill.job #jobtext{animation:none;-webkit-mask-image:none;mask-image:none}
  #mic.loud::after,.spin{animation:none}
  #pill.result,#wrap.leaving,#bars,#tick,#stop,#mic svg,#mic::before{transition:none!important}
  #wrap.enter{animation:none!important}
}
button:not(.qu-btn){all:unset;cursor:default;display:inline-flex;align-items:center;justify-content:center}
#mic{position:relative}
#mic svg{width:16px;height:16px}
/* recording (user 12-22): filled, a stop square in it; a ring goes out while a voice is heard. No other stop button then */
/* from one to the other by way of a dot too, as the bars and the ring before the words (user 12-22) */
#mic svg{position:relative;transition:transform .2s .18s cubic-bezier(.2,.8,.3,1),opacity .06s .18s}
#mic .isq{position:absolute;left:50%;top:50%;width:12px;height:12px;margin:-6px 0 0 -6px;color:var(--qu-on-primary)}
#mic .isq,#mic.on .imic{transform:scale(.12);opacity:0;transition:transform .18s cubic-bezier(.6,0,.8,.4),opacity .06s .13s}
#mic.on .isq{transform:none;opacity:1;transition:transform .2s .18s cubic-bezier(.2,.8,.3,1),opacity .06s .18s}
#mic::before{content:'';position:absolute;inset:0;border-radius:50%;background:var(--qu-primary);transform:scale(0);transition:transform .26s .04s ease}
#mic.on::before{transform:none;transition:transform .26s .1s cubic-bezier(.2,.8,.3,1)}
#mic.loud::after{content:'';position:absolute;inset:-1px;border-radius:50%;border:2px solid var(--qu-primary);animation:ring .9s ease-out infinite;pointer-events:none}
@keyframes ring{from{opacity:.8;transform:scale(.9)}to{opacity:0;transform:scale(1.4)}}
#mic.on,#mic.on:hover{background:transparent}
#mic.on.dim{opacity:.45;transition:opacity .4s}
#stop,#pill.rec #stop{color:var(--qu-fg);width:0;min-width:0;padding:0;margin-left:-6px;opacity:0;visibility:hidden;transform:scale(.12);
  transition:width .2s ease,margin .2s ease,transform .18s ease,opacity .14s ease,visibility 0s .2s}
#pill:not(.rec) #stop.show{width:var(--qu-h-sm);margin-left:0;opacity:1;visibility:visible;transform:none;transition-delay:0s}
#stop svg{width:12px;height:12px}
#close{position:absolute;left:-7px;top:-7px;width:18px;height:18px;border-radius:9px;background:var(--qu-subtle);color:var(--qu-bg);
  display:none;box-shadow:0 1px 3px rgba(0,0,0,.2)}
/* 10 in 18: a whole 4 px each side (11 sat half a pixel off on a 1x screen) */
#close svg{display:block;width:10px;height:10px}
#pill.focus #close,#pill:hover #close{display:inline-flex}
/* one place, one width, for what goes before the words (user 12-22): the bars of the voice draw into a dot, which
   opens as the turning ring of the work, and back; the ring closes into the tick; the words after it stay where they are */
#bars{flex:none;width:0;height:18px;margin-right:-6px;opacity:0;color:var(--qu-primary);transition:width .2s ease,margin .2s ease,opacity .16s ease,color .25s ease}
#pill[data-lead=listen] #bars,#pill[data-lead=ring] #bars,#pill[data-lead=done] #bars{width:20px;margin:0 0 0 -8px;opacity:1} /* (-8: as far from the left as from above and below, user 12-22) */
#pill[data-lead=done] #bars{color:var(--qu-ok-text)}
#lead{display:block;width:20px;height:18px;overflow:visible}
#lead path{fill:none;stroke:currentColor;stroke-linecap:round;stroke-linejoin:round}
#lead.turn{animation:leadturn .9s linear infinite}
#tick{stroke-width:1.8;stroke-dasharray:9;stroke-dashoffset:9;opacity:0}
#pill[data-lead=done] #tick{stroke-dashoffset:0;opacity:1;transition:stroke-dashoffset .24s .2s ease-out,opacity .05s .2s}
@keyframes leadturn{to{transform:rotate(360deg)}}
/* how it ended (user 12-22): a short line stays in the box as it is (one); more is a card 360 wide, grown up out of it
   (its bottom stays put). A click opens the session; it goes by itself after resTime */
#res{display:none}
#pill.result{flex-direction:column;align-items:stretch;justify-content:flex-start;gap:0;padding:10px 18px 10px 12px;border-radius:19px;
  transition:height .3s cubic-bezier(.2,.9,.3,1),width .3s cubic-bezier(.2,.9,.3,1),border-color .15s} /* (the padding at once: the words stay where they were, 35 px in, whatever is before them, user 12-22) */
#pill.result.one{justify-content:center;padding:0 16px 0 10px}
/* no mark before it (an answer): the words where the input's are */
#pill.result.bare{padding-left:16px;padding-right:14px}
#pill.result:hover{border-color:color-mix(in srgb,var(--qu-primary) 55%,transparent)}
#pill.result>:not(#res):not(#close):not(.inres){display:none!important}
/* an end shown early while the Agent still writes its last words: the stop button stays, at the top right */
#pill.result #stop.inres{position:absolute;right:6px;top:5px}
#pill.result #res{display:flex;min-height:0;overflow:hidden;animation:resin .2s .16s ease both}
#pill.opened #close{display:inline-flex}
@keyframes resin{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
.res{gap:6px;font-size:13px;line-height:20px}
.rhead{flex:none;height:20px;display:flex;align-items:center;color:var(--qu-subtle)}
.rhead svg{width:16px;height:16px}
.rhead.ok{color:var(--qu-ok-text)}
.rhead.bad{color:var(--qu-danger-text)}
.rbody{flex:1;min-width:0}
.rsay{white-space:pre-wrap;word-break:break-word;-webkit-user-select:text;user-select:text;
  display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.res.one{gap:8px;font-size:14px}
.res.one .rsay{-webkit-line-clamp:1}
/* a long reply: three lines, then 「展开」; opened, it scrolls past 276 px (the card: 320) and waits for the user.
   full: all of it, only to measure */
.res.open .rsay,.res.full .rsay{display:block;-webkit-line-clamp:unset}
.res.open .rsay{max-height:276px;overflow:auto}
.rsay p{margin:0 0 6px}
.rsay p:last-child{margin:0}
.rfoot{display:none;justify-content:flex-end;margin-top:4px}
.res.long .rfoot,.res.open .rfoot{display:flex}
.rfoot .rmore{gap:2px;font-size:12px;line-height:18px;color:var(--qu-muted)}
.rfoot .rmore:hover{color:var(--qu-fg)}
.rmore svg{width:13px;height:13px}
.res.open .rmore svg{transform:rotate(180deg)}
/* leaving: down 8 px and out, 160 ms, then the shell hides the window (leave) */
/* the transition is on .leaving only: on #wrap itself, WebKit ran it again as the way in ended (the box twitched once more) */
#wrap{transform-origin:50% 100%}
#wrap.leaving{opacity:0;transform:translateY(8px) scale(.98);transition:opacity .16s ease,transform .16s ease}
/* coming up (the shell's shown): it springs up from below, a little past its size and back; the window itself fades in (quickShow) */
#wrap.enter{animation:enter .36s both}
@keyframes enter{
  0%{transform:translateY(14px) scale(.8);animation-timing-function:cubic-bezier(.2,.8,.3,1)}
  55%{transform:translateY(-3px) scale(1.035);animation-timing-function:ease-in-out}
  100%{transform:none}}
</style></head>
<body class="qu-scope">
<div id="wrap">
  <div id="bubble" class="glass"><div id="row"><div id="say"></div><button id="fix" class="qu-btn" data-variant="primary" data-size="sm">去开启</button></div><div id="ask"></div></div>
  <div id="desk" class="glass"></div>
  <div id="guide" class="glass"><div class="head">按<span class="key" id="guidekey"></span>随时叫出这个框</div><div class="way"><b>按一下</b><span>打开；再按一下收起</span></div><div class="way"><b>按住</b><span>说话，松手就发出去</span></div><div class="way"><b>连按两下</b><span>一直听着，再按一下结束</span></div><div class="way"><b>拖一下</b><span>挪到别的位置</span></div><div class="acts"><button id="guideok" class="qu-btn" data-variant="primary" data-size="sm">知道了</button></div></div>
  <div id="pill" class="glass">
    <button id="close" title="关闭"><svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M18 6L6 18M6 6l12 12"/></svg></button>
    <span id="bars"><svg id="lead" viewBox="-10 -9 20 18"><g id="strokes"><path/><path/><path/><path/><path/></g><path id="tick" d="M-2.8 .3L-.8 2.3L3 -1.8"/></svg></span>
    <span id="faces"></span>
    <span id="jobtext"></span>
    <input id="text" type="text" autocomplete="off" spellcheck="false" placeholder="要我做什么">
    <span id="note"></span>
    <div id="res" class="res"><div class="rhead" id="rhead"></div><div class="rbody"><div class="rsay" id="rsay"></div><div class="rfoot"><button class="rmore" id="rmore"><span id="rmoret">展开</span><svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m6 9l6 6l6-6"/></svg></button></div></div></div>
    <button id="behind"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4l1.2 1.2L6 3M2.5 8.6l1.2 1.2L6 7.6M2.5 13h3M8.5 4h5M8.5 8.6h5M8.5 13h5"/></svg><span id="behindn"></span></button>
    <button id="stop" class="qu-btn" data-variant="ghost" data-size="sm" data-icon-only title="停下"><svg viewBox="0 0 256 256"><path fill="currentColor" d="M216 56v144a16 16 0 0 1-16 16H56a16 16 0 0 1-16-16V56a16 16 0 0 1 16-16h144a16 16 0 0 1 16 16"/></svg></button>
    <button id="mic" class="qu-btn" data-variant="ghost" data-size="sm" data-icon-only data-round title="说话"><svg class="imic" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"><path d="M12 19v3m7-12v2a7 7 0 0 1-14 0v-2"/><rect width="6" height="13" x="9" y="2" rx="3"/></g></svg><svg class="isq" viewBox="0 0 256 256"><path fill="currentColor" d="M216 56v144a16 16 0 0 1-16 16H56a16 16 0 0 1-16-16V56a16 16 0 0 1 16-16h144a16 16 0 0 1 16 16"/></svg></button>
  </div>
</div>
<script>
(function(){
  var token = new URLSearchParams(location.search).get('t') || '';
  var q = function(path){ return path + (path.indexOf('?') < 0 ? '?' : '&') + 't=' + encodeURIComponent(token); };
  var $ = function(id){ return document.getElementById(id); };
  var wrap = $('wrap'), pill = $('pill'), text = $('text'), note = $('note'), mic = $('mic'), bars = $('bars'),
      bubble = $('bubble'), say = $('say'), fix = $('fix'), stopBtn = $('stop'), askBox = $('ask');

  function post(path, body){
    return fetch(q(path), {method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body || {})});
  }

  // ── what the pill and the bubble show ──
  var mine = {};          // request ids this page sent
  var session = '';       // the last request's session (a click on the note or the result opens it)
  var running = false;    // a quick request is being worked on
  var busy = false;       // waiting for the speech or for Qiao to take it
  var typedAt = 0;        // when the user last typed (an open box is never closed under their hands)
  var hideTimer = 0;
  var busyTimer = 0;      // busy that never hears back (the plugin reloaded, dsh restarted) gives the input back
  var runningId = '';     // this page's request being worked on (the stop button stops it)
  var workNote = '';      // the words being worked on, shown again after the input was looked at
  var noticeWas = null;   // a notice shows (a system prompt for the user to answer): the work line it took the place of
  var stopping = 0;       // the stop was asked: the button waits for the turn's end (or gives up)
  // The Agent's question, shown in the box too (user 12-18): {id, req, questions, i, answers, picked}.
  var curAsk = null;
  // The question in sight when the user began to speak / type ('' none): only words begun at it may answer it.
  var micAsk = '', typeAsk = null;
  function setNote(kind, msg){
    pill.className = pill.className.replace(/\b(noting|gone)\b/g, '').trim();
    if (msg) pill.className += ' noting';
    note.textContent = msg || '';
    note.className = '';
    bars.className = kind === 'listen' ? 'on' : '';
    busy = kind === 'busy';
    if (busyTimer) { clearTimeout(busyTimer); busyTimer = 0; }
    if (liveTimer) { clearInterval(liveTimer); liveTimer = 0; }
    if (msg) endResult();
    if (busy) busyTimer = setTimeout(function(){
      busyTimer = 0;
      if (!busy) return;
      kept = null;
      setNote('', '');
      setBubble('没收到回音，再试一次', true);
    }, 90000);
    workLook();
    fit();
  }
  // Nothing said, or too short to be anything: no word about it (user 12-22). The box goes, unless it is for something
  // else too: work going on, a question, words in the input, the user in it. Not before the key could come again
  // to listen on (quickDoubleTap); until then it is empty, not asking for words.
  var goneTimer = 0, GONE_MS = 450;
  function nothingHeard(){
    if (keepWords()) { setBubble(''); return; }
    setBubble(''); setNote('', running && !stopping && !text.value.trim() ? workNote : '');
    if (goneTimer) clearTimeout(goneTimer);
    if (!canGo()) { if (document.hasFocus() && !running) text.focus(); return; }
    pill.classList.add('gone');
    goneTimer = setTimeout(function(){
      goneTimer = 0;
      if (!pill.classList.contains('gone')) return; // something else shows by now
      if (canGo()) leave('/quick/hide?auto=1'); else pill.classList.remove('gone');
    }, GONE_MS);
  }
  function canGo(){ return !running && !busy && !curAsk && rec.state === 'idle' && !text.value.trim() && !document.hasFocus(); }
  // What is worked on, in the box: its words while the user says nothing (listening or not); the words being heard
  // or typed otherwise, the work a small spinner before them. Words handed over become the work's at once.
  // Its stop button goes while recording (the mic button is the only one then, and it ends the recording).
  var jobText = $('jobtext'), jobTimer = 0;
  function workLook(){
    var card = pill.classList.contains('result'), noting = pill.classList.contains('noting');
    var recording = (!!rec && rec.state !== 'idle' && !rec.early) || bars.className === 'on';
    var said = note.className === 'live' ? note.textContent.replace(/\u200e/g, '') : '';
    var words = noting && !recording && !said ? note.textContent : !running && front() ? front().line : stopping ? '在停下…' : workNote;
    var on = (running || !!front()) && !card && !busy && !!words, small = on && (recording ? !!said && said !== words : !noting && (running || !!text.value || document.activeElement === text));
    deskLook();
    if (!on && jobTimer && !card && !running && !said) return leadLook(); // done, its tick still in sight
    if (jobTimer) { clearTimeout(jobTimer); jobTimer = 0; }
    pill.classList.remove('jobdone');
    pill.classList.toggle('job', on && !small);
    pill.classList.toggle('jobsmall', small);
    if (on && jobText.textContent !== words) { jobText.textContent = words; fit(); }
    placeholder();
    leadLook();
  }
  // Before the words: the bars of the voice, the ring of the work, the tick when it is done, or nothing ('').
  // The same five strokes all along: leadPts are where they are now, leadFrom where a change began. The turning is CSS
  // (long work costs no script); the frames below run only while something changes shape.
  var lead = $('lead'), strokes = $('strokes').children, leadKind = '', leadPts = [], leadW = 2.6, leadFrom = null, leadAt = 0,
    leadTurn = 0, leadFrame = 0, leadOff = 0, LEAD_MS = 520, barH = [4, 4, 4, 4, 4], barTo = [4, 4, 4, 4, 4];
  var still = typeof requestAnimationFrame !== 'function' || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  function leadShape(kind, i, k){
    if (kind === 'listen') return [(i - 2) * 4.2, (barH[i] / 2 - 1.3) * (1 - k / 3) * (i < 2 ? 1 : -1)];
    var span = kind === 'done' ? 72 : 54, a = (180 + (i + k / 6) * span) * Math.PI / 180;
    return [6.5 * Math.cos(a), 6.5 * Math.sin(a)];
  }
  function soft(t){ return t < .5 ? 4 * t * t * t : 1 - Math.pow(2 - 2 * t, 3) / 2; }
  function leadDraw(){
    leadFrame = 0;
    var t = leadFrom ? Math.min(1, (Date.now() - leadAt) / LEAD_MS) : 1, more = t < 1,
      // Bars and ring change by way of a dot: e1 how far into it, e2 how far out. The ring closing (done) goes straight.
      dot = leadKind !== 'done', e1 = dot ? soft(Math.min(1, t / .45)) : soft(t), e2 = dot ? soft(Math.max(0, (t - .45) / .55)) : 1;
    for (var i = 0; i < 5; i++) {
      barH[i] += (barTo[i] - barH[i]) * (still ? 1 : .3);
      if (leadKind === 'listen' && Math.abs(barTo[i] - barH[i]) > .1) more = true;
      var d = '';
      for (var k = 0; k < 7; k++) {
        var n = i * 7 + k, to = leadShape(leadKind, i, k), from = leadFrom ? leadFrom.pts[n] : to;
        if (!leadFrom) leadPts[n] = to;
        else if (!dot) leadPts[n] = [from[0] + (to[0] - from[0]) * e1, from[1] + (to[1] - from[1]) * e1];
        else leadPts[n] = t < .45 ? [from[0] * (1 - e1), from[1] * (1 - e1)] : [to[0] * e2, to[1] * e2];
        d += (k ? 'L' : 'M') + leadPts[n][0].toFixed(2) + ' ' + leadPts[n][1].toFixed(2);
      }
      strokes[i].setAttribute('d', d);
    }
    var w = leadKind === 'listen' ? 2.6 : 2;
    leadW = !leadFrom ? w : !dot ? leadFrom.w + (w - leadFrom.w) * e1 : t < .45 ? leadFrom.w + (4 - leadFrom.w) * e1 : 4 + (w - 4) * e2;
    $('strokes').setAttribute('stroke-width', leadW.toFixed(2));
    // Out of the turning: on to the upright, the way it was going.
    if (leadKind !== 'ring') lead.style.transform = leadTurn && t < 1 ? 'rotate(' + (leadTurn + (360 - leadTurn) * e1).toFixed(1) + 'deg)' : '';
    if (t >= 1) { leadFrom = null; if (leadKind !== 'ring') leadTurn = 0; }
    if (more && !still) leadFrame = requestAnimationFrame(leadDraw);
  }
  function leadLook(){
    var cls = pill.classList, kind = cls.contains('result') ? '' : cls.contains('jobdone') ? 'done'
      : cls.contains('job') || cls.contains('jobsmall') || busy ? 'ring' : bars.className === 'on' ? 'listen' : '';
    if (kind === leadKind) return;
    var was = leadKind;
    leadKind = kind;
    pill.setAttribute('data-lead', kind);
    if (leadOff) { clearTimeout(leadOff); leadOff = 0; }
    // Fading out as it is; no turning left behind out of sight.
    if (!kind) { leadFrom = null; leadOff = setTimeout(function(){ leadOff = 0; lead.setAttribute('class', ''); }, 200); return; }
    leadTurn = 0;
    if (was === 'ring' && !still) {
      var m = /matrix\(([^,]+),([^,]+)/.exec(getComputedStyle(lead).transform || '');
      if (m) leadTurn = (Math.atan2(parseFloat(m[2]), parseFloat(m[1])) * 180 / Math.PI + 360) % 360;
    }
    lead.style.transform = '';
    lead.setAttribute('class', kind === 'ring' ? 'turn' : '');
    leadFrom = was && leadPts.length && !still ? {pts: leadPts.slice(), w: leadW} : null;
    leadAt = Date.now();
    if (leadFrame) { cancelAnimationFrame(leadFrame); leadFrame = 0; }
    leadDraw();
  }
  // Done while listening goes on: no words about it (user 12-21), a tick in the spinner's place for a moment.
  function jobTick(words){
    if (running || !words || (note.className === 'live' && note.textContent.replace(/\u200e/g, '') !== words)) return;
    if (jobTimer) clearTimeout(jobTimer);
    jobText.textContent = words;
    pill.classList.remove('jobsmall'); pill.classList.add('job'); pill.classList.add('jobdone');
    leadLook();
    jobTimer = setTimeout(function(){
      jobTimer = 0;
      if (talk && note.className === 'live') setNote('listen', listenWords()); else workLook();
    }, 1500);
  }
  // micFix: the message is about the microphone permission; 「去开启」 asks
  // macOS for it, or opens the settings page if it was turned down before.
  // A result shown in the bubble (the card could not grow): a click on it opens the session.
  function bubbleGoes(on){ bubble.classList.toggle('go', !!(on && session)); }
  function setBubble(msg, err, micFix){
    bubble.classList.remove('go'); bubbleFor = '';
    // Whatever shows now is new: the timer of a line shown before it does not take it away.
    if (lineTimer) { clearTimeout(lineTimer); lineTimer = 0; }
    // Nothing else to say: the open question stays in sight.
    if (!msg && curAsk) { renderAsk(); return; }
    askBox.className = ''; askBox.textContent = '';
    fix.classList.toggle('show', !!(msg && micFix));
    // More of the words already there (as they come), or already the wide one: wide, not a bit wider each time.
    var was = bubble.className.indexOf('show') >= 0 ? say.textContent : '';
    var more = was && msg && msg !== was && (msg.indexOf(was) === 0 || bubble.className.indexOf('tip') < 0);
    var tip = msg && !more && msg.indexOf('\n') < 0 && wordsWidth(msg) <= TIP_WORDS;
    say.textContent = msg || '';
    say.className = err ? 'err' : '';
    bubble.className = 'glass' + (msg ? ' show' : '') + (tip ? ' tip' + (micFix ? ' act' : '') : '');
    fit();
  }
  // Worked on, and the input in sight with nothing in it (the box closed and opened again): what is worked on, there
  // (user 12-23: only the ring was left, not what it was for). The first letter typed takes its place.
  function workHint(){ return curAsk ? '' : running ? (stopping ? '在停下…' : workNote) : front() ? front().line : ''; }
  function placeholder(){
    var t = curAsk ? '回答，或补充' : running ? workHint() || '补充或改口' : workHint() || '要我做什么';
    if (text.placeholder !== t) text.placeholder = t;
  }
  // ── the Agent's question ──
  function el(tag, cls, txt){ var n = document.createElement(tag); if (cls) n.className = cls; if (txt) n.textContent = txt; return n; }
  function renderAsk(){
    var q = curAsk.questions[curAsk.i] || {};
    fix.classList.remove('show');
    say.textContent = (q.question || '') + (q.detail ? '\n' + q.detail : '');
    say.className = '';
    askBox.textContent = '';
    if (q.header || curAsk.questions.length > 1) askBox.appendChild(el('div', 'head', (q.header || '') + (curAsk.questions.length > 1 ? '  ' + (curAsk.i + 1) + '/' + curAsk.questions.length : '')));
    if (q.face && askBox.firstChild) { var h = askBox.firstChild; h.textContent = ''; h.appendChild(face(q.face)); h.appendChild(el('span', '', q.header || '')); }
    (q.options || []).forEach(function(o){
      var b = el('button', 'opt' + (curAsk.picked.indexOf(o.label) >= 0 ? ' on' : ''));
      b.appendChild(el('b', '', o.label));
      if (o.description) b.appendChild(el('span', '', o.description));
      b.addEventListener('mousedown', function(e){ e.preventDefault(); });
      b.addEventListener('click', function(){ pick(o.label); });
      askBox.appendChild(b);
    });
    if (q.multiSelect) {
      var go = el('button', 'qu-btn go', '确定');
      go.setAttribute('data-variant', 'primary'); go.setAttribute('data-size', 'sm');
      go.disabled = !curAsk.picked.length;
      go.addEventListener('click', function(){ if (curAsk && curAsk.picked.length) answerQ(curAsk.picked.slice()); });
      askBox.appendChild(go);
    }
    askBox.className = 'show';
    bubble.className = 'glass show asking';
    fit();
  }
  function pick(label){
    if (!curAsk) return;
    var q = curAsk.questions[curAsk.i] || {};
    if (!q.multiSelect) { answerQ([label]); return; }
    var at = curAsk.picked.indexOf(label);
    if (at >= 0) curAsk.picked.splice(at, 1); else curAsk.picked.push(label);
    renderAsk();
  }
  function answerQ(selected){
    var deskAsk = isHers(curAsk); // about her own chat's work: no words left behind, its line comes
    var q = curAsk.questions[curAsk.i] || {};
    curAsk.answers.push({id: q.id, selected: selected});
    curAsk.i++; curAsk.picked = [];
    if (curAsk.i < curAsk.questions.length) { renderAsk(); return; }
    post('/quick/answer', {id: curAsk.req, answer: {ask: curAsk.id, answers: curAsk.answers}}).catch(function(){});
    clearAsk();
    if (rec.state === 'idle') setNote('', deskAsk ? '' : selected.join('、')); // just what was picked (user 12-21)
  }
  // Her question about her own chat's work (w…) stays until the plugin says it is gone (ask-gone) or it is answered:
  // one of the computer's takes its place only until that one is over.
  var herAsk = null;
  function isHers(a){ return !!a && /^w\d+$/.test(a.id); }
  function clearAsk(){
    if (!curAsk) return;
    if (curAsk === herAsk) herAsk = null;
    curAsk = herAsk;
    askBox.className = ''; askBox.textContent = '';
    setBubble('');
    placeholder();
  }
  // The stop button: while a quick request is being worked on (user 12-18).
  function showStop(){ stopBtn.classList.toggle('show', running && !stopping || !running && !!front()); stopBtn.classList.toggle('inres', pill.classList.contains('result')); workLook(); }
  // Two widths (user 12-22: 420 was too much to begin with, and wider bit by bit as the words come does not look good):
  // BOX_W, and BOX_MAX at once when the words in it no longer fit; back when it is empty.
  // TIP_WORDS: the widest line (as wordsWidth counts) that is a small tag above.
  var BOX_W = 240, BOX_MAX = 360, BOX_ROOM = 62, BARS_ROOM = 26, STOP_ROOM = 34, BEHIND_ROOM = 40, facesRoom = 0, BOX_MS = 330, TIP_WORDS = 280,
      boxW = BOX_W, narrowTimer = 0, holdW = 0, holdWTimer = 0;
  // About how wide these words are, at the box's 14px.
  function wordsWidth(t){
    var w = 0, most = 0;
    Array.from(String(t || '')).forEach(function(c){ if (c === '\n') w = 0; else w += c > '\u2e7f' ? 14 : c >= 'A' && c <= 'Z' ? 10 : 8; if (w > most) most = w; });
    return most;
  }
  function boxNeed(){
    var works = running || !!front(), behind = $('behind').className ? BEHIND_ROOM : 0, work = (works ? STOP_ROOM : 0) + behind, at = function(t, room){ var w = wordsWidth(t); return w ? w + BOX_ROOM + room : 0; };
    return Math.max(pill.classList.contains('noting') ? at(note.textContent, BARS_ROOM + work) : at(text.value || workHint(), works ? BARS_ROOM + work : behind),
      pill.classList.contains('job') ? at(jobText.textContent, BARS_ROOM + work + facesRoom) : 0);
  }
  function boxTo(w){
    boxW = w;
    // The window has the widest of it all while it goes from one to the other (also turned round halfway): nothing cut
    // at the sides. Its own size once that is over.
    if (pill.style.width && pill.style.width !== w + 'px') {
      holdW = Math.max(holdW, Math.max(w, parseFloat(pill.style.width) || 0, pill.offsetWidth || 0) + wrapRoom()[0]);
      if (holdWTimer) clearTimeout(holdWTimer);
      holdWTimer = setTimeout(function(){ holdWTimer = 0; holdW = 0; postSize(); }, BOX_MS);
    }
    pill.style.width = w + 'px';
    if (holdW) postSize();
  }
  function fit(){
    if (pill.classList.contains('result')) return;
    var need = boxNeed();
    if (narrowTimer) { clearTimeout(narrowTimer); narrowTimer = 0; }
    // Empty: back to the narrow one, if it still is in a moment (one thing goes as the next comes).
    if (!need && boxW > BOX_W) narrowTimer = setTimeout(function(){ narrowTimer = 0; if (!boxNeed() && !pill.classList.contains('result')) boxTo(BOX_W); }, 150);
    boxTo(need > BOX_W ? BOX_MAX : boxW);
  }
  // Closed by the page (the timer, ×, Esc, a click away): it fades out first,
  // then asks the shell to hide the window. A shell that keeps it (the user
  // came back to it meanwhile) gets it back in sight.
  var leaving = 0;
  function leave(path){
    if (leaving) return;
    wrap.classList.add('leaving');
    leaving = setTimeout(function(){
      post(path).catch(function(){});
      leaving = setTimeout(unleave, 800);
    }, 170);
  }
  function unleave(){ if (leaving) { clearTimeout(leaving); leaving = 0; } wrap.classList.remove('leaving'); }
  // The window just came on screen.
  function enter(){
    unleave();
    wrap.classList.remove('enter');
    void wrap.offsetWidth; // again from its start, should the last one still run
    wrap.classList.add('enter');
  }
  wrap.addEventListener('animationend', function(e){ if (e.target === wrap) wrap.classList.remove('enter'); });
  // A line shown above only while the key is held (a double tap listens on), gone with the recording.
  // Held for HOLD_TIP_MS: always (user 12-22: a double tap once made, it never said so again); before that, while the shell says to.
  var holdTip = '', tipTimer = 0, HOLD_TIP_MS = 3000, HOLD_TIP = '松手后再按一下，可以持续录音';
  function showHoldTip(t){
    if (tipTimer) { clearTimeout(tipTimer); tipTimer = 0; }
    if (!t) { tipTimer = setTimeout(function(){ tipTimer = 0; if (!talk && !say.textContent) showHoldTip(HOLD_TIP); }, HOLD_TIP_MS); return; }
    if (curAsk || bars.className !== 'on') return;
    holdTip = t;
    setBubble(t);
  }
  function endHoldTip(){
    if (tipTimer) { clearTimeout(tipTimer); tipTimer = 0; }
    var t = holdTip; holdTip = '';
    if (t && say.textContent === t) setBubble('');
  }
  // The user said to stop listening (dropped with e.stopped 'end', user 12-22; or 「停」 in a recording held or
  // clicked, which is over anyway): listening hands-free is over at once (the microphone closes; a sentence just being
  // said is finished as the key ending it does), 停下了 is in sight for a moment and the box goes. Not if there is more:
  // something worked on, typed since, a new recording, another sentence or request, a question to answer. true: it was
  // listening. 「停」 said hands-free to what is worked on ('said', 'half') stops that alone: listening goes on.
  var STOP_SEEN_MS = 700, STOP_WAIT_MS = 13000, stopGo = null;
  // What it was about came to its own end after all (done, or something else wrong, just before or since): that is shown
  // as ever, also 做完了, which listening keeps to itself otherwise.
  var stopId = '', endAt = 0, STOP_END_MS = 1500;
  function stopGoes(id){
    if (id === stopId) return false; // half of it, then the whole: once
    stopId = id;
    noStopGo();
    var was = !!talk, over = !running && Date.now() - endAt < STOP_END_MS;
    if (was) {
      if (!over) heldEnd = null; else if (heldEnd) heldEnd.quiet = false;
      talkStop(true);
    }
    if (over) return was;
    var go = stopGo = {id: id, at: Date.now(), typed: typedAt, timer: 0};
    (function look(){
      go.timer = setTimeout(function(){
        if (stopGo !== go) return;
        if (curAsk || typedAt !== go.typed || text.value.trim() || talk || rec.state !== 'idle') { noStopGo(); return; }
        // Not over yet, or the sentence being said is still on its way.
        if (running || busy) { if (Date.now() - go.at < STOP_WAIT_MS) look(); else noStopGo(); return; }
        stopGo = null;
        leave('/quick/hide');
      }, STOP_SEEN_MS);
    })();
    return was;
  }
  function noStopGo(){ if (stopGo) { clearTimeout(stopGo.timer); stopGo = null; } }
  var hideEnds = 0, hideLeft = 0;
  function stopHideTimer(){ if (hideTimer) { clearTimeout(hideTimer); hideTimer = 0; } }
  // after: what is being closed. 'result': a box that came up by itself to show
  // how a request ended (the shell closes only that kind: ?auto=1). 'sent':
  // the user's own box after Qiao took the request — not if they went on
  // typing or talking.
  function hideSoon(ms, after){
    stopHideTimer();
    var since = typedAt;
    hideEnds = Date.now() + ms;
    hideTimer = setTimeout(function(){
      hideTimer = 0;
      if (curAsk) return; // a question waits for the user
      if (resOpen && pill.classList.contains('result')) return; // opened to read: the user closes it
      if (rec.state !== 'idle' || busy || wrap.matches(':hover')) { hideSoon(RES_LEFT, after); return; }
      // Typing (or about to: the input has the keyboard) — never closed under
      // the user's hands, whichever kind of box.
      if (typedAt !== since || text.value.trim() || (document.hasFocus() && document.activeElement === text)) return;
      leave(after === 'result' ? '/quick/hide?auto=1' : '/quick/hide');
    }, ms);
  }
  var lastW = 0, lastH = 0, holdSize = 0;
  // One at a time, then the latest: two on the way at once can arrive the other way round, and the window
  // would stay at a size from the middle of an animation (12-22: the paused list cut off at both sides).
  var sizing = false, sizeDue = false;
  function sendSize(w, h){ if (w !== lastW || h !== lastH) { lastW = w; lastH = h; sizeDue = true; pushSize(); } }
  function pushSize(){
    if (sizing || !sizeDue) return;
    sizing = true; sizeDue = false;
    var next = function(){ sizing = false; pushSize(); };
    post('/quick/size', {width: lastW, height: lastH}).then(next, next);
  }
  // The layout size, not the one on screen: coming in, the box is drawn a little smaller for a moment.
  function postSize(){ if (!holdSize) sendSize(Math.max(wrap.offsetWidth, holdW), wrap.offsetHeight); }
  new ResizeObserver(postSize).observe(wrap);

  // ── how it ended, grown out of the pill (user 12-18) ──
  var RES_W = 360, resW = RES_W; // or BOX_W: one short line
  var ICON_OK = '<svg viewBox="0 0 256 256"><path fill="currentColor" d="M128 24a104 104 0 1 0 104 104A104.11 104.11 0 0 0 128 24m45.66 85.66l-56 56a8 8 0 0 1-11.32 0l-24-24a8 8 0 0 1 11.32-11.32L112 148.69l50.34-50.35a8 8 0 0 1 11.32 11.32"/></svg>';
  // ph:stop-circle-fill (Iconify), as the pointer's
  var ICON_STOP = '<svg viewBox="0 0 256 256"><path fill="currentColor" d="M128 24a104 104 0 1 0 104 104A104.11 104.11 0 0 0 128 24m32 132a4 4 0 0 1-4 4h-56a4 4 0 0 1-4-4v-56a4 4 0 0 1 4-4h56a4 4 0 0 1 4 4Z"/></svg>';
  var ICON_BAD = '<svg viewBox="0 0 256 256"><path fill="currentColor" d="M128 24a104 104 0 1 0 104 104A104.11 104.11 0 0 0 128 24m-8 56a8 8 0 0 1 16 0v56a8 8 0 0 1-16 0Zm8 104a12 12 0 1 1 12-12a12 12 0 0 1-12 12"/></svg>';
  var went = {};          // request ids that were handed to Qiao (their end grows into the card)
  // tone: 'ok', 'bad' or '' (stopped: not an error).
  var resId = '';         // the request whose end the card shows
  var bubbleFor = '';     // the request whose end the bubble shows (the card could not grow)
  var early = {};         // request ids whose end came first in the host's words (the Agent's own come next)
  var partOf = {};        // a steer's request id → the request it went into
  // How long an end stays in sight (user 12-21): by the words in sight, a long reply only as far as its three
  // folded lines — and a failure 2 s more, to read why.
  // resMs: the one shown now; hideLeft: what is left of it (the mouse pauses it, off it RES_LEFT at least).
  var RES_BASE = 2500, RES_PER_CHAR = 120, RES_MIN = 3000, RES_MAX = 12000, RES_BAD_MORE = 2000, RES_BAD_MIN = 5000,
      RES_LINES = 3, RES_LINE_CHARS = 23, RES_LEFT = 1500, resMs = RES_MIN;
  // The characters of text in sight on the card: RES_LINE_CHARS a line (304 px at 13 px), RES_LINES lines.
  function seenChars(text){
    var lines = String(text || '').trim().split('\n'), left = RES_LINES, n = 0;
    for (var i = 0; i < lines.length && left > 0; i++) {
      var s = lines[i].trim(), rows = Math.max(1, Math.ceil(s.length / RES_LINE_CHARS)), take = Math.min(rows, left);
      n += Math.min(s.length, take * RES_LINE_CHARS);
      left -= take;
    }
    return n;
  }
  function resTime(bad, body){
    var ms = Math.min(RES_MAX, Math.max(RES_MIN, RES_BASE + seenChars(body) * RES_PER_CHAR));
    return bad ? Math.max(RES_BAD_MIN, ms + RES_BAD_MORE) : ms;
  }
  function showResult(tone, body, id){
    setNote('', ''); setBubble('');
    resOpen = false;
    resId = id || '';
    hideLeft = resMs;
    // Room for the stop button an early end keeps, for as long as this card shows.
    $('rsay').style.paddingRight = running && !stopping ? '26px' : '';
    fillResult(tone, body);
    resW = oneLine() ? BOX_W : RES_W;
    pill.style.height = pill.offsetHeight + 'px';
    void pill.offsetWidth;
    pill.classList.add('result');
    layResult();
    showStop(); // an early end keeps the stop button, now in the card
  }
  // The mark and the words, no 「做完了」 over them (user 12-22); tone '': an answer, just itself (user 12-21).
  var resBody = '';
  function fillResult(tone, body){
    var head = $('rhead');
    resBody = String(body || '').trim();
    head.className = 'rhead' + (tone ? ' ' + tone : '');
    head.innerHTML = tone === 'bad' ? ICON_BAD : tone === 'stop' ? ICON_STOP : ICON_OK;
    head.style.display = tone ? '' : 'none';
    pill.classList.toggle('bare', !tone);
    $('rsay').textContent = resBody;
  }
  // Short enough for the box as it is (240): one line.
  function oneLine(){
    return resBody.indexOf('\n') < 0 && wordsWidth(resBody) <= BOX_W - 32 - ($('rhead').style.display === 'none' ? 0 : 24) - (parseFloat($('rsay').style.paddingRight) || 0);
  }
  // The card for what is in it: one line, up to three, three and 「展开」, or all of it (opened: a gap between paragraphs).
  function layResult(){
    var res = $('res'), rsay = $('rsay'), one = resW === BOX_W, cls = '';
    rsay.textContent = resBody;
    if (resOpen) {
      cls = 'open';
      rsay.textContent = '';
      resBody.split('\n').forEach(function(l){ if (l.trim()) rsay.appendChild(el('p', '', l)); });
    } else if (one) cls = 'one';
    else if (cardHeight('full') > cardHeight('')) cls = 'long';
    res.className = 'res' + (cls ? ' ' + cls : '');
    $('rmoret').textContent = resOpen ? '收起' : '展开';
    pill.classList.toggle('one', one);
    pill.classList.toggle('opened', resOpen);
    pill.style.width = resW + 'px';
    growTo(one ? 38 : cardHeight(cls));
  }
  // The Agent's own words after the host's (early): the same card takes them in place, its height
  // easing to the new one; other words get their own time to be read. Says whether it was still in sight to take them.
  function updateResult(id, tone, body){
    var card = pill.classList.contains('result') && resId === id;
    if (card || (bubbleFor === id && bubble.className.indexOf('show') >= 0)) {
      if (String(body || '').trim() !== (card ? resBody : say.textContent.trim())) {
        resMs = hideLeft = resTime(tone === 'bad', body);
        if (hideTimer && !resOpen) hideSoon(resMs, 'result'); // none: the mouse is on it, or it is opened
      }
    }
    if (card) {
      fillResult(tone, body);
      if (!oneLine()) resW = RES_W; // wider once if it must, never back
      layResult();
      return true;
    }
    if (bubbleFor === id && bubble.className.indexOf('show') >= 0) {
      setBubble(body, tone === 'bad');
      bubbleFor = id; bubbleGoes(true);
      return true;
    }
    return false;
  }
  // The card's height at its width with these classes, measured off screen.
  function cardHeight(cls){
    var m = $('res').cloneNode(true);
    m.removeAttribute('id');
    m.className = 'res' + (cls ? ' ' + cls : '');
    m.style.cssText = 'display:flex;position:absolute;visibility:hidden;left:-9999px;top:0;width:' + (RES_W - 32) + 'px';
    document.body.appendChild(m);
    var h = Math.ceil(m.getBoundingClientRect().height) + 22;
    m.remove();
    return h;
  }
  // The room #wrap keeps around the box for its shadow, as the style sheet has it: [both sides, above and below].
  function wrapRoom(){
    var s = getComputedStyle(wrap), px = function(v){ return parseFloat(v) || 0; };
    return [px(s.paddingLeft) + px(s.paddingRight), px(s.paddingTop) + px(s.paddingBottom)];
  }
  // The window takes the end size first, then the card grows inside it.
  function growTo(h){
    if (holdSize) clearTimeout(holdSize);
    holdSize = setTimeout(function(){ holdSize = 0; postSize(); }, 380);
    var room = wrapRoom();
    sendSize(Math.max(lastW, resW + room[0]), Math.max(lastH, h + room[1]));
    pill.style.height = h + 'px';
  }
  // 「展开」 (user 12-18): the whole reply, the user closes it; 「收起」 (user 12-22): three lines again, and it goes by itself.
  var resOpen = false;
  $('rmore').addEventListener('click', function(e){
    e.stopPropagation();
    resOpen = !resOpen;
    layResult();
    if (resOpen) stopHideTimer(); else { hideLeft = resMs; hideSoon(resMs, 'result'); }
  });
  function endResult(){
    resOpen = false; resId = '';
    if (!pill.classList.contains('result')) return;
    pill.classList.remove('result'); pill.classList.remove('one'); pill.classList.remove('opened');
    pill.style.height = '';
    stopBtn.classList.remove('inres');
    workLook();
    fit();
  }
  // Not while the input holds the keyboard (opened to add to it): the card would hide it under the user's hands.
  function canGrow(){ return rec.state === 'idle' && !busy && !curAsk && !text.value.trim() && !(document.hasFocus() && document.activeElement === text); }

  // ── recording: 16 kHz mono PCM16 WAV, what the speech worker wants ──
  // gen: each start gets a number; a getUserMedia that comes back after a
  // newer start (or a discard) stops its stream instead of taking over, so
  // two quick presses never leave a microphone open.
  // pid: this recording's request id, already used for the partials (what
  // was said so far, sent while still talking so the plugin can open the app
  // before the sentence ends) and then for the final audio.
  var rec = {state:'idle', hrt:null, gen:0, stream:null, swap:'', swapping:null, feed:null, rawZeros:0, ctx:null, actx:null, node:null, src:null, chunks:[], rate:48000, peak:0, words:false, finishWhenReady:false, pid:'', partialTimer:0, partialBusy:false, partialSent:false, pressAt:0, micMs:0, early:false, earlyTimer:0};
  // Sent while talking, up to PARTIAL_MAX seconds: the plugin opens the app
  // early and sends back what it heard, shown in the box as the user talks.
  var PARTIAL_EVERY = 450, PARTIAL_MIN = 0.6, PARTIAL_MAX = 30;
  function newId(){ return 'q' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function sendPartial(){
    if (rec.state !== 'on' || rec.partialBusy || (talk && talk.rt) || (rec.hrt && rec.hrt.on)) return; // heard as it is said: no pieces to hear here
    var chunks = rec.chunks.slice(), rate = rec.rate, n = 0;
    chunks.forEach(function(c){ n += c.length; });
    var secs = n / rate;
    if (secs > PARTIAL_MAX) { clearInterval(rec.partialTimer); rec.partialTimer = 0; return; }
    if (secs < PARTIAL_MIN || rec.peak < 0.015) return;
    rec.partialBusy = true; rec.partialSent = true;
    // Back for the sentence it was sent for only (hands-free, the next one on the same microphone has its own).
    var pid = rec.pid;
    post('/quick/partial', {id: pid, audio: encodeWav(chunks, n, rate), micMs: Math.max(0, rec.micMs)}).catch(function(){}).then(function(){ if (pid === rec.pid) rec.partialBusy = false; });
  }
  // The audio graph is made once and only resumed, while the microphone
  // opens: what the microphone hears before the graph runs is lost.
  function audioCtx(){
    if (!rec.actx) { var AC = window.AudioContext || window.webkitAudioContext; rec.actx = new AC(); }
    resumeCtx(rec.actx);
    return rec.actx;
  }
  function resumeCtx(c){
    if (c.state !== 'running') { try { c.resume().catch(function(){}); } catch (e) {} }
  }
  // The solo key went down, a hold or not not known yet (the shell: half a second): the microphone opens already, so the
  // first words are not lost. Nothing of it shows, and what is heard stays here until it is a hold or a double tap
  // (micSure); otherwise (unlisten, or nothing said about it in EARLY_MAX_MS) it is thrown away.
  var EARLY_MAX_MS = 900;
  function micEarly(at){
    if (rec.state !== 'idle' || talk || voiceOff()) return;
    rec.pressAt = at || Date.now();
    rec.early = true;
    rec.earlyTimer = setTimeout(micNever, EARLY_MAX_MS);
    startMic(false);
    if (rec.state === 'idle') earlyEnd();
  }
  function earlyEnd(){ rec.early = false; if (rec.earlyTimer) { clearTimeout(rec.earlyTimer); rec.earlyTimer = 0; } }
  function micNever(){ if (rec.early) discardMic(); }
  function micSure(){
    if (!rec.early) return;
    earlyEnd();
    if (ime.pid || ime.mode === 'voice' || ime.mode === 'maybe') imeDrop(text.value.trim() ? 'typed' : '');
    micAsk = curAsk ? curAsk.id : '';
    if (rec.state === 'on') micSend();
  }
  // What the microphone hears goes on to be heard as it is said (a hold; under this recording's id), what it heard
  // before that first.
  function micSend(){
    rtHoldEnd(false);
    if (!talk) rec.hrt = rtStart(rec.pid, true);
    if (rec.hrt) rec.chunks.forEach(function(d){ rtHoldFeed(rec.hrt, rtPcm(rec.hrt, d, rec.rate), loudest(d)); });
    rec.partialTimer = setInterval(sendPartial, PARTIAL_EVERY);
  }
  function startMic(show){
    if (voiceOff()) { voiceOffShow(); return; } // no way to hear it for now: the key records nothing (its words again, if any)
    if (show) uiListen();
    if (rec.state !== 'idle') return;
    micAsk = curAsk ? curAsk.id : '';
    // Words being said into the input by an input method: Qiao's own listening takes over, they stay as typed.
    if (!rec.early && (ime.pid || ime.mode === 'voice' || ime.mode === 'maybe')) imeDrop(text.value.trim() ? 'typed' : '');
    var gen = ++rec.gen, t0 = rec.pressAt || Date.now();
    rec.pressAt = 0;
    rec.state = 'starting'; rec.chunks = []; rec.peak = 0; rec.words = false; rec.finishWhenReady = false; rec.micMs = 0;
    var kept = linger;
    if (kept && talk) { clearTimeout(kept.timer); linger = null; micOn(kept.stream, kept.ctx, gen, t0, kept); return; }
    lingerEnd();
    var ctx = null;
    try { ctx = audioCtx(); } catch (e) {} // made again below; failing there shows why
    navigator.mediaDevices.getUserMedia({audio: micAudio(false)}).then(function(stream){
      if (gen !== rec.gen) { stream.getTracks().forEach(function(t){ t.stop(); }); return; }
      micOn(stream, ctx, gen, t0, null);
    }).catch(function(err){
      if (gen !== rec.gen) return;
      var early = rec.early;
      releaseMic();
      if (early) return; // asked again, and said, once it is a hold
      setNote('', '');
      if (err && err.name === 'NotAllowedError') setBubble('Qiao 还没有麦克风权限', true, true);
      else setBubble('用不了麦克风：' + (err && err.message || err), true);
    });
  }
  // Samples in one buffer of the microphone (43 ms at 48 kHz): each goes on to be heard as it comes.
  var MIC_BLOCK = 2048;
  // The microphone is open: heard from here. kept: the one of the hold just let go, going on (linger), with what
  // it heard since.
  function micOn(stream, ctx, gen, t0, kept){
      rec.stream = stream;
      micWatch(stream, gen);
      rec.ctx = ctx = ctx || audioCtx();
      resumeCtx(ctx); // allowed now that the page captures
      rec.rate = ctx.sampleRate;
      rec.src = kept ? kept.src : ctx.createMediaStreamSource(stream);
      var node = rec.node = kept ? kept.node : ctx.createScriptProcessor(MIC_BLOCK, 1, 1);
      // Into rec.chunks as it is now: hands-free, each sentence starts a new one (talkCut) on the same microphone.
      // From whichever microphone is the one now (micFree changes it over: this one stops at that buffer, the new one
      // goes on from its own; a buffer more or less there). Every buffer of one microphone goes in.
      rec.node.onaudioprocess = function(e){
        if (gen !== rec.gen || rec.node !== node) return;
        var d = e.inputBuffer.getChannelData(0);
        // Waiting for the other microphone: buffers of nothing here counted (does this one break off meanwhile?).
        if (rec.swap === 'opening' && !micSound(d)) rec.rawZeros++;
        rec.feed(d);
      };
      rec.feed = function(d){
        if (gen !== rec.gen) return;
        // How long after the key went down the first sound came in (what
        // was said before it is lost): reported with the recording.
        if (!rec.micMs) rec.micMs = Math.max(1, Math.round(Date.now() - t0 - 1000 * d.length / rec.rate));
        // What the box says out loud is not what the user said: silence instead.
        if (talking()) { rec.chunks.push(new Float32Array(d.length)); if (talk && talk.rt) rtFeed(talk.rt, rtPcm(talk.rt, new Float32Array(d.length), rec.rate), false); if (rec.hrt) rtHoldFeed(rec.hrt, rtPcm(rec.hrt, new Float32Array(d.length), rec.rate), 0); return; }
        rec.chunks.push(new Float32Array(d));
        var m = 0; for (var i = 0; i < d.length; i += 16) { var a = Math.abs(d[i]); if (a > m) m = a; }
        if (m > rec.peak) rec.peak = m;
        level(m);
        var wasLoud = talk ? talk.loudAt : 0;
        talkLevel(m, 1000 * d.length / rec.rate);
        // Heard as it is said: the sound goes on to the plugin while someone speaks (the level above the room).
        if (talk && talk.rt) rtFeed(talk.rt, rtPcm(talk.rt, d, rec.rate), talk.loudAt !== wasLoud);
        // Held down: all of it goes on to the plugin, heard as it is said.
        if (rec.hrt) rtHoldFeed(rec.hrt, rtPcm(rec.hrt, d, rec.rate), m);
      };
      if (!kept) { rec.src.connect(rec.node); rec.node.connect(rec.ctx.destination); }
      rec.state = 'on';
      rec.pid = newId(); rec.partialBusy = false; rec.partialSent = false;
      if (!rec.early) micSend();
      if (kept) goOn(kept);
      if (rec.finishWhenReady) finishMic();
      micFree(); // hands-free (the mic button, or a double tap's second press while this one opened)
  }
  // ── a hold let go, and the key again at once: it listens on (user 12-22) ──
  // The recording is handed over at the release as ever; the microphone stays open LINGER_MS more (the shell takes
  // the key again within 300 ms), so nothing said between is lost. Not pressed again: closed, what it heard gone.
  var LINGER_MS = 450, linger = null;
  function lingerStart(rate, heard){
    var l = {stream: rec.stream, src: rec.src, node: rec.node, ctx: rec.ctx, rate: rate, heard: heard, chunks: [], timer: 0};
    rec.stream = rec.src = rec.node = rec.ctx = null; // releaseMic leaves them open
    l.node.onaudioprocess = function(e){ var d = e.inputBuffer.getChannelData(0); l.chunks.push(talking() ? new Float32Array(d.length) : new Float32Array(d)); };
    l.timer = setTimeout(lingerEnd, LINGER_MS);
    linger = l;
  }
  function lingerEnd(){
    var l = linger;
    if (!l) return;
    linger = null;
    clearTimeout(l.timer);
    try { l.node.disconnect(); l.src.disconnect(); } catch (e) {}
    l.stream.getTracks().forEach(function(t){ t.stop(); });
    if (rec.state === 'idle') { try { l.ctx.suspend().catch(function(){}); } catch (e) {} }
  }
  function loudest(d){ var m = 0; for (var i = 0; i < d.length; i += 16) { var a = Math.abs(d[i]); if (a > m) m = a; } return m; }
  // Hands-free goes on from it: the room is known from the hold already (not measured from the user's own words),
  // and what was heard since the release is the beginning of the first sentence.
  function goOn(l){
    rec.micMs = -1; // no press to measure from
    var now = Date.now(), at = now;
    var all = l.heard.concat(l.chunks);
    for (var i = all.length - 1; i >= 0 && now - at <= TALK_FLOOR_WIN; i--) {
      var m = loudest(all[i]);
      if (m > 0) talk.levels.unshift({at: at, m: m});
      at -= 1000 * all[i].length / l.rate;
    }
    if (talk.levels.length) { talk.firstAt = talk.levels[0].at; talkFloor(now); }
    l.chunks.forEach(function(d){
      var m = loudest(d), loud = talk.levels.length > 0 && m > talkThreshold();
      rec.chunks.push(d);
      if (m > rec.peak) rec.peak = m;
      if (loud) { talk.heard = true; talk.loudAt = now; talk.loudMs += 1000 * d.length / l.rate; }
      if (talk.rt) rtFeed(talk.rt, rtPcm(talk.rt, d, l.rate), loud);
    });
  }
  // What the microphone is opened with. Always first as it is: call processing (echo cancellation with its noise
  // and level work) gives nothing for its first half second or so (user 12-18: 「打开微信」 came out as 「开微信」).
  // Hands-free (free): the computer's own sound taken out of it (a video, music, the other side of a call, the box's
  // own sounds are not the user) — a second microphone opened so (micFree), taken over from once it gives sound.
  // Windows: all of the computer's sound ('all'), not only the page's own; where that is not known it is taken as on.
  var EC_ALL = /Windows/.test((navigator && navigator.userAgent) || '');
  function micAudio(free){ return {channelCount:1, echoCancellation: free ? (EC_ALL ? 'all' : true) : false, noiseSuppression:false, autoGainControl:false}; }
  // Hands-free: the microphone with the computer's own sound taken out is opened beside the one as it is, which goes
  // on being heard until the new one gives its first buffer with sound in it (before that: nothing, the processing
  // starting); then the new one is heard and the old one closed. How long that took goes to the shell's log, with
  // how many buffers of nothing the old one gave meanwhile (rec.rawZeros). It cannot be opened, gives no sound in
  // MIC_FREE_WAIT_MS, or ends first: the one as it is goes on (logged too). rec.swap: '' | 'opening' | 'done' |
  // 'failed' (once per microphone opened).
  var MIC_FREE_WAIT_MS = 3000;
  function micFree(){
    if (!talk || rec.state !== 'on' || !rec.stream || rec.swap) return;
    var gen = rec.gen, at = Date.now();
    rec.swap = 'opening'; rec.rawZeros = 0;
    navigator.mediaDevices.getUserMedia({audio: micAudio(true)}).then(function(stream){
      if (gen !== rec.gen || !talk) { stream.getTracks().forEach(function(t){ t.stop(); }); return; }
      var src = rec.ctx.createMediaStreamSource(stream), node = rec.ctx.createScriptProcessor(MIC_BLOCK, 1, 1);
      var sw = rec.swapping = {stream: stream, src: src, node: node, timer: 0};
      node.onaudioprocess = function(e){
        if (gen !== rec.gen) return;
        var d = e.inputBuffer.getChannelData(0);
        if (rec.node !== node) {
          if (rec.swapping !== sw || !micSound(d)) return; // nothing yet: the one as it is goes on
          clearTimeout(sw.timer);
          var old = {stream: rec.stream, src: rec.src, node: rec.node};
          rec.stream = stream; rec.src = src; rec.node = node; rec.swap = 'done'; rec.swapping = null;
          try { old.node.disconnect(); old.src.disconnect(); } catch (x) {}
          old.stream.getTracks().forEach(function(t){ t.stop(); });
          micNote('free', Date.now() - at, '', rec.rawZeros);
        }
        rec.feed(d);
      };
      src.connect(node); node.connect(rec.ctx.destination);
      micWatch(stream, gen);
      sw.timer = setTimeout(function(){
        if (gen !== rec.gen || rec.swapping !== sw) return;
        micDrop(sw);
        micNote('free-timeout', Date.now() - at, '', rec.rawZeros);
      }, MIC_FREE_WAIT_MS);
    }).catch(function(err){
      if (gen !== rec.gen) return;
      rec.swap = 'failed';
      micNote('free-failed', Date.now() - at, err && err.name || '', rec.rawZeros);
    });
  }
  // The microphone opened beside, not taken over: closed, the one as it is goes on.
  function micDrop(sw){
    clearTimeout(sw.timer);
    if (rec.swapping === sw) { rec.swapping = null; rec.swap = 'failed'; }
    try { sw.node.disconnect(); sw.src.disconnect(); } catch (x) {}
    sw.stream.getTracks().forEach(function(t){ t.stop(); });
  }
  function micSound(d){ for (var i = 0; i < d.length; i++) if (d[i] !== 0) return true; return false; }
  // The microphone being heard ended by the system (unplugged, taken by another app): listening stops, the box says so.
  function micWatch(stream, gen){
    var tr = stream.getAudioTracks ? stream.getAudioTracks()[0] : null;
    if (!tr) return;
    tr.onended = function(){
      if (gen !== rec.gen) return;
      if (rec.swapping && rec.swapping.stream === stream) { micDrop(rec.swapping); micNote('free-ended', 0, '', rec.rawZeros); return; }
      if (rec.stream !== stream) return;
      if (rec.early) { discardMic(); return; } // nobody was told it is open
      micNote('ended', 0);
      if (talk) talkStop(false); else discardMic();
      setBubble('麦克风断开了', true);
    };
  }
  function micNote(what, ms, why, zeros){ post('/quick/micnote', {what: what, ms: Math.max(0, Math.round(ms || 0)), why: why || '', zeros: zeros || 0}).catch(function(){}); }
  function level(m){
    var v = Math.min(1, m * 4);
    mic.classList.toggle('loud', mic.classList.contains('on') && m > (talk ? talkThreshold() : 0.015));
    for (var i = 0; i < 5; i++) barTo[i] = 4 + 10 * v * (0.6 + 0.4 * Math.sin(Date.now() / 90 + i));
    if (leadKind === 'listen' && !leadFrame) leadDraw();
  }
  function releaseMic(){
    endHoldTip();
    earlyEnd();
    rec.gen++;
    rtHoldEnd(false); // still held down here (not let go as finishMic, fillMic do): thrown away
    if (rec.partialTimer) { clearInterval(rec.partialTimer); rec.partialTimer = 0; }
    rec.partialBusy = false;
    try { rec.node && rec.node.disconnect(); rec.src && rec.src.disconnect(); } catch (e) {}
    // The microphone opened beside it, not taken over yet (micFree): closed too.
    var sw = rec.swapping;
    if (sw) micDrop(sw);
    if (!linger) try { rec.ctx && rec.ctx.suspend().catch(function(){}); } catch (e) {}
    if (rec.stream) rec.stream.getTracks().forEach(function(t){ t.stop(); });
    rec.stream = rec.ctx = rec.node = rec.src = rec.swapping = rec.feed = null; rec.swap = ''; rec.rawZeros = 0;
    rec.state = 'idle'; rec.finishWhenReady = false;
    mic.classList.remove('on'); mic.classList.remove('dim'); mic.classList.remove('loud'); mic.title = '说话'; pill.classList.remove('rec');
  }
  function discardMic(){
    var listening = !!bars.className;
    // Thrown away (Esc, closed, a tap): a guess from what was already sent must not open an app any more.
    if (rec.partialSent && rec.pid) post('/quick/partial', {id: rec.pid, drop: true}).catch(function(){});
    rec.partialSent = false;
    releaseMic(); rec.chunks = [];
    if (listening) setNote('', '');
  }
  function uiListen(){ mic.classList.add('on'); mic.title = '结束录音'; pill.classList.add('rec'); setBubble(''); setNote('listen', listenWords()); stopHideTimer(); }
  // Hands-free (user 12-22): said so, the key need not be held.
  function listenWords(){ return talk ? '一直在听…' : '在听…'; }
  // Hands-free, each tick: the words last heard go back to it after LIVE_STAY_MS of quiet; ending: about to stop by itself.
  var LIVE_STAY_MS = 4000, liveAt = 0;
  // over: said in place of the words while listening is about to end by itself. With the end near for want of anything
  // said to Qiao (talk.closing), words just heard are shown first: the user may be starting to say something.
  var CLOSE_STAY_MS = 1500;
  function talkNote(over){
    if (bars.className !== 'on') return;
    var now = Date.now(), loud = Math.max(talk.loudAt || 0, talk.rt && talk.rt.loudAt || 0);
    if (note.className === 'live' && (over ? talk.closing && now - liveAt < CLOSE_STAY_MS : now - Math.max(liveAt, loud) < LIVE_STAY_MS)) return;
    var words = over || listenWords();
    if (note.className === 'live' || note.textContent !== words) setNote('listen', words);
  }
  // Nothing said in it: too quiet all through, and no words heard of it as it was said (a quiet microphone: the
  // words are heard all the same).
  function micQuiet(peak, words){ return peak < 0.015 && !words; }
  // Esc while recording: what was said goes into the input, not sent.
  function fillMic(){
    if (rec.early) { discardMic(); return; } // not known to be a hold: nothing said to the box
    if (rec.state !== 'on') { discardMic(); return; }
    var chunks = rec.chunks, rate = rec.rate, quiet = micQuiet(rec.peak, rec.words), pid = rec.pid;
    var n = 0; chunks.forEach(function(c){ n += c.length; });
    var held = !!(rec.hrt && rec.hrt.on); // still heard as it is said (not refused): the plugin waits for those words
    rtHoldEnd(!(n / rate < 0.35 || quiet)); // what was said, heard as it was said, comes back as the words
    rec.partialSent = false;
    releaseMic();
    if (n / rate < 0.35 || quiet) { post('/quick/partial', {id: pid, drop: true}).catch(function(){}); setNote('', ''); text.focus(); return; }
    filling[pid] = true;
    submit(held ? {audio: encodeWav(chunks, n, rate), id: pid, fill: true, held: true} : {audio: encodeWav(chunks, n, rate), id: pid, fill: true});
  }
  // cut: the last sentence of hands-free listening after others went (the plugin drops it quietly if it has no words).
  // keep: the key let go: the microphone stays a moment for the key again (linger).
  function finishMic(cut, keep){
    if (rec.early) { discardMic(); return; }
    if (rec.state === 'starting') { rec.finishWhenReady = true; return; }
    if (rec.state !== 'on') return;
    var chunks = rec.chunks, rate = rec.rate, quiet = micQuiet(rec.peak, rec.words), peak = rec.peak, pid = rec.pid, micMs = rec.micMs;
    var n = 0; chunks.forEach(function(c){ n += c.length; });
    // Held down: the plugin finishes what it heard as it was said; the recording below goes as ever (heard from
    // those words, or the old way if they did not come).
    var held = !!(rec.hrt && rec.hrt.on);
    rtHoldEnd(!(n / rate < 0.35 || quiet));
    rec.partialSent = false; // handed over as a whole: nothing to drop any more
    if (keep && !talk && rec.stream && !rec.swapping) lingerStart(rate, chunks);
    releaseMic();
    if (n / rate < 0.35 || quiet) { if (n / rate >= 0.35) micNote('quiet', 1000 * n / rate, '', Math.round(peak * 10000)); nothingHeard(); return; }
    var body = {audio: encodeWav(chunks, n, rate), id: pid, micMs: micMs}; // -1 (a later sentence of hands-free listening): the shell takes it as not measured
    if (held) body.held = true; // the plugin has its words, heard as it was said (only then does it wait for them)
    if (cut === true) { body.talk = true; talkCuts[pid] = true; }
    submit(body);
    // Esc in the next BACK_MS takes it back into the input (user 12-18: Esc is awkward while the shortcut is held).
    backId = pid; backUntil = Date.now() + BACK_MS;
  }
  var BACK_MS = 2000, backId = '', backUntil = 0;
  // Voice cannot be heard for now (no way to it: signed out, switched off, the account refused): until then the
  // key and the mic button do nothing. Open again at once once something is heard, or the plugin starts afresh
  // (signed in again: voice-on).
  // voiceOffSay: what the plugin said to show for it (today's voice used up), shown again at each press meanwhile.
  var VOICE_OFF_MS = 60000, voiceOffUntil = 0, voiceOffTimer = 0, voiceOffSay = '';
  function voiceOff(){ return Date.now() < voiceOffUntil; }
  function voiceOnNow(){
    if (!voiceOffUntil) return;
    voiceOffUntil = 0; voiceOffSay = ''; mic.style.display = ''; clearTimeout(voiceOffTimer);
  }
  // The words for it, as a request that failed shows them.
  function voiceOffShow(){
    if (!voiceOffSay) return;
    if (bars.className !== 'on') setNote('', running && !stopping ? workNote : '');
    resMs = resTime(true, voiceOffSay);
    setBubble(voiceOffSay, true);
    if (rec.state === 'idle' && !running) hideSoon(resMs, 'result');
  }
  // ms: how long the plugin says (today's voice used up: till tomorrow); otherwise VOICE_OFF_MS.
  function voiceOffNow(ms, words){
    voiceOffSay = words || '';
    var wait = typeof ms === 'number' && ms > 0 ? Math.min(ms, 26 * 3600000) : VOICE_OFF_MS;
    voiceOffUntil = Date.now() + wait;
    mic.style.display = 'none';
    clearTimeout(voiceOffTimer);
    voiceOffTimer = setTimeout(function(){ voiceOffUntil = 0; voiceOffSay = ''; mic.style.display = ''; }, wait);
  }
  function takeBack(){
    if (!backId || Date.now() > backUntil) return false;
    var id = backId;
    backId = ''; backUntil = 0;
    filling[id] = true;
    setNote('busy', '');
    post('/quick/stop', {id: id, back: true}).catch(function(){});
    return true;
  }
  // ── hands-free: a double tap of the key, or the mic button (user 12-21) ──
  // Listens on, sentence after sentence, the microphone open the whole time:
  // each sentence is handed over at its end (talkCut) and the next one goes on
  // in the same recording, nothing lost between them. A sentence ends when
  // the words heard so far stop changing (the plugin's 'over' status: music
  // or a fan under the pause does not matter), or after a pause once speech
  // was heard, or at TALK_MAX_MS. Listening ends at the key again or the mic
  // button (the sentence being said is sent, talk-end), at Esc (thrown away),
  // as the box closes, with nothing said for TALK_IDLE_MS, or at
  // TALK_TOTAL_MS (sent; user 12-21: 2 h, only a safety cap — listening ends when nobody speaks
  // and nothing is worked on).
  // Speech is a level above the room's, times TALK_FLOOR_TIMES within
  // TALK_MIN..TALK_TOP. The room: the quieter part (TALK_FLOOR_Q) of the
  // last TALK_FLOOR_WIN, followed down at once and up slowly (at most
  // TALK_RISE times a second), so a sound that goes on becomes the room; the
  // first TALK_FLOOR_MS only measure it. Up only with no new words for
  // TALK_RISE_WORDS_MS: a long sentence said on is not the room (music or a
  // fan make no words). Not the room: buffers of nothing (a microphone not
  // giving sound yet) and the box's own voice (talking()). The room is kept
  // from one sentence to the next.
  // While words still came in the last TALK_WORDS_MS, a pause is not one.
  // Nothing loud enough by TALK_SILENT_MS but words heard: sent once no new
  // words came for TALK_WORDS_END_MS (or the plugin's over).
  // The next sentence begins with the last TALK_CARRY_MS of the one before (a
  // soft first sound under the level is not cut off). A sentence with no
  // words heard and under TALK_SOUND_MS above the level (a click, a cough) is
  // not sent; TALK_IDLE_MS counts from the last sentence with words in it
  // (or the start), and not while something is worked on (from its end
  // afresh). Quiet with no words past TALK_TRIM_MS: only the last
  // TALK_TRIM_KEEP_MS of it is kept (talkTrim). TALK_MAX_MS counts from what
  // the sentence's recording begins with (cutAt: its start, or the trim).
  var TALK_FLOOR_MS = 300, TALK_PAUSE_MS = 1200, TALK_SILENT_MS = 8000, TALK_MAX_MS = 60000,
      TALK_MIN = 0.02, TALK_TOP = 0.15, TALK_FLOOR_TIMES = 3, TALK_TICK = 100,
      TALK_FLOOR_WIN = 3000, TALK_FLOOR_Q = 0.2, TALK_RISE = 2, TALK_WORDS_MS = 1000, TALK_RISE_WORDS_MS = 1500, TALK_WORDS_END_MS = 1600,
      TALK_IDLE_MS = 30000, TALK_TOTAL_MS = 7200000, TALK_CARRY_MS = 300, TALK_SOUND_MS = 200, TALK_TRIM_MS = 4500, TALK_TRIM_KEEP_MS = 1500;
  // What counts as words: what was heard less its marks and spaces (as the plugin's MARKS).
  // Listening ends this long after the last sentence taken as said to Qiao (oursAt: something came of it), what is worked on not counted.
  var TALK_OURS_MS = 60000, TALK_OURS_MORE_MS = 30000, TALK_OURS_QUIET_MS = 3000;
  // Talking with someone else, listening forgotten (user 12-22; dropped with chat): over CHAT_END_MS after the first of
  // at least two such sentences with nothing said to Qiao since, once nobody speaks for CHAT_QUIET_MS (CHAT_MORE_MS at
  // most). The box says why.
  var CHAT_END_MS = 30000, CHAT_QUIET_MS = 1000, CHAT_MORE_MS = 5000, CHAT_SAY = '你在和别人说话，先不听了';
  var TALK_MARKS = /[\s。．.!！?？，,、；;：:…'"“”‘’「」（）()]/g;
  // While hands-free: {id (the shell's number; '' until it answers the mic button), since (listening began),
  // idleAt (the last sentence sent, or since), at (this sentence began), cutAt (its recording begins there:
  // at, or a trim since; for TALK_MAX_MS), firstAt, levels, floor, floorAt (the
  // room), heard, loudAt, loudMs, words, wordsAt (this sentence), sent (sentences handed over), timer}.
  var talk = null;
  // Sentences handed over while listening that the plugin has not taken up yet (still being heard): the box
  // shows it is busy with them once listening ends.
  var talkPend = {};
  // Sentences cut from listening (sent with talk): the plugin drops one with no words in it, saying nothing.
  var talkCuts = {};
  function startTalk(id){
    if (voiceOff()) { voiceOffShow(); return; }
    hush(); unleave(); endResult(); stopHideTimer();
    if (talk) endTalk();
    heldEnd = null; // an end kept from the last listening is not shown when this one ends
    rtHoldEnd(false); // a hold going on becomes hands-free: heard the hands-free way from here
    var now = Date.now();
    talk = {id: id || '', since: now, idleAt: now, oursAt: now, chatAt: 0, chats: 0, at: now, cutAt: now, firstAt: 0, levels: [], floor: -1, floorAt: 0, heard: false, loudAt: 0, loudMs: 0, words: '', wordsAt: 0, sent: 0, timer: setInterval(talkTick, TALK_TICK)};
    talk.rt = rtStart();
    micSure();
    if (rec.state === 'idle') rec.pressAt = now;
    rec.finishWhenReady = false; // a short hold let go before its microphone opened: that one is heard from here
    startMic(true);
    micFree();
  }
  // The mic button: the page listens at once and tells the shell (its next key press ends it); the number
  // comes back. Ended before it came: the shell is told that one is over too.
  function claimTalk(){
    var t = talk;
    post('/quick/talk').then(function(r){ return r.ok ? r.json() : null; }).then(function(v){
      if (!v || !v.id) return;
      if (talk === t && !t.id) t.id = String(v.id);
      else post('/quick/talked', {id: String(v.id)}).catch(function(){});
    }).catch(function(){});
  }
  // m: a buffer's level, ms long.
  function talkLevel(m, ms){
    if (!talk || !(m > 0)) return;
    var now = Date.now();
    if (!talk.firstAt) talk.firstAt = now;
    talk.levels.push({at: now, m: m});
    while (now - talk.levels[0].at > TALK_FLOOR_WIN) talk.levels.shift();
    talkFloor(now);
    if (now - talk.firstAt < TALK_FLOOR_MS) return;
    if (m > talkThreshold()) { talk.heard = true; talk.loudAt = now; talk.loudMs += ms || 0; }
  }
  function talkFloor(now){
    var ms = talk.levels.map(function(l){ return l.m; }).sort(function(a, b){ return a - b; });
    var q = ms[Math.floor((ms.length - 1) * TALK_FLOOR_Q)], dt = talk.floorAt ? now - talk.floorAt : 0;
    talk.floorAt = now;
    if (talk.floor < 0 || q <= talk.floor) talk.floor = q;
    else if (now - talk.wordsAt > TALK_RISE_WORDS_MS) talk.floor = Math.min(q, Math.max(talk.floor, TALK_MIN / TALK_FLOOR_TIMES) * Math.pow(TALK_RISE, dt / 1000));
  }
  function talkThreshold(){ return Math.min(TALK_TOP, Math.max(TALK_MIN, Math.max(0, talk.floor) * TALK_FLOOR_TIMES)); }
  function talkWords(t){
    var w = String(t || '').replace(TALK_MARKS, '');
    if (talk && w && w !== talk.words) { talk.words = w; talk.wordsAt = Date.now(); }
  }
  function talkTick(){
    if (!talk) return;
    if (rec.state === 'idle') { endTalk(); afterTalk(); return; } // ended another way (closed, no microphone)
    var now = Date.now();
    if (now - talk.since >= TALK_TOTAL_MS) { talkStop(true); return; }
    if (rec.state !== 'on') return;
    // Something worked on (started / steered until its end, or its background run ends): the quiet is the user
    // waiting for it, not counted; once it is over, TALK_IDLE_MS counts afresh.
    if (running) { talk.idleAt = talk.oursAt = now; if (talk.chatAt) talk.chatAt = now; }
    // The last sentence said to Qiao was TALK_OURS_MS ago (user 12-22: with others talking near it the microphone
    // stayed on, and what they said kept going up): over, however much is heard. Someone speaking right then may be
    // the user: that sentence is waited for, TALK_OURS_MORE_MS at most.
    var ownFor = now - talk.oursAt, loud = Math.max(talk.loudAt, talk.rt ? talk.rt.loudAt || 0 : 0, talk.wordsAt);
    if (ownFor >= TALK_OURS_MS + TALK_OURS_MORE_MS || ownFor >= TALK_OURS_MS && now - loud >= TALK_OURS_QUIET_MS) {
      // Someone still speaking: as ended by the key, that sentence is finished and judged as any other.
      mic.classList.remove('dim'); talk.closing = false;
      talkStop(now - loud < TALK_OURS_QUIET_MS);
      return;
    }
    var chatFor = talk.chats > 1 ? now - talk.chatAt : 0;
    if (chatFor >= CHAT_END_MS + CHAT_MORE_MS || chatFor >= CHAT_END_MS && now - loud >= CHAT_QUIET_MS) {
      mic.classList.remove('dim'); talk.closing = false;
      talkStop(false);
      setNote('', '');
      setBubble(CHAT_SAY);
      if (!text.value.trim() && !curAsk) hideSoon(resTime(false, CHAT_SAY), 'result');
      return;
    }
    // Its last RT_IDLE_WARN_MS (and the wait for whoever speaks) shows, as the quiet one's below.
    talk.closing = ownFor >= TALK_OURS_MS - RT_IDLE_WARN_MS;
    // Heard as it is said: the plugin cuts the sentences; here only the idle end, and the recording kept short
    // (what is kept is for the local way, should the line go).
    if (talk.rt) {
      // Nobody spoke for RT_IDLE_MS (user 12-21: 5 min; 12-23: 1 min, what is said later than that is hardly ever for Qiao): over. Its last RT_IDLE_WARN_MS the mic button dims; speaking
      // starts the count again.
      var spoke = Math.max(talk.idleAt, talk.rt.loudAt || 0);
      if (now - spoke >= RT_IDLE_MS) { mic.classList.remove('dim'); talkStop(false); return; }
      var ending = now - spoke >= RT_IDLE_MS - RT_IDLE_WARN_MS;
      mic.classList.toggle('dim', ending || talk.closing);
      talkNote(ending ? '没听到说话，快要停了' : talk.closing ? '快要停了' : '');
      rtTrim();
      return;
    }
    mic.classList.toggle('dim', talk.closing);
    talkNote(talk.closing ? '快要停了' : '');
    if (!talk.heard) {
      if (!talk.wordsAt) talkTrim();
      if (now - talk.at < TALK_SILENT_MS) return;
      if (!talk.wordsAt) { if (now - talk.idleAt >= TALK_IDLE_MS) talkStop(false); return; }
      // Words heard, never loud enough (a soft voice in a loud room): sent once they stop coming.
      if (now - talk.wordsAt >= TALK_WORDS_END_MS || now - talk.cutAt >= TALK_MAX_MS) talkCut();
      return;
    }
    if (now - talk.loudAt >= TALK_PAUSE_MS && now - talk.wordsAt >= TALK_WORDS_MS || now - talk.cutAt >= TALK_MAX_MS) talkCut();
  }
  // The next sentence on the same microphone: a new request id, its own partials; tail: audio it begins with.
  function talkNext(tail){
    rec.chunks = tail || []; rec.peak = 0; rec.words = false;
    rec.pid = newId(); rec.partialBusy = false; rec.partialSent = false;
    rec.micMs = -1; // measured for the first sentence only (the press)
    if (!rec.partialTimer) rec.partialTimer = setInterval(sendPartial, PARTIAL_EVERY); // a long one stopped them
    talk.at = talk.cutAt = Date.now(); talk.heard = false; talk.loudAt = 0; talk.loudMs = 0; talk.words = ''; talk.wordsAt = 0;
  }
  // Quiet so far in this sentence (nothing loud, no words) for over TALK_TRIM_MS: only its last
  // TALK_TRIM_KEEP_MS is kept, so a long wait (something worked on meanwhile) does not pile up, and the next
  // sentence goes with little before it (a soft start, words not back yet, still in it). What the partials
  // were sent of is voided, under a new id from here (a voided one takes no more). The sentence's
  // recording begins here (cutAt, for TALK_MAX_MS); the idle time (at, idleAt) goes on as it was.
  function talkTrim(){
    if (rec.state !== 'on') return;
    var rate = rec.rate, n = 0;
    rec.chunks.forEach(function(c){ n += c.length; });
    if (n <= rate * TALK_TRIM_MS / 1000) return;
    var tail = [], m = 0, peak = 0;
    for (var i = rec.chunks.length - 1; i >= 0 && m < rate * TALK_TRIM_KEEP_MS / 1000; i--) { tail.unshift(rec.chunks[i]); m += rec.chunks[i].length; }
    tail.forEach(function(c){ for (var j = 0; j < c.length; j += 16) { var a = Math.abs(c[j]); if (a > peak) peak = a; } });
    rec.chunks = tail; rec.peak = peak;
    talk.cutAt = Date.now() - Math.round(1000 * m / rate);
    if (rec.partialSent) {
      post('/quick/partial', {id: rec.pid, drop: true}).catch(function(){});
      rec.pid = newId(); rec.partialSent = false; rec.partialBusy = false;
    }
    if (!rec.partialTimer) rec.partialTimer = setInterval(sendPartial, PARTIAL_EVERY);
  }
  // A sentence said: handed over (as a recording let go), the microphone kept for the next one.
  function talkCut(){
    if (!talk || rec.state !== 'on') return;
    var chunks = rec.chunks, rate = rec.rate, peak = rec.peak, pid = rec.pid, micMs = rec.micMs, partial = rec.partialSent;
    var wordsAt = talk.wordsAt, said = !!wordsAt || talk.loudMs >= TALK_SOUND_MS;
    var n = 0; chunks.forEach(function(c){ n += c.length; });
    var tail = [], m = 0;
    for (var i = chunks.length - 1; i >= 0 && m < rate * TALK_CARRY_MS / 1000; i--) { tail.unshift(chunks[i]); m += chunks[i].length; }
    talkNext(tail);
    if (n / rate < 0.35 || micQuiet(peak, !!wordsAt) || !said) {
      // Nothing to send (a click, a cough, a door: no words, loud too briefly): quietly gone, listening goes on.
      if (partial) post('/quick/partial', {id: pid, drop: true}).catch(function(){});
      return;
    }
    // Words heard in it: the user spoke, the idle time starts again (a sound with no words yet waits for the
    // whole sentence's words, onStatus heard).
    talk.sent++;
    if (wordsAt) talk.idleAt = Date.now();
    talkPend[pid] = true; talkCuts[pid] = true;
    submit({audio: encodeWav(chunks, n, rate), id: pid, micMs: Math.max(0, micMs), talk: true}, true);
    micAsk = curAsk ? curAsk.id : ''; // the next sentence begins at the question in sight now
  }
  // Listening ends. send: the sentence being said goes (the key, the mic button, the time limit); nothing in
  // it after others went: nothing more to send. Otherwise it is thrown away (Esc, nothing said).
  function talkStop(send){
    if (!talk) return;
    var t = talk;
    // Heard as it is said. Ended by the key or the button (send): the sentence just said is the plugin's to
    // finish (flush); the recording is kept, the microphone closed, until it says whose that sentence is
    // (rtKeep). Thrown away (Esc, closed): gone, a sentence still waiting there for its last words too.
    if (t.rt) {
      var r = t.rt;
      if (send && r.on) { rtKeep(r); endTalk(true); releaseMic(); talkPend[r.id] = true; afterTalk(); return; }
      endTalk(false); discardMic(); afterTalk(); return;
    }
    endTalk();
    // Sent as the sentences cut from it are: words, or a sound long enough (a click of the mouse on the way to
    // the button is not); the first one always (nothing said at all says so, as a hold does).
    // (Something more on its way: the end kept from listening waits for what comes of it.)
    if (send && (rec.state === 'starting' || t.wordsAt || t.loudMs >= TALK_SOUND_MS || !t.sent)) { talkPend = {}; finishMic(t.sent > 0); return; }
    discardMic();
    afterTalk();
  }
  // Listening over, nothing sent at its end: the box shows what it still waits for (a sentence being heard),
  // or what is worked on. What it waits for is forgotten then (an answer that never comes holds nothing up).
  // Listening ended by a sentence that also said what to do (talk-end): its words stay in the line until something
  // comes of it (begun: ids something came of), whatever else is still on its way.
  var kept = null, begun = {}; // kept: {id, text}
  function keepWords(){
    if (!kept || text.value.trim()) return false;
    setNote('busy', kept.text);
    return true;
  }
  function afterTalk(){
    var pend = Object.keys(talkPend).length;
    talkPend = {};
    if (rec.state !== 'idle' || busy) return;
    if (keepWords()) return;
    if (pend) setNote('busy', '在识别…');
    else if (running && !stopping && workNote) setNote('', workNote);
    showHeld();
  }
  // Over: the shell takes the next press as a press again. No number yet (the mic button's, still asked for):
  // claimTalk tells the shell once it comes.
  function endTalk(flush){
    if (!talk) return;
    var id = talk.id;
    clearInterval(talk.timer);
    if (talk.rt) rtEnd(talk.rt, flush);
    talk = null;
    if (id) post('/quick/talked', {id: id}).catch(function(){});
  }
  // ── hands-free, heard as it is said (the switch on, quick_audio.go) ──
  // The plugin cuts the sentences and writes them down while they are said (and starts on what is said, as
  // the local way's pieces do); the page only sends the sound: 16 kHz mono PCM16, a buffer (about 85 ms) at a time, and only while someone
  // speaks (the level above the room, as talkLevel): RT_LEAD_MS of what came before goes first, and it goes on
  // RT_TAIL_MS after the last of it (enough for the end of a word; the plugin adds the quiet the recognizer needs to end a
  // sentence, user 12-21: only speech goes up). Nothing said, nothing sent. One post on the way at a time: what comes
  // meanwhile goes in the next one, so posts never queue up behind each other; each says how much of it was
  // speech (v, ms). The words come back as they are heard (talk-words) and each sentence handed over under its
  // own id (talk-said, 'listening id.n').
  // The line cannot be had (no plugin for it, a post fails, or the plugin says talk-local: no key, rate
  // limited, dropped twice, no answer to the sound): the local way from there on, nothing said about it; the
  // recording kept here (the last RT_KEEP_MS, emptied at each sentence handed over) is where it starts — only
  // its last ms (what the plugin says nobody took up, and RT_SLACK_MS more), so nothing is handed over twice.
  // Ended by the key or the button: the sentence just said is the plugin's to finish; the recording is kept
  // until it says whose it is (talk-over: taken up there; talk-local: sent from here as a sentence cut from
  // listening; with no ms, all that was kept), RT_LEFT_WAIT_MS at most (then sent from here); kept for each
  // listening so ended, so a word on an earlier one that comes late is still known. The end or the last
  // sound refused by the shell, or not got there: sent from here at once. Esc within BACK_MS of that end
  // takes the sentence back into the input, as after a recording let go.
  // No pieces of the recording go from here while it is on: the plugin hands on the words it has so far.
  var RT = /*quick-rt*/false;
  var RT_IDLE_MS = 60000, RT_IDLE_WARN_MS = 10000;
  var RT_LEAD_MS = 300, RT_TAIL_MS = 400, RT_KEEP_MS = 15000, RT_POST_MAX = 32000, RT_SLACK_MS = 300, RT_LEFT_WAIT_MS = 12000;
  var rtOwn = {};         // ids of listening heard this way: their sentences are this page's, also after it ended
  var rtLeft = {};        // listening ended by the key whose last sentence is still the plugin's to tell of, by id
  var rtLast = null;      // the latest of them (Esc takes its sentence back)
  // hold: a recording held down (its words one request under its id, the recording's own; at the release the
  // plugin finishes it and the recording sent as ever is heard from them).
  function rtStart(id, hold){
    if (!RT) return null;
    var r = {id: id || newId(), hold: !!hold, on: true, ended: false, flush: false, open: false, loudAt: 0, lead: [], leadN: 0, out: [], outN: 0, outV: 0, busy: false, sum: 0, cnt: 0, next: 0, abs: 0, left: null, saidId: '', heardN: 0, sentN: 0, marks: []};
    rtOwn[r.id] = true;
    rtPost(r, 'start', null, hold ? '&hold=1' : '').then(function(res){ if (!res.ok) rtLocal(r, false); }, function(){ rtLocal(r, false); });
    return r;
  }
  function rtPost(r, op, body, more){
    return fetch(q('/quick/pcm?id=' + encodeURIComponent(r.id) + '&op=' + op + (more || '')), {method: 'POST', body: body});
  }
  // A buffer at the microphone's rate, as 16 kHz PCM16 (each sample the mean of what falls in it).
  function rtPcm(r, d, rate){
    var ratio = rate / 16000, out = [];
    if (!r.next) r.next = ratio;
    for (var j = 0; j < d.length; j++) {
      r.sum += d[j]; r.cnt++;
      if (r.abs + j + 1 >= r.next) { out.push(r.sum / r.cnt); r.sum = 0; r.cnt = 0; r.next += ratio; }
    }
    r.abs += d.length;
    var pcm = new Int16Array(out.length);
    for (var i = 0; i < out.length; i++) { var x = Math.max(-1, Math.min(1, out[i])); pcm[i] = x < 0 ? x * 0x8000 : x * 0x7fff; }
    return pcm;
  }
  function rtFeed(r, pcm, loud){
    if (!r.on || r.ended) return;
    r.heardN += pcm.length;
    var now = Date.now();
    if (loud) {
      r.loudAt = now;
      if (!r.open) { r.open = true; for (var i = 0; i < r.lead.length; i++) rtQueue(r, r.lead[i], 0); r.lead = []; r.leadN = 0; }
    }
    if (r.open) {
      rtQueue(r, pcm, loud ? pcm.length / 16 : 0);
      if (!loud && now - r.loudAt >= RT_TAIL_MS) r.open = false;
      return;
    }
    r.lead.push(pcm); r.leadN += pcm.length;
    while (r.lead.length > 1 && r.leadN - r.lead[0].length >= 16 * RT_LEAD_MS) r.leadN -= r.lead.shift().length;
  }
  // A recording held down: all of it goes (the plugin hears where the words are); voiced as the level says.
  function rtHoldFeed(r, pcm, m){
    if (!r || !r.on || r.ended) return;
    r.heardN += pcm.length;
    rtQueue(r, pcm, m >= 0.015 ? pcm.length / 16 : 0);
  }
  // The recording held down let go (flush: what was said is to be heard; otherwise thrown away).
  function rtHoldEnd(flush){
    var r = rec.hrt;
    rec.hrt = null;
    if (r) rtEnd(r, flush);
  }
  // voiced: ms of it heard as speech.
  function rtQueue(r, pcm, voiced){
    if (!pcm.length) return;
    r.sentN += pcm.length; r.marks.push([r.sentN, r.heardN]);
    while (r.marks.length > 1 && r.heardN - r.marks[0][1] > 16 * RT_KEEP_MS) r.marks.shift();
    r.out.push(pcm); r.outN += pcm.length; r.outV += voiced; rtPump(r);
  }
  function rtPump(r){
    if (r.busy || !r.on) return;
    if (!r.outN) { if (r.ended) rtDone(r); return; }
    var n = Math.min(r.outN, RT_POST_MAX), buf = new Int16Array(n), o = 0, v = Math.round(r.outV);
    while (o < n) {
      var c = r.out[0], k = Math.min(c.length, n - o);
      buf.set(c.subarray(0, k), o); o += k;
      if (k < c.length) r.out[0] = c.subarray(k); else r.out.shift();
    }
    r.outN -= n; r.outV = 0;
    r.busy = true;
    rtPost(r, 'audio', buf.buffer, v ? '&v=' + v : '').then(function(res){ r.busy = false; if (!res.ok) rtFail(r); else rtPump(r); }, function(){ r.busy = false; rtFail(r); });
  }
  // Listening over: what is still to go goes first, then the end (flush: the user ended it, the sentence being
  // said is to be finished).
  function rtEnd(r, flush){
    if (!r || r.ended) return;
    r.ended = true; r.flush = !!flush; r.open = false; r.lead = [];
    if (!r.on) { rtPost(r, 'end', null).catch(function(){}); return; }
    rtPump(r);
  }
  function rtDone(r){
    r.on = false;
    rtPost(r, 'end', null, r.flush ? '&flush=1' : '').then(function(res){ if (!res.ok) rtFail(r); }, function(){ rtFail(r); });
  }
  // A post refused or not got there: the local way. Ended by the key: all that was kept goes from here now
  // (the plugin has not heard the end; it says nothing more of it).
  function rtFail(r){
    if (r.left) { rtLeftLocal(r); return; }
    rtLocal(r, false);
  }
  // The plugin's ms (of what was sent, the quiet between not sent) as ms of what was heard here: from where
  // that much before the end of what was sent began, to now.
  function rtSpan(r, ms){
    if (typeof ms !== 'number' || !(ms >= 0)) return undefined;
    if (ms === 0) return 0;
    var at = r.sentN - ms * 16;
    for (var i = 0; i < r.marks.length; i++) {
      var m = r.marks[i];
      if (m[0] > at) return Math.max(ms, (r.heardN - (m[1] - (m[0] - at))) / 16);
    }
    return ms;
  }
  // The last ms of a recording, and RT_SLACK_MS more (no ms said: all of it).
  function rtTail(chunks, rate, ms){
    if (typeof ms !== 'number' || !(ms >= 0)) return chunks;
    if (ms === 0) return [];
    var keep = rate * (ms + RT_SLACK_MS) / 1000, out = [], n = 0;
    for (var i = chunks.length - 1; i >= 0 && n < keep; i--) { out.unshift(chunks[i]); n += chunks[i].length; }
    return out;
  }
  // The local way from here on (theirs: the plugin said so, with what is left to this page, ms).
  function rtLocal(r, theirs, ms){
    if (!r || !r.on) return;
    r.on = false; r.out = []; r.outN = 0; r.outV = 0; r.lead = []; r.open = false;
    if (!theirs) rtPost(r, 'end', null).catch(function(){});
    if (talk && talk.rt === r) {
      talk.rt = null; talk.cutAt = Date.now();
      if (theirs && rec.state === 'on') { rec.chunks = rtTail(rec.chunks, rec.rate, rtSpan(r, ms)); if (!rec.chunks.length) talk.heard = false; }
    }
  }
  function rtTrim(){
    var keep = rec.rate * RT_KEEP_MS / 1000, n = 0;
    rec.chunks.forEach(function(c){ n += c.length; });
    while (rec.chunks.length > 1 && n - rec.chunks[0].length >= keep) n -= rec.chunks.shift().length;
  }
  // Ended by the key: the recording kept for the plugin's word on its last sentence.
  function rtKeep(r){
    r.left = {chunks: rec.chunks, rate: rec.rate, at: Date.now(), back: false};
    rec.chunks = [];
    rtLeft[r.id] = r; rtLast = r;
    // No word in time: sent from here (unless the sentence was handed over there already, its end not heard).
    r.leftTimer = setTimeout(function(){ if (r.saidId) { var L = rtLeftDone(r); rtLeftNone(L); } else rtLeftLocal(r); }, RT_LEFT_WAIT_MS);
  }
  function rtLeftDone(r){
    var L = r.left;
    clearTimeout(r.leftTimer);
    r.left = null;
    delete rtLeft[r.id];
    if (rtLast === r) rtLast = null;
    return L;
  }
  // Nothing of it was handed over (no words in it): the box no longer waits.
  function rtLeftNone(L){
    if (talk || rec.state !== 'idle' || !busy) return;
    if (!L.back && keepWords()) return;
    setNote('', running && !stopping ? workNote : '');
    if (L.back) text.focus();
    showHeld();
  }
  // The plugin left the last sentence to this page: sent as one cut from listening (or, taken back with Esc,
  // heard into the input).
  function rtLeftLocal(r, ms){
    var L = r.left;
    if (!L) return;
    rtLeftDone(r);
    var chunks = rtTail(L.chunks, L.rate, rtSpan(r, ms)), n = 0, peak = 0;
    chunks.forEach(function(c){ n += c.length; for (var j = 0; j < c.length; j += 16) { var a = Math.abs(c[j]); if (a > peak) peak = a; } });
    if (n / L.rate < 0.35 || peak < 0.015) { rtLeftNone(L); return; }
    var pid = newId();
    if (L.back) { filling[pid] = true; submit({audio: encodeWav(chunks, n, L.rate), id: pid, fill: true}); return; }
    talkCuts[pid] = true;
    submit({audio: encodeWav(chunks, n, L.rate), id: pid, micMs: 0, talk: true});
    backId = pid; backUntil = L.at + BACK_MS;
  }
  // Esc just after the key ended it, before the plugin told of the last sentence: it goes into the input.
  function rtBack(){
    var r = rtLast;
    if (!r || !r.left || r.saidId || Date.now() > r.left.at + BACK_MS) return false;
    r.left.back = true;
    setNote('busy', '');
    return true;
  }
  // The plugin's word about listening heard this way; true: it was one.
  function rtStatus(e){
    var id = String(e.id || ''), r = talk && talk.rt, L = rtLeft[id] && rtLeft[id].left ? rtLeft[id] : null;
    if (e.phase === 'talk-words') {
      if (r && e.id === r.id && e.text && rec.state === 'on') { talkWords(e.text); talk.idleAt = Date.now(); liveNote(e.text); }
      return true;
    }
    if (e.phase === 'talk-local') {
      if (r && e.id === r.id) rtLocal(r, true, e.ms);
      // No ms, after a sentence of it was handed over: not all of it again (that sentence would go twice).
      else if (L && L.saidId && typeof e.ms !== 'number') rtLeftDone(L);
      else if (L) rtLeftLocal(L, e.ms);
      return true;
    }
    if (e.phase === 'talk-over') {
      if (L) { var was = rtLeftDone(L); if (!L.saidId) rtLeftNone(was); }
      return true;
    }
    if (e.phase !== 'talk-said') return false;
    var dot = id.lastIndexOf('.'), owner = dot < 0 ? '' : id.slice(0, dot);
    if (!owner || !rtOwn[owner]) return true;
    // A sentence handed over: this page's, said (its ends are spoken of as the user's words); one with no
    // words that comes to nothing goes quietly, as one cut here.
    mine[id] = true; spoken[id] = true; talkCuts[id] = true;
    dropLine(id); // the next sentence: what was shown for the last one goes
    if (r && r.id === owner) {
      talk.idleAt = Date.now(); talk.words = ''; talk.wordsAt = 0; talk.heard = false;
      if (rec.state === 'on') { rec.chunks = []; rec.peak = 0; if (e.text) liveNote(e.text, true); }
      micAsk = curAsk ? curAsk.id : '';
    } else if (rtLeft[owner] && rtLeft[owner].left) {
      // The last sentence of listening ended by the key: Esc now (or already) takes it back into the input.
      var lo = rtLeft[owner];
      lo.saidId = id;
      if (lo.left.back) { filling[id] = true; post('/quick/stop', {id: id, back: true}).catch(function(){}); }
      else { backId = id; backUntil = lo.left.at + BACK_MS; }
    }
    return true;
  }
  function encodeWav(chunks, n, rate){
    var ratio = rate / 16000, out = Math.floor(n / ratio);
    if (out > 16000 * 110) out = 16000 * 110;
    var flat = new Float32Array(n), off = 0;
    chunks.forEach(function(c){ flat.set(c, off); off += c.length; });
    var buf = new ArrayBuffer(44 + out * 2), v = new DataView(buf);
    function str(o, s){ for (var i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); }
    str(0, 'RIFF'); v.setUint32(4, 36 + out * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, out * 2, true);
    for (var i = 0; i < out; i++) {
      var a = Math.floor(i * ratio), b = Math.min(n, Math.floor((i + 1) * ratio)), s = 0;
      for (var j = a; j < b; j++) s += flat[j];
      var x = b > a ? s / (b - a) : 0;
      x = Math.max(-1, Math.min(1, x));
      v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
    }
    var bytes = new Uint8Array(buf), bin = '';
    for (var k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(k, k + 0x8000));
    return btoa(bin);
  }

  // ── speaking back (user 12-18): only to what was said, not typed: a
  // short 「好」 when it starts, the question it asks, and how it went. ──
  var spoken = {};        // request ids sent by voice
  var filling = {};       // request ids heard for the input (Esc)
  var sayUntil = 0;       // the shell's own voice (no speechSynthesis): about when it stops
  function plain(t){
    t = String(t || '').replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60/g, ' ').replace(/[#*\x60>|_~\[\]]+/g, ' ').replace(/\s+/g, ' ').trim();
    var m = t.match(/^[^。！？!?\n]{1,80}[。！？!?]?/);
    return m ? m[0] : t.slice(0, 80);
  }
  function zhVoice(){
    var vs = (window.speechSynthesis && speechSynthesis.getVoices()) || [];
    for (var i = 0; i < vs.length; i++) if (/^zh[-_]CN/i.test(vs[i].lang)) return vs[i];
    for (var j = 0; j < vs.length; j++) if (/^zh/i.test(vs[j].lang)) return vs[j];
    return null;
  }
  // Named speak: the page already has an element called say.
  // Off for now (user 12-18: not yet): nothing is said out loud.
  var SPEAK = false;
  function speak(t){
    if (!SPEAK) return;
    try { speakNow(t); } catch (x) {} // speaking never keeps the box from showing how it goes
  }
  function speakNow(t){
    t = plain(t);
    if (!t) return;
    var s = window.speechSynthesis;
    if (!s || typeof SpeechSynthesisUtterance === 'undefined') {
      sayUntil = Date.now() + 400 + 230 * t.length;
      post('/quick/say', {text: t}).catch(function(){});
      return;
    }
    try {
      s.cancel();
      var u = new SpeechSynthesisUtterance(t);
      u.lang = 'zh-CN'; u.rate = 1.1;
      var v = zhVoice(); if (v) u.voice = v;
      s.speak(u);
    } catch (x) {}
  }
  function hush(){
    try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch (x) {}
    if (sayUntil > Date.now()) { sayUntil = 0; post('/quick/say', {text: ''}).catch(function(){}); }
  }
  var spokeAt = 0;
  function talking(){
    var on = (window.speechSynthesis && speechSynthesis.speaking) || Date.now() < sayUntil;
    if (on) spokeAt = Date.now();
    return on || Date.now() - spokeAt < 300;
  }

  // ── sending ──
  // listening: a sentence handed over while hands-free listening goes on: the box keeps listening (and showing
  // what is said), not busy with it.
  function submit(body, listening){
    var id = body.id || newId();
    mine[id] = true; deskShut(); guideShut();
    if (body.audio && !body.fill) spoken[id] = true;
    body.id = id;
    if (!body.fill) body.ask = body.audio ? micAsk : (typeAsk || '');
    if (!body.audio) typeAsk = null;
    setBubble('');
    if (!listening && !(body.talk && keepWords())) setNote('busy', body.audio ? '在识别…' : '交给 Qiao…');
    var typed = body.text || '';
    if (typed) text.value = '';
    text.blur(); // hidden while busy; not holding the keyboard lets the box close by itself once Qiao has it
    function giveBack(msg){
      delete talkPend[id];
      if (listening && talk) { setBubble(msg, true); return; }
      setNote('', '');
      if (typed && !text.value) { text.value = typed; imeReset('typed'); fit(); }
      setBubble(msg, true);
    }
    post('/quick/submit', body).then(function(r){
      if (r.ok) return;
      return r.text().then(function(t){ giveBack((t || '').trim() || '没发出去'); });
    }).catch(function(){ giveBack('没发出去'); });
  }
  function sendText(){
    var v = text.value.trim();
    if (!v || rec.state !== 'idle' || busy) return;
    // Words said into the input (below): the request they were heard for so far.
    var pid = ime.pid, said = ime.mode === 'voice';
    if (pid) spoken[pid] = true;
    submit(pid ? (said ? {text: v, id: pid, said: true} : {text: v, id: pid}) : {text: v});
    imeReset('');
  }

  // ── words said into the input (user 12-21): the system's or an input
  // method's own voice typing, with the box woken and the input holding the
  // keyboard. Typing has keys behind its changes (a key since the last change;
  // a composition begun or gone on with keys is typed to its end, the words it
  // puts in included, even when they are picked with the mouse); voice typing
  // puts pieces in, or in place of what was there, one on the heels of the
  // other with no key behind them, or keeps a composition going with none.
  // Such words go the way of Qiao's own listening: the whole input as what was
  // heard so far (the plugin takes a changed start as a change of mind), then,
  // once it stands still, as the whole sentence. Anything unsure is typing,
  // sent at Enter: one piece with nothing after it (a phrase picked from a
  // panel, a paste, a whole sentence put in at once) too. A key or a click in
  // the input once said hands it to typing.
  // mode: '' nothing but key-less pieces too small to tell (an empty input
  // too), 'maybe' one key-less piece, waiting IME_MORE_MS for the next,
  // 'voice' said, 'typed' typed (or put in by the box itself), until the input
  // is empty again. pid: the request the words go as (kept when typing takes
  // over, so Enter ends the same one).
  var IME_EVERY = 300, IME_PAUSE_MS = PARTIAL_EVERY, IME_DONE_MS = 1200, IME_PIECE = 2, IME_MORE_MS = 300, IME_COMP_END_MS = 100, IME_KEYED_MS = 1000;
  var IME_TYPES = {insertText:1, insertReplacementText:1, insertCompositionText:1, insertFromComposition:1, deleteCompositionText:1, deleteByComposition:1};
  var COMP_TYPES = {insertCompositionText:1, insertFromComposition:1, deleteCompositionText:1, deleteByComposition:1};
  // Keys that type nothing: Ctrl / Command with another key, and Ctrl, Command, Option, Fn alone.
  var BARE_KEYS = {Control:1, Meta:1, OS:1, Alt:1, Fn:1, FnLock:1};
  // inAt: when words last went in with no key behind them (0 none since the input was last emptied, sent or thrown away).
  var ime = {mode:'', pid:'', sent:'', sentAt:0, inAt:0, partialSent:false, composing:false, compKeyed:false, compEndAt:0, keyed:0, before:'', retried:false, sendTimer:0, pauseTimer:0, doneTimer:0, moreTimer:0};
  function chars(s){
    s = String(s || '');
    if (typeof Intl !== 'undefined' && Intl.Segmenter) { var n = 0, it = new Intl.Segmenter().segment(s)[Symbol.iterator](); while (!it.next().done) n++; return n; }
    return Array.from(s).length;
  }
  function imeQuiet(){
    if (ime.sendTimer) { clearTimeout(ime.sendTimer); ime.sendTimer = 0; }
    if (ime.pauseTimer) { clearTimeout(ime.pauseTimer); ime.pauseTimer = 0; }
    if (ime.doneTimer) { clearTimeout(ime.doneTimer); ime.doneTimer = 0; }
    if (ime.moreTimer) { clearTimeout(ime.moreTimer); ime.moreTimer = 0; }
  }
  // Over (sent, emptied, thrown away): mode for what is left in the input.
  function imeReset(mode){
    imeQuiet();
    ime.mode = mode; ime.pid = ''; ime.sent = ''; ime.partialSent = false; ime.keyed = 0; ime.inAt = 0;
    ime.before = text.value;
  }
  // Words are being said into the input now (or were a moment ago, more may
  // follow): the box must not close under them when it loses the keyboard.
  function imeWriting(){
    if (ime.mode === 'voice' || ime.mode === 'maybe') return true;
    if (ime.composing && !ime.compKeyed) return true;
    return !!ime.inAt && Date.now() - ime.inAt < IME_DONE_MS;
  }
  // A key or a click in the input: typing takes over (sent at Enter, as the same request).
  function imeTakeOver(){
    if (ime.mode !== 'voice' && ime.mode !== 'maybe') return;
    imeQuiet();
    ime.mode = 'typed';
  }
  // Thrown away (Esc, the input emptied, the box closed): a guess from what was already sent must not act any more.
  function imeDrop(mode){
    if (ime.partialSent && ime.pid) post('/quick/partial', {id: ime.pid, drop: true}).catch(function(){});
    imeReset(mode);
  }
  // ime.keyed: when a key was last pressed in the input since the last change (0 none); it counts for IME_KEYED_MS.
  function keyedLately(){ return !!ime.keyed && Date.now() - ime.keyed < IME_KEYED_MS; }
  function imeInput(e){
    var v = text.value, before = ime.before, type = (e && e.inputType) || '', now = Date.now();
    ime.before = v;
    var keyed = keyedLately();
    ime.keyed = 0;
    // Part of a composition (its last words may come just after its end): typed if its keys were.
    var inComp = ime.composing || !!COMP_TYPES[type] || (type === 'insertText' && now - ime.compEndAt < IME_COMP_END_MS);
    if (inComp && ime.compKeyed) keyed = true;
    if (!v.trim()) {
      if (inComp) return; // a composition clears what it shows before it puts its words in: not emptied
      if (ime.pid) imeDrop(''); else imeReset('');
      return;
    }
    if (keyed || !IME_TYPES[type] || (rec.state !== 'idle' && !rec.early)) { imeTakeOver(); ime.mode = 'typed'; ime.inAt = 0; return; }
    ime.inAt = now; // key-less, even after typing: the box stays a moment if it loses the keyboard (imeWriting)
    if (ime.mode === 'typed') return;
    if (ime.mode === '') {
      // A piece, not one character (a symbol picked from a panel comes alone).
      var piece = e && typeof e.data === 'string' && e.data ? chars(e.data) : chars(v) - chars(before);
      if (piece < IME_PIECE) return;
      ime.mode = 'maybe';
      ime.moreTimer = setTimeout(imeNoMore, IME_MORE_MS);
      return;
    }
    if (ime.mode === 'maybe') { // more on the heels of the first piece (or a key-less composition going on)
      if (ime.moreTimer) { clearTimeout(ime.moreTimer); ime.moreTimer = 0; }
      ime.mode = 'voice'; ime.pid = newId(); ime.sentAt = 0;
    }
    imeChanged();
  }
  // One piece with nothing on its heels: typing (a composition going on still may be speech; its end tells).
  function imeNoMore(){
    ime.moreTimer = 0;
    if (ime.mode === 'maybe' && !ime.composing) ime.mode = 'typed';
  }
  function imeChanged(){
    if (ime.pauseTimer) { clearTimeout(ime.pauseTimer); ime.pauseTimer = 0; }
    if (ime.doneTimer) { clearTimeout(ime.doneTimer); ime.doneTimer = 0; }
    ime.retried = false;
    if (!ime.sendTimer) ime.sendTimer = setTimeout(imeSend, Math.max(0, ime.sentAt + IME_EVERY - Date.now()));
    imeArm();
  }
  // Counted from the last change, not while a composition is going on.
  function imeArm(){
    if (ime.mode !== 'voice' || ime.composing) return;
    ime.pauseTimer = setTimeout(imePause, IME_PAUSE_MS);
    ime.doneTimer = setTimeout(imeDone, IME_DONE_MS);
  }
  function imePiece(v){
    ime.sent = v; ime.sentAt = Date.now(); ime.partialSent = true;
    post('/quick/partial', {id: ime.pid, text: v}).catch(function(){});
  }
  function imeSend(){
    ime.sendTimer = 0;
    var v = text.value.trim();
    if (ime.mode !== 'voice' || !v || v === ime.sent) return;
    imePiece(v);
  }
  // Still for as long as Qiao's own listening sends its pieces: the same words
  // again, which the plugin takes as a pause (it may start while still talking).
  function imePause(){
    ime.pauseTimer = 0;
    var v = text.value.trim();
    if (ime.mode !== 'voice' || ime.composing || ime.sendTimer || !v || v !== ime.sent) return;
    imePiece(v);
  }
  function imeDone(){
    ime.doneTimer = 0;
    if (ime.mode !== 'voice' || ime.composing) return;
    // Without the keyboard (it went elsewhere and did not come back): the
    // words wait in the input for the user (Enter), not sent by themselves.
    if (!document.hasFocus()) return;
    // Something else is being sent or heard: once more after as long again.
    if (rec.state !== 'idle' || busy) {
      if (!ime.retried) { ime.retried = true; ime.doneTimer = setTimeout(imeDone, IME_DONE_MS); }
      return;
    }
    sendText();
  }
  text.addEventListener('keydown', function(e){
    if (e.ctrlKey || e.metaKey || BARE_KEYS[e.key]) return;
    ime.keyed = Date.now(); // the next change is typed, even one that comes without a key of its own
    if (ime.composing) ime.compKeyed = true;
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) return; // sends what is there
    imeTakeOver();
  });
  text.addEventListener('mousedown', imeTakeOver); // clicked into the words (to move the caret, to change them)
  // A composition going on is not the end, however long it stands still.
  text.addEventListener('compositionstart', function(){
    ime.composing = true;
    ime.compKeyed = keyedLately();
    if (ime.pauseTimer) { clearTimeout(ime.pauseTimer); ime.pauseTimer = 0; }
    if (ime.doneTimer) { clearTimeout(ime.doneTimer); ime.doneTimer = 0; }
  });
  text.addEventListener('compositionend', function(){
    ime.composing = false;
    ime.compEndAt = Date.now();
    // Ended empty (the composition called off): an emptied input.
    if (!text.value.trim()) { ime.before = text.value; if (ime.pid) imeDrop(''); else imeReset(''); }
    else if (ime.mode === 'maybe' && !ime.moreTimer) ime.mode = 'typed'; // one piece, nothing after it
    else if (ime.mode === 'voice') imeChanged();
  });
  text.addEventListener('input', imeInput);
  // Woken, or back in the input: keys pressed before are not behind what comes now.
  text.addEventListener('focus', function(){ ime.keyed = 0; });

  // ── events ──
  var es = new EventSource(q('/quick/events'));
  // The page keeps its own microphone safe: the line to the shell broken (or back after a break: the shell
  // took the page as new and forgot the listening), or the page hidden, ends hands-free listening, the
  // sentence being said thrown away.
  var esOpened = false;
  es.onerror = function(){ if (talk) { hush(); talkStop(false); } };
  es.onopen = function(){ if (esOpened && talk) { hush(); talkStop(false); } esOpened = true; };
  document.addEventListener('visibilitychange', function(){ if (document.visibilityState === 'hidden' && talk) { hush(); talkStop(false); } });
  es.onmessage = function(m){
    var e; try { e = JSON.parse(m.data); } catch (x) { return; }
    // 设置 → 外观 「主题色」, sent with what may show the box.
    if (e.palette && document.documentElement.getAttribute('data-qu-palette') !== e.palette) document.documentElement.setAttribute('data-qu-palette', e.palette);
    switch (e.kind) {
      case 'open':
        ime.keyed = 0;
        // A lock on voice past its time (the timer late: the Mac slept through it): open again now.
        if (voiceOffUntil && !voiceOff()) voiceOnNow();
        unleave(); stopHideTimer(); noStopGo(); endResult(); running = !!e.running; placeholder(); showStop();
        // Opened to add to what is being worked on: the input, not the note.
        if (running && !busy && rec.state === 'idle') setNote('', '');
        fit();
        if (e.guide) guideShow(e.guide);
        setTimeout(function(){ text.focus(); }, 0);
        break;
      case 'shown': document.body.classList.toggle('top', !!e.top); enter(); break;
      case 'side': document.body.classList.toggle('top', !!e.top); break;
      // Something said before, to say again (the 「快捷输入」 page): in the input, the user sends it. Not over a recording.
      case 'fill':
        if (!e.text || rec.state !== 'idle' || talk) break;
        if (busy) break; // the last one is still being handed over
        setNote('', ''); setBubble(''); text.value = e.text; typedAt = Date.now(); stopHideTimer(); fit();
        break;
      case 'listen': micEarly(e.at); break;
      case 'unlisten': micNever(); break;
      case 'press': hush(); unleave(); endResult(); if (rec.early) { micSure(); break; } rec.pressAt = e.at || Date.now(); startMic(false); break;
      case 'hold': hush(); endResult(); startMic(true); showHoldTip(e.text); break;
      case 'release': finishMic(false, true); break;
      case 'tap': if (!bars.className || rec.early) discardMic(); text.focus(); break;
      case 'talk': startTalk(e.id); break;
      // Esc pressed in another app while a request runs (the shell watches it):
      // just after letting go it takes back what was said, as the box's own Esc;
      // otherwise the stop button's way.
      // Nothing to stop or take back (a result, a voice that cannot be heard): it closes the box, as the page's own Esc.
      case 'stop':
        shellEsc = Date.now();
        if (rec.state === 'idle' && takeBack()) hush();
        else if (!stopRunning() && !running && !busy && rec.state === 'idle' && Date.now() - pageEsc > ESC_SAME) leave('/quick/hide');
        break;
      case 'talk-end': talkStop(true); break;
      // Esc pressed in another app while listening hands-free: the page's own Esc.
      case 'talk-drop': if (talk) { hush(); talkStop(false); } break;
      // Another key came while a solo key was held: that press is not for the box.
      case 'void': if (rec.state !== 'idle') discardMic(); break;
      case 'hide':
        stopHideTimer(); noStopGo(); unleave(); endTalk(); lingerEnd(); talkPend = {}; heldEnd = null;
        if (rec.state !== 'idle') discardMic();
        if (ime.pid || ime.mode === 'voice' || ime.mode === 'maybe') imeDrop(text.value.trim() ? 'typed' : '');
        if (!busy) { setNote('', ''); setBubble(''); endResult(); }
        deskShut(); guideShut();
        break;
      case 'status': onStatus(e); break;
    }
  };
  // What the user is saying, in the note as they say it.
  // The words come a few at a time, half a second or more apart: shown one after another (LIVE_RUN_MS at most for what
  // came), so they run on instead of jumping. What was in sight and still stands stays; words changed in it change in
  // place. whole: all of it at once (the sentence is over). Anything else shown in the note ends it.
  var LIVE_RUN_MS = 360, LIVE_CHAR_MS = 60, liveTimer = 0, liveSeen = '';
  function liveShow(s){ liveSeen = s; note.textContent = '\u200e' + s + '\u200e'; fit(); }
  function liveNote(t, whole){
    t = String(t);
    var had = note.className === 'live' ? Array.from(liveSeen) : [], all = Array.from(t);
    setNote('listen', t);
    liveAt = Date.now();
    note.className = 'live';
    // A long one: its end stays in sight (rtl keeps the start cut off).
    var n = still || whole ? all.length : Math.min(all.length, had.length + 1);
    liveShow(all.slice(0, n).join(''));
    workLook();
    if (n >= all.length) return;
    var step = Math.min(LIVE_CHAR_MS, LIVE_RUN_MS / (all.length - n));
    liveTimer = setInterval(function(){
      n++;
      liveShow(all.slice(0, n).join(''));
      if (n >= all.length) { clearInterval(liveTimer); liveTimer = 0; }
    }, step);
  }
  function onStatus(e){
    if (rtStatus(e)) return;
    // The user said to stop listening and, in the same sentence, something to do: the microphone closes, that
    // sentence goes on as any other. An end kept from listening is shown only if it is this one's.
    if (e.phase === 'talk-end') {
      if (heldEnd && heldEnd.e.id !== e.id && heldEnd.e.id !== partOf[e.id]) heldEnd = null;
      if (talk) { if (e.text && !begun[e.id]) kept = {id: e.id, text: e.text}; talkStop(true); }
      return;
    }
    if (/^(started|steered|answered|done|failed|dropped|filled)$/.test(e.phase)) {
      begun[e.id] = true;
      if (kept && kept.id === e.id) kept = null;
    }
    // No way to hear what is said for now (the plugin found none): the box goes quiet, nothing said about it, and
    // the key and the mic button do nothing for VOICE_OFF_MS.
    if (e.phase === 'voice-on') { voiceOnNow(); return; }
    // Something was heard: there is a way to hear again.
    if (e.text && (e.phase === 'heard' || e.phase === 'partial' || e.phase === 'filled')) voiceOnNow();
    if (e.phase === 'failed' && e.voiceOff) {
      voiceOffNow(e.voiceOffMs, e.error);
      delete talkPend[e.id]; delete talkCuts[e.id];
      if (talk) endTalk();
      if (rec.state !== 'idle') discardMic();
      setBubble('');
      setNote('', running && !stopping ? workNote : '');
      voiceOffShow(); // words to show (today's voice used up): as a failure; none: quiet
      return;
    }
    // What was heard so far of the recording going on (user 12-18): shown
    // in the box while talking; the end of a long one stays in sight.
    // The voice model is still downloading: said while the key is still held, so the user can type instead
    // of finishing a sentence nobody can hear (user 12-21).
    if (e.phase === 'preparing') {
      if (e.text && rec.state !== 'idle' && e.id === rec.pid) setBubble(e.text, true);
      return;
    }
    // ...and when it is there, wherever the user is (the shell shows the box for it).
    if (e.phase === 'ready') {
      if (e.text) setBubble(e.text, false);
      if (rec.state === 'idle' && !running && !curAsk && !text.value.trim()) hideSoon(resTime(false, e.text), 'result');
      return;
    }
    if (e.phase === 'partial') {
      if (rec.state === 'on' && e.id === rec.pid && e.text) {
        rec.words = true;
        talkWords(e.text);
        liveNote(e.text);
      }
      return;
    }
    // The words heard of the hands-free sentence going on stopped changing: said, handed over, listening goes
    // on (a hold waits for the key).
    if (e.phase === 'over') {
      if (talk && rec.state === 'on' && e.id === rec.pid) talkCut();
      return;
    }
    // A sentence handed over while listening: taken up (or over) by the plugin.
    if (e.phase !== 'hearing' && e.phase !== 'heard' && e.phase !== 'preparing') delete talkPend[e.id];
    // The Agent asks the user (whichever page sent the request): shown above
    // the input until it is answered here or in Qiao.
    if (e.phase === 'ask') {
      var a = e.ask;
      if (a && a.id && a.questions && a.questions.length) {
        curAsk = {id: a.id, req: e.id, questions: a.questions, i: 0, answers: [], picked: []};
        if (isHers(curAsk)) herAsk = curAsk;
        stopHideTimer(); endResult(); deskShut();
        if (rec.state === 'idle' && (!busy || isHers(a))) setNote('', '');
        placeholder();
        renderAsk();
        if (spoken[e.id]) speak(a.questions[0].question);
      }
      return;
    }
    if (e.phase === 'ask-gone') {
      if (herAsk && herAsk.id === e.ask && curAsk !== herAsk) herAsk = null;
      if (curAsk && curAsk.id === e.ask) clearAsk();
      return;
    }
    if (e.phase === 'work' || e.phase === 'work-end') { onDesk(e); return; }
    // The turn is over but what it started in the background still runs (a game
    // played on, user 12-21): the stop button (and Esc) stay until it ends.
    if (e.phase === 'background') {
      running = true; runningId = e.id;
      placeholder(); showStop(); fit();
      return;
    }
    // What was paused for something else and may be gone on with (12-22): kept by the plugin, nothing shown — the
    // user says so (「继续刚才那个」), or does not.
    if (e.phase === 'resumable' || e.phase === 'resume-gone') return;
    // Paused after its card came out early (做完了 in the host's words): the card says 还没做完 instead, and no
    // later end fills it (the paused one does not report its end).
    if (e.phase === 'paused') {
      delete early[e.id]; delete went[e.id];
      if (pill.classList.contains('result') && resId === e.id) updateResult(e.id, 'stop', (e.text ? '「' + e.text + '」' : '') + '还没做完');
      else if (bubbleFor === e.id && bubble.className.indexOf('show') >= 0) { setBubble('「' + (e.text || '刚才那件') + '」还没做完'); bubbleFor = e.id; }
      return;
    }
    if (e.phase === 'background-end') {
      if (runningId === e.id) {
        running = false; runningId = ''; workNote = '';
        if (stopping) { clearTimeout(stopping); stopping = 0; }
        placeholder(); showStop(); fit();
      }
      return;
    }
    // A steer goes into the request being worked on: an end for that one covers it too.
    if (e.phase === 'steered' && runningId && runningId !== e.id) partOf[e.id] = partOf[runningId] || runningId;
    if (e.phase === 'started' || e.phase === 'steered') running = true;
    // Is this end for what the box shows as worked on (the request, or a steer put into it)?
    var ours = !!runningId && (runningId === e.id || partOf[runningId] === e.id);
    // early: the end in the host's words while the Agent still writes its last words: it is still worked on
    // (the stop button stays) until the next end for it. again: that next end; it ends the work only if it is
    // still what the box shows (another request may run by now).
    // Only the end of what is worked on ends it (or of whichever, with nothing known to be): another
    // request's (a sentence said while it runs) leaves the stop button and the question as they are.
    var wasNote = workNote;
    if ((e.phase === 'done' || e.phase === 'failed') && !e.early && (ours || (!runningId && !e.again))) {
      if (!isHers(curAsk)) clearAsk();
      running = false; runningId = ''; workNote = '';
      if (stopping) { clearTimeout(stopping); stopping = 0; }
    }
    if ((e.phase === 'done' || e.phase === 'failed') && e.early && (ours || !runningId) && !isHers(curAsk)) clearAsk();
    placeholder(); showStop();
    // Something came of a sentence: it was said to Qiao (one that was not is dropped without a word).
    if (talk && (/^(started|steered|answered|done|failed|filled)$/.test(e.phase) || e.phase === 'dropped' && e.text)) { talk.oursAt = Date.now(); talk.chatAt = 0; talk.chats = 0; }
    if (talk && e.phase === 'dropped' && e.chat) { talk.chats++; if (!talk.chatAt) talk.chatAt = Date.now(); }
    var stopTalk = false;
    // Listening hands-free, 「停」 (half of it or the whole) is said to what is worked on: that alone stops (user 12-22).
    var stopOnly = !!talk && e.phase === 'dropped' && (e.stopped === 'said' || e.stopped === 'half');
    // Started while it was still being said (「不用听了」 heard in part): what runs is that sentence itself, over with it.
    if (e.phase === 'dropped' && e.stopped === 'end' && running && ours) { running = false; runningId = ''; workNote = ''; showStop(); placeholder(); }
    if (e.phase === 'dropped' && e.stopped === 'end' && running) {
      stopTalk = true;
      if (talk) talkStop(true); else if (rec.state === 'idle') setNote('', stopping ? '' : workNote);
    }
    else if (e.phase === 'dropped' && e.stopped && !stopOnly) stopTalk = stopGoes(e.id);
    else if (stopGo && (e.phase === 'started' || e.phase === 'steered' || (e.phase === 'heard' && e.text && e.id !== stopGo.id))) noStopGo();
    // The line says so until the next words; also for a sentence still being said, not known here by its id yet.
    if (stopOnly && (e.stopped === 'half' || !talk.words)) liveNote('停下了', true);
    // 「停」 said in the recording going on (not sent yet, so not in mine): it is this page's too.
    if (!mine[e.id] && !(e.phase === 'dropped' && rec.state !== 'idle' && e.id === rec.pid)) {
      // Not this page's (it was reloaded since): the shell showed the box for
      // it anyway; let it go again.
      // Not while one of this page's is worked on: that one keeps the box.
      if ((e.phase === 'done' || e.phase === 'failed') && !e.again && !hideTimer && !running) hideSoon(300, 'result');
      return;
    }
    // The end came first in the host's words (early): the next one for it is the Agent's own, put into the same card.
    var later = false;
    if (e.phase === 'done' || e.phase === 'failed') {
      later = !!early[e.id] && !e.early;
      delete early[e.id];
      if (e.early) early[e.id] = true;
    }
    if (e.session) session = e.session;
    switch (e.phase) {
      case 'filled':
        // Esc while recording (or just after): the words in the input, for the user to change and send.
        delete filling[e.id];
        if (runningId === e.id) { running = false; runningId = ''; workNote = ''; showStop(); placeholder(); }
        setNote('', '');
        if (e.text) { text.value = (text.value ? text.value + ' ' : '') + e.text; typedAt = Date.now(); imeDrop('typed'); }
        fit();
        text.focus();
        return;
      case 'dropped':
        // A sentence cut from listening with no words in it (a cough): gone without a word; the box only stops
        // waiting for it if nothing else is.
        if (talkCuts[e.id] && !e.text) {
          delete talkCuts[e.id];
          if (rec.state === 'idle' && busy && !Object.keys(talkPend).length && !keepWords()) setNote('', running && !stopping ? workNote : '');
          // Listening over and this was the last on its way: the end kept from listening shows now.
          if (!talk) showHeld();
          return;
        }
        if (!talk) heldEnd = null; // 「算了」 at the end: what is shown is that
        // Said 「停」 while recording, or 「算了」 at the end: that recording is not sent.
        if (runningId === e.id) { running = false; runningId = ''; workNote = ''; showStop(); placeholder(); }
        // No whole sentence comes for it: the plugin is told, it may hold the sentence before for it.
        if (rec.state !== 'idle' && e.id === rec.pid && rec.partialSent) post('/quick/partial', {id: rec.pid, drop: true}).catch(function(){});
        // Hands-free, the sentence being said: only it goes, listening goes on with the next one.
        if (talk && rec.state === 'on' && e.id === rec.pid) talkNext([]);
        else if (rec.state !== 'idle' && e.id === rec.pid) { rec.partialSent = false; releaseMic(); rec.chunks = []; }
        // Listening ended by it: 停下了, unless the end of what it was about shows or a sentence is still on its way.
        if (stopTalk) { if (stopGo && !busy) setNote('', '停下了'); return; }
        // Listening hands-free: no 不做了 in the line, it keeps the user's own words (user 12-21).
        if (talk) return;
        resMs = resTime(false, e.text || '停下了');
        if (rec.state === 'idle') hideSoon(resMs, 'result');
        setNote(talk ? 'listen' : '', e.text || '停下了');
        if (spoken[e.id]) speak('好，停下了');
        return;
      case 'preparing':
      case 'hearing': if (!talk && !keepWords()) setNote('busy', e.text || '在识别…'); break;
      // Hands-free: a sentence handed over, heard as a whole; shown until the next one is being said.
      case 'heard':
        if (e.text) dropLine(e.id);
        if (!talk) { setNote('busy', e.text); break; }
        // Words in a sentence cut from listening: the user spoke, the idle time starts again.
        if (talkCuts[e.id] && e.text && String(e.text).replace(TALK_MARKS, '')) talk.idleAt = Date.now();
        if (rec.state === 'on' && !talk.words && e.text) liveNote(e.text);
        break;
      case 'started':
      case 'steered':
        dropLine(e.id);
        // The box stays up while it is worked on, with the stop button (user
        // 12-18); the keyboard goes back to the app the Agent works in.
        runningId = e.id; went[e.id] = true; noticeWas = null;
        heldEnd = null; // something new is worked on: an end kept from listening is not shown any more
        if (spoken[e.id] && e.phase === 'started') speak('好');
        // Just the user's own words, no 「在做了：」「补充了：」「接着刚才的：」 before them (user 12-21).
        // A steer without words keeps what was shown; nothing at all leaves the input with its placeholder.
        workNote = e.text || (e.phase === 'steered' ? workNote : '');
        if (rec.state === 'idle') setNote('', workNote); else { busy = false; workLook(); }
        stopHideTimer();
        // The keyboard stays with the box while Esc can still take it back.
        if (!text.value.trim()) setTimeout(function(){ if (running && runningId === e.id && !text.value.trim() && !filling[e.id]) post('/quick/letgo').catch(function(){}); }, Math.max(0, backUntil - Date.now()));
        break;
      case 'notice':
        // Something only the user can do while it is worked on (a system prompt to allow, user 12-21): shown in
        // place of the work line; an empty one (the user did it, the work goes on) brings that line back.
        if (e.text) { if (noticeWas === null) noticeWas = workNote; workNote = e.text; }
        else if (noticeWas !== null) { workNote = noticeWas; noticeWas = null; }
        else break;
        if (rec.state === 'idle') setNote('', workNote); else { busy = false; workLook(); }
        break;
      case 'answered':
        // Just the user's own words, no 「回答了：」 before them (user 12-21).
        if (rec.state === 'idle') setNote('', e.text || ''); else busy = false;
        break;
      case 'done':
      case 'failed':
        // Another request is worked on now (this one ran alongside it, or was let go with its last words): each
        // keeps its own — this end goes in the bubble above, the work line, the stop button and the box stay.
        if (running && runningId && !ours) { sideEnd(e); break; }
        noticeWas = null;
        var own = e.error !== '停下了';
        if (own && !e.again) endAt = Date.now();
        // The end of what the user just said to stop: the box says so as it goes (stopGoes), no card.
        if (!own && stopGo && !talk) {
          delete went[e.id]; stopAsked = '';
          if (!busy) setNote('', '停下了');
          break;
        }
        if (own) noStopGo();
        // Listening hands-free (user 12-21: no 「做完了」 over and over): the end is kept for when it is over.
        // Listening over meanwhile: this end is the latest; one kept from before it is not shown any more.
        if (talk) { holdEnd(e, later); if (e.phase === 'done') jobTick(wasNote); }
        else { showEnd(e, later, ours); heldEnd = null; }
        break;
    }
  }
  // ── what she does in her own chat (user 12-23): the one in front in the box, the others behind the task icon ──
  var desk = {front: null, jobs: []}, deskShows = '', deskCard = null, deskSeen = '';
  function front(){ return desk.front; }
  function face(src){ var i = el('img', 'face'); i.src = src; i.alt = ''; return i; }
  function deskAct(act, job){ var id = newId(); mine[id] = true; post('/quick/answer', {id: id, answer: {work: act, job: job || ''}}).catch(function(){}); }
  function deskLook(){
    var f = front(), show = !!f && !running, faces = $('faces'), n = desk.jobs.length + (f && running ? 1 : 0),
      key = JSON.stringify([show, f && f.faces, f && f.more, n]);
    if (key === deskSeen) return;
    deskSeen = key;
    faces.textContent = '';
    var shown = show ? f.faces.filter(Boolean) : [];
    shown.forEach(function(s){ faces.appendChild(face(s)); });
    if (show && f.more) faces.appendChild(el('span', '', '+' + f.more));
    faces.className = shown.length ? 'show' : '';
    facesRoom = shown.length ? 14 * shown.length + 12 + (f.more ? 18 : 0) : 0;
    $('behind').className = n ? 'show' : '';
    $('behind').title = n ? '后台 ' + n + ' 件' : '';
    $('behindn').textContent = n || '';
    fit();
  }
  // How the key is used, the first time the box opens (the shell says when, once): until 知道了, something is sent, or
  // the box goes. It stays while the key is tried.
  function guideShow(key){ $('guidekey').textContent = key; $('guide').className = 'glass show'; fit(); }
  function guideShut(){ if (!$('guide').classList.contains('show')) return; $('guide').className = 'glass'; fit(); }
  $('guideok').addEventListener('click', function(){ guideShut(); text.focus(); });
  function deskShut(){ if (!deskShows) return; deskShows = ''; deskCard = null; $('desk').className = 'glass'; $('desk').textContent = ''; fit(); }
  function deskOpen(j){
    if (j.rows && j.rows.length) { if (deskShows === 'one') deskShut(); else { deskShows = 'one'; deskDraw(); } }
    else if (j.session) post('/quick/open', {session: j.session});
  }
  function deskLine(name, src, busyNow, words, go, faces){
    var b = el('button', 'line'), st = el('span', 'state');
    if (src) b.appendChild(face(src)); else if (busyNow) { b.appendChild(el('span', 'spin')); busyNow = false; }
    b.appendChild(el('span', 'name', name));
    if (busyNow) st.appendChild(el('span', 'spin'));
    st.appendChild(el('span', '', words));
    (faces || []).filter(Boolean).forEach(function(s){ st.appendChild(face(s)); });
    b.appendChild(st);
    b.addEventListener('mousedown', function(e){ e.preventDefault(); });
    b.addEventListener('click', go);
    return b;
  }
  function deskDraw(){
    var box = $('desk'), f = front();
    var all = (f ? [f] : []).concat(desk.jobs);
    if (deskShows === 'one' && !(f && f.rows.length)) deskShows = 'all';
    if (deskShows === 'all' && !all.length) { deskShut(); return; }
    box.textContent = '';
    if (deskShows === 'one') {
      box.appendChild(el('div', 'title', f.title));
      f.rows.forEach(function(r){ box.appendChild(deskLine(r.name, r.face, r.busy, r.text, function(){ post('/quick/open', {session: r.session || f.session}); })); });
    } else if (deskShows === 'all') all.forEach(function(j){
      box.appendChild(deskLine(j.title, '', true, j.line.indexOf(j.title) === 0 ? j.line.slice(j.title.length).replace(/^[：，]/, '') || '在做' : j.line.indexOf('我') === 0 ? (/排着$/.test(j.line) ? '排着' : '在做') : j.line, function(){
        if (j === front()) deskOpen(j); else { deskShows = 'one'; deskAct('front', j.id); }
      }, j.faces));
    });
    else if (deskShows === 'card') {
      var c = deskCard, row = el('div', 'end'), mark = el('i', c.stop ? 'stop' : c.ok ? '' : 'bad'), acts = el('div', 'acts');
      mark.innerHTML = c.stop ? ICON_STOP : c.ok ? ICON_OK : ICON_BAD;
      row.appendChild(mark); row.appendChild(el('div', 'said', c.text)); box.appendChild(row);
      [['open', '打开'], ['undo', '撤回改动']].forEach(function(a){
        if (!c[a[0]]) return;
        var b = el('button', 'qu-btn', a[1]);
        b.setAttribute('data-variant', 'secondary');
        b.addEventListener('mousedown', function(e){ e.preventDefault(); });
        b.addEventListener('click', function(){ deskShut(); deskAct(a[0], c.job); if (a[0] === 'open') leave('/quick/hide'); });
        acts.appendChild(b);
      });
      if (acts.firstChild) box.appendChild(acts);
    }
    box.className = 'glass show';
    fit();
  }
  function onDesk(e){
    var w = e.work || {}, ours = !!mine[e.id];
    desk = {front: w.front || null, jobs: w.jobs || []};
    // What was said is taken up there: the box waits for it no more.
    if (ours) {
      delete talkPend[e.id]; delete talkCuts[e.id];
      if (talk) talk.oursAt = Date.now();
      if (busy && rec.state === 'idle') setNote('', running && !stopping ? workNote : '');
    }
    if (w.card) {
      deskShows = 'card'; deskCard = w.card;
      if (e.id && spoken[e.id]) speak(w.card.text);
    } else if (w.list) deskShows = front() && front().rows.length ? 'one' : 'all';
    if (deskShows) deskDraw();
    showStop(); placeholder(); fit();
    // It goes by itself once read, a while longer with something to press; work in the box keeps it.
    // Only a box that came up by itself (hide?auto=1); from one the user opened just the card goes.
    if (w.card && !talk && !running) hideSoon(resTime(!w.card.ok, w.card.text) + (w.card.undo ? 6000 : 0), 'result');
    if (w.card) { var c = w.card; setTimeout(function(){ if (deskCard === c) deskShut(); }, resTime(!c.ok, c.text) + (c.undo ? 6000 : 0)); }
    else if (ours && front()) stopHideTimer();
  }
  $('behind').addEventListener('mousedown', function(e){ e.preventDefault(); });
  $('behind').addEventListener('click', function(){ if (deskShows === 'all') deskShut(); else { deskShows = 'all'; stopHideTimer(); deskDraw(); } });
  // How a request ended, in the card or the bubble (after an early end: the same card takes it).
  function showEnd(e, later, ours){
    // Her question is up: this end takes its place for as long as it is read.
    if (isHers(curAsk)) setTimeout(function(){ if (isHers(curAsk) && bubbleFor === e.id) setBubble(''); }, resTime(e.phase === 'failed', e.reply || e.error || e.title || ''));
    switch (e.phase) {
      case 'done':
        // A question asked (e.answer): the answer itself, no tick before it (user 12-21).
        var okTone = e.answer && e.reply ? '' : 'ok', okBody = e.reply || e.title || '做完了';
        if (later && updateResult(e.id, okTone, okBody)) { delete went[e.id]; break; }
        // The card went meanwhile: nothing to fill if the box moved on (closed, something else since); if it was
        // still about this request (stopped after the early card, 「在停下…」), it shows the end as usual.
        if (e.again && !ours) { delete went[e.id]; break; }
        if (spoken[e.id] && !later) speak(e.reply || e.title || '做完了');
        if (went[e.id] && canGrow()) { resMs = resTime(false, okBody); showResult(okTone, okBody, e.id); }
        else {
          if (bars.className !== 'on') setNote('', '');
          resMs = resTime(false, okBody);
          setBubble(okBody, false);
          bubbleFor = e.id;
          bubbleGoes(went[e.id]);
        }
        if (!e.early) delete went[e.id];
        hideSoon(resMs, 'result');
        break;
      case 'failed':
        // Stopped by the user (the box's stop, a stop in Qiao, after a steer too): what the user asked for, not an error.
        // The plugin says 停下了 only for a stop the user made.
        var stopped = e.error === '停下了';
        var failBody = (e.error || '没做成') + (e.reply ? '\n' + e.reply : ''), endTone = stopped ? 'stop' : 'bad';
        // After an early end (the Agent went on, and this is how it really ended): the same card takes it.
        if (later && updateResult(e.id, endTone, failBody)) {
          delete went[e.id]; stopAsked = ''; break;
        }
        if (spoken[e.id]) speak(stopped ? '停下了' : '没做成。' + (e.error || ''));
        if (went[e.id] && canGrow()) {
          resMs = resTime(!stopped, failBody);
          showResult(endTone, failBody, e.id);
        } else {
          if (bars.className !== 'on') setNote('', '');
          resMs = resTime(!stopped, failBody);
          setBubble(failBody, !stopped);
          bubbleFor = e.id;
          bubbleGoes(went[e.id]);
        }
        delete went[e.id];
        stopAsked = '';
        hideSoon(resMs, 'result');
        break;
    }
  }
  // While listening hands-free the box stays 「在听…」 with the user's own words (user 12-21): an end that went
  // well (做完了, the Agent's last words) or a stop the user made (停下了) shows nothing; a real failure only a
  // short line above, the listening going on. The latest end is kept; once listening is over with nothing else on
  // the way (showHeld), a failure, an answer or a question shows as ever, and one that showed nothing (做完了,
  // 停下了) still shows nothing: the box just goes (user 12-22: closing it brought up the last 做完了). The question the Agent asks still shows (ask, not an end).
  // Words of the Agent's still shown while listening, above: a question to the user (its last line ends in
  // ？ or ?), in a line; or the answer to a question the user asked (e.answer: 「明天什么日子」, the weather),
  // its first ANSWER_LINES lines (a click on it opens the session for the rest). The closing words after
  // something done (「好了」「音量调到一半了」) are left out (user 12-21). What is shown goes after the time it
  // takes to read (resTime), and as soon as the next sentence is handed over (dropLine).
  var heldEnd = null;     // {e, later, went, quiet}
  var QUIET_LEFT = 400;
  var LINE_MAX = 120, ANSWER_LINES = 4, lineTimer = 0;
  function lineOf(s, last){
    var lines = String(s || '').split('\n').map(function(l){ return l.trim(); }).filter(Boolean);
    var l = (last ? lines[lines.length - 1] : lines[0]) || '';
    return l.length > LINE_MAX ? l.slice(0, LINE_MAX - 1) + '…' : l;
  }
  function answerOf(s){
    var lines = String(s || '').split('\n').map(function(l){ return l.trim(); }).filter(Boolean);
    var shown = lines.slice(0, ANSWER_LINES).map(function(l){ return l.length > LINE_MAX ? l.slice(0, LINE_MAX - 1) + '…' : l; });
    if (lines.length > ANSWER_LINES) shown[shown.length - 1] += ' …';
    return shown.join('\n');
  }
  // The line shown while listening goes after ms (not while the mouse is on it, or a question is in sight).
  function lineGoes(id, ms){
    if (lineTimer) clearTimeout(lineTimer);
    lineTimer = setTimeout(function again(){
      lineTimer = 0;
      if (bubbleFor !== id || curAsk) return;
      if (bubble.matches(':hover')) { lineTimer = setTimeout(again, RES_LEFT); return; }
      setBubble('');
    }, ms);
  }
  // Another sentence handed over (heard, worked on): the line shown for an earlier one goes.
  function dropLine(id){
    if (!bubbleFor || bubbleFor === id || curAsk) return;
    if (lineTimer) { clearTimeout(lineTimer); lineTimer = 0; }
    setBubble('');
  }
  function holdEnd(e, later){
    heldEnd = {e: e, later: later, went: !!went[e.id]};
    if (!e.early) delete went[e.id];
    if (e.phase === 'done') {
      var reply = String(e.reply || '').trim(), asks = /[？?]$/.test(reply.replace(/[」』”’"'）)\]】*_~\s]+$/, ''));
      if (!reply || (!e.answer && !asks)) { heldEnd.quiet = true; return; }
      setBubble(e.answer ? answerOf(reply) : lineOf(reply, true), false);
    } else {
      stopAsked = '';
      if (e.error === '停下了') { heldEnd.quiet = true; return; }
      // A real failure: the short line, with the first sentence of what the Agent said (what to do about it).
      var first = e.reply ? plain(e.reply) : '';
      setBubble((e.error || '没做成') + (first ? '\n' + first : ''), true);
    }
    bubbleFor = e.id;
    bubbleGoes(heldEnd.went);
    // A question to the user stays until the next sentence; an answer or a failure goes once read.
    if (e.phase !== 'done' || e.answer) lineGoes(e.id, resTime(e.phase !== 'done', say.textContent));
  }
  // Listening over: the last end kept shows as it would have (unless something came after it). Kept while
  // a sentence is still on its way (busy: its end, or its start, decides).
  function showHeld(){
    var h = heldEnd;
    if (!h || talk || rec.state !== 'idle' || busy) return;
    heldEnd = null;
    if (running) return;
    if (h.quiet) { setNote('', ''); hideSoon(QUIET_LEFT, 'result'); return; }
    if (h.went) went[h.e.id] = true;
    showEnd(h.e, h.later, true);
  }

  // ── input ──
  text.addEventListener('input', function(){ typeAsk = !text.value ? null : typeAsk === null ? (curAsk ? curAsk.id : '') : typeAsk; typedAt = Date.now(); stopHideTimer(); fit(); });
  text.addEventListener('focus', function(){ pill.className += ' focus'; });
  text.addEventListener('blur', function(){ pill.className = pill.className.replace(/\bfocus\b/g, '').trim(); });
  text.addEventListener('keydown', function(e){
    if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); sendText(); }
    else if ((e.key === ' ' || e.key === ' ') && e.altKey) e.preventDefault(); // the shortcut's own key, repeating while held
  });
  var stopAsked = '';
  stopBtn.addEventListener('mousedown', function(e){ e.preventDefault(); });
  // The stop button, and Esc while it is worked on (user 12-21). Words typed
  // and not sent stay in the input, in sight (the note would hide them).
  function stopRunning(){
    if (!running || stopping) return false;
    var id = runningId || newId();
    stopAsked = id;
    post('/quick/stop', {id: id}).catch(function(){});
    // Still listening (hands-free): 「在听」 and its bars stay.
    if (!text.value.trim() && rec.state === 'idle') setNote('', '在停下…');
    // No end heard back: the button comes back.
    stopping = setTimeout(function(){
      stopping = 0;
      if (running) { if (rec.state === 'idle' && !text.value.trim()) setNote('', workNote); showStop(); fit(); }
    }, 8000);
    showStop(); fit();
    return true;
  }
  stopBtn.addEventListener('click', function(){ if (running) stopRunning(); else if (front()) deskAct('stop'); });
  // A click on the words of what is worked on opens that session in Qiao (user 12-18).
  jobText.addEventListener('click', function(){
    if (running && session) post('/quick/open', {session: session});
    else if (!running && front()) deskOpen(front());
  });
  bubble.addEventListener('click', function(e){
    if (!bubble.classList.contains('go') || e.target.closest('button')) return;
    if (String(window.getSelection() || '')) return;
    if (session) post('/quick/open', {session: session});
  });
  // The result card: a click opens the session (not when text was selected).
  pill.addEventListener('click', function(e){
    // Pressed on ×: closing, whatever the click lands on (the card can shift under the pointer as the box takes focus, user 12-18).
    if (!pill.classList.contains('result') || e.target.closest('#close') || e.target.closest('#stop') || leaving || Date.now() - closeAt < 1000) return;
    if (String(window.getSelection() || '')) return;
    if (session) post('/quick/open', {session: session});
  });
  // The mic button listens hands-free, as a double tap of the key (user 12-21); again, it stops (the sentence
  // being said is sent). A recording of the key going on (a hold): sent, as ever.
  mic.addEventListener('click', function(){
    micNever(); // the solo key is down too: a click with it is no hold
    if (talk) talkStop(true);
    else if (rec.state === 'idle') { startTalk(''); claimTalk(); }
    else finishMic();
  });
  // Pressed on the box and moved: the shell moves the window with the mouse until the button goes up (user 12-31). Not from a
  // button, words that can be selected, or an input with words in it.
  var grab = null, DRAG_FROM = 4;
  function grabs(t){
    if (!t || !t.closest || t.closest('button,a,label,textarea,select,.rsay,.said')) return false;
    if (t.closest('#say') || t.closest('#ask')) return false;
    if (t.closest('input')) return t === text && !text.value;
    return !!t.closest('.glass');
  }
  function ungrab(){ if (grab && grab.on) document.body.classList.remove('dragging'); grab = null; }
  document.addEventListener('mousedown', function(e){ ungrab(); dragged = false; if (e.button === 0 && grabs(e.target)) grab = {x: e.screenX, y: e.screenY, on: false}; }, true);
  document.addEventListener('mousemove', function(e){
    if (!grab) return;
    if (!(e.buttons & 1)) { ungrab(); return; }
    if (grab.on || Math.abs(e.screenX - grab.x) + Math.abs(e.screenY - grab.y) < DRAG_FROM) return;
    grab.on = dragged = true;
    document.body.classList.add('dragging');
    post('/quick/drag').catch(function(){});
  }, true);
  document.addEventListener('mouseup', ungrab, true);
  // The click a drag ends with opens nothing.
  var dragged = false;
  document.addEventListener('click', function(e){ if (dragged) { dragged = false; e.preventDefault(); e.stopPropagation(); } }, true);
  var closeAt = 0;
  $('close').addEventListener('mousedown', function(e){ e.preventDefault(); e.stopPropagation(); closeAt = Date.now(); leave('/quick/hide'); });
  $('close').addEventListener('click', function(){ leave('/quick/hide'); });
  fix.addEventListener('click', function(){ setBubble(''); post('/quick/mic'); });
  // The end of a request that is not the one worked on now (it ran alongside, or was let go with its last
  // words): in the bubble above, its own; the work line, the stop button and the box stay for the one worked on.
  // A later end for it replaces that line only while the bubble still shows it.
  function sideEnd(e){
    var text = e.phase === 'done' ? (e.reply || e.title || '做完了') : (e.error || '没做成') + (e.reply ? '\n' + e.reply : '');
    if (!e.early) delete went[e.id];
    if (e.again && bubbleFor !== e.id) return;
    if (curAsk) return; // a question in sight stays
    setBubble(text, e.phase === 'failed' && e.error !== '停下了');
    bubbleFor = e.id;
  }
  wrap.addEventListener('mouseenter', function(){ if (hideTimer) hideLeft = hideEnds - Date.now(); stopHideTimer(); });
  wrap.addEventListener('mouseleave', function(){
    if (pill.classList.contains('result')) {
      if (resOpen) return;
      hideSoon(Math.max(RES_LEFT, hideLeft), 'result'); // what was left of it
    } else if (bubble.className.indexOf('show') >= 0) hideSoon(resMs, 'result');
  });
  // Escape wherever the focus is (unhandled, it reaches the panel, which
  // closes itself behind the shell's back), in this order: hands-free, the
  // recording is thrown away; while recording,
  // what was said goes into the input; just after letting go, it is taken
  // back; while a request is worked on, it stops it like the stop button
  // (user 12-21: the box stays and shows 「停下了」); otherwise (already
  // stopping, or nothing running) it closes the box.
  // One press can come both ways, from the shell's watch and as a key here: it counts once.
  var shellEsc = 0, pageEsc = 0, ESC_SAME = 300;
  document.addEventListener('keydown', function(e){
    if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (Date.now() - shellEsc < ESC_SAME) return;
      pageEsc = Date.now();
      // Hands-free: thrown away, not sent (the box stays for typing).
      // The input first: an end kept from listening then goes in the bubble, not in a card over the input.
      if (talk) { hush(); text.focus(); talkStop(false); return; }
      if (rec.state !== 'idle' && bars.className) { hush(); fillMic(); return; }
      // Words being said into the input: not sent; they stay there to change and send (Qiao's own listening's way).
      if (ime.mode === 'voice' || ime.mode === 'maybe') { hush(); imeDrop('typed'); return; }
      if (rec.state === 'idle' && (rtBack() || takeBack())) { hush(); return; }
      if (stopRunning()) { hush(); return; }
      leave('/quick/hide');
    }
  }, true);
  window.addEventListener('blur', function(){
    // Clicked away from the box: close it, unless it is listening, busy or
    // something it sent is being worked on (then it keeps showing how it
    // goes; an empty input gives the place back to that).
    if (running) {
      if (rec.state === 'idle' && !busy && !text.value.trim()) {
        if (workNote && !stopping) setNote('', workNote);
        // Clicked away with nothing typed: the box only shows how it goes now, and closes by itself at the end.
        post('/quick/letgo').catch(function(){});
      }
      return;
    }
    micNever(); // the keyboard goes while the solo key is down (⌥ and a click): no hold
    if (rec.state !== 'idle' || busy) return;
    // Words being said into the input (an input method's voice typing, user
    // 12-21): the keyboard may have gone to something that came to the
    // front, not to the user. The shell tells (a click or ⌘Tab just now):
    // left by the user, it closes as ever; otherwise it stays, the words in
    // it kept, and the shell takes the keyboard back (they go by themselves
    // once still; without the keyboard they wait for Enter). No answer: closes.
    if (imeWriting()) {
      post('/quick/away').then(function(r){ return r.ok ? r.json() : {clicked: true}; }).then(function(v){
        if (v && v.clicked && rec.state === 'idle' && !busy && !document.hasFocus()) leave('/quick/hide');
      }).catch(function(){ if (rec.state === 'idle' && !busy && !document.hasFocus()) leave('/quick/hide'); });
      return;
    }
    leave('/quick/hide');
  });
  fit();
})();
</script></body></html>`
