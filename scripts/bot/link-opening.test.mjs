// Bot-mode markdown links follow dsh's 「网页链接默认打开方式」 (ui-chat linkOpening):
// "sidebar" asks dsh-qiao-browser to open the link in the Bot page's browser
// (qiao:browser:open, handled = preventDefault), otherwise or when nobody takes
// it the system browser opens it (window.open), the same as dsh's ChatView.
// Run with the runtime's Node: "$RT/node" --test scripts/bot/link-opening.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");

function loadClient({ phone = false, outer = {} } = {}) {
  let exported;
  const opened = [];
  const target = new EventTarget();
  const window = {
    __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    open: (...args) => opened.push(args),
  };
  const primitives = { MarkdownText: "MarkdownText", MarkdownDelegateProvider: "MarkdownDelegateProvider", useMarkdownDelegate: () => outer };
  const stubRequire = (name) => {
    if (name === "react") return { createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.length <= 1 ? children[0] : children } }), useRef: () => ({ current: null }), useSyncExternalStore: (_, read) => read() };
    if (name === "@deepseek-ai/dsh-client-ui-primitives") return primitives;
    return {};
  };
  const saved = globalThis.__QIAO_PHONE__;
  globalThis.__QIAO_PHONE__ = phone;
  try {
    new Function("window", readFileSync(CLIENT, "utf8"))(window);
  } finally {
    globalThis.__QIAO_PHONE__ = saved;
  }
  return { test: exported.__test, window, opened };
}

test("sidebar setting: the Bot page's browser takes the link, no system browser", () => {
  const { test: t, window, opened } = loadClient();
  const asked = [];
  window.addEventListener("qiao:browser:open", (event) => {
    asked.push(event.detail.url);
    event.preventDefault();
  });
  t.setLinkOpeningPref(() => "sidebar");
  t.openBotLink("https://qiao.bot");
  assert.deepEqual(asked, ["https://qiao.bot"]);
  assert.deepEqual(opened, []);
});

test("sidebar setting but nobody takes it (no built-in browser, no Bot page on screen): system browser", () => {
  const { test: t, window, opened } = loadClient();
  const asked = [];
  window.addEventListener("qiao:browser:open", (event) => asked.push(event.detail.url));
  t.setLinkOpeningPref(() => "sidebar");
  t.openBotLink("https://qiao.bot");
  assert.deepEqual(asked, ["https://qiao.bot"]);
  assert.deepEqual(opened, [["https://qiao.bot", "_blank", "noopener,noreferrer"]]);
});

test("new-tab setting: straight to the system browser, the Bot page's browser is not asked", () => {
  const { test: t, window, opened } = loadClient();
  window.addEventListener("qiao:browser:open", () => assert.fail("asked the side browser"));
  t.setLinkOpeningPref(() => "new-tab");
  t.openBotLink("https://qiao.bot/a");
  assert.deepEqual(opened, [["https://qiao.bot/a", "_blank", "noopener,noreferrer"]]);
});

test("the setting is read from configForms' ui-chat namespace, sidebar by default", () => {
  const { test: t } = loadClient();
  const ctx = (value) => ({ get: (name) => (name === "configForms" ? { get: (ns) => (ns === "ui-chat" ? { getSnapshot: () => ({ value }) } : undefined) } : undefined) });
  assert.equal(t.readLinkOpening(ctx({ linkOpening: "new-tab" })), "new-tab");
  assert.equal(t.readLinkOpening(ctx({ linkOpening: "sidebar" })), "sidebar");
  assert.equal(t.readLinkOpening(ctx(undefined)), "sidebar", "not loaded yet: dsh's default");
  assert.equal(t.readLinkOpening({ get: () => undefined }), "sidebar");
  assert.equal(t.readLinkOpening({ get: () => { throw new Error("x"); } }), "new-tab");
});

test("Bot markdown is wrapped in dsh's MarkdownDelegateProvider with openBotLink; outer delegates are kept", () => {
  const outerOpened = [];
  const { test: t } = loadClient({ outer: { openFile: (path) => outerOpened.push(path) } });
  const md = t.Markdown({ text: "[Qiao 官网](https://qiao.bot)" });
  assert.equal(md.type, t.BotLinks);
  assert.equal(md.props.children.type, "MarkdownText");
  const provided = t.BotLinks({ children: md.props.children });
  assert.equal(provided.type, "MarkdownDelegateProvider");
  assert.equal(provided.props.openExternalLink, t.openBotLink);
  // 本机文件链接：先问插件的文件打开器（工作台项目里的文件开到右栏，用户 12-10），没人认领再交给外面的
  provided.props.openFile("/a/b.txt");
  assert.deepEqual(outerOpened, ["/a/b.txt"]);
  const openers = (globalThis[Symbol.for("qiao.bot.fileOpeners")] ??= new Set());
  const mine = (path) => path.endsWith("film.html");
  openers.add(mine);
  try {
    provided.props.openFile("/x/剪辑/片子/film.html");
    assert.deepEqual(outerOpened, ["/a/b.txt"], "插件认领了，外面的不再开");
  } finally {
    openers.delete(mine);
  }
});

test("an outer openExternalLink (dsh's own chat) wins", () => {
  const own = () => {};
  const { test: t } = loadClient({ outer: { openExternalLink: own } });
  assert.equal(t.BotLinks({ children: null }).props.openExternalLink, own);
});

test("phone: links stay plain anchors for the shell", () => {
  const { test: t } = loadClient({ phone: true });
  assert.equal(t.Markdown({ text: "x" }).type, "MarkdownText");
});

test("本机文件链接里的时间点（film.html#t=2.3）：渲染前换成 dsh 会留着的行号记号，点的时候换回 #t=（用户 12-10：点了不跳）", () => {
  const { test: t } = loadClient();
  const md = "看 [film.html#t=2.3](</Volumes/Work/q s/剪辑/片/film.html#t=2.3>) 和 [b](/x/film.html#t=10) 和 [网](https://a.test/v#t=3) 和 [行](/x/a.js#L12)";
  const out = t.withTimeLinks(md);
  assert.match(out, /\(<\/Volumes\/Work\/q s\/剪辑\/片\/film\.html#L900002300>\)/);
  assert.match(out, /\(\/x\/film\.html#L900010000\)/);
  assert.match(out, /\(https:\/\/a\.test\/v#t=3\)/, "网址不动");
  assert.match(out, /\(\/x\/a\.js#L12\)/, "真的行号不动");
  assert.match(out, /\[film\.html#t=2\.3\]/, "显示的字不动");
  assert.deepEqual(t.fromTimeLine("/x/film.html", { line: 900002300 }), { path: "/x/film.html#t=2.3", options: undefined, plainPath: "/x/film.html" });
  assert.deepEqual(t.fromTimeLine("/x/a.js", { line: 12 }), { path: "/x/a.js", options: { line: 12 } });
  // 点的时候：打开器收到带 #t= 的路径；没人认领时外面拿到的是文件本身
  const outerOpened = [];
  const { test: t2 } = loadClient({ outer: { openFile: (p, o) => outerOpened.push([p, o]) } });
  const provided = t2.BotLinks({ children: null });
  const seen = [];
  const openers = (globalThis[Symbol.for("qiao.bot.fileOpeners")] ??= new Set());
  const spy = (p) => (seen.push(p), false);
  openers.add(spy);
  try {
    provided.props.openFile("/x/film.html", { line: 900002300 });
  } finally {
    openers.delete(spy);
  }
  assert.deepEqual(seen, ["/x/film.html#t=2.3"]);
  assert.deepEqual(outerOpened, [["/x/film.html", undefined]]);
});
