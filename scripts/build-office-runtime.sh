#!/usr/bin/env bash
# Build the Office component zip for one platform:
#   bin/office/office-runtime-<os>-<arch>.zip
# holding primary-runtime/ (a standalone Python with python-docx, python-pptx,
# openpyxl, pandas, pypdf and the rest of enterprise-harness's locked set) and VERSION
# (officeVersion in internal/app/office.go). Node and pnpm are left out
# (--python-only): the dsh runtime carries Node and LibreOffice Kit. The skill
# instructions come with dsh (dsh-skill-office) since 0.2.2; zips built before
# that also hold office-skills/, which Qiao no longer reads.
#
# Uses enterprise-harness's primary-runtime builder, whose lock.json pins every
# download by SHA-256. The builder only downloads and unpacks, so any target
# builds on any host; its smoke check runs the payload only on the target
# platform. On an Apple silicon Mac, mac-x64 is checked here under Rosetta
# instead; win-x64 built elsewhere gets no run check (the script says so).
#
# Env: ENTERPRISE_HARNESS  checkout with dependencies installed
#                          (default ../enterprise-harness)
# Usage: build-office-runtime.sh <mac-arm64|mac-x64|win-x64|win-arm64>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
EH="${ENTERPRISE_HARNESS:-$ROOT/../enterprise-harness}"
TARGET="${1:-}"
case "$TARGET" in
  mac-arm64) asset=office-runtime-darwin-arm64.zip ;;
  mac-x64) asset=office-runtime-darwin-amd64.zip ;;
  win-x64) asset=office-runtime-windows-amd64.zip ;;
  win-arm64) asset=office-runtime-windows-arm64.zip ;;
  *) echo "usage: $0 <mac-arm64|mac-x64|win-x64|win-arm64>" >&2; exit 2 ;;
esac
VER="$(sed -n 's/^const officeVersion = "\(.*\)"$/\1/p' "$ROOT/internal/app/office.go")"
if [[ -z "$VER" ]]; then
  echo "officeVersion not found in internal/app/office.go" >&2
  exit 1
fi
if [[ ! -f "$EH/scripts/primary-runtime/prepare.ts" ]]; then
  echo "enterprise-harness not found at $EH (set ENTERPRISE_HARNESS)" >&2
  exit 1
fi

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
(cd "$EH" && pnpm run prepare:primary-runtime --target "$TARGET" --output "$STAGE/payload" \
  --cache "${TMPDIR:-/tmp}/qiao-office-downloads" --python-only)
if [[ ! -d "$STAGE/payload/primary-runtime" ]]; then
  echo "builder output has no primary-runtime/" >&2
  exit 1
fi
# The builder also writes office-skills/ (dsh's Office skill instructions).
# Since dsh 0.2.2 Qiao uses the skills packaged in dsh-skill-office and keeps
# its Chinese-font note in qiao-bot's office router, so they are left out.
rm -rf "$STAGE/payload/office-skills"
# Cross-built mac-x64 on Apple silicon: run the x86_64 Python under Rosetta
# and import the libraries the Office skills use.
host="$(uname -s)-$(uname -m)"
if [[ "$TARGET" == mac-x64 && "$host" == Darwin-arm64 ]]; then
  if arch -x86_64 /usr/bin/true 2>/dev/null; then
    arch -x86_64 "$STAGE/payload/primary-runtime/dependencies/python/bin/python3" -I -B -c \
      'import docx, pptx, openpyxl, pandas, numpy, PIL, lxml, xlsxwriter, pypdf; assert pandas.DataFrame({"n": [1, 2]}).n.sum() == 3'
    echo "mac-x64 payload imports passed under Rosetta"
  else
    echo "warning: Rosetta is not installed; mac-x64 payload was not run (softwareupdate --install-rosetta)" >&2
  fi
elif [[ "$TARGET" == win-* && "$host" != MINGW* && "$host" != MSYS* && "$host" != CYGWIN* ]]; then
  echo "warning: $TARGET built on $host; the payload was not run. Check it on Windows before relying on it." >&2
fi

printf '%s\n' "$VER" > "$STAGE/payload/VERSION"

OUT="$ROOT/bin/office"
mkdir -p "$OUT"
rm -f "$OUT/$asset"
# No -y: symlinks (python3 -> python3.12, ...) are stored as the files they
# point to. Qiao's unpacker writes regular files only, so a stored link would
# become a broken stub.
if command -v zip >/dev/null; then
  (cd "$STAGE/payload" && zip -9 -qr "$OUT/$asset" . -x '*.DS_Store')
else
  # Git Bash on Windows may lack zip; zipfile also stores what links point to.
  python3 -c "import shutil,sys; shutil.make_archive(sys.argv[1], 'zip', sys.argv[2])" \
    "$OUT/${asset%.zip}" "$STAGE/payload"
fi
echo "$OUT/$asset ($(du -h "$OUT/$asset" | cut -f1))"
