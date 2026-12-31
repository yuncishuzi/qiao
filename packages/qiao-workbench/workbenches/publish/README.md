# 自媒体分发工作台（publish）

用户导入成片或一组图片，Bot 优化标题、描述、话题、封面并按各平台要求改好；用户在右栏看、改、勾平台，点「发布」确认一次，Bot 用侧栏浏览器逐个平台发出去（抖音、小红书、视频号、快手、B站）。

- 设计：knowledge-base `docs/superpowers/specs/2026-12-10-qiao-publish-workbench-design.md`，样式稿 `design/qiao-publish-workbench/index.html`
- 界面：`ui/`，静态页面，框架放在沙箱 iframe 里，经桥（`Workbench.connect()`）读写项目文件；组件全是 qiao-ui（客户端带的那份，`__qiao/qiao-ui/`）
  - `platforms.js` 各平台的字数、张数、封面比例、可见范围（界面和 Bot 共用）
  - `model.js` publish.json 的读法和改法（纯函数，测试也用）
  - `app.js` 页面
- 动作（`workbench.json` 的 `actions`，框架校验参数、画确认卡、发给 Bot）：`optimize`、`publish`（要确认，确认后发一批批准给浏览器的发布确认）、`retry`
- Bot 怎么用：见 SKILL.md；发布本身用 Qiao 内置的 social-publish 技能
- `kind.js`：只让 Bot 的命令行里有 ffmpeg（抽帧、加字、裁封面），没有 `open`
- 依赖：Qiao 客户端的工作台框架 3（沙箱页面、桥、动作）、dsh-qiao-video（ffmpeg、看片工具）
