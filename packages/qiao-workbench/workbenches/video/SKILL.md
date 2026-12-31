---
name: workbench-video
description: 剪辑工作台（OpenFilm）：做视频、剪片子、加字幕配乐、出成片之前先读。讲怎么打开工作台、在哪个文件夹里干活、读哪份 OpenFilm 技能。
---

# 剪辑工作台

用户在右栏的剪辑工作台里看着你做，也会自己在时间轴上改。片子就是项目文件夹里的文件：你改文件，界面马上跟着变；用户在界面上改的也写回这些文件。

## 开始

1. 调 `workbench_open`（`kind: "video"`）。给 `project` 起一个短名字（比如「新品发布 30 秒」）就打开或新建这个项目；不给就打开最近的项目；`new: true` 新建一个。
2. 结果里的「项目文件夹」就是你干活的地方：之后的命令都在这个文件夹里跑，文件都写在这里。
3. 动手前读下面「OpenFilm 手册」里的 film（片子的格式、怎么看效果）；要放素材时读 cut，做配乐、配音、图片时读 media。

## 规矩

- 命令是 `openfilm`（Qiao 已经装好，版本固定）。手册里写的命令都直接这样用。
- 不要跑 `openfilm open`，也不要自己开浏览器看 Studio：打开工作台只用 `workbench_open`。
- 每次改完用 `openfilm film look <时间点>` 看一眼你改到的地方再告诉用户。
- 要看素材里说了什么、拍了什么：用 `video_storyboard` 看素材文件（分镜图和语音文字），细看某段用 `video_zoom`。
- 要从头到尾看一遍剪好的片子（交付前、用户问「整体怎么样」）：`openfilm film watch`（只看一段：`openfilm film watch 3-8`）出一份低清预览，再用 `video_storyboard` 看它打出来的那个文件。
- 片段放到素材结尾时，`#t` 只写开始（`#t=5.424`），不要把素材时长写成结束点：ffprobe 的时长和预览里的能差几毫秒，预览会拒绝画。`film look` 的输出里有 `!` 开头的提醒要照着改。
- `film.html` 用户随时会改：改之前先重新读一遍，只改你要改的地方，`overrides` 里用户的修改原样留着。
- 只有用户要文件时才渲染成片：`openfilm film render`。
