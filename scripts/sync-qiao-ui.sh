#!/usr/bin/env bash
# 构建 qiao-ui 组件库并把产物同步进 internal/app/plugins/dsh-qiao-ui/client.js；
# 令牌 src/tokens.css 和组件样式 src/components.css 另复制一份到 frontend/tokens.css、frontend/qiao-ui.css
# （欢迎 / 安装 / 卸载小窗不在 dsh 里、没有 React，直接引这两份样式，按 qu-* 类名写标记）。
# 组件库源码在 packages/qiao-ui（可用 QIAO_UI_REPO 换成别的目录）；
# 插件里的 client.js 是产物，不要手改，改组件库再跑本脚本。
# 用法：bash scripts/sync-qiao-ui.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO="${QIAO_UI_REPO:-$ROOT/packages/qiao-ui}"
DEST="$ROOT/internal/app/plugins/dsh-qiao-ui"
NODE="${NODE:-node}"
if ! command -v "$NODE" >/dev/null 2>&1 && [[ -x "$ROOT/vendor/dsh/node" ]]; then
  NODE="$ROOT/vendor/dsh/node"
fi

[[ -f "$REPO/scripts/build.mjs" ]] || { echo "no qiao-ui at $REPO (set QIAO_UI_REPO)" >&2; exit 1; }
"$NODE" "$REPO/scripts/build.mjs"
cp "$REPO/dist/client.js" "$DEST/client.js"
cp "$REPO/src/tokens.css" "$ROOT/frontend/tokens.css"
cp "$REPO/src/components.css" "$ROOT/frontend/qiao-ui.css"
# 独立网页用的一份（工作台包自己的面板页面不在 dsh 里：kind 从本机端口提供这几份，页面按 qiao-ui 写，和 Qiao 一个样子；
# dsh-qiao-workbench 把这个目录交给 kind，api.qiaoUi）。
STANDALONE="$DEST/standalone"
mkdir -p "$STANDALONE"
cp "$REPO/src/qiao-ui.js" "$REPO/src/tokens.css" "$REPO/src/components.css" "$REPO/src/icons.css" "$STANDALONE/"
cp "$REPO/vendor/react.production.min.js" "$REPO/vendor/react-dom.production.min.js" "$REPO/vendor/REACT-LICENSE" "$STANDALONE/"

# 版本号跟着组件库走
ver="$("$NODE" -e 'process.stdout.write(require(process.argv[1]).version)' "$REPO/package.json")"
"$NODE" -e '
const fs = require("fs");
const [file, ver] = process.argv.slice(1);
const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
pkg.version = ver;
fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
' "$DEST/package.json" "$ver"

echo "synced qiao-ui tokens + components -> $ROOT/frontend/tokens.css, qiao-ui.css"
echo "synced qiao-ui $ver -> $DEST/client.js ($(wc -c < "$DEST/client.js" | tr -d ' ') bytes)"
