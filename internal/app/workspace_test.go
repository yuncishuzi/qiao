package app

import (
	"path/filepath"
	"testing"
)

// isolateConfigDir points every per-user directory at a temporary one.
func isolateConfigDir(t *testing.T) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("APPDATA", home)
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("DSH_HOME", "")
}

func TestLocalHome(t *testing.T) {
	isolateConfigDir(t)
	want := filepath.Join(userDataDir("accounts"), "local", "local")
	if got := session.home(); got != want {
		t.Fatalf("home = %s, want %s", got, want)
	}
	if !isWorkspaceHome(want) {
		t.Fatalf("%s is not taken for a workspace home", want)
	}
	dir := t.TempDir()
	t.Setenv("DSH_HOME", dir)
	if got := session.home(); got != dir {
		t.Fatalf("DSH_HOME override = %s", got)
	}
}

func TestSessionEnvHasNoPlatform(t *testing.T) {
	for _, kv := range session.env() {
		if len(kv) >= 3 && kv[:3] == "KB_" {
			t.Fatalf("the local session sets %s", kv)
		}
	}
}
