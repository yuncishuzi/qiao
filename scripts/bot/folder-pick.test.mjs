// node --test scripts/bot/folder-pick.test.mjs
// Bot 输入框下面「团队工作区 ∨」菜单的「选择其他位置」（用户 12-03）：电脑本机总在菜单里；点开是选文件夹框——
// 左边常用位置（个人文件夹、桌面、文稿、下载、团队工作区），右边「上一级」+ 带框路径 + 这一层的文件夹，底部按钮写明选哪个。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");
let states = [];
let cursor = 0;
const react = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  Fragment: "Fragment",
  useRef: () => ({ current: null }),
  useSyncExternalStore: (_, read) => read(),
  useState: (init) => {
    const i = cursor++;
    if (!(i in states)) states[i] = typeof init === "function" ? init() : init;
    return [states[i], (next) => { states[i] = typeof next === "function" ? next(states[i]) : next; }];
  },
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: (f) => f(),
  useCallback: (f) => f,
};
const ui = { Button: "Button", IconButton: "IconButton", Dialog: "Dialog", Breadcrumb: "Breadcrumb", Spinner: "Spinner", Dropdown: "Dropdown", Icons: { User: "User", Laptop: "Laptop", Doc: "Doc", Download: "Download", Users: "Users", Folder: "Folder", FolderOpen: "FolderOpen", ChevronUp: "ChevronUp", ChevronRight: "ChevronRight", ChevronDown: "ChevronDown" } };
let exported;
// FolderField / FolderPickDialog / folderPlaces 不在 __test 里（那一行很长、常有人改），加载时临时导出。
const source = readFileSync(CLIENT, "utf8").replace("exports.__test = {", "exports.__test = { FolderField, FolderPickDialog, folderPlaces,");
const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? react : name === "dsh-qiao-ui" ? ui : {})); } } };
new Function("window", source)(window);
const { FolderField, FolderPickDialog, folderPlaces } = exported.__test;
const t = (key, vars) => (vars?.name ? `${key}:${vars.name}` : key);
const render = (fn, props, preset) => {
  states = preset;
  cursor = 0;
  return fn(props);
};
const find = (node, pred, out = []) => {
  if (node && typeof node === "object") {
    if (pred(node)) out.push(node);
    for (const child of node.children ?? []) find(child, pred, out);
    for (const value of Object.values(node.props ?? {})) if (value && typeof value === "object" && value.type !== undefined) find(value, pred, out);
  }
  if (Array.isArray(node)) for (const child of node) find(child, pred, out);
  return out;
};

test("on this computer the menu always ends with 「选择其他位置」, even before the host says it can browse", () => {
  const env = { team: { actions: {} }, remote: false };
  for (const info of [{ team: "/t", folders: [], picker: null }, { team: "/t", folders: [], picker: "browse", browse: true }]) {
    const field = render(FolderField, { t, env, value: "", onChange() {}, compact: true }, [info, false]);
    assert.equal(field.props.extra.label, "field.folderPick");
    assert.equal(field.props.extra.icon.type, "FolderOpen");
  }
  const remote = render(FolderField, { t, env: { ...env, remote: true }, value: "", onChange() {}, compact: true }, [{ team: "/t", folders: [] }, false]);
  assert.equal(remote.props.extra, undefined, "looking at another computer: not offered");
});

test("places: home, Desktop, Documents, Downloads under home (Windows separators kept), then the team workspace", () => {
  assert.deepEqual(folderPlaces(t, "/Users/me", "/w/team").map((p) => [p.key, p.path]), [["home", "/Users/me"], ["desktop", "/Users/me/Desktop"], ["docs", "/Users/me/Documents"], ["downloads", "/Users/me/Downloads"], ["team", "/w/team"]]);
  assert.equal(folderPlaces(t, "C:\\Users\\alex", "")[1].path, "C:\\Users\\alex\\Desktop");
  assert.deepEqual(folderPlaces(t, null, "/w/team").map((p) => p.key), ["team"], "home unknown yet: only the team workspace");
});

const listing = (path, crumbs, entries = []) => ({ path, home: "/Users/me", crumbs, entries, truncated: false });
const CRUMBS = [{ name: "/", path: "/" }, { name: "Users", path: "/Users" }, { name: "alex", path: "/Users/me" }, { name: "Library", path: "/Users/me/Library" }, { name: "team", path: "/Users/me/Library/team" }, { name: "code", path: "/Users/me/Library/team/code" }];

test("inside the team workspace: its place is current, the path starts at it, 上一级 goes one level up, the button names the folder", () => {
  const picked = [];
  const env = { team: { actions: { folderList: () => new Promise(() => {}) } } };
  const dialog = render(FolderPickDialog, { t, env, start: "", team: "/Users/me/Library/team", onClose() {}, onPick: (p) => picked.push(p) }, ["/Users/me/Library/team/code", listing("/Users/me/Library/team/code", CRUMBS, [{ name: "src", path: "/Users/me/Library/team/code/src" }, { name: ".git", path: "/x/.git", hidden: true }, { name: "a.txt", path: "/x/a.txt", file: true }]), null, "/Users/me"]);
  const places = find(dialog, (n) => n.props?.className === "qbt-folder-pick-place");
  assert.deepEqual(places.filter((n) => n.props["aria-current"]).map((n) => n.props.title), ["/Users/me/Library/team"], "the longest place that holds this folder is the current one");
  const crumbs = find(dialog, (n) => n.type === "Breadcrumb")[0].props.items;
  assert.deepEqual(crumbs.map((c) => c.label), ["field.folderTeamShort", "code"]);
  const up = find(dialog, (n) => n.type === "IconButton")[0];
  assert.equal(up.props.label, "field.folderUp");
  assert.equal(up.props.disabled, false);
  const rows = find(dialog, (n) => n.props?.className === "qbt-folder-pick-row");
  assert.deepEqual(rows.map((r) => r.props.title), ["/Users/me/Library/team/code/src"], "folders only, hidden ones left out");
  const choose = find(dialog, (n) => n.type === "Button" && n.props.variant === "primary")[0];
  assert.deepEqual(choose.children, ["field.folderPickThis:code"]);
  choose.props.onClick();
  assert.deepEqual(picked, ["/Users/me/Library/team/code"]);
  up.props.onClick();
  assert.equal(states[0], "/Users/me/Library/team", "上一级 moves to the parent");
  places.find((n) => n.props.title === "/Users/me/Desktop").props.onClick();
  assert.equal(states[0], "/Users/me/Desktop", "a place jumps straight there");
});

test("at the top of the disk 上一级 is off; before the first listing the choose button waits", () => {
  const env = { team: { actions: { folderList: () => new Promise(() => {}) } } };
  const top = render(FolderPickDialog, { t, env, start: "/", team: "", onClose() {}, onPick() {} }, ["/", listing("/", [{ name: "/", path: "/" }]), null, "/Users/me"]);
  assert.equal(find(top, (n) => n.type === "IconButton")[0].props.disabled, true);
  const loading = render(FolderPickDialog, { t, env, start: "", team: "", onClose() {}, onPick() {} }, ["", null, null, null]);
  assert.equal(find(loading, (n) => n.type === "Button" && n.props.variant === "primary")[0].props.disabled, true);
});
