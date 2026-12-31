package app

import (
	"archive/zip"
	"context"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
)

// officeFiles is the smallest tree checkOffice accepts for version.
func officeFiles(version string) map[string]string {
	python := "primary-runtime/dependencies/python/bin/python3"
	if runtime.GOOS == "windows" {
		python = "primary-runtime/dependencies/python/python.exe"
	}
	files := map[string]string{}
	files["VERSION"] = version + "\n"
	files["primary-runtime/runtime.json"] = "{}"
	files[python] = ""
	// No office-skills/: since dsh 0.2.2 the skills come with the runtime.
	return files
}

func writeOfficeTree(t *testing.T, root, version string) {
	t.Helper()
	for name, body := range officeFiles(version) {
		path := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o755); err != nil {
			t.Fatal(err)
		}
	}
}

func writeOfficeZip(t *testing.T, zipPath, version string) {
	t.Helper()
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	w := zip.NewWriter(f)
	for name, body := range officeFiles(version) {
		hdr := &zip.FileHeader{Name: name, Method: zip.Deflate}
		hdr.SetMode(0o755)
		fw, err := w.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(fw, body); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestCheckOffice(t *testing.T) {
	root := t.TempDir()
	if err := checkOffice(root); err == nil {
		t.Fatal("empty dir accepted")
	}
	writeOfficeTree(t, root, "0")
	if err := checkOffice(root); err == nil || !strings.Contains(err.Error(), "not the pinned") {
		t.Fatalf("stale version: %v", err)
	}
	writeOfficeTree(t, root, officeVersion)
	if err := checkOffice(root); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(officePython(root)); err != nil {
		t.Fatal(err)
	}
	if err := checkOffice(root); err == nil {
		t.Fatal("missing python accepted")
	}
}

func TestEnsureOfficeInstallsWithProgress(t *testing.T) {
	stage := t.TempDir()
	dest := filepath.Join(t.TempDir(), "office")
	writeOfficeZip(t, filepath.Join(stage, officeAssetName()), officeVersion)
	t.Setenv("QIAO_OFFICE_BASE_URL", fileURL(stage))
	t.Setenv("QIAO_OFFICE_DIR", dest)

	var mu sync.Mutex
	var messages []string
	onPrep := func(p PrepProgress) {
		mu.Lock()
		defer mu.Unlock()
		messages = append(messages, p.Message)
	}
	src := resolvedDSH{Kind: sourceCache, Path: t.TempDir()}
	if err := ensureOffice(context.Background(), onPrep, src); err != nil {
		t.Fatal(err)
	}
	if err := checkOffice(dest); err != nil {
		t.Fatal(err)
	}
	// 下载时说「正在下载」，解压换上时说「正在安装」，不混用。
	if len(messages) == 0 || slices.ContainsFunc(messages, func(m string) bool { return m != currentUI().DownloadingOffice && m != currentUI().InstallingOffice }) ||
		!slices.Contains(messages, currentUI().DownloadingOffice) || !slices.Contains(messages, currentUI().InstallingOffice) {
		t.Fatalf("progress messages = %q", messages)
	}

	// Installed and current: nothing to download, even with the source gone.
	t.Setenv("QIAO_OFFICE_BASE_URL", fileURL(filepath.Join(stage, "missing")))
	if err := ensureOffice(context.Background(), nil, src); err != nil {
		t.Fatal(err)
	}
}

func TestEnsureOfficeSkips(t *testing.T) {
	dest := filepath.Join(t.TempDir(), "office")
	t.Setenv("QIAO_OFFICE_DIR", dest)
	old := RuntimeBaseURL
	t.Cleanup(func() { RuntimeBaseURL = old })

	// A dev build has nowhere to download from.
	RuntimeBaseURL = ""
	t.Setenv("QIAO_OFFICE_BASE_URL", "")
	if err := ensureOffice(context.Background(), nil, resolvedDSH{Kind: sourceCache}); err != nil {
		t.Fatal(err)
	}
	// A dsh from a repo checkout has no runtime Node for the skills.
	t.Setenv("QIAO_OFFICE_BASE_URL", fileURL(t.TempDir()))
	if err := ensureOffice(context.Background(), nil, resolvedDSH{Kind: sourceRepo}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) {
		t.Fatalf("office dir created: %v", err)
	}
}

func TestOfficeBase(t *testing.T) {
	old := RuntimeBaseURL
	t.Cleanup(func() { RuntimeBaseURL = old })
	t.Setenv("QIAO_OFFICE_BASE_URL", "")
	RuntimeBaseURL = "https://github.com/example/qiao-runtime/releases/download/"
	if got, want := officeBase(), "https://github.com/example/qiao-runtime/releases/download/office-v"+officeVersion; got != want {
		t.Fatalf("officeBase = %q, want %q", got, want)
	}
	t.Setenv("QIAO_OFFICE_BASE_URL", "https://dev.example/office/")
	if got := officeBase(); got != "https://dev.example/office" {
		t.Fatalf("officeBase = %q", got)
	}
}

func TestOfficeEnv(t *testing.T) {
	office := filepath.Join(t.TempDir(), "office")
	t.Setenv("QIAO_OFFICE_DIR", office)
	rt := t.TempDir()
	if err := os.WriteFile(filepath.Join(rt, bundledNodeName()), nil, 0o755); err != nil {
		t.Fatal(err)
	}
	src := resolvedDSH{Kind: sourceCache, Path: rt}
	if env := officeEnv(src); env != nil {
		t.Fatalf("env without the component: %q", env)
	}

	writeOfficeTree(t, office, officeVersion)
	env := officeEnv(src)
	want := []string{
		"DSH_BUNDLED_PRIMARY_RUNTIME=" + filepath.Join(office, "primary-runtime"),
		// The runtime has no LibreOffice Kit: rendering is switched off.
		"DSH_BUNDLED_OFFICE_CLI=",
	}
	if !slices.Equal(env, want) {
		t.Fatalf("env = %q\nwant %q", env, want)
	}

	kit := filepath.Join(rt, "node_modules", "@deepseek-ai", "libreoffice-kit", "lib", "cli.js")
	if err := os.MkdirAll(filepath.Dir(kit), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(kit, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if env := officeEnv(src); !slices.Equal(env, want[:1]) {
		t.Fatalf("env with LibreOffice Kit = %q", env)
	}

	if env := officeEnv(resolvedDSH{Kind: sourceRepo, Path: rt}); env != nil {
		t.Fatalf("env for a repo dsh: %q", env)
	}
}

// TestOfficePythonEnv: on Windows the Office Python goes first on PATH, with
// the UTF-8 variables the user has not set, only when the user's PATH has no
// Python of their own (python.exe or python.bat outside the Store's
// WindowsApps); a user's own Python leaves the env as it was (rule-pack design
// §20.3 H2). Elsewhere, or without the component, nothing changes.
func TestOfficePythonEnv(t *testing.T) {
	office := filepath.Join(t.TempDir(), "office")
	t.Setenv("QIAO_OFFICE_DIR", office)
	rt := t.TempDir()
	if err := os.WriteFile(filepath.Join(rt, bundledNodeName()), nil, 0o755); err != nil {
		t.Fatal(err)
	}
	src := resolvedDSH{Kind: sourceCache, Path: rt}
	sep := string(os.PathListSeparator)
	sys := `\Windows\System32`
	store := `\Users\u\AppData\Local\Microsoft\WindowsApps`
	own := `\Users\u\AppData\Local\Programs\Python\Python312`
	shim := `\Users\u\.pyenv\pyenv-win\shims`
	launcher := `\Windows`
	files := map[string]bool{
		store + `\python.exe`: true,
		own + `\python.exe`:   true,
		shim + `\python.bat`:  true,
		launcher + `\py.exe`:  true,
	}
	exists := func(path string) bool { return files[path] }
	py := filepath.Join(office, "primary-runtime", "dependencies", "python")
	run := func(env []string, goos string, src resolvedDSH) []string {
		return withOfficePythonAt(env, goos, src, exists)
	}

	plain := []string{"HOME=/h", "Path=" + sys}
	if env := run(plain, "windows", src); !slices.Equal(env, plain) {
		t.Fatalf("env without the component = %q", env)
	}
	writeOfficeTree(t, office, officeVersion)
	if env := run(plain, "darwin", src); !slices.Equal(env, plain) {
		t.Fatalf("env on macOS = %q", env)
	}
	if env := run(plain, "windows", resolvedDSH{Kind: sourceRepo, Path: rt}); !slices.Equal(env, plain) {
		t.Fatalf("env for a repo dsh = %q", env)
	}

	// No Python at all: ours goes first, the UTF-8 variables are added.
	if env, want := run(plain, "windows", src), []string{"HOME=/h", "PYTHONUTF8=1", "PYTHONIOENCODING=utf-8", "PATH=" + py + sep + sys}; !slices.Equal(env, want) {
		t.Fatalf("no python: env = %q\nwant %q", env, want)
	}
	// Only the Store stub: ours goes first; a variable the user set stays.
	stub := []string{"Path=" + sys + sep + store, "PYTHONIOENCODING=gbk"}
	if env, want := run(stub, "windows", src), []string{"PYTHONIOENCODING=gbk", "PYTHONUTF8=1", "PATH=" + py + sep + sys + sep + store}; !slices.Equal(env, want) {
		t.Fatalf("store stub: env = %q\nwant %q", env, want)
	}
	// Only the py launcher (python.org's default install leaves python.exe off PATH): bare `python` still hits the
	// Store stub, so ours goes first.
	if env, want := run([]string{"Path=" + launcher + sep + store}, "windows", src), []string{"PYTHONUTF8=1", "PYTHONIOENCODING=utf-8", "PATH=" + py + sep + launcher + sep + store}; !slices.Equal(env, want) {
		t.Fatalf("py launcher only: env = %q\nwant %q", env, want)
	}
	// A real Python (even after the stub), a python.bat shim: nothing changes.
	for _, path := range []string{own + sep + store, store + sep + own, shim + sep + store} {
		env := []string{"Path=" + path}
		if got := run(env, "windows", src); !slices.Equal(got, env) {
			t.Fatalf("own python on %q: env = %q", path, got)
		}
	}
}

func TestDropStaleOfficeSkills(t *testing.T) {
	root := t.TempDir()
	stale := filepath.Join(root, "office-skills", "office-docx")
	if err := os.MkdirAll(stale, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stale, "SKILL.md"), []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	keep := filepath.Join(root, "primary-runtime", "runtime.json")
	if err := os.MkdirAll(filepath.Dir(keep), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keep, []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	dropStaleOfficeSkills(root)
	if _, err := os.Stat(filepath.Join(root, "office-skills")); !os.IsNotExist(err) {
		t.Errorf("office-skills still there: %v", err)
	}
	if _, err := os.Stat(keep); err != nil {
		t.Errorf("primary runtime touched: %v", err)
	}
	dropStaleOfficeSkills(root) // nothing left: no error, no panic
}
