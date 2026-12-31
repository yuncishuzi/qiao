package app

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestResolveInstallTarget(t *testing.T) {
	root := t.TempDir()
	sys := filepath.Join(root, "Program Files")
	local := filepath.Join(root, "Local", "Qiao Community")
	roaming := filepath.Join(root, "Roaming", "Qiao Community")
	busy := filepath.Join(root, "Tools")
	mustWrite(t, filepath.Join(busy, "readme.txt"), "x")
	empty := filepath.Join(root, "Empty")
	mustMkdir(t, empty)
	old := filepath.Join(root, "OldQiao")
	mustWrite(t, filepath.Join(old, "qiao.exe"), "x")
	mustWrite(t, filepath.Join(old, installMarkerName), "")
	exeOnly := filepath.Join(root, "ExeOnly")
	mustWrite(t, filepath.Join(exeOnly, "qiao.exe"), "x")
	clash := filepath.Join(root, "Clash")
	mustWrite(t, filepath.Join(clash, "a.txt"), "x")
	mustWrite(t, filepath.Join(clash, "Qiao Community", "b.txt"), "x")
	slow := filepath.Join(root, "Slow")
	full := filepath.Join(root, "Full")
	mustMkdir(t, full) // free space is asked of the closest folder that exists
	ro := filepath.Join(root, "ReadOnly")
	emptyQiao := filepath.Join(root, "测试 目录", "Qiao Community")
	mustMkdir(t, emptyQiao)
	emptyQiaoLower := filepath.Join(root, "x", "qiao community")
	mustMkdir(t, emptyQiaoLower)
	busyQiao := filepath.Join(root, "y", "Qiao Community")
	mustWrite(t, filepath.Join(busyQiao, "notes.txt"), "x")

	env := installTargetEnv{
		SystemDirs: []string{sys},
		DataDirs:   []string{local, roaming},
		Network:    func(dir string) bool { return pathUnderDir(dir, slow) },
		FreeBytes: func(dir string) (uint64, bool) {
			if pathUnderDir(dir, full) {
				return 1 << 30, true
			}
			return 100 << 30, true
		},
		Writable: func(dir string) (bool, error) {
			if pathUnderDir(dir, ro) {
				return false, errors.New("denied")
			}
			return probeWritable(dir)
		},
	}
	cases := []struct {
		picked, dir, reason string
	}{
		{"", "", installBadPath},
		{"relative/dir", "", installBadPath},
		{`\\server\share\Qiao`, "", installNetwork},
		{filepath.Join(slow, "Qiao Community"), "", installNetwork},
		{filepath.Join(sys, "Qiao Community"), "", installSystem},
		{local, "", installData},
		{filepath.Join(roaming, "sub"), "", installData},
		{filepath.Dir(local), "", installData}, // → Local\Qiao, the data folder
		{busy, filepath.Join(busy, "Qiao Community"), ""},
		// An empty folder of the user's is not the install folder: a Qiao
		// folder goes under it (uninstall must not take the user's folder).
		{empty, filepath.Join(empty, "Qiao Community"), ""},
		{old, old, ""},
		// A picked folder with just a qiao.exe is the user's (D:\Tools with a
		// download in it), not an install folder.
		{exeOnly, filepath.Join(exeOnly, "Qiao Community"), ""},
		{clash, "", installNotEmpty},
		{filepath.Join(full, "Qiao Community"), "", installSpace},
		{filepath.Join(ro, "Qiao Community"), "", installWrite},
		{filepath.Join(root, "New"), filepath.Join(root, "New", "Qiao Community"), ""},
		// An empty folder named Qiao (made in the picker) is used as is.
		{emptyQiao, emptyQiao, ""},
		{emptyQiaoLower, emptyQiaoLower, ""},
		// Not when it holds anything of the user's, or does not exist yet.
		{busyQiao, filepath.Join(busyQiao, "Qiao Community"), ""},
		{filepath.Join(root, "Missing", "Qiao Community"), filepath.Join(root, "Missing", "Qiao Community", "Qiao Community"), ""},
	}
	for _, c := range cases {
		dir, reason := resolveInstallTarget(env, c.picked)
		if dir != c.dir || reason != c.reason {
			t.Errorf("%q: got (%q, %q), want (%q, %q)", c.picked, dir, reason, c.dir, c.reason)
		}
	}
	// The default folder (or a settled one) is checked as it is.
	if dir, reason := checkInstallDir(env, filepath.Join(root, "Programs", "Qiao Community")); dir != filepath.Join(root, "Programs", "Qiao Community") || reason != "" {
		t.Errorf("default: %q %q", dir, reason)
	}
	if _, reason := checkInstallDir(env, busy); reason != installNotEmpty {
		t.Errorf("busy as is: %q", reason)
	}
	// The writable probe takes back a folder it made.
	if _, err := os.Stat(filepath.Join(root, "New", "Qiao Community")); err == nil {
		t.Error("probe left the folder behind")
	}
	if _, err := os.Stat(filepath.Join(busy, "Qiao Community")); err == nil {
		t.Error("probe left Tools\\Qiao behind")
	}
}

func TestInstallReasonTexts(t *testing.T) {
	for _, ui := range []uiText{uiZH, uiEN} {
		for _, r := range []string{installBadPath, installNetwork, installSystem, installData, installNotEmpty, installSpace, installWrite} {
			if strings.TrimSpace(ui.InstallReasons[r]) == "" {
				t.Errorf("no text for %s", r)
			}
		}
		if installReasonText(ui, "unknown") != ui.InstallReasons[installBadPath] {
			t.Error("unknown reason")
		}
	}
}

func TestSafeTreeToRemove(t *testing.T) {
	root := t.TempDir()
	home := filepath.Join(root, "Users", "a")
	appdata := filepath.Join(home, "AppData", "Roaming")
	protected := []string{home, appdata, filepath.Join(root, "Program Files")}
	cases := map[string]bool{
		filepath.Join(appdata, "Qiao Community"):       true,
		filepath.Join(root, "D", "Qiao Community"):     true,
		appdata:                              false,
		filepath.Join(home, "AppData"):       false,
		home:                                 false,
		filepath.Join(root, "Users"):         false,
		string(filepath.Separator):           false,
		"":                                   false,
		"relative":                           false,
		filepath.Join(root, "Program Files"): false,
	}
	for dir, want := range cases {
		if got := safeTreeToRemove(dir, protected); got != want {
			t.Errorf("%q: %v", dir, got)
		}
	}
}

func TestIsQiaoInstallDir(t *testing.T) {
	cases := []struct {
		names           []string
		strict, relaxed bool
	}{
		{[]string{installMarkerName}, true, true},
		{[]string{"qiao.exe", "dsh-runtime"}, true, true},
		// What an uninstall run from the installed exe leaves: only for a
		// folder Qiao chose itself.
		{[]string{"qiao.exe"}, false, true},
		{[]string{"qiao.exe", "qiao.exe.old-20261130", "qiao-update-0.1.90.exe", "qiao.exe.tmp"}, false, true},
		// Anything Qiao writes there counts for its own folder (a half-cleaned
		// old install); only the user's pick needs the strict rule.
		{[]string{"qiao.exe", "bin"}, false, true},
		{[]string{"qiao.exe", "notes.txt"}, false, false},
		{[]string{"bin"}, false, false},
		{[]string{"bin", "plugins", "update"}, false, false},
		{[]string{"qiao-update-0.1.90.exe"}, false, true},
		{[]string{"bin", "notes.txt"}, false, false},
		{nil, false, false},
	}
	for _, c := range cases {
		if got := isQiaoInstallDir(c.names); got != c.strict {
			t.Errorf("strict %v: %v", c.names, got)
		}
		if got := isQiaoInstallLeftover(c.names); got != c.relaxed {
			t.Errorf("relaxed %v: %v", c.names, got)
		}
	}
}

// Reinstalling after an uninstall that could not delete the running
// qiao.exe (or after a first install that stopped after the copy).
func TestCheckInstallDirAfterUninstallLeftover(t *testing.T) {
	root := t.TempDir()
	def := filepath.Join(root, "Programs", "Qiao Community")
	mustWrite(t, filepath.Join(def, "qiao.exe"), "x")
	env := installTargetEnv{Writable: probeWritable}
	if dir, reason := checkInstallDir(env, def); dir != def || reason != "" {
		t.Fatalf("leftover qiao.exe: %q %q", dir, reason)
	}
	mustWrite(t, filepath.Join(def, "notes.txt"), "x")
	if _, reason := checkInstallDir(env, def); reason != installNotEmpty {
		t.Fatalf("with someone else's file: %q", reason)
	}
}
