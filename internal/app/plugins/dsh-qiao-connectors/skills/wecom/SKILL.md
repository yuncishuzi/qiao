---
name: wecom
description: 企业微信：通过 wecom_cli（官方 wecom-cli）使用企业微信的通讯录、消息、日程、在线会议、待办、邮件、微盘、文档、在线表格、智能表格、智能文档和 PPT。用户提到企业微信或这些功能，或给出 doc.weixin.qq.com、drive.weixin.qq.com 链接时，先加载本技能，再按索引用 oa_guide 读对应子指南。用户明说「打开企业微信」、要你在企业微信应用的界面里操作时，不用本技能，直接操作界面。
---

# 企业微信

## Qiao 的规则

- 在回复里把这项集成称为「企业微信连接器」。用 `wecom_cli` 运行 `wecom-cli`：`args` 是 `wecom-cli` 之后的参数，逐个放进数组，不经 shell。不要在终端（Bash）里直接调 `wecom-cli`，不要执行 `npm install -g @wecom/cli` 或用别的方式另装、升级。
- wecom-cli 以用户扫码绑定的企业微信智能机器人的身份办事：发消息只能发给机器人最近对话过的单聊、群聊。
- 首次运行业务命令前，先用 `oa_guide` 读 `wecomcli-shared` 并按它检查授权。本节与该子指南冲突时以本节为准：它 Step 1 的版本检查和安装跳过（Qiao 已装好钉住的版本）；它 Step 3 的初始化改为下一条。
- 未授权（`["auth", "show", "--status"]` 输出 `unauthorized`）或工具不存在时，请用户在左侧栏「扩展」页的「连接」里连接企业微信并扫码；用户完成后重新检查。不要自己运行 `auth init`。
- 命令返回 `errcode` 853004（`cli token expired`）时先原样重跑一次同一条命令；重跑仍是 853004，才请用户在「连接」里重新连接。不要向用户转述返回里的 `help_message`。
- 会改动数据的命令（发消息、建改删文档待办日程会议、上传等）工具会先请用户批准，批准卡上就是这条命令。用户没批准就停下，说明哪件事没做成、问要怎么办，不要换命令或别的工具去做同一件事。
- 不要索取或输出 Bot Secret、token 等凭据。

## 子指南索引

- `wecomcli-shared`：授权检查和所有子指南共用的输出约束（ID 类字段不外露）；首次运行 `wecom-cli` 业务命令前先读。
- `wecomcli-contact`：按姓名、拼音、英文名或别名搜索通讯录，查询 userid、部门和职务。
- `wecomcli-message`：查询可以发消息的会话，向单聊或群聊发送文本、Markdown、图片、文件、语音或视频。
- `wecomcli-calendar`：不含在线会议链接的日程、会议室预订和查忙闲；用户只说「开会」「约个会」时，先按本指南或 `wecomcli-meeting` 的消歧流程追问，不要直接创建。
- `wecomcli-meeting`：含会议号或入会链接的在线会议的创建、查询、纪要、转写、更新和取消；消歧规则同上。
- `wecomcli-todo`：待办的创建、完成、查询筛选和修改。
- `wecomcli-email`：邮件的收发、搜索和详情；只有用户明确提到邮箱或邮件时，才用它发送日程或会议邀请。
- `wecomcli-disk`：微盘（网盘、共享空间）中文件的列出、搜索、元信息、位置、上传、下载和重命名；在线文档的内容读写交给对应的文档子指南。
- `wecomcli-media`：按 media_id 下载媒体文件，或上传本地文件换取 media_id；只搬运文件，不解析内容。
- `wecomcli-doc-manage`：各类文档的搜索（含最近浏览）、改名、成员权限和加入规则。
- `wecomcli-smartpage`：智能文档；用户只说「文档」「新建文档」「整理成文档」等未指定类型时使用，也负责把 .md 导入为文档。
- `wecomcli-doc`：doc 文档；仅当用户明确说 doc、docx、word、在线文档或 office 文档，或给出 `doc.weixin.qq.com/doc/` 链接时使用。
- `wecomcli-smartsheet`：智能表格的记录、字段、视图、图表和样式；用户没有明确说「在线表格」时默认使用。
- `wecomcli-sheet`：在线表格；用户明确说「在线表格」或「excel 表格」、要导入 CSV 或 Excel，或给出 `doc.weixin.qq.com/sheet/` 链接时使用。
- `wecomcli-pptx`：生成、编辑在线 PPT，或把本地 .ppt、.pptx 导入为在线文档；只读取本地 PPT 内容时改用 `wecomcli-media`。

## 打开子指南

- 子指南不是独立的 skill，不要用 skill 工具加载，也不要找文件路径：用 `oa_guide`，`app` 填 `wecom`，`name` 填子指南名字（读它的 SKILL.md）。
- 子指南正文按名字提到的技能（例如「wecomcli-shared 技能」「改用 wecomcli-meeting 技能」）同样用 `oa_guide` 打开。
- 子指南中的相对路径（例如 `references/...`、`../wecomcli-calendar/...`）原样填进 `path`，`name` 保持当前子指南：它相对当前子指南自己的目录。
