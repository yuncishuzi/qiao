#!/usr/bin/env bash
# 把编好的程序做成给人下载的安装包，放进 ${OUT_DIR}（默认 bin/dist）：
#   package-dist.sh darwin <arm64|amd64>   bin/qiao.app → qiao-darwin-<架构>.dmg
#   package-dist.sh windows <amd64|arm64>  bin/qiao.exe → qiao-windows-<架构>.zip（应用内更新用）
#                                          和 Qiao-Setup-<版本>[-arm64].exe（给人下载，双击安装）
# 在 macOS 上跑。有 MACOS_CERTIFICATE_P12 等变量时签名、公证（macos-sign-notarize.sh），没有就只有本机签名。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN="$ROOT/bin"
OUT="${OUT_DIR:-$BIN/dist}"
VER="$(tr -d '[:space:]' < "$ROOT/app.version")"
os="${1:-}" arch="${2:-}"
case "$os/$arch" in darwin/arm64 | darwin/amd64 | windows/amd64 | windows/arm64) ;; *) sed -n 2,6p "$0" >&2; exit 2 ;; esac
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

if [[ "$os" == darwin ]]; then
  app="$BIN/qiao.app"
  want="$arch"
  [[ "$arch" == amd64 ]] && want=x86_64
  for f in qiao qiao-see; do
    got="$(lipo -archs "$app/Contents/MacOS/$f")"
    [[ "$got" == "$want" ]] || { echo "$f 是 ${got}，要的是 $want" >&2; exit 1; }
  done
  bash "$ROOT/scripts/macos-sign-notarize.sh" "$app"
  ditto "$app" "$stage/Qiao Community.app"
  ln -s /Applications "$stage/Applications"
  if [[ -z "${MACOS_CERTIFICATE_P12:-}" ]]; then
    printf '%s\n' '这个包没有苹果开发者签名。第一次打开被拦住时：系统设置 → 隐私与安全性，拉到下面点「仍要打开」。' > "$stage/打不开时看这里.txt"
  fi
  dmg="$OUT/qiao-darwin-$arch.dmg"
  rm -f "$dmg"
  # 构建机上 hdiutil 偶尔报 Resource busy，隔几秒重试
  for try in 1 2 3; do
    hdiutil create -volname "Qiao Community" -srcfolder "$stage" -ov -format ULMO -o "$dmg" >/dev/null && break
    [[ $try == 3 ]] && exit 1
    sleep 5
  done
  bash "$ROOT/scripts/macos-sign-notarize.sh" "$app" "$dmg"
  echo "$dmg"
else
  exe="$BIN/qiao.exe"
  want=8664
  [[ "$arch" == arm64 ]] && want=aa64
  got="$(python3 -I -c 'import struct,sys; b=open(sys.argv[1],"rb").read(4096); o=struct.unpack_from("<I",b,0x3c)[0]; print("%04x" % struct.unpack_from("<H",b,o+4)[0])' "$exe")"
  [[ "$got" == "$want" ]] || { echo "qiao.exe 的架构是 ${got}，要的是 $want" >&2; exit 1; }
  rm -f "$OUT/qiao-windows-$arch.zip"
  (cd "$BIN" && zip -9 -q "$OUT/qiao-windows-$arch.zip" qiao.exe)
  suffix=""
  [[ "$arch" == arm64 ]] && suffix=-arm64
  cp "$exe" "$OUT/Qiao-Setup-$VER$suffix.exe"
  ls "$OUT/qiao-windows-$arch.zip" "$OUT/Qiao-Setup-$VER$suffix.exe"
fi
