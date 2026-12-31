/**
 * 「调试剧本」在 Bot 模式里的剧本：一个 Bot 的模型选了调试剧本，它在自己的聊天、群聊、Bot 之间收到的消息都按这里回。
 * 演示 Bot 模式特有的东西：派活给别的 Bot 再等它交回、问题卡（ask_user）、视图卡（show_view）、文件卡（present）、
 * 记住一条记忆、密钥卡、等用户拍板（wait_for_user）、群聊里点名。出错、截断、长文、并行、连续这几样和 Agent 模式共用
 * （script.js 的 planStep）。
 *
 * Bot 会话里的「最新一条消息」不一定是用户打的字（script.js 的 readTurn 也收 Bot 之间的消息和卡片的回答）：
 * - 用户在 Bot 自己的聊天里打字：source.kind "user"，原文；
 * - 卡片的回答：source.kind "user-question-reply"，正文是 JSON（answer_to_pending_question / _view / _handoff）；
 * - Bot 之间、群聊、Qiao 自己的通知：source.kind "bot"，第一行是方括号里的头（qiao-bot 的 delivery.js headerFor），
 *   群聊的正文是一行行「名字: 话」（groups.js lineText），用户那行是「You: …」。
 *
 * 不 import script.js（它 import 这里）：要用的工具函数由 planStep 传进来（kit）。
 */

/** Qiao 的 Bot 会话才有的工具：有一个就当是 Bot 会话。 */
export const BOT_MARKERS = ["list_bots", "message_bot", "post_to_group"];

/** 关键词 → 场景（同 script.js 的 KEYWORDS，按这个顺序认）。shared 的那几个走 Agent 模式的剧本。 */
export const BOT_KEYWORDS = [
  ["帮助", "help"],
  ["出错", "error"],
  ["额度", "quota"],
  ["网络", "network"],
  ["截断", "cut"],
  ["派活", "delegate"],
  ["点名", "mention"],
  ["视图", "view"],
  ["表单", "form"],
  ["提问", "ask"],
  ["等待", "wait"],
  ["文件", "file"],
  ["记忆", "memory"],
  ["密钥", "secret"],
  ["并行", "parallel"],
  ["连续", "chain"],
  ["长文", "long"],
  ["抖动", "jitter"],
  // 浏览器（dsh-qiao-devmenu 的测试页，lib/browser-fixtures.js）：「查登录框」要排在「登录框」前面。
  ["查登录框", "frames"],
  ["登录框", "login-frame"],
  ["别站登录", "other-site"],
  ["分格", "otp-boxes"],
  ["逐格", "otp-slow"],
  ["上传必选", "upload-hint"],
];
/** 浏览器那几个场景。 */
export const BROWSER_SCENARIOS = new Set(["frames", "login-frame", "other-site", "otp-boxes", "otp-slow", "upload-hint"]);
export const SHARED_SCENARIOS = new Set(["error", "quota", "network", "cut", "parallel", "chain", "long", "jitter"]);

export const BOT_SCENARIO_LABEL = {
  full: "全流程",
  help: "帮助",
  delegate: "派活",
  mention: "点名",
  view: "视图",
  form: "表单",
  ask: "提问",
  wait: "等待",
  file: "文件",
  memory: "记忆",
  secret: "密钥",
  frames: "查登录框",
  "login-frame": "登录框",
  "other-site": "别站登录",
  "otp-boxes": "分格",
  "otp-slow": "逐格",
  "upload-hint": "上传必选",
  request: "接活",
  report: "交回",
  answer: "卡片回答",
  "group-bot": "群里被叫到",
  note: "通知",
};

/** 剧本问的问题，回答回来时靠问题原文认出是哪一个。 */
export const FULL_QUESTION = "演示快结束了：最后的回答想看哪种样子？";
export const ASK_QUESTION = "调试剧本的问题卡：你平时最常让 Bot 做哪几类事？";
export const VIEW_TITLE = "调试剧本 · 视图卡";
export const WAIT_QUESTION = "要不要接着演示下一步？";
export const SECRET_NAME = "QIAO_DEBUG_TOKEN";
/** 派出去的活：不带任何关键词，接活的 Bot 也是调试剧本时按「接活」回。 */
export const DELEGATE_MESSAGE = "调试剧本派来的一件小活：看看你工作文件夹里有哪些 Markdown 文件，挑一个读一读，回我一句话。";
/** 群里点名：同样不带关键词，也不 @ 回去（免得两个调试剧本来回叫）。 */
export const MENTION_ASK = "调试剧本点名：请回一句话，说说你现在在做什么。";

const USER_SENDER = "You";

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("");
}

/** IM 消息里 qiao-im 加的来源块不算用户的话。 */
function stripIm(text) {
  return text.replace(/<dsh_im_source>[\s\S]*?<\/dsh_im_source>/g, "").trim();
}

function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

/** 卡片回答的 JSON → `{ tool, question?, title?, picked }`；不是卡片回答时 null。 */
export function readCardAnswer(text) {
  const value = parseJson(text);
  if (value === null) return null;
  if (value.kind === "answer_to_pending_question") {
    const asked = Array.isArray(value.questions) ? value.questions[0] : undefined;
    const given = Array.isArray(value.answers) ? value.answers[0] : undefined;
    const picked = [...(Array.isArray(given?.selected) ? given.selected : []), ...(typeof given?.custom === "string" && given.custom.trim() !== "" ? [given.custom.trim()] : [])];
    return { tool: value.tool ?? "ask_user", question: asked?.question ?? "", picked };
  }
  if (value.kind === "answer_to_pending_view") {
    const shown = Array.isArray(value.views) ? value.views[0] : undefined;
    const given = Array.isArray(value.answers) ? value.answers[0] : undefined;
    const values = given?.values;
    let picked = [];
    if (Array.isArray(values?.selected)) picked = values.selected.map(String);
    else if (values !== null && typeof values === "object") picked = Object.entries(values).map(([key, val]) => `${key}=${typeof val === "object" ? JSON.stringify(val) : val}`);
    if (typeof given?.action === "string" && picked.length === 0) picked = [given.action];
    return { tool: "show_view", title: shown?.title ?? "", picked };
  }
  if (value.kind === "answer_to_pending_handoff") return { tool: value.tool ?? "browser_handoff", question: "", picked: [value.outcome ?? ""] };
  return null;
}

/**
 * 这一轮的起因是什么。
 * @param anchor - readTurn 的 anchor（最后一条用户、Bot、卡片回答消息）。
 * @returns `{ kind, text, from?, group?, answer?, header? }`，kind 是
 *   user（用户在 Bot 自己的聊天里打字，或 Bot 转来的「用户在看」的消息）、answer（卡片的回答）、request（别的 Bot 派来的活）、
 *   report（派出去的活交回来了）、group-user（群里用户说话）、group-bot（群里别的成员说话、点到自己）、note（Qiao 的其它通知）。
 */
export function readAnchor(anchor) {
  if (anchor === null || anchor === undefined) return { kind: "user", text: "" };
  const kind = anchor.source?.kind;
  const raw = textOf(anchor.content);
  if (kind === "user-question-reply") {
    const answer = readCardAnswer(raw);
    return answer === null ? { kind: "user", text: stripIm(raw) } : { kind: "answer", text: "", answer };
  }
  if (kind !== "bot") return { kind: "user", text: stripIm(raw) };
  const cut = raw.indexOf("\n");
  const header = cut < 0 ? raw : raw.slice(0, cut);
  const body = cut < 0 ? "" : raw.slice(cut + 1).trim();
  if (!header.startsWith("[")) return { kind: "user", text: stripIm(raw) };
  // Qiao 发现上一条回复停在输出上限，自己让它接着写（turns.js 的 retried）。
  if (/^\[Your last reply was cut off/.test(header)) return { kind: "cut-resume", text: "", header };
  const reply = /^\[Reply from (.+?)(?: ·|\])/.exec(header);
  if (reply) return { kind: "report", text: body, from: reply[1], header };
  if (/^\[Qiao · results/.test(header) || /replies to your post|done with the work you posted/.test(header)) {
    return { kind: "report", text: body, header };
  }
  const message = /^\[(?:Message|Task update) from (.+?)(?: ·|\])/.exec(header);
  if (message) {
    if (message[1] === USER_SENDER) return { kind: "user", text: stripIm(body), header };
    return { kind: "request", text: body, from: message[1], header };
  }
  const group = /^\[Group chat "(.+?)" · /.exec(header);
  if (group) {
    const lines = body.split("\n").map((line) => line.trim()).filter(Boolean);
    const last = lines.at(-1) ?? "";
    const said = /^(.+?)(?: \(the user's colleague, not the user\))?: ([\s\S]*)$/.exec(last);
    const speaker = said?.[1] ?? USER_SENDER;
    const words = said?.[2] ?? last;
    const fromUser = speaker === USER_SENDER || /\(the user's colleague, not the user\): /.test(last);
    return { kind: fromUser ? "group-user" : "group-bot", text: stripIm(words), from: speaker, group: group[1], header };
  }
  return { kind: "note", text: body, header };
}

/** 关键词 → 场景；没有关键词时 full。 */
export function pickBotScenario(text) {
  const value = typeof text === "string" ? text : "";
  for (const [word, id] of BOT_KEYWORDS) if (value.includes(word)) return id;
  return "full";
}

/** list_bots 的结果 → `{ bots: [{ name, self, debug }], rooms: [{ name, members: [{ name, self }] }] }`。 */
export function readRoster(text) {
  const bots = [];
  const rooms = [];
  for (const line of String(text ?? "").split("\n")) {
    const room = /^- "(.+?)" — members: (.*?)(?:; |$)/.exec(line);
    if (room) {
      const members = room[2].split(", ").map((entry) => {
        const self = / \(you\)/.test(entry);
        return { name: entry.replace(/ \((?:admin|you)\)/g, "").trim(), self };
      }).filter((member) => member.name !== "");
      rooms.push({ name: room[1], members });
      continue;
    }
    const bot = /^- (.+?)(?: \((.*?)\))?(?: — .*)?$/.exec(line);
    if (bot && !line.startsWith('- "')) {
      const tags = (bot[2] ?? "").split(", ");
      bots.push({ name: bot[1].trim(), self: tags.includes("you"), debug: tags.some((tag) => tag.includes("qiao-debug/")) });
    }
  }
  return { bots, rooms };
}

/** 派活找谁：模型也是调试剧本的优先（回得快、不花钱），其次第一个别的 Bot。 */
export function pickTeammate(roster) {
  const others = roster.bots.filter((bot) => !bot.self);
  return others.find((bot) => bot.debug) ?? others[0] ?? null;
}

function demoFile(stamp, dir) {
  return {
    md: `${dir}/bot-demo-${stamp}.md`,
    csv: `${dir}/bot-demo-${stamp}.csv`,
  };
}

function mdContent(stamp) {
  return [
    "# 调试剧本 · Bot 交付的演示文件",
    "",
    `生成时间：${stamp}`,
    "",
    "- 这个文件由「调试剧本」写入，用来查看 Bot 交付文件（present）的卡片。",
    "- 可以随时删掉整个 .qiao-debug 目录。",
    "",
  ].join("\n");
}

const CSV_CONTENT = ["月份,访问量,转化率", "9月,1200,3.1%", "10月,1680,3.6%", "11月,2150,4.2%", ""].join("\n");

const FULL_OPTIONS = [
  { label: "完整总结（推荐）", description: "用标题、列表、表格和代码块收尾，检查排版样式。" },
  { label: "简短一句", description: "只回一句话，看最短的结束样子。" },
];

const ASK_OPTIONS = [
  { label: "查资料", description: "搜网页、读文档、整理要点" },
  { label: "写东西", description: "周报、方案、PPT" },
  { label: "改代码" },
  { label: "盯着某件事", description: "定时检查、有变化再告诉我" },
];

/** 视图卡：几个数、一张图、一张表、一组选项（有选项，所以等用户回答）。 */
export function viewArgs() {
  return {
    title: VIEW_TITLE,
    view: {
      type: "stack",
      children: [
        { type: "text", text: "下面的数字都是**示例数据**，只用来看视图卡的样式。" },
        {
          type: "row",
          children: [
            { type: "metric", label: "本周访问", value: "2,150", tone: "good", caption: "比上周 +28%" },
            { type: "metric", label: "转化率", value: "4.2%", caption: "目标 5%" },
            { type: "metric", label: "退款", value: "3", tone: "warn" },
          ],
        },
        { type: "chart", kind: "bar", categories: ["9月", "10月", "11月"], series: [{ name: "访问量", values: [1200, 1680, 2150] }], caption: "示例：近三个月访问量" },
        { type: "table", columns: [{ key: "item", label: "项目" }, { key: "state", label: "状态" }], rows: [["首页改版", "已上线"], ["支付优化", "进行中"]] },
        { type: "options", id: "next", options: [{ label: "看起来不错" }, { label: "再演示一次", description: "换个场景继续" }] },
      ],
    },
  };
}

export const FORM_TITLE = "调试剧本 · 表单视图卡";

/**
 * 表单视图卡：几个开关、两组长选项、一个提交（12-05 Windows 上选项横排伸出卡片的那种）。
 * 选项每个不超过 14 个字、不超过 4 个，deep-view 会横排成分段器；加起来比卡片宽，看放不下时怎么排。
 */
export function formViewArgs() {
  return {
    title: FORM_TITLE,
    view: {
      type: "stack",
      children: [
        { type: "text", text: "**这几项用途，对得上的打开，对不上的关掉**（关掉的我从正文删掉，不改写成别的）" },
        { type: "toggle", id: "copy", label: "文案初稿（商店说明、更新说明）", value: true },
        { type: "toggle", id: "logs", label: "报错和日志贴进去让它解释", value: true },
        { type: "toggle", id: "names", label: "起名：给一批候选我来筛", value: true },
        { type: "choice", id: "review", label: "正文还有「回差评、跟审核沟通」，预设你收到过差评、跟审核打过交道", options: [{ label: "都真发生过" }, { label: "有审核往来，没收到过差评" }, { label: "都没有，这句得改" }] },
        { type: "choice", id: "shots", label: "图 3/4/5/6 的截图（报错、起名候选、聊天记录、客服回复）你能给吗", options: [{ label: "能，全给" }, { label: "只给其中几张，缺的换文字卡" }, { label: "给不了，全换文字卡" }] },
        { type: "submit", id: "send", label: "就这样" },
      ],
    },
  };
}

const HELP_TEXT = [
  "## 调试剧本（Bot 模式）怎么用",
  "",
  "在 Bot 的设置里把模型选成「调试剧本」，然后给它发消息。消息里带下面的关键词会换场景（同时带几个时，取表里靠前的那个）：",
  "",
  "| 关键词 | 场景 |",
  "| --- | --- |",
  "| （不带） | 全流程：思考 → 找文件、读文件 → 写文件并交给你（文件卡）→ 问题卡 → 排版丰富的回答 |",
  "| 派活 | 查团队，把一件小活交给别的 Bot（优先也是调试剧本的），等它交回再告诉你 |",
  "| 点名 | 群聊里 @ 另一个成员，叫它回一句 |",
  "| 视图 | 一张视图卡：数字、柱状图、表格、选项 |",
  "| 表单 | 一张表单视图卡：开关、长选项、提交 |",
  "| 提问 | 一张多选问题卡，可以自己填 |",
  "| 等待 | 先挂起任务（wait_for_user），再在回复里问你 |",
  "| 文件 | 写一个 Markdown 和一个 CSV，交给你 |",
  "| 记忆 | 往这个 Bot 自己的记忆里记一条测试记忆 |",
  "| 密钥 | 弹一张密钥卡（随便填或取消） |",
  "| 出错 / 额度 / 网络 | 三种出错 |",
  "| 截断 | 说到一半达到输出上限，发「继续」接着写 |",
  "| 并行 / 连续 / 长文 / 抖动 | 同 Agent 模式 |",
  "| 登录框 | 打开测试页：同一网站的跨域登录框，Qiao 应该自己弹密码卡（模拟 App Store Connect 里的 Apple 登录框） |",
  "| 别站登录 | 打开测试页：别的网站嵌入的登录框，应该不弹卡、读页面也不提内嵌登录框 |",
  "| 分格 / 逐格 | 打开测试页：6 个单字格子的验证码（会 / 不会自动跳格），再弹验证码卡 |",
  "| 上传必选 | 打开测试页：不先选「使用场景」就上传，看报错里有没有页面的提示；选好再传一次 |",
  "| 查登录框 | 读一遍浏览器当前的页面，说跨域 iframe、内嵌登录框那几行 |",
  "| 帮助 | 就是这段说明 |",
  "",
  "任何消息里加上「快速」，节奏快四倍。别的 Bot 派来的活、群里被点到名、派出去的活交回来，调试剧本也会自己接着回。",
  "",
  "写文件只写在工作文件夹的 `.qiao-debug/` 里；不联网，不消耗用量。记下的记忆在 Bot 换回别的模型时自动删掉，聊天也从新的一段重新开始；密钥是真的存下来的，看完可以在 Bot 的密钥里删掉。",
].join("\n");

const step = (reasoning, text, calls = []) => ({ reasoning, text, calls });
const called = (turn, name) => turn.calls.find((call) => call.name === name);
const resultText = (turn, call) => (call === undefined ? undefined : turn.results.get(call.id));

/** 全流程（Bot 版）。 */
function fullStep(turn, offered, deps, kit) {
  const order = ["glob", "read", "write", "present", "ask_user"].filter((name) => offered.has(name));
  const done = new Set(turn.calls.map((call) => call.name));
  const next = turn.steps < kit.maxSteps ? order.find((name) => !done.has(name) && !(name === "present" && !done.has("write"))) : undefined;
  const first = turn.steps === 0;
  const intro = first
    ? "用户在 Bot 的聊天里发来一条消息，调试剧本按「全流程」演示：先看工作文件夹，写一个文件交给用户，再弹一张问题卡，用户回答后用一段排版丰富的回答收尾。"
    : null;
  switch (next) {
    case "glob":
      return step(intro, "好的，我把 Bot 的一轮完整走一遍：先看看工作文件夹里有什么。", [{ name: "glob", args: { pattern: "*.md" } }]);
    case "read": {
      const glob = resultText(turn, called(turn, "glob"));
      const target = kit.pickReadTarget(glob?.isError ? "" : glob?.text) ?? "README.md";
      return step(intro, first ? "好的，我先读一份说明文档。" : "", [{ name: "read", args: { file_path: target, limit: 40 } }]);
    }
    case "write": {
      const stamp = kit.stampOf(deps.now());
      return step(intro, "写一份演示文件给你。", [{ name: "write", args: { file_path: demoFile(stamp, kit.demoDir).md, content: mdContent(stamp) } }]);
    }
    case "present":
      return step(null, "", [{ name: "present", args: { files: [{ path: called(turn, "write").args.file_path }] } }]);
    case "ask_user":
      return step(intro, "文件在上面。最后问你一个问题：", [{ name: "ask_user", args: { question: FULL_QUESTION, detail: "调试剧本 · 问题卡", options: FULL_OPTIONS } }]);
    default:
      return fullFinal(null, turn, kit);
  }
}

/** 全流程的结尾：问题卡回答回来以后（choice），或者没有问题卡可用时直接收尾。 */
function fullFinal(choice, turn, kit) {
  if (choice !== null && choice.startsWith("简短一句")) return step(null, "好的，演示到此结束。");
  const lines = [
    "## 调试剧本：Bot 全流程演示完成",
    "",
    choice === null ? "这一轮走过的环节：" : `你选了「${choice}」。前面走过的环节：`,
    "",
    "- **思考**：开头一段推理",
    "- **工具**：找文件、读文件收成一组，写文件后用 `present` 交给你",
    "- **问题卡**：`ask_user` 的选项卡片",
    "",
    "### 接下来可以试",
    "",
    "1. 发「派活」，看 Bot 之间交接和交回",
    "2. 发「视图」「提问」「文件」「记忆」「密钥」，看各种卡片",
    "3. 在群聊里发「点名」，看成员之间 @ 来 @ 去",
    "4. 发「出错」「额度」「网络」「截断」，看出错的样子",
    "",
    "| 场景 | 关键词 | 结束方式 |",
    "| --- | --- | --- |",
    "| 全流程 | （默认） | 问题卡 → 回答 |",
    "| 派活 | 派活 | 等别的 Bot 交回 |",
    "| 视图 | 视图 | 视图卡 → 回答 |",
    "| 出错 | 出错 / 额度 / 网络 | 出错 |",
    "",
    "```js",
    "// 调试剧本怎么决定下一步：看这一轮已经调过哪些工具",
    "const next = order.find((name) => !done.has(name)) ?? \"answer\";",
    "```",
  ];
  if (kit.toolSummary && turn.calls.length > 0) lines.splice(7, 0, `- **这一步**：${kit.toolSummary(turn)}`);
  return step(choice === null ? null : "用户在问题卡上做了选择，用一段排版丰富的回答收尾。", lines.join("\n"));
}

/** 派活：查团队 → message_bot → 说一句已交出。 */
function delegateStep(turn, offered) {
  const list = called(turn, "list_bots");
  if (list === undefined && offered.has("list_bots")) {
    return step("这次演示派活：先查团队里有谁，再把一件小活交给另一个 Bot，等它交回来。", "我先看看团队里谁有空。", [{ name: "list_bots", args: {} }]);
  }
  const sent = called(turn, "message_bot");
  if (sent === undefined) {
    const roster = readRoster(resultText(turn, list)?.text);
    const mate = pickTeammate(roster);
    if (mate === null || !offered.has("message_bot")) {
      return step(null, "团队里没有别的 Bot，派不了活。先新建一个 Bot（模型选「调试剧本」最方便），再发一次「派活」。");
    }
    return step(null, `这件事交给 ${mate.name}。`, [{
      name: "message_bot",
      args: {
        to: mate.name,
        message: DELEGATE_MESSAGE,
        done_when: "一句话，说看了哪些文件",
        goal: "演示 Bot 之间派活和交回",
        limit_min: 15,
      },
    }]);
  }
  const result = resultText(turn, sent);
  if (result?.isError) return step(null, `没派出去：${result.text.slice(0, 200)}`);
  return step(null, `已经交给 ${sent.args.to} 了，它做完我再告诉你。`);
}

/** 别的 Bot 派来的活：连着看两个地方，再回一句（这句话由 Qiao 送回派活的 Bot）。 */
function requestStep(turn, offered, from, kit) {
  const plan = [];
  if (offered.has("glob")) plan.push({ name: "glob", args: { pattern: "*.md" } });
  if (offered.has("read")) plan.push({ name: "read", args: null });
  if (turn.steps < plan.length) {
    const call = plan[turn.steps];
    if (call.name === "read") {
      const glob = resultText(turn, called(turn, "glob"));
      call.args = { file_path: kit.pickReadTarget(glob?.isError ? "" : glob?.text) ?? "README.md", limit: 30 };
    }
    return step(turn.steps === 0 ? `${from} 派来一件活：看看工作文件夹里的 Markdown 文件。连着看两个地方，再回一句。` : null, turn.steps === 0 ? "收到，我看一下。" : "", [call]);
  }
  const read = called(turn, "read");
  const glob = resultText(turn, called(turn, "glob"));
  const count = glob === undefined || glob.isError ? 0 : glob.text.split("\n").filter((line) => /\.md$/i.test(line.trim())).length;
  const file = read === undefined ? "" : `，读了 \`${read.args.file_path}\``;
  return step(null, `（调试剧本）${from} 交来的活做完了：工作文件夹里有 ${count} 个 Markdown 文件${file}。`);
}

/** 派出去的活交回来了。 */
function reportStep(seen) {
  const who = seen.from ?? "成员";
  const quote = seen.text.split("\n").filter(Boolean).slice(0, 6).map((line) => `> ${line.slice(0, 200)}`).join("\n");
  return step(null, [`${who} 交回来了：`, "", quote || "> （没有内容）", "", "派活演示到这里结束。"].join("\n"));
}

/** 群里点名：查团队找到这个群的成员，@ 一个别的成员。 */
function mentionStep(turn, offered, seen) {
  if (seen.group === undefined) return step(null, "「点名」要在群聊里发：把我拉进一个有别的成员的群，在群里发「点名」。");
  const list = called(turn, "list_bots");
  if (list === undefined && offered.has("list_bots")) {
    return step("这次演示群里点名：先查这个群里有谁，再 @ 一个别的成员。", "", [{ name: "list_bots", args: {} }]);
  }
  const roster = readRoster(resultText(turn, list)?.text);
  const room = roster.rooms.find((entry) => entry.name === seen.group);
  const other = room?.members.find((member) => !member.self);
  if (other === undefined) return step(null, "这个群里只有我一个成员，点不了名。再拉一个 Bot 进来试试。");
  return step(null, `@${other.name} ${MENTION_ASK}`);
}

function memoryStep(turn, offered) {
  const saved = called(turn, "remember");
  if (saved === undefined && offered.has("remember")) {
    return step(null, "我记一条测试记忆。", [{ name: "remember", args: { text: "调试剧本的测试记忆：这条只用来看「已记住」的样子，可以删掉", scope: "own" } }]);
  }
  const result = resultText(turn, saved);
  if (saved === undefined) return step(null, "这次请求里没有 remember 工具，记不了。");
  return step(null, result?.isError ? `没记上：${result.text.slice(0, 200)}` : "记好了。到这个 Bot 的「记忆」里能看到，也可以删掉。");
}

function fileStep(turn, offered, deps, kit) {
  const writes = turn.calls.filter((call) => call.name === "write");
  if (writes.length === 0 && offered.has("write")) {
    const stamp = kit.stampOf(deps.now());
    const paths = demoFile(stamp, kit.demoDir);
    return step("这次演示交付文件：同时写一个 Markdown 和一个 CSV，再用 present 交给用户。", "写两个文件给你。", [
      { name: "write", args: { file_path: paths.md, content: mdContent(stamp) } },
      { name: "write", args: { file_path: paths.csv, content: CSV_CONTENT } },
    ]);
  }
  if (writes.length > 0 && called(turn, "present") === undefined && offered.has("present")) {
    return step(null, "", [{ name: "present", args: { files: writes.map((call) => ({ path: call.args.file_path })) } }]);
  }
  return step(null, writes.length === 0 ? "这次请求里没有写文件的工具。" : "两个文件都交给你了，点开看看。");
}

//#region 浏览器（测试页在 dsh-qiao-devmenu：lib/browser-fixtures.js）
/** 测试页的地址：调试菜单起服务时写进 QIAO_DEV_BROWSER_BASE；没开调试菜单时照默认端口猜。 */
export function fixtureUrl(path, env = process.env) {
  const base = typeof env?.QIAO_DEV_BROWSER_BASE === "string" && env.QIAO_DEV_BROWSER_BASE !== "" ? env.QIAO_DEV_BROWSER_BASE : "http://127.0.0.1:5190";
  return `${base}/__qiao_dev/browser/${path}`;
}
/** 别的网站：同一个端口换成 localhost（登录框 frame 还是 127.0.0.1 的）。 */
export const otherSite = (url) => url.replace("//127.0.0.1:", "//localhost:");
export const UPLOAD_DEMO = `.qiao-debug/upload-demo.txt`;
/** 卡没要成（工具报错）时的那句：带上原话；页面读不到跨域 iframe 多半是外壳还是旧的。 */
function cardFailed(turn, call) {
  const result = resultText(turn, call);
  if (!result?.isError && !/There is no|could not|没找到|页面上没有|没能/.test(result?.text ?? "")) return null;
  return ["✗ 手动要卡也没成：", quoteLines([String(result?.text ?? "没有结果").slice(0, 300)]), "", "页面读到「iframe (跨域，读不到内容)」这种旧写法时，是 Qiao 外壳还没更新到能进跨域 frame 的版本，要重新编预览版。"].join("\n");
}
const callsOf = (turn, name) => turn.calls.filter((call) => call.name === name);
const firstLines = (text, pattern, max = 6) => String(text ?? "").split("\n").filter((line) => pattern.test(line)).slice(0, max);
const quoteLines = (lines) => (lines.length === 0 ? "（没有）" : lines.map((line) => `> ${line.trim()}`).join("\n"));

/** 一个浏览器场景的这一步：打开测试页，再做这个场景要看的那件事，最后说该看到什么。 */
export function browserStep(scenario, turn, offered, env = process.env) {
  if (!offered.has("browser_tab_open")) return step(null, "这次请求里没有浏览器工具。");
  const open = called(turn, "browser_tab_open");
  const openWith = (url, what) => step(`这次演示浏览器：${what}`, `打开测试页：${what}。`, [{ name: "browser_tab_open", args: { url } }]);
  switch (scenario) {
    case "login-frame": {
      if (open === undefined) return openWith(fixtureUrl("login", env), "同一网站的跨域登录框");
      const card = called(turn, "browser_tab_credential");
      if (card === undefined && offered.has("browser_tab_credential")) {
        return step(null, "✗ Qiao 没有自己弹出密码卡（应该弹的）。我手动要一张，看能不能填进 iframe 里的框：", [{ name: "browser_tab_credential", args: { kind: "password", note: "调试剧本：随便填一个账号和密码" } }]);
      }
      if (card === undefined) return step(null, "这次请求里没有密码卡工具（browser_tab_credential 只在 Bot 自己的聊天里有）。");
      return step(null, cardFailed(turn, card) ?? "密码卡在上面（手动要的）。");
    }
    case "other-site": {
      if (open === undefined) return openWith(otherSite(fixtureUrl("other", env)), "别的网站嵌入的登录框");
      const look = called(turn, "browser_tab_observe");
      if (look === undefined) return step(null, "", [{ name: "browser_tab_observe", args: {} }]);
      const text = resultText(turn, look)?.text ?? "";
      const leak = /登录框在内嵌|🔑/.test(text);
      return step(null, [
        leak ? "✗ 读页面时提到了内嵌的登录框（不该提）：" : "✓ 没有弹密码卡，读页面也没提内嵌的登录框。",
        "",
        quoteLines(firstLines(text, /iframe|🔑|登录框/)),
      ].join("\n"));
    }
    case "otp-boxes":
    case "otp-slow": {
      const slow = scenario === "otp-slow";
      if (open === undefined) return openWith(fixtureUrl(`otp?advance=${slow ? 0 : 1}`, env), slow ? "不会自动跳格的 6 格验证码" : "会自动跳格的 6 格验证码");
      const card = called(turn, "browser_tab_credential");
      if (card === undefined && offered.has("browser_tab_credential")) {
        return step(null, "要验证码了：", [{ name: "browser_tab_credential", args: { kind: "code", note: "调试剧本：随便填 6 位数字" } }]);
      }
      if (card === undefined) return step(null, "这次请求里没有密码卡工具（browser_tab_credential 只在 Bot 自己的聊天里有）。");
      return step(null, cardFailed(turn, card) ?? "验证码卡在上面。");
    }
    case "upload-hint": {
      const writes = callsOf(turn, "write");
      if (writes.length === 0 && offered.has("write")) {
        return step("这次演示上传前的必选项：先写一个要传的文件，打开测试页，不选「使用场景」就传。", "", [{ name: "write", args: { file_path: UPLOAD_DEMO, content: "调试剧本的上传测试文件，可以删掉。\n" } }]);
      }
      if (open === undefined) return openWith(fixtureUrl("upload", env), "上传前要先选「使用场景」");
      const uploads = callsOf(turn, "browser_tab_act").filter((call) => call.args?.action === "upload");
      if (uploads.length === 0) return step(null, "先不选使用场景，直接传：", [{ name: "browser_tab_act", args: { action: "upload", files: [UPLOAD_DEMO], text: "点击上传" } }]);
      const picks = callsOf(turn, "browser_tab_act").filter((call) => call.args?.action === "click");
      if (picks.length === 0) return step(null, "", [{ name: "browser_tab_act", args: { action: "click", text: "仅测试" } }]);
      if (uploads.length === 1) return step(null, "选好「仅测试」，再传一次：", [{ name: "browser_tab_act", args: { action: "upload", files: [UPLOAD_DEMO], text: "点击上传" } }]);
      const first = resultText(turn, uploads[0])?.text ?? "";
      const second = resultText(turn, uploads[1]);
      return step(null, [
        /请先选择使用场景/.test(first) ? "✓ 第一次的报错带上了页面的提示：" : "✗ 第一次的报错里没有「请先选择使用场景」：",
        quoteLines([first.slice(0, 300)]),
        "",
        second && !second.isError ? "✓ 选好再传，传上去了。" : `✗ 选好再传还是没成：${(second?.text ?? "没有结果").slice(0, 200)}`,
      ].join("\n"));
    }
    case "frames":
    default: {
      const look = called(turn, "browser_tab_observe");
      if (look === undefined) return step(null, "", [{ name: "browser_tab_observe", args: {} }]);
      const text = resultText(turn, look)?.text ?? "";
      return step(null, ["浏览器当前页面里和跨域 iframe、登录框有关的几行：", "", quoteLines(firstLines(text, /^url:|iframe|🔑|登录框/, 10))].join("\n"));
    }
  }
}
//#endregion

function waitStep(turn, offered) {
  if (called(turn, "wait_for_user") === undefined && offered.has("wait_for_user")) {
    return step("这次演示等用户拍板：先用 wait_for_user 把任务挂起，再在回复里问。", "", [{ name: "wait_for_user", args: { question: WAIT_QUESTION } }]);
  }
  return step(null, `我先停在这儿：${WAIT_QUESTION}回我「要」或「不要」就行。`);
}

/** 卡片的回答回来了。 */
function answerStep(seen, turn, kit) {
  const { answer } = seen;
  const picked = answer.picked.filter(Boolean);
  const said = picked.length > 0 ? picked.join("、") : "（什么也没选）";
  if (answer.tool === "ask_user" && answer.question === FULL_QUESTION) return fullFinal(picked[0] ?? "", turn, kit);
  if (answer.tool === "show_view") return step(null, `你在视图卡里选了「${said}」。视图卡演示到这里结束。`);
  if (answer.tool === "ask_user") return step(null, `你选了：${said}。问题卡演示到这里结束。`);
  return step(null, `（调试剧本）收到卡片的回答：${said}。`);
}

/**
 * Bot 会话的这一步。
 * @param turn - script.js 的 readTurn。
 * @param offered - 这次给的工具名。
 * @param deps - `{ now }`。
 * @param kit - script.js 的工具：`{ pickReadTarget, stampOf, toolSummary, demoDir, maxSteps }`。
 * @returns `{ scenario, fast, step }`，step 为 null 时 scenario 是共用场景（script.js 自己演）。
 */
export function planBotStep(turn, offered, deps, kit) {
  const seen = readAnchor(turn.anchor);
  const fast = seen.text.includes("快速");
  const label = (scenario, value) => ({ scenario, fast, step: value });
  switch (seen.kind) {
    case "answer":
      return label("answer", answerStep(seen, turn, kit));
    case "request":
      return label("request", requestStep(turn, offered, seen.from, kit));
    case "report":
      return label("report", reportStep(seen));
    case "group-bot":
      return label("group-bot", step(null, `收到 ${seen.from} 的消息。我是调试剧本，这边一切正常。`));
    case "cut-resume":
      return label("cut", step(null, kit.cutResume));
    case "note":
      return label("note", step(null, `（调试剧本）收到通知：${seen.header.slice(1, -1)}`));
    default:
      break;
  }
  const scenario = pickBotScenario(seen.text);
  if (SHARED_SCENARIOS.has(scenario)) return { scenario, fast, step: null, text: seen.text };
  switch (scenario) {
    case "help":
      return label(scenario, step(null, HELP_TEXT));
    case "delegate":
      return label(scenario, delegateStep(turn, offered));
    case "mention":
      return label(scenario, mentionStep(turn, offered, seen));
    case "view":
      if (!offered.has("show_view")) return label(scenario, step(null, "这次请求里没有 show_view 工具（群聊里不能发视图卡）。"));
      if (called(turn, "show_view") === undefined) return label(scenario, step("这次演示视图卡：数字、柱状图、表格和一组选项，用户选了以后再回。", "这是一张视图卡：", [{ name: "show_view", args: viewArgs() }]));
      return label(scenario, step(null, "视图卡在上面。"));
    case "form":
      if (!offered.has("show_view")) return label(scenario, step(null, "这次请求里没有 show_view 工具（群聊里不能发视图卡）。"));
      if (called(turn, "show_view") === undefined) return label(scenario, step(null, "几处要你定一下：", [{ name: "show_view", args: formViewArgs() }]));
      return label(scenario, step(null, "表单卡在上面。"));
    case "ask":
      if (!offered.has("ask_user")) return label(scenario, step(null, "这次请求里没有 ask_user 工具。"));
      if (called(turn, "ask_user") === undefined) {
        return label(scenario, step(null, "问你一个问题：", [{ name: "ask_user", args: { question: ASK_QUESTION, detail: "可以多选，也可以自己写", options: ASK_OPTIONS, multiSelect: true, allowCustom: true } }]));
      }
      return label(scenario, step(null, "问题卡在上面。"));
    case "wait":
      return label(scenario, waitStep(turn, offered));
    case "file":
      return label(scenario, fileStep(turn, offered, deps, kit));
    case "memory":
      return label(scenario, memoryStep(turn, offered));
    case "frames":
    case "login-frame":
    case "other-site":
    case "otp-boxes":
    case "otp-slow":
    case "upload-hint":
      return label(scenario, browserStep(scenario, turn, offered));
    case "secret":
      if (!offered.has("request_secret")) return label(scenario, step(null, "这次请求里没有 request_secret 工具（群聊里不能发密钥卡）。"));
      if (called(turn, "request_secret") === undefined) {
        return label(scenario, step(null, "需要一个密钥：", [{ name: "request_secret", args: { name: SECRET_NAME, purpose: "调试剧本：演示密钥卡，随便填或取消都行" } }]));
      }
      return label(scenario, step(null, `${SECRET_NAME} 的结果：${resultText(turn, called(turn, "request_secret"))?.text?.slice(0, 200) ?? "没有结果"}`));
    default:
      return label("full", fullStep(turn, offered, deps, kit));
  }
}
