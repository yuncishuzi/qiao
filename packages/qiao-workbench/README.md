# qiao-workbench

Qiao 的所有工作台（剪辑、文档表格、PPT、CAD……）都在这里。Qiao 客户端只带工作台框架；社区版用 `QIAO_WORKBENCH_DEV_DIR` 直接加载这里的目录。


## 目录

```
workbenches/<id>/     一个工作台：workbench.json、SKILL.md、README.md、CHANGELOG.md、kind.js（可选）、ui/（可选）、test/
deps/<依赖>/          多个工作台共用的依赖的打包脚本（OpenFilm、无头 Chromium……），发到 qiao-runtime release
lib/bundle.mjs        包的规范化、哈希、签名、验签（客户端和 kb 用同样的规则）
templates/basic/      新工作台的模板
scripts/              new / check / pack / verify
```

## 常用

```sh
npm test                              # 全部测试
npm run check                         # 检查所有工作台（CI 跑这个）
node scripts/new.mjs sheet 表格       # 新建工作台
```

## 打包

```sh
node deps/openfilm/build.mjs 0.5.5 1                  # 依赖有变时才打（→ dist/deps/*.tar.xz / .tar.zst / .json），再发到 qiao-runtime release
node scripts/assets.mjs video https://…/releases/download   # 填依赖地址 → dist/staged/video
node scripts/pack.mjs video                           # 打包 → dist/video-<版本>.json（地址必须 https）
```

## 在 Qiao 里开发

开发版 Qiao 直接加载这里的工作台，不用打包发布：

```sh
open --env QIAO_DEV_PLUGINS=<qiao 目录>/internal/app/plugins \
     --env QIAO_WORKBENCH_DEV_DIR=<qiao 目录>/packages/qiao-workbench/workbenches \
     <qiao 目录>/bin/qiao.dev.app
```

改了 kind.js 等 node 端代码要重启 Qiao。

## 版本

每个工作台各自用语义化版本号；改了内容就要升 `version` 并写 `CHANGELOG.md`（`npm run check` 会查）。
