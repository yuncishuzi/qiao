package app

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestUnixShimBody(t *testing.T) {
	body := unixShimBody(`/opt/dsh/node`, `/opt/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`)
	if !strings.Contains(body, shimMarker) {
		t.Fatal("missing marker")
	}
	if !strings.Contains(body, `'/opt/dsh/node'`) {
		t.Fatalf("node: %s", body)
	}
	if !strings.Contains(body, `"$@"`) {
		t.Fatal("missing args")
	}
}

func TestWindowsShimBody(t *testing.T) {
	body := windowsShimBody(`C:\App Data\node.exe`, `C:\App Data\bin.js`)
	if !strings.Contains(body, shimMarker) {
		t.Fatal("missing marker")
	}
	if !strings.Contains(body, `"C:\App Data\node.exe"`) {
		t.Fatalf("node: %s", body)
	}
	if !strings.Contains(body, "%*") {
		t.Fatal("missing args")
	}
}

// 2026-11-16: a Chinese user name written into dsh.cmd as UTF-8 is read as
// GBK by cmd.exe. The profile part must come from the environment.
func TestWindowsShimBodyKeepsUserNameOut(t *testing.T) {
	t.Setenv("USERPROFILE", `C:\Users\江晓敏`)
	t.Setenv("APPDATA", `C:\Users\江晓敏\AppData\Roaming`)
	t.Setenv("LOCALAPPDATA", `C:\Users\江晓敏\AppData\Local`)
	body := windowsShimBody(`C:\Users\江晓敏\AppData\Roaming\Qiao\runtime\node.exe`, `c:\users\江晓敏\AppData\Roaming\Qiao\runtime\100%\bin.js`)
	if !strings.Contains(body, `"%APPDATA%\Qiao\runtime\node.exe"`) {
		t.Fatalf("node: %s", body)
	}
	if !strings.Contains(body, `"%APPDATA%\Qiao\runtime\100%%\bin.js"`) {
		t.Fatalf("bin.js (case-insensitive prefix, %% doubled): %s", body)
	}
	for i := 0; i < len(body); i++ {
		if body[i] >= 0x80 {
			t.Fatalf("non-ASCII byte at %d: %s", i, body)
		}
	}
	if got := cmdPath(`C:\Users\江晓敏x\a.exe`); got != `C:\Users\江晓敏x\a.exe` {
		t.Fatalf("prefix must end at a separator: %s", got)
	}
}

func TestEnsureDSHShimWrites(t *testing.T) {
	t.Setenv("DSH_SKIP_LOGIN_PATH", "1")
	wd := t.TempDir()
	bin := filepath.Join(wd, "bin")
	root := filepath.Join(wd, "runtime")
	t.Setenv("DSH_BIN_DIR", bin)
	writeRuntimeTree(t, root, bundledDSHVersion())
	if err := ensureDSHShim(root); err != nil {
		t.Fatal(err)
	}
	name := "dsh"
	if runtime.GOOS == "windows" {
		name = "dsh.cmd"
	}
	path := filepath.Join(bin, name)
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), shimMarker) {
		t.Fatalf("shim: %s", b)
	}
	if !isDSHGoShim(path) {
		t.Fatal("isDSHGoShim")
	}
}

func TestResolveSkipsOwnShimUsesCache(t *testing.T) {
	wd := t.TempDir()
	t.Chdir(wd)
	t.Setenv("DSH_SKIP_LOGIN_PATH", "1")
	t.Setenv("DSH_EXE", "")
	t.Setenv("DSH_REPO", filepath.Join(wd, "missing-repo"))
	cache := filepath.Join(wd, "cache")
	bin := filepath.Join(wd, "bin")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	t.Setenv("DSH_BIN_DIR", bin)
	node := writeRuntimeTree(t, cache, bundledDSHVersion())
	if err := os.MkdirAll(bin, 0o755); err != nil {
		t.Fatal(err)
	}
	shim := filepath.Join(bin, "dsh")
	if runtime.GOOS == "windows" {
		shim = filepath.Join(bin, "dsh.cmd")
	}
	if err := os.WriteFile(shim, []byte("REM "+shimMarker+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	prev := lookPath
	prevDirs := extraBinDirsFn
	lookPath = func(name string) (string, error) {
		if name == "dsh" {
			return shim, nil
		}
		return "", exec.ErrNotFound
	}
	extraBinDirsFn = func() []string { return []string{bin} }
	t.Cleanup(func() {
		lookPath = prev
		extraBinDirsFn = prevDirs
	})
	r, err := DSHConfig{}.resolve()
	if err != nil {
		t.Fatal(err)
	}
	if r.Kind != sourceCache || r.Argv[0] != node {
		t.Fatalf("got kind=%s argv=%v", r.Kind, r.Argv)
	}
}

func TestLaunchEnvPrependsShimAndNode(t *testing.T) {
	t.Setenv("DSH_SKIP_LOGIN_PATH", "1")
	wd := t.TempDir()
	bin := filepath.Join(wd, "bin")
	cache := filepath.Join(wd, "cache")
	t.Setenv("DSH_BIN_DIR", bin)
	t.Setenv("PATH", "/usr/bin")
	writeRuntimeTree(t, cache, bundledDSHVersion())
	env := launchEnv("/tmp/dsh-home", resolvedDSH{Kind: sourceCache, Path: cache})
	var path, home, version, logs string
	for _, e := range env {
		k, v, ok := strings.Cut(e, "=")
		if !ok {
			continue
		}
		if strings.EqualFold(k, "PATH") {
			path = v
		}
		if k == "DSH_HOME" {
			home = v
		}
		if k == "QIAO_VERSION" {
			version = v
		}
		if k == "QIAO_LOG_DIR" {
			logs = v
		}
	}
	if home != "/tmp/dsh-home" {
		t.Fatalf("DSH_HOME=%s", home)
	}
	// The plugin that attaches qiao.log to a feedback reads the folder from here.
	if logs != logDir() {
		t.Fatalf("QIAO_LOG_DIR=%q, want %q", logs, logDir())
	}
	if version != shellVersion() {
		t.Fatalf("QIAO_VERSION=%q, want %q", version, shellVersion())
	}
	dirs := splitPATH(path)
	if len(dirs) < 3 || !sameFilePath(dirs[0], bin) || !sameFilePath(dirs[1], cache) {
		t.Fatalf("PATH=%q", path)
	}
}

func TestLaunchEnvPathSourceSkipsShim(t *testing.T) {
	t.Setenv("DSH_SKIP_LOGIN_PATH", "1")
	wd := t.TempDir()
	t.Setenv("DSH_BIN_DIR", filepath.Join(wd, "bin"))
	env := launchEnv("/tmp/dsh-home", resolvedDSH{Kind: sourcePath, Path: filepath.Join(wd, "dsh")})
	if _, err := os.Stat(filepath.Join(wd, "bin")); err == nil {
		t.Fatal("should not create bin for PATH source")
	}
	foundHome := false
	for _, e := range env {
		if e == "DSH_HOME=/tmp/dsh-home" {
			foundHome = true
		}
	}
	if !foundHome {
		t.Fatal("DSH_HOME")
	}
}

func TestPrependPATHReplacesExisting(t *testing.T) {
	sep := string(os.PathListSeparator)
	got := prependPATH([]string{"FOO=1", "PATH=/usr/bin", "BAR=2"}, "/shim", "/node")
	var path string
	nPATH := 0
	for _, e := range got {
		k, v, ok := strings.Cut(e, "=")
		if ok && strings.EqualFold(k, "PATH") {
			nPATH++
			path = v
		}
	}
	if nPATH != 1 {
		t.Fatalf("PATH entries = %d", nPATH)
	}
	want := "/shim" + sep + "/node" + sep + "/usr/bin"
	if path != want {
		t.Fatalf("got %q want %q", path, want)
	}
}

func TestAppendUserPATH(t *testing.T) {
	sep := string(os.PathListSeparator)
	got, changed := appendUserPATH("/a"+sep+"/b", "/c")
	if !changed || got != "/a"+sep+"/b"+sep+"/c" {
		t.Fatalf("got %q changed=%v", got, changed)
	}
	got, changed = appendUserPATH("/a"+sep+"/c", "/c")
	if changed || got != "/a"+sep+"/c" {
		t.Fatalf("idempotent: %q changed=%v", got, changed)
	}
}

func TestRemoveUserPATH(t *testing.T) {
	sep := string(os.PathListSeparator)
	got, changed := removeUserPATH("/a"+sep+"/c"+sep+"/b", "/c")
	if !changed || got != "/a"+sep+"/b" {
		t.Fatalf("got %q changed=%v", got, changed)
	}
	got, changed = removeUserPATH("/a"+sep+"/b", "/c")
	if changed || got != "/a"+sep+"/b" {
		t.Fatalf("missing: %q changed=%v", got, changed)
	}
	next, _ := appendUserPATH("/a", "/c")
	next, changed = removeUserPATH(next, "/c")
	if !changed || next != "/a" {
		t.Fatalf("round-trip %q changed=%v", next, changed)
	}
}

func TestIsDSHGoShimMarker(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("DSH_BIN_DIR", filepath.Join(dir, "other"))
	p := filepath.Join(dir, "dsh")
	if err := os.WriteFile(p, []byte("#!/bin/sh\n# "+shimMarker+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if !isDSHGoShim(p) {
		t.Fatal("marker")
	}
	plain := filepath.Join(dir, "real")
	if err := os.WriteFile(plain, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if isDSHGoShim(plain) {
		t.Fatal("plain file")
	}
	// dsh-go's shim on PATH is a client shim, not a global dsh install.
	other := filepath.Join(dir, "dsh-go-dsh")
	if err := os.WriteFile(other, []byte("#!/bin/sh\n# "+dshGoShimMarker+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if !isDSHGoShim(other) {
		t.Fatal("dsh-go marker")
	}
	if hasShimMarker(other) {
		t.Fatal("dsh-go shim must not count as ours")
	}
}

func TestCmdPathFromNonASCIIInstallDir(t *testing.T) {
	t.Setenv("LOCALAPPDATA", "")
	t.Setenv("APPDATA", "")
	t.Setenv("USERPROFILE", "")
	install := filepath.Join(t.TempDir(), "软件", "Qiao")
	shimDir := filepath.Join(install, "bin")
	node := filepath.Join(install, "dsh-runtime", "node.exe")
	got := cmdPathFrom(shimDir, node)
	if got != `%~dp0..\dsh-runtime\node.exe` {
		t.Fatalf("got %q", got)
	}
	// ASCII paths are written as before.
	plain := filepath.Join(string(filepath.Separator)+"D", "Qiao", "dsh-runtime", "node.exe")
	if got := cmdPathFrom(filepath.Join(string(filepath.Separator)+"D", "Qiao", "bin"), plain); got != plain {
		t.Fatalf("ascii got %q", got)
	}
	// Outside the install folder: left as it is.
	other := filepath.Join(t.TempDir(), "别处", "node.exe")
	if got := cmdPathFrom(shimDir, other); got != other {
		t.Fatalf("other got %q", got)
	}
	if body := windowsShimBodyIn(shimDir, node, filepath.Join(install, "dsh-runtime", "dsh.js")); !isASCII(body) {
		t.Fatalf("shim body not ASCII: %q", body)
	}
}

func TestReplaceUserPATH(t *testing.T) {
	sep := string(os.PathListSeparator)
	oldDir, newDir := filepath.Join("r", "Qiao", "bin"), filepath.Join("l", "Programs", "Qiao", "bin")
	got, changed := replaceUserPATH("a"+sep+oldDir+sep+"b", oldDir, newDir)
	if !changed || got != "a"+sep+"b"+sep+newDir {
		t.Fatalf("got %q %v", got, changed)
	}
	if got, changed := replaceUserPATH("a"+sep+"b", oldDir, newDir); changed || got != "a"+sep+"b" {
		t.Fatalf("untouched: %q %v", got, changed)
	}
	if got, _ := replaceUserPATH(oldDir+sep+newDir, oldDir, newDir); got != newDir {
		t.Fatalf("dedupe: %q", got)
	}
}
