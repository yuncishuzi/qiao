#!/usr/bin/env bash
# Run Qiao's checks against a dsh runtime in one go, for upgrading dsh.version:
#   1. scripts/dsh-compat/compat.test.mjs  static: rows, packages, config keys,
#      slots, services, locale keys and DOM anchors Qiao relies on
#   2. scripts/dsh-compat/boot.test.mjs    dsh boots with qiao.patch.yml and
#      Qiao's plugins against a stub gateway, and every row activates
#      (and scripts/dsh-compat/local-agents.test.mjs: a Bot on a stand-in agent
#      on this computer, with its settings, memory and Qiao tools)
#   3. the plugins' own node suites (brand, guard, confirm, doccheck, readonly, experts, extensions, skills, annotate, bot, sessions,
#      connectors, browser tabs, browser-skill, calendar)
#   4. go test -mod=mod ./internal/... (vendor/ holds dsh runtimes, not Go
#      modules, so Go must not read it as a vendor directory)
# Every step runs even when an earlier one fails; the summary lists the
# failures and the exit status is non-zero if there were any.
#
# Usage: scripts/dsh-compat.sh [version]
#   no version   test dsh.version with vendor/dsh (synced first if missing or
#                at another version)
#   version      test that version with vendor/dsh-<version>, synced the same
#                way, without touching dsh.version or vendor/dsh
# DSH_VENDOR_DIR overrides the runtime directory either way.
# The UI is not covered: after this passes, go through the manual checklist in
# README「升级 dsh 运行时」.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
PINNED="$(tr -d '[:space:]' < dsh.version)"
VER="${1:-$PINNED}"
if [[ -z "$VER" ]]; then
  echo "no dsh version (dsh.version is empty)" >&2
  exit 1
fi

if [[ -n "${DSH_VENDOR_DIR:-}" ]]; then
  RT="$DSH_VENDOR_DIR"
elif [[ "$VER" == "$PINNED" ]]; then
  RT="$ROOT/vendor/dsh"
else
  RT="$ROOT/vendor/dsh-$VER"
fi
if [[ "$VER" != "$PINNED" ]]; then
  export QIAO_COMPAT_ANY_VERSION=1
fi

if [[ "$(tr -d '[:space:]' < "$RT/VERSION" 2>/dev/null)" != "$VER" ]]; then
  echo "== syncing dsh $VER into $RT"
  DSH_VENDOR_DIR="$RT" bash scripts/sync-dsh.sh "$VER" || { echo "sync-dsh.sh failed" >&2; exit 1; }
fi
if [[ -x "$RT/node" ]]; then
  NODE="$RT/node"
else
  NODE="$RT/node.exe"
fi
export QIAO_RT="$RT"

failed=()
# 每一段都有时限（2026-11-08）：测试跑完却不退出（夹具收尾泄漏、残留子进程）时，整套会在后台
# 一直吊着，Bot 那边也一直等。到时限按失败记下，接着跑下一段。
#   STEP_LIMIT  一段 node 测试最多跑多少秒（默认 600）
#   GO_LIMIT    go test 最多跑多少秒（默认 1200）
# macOS 默认没有 timeout：依次用 timeout、gtimeout（brew coreutils），都没有就用 perl 的
# alarm（系统自带），到点 SIGALRM 结束这一段。
#
# 各段互不依赖，同时跑（2026-12-04，原来一段接一段要五分多钟）：
#   COMPAT_JOBS  同时跑几段（默认 4；1 = 和原来一样一段一段跑）
# 每段的输出先写进自己的文件，全部跑完后按下面列的顺序打出来，失败也按这个顺序列。
# macOS 自带的 bash 是 3.2（没有 wait -n、关联数组）：并发数靠轮询正在跑的子进程数。
STEP_LIMIT="${STEP_LIMIT:-600}"
GO_LIMIT="${GO_LIMIT:-1200}"
JOBS="${COMPAT_JOBS:-4}"
limited() {
  local secs="$1"
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout -k 10 "$secs" "$@"
  elif command -v gtimeout >/dev/null 2>&1; then
    gtimeout -k 10 "$secs" "$@"
  else
    perl -e 'alarm shift; exec @ARGV or die "exec $ARGV[0]: $!\n"' "$secs" "$@"
  fi
}
OUT="$(mktemp -d "${TMPDIR:-/tmp}/dsh-compat.XXXXXX")"
trap 'rm -rf "$OUT"' EXIT
names=()
limits=()
count=0
step() {
  local name="$1" secs="$2"
  shift 2
  local n=$count
  count=$((count + 1))
  names+=("$name")
  limits+=("$secs")
  while [[ $(jobs -rp | wc -l) -ge $JOBS ]]; do sleep 0.2; done
  echo "-- start $name"
  (
    started=$(date +%s)
    code=0
    limited "$secs" "$@" >"$OUT/$n.log" 2>&1 || code=$?
    echo "$code $(($(date +%s) - started))" >"$OUT/$n.code"
  ) &
}

# 慢的几段先起，整套的时间接近最慢那一段。
step "go test" "$GO_LIMIT" go test -mod=mod ./internal/...
step "compat (boot)" "$STEP_LIMIT" "$NODE" --test scripts/dsh-compat/boot.test.mjs
step "compat (local agents)" "$STEP_LIMIT" "$NODE" --test scripts/dsh-compat/local-agents.test.mjs
step "qiao-bot" "$STEP_LIMIT" "$NODE" --test scripts/qiao-bot/*.test.mjs scripts/qiao-bot/upstream/*.test.mjs
# remote 段以前有过收尾泄漏（夹具 rm 竞态），正常跑一两分钟，单给 300 秒。
step "browser" "$STEP_LIMIT" "$NODE" --test scripts/browser/browser.test.mjs scripts/browser/tools.test.mjs scripts/browser/agent.test.mjs
step "video" "$STEP_LIMIT" "$NODE" --test scripts/video/*.test.mjs
step "compat (static)" "$STEP_LIMIT" "$NODE" --test scripts/dsh-compat/compat.test.mjs
step "brand" "$STEP_LIMIT" "$NODE" --test scripts/brand/brand.test.mjs
step "guard" "$STEP_LIMIT" "$NODE" --test scripts/guard/guard.test.mjs
step "confirm" "$STEP_LIMIT" "$NODE" --test scripts/confirm/confirm.test.mjs
step "doccheck" "$STEP_LIMIT" "$NODE" --test scripts/doccheck/doccheck.test.mjs
step "readonly" "$STEP_LIMIT" "$NODE" --test scripts/readonly/readonly.test.mjs
step "experts" "$STEP_LIMIT" "$NODE" --test scripts/experts/experts.test.mjs
step "extensions" "$STEP_LIMIT" "$NODE" --test scripts/extensions/extensions.test.mjs
step "model" "$STEP_LIMIT" "$NODE" --test scripts/model/model.test.mjs
step "skills" "$STEP_LIMIT" "$NODE" --test scripts/skills/skills.test.mjs scripts/skills/bundled-skills.test.mjs
step "annotate" "$STEP_LIMIT" "$NODE" --test scripts/annotate/annotate.test.mjs
step "bot" "$STEP_LIMIT" "$NODE" --test scripts/bot/bot.test.mjs scripts/bot/qiao-pfp.test.mjs scripts/bot/offline-push.test.mjs scripts/bot/preview-chunks.test.mjs
step "sessions" "$STEP_LIMIT" "$NODE" --test scripts/sessions/sessions.test.mjs
step "backup" "$STEP_LIMIT" "$NODE" --test scripts/backup/backup.test.mjs scripts/backup/team-import.test.mjs
step "connectors" "$STEP_LIMIT" "$NODE" --test scripts/oa-cli/connectors.test.mjs
QIAO_DSH_PACKAGE="$RT/node_modules/@deepseek-ai/dsh/package.json" \
  step "browser-skill" "$STEP_LIMIT" "$NODE" --test scripts/browser-skill/qiao-browser.test.mjs scripts/browser-skill/qiao-entry.test.mjs
step "calendar" "$STEP_LIMIT" "$NODE" --test scripts/calendar/calendar.test.mjs
step "suggest" "$STEP_LIMIT" "$NODE" --test scripts/suggest/suggest.test.mjs
step "heatmap" "$STEP_LIMIT" "$NODE" --test scripts/heatmap/*.test.mjs
step "settings" "$STEP_LIMIT" "$NODE" --test scripts/settings/*.test.mjs
step "chat" "$STEP_LIMIT" "$NODE" --test scripts/chat/*.test.mjs
step "composer" "$STEP_LIMIT" "$NODE" --test scripts/composer/*.test.mjs
step "devchat" "$STEP_LIMIT" "$NODE" --test scripts/devchat/devchat.test.mjs
step "workspaces" "$STEP_LIMIT" "$NODE" --test scripts/workspaces/workspaces.test.mjs scripts/move/move.test.mjs
step "custom-models" "$STEP_LIMIT" "$NODE" --test scripts/custom-models/custom-models.test.mjs
step "devmenu" "$STEP_LIMIT" "$NODE" --test scripts/devmenu/devmenu.test.mjs
wait

# 跑完了：按上面列的顺序打出每段的输出和用时，记下失败。
for ((i = 0; i < count; i++)); do
  name="${names[$i]}"
  read -r code took <"$OUT/$i.code" 2>/dev/null || { code=1; took="?"; }
  echo
  echo "== $name (${took}s)"
  cat "$OUT/$i.log" 2>/dev/null
  # 124: timeout/gtimeout 到点；137: 到点后又 -k 强杀；142: perl alarm 的 SIGALRM。
  if [[ $code -eq 124 || $code -eq 137 || $code -eq 142 ]]; then
    echo "== $name: no end after ${limits[$i]}s, stopped" >&2
    failed+=("$name (timed out after ${limits[$i]}s)")
  elif [[ $code -ne 0 ]]; then
    failed+=("$name")
  fi
done

echo
echo "== dsh $VER ($RT)"
if [[ ${#failed[@]} -gt 0 ]]; then
  printf 'FAILED: %s\n' "${failed[@]}"
  exit 1
fi
echo "all checks passed"
