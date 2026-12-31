package app

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// BrowserSkill (github.com/Tencent/BrowserSkill, MIT) lets the agent drive the
// user's own Chrome, with its logins, through a store-installed extension that
// connects to a local daemon run by the bsk CLI. Qiao ships the dsh plugin
// (plugins/browser-skill, vendored by scripts/sync-browser-skill.sh), which
// registers the browser-skill skill; the agent runs bsk in the shell. Qiao
// downloads the CLI like the Office component: scripts/publish-bsk.sh
// repackages the GitHub release as release bsk-v<version> of the qiao-runtime
// repo. The user installs the extension from the Chrome Web Store or Edge
// Add-ons and turns on its local connection; the plugin's qiao-entry.mjs runs
// the daemon and, before `bsk open`, starts the browser or opens the store page.

// bskVersion pins the bsk CLI this build downloads and the plugin
// scripts/sync-browser-skill.sh vendors; the two are released together. The
// CLI may still update itself in place, so this is the oldest CLI Qiao runs.
const bskVersion = "0.7.0"

const bskDirName = "bsk"

func bskDir() string {
	if d := strings.TrimSpace(os.Getenv("QIAO_BSK_DIR")); d != "" {
		return d
	}
	return installDirPath(bskDirName)
}

func bskAssetName() string {
	osName, archName := runtimeOSArch()
	return "bsk-" + osName + "-" + archName + ".zip"
}

// bskBase is the release directory holding the bsk zips: QIAO_BSK_BASE_URL
// when set (dev and tests), else <RuntimeBaseURL>/bsk-v<bskVersion>. Dev
// builds have no RuntimeBaseURL and so skip the download.
func bskBase() string {
	if u := strings.TrimSpace(os.Getenv("QIAO_BSK_BASE_URL")); u != "" {
		return strings.TrimRight(u, "/")
	}
	base := strings.TrimRight(strings.TrimSpace(RuntimeBaseURL), "/")
	if base == "" {
		return ""
	}
	return base + "/bsk-v" + bskVersion
}

func bskBinary(root string) string {
	if runtime.GOOS == "windows" {
		return filepath.Join(root, "bsk.exe")
	}
	return filepath.Join(root, "bsk")
}

// checkBSK reports what is wrong with the bsk install at root, or nil when it
// was installed for the pinned version and has the CLI.
func checkBSK(root string) error {
	if unpackingUnfinished(root) {
		return fmt.Errorf("bsk did not finish unpacking")
	}
	b, err := os.ReadFile(filepath.Join(root, "VERSION"))
	if err != nil {
		return fmt.Errorf("bsk has no VERSION: %w", err)
	}
	if got := strings.TrimSpace(string(b)); got != bskVersion {
		return fmt.Errorf("bsk is version %s, not the pinned %s", got, bskVersion)
	}
	if fi, err := os.Stat(bskBinary(root)); err != nil || fi.IsDir() {
		return fmt.Errorf("bsk is missing %s", bskBinary(root))
	}
	return nil
}

// bskWanted says whether this client should fetch the bsk CLI at all. It is
// the one place every fetch asks (the client's start, dsh.Start's background
// fetch, the first-install window); fix/ext-browser-optin points it at the
// external browser switch.
var bskWanted = func() bool { return bskBase() != "" && externalBrowserOn() }

// bskMissing: wanted, and not installed (or for another version).
func bskMissing() bool { return bskWanted() && checkBSK(bskDir()) != nil }

// ensureBSK installs the pinned bsk CLI when it is missing or was installed
// for another version, reporting "Installing the browser component" on
// onPrep when one is given (fetchBSKInBackground passes none). Callers check
// externalBrowserOn first. A failure is
// returned for logging; the browser tools wait for the CLI meanwhile.
func ensureBSK(ctx context.Context, onPrep PrepReporter) error {
	if checkBSK(bskDir()) == nil {
		return nil
	}
	// One install at a time, joined by later callers (componentFetches).
	return componentFetches.do(ctx, "bsk", onPrep, func(report PrepReporter) error {
		return ensureBSKNow(ctx, report)
	})
}

func ensureBSKNow(ctx context.Context, onPrep PrepReporter) error {
	root := bskDir()
	if checkBSK(root) == nil {
		return nil
	}
	base := bskBase()
	if base == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(root), 0o755); err != nil {
		return err
	}
	return installZip(ctx, onPrep, base, bskAssetName(), root, prepLabels{currentUI().DownloadingBrowser, currentUI().InstallingBrowser}, bskPresent, checkBSK)
}

// bskEnv hands the CLI's path to the browser-skill row (QIAO_BSK_PATH; the
// row stays disabled without it) when the external browser is on
// (extbrowser.go). The path is set while the CLI is still downloading too
// (fetchBSKInBackground), so the row is enabled from the first launch after
// turning it on; until the file is there qiao-browser.mjs answers that the
// browser component is still downloading.
func bskEnv() []string {
	if !externalBrowserOn() {
		return nil
	}
	root := bskDir()
	if !bskPresent(root) && bskBase() == "" {
		return nil
	}
	return []string{"QIAO_BSK_PATH=" + bskBinary(root)}
}

// dshPackageEnv names, for a downloaded or bundled runtime, the dsh package
// that plugins loaded by absolute path resolve their dsh imports from
// (QIAO_DSH_PACKAGE: browser-skill's qiao-dsh.mjs, qiao-bot, dsh-qiao-video,
// ...). It used to come with bskEnv; it is set whether or not
// the external browser is on.
func dshPackageEnv(src resolvedDSH) []string {
	if src.Kind != sourceCache && src.Kind != sourceBundled {
		return nil
	}
	pkg := filepath.Join(src.Path, "node_modules", "@deepseek-ai", "dsh", "package.json")
	if fi, err := os.Stat(pkg); err == nil && !fi.IsDir() {
		return []string{"QIAO_DSH_PACKAGE=" + pkg}
	}
	return nil
}

// bskPresent reports whether root holds a bsk CLI of any version: one older
// than the pin still runs (its daemon updates it in place) while the pinned
// one downloads.
//
// It is also what an install keeps until the new CLI is in (installZip).
func bskPresent(root string) bool {
	if unpackingUnfinished(root) {
		return false
	}
	fi, err := os.Stat(bskBinary(root))
	return err == nil && !fi.IsDir()
}
