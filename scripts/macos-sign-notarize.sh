#!/usr/bin/env bash
# Sign the .app with Developer ID (hardened runtime) and notarize the DMG.
# No-op when MACOS_CERTIFICATE_P12 is unset.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="${1:-}"
DMG="${2:-}"

if [[ -z "${MACOS_CERTIFICATE_P12:-}" ]]; then
  echo "macos-sign-notarize: no MACOS_CERTIFICATE_P12; leaving ad-hoc signature" >&2
  exit 0
fi
if [[ -z "$APP" || ! -d "$APP" ]]; then
  echo "usage: $0 <App.app> [App.dmg]" >&2
  exit 2
fi
if [[ -z "${MACOS_CERTIFICATE_PASSWORD:-}" ]]; then
  echo "macos-sign-notarize: MACOS_CERTIFICATE_PASSWORD is empty" >&2
  exit 1
fi

# The user keychain search list as it was, restored on exit: replacing it with
# only the signing keychain would leave login.keychain out of every later
# lookup (Qiao's own key, git credentials) once that keychain is deleted.
# Cleaned on the way (2026-11-01): `list-keychains` prints "x.keychain-db", and
# setting that back stores one more "-db" each time (a Mac had
# "login.keychain-db -db -db -db -db -db -db" after six builds, so Qiao no
# longer found its key and could not save it: exit status 45). A keychain left
# in a temp folder by an interrupted build, or one whose file is gone, is
# dropped, and login.keychain is put back if it went missing.
clean_search_list() {
  local line path
  while IFS= read -r line; do
    path="$(printf '%s' "$line" | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//' -e 's/\([[:space:]]*-db\)*$//' -e 's/\.keychain-db$/.keychain/')"
    [[ -z "$path" ]] && continue
    case "$path" in
      /private/var/folders/*|/var/folders/*|/tmp/*|/private/tmp/*) continue ;;
    esac
    [[ -e "$path" || -e "$path-db" ]] || continue
    printf '%s\n' "$path"
  done
}
search_list=()
while IFS= read -r line; do
  search_list+=("$line")
done < <(security list-keychains -d user | clean_search_list)
login="$HOME/Library/Keychains/login.keychain"
has_login=0
for entry in ${search_list[@]+"${search_list[@]}"}; do
  [[ "$entry" == "$login" ]] && has_login=1
done
if [[ "$has_login" -eq 0 ]]; then
  search_list=("$login" ${search_list[@]+"${search_list[@]}"})
fi

tmp="$(mktemp -d)"
cleanup() {
  security list-keychains -d user -s "${search_list[@]}" || true
  security delete-keychain "$KEYCHAIN" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

CERT="$tmp/dev-id.p12"
KEYCHAIN="$tmp/qiao-signing.keychain-db"
KEYCHAIN_PWD="$(openssl rand -base64 24)"
printf '%s' "$MACOS_CERTIFICATE_P12" | base64 --decode > "$CERT"

security create-keychain -p "$KEYCHAIN_PWD" "$KEYCHAIN"
security set-keychain-settings -lut 21600 "$KEYCHAIN"
security unlock-keychain -p "$KEYCHAIN_PWD" "$KEYCHAIN"
security import "$CERT" -k "$KEYCHAIN" -P "$MACOS_CERTIFICATE_PASSWORD" -T /usr/bin/codesign -T /usr/bin/security
security list-keychains -d user -s "$KEYCHAIN" "${search_list[@]}"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$KEYCHAIN_PWD" "$KEYCHAIN" >/dev/null

IDENTITY="${MACOS_SIGN_IDENTITY:-}"
if [[ -z "$IDENTITY" ]]; then
  IDENTITY="$(security find-identity -v -p codesigning "$KEYCHAIN" | awk -F'"' '/Developer ID Application/{print $2; exit}')"
fi
if [[ -z "$IDENTITY" ]]; then
  echo "macos-sign-notarize: no Developer ID Application identity in certificate" >&2
  security find-identity -v -p codesigning "$KEYCHAIN" >&2 || true
  exit 1
fi
echo "signing as $IDENTITY"

# Apple's timestamp server now and then answers nothing, and codesign then
# fails with "A timestamp was expected but was not found" (2026-11-16, the
# 0.1.52 dmg); it works on a retry, so try a few times before giving up.
# Only look for the identity in the signing keychain: once the same Developer ID
# certificate is also in login.keychain, codesign stops with "ambiguous"
# (2026-12-10, 0.2.6).
sign() {
  local attempt
  for attempt in 1 2 3 4 5; do
    codesign --keychain "$KEYCHAIN" "$@" && return 0
    echo "macos-sign-notarize: codesign failed (attempt $attempt/5), retrying in $((attempt * 5)) s" >&2
    sleep $((attempt * 5))
  done
  return 1
}

ENTITLEMENTS="$ROOT/build/darwin/entitlements.plist"
# The text-reading helper (build/darwin/Taskfile.yml create:app:bundle) is
# signed first with its own entitlements (it loads the runtime's ad-hoc signed
# ONNX Runtime); the app is then signed without --deep, which would re-sign the
# helper with the app's entitlements.
HELPER="$APP/Contents/MacOS/qiao-see"
deep=(--deep)
if [[ -f "$HELPER" ]]; then
  # <app bundle id>.see: app.qiao.community.see, a test build's app.qiao.community.test.see (its own screen grant).
  APP_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist")"
  sign --force --options runtime --timestamp \
    --identifier "$APP_ID.see" \
    --entitlements "$ROOT/build/darwin/qiao-see.entitlements.plist" \
    --sign "$IDENTITY" \
    "$HELPER"
  deep=()
fi
sign --force ${deep[@]+"${deep[@]}"} --options runtime --timestamp \
  --entitlements "$ENTITLEMENTS" \
  --sign "$IDENTITY" \
  "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"

if [[ -n "$DMG" && -f "$DMG" ]]; then
  if [[ -z "${APPLE_ID:-}" || -z "${APPLE_TEAM_ID:-}" || -z "${APPLE_APP_SPECIFIC_PASSWORD:-}" ]]; then
    echo "macos-sign-notarize: app signed; missing APPLE_ID / TEAM_ID / APP_SPECIFIC_PASSWORD, skip notarize" >&2
    exit 0
  fi
  sign --force --sign "$IDENTITY" --timestamp "$DMG"
  xcrun notarytool submit "$DMG" \
    --apple-id "$APPLE_ID" \
    --team-id "$APPLE_TEAM_ID" \
    --password "$APPLE_APP_SPECIFIC_PASSWORD" \
    --wait
  xcrun stapler staple "$DMG"
  xcrun stapler validate "$DMG"
  if xcrun stapler staple "$APP"; then
    xcrun stapler validate "$APP" || true
  else
    echo "macos-sign-notarize: could not staple .app; dmg staple is enough for first install" >&2
  fi
fi
