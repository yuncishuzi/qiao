/**
 * 做法包（设计稿 §8）：常用软件、常见场景的现成做法。这里只放保底的几份（实测走通、最常用的）：
 * 离线、做法包文件读不到时也能用。其余做法在做法包文件里（scripts/desktop/recipe-packs 生成，云端下发同一个格式，lib/cloud-packs.js），
 * 本地记忆也存成这个格式。
 *
 * 做法只是指导：AI 照着写一批交给 desktop；界面对不上（要登录、有弹窗、版本改了）时 desktop 在那一步停下，
 * 之后由 AI 自己应变。对外发送照旧走现有的对外操作规则，做法包不改变确认规则。
 */

/**
 * @typedef {object} Recipe
 * @property {string} id
 * @property {{ names: string[], bundleIds: string[] }} app
 * @property {"macos"|"windows"} platform
 * @property {string} task        做什么（模型看这一行判断用不用）
 * @property {string[]} params    要代入的值
 * @property {string[]} commands  §5 的指令，值写成 {参数}
 * @property {string[]} notes     已知的坎和处理办法
 * @property {string} verified    哪天、在哪个版本上实测走通
 */

/** @type {Recipe[]} */
export const BUILTIN_RECIPES = [
  {
    id: "wechat.send-message",
    app: { names: ["微信", "WeChat"], bundleIds: ["com.tencent.xinWeChat"] },
    platform: "macos",
    task: "给某个人或群发一条消息",
    params: ["联系人", "内容"],
    commands: ["skip 5 if 会话 = {联系人}", "key cmd+1", "fill 搜索 = {联系人}", "wait 1s", "key return", "wait 1s", "type {内容}", "key return", "expect {内容}"],
    notes: [
      "先按 ⌘1 回到聊天页：停在通讯录、发现这些页面时没有搜索框（⌘1 聊天、⌘2 通讯录、⌘3 收藏、⌘4 朋友圈；左边那列按钮点不了）。",
      "会话列表的行没有编号、点不了：一律用搜索框找人，不要去点列表。",
      "搜索结果在单独弹出的小窗口里：「联系人」「群聊」下面的才是人和群；「搜索网络结果」下面的都是网上搜索，名字一模一样也不是联系人，别回车、别点。没把握时先只写 fill 和 wait 1s，看附上的结果再直接 click 要的那个名字；拿不准就问用户。",
      "回车后会话要一会儿才打开，先停 1 秒再打字，不然字会丢。",
      "没登录会出现扫码页：停下请用户扫码。",
      "找有新消息的会话：双击左边最上面的「微信」（按名字点不到就对着截图双击），列表跳到有未读的会话；没有未读时不动。",
    ],
    verified: "2026-12-17 macOS 微信 4.x",
  },
  {
    id: "feishu.send-message",
    app: { names: ["飞书", "Lark", "Feishu"], bundleIds: ["com.bytedance.macos.feishu"] },
    platform: "macos",
    task: "给某个人或群发一条消息",
    params: ["联系人", "内容"],
    commands: ["skip 5 if 会话 = {联系人}", "key cmd+k", "type {联系人}", "wait 1s", "key return", "wait 1s", "find 发送给 {联系人}", "type {内容}", "key return", "expect {内容}"],
    notes: [
      "用 ⌘K 搜索，不要去点会话列表：列表的行只认真实鼠标点击，每个会话都要用户另外授权控制键盘鼠标。",
      "搜索回车进会话后焦点不在输入框：先 find 发送给 {联系人}（输入框的提示字，点一下），再打字；找不到它说明没进对会话，refresh 看搜索结果再选。",
      "找有新消息的会话：doubleclick 消息（左边栏），列表跳到有未读的会话；没有未读时不动。",
    ],
    verified: "2026-12-17 macOS 飞书 7.x（⌘K 路线实测 3 次：回车后要先点输入框）",
  },
];

/** 只有注意事项、没有固定步骤的做法（应用的脾气）用这个 task；这类做法在做法包里（scripts/desktop/recipe-packs）。 */
export const NOTES_ONLY = "使用时注意";

/**
 * 做法按网站分（本地记忆里浏览器的做法带 site）：只留这个网站的和不分网站的，这个网站的排前面。
 * site 是 null（不是网页、还不知道在哪个网站）时带 site 的都不要（同一个浏览器别的网站的做法不混用）。
 */
export function bySite(recipes, site = null) {
  const kept = recipes.filter((r) => !r.site || r.site === site);
  return [...kept.filter((r) => r.site), ...kept.filter((r) => !r.site)];
}

/** 应用名（含英文名）在用户的话里出现过的做法。长名字先认，免得「企业微信」里的「微信」算成微信。site：见 bySite。 */
export function recipesFor(text, recipes = BUILTIN_RECIPES, platform = "macos", site = null) {
  let s = String(text ?? "");
  const aliases = recipes
    .filter((r) => r.platform === platform)
    .flatMap((r) => r.app.names.map((name) => ({ name, r })))
    .concat(["企业微信", "WeCom"].map((name) => ({ name, r: null }))) // 只用来挡住「微信」
    .sort((a, b) => b.name.length - a.name.length);
  const hit = new Set();
  // 同一个名字的几份做法（一个应用的注意事项和几条做法）要一起算：先都找完，再把名字从句子里去掉。
  const names = [...new Set(aliases.map((a) => a.name))];
  for (const name of names) {
    const re = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), /^[\x00-\x7f]+$/.test(name) ? "gi" : "g");
    if (!re.test(s)) continue;
    s = s.replace(re, " ");
    for (const a of aliases) if (a.name === name && a.r) hit.add(a.r);
  }
  return bySite([...hit], site);
}

/** 正在操作的应用（getApp 给的名字、bundle id）有哪些做法。site：浏览器里现在的网站，见 bySite。 */
export function recipesForApp(info, recipes = BUILTIN_RECIPES, platform = "macos", site = null) {
  if (!info) return [];
  const name = String(info.name ?? "").toLowerCase();
  return bySite(recipes.filter((r) => r.platform === platform
    && ((info.bundleId && r.app.bundleIds.includes(info.bundleId)) || r.app.names.some((n) => n.toLowerCase() === name))), site);
}

/** 只给宿主回放用的（play：按一个快捷键这类）：不占模型的上下文。 */
export const forModel = (recipes) => recipes.filter((r) => r.play !== true);

/** 做法说明：用户提到应用时放进这一轮的上下文，或者第一次操作这个应用时附在 desktop 的结果后面。 */
export function recipeNote(given) {
  const recipes = forModel(given);
  if (!recipes.length) return "";
  const parts = recipes.map((r) => (r.commands.length ? [
    `「${r.app.names[0]}」${r.site ? `在 ${r.site} 上` : ""}${r.task}${r.local ? "（这台电脑上做成过）" : ""}：一次 desktop 调用把下面整段写完（把 {${r.params.join("}、{")}} 换成实际的值）；不要先 observe、find，也不要拆成几次，哪一步不成 desktop 会停下告诉你：`,
    ...r.commands.map((c) => `  ${c}`),
    ...r.notes.map((n) => `  · ${n}`),
  ] : [`「${r.app.names[0]}」${NOTES_ONLY}：`, ...r.notes.map((n) => `  · ${n}`)]).join("\n"));
  // skip 那一行模型容易当成多余的删掉：说一句是宿主判断的（只在有这种行时说）。
  const skip = recipes.some((r) => r.commands.some((c) => /^skip\s/.test(c))) ? "\nskip 那一行照抄：已经在那个会话里（名字完全一样）就跳过搜索，由 desktop 判断。" : "";
  return `有现成做法（只是指导：界面对不上、要登录、有弹窗时按实际情况处理；用户要的不是这件事就不用）。${skip}\n${parts.join("\n\n")}`;
}

/** 会话名比较用：去掉零宽字符，空白并成一个空格。只认完全一样，不做包含、相近（「张三」不是「张三丰」）。 */
function chatName(s) {
  return typeof s === "string" ? s.replace(/[\u200b-\u200f\u2060-\u2064\ufeff]/g, "").replace(/\s+/g, " ").trim() : "";
}

const TYPING = /^AX(TextField|TextArea|ComboBox)$/;
/** 列表行、菜单这类：左边会话列表里的那一行名字也一样，不能当成「已经在这个会话里」。 */
const NOT_HEADER = /^AX(TextField|TextArea|SearchField|ComboBox|Row|Cell|OutlineRow|List|Outline|Table|MenuItem|MenuBarItem|Menu|MenuButton|PopUpButton|TabButton)$/;
/** 消息列表这一类容器：在它里面的字是消息里的（发言人、时间、内容），不是顶部的会话名。 */
const LISTED = /^AX(Row|Cell|OutlineRow|List|Outline|Table|ScrollArea|Browser)$/;
/** 只是一行字的角色：会话名多半是这种。没有位置时拿不准它在哪，排在会话名前面就不判。 */
const LABEL = /^AX(StaticText|Heading)$/;
/** 聊天区顶部会话名那一栏：离窗口上沿多少点以内。 */
const HEADER_TOP = 140;

/** 能打字的框：值能写（只读的消息气泡不算），不是搜索框。 */
function writableBox(r) {
  return TYPING.test(r?.role ?? "") && r.writable === true && !/SearchField/.test(r.subrole ?? "");
}

function focusedRow(r) {
  return Boolean(r?.flags?.has?.("focused"));
}

/** 这一行往上的各层（不含自己）。parent 是上一层在 rows 里的下标。 */
function ancestors(rows, r) {
  const out = [];
  for (let p = r?.parent, hops = 0; Number.isInteger(p) && p >= 0 && rows[p] && hops < 64; p = rows[p].parent, hops += 1) out.push(rows[p]);
  return out;
}

/**
 * 判断当前会话、找会话输入框的共同部分：窗口、应用名、该认的输入框。
 * 有焦点的能打字的框只认它（「当前在打字的那个框」）；焦点不在能打字的框里（在搜索框、会话列表）才看所有能打字的框。
 */
function chatParts(tree, name, appNames) {
  const want = chatName(name);
  if (!want || !Array.isArray(tree?.rows)) return null;
  const id = tree.readWindowId ?? tree.focusedWindowId ?? null;
  const win = (tree.windows ?? []).find((w) => w && w.windowId === id) ?? null;
  const boxes = tree.rows.filter(writableBox);
  const focused = boxes.filter(focusedRow);
  return { want, win, appNames, boxes: focused.length ? focused : boxes };
}

/** 规则 2：名字或提示字是 X、「发送给 X」的输入框。 */
function namedBox(parts) {
  const { want, boxes } = parts;
  const said = new Set([want, `发送给 ${want}`, `发给 ${want}`, `Send to ${want}`, `Message ${want}`]);
  return boxes.find((r) => [r.name, r.placeholder].some((t) => said.has(chatName(t)))) ?? null;
}

/** 规则 1：窗口标题就是 X（标题和应用名一样的不算）。 */
function titled(parts) {
  const { want, win, appNames } = parts;
  const title = chatName(win?.title);
  const apps = new Set([win?.owner, win?.appName, ...appNames].map(chatName).filter(Boolean));
  return Boolean(title) && title === want && !apps.has(title);
}

/**
 * 规则 3：聊天区顶部的会话名。
 * - 会话名那一行自己要有位置；
 * - 在消息列表这类容器里的行（发言人、时间）不算，按树的结构认（网页里只看网页以内的结构：整页网页本身就在滚动区里）；
 * - 被外层裁掉的行（滚到顶栏下面、被挡住的消息）不算，也不拿来比谁在最上面；
 * - 树里排在它前面、有一行没有位置的字（可能就是真正的会话名，位置读不到），拿不准，不判。
 */
function headed(tree, parts) {
  const { want, win } = parts;
  const b = win?.bounds;
  if (!b || !(b.width > 0)) return false;
  const rows = tree.rows;
  const textOf = (r) => chatName(r.name || (typeof r.value === "string" ? r.value : ""));
  const placed = (r) => Array.isArray(r.bounds) && r.bounds[2] > 0 && r.bounds[3] > 0;
  const listed = (r) => {
    for (const a of ancestors(rows, r)) {
      if (/WebArea/.test(a.role ?? "")) return false;
      if (LISTED.test(a.role ?? "")) return true;
    }
    return false;
  };
  const clipped = (r) => ancestors(rows, r).some((a) => placed(a)
    && (r.bounds[1] < a.bounds[1] - 1 || r.bounds[1] + r.bounds[3] > a.bounds[1] + a.bounds[3] + 1));
  const left = b.x + b.width * 0.25;
  const texts = rows.filter((r) => placed(r) && !NOT_HEADER.test(r.role ?? "") && !listed(r) && !clipped(r)
    && r.bounds[0] >= left && r.bounds[0] < b.x + b.width && r.bounds[1] >= b.y - 2 && textOf(r));
  return texts.some((r) => {
    if (textOf(r) !== want || r.bounds[1] - b.y > HEADER_TOP) return false;
    if (texts.some((o) => o !== r && o.bounds[1] + o.bounds[3] <= r.bounds[1] + 1)) return false;
    const at = rows.indexOf(r);
    return !rows.some((o, i) => i < at && LABEL.test(o.role ?? "") && !placed(o) && !listed(o) && textOf(o));
  });
}

/**
 * skip … if 会话 = X 用（lib/commands.js）：读到的窗口里，当前打开的会话是不是正好是 X。宿主判断，不让模型判断。
 * 认这三种，名字都要和 X 完全一样（发错人收不回，宁可多搜一次）：
 *   1. 窗口标题就是 X（单独弹出来的会话窗口；标题和应用名一样的不算，appNames 是应用的名字）；
 *   2. 消息输入框的名字或提示字是 X、「发送给 X」（微信的输入框叫会话名，飞书的提示字是「发送给 X」）：框要能写（只读的消息气泡不算），
 *      搜索框不算；焦点在某个能打字的框里时只认那一个；
 *   3. 聊天区顶部的会话名：在窗口右边 3/4、离上沿 HEADER_TOP 以内，而且是那一块最上面的字（见 headed）。
 *      要有位置信息才判，读不到位置就不用这一条。
 * 拿不准一律回 false，照旧去搜索。
 */
export function inChat(tree, name, appNames = []) {
  const parts = chatParts(tree, name, appNames);
  if (!parts) return false;
  return titled(parts) || Boolean(namedBox(parts)) || headed(tree, parts);
}

/**
 * skip 成立时宿主要把焦点放进去的会话输入框：已经在 X 的会话里（inChat）才找。
 * 名字对上的那个框优先；不然是唯一一个能打字的框（焦点在能打字的框里时就是那一个）。找不到、有好几个分不清回 null：照旧去搜索。
 */
export function chatInput(tree, name, appNames = []) {
  const parts = chatParts(tree, name, appNames);
  if (!parts) return null;
  const named = namedBox(parts);
  if (named) return named;
  if (!titled(parts) && !headed(tree, parts)) return null;
  return parts.boxes.length === 1 ? parts.boxes[0] : null;
}
