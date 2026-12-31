# qiao-bot

Qiao「Bot 模式」的后端：常驻的助手团队、群聊、消息接力、记忆、定时任务、密钥、长对话分段，以及 Office 工具。页面在 Qiao 自己的插件 `dsh-qiao-bot` 里，两边只通过 `POST api/bot` 和 `api/bot/feed` 通信。设计稿是知识库仓库的 `docs/superpowers/specs/2026-10-30-qiao-bot-mode-design.md`。

## 来源与许可

本插件源自 [DS-Bot](https://github.com/Fei2411/DS-Bot) 0.2.4（Apache-2.0），并已为 Qiao 修改。这一节就是 Apache-2.0 第 4 条要求的「已修改」声明。

- Qiao 新写和修改的部分按 AGPL-3.0，见 `LICENSE-QIAO.md`。
- `LICENSE`、`NOTICE` 是 DS-Bot 的原件；`THIRD_PARTY_NOTICES.md` 列出随附的第三方代码（deep-view、@xmldom/xmldom）。
- `src/` 下的文件来自 DS-Bot，其中有改动的已按下文改过，`qiao/` 下的是 Qiao 自己写的。
- 2026-10-30 至 11-04 期间，Qiao 维护一个 DS-Bot 的 fork，靠构建时替换字符串来改上游代码。那时的改动逐条记在 `HISTORY.md`。
- 2026-11-04 起不再跟随上游：替换都写进了源码，代码搬进 Qiao 仓库，插件改名为 `qiao-bot`。上游以后有值得要的修复，读它的更新记录后手工移植。

## 和 DS-Bot 0.2.4 相比

- **只有宿主端**。DS-Bot 自己的页面、桌面 app、手机端、联网搜索插件和 bundle patch 都不在这里。
- **去掉了 Qiao 用不到的模块**：
  - DS-Bot 自带的 Bot 浏览器（`browser.js`、`browser-plugins.js`、`browser/`）——Qiao 用自己的内置浏览器；
  - 自更新与 DSH 更新检查（`update.js`、`dsh-update.js`）；
  - GitHub 连接器（`connectors.js`）；
  - 照片头像库（`avatar-library.js`）——Qiao 用自己的巧仔头像（`qiao/pfp/`：引擎 pfp.js 在页面里画成会动的，24 个预设在 presets.json；`qiao/avatar-presets.js`），存成 avatar.pfp；没有头像的助手按团队算出一个队友没在用的预设，预设用完了就随机生成（seed=N），都不写进 state.json；老版本存下的 botpfp 图片（没有授权，指纹在 `qiao/pfp/retired.json`）不再显示；
  - 旁聊（`side.js`）；
  - 团队里的普通 DSH Agent（`agents.js`）；
  - 思考时长接口（`thinking.js`）。
  - 模型服务商配置（`providers.js`，2026-12-08）——自己的模型服务在 设置 → 自定义模型；
  - DS-Bot 页面才用的接口（2026-12-08）：`run-stats`、`file-text`、`btw-delete`、`private-release`、`diagnostics`（报到 GitHub 的诊断报告）、`diagnostics-log`、对外的 `bot-capability`（宿主内部照用）。

  这些模块对应的 `api/bot` 接口也一并删了。`state.json` 里遗留的对应字段读得进来，不再使用。
- **品牌**：用户看得到的「DS Bot」「DeepSeek Harness」改成 Qiao，主 Bot 默认叫「小巧」。
- **系统提示是 Qiao 自己的**（`qiao/prompt.js`），协作逻辑由宿主机制保证（Bot 设计稿 §21）：
  - 每一轮开头的说明（`qiao/turn-guide.js`）；
  - 用户交代的事和派出去的活（`qiao/flow.js`）；
  - 文件归属与自动交文件（`qiao/turn-files.js`）；
  - 群定稿（`qiao/group-final.js`）；
  - 停止（`qiao/stop.js`）；
  - 工具按角色给（`qiao/tool-scope.js`）；
  - 起名（`qiao/naming.js`）；
  - 核对「问过某某」（`qiao/claims.js`）。
- **后台学习**（`src/host/learning.js`，2026-11-04 从 DS-Bot 0.2.7 移植，带上游 bfd2f89、8c635eb 两处修复）：较长的工作之后、团队空闲时，用这个助手的模型回看对话，提议存成技能或更新项目的 AGENTS.md。提议都由主 Bot 带到它的私聊里（`dsh-qiao-bot` 的 `learningFor`），用户采用才写进去。
- **2026-11-04 从上游手工移植的修复**（DS-Bot 0.2.5–0.2.7）：
  - Bot 不开 dsh 的子代理和工作流（c9b600a，在 `qiao/tool-scope.js`）；
  - 回忆找连写的中文词（#755），记忆复盘不打转（#750），模型路线坏了换能用的（#765），会话先建索引再解析（#761）；
  - 长对话分段不陷入循环（#748），Bot 之间的消息挺过重启和投递失败（#752），两个 dsh 共用数据时不互相覆盖（#774），用量统计不漏算（#767）；
  - 群里转发工具缺失时说出来（#840 的一部分）；
  - 群聊引擎（#746、dbf4c4b）：一条消息 @ 的几个成员同时开工；群聊没有发言轮数上限，只在成员来回道谢、重复 6 次（没用工具）时停下，等用户发话（`qiao/group-pause.js`）。
- **其余 Qiao 的能力**都在 `qiao/` 里，每个文件开头写了它做什么、为什么。主要有：
  - 群聊记录接口、附件；
  - 关于用户的记忆存在知识库；
  - Agent 模式看不到 Bot 的会话；
  - 用户看和改助手的技能（`qiao/skills-view.js`）：通用技能列表、新技能、给 / 去掉一个技能、删技能（删自己学会的同时记进「不用了」，学习不再写回同名的）；
  - 从用户的纠正里学偏好（`qiao/corrections.js`）：宿主标记叫停、退回、改了 Bot 写的文件、撤销、「以后……」这几类时刻，团队空闲时用 Bot 自己的模型复盘；同类再出现一次（或用户说「以后都这样」）才写进记忆，固定的几类设置（思考档位、工作方式、极简建议）同类两次才动，每次写入或改设置在私聊里留一条能撤销的状态，权限类永远不动；
  - 导出记录、审批的「始终允许」、撤不回的事先批准；
  - 对外动作（推送、打 tag、发版、本地提交）：先按用户本人的话判要没要求过（正则快速通道 + 轻模型），拿不准由宿主出「执行 / 先不」卡，完全权限下也出；用户自己说「以后都直接推」时按对象存成长期授权（`qiao/outward.js`，动作由 `dsh-qiao-guard` 认）。出错、认不出一律出卡或拒（目录只在这几种写法里才认：没有 cd；开头是 `cd <绝对路径或 ~ 开头> &&` 串、后面每段也用 `&&` 接、别处不再出现 cd；`git -C` / `--git-dir` / `--work-tree` 带字面路径。命令里有 `$`、trap、GIT_DIR、管道、后台、子 shell、循环、函数、相对路径的 cd，都按认不出处理；超过 8000 字的命令不解析，提到 git 的推送 / tag / 提交或 publish / release / deploy 的整条按认不出出卡。跟进：子 shell 和命令替换里的危险删除，如 `(rm -rf ~)`，main 上原来就不拦，另开一项）；卡、理由、日志、长期授权和宿主补的话里，命令中的密钥（地址里的账号密码、TOKEN / KEY / PASSWORD 一类的值、认证请求头）先打码（`dsh-qiao-guard/lib/redact.js`）；「同一件一张卡」目前只在同一个 task（群里的座位）里成立，主 Bot 私聊和成员座位推同一件仍算两个请求；
  - 进展提醒、活动记录与发布认领、截断续写；
  - 跨设备协作；
  - 看视频时「进行中」那一行显示标题和进度（`qiao/video-progress.js`，进度来自 dsh-qiao-video）。

## 目录

- `index.js`：插件入口，按顺序装各模块。
- `src/host/`：团队、会话、群聊、记忆等宿主模块（源自 DS-Bot）。
- `src/shared/`：前后端共用的 @ 提及规则。
- `src/dsh/`：从 Qiao 启动的 dsh 运行时加载 dsh 的包（Qiao 的插件目录没有 node_modules）。
- `src/office/skills/`：Office 的两个技能。`office.js` 是 Office 命令行的构建产物，源码在 Qiao 的 `scripts/qiao-bot/office/`。
- `qiao/`：Qiao 的模块。
- `vendor/deep-view/core/`：deep-view 的视图校验（`show_view`），原样随附。

## 不能改的名字

下面这些名字和已有数据、其他插件绑在一起，改了就读不到，所以保留 DS-Bot 原来的叫法：

- 数据目录 `DSH_HOME/bot`；
- 启动 patch 里的行 id `bot`；
- 接口 `api/bot`、`api/bot/feed`；
- 技能提供者 `ds-bot-office`；
- 会话消息来源的 kind（如 `ds-bot-time-context`）；
- 日志里的 `ds-bot:` 前缀；
- qiao-im 的绑定错误码 `ds-bot-*`。

## 测试

在 Qiao 仓库根目录用 dsh 运行时的 node 跑（`scripts/dsh-compat.sh` 的 `qiao-bot` 一步也会跑）：

```sh
vendor/dsh/node --test scripts/qiao-bot/*.test.mjs scripts/qiao-bot/upstream/*.test.mjs
```

- `scripts/qiao-bot/*.test.mjs` 是 Qiao 自己的测试。
- `scripts/qiao-bot/upstream/` 是随 DS-Bot 带来的宿主测试，按 Qiao 的行为调整过，调整办法见那里的 README。
- Office 命令行的测试和两份构建产物的生成脚本在 `scripts/qiao-bot/office/`、`scripts/qiao-bot/build/`，要先在 `scripts/qiao-bot` 里 `npm ci`。
