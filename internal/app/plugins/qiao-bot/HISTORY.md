# qiao-bot 的改动记录（fork 时期，2026-10-30 至 11-04）

这份记录原是 DS-Bot fork（CNB `iyunci/agent-labs/qiao-bot` 的 `qiao` 分支）里 `QIAO.md` 的「与上游的差别」一节。那时 Qiao 的改动放在 `qiao/` 目录，以及构建脚本 `build-qiao.mjs` 对上游源码的字符串替换（`EDITS`，各 `qiao/*-edits.mjs`）。

2026-11-04 起这些替换已经写进 `src/` 的源码，`*-edits.mjs` 和构建脚本都不再存在。下文提到它们的地方，指的是当时的做法。后来的改动见 Qiao 仓库的提交记录。


本节同时是 Apache-2.0 第 4 条要求的「已修改」声明：Qiao 分发的 `dist/qiao` 由下面的构建从上游源码生成，构建时做了这些修改。

- **只用宿主端**。Qiao 的 Bot 页面由 Qiao 自己的插件 `dsh-qiao-bot` 画，通过宿主的 `POST api/bot` 和 `api/bot/feed` 通信；
  上游的浏览器端 `client.js` 不进 Qiao。
- **不带联网搜索插件和 bundle patch**。`web-search.js`（`web-search-auto`）和把 `web` 行改成 `searchProvider: auto` 的
  `cordis.patch.yml` 都不进产物，Qiao 的联网搜索走它自己的网关。Qiao 的启动 patch 自己插入 `bot` 行。
- **打成单文件**。Qiao 内置插件时没有 `node_modules`：`deep-view` 打进 `index.js`；每个 `@deepseek-ai/*` 导入换成
  `dshImport`（`ds-bot/qiao/qiao-dsh.mjs`，从 Qiao 启动的 dsh 运行时加载，靠 `QIAO_DSH_PACKAGE`），
  `import.meta.resolve` 也一样；宿主按自身位置找的文件（`package.json`、Office 命令行和技能）改指到 `dist/qiao` 里。
- **品牌文字**（`ds-bot/qiao/brand.mjs`）：用户看得到的「DS Bot」「DeepSeek Harness」改成 Qiao，主 Bot 默认名
  Chief / Chief of Staff 改成「小巧」/「团队负责人」，「DSH Agent」改成「Agent」。插件 id `bot`、数据目录 `bot`、
  日志前缀 `[ds-bot]`、技能提供者 `ds-bot-office` 不动，改了已有数据就读不到。
- **审批都由 DS Bot 答**。上游只替群聊里的成员会话答审批，助手私聊里的审批交给 DSH 自己的审批卡；Qiao 的 Bot 页面
  不用 DSH 的对话视图，没有那张卡，所以构建时去掉 `approvals.js` 里转交 DSH 的那一行，私聊的审批也出现在 `work.approvals`
  里、可以经 `approval-answer` 回答。
- **群聊记录的读取接口**（`ds-bot/qiao/room-chat.js`）。上游的群聊靠 DSH 的对话视图来画，Qiao 自己画，所以加了：
  `room-chat`（按页读群聊会话，转成和私聊一样的条目：用户消息、成员发言、通知）、`room-live`（正在进行的这一轮：
  谁在发言、已经说了什么），推送多一种 `room` 事件（群聊会话的新条目）。三处接线（`index.js` 装模块、`channel.js` 两个接口、
  `feed.js` 推送）写在 `build-qiao.mjs` 的 `EDITS` 里，上游源码不动。
- **关于用户的记忆在 Qiao 的知识库里**（`ds-bot/qiao/kb-memory.js`）。上游的 `team` 记忆层（每个 Bot 都读）改成读写知识库的个人记忆
  （`/v1/memory`，和 Qiao 的 Agent 模式共用），对模型叫 scope `"user"`；每个 Bot 自己的记忆和群记忆仍是本机文件。读写的接线、
  谁能写（公开 Bot 都能写，私密 Bot 只读）、默认写到哪（公开 Bot 私聊里 remember、记忆整理、面板默认写这一层，`"own"` 才写 Bot 自己的）、记忆整理与面板的提示词都写在 `ds-bot/qiao/user-memory-edits.mjs`（构建时对
  `src/host/memory.js` 的替换）。Bot 会话里拿掉知识库插件自己的画像段、`memory` skill 和 `mcp__qiao__memory_*` 工具；原来
  `team/` 里的条目启动时写进知识库，目录移进归档。配置项 `kbBaseUrl`、`kbApiKey`。
  Bot 和群聊只在这台电脑上，知识库却跟着用户到每台电脑，所以写进这一层的条目不能提到本机的 Bot 或群名（团队第一个主助理除外，
  每台电脑都有）：remember 改存进写的那个 Bot 自己的记忆，记忆整理和面板改存进它们存其他内容的那份记忆，replace 直接拒绝；
  迁移旧 `team/` 时这类条目进第一个主助理自己的记忆。每个 Bot 的提示词里说明这层可能提到别的电脑上的 Bot，`list_bots` 里没有就别找、别重建。
- **Agent 模式的会话里没有团队工具**（`ds-bot/qiao/team-tools.js`）。上游只给它自己的「DSH Agent」入口挡掉团队工具；Qiao 的
  Agent 模式会话都是普通的 dsh 根会话，原来也拿到 `create_bot`、`message_bot`、`remember` 等（在那里只会回「Only Bots on the
  team…」，`remember` 还和知识库的记忆工具并列）。助手私聊、群成员会话、早先的段和群聊会话本身照旧有。
- **导出一个助手或群聊的完整记录**（`ds-bot/qiao/export.js`，`GET /api/bot/export?botId=` / `?roomId=`）：它说过话的每个 dsh
  会话（按 dsh 自己的会话日志导出：系统提示词、每次请求的工具、全部消息与工具调用和结果、子 agent、引用的图片），每段旁边一份
  可读的 `transcript.md`，加上设置、记忆文件、关于用户的记忆和相关的记忆变更记录，一个 ZIP（`qiao/zip.js` 写）。用户附的文件
  只列在 manifest 里不拷贝；已知密钥的值打码。
- **导出团队日志**（界面上原叫「导出整个团队」，2026-11-01 改名：它是排查用的日志，不是能搬到新电脑的备份；同一个 `ds-bot/qiao/export.js`，`GET /api/bot/export?team=1`，2026-11-01）：`bots/<名字>-<id>/`、`groups/<名字>-<id>/`
  各自和单个导出一样（群聊不重复带成员会话），外加 `team/`：`state.json`（团队、助手之间的往来、未结的活、隐藏的轮次）、
  `diagnostics.jsonl`、`schedules.json`、`approval-rules.json`、`usage.json`、`memory/journal.jsonl` 与 `memory/user.md`；读不了的列进 manifest 的 `missing`。
- **知识库引用**（`ds-bot/qiao/kb-citations.js`）：聊天条目里，一轮的知识库检索、阅读结果变成 `cite` 条目（文档列表），
  Qiao 的 Bot 页面把它们画在回答下面。接线是 `build-qiao.mjs` 对 `parts.js` 的 `displayItems` 的一处替换。
  联网来源也在里面（2026-11-01）：联网搜索搜到的每个网页（`kind: "web"`，`read: false`）、网页抓取成功（HTTP 2xx）读过的网页
  （`read: true`，标题取搜索时的标题或页面第一行），失败、被拒的不算；按工具结果的 `meta` 认，不需要见到调用。
  画法在 dsh-qiao-kb 的 `qiao.kb.citations` 插槽：和知识库文件同一个「参考资料」，读过的网页都露出，只搜到的露 3 个，其余收进「+N」。
- **主 Bot 一次叫停一个群的工作**（`ds-bot/qiao/stop-group.js`，工具 `stop_group`，2026-11-01）：上游只有 `stop_bot`，一次停一个 Bot，
  每停一个都要叫醒它回一句、它的回复再叫醒主 Bot；停一个五人的群是十次工具调用、十轮模型，群聊本身那一轮还在跑，可能又把刚停下的成员叫起来。
  `stop_group` 做的就是群聊顶部「全部停下」（`rt.stopRoomWork`：先停这一轮，不再点名，再停每个成员在群里的工作），`everywhere` 时连成员在私聊、
  别的群里的工作一起停；原因作为一条不点名任何人的发言写进群里（`quiet`），不叫醒任何 Bot。只有主 Bot 能用，不能在要停的那个群里调用（会把自己这一轮也停掉）。
  主 Bot 的提示词（`qiao/team-conduct-edits.mjs`）改成：团队在群里干活时用 `stop_group`，`stop_bot` 只停群外还在干活的；不要用 `message_bot` / `post_to_group` 叫人停。
- **主 Bot 换团队的项目**（`ds-bot/qiao/team-folder.js`，工具 `set_team_folder`，2026-11-01）：上游只有用户能在设置里改团队工作区，
  主 Bot 要让团队换个项目，只能用 `update_bot` 一个个改，每个都要用户批准一次。Qiao 把团队工作区当作「团队正在做的项目」：
  没有单独设文件夹的助手和群聊都跟着它。`set_team_folder` 让主 Bot 换掉它，用户只批准一次；结果里列出有自己文件夹、没跟过去的
  助手和群聊，主 Bot 用 `update_bot` / `update_group` 的 `work_dir ""` 把它们改回跟随团队（不用批准）。旧文件夹和里面的文件不动。
  主 Bot 的提示词里加了一条：用户换项目时用它，不要一个个改。用户选的团队工作区在 dsh 里建的工作区以文件夹名命名（上游叫插件名），
  因为它是用户自己的项目：Qiao 的 Agent 模式只在里面没有用户自己的会话时才把它藏起来。
- **群聊停在发言轮数上限时，主 Bot 知道、能接着让它聊**（`ds-bot/qiao/group-pause.js`，接线在 `qiao/group-pause-edits.mjs`，工具 `continue_group`，2026-11-01）：
  上游的群在成员互相 @ 达到上限后停下，只有用户在群里写话或点「继续」才动；主 Bot 不知道。主 Bot 的 `post_to_group` 也算成员互相叫，
  所以它往一个早先停过的群派活，被点名的人当场就排进等待，回报还写「Nobody replied」；后来做着做着停下的，只写进群里的记录。
  Qiao 里：主 Bot 在用户开的一轮里（它自己的私聊，不是别的 Bot 或回报叫醒的）发到群里，算用户的话：计数清零，等着的人在它点名的人之后接着跑。
  群停下时，最近往群里发过话的主 Bot（没有就是群里的主 Bot）收到一条 `paused` 消息（只说一次，下次放行后才再说），可以用 `continue_group`
  （等于「继续」）。主 Bot 自己放行最多两次（`AUTO_RELEASES`），用户在群里写话、点「继续」、或在私聊里叫它放行后重新算；用完了它告诉用户群在等，
  用户叫它放行（Qiao 里或关联的 IM 私聊里，也包括它正答着通知时插进来的话）总是可以。那条通知开的一轮在 IM 里也看得到（qiao-im 的 `dsBotInternalRoles`）。
  `post_to_group` 带 `report_back` 的回报里也写上这一轮停下了、谁在等。
- **群的工作区就是它的项目**（`ds-bot/qiao/group-folder.js`，接线在 `qiao/group-folder-edits.mjs`，2026-11-01）：上游 `update_group` 直接改群的文件夹，
  成员在群里的对话下一轮另起一段、带着交接说明过去，一个群做完一个项目再指向下一个，旧项目就混进新项目。Qiao 里群「聊过」（用户在群里写过话，
  或除了管理员的开场白还有别的发言）后，主 Bot 改它的文件夹先被拦下，结果让它先问用户是新项目还是同一个项目换了位置：新项目建议用同样的成员
  新建一个群（`create_group` 再 `update_group` 设文件夹），旧群不动；用户说是同一个项目，才带 `same_project: true` 再改。群列表多一个 `talked`，
  Bot 页面的群设置里用户自己改这种群的工作区时也先问一句（「新建群聊」用同样的成员、管理员、公告、回复方式、轮数上限和权限建群）。
  主 Bot 的提示词加两条：有自己文件夹的群是那个项目干活的地方，项目的活用 `post_to_group` 发进那个群（私聊、IM 里叫它做也一样），不用 `message_bot`
  单独派给成员；用户要让群换去做别的项目时先问意图，新项目建议开新群。
- **把 Qiao 的内置浏览器交给用户**（`ds-bot/qiao/browser-handoff.js`，工具 `browser_tab_handoff`，2026-11-03）：上游的 `browser_handoff`
  只管它自己的桌面版浏览器面板，Qiao 以 web 方式启动 dsh，那块不开；Qiao 的 Bot 用聊天右边的内置浏览器（dsh-qiao-browser 的
  `browser_tab_*`）。遇到登录、验证、付款时，Bot 调 `browser_tab_handoff`，在自己的私聊里放一张卡（和 `ask_user` 同一个
  `state.questions`，所以等待提示、通知、回答的路径都一样），带 `handoff: { reason, site }`，Qiao 的 Bot 页面把它画成浏览器卡：
  「打开浏览器」展开右栏并接管，「已完成」「跳过」作为对这张卡的回答回给 Bot，它接着做；用户在浏览器工具栏交还也算「已完成」。
  问题和两个选项按 note 的语言写（回答后还会出现在聊天里、也随回答给 Bot）。群聊里不放卡，让 Bot 在发言里请用户接管。
  用户自己接管（没有卡）时，Bot 的浏览器操作被拒、它停下等着；用户交还后 Qiao 调 `browser-handed-back`（同一个模块，接线在
  `build-qiao.mjs` 对 `channel.js` 的一处插入），给那个会话（私聊或群里的成员会话）发一条隐藏提醒（来源 `qiao-browser`，聊天和 IM 不显示）：
  空闲就开一轮，正在干活就在下一步读到。有交接卡在等时跳过，由卡片回答。
- **干活久了让用户听到进展**（`ds-bot/qiao/progress.js`，接线在 `qiao/progress-edits.mjs`，2026-11-02）：上游助手一轮里不说话就一直不说，
  主 Bot 派到群里的活也只在一轮结束时回报；用户在 Qiao 里只看到「工作中」，在关联的 IM 私聊里什么都看不到（IM 只收一轮最后的回答）。
  - 助手自己的私聊里、用户在背后的一轮（用户发起的、用户设的定时任务发起的、或用户中途插过话的），从用户的话或它上一次说话起 3 分钟
    （`NUDGE_AFTER_MS`）没说话，下一步之前在这一步的请求里加一句（来源 `qiao-progress`，聊天和 IM 都不显示），让它用一句话说在做什么、还剩什么，
    然后接着做；之后每安静 3 分钟再提醒一次。别的 Bot 派来的活和群聊里的发言不算。qiao-im 把这类话在一轮进行中也发到关联的 IM 私聊（它的 `dsBotProgressGapMs`）。
  - 主 Bot 往群里发了活（`post_to_group`，包在 group-pause 的 `rt.qiaoGroupPost` 外面记下时间），10 分钟（`GROUP_CHECK_MS`）后群里还在做
    （有一轮在跑，或有成员还在群里干活），每分钟看一次，到点就在主 Bot 自己的私聊里发一条 `progress`：做了多久、谁在做、这段时间群里说了什么，
    让它用一句话告诉用户进展，别插手。每条活最多 3 次（`GROUP_CHECKS`），主 Bot 再发一条活重新算；群里安静 2 分钟（没人在干活，主 Bot 自己在群里的会话也算）就算这件活完了，不再报
    （以前这条记录留着，群里下次忙起来会被当成这件活还没完来报）。用户在群里写过话（在那边看着）就不再发；
    群停在轮数上限时不发（group-pause 会说）；主 Bot 正忙着一轮时等下一分钟。这几轮的回答 qiao-im 也发到 IM（`dsBotInternalRoles` 加了 `progress`、`report`）。
  - **活做完了回私聊说一声**（2026-11-02）：主 Bot 从**自己的私聊**往群里派的活（不带 `report_back` 的；带的那种上游自己会回报），群里安静 2 分钟（`QUIET_MS`：
    没有在跑的一轮、没有成员（包括主 Bot 自己在群里的会话）还在干活、不在轮数上限停着）后，在主 Bot 的私聊里发一条 `progress`（`note: 'done'`，标题
    `[Group chat "…" · done with the work you posted]`）：派活以来群里说了什么（主 Bot 自己在群里说的写成 You）、动作日志里在这个群跑过的撤不回的事，
    让它用两三句话告诉用户结果。每条活只说一次；用户中途在群里说话不取消它（0.1.14 那次用户在群里说完「直接发布」就回了私聊，发完没人告诉他）。
    **用户已经在群里读到最后一条就不说**：比 Bot 页面记在 `qiao-ui.json` 的已读时间（`seen[群 id]`）和群里最后一次说话的时间（群聊会话本身的事件、成员在群里写的话；
    重启后不知道时按安静开始的时间算）。主 Bot 正忙着一轮时等下一分钟；24 小时还没收尾的放弃。IM 照常收到（`progress` 本来就在 qiao-im 的 `dsBotInternalRoles` 里）。
- **用户的消息默认插话；还没读到的切换页面回来还在**（`ds-bot/qiao/queued.js`，2026-11-02）：上游 Bot 页面用 `mode: 'queue'` 发消息，
  助手正忙时要等它做完手上这件才读。Qiao 里改成 `mode: 'steer'`（channel.js `send` 那处替换；带图片、文件的 `sendWithUploads` 改用 `agent.steer`）：
  忙时它下一步就读，空闲时照常开一轮。还没读到的消息 dsh 留在会话的收件箱（持久的）里，读进记录之前哪一页都没有；页面原来只在自己内存里画着，
  切走再回来、重新打开就没了，看着像丢了；从关联的 IM 私聊发来、默认排队的消息页面上从来不显示。现在 `chat` 的第一页和群的 `room-live` 多一个
  `queued`（收件箱里用户的、有文字的消息，`[{ id, text, turn? }]`，next-step 在前，`turn` 是等下一轮的），页面并进待发列表显示成「已送达」
  （插话的写「手上这一步做完就看」，排队的写「忙完手上这件就看」），读进记录后照旧拿掉。`room-live` 因此变成异步（channel 那处替换加了 `await`）。
  只有图片、没有文字的消息不列出。
- **一个 Bot 一份近期记忆：动作日志，撤不回的事先认领**（`ds-bot/qiao/activity.js`、`ds-bot/qiao/elsewhere.js`，2026-11-02；设计稿 knowledge-base
  `docs/superpowers/specs/2026-11-02-qiao-bot-one-mind-design.md`）：上游一个 Bot 的私聊和它在每个群里的会话各是一个 dsh 会话，互相看不见；
  `list_bots` 只说别的 Bot 在做什么，不说调用者自己，而且只说「现在」。0.1.14 发版时用户在群里说「直接发布」，小巧的群会话自己跑了 release.sh / publish.sh；
  两分钟后用户在私聊里让它以后交给阿岚发，私聊的小巧不知道群里正在发，又让阿岚「这次 0.1.14 你自己跑」；阿岚发版刚结束一分钟时看 `list_bots` 全是 idle，
  就猜成「用户自己在终端跑的」，私聊的小巧照着告诉了用户。现在：
  - **动作日志** `qiao-activity.jsonl`（团队目录里，全团队一份，只追加，保留 7 天、最多 2000 条）：用户在哪说了什么（`said`，原话前 200 字，私聊和群聊本身的会话里取）；
    撤不回 / 对外的调用（`action`：`scripts/release.sh`、`publish.sh`、`publish-runtime.sh` 带仓库和版本，`git push`，`git reset --hard` / `branch -D` / `worktree remove` / `rm -rf`，
    钉钉 / 飞书的写操作，团队操作和 remember / forget），在 `tools/pre-execute` 记下开始、`tools/post-execute` 记下结束（`end`：成没成、exit code；后台任务在读到
    `job_output` 的 `[status: …]` 时）。整条命令成功、输出里却有非 0 的 `exit=N` / `exit code: N` 行或 `exit status N`，也算失败（`failureIn`；0.1.15 那次
    `release.sh … > log 2>&1; echo "exit=$?"; tail log` 在沙箱里失败，却因 tail 的 0 记成了成功，重跑时弹了一张写着「成功」的卡）；每一轮结束（`turn`：在哪、起止、谁开的、最后一句）。只记宿主看得到的事实，不用模型写的总结。导出团队日志带上它（`team/activity.jsonl`）。
  - **每个会话听到的**（`elsewhere.js`，每一步前，来源 `qiao-elsewhere`，聊天和 IM 不显示）：这个 Bot 别的会话正在跑的那一轮（在哪、几点起、最近一条命令、最后一句，变了才再说），
    加上日志里它别的对话自这个会话上次听过以来的条目（每个会话读到哪存在 `qiao-activity-seen.json`，重启不丢；第一次听只看 6 小时内；最多 15 条），并说明「那是你自己做的」、
    接手同一件事前先看清楚别重复做。用户的话只给那个私聊的 Bot、那个群的成员；动作和轮次只给做的那个 Bot。工具 `my_activity` 按关键字查自己 7 天内的日志（Agent 模式没有）。
  - `list_bots`、`message_bot` 里别的 Bot 的状态（`rt.statusOf`）在「现在在做什么」后面加上一小时内最近两条：撤不回的动作（`14:31 ran release 0.1.14 in group "…" (succeeded at 14:33, exit code 0)`）或做完的一轮。
  - **认领**（全团队）：同一仓库同一版本的 release / publish，24 小时内有人跑过（还在跑、成功、或结果不明——跑它的进程已经没了）；或同一仓库同一目标的 `git push` 正在跑——
    再跑之前弹审批卡给用户，写明谁、几点、在哪跑过（卡是给用户看的：写 Bot 的名字，同一个 Bot 写「阿岚自己」；时间写「今天 15:40」，跨天写「11-01 15:40」，
    给模型的时间也是「月-日 时:分」，不用会被看成二月的日/月顺序），问要不要再跑。卡走 DS Bot 自己的审批队列（`approvals.js` 的替换，`rt.askUserApproval`），所以审批策略是 never 的会话也会问，
    「始终允许」的规则既不答它、卡上也不给这个选项（`approval-rules.js`）。用户不同意，这次调用不执行，模型收到的结果写明谁在哪几点做过、照实告诉用户。失败过的版本再跑不问。
    下游已经拒绝的调用不弹卡、不记。
- **用户在 Qiao 客户端打的字带一条来源**（`ds-bot/qiao/message-origin.js`，2026-11-03）：一个 Bot 会话里既有用户在 Bot 页面打的字（`channel.js` 的 `send`），
  也有 IM 机器人转来的消息（qiao-im 自己写「本条来自：飞书 · 群聊「X」 · 张三」），两者都是 `source.kind: 'user'`，prompt RPC 不带来源。
  现在 `send` 的 `requestId` 经 `rt.clientRequestId` 登记（`build-qiao.mjs` 里 channel 那处替换），dsh 把它记成消息的 `source.rpcId`；
  每一步前（`agent/pre-step`）登记过的用户消息后面插一条「本条来自：Qiao 客户端」（来源 `qiao-origin`，和 IM 来源行同一套格式，一步只插一条，
  每个 requestId 只用一次，10 分钟没用到就丢）。带图片 / 文件的消息（`qiao/attachments.js` 的 `sendWithUploads`，直接 `steer` 进会话）
  也一样登记它的 `rpcId`，下一步带上同一条来源。只认登记过的 requestId，不按「没有 IM 标记就是客户端」猜。Bot 页不展示这一条。
- **Bot 实验室里发现的协作问题**（2026-11-02，容器里用真模型 deepseek-v4.1-flash 跑整个团队，扮演不同用户）：
  - **输出被截断的一轮接着做**（`qiao/cutoff.js`，接线在 `qiao/cutoff-edits.mjs`）：上游把以 max-tokens 结束的一轮当成做完了，截断前写的那句话就当答复交出去。
    实验里阿岚一次写长文件被截断，小巧收到「我先核对日期，然后开始写两份文件」，告诉用户「她在写，好了叫你」，之后再没人动。现在和「把工具调用写成文字」一样，
    在同一个触发上再给一轮（别的 Bot 的请求保留 exchange，群里保留这一轮的位置），说明这次被截断、没写完的调用没执行、长内容分几次写；连续最多 2 次（`CUT_RETRIES`），之后照旧交出去。
  - **成员在群里干活，主 Bot 在群外不重复管**（`qiao/group-self-edits.mjs`）：主 Bot 是群管理员，又从私聊带 `report_back` 往群里派活，每轮回复也回到私聊，
    私聊的它再审一遍、往群里发修改意见，群里的它（管理员，每轮都被叫到）也在审：两个它管同一个群，给成员先说一样后又改口。现在发帖的人自己在群里、又不是在替别的 Bot 做事时，
    `report_back` 不生效（结果提示它在群里的那个会话负责，别在私聊审），做完由收尾汇报（`progress.js` 的 close-out）告诉私聊一次。
  - **群文件在私聊里也能改**（`qiao/group-files.js`）：群的文件夹是成员在群里的工作区，成员的私聊在它自己的文件夹，沙箱不让写。实验里用户私聊让成员改群里写好的文件的一行，
    成员只能申请「完全权限」，用户收到一张审批卡。现在 write / edit 工具要出沙箱、而文件在这个 Bot 所在群的文件夹里时直接放行（用户给群设了这个文件夹）；shell 命令照旧问。
  - **list_bots 带上用户刚对它说的话**（`elsewhere.js` 包的 `rt.statusOf`）：一小时内用户在某个 Bot 私聊里说的最后一句。实验里用户私聊让成员改一句话术，主 Bot 汇总时还把旧的交给了用户。
  - **提示词**（`first-task-edits.mjs`、`team-conduct-edits.mjs`、`build-qiao.mjs`）：要建群的活先建群再派，不先用 `create_bot` 的 task / `message_bot` 一对一派
    （实验里先派完再建群，群一直是空的）；同一个请求交给几个 Bot 时，等都回来再告诉用户一次，中途回来的不用说，只说用户现在有什么、要决定什么，不开用户没问的细节讨论
    （实验里 6 分钟给用户发了 6 条长消息）；Bot 在改的文件主 Bot 不自己改（两人改同一个文件互相覆盖）；替别的 Bot 或群做事时向第三个 Bot 要东西，回复回来别对用户说话
    （实验里成员在自己私聊里对用户说「四项信息我等你回复」）；群的系统通知（停了、还在做、做完）开的一轮也不写进度；写过的话不在结尾再说一遍，文件先 present 再写最后一句。
  - **截断次数用完要说没做完**（`cutoff.js` 的 `cutOutText`）：连续截断、重试用完后，交给等的人的是「它没做完、不会再有东西」加最后一句，不再把半句话当答复。
  - **提示词又加两条**：说某个 Bot 做完了要以它的回复回来为准，拿不准看 `list_bots`（实验里提前一分钟说「陆离已经跑完了」）；只做被要求的事——检查、晨报查出已交付的东西有问题，
    告诉用户、问要不要改，不自己重开，用户的选择（价格、条款、报价数字、招谁、承诺什么）给选项不替用户定，定时任务只做它的提示词说的事（实验里一份「交付物晨报」变成四个 Bot 改了十分钟，
    最后主 Bot 宣布「费率这块我定了」）。
  - **管理员定稿就收**（`team-conduct-edits.mjs`，对齐 Anthropic 多 agent 系统「主控决定何时停」和 AutoGen 的终止条件）：管理员说做完或定稿，成员不再互相打磨或复查，
    还有要紧的一条只发给管理员、不点名任何人；管理员在交付物达到要求时用一行不点名的话宣布定稿。实验里定稿后成员还在互相改措辞，两次碰到轮数上限。
  - **管理员的点名按三分之一算轮数**（`qiao/lead-relays-edits.mjs`）：管理员带活、定稿收尾，它的 @ 只占成员的三分之一，成员互相点名照旧整次算、上限兜底。实验里三个人同步三份稿子、主 Bot 逐条核对时碰到 12 次上限；改后同类改动 0 次。
  - **说实际做了什么**（`team-conduct-edits.mjs`）：没发消息就不说「问过某某」，从它的文件里拿的就说是文件里的；用户让问某个 Bot 就用 message_bot 问。实验里主 Bot 读了阿岚的文件、回「问过阿岚了」。
  - **群里的审批卡不给「始终允许」**（`approval-rules.js` 的 `alwaysOf`，同 Grok Bot）：看群的人都看得到这张卡，长期权限只在助手私聊里给。
  - **成员发现别人该改的，交给派活的主 Bot**（`team-conduct-edits.mjs`）：替主 Bot 做事时发现另一个 Bot 的东西要改，写进给主 Bot 的答复，不自己去指挥那个 Bot；向别的 Bot 要事实照旧可以（实验里审稿的纪衡给顾砚发费率，主 Bot 也发，顾砚被两头指挥，数字来回改了十分钟）。
- **团队操作记录**（`ds-bot/qiao/team-actions.js`）：助手成功调用 `message_bot`、`create_bot`、`create_group`、`update_group`、
  `post_to_group`、`stop_bot`、`stop_group`、`update_bot`、`delete_group` 时，聊天条目里多一条 `action`（对象的名字和 id、内容摘要），Qiao 的
  Bot 页面画成一行记录。工具被拒绝时返回的是一句话而不是错误，所以按返回文字的开头判断成没成。和知识库引用同一处 `displayItems` 替换。
- **回复失败写进聊天**（`ds-bot/qiao/turn-failure.js`，2026-11-01）：上游助手私聊里一轮因模型调用失败结束时什么都不显示，聊天就停在那里。
  Qiao 在 `displayItems` 里（和知识库引用同一处替换）加一条 `notice`（reason `failed`），带错误码，和群聊里「某某没能回复」同一种条目；
  群聊的失败通知（`qiao/room-chat.js`）也带上错误码。Qiao 的 Bot 页面据此把 AI 用量用完（`QUOTA`）说成「本周期 AI 用量已用完」，
  并在输入框上方给出重置时间和升级 / 充值入口。
- **每个助手的用量**（`ds-bot/qiao/credits.js`，读接口 `credits`）：从 Qiao 知识库的 `GET /v1/usage/sessions` 取本周期按会话
  合计的积分，按用量账本的归属归到助手和群聊，剩下的是「Agent 模式及其他」、团队工作区里别人用的是「工作区其他成员」。
  构建时把 `usage.js` 里的 `liveOwners` 导出成 `rt.usageOwners`。
- **撤不回的事先等用户同意**（`ds-bot/qiao/reversible-edits.mjs`，2026-11-01，学 Grok Bot）：每个 Bot 的提示词写明可以撤回的自己做完，
  对外可见、动钱、撤不回的（以用户身份发消息、发布、在钉钉 / 飞书或网站上审批提交、付款、永久删除）等用户同意：Qiao 的钉钉、飞书工具会自己请求审批，
  别处先用 `ask_user` 问；被拒就停，不换方式。审批条目带上请求方给人看的说明（`display`，来自 `displayReason`）；`callDetail` 多给调用的 `argv`，
  `qiao/approval-rules.js` 据此把连接器的「始终允许」记成单条命令（如 `lark-cli im +messages-send`），不是整个工具。
- **模板建的助手先问清空白**（`ds-bot/qiao/template-edits.mjs`）：用户建的、说明里还有【…】的 Bot 开场不问「做什么」，一次问清空白、
  用 `update_bot` 写回说明，再按说明里的时间 `schedule_create`；说明已填好的说自己做什么并设好时间。主 Bot 建 Bot 时说明按
  职责 / 什么时候做 / 步骤 / 交付 / 规则 分段写。
- **隔夜回来先判断要不要开新的一段**（`ds-bot/qiao/away.js`）：上游只在上下文接近检查线时请上下文管家决定；Qiao 另在
  一轮的第一步判断：上一轮结束在更早的一天且已过 4 小时以上、这一段自上次整理后长了检查线的 1/8 以上时，带上离开的小时数
  和这条新消息请管家决定。它说 `switch` 就带着这条消息切到新的一段，说 `compact` 或没答上来就照常继续（不压缩）。接线是
  `build-qiao.mjs` 对 `parts.js` 的 `askSteward` 与 `agent/pre-step` 的替换。
- **确认卡片的「始终允许」**（`ds-bot/qiao/approval-rules.js`）：dsh 的确认只放行这一次；点「始终允许」把规则按助手存进
  `qiao-approval-rules.json`，以后同一助手的同类请求在卡片出现前就放行。命令按「程序 + 子命令」匹配，带 `; | & $ ( ) < >`
  或换行的命令不存也不放行；其他工具按名字和要的沙箱权限匹配。接口：`approval-answer` 的 `always`、`approval-rules`、
  `approval-rule-remove`；`work.approvals` 的条目带 `always`（点了会存的规则）。
- **协作逻辑从提示词下沉到宿主**（2026-11-04，Bot 设计稿 §21；接线都在 `qiao/host-logic-edits.mjs`）：上游的 `src/host/prompt.js`
  不再进产物，换成 Qiao 自己的 `qiao/prompt.js`；原来那 50 条规则（约 2.4 万字符，每次调用都带）里，宿主知道的事实改由宿主说或宿主做，
  只在某种轮次才用到的规则改在那一轮说：
  - **系统提示**（`qiao/prompt.js`）：按位置分三种——主 Bot 的私聊、其他 Bot 的私聊、Bot 在群里的会话——只留每一轮都成立的 13 条
    （主 Bot 私聊约 3400 字符，其他 Bot 约 1900）。原来散在各个 `*-edits.mjs` 里对 `prompt.js` 的改写都删了。
  - **每一轮开头的说明**（`qiao/turn-guide.js`）：第一步时宿主写明这一轮写的话给谁看（用户 / 派活的那个 Bot / 都不看），再附上这类轮次的几条规则
    （用户开的、别的 Bot 的请求、回复、定时任务……），同一会话 12 轮内说过的不再重复。用户点了团队成员的名字、只发图片时才带对应的那句。
    同一处还决定哪些轮次用户看不到（`rt.qiaoHiddenTurn`，接在 `turns.js` 标交流轮的地方），以及工具用后的提醒（搜索失败、给有项目群的成员发私信）。
  - **回给 Bot 的答复只取最后一条**（`qiao/answer.js`）：上游把一轮写的每句都拼进答复，「我先看看」也进去了；现在是最后一条，加上它之前 200 字以上的。
  - **用户交代的一件事是一件根活**（`qiao/flow.js`）：用户开的一轮第一次派活时开一件根活，派出去的都挂在它下面；还有别的没回来时，
    回复开的每一轮都先不给用户看；一轮结束时如果没再派活（外面没有这件事的活了），这一轮才亮出来作为汇报（`rt.qiaoPublishItems` 把它的条目补推给页面），
    再派了下一棒的就一直不显示——接力式的活（写→审→改）只在最后汇报一次。根活之后关上。`message_bot` 加了 `after`（等那个 Bot 这件事的答复回来再送，附上它）
    和 `ask`；替主 Bot 干活的 Bot 给同一件事上的另一个 Bot 发修改，不发过去，而是随它的答复交给主 Bot。`work.tasks` 给 Bot 页面画状态卡。
  - **文件归属与自动交文件**（`qiao/turn-files.js`）：一个 Bot 正在跑的那一轮、或那一轮所做的活还没关时，它写过的文件别的 Bot 写不了
    （`tools/pre-execute` 拒绝，说清是谁在改、该怎么做）；用户看得到的一轮写了交付类文件却没 `present`，结束时宿主替它交出，
    汇报根活的那一轮连同各个 Bot 为这件事写的文件一起交出。shell 命令写的文件只认得命令里出现的 Office 文件和 PDF。
  - **群定稿**（`qiao/group-final.js`，工具 `finalize_group`）：管理员（或主 Bot）定稿后，成员写的照样发，但 @ 谁都不叫；管理员再 @、管理员发帖或用户说话就重新打开。
  - **停**（`qiao/stop.js`）：主 Bot 只有一个 `stop`（就是带 stop 的 `drop_queued`，`keep_running` 时只撤排着的）；Bot 页面的「全部停下」走 `api/bot` 的 `stop-all`，
    宿主停掉所有助手（主 Bot、私人助手也停）和群，撤下排着的活，给主 Bot 留一条下一步才读到的说明，不叫醒谁。
  - **工具按角色给**（`qiao/tool-scope.js`）：主 Bot 不再看到 `stop_bot`、`stop_group`、`drop_queued`；其他 Bot 不再看到主 Bot 专用的工具，
    不是哪个群的管理员时也看不到 `update_group`、`finalize_group`；Bot 在群里的会话看不到 `ask_user`（`show_view` 是每个会话单独注册的，限制不了，留着）；谁都看不到 `group_relay`、`exit_plan_mode`。工具仍注册着。
  - **起名和说明**（`qiao/naming.js`）：名字由宿主从名字池挑一个不重名的，只有用户在这件事里亲口写了的名字才照用（实测去掉提示词里那条后，模型起的是「顾析」「严真」这种带职务的名字）；说明可以拆成 duty、when、steps、deliver、rules，宿主按用户的语言写成分段。
  - **说了问过就要真问过**（`qiao/claims.js`）：用户看得到的一轮结束时，文字里说问过某个 Bot、或某个 Bot 说了什么，而这一轮没给它发消息、最近也没收到它的回复，
    再给一轮让它更正（说对了就什么都不写）。只是提醒，不拦。
  - 测试：`qiao/host-logic.test.mjs`（对构建产物跑）。
- **聊天里用户消息只显示用户自己的话**（`ds-bot/qiao/im-text.js` 的 `shownUserText`，用在助手聊天与群聊记录）：IM 机器人
  （qiao-im）转来的消息里夹着只给模型看的 `<dsh_im_…>` 块（来源、存进工作区的文件清单、只发附件时的说明），聊天里去掉，
  文件清单换成「📎 文件名」。
- **主助理建的助手不再打招呼问从哪开始**（`ds-bot/qiao/first-task-edits.mjs`，改写 `roster.js`、`tools.js`、`prompt.js`）：
  `create_bot` 多了 `task`。主助理为手头的活建助手时把活放进去，新助手的第一轮就是这件事（照 `message_bot` 派活，
  答复回到主助理，主助理自己的活等它答完），没有开场白；没带 `task` 时只用一句话介绍自己会做什么，不提问、不给选项。
  主助理的提示词改成用 `task` 交代，不再建完另发 `message_bot`。用户自己建的助手照旧打招呼。
  什么时候交出去（2026-11-01）：上游只在「值得长期设专人」时才建助手，主助理接到一份 PPT 就自己闷头做了 6 分钟。
  现在：快的事（回答、拍板、简单查一下）自己做；产出文件、跨多个来源的调研、要干好几分钟的活交给助手——现成合适的，
  或新建一个职责以后还用得上的；只有用户明说让它自己做、或交接比自己做还费事时才自己做。
  主动建群（2026-11-01）：上游给了主助理建群的工具，却没说什么时候用，多个助手的活都一对一经它转手。现在两个以上助手
  要用彼此的成果（找资料→做成品→校对）、或要跑好几轮好几天的项目，主助理自己建群：它当管理员、管理员模式，群名用这件事，
  公告写目标、交付物、截止、分工和共用文件夹，用 `post_to_group` @ 各人开工，一句话告诉用户；同一件事已有群就接着用；
  只要一个助手的活照旧一对一。
- **对方干活时插进去的消息，用这件活的回复一起答**（`ds-bot/qiao/steer-fold.js`，改写 `turns.js`、`delivery.js`、`prompt.js`）：
  上游把干活中途收到的请求在活干完后原样再发一遍，让对方单独开一轮回答。插消息的如果就是派这件活的那个助手，活里已经做了，
  多出的那轮只是核对，回复还会晚到、被当成对更新消息的回复（2026-10-31 陆离和小巧那次）。现在这几条用这件活的回复一起答，
  不再重发，它们对应的 work 直接撤掉；别的助手插进来的照旧。回复标签带上它回的是哪条：
  `[Reply from 陆离 · answers your message "…" and the 2 messages you sent while it worked on it: "…"; "…"]`。
  提示词：干活的一方在最终回复里一并交代；收回复的一方按标签对号，回的是旧消息不代表新消息漏了，别重发；主助理要自己接手已派出的活，先 `stop_bot`。
- **归档已删团队的会话**（`ds-bot/qiao/retired-sessions.js`，2026-11-01）：Qiao 的 `scripts/reset-bot-team.sh` 在 Qiao 退出时删掉团队目录，
  但助手和群聊的 dsh 会话只能由运行中的宿主改，留着会出现在 Agent 模式的「未分组」里。脚本把它们写进新团队目录的
  `qiao-retired.json`；宿主下次启动时用 `workspaceRegistry.archiveSession` 逐个归档（和删除助手一样），失败的留到下次，
  连续三次失败就放弃并记警告；当前团队在用的会话不动。
- **Agent 模式只列用户自己的会话**（`ds-bot/qiao/agent-separation.js`，2026-11-01）：每个助手、群聊、聊天的每一段、成员在群里的会话
  都是 dsh 会话，dsh 会把它们全发给页面（`session.list`、搜索、工作区列表、实时状态流、`api-session/*` 事件）。以前 Qiao 的页面按记下的名单藏，
  新开的一段要等团队重读才藏得住，显示出来的工作区里也还列着助手的会话。现在在宿主上拦：dsh 在 Remote 调用里对列表的每一项问
  `remoteAccess.allows({ kind, id })`（对 owner 一律放行），这里包一层，助手的会话、只有助手会话的工作区（或团队自己的文件夹、还空着时）答「不行」；
  `typertGateway.broadcastRemoteEvent` 丢掉助手会话的 `api-session/added|status|activity|error`（`removed` 照发）。宿主内部的调用（DS-Bot 自己的用量统计）
  不是 Remote 调用，照样看得到全部。哪些会话是团队的：`roster.js` 的 `createSession` 改成经 `rt.makeBotSession` 建（AsyncLocalStorage 标记），
  dsh 一建出来（`session/created`，比推给页面早）就记下；助手会话派生的子会话也算；启动时认领 `state.json`、`qiao-ui.json` 的 `hide`、
  `qiao-retired.json` 里的会话。名单存在 `qiao-bot-sessions.json`，只增不减，删掉的助手的会话也不会回到 Agent 模式。团队的「DSH Agent」
  （`state.agents`）是普通 dsh 会话，不算。没有团队的用户不会因此多出团队目录。
- **主 Bot 撤下已经派出去的活**（`ds-bot/qiao/drop-queued.js`，工具 `drop_queued`，2026-11-01）：`stop_bot` 只停当前这一轮（dsh 的收件箱随这一轮清掉），
  DS-Bot 自己记着的活还在：交给它的 work（`state.works`）等着它转出去的那部分，那部分的结果一回来它就接着干；这一轮里读到的请求，轮结束后又交回给它；
  群在发言轮数上限停下时挂起的点名（`room.paused`）要有人点「继续」才走，停了也还在。`stop_bot` 还拒绝停一个没在跑的助手，所以空闲助手排着的活清不掉。
  `drop_queued` 指定一个助手、一个群或 `everyone`：助手收件箱里团队发来的请求、回复、群对它发言的回复（用户自己发的、资料更新、换段交接不动），
  交给它的 work 和它为这些 work 转出去的部分（还在别的助手收件箱里的那条请求一并撤掉），这一轮里读到、等着交回的请求；群里挂起的点名（写一行不点名的说明）。
  `stop` 时连正在跑的也停，不叫醒谁来确认。等着被撤请求的助手（调用的主 Bot 除外）收到一次说明。之后为被撤的活回来的东西（晚到的回复、轮后交回的结果和请求）
  在 `rt.deliver` 外层丢掉，撤下的活不会再把谁叫醒。私人助手和 `stop_bot` 一样对别的助手关着（`privacy.js` 的同一处）；`everyone` 跳过私人助手和调用者自己。
  主 Bot 提示词：用户叫停已派出去的活时用 `drop_queued`，要停当前的加 `stop`；`stop_bot` 只停这一轮，排着的活之后还会跑。
- 包名 `qiao-ds-bot`，插件名仍是 `ds-bot`。
- **视图卡片的网页插件 `dsh-qiao-deep-view`**（`dist/qiao/deep-view`）：`ds-bot/qiao/deep-view-client.mjs` 加上
  `deep-view/react`，打成一个 dsh 网页模块（React 由页面提供），注册到 Bot 页面声明的插槽 `qiao.bot.view`。
  卡片就是 deep-view 自己的组件和样式，没有改；只加了一行让卡片在 Qiao 的气泡里占满宽度。

对上游源码的改动只有 `ds-bot/package.json` 的两条脚本和 `.gitignore` 的一行；构建时的修改都列在 `build-qiao.mjs` 的 `EDITS` 里；Qiao 的东西都在
`ds-bot/qiao/` 和 `ds-bot/scripts/build-qiao.mjs`。

