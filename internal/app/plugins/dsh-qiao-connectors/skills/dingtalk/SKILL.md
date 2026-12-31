---
name: dingtalk
description: 钉钉：通过 dingtalk_cli（官方 dws）使用钉钉的日程与会议室、待办、群聊与机器人、通讯录、文档、钉盘、知识库、AI 表格、邮箱、AI 听记、审批、考勤、日志、白板、AI 搜问和事件监听等功能。用户提到钉钉或这些功能，或给出 alidocs.dingtalk.com 等钉钉链接时，先加载本技能，再按索引用 oa_guide 读对应子指南。用户明说「打开钉钉」、要你在钉钉应用的界面里操作时，不用本技能，直接操作界面。
---

# 钉钉

## Qiao 的规则

- 在回复里把这项集成称为「钉钉连接器」。用 `dingtalk_cli` 运行 `dws`：`args` 是 `dws` 之后的参数，逐个放进数组，不经 shell；工具会补上本工作区连接的组织（`--profile`）。不要在终端（Bash）里直接调 `dws`，不要另装、升级 `dws`（`dws upgrade`、npm、安装脚本），也不要运行 `dws skill setup`。
- 本节与子指南冲突时以本节为准。子指南里写的 `dws …` 命令，去掉开头的 `dws` 放进 `args`；子指南里的脚本（`scripts/…`）Qiao 没有带，按脚本要做的事改用 `dws` 命令完成。
- 已连接的账号和组织写在系统提示词「企业 OA」一节。工具不存在、或 `["auth", "status", "--format", "json"]` 返回 `authenticated: false`、或命令明确提示登录失效时，请用户在左侧栏「扩展」页的「连接」里连接钉钉，不要自己运行 `auth login` / `auth logout`。
- 提示组织尚未开启 CLI 数据访问权限时，告诉用户需要组织管理员在钉钉开发者后台开启 CLI 访问，也可以在授权页向管理员申请；不要反复重试。
- 会改动数据的命令（发消息、审批、建改删日程待办文档表格等）工具会先请用户批准，批准卡上就是这条命令；子指南要求的 `--yes` 等确认参数，在用户同意之后再加。用户没批准就停下，说明哪件事没做成、问要怎么办，不要换命令或别的工具去做同一件事。
- 不要索取或输出 token、refresh token、Client Secret 等凭据。

## 子指南索引

- `dingtalk-shared`：全局执行契约和跨产品导航；泛称钉钉、跨产品编排、需要判断链接类型或产品边界不清时先读。
- `dingtalk-calendar`：日程、会议室、闲忙和参会人；视频会议的发起和会中控制见 `dingtalk-misc`。
- `dingtalk-todo`：待办的创建、指派、完成、查询和循环待办。
- `dingtalk-chat`：群聊与消息的收发和搜索、建群和群管理、机器人和 Webhook、群文件。
- `dingtalk-contact`：通讯录精确查询：按 userId 查详情、部门和职位，按完整手机号反查用户；按姓名模糊找人见 `dingtalk-aisearch`。
- `dingtalk-aisearch`：AI 搜问：按语义找人，按主题或行为跨来源检索。
- `dingtalk-doc`：钉钉在线文档的查找、读写、块、评论、附件、导入导出、版本、模板、权限和分享。
- `dingtalk-drive`：钉盘与文档空间中的文件：查找、最近文档、上传下载、移动、重命名、删除、权限，以及与本地文件夹同步。
- `dingtalk-wiki`：知识库与空间：创建、查找、成员、库内节点组织和动态。
- `dingtalk-aitable`：AI 表格（多维表）：建表、记录与字段、筛选排序和公式、导入导出、仪表盘和数据同步。
- `dingtalk-mail`：钉钉邮箱的收发、搜索、回复、转发和附件。
- `dingtalk-minutes`：AI 听记：摘要、逐字稿、行动项、录音、思维导图和分享权限。
- `dingtalk-event`：个人消息、审批、通话邀请、待办和互动卡片等事件的长连接监听。
- `dingtalk-aicard`：离线创建、编辑和校验钉钉 AI 卡片（A2UI）JSON。
- `dingtalk-tag`：数字员工的创建、查询、修改、发布和删除。
- `dingtalk-misc`：低频产品合集：审批、智能合同、考勤、直播、DING 消息、开放平台、Agoal 目标、日志周报、电子表格、白板、技能市场、组织大脑、Markdown 和 HTML 文件、行为授权和多组织 profile。

## 打开子指南

- 子指南不是独立的 skill，不要用 skill 工具加载，也不要找文件路径：用 `oa_guide`，`app` 填 `dingtalk`，`name` 填子指南名字（读它的 SKILL.md）。
- 子指南正文按名字提到的技能（例如「走 dingtalk-misc」「先读取 dingtalk-shared」）同样用 `oa_guide` 打开。
- 子指南中的相对路径（例如 `references/...`、`../dingtalk-shared/SKILL.md`）原样填进 `path`，`name` 保持当前子指南：它相对当前子指南自己的目录。

## Qiao 实测的补充

- 考勤：`attendance record get` 实测总是返回空，不要用它判断有没有打卡；用 `attendance +check-result`（打卡结论）、`+check-record`（打卡流水）。
- AI 表格：`+base-list` 只列最近访问过的，常为空，找表用 `aitable base search`。
