#!/usr/bin/env bash
# Vendor BrowserSkill's dsh plugin (@wxg-prc-cpg/browser-skill-dsh-plugin,
# github.com/Tencent/BrowserSkill, MIT) at bskVersion from internal/app/bsk.go
# into internal/app/plugins/browser-skill, which the client embeds and loads
# through its launch patch. The npm tarball is checked against the registry's
# integrity hash, then scripts/browser-skill/patch.py applies Qiao's changes
# (see that file); qiao.patch.yml loads it through scripts/browser-skill/
# qiao-entry.mjs. The package's bin/ installer is left out: Qiao downloads bsk
# itself (bsk.go). The copy is committed so builds don't need the network.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PKG="@wxg-prc-cpg/browser-skill-dsh-plugin"
REGISTRY="${NPM_REGISTRY:-https://registry.npmjs.org}"
VER="$(sed -n 's/^const bskVersion = "\(.*\)"$/\1/p' "$ROOT/internal/app/bsk.go")"
DEST="$ROOT/internal/app/plugins/browser-skill"
if [[ -z "$VER" ]]; then
  echo "bskVersion not found in internal/app/bsk.go" >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

meta="$(curl -fsSL "$REGISTRY/$PKG/$VER")"
tarball="$(printf '%s' "$meta" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["dist"]["tarball"])')"
want="$(printf '%s' "$meta" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["dist"]["integrity"])')"
curl -fsSL "$tarball" -o "$TMP/plugin.tgz"
got="sha512-$(openssl dgst -sha512 -binary "$TMP/plugin.tgz" | base64 | tr -d '\n')"
if [[ "$got" != "$want" ]]; then
  echo "integrity mismatch for $PKG@$VER: $got, registry says $want" >&2
  exit 1
fi
mkdir "$TMP/x"
tar -xzf "$TMP/plugin.tgz" -C "$TMP/x"
SRC="$TMP/x/package"

STAGE="$TMP/browser-skill"
mkdir -p "$STAGE/lib"
cp "$SRC"/lib/*.mjs "$STAGE/lib/"
cp -R "$SRC/skill" "$STAGE/skill"
cp "$SRC/package.json" "$SRC/LICENSE" "$STAGE/"
cp "$ROOT/scripts/browser-skill/qiao-dsh.mjs" "$ROOT/scripts/browser-skill/qiao-browser.mjs" \
  "$ROOT/scripts/browser-skill/qiao-entry.mjs" "$STAGE/"
python3 -I "$ROOT/scripts/browser-skill/patch.py" "$STAGE"

rm -rf "$DEST"
mv "$STAGE" "$DEST"
echo "synced $PKG $VER into $DEST"
