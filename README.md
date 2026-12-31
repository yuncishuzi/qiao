# Qiao

**简体中文** · [English](README.en.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

**官网：[qiao.bot](https://qiao.bot)** · 国内 [qiao.iyunci.cn](https://qiao.iyunci.cn)

在自己电脑上运行的 AI 助手：一个能长期带着用的助手团队，能操作电脑上的软件，随时按键说话就能吩咐。

> **双重许可。** 开源按 [AGPL-3.0](LICENSE)：免费使用，保留署名；修改后分发或联网提供服务，须按同一许可公开源码。闭源使用、闭源售卖或不公开源码的 SaaS，需要[商业授权](COMMERCIAL_LICENSE.md)。中文说明见 [LICENSE.zh-CN.md](LICENSE.zh-CN.md)。

这是 Qiao 的社区版，不需要账号，也不连 Qiao 的云端。模型用你自己的服务。

## 有什么

- **助手团队**：常驻的助手、群聊、定时任务。
- **记忆**：存在本机，断网也能用；助手和任务模式用同一份。无痕项目里不看也不记。
- **电脑操作**：看屏幕、点按钮、填内容，操作 Mac 上的软件（Windows 还在开发，见下面）。
- **快捷输入**：按一下快捷键，说话或打字，就能吩咐一件事。
- **文档**：Word、PowerPoint、Excel 的生成、修改和预览。
- **工作台**：剪辑、发布等专门的界面（`packages/qiao-workbench`）。
- **其他**：内置浏览器、日程、IM 机器人（微信、飞书、钉钉、企业微信、QQ）、备份恢复、跨会话搜索。

### 社区版和商业版

| | 社区版（本仓库） | 商业版 |
|---|---|---|
| 助手、记忆、文档 | 有 | 有 |
| 知识库 | 没有 | 有 |
| 手机 App | 没有 | 有 |
| 指挥另一台电脑 | 没有 | 有 |
| 云电脑 | 没有 | 有（按套餐） |
| AI 画图、改图 | 没有 | 有（付费套餐） |
| 团队共用助手和技能 | 没有 | 有 |
| 私有化部署 | 没有 | 可以谈 |

商业版见 [qiao.bot](https://qiao.bot)（国内 [qiao.iyunci.cn](https://qiao.iyunci.cn)）。

## 安装

到 [Releases](../../releases/latest) 下载：

| 电脑 | 文件 |
|---|---|
| Mac（Apple 芯片） | `qiao-darwin-arm64.dmg` |
| Mac（Intel 芯片） | `qiao-darwin-amd64.dmg` |
| Windows（x64，测试版） | `Qiao-Setup-<版本>.exe` |
| Windows（ARM，测试版） | `Qiao-Setup-<版本>-arm64.exe` |

支持 macOS 13.5 及以上、Windows 10 及以上。

- 第一次打开会从 GitHub 下载运行时和 Office 组件（约 160 MB），之后断网也能打开。GitHub 连不上时，先打开代理软件的「系统代理」再点重试，应用会跟着系统代理走。
- Mac 安装包已签名并通过 Apple 公证。Windows 安装包还没有签名，系统拦下时点「更多信息」→「仍要运行」。
- 有新版本时应用会自己下载，重启后换上。

## 第一次使用

第一次打开会先让你接上模型；跳过了的话，之后点「添加模型」（或到「设置 → 自定义模型」）。最省事的是 **DeepSeek 官方**：填一个 API 密钥就能用，模型自动列出来，联网搜索也用这一把。

用别的服务时点「添加」，填三样：地址、API 密钥、协议（OpenAI 兼容、OpenAI Responses 或 Anthropic），再点「获取可用模型」勾选要用的。第一个服务的第一个模型会成为默认模型，助手也跟着用它。

**操作电脑要选能看图的模型**，列表里标着「能看图」。没标的是目录里没有的新模型，确定它能看图的话，展开后勾上「图片」。

同一页可以选一个「小任务模型」，用来做输入预测、首页建议、发消息前的检查这类小事。不选时用默认服务里名字像轻量的那个（flash、mini 等），没有就用默认模型；输入预测和首页建议不会拿默认的大模型跑。

联网搜索用 DeepSeek 的密钥。没填就没有搜索。

## 电脑操作和快捷输入

安装包里只有 macOS 能用；Windows 上电脑操作只在开发版（`task dev`）里打开，快捷输入只支持 macOS。

- macOS 会要求「辅助功能」「屏幕录制」权限，说话还要「麦克风」权限。
- **动鼠标键盘前不会每次问你**，助手可能点错。先在不重要的软件上试，不要让它碰付款、转账和生产系统。
- 快捷键默认是右边的 Option，可以在设置里改。
- 语音默认用本机模型识别，录音不上传。第一次说话时会下载识别模型（约 240 MB，要联网），之后断网也能用。

### 用百炼加快（可选）

「设置 → 自定义模型 → 百炼」里填自己的 Key，再分别打开下面两项。两项默认都关着，Key 只存在本机。

| 功能 | 做什么 | 能用哪种 Key | 会发给百炼的 |
|---|---|---|---|
| 决策模型 | 操作电脑时的小判断，更快、更准 | 套餐（`sk-sp-` 开头）；按量付费的还要填业务空间 ID | 窗口里的文字和截图 |
| 实时语音识别 | 边说边出字 | 只有按量付费的 | 录音，还有应用名、屏幕上的人名和群名 |

不打开也能用：小判断会跳过或交给大模型，语音用本机识别。

## 数据去哪了

数据存在本机的 `Qiao Community` 目录（Mac 在 `~/Library/Application Support`，Windows 在 `%APPDATA%` 和 `%LOCALAPPDATA%`），和商业版分开。对话、文件内容和截图会发给你自己配置的模型服务；打开了上面的百炼功能时，表里写的内容会发给百炼。

代码里还留着一些和商业版云端对接的接口。它们要有平台的地址和密钥才会发请求，本版本没有这两样；环境变量里有的话，启动时也会去掉。

## 从源码运行

需要 Go 1.26 及以上、[Task](https://taskfile.dev) 和 Wails 3 命令行。Windows 上在 Git Bash 里跑。

```bash
go install github.com/wailsapp/wails/v3/cmd/wails3@v3.1.0
bash scripts/sync-dsh.sh        # 下载 Node 和 DeepSeek Harness 到 vendor/dsh
DSH_EXE="$PWD/vendor/dsh/dsh" task dev
```

国内下载 Go 依赖慢或连不上时，先执行 `go env -w GOPROXY=https://goproxy.cn,direct`。

打包成应用（放在 `bin`）：

```bash
task package
```

识字用的模型会在第一次打包或运行时自动下载（约 37 MB）。

## 发布

GitHub Actions 出四个安装包（`.github/workflows/release.yml`）：改 `app.version`，推同名标签 `v<版本>`，构建完自动发到 Releases，已安装的应用随后收到更新。在 Actions 页手动运行只构建、不发布。

运行时和组件放在单独的仓库，每个组件一个 Release，地址是 `Taskfile.yml` 里的 `RUNTIME_BASE_URL`；自己维护一份时，把仓库变量 `RUNTIME_BASE_URL` 设成自己的地址。Mac 签名和公证要的 Secrets 写在 `release.yml` 开头。

## 目录

| 目录 | 内容 |
|---|---|
| `internal/app` | 桌面外壳（Go、Wails）：窗口、托盘、运行时、快捷输入的输入框 |
| `internal/app/plugins` | 功能插件；`qiao-bot` 是助手团队，`dsh-qiao-desktop` 是电脑操作和快捷输入 |
| `internal/app/qiao.patch.yml` | 装哪些插件、怎么配置 |
| `cmd/qiao-see` | 本机的文字识别和语音识别程序 |
| `packages/qiao-ui` | 界面组件库；改完跑 `scripts/sync-qiao-ui.sh` |
| `packages/qiao-workbench` | 工作台 |
| `scripts` | 测试和同步脚本 |

代码注释里的「设计稿」「spec」指内部文档，不在仓库里。

## 测试

```bash
go test -mod=mod ./internal/... ./cmd/...
vendor/dsh/node --test scripts/offline/offline.test.mjs   # 断网也能用的功能（Mac 上会真的断开外网）
bash scripts/dsh-compat.sh      # 用真的运行时启动一遍，再跑各插件的测试
```

## 许可

- 代码：[AGPL-3.0](LICENSE)，附加条款见 [NOTICE](NOTICE)；不想公开源码时用[商业授权](COMMERCIAL_LICENSE.md)。
- 第三方代码：各自的许可证，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 名称和标志：不授权，见 [TRADEMARK.md](TRADEMARK.md)。
