# 第三方代码

下列部分来自其他项目，按各自的许可证授权，不按本仓库的 AGPL-3.0 授权。这里指的是来源项目的原有代码；Qiao 在上面新写和修改的部分按本仓库的许可授权。许可证全文在所列目录里，或随依赖包分发。

| 位置 | 来源 | 许可证 |
|---|---|---|
| `internal/app`、`main.go`、`build` 的早期代码 | [dsh-go](https://github.com/nobu121/dsh-go) | MIT |
| `internal/app/plugins/qiao-bot` | [DS-Bot](https://github.com/Fei2411/DS-Bot) 0.2.4；其中引用的代码见该目录 `NOTICE`、`THIRD_PARTY_NOTICES.md` | Apache-2.0 |
| `internal/app/plugins/dsh-qiao-deep-view`、`internal/app/plugins/qiao-bot/vendor/deep-view` | deep-view | Apache-2.0 |
| `internal/app/plugins/dsh-qiao-video` | [dsh-video-storyboard](https://github.com/SAOS-3624/dsh-video-storyboard) 0.6.7；见该目录 `NOTICE` | Apache-2.0 |
| `internal/app/plugins/qiao-im` | [DSH-IM](https://github.com/xmanrui/dsh-im)；打包进去的依赖见该目录 `THIRD_PARTY_NOTICES.md` | MIT |
| `internal/app/plugins/browser-skill` | BrowserSkill | 见该目录 `LICENSE` |
| `internal/app/plugins/dsh-office-skills`，以及各插件里注明取自 DeepSeek Harness 的部分 | [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | MIT |
| `internal/app/plugins/dsh-qiao-bot/client.{pdf,excel,preview,forcegraph}.js` | 打包的 pdf.js、表格预览、three.js、3d-force-graph 等 | 见各文件开头的声明 |
| 上面 `client.pdf.js` 里的 Liberation 字体 | [Liberation Fonts](https://github.com/liberationfonts)，随 pdf.js 带来的字体数据，没有改动 | GPLv2 加字体例外（全文见该文件开头） |
| `internal/webview2` | WebView2 加载器 | 见该目录 `NOTICE.md` 和 `webviewloader/LICENSE` |
| `packages/qiao-ui/vendor`、`internal/app/plugins/dsh-qiao-ui/standalone` 里的 React | React | MIT（`REACT-LICENSE`） |
| 界面图标 | [Lucide](https://lucide.dev) | ISC |
| `third_party/material-design-icons`、`third_party/exo-2` | Material Design Icons；Exo 2 | Apache-2.0；OFL-1.1 |
| `packages/qiao-workbench/workbenches/video` | 使用 [OpenFilm](https://github.com/openfilm/openfilm)，运行时下载 | MIT |
| Go 依赖 | 见 `go.mod`，主要是 [Wails](https://wails.io)（MIT） | 各自的许可证 |

安装包里带着、不在本仓库里：

| 内容 | 来源 | 许可证 |
|---|---|---|
| 文字识别模型 `see-models/*.onnx` | [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) 的 PP-OCRv6，用 [RapidOCR](https://github.com/RapidAI/RapidOCR) v3.10.0 转好的 ONNX 文件，只改了文件名 | Apache-2.0（全文见 `internal/app/plugins/qiao-bot/LICENSE`） |

用到时另外下载、不在本仓库里，各有自己的许可证：

| 内容 | 来源 | 许可证 |
|---|---|---|
| 运行时 | [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)、[Node.js](https://nodejs.org) 和它们的依赖 | MIT；依赖各自的许可证在包里 |
| Office 组件 | Python 和文档处理库 | 各自的许可证在包里 |
| ffmpeg、ffprobe | macOS：[Martin Riedl](https://ffmpeg.martin-riedl.de) 的构建；Windows：[BtbN](https://github.com/BtbN/FFmpeg-Builds) 的构建 | GPLv3；LGPL |
| yt-dlp | [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Unlicense |
| 钉钉、飞书、企业微信、腾讯会议的命令行工具 | [dws](https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli)、[lark-cli](https://github.com/larksuite/cli)、[wecom-cli](https://github.com/WecomTeam/wecom-cli)、[tmeet](https://github.com/TencentCloud/tencentmeeting-cli) | Apache-2.0；MIT；MIT；MIT |
| 语音识别模型 | [SenseVoice](https://github.com/FunAudioLLM/SenseVoice)、[Silero VAD](https://github.com/snakers4/silero-vad)，由运行时从 Hugging Face 下载 | 见各自的说明 |
