package app

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestResolveLayout(t *testing.T) {
	roaming, local, install := "/r/Qiao", "/l/Qiao", "/l/Programs/Qiao"
	base := layoutInputs{Roaming: roaming, LocalDefault: local, InstallDefault: install}
	with := func(f func(*layoutInputs)) layoutInputs { in := base; f(&in); return in }
	cases := []struct {
		name string
		in   layoutInputs
		want dirLayout
	}{
		{"fresh computer", base, dirLayout{Install: install, Local: local, Roaming: roaming}},
		{"first install picked D:", with(func(in *layoutInputs) { in.RegInstall = "/d/Qiao" }),
			dirLayout{Install: "/d/Qiao", Local: local, Roaming: roaming}},
		{"old install not migrated", with(func(in *layoutInputs) { in.Legacy = true }),
			dirLayout{Install: roaming, Local: roaming, Roaming: roaming}},
		{"migrated", with(func(in *layoutInputs) {
			in.Legacy = true
			in.RegInstall = install
			in.State = &layoutState{Phase: phaseDone, From: roaming, Install: install, Local: local}
		}), dirLayout{Install: install, Local: local, Roaming: roaming}},
		{"migrated, workspaces kept", with(func(in *layoutInputs) {
			in.State = &layoutState{Phase: phaseDone, From: roaming, Install: install, Local: local,
				Kept: map[string]string{"workspaces": roaming + "/workspaces"}}
		}), dirLayout{Install: install, Local: local, Roaming: roaming, Kept: map[string]string{"workspaces": roaming + "/workspaces"}}},
		{"moved, exe copy pending", with(func(in *layoutInputs) {
			in.Legacy = true
			in.State = &layoutState{Phase: phaseMoved, From: roaming, Install: install, Local: local}
		}), dirLayout{Install: install, Local: local, Roaming: roaming}},
	}
	for _, c := range cases {
		got := resolveLayout(c.in)
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: got %+v, want %+v", c.name, got, c.want)
		}
	}
}

// An interrupted migration that this start cannot resume reads each user
// folder from wherever it is on disk, whatever the record says.
func TestResolveLayoutMovingUsesDisk(t *testing.T) {
	root := t.TempDir()
	from, local := filepath.Join(root, "Roaming", "Qiao"), filepath.Join(root, "Local", "Qiao")
	mustMkdir(t, filepath.Join(local, "workspaces"))
	mustMkdir(t, filepath.Join(from, "webview"))
	st := &layoutState{Phase: phaseMoving, From: from, Install: filepath.Join(root, "Programs"), Local: local,
		Steps: map[string]string{}} // the rename of workspaces happened, its record did not
	l := resolveLayout(layoutInputs{Roaming: from, LocalDefault: local, State: st})
	if got := l.dataPath("workspaces"); got != filepath.Join(local, "workspaces") {
		t.Errorf("workspaces = %s", got)
	}
	if got := l.dataPath("webview"); got != filepath.Join(from, "webview") {
		t.Errorf("webview = %s", got)
	}
	if l.Install != from {
		t.Errorf("install = %s, want the old folder", l.Install)
	}
}

func TestPlanLayoutMoves(t *testing.T) {
	names := []string{"account.json", "workspaces", "dsh-runtime", "dsh-runtime.prev", "office", "qiao.exe",
		"qiao.exe.old-20261130", "bin", "logs", "window.json", "plugins", "qiao.patch.yml", "update", "startup.pack", "office-status.json"}
	moves := planLayoutMoves("/r", "/i", "/l", names)
	var got []string
	for _, m := range moves {
		kind := "prog"
		if m.Data {
			kind = "data"
		}
		got = append(got, kind+":"+m.Name+":"+filepath.ToSlash(m.To))
	}
	want := []string{
		"data:workspaces:/l/workspaces", "data:accounts:/l/accounts", "data:webview:/l/webview", "data:browser-webview:/l/browser-webview", "data:logs:/l/logs",
		"prog:bin:/i/bin", "prog:dsh-runtime:/i/dsh-runtime", "prog:dsh-runtime.prev:/i/dsh-runtime.prev",
		"prog:office:/i/office", "prog:office-status.json:/i/office-status.json", "prog:plugins:/i/plugins",
		"prog:qiao.patch.yml:/i/qiao.patch.yml", "prog:startup.pack:/i/startup.pack", "prog:update:/i/update",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("moves:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

type fakeTree struct {
	root, from, install, local string
}

func newFakeTree(t *testing.T) fakeTree {
	t.Helper()
	root := t.TempDir()
	ft := fakeTree{root: root, from: filepath.Join(root, "Roaming", "Qiao"),
		install: filepath.Join(root, "Local", "Programs", "Qiao"), local: filepath.Join(root, "Local", "Qiao")}
	for _, f := range []string{
		"qiao.exe", "account.json", "workspaces/org_1/sessions/a.jsonl", "webview/EBWebView/Default/Cookies",
		"browser-webview/EBWebView/x", "logs/qiao.log", "dsh-runtime/node.exe", "dsh-runtime.prev/node.exe",
		"plugins/dsh-qiao-skills/index.js", "bin/dsh.cmd", "qiao.patch.yml", "office/x.exe",
	} {
		mustWrite(t, filepath.Join(ft.from, filepath.FromSlash(f)), f)
	}
	return ft
}

func mustWrite(t *testing.T, p, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func mustMkdir(t *testing.T, p string) {
	t.Helper()
	if err := os.MkdirAll(p, 0o755); err != nil {
		t.Fatal(err)
	}
}

func readBody(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatalf("read %s: %v", p, err)
	}
	return string(b)
}

func (ft fakeTree) state() *layoutState {
	return &layoutState{Phase: phaseMoving, From: ft.from, Install: ft.install, Local: ft.local}
}

func (ft fakeTree) moves() []layoutMove {
	return planLayoutMoves(ft.from, ft.install, ft.local, dirNames(ft.from))
}

func TestRunLayoutMovesRenamesEverything(t *testing.T) {
	ft := newFakeTree(t)
	st := ft.state()
	saves := 0
	if err := runLayoutMoves(st, ft.moves(), func(*layoutState) error { saves++; return nil }); err != nil {
		t.Fatal(err)
	}
	if got := readBody(t, filepath.Join(ft.local, "workspaces", "org_1", "sessions", "a.jsonl")); got != "workspaces/org_1/sessions/a.jsonl" {
		t.Fatalf("workspaces body %q", got)
	}
	for _, p := range []string{
		filepath.Join(ft.local, "webview", "EBWebView", "Default", "Cookies"),
		filepath.Join(ft.local, "browser-webview", "EBWebView", "x"),
		filepath.Join(ft.local, "logs", "qiao.log"),
		filepath.Join(ft.install, "dsh-runtime", "node.exe"),
		filepath.Join(ft.install, "dsh-runtime.prev", "node.exe"),
		filepath.Join(ft.install, "plugins", "dsh-qiao-skills", "index.js"),
		filepath.Join(ft.install, "bin", "dsh.cmd"),
		filepath.Join(ft.install, "qiao.patch.yml"),
		filepath.Join(ft.install, "office", "x.exe"),
	} {
		if _, err := os.Stat(p); err != nil {
			t.Errorf("missing %s", p)
		}
	}
	// Settings and the running exe stay.
	for _, n := range []string{"account.json", "qiao.exe"} {
		if _, err := os.Stat(filepath.Join(ft.from, n)); err != nil {
			t.Errorf("%s left the old folder", n)
		}
	}
	if len(st.Kept) != 0 {
		t.Errorf("kept %v", st.Kept)
	}
	if saves != len(ft.moves())+0 && saves == 0 {
		t.Errorf("saves %d", saves)
	}
	if st.Steps["workspaces"] != stepMoved || st.Steps["browser-webview"] != stepMoved {
		t.Errorf("steps %v", st.Steps)
	}
}

// A crash after any step: planning again and running again finishes the job
// and never loses or duplicates a file.
func TestRunLayoutMovesResumes(t *testing.T) {
	ft := newFakeTree(t)
	moves := ft.moves()
	for stop := 0; stop <= len(moves); stop++ {
		ft := newFakeTree(t)
		st := ft.state()
		first := ft.moves()
		for _, m := range first[:stop] {
			runLayoutMove(st, m)
		}
		// Record lost: a fresh state, as if layout.json was last written
		// before the crash.
		st2 := ft.state()
		if err := runLayoutMoves(st2, ft.moves(), func(*layoutState) error { return nil }); err != nil {
			t.Fatal(err)
		}
		if got := readBody(t, filepath.Join(ft.local, "workspaces", "org_1", "sessions", "a.jsonl")); got == "" {
			t.Fatalf("stop %d: workspaces lost", stop)
		}
		if _, err := os.Stat(filepath.Join(ft.from, "workspaces")); err == nil {
			t.Fatalf("stop %d: workspaces in both places", stop)
		}
		if _, err := os.Stat(filepath.Join(ft.install, "dsh-runtime", "node.exe")); err != nil {
			t.Fatalf("stop %d: runtime not moved", stop)
		}
		if len(st2.Kept) != 0 {
			t.Fatalf("stop %d: kept %v", stop, st2.Kept)
		}
	}
}

func TestRunLayoutMoveRenameFails(t *testing.T) {
	ft := newFakeTree(t)
	old := layoutRename
	t.Cleanup(func() { layoutRename = old })
	layoutRename = func(from, to string) error {
		if strings.HasSuffix(from, "webview") || strings.HasSuffix(from, "dsh-runtime") {
			return errors.New("Access is denied")
		}
		return os.Rename(from, to)
	}
	st := ft.state()
	if err := runLayoutMoves(st, ft.moves(), func(*layoutState) error { return nil }); err != nil {
		t.Fatal(err)
	}
	// User data that could not move stays, untouched, and is used from there.
	if st.Kept["webview"] != filepath.Join(ft.from, "webview") || st.Steps["webview"] != stepKept {
		t.Fatalf("webview: kept=%v steps=%v", st.Kept, st.Steps)
	}
	if got := readBody(t, filepath.Join(ft.from, "webview", "EBWebView", "Default", "Cookies")); got == "" {
		t.Fatal("webview data touched")
	}
	if _, err := os.Stat(filepath.Join(ft.local, "webview")); err == nil {
		t.Fatal("webview copied")
	}
	// Program files that could not move are not copied: downloaded again.
	if st.Steps["dsh-runtime"] != stepLeft {
		t.Fatalf("runtime step %q", st.Steps["dsh-runtime"])
	}
	if _, err := os.Stat(filepath.Join(ft.install, "dsh-runtime")); err == nil {
		t.Fatal("runtime copied")
	}
	l := resolveLayout(layoutInputs{Roaming: ft.from, LocalDefault: ft.local, InstallDefault: ft.install,
		State: &layoutState{Phase: phaseDone, From: ft.from, Install: ft.install, Local: ft.local, Kept: st.Kept}})
	if l.dataPath("webview") != filepath.Join(ft.from, "webview") || l.dataPath("workspaces") != filepath.Join(ft.local, "workspaces") {
		t.Fatalf("layout %+v", l)
	}
	// A later start retries the kept folder.
	layoutRename = os.Rename
	if !retryKeptData(st) {
		t.Fatal("retry did not move")
	}
	if len(st.Kept) != 0 || readBody(t, filepath.Join(ft.local, "webview", "EBWebView", "Default", "Cookies")) == "" {
		t.Fatalf("after retry kept=%v", st.Kept)
	}
}

func TestRunLayoutMoveBothPlaces(t *testing.T) {
	ft := newFakeTree(t)
	// Something already in the new place: never merged or overwritten.
	mustWrite(t, filepath.Join(ft.local, "workspaces", "other", "x"), "new")
	// An empty folder in the new place (a log folder made early) gives way.
	mustMkdir(t, filepath.Join(ft.local, "logs"))
	// Program files already in the new place win; the old copy is left.
	mustWrite(t, filepath.Join(ft.install, "office", "y.exe"), "newer")
	st := ft.state()
	if err := runLayoutMoves(st, ft.moves(), func(*layoutState) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if st.Kept["workspaces"] != filepath.Join(ft.from, "workspaces") {
		t.Fatalf("workspaces kept %v", st.Kept)
	}
	if readBody(t, filepath.Join(ft.local, "workspaces", "other", "x")) != "new" || readBody(t, filepath.Join(ft.from, "workspaces", "org_1", "sessions", "a.jsonl")) == "" {
		t.Fatal("workspaces touched")
	}
	if st.Steps["logs"] != stepMoved || readBody(t, filepath.Join(ft.local, "logs", "qiao.log")) == "" {
		t.Fatalf("logs %v", st.Steps)
	}
	if st.Steps["office"] != stepLeft || readBody(t, filepath.Join(ft.install, "office", "y.exe")) != "newer" {
		t.Fatalf("office %v", st.Steps)
	}
	// The kept workspaces are not retried into a folder with files.
	if retryKeptData(st) {
		t.Fatal("retry merged into a non-empty folder")
	}
}

func TestOldInstallLeftovers(t *testing.T) {
	names := []string{"qiao.exe", "qiao.exe.old-20261130-101010", "qiao-update-0.1.83.exe", "dsh-runtime", "dsh-runtime.tmp",
		"workspaces", "webview", "logs", "account.json", "window.json", "layout.json", "models.json", "browser-profiles.json", "bin"}
	got := oldInstallLeftovers("/r", names)
	var base []string
	for _, p := range got {
		base = append(base, filepath.Base(p))
	}
	// qiao.exe itself stays: shortcuts the migration missed still start it.
	want := []string{"bin", "dsh-runtime", "dsh-runtime.tmp", "qiao-update-0.1.83.exe", "qiao.exe.old-20261130-101010"}
	if !reflect.DeepEqual(base, want) {
		t.Fatalf("got %v, want %v", base, want)
	}
}

func TestIsProgramEntry(t *testing.T) {
	for name, want := range map[string]bool{
		"dsh-runtime": true, "DSH-Runtime.prev": true, "office": true, "office-status.json": true, "officex": false,
		"plugins": true, "qiao.patch.yml.tmp": true, "workspaces": false, "update": true, "updates": false, "bin": true,
	} {
		if got := isProgramEntry(name); got != want {
			t.Errorf("%s: %v", name, got)
		}
	}
}

func TestLayoutStateRoundTrip(t *testing.T) {
	p := filepath.Join(t.TempDir(), "Qiao", layoutStateName)
	st := &layoutState{Phase: phaseMoved, From: "/r", Install: "/i", Local: "/l", Kept: map[string]string{"webview": "/r/webview"}}
	if err := writeLayoutState(p, st); err != nil {
		t.Fatal(err)
	}
	got, err := readLayoutState(p)
	if err != nil {
		t.Fatal(err)
	}
	if got.Version != 1 || got.Phase != phaseMoved || got.Kept["webview"] != "/r/webview" {
		t.Fatalf("got %+v", got)
	}
}

// macOS and Linux keep the one folder for everything.
func TestSingleFolderLayoutOffWindows(t *testing.T) {
	isolateConfigDir(t)
	d := dshGoDir()
	if installDir() != d || localDataDir() != d || roamingDir() != d {
		t.Fatalf("install=%s local=%s roaming=%s, want %s", installDir(), localDataDir(), roamingDir(), d)
	}
	for _, name := range userDataEntries {
		if got := userDataDir(name); got != filepath.Join(d, name) {
			t.Errorf("%s = %s", name, got)
		}
	}
	if runtimeCacheDir() != filepath.Join(d, runtimeDirName) || pluginsDir() != filepath.Join(d, "plugins") ||
		logDir() != filepath.Join(d, "logs") || dshGoBinDir() != filepath.Join(d, "bin") ||
		webviewUserDataPath() != filepath.Join(d, "webview") {
		t.Fatal("a path moved off the single folder")
	}
}

// The link left where the workspaces were counts as moved, not as data.
func TestRunLayoutMoveOldLink(t *testing.T) {
	ft := newFakeTree(t)
	st := ft.state()
	if err := runLayoutMoves(st, ft.moves(), func(*layoutState) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(ft.local, "workspaces"), filepath.Join(ft.from, "workspaces")); err != nil {
		t.Skip(err)
	}
	st2 := ft.state()
	runLayoutMove(st2, layoutMove{Name: "workspaces", From: filepath.Join(ft.from, "workspaces"), To: filepath.Join(ft.local, "workspaces"), Data: true})
	if st2.Steps["workspaces"] != stepMoved || len(st2.Kept) != 0 {
		t.Fatalf("steps %v kept %v", st2.Steps, st2.Kept)
	}
}

// A crash inside makeJunction leaves an empty plain folder where the
// workspaces were: the next start must use the moved data, not the empty
// folder, and must not keep it.
func TestRunLayoutMoveEmptyOldFolder(t *testing.T) {
	ft := newFakeTree(t)
	st := ft.state()
	if err := runLayoutMoves(st, ft.moves(), func(*layoutState) error { return nil }); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(ft.from, "workspaces")
	mustMkdir(t, old) // os.Mkdir done, reparse point never written
	st2 := ft.state() // resumed from a record before the last save
	if err := runLayoutMoves(st2, ft.moves(), func(*layoutState) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if st2.Steps["workspaces"] != stepMoved || st2.Kept["workspaces"] != "" {
		t.Fatalf("steps %v kept %v", st2.Steps, st2.Kept)
	}
	if _, err := os.Stat(old); err == nil {
		t.Fatal("empty old folder left (blocks the junction)")
	}
	if readBody(t, filepath.Join(ft.local, "workspaces", "org_1", "sessions", "a.jsonl")) == "" {
		t.Fatal("data lost")
	}
	// A state from before this fix, which kept the empty folder, is repaired.
	mustMkdir(t, old)
	st3 := &layoutState{Phase: phaseDone, From: ft.from, Install: ft.install, Local: ft.local,
		Kept: map[string]string{"workspaces": old}, Steps: map[string]string{"workspaces": stepKept}}
	if !retryKeptData(st3) || len(st3.Kept) != 0 {
		t.Fatalf("kept %v", st3.Kept)
	}
	if _, err := os.Stat(old); err == nil {
		t.Fatal("empty old folder left")
	}
	// A non-empty old folder is never removed.
	mustWrite(t, filepath.Join(old, "x"), "mine")
	st4 := ft.state()
	runLayoutMove(st4, layoutMove{Name: "workspaces", From: old, To: filepath.Join(ft.local, "workspaces"), Data: true})
	if readBody(t, filepath.Join(old, "x")) != "mine" || st4.Kept["workspaces"] != old {
		t.Fatalf("non-empty old folder: kept %v", st4.Kept)
	}
}

func TestOldInstallTrampoline(t *testing.T) {
	isolateConfigDir(t)
	root := t.TempDir()
	install := filepath.Join(root, "Programs", "Qiao")
	t.Cleanup(func() { layoutMu.Lock(); activeLayout = nil; layoutMu.Unlock() })
	setActiveLayout(dirLayout{Install: install, Local: filepath.Join(root, "Local"), Roaming: dshGoDir()})
	oldExe := filepath.Join(dshGoDir(), installExeName)
	if oldInstallTrampoline(oldExe) {
		t.Fatal("trampoline without an installed exe")
	}
	mustWrite(t, filepath.Join(install, installExeName), "x")
	if !oldInstallTrampoline(oldExe) {
		t.Fatal("old exe not seen as the trampoline")
	}
	if oldInstallTrampoline(filepath.Join(install, installExeName)) || oldInstallTrampoline(filepath.Join(root, "Downloads", installExeName)) {
		t.Fatal("other exes taken for the trampoline")
	}
	// The single-folder layout has none.
	setActiveLayout(singleFolderLayout())
	if oldInstallTrampoline(oldExe) {
		t.Fatal("single folder")
	}
}

// After an uninstall that left InstallDir behind, the next start must offer
// the folder again, not treat the computer as installed.
func TestStaleInstallDir(t *testing.T) {
	base := layoutInputs{Roaming: "/r", LocalDefault: "/l", InstallDefault: "/p", RegInstall: "/d/Qiao"}
	with := func(f func(*layoutInputs)) layoutInputs { in := base; f(&in); return in }
	cases := []struct {
		name  string
		in    layoutInputs
		exe   bool
		ver   string
		stale bool
	}{
		{"left by uninstall", base, false, "", true},
		{"left with its layout.json", with(func(in *layoutInputs) {
			in.State = &layoutState{Phase: phaseDone, Install: "/d/Qiao", Local: "/l"}
		}), false, "", true},
		{"installed", base, true, "0.1.83", false},
		{"exe there, entry gone", base, true, "", false},
		{"entry there, exe gone (self-install repairs)", base, false, "0.1.83", false},
		{"old install present", with(func(in *layoutInputs) { in.Legacy = true }), false, "", false},
		{"migration under way", with(func(in *layoutInputs) {
			in.State = &layoutState{Phase: phaseMoved, Install: "/d/Qiao"}
		}), false, "", false},
		{"layout.json names another folder", with(func(in *layoutInputs) {
			in.State = &layoutState{Phase: phaseDone, Install: "/e/Qiao"}
		}), false, "", false},
		{"no InstallDir", with(func(in *layoutInputs) { in.RegInstall = "" }), false, "", false},
	}
	for _, c := range cases {
		if got := staleInstallDir(c.in, c.exe, c.ver); got != c.stale {
			t.Errorf("%s: stale = %v", c.name, got)
		}
		if c.stale {
			// Dropped, as prepareLayout does: the first-install page shows.
			in := c.in
			in.RegInstall, in.State = "", nil
			if !firstInstallFor(in, c.ver) {
				t.Errorf("%s: no first install after dropping it", c.name)
			}
		}
	}
	if firstInstallFor(base, "") {
		t.Error("first install with a live InstallDir")
	}
}
