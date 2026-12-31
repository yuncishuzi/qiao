/**
 * 「调试剧本」的剧本：看这次请求（整段对话 + dsh 提供的工具），决定这一步说什么、调什么工具，再按真实模型的节奏
 * 流式吐出 dsh 的 StreamChunk。不存跨请求的状态：下一步由「最后一条用户消息之后已经调用过哪些工具」算出来
 * （唯一的例外是出错场景记着哪条消息已经失败过一次，见 run 的 `memory`）。
 *
 * 只用 Node 标准库，不 import dsh：单元测试直接跑（scripts/devchat/devchat.test.mjs）。
 * Bot 模式（Qiao 的 Bot 会话，工具里有 list_bots 等）的剧本在 bot.js。
 */

import { BOT_MARKERS, BOT_SCENARIO_LABEL, planBotStep } from "./bot.js";

export const PROVIDER = "qiao-debug";
export const MODEL = "script";
export const MODEL_NAME = "调试剧本";
export const PROVIDER_NAME = "调试";
export const CONTEXT_WINDOW = 131_072;
export const MAX_OUTPUT_TOKENS = 8192;
/** 剧本只往工作区的这个目录里写。 */
export const DEMO_DIR = ".qiao-debug";

/** 关键词 → 场景，按这个顺序认（一条消息里有几个关键词时取最前面的）。「快速」是另外的开关。 */
export const KEYWORDS = [
  ["帮助", "help"],
  ["出错", "error"],
  ["额度", "quota"],
  ["网络", "network"],
  ["截断", "cut"],
  ["并行", "parallel"],
  ["连续", "chain"],
  ["长文", "long"],
  ["抖动", "jitter"],
  ["工作台", "workbench"],
];
export const FAST_WORD = "快速";
export const FAST_FACTOR = 4;

const SCENARIO_LABEL = {
  full: "全流程",
  help: "帮助",
  error: "出错",
  quota: "额度",
  network: "网络",
  cut: "截断",
  parallel: "并行",
  chain: "连续",
  long: "长文",
  jitter: "抖动",
  workbench: "工作台",
};

/** 全流程按这个顺序每步调一个工具；dsh 没提供的跳过。 */
export const FULL_TOOLS = ["glob", "read", "grep", "bash", "write", "edit", "ask_user_question"];
/** 「并行」一步里同时调的工具。 */
export const PARALLEL_TOOLS = ["glob", "grep", "read"];
/**
 * 「连续」：一步一个工具、中间不说话，连着调几次（dsh 把它们收进同一组「执行工具 N 次」；全流程每步前都有一句话，
 * 每组只有 1 次，用户 12-03 要看多次调用折叠的样子）。都是只读的，不会弹批准。
 */
export const CHAIN_CALLS = [
  { name: "glob", args: { pattern: "*.md" } },
  { name: "grep", args: { pattern: "^#{1,2} ", glob: "*.md" } },
  { name: "read", args: { file_path: "README.md", limit: 40 } },
  { name: "glob", args: { pattern: "**/*.json" } },
  { name: "grep", args: { pattern: "TODO" } },
  { name: "read", args: { file_path: "package.json", limit: 40 } },
];
/** 一轮里最多走这么多步，之后直接收尾（防止工具一直失败时绕圈）。 */
const MAX_STEPS = 12;

/** 节奏（毫秒）：首字前、正文每块、思考每块、工具调用前、工具参数每块。 */
export const PACE = {
  first: 450,
  text: [30, 50],
  textChunk: [2, 6],
  reasoning: [16, 30],
  reasoningChunk: [3, 8],
  beforeTool: 320,
  args: [10, 18],
  argsChunk: [8, 16],
};

/**
 * @param text - 最新一条用户消息。
 * @returns `{ scenario, fast }`；没有关键词时是默认的 full。
 */
export function pickScenario(text) {
  const value = typeof text === "string" ? text : "";
  let scenario = "full";
  for (const [word, id] of KEYWORDS) {
    if (value.includes(word)) {
      scenario = id;
      break;
    }
  }
  return { scenario, fast: value.includes(FAST_WORD) };
}

function blocksText(content, type = "text") {
  if (typeof content === "string") return type === "text" ? content : "";
  if (!Array.isArray(content)) return "";
  return content.filter((block) => block?.type === type && typeof block.text === "string").map((block) => block.text).join("");
}

/**
 * 这一轮的起因：用户本人发的消息；Bot 模式里还有别的 Bot、群聊、Qiao 转来的消息（source.kind "bot"）和卡片的回答
 * （"user-question-reply"）。不算插件以 user 身份插进来的上下文（Qiao 的回合说明等），也不算「继续生成」发的空消息。
 */
const INPUT_KINDS = new Set(["user", "bot", "user-question-reply"]);
function isUserInput(message) {
  if (message?.role !== "user") return false;
  if (message.source !== undefined && !INPUT_KINDS.has(message.source?.kind)) return false;
  return true;
}

function parseArgs(raw) {
  if (typeof raw !== "string") return {};
  try {
    const value = JSON.parse(raw);
    return value !== null && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/**
 * 这一轮：最后一条用户消息（有字的）和它之后的东西。
 * @returns `{ anchor, text, previousText, calls, results, steps, continued, earlier }`：previousText 是这条消息之前最后一条助手消息的正文，calls 是之后助手调过的工具（按顺序），results 按
 *   callId 放工具结果文字，steps 是之后的助手消息数，continued 表示之后又来过空的用户消息（「继续生成」），earlier 是
 *   这条消息之前有没有助手消息（多轮对话，用量里算缓存命中）。
 */
export function readTurn(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let at = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    if (isUserInput(list[i]) && blocksText(list[i].content).trim() !== "") {
      at = i;
      break;
    }
  }
  const anchor = at >= 0 ? list[at] : null;
  const after = list.slice(at + 1);
  const calls = [];
  const results = new Map();
  let steps = 0;
  let continued = false;
  for (const message of after) {
    if (message?.role === "assistant") {
      steps += 1;
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (block?.type === "tool-call") calls.push({ id: block.id, name: block.name, args: parseArgs(block.arguments) });
      }
    } else if (message?.role === "tool") {
      results.set(message.toolCallId, { text: blocksText(message.content), isError: message.isError === true });
    } else if (message?.role === "user" && (isUserInput(message) || message.source?.kind === "retry")) {
      // 「继续生成」：dsh 记一条空的 retry 消息再跑一次。
      continued = true;
    }
  }
  const previous = list.slice(0, Math.max(at, 0)).findLast((message) => message?.role === "assistant");
  return {
    anchor,
    text: anchor === null ? "" : blocksText(anchor.content),
    previousText: previous === undefined ? "" : blocksText(previous.content),
    calls,
    results,
    steps,
    continued,
    earlier: list.slice(0, Math.max(at, 0)).some((message) => message?.role === "assistant"),
  };
}

/** dsh 这次提供的工具名。 */
export function offeredTools(tools) {
  return new Set((Array.isArray(tools) ? tools : []).map((tool) => tool?.name).filter((name) => typeof name === "string"));
}

/** glob 的结果里挑一个要读的文件：README 优先，其次层级最浅的；跳过 node_modules / .git。 */
export function pickReadTarget(globText) {
  const paths = String(globText ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^[<[(]/.test(line) && !/\s{2,}/.test(line) && /\.[A-Za-z0-9]{1,8}$/.test(line))
    .filter((line) => !/(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(line));
  if (paths.length === 0) return null;
  const depth = (path) => path.split(/[\\/]/).length;
  const readme = paths.filter((path) => /(^|[\\/])readme\.[a-z]+$/i.test(path)).sort((a, b) => depth(a) - depth(b));
  if (readme.length > 0) return readme[0];
  return [...paths].sort((a, b) => depth(a) - depth(b) || a.length - b.length)[0];
}

function stampOf(ms) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
}

export const DRAFT_LINE = "状态：草稿";
export const EDITED_LINE = "状态：已由调试剧本修改";

function demoContent(stamp) {
  return [
    "# 调试剧本的演示文件",
    "",
    `生成时间：${stamp}`,
    "",
    DRAFT_LINE,
    "",
    "- 这个文件由「调试剧本」写入，用来查看写文件和改文件的差异视图。",
    "- 可以随时删掉整个 .qiao-debug 目录。",
    "",
  ].join("\n");
}

const ASK_OPTIONS = [
  { label: "完整总结（推荐）", description: "用标题、列表、表格和代码块收尾，检查排版样式。" },
  { label: "简短一句", description: "只回一句话，看最短的结束样子。" },
  { label: "换个话题", description: "随便选一个，结果都会照常收尾。" },
];

function askArgs() {
  return {
    questions: [{
      id: "ending",
      header: "收尾方式",
      question: "演示快结束了：最后的回答想看哪种样子？",
      options: ASK_OPTIONS,
      multi_select: false,
    }],
  };
}

/** ask_user_question 的结果里选了什么（结果是 JSON：{ answers: [{ id, selected, custom }] }）。 */
export function answerOf(text) {
  try {
    const value = JSON.parse(text);
    const answer = Array.isArray(value?.answers) ? value.answers[0] : undefined;
    if (typeof answer?.custom === "string" && answer.custom.trim() !== "") return answer.custom.trim();
    if (Array.isArray(answer?.selected) && typeof answer.selected[0] === "string") return answer.selected[0];
  } catch {}
  return null;
}

const TOOL_LABEL = {
  glob: "按名字找文件",
  read: "读文件",
  grep: "搜内容",
  bash: "跑命令",
  write: "写文件",
  edit: "改文件",
  ask_user_question: "提问",
};

/** 一步全流程工具调用：前面一句话，有的带一句思考。 */
function fullToolStep(name, turn, deps) {
  const done = (tool) => turn.calls.find((call) => call.name === tool);
  const resultOf = (call) => (call === undefined ? undefined : turn.results.get(call.id));
  const glob = done("glob");
  const readTarget = pickReadTarget(resultOf(glob)?.isError ? "" : resultOf(glob)?.text) ?? "README.md";
  const read = done("read");
  switch (name) {
    case "glob":
      return { reasoning: null, text: "先看看工作区里有哪些 Markdown 文件。", calls: [{ name, args: { pattern: "*.md" } }] };
    // 读文件、搜内容紧跟在找文件后面、中间不说话：这三次调用收成一组「执行工具 3 次」（用户 12-03：全流程里也要看到
    // 多次调用折叠的样子，不只「连续」场景）。
    case "read":
      return { reasoning: null, text: "", calls: [{ name, args: { file_path: readTarget, limit: 60 } }] };
    case "grep": {
      const path = read?.args?.file_path;
      return { reasoning: null, text: "", calls: [{ name, args: path ? { pattern: "^#{1,3} ", path } : { pattern: "TODO" } }] };
    }
    case "bash":
      return {
        reasoning: "接下来跑一条无害的命令，看命令行的卡片；按权限模式，这一步可能先要你批准。",
        text: "跑一条只打印文字、列出目录的命令。",
        calls: [{ name, args: { description: "打印一句话并列出当前目录", command: "echo '调试剧本：这条命令只打印文字' && ls" } }],
      };
    case "write": {
      const stamp = stampOf(deps.now());
      return {
        reasoning: null,
        text: `在 \`${DEMO_DIR}/\` 里写一个演示文件。`,
        calls: [{ name, args: { file_path: `${DEMO_DIR}/demo-${stamp}.md`, content: demoContent(stamp) } }],
      };
    }
    case "edit":
      return {
        reasoning: null,
        text: "再改其中一行，看看差异视图。",
        calls: [{ name, args: { file_path: done("write").args.file_path, old_string: DRAFT_LINE, new_string: EDITED_LINE } }],
      };
    case "ask_user_question":
      return { reasoning: null, text: "演示快结束了，问你一个问题。", calls: [{ name, args: askArgs() }] };
    default:
      return null;
  }
}

function toolSummary(turn) {
  if (turn.calls.length === 0) return "这次请求里没有可用的工具，跳过了工具环节";
  return turn.calls.map((call) => {
    const result = turn.results.get(call.id);
    const state = result === undefined ? "没有结果" : result.isError ? "失败" : "完成";
    return `${TOOL_LABEL[call.name] ?? call.name}（${state}）`;
  }).join("、");
}

function fullFinal(turn) {
  const ask = turn.calls.find((call) => call.name === "ask_user_question");
  const choice = ask === undefined ? null : answerOf(turn.results.get(ask.id)?.text ?? "");
  const write = turn.calls.find((call) => call.name === "write");
  if (choice !== null && choice.startsWith("简短一句")) {
    return { reasoning: null, text: "好的，演示到此结束。", calls: [] };
  }
  const lines = [
    "## 调试剧本：全流程演示完成",
    "",
    choice === null ? "这一轮走过的环节：" : `你选了「${choice}」。这一轮走过的环节：`,
    "",
    "- **思考**：开头三段推理，逐字流出",
    `- **工具**：${toolSummary(turn)}`,
    "- **提问**：`ask_user_question` 的选项卡片",
    "",
    "### 接下来可以试",
    "",
    "1. 发一条带「并行」的消息，看一步里同时调用几个工具",
    "2. 发「出错」「额度」「网络」，看三种出错卡",
    "3. 发「截断」，看输出达到上限的样子，再发「继续」接着写",
    "4. 任何消息里加上「快速」，节奏快四倍",
    "",
    "| 场景 | 关键词 | 怎么结束 |",
    "| --- | --- | --- |",
    "| 全流程 | （默认） | 正常结束 |",
    "| 并行 | 并行 | 正常结束 |",
    "| 连续 | 连续 | 正常结束 |",
    "| 出错 | 出错 / 额度 / 网络 | 出错卡 |",
    "| 截断 | 截断 | 达到输出上限 |",
    "| 长文 | 长文 | 正常结束 |",
    "| 抖动 | 抖动 | 正常结束 |",
    "",
    "剧本怎么决定下一步：",
    "",
    "```ts",
    "// 看上一条用户消息之后已经调用过哪些工具，取下一个还没调过的",
    "function nextStep(done: Set<string>, offered: Set<string>): string {",
    "  const order = [\"glob\", \"read\", \"grep\", \"bash\", \"write\", \"edit\", \"ask_user_question\"];",
    "  return order.find((name) => offered.has(name) && !done.has(name)) ?? \"answer\";",
    "}",
    "```",
    "",
    "演示文件里改的那一行：",
    "",
    "```diff",
    `- ${DRAFT_LINE}`,
    `+ ${EDITED_LINE}`,
    "```",
    "",
    write === undefined
      ? "这次没有写演示文件。更多关于 Qiao 的介绍见 [Qiao 官网](https://qiao.bot)。"
      : `演示文件在 \`${write.args.file_path}\`，看完可以删掉。更多关于 Qiao 的介绍见 [Qiao 官网](https://qiao.bot)。`,
  ];
  return { reasoning: "工具都走完了，问题也有了回答，用一段排版丰富的回答收尾。", text: lines.join("\n"), calls: [] };
}

function fullIntro(offered) {
  const listed = FULL_TOOLS.filter((name) => offered.has(name));
  return [
    `用户发来一条消息，调试剧本按默认的「全流程」演示一遍。先看这次请求里有哪些工具可用：${listed.length > 0 ? listed.join("、") : "一个都没有"}。`,
    "计划依次：列出 Markdown 文件，读其中一个说明文档，在里面找标题，跑一条无害的命令，在 .qiao-debug 里写一个演示文件再改一行，最后问一个问题。",
    "每一步只调一个工具，等结果回来再走下一步；最后用一段排版丰富的回答收尾，方便检查标题、列表、表格和代码块的样式。",
  ].join("\n\n");
}

/** 全流程的下一步。 */
export function fullStep(turn, offered, deps) {
  const first = turn.steps === 0;
  let step = null;
  if (turn.steps < MAX_STEPS) {
    const done = new Set(turn.calls.map((call) => call.name));
    for (const name of FULL_TOOLS) {
      if (!offered.has(name) || done.has(name)) continue;
      if (name === "edit" && turn.calls.find((call) => call.name === "write")?.args?.file_path === undefined) continue;
      step = fullToolStep(name, turn, deps);
      break;
    }
  }
  step ??= fullFinal(turn);
  if (first) {
    return { ...step, reasoning: fullIntro(offered), text: step.calls.length > 0 ? `好的，我来完整演示一遍。${step.text}` : step.text };
  }
  return step;
}

function parallelStep(turn, offered) {
  if (turn.steps === 0) {
    const calls = [];
    if (offered.has("glob")) calls.push({ name: "glob", args: { pattern: "*.md" } });
    if (offered.has("grep")) calls.push({ name: "grep", args: { pattern: "TODO" } });
    if (offered.has("read")) calls.push({ name: "read", args: { file_path: "README.md", limit: 40 } });
    if (calls.length > 0) {
      return {
        reasoning: "这次演示并行：三个只读的工具互不依赖，可以放在同一步里一起调用。",
        text: "同时找文件、搜内容、读说明文档。",
        calls,
      };
    }
  }
  return {
    reasoning: null,
    text: [
      "## 并行调用的结果",
      "",
      `- ${toolSummary(turn)}`,
      "",
      "三个调用在同一步里发出，dsh 会同时执行它们，结果按调用的顺序回来。",
    ].join("\n"),
    calls: [],
  };
}

/** 「工作台」：调一次 workbench_open 打开剪辑工作台（dsh-qiao-workbench），看卡片和右栏自动打开。消息里的「」是项目名。 */
function workbenchStep(turn, offered) {
  if (turn.steps === 0 && offered.has("workbench_open")) {
    const project = /「([^」]+)」/.exec(turn.text)?.[1];
    return {
      reasoning: "这次演示工作台：用 workbench_open 在右栏打开剪辑工作台。",
      text: "我在右栏打开剪辑工作台。",
      calls: [{ name: "workbench_open", args: { kind: "video", ...(project ? { project } : {}) } }],
    };
  }
  return {
    reasoning: null,
    text: offered.has("workbench_open") ? `## 工作台\n\n- ${toolSummary(turn)}` : "这个会话里没有 workbench_open（dsh-qiao-workbench 没装上）。",
    calls: [],
  };
}

function chainStep(turn, offered) {
  const plan = CHAIN_CALLS.filter((call) => offered.has(call.name));
  if (turn.steps < plan.length) {
    const first = turn.steps === 0;
    return {
      reasoning: first ? "这次演示连续调用：一步只调一个工具，中间不插话，连着看几个地方，再一起说结论。" : null,
      text: first ? "我先连着看几个地方。" : "",
      calls: [plan[turn.steps]],
    };
  }
  return {
    reasoning: null,
    text: [
      "## 连续调用的结果",
      "",
      `一共连着调了 ${turn.calls.length} 次工具：${toolSummary(turn)}。`,
      "",
      "中间没有插话，所以这些调用收在同一组里，组头写着「执行工具 N 次」，展开能看到每一次。",
    ].join("\n"),
    calls: [],
  };
}

const LONG_TEXT = [
  "# 怎样读懂一次 Agent 会话",
  "",
  "这是一段由「调试剧本」生成的长回答，用来检查长文的排版、滚动和流式输出时的跟随效果。内容本身不重要，但尽量贴近真实回答的样子：有标题、段落、列表、引用和代码。",
  "",
  "## 一、会话由哪些部分组成",
  "",
  "一次会话从你的一条消息开始。模型先思考，再决定是直接回答还是调用工具。每调用一次工具，结果都会回到模型手里，模型再决定下一步。这样一来一回，直到它认为可以给出最终回答为止。",
  "",
  "- **思考**：模型内部的推理，默认折叠，展开可以看到全文。",
  "- **工具调用**：读文件、搜索、跑命令、改文件，每一次都是一行活动记录。",
  "- **回答**：最后给你看的正文，支持 Markdown。",
  "",
  "## 二、为什么有时要等你批准",
  "",
  "跑命令、改文件这类操作会影响你的电脑。Qiao 会按你选的权限模式决定是否先问你：只读模式下一律不允许，默认模式下需要你点一下批准，完全权限下直接执行（危险的删除仍然会被拦下）。",
  "",
  "> 小提示：批准卡片出现时，输入框会暂时让位给卡片，处理完再回来。",
  "",
  "## 三、出错了怎么办",
  "",
  "网络断开、服务暂时不可用时，输入框上方会出现一张出错卡，写明发生了什么、下一步怎么办。能重试的错误会提示你点「继续生成」；额度用完时则会给出充值入口。",
  "",
  "1. 先看卡片上的说明，不要急着重发。",
  "2. 网络问题多半等几秒就好，点「继续生成」即可。",
  "3. 同一个错误反复出现，再换个模型试试。",
  "",
  "## 四、上下文和用量",
  "",
  "输入框下面的统计行会显示这一轮用了多少 token、上下文占了多少。上下文接近上限时，可以手动压缩：模型会把前面的对话整理成摘要，腾出空间继续聊。",
  "",
  "```text",
  "输入 12.3K · 缓存 10.1K · 输出 1.2K · 上下文 18%",
  "```",
  "",
  "## 五、工具调用的几种状态",
  "",
  "每一行工具调用都有自己的状态：正在运行时会显示一个小小的转圈；完成后可以展开看结果，比如读到的文件内容、搜到的匹配行、命令的输出；失败时会写明原因，比如文件不存在、命令返回了非零的退出码；被你拒绝或中途停止的调用，也会如实标出来，不会假装成功。",
  "",
  "| 状态 | 看到什么 | 能做什么 |",
  "| --- | --- | --- |",
  "| 运行中 | 转圈和已用时间 | 点停止按钮中断 |",
  "| 完成 | 一行摘要 | 展开看详细结果 |",
  "| 失败 | 红色的原因 | 看原因，让模型换个办法 |",
  "| 已停止 | 灰色的说明 | 重新发消息继续 |",
  "",
  "## 六、几个常见问题",
  "",
  "**为什么回答停在一半？** 多半是达到了单次输出的上限，点「继续生成」就能接着写。",
  "",
  "**为什么思考了很久才开始回答？** 问题越复杂，模型想得越久；可以在模型菜单里调低思考强度，换来更快的回答。",
  "",
  "**改过的文件在哪里看？** 改文件的那一行可以展开看差异，绿色是新增的内容，红色是删掉的内容；右侧的文件面板也能直接打开。",
  "",
  "**会话太长了怎么办？** 统计行里的上下文占比超过八成时，建议先压缩一次，或者开一个新会话，把要点贴过去接着聊。旧会话不会丢，随时可以回来翻看。",
  "",
  "## 七、小结",
  "",
  "读懂一次会话，看三样东西就够了：它想了什么、做了什么、最后说了什么。剩下的细节，比如每个工具花了多久、返回了什么，都可以展开对应的那一行查看。",
].join("\n");

/**
 * 「抖动」：专挑写到一半时 Markdown 容易先画成别的样子、下一帧又变回来的写法（用户 12-05「最终回复 md 渲染会抖」）。
 * 每一节对着一种：段落后不空行紧跟列表（「-」刚出来时上一行会成大标题）、有序列表、表格（表头先是一行字、列宽随行变）、
 * 加粗 / 行内代码 / 链接没写完、列表里的代码块、引用、任务列表、分隔线、表情。手机 stream-markdown.js 的 holdBack 管其中几种。
 */
const JITTER_TEXT = [
  "## 流式抖动检查",
  "",
  "这段回答专门挑写到一半时容易画错的 Markdown。看的时候盯住**已经写出来的那几行**：它们不该忽大忽小、上下跳。",
  "",
  "### 段落后面紧跟列表",
  "要点如下：",
  "- 第一点：列表项紧跟在段落下面，中间没有空行",
  "- 第二点：**加粗写到一半**时不该露出星号",
  "- 第三点：`stream-markdown.js` 这样的行内代码也一样",
  "  - 第二层：缩进的子列表",
  "  - 第二层：再来一项，带一个[链接](https://example.com/docs/streaming)",
  "",
  "步骤：",
  "1. 打开手机上的任务页",
  "2. 发一条带「抖动」的消息",
  "3. 盯住正文，看有没有一闪的大标题",
  "",
  "### 表格",
  "下面这张表一行一行写出来，表头不该先变成一行带竖线的字：",
  "| 写法 | 写到一半时 | 写完以后 |",
  "| --- | --- | --- |",
  "| 段落后的 `-` | 上一行变成大标题 | 普通列表 |",
  "| 表头 | 一行带竖线的字 | 表格 |",
  "| `**加粗` | 露出星号 | **加粗** |",
  "| 半截链接 | `[字](http` 原样 | [链接](https://example.com) |",
  "| 很长的一格：中文和 English mixed，列宽会不会跟着每一行变来变去 | 看列宽 | 稳定 |",
  "",
  "### 行内的写法挤在一起",
  "一行里同时有 **加粗**、*斜体*、~~删除线~~、`code`、[链接](https://example.com/a/very/long/path/that/may/wrap) 和表情 🎉✨，这一行很长、会折到第二行，加粗一关上字变宽，折行的位置可能跟着变。",
  "",
  "### 列表里的代码块",
  "- 先跑测试：",
  "  ```bash",
  "  cd mobile/web && node --test test/stream-markdown.test.mjs",
  "  ```",
  "- 再看结果，没有报错就行",
  "",
  "### 引用和任务列表",
  "> 引用里也有**加粗**和 `代码`，",
  "> 还有第二行。",
  "",
  "- [x] 段落后紧跟列表",
  "- [x] 表格",
  "- [ ] 你在手机上看完以后打勾",
  "",
  "---",
  "",
  "结论",
  "===",
  "",
  "上面那个「结论」是下划线式的一级标题（setext），写完以后就该是大标题；写到「===」之前它是一行普通字。",
].join("\n");

const HELP_TEXT = [
  "## 调试剧本怎么用",
  "",
  "在模型菜单里选「调试剧本」，然后发消息。消息里带下面的关键词会换场景（同时带几个时，取表里靠前的那个）：",
  "",
  "| 关键词 | 场景 |",
  "| --- | --- |",
  "| （不带） | 全流程：思考 → 依次调用找文件、读文件、搜内容、跑命令、写文件、改文件 → 提问 → 排版丰富的回答 |",
  "| 并行 | 一步里同时调用找文件、搜内容、读文件 |",
  "| 连续 | 中间不插话，连着调 6 次只读工具，收成一组「执行工具 6 次」 |",
  "| 出错 | 说到一半服务出错 |",
  "| 额度 | 额度用完 |",
  "| 网络 | 网络断开 |",
  "| 截断 | 说到一半达到输出上限 |",
  "| 长文 | 一篇约一千五百字的长回答，不调工具 |",
  "| 抖动 | 一篇专挑写到一半容易画错的 Markdown 的回答（段落后紧跟列表、表格、加粗、链接、列表里的代码块……），看流式时正文跳不跳 |",
  "| 工作台 | 调 workbench_open 在右栏打开剪辑工作台（消息里用「」写项目名），看工具卡片和右栏自动打开 |",
  "| 帮助 | 就是这段说明 |",
  "",
  "任何消息里加上「快速」，节奏快四倍。「出错」「网络」之后点「继续生成」会正常结束；「截断」之后发「继续」会接着写完。",
  "",
  `写文件只写在工作区的 \`${DEMO_DIR}/\` 里；不联网，不消耗用量。`,
].join("\n");

const FAILURES = {
  error: { message: "调试剧本：模拟服务出错（503 Service Unavailable）", code: "SERVER", status: 503 },
  quota: { message: "调试剧本：模拟额度用完（insufficient quota）", code: "QUOTA", status: 429 },
  network: { message: "调试剧本：模拟网络断开（fetch failed: ECONNRESET）", code: "TRANSPORT" },
};

const CUT_TEXT = "这段回答会在中途被截断，用来查看达到输出上限时的样子。先列几个要点：第一，已经输出的内容应该留在页面上；第二，输入框上方会出现提示；第三，发「继续」之后，模型会从";
const CUT_RESUME = "接着刚才的说：模型会从断开的地方接着写，前面的内容不会丢。以上就是截断场景的全部内容。";
const RECOVERED = "（继续生成）这次没有出错。同一条消息，调试剧本只模拟一次失败，再生成就会正常结束。";

/**
 * 这一步的剧本。
 * @param options - dsh 的 GenerateOptions（messages、tools）。
 * @param deps.now - () => 毫秒时间。
 * @param deps.memory - 已经失败过一次的用户消息 id（Set），出错场景用。
 * @returns `{ scenario, fast, reasoning, text, calls, finish }`；finish 是 "stop" | "tool-calls" | "max-tokens" | { failure }。
 */
/** Qiao 的 Bot 会话：工具里有 Bot 模式才有的那几个。 */
export function isBotSession(offered) {
  return BOT_MARKERS.some((name) => offered.has(name));
}

export function planStep(options, deps) {
  const turn = readTurn(options?.messages);
  const offered = offeredTools(options?.tools);
  let { scenario, fast } = pickScenario(turn.text);
  // 截断之后 dsh 不给「继续生成」（只给服务和网络类的失败），用户发「继续」时接着上次断开的地方写。
  if (/^\s*继续/.test(turn.text) && turn.previousText.endsWith(CUT_TEXT)) {
    return { scenario: "cut", fast, reasoning: null, text: CUT_RESUME, calls: [], finish: "stop" };
  }
  if (isBotSession(offered)) {
    const bot = planBotStep(turn, offered, { now: deps.now }, { pickReadTarget, stampOf, toolSummary, demoDir: DEMO_DIR, maxSteps: MAX_STEPS, cutResume: CUT_RESUME });
    if (bot.step !== null) {
      return { scenario: bot.scenario, fast: bot.fast, ...bot.step, finish: bot.step.calls.length > 0 ? "tool-calls" : "stop" };
    }
    // 共用的场景（出错、截断、长文……）照 Agent 模式演；关键词只看用户的话，不看 Bot 消息的头。
    ({ scenario, fast } = { scenario: bot.scenario, fast: bot.fast });
    turn.text = bot.text;
  }
  const anchorId = turn.anchor?.id;
  const failedBefore = typeof anchorId === "string" && deps.memory?.has(anchorId) === true;
  const retried = turn.steps > 0 || turn.continued || failedBefore;
  const done = (step, finish) => ({ scenario, fast, ...step, finish: finish ?? (step.calls.length > 0 ? "tool-calls" : "stop") });
  switch (scenario) {
    case "help":
      return done({ reasoning: null, text: HELP_TEXT, calls: [] });
    case "long":
      return done({ reasoning: "用户要一段长回答：分几节写，带列表、引用和代码块，不调用工具。", text: LONG_TEXT, calls: [] });
    case "jitter":
      return done({ reasoning: "用户要看流式输出时正文会不会跳：挑写到一半容易画错的 Markdown 写，不调用工具。", text: JITTER_TEXT, calls: [] });
    case "parallel":
      return done(parallelStep(turn, offered));
    case "chain":
      return done(chainStep(turn, offered));
    case "workbench":
      return done(workbenchStep(turn, offered));
    case "cut":
      if (retried) return done({ reasoning: null, text: CUT_RESUME, calls: [] });
      return done({ reasoning: "这次演示截断：话说到一半就停下，看达到输出上限时的样子。", text: CUT_TEXT, calls: [] }, "max-tokens");
    case "error":
    case "quota":
    case "network":
      if (retried) return done({ reasoning: null, text: RECOVERED, calls: [] });
      return done({ reasoning: "这次演示出错：先说一句话，再按场景模拟失败。", text: "好的，我先整理一下思路，然后开始回答……", calls: [] }, { failure: FAILURES[scenario] });
    default:
      return done(fullStep(turn, offered, deps));
  }
}

/** 辅助请求（会话标题、压缩……）：不演示，直接回一句。 */
export function auxiliaryText(options) {
  const turn = readTurn(options?.messages);
  const { scenario } = pickScenario(turn.text);
  if (options?.purpose === "session-title") return `调试剧本 · ${SCENARIO_LABEL[scenario] ?? BOT_SCENARIO_LABEL[scenario] ?? "演示"}`;
  if (options?.purpose === "compaction") return "调试剧本的压缩摘要：前面的对话是调试剧本模拟的演示，没有需要保留的事实。";
  return "好的。";
}

/** 0..1 的确定性随机数（同样的输入，同样的节奏，测试可复现）。 */
export function seeded(seed) {
  let state = (Math.abs(Math.floor(seed)) % 2147483646) + 1;
  return () => {
    state = (state * 48271) % 2147483647;
    return (state - 1) / 2147483646;
  };
}

function between(random, [lo, hi]) {
  return lo + Math.floor(random() * (hi - lo + 1));
}

/** 按随机长度切块（按码点切，不切坏中文和表情）。 */
export function pieces(text, random, range) {
  const chars = [...text];
  const out = [];
  let at = 0;
  while (at < chars.length) {
    const size = between(random, range);
    out.push(chars.slice(at, at + size).join(""));
    at += size;
  }
  return out;
}

function charsOf(messages, tools) {
  let count = 0;
  for (const message of Array.isArray(messages) ? messages : []) {
    for (const block of Array.isArray(message?.content) ? message.content : []) {
      if (typeof block?.text === "string") count += block.text.length;
      if (typeof block?.arguments === "string") count += block.arguments.length;
    }
  }
  return count + (Array.isArray(tools) ? JSON.stringify(tools).length : 0);
}

/**
 * 用量：输入按字数估算（约 2.5 字一个 token），多轮或一轮里第二步起大部分算缓存命中；输出约 1.6 字一个 token。
 * 三项输入互不重叠（dsh 的 TokenUsage 约定）。
 */
export function usageFor(options, turn, output) {
  const prompt = Math.max(1, Math.ceil(charsOf(options?.messages, options?.tools) / 2.5) + (typeof options?.system === "string" ? Math.ceil(options.system.length / 2.5) : 0));
  const cached = turn.steps > 0 || turn.earlier ? Math.floor((prompt * 0.85) / 64) * 64 : 0;
  const reasoningTokens = Math.ceil(output.reasoning / 1.6);
  const outputTokens = Math.ceil((output.text + output.args) / 1.6) + reasoningTokens;
  return {
    inputTokens: prompt - cached,
    outputTokens,
    totalTokens: prompt + outputTokens,
    cacheReadTokens: cached,
    ...reasoningTokens > 0 ? { reasoningTokens } : {},
  };
}

export const ABORT_MESSAGE = "调试剧本：已停止";

/** 等 ms 毫秒；signal 停了立刻返回 false。 */
export function sleep(ms, signal) {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

let callSerial = 0;

/**
 * 跑一步剧本，产出 dsh 的 StreamChunk。
 * @param options - GenerateOptions。
 * @param deps - `{ sleep(ms, signal) => Promise<boolean>, now() => ms, memory: Set, callId?(i) }`，测试换成假的。
 */
export async function* run(options, deps = {}) {
  const wait = deps.sleep ?? sleep;
  const now = deps.now ?? Date.now;
  const signal = options?.signal;
  const memory = deps.memory ?? new Set();
  const aborted = { type: "finish", reason: { kind: "aborted", failure: { message: ABORT_MESSAGE, code: "ABORTED" } } };

  if (typeof options?.purpose === "string") {
    const text = auxiliaryText(options);
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "text-delta", index: 0, text };
    yield { type: "block-end", index: 0, block: { type: "text", text } };
    yield { type: "usage", usage: usageFor(options, readTurn(options.messages), { reasoning: 0, text: text.length, args: 0 }) };
    yield { type: "finish", reason: { kind: "stop" } };
    return;
  }

  const step = planStep(options, { now, memory });
  const turn = readTurn(options?.messages);
  const random = seeded(turn.text.length * 131 + turn.steps * 17 + turn.calls.length + 7);
  const factor = step.fast ? 1 / FAST_FACTOR : 1;
  const pause = async (ms) => {
    if (signal?.aborted) return false;
    const ok = await wait(Math.max(1, Math.round(ms * factor)), signal);
    return ok !== false && !signal?.aborted;
  };
  const output = { reasoning: 0, text: 0, args: 0 };
  let index = 0;

  if (!(await pause(PACE.first))) {
    yield aborted;
    return;
  }

  if (step.reasoning) {
    const at = index++;
    yield { type: "block-start", index: at, blockType: "reasoning" };
    for (const piece of pieces(step.reasoning, random, PACE.reasoningChunk)) {
      yield { type: "reasoning-delta", index: at, text: piece };
      output.reasoning += piece.length;
      if (!(await pause(between(random, PACE.reasoning)))) {
        yield aborted;
        return;
      }
    }
    yield { type: "block-end", index: at, block: { type: "reasoning", text: step.reasoning } };
  }

  if (step.text) {
    const at = index++;
    yield { type: "block-start", index: at, blockType: "text" };
    for (const piece of pieces(step.text, random, PACE.textChunk)) {
      yield { type: "text-delta", index: at, text: piece };
      output.text += piece.length;
      if (!(await pause(between(random, PACE.text)))) {
        yield aborted;
        return;
      }
    }
    yield { type: "block-end", index: at, block: { type: "text", text: step.text } };
  }

  if (step.calls.length > 0 && !(await pause(PACE.beforeTool))) {
    yield aborted;
    return;
  }
  for (const [position, call] of step.calls.entries()) {
    const at = index++;
    const id = deps.callId ? deps.callId(position) : `call_dbg_${now().toString(36)}_${(callSerial++).toString(36)}`;
    const args = JSON.stringify(call.args);
    yield { type: "block-start", index: at, blockType: "tool-call" };
    for (const piece of pieces(args, random, PACE.argsChunk)) {
      yield { type: "tool-call-delta", index: at, id, name: call.name, argumentsDelta: piece };
      output.args += piece.length;
      if (!(await pause(between(random, PACE.args)))) {
        yield aborted;
        return;
      }
    }
    yield { type: "block-end", index: at, block: { type: "tool-call", id, name: call.name, arguments: args } };
  }

  yield { type: "usage", usage: usageFor(options, turn, output) };
  if (typeof step.finish === "object") {
    if (typeof turn.anchor?.id === "string") {
      memory.add(turn.anchor.id);
      // 只记最近的一些，不让它一直长。
      if (memory.size > 200) memory.delete(memory.values().next().value);
    }
    yield { type: "finish", reason: { kind: "error", failure: { ...step.finish.failure } } };
    return;
  }
  if (step.finish === "max-tokens") {
    if (typeof turn.anchor?.id === "string") memory.add(turn.anchor.id);
    yield { type: "finish", reason: { kind: "max-tokens" } };
    return;
  }
  yield { type: "finish", reason: { kind: step.finish } };
}
