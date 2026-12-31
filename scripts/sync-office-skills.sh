#!/usr/bin/env bash
# Copy dsh-skill-office's packaged skills (assets/<name>/SKILL.md) from a dsh
# runtime into internal/app/plugins/dsh-office-skills, byte for byte. Qiao's
# skill-office row reads them from there (assetRoot in qiao.patch.yml), so the
# Office skills do not depend on the runtime zip keeping its *.md files.
# Run after a dsh upgrade when dsh-compat reports that the copy drifted, then
# review and commit the diff.
# Usage: scripts/sync-office-skills.sh [runtime dir]   (default: DSH_VENDOR_DIR or vendor/dsh)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
RT="${1:-${DSH_VENDOR_DIR:-$ROOT/vendor/dsh}}"
SRC="$RT/node_modules/@deepseek-ai/dsh-skill-office/assets"
DEST="$ROOT/internal/app/plugins/dsh-office-skills"
SKILLS=(office)

for name in "${SKILLS[@]}"; do
  if [[ ! -f "$SRC/$name/SKILL.md" ]]; then
    echo "$SRC/$name/SKILL.md is missing: this runtime was packaged without its SKILL.md, use another one" >&2
    exit 1
  fi
done
extra="$(cd "$SRC" && find . -type f ! -path './office/SKILL.md')"
if [[ -n "$extra" ]]; then
  echo "dsh-skill-office ships more than office/SKILL.md now; copy these too and update dsh-compat:" >&2
  echo "$extra" >&2
  exit 1
fi
rm -rf "$DEST"
for name in "${SKILLS[@]}"; do
  mkdir -p "$DEST/$name"
  cp "$SRC/$name/SKILL.md" "$DEST/$name/SKILL.md"
done
echo "copied ${#SKILLS[@]} Office skills from $SRC"
