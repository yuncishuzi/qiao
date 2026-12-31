package app

import (
	"path/filepath"
	"testing"
)

func TestWorkbenchDirSharedUnderLocalData(t *testing.T) {
	t.Setenv("QIAO_WORKBENCH_DIR", "")
	if got, want := workbenchDir(), filepath.Join(localDataDir(), "workbench"); got != want {
		t.Fatalf("workbenchDir() = %q, want %q", got, want)
	}
	t.Setenv("QIAO_WORKBENCH_DIR", "/tmp/wb")
	if got := workbenchDir(); got != "/tmp/wb" {
		t.Fatalf("override: got %q", got)
	}
}
