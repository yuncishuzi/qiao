/**
 * send-raw.js — 模型直接用 cua、cua_run_code 往聊天里发的，过同一道关（lib/send-gate.js）。index.js 的 pre-execute 调。
 *
 * 程序：开跑以后插不进来，代码里写了什么也认不准（键名、应用名都能是变量）。只看它动不动手、动的是哪个应用：开着的是聊天就整个退回，
 * 改用 desktop；有一个应用认不出也退回。开跑前现读一次再看，只有手里拿着编号、又刚读过的不读（读了编号就作废，KEEP_MS）。
 * 程序真跑起来，里面的每一步还会再到这里一次，按那一步的应用再看一遍；读的时候还没有输入框、点了别处就打字按回车的，要它先读一次。
 * 单步：会发出去的那一下之前现读一次界面核对。驱动每读一次，模型手里的编号就作废，所以在聊天里按编号点的不读，直接改用 desktop。
 */
import { choiceOf } from "./decide.js";
import { parseTree } from "./tree.js";
import { searchLike } from "./search-miss.js";
import { gateSend, harmless, knownChat, maybeChat, noteClick, noteMine, noteSaid, noteSearch, noteUnknown, plainWin, readChatNow, sendButton } from "./send-gate.js";

/** 会动界面的方法。单步按方法名认；程序里只要提到一个就算（方法名拼出来的，跑到那一步再拦）。 */
const ACTS = ["click", "invoke", "performAction", "setValue", "typeText", "paste", "pressKey", "sendKeyEvent", "toggleMouse", "drag", "selectText"];
const ACT = new RegExp(`\\b(?:${ACTS.join("|")})\\b`);
const PRESS = /^(click|invoke|performAction|toggleMouse|drag)$/;
const ENTER = /^(?:(?:kp|numpad|keypad|num)?[ _-]?(?:return|enter)|[\r\n]+)$/i;
const MODIFIER = /^(?:left|right)?[ _-]?(?:command|cmd|control|ctrl|option|alt|meta|super|win)(?:[ _-]?[lr])?$/i;
const KEEP = 12;
/** 程序里用着编号的：这么久以内读过的界面还算数。 */
const KEEP_MS = 20_000;
const TYPES = /^(typeText|paste|setValue)$/;
const TYPING = /\b(?:typeText|paste|setValue)\b/;
const KEYS = /\b(?:pressKey|sendKeyEvent)\b/;
const CLICKS = /\b(?:click|invoke|performAction|toggleMouse)\b/;
/** 代码里写着编号（elementId，或者 click("12") 这样的）。 */
const HOLDS = /\belementId\b|\.(?:click|invoke|performAction|setValue|selectText)\s*\(\s*["'`]?\d/;
const isField = (r) => /TextField|TextArea|SearchField|ComboBox/.test(`${r.role ?? ""} ${r.subrole ?? ""}`);
/** 读到的界面里没有能写东西的框（只有搜索框的，点了别处以后也算）：字会打到哪里、回车会不会发给谁都看不出。 */
const boxless = (tree, clicked) => Boolean(tree?.rows.length) && !tree.rows.some((r) => isField(r) && !(clicked && searchLike(r)));

export function rawTree(value, windowId = null) {
  const tree = parseTree(value?.tree ?? "");
  return Object.assign(tree, { windows: value?.windows ?? [], focusedWindowId: value?.focusedWindowId ?? null, readWindowId: value?.windowId ?? windowId ?? value?.focusedWindowId ?? null, snapshotId: value?.snapshotId ?? null });
}
/** 这个应用最近一次读到的界面（只用来看是不是聊天）。tree 是 null 的：读过，但只给了和上次的差别。 */
function remember(state, app, tree) {
  const seen = (state.rawApps ??= new Map());
  const old = seen.get(String(app));
  seen.delete(String(app));
  seen.set(String(app), tree ?? old ?? null);
  (state.rawAt ??= new Map()).set(String(app), Date.now());
  if (tree) state.rawDid?.delete(String(app)); // 只给了差别的，看不出有没有输入框
  while (seen.size > KEEP) { const k = seen.keys().next().value; seen.delete(k); state.rawAt.delete(k); }
}
/** 模型自己读到的界面（post-execute）。 */
export function noteRawRead(state, value) {
  if (!state || typeof value?.tree !== "string" || value.appHandle == null) return;
  const tree = rawTree(value);
  const whole = tree.rows.some((r) => /Window$/.test(r.role ?? ""));
  remember(state, value.appHandle, whole ? tree : null);
  if (whole) state.rawSeen = { app: String(value.appHandle), tree };
}
const rowOf = (tree, id) => (id == null ? null : tree?.rows.find((r) => r.id !== null && String(r.id) === String(id)) ?? null);
/** 关里用的状态：核对过什么和 desktop 共用，应用、界面按这一步的。 */
function viewOf(state, app, tree) {
  state.gate ??= {};
  return { gate: state.gate, app, current: tree };
}

export const IN_CHAT = "这一步没执行：现在开着的是聊天窗口，程序里打字、按键、点击时开着的是谁核对不了。用 desktop 做（选人、写、发可以写在同一个 act 里），发之前宿主会核对";
/** ptc 会话里没有 desktop 可换（lib/driver.js）。 */
export const NO_OTHER_WAY = "这一步没执行：这个会话里发之前核对不了开着的是谁，聊天窗口里的操作做不了，desktop 在这里也用不了。不要换别的办法试，告诉用户：发消息请换一个普通会话再说一遍，或者自己发";
const NO_BOX = "这一步没执行：上次读到的界面里没有写东西的输入框，字会打到哪里、按回车会不会发给别人都看不出。用 desktop 做，它会看画面核对；不是聊天的也可以先读一次界面，看到输入框再打字";
const NOT_SEEN = "这一步没执行：看不到程序要操作的是哪个窗口，不知道是不是聊天。把应用名直接写在 getApp(\"…\") 里、先读一次界面再动手，或者改用 desktop";

/**
 * 回不许做的理由或 null。
 * @param o.call - 读界面的调用（method, params, signal）；o.inside 程序里面的一步（这时候不能再读界面：读也要用同一个运行环境）
 */
export async function rawSend(state, { name, args, asked = "", before = "", decide = null, signal, call, inside = false, now = Date.now, sleep, log }) {
  if (!state) return null;
  const params = args?.params ?? {};
  const title = state.appInfo?.name ?? "";
  const quiet = (error) => { if (signal?.aborted) throw error; return null; };
  /** 最近读到的界面：模型自己读的，或者 desktop 正开着的。没读过回 undefined。 */
  const last = (app) => (String(state.app) === String(app) && state.current && !state.current.broken ? state.current : state.rawApps?.get(String(app)));
  const read = async (app, windowId) => {
    const value = await call("getState", { appHandle: app, ...(windowId ? { windowId } : {}) }, signal).catch(quiet);
    if (!value) return null;
    state.stale = true; state.carry = null; state.rawSeen = null;
    const tree = value.tree ? rawTree(value, windowId ?? null) : { rows: [] };
    if (tree.rows.length) remember(state, app, tree);
    return tree;
  };
  /** 开着的是聊天（写邮件也算）。认不准的和 desktop 一样判。 */
  const chatIn = (app, tree) => {
    if (!tree) return false;
    const view = viewOf(state, app, tree);
    return maybeChat(view, tree, readChatNow(tree, { how: "press", app: title }), asked) || knownChat(view, tree);
  };

  if (name === "cua_run_code") {
    const code = String(args?.code ?? "");
    if (!ACT.test(code)) return null;
    for (const app of await appsIn(state, code, call, signal, quiet)) {
      if (app === null) return NOT_SEEN;
      const before = last(app);
      const fresh = before !== undefined && HOLDS.test(code) && Date.now() - (state.rawAt?.get(String(app)) ?? (state.current === before && !state.stale ? Date.now() : 0)) < KEEP_MS;
      const tree = fresh ? before : (await read(app)) ?? before ?? null;
      if (chatIn(app, tree)) return IN_CHAT;
      if (TYPING.test(code) && KEYS.test(code) && boxless(tree, CLICKS.test(code)) && !plainWin(viewOf(state, app, tree), tree)) return NO_BOX;
    }
    return null;
  }

  const method = String(args?.method ?? "");
  const app = params.appHandle ?? null;
  if (app === null || !ACTS.includes(method)) return null;
  if (inside) {
    const tree = last(app);
    if (tree === undefined) return NOT_SEEN;
    if (chatIn(app, tree)) return IN_CHAT;
    // 上次读过以后这个程序点过、打过什么
    const did = (state.rawDid ??= new Map()).get(String(app)) ?? {};
    const sends = (/^(pressKey|sendKeyEvent)$/.test(method) && ENTER.test(String(params.key ?? ""))) || (method === "typeText" && /[\r\n]/.test(String(params.text ?? "")));
    if (sends && (did.typed || method === "typeText") && boxless(tree, did.clicked) && !plainWin(viewOf(state, app, tree), tree)) return NO_BOX;
    state.rawDid.set(String(app), { clicked: did.clicked || PRESS.test(method), typed: did.typed || TYPES.test(method) });
    return null;
  }

  noteSaid(state, asked);
  const seen = state.rawSeen?.app === String(app) ? state.rawSeen.tree : last(app) ?? null;
  const view = viewOf(state, app, seen);
  const text = String(params.text ?? params.value ?? "");
  const lines = method === "typeText" && /[\r\n]/.test(text);
  const row = rowOf(seen, params.elementId);
  if (/^(setValue|typeText|paste|selectText)$/.test(method) && !lines) {
    const box = row ?? seen?.rows.find((r) => r.flags?.has?.("focused"));
    if (method === "selectText") return null;
    if (box && searchLike(box) && !/TextArea/.test(box.role ?? "")) noteSearch(view, { query: text, before: seen, field: { role: box.role ?? "", name: box.name ?? "", placeholder: box.placeholder ?? "" } });
    else noteMine(view, { was: typeof box?.value === "string" ? box.value : null, text, append: method !== "setValue" });
    return null;
  }
  const key = /^(pressKey|sendKeyEvent)$/.test(method) ? String(params.key ?? "") : null;
  const enter = key !== null && ENTER.test(key);
  const combo = key !== null && ((params.modifiers ?? []).length > 0 || MODIFIER.test(key.trim()));
  if (key !== null && !enter && !combo) return null;

  const pass = () => { if (row) noteClick(view, seen, row, asked); else if (seen && readChatNow(seen, { how: "press" })) noteUnknown(view); return null; };
  // 点在列表、输入框上，或者框里没有字、点的又不是发送：发不出去
  if (PRESS.test(method) && seen) {
    if (row && harmless(seen, row)) return pass();
    if (!chatIn(app, seen)) return pass();
    const box = readChatNow(seen, { how: "press", app: title })?.box;
    if (!(row && sendButton(row)) && !state.gate.mine && box && !String(box.value ?? "").trim()) return pass();
  }
  if (PRESS.test(method) && params.elementId != null) {
    if (!chatIn(app, seen ?? await read(app, params.windowId))) return null;
    return "这一步没执行：聊天窗口里框里有字的时候，按编号点的发不发得出去、发给谁核对不了（一核对编号就换了）。用 desktop 点，发之前宿主会核对";
  }
  // 没有输入框的窗口（画出来的）：这里看不了画面，交给 desktop
  if ((enter || lines) && (lines || state.gate.mine)) {
    const tree = !seen || boxless(seen, false) ? await read(app, params.windowId) : null;
    if (tree && boxless(tree, false) && !plainWin(viewOf(state, app, tree), tree)) return NO_BOX;
  }
  const held = await gateSend(view, { read: async () => (await read(app, params.windowId)) ?? { rows: [] }, last: seen, how: enter || lines ? "key" : "press", typed: true, content: text, said: asked, before, decide, choiceOf, signal, now, sleep, log, app: title });
  if (held) return `这一步没执行：${held.note}。用 desktop 接着做，发之前宿主会核对`;
  if (enter || lines) state.gate.mine = null;
  return null;
}
/**
 * 程序要动的是哪几个应用（句柄）。写明了的先取到句柄；没写 getApp 的是接着用上一次的；有一个应用名是变量、取不到的就有 null。
 */
async function appsIn(state, code, call, signal, quiet) {
  const all = [...code.matchAll(/(?:getApp\s*\(\s*|\bselector["']?\s*:\s*)(["'`])((?:(?!\1)[^\\$])+)\1/g)].map((m) => m[2].trim());
  const names = [...new Set(all)];
  const asks = [...code.matchAll(/\bgetApp\b/g)].length;
  if (!asks) { const app = state.rawSeen?.app ?? [...(state.rawApps?.keys() ?? [])].at(-1) ?? state.app ?? null; return app === null ? [] : [app]; }
  const mine = [state.appInfo?.bundleId, state.appInfo?.name, state.selector, state.app].filter((x) => x != null).map((x) => String(x).toLowerCase());
  if (all.length < asks) return [null]; // 有一个 getApp 里写的不是现成的名字
  const out = [];
  for (const n of names) {
    if (state.app != null && mine.includes(n.toLowerCase())) { out.push(state.app); continue; }
    const got = (state.rawNames ??= new Map()).get(n) ?? (await call("getApp", { selector: n }, signal).catch(quiet))?.appHandle ?? null;
    if (got !== null) state.rawNames.set(n, got);
    out.push(got);
  }
  return out;
}
