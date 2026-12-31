#!/usr/bin/env bash
# Copy qiao-im, Qiao's build of DSH-IM (the qiao branch of the dsh-im fork at
# ../qiao-plugins/qiao-im, built with `npm run build:qiao` into dist/qiao), into
# internal/app/plugins/qiao-im, which the client embeds and loads through its
# launch patch. The copy is committed so builds don't need that checkout. See
# QIAO.md in the fork.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${IM_REPO:-$ROOT/../qiao-plugins/qiao-im}/dist/qiao"
DEST="$ROOT/internal/app/plugins/qiao-im"

if [[ ! -f "$SRC/lib/index.js" || ! -f "$SRC/lib/client.js" ]]; then
  echo "qiao-im build not found at $SRC (run \`npm ci && npm run build:qiao\` in ../qiao-plugins/qiao-im, or set IM_REPO)" >&2
  exit 1
fi

rm -rf "$DEST"
mkdir -p "$DEST"
cp -R "$SRC/lib" "$SRC/locale" "$SRC/package.json" "$SRC/LICENSE" "$SRC/THIRD_PARTY_NOTICES.md" "$DEST/"
echo "synced qiao-im $(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$SRC/package.json" | head -1) from $SRC"
