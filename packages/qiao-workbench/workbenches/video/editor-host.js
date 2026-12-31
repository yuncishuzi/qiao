/*
 * Qiao 剪辑工作台：OpenFilm Studio 编辑器页面里的宿主（kind.js 把它放进我们自己的编辑器目录的 index.html，
 * 在 Studio 的脚本和首帧主题脚本之前跑）。OpenFilm 认 `window.openfilmHost`（studio/ui/src/lib/host.ts StudioHost）：
 * 有它就是「嵌在应用里」，去掉只在浏览器里才有的东西（下载桌面版的按钮），回项目页、项目不在了、打开别的项目都问宿主。
 *
 * 和 Qiao 页面之间只走 postMessage：发给 window.parent（目标限定为打开地址里给的 Qiao 的来源），
 * 只收来自 window.parent、来源对得上的消息。消息都是 `{ qiaoWorkbench: 1, type, ... }`。
 *
 * 主题消息 `{ type: "theme", mode, accent, onAccent }`：明暗和 Qiao 的主题色（换掉 OpenFilm 的强调色）。
 *
 * 地址参数（在 /projects/<id>? 后面）：qtheme=light|dark 首帧就用这个主题；qparent=Qiao 页面的来源。
 * 编辑器在 SPA 里换地址会丢参数，所以记进 sessionStorage。
 */
(function () {
  var params = new URLSearchParams(location.search);
  var store = window.sessionStorage;
  function remember(name) {
    var value = params.get(name);
    try {
      if (value) store.setItem("qiao." + name, value);
      else value = store.getItem("qiao." + name);
    } catch (e) {}
    return value;
  }
  var parentOrigin = remember("qparent");
  var theme = remember("qtheme");
  function applyTheme(mode) {
    if (mode !== "light" && mode !== "dark") return;
    try {
      localStorage.setItem("openfilm.theme", mode);
    } catch (e) {}
    document.documentElement.dataset.theme = mode;
  }
  applyTheme(theme);
  // Qiao 的主题色（设置 → 外观）：换掉 OpenFilm 的强调色（青色）。按钮、选中的标签、开关、选区都用这几个变量。
  // 按明暗各记一份进 localStorage，下次打开第一帧就是这个颜色（Qiao 的消息在页面起来以后才到）。
  var COLOR_RE = /^[#a-zA-Z0-9(),.%\s\/-]{1,80}$/;
  function applyAccent(accent, onAccent) {
    if (typeof accent !== "string" || !COLOR_RE.test(accent)) return;
    var root = document.documentElement.style;
    root.setProperty("--accent", accent);
    root.setProperty("--switch-on", accent);
    if (typeof onAccent === "string" && COLOR_RE.test(onAccent)) root.setProperty("--on-accent", onAccent);
    try {
      localStorage.setItem("qiao.accent." + (document.documentElement.dataset.theme || "light"), JSON.stringify([accent, onAccent]));
    } catch (e) {}
  }
  try {
    var savedAccent = JSON.parse(localStorage.getItem("qiao.accent." + (document.documentElement.dataset.theme || "light")) || "null");
    if (savedAccent) applyAccent(savedAccent[0], savedAccent[1]);
  } catch (e) {}
  // 有 openfilmHost 时 Studio 在顶栏画一排「应用标签」（data-project-tabs，带 +）：工作台一个标签就是一个项目，不要它。
  var style = document.createElement("style");
  // 左上角的「OpenFilm 菜单」（项目、设置、关于）在 Qiao 里用不上（用户 12-10）：各语言的标签都带 OpenFilm，按钮弹菜单；
  // 它外面带竖线的那一格（标题栏的 _system_，OpenFilm 0.5.5 的 CSS 模块类名）和前面的留白（_windowSpace_）也去掉。
  // 齿轮打开的剪辑设置（时间线、播放、快捷键）留着；左下角「OpenFilm 设置 >」（data-openfilm-settings）通向 OpenFilm 自己的
  // 账号登录、主题语言、各家模型 Key、存储，在 Qiao 里用不上，藏掉（用户 12-10）。
  style.textContent = "[data-project-tabs]{display:none!important}button[aria-haspopup=menu][aria-label*=OpenFilm]{display:none!important}[data-titlebar]>[class^=_system_],[data-titlebar]>[class^=_windowSpace_]{display:none!important}[data-openfilm-settings]{display:none!important}"
    // Qiao 还没有的生成（用户 12-10）：素材库里配音、配乐、音效、视频的「生成」框，检查器里的「换音色」。
    // 文字、模板、转场的生成是模型写的（Qiao 的模型），画面、贴纸是 Qiao 生图，字幕是 Qiao 转写：都留着。
    + "[data-asset-generation=voice],[data-asset-generation=music],[data-asset-generation=sound],[data-asset-generation=video],[data-change-voice-open]{display:none!important}"
    // 有宿主 panel（素材库开关用）时 Studio 在标题栏加一个「编辑器全屏」（其实是开关聊天栏那一列）：开关在 Qiao 的标签栏。
    + "button[data-editor-fullscreen]{display:none!important}"
    // 素材库按钮的图标和它下面的「显示图层」按钮的图标竖着对齐（素材库关着时，两边中心都在 20px）。
    + "[data-qiao-library]{margin-left:1px}[data-qiao-library][aria-pressed=true]{background:var(--bg-pressed,rgba(127,127,127,.18));color:var(--text)}";
  (document.head || document.documentElement).appendChild(style);

  // 预览画不出来时，不在 Chromium 里的 Studio 会多一句「请在 Chrome 或 Edge 里打开 Studio」：Qiao 在 Mac 上只能用系统的 WebKit，
  // 用户换不了浏览器，这句是误导（用户 12-10）。认出这一句（各语言的原文，OpenFilm film 插件 i18n 的 previewBrowser）藏掉，
  // 留下真正的错误和「详情」。
  var BROWSER_HINTS = [
    "这个页面用到了当前浏览器不支持的功能。影片是用 Chromium 绘制和导出的，请在 Chrome 或 Edge 里打开 Studio。",
    "This page uses something your browser doesn't have. Films are drawn and exported with Chromium: open Studio in Chrome or Edge.",
  ];
  function hideIfHint(p) {
    var text = (p.textContent || "").trim();
    if (text && (BROWSER_HINTS.indexOf(text) !== -1 || (/Chrome .{0,6}Edge/.test(text) && /Chromium/.test(text)))) p.style.display = "none";
  }
  // 「连接服务」（字幕的智能识别）、「连接生成模型」：都通向 OpenFilm 自己的服务设置（各家模型 Key），在 Qiao 里不用（用户 12-10）。
  // 按钮上没有标记，按 OpenFilm 各语言的原文认（i18n 的 captionsConnect、connectModel）。
  var CONNECT_LABELS = [
    "连接服务", "Connect a service", "サービスを接続", "서비스 연결", "Conectar un servicio",
    "连接生成模型", "Connect a generation model", "生成モデルを接続", "생성 모델 연결", "Conectar un modelo",
    // 导出面板的「分享到社区…」（i18n 的 assetDrawer.shareFilm）：OpenFilm 自己的社区，Qiao 里不用（用户 12-10）。
    "分享到社区…", "Share to the Community…", "コミュニティに共有…", "커뮤니티에 공유…", "Compartir con la Comunidad…",
  ];
  function hideIfConnect(button) {
    if (CONNECT_LABELS.indexOf((button.textContent || "").trim()) !== -1) button.style.display = "none";
  }
  // 片段右键菜单的「换音色…」（Qiao 还没有变声；菜单项没有标记，按 OpenFilm 各语言的原文认，i18n 的 voiceChange.menu）。
  // 素材、项目右键菜单的「分享到社区…」（assetDrawer.shareToCommunity）同样藏掉。
  var MENU_LABELS = ["换音色…", "Change voice…", "声を変える…", "목소리 바꾸기…", "Cambiar la voz…",
    "分享到社区…", "Share to the Community…", "コミュニティに共有…", "커뮤니티에 공유…", "Compartir con la Comunidad…"];
  function hideIfMenu(item) {
    var text = (item.textContent || "").trim();
    for (var i = 0; i < MENU_LABELS.length; i++) if (text.indexOf(MENU_LABELS[i]) === 0) item.style.display = "none";
  }
  // 素材库的「配音」分类：ElevenLabs、Inworld 这些服务商的音色目录，给「文字转语音」挑音色的；Qiao 还没有配音，
  // 整页没用还误导（用户 12-10）。分类按钮没有标记：在素材库面板（data-studio-host-panel）里按文字认（i18n cat_voice）；
  // 窄的时候收进「更多」菜单的那一项同样藏。音效、音乐、模板、文本、贴纸这些是 OpenFilm 自带的，留着。
  var VOICE_TABS = ["配音", "Voices", "ボイス", "Voces"];
  function hideVoiceTabs(root) {
    var panels = root.matches && root.matches("[data-studio-host-panel]") ? [root] : root.querySelectorAll ? root.querySelectorAll("[data-studio-host-panel]") : [];
    for (var i = 0; i < panels.length; i++) {
      var tabs = panels[i].querySelectorAll("button[aria-pressed]");
      for (var j = 0; j < tabs.length; j++) if (VOICE_TABS.indexOf((tabs[j].textContent || "").trim()) !== -1) tabs[j].style.display = "none";
    }
    var host = root.closest ? root.closest("[data-studio-host-panel]") : null;
    if (host) hideVoiceTabs(host);
  }
  function hideVoiceMenuItem(item) {
    if (VOICE_TABS.indexOf((item.textContent || "").trim()) !== -1) item.style.display = "none";
  }
  function scan(node) {
    ensureLibraryButton();
    hideVoiceTabs(node);
    if (node.getAttribute && /^menuitem/.test(node.getAttribute("role") || "")) hideVoiceMenuItem(node);
    if (node.tagName === "P") hideIfHint(node);
    else if (node.tagName === "BUTTON") hideIfConnect(node);
    if (node.getAttribute && /^menuitem/.test(node.getAttribute("role") || "")) hideIfMenu(node);
    if (!node.firstElementChild) return;
    var ps = node.getElementsByTagName("p");
    for (var k = 0; k < ps.length; k++) hideIfHint(ps[k]);
    var bs = node.getElementsByTagName("button");
    for (var b = 0; b < bs.length; b++) hideIfConnect(bs[b]);
    var ms = node.querySelectorAll("[role^=menuitem]");
    for (var m = 0; m < ms.length; m++) {
      hideIfMenu(ms[m]);
      hideVoiceMenuItem(ms[m]);
    }
  }
  // 只看新加进来的节点（播放时页面一直在变，不每次扫整页）。
  if (typeof MutationObserver === "function") {
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var added = records[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var node = added[j];
          if (node.nodeType !== 1) continue;
          scan(node);
        }
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  }

  function post(type, data) {
    if (!parentOrigin || window.parent === window) return;
    var message = { qiaoWorkbench: 1, type: type };
    for (var k in data || {}) message[k] = data[k];
    try {
      window.parent.postMessage(message, parentOrigin);
    } catch (e) {}
  }
  function projectId() {
    var m = /^\/projects\/([^/?#]+)/.exec(location.pathname);
    return m ? decodeURIComponent(m[1]) : null;
  }
  var noop = function () {};
  var commandListeners = [];
  var queuedCommands = [];

  // 素材库（用户 12-10）：Studio 在「应用里」时自己不画素材库按钮（桌面版的按钮在它的聊天栏里），开关交给宿主的
  // panel（studio/ui/src/lib/host.ts 的 HostPanel）：assets.open 为真时 Studio 显示素材库（libraryDock 停在哪边），
  // 在素材库里关掉时回调 setAssetsOpen。没有聊天栏。开关按钮由这里放进编辑器标题栏的左边（OpenFilm 菜单和项目标签藏掉后空着）。
  // 素材库停在「聊天栏」那一列（libraryDock chat）：整列都是素材库（bottom 0：下面不给聊天留地方），开着时这一列宽
  // LIBRARY_WIDTH、预览让开；关上时宽 0。Studio 只认它自己存的布局偏好（本地存储 openfilm.workspace*），不是 chat 时改成
  // top（只占顶上一截、下面空着等聊天）：Studio 起来前把存的改成 chat。
  var LIBRARY_WIDTH = 360;
  var panelListeners = [];
  var libraryOpen = false;
  function panelState() {
    var width = libraryOpen ? LIBRARY_WIDTH : 0;
    return { label: "", open: libraryOpen, width: width, preferredWidth: LIBRARY_WIDTH, side: "left", libraryDock: "chat", assets: { open: libraryOpen, bottom: 0, beside: 0 } };
  }
  function dockLibraryInColumn() {
    var fix = function (value) {
      if (!value || typeof value !== "object") return value;
      if (Array.isArray(value)) return value.map(fix);
      var out = {};
      for (var k in value) out[k] = k === "libraryDock" ? "chat" : k === "chatSide" ? "left" : fix(value[k]);
      return out;
    };
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var key = localStorage.key(i);
        if (!/^openfilm\.workspace/.test(key || "")) continue;
        var raw = localStorage.getItem(key);
        if (!raw || raw.indexOf("libraryDock") === -1) continue;
        localStorage.setItem(key, JSON.stringify(fix(JSON.parse(raw))));
      }
    } catch (e) {}
  }
  dockLibraryInColumn();
  function setLibrary(open) {
    open = !!open;
    if (open === libraryOpen) return;
    libraryOpen = open;
    var state = panelState();
    for (var i = 0; i < panelListeners.length; i++) {
      try {
        panelListeners[i](state);
      } catch (e) {}
    }
    var button = document.querySelector("[data-qiao-library]");
    if (button) button.setAttribute("aria-pressed", open ? "true" : "false");
  }
  // 标题栏的「素材库」按钮：样式照抄旁边 OpenFilm 自己的按钮（class），图标是 lucide library-big（ISC，和 OpenFilm 的素材库
  // 按钮同一个；数据取自 qiao-ui 的 Icons.Library）。React 重画标题栏时可能丢掉它：有新节点时补上。
  var LIBRARY_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="8" height="18" x="3" y="3" rx="1"/><path d="M7 3v18"/><path d="M20.4 18.9c.2.5-.1 1.1-.6 1.3l-1.9.7c-.5.2-1.1-.1-1.3-.6L11.1 5.1c-.2-.5.1-1.1.6-1.3l1.9-.7c.5-.2 1.1.1 1.3.6Z"/></svg>';
  function ensureLibraryButton() {
    var bar = document.querySelector("[data-titlebar]");
    if (!bar || bar.querySelector("[data-qiao-library]")) return;
    // 照右边那排看得见的图标按钮（布局、版本历史…）：左边藏起来的项目标签里的按钮样式不一样。
    var like = null;
    var all = bar.querySelectorAll("button[aria-label]");
    for (var i = 0; i < all.length; i++) {
      var r = all[i].getBoundingClientRect();
      if (r.width > 0 && r.width <= 40 && r.left > window.innerWidth / 2) {
        like = all[i];
        break;
      }
    }
    if (!like) return;
    var label = /^zh/i.test(document.documentElement.lang || navigator.language || "") ? "素材库" : "Library";
    var button = document.createElement("button");
    button.type = "button";
    button.className = like.className;
    button.setAttribute("data-qiao-library", "");
    button.setAttribute("aria-label", label);
    button.title = label;
    button.setAttribute("aria-pressed", libraryOpen ? "true" : "false");
    button.innerHTML = LIBRARY_ICON;
    button.addEventListener("click", function () {
      setLibrary(!libraryOpen);
    });
    bar.insertBefore(button, bar.firstChild);
  }
  // OpenFilm 的引用（studio chat 的 reference：label、facts 给智能体读的一行、link 项目里的相对链接、data 里有片段的起止）
  // → Qiao 的引用 { kind, label, detail, link, icon, text }（dsh-qiao-composer 的 qiao.refs）。kind 前面加 video.。
  var REF_ICONS = { video: "video", image: "image", audio: "audio", text: "text", page: "page", file: "file", folder: "folder" };
  function qiaoRef(r) {
    if (!r || typeof r !== "object") return null;
    var d = r.data && typeof r.data === "object" ? r.data : {};
    var kind = typeof r.kind === "string" && /^[a-z][a-z0-9-]{0,30}$/.test(r.kind) ? r.kind : "item";
    var zh = /^zh/i.test(document.documentElement.lang || (typeof navigator !== "undefined" && navigator.language) || "");
    var sec = function (n) {
      return (Math.round(n * 10) / 10).toFixed(1);
    };
    var detail = typeof d.start === "number" && typeof d.end === "number" && d.end >= d.start ? sec(d.start) + "–" + sec(d.end) + (zh ? " 秒" : " s") : "";
    var label = typeof r.label === "string" && r.label ? r.label : typeof d.label === "string" ? d.label : "";
    var text = typeof r.facts === "string" ? r.facts : "";
    if (!label && !text) return null;
    return { kind: "video." + kind, label: label, detail: detail, link: typeof r.link === "string" ? r.link : "", icon: REF_ICONS[r.icon] || REF_ICONS[d.clipKind] || "", text: text };
  }
  var panel = panelState();
  panel.onChange = function (listener) {
    panelListeners.push(listener);
    return function () {
      var at = panelListeners.indexOf(listener);
      if (at !== -1) panelListeners.splice(at, 1);
    };
  };
  // 「聊天栏」开关（Studio 在标题栏画的那个）在这里就是素材库开关；那个按钮本身藏掉（开关在 Qiao 的标签栏）。
  panel.setOpen = function (open) {
    setLibrary(open);
  };
  panel.setWidth = noop;
  panel.setBounds = noop;
  panel.setPlacement = noop;
  panel.setAssetsTop = noop;
  panel.setAssetsOpen = function (open) {
    setLibrary(open);
  };

  window.openfilmHost = {
    version: 1,
    name: "Qiao",
    panel: panel,
    // 只有一个「标签」：这个工作台标签本身。回项目页、打开别的项目、关掉都交给 Qiao（它不显示 OpenFilm 的项目页）。
    tabs: {
      list: function () {
        var id = projectId();
        return Promise.resolve({ self: "qiao", tabs: id ? [{ id: "qiao", projectId: id, title: "", active: true, working: false, asking: false, exporting: null }] : [] });
      },
      onChange: function () {
        return noop;
      },
      show: noop,
      close: function () {
        post("close");
      },
      open: function (id) {
        post("open-project", { projectId: String(id) });
      },
      move: noop,
      report: function (state) {
        post("report", { state: state || {} });
      },
      openRequest: function (to) {
        post("open-request", { to: String(to) });
      },
      onPick: function () {
        return noop;
      },
    },
    // 「在聊天里引用」（片段、素材文件、素材库里的素材）和示例里的「问问这是怎么做的」：换成 Qiao 的引用交给 Qiao，
    // Qiao 放进打开这个工作台的对话的输入框（卡片），用户自己发。
    refer: function (reference) {
      var ref = qiaoRef(reference);
      if (ref) post("refer", { reference: ref });
    },
    ask: function (request) {
      var refs = [];
      var given = (request && request.refs) || [];
      for (var i = 0; i < given.length && i < 20; i++) {
        var ref = qiaoRef(given[i]);
        if (ref) refs.push(ref);
      }
      post("ask", { text: String((request && request.text) || ""), refs: refs });
    },
    onCommand: function (listener) {
      commandListeners.push(listener);
      // OpenFilm 的项目界面挂上之前来的命令（Qiao 在 ready 后马上交的「跳到 2.3 秒」）：挂上了再交。
      var queued = queuedCommands.splice(0);
      for (var i = 0; i < queued.length; i++) listener(queued[i]);
      return function () {
        var at = commandListeners.indexOf(listener);
        if (at !== -1) commandListeners.splice(at, 1);
      };
    },
  };

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent || !parentOrigin || event.origin !== parentOrigin) return;
    var data = event.data;
    if (!data || data.qiaoWorkbench !== 1) return;
    if (data.type === "theme") {
      applyTheme(data.mode);
      applyAccent(data.accent, data.onAccent);
    }
    if (data.type === "command" && data.command) {
      if (commandListeners.length === 0) queuedCommands.push(data.command);
      else for (var i = 0; i < commandListeners.length; i++) commandListeners[i](data.command);
    }
  });
  post("ready", { projectId: projectId() });
})();
