# shellcheck shell=bash
# Sourced by scripts/publish-runtime.sh and scripts/release.sh: checks that a
# dsh runtime zip still carries the files dsh reads at run time and a prune
# step tends to drop. The published 0.2.2-rc.3 zips had no *.md at all
# (dsh-go's prune-dsh.sh deleted every one, SKILL.md included, then the
# emptied assets/ directories), so skill-office dropped office-docx/pptx/xlsx
# and the agent preset lost dsh-doc, with only a warning in dsh's own output.
#
#   check_runtime_zips <zip>...   prints every problem, returns 1 if any
#
# Per zip (full and slim alike):
#   - the required files below, each where its package is in the zip (the
#     Windows sandbox package is dropped from non-Windows zips);
#   - every package whose package.json `files` lists its assets directory
#     ("assets", "assets/", "assets/**") has at least one file under assets/.
# Needs python3 (as scripts/prune-dsh.sh does); reads the zips in place.

RUNTIME_ZIP_REQUIRED=(
  "@deepseek-ai/dsh-skill-office:assets/office/SKILL.md"
  "@deepseek-ai/dsh-agent-preset:skills/dsh-doc/SKILL.md"
  "@deepseek-ai/dsh-sandbox-windows-acl:assets/diagnose-windows-sandbox-acl/SKILL.md"
  # A plugin's detail page (locale meta.detail): the Plugins page keeps reloading a missing one (dsh 0.3.0).
  "@deepseek-ai/dsh-client-ui-connectors:docs/DETAIL.zh.md"
)
# Packages that must be in every zip, so a required file is not skipped just
# because its package went missing.
RUNTIME_ZIP_REQUIRED_PACKAGES=(
  "@deepseek-ai/dsh-skill-office"
  "@deepseek-ai/dsh-agent-preset"
  "@deepseek-ai/dsh-client-ui-connectors"
)

check_runtime_zips() {
  python3 -I - "${#RUNTIME_ZIP_REQUIRED[@]}" "${RUNTIME_ZIP_REQUIRED[@]}" \
    "${#RUNTIME_ZIP_REQUIRED_PACKAGES[@]}" "${RUNTIME_ZIP_REQUIRED_PACKAGES[@]}" "$@" <<'PY'
import json, os, re, sys, zipfile

args = sys.argv[1:]
n = int(args[0]); required = args[1:1 + n]; args = args[1 + n:]
n = int(args[0]); packages = args[1:1 + n]; zips = args[1 + n:]
if not zips:
    print("check_runtime_zips: no zip given", file=sys.stderr)
    sys.exit(1)

PKG_JSON = re.compile(r"(?:^|/)node_modules/(?:@[^/]+/)?[^/@][^/]*/package\.json$")
ASSETS_ENTRY = re.compile(r"^(?:\./)?assets(?:/\**)?/?$")
bad = 0
for path in zips:
    name = os.path.basename(path)
    problems = []
    try:
        zf = zipfile.ZipFile(path)
    except (OSError, zipfile.BadZipFile) as error:
        print(f"{name}: cannot read it: {error}", file=sys.stderr)
        bad += 1
        continue
    with zf:
        files = [entry for entry in zf.namelist() if not entry.endswith("/")]
        present = set(files)
        # The top-level node_modules/ the runtime runs from (zips may carry a
        # leading directory): the one holding @deepseek-ai/dsh.
        top = next((entry[: -len("@deepseek-ai/dsh/package.json")] for entry in files
                    if entry.endswith("node_modules/@deepseek-ai/dsh/package.json")
                    and entry.count("node_modules/") == 1), None)
        if top is None:
            problems.append("no node_modules/@deepseek-ai/dsh/package.json")
        else:
            for pkg in packages:
                if top + pkg + "/package.json" not in present:
                    problems.append(f"missing package {pkg}")
            for item in required:
                pkg, rel = item.split(":", 1)
                if top + pkg + "/package.json" in present and top + pkg + "/" + rel not in present:
                    problems.append(f"missing {pkg}/{rel}")
        # Every directory that has a file somewhere under its assets/.
        has_assets = set()
        for entry in files:
            at = entry.find("/assets/")
            while at >= 0:
                has_assets.add(entry[: at + 1])
                at = entry.find("/assets/", at + 1)
        for entry in files:
            if not PKG_JSON.search(entry):
                continue
            try:
                manifest = json.loads(zf.read(entry))
            except (ValueError, KeyError, OSError):
                continue
            listed = manifest.get("files") if isinstance(manifest, dict) else None
            if not isinstance(listed, list) or not any(isinstance(f, str) and ASSETS_ENTRY.match(f) for f in listed):
                continue
            base = entry[: -len("package.json")]
            if base not in has_assets:
                problems.append(f"{base[:-1]}: package.json ships assets/, the zip has none")
    for problem in problems:
        print(f"{name}: {problem}", file=sys.stderr)
    if problems:
        bad += 1
    else:
        print(f"{name}: runtime files ok")
sys.exit(1 if bad else 0)
PY
}
