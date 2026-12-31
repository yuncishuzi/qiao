package app

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestSkipSelfInstallInDev(t *testing.T) {
	if selfInstallEnabled {
		t.Skip("production builds self-install")
	}
	if !skipSelfInstall() {
		t.Fatal("dev/test builds must not self-install")
	}
}

func TestExeInSourceTree(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "go.mod"), []byte("module x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	inBin := filepath.Join(root, "bin", installExeName)
	if !exeInSourceTree(inBin) {
		t.Fatal("repo bin")
	}
	if exeInSourceTree(filepath.Join(t.TempDir(), installExeName)) {
		t.Fatal("standalone download")
	}
}

func TestWantsUninstall(t *testing.T) {
	if wantsUninstall([]string{"qiao.exe"}) {
		t.Fatal("plain launch")
	}
	if !wantsUninstall([]string{"qiao.exe", uninstallArg}) {
		t.Fatal("uninstall flag")
	}
}

func TestQuotedUninstallCmd(t *testing.T) {
	got := quotedUninstallCmd(`C:\Users\a\AppData\Roaming\dsh-go\qiao.exe`)
	if !strings.HasPrefix(got, `"`) || !strings.Contains(got, uninstallArg) {
		t.Fatalf("got %q", got)
	}
}

func TestInstallExePath(t *testing.T) {
	got := installExePath()
	if filepath.Base(got) != installExeName {
		t.Fatalf("got %q", got)
	}
	if filepath.Dir(got) != dshGoDir() {
		t.Fatalf("dir %q", got)
	}
}

func TestIsInstalledExe(t *testing.T) {
	if !isInstalledExe(installExePath()) {
		t.Fatal("install path")
	}
	other := filepath.Join(t.TempDir(), installExeName)
	if isInstalledExe(other) {
		t.Fatal("other location")
	}
}

func TestPathUnderDir(t *testing.T) {
	root := filepath.Join(t.TempDir(), "dsh-go")
	if !pathUnderDir(filepath.Join(root, "qiao.exe"), root) {
		t.Fatal("child")
	}
	if pathUnderDir(filepath.Join(t.TempDir(), "other.exe"), root) {
		t.Fatal("other tree")
	}
}

func TestUninstallPlanCoversRuntime(t *testing.T) {
	isolateConfigDir(t)
	p := planUninstall(true)
	if len(p.Trees) == 0 {
		t.Fatal("empty")
	}
	// Off Windows (and in the old single folder) everything is one tree.
	foundInstall := false
	for _, dir := range p.Trees {
		if strings.EqualFold(dir, filepath.Clean(dshGoDir())) {
			foundInstall = true
		}
	}
	if !foundInstall || p.InstallDir != "" {
		t.Fatalf("plan %+v", p)
	}
	// A runtime set elsewhere goes as its own tree.
	rt := filepath.Join(t.TempDir(), "rt")
	t.Setenv("DSH_RUNTIME_DIR", rt)
	found := false
	for _, dir := range planUninstall(true).Trees {
		found = found || dir == rt
	}
	if !found {
		t.Fatalf("runtime %s missing", rt)
	}
}

// A picked install folder: only Qiao's own entries go, then the folder if
// that left it empty; whatever the user put there stays.
func TestUninstallPlanInstallDirEntriesOnly(t *testing.T) {
	isolateConfigDir(t)
	root := t.TempDir()
	install := filepath.Join(root, "软件", "Qiao")
	local := filepath.Join(root, "Local", "Qiao")
	for _, f := range []string{"qiao.exe", "qiao.exe.old-1", "qiao-update-0.1.90.exe", installMarkerName,
		"dsh-runtime/node.exe", "dsh-runtime.prev/node.exe", "plugins/a.js", "bin/dsh.cmd", "startup.pack",
		"startup-hook.mjs", "qiao.patch.yml", "office/x", "update/ready.json", "my-notes.txt", "MyApp/app.exe"} {
		mustWrite(t, filepath.Join(install, filepath.FromSlash(f)), "x")
	}
	mustWrite(t, filepath.Join(local, "workspaces", "org", "a"), "x")
	setActiveLayout(dirLayout{Install: install, Local: local, Roaming: dshGoDir()})
	t.Cleanup(func() { layoutMu.Lock(); activeLayout = nil; layoutMu.Unlock() })
	p := planUninstall(true)
	if p.InstallDir != install {
		t.Fatalf("install dir %q", p.InstallDir)
	}
	for _, tree := range p.Trees {
		if pathUnderDir(install, tree) {
			t.Fatalf("install folder removed as a tree via %s", tree)
		}
	}
	p.removeNow()
	left := dirNames(install)
	if strings.Join(left, ",") != "MyApp,my-notes.txt" {
		t.Fatalf("left %v", left)
	}
	if _, err := os.Stat(local); err == nil {
		t.Fatal("local data kept")
	}
	// Nothing of the user's: the folder goes too.
	_ = os.RemoveAll(filepath.Join(install, "MyApp"))
	_ = os.Remove(filepath.Join(install, "my-notes.txt"))
	mustWrite(t, filepath.Join(install, "qiao.exe"), "x")
	planUninstall(true).removeNow()
	if _, err := os.Stat(install); err == nil {
		t.Fatal("empty install folder kept")
	}
	if _, err := os.Stat(filepath.Dir(install)); err != nil {
		t.Fatal("the user's parent folder removed")
	}
}

func TestCopyFile(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src.exe")
	dst := filepath.Join(dir, "sub", "dst.exe")
	if err := os.WriteFile(src, []byte("payload"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := copyFile(src, dst); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(dst)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "payload" {
		t.Fatalf("got %q", got)
	}
	if err := copyFile(dst, dst); err != nil {
		t.Fatal(err)
	}
}

func TestReplaceRunningPrompt(t *testing.T) {
	got := replaceRunningPrompt(uiZH, "0.1.57", "0.1.58")
	if !strings.Contains(got, "Qiao 0.1.57 正在运行") || !strings.Contains(got, "新版 0.1.58") {
		t.Fatalf("zh prompt: %q", got)
	}
	got = replaceRunningPrompt(uiZH, "", "0.1.58")
	if !strings.HasPrefix(got, "Qiao 正在运行") {
		t.Fatalf("unknown running version: %q", got)
	}
	got = replaceRunningPrompt(uiEN, "0.1.57", "")
	if !strings.Contains(got, "Qiao 0.1.57 is running") || !strings.Contains(got, "the new version,") {
		t.Fatalf("en prompt: %q", got)
	}
}

func TestUninstallPlanRoundTripAndSanitize(t *testing.T) {
	root := t.TempDir()
	home := filepath.Join(root, "Users", "张 三")
	install := filepath.Join(root, "D", "我的 软件", "Qiao")
	p := uninstallPlan{
		Trees:      []string{filepath.Join(home, "AppData", "Local", "Qiao"), filepath.Join(home, "AppData", "Roaming", "Qiao")},
		InstallDir: install,
		Entries:    []string{filepath.Join(install, "qiao.exe"), filepath.Join(install, "dsh-runtime"), filepath.Join(install, installMarkerName)},
		ParentPID:  4242,
	}
	path := filepath.Join(t.TempDir(), "plan.json")
	if err := writeUninstallPlan(path, p); err != nil {
		t.Fatal(err)
	}
	got, err := readUninstallPlan(path)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, p) {
		t.Fatalf("round trip:\n%+v\n%+v", got, p)
	}
	// Whatever the file says, the cleanup only removes what is safe.
	bad := got
	bad.Trees = append(bad.Trees, home, filepath.Join(home, "AppData"), "relative", string(filepath.Separator))
	bad.Entries = append(bad.Entries, filepath.Join(install, "my-notes.txt"), filepath.Join(root, "D", "qiao.exe"), filepath.Join(install, "sub", "qiao.exe"))
	s := bad.sanitized([]string{home, filepath.Join(home, "AppData")})
	if !reflect.DeepEqual(s.Trees, p.Trees) || !reflect.DeepEqual(s.Entries, p.Entries) || s.InstallDir != install || s.ParentPID != 4242 {
		t.Fatalf("sanitized %+v", s)
	}
	if s := (uninstallPlan{InstallDir: home, Entries: []string{filepath.Join(home, "qiao.exe")}}).sanitized([]string{home}); s.InstallDir != "" || len(s.Entries) != 0 {
		t.Fatalf("protected install dir kept: %+v", s)
	}
}

func TestFinishUninstallPlanPath(t *testing.T) {
	if p, ok := finishUninstallPlanPath([]string{"qiao.exe", finishUninstallArg, `C:\Temp\x.json`}); !ok || p != `C:\Temp\x.json` {
		t.Fatalf("%q %v", p, ok)
	}
	if _, ok := finishUninstallPlanPath([]string{"qiao.exe", uninstallArg}); ok {
		t.Fatal("uninstall taken for the cleanup")
	}
	if p, ok := finishUninstallPlanPath([]string{"qiao.exe", finishUninstallArg}); !ok || p != "" {
		t.Fatal("bare flag")
	}
}

// The cleanup process must do nothing of the app: its check is the first
// statement of Run, ahead of the layout, the log file and Wails.
func TestRunHandlesFinishUninstallFirst(t *testing.T) {
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, "app.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range f.Decls {
		fn, ok := d.(*ast.FuncDecl)
		if !ok || fn.Name.Name != "Run" || fn.Recv != nil {
			continue
		}
		first, ok := fn.Body.List[0].(*ast.IfStmt)
		if !ok || first.Init == nil {
			t.Fatal("Run does not start with the cleanup check")
		}
		call, ok := first.Init.(*ast.AssignStmt).Rhs[0].(*ast.CallExpr)
		if !ok || call.Fun.(*ast.Ident).Name != "finishUninstallPlanPath" {
			t.Fatal("Run's first statement is not the finishUninstallPlanPath check")
		}
		body := first.Body.List
		if len(body) != 2 {
			t.Fatalf("cleanup branch does more: %d statements", len(body))
		}
		if _, ok := body[1].(*ast.ReturnStmt); !ok {
			t.Fatal("cleanup branch does not return")
		}
		return
	}
	t.Fatal("no Run")
}
