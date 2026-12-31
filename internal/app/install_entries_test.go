package app

import (
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"
)

// Files other branches write into the install folder; an uninstall that
// leaves any of them makes the next first install refuse the folder
// (2026-12-01: external-browser.json).
func TestKnownInstallDirFilesAreOwn(t *testing.T) {
	for _, name := range []string{
		"qiao.exe", "qiao.exe.old-20261201", "qiao-update-0.1.90.exe", installMarkerName,
		"dsh-runtime", "dsh-runtime.prev", "dsh-runtime.tmp", "dsh-runtime.slim.part", "dsh-runtime.noslim",
		"office", "bsk", "oa-cli", "update", "plugins", "bin", "kb-plugin", "qiao.patch.yml", "office-status.json",
		"startup.pack", "startup-hook.mjs", ".qiao-linkprobe-12345",
		"external-browser.json",             // fix/ext-browser-optin
		"update-notes.json", "last-version", // feat/release-notes
	} {
		if !isOwnInstallEntry(name) {
			t.Errorf("%s is not listed (programEntries / installDirPrefixes)", name)
		}
	}
	for _, name := range []string{"notes.txt", "MyApp", "binx", "Qiao Community"} {
		if isOwnInstallEntry(name) {
			t.Errorf("%s taken for Qiao's", name)
		}
	}
}

// Every literal file name the code joins onto the install folder is listed:
// the next new file cannot be forgotten without this failing.
func TestInstallDirWritersAreListed(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	re := regexp.MustCompile(`(?:filepath\.Join\(\s*(?:installDir\(\)|filepath\.Dir\(\s*(?:updateDir|runtimeCacheDir|pluginsDir|officeDir|bskDir|oaCLIDir)\(\)\s*\))\s*,\s*|installDirPath\(\s*)"([^"]+)"`)
	var found []string
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range re.FindAllStringSubmatch(string(b), -1) {
			name := strings.SplitN(filepath.ToSlash(m[1]), "/", 2)[0]
			found = append(found, f+": "+name)
			if !isOwnInstallEntry(name) {
				t.Errorf("%s writes %q into the install folder; add it to programEntries (layout.go)", f, name)
			}
		}
	}
	sort.Strings(found)
	t.Logf("install-folder writers: %v", found)
}

// A half-cleaned old install in the default folder never blocks the
// reinstall; one file of someone else's does.
func TestLeftoverOwnEntriesOnly(t *testing.T) {
	if !isQiaoInstallLeftover([]string{"external-browser.json"}) {
		t.Error("external-browser.json alone")
	}
	if !isQiaoInstallLeftover([]string{"qiao.exe", "update-notes.json", "last-version", "dsh-runtime.slim.part", ".qiao-linkprobe-1"}) {
		t.Error("own leftovers")
	}
	if isQiaoInstallLeftover([]string{"external-browser.json", "notes.txt"}) {
		t.Error("a foreign file accepted")
	}
	if isQiaoInstallLeftover(nil) {
		t.Error("empty")
	}
	root := t.TempDir()
	def := filepath.Join(root, "Programs", "Qiao Community")
	mustWrite(t, filepath.Join(def, "external-browser.json"), "{}")
	env := installTargetEnv{Writable: probeWritable}
	if dir, reason := checkInstallDir(env, def); dir != def || reason != "" {
		t.Fatalf("reinstall after a partial uninstall: %q %q", dir, reason)
	}
	// A picked folder still needs the strict rule.
	if dir, _ := resolveInstallTarget(env, def); dir != filepath.Join(def, "Qiao Community") {
		t.Fatalf("picked folder with leftovers used as is: %q", dir)
	}
}

func TestCleanOldUninstallCopies(t *testing.T) {
	dir := t.TempDir()
	now := time.Now()
	old := now.Add(-time.Hour)
	for _, n := range []string{"qiao-uninstall-1-20261130.exe", "qiao-uninstall-1-20261130.json", "qiao-uninstall-2-new.exe", "other.exe"} {
		mustWrite(t, filepath.Join(dir, n), "x")
	}
	for _, n := range []string{"qiao-uninstall-1-20261130.exe", "qiao-uninstall-1-20261130.json", "other.exe"} {
		if err := os.Chtimes(filepath.Join(dir, n), old, old); err != nil {
			t.Fatal(err)
		}
	}
	cleanOldUninstallCopies(dir, now)
	if got := strings.Join(dirNames(dir), ","); got != "other.exe,qiao-uninstall-2-new.exe" {
		t.Fatalf("left %s", got)
	}
}

// Only the siblings the install code makes, never any "<name>.<suffix>":
// a user's office.docx or update.zip is not Qiao's (review 2026-12-01).
func TestOwnEntriesExactSuffixesOnly(t *testing.T) {
	for _, name := range []string{"office.docx", "update.zip", "bin.bak", "plugins.txt", "last-version.txt", "bsk.png", "qiao.exe.lnk", "dsh-runtime.zip"} {
		if isOwnInstallEntry(name) {
			t.Errorf("%s taken for Qiao's", name)
		}
	}
	for _, name := range []string{"dsh-runtime.part", "dsh-runtime.part.json", "dsh-runtime.old-20261201-101010", "office.old", "qiao.exe.tmp", "qiao.exe.old", ".qiao-discard-dsh-runtime-1"} {
		if !isOwnInstallEntry(name) {
			t.Errorf("%s not taken for Qiao's", name)
		}
	}
}

// The leftover rule needs one unmistakably Qiao entry, and a user's pick
// (resolveInstallTarget → X\Qiao) with generic names in it is refused.
func TestLeftoverNeedsQiaoUniqueEntry(t *testing.T) {
	for _, names := range [][]string{{"bin"}, {"update"}, {"plugins"}, {"office", "bsk", "last-version"}, {"office.docx"}} {
		if isQiaoInstallLeftover(names) {
			t.Errorf("%v accepted", names)
		}
	}
	for _, names := range [][]string{{"external-browser.json"}, {"bin", "update-notes.json"}, {"dsh-runtime.part"}, {"qiao-update-0.1.90.exe"}} {
		if !isQiaoInstallLeftover(names) {
			t.Errorf("%v refused", names)
		}
	}
	root := t.TempDir()
	env := installTargetEnv{Writable: probeWritable}
	for i, files := range [][]string{{"bin/x"}, {"office.docx"}} {
		apps := filepath.Join(root, "Apps"+string(rune('A'+i)))
		mustWrite(t, filepath.Join(apps, "notes.txt"), "x") // non-empty: Qiao goes into Apps\Qiao
		for _, f := range files {
			mustWrite(t, filepath.Join(apps, "Qiao Community", filepath.FromSlash(f)), "x")
		}
		if dir, reason := resolveInstallTarget(env, apps); reason != installNotEmpty {
			t.Errorf("%v in a picked X\\Qiao: (%q, %q)", files, dir, reason)
		}
	}
	// The real-Windows case: the default folder with only the switch file.
	def := filepath.Join(root, "Programs", "Qiao Community")
	mustWrite(t, filepath.Join(def, "external-browser.json"), "{}")
	if dir, reason := checkInstallDir(env, def); dir != def || reason != "" {
		t.Fatalf("default folder: (%q, %q)", dir, reason)
	}
}

// Review round 2: names the install code makes that the tight rule missed.
func TestOwnEntriesRound2(t *testing.T) {
	for _, name := range []string{"dsh-runtime.slim.part.json", "startup.pack.bad", ".qiao-update-staging-123"} {
		if !isOwnInstallEntry(name) {
			t.Errorf("%s not Qiao's", name)
		}
		if !isQiaoUniqueEntry(name) && name != "dsh-runtime.slim.part.json" {
			t.Errorf("%s not unique to Qiao", name)
		}
	}
	if !isQiaoUniqueEntry("dsh-runtime.slim.part.json") {
		t.Error("runtime part metadata not unique")
	}
	for _, name := range []string{"anything.bad", "office.bad", ".qiao-discard-x", ".qiao-linkprobe-1"} {
		want := strings.HasPrefix(name, ".qiao-")
		if isQiaoUniqueEntry(name) != want {
			t.Errorf("%s unique = %v", name, !want)
		}
	}
	if !isQiaoInstallLeftover([]string{"bin", ".qiao-discard-dsh-runtime-1"}) {
		t.Error("a discard tree is Qiao's")
	}
}

// A partial uninstall (a locked bsk) keeps the marker, so the folder still
// counts as Qiao's and the next first install goes ahead.
func TestRemoveNowMarkerLast(t *testing.T) {
	install := filepath.Join(t.TempDir(), "Programs", "Qiao Community")
	mustWrite(t, filepath.Join(install, "bsk", "bsk.exe"), "x")
	mustWrite(t, filepath.Join(install, installMarkerName), "")
	p := uninstallPlan{InstallDir: install, Entries: []string{
		filepath.Join(install, installMarkerName), // directory order: the marker first
		filepath.Join(install, "bsk"),
	}}
	old := removeEntry
	t.Cleanup(func() { removeEntry = old })
	removeEntry = func(path string) error {
		if filepath.Base(path) == "bsk" {
			return errors.New("being used by another process")
		}
		return os.RemoveAll(path)
	}
	p.removeNow()
	names := dirNames(install)
	if strings.Join(names, ",") != installMarkerName+",bsk" {
		t.Fatalf("left %v (the marker must stay while bsk does)", names)
	}
	env := installTargetEnv{Writable: probeWritable}
	if dir, reason := checkInstallDir(env, install); dir != install || reason != "" {
		t.Fatalf("reinstall after a partial uninstall: (%q, %q)", dir, reason)
	}
	// The lock lets go (the cleanup process's next try): all goes.
	removeEntry = os.RemoveAll
	p.removeNow()
	if _, err := os.Stat(install); err == nil {
		t.Fatalf("left %v", dirNames(install))
	}
}
