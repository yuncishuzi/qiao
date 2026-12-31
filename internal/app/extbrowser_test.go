package app

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func withProfileRoots(t *testing.T, roots ...string) {
	t.Helper()
	old := browserProfileRoots
	browserProfileRoots = func() []string { return roots }
	t.Cleanup(func() { browserProfileRoots = old })
}

func installExtension(t *testing.T, root, profile, id string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(root, profile, "Extensions", id, "1.0.0"), 0o755); err != nil {
		t.Fatal(err)
	}
}

// The first-use decision: on only for a computer that already had the CLI and
// the user's own extension; stored, so it never flips afterwards.
func TestExternalBrowserMigration(t *testing.T) {
	cases := []struct {
		name      string
		bsk       bool
		extension string // profile holding it, "" for none
		want      bool
	}{
		{"new computer", false, "", false},
		{"new computer with the extension from elsewhere", false, "Default", false},
		{"CLI but no extension", true, "", false},
		{"CLI and the extension", true, "Default", true},
		{"CLI and the extension in another profile", true, "Profile 2", true},
		{"extension in a folder that is not a profile", true, "System Profile", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			isolateShellPrefs(t)
			dir := filepath.Join(t.TempDir(), "bsk")
			t.Setenv("QIAO_BSK_DIR", dir)
			if c.bsk {
				writeBSKTree(t, dir, bskVersion)
			}
			chrome := filepath.Join(t.TempDir(), "Chrome")
			edge := filepath.Join(t.TempDir(), "Edge")
			if err := os.MkdirAll(filepath.Join(chrome, "Default", "Extensions"), 0o755); err != nil {
				t.Fatal(err)
			}
			if c.extension != "" {
				installExtension(t, edge, c.extension, browserSkillExtensionIDs[1])
			}
			withProfileRoots(t, chrome, edge)
			if got := externalBrowserOn(); got != c.want {
				t.Fatalf("externalBrowserOn = %v, want %v", got, c.want)
			}
			if got := cachedShellPref(externalBrowserPref); got != onOff(c.want) {
				t.Fatalf("stored %q", got)
			}
			// Decided once: removing the extension later changes nothing.
			_ = os.RemoveAll(edge)
			if got := externalBrowserOn(); got != c.want {
				t.Fatalf("second externalBrowserOn = %v", got)
			}
		})
	}
}

func TestBrowserSkillInstalledUnreadable(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("needs a folder this user cannot read")
	}
	root := filepath.Join(t.TempDir(), "Chrome")
	if err := os.MkdirAll(root, 0o000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(root, 0o755) })
	if got := browserSkillInstalled([]string{root}); got != extensionUnknown {
		t.Fatalf("unreadable profiles = %v", got)
	}
}

func TestBrowserSkillInstalledMissingRoots(t *testing.T) {
	if got := browserSkillInstalled([]string{filepath.Join(t.TempDir(), "nope")}); got != extensionAbsent {
		t.Fatalf("missing = %v", got)
	}
}

// Off by default: no CLI path for dsh, nothing downloaded; the status file
// says off with no error (no yellow dot).
func TestExternalBrowserOffByDefault(t *testing.T) {
	isolateShellPrefs(t)
	withProfileRoots(t)
	dir := filepath.Join(t.TempDir(), "bsk")
	stage := t.TempDir()
	writeBSKZip(t, filepath.Join(stage, bskAssetName()), bskVersion)
	t.Setenv("QIAO_BSK_DIR", dir)
	t.Setenv("QIAO_BSK_BASE_URL", fileURL(stage))
	t.Setenv("QIAO_EXTERNAL_BROWSER_FILE", "")
	old := externalBrowserFile
	externalBrowserFile = filepath.Join(t.TempDir(), "external-browser.json")
	t.Cleanup(func() { externalBrowserFile = old })

	if env := bskEnv(); env != nil {
		t.Fatalf("bskEnv = %q", env)
	}
	fetchBSKInBackground(t.Context())
	if bskFetching.Load() {
		t.Fatal("fetch started while off")
	}
	if pathExists(dir) {
		t.Fatal("bsk downloaded while off")
	}
	env := externalBrowserEnv()
	if len(env) != 1 || env[0] != "QIAO_EXTERNAL_BROWSER_FILE="+externalBrowserFile {
		t.Fatalf("env = %q", env)
	}
	if st := readExternalBrowserStatus(); st.On || st.Fetching || st.Installed || st.Error != "" {
		t.Fatalf("status = %+v", st)
	}
}

// Turning it on downloads the CLI and records it; off again keeps the files
// but drops the row.
func TestSetExternalBrowser(t *testing.T) {
	isolateShellPrefs(t)
	withProfileRoots(t)
	dir := filepath.Join(t.TempDir(), "bsk")
	stage := t.TempDir()
	writeBSKZip(t, filepath.Join(stage, bskAssetName()), bskVersion)
	t.Setenv("QIAO_BSK_DIR", dir)
	t.Setenv("QIAO_BSK_BASE_URL", fileURL(stage))
	old := externalBrowserFile
	externalBrowserFile = filepath.Join(t.TempDir(), "external-browser.json")
	t.Cleanup(func() { externalBrowserFile = old })

	setExternalBrowser(true)
	waitFor(t, func() bool {
		st := readExternalBrowserStatus()
		return !bskFetching.Load() && st.On && st.Installed && !st.Fetching
	})
	if err := checkBSK(dir); err != nil {
		t.Fatal(err)
	}
	if env := bskEnv(); len(env) != 1 {
		t.Fatalf("bskEnv on = %q", env)
	}
	setExternalBrowser(false)
	if env := bskEnv(); env != nil {
		t.Fatalf("bskEnv off = %q", env)
	}
	if st := readExternalBrowserStatus(); st.On || !st.Installed {
		t.Fatalf("status off = %+v", st)
	}
}

// A dev build has nowhere to download from: on says why instead of waiting.
func TestExternalBrowserNoDownloadAddress(t *testing.T) {
	isolateShellPrefs(t)
	withProfileRoots(t)
	t.Setenv("QIAO_BSK_DIR", filepath.Join(t.TempDir(), "bsk"))
	t.Setenv("QIAO_BSK_BASE_URL", "")
	oldBase := RuntimeBaseURL
	RuntimeBaseURL = ""
	t.Cleanup(func() { RuntimeBaseURL = oldBase })
	storeShellPref(externalBrowserPref, "on")
	if st := currentExternalBrowserStatus(); !st.On || st.Fetching || st.Error == "" {
		t.Fatalf("status = %+v", st)
	}
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatal("timed out")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// A Windows upgrade whose layout move left bsk behind (a running daemon held
// bsk.exe; the old folder is deleted later): the CLI is gone from both places,
// yet the user had it, so the first start keeps the external browser on and
// the CLI downloads again.
func TestExternalBrowserMigrationAfterLayoutMove(t *testing.T) {
	for _, step := range []string{stepLeft, stepMoved} {
		t.Run(step, func(t *testing.T) {
			isolateShellPrefs(t)
			t.Setenv("QIAO_BSK_DIR", filepath.Join(t.TempDir(), "bsk"))
			edge := filepath.Join(t.TempDir(), "Edge")
			installExtension(t, edge, "Default", browserSkillExtensionIDs[1])
			withProfileRoots(t, edge)
			state := filepath.Join(t.TempDir(), "layout.json")
			if err := writeLayoutState(state, &layoutState{Phase: phaseMoved, From: filepath.Join(t.TempDir(), "gone"), Steps: map[string]string{bskDirName: step}}); err != nil {
				t.Fatal(err)
			}
			old := bskLayoutStatePath
			bskLayoutStatePath = func() string { return state }
			t.Cleanup(func() { bskLayoutStatePath = old })
			if !externalBrowserOn() {
				t.Fatal("external browser off after the layout move left bsk behind")
			}
		})
	}
	// The record says bsk was absent and nothing is in the old folder: off.
	isolateShellPrefs(t)
	t.Setenv("QIAO_BSK_DIR", filepath.Join(t.TempDir(), "bsk"))
	edge := filepath.Join(t.TempDir(), "Edge")
	installExtension(t, edge, "Default", browserSkillExtensionIDs[1])
	withProfileRoots(t, edge)
	state := filepath.Join(t.TempDir(), "layout.json")
	if err := writeLayoutState(state, &layoutState{Phase: phaseDone, Steps: map[string]string{bskDirName: stepAbsent}}); err != nil {
		t.Fatal(err)
	}
	old := bskLayoutStatePath
	bskLayoutStatePath = func() string { return state }
	t.Cleanup(func() { bskLayoutStatePath = old })
	if externalBrowserOn() {
		t.Fatal("on without any bsk")
	}
}

// bsk still in the old %APPDATA%\Qiao (the move has not run yet) counts too.
func TestExternalBrowserMigrationOldFolder(t *testing.T) {
	isolateShellPrefs(t)
	t.Setenv("QIAO_BSK_DIR", filepath.Join(t.TempDir(), "bsk"))
	oldDir := filepath.Join(t.TempDir(), "bsk")
	writeBSKTree(t, oldDir, bskVersion)
	prev := bskOldDir
	bskOldDir = func() string { return oldDir }
	t.Cleanup(func() { bskOldDir = prev })
	edge := filepath.Join(t.TempDir(), "Edge")
	installExtension(t, edge, "Profile 1", browserSkillExtensionIDs[0])
	withProfileRoots(t, edge)
	if !externalBrowserOn() {
		t.Fatal("off with bsk in the old folder and the extension installed")
	}
}
