/**
 * dsh-qiao-settings 的 node 半边：「设置 → 外观」的主题色，页面一打开就套上。
 *
 * 主题色是整台电脑一份，和「界面大小」一样存在 Qiao 外壳的 shell-prefs.json（`palette`；外壳 palette.go 写，
 * 路径经 env `QIAO_SHELL_PREFS_FILE` 放进本行 config 的 `shellPrefsFile`）。本插件只读：换工作区、换账号
 * （dsh 换 home 重启）都读同一个文件，颜色不变。改颜色时页面发 `qiao:palette:<key>` 给外壳（外壳按 qiao-ui 的
 * PALETTES 白名单校验、原子写），再经下面的 `get` 等到值落盘。旧版存在各工作区 `$DSH_HOME/qiao-settings.json`
 * 里的值，外壳启动 dsh 前采用一次（shell-prefs 里还没有时），这里不再读那个文件。
 *
 * - `webserver/index-inject`：往页面 <head> 里放一小段脚本，在任何插件跑起来之前给 <html> 写上
 *   `data-qu-palette`（dsh-qiao-ui 只在没有这个属性时才写默认的巧克力），打开就是用户选的颜色，不先闪一下默认色；
 *   同时放一个全局 `__QIAO_SETTINGS__`（`{ palette }`），浏览器半边热替换后据此再套一次。每次出页面都现读文件。
 * - `POST api/qiao-settings`，body `{ op: "get" }`：回 `{ ok: true, value: { palette } }`，或 `{ ok: false, error }`。
 * - 「应用图标」（外壳 appicon.go 写 shell-prefs.json 的 `app-icon`，一段 JSON 文本）：读成 `appIcon`（`{ style, look }`）
 *   和 `appIconRaw`（原文，浏览器半边据此判断外壳里的已经是最新的、启动时不用再发），一起放进 `__QIAO_SETTINGS__`。
 * - 「工作步骤展示」的「详细」：运行中的组自动展开。和 dsh 存档位的 ui-chat 表单一样每个工作区一份（不放外壳的
 *   shell-prefs.json：那是整台电脑一份，换账号 / 团队会把另一个工作区的「标准」改成「详细」），存在
 *   `$DSH_HOME/qiao-work-steps.json`（`{ "stepGroupsOpen": "on" | "off" }`）：读成 `stepGroupsOpen` 放进
 *   `__QIAO_SETTINGS__`，只认这两个值（别的当没设过，浏览器半边按 on）；改用 `{ op: "step-groups-open", value }`。
 * - 「快捷键」页的「快捷输入」：`{ op: "quick-key" }` 读外壳写的 quick-key.json（路径经 env `QIAO_QUICK_KEY_FILE`
 *   放进 config 的 `quickKeyFile`），见 readQuickKey。
 * - 快捷键：dsh 网页版只存 localStorage，每次启动端口不同就没了。`{ op: "shortcuts", value }` 存成 shell-prefs.json 旁边的
 *   qiao-shortcuts.json（整台电脑一份，和快捷输入的键一样；没有外壳时放 $DSH_HOME），出页面时在 <head> 里先写回 localStorage。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const name = "qiao-settings";
export const inject = ["connection"];

export const ROUTE = "/api/qiao-settings";
/** 主题色名：qiao-ui PALETTES 的 value 都是这种写法（外壳那边按白名单再查一遍）。 */
const PALETTE_RE = /^[a-z][a-z0-9-]{0,31}$/;

export function validPalette(value) {
  return typeof value === "string" && PALETTE_RE.test(value);
}

const APP_ICON_STYLES = ["qiao", "tint"];
const APP_ICON_LOOKS = ["auto", "light", "dark"];

/** shell-prefs.json 的 `app-icon` → `{ appIcon, appIconRaw }`；没有、坏了、值不对都当没设过（`{}`）。 */
export function readAppIcon(raw) {
  if (typeof raw !== "string" || raw === "") return {};
  try {
    const value = JSON.parse(raw);
    if (!APP_ICON_STYLES.includes(value?.style) || !APP_ICON_LOOKS.includes(value?.look)) return {};
    return { appIcon: { style: value.style, look: value.look }, appIconRaw: raw };
  } catch {
    return {};
  }
}

/** 读外壳 shell-prefs.json 里的主题色和应用图标；文件没有、坏了、值不对都当没设过。 */
export function readState(file) {
  if (!file) return {};
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return {
      ...(validPalette(value?.palette) ? { palette: value.palette } : {}),
      ...readAppIcon(value?.["app-icon"]),
    };
  } catch {
    return {};
  }
}

/**
 * 页面 <head> 里的脚本：写 <html data-qu-palette>。值经 JSON.stringify，再把 `<` 转义，不会提前结束 <script>。
 * @param state - `{ palette? }`。
 * @returns 脚本正文；没设过主题色时为空串（不写属性，qiao-ui 用默认色）。
 */
export function paletteScript(state) {
  if (!validPalette(state?.palette)) return "";
  const value = JSON.stringify(state.palette).replaceAll("<", "\\u003c");
  return `try{document.documentElement.setAttribute("data-qu-palette",${value})}catch(e){}`;
}

const invalid = (message) => Object.assign(new Error(message), { code: "settings/invalid" });

/** 这个工作区的 qiao-work-steps.json → `{ stepGroupsOpen }`；没有、坏了、值不对都是 `{}`。 */
export function readWorkSteps(file) {
  if (!file) return {};
  try {
    const value = JSON.parse(readFileSync(file, "utf8"))?.stepGroupsOpen;
    return value === "on" || value === "off" ? { stepGroupsOpen: value } : {};
  } catch {
    return {};
  }
}

/** 模型名前显不显示服务商（qiao-model-provider.json，这个工作区一份）："on" / "off"；没存过、坏了为 {}。 */
export function readModelProvider(file) {
  if (!file) return {};
  try {
    const value = JSON.parse(readFileSync(file, "utf8"))?.modelProvider;
    return value === "on" || value === "off" ? { modelProvider: value } : {};
  } catch {
    return {};
  }
}

const SHORTCUT_STORAGE_KEY = "dsh.keybindings.v1";
const SHORTCUTS_MAX = 64 * 1024;
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
/** dsh 快捷键文档的外形（键本身由 dsh 自己再查一遍）；不对回 null。 */
export function shortcutDocument(value) {
  if (!isRecord(value) || ![1, 2].includes(value.schemaVersion) || !isRecord(value.profiles)) return null;
  for (const [profile, bindings] of Object.entries(value.profiles)) {
    if (!/^(desktop|web):(macos|windows|linux)$/.test(profile) || !isRecord(bindings)) return null;
  }
  const doc = { schemaVersion: value.schemaVersion, profiles: value.profiles };
  return JSON.stringify(doc).length <= SHORTCUTS_MAX ? doc : null;
}

export function readShortcuts(file) {
  if (!file) return null;
  try {
    return shortcutDocument(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

/** <head> 里的脚本：dsh 读快捷键之前先放回 localStorage；没存过时为空串。 */
export function shortcutsScript(doc) {
  if (!doc) return "";
  const raw = JSON.stringify(JSON.stringify(doc)).replaceAll("<", "\\u003c");
  return `try{localStorage.setItem(${JSON.stringify(SHORTCUT_STORAGE_KEY)},${raw})}catch(e){}`;
}

function writeShortcuts(file, doc) {
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n");
  renameSync(tmp, file);
}

/** 写一个小设置文件：先写临时文件再改名，半截写不坏旧的。没有文件路径（测试、开发）时什么都不做。 */
function writeSetting(file, value) {
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n");
  renameSync(tmp, file);
}

const QUICK_SOURCES = ["env", "user", "default"];
const QUICK_ERRORS = ["taken", "unwatched"];
const QUICK_FN = ["input", "emoji", "dictation"];
const QUICK_KEY_RE = /^[A-Za-z0-9 +=\-[\]';\\,./`]{1,40}$/;

/**
 * 「快捷键」页的「快捷输入」：外壳（quick_key.go）写的 quick-key.json →
 * `{ available, key, default, source, error?, fn? }`；没有、坏了、不可用都是 `{ available: false }`（不画这一行）。
 */
export function readQuickKey(file) {
  const none = { available: false };
  if (!file) return none;
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    if (v?.available !== true || typeof v.key !== "string" || !QUICK_KEY_RE.test(v.key) || typeof v.default !== "string" || !QUICK_KEY_RE.test(v.default)) return none;
    return {
      available: true,
      key: v.key,
      default: v.default,
      source: QUICK_SOURCES.includes(v.source) ? v.source : "default",
      ...(QUICK_ERRORS.includes(v.error) ? { error: v.error } : {}),
      ...(QUICK_FN.includes(v.fn) ? { fn: v.fn } : {}),
    };
  } catch {
    return none;
  }
}

/**
 * 接口的处理：`{ file }` 是外壳的 shell-prefs.json（开发时没有外壳就是空，读出来都是没设过），
 * `{ workStepsFile }` 是这个工作区的 qiao-work-steps.json，`{ quickKeyFile }` 是外壳写的 quick-key.json。
 * `{ op: "quick-key" }` 现读 quick-key.json；改键不经这里，页面发 `qiao:quick-key:<键>` 给外壳。
 */
export function createHandler({ file, workStepsFile = "", quickKeyFile = "", shortcutsFile = "", modelProviderFile = "" }) {
  const state = () => ({ ...readState(file), ...readWorkSteps(workStepsFile), ...readModelProvider(modelProviderFile) });
  return {
    state,
    shortcuts: () => readShortcuts(shortcutsFile),
    handle(body) {
      if (body?.op === "get") return state();
      if (body?.op === "quick-key") return readQuickKey(quickKeyFile);
      if (body?.op === "step-groups-open") {
        if (body.value !== "on" && body.value !== "off") throw invalid("value must be on or off");
        writeSetting(workStepsFile, { stepGroupsOpen: body.value });
        return state();
      }
      if (body?.op === "model-provider") {
        if (body.value !== "on" && body.value !== "off") throw invalid("value must be on or off");
        writeSetting(modelProviderFile, { modelProvider: body.value });
        return state();
      }
      if (body?.op === "shortcuts") {
        const doc = shortcutDocument(body.value);
        if (!doc) throw invalid("value must be a shortcut document");
        writeShortcuts(shortcutsFile, doc);
        return doc;
      }
      throw invalid(`Unknown op ${String(body?.op)}`);
    },
  };
}

export function apply(ctx, config) {
  const file = typeof config?.shellPrefsFile === "string" && config.shellPrefsFile !== "" ? config.shellPrefsFile : null;
  const home = process.env.DSH_HOME || "";
  const workStepsFile = typeof config?.workStepsFile === "string" && config.workStepsFile !== "" ? config.workStepsFile : home ? join(home, "qiao-work-steps.json") : "";
  const quickKeyFile = typeof config?.quickKeyFile === "string" ? config.quickKeyFile : "";
  const shortcutsHome = file ? dirname(file) : home;
  const handler = createHandler({ file, workStepsFile, modelProviderFile: home ? join(home, "qiao-model-provider.json") : "", quickKeyFile, shortcutsFile: shortcutsHome ? join(shortcutsHome, "qiao-shortcuts.json") : "" });
  ctx.on("webserver/index-inject", (table) => {
    const state = handler.state();
    const shortcuts = handler.shortcuts();
    table.push({ kind: "global", name: "__QIAO_SETTINGS__", value: { ...state, ...(shortcuts ? { shortcuts } : {}) } });
    const keys = shortcutsScript(shortcuts);
    if (keys !== "") table.push({ kind: "script", placement: "head", text: keys });
    const text = paletteScript(state);
    if (text !== "") table.push({ kind: "script", placement: "head", text });
  });
  const reply = (value) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE,
    methods: ["POST"],
    requestBody: "buffered",
    fetch: async (request) => {
      let body;
      try {
        body = await request.json();
      } catch {
        body = {};
      }
      try {
        return reply({ ok: true, value: handler.handle(body) });
      } catch (error) {
        const code = typeof error?.code === "string" && error.code.startsWith("settings/") ? error.code : "settings/failed";
        return reply({ ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } });
      }
    },
  }), "qiao-settings: api route");
}
