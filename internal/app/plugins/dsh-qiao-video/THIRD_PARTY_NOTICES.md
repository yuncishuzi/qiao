# 第三方组件

本插件运行时用到、但不随插件分发的组件：

| 组件 | 协议 | 怎么用到 |
|---|---|---|
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)（`sherpa-onnx-node`）及其自带的 [ONNX Runtime](https://github.com/microsoft/onnxruntime) | Apache-2.0 / MIT | dsh 运行时自带（dsh 语音输入的依赖），本插件经 `QIAO_DSH_PACKAGE` 加载 |
| [SenseVoiceSmall](https://github.com/FunAudioLLM/SenseVoice) 模型权重（sherpa-onnx 转换的 int8 版） | [FunASR Model License 1.1](https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE) | 语音转写。和 dsh 语音输入共用，首次使用时从 huggingface.co / hf-mirror.com 下载；模型版权归阿里巴巴集团，模型名 SenseVoiceSmall |
| [Silero VAD](https://github.com/snakers4/silero-vad) | MIT | 语音分段，同上 |
| [FFmpeg](https://ffmpeg.org) | LGPL-2.1+（所用构建） | 解码视频、抽帧、拼图、抽音频 |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Unlicense | 视频网站链接的下载 |
