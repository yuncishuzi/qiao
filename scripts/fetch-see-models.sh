#!/usr/bin/env bash
# 下载电脑操作识字用的模型（PP-OCRv6 的 ONNX 版，Apache-2.0，来自 RapidOCR v3.10.0）到 bin/see-models。
# 已经有且校验对的不重下。先从 GitHub 下，连不上换 ModelScope；两边的文件一样，都按下面的 SHA-256 核对。
#   fetch-see-models.sh [目录]
# 环境变量 RUNTIME_BASE_URL：组件的下载根地址（Taskfile.yml 里有默认值）。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="${1:-$ROOT/bin/see-models}"
TAG=see-models-v1
BASE="${RUNTIME_BASE_URL:-https://github.com/yuncishuzi/qiao-runtime/releases/download}"
SCOPE="https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv6"
# 文件名 SHA-256 ModelScope 上的路径
MODELS=(
  "det-tiny.onnx f42c0fbd294d95eac1a550e131b277dac97462c8025fa4b6c3cec1b7894bd3d5 det/PP-OCRv6_det_tiny.onnx"
  "rec-tiny.onnx e16e242de5937ad92609223f19bc2aff3727ee40b095f996907c24749bad251b rec/PP-OCRv6_rec_tiny.onnx"
  "det-small.onnx 090f04abcd9d9a7498bc4ebf677e4cb9bdce1fe4197ddb7e529f1ef44e1ff94f det/PP-OCRv6_det_small.onnx"
  "rec-small.onnx 6f327246b50388f3c176ae304bd95767ea6dc0c9ae92153ef8cbe210b3c14884 rec/PP-OCRv6_rec_small.onnx"
)
sum() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
mkdir -p "$DIR"
skip=""
for line in "${MODELS[@]}"; do
  read -r name want path <<<"$line"
  [[ -f "$DIR/$name" && "$(sum "$DIR/$name")" == "$want" ]] && continue
  ok=""
  for url in "${BASE%/}/$TAG/$name" "$SCOPE/$path"; do
    # GitHub 连不上一次，后面的文件就不再等它
    [[ -n "$skip" && "$url" == "$BASE"* ]] && continue
    echo "下载 ${name}：$url" >&2
    if curl -fsSL --connect-timeout 8 --speed-limit 1024 --speed-time 10 -o "$DIR/$name.part" "$url" && [[ "$(sum "$DIR/$name.part")" == "$want" ]]; then
      mv "$DIR/$name.part" "$DIR/$name"
      ok=1
      break
    fi
    rm -f "$DIR/$name.part"
    [[ "$url" == "$BASE"* ]] && skip=1
  done
  [[ -n "$ok" ]] || { echo "$name 没下到，检查网络后再跑一次" >&2; exit 1; }
done
echo "$DIR"
