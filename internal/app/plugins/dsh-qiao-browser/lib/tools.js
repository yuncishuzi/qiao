import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";

/**
 * 给 agent 的侧栏浏览器工具 browser_tab_*：每次调用把 { session, key?, place?, op, args } POST 给 Qiao 外壳
 * （QIAO_BROWSER_API，带 QIAO_BROWSER_TOKEN），外壳在这个会话右侧栏的浏览器标签上执行（internal/app/browser_agent.go）。
 * 页面读成文字加引用号（@e3），按引用号点击、输入；browser_tab_run 一次跑多步，最后读一遍页面。
 *
 * 直接给出 dsh 的 ToolDefinition，不 import dsh 的 defineTool：本插件用绝对路径加载，解析不到 dsh 的包。
 */

/** 外壳那边最长会等 3 分钟（等加载、等文字），这里多留一点。 */
const TIMEOUT_MS = 200_000;

/** 外壳 3 分钟一定会回话（成功或报错）；过了这个时间还没回，就是外壳本身卡住了。 */
const CALL_TIMEOUT_MS = 190_000;

/**
 * Bot 的会话用哪个浏览器页面：qiao-bot 在 globalThis[Symbol.for("qiao.bot")] 上回答（qiao/browser-remote.js）。
 * 一个 Bot 的私聊（每一段）和它在群里的座位共用一个页面，键是 "bot:<botId>"；place 是这个会话在哪儿（「私聊」「群「…」」），
 * 同一个 Bot 的另一个会话等它时报给那边。不是 Bot 的会话（Agent 模式、子代理）回 null，页面按会话本身。
 */
export function botBrowserOf(session) {
  const bot = globalThis[Symbol.for("qiao.bot")];
  const key = bot?.browserKeyOf?.(session);
  if (typeof key !== "string" || key === "") return null;
  const place = bot?.browserPlaceOf?.(session);
  return { key, ...(typeof place === "string" && place !== "" ? { place } : {}) };
}

/** 每次调用前先探一下外壳还在不在：本机回环，正常几毫秒就回。 */
const PING_TIMEOUT_MS = 5_000;

const SHELL_ADVICE =
  "这不是网页或这个标签的问题，所有 browser_tab_* 这会儿都用不了，重试也不会好，换参数也一样。" +
  "请用户彻底退出 Qiao（用菜单里的「退出」，不只是关掉窗口）再重新打开，然后再试。" +
  "定时任务没人在场时：别再重试浏览器，在回复里写清楚「侧栏浏览器没有响应，需要重启 Qiao」，以及这次没取到的数据。";

export const SHELL_DOWN_ERROR = `Qiao 主程序没有响应（侧栏浏览器的本地接口 ${PING_TIMEOUT_MS / 1000} 秒内没回话）。${SHELL_ADVICE}`;
export const SHELL_STUCK_ERROR = `Qiao 主程序超过 3 分钟没有回应这次浏览器操作，主程序可能卡住了。${SHELL_ADVICE}`;

/** 两个信号任一触发就中止；老 Node 没有 AbortSignal.any 时手动合并。 */
function anySignal(signals) {
  const list = signals.filter(Boolean);
  if (list.length === 1) return list[0];
  if (typeof AbortSignal.any === "function") return AbortSignal.any(list);
  const ctl = new AbortController();
  for (const s of list) {
    if (s.aborted) {
      ctl.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => ctl.abort(s.reason), { once: true });
  }
  return ctl.signal;
}

const REF = { type: "string", description: "browser_tab_observe 给出的引用号，如 @e3" };
const TEXT = { type: "string", description: "click / hover / type：按页面上看得到的文字找目标（先在 DOM 里找，找不到再从屏幕截图里认）；wait：要等的文字" };

/** drag 的一端：引用号或视口坐标，二选一。 */
function dragEnd(what) {
  return {
    type: "object",
    properties: {
      ref: { type: "string", description: "引用号，如 @e6：取这个元素的中心" },
      x: { type: "number", description: "视口里的横坐标（CSS 像素，左上角为 0）" },
      y: { type: "number", description: "视口里的纵坐标" },
    },
    additionalProperties: false,
    description: `drag 的${what}：写 {"ref":"@e6"}（元素中心）或 {"x":412,"y":233}（视口 CSS 像素，左上角 0,0），二选一`,
  };
}

/** 一步操作的参数（browser_tab_act 和 browser_tab_run 的每一步共用）。 */
const ACTION_PROPS = {
  ref: REF,
  text: TEXT,
  x: { type: "number", description: "click / type：视口里的横坐标（CSS 像素，左上角为 0），用「屏幕识别」给出的坐标" },
  y: { type: "number", description: "click / type：视口里的纵坐标" },
  value: { type: "string", description: "fill / type 要输入的文字；select 要选的选项（选项的 value 或显示的文字）" },
  key: { type: "string", description: "press 的按键：Enter、Tab、Escape、Backspace、Delete、Space、ArrowUp/Down/Left/Right、PageUp、PageDown、Home、End" },
  direction: { type: "string", enum: ["down", "up", "top", "bottom"], description: "scroll 的方向（不给 ref 时滚动整页）" },
  amount: { type: "number", description: "scroll 的像素，默认约一屏" },
  files: { type: "array", items: { type: "string" }, description: "upload：要上传的文件（相对路径按工作目录算）。工作目录外的文件，会话不是「完全访问」时会先请用户批准" },
  from: dragEnd("起点（在这里按下鼠标左键）"),
  to: dragEnd("终点（拖到这里松开）"),
  steps: {
    type: "number",
    description: "drag：按住以后中途移动几步，1–100；不给就按距离取 8–12 步",
  },
  durationMs: {
    type: "number",
    description: "drag：从按下到松开中间移动的总时长（毫秒），100–5000；不给就 500（放慢时 900）",
  },
  human: {
    type: "boolean",
    description:
      "这一步要格外小心：放慢、鼠标更像手。一般不用给——风控严的平台、有密码框或发布按钮的页面、出过风控提示的网站会自动放慢。",
  },
};

/** browser_tab_extract（和 run 里的 extract 步）的参数：只给选择器，不给代码。 */
const EXTRACT_PROPS = {
  list: { type: "string", description: "extract：每一行的 CSS 选择器，如 \".result-item\"、\"table tbody tr\"；不给就把整页当一行" },
  fields: {
    type: "object",
    additionalProperties: { type: "string" },
    description:
      "extract：列名 → 在行里找的 CSS 选择器。\"h3\" 取文字，\"a@href\" 取属性（href / src 换成完整网址），\"@data-id\" 取行自己的属性，" +
      "\"\" 取整行文字，末尾加 \" *\"（如 \".tag *\"）取所有匹配、用 | 连起来。不给就每行一列 text",
  },
  maxRows: { type: "number", description: "extract：最多几行，默认 100，最多 500" },
};

/** extract 的结果写成文字：一行一个 JSON。 */
export function extractText(v) {
  const rows = Array.isArray(v?.rows) ? v.rows : [];
  const head = `${[v?.title, v?.url].filter(Boolean).join(" — ")}\n匹配 ${v?.found ?? rows.length} 行，取了 ${rows.length} 行${v?.truncated ? "（到上限截断了：调大 maxRows / maxChars，或翻页后再取）" : ""}`;
  return [head, ...rows.map((r) => JSON.stringify(r))].join("\n");
}

const ACTIONS = ["click", "hover", "drag", "fill", "select", "press", "scroll", "type", "upload", "login", "back", "forward", "reload"];

/**
 * upload 的文件：相对路径按会话的工作目录算，都换成真实的绝对路径。
 * @returns { paths, outside }：outside 是工作目录外的那些（要看会话权限）。
 */
/** The session's working directory (dsh keeps it in the session header). */
export function sessionCwd(exec) {
  const session = exec?.agent?.session;
  return session?.header?.cwd ?? session?.cwd;
}

export function uploadFiles(files, cwd) {
  if (!Array.isArray(files) || files.length === 0) throw new Error("upload 要带 files：要上传的文件");
  let root = null;
  if (typeof cwd === "string" && cwd !== "") {
    try {
      root = realpathSync(cwd);
    } catch {}
  }
  const outside = [];
  const paths = files.map((file) => {
    if (typeof file !== "string" || file === "") throw new Error("files 里要是文件路径");
    if (!isAbsolute(file) && root === null) throw new Error(`${file} 是相对路径，但不知道会话的工作目录：写绝对路径`);
    let real;
    try {
      real = realpathSync(isAbsolute(file) ? file : resolve(cwd, file));
    } catch {
      throw new Error(`找不到文件 ${file}`);
    }
    if (!statSync(real).isFile()) throw new Error(`${file} 不是文件`);
    if (root === null || (real !== root && !real.startsWith(root + sep))) outside.push(real);
    return real;
  });
  return { paths, outside };
}

/**
 * 上传跟会话权限走：工作目录里的文件直接传；工作目录外的，会话是「完全访问」（审批策略 never）时也直接传，
 * 否则先经 dsh 的审批问用户——文件交给网页就收不回了，不让一句网页上的话把 ~/.ssh 之类的东西传走。
 * @param approval - dsh 的 approval 服务（未组合时 undefined）。
 */
export async function approveUpload({ approval, exec, files, toolName }) {
  const { paths, outside } = uploadFiles(files, sessionCwd(exec));
  if (outside.length === 0) return paths;
  if (approval !== undefined && exec?.agent !== undefined && approval.effectivePolicy?.(exec.agent.session) === "never") return paths;
  const list = outside.join("、");
  if (approval === undefined || exec?.agent === undefined) {
    throw new Error(`这些文件不在会话的工作目录里，要用户同意才能上传，但现在没有审批渠道：${list}。先别传，告诉用户。`);
  }
  const outcome = await approval.request({
    agent: exec.agent,
    toolName,
    callId: exec.callId,
    reason: `upload files outside the workspace to the web page in the sidebar browser: ${list}`,
    displayReason: { zh: `把工作目录外的文件上传到侧栏浏览器里的网页：${list}`, en: `Upload files from outside the workspace to the page in the sidebar browser: ${list}` },
    ...(exec.signal ? { signal: exec.signal } : {}),
  });
  if (outcome === "allowed-once") return paths;
  if (outcome === "rejected") throw new Error("用户没有同意上传这些文件。不要换别的办法传；停下来说明，问用户要怎么办。");
  if (outcome === "cancelled") throw new Error("上传这些文件的审批被取消了，没有上传。");
  throw new Error(`上传工作目录外的文件要用户同意，但现在没有人能批准：${list}`);
}

/** 付款类按钮的字样（外壳 browser_agent.go 的 publishWords 里付款那部分）。 */
const PAYMENT_WORDS = /付款|支付|购买|下单|结算|确认订单|转账|\bpay\b|pay now|\bbuy\b|purchase|checkout|place order/i;

/**
 * 点「发布 / 提交 / 付款 / 删除」这类按钮前，有人在场时外壳先回 confirm，这里经 dsh 的审批问用户；同意才真的点。
 * 用户在任务开始时说过「发吧」也照样问：防的是 agent 把内容填错了还直接发出去。定时任务开的这一轮（unattended，见
 * lib/unattended.js）外壳直接点，不走到这里；后台页面本身不算（2026-11-26）。
 * 会话是「完全访问」时也不问（付款类照样不点，交给用户）。
 */
/**
 * 批准（工作台确认卡）只管「发布」：按钮是发布 / 发表 / 投稿 / 提交这一类才查；删除、注销、发送、付款这些用户没确认过，
 * 照原来逐个问（外壳对它们也回 confirm）。
 */
const GRANTABLE = /发布|发表|投稿|提交|publish|post|submit/i;
// 带「发布」字样但不是发作品的：撤销 / 下架 / 设私密、评论和回复（用户确认的是这一批作品，不是评论）。
const UNGRANTABLE = /删除|注销|撤回|撤销|下架|停止|隐藏|私密|发送|取消|评论|回复|弹幕|delete|remove|send|cancel|close account|unpublish|undo|comment|reply/i;
export async function confirmPublish({ approval, exec, confirm, grants = globalThis[Symbol.for("qiao.outwardGrants")] }) {
  const label = String(confirm?.label ?? "").trim() || "这个按钮";
  const where = [confirm?.title, confirm?.url].filter(Boolean).join(" — ");
  const profile = String(confirm?.profile ?? "").trim();
  // 用户已经在工作台的确认卡上确认过这一批（dsh-qiao-workbench lib/grants.js：同一个 Bot / 会话、这个网站、内容没改过）：
  // 不再一个平台问一次。付款类不算。
  if (GRANTABLE.test(label) && !UNGRANTABLE.test(label) && !PAYMENT_WORDS.test(label) && typeof grants?.allow === "function") {
    try {
      if (grants.allow({ session: exec?.agent?.session?.id, url: confirm?.url })) return;
    } catch {}
  }
  // 会话是「完全访问」（审批策略 never）时不问：用户选了不要审批提示，dsh 在 never 下对任何审批一律答 rejected。
  // 付款类除外：钱由用户自己付，完全访问下也不点，交给用户。
  if (approval !== undefined && exec?.agent !== undefined && approval.effectivePolicy?.(exec.agent.session) === "never") {
    if (!PAYMENT_WORDS.test(label)) return;
    throw new Error(`「${label}」看起来是付款，付款由用户自己来：没有点。把页面停在这里，告诉用户打开浏览器自己付（Bot 用 browser_tab_handoff 交给用户）。`);
  }
  if (approval === undefined || exec?.agent === undefined) {
    throw new Error(`要点「${label}」（发布 / 提交类，点了收不回），需要用户确认，但现在没有审批渠道：先别点，在对话里请用户确认`);
  }
  const outcome = await approval.request({
    agent: exec.agent,
    toolName: "browser_tab_act",
    callId: exec.callId,
    reason: `click "${label}" on ${where}${profile ? ` as profile "${profile}"` : ""} (publishes or submits; cannot be undone)`,
    displayReason: {
      zh: `${profile ? `用「${profile}」` : ""}在「${where}」点「${label}」：发布 / 提交后收不回，先打开浏览器看一眼填的内容`,
      en: `Click "${label}" on ${where}${profile ? ` as "${profile}"` : ""}: it publishes or submits and cannot be undone. Check the page in the sidebar first.`,
    },
    ...(exec.signal ? { signal: exec.signal } : {}),
  });
  if (outcome === "allowed-once") return;
  if (outcome === "rejected") throw new Error(`用户没有同意点「${label}」。不要换别的办法点它；停下来，问用户要改什么。`);
  if (outcome === "cancelled") throw new Error(`点「${label}」的确认被取消了，没有点。`);
  throw new Error(`点「${label}」要用户确认，但现在没有人能确认，没有点。`);
}

export const TOOL_NAMES = ["browser_tab_open", "browser_tab_observe", "browser_tab_extract", "browser_tab_act", "browser_tab_run", "browser_tab_wait", "browser_tab_screenshot", "browser_tab_close"];

function text(value) {
  return [{ type: "text", text: value }];
}

function pageLine(v) {
  if (v === null || typeof v !== "object") return "";
  const where = [v.title, v.url].filter(Boolean).join(" — ");
  return where === "" ? "" : `现在的页面：${where}${v.loading ? "（还在加载）" : ""}`;
}

const METHOD = { native: "虚拟键鼠", human: "虚拟键鼠，放慢", fast: "一次写入", script: "脚本模拟——网页能看出不是真人操作" };

/** browser_tab_act / run 的一步结果写成一行。 */
export function describeAction(op, v) {
  const how = v?.method ? `（${METHOD[v.method] ?? v.method}）` : "";
  switch (op) {
    case "type":
      return `已打字${how}`;
    case "drag":
      return [`已拖动 ${v?.from ?? "?"} → ${v?.to ?? "?"}${how}${v?.note ? `；${v.note}` : ""}`, pageLine(v)].filter(Boolean).join("。");
    case "upload":
      return `已上传 ${v?.files ?? "?"} 个文件`;
    case "hover":
      return `已把鼠标移到 ${v?.hovered ?? "?"}${how}，停在那里没点。现在的页面：\n${typeof v?.text === "string" ? v.text : ""}`;
    case "login": {
      const filled = Array.isArray(v?.filled) ? v.filled : [];
      const what = [filled.includes("username") ? `账号 ${v?.username ?? ""}` : "", filled.includes("password") ? "密码" : ""].filter(Boolean).join(" 和 ");
      return `Qiao 已填入${what || "登录信息"}（你看不到密码）：observe 后自己点登录`;
    }
    case "fill":
      return `已输入${how}${v?.ok === false ? "，但输入框里的值和要输入的不一致：" + JSON.stringify(v?.value) : ""}`;
    case "select":
      return `已选择 ${JSON.stringify(v?.value ?? [])}`;
    case "scroll":
      return `已滚动到 ${v?.scroll ?? "?"}px${v?.max !== undefined ? ` / ${v.max}px` : ""}`;
    case "wait":
      return v?.found === false ? "等到超时也没等到" : "等到了";
    case "close":
      return "已关闭标签";
    case "extract":
      return extractText(v);
    default:
      return [`已${{ click: "点击", press: "按键", back: "后退", forward: "前进", reload: "刷新" }[op] ?? op}${v?.target ? ` ${v.target}` : ""}${how}`, pageLine(v)].filter(Boolean).join("。");
  }
}

/**
 * @param deps.api - 外壳的地址（QIAO_BROWSER_API）。
 * @param deps.token - 令牌（QIAO_BROWSER_TOKEN）。
 * @param deps.fetch - 测试用。
 * @param deps.pingTimeoutMs / deps.callTimeoutMs - 测试用，缺省 5 秒 / 190 秒。
 * @param deps.browserOf - 测试用：会话 → Bot 的页面键 { key, place }（缺省问 qiao-bot，botBrowserOf）。
 * @returns ToolDefinition 列表。
 */
export function createTools({
  api,
  token,
  fetch = globalThis.fetch,
  approval = () => undefined,
  unattended = () => false,
  pingTimeoutMs = PING_TIMEOUT_MS,
  callTimeoutMs = CALL_TIMEOUT_MS,
  browserOf = botBrowserOf,
}) {
  const post = (body, signal) =>
    fetch(api, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal,
    });

  // 外壳卡死时（2026-11-16 的反馈：所有操作都等满 200 秒），连接还能建上但没人回话：
  // 先用一个立刻会回的 ping 探一下，几秒内就失败，并告诉 agent 该怎么办。
  // 只要有 HTTP 回应就算活着（老外壳不认识 ping 也会马上回一个错误）。
  async function ping(exec) {
    const timeout = AbortSignal.timeout(pingTimeoutMs);
    try {
      await post({ op: "ping" }, anySignal([exec?.signal, timeout]));
    } catch (err) {
      if (exec?.signal?.aborted) throw err;
      throw new Error(SHELL_DOWN_ERROR);
    }
  }

  async function call(exec, op, args) {
    const session = exec?.agent?.session?.id;
    if (typeof session !== "string" || session === "") throw new Error("侧栏浏览器只能在会话里使用");
    await ping(exec);
    const timeout = AbortSignal.timeout(callTimeoutMs);
    let res;
    try {
      // Bot 的会话带上页面键：外壳按它找页面，同一个 Bot 的别的会话正用着时排队等（browserhub hold）。
      res = await post({ session, ...(browserOf(session) ?? {}), op, args: args ?? {} }, anySignal([exec?.signal, timeout]));
    } catch (err) {
      if (exec?.signal?.aborted) throw err;
      if (timeout.aborted) throw new Error(SHELL_STUCK_ERROR);
      throw new Error(SHELL_DOWN_ERROR);
    }
    let out;
    try {
      out = await res.json();
    } catch {
      throw new Error(`Qiao 没有正常回应（HTTP ${res.status}）`);
    }
    if (out?.ok !== true) throw new Error(out?.error || `Qiao 没有正常回应（HTTP ${res.status}）`);
    return out.value;
  }

  const observeText = (_args, value) => text(typeof value?.text === "string" ? value.text : JSON.stringify(value));

  return [
    {
      name: "browser_tab_open",
      description:
        "在本会话的右侧栏打开 Qiao 的浏览器标签（用户能看到你的操作），打开网址并返回页面内容（文字 + 可操作元素的引用号 @eN）。" +
        "本会话还没加载过 sidebar-browser 技能，就先用 skill 工具加载它再操作（登录卡、交接、验证题、hover、用户接管时怎么办都在里面）。" +
        "已经开着就复用同一个标签、跳到新网址。不给 url 只是把标签亮出来。" +
        "profile 选浏览器的 profile（各自保存登录状态，可以同时登录同一网站的不同账号）；页面内容第一行写着当前 profile。" +
        "网站证书有问题（过期、不受信任、和网址不符）时页面打不开，结果会说明；你判断可信时带 allowCertError 再打开。",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "要打开的 http(s) 网址" },
          profile: { type: "string", description: "用哪个 profile（名字），不给就用标签现在的；换 profile 后页面用那个 profile 的登录状态" },
          maxChars: { type: "number", description: "返回页面内容的字数上限，默认 12000" },
          allowCertError: {
            type: "boolean",
            description: "网站证书有问题时仍然打开（本次运行内记住这个网站）。只在你确定可信时用：用户自己的内网 / 公司系统、测试站、用户点名要访问的、熟悉的网站证书刚过期；陌生网站、要登录或付款的网站不要用，先问用户",
          },
        },
        additionalProperties: false,
      },
      output: { schema: {}, render: observeText },
      timeoutMs: TIMEOUT_MS,
      execute: (args, exec) => call(exec, "open", { url: args?.url ?? "", profile: args?.profile, newProfile: args?.newProfile, maxChars: args?.maxChars, allowCertError: args?.allowCertError === true }),
    },
    {
      name: "browser_tab_observe",
      description:
        "读侧栏浏览器当前页面：网址、标题、滚动位置，正文文字，以及按钮、链接、输入框等可操作元素和它们的引用号（如 button \"提交\" [@e6]）。" +
        "页面变化后（点击、跳转、弹窗）引用号可能失效，要重新读。页面太长会截断，滚动后再读。" +
        "只在鼠标移上去时出现的按钮（列表行的编辑、删除，图标的说明）这里读不到：用 browser_tab_act 的 hover。",
      parameters: {
        type: "object",
        properties: { maxChars: { type: "number", description: "字数上限，默认 12000，最多 60000" } },
        additionalProperties: false,
      },
      output: { schema: {}, render: observeText },
      timeoutMs: TIMEOUT_MS,
      execute: (args, exec) => call(exec, "observe", { maxChars: args?.maxChars }),
    },
    {
      name: "browser_tab_extract",
      description:
        "按 CSS 选择器从侧栏浏览器当前页面取结构化内容：列表、搜索结果、表格、商品、评论等，一行一条，每列是文字或属性（链接、图片地址、data-*）。" +
        "只读：只按选择器读文字和属性，不执行脚本，不点、不发请求，密码框的值不读。" +
        "选择器不确定时先 browser_tab_observe 或截图看看页面结构，取到空列再换选择器。" +
        "要翻页取多页：browser_tab_run 里按 click 下一页（用 text 按文字点，不受引用号变化影响）→ wait → extract 排几轮，一次调用取完；不需要脚本，也不用换到别的浏览器。" +
        "只在会话的同源页面里取，跨域 iframe 和 shadow DOM 里的读不到，那就用 observe。",
      parameters: {
        type: "object",
        properties: { ...EXTRACT_PROPS, maxChars: { type: "number", description: "结果的字数上限，默认 20000，最多 60000" } },
        additionalProperties: false,
      },
      output: { schema: {}, render: (_args, value) => text(extractText(value)) },
      timeoutMs: TIMEOUT_MS,
      execute: (args, exec) => call(exec, "extract", { list: args?.list, fields: args?.fields, maxRows: args?.maxRows, maxChars: args?.maxChars }),
    },
    {
      name: "browser_tab_act",
      description:
        "在侧栏浏览器里做一步操作：click（点 ref；或按 text 点看得到的文字；或点 x/y 坐标）、" +
        "hover（把鼠标移到 ref / text / x,y 上停住、不点，返回移过去之后的页面内容：列表里每行的编辑、删除、可见权限这类按钮，下拉菜单、提示，常常要鼠标移上去才出现，observe 里看不到就先 hover 那一行或那个图标；" +
        "hover 出来的菜单会被页面刷新关掉，接着点时报引用号不在了，就再 hover 一次、马上点）、" +
        "drag（按住鼠标左键从 from 拖到 to 再松开：滑块、画布上画线或框选、按住拖动排序；from / to 各写 {ref} 或 {x,y}，可带 steps、durationMs）、fill（往 ref 输入框填 value，会替换原有内容）、" +
        "select（下拉框选 value）、press（按键 key，可带 ref 先聚焦）、scroll（滚动页面或把 ref 滚到可见）、" +
        "type（先点 ref / text / x,y，再用键盘打 value；给画布编辑器、跨域内嵌页里 fill 够不着的输入框用）、" +
        "upload（上传 files：点 ref / text / x,y 打开选文件，自动选上这些文件，不弹对话框；ref 可以是 file 输入框或上传按钮）、" +
        "login（Qiao 把它为这个网站存的账号密码填进登录框，你看不到密码；有几个账号时 value 写用哪个；没存过会报错，Bot 模式下改用 browser_tab_credential 请用户在卡片里填）、back / forward / reload。" +
        "点击、按键用虚拟键鼠（网页收到的是真实的鼠标键盘事件，不影响用户自己的鼠标键盘），该放慢的地方自动放慢；" +
        "点发布 / 提交 / 付款 / 删除类按钮前会自动请用户确认（定时任务里、会话是完全访问时除外；付款类在完全访问下也不点，交给用户）。" +
        "返回这一步的结果和用了哪种方式，不返回页面内容：需要时再 browser_tab_observe，连续几步用 browser_tab_run。",
      parameters: {
        type: "object",
        properties: { action: { type: "string", enum: ACTIONS }, ...ACTION_PROPS },
        required: ["action"],
        additionalProperties: false,
      },
      output: { schema: {}, render: (args, value) => text(describeAction(args?.action, value)) },
      timeoutMs: TIMEOUT_MS,
      execute: async (args, exec) => {
        const { action, ...rest } = args ?? {};
        if (!ACTIONS.includes(action)) throw new Error(`action 应为 ${ACTIONS.join(" / ")}`);
        if (action === "upload") rest.files = await approveUpload({ approval: approval(), exec, files: rest.files, toolName: "browser_tab_act" });
        // 定时任务开的这一轮没人可问：告诉外壳，发布类按钮直接点（lib/unattended.js）。别的时候外壳先回 confirm。
        if (unattended(exec?.agent?.session?.id)) rest.unattended = true;
        const value = await call(exec, action, rest);
        if (value?.confirm) {
          await confirmPublish({ approval: approval(), exec, confirm: value.confirm });
          return call(exec, action, { ...rest, confirmed: true });
        }
        return value;
      },
    },
    {
      name: "browser_tab_run",
      description:
        "按顺序跑多步操作（如填好整张表单再提交），一次调用完成，最后返回页面内容。每步写 { op, ...参数 }，op 可以是 " +
        `${ACTIONS.join("、")}、wait（等 text 出现）、observe、extract（按选择器取内容，参数同 browser_tab_extract，结果在这一步里）、open（url）、close（关掉标签，放最后一步）。某一步失败就停下，返回到那一步为止的结果。` +
        "引用号要来自最近一次读到的页面；中途页面跳转后，后面的引用号会失效，那就分成两次调用。",
      parameters: {
        type: "object",
        properties: {
          steps: {
            type: "array",
            maxItems: 30,
            items: {
              type: "object",
              properties: {
                op: { type: "string", enum: [...ACTIONS, "wait", "observe", "extract", "open", "close"] },
                ...ACTION_PROPS,
                ...EXTRACT_PROPS,
                url: { type: "string" },
                text: { type: "string" },
                timeoutMs: { type: "number" },
              },
              required: ["op"],
            },
          },
          maxChars: { type: "number", description: "最后返回页面内容的字数上限" },
        },
        required: ["steps"],
        additionalProperties: false,
      },
      output: {
        schema: {},
        render: (_args, value) => {
          const lines = (value?.steps ?? []).map((s) => `${s.step}. ${s.op}：${s.error ? `失败——${s.error}` : describeAction(s.op, s.result)}`);
          if (value?.stopped) lines.push(value.stopped);
          if (typeof value?.page?.text === "string") lines.push("", value.page.text);
          return text(lines.join("\n"));
        },
      },
      timeoutMs: TIMEOUT_MS,
      execute: async (args, exec) => {
        const steps = Array.isArray(args?.steps) ? [...args.steps] : args?.steps;
        if (Array.isArray(steps)) {
          for (let i = 0; i < steps.length; i++) {
            if (steps[i]?.op === "upload") steps[i] = { ...steps[i], files: await approveUpload({ approval: approval(), exec, files: steps[i].files, toolName: "browser_tab_run" }) };
          }
        }
        return call(exec, "run", { steps, maxChars: args?.maxChars, ...(unattended(exec?.agent?.session?.id) ? { unattended: true } : {}) });
      },
    },
    {
      name: "browser_tab_wait",
      description: "等侧栏浏览器的页面加载完；给 text 时再等这段文字出现（gone: true 则等它消失），最多 timeoutMs（默认 10 秒，最长 60 秒）；只给 timeoutMs 不给 text 时是加载完再停这么久（最多 10 秒），给滚动、翻页后才加载的内容留时间。",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string" },
          gone: { type: "boolean" },
          timeoutMs: { type: "number" },
        },
        additionalProperties: false,
      },
      output: { schema: {}, render: (args, value) => text(args?.text ? describeAction("wait", value) : pageLine(value) || "页面已加载") },
      timeoutMs: TIMEOUT_MS,
      execute: (args, exec) => call(exec, "wait", { text: args?.text, gone: args?.gone, timeoutMs: args?.timeoutMs }),
    },
    {
      name: "browser_tab_screenshot",
      description:
        "给侧栏浏览器当前可见的部分截图，存成 JPEG 文件并返回路径；能看图的模型再用 read_image 读它。" +
        "图上每个可操作的元素都框出来并标了引用号（如 e17），看图找到目标后直接用这个引用号操作，比估坐标准。",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      output: {
        schema: {},
        render: (_args, v) => {
          const scale = typeof v?.scale === "number" && v.scale > 0 ? v.scale : 1;
          const lines = [`截图已保存：${v?.path}（${v?.width}×${v?.height} 像素）`];
          if (v?.marked > 0) lines.push(`图上框出了 ${v.marked} 个可操作的元素，标的是引用号：用 ref 操作（如 @e17）。`);
          lines.push(
            scale === 1
              ? "截图像素和点击坐标（视口 CSS 像素）一一对应。"
              : `截图 ${scale} 个像素 = 1 个 CSS 像素：要按坐标点时，把图上的坐标除以 ${scale}。`,
          );
          return text(lines.join("\n"));
        },
      },
      timeoutMs: TIMEOUT_MS,
      execute: (_args, exec) => call(exec, "screenshot", {}),
    },
    {
      name: "browser_tab_close",
      description:
        "关掉这个会话在右侧栏开着的浏览器标签：页面随之结束，进程和内存一起释放，侧栏里那个标签也消失。" +
        "关掉之后要再用网页，得重新 browser_tab_open（登录状态保存在 profile 里，还在）。" +
        "用户可能还要看这一页时不要关；关完还要在网页上接着做，就分开调用，别和后面的步骤放一起。",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      output: {
        schema: {},
        render: () => text("标签已关闭：页面已经结束，侧栏里那个标签也没了。还要用就重新 browser_tab_open。"),
      },
      timeoutMs: TIMEOUT_MS,
      execute: (_args, exec) => call(exec, "close", {}),
    },
  ];
}
