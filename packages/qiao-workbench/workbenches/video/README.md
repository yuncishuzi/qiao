# 剪辑工作台（video）

在 Qiao 右栏里剪片子：编辑器是 [OpenFilm](https://github.com/openfilm/openfilm) Studio（MIT），Bot 改项目文件夹里的 `film.html` 和镜头页面，用户在时间轴上一起改。

- **kind.js**：找 OpenFilm、管 Studio 进程（自己的 OPENFILM_HOME 和端口、空闲退出、Qiao 退出后自退、停了自动拉起）、Bot shell 里的 `openfilm` 包装命令（拦 open/update，用智能体 key）、OpenFilm 技能改写成手册。
- **studio-launch.mjs**：用 `startStudio({ editorDir, key, keepKey })` 启 Studio。
- **editor-host.js**：编辑器页面里的 `window.openfilmHost`：不显示 OpenFilm 的项目页、跟随 Qiao 明暗、`refer`/`ask` 转给 Qiao。
- **依赖**：OpenFilm 本体（required）、无头 Chromium（background，Bot 截帧和导出用）、ffmpeg（来自 Qiao 的 dsh-qiao-video）。
- 设计：knowledge-base `docs/superpowers/specs/2026-12-10-qiao-workbench-design.md`（§4）、`2026-12-10-qiao-workbench-cloud-design.md`。
