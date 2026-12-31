/**
 * 「做成了没有」（用户 12-17）：一批指令做完后，带窗口截图问决策模型这几步该有的效果出现了没有。
 *
 * 起因：12-17 飞书发消息，字没打进输入框，desktop 却报「已核对」（expect 对上了以前发过的同样的字）；
 * 模型还常在做完后自己再截图、跑 osascript 确认，多花 5～8 秒。替换原来的「剩下的指令还适用吗」
 * （stillFits：12-17 统计 27 次判断没带来好处，还误停 2 次）。
 *
 * 实验（60 条：本地页面成对造的 40 条 + 本机真实操作记录 20 条，其中没做成 28 条；dm-check-bench）：
 * - 现在的规则（打了字界面没变）：没做成的 28 条只报出 2 条。
 * - 截图 + 做了什么 + 用户原话 + 打的字在哪 + 界面变化：57/60 对，没做成判成做成 2 条；置信度 ≥0.6 才报没做成时
 *   报出 23 条、误报 0；判「做成了」且 ≥0.8 的 31 条里错 1 条。p50 0.3 秒、p90 0.6 秒（不算截图）。
 * - 不给「打的字在哪」：52/60，没做成判成做成 6 条（分不清输入框里的字、以前发过的同样的字）。
 * - 不带截图只给文字：52/60，真实记录里 6 条没做成只报出 1 条。
 *
 * 纯函数：组问题、算「打的字在哪」；截图和请求由 run.js 做。
 */
import { norm, shortRole } from "./tree.js";

/** 判「没做成」的置信度到这个才说（拿不准就不说话）。 */
export const DONE_WARN = 0.6;
/** 判「做成了」到这个才说「看了截图，做成了」。 */
export const DONE_SURE = 0.8;

/** 做完要核对的指令：会动界面、宿主自己又没读回核对过的（fill / check 已经读回过）。 */
const EFFECT = /^(find|click|submit|menu|key|type|paste|draw|repeat)$/;

/** 只挪位置的键：方向键、翻页键、Home / End（挪光标、翻页、游戏里走一步）。没有「该出现的效果」可问，界面变化结果里已经写了。 */
export const MOVE_KEY = /^(up|down|left|right|pageup|pagedown|home|end)$/i;

/** 这一批要不要核对：有会动界面的指令，或者模型写了 expect（它想要核对）且动过界面。
 *  只按了挪位置的键（不带 ⌘ 这类修饰键）不核对：12-18 格子盘面每走一步多等约 1.4 秒截图问决策模型。 */
export function wantsCheck(commands) {
  const acts = commands.filter((c) => c.verb !== "wait" && c.verb !== "expect");
  if (acts.length && acts.every((c) => c.verb === "key" && !(c.modifiers ?? []).length && MOVE_KEY.test(c.key ?? ""))) return false;
  if (commands.some((c) => EFFECT.test(c.verb))) return true;
  return commands.some((c) => c.verb === "expect") && commands.some((c) => /^(fill|check|uncheck)$/.test(c.verb));
}

const INPUT = /^(TextField|TextArea|SearchField|ComboBox)$/;
const clip = (s, n) => {
  const chars = Array.from(String(s));
  return chars.length > n ? `${chars.slice(0, n).join("")}…` : chars.join("");
};

/** 这一条指令打的字（type / paste 的字、fill 的值）；没有回 null。 */
export function typedText(c) {
  const t = /^(type|paste)$/.test(c.verb) ? c.text : c.verb === "fill" ? c.value : null;
  return typeof t === "string" && norm(t) ? t : null;
}

/** 窗口的名字（树里第一个窗口 / 网页的名字）：前后不是同一个窗口时，「新出现」比不出来。 */
const rootOf = (parsed) => {
  const r = (parsed?.rows ?? []).find((x) => /^AX(Window|Sheet|Dialog|WebArea)$/.test(x.role));
  return r ? r.name || r.description || "" : "";
};

/**
 * 打的字现在在哪（宿主比对控件树算的，决策模型分不清新旧时靠它）。
 * @param typed - `[{ text, before }]`：每条 type / paste / fill 的字和**那一条执行前**的树（同一批里先打开会话再打字，
 *   新会话里本来就有的同样的字不能算新出现）。
 * @returns `[{ kind, line }]`，kind：box（在某个输入框里）/ new（输入框外面新出现了）/ missing（哪儿都没有）/
 *   moved（不在输入框里，但窗口换过，比不出是不是新出现的）。
 */
export function typedFacts(typed, after) {
  const boxOf = (rows, i) => {
    for (let p = i, hops = 0; p >= 0 && hops < 6; p = rows[p].parent, hops += 1) if (INPUT.test(shortRole(rows[p]))) return rows[p];
    return null;
  };
  const count = (parsed, x) => (parsed?.rows ?? []).filter((r, i) => !boxOf(parsed.rows, i) && norm(`${r.name} ${typeof r.value === "string" ? r.value : ""}`).includes(x)).length;
  const out = [];
  for (const { text: t, before } of typed) {
    const x = norm(t);
    if (!x) continue;
    const shown = clip(t.replace(/\s+/g, " "), 24);
    const box = (after?.rows ?? []).find((r) => INPUT.test(shortRole(r)) && typeof r.value === "string" && norm(r.value).includes(x));
    if (box) {
      const name = box.name || box.placeholder || box.description;
      out.push({ kind: "box", line: `刚打的「${shown}」现在在输入框${name ? `「${clip(name, 20)}」` : ""}里` });
    } else if (!before || rootOf(before) !== rootOf(after)) out.push({ kind: "moved", line: `刚打的「${shown}」现在不在输入框里（窗口换过，比不出是不是新出现的）` });
    else if (count(after, x) > count(before, x)) out.push({ kind: "new", line: `界面上新出现了「${shown}」（不在输入框里）` });
    else out.push({ kind: "missing", line: `刚打的「${shown}」在界面上没找到：输入框里没有，也没有新出现` });
  }
  return out;
}

/** 做了什么：#编号换成控件的名字，[n] 写成第 n 个，画画的一长串坐标只留开头。 */
export function describeActs(commands, nameOf) {
  return commands
    .map((c) => {
      let s = c.raw.replace(/#(\d+)/g, (m, id) => {
        const n = nameOf(id);
        return n ? `「${clip(n, 20)}」` : m;
      });
      s = s.replace(/\s*\[(\d{1,3})\]\s*$/, "（第 $1 个）");
      if (c.verb === "draw") s = s.replace(/^(draw \w+(?: -?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?){1,3}).*$/, "$1 …");
      return s;
    })
    .join(" ⏎ ");
}

/**
 * 「用户要的整件事做完了没有」（task 用，12-18）：和上面 doneQuestion 不是一回事——那一问只看几步本身的效果
 * （打了字还没发也算这一步成了），不能拿来说整件事做完了。
 *
 * 起因：12-18 备忘录写三行，快模型第一轮写完三行没写 done，宿主又跑一轮快模型（经网关 2.5–3.5 秒）它才说 done。
 * runTask 在下一轮快模型开写的同时带截图问这一句，有把握说做完了就不等快模型。
 *
 * 实验（task-early-bench，每条 3 次）：本地页面 59 条（26 个场景：微信、飞书、钉钉、企业微信、备忘录、系统设置、
 * Safari 搜索 / 表单 / 网购、文本编辑、邮件、提醒事项、日历、访达、音乐）+ 本机真实记录 19 条，没做完 44 条
 * （打了字没发、只打开了会话、表单只填了几项、搜索没回车、确认框还开着、设置面板开着没改、发到了别的会话……）。
 * 置信度 ≥0.9 才算做完：没做完的 0 次判成做完，做完的 34 条抓到 25 条；问题定稿后另造的 12 个新场景 24 条：
 * 同样 0 次，抓到 10–11/12。带截图 p50 0.45 秒、p90 0.54 秒（真实截图 0.51 / 0.59 秒）。
 * - 没打过字时不写 typed：真实记录里「飞书只点开了文件传输助手、截图里有以前发过的你好」被判做完，置信度到 0.87；
 *   写明「这次没有打过字」后最高 0.39。
 * - 不给界面变化：也是 0 次，但做完的只抓到 22–24 条。
 */
export function goalQuestion({ app = "", asked = "", goal = "", until = "", acts, facts = "", view = "" }) {
  const state = {
    task: `电脑操作 Agent 在「${app}」里替用户做事，已经做完了 actions 里这些步骤（每一步都没报错）。截图是现在的窗口。`,
    app,
    user_request: asked || goal,
    ...(goal && goal !== asked ? { goal } : {}),
    ...(until ? { done_sign: until } : {}),
    actions: acts,
    typed: facts || "这次没有打过字、没有粘贴过",
    ...(view ? { screen_change: view.slice(0, 1800) } : {}),
  };
  const instructions = [
    "用户要的整件事（user_request；goal 是 Agent 的转述）现在全部做完了吗？看整件事，不是只看最后一步。",
    "done：用户要的每一样都做到了，截图里看得到最终的结果。",
    "not_yet：还差步骤。常见的是东西还停在输入框、表单、确认框、存储框里，没有真正发出、提交、保存、确认；只打开了要去的地方，要做的事还没做；要做好几样只做了一部分。",
    "用户说了先别发、只填不提交、只打开看看，就按用户说的算，照做了就是 done。",
    "截图里以前就有的同样的字、同样的消息不算这次做的：对照 actions 看这次真正做了什么。",
    "只对用户要亲手完成的题目、关卡、练习、游戏：是用直接显示答案、自动解、代打这类功能做成的、用户没说可以，不算 done。别的事照常算。",
    `typed 是宿主查到的「打的字现在在哪」，可信。${view ? "screen_change 是宿主比对出的控件变化。" : ""}${until ? "done_sign 是 Agent 猜的做成标志，只作参考。" : ""}看不清、拿不准就选 unsure。`,
  ].join("\n");
  return {
    state,
    questions: {
      finished: {
        type: "choice",
        instructions,
        criteria: { done: "整件事都做完了，截图里看得到最终结果", not_yet: "还差步骤没做，或者只做了一部分", unsure: "看不出来" },
      },
    },
  };
}

/** 判「整件事做完了」到这个才收（实验里没做完的最高 0.39，做完的多在 0.9 以上）。 */
export const GOAL_SURE = 0.9;

/** 问题本身。view：宿主比出的界面变化（或做完后的整个窗口）。 */
export function doneQuestion({ app = "", acts, asked = "", facts = "", view = "" }) {
  const state = {
    task: `电脑操作 Agent 刚在「${app}」里做完 actions 里的这几步，截图是做完之后的窗口。`,
    app,
    actions: acts,
    ...(asked ? { user_request: asked } : {}),
    ...(facts ? { typed: facts } : {}),
    ...(view ? { screen_change: view.slice(0, 1800) } : {}),
  };
  const instructions = [
    "这几步想要的效果出现了吗？只看这几步本身该有的结果，用户整件事后面还有步骤不算没做成。",
    "只打字没发送：字要在该在的输入框里，打到了别的框（比如搜索框）或者哪里都没有，算没做成。",
    "打字后回车或点发送（发消息、加一条、提交）：要看到新增的那一条，输入框里不该还留着这些字；字还留在输入框里、只有以前就有的同样的字、或者带发送失败的标记，算没做成。搜索框回车后字留在框里是正常的，要看到搜索结果。",
    "点开会话 / 页面 / 面板 / 标签：要看到打开的正是要的那个。保存、发布、删除、上传：要看到成功的样子；还弹着确认框、报错、要登录或扫码、要密码或权限、页面空白，算没做成。画画：要看到画出来的形状。",
    `${facts ? "typed 是宿主查到的「打的字现在在哪」，可信。" : ""}${view ? "screen_change 是宿主比对出的控件变化。" : ""}确实看不出来就选 unsure。`,
  ].join("\n");
  return {
    state,
    questions: {
      done: {
        type: "choice",
        instructions,
        criteria: { done: "做成了：这几步该有的效果看得到", failed: "没做成：效果没出现，或者出错、被挡住、做到了别的地方", unsure: "看不出来" },
      },
    },
  };
}
