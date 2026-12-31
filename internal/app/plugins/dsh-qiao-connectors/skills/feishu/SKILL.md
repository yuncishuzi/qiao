---
name: feishu
description: 飞书：通过 feishu_cli（官方 lark-cli）使用飞书的文档和知识库、多维表格、电子表格、幻灯片、云空间、消息和群聊、日历、视频会议和妙记、任务、审批、邮箱、通讯录、OKR、考勤和事件。用户提到飞书或这些功能，或给出 feishu.cn、larksuite.com 链接时，先加载本技能，再按索引用 oa_guide 读对应子指南。用户明说「打开飞书」、要你在飞书应用的界面里操作时，不用本技能，直接操作界面。
---

# 飞书

## Qiao 的规则

- 在回复里把这项集成称为「飞书连接器」。用 `feishu_cli` 运行 `lark-cli`：`args` 是 `lark-cli` 之后的参数，逐个放进数组，不经 shell；请求体大时用 `stdin`（配合 `--data -` 之类写法）。不要在终端（Bash）里直接调 `lark-cli`，不要另装 lark-cli 或运行 `lark-cli update`。
- 本节与子指南冲突时以本节为准。子指南里写的 `lark-cli …` 命令，去掉开头的 `lark-cli` 放进 `args`。
- 已连接的账号写在系统提示词「企业 OA」一节。工具不存在、或命令报缺少应用配置 / 未登录时，请用户在左侧栏「扩展」页的「连接」里连接飞书；不要自己运行 `config init`、`auth logout` 或切换应用、profile。
- 默认带 `--as user`（用户身份），除非用户明确要求，不要换成 `--as bot`。成功要同时满足退出码 0 和 JSON 里 `ok` 为 true；失败信息常在 stderr。
- 报缺权限（scope）时：用 `["auth", "login", "--scope", "<缺的权限>", "--no-wait", "--json"]` 拿到授权链接，把链接原样发给用户、请用户授权后回来告诉你；用户回来后再用 `["auth", "login", "--device-code", "<device_code>", "--json"]` 完成。不要在用户看不到链接时空等。
- 会改动数据的命令（发消息、审批、建改删日程待办文档表格等）工具会先请用户批准，批准卡上就是这条命令；退出码 10 / `confirmation_required` 是 CLI 自带的高风险确认，用户同意后再按帮助追加确认参数。用户没批准就停下，说明哪件事没做成、问要怎么办，不要换命令或别的工具去做同一件事。
- 不要索取或输出 App Secret、token 等凭据。

## 子指南索引

- `lark-shared`：lark-cli 的配置与登录：登录状态、用户与机器人身份、业务域权限、缺少的权限、撤销授权和 `_notice` JSON。
- `lark-approval`：审批：列出和处理审批任务、查审批实例、搜索能发起的审批定义、发起原生审批；不是审批的待办见 `lark-task`。
- `lark-attendance`：考勤：只能读本人的打卡记录。
- `lark-base`：多维表格：数据表、字段、记录、视图、统计、公式、表单、仪表盘、工作区、工作流、角色和模板；`/base/` 和 `/app/` 链接用它。
- `lark-calendar`：日历：查看、搜索、创建和修改日程，参与人，忙闲和推荐时间，预订会议室；过去的视频会议见 `lark-meeting`，待办见 `lark-task`。
- `lark-contact`：通讯录：把姓名或邮箱解析成 `open_id`，按 `open_id` 查人，搜索能看到的机器人；部门树要走原生开放接口。
- `lark-doc`：云文档和知识库文档：读、建、改文档，插入或下载图片附件，思维笔记；按文档链接或 token 进入。
- `lark-drive`：云空间：文件和文件夹、上传下载、复制移动删除、元信息、权限、评论、订阅、版本，以及把本地 Word、Markdown、Excel、CSV、PPTX 导入为飞书文档。
- `lark-event`：实时事件：以 NDJSON 订阅和消费消息、审批、任务、会议、妙记和白板事件。
- `lark-im`：消息：发送和回复消息、搜索聊天记录、管理群和群成员、收发图片和文件、表情回复、加急、消息卡片。
- `lark-mail`：邮箱：起草、发送、回复、转发、读和搜索邮件，管理文件夹、标签、邮件联系人和收信规则。
- `lark-markdown`：飞书里的 Markdown 文件：查看、新建、上传、编辑，与本地草稿比较。
- `lark-meeting`：视频会议：会议记录和纪要、逐字稿等产物，妙记搜索、上传、下载和编辑，会中内容和会中聊天；预约、忙闲和会议室见 `lark-calendar`。
- `lark-okr`：OKR：周期、目标、关键结果、对齐、指标和进展记录。
- `lark-openapi-explorer`：原生开放接口：没有别的子指南或封装好的命令可用时，查找并调用 CLI 没封装的接口。
- `lark-sheets`：电子表格：建表、改结构、单元格、公式、样式、图表、透视表、条件格式、筛选，Excel / CSV 导入导出；多维表格见 `lark-base`。
- `lark-slides`：幻灯片：新建演示文稿、读内容、增删改页面；文档里的白板见 `lark-whiteboard`。
- `lark-task`：任务：建改任务和状态、子任务、任务清单、负责人、附件。
- `lark-whiteboard`：文档里的白板：导出为图片或节点，按多种格式更新内容。
- `lark-wiki`：知识库：知识空间、成员、节点层级和整理；`/wiki/` 链接用它，文档内容见 `lark-doc`。
- `lark-workflow-meeting-summary`：把一段日期内的会议纪要汇总成结构化报告。
- `lark-workflow-standup-report`：把日程和未完成任务合成一天或一周的小结。
- `lark-minutes`、`lark-note`、`lark-vc`、`lark-vc-agent`：都转到 `lark-meeting`，只在用户或配置点名时打开。
- `lark-apps`、`lark-skill-maker`：妙搭应用开发与托管、自定义 lark-cli 技能，只在用户明确要做这类事时打开。

上面的列表照 lark-cli 1.0.101；不确定有没有某个子指南时，用 `feishu_cli` 跑 `["skills", "list"]`。

## 打开子指南

- 子指南编在 lark-cli 里，不是 skill，不要用 skill 工具加载：用 `oa_guide`，`app` 填 `feishu`，`name` 填子指南名字（读它的 SKILL.md）。
- 子指南里提到的文件（例如 `references/...`）原样填进 `path`；提到别的子指南的文件（例如 `../lark-foo/...`）也原样填进 `path`，或把 `name` 换成 `lark-foo`、`path` 填后面的部分。

## Qiao 实测的补充

- **考勤只能查本人**：用户身份下查别人的考勤不会报错，而是静默返回本人的数据。查到的记录要核对 `user_id` / `employee_name` 是不是要查的那个人，不是就如实说查不了，绝不能把本人的数据当成同事的。
- 多维表格的知识库链接（`/wiki/…`）要先 `base +url-resolve` 拿到 base_token。
