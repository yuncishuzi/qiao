package app

// brandJS paints Qiao's mark and wordmark into Harness's brand spots.
// qiao.patch.yml disables the official brand plugin. dsh-qiao-brand fills the
// mark slots (sidebar.brand.mark, conversation.hero.brand.mark) with empty
// entries so Harness never draws its whale fallback, and dsh-qiao-bot fills
// sidebar.brand.name; this stylesheet draws the mark and wordmark on those
// spots' ::before and still hides anything inside them. Selectors match the
// CSS-module class suffixes, which survive the per-build hash prefix.
//
// Harness's own boot card (shown before any plugin loads, so dsh-qiao-brand
// cannot reach it) gets the QIAO wordmark the same way.
//
// The expanded sidebar shows only the wordmark; the mark appears on the
// collapsed rail and the new-conversation hero. dsh-qiao-bot puts its
// Agent | Bot switch in the wordmark's slot, marked data-qiao-brand; dsh wraps
// slot entries in a div, so a child that is or holds the switch stays visible
// next to the painted wordmark. Both images are masks painted
// in currentColor, so they follow the theme.
// The mark is the box of build/appicon.svg with the Q cut out; the wordmark is
// "Qiao" in Exo 2 SemiBold, converted to outlines (see third_party/).
var brandJS = `(function(){
  if (window.__qiaoBrand) return;
  window.__qiaoBrand = true;
  function url(svg){ return "url(\"data:image/svg+xml," + encodeURIComponent(svg) + "\")"; }
  function paint(svg){
    var u = url(svg);
    return "content:'';display:inline-block;background-color:currentColor;" +
      "-webkit-mask:" + u + " center/contain no-repeat;mask:" + u + " center/contain no-repeat;";
  }
  var mark = paint('<svg xmlns="http://www.w3.org/2000/svg" viewBox="2 3 20 20"><path fill-rule="evenodd" d="M21 13C21 14.5603 20.9772 16.6595 20.9304 17.681C20.8837 18.7025 20.8146 18.7233 20.7194 19.1288C20.6243 19.5344 20.5069 19.83 20.3595 20.1144C20.2121 20.3987 20.0425 20.6274 19.835 20.835C19.6274 21.0425 19.3987 21.2121 19.1144 21.3595C18.83 21.5069 18.5344 21.6243 18.1288 21.7194C17.7233 21.8146 17.7025 21.8837 16.681 21.9304C15.6595 21.9772 13.5603 22 12 22C10.4397 22 8.3405 21.9772 7.319 21.9304C6.2975 21.8837 6.2767 21.8146 5.8712 21.7194C5.4656 21.6243 5.17 21.5069 4.8856 21.3595C4.6013 21.2121 4.3726 21.0425 4.165 20.835C3.9575 20.6274 3.7879 20.3987 3.6405 20.1144C3.4931 19.83 3.3757 19.5344 3.2806 19.1288C3.1854 18.7233 3.1163 18.7025 3.0696 17.681C3.0228 16.6595 3 14.5603 3 13C3 11.4397 3.0228 9.3405 3.0696 8.319C3.1163 7.2975 3.1854 7.2767 3.2806 6.8712C3.3757 6.4656 3.4931 6.17 3.6405 5.8856C3.7879 5.6013 3.9575 5.3726 4.165 5.165C4.3726 4.9575 4.6013 4.7879 4.8856 4.6405C5.17 4.4931 5.4656 4.3757 5.8712 4.2806C6.2767 4.1854 6.2975 4.1163 7.319 4.0696C8.3405 4.0228 10.4397 4 12 4C13.5603 4 15.6595 4.0228 16.681 4.0696C17.7025 4.1163 17.7233 4.1854 18.1288 4.2806C18.5344 4.3757 18.83 4.4931 19.1144 4.6405C19.3987 4.7879 19.6274 4.9575 19.835 5.165C20.0425 5.3726 20.2121 5.6013 20.3595 5.8856C20.5069 6.17 20.6243 6.4656 20.7194 6.8712C20.8146 7.2767 20.8837 7.2975 20.9304 8.319C20.9772 9.3405 21 11.4397 21 13ZM 12.000 6.701 Q 13.076 6.701 13.825 6.939 Q 14.574 7.178 15.030 7.736 Q 15.487 8.295 15.698 9.234 Q 15.909 10.174 15.909 11.577 Q 15.909 12.966 15.698 13.913 Q 15.487 14.860 15.030 15.418 Q 14.574 15.976 13.825 16.215 Q 13.076 16.453 12.000 16.453 Q 10.924 16.453 10.175 16.215 Q 9.426 15.976 8.969 15.418 Q 8.513 14.860 8.302 13.913 Q 8.091 12.966 8.091 11.577 Q 8.091 10.174 8.302 9.234 Q 8.513 8.295 8.969 7.736 Q 9.426 7.178 10.175 6.939 Q 10.924 6.701 12.000 6.701 ZM 11.373 16.794 Q 12.245 17.148 13.192 17.372 Q 14.138 17.597 15.241 17.761 L 14.751 19.300 Q 13.593 19.041 12.647 18.612 Q 11.700 18.183 10.951 17.720 L 11.373 16.794 ZM 12.000 8.090 Q 11.196 8.090 10.733 8.410 Q 10.270 8.731 10.079 9.486 Q 9.889 10.242 9.889 11.577 Q 9.889 12.912 10.079 13.668 Q 10.270 14.424 10.733 14.744 Q 11.196 15.064 12.000 15.064 Q 12.803 15.064 13.260 14.744 Q 13.716 14.424 13.913 13.668 Q 14.111 12.912 14.111 11.577 Q 14.111 10.242 13.913 9.486 Q 13.716 8.731 13.260 8.410 Q 12.803 8.090 12.000 8.090 Z"/></svg>');
  var word = paint('<svg xmlns="http://www.w3.org/2000/svg" viewBox="43 -740 2006 980"><path d="M340 -703Q419 -703 474 -685.5Q529 -668 562.5 -627Q596 -586 611.5 -517Q627 -448 627 -345Q627 -243 611.5 -173.5Q596 -104 562.5 -63Q529 -22 474 -4.5Q419 13 340 13Q261 13 206 -4.5Q151 -22 117.5 -63Q84 -104 68.5 -173.5Q53 -243 53 -345Q53 -448 68.5 -517Q84 -586 117.5 -627Q151 -668 206 -685.5Q261 -703 340 -703ZM294 38Q358 64 427.5 80.5Q497 97 578 109L542 222Q457 203 387.5 171.5Q318 140 263 106L294 38ZM340 -601Q281 -601 247 -577.5Q213 -554 199 -498.5Q185 -443 185 -345Q185 -247 199 -191.5Q213 -136 247 -112.5Q281 -89 340 -89Q399 -89 432.5 -112.5Q466 -136 480.5 -191.5Q495 -247 495 -345Q495 -443 480.5 -498.5Q466 -554 432.5 -577.5Q399 -601 340 -601ZM872 -491L872 0L752 0L752 -491L872 -491ZM839 -704Q875 -704 875 -668L875 -612Q875 -576 839 -576L785 -576Q749 -576 749 -612L749 -668Q749 -704 785 -704L839 -704ZM1259 -503Q1318 -503 1359 -487.5Q1400 -472 1420.5 -435Q1441 -398 1441 -333L1441 0L1345 0L1328 -106L1319 -120L1319 -334Q1319 -373 1301 -390.5Q1283 -408 1232 -408Q1194 -408 1136.5 -405Q1079 -402 1021 -397L1010 -480Q1045 -487 1089 -492Q1133 -497 1178 -500Q1223 -503 1259 -503ZM1389 -302L1388 -227L1163 -227Q1133 -226 1120 -211Q1107 -196 1107 -170L1107 -143Q1107 -113 1123 -98Q1139 -83 1173 -83Q1200 -83 1233 -93.5Q1266 -104 1298.5 -125Q1331 -146 1357 -175L1357 -112Q1347 -97 1328 -76.5Q1309 -56 1281.5 -36Q1254 -16 1218.5 -3Q1183 10 1140 10Q1096 10 1061 -5.5Q1026 -21 1006 -51.5Q986 -82 986 -127L986 -179Q986 -237 1024.5 -269.5Q1063 -302 1130 -302L1389 -302ZM1795 -503Q1885 -503 1938.5 -478Q1992 -453 2015.5 -396Q2039 -339 2039 -245Q2039 -151 2015.5 -94.5Q1992 -38 1938.5 -12.5Q1885 13 1795 13Q1707 13 1653.5 -12.5Q1600 -38 1576 -94.5Q1552 -151 1552 -245Q1552 -339 1576 -396Q1600 -453 1653.5 -478Q1707 -503 1795 -503ZM1795 -411Q1751 -411 1725.5 -396.5Q1700 -382 1689 -346Q1678 -310 1678 -245Q1678 -180 1689 -144Q1700 -108 1725.5 -94Q1751 -80 1795 -80Q1840 -80 1866 -94Q1892 -108 1902.5 -144Q1913 -180 1913 -245Q1913 -310 1902.5 -346Q1892 -382 1866 -396.5Q1840 -411 1795 -411Z"/></svg>');
  var css =
    "[class*='_brandMark']>*,[class*='_railMark']>*,[class*='_fishHitbox']>*,[class*='_brandName']>*:not([data-qiao-brand]):not(:has([data-qiao-brand])){display:none!important}" +
    "[class*='_brandMark']{display:none!important}" +
    "[class*='_railMark']::before{" + mark + "width:24px;height:24px}" +
    "[class*='_fishHitbox']::before{" + mark + "width:34px;height:34px}" +
    "[class*='_brandName']::before{" + word + "width:41px;height:20px}" +
    "[data-qiao-wordmark]{font-size:0!important;line-height:0!important}" +
    "[data-qiao-wordmark]::before{" + word + "width:51px;height:25px}" +
    "[data-dsh-boot] [class*='_wordmark_']{font-size:0!important}" +
    "[data-dsh-boot] [class*='_wordmark_']::after{content:'QIAO';font-size:16px;letter-spacing:.08em}" +
    "[data-qiao-models]{order:-1}" +
    "[data-qiao-models] [class*='_rowTag']{display:none}";
  function install(){
    var head = document.head || document.documentElement;
    if (!head) { setTimeout(install, 16); return; }
    if (document.getElementById("qiao-brand")) return;
    var style = document.createElement("style");
    style.id = "qiao-brand";
    style.textContent = css;
    head.appendChild(style);
  }
  install();
  // Settings → Models lists the gateway route after pi-ai's catalog routes and
  // tags it Custom. Mark its card so the stylesheet moves it first (the list
  // is a flex column) and hides the tag; the card is found by its name.
  function markModels(){
    var names = document.querySelectorAll("[class*='_rowName']");
    for (var i = 0; i < names.length; i++) {
      if ((names[i].textContent || "") !== "Qiao models") continue;
      var card = names[i].closest("li");
      if (card && !card.hasAttribute("data-qiao-models")) card.setAttribute("data-qiao-models", "");
    }
  }
  // Streaming replies mutate the page constantly; scan at most once a frame.
  var queued = false;
  function queue(){
    if (queued) return;
    queued = true;
    requestAnimationFrame(function(){ queued = false; markModels(); });
  }
  function watch(){
    if (!document.body) { setTimeout(watch, 16); return; }
    new MutationObserver(queue).observe(document.body, {childList: true, subtree: true});
    markModels();
  }
  watch();
})();`
