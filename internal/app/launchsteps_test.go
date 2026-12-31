package app

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestLaunchStepsLine(t *testing.T) {
	now := time.Unix(1000, 0)
	clock := func() time.Time { return now }
	s := newLaunchSteps(clock)
	now = now.Add(3 * time.Millisecond)
	s.mark("resolve")
	now = now.Add(5003 * time.Millisecond)
	s.mark("env")
	got := s.line()
	want := "resolve 3ms, env 5.003s; total 5.006s"
	if got != want {
		t.Fatalf("line = %q, want %q", got, want)
	}
	var none *launchSteps
	none.mark("x") // no panic
	if none.line() != "" {
		t.Fatal("nil line")
	}
}

// Putting the shim folder on the user's PATH waits for a broadcast to every
// window on Windows (up to 5 s each): it must not hold up dsh's start.
func TestEnsureDSHShimPersistsPATHInBackground(t *testing.T) {
	t.Setenv("DSH_SKIP_LOGIN_PATH", "")
	wd := t.TempDir()
	bin := filepath.Join(wd, "bin")
	root := filepath.Join(wd, "runtime")
	t.Setenv("DSH_BIN_DIR", bin)
	t.Setenv("PATH", "/usr/bin")
	writeRuntimeTree(t, root, bundledDSHVersion())
	release := make(chan struct{})
	var calls atomic.Int32
	old := persistShimPATH
	persistShimPATH = func(dir string) error {
		calls.Add(1)
		<-release
		return nil
	}
	t.Cleanup(func() {
		persistShimPATH = old
		shimPATHMu.Lock()
		delete(shimPATHDone, bin)
		shimPATHMu.Unlock()
	})
	done := make(chan error, 1)
	go func() { done <- ensureDSHShim(root) }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("ensureDSHShim waited for the PATH update")
	}
	if !pathHasDir(os.Getenv("PATH"), bin) {
		t.Fatal("this process's PATH has no shim folder")
	}
	close(release)
	shimPATHWG.Wait()
	// A dsh restart in the same run does not do it again.
	if err := ensureDSHShim(root); err != nil {
		t.Fatal(err)
	}
	shimPATHWG.Wait()
	if n := calls.Load(); n != 1 {
		t.Fatalf("persistShimPATH called %d times", n)
	}
}

func TestWriteDSHShimSkipsUnchanged(t *testing.T) {
	dir := t.TempDir()
	if err := writeDSHShim(dir, "/rt/node", "/rt/bin.js"); err != nil {
		t.Fatal(err)
	}
	name := "dsh"
	if runtime.GOOS == "windows" {
		name = "dsh.cmd"
	}
	p := filepath.Join(dir, name)
	old := time.Now().Add(-time.Hour).Truncate(time.Second)
	if err := os.Chtimes(p, old, old); err != nil {
		t.Fatal(err)
	}
	if err := writeDSHShim(dir, "/rt/node", "/rt/bin.js"); err != nil {
		t.Fatal(err)
	}
	if fi, _ := os.Stat(p); !fi.ModTime().Equal(old) {
		t.Fatal("unchanged shim rewritten")
	}
	if err := writeDSHShim(dir, "/rt2/node", "/rt2/bin.js"); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(p); !strings.Contains(string(b), "rt2") {
		t.Fatalf("changed shim not rewritten: %s", b)
	}
}
