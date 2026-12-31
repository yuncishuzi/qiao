"""Qiao's changes to the vendored BrowserSkill dsh plugin, applied by
scripts/sync-browser-skill.sh to the unpacked npm package at argv[1].

Since 0.6 the plugin has no tools or web UI of its own: it registers the
browser-skill skill and the agent runs `bsk` in the shell. Qiao's additions
around that live in qiao-entry.mjs; this file only edits upstream text.

- The one peer import of a dsh package (schemastery) loads through
  qiao-dsh.mjs from the dsh runtime, since Qiao loads the plugin from outside
  any node_modules tree.
- The skill description says when to reach for the user's own browser: with
  lazy skills the model sees only this line until it loads the skill, and
  Qiao's sidebar browser is the default.
- The skill body starts with how bsk runs inside Qiao (Qiao owns the CLI and
  the daemon), and the setup / upgrade banners say what to do here instead of
  pointing at the npm package's installer, which Qiao does not ship (it would
  install a second bsk into ~/.local/bin from GitHub).
- package.json keeps what dsh reads and drops the build and publish fields.

Every edit must match exactly once, so an upstream change fails the sync
instead of shipping half-patched.
"""

import json
import sys
from pathlib import Path

DESCRIPTION = (
    "Backup browser: the user's own Chrome or Edge with their logins, driven with `bsk` commands in "
    "the shell. Qiao's sidebar browser (browser_tab_*) is the default; use this only when the user asks for "
    "their Chrome/Edge or a tab open there, or the sidebar browser cannot do the job. Without browser_tab_* "
    "tools, use it for web work that needs the user's logins, and prefer it over CLIs or tokens for the "
    "user's account data."
)

# Put in front of the skill body (BSK_SKILL_MARKDOWN) every time it is served.
QIAO_NOTE = (
    "## In Qiao\\n\\n"
    "- `bsk` is on PATH. Qiao installed it and runs its daemon: never run `bsk daemon start|stop|restart`, "
    "`bsk install-skill` or an installer. If a command says the daemon is not running, tell the user to "
    "restart Qiao.\\n"
    "- `bsk open` first starts the user's Chrome or Edge in the background when it has the BrowserSkill "
    "extension. When the command fails with a message for the user (install the extension, turn on its "
    "local connection), relay it in your own words and stop; do not retry until the user says it is done.\\n"
    "- Show a screenshot by saving it with `--out <file>.png` and embedding that file in your reply.\\n\\n"
)

PACKAGE_FIELDS = [
    "name", "description", "version", "license", "repository", "homepage", "bugs",
    "type", "main", "exports", "dsh", "peerDependencies",
]


def replace_once(text, old, new, where):
    count = text.count(old)
    if count != 1:
        sys.exit(f"{where}: expected one match of {old[:80]!r}, found {count}")
    return text.replace(old, new)


def replace_line(text, prefix, new, where):
    lines = text.split("\n")
    hits = [i for i, line in enumerate(lines) if line.startswith(prefix)]
    if len(hits) != 1:
        sys.exit(f"{where}: expected one line starting {prefix!r}, found {len(hits)}")
    lines[hits[0]] = new
    return "\n".join(lines)


def replace_between(text, start, end, new, where):
    """Replace text from start through end (inclusive); both must occur once."""
    for marker in (start, end):
        if text.count(marker) != 1:
            sys.exit(f"{where}: expected one match of {marker[:80]!r}, found {text.count(marker)}")
    i = text.index(start)
    j = text.index(end, i) + len(end)
    return text[:i] + new + text[j:]


BUILD_CONTENT = '''export function buildDshSkillContent(bskPath) {
    // Qiao (scripts/browser-skill/patch.py): Qiao downloads, pins and runs bsk.
    const body = QIAO_NOTE + BSK_SKILL_MARKDOWN;
    const inspection = inspectBskInstallation(bskPath);
    if (inspection.status === "missing") {
        return ("## Browser component not ready\\n\\n" +
            "Qiao is still downloading `bsk` in the background. Tell the user to try again in a minute or two; " +
            "do not install it yourself.\\n\\n" + body);
    }
    if (inspection.status === "outdated") {
        return (`## Update required (\\`bsk\\` ${inspection.installedVersion} is older than ${inspection.expectedVersion})\\n\\n` +
            "Run `bsk update -y`, then tell the user to restart Qiao so its daemon runs the new version.\\n\\n" + body);
    }
    return body;
}'''


def main():
    root = Path(sys.argv[1])

    index = root / "lib" / "index.mjs"
    text = index.read_text()
    text = replace_once(text, 'import Schema from "@deepseek-ai/schemastery";',
                        'import { dshImport } from "../qiao-dsh.mjs";\n'
                        'const { default: Schema } = await dshImport("@deepseek-ai/schemastery");',
                        index.name)
    # The outdated warning and the daemon's upgrade hint name the installer.
    text = replace_once(text, "        installerScript: INSTALLER_SCRIPT,\n", "", index.name)
    text = replace_once(text, "`Run \\`node ${JSON.stringify(INSTALLER_SCRIPT)}\\` (or \\`bsk update -y\\`), ` +",
                        '"Run `bsk update -y`, " +', index.name)
    lib_text = "".join(p.read_text() for p in (root / "lib").glob("*.mjs") if p != index) + text
    if any(l.startswith("import ") and "@deepseek-ai/" in l for l in lib_text.split("\n")):
        sys.exit("lib: an import of a dsh package is left")
    index.write_text(text)

    content = root / "lib" / "skill-content.generated.mjs"
    content.write_text(replace_line(content.read_text(), "export const BSK_SKILL_DESCRIPTION = ",
                                    f"export const BSK_SKILL_DESCRIPTION = {json.dumps(DESCRIPTION)};",
                                    content.name))

    skill_js = root / "lib" / "skill.mjs"
    text = skill_js.read_text()
    text = replace_between(text, "export function buildDshSkillContent(bskPath) {",
                           "    return BSK_SKILL_MARKDOWN;\n}", BUILD_CONTENT, skill_js.name)
    text = replace_once(text, "const AGENT_INSTALL_GUIDE = ",
                        f'const QIAO_NOTE = "{QIAO_NOTE}";\nconst AGENT_INSTALL_GUIDE = ', skill_js.name)
    skill_js.write_text(text)

    skill = root / "skill" / "SKILL.md"
    skill.write_text(replace_line(skill.read_text(), "description: ",
                                  f"description: {json.dumps(DESCRIPTION)}", skill.name))

    manifest = root / "package.json"
    pkg = json.loads(manifest.read_text())
    out = {k: pkg[k] for k in PACKAGE_FIELDS if k in pkg}
    out["main"] = "lib/index.mjs"
    out["exports"] = {".": "./lib/index.mjs", "./package.json": "./package.json"}
    manifest.write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
