---
name: tencent-meeting
description: 腾讯会议：通过 tmeet_cli（官方 tmeet）使用腾讯会议的会议创建与查询、受邀者管理、录制与转写、智能纪要和元宝纪要、会议报告、会中控制和事件订阅。用户提到腾讯会议、会议号、会议录制或纪要时，先加载本技能，再用 oa_guide 读 tmeet-skill 子指南。用户明说「打开腾讯会议」、要你在腾讯会议应用的界面里操作时，不用本技能，直接操作界面。
---

# 腾讯会议

## Qiao 的规则

- 在回复里把这项集成称为「腾讯会议连接器」。用 `tmeet_cli` 运行 `tmeet`：`args` 是 `tmeet` 之后的参数，逐个放进数组，不经 shell。不要在终端（Bash）里直接调 `tmeet`，不要执行 `npm install -g @tencentcloud/tmeet` 或用别的方式另装、升级。
- 首次运行 `tmeet` 业务命令前，先用 `oa_guide` 读 `tmeet-skill`。本节与该子指南冲突时以本节为准：跳过它的安装检查和 `command not found` 的安装处理；跳过运行 `scripts/agent_init.py` 之类脚本的要求，Qiao 不带这些脚本，`tmeet` 不依赖它们。
- 命令提示未登录或需要重新登录（例如 `user config is empty`、`user identity expired`、`refresh token failed`）或工具不存在时，请用户在左侧栏「扩展」页的「连接」里连接腾讯会议；用户完成后再继续。不要自己运行 `auth login` / `auth logout`。
- 会改动数据的命令（预约、修改、取消会议，改受邀者，呼叫、踢人，设置录制共享等）工具会先请用户批准，批准卡上就是这条命令；子指南「写操作确认」要说明的影响，在执行前先用一两句话讲给用户。用户没批准就停下，说明哪件事没做成、问要怎么办，不要换命令或别的工具去做同一件事。
- 子指南的「自动反馈」会把问题报给腾讯会议：先给用户看要报的内容、得到明确同意再报。
- 不要索取或输出 AccessToken、RefreshToken 等凭据。

## 子指南索引

- `tmeet-skill`：腾讯会议官方 CLI 的使用说明，涵盖全部命令、查询命令的选择准则、安全规则、需要用户二次确认的操作和常见错误；首次运行 `tmeet` 业务命令前先读。会议、录制、报告、通讯录、会中控制、纪要、应用信息、事件和问题排查各模块的参数与示例在它的 `references/` 和 `scenes/` 中。

## 打开子指南

- 子指南不是独立的 skill，不要用 skill 工具加载，也不要找文件路径：用 `oa_guide`，`app` 填 `tmeet`，`name` 填 `tmeet-skill`。
- 子指南中的相对路径（例如 `references/tmeet-meeting.md`、`scenes/response-format.md`）原样填进 `path`。
