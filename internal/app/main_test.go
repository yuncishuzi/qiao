package app

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// testRoot is where every test's user directories point: the package's tests
// must never write into the real user config (last-version, update-notes.json,
// ready.json … once polluted a real Mac).
var testRoot string

// isolateUserDirs points every user directory at a fresh temp root (called from
// TestMain in theme_test.go) and returns it.
func isolateUserDirs() string {
	root, err := os.MkdirTemp("", "qiao-app-test-")
	if err != nil {
		panic(err)
	}
	testRoot = root
	for k, v := range map[string]string{
		"HOME":            root,
		"USERPROFILE":     root,
		"XDG_CONFIG_HOME": filepath.Join(root, "config"),
		"XDG_DATA_HOME":   filepath.Join(root, "data"),
		"APPDATA":         filepath.Join(root, "appdata"),
		"LOCALAPPDATA":    filepath.Join(root, "localappdata"),
		"QIAO_UPDATE_DIR": filepath.Join(root, "update"),
	} {
		os.Setenv(k, v)
	}
	return root
}

// Guard: the paths the update-notes code writes to stay under the test root.
func TestUserDirsAreIsolated(t *testing.T) {
	for _, p := range []string{updateNotesPath(), lastVersionPath(), updateReadyPath()} {
		if !strings.HasPrefix(p, testRoot) {
			t.Fatalf("%s is outside the test root %s; a test would write into the real user directory", p, testRoot)
		}
	}
	for _, d := range []string{installDir(), localDataDir(), roamingDir()} {
		if !strings.HasPrefix(d, testRoot) {
			t.Fatalf("user dir %s is outside the test root %s", d, testRoot)
		}
	}
}
