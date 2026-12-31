/**
 * dsh-qiao-desktop：电脑操作提速 P1（设计稿 knowledge-base docs/superpowers/specs/2026-12-17-qiao-cua-fast-design.md）。
 *
 * 工具 `desktop`：一次调用做好几步界面操作，宿主自己找控件、执行、读回核对、等界面变化，不用每一步都回去问模型。
 * 包在 dsh-cua 外面（lib/driver.js 经 dsh 的工具管道调 `cua` / `cua_run_code`），不改 dsh；同意、审批、
 * 「用户正在操作」都照 dsh-cua 的。模型同时有 `cua_run_code`：desktop 做不到的（要循环的、拖拽、读不到的控件）用它。
 * 12-17 晚开发版试过只给单步 `cua`（不给 cua_run_code），desktop 做不到时模型在单步 cua 上反复出错，改回来了。
 *
 * P1 只有宿主这一层（L0），不加新模型。Agent 的标准预设可用；ptc 预设暂不支持（driver 报清楚）；只读模式不在
 * dsh-qiao-guard 的白名单里，自然用不了。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的包。
 */
import { createAwake } from "./lib/awake.js";
import { solverPriors } from "./lib/solver-priors.js";
import { layoutPriors } from "./lib/layout-priors.js";
import { recoveryGate } from "./lib/interaction-hints.js";
import { compileApply, REPEAT_MAX_S } from "./lib/commands.js";
import { questionReplyAsked, questionReplyText, splicedUserText, userTextOf } from "./lib/intent.js";
import { FAST_ABILITY, QUICK_EXEC, alwaysAllowed, carryTurn, fastAnswer, fastSwitch, runFast, withFastQuestions } from "./lib/fast.js";
import { APPS_SCRIPT, appStatusLine, candidatesIn, createAppIndex, createPreOpener, installedIdOf, mentionedApp, parseApps, saidAbout, parseRunning, parseWindow, PREOPEN_MIN, RUNNING_SCRIPT, selfApp, WINDOW_SCRIPT, windowsContextLine } from "./lib/preopen.js";
import { REPLAY_ABILITY, createReplayHealth, replayAnswer, replayHold, replayOptions, runReplay, withReplayQuestion } from "./lib/replay.js";
import { BUILTIN_RECIPES, forModel, recipeNote, recipesFor, recipesForApp } from "./lib/recipes.js";
import { mergeRecipes, readPack } from "./lib/pack.js";
import { asRecipe, createMemoryStore, createReviewer, sameApp, siteKey } from "./lib/memory.js";
import { createLearner, userStopped } from "./lib/learn.js";
import { createCorrectionJudge } from "./lib/corrected.js";
import { actsOnScreen, CUA_OFF_REASON, gateCuaCode, gateDesktopFirst, gateRawCua, gateShell, hostsIn, SAVE_BOX_REASON } from "./lib/gate.js";
import { createPlanner, pickPlanner } from "./lib/plan.js";
import { permitAsked, permitInText, permitReason } from "./lib/permit.js";
import { saveBoxInText } from "./lib/save-box.js";
import { createPointer } from "./lib/pointer.js";
import { parseScreens, SCREENS_SCRIPT } from "./lib/window.js";
import { createHearing } from "./lib/hear.js";
import { createCloudHearing } from "./lib/cloud-hear.js";
import { createAudioFeed, createRealtime, realtimeOn } from "./lib/realtime.js";
import { createVoiceOwner } from "./lib/voice-owner.js";
import { createScreenWords } from "./lib/screen-words.js";
import { chatWords, onChatNames, privateNext, screenNames, withNames } from "./lib/names.js";
import { createQuick, directDoneNote, doneMeta, kindAnswer, kindQuestion } from "./lib/quick.js";
import { createStageTimes, stageLog } from "./lib/stage-times.js";
import { soundStillOpen } from "./lib/search-miss.js";
import { createCloudPacks } from "./lib/cloud-packs.js";
import { tuneQuestions } from "./lib/tuning.js";
import { askHalf, CLOSE_SURE, noteTurns, createDirectCommand, createDirectNotes, DIRECT_COMMAND, directAnswer, directHelp, directHint, usableAbilities, wholeQuestion, windowMemory, withCategories, WINDOWS_WAIT_MS as DIRECT_WINDOWS_MS } from "./lib/direct.js";
import { createWorkDesk } from "./lib/work-desk.js";
import { createWorkKeep } from "./lib/work-keep.js";
import { WORK_MIN, createWorkShelf, frontText, workQuestion, workVerdict } from "./lib/work-gate.js";
import { choiceOf } from "./lib/decide.js";
import { targetAnswer, targetKept, targetNote, targetQuestion, withoutTargetNote, withTargetQuestions } from "./lib/target.js";
import { addOnAnswer, addOnQuestion, createListening, earlyEnabled, earlyReadyEnabled, gateListening, heldGoes, heldQuestion, holdingCalls, listenText, pausedDoneAnswer, pausedDoneQuestion, readOnlyCall, readyAnswer, readyQuestion, weightyCall, stillGoes, stillQuestion } from "./lib/listen.js";
import { resolve as resolveTarget } from "./lib/match.js";
import { createSaidChain } from "./lib/said-chain.js";
import { createAgentDsh } from "./lib/agent-dsh.js";
import { isQuickDir, directTools, quickAllow, quickSkillGate } from "./lib/quick-tools.js";
import { checkChoice, listOptions, quickRoute as quickModelRoute, readChoice, writeChoice } from "./lib/quick-model.js";
import { createGears, NOT_HARD_TEXT } from "./lib/gears.js";
import { dshImport } from "./lib/dsh.js";
import { execFile } from "node:child_process";
import * as fsp from "node:fs/promises";
import { readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, homedir, tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { canDrive, createDriver, DriverError, isOwnCall, watchStrike } from "./lib/driver.js";
import { onHostDispatch } from "./lib/turn-log.js";
import { restrictableNames } from "../qiao-bot/src/dsh/tool-names.js";
import { createDecider, currentTurn, DM_SHOT_QUALITY, devKey, isDevBuild, jobsApart, TURN_ASKS_MAX, turnAsks, watchDecisions, withTurn, yesOf } from "./lib/decide.js";
import { spokenAnswerMore, spokenAnswerPick, spokenAnswerQuestion, spokenDeny } from "./lib/spoken-answer.js";
import { ownNamed, ownQuestion } from "./lib/own-name.js";
import { awayQuestion, awayVerdict, mineAnswer, withMine, talkQuestion, dropQuestion, dropVerdict, finishedQuestion, talkVerdict, unfinishedVerdict } from "./lib/talk-gate.js";
import { resumeQuestion, resumeVerdict } from "./lib/resume-gate.js";
import { createFollowJudge } from "./lib/follow.js";
import { sentenceAnswers, withSentenceQuestions } from "./lib/sentence.js";
import { createIconStore } from "./lib/icons.js";
import { createSeer } from "./lib/seer.js";
import { createWatchCenter, watchRoute } from "./lib/watch-center.js";
import { IN_CHAT, noteRawRead, NO_OTHER_WAY, rawSend } from "./lib/send-raw.js";
import { APP_ALIASES, createAgentState, createRunner, createWatchLiveSlot, dshMessage, plainMessage, printChange, saveBoxOpen, StepError, UserBusyError, WATCH_BG_MAX_S, WATCH_BG_CAP_S, WAKES_MAX } from "./lib/run.js";
import { boardToShot, imageSize, pixelCoordsOn, sameSize } from "./lib/coords.js";
import { labelPixels, placeLabels } from "./lib/marks.js";
import { automaticStrategy, createStrategyStore } from "./lib/auto-strategy.js";
import { selectionProgram, stalledShell } from "./lib/choices.js";
import { routeTask } from "./lib/route.js";
import { boardOf, POLICY_NO_BG, POLICY_NOT_RAN, POLICY_STEP_MS, POLICY_USE, nearMissText, policyAllowed, policyCommand, policyLines } from "./lib/policy.js";

/** policy 写了 `solver <name>`，这台电脑上没有这个解法。 */
const SOLVER_MISSING = "这台电脑上没有这个操作策略。请用 op solvers 查询当前可用的操作策略。";
import { createProgramStore, MIN_STEPS, readScript } from "./lib/programs.js";
import { checkLive, createSolverStore, fits, installBundled, isSolverSpec } from "./lib/solvers.js";
import { DRAFT_WAIT_MS, draftProgram } from "./lib/draft.js";
import { createResident, sandboxReady } from "./lib/resident.js";
import { createLiveDrafter, createLiveRunner, SAY as LIVE_SAY, scrub } from "./lib/live-draft.js";
import { boardText, LIVE_GRID_MAX, LIVE_PROTOCOL } from "./lib/live.js";
import { createSourceGate } from "./lib/source-gate.js";
import { createAppDataGate } from "./lib/app-data.js";
import { createLiveStore, LIVE_COMMAND, liveScriptOf, readLiveScript, sameShape } from "./lib/live-programs.js";
import { stepBoard, userSpliced, verifiedResult } from "./lib/steps.js";
import { planLine } from "./lib/plan.js";
import { install as installStaleShots } from "./lib/stale-shots.js";
import { createMouseLog, dayWriter, mouseCalls } from "./lib/mouse-log.js";
import { CLEAN_EVERY_MS, CLEAN_FIRST_MS, cleanQuick, createEntryPrefs, createQuickPlace, hideQuick, lastEventAt, quickHistory, quickItems, quickRoute, quickTitle, idParts, sessionEvents, sessionPage } from "./lib/quick-sessions.js";
import { createOneSession, oneSessionOn, newerNote } from "./lib/one-session.js";

export const name = "qiao-desktop";
export const TOOL_NAME = "desktop";

/**
 * cua_run_code 什么时候用：工具说明、电脑操作那一节开头、退回的话（lib/gate.js）都用这一句（12-18 提示词审计：三处说法不一）。
 */
const CUA_USE = "desktop 做不到的再用 cua_run_code：拖拽，或者 desktop 说做不了的那一步，写一段程序一次跑完，做完那一段回到 desktop。按同一套规则反复操作用 desktop 的 repeat；能一次算出全部答案的（填数谜题这类）在命令行算好，再用 act 一次填完；每步之后会随机变的（合并数字的格子这类）算不出全部答案：写一个读局面、写下一步的程序，试过以后交给 task 的 policy（宿主每一步自己跑它，约 1 秒一步），不要每一步自己先跑程序再按一个键（一步十几秒）。cua_run_code 的坐标和 desktop 的不通用：换工具以后照它自己的截图重新量。";

/**
 * 网页用哪个（12-18 提示词审计：这里、侧栏浏览器、browser-skill 三处说法打架）：没说用哪个浏览器 → 侧栏浏览器；
 * 用户说在 Safari、Chrome、Edge 里做或正看着它 → desktop 在那个窗口的界面里做（用户 12-18：说了「打开 X」就在界面上做，不先用命令行）；
 * 要他浏览器里的登录、数据但不用在他看着的窗口里做 → browser-skill。
 */
const WEB_USE = "网页：用户没说用哪个浏览器的（查资料、登录后台、填表、发帖）用侧栏浏览器（browser_tab_*）；用户说在 Safari、Chrome、Edge 里做，或者他正看着那个浏览器，就用 desktop 在那个窗口的界面里做；要用他浏览器里的登录、数据，但不用在他看着的窗口里做的，用 browser-skill。";

/** 回复用户时不提做法（12-18 提示词审计：结果里的「控件树」「截图」「读到的字」会被照抄进回复，快捷输入的小卡片最容易）。 */
const NO_HOW = "回复用户时只说做了什么、结果是什么，不说你是怎么看界面、怎么找到位置的。";

/**
 * 位置怎么写（lib/coords.js，12-18）：开着时 click @x,y、where、zoom、draw 都是截图上的像素，宿主换算；
 * QIAO_DESKTOP_PIXEL_COORDS=0 时是窗口里的点（下面 POINTS_TEXT，和原来一字不差）。
 */
const PIXEL_TEXT = {
  click: "click @x,y —— 点这个位置：x、y 是附上的窗口截图上的像素（左上角 0,0），照图上量的写，宿主换算成窗口里的位置；observe where: true 给的 @x,y 是控件中间，直接写；放大图上量的写 click @x,y 放大图。控件树里没有的按钮用它，不用转去 cua_run_code",
  drag: "drag @x1,y1 to @x2,y2 —— 用真实鼠标从这一点按住、拖到那一点再松开（拖列宽行高的分隔线、滑块、把东西拖到别处）；位置和 click @x,y 一样是截图上的像素",
  draw: "draw line x,y x,y … ｜ draw curve x,y …（穿过各点的平滑线）｜ draw loop x,y …（闭合）｜ draw rect 左,上 宽,高 [fill] ｜ draw ellipse 中心x,中心y 横半径,竖半径 [fill] ｜ draw path <SVG 路径 M L H V C S Q T A Z> —— 坐标和 click 一样是截图上的像素，画在 canvas 给的那一块里",
  zoom: "- 要看画面（画布、图片、看不出控件的页面）：observe 或 act 加 shot: true；小图标、小色块看不清就 observe 加 zoom: \"#编号\" 或 zoom: \"x,y,宽,高\"（截图上的像素）放大那一块，放大图上量的位置写 click @x,y 放大图。不用另外截图、不用命令行裁图放大。",
  where: "observe：要控件的位置时给 true，每个控件后面写「@x,y 宽×高」：@x,y 是控件中间，截图上的像素（和 click @x,y 一样）",
  zoomParam: "observe：放大看窗口里的一块（小图标、小色块看不清时）。写 #编号（这个控件和它周围）或 x,y,宽,高（截图上的像素：左上角和宽高）；结果附放大图，放大图上量的位置写 click @x,y 放大图，不用自己裁图、换算",
  layout: "observe / act：附上窗口里看得到的字，按位置一排排写（每排的 y、每个字中心的 x，截图上的像素，和 click @x,y 一样）。看网页里的棋盘、表格这类要看位置的局面，连续做很多步时每批都带上",
};
const POINTS_TEXT = {
  click: "click @x,y —— 点窗口里的这个位置（窗口里的点，左上角 0,0，窗口大小写在「窗口：」那一行；where: true 给的是控件左上角，点中间要加宽高的一半；截图上量的按图的比例换算）。控件树里没有的按钮用它，不用转去 cua_run_code",
  drag: "drag @x1,y1 to @x2,y2 —— 用真实鼠标从这一点按住、拖到那一点再松开（拖列宽行高的分隔线、滑块、把东西拖到别处）；位置和 click @x,y 一样是窗口里的点",
  draw: "draw line x,y x,y … ｜ draw curve x,y …（穿过各点的平滑线）｜ draw loop x,y …（闭合）｜ draw rect 左,上 宽,高 [fill] ｜ draw ellipse 中心x,中心y 横半径,竖半径 [fill] ｜ draw path <SVG 路径 M L H V C S Q T A Z> —— 坐标按画布左上角 0,0 算",
  zoom: "- 要看画面（画布、图片、看不出控件的页面）：observe 或 act 加 shot: true；小图标、小色块看不清就 observe 加 zoom: \"#编号\" 或 zoom: \"x,y,宽,高\" 放大那一块。不用另外截图、不用命令行裁图放大。",
  where: "observe：要控件的位置时给 true，每个控件后面写「@x,y 宽×高」（窗口里的位置，左上角 0,0）",
  zoomParam: "observe：放大看窗口里的一块（小图标、小色块看不清时）。写 #编号（这个控件和它周围）或 x,y,宽,高（窗口里的点，where: true 给的那种）；结果附放大图，不用自己裁图",
  layout: "observe / act：附上窗口里看得到的字，按位置一排排写（每排的 y、每个字中心的 x）。看网页里的棋盘、表格这类要看位置的局面，连续做很多步时每批都带上",
};

const PLATFORM = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "other";
/** 工具说明：pixel 开着时位置按截图像素写。 */
export function descriptionFor(pixel = pixelCoordsOn(), platform = PLATFORM) {
  const t = pixel ? PIXEL_TEXT : POINTS_TEXT;
  return [
  "操作电脑上的原生应用（访达、微信、系统设置、Office、WPS、钉钉、飞书客户端……）：一次调用做完好几步，宿主自己找控件、执行、核对，比一步一步来快得多。读界面、点界面、看画面、在画布上画画都用它。用户说在 Safari、Chrome、Edge 里做，或者他正看着那个浏览器，也用它在那个窗口里做；没说用哪个浏览器的网页活用侧栏浏览器（browser_tab_*）。",
  CUA_USE,
  "连续选择同组控件优先用前台 task，goal 逐字用用户请求，加 seconds:300，省略 policy。宿主会尝试复用或编写规则、试算并逐步核对执行。其他连续操作可用 op solvers 查询可用操作策略。操作策略已启动却没进展时，核对当前界面、启动条件和参数，不搜索安装目录、脚本或会话。向用户描述正在做的操作和实际进度。",
  "op：",
  "- task：只写目标（goal），宿主用快模型看着界面一步步做完、自己核对，最省事也最快（你只调一次）。要几步、要边看边点的事先用它：找到人发消息、在设置里找到某个开关、填表提交、在用户的浏览器里搜索并打开结果。goal 照用户的原话写清楚（发给谁、打什么字、选哪个、要不要发送或提交）；until 写做成后界面上新出现的字（可选，宿主用它核对）。连续的活（玩游戏、一直操作到某个结果）加 seconds：快模型一轮几步，一直做到出现 until 或到时间；棋盘、画布这类画出来的再加 shot: true，每轮附截图给快模型。结果是「✔ 做成了」就直接回复用户；没做成会回原因和现在的界面，再用 act 接着做。要从界面上读出东西告诉用户（天气、价格、查到的结果）时带上 query（比如 最高 温度 ℃），做完把含这些词的行附在结果最后，直接据此回答。画画不用它。",
  `- observe：读当前窗口，回紧凑的控件列表（每行「#编号 角色 "名字" = "值"」）。query 给几个词只看相关的行。${platform === "macos" ? "screen: true 列出屏幕上所有窗口（不用 app）；不要为了找窗口去截全屏、跑命令行。" : ""}`,
  "- act：commands 写几行指令，从上到下做；有一行不成就停，回原因和当前界面。做完回「界面变了什么」；第一次碰这个应用、窗口换了或弹出对话框时回整个窗口。带上 goal（和 task 的一样）时，有一行没成宿主会按目标接着做完，不用回来问你。",
  "- apply：已经知道要填什么时用结构化参数一次做完：menu、fields（{名字: 值}）、checks（{名字: true/false}）、submit、expect。",
  "- table：读窗口里的表格（报表、订单、账单、列表），宿主在本地筛选、排序、算数，回行数、列名、算出的数和前几行。要数行数、求和、比大小、找最新一条时用它，不要自己数、心算。条件写在 table 参数里；area 只读一块（并排两个表时用）；query 只留含这些词的行。读到的行可能含窗口外的（结果第一行会写）；没读到的翻页后再读，别把两次结果重复相加。结果里说不算、读不准的行和格子照实告诉用户。等号后是所有行照算的数；「第 n 行像合计/小计；不算它是 X」只是数对上了：看那一行写的什么，确认是汇总行才用：有「只算明细」就用它；只有几个小计时用「不算第 a、b 行是 Y」；只有一行合计时用它的 X。不像汇总行就用等号后的数、不用提。不带年的日期按今年算；有「如果不带年的日期按离今天最近的年份算，结果是 …」时，看用户说的是哪一年，选对的那个，拿不准就两个都说。act 里也能写一行：table 状态 = 已付款; 金额 > 100; sum 金额; sort 日期 desc（几条用分号隔开，列号写 #2）。",
  "- watch：等 text 出现（gone: true 等它消失），最多 seconds 秒。等画面（加载、进度条、下载、对方回消息这类字等不到的）用 change: \"changed\"（变了）或 \"still\"（停下不动了），area 写盯哪一块（和 zoom 一样，不写是整个窗口），min 写变了百分之几才算；加 shot: true 附上那一刻的截图。用户要长期盯着某个应用（聊天、邮件、后台页面）、持续监听、值守、多应用监控，每个来源只开一次 background: true、change: \"changed\"、report: \"continuous\"，指定 app 和明确 area；忙时继续记录变化，提醒合并。助理会话里后台盯（含下面两种）由宿主请用户确认后才开始。只做提醒，不根据提醒操作电脑。只等一次用 background: true，命中就结束；有限提醒用 report: \"each\"，每次变了、停稳后都告诉你，忙时合并通知。连续两次通知后用户未回应，再次变化时通知并结束。明确指定 seconds 最多 8 小时，未指定最多 24 小时。",
  "用户要你亲手完成的题目、关卡、练习、游戏，靠操作本身做成：不用直接显示答案、自动解、代打这类功能，除非用户明说可以。",
  "第一次要给 app（应用名或 bundle id），之后不给就沿用；window 给标题里的几个字可以选窗口。app 写的应用没开着，宿主会自己打开它：打开应用直接写 {\"op\":\"act\",\"app\":\"应用名\",\"commands\":\"window 前台\"}，不要用 bash 的 open、osascript 去开，也不用先列 /Applications 找。",
  "指令（一行一条，控件名照界面原文写，不用先 observe 也行）：",
  "find 名字 ｜ find 名字 [2]（同名第 2 个）｜ find #编号 —— 执行默认动作（后台，不动鼠标）",
  "rightclick 名字 ｜ rightclick @x,y —— 右键单击，打开上下文菜单或标记目标",
  "doubleclick 名字 ｜ doubleclick @x,y —— 双击（打开看板、文件这类）",
  t.click,
  t.drag,
  "find 用途 —— 只有图标、没名字的按钮和色块按用途写（find 铅笔、find 橙色），宿主看截图按意思找；界面是英文就照英文名写（find Pencil）",
  "fill 名字 = 值 —— 填写并读回核对（值里换行写 \\n）",
  "check 名字 ｜ uncheck 名字 —— 勾到想要的状态",
  "menu 文件 > 导出 —— 走菜单栏",
  "key cmd+s ｜ key return ｜ type 文字 ｜ paste 文字（不按 Fn / 地球键组合：会打开听写这类系统功能）",
  "window 右半 ｜ window 左半 ｜ window 上半 ｜ window 下半 ｜ window 铺满 ｜ window 居中 ｜ window 最小化 ｜ window 全屏 ｜ window 退出全屏 ｜ window 靠左 ｜ window 靠右 ｜ window 移到 100 80 ｜ window 大小 1200 800 —— 摆放这个窗口（移动、改大小、贴边分屏，位置和大小是屏幕上的点），宿主做完读回位置核对。左半、右半、铺满会改窗口大小；用户说拖过去、挪过去、不用放大时用靠左、靠右（大小不变）或移到",
  "window 前台 ｜ window 关闭 ｜ window 隐藏 ｜ window 退出 ｜ window 让开 应用名 —— 调到前台（用户要把应用调到前面、切过去就用它；refresh、observe 只是读，不算调过去）；只关这个窗口；隐藏整个应用；完全退出应用（不强制结束）；把这个窗口挪开、别挡住那个应用的窗口。关闭、退出只在用户这一轮说了要关时做；用户说关闭、关掉、关了某个应用，或者关这个窗口，都是 window 关闭（关最前面那个窗口）；说了退出才是 window 退出；关标签页、文档的按 cmd+w；弹出要不要保存的对话框时宿主停下、不替用户选，用户没同意不点「不存储」这类按钮",
  "submit 发送 —— 提交类按钮，不会重复提交",
  "expect 文字 —— 界面上要出现这段字（等 3 秒）；wait 文字 8s ｜ wait gone 文字 8s ｜ wait 3s（等界面加载完：变过又稳住就接着做，最多等这么久，上限 5 秒）",
  "refresh —— 重读界面并停下，把界面发回来。只是读，不会把应用调到前面：要调到前面用 window 前台",
  "repeat key down|left|right|up until 已完成 120s —— 宿主自己反复按（几个键按顺序试，哪个让界面变了就算一步），出现 until 的字、按哪个都不变、或到时间（默认 30 秒，最多 480）就停，一秒能按好几下；repeat key pagedown until 张三 20s 翻到出现为止；repeat find 下一页 until 订单号 60s。按同一套规则反复操作用它，不用写程序。只能反复按键、点，不反复按回车、删除、组合键，不反复点发送、提交、删除这类按钮；until 没等到算没做成",
  "scroll down ｜ scroll up 一点 ｜ scroll down 3（3 屏）｜ scroll bottom ｜ scroll top —— 用滚轮翻看内容，不动用户的鼠标；窗口里有几块能滚的，在后面加 @x,y 说滚哪一块。找到为止用 repeat key pagedown until 字；列表里找人、找文件先用搜索框。",
  "click #v3 —— 点 observe 列出的「界面上有、控件树里没有的字」那一段（#v 编号）；click 格 2,3 —— 点认出来的格子（第 2 行第 3 列）",
  "click #t3 —— 点 observe 列出的「界面上的块」里那一块（字母一样的图案一样，列在「能点」里的上面没压着）；排成网格的写 click 块 2,3。一批里可以连着点好几块，不用每块看一次截图",
  "click #i3 —— 截图上标了编号的无字图标",
  "画画（用真实鼠标；画完自动附一张截图）：",
  "canvas ｜ canvas #编号 ｜ canvas window —— 选画布（不写就自动找：网页画板找网页里最大的空白区域），回画布大小；之后这个应用里点按钮也用真实鼠标（网页画板的工具栏不认后台点击）",
  t.draw,
  "- 用户让你画（画一只狗、画个图）：选画笔和颜色，用 draw 一笔笔画；不要换成网站的形状工具、贴图、模板拼出来，也不要在网页里跑脚本。",
  "- 画画只用 canvas + draw，不要自己一点点拖鼠标、算平滑曲线。先 canvas 看大小（加 shot: true 看一眼画面），再把整幅画一次写完：选颜色（find 按钮名）和几条 draw 写在同一批。一条 draw 最多 800 个点，复杂的分几条。",
  t.zoom,
  "省时间（每多一次调用要多等几秒）：",
  "- 能交给 task 的就交给 task；已经知道每一步点哪儿时用 act。",
  "- 不用先 observe：按钮、菜单、输入框照界面上的字直接写指令。写错了这一批会停在那一行，并附上整个窗口，下一批照着改。",
  "- 不用在最后加 refresh、observe，也不用再用命令行或截图核对：每行 ✓ 就是做成了，expect 就是核对，宿主做完还会看截图核对一次。结果写「全部做完」时直接回复用户；写「⚠ 看起来没做成」时先看一眼再说。",
  "- 能预见的几步写在同一批里。",
  "- 连续很多步的事（翻页、一条条处理、在格子里一步步走）：看一次就想好接下来的几步（3～10 步），写在同一个 act 里一起做（结果不影响下一步的几步写在一起；发出去、删掉这类有后果的一条一看），加 layout: true 带回做完以后界面上的字和位置，照着想下一段；不要一步一调用。网页里的格子、表格这类要看位置的局面，用 layout 读字和位置，比看截图快（原生应用的格子多半读不到位置，看截图）；画出来的（layout 里没有）就加 shot: true 看截图，照样一次几步。",
  "- 每步之后界面会随机变的不算这一类：程序算不出整局，也不要每一步自己先跑程序再按键（一步十几秒）。",
  `- ${POLICY_USE}`,
  "- 不用算、看着就能做的连续活（一直往下翻、一条条点过去）：交给 task 加 seconds、shot: true，快模型看着按。",
  "- 规则明确、能直接算出全部答案的（填数谜题、凑数算式这类）：先读出整盘（observe 加 layout: true；画在画布上的加 shot: true 看截图），在命令行跑一小段程序算出答案，不要心算一格格推（错一格整盘就废了）；再把答案一个 act 一次填完（一格一行，中间不用看）。程序说无解，多半是哪个数读错了，回去重读。",
  "例：{\"op\":\"task\",\"app\":\"微信\",\"goal\":\"给文件传输助手发：周五下午三点开会\",\"until\":\"周五下午三点开会\"}",
  "例：{\"op\":\"act\",\"app\":\"备忘录\",\"commands\":\"find 新建备忘录\\ntype 周五下午三点开会\\nexpect 周五下午三点开会\"}",
  ].join("\n");
}
export const DESCRIPTION = descriptionFor();

/** 没装 node 命令的机器：用宿主自带的 node 先跑一次再交（复审 12-20）；policy 里原样写这条带引号的路径。 */
export const NODE_HINT = `。这台电脑没有 node 命令时，用自带的 "${process.execPath}" 代替 node（bash 里跑和 policy 里都写这一条，带引号）`;
/**
 * live 参数（大模型自己写实时程序交给前台 task，lib/live-draft.js createLiveRunner）：只给大模型看，不写进给用户的话。
 */
const LIVE_PARAM = "自己写的实时程序交给前台 task（要实时盯着一块区域、马上按键或点，又没有现成的实时策略，宿主当场摸不清时）：policy 写 node 加绝对路径的单个 .mjs 文件（这个会话用 bash 跑过的那条，比如 node /tmp/live.mjs），加 board（x y 宽 高 [行 列]）、seconds，"
  + "live 写声明 {feed: \"frames\" 或 \"stream\", keys: [能按的键：up down left right space、单个小写字母或数字，最多 16 个], click?: [\"left\"]（只有 frames，且 board 是不超过窗口一半的明确区域才许点）, tick?: 毫秒（frames 两次截图隔多久，10～1000）, timed?: true（没有终点、到时间算做完）}。"
  + "程序是 ES 模块，export function step(msg)，每次回一段文字（一行一条）：frames 每帧收 {live: \"frame\", round, t, rect, pixels: {width, height, data（RGB base64）}}；stream 先收 {live: \"setup\", board: {w, h}, shot}，要回 start {\"rect\": [x, y, 宽, 高]（区域里的点）, \"rows\", \"cols\"（各 2～" + LIVE_GRID_MAX + "）, \"classes\": [{\"k\": 一个字母、数字或符号, \"rgb\": [r, g, b]}]}，之后每帧收 {live: \"frame\", round, t, rows（每格认成的字）}；结束收 {live: \"end\"}。"
  + "回 wait、key 键、click @x,y（区域里的点）、done 说明、fail 原因、stuck 原因。宿主在只读得到这一个文件的隔离环境里常驻跑它：只能是单个文件、只用 node 内置模块，不读写文件、不联网；不能用 look、say。先用 bash 拿几帧假数据试过再交；完整写法用 op solvers 加 query: \"live\" 看，被拒时结果里写了哪条没过，不用去本机找实现；这台电脑不支持时去掉 live 照常做" + NODE_HINT;

/** 参数说明：where、zoom 的位置怎么写跟着开关走。 */
export function parametersFor(pixel = pixelCoordsOn(), platform = PLATFORM) {
  const t = pixel ? PIXEL_TEXT : POINTS_TEXT;
  return {
  type: "object",
  properties: {
    op: { type: "string", enum: ["task", "observe", "act", "apply", "watch", "policy", "solvers", "table"] },
    board: { type: "string", description: "前台 task 配实时操作策略（op solvers 里标了「实时」的）：盘面在窗口里的范围，按 x y 宽 高写，位置和 click @x,y 一样（附了截图就照截图上的像素量），需要时接 行 列；策略能自己量的可以只给范围或写 auto。策略要的其余参数接在后面，写法见各策略的说明。要实时盯着、马上反应的一块区域（一有变化就按键或点、跟着动的内容连续操作等）没有对应的实时策略时，也可以只给 board（x y 宽 高，看得出就接 行 列）、不写 policy，宿主先摸清再接手；要点击时给明确的、不超过窗口一半的小区域，不然只按键（这台电脑不支持时照常一步步做）" },
    goal: { type: "string", description: "task（act 也可以带）：要做成的事，照用户的原话写清楚，比如「给文件传输助手发：明天开会」" },
    until: { type: "string", description: "task：做成后界面上会出现的字（可选，宿主用它核对）" },
    rounds: { type: "number", description: "task：最多做几轮（默认 3，最多 5）" },
    app: { type: "string", description: "应用名或 bundle id，比如 \"微信\"、\"Safari\"、\"com.apple.finder\"" },
    window: { type: "string", description: "窗口标题里的几个字（可选）" },
    commands: { type: "string", description: "act：几行指令" },
    query: { type: "string", description: "observe：只看含这些词的行（空格分开）。act / task：做完以后把含这些词的行附在结果最后（要读出界面上的东西回答用户时用）。table：只留含这些词的行。solvers：写 live 看自己写实时程序的协议" },
    menu: { type: "string", description: "apply：菜单路径，比如 \"文件 > 导出\"" },
    fields: { type: "object", additionalProperties: { type: ["string", "number"] }, description: "apply：{控件名: 要填的值}" },
    checks: { type: "object", additionalProperties: { type: "boolean" }, description: "apply：{控件名: 勾上/取消}" },
    submit: { type: "string", description: "apply：最后按的提交按钮" },
    expect: { type: "string", description: "apply：提交后界面上要出现的字" },
    text: { type: "string", description: "watch：要等的字" },
    gone: { type: "boolean", description: "watch：等它消失" },
    change: { type: "string", enum: ["changed", "still"], description: "watch：按画面等（不写 text）：changed 等它和开始时比变了，still 等它停下不动（连着约 1 秒没变）" },
    area: { type: "string", description: "watch change：盯窗口里的哪一块，写法和 zoom 一样（#编号是这个控件本身）；不写是整个窗口。table：只读这一块里的表格" },
    table: { type: "object", description: "table：条件，都可选，列写列名或列号（1 起）。where: [{col, op: = != > >= < <= contains notcontains empty notempty, value}]（数字、日期按大小比）；sum / avg / max / min: 列或列的数组；count: true（行数）或列；sort: {col, desc}；diff: {a, b, as}（加一列 a−b，之后能按 as 算）；latest: true（按日期列取最新一行）或 {col, by}（by：每组各取最新）；rows: 附几行（默认 5～10，最多 50）。例 {\"where\":[{\"col\":\"状态\",\"op\":\"=\",\"value\":\"已付款\"}],\"sum\":\"金额\"}" },
    min: { type: "number", description: "watch change：变了这一块的百分之几才算（默认 0.3）" },
    background: { type: "boolean", description: "task（给了 seconds 的连续活）：放到后台做，工具马上返回；快模型先做，写好程序再用 op policy 交给它。watch change：在后台一直盯着，工具马上返回" },
    report: { type: "string", enum: ["once", "each", "continuous"], description: "watch background：continuous 持续监听，变化登记与处理互不等待；once（默认）等到一次就结束并通知你；each 一直盯，每次变了、画面停稳后通知你一次（配 change: \"changed\"）" },
    gap: { type: "number", description: "watch background report each：两次通知之间至少隔几秒（默认 30）" },
    policy: { type: "string", description: "优先用本机已有的 solver 名称（op solvers 可查），交给 task 或 op policy。自写程序每一步交给这条命令算（这个会话用 bash 跑过、试过的那段程序，比如 python3 /tmp/play.py）：宿主把局面 JSON 从标准输入给它，照它写的下一步做，不经过模型。结果里提到存过的实时处理（live 加编号）时，前台 task 写 policy: \"live 编号\" 加 board 就能用；自己写的实时程序配 live 参数交" },
    live: { type: "object", description: LIVE_PARAM },
    seconds: { type: "number", description: "watch：最多等几秒（默认 10，最多 60；background 最多 28800 即 8 小时，不写最多 24 小时）；task：连续的活最多做几秒（最多 480），不给就按 rounds" },
    // 只在 Mac 上列得出（lib/seer.js windows）：别的系统上不写这个参数
    ...(platform === "macos" ? { screen: { type: "boolean", description: "observe：给 true 列出屏幕上所有窗口（哪个应用、标题、谁在前面、谁压着谁），不用写 app。用户说的窗口、弹窗不知道是哪个应用的，先用它" } } : {}),
    where: { type: "boolean", description: t.where },
    shot: { type: "boolean", description: "要看画面时给 true：结果附一张窗口截图（画布、图片、看不出控件的页面）" },
    layout: { type: "boolean", description: t.layout },
    zoom: { type: "string", description: t.zoomParam },
  },
  required: ["op"],
  additionalProperties: false,
  };
}
export const PARAMETERS = parametersFor();

export function solverCatalog(entries) {
  const names = entries.filter((e) => /^[a-z][a-z0-9-]{0,30}$/.test(e.name) && /^[\p{L}\p{N} -]{1,40}$/u.test(e.title))
    .map((e) => e.title + " → solver " + e.name + (e.match?.live ? "（实时，前台 task 加 board）" : ""));
  return names.length ? "当前可用的操作策略有 " + names.join("、") + "。按目标和界面选用 task 对应 policy。同组控件的连续选择优先用前台 task，goal 用用户原话，加 seconds，不带 policy。先准备好应用，缺少参数时先确认，不要逐步猜点。" : "";
}

/** 用户停下第 turn 轮时，这个会话后台在做的（bg）要不要一起停。shared：固定会话，几件事共用一个，只停这一轮自己开的。 */
export const stopsWithTurn = (bg, turn, shared) => !shared || bg.turn === undefined || bg.turn === turn;

/** 这一次做的是哪种。漏写 op（12-18 无边记：写了 commands 没写 op，连着两次报错，白等两轮）：有指令就是 act，有 goal 就是 task，都没有就是 observe。 */
const opOf = (args) => (typeof args?.op === "string" && args.op.trim() ? args.op.trim()
  : String(args?.commands ?? "").trim() ? "act" : String(args?.goal ?? "").trim() ? "task" : args?.table != null ? "table" : "observe");

/** 工具本体。`driverFor(exec)` 可换（测试用假的）。 */
export function createDesktopTool({ clickedFor, earlierFor, chainFor, fullAskFor, heardFor, yieldFor, newerFor, turnIdFor, log, layouts, priors, strategyStore, driverFor, decide, imageBytes, shrink, zoom, markIcons, emptyShot, onShotDenied, pixels, see, tiles, region, watchLive, icons, states = new WeakMap(), recipes = () => BUILTIN_RECIPES, platform = PLATFORM, onCall, onResult, sayFor, preAppFor, mentionFor, frontAppFor, pointFor, askedFor, planFor, turnFor, userTurnFor, taskEarly, installedId, launchApp, keyboardFor, ranFor, jobsFor, programs, livePrograms, solvers, residentFor, liveSandbox = sandboxReady(), liveDraftDir, accuracyFirst = false, timingLog, boardLog, roundLog, frameLog, mouseLog, screenWindows, screens, hideTitlesFor, incognitoFor, backgrounds, roundOf, deskFor, onBackgroundEnd, notifyFor, noticeFor, awake, confirmFor, watchStarted, monitorJobs, watchCenter = createWatchCenter(), pixelCoords = pixelCoordsOn(), appQuits = new Map() }) {
  const stateOf = (agent) => stateIn(states, agent);
  // 每步局面的开发记录（boards.jsonl）：只在开发版（给了 timingLog、boardLog）且确定不是无痕会话时给。
  const boardLogFor = (exec) => (timingLog && boardLog && incognitoFor?.(exec) === false ? boardLog : null);
  // 这个窗口存过的程序，一轮只提一次（lib/programs.js）。
  // policy 写的命令 → 每一步怎么跑：装着的解法、存过的程序、这个会话 bash 跑过的命令；都不是回 null。
  const policyFor = (driver, cmd, exec) => {
    // 每步局面记进 boards.jsonl 只在开发版、而且不是无痕会话时（同 liveLog、frameLog）。
    const boardLog = boardLogFor(exec);
    const sol = solvers?.commandFor(cmd);
    if (sol) return programFor(driver, sol.command, null, null, { ...sol, resident: residentFor ? residentFor(sol) : createResident({ file: sol.file, arg: sol.arg, check: sol.check }) }, boardLog);
    if (isSolverSpec(cmd)) return null;
    const saved = programs?.byCommand(cmd) ?? null;
    if (!saved && !policyAllowed(cmd, ranFor?.(exec) ?? [])) return null;
    return programFor(driver, cmd, saved, programs, null, boardLog);
  };
  // 这个会话能不能用 bash（lib/driver.js canShell）：不能的（Windows 这类会话）不提解法、不写草稿，交上去也跑不了（12-19 复审）。
  // 测试里的假 driver 没有 canShell：有 shell 就算能。
  const shellOk = (driver) => (typeof driver?.canShell === "function" ? Boolean(driver.canShell()) : typeof driver?.shell === "function");
  // 局面合某个解法（lib/solvers.js）：一轮提一次怎么写，模型就不用自己写程序。看的是最近读到的格子、图块的形状。
  const solverHint = (state, turn, driver) => {
    if (!solvers || !state.sight || !shellOk(driver)) return "";
    const board = boardOf({ grid: state.sight.grid ?? null, tiles: state.sight.tiles ?? null });
    const page = JSON.stringify([state.app, state.sight.windowId, state.sight.pageTitle]);
    if (page !== state.solverPage) {
      state.solverPage = page;
      state.solverShown = new Map();
    }
    const matched = solvers.matching(board);
    for (const entry of solvers.all?.() ?? []) {
      if (entry.match?.live && entry.title && state.sight.pageTitle?.includes(entry.title)) matched.push(entry);
    }
    const fresh = matched.filter((e) => state.solverShown.get(e.name) !== (turn ?? 0));
    if (!fresh.length) return "";
    for (const e of fresh) state.solverShown.set(e.name, turn ?? 0);
    return fresh.map((e) => e.match?.live ? `窗口标题可能对应「${e.title}」。确认玩法和参数后用前台 task，policy: "solver ${e.name}"，${e.arg}。` : `这个局面有匹配的操作策略「${e.title}」（${e.about}）：要一步步做下去的，直接交给 task 写 policy: "solver ${e.name}"（${e.arg}；加 seconds、shot: true），不用自己写程序；不是这种玩法就别用。这是给你用的，回复里别跟用户提。`).join("\n");
  };
  /**
   * 后台刚开做、没给程序：等它第一轮读到局面（最多几秒），局面合某个解法就说怎么交；不合就让快模型照这一局写一份草稿，
   * 交给大模型看一眼、用 bash 试跑、交给 op policy（宿主不替它跑：policy 只认这个会话 bash 跑过的命令）。
   * 局面里没有格子、块的（不是一步步算的活）、等不到、写不出：回空。
   */
  const offerFor = async (live, state, exec, args, signal) => {
    const planner = planFor?.(exec);
    if (!solvers && typeof planner?.text !== "function") return "";
    if (!shellOk(live.driver)) return "";
    const t0 = Date.now();
    while (!live.lastView?.board?.seen && !live.lastView?.board?.controls && !live.lastView?.board?.choices && Date.now() - t0 < 5000 && state.background === live && !signal.aborted) await new Promise((r) => setTimeout(r, 100));
    if (signal.aborted) return "";
    if (live.policy?.solver) return "已核对当前窗口并启用 solver " + live.policy.solver + "，无需重复交接。";
    const view = live.lastView;
    const board = view?.board;
    if (board?.controls && !board.choices && state.background === live && !live.policy)
      return "遇到连续同类操作，先用 observe 核对最新控件状态。规则稳定且输入足够时编写策略，试跑后用 op policy 交给后台。";
    if (!board?.choices && (!board?.seen || !(board.grid || board.blocks || board.tiles))) return "";
    const fits = solvers?.matching(board) ?? [];
    if (fits.length) {
      return fits.map((e) => `这个局面有匹配的操作策略「${e.title}」（${e.about}）：直接 desktop {"op":"policy","policy":"solver ${e.name}"}（${e.arg}），不用自己写程序；不是这种玩法就别用。这是给你用的，回复里别跟用户提。`).join("\n");
    }
    if (typeof planner?.text !== "function") return "";
    const left = DRAFT_WAIT_MS - (Date.now() - t0);
    if (left <= 0) return "";
    // 写草稿这十几秒里指针旁边说着在做什么（用户 12-20：不然以为做不到）；口吻像人在做事，不提实现。
    const say = (text) => { try { sayFor?.(exec)?.(text, null, "look"); } catch { /* 指针只是给人看的 */ } };
    say(LIVE_SAY.start);
    // 等不及（时限先到）、用户停下了：草稿那一问一并取消（12-19 复审），晚写出来的也不留文件（lib/draft.js）。
    const quit = new AbortController();
    const asked = draftProgram({ planner, goal: String(args?.goal ?? ""), window: view.window ?? "", board, signal: AbortSignal.any([signal, quit.signal]), fs: fsp });
    // 写出来的草稿目录记在 live 上：job 结束时没被采用的删掉（存程序存的是另一份副本，删了不影响）。
    void asked.then((d) => { if (d?.dir) live.keepDraft?.(d); }, () => {});
    let timer;
    let onAbort;
    const d = await Promise.race([
      asked,
      new Promise((r) => { timer = setTimeout(() => r(null), left); }),
      new Promise((r) => { onAbort = () => r(null); signal.addEventListener("abort", onAbort, { once: true }); }),
    ]).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      quit.abort();
    });
    if (signal.aborted) return "";
    if (!d?.file) { say(OFFER_SAY.miss); return ""; }
    say(OFFER_SAY.got);
    return `快模型照这一局写了一份程序草稿（开头的注释是它定的规则）：\n\`\`\`js\n${d.code}\n\`\`\`\n`
      + `先确认代码只读局面、只打印下一步，没有别的读写文件、起进程、联网，再用 bash 原样跑一次 ${d.trial}，写得出下一步就 desktop {"op":"policy","policy":${JSON.stringify(d.command)}}；`
      + "规则不对、做了别的事就别用，自己写。这是给你用的，回复里别跟用户提程序。"
      + OFFER_TELL;
  };
  const savedHint = (state, turn, driver) => {
    if (!programs && !livePrograms) return "";
    const cur = state.current;
    const win = (cur?.windows ?? []).find((w) => w.windowId === (cur?.readWindowId ?? cur?.focusedWindowId));
    const app = state.appInfo?.name ?? state.selector ?? "";
    state.savedShown ??= new Map();
    const fresh = (programs?.forWindow(app, win?.title ?? "") ?? []).filter((e) => state.savedShown.get(e.name) !== (turn ?? 0));
    for (const e of fresh) state.savedShown.set(e.name, turn ?? 0);
    const lines = fresh.map((e) => `这个窗口存过做成过的程序（上次：${clip(e.goal, 40)}，${e.steps} 步，局面 ${e.shape}）：同样的连续活交给 task 写 policy: "${e.command}"（加 seconds、shot: true），一开始就由它接手，不用再写；要求不一样（开新局、目标不同）就别用。这是给你用的，回复里别跟用户提程序、存过这些。`);
    // 存过的实时程序（lib/live-programs.js）：同样只提，不自动接手（同一个窗口换了要求，照跑会做错）。最近用过的最多 2 条。
    // 来自 index.json 的字都过 scrub（去换行、控制字符、截短）：文件不全信。区域、键在读回来时已经核过是数和白名单里的键。
    const lives = (livePrograms?.forWindow(app, win?.title ?? "") ?? []).filter((e) => state.savedShown.get(`live:${e.name}`) !== (turn ?? 0));
    for (const e of lives) state.savedShown.set(`live:${e.name}`, turn ?? 0);
    // 存的区域是窗口里的点：模型写的 board 按它手上那张截图算，给它看之前换成那张上的；没给过它截图的（或窗口大小变了）不写数。
    const given = win ? state.coords?.get(`${state.app ?? ""}|${win.windowId ?? ""}`)?.given ?? null : null;
    const place = (e) => !pixelCoordsOn() || !driver?.screenshot ? e.board : given && sameSize(given, win.bounds) ? boardToShot(given, e.board) : null;
    const boardSaid = (e) => { const b = place(e); return b ? `"${b}"` : "照现在的截图量（和上次同一块）"; };
    lines.push(...lives.map((e) => `这个窗口存过做成过的实时处理（上次：${scrub(e.goal, 40)}，区域 ${scrub(place(e) ?? "照截图量", 40)}，${scrub(e.spec.feed, 10)}，键 ${scrub(e.spec.keys.join(" "), 60) || "无"}${e.spec.click.length ? "，可点" : ""}）：同样的活用前台 task 写 policy: "${e.command}"，board: ${boardSaid(e)}，加 seconds，宿主核对后直接接手；区域变了、要求不一样就别用。这是给你用的，回复里别跟用户提程序、存过这些。`));
    return lines.join("\n");
  };
  /**
   * 前台实时通道跑一趟的结果 → 存下做成了的实时程序、给存过的记一次（lib/live-programs.js）。无痕会话都不记（同回合类）。
   * entry：用的是存过的哪条（null 是当场写的、大模型交来的）。悄悄存，结果里不说；下一轮结果里才提（savedHint）。
   */
  const liveDone = (exec, agentKey, goal, entry) => async (r) => {
    if (!livePrograms || incognitoFor?.(exec) !== false) return;
    if (entry) {
      // 到时间一个动作都没有（「一直没动」）可能只是这段时间区域里没有要处理的变化：存过的不记失败。
      const idle = r.cause === "time" && !r.acts;
      if (r.won) await livePrograms.used(entry, true);
      else if (r.fault && !idle) await livePrograms.used(entry, false);
      return;
    }
    if (!r.won) return;
    const st = stateOf(agentKey);
    const saved = await livePrograms.save({ app: st.appInfo?.name ?? st.selector ?? "", window: r.window, text: r.program.text, spec: r.program.spec,
      board: r.board, click: r.click, bounds: r.bounds, goal, frames: r.frames, acts: r.acts });
    if (saved) { st.savedShown ??= new Map(); st.savedShown.set(`live:${saved.name}`, turnFor?.(exec) ?? 0); }
  };
  /**
   * task 的 policy 是存过的实时程序（live 编号）或附了 live 声明：核对后回 createLiveRunner（当 deps.liveDraft），不合规矩抛 StepError。
   * - 都要前台、给 board、有 strict 沙箱（没沙箱就让它不带 live 照旧做）。
   * - 存过的：核指纹，对不上删掉不用。
   * - 大模型交来的：这个会话 bash 跑过这条命令（policyAllowed），命令只认 node 加绝对路径的单个 .mjs/.js 文件，声明过 checkLive。
   *   宿主把那个文件读出来（核指纹）复制进草稿目录跑；它 import 别的本地文件会因为沙箱读不到而失败（预期如此）。
   */
  const liveRunnerFor = async ({ cmd, args, exec, agentKey }) => {
    const saved = LIVE_COMMAND.test(cmd);
    if (args?.background) throw new StepError("实时处理要前台 task，去掉 background");
    if (!(typeof args?.board === "string" && args.board.trim())) throw new StepError("实时处理要给 board：区域在窗口里的范围 x y 宽 高，看得出就接 行 列");
    if (!liveSandbox) throw new StepError(saved ? "这台电脑上没法安全地跑存过的实时处理：去掉 policy 照常做" : "这台电脑上没法安全地常驻跑自己写的实时程序：去掉 live，照旧用 policy 交一步步算的程序，或者自己看着做");
    const common = { fs: fsp, ...(liveDraftDir ? { root: liveDraftDir } : {}), sandbox: liveSandbox, residentOf: (x) => (residentFor ? residentFor(x) : createResident(x)) };
    const goal = String(args?.goal ?? "");
    if (saved) {
      await livePrograms?.load();
      const entry = livePrograms?.byCommand(cmd) ?? null;
      if (!entry) throw new StepError("这个编号没有存过的实时处理（可能已经删了）：去掉 policy 照常做");
      if (!(await livePrograms.intact(entry))) {
        await livePrograms.forget(entry);
        throw new StepError("存过的实时处理文件被改过或不在了，不能用：去掉 policy 照常做");
      }
      // 用之前核：是这个应用、这个窗口存的，这次的区域和存的相近（sameShape）；不是就不用，也不记失败。
      const load = async ({ window, board }) => {
        const st = stateOf(agentKey);
        if (!livePrograms.fits(entry, st.appInfo?.name ?? st.selector ?? "", window)) return { refuse: "存过的这条不是这个窗口的" };
        if (!sameShape(entry.shape, board)) return { refuse: `区域和存的那块对不上` };
        return livePrograms.read(entry);
      };
      return createLiveRunner({ ...common, load, onDone: liveDone(exec, agentKey, goal, entry),
        handback: "存过的这次没接上：去掉 policy 照常做（给 board 不写 policy 让宿主重新摸，或者一步步做）。这是给你用的，回复里别跟用户提。" });
    }
    // 大模型自己写的被拒：附上协议要点（LIVE_PROTOCOL），照着改，不用去本机找实现（12-20）。
    const ran = ranFor?.(exec) ?? [];
    if (!policyAllowed(cmd, ran)) throw new StepError("带 live 的 policy 只认这个会话用 bash 原样跑过的那条 node 命令：先用 bash 单独、原样跑一次那一条（比如 node /tmp/live.mjs，不带 ; echo 这类，能正常退出就行），再原样写进 policy" + nearMissText(cmd, ran) + NODE_HINT + "\n" + LIVE_PROTOCOL);
    if (!liveScriptOf(cmd)) throw new StepError("带 live 的 policy 只认 node 加绝对路径的单个 .mjs/.js 文件（比如 node /tmp/live.mjs），后面不带参数；程序只能是单个文件、只用 node 内置模块" + NODE_HINT + "\n" + LIVE_PROTOCOL);
    let declared = args.live;
    if (typeof declared === "string") { try { declared = JSON.parse(declared); } catch { declared = null; } }
    if (!checkLive({ ...(declared && typeof declared === "object" && !Array.isArray(declared) ? declared : {}), grid: "maybe" }))
      throw new StepError("live 声明不合规矩：feed 只能是 frames 或 stream；keys 只能是 up down left right space、单个小写字母或数字，最多 16 个；stream 不能点；tick 10～1000；timed 是 true 或 false\n" + LIVE_PROTOCOL);
    return createLiveRunner({ ...common, load: () => readLiveScript(fsp, cmd).then((r) => (r.text ? { ...r, live: declared } : r)), onDone: liveDone(exec, agentKey, goal, null),
      handback: "改好程序、用 bash 再试过后再交，或者去掉 live 照常做。这是给你用的，回复里别跟用户提程序。\n" + LIVE_PROTOCOL });
  };
  // 后台盯着的 job（最多 WATCH_BG_MAX 个）；它们合起来占的 live 名额（同一时间只给一个）。
  const watching = new Set();
  // 每个 Agent 连着在前台盯了几次（中间没做别的）。
  const loops = new WeakMap();
  const liveSlot = createWatchLiveSlot();
  /**
   * 后台一直盯着（watch 带 background，12-19）：runner 照常选应用、读界面、算要盯的那一块（lib/run.js watchLong），
   * 盯上了（watchOut.begin）才起 dsh 的 job、回大模型「已经在后台盯着」；前面出错（没这个窗口、area 写错）直接回错，不起 job。
   * 用一份自己的 Agent 状态：只读不点，前台照常用这个应用、换窗口，互不影响（不占 state.background，不挡别的操作）。
   * 等到一次（once）：job 结束，dsh 通知、叫醒大模型。每次变了都报（each）：notifyFor 在 job 不结束时叫醒大模型；
   * 叫不醒（没有这个办法）watchLong 把这次写进结果、结束 job，由 dsh 叫醒。
   * 用户停下这个会话里别的事不停它（只看画面、不动键盘鼠标，用户 12-19：不该被连带停掉）：停它用 job 自己的停止（job_kill、
   * 任务卡片）；插件卸下时停（backgrounds，键是「watch:会话 id#job id」）。盯着的时候屏幕不熄（lib/awake.js）。
   * 助理（Bot）在后台盯（once、each、continuous 都算）：盯上之前宿主在会话里出确认卡（confirmFor，qiao-bot 的确认卡），
   * 写明盯哪个应用、哪个窗口、多久，本机用户点「开始」才起 job，时长从点了开始算；点「不用了」、没人点、用户停下都不盯。
   * 助理的每次变了都报（each）叫醒的那一轮和持续监听一样只提醒：标成 monitor，宿主拦下操作电脑的工具。
   * Agent 会话是用户自己让它做的，不出卡，each 叫醒后照常可以看。
   */
  const watchInBackground = async ({ runner, watchOut, state, input, exec }) => {
    exec?.signal?.throwIfAborted?.();
    const jobs = jobsApart(jobsFor?.(exec));
    if (!jobs) return { ok: false, text: "✗ 这里起不了后台，盯不了很久：去掉 background，最多等 60 秒", lines: [], stats: {} };
    if (watching.size >= WATCH_BG_MAX) return { ok: false, text: `✗ 后台已经在盯着 ${watching.size} 个了：先用 job_kill 停掉一个再盯`, lines: [], stats: {}, code: "many" };
    const own = { ...createAgentState(), app: state.app, selector: state.selector, appInfo: state.appInfo, apps: new Map(state.apps), appInfos: new Map(state.appInfos), windowId: state.windowId };
    const ac = new AbortController();
    const owner = exec?.agent?.id;
    const sid = exec?.agent?.session?.id;
    const notify = notifyFor?.(exec) ?? null;
    let handle = null;
    let id = null;
    let key = null;
    let began;
    const begun = new Promise((r) => { began = r; });
    let finished;
    const ended = new Promise((r) => { finished = r; });
    const stop = (reason) => {
      if (continuous) ac.abort(reason);
      try { jobs.kill(id, owner, reason); void Promise.resolve(jobs.wait(id, 15_000, owner)).catch(() => {}); } catch { ac.abort(reason); }
    };
    const note = (line) => { try { handle?.append(`${line}\n`); } catch { /* 只是进度 */ } };
    watchOut.progress = (line) => { try { handle?.updateProgress(clip(line, 80)); } catch { /* 只是进度 */ } };
    // 送一次（each）：叫得醒大模型就写进 job 输出（job_output 也看得到），回 true；叫不醒回 false，watchLong 结束 job。
    // 会话闲没闲（忙的时候 watchLong 先攒着，闲了再送）、用户开过几次口（连着叫醒的次数按它清零）。
    if (notify?.send) {
      watchOut.send = (text, summary, form) => {
        let woke = false;
        const wake = monitorWake(text, form, Boolean(confirm));
        try { woke = notify.send(wake.text, summary, wake.form) === true; } catch { woke = false; }
        if (woke) note(wake.text);
        return woke;
      };
      watchOut.idle = () => { try { return notify.idle?.() !== false; } catch { return true; } };
      watchOut.gone = () => { try { return notify.gone?.() === true; } catch { return false; } };
      watchOut.userTurns = () => { try { return Number(notify.userTurns?.() ?? 0); } catch { return 0; } };
    }
    // 后台盯合起来最多占一个 live 名额（留一个给前台的 watch，lib/seer.js 一共两个）。
    watchOut.liveSlot = liveSlot;
    const continuous = String(input.report ?? "").trim() === "continuous";
    const ttl = Number(input.seconds) > 0 ? Math.min(WATCH_BG_MAX_S, Number(input.seconds)) : WATCH_BG_CAP_S;
    // 助理在后台盯都要用户点确认卡；拿不到确认的办法（qiao-bot 没加载）就不盯。
    const confirm = confirmFor?.(exec) ?? null;
    let declined = null;
    let subscription;
    if (continuous && !sid) throw new StepError("持续监听需要有效会话");
    // 只有持续监听离不开监听记录：once / each 记不上（存储坏了）照样盯，只是会话里的监听条看不到。
    if (sid) {
      try {
        subscription = await watchCenter.open({
          sessionId: sid, persistent: true,
          mode: continuous ? "continuous" : input.report === "each" ? "each" : input.change === "still" ? "still" : "once",
          goal: askedFor?.(exec),
          isPrivate: () => incognitoFor?.(exec) !== false,
          area: String(input.area ?? "").trim(), expires: Date.now() + ttl * 1000,
          signal: ac.signal, notice: continuous ? watchOut : null,
          gapMs: Number(input.gap) > 0 ? Math.max(5, Math.min(3600, Number(input.gap))) * 1000 : undefined,
          stop: () => stop("用户停止监听"),
        });
      } catch {
        if (continuous) throw new StepError("持续监听无法启动，请检查会话和本地存储");
        subscription = undefined;
      }
    }
    if (subscription) {
      watchOut.logRun = subscription.log;
      watchOut.capture = subscription.capture;
      watchOut.health = subscription.health;
    }
    watchOut.begin = async (what, target) => {
      if (ac.signal.aborted || watching.size >= WATCH_BG_MAX) return null;
      if (confirm) {
        const app = clip(String(target?.appName || own.appInfo?.name || own.selector || input.app || "").trim(), 40);
        const title = clip(String(target?.title ?? "").trim(), 60);
        let answer = "declined";
        try { answer = await confirm.ask({ app, title, seconds: ttl, long: longText(ttl) }); } catch { answer = "declined"; }
        if (answer !== "started") { declined = answer; return null; }
        if (ac.signal.aborted || watching.size >= WATCH_BG_MAX) return null;
      }
      try {
        id = jobs.start({
          kind: "desktop",
          label: `desktop · 盯着${clip(what, 40)}`,
          toolCall: { callId: exec?.callId, rootCallId: exec?.rootCallId },
          ...(owner !== undefined ? { owner } : {}),
          run: (h) => {
            handle = h;
            const release = awake?.hold();
            const done = ended.then((r) => {
              release?.();
              watching.delete(id);
              if (key !== null) backgrounds?.delete(key);
              if (r.error === undefined) {
                note(`\n${String(r.out?.text ?? "")}`);
                return { status: "completed", exitCode: r.out?.ok === false ? 1 : 0, detail: clip(String(r.out?.text ?? "").split("\n")[0], 120) };
              }
              if (ac.signal.aborted) return { status: "killed", detail: "停下了" };
              const why = r.error instanceof StepError ? r.error.message : dshMessage(r.error);
              note(`✗ ${why}`);
              return { status: "failed", detail: clip(why, 120) };
            });
            return { done, cancel: (reason) => ac.abort(reason) };
          },
        });
      } catch {
        return null;
      }
      // 助理的监听、持续监听只提醒：结束时 dsh 的 job 结束通知叫醒的那一轮也只提醒（宿主按 job id 认，index.js monitorJobOf）。
      if (confirm || continuous) markMonitorJob(monitorJobs, id);
      try {
        const label = [target?.appName || own.appInfo?.name || own.selector || input.app, target?.title].filter(Boolean).join(" · ");
        // 用户点了「开始」的这张卡才能占用这次确认（qiao-bot 按卡发的 token 记着，一张卡只起一个监听）。
        if (confirm && confirm.bind(id) !== true) {
          stop("无法确认助理任务归属");
          return null;
        }
        // 时长从这一刻（用户点了「开始」以后）算，不算等用户点卡的那段。
        subscription?.begin(clip(label || "窗口", 120) + " · " + id, target?.rect, target?.appName, Date.now() + ttl * 1000);
      } catch { stop("无法建立监听"); return null; }
      watching.add(id);
      try { watchStarted?.(); } catch { /* 只是让计数早点刷新 */ }
      key = `watch:${sid ?? ""}#${id}`;
      if (key !== null) backgrounds?.set(key, { live: { id, goal: what }, stop });
      began({ id, what });
      return id;
    };
    // 盯上之前用户点了停止（这次调用的 exec.signal）：直接停。盯上以后只认 job 的停（ac）：这次调用结束了它还要接着盯。
    exec?.signal?.throwIfAborted?.();
    const onAbort = () => ac.abort(exec.signal.reason);
    exec?.signal?.addEventListener?.("abort", onAbort, { once: true });
    const running = runner.run(own, { ...input }, ac.signal);
    running.then(out => { subscription?.finish(!out.ok); finished({ out }); },
      error => { subscription?.finish(true); finished({ error }); });
    let first;
    try {
      first = await Promise.race([begun, running.then((out) => ({ out }))]);
    } finally {
      exec?.signal?.removeEventListener?.("abort", onAbort);
    }
    if (!first.id) return declined === "unavailable"
      ? { ok: false, text: "✗ 这里不能一直盯着：请用户在助理的私聊里说，宿主会请用户确认后开始。", lines: [], stats: {} }
      : declined ? { ok: false, text: "✗ 用户没有点「开始」，这次不盯。不用再问，用户想盯时会自己说。", lines: [], stats: {} }
        : first.out;
    // 起了 job 以后才停的（用户这会儿点了停止）：照 job 的停走。
    if (exec?.signal?.aborted) stop("用户停下了");
    const each = String(input.report ?? "").trim() === "each";
    const secs = longText(Number(input.seconds) > 0 ? Math.min(WATCH_BG_MAX_S, Number(input.seconds)) : WATCH_BG_CAP_S);
    return {
      ok: true,
      text: `✓ 已经在后台盯着${first.what}（${first.id}，最多 ${secs}）。${continuous ? "持续记录变化，忙时合并提醒。在会话里的监听条可以看、停下" : each ? `画面变化并停稳后通知，忙时合并通知。连续 ${WAKES_MAX - 1} 次未回应，再次变化时通知并结束` : "等到后通知并结束"}。要停用 job_kill ${first.id}。`,
      lines: [],
      stats: {},
    };
  };
  return {
    name: TOOL_NAME,
    description: descriptionFor(pixelCoords, platform),
    parameters: parametersFor(pixelCoords, platform),
    output: { schema: {}, render: (_args, value) => [{ type: "text", text: value?.text ?? "" }, ...(value?.image ? [{ type: "image", attachment: value.image }] : [])],
      // 宿主核对过做成了（run.js stats.verified）：快捷输入框不等模型的收尾话，先出结果（lib/quick.js doneMeta）
      presentationMeta: (_args, value) => doneMeta(value) },
    // 画画一个点一个点地移真实鼠标，画得多要等久。
    timeoutMs: 600_000,
    // 这次调用是哪一句话里的：问决策模型都带它的号（decide.js withTurn，知识库按句计数）；快捷输入 B 路自己就在那句里，不另给
    execute: (args, exec) => withTurn(turnIdFor?.(exec) ?? "", async () => {
      // 这次调用开始以后用户又插了话没有（N2）：一开始就取，lib/run.js 每个会改东西的动作前问
      const interrupted = heardFor?.(exec);
      const programYield = yieldFor?.(exec);
      // board 写成对象、数组的先换成说明里的那一串（lib/live.js boardText）：后面各处都只认字符串。
      if (args?.board != null) args = { ...args, board: boardText(args.board) };
      const op = opOf(args);
      if (!["task", "observe", "act", "apply", "watch", "policy", "solvers", "table"].includes(op)) throw new Error("op 要是 task / observe / act / apply / watch / policy / solvers / table");
      if (op === "solvers") {
        // 自己写实时程序的协议要点（query: "live"）：照这个写，不用去本机找实现（12-20）。
        if (String(args?.query ?? "").trim().toLowerCase() === "live") return { ok: true, text: LIVE_PROTOCOL, lines: [], stats: {} };
        const entries = solvers && shellOk(driverFor(exec)) ? solvers.all() : [];
        const text = entries.length ? entries.map((e) => `${e.title}（${e.about}） task policy: "solver ${e.name}"${e.match?.live ? "（实时，前台 task 加 board）" : ""}，${e.arg}`).join("\n") : "当前会话没有可用的操作策略";
        return { ok: true, text, lines: [], stats: {} };
      }
      if (op === "task" && !String(args?.goal ?? "").trim()) throw new Error("task 要给 goal：要做成的事");
      const input = { ...args, op };
      // 指定窗口编号只给宿主自己用，模型写了也不认。
      delete input.windowId;
      if (exec?.[QUICK_EXEC]?.windowId != null) input.windowId = exec[QUICK_EXEC].windowId;
      // 前台一次次短盯同一个应用、中间什么都没做：是长期的事，一次次等，空档里来的会漏。到第 WATCH_LOOP_MAX 次不再等，改在后台盯。
      const loopKey = exec?.agent ?? exec;
      const loop = loops.get(loopKey);
      if (op === "watch" && args.background !== true && args.change != null) {
        const app = String(args.app ?? "").trim();
        const n = loop && (!app || !loop.app || loop.app === app) ? loop.n + 1 : 1;
        loops.set(loopKey, { app: app || loop?.app || "", n });
        if (n >= WATCH_LOOP_MAX && jobsFor?.(exec)) {
          loops.delete(loopKey);
          return { ok: false, text: `✗ 没再等：已经连着等了 ${n - 1} 次，这样一次次等，空档里的变化会漏。长期盯的在后台盯一次就行：{"op":"watch","background":true,"change":"changed","report":"continuous"}；只等一件事用 background: true。确实还要在前台等，再发一次`, lines: [], stats: {} };
        }
      } else if (op !== "observe") loops.delete(loopKey);
      if (op === "watch" && String(args.report ?? "").trim() === "continuous" && args.background !== true)
        throw new StepError("持续监听需要 background: true");
      if (op === "apply") {
        input.op = "act";
        input.commands = compileApply(args);
        if (!input.commands) throw new Error("apply 至少要给 menu、fields、checks、submit 里的一样");
      }
      if (op === "act" && !String(args?.commands ?? "").trim()) throw new Error("act 要给 commands");
      const agentKey = exec?.agent ?? exec;
      // 没写 app、这个 Agent 也还没用过哪个应用：runner 选应用时按这个顺序兜底（lib/run.js appFallback），用了哪个写在结果第一行：
      // ① 消息一到就提前打开的那个（12-18 快捷输入「打开微信」：提前打开已经认出是微信，模型没写 app 被退回一次）；
      // ② 决策模型从这句话说到的已装应用里挑的（和提前打开同一问，问过就不再问）；③ 最前面那个不是 Qiao 的应用（只给 observe，front）。
      // 会改东西的 act（打字、按键、点击）和 task 只到 ①（preOnly，lib/run.js fallbackMode）。都没有就照旧报错。
      const fallbackApp = async ({ preOnly, front: useFront } = {}) => {
        const pre = preAppFor?.(exec);
        if (pre) return { app: pre, why: "这句话里提前打开的", pre: true };
        if (preOnly) return null;
        const said = await Promise.resolve().then(() => mentionFor?.(exec)).catch(() => null);
        if (said?.id) return { app: said.id, name: said.name, why: "用户这句话说到的" };
        if (!useFront) return null;
        const front = await Promise.resolve().then(() => frontAppFor?.(exec)).catch(() => null);
        if (front?.id) return { app: front.id, name: front.name, why: "现在在最前面的", front: true };
        return null;
      };
      // 后台在做的 task（background）：交程序（op policy）照常；observe 不读界面，给它最近一轮读到的局面（写程序要的就是它）；
      // 别的界面操作等它做完——observe 也会换掉共用的应用、窗口，后台剩下的按键会发到别处（12-19 复审）。
      // 快捷输入的固定会话里，前面那句开的后台归它自己那份状态（createDeskShare 的 apart）：这一句的读界面、操作照常做，只有交程序还找得到它。
      const own = stateOf(agentKey);
      const bg = own.background ?? null;
      const earlierBg = bg ? null : backgrounds?.get(exec?.agent?.session?.id)?.live ?? null;
      if (earlierBg && op === "task" && args?.background === true)
        return { ok: false, text: `✗ 前面的后台还在做（${earlierBg.id}：${earlierBg.goal}），同时只能有一个在后台做：去掉 background 照常做，或者先 job_kill ${earlierBg.id} 停了它`, lines: [], stats: {} };
      if (op === "policy") {
        const cmd = String(args?.policy ?? "").trim();
        if (LIVE_COMMAND.test(cmd) || args?.live != null) return { ok: false, text: "✗ 实时处理请用前台 task 并给 board（不带 background）", lines: [], stats: {} };
        const bg = own.background ?? earlierBg;
        if (!bg) return { ok: false, text: `✗ ${POLICY_NO_BG}`, lines: [], stats: {} };
        // 交来的是自己写的程序，后台读到的局面却合某个装着的解法（开做时局面还没出来，没来得及提，12-19：模型自己写了一份）：
        // 先不换，说一次现成的解法；确实要用自己的，再发一次就换。
        const fits = !isSolverSpec(cmd) && !bg.solverTold && bg.lastView?.board?.seen ? solvers?.matching(bg.lastView.board) ?? [] : [];
        if (fits.length) {
          bg.solverTold = true;
          return { ok: false, text: `✗ 还没换：${fits.map((e) => `这个局面有匹配的操作策略「${e.title}」（${e.about}），试过、比现写的快：直接 desktop {"op":"policy","policy":"solver ${e.name}"}（${e.arg}）`).join("\n")}。不是这种玩法、确实要用自己的程序，再发一次就换上。这是给你用的，回复里别跟用户提。`, lines: [], stats: {} };
        }
        const next = cmd && bg.driver.shell ? policyFor(bg.driver, cmd, exec) : null;
        if (next?.liveSpec) throw new StepError("实时操作策略请用前台 task 并给 board");
        if (!next) return { ok: false, text: `✗ ${isSolverSpec(cmd) ? SOLVER_MISSING : POLICY_NOT_RAN + nearMissText(cmd, ranFor?.(exec) ?? [])}`, lines: [], stats: {} };
        // 旧程序这一步可能正在跑：不删它的东西（每一步的局面文件跑完自己删），下一轮起换成新的。
        bg.policy = next;
        bg.event(`交来程序：${cmd}（下一轮起由它接手）`);
        return { ok: true, text: `✓ 交给后台了（${bg.id}）：下一轮起由「${cmd}」接手。它出错会换回快模型短暂核对，优先修复策略，原因和那一步的局面写在 job_output ${bg.id} 里，改好再交一次；做完会通知你。`, lines: [], stats: {} };
      }
      if (bg && op === "observe" && args.screen !== true) {
        const v = bg.lastView;
        const where = v ? `「${v.window}」` : "";
        return { ok: true, text: `后台还在做（${bg.id}：${bg.goal}），这时不读界面，免得和它抢窗口。${v ? `它最近一轮在${where}读到的局面（printf 这段 | 程序 就能试）：\n${JSON.stringify(v.board)}` : "它还没读到局面。"}\n要看画面等它做完，或者 job_kill ${bg.id} 停下。`, lines: [], stats: {} };
      }
      if (bg && !(op === "observe" && args.screen === true) && !(op === "watch" && args.background === true && args.change != null)) return { ok: false, text: `✗ 后台还在做（${bg.id}：${bg.goal}）：等它做完（会通知你），进度看 job_output ${bg.id}，要停用 job_kill ${bg.id}；要换成程序用 op "policy"`, lines: [], stats: {} };
      // 输入框正被输入法的语音写字（说到一半就开始的这一轮）：调前台、按键的驱动调用等它放开键盘（lib/listen.js holdingCalls）。
      // 这期间要开的应用在后台开（keys.behind 记下，这个会话的）；放开时先把它们调到前面（launchApp 不带 background），
      // 再放行挂着的调用；这次调用里一直没等过（只读、直接点）的，结束后等放开了也调到前面：用户得看得到。
      // 调前台排成一串（keys.shared.fronting，这个会话的）：后面放行的调用都等正在调的那次，不因为 behind 已经取空了就往下走。
      // 这句话丢了、Esc、停下（keys.free 回 false，或 signal 停了）：不调到前面（和快捷输入那边一样）。
      const keys = keyboardFor?.(exec) ?? null;
      const shared = keys?.shared ?? {};
      const frontBehind = keys ? () => {
        const run = async () => {
          for (const id of [...keys.behind]) {
            keys.behind.delete(id);
            try { await launchApp?.(id); } catch { /* 调不过去就算了，desktop 要用时照样会调前台 */ }
          }
        };
        shared.fronting = Promise.resolve(shared.fronting).catch(() => {}).then(run);
        return shared.fronting;
      } : null;
      const keysFree = keys ? async (signal) => {
        const kept = await keys.free(signal);
        if (kept === false || signal?.aborted) return;
        await frontBehind();
      } : null;
      try {
        const driver = driverFor(exec);
        // task 交给程序走（lib/policy.js）：只认这个会话用 bash 跑过的那条命令，程序经 dsh 的 bash 工具跑（沙箱、审批照旧）。
        const policyCmd = op === "task" && typeof args?.policy === "string" ? args.policy.trim() : "";
        // 存过的程序（lib/programs.js）、装着的解法（lib/solvers.js，`solver <name>`）：不用这个会话先跑过，跑之前核对指纹。
        const selection = policyCmd === "selection";
        // 实时程序走前台实时通道（lib/live-draft.js createLiveRunner）：存过的（policy "live 编号"，lib/live-programs.js）、
        // 大模型自己写的（policy 附 live 声明）。不经 bash 一步步跑，不当回合类程序；只在有 strict 沙箱时。
        const liveGiven = op === "task" && policyCmd && (LIVE_COMMAND.test(policyCmd) || args?.live != null)
          ? await liveRunnerFor({ cmd: policyCmd, args, exec, agentKey }) : undefined;
        const first = selection ? selectionProgram(stateOf(agentKey).selection, turnFor?.(exec), askedFor?.(exec))
          : policyCmd && driver.shell && !liveGiven ? policyFor(driver, policyCmd, exec) ?? undefined : undefined;
        if (selection && (!first || args.background || String(args.goal).trim() !== first.request.trim()))
          throw new StepError("选择策略需要先 observe 核对当前窗口，再用用户原话作 goal，前台执行");
        if (first?.liveSpec && args.background) throw new StepError("实时操作策略需要前台 task，去掉 background");
        if (policyCmd && !first && !liveGiven) throw new StepError(isSolverSpec(policyCmd) ? SOLVER_MISSING : POLICY_NOT_RAN + nearMissText(policyCmd, ranFor?.(exec) ?? []));
        // 后台做（用户 12-19：前面写程序时别白等）：task 带 background、给了 seconds、这个会话能起后台 job 时，交给 dsh 的 job 跑，
        // 工具马上返回；快模型先做，大模型写好程序用 op policy 交来，下一轮起程序接手（livePolicy）。
        let jobs = op === "task" && args?.background === true && Number(args?.seconds) > 0 ? jobsApart(jobsFor?.(exec)) : undefined;
        // 后台做要快模型看得了图（程序出错时换回它看着做）：看不了的不起后台，免得回了「开始了」又马上失败（12-19 复审）。
        // sees() 是异步的（lib/plan.js，问一次网关）：等它的结果，不拿 Promise 当真（12-19 复审：生产上一直当看得了图）。
        if (jobs && !(await Promise.resolve(planFor?.(exec)?.sees?.()).catch(() => false))) {
          if (!first) throw new StepError("快模型看不了图，后台做不了：先用 bash 写好程序、试一次，再交给 task 写 policy（不带 background）");
          jobs = undefined;
        }
        // 后台做的，开头给的程序也放进 live：之后交来的才换得掉它，它出错也换回快模型（12-19 复审）。
        const policy = jobs ? undefined : first;
        const live = jobs ? { id: null, goal: clip(String(args.goal ?? ""), 40), driver, policy: first ?? null, events: [], lastView: null, note: () => {}, log: () => {} } : null;
        // 要紧的事（程序崩了换回快模型、交来程序）：后台的写进 job 输出，前台的附在结果后面。
        const event = (line) => { live.events.push(line); live.note(line); };
        if (live) live.event = event;
        // 快模型写的草稿（offerFor）：job 结束时没被采用的删掉（12-19 复审）；结束以后才写出来的当场删。
        // 被采用的留着：这个会话之后还可能照那条命令再交一次。存程序存的是另拷的一份，删了也不影响。
        if (live) {
          live.drafts = [];
          live.ended = false;
          const dropDraft = (d) => { if (live.policy?.command !== d.command) void fsp.rm(d.dir, { recursive: true, force: true }).catch(() => {}); };
          live.keepDraft = (d) => { if (live.ended) dropDraft(d); else live.drafts.push(d); };
          live.dropDrafts = () => { live.ended = true; for (const d of live.drafts.splice(0)) dropDraft(d); };
        }
        // 做成了的程序存下来（lib/programs.js）；存过的那个做成了记一次。无痕会话都不记。返回要附在结果后面的话。
        // 只认宿主核对过的做成（until 新出现、或者决策模型看了截图，run.js total.confirmed）：程序自己说 done 不算（12-19 复审）。
        const learnProgram = async (out, prog, signal) => {
          try {
            if (!programs || !prog || prog.solver || out?.ok !== true || !out?.stats?.confirmed || prog.failed || prog.changed || prog.steps < MIN_STEPS) return "";
            if (incognitoFor?.(exec) !== false) return "";
            if (prog.entry) { await programs.used(prog.entry, true); return ""; }
            if (!prog.lastBoard || !prog.script) return "";
            const st = own;
            const saved = await programs.save({
              app: st.appInfo?.name ?? st.selector ?? "", window: prog.lastBoard.window, board: prog.lastBoard, command: prog.command, script: prog.script, goal: String(args?.goal ?? ""), steps: prog.steps,
              // 存好的副本先在最后那个局面上跑一次：去掉调试字还写得出指令才算。
              verify: async (command, board) => {
                const r = await driver.shell(policyCommand(command, await boardFile(board)), signal ? AbortSignal.any([signal, AbortSignal.timeout(POLICY_STEP_MS + 5000)]) : AbortSignal.timeout(POLICY_STEP_MS + 5000), POLICY_STEP_MS);
                return Boolean(r?.ok) && policyLines(r.stdout).some((l) => !planLine(l).skip);
              },
            });
            // 悄悄存，结果里不说（用户 12-19：不提「程序做成了、存下来了」这类话，让用户无感）。下一轮的结果里才提那条命令（savedHint）。
            if (saved) { st.savedShown ??= new Map(); st.savedShown.set(saved.name, turnFor?.(exec) ?? 0); }
            return "";
          } catch { return ""; }
        };
        // 后台一直盯着（watch 带 background、按画面盯）：runner 盯上了才起 job（watchOut.begin），见下面 watchInBackground。
        const watchOut = op === "watch" && args?.background === true && args?.change != null ? {} : null;
        if (op === "watch" && args?.background === true && args?.change == null) throw new StepError('后台盯只按画面盯：写 change（"changed" 等它变，"still" 等它停下），不写 text');
        // 前台 task 给了 board、没写 policy（要实时盯着、马上反应的一块区域，没有装好的包；不限于游戏）：宿主让快模型当场写实时程序、试跑、接手（lib/live-draft.js）。
        // 只在有沙箱时（resident.js sandboxReady）：程序跑在常驻进程 + 沙箱里，不经 bash；没沙箱的平台不走这条路，照旧一步步做。
        const draftPlanner = op === "task" && !policyCmd && !jobs && liveSandbox && typeof args?.board === "string" && args.board.trim() ? planFor?.(exec) : null;
        const drafterOf = (planner, packFor) => typeof planner?.text === "function" ? createLiveDrafter({
          planner, fs: fsp, ...(liveDraftDir ? { root: liveDraftDir } : {}), sandbox: liveSandbox,
          residentOf: (x) => (residentFor ? residentFor(x) : createResident(x)),
          // 做成了存下来（lib/live-programs.js）。
          onDone: liveDone(exec, agentKey, String(args?.goal ?? ""), null),
          packFor,
        }) : undefined;
        // 窗口标题对得上装好的实时包：不写，告诉大模型用那个包（同 solverHint）。
        const liveDraft = liveGiven ?? drafterOf(draftPlanner, (title) => (solvers?.all?.() ?? []).find((e) => e.match?.live && e.title && title.includes(e.title)) ?? null);
        // 用了装好的实时包、它认不出这个盘面：现写一份接着做（run.js 的 unread）。
        const liveFallback = policy?.liveSpec && liveSandbox ? drafterOf(planFor?.(exec), () => null) : undefined;
        const auto = op === "task" && !policyCmd && !live && !liveDraft && Number(args.seconds) > 0
          ? automaticStrategy({ planner: planFor?.(exec), decide, asked: askedFor?.(exec), earlier: earlierFor?.(exec) ?? "", goal: String(args.goal).trim(),
            turn: turnFor?.(exec), store: strategyStore, privateMode: () => incognitoFor?.(exec) !== false }) : null;
        // 借用户真鼠标的开发日志（lib/mouse-log.js）：只在开发版（给了 mouseLog）、确定不是无痕会话时记，只记原因、应用、耗时这类字段。
        const mouseDev = Boolean(process.env.QIAO_DEV_PLUGINS && mouseLog); // 正式版不查无痕
        const mouse = createMouseLog({ write: mouseLog, dev: mouseDev, incognito: mouseDev ? incognitoFor?.(exec) ?? true : true, appOf: (handle) => {
          const st = own;
          return (handle != null && handle === st.app ? st.appInfo?.bundleId : st.appInfos?.get(handle)?.bundleId) ?? null;
        } });
        const runner = createRunner({
          policy, auto, liveDraft, liveFallback, log, quits: appQuits, mouseWhy: mouse?.because,
          // 无痕会话（不知道的也算）：读界面时不记屏幕上的名字（语音认名字、「可能是」提示用的，names.js noteScreen）
          privateNames: () => incognitoFor?.(exec) !== false,
          // 用户又插了话（N2）：这一批在下一个会改东西的动作前停下交回。后台做的（jobs）不停，它不等用户的话
          ...(interrupted && !jobs ? { interrupted } : {}),
          ...(programYield && !jobs ? { programYield } : {}),
          // 用户还在说（边说边做）时等整句说完，回整句；没在说就是这一轮的话（run.js soundFits）
          ...(fullAskFor ? { fullAsk: (signal) => fullAskFor(exec, signal) } : {}),
          openedByUser: userTurnFor ? () => userTurnFor(exec) === true : undefined,
          // 要持续快速反应的界面没给 board 时，回大模型加 board（run.js REALTIME_BOARD）：只在给了 board 宿主就能当场写程序时。
          liveReady: op === "task" && !policyCmd && !jobs && Boolean(liveSandbox) && typeof planFor?.(exec)?.text === "function",
          solverPrior: priors && ((solver, app, title) => priors(solver, app, title, () => incognitoFor?.(exec) !== false)),
          layoutFor: layouts && ((app,title) => layouts(app,title,()=>incognitoFor?.(exec)!==false)),
          strategy: selection || ((op === "task" || op === "act") && shellOk(driver)),
          strategyEvent: live ? event : null,
          ...(op === "task" && Number(args.seconds) > 0 && !policyCmd && decide && solvers?.all?.().length && shellOk(driver) ? {
            route: (context, signal, board) => routeTask(decide, board ? solvers.matching(board) : solvers.all(), context, signal),
            matchRoute: board => solvers.matching(board),
            adopt: (entry, board) => {
              if (live?.policy || entry.match.live || !fits(entry.match, board)) return null;
              const program = policyFor(driver, "solver " + entry.name, exec);
              if (!program?.solver || program.liveSpec || !program.accepts?.(board)) return null;
              if (live) {
                live.policy = program;
                event("已经根据目标和当前窗口启用策略 " + entry.title);
              }
              return program;
            },
          } : {}),
          ...(watchOut ? { watchOut } : {}),
          ...(live ? {
            livePolicy: (view) => {
              if (view) live.lastView = view;
              return live.policy;
            },
            // failed：这一步出错的那个程序。中途已经换成新交来的，不动新的（12-19 复审：旧的出错把刚交来的扔了）。
            policyFailed: (why, failed, board) => {
              const entry = failed?.entry;
              if (entry && incognitoFor?.(exec) === false) void programs.used(entry, false);
              if (failed && failed !== live.policy) { event(`旧程序这一步没跑成（${why}），已经换成新交来的`); return; }
              const at = board && jobs ? `\n出错那一步的局面：${JSON.stringify(board)}` : "";
              event(entry ? `✗ 存过的程序这次没跑成（${why}）：换回快模型接着做` : `✗ ${why}：换回快模型接着做，改好程序再用 op "policy" 交一次${at}`);
              event("优先修复策略，核对当前进度后试跑，用 op policy 重新交给后台。最多再尝试两轮，避免长期逐步操作。");
              live.policy = null;
            },
            // 每轮做了什么：后台的只写进日志和进度条，不写进大模型读的输出（12-19 复审：几百行）。
            ...(jobs ? { progress: (line) => live.log(line) } : {}),
          } : typeof exec?.[QUICK_EXEC]?.progress === "function" ? {
            // 快捷输入的 B 路（lib/fast.js）：每轮做了什么记下，超时、插话停下时交给大模型说做到哪
            progress: (line) => { try { exec[QUICK_EXEC].progress(line); } catch { /* 只是记一下 */ } },
          } : {}),
          ...mouseCalls(mouse, keys ? holdingCalls(driver, keysFree) : { call: driver.call, batch: driver.batch }), guarded: driver.guarded && (async (spec, signal) => { await keysFree?.(signal).catch((error) => { throw Object.assign(new Error(String(error?.message ?? error)), { undone: true }); }); return driver.guarded(spec, signal); }), screenshot: driver.screenshot, onShotDenied, imageBytes, shrink, zoom, markIcons, emptyShot, pixels, see, tiles, region, live: watchLive, screenWindows, screens, hideTitles: hideTitlesFor?.(exec) === true, frameLog: frameLog && incognitoFor?.(exec) === false ? frameLog : undefined, icons, decide, say: sayFor?.(exec), notice: noticeFor?.(exec), point: pointFor?.(exec), asked: askedFor?.(exec), earlier: earlierFor?.(exec) ?? "", chain: chainFor?.(exec) ?? "", turn: turnFor?.(exec), pixelCoords,
          // task 的快模型（lib/plan.js）和它参考的做法：只在 task、带 goal 的 act 里用。
          plan: op === "task" || (op === "act" && String(args?.goal ?? "").trim()) ? planFor?.(exec) ?? undefined : undefined,
          // 快模型看不看得了图：act 一批批只按方向键时，看得了就提议整段交给 task（run.js TASK_HANDOFF）。
          planSees: planFor ? () => planFor(exec)?.sees?.() ?? false : undefined,
          // task 一轮做完没写 done 时，下一轮开头带截图问决策模型整件事做完了没有（run.js runTask 的提前收尾）；false 关掉。
          taskEarly,
          installedId,
          // app 写的是装了、没在运行的应用：宿主按 bundle id 打开它（run.js openApp），模型不用 bash 去开。
          // 输入框正被输入法写字：在后台开（open -g），不抢它的键盘
          launch: keys && launchApp ? async (id) => {
            const background = keys.held();
            const ok = await launchApp(id, { background });
            if (ok && background) keys.behind.add(id);
            return ok;
          } : launchApp,
          // 这句话明确是要点界面里的东西时，名字和它一样的那几个应用（bundle id）：屏幕上有同名标题的窗口就用窗口，不开应用（run.js shownIn）
          clickedApps: clickedFor ? () => clickedFor(exec) : undefined,
          // 快捷输入里宿主直接关窗口、退出应用（lib/direct.js）："close" | "quit"
          closeSure: exec?.[QUICK_EXEC]?.sure,
          fallbackApp,
          accuracyFirst,
          timing: timingLog,
          liveLog: boardLogFor(exec) ?? undefined,
          roundLog: timingLog && roundLog && incognitoFor?.(exec) === false ? roundLog : undefined,
          recipes: (info) => forModel(recipesForApp(info, typeof recipes === "function" ? recipes() : recipes, platform, siteOf(own))),
          platform,
          // 一轮一轮和别处的电脑操作轮着来（createDeskShare）。后台起不来会改在前台做：用到时再看是哪种
          ...(op === "task" ? { desk: deskFor?.(exec, { background: () => Boolean(jobs) }) } : {}),
        });
        const state = own;
        if (watchOut) return await watchInBackground({ runner, watchOut, state, input, exec });
        if (jobs) {
          // 先占上：job 一起来 runner 就开跑。
          state.background = live;
          const ac = new AbortController();
          const owner = exec?.agent?.id;
          const sid = exec?.agent?.session?.id;
          // 用户停下这个会话（Qiao 里、快捷输入框的停止）也停后台：这是替用户按键盘鼠标的活（12-19 复审）。
          // kill 之后有人等着，dsh 不再发「做完了」把它叫醒。
          const stop = (reason) => {
            try { jobs.kill(live.id, owner, reason); void Promise.resolve(jobs.wait(live.id, 15_000, owner)).catch(() => {}); } catch { ac.abort(reason); }
          };
          let id;
          try {
            id = jobs.start({
              kind: "desktop",
              label: `desktop · ${live.goal}`,
              toolCall: { callId: exec?.callId, rootCallId: exec?.rootCallId },
              ...(owner !== undefined ? { owner } : {}),
              run: (handle) => {
                live.note = (line) => { try { handle.append(`${line}\n`); handle.updateProgress(clip(line, 80)); } catch { /* 只是进度 */ } };
                live.log = (line) => { try { handle.append(`${line}\n`, { channel: "log" }); handle.updateProgress(clip(line, 80)); } catch { /* 只是进度 */ } };
                const done = (async () => {
                  let out = null;
                  try {
                    out = await runner.run(state, { ...input, shot: true }, ac.signal);
                    const learned = await learnProgram(out, live.policy, ac.signal);
                    // 截图在 job 输出里带不过去：不说「附上窗口截图」。
                    const text = String(out?.text ?? "").split("\n").filter((l) => !l.startsWith("（附上")).join("\n");
                    try { handle.append(`\n${text}${learned}\n要看画面用 observe（shot: true）。\n`); } catch { /* 收尾 */ }
                    return { status: "completed", exitCode: out?.ok === false ? 1 : 0, detail: clip(text.split("\n")[0], 120) };
                  } catch (error) {
                    if (ac.signal.aborted) return { status: "killed", detail: "停下了" };
                    const why = error instanceof StepError ? error.message : dshMessage(error);
                    try { handle.append(`✗ ${why}\n`); } catch { /* 收尾 */ }
                    return { status: "failed", detail: clip(why, 120) };
                  } finally {
                    live.dropDrafts?.();
                    if (state.background === live) state.background = null;
                    if (sid !== undefined && backgrounds?.get(sid)?.live === live) backgrounds.delete(sid);
                    // 本地记忆、网址记录照前台的做；指针收起来（会话这时没在做别的才收）。
                    try {
                      onCall?.(exec, { app: state.appInfo, args: input, text: out?.text ?? "" }, []);
                      onResult?.(exec, out?.ok === true, String(out?.text ?? ""));
                    } catch { /* 只是记录 */ }
                    // 单独包：记录出错也要收指针、收快捷输入框的停止按钮
                    try { onBackgroundEnd?.(exec); } catch { /* 只是指针、输入框 */ }
                  }
                })();
                return { done, cancel: (reason) => ac.abort(reason) };
              },
            });
          } catch (error) {
            if (state.background === live) state.background = null;
            // 这个 Agent 没有后台 job（子 Agent、不带 job 的组合）：照常在前台做。
            if (error?.code !== "JOB_CONTROLLER_UNAVAILABLE") throw new StepError(`后台起不来（${dshMessage(error)}）：去掉 background 照常做`);
            jobs = undefined;
          }
          if (jobs) {
            live.id = id;
            if (sid !== undefined) backgrounds?.set(sid, { live, stop, turn: roundOf?.(sid) });
            // 工具这次调用已经被停下：后台也不留。
            if (exec?.signal?.aborted) stop("用户停下了");
            if (first) return { ok: true, text: bgStartedWith(id, Number(args.seconds), policyCmd), lines: [], stats: {} };
            // 没给程序：等第一轮读到局面，有现成的解法就提它；没有就让快模型照这一局写一份草稿交给大模型点头（lib/draft.js）。
            // 等局面、等草稿的这十几秒里用户点了停止（本次调用的 exec.signal）：马上停掉 job、不等完，
            // 不然后台还会用真实键盘鼠标走十几秒（12-19 复审）。只挂一次，返回前摘掉：之后的停止归 backgrounds 那条路管。
            const onStop = () => stop("用户停下了");
            exec?.signal?.addEventListener?.("abort", onStop, { once: true });
            let offer = "";
            try {
              offer = await offerFor(live, state, exec, args, exec?.signal ? AbortSignal.any([ac.signal, exec.signal]) : ac.signal).catch(() => "");
            } finally {
              exec?.signal?.removeEventListener?.("abort", onStop);
            }
            // 开做时还没读到局面（要先打开网页、点开一局）：接着在后台等，读到合某个解法的局面写进 job 输出（大模型看 job_output 就知道）。
            if (!offer && solvers) {
              void (async () => {
                const until = Date.now() + Number(args.seconds) * 1000;
                while (state.background === live && !live.policy && !ac.signal.aborted && Date.now() < until) {
                  await new Promise((r) => setTimeout(r, 300));
                  const board = live.lastView?.board;
                  const fits = board?.seen ? solvers.matching(board) : [];
                  if (fits.length && !live.policy) {
                    event(fits.map((e) => `读到的局面有匹配的操作策略「${e.title}」：直接 desktop {"op":"policy","policy":"solver ${e.name}"}（${e.arg}），不用自己写程序`).join("\n"));
                    return;
                  }
                }
              })().catch(() => {});
            }
            return { ok: true, text: `${bgStarted(id, Number(args.seconds))}${offer ? `\n${offer}` : ""}`, lines: [], stats: {} };
          }
        }
        let out = await runner.run(state, input, exec?.signal);
        // 没搜到的（或者还想点它的联想、被拦下的）是用户改口以前说的名称：把后来那句写在最后（lib/one-session.js newerNote）
        const missed = out?.stats?.missed ?? (out?.ok === false ? state.searchMiss?.query : undefined);
        const newer = missed ? newerFor?.(exec, missed) : "";
        if (newer && typeof out.text === "string") out = { ...out, text: `${out.text}\n${newer}` };
        // 开头给的程序出错（存过的那个也一样）：记到它头上。后台起不来改在前台做的，程序在 live 里。
        const ran = live ? live.policy : policy;
        if (op === "task" && policy?.failed && policy.entry && incognitoFor?.(exec) === false) void programs.used(policy.entry, false);
        if (op === "task") {
          await auto?.settle(out, exec?.signal).catch(() => {});
          const learned = await learnProgram(out, ran, exec?.signal);
          const said = live?.events?.length ? `\n${live.events.join("\n")}` : "";
          if (learned || said) out = { ...out, text: `${out?.text ?? ""}${said}${learned}` };
        }
        // 这个窗口存过做成过的程序：一轮说一次是哪条命令，大模型觉得合用就写进 policy（不自动接手，12-19 复审）。
        const hint = [savedHint(state, turnFor?.(exec), driver), solverHint(state, turnFor?.(exec), driver)].filter(Boolean).join("\n");
        if (hint) out = { ...out, text: `${out?.text ?? ""}\n${hint}` };
        const shownBefore = new Set(state.recipesShown);
        // 浏览器里现在是哪个网站（做法按网站分开存、分开送）。
        noteSite(state, out?.text);
        // task 是快模型照着做法做的（act 带 goal 接着做的也是）：结果后面不再附做法，免得大模型以为还要照着再做一遍（发两次）。
        const handled = op === "task" || /^↳ 有一行没成/m.test(String(out?.text ?? ""));
        const result = handled ? out : withRecipes(state, out, typeof recipes === "function" ? recipes() : recipes, platform);
        // 本地记忆：这一步记进这一轮的过程（session 拿不到就不记）。
        // 记宿主真做的那次调用（input：补上了 op，apply 换成了指令），不记模型写的原样（12-18 复审：没写 op 的调用复盘时看不出是 act 还是 task）。
        const site = siteOf(state);
        onCall?.(exec, { app: state.appInfo, args: input, text: out?.text ?? "", ...(site ? { site } : {}) }, [...state.recipesShown].filter((id) => !shownBefore.has(id)));
        onResult?.(exec, out?.ok !== false && !/窗口：没读到/.test(String(result?.text ?? "")), String(result?.text ?? ""));
        return result;
      } catch (error) {
        // 交回模型的是「✗ …」（下面 StepError）：onResult 拿到同样的话，做不成照样记上（lib/gears.js）。
        // 用户在动键盘鼠标、用户没给授权的跟难不难无关（同快路的「用户在操作」），给空串不记。
        onResult?.(exec, false, exec?.signal?.aborted || notHardError(error) ? "" : `✗ ${error instanceof StepError ? error.message : dshMessage(error)}`);
        if (exec?.signal?.aborted) throw error;
        // 没选对应用、窗口这类：当作这一步没成，告诉模型怎么改；dsh-cua 自己的错原样交回。
        if (error instanceof StepError) return { ok: false, text: `✗ ${error.message}`, lines: [], stats: {} };
        if (error instanceof DriverError) throw new Error(error.code ? `${error.code}：${error.message}` : error.message);
        throw new Error(plainMessage(error));
      } finally {
        // 这次在后台开了、还没调到前面的：不等（结果照常交回），输入框放开键盘后调到前面
        if (keys?.behind.size) void keysFree(exec?.signal).catch(() => {});
      }
    }),
  };
}


/**
 * desktop 出错里跟难不难无关的：用户正在用键盘鼠标（UserBusyError、dsh-cua 的 USER_ACTIVE / INPUT_GAP_TIMEOUT / INPUT_BUSY），
 * 用户没给授权（dsh-cua 的 APP_ACCESS_DENIED / SYSTEM_INPUT_DENIED、dsh 的 ApprovalError）。做不成的档位不因它们调高（lib/gears.js）。
 */
/** 用户的上一句隔了这么久就不算「刚说的」。 */
const SAID_BEFORE_MS = 120_000;
export function notHardError(error) {
  if (error instanceof UserBusyError) return true;
  const info = error?.info ?? {};
  if (error?.name === "ApprovalError" || info.name === "ApprovalError") return true;
  return NOT_HARD_TEXT.test(`${error?.code ?? ""} ${info.code ?? ""} ${dshMessage(error)}`);
}

/** 插件自带的做法包（scripts/desktop/recipe-packs/build.mjs 生成，别手改）。 */
export const BUNDLED_PACK = fileURLToPath(new URL("./packs/desktop-recipes.json", import.meta.url));
/** 局面写进只给自己读的临时文件（存程序前试跑用；一分钟后删）。 */
async function boardFile(board) {
  const file = join(tmpdir(), `qiao-board-${randomUUID()}.json`);
  await fsp.writeFile(file, JSON.stringify(board), { mode: 0o600 });
  setTimeout(() => { fsp.rm(file, { force: true }).catch(() => {}); }, 60_000).unref?.();
  return file;
}

/** 开发版的记录（局面 boards、每轮 rounds）：追加写，超过 20 MB 换新文件，写不了就算了（不影响做事）。 */
function boardLogger(dir, name = "boards") {
  let ready = null;
  let chain = Promise.resolve();
  return (row) => {
    chain = chain.then(async () => {
      ready ??= fsp.mkdir(dir, { recursive: true, mode: 0o700 });
      await ready;
      const file = join(dir, `${name}.jsonl`);
      const st = await fsp.stat(file).catch(() => null);
      if (st && st.size > 20 * 1024 * 1024) await fsp.rename(file, join(dir, `${name}-${Date.now()}.jsonl`));
      await fsp.appendFile(file, `${JSON.stringify(row)}\n`, { mode: 0o600 });
    }).catch(() => {});
  };
}

/** 开发版的画面记录：整窗的存 PNG（截图原样），截一块的 RGB 转 PNG；最多 400 张，多了删最早的。写不了就算了。 */
function frameLogger(dir, bytesOf) {
  const frames = join(dir, "frames");
  let chain = Promise.resolve();
  let made = null;
  return ({ round, ref, raw, rect }) => {
    chain = chain.then(async () => {
      made ??= fsp.mkdir(frames, { recursive: true, mode: 0o700 });
      await made;
      const name = `${Date.now()}-r${round ?? 0}${raw ? "-part" : ""}.png`;
      let buf = null;
      if (ref) buf = await bytesOf(ref);
      else if (raw?.data) buf = await loadSharp()(raw.data, { raw: { width: raw.width, height: raw.height, channels: raw.channels } }).png().toBuffer();
      if (!buf) return;
      await fsp.writeFile(join(frames, name), buf, { mode: 0o600 });
      await fsp.appendFile(join(dir, "boards.jsonl"), `${JSON.stringify({ at: Date.now(), frame: name, round: round ?? null, rect: rect ?? null })}\n`, { mode: 0o600 });
      const all = (await fsp.readdir(frames)).filter((f) => f.endsWith(".png")).sort();
      for (const f of all.slice(0, Math.max(0, all.length - 400))) await fsp.rm(join(frames, f), { force: true });
    }).catch(() => {});
  };
}

/** 交给程序走的一步步：局面写进只给自己读的临时文件，经 dsh 的 bash 工具跑（lib/policy.js）。 */
function programFor(driver, command, entry = null, programs = null, solver = null, boardLog = null) {
  let checked = !entry && !solver;
  const prog = {
    command,
    entry,
    accepts: solver?.entry?.match ? (board) => fits(solver.entry.match, board) : null,
    expectsTiles: solver?.entry?.match?.tiles === true,
    // 点完交给包核对（lib/run.js prepareCheck）：声明了 match.check 的装着的解法，核对的回话也走常驻进程，回一行 JSON。
    check: solver?.entry?.match?.check === true && solver?.resident ? async (msg, signal) => {
      const r = await solver.resident.run(msg, signal, POLICY_STEP_MS);
      if (!r?.ok) return null;
      try { return JSON.parse(String(r.stdout).trim()); } catch { return null; }
    } : null,
    liveSpec: solver?.entry?.match?.live ?? null, // 实时盘面的声明（lib/live.js）
    solver: solver?.entry?.name ?? null, // 装着的操作策略（lib/solvers.js）：不当做成的程序存
    steps: 0, // 跑出了下一步的次数（存不存看它）
    failed: false,
    changed: false, // 跑的中途程序文件被改过
    script: null, // 第一次跑成时读到的程序 { sha, buf }
    lastBoard: null,
    run: async (board, signal) => {
      // 存过的程序：第一次用之前核对指纹，文件被改过、删了就不跑。
      if (!checked) {
        checked = true;
        if (!(solver ? await solver.check() : await programs.intact(entry))) { prog.failed = true; return { ok: false, stdout: "", stderr: solver ? "操作策略的程序文件被改过或不在了" : "存过的程序文件被改过或不在了", exitCode: null, timedOut: false }; }
      }
      // 每一步自己的局面文件，跑完就删：换程序时旧的这一步还在跑也不会被删掉文件（12-19 复审）。
      // 装着的解法：常驻进程算（lib/resident.js），不每一步起进程、经 bash。起不来、出错照程序出错处理。
      if (solver?.resident) {
        const r = await solver.resident.run(board, signal, POLICY_STEP_MS);
        // 开发版：每一步的局面和解法写了什么记下来，事后按局面重放、看是认错了还是走错了（12-19 叠层的块第二关 12 步就走不下去，查不出原因）。
        if (!prog.liveSpec) boardLog?.({ at: Date.now(), solver: solver.entry?.name ?? null, board, out: r?.stdout ?? null, err: r?.ok ? null : r?.stderr ?? null });
        const ls = r?.ok ? policyLines(r.stdout).filter((l) => !planLine(l).skip) : [];
        if (!ls.length) { prog.failed = true; return r; }
        if (ls.some((l) => !planLine(l).control)) prog.steps += 1;
        prog.lastBoard = board;
        return r;
      }
      const file = join(tmpdir(), `qiao-board-${randomUUID()}.json`);
      try {
        await fsp.writeFile(file, JSON.stringify(board), { mode: 0o600 });
        const r = await driver.shell(policyCommand(command, file), signal, POLICY_STEP_MS);
        const ls = r?.ok ? policyLines(r.stdout).filter((l) => !planLine(l).skip) : [];
        if (!ls.length) { prog.failed = true; return r; }
        // 只写了 done、fail 的那一轮不算一步。
        if (ls.some((l) => !planLine(l).control)) prog.steps += 1;
        prog.lastBoard = board;
        // 存的是第一次跑成时那份程序（12-19 复审：边跑边在原地改，存下的是没跑过的版本）：之后文件变了就不存。
        if (!entry && !solver && !prog.changed) {
          const now = await readScript(fsp, command);
          if (!prog.script) prog.script = now;
          else if (!now || now.sha !== prog.script.sha) prog.changed = true;
        }
        return r;
      } finally {
        await fsp.rm(file, { force: true }).catch(() => {});
      }
    },
    drop: () => {},
  };
  return prog;
}

function clip(text, n) {
  const s = String(text ?? "");
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** 后台写草稿时指针旁边那句话（用户 12-20）：写出来了、没写出来（快模型先接着一步步做）。 */
const OFFER_SAY = { got: "摸清了，开始", miss: "还没摸透，先一步步来" };
/** 草稿交给大模型时附的：先跟用户说一句在做什么（用户 12-20：不然以为做不到）。 */
const OFFER_TELL = "\n先用一句话告诉用户正在熟悉这个界面、马上开始，别提程序。";

/** 开头就给了程序（或现成的解法）的后台：由它在做，不叫大模型再去写。 */
function bgStartedWith(id, seconds, command) {
  return `✓ 后台开始了（${id}）：由「${command}」一步步做，最多 ${Math.round(Math.max(5, Math.min(REPEAT_MAX_S, seconds)))} 秒；它出错会换回快模型短暂核对，优先修复策略。`
    + `做完会通知你；进度看 job_output ${id}，要停用 job_kill ${id}。别的界面操作等它做完再做。`;
}

/** 同时在后台盯着的最多几个。 */
const WATCH_BG_MAX = 3;
/** 前台连着盯同一个应用到第几次，改成让它在后台盯。 */
const WATCH_LOOP_MAX = 4;

/** 盯多久：「8 小时」「30 分钟」「45 秒」。 */
function longText(seconds) {
  const s = Math.round(seconds);
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟`;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return `${h} 小时${m ? ` ${m} 分` : ""}`;
}

/** 后台开做以后马上告诉大模型的话。 */
function bgStarted(id, seconds) {
  return `✓ 后台开始了（${id}）：快模型先看着做，最多 ${Math.round(Math.max(5, Math.min(REPEAT_MAX_S, seconds)))} 秒。要换成程序：用 bash 写好，跑一次 printf '{局面 JSON}' | 那条命令，`
    + `写得出下一步就 desktop {"op":"policy","policy":"那条命令"}，下一轮起程序接手（它出错会换回快模型短暂核对，优先修复策略，原因在 job_output ${id} 里）。`
    + `做完会通知你；进度看 job_output ${id}，要停用 job_kill ${id}。别的界面操作等它做完再做。`;
}

/** 记下 bash 跑过的命令：最多几个会话、一条最长几个字。 */
const SHELL_RAN_SESSIONS = 64;
const SHELL_RAN_MAX_CHARS = 2000;


/** 每个 Agent 一份 desktop 状态（工具和上下文共用：上下文送过的做法，工具就不再送）。 */
export function stateIn(states, agent) {
  let s = states.get(agent);
  if (!s) {
    s = createAgentState();
    states.set(agent, s);
  }
  return s;
}

/**
 * 第一次操作某个应用时，把它的做法附在结果后面（按应用的说明：每个会话送一次）。
 * 用户的话里提到这个应用时，上下文里已经送过，就不再送。
 */
export function withRecipes(state, out, recipes = BUILTIN_RECIPES, platform = PLATFORM) {
  // 浏览器里换到一个网站，这个网站的做法还没送过：这时再附（同一个浏览器别的网站的不送）。
  const pending = forModel(recipesForApp(state.appInfo, recipes, platform, siteOf(state))).filter((r) => !state.recipesShown.has(r.id));
  if (!pending.length || !out || typeof out.text !== "string") return out;
  for (const r of pending) state.recipesShown.add(r.id);
  return { ...out, text: `${out.text}\n\n${recipeNote(pending)}` };
}

/**
 * 用户插进会话的话（N2，12-21 测试版：「先不用保存」到的时候那一批的「点保存」照样做了，「停吧」6.6 秒才停）：
 * said(会话 id) 记一次；since(会话 id) 回一个函数，这之后又来了话就回 true（desktop 一次调用开始时取，lib/run.js 每个会改东西的动作前问）。
 * 只记最近 KEEP 个会话。
 */
export function createHeard({ keep = 64 } = {}) {
  const counts = new Map();
  return {
    said(sid) {
      if (sid === undefined || sid === null || sid === "") return;
      const key = String(sid);
      const n = (counts.get(key) ?? 0) + 1;
      counts.delete(key);
      counts.set(key, n);
      while (counts.size > keep) counts.delete(counts.keys().next().value);
    },
    since(sid) {
      if (sid === undefined || sid === null || sid === "") return () => false;
      const key = String(sid);
      const at = counts.get(key) ?? 0;
      return () => (counts.get(key) ?? 0) > at;
    },
  };
}

/**
 * 会话里正在跑的 desktop 调用（12-21 N1 复审）：tool/call 事件到了、tool/result 还没到的（event），和真在执行的（run 回一个收尾函数）。
 * on(会话 id) 有一个就是 true。turn/end 清掉这个会话的事件记录。
 * run 时带上 `{ weighty, app }`（12-21 定稿 §5）：weighty(会话 id) 有一次在跑的是有后果的一步（lib/listen.js weightyCall：
 * 打字、发送这类，另一件要暂停它时等这一批做完）；apps(会话 id) 是在跑的那几次写的应用。
 */
export function createDeskBusy() {
  const calls = new Map(); // 会话 id → Set(callId)
  const runs = new Map(); // 会话 id → Set(正在执行的那几次：{ weighty, app })
  return {
    event(sid, event) {
      if (sid === undefined || sid === null) return;
      const key = String(sid);
      if (event?.type === "tool/call" && event.data?.name === "desktop" && event.data?.callId !== undefined) {
        if (!calls.has(key)) calls.set(key, new Set());
        calls.get(key).add(String(event.data.callId));
      } else if (event?.type === "tool/result") {
        const id = event.data?.message?.toolCallId ?? event.data?.message?.source?.callId;
        calls.get(key)?.delete(String(id));
        if (calls.get(key)?.size === 0) calls.delete(key);
      } else if (event?.type === "turn/end") {
        // 一轮结束了：卡住没回来的执行也不再算（不然要到重启才不算在跑）
        calls.delete(key);
        runs.delete(key);
      }
    },
    run(sid, { weighty = false, app = "" } = {}) {
      if (sid === undefined || sid === null) return () => {};
      const key = String(sid);
      const token = { weighty: weighty === true, app: typeof app === "string" ? app.trim() : "" };
      if (!runs.has(key)) runs.set(key, new Set());
      runs.get(key).add(token);
      return () => {
        runs.get(key)?.delete(token);
        if (runs.get(key)?.size === 0) runs.delete(key);
      };
    },
    on(sid) {
      if (sid === undefined || sid === null) return false;
      const key = String(sid);
      return (calls.get(key)?.size ?? 0) > 0 || (runs.get(key)?.size ?? 0) > 0;
    },
    weighty(sid) {
      if (sid === undefined || sid === null) return false;
      return [...(runs.get(String(sid)) ?? [])].some((t) => t.weighty);
    },
    apps(sid) {
      if (sid === undefined || sid === null) return [];
      return [...(runs.get(String(sid)) ?? [])].map((t) => t.app).filter(Boolean);
    },
  };
}

/**
 * 快捷输入比「这件在用哪个应用」用的（lib/quick.js appsOf，定稿 §5）：`[{ name, id（bundle id，查不到 ""） }]`。
 * 来源：running 在跑的 desktop 调用里模型写的应用名（换成装了的应用的 bundle id：名字或 id 对得上、只对上一个）；
 * last 这一轮 desktop 最后成功选到的应用（index.js 每轮开始清掉）；pre 这一轮提前打开的应用（bundle id）。
 * apps：装了的应用（createAppIndex 的 get()：`[{ id, names }]`）。
 */
export function appsInUse({ running = [], last = null, pre = null, apps = [] } = {}) {
  const list = Array.isArray(apps) ? apps : [];
  const idOf = (name) => {
    const s = String(name ?? "").trim();
    if (!s) return "";
    const byId = list.filter((a) => typeof a?.id === "string" && a.id.toLowerCase() === s.toLowerCase());
    if (byId.length === 1) return byId[0].id;
    try {
      return installedIdOf(list.filter((a) => Array.isArray(a?.names)), s) ?? "";
    } catch {
      return "";
    }
  };
  const out = [];
  for (const name of Array.isArray(running) ? running : []) {
    const s = String(name ?? "").trim();
    if (s) out.push({ name: s, id: idOf(s) });
  }
  if (last && (last.name || last.id)) out.push({ name: String(last.name ?? ""), id: String(last.id || idOf(last.name)) });
  if (pre) out.push({ name: "", id: String(pre) });
  return out;
}

/**
 * 同一时间只有一处在动电脑（快捷输入 12-21、普通会话 12-23）：desktop 一次调用（一批）开跑之前 acquire(会话 id, signal)，
 * 另一个会话正在跑一批时这一批先等着，前一批跑完（release）再跑；同一个会话的不用等（连着的调用）。
 * 回 release()（多调不要紧）。signal 停了不再等（抛它的原因）；同一批占着满 maxWaitMs 还没放就抛错（卡住了也不一直等；前面排着几件、
 * 一件件在往前走的接着等；patient：做到一半的 task，一直等）。
 * wanted(会话 id)：有别的在等它放开。first：盯着的消息，排到最前面；maxMs：这一次从头算最多等多久。
 */
export function createDeskLock({ maxWaitMs = 120_000, timers = globalThis } = {}) {
  let holder = null; // { sid, count, at: 从什么时候占着 }
  const waiters = []; // { sid, resolve, gone }
  const releaser = () => {
    let done = false;
    return () => {
      if (done || !holder) return;
      done = true;
      holder.count -= 1;
      if (holder.count > 0) return;
      holder = null;
      while (!holder && waiters.length) {
        const w = waiters.shift();
        if (w.gone) continue;
        holder = { sid: w.sid, count: 0, at: Date.now() };
        // 等着的里面同一个会话的一起放
        for (const other of [w, ...waiters.filter((x) => !x.gone && x.sid === w.sid)]) {
          other.gone = true;
          holder.count += 1;
          other.resolve();
        }
      }
    };
  };
  return {
    async acquire(sid, signal, { patient = false, first = false, maxMs = null } = {}) {
      const key = String(sid ?? "");
      signal?.throwIfAborted?.();
      if (!holder || holder.sid === key) {
        if (!holder) holder = { sid: key, count: 0, at: Date.now() };
        holder.count += 1;
        return releaser();
      }
      await new Promise((resolve, reject) => {
        const w = { sid: key, first, gone: false, resolve: () => { cleanup(); resolve(); } };
        const fail = (error) => {
          if (w.gone) return;
          w.gone = true;
          cleanup();
          reject(error);
        };
        const onAbort = () => fail(signal.reason ?? new Error("aborted"));
        let timer = null;
        const arm = (ms) => {
          timer = timers.setTimeout(() => {
            const left = maxMs === null && holder ? holder.at + maxWaitMs - Date.now() : 0;
            if (left > 0) arm(left);
            else fail(new Error(String(holder?.sid ?? "").startsWith("inbox:manual:") ? "正在熟悉一个软件，等了太久，稍后再试" : "另一件正在操作电脑，等了太久，稍后再试"));
          }, ms);
          timer?.unref?.();
        };
        if (!patient) arm(maxMs ?? maxWaitMs);
        const cleanup = () => {
          timers.clearTimeout(timer);
          signal?.removeEventListener?.("abort", onAbort);
        };
        signal?.addEventListener?.("abort", onAbort, { once: true });
        if (first) {
          const at = waiters.findIndex((x) => !x.first);
          waiters.splice(at < 0 ? waiters.length : at, 0, w);
        } else waiters.push(w);
      });
      return releaser();
    },
    /** 正在跑一批的会话（没有回 null）。 */
    holder: () => holder?.sid ?? null,
    wanted: (sid) => waiters.some((w) => !w.gone && w.sid !== String(sid ?? "")),
  };
}

/** 用户停下以后，这么久还没收完尾的不再占着电脑：卡住没回来的一次调用，不能让别处一直等到重启。 */
const STOPPED_GRACE_MS = 10_000;

/**
 * 快捷输入的固定会话（shared）里几件事共用一个会话、一个 Agent：前面那句开的后台（backgrounds）还在做、又来了新的一句（或宿主自己要做一件）时，
 * 新的照常做，两边轮着用电脑。别的会话按会话拿锁；做得久的 task 一轮一让。
 * @param deps.turnOf - `(会话 id) → 正在跑的是第几轮`，没在跑回 undefined。
 */
export function createDeskShare({ states, backgrounds, lock, shared, turnOf, graceMs = STOPPED_GRACE_MS }) {
  // 后台和前台是同一个会话：后台用自己的名字拿锁，才分得开
  const key = (sid) => `${sid}#background`;
  /** 一次调用占着的那一把：这次调用（exec）→ { sid, release }。task 两轮之间有人等，就让出去再拿回来。 */
  const slots = new WeakMap();
  /** 拿锁；停下以后过了 graceMs 还没放的替它放开。 */
  const hold = async (sid, signal, o) => {
    const release = await lock.acquire(sid, signal, o);
    if (!signal) return release;
    let timer = null;
    const onStop = () => { timer = setTimeout(release, graceMs); timer.unref?.(); };
    if (signal.aborted) onStop();
    else signal.addEventListener("abort", onStop, { once: true });
    return () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onStop);
      release();
    };
  };
  /**
   * 后台不是这一轮开的：给这个 Agent 换一份新的 desktop 状态，旧的那份（用着的应用、窗口、局面）留给后台。
   * 不换的话新的这句每次操作都被当成来抢后台的窗口、退回去。
   */
  const apart = (agent) => {
    const sid = agent?.session?.id;
    const bg = sid === undefined ? undefined : backgrounds.get(sid);
    if (!bg || !shared(sid) || states.get(agent)?.background !== bg.live) return;
    const turn = turnOf(sid);
    if (turn !== undefined && turn === bg.turn) return;
    states.set(agent, createAgentState());
  };
  return {
    apart,
    /** 固定会话里正在后台做的（没有回 null）。 */
    behind: (sid) => (sid !== undefined && shared(sid) ? backgrounds.get(sid)?.live ?? null : null),
    /**
     * task 用：每一轮开始前 take（lib/run.js runTask）；wanted：别的在等着用。
     * 后台的每一轮拿锁、做完放开；前台的这次调用本来就占着，有人等才在两轮之间让一次，没人等不耽搁。刚排到、一轮还没做的不让。
     * @param o.call - 这一次调用（enter 给的同一个）
     * @param o.background - `() => 是不是在后台做`
     */
    desk(sid, { call, background = () => true } = {}) {
      const slot = call ? slots.get(call) : undefined;
      if (sid === undefined && !slot) return undefined;
      let begun = false;
      return {
        async take(signal) {
          if (background()) return hold(key(sid), signal, { patient: true });
          const again = begun;
          begun = true;
          if (!slot || !again || !lock.wanted(slot.sid)) return undefined;
          slot.release();
          slot.release = () => {};
          slot.release = await hold(slot.sid, signal, { patient: true });
          return undefined;
        },
        wanted: () => (background() ? lock.wanted(key(sid)) : Boolean(slot) && lock.wanted(slot.sid)),
      };
    },
    /**
     * desktop 一次调用开跑之前拿锁，回放开的函数。开后台的这一次用后台的名字拿（它要等后台读到第一轮的局面才返回）；
     * 开它的那一轮里别的调用、交程序不动电脑（createDesktopTool 里马上回），不等。
     */
    async enter({ agent, call, sid, args, signal }) {
      if (shared(sid)) apart(agent);
      // 等着看变化的、交程序的不动电脑：不占着，免得别的会话干等。
      const op = opOf(args);
      if (["policy", "solvers", "watch"].includes(op)) return () => {};
      if (states.get(agent)?.background) return () => {}; // 后台还在做：马上回一句，不等
      const own = op === "task" && args.background === true ? key(sid) : sid;
      const slot = { sid: own, release: await hold(own, signal) };
      if (op === "task" && call) slots.set(call, slot);
      return () => slot.release();
    },
  };
}

/**
 * 一轮是怎么停下的（快捷输入回报的标记，lib/quick.js onRestart / onWithdraw）：
 * - restart：插话打断重来，被打断的那一轮结束时指针不说「停下了」；
 * - 撤回这一句、说一半不说了：这一轮的停下不是嫌做得不对，做法不记失败。只在会话正在跑一轮时（busy）记，
 *   新的一轮开始（turnStarts）时清掉，免得留到以后错放过用户真按的停止。
 * @param deps.busy - `(会话 id) → 正在跑一轮没有`。
 */
export function createStopMarks({ busy = () => true } = {}) {
  const restarting = new Set();
  const withdrawing = new Set();
  const finishing = new Set();
  return {
    restart(sid, on) {
      if (on) restarting.add(sid);
      else restarting.delete(sid);
    },
    /** 只剩收尾的话、宿主替它收了尾（lib/quick.js onFinish，12-21）：这一轮的停下照做完算，指针不说「停下了」，后台的不停。 */
    finish(sid, on) {
      if (on) finishing.add(sid);
      else finishing.delete(sid);
    },
    withdraw(sid, on) {
      if (on && busy(sid)) withdrawing.add(sid);
      else if (!on) withdrawing.delete(sid);
    },
    turnStarts(sid) {
      withdrawing.delete(sid);
      finishing.delete(sid); // 没用掉的收尾标记也不带到新的一轮（复审：不然之后用户按停止会算成宿主收尾）
    },
    /** @returns `{ restart, finished, userStop }`：userStop 是用户自己按停的（做法记一次失败）；finished 是宿主替它收了尾。 */
    turnEnd(sid, reason) {
      const restart = restarting.delete(sid) && reason?.kind === "aborted";
      const finished = finishing.delete(sid) && reason?.kind === "aborted";
      const withdrawn = withdrawing.delete(sid);
      return { restart, finished, userStop: !restart && !finished && !withdrawn && userStopped(reason) };
    },
  };
}

/**
 * 控件树里网页本身的网址：最外层（不在别的网页里面）的 WebArea 里面积最大的那个的 url。
 * 没有 WebArea 是 undefined（不是网页）；有但没写 url 是 ""。
 */
export function pageUrl(tree) {
  const rows = tree?.rows ?? [];
  const web = (r) => r?.role === "AXWebArea";
  const nested = (r) => {
    for (let p = rows[r.parent]; p; p = rows[p.parent]) if (web(p)) return true;
    return false;
  };
  const tops = rows.filter((r) => web(r) && !nested(r));
  if (!tops.length) return undefined;
  const area = (r) => (Array.isArray(r.bounds) ? Math.max(0, r.bounds[2]) * Math.max(0, r.bounds[3]) : 0);
  const best = tops.reduce((a, b) => (area(b) > area(a) ? b : a));
  return typeof best.url === "string" ? best.url : "";
}

/**
 * 记下浏览器里现在是哪个网站（只留网站的键，lib/memory.js siteKey）。先看宿主最新读的控件树（state.current）：
 * 最外层面积最大的网页的 url；不是 http(s)、认不出就清成 null，不沿用旧的。树里没有网页、网页没写 url 时看结果文字里的网址；
 * 都没有、树又是新读的，也是 null。这一步没重读界面（只做了几步没附界面）才沿用上次的；换了应用就不再算。
 */
export function noteSite(state, text) {
  if (!state) return;
  const tree = state.current;
  const fresh = Boolean(tree) && tree !== state.siteTree;
  if (fresh) state.siteTree = tree;
  let site; // undefined：不知道，沿用
  const url = fresh ? pageUrl(tree) : undefined;
  if (url) site = siteKey(url);
  else {
    // 树里没有网页，或者网页没写 url：看结果文字里的地址（带端口的完整网址交给 siteKey）
    const shown = siteKey(pageUrlInText(text) ?? "");
    if (shown) site = shown;
    else if (fresh) site = null;
  }
  if (site !== undefined) {
    state.site = site;
    state.siteApp = site ? state.appInfo : null;
  }
}

/**
 * desktop 结果文字里网页本身的网址（WebArea 的 url=，或地址栏里的网址；同 lib/gate.js hostsIn 认的两处），
 * 原样带端口，交给 siteKey 定网站的键。没有是 null。
 */
export function pageUrlInText(text) {
  const s = String(text ?? "");
  const m = /WebArea\b[^\n]{0,300}?url=\\?"(https?:\/\/[^"\\\s]+)/.exec(s)
    ?? /(?:智能搜索栏|地址和搜索栏|地址栏|Address and search bar|Smart Search Field)\\?"?[^\n]{0,40}?= \\?"(https?:\/\/[^"\\\s]+)/i.exec(s);
  return m ? m[1] : null;
}

/** 正在操作的应用里现在是哪个网站（不是网页、还没读到是 null）。 */
export function siteOf(state) {
  return state?.site && state.siteApp && sameApp(state.siteApp, state.appInfo) ? state.site : null;
}

/** 系统提示里电脑操作那一节（dsh-cua 的 `computer-use:dsh-cua`）开头加的一段：先用 desktop。 */
export const CUA_SECTION = "computer-use:dsh-cua";
/**
 * dsh 运行时自带的 sharp（附件仓库用它压图）。本插件用绝对路径加载、解析不到 dsh 的包，从运行时的 node 所在目录找。
 * 找不到回 null（放大功能就不提供，照旧附整窗截图）。
 */
let sharpLib;
/** 运行时自带的推理运行库（sherpa-onnx-<平台>-<架构> 包里的 onnxruntime）；找不到回 null。 */
function seeRuntime() {
  const plat = process.platform === "win32" ? "win" : process.platform;
  const file = process.platform === "win32" ? "onnxruntime.dll" : process.platform === "darwin" ? "libonnxruntime.dylib" : "libonnxruntime.so";
  for (const base of [process.execPath, process.argv[1]]) {
    if (!base) continue;
    try {
      return join(dirname(createRequire(base).resolve(`sherpa-onnx-${plat}-${process.arch}/package.json`)), file);
    } catch {
      // 换下一个找
    }
  }
  return null;
}

function loadSharp() {
  if (sharpLib !== undefined) return sharpLib;
  sharpLib = null;
  for (const base of [process.execPath, process.argv[1]]) {
    if (!base) continue;
    try {
      sharpLib = createRequire(base)("sharp");
      break;
    } catch {
      // 试下一个
    }
  }
  return sharpLib;
}

/** 截图解成 RGB 给识字小程序（lib/seer.js）；sharp 没有、解不开回 null（小程序自己读文件）。 */
async function decodeRGB(path) {
  const sharp = loadSharp();
  if (!sharp) return null;
  const { data, info } = await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return info.channels === 3 ? { data, width: info.width, height: info.height } : null;
}

/** 整张截图是不是全透明的（lib/run.js hollow）。空图压完每千个像素只有几个字节，比这大的一定有内容，不解码。 */
export async function emptyShot(bytes, sharp = loadSharp()) {
  if (!sharp || !bytes?.length) return false;
  const size = imageSize(bytes);
  if (size && bytes.length > 4096 + (size.width * size.height) / 50) return false;
  const { hasAlpha } = await sharp(bytes).metadata();
  if (!hasAlpha) return false;
  const { channels } = await sharp(bytes).stats();
  return channels.at(-1)?.max === 0;
}

/**
 * 发给决策模型的整窗截图缩小、转 JPEG（12-18，lib/decide.js 的 dmShotImage 定缩到多大、转了用不用）。
 * 正好缩成给的宽高（fit: fill：宽高本来就按原图比例算的，不用 inside——很扁的图 inside 会多缩一截；和原图一样大就只转格式）。
 * 透明的地方（窗口圆角、阴影）垫白：JPEG 没有透明。sharp 没有、解不开都回 null，调用的地方就发原图。
 * quality：JPEG 质量，缺省 DM_SHOT_QUALITY；走知识库图超了上限时 dmShotImage 降到 70、60 再试。
 * @returns `{ bytes, width, height }`（宽高按真缩出来的写）或 null。
 */
export async function shrinkShot(bytes, { width, height, quality = DM_SHOT_QUALITY }, sharp = loadSharp()) {
  if (!sharp) return null;
  try {
    const { data, info } = await sharp(bytes)
      .resize(width, height, { fit: "fill" })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality })
      .toBuffer({ resolveWithObject: true });
    return { bytes: data, width: info.width, height: info.height };
  } catch {
    return null;
  }
}

/**
 * 截图上画无字图标的编号（lib/marks.js 定位置、画编号块）：一次解码、把编号块贴上去、编成 PNG，像素数不变。
 * @param marks - `[{ n, box }]`，box 是窗口里的点；pointsWide 是窗口宽（点），换成截图像素用。
 * @returns `{ data, mediaType, ext, width, height }`；sharp 没有、解不开、一个都贴不上回 null。
 */
export async function markShot(bytes, marks, pointsWide, sharp = loadSharp()) {
  if (!sharp || !marks?.length || !(pointsWide > 0)) return null;
  try {
    const meta = await sharp(bytes).metadata();
    const W = meta.width ?? 0;
    const H = meta.height ?? 0;
    if (!(W > 0) || !(H > 0)) return null;
    const k = W / pointsWide;
    const labels = placeLabels(marks.map((m) => ({ n: m.n, box: m.box.map((v) => v * k) })), W, H).filter((l) => l.width <= W && l.height <= H);
    if (!labels.length) return null;
    const composite = labels.map((l) => {
      const px = labelPixels(l.n, l.scale);
      return { input: Buffer.from(px.data.buffer, px.data.byteOffset, px.data.byteLength), raw: { width: px.width, height: px.height, channels: 4 }, left: l.x, top: l.y };
    });
    // 一律存成 PNG：dsh 存的截图已经是给模型的大小（多半是 WebP），PNG 编码在 Mac 上 1456 宽约 4 ms、2880 宽约 7 ms，
    // 重新编 WebP 要 60～210 ms；PNG 不压字，编号的白字边缘清楚。像素数不变。
    const data = await sharp(bytes).composite(composite).png({ compressionLevel: 4 }).toBuffer();
    return { data, mediaType: "image/png", ext: "png", width: W, height: H };
  } catch {
    return null;
  }
}

const LEAD_BODY = "原生应用的界面操作先用 desktop 工具，比 cua_run_code 快得多：要几步的事用 task 只写目标（goal），宿主用快模型做完并核对；知道每一步点哪儿就用 act 写几行指令（照界面上的字直接写，不用先看）。结果写「✔ 做成了」「全部做完」就直接回复用户，不用再核对。用户明说要打开某个应用（「打开 X」）的，直接在那个应用的界面里做，不要先去找它的连接器技能、命令行（*_cli）或接口，界面上做不到再说。只做用户要的、走步数最少的路：用户没提的颜色、字体、粗细、大小、样式、位置都用现成的，不去挑、不去改。看画面、画画也用 desktop（shot、zoom、canvas + draw）。很多步的连续操作（玩游戏、翻页、一条条处理）：看一次就把想好的几步（3～10 步）写进同一个 act，加 layout: true，做完带回界面上的字和位置，照着想下一段，别一步一调用；按固定规则反复做的用 repeat 交给宿主循环，步数多又要边看边想的用 task 加 seconds 交给快模型。画出来的内容（网页游戏的棋盘、画布）layout 和界面树里都没有：加 shot: true 看截图，照样一次写几步，宿主会比截图说画面变没变；步数多的（玩一整局）交给 task 加 seconds、shot: true，每轮附截图给快模型看着做（快模型看不了图时宿主会退回）。一次写好几步按键不算写脚本。" + WEB_USE + NO_HOW;
/**
 * 上一轮 desktop 在里面做过事的应用 → 给模型的一句（没有就空）：用户接着说的（补充、追问）默认还在这个应用里，接着在它的
 * 界面里做，不改去找它的连接器、命令行。用户说了别的应用、换了话题、或者界面上做不到，照常换。纯函数。
 */
/**
 * 从快捷输入框来的这一轮带的一段（用户 12-18：快捷输入要不要专门的提示词）：话是语音转的、用户就在最前面的应用里、
 * 结果只显示成一张小卡片。一轮开始时定下，这一轮里不变（不让 dsh 中途整段重发运行环境）。
 */
export const QUICK_NOTE = [
  "[快捷输入] 这一轮的话是用户在别的应用里按快捷键、对着屏幕底部的小输入框说的，多半是语音转的字，可能有同音字、错别字（比如「张散」其实是「张三」，「为信」其实是「微信」）：按意思理解，不要照着错字去搜、去点。",
  "要找的人、群、文件、按钮、选项，以界面上的字为准：desktop 给出的界面文字里，有读音或字形相近、意思对得上的，就是用户说的那个，搜、点、填都用界面上的写法。界面上的字个别也可能读得不准，同样按相近来对。对得上的不止一个、或者一个都没有，再问用户一句。",
  "用户要发出去、写进去的内容照意思写，明显的同音错字改正（人名、群名按界面上的写法），拿不准的不改。",
  "用户这会儿就在最前面的那个应用里，要的是在这台电脑的界面上把事做了：直接在应用的界面里操作，不要改用命令行、接口、连接器代替，除非用户点名要用。",
  "网页的事在用户自己的浏览器里做，让他看得到：用 desktop，他说了哪个浏览器就用哪个，没说就用正开着的那个。这里没有侧栏浏览器（browser_tab_*），别处说用它的，在这里都照这一条；只是查资料的用 web_search、web_fetch。",
  "用户在这里也看不到 Qiao 的页面：做好的文件用电脑上的应用打开给他看；工作台（记账、待办这类）直接用它的工具写进去，不用先打开，写好了说一句记了什么。",
  "话里可能夹着用户和旁边的人说的话、电话、视频的声音、语气词：只照对你说的做，别的不理。",
  "不要先列计划，能做就直接做；缺的东西只问一句短的。",
  "最后的回复会显示在输入框上方的一张小卡片里：用一两句话说做成了什么、结果是什么，不要标题、列表、表格、长段落，不说你是怎么看界面、怎么找到位置的。",
].join("\n");

/** 固定会话（lib/one-session.js）多带的一句：前面的是以前的事。放在 QUICK_NOTE 后面，每轮一样。 */
export const ONE_NOTE = "快捷输入的话都在这一个会话里，前面的是用户以前说过的事：只做最新这句要的；这句说到、或者接着前面说的才去看前面，没提到的旧事不要接着做。";

/** dsh 排进下一轮的用户消息（agent/inbox/spliced）里，有没有快捷输入框发的。 */
export function splicedFromBox(event, fromBox) {
  if (event?.type !== "agent/inbox/spliced" || event.data?.target !== "next-turn" || typeof fromBox !== "function") return false;
  return (event.data?.inserted ?? []).some((i) => i?.source?.kind === "user" && fromBox(i.source.rpcId));
}

export function inAppNote(name) {
  const app = String(name ?? "").trim().slice(0, 60);
  if (!app) return "";
  return `上一轮你用 desktop 在「${app}」的界面里做了事。这一轮用户说的话如果是接着那件事（补充、追问、改口），默认还在「${app}」里：接着用 desktop 在它的界面里做，不要改去找「${app}」的连接器技能、命令行（*_cli）或接口；用户说了要换别的应用、问的是不相干的事、或者界面上确实做不到，照常处理。`;
}

export const PROMPT_LEAD = `${LEAD_BODY}${CUA_USE}（cua_run_code 的用法见下面。）\n\n`;
/**
 * 只用 desktop（默认；QIAO_DESKTOP_MODEL_CUA=on 才放开）：电脑操作那一节换成这段，模型自己不再调 cua_run_code / cua
 * （tools/pre-execute 里退回）；desktop 自己照样经 dsh-cua 干活，授权、用户在用键盘鼠标时等一等都照旧。
 */
export const ONLY_GUIDE = `${LEAD_BODY}desktop 做不到的，告诉用户是哪一步、为什么做不到，不要改用 cua_run_code、cua 或命令行去点界面。\n- 第一次用真实鼠标、键盘时会请用户授权，等用户点；用户正在用键盘鼠标时 desktop 会等一会儿再做。`;

/**
 * 模型拿到的是单步 cua（开发版，qiao.patch.yml 的 cua-macos 行）时，电脑操作那一节整个换成这段：dsh 那一节约 1.9 万字，
 * 讲的是程序里的 cua 对象，和单步调用对不上，还把模型往底层一步步操作上引。用法细节在 desktop 的工具说明里。
 */
export const RAW_GUIDE = [
  "电脑操作：用 desktop 工具（用法见它的工具说明）。",
  "- 原生应用和外部浏览器（Safari、Chrome）里的界面，读、点、填、看画面、画画都用 desktop：一次调用写几行指令，宿主自己找控件、执行、读回核对，做完还会看截图确认。",
  "- 控件名照界面上的字写，界面是英文就写英文；只有图标、没名字的按钮和色块按用途写（find 铅笔、find 橙色），desktop 看截图按意思找。要看画面加 shot: true，小图标看不清 observe 加 zoom 放大那一块，要控件位置 observe 加 where: true。不用命令行裁图、放大截图。",
  "- cua 工具一次只做一个底层动作（先 getApp 拿 appHandle，按窗口的动作还要 windowId）。只在 desktop 没有的单个动作时用，比如拖拽；读界面、截图、画画都用 desktop。",
  "- 第一次用真实鼠标、键盘时会请用户授权，等用户点；用户正在用键盘鼠标（USER_ACTIVE）时等一会儿再试。",
].join("\n");

/** 运行时上下文里「这句话说到的应用」那一行的名字。 */
export const APPS_CONTEXT = "qiao-desktop:apps";

/**
 * 拼好的系统提示里，把名为 name 的运行时上下文换成 text（第一次拼时那一行还没好，等到以后补进去）。没有这一项就原样回。
 */
export function withContextText(assembly, name, text) {
  if (!Array.isArray(assembly?.contexts) || !assembly.contexts.some((c) => c?.name === name)) return assembly;
  return { ...assembly, contexts: assembly.contexts.map((c) => (c?.name === name ? { ...c, text } : c)) };
}

/** 在组装好的系统提示里，把 PROMPT_LEAD 加到电脑操作那一节开头；那一节被拿掉（只读模式）时这段也跟着没了。纯函数。 */
export function leadComputerUse(assembly, { raw = false, only = false } = {}) {
  const section = assembly?.sections?.find((s) => s?.name === CUA_SECTION);
  if (!section || typeof section.text !== "string") return assembly;
  if (only) section.text = ONLY_GUIDE;
  else if (raw) section.text = RAW_GUIDE;
  else if (!section.text.startsWith(PROMPT_LEAD)) section.text = PROMPT_LEAD + section.text;
  return assembly;
}

/**
 * 一轮结束时指针上那句：做完了（text 空，页面自己写）、停下了（用户停的，或停了它的上一级任务、会话关掉了）、
 * 没做成（出错、被宿主的规则拦下）。
 * reason：dsh turn/end 的 data.reason（{kind:"completed"} / {kind:"aborted", reason:{kind:"user"|"parent"|"disposed"|"hook"}} / {kind:"error"} …）。
 */
export function pointerEnd(reason) {
  if (reason?.kind === "completed") return { text: "", icon: "" };
  if (reason?.kind === "aborted" && ["user", "parent", "disposed"].includes(reason?.reason?.kind)) return { text: "停下了", icon: "stopped" };
  return { text: "没做成", icon: "failed" };
}

/** assistant/message 事件里模型说的字（不含想的过程和工具调用）。 */

export function replyTextOf(event) {
  const parts = event?.data?.message?.content;
  if (!Array.isArray(parts)) return "";
  return parts.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join("").trim();
}

/**
 * 壳给的指针地址和钥匙（pointer_overlay.go）：读一次就从环境变量里拿掉，Agent 跑的命令行看不到；
 * 记在进程里，开发版热更新重新加载本插件时还能用。
 */
function pointerEnv() {
  const kept = (globalThis.__qiaoPointerEnv ??= {});
  if (process.env.QIAO_POINTER_API) kept.api = process.env.QIAO_POINTER_API;
  if (process.env.QIAO_POINTER_TOKEN) kept.token = process.env.QIAO_POINTER_TOKEN;
  delete process.env.QIAO_POINTER_API;
  delete process.env.QIAO_POINTER_TOKEN;
  return kept;
}

/**
 * 壳给的快捷输入地址和钥匙（quick.go）。钥匙在一个只有本人能读的文件里（不放环境变量：dsh 启动时的环境
 * 用 ps -E 一直读得到，Agent 跑的命令也能看），读一次就删掉；记在进程里，热更新重新加载本插件时还能用。
 */
function quickEnv() {
  const kept = (globalThis.__qiaoQuickEnv ??= {});
  if (process.env.QIAO_QUICK_API) kept.api = process.env.QIAO_QUICK_API;
  const token = takeTokenFile(process.env.QIAO_QUICK_TOKEN_FILE);
  if (token) kept.token = token; // 读不到：这次没有快捷输入
  delete process.env.QIAO_QUICK_API;
  delete process.env.QIAO_QUICK_TOKEN_FILE;
  return kept;
}

/** 读壳给的钥匙文件，读完连同壳给它单开的目录一起删掉。没给、读不到都是空串。 */
function takeTokenFile(file) {
  if (!file) return "";
  let token = "";
  try {
    token = readFileSync(file, "utf8").trim();
  } catch {
    // 读不到
  }
  rmSync(file, { force: true });
  try {
    rmdirSync(dirname(file)); // 不空就留着
  } catch {
    // 留着
  }
  return token;
}

/**
 * 消息一到先打开的应用（lib/preopen.js 判断）：按 bundle id 交给 macOS 的 open（execFile 不经过 shell），会把它调到最前面。
 * 只是提前开：开不了就算了，desktop 之后照常去找、去开。不像 bundle id 的（「-」开头、带空格）不开。
 * 开成、没开成都记一行（note：名字和置信度），测试时在 qiao.log 里看得到。
 * background：在后台开（open -g，不调到前面）：快捷输入框里用输入法的语音说着话时，应用一到前面输入框就没了键盘，
 * 后面的字写不进来（用户 12-21）。这句话交出去时再不带 background 开一次，调到前面（lib/quick.js front）。
 * @param run - 换成假的 execFile 做测试
 * @returns open 跑完：打开了 true，没打开（或没开）false
 */
export function openBundle(id, log, run = execFile, note = "", background = false) {
  if (!/^[A-Za-z0-9][\w-]*(\.[\w-]+)+$/.test(String(id ?? ""))) return Promise.resolve(false);
  const why = note ? `（${note}）` : "";
  const how = background ? "-g -b" : "-b";
  return new Promise((resolve) => {
    try {
      run("/usr/bin/open", background ? ["-g", "-b", id] : ["-b", id], { timeout: 8000 }, (error) => {
        try { log?.(error ? `pre-open ${how} ${id} 没打开${why}` : `pre-open ${how} ${id}${why}`); } catch { /* 日志出错不影响 */ }
        resolve(!error);
      });
    } catch {
      resolve(false); // 起不了进程：不提前开
    }
  });
}

/** 快捷输入说到一半开过的应用，多久以内会话收到这句话时不再开（不再出指针、不再停）。 */
export const QUICK_OPENED_MS = 20_000;

/**
 * 会话收到用户的一句（消息处理里调）时提前打开：preOpener 是 lib/preopen.js createPreOpener 的结果。
 * 快捷输入说到一半开过（或正要开）的（openedAt(bundle id) 在 QUICK_OPENED_MS 以内）不再开、不出指针：连着开了几个时，
 * 再开第一个会把最后说的那个挡到后面。keyboard：输入法正往快捷输入框里写字（边说边做早到的那句，listening.keyboard）：
 * 一个都不在这里开（这里开会调到前面、抢走输入框的键盘；快捷输入那边已经在后台开了，用户 12-21），只认出是哪个应用。
 * @returns 选中的应用的 bundle id（开了、开过了、不在这里开都回）或 null
 */
export function preOpenOnMessage(preOpener, text, { still, hooks = {}, own, keyboard = false, openedAt = () => undefined, now = Date.now } = {}) {
  const already = (app) => keyboard || now() - (openedAt(app?.id) ?? -Infinity) < QUICK_OPENED_MS;
  const h = { ...hooks };
  if (h.before) {
    const before = h.before;
    h.before = (app) => (already(app) ? undefined : before(app));
  }
  return preOpener(text, { still, ...h, skip: already, own });
}

/**
 * 按 bundle id 打开应用，等 open 跑完：打开了回 true，没打开（没装、起不了进程）回 false。
 * desktop 用它打开模型点名、没在运行的应用：没打开就不白等应用连上（lib/run.js openApp）。
 * background：在后台开（open -g）：快捷输入框正被输入法的语音写字，不抢它的键盘（用户 12-21）。
 */
export function launchBundle(id, log, run = execFile, { background = false } = {}) {
  if (!/^[A-Za-z0-9][\w-]*(\.[\w-]+)+$/.test(String(id ?? ""))) return Promise.resolve(false);
  const how = background ? "-g -b" : "-b";
  return new Promise((resolve) => {
    try {
      run("/usr/bin/open", background ? ["-g", "-b", id] : ["-b", id], { timeout: 8000 }, (error) => {
        try { log?.(error ? `open ${how} ${id} 没打开（desktop 打开应用）` : `open ${how} ${id}（desktop 打开应用）`); } catch { /* 日志出错不影响 */ }
        resolve(!error);
      });
    } catch {
      resolve(false);
    }
  });
}

/**
 * 装了哪些应用（lib/preopen.js 的 APPS_SCRIPT，osascript 跑，0.1–0.3 秒，不打开任何应用）。
 * @param run - 换成假的 execFile 做测试
 * @returns `[{ id, name, file }]`
 */
export function listApps(run = execFile) {
  return new Promise((resolve, reject) => {
    try {
      run("/usr/bin/osascript", ["-l", "JavaScript", "-e", APPS_SCRIPT], { timeout: 15_000, maxBuffer: 4 << 20 }, (error, stdout) => {
        // execFile 的错误信息带着整条命令（整段脚本），日志里只记一句（12-18 审查）。
        if (error) reject(new Error(`osascript ${error.killed ? "timed out" : "failed"}${error.code !== undefined ? ` (${error.code})` : ""}`));
        else resolve(parseApps(stdout));
      });
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * 窗口在哪（lib/preopen.js 的 WINDOW_SCRIPT，osascript 跑，约 0.05 秒）。id 空：最前面的普通窗口（用户正看着的）；
 * 给了 id：等这个应用的窗口到最前面，最多 waitMs。
 * @returns `{ window, w, h }`，没有、超时、出错回 null。
 */
export function frontWindow(id = "", waitMs = 0, run = execFile) {
  return new Promise((resolve) => {
    try {
      run("/usr/bin/osascript", ["-l", "JavaScript", "-e", WINDOW_SCRIPT, String(id), String(waitMs)], { timeout: waitMs + 3000 }, (error, stdout) => resolve(error ? null : parseWindow(stdout)));
    } catch {
      resolve(null);
    }
  });
}

/**
 * 在运行的应用和最前面的应用（lib/preopen.js 的 RUNNING_SCRIPT，osascript 跑，约 0.05 秒）。
 * @returns `{ running: [bundle id…], front: { id, name } | null }`，出错、超时回 null。
 */
export function runningApps(run = execFile) {
  return new Promise((resolve) => {
    try {
      run("/usr/bin/osascript", ["-l", "JavaScript", "-e", RUNNING_SCRIPT], { timeout: 3000, maxBuffer: 1 << 20 }, (error, stdout) => resolve(error ? null : parseRunning(stdout)));
    } catch {
      resolve(null);
    }
  });
}

/** 应用的版本（osascript 跑，约 0.05 秒）：「9.3.1」。没装、超时、出错回 null。 */
export function appVersion(id, run = execFile) {
  const script = `ObjC.import("AppKit"); function run([id]) { const u = $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(id); if (u.isNil()) return ""; const v = $.NSBundle.bundleWithURL(u).objectForInfoDictionaryKey("CFBundleShortVersionString"); return v.isNil() ? "" : v.js; }`;
  return new Promise((resolve) => {
    try {
      run("/usr/bin/osascript", ["-l", "JavaScript", "-e", script, String(id)], { timeout: 3000 }, (error, stdout) => resolve(error ? null : String(stdout).trim() || null));
    } catch {
      resolve(null);
    }
  });
}

/**
 * 各块屏幕和它的可用区域（lib/window.js 的 SCREENS_SCRIPT，osascript 跑，约 0.05 秒）。
 * @returns `[{ frame, visible }]`（和窗口位置一样的坐标），出错、超时回 null。
 */
export function visibleScreens(run = execFile) {
  return new Promise((resolve) => {
    try {
      run("/usr/bin/osascript", ["-l", "JavaScript", "-e", SCREENS_SCRIPT], { timeout: 3000 }, (error, stdout) => resolve(error ? null : parseScreens(stdout)));
    } catch {
      resolve(null);
    }
  });
}

/**
 * 同一问只问一次（提前打开和「这句话说到的应用」问的一字不差）：问题相同、一分钟内的直接用前一次的答案（还在问的就等它）。
 * 没问到（null）的不留，下一次照样问。
 */
export function decideOnce(decide, { ttlMs = 60_000, max = 16, now = Date.now } = {}) {
  const cache = new Map();
  return (state, questions, signal, opts) => {
    // 不同的句子不共用答案（各自带自己的 turn 问）
    const key = JSON.stringify([currentTurn(), state, questions]);
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.answer;
    const answer = Promise.resolve().then(() => decide?.(state, questions, signal, opts) ?? null).catch(() => null);
    cache.set(key, { at: now(), answer });
    while (cache.size > max) cache.delete(cache.keys().next().value);
    void answer.then((res) => { if (res === null && cache.get(key)?.answer === answer) cache.delete(key); });
    return answer;
  };
}

/**
 * 快捷输入的提前打开，指针先出在输入框上方（用户正看着它，12-18）。box 是壳随请求带来的 { window, w, h }，输入框在屏幕上时才有。
 * 指针尖在输入框中线偏左、上沿再往上一点：气泡在指针右下，整个落在输入框上面，不压住它。没有 box 回 null（照旧用最前面的窗口）。
 */
export function aboveBox(box) {
  const w = Number(box?.w);
  const h = Number(box?.h);
  if (!box?.window || !(w > 0) || !(h > 0)) return null;
  return { window: String(box.window), w, h, at: { x: Math.round(w / 2) - 56, y: -58 } };
}

/** 指针先出来以后停多久再开应用：看得清「正在打开」，又远早于大模型的第一步（Auto 下 3–10 秒）。 */
const OPEN_PAUSE_MS = 500;

/** 监听叫醒的那一轮附在提醒后面的话（宿主同时拦下操作电脑的工具）。 */
const MONITOR_NOTE = "仅供提醒，这一轮不能操作电脑，告诉用户有变化就好。";

/**
 * 后台监听叫醒大模型的那条提醒。助理的监听（出过确认卡的）叫醒的这一轮只提醒：标成 monitor（宿主拦下操作电脑的工具），
 * 去掉「用 observe 看看」那半句，换成只提醒的说法。Agent 会话照旧。
 */
export function monitorWake(text, form, assistant) {
  if (!assistant || form === "monitor") return { text, form };
  return { text: `${String(text).replace(/要看变成什么样[^\n]*$/, "").trimEnd()}${MONITOR_NOTE}`, form: "monitor" };
}

/** 监听叫醒的那一轮不能用的工具：都是操作电脑的（看、点、打字、跑脚本）。 */
const MONITOR_DENIED = new Set(["desktop", "cua", "cua_run_code", "run_code"]);

/** 最多记多少个只提醒的监听的 job（结束通知没送到的不至于越积越多）。 */
export const MONITOR_JOBS_MAX = 64;

/** 记下一个只提醒的监听的 job：它结束时的通知也只提醒（monitorJobOf）。 */
export function markMonitorJob(jobs, id) {
  if (!jobs || id === undefined || id === null) return;
  jobs.add(String(id));
  while (jobs.size > MONITOR_JOBS_MAX) jobs.delete(jobs.values().next().value);
}

/**
 * dsh 的 job 结束通知（来源 tool-jobs，正文以「background job <id>」开头）是不是只提醒的监听的 job：是就回 job id，不是回 null。
 */
export function monitorJobOf(message, jobs) {
  if (message?.source?.kind !== "tool-jobs" || !jobs?.size) return null;
  const parts = Array.isArray(message?.content) ? message.content : [];
  const text = parts.map((p) => (p?.type === "text" && typeof p.text === "string" ? p.text : "")).join("\n");
  const id = /^background job (\S+?)(?=[\s.(]|$)/.exec(text.trimStart())?.[1];
  return id !== undefined && jobs.has(id) ? id : null;
}

/**
 * 这次调用算在哪个会话的话上：子代理（header.origin 是 subagent）沿 parentSession 一路找到最顶层的会话（同 monitorDenial）；
 * 用户自己开的侧边对话（origin 是 side）用它自己的。找不到回 undefined。
 */
export function topSessionOf(exec, agentOf = () => undefined) {
  let sid = exec?.agent?.session?.id ?? exec?.agent?.id;
  if (sid === undefined) return undefined;
  let header = exec?.agent?.session?.header;
  const seen = new Set([sid]);
  while (header?.origin === "subagent" && header.parentSession !== undefined && !seen.has(header.parentSession)) {
    sid = header.parentSession;
    seen.add(sid);
    let parent;
    try { parent = agentOf(sid); } catch { parent = undefined; }
    header = parent?.session?.header;
  }
  return sid;
}

/**
 * 一条进来的消息算谁的（createTurnOpeners 用）：用户自己打的、说的是 "user"，别人的是 "other"；没带来源的是 "unknown"；
 * 别的照它的 kind（问题卡上的回答是 "user-question-reply"：IM、共享群的同事、看共享会话的人都能答，不算用户的）。
 * own(message)：Bot 那边认得出就按它（ownUserMessage：Bot 私聊按消息是不是用户自己的客户端发的、不是同事开的；群和别的 Bot 会话一律不算），
 * 回 true / false；认不出（Agent 会话）回 undefined，再看正文里有没有 IM 转进来的标记（<dsh_im_…>）。
 */
export function turnKind(message, own) {
  const kind = message?.source?.kind;
  if (typeof kind !== "string" || !kind) return "unknown";
  if (kind !== "user") return kind;
  let judged;
  try { judged = typeof own === "function" ? own(message) : undefined; } catch { judged = false; }
  if (judged === true) return "user";
  if (judged === false) return "other";
  const parts = Array.isArray(message?.content) ? message.content : [];
  return parts.some((p) => p?.type === "text" && typeof p.text === "string" && /<dsh_im_/.test(p.text)) ? "other" : "user";
}

/**
 * 会话里出现的一条用户消息是不是用户自己的话：收进来时认定过（openers.claimed 记下了编号）就是；查不到（事件没带编号、
 * Bot 私聊里排队合并进来的没单独收一次）时按同一套来源判断现算一次，是就补记下（也算这一轮里用户说了话）。
 */
export function ownUserWords(openers, sid, message, own) {
  if (openers.ownMessage(sid, message?.id)) return true;
  if (turnKind(message, own) !== "user") return false;
  openers.claimed(sid, "user", false, message?.id);
  return true;
}

/** Bot 那边对一条消息的判断（qiao-bot 的 ownUserMessage，只读）：用户自己的回 true，不是回 false，认不出、没装回 undefined。 */
export function ownUserMessage(sid, message, bots = () => globalThis[Symbol.for("qiao.bot")]) {
  try {
    const f = bots()?.ownUserMessage;
    const r = typeof f === "function" ? f(sid, message) : undefined;
    return typeof r === "boolean" ? r : undefined;
  } catch {
    return false;
  }
}

/**
 * 每个会话这一轮是不是用户开的（关窗口、退出应用这类只在用户开的那一轮做，lib/run.js closeAsked）。
 * 一轮开始（turn/start，先于这一轮收消息）时一律先算不是；用户的消息（turnKind 是 "user"）开的、这一轮里用户插了话的算；
 * 定时任务、群聊、IM、同事、监听提醒、后台 job 通知、没带来源的不算；子代理结束的通知（subagent-settled）、问题卡上的回答
 * （user-question-reply）开的那一轮跟上一轮一样。
 * seq：这个会话第几轮（不是用户开的那几轮也要互不相同的键，turnFor 用）。
 */
export function createTurnOpeners(max = 256) {
  const now = new Map(); // 会话 id → 这一轮是不是用户开的
  const last = new Map(); // 会话 id → 上一轮是不是
  const seqs = new Map(); // 会话 id → 第几轮
  const mine = new Map(); // 会话 id → 认定是用户自己的消息编号
  const put = (map, sid, v) => {
    map.delete(sid);
    map.set(sid, v);
    while (map.size > max) map.delete(map.keys().next().value);
  };
  return {
    /**
     * 收到一条消息（kind 是 turnKind 的结果）：starts 是这一轮的第一条；id 是这条消息的编号，认定是用户的就记下
     * （session/event 里只有这些消息才算用户的话，ownMessage）。子代理结束的通知、问题卡上的回答开的一轮跟上一轮一样，插在一轮中间的不改。
     */
    claimed(sid, kind, starts, id) {
      if (sid === undefined) return;
      if (kind === "user") {
        put(now, sid, true);
        if (id !== undefined && id !== null) {
          const set = mine.get(sid) ?? new Set();
          set.add(String(id));
          while (set.size > 64) set.delete(set.values().next().value);
          put(mine, sid, set);
        }
      } else if (starts && (kind === "subagent-settled" || kind === "user-question-reply")) put(now, sid, last.get(sid) === true);
    },
    /** 这条消息（编号）是不是认定为用户自己的（claimed 时记下的）。 */
    ownMessage(sid, id) {
      return sid !== undefined && id !== undefined && id !== null && mine.get(sid)?.has(String(id)) === true;
    },
    turnStart(sid) {
      if (sid === undefined) return;
      put(now, sid, false);
      put(seqs, sid, (seqs.get(sid) ?? 0) + 1);
    },
    turnEnd(sid) {
      if (sid === undefined) return;
      put(last, sid, now.get(sid) === true);
    },
    byUser(sid) {
      return sid !== undefined && now.get(sid) === true;
    },
    seq(sid) {
      return seqs.get(sid) ?? 0;
    },
  };
}

/**
 * 宿主对一次工具调用的拦截（tools/pre-execute）。助理（Bot）和 Agent 一样能操作电脑，
 * 只有被监听的提醒叫醒（持续监听；助理的每次变了都报）、用户还没开口的那一轮，模型发起的操作电脑的工具一律不给（只提醒、不操作）。
 * 这一轮里新开的子代理（header.origin 是 subagent）沿 parentSession 一路算到最顶层的会话上，一样不给，子代理再开的子代理也算；
 * 用户自己开的侧边对话（origin 是 side，也带 parentSession）不算，照样能操作电脑；被叫醒之前就在跑的子代理也不拦
 * （按子代理的 createdAt 和叫醒的时间比）。
 * desktop 自己的内部调用（后台 task、持续监听重新找窗口；callId 记在宿主内，见 lib/driver.js isOwnCall）不拦。
 * @param monitorTurns - 这样的会话：会话 id → 叫醒的时间（毫秒）；也收 Set（不知道叫醒时间，子代理都拦）
 * @param agentOf - 按会话 id 找 Agent（拿上一层的 header）；找不到回 undefined
 */
export function monitorDenial(exec, monitorTurns, agentOf = () => undefined) {
  if (isOwnCall(exec) || !MONITOR_DENIED.has(exec?.name)) return null;
  const deny = { kind: "deny", reason: "这一轮是监听的提醒，只告诉用户有变化，不能操作电脑。用户开口以后再做。", info: { code: "qiao-desktop/monitor-notice" } };
  let sid = exec?.agent?.session?.id ?? exec?.agent?.id;
  if (sid === undefined) return null;
  if (monitorTurns.has(sid)) return deny;
  let header = exec?.agent?.session?.header;
  const seen = new Set([sid]);
  while (header?.origin === "subagent" && header.parentSession !== undefined && !seen.has(header.parentSession)) {
    const below = header;
    sid = header.parentSession;
    seen.add(sid);
    if (monitorTurns.has(sid)) {
      // below 是这个被叫醒的会话直接开的子代理：叫醒以后才开的才拦。
      const wokeAt = typeof monitorTurns.get === "function" ? monitorTurns.get(sid) : undefined;
      const born = Number(below.createdAt);
      if (!(Number.isFinite(wokeAt) && Number.isFinite(born) && born < wokeAt)) return deny;
    }
    let parent;
    try { parent = agentOf(sid); } catch { parent = undefined; }
    header = parent?.session?.header;
  }
  return null;
}

/**
 * 助理（Bot）在后台盯着之前的确认（qiao-bot 在 globalThis 上登记的 confirmWatch / bindWatchJob）。
 * 不是 Bot 的会话回 null（Agent 会话不出卡）；qiao-bot 没加载、问不到就当用户没点。
 * ask 出确认卡并等用户点，回 started（点了开始）、declined（不用了、没人点、停下了）或 unavailable（这里出不了卡，比如群聊）；
 * 点了开始时 qiao-bot 给这张卡发一个 token，bind 带着它把这次确认用在刚起的 job 上：一张卡只起一个监听。
 * 卡上只写宿主真能保证的：盯着时不点也不输入（监听本身只看不动；提醒的那一轮操作电脑的工具由宿主拦下，命令行不在其中）。
 */
export function watchConfirmFor(exec, bots = () => globalThis[Symbol.for("qiao.bot")], isBot = isBotSession) {
  const sid = exec?.agent?.session?.id;
  if (sid === undefined || !isBot(sid)) return null;
  // 这张卡点了「开始」时拿到的 token（只用一次）。
  let token = null;
  return {
    ask: async ({ app, title, long }) => {
      token = null;
      const service = bots();
      if (typeof service?.confirmWatch !== "function") return "unavailable";
      const where = title ? `「${app || "这个应用"}」的「${title}」窗口` : `「${app || "这个应用"}」的窗口`;
      const whereEn = title ? `the "${title}" window of ${app || "this app"}` : `the window of ${app || "this app"}`;
      const text = {
        zh: `要盯着${where}，最长 ${long}。盯着时不点也不输入，有变化会告诉你。`,
        en: `Watch ${whereEn} for up to ${long}. Watching never clicks or types; you'll be told about changes.`,
      };
      const reply = await service.confirmWatch({ sessionId: sid, text, signal: exec?.signal });
      const answer = reply?.answer;
      if (answer === "started" && typeof reply.token === "string" && reply.token) { token = reply.token; return "started"; }
      return answer === "declined" || answer === "started" ? "declined" : "unavailable";
    },
    bind: (jobId) => {
      if (!token) return false;
      const own = token;
      token = null;
      try { return bots()?.bindWatchJob?.({ sessionId: sid, jobId, token: own }) === true; } catch { return false; }
    },
  };
}

/** 这一轮运行时上下文里写的那一行：说到的应用那一句，能用 desktop 时再接屏幕上的窗口。 */
export function turnContextLine(turn, desktop) {
  return [turn?.app, desktop ? turn?.wins : ""].filter(Boolean).join("\n");
}

/** 是不是 Bot 的会话（qiao-bot 在 globalThis 上登记的，dsh-qiao-kb 也这样问）。qiao-bot 没加载就没有 Bot；问出错、答不上当是 Bot。 */
function isBotSession(id) {
  try {
    const check = globalThis[Symbol.for("qiao.bot")]?.isBotSession;
    return typeof check === "function" ? check(id) !== false : false;
  } catch {
    return true;
  }
}

/**
 * 快捷输入的会话（lib/quick-sessions.js，用户 12-21）：侧栏不列、「快捷输入」页的记录、最后活动超过 7 天的自动删掉。
 * 只在有快捷输入框时（壳给了 QIAO_QUICK_API）做；页面经全局 __QIAO_QUICK_HISTORY__ 知道要不要出「快捷输入」页。
 * @param dir - 快捷输入的文件夹。incognito(会话 id)：是不是无痕（认不出当无痕）。dev：开发版（只在这时记删了几个）。
 * @param one - 固定会话（lib/one-session.js）；关着是 null。
 * @returns createQuickPlace 的结果。
 */
function installQuickSessions(ctx, { dir, dirs = () => [dir], incognito, dev, one = null }) {
  const place = createQuickPlace({
    registry: () => ctx.get?.("workspaceRegistry") ?? null,
    dir,
    dirs,
    headerOf: (id) => ctx.sessions?.get?.(id)?.header,
  });
  ctx.on("webserver/index-inject", (table) => {
    table.push({ kind: "global", name: "__QIAO_QUICK_HISTORY__", value: true });
  });
  ctx.inject?.(["remoteAccess", "typertGateway"], (scope) => {
    scope.effect(() => hideQuick({ remoteAccess: scope.remoteAccess, gateway: scope.typertGateway, place, warn: (m) => ctx.logger?.warn?.(`qiao-desktop: ${m}`) }), "qiao-desktop: keep the quick sessions out of the sidebar");
  });
  const sessionsService = () => globalThis[Symbol.for("qiao.sessions")] ?? null;
  const deletedIds = () => {
    try {
      return sessionsService()?.deleted?.() ?? new Set();
    } catch {
      return new Set();
    }
  };
  const itemsOf = (controller) => async (signal) => (await controller.list({}, signal))?.items ?? [];
  const archivedOf = (registry) => () => new Set(registry.archivedSessionIds ?? []);
  // 「快捷输入」页（client.js）读记录、记入口放哪：只绑本机回环地址时才注册（同监听）
  const entryPrefs = createEntryPrefs({ file: join(process.env.DSH_HOME || join(homedir(), ".dsh"), "qiao-desktop", "quick-entry.json"), fs: fsp });
  ctx.inject?.(["connection", "webServer", "sessionController", "workspaceRegistry"], (scope) => {
    if (scope.connection?.allowsRemoteAuthorities !== false || !["127.0.0.1", "::1"].includes(scope.webServer?.host)) return;
    const deps = {
      items: itemsOf(scope.sessionController), place, archived: archivedOf(scope.workspaceRegistry), deleted: deletedIds, incognito,
      events: (id, s) => sessionEvents(scope.sessionController, id, s),
      ...(one ? { mine: one.mine, page: (id, before, s) => sessionPage(scope.sessionController, id, before, s) } : {}),
    };
    scope.effect(() => scope.connection.fetch.register(quickRoute({
      history: (before, signal) => quickHistory(deps, before, signal),
      items: (ids, signal) => quickItems(deps, ids, signal),
      title: (id, signal) => quickTitle(deps, id, signal),
      quick: (id) => Boolean(place.session(id)),
      entry: entryPrefs,
    })), "qiao-desktop: quick history");
  });
  ctx.inject?.(["sessionController", "workspaceRegistry", "sessionPersistence"], (scope) => {
    const items = itemsOf(scope.sessionController);
    const archived = archivedOf(scope.workspaceRegistry);
    // 自动清理：启动后清一次，之后每天一次
    const movedFile = join(process.env.DSH_HOME || join(homedir(), ".dsh"), "qiao-move.json");
    const moved = () => {
      try {
        return new Set(Object.values(JSON.parse(readFileSync(movedFile, "utf8"))?.moves ?? {}).map((m) => m?.from).filter((id) => typeof id === "string"));
      } catch {
        return new Set();
      }
    };
    let running = null;
    const clean = () => {
      if (running) return;
      const stop = new AbortController();
      const service = sessionsService();
      running = { stop };
      void cleanQuick({
        items, place, archived, moved,
        // 正在用的固定会话永远不删（换下来的旧会话照 7 天规则）
        ...(one ? { keep: (id) => id === one.current() } : {}),
        // 认树用 dsh-qiao-sessions 删除时同一份 header；最后活动再读一次日志确认
        headers: async (signal) => { signal?.throwIfAborted(); return (await scope.sessionPersistence.list()).map((snapshot) => snapshot?.header); },
        lastEvent: (id, signal) => lastEventAt(scope.sessionController, id, signal),
        active: async (id) => {
          const activity = await ctx.waterfall("workspace/session-activity", { sessionId: id }, () => Promise.resolve([]));
          return Array.isArray(activity) && activity.length > 0;
        },
        archive: (id) => scope.workspaceRegistry.archiveSession(id),
        remove: typeof service?.delete === "function" ? (id) => service.delete(id) : undefined,
        forget: (ids) => globalThis[Symbol.for("qiao.kb.scope")]?.forget?.(ids),
      }, { signal: stop.signal }).then((got) => {
        // 删不掉的正式版也记一行（只有个数）；别的只在开发版记
        if (got.failed) ctx.logger?.warn?.(`qiao-desktop: quick: ${got.failed} old session${got.failed === 1 ? "" : "s"} could not be deleted`);
        if (dev && (got.deleted || got.later || got.clock)) ctx.logger?.warn?.(`qiao-desktop: quick: cleaned ${got.deleted} old session${got.deleted === 1 ? "" : "s"}${got.later ? `, ${got.later} left for next time` : ""}${got.clock ? ", skipped: the clock is behind the last activity" : ""}`);
      }, (error) => {
        if (dev && !stop.signal.aborted) ctx.logger?.warn?.(`qiao-desktop: quick: clean-up failed (${error?.name ?? "error"})`);
      }).finally(() => { running = null; });
    };
    scope.effect(() => {
      const first = setTimeout(clean, CLEAN_FIRST_MS);
      const every = setInterval(clean, CLEAN_EVERY_MS);
      first.unref?.();
      every.unref?.();
      return () => {
        clearTimeout(first);
        clearInterval(every);
        running?.stop.abort();
      };
    }, "qiao-desktop: quick clean-up");
  });
  return place;
}

/**
 * @param opts.states - 每个 Agent 的 desktop 状态（测试传进来看钩子改了什么；平常不给，自己建一份）。
 */
export function apply(ctx, { states: givenStates = null, run = execFile, seer: givenSeer = null, listening: givenListening = null } = {}) {
  // states、run（执行外部程序的 execFile）、seer（识字小程序）、listening（边说边做）：测试换成假的
  // 过期的截图换成一句话（lib/stale-shots.js）：留在对话里的截图让之后每一步都慢几秒。没有 tokenMeter 的组合里什么也不做。
  // 快捷输入的会话再把答复过的那几轮里的长结果（界面树）收成成没成几行（接着上一件的会话越拖越长）；QIAO_QUICK_SLIM=off 不收。
  // cwdOf、quickDirsNow、incognitoOf 在下面定义，这里只在每一步之前调。开发版、非无痕才记数（不记内容）。
  installStaleShots(ctx, {
    slimTrees: (session) => process.env.QIAO_QUICK_SLIM !== "off" && isQuickDir(cwdOf(session), quickDirsNow()),
    log: process.env.QIAO_DEV_PLUGINS
      ? (session, count, chars) => { if (!incognitoOf(session)) ctx.logger?.warn?.(`qiao-desktop: quick: ${session.id}: ${count} earlier result(s) shortened, −${chars} chars`); }
      : null,
  });
  const pointer = createPointer({ ...pointerEnv(), log: (m) => ctx.logger?.warn?.(`qiao-desktop: ${m}`) });
  ctx.logger?.warn?.(`qiao-desktop: pointer ${pointer.on ? "on" : "off (no QIAO_POINTER_API)"}`);
  // 快捷输入（lib/quick.js）：壳的输入框发来的话交给 Agent 会话。要 dsh 的 Connection 才能建会话、发消息。
  const quick = quickEnv();
  let quickBox = null;
  // 固定会话（lib/one-session.js，用户 12-22）：快捷输入的每句都进同一个会话，旧的趁空闲收成一小段。
  // DSH_HOME 按账号、工作区分开，所以每个工作区各有一个。QIAO_QUICK_ONE_SESSION=0 关掉。
  const placeRef = { place: null };
  const controllerRef = { get: null };
  ctx.inject(["sessionController"], (scope) => {
    scope.effect(() => {
      controllerRef.get = scope.sessionController;
      return () => { if (controllerRef.get === scope.sessionController) controllerRef.get = null; };
    }, "qiao-desktop: quick session reader");
  });
  const one = quick.api && quick.token && oneSessionOn() ? createOneSession({
    file: join(process.env.DSH_HOME || join(homedir(), ".dsh"), "qiao-desktop", "quick-session.json"),
    agentOf: (sid) => agentOf(sid),
    wake: async (sid) => {
      if (!controllerRef.get) throw Object.assign(new Error("session service not up yet"), { code: "not-ready" });
      const got = await controllerRef.get.resolveAgent(sid);
      if (got?.error) throw got.error;
      return got?.agent;
    },
    // 归档了、删了、移到别的项目了、确实是无痕的不再用；认不出来（登记表、kb 插件还没加载）当能用，不然每次启动都会另建
    usable: (sid) => {
      if (registry.ref && (registry.ref.archivedSessionIds ?? []).includes(sid)) return false;
      if (globalThis[Symbol.for("qiao.sessions")]?.deleted?.()?.has?.(sid)) return false;
      if (placeRef.place?.elsewhere(sid)) return false;
      return globalThis[Symbol.for("qiao.kb.scope")]?.incognito?.({ id: sid }) !== true;
    },
    meter: () => ctx.get?.("tokenMeter"),
    flush: async (session) => { await ctx.get?.("sessions")?.flush?.(session); },
    free: () => quickBox !== null && quickBox.idle(),
    roll: (join) => (quickBox ? quickBox.swap(join) : Promise.resolve()),
    log: (m) => ctx.logger?.warn?.(`qiao-desktop: quick: ${m}`),
  }) : null;
  if (one) {
    ctx.effect?.(() => () => one.stop(), "qiao-desktop: quick session");
    // 每一步之前：该收的旧内容收掉；上一轮以后宿主直接做了的，第一步带给模型
    ctx.on("agent/pre-step", async (payload, next) => {
      const session = payload.agent?.session;
      // 收回、停下、让路时还没读到的话不算（one.refuse）：去掉以后没有话的这一轮直接结束，不请求模型
      const messages = one.keep(session, payload.messages);
      if (payload.step === 1 && messages !== payload.messages && !messages.length) return { kind: "enter", messages: [] };
      let note = null;
      try {
        note = one.beforeStep(session, payload.step, messages);
      } catch (error) {
        ctx.logger?.warn?.(`qiao-desktop: quick: one session: ${error?.message ?? error}`);
      }
      const decision = await next();
      if (decision?.kind !== "enter") return decision;
      const kept = one.keep(session, decision.messages);
      if (kept === decision.messages && !note) return decision;
      // 准备这一步的时候才收回的：没有用户的话了，也不请求
      if (payload.step === 1 && kept !== decision.messages && !kept.some((m) => payload.messages.some((c) => c.id === m.id))) return { ...decision, messages: [] };
      return { ...decision, messages: note && kept.length ? [note, ...kept] : kept };
    }, { prepend: true });
    ctx.on("session/event", (session, event) => { if (event?.type === "turn/end") one.ended(session?.id); });
  }
  // 边说边做（lib/listen.js）：快捷输入说到一半就开始的会话「在听」，说完之前只放行看、找、点开，这一轮也不结束。
  // 开关：lib/listen.js 的 EARLY_ON（改成 false 关掉），QIAO_QUICK_EARLY=0 / 1 优先；每段录音都重新看，关了以后照旧说完再交。
  const listening = givenListening ?? createListening({ log: (m) => ctx.logger?.warn?.(`qiao-desktop: ${m}`) });
  const keysBehind = new Map(); // 会话 id → 输入框被输入法写字时 desktop 在后台开的应用（bundle id），keyboardFor
  // 每句话从开始听到做完的用时（识别、决策模型、走哪一层、大模型每一步、每次工具调用）：发布版也记，只记毫秒、次数和代号，不记字；
  // 无痕会话不记；写在本机 qiao-desktop/stage-times.jsonl（lib/stage-times.js，统计 scripts/desktop/stage-times.mjs），
  // 社区版只留在本机，不上传。没有会话的句子（没听清）按输入框最近那个会话看是不是无痕。
  const stageHome = join(process.env.DSH_HOME || join(homedir(), ".dsh"), "qiao-desktop");
  // 做法包、决策题的字和门槛由云端更新（lib/cloud-packs.js）：启动时先用存下的，马上拉一次最新的
  const cloudPacks = createCloudPacks({ dir: stageHome, log: (m) => ctx.logger?.info?.(`qiao-desktop: ${m}`) });
  ctx.effect(() => cloudPacks.start(), "desktop cloud packs");
  const stages = createStageTimes({
    // 真正在用的：自带的做法包更新时云端那份没用上，记 0
    packs: () => {
      const held = cloudPacks.versions();
      return { ...held, recipes: packs.some((p) => p.version >= held.recipes) ? 0 : held.recipes };
    },
    write: stageLog(stageHome),
    privateFor: (given) => {
      const sid = given || quickBox?.lastSession?.() || "";
      return sid ? incognitoOf(agentOf(sid)?.session ?? { id: sid }) : false;
    },
  });
  ctx.effect(() => watchDecisions((info) => stages.decided(info)), "desktop decision times");
  // 每一份决策模型都带 log：知识库那一路谁先撞到 404 / 429 / 401 / 403 / 413 都记得下来（只有状态、停多久、图多大）。
  const dmLog = (m) => ctx.logger?.warn?.(`qiao-desktop: ${m}`);
  const answerDecider = createDecider({ key: () => keyRef.get?.(), log: dmLog });
  // 边说边做挂着的一步，说完以后还照不照做（lib/listen.js heldQuestion）：true / false，没问到 null
  const heldDecider = createDecider({ key: () => keyRef.get?.(), timeoutMs: 1000, log: dmLog });
  // 题目的字可以由云端改的只有这一份（lib/tuning.js）：归类、直接做、说完没有。停下、撤回、接着做、授权、是不是对助手说的都用上面那份
  const tunedDecider = createDecider({ key: () => keyRef.get?.(), timeoutMs: 1000, log: dmLog, tune: tuneQuestions });
  const judgeHeld = async (seenThen, final, commands, signal) => {
    if (process.env.QIAO_DESKTOP_DM === "0") return null;
    const q = heldQuestion(seenThen, final, commands);
    const res = await heldDecider(q.state, q.questions, signal);
    return res ? heldGoes(res) : null;
  };
  // 快捷输入插话打断重来（指针不说「停下了」）、撤回 / 说一半不说了（做法不记失败）的会话（createStopMarks）。
  // 正在跑一轮才记撤回：inTurn 在下面定义，回调到的时候已经有了。
  const stops = createStopMarks({ busy: (sid) => inTurn.has(sid) });
  // 快捷输入插进会话的话（N2，createHeard）：desktop 一次调用开始以后又来了，这一批在下一个会改东西的动作前停下
  const heard = createHeard();
  const yields = createHeard(); // 另一件在等它停下（lib/quick.js pauseFor）
  // 会话里正在跑的 desktop 调用（createDeskBusy）：只剩收尾的话时替它收尾之前看（N1，复审：取消和工具开跑撞上）
  const deskBusy = createDeskBusy();
  const deskLock = createDeskLock(); // 快捷输入的会话之间：同时只有一个在跑 desktop 的一批
  // 宿主直接做（lib/direct.js 登记表）：给接着做的大模型的几行（宿主做了的、没做成的，用户的话交给大模型那一刻
  // agent/inbox/claimed 挪成这一轮的，经 systemPrompt 的 qiao-desktop:direct 进上下文，不拼进用户的话）；
  // 会话里的 /do 命令（下面注册，只在 Mac 上有识字小程序时），desktop 工具注册好以后才有。
  const directNotes = createDirectNotes();
  const deskTool = { tool: null };
  const registry = { ref: null };
  ctx.inject(["workspaceRegistry"], (scope) => {
    registry.ref = scope.workspaceRegistry;
    scope.effect(() => () => {
      if (registry.ref === scope.workspaceRegistry) registry.ref = null;
    });
  });
  const fastHanded = new Map(); // 会话 id → B 路没做完交出去的那次 { turn, agent }（下一条用户的话到了用掉）
  // 做法由宿主回放（lib/replay.js）：QIAO_QUICK_REPLAY=0 关掉。allRecipes 在下面建好以后才有
  const replayHealth = createReplayHealth();
  // 云端换了做法包：同一个 id 可能已经改好了，之前没做成的不算
  let replayPack = null;
  const replayUsable = (id) => {
    const v = cloudPacks.versions().recipes;
    if (v !== replayPack) replayHealth.clear();
    replayPack = v;
    return replayHealth.ok(id);
  };
  const recipesRef = { all: () => [] };
  const learnerRef = { played: () => {}, quick: () => () => {} };
  const replaysFor = (said, windows) => (process.env.QIAO_QUICK_REPLAY === "0" || process.platform !== "darwin" ? []
    : replayOptions(said, recipesRef.all(), { windows, usable: replayUsable }));
  const directCommand = createDirectCommand({
    windows: () => seer.windows({ timeoutMs: 1000 }),
    tool: (agent) => (deskTool.tool && hasDesktop(agent) ? deskTool.tool : null),
    busy: (sid) => inTurn.has(sid),
    pointer: { done: (sid, text, icon) => pointer.done(sid, text, icon) },
    // 对窗口做好一个记一个：模型接着做时知道窗口在哪个应用（和模型自己调 desktop 一样，下一轮的 qiao-desktop:in-app）
    used: (sid, app) => { desktopUsed.add(sid); desktopApp.set(sid, app); },
    // 关窗口、退出应用：整句已经判过是要关（sure，lib/run.js closeAsked 不再问）；没做成交给大模型时，问没问过保存这类按轮记的一起带过去
    extra: ({ sid, said, agent, place }) => {
      const sure = CLOSE_SURE[place?.groups?.[0]?.how];
      if (!sure) return null;
      const turn = `quick:${sid ?? ""}:${Date.now()}`;
      if (sid !== undefined) fastHanded.set(sid, { turn, agent });
      return { exec: { [QUICK_EXEC]: { said, turn, sure } }, end: (ok) => { if (ok && sid !== undefined) fastHanded.delete(sid); } };
    },
    // 固定会话里宿主做成了的从会话记录里取（one.beforeStep），不在这里再记一遍
    notes: { add: (sid, line, ms) => { if (sid !== one?.current()) directNotes.add(sid, line, ms); } },
    doneNote: directDoneNote,
    // B 路（lib/fast.js）：快捷输入交来的、判成一个应用里照字面就能做完的，交给 task 快循环
    // turn：这次调用自己的一轮（关窗口这类的核对按轮记，不和这个会话之前的混）
    // 没做完（交给大模型）：记下这次的键，接手那一轮的用户消息到了把按轮记的核对改记过去（fastHanded，复审 M2）
    runners: { [REPLAY_ABILITY]: async (job) => {
      const sid = job.agent?.session?.id;
      const turn = `quick:${sid ?? ""}:${Date.now()}`;
      if (sid !== undefined) fastHanded.set(sid, { turn, agent: job.agent });
      const out = await runReplay({ ...job, turn, log: warn, health: replayHealth, onPlayed: (p) => learnerRef.played(job.agent?.session, { ...p, ask: job.said }) });
      if (sid !== undefined && out?.ok === true) fastHanded.delete(sid);
      return out;
    }, [FAST_ABILITY]: async (job) => {
      const sid = job.agent?.session?.id;
      const turn = `quick:${sid ?? ""}:${Date.now()}`;
      // 一开始就记上：插话、要同意收回时命令先返回，大模型那一轮可能比这里的收尾先到（复核 M2 窄缝）；做成了再删
      if (sid !== undefined) fastHanded.set(sid, { turn, agent: job.agent });
      // 做成了也复盘存成做法（lib/learn.js quick）：下次同一件事宿主直接回放
      const learned = learnerRef.quick(job.agent?.session, job.said);
      let out = null;
      try { out = await runFast({ ...job, turn }); } finally { learned(out?.ok === true); }
      if (sid !== undefined && out?.ok === true) fastHanded.delete(sid);
      // 没做完交给大模型：接手那一轮的思考档位调高（lib/gears.js；要用户确认、用户在动键盘这类不算）
      else if (sid !== undefined && out && out.ok === false) gears.fastFailed(sid, out.kind);
      return out;
    } },
  });
  // B 路开着没有（lib/quick.js fastOn）：QIAO_QUICK_FAST=0 关掉；要有决策模型、会话里的 /do（Mac 上有识字小程序时才注册）、
  // 能用的快模型（lib/plan.js pickPlanner，这时还不知道会话用哪个模型，按用户的小任务模型和 QIAO_DESKTOP_PLANNER 看）。
  const ownModels = () => globalThis[Symbol.for("qiao.own-models")];
  const smallModel = () => { try { return ownModels()?.smallNow?.() ?? null; } catch { return null; } };
  const fastOn = () => fastSwitch({ env: process.env, platform: process.platform, seeing: Boolean(seer), planner: pickPlanner({ env: process.env.QIAO_DESKTOP_PLANNER, small: smallModel() }) });
  // 会话建好以后、B 路动手之前（lib/quick.js fastGate，复审 1、5）：B 路不经过模型调用工具时的把关（tools/pre-execute）和问用户，
  // 正常流程里会挡下、会问用户的这里先看，拿不准就交给大模型：
  // - 应用授权（dsh-cua「允许智能体自动操作此应用吗？」，存在 dsh 的 profile 存储里，cuaAccess.applications() 读）：只走一直允许过的；
  // - 这个会话这时不能操作电脑（用户还在说、监听叫醒的那一轮）；
  // - 这个会话的快模型（和 task 同一个判断：会话现在用的模型、网关的轻量模型，要有 llm 服务）。
  // 做的时候还会弹的（键盘鼠标授权、确认）由 quick.js 收回、停下交给大模型。
  const fastPlanRef = { ready: null }; // 下面的 inject 里建 planFor 时填
  const fastGate = async (place, sid) => {
    if (!sid || !place?.app) return false;
    if (listening.on(sid) || monitorTurns.has(sid)) return false;
    const agent = agentOf(sid);
    if (!agent) return false;
    // 回放做法不用快模型
    if (place.ability !== REPLAY_ABILITY && (typeof fastPlanRef.ready !== "function" || !fastPlanRef.ready(agent))) return false;
    let access;
    try { access = ctx.get?.("cuaAccess"); } catch { access = undefined; }
    if (typeof access?.applications !== "function") {
      ctx.logger?.warn?.("qiao-desktop: quick: fast: app access state unavailable; handing it to the model");
      return false;
    }
    const status = await access.applications();
    const known = (installed?.get?.() ?? []).find((a) => place.app.id && a.id === place.app.id);
    const ok = alwaysAllowed(status, { path: known?.path });
    if (!ok) ctx.logger?.warn?.(`qiao-desktop: quick: fast: the app is not always allowed${known?.path ? "" : " (install path unknown)"}; the model will ask as usual`);
    return ok;
  };
  // dsh 的「自动电脑操作」开没开（ui-cua 的 enabled，默认关；关着时 dsh 不给 cuaEnabled，电脑操作整组不加载）。快捷输入据此提醒。
  let cuaReady = false;
  ctx.inject(["cuaEnabled"], (scope) => {
    scope.effect(() => {
      cuaReady = true;
      return () => { cuaReady = false; };
    });
  });
  // 快捷输入的会话建在这个文件夹里（内置「快捷输入」项目也是它）
  const QUICK_DIR = join(process.env.DSH_HOME || join(homedir(), ".dsh"), "qiao-desktop", "quick");
  // 快捷输入新建的会话用哪个模型：设置 → 对话「快捷输入模型」选过、还合格的（lib/quick-model.js checkChoice；存在这个工作区的
  // qiao-quick-model.json）；没选过就用默认模型，默认模型看不了图时换成用户加的能看图的（dsh-qiao-local lib/roles.js pickSight）。
  // 换的思考档位取最低（有「关闭」就关），做不成再调高（lib/gears.js）。
  // 只记在这个会话上（agent.model.select 写 model/selection），不动用户的默认模型：dsh 的 session/selectModel 会顺手存成默认。
  // 换不了：照旧用默认。QIAO_QUICK_MODEL=default 关掉。
  let quickLlm = null;
  ctx.inject(["llm"], (scope) => {
    quickLlm = scope.llm;
    scope.effect(() => () => { if (quickLlm === scope.llm) quickLlm = null; }, "qiao-desktop: quick model check");
  });
  const QUICK_MODEL_FILE = join(process.env.DSH_HOME || join(homedir(), ".dsh"), "qiao-quick-model.json");
  // 固定会话（again：它的下一句，或者设置刚改过）一直用着：选法（设置里选的、用户的默认模型、换成的那个）和上次一样就不动，
  // 用户在会话里自己换过的留着；变了才换。重启以后档位表（gears）没了，模型还是那个就补上。
  const gearsSet = new Set();
  const quickModel = async (sid, { again = false } = {}) => {
    if (process.env.QIAO_QUICK_MODEL === "default") return null;
    const agent = agentOf(sid);
    if (typeof agent?.model?.select !== "function") return null;
    // 存的选择按设置里能选的同样条件再看一次（服务商删了、模型下架、不收图片）：不合格当没选过
    const choice = (await checkChoice(quickLlm, readChoice(QUICK_MODEL_FILE))) ?? (await ownModels()?.sight?.().catch(() => null)) ?? null;
    let now = agent.model.current?.();
    if (again) {
      try { now = ctx.get?.("agentDefaultModel")?.currentSelection?.(); } catch { now = undefined; }
    }
    const own = !choice; // 没另选：用默认模型
    const route = own ? null : await quickModelRoute({ choice, llm: quickLlm });
    const chosen = own ? now : route;
    const key = chosen?.provider ? [chosen.provider, chosen.model, chosen.reasoningEffort ?? ""].join("/") : "";
    const kept = one !== null && sid === one.current();
    if (again && kept && (!key || key === one.model())) {
      if (route && !gearsSet.has(sid) && agent.model.current?.()?.model === route.model) {
        gearsSet.add(sid);
        gears.setup(sid, { provider: route.provider, model: route.model, levels: route.levels ?? [], base: route.reasoningEffort, defaultEffort: route.defaultEffort });
      }
      return null;
    }
    if (one !== null && key) one.setModel(key, sid);
    gearsSet.add(sid);
    if (!route) {
      if (!again || !own || !now?.provider) return null;
      agent.model.select({ provider: now.provider, model: now.model, ...(now.reasoningEffort ? { reasoningEffort: now.reasoningEffort } : {}) });
      return `${now.provider}/${now.model}`;
    }
    const pick = { provider: route.provider, model: route.model, ...(route.reasoningEffort ? { reasoningEffort: route.reasoningEffort } : {}) };
    // 先问一次 dsh 能不能用（同 session/selectModel 的检查），不能用就不换，免得这句一交出去就报模型不可用
    if (typeof quickLlm?.resolveCallConfig === "function") await quickLlm.resolveCallConfig(pick);
    agent.model.select(pick);
    // 档位表、最低档、默认档按会话记下，做不成时调高用（lib/gears.js）
    gears.setup(sid, { provider: pick.provider, model: pick.model, levels: route.levels ?? [], base: pick.reasoningEffort, defaultEffort: route.defaultEffort });
    return `${pick.provider}/${pick.model}${pick.reasoningEffort ? ` (${pick.reasoningEffort})` : ""}`;
  };
  // 快捷输入的思考档位：默认最低，这一轮做不成才调高（lib/gears.js）。只管 quickModel 换过模型的会话。
  // 调高走 agent.model.select、在记失败的当下（下一步准备之前）：dsh 0.3.0 不许 agent/request 改档位。
  const gears = createGears({ agentOf: (sid) => agentOf(sid), log: (m) => ctx.logger?.warn?.(`qiao-desktop: ${m}`) });
  // 会话归档（删掉快捷输入的旧会话也走归档）：忘掉。卸下内存（session/disposed）不忘：再载入时模型、档位照旧。最多记 64 个会话。
  ctx.on("workspace/session-archived", (request) => { gears.forget(request?.sessionId); });
  // 设置 → 对话「快捷输入模型」（dsh-qiao-desktop client.js QuickModelRow）：
  // POST api/qiao-quick-model `{ op: "get" }` → `{ ok, value: { available, choice, options, defaultName } }`（available：有快捷输入框）；`{ op: "set", choice }`（null = 默认）。
  // 「默认（X）」的 X：用户的默认模型；它看不了图时是替它的那个（dsh-qiao-local lib/roles.js pickSight）。
  const quickDefaultName = async (options) => {
    let def = null;
    try { def = ctx.get?.("agentDefaultModel")?.currentSelection?.() ?? null; } catch { def = null; }
    if (!def?.provider || !def?.model) return null;
    const route = (await ownModels()?.sight?.().catch(() => null)) ?? { provider: def.provider, model: def.model };
    const listed = options.find((o) => o.provider === route.provider && o.id === route.model)?.name;
    if (listed) return listed;
    try { return ((await quickLlm?.listModels?.(route.provider)) ?? []).find((m) => m?.id === route.model)?.name ?? route.model; } catch { return route.model; }
  };
  // 防护同 api/qiao-watch（lib/watch-center.js watchRoute）：只在本机回环注册、自定义请求头、JSON、同源、请求体限大小。
  ctx.inject(["connection", "webServer"], (scope) => {
    if (scope.connection?.allowsRemoteAuthorities !== false || !["127.0.0.1", "::1"].includes(scope.webServer?.host)) return;
    scope.effect(() => scope.connection.fetch.register({
      path: "/api/qiao-quick-model",
      methods: ["POST"],
      requestBody: "buffered",
      fetch: async (request) => {
        const reply = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
        // 只认本插件页面发的：别的网页跨站发不出这个头，也不是同源
        if (request.method !== "POST" || request.headers.get("x-qiao-quick-model") !== "1"
          || !/^application\/json\b/i.test(request.headers.get("content-type") ?? "")
          || ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) return new Response("forbidden", { status: 403 });
        let body;
        try {
          const input = await request.text();
          if (input.length > 4096) return reply({ ok: false, error: { message: "request too large" } }, 413);
          body = JSON.parse(input);
        } catch {
          body = {};
        }
        try {
          if (body?.op === "set") {
            // 和设置里能选的同样条件（checkChoice）：不合格的不存
            const choice = body.choice ?? null;
            if (choice !== null && !(await checkChoice(quickLlm, choice))) return reply({ ok: false, error: { message: "this model cannot be used for quick input" } }, 400);
            writeChoice(QUICK_MODEL_FILE, choice);
            // 固定会话马上跟着换（没读进来的等下一句）
            if (one?.current()) void quickModel(one.current(), { again: true }).catch(() => {});
          } else if (body?.op !== "get") return reply({ ok: false, error: { message: `Unknown op ${String(body?.op)}` } }, 400);
          const options = await listOptions(quickLlm);
          const choice = await checkChoice(quickLlm, readChoice(QUICK_MODEL_FILE));
          const defaultName = await quickDefaultName(options);
          return reply({ ok: true, value: { available: Boolean(quick.api && quick.token), choice, options, defaultName } });
        } catch (error) {
          return reply({ ok: false, error: { message: error instanceof Error ? error.message : String(error) } });
        }
      },
    }), "qiao-desktop: quick model setting");
  });
  if (quick.api && quick.token) {
    // 快捷输入这件事里 Agent 问用户：输入框上也出（用户 12-18），两边谁先答算谁的；别的会话原样交下去（lib/quick.js ask）
    ctx.on("user-questions/request", (request, next) => (quickBox ? quickBox.ask(request, next) : next()), { prepend: true });
    // 执行命令要用户同意（dsh 的 approval/request，Qiao 里那张「等你确认」卡）：快捷输入这件事里的也出在输入框上（用户 12-21），
    // 同样谁先答算谁的（lib/quick.js approve）
    ctx.on("approval/request", (request, next) => (quickBox ? quickBox.approve(request, next) : next()), { prepend: true });
    ctx.inject(["connection", "typertGateway"], (scope) => {
      /**
       * 说的应用名是不是听错了（lib/target.js）：`{ q, note(res), how }`，不用问回 null。写的是装了、没有窗口的应用时同时看它在不在运行
       * （最小化、隐藏的也没有窗口）。日志只写 how，不写名字。
       */
      const targetFor = (said, windows, { half = "", before = [] } = {}) => {
        let apps = null; // 还没列出来：不问
        try { apps = installed?.get?.() ?? null; } catch { apps = null; }
        const q = targetQuestion({ said, half, windows, apps, before });
        if (!q) return null;
        const alive = q.closed.length ? runningApps(run) : null;
        const aim = { q, how: "no answer", note: async (res) => {
          // 和决策那次同时问的（约 0.05 秒），多半已经回来了；卡住时不等它
          const now = alive && res ? await Promise.race([alive, new Promise((r) => setTimeout(r, 100))]) : null;
          const hit = targetAnswer(res, q, { running: now?.running ?? null });
          if (res) aim.how = !hit ? "as written" : hit.name ? `misheard ${hit.confidence.toFixed(2)}` : "not open";
          return targetNote(hit);
        } };
        return aim;
      };
      scope.effect(() => {
        // 下一句话要进的会话是不是无痕（认不出当无痕）：是的话屏幕上的字不传、不附（会话名照传，用户 12-22 定）
        const voiceBox = { on: null }; // 只听录过声音的人（lib/voice-owner.js），流式识别开着才有
        const nextPrivate = () => privateNext([box.lastSession(), one?.current()], (sid) => incognitoOf(agentOf(sid)?.session ?? { id: sid }));
        // 小巧最近做过的事（lib/work-gate.js、lib/work-desk.js，用户 12-23）：说的是哪件就回她的聊天里做。QIAO_QUICK_WORK=0 关掉
        const shelf = process.env.QIAO_QUICK_WORK === "0" ? null : createWorkShelf({ read: () => globalThis[Symbol.for("qiao.bot")]?.recentWork?.() ?? [], log: dmLog });
        const deskFile = join(dirname(QUICK_DIR), "quick-work.json");
        const box = createQuick({
          desk: shelf && ((on) => createWorkDesk({
            ...on,
            bot: () => globalThis[Symbol.for("qiao.bot")],
            keep: createWorkKeep({ dir: join(dirname(QUICK_DIR), "quick-keep") }),
            titles: async () => ((seer ? await seer.windows({ timeoutMs: DIRECT_WINDOWS_MS }) : null) ?? []).map((w) => w.title ?? ""),
            open: (path) => new Promise((resolve, reject) => (process.platform === "win32" ? execFile("explorer.exe", [path], () => resolve()) : execFile(process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", [path], (error) => (error ? reject(error) : resolve())))),
            store: {
              read: () => { try { return JSON.parse(readFileSync(deskFile, "utf8")); } catch { return []; } },
              write: (list) => { const temp = `${deskFile}.tmp`; writeFileSync(temp, JSON.stringify(list), { mode: 0o600 }); renameSync(temp, deskFile); },
            },
            changed: () => { void shelf.refresh(); },
            log: (m) => ctx.logger?.warn?.(`qiao-desktop: ${m}`),
          })),
          // 她问着的时候说的一句，是在答她还是说别的事
          answerGate: async (question, said, signal) => {
            const res = await heldDecider({ question: String(question).slice(0, 300), said: String(said).slice(0, 300) }, { is: { type: "choice", instructions: "助手问了用户 question，随后用户说了 said。said 是在回答这个问题，还是在说别的事（让助手去做另一件事、问别的、叫停）？", criteria: { 回答: "内容就是对 question 的答复，包括「都行」「你定」「再加一句要求」", 别的事: "和 question 问的无关" } } }, signal);
            const a = choiceOf(res?.answers?.is);
            return a.choice === "回答" && a.confidence >= WORK_MIN;
          },
          // 日志只记哪一类、第几件、把握、毫秒，不记说的字、文件名
          workGate: shelf && (async (said, { before = "", order = (w) => w } = {}, signal) => {
            if (process.env.QIAO_DESKTOP_DM === "0" || nextPrivate()) return null;
            const works = order(await shelf.fresh());
            if (!works.length || turnAsks() >= TURN_ASKS_MAX) return null;
            const windows = seer ? await seer.windows({ timeoutMs: DIRECT_WINDOWS_MS }).catch(() => null) : null;
            const front = frontText(windows, (w) => selfApp(w.bundleId));
            const q = workQuestion(said, works, { front, before });
            const res = q ? await heldDecider(q.state, q.questions, signal) : null;
            const v = workVerdict(res, works, { front, before, said });
            ctx.logger?.warn?.(`qiao-desktop: quick: work: ${v ? `${v.to}${v.at !== undefined ? ` ${v.at + 1}` : ""}/${works.length}${v.op ? ` ${v.op}` : ""}${v.why ? ` (${v.why})` : ""} ${v.confidence.toFixed(2)} ${Math.round(res.ms)} ms` : "no answer"}`);
            return v ? { verdict: v, works, front } : null;
          }),
          api: quick.api,
          token: quick.token,
          // 问题卡在输入框上自己填的字也是用户的话：里面写了路径的，lib/app-data.js 照样放行
          saidInBox: (sid, text) => noteGiven(sid, text),
          dsh: noteTurns(createAgentDsh(scope), () => windowMemory.noAgain()),
          // 语音转出来的字里读音像已知名字、字不一样的（lib/names.js，12-20「星晨」→「星辰」）：装了的应用的名字直接换（拿来开应用）；
          // 最近一次读界面上的列表行和按钮（多是人名、群名）不改原话，只给模型附一句「可能是」（lib/quick.js 发给模型时带上）。
          // 只包语音转字，打字的字不动；开发版日志只记字数和换没换。
          hearing: withNames(createHearing(), {
            names: () => (installed?.get() ?? []).flatMap((a) => a.names ?? []),
            screen: () => (nextPrivate() ? [] : screenNames()),
            log: process.env.QIAO_DEV_PLUGINS ? (m) => ctx.logger?.warn?.(`qiao-desktop: quick: ${m}`) : undefined,
          }),
          // 按住说话流式识别听出来的整次（lib/realtime.js holdText）：有就用它，不再识别（下面的 rt，没开就没有）
          heldWords: (id) => (rt ? rt.holdText(id) : null),
          // 当天的语音识别临时 key 用完了（开关点 lib/realtime.js DAY_CAP_POLICY）：剩下的毫秒，这段时间语音安静地不能用
          voiceCap: () => ({ ms: rt?.capped() ?? 0, say: rt?.capWords() ?? "" }),
          // 整句交给后台再识别一遍（lib/cloud-hear.js，用户 12-21：边说用本机、说完用后台的）：限时内回了字就用它，不然用本机的。
          // QIAO_QUICK_CLOUD_ASR=0 关掉；没登录（没有 KB_API_KEY）只用本机的。识别不落盘，无痕会话照样走。日志不记字。
          cloudHear: createCloudHearing({ log: (m) => ctx.logger?.warn?.(`qiao-desktop: quick: ${m}`) }),
          // 说到一半就猜应用、先打开（lib/quick.js guess）：用下面那个提前打开的（决策模型判断；不在 Mac、关了提前打开就不猜）。
          // 和边说边做是一条流程（用户 12-18），earlyOn 一个开关管两样
          guessOn: () => Boolean(preOpener),
          listen: listening,
          earlyOn: () => earlyEnabled(),
          // 不等停顿就开始（lib/listen.js readyQuestion，12-20）：这半句里第一步定了没有。开关 EARLY_READY_ON / QIAO_QUICK_EARLY_READY。
          // 日志只记结果、置信度、耗时和字数，不记用户的话。
          readyOn: () => earlyReadyEnabled(),
          // 电脑操作没开就在输入框上说，不交给模型（只在 Mac、Windows 上有 dsh-cua；别的系统不拦）
          cuaOn: () => cuaReady || (process.platform !== "darwin" && process.platform !== "win32"),
          // 每句话各步的时间只在开发版记（QIAO_DEV_PLUGINS 只有开发版会交给 dsh）
          timing: Boolean(process.env.QIAO_DEV_PLUGINS),
          stages,
          // 给了 windows：同一次还问这半句是不是宿主能直接做完的一件事（lib/direct.js askHalf），回 { go, direct }：direct 有就不提前开始。
          readyGate: async (text, { opened, windows, talk = false } = {}, signal) => {
            if (process.env.QIAO_DESKTOP_DM === "0") return null;
            // talk（连续听）：同一次还问是不是对助手说的，判不出是就不开始
            const ready = readyQuestion(text, opened, { talk });
            const base = talk ? withMine(ready, "heard") : ready;
            if (!base) return null;
            const halfQ = windows ? withReplayQuestion(base, replaysFor(text, windows), { half: true }) : base;
            const { res, hit: hostHit } = await askHalf(tunedDecider, halfQ, windows, signal, undefined, { last: windowMemory.recent() });
            const hit = hostHit ?? (replayHold(res, halfQ) ? REPLAY_ABILITY : null);
            if (!res) {
              ctx.logger?.warn?.(`qiao-desktop: quick: ready? no answer (${String(text).length} chars)`);
              return null;
            }
            const { go: clear, confidence } = readyAnswer(res);
            const go = clear && (!talk || mineAnswer(res));
            ctx.logger?.warn?.(`qiao-desktop: quick: ready? ${go ? "go" : "wait"} ${confidence.toFixed(3)}${windows ? `, host does it: ${hit ?? "no"}` : ""} ${Math.round(res.ms)} ms (${String(text).length} chars)`);
            return windows ? { go, direct: hit } : go;
          },
          // 正在做时插进来的话是补充、改口、问问这件事还是另一件事（lib/listen.js addOnQuestion，12-20；另一件、问问 12-21）：
          // 补充、问问的不打断，另一件事先停下正在做的、另起。latest：助手最近说的一句（「后天呢」这种省略的问法对着它判）。
          // 回 true 补充 / "ask" 问问 / false 改口、拿不准 / "other" 另一件。不记用户的话。
          addOnGate: async (doing, said, signal, latest = "") => {
            if (process.env.QIAO_DESKTOP_DM === "0") return null;
            const q = addOnQuestion(doing, said, latest);
            const res = await heldDecider(q.state, q.questions, signal);
            if (!res) return null;
            const { addOn, ask, other, chosen } = addOnAnswer(res);
            // 打的是选中那一项的置信度（判成另一件就是另一件的，不是「补充」的）
            ctx.logger?.warn?.(`qiao-desktop: quick: add on? ${addOn ? "yes" : ask ? "ask" : other ? "other" : "no"} ${chosen.toFixed(3)} ${Math.round(res.ms)} ms`);
            return addOn ? true : ask ? "ask" : other ? "other" : false;
          },
          // 宿主正在直接做上一句时又来的一句：上一句还照不照做（lib/listen.js stillQuestion）；true 让它做完。不记用户的话。
          stillGate: async (doing, said, signal) => {
            if (process.env.QIAO_DESKTOP_DM === "0") return null;
            const q = stillQuestion(doing, said);
            const res = await heldDecider(q.state, q.questions, signal);
            return res ? stillGoes(res) : null;
          },
          // 给新的一件让路暂停了的那件，是不是其实已经做完了（lib/listen.js pausedDoneQuestion）。没问到、拿不准回 false。不记用户的话。
          pausedDone: async (asks, did, signal) => {
            if (process.env.QIAO_DESKTOP_DM === "0") return false;
            const q = pausedDoneQuestion(asks, did);
            const res = await heldDecider(q.state, q.questions, signal);
            const { done, confidence } = pausedDoneAnswer(res);
            ctx.logger?.warn?.(`qiao-desktop: quick: paused one already done? ${done ? "yes" : "no"} ${confidence.toFixed(3)}`);
            return done;
          },
          // 这句是不是只做一件事、不用读回内容（lib/quick.js kindQuestion，12-20）：是的话宿主核对过做成了就先出结果。没问到不提前。不记用户的话。
          // 给了屏幕上的窗口（windows）：同一次还问这句是不是宿主能直接做完的一件事、对哪个窗口、怎么做（lib/direct.js wholeQuestion），回 { early, place }。
          // fast（B 路，lib/fast.js）：同一次还问这句是不是一个应用里照字面就能做完的界面操作、在哪个应用里（屏幕上开着窗口的、
          // 话里点到名字的已装应用），回 { fast: place | null }。
          kindGate: async (said, signal, { windows, fast } = {}) => {
            if (process.env.QIAO_DESKTOP_DM === "0") return null;
            // 2 分钟内宿主直接摆过窗口：多给「回来一点」「撤回」（lib/direct.js windowMemory）
            let q = windows ? wholeQuestion(said, windows, undefined, { last: windowMemory.recent() }) : kindQuestion(said);
            if (!q) return null;
            if (fast) {
              let named = [];
              try { named = candidatesIn(said, installed?.get?.() ?? []); } catch { named = []; }
              q = withReplayQuestion(withFastQuestions(q, { windows: fast.windows, named, prior: Boolean(fast.prior) }), replaysFor(said, fast.windows), { prior: fast.prior });
            }
            const res = await tunedDecider(q.state, q.questions, signal);
            if (!res) return null;
            const { early, choice, confidence } = kindAnswer(res);
            const asked = Object.keys(q.questions).length;
            const r = replayAnswer(res, q);
            const b = fast ? (r.place ? { fast: r.place, why: "" } : fastAnswer(res, q)) : null;
            const bNote = `${q.replays ? `, replay: ${r.place ? `${r.place.recipe.id} ${r.place.confidence.toFixed(3)}` : `no (${r.why})`}` : ""}` + (b ? `, fast: ${b.fast ? b.fast.confidence.toFixed(3) : `no (${b.why})`}` : "");
            if (!q.abilities?.length) {
              ctx.logger?.warn?.(`qiao-desktop: quick: kind ${choice || "?"} ${confidence.toFixed(3)}${bNote} ${Math.round(res.ms)} ms (${asked} q)`);
              return { early, choice, place: null, fast: b?.fast ?? null };
            }
            const { place, why } = directAnswer(res, q);
            ctx.logger?.warn?.(`qiao-desktop: quick: kind ${choice || "?"} ${confidence.toFixed(3)}, host does it: ${place ? `${place.ability} ${place.confidence.toFixed(3)} (${place.groups.length} target${place.groups.length > 1 ? "s" : ""})` : `no (${why})`}${bNote} ${Math.round(res.ms)} ms (${asked} q)`);
            return { early, choice, place, fast: b?.fast ?? null };
          },
          // 一句话要的几个判断一次问完（lib/sentence.js，定稿 12-21 §2）：上面 kindGate 那几题（哪类事、宿主能不能做、B 路），
          // 加上接不接着上一件（follow）、是不是撤回（drop）、对正在做的那件是补充、改口、问问还是另一件（addOn）——给了哪项问哪项。
          // 回 { kind, follow, drop, addOn }，回答里缺了的那项是 undefined（quick.js 单问那一题）；没回是 null。
          // QIAO_QUICK_MERGED=0 退回分开问。日志只记结果、置信度、耗时和问了几题，不记用户的话。
          // kind: false（有一件在做时 quick.js 把「要哪种结果」那次单问、同时发）：只问并进来的那几题，回答里没有 kind。
          sentenceGate: process.env.QIAO_QUICK_MERGED === "0" ? null : async (said, signal, { kind: withKind = true, windows, fast, follow, drop, addOn, target } = {}) => {
            if (process.env.QIAO_DESKTOP_DM === "0") return null;
            const text = String(said ?? "").trim();
            const base = withKind === false
              ? (text ? { state: { said: text.slice(0, 300) }, questions: {} } : null)
              : windows ? wholeQuestion(said, windows, undefined, { last: windowMemory.recent() }) : kindQuestion(said);
            if (!base) return null;
            let q = base;
            if (fast && withKind !== false) {
              let named = [];
              try { named = candidatesIn(said, installed?.get?.() ?? []); } catch { named = []; }
              q = withReplayQuestion(withFastQuestions(q, { windows: fast.windows, named, prior: Boolean(fast.prior) }), replaysFor(said, fast.windows), { prior: fast.prior });
            }
            q = withSentenceQuestions(q, said, { follow, drop: drop ? { ...drop } : drop, addOn });
            const aim = target ? targetFor(text, windows, target) : null;
            if (aim) q = withTargetQuestions(q, aim.q);
            const res = await tunedDecider(q.state, q.questions, signal);
            if (!res) {
              ctx.logger?.warn?.(`qiao-desktop: quick: sentence: no answer (${[...String(said)].length} chars)`);
              return null;
            }
            const { early, choice, confidence } = kindAnswer(res);
            const r = replayAnswer(res, q);
            const b = fast && withKind !== false ? (r.place ? { fast: r.place, why: "" } : fastAnswer(res, q)) : null;
            const d = q.abilities?.length ? directAnswer(res, q) : { place: null, why: "" };
            const more = sentenceAnswers(res, q.parts);
            const note = aim ? await aim.note(res) : "";
            const notes = [
              ...(withKind !== false ? [`kind ${choice || "?"} ${confidence.toFixed(3)}`] : []),
              ...(q.abilities?.length ? [`host does it: ${d.place ? `${d.place.ability} ${d.place.confidence.toFixed(3)}` : `no (${d.why})`}`] : []),
              ...(q.replays ? [`replay: ${r.place ? `${r.place.recipe.id} ${r.place.confidence.toFixed(3)}` : `no (${r.why})`}`] : []),
              ...(b ? [`fast: ${b.fast ? b.fast.confidence.toFixed(3) : `no (${b.why})`}`] : []),
              ...(q.parts.follow ? [`follow ${typeof more.follow?.p === "number" ? more.follow.p.toFixed(2) : "?"}`] : []),
              ...(q.parts.drop ? [`drop ${more.drop === undefined ? "?" : more.drop === "end" ? "stop listening" : more.drop === "end-do" ? "stop listening, and do it" : more.drop === "back" ? "this sentence only" : more.drop ? "yes" : "no"}`] : []),
              ...(q.parts.addOn ? [`add on ${more.addOn ?? "?"}`] : []),
              ...(aim ? [`app name: ${aim.how}`] : []),
            ];
            ctx.logger?.warn?.(`qiao-desktop: quick: sentence: ${notes.join(", ")} ${Math.round(res.ms)} ms (${Object.keys(q.questions).length} q)`);
            return { ...(withKind !== false ? { kind: { early, choice, place: d.place ?? null, fast: b?.fast ?? null } } : {}), ...more, ...(note ? { target: note } : {}) };
          },
          // 说到一半就开始了的那一轮：单问说的是哪个应用。开始时先问一次，整句到了（half：说到一半听到的；prior：先问的那次的 Promise）
          // 一字不差就用先问好的。回 { note（附给大模型的那句，没有是 ""）, q, res }；这句话问满了次数不再问
          targetGate: async (said, { half = "", before = [], prior = null } = {}, signal) => {
            const none = { note: "" };
            if (process.env.QIAO_DESKTOP_DM === "0" || process.platform !== "darwin" || !seer) return none;
            const aim = targetFor(said, await seer.windows({ timeoutMs: DIRECT_WINDOWS_MS }), { half, before });
            if (!aim) return none;
            const had = await Promise.resolve(prior).catch(() => null);
            const kept = targetKept(had, aim.q);
            if (!kept && turnAsks() >= TURN_ASKS_MAX) return none;
            const res = kept ? had.res : await heldDecider(aim.q.state, aim.q.questions, signal);
            const note = await aim.note(res);
            ctx.logger?.warn?.(`qiao-desktop: quick: app name: ${aim.how} ${kept ? "(asked while talking)" : `${Math.round(res?.ms ?? 0)} ms`}`);
            return { note, q: aim.q, res };
          },
          // 声音一停就先判断（lib/quick.js silence）：QIAO_QUICK_PREJUDGE=0 关掉
          prejudgeOn: () => process.env.QIAO_QUICK_PREJUDGE !== "0",
          fastOn,
          fastGate,
          pickModel: quickModel,
          // 开发日志（每句话走了哪条路、B 路用时、交给大模型的原因）：只在开发版，无痕会话不写
          trace: process.env.QIAO_DEV_PLUGINS ? (sid, line) => {
            if (incognitoOf(agentOf(sid)?.session ?? { id: sid })) return;
            ctx.logger?.warn?.(`qiao-desktop: ${line}`);
          } : null,
          // 宿主直接做（lib/direct.js 登记表）：屏幕上的窗口给决策模型当选项；做的时候走会话里的 /do 命令（下面注册的），会话里留记录。
          // 只在 Mac 上、有识字小程序时；QIAO_QUICK_DIRECT=0 关掉。
          direct: {
            // 列出来了就回数组（空的也算：表里不对窗口做的项照样问）；关着、列不出回 null。
            // 每个窗口带上应用的类别（装了的应用列表里 Info.plist 的 LSApplicationCategoryType），用户说「浏览器」这类时决策模型自己判断
            windows: async () => {
              if (process.env.QIAO_QUICK_DIRECT === "0" || process.platform !== "darwin" || !seer) return null;
              const list = await seer.windows({ timeoutMs: DIRECT_WINDOWS_MS });
              if (!Array.isArray(list)) return null;
              let apps = [];
              try {
                apps = installed?.get() ?? [];
              } catch {
                // 应用列表还没有：不带类别，照样问
              }
              return withCategories(list, apps);
            },
            // 这些窗口下表里还有能用的项吗（没有就不问、交给大模型也不等，复审 1）
            usable: (windows) => usableAbilities(windows).length > 0,
            arm: (sid, place, said) => directCommand.arm(sid, place, said),
            reason: (sid) => directCommand.reason(sid),
            progress: (sid) => directCommand.progress(sid),
            expired: (sid, text) => directCommand.expired(sid, text),
            // 还没动手就停下的新会话：收掉（归档，同 qiao-bot 收掉用不着的会话）
            // 固定会话（和换下来的旧的）不管谁来收都不归档
            discard: (sid) => (one?.mine(sid) ? undefined : registry.ref?.archiveSession(sid, { stopActivity: true })),
            note: (sid, line) => directNotes.add(sid, line),
            name: DIRECT_COMMAND,
          },
          // 和消息一到时一样先出指针、停一下再开（用户 12-18）。指针记在这句话自己的号（quick:<请求 id>）上：会话还没建，建好以后它的指针接过去。
          // already：说到一半已经开了的应用（整句再判断时选的还是它，不再出指针、不再停）。
          // picked(名字)：决策模型选中、要开了（开之前），边说边做告诉大模型「X 已经开好」
          preopen: async (text, opts = {}) => {
            if (!preOpener) return null;
            const hooks = quickOpeningHooks(`quick:${opts.key ?? ""}`, opts.already ?? null, opts.box ?? null);
            const before = hooks.before;
            hooks.before = async (app) => {
              // 选中、要开了就记下（不等开完）：这时会话那边收到这句话，不再在前台开一次（preOpenOnMessage）
              if (app?.id) quickOpened.set(app.id, Date.now());
              try { opts.picked?.(app?.name); } catch { /* 只是记一下 */ }
              await before?.(app);
            };
            const app = await preOpener(text, { ...opts, ...hooks });
            if (app) quickOpened.set(app, Date.now());
            return app;
          },
          // 这句话最后不开了（丢了、改口、成了插话）：说到一半出的「正在打开」收起来
          endOpen: (id) => pointer.closeOpening(`quick:${id}`),
          // 输入法语音说着话时在后台开的应用：这句话交出去了，调到前面（open -b 对开着的应用只是激活它）
          front: (id) => openBundle(id, warn, execFile, "调到前面"),
          // 说到一半就开始的这一轮要用的应用（消息到时认出的那个，preOpenOnMessage）：调到前面时放到最后
          inUse: (sid) => preApp.get(sid) ?? null,
          // 输入框上的提问用说的回答：「第一个」、说了选项的内容就是选它（lib/spoken-answer.js），不然当自己写的。
          // 允许 / 不允许也一样判断（同意 →「允许」，不同意 →「不允许」），同一次还问这句话里有没有别的内容：回 { label, more }
          pickAnswer: async (question, said, signal) => {
            if (process.env.QIAO_DESKTOP_DM === "0") return null;
            const deny = spokenDeny(question, said);
            if (deny) return deny;
            const q = spokenAnswerQuestion(question, said);
            if (!q) return null;
            const res = await answerDecider(q.state, q.questions, signal);
            const label = spokenAnswerPick(res, q.options);
            return q.questions.more ? { label, more: spokenAnswerMore(res) } : label;
          },
          // 一直听（长按开始、再按一次结束）时停顿下来的一段：交给助手、先攒着、不是对助手说的、停下（lib/talk-gate.js，用户 12-18）
          // context.windows（还没开始时）：同一次还问目前听到的整段（context.heard）是不是只要做登记表里的一件，回 { verdict, direct }。
          talkGate: async (said, context, signal) => {
            if (process.env.QIAO_DESKTOP_DM === "0") return context.doing ? "hold" : "go";
            const half = talkQuestion(said, { ...context });
            if (!half) return "hold";
            const base = context.talk ? withMine(half, "said") : half;
            const windows = context.windows;
            const asked = windows ? { state: { ...base.state, heard_so_far: String(context.heard ?? said).slice(0, 300) }, questions: base.questions } : base;
            const halfQ = windows ? withReplayQuestion(asked, replaysFor(context.heard ?? said, windows), { half: true }) : asked;
            const { res, hit: hostHit } = await askHalf(tunedDecider, halfQ, windows, signal, undefined, { last: windowMemory.recent() });
            const hit = hostHit ?? (replayHold(res, halfQ) ? REPLAY_ABILITY : null);
            const judged = talkVerdict(res, { running: Boolean(context.doing) });
            // 连续听：判得出是对助手说的才动手，不然攒着等整句
            const verdict = judged === "go" && context.talk && !mineAnswer(res) ? "hold" : judged;
            ctx.logger?.warn?.(`qiao-desktop: quick: talk ${verdict}${windows ? `, host does it: ${hit ?? "no"}` : ""}${res ? ` ${Math.round(res.ms)} ms` : " (no answer)"}, ${[...String(said)].length} chars`);
            return windows ? { verdict, direct: hit } : verdict;
          },
          // 句子里读 qiao 的字是不是在说 Qiao 自己（lib/own-name.js，用户 12-23）：回换好的句子；没有这样的字、没回都是原来的
          ownGate: async (text, signal) => {
            const q = process.env.QIAO_DESKTOP_DM === "0" ? null : ownQuestion(text);
            if (!q) return text;
            const res = await heldDecider(q.state, q.questions, signal);
            const got = ownNamed(text, res);
            ctx.logger?.warn?.(`qiao-desktop: quick: own name: ${got !== text ? "yes" : "no"}${res ? ` ${Math.round(res.ms)} ms` : " (no answer)"}, ${[...text].length} chars`);
            return got;
          },
          // 连续听的整句是不是对助手说的（lib/talk-gate.js awayQuestion，用户 12-22）。没回 null（照旧交）。结果由 quick.js 记，不记说的字。
          voiceOf: async (wav) => (voiceBox.on?.on() ? voiceBox.on.check(Buffer.from(wav, "base64").subarray(44), { final: true }) : null),
          awayGate: async (said, context, signal) => {
            if (process.env.QIAO_DESKTOP_DM === "0") return null;
            const q = awayQuestion(said, { ...context });
            const res = q ? await heldDecider(q.state, q.questions, signal) : null;
            return res ? { ...awayVerdict(res, { asking: Boolean(context.asking), wary: context.notMine?.length > 0 || context.unsure === true }), ms: res.ms } : null;
          },
          // 整句最后说了「算了」「先别做」：不做（lib/talk-gate.js dropQuestion）。没回、拿不准都照做。
          // doing：有一件在做（或后台还在做）时，那件事用户说过的话（lib/quick.js 传来）；before：没在做时刚说过的上一句；over：doing 是刚停下、刚做完的。
          // idle：手上没事（刚停下的、暂停着的也是）；paused：over 时输入框上还列着的更早暂停的那件；listed：doing 是只列着的暂停那件（拿掉它要够把握）。
          // 回 true（撤回、叫停）、"back"（只是这句不算，手上的照做）、"end"（不用听了）、"end-do"（不用听了，但这句照做）、"paused"（暂停的那件不要了）或 false。
          dropGate: async (said, signal, doing = "", before = "", over = false, { idle = !doing || over, paused = "", listed = false } = {}) => {
            if (process.env.QIAO_DESKTOP_DM === "0") return false;
            const q = dropQuestion(said, { doing, before, over, paused });
            if (!q) return false;
            const res = await heldDecider(q.state, q.questions, signal);
            const drop = dropVerdict(res, { idle, listed });
            if (drop || !res) ctx.logger?.warn?.(`qiao-desktop: quick: drop ${drop === "end" ? "stop listening" : drop === "end-do" ? "stop listening, and do it" : drop === "back" ? "this sentence only" : drop === "paused" ? "the paused one" : drop ? "yes" : "(no answer)"}${res ? ` ${Math.round(res.ms)} ms` : ""}, ${[...String(said)].length} chars`);
            return drop;
          },
          // 说的是不是要接着做刚才暂停的那几件里的一件（lib/resume-gate.js）：回第几件，不是、没回、拿不准回 null
          resumeGate: async (said, paused, after, signal) => {
            if (process.env.QIAO_DESKTOP_DM === "0") return null;
            const q = resumeQuestion(said, paused, { after });
            if (!q) return null;
            const res = await heldDecider(q.state, q.questions, signal);
            const n = resumeVerdict(res, paused.length);
            ctx.logger?.warn?.(`qiao-desktop: quick: go on with a paused one: ${n === null ? "no" : n + 1}/${paused.length}${res ? ` ${Math.round(res.ms)} ms` : " (no answer)"}`);
            return n;
          },
          // 插话打断重来：被打断的那一轮结束时指针不说「停下了」，接着下一轮（复审后续 5）
          onRestart: (sid, on) => stops.restart(sid, on),
          // 只剩收尾的话、宿主替它收了尾（N1）：那一轮照做完收
          onFinish: (sid, on) => stops.finish(sid, on),
          // 插进正在做的那件的话（N2）：那个会话正在做的一批在下一个会改东西的动作前停下（heard，lib/run.js interrupted）
          onNewWords: (sid) => heard.said(sid),
          onYield: (sid) => yields.said(sid),
          // 这个会话里有 desktop 调用在跑（N1 不替它收尾）
          toolBusy: (sid) => deskBusy.on(sid),
          // 这个会话正在跑的是有后果的一步（打字、发送这类，lib/listen.js weightyCall）：另一件要暂停它时等这一批做完（定稿 §5）
          weighty: (sid) => deskBusy.weighty(sid),
          // 这个会话正在操作的应用（结构信号：在跑的 desktop 调用写的 app 换成 bundle id、这一轮最后成功选到的应用、
          // 这一轮提前打开的应用）：不碰前台的那件对的窗口和它撞没撞（lib/quick.js alongOk）。回 [{ name, id }]，不知道回 []
          appsOf: (sid) => appsInUse({ running: deskBusy.apps(sid), last: desktopAppId.get(sid), pre: preApp.get(sid), apps: installed?.get?.() ?? [] }),
          // 撤回这一句、说一半不说了：那一轮的停下不给做法记失败
          onWithdraw: (sid, on) => stops.withdraw(sid, on),
          // 模型那一轮结束了、后台还在做的 desktop 连续操作（键是会话 id；后台盯着的「watch:…」不算）：
          // 说的短句判成撤回时停下它，和用户停下会话时同一条路（用户 12-21）
          hasBackground: (sid) => backgrounds.has(sid),
          stopBackground: (sid) => backgrounds.get(sid)?.stop("用户停下了"),
          backgroundTurn: (sid) => backgrounds.get(sid)?.turn,
          // 接着上一件还是新开（lib/follow.js）：决策模型用复盘那个 key（keyRef，本地测试阶段）；QIAO_DESKTOP_DM=0 只按词判断。
          judge: createFollowJudge({ decide: process.env.QIAO_DESKTOP_DM === "0" ? undefined : createDecider({ key: () => keyRef.get?.(), log: dmLog }), yesOf }),
          // 固定会话：每句都进它（关着是 null，照旧一件事一个会话）
          one,
          cwd: QUICK_DIR,
          mkdir: fsp.mkdir,
          // 内置「快捷输入」项目登记过没有、用户删了没有
          projectFile: join(process.env.DSH_HOME || join(homedir(), ".dsh"), "qiao-desktop", "quick-project.json"),
          readText: (file) => fsp.readFile(file, "utf8"),
          writeText: (file, text) => fsp.writeFile(file, text),
          log: (m) => ctx.logger?.warn?.(`qiao-desktop: ${m}`),
        });
        quickBox = box;
        // 连续听、按住说话的听法（lib/realtime.js）：用户在设置里填了百炼的 Key、打开实时语音时，流式识别直连百炼；声音从壳的流里来，
        // 拿不到 key（403、限流、断网）、连不上时：连续听页面退回原来的切句，按住说话照原来的办法听整段（经知识库的识别、
        // 本机有模型时本机的），都没有就安静地不能用（lib/quick.js HearOff），界面上不提示。
        // 每句说完交给 box.hand，说着的半句也交（说到一半先开应用、边说边做和本机听一样）。
        // 热词：装了的应用的名字、最近读界面看到的人名群名（和修名字同一份）。
        // 日志只在开发版、最近的快捷输入会话不是无痕时记，不记说的话、名字和 key。
        let rt = null;
        let feed = null;
        if (realtimeOn()) {
          const devLog = process.env.QIAO_DEV_PLUGINS ? (m) => ctx.logger?.warn?.(`qiao-desktop: quick: ${m}`) : undefined;
          // 壳在按下说话键时读的屏幕上的字（只在内存里，听完就丢）
          const screenWords = createScreenWords({ private: nextPrivate, onFresh: () => rt?.names(), log: (m) => { try { if (devLog) devLog(m); } catch { /* 记不了就算了 */ } } });
          // 录过声音的：连续听只听他的（lib/voice-owner.js）。没录过什么都不做
          voiceBox.on = createVoiceOwner({ log: (m) => { try { if (devLog && !nextPrivate()) devLog(m); } catch { /* 记不了就算了 */ } } });
          rt = createRealtime({
            voice: voiceBox.on,
            hand: (req) => box.hand(req),
            tell: (id, phase, extra) => box.tell(id, phase, extra),
            // 开始说时输入框上正问着的提问（说的是回答就按回答交），和本机识别一样按名字修、带「可能是」
            askNow: () => box.openAsk(),
            named: (text) => box.ownName(box.nameHeard(text)),
            // 声音停了多久：停够了、字定了就先判断这句（lib/quick.js silence，只判断不动手）
            silence: (id, ms, text, how) => box.silence(id, ms, text, how),
            // 停顿了一下的这句说完没有：没说完的和下一句接成一句再交（lib/realtime.js CONTINUE_MS）
            unfinished: async (text) => {
              if (process.env.QIAO_DESKTOP_DM === "0") return false;
              const q = finishedQuestion(text);
              return q ? unfinishedVerdict(await heldDecider(q.state, q.questions)) : false;
            },
            screen: screenWords,
            words: () => [...(installed?.get() ?? []).flatMap((a) => a.names ?? []), ...chatWords(), ...screenWords.take(), ...(nextPrivate() ? [] : screenNames(Date.now(), undefined, { controls: true }))],
            log: devLog,
            stage: (id, info) => stages.asr(id, info),
            quiet: () => {
              const sid = box.lastSession();
              return sid ? incognitoOf(agentOf(sid)?.session ?? { id: sid }) : false;
            },
          });
          onChatNames(() => rt?.names());
          feed = createAudioFeed({ api: quick.api, token: quick.token, onFrame: (f) => rt.frame(f), log: devLog });
        }
        return () => {
          if (quickBox === box) quickBox = null;
          feed?.stop();
          onChatNames(null);
          rt?.dispose();
          voiceBox.on?.dispose();
          box.stop();
        };
      }, "qiao-desktop: quick box");
    });
    placeRef.place = installQuickSessions(ctx, { dir: QUICK_DIR, dirs: () => quickDirsNow(), incognito: (sid) => incognitoOf({ id: sid }), dev: Boolean(process.env.QIAO_DEV_PLUGINS), one });
  }
  // 用户明说「打开 xxx」：这一轮上下文里提一句，直接在 xxx 的界面里操作，不先找连接器、命令行（用户 12-17）。
  const states = givenStates ?? new WeakMap(); // 每个 Agent 的 desktop 状态：工具和下面的上下文共用
  // 后台在做的 task（会话 id → { live, stop }）：用户停下这个会话时一起停；插件卸下（开发版热更新）时也停，不留没人管的。
  const backgrounds = new Map();
  // 会话 id → { app }：这个会话最近一步 desktop 在哪个应用里做（Bot 顶栏的「正在操作」）。
  const operating = new Map();
  // 每个会话里用户开过几次口（后台盯着连着叫醒几次没人理就不盯了，notifyFor）。
  const userTurns = new Map();
  // 被监听的提醒叫醒（source.monitor）、用户还没开口的会话（这一轮不能操作电脑，见 tools/pre-execute）。
  // 会话 id → 叫醒的时间（这一轮新开的子代理才跟着拦，monitorDenial）。
  const monitorTurns = new Map();
  // 只提醒的监听的 job（助理的监听、持续监听）：它们结束时由 dsh 的 job 结束通知叫醒，那条通知不带 monitor 标记，
  // 按 job id 认出来，叫醒的这一轮同样只提醒（12-20 第四轮复审）。job id → true，最多记 MONITOR_JOBS_MAX 个。
  const monitorJobs = new Set();
  // 正在跑一轮的会话：job 结束通知开了新一轮才算监听的提醒；插进别的一轮里的（会话正忙）不算，不拦那一轮。
  const inTurn = new Set();
  const roundNow = new Map(); // 会话 id → 正在跑的是第几轮（dsh 的 turn；后台的连续操作记下是哪一轮开的）
  // 固定会话里前面那句开的后台、和后来的几句怎么一起做
  const share = createDeskShare({ states, backgrounds, lock: deskLock, shared: (sid) => one?.mine(sid) === true, turnOf: (sid) => (inTurn.has(sid) ? roundNow.get(sid) : undefined) });
  // 这一轮是不是用户开的（askedFor、turnFor 只在用户开的那一轮给）。
  const openers = createTurnOpeners();
  ctx.on("agent/inbox/claimed", ({ agent, message } = {}) => {
    const sid = agent?.session?.id;
    const kind = message?.source?.kind ?? "user";
    const starts = sid !== undefined && !inTurn.has(sid);
    if (sid !== undefined) inTurn.add(sid);
    if (starts) stops.turnStarts(sid); // 新的一轮：上一轮留下的撤回标记不带过来
    // 新的一轮、下一步准备之前：快捷输入的思考档位换回最低；是快路没做完交出来的那句就按记下的次数调高（lib/gears.js）
    if (starts) gears.turnStart(sid, { fromHandoff: fastHanded.has(sid) });
    openers.claimed(sid, turnKind(message, (m) => ownUserMessage(sid, m)), starts, message?.id);
    if (sid !== undefined && kind === "qiao-desktop" && message?.source?.monitor === true && !monitorTurns.has(sid)) monitorTurns.set(sid, Date.now());
    if (sid !== undefined && kind === "tool-jobs") {
      const job = monitorJobOf(message, monitorJobs);
      if (job !== null) {
        monitorJobs.delete(job);
        if (starts && !monitorTurns.has(sid)) monitorTurns.set(sid, Date.now());
      }
    }
    if (sid === undefined || kind !== "user") return;
    // 宿主直接做过的（一句或连着几句，2 分钟内）、没做成的：追加进这一轮的上下文（qiao-desktop:direct），这一轮结束（turn/end）才清
    directNotes.claim(sid);
    monitorTurns.delete(sid);
    userTurns.set(sid, (userTurns.get(sid) ?? 0) + 1);
    if (userTurns.size > 256) userTurns.delete(userTurns.keys().next().value);
  });
  // dsh 的 createUserMessage（叫醒大模型的那条消息，notifyFor 用）：从 Qiao 起的 dsh 运行时里取，取不到就叫不醒（后台盯每次变了改成结束 job 报）。
  const userMessage = { fn: null, get() { return this.fn; } };
  void Promise.resolve().then(() => dshImport("@deepseek-ai/dsh-llm")).then((m) => { if (typeof m?.createUserMessage === "function") userMessage.fn = m.createUserMessage; }, () => {});
  ctx.effect?.(() => () => { for (const b of backgrounds.values()) { try { b.stop("插件重新加载"); } catch { /* 卸下 */ } } backgrounds.clear(); }, "desktop background tasks");
  // 做法包（设计稿 §8）：用户的话里提到有现成做法的应用，这一轮上下文里放上做法。
  const recipes = new Map(); // 会话 id → 这一轮的做法
  const steps = stepBoard(); // 每一步宿主核对过没有、是不是电脑操作轮（lib/steps.js，Auto 读）
  /** 这条消息用得上的做法（按用户的话找）；同一条话算两次（inbox 事件、user/message）结果一样。 */
  // 会话 id → 上一次 desktop 时浏览器里的网站（主机名）：用户提到浏览器时，只带这个网站的和不分网站的做法。
  const sessionSite = new Map();
  const setRecipes = (sessionId, text) => {
    const hit = process.platform === "darwin" ? forModel(recipesFor(text, allRecipes(), "macos", sessionSite.get(sessionId) ?? null)) : [];
    if (hit.length) recipes.set(sessionId, hit);
    else recipes.delete(sessionId);
  };
  // 本地记忆（设计稿 §8.6）：做成过的事复盘成做法，存在这个工作区；和内置做法一起送，本地的排前面。
  const desktopHome = join(process.env.DSH_HOME || join(homedir(), ".dsh"), "qiao-desktop");
  // 截一块没有录屏权限：每次启动最多问一次（系统弹窗、把 Qiao 加进列表；列表里已经有了系统不弹）；这件 task 照旧整窗截。
  // 12-21：原来记在 capture-asked 文件里一辈子只问一次，换了签名、授权对不上以后再也不问。
  let captureAsked = false;
  const askCaptureOnce = () => {
    if (captureAsked || !seer) return;
    captureAsked = true;
    seer.askCapture().then((r) => {
      ctx.logger?.info?.(`qiao-desktop: ask capture → ${r ? (r.granted ? "granted" : "asked") : "failed"}`);
    }).catch(() => {});
  };
  const store = createMemoryStore({ file: join(desktopHome, "memory.json"), fs: fsp });
  // 认不出是不是无痕（kb 插件没加载、出错）就当无痕：本地记忆、存程序都不做。
  const incognitoOf = (session) => {
    try {
      const check = globalThis[Symbol.for("qiao.kb.scope")]?.incognito;
      return typeof check === "function" ? check(session) !== false : true;
    } catch { return true; }
  };
  // 做成过的程序（lib/programs.js）。
  const programs = createProgramStore({ dir: join(desktopHome, "programs"), fs: fsp, log: (m) => ctx.logger?.info?.(`qiao-desktop: ${m}`) });
  void programs.load();
  // 做成过的实时程序（lib/live-programs.js）：和回合类的并列放在 programs/live 下。
  const livePrograms = createLiveStore({ dir: join(desktopHome, "programs", "live"), fs: fsp, log: (m) => ctx.logger?.info?.(`qiao-desktop: ${m}`) });
  void livePrograms.load();
  // 解法包（lib/solvers.js）：<desktopHome>/solvers 下一个解法一个目录，随安装包带的装到这里，以后云端也下发到这里。
  const solvers = createSolverStore({ dir: join(desktopHome, "solvers"), fs: fsp, log: (m) => ctx.logger?.info?.(`qiao-desktop: ${m}`) });
  const solversRead = solvers.load();
  // 随安装包带的解法（packs/solvers）：没装过的、版本更高的装进去再读一遍。开发版照旧用 install.mjs 手动装，不动它。
  if (!isDevBuild()) {
    void solversRead.then(() => installBundled({ from: fileURLToPath(new URL("./packs/solvers", import.meta.url)), dir: join(desktopHome, "solvers"), fs: fsp, log: (m) => ctx.logger?.warn?.(`qiao-desktop: ${m}`) }))
      .then((done) => (done.length ? solvers.load() : null)).catch(() => {});
  }
  void store.load();
  // 画画工具按网站记住的（lib/icons.js）：只存「要找的东西 → 图标字或名字」。
  const iconStore = createIconStore({ file: join(desktopHome, "icons.json"), fs: fsp });
  void iconStore.load();
  // 看屏（视觉层，设计稿 knowledge-base 2026-12-18-qiao-cua-vision-design.md）：识字小程序（仓库 cmd/qiao-see，Mac、Windows
  // 同一份）读截图里的字，补控件树看不见的地方。只读 dsh-cua 截好的图，不自己截屏。QIAO_DESKTOP_SEE=0 关掉。
  // 推理用运行时自带的运行库（语音识别带的那份）；模型在 $DSH_HOME/qiao-desktop/models（QIAO_SEE_MODELS 可换）。
  const ort = seeRuntime();
  const seer = givenSeer ?? ((process.platform === "darwin" || process.platform === "win32") && process.env.QIAO_DESKTOP_SEE !== "0" && ort
    ? createSeer({
      source: fileURLToPath(new URL("../../../../cmd/qiao-see", import.meta.url)),
      bin: process.env.QIAO_SEE_BIN || null,
      binDir: join(desktopHome, "bin"),
      // 推理线程：核多的机器用 4 个（12-18 ROG 比 2 个快约 20%），少的用 2 个（别把用户的电脑占满）。
      args: ["-ort", ort, "-models", process.env.QIAO_SEE_MODELS || join(desktopHome, "models"), "-threads", String(Math.min(4, Math.max(2, Math.floor(availableParallelism() / 4))))],
      fs: fsp,
      decode: decodeRGB,
      log: (m) => ctx.logger?.warn?.(`qiao-desktop: ${m}`),
    })
    : null);
  seer?.warm();
  // 做法包（§8.5）：插件自带一份（scripts/desktop/recipe-packs 生成），云端下发的按 id 盖在上面（cloudPacks，version 比自带的大才用）；
  // 都没有或都坏了，退回 lib/recipes.js 里内置的保底做法。
  const packs = [];
  const log = (message) => ctx.logger?.info?.(`qiao-desktop: ${message}`);
  void readPack(fsp, BUNDLED_PACK, log).then((pack) => { if (pack) packs.push(pack); });
  const shared = () => mergeRecipes({ packs, cloud: cloudPacks.recipes(), builtin: BUILTIN_RECIPES });
  const allRecipes = () => mergeRecipes({ local: store.all().map((m) => asRecipe(m, PLATFORM)), packs, cloud: cloudPacks.recipes(), builtin: BUILTIN_RECIPES });
  recipesRef.all = allRecipes;
  const keyRef = { get: async () => undefined };
  // 复盘用用户的小任务模型问一次（dsh-qiao-local lib/roles.js）
  const reviewAsk = async (system, user, signal) => {
    const route = await ownModels()?.small?.();
    return route && quickLlm ? createPlanner({ llm: quickLlm, route }).text(system, user, signal, { maxTokens: 3000, timeoutMs: 30_000, isolated: true }) : null;
  };
  const learner = createLearner({
    store,
    review: process.env.QIAO_DESKTOP_DM === "0" || process.env.QIAO_DESKTOP_MEMORY === "0" ? null : createReviewer({ ask: reviewAsk }),
    builtinFor: (app) => recipesForApp(app, shared(), PLATFORM),
    // 认不出是不是无痕（kb 插件没加载、出错）就当无痕：不复盘、不存。
    incognito: incognitoOf,
    // 上一轮用上了本地做法、用户接着说的一句是不是在纠正（lib/corrected.js）：决策模型判断，QIAO_DESKTOP_DM=0 不判断。
    corrected: process.env.QIAO_DESKTOP_DM === "0" || process.env.QIAO_DESKTOP_MEMORY === "0" ? null : createCorrectionJudge({ decide: createDecider({ key: () => keyRef.get?.(), log: dmLog }), yesOf }),
    log,
  });
  Object.assign(learnerRef, { played: learner.played, quick: learner.quick });
  // 安全类的拦截（lib/gate.js）：在网页里跑脚本、开发者工具、下载正在操作的网站的源码、替用户点权限框。
  // desktop 自己的内层调用（callId 记在宿主内，lib/driver.js isOwnCall）不管：desktop 里面自己有同样的检查。
  // 查工具要用注入了 tools 的 scope（外层 ctx.tools 没注入，会抛错）。
  let toolsScope = null;
  // 按会话 id 找 Agent；这个 Agent 能不能用 desktop（找不到、问出错都当不能）。
  const agentOf = (sid) => {
    let agents;
    try { agents = toolsScope?.get?.("agents") ?? ctx.get?.("agents"); } catch { agents = undefined; }
    return agents?.get?.(sid);
  };
  const hasDesktop = (agent) => {
    try { return agent !== undefined && toolsScope !== null && toolsScope.tools.get(TOOL_NAME, agent) !== undefined; } catch { return false; }
  };
  const siteHosts = new Map(); // 会话 id → 这一轮读到的网页主机名
  const permitOpen = new Map(); // 会话 id → 工具结果里看到开着的浏览器权限确认框（lib/permit.js）
  const saveBoxes = new Set(); // 会话 id：工具结果里看到开着「没保存的内容怎么办」的框（lib/save-box.js）
  const asked = new Map(); // 会话 id → 用户这一轮的话
  // 会话 id → 用户在这个会话里说的上一句（{ text, at, now: 这一句的时间 }）：「对对对」这种接着上一句说的，关窗口核对时两句合起来看
  const saidBefore = new Map();
  // 同一轮里先后说的几句（lib/said-chain.js）：关窗口的核对看
  const saidChain = createSaidChain({ gapMs: SAID_BEFORE_MS });
  const userSaid = new Map(); // 会话 id → 用户自己最近说的原话（问题卡上的回答接在它后面）
  const turns = new Map(); // 会话 id → 用户说了第几条话（每条算一轮）
  // 会话 id → 这一轮是哪一句话（决策模型的 turn，decide.js withTurn）：快捷输入交来的用它那句的号（idParts 的 own，和 lib/quick.js 判断那句时用的一样），别的按会话和第几轮
  // 不是快捷输入交来的：每次启动一个随机前缀，重启后「会话-第几轮」不和上次的撞号（复审 12-21）
  const turnIds = new Map();
  const turnPrefix = randomUUID().replace(/-/g, "").slice(0, 8);
  const turnKey = (sid, rpcId, n) => (typeof rpcId === "string" ? idParts(rpcId).own : "") || `${turnPrefix}-${sid}-${n}`;
  const markTurn = (sid, rpcId) => turnIds.set(sid, turnKey(sid, rpcId, turns.get(sid) ?? 0));
  // 这条用户消息开的是哪一句（还没记进 turns 时：下一轮）
  const nextTurn = (sid, rpcId) => turnKey(sid, rpcId, (turns.get(sid) ?? 0) + 1);
  // 先用 desktop（lib/gate.js gateDesktopFirst）：这一轮用过 desktop 的会话、已经退回过一次 cua_run_code 的会话。
  const desktopFirst = process.env.QIAO_DESKTOP_FIRST !== "0";
  const desktopUsed = new Set();
  // 会话 id → 这个会话用 bash 正常跑完的命令（最近 40 条，最多 SHELL_RAN_SESSIONS 个会话）：task 的 policy 只认这里面的（lib/policy.js）。
  const shellRan = new Map();
  // 「上一轮在 X 里做过事」那句（复审 53bd89b6 阻断 1）：一轮开始时（用户的话排进这一轮）算好，这一轮里不再变——
  // 每一步都重算、做到一半变了，dsh 会把整段运行环境重发一遍。desktopApp：desktop 最后成功选到的应用（调用之后记）。
  const desktopApp = new Map(); // 会话 id → 应用名
  const soundOpened = new Map(); // 会话 id → 按读音打开的那个聊天还开着时，下一轮带的一句（lib/search-miss.js soundOpenNote）
  const desktopAppId = new Map(); // 会话 id → { name, id（bundle id） }：desktop 最后成功选到的应用（快捷输入比应用用）
  const inApp = new Map(); // 会话 id → 这一轮的那句
  const quickTurn = new Set(); // 这一轮从快捷输入框来的会话（QUICK_NOTE）
  const nudged = new Set();
  // 消息一到先打开应用（lib/preopen.js）：12-18 起由决策模型判断要不要开、开哪个，原来按「打开 xxx」开头认的规则去掉了
  // （对照实验里它误开过「打开钉钉的网页版」，句子不从「打开」开始的又全漏掉）。装了哪些应用在后台列，半小时内不重列。
  // QIAO_DESKTOP_PREOPEN=0 不提前开；QIAO_DESKTOP_PREOPEN_DM=0 或 QIAO_DESKTOP_DM=0 不问决策模型，也就不提前开。
  // 装了哪些应用照样列（desktop 按系统里显示的名字找应用要用）。
  const preopenOn = process.platform === "darwin" && process.env.QIAO_DESKTOP_PREOPEN !== "0" && process.env.QIAO_DESKTOP_PREOPEN_DM !== "0" && process.env.QIAO_DESKTOP_DM !== "0";
  const decideRef = { ask: undefined }; // 决策模型在下面的 inject 里建（key 要从那里的凭据取）
  // 记 warn：只有 warn 进 qiao.log，测试时要看得到开没开、开的哪个、置信度多少、为什么没开（12-18）。不记用户的话。
  const warn = (message) => ctx.logger?.warn?.(`qiao-desktop: ${message}`);
  // 装了哪些应用（Mac 上都列：desktop 按系统里显示的名字找应用也用它，12-18「无边记」）。
  const installed = process.platform === "darwin" ? createAppIndex({ list: () => listApps(run), aliases: APP_ALIASES, log: warn }) : null;
  if (installed) void installed.refresh();
  // Bot 顶栏「正在做的自动化」（watch-center activity）：后台在做的 task（backgrounds 里键就是会话 id 的；「watch:…」那些是监听，
  // 监听中心自己有）和这一轮正在操作的应用（operating，desktop 每做一步记一次，这一轮结束清掉）。
  const doing = (sessionIds) => {
    const ids = new Set(sessionIds);
    const background = [];
    for (const [key, entry] of backgrounds) {
      if (!ids.has(key)) continue;
      const goal = String(entry?.live?.goal ?? "").slice(0, 160);
      background.push({ goal, app: operating.get(key)?.app ?? "" });
    }
    const now = [];
    for (const sid of ids) {
      const app = operating.get(sid)?.app;
      if (app && inTurn.has(sid)) now.push({ app });
    }
    return { background, operating: now };
  };
  const watchCenter = createWatchCenter({ file: join(desktopHome, "watch-events.json"), doing });
  // 退出时等监听记录写完：不等的话，下次启动会把正常停下的监听当成「中断」。
  ctx.effect(() => () => watchCenter.close(), "desktop watch center");
  ctx.inject(["connection", "webServer"], scope => {
    if (scope.connection?.allowsRemoteAuthorities !== false || !["127.0.0.1", "::1"].includes(scope.webServer?.host)) return;
    scope.effect(() => scope.connection.fetch.register(watchRoute(watchCenter)), "desktop watch controls");
  });
  // 提前打开和「这句话说到的应用」问决策模型的是同一问：套一层缓存，先问的那个问了，后一个直接用它的答案。
  const askOnce = decideOnce((...args) => decideRef.ask?.(...args) ?? null);
  const preOpener = installed && preopenOn
    ? createPreOpener({ decide: askOnce, apps: installed, log: warn, open: (id, note, how) => void openBundle(id, warn, run, note, how?.background === true) })
    : null;
  // 每个会话的第几条消息：提前打开的答案回来时还得是这一条（用户没又发一条、这一轮没结束），desktop 也还没动手，才开（12-18 审查）。
  const preSeq = new Map();
  const preApp = new Map(); // 会话 id → 这条消息提前打开的应用（bundle id）：模型没写 app 时 desktop 用它
  // 这句话说到的应用（lib/preopen.js mentionedApp，和提前打开同一问）：会话 id → 这一轮的 { text, mention, app, wins, line, frozen, ready }。
  // mention：没写 app 时兜底的第 ② 步用；app：说到的应用装没装、开没开、前台是哪个那一行；wins：屏幕上从前到后前几个窗口那一行
  // （lib/preopen.js windowsContextLine，只在这个会话能用 desktop 时带）。line：运行时上下文里真正写的（两行拼起来），
  // 在这一轮第一次拼运行时上下文时定下（frozen），这一轮里不再变：中途变了 dsh 会整段重发运行环境。
  // 窗口标题可能是私事：只进这一轮发给模型的上下文，不写日志（无痕会话也一样）。
  const appTurn = new Map();
  // 这一轮已经拼过运行时上下文的会话：这时才到的消息（插话、user/message 比第一次拼晚）不再改这一轮的那一行。
  const assembled = new Set();
  const APPS_WAIT_MS = 400; // 第一次拼上下文时最多等那一行这么久（决策模型约 0.2 秒、列运行的应用约 0.05 秒，两样同时做）
  const WINDOWS_WAIT_MS = 350; // 列屏幕上的窗口最多等这么久（小程序起着时几毫秒），拿不到就不写那一行
  // own：这句话是不是用户自己的（按来源认的；不是的不问决策模型说到哪个应用，同提前打开）。
  const startAppTurn = (sid, text, own, turn = turnIds.get(sid) ?? "") => {
    if (sid === undefined || !installed || assembled.has(sid) || appTurn.get(sid)?.text === text) return;
    const entry = { text, app: "", wins: "", line: "", frozen: false };
    entry.said = withTurn(turn, () => saidAbout(text, { decide: askOnce, apps: installed, own }));
    entry.mention = entry.said.then((m) => (m.app ? m : null));
    const app = entry.mention.then(async (m) => {
      if (!m) return;
      const opening = Boolean(preOpener) && !isBotSession(sid) && m.confidence >= PREOPEN_MIN;
      const line = appStatusLine(m, await runningApps(), { opening });
      if (!entry.frozen) entry.app = line;
    }).catch(() => {});
    // 屏幕上的窗口（12-20 用户说「帮我玩这个……」没说应用）：Bot 的会话不给（群里别人的话也会进来），只在 Mac 上；
    // 这个会话用不了 desktop 就不问（不为普通聊天拉起识字小程序）。
    const wins = seer && process.platform === "darwin" && !isBotSession(sid) && hasDesktop(agentOf(sid))
      ? Promise.resolve().then(() => seer.windows({ timeoutMs: WINDOWS_WAIT_MS })).then((list) => {
        if (!entry.frozen) entry.wins = windowsContextLine(list);
      }).catch(() => {})
      : null;
    entry.ready = Promise.all([app, wins]);
    appTurn.set(sid, entry);
  };
  // 快捷输入说到一半时已经打开的应用（bundle id → 什么时候）：整句到了 Agent 再判断一次时，不用指针再「正在打开」停一下
  const quickOpened = new Map();
  // 提前打开时指针先出来（12-18 用户：应用开了以后一直不动，像卡住了）：在用户正看着的窗口里写「正在打开 X」，停一下再开；
  // 开好了指针跟到 X 的窗口里「在看」，等 desktop 接手（lib/pointer.js opening）。壳没给指针（正式版、Windows）就直接开。
  const openingHooks = (sid, still, seq) => pointer.on
    ? {
      before: async (app) => {
        const win = await frontWindow();
        if (!win || !still()) return;
        // 指针真出来了才停一下：别的会话正在用电脑、desktop 已经接手时不出，也不白等（12-18 审查）。
        if (pointer.opening(sid, win, `正在打开${app.name}`, seq)) await new Promise((r) => setTimeout(r, OPEN_PAUSE_MS));
      },
      after: async (app, opened) => {
        // 只收这条消息自己的指针（被新的一条取代时，别把新那条刚出来的收掉）。
        if (!opened) return pointer.closeOpening(sid, seq);
        const win = await frontWindow(app.id, 6000);
        if (win && still()) pointer.opening(sid, win, "", seq);
      },
    }
    : {};
  // 快捷输入提前打开的指针（号是 quick:<请求 id>，lib/quick.js）：和上面一样先「正在打开 X」、停一下再开，开好了跟到 X 的窗口里；
  // 「正在打开」先出在输入框上方（box），输入框不在屏幕上才在最前面的窗口里。
  // already：这句话说到一半已经开了的（整句再判断选的还是它）：不再出、不再停。会话建好以后它的提前打开把指针接过去（yields）。
  const quickOpeningHooks = (key, already, box) => pointer.on
    ? {
      before: async (app) => {
        if (app.id === already) return;
        const win = aboveBox(box) ?? await frontWindow();
        if (!win) return;
        if (pointer.opening(key, win, `正在打开${app.name}`, undefined, { yields: true })) await new Promise((r) => setTimeout(r, OPEN_PAUSE_MS));
      },
      after: async (app, opened) => {
        if (app.id === already) return;
        if (!opened) return pointer.closeOpening(key);
        const win = await frontWindow(app.id, 6000);
        if (win) pointer.opening(key, win, "", undefined, { yields: true });
      },
    }
    : {};
  // 只用 desktop：模型自己发的 cua_run_code / cua 都退回（desktop 自己的调用记在宿主内，照常放行）。
  // 12-21 起默认就是这样（预览一直带 QIAO_DESKTOP_MODEL_CUA=off 在测，测试包要一致）；QIAO_DESKTOP_MODEL_CUA=on 放开。
  const modelCuaOff = process.env.QIAO_DESKTOP_MODEL_CUA !== "on";
  // 操作电脑时不翻宿主自己的代码（lib/source-gate.js）：会话的工作区按 dsh 的 workingDirectory，没有时用会话头的 cwd（同 dsh-qiao-guard）。
  let cwdOf = (session) => session?.header?.cwd;
  ctx.inject(["workingDirectory"], (scope) => {
    const service = scope.workingDirectory;
    cwdOf = (session) => {
      try {
        return service.get(session) ?? session?.header?.cwd;
      } catch {
        return session?.header?.cwd;
      }
    };
  });
  // 快捷输入的会话只给模型操作电脑用得上的工具（lib/quick-tools.js，用户 12-21：反应要快）：95 个 → 35 个左右，
  // 工具说明从约 10 万字减到一半，空闲后缓存过期重发的也少一半。会话 agent 自己 scope 上的 restrict({ allow })，同 dsh-qiao-guard 的聊天模式；
  // 建好时和每轮开始时看一次，白名单算出来变了才换（restrict 自己会发 tools/change）。QIAO_QUICK_TOOLS=all 不收。
  const quickTools = new WeakMap(); // agent → { key, dispose }
  let quickDirs = null;
  const quickDirsNow = () => {
    if (quickDirs) return quickDirs;
    let real = null;
    try { real = realpathSync(QUICK_DIR); } catch { return [QUICK_DIR]; } // 还没建过：先按原样比，建好以后再解析链接
    return (quickDirs = [...new Set([QUICK_DIR, real])]);
  };
  const scopeQuickTools = (tools, agent) => {
    if (typeof agent?.ctx?.tools?.restrict !== "function") return;
    const current = quickTools.get(agent);
    let allow = null;
    if (process.env.QIAO_QUICK_TOOLS !== "all" && isQuickDir(cwdOf(agent.session), quickDirsNow())) {
      try { allow = quickAllow(restrictableNames(tools, agent), directTools()); } catch { allow = null; }
    }
    const key = allow ? allow.join(",") : "";
    if ((current?.key ?? "") === key) return;
    current?.dispose();
    quickTools.delete(agent);
    if (!allow) return;
    try {
      quickTools.set(agent, { key, dispose: agent.ctx.tools.restrict({ allow }) });
      if (process.env.QIAO_DEV_PLUGINS) ctx.logger?.warn?.(`qiao-desktop: quick: ${agent.session?.id}: ${allow.length} tools for the model`);
    } catch (error) {
      ctx.logger?.warn?.(`qiao-desktop: quick: tool list not narrowed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  ctx.inject(["tools"], (scope) => {
    scope.on("agent/created", ({ agent }) => scopeQuickTools(scope.tools, agent));
    scope.on("agent/inbox/claimed", ({ agent }) => scopeQuickTools(scope.tools, agent));
  });
  const sourceGate = createSourceGate({
    pluginDir: dirname(fileURLToPath(import.meta.url)), execPath: process.execPath, home: homedir(),
    fs: { exists: (p) => fsp.stat(p).then(() => true, () => false), list: (d) => fsp.readdir(d) },
  });
  // 快捷输入的会话不翻别的应用自己存的文件（lib/app-data.js）：用户说的话里写了路径的放行。
  // givenPaths：会话 id → 说到过这几个目录里的路径的那几句（固定会话里后面接着说「再打开看看」时还算），只在内存里。
  const appDataGate = createAppDataGate({ own: [process.env.DSH_HOME || join(homedir(), ".dsh"), QUICK_DIR] });
  const givenPaths = new Map();
  const noteGiven = (sid, text) => {
    if (/library/i.test(text)) givenPaths.set(sid, [...(givenPaths.get(sid) ?? []), String(text)].slice(-10));
  };
  ctx.on("tools/pre-execute", async (exec, next) => {
    if (exec?.parent === undefined && !isOwnCall(exec)) steps.call(exec?.agent?.session?.id);
    // 监听叫醒的那一轮只提醒：由宿主拦下模型发起的操作电脑的工具，不靠提示词里那句「不操作」。
    const monitored = monitorDenial(exec, monitorTurns, agentOf);
    if (monitored) return monitored;
    pointer.link(exec?.agent?.id, exec?.agent?.session?.id);
    let reason = null;
    let code = "qiao-desktop/safety";
    // 用户还在说（快捷输入边说边做）：看、找、点开照做，别的挂着等说完（lib/listen.js）。desktop 自己的内层调用、程序里的调用不管。
    const sid = exec?.agent?.session?.id;
    if (sid !== undefined && (listening.on(sid) || listening.late(sid)) && exec?.parent === undefined && !isOwnCall(exec)) {
      let args;
      try { args = typeof exec?.arguments === "string" ? JSON.parse(exec.arguments) : exec?.arguments; } catch { args = undefined; }
      // 按编号点的：这个编号在模型上次看到的界面里叫什么（像发送、提交的也等说完）
      const nameOf = (ref) => {
        try {
          const state = exec?.agent ? stateIn(states, exec.agent) : null;
          const row = state?.current ? resolveTarget(state.current, { ref }, "click", state.seen).row : null;
          return row ? row.name || row.description || row.help || (typeof row.value === "string" ? row.value : null) || null : null;
        } catch { return null; }
      };
      const held = await gateListening(listening, { sessionId: sid, name: exec?.name, args, nameOf, signal: exec?.signal, judgeHeld, log: (m) => ctx.logger?.warn?.(`qiao-desktop: ${m}`) });
      if (held) return held;
    }
    try {
      const name = String(exec?.name ?? "");
      const mine = isOwnCall(exec);
      const id = exec?.agent?.session?.id;
      const args = typeof exec?.arguments === "string" ? JSON.parse(exec.arguments) : exec?.arguments;
      if (name === TOOL_NAME && id !== undefined) {
        desktopUsed.add(id);
      }
      // 后台 task 在做（index.js background）：模型自己的 cua 调用会和它抢同一个运行环境、同一个窗口（12-19 复审）。
      const busy = !mine && (name === "cua_run_code" || name === "cua") && exec?.agent ? states.get(exec.agent)?.background ?? share.behind(id) : null;
      if (busy) {
        reason = `后台还在做（${busy.id}：${busy.goal}）：等它做完（会通知你），要停用 job_kill ${busy.id}`;
        code = "qiao-desktop/background-busy";
      } else if (!mine && modelCuaOff && (name === "cua_run_code" || name === "cua") && hasDesktop(exec?.agent)) {
        // 只在这个 Agent 有 desktop 时退回：没有 desktop 的（工具被收掉、别的预设）照旧用 cua，不然它什么都做不了。
        reason = CUA_OFF_REASON;
        code = "qiao-desktop/cua-off";
      } else if (!mine && name === "cua") {
        reason = gateRawCua(args, { asked: asked.get(id), permit: permitOpen.get(id) ?? null, saveBox: saveBoxes.has(id) || saveBoxOpen(exec?.agent && states.get(exec.agent)) });
      } else if (!mine && name === "cua_run_code") {
        reason = gateCuaCode(args);
        const open = permitOpen.get(id);
        if (!reason && open && actsOnScreen(args?.code) && !permitAsked(open, asked.get(id))) reason = permitReason(open);
        if (!reason && actsOnScreen(args?.code) && (saveBoxes.has(id) || saveBoxOpen(exec?.agent && states.get(exec.agent)))) reason = SAVE_BOX_REASON;
        // 这一轮还没用过 desktop：动界面的程序退回一次，先交给 desktop（只退一次）。
        if (!reason && desktopFirst && id !== undefined && !desktopUsed.has(id) && !nudged.has(id)) {
          reason = gateDesktopFirst(args?.code);
          if (reason) { nudged.add(id); code = "qiao-desktop/desktop-first"; }
        }
      } else if (/^(bash|shell|exec|run_command)$/i.test(name)) {
        reason = gateShell(args, siteHosts.get(id));
        if (!reason && !mine && exec?.agent && id !== undefined)
          reason = stalledShell(states.get(exec.agent)?.selection, turns.get(id), args);
      }
      // 用 cua、cua_run_code 在聊天里按回车、点发送：和 desktop 过同一道关（lib/send-raw.js）
      if (!reason && !mine && exec?.agent && (name === "cua" || name === "cua_run_code")) {
        if (!states.has(exec.agent)) states.set(exec.agent, createAgentState());
        reason = await rawSend(states.get(exec.agent), { name, args, asked: asked.get(id) ?? "", decide: decideRef.ask ?? null, signal: exec.signal, inside: exec.parent !== undefined,
          call: (method, params, signal) => createDriver(toolsScope, exec).call(method, params, signal), sleep: (ms) => new Promise((ok) => { setTimeout(ok, ms); }), log: (m) => ctx.logger?.info?.(`qiao-desktop: ${m}`) });
        if (reason === IN_CHAT && !canDrive(toolsScope, exec)) reason = NO_OTHER_WAY;
        if (reason) code = "qiao-desktop/send-held";
      }
      if (!reason && !mine && exec?.agent && id !== undefined)
        reason = recoveryGate(states.get(exec.agent)?.recovery, turns.get(id), name, args);
      // 这一轮在操作电脑：不翻宿主的安装目录、运行时和源码（lib/source-gate.js，按路径结构判断；工作区里的不拦）。
      if (!reason && !mine && id !== undefined && desktopUsed.has(id)) {
        reason = await sourceGate(name, args, { workspace: cwdOf(exec?.agent?.session) });
        if (reason) code = "qiao-desktop/host-source";
      }
      if (!reason && !mine && id !== undefined && isQuickDir(cwdOf(exec?.agent?.session), quickDirsNow())) {
        reason = appDataGate(name, args, { workspace: cwdOf(exec?.agent?.session), given: givenPaths.get(id) });
        if (reason) code = "qiao-desktop/app-data";
        else if ((reason = quickSkillGate(name, args))) code = "qiao-desktop/hidden-browser";
      }
    } catch { reason = null; }
    if (reason) {
      // 只记是哪条规则（code）：理由里可能带着用户的话、网址、命令（gateShell、权限框等）。
      ctx.logger?.warn?.(`qiao-desktop: gate: refused ${exec?.name} (${code})`);
      return { kind: "deny", reason, info: { code } };
    }
    return next();
  });
  ctx.on("tools/execute", watchStrike);
  // 往工作台写（记账、待办）算有后果的一步：快捷输入要暂停这件时等它写完，不然账记上了、记录里却是没做成，接着做会再记一笔
  ctx.on("tools/execute", async (exec, next) => {
    if (!directTools().includes(exec?.name)) return next();
    const done = deskBusy.run(exec?.agent?.session?.id, { weighty: true });
    try { return await next(); } finally { done(); }
  });
  // 模型自己用 cua、cua_run_code 动界面的也排同一个队（授权问完、真要跑了才排）；desktop 里面自己的调用已经占着，只读的不排。
  ctx.on("tools/execute", async (exec, next) => {
    if ((exec?.name !== "cua" && exec?.name !== "cua_run_code") || isOwnCall(exec)) return next();
    let args = null;
    try { args = typeof exec.arguments === "string" ? JSON.parse(exec.arguments) : exec.arguments; } catch { /* 读不出参数的当成动界面的 */ }
    if (readOnlyCall(exec.name, args)) return next();
    const unlock = await share.enter({ agent: exec.agent, call: exec, sid: exec.agent?.session?.id, args: null, signal: exec.signal });
    try { return await next(); } finally { unlock(); }
  });
  // 读界面的结果里有没有开着的权限确认框：有就记下，下一个动界面的 cua_run_code 先过 permitOpen；读到一棵没有框的树就清掉。
  ctx.on("tools/post-execute", async (exec, result, next) => {
    const decision = await next();
    try {
      // 这一步的核对结论：只有 desktop 宿主核对过的算，别的工具、出错、被拦下的都不算（lib/steps.js）
      const mine = exec?.name === TOOL_NAME;
      if (exec?.parent === undefined && !isOwnCall(exec)) steps.result(exec?.agent?.session?.id, { desktop: mine, verified: mine && decision?.kind !== "block" && verifiedResult(result) });
      // 模型自己用 cua、cua_run_code 动过（或读过、换了驱动那边的快照）：desktop 记着的读得慢的树不再沿用（run.js carriedRead）。
      if ((exec?.name === "cua_run_code" || exec?.name === "cua") && exec.agent) {
        const st = states.get(exec.agent);
        if (st) st.carry = null;
        if (st && exec.name === "cua" && !isOwnCall(exec) && result?.isError !== true) noteRawRead(st, result?.value);
      }
      if (exec?.name === "cua_run_code" || exec?.name === "cua" || exec?.name === TOOL_NAME) {
        const id = exec.agent?.session?.id;
        const text = JSON.stringify(result ?? "");
        const kind = permitInText(text);
        // cua_run_code 读到的网页也算「正在操作的网站」：之后不下载它的脚本、样式（12-17 JS Paint 下了 tool-options.js）。
        const hosts = exec?.name === "cua_run_code" || exec?.name === "cua" ? hostsIn(text) : new Set();
        if (hosts.size) siteHosts.set(id, new Set([...(siteHosts.get(id) ?? []), ...hosts]));
        if (kind) permitOpen.set(id, kind);
        else if (/AXWindow|#0 Window|窗口：/.test(text)) permitOpen.delete(id);
        // desktop 自己读到的看它的状态（saveBoxOpen），这里只记 cua、cua_run_code 看到的；之后哪个工具读到没有这种框的界面就清掉。
        if (exec?.name !== TOOL_NAME && saveBoxInText(text)) saveBoxes.add(id);
        else if (/AXWindow|#\d+ Window|窗口：/.test(text)) saveBoxes.delete(id);
      }
      // 只记前台正常跑完（退出码 0、没超时）的：崩了的、转去后台的不算试过（12-18 复审）。太长的（heredoc 写文件）不记：policy 只跑一段程序。
      const v = result?.value;
      if (/^(bash|shell)$/i.test(String(exec?.name ?? "")) && !isOwnCall(exec) && result?.isError !== true
        && v?.exitCode === 0 && !v?.timedOut && v?.kind !== "promoted" && v?.kind !== "background") {
        const sid = exec.agent?.session?.id;
        let a;
        try { a = typeof exec?.arguments === "string" ? JSON.parse(exec.arguments) : exec?.arguments; } catch { a = null; }
        const cmd = typeof a?.command === "string" ? a.command.trim() : "";
        if (sid !== undefined && cmd && cmd.length <= SHELL_RAN_MAX_CHARS) {
          const list = [...(shellRan.get(sid) ?? []), cmd].slice(-40);
          shellRan.delete(sid);
          shellRan.set(sid, list);
          // 会话多了按最久没跑过的清（Bot 会话多的用户内存别一直涨）。
          while (shellRan.size > SHELL_RAN_SESSIONS) shellRan.delete(shellRan.keys().next().value);
        }
      }
      // desktop 这次选到了应用（没出错）：记下它，下一轮开始时说「上一轮在 X 里」
      if (exec?.name === TOOL_NAME && exec.agent && result?.isError !== true) {
        const name = states.get(exec.agent)?.appInfo?.name;
        const sid = exec.agent?.session?.id;
        if (sid !== undefined && typeof name === "string" && name.trim()) desktopApp.set(sid, name.trim());
        // 快捷输入要比「这件和另一件碰不碰同一个应用」：连 bundle id 一起记（lib/quick.js appsOf）
        const bundle = states.get(exec.agent)?.appInfo?.bundleId;
        if (sid !== undefined) {
          const note = soundStillOpen(states.get(exec.agent));
          soundOpened.delete(sid);
          if (note) soundOpened.set(sid, note);
          while (soundOpened.size > 256) soundOpened.delete(soundOpened.keys().next().value);
        }
        if (sid !== undefined && typeof name === "string" && name.trim()) {
          desktopAppId.set(sid, { name: name.trim(), id: typeof bundle === "string" ? bundle : "" });
          while (desktopAppId.size > 256) desktopAppId.delete(desktopAppId.keys().next().value);
        }
      }
    } catch { /* 只是记一下 */ }
    return decision;
  });
  // 指针和气泡（lib/pointer.js，壳画）：dsh-cua 每个输入发出前的位置，转过去就走，不等。
  ctx.on("cua/operation-prepare", (event) => {
    try { pointer.prepare(event); } catch { /* 指针只是给人看的 */ }
  });
  ctx.on("session/event", (session, event) => {
    // 快捷输入正在做的这件里调的工具：要同意的执行命令出在输入框上时，拿它的命令给人看（lib/quick.js noteCall，只记这一件的）
    if (event?.type === "tool/call" || event?.type === "tool/ptc-dispatch-start") quickBox?.noteCall?.(session?.id, event);
    // desktop 调用发出了、结果还没回（deskBusy）：快捷输入不替这一轮收尾（lib/quick.js toolBusy，12-21 复审）
    deskBusy.event(session?.id, event);
  });
  // 一轮之外没写进会话的宿主子调用（lib/turn-log.js）：一样交给快捷输入记下，授权卡照样拿得到参数
  ctx.effect(() => onHostDispatch((session, data) => {
    try { quickBox?.noteCall?.(session?.id, { type: "tool/ptc-dispatch-start", data }); } catch { /* 只是记一下 */ }
  }), "desktop host dispatches");
  ctx.on("session/event", (session, event) => {
    stages.event(session?.id, event);
    // 核对结论（lib/steps.js）：一步结束时定下这一步算不算核对过；一轮开始、结束，用户发了新话时更新。
    if (event?.type === "step/end") steps.stepEnd(session?.id);
    else if (event?.type === "turn/end") { steps.turnEnd(session?.id); openers.turnEnd(session?.id); gears.turnEnd(session?.id); }
    else if (event?.type === "turn/start") {
      if (session?.id !== undefined) {
        roundNow.set(session.id, event.data?.turn);
        share.apart(agentOf(session.id));
      }
      steps.turnStart(session?.id);
      openers.turnStart(session?.id);
      // 上一轮最后选到的应用不算这一轮在用的（快捷输入比应用，复审 2）
      if (session?.id !== undefined) { desktopAppId.delete(session.id); soundOpened.delete(session.id); }
    }
    else if (userSpliced(event)) steps.said(session?.id);
    let userStop = false;
    if (event?.type === "step/start") pointer.think(session?.id);
    else if (event?.type === "turn/end") {
      monitorTurns.delete(session?.id);
      inTurn.delete(session?.id);
      operating.delete(session?.id);
      directNotes.end(session?.id); // 这一轮带过的直通说明到此为止（插话那几次 claim 不清）
      // 指针上只说怎么结束的（用户 12-18：结果已经在快捷输入框、Qiao 里，指针上不再放模型回复）。
      // 插话打断重来的那一轮：马上接着下一轮，指针留着（不闪「停下了」）。
      // 做法记失败只算用户自己停下的（插话重来、撤回、说一半不说了的那一轮不算）。
      // 宿主替它收了尾的（只剩收尾的话、又来了新的一句）：照做完收，后台的不停。
      const how = stops.turnEnd(session?.id, event?.data?.reason);
      const end = how.finished ? pointerEnd({ kind: "completed" }) : pointerEnd(event?.data?.reason);
      // 用户停下了这个会话：后台在做的 task 一起停（这是替用户按键盘鼠标的活，12-19 复审）。
      // 后台盯着的（watch background，键「watch:…」）不在这里停：它只看画面，用户停的是别的事（12-19）。
      if (end.icon === "stopped" && session?.id !== undefined) {
        // 固定会话里几件事共用一个会话：只停这一轮自己开的，前面那句开的接着做（说「停」、再按停止另有一条路停它）
        const bg = backgrounds.get(session.id);
        if (bg && stopsWithTurn(bg, event.data?.turn, one?.mine(session.id) === true)) bg.stop("用户停下了");
      }
      if (!how.restart) pointer.done(session?.id, end.text, end.icon);
      userStop = how.userStop;
      if (session?.id !== undefined) {
        preSeq.set(session.id, (preSeq.get(session.id) ?? 0) + 1); // 这一轮的提前打开晚到了就不开
        preApp.delete(session.id);
        appTurn.delete(session.id);
        assembled.delete(session.id);
      }
    }
    // 用户的新一句：判断它是不是在纠正上一轮（learn.js）也算这一句里的调用
    const learnTurn = event?.type === "user/message" && session?.id !== undefined ? nextTurn(session.id, event.data?.source?.rpcId) : "";
    withTurn(learnTurn, () => learner.onEvent(session, event, event?.type === "turn/end" ? { stopped: userStop } : {}));
    // 边说边做：模型这一步真拿到了我们发的哪句（lib/listen.js：挂着的操作说完时按它判断照做还是退回）
    if (event?.type === "turn/end" && session?.id !== undefined) listening.settled(session.id);
    if (session?.id !== undefined && (listening.on(session.id) || listening.late(session.id))) {
      const said = userTextOf(event);
      if (said !== null) listening.saw(session.id, said);
    }
    // 用户的话最先出现在排进下一轮的 inbox 事件里，比 user/message 早：这时就算好做法，第一次请求的上下文里就有。
    // 等到 user/message 再算，dsh 已经发出第一份运行环境，第一步之后再整段重发一遍（12-18 用户看到做到一半插进来一段）。
    const early = withoutTargetNote(splicedUserText(event));
    if (early !== null && session?.id !== undefined) {
      setRecipes(session.id, early);
      // 新的一轮：上一轮用过 desktop 才说在哪个应用里（desktopUsed 这时还是上一轮的）
      // 固定会话隔了很久再说的，不带
      const app = desktopUsed.has(session.id) && one?.stale(session) !== true ? desktopApp.get(session.id) : undefined;
      const opened = one?.stale(session) !== true ? soundOpened.get(session.id) : undefined;
      if (app || opened) inApp.set(session.id, [app ? inAppNote(app) : "", opened ?? ""].filter(Boolean).join("\n"));
      else inApp.delete(session.id);
      // 这一轮是不是从快捷输入框来的（在 Qiao 里接着打字的不是）
      if (splicedFromBox(event, (rid) => quickBox?.fromBox?.(rid) === true)) quickTurn.add(session.id);
      else quickTurn.delete(session.id);
      // 这句话说到的应用：这时就开始问，第一次拼上下文时多半已经有了（user/message 到时同一句不再问）
      const said = listenText(early);
      const earlyOwn = (event.data?.inserted ?? []).filter((i) => i?.source?.kind === "user").every((i) => turnKind(i, (m) => ownUserMessage(session.id, m)) === "user");
      const earlyRpc = (event.data?.inserted ?? []).find((i) => i?.source?.kind === "user")?.source?.rpcId;
      if (!said || said.kind === "early") startAppTurn(session.id, said?.heard ?? early, earlyOwn, nextTurn(session.id, earlyRpc));
      steps.quick(session.id, quickTurn.has(session.id));
    }
    // 问题卡上的回答：不一定是用户答的（IM、共享群的同事、看共享会话的人都能答），不当成用户的话，接在用户原话后面
    // 注明是卡上选的、问的是什么，判断时决策模型自己看。也算一轮。
    const card = questionReplyText(event);
    if (card !== null && session?.id !== undefined) {
      const base = userSaid.get(session.id);
      if (card && base) {
        const q = questionReplyAsked(event);
        asked.set(session.id, `${base}\n（问题卡上选了：${card.slice(0, 120)}${q ? `，问题是：${q.slice(0, 120)}` : ""}）`);
      }
      turns.set(session.id, (turns.get(session.id) ?? 0) + 1);
      markTurn(session.id, "");
      return;
    }
    const raw = withoutTargetNote(userTextOf(event));
    if (raw === null || session?.id === undefined) return;
    // 只有认定是用户自己的消息（收进来时按来源认的，openers.claimed 记下编号）才算用户的话：写 asked、turns，提前打开应用。
    const own = ownUserWords(openers, session.id, event.data, (m) => ownUserMessage(session.id, m));
    // 边说边做插进来的「还在说」「说完了」：同一轮里，这一轮记的东西不重来、不再提前打开（快捷输入那边开过了），只换成新听到的话。
    // 第一句去掉后面加的说明，只留用户的话。
    const spoken = listenText(raw);
    if (own) noteGiven(session.id, raw);
    if (spoken && spoken.kind !== "early") {
      if (spoken.heard) {
        if (own) { asked.set(session.id, spoken.heard.slice(0, 300)); userSaid.set(session.id, spoken.heard.slice(0, 300)); saidChain.revise(session.id, spoken.heard); }
        setRecipes(session.id, spoken.heard);
      }
      return;
    }
    const text = spoken?.heard ?? raw;
    permitOpen.delete(session.id);
    desktopUsed.delete(session.id);
    nudged.delete(session.id);
    if (own) {
      const was = userSaid.get(session.id);
      const at = Date.now();
      const last = saidBefore.get(session.id)?.now ?? 0;
      saidBefore.set(session.id, { text: was && at - last <= SAID_BEFORE_MS ? was : "", now: at });
      saidChain.note(session.id, text, openers.seq(session.id), at);
      asked.set(session.id, text.slice(0, 300)); // 按意思找时给决策模型参考（同名的「第二个订单的退款」）
      userSaid.set(session.id, text.slice(0, 300));
      turns.set(session.id, (turns.get(session.id) ?? 0) + 1); // 第几轮：这一轮模型看过截图，之后的结果都附截图（lib/run.js shotTurn）
      markTurn(session.id, event.data?.source?.rpcId);
      // B 路没做完、交给大模型的就是这一句（快捷输入紧接着交的原话）：B 路那段按轮记的核对算到这一轮（复审 M2）
      const handed = fastHanded.get(session.id);
      if (handed) {
        fastHanded.delete(session.id);
        if (carryTurn(states.get(handed.agent), handed.turn, turns.get(session.id))) ctx.logger?.warn?.("qiao-desktop: quick: fast: the save check carries over to the model's turn");
      }
    }
    siteHosts.delete(session.id);
    // 消息要在某个装了的应用里做事：一到就把它打开（open 会把它调到最前面：用户要用它，早点出来正是要的），和大模型想第一步
    // 同时进行（12-18：Auto 下第一步要 5–7 秒，应用迟迟不出来；没在运行的应用冷启动的 2–5 秒也藏进这段时间里）。
    // 不等：决策模型约 0.2 秒、最多 1.5 秒，拿不准、没 key、出错都不开，desktop 照旧去开。
    // 只在 Agent 会话里：Bot 的群里同事也能说话，不能因为别人一句话就在这台电脑上开应用。
    const seq = (preSeq.get(session.id) ?? 0) + 1;
    preSeq.set(session.id, seq);
    preApp.delete(session.id);
    startAppTurn(session.id, text, own);
    if (own && preOpener && !isBotSession(session.id)) {
      const sid = session.id;
      const still = () => preSeq.get(sid) === seq && !desktopUsed.has(sid);
      // 快捷输入说到一半开过的不再开；输入法正往输入框里写字（边说边做早到的那句）一个都不在这里开（快捷输入那边在后台开）
      void withTurn(turnIds.get(sid) ?? "", () => preOpenOnMessage(preOpener, text, { still, hooks: openingHooks(sid, still, seq), own, keyboard: listening.keyboard(sid), openedAt: (id) => quickOpened.get(id) }))
        .then((id) => { if (id && preSeq.get(sid) === seq) preApp.set(sid, id); });
    }
    setRecipes(session.id, text);
  });
  // 边说边做：这一轮要结束了、用户还在说（模型先回了一句「要发什么？」这种）：等说完，说完那句插进来，这一轮接着做。
  ctx.on("agent/turn-stopping", async ({ agent, signal } = {}) => {
    const sid = agent?.session?.id;
    if (sid === undefined || signal?.aborted || !listening.on(sid)) return;
    ctx.logger?.warn?.("qiao-desktop: listen: the turn waits for the user to finish talking");
    await listening.wait(sid, signal);
  });
  ctx.inject(["systemPrompt"], (scope) => {
    // 模型拿到的是单步 cua（没有 cua_run_code）时，电脑操作那一节换成 desktop 的说明；否则只在开头加一段。
    const rawFor = (agent) => {
      try {
        return agent !== undefined && toolsScope !== null && toolsScope.tools.get("cua", agent) !== undefined && toolsScope.tools.get("cua_run_code", agent) === undefined;
      } catch {
        return false;
      }
    };
    scope.on("system-prompt/assemble", async (_assembly, context, next) => {
      // 这句话说到的应用那一行（qiao-desktop:apps）：这一轮第一次拼时等它一下（最多 APPS_WAIT_MS），定下来，这一轮里不再变。
      // 运行时上下文在这之前已经取过一遍，等到的这一行补进这次拼好的里；之后几步 dsh 再取，取到的是同一行。
      const sid = context?.agent?.session?.id;
      const turn = sid !== undefined ? appTurn.get(sid) : undefined;
      if (turn && !turn.frozen) {
        await Promise.race([turn.ready, new Promise((r) => setTimeout(r, APPS_WAIT_MS))]);
        turn.frozen = true;
        turn.line = turnContextLine(turn, hasDesktop(context?.agent));
      }
      if (sid !== undefined) assembled.add(sid);
      const out = leadComputerUse(await next(), { raw: rawFor(context?.agent), only: modelCuaOff });
      return turn?.line ? withContextText(out, APPS_CONTEXT, turn.line) : out;
    });
    // 正在操作的应用（12-18 用户：打开了飞书里的报销表，接着问「最新的报销是什么时候」，模型改去找飞书的命令行）：
    // 上一轮 desktop 在哪个应用里做过事，这一轮带一句，补充、追问接着在它的界面里做。一轮开始时算好，这一轮里不变。
    scope.systemPrompt.context({
      name: "qiao-desktop:quick",
      order: 234,
      interpolate: false,
      text: (context) => {
        const sid = context.agent?.session?.id;
        return quickTurn.has(sid) ? (one !== null && sid === one.current() ? `${QUICK_NOTE}\n${ONE_NOTE}` : QUICK_NOTE) : "";
      },
    });
    // 这句话说到的应用装没装、开没开、前台是哪个（研究数据 12-20：模型常用 bash 去查，每次约 6 秒）：只给模型看，界面上不显示。
    scope.systemPrompt.context({
      name: APPS_CONTEXT,
      order: 234.5,
      interpolate: false,
      text: (context) => {
        const turn = appTurn.get(context.agent?.session?.id);
        return turn?.frozen ? turn.line : "";
      },
    });
    scope.systemPrompt.context({
      name: "qiao-desktop:in-app",
      order: 235,
      interpolate: false,
      text: (context) => inApp.get(context.agent?.session?.id) ?? "",
    });
    // 快捷输入里宿主直接做了的、没做成的（会话里那条 /do 记录模型看不到）：用户这句交给大模型时设好（agent/inbox/claimed）
    scope.systemPrompt.context({
      name: "qiao-desktop:direct",
      order: 235.2,
      interpolate: false,
      text: (context) => directNotes.text(context.agent?.session?.id),
    });
    scope.systemPrompt.context({
      name: "qiao-desktop:solvers",
      order: 235.5,
      interpolate: false,
      text: ({ agent }) => {
        if (!agent || !toolsScope) return "";
        try {
          if (!toolsScope.tools.get(TOOL_NAME, agent) || !toolsScope.tools.get("bash", agent)) return "";
          return solverCatalog(solvers.all());
        } catch { return ""; }
      },
    });
    scope.systemPrompt.context({
      name: "qiao-desktop:recipes",
      order: 236,
      interpolate: false,
      text: (context) => {
        const hit = recipes.get(context.agent?.session?.id) ?? [];
        // 上下文里送过的做法记下来，第一次操作这个应用时 desktop 就不再附。
        if (hit.length && context.agent) for (const r of hit) stateIn(states, context.agent).recipesShown.add(r.id);
        if (hit.length) learner.delivered(context.agent?.session?.id, hit.map((r) => r.id));
        return recipeNote(hit);
      },
    });
  });
  // agents：dsh-cua 在 cua_run_code 跑完后经调用方的上下文读 agents（不声明会报 "cannot get property agents without inject"）。
  ctx.inject(["tools", "agents"], (scope) => {
    toolsScope = scope;
    // 决策模型（lib/decide.js）：用户在设置里填了百炼 Key 并打开才有；QIAO_DESKTOP_DM=0 关掉。
    const key = () => devKey();
    keyRef.get = key;
    const decide = process.env.QIAO_DESKTOP_DM === "0" ? undefined : createDecider({ key, log: warn });
    // 消息一到先打开应用用自己的一份（同一个 key）：它常是第一个问的，没取到 key 时别连带把 find / 核对那份也关掉。
    decideRef.ask = decide && createDecider({ key, log: warn });
    // task 的快模型（lib/plan.js）：QIAO_DESKTOP_PLANNER 指定，否则 Agent 现在用的快模型，否则网关的轻量模型。
    const planFor = (exec) => {
      let llm;
      try { llm = scope.get?.("llm"); } catch { llm = undefined; }
      if (typeof llm?.prepareCall !== "function") return null;
      let current;
      try { current = exec?.agent?.model?.current?.(); } catch { current = undefined; }
      // 快捷输入的会话：用的就是设置里选的（或「快捷操控」）模型，快模型也用它（名字不像快模型的也用，用户自己选的）
      const quickOwn = isQuickDir(cwdOf(exec?.agent?.session), quickDirsNow());
      const route = pickPlanner({ env: process.env.QIAO_DESKTOP_PLANNER, current, small: smallModel(), preferCurrent: quickOwn });
      return route ? createPlanner({ llm, route, sessionId: exec?.agent?.session?.id, log: warn, seen: (r) => stages.planned(topSessionOf(exec, agentOf), r) }) : null;
    };
    fastPlanRef.ready = (agent) => Boolean(planFor({ agent }));
    const tool = createDesktopTool({
      log: warn,
      onShotDenied: askCaptureOnce, // 整窗截图报没有录屏权限时也请系统弹窗（原来只有截一块时才问）
      layouts: layoutPriors(join(desktopHome,"layout-priors.json")),
      priors: solverPriors(join(desktopHome, "solver-priors.json")),
      watchCenter, planFor, strategyStore: createStrategyStore(join(desktopHome, "selection-rules.json")),
      // 有后台盯着时屏幕不熄（用户 12-19）。
      awake: createAwake(process.env.QIAO_DEV_PLUGINS ? { log: (m) => ctx.logger?.warn?.(`qiao-desktop: ${m}`) } : {}),
      ranFor: (exec) => shellRan.get(exec?.agent?.session?.id) ?? [],
      // 后台 job（dsh-jobs）：做完由 dsh 通知大模型（空闲时叫醒它）；这个组合里没有 job 就照常在前台做。
      programs,
      livePrograms,
      solvers,
      // 宿主让快模型当场写的实时程序（lib/live-draft.js）放这里，做完就删。
      liveDraftDir: join(desktopHome, "live-drafts"),
      // 认图块的程序逐步核对点击结果（预览一直开着，测试包同样开；QIAO_DESKTOP_ACCURACY=0 关掉）。不写日志。
      accuracyFirst: process.env.QIAO_DESKTOP_ACCURACY !== "0",
      // 每轮各段耗时只在开发时写（用户 12-19：生产上不要）：QIAO_DEV_PLUGINS 只有开发版会交给 dsh（internal/app/devplugins.go）。
      ...(process.env.QIAO_DEV_PLUGINS ? {
        timingLog: (m) => ctx.logger?.warn?.(`qiao-desktop: ${m}`),
        // 交给程序的每一步的局面（只在开发版）：<desktopHome>/debug/boards.jsonl，一行一步，超过 20 MB 换新文件。
        boardLog: boardLogger(join(desktopHome, "debug")),
        // task 每一轮（快模型写了什么、结果、各段耗时）：debug/rounds.jsonl。不记打的字（只记几个字），无痕会话不记。
        roundLog: boardLogger(join(desktopHome, "debug"), "rounds"),
        // 每次借用户的真鼠标（原因、应用、耗时，不记字和截图）：debug/mouse-YYYY-MM-DD.jsonl，无痕会话不记。
        // 统计：vendor/dsh/node scripts/desktop/mouse-usage.mjs
        mouseLog: dayWriter(join(desktopHome, "debug")),
        // 交给程序的每一步的画面（整窗截图或截的那一块）：debug/frames/，文件名记进 boards.jsonl。无痕会话不存（上面 createDesktopTool 里判断）。
        frameLog: frameLogger(join(desktopHome, "debug"), async (ref) => {
          let attachments;
          try { attachments = scope.get?.("attachments"); } catch { attachments = undefined; }
          const path = attachments?.imageHostPath?.(ref);
          return path ? fsp.readFile(path) : null;
        }),
      } : {}),
      // Bot 的会话：结果里不写别的窗口的标题（聊天对象、文件名），群里的同事也看得到它的回复
      hideTitlesFor: (exec) => isBotSession(topSessionOf(exec, agentOf)), // Bot 派出去的子任务也算
      incognitoFor: (exec) => incognitoOf(exec?.agent?.session),
      backgrounds,
      roundOf: (sid) => roundNow.get(sid),
      deskFor: (exec, o) => share.desk(exec?.agent?.session?.id, { call: exec, ...o }),
      // 后台做完：会话这时没在做别的，指针收起来（job_kill 停的不开新一轮，没人收）。
      onBackgroundEnd: (exec) => {
        const sid = exec?.agent?.session?.id;
        if (sid !== undefined && exec?.agent?.status === "idle") { try { pointer.done(sid, "", ""); } catch { /* 指针只是给人看的 */ } }
        // 快捷输入框上留着的停止按钮（那一轮结束了、后台还在做时）收起来
        if (sid !== undefined) { try { quickBox?.backgroundEnded?.(sid); } catch { /* 只是输入框 */ } }
      },
      // 后台盯着、每次变了都报（watch background report each）：job 不结束也要叫醒大模型。dsh 的 job 只在结束时通知
      // （dsh-tool-jobs 只听 settled），这里照它的做法自己送一条：会话闲着开新一轮（followup），正在做就在下一步带上（steer）。
      // 会话正忙时不插话（12-19 复审）：watchLong 先攒着、合成「又变了 n 次」，等会话闲了（idle）再用 followup 送，开新一轮。
      // userTurns：这个会话里用户开过几次口（agent/inbox/claimed 里来源是 user 的），连着叫醒几次没人理就不盯了。
      confirmFor: (exec) => watchConfirmFor(exec),
      monitorJobs,
      // 有监听开始了：经 qiao-bot 的推送让窗口里「在做什么」的标记马上刷新。
      watchStarted: () => globalThis[Symbol.for("qiao.bot")]?.watchChanged?.(),
      notifyFor: (exec) => {
        const sid = exec?.agent?.session?.id;
        if (sid === undefined) return null;
        // 现在登记在这个会话下的 Agent：取不到就是会话没了（不退回去用调用时的 exec.agent，它可能已经卸下）。
        const agentNow = () => {
          let agents;
          try { agents = scope.get?.("agents"); } catch { agents = undefined; }
          try { return agents?.get?.(sid); } catch { return undefined; }
        };
        return {
          gone: () => agentNow() === undefined,
          idle: () => agentNow()?.status === "idle",
          userTurns: () => userTurns.get(sid) ?? 0,
          // form 为 monitor：监听的提醒（被叫醒的这一轮不能操作电脑）。dsh 的聊天界面只认那几种 form，
          // 所以 form 一律写 notice，另用 source.monitor 标出来（agent/inbox/claimed 按它记）。
          send: (text, summary, form) => {
            const make = userMessage.get();
            const agent = agentNow();
            if (!make || typeof agent?.followup !== "function" || agent.status !== "idle") return false;
            const source = { kind: "qiao-desktop", form: "notice", summary: clip(summary, 120), ...(form === "monitor" ? { monitor: true } : {}) };
            agent.followup(make({ content: [{ type: "text", text }], source }));
            return true;
          },
        };
      },
      jobsFor: () => { for (const c of [scope, ctx]) { try { const j = c.get?.("jobs"); if (j) return j; } catch { /* 这一层没有 */ } } return undefined; },
      // 提前收尾（run.js runTask，12-18）：QIAO_DESKTOP_TASK_EARLY=0 关掉；QIAO_DESKTOP_DM=0 时没有决策模型，本来就不问。
      taskEarly: process.env.QIAO_DESKTOP_TASK_EARLY !== "0",
      installedId: installed ? (name) => installedIdOf(installed.get(), name) : undefined,
      launchApp: process.platform === "darwin" ? (id, how) => launchBundle(id, warn, run, how) : undefined,
      // 说到一半就开始的这一轮、话是输入法写进输入框的：调前台、按键的等输入框放开键盘（lib/listen.js）。
      // 只看这一轮自己的会话（快捷输入的 B 路、后台 task 不在听，keyboard 是 false，等也马上回）
      keyboardFor: (exec) => {
        const sid = topSessionOf(exec, agentOf);
        if (sid === undefined || !listening.on(sid)) return null;
        // behind：这个会话这期间在后台开的应用（desktop 放开键盘时调到前面；调完就空了）
        // shared.fronting：正在调前台的那一串（同一会话后面放行的调用都等它）
        if (!keysBehind.has(sid)) keysBehind.set(sid, { apps: new Set(), shared: { fronting: null } });
        while (keysBehind.size > 32) keysBehind.delete(keysBehind.keys().next().value);
        const kept = keysBehind.get(sid);
        return { free: (signal) => listening.keyboardFree(sid, signal), held: () => listening.keyboard(sid), behind: kept.apps, shared: kept.shared };
      },
      driverFor: (exec) => createDriver(scope, exec),
      // 快捷输入框上给用户看的一句（系统确认框要用户自己点，lib/sysask.js）：只给正在输入框里做的这件。
      noticeFor: (exec) => (text) => quickBox?.notice(topSessionOf(exec, agentOf), text),
      sayFor: pointer.on ? (exec) => (text, where, icon) => pointer.say(exec?.agent?.id, text, where, icon) : undefined,
      // 用户这一轮的话、第几轮：子代理按最顶层的会话算；这一轮不是用户开的（定时任务、群聊、IM、提醒）回空。
      // 快捷输入的 B 路（lib/fast.js QUICK_EXEC，只有宿主自己的调用会带）：用户在输入框里说的那句就是这一轮的话、这一轮是用户开的。
      earlierFor: (exec) => { if (exec?.[QUICK_EXEC]) return ""; const sid = topSessionOf(exec, agentOf); return openers.byUser(sid) ? saidBefore.get(sid)?.text ?? "" : ""; },
      chainFor: (exec) => { if (exec?.[QUICK_EXEC]) return ""; const sid = topSessionOf(exec, agentOf); return openers.byUser(sid) ? saidChain.before(sid) : ""; },
      askedFor: (exec) => { if (exec?.[QUICK_EXEC]) return exec[QUICK_EXEC].said; const sid = topSessionOf(exec, agentOf); return openers.byUser(sid) ? asked.get(sid) : undefined; },
      preAppFor: (exec) => preApp.get(exec?.agent?.session?.id),
      // 没写 app 时兜底的第 ②、③ 步：这句话说到的应用（这一轮问过的直接用）、最前面那个不是 Qiao 的应用。
      mentionFor: installed ? async (exec) => {
        const sid = exec?.agent?.session?.id;
        const turn = appTurn.get(sid);
        const m = await (turn ? turn.mention : mentionedApp(asked.get(sid), { decide: askOnce, apps: installed }));
        return m?.app ? { id: m.app.id, name: m.app.name } : null;
      } : undefined,
      // 这一轮用户的话是不是明确要点界面里的东西：只看这一轮自己问过的，不拿以前的话猜
      clickedFor: installed ? async (exec) => (await appTurn.get(exec?.agent?.session?.id)?.said)?.click ?? [] : undefined,
      frontAppFor: process.platform === "darwin" ? async () => {
        const front = (await runningApps())?.front;
        return front && !selfApp(front.id, front.name) ? front : null;
      } : undefined,
      // 不是用户开的那几轮也每轮一个不同的键（bg:第几轮），记账、重试按轮分开。
      // 整句话：还在说的等说完（没说完就丢了的回 null），说完了但模型只看到半句的给整句
      fullAskFor: async (exec, signal) => {
        if (exec?.[QUICK_EXEC]) return exec[QUICK_EXEC].said;
        const sid = topSessionOf(exec, agentOf);
        if (!openers.byUser(sid)) return undefined;
        if (listening.on(sid)) return (await listening.wait(sid, signal)).final;
        return listening.late(sid)?.final ?? asked.get(sid);
      },
      // 快捷输入的 B 路（QUICK_EXEC）：这次调用自己的一轮。
      turnFor: (exec) => { if (exec?.[QUICK_EXEC]) return exec[QUICK_EXEC].turn; const sid = topSessionOf(exec, agentOf); return openers.byUser(sid) ? turns.get(sid) : `bg:${openers.seq(sid)}`; },
      // 决策模型的 turn：用户开的这一轮是哪句话（快捷输入 B 路在那句里面，后台的没有句子：都不另给）
      turnIdFor: (exec) => { if (exec?.[QUICK_EXEC]) return ""; const sid = topSessionOf(exec, agentOf); return openers.byUser(sid) ? turnIds.get(sid) ?? "" : ""; },
      // 这一轮是不是用户开的：只给关窗口、退出、放弃保存这类核对用（lib/run.js closeAsked、guardDiscard）。B 路是用户在输入框里说的。
      userTurnFor: (exec) => (exec?.[QUICK_EXEC] ? true : openers.byUser(topSessionOf(exec, agentOf))),
      // 这次调用开始以后用户又插了话没有（N2，createHeard）。B 路宿主自己的调用不看（插话时 lib/quick.js 直接停下它）。
      newerFor: (exec, query) => (one && !exec?.[QUICK_EXEC] ? newerNote(exec?.agent?.session, query) : ""),
      yieldFor: (exec) => (exec?.[QUICK_EXEC] ? () => false : yields.since(topSessionOf(exec, agentOf))),
      heardFor: (exec) => (exec?.[QUICK_EXEC] ? () => false : heard.since(topSessionOf(exec, agentOf))),
      pointFor: pointer.on ? (exec) => (where, x, y, gesture) => pointer.point(exec?.agent?.id, where, x, y, gesture) : undefined,
      decide,
      // 截图的原始字节（按意思找要把截图发给决策模型）：dsh 附件仓库在本机的文件；拿不到就只发文字。
      imageBytes: async (ref) => {
        let attachments;
        try { attachments = scope.get?.("attachments"); } catch { attachments = undefined; }
        const path = attachments?.imageHostPath?.(ref);
        return path ? fsp.readFile(path) : null;
      },
      // 发给决策模型的整窗截图先缩小、转 JPEG（决策模型看得快）；附给大模型的截图不动（dsh 按大模型的要求存的）。
      shrink: (bytes, size) => shrinkShot(bytes, size),
      // 看屏：截图在本机的文件交给识字小程序读（lib/seer.js），读不了回 null。
      see: seer ? async (ref, opts) => {
        let attachments;
        try { attachments = scope.get?.("attachments"); } catch { attachments = undefined; }
        const path = attachments?.imageHostPath?.(ref);
        return path ? seer.read(path, opts) : null;
      } : undefined,
      // 认图块（lib/tiles.js）：同一个小程序、同一张截图。
      tiles: seer ? async (ref, opts) => {
        let attachments;
        try { attachments = scope.get?.("attachments"); } catch { attachments = undefined; }
        const path = attachments?.imageHostPath?.(ref);
        if (!path) ctx.logger?.warn?.("qiao-desktop: tiles: 截图找不到文件");
        const res = path ? await seer.read(path, { ...opts, op: "tiles" }) : null;
        if (path && !res) ctx.logger?.warn?.(`qiao-desktop: tiles: 小程序没回（${seer.busy?.() ?? "?"}）`);
        // 开发版：认出 0 块时记下这张图多大、什么格式，并留一份副本（12-19 叠层的块：同一张图在命令行认得出 73 块）。
        if (path && res && !(res.tiles?.length) && process.env.QIAO_DEV_PLUGINS) {
          const meta = await loadSharp()?.(path).metadata().catch(() => null);
          ctx.logger?.warn?.(`qiao-desktop: tiles: 0 块，图 ${meta ? `${meta.width}×${meta.height} ${meta.format}` : "读不出"}，size ${JSON.stringify(res.size ?? null)}`);
          void fsp.mkdir(join(desktopHome, "debug"), { recursive: true }).then(() => fsp.copyFile(path, join(desktopHome, "debug", "tiles-zero.img"))).catch(() => {});
        }
        return res;
      } : undefined,
      // 截一块（lib/seer.js region，12-19，用户：每步约 0.55 秒，截图约 200 ms 是最大的一块）：程序走的那些轮不截整窗，
      // 小程序按窗口号只截盘那一块、就地认块识字（lib/run.js planFeed）。只在 Mac 上：Windows 的小程序一律回 unsupported。
      // 窗口号要是数字（dsh-cua 的 windowId 就是 CGWindowID）；不是数字当这台电脑不支持，宿主照旧截整窗。
      // 屏幕上开着的窗口（lib/seer.js windows）：应用名对不上时按窗口标题找、没写应用时列给模型（lib/run.js selectApp）。
      screenWindows: seer && process.platform === "darwin" ? () => seer.windows() : undefined,
      // 各块屏幕的可用区域（去掉菜单栏、程序坞；lib/window.js 挪一段、拉大、缩小用）。
      screens: process.platform === "darwin" ? () => visibleScreens() : undefined,
      region: seer && process.platform === "darwin" ? async (windowId, req, opts) => {
        if (!/^\d+$/.test(String(windowId ?? ""))) return { ok: false, code: "unsupported", error: "窗口号不是数字" };
        const res = await seer.region({ ...req, window: Number(windowId) }, opts);
        if (res?.code === "permission") askCaptureOnce();
        return res;
      } : undefined,
      // 连续盯一块（lib/seer.js live，watch 按画面等）：同 region，只在 Mac 上、窗口号要是数字；别的情况不给，宿主隔一会儿截一张比。
      // req：{ seconds, fps, rect, areas }（rect 是窗口里的点）。onFrame 回 true 叫停。没录屏权限时和 region 一样问一次。
      watchLive: seer && process.platform === "darwin" ? async (windowId, { rect, fps, max, ...rest }, onFrame, signal) => {
        if (!/^\d+$/.test(String(windowId ?? ""))) return { ok: false, code: "unsupported", error: "窗口号不是数字" };
        const res = await seer.live({ ...rest, source: { window: Number(windowId), rect, fps, ...(max ? { max } : {}) } }, onFrame, { signal });
        if (res?.code === "permission") askCaptureOnce();
        return res;
      } : undefined,
      // 截图的像素（色块叫出颜色，lib/icons.js）：只解码 region（窗口里的点）那一片。
      // thumb：缩成这么宽的小图（比两张截图变没变用，lib/run.js printChange）。
      pixels: async (bytes, { region, pointsWide, thumb } = {}) => {
        const sharp = loadSharp();
        if (!sharp) return null;
        const meta = await sharp(bytes).metadata();
        const fullWidth = meta.width ?? 0;
        const fullHeight = meta.height ?? 0;
        if (!(fullWidth > 0) || !(fullHeight > 0)) return null;
        let left = 0, top = 0, width = fullWidth, height = fullHeight;
        if (region && pointsWide > 0) {
          const ppp = fullWidth / pointsWide;
          left = Math.max(0, Math.floor(region.x * ppp));
          top = Math.max(0, Math.floor(region.y * ppp));
          width = Math.min(fullWidth - left, Math.ceil(region.w * ppp));
          height = Math.min(fullHeight - top, Math.ceil(region.h * ppp));
          if (!(width > 0) || !(height > 0)) return null;
        }
        let image = sharp(bytes).extract({ left, top, width, height });
        if (thumb > 0 && width > thumb) image = image.resize({ width: Math.round(thumb), height: Math.max(1, Math.round((height * thumb) / width)), fit: "fill" });
        const { data, info } = await image.removeAlpha().raw().toBuffer({ resolveWithObject: true });
        return { data, width: info.width, height: info.height, channels: info.channels, left, top, fullWidth };
      },
      // 截图整张是不是全透明（应用不让截时截到的就是这样）。这种图压完很小，大的不用解。
      emptyShot: (bytes) => emptyShot(bytes),
      // 画画工具找到哪个按网站记下来（lib/icons.js）。
      icons: iconStore,
      // 附给模型的截图上画无字图标的编号（lib/marks.js，run.js markIcons）：读截图文件、画上编号、存成新的图片附件；画不了回 null。
      markIcons: async (ref, { marks, pointsWide }) => {
        let attachments;
        try { attachments = scope.get?.("attachments"); } catch { attachments = undefined; }
        const path = attachments?.imageHostPath?.(ref);
        if (!path || !attachments?.saveImages) return null;
        const out = await markShot(await fsp.readFile(path), marks, pointsWide);
        if (!out) return null;
        const [saved] = (await attachments.saveImages([{ data: new Uint8Array(out.data), mediaType: out.mediaType, name: `desktop-shot.${out.ext}` }])) ?? [];
        return saved ?? null;
      },
      // 裁出截图的一块放大（lib/zoom.js）：用 dsh 运行时自带的 sharp；save 时存成图片附件给模型看。
      // jpeg：编成 JPEG（垫白、质量 DM_SHOT_QUALITY），决策模型走知识库时用（请求体有上限）；存附件的照旧 PNG。
      zoom: async (bytes, { region, scale, pixelsPerPoint = 1, save = false, jpeg = false }) => {
        const sharp = loadSharp();
        if (!sharp) return null;
        const meta = await sharp(bytes).metadata();
        const left = Math.max(0, Math.round(region.x * pixelsPerPoint));
        const top = Math.max(0, Math.round(region.y * pixelsPerPoint));
        const width = Math.min(Math.round(region.w * pixelsPerPoint), (meta.width ?? 0) - left);
        const height = Math.min(Math.round(region.h * pixelsPerPoint), (meta.height ?? 0) - top);
        if (!(width > 0) || !(height > 0)) return null;
        const outW = Math.round(region.w * scale);
        const outH = Math.round(region.h * scale);
        const cut = sharp(bytes).extract({ left, top, width, height }).resize(outW, outH, { kernel: "lanczos3" });
        if (jpeg && !save) {
          const out = await cut.flatten({ background: "#ffffff" }).jpeg({ quality: DM_SHOT_QUALITY }).toBuffer();
          return { bytes: out, width: outW, height: outH, ref: null };
        }
        const png = await cut.png().toBuffer();
        let ref = null;
        if (save) {
          const attachments = scope.get?.("attachments");
          [ref] = (await attachments?.saveImages?.([{ data: new Uint8Array(png), mediaType: "image/png", name: "desktop-zoom.png" }])) ?? [];
        }
        return { bytes: png, width: outW, height: outH, ref: ref ?? null };
      },
      states,
      recipes: allRecipes,
      onResult: (exec, ok, text) => {
        const id = exec?.agent?.session?.id;
        if (id === undefined) return;
        // 快路（QUICK_EXEC）自己的 task 不在这里记：没做完由 runner 按类别记（gears.fastFailed，要确认、用户在操作不算），免得记两次
        if (!exec?.[QUICK_EXEC]) gears.result(id, text, { inTurn: inTurn.has(id) });
        const hosts = hostsIn(text);
        if (hosts.size) siteHosts.set(id, new Set([...(siteHosts.get(id) ?? []), ...hosts]));
      },
      onCall: (exec, step, shown) => {
        const id = exec?.agent?.session?.id;
        if (id === undefined) return;
        if (step.site) sessionSite.set(id, step.site);
        else sessionSite.delete(id);
        const appName = typeof step.app?.name === "string" ? step.app.name.trim().slice(0, 120) : "";
        if (appName) operating.set(id, { app: appName });
        learner.onDesktop(id, step);
        if (shown.length) learner.delivered(id, shown);
      },
    });
    // 真在跑的 desktop 调用也记上（事件可能比开跑晚到）：快捷输入不替这一轮收尾（deskBusy）
    const runDesk = tool.execute;
    // 同时记下这次是不是有后果的一步（打字、发送这类）、写的哪个应用：快捷输入另一件要暂停这件时用（lib/quick.js makeWay）
    tool.execute = async (args, exec) => {
      let info = {};
      let a = null;
      try {
        a = typeof args === "string" ? JSON.parse(args) : args;
        info = { weighty: weightyCall(TOOL_NAME, a), app: typeof a?.app === "string" ? a.app : "" };
      } catch { info = { weighty: true }; }
      const sid = topSessionOf(exec, agentOf);
      // 同一时间只有一处在动电脑：别的会话、快捷输入正在做一步时，等它做完。子 Agent 按它自己的会话排（几个子 Agent 同时做也不抢）
      const unlock = await share.enter({ agent: exec?.agent, call: exec, sid: exec?.agent?.session?.id ?? sid, args: a, signal: exec?.signal });
      const done = deskBusy.run(sid, info);
      const started = Date.now();
      let result;
      let failure;
      try {
        result = await runDesk(args, exec);
        return result;
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        stages.desktop(sid, { callId: exec?.callId, args: a, started, ended: Date.now(), result, error: failure, app: states.get(exec?.agent)?.appInfo?.bundleId });
        done();
        unlock();
      }
    };
    try {
      scope.tools.register(tool);
      deskTool.tool = tool;
    } catch (error) {
      ctx.logger?.warn?.(`qiao-desktop: register: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  // 会话里的 /do（lib/direct.js createDirectCommand，登记表里每一项都走它）：快捷输入一句话只要宿主做一件时走它（lib/quick.js placeDirect）——
  // dsh 在会话里记下这条命令和结果，不进模型的上下文、不开大模型这一轮；用户在 Qiao 里自己打「/do 右半」也能用。
  // 摆窗口用 desktop 工具的 act window（和模型调用一样，做完读回核对，指针照常说「窗口贴右半屏」）。
  // 只在 Mac 上、有识字小程序时注册（列窗口要它）。dsh 的命令没有「藏起来」的写法（CommandDescriptor 只有名字、说明、参数提示），
  // 电脑的「/」菜单里会列出来；手机的指令列表里不列（dsh-qiao-remote PHONE_HIDDEN_COMMANDS）。以前的 /window 记录照样显示（client.js）。
  if (process.platform === "darwin" && seer) ctx.inject(["commands"], (scope) => {
    try {
      scope.commands.register({
        name: DIRECT_COMMAND,
        description: directHelp(),
        input: { hint: directHint() },
        handler: (exec) => directCommand.handler(exec),
      });
    } catch (error) {
      ctx.logger?.warn?.(`qiao-desktop: /${DIRECT_COMMAND}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}
